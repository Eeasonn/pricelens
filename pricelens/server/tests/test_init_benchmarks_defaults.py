"""测试「对标表」1 对 1 校验、「国家产业默认呈现」新表、PackBuilder 与初始化脚本确定性（2026-12-07）。
运行：cd pricelens && python3 -X utf8 -m unittest tests.test_init_benchmarks_defaults
"""
import os
import shutil
import sys
import tempfile
import unittest

SERVER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.dirname(SERVER)
if SERVER not in sys.path:
    sys.path.insert(0, SERVER)
if os.path.join(ROOT, 'scripts') not in sys.path:
    sys.path.insert(0, os.path.join(ROOT, 'scripts'))

from tests.test_data_service import fixture_tables, price_row, tree_row  # noqa: E402
import init_benchmarks_and_defaults as INIT  # noqa: E402
import pack_builder  # noqa: E402
import tables as T  # noqa: E402
from store import Store  # noqa: E402


def _blank(table):
    return {c: '' for c in T.TABLES[table]['columns']}


def _write_tables(data_dir, tables_dict):
    os.makedirs(os.path.join(data_dir, 'tables'), exist_ok=True)
    for name, rows in tables_dict.items():
        T.save_table(data_dir, name, T.TABLES[name]['columns'], rows)


class SchemaAndValidationTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-init-val-')
        tables = fixture_tables()
        # 为验证校验与打包，先让 fixture 里的对标表保持严格 1 对 1
        tables['对标表'] = [tables['对标表'][0]]
        tables['产品树'] = tables['产品树'] + [
            tree_row('T0000008', '手机', 'APPLE', 'iPhone 17', 'iPhone', '否', '256GB'),
            tree_row('T0000009', '穿戴', 'HUAWEI', 'Band 11', 'Band', '是', ''),
            tree_row('T0000010', '穿戴', 'XIAOMI', 'Band 10', 'Band', '否', ''),
        ]
        tables['价格主表'] = tables['价格主表'] + [
            price_row('P0000028', '2026W48', '2026-11-25', 'SA', '手机', 'APPLE', 'iPhone 17', 3300, c1='256GB'),
            price_row('P0000029', '2026W48', '2026-11-25', 'SA', '穿戴', 'HUAWEI', 'Band 11', 200),
            price_row('P0000030', '2026W48', '2026-11-25', 'SA', '穿戴', 'XIAOMI', 'Band 10', 180),
        ]
        _write_tables(self.dir, tables)
        self.store = Store(self.dir)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_schema_columns_and_table_order(self):
        self.assertEqual(
            T.TABLES['国家默认平台']['columns'],
            ['行ID', '国家编码', '国家名', '区域', '币种', '默认平台'],
        )
        self.assertEqual(T.TABLES['国家产业默认呈现']['prefix'], 'V')
        self.assertEqual(
            T.TABLES['国家产业默认呈现']['columns'],
            ['行ID', '国家编码', '产业', '组序', '主品牌', '主型号',
             '主配置1', '主配置2', '主配置3', '主配置4', '默认竞品', '备注'],
        )
        self.assertIn('国家产业默认呈现', pack_builder.PACK_TABLES)

    def test_benchmark_strict_one_to_one_validation(self):
        # 同国同主品规格下已有 SAMSUNG (B0000001 -> Galaxy S25)：再加同品牌不同型号/不同规格均拒绝
        dup_model = dict(
            _blank('对标表'), 国家='SA', 主品牌='HUAWEI', 主型号='Pura 80', 主配置1='12+256GB',
            对标次序='2', 竞品品牌='SAMSUNG', 竞品型号='Galaxy S25+', 竞品配置1='12+256GB',
        )
        res = self.store.validate('对标表', [(2, dup_model)])[0]
        self.assertEqual(res['status'], 'error')
        self.assertTrue(any('严格 1 对 1' in r for r in res['reasons']), res['reasons'])

        # 批内两行同竞品品牌也拒绝
        batch_a = dict(
            _blank('对标表'), 国家='SA', 主品牌='HUAWEI', 主型号='Mate 70', 主配置1='12+512GB',
            对标次序='1', 竞品品牌='SAMSUNG', 竞品型号='Galaxy S25', 竞品配置1='12+256GB',
        )
        batch_b = dict(
            _blank('对标表'), 国家='SA', 主品牌='HUAWEI', 主型号='Mate 70', 主配置1='12+512GB',
            对标次序='2', 竞品品牌='SAMSUNG', 竞品型号='Galaxy S25+', 竞品配置1='12+256GB',
        )
        res_batch = self.store.validate('对标表', [(2, batch_a), (3, batch_b)])
        self.assertEqual(res_batch[0]['status'], 'new')
        self.assertEqual(res_batch[1]['status'], 'error')
        self.assertTrue(any('严格 1 对 1' in r for r in res_batch[1]['reasons']), res_batch[1]['reasons'])

        # 不同竞品品牌（APPLE）正常放行
        other_brand = dict(
            _blank('对标表'), 国家='SA', 主品牌='HUAWEI', 主型号='Pura 80', 主配置1='12+256GB',
            对标次序='2', 竞品品牌='APPLE', 竞品型号='iPhone 17', 竞品配置1='256GB',
        )
        self.assertEqual(self.store.validate('对标表', [(2, other_brand)])[0]['status'], 'new')

        # 删旧或整表替换场景下允许更换同品牌对标型号
        replace_res = self.store.validate('对标表', [(2, dup_model)], replace=True)
        self.assertEqual(replace_res[0]['status'], 'new', replace_res)

    def test_default_presentation_validation(self):
        good = dict(
            _blank('国家产业默认呈现'), 国家编码='SA', 产业='手机', 组序='1',
            主品牌='HUAWEI', 主型号='Pura 80', 主配置1='12+256GB',
            默认竞品='SAMSUNG|Galaxy S25|12+256GB;APPLE|iPhone 17|256GB', 备注='Pura',
        )
        self.assertEqual(self.store.validate('国家产业默认呈现', [(2, good)])[0]['status'], 'new')

        # 空配置（穿戴/音频）与多段配置（平板柔光屏）校验通过
        wearable_good = dict(
            _blank('国家产业默认呈现'), 国家编码='SA', 产业='穿戴', 组序='1',
            主品牌='HUAWEI', 主型号='Band 11', 默认竞品='XIAOMI|Band 10|',
        )
        self.assertEqual(self.store.validate('国家产业默认呈现', [(2, wearable_good)])[0]['status'], 'new')

        tablet_good = dict(
            _blank('国家产业默认呈现'), 国家编码='SA', 产业='平板', 组序='1',
            主品牌='HUAWEI', 主型号="MatePad 11.5'", 主配置1='8+256GB', 主配置2='柔光屏', 默认竞品='',
        )
        self.assertEqual(self.store.validate('国家产业默认呈现', [(2, tablet_good)])[0]['status'], 'new')

        # 非法字段测试
        bad_cases = [
            (dict(good, 国家编码='XX'), '国家编码「XX」不在名录'),
            (dict(good, 产业='家电'), '产业「家电」不在名录'),
            (dict(good, 组序='0'), '组序应为正整数'),
            (dict(good, 主型号='NoSuchPhone'), '主品侧'),
            (dict(good, 默认竞品='SAMSUNG|Galaxy S25'), '格式应为 品牌|型号|配置'),
            (dict(good, 默认竞品='SAMSUNG|Galaxy S25|12+256GB;'), '不能有空项'),
            (dict(good, 默认竞品='SAMSUNG|Galaxy S99|12+256GB'), '主表没有匹配的价格行'),
        ]
        for row, expected_msg in bad_cases:
            res = self.store.validate('国家产业默认呈现', [(2, row)])[0]
            self.assertEqual(res['status'], 'error', (row, res))
            self.assertTrue(any(expected_msg in r for r in res['reasons']), (expected_msg, res['reasons']))


class PackBuilderDefaultPresentationTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-pack-dp-')
        tables = fixture_tables()
        tables['产品树'] = tables['产品树'] + [
            tree_row('T0000008', '手机', 'APPLE', 'iPhone 17', 'iPhone', '否', '256GB'),
        ]
        tables['价格主表'] = tables['价格主表'] + [
            price_row('P0000028', '2026W48', '2026-11-25', 'SA', '手机', 'APPLE', 'iPhone 17', 3300, c1='256GB'),
        ]
        _write_tables(self.dir, tables)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_pack_resolves_default_presentation_and_legacy_fallback(self):
        # 1. 缺省时为空数组，且兼容合成夹具里的旧「默认主品·*」字段
        tables = pack_builder.load_all(self.dir)
        tables['国家默认平台'][0]['默认主品·手机'] = 'Pura 80'
        pack_legacy = pack_builder.PackBuilder().build(tables)
        self.assertEqual(pack_legacy['dims']['defaultPresentation'], [])
        sa_leg = next(r for r in pack_legacy['dims']['region'] if r['country_code'] == 'SA')
        self.assertEqual(sa_leg['default_own_models']['phone'], 'own-huawei-pura-80')

        # 2. 有「国家产业默认呈现」时优先取组序=1、解析 own_sku_ids 与 competitor_sku_ids
        pres = [
            dict(_blank('国家产业默认呈现'), 行ID='V0000002', 国家编码='SA', 产业='手机', 组序='2',
                 主品牌='HUAWEI', 主型号='Pura 80', 主配置1='12+256GB',
                 默认竞品='SAMSUNG|Galaxy S25|12+256GB', 备注='Pura'),
            dict(_blank('国家产业默认呈现'), 行ID='V0000001', 国家编码='SA', 产业='手机', 组序='1',
                 主品牌='HUAWEI', 主型号='Mate 70', 主配置1='12+512GB',
                 默认竞品='SAMSUNG|Galaxy S25|12+256GB;APPLE|iPhone 17|256GB', 备注='Mate'),
            dict(_blank('国家产业默认呈现'), 行ID='V0000003', 国家编码='SA', 产业='平板', 组序='1',
                 主品牌='HUAWEI', 主型号="MatePad 11.5'", 主配置1='8+256GB', 主配置2='柔光屏',
                 默认竞品='', 备注='MatePad'),
        ]
        T.save_table(self.dir, '国家产业默认呈现', T.TABLES['国家产业默认呈现']['columns'], pres)
        builder = pack_builder.PackBuilder()
        first = builder.build(pack_builder.load_all(self.dir))
        dp = first['dims']['defaultPresentation']
        self.assertEqual(len(dp), 3)
        expected_tablet_sku = next(
            p['sku_id'] for p in first['dims']['product']
            if p['model_id'] == 'own-huawei-matepad-11-5' and p['romram'] == '8+256GB / 柔光屏'
        )
        self.assertEqual(dp[0], {
            'country_code': 'SA',
            'industry': 'tablet',
            'sort': 1,
            'own_model_id': 'own-huawei-matepad-11-5',
            'own_romram': '8+256GB / 柔光屏',
            'own_sku_ids': [expected_tablet_sku],
            'competitor_sku_ids': [],
            'note': 'MatePad',
        })
        self.assertEqual(dp[1]['sort'], 1)
        self.assertEqual(dp[1]['own_model_id'], 'own-huawei-mate-70')
        self.assertEqual(dp[1]['competitor_sku_ids'], [
            'cmp-samsung-galaxy-s25__12-256gb__x',
            'cmp-apple-iphone-17__256gb__x',
        ])
        sa = next(r for r in first['dims']['region'] if r['country_code'] == 'SA')
        self.assertEqual(sa['default_own_models']['phone'], 'own-huawei-mate-70')

        # 3. 含不可解析行时不崩溃也不静默丢弃，记录到 meta.unresolvedDefaultPresentation
        pres_bad = pres + [
            dict(_blank('国家产业默认呈现'), 行ID='V0000004', 国家编码='SA', 产业='手机', 组序='3',
                 主品牌='HUAWEI', 主型号='GhostPhone', 主配置1='12+256GB', 默认竞品=''),
            dict(_blank('国家产业默认呈现'), 行ID='V0000005', 国家编码='SA', 产业='手机', 组序='4',
                 主品牌='HUAWEI', 主型号='Pura 80', 主配置1='12+256GB', 默认竞品='APPLE|GhostComp|256GB'),
        ]
        T.save_table(self.dir, '国家产业默认呈现', T.TABLES['国家产业默认呈现']['columns'], pres_bad)
        second = builder.build(pack_builder.load_all(self.dir))
        self.assertEqual(sorted(builder.last_rebuilt), ['defaultPresentation', 'regions'])
        self.assertEqual(
            second['meta']['unresolvedDefaultPresentation'],
            ['V0000004', 'V0000005:APPLE|GhostComp|256GB'],
        )
        self.assertEqual(len(second['dims']['defaultPresentation']), 4)


class InitScriptFixtureDeterminismTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-init-script-')
        # 构造带：1) 同品牌多竞品/多规格重复行；2) 可重优的次优规格；3) 跨代同系列待补齐型号；
        # 4) 默认平台兜底与多系列排序；5) 旧「默认主品·*」列 的完整合成数据集
        tree = [
            tree_row('T0000001', '手机', 'HUAWEI', 'Mate X7', 'Mate', '是', '16+512GB'),
            tree_row('T0000002', '手机', 'HUAWEI', 'Pura 90s Pro', 'Pura', '是', '12+256GB', prev='Pura 80 Pro | 12+512GB'),
            tree_row('T0000003', '手机', 'HUAWEI', 'Pura 80 Pro', 'Pura', '是', '12+512GB'),
            tree_row('T0000004', '手机', 'APPLE', 'iPhone 18 Pro', 'iPhone', '否', '256GB', prev='iPhone 17 Pro | 256GB'),
            tree_row('T0000005', '手机', 'APPLE', 'iPhone 17 Pro', 'iPhone', '否', '256GB'),
            tree_row('T0000006', '手机', 'APPLE', 'iPhone 17 Pro', 'iPhone', '否', '512GB'),
            tree_row('T0000007', '手机', 'SAMSUNG', 'Galaxy S26', 'Galaxy S', '否', '12+256GB'),
            tree_row('T0000008', '手机', 'SAMSUNG', 'Galaxy S26', 'Galaxy S', '否', '12+512GB'),
            tree_row('T0000009', '手机', 'SAMSUNG', 'Galaxy S25', 'Galaxy S', '否', '12+256GB'),
            tree_row('T0000010', '穿戴', 'HUAWEI', 'Watch GT 7', 'WATCH GT 系列', '是', '46mm', prev='Watch GT 6 | 46mm'),
            tree_row('T0000011', '穿戴', 'HUAWEI', 'Watch GT 6', 'WATCH GT 系列', '是', '46mm'),
            tree_row('T0000012', '穿戴', 'APPLE', 'Watch SERIES 11', 'Watch', '否', '42mm'),
            tree_row('T0000013', '穿戴', 'APPLE', 'Watch SERIES 11', 'Watch', '否', '46mm'),
        ]
        price = []
        n = 0

        def add(cc, ind, brand, model, price_val, c1='', platform='SHARAFDG', fx='3.67', ccy='AED'):
            nonlocal n
            n += 1
            r = {c: '' for c in T.TABLES['价格主表']['columns']}
            r.update({
                '行ID': f'P{n:07d}',
                '周': '2026W48',
                '版本': '1',
                '采集日期': '2026-11-25',
                '国家编码': cc,
                '国家名': {'AE': '阿联酋', 'SA': '沙特'}[cc],
                '区域': '中东非',
                '币种': ccy,
                '汇率(本币/美元)': fx,
                '产业': ind,
                '品牌': brand,
                '型号': model,
                '配置1': c1,
                '平台': platform,
                '平台成交价': str(price_val),
                '平台成交价(美元)': f'{float(price_val) / float(fx):.2f}',
                '是否套装': '否',
            })
            price.append(r)

        # AE: Pura 90s Pro & Pura 80 Pro, Mate X7 (更贵); 默认平台 SHARAFDG
        add(cc='AE', ind='手机', brand='HUAWEI', model='Mate X7', price_val=5500, c1='16+512GB', platform='SHARAFDG', fx='3.67', ccy='AED')
        add(cc='AE', ind='手机', brand='HUAWEI', model='Pura 90s Pro', price_val=3500, c1='12+256GB', platform='SHARAFDG', fx='3.67', ccy='AED')
        add(cc='AE', ind='手机', brand='HUAWEI', model='Pura 80 Pro', price_val=3000, c1='12+512GB', platform='SHARAFDG', fx='3.67', ccy='AED')
        add(cc='AE', ind='手机', brand='APPLE', model='iPhone 18 Pro', price_val=4800, c1='256GB', platform='SHARAFDG', fx='3.67', ccy='AED')
        add(cc='AE', ind='手机', brand='APPLE', model='iPhone 17 Pro', price_val=3900, c1='256GB', platform='SHARAFDG', fx='3.67', ccy='AED')
        add(cc='AE', ind='手机', brand='APPLE', model='iPhone 17 Pro', price_val=4300, c1='512GB', platform='SHARAFDG', fx='3.67', ccy='AED')
        add(cc='AE', ind='手机', brand='SAMSUNG', model='Galaxy S26', price_val=3300, c1='12+256GB', platform='SHARAFDG', fx='3.67', ccy='AED')
        add(cc='AE', ind='手机', brand='SAMSUNG', model='Galaxy S26', price_val=3600, c1='12+512GB', platform='SHARAFDG', fx='3.67', ccy='AED')
        add(cc='AE', ind='穿戴', brand='HUAWEI', model='Watch GT 7', price_val=1100, c1='46mm', platform='SHARAFDG', fx='3.67', ccy='AED')
        add(cc='AE', ind='穿戴', brand='HUAWEI', model='Watch GT 6', price_val=900, c1='46mm', platform='SHARAFDG', fx='3.67', ccy='AED')
        add(cc='AE', ind='穿戴', brand='APPLE', model='Watch SERIES 11', price_val=1500, c1='42mm', platform='SHARAFDG', fx='3.67', ccy='AED')
        add(cc='AE', ind='穿戴', brand='APPLE', model='Watch SERIES 11', price_val=1600, c1='46mm', platform='SHARAFDG', fx='3.67', ccy='AED')
        # SA: 仅 Pura 80 Pro 在默认平台 Jarir（Mate X7 仅在 Amazon，用于验证默认平台优先）；无 Pura 90s Pro 对标，靠跨国共识补齐
        add(cc='SA', ind='手机', brand='HUAWEI', model='Pura 80 Pro', price_val=3000, c1='12+512GB', platform='Jarir', fx='3.75', ccy='SAR')
        add(cc='SA', ind='手机', brand='HUAWEI', model='Mate X7', price_val=5600, c1='16+512GB', platform='Amazon', fx='3.75', ccy='SAR')
        add(cc='SA', ind='手机', brand='APPLE', model='iPhone 17 Pro', price_val=4000, c1='512GB', platform='Jarir', fx='3.75', ccy='SAR')
        add(cc='SA', ind='手机', brand='SAMSUNG', model='Galaxy S26', price_val=3400, c1='12+512GB', platform='Jarir', fx='3.75', ccy='SAR')

        # 刻意放进：同品牌多行（Pura 90s Pro 对 SAMSUNG 有 2 行不同型号/规格）、Watch GT 7 46mm 错配成 42mm
        bench = [
            dict(_blank('对标表'), 行ID='B0000001', 国家='AE', 主品牌='HUAWEI', 主型号='Pura 90s Pro', 主配置1='12+256GB',
                 对标次序='1', 竞品品牌='SAMSUNG', 竞品型号='Galaxy S26', 竞品配置1='12+512GB'),
            dict(_blank('对标表'), 行ID='B0000002', 国家='AE', 主品牌='HUAWEI', 主型号='Pura 90s Pro', 主配置1='12+256GB',
                 对标次序='2', 竞品品牌='SAMSUNG', 竞品型号='Galaxy S25', 竞品配置1='12+256GB'),
            dict(_blank('对标表'), 行ID='B0000003', 国家='AE', 主品牌='HUAWEI', 主型号='Pura 90s Pro', 主配置1='12+256GB',
                 对标次序='3', 竞品品牌='APPLE', 竞品型号='iPhone 18 Pro', 竞品配置1='256GB'),
            dict(_blank('对标表'), 行ID='B0000004', 国家='AE', 主品牌='HUAWEI', 主型号='Watch GT 7', 主配置1='46mm',
                 对标次序='1', 竞品品牌='APPLE', 竞品型号='Watch SERIES 11', 竞品配置1='42mm'),
        ]
        brand_order = [
            dict(_blank('对比品牌配置'), 行ID='D0000001', 国家编码='', 产业='', 品牌顺序='APPLE、SAMSUNG', 备注='全局'),
        ]
        timet = [
            dict(_blank('时间匹配'), 行ID='W0000001', 周='2026W48', **{'起始日(周一)': '2026-11-23', '结束日(周日)': '2026-11-29'}, 月='202611', 季='2026Q4'),
        ]
        ladder = [
            dict(_blank('档位阶梯'), 行ID='G0000001', 产业='手机', 档位='<500 / 500+', **{'分界点(美元)': '500'}),
            dict(_blank('档位阶梯'), 行ID='G0000002', 产业='穿戴', 档位='<200 / 200+', **{'分界点(美元)': '200'}),
        ]
        # 故意写入含 12 列（带旧 默认主品·*）的国家默认平台.csv
        os.makedirs(os.path.join(self.dir, 'tables'), exist_ok=True)
        legacy_cols = ['行ID', '国家编码', '国家名', '区域', '币种', '默认平台', '默认主品·手机', '默认主品·穿戴']
        legacy_countries = [
            {'行ID': 'C0000001', '国家编码': 'AE', '国家名': '阿联酋', '区域': '中东非', '币种': 'AED', '默认平台': 'SHARAFDG', '默认主品·手机': 'Pura 90s Pro', '默认主品·穿戴': 'Watch GT 7'},
            {'行ID': 'C0000002', '国家编码': 'SA', '国家名': '沙特', '区域': '中东非', '币种': 'SAR', '默认平台': 'Jarir', '默认主品·手机': 'Pura 80 Pro', '默认主品·穿戴': ''},
        ]
        T.write_table(T.table_path(self.dir, '国家默认平台'), legacy_cols, legacy_countries)
        for name, rows in {
            '价格主表': price, '产品树': tree, '对标表': bench, '大促表': [],
            '档位阶梯': ladder, '时间匹配': timet, '销量表': [], '链接运营表': [],
            '对比品牌配置': brand_order, '补采任务': [],
        }.items():
            T.save_table(self.dir, name, T.TABLES[name]['columns'], rows)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_init_dedup_reopt_backfill_defaults_and_idempotency(self):
        summary1 = INIT.run_init(self.dir)
        # 1. 备份落盘且原国家默认平台 12 列完整保留在备份里
        bdir = summary1['backup_dir']
        self.assertTrue(os.path.isfile(os.path.join(bdir, '对标表.csv')))
        self.assertTrue(os.path.isfile(os.path.join(bdir, '国家默认平台.csv')))
        b_cols, _ = T.read_table(os.path.join(bdir, '国家默认平台.csv'))
        self.assertIn('默认主品·手机', b_cols)

        # 2. 国家默认平台已清理成 6 列
        c_cols, c_rows = T.read_table(T.table_path(self.dir, '国家默认平台'))
        self.assertEqual(c_cols, ['行ID', '国家编码', '国家名', '区域', '币种', '默认平台'])
        self.assertEqual(len(c_rows), 2)

        # 3. 对标表去重 + 规格重优 + 跨代补齐 + 按品牌顺位排序
        _, new_bench = T.load_table(self.dir, '对标表')
        # AE Pura 90s Pro：SAMSUNG 去重保留 Galaxy S26 且升级成 12+256GB，APPLE 排位 1、SAMSUNG 排位 2
        pura90 = [r for r in new_bench if r['国家'] == 'AE' and r['主型号'] == 'Pura 90s Pro']
        self.assertEqual(
            [(r['对标次序'], r['竞品品牌'], r['竞品型号'], r['竞品配置1']) for r in pura90],
            [('1', 'APPLE', 'iPhone 18 Pro', '256GB'), ('2', 'SAMSUNG', 'Galaxy S26', '12+256GB')],
        )
        # AE Watch GT 7 46mm：规格重优从 42mm → 46mm
        gt7 = [r for r in new_bench if r['国家'] == 'AE' and r['主型号'] == 'Watch GT 7']
        self.assertEqual(gt7[0]['竞品配置1'], '46mm')

        # AE Pura 80 Pro (12+512GB)：跨代从 Pura 90s Pro 补齐，iPhone 18 Pro 退 1 代到 iPhone 17 Pro 512GB，SAMSUNG Galaxy S26 12+512GB
        pura80_ae = [r for r in new_bench if r['国家'] == 'AE' and r['主型号'] == 'Pura 80 Pro']
        self.assertEqual(
            [(r['竞品品牌'], r['竞品型号'], r['竞品配置1']) for r in pura80_ae],
            [('APPLE', 'iPhone 17 Pro', '512GB'), ('SAMSUNG', 'Galaxy S26', '12+512GB')],
        )
        # AE Watch GT 6 (46mm)：跨代从 Watch GT 7 补齐
        gt6_ae = [r for r in new_bench if r['国家'] == 'AE' and r['主型号'] == 'Watch GT 6']
        self.assertEqual((gt6_ae[0]['竞品品牌'], gt6_ae[0]['竞品型号'], gt6_ae[0]['竞品配置1']),
                         ('APPLE', 'Watch SERIES 11', '46mm'))
        # SA Pura 80 Pro：跨国共识补齐
        pura80_sa = [r for r in new_bench if r['国家'] == 'SA' and r['主型号'] == 'Pura 80 Pro']
        self.assertEqual(
            [(r['竞品品牌'], r['竞品型号'], r['竞品配置1']) for r in pura80_sa],
            [('APPLE', 'iPhone 17 Pro', '512GB'), ('SAMSUNG', 'Galaxy S26', '12+512GB')],
        )

        # 4. 国家产业默认呈现：AE 手机 Mate(组序1) > Pura(组序2)；SA 仅取默认平台 Jarir 上的 Pura 80 Pro
        _, pres = T.load_table(self.dir, '国家产业默认呈现')
        ae_phone = [r for r in pres if r['国家编码'] == 'AE' and r['产业'] == '手机']
        self.assertEqual(
            [(r['组序'], r['主型号'], r['主配置1'], r['默认竞品']) for r in ae_phone],
            [
                ('1', 'Mate X7', '16+512GB', ''),
                ('2', 'Pura 90s Pro', '12+256GB', 'APPLE|iPhone 18 Pro|256GB;SAMSUNG|Galaxy S26|12+256GB'),
            ],
        )
        sa_phone = [r for r in pres if r['国家编码'] == 'SA' and r['产业'] == '手机']
        self.assertEqual(
            [(r['组序'], r['主型号'], r['主配置1'], r['默认竞品']) for r in sa_phone],
            [('1', 'Pura 80 Pro', '12+512GB', 'APPLE|iPhone 17 Pro|512GB;SAMSUNG|Galaxy S26|12+512GB')],
        )
        self.assertEqual(summary1['pack_meta']['unresolvedBenchmark'], 0)
        self.assertEqual(summary1['pack_meta']['unresolvedDefaultPresentation'], 0)

        # 5. 幂等性：再次执行字节级一致，补齐数为 0
        snap = {}
        for name in ('对标表', '国家产业默认呈现', '国家默认平台'):
            with open(T.table_path(self.dir, name), 'rb') as f:
                snap[name] = f.read()
        summary2 = INIT.run_init(self.dir)
        self.assertEqual(summary2['bench']['backfilled_rows'], 0)
        self.assertEqual(summary2['bench']['spec_reoptimized'], 0)
        for name, expected_bytes in snap.items():
            with open(T.table_path(self.dir, name), 'rb') as f:
                self.assertEqual(f.read(), expected_bytes, name)


if __name__ == '__main__':
    unittest.main()
