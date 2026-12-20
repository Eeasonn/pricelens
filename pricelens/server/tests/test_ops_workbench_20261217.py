"""国家运营工作台（产品与链接 + 采后确认 + 提议审核）端到端后端测试（2026-12-17）。"""
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from http.server import ThreadingHTTPServer
from threading import Thread
from unittest import mock
from xml.sax.saxutils import escape

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)

import analytics  # noqa: E402
import auth  # noqa: E402
import ops_workbench  # noqa: E402
import server as S  # noqa: E402
import storage as ST  # noqa: E402
import tables as T  # noqa: E402
import xlsx_io  # noqa: E402
from store import Store, VersionConflict, WriteFailed, WriteRejected  # noqa: E402
from test_data_service import write_fixture  # noqa: E402


def _make_multi_sheet_xlsx(sheets):
    """纯标准库构建多页签最小合规 xlsx，供爬虫 final 表与一国一表导入测试使用。"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as zf:
        ct_overrides = []
        wb_sheets = []
        wb_rels = []
        for idx, (name, cols, rows) in enumerate(sheets, start=1):
            ct_overrides.append(
                f'<Override PartName="/xl/worksheets/sheet{idx}.xml" '
                f'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            )
            wb_sheets.append(f'<sheet name="{escape(name)}" sheetId="{idx}" r:id="rId{idx}"/>')
            wb_rels.append(
                f'<Relationship Id="rId{idx}" '
                f'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
                f'Target="worksheets/sheet{idx}.xml"/>'
            )
            xml_rows = []
            all_lines = [cols] + [[r.get(c, '') if isinstance(r, dict) else r[i] for i, c in enumerate(cols)] for r in rows]
            for r_no, vals in enumerate(all_lines, start=1):
                cells = []
                for c_idx, val in enumerate(vals):
                    col_letter = ''
                    n = c_idx + 1
                    while n > 0:
                        n, rem = divmod(n - 1, 26)
                        col_letter = chr(65 + rem) + col_letter
                    s = '' if val is None else str(val)
                    cells.append(f'<c r="{col_letter}{r_no}" t="inlineStr"><is><t>{escape(s)}</t></is></c>')
                xml_rows.append(f'<row r="{r_no}">{"".join(cells)}</row>')
            sheet_xml = (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                f'<sheetData>{"".join(xml_rows)}</sheetData></worksheet>'
            )
            zf.writestr(f'xl/worksheets/sheet{idx}.xml', sheet_xml.encode('utf-8'))

        zf.writestr(
            '[Content_Types].xml',
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                '<Default Extension="xml" ContentType="application/xml"/>'
                '<Override PartName="/xl/workbook.xml" '
                'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                f'{"".join(ct_overrides)}</Types>'
            ).encode('utf-8'),
        )
        zf.writestr(
            '_rels/.rels',
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" '
                'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
                'Target="xl/workbook.xml"/></Relationships>'
            ).encode('utf-8'),
        )
        zf.writestr(
            'xl/workbook.xml',
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                f'<sheets>{"".join(wb_sheets)}</sheets></workbook>'
            ).encode('utf-8'),
        )
        zf.writestr(
            'xl/_rels/workbook.xml.rels',
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                f'{"".join(wb_rels)}</Relationships>'
            ).encode('utf-8'),
        )
    return buf.getvalue()


def _with_hyperlink_formula(raw_bytes, sheet_path, cell_ref, url):
    source = zipfile.ZipFile(io.BytesIO(raw_bytes))
    target = io.BytesIO()
    with source, zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as zf:
        for info in source.infolist():
            data = source.read(info.filename)
            if info.filename == sheet_path:
                text = data.decode('utf-8')
                old = f'<c r="{cell_ref}" t="inlineStr"><is><t>无售</t></is></c>'
                new = f'<c r="{cell_ref}"><f>HYPERLINK(&quot;{escape(url)}&quot;,&quot;无售&quot;)</f><v>无售</v></c>'
                if old not in text:
                    raise AssertionError(f'测试单元格 {cell_ref} 不存在')
                data = text.replace(old, new, 1).encode('utf-8')
            zf.writestr(info, data)
    return target.getvalue()


class OpsWorkbenchUnitTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-ops-test-')
        write_fixture(self.dir)
        self.store = Store(self.dir)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_weekly_collection_uses_previous_iso_week_only_and_full_identity(self):
        from datetime import date
        self.assertEqual(ops_workbench._previous_collection_week(date(2021, 1, 4)), '2020W53')
        self.assertEqual(ops_workbench._previous_collection_week(date(2026, 12, 20)), '2026W50')
        link = dict(行ID='L10', 国家='IT', 产业='手机', 品牌='SAMSUNG', 型号='A17', 平台='Amazon',
                    配置1='8+256GB', 配置2='5G', 链接='https://www.amazon.it/new')
        quote = dict(link, 周='2026W50', 国家编码='IT', 平台='Amazon.it', 币种='EUR', 平台成交价='210',
                     链接='https://www.amazon.it/last-week')
        rows = [quote, dict(quote, 平台成交价='195.5')]
        for other in [dict(周='2026W51'), dict(周='2026W49'), dict(平台='Other'), dict(型号='A17+'),
                      dict(产业='平板'), dict(国家编码='FR'), dict(配置1='8+128GB'), dict(配置2=''),
                      dict(配置3='其他'), dict(配置4='其他'), dict(配置5='Gold')]:
            rows.append(dict(quote, **other, 平台成交价='88', 采信='是'))
        for value in ('0', '-1', 'NaN', 'Infinity', 'broken'):
            rows.append(dict(quote, 平台成交价=value, 采信='是'))
        self.store.tables['价格主表'] = rows

        def quotes(targets):
            return ops_workbench._weekly_quotes_locked(self.store, 'IT', '手机', '2026W50', targets)

        self.assertEqual(quotes([link]), {'L10': {'currency': 'EUR', 'low': '195.5', 'high': '210'}})
        self.assertEqual(quotes([link, dict(link, 行ID='L11')]), {})
        rows[0]['采信'] = '是'
        self.assertEqual(quotes([link])['L10']['low'], '210')
        rows.append(dict(quote, 币种='GBP'))
        self.assertEqual(quotes([link]), {})

    def test_price_names_are_scoped_and_size_fallback_needs_one_size_and_the_same_url(self):
        def get(link, quotes):
            self.store.tables['价格主表'] = quotes
            return ops_workbench._weekly_quotes_locked(
                self.store, 'MY', link['产业'], '2026W50', [link])

        base = dict(行ID='L1', 国家='MY', 国家编码='MY', 产业='手机', 平台='Shopee', 品牌='SAMSUNG',
                    型号='S26+', 配置1='8+256GB', 周='2026W50', 币种='MYR', 平台成交价='500',
                    链接='https://shopee.com.my/item')
        self.assertEqual(get(base, [dict(base, 型号='Galaxy S26 +')])['L1']['low'], '500')
        self.assertFalse(get(base, [dict(base, 型号='Galaxy S26'), dict(base, 型号='Galaxy S26+ 5G')]))
        pad = dict(base, 产业='平板', 型号='Galaxy Tab S10 FE+', 配置2='WiFi')
        sized = dict(pad, 型号="Galaxy Tab S10 FE+ 13.1'")
        self.assertEqual(get(pad, [sized])['L1']['low'], '500')
        for extra in [dict(配置2='蜂窝'), dict(配置1='6+128GB'), dict(型号='Galaxy Tab S10 FE 13.1"'),
                      dict(链接='https://shopee.com.my/other'), dict(链接='')]:
            self.assertFalse(get(pad, [dict(sized, **extra)]))
        self.assertFalse(get(pad, [sized, dict(sized, 型号='Galaxy Tab S10 FE+ 11"')]))
        self.assertFalse(get(dict(pad, 型号='Galaxy Tab S10 FE+ 11"'), [sized]))

    def test_actual_previous_week_outcomes_are_separate_from_open_review_tasks(self):
        row = dict(国家='SA', 产业='手机', 品牌='HUAWEI', 型号='Pura 80', 平台='Noon', 配置1='12+256GB')
        self.store.tables['链接运营表'] = [dict(row, 行ID='L10', 链接='https://www.noon.com/new')]
        self.store.tables['采后确认表'] = [
            dict(row, 行ID='Q12', 周='2026W50', 状态='已处理', 问题类型='缺货'),
            dict(row, 行ID='Q13', 周='2026W51', 状态='待确认', 问题类型='异常价'),
            dict(row, 行ID='Q14', 周='2026W50', 状态='待确认', 问题类型='需换链', 配置1='8+256GB'),
        ]
        with mock.patch.object(ops_workbench, '_previous_collection_week', return_value='2026W50'):
            view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        out = view['rows'][0]
        self.assertEqual(view['collectionWeek'], '2026W50')
        self.assertEqual(out['weekIssues'], ['缺货'])
        self.assertEqual([h['postId'] for h in out['postHints']], ['Q13'])
        self.assertIsNone(out['weekPrice'])

    def test_country_link_book_skips_unchanged_and_protects_other_countries_and_later_edits(self):
        digest = ops_workbench.reconciliation.sheet_digest
        original = 'https://www.noon.com/saudi-en/item?o=23#red'
        changed = 'https://www.noon.com/saudi-en/item?o=99#black'
        config = ['手机', 'HUAWEI', 'Pura 80', '12+256GB']
        ops_workbench.save_pre_links(self.store, {'upserts': [
            dict(cc='SA', industry='手机', platform='Noon', brand='HUAWEI', model='Pura 80',
                 c1='12+256GB', shop='1P', url=original, note='保留备注')
        ]}, operator='editor')

        def book(url, spec_header='关注规格', title='Pura 80', platform='Noon'):
            def grid(name, header, data):
                return name, [name] + [''] * (len(header) - 1), [[''] * len(header), header, data]
            return _make_multi_sheet_xlsx([
                ('目录', ['国家'], [['沙特']]),
                grid('公共产品树', ['产品编号', '品类', '品牌', '型号', spec_header],
                     ['P1234', '手机', 'HUAWEI', title, config[-1]]),
                grid('沙特', ['品类', '产品名称', '规格', '上周采集', platform, '产品编号', '产品校验', '校验·Noon'],
                     ['手机', 'HUAWEI Pura 80', '12+256GB', 'SAR 1999', url, 'P1234',
                      digest('SA', 'P1234', *config), digest('SA', 'P1234', 'Noon', original)]),
                ('马来西亚', ['不读取其他国家'], [['https://other.invalid/ignored']]),
            ])

        def load(payload, mode='merge'):
            return ops_workbench.import_pre_links_workbook(self.store, payload, 'SA', mode=mode)

        def data():
            return [dict(r) for r in self.store.tables['链接运营表']]

        before = data()
        for u in (original, ''):
            answer = load(book(u))
            self.assertTrue(answer['linksOnly'])
            self.assertEqual((answer['imported'], answer['deleted'], answer['issues']), (0, 0, []))
            self.assertEqual(data(), before)
        for bad in [book(changed, spec_header='SKU 规格'), book(changed, title='Pura 90'),
                    book(changed, platform='Other'), book('javascript:alert(1)')]:
            with self.assertRaises(ValueError):
                load(bad)
        with self.assertRaises(ValueError):
            load(book(changed), mode='replace')
        self.assertEqual(load(book(changed))['imported'], 1)
        after = data()
        self.assertEqual(after, [{**r, '链接': changed} if r['链接'] == original else r for r in before])
        again = load(book(changed))
        self.assertEqual((again['imported'], again['unchanged'], again['issues']), (0, 1, []))
        stale = load(book('https://www.noon.com/saudi-en/stale'))
        self.assertEqual(stale['imported'], 0)
        self.assertEqual(len(stale['issues']), 1)
        self.assertNotIn('_基准', stale['issues'][0])
        self.assertEqual(data(), after)

    def _load_url_edits(self, industry, brand, rows):
        digest = ops_workbench.reconciliation.sheet_digest
        products = [['产品编号', '品类', '品牌', '型号', '关注规格']]
        country = [['品类', '产品名称', '规格', '上周采集', 'Noon', '产品编号', '产品校验', '校验·Noon']]
        for i, (model, spec, before, after) in enumerate(rows):
            code = f'P{i:04d}'
            products.append([code, industry, brand, model, spec])
            country.append([industry, brand + ' ' + model, spec, '', after, code,
                            digest('SA', *products[-1]), digest('SA', code, 'Noon', before)])
        book = _make_multi_sheet_xlsx([
            ('公共产品树', ['公共产品树'] + [''] * 4, [[''] * 5, *products]),
            ('SA', ['SA'] + [''] * 7, [[''] * 8, *country]),
        ])
        return ops_workbench.import_pre_links_workbook(self.store, book, 'SA')

    def test_url_edit_accepts_missing_inches_only_with_original_page_and_no_other_size(self):
        old, new = 'https://www.noon.com/tablet', 'https://www.noon.com/new'
        row = dict(dict.fromkeys(T.TABLES['链接运营表']['columns'], ''), 行ID='L21',
                   国家='SA', 产业='平板', 品牌='APPLE', 型号='iPad Pro M5', 配置1='12+256GB',
                   配置2='WiFi', 平台='Noon', 链接=old, 销售状态='在售', 链接来源='人工')
        self.store.tables['链接运营表'] = [row.copy()]
        edit = (row['型号'], '11" / WiFi / 12+256GB', old, new)
        for extra in [old, '', 'https://www.noon.com/other']:
            result = self._load_url_edits('平板', 'APPLE', [edit, (row['型号'], '13" / WiFi / 12+256GB', old, extra)])
            self.assertEqual(result['imported'], 0)
            self.assertTrue(result['issues'])
        self.assertEqual(self.store.tables['链接运营表'], [row])
        for spec in ['11" / 5G / 12+256GB', '11" / WiFi / 12+512GB']:
            result = self._load_url_edits('平板', 'APPLE', [(row['型号'], spec, old, new)])
            self.assertEqual(result['imported'], 0)
        saved = self._load_url_edits('平板', 'APPLE', [edit])
        self.assertEqual((saved['imported'], saved['issues']), (1, []))
        self.assertEqual(self.store.tables['链接运营表'], [dict(row, 链接=new)])
        self.assertEqual(self._load_url_edits('平板', 'APPLE', [edit])['unchanged'], 1)
        stale = self._load_url_edits('平板', 'APPLE', [(row['型号'], edit[1], old, old + '/stale')])
        self.assertEqual((stale['imported'], len(stale['issues'])), (0, 1))

    def test_url_edit_keeps_full_configuration_and_refuses_ambiguous_display(self):
        old, new = 'https://www.noon.com/watch', 'https://www.noon.com/new'
        row = dict(dict.fromkeys(T.TABLES['链接运营表']['columns'], ''), 行ID='L22',
                   国家='SA', 产业='穿戴', 品牌='GARMIN', 型号='Fenix 9', 配置1='47mm',
                   平台='Noon', 链接=old, 销售状态='在售', 链接来源='人工')
        self.store.tables['链接运营表'] = [row.copy()]
        edit = ('Fenix9', '47mm AMOLED', old, new)
        different = ('Fenix9', '47mm Solar', old, old)
        result = self._load_url_edits('穿戴', 'GARMIN', [edit, different])
        self.assertEqual((result['imported'], len(result['issues'])), (0, 1))
        self.assertFalse(any(k.startswith('_') for k in result['issues'][0]))
        self.assertEqual(self._load_url_edits('穿戴', 'GARMIN', [edit])['imported'], 1)
        self.assertEqual(self.store.tables['链接运营表'], [dict(row, 链接=new)])

    def test_url_edit_keeps_the_unedited_band_as_a_separate_variant(self):
        old, new = 'https://www.noon.com/watch', 'https://www.noon.com/new'
        row = dict(行ID='L25', 国家='SA', 产业='穿戴', 品牌='APPLE', 型号='Watch Series 11',
                   平台='Noon', 配置1='42mm', 配置3='titanium', 链接=old, 销售状态='在售')
        self.store.tables['链接运营表'] = [row.copy()]
        for sibling in [old, old + '/milanese']:
            result = self._load_url_edits('穿戴', 'APPLE', [
                (row['型号'], '42mm Titanium', old, new),
                (row['型号'], '42mm Titanium / Milanese', sibling, sibling),
            ])
            self.assertEqual((result['imported'], len(result['issues'])), (0, 1))
            self.assertIn('多个选款', result['issues'][0]['原因'])
            self.assertEqual(self.store.tables['链接运营表'], [row])

    def test_url_edits_only_match_spelling_aliases_with_all_other_fields_equal(self):
        old, new = 'https://www.noon.com/phone', 'https://www.noon.com/new'
        record = dict(dict.fromkeys(T.TABLES['链接运营表']['columns'], ''), 行ID='L23',
                      国家='SA', 产业='手机', 品牌='HUAWEI', 型号='X7', 配置1='16+512GB',
                      平台='Noon', 链接=old, 销售状态='在售', 链接来源='人工')
        self.store.tables['链接运营表'] = [record.copy()]
        edit = ('Mate X7', '16+512GB', old, new)
        for wrong in [('Mate X7 Pro', edit[1], old, new), ('Mate X7', '16+512GB / Gold', old, new)]:
            self.assertEqual(self._load_url_edits('手机', 'HUAWEI', [wrong])['imported'], 0)
        self.assertEqual(self._load_url_edits('手机', 'HUAWEI', [edit])['imported'], 1)
        self.assertEqual(self.store.tables['链接运营表'], [dict(record, 链接=new)])

    def test_maintenance_book_keeps_sizes_in_picker_order(self):
        configs = ['12+1TB', '12+256GB', '8+256GB', '12+512GB']
        self.store.tables['链接运营表'] = [
            dict(行ID=f'L4{i}', 国家='SA', 产业='手机', 品牌='HUAWEI', 型号='Pura 80',
                 配置1=config, 平台='Noon', 销售状态='在售', 链接=f'https://www.noon.com/p/{i}')
            for i, config in enumerate(configs)
        ]
        book = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机', 'maintenance')
        _, rows, _ = xlsx_io.read_xlsx_rows(book, 'SA', header_line=3)
        self.assertEqual([r['配置1'] for _, r in rows], ['8+256GB', '12+256GB', '12+512GB', '12+1TB'])

    def test_maintenance_export_roundtrip_keeps_exact_slots_and_never_issues_a_collection(self):
        old = 'https://www.noon.com/saudi-en/p/1?o=1#red'
        self.store.tables['链接运营表'] = [
            dict(行ID='L11', 国家='SA', 产业='手机', 品牌='HUAWEI', 型号='Pura 80', 配置1='12+256GB',
                 配置2='5G', 配置5='Gold', 平台='Noon', 销售状态='在售', 链接=old),
            dict(行ID='L12', 国家='SA', 产业='手机', 品牌='HUAWEI', 型号='Pura 80', 配置1='12+512GB',
                 平台='Noon', 销售状态='在售', 链接=''),
            dict(行ID='L13', 国家='SA', 产业='手机', 品牌='HUAWEI', 型号='Pura 80', 配置1='12+256GB',
                 平台='Amazon', 销售状态='该渠道不售', 链接='https://example.com/do-not-collect'),
        ]
        row = self.store.tables['链接运营表'][0]
        self.store.tables['价格主表'] = [dict(row, 周='2026W50', 币种='SAR', 国家编码='SA', 平台成交价='2199')]
        with mock.patch.object(ops_workbench, '_previous_collection_week', return_value='2026W50'), \
                mock.patch.object(ops_workbench, '_save_target_identity_locked') as save:
            book = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机', 'maintenance')
            save.assert_not_called()
        names = [s[0] for s in xlsx_io.list_xlsx_sheets(book)]
        self.assertEqual(names, ['SA', '公共产品树'])
        headers, rows, _ = xlsx_io.read_xlsx_rows(book, 'SA', header_line=3)
        self.assertEqual(headers[:10], ['品类', '品牌', '产品名称', *T.CONFIG_COLS, '上周采集 · 2026W50', 'Noon'])
        self.assertEqual(len(rows), 1)
        self.assertEqual([rows[0][1][c] for c in T.CONFIG_COLS], ['12+256GB', '5G', '', '', 'Gold'])
        self.assertEqual(rows[0][1][headers[8]], 'SAR 2199')
        self.assertEqual(rows[0][1]['Noon'], old)
        self.assertNotIn('Amazon', headers)
        original = ops_workbench.import_pre_links_workbook(self.store, book, 'SA')
        self.assertTrue(original['linksOnly'])
        self.assertEqual((original['imported'], original['issues']), (0, []))
        with self.assertRaises(ValueError):
            ops_workbench.import_pre_links_workbook(self.store, book, 'MY')
        with self.assertRaises(ValueError):
            ops_workbench.export_pre_links_xlsx(self.store, 'SA', '音频', 'maintenance')

    def test_pre_links_view_1to1_post_hints_and_inline_save(self):
        # 在 链接运营表 下新增同型号两个平台（Amazon + Noon），只在 Noon 上挂 1 条待确认采后项
        ops_workbench.save_pre_links(self.store, {
            'upserts': [{
                'cc': 'SA', 'industry': '手机', 'platform': 'Noon', 'brand': 'HUAWEI', 'model': 'Pura 80',
                'c1': '12+256GB', 'shop': '1P', 'url': 'https://www.noon.com/pura80-wrong',
            }],
        }, operator='editor')

        # 写入 1 条 Noon 采后待确认项
        self.store.apply('采后确认表', [(1, {
            '行ID': '', '周': '2026W48', '国家': 'SA', '产业': '手机', '平台': 'Noon',
            '品牌': 'HUAWEI', '型号': 'Pura 80', '配置1': '12+256GB', '配置2': '', '配置3': '', '配置4': '', '配置5': '',
            '问题类型': '需换链', '采集情况': '页面实际为 512GB，与目标不符',
            '采集链接': 'https://www.noon.com/pura80-wrong', '截图': '',
            '状态': '待确认', '处理结果': '', '新链接': '', '处理人': '', '处理时间': '', '备注': '',
        })], [], '测试写入采后项', 'admin')

        view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        rows = [r for r in view['rows'] if r['model'] == 'Pura 80']
        by_plat = {r['platform']: r for r in rows}
        self.assertIn('Amazon', by_plat)
        self.assertIn('Noon', by_plat)
        # 系列自动来自产品树
        self.assertEqual(by_plat['Noon']['series'], 'Pura')
        self.assertEqual(by_plat['Noon']['displayName'], 'Huawei Pura 80')
        # 1:1 平台级匹配：只有 Noon 有提示，Amazon 无提示
        self.assertIsNone(by_plat['Amazon']['postHint'])
        self.assertIsNotNone(by_plat['Noon']['postHint'])
        self.assertEqual(by_plat['Noon']['postHint']['issueType'], '需换链')

        # 就地修改配置3（网络制式）与配置5（特殊颜色）并验证非法链接被拒
        with self.assertRaises(ValueError):
            ops_workbench.save_pre_links(self.store, {
                'upserts': [{**by_plat['Noon'], 'url': 'javascript:alert(1)'}],
            }, operator='editor')

        ops_workbench.save_pre_links(self.store, {
            'upserts': [{**by_plat['Noon'], 'c2': '5G', 'c5': '雅川青', 'shop': '3P'}],
        }, operator='editor')
        view2 = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        noon2 = next(r for r in view2['rows'] if r['rowId'] == by_plat['Noon']['rowId'])
        self.assertEqual(noon2['c2'], '5G')
        self.assertEqual(noon2['c5'], '雅川青')
        self.assertEqual(noon2['shop'], '3P')

    def test_post_review_resolve_actions_and_atomic_link_sync(self):
        # 创建 3 条不同类型采后待确认项
        self.store.apply('采后确认表', [
            (1, {
                '行ID': '', '周': '2026W48', '国家': 'SA', '产业': '手机', '平台': 'Amazon',
                '品牌': 'HUAWEI', '型号': 'Pura 80', '配置1': '12+256GB', '配置2': '', '配置3': '', '配置4': '', '配置5': '',
                '问题类型': '需换链', '采集情况': '规格不符', '采集链接': 'https://example.com/a', '截图': '',
                '状态': '待确认', '处理结果': '', '新链接': '', '处理人': '', '处理时间': '', '备注': '',
            }),
            (2, {
                '行ID': '', '周': '2026W48', '国家': 'SA', '产业': '手机', '平台': 'Noon',
                '品牌': 'HUAWEI', '型号': 'Mate 70', '配置1': '12+512GB', '配置2': '', '配置3': '', '配置4': '', '配置5': '',
                '问题类型': '缺货', '采集情况': '无库存', '采集链接': 'https://www.noon.com/m70', '截图': '',
                '状态': '待确认', '处理结果': '', '新链接': '', '处理人': '', '处理时间': '', '备注': '',
            }),
            (3, {
                '行ID': '', '周': '2026W48', '国家': 'SA', '产业': '手机', '平台': 'Amazon',
                '品牌': 'SAMSUNG', '型号': 'Galaxy S25', '配置1': '12+256GB', '配置2': '', '配置3': '', '配置4': '', '配置5': '',
                '问题类型': '异常价', '采集情况': '折扣 -58%', '采集链接': 'https://amazon.sa/s25', '截图': '',
                '状态': '待确认', '处理结果': '', '新链接': '', '处理人': '', '处理时间': '', '备注': '',
            }),
        ], [], '准备采后项', 'admin')

        pv = ops_workbench.build_post_review_view(self.store, 'admin', cc='SA', week='2026W48', status='待确认')
        self.assertEqual(pv['counts'], {'all': 3, '需换链': 1, '缺货': 1, '异常价': 1})
        by_type = {it['issueType']: it for it in pv['items']}

        # 1) 回填新链：同时写采后确认表 + 原子更新链接运营表（链接来源=人工），且自动同步不覆盖
        r1 = ops_workbench.resolve_post_review(self.store, {
            'rowId': by_type['需换链']['rowId'],
            'action': 'backfill_url',
            'newUrl': 'https://amazon.sa/dp/B0NEWLINK',
            'shop': '1P',
        }, operator='editor')
        self.assertEqual(r1['status'], '已处理')
        self.assertEqual(r1['resolution'], '已回填新链')
        link_row = next(r for r in self.store.tables['链接运营表'] if r['型号'] == 'Pura 80' and r['平台'] == 'Amazon')
        self.assertEqual(link_row['链接'], 'https://amazon.sa/dp/B0NEWLINK')
        self.assertEqual(link_row['店铺'], '1P')
        self.assertEqual(link_row['链接来源'], '人工')
        # 触发从价格表自动同步，确认人工回填链接不被冲掉
        self.store.sync_links(force_reset_manual=False, operator='admin')
        link_after = next(r for r in self.store.tables['链接运营表'] if r['型号'] == 'Pura 80' and r['平台'] == 'Amazon')
        self.assertEqual(link_after['链接'], 'https://amazon.sa/dp/B0NEWLINK')

        # 2) 标为该渠道不售：仅更新销售状态，保留同业务键已有链接与店铺供之后恢复
        ops_workbench.save_pre_links(self.store, {
            'upserts': [{
                'cc': 'SA', 'industry': '手机', 'platform': 'Noon', 'brand': 'HUAWEI', 'model': 'Mate 70',
                'c1': '12+512GB', 'shop': '3P', 'url': 'https://www.noon.com/m70',
            }],
        }, operator='editor')
        ops_workbench.resolve_post_review(self.store, {
            'rowId': by_type['缺货']['rowId'],
            'action': 'mark_na',
        }, operator='editor')
        na_link = next(r for r in self.store.tables['链接运营表'] if r['型号'] == 'Mate 70' and r['平台'] == 'Noon')
        self.assertEqual(na_link['销售状态'], '该渠道不售')
        self.assertEqual(na_link['链接'], 'https://www.noon.com/m70')
        self.assertEqual(na_link['店铺'], '3P')

        # 3) 异常价转补采：自动生成 补采任务
        r3 = ops_workbench.resolve_post_review(self.store, {
            'rowId': by_type['异常价']['rowId'],
            'action': 'create_recrawl',
        }, operator='editor')
        self.assertTrue(r3['recrawlId'].startswith('R'))
        self.assertTrue(any(t['行ID'] == r3['recrawlId'] and t['状态'] == '待补采' for t in self.store.tables['补采任务']))

        # 4) 重新打开已处理记录
        ops_workbench.resolve_post_review(self.store, {
            'rowId': by_type['缺货']['rowId'],
            'action': 'reopen',
        }, operator='editor')
        pv2 = ops_workbench.build_post_review_view(self.store, 'admin', cc='SA', week='2026W48', status='待确认')
        self.assertEqual(pv2['openTotal'], 1)
        self.assertEqual(pv2['items'][0]['rowId'], by_type['缺货']['rowId'])

        # 无售后人工回填新链仍应覆盖保留值、恢复在售，并保持人工优先
        ops_workbench.resolve_post_review(self.store, {
            'rowId': by_type['缺货']['rowId'],
            'action': 'backfill_url',
            'newUrl': 'https://www.noon.com/m70-new',
            'shop': '1P',
        }, operator='editor')
        backfilled = next(r for r in self.store.tables['链接运营表'] if r['型号'] == 'Mate 70' and r['平台'] == 'Noon')
        self.assertEqual(backfilled['销售状态'], '在售')
        self.assertEqual(backfilled['链接'], 'https://www.noon.com/m70-new')
        self.assertEqual(backfilled['店铺'], '1P')
        self.assertEqual(backfilled['链接来源'], '人工')

    def test_crawler_english_tabs_do_not_import_successful_rows_as_broken_links(self):
        cols = ['task_id', 'platform', 'category', 'brand', 'model', 'sku', 'URL', 'visual_notes']
        def row(model):
            return {'task_id': 'TAB_' + model, 'platform': 'Amazon', 'category': 'Tablet',
                    'brand': 'Samsung', 'model': model, 'sku': 'WiFi/4+64GB',
                    'URL': 'https://example.com/' + model, 'visual_notes': '说明 ' + model}
        wb = _make_multi_sheet_xlsx([
            ('全量数据', ['品牌', '型号', '平台', '品类', '型号规格', '链接'], [
                {'品牌': 'Samsung', '型号': '正常', '平台': 'Amazon', '品类': 'Tablet',
                 '型号规格': 'WiFi/4+64GB', '链接': 'https://example.com/ok'}]),
            ('WRONG_PRODUCT', cols, [row('A')]), ('WRONG_URL', cols, [row('B')]),
            ('OUT_OF_STOCK', cols, [row('C')]), ('PRICE_NOT_VISIBLE', cols, [row('D')]),
            ('SUMMARY', cols, [row('汇总')]),
        ])
        for _ in range(2):
            res = ops_workbench.import_post_review_workbook(self.store, wb, 'SA', '2026W50')
            self.assertEqual(res['imported'], 4)
            self.assertEqual(res['sheets'], ['WRONG_PRODUCT', 'WRONG_URL', 'OUT_OF_STOCK', 'PRICE_NOT_VISIBLE'])
        rows = self.store.tables['采后确认表']
        self.assertEqual({r['型号']: r['问题类型'] for r in rows},
                         {'A': '需换链', 'B': '需换链', 'C': '缺货', 'D': '异常价'})
        for r in rows:
            self.assertIn('说明 ' + r['型号'], r['采集情况'])
            self.assertIn('TAB_' + r['型号'], r['来源引用'])

    def test_post_import_rejects_full_data_without_exception_tabs(self):
        wb = _make_multi_sheet_xlsx([('全量数据', ['品牌', '型号', '平台', '品类', '链接'], [
            {'品牌': 'Huawei', '型号': 'MatePad', '平台': 'Amazon', '品类': 'Tablet',
             '链接': 'https://example.com/ok'}])])
        with self.assertRaisesRegex(ValueError, '全量数据'):
            ops_workbench.import_post_review_workbook(self.store, wb, 'SA', '2026W50')
        self.assertFalse(self.store.tables['采后确认表'])

    def test_mixed_crawler_reasons_take_precedence_over_sheet_caption(self):
        cols = ['平台', '品类', '品牌', '型号', '型号规格', 'issue_type', '具体阻断点', '网址链接']
        def row(model, kind, why):
            return {'平台': 'Amazon', '品类': 'Tablet', '品牌': 'Samsung', '型号': model,
                    '型号规格': '4+64GB WiFi', 'issue_type': kind, '具体阻断点': why,
                    '网址链接': 'https://example.com/' + model}
        wb = _make_multi_sheet_xlsx([
            ('不可采_没货', cols, [
                row('A', 'SPEC_CONFLICT', '目标 WiFi，页面只有 LTE'),
                row('B', 'WRONG_PRODUCT_LINK', '商品不符'),
                row('C', 'NO_VALID_PRICE', '主价不可见'),
                row('D', 'OUT_OF_STOCK', '无货无价'),
                row('E', '', '无库存灰显'),
            ]),
            ('未入全量_具体原因', cols, [
                row('F', 'NETWORK_CONFLICT', '网络制式不同，不能按缺货处理'),
                row('G', '价格不可见', '缺少成交价'),
                row('H', 'MISSING_SCREENSHOT', '请补截图'),
            ]),
        ])
        res = ops_workbench.import_post_review_workbook(self.store, wb, 'SA', '2026W50')
        self.assertEqual(res['skippedTechnical'], 1)
        rows = self.store.tables['采后确认表']
        self.assertEqual({r['型号']: r['问题类型'] for r in rows},
                         {'A': '需换链', 'B': '需换链', 'C': '异常价', 'D': '缺货', 'E': '缺货',
                          'F': '需换链', 'G': '异常价'})
        self.assertIn('页面只有 LTE', next(r['采集情况'] for r in rows if r['型号'] == 'A'))

    def test_crawler_offer_evidence_and_retry_do_not_require_replacing_the_url(self):
        cols = ['platform', 'category', 'brand', 'model', 'sku', 'issue_type', '最终状态', 'reason', 'URL']

        def row(model, kind, state, why):
            return {'platform': 'Amazon', 'category': 'Tablet', 'brand': 'Samsung', 'model': model,
                    'sku': 'WiFi 6+128GB', 'issue_type': kind, '最终状态': state, 'reason': why,
                    'URL': 'https://example.com/' + model}

        wb = _make_multi_sheet_xlsx([('未入全量_具体原因', cols, [
            row('Tab S10 Lite', 'seller_not_visible', 'SUMMARY', '规格一致，主购买区无卖家，变体卡有价'),
            row('B', '卖家不可见', 'SUMMARY', '没有缺货提示，卖家信息不可见'),
            row('C', 'PRICE_SUSPECT', '', '分期合计与主价不同'),
            row('D', 'PRICE_CONFLICT', '', '多个主价'),
            row('E', 'duplicate_evidence', 'PASS', '共用截图，需重新取证'),
            row('F', 'phase1_terminal_failure', 'MISSING_SCREENSHOT', 'source_url_dead:amazon_http404_page_not_found'),
            row('G', 'TIMEOUT', '', '技术重试'),
        ])])
        res = ops_workbench.import_post_review_workbook(self.store, wb, 'SA', '2026W50')
        self.assertEqual(res['skippedTechnical'], 2)
        rows = {r['型号']: r for r in self.store.tables['采后确认表']}
        self.assertEqual({k: r['问题类型'] for k, r in rows.items()},
                         {'Tab S10 Lite': '异常价', 'B': '异常价', 'C': '异常价', 'D': '异常价', 'F': '需换链'})
        self.assertIn('主购买区无卖家', rows['Tab S10 Lite']['采集情况'])

    def test_crawler_final_workbook_import_and_matrix_links_import_export(self):
        # 1) 模拟爬虫多页签 final 工作簿（含技术重试 MISSING_SCREENSHOT、缺货、高折扣需从全量数据反查品牌型号）
        wb_bytes = _make_multi_sheet_xlsx([
            ('统计', ['指标', '值'], [{'指标': '周次', '值': '2026-W51'}, {'指标': '国家', '值': 'Saudi Arabia'}]),
            ('全量数据', ['platform', 'category', 'brand', 'model', 'sku', 'Platform selling_price_local', 'screenshot_name', 'URL'], [
                {'platform': 'Amazon', 'category': 'Phone', 'brand': 'SAMSUNG', 'model': 'Galaxy S25',
                 'sku': '12+256GB 5G', 'Platform selling_price_local': '2100', 'screenshot_name': 's25-disc.png',
                 'URL': 'https://amazon.sa/s25-disc'},
            ]),
            ('未入全量_具体原因', ['row_key', 'platform', 'country_region', 'category', 'brand', 'model', 'sku', 'issue_type', '具体原因', '下一步', 'URL'], [
                {'row_key': 'TECH_1', 'platform': 'Amazon', 'country_region': 'Saudi Arabia', 'category': 'Wearable',
                 'brand': 'APPLE', 'model': 'Watch SE 3', 'sku': '40mm', 'issue_type': 'MISSING_SCREENSHOT',
                 '具体原因': 'missing screenshot', '下一步': 'Phase1补采截图', 'URL': 'https://amazon.sa/se3'},
                {'row_key': 'BIZ_1', 'platform': 'Amazon', 'country_region': 'Saudi Arabia', 'category': 'Tablet',
                 'brand': 'HUAWEI', 'model': "MatePad 11.5'", 'sku': '12+256GB 柔光屏 WiFi', 'issue_type': '需换链接',
                 '具体原因': '页面指向非柔光版', '下一步': '换链', 'URL': 'https://amazon.sa/mp115'},
            ]),
            ('不可采_没货', ['row_key', 'platform', 'country_region', 'category', 'brand', 'model', 'sku', 'reason', 'URL'], [
                {'row_key': 'OOS_1', 'platform': 'Noon', 'country_region': 'Saudi Arabia', 'category': 'Wearables',
                 'brand': 'HUAWEI', 'model': 'Watch GT 5', 'sku': '46mm LTE Titanium', 'reason': '无库存灰显',
                 'URL': 'https://noon.com/gt5'},
            ]),
            ('高折扣加强复核', ['row_key', 'platform', 'country_region', 'category', 'sell_local', 'rrp_local', 'discount', 'flag', 'screenshot_name', 'URL'], [
                {'row_key': 'DISC_1', 'platform': 'Amazon', 'country_region': 'Saudi Arabia', 'category': 'Phone',
                 'sell_local': '2100', 'rrp_local': '4500', 'discount': '-0.53', 'flag': '折扣率≤-51%',
                 'screenshot_name': 's25-disc.png', 'URL': 'https://amazon.sa/s25-disc'},
            ]),
        ])
        res = ops_workbench.import_post_review_workbook(self.store, wb_bytes, operator='editor', filename='SA_W51_final.xlsx')
        self.assertEqual(res['imported'], 3)
        self.assertEqual(res['skippedTechnical'], 1)
        pv = ops_workbench.build_post_review_view(self.store, 'admin', cc='SA', week='2026W51', status='待确认')
        self.assertEqual(pv['counts'], {'all': 3, '需换链': 1, '缺货': 1, '异常价': 1})
        # 验证自然规格正确落入 V2.1 槽位（平板 WiFi->c2、柔光屏->c3；穿戴 46mm->c1、LTE->c2、titanium->c3；手机 5G->c2）
        tab_item = next(x for x in pv['items'] if x['industry'] == '平板')
        self.assertEqual((tab_item['c1'], tab_item['c2'], tab_item['c3']), ('12+256GB', 'WiFi', '柔光屏'))
        wear_item = next(x for x in pv['items'] if x['industry'] == '穿戴')
        self.assertEqual((wear_item['c1'], wear_item['c2'], wear_item['c3']), ('46mm', 'LTE', 'titanium'))
        phone_item = next(x for x in pv['items'] if x['industry'] == '手机')
        self.assertEqual((phone_item['brand'], phone_item['model'], phone_item['c1'], phone_item['c2']),
                         ('SAMSUNG', 'Galaxy S25', '12+256GB', '5G'))

        # 2) 一国一表矩阵导入（平台名在列头）+ 平台列宽表导出（含单产业与全产业多页签，表头不含 配置1..5）
        matrix_xlsx = _make_multi_sheet_xlsx([
            ('手机清单', ['品牌', '型号', '型号规格', 'Amazon', 'Jarir'], [
                {'品牌': 'SAMSUNG', '型号': 'Galaxy A07', '型号规格': '8+256GB 4G',
                 'Amazon': 'https://amazon.sa/a07-4g', 'Jarir': 'https://jarir.com/a07-4g'},
            ]),
        ])
        imp_res = ops_workbench.import_pre_links_workbook(self.store, matrix_xlsx, cc='SA', operator='editor')
        self.assertEqual(imp_res['imported'], 2)
        exp_bytes = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        exp_cols, exp_rows = xlsx_io.read_xlsx(exp_bytes)
        self.assertIn('品牌', exp_cols)
        self.assertIn('产品名称', exp_cols)
        self.assertEqual(exp_cols[2:7], list(T.CONFIG_COLS))
        self.assertIn('Amazon', exp_cols)
        self.assertIn('Jarir', exp_cols)
        for forbidden in ('选款', '链接序号', '店铺'):
            self.assertNotIn(forbidden, exp_cols)
        a07_row = next(r for r in exp_rows if r.get('产品名称') == 'Galaxy A07')
        self.assertEqual(a07_row['Amazon'], 'https://amazon.sa/a07-4g')
        self.assertEqual(a07_row['Jarir'], 'https://jarir.com/a07-4g')

        # 3) 新增平台列持久化 + 全产业多页签导出 + 整表替换模式回传（含 无售 + 删除未保留行）
        plat_res = ops_workbench.add_ops_platform(self.store, {'cc': 'SA', 'industry': '手机', 'platform': 'eXtra'})
        self.assertIn('eXtra', plat_res['platforms'])
        view_after_plat = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        self.assertIn('eXtra', view_after_plat['platforms'])

        all_xlsx = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机', scope='all')
        sheet_names = [nm for nm, _ in xlsx_io.list_xlsx_sheets(all_xlsx)]
        self.assertIn('手机', sheet_names)

        replace_xlsx = _make_multi_sheet_xlsx([
            ('手机', ['品牌', '产品名称', 'ROM+RAM', '网络制式', '颜色', 'Amazon', 'Jarir', 'eXtra'], [
                {'品牌': 'SAMSUNG', '产品名称': 'Galaxy A07', 'ROM+RAM': '8+256GB', '网络制式': '4G', '颜色': '',
                 'Amazon': 'https://amazon.sa/a07-4g-v2', 'Jarir': '无售', 'eXtra': 'https://extra.com/a07'},
            ]),
        ])
        rep_res = ops_workbench.import_pre_links_workbook(
            self.store, replace_xlsx, cc='SA', default_industry='手机', operator='editor', mode='replace',
        )
        self.assertEqual(rep_res['mode'], 'replace')
        self.assertGreaterEqual(rep_res['deleted'], 1)
        sa_phone_links = [
            r for r in self.store.tables['链接运营表']
            if r['国家'] == 'SA' and r['产业'] == '手机'
        ]
        self.assertEqual({r['型号'] for r in sa_phone_links}, {'Galaxy A07'})
        by_p = {r['平台']: r for r in sa_phone_links}
        self.assertEqual(by_p['Amazon']['链接'], 'https://amazon.sa/a07-4g-v2')
        self.assertEqual(by_p['Jarir']['销售状态'], T.LINK_SALES_NA)
        self.assertEqual(by_p['eXtra']['链接'], 'https://extra.com/a07')

        # 4) 无审核直写新增产品入公共产品树 + 本国清单
        direct_res = ops_workbench.save_pre_links(self.store, {
            'upserts': [{
                'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'HUAWEI',
                'model': 'Mate 80 Direct', 'c1': '16+1TB', 'c2': '5G', 'url': '',
            }],
            'addToProductTree': {
                'industry': '手机', 'brand': 'HUAWEI', 'model': 'Mate 80 Direct', 'c1': '16+1TB', 'c2': '5G',
            },
        }, operator='editor')
        self.assertTrue(direct_res['addedToTree'])
        self.assertTrue(any(
            r['型号'] == 'Mate 80 Direct' and r['配置1'] == '16+1TB' and r['配置2'] == '5G'
            for r in self.store.tables['产品树']
        ))

    def test_na_toggle_retains_exact_business_key_values_after_store_reload(self):
        rows = [
            {'c1': '8+128GB', 'platform': 'Amazon', 'url': 'https://amazon.sa/rev-128', 'shop': '1P'},
            {'c1': '8+128GB', 'platform': 'Noon', 'url': '', 'shop': ''},
            {'c1': '8+256GB', 'platform': 'Amazon', 'url': 'https://amazon.sa/rev-256', 'shop': '3P'},
            {'c1': '8+256GB', 'platform': 'Noon', 'url': 'https://noon.com/rev-256', 'shop': '1P'},
        ]
        ops_workbench.save_pre_links(self.store, {
            'upserts': [{
                'cc': 'SA', 'industry': '手机', 'brand': 'HUAWEI', 'model': 'Reversible',
                **row,
            } for row in rows],
        }, operator='editor')
        initial_view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        initial = {
            (r['c1'], r['platform']): r
            for r in initial_view['rows'] if r['model'] == 'Reversible'
        }
        target = initial[('8+256GB', 'Amazon')]

        # 模拟旧客户端的状态请求：无售请求里的空链接/店铺不得再解释成主动清链。
        for _ in range(2):
            ops_workbench.save_pre_links(self.store, {
                'upserts': [{**target, 'salesStatus': T.LINK_SALES_NA, 'url': '', 'shop': ''}],
            }, operator='editor')
        na_view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        na_rows = {
            (r['c1'], r['platform']): r
            for r in na_view['rows'] if r['model'] == 'Reversible'
        }
        na_target = na_rows[('8+256GB', 'Amazon')]
        self.assertEqual(na_target['salesStatus'], T.LINK_SALES_NA)
        self.assertEqual(na_target['url'], 'https://amazon.sa/rev-256')
        self.assertEqual(na_target['shop'], '3P')
        for key, before in initial.items():
            if key == ('8+256GB', 'Amazon'):
                continue
            self.assertEqual(na_rows[key]['url'], before['url'])
            self.assertEqual(na_rows[key]['shop'], before['shop'])
            self.assertEqual(na_rows[key]['salesStatus'], T.LINK_SALES_ACTIVE)

        # 内部 API 可带保留值，但采集方工作簿只能看到无售，且不能带旧超链接。
        exported = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        _, numbered, hrefs = xlsx_io.read_xlsx_rows(exported, sheet_name='手机')
        exported_target = next(
            sr for _, sr in numbered
            if sr.get('产品名称') == 'Reversible' and sr.get('配置1') == '8+256GB'
        )
        self.assertEqual(exported_target['Amazon'], '无售')
        self.assertNotIn('https://amazon.sa/rev-256', str(hrefs))

        # 无售状态人工输入新链只更新保留值；另一次恢复动作才切回在售。
        ops_workbench.save_pre_links(self.store, {
            'upserts': [{**na_target, 'url': 'https://amazon.sa/rev-256-manual', 'shop': '3P'}],
        }, operator='editor')
        manual_view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        manual_target = next(
            r for r in manual_view['rows']
            if r['model'] == 'Reversible' and r['c1'] == '8+256GB' and r['platform'] == 'Amazon'
        )
        self.assertEqual(manual_target['salesStatus'], T.LINK_SALES_NA)
        self.assertEqual(manual_target['url'], 'https://amazon.sa/rev-256-manual')
        for _ in range(2):
            ops_workbench.save_pre_links(self.store, {
                'upserts': [{**manual_target, 'salesStatus': T.LINK_SALES_ACTIVE}],
            }, operator='editor')

        # 原本无链接的另一规格/平台切换后仍为空，不能从同型号借链。
        empty_target = na_rows[('8+128GB', 'Noon')]
        ops_workbench.save_pre_links(self.store, {
            'upserts': [{**empty_target, 'salesStatus': T.LINK_SALES_NA, 'url': '', 'shop': ''}],
        }, operator='editor')
        ops_workbench.save_pre_links(self.store, {
            'upserts': [{**empty_target, 'salesStatus': T.LINK_SALES_ACTIVE}],
        }, operator='editor')

        rebuilt = Store(self.dir)
        rebuilt_rows = {
            (r['配置1'], r['平台']): r
            for r in rebuilt.tables['链接运营表'] if r['型号'] == 'Reversible'
        }
        self.assertEqual(rebuilt_rows[('8+256GB', 'Amazon')]['销售状态'], T.LINK_SALES_ACTIVE)
        self.assertEqual(rebuilt_rows[('8+256GB', 'Amazon')]['链接'], 'https://amazon.sa/rev-256-manual')
        self.assertEqual(rebuilt_rows[('8+256GB', 'Amazon')]['店铺'], '3P')
        self.assertEqual(rebuilt_rows[('8+128GB', 'Noon')]['链接'], '')
        self.assertEqual(rebuilt_rows[('8+128GB', 'Amazon')]['链接'], 'https://amazon.sa/rev-128')
        self.assertEqual(rebuilt_rows[('8+256GB', 'Noon')]['链接'], 'https://noon.com/rev-256')

    def test_explicit_empty_link_stays_cleared_after_toggles_sync_and_reload(self):
        view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        original = next(r for r in view['rows'] if r['model'] == 'Pura 80' and r['platform'] == 'Amazon')
        ops_workbench.save_pre_links(self.store, {
            'upserts': [{**original, 'url': '', 'salesStatus': T.LINK_SALES_ACTIVE}],
        }, operator='editor')
        cleared_view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        cleared = next(r for r in cleared_view['rows'] if r['rowId'] == original['rowId'])
        self.assertEqual(cleared['url'], '')

        ops_workbench.save_pre_links(self.store, {
            'upserts': [{**cleared, 'salesStatus': T.LINK_SALES_NA}],
        }, operator='editor')
        na_view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        na_row = next(r for r in na_view['rows'] if r['rowId'] == original['rowId'])
        ops_workbench.save_pre_links(self.store, {
            'upserts': [{**na_row, 'salesStatus': T.LINK_SALES_ACTIVE}],
        }, operator='editor')
        self.store.sync_links(force_reset_manual=False, operator='admin')
        current = next(r for r in self.store.tables['链接运营表'] if r['行ID'] == original['rowId'])
        self.assertEqual(current['链接'], '')
        self.assertEqual(current['销售状态'], T.LINK_SALES_ACTIVE)
        rebuilt = Store(self.dir)
        self.assertEqual(next(r for r in rebuilt.tables['链接运营表'] if r['行ID'] == original['rowId'])['链接'], '')

    def test_na_text_takes_precedence_over_stale_hyperlink_in_merge_and_replace(self):
        original_url = 'https://amazon.sa/import-na-hyperlink'
        ops_workbench.save_pre_links(self.store, {
            'upserts': [{
                'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'HUAWEI',
                'model': 'Import NA Hyperlink', 'c1': '8+256GB', 'url': original_url,
            }],
        }, operator='editor')
        raw = _make_multi_sheet_xlsx([
            ('手机', ['品牌', '产品名称', 'ROM+RAM', 'Amazon'], [{
                '品牌': 'HUAWEI', '产品名称': 'Import NA Hyperlink', 'ROM+RAM': '8+256GB', 'Amazon': '无售',
            }]),
        ])
        workbook = _with_hyperlink_formula(raw, 'xl/worksheets/sheet1.xml', 'D2', 'https://amazon.sa/stale-wrong-link')
        _, numbered, hrefs = xlsx_io.read_xlsx_rows(workbook, sheet_name='手机')
        self.assertEqual(numbered[0][1]['Amazon'], '无售')
        self.assertEqual(hrefs[2]['Amazon'], 'https://amazon.sa/stale-wrong-link')

        for mode in ('merge', 'replace'):
            with self.subTest(mode=mode):
                ops_workbench.import_pre_links_workbook(
                    self.store, workbook, cc='SA', default_industry='手机', operator='editor', mode=mode,
                )
                row = next(r for r in self.store.tables['链接运营表'] if r['型号'] == 'Import NA Hyperlink')
                self.assertEqual(row['销售状态'], T.LINK_SALES_NA)
                self.assertEqual(row['链接'], original_url)

    def test_explicit_link_edit_can_clear_retained_values_without_restoring_sales(self):
        view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        original = next(r for r in view['rows'] if r['model'] == 'Pura 80' and r['platform'] == 'Amazon')
        ops_workbench.save_pre_links(self.store, {
            'upserts': [{**original, 'salesStatus': T.LINK_SALES_NA, 'shop': '3P'}],
        }, operator='editor')
        na_view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        retained = next(r for r in na_view['rows'] if r['rowId'] == original['rowId'])
        self.assertTrue(retained['url'])

        ops_workbench.save_pre_links(self.store, {
            'upserts': [{**retained, 'url': '', 'shop': '', 'linkIntent': 'edit'}],
        }, operator='editor')
        cleared_view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        cleared = next(r for r in cleared_view['rows'] if r['rowId'] == original['rowId'])
        self.assertEqual(cleared['salesStatus'], T.LINK_SALES_NA)
        self.assertEqual(cleared['url'], '')
        self.assertEqual(cleared['shop'], '')

        for status in (T.LINK_SALES_ACTIVE, T.LINK_SALES_NA):
            ops_workbench.save_pre_links(self.store, {
                'upserts': [{**cleared, 'salesStatus': status}],
            }, operator='editor')
        self.store.sync_links(force_reset_manual=False, operator='admin')
        final = next(r for r in self.store.tables['链接运营表'] if r['行ID'] == original['rowId'])
        self.assertEqual(final['链接'], '')
        self.assertEqual(final['销售状态'], T.LINK_SALES_NA)

    def test_na_import_preserves_link_and_honors_explicit_shop_note_in_merge_and_replace(self):
        original_url = 'https://amazon.sa/import-reversible'
        ops_workbench.save_pre_links(self.store, {
            'upserts': [{
                'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'HUAWEI',
                'model': 'Import Reversible', 'c1': '8+256GB', 'url': original_url,
                'shop': '1P', 'note': '内部备注',
            }],
        }, operator='editor')

        def wide_na():
            return _make_multi_sheet_xlsx([
                ('手机', ['品牌', '产品名称', 'ROM+RAM', 'Amazon'], [{
                    '品牌': 'HUAWEI', '产品名称': 'Import Reversible', 'ROM+RAM': '8+256GB', 'Amazon': '无售',
                }]),
            ])

        ops_workbench.import_pre_links_workbook(
            self.store, wide_na(), cc='SA', default_industry='手机', operator='editor', mode='merge',
        )

        def imported_row():
            return next(r for r in self.store.tables['链接运营表'] if r['型号'] == 'Import Reversible')

        merged = imported_row()
        self.assertEqual(merged['销售状态'], T.LINK_SALES_NA)
        self.assertEqual(merged['链接'], original_url)
        self.assertEqual(merged['店铺'], '1P')
        self.assertEqual(merged['备注'], '内部备注')
        exported = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        _, numbered, hrefs = xlsx_io.read_xlsx_rows(exported, sheet_name='手机')
        exported_row = next(sr for _, sr in numbered if sr.get('产品名称') == 'Import Reversible')
        self.assertEqual(exported_row['Amazon'], '无售')
        self.assertNotIn(original_url, str(hrefs))

        explicit = _make_multi_sheet_xlsx([
            ('手机', ['品牌', '型号', '平台', 'ROM+RAM', '链接', '销售状态', '店铺', '备注'], [{
                '品牌': 'HUAWEI', '型号': 'Import Reversible', '平台': 'Amazon', 'ROM+RAM': '8+256GB',
                '链接': '', '销售状态': '无售', '店铺': '3P', '备注': '外部新备注',
            }]),
        ])
        ops_workbench.import_pre_links_workbook(
            self.store, explicit, cc='SA', default_industry='手机', operator='editor', mode='merge',
        )
        explicit_row = imported_row()
        self.assertEqual(explicit_row['链接'], original_url)
        self.assertEqual(explicit_row['店铺'], '3P')
        self.assertEqual(explicit_row['备注'], '外部新备注')

        ops_workbench.import_pre_links_workbook(
            self.store, wide_na(), cc='SA', default_industry='手机', operator='editor', mode='replace',
        )
        replaced = imported_row()
        self.assertEqual(replaced['销售状态'], T.LINK_SALES_NA)
        self.assertEqual(replaced['链接'], original_url)
        self.assertEqual(replaced['店铺'], '3P')
        self.assertEqual(replaced['备注'], '外部新备注')

        explicit_blank = _make_multi_sheet_xlsx([
            ('手机', ['品牌', '型号', '平台', 'ROM+RAM', '链接', '销售状态', '店铺', '备注'], [{
                '品牌': 'HUAWEI', '型号': 'Import Reversible', '平台': 'Amazon', 'ROM+RAM': '8+256GB',
                '链接': '', '销售状态': '无售', '店铺': '', '备注': '',
            }]),
        ])
        ops_workbench.import_pre_links_workbook(
            self.store, explicit_blank, cc='SA', default_industry='手机', operator='editor', mode='merge',
        )
        blanked = imported_row()
        self.assertEqual(blanked['链接'], original_url)
        self.assertEqual(blanked['店铺'], '')
        self.assertEqual(blanked['备注'], '')

    def test_proposal_submit_and_admin_approve_into_product_tree(self):
        res = ops_workbench.save_pre_links(self.store, {
            'upserts': [{
                'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'HUAWEI',
                'model': 'Pura 95 Ultra', 'c1': '16+1TB', 'c2': '5G', 'url': '',
            }],
            'proposal': {
                'cc': 'SA', 'industry': '手机', 'brand': 'HUAWEI', 'series': 'Pura',
                'model': 'Pura 95 Ultra', 'c1': '16+1TB', 'c2': '5G', 'proposalType': '新增型号',
            },
        }, operator='editor')
        self.assertTrue(res['proposalCreated'])
        props = ops_workbench.list_proposals(self.store, 'admin')
        self.assertEqual(props['pendingCount'], 1)
        pid = props['items'][0]['rowId']

        dec = ops_workbench.decide_proposal(self.store, {'rowId': pid, 'decision': 'approve', 'series': 'Pura'}, operator='admin')
        self.assertTrue(dec['addedToTree'])
        self.assertTrue(any(
            r['型号'] == 'Pura 95 Ultra' and r['配置1'] == '16+1TB' and r['配置2'] == '5G'
            for r in self.store.tables['产品树']
        ))
        # P0-4：重复审批已通过提议必须拒绝，禁止幂等/误覆盖
        with self.assertRaises(ValueError):
            ops_workbench.decide_proposal(self.store, {'rowId': pid, 'decision': 'reject'}, operator='admin')

    def test_hardening_no_cross_model_overwrite_skip_existing_xss_and_post_roundtrip(self):
        # P0-1：构造真实踩坑场景——HONOR X9D 的错链正好指向了 HONOR X7e 的有效链接
        ops_workbench.save_pre_links(self.store, {
            'upserts': [
                {
                    'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'HONOR',
                    'model': 'X7e', 'c1': '8+256GB', 'shop': '1P', 'url': 'https://amazon.sa/honor-x7e',
                },
                {
                    'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'HONOR',
                    'model': 'X9D', 'c1': '12+256GB', 'shop': '1P', 'url': 'https://amazon.sa/honor-x9d-old',
                },
                {
                    'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'HONOR',
                    'model': 'X9D', 'c1': '12+512GB', 'shop': '1P', 'url': 'https://amazon.sa/honor-x9d-512-old',
                },
            ],
        }, operator='editor')

        # 写一条 HONOR X9D 采后需换链，但其 采集链接 恰好错误指向 X7e 的 URL
        self.store.apply('采后确认表', [(1, {
            '行ID': '', '周': '2026W51', '国家': 'SA', '产业': '手机', '平台': 'Amazon',
            '品牌': 'HONOR', '型号': 'X9D', '配置1': '12+512GB', '配置2': '', '配置3': '', '配置4': '', '配置5': '',
            '问题类型': '需换链', '采集情况': '误抓到 X7e 页面',
            '采集链接': 'https://amazon.sa/honor-x7e', '截图': '',
            '状态': '待确认', '处理结果': '', '新链接': '', '处理人': '', '处理时间': '', '备注': '',
        })], [], '写入跨型号错链样本', 'admin')

        # 采前视图中 X7e 绝不能误挂 X9D 的上周采后提示
        pre_view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        x7e_row = next(r for r in pre_view['rows'] if r['model'] == 'X7e')
        self.assertIsNone(x7e_row['postHint'])

        # 采后对 X9D 回填新链：必须新增/更新 X9D，绝不能篡改 X7e 的链接
        pv = ops_workbench.build_post_review_view(self.store, 'admin', cc='SA', week='2026W51', status='待确认')
        x9d_post = next(x for x in pv['items'] if x['model'] == 'X9D')
        ops_workbench.resolve_post_review(self.store, {
            'rowId': x9d_post['rowId'],
            'action': 'backfill_url',
            'newUrl': 'https://amazon.sa/honor-x9d-512gb-new',
        }, operator='editor')
        x7e_after = next(r for r in self.store.tables['链接运营表'] if r['型号'] == 'X7e' and r['平台'] == 'Amazon')
        self.assertEqual(x7e_after['链接'], 'https://amazon.sa/honor-x7e')
        x9d_new = next(
            r for r in self.store.tables['链接运营表']
            if r['型号'] == 'X9D' and r['配置1'] == '12+512GB' and r['平台'] == 'Amazon'
        )
        self.assertEqual(x9d_new['链接'], 'https://amazon.sa/honor-x9d-512gb-new')

        # P0-2：从产品树加品（skipExisting=True）不得把已维护的 X7e 链接/店铺清零
        res_skip = ops_workbench.save_pre_links(self.store, {
            'skipExisting': True,
            'upserts': [
                {
                    'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'HONOR',
                    'model': 'X7e', 'c1': '8+256GB', 'shop': '', 'url': '',
                },
                {
                    'cc': 'SA', 'industry': '手机', 'platform': 'Noon', 'brand': 'HONOR',
                    'model': 'X7e', 'c1': '8+256GB', 'shop': '', 'url': '',
                },
            ],
        }, operator='editor')
        self.assertEqual(res_skip['skippedExisting'], 1)
        self.assertEqual(res_skip['savedLinks'], 1)
        x7e_preserved = next(r for r in self.store.tables['链接运营表'] if r['型号'] == 'X7e' and r['平台'] == 'Amazon')
        self.assertEqual(x7e_preserved['链接'], 'https://amazon.sa/honor-x7e')
        self.assertEqual(x7e_preserved['店铺'], '1P')

        # P0-3：非 http/https 的 javascript: 伪协议链接在校验层拒绝，且在导入层被净化剥离
        with self.assertRaises(WriteRejected):
            self.store.apply('采后确认表', [(1, {
                '行ID': '', '周': '2026W51', '国家': 'SA', '产业': '手机', '平台': 'Amazon',
                '品牌': 'HUAWEI', '型号': 'Pura 80', '配置1': '12+256GB', '配置2': '', '配置3': '', '配置4': '', '配置5': '',
                '问题类型': '需换链', '采集情况': 'XSS测试', '采集链接': 'javascript:alert(1)', '截图': '',
                '状态': '待确认', '处理结果': '', '新链接': '', '处理人': '', '处理时间': '', '备注': '',
            })], [], '非法采集链接测试', 'admin')

        xss_wb = _make_multi_sheet_xlsx([
            ('统计', ['指标', '值'], [{'指标': '周次', '值': '2026W51'}, {'指标': '国家', '值': 'Saudi Arabia'}]),
            ('未入全量_具体原因', ['platform', 'country_region', 'category', 'brand', 'model', 'sku', 'issue_type', '具体原因', 'URL'], [
                {'platform': 'Amazon', 'country_region': 'Saudi Arabia', 'category': 'Phone',
                 'brand': 'HUAWEI', 'model': 'Nova 14', 'sku': '12+256GB', 'issue_type': '需换链',
                 '具体原因': '测试非法URL过滤', 'URL': 'javascript:alert(1)'},
            ]),
        ])
        imp_xss = ops_workbench.import_post_review_workbook(self.store, xss_wb, operator='editor')
        self.assertEqual(imp_xss['imported'], 1)
        nova_post = next(r for r in self.store.tables['采后确认表'] if r['型号'] == 'Nova 14')
        self.assertEqual(nova_post['采集链接'], '')

        # P1-4：把已有行改到与另一已有行同规格同平台触发主键冲突时，错误提示严禁暴露 配置1..5 与内部行ID（L0000001 等）
        noon_x7e = next(
            r for r in self.store.tables['链接运营表']
            if r['型号'] == 'X7e' and r['平台'] == 'Noon'
        )
        with self.assertRaises(WriteRejected) as ctx:
            ops_workbench.save_pre_links(self.store, {
                'upserts': [{
                    'rowId': noon_x7e['行ID'],
                    'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'HONOR',
                    'model': 'X7e', 'c1': '8+256GB', 'url': '',
                }],
            }, operator='editor')
        err_msg = str(ctx.exception)
        self.assertIn('已存在', err_msg)
        # P1-1：单条撞键不回传冗余 results（避免前端 Toast 重复拼接），严禁暴露行ID或配置1..5
        self.assertEqual(ctx.exception.results, [])
        for forbidden in ('配置1', '配置2', '配置3', '配置4', '配置5', 'L000'):
            self.assertNotIn(forbidden, err_msg)

        # P1-4：验证爬虫原始串与导出回环解耦（5 组 V2.1 边界全覆盖，严禁颜色列污染或丢槽）
        self.assertEqual(
            ops_workbench.parse_sku_into_slots('平板', '6+128GB / PaperMatte', from_export=False),
            {'配置1': '6+128GB', '配置2': '', '配置3': '柔光屏', '配置4': '', '配置5': ''},
        )
        self.assertEqual(
            ops_workbench.parse_sku_into_slots('平板', '12+256GB / Cellular', from_export=False),
            {'配置1': '12+256GB', '配置2': '蜂窝', '配置3': '', '配置4': '', '配置5': ''},
        )
        for fe in (False, True):
            self.assertEqual(
                ops_workbench.parse_sku_into_slots('PC', '16+512GB / Core i7 / RTX 4060', from_export=fe),
                {'配置1': '16+512GB', '配置2': 'Core i7 / RTX 4060', '配置3': '', '配置4': '', '配置5': ''},
            )
        self.assertEqual(
            ops_workbench.parse_sku_into_slots('穿戴', '46mm / LTE / titanium / 曜石黑', from_export=True),
            {'配置1': '46mm', '配置2': 'LTE', '配置3': 'titanium', '配置4': '', '配置5': '曜石黑'},
        )
        self.assertEqual(
            ops_workbench.parse_sku_into_slots('音频', 'Starlight', from_export=True),
            {'配置1': '', '配置2': '', '配置3': '', '配置4': '', '配置5': 'Starlight'},
        )

        # P1-8：导出采后确认清单后再重导（含平板 + 穿戴中文颜色 + 音频英文颜色），完整保留 V2.1 配置1..5 不重复
        self.store.apply('采后确认表', [
            (1, {
                '行ID': '', '周': '2026W51', '国家': 'SA', '产业': '平板', '平台': 'Noon',
                '品牌': 'HUAWEI', '型号': 'MatePad Pro', '配置1': '12+512GB', '配置2': 'WiFi', '配置3': '柔光屏', '配置4': '', '配置5': '',
                '问题类型': '缺货', '采集情况': '缺货复核', '采集链接': 'https://noon.com/mp-pro', '截图': '',
                '状态': '待确认', '处理结果': '', '新链接': '', '处理人': '', '处理时间': '', '备注': '',
            }),
            (2, {
                '行ID': '', '周': '2026W51', '国家': 'SA', '产业': '穿戴', '平台': 'Noon',
                '品牌': 'HUAWEI', '型号': 'Watch GT 5', '配置1': '46mm', '配置2': 'LTE', '配置3': 'titanium', '配置4': '', '配置5': '曜石黑',
                '问题类型': '缺货', '采集情况': '穿戴颜色回环', '采集链接': 'https://noon.com/gt5-blk', '截图': '',
                '状态': '待确认', '处理结果': '', '新链接': '', '处理人': '', '处理时间': '', '备注': '',
            }),
            (3, {
                '行ID': '', '周': '2026W51', '国家': 'SA', '产业': '音频', '平台': 'Noon',
                '品牌': 'APPLE', '型号': 'AirPods Max', '配置1': '', '配置2': '', '配置3': '', '配置4': '', '配置5': 'Starlight',
                '问题类型': '缺货', '采集情况': '音频英文颜色回环', '采集链接': 'https://noon.com/apm-star', '截图': '',
                '状态': '待确认', '处理结果': '', '新链接': '', '处理人': '', '处理时间': '', '备注': '',
            }),
        ], [], '写入多产业采后回环样本', 'admin')
        post_xlsx = ops_workbench.export_post_review_xlsx(self.store, 'admin', cc='SA', week='2026W51')
        before_cnt = len([r for r in self.store.tables['采后确认表'] if r['型号'] in ('MatePad Pro', 'Watch GT 5', 'AirPods Max')])
        reimp = ops_workbench.import_post_review_workbook(
            self.store, post_xlsx, default_cc='SA', default_week='2026W51', operator='editor',
        )
        self.assertGreaterEqual(reimp['imported'], 3)
        after_rows = [r for r in self.store.tables['采后确认表'] if r['型号'] in ('MatePad Pro', 'Watch GT 5', 'AirPods Max')]
        self.assertEqual(len(after_rows), before_cnt)
        by_md = {r['型号']: r for r in after_rows}
        self.assertEqual((by_md['MatePad Pro']['配置1'], by_md['MatePad Pro']['配置2'], by_md['MatePad Pro']['配置3']), ('12+512GB', 'WiFi', '柔光屏'))
        self.assertEqual((by_md['Watch GT 5']['配置1'], by_md['Watch GT 5']['配置2'], by_md['Watch GT 5']['配置3'], by_md['Watch GT 5']['配置5']), ('46mm', 'LTE', 'titanium', '曜石黑'))
        self.assertEqual(by_md['AirPods Max']['配置5'], 'Starlight')


class OpsWorkbenchStage2Test(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-ops-stage2-test-')
        write_fixture(self.dir)
        self.store = Store(self.dir)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def _add_link(self, model='A6', c1='4+128GB', url='https://amazon.sa/a6-128'):
        ops_workbench.save_pre_links(self.store, {
            'upserts': [{
                'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'OPPO',
                'model': model, 'c1': c1, 'url': url, 'shop': '3P',
            }],
        }, operator='editor')
        view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        return next(r for r in view['rows'] if r['model'] == model and r['c1'] == c1)

    def _add_post(self, model='A6', c1='4+128GB', issue='需换链', week='2026W51', status='待确认'):
        self.store.apply('采后确认表', [(1, {
            '行ID': '', '周': week, '国家': 'SA', '产业': '手机', '平台': 'Amazon',
            '品牌': 'OPPO', '型号': model, '配置1': c1, '配置2': '', '配置3': '', '配置4': '', '配置5': '',
            '问题类型': issue, '采集情况': '阶段2核查', '采集链接': 'https://amazon.sa/wrong', '截图': 'evidence.png',
            '状态': status, '处理结果': '人工已核' if status == '已处理' else '', '新链接': '',
            '处理人': 'editor' if status == '已处理' else '', '处理时间': '2026-12-18 01:00:00' if status == '已处理' else '',
            '备注': '人工备注',
        })], [], '阶段2测试采后项', 'admin')

    def test_legacy_alias_requires_same_page_exact_slots_and_unique_current_record(self):
        pre = self._add_link('Reno 16 F')
        self._add_post('Reno 16F')
        post = next(r for r in self.store.tables['采后确认表'] if r['型号'] == 'Reno 16F')
        resolve = lambda item: ops_workbench._resolve_pre_target_locked(self.store, item)
        self.assertFalse(resolve(post)['preLinkId'])
        post['采集链接'] = pre['url']
        self.assertEqual(resolve(post)['preLinkId'], pre['rowId'])
        for patch in ({'国家': 'MY'}, {'配置2': '5G'}, {'型号': 'Reno 16 F+'}, {'选款': 'Gold'},
                      {'链接序号': '2'}, {'品牌': 'VIVO'}, {'平台': 'eBay'}, {'目标ID': 'unknown'}):
            self.assertFalse(resolve({**post, **patch})['preLinkId'], patch)
        # 不能用本次待写入的新网址为自己提供匹配证据。
        post['采集链接'] = 'https://example.com/unrelated'
        with self.assertRaises(ValueError):
            ops_workbench.resolve_post_review(self.store, {
                'rowId': post['行ID'], 'action': 'backfill_url', 'newUrl': pre['url'],
            }, operator='editor')
        post['采集链接'] = pre['url']
        for action in ('backfill_url', 'reopen', 'backfill_url'):
            ops_workbench.resolve_post_review(self.store, {
                'rowId': post['行ID'], 'action': action, 'newUrl': pre['url'] + '-updated',
            }, operator='editor')
            current = next(r for r in self.store.tables['采后确认表'] if r['行ID'] == post['行ID'])
            self.assertEqual(resolve(current)['preLinkId'], pre['rowId'])
            self.assertEqual(current['型号'], 'Reno 16F')

    def test_specific_material_disambiguates_shared_page_but_empty_material_does_not(self):
        exact = {'国家': 'AR', '产业': '穿戴', '平台': 'Mercado Libre', '品牌': 'HUAWEI', '型号': 'Band 11',
                 '配置3': 'polymer', '行ID': 'L001', '链接': 'https://example.com/band11'}
        generic = {**exact, '行ID': 'L002', '配置3': ''}
        self.store.tables['链接运营表'] = [generic, exact]
        post = {**exact, '行ID': 'Q001', '问题类型': '缺货', '采集链接': exact['链接']}
        resolve = lambda row: ops_workbench._resolve_pre_target_locked(self.store, row)
        self.assertEqual(resolve(post)['preLinkId'], exact['行ID'])
        self.assertEqual(resolve({**post, '配置3': ''})['status'], 'ambiguous')
        self.assertFalse(resolve({**post, '配置3': 'titanium'})['preLinkId'])
        self.assertFalse(resolve({**post, '采集链接': 'https://example.com/other'})['preLinkId'])
        self.store.tables['链接运营表'].append({**exact, '行ID': 'L003', '配置5': 'Gold'})
        self.assertFalse(resolve(post)['preLinkId'])

    def test_alias_channel_uses_country_specific_spelling_with_address(self):
        pre = {'国家': 'PL', '产业': '穿戴', '平台': 'Euro', '品牌': 'SAMSUNG', '型号': 'Galaxy Watch8',
               '配置1': '44mm', '行ID': 'L001', '链接': 'https://euro.pl/B?color=1'}
        self.store.tables['链接运营表'] = [pre]
        post = {**pre, '行ID': 'Q001', '平台': 'RTV Euro AGD', '型号': 'Galaxy Watch 8', '采集链接': pre['链接']}
        resolve = lambda row: ops_workbench._resolve_pre_target_locked(self.store, row)
        self.assertEqual(resolve(post)['preLinkId'], pre['行ID'])
        self.assertFalse(resolve({**post, '采集链接': 'https://euro.pl/B?color=2'})['preLinkId'])
        self.store.tables['链接运营表'].append({**pre, '行ID': 'L002', '型号': 'Galaxy Watch 8'})
        self.assertFalse(resolve(post)['preLinkId'])

    def test_prior_address_now_belongs_to_other_specific_sku_cannot_overwrite(self):
        self._add_link('A6')
        other = self._add_link('A6', '8+256GB', 'https://amazon.sa/wrong')
        self._add_post('A6', issue='缺货')
        post = next(r for r in self.store.tables['采后确认表'] if r['型号'] == 'A6')
        resolved = ops_workbench._resolve_pre_target_locked(self.store, post)
        self.assertEqual(resolved['status'], 'conflict')
        self.assertFalse(resolved['preLinkId'])
        for action in ('backfill_url', 'mark_na'):
            with self.assertRaises(ValueError):
                ops_workbench.resolve_post_review(self.store, {
                    'rowId': post['行ID'], 'action': action, 'newUrl': 'https://amazon.sa/new',
                }, operator='editor')
        self.assertEqual(next(r for r in self.store.tables['链接运营表'] if r['行ID'] == other['rowId'])['链接'], other['url'])
        self.assertEqual(post['状态'], '待确认')
        post['问题类型'] = '需换链'
        with self.assertRaisesRegex(ValueError, '更正的链接'):
            ops_workbench.resolve_post_review(self.store, {
                'rowId': post['行ID'], 'action': 'backfill_url', 'newUrl': other['url'],
            }, operator='editor')

    def _mapping_rows(self, workbook, model):
        _, rows, _ = xlsx_io.read_xlsx_rows(workbook, '_采集目标映射')
        return [r for _, r in rows if json.loads(r['完整键'])['model'] == model]

    def test_return_accepts_iso_aliases_and_ignores_only_excel_encoding_differences(self):
        self.assertEqual(ops_workbench.normalize_country('Romania', self.store), 'RO')
        self.assertEqual(ops_workbench.normalize_country('ROU', self.store), 'RO')
        self.assertTrue(xlsx_io.same_excel_url('https://example.com/?a=%7B%22id%22%7d', 'https://example.com/?a={"id"}'))
        for a, b in [('a%26b', 'a&b'), ('a%2Fb', 'a/b'), ('x#red', 'x#blue'), ('aa%23b', 'aa#b'), ('a+b', 'a%20b')]:
            self.assertFalse(xlsx_io.same_excel_url('https://example.com/' + a, 'https://example.com/' + b))
        self.assertEqual(ops_workbench._return_url({'链接': '打开'}, {'链接': 'https://example.com'}, '链接'),
                         'https://example.com')
        self.assertEqual(ops_workbench._return_url({'链接': ''}, {'截图': 'https://example.com'}, '链接'), '')
        with self.assertRaisesRegex(ValueError, '超链接'):
            ops_workbench._return_url({'链接': 'https://example.com/1'}, {'链接': 'https://example.com/2'}, '链接')

    def test_post_import_uses_return_scope_not_the_selected_filter(self):
        full = {'period': '2026-12-09', 'country_region': 'Saudi Arabia'}
        issue = {'品类': '手机', '平台': 'Amazon', '品牌': 'OPPO', '型号': 'A6', '型号规格': '4+128GB'}
        workbook = _make_multi_sheet_xlsx([
            ('全量数据', list(full), [full]),
            ('WRONG_PRODUCT', list(issue), [issue]),
        ])
        for selected in ('', 'MY'):
            with self.subTest(selected=selected):
                result = ops_workbench.import_post_review_workbook(self.store, workbook, selected, '2026W51')
                self.assertEqual(result['imported'], 1)
                self.assertEqual([(r['国家'], r['周']) for r in self.store.tables['采后确认表']], [('SA', '2026W50')])

    def test_missing_scope_never_guesses_a_country_or_week_in_a_mixed_file(self):
        first = {'period': '2026-12-09', 'country_region': 'SA'}
        other = {'period': '2026-12-16', 'country_region': 'MY'}
        issue = {'品类': '手机', '平台': 'Amazon', '品牌': 'OPPO', '型号': 'A6', '型号规格': '4+128GB'}
        workbook = _make_multi_sheet_xlsx([
            ('全量数据', list(first), [first, other]),
            ('OUT_OF_STOCK', list(issue) + list(first), [dict(issue, **first), dict(issue, 型号='A7')]),
        ])
        result = ops_workbench.import_post_review_workbook(self.store, workbook, 'SA', '2026W51')
        self.assertEqual(result['skippedIncomplete'], 1)
        self.assertEqual([(r['型号'], r['周']) for r in self.store.tables['采后确认表']], [('A6', '2026W50')])

    def test_non_exception_sheet_and_csv_cannot_create_fake_link_issues(self):
        row = {'产业': '手机', '国家': 'SA', '平台': 'Amazon', '品牌': 'OPPO', '型号': 'A6', '价格': '99'}
        for raw in [xlsx_io.write_xlsx(list(row), [row]), (','.join(row) + '\n' + ','.join(row.values())).encode()]:
            with self.assertRaisesRegex(ValueError, '问题类型|异常清单'):
                ops_workbench.import_post_review_workbook(self.store, raw, 'SA', '2026W51')
        self.assertFalse(self.store.tables['采后确认表'])

    def test_post_csv_and_excel_preserve_same_fields_and_ignore_untyped_rows(self):
        row = {'产业': '手机', '国家': 'SA', '平台': 'Amazon', '品牌': 'OPPO', '型号': 'A6', '周次': '2026-W1',
               '问题类型': '缺货', '链接': 'https://example.com/out', '具体原因': '库存不足', '截图命名': 'A6.png'}
        unknown = dict(row, 型号='A7', 问题类型='')
        csv = '\n'.join([','.join(row), ','.join(row.values()), ','.join(unknown.values())]).encode()
        for raw in [csv, xlsx_io.write_xlsx(list(row), [row, unknown])]:
            result = ops_workbench.import_post_review_workbook(self.store, raw, 'SA', '2026W51')
            self.assertEqual(result['skippedIncomplete'], 1)
            self.assertEqual([(r['周'], r['采集链接'], r['采集情况'], r['截图']) for r in self.store.tables['采后确认表']],
                             [('2026W01', row['链接'], row['具体原因'], row['截图命名'])])

    def test_post_bad_explicit_scope_does_not_inherit_filter(self):
        row = {'产业': '手机', '国家': 'SA', '平台': 'Amazon', '品牌': 'OPPO', '型号': 'A6',
               '周': '2026W50', '问题类型': '异常价'}
        for bad in [dict(周='2026W510'), dict(周='2025W53'), dict(周='2026-02-31'), dict(国家='拼写有误'),
                    dict(问题类型='正常')]:
            with self.subTest(bad=bad):
                wb = xlsx_io.write_xlsx(list(row), [dict(row, **bad)])
                with self.assertRaises(ValueError):
                    ops_workbench.import_post_review_workbook(self.store, wb, 'SA', '2026W51')
        self.assertFalse(self.store.tables['采后确认表'])

    def test_post_imported_row_id_cannot_change_another_business_key(self):
        self._add_post()
        row = dict(self.store.tables['采后确认表'][0], 型号='A7')
        ops_workbench.import_post_review_workbook(self.store, xlsx_io.write_xlsx(list(row), [row]))
        self.assertEqual(sorted(r['型号'] for r in self.store.tables['采后确认表']), ['A6', 'A7'])

    def test_memstore_pair_roundtrip_and_conservative_single_value(self):
        expected_pair = {'配置1': '4+128GB', '配置2': '', '配置3': '', '配置4': '', '配置5': ''}
        for from_export in (False, True):
            with self.subTest(from_export=from_export):
                self.assertEqual(
                    ops_workbench.parse_sku_into_slots('手机', '4GB + 128GB', from_export=from_export),
                    expected_pair,
                )
        self.assertEqual(
            ops_workbench.parse_sku_into_slots('手机', '16GB + 1TB')['配置1'],
            '16+1TB',
        )
        self.assertEqual(ops_workbench.parse_sku_into_slots('手机', '128GB')['配置1'], '128GB')
        self.assertEqual(ops_workbench._extract_post_slots('手机', {'规格': '4GB + 128GB'})['配置1'], '4+128GB')

    def test_legacy_post_proof_reuses_one_id_and_keeps_distinct_sources(self):
        url = self._add_link()['url']
        self._add_post(c1='', issue='缺货')
        self._add_post(issue='缺货')
        old, current = self.store.tables['采后确认表']
        raw = []
        for suffix, row in [('G', old), ('B', current)]:
            row.update({'采集链接': url, '截图': suffix + '.png', '备注': '不可采_没货 · ' + suffix})
            raw.append({'row_key': suffix, 'platform': 'Amazon', 'category': 'Phone', 'brand': 'OPPO',
                        'model': 'A6', 'sku': '4+128 ' + ('Gold' if suffix == 'G' else 'Black'),
                        'reason': row['采集情况'], 'URL': url, 'screenshot_name': row['截图']})
        book = _make_multi_sheet_xlsx([('不可采_没货', list(raw[0]), raw)])
        version = self.store.tables_version()
        with self.assertRaises(VersionConflict):
            ops_workbench.import_post_review_workbook(self.store, book, 'SA', '2026W51', expected_version='stale')
        self.assertEqual(len(self.store.tables['采后确认表']), 2)
        for merged in (1, 0):
            result = ops_workbench.import_post_review_workbook(self.store, book, 'SA', '2026W51',
                                                              expected_version=version if merged else None)
            self.assertEqual(result['mergedLegacy'], merged)
            self.assertEqual(len(self.store.tables['采后确认表']), 1)
            only = self.store.tables['采后确认表'][0]
            self.assertEqual(only['行ID'], current['行ID'])
            refs = json.loads(only['来源引用'])['sources']
            self.assertEqual({e['screenshot'] for e in refs}, {'G.png', 'B.png'})
            self.assertEqual(next(e for e in refs if e['row_key'] == 'G')['legacy_post_id'], old['行ID'])
        self.assertEqual(result['summary']['unchanged'], 1)
        saved = ops_workbench.export_post_review_xlsx(self.store, 'admin', 'SA', '2026W51')
        self.assertEqual(ops_workbench.import_post_review_workbook(self.store, saved)['summary']['unchanged'], 1)

    def test_legacy_post_does_not_move_other_capacity_manual_edits_or_ambiguous_source(self):
        self._add_post(c1='128GB', issue='缺货')
        row = self.store.tables['采后确认表'][0]
        old = {**row, '备注': '不可采_没货 · G'}
        source = ops_workbench._source_ref('不可采_没货', 3, 'G', old['截图'], 'batch_123', url=old['采集链接'])
        new = {**old, '行ID': '', '配置1': '4+128GB', '来源引用': ops_workbench._encode_source_evidence([source])}
        align = ops_workbench._align_legacy_post_rows

        def key(r):
            return T.row_key_of('采后确认表', r)

        for change in ({'配置1': '512GB'}, {'配置1': '8+128GB'}, {'采集情况': '不同说明'}, {'备注': '已看过'},
                       {'处理人': 'admin'}, {'状态': '已处理'}, {'采集批次': 'x'}, {'截图': 'other.png'}):
            with self.subTest(change=change):
                other = {**old, **change}
                existing = {key(other): other}
                self.assertEqual(align(existing, [(1, new)], set(), set(), set()), ({}, []))
                self.assertEqual(existing, {key(other): other})
        prior = {key(old): old}
        self.assertEqual(align(prior, [(1, new), (2, new)], set(), set(), set()), ({}, []))
        self.assertEqual(align(prior, [(1, new)], set(), set(), set()), ({old['行ID']: key(new)}, []))
        self.assertEqual(prior, {key(new): old})

    def test_reimport_recovers_legacy_discount_capacity_by_exact_evidence(self):
        url = 'https://amazon.sa/phones/shared'
        full = [{'period': '2026-12-16', 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
                 'brand': 'OPPO', 'model': 'A6', 'sku': sku, 'sell_local': price,
                 'screenshot_name': key + '.png', 'URL': url}
                for key, sku, price in [('AA', '4+128GB', '100'), ('BB', '8+256GB', '150')]]
        disc = [{**{k: r[k] for k in ('platform', 'country_region', 'category', 'sell_local', 'screenshot_name', 'URL')},
                 'row_key': r['screenshot_name'][:-4]} for r in full]
        workbook = _make_multi_sheet_xlsx([
            ('全量数据', list(full[0]), full),
            ('高折扣加强复核', list(disc[0]), list(reversed(disc))),
        ])
        self._add_post(c1='8+256GB', issue='异常价')
        old = self.store.tables['采后确认表'][0]
        old.update({'截图': 'AA.png', '采集情况': '实抓价 100', '采集链接': url, '备注': '高折扣加强复核 · AA'})
        old_id = old['行ID']
        for _ in range(2):
            ops_workbench.import_post_review_workbook(self.store, workbook, 'SA', '2026W51')
            rows = self.store.tables['采后确认表']
            self.assertEqual(len(rows), 2)
            by_shot = {r['截图']: r for r in rows}
            self.assertEqual(by_shot['AA.png']['行ID'], old_id)
            self.assertEqual(by_shot['AA.png']['配置1'], '4+128GB')
            self.assertEqual(by_shot['BB.png']['配置1'], '8+256GB')
            self.assertEqual(by_shot['BB.png']['备注'], '高折扣加强复核 · BB')
            self.assertNotEqual(by_shot['BB.png']['行ID'], old_id)

    def test_discount_capacity_repair_preserves_manual_rows_and_ambiguous_evidence(self):
        self._add_post(c1='512GB', issue='异常价')
        old = {**self.store.tables['采后确认表'][0], '截图': 'AA.png', '采集情况': '实抓价 100',
               '采集链接': 'https://amazon.sa/same', '备注': '高折扣加强复核 · AA'}
        new = {**old, '行ID': '', '配置1': '4+128GB'}
        align = ops_workbench._align_legacy_discount_capacity

        def key(row):
            return T.row_key_of('采后确认表', row)

        for change in ({'状态': '已处理'}, {'处理人': 'editor'}, {'备注': '人工备注'},
                       {'来源引用': '{"version":1}'}, {'清单快照': 'snap'}, {'目标ID': 't'},
                       {'采集情况': '实抓价 101'}, {'采集链接': 'https://amazon.sa/other'},
                       {'截图': 'BB.png'}, {'配置2': '5G'}, {'周': '2026W50'}):
            with self.subTest(change=change):
                row = {**old, **change}
                records = {key(row): row}
                self.assertEqual(align(records, [(1, new)], {1}), {})
                self.assertEqual(records, {key(row): row})

        other = {**old, '配置1': '6+256GB', '行ID': 'Q0000999', '备注': '高折扣加强复核 · BB'}
        for extra in (other, {**new, '行ID': 'Q0000998', '截图': 'CC.png'}):
            records = {key(old): old, key(extra): extra}
            self.assertEqual(align(records, [(1, new)], {1}), {})
            self.assertEqual(len(records), 2)
        self.assertEqual(align({key(old): old}, [(1, new), (2, other)], {1, 2}), {})
        self.assertEqual(align({key(old): old}, [(1, new)], set()), {})
        records = {key(old): old}
        self.assertEqual(align(records, [(1, new)], {1}), {old['行ID']: key(new)})
        self.assertEqual(records, {key(new): old})

    def test_discount_uses_unique_scoped_screenshot_candidate(self):
        pre = self._add_link()
        url = 'https://amazon.sa/shared-multi-sku'
        workbook = _make_multi_sheet_xlsx([
            ('统计', ['指标', '值'], [{'指标': '周次', '值': '2026W51'}, {'指标': '国家', '值': 'SA'}]),
            ('全量数据', ['period', 'platform', 'country_region', 'category', 'brand', 'model', 'sku', 'Platform selling_price_local', 'screenshot_name', 'URL'], [
                {'period': '2026-12-16', 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
                 'brand': 'OPPO', 'model': 'A6', 'sku': '4GB + 128GB', 'Platform selling_price_local': '100',
                 'screenshot_name': 'shot-good.png', 'URL': url},
                {'period': '2026-12-16', 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
                 'brand': 'OPPO', 'model': 'A6', 'sku': '8+256GB', 'Platform selling_price_local': '100',
                 'screenshot_name': 'shot-other.png', 'URL': url},
            ]),
            ('高折扣加强复核', ['row_key', 'platform', 'country_region', 'category', 'sell_local', 'rrp_local', 'discount', 'flag', 'screenshot_name', 'URL'], [
                {'row_key': 'DISC_GOOD', 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
                 'sell_local': '100', 'rrp_local': '1000', 'discount': '-0.9', 'flag': '折扣率≤-51%',
                 'screenshot_name': 'shot-good.png', 'URL': url},
            ]),
        ])
        ops_workbench.import_post_review_workbook(self.store, workbook, operator='editor')
        view = ops_workbench.build_post_review_view(self.store, 'admin', cc='SA', week='2026W51', status='待确认')
        item = next(x for x in view['items'] if x['issueType'] == '异常价')
        self.assertEqual(item['c1'], '4+128GB')
        self.assertEqual(item['matchStatus'], 'matched')
        self.assertEqual(item['preLinkId'], pre['rowId'])
        evidence = json.loads(self.store.tables['采后确认表'][-1]['来源引用'])
        self.assertEqual(evidence['sources'][0]['sheet'], '高折扣加强复核')
        self.assertEqual(evidence['sources'][0]['screenshot'], 'shot-good.png')

    def test_discount_screenshot_price_conflict_blocks_target_and_write(self):
        pre = self._add_link()
        url = 'https://amazon.sa/price-conflict'
        workbook = _make_multi_sheet_xlsx([
            ('统计', ['指标', '值'], [{'指标': '周次', '值': '2026W51'}, {'指标': '国家', '值': 'SA'}]),
            ('全量数据', ['period', 'platform', 'country_region', 'category', 'brand', 'model', 'sku', 'Platform selling_price_local', 'screenshot_name', 'URL'], [
                {'period': '2026-12-16', 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
                 'brand': 'OPPO', 'model': 'A6', 'sku': '4+128GB', 'Platform selling_price_local': '100',
                 'screenshot_name': 'price-conflict.png', 'URL': url},
            ]),
            ('高折扣加强复核', ['row_key', 'platform', 'country_region', 'category', 'sell_local', 'screenshot_name', 'URL'], [
                {'row_key': 'PRICE_CONFLICT', 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
                 'sell_local': '101', 'screenshot_name': 'price-conflict.png', 'URL': url},
            ]),
        ])
        ops_workbench.import_post_review_workbook(self.store, workbook, operator='editor')
        view = ops_workbench.build_post_review_view(self.store, 'admin', cc='SA', week='2026W51', status='待确认')
        item = next(x for x in view['items'] if x['issueType'] == '异常价')
        self.assertEqual(item['matchStatus'], 'conflict')
        self.assertEqual(item['matchReason'], 'screenshot_price_conflict')
        self.assertEqual(item['preLinkId'], '')
        with self.assertRaisesRegex(ValueError, '截图价格冲突'):
            ops_workbench.resolve_post_review(self.store, {
                'rowId': item['rowId'], 'action': 'backfill_url', 'newUrl': 'https://amazon.sa/must-not-write',
            }, operator='editor')
        self.assertEqual(
            next(r for r in self.store.tables['链接运营表'] if r['行ID'] == pre['rowId'])['链接'],
            pre['url'],
        )

    def test_discount_same_price_candidates_stay_ambiguous_without_screenshot(self):
        self._add_link()
        self._add_link(c1='8+256GB', url='https://amazon.sa/a6-256')
        url = 'https://amazon.sa/same-price-multi'
        full_cols = ['period', 'platform', 'country_region', 'category', 'brand', 'model', 'sku', 'Platform selling_price_local', 'URL']
        workbook = _make_multi_sheet_xlsx([
            ('统计', ['指标', '值'], [{'指标': '周次', '值': '2026W51'}, {'指标': '国家', '值': 'SA'}]),
            ('全量数据', full_cols, [
                {'period': '2026-12-16', 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
                 'brand': 'OPPO', 'model': 'A6', 'sku': sku, 'Platform selling_price_local': '100', 'URL': url}
                for sku in ('4+128GB', '8+256GB')
            ]),
            ('高折扣加强复核', ['row_key', 'platform', 'country_region', 'category', 'brand', 'model', 'sell_local', 'URL'], [
                {'row_key': 'AMBIGUOUS', 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
                 'brand': 'OPPO', 'model': 'A6', 'sell_local': '100', 'URL': url},
            ]),
        ])
        ops_workbench.import_post_review_workbook(self.store, workbook, operator='editor')
        view = ops_workbench.build_post_review_view(self.store, 'admin', cc='SA', week='2026W51', status='待确认')
        item = next(x for x in view['items'] if x['issueType'] == '异常价')
        self.assertEqual(item['matchStatus'], 'ambiguous')
        self.assertEqual(item['matchReason'], 'same_price_multiple_candidates')
        self.assertEqual(item['preLinkId'], '')
        self.assertEqual(len(item['matchCandidates']), 2)

    def test_shared_resolver_rejects_unmatched_ambiguous_and_spec_conflict_writes(self):
        self._add_link()
        self._add_link(c1='8+256GB', url='https://amazon.sa/a6-256')
        self._add_post(c1='4+256GB', issue='需换链')
        self._add_post(c1='', issue='缺货')
        self._add_post(model='Missing Model', c1='4+128GB', issue='异常价')
        view = ops_workbench.build_post_review_view(self.store, 'admin', cc='SA', week='2026W51', status='待确认')
        by_issue = {x['issueType']: x for x in view['items']}
        self.assertEqual(by_issue['需换链']['matchStatus'], 'conflict')
        self.assertEqual(by_issue['缺货']['matchStatus'], 'ambiguous')
        self.assertEqual(by_issue['异常价']['matchStatus'], 'unmatched')
        before = len(self.store.tables['链接运营表'])
        for issue in ('需换链', '缺货', '异常价'):
            with self.subTest(issue=issue):
                with self.assertRaises(ValueError):
                    ops_workbench.resolve_post_review(self.store, {
                        'rowId': by_issue[issue]['rowId'], 'action': 'backfill_url',
                        'newUrl': f'https://amazon.sa/forbidden-{issue}',
                    }, operator='editor')
        self.assertEqual(len(self.store.tables['链接运营表']), before)

    def test_pre_view_returns_every_open_hint_and_keeps_done_closed(self):
        pre = self._add_link(model='Multi Hint')
        self._add_post(model='Multi Hint', issue='需换链', week='2026W50')
        self._add_post(model='Multi Hint', issue='缺货', week='2026W51')
        self._add_post(model='Multi Hint', issue='异常价', week='2026W51', status='已处理')
        view = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')
        row = next(r for r in view['rows'] if r['rowId'] == pre['rowId'])
        self.assertEqual(row['postHintCount'], 2)
        self.assertEqual(len(row['postHints']), 2)
        self.assertEqual({h['issueType'] for h in row['postHints']}, {'需换链', '缺货'})
        self.assertEqual(row['postHint'], row['postHints'][0])
        self.assertNotIn('异常价', {h['issueType'] for h in row['postHints']})

    def test_completed_review_rejects_stale_actions_and_reuses_open_recrawl(self):
        task = dict(self.store.tables['补采任务'][0])
        post = {k: task[k] for k in ('产业', '品牌', '型号', '配置1', '平台', '周')}
        post.update(国家=task['国家编码'], 问题类型='异常价', 采集情况='新回传', 状态=T.POST_REVIEW_OPEN)
        self.store.apply('采后确认表', [(1, post)])
        rid = self.store.tables['采后确认表'][0]['行ID']

        def resolve(action):
            return ops_workbench.resolve_post_review(self.store, dict(rowId=rid, action=action), 'operator')

        self.assertEqual(resolve('create_recrawl')['recrawlId'], task['行ID'])
        self.assertEqual(self.store.tables['补采任务'], [task])
        version = self.store.tables_version()
        for action in ('create_recrawl', 'mark_na', 'keep_url'):
            with self.subTest(action=action), self.assertRaisesRegex(ValueError, '已处理'):
                resolve(action)
        self.assertEqual(self.store.tables_version(), version)
        resolve('reopen')
        with self.assertRaisesRegex(ValueError, '待确认'):
            resolve('reopen')
        self.assertEqual(resolve('keep_url')['resolution'], '维持原链')

    def _old_addresses(self, addresses):
        rows = [{'row_key': key, 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
                 'brand': 'OPPO', 'model': 'A6', 'sku': '4GB + 128GB', 'issue_type': '需换链接',
                 '具体原因': f'原始说明 {key}', 'screenshot_name': f'{key}.png', 'URL': address}
                for key, address in addresses]
        raw = _make_multi_sheet_xlsx([('未入全量_具体原因', list(rows[0]), rows)])
        return ops_workbench.import_post_review_workbook(self.store, raw, default_week='2026W51')

    def test_legacy_urls_keep_each_source_and_prefer_current_page_over_file_order(self):
        current = self._add_link()
        urls = [('wrong', 'https://amazon.sa/legacy'), ('now', current['url'])]
        self._old_addresses(urls)
        row, = self.store.tables['采后确认表']
        self.assertEqual((row['采集链接'], row['截图'], row['采集情况']), (current['url'], 'now.png', '原始说明 now'))
        sources = json.loads(row['来源引用'])['sources']
        self.assertEqual([(v['row_key'], v['url'], v['summary']) for v in sources],
                         [(k, u, f'原始说明 {k}') for k, u in urls])
        self.assertEqual(self._old_addresses(urls)['summary']['update'], 0)
        from_export = ops_workbench.export_post_review_xlsx(self.store, 'admin', cc='SA', week='2026W51')
        self.assertEqual(ops_workbench.import_post_review_workbook(self.store, from_export)['summary']['update'], 0)

    def test_newly_replaced_multi_url_keeps_original_evidence_on_reopen(self):
        current = self._add_link()
        self._old_addresses([('backup', 'https://amazon.sa/b'), ('main', current['url'])])
        row, = self.store.tables['采后确认表']
        for action in ('backfill_url', 'reopen'):
            ops_workbench.resolve_post_review(self.store, {
                'rowId': row['行ID'], 'action': action, 'newUrl': 'https://amazon.sa/new',
            }, 'operator')
            saved, = self.store.tables['采后确认表']
            self.assertEqual(saved['采集链接'], current['url'])
            self.assertEqual(saved['来源引用'], row['来源引用'])
            self.assertEqual(ops_workbench._resolve_pre_target_locked(self.store, saved)['preLinkId'], current['rowId'])

    def test_legacy_multi_url_cannot_replace_an_unrelated_current_page(self):
        current = self._add_link()
        self._old_addresses([('a', 'https://amazon.sa/a'), ('b', 'https://amazon.sa/b')])
        row, = self.store.tables['采后确认表']
        with self.assertRaisesRegex(ValueError, '无法写回'):
            ops_workbench.resolve_post_review(self.store, {
                'rowId': row['行ID'], 'action': 'backfill_url', 'newUrl': 'https://amazon.sa/n',
            }, 'operator')
        self.assertTrue(any(r['链接'] == current['url'] for r in self.store.tables['链接运营表']))

    def test_legacy_return_can_separate_two_real_links_by_exact_url_and_full_key(self):
        current = self._add_link()
        second = 'https://amazon.sa/other?variant=2'
        # 模拟迁移前的只读证据，现行入口不再能创建第二地址。
        seed = next(r for r in self.store.tables['链接运营表'] if r['行ID'] == current['rowId'])
        self.store.tables['链接运营表'].append(dict(seed, 行ID='L0987654', 链接=second, 链接序号='2'))
        urls = [('b', second), ('a', current['url'])]
        self.assertEqual(self._old_addresses(urls)['imported'], 2)
        view = ops_workbench.build_post_review_view(self.store, 'admin', cc='SA', week='2026W51')
        self.assertEqual({x['url']: (x['matchStatus'], x['linkNo'], x['preLinkUrl']) for x in view['items']}, {
            current['url']: ('matched', '', current['url']), second: ('matched', '2', second),
        })
        self.assertEqual(self._old_addresses(urls)['summary']['unchanged'], 2)

    def test_duplicate_import_merges_controlled_sources_without_reopening_done(self):
        cols = ['row_key', 'platform', 'country_region', 'category', 'brand', 'model', 'sku', 'issue_type', '具体原因', 'screenshot_name', 'URL']
        rows = [
            {'row_key': row_key, 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
             'brand': 'OPPO', 'model': 'Source Merge', 'sku': '4GB + 128GB', 'issue_type': '需换链接',
             '具体原因': '同键两条证据', 'screenshot_name': shot, 'URL': 'https://amazon.sa/source-merge'}
            for row_key, shot in (('SOURCE_A', 'a.png'), ('=1+1', 'b.png'))
        ]
        workbook = _make_multi_sheet_xlsx([
            ('统计', ['指标', '值'], [{'指标': '周次', '值': '2026W51'}, {'指标': '国家', '值': 'SA'}]),
            ('未入全量_具体原因', cols, rows),
        ])
        ops_workbench.import_post_review_workbook(self.store, workbook, operator='editor')
        stored = next(r for r in self.store.tables['采后确认表'] if r['型号'] == 'Source Merge')
        evidence = json.loads(stored['来源引用'])
        self.assertEqual(len(evidence['sources']), 2)
        self.assertEqual({s['screenshot'] for s in evidence['sources']}, {'a.png', 'b.png'})
        self.assertTrue(all(not s['row_key'].startswith(('=', '+', '-', '@')) for s in evidence['sources']))
        view = ops_workbench.build_post_review_view(self.store, 'admin', cc='SA', week='2026W51', status='待确认')
        item = next(x for x in view['items'] if x['model'] == 'Source Merge')
        ops_workbench.resolve_post_review(self.store, {
            'rowId': item['rowId'], 'action': 'confirm_oos', 'note': '人工结论保持不变',
        }, operator='editor')
        ops_workbench.import_post_review_workbook(self.store, workbook, operator='editor')
        stored2 = next(r for r in self.store.tables['采后确认表'] if r['型号'] == 'Source Merge')
        self.assertEqual(stored2['状态'], '已处理')
        self.assertEqual(stored2['处理结果'], '确认当前缺货')
        self.assertEqual(stored2['备注'], '人工结论保持不变')
        self.assertEqual(len(json.loads(stored2['来源引用'])['sources']), 2)
        self.assertEqual(ops_workbench._parse_source_evidence('{bad-json')['sources'], [])

    def test_pre_export_has_persistent_opaque_identity_and_hidden_mapping(self):
        pre = self._add_link(model='Identity Phone')
        first = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        visible_cols, _, _ = xlsx_io.read_xlsx_rows(first, '手机')
        self.assertNotIn('target_id', visible_cols)
        self.assertNotIn('snapshot_id', visible_cols)
        mapping1 = self._mapping_rows(first, 'Identity Phone')
        self.assertEqual(len(mapping1), 1)
        self.assertTrue(mapping1[0]['target_id'].startswith('tgt_'))
        self.assertNotEqual(mapping1[0]['target_id'], pre['rowId'])
        with zipfile.ZipFile(io.BytesIO(first)) as zf:
            workbook_root = ET.fromstring(zf.read('xl/workbook.xml'))
        hidden_sheet = next(
            el for el in workbook_root.iter('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}sheet')
            if el.get('name') == '_采集目标映射'
        )
        self.assertEqual(hidden_sheet.get('state'), 'veryHidden')

        second = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        mapping2 = self._mapping_rows(second, 'Identity Phone')
        self.assertEqual(mapping2[0]['target_id'], mapping1[0]['target_id'])
        self.assertNotEqual(mapping2[0]['snapshot_id'], mapping1[0]['snapshot_id'])
        rebuilt = Store(self.dir)
        third = ops_workbench.export_pre_links_xlsx(rebuilt, 'SA', '手机')
        self.assertEqual(self._mapping_rows(third, 'Identity Phone')[0]['target_id'], mapping1[0]['target_id'])

        ops_workbench.save_pre_links(rebuilt, {'deletes': [pre['rowId']]}, operator='editor')
        ops_workbench.export_pre_links_xlsx(rebuilt, 'SA', '手机')
        ops_workbench.save_pre_links(rebuilt, {
            'upserts': [{
                'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'OPPO',
                'model': 'Identity Phone', 'c1': '4+128GB', 'url': pre['url'], 'shop': '3P',
            }],
        }, operator='editor')
        recreated_view = ops_workbench.build_pre_links_view(rebuilt, 'operator', 'SA', '手机')
        recreated = next(r for r in recreated_view['rows'] if r['model'] == 'Identity Phone')
        fourth = ops_workbench.export_pre_links_xlsx(rebuilt, 'SA', '手机')
        mapping4 = self._mapping_rows(fourth, 'Identity Phone')
        self.assertEqual(len(mapping4), 1)
        self.assertNotEqual(mapping4[0]['target_id'], mapping1[0]['target_id'])
        self.assertEqual(recreated['rowId'], pre['rowId'])

    def test_single_url_and_five_fields_only_on_save_export_and_return(self):
        first = self._add_link(model='Detail Pair')
        before = self.store.tables_version()
        for bad in ({'linkNo': '2'}, {'option': 'Special'}, {'newAddress': True}, {'链接序号': '11'},
                    {'选款': 'Special'}, {'url': first['url'] + '\nhttps://amazon.sa/second'}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                ops_workbench.save_pre_links(self.store, {'upserts': [{**first, **bad}]}, 'editor')
        for field in ('Amazon · 2', 'Amazon · 10'):
            with self.assertRaises(ValueError):
                ops_workbench.save_pre_links(self.store, {'upserts': [{**first, 'rowId': '', 'platform': field}]}, 'editor')
        with self.assertRaises(ValueError):
            ops_workbench.save_pre_links(self.store, {'upserts': [first, {**first, 'rowId': '', 'url': 'https://amazon.sa/b'}]}, 'editor')
        self.assertEqual(self.store.tables_version(), before)
        # 明确配置不同方可分行。同品牌的传播名可以被准确导回原型号。
        self.store.apply('产品树', [(1, dict(产业='手机', 品牌='OPPO', 型号='Detail Pair', 传播名='OPPO Pair', 配置1=first['c1']))])
        ops_workbench.save_pre_links(self.store, {'upserts': [
            {**first, 'model': 'OPPO Pair', 'rowId': '', 'c5': 'Gold', 'url': 'https://amazon.sa/gold'}]}, 'editor')
        book = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        heads, numbered, _ = xlsx_io.read_xlsx_rows(book, '手机')
        self.assertEqual(heads[:7], ['品牌', '产品名称', *T.CONFIG_COLS])
        self.assertFalse(set(heads) & set(T.LINK_DETAIL_COLS))
        found = {r['配置5']: r['Amazon'] for _, r in numbered if r['产品名称'] == 'OPPO Pair'}
        self.assertEqual(found, {'': first['url'], 'Gold': 'https://amazon.sa/gold'})
        result = ops_workbench.import_pre_links_workbook(self.store, book, 'SA')
        self.assertFalse(result['issues'])
        self.assertEqual(len([r for r in self.store.tables['链接运营表'] if r['型号'] == 'Detail Pair']), 2)
        self.assertFalse(any(r['型号'] == 'OPPO Pair' for r in self.store.tables['链接运营表']))

    def test_link_sheet_rejects_multiline_and_changed_legacy_address(self):
        first = self._add_link(model='Append Pair')
        digest = ops_workbench.reconciliation.sheet_digest
        tree = ['手机', 'OPPO', 'Append Pair', first['c1']]
        def book(url, header='Amazon', before=None, *, primary=None):
            headings = ['品类', '产品名称', '规格', '上周采集', 'Amazon']
            extra = [] if header == 'Amazon' else [header]
            labels = ['Amazon'] + extra
            cols = headings + extra + ['产品编号', '产品校验'] + ['校验·' + h for h in labels]
            cells = ['手机', 'OPPO Append Pair', first['c1'], ''] + ([primary or first['url']] if extra else []) + [url]
            cells.extend(['P0110', digest('SA', 'P0110', *tree)])
            cells.extend(digest('SA', 'P0110', h, first['url'] if h == 'Amazon' else before or '') for h in labels)
            return _make_multi_sheet_xlsx([
                ('公共产品树', ['树'] + [''] * 4, [[''] * 5, ['产品编号', '品类', '品牌', '型号', '关注规格'], ['P0110', *tree]]),
                ('SA', ['表'] + [''] * (len(cols) - 1), [[''] * len(cols), cols, cells]),
            ])

        load = lambda data: ops_workbench.import_pre_links_workbook(self.store, data, 'SA')
        appended = first['url'] + '\nhttps://amazon.sa/secondary'
        for label in ('Amazon 2', 'Amazon · 2'):
            with self.assertRaises(ValueError):
                load(book('', label, primary=appended))
            with self.assertRaises(ValueError):
                load(book('https://amazon.sa/new-secondary', label))
        with self.assertRaises(ValueError):
            load(book(appended))
        self.assertEqual(load(book(first['url']))['imported'], 0)
        self.assertTrue(load(book('https://bad.invalid/not-registered', 'Unknown'))['issues'])
        changed = book('https://amazon.sa/new-primary')
        self.assertEqual(load(changed)['imported'], 1)
        self.assertEqual(load(changed)['unchanged'], 1)
        self.assertTrue(load(book('https://amazon.sa/older-change'))['issues'])
        saved = [r for r in self.store.tables['链接运营表'] if r['型号'] == first['model']]
        self.assertEqual([r['链接'] for r in saved], ['https://amazon.sa/new-primary'])

    def test_shared_seller_page_is_not_sufficient_weekly_evidence(self):
        common = dict(国家='SA', 产业='穿戴', 平台='Amazon', 品牌='GARMIN', 型号='Forerunner 255')
        pair = [dict(common, 行ID='L1', 选款='Music', 链接='https://amazon.sa/shared'),
                dict(common, 行ID='L2', 选款='Non Music', 链接='https://amazon.sa/shared')]
        self.store.tables['价格主表'] = [dict(common, 国家编码='SA', 链接=pair[0]['链接'], 周='2026W50', 币种='SAR', 平台成交价='150')]
        quotes = lambda: ops_workbench._weekly_quotes_locked(self.store, 'SA', '穿戴', '2026W50', pair)
        self.assertEqual(quotes(), {})
        pair[1]['链接'] = 'https://amazon.sa/different'
        self.assertEqual(quotes(), {'L1': {'currency': 'SAR', 'low': '150', 'high': '150'}})
        self.store.tables['链接运营表'] = pair
        self.assertEqual(ops_workbench._resolve_pre_target_locked(self.store, common)['status'], 'ambiguous')

    def test_catalog_export_uses_shared_tree_and_only_active_urls(self):
        first = self._add_link(model='Shared SKU')
        ops_workbench.save_pre_links(self.store, {'upserts': [
            {**first, 'rowId': '', 'cc': 'DE', 'platform': 'Amazon', 'url': 'https://example.org/de'},
            {**first, 'rowId': '', 'platform': 'Noon', 'url': 'https://example.org/alt'},
            {**first, 'rowId': '', 'platform': 'Paused', 'salesStatus': '该渠道不售',
             'url': 'https://example.org/retained'},
        ]}, operator='editor')
        with mock.patch.object(ops_workbench, '_save_target_identity_locked') as issue:
            book = ops_workbench.export_link_catalog(self.store)
            issue.assert_not_called()
        names = [name for name, _ in xlsx_io.list_xlsx_sheets(book)]
        self.assertEqual(names[:2], ['目录', '公共产品树'])
        _, entries, _ = xlsx_io.read_xlsx_rows(book, '目录', header_line=3)
        _, products, _ = xlsx_io.read_xlsx_rows(book, '公共产品树', header_line=3)
        sku = [r for _, r in products if r['型号'] == 'Shared SKU']
        self.assertEqual(len(sku), 1)
        found = {}
        for _, place in entries:
            cc = place['代码']
            headers, cells, _ = xlsx_io.read_xlsx_rows(book, place['国家'], header_line=3)
            for _, row in cells:
                if row['产品编号'] == sku[0]['产品编号']:
                    found[cc] = row
                    self.assertNotIn('Paused', headers)
                    self.assertEqual((row['品牌'], row['产品名称']), ('OPPO', 'Shared SKU'))
                    self.assertEqual(headers[3:8], list(T.CONFIG_COLS))
            res = ops_workbench.import_pre_links_workbook(self.store, book, cc)
            self.assertEqual((res['imported'], res['deleted'], res['issues']), (0, 0, []))
        self.assertEqual(found['SA']['Noon'], 'https://example.org/alt')
        self.assertEqual(found['DE']['Amazon'], 'https://example.org/de')

    def test_collection_receipt_belongs_to_week_and_full_target_even_after_edit(self):
        first = self._add_link(model='Receipt')
        row = next(a for a in self.store.tables['链接运营表'] if a['行ID'] == first['rowId'])
        key = T.row_key_of('链接运营表', row)
        path = os.path.join(self.dir, 'collection-results', '2026W50')
        os.makedirs(path)
        data = dict(week='2026W50', country='SA', targets={first['rowId']: dict(key=key, price=None, outcome='缺货')})
        with open(os.path.join(path, 'SA.json'), 'w', encoding='utf8') as file:
            json.dump(data, file)
        def view(week):
            with mock.patch.object(ops_workbench, '_previous_collection_week', return_value=week):
                items = ops_workbench.build_pre_links_view(self.store, 'operator', 'SA', '手机')['rows']
                return next(item for item in items if item['rowId'] == first['rowId'])
        self.assertEqual(view('2026W50')['weekIssues'], ['缺货'])
        ops_workbench.save_pre_links(self.store, {'upserts': [{**first, 'url': 'https://example.org/updated'}]}, 'editor')
        self.assertEqual(view('2026W50')['weekIssues'], ['缺货'])
        self.assertEqual(view('2026W51')['weekIssues'], [])
        ops_workbench.save_pre_links(self.store, {'upserts': [{**first, 'c5': 'Gold'}]}, 'editor')
        self.assertEqual(view('2026W50')['weekIssues'], [])

    def test_price_sync_cannot_merge_a_multi_address_group(self):
        from store import sync_links_from_prices
        first = self._add_link(model='Many offers')
        original = next(r for r in self.store.tables['链接运营表'] if r['行ID'] == first['rowId'])
        rows = [original, dict(original, 链接序号='2', 行ID='L0987650', 链接='https://example.org/second'),
                dict(original, 选款='Limited', 行ID='L0987651', 链接='https://example.org/special')]
        price = dict(rows[0], 国家编码='SA', 周='2026W50', 平台成交价='192', 链接='https://example.org/coarser')
        for force in (False, True):
            after, _ = sync_links_from_prices([price], rows, force_reset_manual=force)
            self.assertEqual({T.link_details(a): a['链接'] for a in after}, {T.link_details(a): a['链接'] for a in rows})
            self.assertEqual(len(after), 3)

    def test_new_workbook_identity_loop_and_key_mismatch_conflict(self):
        pre = self._add_link(model='Identity Return')
        exported = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        mapping = self._mapping_rows(exported, 'Identity Return')
        map_cols, map_rows, _ = xlsx_io.read_xlsx_rows(exported, '_采集目标映射')
        crawler_cols = ['row_key', 'platform', 'country_region', 'category', 'brand', 'model', 'sku', 'issue_type', '具体原因', 'URL']

        def workbook_with(sku, row_key, snapshot_id=None):
            rows = []
            for _, row in map_rows:
                copied = dict(row)
                if json.loads(copied['完整键'])['model'] == 'Identity Return' and snapshot_id is not None:
                    copied['snapshot_id'] = snapshot_id
                rows.append(copied)
            return _make_multi_sheet_xlsx([
                ('统计', ['指标', '值'], [{'指标': '周次', '值': '2026W51'}, {'指标': '国家', '值': 'SA'}]),
                ('未入全量_具体原因', crawler_cols, [{
                    'row_key': mapping[0]['source_row_key'], 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
                    'brand': 'OPPO', 'model': 'Identity Return', 'sku': sku, 'issue_type': '需换链接',
                    '具体原因': f'固定身份回传 {row_key}', 'URL': 'https://amazon.sa/url-is-only-corroboration',
                }]),
                ('_采集目标映射', map_cols, rows),
            ])

        ops_workbench.import_post_review_workbook(self.store, workbook_with('4GB + 128GB', 'IDENTITY_OK'), operator='editor')
        view = ops_workbench.build_post_review_view(self.store, 'admin', cc='SA', week='2026W51', status='待确认')
        matched = next(x for x in view['items'] if x['model'] == 'Identity Return')
        self.assertEqual(matched['targetId'], mapping[0]['target_id'])
        self.assertEqual(matched['snapshotId'], mapping[0]['snapshot_id'])
        self.assertEqual(matched['batchId'], mapping[0]['snapshot_id'])
        self.assertEqual(matched['matchStatus'], 'matched')
        self.assertEqual(matched['preLinkId'], pre['rowId'])

        ops_workbench.import_post_review_workbook(
            self.store, workbook_with('8+256GB', 'IDENTITY_KEY_MISMATCH'), operator='editor',
        )
        view2 = ops_workbench.build_post_review_view(self.store, 'admin', cc='SA', week='2026W51', status='待确认')
        mismatch = next(x for x in view2['items'] if x['model'] == 'Identity Return' and x['c1'] == '8+256GB')
        self.assertEqual(mismatch['matchStatus'], 'conflict')
        self.assertEqual(mismatch['matchReason'], 'identity_key_mismatch')
        self.assertEqual(mismatch['preLinkId'], '')

        resolution = ops_workbench._resolve_pre_target_locked(self.store, {
            '周': '2026W51', '国家': 'SA', '产业': '手机', '平台': 'Amazon', '品牌': 'OPPO',
            '型号': 'Identity Return', '配置1': '4+128GB', '清单快照': 'snp_missing',
            '目标ID': mapping[0]['target_id'],
        })
        self.assertEqual(resolution['status'], 'conflict')
        self.assertEqual(resolution['reason'], 'snapshot_expired')

    def test_empty_identity_sheet_conflicts_instead_of_silent_legacy_fallback(self):
        self._add_link(model='Broken Identity Sheet')
        workbook = _make_multi_sheet_xlsx([
            ('统计', ['指标', '值'], [{'指标': '周次', '值': '2026W51'}, {'指标': '国家', '值': 'SA'}]),
            ('未入全量_具体原因', ['row_key', 'platform', 'country_region', 'category', 'brand', 'model', 'sku', 'issue_type', '具体原因', 'URL'], [{
                'row_key': 'BROKEN_MAPPING', 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
                'brand': 'OPPO', 'model': 'Broken Identity Sheet', 'sku': '4+128GB', 'issue_type': '需换链接',
                '具体原因': '隐藏身份页坏结构', 'URL': 'https://amazon.sa/a6-128',
            }]),
            ('_采集目标映射', ['snapshot_id', 'target_id', 'source_row_key', '完整键', 'batch_id'], []),
        ])
        ops_workbench.import_post_review_workbook(self.store, workbook, operator='editor')
        view = ops_workbench.build_post_review_view(self.store, 'admin', cc='SA', week='2026W51', status='待确认')
        item = next(x for x in view['items'] if x['model'] == 'Broken Identity Sheet')
        self.assertEqual(item['matchStatus'], 'conflict')
        self.assertEqual(item['matchReason'], 'source_identity_not_found')
        self.assertEqual(item['preLinkId'], '')

    def test_csv_backup_restore_includes_identity_metadata(self):
        self._add_link(model='Identity Backup')
        exported = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        target_id = self._mapping_rows(exported, 'Identity Backup')[0]['target_id']
        before = self.store.storage.load_ops_target_identity()
        backup_id = self.store.storage.create_backup(['链接运营表'], self.store.tables, 'stage2-identity-test')
        ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        self.assertNotEqual(self.store.storage.load_ops_target_identity(), before)
        self.store.restore(backup_id, operator='admin')
        restored = self.store.storage.load_ops_target_identity()
        self.assertEqual(restored, before)
        rebuilt = Store(self.dir)
        self.assertEqual(rebuilt.storage.load_ops_target_identity()['targets'][target_id]['key']['model'], 'Identity Backup')

    def test_unrelated_table_restore_preserves_identity_file_bytes(self):
        self._add_link(model='Unrelated Restore')
        first = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        backup_id = self.store.storage.create_backup(['时间匹配'], self.store.tables, 'unrelated-identity')
        with open(os.path.join(self.dir, 'backups', backup_id, 'manifest.json'), encoding='utf-8') as f:
            self.assertNotIn('opsTargetIdentity', json.load(f))
        ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        current = self.store.storage.load_ops_target_identity()
        with open(self.store.storage.ops_target_identity_path, 'rb') as f:
            current_bytes = f.read()
        self.assertNotEqual(current, json.loads(json.dumps({
            'version': 1,
            'targets': {},
            'snapshots': {},
        })))

        self.store.restore(backup_id, operator='admin')

        with open(self.store.storage.ops_target_identity_path, 'rb') as f:
            self.assertEqual(f.read(), current_bytes)
        self.assertEqual(self.store.storage.load_ops_target_identity(), current)
        self.assertIs(self.store.storage._pending_ops_identity_restore, ST._NO_OPS_IDENTITY_RESTORE)

    def test_legacy_link_backup_without_identity_gets_fresh_targets_and_no_snapshots(self):
        pre = self._add_link(model='Legacy Identity Backup')
        exported = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        old_mapping = self._mapping_rows(exported, 'Legacy Identity Backup')[0]
        old_target_id = old_mapping['target_id']
        old_snapshot_id = old_mapping['snapshot_id']
        backup_id = self.store.storage.create_backup(['链接运营表'], self.store.tables, 'legacy-no-identity')
        manifest_path = os.path.join(self.dir, 'backups', backup_id, 'manifest.json')
        with open(manifest_path, encoding='utf-8') as f:
            manifest = json.load(f)
        manifest.pop('opsTargetIdentity', None)
        with open(manifest_path, 'w', encoding='utf-8') as f:
            json.dump(manifest, f, ensure_ascii=False)

        self.store.restore(backup_id, operator='admin')

        restored = self.store.storage.load_ops_target_identity()
        self.assertEqual(restored['snapshots'], {})
        self.assertNotIn(old_target_id, restored['targets'])
        fresh_target = next(t for t in restored['targets'].values() if t.get('source_row_id') == pre['rowId'])
        self.assertTrue(fresh_target['target_id'].startswith('tgt_'))
        self.assertNotEqual(fresh_target['target_id'], old_target_id)
        old_evidence = ops_workbench._resolve_pre_target_locked(self.store, {
            '周': '2026W51', '国家': 'SA', '产业': '手机', '平台': 'Amazon', '品牌': 'OPPO',
            '型号': 'Legacy Identity Backup', '配置1': '4+128GB', '清单快照': old_snapshot_id,
            '采集批次': old_snapshot_id, '目标ID': old_target_id,
        })
        self.assertEqual(old_evidence['status'], 'conflict')
        self.assertEqual(old_evidence['reason'], 'snapshot_expired')

    def test_link_restore_after_delete_recreate_restores_matching_incarnation(self):
        pre = self._add_link(model='Recreate Restore')
        exported = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        old_target_id = self._mapping_rows(exported, 'Recreate Restore')[0]['target_id']
        before = self.store.storage.load_ops_target_identity()
        backup_id = self.store.storage.create_backup(['链接运营表'], self.store.tables, 'before-recreate')
        ops_workbench.save_pre_links(self.store, {'deletes': [pre['rowId']]}, operator='editor')
        recreated = self._add_link(model='Recreate Restore')
        recreated_export = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        recreated_target_id = self._mapping_rows(recreated_export, 'Recreate Restore')[0]['target_id']
        self.assertEqual(recreated['rowId'], pre['rowId'])
        self.assertNotEqual(recreated_target_id, old_target_id)

        self.store.restore(backup_id, operator='admin')

        restored = self.store.storage.load_ops_target_identity()
        self.assertEqual(restored, before)
        self.assertEqual(restored['targets'][old_target_id]['status'], 'active')
        self.assertNotIn(recreated_target_id, restored['targets'])

    def test_identity_replace_failure_rolls_back_delete_then_recreate_gets_new_target(self):
        pre = self._add_link(model='Atomic Identity Delete')
        exported = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        old_mapping = self._mapping_rows(exported, 'Atomic Identity Delete')[0]
        old_target_id = old_mapping['target_id']
        old_snapshot_id = old_mapping['snapshot_id']
        link_path = T.table_path(self.dir, '链接运营表')
        with open(link_path, 'rb') as f:
            link_bytes = f.read()
        with open(self.store.storage.ops_target_identity_path, 'rb') as f:
            identity_bytes = f.read()
        real_replace = ST.T.replace_file_atomic
        injected = []

        def fail_identity_once(tmp, dst, *args, **kwargs):
            if os.path.normpath(dst) == os.path.normpath(self.store.storage.ops_target_identity_path) and not injected:
                injected.append(True)
                raise OSError('injected identity replace failure')
            return real_replace(tmp, dst, *args, **kwargs)

        with mock.patch.object(ST.T, 'replace_file_atomic', side_effect=fail_identity_once):
            with self.assertRaises(WriteFailed):
                ops_workbench.save_pre_links(self.store, {'deletes': [pre['rowId']]}, operator='editor')
        self.assertTrue(injected)
        self.assertIn(pre['rowId'], {r['行ID'] for r in self.store.tables['链接运营表']})
        with open(link_path, 'rb') as f:
            self.assertEqual(f.read(), link_bytes)
        with open(self.store.storage.ops_target_identity_path, 'rb') as f:
            self.assertEqual(f.read(), identity_bytes)

        ops_workbench.save_pre_links(self.store, {'deletes': [pre['rowId']]}, operator='editor')
        recreated = self._add_link(model='Atomic Identity Delete')
        doc = self.store.storage.load_ops_target_identity()
        self.assertEqual(doc['targets'][old_target_id]['status'], 'deleted')
        new_target = next(t for t in doc['targets'].values() if t.get('source_row_id') == recreated['rowId'] and t.get('status') == 'active')
        self.assertNotEqual(new_target['target_id'], old_target_id)

        old_target = doc['targets'][old_target_id]
        key = old_target['key']
        source_key = old_target['source_row_key']
        evidence = ops_workbench._encode_source_evidence(
            [ops_workbench._source_ref('手机', 1, source_key, '', old_snapshot_id, old_snapshot_id, old_target_id)],
            {'status': 'matched', 'source_row_key': source_key, 'candidate_keys': [key]},
        )
        resolution = ops_workbench._resolve_pre_target_locked(self.store, {
            '周': '2026W51', '国家': key['cc'], '产业': key['industry'], '平台': key['platform'],
            '品牌': key['brand'], '型号': key['model'],
            **{f'配置{i}': key[f'c{i}'] for i in range(1, 6)},
            '清单快照': old_snapshot_id, '采集批次': old_snapshot_id, '目标ID': old_target_id,
            '来源引用': evidence,
        })
        self.assertEqual(resolution['status'], 'conflict')
        self.assertEqual(resolution['reason'], 'target_deleted')


class OpsWorkbenchIndependentReviewTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-ops-review-test-')
        write_fixture(self.dir)
        self.store = Store(self.dir)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def _identity_fixture(self, store, model):
        ops_workbench.save_pre_links(store, {
            'upserts': [{
                'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'OPPO',
                'model': model, 'c1': '4+128GB', 'url': f'https://amazon.sa/{model.replace(" ", "-")}', 'shop': '3P',
            }],
        }, operator='editor')
        pre_view = ops_workbench.build_pre_links_view(store, 'operator', 'SA', '手机')
        pre = next(r for r in pre_view['rows'] if r['model'] == model)
        exported = ops_workbench.export_pre_links_xlsx(store, 'SA', '手机')
        map_cols, numbered, _ = xlsx_io.read_xlsx_rows(exported, '_采集目标映射')
        map_rows = [dict(r) for _, r in numbered]
        entry = next(r for r in map_rows if json.loads(r['完整键'])['model'] == model)
        return {'pre': pre, 'exported': exported, 'map_cols': map_cols, 'map_rows': map_rows, 'entry': entry}

    def _mapped_workbook(self, fixture, map_rows=None, source_key=None, sku='4+128GB'):
        entry = fixture['entry']
        return _make_multi_sheet_xlsx([
            ('统计', ['指标', '值'], [{'指标': '周次', '值': '2026W51'}, {'指标': '国家', '值': 'SA'}]),
            ('未入全量_具体原因', ['row_key', 'platform', 'country_region', 'category', 'brand', 'model', 'sku', 'issue_type', '具体原因', 'URL'], [{
                'row_key': source_key or entry['source_row_key'], 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
                'brand': 'OPPO', 'model': json.loads(entry['完整键'])['model'], 'sku': sku, 'issue_type': '需换链接',
                '具体原因': '独立评审映射核验', 'URL': 'https://amazon.sa/evidence-only',
            }]),
            ('_采集目标映射', fixture['map_cols'], fixture['map_rows'] if map_rows is None else map_rows),
        ])

    def _discount_workbook(self, fixture, map_rows=None, source_key=None, full_override=None, include_mapping=True):
        entry = fixture['entry']
        model = json.loads(entry['完整键'])['model']
        full = {
            'period': '2026-12-16', 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
            'brand': 'OPPO', 'model': model, 'sku': '4+128GB', 'Platform selling_price_local': '100',
            'screenshot_name': f'{model}.png', 'URL': fixture['pre']['url'],
            **(full_override or {}),
        }
        sheets = [
            ('统计', ['指标', '值'], [{'指标': '周次', '值': '2026W51'}, {'指标': '国家', '值': 'SA'}]),
            ('全量数据', ['period', 'platform', 'country_region', 'category', 'brand', 'model', 'sku', 'Platform selling_price_local', 'screenshot_name', 'URL'], [full]),
            ('高折扣加强复核', ['row_key', 'platform', 'country_region', 'category', 'brand', 'model', 'sku', 'sell_local', 'screenshot_name', 'URL'], [{
                'row_key': source_key or entry['source_row_key'], 'platform': 'Amazon', 'country_region': 'SA', 'category': 'Phone',
                'brand': 'OPPO', 'model': model, 'sku': '4+128GB', 'sell_local': '100',
                'screenshot_name': f'{model}.png', 'URL': fixture['pre']['url'],
            }]),
        ]
        if include_mapping:
            sheets.append(('_采集目标映射', fixture['map_cols'], fixture['map_rows'] if map_rows is None else map_rows))
        return _make_multi_sheet_xlsx(sheets)

    def _post_item(self, store, model):
        view = ops_workbench.build_post_review_view(store, 'admin', cc='SA', week='2026W51', status='待确认')
        return next(x for x in view['items'] if x['model'] == model)

    def test_discount_never_overrides_missing_hidden_identity_and_cannot_write(self):
        for case in ('empty-sheet', 'missing-row-key'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                write_fixture(tmp)
                store = Store(tmp)
                fixture = self._identity_fixture(store, f'Discount Hidden {case}')
                map_rows = [] if case == 'empty-sheet' else fixture['map_rows']
                source_key = fixture['entry']['source_row_key'] if case == 'empty-sheet' else 'NOT_IN_MAPPING'
                workbook = self._discount_workbook(fixture, map_rows=map_rows, source_key=source_key)
                ops_workbench.import_post_review_workbook(store, workbook, operator='editor')
                item = self._post_item(store, f'Discount Hidden {case}')
                self.assertEqual(item['matchStatus'], 'conflict')
                self.assertEqual(item['matchReason'], 'source_identity_not_found')
                before = fixture['pre']['url']
                with self.assertRaises(ValueError):
                    ops_workbench.resolve_post_review(store, {
                        'rowId': item['rowId'], 'action': 'backfill_url', 'newUrl': 'https://amazon.sa/must-not-write',
                    }, operator='editor')
                self.assertEqual(
                    next(r for r in store.tables['链接运营表'] if r['行ID'] == fixture['pre']['rowId'])['链接'],
                    before,
                )

    def test_hidden_mapping_strict_structure_snapshot_batch_and_keys(self):
        def target_row(fixture, rows):
            model = json.loads(fixture['entry']['完整键'])['model']
            return next(row for row in rows if json.loads(row['完整键'])['model'] == model)

        cases = {
            'bad-json': ('invalid_mapping_key', lambda f, rows, store: target_row(f, rows).__setitem__('完整键', '{bad-json')),
            'extra-key': ('invalid_mapping_key', lambda f, rows, store: target_row(f, rows).__setitem__(
                '完整键', json.dumps({**json.loads(target_row(f, rows)['完整键']), 'unexpected': 'x'}, ensure_ascii=False))),
            'duplicate': ('duplicate_source_row_key', lambda f, rows, store: rows.append(dict(target_row(f, rows)))),
            'missing-snapshot': ('snapshot_required', lambda f, rows, store: target_row(f, rows).__setitem__('snapshot_id', '')),
            'missing-batch': ('batch_required', lambda f, rows, store: target_row(f, rows).__setitem__('batch_id', '')),
            'batch-mismatch': ('batch_mismatch', lambda f, rows, store: target_row(f, rows).__setitem__('batch_id', 'batch_other')),
            'mapping-key-mismatch': ('mapping_key_mismatch', lambda f, rows, store: target_row(f, rows).__setitem__(
                '完整键', json.dumps({**json.loads(target_row(f, rows)['完整键']), 'c1': '8+256GB'}, ensure_ascii=False))),
        }
        for case, (reason, mutate) in cases.items():
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                write_fixture(tmp)
                store = Store(tmp)
                fixture = self._identity_fixture(store, f'Strict {case}')
                rows = [dict(r) for r in fixture['map_rows']]
                mutate(fixture, rows, store)
                ops_workbench.import_post_review_workbook(store, self._mapped_workbook(fixture, map_rows=rows), operator='editor')
                item = self._post_item(store, f'Strict {case}')
                self.assertEqual(item['matchStatus'], 'conflict')
                self.assertEqual(item['matchReason'], reason)
                self.assertEqual(item['preLinkId'], '')

    def test_mapping_must_match_snapshot_key_and_source_key(self):
        for case in ('snapshot-key', 'source-key'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                write_fixture(tmp)
                store = Store(tmp)
                fixture = self._identity_fixture(store, f'Snapshot Compare {case}')
                doc = store.storage.load_ops_target_identity()
                target_id = fixture['entry']['target_id']
                snapshot_id = fixture['entry']['snapshot_id']
                if case == 'snapshot-key':
                    snapshot_target = next(t for t in doc['snapshots'][snapshot_id]['targets'] if t['target_id'] == target_id)
                    snapshot_target['key']['c1'] = '8+256GB'
                else:
                    doc['targets'][target_id]['source_row_key'] = 'different-source-key'
                store.storage.save_ops_target_identity(doc)
                ops_workbench.import_post_review_workbook(store, self._mapped_workbook(fixture), operator='editor')
                item = self._post_item(store, f'Snapshot Compare {case}')
                self.assertEqual(item['matchStatus'], 'conflict')
                self.assertEqual(item['matchReason'], 'snapshot_key_mismatch' if case == 'snapshot-key' else 'source_key_mismatch')

    def test_target_only_cannot_bypass_snapshot_and_mapping_proof(self):
        fixture = self._identity_fixture(self.store, 'Target Only')
        key = json.loads(fixture['entry']['完整键'])
        result = ops_workbench._resolve_pre_target_locked(self.store, {
            '国家': key['cc'], '产业': key['industry'], '平台': key['platform'], '品牌': key['brand'], '型号': key['model'],
            **{f'配置{i}': key[f'c{i}'] for i in range(1, 6)},
            '目标ID': fixture['entry']['target_id'], '清单快照': '', '采集批次': '',
        })
        self.assertEqual(result['status'], 'conflict')
        self.assertEqual(result['reason'], 'snapshot_required')

    def test_legacy_blank_spec_is_unmatched_and_write_is_blocked(self):
        fixture = self._identity_fixture(self.store, 'Legacy Missing Spec')
        self.store.apply('采后确认表', [(1, {
            '行ID': '', '周': '2026W51', '国家': 'SA', '产业': '手机', '平台': 'Amazon',
            '品牌': 'OPPO', '型号': 'Legacy Missing Spec', '配置1': '', '配置2': '', '配置3': '', '配置4': '', '配置5': '',
            '问题类型': '需换链', '采集情况': '旧协议缺规格', '采集链接': fixture['pre']['url'], '截图': '',
            '状态': '待确认', '处理结果': '', '新链接': '', '处理人': '', '处理时间': '', '备注': '',
        })], [], '旧协议缺规格样本', 'admin')
        item = self._post_item(self.store, 'Legacy Missing Spec')
        self.assertEqual(item['matchStatus'], 'unmatched')
        self.assertEqual(item['matchReason'], 'insufficient_spec_evidence')
        with self.assertRaises(ValueError):
            ops_workbench.resolve_post_review(self.store, {
                'rowId': item['rowId'], 'action': 'backfill_url', 'newUrl': 'https://amazon.sa/legacy-must-not-write',
            }, operator='editor')

    def test_repeat_sources_at_same_coordinate_do_not_drop_or_duplicate_other_addresses(self):
        def evidence(url):
            return ops_workbench._source_ref('数据', 2, 'key', 'a.png', 'weekly', url=url)
        one, two = (evidence('https://example.com/' + s) for s in ('one', 'two'))
        refs = [evidence(''), one, two, {**one, 'summary': 'one'}, two]
        encoded = ops_workbench._encode_source_evidence(refs)
        self.assertEqual(json.loads(encoded)['sources'], [{**one, 'summary': 'one'}, two])
        self.assertEqual(ops_workbench._merge_source_evidence(encoded, encoded), encoded)
        repeated = [one] * 1000 + [two]
        self.assertEqual(json.loads(ops_workbench._encode_source_evidence(repeated))['sources'], [one, two])

    def test_long_source_export_keeps_each_excel_cell_readable_and_fails_if_incomplete(self):
        case = self._identity_fixture(self.store, 'Long Source')
        ops_workbench.import_post_review_workbook(self.store, self._discount_workbook(case), operator='editor')
        row = next(r for r in self.store.tables['采后确认表'] if r['型号'] == 'Long Source')
        src = json.loads(row['来源引用'])
        original = src['sources'][0]
        refs = [{**original, 'line': i + 2, 'summary': 'A B 🌐 ' * 126} for i in range(32)]
        large = ops_workbench._encode_source_evidence(refs, src['resolution'])
        self.assertLess(len(large.encode()), 60000)
        self.assertGreater(len(large.encode('utf-16-le')), 65534)
        row['来源引用'] = large
        standard = ops_workbench.export_post_review_xlsx(self.store, 'admin', cc='SA', week='2026W51')
        cols, entries, _ = xlsx_io.read_xlsx_rows(standard)
        self.assertLessEqual(max(len(v.encode('utf-16-le')) for _, r in entries for v in r.values()), 65534)
        with tempfile.TemporaryDirectory() as tmp:
            write_fixture(tmp)
            fresh = Store(tmp)
            ops_workbench.import_post_review_workbook(fresh, standard)
            actual = next(r for r in fresh.tables['采后确认表'] if r['型号'] == 'Long Source')
            self.assertEqual(actual['来源引用'], large)
            broken = xlsx_io.write_xlsx(cols[:-1], [r for _, r in entries], '采后确认清单')
            with self.assertRaisesRegex(ValueError, '来源不完整'):
                ops_workbench.import_post_review_workbook(fresh, broken)
            self.assertEqual(actual['来源引用'], large)

    def test_post_export_keeps_screenshot_batch_and_original_source_in_fresh_store(self):
        model = '截图与来源回环'
        fixture = self._identity_fixture(self.store, model)
        source = self._discount_workbook(fixture)
        ops_workbench.import_post_review_workbook(self.store, source, operator='editor')
        def row(store):
            return {k: v for r in store.tables['采后确认表'] if r['型号'] == model
                    for k, v in r.items() if k != '行ID'}

        expected = row(self.store)
        self.assertTrue(expected['截图'])
        self.assertTrue(expected['采集批次'])
        self.assertTrue(expected['目标ID'])
        self.assertTrue(expected['来源引用'])
        standard = ops_workbench.export_post_review_xlsx(self.store, 'admin', cc='SA', week='2026W51')
        reentry = ops_workbench.import_post_review_workbook(self.store, standard)
        self.assertEqual(row(self.store), expected)
        self.assertEqual(reentry['summary']['update'], 0)
        with tempfile.TemporaryDirectory() as tmp:
            write_fixture(tmp)
            fresh = Store(tmp)
            ops_workbench.import_post_review_workbook(fresh, standard)
            self.assertEqual(row(fresh), expected)
        cols, _, _ = xlsx_io.read_xlsx_rows(standard)
        with zipfile.ZipFile(io.BytesIO(standard)) as zf:
            sheet = ET.fromstring(zf.read('xl/worksheets/sheet1.xml'))
            hidden = {cols[int(c.attrib['min']) - 1] for c in sheet.iter(f'{xlsx_io.NS}col')
                      if c.attrib.get('hidden') == '1'}
        self.assertEqual(hidden, {'截图', '来源引用', '清单快照', '目标ID', '采集批次'})

    def test_post_reentry_preserves_original_tablet_when_catalog_later_splits_sizes(self):
        row = {'国家': 'SA', '产业': '平板', '品牌': 'APPLE', '型号': 'iPad Air M3', '平台': 'Amazon',
               '问题类型': '缺货', '周': '2026W51', '配置1': '8+128GB', '采集链接': 'https://amazon.sa/ipad'}
        self.store.apply('采后确认表', [(1, {**row, '行ID': '', '状态': '待确认'})], [], '历史型号', 'admin')
        self.store.tables['产品树'].extend(
            {'产业': '平板', '品牌': 'APPLE', '型号': 'iPad Air M3 ' + size} for size in ("11'", "13'"))
        standard = ops_workbench.export_post_review_xlsx(self.store, 'admin', cc='SA', week='2026W51')
        result = ops_workbench.import_post_review_workbook(self.store, standard)
        self.assertEqual(result['summary']['unchanged'], 1)
        self.assertEqual(self._post_item(self.store, 'iPad Air M3')['matchStatus'], 'unmatched')
        with self.assertRaisesRegex(ValueError, '多个屏幕尺寸'):
            ops_workbench.import_post_review_workbook(self.store, xlsx_io.write_xlsx(list(row), [row]))

    def test_tablet_bare_inches_require_network_memory_and_existing_model(self):
        tree = [{'产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M3 " + inches} for inches in ("11'", "13'")]
        catalog = ops_workbench._tablet_catalog(mock.Mock(tables={'产品树': tree}))

        def model(sku, name='iPad Air M3'):
            return ops_workbench._tablet_model(catalog, '平板', 'Apple', name, sku)

        self.assertEqual(model('13 WiFi/8+256 GB'), "iPad Air M3 13'")
        self.assertEqual(model('11 Wi-Fi / 8+128GB'), "iPad Air M3 11'")
        for sku in ('8+128GB', '13 WiFi', '13 GB/8+256GB', '10 WiFi/8+256 GB'):
            with self.subTest(sku=sku), self.assertRaisesRegex(ValueError, '多个屏幕尺寸'):
                model(sku)
        with self.assertRaisesRegex(ValueError, '尺寸不同'):
            model('13 WiFi/8+256 GB', "iPad Air M3 11'")
        self.assertEqual(model('13 WiFi/8+256 GB', 'Other'), 'Other')

    def test_post_legacy_sheet_without_screenshot_cannot_erase_original(self):
        row = {'国家': 'SA', '产业': '手机', '品牌': 'OPPO', '型号': 'A72', '平台': 'Amazon',
               '问题类型': '需换链', '周': '2026W51', '截图': 'source.png', '采集链接': 'https://amazon.sa/OPPO'}
        ops_workbench.import_post_review_workbook(self.store, xlsx_io.write_xlsx(list(row), [row]))
        del row['截图']
        ops_workbench.import_post_review_workbook(self.store, xlsx_io.write_xlsx(list(row), [row]))
        item = self._post_item(self.store, 'A72')
        self.assertEqual(item['screenshot'], 'source.png')
        self.assertEqual(len(item['sourceEvidence']['sources']), 2)

    def test_standard_reimport_inherits_fixed_identity_and_stays_matched(self):
        fixture = self._identity_fixture(self.store, 'Standard Identity Reentry')
        ops_workbench.import_post_review_workbook(self.store, self._mapped_workbook(fixture), operator='editor')
        before = self._post_item(self.store, 'Standard Identity Reentry')
        standard = ops_workbench.export_post_review_xlsx(self.store, 'admin', cc='SA', week='2026W51')
        ops_workbench.import_post_review_workbook(self.store, standard, default_cc='SA', default_week='2026W51', operator='editor')
        after = self._post_item(self.store, 'Standard Identity Reentry')
        self.assertEqual(after['targetId'], before['targetId'])
        self.assertEqual(after['snapshotId'], before['snapshotId'])
        self.assertEqual(after['batchId'], before['batchId'])
        self.assertEqual(after['matchStatus'], 'matched')

    def test_same_batch_blank_identity_inherits_and_different_identity_conflicts(self):
        fixture = self._identity_fixture(self.store, 'Inline Identity Merge')
        valid = {
            '周': '2026W51', '国家': 'SA', '产业': '手机', '平台': 'Amazon', '品牌': 'OPPO', '型号': 'Inline Identity Merge',
            '规格': '4+128GB', '问题类型': '需换链', '采集情况': '有效身份', '状态': '待确认',
            '清单快照': fixture['entry']['snapshot_id'], '采集批次': fixture['entry']['batch_id'], '目标ID': fixture['entry']['target_id'],
        }
        blank = {**valid, '采集情况': '空身份重复行', '清单快照': '', '采集批次': '', '目标ID': ''}
        workbook = _make_multi_sheet_xlsx([('采后确认清单', list(dict.fromkeys([*valid.keys(), '行ID'])), [blank, valid])])
        ops_workbench.import_post_review_workbook(self.store, workbook, default_cc='SA', default_week='2026W51', operator='editor')
        stored = next(r for r in self.store.tables['采后确认表'] if r['型号'] == 'Inline Identity Merge')
        self.assertEqual(stored['目标ID'], fixture['entry']['target_id'])
        self.assertEqual(stored['清单快照'], fixture['entry']['snapshot_id'])
        self.assertEqual(stored['采集批次'], fixture['entry']['batch_id'])
        item = self._post_item(self.store, 'Inline Identity Merge')
        self.assertEqual(item['matchReason'], 'identity_mapping_required')

        ops_workbench.import_post_review_workbook(self.store, self._mapped_workbook(fixture), operator='editor')
        second_export = ops_workbench.export_pre_links_xlsx(self.store, 'SA', '手机')
        _, second_rows, _ = xlsx_io.read_xlsx_rows(second_export, '_采集目标映射')
        second = next(r for _, r in second_rows if json.loads(r['完整键'])['model'] == 'Inline Identity Merge')
        other = {**valid, '清单快照': second['snapshot_id'], '采集批次': second['batch_id']}
        conflict_wb = _make_multi_sheet_xlsx([('采后确认清单', list(valid.keys()), [valid, other])])
        ops_workbench.import_post_review_workbook(self.store, conflict_wb, default_cc='SA', default_week='2026W51', operator='editor')
        conflict = self._post_item(self.store, 'Inline Identity Merge')
        self.assertEqual(conflict['matchStatus'], 'conflict')
        self.assertEqual(conflict['matchReason'], 'identity_conflict')
        self.assertEqual(conflict['snapshotId'], fixture['entry']['snapshot_id'])

    def test_unique_audio_without_optional_colour_requires_same_screenshot_price_and_page(self):
        data = {'screenshot_name': 'headphones.png', 'sell_local': '99', 'URL': 'https://example.com/Y'}
        hit = {'country': 'MY', 'platform': 'Shopee', 'industry': '音频', 'sku': '',
               'slots': {f'配置{i}': '' for i in range(1, 6)}, 'brand': 'BASEUS', 'model': 'BD1',
               'price': '99', 'url': data['URL'], 'screenshot': data['screenshot_name']}
        def result(row):
            return ops_workbench._resolve_discount_candidate(self.store, row, [hit], 'MY', '音频', 'Shopee')[1]
        self.assertEqual(result(data)['status'], 'matched')
        for override in ({'sell_local': '98'}, {'URL': ''}, {'URL': 'https://example.com/y'},
                         {'screenshot_name': ''}, {'model': 'BD2'}, {'sku': 'Gold'}):
            self.assertNotEqual(result({**data, **override})['status'], 'matched')

    def test_full_candidate_missing_price_url_or_sku_is_manual_review(self):
        for field, reason in (
            ('Platform selling_price_local', 'candidate_missing_price'),
            ('URL', 'candidate_missing_url'),
            ('sku', 'candidate_missing_sku'),
        ):
            with self.subTest(field=field), tempfile.TemporaryDirectory() as tmp:
                write_fixture(tmp)
                store = Store(tmp)
                fixture = self._identity_fixture(store, f'Candidate Missing {field}')
                workbook = self._discount_workbook(fixture, full_override={field: ''}, include_mapping=False)
                ops_workbench.import_post_review_workbook(store, workbook, operator='editor')
                item = self._post_item(store, f'Candidate Missing {field}')
                self.assertEqual(item['matchStatus'], 'conflict')
                self.assertEqual(item['matchReason'], reason)
                self.assertEqual(item['preLinkId'], '')


class OpsWorkbenchHttpRbacTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-ops-http-')
        write_fixture(self.dir)
        S.App.store = Store(self.dir)
        S.App.auth = auth.Auth(self.dir)
        S.App.analytics = analytics.Analytics(self.dir)
        S.App.app_mode = 'full'
        S.App.lan_mode = False
        S.App.host = '127.0.0.1'
        self.srv = ThreadingHTTPServer(('127.0.0.1', 0), S.Handler)
        self.port = self.srv.server_address[1]
        S.App.port = self.port
        self.thread = Thread(target=self.srv.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def _req(self, method, path, body=None, cookie=None, extra_headers=None):
        data = json.dumps(body).encode('utf-8') if body is not None else None
        headers = {'Content-Type': 'application/json'} if body is not None else {}
        if cookie:
            headers['Cookie'] = cookie
        if extra_headers:
            headers.update(extra_headers)
        req = urllib.request.Request(f'http://127.0.0.1:{self.port}{path}', data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                raw = resp.read()
                return resp.status, json.loads(raw.decode('utf-8')), resp.headers.get('Set-Cookie')
        except urllib.error.HTTPError as e:
            raw = e.read()
            return e.code, json.loads(raw.decode('utf-8')) if raw else {}, None

    def _login(self, u, p):
        code, _, sc = self._req('POST', '/api/auth/login', {'username': u, 'password': p})
        self.assertEqual(code, 200)
        return sc.split(';', 1)[0]

    def test_rbac_viewer_403_operator_writes_admin_approves(self):
        viewer_ck = self._login('viewer', '123456')
        op_ck = self._login('editor', '123456')
        admin_ck = self._login('admin', '123')

        self.assertEqual(self._req('GET', '/api/ops/pre-links/export?cc=SA&scope=catalog', cookie=op_ck)[0], 403)
        # viewer 访问所有 /api/ops/* 一律 403
        self.assertEqual(self._req('GET', '/api/ops/summary', cookie=viewer_ck)[0], 403)
        self.assertEqual(self._req('GET', '/api/ops/pre-links?cc=SA&ind=%E6%89%8B%E6%9C%BA', cookie=viewer_ck)[0], 403)
        self.assertEqual(self._req('GET', '/api/ops/post-review?cc=SA', cookie=viewer_ck)[0], 403)

        # operator 可读写采前/采后并提议，但无权审批入产品树（403）
        code, pre_data, _ = self._req('GET', '/api/ops/pre-links?cc=SA&ind=%E6%89%8B%E6%9C%BA', cookie=op_ck)
        self.assertEqual(code, 200)
        self.assertTrue(len(pre_data['rows']) >= 1)

        # P1-1：携带过期 If-Match 版本号必须返回 409
        code_409, _, _ = self._req('POST', '/api/ops/pre-links/save', {
            'upserts': [{
                'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'HUAWEI',
                'model': 'Nova 99', 'c1': '12+256GB', 'url': '',
            }],
        }, cookie=op_ck, extra_headers={'If-Match': '"stale-version-xyz"'})
        self.assertEqual(code_409, 409)

        code, save_res, _ = self._req('POST', '/api/ops/pre-links/save', {
            'upserts': [{
                'cc': 'SA', 'industry': '手机', 'platform': 'Amazon', 'brand': 'HUAWEI',
                'model': 'Nova 99', 'c1': '12+256GB', 'url': '',
            }],
            'proposal': {
                'cc': 'SA', 'industry': '手机', 'brand': 'HUAWEI', 'series': 'nova',
                'model': 'Nova 99', 'c1': '12+256GB', 'proposalType': '新增型号',
            },
        }, cookie=op_ck)
        self.assertEqual(code, 200)
        self.assertTrue(save_res['proposalCreated'])

        code, props, _ = self._req('GET', '/api/ops/proposals', cookie=op_ck)
        self.assertEqual(code, 200)
        pid = props['items'][0]['rowId']

        # operator 审批 → 403
        self.assertEqual(self._req('POST', '/api/ops/proposals/decide', {'rowId': pid, 'decision': 'approve'}, cookie=op_ck)[0], 403)
        # admin 过期 If-Match → 409
        self.assertEqual(
            self._req('POST', '/api/ops/proposals/decide', {'rowId': pid, 'decision': 'approve'},
                      cookie=admin_ck, extra_headers={'If-Match': '"stale-version-xyz"'})[0],
            409,
        )
        # admin 审批 → 200 且写入产品树
        code, dec, _ = self._req('POST', '/api/ops/proposals/decide', {'rowId': pid, 'decision': 'approve'}, cookie=admin_ck)
        self.assertEqual(code, 200)
        self.assertTrue(dec['addedToTree'])

        # 离线浏览器预览助手扩展包下载：viewer 403，operator / admin 200 且为合法 MV3 扩展包
        self.assertEqual(self._req('POST', '/api/ops/platforms', {'cc': 'SA', 'industry': '手机', 'platform': 'Jarir'}, cookie=viewer_ck)[0], 403)
        pcode, pbody, _ = self._req('POST', '/api/ops/platforms', {'cc': 'SA', 'industry': '手机', 'platform': 'Jarir'}, cookie=op_ck)
        self.assertEqual(pcode, 200)
        self.assertIn('Jarir', pbody['platforms'])

        self.assertEqual(self._req('GET', '/api/ops/embed-extension.zip', cookie=viewer_ck)[0], 403)
        req = urllib.request.Request(
            f'http://127.0.0.1:{self.port}/api/ops/embed-extension.zip',
            headers={'Cookie': op_ck},
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            self.assertEqual(resp.status, 200)
            zbytes = resp.read()
        import io as _io
        import zipfile as _zipfile
        with _zipfile.ZipFile(_io.BytesIO(zbytes), 'r') as zf:
            names = set(zf.namelist())
            for expected in (
                'pricelens-embed-helper/manifest.json',
                'pricelens-embed-helper/background.js',
                'pricelens-embed-helper/bridge.js',
                'pricelens-embed-helper/frame_reporter.js',
                'pricelens-embed-helper/README.txt',
                'pricelens-embed-helper/icon128.png',
            ):
                self.assertIn(expected, names)
            manifest = json.loads(zf.read('pricelens-embed-helper/manifest.json').decode('utf-8'))
            self.assertEqual(manifest['manifest_version'], 3)
            self.assertIn('declarativeNetRequest', manifest['permissions'])


if __name__ == '__main__':
    unittest.main()
