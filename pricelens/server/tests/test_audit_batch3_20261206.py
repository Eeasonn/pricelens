"""Batch 1 full-system backend audit regression tests (2026-12-06)."""
import csv
import io
import json
import os
import socket
import sys
import tempfile
import threading
import unittest
import urllib.parse
from datetime import date, timedelta
from http.server import ThreadingHTTPServer

SERVER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SERVER)
sys.path.insert(0, TESTS)

import auth as A  # noqa: E402
import pack_builder  # noqa: E402
import server as S  # noqa: E402
import tables as T  # noqa: E402
import xlsx_io  # noqa: E402
from store import Store  # noqa: E402
from test_audit_20261204_store import make_xlsx, sheet, str_cells  # noqa: E402
from test_audit_20261204_xlsx_pack import plain_zip  # noqa: E402
from test_data_service import PRICE_COLS, TempDataTest, fixture_tables, price_row  # noqa: E402


class Batch1BackendAuditTest(TempDataTest):
    def setUp(self):
        super().setUp()
        self.prev_lan = S.App.lan_mode
        self.prev_host = S.App.host
        S.App.init(self.dir, host='127.0.0.1', port=0)
        self.httpd = ThreadingHTTPServer(('127.0.0.1', 0), S.Handler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        S.App.lan_mode = self.prev_lan
        S.App.host = self.prev_host
        super().tearDown()

    def _raw_call(self, method, path, body=None, headers=None, cookie=None):
        import http.client
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=15)
        h = dict(headers or {})
        if cookie:
            h['Cookie'] = cookie
        if body is not None and not isinstance(body, (bytes, str)):
            body = json.dumps(body)
            h.setdefault('Content-Type', 'application/json')
        if isinstance(body, str):
            body = body.encode('utf-8')
        conn.request(method, path, body=body, headers=h)
        res = conn.getresponse()
        raw = res.read()
        hdrs = dict(res.getheaders())
        conn.close()
        return res.status, raw, hdrs

    def _login(self, user='admin', pw='123'):
        st, raw, hdrs = self._raw_call('POST', '/api/auth/login', {'username': user, 'password': pw})
        self.assertEqual(st, 200, raw)
        return hdrs['Set-Cookie'].split(';', 1)[0], json.loads(raw)

    def test_truncated_upload_eof_returns_400_and_never_wipes_table(self):
        cookie, _ = self._login('admin', '123')
        before_cnt = len(S.App.store.tables['大促表'])
        promo = urllib.parse.quote('大促表')
        # Send raw HTTP POST claiming Content-Length=5000, send only header line and close socket
        with socket.create_connection(('127.0.0.1', self.port), timeout=5) as sock:
            payload = '行ID,国家,促销名,开始,结束,关联平台\n'.encode('utf-8')
            req = (
                f'POST /api/tables/{promo}/import?mode=replace HTTP/1.1\r\n'
                f'Host: 127.0.0.1:{self.port}\r\n'
                f'Cookie: {cookie}\r\n'
                f'Content-Type: application/octet-stream\r\n'
                f'Content-Length: 5000\r\n'
                f'\r\n'
            ).encode('ascii') + payload
            sock.sendall(req)
            sock.shutdown(socket.SHUT_WR)
            resp = b''
            while True:
                chunk = sock.recv(4096)
                if not chunk:
                    break
                resp += chunk
        self.assertIn(b'400', resp.splitlines()[0])
        self.assertEqual(len(S.App.store.tables['大促表']), before_cnt)

    def test_first_login_password_change_is_not_forced_while_voluntary_change_works(self):
        # Even if legacy account data has must_change_password=True, API routes remain accessible
        S.App.auth.update_user('viewer', must_change_password=True, actor='admin')
        cookie, info = self._login('viewer', '123456')
        self.assertFalse(info.get('mustChangePassword'))

        st_pack, _, _ = self._raw_call('GET', '/api/pack', cookie=cookie)
        self.assertEqual(st_pack, 200)

        st_me, me_raw, _ = self._raw_call('GET', '/api/auth/me', cookie=cookie)
        self.assertEqual(st_me, 200)
        self.assertFalse(json.loads(me_raw).get('mustChangePassword'))

        # Voluntary password change remains supported
        st_pw, _, _ = self._raw_call('POST', '/api/auth/change-password', {'oldPassword': '123456', 'newPassword': 'NewViewer99'}, cookie=cookie)
        self.assertEqual(st_pw, 200)

        st_pack_ok, _, _ = self._raw_call('GET', '/api/pack', cookie=cookie)
        self.assertEqual(st_pack_ok, 200)

    def test_clean_check_config_accepts_numeric_or_string_without_500(self):
        cookie, _ = self._login('admin', '123')
        st, raw, _ = self._raw_call('POST', '/api/clean-check/config', {'config': {'outlier_factor': '2.5'}}, cookie=cookie)
        self.assertEqual(st, 200, raw)
        self.assertEqual(json.loads(raw)['config']['outlier_factor'], 2.5)
        st2, _, _ = self._raw_call('GET', '/api/clean-check', cookie=cookie)
        self.assertEqual(st2, 200)
        st3, _, _ = self._raw_call('GET', '/api/price-adjudication', cookie=cookie)
        self.assertEqual(st3, 200)

    def test_apply_backfills_new_row_id_into_results(self):
        store = Store(self.dir)
        blank = {c: '' for c in T.TABLES['补采任务']['columns']}
        task = dict(blank, 创建时间='2026-12-06 10:00:00', 国家编码='SA', 产业='手机', 品牌='HUAWEI', 型号='Pura 80',
                    配置1='12+256GB', 平台='Amazon', 周='2026W49', 原因='缺周', 状态='待补采')
        out = store.apply('补采任务', [(1, task)], reason='新建补采', operator='admin')
        self.assertEqual(out['summary']['new'], 1)
        rid = out['results'][0]['rowId']
        self.assertRegex(rid, r'^R\d{7}$')
        self.assertTrue(any(r['行ID'] == rid for r in store.tables['补采任务']))

    def test_replace_mode_without_row_id_passes_dry_run_and_apply(self):
        store = Store(self.dir)
        cols = [c for c in T.TABLES['大促表']['columns'] if c != '行ID']
        clean_row = {c: v for c, v in store.tables['大促表'][0].items() if c != '行ID'}
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(cols)
        w.writerow([clean_row.get(c, '') for c in cols])
        parsed = store.parse_upload('大促表', buf.getvalue().encode('utf-8-sig'))
        dry = store.validate('大促表', parsed, replace=True)
        self.assertEqual(dry[0]['status'], 'new', dry)
        out = store.apply('大促表', parsed, replace=True, reason='无ID整表替换')
        self.assertEqual(out['summary']['new'], 1)
        self.assertEqual(out['deleted'], 1)

    def test_untouched_legacy_link_placeholder_allows_trust_patch(self):
        # Seed a row directly on disk with legacy '打开链接' placeholder
        rows = fixture_tables()['价格主表']
        target = dict(rows[0], 链接='打开链接')
        rows[0] = target
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows)
        store = Store(self.dir)
        out = store.apply('价格主表', [(1, {'行ID': target['行ID'], '采信': '是'})], reason='采信旧数据', patch=True)
        self.assertEqual(out['summary']['update'], 1)
        updated = next(r for r in store.tables['价格主表'] if r['行ID'] == target['行ID'])
        self.assertEqual(updated['采信'], '是')
        self.assertEqual(updated['链接'], '打开链接')

    def test_pack_builder_no_ghost_sku_and_country_table_priority(self):
        tables = fixture_tables()
        # Add ghost row with bad_fx
        bad_row = {**price_row('P0000999', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'GhostOnly', 2000), '汇率(本币/美元)': '0'}
        tables['价格主表'] = tables['价格主表'] + [bad_row]
        tables['国家默认平台'][0]['国家名'] = '沙特阿拉伯'
        tables['国家默认平台'][0]['区域'] = 'MENA'
        tables['对比品牌配置'].append({'行ID': 'D0000099', '国家编码': 'SA', '产业': '未知产业', '品牌顺序': 'SAMSUNG', '备注': '错产业'})
        pack = pack_builder.PackBuilder().build(tables)
        self.assertFalse(any(p['model_name'] == 'GhostOnly' for p in pack['dims']['product']))
        sa = next(r for r in pack['dims']['region'] if r['country_code'] == 'SA')
        self.assertEqual((sa['country_name'], sa['region_name']), ('沙特阿拉伯', 'MENA'))
        self.assertFalse(any(b['country_code'] == 'SA' and b['industry'] is None for b in pack['dims']['brandOrder']))

    def test_xlsx_io_multi_sheet_rph_and_date1904(self):
        wb_xml = (
            f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<workbook xmlns="{xlsx_io.NS[1:-1]}" xmlns:r="{xlsx_io.NS_R[1:-1]}">'
            f'<workbookPr date1904="1"/>'
            f'<sheets><sheet name="汇总" sheetId="1" r:id="rId1"/><sheet name="全量数据" sheetId="2" r:id="rId2"/></sheets>'
            f'</workbook>'
        )
        rels_wb = (
            f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<Relationships xmlns="{xlsx_io.NS_PR[1:-1]}">'
            f'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
            f'<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>'
            f'</Relationships>'
        )
        shared_xml = (
            f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<sst xmlns="{xlsx_io.NS[1:-1]}" count="1" uniqueCount="1">'
            f'<si><t>日本</t><rPh sb="0" eb="2"><t>ニホン</t></rPh></si>'
            f'</sst>'
        )
        sh1 = sheet(str_cells(1, ['说明']) + str_cells(2, ['cover']))
        serial_1904 = (date(2026, 11, 25) - date(1904, 1, 1)).days
        sh2 = sheet(
            str_cells(1, ['国家', '采集日期'])
            + f'<row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2"><v>{serial_1904}</v></c></row>'
        )
        data = plain_zip({
            '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
            '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>',
            'xl/workbook.xml': wb_xml,
            'xl/_rels/workbook.xml.rels': rels_wb,
            'xl/sharedStrings.xml': shared_xml,
            'xl/worksheets/sheet1.xml': sh1,
            'xl/worksheets/sheet2.xml': sh2,
        })
        self.assertEqual([n for n, _ in xlsx_io.list_xlsx_sheets(data)], ['汇总', '全量数据'])
        cols, rows, _ = xlsx_io.read_xlsx_rows(data, sheet_name='全量数据')
        self.assertEqual(cols, ['国家', '采集日期'])
        self.assertEqual(rows[0][1]['国家'], '日本')  # <rPh> phonetic run excluded
        self.assertEqual(rows[0][1]['采集日期'], '2026-11-25')

    def test_ipv6_slash64_bucket_rate_limit(self):
        d = tempfile.mkdtemp(prefix='pl-v6-rate-')
        try:
            mgr = A.Auth(d)
            for i in range(A.RATE_LIMIT_MAX_FAILS):
                mgr.login('admin', f'wrong-{i}', ip=f'2001:db8:1:2::{i + 1}')
            with self.assertRaises(A.AuthError) as ctx:
                mgr.login('admin', 'wrong-final', ip='2001:db8:1:2::ffff')
            self.assertEqual(ctx.exception.code, 'rate_limited')
        finally:
            import shutil
            shutil.rmtree(d, ignore_errors=True)

    def test_adjudication_same_day_series_points_populated(self):
        rows = [
            {**price_row('', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Pura 80', 3000, c1='12+256GB'), '版本': '1', '颜色': 'Black', '店铺': 'Amazon.sa'},
            {**price_row('', '2026W48', '2026-11-26', 'SA', '手机', 'HUAWEI', 'Pura 80', 3400, c1='12+256GB'), '版本': '2', '颜色': 'Black', '店铺': 'Amazon.sa'},
        ]
        old_ids = [r['行ID'] for r in S.App.store.tables['价格主表'] if r['国家编码'] == 'SA' and r['型号'] == 'Pura 80' and r['配置1'] == '12+256GB' and r['周'] == '2026W48']
        S.App.store.apply('价格主表', [(i + 2, r) for i, r in enumerate(rows)], deletes=old_ids, reason='同店不同日版本')
        q = S.App.store.adjudication_queue(queue='spread', cc='SA', industry='手机')
        w48 = next(it for it in q['items'] if it['model'] == 'Pura 80' and it['week'] == '2026W48')
        detail = S.App.store.adjudication_detail(w48['id'])
        cur_pts = [pt for ser in detail['history']['series'] for pt in ser['points'] if pt['week'] == '2026W48' and pt['price'] is not None]
        self.assertEqual(len(cur_pts), 2)

    def test_etag_tables_version_parity_across_reads_and_writes(self):
        cookie, _ = self._login('admin', '123')
        st_t, raw_t, hdr_t = self._raw_call('GET', '/api/tables', cookie=cookie)
        self.assertEqual(st_t, 200)
        ver_t = json.loads(raw_t)['tablesVersion']
        etag_t = hdr_t.get('ETag', '').strip('"')
        self.assertTrue(ver_t)
        self.assertEqual(ver_t, etag_t)

        st_i, raw_i, hdr_i = self._raw_call('GET', '/api/server-info', cookie=cookie)
        self.assertEqual(st_i, 200)
        self.assertEqual(json.loads(raw_i)['tablesVersion'], ver_t)
        self.assertEqual(hdr_i.get('ETag', '').strip('"'), ver_t)

        # Sequential writes using returned ETag / tablesVersion must never hit spurious 409 conflict
        promo = urllib.parse.quote('大促表')
        st_w1, raw_w1, hdr_w1 = self._raw_call(
            'POST',
            f'/api/tables/{promo}/rows',
            {'upserts': [{'国家': 'SA', '促销名': 'EtagTest1', '开始': '2026-11-01', '结束': '2026-11-07', '关联平台': 'Amazon'}], 'deletes': []},
            headers={'If-Match': f'"{ver_t}"'},
            cookie=cookie,
        )
        self.assertEqual(st_w1, 200, raw_w1)
        ver_w1 = json.loads(raw_w1)['tablesVersion']
        self.assertEqual(hdr_w1.get('ETag', '').strip('"'), ver_w1)

        st_w2, raw_w2, _ = self._raw_call(
            'POST',
            f'/api/tables/{promo}/rows',
            {'upserts': [{'国家': 'SA', '促销名': 'EtagTest2', '开始': '2026-12-01', '结束': '2026-12-07', '关联平台': 'Amazon'}], 'deletes': []},
            headers={'If-Match': f'"{ver_w1}"'},
            cookie=cookie,
        )
        self.assertEqual(st_w2, 200, raw_w2)

    def test_analytics_export_neutralizes_failed_login_formula_user(self):
        self._raw_call('POST', '/api/auth/login', {'username': "=CMD|' /C calc'!A0", 'password': 'wrong'})
        cookie, _ = self._login('admin', '123')
        st, raw, _ = self._raw_call('GET', '/api/analytics/export?days=7', cookie=cookie)
        self.assertEqual(st, 200)
        txt = raw.decode('utf-8-sig')
        self.assertIn("'=CMD|' /C calc'!A0", txt)
        self.assertNotIn(",=CMD|", txt)


if __name__ == '__main__':
    unittest.main()
