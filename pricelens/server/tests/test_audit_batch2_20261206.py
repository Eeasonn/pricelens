"""2026-12-06 第 II 批审计决策回归测试：
1. F-41 / F-44：--lan 随机初密 + 取消首次强制改密 + change_own_password 主动改密 + Secure Cookie
2. F-47 + 第 6 项：/api/pack 匿名 401、登录后 200 + gzip 压缩 + 列式 salesPackB64
3. 第 3 项：--lan 下拒绝跨端口回环 Origin，并拒绝 text/plain 非 JSON 写请求（415）
4. 第 4 项：If-Match 乐观并发锁（版本过期返回 409）与 patch 局部补丁不覆盖他人修改
5. F-46：价格主表 CSV 导出公式注入防线（保留纯有符号数字，公式加前导 '）
6. 第 7 项：对标表显式产业列消解跨产业同名型号 + 裁决历史轨迹同日同店多版本消歧
"""
import csv
import gzip
import http.client
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
import urllib.parse
from http.server import ThreadingHTTPServer

SERVER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SERVER)
TESTS = os.path.join(SERVER, 'tests')
sys.path.insert(0, TESTS)

import auth as A  # noqa: E402
import pack_builder  # noqa: E402
import server as S  # noqa: E402
import tables as T  # noqa: E402
from store import Store  # noqa: E402
from test_data_service import PRICE_COLS, TempDataTest, fixture_tables, price_row, tree_row  # noqa: E402


class Batch2BackendRegressionTest(TempDataTest):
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

    def test_pack_requires_auth_supports_gzip_and_uses_columnar_sales(self):
        st, _, _ = self._raw_call('GET', '/api/pack')
        self.assertEqual(st, 401)
        cookie, _ = self._login('viewer', '123456')
        st, raw, hdrs = self._raw_call('GET', '/api/pack', headers={'Accept-Encoding': 'gzip'}, cookie=cookie)
        self.assertEqual(st, 200)
        self.assertEqual(hdrs.get('Content-Encoding'), 'gzip')
        self.assertTrue(hdrs.get('ETag'))
        pack = json.loads(gzip.decompress(raw).decode('utf-8'))
        self.assertTrue(pack.get('salesPackB64'))
        self.assertEqual(pack['sales'], [])
        self.assertGreaterEqual(pack['meta']['salesCount'], 1)

    def test_if_match_conflict_409_and_adjudication_patch(self):
        cookie, _ = self._login('admin', '123')
        qp = urllib.parse.quote('价格主表')
        st, raw, hdrs = self._raw_call('GET', f'/api/tables/{qp}?limit=10', cookie=cookie)
        self.assertEqual(st, 200)
        rows = json.loads(raw)['rows']
        target = rows[0]
        ver0 = S.App.store.tables_version()
        self.assertTrue(ver0)

        # 过期的 If-Match 必须被拦截并返回 409 version_conflict
        st409, raw409, _ = self._raw_call(
            'POST',
            f'/api/tables/{qp}/rows',
            {'upserts': [{**target, '采信': '是'}], 'deletes': [], 'reason': '过期写入'},
            headers={'If-Match': '"deadbeef0000"'},
            cookie=cookie,
        )
        self.assertEqual(st409, 409)
        body409 = json.loads(raw409)
        self.assertEqual(body409['code'], 'version_conflict')
        self.assertEqual(body409['currentVersion'], ver0)

        # 用正确 If-Match + patch=True 仅传 {行ID, 采信}，不应抹掉行上其他列
        st200, raw200, _ = self._raw_call(
            'POST',
            f'/api/tables/{qp}/rows',
            {'upserts': [{'行ID': target['行ID'], '采信': '是'}], 'deletes': [], 'reason': '采信补丁', 'patch': True},
            headers={'If-Match': f'"{ver0}"'},
            cookie=cookie,
        )
        self.assertEqual(st200, 200, raw200)
        after = next(r for r in S.App.store.tables['价格主表'] if r['行ID'] == target['行ID'])
        self.assertEqual(after['采信'], '是')
        self.assertEqual(after['平台成交价'], target['平台成交价'])
        self.assertEqual(after['型号'], target['型号'])

    def test_lan_mode_strict_origin_and_content_type_and_cookie_secure(self):
        cookie, _ = self._login('admin', '123')
        promo = urllib.parse.quote('大促表')
        # text/plain 简单请求始终拒绝 415
        st_tp, _, _ = self._raw_call(
            'POST',
            f'/api/tables/{promo}/rows',
            json.dumps({'upserts': [], 'deletes': [], 'reason': 'x'}),
            headers={'Content-Type': 'text/plain'},
            cookie=cookie,
        )
        self.assertEqual(st_tp, 415)

        prev = S.App.lan_mode
        S.App.lan_mode = True
        try:
            st_csrf, _, _ = self._raw_call(
                'POST',
                f'/api/tables/{promo}/rows',
                {'upserts': [], 'deletes': [], 'reason': 'x'},
                headers={'Origin': 'http://127.0.0.1:5173', 'Host': f'192.168.1.20:{self.port}', 'Content-Type': 'application/json'},
                cookie=cookie,
            )
            self.assertEqual(st_csrf, 403)
        finally:
            S.App.lan_mode = prev

        # 未显式开启 PRICLENS_TRUST_PROXY=1 时，不可信 X-Forwarded-Proto 头不得触发 Secure Cookie
        prev_trust = os.environ.pop('PRICLENS_TRUST_PROXY', None)
        try:
            st_untrusted, _, hdrs_untrusted = self._raw_call(
                'POST',
                '/api/auth/login',
                {'username': 'admin', 'password': '123'},
                headers={'X-Forwarded-Proto': 'https', 'Content-Type': 'application/json'},
            )
            self.assertEqual(st_untrusted, 200)
            self.assertNotIn('Secure', hdrs_untrusted['Set-Cookie'])

            # 仅在显式信任反向代理（PRICLENS_TRUST_PROXY=1）时，X-Forwarded-Proto: https 下发的会话 Cookie 应带 Secure
            os.environ['PRICLENS_TRUST_PROXY'] = '1'
            st_lg, _, hdrs = self._raw_call(
                'POST',
                '/api/auth/login',
                {'username': 'admin', 'password': '123'},
                headers={'X-Forwarded-Proto': 'https', 'Content-Type': 'application/json'},
            )
            self.assertEqual(st_lg, 200)
            self.assertIn('Secure', hdrs['Set-Cookie'])
        finally:
            if prev_trust is None:
                os.environ.pop('PRICLENS_TRUST_PROXY', None)
            else:
                os.environ['PRICLENS_TRUST_PROXY'] = prev_trust

    def test_price_csv_export_neutralizes_formula_injection_only_on_formulas(self):
        cookie, _ = self._login('admin', '123')
        qp = urllib.parse.quote('价格主表')
        _, raw_q, _ = self._raw_call('GET', f'/api/tables/{qp}?limit=1', cookie=cookie)
        base = json.loads(raw_q)['rows'][0]
        evil_row = {
            **base,
            '行ID': '',
            '颜色': 'FormulaTestColor',
            '版本说明': '=CMD("calc")',
            '折扣率': '-0.15',
            '链接': 'https://example.com/safe',
        }
        st_w, raw_w, _ = self._raw_call(
            'POST',
            f'/api/tables/{qp}/rows',
            {'upserts': [evil_row], 'deletes': [], 'reason': 'CSV防公式测试'},
            cookie=cookie,
        )
        self.assertEqual(st_w, 200, raw_w)
        st_e, raw_csv, _ = self._raw_call('GET', f'/api/tables/{qp}/export?format=csv&filtered=1&q=FormulaTestColor', cookie=cookie)
        self.assertEqual(st_e, 200)
        rows = list(csv.DictReader(io.StringIO(raw_csv.decode('utf-8-sig'))))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['版本说明'], "'=CMD(\"calc\")")
        self.assertEqual(rows[0]['折扣率'], '-0.15')

    def test_adjudication_history_disambiguates_same_day_same_store_versions(self):
        rows = [
            {**price_row('', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Pura 80', 3000, c1='12+256GB'), '版本': '1', '版本说明': '', '颜色': 'Black', '店铺': 'Amazon.sa'},
            {**price_row('', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Pura 80', 3450, c1='12+256GB'), '版本': '2', '版本说明': '赠手表版', '颜色': 'Black', '店铺': 'Amazon.sa'},
        ]
        old_ids = [r['行ID'] for r in S.App.store.tables['价格主表'] if r['国家编码'] == 'SA' and r['型号'] == 'Pura 80' and r['配置1'] == '12+256GB' and r['周'] == '2026W48']
        S.App.store.apply('价格主表', [(i + 2, r) for i, r in enumerate(rows)], deletes=old_ids, reason='同日同店多版本')
        q = S.App.store.adjudication_queue(queue='spread', cc='SA', industry='手机')
        w48 = next(it for it in q['items'] if it['model'] == 'Pura 80' and it['week'] == '2026W48')
        detail = S.App.store.adjudication_detail(w48['id'])
        keys = [c['seriesKey'] for c in detail['candidates']]
        self.assertEqual(len(set(keys)), 2)
        hist_keys = {s['key'] for s in detail['history']['series']}
        self.assertGreaterEqual(len(hist_keys), 2)
        self.assertTrue(set(keys).issubset(hist_keys))

    def test_lan_seed_does_not_force_pwd_change_and_random_init_pwd_opt_works(self):
        d = tempfile.mkdtemp(prefix='pl-lan-auth-')
        d2 = tempfile.mkdtemp(prefix='pl-rand-auth-')
        prev_env = os.environ.get('PRICLENS_RANDOM_INIT_PASSWORD')
        try:
            mgr_lan = A.Auth(d, lan_mode=True)
            tok_lan, info_lan = mgr_lan.login('admin', '123', ip='192.168.1.5')
            self.assertFalse(info_lan.get('mustChangePassword'))
            self.assertNotIn('mustChangePassword', mgr_lan.session(tok_lan))

            os.environ['PRICLENS_RANDOM_INIT_PASSWORD'] = '1'
            mgr = A.Auth(d2, lan_mode=True)
            self.assertEqual(len(mgr.generated_passwords), len(A.DEFAULT_ACCOUNTS))
            admin_pwd = next(p for u, _, p in mgr.generated_passwords if u == 'admin')
            self.assertNotEqual(admin_pwd, '123')
            tok, info = mgr.login('admin', admin_pwd, ip='192.168.1.5')
            self.assertFalse(info.get('mustChangePassword'))
            mgr.change_own_password('admin', admin_pwd, 'NewStr0ngPass!', keep_token=tok)
            self.assertNotIn('mustChangePassword', mgr.session(tok))
            tok2, _ = mgr.login('admin', 'NewStr0ngPass!', ip='192.168.1.5')
            self.assertIsNotNone(mgr.session(tok2))
        finally:
            if prev_env is None:
                os.environ.pop('PRICLENS_RANDOM_INIT_PASSWORD', None)
            else:
                os.environ['PRICLENS_RANDOM_INIT_PASSWORD'] = prev_env
            shutil.rmtree(d, ignore_errors=True)
            shutil.rmtree(d2, ignore_errors=True)

    def test_benchmark_uses_optional_industry_column_when_present(self):
        tables = fixture_tables()
        tables['产品树'] = tables['产品树'] + [
            tree_row('T0000090', '穿戴', 'HUAWEI', 'Pura 80', 'Watch', '是', '46mm'),
            tree_row('T0000091', '穿戴', 'SAMSUNG', 'Galaxy S25', 'Watch', '否', '46mm'),
        ]
        tables['价格主表'] = tables['价格主表'] + [
            price_row('P0000090', '2026W48', '2026-11-25', 'SA', '穿戴', 'HUAWEI', 'Pura 80', 1800, c1='46mm'),
            price_row('P0000091', '2026W48', '2026-11-25', 'SA', '穿戴', 'SAMSUNG', 'Galaxy S25', 1900, c1='46mm'),
        ]
        tables['对标表'] = [
            {
                '行ID': 'B0000090',
                '国家': 'SA',
                '产业': '穿戴',
                '主品牌': 'HUAWEI',
                '主型号': 'Pura 80',
                '主配置1': '46mm',
                '主配置2': '',
                '主配置3': '',
                '主配置4': '',
                '对标次序': '1',
                '竞品品牌': 'SAMSUNG',
                '竞品型号': 'Galaxy S25',
                '竞品配置1': '46mm',
                '竞品配置2': '',
                '竞品配置3': '',
                '竞品配置4': '',
            },
        ]
        pack = pack_builder.PackBuilder().build(tables)
        skus_by_id = {p['sku_id']: p for p in pack['dims']['product']}
        b0 = pack['dims']['benchmark'][0]
        self.assertEqual(skus_by_id[b0['competitor_sku_id']]['industry'], 'wearable')


if __name__ == '__main__':
    unittest.main()
