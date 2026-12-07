"""中国区 + 京东 / 天猫端到端：新国家 / 新平台 / 新周自动登记、ASCII 之外的渠道 slug。
2026-12-04 审计 F-52：从 server/test_china_jd_e2e.py 移到这里（discover -s server/tests 能发现），
setUp 固定用合成夹具（fixture_tables），不再拷贝本机的真实 server/data——以前在有真实数据的机器上
是对 97,735 行真实表跑、在干净克隆上是对空表跑，同一份测试两种行为。
运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import sys

import unittest

SERVER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SERVER)

import pack_builder  # noqa: E402
from store import Store  # noqa: E402
from test_data_service import TempDataTest  # noqa: E402

# 2026W49：周一 2026-11-30、周三 2026-12-02、周日 2026-12-06（夹具里只有 W46–W48）
CN_ROWS = [
    (2, {'周': '2026W49', '采集日期': '2026-12-02', '国家编码': 'CN', '国家名': '中国', '区域': '中国区', '币种': 'CNY',
         '汇率(本币/美元)': '7.2', '产业': '手机', '品牌': 'HUAWEI', '型号': 'Mate 80 Pro', '配置1': '12+512GB',
         '平台': '京东', '平台成交价': '6999', '平台划线价': '7499', '新增型号': '是', '系列': 'Mate',
         '新增平台': '是', '新增国家': '是'}),
    (3, {'周': '2026W49', '采集日期': '2026-12-02', '国家编码': 'CN', '国家名': '中国', '区域': '中国区', '币种': 'CNY',
         '汇率(本币/美元)': '7.2', '产业': '手机', '品牌': 'HUAWEI', '型号': 'Mate 80 Pro', '配置1': '12+512GB',
         '平台': '天猫', '平台成交价': '7099', '平台划线价': '7499', '新增型号': '是', '系列': 'Mate',
         '新增平台': '是', '新增国家': '是'}),
    (4, {'周': '2026W49', '采集日期': '2026-12-02', '国家编码': 'CN', '国家名': '中国', '区域': '中国区', '币种': 'CNY',
         '汇率(本币/美元)': '7.2', '产业': '手机', '品牌': 'NEWCHINA', '型号': 'Alpha One', '配置1': '16+512GB',
         '平台': '京东', '平台成交价': '5999', '平台划线价': '6299', '新增型号': '是', '系列': 'Alpha',
         '新增平台': '是', '新增国家': '是'}),
]


class ChinaJdE2ETest(TempDataTest):
    def setUp(self):
        super().setUp()
        self.store = Store(self.dir)

    def test_import_china_two_chinese_platforms_new_week_and_new_brand(self):
        before = len(self.store.tables['价格主表'])
        out = self.store.apply('价格主表', CN_ROWS, reason='E2E中国区测试', operator='test')
        errors = [r for r in out['results'] if r['status'] == 'error']
        self.assertEqual(errors, [], f'Unexpected validation errors: {errors}')
        self.assertEqual(out['summary']['new'], 3)
        self.assertEqual(len(self.store.tables['价格主表']), before + 3)

        # 1. 国家自动登记到 国家默认平台（4 列仅保留国家编码 / 国家名 / 默认平台）
        cn_rows = [r for r in self.store.tables['国家默认平台'] if r['国家编码'] == 'CN']
        self.assertEqual(len(cn_rows), 1)
        self.assertEqual(cn_rows[0]['国家名'], '中国')
        self.assertEqual(set(cn_rows[0].keys()), set(['行ID', '国家编码', '国家名', '默认平台']))
        # 待 Eason 定（审计 F-53）：现在登记新国家时「默认平台」= 本批该国家第一条价格行的平台（行序决定结果）。
        # 这里只断言它是本批出现过的平台之一，不把「京东」写死；Eason 定了规则（留空 / 行数最多的平台 / 第一条）再收紧。
        self.assertIn(cn_rows[0]['默认平台'], {'京东', '天猫'})

        # 2. 新周自动登记到 时间匹配（按 ISO 周历：周一 / 周日 / 周三所在的月与季度）
        w49 = [r for r in self.store.tables['时间匹配'] if r['周'] == '2026W49']
        self.assertEqual(len(w49), 1)
        self.assertEqual((w49[0]['起始日(周一)'], w49[0]['结束日(周日)'], w49[0]['月'], w49[0]['季']),
                         ('2026-11-30', '2026-12-06', '202612', '2026Q4'))

        # 3. 新型号（含全新的品牌 NEWCHINA）自动登记到 产品树
        tree = self.store.tables['产品树']
        self.assertTrue(any(r['品牌'] == 'NEWCHINA' and r['型号'] == 'Alpha One' for r in tree))
        self.assertTrue(any(r['品牌'] == 'HUAWEI' and r['型号'] == 'Mate 80 Pro' for r in tree))

        # 4. 数据包：京东 / 天猫 两个不同的渠道 id（非 ASCII 平台名走带短哈希的 slug，不会落成同一个 :x）
        pack = self.store.pack
        self.assertIsNotNone(pack)
        cn_channels = [c for c in pack['dims']['channel'] if c['country_code'] == 'CN']
        self.assertEqual(len(cn_channels), 2)
        ch_by_pf = {c['platform']: c['channel_id'] for c in cn_channels}
        self.assertEqual(set(ch_by_pf), {'京东', '天猫'})
        self.assertNotEqual(ch_by_pf['京东'], ch_by_pf['天猫'])
        self.assertFalse(ch_by_pf['京东'].endswith(':x'))
        self.assertFalse(ch_by_pf['天猫'].endswith(':x'))

        # 5. 数据包：地区维 / 时间维 / 汇率维
        cn_reg = next((r for r in pack['dims']['region'] if r['country_code'] == 'CN'), None)
        self.assertIsNotNone(cn_reg)
        self.assertEqual((cn_reg['region_name'], cn_reg['country_name'], cn_reg['currency'], cn_reg['enabled']),
                         ('中国区', '中国', 'CNY', True))
        self.assertEqual(set(cn_reg['core_platforms']), {'京东', '天猫'})
        t49 = next((t for t in pack['dims']['time'] if t['week_id'] == '202649'), None)
        self.assertIsNotNone(t49)
        self.assertEqual(t49['week_wed_date'], '2026-12-02')
        fx_cny = next((f for f in pack['dims']['fx'] if f['currency'] == 'CNY' and f['month_id'] == '202612'), None)
        self.assertIsNotNone(fx_cny)
        self.assertAlmostEqual(fx_cny['per_usd'], 7.2, places=4)

        # 6. ASCII 渠道 slug 的向后兼容
        self.assertEqual(pack_builder.safe_slug('Amazon'), 'amazon')


if __name__ == '__main__':
    unittest.main()
