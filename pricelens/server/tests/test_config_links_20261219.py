"""五列配置跨表兼容、采前链接导入与采后映射回归。仅操作临时数据目录。"""
import csv
import io
import json
import zipfile
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE), str(HERE.parents[2] / 'tools' / 'raw-cleaner')]

import ops_workbench as ops
import pack_builder
import raw_cleaner
import spec_governance as gov
import storage
import tables as T
import validate as V
import xlsx_io
from store import Store, sync_links_from_prices
from test_data_service import TempDataTest
from test_ops_workbench_20261217 import _make_multi_sheet_xlsx


def config(row):
    return tuple(row.get(key, '') for key in T.CONFIG_COLS)


class FiveSlotTest(unittest.TestCase):
    def test_old_slots_and_aliases(self):
        self.assertEqual(config(T.migrate_config_row(
            dict(产业='穿戴', 配置1='42mm', 网络制式='LTE', 材质='钛', 配置5='Gold')
        )), ('42mm', 'LTE', '钛', '', 'Gold'))
        self.assertEqual(config(T.migrate_config_row(
            dict(产业='平板', 配置2='柔光屏', 配置3='WiFi', 配置5='White')
        )), ('', 'WiFi', '柔光屏', '', 'White'))
        self.assertEqual(config(T.migrate_config_row(
            dict(产业='手机', 配置3='5G')
        )), ('', '5G', '', '', ''))
        self.assertEqual(config(T.migrate_config_row(
            dict(产业='PC', 配置1='Core / GPU', 配置2='16+512GB'), legacy_pc=True
        )), ('16+512GB', 'Core / GPU', '', '', ''))
        self.assertEqual(gov.normalize_spec_tuple(['42mm', '', '', '', 'LTE', 'titanium'], '穿戴'),
                         ('42mm', 'LTE', 'titanium', '', ''))
        self.assertEqual(T.migrate_config_row({'配置5': 'Blue'}), {'配置5': 'Blue'})
        self.assertEqual(T.migrate_config_row(dict(产业='PC', 配置1='16+512GB'), legacy_pc=True),
                         dict(产业='PC', 配置1='16+512GB'))

    def test_conflicts_not_overwritten(self):
        for row in [dict(产业='手机', 配置2='4G', 网络制式='5G'),
                    dict(产业='平板', 配置2='WiFi', 配置3='蜂窝'),
                    dict(产业='穿戴', 配置3='钛', 配置4='陶瓷')]:
            with self.assertRaisesRegex(ValueError, '冲突'):
                T.migrate_config_row(row)
        with self.assertRaisesRegex(ValueError, '预留'):
            ops._extract_post_slots('手机', {'配置4': 'Gold'})
        with self.assertRaisesRegex(ValueError, '网络'):
            ops._extract_post_slots('手机', {'配置1': '5G'})

    def test_parser_agreement_network_and_storage(self):
        for ind, spec, expected in [
            ('手机', '5G / 12GB + 1TB', ('12+1TB', '5G')),
            ('手机', '4G', ('', '4G')),
            ('手机', '4GB+128GB', ('4+128GB', '')),
            ('手机', '5G + 128GB', ('128GB', '5G')),
            ('手机', '5G 12GB RAM + 512GB ROM', ('12+512GB', '5G')),
            ('手机', 'ROM 256GB+RAM 8GB', ('8+256GB', '')),
            ('平板', 'WiFi / 4GB / 128GB', ('4+128GB', 'WiFi')),
            ('平板', '12.1"/5G/6+128 GB', ('6+128GB', '蜂窝')),
        ]:
            with self.subTest(spec=spec):
                self.assertEqual(config(ops.parse_sku_into_slots(ind, spec))[:2], expected)
                self.assertEqual(config(raw_cleaner.parse_spec_generic(spec, ind))[:2], expected)

    def test_special_color_distinct_from_candidate_color(self):
        row = {'sku': '5G 8+256GB', '颜色': 'Black'}
        self.assertEqual(config(ops._extract_post_slots('手机', row)), ('8+256GB', '5G', '', '', ''))
        row['特殊颜色'] = 'Gold'
        self.assertEqual(config(ops._extract_post_slots('手机', row)), ('8+256GB', '5G', '', '', 'Gold'))
        row.update(配置1='256GB', 配置2='', 配置5='', 特殊颜色='')
        self.assertEqual(config(ops._extract_post_slots('手机', row)), ('256GB', '', '', '', ''))
        self.assertEqual(config(ops._extract_post_slots('音频', {'颜色': 'Gold'})), ('', '', '', '', 'Gold'))

    def test_manual_mapping_and_sales_pack(self):
        data = ('产业,品牌,原始型号,原始型号规格,配置1,配置2,配置3,配置4,配置5,颜色\n'
                '手机,APPLE,Test,256GB Gold,256GB,5G,,,Gold,Black\n')
        mapping = raw_cleaner.parse_confirmation_mapping(data.encode())
        match = next(iter(mapping['specMap'].values()))
        self.assertEqual((match['config5'], match['color']), ('Gold', 'Black'))
        self.assertNotIn('config4', match)
        with self.assertRaisesRegex(ValueError, '冲突'):
            raw_cleaner.parse_confirmation_mapping(data.replace('配置3', '网络制式').replace('5G,,,', '5G,4G,,').encode())
        idx = SimpleNamespace(model_ids={('手机', 'APPLE', 'Test'): 'm'})
        sold = dict(国家='SA', 产业='手机', 品牌='APPLE', 型号='Test', 周='2026W49', 销量='3', 配置1='256GB')
        sales = pack_builder.build_sales([sold, dict(sold, 配置5='Gold')], idx)['sales']
        packed = pack_builder.columnar_sales(sales)
        a, b = packed['rows']
        self.assertEqual((len(a), len(b)), (8, 10))
        self.assertEqual(a, b[:8])
        self.assertEqual([packed['dict']['cat'][i] for i in b[8:]], ['', 'Gold'])

    def test_offline_cleaning_pack_has_all_five_fields(self):
        product = dict(产业='穿戴', 品牌='Example', 型号='A', 配置1='42mm', 配置2='LTE', 配置3='钛', 配置5='Gold')
        payload = raw_cleaner.build_agent_cleaning_pack_zip({}, {'产品树': [product]})
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            text = archive.read('03-现网产品树参考.csv').decode('utf-8-sig')
        saved, = csv.DictReader(io.StringIO(text))
        self.assertEqual(config(saved), ('42mm', 'LTE', '钛', '', 'Gold'))

    def test_manual_link_collisions_require_review(self):
        row = dict(链接来源='人工', 链接='https://example.org/1')
        with self.assertRaisesRegex(ValueError, '请核对'):
            T.preferred_merged_link(row, dict(row, 链接='https://example.org/2'))
        with self.assertRaisesRegex(ValueError, '请核对'):
            T.preferred_merged_link(row, dict(row, 销售状态='该渠道不售'))
        self.assertIs(T.preferred_merged_link(dict(row, 链接来源='自动'), row), row)

    def test_industry_is_part_of_link_and_price_sync(self):
        base = dict(国家='SA', 平台='Amazon', 品牌='Example', 型号='X', 配置5='Gold',
                    周='2026W50', 平台成交价='100')
        rows = [dict(base, 产业=i, 链接=f'https://example.org/{n}') for n, i in enumerate(('音频', 'IoT'))]
        self.assertNotEqual(*(T.row_key_of('链接运营表', r) for r in rows))
        links, _ = sync_links_from_prices(rows, [])
        self.assertEqual({(r['产业'], r['链接']) for r in links}, {(r['产业'], r['链接']) for r in rows})
        manual = dict(links[0], 产业='', 链接来源='人工')
        links, _ = sync_links_from_prices(rows[:1], [manual])
        self.assertEqual(len(links), 1)
        self.assertEqual(links[0]['链接来源'], '人工')

    def test_preserve_source_key_of_an_existing_batch(self):
        row = dict(行ID='L0000001', 国家='SA', 产业='音频', 平台='Amazon', 品牌='Example', 型号='Y', 配置5='Gold')
        doc = ops._fresh_target_identity_for_links([row])
        target = next(iter(doc['targets'].values()))
        old = target['source_row_key'].rsplit('\x1f', 1)[0]
        target['source_row_key'] = old
        ops._sync_target_identities_for_rows(doc, [row], [('SA', '音频')])
        self.assertEqual(target['source_row_key'], old)
        self.assertEqual(len(doc['targets']), 1)

class LinkImportTest(TempDataTest):
    def setUp(self):
        super().setUp()
        self.store = Store(self.dir, storage=storage.CsvStorage(self.dir))

    def load(self, raw, **kwargs):
        return ops.import_pre_links_workbook(self.store, raw.encode() if isinstance(raw, str) else raw, 'SA', **kwargs)

    def selected(self):
        return [r for r in self.store.tables['链接运营表'] if r.get('品牌') == 'Example']

    def test_wide_columns_gaps_and_country_export(self):
        header = ['品牌', '型号', *T.CONFIG_COLS, 'Amazon']
        row = ['Example', 'Test', '256GB', '5G', '', '', 'Gold', 'https://example.org/1']
        data = _make_multi_sheet_xlsx([('手机', header, [row, row])])
        result = self.load(data)
        self.assertEqual((result['imported'], result['duplicates']), (1, 1))
        self.assertEqual(config(self.selected()[0]), tuple(row[2:7]))
        self.assertEqual(self.selected()[0]['平台'], 'Amazon')
        book = ops.export_pre_links_xlsx(self.store, 'SA', '手机')
        cols, _, _ = xlsx_io.read_xlsx_rows(book, '手机')
        self.assertEqual(cols[2:7], list(T.CONFIG_COLS))
        self.assertNotIn('选款', cols)
        self.assertNotIn('链接序号', cols)
        _, mapping, _ = xlsx_io.read_xlsx_rows(book, '_采集目标映射')
        keys = [json.loads(r['完整键']) for _, r in mapping]
        self.assertEqual([k['c5'] for k in keys if k['brand'] == 'Example'], ['Gold'])
        with self.assertRaisesRegex(ValueError, '不一致'):
            ops.import_pre_links_workbook(self.store, book, 'RU')
        self.load(book)
        self.assertEqual([config(r) for r in self.selected()], [tuple(row[2:7])])

    def test_preserve_paused_url_and_omit_from_snapshot(self):
        self.load('国家,产业,品牌,型号,配置5,平台,店铺,链接,备注\n'
                  'SA,音频,Example,Audio,Gold,Amazon,1P,https://example.org/old,留存\n')
        self.load('产业,品牌,型号,配置5,Amazon\n音频,Example,Audio,Gold,无售\n')
        row, = self.selected()
        self.assertEqual([row[k] for k in ('链接', '销售状态', '店铺', '备注', '链接来源')],
                         ['https://example.org/old', T.LINK_SALES_NA, '1P', '留存', '人工'])
        book = ops.export_pre_links_xlsx(self.store, 'SA', '音频')
        _, mapping, _ = xlsx_io.read_xlsx_rows(book, '_采集目标映射')
        self.assertFalse(any('Example' in r['完整键'] for _, r in mapping))
        self.load(book)
        self.assertEqual(self.selected()[0]['链接'], 'https://example.org/old')
        self.assertEqual(config(self.selected()[0]), ('', '', '', '', 'Gold'))

    def test_only_new_source_with_link_is_active(self):
        data = _make_multi_sheet_xlsx([('手机', ['品牌', '型号', '型号规格', 'Amazon', '来源', '原表位置'], [
            ['Example', 'A', '8+256GB', 'https://example.org/old', '一国一表', 'A4'],
            ['Example', 'A', '8+256GB', 'https://example.org/new', '分国家清单', 'A5'],
            ['Example', 'B', '8+128GB', '', '分国家清单', 'A6'],
            ['Example', 'C', '8+128GB', '国家不需要', '分国家清单', 'A7'],
            ['Example', 'D', '8+128GB', 'DNE', '分国家清单', 'A8'],
        ])])
        result = self.load(data)
        self.assertEqual([result[k] for k in ('imported', 'skippedBlank', 'skippedHistorical')], [1, 1, 1])
        self.assertEqual([r['原值'] for r in result['issues']], ['国家不需要', 'DNE'])
        self.assertEqual([r['链接'] for r in self.selected()], ['https://example.org/new'])

    def test_replace_aborts_conflicts_before_writing(self):
        csv = ('国家,产业,品牌,型号,配置1,平台,链接\n'
               'SA,手机,Example,X,8+256GB,Amazon,https://example.org/X1\n'
               'SA,手机,Example,X,8+256G,Amazon,https://example.org/X2\n'
               'SA,手机,Example,Y,8+256GB,Amazon,https://example.org/Y\n')
        with self.assertRaisesRegex(ValueError, '未覆盖'):
            self.load(csv, mode='replace')
        self.assertFalse(self.selected())
        result = self.load(csv)
        self.assertEqual((result['skippedConflicts'], len(result['issues'])), (1, 2))
        self.assertEqual([r['型号'] for r in self.selected()], ['Y'])
        with self.assertRaisesRegex(ValueError, '不一致'):
            self.load(csv.replace('SA,手机', 'RU,手机'))
        with self.assertRaisesRegex(ValueError, '列数'):
            self.load(csv + 'SA,手机,Example,broken\n')
        self.assertEqual(len(self.selected()), 1)

    def test_tablet_sizes_and_screen_finish(self):
        self.store.tables['产品树'].extend([dict(产业='平板', 品牌='Example', 型号=f"Pad {i}'") for i in (11, 13)])
        result = self.load('产业,品牌,型号,型号规格,Amazon\n'
                           "平板,Example,Pad,11' / WiFi / 8+256GB / PaperMatte,https://example.org/11\n"
                           "平板,Example,Pad,13' / WiFi / 8+256GB / PaperMatte,https://example.org/13\n"
                           '平板,Example,Pad,WiFi / 8+256GB,https://example.org/unsized\n')
        self.assertEqual(result['imported'], 2)
        self.assertIn('尺寸', result['issues'][0]['原因'])
        self.assertEqual({r['型号'] for r in self.selected()}, {"Pad 11'", "Pad 13'"})
        self.assertEqual({config(r) for r in self.selected()}, {('8+256GB', 'WiFi', '柔光屏', '', '')})

    def test_country_template_lookup_focus_and_backup_address(self):
        def sheet(name, header, rows):
            w = len(header)
            return (name, list('ABCDEFGH')[:w], [[''] * w] * 5 + [header] + rows)
        data = _make_multi_sheet_xlsx([
            ('目录', ['国家'], [['沙特']]),
            sheet('公共产品树', ['产品编号', '品类', '品牌', '型号', '关注规格'], [
                ['P1', '手机', 'Example', 'X', '16+512GB / Dawn Gold'],
                ['P2', '手机', 'Example', 'Y', '256GB'],
                ['P3', '手机', 'Example', 'Z', '512GB'],
            ]),
            sheet('沙特', ['产品编号', '国家关注', '型号', 'Amazon 状态', 'Amazon 网址',
                         'Amazon 备选 状态', 'Amazon 备选 网址'], [
                ['P1', '关注', '公式旧缓存', '在售', 'https://example.org/1', '在售', 'https://example.org/2'],
                ['P2', '待确认', 'Y', '在售', 'https://example.org/3', '', ''],
                ['P3', '关注', 'Z', '未核实', 'https://example.org/4', '', ''],
            ]),
            sheet('俄罗斯', ['产品编号', '国家关注', 'Amazon 状态', 'Amazon 网址'],
                  [['P1', '关注', '在售', 'https://example.org/other']]),
        ])
        with self.assertRaisesRegex(ValueError, '增量'):
            self.load(data, mode='replace')
        result = self.load(data)
        row, = self.selected()
        self.assertEqual((row['型号'], row['平台'], row['链接']), ('X', 'Amazon', 'https://example.org/1'))
        self.assertEqual(config(row), ('16+512GB', '', '', '', 'Dawn Gold'))
        self.assertEqual(result['issues'][0]['原值'], 'https://example.org/2')
        self.assertIn('备选', result['issues'][0]['原因'])
        again = self.load(data)
        self.assertEqual((again['imported'], again['unchanged'], len(again['issues'])), (0, 1, 1))

    def test_import_counts_only_rows_actually_written(self):
        header = '国家,产业,平台,品牌,型号,配置1,配置2,配置5,链接,备注\n'
        first = 'SA,手机,Amazon,Example,X,8+128GB,5G,Gold,https://example.org/x,备注\n'
        second = 'SA,手机,Amazon,Example,Y,8+128GB,4G,,https://example.org/y,备注\n'
        base = self.load(header + first + second)
        self.assertEqual((base['imported'], base['unchanged']), (2, 0))
        again = self.load(header + first + second + first)
        self.assertEqual((again['imported'], again['unchanged'], again['duplicates']), (0, 2, 1))
        self.assertEqual(base['tablesVersion'], again['tablesVersion'])
        changed = first.replace('备注', '已核实')
        note = self.load(header + changed + second)
        self.assertEqual((note['imported'], note['unchanged']), (1, 1))
        address = self.load(header + changed + second.replace('/y,', '/y2,'))
        self.assertEqual((address['imported'], address['unchanged']), (1, 1))
        rows = {r['型号']: r for r in self.selected()}
        self.assertEqual((rows['X']['备注'], rows['Y']['链接']), ('已核实', 'https://example.org/y2'))
        replaced = self.load(header + changed, mode='replace')
        self.assertEqual((replaced['imported'], replaced['unchanged']), (0, 1))
        self.assertGreaterEqual(replaced['deleted'], 1)
        self.assertEqual([r['型号'] for r in self.selected()], ['X'])

    @staticmethod
    def template(specs, cells):
        def sheet(name, header, rows):
            return (name, list('ABCDEFGH')[:len(header)], [[''] * len(header)] * 5 + [header] + rows)
        return _make_multi_sheet_xlsx([
            ('目录', ['国家'], [['沙特']]),
            sheet('公共产品树', ['产品编号', '品类', '品牌', '型号', '关注规格'], specs),
            sheet('沙特', ['产品编号', '国家关注', 'Amazon 状态', 'Amazon 网址', '原编号',
                         '原表提示（导入时）', 'Jarir 状态', 'Jarir 网址'], cells),
        ])

    def test_maintenance_id_and_channel_decisions_do_not_transfer_urls(self):
        specs = [[f'P{i}', '音频', 'Example', f'Buds {i}', '按型号'] for i in range(1, 8)]
        cells = [
            ['P1', '关注', '在售', 'https://example.org/old', 'P9', '', '', ''],
            ['P2', '关注', '暂停', 'https://example.org/2', 'P2', '', '', ''],
            ['P3', '关注', '缺货', 'https://example.org/3', 'P3', '', '', ''],
            ['P4', '关注', '不采', '', 'P4', '', '', ''],
            ['P5', '不关注', '在售', 'https://example.org/5', 'P5', '', '', ''],
            ['P6', '待确认', '未核实', 'https://example.org/6', 'P6', '', '', ''],
            ['P7', '关注', '在售', 'https://example.org/7', '', '', '', ''],
        ]
        ans = self.load(self.template(specs, cells))
        self.assertEqual((ans['imported'], ans['skippedFocus']), (1, 1))
        self.assertEqual([r['型号'] for r in self.selected()], ['Buds 7'])
        self.assertEqual({r['产品编号'] for r in ans['issues']}, {'P1', 'P2', 'P3', 'P4', 'P5'})
        self.assertTrue(any('原编号' in i['原因'] for i in ans['issues']))
        only = self.load(self.template(specs, cells[:1]))
        self.assertEqual((only['imported'], len(only['issues'])), (0, 1))

    def test_maintenance_model_spacing_requires_one_compatible_row(self):
        self.load('产业,平台,品牌,型号,配置1,配置2,配置5,链接\n'
                  '穿戴,Amazon,Example,Watch 8,42mm,LTE,,https://example.org/8\n'
                  '穿戴,Amazon,Example,Watch 8,44mm,LTE,,https://example.org/8\n'
                  '穿戴,Amazon,Example,Watch 9,44mm,LTE,,https://example.org/9\n'
                  '穿戴,Amazon,Example,Watch9,44mm,LTE,,https://example.org/9a\n')
        specs = [['P1', '穿戴', 'Example', 'WATCH8', '42mm LTE'],
                 ['P2', '穿戴', 'Example', 'Watch9', '44mm LTE'],
                 ['P3', '穿戴', 'Example', 'Watch 8 Classic', '42mm LTE'],
                 ['P4', '穿戴', 'Example', 'Watch 8', '44mm Bluetooth']]
        data = self.template(specs, [
            ['P1', '关注', '在售', 'https://example.org/8', 'P1', '', '', ''],
            ['P2', '关注', '在售', 'https://example.org/9', 'P2', '', '', ''],
            ['P3', '关注', '在售', 'https://example.org/8', 'P3', '', '', ''],
            ['P4', '关注', '在售', 'https://example.org/8', 'P4', '', '', ''],
        ])
        ans = self.load(data)
        self.assertEqual((ans['imported'], ans['unchanged']), (1, 1))
        self.assertEqual({r['产品编号'] for r in ans['issues']}, {'P2', 'P3'})
        self.assertEqual(len(self.selected()), 5)
        self.assertTrue(any(row['型号'] == 'Watch 8' and row['配置2'] == '蓝牙' for row in self.selected()))
        self.assertFalse(any(row['型号'] == 'WATCH8' for row in self.selected()))
        self.assertEqual(self.load(data)['imported'], 0)

    def test_maintenance_original_warning_protects_only_its_channel(self):
        self.load('产业,平台,品牌,型号,配置1,链接\n'
                  '手机,Amazon,Example,Red,8+128GB,https://example.org/stored\n'
                  '手机,Jarir,Example,Red,8+128GB,https://example.org/before\n'
                  '手机,Amazon,Example,Blue,8+128GB,https://example.org/review\n')
        existing = next(r for r in self.selected() if r['型号'] == 'Red' and r['平台'] == 'Amazon')
        existing['链接'] = ''
        data = self.template([['A', '手机', 'Example', 'Red', '8+128GB'], ['B', '手机', 'Example', 'Blue', '8+128GB']], [
            ['A', '关注', '在售', 'https://example.org/paused', 'A', 'Amazon · 历史停用', '在售', 'https://example.org/next'],
            ['B', '关注', '在售', 'https://example.org/different', 'B', 'Jarir · 缺货待核，Amazon · 核对规格', '', ''],
        ])
        ans = self.load(data)
        self.assertEqual((ans['imported'], len(ans['issues'])), (1, 2))
        self.assertEqual({r['平台'] for r in ans['issues']}, {'Amazon'})
        self.assertEqual({r['链接'] for r in self.selected()}, {'', 'https://example.org/review', 'https://example.org/next'})
        self.assertEqual(self.load(data)['imported'], 0)

    def test_maintenance_shared_page_and_refined_size_import_in_one_pass(self):
        # 旧行先补齐英寸，同页的另一容量不能等第二次导入才被识别。
        self.load('产业,平台,品牌,型号,配置1,配置2,链接\n'
                  '平板,Amazon,Example,Pad 2,8+256GB,蜂窝,https://example.org/both\n')
        previous = self.selected()[0]['行ID']
        specs = [['P1', '平板', 'Example', 'Pad 2', '11" / LTE / 4+128GB'],
                 ['P2', '平板', 'Example', 'Pad 2', '11" / LTE / 8+256GB']]
        book = self.template(specs, [[code, '关注', '在售', 'https://example.org/both', code, '', '', '']
                                     for code in ('P1', 'P2')])
        first = self.load(book)
        self.assertEqual((first['imported'], first['refined'], len(first['issues'])), (2, 1, 0))
        self.assertEqual({r['配置1'] for r in self.selected()}, {'8+256GB', '4+128GB'})
        self.assertEqual([r['行ID'] for r in self.selected() if r['配置1'] == '8+256GB'], [previous])
        second = self.load(book)
        self.assertEqual((second['imported'], second['unchanged'], len(second['issues'])), (0, 2, 0))

    def test_reserved_slot_rejected_in_tables(self):
        cats = V.build_catalogs(self.store.tables)
        bad = dict(产业='手机', 国家='SA', 平台='Amazon', 品牌='Example', 型号='X', 配置4='Blue')
        for name in ('链接运营表', '产品树', '销量表', '采后确认表'):
            self.assertTrue(any('预留' in reason for reason in V.validate_simple_row(name, bad, 2, cats, {}, {})['reasons']))

    def test_historical_replay_refines_only_unique_same_page_and_keeps_ids(self):
        # 同址同时出现时，国家、平台、型号、网络、颜色必须全部一致。
        self.load('产业,品牌,型号,配置1,配置2,平台,链接,店铺,备注\n'
                  '平板,Example,Pad,5GB,蜂窝,Amazon,https://example.org/t,1P,原记录\n'
                  '手机,Example,O,8GB,,Amazon,https://example.org/o,3P,保留\n'
                  '手机,Example,P,256GB,,Amazon,https://example.org/current,,人工网址\n')
        old = {r['型号']: r['行ID'] for r in self.selected()}
        book = _make_multi_sheet_xlsx([
            ('平板', ['品牌', '型号', '型号规格', 'Amazon', '来源'], [
                ['Example', 'Pad', "12.1'/5G/6+128 GB", 'https://example.org/t', '分国家清单']]),
            ('手机', ['品牌', '型号', '型号规格', 'Amazon', '来源'], [
                ['Example', 'O', '8GB+128GB', 'https://example.org/o', '分国家清单'],
                ['Example', 'P', '256GB', 'https://example.org/old', '分国家清单'],
                ['Example', 'New', '256GB', 'https://example.org/new', '分国家清单']]),
        ])
        first = self.load(book)
        self.assertEqual((first['imported'], first['refined'], len(first['issues'])), (3, 2, 1))
        current = {r['行ID']: r for r in self.selected()}
        self.assertEqual(len(current), 4)
        self.assertEqual(current[old['P']]['链接'], 'https://example.org/current')
        self.assertEqual(first['issues'][0]['原行ID'], old['P'])
        self.assertEqual(current[old['O']]['配置1'], '8+128GB')
        self.assertEqual(current[old['O']]['店铺'], '3P')
        pad = current[old['Pad']]
        self.assertEqual((pad['型号'], pad['配置1'], pad['配置2'], pad['备注']), ("Pad 12.1'", '6+128GB', '蜂窝', '原记录'))
        second = self.load(book)
        self.assertEqual((second['imported'], second['unchanged'], len(second['issues'])), (0, 3, 1))
        self.assertEqual(second['summary']['unchanged'], second['unchanged'])
        self.assertEqual(current, {r['行ID']: r for r in self.selected()})

    def test_ambiguous_coarse_row_not_cloned_or_reassigned(self):
        self.load('产业,品牌,型号,配置1,平台,链接\n手机,Example,A,8GB,Amazon,https://example.org/a\n')
        old = self.selected()
        data = ('产业,品牌,型号,型号规格,Amazon,来源\n'
                '手机,Example,A,8+128GB,https://example.org/a,分国家清单\n'
                '手机,Example,A,8+256GB,https://example.org/a,分国家清单\n')
        result = self.load(data)
        self.assertEqual((result['imported'], len(result['issues'])), (0, 2))
        self.assertEqual(self.selected(), old)

    def test_cleared_or_paused_url_not_reactivated_by_historical_file(self):
        self.load('产业,品牌,型号,配置1,平台,链接\n手机,Example,A,256GB,Amazon,https://example.org/a\n')
        row = self.selected()[0]
        self.store.apply('链接运营表', [(2, dict(row, 链接=''))], reason='人工清空测试')
        data = '产业,品牌,型号,型号规格,Amazon,来源\n手机,Example,A,256GB,https://example.org/a,分国家清单\n'
        self.assertEqual(self.load(data)['imported'], 0)
        self.assertFalse(self.selected()[0]['链接'])
        self.store.apply('链接运营表', [(2, dict(row, 销售状态=T.LINK_SALES_NA))], reason='标为不售')
        self.assertEqual(self.load(data)['imported'], 0)
        self.assertEqual(self.selected()[0]['销售状态'], T.LINK_SALES_NA)

    def test_never_import_legacy_only_sheet_or_choose_between_url_columns(self):
        with self.assertRaisesRegex(ValueError, '未识别到'):
            self.load('产业,品牌,型号,Amazon,来源\n手机,Example,X,https://example.org/1,一国一表\n')
        result = self.load('产业,品牌,型号,平台,商品链接,链接\n'
                           '手机,Example,X,Amazon,https://example.org/X1,https://example.org/X2\n')
        self.assertEqual(result['imported'], 0)
        self.assertIn('X1', result['issues'][0]['原值'])
        self.assertIn('X2', result['issues'][0]['原值'])
        self.assertFalse(self.selected())
