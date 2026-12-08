// ============================================================
// 最小 OOXML（.xlsx）写出器（2026-12-01，Eason：价格明细要支持直接导出）。
// 纯前端、零新增依赖：用项目已有的 fflate 打 zip。做法沿用原配置导出
// （2026-11-10 的 fflate OOXML 读写器，随旧配置页退役后在此重建为通用工具）。
// - 单元格：字符串 / 数字 / 布尔 / 空；{ v, f: 'pct' | 'num' } = 带格式的数字（百分比 0.0% / 千分位两位小数）。
// - 首行按表头样式（加粗 + 换行）；所有单元格自动换行、垂直居中；首行冻结。
// - sheet 名做了 Excel 限制收敛（≤31 字符、去掉 : \ / ? * [ ]）。
// ============================================================
import { strToU8, zipSync } from 'fflate';

export type XlsxCell = string | number | boolean | null | undefined | { v: number; f: 'pct' | 'num' };
export interface XlsxMerge {
  s: { r: number; c: number };
  e: { r: number; c: number };
}
export interface XlsxSheet {
  name: string;
  rows: XlsxCell[][];
  /** 各列宽（字符数），可省略或只给前几列 */
  widths?: number[];
  /** 表头行数（默认 1）：前 headerRows 行使用表头加粗样式，并冻结前 headerRows 行 */
  headerRows?: number;
  /** 合并单元格区域（0 起行列坐标） */
  merges?: XlsxMerge[];
}

const XML_ESCAPE: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
/** XML 1.0 不允许的字符（2026-12-04 审计）：U+0000–0008、000B、000C、000E–001F、U+FFFE/FFFF 与
 *  孤立的 UTF-16 代理项。导入的促销文案 / 店铺名里若带这类字符（采集导出常见 \u0001、\u0007），
 *  写进 sheet 会让整个文件损坏、Excel 打不开——导出前剔除（制表 / 换行 / 回车是合法的，保留） */
const XML_ILLEGAL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
/** 孤立代理项：合法的代理对（emoji 等增补平面字符）原样保留，只剔除落单的高 / 低代理 */
const XML_LONE_SURROGATES = /([\uD800-\uDBFF][\uDC00-\uDFFF])|[\uD800-\uDBFF]|[\uDC00-\uDFFF]/g;
const escapeXml = (value: string): string =>
  value
    .replace(XML_ILLEGAL_CHARS, '')
    .replace(XML_LONE_SURROGATES, (_m, pair: string | undefined) => pair ?? '')
    .replace(/[&<>"']/g, (char) => XML_ESCAPE[char]);

/** sheet 名收敛到 Excel 允许的范围 */
export function safeSheetName(name: string): string {
  const cleaned = name.replace(/[:\\/?*[\]]/g, ' ').replace(/\s+/g, ' ').trim() || 'Sheet';
  return [...cleaned].slice(0, 31).join('');
}

function columnName(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const remainder = (n - 1) % 26;
    out = String.fromCharCode(65 + remainder) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

// cellXfs 下标：0 文本（换行）/ 1 百分比 0.0% / 2 数字 #,##0.00 / 3 表头（加粗 + 换行）
function cellXml(value: XlsxCell, rowIndex: number, columnIndex: number, headerRows: number): string {
  const ref = `${columnName(columnIndex)}${rowIndex + 1}`;
  const header = rowIndex < headerRows;
  if (value == null || value === '') return header ? `<c r="${ref}" s="3"/>` : '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `<c r="${ref}" s="${header ? 3 : 2}"><v>${value}</v></c>` : '';
  }
  if (typeof value === 'boolean') return `<c r="${ref}" t="b" s="${header ? 3 : 0}"><v>${value ? 1 : 0}</v></c>`;
  if (typeof value === 'object') {
    if (!Number.isFinite(value.v)) return '';
    return `<c r="${ref}" s="${header ? 3 : value.f === 'pct' ? 1 : 2}"><v>${value.v}</v></c>`;
  }
  return `<c r="${ref}" t="inlineStr" s="${header ? 3 : 0}"><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`;
}

function worksheetXml(sheet: XlsxSheet): string {
  const headerRows = Math.max(1, sheet.headerRows ?? 1);
  const rows = sheet.rows
    .map((row, rowIndex) => `<row r="${rowIndex + 1}">${row.map((value, columnIndex) => cellXml(value, rowIndex, columnIndex, headerRows)).join('')}</row>`)
    .join('');
  const cols = sheet.widths?.length
    ? `<cols>${sheet.widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')}</cols>`
    : '';
  const mergesXml = sheet.merges?.length
    ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${columnName(m.s.c)}${m.s.r + 1}:${columnName(m.e.c)}${m.e.r + 1}"/>`).join('')}</mergeCells>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRows}" topLeftCell="A${headerRows + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols}<sheetData>${rows}</sheetData>${mergesXml}</worksheet>`;
}

export function buildXlsx(sheets: XlsxSheet[]): Uint8Array {
  // sheet 名收敛后多个同名时加序号，保证唯一
  const names: string[] = [];
  for (const sheet of sheets) {
    const base = safeSheetName(sheet.name);
    let name = base;
    for (let k = 2; names.includes(name); k++) name = `${base.slice(0, 29)}-${k}`;
    names.push(name);
  }
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${names.map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets></workbook>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${names.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.0%"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(types),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(workbook),
    'xl/_rels/workbook.xml.rels': strToU8(rels),
    'xl/styles.xml': strToU8(styles),
  };
  sheets.forEach((sheet, index) => {
    files[`xl/worksheets/sheet${index + 1}.xml`] = strToU8(worksheetXml(sheet));
  });
  return zipSync(files, { level: 6 });
}

/** 文件名里不允许的字符收敛成「-」 */
export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || '导出';
}

/** 生成并触发浏览器下载 */
export function downloadXlsx(sheets: XlsxSheet[], fileName: string): void {
  const blob = new Blob([buildXlsx(sheets) as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(fileName).endsWith('.xlsx') ? safeFileName(fileName) : `${safeFileName(fileName)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
