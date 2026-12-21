"""Local-only tests. No GitHub credentials, cloud account or live tables required."""
import base64
import copy
import gzip
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE), str(HERE.parent.parent / 'scripts')]
import online_publish as online  # noqa: E402
import pages_transport as git  # noqa: E402
import public_snapshot as public  # noqa: E402
import publish_relay  # noqa: E402
import stage_online  # noqa: E402
import xlsx_io  # noqa: E402
from store import Store  # noqa: E402
from test_data_service import write_fixture  # noqa: E402


def packed(obj):
    return base64.b64encode(gzip.compress(public.encoded(obj), mtime=0)).decode('ascii')


class PagesPublishTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        write_fixture(tmp.name)
        self.store = Store(tmp.name)
        self.pack = json.loads(self.store.published_pack_snapshot()[1])
        self.raw, self.stats = public.project(self.pack)
        self.before = dict(self.stats, v=1, publishedAt='2026-11-25T10:00:00+00:00')
        self.local = self.base / 'online-publish'
        self.local.mkdir()
        self.pub = online.OnlinePublisher(self.store, self.local, 'local')

    def insert_week(self, reviewed=True):
        cols, rows = self.store.export_rows('价格主表')
        new = dict(rows[0], 行ID='', 周='2026W49', 采集日期='2026-12-02', 平台成交价='2950',
                   **{'平台成交价(美元)': '', '平台划线价(美元)': ''})
        book = xlsx_io.write_xlsx(cols, [new], '价格主表')
        self.store.import_bytes('价格主表', book, operator='admin')
        self.assertTrue(self.store.has_unpublished_changes())
        if reviewed:
            self.store.commit_raw_to_display(operator='admin', force_overwrite_manual=False)

    def test_unreviewed_raw_is_never_promoted_by_online_publish(self):
        self.insert_week(reviewed=False)
        with patch.object(git, 'current') as read, patch.object(git, 'upload') as upload:
            status = self.run_job()
            self.assertEqual(status['phase'], 'error')
            self.assertIn('Raw', status['message'])
            self.assertTrue(self.store.has_pending_raw_commit())
            read.assert_not_called()
            upload.assert_not_called()

    def run_job(self):
        self.pub.start(self.store.tables_version(), 'admin')
        self.pub.worker.join(5)
        self.assertFalse(self.pub.worker.is_alive())
        return self.pub.status()

    def test_excel_to_snapshot_no_draft_or_account_export(self):
        self.insert_week()
        data, stats, _ = online.capture(self.store, self.store.tables_version(), 'admin')
        self.assertEqual(stats['rows'], 28)
        self.assertEqual(stats['week'], '202649')
        self.assertEqual(stats['weekRows'], 1)
        self.assertFalse(self.store.has_unpublished_changes())
        self.assertEqual(public.inspect_snapshot(data, stats['sha256']), stats)
        self.assertFalse({'meta', 'operator', 'sales', 'salesProductAliases', 'monthly'} & set(json.loads(data)))

    def test_projection_discards_notes_suppresses_non_simulated_sales(self):
        self.pack['dims']['defaultPresentation'] = [{'note': 'never-ship-this'}]
        self.pack['dims']['product'][0]['internal'] = 'never-ship-this'
        self.pack['salesPackB64'] = packed({'dict': {'cc': [], 'model': [], 'cat': [], 'period': [],
                                                    'type': ['simulated', 'PSI']}, 'rows': []})
        data, _ = public.project(self.pack)
        self.assertNotIn(b'never-ship-this', data)
        self.assertNotIn('salesPackB64', json.loads(data))
        self.pack['meta']['dashboardClean'] = False
        with self.assertRaises(ValueError):
            public.project(self.pack)

    def test_forbid_candidates_bad_indexes_internal_urls_and_bad_checksum(self):
        with self.assertRaises(ValueError):
            public.inspect_snapshot(self.raw, 'a' * 64)
        facts = public._unpack(self.pack['factPackB64'])
        for action in [lambda a: a['cols'].update(tr=[1]),
                       lambda a: a['cols']['w'].__setitem__(0, -1),
                       lambda a: a['cols']['fx'].__setitem__(0, 0),
                       lambda a: a['dict']['url'].append('https://example.org/?access_token=x'),
                       lambda a: a['dict']['url'].append('https://127.0.0.1/'),
                       lambda a: a['dict']['shot'].append('/private/file.png')]:
            bad = copy.deepcopy(facts)
            action(bad)
            with self.assertRaises(ValueError):
                public.project(dict(self.pack, factPackB64=packed(bad)))

    def test_server_verification_rejects_extra_fields(self):
        extra = public.encoded(dict(json.loads(self.raw), notes='private'))
        with self.assertRaises(ValueError):
            publish_relay.accept(gzip.compress(extra), self.base / 'relay')
        self.assertEqual(self.stats, publish_relay.accept(gzip.compress(self.raw), self.base / 'relay'))
        self.assertEqual(len(list((self.base / 'relay').glob('*.json.gz'))), 1)

    def test_opt_in_rejects_stale_and_missing_if_match(self):
        self.assertIsNone(online.OnlinePublisher.configured(self.store, self.base))
        (self.local / 'config.json').write_text('{"enabled":true,"relay":"ssh"}')
        self.assertEqual(online.OnlinePublisher.configured(self.store, self.base).relay, 'ssh')
        for stale in ('old-version', '*', None):
            with self.assertRaises(ValueError):
                self.pub.start(stale, 'admin')

    def test_dedupe_double_click_and_unchanged_online_version(self):
        latch, release = threading.Event(), threading.Event()

        def read():
            latch.set()
            release.wait(3)
            return self.before
        with patch.object(git, 'current', side_effect=read), patch.object(git, 'verified', return_value=True), \
                patch.object(git, 'upload') as upload, patch.object(git, 'dispatch') as dispatch:
            v = self.store.tables_version()
            self.pub.start(v, 'admin')
            self.assertTrue(latch.wait(2))
            worker = self.pub.worker
            self.assertTrue(self.pub.start(v, 'admin')['active'])
            self.assertIs(self.pub.worker, worker)
            release.set()
            worker.join(3)
            self.assertTrue(self.pub.status()['unchanged'])
            self.assertEqual(self.pub.status()['phase'], 'success')
            dispatch.assert_not_called()
            upload.assert_not_called()

    def test_verified_change_requires_remote_readback(self):
        self.insert_week()
        seen = {}

        def upload(data, sha):
            seen.update(public.inspect_snapshot(data, sha), publishedAt=self.before['publishedAt'])
        with patch.object(git, 'current', side_effect=lambda: seen or self.before), \
                patch.object(git, 'upload', side_effect=upload), patch.object(git, 'dispatch', return_value=901) as dispatch, \
                patch.object(git, 'api', return_value={'status': 'completed', 'conclusion': 'success'}), \
                patch.object(git, 'verified', return_value=True) as verify:
            state = self.run_job()
            self.assertEqual(state['phase'], 'success')
            self.assertFalse(state['unchanged'])
            dispatch.assert_called_once_with(seen['sha256'], self.stats['sha256'])
            verify.assert_called_once()
            self.assertEqual(state['weekRows'], 1)
            self.assertEqual(json.loads((self.local / 'last.json').read_bytes())['runId'], 901)

    def test_cloud_offline_stops_before_upload(self):
        self.pub.relay = 'ssh'
        with patch.object(git, 'current', return_value=self.before), patch.object(git, 'upload') as upload:
            self.assertEqual(self.run_job()['phase'], 'error')
            upload.assert_not_called()

    def test_open_after_restart_resumes_only_verification(self):
        (self.local / 'last.json').write_bytes(public.encoded(dict(self.before, active=True, phase='deploying', runId=42)))
        with patch.object(git, 'api', return_value={'status': 'completed', 'conclusion': 'success'}), \
                patch.object(git, 'current', return_value=self.before), patch.object(git, 'verified', return_value=True), \
                patch.object(git, 'dispatch') as dispatch:
            recovered = online.OnlinePublisher(self.store, self.local, 'local')
            recovered.worker.join(2)
            self.assertEqual(recovered.status()['phase'], 'success')
            dispatch.assert_not_called()

    def test_prior_week_loss_stops_before_upload(self):
        old = copy.deepcopy(self.before)
        old['weeks']['202646'] += 1
        with patch.object(git, 'current', return_value=old), patch.object(git, 'upload') as upload:
            result = self.run_job()
            self.assertEqual(result['phase'], 'error')
            self.assertIn('历史周', result['message'])
            upload.assert_not_called()

    def test_actions_does_not_override_a_newer_snapshot(self):
        with patch.dict(os.environ, NEXT_SNAPSHOT='c' * 64, PRIOR_SNAPSHOT='d' * 64), \
                patch.object(git, 'current', return_value=self.before), patch.object(git, 'release_assets', return_value={}), \
                patch.object(git, 'fetch_snapshot') as fetch:
            with self.assertRaisesRegex(ValueError, '更新版本'):
                stage_online.deploy()
            fetch.assert_not_called()

    def test_staged_pages_keep_previous_asset_and_no_operational_files(self):
        folder = self.base / 'dist'
        (folder / 'assets').mkdir(parents=True)
        (folder / 'prd').mkdir()
        for path in [folder / 'index.html', folder / 'prd/index.html']:
            path.touch()
        self.insert_week()
        data, stats, _ = online.capture(self.store, self.store.tables_version(), 'admin')
        stage_online.stage(folder, data, self.raw, self.before)
        items = folder / 'published'
        self.assertEqual(len(list(items.iterdir())), 3)
        self.assertEqual((items / (self.stats['sha256'] + '.json')).read_bytes(), self.raw)
        self.assertEqual(json.loads((items / 'current.json').read_bytes())['sha256'], stats['sha256'])

    def test_full_excel_replayed_without_row_id_skips_only_exact_display_rows(self):
        name = '看板价格表'
        cols, rows = self.store.export_rows(name)
        exact = dict(rows[0], 行ID='')
        fresh = dict(exact, 周='2026W49', 采集日期='2026-12-02')
        sheet = xlsx_io.write_xlsx(cols, [exact, fresh], name)
        preview = self.store.import_bytes(name, sheet, dry_run=True, echo=True)
        self.assertEqual(preview['summary'], {'unchanged': 1, 'new': 1, 'error': 0, 'update': 0})
        self.assertEqual(len(preview['parsedRows']), 1)
        self.assertEqual(self.store.import_bytes(name, sheet)['summary'], preview['summary'])
        before = self.store.tables_version()
        self.assertEqual(self.store.import_bytes(name, sheet)['summary']['unchanged'], 2)
        self.assertEqual(before, self.store.tables_version())

    def test_display_replay_does_not_mask_price_link_or_duplicate_conflicts(self):
        name = '看板价格表'
        cols, rows = self.store.export_rows(name)
        exact = dict(rows[0], 行ID='')
        for key, value in [('平台成交价', '888'), ('链接', 'https://example.org/changed')]:
            sheet = xlsx_io.write_xlsx(cols, [dict(exact, **{key: value})], name)
            self.assertEqual(self.store.import_bytes(name, sheet, dry_run=True)['summary']['error'], 1)
        duplicate = xlsx_io.write_xlsx(cols, [exact, exact], name)
        self.assertEqual(self.store.import_bytes(name, duplicate, dry_run=True)['summary']['error'], 1)
        self.assertEqual(self.store.validate(name, [(2, exact)])[0]['status'], 'error')
        raw_cols, raw_rows = self.store.export_rows('价格主表')
        raw_file = xlsx_io.write_xlsx(raw_cols, [dict(raw_rows[0], 行ID='')], '价格主表')
        self.assertEqual(self.store.import_bytes('价格主表', raw_file, dry_run=True)['summary']['error'], 1)
