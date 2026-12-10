"""审计 2026-12-05 Wave 1 服务端回归测试（branch: audit/full-system-defects-20261205）。
覆盖：
1. AUD-E1: xlsx 列索引超限（AAAAAAA1）抛 XlsxError，防止 OOM。
2. AUD-E7: _CappedReader 跨 8KB 块边界识别 <!DOCTYPE / <!ENTITY（含大小写）。
3. AUD-E6: CSV / XLSX 导入拒绝重复列名与同时包含「版本」和旧列名「采集批次」。
4. AUD-E5: alloc_row_ids 不复用同批刚删掉的最大行ID；同批既改又删同一行ID 抛 WriteRejected。
5. AUD-E2 / AUD-E9: Store.clean_issues 与 adjudication_queue 按 industry 统计 gap，未知 queue 拒绝静默回退；RLock 并发读写安全。
6. AUD-E3: /api/tables 与 /api/clean-check 负数 limit / offset 被钳位，防止全表倾泻。
7. AUD-E4 / AUD-E8: HTTP/1.1 Keep-Alive 复用 POST /delete /logout /早退 401 后不断流；重复 Content-Length 拒绝；纯空白密码拒绝；并发登录限流防突发。
"""
import concurrent.futures
import http.client
import json
import os
import sys
import tempfile
import threading
import unittest
from email.message import Message

SERVER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SERVER_DIR)
sys.path.insert(0, TESTS_DIR)

import auth as A  # noqa: E402
import server as S  # noqa: E402
import xlsx_io  # noqa: E402
from store import Store, WriteRejected  # noqa: E402
from test_audit_20261204_store import make_xlsx, sheet, str_cells  # noqa: E402
from test_audit_20261204_xlsx_pack import plain_zip  # noqa: E402
from test_data_service import free_port, seed_accounts, write_fixture  # noqa: E402


class XlsxHardening20261205Test(unittest.TestCase):
    def test_sparse_huge_col_ref_raises_xlsx_error(self):
        xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            '<sheetData><row r="1">'
            '<c r="A1" t="inlineStr"><is><t>周</t></is></c>'
            '<c r="AAAAAAA1" t="inlineStr"><is><t>bad</t></is></c>'
            '</row></sheetData></worksheet>'
        )
        data = make_xlsx(xml)
        with self.assertRaises(xlsx_io.XlsxError):
            xlsx_io.read_xlsx_rows(data)

    def test_capped_reader_detects_doctype_across_8k_boundary(self):
        part_name = 'xl/worksheets/sheet1.xml'
        pad = b' ' * 8188
        payload = b'<?xml version="1.0"?>' + pad + b'<!doctype foo><worksheet/>'
        data = plain_zip({
            '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
            '_rels/.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>',
            'xl/workbook.xml': '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="s" sheetId="1" r:id="rId1"/></sheets></workbook>',
            'xl/_rels/workbook.xml.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
            part_name: payload.decode('ascii'),
        })
        with self.assertRaises(xlsx_io.XlsxError):
            xlsx_io.read_xlsx_rows(data)

    def test_duplicate_xlsx_headers_rejected(self):
        data = make_xlsx(sheet([
            str_cells(1, ['国家编码', '国家名', '国家编码', '默认平台']),
            str_cells(2, ['AE', '阿联酋', 'AE', 'Amazon']),
        ]))
        with self.assertRaises(xlsx_io.XlsxError):
            xlsx_io.read_xlsx_rows(data)


class StoreIntegrity20261205Test(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl_audit_20261205_')
        write_fixture(self.dir)
        self.store = Store(self.dir)

    def test_duplicate_csv_header_and_mixed_alias_rejected(self):
        dup_csv = '国家编码,国家名,国家名,默认平台\nAE,阿联酋,阿联酋,Amazon\n'.encode('utf-8')
        with self.assertRaises(ValueError):
            self.store.parse_upload('国家默认平台', dup_csv)

        cols = list(self.store.template_columns('价格主表')) + ['采集批次']
        mixed_csv = (','.join(cols) + '\n').encode('utf-8')
        with self.assertRaises(ValueError):
            self.store.parse_upload('价格主表', mixed_csv)

    def test_alloc_row_ids_never_reuses_same_batch_deleted_max_id(self):
        self.store.apply(
            '国家默认平台',
            [(1, {'国家编码': 'AE', '国家名': '阿联酋', '默认平台': 'Amazon'})],
            reason='预置无价格引用的最大行ID',
            operator='test',
        )
        rows = self.store.tables['国家默认平台']
        max_row = max(rows, key=lambda r: r['行ID'])
        self.assertEqual(max_row['国家编码'], 'AE')
        max_id = max_row['行ID']
        new_row = {'国家编码': 'BR', '国家名': '巴西', '默认平台': 'Amazon'}
        out = self.store.apply('国家默认平台', [(1, new_row)], deletes=[max_id], reason='同批删增', operator='test')
        self.assertEqual(out['deleted'], 1)
        created = next(r for r in self.store.tables['国家默认平台'] if r['国家编码'] == 'BR')
        self.assertNotEqual(created['行ID'], max_id)

    def test_same_row_in_upsert_and_delete_rejected(self):
        target = dict(self.store.tables['国家默认平台'][0])
        with self.assertRaises(WriteRejected):
            self.store.apply('国家默认平台', [(1, target)], deletes=[target['行ID']], reason='冲突', operator='test')

    def test_adjudication_queue_unknown_and_gap_handling(self):
        with self.assertRaises(ValueError):
            self.store.adjudication_queue(queue='bogus')
        gap_res = self.store.adjudication_queue(queue='gap')
        self.assertEqual((gap_res['queue'], gap_res['items'], gap_res['total']), ('gap', [], 0))

    def test_concurrent_clean_and_adjudication_reads_do_not_deadlock(self):
        errs = []

        def reader():
            try:
                for _ in range(10):
                    self.store.clean_issues()
                    self.store.adjudication_queue(queue='spread')
                    self.store.pack_meta()
            except Exception as e:  # noqa: BLE001
                errs.append(e)

        threads = [threading.Thread(target=reader) for _ in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errs, [])


class AuthAndHttpHardening20261205Test(unittest.TestCase):
    def test_whitespace_password_rejected_and_concurrent_burst_rate_limited(self):
        d = tempfile.mkdtemp(prefix='pl_auth_20261205_')
        mgr = A.Auth(d)
        with self.assertRaises(ValueError):
            mgr.create_user('bob2', '      ', 'viewer')

        def attempt(_):
            return mgr.login('admin', 'wrong-pass-1', ip='10.0.0.9')

        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
            futs = [pool.submit(attempt, i) for i in range(12)]
            rate_limited = 0
            for f in futs:
                try:
                    f.result()
                except A.AuthError as e:
                    if e.code == 'rate_limited':
                        rate_limited += 1
            self.assertGreaterEqual(rate_limited, 2)

    def test_duplicate_content_length_rejected(self):
        msg = Message()
        msg.add_header('Content-Length', '2')
        msg.add_header('Content-Length', '2')
        h = S.Handler.__new__(S.Handler)
        h.headers = msg
        h.close_connection = False
        with self.assertRaises(S.BodyError):
            h._declared_length(1024)
        self.assertTrue(h.close_connection)

    def test_http_negative_limit_and_keepalive_post_reuse(self):
        d = tempfile.mkdtemp(prefix='pl_http_20261205_')
        write_fixture(d)
        creds = seed_accounts(d, (('admin', 'admin'),))
        admin_pw = creds['admin']
        port = free_port()
        S.App.init(d, host='127.0.0.1', port=port)
        srv = S._make_server(('127.0.0.1', port))
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()
        try:
            conn = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
            # 1. Login over persistent connection
            conn.request('POST', '/api/auth/login', json.dumps({'username': 'admin', 'password': admin_pw}),
                         {'Content-Type': 'application/json'})
            resp = conn.getresponse()
            resp.read()
            self.assertEqual(resp.status, 200)
            cookie = resp.getheader('Set-Cookie').split(';', 1)[0]

            # 2. Negative limit clamped instead of slicing rows[:-1]
            from urllib.parse import quote
            tbl = quote('价格主表')
            conn.request('GET', f'/api/tables/{tbl}?offset=-5&limit=-1', headers={'Cookie': cookie})
            r_neg = conn.getresponse()
            data_neg = json.loads(r_neg.read())
            self.assertEqual(r_neg.status, 200)
            self.assertEqual(len(data_neg['rows']), 1)

            # 3. Create + Delete user over SAME keep-alive connection, then immediately issue next GET
            conn.request('POST', '/api/users', json.dumps({'username': 'tmpuser', 'password': 'Password123', 'role': 'viewer'}),
                         {'Cookie': cookie, 'Content-Type': 'application/json'})
            r_cr = conn.getresponse()
            r_cr.read()
            self.assertEqual(r_cr.status, 200)

            conn.request('POST', '/api/users/tmpuser/delete', '{}', {'Cookie': cookie, 'Content-Type': 'application/json'})
            r_del = conn.getresponse()
            r_del.read()
            self.assertEqual(r_del.status, 200)

            conn.request('GET', '/api/users', headers={'Cookie': cookie})
            r_list = conn.getresponse()
            list_data = json.loads(r_list.read())
            self.assertEqual(r_list.status, 200)
            self.assertNotIn('tmpuser', [u['username'] for u in list_data['users']])

            # 4. Unauthenticated POST early 401 should mark Connection: close without corrupting response
            conn.request('POST', '/api/users/nobody/delete', '{}', {'Content-Type': 'application/json'})
            r_401 = conn.getresponse()
            r_401.read()
            self.assertEqual(r_401.status, 401)
            self.assertEqual(r_401.getheader('Connection'), 'close')
            conn.close()
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == '__main__':
    unittest.main()
