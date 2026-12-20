import csv
import http.client
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, SERVER)

import server as srv  # noqa: E402
import store as store_mod  # noqa: E402
import tables as T  # noqa: E402
import taxonomy_governance as tg  # noqa: E402
from test_data_service import free_port  # noqa: E402


def _write_csv(data_dir, table_name, rows):
    cols = list(T.schema_of(table_name)['columns'])
    path = T.table_path(data_dir, table_name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        for r in rows:
            w.writerow({c: r.get(c, '') for c in cols})


def _tree_row(rid, ind, brand, model, series, c1='', c2='', c3='', c4='', promo='', prev=''):
    return {
        '行ID': rid,
        '产业': ind,
        '品牌': brand,
        '型号': model,
        '系列': series,
        '传播名': promo,
        '配置1': c1,
        '配置2': c2,
        '配置3': c3,
        '配置4': c4,
        '上一代产品': prev,
    }


def _price_row(
    rid,
    week,
    ind,
    brand,
    model,
    cc='SA',
    platform='Jarir',
    c1='12+256GB',
    c2='',
    price='1000',
    fx='3.75',
    version='1',
    trusted='',
    color='Black',
    store_name='Jarir',
    date='2026-12-02',
    url='https://example.com/p',
):
    usd = str(round(float(price) / float(fx), 2)) if price and fx else ''
    return {
        '行ID': rid,
        '周': week,
        '版本': version,
        '版本说明': '',
        '采信': trusted,
        '采集日期': date,
        '国家编码': cc,
        '国家名': '沙特' if cc == 'SA' else cc,
        '区域': '中东非',
        '币种': 'SAR',
        '汇率(本币/美元)': fx,
        '产业': ind,
        '品牌': brand,
        '型号': model,
        '配置1': c1,
        '配置2': c2,
        '配置3': '',
        '配置4': '',
        '网络制式': '',
        '材质': '',
        '颜色': color,
        '平台': platform,
        '店铺': store_name,
        '平台成交价': price,
        '平台划线价': price,
        '折扣率': '0%',
        '平台成交价(美元)': usd,
        '平台划线价(美元)': usd,
        '是否套装': '否',
        '分期': '',
        '促销权益': '',
        '链接': url,
        '截图': '',
    }


def _dash_row(rid, week, ind, brand, model, cc='SA', platform='Jarir', c1='12+256GB', c2='', price='1000', fx='3.75'):
    pr = _price_row(rid, week, ind, brand, model, cc=cc, platform=platform, c1=c1, c2=c2, price=price, fx=fx)
    return {c: pr.get(c, '') for c in T.DASHBOARD_PRICE_COLUMNS}


def _seed_full_fixture(data_dir, include_direct_dash=True):
    """构造覆盖全部 7 张级联表的测试数据（含跨品牌系列、重复系列、泄露系列、型号分裂与各种自然键冲突）。"""
    _write_csv(data_dir, '国家默认平台', [
        {'行ID': 'C0000001', '国家编码': 'SA', '国家名': '沙特', '默认平台': 'Jarir'},
        {'行ID': 'C0000002', '国家编码': 'AE', '国家名': '阿联酋', '默认平台': 'Noon'},
    ])
    _write_csv(data_dir, '时间匹配', [
        {'行ID': 'W0000001', '周': '2026W48', '起始日(周一)': '2026-11-23', '结束日(周日)': '2026-11-29', '月': '2026-11', '季': '2026Q4'},
        {'行ID': 'W0000002', '周': '2026W49', '起始日(周一)': '2026-11-30', '结束日(周日)': '2026-12-06', '月': '2026-12', '季': '2026Q4'},
    ])
    _write_csv(data_dir, '大促表', [])
    _write_csv(data_dir, '档位阶梯', [
        {'行ID': 'G0000001', '产业': '手机', '档位': '旗舰', '分界点(美元)': '800'},
    ])
    _write_csv(data_dir, '对比品牌配置', [
        {'行ID': 'D0000001', '国家编码': '', '产业': '手机', '排序': '1', '品牌': 'HONOR', '备注': ''},
    ])
    _write_csv(data_dir, '补采任务', [])

    tree_rows = [
        # Cross-brand series: OPPO / Realme -> REALME
        _tree_row('T0000001', '手机', 'OPPO', 'Realme 16 Pro+', 'Realme', c1='12+256GB'),
        _tree_row('T0000002', '手机', 'REALME', 'C55', 'C55', c1='8+128GB'),
        # Duplicate series: OPPO A vs A 系列
        _tree_row('T0000003', '手机', 'OPPO', 'A3', 'OPPO A', c1='8+128GB'),
        _tree_row('T0000004', '手机', 'OPPO', 'A6', 'A 系列', c1='8+128GB'),
        # Partial leak + model split: Magic V5 & Magic V5 Fold sitting in Magic系列 while Magic V系列 exists
        _tree_row('T0000005', '手机', 'HONOR', 'Magic V5', 'Magic系列', c1='16+512GB', promo='荣耀 Magic V5'),
        _tree_row('T0000006', '手机', 'HONOR', 'Magic V5 Fold', 'Magic系列', c1='16+512GB', promo=''),
        _tree_row('T0000007', '手机', 'HONOR', 'Magic V5 Fold', 'Magic系列', c1='16+1TB', promo=''),
        _tree_row('T0000008', '手机', 'HONOR', 'Magic V6', 'Magic V系列', c1='16+512GB', prev='Magic V5 Fold | 16+512GB'),
        _tree_row('T0000009', '手机', 'HONOR', 'Magic V7', 'Magic V系列', c1='16+512GB', prev='Magic V5 Fold'),
        _tree_row('T0000010', '手机', 'HONOR', 'Magic8 Pro', 'Magic系列', c1='12+512GB'),
        _tree_row('T0000011', '手机', 'HONOR', 'Magic 7 Lite', 'Magic 7 Lite', c1='8+256GB'),
        # Apple Watch Series 10/11/12 & iPhone 14/15
        _tree_row('T0000012', '穿戴', 'APPLE', 'Watch SERIES 10', 'Watch Series 10'),
        _tree_row('T0000013', '穿戴', 'APPLE', 'Watch SERIES 11', 'Watch Series 11'),
        _tree_row('T0000014', '手机', 'APPLE', 'iPhone 14', 'iPhone 14', c1='128GB'),
        _tree_row('T0000015', '手机', 'APPLE', 'iPhone 15', 'iPhone 15', c1='128GB'),
        # HUAWEI competitor model for 对标表
        _tree_row('T0000016', '手机', 'HUAWEI', 'Mate X6', 'Mate', c1='16+512GB'),
    ]
    _write_csv(data_dir, '产品树', tree_rows)

    price_rows = [
        # OPPO / Realme 16 Pro+ price
        _price_row('P0000001', '2026W48', '手机', 'OPPO', 'Realme 16 Pro+', c1='12+256GB', price='1500'),
        # HONOR Magic V5 vs Magic V5 Fold:
        # W48: same key + DIFFERENT price + BOTH trusted='是' -> must bump version='2' AND resolve dual trusted to 1!
        _price_row('P0000002', '2026W48', '手机', 'HONOR', 'Magic V5', c1='16+512GB', price='5600', trusted='是'),
        _price_row('P0000003', '2026W48', '手机', 'HONOR', 'Magic V5 Fold', c1='16+512GB', price='5900', trusted='是'),
        # W49: exact identical observation -> must fold duplicate!
        _price_row('P0000004', '2026W49', '手机', 'HONOR', 'Magic V5', c1='16+512GB', price='5500'),
        _price_row('P0000005', '2026W49', '手机', 'HONOR', 'Magic V5 Fold', c1='16+512GB', price='5500'),
        # Unique week for Magic V5 Fold in AE
        _price_row('P0000006', '2026W49', '手机', 'HONOR', 'Magic V5 Fold', cc='AE', platform='Noon', c1='16+512GB', price='5700'),
        _price_row('P0000007', '2026W48', '手机', 'HUAWEI', 'Mate X6', c1='16+512GB', price='6000'),
    ]
    _write_csv(data_dir, '价格主表', price_rows)

    if include_direct_dash:
        dash_rows = [
            _dash_row('P0000001', '2026W48', '手机', 'OPPO', 'Realme 16 Pro+', c1='12+256GB', price='1500'),
            _dash_row('P0000002', '2026W48', '手机', 'HONOR', 'Magic V5', c1='16+512GB', price='5600'),
            _dash_row('P0000003', '2026W48', '手机', 'HONOR', 'Magic V5 Fold', c1='16+512GB', price='5900'),
            _dash_row('P0000004', '2026W49', '手机', 'HONOR', 'Magic V5', c1='16+512GB', price='5500'),
            _dash_row('P0000006', '2026W49', '手机', 'HONOR', 'Magic V5 Fold', cc='AE', platform='Noon', c1='16+512GB', price='5700'),
            _dash_row('P0000007', '2026W48', '手机', 'HUAWEI', 'Mate X6', c1='16+512GB', price='6000'),
        ]
        _write_csv(data_dir, T.DASHBOARD_PRICE_TABLE, dash_rows)

    bench_rows = [
        # Duplicate pair once Magic V5 Fold -> Magic V5 (both Mate X6 vs Magic V5 / Magic V5 Fold)
        {
            '行ID': 'B0000001', '国家': 'SA', '主品牌': 'HUAWEI', '主型号': 'Mate X6',
            '主配置1': '16+512GB', '主配置2': '', '主配置3': '', '主配置4': '', '对标次序': '1',
            '竞品品牌': 'HONOR', '竞品型号': 'Magic V5', '竞品配置1': '16+512GB', '竞品配置2': '', '竞品配置3': '', '竞品配置4': '',
        },
        {
            '行ID': 'B0000002', '国家': 'SA', '主品牌': 'HUAWEI', '主型号': 'Mate X6',
            '主配置1': '16+512GB', '主配置2': '', '主配置3': '', '主配置4': '', '对标次序': '2',
            '竞品品牌': 'HONOR', '竞品型号': 'Magic V5 Fold', '竞品配置1': '16+512GB', '竞品配置2': '', '竞品配置3': '', '竞品配置4': '',
        },
        # Self-benchmark once Magic V5 Fold -> Magic V5 (must be removed!)
        {
            '行ID': 'B0000003', '国家': 'SA', '主品牌': 'HONOR', '主型号': 'Magic V5',
            '主配置1': '16+512GB', '主配置2': '', '主配置3': '', '主配置4': '', '对标次序': '1',
            '竞品品牌': 'HONOR', '竞品型号': 'Magic V5 Fold', '竞品配置1': '16+512GB', '竞品配置2': '', '竞品配置3': '', '竞品配置4': '',
        },
        # Main-side rename for Magic V5 Fold + Cross-brand OPPO / Realme 16 Pro+
        {
            '行ID': 'B0000004', '国家': 'AE', '主品牌': 'HONOR', '主型号': 'Magic V5 Fold',
            '主配置1': '16+512GB', '主配置2': '', '主配置3': '', '主配置4': '', '对标次序': '1',
            '竞品品牌': 'OPPO', '竞品型号': 'Realme 16 Pro+', '竞品配置1': '12+256GB', '竞品配置2': '', '竞品配置3': '', '竞品配置4': '',
        },
    ]
    _write_csv(data_dir, '对标表', bench_rows)

    pres_rows = [
        {'行ID': 'V0000001', '国家编码': 'SA', '产业': '手机', '组序': '1', '主品牌': 'HONOR', '主型号': 'Magic V5', '主配置1': '16+512GB', '主配置2': '', '主配置3': '', '主配置4': '', '备注': ''},
        {'行ID': 'V0000002', '国家编码': 'SA', '产业': '手机', '组序': '2', '主品牌': 'HONOR', '主型号': 'Magic V5 Fold', '主配置1': '16+512GB', '主配置2': '', '主配置3': '', '主配置4': '', '备注': ''},
        {'行ID': 'V0000003', '国家编码': 'SA', '产业': '手机', '组序': '3', '主品牌': 'OPPO', '主型号': 'Realme 16 Pro+', '主配置1': '12+256GB', '主配置2': '', '主配置3': '', '主配置4': '', '备注': ''},
    ]
    _write_csv(data_dir, '国家产业默认呈现', pres_rows)

    link_rows = [
        # Colliding links: Magic V5 is 自动, Magic V5 Fold is 人工 -> dedup should keep 人工!
        {'行ID': 'L0000001', '国家': 'SA', '产业': '手机', '平台': 'Jarir', '品牌': 'HONOR', '型号': 'Magic V5', '配置1': '16+512GB', '配置2': '', '配置3': '', '配置4': '', '网络制式': '', '材质': '', '链接': 'https://example.com/auto', '链接来源': '自动', '备注': ''},
        {'行ID': 'L0000002', '国家': 'SA', '产业': '手机', '平台': 'Jarir', '品牌': 'HONOR', '型号': 'Magic V5 Fold', '配置1': '16+512GB', '配置2': '', '配置3': '', '配置4': '', '网络制式': '', '材质': '', '链接': 'https://example.com/manual', '链接来源': '人工', '备注': ''},
        {'行ID': 'L0000003', '国家': 'SA', '产业': '手机', '平台': 'Jarir', '品牌': 'OPPO', '型号': 'Realme 16 Pro+', '配置1': '12+256GB', '配置2': '', '配置3': '', '配置4': '', '网络制式': '', '材质': '', '链接': 'https://example.com/realme', '链接来源': '自动', '备注': ''},
    ]
    _write_csv(data_dir, '链接运营表', link_rows)

    sales_rows = [
        # Colliding sales: 100 + 25 = 125
        {'行ID': 'S0000001', '周': '2026W48', '国家': 'SA', '产业': '手机', '品牌': 'HONOR', '型号': 'Magic V5', '配置1': '16+512GB', '配置2': '', '配置3': '', '配置4': '', '销量': '100', '来源': 'GFK'},
        {'行ID': 'S0000002', '周': '2026W48', '国家': 'SA', '产业': '手机', '品牌': 'HONOR', '型号': 'Magic V5 Fold', '配置1': '16+512GB', '配置2': '', '配置3': '', '配置4': '', '销量': '25', '来源': 'GFK'},
        {'行ID': 'S0000003', '周': '2026W48', '国家': 'SA', '产业': '手机', '品牌': 'OPPO', '型号': 'Realme 16 Pro+', '配置1': '12+256GB', '配置2': '', '配置3': '', '配置4': '', '销量': '50', '来源': 'GFK'},
    ]
    _write_csv(data_dir, '销量表', sales_rows)

    task_rows = [
        {'行ID': 'R0000001', '创建时间': '2026-12-14', '国家编码': 'SA', '国家名': '沙特', '产业': '手机', '品牌': 'HONOR', '型号': 'Magic V5', '配置1': '16+512GB', '配置2': '', '配置3': '', '配置4': '', '网络制式': '', '材质': '', '平台': 'Jarir', '周': '2026W49', '原因': '缺价', '状态': '待补采', '关联行ID': '', '备注': ''},
        {'行ID': 'R0000002', '创建时间': '2026-12-14', '国家编码': 'SA', '国家名': '沙特', '产业': '手机', '品牌': 'HONOR', '型号': 'Magic V5 Fold', '配置1': '16+512GB', '配置2': '', '配置3': '', '配置4': '', '网络制式': '', '材质': '', '平台': 'Jarir', '周': '2026W49', '原因': '缺价', '状态': '待补采', '关联行ID': '', '备注': ''},
        {'行ID': 'R0000003', '创建时间': '2026-12-14', '国家编码': 'AE', '国家名': '阿联酋', '产业': '手机', '品牌': 'HONOR', '型号': 'Magic V5 Fold', '配置1': '16+512GB', '配置2': '', '配置3': '', '配置4': '', '网络制式': '', '材质': '', '平台': 'Noon', '周': '2026W49', '原因': '缺价', '状态': '待补采', '关联行ID': '', '备注': ''},
        {'行ID': 'R0000004', '创建时间': '2026-12-14', '国家编码': 'SA', '国家名': '沙特', '产业': '手机', '品牌': 'OPPO', '型号': 'Realme 16 Pro+', '配置1': '12+256GB', '配置2': '', '配置3': '', '配置4': '', '网络制式': '', '材质': '', '平台': 'Jarir', '周': '2026W49', '原因': '缺价', '状态': '待补采', '关联行ID': '', '备注': ''},
    ]
    _write_csv(data_dir, '补采任务', task_rows)


class TestTaxonomyScanLogic(unittest.TestCase):
    def test_l1_series_detection_rules_and_exclusions(self):
        tree = [
            # cross_brand_series
            _tree_row('T1', '手机', 'OPPO', 'Realme 16 Pro+', 'Realme'),
            _tree_row('T2', '手机', 'REALME', 'C55', 'C55'),
            # duplicate_series: brand prefix / suffix / pad prefix / 数字系列 / all-models-in-subseries
            _tree_row('T3', '手机', 'OPPO', 'A3', 'OPPO A'),
            _tree_row('T4', '手机', 'OPPO', 'A6', 'A 系列'),
            _tree_row('T5', '手机', 'VIVO', 'V40', 'vivo V'),
            _tree_row('T6', '手机', 'VIVO', 'V60', 'V 系列'),
            _tree_row('T7', '平板', 'HONOR', "Pad X9b Max 13'", 'HONOR Pad X'),
            _tree_row('T8', '平板', 'HONOR', "Pad X8A 11'", 'X 系列'),
            _tree_row('T9', 'IoT', 'TP-LINK', 'Archer A64', 'TP-Link Archer'),
            _tree_row('T10', 'IoT', 'TP-LINK', 'Archer AX12', 'Archer 系列'),
            _tree_row('T11', '平板', 'APPLE', "iPad 11th Gen 10.9'", 'iPad'),
            _tree_row('T12', '平板', 'APPLE', "iPad A16 11'", 'iPad 数字系列'),
            _tree_row('T13', '穿戴', 'XIAOMI', 'Redmi Watch 5 Active', 'Redmi'),
            _tree_row('T14', '穿戴', 'XIAOMI', 'Redmi Watch 6', 'Redmi Watch'),
            _tree_row('T15', '平板', 'LENOVO', "Tab 10.1'", 'Tab'),
            _tree_row('T16', '平板', 'LENOVO', "Tab K11 11'", 'Tab 系列'),
            # model_leaked_series: match sibling family + partial leak + gen stem + skip iPhone
            _tree_row('T17', '平板', 'HUAWEI', 'MatePad 11.5 2025', 'MatePad 11.5 2025'),
            _tree_row('T18', '平板', 'HUAWEI', 'MatePad 11.5 S 2026', 'MatePad 数字系列'),
            _tree_row('T19', '手机', 'HONOR', 'Magic 7 Lite', 'Magic 7 Lite'),
            _tree_row('T20', '手机', 'HONOR', 'Magic 8 Lite', 'Magic 8 Lite'),
            _tree_row('T21', '手机', 'HONOR', 'Magic8 Pro', 'Magic系列'),
            _tree_row('T22', '手机', 'HONOR', 'Magic V5', 'Magic系列'),
            _tree_row('T23', '手机', 'HONOR', 'Magic V5 Fold', 'Magic系列'),
            _tree_row('T24', '手机', 'HONOR', 'Magic V6', 'Magic V系列'),
            _tree_row('T25', '手机', 'XIAOMI', 'Redmi Note 12 Pro', 'Redmi Note 12 Pro'),
            _tree_row('T26', '手机', 'XIAOMI', 'Redmi Note14', 'REDMI Note系列'),
            _tree_row('T27', 'IoT', 'JBL', 'Flip6', 'Flip6'),
            _tree_row('T28', 'IoT', 'JBL', 'Flip7', 'Flip 系列'),
            _tree_row('T29', 'IoT', 'HUAWEI', 'AX3S', 'AX3S'),
            _tree_row('T30', 'IoT', 'HUAWEI', 'AX2', 'WiFi AX 系列'),
            _tree_row('T31', 'IoT', 'HUAWEI', 'AX3', 'WiFi AX 系列'),
            _tree_row('T32', 'IoT', 'HUAWEI', 'H153', 'H153'),
            _tree_row('T33', 'IoT', 'HUAWEI', 'H155', '5G CPE (H 系列)'),
            _tree_row('T34', '穿戴', 'APPLE', 'Watch SERIES 10', 'Watch Series 10'),
            _tree_row('T35', '穿戴', 'APPLE', 'Watch SERIES 11', 'Watch Series 11'),
            _tree_row('T36', '穿戴', 'APPLE', 'Watch SERIES 12', 'Watch Series 12'),
            # Apple iPhone generation series must be skipped
            _tree_row('T37', '手机', 'APPLE', 'iPhone 14', 'iPhone 14'),
            _tree_row('T38', '手机', 'APPLE', 'iPhone 15', 'iPhone 15'),
            _tree_row('T39', '手机', 'APPLE', 'iPhone 16', 'iPhone 16'),
        ]
        res = tg.scan_taxonomy_splits({'产品树': tree, T.DASHBOARD_PRICE_TABLE: []})
        ss = res['seriesSuggestions']

        def find_s(kind, brand, target_series):
            return next((x for x in ss if x['kind'] == kind and x['brand'] == brand and x['targetSeries'] == target_series), None)

        cb = find_s('cross_brand_series', 'OPPO', '数字系列')
        self.assertIsNotNone(cb)
        self.assertEqual(cb['targetBrand'], 'REALME')
        self.assertEqual(cb['sourceSeries'], ['Realme'])

        self.assertIsNotNone(find_s('duplicate_series', 'OPPO', 'A 系列'))
        self.assertIsNotNone(find_s('duplicate_series', 'VIVO', 'V 系列'))
        self.assertIsNotNone(find_s('duplicate_series', 'HONOR', 'X 系列'))
        self.assertIsNotNone(find_s('duplicate_series', 'TP-LINK', 'Archer 系列'))
        self.assertIsNotNone(find_s('duplicate_series', 'APPLE', 'iPad 数字系列'))
        self.assertIsNotNone(find_s('duplicate_series', 'XIAOMI', 'Redmi Watch'))
        self.assertIsNotNone(find_s('duplicate_series', 'LENOVO', 'Tab 系列'))

        self.assertIsNotNone(find_s('model_leaked_series', 'HUAWEI', 'MatePad 数字系列'))
        self.assertIsNotNone(find_s('model_leaked_series', 'XIAOMI', 'REDMI Note系列'))
        self.assertIsNotNone(find_s('model_leaked_series', 'JBL', 'Flip 系列'))
        self.assertIsNotNone(find_s('model_leaked_series', 'HUAWEI', 'WiFi AX 系列'))
        self.assertIsNotNone(find_s('model_leaked_series', 'HUAWEI', '5G CPE (H 系列)'))

        magic_lite = find_s('model_leaked_series', 'HONOR', 'Magic系列')
        self.assertIsNotNone(magic_lite)
        self.assertEqual(magic_lite['sourceSeries'], ['Magic 7 Lite', 'Magic 8 Lite'])

        magic_v_leak = find_s('model_leaked_series', 'HONOR', 'Magic V系列')
        self.assertIsNotNone(magic_v_leak)
        self.assertEqual(magic_v_leak['sourceSeries'], ['Magic系列'])
        self.assertEqual(magic_v_leak['models'], ['Magic V5', 'Magic V5 Fold'])

        watch_gen = find_s('model_leaked_series', 'APPLE', 'Watch Series 系列')
        self.assertIsNotNone(watch_gen)
        self.assertEqual(watch_gen['sourceSeries'], ['Watch Series 10', 'Watch Series 11', 'Watch Series 12'])

        # iPhone 14/15/16 must NOT be flagged
        self.assertFalse(any(x['brand'] == 'APPLE' and x['industry'] == '手机' for x in ss))

        # Filters work cleanly (cross_brand still detected when filtered by brand=OPPO!)
        res_oppo = tg.scan_taxonomy_splits({'产品树': tree, T.DASHBOARD_PRICE_TABLE: []}, industry='手机', brand='OPPO')
        self.assertTrue(any(x['kind'] == 'cross_brand_series' and x['targetBrand'] == 'REALME' for x in res_oppo['seriesSuggestions']))
        self.assertTrue(all(c['brand'] == 'OPPO' and c['industry'] == '手机' for c in res_oppo['seriesCatalog']))

    def test_l2_model_detection_exact_suffix_similar_and_negatives(self):
        tree = [
            # exact_alias (high)
            _tree_row('T1', '手机', 'HONOR', 'Magic 7 Pro', 'Magic系列'),
            _tree_row('T2', '手机', 'HONOR', 'Magic7 Pro', 'Magic系列'),
            # Plus must NOT collide with non-plus!
            _tree_row('T3', '手机', 'SAMSUNG', 'Galaxy S25', 'Galaxy S'),
            _tree_row('T4', '手机', 'SAMSUNG', 'Galaxy S25+', 'Galaxy S'),
            # suffix_variant: Fold (high), Mesh (high), <=2 & diff<=15 (high), diff>15 (review), >2 rows NFC (review)
            _tree_row('T5', '手机', 'HONOR', 'Magic V5', 'Magic V系列'),
            _tree_row('T6', '手机', 'HONOR', 'Magic V5 Fold', 'Magic V系列'),
            _tree_row('T7', 'IoT', 'HUAWEI', 'Mesh X3 Pro', 'WiFi Mesh / X 系列'),
            _tree_row('T8', 'IoT', 'HUAWEI', 'X3 PRO', 'WiFi Mesh / X 系列'),
            _tree_row('T9', '手机', 'SAMSUNG', 'Galaxy A17', 'Galaxy A'),
            _tree_row('T10', '手机', 'SAMSUNG', 'Galaxy A17 4G', 'Galaxy A'),
            _tree_row('T11', '手机', 'SAMSUNG', 'Galaxy A07', 'Galaxy A'),
            _tree_row('T12', '手机', 'SAMSUNG', 'Galaxy A07 5G', 'Galaxy A'),
            _tree_row('T13', '穿戴', 'XIAOMI', 'Redmi Watch 6', 'Redmi Watch'),
            _tree_row('T14', '穿戴', 'XIAOMI', 'Redmi Watch 6 NFC', 'Redmi Watch'),
            # similar_name (review)
            _tree_row('T15', 'PC', 'LENOVO', 'IdeaPad Pro 5 (16")', 'IdeaPad'),
            _tree_row('T16', 'PC', 'LENOVO', 'Ideapad 5 Pro (16")', 'IdeaPad'),
            _tree_row('T17', 'PC', 'HP', 'Pavilion 15', 'Pavilion'),
            _tree_row('T18', 'PC', 'HP', 'Pavilion 15.6', 'Pavilion'),
            _tree_row('T19', '穿戴', 'APPLE', 'Watch SE', 'Watch SE 系列'),
            _tree_row('T20', '穿戴', 'APPLE', 'Watch SE 3', 'Watch SE 系列'),
            # Negatives: pure gen change & tier word diff
            _tree_row('T21', '手机', 'APPLE', 'iPhone 14', 'iPhone 14'),
            _tree_row('T22', '手机', 'APPLE', 'iPhone 15', 'iPhone 15'),
            _tree_row('T23', '手机', 'HUAWEI', 'Mate 80', 'Mate'),
            _tree_row('T24', '手机', 'HUAWEI', 'Mate 80 Pro', 'Mate'),
        ]
        dash = [
            # Magic7 Pro has more rows than Magic 7 Pro
            _dash_row('D1', '2026W48', '手机', 'HONOR', 'Magic7 Pro', price='3750', fx='3.75'),
            _dash_row('D2', '2026W49', '手机', 'HONOR', 'Magic7 Pro', price='3750', fx='3.75'),
            _dash_row('D3', '2026W48', '手机', 'HONOR', 'Magic 7 Pro', price='3750', fx='3.75'),
            # Magic V5 (3 rows) vs Magic V5 Fold (1 row)
            _dash_row('D4', '2026W47', '手机', 'HONOR', 'Magic V5', price='5625', fx='3.75'),
            _dash_row('D5', '2026W48', '手机', 'HONOR', 'Magic V5', price='5625', fx='3.75'),
            _dash_row('D6', '2026W49', '手机', 'HONOR', 'Magic V5', cc='AE', price='5625', fx='3.75'),
            _dash_row('D7', '2026W48', '手机', 'HONOR', 'Magic V5 Fold', price='6000', fx='3.75'),
            # X3 PRO (2) vs Mesh X3 Pro (1)
            _dash_row('D8', '2026W48', 'IoT', 'HUAWEI', 'X3 PRO', price='600', fx='3.75'),
            _dash_row('D9', '2026W49', 'IoT', 'HUAWEI', 'X3 PRO', price='600', fx='3.75'),
            _dash_row('D10', '2026W48', 'IoT', 'HUAWEI', 'Mesh X3 Pro', price='525', fx='3.75'),
            # Galaxy A17 (3, $200) vs Galaxy A17 4G (1, $210 -> 5% <= 15% => high)
            _dash_row('D11', '2026W47', '手机', 'SAMSUNG', 'Galaxy A17', price='750', fx='3.75'),
            _dash_row('D12', '2026W48', '手机', 'SAMSUNG', 'Galaxy A17', price='750', fx='3.75'),
            _dash_row('D13', '2026W49', '手机', 'SAMSUNG', 'Galaxy A17', price='750', fx='3.75'),
            _dash_row('D14', '2026W48', '手机', 'SAMSUNG', 'Galaxy A17 4G', price='787.5', fx='3.75'),
            # Galaxy A07 (3, $150) vs Galaxy A07 5G (1, $225 -> 50% > 15% => review)
            _dash_row('D15', '2026W47', '手机', 'SAMSUNG', 'Galaxy A07', price='562.5', fx='3.75'),
            _dash_row('D16', '2026W48', '手机', 'SAMSUNG', 'Galaxy A07', price='562.5', fx='3.75'),
            _dash_row('D17', '2026W49', '手机', 'SAMSUNG', 'Galaxy A07', price='562.5', fx='3.75'),
            _dash_row('D18', '2026W48', '手机', 'SAMSUNG', 'Galaxy A07 5G', price='843.75', fx='3.75'),
            # Redmi Watch 6 (4) vs Redmi Watch 6 NFC (3 -> >2 rows => review)
            _dash_row('D19', '2026W46', '穿戴', 'XIAOMI', 'Redmi Watch 6', price='375', fx='3.75'),
            _dash_row('D20', '2026W47', '穿戴', 'XIAOMI', 'Redmi Watch 6', price='375', fx='3.75'),
            _dash_row('D21', '2026W48', '穿戴', 'XIAOMI', 'Redmi Watch 6', price='375', fx='3.75'),
            _dash_row('D22', '2026W49', '穿戴', 'XIAOMI', 'Redmi Watch 6', price='375', fx='3.75'),
            _dash_row('D23', '2026W47', '穿戴', 'XIAOMI', 'Redmi Watch 6 NFC', price='412.5', fx='3.75'),
            _dash_row('D24', '2026W48', '穿戴', 'XIAOMI', 'Redmi Watch 6 NFC', price='412.5', fx='3.75'),
            _dash_row('D25', '2026W49', '穿戴', 'XIAOMI', 'Redmi Watch 6 NFC', price='412.5', fx='3.75'),
            # IdeaPad Pro 5 (2) vs Ideapad 5 Pro (1)
            _dash_row('D26', '2026W48', 'PC', 'LENOVO', 'IdeaPad Pro 5 (16")', c1='Core Ultra 7', price='3750', fx='3.75'),
            _dash_row('D27', '2026W49', 'PC', 'LENOVO', 'IdeaPad Pro 5 (16")', c1='Core Ultra 7', price='3750', fx='3.75'),
            _dash_row('D28', '2026W48', 'PC', 'LENOVO', 'Ideapad 5 Pro (16")', c1='Core Ultra 7', price='3750', fx='3.75'),
            # Watch SE 3 (2) vs Watch SE (1)
            _dash_row('D29', '2026W48', '穿戴', 'APPLE', 'Watch SE 3', price='1125', fx='3.75'),
            _dash_row('D30', '2026W49', '穿戴', 'APPLE', 'Watch SE 3', price='1125', fx='3.75'),
            _dash_row('D31', '2026W48', '穿戴', 'APPLE', 'Watch SE', price='937.5', fx='3.75'),
        ]
        res = tg.scan_taxonomy_splits({'产品树': tree, T.DASHBOARD_PRICE_TABLE: dash})
        by_pair = {(x['sourceModel'], x['targetModel']): x for x in res['modelSuggestions']}

        # exact_alias
        ex = by_pair.get(('Magic 7 Pro', 'Magic7 Pro'))
        self.assertIsNotNone(ex)
        self.assertEqual(ex['kind'], 'exact_alias')
        self.assertEqual(ex['confidence'], 'high')
        self.assertEqual(ex['priceDiffPct'], 0.0)

        # suffix_variant high vs review
        mv = by_pair.get(('Magic V5 Fold', 'Magic V5'))
        self.assertIsNotNone(mv)
        self.assertEqual((mv['kind'], mv['confidence']), ('suffix_variant', 'high'))
        self.assertAlmostEqual(mv['priceDiffPct'], 6.7, places=1)
        self.assertEqual(mv['members'][1]['countryCount'], 2)
        self.assertEqual(mv['members'][1]['countries'], ['AE', 'SA'])
        self.assertEqual(mv['members'][1]['weekMin'], '2026W47')
        self.assertEqual(mv['members'][1]['weekMax'], '2026W49')
        self.assertEqual(mv['members'][1]['medianUsd'], 1500.0)

        self.assertEqual(by_pair[('Mesh X3 Pro', 'X3 PRO')]['confidence'], 'high')
        self.assertEqual(by_pair[('Galaxy A17 4G', 'Galaxy A17')]['confidence'], 'high')
        self.assertEqual(by_pair[('Galaxy A07 5G', 'Galaxy A07')]['confidence'], 'review')
        self.assertEqual(by_pair[('Redmi Watch 6 NFC', 'Redmi Watch 6')]['confidence'], 'review')

        # similar_name
        self.assertEqual(by_pair[('Ideapad 5 Pro (16")', 'IdeaPad Pro 5 (16")')]['kind'], 'similar_name')
        self.assertEqual(by_pair[('Watch SE', 'Watch SE 3')]['kind'], 'similar_name')
        self.assertTrue(any({x['sourceModel'], x['targetModel']} == {'Pavilion 15', 'Pavilion 15.6'} for x in res['modelSuggestions']))

        # Negatives NOT flagged
        all_pairs = [{x['sourceModel'], x['targetModel']} for x in res['modelSuggestions']]
        self.assertNotIn({'Galaxy S25', 'Galaxy S25+'}, all_pairs)
        self.assertNotIn({'iPhone 14', 'iPhone 15'}, all_pairs)
        self.assertNotIn({'Mate 80', 'Mate 80 Pro'}, all_pairs)
        self.assertEqual(res['summary']['highConfidenceModelCount'], 4)


class TestTaxonomyGovernanceApply(unittest.TestCase):
    def test_merge_series_same_brand_only_models_and_dashboard_sync(self):
        with tempfile.TemporaryDirectory(prefix='pl-tax-series-') as tmp:
            _seed_full_fixture(tmp, include_direct_dash=True)
            st = store_mod.Store(tmp)

            out = st.taxonomy_governance_apply({
                'action': 'merge_series',
                'industry': '手机',
                'brand': 'HONOR',
                'sourceSeries': ['Magic系列'],
                'targetSeries': 'Magic V系列',
                'onlyModels': ['Magic V5', 'Magic V5 Fold'],
            }, operator='tester')

            self.assertTrue(out['ok'])
            self.assertIsNotNone(out['backupId'])
            self.assertEqual(out['updatedTables']['产品树'], 3)
            self.assertIn('价格主表', out['updatedTables'])
            self.assertIn('看板价格表', out['updatedTables'])
            self.assertGreaterEqual(out['totalChangedRows'], 3)
            self.assertTrue(out['published'])

            series_by_model = {
                r['型号']: r['系列']
                for r in st.tables['产品树']
                if r['产业'] == '手机' and r['品牌'] == 'HONOR'
            }
            self.assertEqual(series_by_model['Magic V5'], 'Magic V系列')
            self.assertEqual(series_by_model['Magic V5 Fold'], 'Magic V系列')
            self.assertEqual(series_by_model['Magic8 Pro'], 'Magic系列')

            # Verify published dashboard table in data/dashboard/tables/产品树.csv is synced
            pub_tree_path = os.path.join(tmp, 'dashboard', 'tables', '产品树.csv')
            self.assertTrue(os.path.isfile(pub_tree_path))
            with open(pub_tree_path, encoding='utf-8-sig') as f:
                pub_rows = list(csv.DictReader(f))
            pub_v5 = [r['系列'] for r in pub_rows if r['型号'] == 'Magic V5']
            self.assertEqual(pub_v5, ['Magic V系列'])

    def test_merge_series_cross_brand_cascades_all_7_tables_and_rollback(self):
        with tempfile.TemporaryDirectory(prefix='pl-tax-xbrand-') as tmp:
            _seed_full_fixture(tmp, include_direct_dash=True)
            st = store_mod.Store(tmp)

            out = st.taxonomy_governance_apply({
                'action': 'merge_series',
                'industry': '手机',
                'brand': 'OPPO',
                'sourceSeries': ['Realme'],
                'targetBrand': 'REALME',
                'targetSeries': '数字系列',
            }, operator='tester')

            self.assertTrue(out['ok'])
            self.assertTrue(out['published'])
            self.assertIsNotNone(out['backupId'])
            self.assertEqual(set(out['updatedTables'].keys()), set(tg.CASCADE_TABLES))
            self.assertTrue(all(isinstance(v, int) and v > 0 for v in out['updatedTables'].values()))

            # Verify every single one of the 7 tables migrated OPPO -> REALME for Realme 16 Pro+
            tree_hit = [r for r in st.tables['产品树'] if r['型号'] == 'Realme 16 Pro+']
            self.assertEqual([(r['品牌'], r['系列']) for r in tree_hit], [('REALME', '数字系列')])
            self.assertEqual([r['品牌'] for r in st.tables['价格主表'] if r['型号'] == 'Realme 16 Pro+'], ['REALME'])
            self.assertEqual([r['品牌'] for r in st.tables[T.DASHBOARD_PRICE_TABLE] if r['型号'] == 'Realme 16 Pro+'], ['REALME'])
            self.assertEqual([r['竞品品牌'] for r in st.tables['对标表'] if r['竞品型号'] == 'Realme 16 Pro+'], ['REALME'])
            self.assertEqual([r['主品牌'] for r in st.tables['国家产业默认呈现'] if r['主型号'] == 'Realme 16 Pro+'], ['REALME'])
            self.assertEqual([r['品牌'] for r in st.tables['链接运营表'] if r['型号'] == 'Realme 16 Pro+'], ['REALME'])
            self.assertEqual([r['品牌'] for r in st.tables['销量表'] if r['型号'] == 'Realme 16 Pro+'], ['REALME'])
            # Other OPPO models remain OPPO
            self.assertEqual([r['品牌'] for r in st.tables['产品树'] if r['型号'] == 'A3'], ['OPPO'])

            # Rollback restores all 7 tables cleanly
            st.restore_backup(out['backupId'], operator='tester')
            self.assertEqual([r['品牌'] for r in st.tables['产品树'] if r['型号'] == 'Realme 16 Pro+'], ['OPPO'])
            self.assertEqual([r['品牌'] for r in st.tables['销量表'] if r['型号'] == 'Realme 16 Pro+'], ['OPPO'])

    def test_merge_models_cascades_all_7_tables_dedup_prev_gen_and_sales_sum(self):
        with tempfile.TemporaryDirectory(prefix='pl-tax-model-') as tmp:
            _seed_full_fixture(tmp, include_direct_dash=True)
            st = store_mod.Store(tmp)

            # Seed a manual display lock on the source model row to verify lock remapping
            src_dash = next(r for r in st.tables[T.DASHBOARD_PRICE_TABLE] if r['型号'] == 'Magic V5 Fold' and r['国家编码'] == 'AE')
            old_lock_key = '\x1f'.join(T.dashboard_unit_key_of(src_dash))
            with st.lock:
                st._save_manual_display_locks_locked({old_lock_key})

            out = st.taxonomy_governance_apply({
                'action': 'merge_models',
                'industry': '手机',
                'brand': 'HONOR',
                'sourceModel': 'Magic V5 Fold',
                'targetModel': 'Magic V5',
                'targetSeries': 'Magic V系列',
            }, operator='tester')

            self.assertTrue(out['ok'])
            self.assertTrue(out['published'])
            self.assertEqual(set(out['updatedTables'].keys()), set(tg.CASCADE_TABLES))
            self.assertTrue(all(isinstance(v, int) and v > 0 for v in out['updatedTables'].values()))

            # 1) 产品树: source removed/deduped, 16+1TB kept under Magic V5, 传播名 preserved, 上一代产品 rewritten
            v5_tree = [r for r in st.tables['产品树'] if r['型号'] == 'Magic V5']
            self.assertEqual(len(v5_tree), 2)
            self.assertEqual({r['配置1'] for r in v5_tree}, {'16+512GB', '16+1TB'})
            self.assertTrue(all(r['系列'] == 'Magic V系列' for r in v5_tree))
            v5_512 = next(r for r in v5_tree if r['配置1'] == '16+512GB')
            self.assertEqual(v5_512['传播名'], '荣耀 Magic V5')
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['产品树']))
            v6 = next(r for r in st.tables['产品树'] if r['型号'] == 'Magic V6')
            v7 = next(r for r in st.tables['产品树'] if r['型号'] == 'Magic V7')
            self.assertEqual(v6['上一代产品'], 'Magic V5 | 16+512GB')
            self.assertEqual(v7['上一代产品'], 'Magic V5')

            # 2) 价格主表: W48 differing price bumped to version 2 & only ONE trusted='是'; W49 exact dup folded!
            v5_prices = [r for r in st.tables['价格主表'] if r['型号'] == 'Magic V5']
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['价格主表']))
            w48_sa = [r for r in v5_prices if r['周'] == '2026W48' and r['国家编码'] == 'SA']
            self.assertEqual(len(w48_sa), 2)
            self.assertEqual({r['版本'] for r in w48_sa}, {'1', '2'})
            self.assertEqual(sum(1 for r in w48_sa if r['采信'] == '是'), 1)
            w49_sa = [r for r in v5_prices if r['周'] == '2026W49' and r['国家编码'] == 'SA']
            self.assertEqual(len(w49_sa), 1)  # exact duplicate folded

            # 3) 看板价格表: strictly unique 12-col unit keys + manual lock remapped
            v5_dash = [r for r in st.tables[T.DASHBOARD_PRICE_TABLE] if r['型号'] == 'Magic V5']
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables[T.DASHBOARD_PRICE_TABLE]))
            uks = [T.dashboard_unit_key_of(r) for r in st.tables[T.DASHBOARD_PRICE_TABLE]]
            self.assertEqual(len(uks), len(set(uks)))
            self.assertEqual(len(v5_dash), 3)  # W48 SA, W49 SA, W49 AE
            ae_row = next(r for r in v5_dash if r['国家编码'] == 'AE')
            new_lock_key = '\x1f'.join(T.dashboard_unit_key_of(ae_row))
            with st.lock:
                locks_after = st._get_manual_display_locks_locked()
            self.assertNotIn(old_lock_key, locks_after)
            self.assertIn(new_lock_key, locks_after)

            # 4) 对标表: duplicate Mate X6 vs Magic V5 deduped to 1; self-benchmark removed; AE main-side renamed
            bench = st.tables['对标表']
            self.assertFalse(any(r['主型号'] == 'Magic V5 Fold' or r['竞品型号'] == 'Magic V5 Fold' for r in bench))
            self.assertEqual(len([r for r in bench if r['国家'] == 'SA' and r['主型号'] == 'Mate X6' and r['竞品型号'] == 'Magic V5']), 1)
            self.assertFalse(any(r['主型号'] == 'Magic V5' and r['竞品型号'] == 'Magic V5' for r in bench))
            self.assertEqual(len([r for r in bench if r['国家'] == 'AE' and r['主型号'] == 'Magic V5']), 1)

            # 5) 国家产业默认呈现: deduped
            pres_v5 = [r for r in st.tables['国家产业默认呈现'] if r['主型号'] == 'Magic V5']
            self.assertEqual(len(pres_v5), 1)
            self.assertFalse(any(r['主型号'] == 'Magic V5 Fold' for r in st.tables['国家产业默认呈现']))

            # 6) 链接运营表: deduped with 人工 preferred over 自动
            links_v5 = [r for r in st.tables['链接运营表'] if r['型号'] == 'Magic V5']
            self.assertEqual(len(links_v5), 1)
            self.assertEqual(links_v5[0]['链接来源'], '人工')
            self.assertEqual(links_v5[0]['链接'], 'https://example.com/manual')

            # 7) 销量表: colliding key summed 100 + 25 = 125
            sales_v5 = [r for r in st.tables['销量表'] if r['型号'] == 'Magic V5']
            self.assertEqual(len(sales_v5), 1)
            self.assertEqual(sales_v5[0]['销量'], '125')

            # 8) 补采任务: source renamed + colliding SA row deduped to 1, AE row kept under Magic V5
            tasks_v5 = [r for r in st.tables['补采任务'] if r['型号'] == 'Magic V5']
            self.assertEqual(len(tasks_v5), 2)
            self.assertEqual({r['国家编码'] for r in tasks_v5}, {'SA', 'AE'})
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['补采任务']))

    def test_batch_action_executes_atomically_in_single_backup_and_version_conflict(self):
        with tempfile.TemporaryDirectory(prefix='pl-tax-batch-') as tmp:
            _seed_full_fixture(tmp, include_direct_dash=True)
            st = store_mod.Store(tmp)

            # Stale expectedVersion must fail with VersionConflict
            with self.assertRaises(store_mod.VersionConflict):
                st.taxonomy_governance_apply(
                    {'action': 'merge_series', 'industry': '手机', 'brand': 'OPPO', 'sourceSeries': ['OPPO A'], 'targetSeries': 'A 系列'},
                    expected_version='stale0000000',
                )

            backups_before = len(st.backups())
            ver_before = st.tables_version()
            out = st.taxonomy_governance_apply({
                'action': 'batch',
                'actions': [
                    {'action': 'merge_series', 'industry': '手机', 'brand': 'OPPO', 'sourceSeries': ['OPPO A'], 'targetSeries': 'A 系列'},
                    {'action': 'merge_series', 'industry': '手机', 'brand': 'OPPO', 'sourceSeries': ['Realme'], 'targetBrand': 'REALME', 'targetSeries': '数字系列'},
                    {'action': 'merge_models', 'industry': '手机', 'brand': 'HONOR', 'sourceModel': 'Magic V5 Fold', 'targetModel': 'Magic V5'},
                ],
            }, operator='batch-tester', expected_version=ver_before)

            self.assertTrue(out['ok'])
            self.assertTrue(out['published'])
            self.assertNotEqual(out['tablesVersion'], ver_before)
            self.assertEqual(len(st.backups()), backups_before + 1)
            self.assertEqual(set(out['updatedTables'].keys()), set(tg.CASCADE_TABLES))
            self.assertTrue(all(isinstance(v, int) and v > 0 for v in out['updatedTables'].values()))
            # Verify all 3 actions applied
            a3 = next(r for r in st.tables['产品树'] if r['型号'] == 'A3')
            self.assertEqual(a3['系列'], 'A 系列')
            rm = next(r for r in st.tables['产品树'] if r['型号'] == 'Realme 16 Pro+')
            self.assertEqual((rm['品牌'], rm['系列']), ('REALME', '数字系列'))
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['产品树']))

    def test_from_raw_mode_refolds_dashboard_and_syncs_published_dir(self):
        with tempfile.TemporaryDirectory(prefix='pl-tax-fromraw-') as tmp:
            _seed_full_fixture(tmp, include_direct_dash=False)
            st = store_mod.Store(tmp)
            self.assertEqual(st._explicit_dash_source, 'from-raw')

            out = st.taxonomy_governance_apply({
                'action': 'merge_models',
                'industry': '手机',
                'brand': 'HONOR',
                'sourceModel': 'Magic V5 Fold',
                'targetModel': 'Magic V5',
            }, operator='tester')

            self.assertTrue(out['ok'])
            self.assertTrue(out['published'])
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables[T.DASHBOARD_PRICE_TABLE]))
            pub_dash = os.path.join(tmp, 'dashboard', 'tables', f'{T.DASHBOARD_PRICE_TABLE}.csv')
            self.assertTrue(os.path.isfile(pub_dash))
            with open(pub_dash, encoding='utf-8-sig') as f:
                pub_rows = list(csv.DictReader(f))
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in pub_rows))

    def test_model_catalog_edit_model_clear_series_and_batch_set_series(self):
        with tempfile.TemporaryDirectory(prefix='pl-tax-edit-model-') as tmp:
            _seed_full_fixture(tmp, include_direct_dash=True)
            st = store_mod.Store(tmp)

            scan = st.taxonomy_splits_scan(industry='手机', brand='HONOR')
            self.assertIn('modelCatalog', scan)
            by_m = {x['model']: x for x in scan['modelCatalog']}
            v5_fold = by_m['Magic V5 Fold']
            self.assertEqual(v5_fold['series'], 'Magic系列')
            self.assertEqual(v5_fold['treeRows'], 2)
            self.assertEqual(v5_fold['dashRows'], 2)
            self.assertEqual(v5_fold['rawRows'], 3)
            self.assertEqual(v5_fold['benchRows'], 3)
            self.assertEqual(v5_fold['defaultRows'], 1)
            self.assertEqual(v5_fold['linkRows'], 1)
            self.assertEqual(v5_fold['salesRows'], 1)
            self.assertEqual(v5_fold['taskRows'], 2)
            self.assertEqual(len(v5_fold['configs']), 1)

            # 1) edit_model: clear series to '' (不指定系列) + update marketingName/prevGen
            out_meta = st.taxonomy_governance_apply({
                'action': 'edit_model',
                'industry': '手机',
                'brand': 'HONOR',
                'model': 'Magic8 Pro',
                'targetSeries': '',
                'marketingName': '荣耀 Magic8 Pro',
                'prevGen': 'Magic7 Pro',
            }, operator='tester')
            self.assertTrue(out_meta['ok'])
            m8 = next(r for r in st.tables['产品树'] if r['型号'] == 'Magic8 Pro')
            self.assertEqual(m8['系列'], '')
            self.assertEqual(m8['传播名'], '荣耀 Magic8 Pro')
            self.assertEqual(m8['上一代产品'], 'Magic7 Pro')

            # 2) batch_set_series: clear multiple models' series, then set back
            out_clear = st.taxonomy_governance_apply({
                'action': 'batch_set_series',
                'targetSeries': '',
                'models': [
                    {'industry': '手机', 'brand': 'HONOR', 'model': 'Magic V6'},
                    {'industry': '手机', 'brand': 'HONOR', 'model': 'Magic V7'},
                ],
            }, operator='tester')
            self.assertTrue(out_clear['ok'])
            self.assertEqual(next(r for r in st.tables['产品树'] if r['型号'] == 'Magic V6')['系列'], '')
            self.assertEqual(next(r for r in st.tables['产品树'] if r['型号'] == 'Magic V7')['系列'], '')

            scan2 = st.taxonomy_splits_scan(industry='手机', brand='HONOR')
            self.assertEqual(scan2['summary']['unassignedSeriesModels'], 3)

            # 3) merge_series with clearSeries=True clears a whole series to ''
            out_ms_clear = st.taxonomy_governance_apply({
                'action': 'merge_series',
                'industry': '手机',
                'brand': 'OPPO',
                'sourceSeries': ['A 系列'],
                'clearSeries': True,
            }, operator='tester')
            self.assertTrue(out_ms_clear['ok'])
            self.assertEqual(next(r for r in st.tables['产品树'] if r['型号'] == 'A6')['系列'], '')

            # 4) edit_model rename cascades all 8 tables (Magic V5 Fold -> Magic V5)
            out_rename = st.taxonomy_governance_apply({
                'action': 'edit_model',
                'industry': '手机',
                'brand': 'HONOR',
                'model': 'Magic V5 Fold',
                'targetModel': 'Magic V5',
                'targetSeries': 'Magic V系列',
            }, operator='tester')
            self.assertTrue(out_rename['ok'])
            self.assertEqual(set(out_rename['updatedTables'].keys()), set(tg.CASCADE_TABLES))
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['产品树']))
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['补采任务']))

    def test_delete_models_cascades_all_8_tables_and_rollback(self):
        with tempfile.TemporaryDirectory(prefix='pl-tax-delete-') as tmp:
            _seed_full_fixture(tmp, include_direct_dash=True)
            st = store_mod.Store(tmp)

            src_dash = next(r for r in st.tables[T.DASHBOARD_PRICE_TABLE] if r['型号'] == 'Magic V5 Fold' and r['国家编码'] == 'AE')
            old_lock_key = '\x1f'.join(T.dashboard_unit_key_of(src_dash))
            with st.lock:
                st._save_manual_display_locks_locked({old_lock_key})

            out = st.taxonomy_governance_apply({
                'action': 'delete_models',
                'models': [
                    {'industry': '手机', 'brand': 'HONOR', 'model': 'Magic V5 Fold'},
                ],
            }, operator='tester')

            self.assertTrue(out['ok'])
            self.assertTrue(out['published'])
            self.assertIsNotNone(out['backupId'])
            self.assertEqual(set(out['updatedTables'].keys()), set(tg.CASCADE_TABLES))

            # Verify removed from all 8 tables + dangling 上一代产品 & manualDisplayLocks cleaned
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['产品树']))
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['价格主表']))
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables[T.DASHBOARD_PRICE_TABLE]))
            self.assertFalse(any(r['主型号'] == 'Magic V5 Fold' or r['竞品型号'] == 'Magic V5 Fold' for r in st.tables['对标表']))
            self.assertFalse(any(r['主型号'] == 'Magic V5 Fold' for r in st.tables['国家产业默认呈现']))
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['链接运营表']))
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['销量表']))
            self.assertFalse(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['补采任务']))
            self.assertEqual(next(r for r in st.tables['产品树'] if r['型号'] == 'Magic V6')['上一代产品'], '')
            self.assertEqual(next(r for r in st.tables['产品树'] if r['型号'] == 'Magic V7')['上一代产品'], '')
            with st.lock:
                self.assertNotIn(old_lock_key, st._get_manual_display_locks_locked())
            # Sibling model Magic V5 remains intact
            self.assertTrue(any(r['型号'] == 'Magic V5' for r in st.tables['产品树']))

            # Rollback restores every deleted table cleanly
            st.restore_backup(out['backupId'], operator='tester')
            self.assertTrue(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['产品树']))
            self.assertTrue(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['价格主表']))
            self.assertTrue(any(r['型号'] == 'Magic V5 Fold' for r in st.tables['补采任务']))
            self.assertEqual(next(r for r in st.tables['产品树'] if r['型号'] == 'Magic V6')['上一代产品'], 'Magic V5 Fold | 16+512GB')


class TestTaxonomyGovernanceHttpAPI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix='pl-tax-http-')
        _seed_full_fixture(cls.dir, include_direct_dash=True)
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
                if cls.call('GET', '/api/ping')[0] == 200:
                    return
            except OSError:
                time.sleep(0.2)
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
    def call(cls, method, path, payload=None, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', cls.port, timeout=30)
        body = None if payload is None else json.dumps(payload).encode('utf-8')
        h = {'Content-Type': 'application/json'} if body is not None else {}
        h.update(headers or {})
        conn.request(method, path, body=body, headers=h)
        res = conn.getresponse()
        data = res.read()
        conn.close()
        parsed = json.loads(data) if data else None
        return res.status, parsed, dict(res.getheaders())

    def _login(self, username='admin', password='123'):
        status, _, headers = self.call('POST', '/api/auth/login', {'username': username, 'password': password})
        self.assertEqual(status, 200)
        return headers['Set-Cookie'].split(';')[0]

    def test_route_permissions_auth_etag_and_apply_roundtrip(self):
        # 1) Dashboard mode isolates routes (404); full/datatool allow
        for p in ('/api/taxonomy-governance/scan', '/api/taxonomy-governance/apply'):
            self.assertFalse(srv._is_known_protected_path(p, app_mode='dashboard'))
            self.assertTrue(srv._is_known_protected_path(p, app_mode='full'))
            self.assertTrue(srv._is_known_protected_path(p, app_mode='datatool'))

        # 2) Unauthenticated -> 401
        st_unauth, _, _ = self.call('GET', '/api/taxonomy-governance/scan')
        self.assertEqual(st_unauth, 401)

        # 3) Admin login & create viewer user to verify 403 for viewer
        admin_cookie = self._login('admin', '123')
        st_mk, _, _ = self.call(
            'POST', '/api/users',
            {'username': 'viewer1', 'password': 'Password123', 'role': 'viewer'},
            {'Cookie': admin_cookie},
        )
        self.assertIn(st_mk, (200, 201))
        viewer_cookie = self._login('viewer1', 'Password123')
        st_v_scan, _, _ = self.call('GET', '/api/taxonomy-governance/scan', headers={'Cookie': viewer_cookie})
        st_v_apply, _, _ = self.call('POST', '/api/taxonomy-governance/apply', {'action': 'merge_series'}, {'Cookie': viewer_cookie})
        self.assertEqual(st_v_scan, 403)
        self.assertEqual(st_v_apply, 403)

        # 4) Admin GET scan returns exact schema + ETag
        q_ind = urllib.parse.quote('手机')
        st_scan, scan_body, scan_hdrs = self.call(
            'GET', f'/api/taxonomy-governance/scan?industry={q_ind}',
            headers={'Cookie': admin_cookie},
        )
        self.assertEqual(st_scan, 200)
        for key in ('tablesVersion', 'summary', 'seriesSuggestions', 'modelSuggestions', 'seriesCatalog', 'modelCatalog', 'brands', 'industries'):
            self.assertIn(key, scan_body)
        ver = scan_body['tablesVersion']
        self.assertEqual(scan_hdrs.get('ETag'), f'"{ver}"')

        # 5) POST apply with stale If-Match -> 409; invalid action -> 400
        st_stale, _, _ = self.call(
            'POST', '/api/taxonomy-governance/apply',
            {'action': 'merge_series', 'industry': '手机', 'brand': 'OPPO', 'sourceSeries': ['OPPO A'], 'targetSeries': 'A 系列'},
            {'Cookie': admin_cookie, 'If-Match': '"badversion00"'},
        )
        self.assertEqual(st_stale, 409)

        st_bad, _, _ = self.call(
            'POST', '/api/taxonomy-governance/apply',
            {'action': 'unknown_op'},
            {'Cookie': admin_cookie},
        )
        self.assertEqual(st_bad, 400)

        # 6) POST apply with valid If-Match -> 200 + updated ETag + audit log
        st_ok, apply_body, _ = self.call(
            'POST', '/api/taxonomy-governance/apply',
            {'action': 'merge_series', 'industry': '手机', 'brand': 'OPPO', 'sourceSeries': ['OPPO A'], 'targetSeries': 'A 系列'},
            {'Cookie': admin_cookie, 'If-Match': f'"{ver}"'},
        )
        self.assertEqual(st_ok, 200, apply_body)
        for key in ('ok', 'backupId', 'tablesVersion', 'updatedTables', 'totalChangedRows', 'published', 'message'):
            self.assertIn(key, apply_body)
        self.assertTrue(apply_body['ok'])
        self.assertTrue(apply_body['published'])
        self.assertEqual(apply_body['updatedTables']['产品树'], 1)
        self.assertIn('价格主表', apply_body['updatedTables'])
        self.assertIn('看板价格表', apply_body['updatedTables'])
        self.assertNotEqual(apply_body['tablesVersion'], ver)

        # 7) Operator role can also scan (200) and apply (200)
        st_mk_op, _, _ = self.call(
            'POST', '/api/users',
            {'username': 'op1', 'password': 'Password123', 'role': 'operator'},
            {'Cookie': admin_cookie},
        )
        self.assertIn(st_mk_op, (200, 201))
        op_cookie = self._login('op1', 'Password123')
        q_kw = urllib.parse.quote('Magic V5')
        st_op_scan, op_scan_body, _ = self.call(
            'GET', f'/api/taxonomy-governance/scan?q={q_kw}',
            headers={'Cookie': op_cookie},
        )
        self.assertEqual(st_op_scan, 200)
        self.assertGreaterEqual(op_scan_body['summary']['modelSuggestionCount'], 1)


class TestTaxonomyScanRealDataReadOnly(unittest.TestCase):
    def test_known_historical_splits_detection_regression(self):
        """回归保护：构造历史上全部典型分裂形态，确保检测器持续精准命中（不受线上表已清洗干净影响）。"""
        tree = [
            {'行ID': 'P1', '产业': '手机', '品牌': 'OPPO', '型号': '12 Lite', '系列': 'Realme', '配置1': '8+256GB'},
            {'行ID': 'P2', '产业': '手机', '品牌': 'REALME', '型号': '14 Pro', '系列': '数字系列', '配置1': '8+256GB'},
            {'行ID': 'P3', '产业': '手机', '品牌': 'OPPO', '型号': 'A5', '系列': 'OPPO A', '配置1': '8+256GB'},
            {'行ID': 'P4', '产业': '手机', '品牌': 'OPPO', '型号': 'A3', '系列': 'A 系列', '配置1': '8+256GB'},
            {'行ID': 'P5', '产业': 'IoT', '品牌': 'TP-LINK', '型号': 'Archer AX55', '系列': 'TP-Link Archer', '配置1': ''},
            {'行ID': 'P6', '产业': 'IoT', '品牌': 'TP-LINK', '型号': 'Archer BE230', '系列': 'Archer 系列', '配置1': ''},
            {'行ID': 'P7', '产业': '平板', '品牌': 'APPLE', '型号': 'iPad A16', '系列': 'iPad', '配置1': '128GB'},
            {'行ID': 'P8', '产业': '平板', '品牌': 'APPLE', '型号': 'iPad 10th', '系列': 'iPad 数字系列', '配置1': '64GB'},
            {'行ID': 'P9', '产业': '穿戴', '品牌': 'XIAOMI', '型号': 'Redmi Watch 5', '系列': 'Redmi', '配置1': ''},
            {'行ID': 'P10', '产业': '穿戴', '品牌': 'XIAOMI', '型号': 'Redmi Watch 6', '系列': 'Redmi Watch', '配置1': ''},
            {'行ID': 'P11', '产业': '穿戴', '品牌': 'APPLE', '型号': 'Watch SERIES 10', '系列': 'Watch Series 10', '配置1': '42mm'},
            {'行ID': 'P12', '产业': '穿戴', '品牌': 'APPLE', '型号': 'Watch SERIES 11', '系列': 'Watch Series 11', '配置1': '42mm'},
            {'行ID': 'P13', '产业': '手机', '品牌': 'HONOR', '型号': 'Magic V5', '系列': 'Magic系列', '配置1': '16+512GB'},
            {'行ID': 'P13b', '产业': '手机', '品牌': 'HONOR', '型号': 'Magic 7 Pro', '系列': 'Magic系列', '配置1': '12+512GB'},
            {'行ID': 'P14', '产业': '手机', '品牌': 'HONOR', '型号': 'Magic V5 Fold', '系列': 'Magic系列', '配置1': '16+512GB'},
            {'行ID': 'P15', '产业': '手机', '品牌': 'HONOR', '型号': 'Magic V3', '系列': 'Magic V系列', '配置1': '12+512GB'},
            {'行ID': 'P16', '产业': '手机', '品牌': 'APPLE', '型号': 'iPhone 16', '系列': 'iPhone 16', '配置1': '128GB'},
            {'行ID': 'P17', '产业': '手机', '品牌': 'APPLE', '型号': 'iPhone 17', '系列': 'iPhone 17', '配置1': '256GB'},
            {'行ID': 'P18', '产业': 'IoT', '品牌': 'HUAWEI', '型号': 'Mesh X3 Pro', '系列': '路由器', '配置1': ''},
            {'行ID': 'P19', '产业': 'IoT', '品牌': 'HUAWEI', '型号': 'X3 PRO', '系列': '路由器', '配置1': ''},
        ]
        dash = [
            {'国家编码': 'MY', '周': '2026W49', '产业': '手机', '品牌': 'HONOR', '型号': 'Magic V5', '配置1': '16+512GB', '平台成交价(美元)': '1450'},
            {'国家编码': 'MY', '周': '2026W49', '产业': '手机', '品牌': 'HONOR', '型号': 'Magic V5 Fold', '配置1': '16+512GB', '平台成交价(美元)': '1460'},
            {'国家编码': 'MY', '周': '2026W49', '产业': 'IoT', '品牌': 'HUAWEI', '型号': 'Mesh X3 Pro', '配置1': '', '平台成交价(美元)': '180'},
            {'国家编码': 'MY', '周': '2026W49', '产业': 'IoT', '品牌': 'HUAWEI', '型号': 'X3 PRO', '配置1': '', '平台成交价(美元)': '182'},
        ]
        res = tg.scan_taxonomy_splits({'产品树': tree, T.DASHBOARD_PRICE_TABLE: dash})
        series_sigs = {(s['kind'], s['brand'], s['targetSeries']) for s in res['seriesSuggestions']}
        self.assertIn(('cross_brand_series', 'OPPO', '数字系列'), series_sigs)
        self.assertIn(('duplicate_series', 'OPPO', 'A 系列'), series_sigs)
        self.assertIn(('duplicate_series', 'TP-LINK', 'Archer 系列'), series_sigs)
        self.assertIn(('duplicate_series', 'APPLE', 'iPad 数字系列'), series_sigs)
        self.assertIn(('duplicate_series', 'XIAOMI', 'Redmi Watch'), series_sigs)
        self.assertIn(('model_leaked_series', 'APPLE', 'Watch Series 系列'), series_sigs)
        self.assertIn(('model_leaked_series', 'HONOR', 'Magic V系列'), series_sigs)
        self.assertFalse(any(s['brand'] == 'APPLE' and s['industry'] == '手机' for s in res['seriesSuggestions']))

        model_pairs = {(m['sourceModel'], m['targetModel'], m['confidence']) for m in res['modelSuggestions']}
        self.assertIn(('Magic V5 Fold', 'Magic V5', 'high'), model_pairs)
        self.assertIn(('Mesh X3 Pro', 'X3 PRO', 'high'), model_pairs)

    @unittest.skipUnless(
        os.path.exists(os.path.join(SERVER, 'data', 'tables', '产品树.csv')),
        '本机或 CI 环境未包含本地 gitignored server/data/tables，跳过真实底表只读扫描测试',
    )
    def test_real_data_scan_readonly_post_cleanup_invariants(self):
        with open(os.path.join(SERVER, 'data', 'tables', '产品树.csv'), encoding='utf-8-sig') as f:
            tree = list(csv.DictReader(f))
        with open(os.path.join(SERVER, 'data', 'tables', f'{T.DASHBOARD_PRICE_TABLE}.csv'), encoding='utf-8-sig') as f:
            dash = list(csv.DictReader(f))

        res = tg.scan_taxonomy_splits({'产品树': tree, T.DASHBOARD_PRICE_TABLE: dash})
        # 2026-12-14 统一数据清洗后：线上底表不应再残留系列分裂建议，且 iPhone 代际保持零误报
        self.assertEqual(res['summary']['seriesSuggestionCount'], 0)
        self.assertGreater(res['summary']['totalModels'], 500)
        self.assertGreater(res['summary']['totalSeries'], 100)
        self.assertFalse(any(s['brand'] == 'APPLE' and s['industry'] == '手机' for s in res['seriesSuggestions']))
        for m in res['modelSuggestions']:
            self.assertIn(m['confidence'], ('high', 'review'))
            self.assertTrue(m['sourceModel'] and m['targetModel'])


if __name__ == '__main__':
    unittest.main()
