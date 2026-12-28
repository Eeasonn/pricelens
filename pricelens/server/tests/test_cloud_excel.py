"""Cloud import and operator regression tests, always with isolated synthetic data."""
import gzip
import io
import json
from pathlib import Path
import socket
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE), str(HERE.parent.parent / 'scripts')]
import cloud_channel as wire  # noqa: E402
import cloud_import as cloud  # noqa: E402
import dashboard_publish  # noqa: E402
import pages_transport as github  # noqa: E402
import public_snapshot as public  # noqa: E402
import publish_excel as client  # noqa: E402
import xlsx_io  # noqa: E402
from test_data_service import fixture_tables  # noqa: E402


def book(rows):
    return xlsx_io.write_xlsx(cloud.COLUMNS, rows, cloud.TABLE)


class PrivateImportTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.path = self.folder / 'receipt.json'
        raw, _, _ = dashboard_publish.materialize_dashboard_tables(fixture_tables())
        self.db = {name: [{k: r.get(k, '') for k in spec['columns']} for r in raw[name]]
                   for name, spec in cloud.T.DASHBOARD_TABLES.items()}
        self.price = self.db[cloud.TABLE][0]
        self.new = dict(self.price, 行ID='', 周='2026W49', 采集日期='2026-12-02')
        self.data, self.stats = cloud._render(self.db)
        self.live = dict(self.stats, v=1, publishedAt='2026-12-10T12:00:00Z')
        self.sha = self.stats['sha256']
        self.blob = cloud._archive(self.db, self.data)
        self.assertEqual(self.exchange('initialize', self.sha, self.blob)[0]['stats'], self.stats)

    def exchange(self, action, version, payload=b''):
        return cloud.handle_file(self.folder, dict(action=action, version=version), payload)

    def test_append_and_replay_preserve_previous_version(self):
        workbook = book([self.new, dict(self.price, 行ID='')])
        info, _ = self.exchange('prepare', self.sha, workbook)
        target = info['stats']['sha256']
        self.assertEqual(info['summary']['new'], 1)
        self.assertEqual(info['summary']['unchanged'], 1)
        self.assertEqual(info['stats']['rows'], self.stats['rows'] + 1)
        self.assertEqual(info['stats']['week'], '202649')
        self.assertEqual(self.exchange('prepare', self.sha, workbook)[0], info)
        replay, _ = self.exchange('prepare', target, workbook)
        self.assertEqual(replay['summary']['unchanged'], 2)
        self.assertEqual(replay['stats'], info['stats'])
        self.assertEqual(gzip.decompress(self.exchange('fetch', self.sha)[1]), self.data)
        projected = gzip.decompress(self.exchange('fetch', target)[1])
        self.assertEqual(public.inspect_snapshot(projected), info['stats'])
        self.assertNotIn(b'xl/worksheets', projected)
        self.assertEqual(len(list(self.folder.glob('*.zip'))), 2)

    def test_validate_only_and_invalid_batch_never_advance(self):
        stats, _ = self.exchange('validate', self.sha, book([self.new]))
        self.assertEqual(stats['summary']['new'], 1)
        for bad in [book([]), book([self.new, self.new]), book([self.new, dict(self.price, 链接='https://example.org/x')]),
                    book([dict(self.price, 周='2026W49', 采集日期='2026-12-02')]),
                    book([dict(self.new, 链接='https://example.org/?token=x')]),
                    xlsx_io.write_xlsx(['周'], [{'周': '2026W49'}]), b'not a workbook']:
            with self.assertRaises(ValueError):
                self.exchange('prepare', self.sha, bad)
        self.assertEqual(self.exchange('status', self.sha)[0]['stats'], self.stats)
        self.assertEqual(len(list(self.folder.glob('*.zip'))), 1)

    def test_only_matching_id_can_correct_price(self):
        changed = dict(self.price, 平台成交价='2925', **{'平台成交价(美元)': '780'})
        with self.assertRaises(ValueError):
            self.exchange('prepare', self.sha, book([dict(changed, 行ID='')]))
        info, _ = self.exchange('prepare', self.sha, book([changed]))
        self.assertEqual(info['summary']['update'], 1)
        self.assertIn('平台成交价', info['summary']['corrections'][0]['fields'])
        self.assertEqual(info['stats']['rows'], self.stats['rows'])
        self.assertNotEqual(info['stats']['sha256'], self.sha)

    def test_replay_of_correction_with_id_and_derived_dollar_prices(self):
        change = dict(self.price, 平台成交价='2925', **{'平台成交价(美元)': '', '平台划线价(美元)': ''})
        workbook = book([change])
        saved, _ = self.exchange('prepare', self.sha, workbook)
        self.assertEqual(saved['summary']['update'], 1)
        target = saved['stats']['sha256']
        for verb in ('validate', 'prepare'):
            replay, _ = self.exchange(verb, target, workbook)
            self.assertEqual(replay['summary']['unchanged'], 1)
            self.assertEqual(replay['summary']['update'], 0)
            self.assertEqual(replay['summary']['corrections'], [])
            self.assertEqual(replay['stats'], saved['stats'])
        mixed, _ = self.exchange('validate', target, book([change, self.new]))
        self.assertEqual((mixed['summary']['unchanged'], mixed['summary']['new']), (1, 1))
        updated, _ = self.exchange('validate', target, book([dict(change, 平台成交价='2850')]))
        self.assertEqual(updated['summary']['update'], 1)
        for rows in ([change, change], [dict(change, 行ID='P9999999')],
                     [dict(change, 链接='https://example.org/other')]):
            with self.assertRaises(ValueError):
                self.exchange('prepare', target, book(rows))
        self.assertEqual(len(list(self.folder.glob('*.zip'))), 2)

    def test_cannot_replace_baseline_or_supply_paths(self):
        for verb, version in [('initialize', self.sha), ('fetch', '../file'), ('prepare', 'c' * 64),
                              ('anything', self.sha)]:
            with self.assertRaises(ValueError):
                self.exchange(verb, version, self.blob)
        broken = io.BytesIO()
        with zipfile.ZipFile(broken, 'w') as z:
            z.writestr('../unauthorized', b'wrong')
        with self.assertRaises(ValueError):
            cloud._save(self.folder / ('4' * 64 + '.zip'), broken.getvalue())

    def run_client(self, rows, answer, change_while_publishing=False, dry=False):
        workbook = self.folder / 'test.xlsx'
        workbook.write_bytes(book(rows))
        def current():
            return self.live

        def consent(_message):
            if change_while_publishing:
                self.live = dict(self.live, sha256='0' * 64)
            return answer

        def upload(data, sha):
            actual = public.inspect_snapshot(data, sha)
            self.assertEqual(actual['rows'], self.stats['rows'] + 1)

        def dispatch(new, prior):
            self.assertEqual(prior, self.sha)
            self.live = dict(self.exchange('status', new)[0]['stats'], v=1, publishedAt='2026-12-21T14:52:00Z')
            return 42

        with patch.object(client, 'exchange', self.exchange), patch.object(github, 'current', current), \
                patch.object(github, 'upload', side_effect=upload) as uploaded, \
                patch.object(github, 'dispatch', side_effect=dispatch) as dispatched, \
                patch.object(github, 'api', return_value={'status': 'completed', 'conclusion': 'success'}), \
                patch.object(github, 'verified', return_value=True):
            try:
                return client._run(workbook, dry, self.path, consent)
            finally:
                self.assertEqual(uploaded.call_count, dispatched.call_count)
                if dry or not answer or change_while_publishing or rows == [self.price]:
                    uploaded.assert_not_called()
                else:
                    dispatched.assert_called_once()

    def test_operator_verifies_the_final_release_and_never_sends_workbook(self):
        self.assertIn('已核对 GitHub.io', self.run_client([self.new], True))
        receipt = json.loads(self.path.read_bytes())
        self.assertEqual(receipt['phase'], 'published')
        self.assertEqual(receipt['runId'], 42)
        self.assertEqual(receipt['stats']['sha256'], self.live['sha256'])

    def test_preview_cancel_repeat_and_race_do_not_publish(self):
        self.assertIn('仅校验', self.run_client([self.new], False, dry=True))
        self.assertIn('无需再次发布', self.run_client([self.price], True))
        self.assertIn('已取消', self.run_client([self.new], False))
        with self.assertRaisesRegex(ValueError, '更新'):
            self.run_client([self.new], True, change_while_publishing=True)

    def test_repo_permission_endpoint_has_no_trailing_slash(self):
        with patch.object(github, '_command', return_value=b'{}') as command:
            github.api('')
        self.assertEqual(command.call_args.args[0][-1], 'repos/' + github.REPO)


class CloudChannelTest(unittest.TestCase):
    def test_content_hash_size_and_partial_read(self):
        a, b = socket.socketpair()
        with a, b:
            wire.send(a, {'action': 'probe'}, b'book')
            self.assertEqual(wire.receive(b), ({'action': 'probe'}, b'book'))
            a.sendall(struct.pack('!I', wire.HEADER_LIMIT + 1))
            with self.assertRaises(ValueError):
                wire.receive(b)
            header = public.encoded(dict(length=5, digest='0' * 64))
            a.sendall(struct.pack('!I', len(header)) + header + b'wrong')
            with self.assertRaises(ValueError):
                wire.receive(b)
            a.sendall(struct.pack('!I', len(header)) + header + b'a')
            a.close()
            with self.assertRaises(EOFError):
                wire.receive(b)
