"""原始全量表智能清洗、实体核对与服务端接口回归测试。
运行：cd pricelens && python3 -X utf8 -m unittest server/tests/test_raw_cleaner.py
"""
import ast
import base64
import http.client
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
from xml.sax.saxutils import escape

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, SERVER)

import raw_cleaner  # noqa: E402
import xlsx_io  # noqa: E402
from store import Store  # noqa: E402
from test_data_service import free_port, write_fixture  # noqa: E402


def _make_multisheet_xlsx(sheets):
    """构造多页签 xlsx：sheets = [(name, columns, rows), ...]。"""
    content_overrides = []
    wb_sheets = []
    wb_rels = []
    files = {
        '_rels/.rels': (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
            '</Relationships>'
        ),
        'xl/styles.xml': (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>'
            '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
            '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
            '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
            '<cellXfs count="1"><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>'
            '</styleSheet>'
        ),
    }

    def col_ref(idx):
        s = ''
        n = idx + 1
        while n > 0:
            n, rem = divmod(n - 1, 26)
            s = chr(65 + rem) + s
        return s

    for idx, (sh_name, cols, rows) in enumerate(sheets, start=1):
        out_rows = []
        for r_i, values in enumerate([cols, *[[r.get(c, '') for c in cols] for r in rows]], start=1):
            cells = ''.join(
                f'<c r="{col_ref(c_i)}{r_i}" t="inlineStr"><is><t xml:space="preserve">{escape(str(v or ""))}</t></is></c>'
                for c_i, v in enumerate(values)
            )
            out_rows.append(f'<row r="{r_i}">{cells}</row>')
        files[f'xl/worksheets/sheet{idx}.xml'] = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            f'<sheetData>{"".join(out_rows)}</sheetData></worksheet>'
        )
        content_overrides.append(
            f'<Override PartName="/xl/worksheets/sheet{idx}.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        )
        wb_sheets.append(f'<sheet name="{escape(sh_name)}" sheetId="{idx}" r:id="rId{idx}"/>')
        wb_rels.append(
            f'<Relationship Id="rId{idx}" '
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
            f'Target="worksheets/sheet{idx}.xml"/>'
        )

    files['[Content_Types].xml'] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.main+xml"/>'
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        f'{"".join(content_overrides)}</Types>'
    )
    files['xl/workbook.xml'] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        f'<sheets>{"".join(wb_sheets)}</sheets></workbook>'
    )
    files['xl/_rels/workbook.xml.rels'] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        f'{"".join(wb_rels)}'
        f'<Relationship Id="rId{len(sheets) + 1}" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        '</Relationships>'
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as zf:
        for name, text in files.items():
            zf.writestr(name, text.encode('utf-8'))
    return buf.getvalue()


RAW_BILINGUAL_COLS = [
    '时间周期\nTime period',
    '采集时间\nCrawl Date',
    '国家/地区\nCountry/Region',
    '货币\nCurrency',
    '汇率\nExchange Rate',
    '品类\nCategory',
    '品牌\nBrand',
    '型号\nModel',
    '型号规格\nModel Spec',
    '平台\nPlatform',
    '显示店铺名称\nDisplayed Store',
    '平台成交价-本币\nDeal Price Local',
    '平台建议零售价-本币\nRRP Local',
    '平台实际折扣率\nActual Discount',
    '是否组合销售\nBundle',
    '分期付款\nInstallment',
    '促销政策\nPromo Policy',
    '网址链接\nURL',
    '截图命名\nScreenshot',
]


def _raw_row(**kw):
    vals = {
        '时间周期\nTime period': kw.get('week', '2026W48'),
        '采集时间\nCrawl Date': kw.get('date', '2026/11/25'),
        '国家/地区\nCountry/Region': kw.get('country', '沙特'),
        '货币\nCurrency': kw.get('ccy', 'SAR'),
        '汇率\nExchange Rate': kw.get('fx', '3.75'),
        '品类\nCategory': kw.get('ind', 'Smartphone'),
        '品牌\nBrand': kw.get('brand', 'HUAWEI'),
        '型号\nModel': kw.get('model', 'Pura 80'),
        '型号规格\nModel Spec': kw.get('spec', '12+512GB 钛金属 曜石黑 5G'),
        '平台\nPlatform': kw.get('platform', 'Amazon'),
        '显示店铺名称\nDisplayed Store': kw.get('store', 'Official Store'),
        '平台成交价-本币\nDeal Price Local': kw.get('price', '3600'),
        '平台建议零售价-本币\nRRP Local': kw.get('rrp', '4000'),
        '平台实际折扣率\nActual Discount': kw.get('disc', '0.1'),
        '是否组合销售\nBundle': kw.get('bundle', '否'),
        '分期付款\nInstallment': '',
        '促销政策\nPromo Policy': '限时立减',
        '网址链接\nURL': kw.get('url', 'https://example.test/p/1'),
        '截图命名\nScreenshot': 'cap1.png',
    }
    return vals


class RawCleanerUnitTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='pl-raw-clean-')
        write_fixture(self.tmp)
        self.store = Store(self.tmp)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_ast_zero_hardcoded_entities(self):
        """静态 AST 校验：raw_cleaner.py 不硬编码任何型号 / 国家 / 平台，品牌词只允许出现在通用 _BRAND_ALIASES。"""
        with open(os.path.join(SERVER, 'raw_cleaner.py'), encoding='utf-8') as f:
            tree = ast.parse(f.read())
        alias_dict_node = None
        for node in tree.body:
            if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == '_BRAND_ALIASES' for t in node.targets):
                alias_dict_node = node.value
                break
        alias_lit_ids = {id(n) for n in ast.walk(alias_dict_node)} if alias_dict_node is not None else set()

        lits_all = []
        lits_non_alias = []
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                val = node.value.lower()
                lits_all.append(val)
                if id(node) not in alias_lit_ids:
                    lits_non_alias.append(val)

        forbidden_non_brand = ('pura', 'mate', 'galaxy', 'iphone', '沙特', '德国', '阿联酋', 'amazon', 'noon')
        forbidden_brands = ('huawei', 'samsung', 'apple', 'xiaomi', 'honor', '华为', '苹果', '三星', '荣耀', '小米')
        for word in forbidden_non_brand:
            for lit in lits_all:
                if word == 'mate' and lit == 'material':
                    continue
                self.assertNotIn(word, lit, f'发现硬编码实体词 {word!r} 出现在 {lit!r}')
        for word in forbidden_brands:
            for lit in lits_non_alias:
                self.assertNotIn(word, lit, f'_BRAND_ALIASES 之外发现硬编码品牌词 {word!r} 出现在 {lit!r}')

    def test_header_and_multisheet_detection(self):
        self.assertEqual(raw_cleaner.normalize_raw_header('时间周期\nTime period'), '时间周期')
        data = _make_multisheet_xlsx([
            ('封面说明', ['说明'], [{'说明': '全量汇总'}]),
            ('全量数据', RAW_BILINGUAL_COLS, [_raw_row()]),
        ])
        is_raw, sheet, matched = raw_cleaner.detect_raw_full_table(data)
        self.assertTrue(is_raw)
        self.assertEqual(sheet, '全量数据')
        self.assertIn('型号规格', matched)

        with self.assertRaises(raw_cleaner.RawFullTableDetected) as ctx:
            self.store.parse_upload('价格主表', data)
        self.assertEqual(ctx.exception.sheet, '全量数据')

    def test_parse_spec_generic_across_industries(self):
        ph = raw_cleaner.parse_spec_generic('12+512GB 钛金属 曜石黑 5G', '手机')
        self.assertEqual(ph['配置1'], '12+512GB')
        self.assertEqual(ph['材质'], '钛金属')
        self.assertEqual(ph['网络制式'], '5G')
        self.assertEqual(ph['颜色'], '曜石黑')

        tab = raw_cleaner.parse_spec_generic('8+256GB 柔光屏 Wi-Fi 海岛蓝', '平板')
        self.assertEqual(tab['配置1'], '8+256GB')
        self.assertEqual(tab['配置2'], '柔光屏')
        self.assertEqual(tab['网络制式'], 'WiFi')

        watch = raw_cleaner.parse_spec_generic('46mm LTE 真皮 Obsidian Black', '穿戴')
        self.assertEqual(watch['配置1'], '46mm')
        self.assertEqual(watch['网络制式'], 'LTE')
        self.assertEqual(watch['材质'], '真皮')

    def test_clean_reconcile_review_and_export(self):
        data = _make_multisheet_xlsx([
            ('全量数据', RAW_BILINGUAL_COLS, [
                # 1. 同款异名：传了 传播名 'Huawei Pura 80' 而不是标准型号 'Pura 80'
                _raw_row(brand='HUAWEI', model='Huawei Pura 80', price='3550', store='Store A'),
                # 2. 同款 nk 变体：'galaxy  s25' vs 'Galaxy S25'
                _raw_row(brand='SAMSUNG', model='galaxy  s25', price='3180', store='Store B'),
                # 3. 完全新产品（不在产品树，需要标 新增型号 或人工处理）
                _raw_row(brand='NOVA_BRAND', model='Nova X99', price='1999', store='Store C'),
                # 4. 价格无效 + 未识别国家 → 进入待人工确认清单
                _raw_row(country='未知国XYZ', price='-10', model='Broken 1'),
            ]),
        ])
        prev = self.store.preview_raw_upload(data)
        self.assertEqual(prev['sheet'], '全量数据')
        self.assertEqual(prev['cleanedCount'], 3)
        self.assertEqual(prev['reviewCount'], 1)
        self.assertIn('未识别国家/地区', prev['reviewSample'][0]['待确认原因'])
        self.assertIn('平台成交价非正数', prev['reviewSample'][0]['待确认原因'])

        ec = prev['entityCheck']
        sim_models = {s['rawModel']: s['candidates'][0] for s in ec['similarProducts']}
        self.assertEqual(sim_models['Huawei Pura 80']['model'], 'Pura 80')
        self.assertEqual(sim_models['Huawei Pura 80']['matchType'], 'marketing_name')
        self.assertEqual(sim_models['galaxy  s25']['model'], 'Galaxy S25')
        self.assertEqual(sim_models['galaxy  s25']['matchType'], 'exact_nk')
        self.assertEqual([p['model'] for p in ec['newProducts']], ['Nova X99'])

        # 导出待人工确认与标准价格表 xlsx
        cleaned_xlsx, _ = self.store.export_raw_clean(data, kind='cleaned')
        review_xlsx, _ = self.store.export_raw_clean(data, kind='review')
        c_cols, c_rows, _ = xlsx_io.read_xlsx_rows(cleaned_xlsx)
        r_cols, r_rows, _ = xlsx_io.read_xlsx_rows(review_xlsx)
        self.assertIn('平台成交价', c_cols)
        self.assertEqual(len(c_rows), 3)
        self.assertIn('待确认原因', r_cols)
        self.assertEqual(len(r_rows), 1)

        # 应用映射决策并开启 autoDeclareNew 直接入库
        decisions = {
            'modelMap': {
                '手机|HUAWEI|Huawei Pura 80': {'brand': 'HUAWEI', 'model': 'Pura 80'},
                '手机|SAMSUNG|galaxy  s25': {'brand': 'SAMSUNG', 'model': 'Galaxy S25'},
            },
            'seriesMap': {'手机|NOVA_BRAND|Nova X99': 'Nova'},
            'autoDeclareNew': True,
        }
        res = self.store.apply_raw_clean(data, decisions=decisions, operator='admin')
        self.assertEqual(res['summary']['new'], 3)
        self.assertEqual(res['reviewCount'], 1)
        q = self.store.query('价格主表', {'型号': 'Nova X99'})
        self.assertEqual(q['total'], 1)
        # P1-4: 折扣率存负数小数字符串，可被 pack_builder.fnum 正常解析
        self.assertEqual(q['rows'][0]['折扣率'], '-0.1')

    def test_audit_raw_cleaner_dates_malformed_and_edge_cases(self):
        # P0-2: xlsx 数字序列日期在「采集时间\nCrawl Date」下可解析，CSV 时间戳后缀可解析
        serial_46351 = 46351  # 2026-11-25
        sh_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
            '<row r="1">'
            + ''.join(
                f'<c r="{chr(65 + i)}1" t="inlineStr"><is><t>{escape(c)}</t></is></c>'
                for i, c in enumerate(RAW_BILINGUAL_COLS[:12])
            )
            + '</row>'
            '<row r="2">'
            '<c r="A2" t="inlineStr"><is><t>2026W48</t></is></c>'
            f'<c r="B2"><v>{serial_46351}</v></c>'
            '<c r="C2" t="inlineStr"><is><t>沙特</t></is></c>'
            '<c r="D2" t="inlineStr"><is><t>SAR</t></is></c>'
            '<c r="E2"><v>3.75</v></c>'
            '<c r="F2" t="inlineStr"><is><t>手机</t></is></c>'
            '<c r="G2" t="inlineStr"><is><t>HUAWEI</t></is></c>'
            '<c r="H2" t="inlineStr"><is><t>Pura 80</t></is></c>'
            '<c r="I2" t="inlineStr"><is><t>12+512GB</t></is></c>'
            '<c r="J2" t="inlineStr"><is><t>amazon</t></is></c>'
            '<c r="K2" t="inlineStr"><is><t>Store A</t></is></c>'
            '<c r="L2"><v>3500</v></c>'
            '</row></sheetData></worksheet>'
        )
        # Re-use _make_multisheet_xlsx skeleton replacing sheet1 xml
        base_zip = _make_multisheet_xlsx([('全量数据', RAW_BILINGUAL_COLS[:12], [])])
        buf = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(base_zip), 'r') as zin, zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                payload = sh_xml.encode('utf-8') if item.filename == 'xl/worksheets/sheet1.xml' else zin.read(item.filename)
                zout.writestr(item, payload)
        prev = self.store.preview_raw_upload(buf.getvalue())
        self.assertEqual(prev['cleanedCount'], 1)
        self.assertEqual(prev['cleanedSample'][0]['采集日期'], '2026-11-25')
        # P1-6: platform nk 变体归一到已有标准名 'Amazon'
        self.assertEqual(prev['cleanedSample'][0]['平台'], 'Amazon')

        # CSV 时间戳 + 占位链接清理 + PC 无处理器进 review + 超过100行未知国家仍进 unresolvedCountries
        import csv as _csv
        cbuf = io.StringIO()
        cw = _csv.writer(cbuf)
        cw.writerow(['时间周期', '采集时间', '国家/地区', '货币', '汇率', '品类', '品牌', '型号', '型号规格', '平台', '平台成交价-本币', '平台实际折扣率', '网址链接'])
        cw.writerow(['2026W48', '2026-11-25 14:30:00', 'SA', 'SAR', '3.75', '手机', 'HUAWEI', 'Pura 80', '12+512GB', 'Amazon', '3500', '15%', '打开链接'])
        cw.writerow(['2026W48', '2026-11-25T09:15:00Z', 'SA', 'SAR', '3.75', 'PC', 'HUAWEI', 'MateBook X', '16+512GB', 'Amazon', '4500', '0.1', ''])
        for idx in range(105):
            cw.writerow(['2026W48', '2026-11-25', 'SA' if idx < 101 else '极远新国ZZ', 'SAR', '0', '手机', 'HUAWEI', 'Pura 80', '', 'Amazon', '0', '', ''])
        prev_csv = self.store.preview_raw_upload(cbuf.getvalue().encode('utf-8-sig'))
        self.assertEqual(prev_csv['cleanedCount'], 1)
        self.assertEqual(prev_csv['cleanedSample'][0]['链接'], '')
        self.assertEqual(prev_csv['cleanedSample'][0]['折扣率'], '-0.15')
        self.assertIn('极远新国ZZ', prev_csv['unresolvedCountries'])
        self.assertTrue(any('PC 缺少处理器' in r['待确认原因'] for r in prev_csv['reviewSample']))

        # P1-5: 畸形 decisions / Unicode skipLines / 重复表头均报 ValueError (400)，不抛 500
        with self.assertRaises(ValueError):
            raw_cleaner.clean_raw_upload(cbuf.getvalue().encode('utf-8-sig'), self.store.tables, {'skipLines': 123})
        with self.assertRaises(ValueError):
            raw_cleaner.clean_raw_upload(cbuf.getvalue().encode('utf-8-sig'), self.store.tables, {'modelMap': ['bad']})
        with self.assertRaises(ValueError):
            raw_cleaner.clean_raw_upload(cbuf.getvalue().encode('utf-8-sig'), self.store.tables, {'updateMode': 'bad'})
        with self.assertRaises(ValueError):
            raw_cleaner.clean_raw_upload(cbuf.getvalue().encode('utf-8-sig'), self.store.tables, {'newCountries': ['bad']})
        with self.assertRaises(ValueError):
            raw_cleaner.clean_raw_upload('品牌,品牌\nA,B\n'.encode('utf-8-sig'), self.store.tables)

    def test_fuzzy_similarity_brand_aliases_cross_brand_and_gen_sibling(self):
        # 1. 品牌别名归一 + 剥离重复品牌前缀 + 词序调换 / 符号差异 + 跨品牌 + 相邻代际守卫
        self.assertEqual(raw_cleaner.normalize_brand_alias('华为'), 'HUAWEI')
        self.assertEqual(raw_cleaner.normalize_brand_alias('xiaomi'), 'XIAOMI')
        self.assertEqual(raw_cleaner.strip_brand_prefix('HUAWEI Pura 90', 'HUAWEI'), 'Pura 90')
        self.assertEqual(raw_cleaner.strip_brand_prefix('华为 Pura 90', '华为'), 'Pura 90')

        self.assertTrue(raw_cleaner.is_generation_sibling('Pura 70', 'Pura 80'))
        self.assertTrue(raw_cleaner.is_generation_sibling('iPhone 17', 'iPhone 18'))
        self.assertTrue(raw_cleaner.is_generation_sibling('Watch GT 6', 'Watch GT 7'))
        self.assertFalse(raw_cleaner.is_generation_sibling('Galaxy S25', 'Galaxy S25+'))

        # 扩展测试夹具的产品树以验证词序调换、跨品牌、代际兄弟
        extra_tree = [
            *self.store.tables['产品树'],
            {'行ID': 'T0000090', '产业': '手机', '品牌': 'APPLE', '型号': 'iPhone 16 Pro Max', '系列': 'iPhone', '传播名': '', '配置1': '', '配置2': '', '配置3': '', '配置4': '', '上一代产品': '', '是否我司': '否', '在采国家': '', '价格行数': ''},
            {'行ID': 'T0000091', '产业': '手机', '品牌': 'APPLE', '型号': 'iPhone 17', '系列': 'iPhone', '传播名': '', '配置1': '', '配置2': '', '配置3': '', '配置4': '', '上一代产品': '', '是否我司': '否', '在采国家': '', '价格行数': ''},
            {'行ID': 'T0000092', '产业': '穿戴', '品牌': 'HUAWEI', '型号': 'Watch GT 6', '系列': 'Watch GT', '传播名': '', '配置1': '', '配置2': '', '配置3': '', '配置4': '', '上一代产品': '', '是否我司': '否', '在采国家': '', '价格行数': ''},
        ]
        tables_ext = {**self.store.tables, '产品树': extra_tree}
        _, _, prod_cands = raw_cleaner._product_index(tables_ext)

        # 词序调换：iPhone Pro Max 16 -> iPhone 16 Pro Max
        cands_reorder = raw_cleaner._match_similar_product('手机', '苹果', 'iPhone Pro Max 16', prod_cands)
        self.assertTrue(cands_reorder)
        self.assertEqual(cands_reorder[0]['model'], 'iPhone 16 Pro Max')
        self.assertGreaterEqual(cands_reorder[0]['score'], 0.85)

        # 符号差异：MatePad 11.5" vs MatePad 11.5'
        cands_quote = raw_cleaner._match_similar_product('平板', '华为', 'MatePad 11.5"', prod_cands)
        self.assertTrue(cands_quote)
        self.assertEqual(cands_quote[0]['model'], "MatePad 11.5'")
        self.assertEqual(cands_quote[0]['matchType'], 'exact_nk')

        # 跨品牌误放：HUAWEI 下出现 iPhone 16 Pro Max (同产业 手机, score >= 0.85)
        cands_cross = raw_cleaner._match_similar_product('手机', 'HUAWEI', 'iPhone 16 Pro Max', prod_cands)
        self.assertTrue(any(c['brand'] == 'APPLE' and c['model'] == 'iPhone 16 Pro Max' and c.get('isCrossBrand') for c in cands_cross))

        # 相邻代际守卫：Pura 70 vs Pura 80, iPhone 18 vs iPhone 17, Watch GT 7 vs Watch GT 6
        cands_gen_pura = raw_cleaner._match_similar_product('手机', 'HUAWEI', 'Pura 70', prod_cands)
        self.assertTrue(any(c['model'] == 'Pura 80' and c.get('isGenerationSibling') for c in cands_gen_pura))
        cands_gen_iphone = raw_cleaner._match_similar_product('手机', 'APPLE', 'iPhone 18', prod_cands)
        self.assertTrue(any(c['model'] == 'iPhone 17' and c.get('isGenerationSibling') for c in cands_gen_iphone))
        cands_gen_watch = raw_cleaner._match_similar_product('穿戴', 'HUAWEI', 'Watch GT 7', prod_cands)
        self.assertTrue(any(c['model'] == 'Watch GT 6' and c.get('isGenerationSibling') for c in cands_gen_watch))

    def test_incremental_append_replace_dedup_and_new_entities(self):
        # 1. 先按增量更新导入 2 行（Pura 80 与 Mate 70 同店铺），其中 Pura 80 与已有 SA Amazon 12+512GB 2026W48 同业务键但改价
        #    注意：夹具已有行 店铺=''，我们通过相同空店铺来命中已有业务键！
        #    再放 1 条完全一致行 + 1 条文件内重复行 + 1 条新行 + 1 条新国家 + 1 条确认新品
        #    同时验证：若已有行有 采信='是'，增量更新保持 采信='是' 不被清空
        target = next(
            r for r in self.store.tables['价格主表']
            if r['国家编码'] == 'SA' and r['周'] == '2026W48' and r['型号'] == 'Pura 80' and r['配置1'] == '12+512GB'
        )
        self.store.apply('价格主表', [(1, {'行ID': target['行ID'], '采信': '是'})], reason='测试置采信', patch=True)

        unchanged_row = _raw_row(
            week='2026W48', date='2026-11-25', country='SA', ccy='SAR', fx='3.75',
            ind='手机', brand='HUAWEI', model='Mate 70', spec='12+512GB',
            platform='Amazon', store='', price='4500', rrp='', disc='',
        )
        unchanged_row['网址链接\nURL'] = ''
        unchanged_row['截图命名\nScreenshot'] = ''
        unchanged_row['促销政策\nPromo Policy'] = ''

        updated_row = _raw_row(
            week='2026W48', date='2026-11-25', country='SA', ccy='SAR', fx='3.75',
            ind='手机', brand='华为', model='Pura 80', spec='12+512GB',
            platform='Amazon', store='', price='3550', rrp='4000', disc='0.1125',
        )
        updated_row['网址链接\nURL'] = ''
        updated_row['截图命名\nScreenshot'] = ''
        updated_row['促销政策\nPromo Policy'] = ''

        # 文件内同业务键重复：先出现 1999，后出现 1888（保留后者）
        new_dup_1 = _raw_row(country='未知新国N1', ccy='CLD', fx='10', brand='HUAWEI', model='Pura 90', spec='12+256GB', store='StoreNew', price='1999')
        new_dup_2 = _raw_row(country='未知新国N1', ccy='CLD', fx='10', brand='HUAWEI', model='Pura 90', spec='12+256GB', store='StoreNew', price='1888')

        data = _make_multisheet_xlsx([('全量数据', RAW_BILINGUAL_COLS, [unchanged_row, updated_row, new_dup_1, new_dup_2])])
        decisions = {
            'updateMode': 'incremental',
            'newCountries': {'未知新国N1': {'code': 'CL', 'name': '新国N1', 'region': '拉美', 'currency': 'CLD'}},
            'confirmedNewProducts': ['手机|HUAWEI|Pura 90'],
            'seriesMap': {'手机|HUAWEI|Pura 90': 'Pura'},
        }
        prev = self.store.preview_raw_upload(data, decisions)
        self.assertEqual(prev['updateMode'], 'incremental')
        self.assertEqual(prev['cleanedCount'], 3)
        inc = prev['incrementalSummary']
        self.assertEqual(inc['duplicateInFile'], 1)
        self.assertEqual(inc['unchangedExisting'], 1)
        self.assertEqual(inc['updatedExisting'], 1)
        self.assertEqual(inc['insertedNew'], 1)
        self.assertEqual(prev['validationSummary']['error'], 0, prev['validationErrors'])
        # Pura 90 被确认全新产品后应归入 newProducts 而非 similarProducts
        self.assertEqual([p['model'] for p in prev['entityCheck']['newProducts']], ['Pura 90'])
        self.assertEqual(prev['entityCheck']['similarProducts'], [])

        # append_only 仅提交新增的 1 行
        prev_app = self.store.preview_raw_upload(data, {**decisions, 'updateMode': 'append_only'})
        self.assertEqual(prev_app['incrementalSummary']['skippedExisting'], 2)
        self.assertEqual(prev_app['incrementalSummary']['insertedNew'], 1)

        # 应用 incremental：更新 1 行 + 新增 1 行，保留原采信='是'，并注册新国家 CL & 新产品 Pura 90
        res = self.store.apply_raw_clean(data, decisions=decisions, operator='admin')
        self.assertEqual(res['summary']['update'], 1)
        self.assertEqual(res['summary']['new'], 1)
        refreshed_target = next(r for r in self.store.tables['价格主表'] if r['行ID'] == target['行ID'])
        self.assertEqual(refreshed_target['平台成交价'], '3550')
        self.assertEqual(refreshed_target['采信'], '是')
        p90_rows = [r for r in self.store.tables['价格主表'] if r['型号'] == 'Pura 90']
        self.assertEqual(len(p90_rows), 1)
        self.assertEqual(p90_rows[0]['平台成交价'], '1888')
        self.assertTrue(any(r['国家编码'] == 'CL' and r['国家名'] == '新国N1' for r in self.store.tables['国家默认平台']))
        self.assertTrue(any(r['型号'] == 'Pura 90' and r['系列'] == 'Pura' for r in self.store.tables['产品树']))

        # 再次以相同文件增量预览：此时 3 行应全部 unchangedExisting=3，无可入库变更
        prev_second = self.store.preview_raw_upload(data, decisions)
        self.assertEqual(prev_second['incrementalSummary']['unchangedExisting'], 3)
        self.assertEqual(prev_second['incrementalSummary']['insertedNew'], 0)
        self.assertEqual(prev_second['incrementalSummary']['updatedExisting'], 0)

        # replace 模式可正常替换
        res_rep = self.store.apply_raw_clean(data, decisions={**decisions, 'updateMode': 'replace'}, mode='replace', operator='admin')
        self.assertEqual(res_rep['summary']['new'], 3)
        self.assertEqual(len(self.store.tables['价格主表']), 3)

    def test_add_country_rows_dynamic_columns_without_default_models(self):
        import tables as T
        orig_cols = list(T.TABLES['国家默认平台']['columns'])
        slim_cols = ['行ID', '国家编码', '国家名', '区域', '币种', '默认平台']
        T.TABLES['国家默认平台']['columns'] = slim_cols
        try:
            self.store.columns['国家默认平台'] = list(slim_cols)
            updated = self.store._add_country_rows([
                {'国家编码': 'BR', '国家名': '巴西', '区域': '拉美', '币种': 'BRL', '平台': 'Mercado Libre'},
            ])
            br = next(r for r in updated if r['国家编码'] == 'BR')
            self.assertEqual(set(br.keys()), set(slim_cols))
            self.assertEqual((br['国家名'], br['区域'], br['币种'], br['默认平台']), ('巴西', '拉美', 'BRL', 'Mercado Libre'))
            self.assertRegex(br['行ID'], r'^C\d{7}$')
        finally:
            T.TABLES['国家默认平台']['columns'] = orig_cols
            self.store.columns['国家默认平台'] = orig_cols

    def test_weekly_incremental_live_vocab_aliases_week_alignment_and_new_configs(self):
        """每周仅传当周原始全量表：现网规格词典对齐、晚采周次自动对齐、新配置自动入树与记忆别名持久化复用。"""
        import tables as T
        # 为夹具增加穿戴 aluminium/polymer、音频、PC 处理器行，模拟真实线上表词汇特征
        tree_ext = list(self.store.tables['产品树']) + [
            {**self.store.tables['产品树'][0], '行ID': 'T0000010', '产业': '穿戴', '品牌': 'APPLE', '型号': 'Watch SERIES 11', '系列': 'Watch S', '传播名': '', '是否我司': '否', '配置1': '46mm', '配置2': ''},
            {**self.store.tables['产品树'][0], '行ID': 'T0000011', '产业': '穿戴', '品牌': 'HUAWEI', '型号': 'Watch Fit 4', '系列': 'Watch Fit', '传播名': '', '是否我司': '是', '配置1': '42mm', '配置2': ''},
            {**self.store.tables['产品树'][0], '行ID': 'T0000012', '产业': '音频', '品牌': 'HUAWEI', '型号': 'FreeBuds SE 2', '系列': 'FreeBuds', '传播名': '', '是否我司': '是', '配置1': '', '配置2': ''},
            {**self.store.tables['产品树'][0], '行ID': 'T0000013', '产业': 'PC', '品牌': 'LENOVO', '型号': 'IdeaPad Slim 3', '系列': 'IdeaPad', '传播名': '', '是否我司': '否', '配置1': 'i5-13420H', '配置2': '16+512GB'},
        ]
        price_ext = list(self.store.tables['价格主表']) + [
            {**self.store.tables['价格主表'][0], '行ID': 'P0000101', '产业': '穿戴', '品牌': 'APPLE', '型号': 'Watch SERIES 11', '配置1': '46mm', '配置2': '', '网络制式': '蓝牙', '材质': 'aluminium', '颜色': 'Silver'},
            {**self.store.tables['价格主表'][0], '行ID': 'P0000102', '产业': '穿戴', '品牌': 'HUAWEI', '型号': 'Watch Fit 4', '配置1': '42mm', '配置2': '', '网络制式': '', '材质': 'polymer', '颜色': 'Black'},
            {**self.store.tables['价格主表'][0], '行ID': 'P0000103', '产业': '音频', '品牌': 'HUAWEI', '型号': 'FreeBuds SE 2', '配置1': '', '配置2': '', '网络制式': '', '材质': '', '颜色': 'Ceramic White'},
            {**self.store.tables['价格主表'][0], '行ID': 'P0000104', '产业': 'PC', '品牌': 'LENOVO', '型号': 'IdeaPad Slim 3', '配置1': 'i5-13420H', '配置2': '16+512GB', '网络制式': '', '材质': '', '颜色': ':16 STO:512'},
        ]
        T.save_table(self.tmp, '产品树', T.TABLES['产品树']['columns'], tree_ext)
        T.save_table(self.tmp, '价格主表', T.TABLES['价格主表']['columns'], price_ext)
        self.store = Store(self.tmp)

        weekly_rows = [
            # 1) 穿戴 aluminium & polymer（与现网穿戴材质口径完全一致，且周格式为 202649）
            _raw_row(week='202649', date='2026-12-02', country='SA', ccy='SAR', fx='3.75', ind='穿戴', brand='APPLE', model='Watch SERIES 11', spec='46mm 蓝牙 aluminium Starlight', platform='Amazon', store='Official', price='1599'),
            # 2) 音频 Ceramic White（音频现网不使用材质，保留在颜色列）
            _raw_row(week='2026年第49周', date='2026-12-02', country='SA', ccy='SAR', fx='3.75', ind='音频', brand='HUAWEI', model='FreeBuds SE 2', spec='Ceramic White', platform='Amazon', store='Official', price='199'),
            # 3) 手机 Shine Titanium + 晚采日期与周期偏差（W48 写成 W49 采集日期 2026-12-02 → 自动对齐 2026W49）
            _raw_row(week='2026W48', date='2026-12-02', country='SA', ccy='SAR', fx='3.75', ind='手机', brand='HUAWEI', model='Huawei Pura 80', spec='16+1TB Shine Titanium', platform='Amazon', store='Official', price='3999'),
            # 4) PC 多词颜色 ':16 STO:512' 不污染配置1 'i5-13420H'
            _raw_row(week='W49', date='2026-12-02', country='SA', ccy='SAR', fx='3.75', ind='PC', brand='LENOVO', model='IdeaPad Slim 3', spec='i5-13420H 16+512GB :16 STO:512', platform='Amazon', store='Official', price='2499'),
        ]
        xlsx_bytes = _make_multisheet_xlsx([('全量数据', RAW_BILINGUAL_COLS, weekly_rows)])

        prev = self.store.preview_raw_upload(xlsx_bytes, {'updateMode': 'incremental'})
        self.assertEqual(prev['cleanedCount'], 4)
        self.assertEqual(prev['incrementalSummary']['weekAlignedCount'], 1)
        self.assertEqual([p['rawModel'] for p in prev['entityCheck']['similarProducts']], ['Huawei Pura 80'])
        by_m = {r['型号']: r for r in prev['cleanedSample']}
        self.assertEqual(by_m['Watch SERIES 11']['材质'], 'aluminium')
        self.assertEqual(by_m['Watch SERIES 11']['周'], '2026W49')
        self.assertEqual((by_m['FreeBuds SE 2']['材质'], by_m['FreeBuds SE 2']['颜色']), ('', 'Ceramic White'))
        self.assertEqual((by_m['IdeaPad Slim 3']['配置1'], by_m['IdeaPad Slim 3']['配置2'], by_m['IdeaPad Slim 3']['颜色']), ('i5-13420H', '16+512GB', ':16 STO:512'))

        decisions = {
            'updateMode': 'incremental',
            'modelMap': {'手机|HUAWEI|Huawei Pura 80': {'brand': 'HUAWEI', 'model': 'Pura 80'}},
        }
        prev_mapped = self.store.preview_raw_upload(xlsx_bytes, decisions)
        self.assertEqual(prev_mapped['validationSummary']['error'], 0, prev_mapped['validationErrors'])
        p80_mapped = next(r for r in prev_mapped['cleanedSample'] if r['型号'] == 'Pura 80')
        self.assertEqual((p80_mapped['周'], p80_mapped['配置1'], p80_mapped['颜色']), ('2026W49', '16+1TB', 'Shine Titanium'))

        # 确认别名映射并入库（仅传当周数据，保留历史 W46-W48，并新增 W49 到时间匹配 + 新配置 16+1TB 自动进产品树）
        res_a = self.store.apply_raw_clean(xlsx_bytes, decisions=decisions, operator='admin')
        self.assertEqual(res_a['summary']['new'], 4)

        self.assertTrue(any(r['周'] == '2026W48' for r in self.store.tables['价格主表']))
        self.assertTrue(any(r['周'] == '2026W49' and r['配置1'] == '16+1TB' and r['颜色'] == 'Shine Titanium' for r in self.store.tables['价格主表']))
        self.assertTrue(any(r['周'] == '2026W49' for r in self.store.tables['时间匹配']))
        self.assertTrue(any(r['型号'] == 'Pura 80' and r['配置1'] == '16+1TB' and r['传播名'] == 'Huawei Pura 80' for r in self.store.tables['产品树']))

        # 下周不传 modelMap 也能自动复用持久化在 raw-aliases.json 的别名
        next_week_rows = [_raw_row(week='2026W50', date='2026-12-09', country='SA', ccy='SAR', fx='3.75', ind='手机', brand='HUAWEI', model='Huawei Pura 80', spec='12+256GB', platform='Amazon', store='Official', price='3100')]
        xlsx_w50 = _make_multisheet_xlsx([('全量数据', RAW_BILINGUAL_COLS, next_week_rows)])
        prev_50 = self.store.preview_raw_upload(xlsx_w50, {'updateMode': 'incremental'})
        self.assertEqual(prev_50['validationSummary']['error'], 0, prev_50['validationErrors'])
        self.assertGreaterEqual(prev_50.get('savedAliasesApplied', 0), 1)
        self.assertEqual(prev_50['cleanedSample'][0]['型号'], 'Pura 80')
        self.assertEqual(prev_50['entityCheck']['similarProducts'], [])

    def test_parsed_sheet_cache_avoids_repeated_xlsx_parse(self):
        """同一份原始全量表在不同 decisions 下重跑清洗时，复用内存解析缓存、不重复解压解析 xlsx。"""
        from unittest.mock import patch
        import raw_cleaner
        import xlsx_io

        raw_cleaner.clear_parsed_sheet_cache()
        raw_bytes = _make_multisheet_xlsx([
            ('全量数据', RAW_BILINGUAL_COLS, [
                _raw_row(brand='HUAWEI', model='Huawei Pura 80', price='3520', store='CacheTestStore'),
            ]),
        ])
        orig_read = xlsx_io.read_xlsx_rows
        calls = {'n': 0}

        def counted_read(*args, **kwargs):
            calls['n'] += 1
            return orig_read(*args, **kwargs)

        with patch.object(xlsx_io, 'read_xlsx_rows', side_effect=counted_read):
            r1 = raw_cleaner.clean_raw_upload(raw_bytes, self.store.tables, {})
            r2 = raw_cleaner.clean_raw_upload(
                raw_bytes,
                self.store.tables,
                {'modelMap': {'手机|HUAWEI|Huawei Pura 80': {'brand': 'HUAWEI', 'model': 'Pura 80'}}},
            )
        self.assertEqual(calls['n'], 1)
        self.assertEqual(r1['totalRawRows'], 1)
        self.assertEqual(r2['totalRawRows'], 1)


class RawCleanerServerApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix='pl-raw-api-')
        write_fixture(cls.dir)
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
                st, _, _ = cls.call('GET', '/api/ping')
                if st == 200:
                    return
            except OSError:
                time.sleep(0.2)
        raise RuntimeError('测试服务器未就绪')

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
        body = None if payload is None else (payload if isinstance(payload, (bytes, str)) else json.dumps(payload))
        if isinstance(body, str):
            body = body.encode('utf-8')
        h = {'Content-Type': 'application/json'} if isinstance(payload, dict) else {}
        h.update(headers or {})
        conn.request(method, path, body=body, headers=h)
        res = conn.getresponse()
        data = res.read()
        conn.close()
        try:
            parsed = json.loads(data) if data else None
        except ValueError:
            parsed = data
        return res.status, parsed, dict(res.getheaders())

    def login(self, username, password):
        st, _, hdrs = self.call('POST', '/api/auth/login', {'username': username, 'password': password})
        self.assertEqual(st, 200)
        return hdrs['Set-Cookie'].split(';')[0]

    def test_raw_clean_endpoints_and_rbac(self):
        admin_cookie = self.login('admin', '123')
        st_u, _, _ = self.call(
            'POST',
            '/api/users',
            {'username': 'viewer1', 'password': 'pw_viewer_1', 'role': 'viewer'},
            {'Cookie': admin_cookie},
        )
        self.assertEqual(st_u, 200)
        viewer_cookie = self.login('viewer1', 'pw_viewer_1')

        raw_xlsx = _make_multisheet_xlsx([
            ('全量数据', RAW_BILINGUAL_COLS, [
                _raw_row(brand='HUAWEI', model='Huawei Pura 80', price='3520', store='CleanApiStore'),
            ]),
        ])
        b64 = base64.b64encode(raw_xlsx).decode('ascii')

        # 1. 标准导入端点识别原始全量表并返回 raw_full_table_detected
        tbl_enc = urllib.parse.quote('价格主表')
        st_imp, body_imp, _ = self.call(
            'POST',
            f'/api/tables/{tbl_enc}/import?mode=upsert&dryRun=1',
            raw_xlsx,
            {'Cookie': admin_cookie, 'Content-Type': 'application/octet-stream'},
        )
        self.assertEqual(st_imp, 400)
        self.assertEqual(body_imp.get('code'), 'raw_full_table_detected')
        self.assertEqual(body_imp.get('sheet'), '全量数据')

        # 2. viewer 角色禁止调用 raw-clean 接口
        st_v, _, _ = self.call(
            'POST',
            '/api/tables/raw-clean/preview',
            {'fileBase64': b64, 'fileName': 'raw.xlsx'},
            {'Cookie': viewer_cookie},
        )
        self.assertEqual(st_v, 403)

        # 3. preview / export / apply 全链路（含 updateMode）
        st_p, prev, _ = self.call(
            'POST',
            '/api/tables/raw-clean/preview',
            {'fileBase64': b64, 'fileName': 'raw.xlsx', 'updateMode': 'incremental'},
            {'Cookie': admin_cookie},
        )
        self.assertEqual(st_p, 200)
        self.assertEqual(prev['cleanedCount'], 1)
        self.assertEqual(prev['updateMode'], 'incremental')
        self.assertEqual(prev['incrementalSummary']['insertedNew'], 1)
        ver = prev['tablesVersion']

        st_bad_mode, _, _ = self.call(
            'POST',
            '/api/tables/raw-clean/preview',
            {'fileBase64': b64, 'updateMode': 'invalid_mode'},
            {'Cookie': admin_cookie},
        )
        self.assertEqual(st_bad_mode, 400)

        st_exp, exp_bytes, _ = self.call(
            'POST',
            '/api/tables/raw-clean/export',
            {'fileBase64': b64, 'kind': 'cleaned'},
            {'Cookie': admin_cookie},
        )
        self.assertEqual(st_exp, 200)
        self.assertTrue(xlsx_io.is_xlsx(exp_bytes))

        # 错误版本号触发 409
        st_409, b409, _ = self.call(
            'POST',
            '/api/tables/raw-clean/apply',
            {
                'fileBase64': b64,
                'decisions': {'modelMap': {'手机|HUAWEI|Huawei Pura 80': {'brand': 'HUAWEI', 'model': 'Pura 80'}}},
            },
            {'Cookie': admin_cookie, 'If-Match': '"stale-ver"'},
        )
        self.assertEqual(st_409, 409)
        self.assertEqual(b409.get('code'), 'version_conflict')

        # 正确版本号写入成功
        st_ok, bok, _ = self.call(
            'POST',
            '/api/tables/raw-clean/apply',
            {
                'fileBase64': b64,
                'updateMode': 'incremental',
                'decisions': {'modelMap': {'手机|HUAWEI|Huawei Pura 80': {'brand': 'HUAWEI', 'model': 'Pura 80'}}},
            },
            {'Cookie': admin_cookie, 'If-Match': f'"{ver}"'},
        )
        self.assertEqual(st_ok, 200)
        self.assertEqual(bok['summary']['new'], 1)
        self.assertEqual(bok['updateMode'], 'incremental')

        # 再次以 append_only 预览同一文件应识别为已存在跳过
        st_app, prev_app, _ = self.call(
            'POST',
            '/api/tables/raw-clean/preview',
            {
                'fileBase64': b64,
                'decisions': {
                    'updateMode': 'append_only',
                    'modelMap': {'手机|HUAWEI|Huawei Pura 80': {'brand': 'HUAWEI', 'model': 'Pura 80'}},
                },
            },
            {'Cookie': admin_cookie},
        )
        self.assertEqual(st_app, 200)
        self.assertEqual(prev_app['incrementalSummary']['skippedExisting'], 1)


if __name__ == '__main__':
    unittest.main()
