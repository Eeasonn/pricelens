"""2026-12-07 Schema 重构（7 项需求）与迁移复盘优化（P0-1..P2-7）回归测试。
运行：cd pricelens && python3 -X utf8 -m unittest server/tests/test_migration_20261207.py
"""
import base64
import http.client
import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.parse
import zipfile
from contextlib import redirect_stdout
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, SERVER)

import import_offer_cli  # noqa: E402
import iso_countries  # noqa: E402
import pack_builder  # noqa: E402
import raw_cleaner  # noqa: E402
import tables as T  # noqa: E402
import validate as V  # noqa: E402
import xlsx_io  # noqa: E402
from store import Store, WriteRejected  # noqa: E402
from test_data_service import free_port, price_row, seed_accounts, tree_row, write_fixture  # noqa: E402
from test_raw_cleaner import _make_multisheet_xlsx  # noqa: E402


def _load_server_module():
    spec = importlib.util.spec_from_file_location('pricelens_server_entry', os.path.join(SERVER, 'server.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _raw_std_row(**kw):
    row = {
        '时间周期': '2026W47',
        '采集时间': '2026-11-18 10:00:00',
        '国家/地区': '沙特',
        '货币': 'SAR',
        '汇率': '3.75',
        '品类': '手机',
        '品牌': 'HUAWEI',
        '型号': 'Mate 70',
        '系列': 'MATE',
        '型号规格': '12+512GB',
        '平台': 'Amazon',
        '店铺名称': 'Official Store',
        '显示店铺名称': 'Amazon 1P',
        '平台成交价-本币': '4500',
        '平台划线价-本币': '4999',
        '平台成交价-美元': '1200',
        '是否套装': '0',
        '分期': '',
        '促销': '',
        '商品链接': 'https://example.com/m70',
        '截图名称': 'm70.png',
    }
    row.update(kw)
    return row


class TestSchemaAndItems1to7(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-mig-s-')
        write_fixture(self.dir)
        self.store = Store(self.dir)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_item1_raw_shop_prioritized_over_displayed_store(self):
        cols = [
            '时间周期', '采集时间', '国家/地区', '货币', '汇率', '品类', '品牌', '型号', '系列',
            '型号规格', '平台', '店铺名称', '显示店铺名称', '平台成交价-本币', '平台划线价-本币',
            '平台成交价-美元', '是否套装', '分期', '促销', '商品链接', '截图名称',
        ]
        # 1) 两者都有时优先取「店铺名称」；2) 原始店铺为空时兜底「显示店铺名称」
        data = _make_multisheet_xlsx([(
            '汇总',
            cols,
            [
                _raw_std_row(店铺名称='Official Store X', 显示店铺名称='Shopee 3P', 型号规格='12+512GB'),
                _raw_std_row(店铺名称='', 显示店铺名称='Amazon 1P', 型号规格='12+256GB'),
            ],
        )])
        out = raw_cleaner.clean_raw_upload(data, self.store.tables, {})
        rows = [r for _, r in out['cleanedWithLine']]
        self.assertEqual(rows[0]['店铺'], 'Official Store X')
        self.assertEqual(rows[1]['店铺'], 'Amazon 1P')

    def test_item2_country_default_platform_4cols_and_optional_region(self):
        self.assertEqual(T.TABLES['国家默认平台']['columns'], ['行ID', '国家编码', '国家名', '默认平台'])
        row = price_row('P0099901', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Mate 70', 4500, c1='12+512GB')
        row['区域'] = ''
        cats = V.build_catalogs(self.store.tables)
        res = V.validate_price_row(row, 2, cats, {}, {})
        self.assertNotEqual(res['status'], 'error', res)
        row_bad_reg = dict(row, 区域='火星')
        res2 = V.validate_price_row(row_bad_reg, 3, cats, {}, {})
        self.assertNotEqual(res2['status'], 'error')
        self.assertTrue(any('火星' in w for w in res2.get('warnings') or []), res2)

    def test_item3_product_tree_11cols_and_dynamic_is_own(self):
        cols = T.TABLES['产品树']['columns']
        self.assertEqual(len(cols), 11)
        for removed in ('价格行数', '是否我司', '在采国家'):
            self.assertNotIn(removed, cols)
        pack = pack_builder.PackBuilder().build(self.store.tables)
        by_brand = {p['brand']: p['is_own'] for p in pack['dims']['product']}
        self.assertTrue(by_brand['HUAWEI'])
        self.assertFalse(by_brand['SAMSUNG'])
        with mock.patch.dict(os.environ, {'PRICLENS_OWN_BRAND': 'SAMSUNG'}):
            pack2 = pack_builder.PackBuilder().build(self.store.tables)
            by_brand2 = {p['brand']: p['is_own'] for p in pack2['dims']['product']}
            self.assertTrue(by_brand2['SAMSUNG'])
            self.assertFalse(by_brand2['HUAWEI'])

    def test_item4_promo_platform_all_normalization_and_validation(self):
        for tok in ('ALL', 'all', '全部', '全平台', '*'):
            self.assertEqual(T.normalize_promo_platforms(tok), '')
        cats = V.build_catalogs(self.store.tables)
        res_bad = V.validate_simple_row('大促表', {
            '行ID': 'H0000100', '国家': 'SA', '促销名': 'Test', '开始': '2026-11-01', '结束': '2026-11-10', '关联平台': '线下',
        }, 2, cats, {}, {})
        self.assertEqual(res_bad['status'], 'error')
        res_ok = V.validate_simple_row('大促表', {
            '行ID': 'H0000101', '国家': 'SA', '促销名': 'AllPlat', '开始': '2026-11-01', '结束': '2026-11-10', '关联平台': 'ALL',
        }, 3, cats, {}, {})
        self.assertNotEqual(res_ok['status'], 'error')
        res_multi = V.validate_simple_row('大促表', {
            '行ID': 'H0000102', '国家': 'SA', '促销名': 'Concrete', '开始': '2026-11-01', '结束': '2026-11-10', '关联平台': 'Shopee、Amazon',
        }, 4, cats, {}, {})
        self.assertNotEqual(res_multi['status'], 'error')
        promo_dims = pack_builder.build_promo([
            {'行ID': 'H1', '国家': 'SA', '促销名': 'P1', '开始': '2026-11-01', '结束': '2026-11-10', '关联平台': 'ALL'},
            {'行ID': 'H2', '国家': 'SA', '促销名': 'P2', '开始': '2026-11-11', '结束': '2026-11-15', '关联平台': 'Shopee、Amazon'},
        ])['promo']
        self.assertIsNone(promo_dims[0]['platforms'])
        self.assertEqual(promo_dims[1]['platforms'], ['Shopee', 'Amazon'])

    def test_item5_brand_order_6cols_validation_expand_and_pack(self):
        self.assertEqual(T.TABLES['对比品牌配置']['columns'], ['行ID', '国家编码', '产业', '排序', '品牌', '备注'])
        cats = V.build_catalogs(self.store.tables)
        # 产业默认（国家为空）允许；两者皆空拒绝；排序非正数拒绝
        r_ind = V.validate_rows('对比品牌配置', [
            (2, {'行ID': '', '国家编码': '', '产业': '手机', '排序': '1', '品牌': 'SAMSUNG', '备注': ''}),
        ], cats, [])
        self.assertNotEqual(r_ind[0]['status'], 'error', r_ind)
        r_empty = V.validate_rows('对比品牌配置', [
            (3, {'行ID': '', '国家编码': '', '产业': '', '排序': '1', '品牌': 'SAMSUNG', '备注': ''}),
        ], cats, [])
        self.assertEqual(r_empty[0]['status'], 'error')
        r_zero = V.validate_rows('对比品牌配置', [
            (4, {'行ID': '', '国家编码': 'SA', '产业': '手机', '排序': '0', '品牌': 'SAMSUNG', '备注': ''}),
        ], cats, [])
        self.assertEqual(r_zero[0]['status'], 'error')

        # 同作用域排序重复应判错
        dup_rank = V.validate_rows('对比品牌配置', [
            (2, {'行ID': '', '国家编码': '', '产业': '手机', '排序': '1', '品牌': 'SAMSUNG', '备注': ''}),
            (3, {'行ID': '', '国家编码': '', '产业': '手机', '排序': '1', '品牌': 'APPLE', '备注': ''}),
        ], cats, [])
        self.assertEqual(dup_rank[1]['status'], 'error')

        # 旧格式「品牌顺序」字符串展开 + pack_builder 排序
        legacy = [{'行ID': 'B0000001', '国家编码': '', '产业': '手机', '品牌顺序': 'XIAOMI、APPLE', '备注': 'legacy'}]
        expanded = T.expand_legacy_brand_order_rows(legacy)
        self.assertEqual([(r['排序'], r['品牌']) for r in expanded], [('1', 'XIAOMI'), ('2', 'APPLE')])
        tree_with_apple = list(self.store.tables['产品树']) + [
            tree_row('T0000099', '手机', 'APPLE', 'iPhone 16', 'iPhone', '否', '12+256GB'),
        ]
        built = pack_builder.build_brand_order([
            {'行ID': 'R1', '国家编码': '', '产业': '手机', '排序': '2', '品牌': 'APPLE', '备注': ''},
            {'行ID': 'R2', '国家编码': '', '产业': '手机', '排序': '1', '品牌': 'SAMSUNG', '备注': ''},
        ], tree_with_apple)
        self.assertEqual(built['brandOrder'], [{'country_code': None, 'industry': 'phone', 'brands': ['SAMSUNG', 'APPLE']}])

        # 同批互换排序 1↔2 应成功；与未参与本批的既有顺位撞号仍应报错
        tables = {k: list(v) for k, v in self.store.tables.items()}
        tables['产品树'] = tree_with_apple
        tables['对比品牌配置'] = [
            {'行ID': 'D0000001', '国家编码': 'SA', '产业': '手机', '排序': '1', '品牌': 'APPLE', '备注': 'r'},
            {'行ID': 'D0000002', '国家编码': 'SA', '产业': '手机', '排序': '2', '品牌': 'SAMSUNG', '备注': 'r'},
            {'行ID': 'D0000003', '国家编码': 'SA', '产业': '手机', '排序': '3', '品牌': 'HUAWEI', '备注': 'r'},
        ]
        cats2 = V.build_catalogs(tables)
        swap_res = V.validate_rows('对比品牌配置', [
            (2, {'行ID': 'D0000001', '国家编码': 'SA', '产业': '手机', '排序': '2', '品牌': 'APPLE', '备注': 'r'}),
            (3, {'行ID': 'D0000002', '国家编码': 'SA', '产业': '手机', '排序': '1', '品牌': 'SAMSUNG', '备注': 'r'}),
        ], cats2, tables['对比品牌配置'])
        self.assertTrue(all(x['status'] != 'error' for x in swap_res), swap_res)
        # 与未改动的 D0000003（排序 3）冲突仍应拦截
        hit_untouched = V.validate_rows('对比品牌配置', [
            (2, {'行ID': 'D0000001', '国家编码': 'SA', '产业': '手机', '排序': '3', '品牌': 'APPLE', '备注': 'r'}),
        ], cats2, tables['对比品牌配置'])
        self.assertEqual(hit_untouched[0]['status'], 'error')
        self.assertTrue(any('D0000003' in rs for rs in hit_untouched[0]['reasons']), hit_untouched)

    def test_item6_default_presentation_11cols_industry_fallback(self):
        cols = T.TABLES['国家产业默认呈现']['columns']
        self.assertEqual(len(cols), 11)
        self.assertNotIn('默认竞品', cols)
        cats = V.build_catalogs(self.store.tables)
        r_ok = V.validate_rows('国家产业默认呈现', [(2, {
            '行ID': '', '国家编码': '', '产业': '手机', '组序': '1',
            '主品牌': 'HUAWEI', '主型号': 'Mate 70', '主配置1': '12+512GB',
            '主配置2': '', '主配置3': '', '主配置4': '', '备注': '',
        })], cats, [])
        self.assertNotEqual(r_ok[0]['status'], 'error', r_ok)
        r_bad = V.validate_rows('国家产业默认呈现', [(3, {
            '行ID': '', '国家编码': 'SA', '产业': '', '组序': '1',
            '主品牌': 'HUAWEI', '主型号': 'Mate 70', '主配置1': '12+512GB',
            '主配置2': '', '主配置3': '', '主配置4': '', '备注': '',
        })], cats, [])
        self.assertEqual(r_bad[0]['status'], 'error')

        tables = {k: list(v) for k, v in self.store.tables.items()}
        tables['国家产业默认呈现'] = [{
            '行ID': 'D0000001', '国家编码': '', '产业': '手机', '组序': '1',
            '主品牌': 'HUAWEI', '主型号': 'Mate 70', '主配置1': '12+512GB',
            '主配置2': '', '主配置3': '', '主配置4': '', '备注': '产业兜底',
        }]
        pack = pack_builder.PackBuilder().build(tables)
        dps = pack['dims']['defaultPresentation']
        self.assertEqual(len(dps), 1)
        self.assertIsNone(dps[0]['country_code'])
        self.assertEqual(dps[0]['competitor_sku_ids'], [])

    def test_item7_single_link_table_url_guard_and_auto_sync(self):
        self.assertIn('链接运营表', T.URL_VALIDATED_TABLES)
        self.assertEqual(len(T.TABLES['链接运营表']['columns']), 15)
        cats = V.build_catalogs(self.store.tables)
        for bad_url in ('javascript:alert(1)', 'ftp://example.com/item'):
            res = V.validate_simple_row('链接运营表', {
                '行ID': 'L1', '国家': 'SA', '产业': '手机', '平台': 'Amazon',
                '品牌': 'HUAWEI', '型号': 'Mate 70', '配置1': '12+512GB', '配置2': '', '配置3': '', '配置4': '',
                '网络制式': '', '材质': '', '链接': bad_url, '链接来源': '人工', '备注': '',
            }, 2, cats, {}, {})
            self.assertEqual(res['status'], 'error', bad_url)

        # 加入一条 采信='是' 且价格更高的 2026W48 候选（同周不同店铺），验证同步优先采用 采信=='是'
        p_extra = dict(
            price_row('P0099902', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Mate 70', '5200', c1='12+512GB', fx='3.75'),
            店铺='TrustedShop',
            颜色='Black',
            采信='是',
            链接='https://example.com/trusted-m70',
        )
        p_low = dict(
            price_row('P0099903', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Mate 70', '4100', c1='12+512GB', fx='3.75'),
            店铺='LowShop',
            颜色='Blue',
            采信='',
            链接='https://example.com/cheap-m70',
        )
        self.store.apply('价格主表', [(2, p_extra), (3, p_low)], (), '测试链接自动同步', 'admin')
        links = self.store.tables['链接运营表']
        m70_link = next(r for r in links if r['型号'] == 'Mate 70' and r['平台'] == 'Amazon')
        self.assertEqual(m70_link['链接'], 'https://example.com/trusted-m70')
        self.assertEqual(m70_link['链接来源'], '自动')

        # 改写为人工链接：普通 sync_links 应保留；force_reset_manual=True 才覆盖回自动
        m70_manual = dict(m70_link, 链接='https://example.com/manual-override', 链接来源='人工')
        self.store.apply('链接运营表', [(2, m70_manual)], (), '人工固定链接', 'admin')
        r1 = self.store.sync_links(force_reset_manual=False, operator='admin')
        self.assertGreaterEqual(r1['preservedManual'], 1)
        cur = next(r for r in self.store.tables['链接运营表'] if r['型号'] == 'Mate 70' and r['平台'] == 'Amazon')
        self.assertEqual(cur['链接'], 'https://example.com/manual-override')
        self.assertEqual(cur['链接来源'], '人工')

        self.store.sync_links(force_reset_manual=True, operator='admin')
        cur2 = next(r for r in self.store.tables['链接运营表'] if r['型号'] == 'Mate 70' and r['平台'] == 'Amazon')
        self.assertEqual(cur2['链接'], 'https://example.com/trusted-m70')
        self.assertEqual(cur2['链接来源'], '自动')


class TestMigrationP0P1P2(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix='pl-mig-srv-')
        write_fixture(cls.dir)
        cls.creds = seed_accounts(cls.dir)
        cls.port = free_port()
        env = dict(os.environ, PRICLENS_PORT=str(cls.port), PRICLENS_DATA_DIR=cls.dir)
        cls.log = open(os.path.join(cls.dir, 'server.log'), 'w', encoding='utf-8')
        cls.proc = subprocess.Popen(
            [sys.executable, '-X', 'utf8', '-u', os.path.join(SERVER, 'server.py')],
            env=env,
            stdout=cls.log,
            stderr=subprocess.STDOUT,
        )
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                if cls.req('GET', '/api/ping')[0] == 200:
                    break
            except OSError:
                time.sleep(0.2)
        else:
            raise RuntimeError('测试服务器没有起来')

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            cls.proc.kill()
        cls.log.close()
        shutil.rmtree(cls.dir, ignore_errors=True)

    @classmethod
    def req(cls, method, path, body=None, cookie=None, headers=None, raw=False):
        conn = http.client.HTTPConnection('127.0.0.1', cls.port, timeout=30)
        h = dict(headers or {})
        if cookie:
            h['Cookie'] = cookie
        data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode('utf-8')
        if data is not None and 'Content-Type' not in h:
            h['Content-Type'] = 'application/json'
        conn.request(method, path, body=data, headers=h)
        res = conn.getresponse()
        payload = res.read()
        out_headers = dict(res.getheaders())
        conn.close()
        if raw:
            return res.status, payload, out_headers
        return res.status, (json.loads(payload) if payload else None), out_headers

    def login(self, user='root'):
        status, body, headers = self.req('POST', '/api/auth/login', {'username': user, 'password': self.creds[user]})
        self.assertEqual(status, 200, body)
        return headers['Set-Cookie'].split(';')[0]

    def test_p0_1_xlsx_limit_env_and_doctype_guard(self):
        self.assertEqual(xlsx_io.MAX_UNPACKED_BYTES, 1024 * 1024 * 1024)
        with mock.patch.dict(os.environ, {'PRICLENS_MAX_UNPACKED_MB': '32'}):
            self.assertEqual(xlsx_io.max_unpacked_bytes(), 32 * 1024 * 1024)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, 'w') as zf:
            zf.writestr('xl/workbook.xml', '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY x "1">]><workbook/>')
        with self.assertRaises(ValueError):
            xlsx_io.read_xlsx(buf.getvalue())

    def test_p0_2_mixed_inverted_fx_derivation(self):
        cols = [
            '时间周期', '采集时间', '国家/地区', '货币', '汇率', '品类', '品牌', '型号',
            '型号规格', '平台', '店铺名称', '平台成交价-本币', '平台成交价-美元',
        ]
        # 2 行正常基准 3.75（确立 med=3.75）+ 1 行颠倒汇率 0.266667（无美元价不触发反推）+ 1 行空汇率反推
        data = _make_multisheet_xlsx([(
            '汇总',
            cols,
            [
                _raw_std_row(型号规格='12+256GB', **{'汇率': '3.75', '平台成交价-本币': '3750', '平台成交价-美元': '1000'}),
                _raw_std_row(型号规格='8+256GB', **{'汇率': '3.75', '平台成交价-本币': '3000', '平台成交价-美元': '800'}),
                _raw_std_row(型号规格='12+512GB', **{'汇率': '0.266667', '平台成交价-本币': '4500', '平台成交价-美元': ''}),
                _raw_std_row(型号规格='16+512GB', **{'汇率': '', '平台成交价-本币': '3750', '平台成交价-美元': '1000'}),
            ],
        )])
        st = Store(self.dir)
        out = raw_cleaner.clean_raw_upload(data, st.tables, {})
        inc = out['incrementalSummary']
        self.assertGreaterEqual(inc.get('fxDerivedCount', 0), 1)
        self.assertGreaterEqual(inc.get('fxInvertedCount', 0), 1)
        rows = [r for _, r in out['cleanedWithLine']]
        self.assertAlmostEqual(float(rows[2]['汇率(本币/美元)']), 3.75, places=1)
        self.assertAlmostEqual(float(rows[3]['汇率(本币/美元)']), 3.75, places=1)

    def test_p0_3_auto_fix_variants_and_p2_4_duplicate_policies(self):
        cols = [
            '时间周期', '采集时间', '国家/地区', '货币', '汇率', '品类', '品牌', '型号',
            '型号规格', '平台', '店铺名称', '平台成交价-本币', '平台成交价-美元',
        ]
        data = _make_multisheet_xlsx([(
            '汇总',
            cols,
            [
                _raw_std_row(型号='MATE 70', 型号规格='12+512GB', **{'平台成交价-本币': '4500', '平台成交价-美元': '1200'}),
                _raw_std_row(型号='Mate  70', 型号规格='12+512GB', **{'平台成交价-本币': '4400', '平台成交价-美元': '1173'}),
            ],
        )])
        st = Store(self.dir)
        prev_rev = st.preview_raw_upload(data, {'autoFixVariants': True, 'duplicatePolicy': 'review'})
        self.assertGreaterEqual(prev_rev.get('reviewCount', 0), 1)
        cleaned_first = raw_cleaner.clean_raw_upload(data, st.tables, {'autoFixVariants': True, 'duplicatePolicy': 'first'})
        self.assertEqual([r['平台成交价'] for _, r in cleaned_first['cleanedWithLine']], ['4500'])
        cleaned_last = raw_cleaner.clean_raw_upload(data, st.tables, {'autoFixVariants': True, 'duplicatePolicy': 'last'})
        self.assertEqual([r['平台成交价'] for _, r in cleaned_last['cleanedWithLine']], ['4400'])
        self.assertGreaterEqual(len(cleaned_last.get('duplicateSamples') or []), 1)

    def test_p0_4_and_5_allow_partial_replace_error_groups_and_guard(self):
        cols = [
            '时间周期', '采集时间', '国家/地区', '货币', '汇率', '品类', '品牌', '型号',
            '型号规格', '平台', '店铺名称', '平台成交价-本币', '平台成交价-美元', '网址链接',
        ]
        # 1 条有效 + 1 条未登记平台（不自动声明）导致标准校验失败（触发 errorGroups 与 skippedRows）
        bad_and_good = _make_multisheet_xlsx([(
            '汇总',
            cols,
            [
                _raw_std_row(型号='Mate 70', 型号规格='12+512GB', 网址链接='https://example.com/ok'),
                _raw_std_row(型号='Mate 70', 型号规格='12+256GB', 平台='UnregisteredPlatX', 网址链接='https://example.com/err'),
            ],
        )])
        st_dir = tempfile.mkdtemp(prefix='pl-pr-')
        try:
            write_fixture(st_dir)
            st = Store(st_dir)
            prev = st.preview_raw_upload(bad_and_good, {'updateMode': 'replace'})
            self.assertGreaterEqual(len(prev.get('errorGroups') or []), 1)
            out = st.apply_raw_clean(
                bad_and_good,
                {'updateMode': 'replace', 'allowPartialReplace': True},
                mode='replace',
                operator='admin',
            )
            self.assertEqual(len(st.tables['价格主表']), 1)
            self.assertGreaterEqual(out['skippedRows']['total'], 1)

            all_bad = _make_multisheet_xlsx([(
                '汇总',
                cols,
                [_raw_std_row(型号='Mate 70', 型号规格='12+256GB', 平台='UnregisteredPlatX', 网址链接='https://example.com/only')],
            )])
            with self.assertRaises(WriteRejected):
                st.apply_raw_clean(
                    all_bad,
                    {'updateMode': 'replace', 'allowPartialReplace': True},
                    mode='replace',
                    operator='admin',
                )
            self.assertEqual(len(st.tables['价格主表']), 1)
        finally:
            shutil.rmtree(st_dir, ignore_errors=True)

    def test_p1_1_english_headers_and_400_mismatch(self):
        cookie = self.login('root')
        bad_xlsx = _make_multisheet_xlsx([('Sheet1', ['foo', 'bar'], [{'foo': '1', 'bar': '2'}])])
        b64_bad = base64.b64encode(bad_xlsx).decode('ascii')
        st_code, err_body, _ = self.req('POST', '/api/tables/raw-clean/preview', {'fileBase64': b64_bad}, cookie=cookie)
        self.assertEqual(st_code, 400)
        self.assertEqual(err_body.get('code'), 'raw_header_mismatch')
        self.assertTrue(isinstance(err_body.get('missingColumns'), list))

        en_cols = [
            'tech_date', 'collection_time', 'country', 'currency', 'exchange_rate',
            'category', 'brand', 'model', 'color_size', 'platform',
            'shop_name', 'shop_name_new', 'platform_selling_price_local', 'platform_selling_price_usd',
        ]
        en_row = {
            'tech_date': '2026W47',
            'collection_time': '2026-11-18 09:30:00',
            'country': 'South Korea',
            'currency': 'KRW',
            'exchange_rate': '1400',
            'category': 'Smartphone',
            'brand': 'HUAWEI',
            'model': 'Mate 70',
            'color_size': '12+512GB',
            'platform': 'Coupang',
            'shop_name': 'Raw Korean Store',
            'shop_name_new': 'Coupang 1P',
            'platform_selling_price_local': '1400000',
            'platform_selling_price_usd': '1000',
        }
        en_xlsx = _make_multisheet_xlsx([('汇总', en_cols, [en_row])])
        st_local = Store(self.dir)
        out = raw_cleaner.clean_raw_upload(en_xlsx, st_local.tables, {})
        self.assertGreaterEqual(len(out['columnMapping']), 10)
        kr = iso_countries.resolve_iso_country('South Korea')
        self.assertIsNotNone(kr)
        self.assertEqual((kr['code'], kr['currency']), ('KR', 'KRW'))
        all_rows = [r for _, r in out['cleanedWithLine']] + out['reviewRows']
        self.assertEqual(all_rows[0]['店铺'], 'Raw Korean Store')
        self.assertEqual(all_rows[0]['国家编码'], 'KR')

    def test_p1_3_p1_4_async_jobs_cache_reuse_export_and_p2_3_batches(self):
        cookie = self.login('root')
        cols = [
            '时间周期', '采集时间', '国家/地区', '货币', '汇率', '品类', '品牌', '型号', '系列',
            '型号规格', '平台', '店铺名称', '平台成交价-本币', '平台划线价-本币', '平台成交价-美元', '网址链接',
        ]
        good_and_new = _make_multisheet_xlsx([(
            '汇总',
            cols,
            [
                _raw_std_row(型号='Mate 70', 型号规格='12+512GB', 网址链接='https://example.com/m70'),
                _raw_std_row(型号='BrandNewPhone', 系列='NOVA', 型号规格='8+256GB', 平台='NewShop', 网址链接='https://example.com/new'),
            ],
        )])
        b64 = base64.b64encode(good_and_new).decode('ascii')

        # 1) 异步 preview-job + 轮询完成（传入 updateMode='incremental' 以对齐 apply 默认 decisions）
        code, jres, _ = self.req('POST', '/api/tables/raw-clean/preview-job', {
            'fileBase64': b64,
            'decisions': {'autoDeclareNew': True, 'weekBasis': 'explicit', 'updateMode': 'incremental'},
        }, cookie=cookie)
        self.assertEqual(code, 200, jres)
        jid = jres['jobId']
        job_done = None
        for _ in range(50):
            jc, jbody, _ = self.req('GET', f'/api/tables/raw-clean/job/{jid}', cookie=cookie)
            self.assertEqual(jc, 200)
            if jbody['status'] in ('done', 'error'):
                job_done = jbody
                break
            time.sleep(0.1)
        self.assertIsNotNone(job_done)
        self.assertEqual(job_done['status'], 'done', job_done)
        cache_key = job_done['result']['cacheKey']
        self.assertTrue(cache_key)

        # 2) apply-job 携带一致 decisions + cacheKey 命中预览缓存 reusedPreview=True
        _, tinfo, _ = self.req('GET', '/api/tables', cookie=cookie)
        ver = tinfo['tablesVersion']
        code2, japply, _ = self.req('POST', '/api/tables/raw-clean/apply-job', {
            'fileBase64': b64,
            'decisions': {'autoDeclareNew': True, 'weekBasis': 'explicit', 'updateMode': 'incremental', 'cacheKey': cache_key},
            'updateMode': 'incremental',
            'mode': 'upsert',
        }, cookie=cookie, headers={'If-Match': f'"{ver}"'})
        self.assertEqual(code2, 200, japply)
        apply_done = None
        for _ in range(50):
            jc, jbody, _ = self.req('GET', f'/api/tables/raw-clean/job/{japply["jobId"]}', cookie=cookie)
            self.assertEqual(jc, 200)
            if jbody['status'] in ('done', 'error'):
                apply_done = jbody
                break
            time.sleep(0.1)
        self.assertEqual(apply_done['status'], 'done', apply_done)
        self.assertTrue(apply_done['result']['reusedPreview'])

        # 3) 决策变化导致 cacheKey 失效（reusedPreview=False）
        _, tinfo2, _ = self.req('GET', '/api/tables', cookie=cookie)
        ver2 = tinfo2['tablesVersion']
        code3, apply_miss, _ = self.req('POST', '/api/tables/raw-clean/apply', {
            'fileBase64': b64,
            'decisions': {'autoDeclareNew': True, 'weekBasis': 'crawl', 'updateMode': 'incremental', 'cacheKey': cache_key},
            'updateMode': 'incremental',
            'mode': 'upsert',
        }, cookie=cookie, headers={'If-Match': f'"{ver2}"'})
        self.assertEqual(code3, 200, apply_miss)
        self.assertFalse(apply_miss['reusedPreview'])

        # 4) P2-3 import-review-batches 查询与归档消除
        bc, bbody, _ = self.req('GET', '/api/import-review-batches', cookie=cookie)
        self.assertEqual(bc, 200)
        self.assertGreaterEqual(len(bbody.get('batches') or []), 1)
        bid = bbody['batches'][0]['batchId']
        dc, dbody, _ = self.req('POST', f'/api/import-review-batches/{urllib.parse.quote(bid, safe="")}/dismiss', {}, cookie=cookie)
        self.assertEqual((dc, dbody.get('ok')), (200, True))
        self.assertFalse(any(b['batchId'] == bid for b in dbody.get('batches') or []))

        # 5) P0-5 export kind='errors' csv & xlsx
        bad_row_xlsx = _make_multisheet_xlsx([(
            '汇总', cols, [_raw_std_row(型号='Mate 70', 平台='UnregisteredPlatX', 网址链接='https://example.com/err')],
        )])
        b64_err = base64.b64encode(bad_row_xlsx).decode('ascii')
        ec1, csv_bytes, _ = self.req('POST', '/api/tables/raw-clean/export', {
            'fileBase64': b64_err, 'decisions': {}, 'kind': 'errors', 'format': 'csv',
        }, cookie=cookie, raw=True)
        self.assertEqual(ec1, 200)
        self.assertIn('UnregisteredPlatX'.encode('utf-8'), csv_bytes)
        ec2, xlsx_bytes, _ = self.req('POST', '/api/tables/raw-clean/export', {
            'fileBase64': b64_err, 'decisions': {}, 'kind': 'errors', 'format': 'xlsx',
        }, cookie=cookie, raw=True)
        self.assertEqual(ec2, 200)
        self.assertTrue(xlsx_bytes.startswith(b'PK'))

    def test_p1_5_pid_lock_and_p2_1_week_basis_p2_2_replace_fx(self):
        srv_mod = _load_server_module()
        tmp = tempfile.mkdtemp(prefix='pl-pid-')
        try:
            lock_path = srv_mod.acquire_pid_lock(tmp, 18321)
            self.assertTrue(os.path.isfile(lock_path))
            with open(lock_path, 'w', encoding='utf-8') as f:
                json.dump({'pid': os.getppid(), 'port': 18321}, f)
            with self.assertRaises(RuntimeError):
                srv_mod.acquire_pid_lock(tmp, 18321)
            with open(lock_path, 'w', encoding='utf-8') as f:
                json.dump({'pid': os.getpid(), 'port': 18321}, f)
            srv_mod.release_pid_lock(tmp)
            self.assertFalse(os.path.exists(lock_path))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

        cols = [
            '时间周期', '采集时间', '国家/地区', '货币', '汇率', '品类', '品牌', '型号',
            '型号规格', '平台', '店铺名称', '平台成交价-本币', '平台成交价-美元',
        ]
        # 采集日期在 W47，源周次填 2026W46（相邻周）；另加 1 条缺价待复核行测 droppedReview
        raw = _make_multisheet_xlsx([(
            '汇总',
            cols,
            [
                _raw_std_row(时间周期='2026W46', 采集时间='2026-11-18', 汇率='4.00', 型号='Mate 70', 型号规格='12+512GB', **{'平台成交价-本币': '4000', '平台成交价-美元': '1000'}),
                _raw_std_row(时间周期='2026W46', 采集时间='2026-11-18', 汇率='4.00', 型号='Mate 70', 型号规格='12+256GB', **{'平台成交价-本币': '', '平台成交价-美元': ''}),
            ],
        )])
        st_dir = tempfile.mkdtemp(prefix='pl-wb-')
        try:
            write_fixture(st_dir)
            st = Store(st_dir)
            prev = st.preview_raw_upload(raw, {'updateMode': 'replace', 'weekBasis': 'explicit'})
            self.assertGreaterEqual(len(prev.get('weekConflictSamples') or []), 1)
            out = st.apply_raw_clean(
                raw, {'updateMode': 'replace', 'weekBasis': 'explicit'}, mode='replace', operator='admin',
            )
            self.assertEqual(st.tables['价格主表'][0]['周'], '2026W46')
            self.assertEqual(out.get('droppedReview'), 1)
        finally:
            shutil.rmtree(st_dir, ignore_errors=True)

    def test_p2_7_import_offer_cli_offline(self):
        tmp = tempfile.mkdtemp(prefix='pl-cli-')
        try:
            data_dir = os.path.join(tmp, 'data')
            write_fixture(data_dir)
            cols = [
                '时间周期', '采集时间', '国家/地区', '货币', '汇率', '品类', '品牌', '型号',
                '型号规格', '平台', '店铺名称', '平台成交价-本币', '平台成交价-美元',
            ]
            xlsx_path = os.path.join(tmp, 'offer.xlsx')
            with open(xlsx_path, 'wb') as f:
                f.write(_make_multisheet_xlsx([(
                    '汇总',
                    cols,
                    [
                        _raw_std_row(时间周期='2026W47', 型号='Mate 70', 型号规格='12+512GB'),
                        _raw_std_row(时间周期='2026W48', 型号='Mate 70', 型号规格='12+512GB', 采集时间='2026-11-25 10:00:00'),
                    ],
                )]))
            out_csv = os.path.join(tmp, 'cleaned.csv')
            buf1 = io.StringIO()
            with redirect_stdout(buf1):
                rc1 = import_offer_cli.main(['转换', xlsx_path, '--data-dir', data_dir, '-o', out_csv])
            self.assertEqual(rc1, 0)
            self.assertTrue(os.path.isfile(out_csv))
            self.assertIn('对账：', buf1.getvalue())

            buf2 = io.StringIO()
            with redirect_stdout(buf2):
                rc2 = import_offer_cli.main(['预检', xlsx_path, '--data-dir', data_dir, '--mode', 'replace'])
            self.assertEqual(rc2, 0)
            self.assertIn('对账：', buf2.getvalue())

            buf3 = io.StringIO()
            with redirect_stdout(buf3):
                rc3 = import_offer_cli.main([
                    '导入', xlsx_path, '--data-dir', data_dir, '--mode', 'replace', '--port', '65531', '--yes',
                ])
            self.assertEqual(rc3, 0)
            st2 = Store(data_dir)
            self.assertEqual(len(st2.tables['价格主表']), 2)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    unittest.main()
