"""Local-only tests. No GitHub credentials, cloud account or live tables required."""
import base64
import copy
import gzip
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE), str(HERE.parent.parent / 'scripts')]
import online_publish as online  # noqa: E402
import pages_markets  # noqa: E402
import pages_transport as git  # noqa: E402
import public_snapshot as public  # noqa: E402
import publish_relay  # noqa: E402
import stage_online  # noqa: E402
import verify_cloud  # noqa: E402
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
            path.write_text('<html><head></head></html>')
        self.insert_week()
        data, stats, _ = online.capture(self.store, self.store.tables_version(), 'admin')
        stage_online.stage(folder, data, self.raw, self.before)
        items = folder / 'published'
        self.assertEqual({f.name for f in items.iterdir()},
                         {'current.json', 'markets', self.stats['sha256'] + '.json', stats['sha256'] + '.json'})
        self.assertEqual((items / (self.stats['sha256'] + '.json')).read_bytes(), self.raw)
        self.assertEqual((items / (stats['sha256'] + '.json')).read_bytes(), data)
        live = json.loads((items / 'current.json').read_bytes())
        self.assertEqual({k: live[k] for k in stats}, stats)
        self.assertLess(len(public.encoded(live)), 1024)
        index = (items / 'markets' / (live['marketIndex'] + '.json')).read_bytes()
        self.assertEqual(public.digest(index), live['marketIndex'])
        self.assertIn(index, (folder / 'index.html').read_bytes())
        info = json.loads(index)
        self.assertEqual(info['snapshot'], stats['sha256'])
        self.assertEqual(set(info['markets']), {'SA', 'DE'})
        self.assertEqual(sum(p['rows'] for p in info['markets'].values()), stats['rows'])
        with patch.object(git, 'read_site', return_value=public.encoded(live)):
            self.assertEqual(git.current()['sha256'], stats['sha256'])

    def test_market_projection_preserves_decoded_rows_and_rebuilds_previous_market(self):
        # Include nontrivial sparse dictionaries and simulated sales in the public fixture.
        pack = json.loads(self.raw)
        facts = public._unpack(pack['factPackB64'])
        facts['dict']['url'] = ['', 'https://shop.example/de', 'https://shop.example/sa']
        facts['cols']['url'] = [1 if facts['channels'][k].startswith('DE:') else 2 for k in facts['cols']['h']]
        pack['factPackB64'] = packed(facts)
        pack['salesPackB64'] = packed({'dict': {'cc': ['DE', 'SA'], 'model': ['M'], 'cat': [''],
                                                'period': ['202648'], 'type': ['simulated']},
                                      'rows': [[0, 0, 0, 0, 0, 0, 3, 0], [1, 0, 0, 0, 0, 0, 8, 0]]})
        data = public.encoded(pack)

        def decoded(source, country):
            lookups = dict(source['dict'], w=source['weeks'], s=source['skus'], h=source['channels'])
            return [{k: lookups[k][col[i]] if k in lookups else col[i] for k, col in source['cols'].items()}
                    for i, h in enumerate(source['cols']['h']) if source['channels'][h].startswith(country + ':')]

        def shell(name):
            folder = self.base / name
            (folder / 'assets').mkdir(parents=True)
            (folder / 'prd').mkdir()
            (folder / 'index.html').write_text('<head></head>')
            (folder / 'prd/index.html').touch()
            return folder

        first = shell('first')
        stage_online.stage(first, data)
        before = json.loads((first / 'published/current.json').read_bytes())
        second = shell('second')
        stage_online.stage(second, self.raw, data, before)
        target = second / 'published/markets'
        old = json.loads((target / (before['marketIndex'] + '.json')).read_bytes())
        for cc, item in old['markets'].items():
            raw = (target / (item['sha256'] + '.json')).read_bytes()
            stats = public.inspect_snapshot(raw, item['sha256'])
            self.assertEqual(item, {key: stats[key] for key in ('size', 'rows', 'sha256')})
            shard = json.loads(raw)
            self.assertEqual(shard['dims'], pack['dims'])
            part = public._unpack(shard['factPackB64'])
            self.assertEqual(decoded(part, cc), decoded(facts, cc))
            self.assertEqual(part['dict']['url'], ['https://shop.example/' + cc.lower()])
            sales = public._unpack(shard['salesPackB64'])
            self.assertEqual([sales['dict']['cc'][r[0]] for r in sales['rows']], [cc])

    def test_fast_catalog_keeps_irregular_rows_and_repeated_values(self):
        original = {'dims': {'regular': [{'product': 'A', 'tags': [0]}, {'product': 'A', 'tags': None}],
                             'mixed': [{'a': None}, {}], 'empty': [], 'tier': {'ladders': {}}}, 'v': 2}
        compact = pages_markets._column_catalog(original)
        self.assertEqual(compact['columns'], {'regular': {'product': ['A', 'A'], 'tags': [[0], None]}})
        self.assertEqual(compact['dims'], {k: v for k, v in original['dims'].items() if k != 'regular'})
        self.assertIn('regular', original['dims'])

    def test_offset_pack_changes_only_safe_integer_references(self):
        facts = {'cols': {'rid': [9001, 9001, 5], 'shot': [1, 2, 1], 'url': [7, 5, 0],
                          'p': [1.99, None, 1.79], 'fx': [1.0, 1.5, 1.25]}, 'dict': {'seller': ['a']}}
        before = copy.deepcopy(facts)
        compact = public._unpack(pages_markets._offset_pack(facts))
        self.assertEqual(compact['offsets'], {'rid': [9001, 0, -8996], 'shot': [1, 1, -1], 'url': [7, -2, -5]})
        self.assertEqual(compact['cols'], {'p': facts['cols']['p'], 'fx': facts['cols']['fx']})
        self.assertEqual(facts, before)
        for bad in (-1, 0.5, 2**53, None, True):
            facts['cols']['rid'][0] = bad
            self.assertIsNone(pages_markets._offset_pack(facts))

    def test_market_windows_follow_calendar_and_preserve_the_original_release(self):
        # An empty W47 must not pull W43 into the first eight calendar weeks.
        pack = json.loads(self.raw)
        facts = public._unpack(pack['factPackB64'])
        cols = facts['cols']
        first = next(i for i, h in enumerate(cols['h']) if facts['channels'][h].startswith('SA:'))
        pack['dims']['time'] = [dict(pack['dims']['time'][0], week_id=str(w)) for w in range(202642, 202653)]
        facts['weeks'] = ['202642', '202643', '202644', '202649', '202651']
        facts['cols'] = {k: [v[first]] * 5 for k, v in cols.items()}
        facts['cols'].update(w=[4, 0, 2, 1, 3], rid=[5, 1, 3, 2, 4],
                             p=[1000, 1200, 1400, 1600, 1800], fx=[1] * 5)
        pack['factPackB64'] = packed(facts)
        pack['salesPackB64'] = packed({'dict': {'cc': ['SA'], 'model': ['M'], 'cat': [''],
                                                'period': ['2026044', '202643', '202651'], 'type': ['simulated']},
                                      'rows': [[0, 0, 0, 0, 0, i, 8, 0] for i in (0, 1, 2)]})
        data, target = public.encoded(pack), self.base / 'windows'
        stats = public.inspect_snapshot(data)
        index = json.loads(pages_markets.build_market_index(target, data, stats))

        def asset(ref):
            raw = (target / (ref['sha256'] + '.json')).read_bytes()
            self.assertEqual((len(raw), public.digest(raw)), (ref['size'], ref['sha256']))
            return json.loads(raw)

        entry = index['markets']['SA']
        self.assertEqual((entry['start'], entry['recent']['rows'], entry['history']['rows']), ('202644', 3, 2))
        recent, old = asset(entry['recent']), asset(entry['history'])
        self.assertEqual(public._unpack(recent['factPackB64'])['cols']['rid'], [5, 3, 4])
        self.assertEqual(public._unpack(old['factPackB64'])['cols']['rid'], [1, 2])
        self.assertEqual((old['priceOrder'], old['salesOrder']), ('01010', '010'))
        self.assertEqual([r[5] for r in public._unpack(recent['salesPackB64'])['rows']], [0, 2])
        self.assertEqual([r[5] for r in public._unpack(old['salesPackB64'])['rows']], [1])
        self.assertEqual(list(recent['basis']['medians'].values()), [1400])
        self.assertEqual(list(recent['basis']['scopes'].values()),
                         [dict(fromWeek='202642', toWeek='202651', records=5)])
        catalog = asset(index['catalog'])
        compact = asset(index['columnCatalog'])
        for name, columns in compact.pop('columns').items():
            compact['dims'][name] = [dict(zip(columns, row)) for row in zip(*columns.values())]
        self.assertEqual(compact, catalog)
        self.assertEqual(catalog['dims']['time'], pack['dims']['time'])
        self.assertNotIn('factPackB64', catalog)
        self.assertNotIn('salesPackB64', catalog)
        # Old tabs can still verify and read the unsplit market and its old index.
        self.assertEqual(public._unpack(asset(entry)['factPackB64'])['cols']['rid'], [5, 1, 3, 2, 4])
        legacy = {k: entry[k] for k in ('sha256', 'size', 'rows')}
        old_index = public.encoded(dict(snapshot=stats['sha256'], markets={'SA': legacy}))
        self.assertEqual((target / (public.digest(old_index) + '.json')).read_bytes(), old_index)

        # Prices and simulated sales can start in different weeks. A segment
        # with zero price rows still has a digest and a valid empty fact pack.
        facts['cols']['w'] = [4, 2, 2, 3, 3]
        pack['factPackB64'] = packed(facts)
        data = public.encoded(pack)
        sales_only = json.loads(pages_markets.build_market_index(target, data, public.inspect_snapshot(data)))
        ref = sales_only['markets']['SA']['history']
        self.assertEqual(ref['rows'], 0)
        self.assertFalse(public._unpack(asset(ref)['factPackB64'])['cols']['w'])
        self.assertEqual(len(public._unpack(asset(ref)['salesPackB64'])['rows']), 1)

    def test_reject_market_conflict_before_writing_version(self):
        pack = json.loads(self.raw)
        pack['dims']['channel'][0]['country_code'] = 'ZZ'
        folder = self.base / 'conflict'
        (folder / 'assets').mkdir(parents=True)
        (folder / 'prd').mkdir()
        (folder / 'index.html').touch()
        (folder / 'prd/index.html').touch()
        with self.assertRaisesRegex(ValueError, '渠道与市场'):
            stage_online.stage(folder, public.encoded(pack))
        self.assertFalse((folder / 'published/current.json').exists())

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

    def cloud_environment(self):
        example = b'-----BEGIN OPENSSH PRIVATE KEY-----\nfixture\n-----END OPENSSH PRIVATE KEY-----\n'
        config = {'address': '8.8.8.8', 'host_key': 'ssh-ed25519 ' + 'A' * 68,
                  'identity': base64.b64encode(example).decode()}
        return {'PRICEAGENT_RELAY': base64.b64encode(public.encoded(config)).decode(),
                'GITHUB_REPOSITORY': git.REPO, 'GITHUB_REF': 'refs/heads/main',
                'GITHUB_SHA': 'a' * 40, 'GITHUB_EVENT_NAME': 'workflow_dispatch', 'GH_TOKEN': 'fixture',
                'NEXT_SNAPSHOT': self.stats['sha256'], 'PRIOR_SNAPSHOT': self.stats['sha256']}

    def test_cloud_recovers_missing_part_and_rechecks_an_existing_archive(self):
        (self.local / 'ssh_config').touch()
        remote = self.base / 'remote'
        remote.mkdir()
        lost = {'2'}
        operations = []

        def transport(args, *, input, capture_output, timeout):
            op = input.split(b' ', 2)[1].decode()
            operations.append(op)
            if op in lost:
                lost.remove(op)
                raise subprocess.TimeoutExpired('ssh', timeout)
            receipt = publish_relay.receive(input, remote)
            return subprocess.CompletedProcess(args, 0, public.encoded(receipt))

        def send():
            publish_relay.stage_remote(self.raw, self.stats, self.local)

        with patch.object(publish_relay.subprocess, 'run', transport):
            with self.assertRaisesRegex(ValueError, '腾讯云'):
                send()
            self.assertFalse(list(remote.glob('*.json.gz')))
            self.assertNotIn('finish', operations)
            operations.clear()
            send()
            self.assertEqual(operations, ['check', '2', 'finish'])
            archive = remote / (self.stats['sha256'] + '.json.gz')
            self.assertEqual(gzip.decompress(archive.read_bytes()), self.raw)
            self.assertFalse(list(remote.glob('.part-*')))
            operations.clear()
            send()
            self.assertEqual(operations, ['check'])
            archive.write_bytes(b'invalid gzip')
            operations.clear()
            send()
            self.assertEqual(len(operations), publish_relay.PARTS + 2)
            self.assertEqual(gzip.decompress(archive.read_bytes()), self.raw)

    def test_cloud_rejects_bad_slots_and_digest_without_installing_a_snapshot(self):
        folder = self.base / 'staged'
        folder.mkdir()
        sha = self.stats['sha256']
        for request in (b'', b'PA1 check ../file\n', b'PA1 0 ' + sha.encode() + b'\nbad',
                        f'PA1 {publish_relay.PARTS} {sha}\n'.encode() + self.raw,
                        f'PA1 check {sha}\nextra'.encode(), f'PA1 finish {sha}\n'.encode()):
            with self.assertRaises(ValueError):
                publish_relay.receive(request, folder)
        self.assertFalse(list(folder.iterdir()))
        zipped = gzip.compress(self.raw, mtime=0)
        n = publish_relay.PARTS
        for i in range(n):
            part = zipped[i * len(zipped) // n:(i + 1) * len(zipped) // n]
            publish_relay.receive(f'PA1 {i} {public.digest(part)}\n'.encode() + part, folder)
        with self.assertRaises(ValueError):
            publish_relay.receive(b'PA1 finish ' + b'a' * 64 + b'\n', folder)
        self.assertFalse(list(folder.glob('*.json.gz')))
        self.assertEqual(publish_relay.receive(f'PA1 finish {sha}\n'.encode(), folder), self.stats)
        self.assertEqual(publish_relay.receive(zipped, folder), self.stats)

    def test_cloud_cannot_approve_an_inconsistent_final_receipt(self):
        (self.local / 'ssh_config').touch()
        def reply(args, *, input, **kwargs):
            op = input.split(b' ', 2)[1]
            if op == b'check':
                value = {'parts': [''] * publish_relay.PARTS}
            elif op == b'finish':
                value = dict(self.stats, weekRows=0)
            else:
                value = {'received': public.digest(input.split(b'\n', 1)[1])}
            return subprocess.CompletedProcess(args, 0, public.encoded(value))
        with patch.object(publish_relay.subprocess, 'run', reply), self.assertRaisesRegex(ValueError, '腾讯云'):
            publish_relay.stage_remote(self.raw, self.stats, self.local)

    def test_actions_check_scopes_the_credential_to_one_receiver(self):
        paths = []

        def check(data, stats, folder):
            paths.append(folder)
            self.assertNotIn('PRICEAGENT_RELAY', os.environ)
            self.assertNotIn('GH_TOKEN', os.environ)
            self.assertEqual((folder / 'key').stat().st_mode & 0o777, 0o600)
            self.assertIn('IdentityAgent none', (folder / 'ssh_config').read_text())
            self.assertEqual(public.inspect_snapshot(data), stats)
            self.assertEqual(publish_relay.accept(gzip.compress(data), self.base / 'remote'), stats)

        with patch.dict(os.environ, self.cloud_environment()), patch.object(git, 'current', return_value=self.before), \
                patch.object(git, 'fetch_snapshot', return_value=(self.raw, self.stats)), \
                patch.object(git, 'api', return_value={'sha': 'a' * 40}), patch.object(verify_cloud, 'stage_remote', check):
            verify_cloud.verify()
        self.assertEqual(len(paths), 1)
        self.assertFalse(paths[0].exists())

    def test_cloud_receipt_cannot_be_skipped_when_unavailable(self):
        with patch.dict(os.environ, self.cloud_environment()), patch.object(git, 'current', return_value=self.before), \
                patch.object(git, 'fetch_snapshot', return_value=(self.raw, self.stats)), \
                patch.object(git, 'api', return_value={'sha': 'a' * 40}), patch.object(verify_cloud.time, 'sleep'), \
                patch.object(verify_cloud, 'stage_remote', side_effect=ValueError('unavailable')) as remote:
            with self.assertRaisesRegex(ValueError, 'unavailable'):
                verify_cloud.verify()
            self.assertEqual(remote.call_count, 3)
            self.assertFalse(remote.call_args.args[2].exists())

    def test_cloud_rejects_wrong_source_and_changed_snapshot_before_transfer(self):
        for change in [{'GITHUB_REPOSITORY': 'unrelated/repo'}, {'GITHUB_REF': 'refs/heads/other'},
                       {'PRICEAGENT_RELAY': ''}, {'GITHUB_EVENT_NAME': 'pull_request'},
                       {'NEXT_SNAPSHOT': 'b' * 64, 'PRIOR_SNAPSHOT': 'c' * 64}]:
            with patch.dict(os.environ, dict(self.cloud_environment(), **change)), \
                    patch.object(git, 'current', return_value=self.before), patch.object(git, 'fetch_snapshot') as fetch:
                with self.assertRaises(ValueError):
                    verify_cloud.verify()
                fetch.assert_not_called()
