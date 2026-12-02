import os
import shutil
import sys
import tempfile
import unittest

SERVER_DIR = os.path.dirname(os.path.abspath(__file__))
if SERVER_DIR not in sys.path:
    sys.path.insert(0, SERVER_DIR)

import pack_builder
import store as S
from tables import TABLES, load_table, save_table


class ChinaJdE2ETest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='pricelens-cn-e2e-')
        tables_dir = os.path.join(self.tmp, 'tables')
        os.makedirs(tables_dir, exist_ok=True)
        real_tables = os.path.join(SERVER_DIR, 'data', 'tables')
        if os.path.isdir(real_tables):
            for name in os.listdir(real_tables):
                if name.endswith('.csv'):
                    shutil.copy2(os.path.join(real_tables, name), os.path.join(tables_dir, name))
        else:
            for t, schema in TABLES.items():
                save_table(self.tmp, t, list(schema['columns']), [])
        self.store = S.Store(self.tmp)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_import_china_two_chinese_platforms_new_week_and_new_brand(self):
        # 2026W49: Monday 2026-11-30, Wednesday 2026-12-02, Sunday 2026-12-06
        rows = [
            (2, {
                '周': '2026W49',
                '采集日期': '2026-12-02',
                '国家编码': 'CN',
                '国家名': '中国',
                '区域': '中国区',
                '币种': 'CNY',
                '汇率(本币/美元)': '7.2',
                '产业': '手机',
                '品牌': 'HUAWEI',
                '型号': 'Mate 80 Pro',
                '配置1': '12+512GB',
                '平台': '京东',
                '平台成交价': '6999',
                '平台划线价': '7499',
                '新增型号': '是',
                '系列': 'Mate',
                '新增平台': '是',
                '新增国家': '是',
            }),
            (3, {
                '周': '2026W49',
                '采集日期': '2026-12-02',
                '国家编码': 'CN',
                '国家名': '中国',
                '区域': '中国区',
                '币种': 'CNY',
                '汇率(本币/美元)': '7.2',
                '产业': '手机',
                '品牌': 'HUAWEI',
                '型号': 'Mate 80 Pro',
                '配置1': '12+512GB',
                '平台': '天猫',
                '平台成交价': '7099',
                '平台划线价': '7499',
                '新增型号': '是',
                '系列': 'Mate',
                '新增平台': '是',
                '新增国家': '是',
            }),
            (4, {
                '周': '2026W49',
                '采集日期': '2026-12-02',
                '国家编码': 'CN',
                '国家名': '中国',
                '区域': '中国区',
                '币种': 'CNY',
                '汇率(本币/美元)': '7.2',
                '产业': '手机',
                '品牌': 'NEWCHINA',
                '型号': 'Alpha One',
                '配置1': '16+512GB',
                '平台': '京东',
                '平台成交价': '5999',
                '平台划线价': '6299',
                '新增型号': '是',
                '系列': 'Alpha',
                '新增平台': '是',
                '新增国家': '是',
            }),
        ]

        out = self.store.apply('价格主表', rows, reason='E2E中国区测试', operator='test')
        errors = [r for r in out['results'] if r['status'] == 'error']
        self.assertEqual(errors, [], f'Unexpected validation errors: {errors}')
        self.assertEqual(out['summary']['new'], 3)

        # 1. Auto-registered in 国家默认平台
        _, country_rows = load_table(self.tmp, '国家默认平台')
        cn_rows = [r for r in country_rows if r['国家编码'] == 'CN']
        self.assertEqual(len(cn_rows), 1)
        self.assertEqual(cn_rows[0]['国家名'], '中国')
        self.assertEqual(cn_rows[0]['区域'], '中国区')
        self.assertEqual(cn_rows[0]['币种'], 'CNY')
        self.assertEqual(cn_rows[0]['默认平台'], '京东')

        # 2. Auto-registered in 时间匹配
        _, time_rows = load_table(self.tmp, '时间匹配')
        w49 = [r for r in time_rows if r['周'] == '2026W49']
        self.assertEqual(len(w49), 1)
        self.assertEqual(w49[0]['起始日(周一)'], '2026-11-30')
        self.assertEqual(w49[0]['结束日(周日)'], '2026-12-06')
        self.assertEqual(w49[0]['月'], '202612')
        self.assertEqual(w49[0]['季'], '2026Q4')

        # 3. Auto-registered in 产品树 (including brand-new brand NEWCHINA)
        _, tree_rows = load_table(self.tmp, '产品树')
        self.assertTrue(any(r['品牌'] == 'NEWCHINA' and r['型号'] == 'Alpha One' for r in tree_rows))
        self.assertTrue(any(r['品牌'] == 'HUAWEI' and r['型号'] == 'Mate 80 Pro' for r in tree_rows))

        # 4. Pack checks: distinct channel IDs for 京东 and 天猫
        pack = self.store.pack
        self.assertIsNotNone(pack)
        cn_channels = [c for c in pack['dims']['channel'] if c['country_code'] == 'CN']
        self.assertEqual(len(cn_channels), 2)
        ch_by_pf = {c['platform']: c['channel_id'] for c in cn_channels}
        self.assertIn('京东', ch_by_pf)
        self.assertIn('天猫', ch_by_pf)
        self.assertNotEqual(ch_by_pf['京东'], ch_by_pf['天猫'])
        self.assertFalse(ch_by_pf['京东'].endswith(':x'))
        self.assertFalse(ch_by_pf['天猫'].endswith(':x'))

        # 5. Pack checks: dim_region, dim_time, dim_fx
        cn_reg = next((r for r in pack['dims']['region'] if r['country_code'] == 'CN'), None)
        self.assertIsNotNone(cn_reg)
        self.assertEqual(cn_reg['region_name'], '中国区')
        self.assertEqual(cn_reg['country_name'], '中国')
        self.assertEqual(cn_reg['currency'], 'CNY')
        self.assertTrue(cn_reg['enabled'])
        self.assertEqual(set(cn_reg['core_platforms']), {'京东', '天猫'})

        t49 = next((t for t in pack['dims']['time'] if t['week_id'] == '202649'), None)
        self.assertIsNotNone(t49)
        self.assertEqual(t49['week_wed_date'], '2026-12-02')

        fx_cny = next((f for f in pack['dims']['fx'] if f['currency'] == 'CNY' and f['month_id'] == '202612'), None)
        self.assertIsNotNone(fx_cny)
        self.assertAlmostEqual(fx_cny['per_usd'], 7.2, places=4)

        # 6. Backward compatibility of ASCII channel slug
        self.assertEqual(pack_builder.safe_slug('Amazon'), 'amazon')


if __name__ == '__main__':
    unittest.main()
