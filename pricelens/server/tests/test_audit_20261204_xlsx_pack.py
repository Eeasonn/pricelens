"""审计 2026-12-04（F-server-build.md）修复的回归测试 · xlsx 读取 xlsx_io.py / 导入解析 store.parse_upload /
打包 pack_builder.py。
覆盖：F-30 F-31 F-32 F-33（导入侧）；F-34 F-35 F-36 F-38 F-59 F-66（打包侧）；F-63 里 xlsx 相关的最小用例。
xlsx 全部用 zipfile 现场拼最小文件；打包只走纯函数（不起 Store，不写任何数据目录）。
运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import io
import os
import struct
import sys
import unittest
import zipfile
from datetime import date, datetime, timedelta
from unittest import mock
from xml.sax.saxutils import escape

SERVER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SERVER)

import pack_builder  # noqa: E402
import tables as T  # noqa: E402
import xlsx_io  # noqa: E402
from store import Store  # noqa: E402
from test_audit_20261204_store import conflict_pair, csv_bytes, make_xlsx, sheet, str_cells, text_cell  # noqa: E402
from test_data_service import TempDataTest, decode_facts, fixture_tables, price_row  # noqa: E402

NS_MAIN = xlsx_io.NS[1:-1]
NS_R = xlsx_io.NS_R[1:-1]
NS_PR = xlsx_io.NS_PR[1:-1]
HYPERLINK_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink'


def sheet_r(rows_xml, tail=''):
    """带 xmlns:r 的页签（超链接用 r:id 引用关系部件）。"""
    return f'<worksheet xmlns="{NS_MAIN}" xmlns:r="{NS_R}"><sheetData>{rows_xml}</sheetData>{tail}</worksheet>'


def rels_part(targets):
    """{rId: 目标} → sheet 的关系部件（全部是外部超链接）。"""
    items = ''.join(f'<Relationship Id="{rid}" Type="{HYPERLINK_TYPE}" Target="{escape(url)}" TargetMode="External"/>'
                    for rid, url in targets.items())
    return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{NS_PR}">{items}</Relationships>'


def hyperlinks_xml(items):
    """items = [(ref, rId 或 None)]；rId 为 None = 只有 location 的页内跳转。"""
    out = []
    for ref, rid in items:
        attr = f' r:id="{rid}"' if rid else ' location="Sheet2!A1"'
        out.append(f'<hyperlink ref="{ref}"{attr}/>')
    return f'<hyperlinks>{"".join(out)}</hyperlinks>'


def formula_cell(ref, text, cached='打开链接'):
    return f'<c r="{ref}" t="str"><f>{escape(text)}</f><v>{escape(cached)}</v></c>'


def plain_zip(files):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as zf:
        for name, text in files.items():
            zf.writestr(name, text.encode('utf-8'))
    return buf.getvalue()


def local_headers(data):
    """依次给出 (本地头偏移, 文件名长度, 额外字段长度)：本地头 30 字节 + 文件名 + 额外字段 + 压缩数据。"""
    cd = data.rfind(b'PK\x05\x06')
    cd_start = struct.unpack('<I', data[cd + 16:cd + 20])[0]
    pos = 0
    while pos < cd_start:
        assert data[pos:pos + 4] == b'PK\x03\x04', data[pos:pos + 4]
        n, e = struct.unpack('<HH', data[pos + 26:pos + 30])
        csize = struct.unpack('<I', data[pos + 18:pos + 22])[0]
        yield pos, n, e
        pos += 30 + n + e + csize


def central_headers(data):
    """依次给出中央目录里每条记录的偏移（固定 46 字节 + 文件名 + 额外字段 + 注释）。"""
    cd = data.rfind(b'PK\x05\x06')
    pos = struct.unpack('<I', data[cd + 16:cd + 20])[0]
    while data[pos:pos + 4] == b'PK\x01\x02':
        n, e, c = struct.unpack('<HHH', data[pos + 28:pos + 34])
        yield pos
        pos += 46 + n + e + c


def patch_headers(data, local_off, central_off, value):
    """给所有本地头 / 中央目录记录的同一个 2 字节字段写一个值（flags / 压缩方式等）。"""
    b = bytearray(data)
    for pos, _, _ in local_headers(data):
        struct.pack_into('<H', b, pos + local_off, value)
    for pos in central_headers(data):
        struct.pack_into('<H', b, pos + central_off, value)
    return bytes(b)


def forge_declared_size(data, size):
    """把各条目声明的原始大小改小（本地头 +22、中央目录 +24）：模拟中央目录里声明大小造假的 zip。"""
    b = bytearray(data)
    for pos, _, _ in local_headers(data):
        struct.pack_into('<I', b, pos + 22, size)
    for pos in central_headers(data):
        struct.pack_into('<I', b, pos + 24, size)
    return bytes(b)


def blank(table):
    return {c: '' for c in T.TABLES[table]['columns']}


# ---------------- xlsx 读取器 ----------------

class XlsxAuditTest(unittest.TestCase):
    def promo_xlsx(self, n=3):
        rows = ''.join(str_cells(i + 2, ['', 'SA', f'促销{i}', '2026-11-27', '2026-11-30', None]) for i in range(n))
        return make_xlsx(sheet(str_cells(1, ['行ID', '国家', '促销名', '开始', '结束', '关联平台']) + rows))

    # F-30
    def test_limits_are_declared(self):
        self.assertEqual(xlsx_io.MAX_UNPACKED_BYTES, 1024 * 1024 * 1024)
        self.assertEqual(xlsx_io.MAX_ROWS, 2_000_000)

    def test_unread_extra_sheet_does_not_trip_unpacked_limit(self):
        xml = sheet(str_cells(1, ['促销名']) + str_cells(2, ['黑五']))
        data = make_xlsx(xml, {'xl/worksheets/sheet2.xml': '<worksheet>' + ('x' * 80_000) + '</worksheet>'})
        with mock.patch.object(xlsx_io, 'MAX_UNPACKED_BYTES', 50_000):
            cols, rows = xlsx_io.read_xlsx(data)
        self.assertEqual(cols, ['促销名'])
        self.assertEqual(rows, [{'促销名': '黑五'}])

    def test_unpacked_size_over_limit_is_rejected_before_decompressing(self):
        big = 'a' * 500_000
        data = make_xlsx(sheet(str_cells(1, ['促销名']) + str_cells(2, [big])))
        self.assertLess(len(data), 8_000)  # 压缩后不到 8 KB，解压后 500 KB
        with mock.patch.object(xlsx_io, 'MAX_UNPACKED_BYTES', 100_000):
            with self.assertRaises(xlsx_io.XlsxError) as ctx:
                xlsx_io.read_xlsx_rows(data)
        self.assertIn('解压', str(ctx.exception))
        with mock.patch.object(xlsx_io, 'MAX_UNPACKED_BYTES', 1024 * 1024):
            self.assertEqual(len(xlsx_io.read_xlsx_rows(data)[1]), 1)  # 上限内照常读

    def test_streaming_reader_stops_at_limit(self):
        """声明大小可以造假：真正解压出来的字节也要按上限计数（防 zip 炸弹的第二道闸）。"""
        fp = xlsx_io._CappedReader(io.BytesIO(b'x' * 1000), 500)
        buf = bytearray(300)
        self.assertEqual(fp.readinto(buf), 300)
        self.assertEqual(fp.readinto(memoryview(buf)[:200]), 200)  # 正好读到上限
        fp = xlsx_io._CappedReader(io.BytesIO(b'x' * 500), 500)  # 流正好在限额处结束：按读尽处理，不算超限
        buf = bytearray(600)
        self.assertEqual(fp.readinto(buf), 500)
        self.assertEqual(fp.readinto(buf), 0)
        fp = xlsx_io._CappedReader(io.BytesIO(b'x' * 1000), 500)
        fp.readinto(buf)
        with self.assertRaises(xlsx_io.XlsxError):
            fp.readinto(buf)

    def test_forged_declared_size_is_still_a_400(self):
        data = forge_declared_size(self.promo_xlsx(), 40)  # 页签声明 40 字节：读出来是截断的 XML
        with self.assertRaises(xlsx_io.XlsxError):
            xlsx_io.read_xlsx_rows(data)

    def test_row_count_over_limit_is_rejected(self):
        data = self.promo_xlsx(n=12)
        with mock.patch.object(xlsx_io, 'MAX_ROWS', 10):
            with self.assertRaises(xlsx_io.XlsxError) as ctx:
                xlsx_io.read_xlsx_rows(data)
        self.assertIn('行数', str(ctx.exception))
        with mock.patch.object(xlsx_io, 'MAX_ROWS', 12):
            self.assertEqual(len(xlsx_io.read_xlsx_rows(data)[1]), 12)

    # F-31
    def test_hyperlink_targets_are_read_from_sheet_rels(self):
        xml = sheet_r(
            str_cells(1, ['促销名', '链接', '链接2', '备注'])
            + '<row r="2">' + text_cell('A2', '黑五') + text_cell('B2', '打开链接') + text_cell('C2', '打开链接')
            + text_cell('D2', '活动说明') + '</row>',
            tail=hyperlinks_xml([('B2', 'rId1'), ('C2:D2', 'rId2'), ('D2', 'rId9'), ('A2', None)]))
        data = make_xlsx(xml, {'xl/worksheets/_rels/sheet1.xml.rels': rels_part({
            'rId1': 'https://example.com/a', 'rId2': 'https://example.com/b?x=1&y=2', 'rId3': 'https://ignored.example/'})})
        cols, numbered, hrefs = xlsx_io.read_xlsx_rows(data)
        self.assertEqual(hrefs, {2: {'链接': 'https://example.com/a', '链接2': 'https://example.com/b?x=1&y=2'}})
        self.assertEqual(numbered[0][1]['链接'], '打开链接')  # 单元格的值仍是显示文字；用哪一个是上层（parse_upload）的决定
        self.assertEqual(xlsx_io.read_xlsx(data), (cols, [r for _, r in numbered]))  # 旧接口形状不变

    def test_hyperlink_formula_first_argument_is_read(self):
        xml = sheet_r(str_cells(1, ['促销名', '链接', '链接2', '数量'])
                      + '<row r="2">' + text_cell('A2', 'x')
                      + formula_cell('B2', 'HYPERLINK("https://example.com/c","打开链接")')
                      + formula_cell('C2', '=HYPERLINK("https://example.com/d","打开链接")')
                      + '<c r="D2"><f>SUM(1,2)</f><v>3</v></c></row>'
                      + '<row r="3">' + formula_cell('B3', 'HYPERLINK(Z1,"打开链接")') + text_cell('C3', '=1+1') + '</row>')
        _, numbered, hrefs = xlsx_io.read_xlsx_rows(make_xlsx(xml))
        self.assertEqual(hrefs, {2: {'链接': 'https://example.com/c', '链接2': 'https://example.com/d'}})
        self.assertEqual(numbered[0][1]['数量'], '3')      # 公式不执行，取缓存值
        self.assertEqual(numbered[1][1]['链接2'], '=1+1')  # 以 = 开头的文本只是文本

    def test_excel_date_serial_convention(self):
        """F-33：只按「列名像日期」的约定把序列号转日期（不读 styles.xml）；带时间小数位的序列号取日期部分。"""
        serial = 46321
        expected = (date(1899, 12, 30) + timedelta(days=serial)).isoformat()
        xml = sheet(str_cells(1, ['采集日期', '销量'])
                    + f'<row r="2"><c r="A2"><v>{serial}.5</v></c><c r="B2"><v>{serial}</v></c></row>'
                    + f'<row r="3"><c r="A3"><v>{serial}</v></c><c r="B3"><v>45000</v></c></row>')
        _, rows = xlsx_io.read_xlsx(make_xlsx(xml))  # 旧接口：只要行
        self.assertEqual([r['采集日期'] for r in rows], [expected, expected])
        self.assertEqual([r['销量'] for r in rows], [str(serial), '45000'])  # 别的列里的 5 位数是数字，不是日期
        self.assertEqual(expected, '2026-10-26')


class XlsxBadFileAuditTest(unittest.TestCase):
    """F-32：坏 xlsx 一律转成 xlsx_io.XlsxError（ValueError 的子类 → 接口层 400），不再漏成 500。"""

    good = None

    def check(self, data, *words):
        with self.assertRaises(xlsx_io.XlsxError) as ctx:
            xlsx_io.read_xlsx_rows(data)
        for w in words:
            self.assertIn(w, str(ctx.exception))
        self.assertIsInstance(ctx.exception, ValueError)

    def test_docx_renamed_to_xlsx(self):
        data = plain_zip({'[Content_Types].xml': '<Types/>', '_rels/.rels': '<Relationships/>', 'word/document.xml': '<w:document/>'})
        self.check(data, '不是有效的 xlsx')

    def test_truncated_zip(self):
        good = make_xlsx(sheet(str_cells(1, ['促销名']) + str_cells(2, ['黑五'])))
        self.check(good[:70], '不是有效的 xlsx')
        self.check(good[:-20], '不是有效的 xlsx')

    def test_broken_sheet_xml(self):
        good = make_xlsx(sheet(str_cells(1, ['促销名']) + str_cells(2, ['黑五'])))
        self.check(make_xlsx('<worksheet'), '损坏')

    def test_encrypted_entry(self):
        data = patch_headers(self.good_xlsx(), local_off=6, central_off=8, value=1)  # flags 的第 0 位 = 加密
        self.check(data, '加密')

    def test_unsupported_compression_method(self):
        data = patch_headers(self.good_xlsx(), local_off=8, central_off=10, value=99)
        self.check(data, '压缩')

    def test_sheet_part_missing(self):
        """workbook 指向的页签部件不在包里（以前 KeyError 漏成 500）。"""
        base = make_xlsx(sheet(str_cells(1, ['促销名']) + str_cells(2, ['黑五'])))
        buf = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(base)) as src, zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as dst:
            for name in src.namelist():
                if name != 'xl/worksheets/sheet1.xml':
                    dst.writestr(name, src.read(name))
        self.check(buf.getvalue(), '不是有效的 xlsx')

    @staticmethod
    def good_xlsx():
        return make_xlsx(sheet(str_cells(1, ['促销名']) + str_cells(2, ['黑五'])))


# ---------------- 导入解析（store.parse_upload） ----------------

class ImportAuditTest(TempDataTest):
    def setUp(self):
        super().setUp()
        self.store = Store(self.dir)

    def test_store_import_turns_bad_xlsx_into_400(self):
        """经 Store.parse_upload：坏文件抛 XlsxError（是 ValueError 的子类）→ 接口层回 400 而不是 500。"""
        bad = [plain_zip({'word/document.xml': '<w/>'}), XlsxBadFileAuditTest.good_xlsx()[:70],
               patch_headers(XlsxBadFileAuditTest.good_xlsx(), local_off=6, central_off=8, value=1),
               b'\xff\xfe\x00\x01\x02']
        for data in bad:
            with self.assertRaises(ValueError) as ctx:
                self.store.parse_upload('大促表', data)
            self.assertNotIsInstance(ctx.exception, (KeyError, SyntaxError, RuntimeError))  # 这些以前会漏成 500
        # 好文件照常
        head = self.store.template_columns('大促表')
        good = make_xlsx(sheet(str_cells(1, head) + str_cells(2, ['', 'SA', '黑五', '2026-11-27', '2026-11-30', None])))
        parsed = self.store.parse_upload('大促表', good)
        self.assertEqual([r['促销名'] for _, r in parsed], ['黑五'])
        # csv 里的坏文件同样是 400：NUL 字节、超长单元格（csv 模块自己抛的错以前会漏成 500）
        for text in ('行ID\x00,国家\n', '行ID,国家,促销名,开始,结束\n,SA,' + '长' * 200_000 + ',2026-11-27,2026-11-30\n'):
            with self.assertRaises(ValueError):
                self.store.parse_upload('大促表', text.encode('utf-8-sig'))

    def test_import_takes_hyperlink_target_for_link_columns_only(self):
        """F-31：链接列的超链接取目标地址（显示文字「打开链接」只是占位）；别的列保留显示文字。"""
        cols = self.store.template_columns('链接运营表')
        row = dict(blank('链接运营表'), 国家='SA', 产业='手机', 平台='Shopee', 品牌='HUAWEI', 型号='Pura 80', 配置1='12+256GB',
                   链接='打开链接', 链接来源='人工')
        i_link, i_pf = cols.index('链接'), cols.index('平台')
        xml = sheet_r(str_cells(1, cols) + str_cells(2, [row.get(c) for c in cols]),
                      tail=hyperlinks_xml([(f'{xlsx_io.col_name(i_link)}2', 'rId1'), (f'{xlsx_io.col_name(i_pf)}2', 'rId2')]))
        data = make_xlsx(xml, {'xl/worksheets/_rels/sheet1.xml.rels': rels_part({
            'rId1': 'https://shopee.example/p/1?x=1', 'rId2': 'https://example.com/brand'})})
        parsed = self.store.parse_upload('链接运营表', data)
        self.assertEqual(parsed[0][1]['链接'], 'https://shopee.example/p/1?x=1')
        self.assertEqual(parsed[0][1]['平台'], 'Shopee')
        self.store.apply('链接运营表', parsed, reason='F-31 用例')
        saved = next(r for r in self.store.tables['链接运营表'] if r['平台'] == 'Shopee')
        self.assertEqual((saved['链接'], saved['平台']), ('https://shopee.example/p/1?x=1', 'Shopee'))

    def test_import_rejects_javascript_hyperlink_in_price_table(self):
        """F-20 / F-31：读出目标地址之后，价格主表的链接规则才真正拦得住伪协议。"""
        cols = self.store.template_columns('价格主表')
        i_link = cols.index('链接')
        r = price_row('', '2026W49', '2026-12-02', 'SA', '手机', 'HUAWEI', 'Pura 80', 3050, c1='12+256GB')
        xml = sheet_r(str_cells(1, cols) + str_cells(2, [r.get(c) for c in cols]), tail=hyperlinks_xml([(f'{xlsx_io.col_name(i_link)}2', 'rId1')]))
        data = make_xlsx(xml, {'xl/worksheets/_rels/sheet1.xml.rels': rels_part({'rId1': 'javascript:alert(1)'})})
        parsed = self.store.parse_upload('价格主表', data)
        self.assertEqual(parsed[0][1]['链接'], 'javascript:alert(1)')
        res = self.store.validate('价格主表', parsed)[0]
        self.assertEqual(res['status'], 'error', res)
        self.assertTrue(any('javascript:alert(1)' in x for x in res['reasons']), res['reasons'])

    def test_csv_row_count_is_capped_too(self):
        """F-30 同理：64 MB 的空行 csv 能撑出三千万行 → csv 与 xlsx 同一行数上限。"""
        head = ['行ID', '国家', '促销名', '开始', '结束', '关联平台']
        lines = [head] + [['', 'SA', f'促销{n}', '2026-11-27', '2026-11-30', ''] for n in range(12)]
        with mock.patch.object(xlsx_io, 'MAX_ROWS', 10):
            with self.assertRaises(ValueError) as ctx:
                self.store.parse_upload('大促表', csv_bytes(lines))
        self.assertIn('行数', str(ctx.exception))
        self.assertEqual(len(self.store.parse_upload('大促表', csv_bytes(lines))), 12)

    def test_csv_line_number_counts_multiline_cells(self):
        head = ['行ID', '国家', '促销名', '开始', '结束', '关联平台']
        good = ['', 'DE', '黑五', '2026-11-27', '2026-11-30', '']
        quoted = ['', 'DE', '第一行\n第二行', '2026-11-27', '2026-11-30', '']
        parsed = self.store.parse_upload('大促表', csv_bytes([head, good, quoted, good]))
        self.assertEqual([line for line, _ in parsed], [2, 3, 5])


# ---------------- 打包 ----------------

class PackAuditTest(unittest.TestCase):
    def build(self, **over):
        t = fixture_tables()
        for k, v in over.items():
            t[k] = v
        return pack_builder.PackBuilder().build(t)

    @staticmethod
    def col_by_rid(pack, name):
        f = decode_facts(pack)
        vals = f['dict'][name] if name in f['dict'] else None
        out = {}
        for rid, i in zip(f['cols']['rid'], f['cols'][name]):
            out[f'P{rid:07d}'] = vals[i] if vals is not None else i
        return out

    @staticmethod
    def time_rows(*specs):
        out = []
        for i, (week, start, end, month, quarter) in enumerate(specs):
            out.append(dict(blank('时间匹配'), 行ID=f'W{i + 1:07d}', 周=week, **{'起始日(周一)': start, '结束日(周日)': end, '月': month, '季': quarter}))
        return out

    # F-34
    def test_url_is_whitelisted_to_http_and_bad_ones_are_counted(self):
        price = [dict(r) for r in fixture_tables()['价格主表']]
        for i, url in enumerate(['https://example.com/ok', 'javascript:alert(1)', 'data:text/html,x', '  http://example.com/trim  ',
                                 'HTTPS://example.com/upper', '//example.com/protocol-relative', '打开链接']):
            price[i]['链接'] = url
        pack = self.build(价格主表=price)
        url = self.col_by_rid(pack, 'url')
        self.assertEqual([url[f'P{n:07d}'] for n in range(1, 8)],
                         ['https://example.com/ok', '', '', 'http://example.com/trim', 'HTTPS://example.com/upper', '', ''])
        self.assertEqual(pack['meta']['invalidUrls'], ['P0000002', 'P0000003', 'P0000006', 'P0000007'])
        self.assertEqual(self.build()['meta']['invalidUrls'], [])  # 干净数据 = 空列表（字段恒在）

    # F-35
    def test_trusted_flag_only_for_exact_yes(self):
        price = [dict(r) for r in fixture_tables()['价格主表'][:4]]
        for r, v in zip(price, ['是', '', '否', ' 是 ']):
            r['采信'] = v
        pack = self.build(价格主表=price)
        self.assertEqual(self.col_by_rid(pack, 'tr'), {'P0000001': 1, 'P0000002': 0, 'P0000003': 0, 'P0000004': 1})

    # F-36
    def test_generated_at_carries_timezone_offset(self):
        pack = self.build()
        ts = datetime.fromisoformat(pack['generatedAt'])
        self.assertIsNotNone(ts.tzinfo)
        self.assertLess(abs(datetime.now().astimezone() - ts), timedelta(seconds=5))

    # F-38
    def test_ladder_bad_rows_are_recorded_in_meta(self):
        ladder = [dict(blank('档位阶梯'), 行ID='G0000001', 产业='手机', 档位='<200 / 200-400 / 400+', **{'分界点(美元)': '200 / abc'}),
                  dict(blank('档位阶梯'), 行ID='G0000002', 产业='平板', 档位='<150 / 150-250 / 250+', **{'分界点(美元)': '150'}),
                  dict(blank('档位阶梯'), 行ID='G0000003', 产业='家电', 档位='<1 / 1+', **{'分界点(美元)': '1'}),
                  dict(blank('档位阶梯'), 行ID='G0000004', 产业='穿戴', 档位='<25 / 25-75 / 75-150 / 150+', **{'分界点(美元)': '25 / 75 / 150'})]
        pack = self.build(档位阶梯=ladder)
        errs = {e['rowId']: e['reasons'] for e in pack['meta']['ladderErrors']}
        self.assertEqual(sorted(errs), ['G0000001', 'G0000002', 'G0000003'])
        self.assertTrue(any('abc' in r for r in errs['G0000001']))
        self.assertTrue(any('2 个' in r for r in errs['G0000002']))
        self.assertTrue(any('家电' in r for r in errs['G0000003']))
        self.assertEqual(sorted(pack['dims']['tier']['ladders']), ['wearable'])
        self.assertTrue(all(p['tier_code'] == '—' for p in pack['dims']['product']))
        self.assertEqual(self.build()['meta']['ladderErrors'], [])

    # F-66 / F-59 / F-38
    def test_time_dim_derives_month_quarter_and_wednesday_from_iso_week(self):
        rows = self.time_rows(
            ('2026W23', '2026-06-01', '2026-06-07', '202606', '2026Q3'),  # 季写错（现网出过的错：6 月写成 Q3）
            ('2026W24', '2026-06-09', '2026-06-14', '', ''),              # 起始日不是周一、月季留空
            ('2026W25', 'bad', '2026-06-21', '202606', '2026Q2'),         # 起始日解析不了
        )
        pack = self.build(时间匹配=rows)
        time = {r['week_id']: r for r in pack['dims']['time']}
        self.assertEqual(time['202623'], {'week_id': '202623', 'week_wed_date': '2026-06-03', 'month_id': '202606', 'quarter_id': '2026Q2', 'week_start_date': '2026-06-01'})
        self.assertEqual(time['202624'], {'week_id': '202624', 'week_wed_date': '2026-06-10', 'month_id': '202606', 'quarter_id': '2026Q2', 'week_start_date': '2026-06-08'})
        self.assertEqual(time['202625'], {'week_id': '202625', 'week_wed_date': '2026-06-17', 'month_id': '202606', 'quarter_id': '2026Q2', 'week_start_date': '2026-06-15'})
        errs = {e['rowId']: e['reasons'] for e in pack['meta']['timeTableErrors']}
        self.assertEqual(sorted(errs), ['W0000001', 'W0000002', 'W0000003'])
        self.assertTrue(any('2026Q2' in r for r in errs['W0000001']), errs)
        self.assertTrue(any('2026-06-08' in r for r in errs['W0000002']), errs)
        self.assertTrue(any('起始日' in r for r in errs['W0000003']), errs)
        self.assertEqual(self.build()['meta']['timeTableErrors'], [])

    def test_time_row_with_bad_week_label_falls_back_to_table_values_and_is_recorded(self):
        """周不是合法 ISO 周 → 派生不了：按表里的日期照常进包（保持原行为），但记进 meta。"""
        pack = self.build(时间匹配=self.time_rows(('2026-99', '2026-06-01', '2026-06-07', '202606', '2026Q2')))
        time = {r['week_id']: r for r in pack['dims']['time']}
        self.assertEqual(time['2026-99']['week_wed_date'], '2026-06-03')  # week_id 原样（没有 W 可去），与旧行为一致
        self.assertEqual(len(pack['meta']['timeTableErrors']), 1)

    # F-59
    def test_launch_date_is_wednesday_of_first_priced_week(self):
        rows = self.time_rows(('2026W46', '2026-11-18', '2026-11-22', '202611', '2026Q4'))  # 起始日手填成了周三
        pack = self.build(时间匹配=rows)
        p = next(p for p in pack['dims']['product'] if p['model_name'] == 'Pura 80' and p['cat1'] == '12+256GB')
        self.assertEqual((p['first_week'], p['launch_date']), ('202646', '2026-11-11'))
        self.assertTrue(any('2026-11-09' in r for e in pack['meta']['timeTableErrors'] for r in e['reasons']))
        # 时间匹配表里没有这一周：照样按 ISO 周历派生
        pack = self.build(时间匹配=[])
        p = next(p for p in pack['dims']['product'] if p['model_name'] == 'Pura 80' and p['cat1'] == '12+256GB')
        self.assertEqual(p['launch_date'], '2026-11-11')

    def test_iso_week_info_rejects_non_ascii_digits(self):
        """F-22 同理：\\d 认全角数字，int() 也认 → 周历里会多出「合法」的周；只认 ASCII 数字。"""
        self.assertIsNone(pack_builder.iso_week_info('２０２６W４９'))
        self.assertEqual(pack_builder.iso_week_info('2026W49')['wed'], '2026-12-02')

    def test_sku_id_conflict_is_an_explicit_error(self):
        """F-07 / F-63 / P1-16：两个不同的配置落成同一个 base slug 时绝不静默合并成一个 SKU，确定性追加短哈希消歧。"""
        tables = fixture_tables()
        a, b = conflict_pair()  # 配置3='A-B' 与 配置3='A'、配置4='B'：parts_slug 相同
        price_ab = tables['价格主表'] + [a, b]
        price_ba = tables['价格主表'] + [b, a]
        out_ab = pack_builder.build_products_and_facts(price_ab, pack_builder.Index(tables['产品树'], price_ab), {})
        out_ba = pack_builder.build_products_and_facts(price_ba, pack_builder.Index(tables['产品树'], price_ba), {})
        pad_skus_ab = [p['sku_id'] for p in out_ab['products'] if p['model_name'] == "MatePad 11.5'" and any(tok in p['romram'] for tok in ('A-B', 'A B'))]
        pad_skus_ba = [p['sku_id'] for p in out_ba['products'] if p['model_name'] == "MatePad 11.5'" and any(tok in p['romram'] for tok in ('A-B', 'A B'))]
        self.assertEqual(len(pad_skus_ab), 2)
        self.assertEqual(len(set(pad_skus_ab)), 2)
        self.assertEqual(pad_skus_ab, pad_skus_ba)
        self.assertEqual(out_ab['factRows'], 29)
        self.assertEqual(self.build()['meta']['factRows'], 27)  # 正常数据不受影响

    def test_priced_row_with_bad_fx_is_left_out_and_reported(self):
        """F-40：有价但汇率缺失 / 非正的行不进包（以前按 1.0 打包，本币价被当成美元价进图），行 ID 记进 meta.badFxRows。"""
        tables = fixture_tables()
        bad = [dict(tables['价格主表'][0], 行ID='P9000001', **{'汇率(本币/美元)': '0'}),
               dict(tables['价格主表'][1], 行ID='P9000002', **{'汇率(本币/美元)': ''})]
        pack = self.build(**{'价格主表': tables['价格主表'] + bad})
        self.assertEqual((pack['meta']['factRows'], sorted(pack['meta']['badFxRows'])), (27, ['P9000001', 'P9000002']))
        self.assertNotIn(9000001, set(decode_facts(pack)['cols']['rid']))
        self.assertEqual(self.build()['meta']['badFxRows'], [])  # 正常数据恒为空列表

    def test_model_name_shared_by_two_industries_resolves_in_own_industry(self):
        """F-40：同一 (品牌, 型号) 出现在两个产业时，不指定产业 = 有歧义（None）；对标行的竞品按主型号的产业解析，
        不再一律落到排序在前的产业。"""
        tables = fixture_tables()
        tree = tables['产品树']
        comp = next(r for r in tree if (r.get('品牌') or '') == 'SAMSUNG' and (r.get('型号') or '') == 'Galaxy S25')
        twin = dict(comp, 产业='平板')
        idx = pack_builder.Index(tree + [twin], tables['价格主表'])
        own_industry = (comp['产业'], comp['品牌'], comp['型号'])
        self.assertIsNone(idx.model_key_by_name(comp['品牌'], comp['型号']))
        self.assertEqual(idx.model_key_by_name(comp['品牌'], comp['型号'], industry=comp['产业']), own_industry)
        self.assertEqual(idx.model_key_by_name(comp['品牌'], comp['型号'], industry='平板')[0], '平板')
        pack = self.build(**{'产品树': tree + [twin]})
        self.assertEqual(pack['meta']['unresolvedBenchmark'], [])
        phone_id = idx.model_ids[own_industry]
        tablet_id = idx.model_ids[('平板', comp['品牌'], comp['型号'])]
        self.assertTrue(phone_id.endswith('-phone') and tablet_id == 'cmp-samsung-galaxy-s25')  # 同名跨产业：手机版带产业后缀
        comp_ids = {b['competitor_sku_id'].split('__')[0] for b in pack['dims']['benchmark']}
        self.assertIn(phone_id, comp_ids)  # 对标行落在主型号所在的产业（手机）
        self.assertNotIn(tablet_id, comp_ids)  # 不再落到排序在前的平板


class XlsxWriteAuditTest(unittest.TestCase):
    def test_control_characters_are_stripped_from_cells(self):
        """F-63：单元格里混进 XML 1.0 不允许的控制字符 → 写出的 xlsx 仍是合法 XML，读回时控制字符已去掉。"""
        data = xlsx_io.write_xlsx(['促销名', '备注'], [{'促销名': '黑五\x00\x01', '备注': 'a\x1fb\x0bc'}])
        cols, rows = xlsx_io.read_xlsx(data)
        self.assertEqual((cols, rows), (['促销名', '备注'], [{'促销名': '黑五', '备注': 'abc'}]))
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            sheet = zf.read('xl/worksheets/sheet1.xml')
        self.assertFalse(any(b in sheet for b in (b'\x00', b'\x01', b'\x1f', b'\x0b')))


if __name__ == '__main__':
    unittest.main()
