# ============================================================
# 单页签 xlsx 读写：纯标准库（zipfile + xml），替代旧的只读解析器（2026-12-01）。
# 写：全部单元格写成文本（inlineStr），Excel 打开不会把 12+512GB、2026-11-25、
#     0012 这类值改格式；首行加粗冻结。
# 读：第一个页签；sharedStrings / inlineStr / 数字（原样转字符串，整数去 .0）/ 布尔。
#     数据行比表头短（Excel 不写尾部空格）按空读。日期序列号（Excel 自动转格式后再保存）
#     按「列名含 日期 / 开始 / 结束」转回 YYYY-MM-DD。
# ============================================================
import io
import re
import zipfile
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


def read_xlsx(data):
    """xlsx 字节 → (columns, rows)。rows = list[dict]，值全字符串。"""
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        try:
            sroot = ET.fromstring(zf.read('xl/sharedStrings.xml'))
            shared = [''.join(t.text or '' for t in si.iter(f'{NS}t')) for si in sroot.findall(f'{NS}si')]
        except KeyError:
            shared = []
        wb = ET.fromstring(zf.read('xl/workbook.xml'))
        first = next(iter(wb.iter(f'{NS}sheet')), None)
        if first is None:
            return [], []
        rid = first.get(f'{NS_R}id')
        target = 'xl/worksheets/sheet1.xml'
        try:
            rels = ET.fromstring(zf.read('xl/_rels/workbook.xml.rels'))
            for rel in rels.iter(f'{NS_PR}Relationship'):
                if rel.get('Id') == rid:
                    t = rel.get('Target') or ''
                    target = t.lstrip('/') if t.startswith('/') else (t if t.startswith('xl/') else 'xl/' + t)
        except KeyError:
            pass
        root = ET.fromstring(zf.read(target))
    grid = []
    for row_el in root.iter(f'{NS}row'):
        cells = {}
        width = 0
        for c in row_el.findall(f'{NS}c'):
            i = _col_index(c.get('r'))
            if i is None:
                i = width
            t = c.get('t')
            if t == 'inlineStr':
                el = c.find(f'{NS}is')
                val = ''.join(x.text or '' for x in el.iter(f'{NS}t')) if el is not None else ''
            else:
                v = c.find(f'{NS}v')
                raw = v.text if v is not None and v.text is not None else ''
                if t == 's':
                    try:
                        val = shared[int(raw)]
                    except (ValueError, IndexError):
                        val = ''
                elif t == 'b':
                    val = 'TRUE' if raw not in ('0', '') else 'FALSE'
                elif t in (None, 'n') and raw:
                    val = _num_text(raw)
                else:
                    val = raw
            cells[i] = val
            width = max(width, i + 1)
        grid.append([cells.get(i, '') for i in range(width)])
    if not grid:
        return [], []
    columns = [str(h).strip() for h in grid[0]]
    while columns and not columns[-1]:
        columns.pop()
    date_cols = {i for i, c in enumerate(columns) if DATE_COL_RE.search(c)}
    rows = []
    for line in grid[1:]:
        if not any(str(v).strip() for v in line):
            continue
        row = {}
        for i, col in enumerate(columns):
            if not col:
                continue
            v = line[i] if i < len(line) else ''
            if i in date_cols and re.fullmatch(r'\d{5}(\.0+)?', v or ''):
                v = (date(1899, 12, 30) + timedelta(days=int(float(v)))).isoformat()
            row[col] = v
        rows.append(row)
    return columns, rows


def is_xlsx(data):
    return data[:4] == XLSX_MAGIC
