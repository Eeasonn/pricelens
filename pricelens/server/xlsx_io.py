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
#     上限（审计 F-30）：解压后所有部件 ≤ MAX_UNPACKED_BYTES、数据行 ≤ MAX_ROWS，超过即 XlsxError。
#     坏文件（审计 F-32）：不是 zip / 缺部件 / XML 损坏 / 加密 / 不支持的压缩方式，一律转成 XlsxError
#     （ValueError 的子类，接口层回 400，不再漏成 500）。
# ============================================================
import contextlib
import io
import lzma
import posixpath
import re
import zipfile
import zlib
import xml.etree.ElementTree as ET
from datetime import date, timedelta
from xml.sax.saxutils import escape

NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
NS_R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
NS_PR = '{http://schemas.openxmlformats.org/package/2006/relationships}'
XLSX_MAGIC = b'PK\x03\x04'
DATE_COL_RE = re.compile(r'日期|开始|结束|起始日')
# XML 1.0 不允许的控制字符
_BAD_XML = re.compile('[\x00-\x08\x0b\x0c\x0e-\x1f]')

_ROW = f'{NS}row'
_CELL = f'{NS}c'
_SHEET_DATA = f'{NS}sheetData'
_HYPERLINK = f'{NS}hyperlink'
_SI = f'{NS}si'
_T = f'{NS}t'
_V = f'{NS}v'
_F = f'{NS}f'
_IS = f'{NS}is'
_RELATIONSHIP = f'{NS_PR}Relationship'
# Excel 序列号：5 位整数，可带时间小数位（46321.5 = 那一天的中午）
_DATE_SERIAL_RE = re.compile(r'[0-9]{5}(?:\.[0-9]+)?')
# =HYPERLINK("地址", "显示文字")：只认第一个参数是字符串字面量的写法（"" 是转义的引号）
_HYPERLINK_RE = re.compile(r'^\s*=?\s*HYPERLINK\s*\(\s*"((?:[^"]|"")*)"', re.I)
_CELL_REF_RE = re.compile(r'\$?([A-Za-z]+)\$?([0-9]+)')
# 正常的工作簿不会带这些：DOCTYPE / 实体声明（防实体膨胀），包里也用不着上万个部件
_FORBIDDEN_XML = (b'<!DOCTYPE', b'<!ENTITY')
MAX_ENTRIES = 20_000


class XlsxError(ValueError):
    """不是有效的 / 读不了的 xlsx，或超过导入上限。是 ValueError 的子类：接口层回 400。"""


MAX_UNPACKED_BYTES = 256 * 1024 * 1024   # 解压后所有部件的总大小（请求体上限只挡得住压缩后的大小）
MAX_ROWS = 2_000_000                      # 单个文件的数据行数（csv 导入用同一个上限）


def _too_big_message():
    return f'xlsx 解压后超过 {MAX_UNPACKED_BYTES // (1024 * 1024)} MB，文件太大，无法导入（请拆分后分批导入）'


def row_limit_message():
    """行数超限的提示（xlsx 与 csv 导入共用同一上限、同一句话）。"""
    return f'文件行数超过 {MAX_ROWS:,} 行上限（不含表头），无法导入（请拆分后分批导入）'


class _CappedReader(io.RawIOBase):
    """包内部件的解压流包装：① 按字节计数封顶（zip 中央目录里的声明大小可以造假，真正解出来的字节也要数）；
    ② 部件里出现 DOCTYPE / ENTITY 声明直接拒（正常的工作簿没有这些）。"""

    def __init__(self, fp, limit):
        super().__init__()
        self._fp, self._limit, self.count = fp, limit, 0

    def readable(self):
        return True

    def readinto(self, b):
        room = self._limit - self.count
        if room <= 0:
            if not self._fp.read(1):  # 正好在限额处读完
                return 0
            raise XlsxError(_too_big_message())
        view = memoryview(b)[:room]
        n = self._fp.readinto(view)
        if n:
            self.count += n
            chunk = bytes(view[:n])
            if any(tok in chunk for tok in _FORBIDDEN_XML):
                raise XlsxError('xlsx 内部文件带有不允许的 XML 声明（DOCTYPE / ENTITY），无法导入')
        return n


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
        try:
            self.zf = zipfile.ZipFile(io.BytesIO(data))
            infos = self.zf.infolist()
        except Exception as e:  # 任何打不开的情况对用户都是同一句话
            raise XlsxError('不是有效的 xlsx 文件（打不开这个 zip 包）：请用 Excel / WPS 另存为 .xlsx 后重新上传') from e
        total = 0
        for info in infos:
            if info.flag_bits & 0x1:
                raise XlsxError('xlsx 里有加密的内容，无法读取：请另存为不带密码的文件后重新上传')
            total += info.file_size
        if len(infos) > MAX_ENTRIES:
            raise XlsxError('不是有效的 xlsx 文件（包内部件数量异常）')
        if total > MAX_UNPACKED_BYTES:
            raise XlsxError(_too_big_message())
        self.left = MAX_UNPACKED_BYTES

    @contextlib.contextmanager
    def part(self, name):
        """部件的解压流。部件不存在 → KeyError（调用方决定它是不是必需的）。"""
        info = self.zf.getinfo(name)
        if info.file_size > self.left:
            raise XlsxError(_too_big_message())
        raw = None
        try:
            fp = self.zf.open(info)
            raw = _CappedReader(fp, self.left)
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
            return ET.fromstring(data)
        except ET.ParseError as e:
            raise XlsxError('xlsx 内部文件损坏（XML 解析失败）：请用 Excel / WPS 另存为 .xlsx 后重新上传') from e

    def shared_strings(self):
        """xl/sharedStrings.xml → 字符串列表（流式解析，读完一个丢一个）；没有这个部件 = 空。"""
        try:
            with self.part('xl/sharedStrings.xml') as fp:
                parser = ET.iterparse(fp, events=('start', 'end'))
                out = []
                container = None
                for event, elem in parser:
                    if event == 'start':
                        if container is None:
                            container = elem
                        continue
                    if elem.tag == _SI:
                        out.append(''.join(t.text or '' for t in elem.iter(_T)))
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
        try:
            with self.part(name) as fp:
                parser = ET.iterparse(fp, events=('start', 'end'))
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
                        width = 0
                        for c in elem.findall(_CELL):
                            i = _col_index(c.get('r'))
                            if i is None:
                                i = width
                            cells[i] = _cell_text(c, shared)
                            width = max(width, i + 1)
                            f = c.find(_F)
                            if f is not None:
                                target = _formula_href(f)
                                if target:
                                    formula_hrefs[(last_no, i)] = target
                        grid.append((last_no, [cells.get(i, '') for i in range(width)]))
                        if len(grid) > MAX_ROWS + 1:
                            raise XlsxError(row_limit_message())
                        elem.clear()
                        if container is not None:
                            container.clear()
                    elif elem.tag == _HYPERLINK:
                        target = rels.get((elem.get(f'{NS_R}id') or '').strip())
                        if target:
                            hrefs[elem.get('ref') or ''] = target
        except KeyError:
            raise XlsxError('不是有效的 xlsx 文件（工作簿指向的页签不在包里）：请用 Excel / WPS 另存为 .xlsx 后重新上传')
        except ET.ParseError as e:
            raise XlsxError('xlsx 内部文件损坏（页签 XML 解析失败）：请用 Excel / WPS 另存后重新上传') from e
        out = dict(formula_hrefs)
        for ref, target in hrefs.items():
            # 引用可能是一个区域（C2:D2）：取左上角那一格
            m = _CELL_REF_RE.fullmatch(ref.split(':')[0].split('!')[-1])
            if m:
                col = _col_index(m.group(1))
                if col is not None:
                    out[(int(m.group(2)), col)] = target
        return grid, out


def _formula_href(f):
    """<f> 写的是 HYPERLINK("地址", …) 且第一个参数是字符串字面量 → 地址；引用单元格等别的写法 → None。"""
    m = _HYPERLINK_RE.match((f.text or '').strip())
    return m.group(1).replace('""', '"').strip() if m else None


def _cell_text(c, shared):
    """单元格的值（全字符串）。shared = 共享字符串表。公式只取缓存值，不执行。"""
    t = c.get('t')
    if t == 'inlineStr':
        el = c.find(_IS)
        return ''.join(x.text or '' for x in el.iter(_T)) if el is not None else ''
    v = c.find(_V)
    raw = v.text if v is not None and v.text is not None else ''
    if t == 's':
        try:
            return shared[int(raw)]
        except (ValueError, IndexError):
            return ''
    if t == 'b':
        return 'TRUE' if raw not in ('0', '') else 'FALSE'
    if t in (None, 'n') and raw:
        return _num_text(raw)
    return raw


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


def write_xlsx(columns, rows, sheet_name='Sheet1'):
    """columns: 列名列表；rows: list[dict]。返回 xlsx 字节。"""
    out = []
    out.append('<row r="1">' + ''.join(_cell(f'{col_name(i)}1', c, 1) for i, c in enumerate(columns)) + '</row>')
    for n, row in enumerate(rows, start=2):
        cells = ''.join(_cell(f'{col_name(i)}{n}', row.get(c, '')) for i, c in enumerate(columns) if str(row.get(c, '') or '') != '')
        out.append(f'<row r="{n}">{cells}</row>')
    widths = ''.join(f'<col min="{i + 1}" max="{i + 1}" width="{max(8, min(40, len(str(c)) * 2 + 4))}" customWidth="1"/>'
                     for i, c in enumerate(columns))
    sheet = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
             '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
             '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
             f'<cols>{widths}</cols><sheetData>{"".join(out)}</sheetData></worksheet>')
    safe_name = escape(re.sub(r'[\\/?*\[\]:]', '-', sheet_name)[:31] or 'Sheet1')
    files = {
        '[Content_Types].xml': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                                '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                                '<Default Extension="xml" ContentType="application/xml"/>'
                                '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                                '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
                                '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
                                '</Types>'),
        '_rels/.rels': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
                        '</Relationships>'),
        'xl/workbook.xml': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                            f'<sheets><sheet name="{safe_name}" sheetId="1" r:id="rId1"/></sheets></workbook>'),
        'xl/_rels/workbook.xml.rels': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                                       '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                                       '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
                                       '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
                                       '</Relationships>'),
        'xl/styles.xml': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                          '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                          '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
                          '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
                          '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
                          '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
                          '<cellXfs count="2"><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
                          '<xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs>'
                          '</styleSheet>'),
        'xl/worksheets/sheet1.xml': sheet,
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as zf:
        for name, text in files.items():
            zf.writestr(name, text.encode('utf-8'))
    return buf.getvalue()


def _col_index(ref):
    m = re.match(r'([A-Za-z]+)', ref or '')
    if not m:
        return None
    n = 0
    for ch in m.group(1).upper():
        n = n * 26 + (ord(ch) - 64)
    return n - 1


def _num_text(raw):
    try:
        f = float(raw)
    except ValueError:
        return raw
    if f.is_integer() and abs(f) < 1e15:
        return str(int(f))
    return repr(f) if 'e' in raw.lower() else raw


def read_xlsx_rows(data):
    """xlsx 字节 → (columns, [(line, row)], hrefs)。
    columns = 表头（已 strip，尾部空列已去掉）；line = Excel 里的真实行号（表头 = 1，空行照样占号）；
    row = {列名: 文本}；hrefs = {行号: {列名: 超链接目标}}（F-31）。
    读不了 / 超限 → XlsxError（ValueError 的子类）。"""
    rd = _Reader(data)
    wb = rd.xml('xl/workbook.xml')
    if wb is None:
        raise XlsxError('不是有效的 xlsx 文件（里面没有工作表）：可能是 docx 等文件改了扩展名，'
                        '请用 Excel / WPS 另存为 .xlsx 后重新上传')
    first = next(iter(wb.iter(f'{NS}sheet')), None)
    if first is None:
        return [], [], {}
    rid = first.get(f'{NS_R}id')
    target = 'xl/worksheets/sheet1.xml'
    rels = rd.xml('xl/_rels/workbook.xml.rels')
    if rels is not None:
        for rel in rels.iter(_RELATIONSHIP):
            if rel.get('Id') == rid:
                t = rel.get('Target') or ''
                target = posixpath.normpath(t.lstrip('/') if t.startswith('/') else (t if t.startswith('xl/') else 'xl/' + t))
    shared = rd.shared_strings()
    grid, href_cells = rd.sheet(target, shared, rd.sheet_rels(target))
    if not grid:
        return [], [], {}
    columns = [str(h).strip() for h in grid[0][1]]
    while columns and not columns[-1]:
        columns.pop()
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
                v = (date(1899, 12, 30) + timedelta(days=int(float(v)))).isoformat()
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
