"""2026-12-11 颜色连贯平滑采信 + 历史单候选静默 + CSV 硬链备份与增量发布性能回归测试。"""
import http.client
import json
import os
import socket
import sys
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

import auth  # noqa: E402
import server  # noqa: E402
import tables as T  # noqa: E402
from store import Store, _norm_color  # noqa: E402

PRICE_COLS = list(T.TABLES['价格主表']['columns'])
DASH_COLS = list(T.DASHBOARD_PRICE_COLUMNS)


def _blank(table):
    return {c: '' for c in T.ALL_STORE_TABLES[table]['columns']}


def _price_row(
    rid, week, dt, cc, ind, brand, model, deal,
    c1='', c2='', platform='OZON', color='', store='ShopA',
    currency='RUB', fx='80.0', rrp='', bundle='否', trusted='', ver='1',
):
    r = _blank('价格主表')
    r.update({
        '行ID': rid,
        '周': week,
        '版本': ver,
        '采信': trusted,
        '采集日期': dt,
        '国家编码': cc,
        '国家名': '俄罗斯' if cc == 'RU' else cc,
        '区域': '欧亚',
        '币种': currency,
        '汇率(本币/美元)': fx,
        '产业': ind,
        '品牌': brand,
        '型号': model,
        '配置1': c1,
        '配置2': c2,
        '颜色': color,
        '平台': platform,
        '店铺': store,
        '平台成交价': str(deal),
        '平台划线价': str(rrp or deal),
        '平台成交价(美元)': f'{float(deal) / float(fx):.2f}',
        '平台划线价(美元)': f'{float(rrp or deal) / float(fx):.2f}',
        '是否套装': bundle,
    })
    return r


def _build_fixture_dir():
    d = tempfile.mkdtemp(prefix='pl_smooth_20261211_')
    os.makedirs(os.path.join(d, 'tables'), exist_ok=True)
    for name, spec in T.ALL_STORE_TABLES.items():
        T.save_table(d, name, list(spec['columns']), [])

    T.save_table(d, '国家默认平台', list(T.TABLES['国家默认平台']['columns']), [
        dict(_blank('国家默认平台'), 行ID='C0000001', 国家编码='RU', 国家名='俄罗斯', 区域='欧亚', 默认平台='OZON', 币种='RUB'),
    ])
    weeks = [
        ('W0000001', '2026W39', '2026-09-21', '2026-09-27'),
        ('W0000002', '2026W40', '2026-09-28', '2026-10-04'),
        ('W0000003', '2026W41', '2026-10-05', '2026-10-11'),
        ('W0000004', '2026W42', '2026-10-12', '2026-10-18'),
        ('W0000005', '2026W43', '2026-10-19', '2026-10-25'),
        ('W0000006', '2026W44', '2026-10-26', '2026-11-01'),
        ('W0000007', '2026W45', '2026-11-02', '2026-11-08'),
        ('W0000008', '2026W46', '2026-11-09', '2026-11-15'),
    ]
    T.save_table(d, '时间匹配', list(T.TABLES['时间匹配']['columns']), [
        dict(_blank('时间匹配'), 行ID=rid, 周=w, **{'起始日(周一)': s, '结束日(周日)': e}, 月=s[:7].replace('-', ''), 季='2026Q4')
        for rid, w, s, e in weeks
    ])
    T.save_table(d, '产品树', list(T.TABLES['产品树']['columns']), [
        dict(_blank('产品树'), 行ID='T0000001', 产业='手机', 品牌='HONOR', 型号='Magic V5', 系列='Magic V', 传播名='Magic V5', 是否我司='否'),
        dict(_blank('产品树'), 行ID='T0000002', 产业='手机', 品牌='HUAWEI', 型号='Pura 80', 系列='Pura', 传播名='Pura 80', 是否我司='是'),
        dict(_blank('产品树'), 行ID='T0000003', 产业='IoT', 品牌='HUAWEI', 型号='AX3 Pro', 系列='Router', 传播名='AX3 Pro', 是否我司='是'),
        dict(_blank('产品树'), 行ID='T0000004', 产业='PC', 品牌='HUAWEI', 型号='MateBook X Pro', 系列='MateBook', 传播名='MateBook X Pro', 是否我司='是'),
    ])
    T.save_table(d, '销量表', list(T.TABLES['销量表']['columns']), [
        dict(_blank('销量表'), 行ID='S0000001', 年月='202611', 国家编码='RU', 产业='手机', 品牌='HUAWEI', 型号='Pura 80', 销量='500'),
    ])
    return d


class SmoothCoherentAndNoiseSuppressionTest(unittest.TestCase):
    def setUp(self):
        self.dir = _build_fixture_dir()

    def tearDown(self):
        import shutil
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_norm_color_strips_ram_rom_prefix(self):
        self.assertEqual(_norm_color('16+512 Dawn Gold'), 'dawn gold')
        self.assertEqual(_norm_color('12+256GB   Obsidian Black '), 'obsidian black')
        self.assertEqual(_norm_color('512GB Titanium Gray'), 'titanium gray')
        self.assertEqual(_norm_color('Black'), 'black')
        self.assertEqual(_norm_color(''), '')

    def test_honor_magic_v5_color_coherence_no_oscillation_and_store_indifference(self):
        """复现 RU Honor Magic V5：Dawn Gold 与 Black 持续分化时锁定连续主色轨道，禁止跨周交替采信，且店铺切换零惩罚。"""
        rows = [
            # W42: Dawn Gold 112k (StoreA) vs Black 289k (StoreB)
            _price_row('P0000001', '2026W42', '2026-10-14', 'RU', '手机', 'HONOR', 'Magic V5', 112000, c1='16+512GB', color='16+512 Dawn Gold', store='ShopA'),
            _price_row('P0000002', '2026W42', '2026-10-14', 'RU', '手机', 'HONOR', 'Magic V5', 289000, c1='16+512GB', color='Black', store='ShopB'),
            # W43: 换店 ShopC 同价 Dawn Gold 115k vs Black 260k（验证店铺无差别）
            _price_row('P0000003', '2026W43', '2026-10-21', 'RU', '手机', 'HONOR', 'Magic V5', 115000, c1='16+512GB', color='Dawn Gold', store='ShopC'),
            _price_row('P0000004', '2026W43', '2026-10-21', 'RU', '手机', 'HONOR', 'Magic V5', 260000, c1='16+512GB', color='Black', store='ShopA'),
            # W44: 同价 125k（Black 先入表可能被规则选中）—— 颜色连贯应锁定 Dawn Gold
            _price_row('P0000005', '2026W44', '2026-10-28', 'RU', '手机', 'HONOR', 'Magic V5', 125000, c1='16+512GB', color='Black', store='ShopA'),
            _price_row('P0000006', '2026W44', '2026-10-28', 'RU', '手机', 'HONOR', 'Magic V5', 125000, c1='16+512GB', color='16+512 Dawn Gold', store='ShopD'),
            # W45: Dawn Gold 103k vs Black 242k
            _price_row('P0000007', '2026W45', '2026-11-04', 'RU', '手机', 'HONOR', 'Magic V5', 103000, c1='16+512GB', color='16+512 Dawn Gold', store='ShopB'),
            _price_row('P0000008', '2026W45', '2026-11-04', 'RU', '手机', 'HONOR', 'Magic V5', 242000, c1='16+512GB', color='Black', store='ShopA'),
            # W46 (最新周): Black 骤降 94k vs Dawn Gold 143k（规则默认选最低 94k Black；平滑+颜色连贯必须继续锁 Dawn Gold 143k！）
            _price_row('P0000009', '2026W46', '2026-11-11', 'RU', '手机', 'HONOR', 'Magic V5', 94000, c1='16+512GB', color='Black', store='ShopA'),
            _price_row('P0000010', '2026W46', '2026-11-11', 'RU', '手机', 'HONOR', 'Magic V5', 143000, c1='16+512GB', color='16+512 Dawn Gold', store='ShopE'),
        ]
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows)
        store = Store(self.dir)
        idx = store._build_adjudication_index()
        by_w = {it['week']: it for it in idx['items'] if it['model'] == 'Magic V5'}
        self.assertTrue(all(it['colorDivergent'] for it in by_w.values()))
        # W46 必须推荐 143k Dawn Gold，不交替切到 94k Black
        self.assertEqual(by_w['2026W46']['pickedRowId'], 'P0000009')
        self.assertEqual(by_w['2026W46']['smoothCandidateRowId'], 'P0000010')
        self.assertEqual(by_w['2026W46']['smoothCandidatePrice'], 143000.0)
        # W44 同价 125k 锁定 Dawn Gold
        self.assertEqual(by_w['2026W44']['smoothOptimalRowId'], 'P0000006')

        prev = store.adjudication_smooth_preview(cc='RU', model='Magic V5')
        self.assertGreaterEqual(prev['willChangeCount'], 1)
        self.assertIn(by_w['2026W46']['id'], prev['groupIds'])
        self.assertGreaterEqual(prev['colorDivergentCount'], 5)

        # 一键最平滑批量采信并验证落盘 + 撤销
        out = store.adjudication_batch_adopt(prev['groupIds'], strategy='smooth_coherent', operator='admin')
        self.assertTrue(out['ok'])
        self.assertGreaterEqual(out['adopted'], 1)
        by_rid = {r['行ID']: r for r in store.tables['价格主表']}
        self.assertEqual(by_rid['P0000010']['采信'], '是')
        self.assertEqual(by_rid['P0000009']['采信'], '')
        # 二次预览应无待切项
        prev_after = store.adjudication_smooth_preview(cc='RU', model='Magic V5')
        self.assertEqual(prev_after['willChangeCount'], 0)

    def test_bilateral_smooth_blocks_both_moderate_dips_and_spikes(self):
        """中度骤降（-24%）与骤升（+26%）即使未触发 1.8x 极值红线，也能被平滑求解器双向过滤，且不受换店影响。"""
        rows = [
            _price_row('P0000101', '2026W42', '2026-10-14', 'RU', '手机', 'HUAWEI', 'Pura 80', 100000, c1='12+256GB', color='Black', store='Shop1'),
            # W43: 骤降 -24% (76k) vs 平滑 99k（换店 Shop2，同色 Black）
            _price_row('P0000102', '2026W43', '2026-10-21', 'RU', '手机', 'HUAWEI', 'Pura 80', 76000, c1='12+256GB', color='Black', store='Shop1'),
            _price_row('P0000103', '2026W43', '2026-10-21', 'RU', '手机', 'HUAWEI', 'Pura 80', 99000, c1='12+256GB', color='Black', store='Shop2'),
            # W44: 正常 100k
            _price_row('P0000104', '2026W44', '2026-10-28', 'RU', '手机', 'HUAWEI', 'Pura 80', 100000, c1='12+256GB', color='Black', store='Shop3'),
            # W45: 误采信 +26% 高价 126k vs 平滑 101k（换店 Shop4）
            _price_row('P0000105', '2026W45', '2026-11-04', 'RU', '手机', 'HUAWEI', 'Pura 80', 126000, c1='12+256GB', color='Black', store='Shop1', trusted='是'),
            _price_row('P0000106', '2026W45', '2026-11-04', 'RU', '手机', 'HUAWEI', 'Pura 80', 101000, c1='12+256GB', color='Black', store='Shop4'),
            # W46: 正常 100k
            _price_row('P0000107', '2026W46', '2026-11-11', 'RU', '手机', 'HUAWEI', 'Pura 80', 100000, c1='12+256GB', color='Black', store='Shop1'),
        ]
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows)
        store = Store(self.dir)
        by_w = {it['week']: it for it in store._build_adjudication_index()['items'] if it['model'] == 'Pura 80'}
        # W43 避开 76k 骤降，选 99k（Shop2 无惩罚）
        self.assertEqual(by_w['2026W43']['smoothCandidateRowId'], 'P0000103')
        self.assertIn('骤降', by_w['2026W43']['smoothCandidateReason'])
        # W45 避开 126k 骤升，选 101k（Shop4 无惩罚）
        self.assertEqual(by_w['2026W45']['smoothCandidateRowId'], 'P0000106')
        self.assertIn('骤升', by_w['2026W45']['smoothCandidateReason'])

    def test_silences_non_latest_week_single_candidate_but_keeps_latest_and_multi(self):
        """非最新周且仅单候选的异常静默不报；最新周单候选与历史多候选异常照常保留。"""
        rows = [
            _price_row('P0000198', '2026W39', '2026-09-23', 'RU', '手机', 'HUAWEI', 'Pura 80', 100000, c1='12+256GB', color='Black'),
            _price_row('P0000199', '2026W40', '2026-09-30', 'RU', '手机', 'HUAWEI', 'Pura 80', 100000, c1='12+256GB', color='Black'),
            _price_row('P0000200', '2026W41', '2026-10-07', 'RU', '手机', 'HUAWEI', 'Pura 80', 100000, c1='12+256GB', color='Black'),
            _price_row('P0000201', '2026W42', '2026-10-14', 'RU', '手机', 'HUAWEI', 'Pura 80', 100000, c1='12+256GB', color='Black'),
            # W43 非最新周 + 仅单候选 + 3倍极值 (300k) → 必须静默！
            _price_row('P0000202', '2026W43', '2026-10-21', 'RU', '手机', 'HUAWEI', 'Pura 80', 300000, c1='12+256GB', color='Black'),
            # W44 非最新周 + 多候选 (250k 误采 vs 100k 正常) → 必须保留！
            _price_row('P0000203', '2026W44', '2026-10-28', 'RU', '手机', 'HUAWEI', 'Pura 80', 250000, c1='12+256GB', color='Black', trusted='是'),
            _price_row('P0000204', '2026W44', '2026-10-28', 'RU', '手机', 'HUAWEI', 'Pura 80', 100000, c1='12+256GB', color='White'),
            _price_row('P0000205', '2026W45', '2026-11-04', 'RU', '手机', 'HUAWEI', 'Pura 80', 100000, c1='12+256GB', color='Black'),
            # W46 最新周 + 仅单候选 + 3倍极值 (320k) → 必须保留（最新周可补采）！
            _price_row('P0000206', '2026W46', '2026-11-11', 'RU', '手机', 'HUAWEI', 'Pura 80', 320000, c1='12+256GB', color='Black'),
        ]
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows)
        store = Store(self.dir)
        q_out = {it['week']: it for it in store.adjudication_queue(queue='outlier', limit=50)['items']}
        self.assertNotIn('2026W43', q_out)  # 历史单候选极值静默
        self.assertIn('2026W44', q_out)     # 历史多候选保留
        self.assertIn('2026W46', q_out)     # 最新周单候选保留

        q_mom = {it['week']: it for it in store.adjudication_queue(queue='mom', limit=50)['items']}
        self.assertNotIn('2026W43', q_mom)  # 历史单候选环比静默
        self.assertIn('2026W44', q_mom)
        self.assertIn('2026W46', q_mom)

        # stats 汇报静默条数 >= 1，且 clean_issues 默认不含纯历史单候选极值 P0000202
        stats = store._build_adjudication_index()['stats']
        self.assertGreaterEqual(stats['suppressedHistoricalSingle'], 1)
        default_out_ids = {tuple(i['rowIds']) for i in store.clean_issues() if i['kind'] == 'outlier'}
        self.assertNotIn(('P0000202',), default_out_ids)
        self.assertIn(('P0000203',), default_out_ids)
        self.assertIn(('P0000206',), default_out_ids)

    def test_hardlink_backup_isolated_and_incremental_dashboard_skips_untouched_csvs(self):
        """硬链接备份在原子替换后保持原快照不变，且写入展示明细时跳过未改动的共享表 CSV（如销量表）。"""
        raw_r = _price_row('P0000301', '2026W46', '2026-11-11', 'RU', 'IoT', 'HUAWEI', 'AX3 Pro', 5000)
        pc_r = _price_row('P0000302', '2026W46', '2026-11-11', 'RU', 'PC', 'HUAWEI', 'MateBook X Pro', 120000, c1='Ultra 7', c2='16+1TB')
        T.save_table(self.dir, '价格主表', PRICE_COLS, [raw_r, pc_r])
        store = Store(self.dir)
        # 确认清洗写入展示明细（建立 data/dashboard/tables/销量表.csv 并物化 IoT / PC 进正式看板包）
        store.commit_raw_to_display(mode='replace', operator='admin')
        inds = {p['industry'] for p in store.published_pack['dims']['product']}
        self.assertIn('iot', inds)
        self.assertIn('pc', inds)
        dash_sales_path = os.path.join(self.dir, 'dashboard', 'tables', '销量表.csv')
        self.assertTrue(os.path.isfile(dash_sales_path))
        sales_mtime_before = os.stat(dash_sales_path).st_mtime_ns
        raw_path = os.path.join(self.dir, 'tables', '价格主表.csv')
        raw_ino_before = os.stat(raw_path).st_ino
        with open(raw_path, 'rb') as f:
            raw_bytes_before = f.read()

        time.sleep(0.02)
        # 修改价格主表 → 应创建硬链备份，替换后新文件 inode 独立、备份文件保留修改前字节
        out = store.apply('价格主表', [(1, {**raw_r, '平台成交价': '5200', '平台成交价(美元)': '65.00'})], reason='测试硬链备份', operator='admin')
        bid = out['backupId']
        self.assertTrue(bid)
        bak_path = os.path.join(self.dir, 'backups', bid, '价格主表.csv')
        self.assertEqual(os.stat(bak_path).st_ino, raw_ino_before)
        self.assertNotEqual(os.stat(raw_path).st_ino, raw_ino_before)
        with open(bak_path, 'rb') as f:
            self.assertEqual(f.read(), raw_bytes_before)

        # 还原备份应精确恢复 5000
        store.restore(bid, operator='admin')
        restored = next(r for r in store.tables['价格主表'] if r['行ID'] == 'P0000301')
        self.assertEqual(restored['平台成交价'], '5000')

        # 直接修改 看板价格表 1 行 → 销量表.csv 不应被重写（mtime 保持完全一致）
        disp_row = dict(store.tables[T.DASHBOARD_PRICE_TABLE][0])
        sales_mtime_mid = os.stat(dash_sales_path).st_mtime_ns
        time.sleep(0.02)
        store.apply(T.DASHBOARD_PRICE_TABLE, [(1, {**disp_row, '平台成交价': '5100', '平台成交价(美元)': '63.75'})], reason='测试增量发布', operator='admin')
        self.assertEqual(os.stat(dash_sales_path).st_mtime_ns, sales_mtime_mid)
        self.assertEqual(sales_mtime_mid, sales_mtime_before)


class SmoothPreviewHttpRbacTest(unittest.TestCase):
    def setUp(self):
        self.dir = _build_fixture_dir()
        rows = [
            _price_row('P0000401', '2026W45', '2026-11-04', 'RU', '手机', 'HONOR', 'Magic V5', 110000, c1='16+512GB', color='Dawn Gold'),
            _price_row('P0000402', '2026W46', '2026-11-11', 'RU', '手机', 'HONOR', 'Magic V5', 260000, c1='16+512GB', color='Black', trusted='是'),
            _price_row('P0000403', '2026W46', '2026-11-11', 'RU', '手机', 'HONOR', 'Magic V5', 112000, c1='16+512GB', color='Dawn Gold'),
        ]
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows)
        self._old_store = server.App.store
        self._old_auth = server.App.auth
        self._old_mode = server.App.app_mode
        server.App.init(self.dir)
        server.App.auth.create_user('admin_t', '123456', role='admin', display_name='管理员')
        server.App.auth.create_user('viewer_t', '123456', role='viewer', display_name='只读')
        server.App.app_mode = 'full'
        with socket.socket() as s:
            s.bind(('127.0.0.1', 0))
            self.port = s.getsockname()[1]
        self.httpd = ThreadingHTTPServer(('127.0.0.1', self.port), server.Handler)
        self.t = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.t.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        server.App.store = self._old_store
        server.App.auth = self._old_auth
        server.App.app_mode = self._old_mode
        import shutil
        shutil.rmtree(self.dir, ignore_errors=True)

    def _req(self, method, path, body=None, cookie=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        headers = {}
        payload = None
        if body is not None:
            payload = json.dumps(body).encode('utf-8')
            headers['Content-Type'] = 'application/json'
        if cookie:
            headers['Cookie'] = cookie
        conn.request(method, path, payload, headers)
        res = conn.getresponse()
        raw = res.read()
        sc = res.getheader('Set-Cookie')
        conn.close()
        return res.status, json.loads(raw) if raw else {}, sc

    def _login(self, u, p):
        st, _, sc = self._req('POST', '/api/auth/login', {'username': u, 'password': p})
        self.assertEqual(st, 200)
        return sc.split(';', 1)[0]

    def test_smooth_preview_and_adopt_http_rbac(self):
        admin_c = self._login('admin_t', '123456')
        viewer_c = self._login('viewer_t', '123456')
        # viewer 被拒 403
        st_v, _, _ = self._req('GET', '/api/price-adjudication/smooth-preview', cookie=viewer_c)
        self.assertEqual(st_v, 403)
        # admin 正常预览并执行 smooth_coherent
        st_a, data, _ = self._req('GET', '/api/price-adjudication/smooth-preview?cc=RU', cookie=admin_c)
        self.assertEqual(st_a, 200)
        self.assertEqual(data['willChangeCount'], 1)
        st_post, post_data, _ = self._req(
            'POST', '/api/price-adjudication/batch-adopt',
            {'groupIds': data['groupIds'], 'strategy': 'smooth_coherent'},
            cookie=admin_c,
        )
        self.assertEqual(st_post, 200)
        self.assertEqual(post_data['adopted'], 1)
        # dashboard 只读模式返回 404
        server.App.app_mode = 'dashboard'
        st_dash, _, _ = self._req('GET', '/api/price-adjudication/smooth-preview', cookie=admin_c)
        self.assertEqual(st_dash, 404)


if __name__ == '__main__':
    unittest.main()
