# ============================================================
# 单页签 xlsx 读写：纯标准库（zipfile + xml），替代旧的只读解析器（2026-12-01）。
# 写：全部单元格写成文本（inlineStr），Excel 打开不会把 12+512GB、2026-11-25、
#     0012 这类值改格式；首行加粗冻结。
# 读：第一个页签；sharedStrings / inlineStr / 数字（原样转字符串，整数去 .0）/ 布尔 /
#     公式的缓存值（公式不执行）。数据行比表头短（Excel 不写尾部空格）按空读。
#     日期序列号是「约定」而不是自动识别（2026-12-04 审计 F-33）：读取器不读 styles.xml 的单元格格式，
#     只在列名命中 DATE_COL_RE 的列里，把 Excel 序列号（整数，或带时间小数位）按 1899-12-30 起算的天数
#     转回 YYYY-MM-DD；其它列里的 5 位数一律当数字。
#     超链接（审计 F-31）：页签里的 <hyperlinks> + 页签关系部件里的外部目标、=HYPERLINK("地址", …) 公式的
#     第一个参数，都由 read_xlsx_rows 的第三个返回值给出（{行号: {列名: 目标}}）；单元格的值仍是显示文字，
#     用哪一个是调用方的决定（store.parse_upload 只对链接列取目标）。
#     上限（审计 F-30）：解压后所有部件 ≤ MAX_UNPACKED_BYTES、数据行 ≤ MAX_ROWS、单表展开单元格槽位 ≤ MAX_CELL_SLOTS，超过即 XlsxError。
#     坏文件（审计 F-32）：不是 zip / 缺部件 / XML 损坏 / 含 UTF-8/16/32 DOCTYPE·ENTITY 声明 / 加密 / 不支持的压缩方式，一律转成 XlsxError
#     （ValueError 的子类，接口层回 400，不再漏成 500）。
# ============================================================
import contextlib
from decimal import Decimal, InvalidOperation
import io
import lzma
import math
import os
import posixpath
import re
import zipfile
import zlib
import xml.etree.ElementTree as ET
from datetime import date, timedelta
from urllib.parse import quote
from xml.sax.saxutils import escape

NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
NS_R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
NS_PR = '{http://schemas.openxmlformats.org/package/2006/relationships}'
XLSX_MAGIC = b'PK\x03\x04'
OLE2_XLS_MAGIC = b'\xd0\xcf\x11\xe0'
_EXCEL_ERR_TOKENS = frozenset({
    '#N/A', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#NULL!', '#GETTING_DATA', '#SPILL!', '#CALC!',
})
DATE_COL_RE = re.compile(r'日期|采集时间|crawl[_\s]*(?:date|time)|collection[_\s]*time|开始|结束|起始日', re.I)
# XML 1.0 不允许的控制字符
_BAD_XML = re.compile('[\x00-\x08\x0b\x0c\x0e-\x1f]')

_ROW = f'{NS}row'
_CELL = f'{NS}c'
_SHEET_DATA = f'{NS}sheetData'
_HYPERLINK = f'{NS}hyperlink'
_SI = f'{NS}si'
_R = f'{NS}r'
_T = f'{NS}t'
_V = f'{NS}v'
_F = f'{NS}f'
_IS = f'{NS}is'
_WORKBOOK_PR = f'{NS}workbookPr'
_RELATIONSHIP = f'{NS_PR}Relationship'
# Excel 序列号：5 位整数，可带时间小数位（46321.5 = 那一天的中午）
_DATE_SERIAL_RE = re.compile(r'[0-9]{5}(?:\.[0-9]+)?')
# =HYPERLINK("地址", "显示文字")：只认第一个参数是字符串字面量的写法（"" 是转义的引号）
_HYPERLINK_RE = re.compile(r'^\s*=?\s*HYPERLINK\s*\(\s*"((?:[^"]|"")*)"', re.I)
_CELL_REF_RE = re.compile(r'\$?([A-Za-z]+)\$?([0-9]+)')
# 正常的工作簿不会带这些：DOCTYPE / 实体声明（防实体膨胀，含 UTF-16/UTF-32 NUL 交错字节序），包里也用不着上万个部件
_FORBIDDEN_XML = (b'<!DOCTYPE', b'<!ENTITY')
_FORBIDDEN_OVERLAP = max(len(t) for t in _FORBIDDEN_XML) * 4
MAX_ENTRIES = 20_000
MAX_COLS = 16_384                         # Excel 工作表最大列数（XFD）
MAX_CELL_SLOTS = 32_000_000               # 单页签物化单元格槽位总上限（防每行 XFD 稀疏单格放大出 GB 级空串列表）


class XlsxError(ValueError):
    """不是有效的 / 读不了的 xlsx，或超过导入上限。是 ValueError 的子类：接口层回 400。"""


def _env_max_unpacked_bytes():
    raw = (os.environ.get('PRICLENS_MAX_UNPACKED_MB') or '').strip()
    if raw:
        try:
            mb = int(raw)
            if mb >= 16:
                return mb * 1024 * 1024
        except ValueError:
            pass
    return 1024 * 1024 * 1024


MAX_UNPACKED_BYTES = _env_max_unpacked_bytes()  # 流式实际解压读取字节上限（默认 1GB；可设 PRICLENS_MAX_UNPACKED_MB 调整）
MAX_ROWS = 2_000_000                      # 单个文件的数据行数（csv 导入用同一个上限）


def max_unpacked_bytes():
    env_raw = (os.environ.get('PRICLENS_MAX_UNPACKED_MB') or '').strip()
    # 测试对 MAX_UNPACKED_BYTES 做 mock.patch.object 时优先尊重模块级属性；只有未被 patch 且设了环境变量时按环境变量取值
    default_mb = 1024 * 1024 * 1024
    if env_raw and MAX_UNPACKED_BYTES == default_mb:
        return _env_max_unpacked_bytes()
    return MAX_UNPACKED_BYTES


def _too_big_message(limit=None):
    cap = max_unpacked_bytes() if limit is None else limit
    mb = max(1, cap // (1024 * 1024))
    label = f'{mb // 1024} GB（{mb} MB）' if mb >= 1024 and mb % 1024 == 0 else f'{mb} MB'
    return f'xlsx 解压后超过 {label}，文件太大，无法导入（请拆分后分批导入）'


def row_limit_message():
    """行数超限的提示（xlsx 与 csv 导入共用同一上限、同一句话）。"""
    return f'文件行数超过 {MAX_ROWS:,} 行上限（不含表头），无法导入（请拆分后分批导入）'


class _CappedReader(io.RawIOBase):
    """包内部件的解压流包装：① 按字节计数封顶（zip 中央目录里的声明大小可以造假，真正解出来的字节也要数）；
    ② 部件里出现 DOCTYPE / ENTITY 声明直接拒（正常的工作簿没有这些）。"""

    def __init__(self, fp, limit):
        super().__init__()
        self._fp, self._limit, self.count = fp, limit, 0
        self._tail = b''

    def readable(self):
        return True

    def readinto(self, b):
        room = self._limit - self.count
        if room <= 0:
            if not self._fp.read(1):  # 正好在限额处读完
                return 0
            raise XlsxError(_too_big_message(getattr(self, '_limit_total', None)))
        view = memoryview(b)[:room]
        n = self._fp.readinto(view)
        if n:
            self.count += n
            chunk = bytes(view[:n])
            hay = self._tail + chunk
            upper = hay.upper()
            de_nul = upper.replace(b'\x00', b'') if b'\x00' in upper else upper
            if any(tok in upper or tok in de_nul for tok in _FORBIDDEN_XML):
                raise XlsxError('xlsx 内部文件带有不允许的 XML 声明（DOCTYPE / ENTITY），无法导入')
            self._tail = hay[-_FORBIDDEN_OVERLAP:] if _FORBIDDEN_OVERLAP else b''
        return n


def _deny_xml_dtd(*_args):
    raise XlsxError('xlsx 内含危险的 XML 声明（DOCTYPE/ENTITY），已拒绝解析')


def _safe_xml_parser():
    parser = ET.XMLParser()
    expat_parser = getattr(parser, 'parser', None) or getattr(parser, '_parser', None)
    if expat_parser is not None:
        if hasattr(expat_parser, 'EntityDeclHandler'):
            expat_parser.EntityDeclHandler = _deny_xml_dtd
        if hasattr(expat_parser, 'StartDoctypeDeclHandler'):
            expat_parser.StartDoctypeDeclHandler = _deny_xml_dtd
    return parser


# 读取部件时标准库可能抛的异常：CRC 不对 / 截断 / 加密 / 不支持的压缩方式 / 压缩流损坏
_ZIP_READ_ERRORS = (zipfile.BadZipFile, RuntimeError, NotImplementedError, ValueError, OSError, EOFError,
                    lzma.LZMAError, zlib.error)


def _unreadable(cause):
    text = str(cause)
    if 'encrypt' in text.lower():
        return 'xlsx 里有加密的内容，无法读取：请另存为不带密码的文件后重新上传'
    return 'xlsx 内部文件损坏、被截断，或用了不支持的压缩方式，无法读取：请用 Excel / WPS 另存为 .xlsx 后重新上传'


class _Reader:
    """一次读取共用的一份状态：zip 包、剩余的字节预算。"""

    def __init__(self, data):
        if isinstance(data, (bytes, bytearray, memoryview)) and bytes(data[:4]) == OLE2_XLS_MAGIC:
            raise XlsxError('不支持旧版 .xls 二进制格式：请先用 Excel / WPS 另存为 .xlsx 或 .csv 后重新上传')
        self.zf = None
        try:
            self.zf = zipfile.ZipFile(io.BytesIO(data))
            infos = self.zf.infolist()
        except Exception as e:  # 任何打不开的情况对用户都是同一句话
            self.close()
            raise XlsxError('不是有效的 xlsx 文件（打不开这个 zip 包）：请用 Excel / WPS 另存为 .xlsx 后重新上传') from e
        try:
            for info in infos:
                if info.flag_bits & 0x1:
                    raise XlsxError('xlsx 里有加密的内容，无法读取：请另存为不带密码的文件后重新上传')
            if len(infos) > MAX_ENTRIES:
                raise XlsxError('不是有效的 xlsx 文件（包内部件数量异常）')
        except BaseException:
            self.close()
            raise
        self.limit = max_unpacked_bytes()
        self.left = self.limit

    def close(self):
        zf = getattr(self, 'zf', None)
        if zf is not None:
            self.zf = None
            try:
                zf.close()
            except Exception:
                pass

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        self.close()
        return False

    @contextlib.contextmanager
    def part(self, name):
        """部件的解压流。部件不存在 → KeyError（调用方决定它是不是必需的）。"""
        info = self.zf.getinfo(name)
        if info.file_size > self.left:
            raise XlsxError(_too_big_message(self.limit))
        raw = None
        try:
            fp = self.zf.open(info)
            raw = _CappedReader(fp, self.left)
            raw._limit_total = self.limit
            yield io.BufferedReader(raw)
        except XlsxError:
            raise
        except _ZIP_READ_ERRORS as e:
            raise XlsxError(_unreadable(e)) from e
        finally:
            if raw is not None:
                self.left -= raw.count

    def xml(self, name):
        """整个部件读成一个 XML 树（小部件用）；部件不存在 → None。"""
        try:
            with self.part(name) as fp:
                data = fp.read()
        except KeyError:
            return None
        try:
            return ET.fromstring(data, parser=_safe_xml_parser())
        except ET.ParseError as e:
            raise XlsxError('xlsx 内部文件损坏（XML 解析失败）：请用 Excel / WPS 另存为 .xlsx 后重新上传') from e

    def shared_strings(self):
        """xl/sharedStrings.xml → 字符串列表（流式解析，读完一个丢一个）；没有这个部件 = 空。"""
        try:
            with self.part('xl/sharedStrings.xml') as fp:
                parser = ET.iterparse(fp, events=('start', 'end'), parser=_safe_xml_parser())
                out = []
                container = None
                for event, elem in parser:
                    if event == 'start':
                        if container is None:
                            container = elem
                        continue
                    if elem.tag == _SI:
                        out.append(_rich_text(elem))
                        elem.clear()
                        container.clear()
                return out
        except KeyError:
            return []
        except ET.ParseError as e:
            raise XlsxError('xlsx 内部文件损坏（共享字符串 XML 解析失败）：请用 Excel / WPS 另存后重新上传') from e

    def sheet_rels(self, sheet_path):
        """页签的关系部件 → {rId: 外部超链接目标}；没有这个部件 = 空。"""
        rels_path = posixpath.join(posixpath.dirname(sheet_path), '_rels', posixpath.basename(sheet_path) + '.rels')
        root = self.xml(rels_path)
        out = {}
        if root is not None:
            for rel in root.iter(_RELATIONSHIP):
                if rel.get('TargetMode') == 'External' and (rel.get('Type') or '').endswith('/hyperlink') and rel.get('Target'):
                    out[rel.get('Id')] = rel.get('Target').strip()
        return out

    def sheet(self, name, shared, rels):
        """页签 → ([(行号, [单元格文本…])], {(行号, 列下标): 超链接目标})。行号取 <row r="…">，Excel 省掉的空行照样跳号。
        超链接有两个来源：<sheetData> 之后的 <hyperlinks>（目标在页签关系部件里，rels = {rId: 目标}）和
        单元格里的 =HYPERLINK("地址", …) 公式。流式解析：读完一行丢一行的 XML 节点，内存里只留解析结果；
        行数超限立即中止。"""
        grid = []
        hrefs = {}
        formula_hrefs = {}
        total_slots = 0
        try:
            with self.part(name) as fp:
                parser = ET.iterparse(fp, events=('start', 'end'), parser=_safe_xml_parser())
                container = None  # <sheetData> 本身：行是它的直接子节点，清它的子节点列表才不会越积越多
                last_no = 0
                for event, elem in parser:
                    if event == 'start':
                        if container is None and elem.tag == _SHEET_DATA:
                            container = elem
                        continue
                    if elem.tag == _ROW:
                        no = elem.get('r')
                        last_no = int(no) if no and no.isdigit() else last_no + 1
                        cells = {}
                        next_col = 0
                        width = 0
                        for c in elem.findall(_CELL):
                            i = _col_index(c.get('r'))
                            if i is None:
                                i = next_col
                            next_col = i + 1
                            val = _cell_text(c, shared)
                            has_href = False
                            f = c.find(_F)
                            if f is not None:
                                target = _formula_href(f)
                                if target:
                                    formula_hrefs[(last_no, i)] = target
                                    has_href = True
                            if val != '' or has_href:
                                cells[i] = val
                                width = max(width, i + 1)
                        total_slots += width
                        if total_slots > MAX_CELL_SLOTS:
                            raise XlsxError('xlsx 稀疏列展开后单元格总数超出内存安全上限，请删除空白远端格式列后重试')
                        grid.append((last_no, [cells.get(i, '') for i in range(width)]))
                        if len(grid) > MAX_ROWS + 1:
                            raise XlsxError(row_limit_message())
                        elem.clear()
                        if container is not None:
                            container.clear()
                    elif elem.tag == _HYPERLINK:
                        target = rels.get((elem.get(f'{NS_R}id') or '').strip())
                        if target:
                            loc = (elem.get('location') or '').strip()
                            if loc and '#' not in target:
                                target = f'{target}#{loc}'
                            hrefs[elem.get('ref') or ''] = target
        except KeyError:
            raise XlsxError('不是有效的 xlsx 文件（工作簿指向的页签不在包里）：请用 Excel / WPS 另存为 .xlsx 后重新上传')
        except ET.ParseError as e:
            raise XlsxError('xlsx 内部文件损坏（页签 XML 解析失败）：请用 Excel / WPS 另存后重新上传') from e
        out = dict(formula_hrefs)
        for ref, target in hrefs.items():
            # 引用可能是区域：单列纵向区域（如 AE2:AE10）展开每一行；横向/矩形区域（如 C2:D2）取左上角那一格
            clean_ref = ref.split('!')[-1]
            if ':' in clean_ref:
                left, right = clean_ref.split(':', 1)
                ml = _CELL_REF_RE.fullmatch(left)
                mr = _CELL_REF_RE.fullmatch(right)
                if ml and mr and ml.group(1).upper() == mr.group(1).upper():
                    col = _col_index(ml.group(1))
                    r1, r2 = int(ml.group(2)), int(mr.group(2))
                    if col is not None and 0 < r1 <= r2 and (r2 - r1) <= 10_000:
                        for rn in range(r1, r2 + 1):
                            out[(rn, col)] = target
                        continue
            m = _CELL_REF_RE.fullmatch(clean_ref.split(':')[0])
            if m:
                col = _col_index(m.group(1))
                if col is not None:
                    out[(int(m.group(2)), col)] = target
        return grid, out


def _rich_text(el):
    """提取 <si> 或 <is> 里的可见文本：只读直接 <t> 与 <r>/<t>，跳过 <rPh> 注音节点（防日文/中文拼音混入文本）。"""
    parts = []
    for child in el:
        if child.tag == _T:
            parts.append(child.text or '')
        elif child.tag == _R:
            for sub in child:
                if sub.tag == _T:
                    parts.append(sub.text or '')
    return ''.join(parts)


def _formula_href(f):
    """<f> 写的是 HYPERLINK("地址", …) 且第一个参数是字符串字面量 → 地址；引用单元格等别的写法 → None。"""
    m = _HYPERLINK_RE.match((f.text or '').strip())
    return m.group(1).replace('""', '"').strip() if m else None


def _cell_text(c, shared):
    """单元格的值（全字符串）。shared = 共享字符串表。公式只取缓存值，不执行；错误单元格置空。"""
    t = c.get('t')
    if t == 'e':
        return ''
    if t == 'inlineStr':
        el = c.find(_IS)
        txt = _rich_text(el) if el is not None else ''
        return '' if txt.strip().upper() in _EXCEL_ERR_TOKENS else txt
    v = c.find(_V)
    raw = v.text if v is not None and v.text is not None else ''
    if t == 's':
        try:
            idx = int(raw)
            txt = shared[idx] if 0 <= idx < len(shared) else ''
            return '' if txt.strip().upper() in _EXCEL_ERR_TOKENS else txt
        except ValueError:
            return ''
    if t == 'b':
        return 'TRUE' if raw not in ('0', '') else 'FALSE'
    if t in (None, 'n') and raw:
        return _num_text(raw)
    return '' if raw.strip().upper() in _EXCEL_ERR_TOKENS else raw


def col_name(i):
    s = ''
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def _cell(ref, value, style=0):
    text = _BAD_XML.sub('', str(value))
    s = f' s="{style}"' if style else ''
    return f'<c r="{ref}" t="inlineStr"{s}><is><t xml:space="preserve">{escape(text)}</t></is></c>'


def _catalog_formula(ref, code_ref, index, value, style):
    """Only pre-defined local lookups become formulas, never text supplied by an operator."""
    def lookup(col):
        return f"VLOOKUP({code_ref},'公共产品树'!$A:$I,{col},FALSE)"
    cell = lookup(index + 2)
    formula = f'IF({cell}="","",{cell})'
    return f'<c r="{ref}" s="{style}" t="str"><f>{escape(formula)}</f><v>{escape(value)}</v></c>'


def _internal_links(links):
    result = []
    for ref, name in links.items():
        if not re.fullmatch(r'[A-Z]{1,3}[1-9]\d*', ref) or not re.fullmatch(r'[\w .()-]{1,31}', name):
            raise ValueError('目录中的页签或位置无效')
        result.append(f'<hyperlink ref="{ref}" location="\'{name}\'!A1"/>')
    return '<hyperlinks>' + ''.join(result) + '</hyperlinks>' if result else ''


def write_xlsx_sheets(sheets):
    """普通表沿用首行表头。链接维护表可把标题放在前两行，隐藏原值校验列。"""
    if not sheets:
        sheets = [('Sheet1', [], [])]
    overrides = [
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    ]
    wb_sheets = []
    wb_rels = []
    files = {}
    used_names = set()
    for idx, sheet in enumerate(sheets, start=1):
        sheet_name, columns, rows = sheet[:3]
        options = sheet[3] if len(sheet) > 3 and isinstance(sheet[3], dict) else {}
        titles = options.get('titles', ())
        header = 1 + len(titles)
        out = [f'<row r="{n}">{_cell(f"A{n}", title, int(n == 1))}</row>'
               for n, title in enumerate(titles, 1)]
        out.append(f'<row r="{header}">' + ''.join(
            _cell(f'{col_name(i)}{header}', c, 1) for i, c in enumerate(columns)
        ) + '</row>')
        product_col = col_name(columns.index('产品编号')) if options.get('productLookup') else None
        for n, row in enumerate(rows, start=header + 1):
            cells = []
            for i, c in enumerate(columns):
                ref = f'{col_name(i)}{n}'
                value = row.get(c, '')
                style = 2 if c in options.get('wrap', ()) else 0
                if product_col and i < 8:
                    cells.append(_catalog_formula(ref, f'${product_col}{n}', i, value, style))
                elif value is not None and value != '':
                    cells.append(_cell(ref, value, style))
            out.append(f'<row r="{n}">{"".join(cells)}</row>')
        widths = []
        for i, c in enumerate(columns, 1):
            width = options.get('widths', {}).get(c, max(8, min(40, len(str(c)) * 2 + 4)))
            hidden = ' hidden="1"' if c in options.get('hiddenColumns', ()) else ''
            widths.append(f'<col min="{i}" max="{i}" width="{int(width)}" customWidth="1"{hidden}/>')
        filter_xml = ''
        if options.get('filter') and columns and rows:
            filter_xml = f'<autoFilter ref="A{header}:{col_name(len(columns)-1)}{header+len(rows)}"/>'
        sheet_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            f'<sheetViews><sheetView workbookViewId="0"><pane ySplit="{header}" topLeftCell="A{header+1}" '
            'activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
            f'<cols>{"".join(widths)}</cols><sheetData>{"".join(out)}</sheetData>{filter_xml}'
            f'{_internal_links(options.get("internalLinks") or {})}</worksheet>'
        )
        base_name = re.sub(r'[\\/?*\[\]:]', '-', str(sheet_name or f'Sheet{idx}')).strip()[:31] or f'Sheet{idx}'
        cand = base_name
        seq = 2
        while cand.lower() in used_names:
            suffix = f'-{seq}'
            cand = base_name[:31 - len(suffix)] + suffix
            seq += 1
        used_names.add(cand.lower())
        safe_name = escape(cand, {'"': '&quot;'})
        rid = f'rId{idx}'
        overrides.append(
            f'<Override PartName="/xl/worksheets/sheet{idx}.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        )
        state = ' state="veryHidden"' if options.get('veryHidden') else ''
        wb_sheets.append(f'<sheet name="{safe_name}" sheetId="{idx}"{state} r:id="{rid}"/>')
        wb_rels.append(
            f'<Relationship Id="{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
            f'Target="worksheets/sheet{idx}.xml"/>'
        )
        files[f'xl/worksheets/sheet{idx}.xml'] = sheet_xml

    styles_rid = f'rId{len(sheets) + 1}'
    wb_rels.append(
        f'<Relationship Id="{styles_rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    )
    files['[Content_Types].xml'] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        f'{"".join(overrides)}</Types>'
    )
    files['_rels/.rels'] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        '</Relationships>'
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
        f'{"".join(wb_rels)}</Relationships>'
    )
    files['xl/styles.xml'] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        '<cellXfs count="3"><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
        '<xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>'
        '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1">'
        '<alignment wrapText="1" vertical="center"/></xf></cellXfs>'
        '</styleSheet>'
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as zf:
        for name, text in files.items():
            zf.writestr(name, text.encode('utf-8'))
    return buf.getvalue()


def write_xlsx(columns, rows, sheet_name='Sheet1'):
    return write_xlsx_sheets([(sheet_name, columns, rows)])


def _col_index(ref):
    m = re.match(r'([A-Za-z]+)', ref or '')
    if not m:
        return None
    n = 0
    for ch in m.group(1).upper():
        n = n * 26 + (ord(ch) - 64)
        if n > MAX_COLS:
            raise XlsxError(f'xlsx 列索引超出 Excel 上限（最多 {MAX_COLS} 列）')
    return n - 1


def _num_text(raw):
    try:
        f = float(raw)
    except ValueError:
        return raw
    if not math.isfinite(f):
        return ''
    if f == 0.0:
        return '0'
    if f.is_integer() and abs(f) < 1e16:
        return str(int(f))
    try:
        d = Decimal(str(f))
        s = format(d.normalize(), 'f')
        return s.rstrip('0').rstrip('.') if '.' in s else s
    except (InvalidOperation, ValueError):
        return raw


def _resolve_sheet_targets(rd, wb):
    rels = rd.xml('xl/_rels/workbook.xml.rels')
    rid_to_target = {}
    if rels is not None:
        for rel in rels.iter(_RELATIONSHIP):
            rid = rel.get('Id')
            if rid:
                t = rel.get('Target') or ''
                rid_to_target[rid] = posixpath.normpath(
                    t.lstrip('/') if t.startswith('/') else (t if t.startswith('xl/') else 'xl/' + t)
                )
    out = []
    for sh in wb.iter(f'{NS}sheet'):
        name = (sh.get('name') or '').strip()
        rid = sh.get(f'{NS_R}id')
        target = rid_to_target.get(rid, 'xl/worksheets/sheet1.xml')
        out.append((name, target))
    return out


def list_xlsx_sheets(data):
    """xlsx 字节 → [(sheet_name, part_path), ...]。"""
    with _Reader(data) as rd:
        wb = rd.xml('xl/workbook.xml')
        if wb is None:
            raise XlsxError('不是有效的 xlsx 文件（里面没有工作表）：可能是 docx 等文件改了扩展名，'
                            '请用 Excel / WPS 另存为 .xlsx 后重新上传')
        return _resolve_sheet_targets(rd, wb)


def excel_url_key(url):
    """Excel 会把 %7B、%22、非 ASCII 字符等显示为原文。只比较编码，不改写保存值。"""
    # 保留路径大小写及 URL 分隔符。解码 %26、%23、%2F 会混淆不同参数、片段或路径。
    encoded = quote(url, safe=":/?#[]@!$&'()*+,;=%")
    return re.sub(r'%[0-9A-Fa-f]{2}', lambda m: m[0].upper(), encoded)


def same_excel_url(shown, target):
    return shown == target or excel_url_key(shown) == excel_url_key(target)


def read_xlsx_rows(data, sheet_name=None, *, header_line=None):
    """xlsx 字节 → (columns, [(line, row)], hrefs)。
    sheet_name: 默认读取第一个工作表；若指定则优先匹配同名页签（找不到抛 XlsxError）。
    columns = 表头（已 strip，尾部空列已去掉）；line = Excel 里的真实行号（表头 = 1，空行照样占号）；
    row = {列名: 文本}；hrefs = {行号: {列名: 超链接目标}}（F-31）。
    读不了 / 超限 → XlsxError（ValueError 的子类）。"""
    with _Reader(data) as rd:
        wb = rd.xml('xl/workbook.xml')
        if wb is None:
            raise XlsxError('不是有效的 xlsx 文件（里面没有工作表）：可能是 docx 等文件改了扩展名，'
                            '请用 Excel / WPS 另存为 .xlsx 后重新上传')
        sheets = _resolve_sheet_targets(rd, wb)
        if not sheets:
            return [], [], {}
        if sheet_name is not None:
            hit = next((t for nm, t in sheets if nm == sheet_name), None)
            if hit is None:
                raise XlsxError(f'xlsx 里找不到工作表「{sheet_name}」')
            target = hit
        else:
            target = sheets[0][1]
        wb_pr = wb.find(f'.//{_WORKBOOK_PR}')
        use_1904 = wb_pr is not None and (wb_pr.get('date1904') or '').strip().lower() in ('1', 'true')
        serial_epoch = date(1904, 1, 1) if use_1904 else date(1899, 12, 30)
        shared = rd.shared_strings()
        grid, href_cells = rd.sheet(target, shared, rd.sheet_rels(target))
    if not grid:
        return [], [], {}
    if header_line is not None:
        grid = [pair for pair in grid if pair[0] >= header_line]
        if not grid or grid[0][0] != header_line:
            raise XlsxError(f'工作表「{sheet_name}」缺少第 {header_line} 行表头')
    columns = [str(h).strip() for h in grid[0][1]]
    while columns and not columns[-1]:
        columns.pop()
    seen_cols = set()
    dup_cols = []
    for col in columns:
        if col:
            if col in seen_cols and col not in dup_cols:
                dup_cols.append(col)
            seen_cols.add(col)
    if dup_cols:
        raise XlsxError(f'存在重复列名：{"、".join(dup_cols[:10])}（请合并或删除重复列后再导入）')
    date_cols = {i for i, c in enumerate(columns) if DATE_COL_RE.search(c)}
    rows = []
    hrefs = {}
    for line_no, line in grid[1:]:
        if not any(str(v).strip() for v in line):
            continue
        row = {}
        for i, col in enumerate(columns):
            if not col:
                continue
            v = line[i] if i < len(line) else ''
            if i in date_cols and _DATE_SERIAL_RE.fullmatch(v or ''):
                v = (serial_epoch + timedelta(days=int(float(v)))).isoformat()
            row[col] = v
        rows.append((line_no, row))
    for (line_no, col), url in href_cells.items():
        if 0 <= col < len(columns) and columns[col]:
            hrefs.setdefault(line_no, {})[columns[col]] = url
    return columns, rows, hrefs


def read_xlsx(data):
    """xlsx 字节 → (columns, rows)。rows = list[dict]，值全字符串（旧接口；行号与超链接用 read_xlsx_rows）。"""
    columns, numbered, _ = read_xlsx_rows(data)
    return columns, [r for _, r in numbered]


def is_xlsx(data):
    return data[:4] == XLSX_MAGIC
