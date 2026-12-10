"""独立全量表清洗对比接口（raw-clean/compare 与 preview comparison*）测试。"""
import base64
import csv
import io
import os
import sys
import unittest
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
TOOLS_RAW_CLEANER = os.path.abspath(os.path.join(SERVER, '..', '..', 'tools', 'raw-cleaner'))
sys.path.insert(0, HERE)
sys.path.insert(0, SERVER)
sys.path.insert(0, TOOLS_RAW_CLEANER)

import analytics  # noqa: E402
import raw_cleaner  # noqa: E402
from store import Store  # noqa: E402
from test_data_service import TempDataTest  # noqa: E402
from test_raw_cleaner import RAW_BILINGUAL_COLS, _make_multisheet_xlsx, _raw_row  # noqa: E402


def _make_multi_outcome_xlsx():
    """构造同时包含 duplicate_dropped、clean(含变换)、review、error 四种结果的原始全量表。"""
    rows = [
        # 第 2 行：与第 3 行同业务键；duplicatePolicy='last' 下本行会被标记 duplicate_dropped
        _raw_row(
            week='2026W49',
            date='2026/12/01',
            country='沙特',
            ccy='SAR',
            fx='3.75',
            ind='Smartphone',
            brand='huawei',
            model='Pura 80',
            spec='12+512GB 钛金属 曜石黑 5G',
            platform='Amazon',
            price='3590',
            rrp='4000',
            disc='',
        ),
        # 第 3 行：retained clean 行，命中 规格拆分 / 型号统一 / 国家映射 / 折扣补算 / 美元折算
        _raw_row(
            week='2026W49',
            date='2026/12/01',
            country='沙特',
            ccy='SAR',
            fx='3.75',
            ind='Smartphone',
            brand='huawei',
            model='Pura 80',
            spec='12+512GB 钛金属 曜石黑 5G',
            platform='Amazon',
            price='3600',
            rrp='4000',
            disc='',
        ),
        # 第 4 行：未识别国家 -> outcome == 'review'
        _raw_row(
            week='2026W49',
            date='2026/12/01',
            country='未知国XY',
            ccy='SAR',
            fx='3.75',
            ind='Smartphone',
            brand='HUAWEI',
            model='Pura 80',
            spec='12+256GB',
            platform='Amazon',
            price='3100',
            rrp='3500',
        ),
        # 第 5 行：清洗结构合法但平台不在名录 -> validate_rows 检出 error，enrich 后 outcome == 'error'
        _raw_row(
            week='2026W49',
            date='2026/12/01',
            country='沙特',
            ccy='SAR',
            fx='3.75',
            ind='Smartphone',
            brand='HUAWEI',
            model='Mate 70',
            spec='12+512GB',
            platform='NoSuchPlat',
            price='4500',
            rrp='4600',
        ),
    ]
    return _make_multisheet_xlsx([('全量数据', RAW_BILINGUAL_COLS, rows)])


class RawCleanerCompareUnitTest(TempDataTest):
    def setUp(self):
        super().setUp()
        self.store = Store(self.dir)
        self.xlsx = _make_multi_outcome_xlsx()

    def test_clean_returns_comparison_rows_and_transform_stats(self):
        res = raw_cleaner.clean_raw_upload(self.xlsx, self.store.tables, {'duplicatePolicy': 'last'})
        self.assertEqual(res['cleanedCount'], 2)
        self.assertEqual(res['reviewCount'], 1)
        self.assertGreaterEqual(len(res.get('comparisonRows') or []), 3)
        by_line = {row['line']: row for row in res['comparisonRows']}
        self.assertEqual(by_line[2]['outcome'], 'duplicate_dropped')
        self.assertEqual(by_line[3]['outcome'], 'clean')
        self.assertIn('规格拆分', by_line[3]['transforms'])
        self.assertEqual(by_line[3]['before'].get('品牌'), 'huawei')
        self.assertEqual(by_line[3]['after'].get('品牌'), 'HUAWEI')
        self.assertEqual(by_line[4]['outcome'], 'review')
        self.assertTrue(by_line[4]['issues'])

    def test_tablet_ipad_air_m4_splits_cleanly_without_similar_false_positive(self):
        # 构造含 Apple iPad Air M4 11'/13', iPad Air M2 11', 及 MatePad 11.5 2025 的产品树
        sample_tree = self.store.tables['产品树'][0]
        tree_rows = [
            *self.store.tables['产品树'],
            {**sample_tree, '行ID': 'T0000801', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M4 11'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '8+128GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000802', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M4 11'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '8+256GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000803', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M4 11'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '12+128GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000804', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M4 11'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '12+256GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000805', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M4 13'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '12+128GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000806', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M4 13'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '12+256GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000807', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M2 11'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '8+128GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000808', '产业': '平板', '品牌': 'HUAWEI', '型号': 'MatePad 11.5 2025', '系列': 'MatePad', '传播名': '', '是否我司': '是', '配置1': '8+256GB', '配置2': ''},
        ]
        tables = {**self.store.tables, '产品树': tree_rows}
        tablet_specs = [
            ('APPLE', 'iPad Air M4', '11"/WiFi/8+256 GB', "iPad Air M4 11'", '8+256GB', 'WiFi'),
            ('APPLE', 'iPad Air M4', '11"/WiFi/8+128 GB', "iPad Air M4 11'", '8+128GB', 'WiFi'),
            ('APPLE', 'iPad Air M4', '13"/WiFi/12+256 GB', "iPad Air M4 13'", '12+256GB', 'WiFi'),
            ('APPLE', 'iPad Air M4', '11"/WiFi/12+256 GB', "iPad Air M4 11'", '12+256GB', 'WiFi'),
            ('APPLE', 'iPad Air M4', '13"/WiFi/12+128 GB', "iPad Air M4 13'", '12+128GB', 'WiFi'),
            ('APPLE', 'iPad Air M4', '11"/WiFi/12+128 GB', "iPad Air M4 11'", '12+128GB', 'WiFi'),
            ('APPLE', 'iPad Air M4', '11"/WiFi+Cellular/12+256 GB', "iPad Air M4 11'", '12+256GB', '蜂窝'),
            ('HUAWEI', 'MatePad 11.5 2025', '11.5"/WiFi/8+256GB', 'MatePad 11.5 2025', '8+256GB', 'WiFi'),
        ]
        raw_rows = [
            _raw_row(
                week='2026W49', date='2026/12/01', country='沙特', ccy='SAR', fx='3.75',
                ind='Tablet', brand=br, model=mo, spec=sp, platform='Amazon',
                store=f'Store-{idx}', price=str(3000 + idx * 100), rrp=str(3200 + idx * 100),
            )
            for idx, (br, mo, sp, _, _, _) in enumerate(tablet_specs, start=1)
        ]
        xlsx_bytes = _make_multisheet_xlsx([('全量数据', RAW_BILINGUAL_COLS, raw_rows)])
        cleaned = raw_cleaner.clean_raw_upload(xlsx_bytes, tables, {'duplicatePolicy': 'last'})
        ec = cleaned['entityCheck']
        self.assertEqual(ec['similarProducts'], [], ec)
        self.assertEqual(ec['newProducts'], [], ec)
        out_rows = [r for _, r in cleaned['cleanedWithLine']]
        self.assertEqual(len(out_rows), len(tablet_specs))
        for got, (_, _, _, exp_model, exp_c1, exp_net) in zip(out_rows, tablet_specs):
            self.assertEqual(got['型号'], exp_model)
            self.assertEqual(got['配置1'], exp_c1)
            self.assertEqual(got['网络制式'], exp_net)
            self.assertEqual(got['颜色'], '')


if __name__ == '__main__':
    unittest.main()
