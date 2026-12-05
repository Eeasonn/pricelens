"""价格候选裁决台服务端接口单测（队列聚合、同价收起、多周候选走势、分组筛选、权限保护）。"""
import json
import os
import sys
import unittest

SERVER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SERVER)

from tests.test_data_service import TempDataTest, price_row  # noqa: E402
from store import Store  # noqa: E402


class PriceAdjudicationStoreTest(TempDataTest):
    def _seed_candidates(self, store):
        # W48: 3 个颜色候选（有价差：2995 / 3049 / 3399 -> spread 13.5%）
        # W47: 3 个颜色候选（Black / White 同价 2999，Pink 3299 -> spread 10.0%）
        # W46: 2 个颜色候选（Black / White 完全同价 2999 -> 同价候选组）
        rows = [
            {**price_row('', '2026W46', '2026-11-10', 'SA', '手机', 'HUAWEI', 'Pura 80', 2999, c1='12+256GB'), '颜色': 'Black', '店铺': 'Amazon.sa'},
            {**price_row('', '2026W46', '2026-11-11', 'SA', '手机', 'HUAWEI', 'Pura 80', 2999, c1='12+256GB'), '颜色': 'White', '店铺': 'Amazon.sa'},
            {**price_row('', '2026W47', '2026-11-17', 'SA', '手机', 'HUAWEI', 'Pura 80', 2999, c1='12+256GB'), '颜色': 'Black', '店铺': 'Amazon.sa'},
            {**price_row('', '2026W47', '2026-11-17', 'SA', '手机', 'HUAWEI', 'Pura 80', 3299, c1='12+256GB'), '颜色': 'Pink', '店铺': 'Amazon.sa'},
            {**price_row('', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Pura 80', 2999, c1='12+256GB'), '颜色': 'White', '店铺': 'Amazon.sa'},
            {**price_row('', '2026W48', '2026-11-24', 'SA', '手机', 'HUAWEI', 'Pura 80', 3049, c1='12+256GB'), '颜色': 'Black', '店铺': 'Amazon.sa'},
            {**price_row('', '2026W48', '2026-11-24', 'SA', '手机', 'HUAWEI', 'Pura 80', 3399, c1='12+256GB'), '颜色': 'Pink', '店铺': 'Amazon.sa'},
            {**price_row('', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Pura 80', 2995, c1='12+256GB'), '颜色': 'White', '店铺': 'Amazon.sa'},
        ]
        # 清掉原 W48/W47 的同组旧行避免混入
        old_ids = [
            r['行ID'] for r in store.tables['价格主表']
            if r['国家编码'] == 'SA' and r['型号'] == 'Pura 80' and r['配置1'] == '12+256GB' and r['周'] in ('2026W46', '2026W47', '2026W48')
        ]
        store.apply('价格主表', [(i + 2, r) for i, r in enumerate(rows)], deletes=old_ids, reason='测试-裁决台种子')

    def test_spread_and_same_price_queues_and_sorting(self):
        store = Store(self.dir)
        self._seed_candidates(store)

        res = store.adjudication_queue(queue='spread', cc='SA', industry='手机')
        self.assertGreaterEqual(res['stats']['spreadGroups'], 2)
        self.assertGreaterEqual(res['stats']['samePriceGroups'], 1)
        items = res['items']
        self.assertGreaterEqual(len(items), 2)
        # 按价差降序：W48 (13.5%) 排在 W47 (10.0%) 前面
        weeks_in_order = [it['week'] for it in items if it['model'] == 'Pura 80']
        self.assertEqual(weeks_in_order[:2], ['2026W48', '2026W47'])
        w48 = next(it for it in items if it['model'] == 'Pura 80' and it['week'] == '2026W48')
        self.assertAlmostEqual(w48['spreadPct'], 13.5, places=1)
        self.assertEqual(w48['candidateCount'], 3)
        self.assertFalse(w48['hasAdopted'])

        # 同价候选组（W46）不进 spread 队列，进 same_price 队列
        self.assertNotIn('2026W46', weeks_in_order)
        same_res = store.adjudication_queue(queue='same_price', cc='SA', industry='手机')
        same_weeks = [it['week'] for it in same_res['items'] if it['model'] == 'Pura 80']
        self.assertIn('2026W46', same_weeks)

    def test_detail_returns_candidates_and_multiweek_history(self):
        store = Store(self.dir)
        self._seed_candidates(store)

        res = store.adjudication_queue(queue='spread', cc='SA', industry='手机')
        w48 = next(it for it in res['items'] if it['model'] == 'Pura 80' and it['week'] == '2026W48')
        detail = store.adjudication_detail(w48['id'])
        self.assertEqual(detail['group']['week'], '2026W48')
        self.assertEqual(len(detail['candidates']), 3)
        # 规则取价应落在最低价 White (2995)
        rule_cands = [c for c in detail['candidates'] if c['isRulePicked']]
        self.assertEqual(len(rule_cands), 1)
        self.assertEqual(rule_cands[0]['color'], 'White')
        self.assertAlmostEqual(rule_cands[0]['price'], 2995.0)

        # 多周历史包含 W46 / W47 / W48 且按颜色分出 3 条轨迹
        hist = detail['history']
        self.assertEqual(hist['currentWeek'], '2026W48')
        self.assertIn('2026W46', hist['weeks'])
        self.assertIn('2026W47', hist['weeks'])
        self.assertIn('2026W48', hist['weeks'])
        labels = {s['label'] for s in hist['series']}
        self.assertEqual(labels, {'Black', 'Pink', 'White'})

        # 采信 Black 后，缓存失效，hasAdopted=True 且 isPicked 切到 Black，但 isRulePicked 仍为 White
        black = next(c for c in detail['candidates'] if c['color'] == 'Black')
        store.apply('价格主表', [(1, {**black['row'], '采信': '是'})], reason=f'采信-{black["rowId"]}')
        detail2 = store.adjudication_detail(w48['id'])
        self.assertTrue(detail2['group']['hasAdopted'])
        picked = [c for c in detail2['candidates'] if c['isPicked']]
        rule_after = [c for c in detail2['candidates'] if c['isRulePicked']]
        self.assertEqual(picked[0]['color'], 'Black')
        self.assertEqual(rule_after[0]['color'], 'White')


class PriceAdjudicationHttpTest(TempDataTest):
    def setUp(self):
        super().setUp()
        import threading
        from http.server import ThreadingHTTPServer
        import server as srv
        srv.App.init(self.dir)
        self.httpd = ThreadingHTTPServer(('127.0.0.1', 0), srv.Handler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        super().tearDown()

    def _req(self, method, path, body=None, cookie=None):
        import urllib.error
        import urllib.request
        url = f'http://127.0.0.1:{self.port}{path}'
        data = json.dumps(body).encode('utf-8') if body is not None else None
        headers = {'Content-Type': 'application/json'} if data is not None else {}
        if cookie:
            headers['Cookie'] = cookie
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode('utf-8')), resp.headers
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode('utf-8')), e.headers

    def _login(self, user, pwd):
        st, _, hdrs = self._req('POST', '/api/auth/login', {'username': user, 'password': pwd})
        self.assertEqual(st, 200)
        sc = hdrs.get('Set-Cookie') or ''
        return sc.split(';', 1)[0]

    def test_auth_and_detail_endpoints(self):
        # 未登录 401
        st, _, _ = self._req('GET', '/api/price-adjudication')
        self.assertEqual(st, 401)
        # 访客 403
        viewer_cookie = self._login('viewer', '123456')
        st, _, _ = self._req('GET', '/api/price-adjudication', cookie=viewer_cookie)
        self.assertEqual(st, 403)
        # 管理员 200
        admin_cookie = self._login('admin', '123')
        st, data, _ = self._req('GET', '/api/price-adjudication?queue=spread', cookie=admin_cookie)
        self.assertEqual(st, 200)
        self.assertIn('stats', data)
        self.assertIn('queueCounts', data)
        # 不存在的 group_id → 404
        st404, _, _ = self._req('GET', '/api/price-adjudication/000000000000', cookie=admin_cookie)
        self.assertEqual(st404, 404)


if __name__ == '__main__':
    unittest.main()
