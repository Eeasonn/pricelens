// ============================================================
// 最小 OOXML（.xlsx）写出器（2026-12-01，Eason：价格明细要支持直接导出）。
// 纯前端、零新增依赖：用项目已有的 fflate 打 zip。做法沿用原配置导出
// （2026-11-10 的 fflate OOXML 读写器，随旧配置页退役后在此重建为通用工具）。
// - 单元格：字符串 / 数字 / 布尔 / 空；{ v, f: 'pct' | 'num' } = 带格式的数字（百分比 0.0% / 千分位两位小数）。
// - 首行按表头样式（加粗 + 换行）；所有单元格自动换行、垂直居中；数据行多于表头行时自动冻结表头。
// - sheet 名做了 Excel 限制收敛（≤31 码点、去掉 : \ / ? * [ ] 与首尾单引号、保留字 History 避让、大小写不敏感去重）。
// - 公式触发前缀（= + - @ \t \r，排除合法有符号数字）自动挂载 quotePrefix="1" 防公式报错与 CSV/XLSX 公式注入。
// ============================================================
import { strToU8, zipSync } from 'fflate';

export interface XlsxCellObject {
  v: string | number;
  f?: 'pct' | 'num';
  /** 外部超链接（仅接受合法 http/https URL；导出时自动生成 OpenXML <hyperlinks> 与 worksheet .rels 关系） */
  l?: string;
}

export type XlsxCell = string | number | boolean | null | undefined | XlsxCellObject;
export interface XlsxMerge {
  s: { r: number; c: number };
  e: { r: number; c: number };
}
export interface XlsxSheet {
  name: string;
  rows: XlsxCell[][];
  /** 各列宽（字符数），可省略或只给前几列 */
  widths?: number[];
  /** 表头行数（默认 1）：前 headerRows 行使用表头加粗样式，并在有数据行时冻结前 headerRows 行 */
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

const sanitizeXmlChars = (value: string): string =>
  value
    .replace(XML_ILLEGAL_CHARS, '')
    .replace(XML_LONE_SURROGATES, (_m, pair: string | undefined) => pair ?? '');

const escapeXml = (value: string): string =>
  sanitizeXmlChars(value).replace(/[&<>"']/g, (char) => XML_ESCAPE[char]);

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;
const SIGNED_NUMBER_RE = /^[+-]?[0-9]+(?:\.[0-9]+)?$/;

/** 判断文本是否会触发 Excel 公式解析（排除纯有符号数字，如 -12.5 / +100） */
export function isFormulaTriggerString(text: string): boolean {
  if (!text || !FORMULA_TRIGGER_RE.test(text)) return false;
  return !SIGNED_NUMBER_RE.test(text);
}

/** sheet 名收敛到 Excel 允许的范围（禁首尾单引号、禁保留字 History、按码点截断 ≤31 字符不拆代理对） */
export function safeSheetName(name: string): string {
  const cleaned = sanitizeXmlChars(String(name ?? ''))
    .replace(/[:\\/?*[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^['\s]+|['\s]+$/g, '');
  const truncated = [...cleaned].slice(0, 31).join('').replace(/^['\s]+|['\s]+$/g, '') || 'Sheet';
  if (/^history$/i.test(truncated)) return 'History_1';
  return truncated;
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

const RFC3986_ILLEGAL_OR_PCT_RE = /%[0-9A-Fa-f]{2}|[{}|^`<> "\\[\]\u0000-\u001F\u007F-\u{10FFFF}]|%/gu;

function encodeRfc3986RefPart(part: string): string {
  return part.replace(RFC3986_ILLEGAL_OR_PCT_RE, (token) => {
    if (token.length === 3 && token[0] === '%' && /^%[0-9A-Fa-f]{2}$/.test(token)) {
      return token;
    }
    if (token === '%') return '%25';
    return encodeURIComponent(token);
  });
}

export function normalizeSafeHttpLink(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = sanitizeXmlChars(raw).trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  try {
    const schemeMatch = /^(https?:\/\/)([^/?#\\]*)([\s\S]*)$/i.exec(trimmed);
    const preNormalized = schemeMatch
      ? `${schemeMatch[1]}${schemeMatch[2]}${schemeMatch[3].replace(/\\/g, '%5C')}`
      : trimmed;
    const parsed = new URL(preNormalized);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!parsed.hostname) return null;
    const auth = parsed.username
      ? `${encodeRfc3986RefPart(parsed.username)}${parsed.password ? `:${encodeRfc3986RefPart(parsed.password)}` : ''}@`
      : '';
    const originPart = `${parsed.protocol}//${auth}${parsed.host}`;
    const pathPart = encodeRfc3986RefPart(parsed.pathname);
    const searchPart = parsed.search ? `?${encodeRfc3986RefPart(parsed.search.slice(1))}` : '';
    const hashPart = parsed.hash ? `#${encodeRfc3986RefPart(parsed.hash.slice(1))}` : '';
    return `${originPart}${pathPart}${searchPart}${hashPart}`;
  } catch {
    return null;
  }
}

interface SheetHyperlink {
  ref: string;
  target: string;
}

// cellXfs 下标：
// 0 文本（换行）/ 1 百分比 0.0% / 2 整数 #,##0 / 3 表头（加粗 + 换行）
// 4 文本（换行 + quotePrefix 防公式）/ 5 表头（加粗 + 换行 + quotePrefix 防公式）
// 6 链接文本（蓝字下划线 + 换行）/ 7 链接文本（蓝字下划线 + 换行 + quotePrefix 防公式）
// 8 小数 #,##0.00##（保留美分与 4 位汇率精度，不截断不四舍五入为整数）
const numStyleIdxOf = (n: number): number => (Number.isInteger(n) ? 2 : 8);

function cellXml(
  value: XlsxCell,
  rowIndex: number,
  columnIndex: number,
  headerRows: number,
  hyperlinks: SheetHyperlink[],
): string {
  const ref = `${columnName(columnIndex)}${rowIndex + 1}`;
  const header = rowIndex < headerRows;
  if (value == null || value === '') return header ? `<c r="${ref}" s="3"/>` : '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `<c r="${ref}" s="${header ? 3 : numStyleIdxOf(value)}"><v>${value}</v></c>` : '';
  }
  if (typeof value === 'boolean') return `<c r="${ref}" t="b" s="${header ? 3 : 0}"><v>${value ? 1 : 0}</v></c>`;
  if (typeof value === 'object') {
    const link = normalizeSafeHttpLink(value.l);
    if (typeof value.v === 'number') {
      if (!Number.isFinite(value.v)) return '';
      if (link) hyperlinks.push({ ref, target: link });
      return `<c r="${ref}" s="${header ? 3 : value.f === 'pct' ? 1 : numStyleIdxOf(value.v)}"><v>${value.v}</v></c>`;
    }
    const cleanObjText = sanitizeXmlChars(String(value.v ?? ''));
    if (!cleanObjText) return header ? `<c r="${ref}" s="3"/>` : '';
    if (link) hyperlinks.push({ ref, target: link });
    const needsObjQuote = isFormulaTriggerString(cleanObjText);
    const objStyleIdx =
      link && !header
        ? (needsObjQuote ? 7 : 6)
        : needsObjQuote
          ? (header ? 5 : 4)
          : (header ? 3 : 0);
    const escapedObj = cleanObjText.replace(/[&<>"']/g, (char) => XML_ESCAPE[char]);
    return `<c r="${ref}" t="inlineStr" s="${objStyleIdx}"><is><t xml:space="preserve">${escapedObj}</t></is></c>`;
  }
  const cleanText = sanitizeXmlChars(String(value));
  const needsQuote = isFormulaTriggerString(cleanText);
  const styleIdx = needsQuote ? (header ? 5 : 4) : (header ? 3 : 0);
  const escaped = cleanText.replace(/[&<>"']/g, (char) => XML_ESCAPE[char]);
  return `<c r="${ref}" t="inlineStr" s="${styleIdx}"><is><t xml:space="preserve">${escaped}</t></is></c>`;
}

function worksheetXml(sheet: XlsxSheet): { xml: string; relsXml: string | null } {
  const headerRows = Math.max(0, Math.trunc(sheet.headerRows ?? 1));
  const hyperlinks: SheetHyperlink[] = [];
  const rows = sheet.rows
    .map(
      (row, rowIndex) =>
        `<row r="${rowIndex + 1}">${row.map((value, columnIndex) => cellXml(value, rowIndex, columnIndex, headerRows, hyperlinks)).join('')}</row>`,
    )
    .join('');
  const colEntries = (sheet.widths ?? [])
    .map((width, index) =>
      Number.isFinite(width) && width > 0
        ? `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`
        : '',
    )
    .filter(Boolean);
  const cols = colEntries.length ? `<cols>${colEntries.join('')}</cols>` : '';
  const validMerges = (sheet.merges ?? [])
    .filter(
      (m) =>
        m != null
        && m.s != null
        && m.e != null
        && Number.isFinite(m.s.r)
        && Number.isFinite(m.s.c)
        && Number.isFinite(m.e.r)
        && Number.isFinite(m.e.c),
    )
    .map((m) => ({
      sr: Math.floor(m.s.r),
      sc: Math.floor(m.s.c),
      er: Math.floor(m.e.r),
      ec: Math.floor(m.e.c),
    }))
    .filter((m) => m.sr >= 0 && m.sc >= 0 && m.er >= m.sr && m.ec >= m.sc);
  const mergesXml = validMerges.length
    ? `<mergeCells count="${validMerges.length}">${validMerges.map((m) => `<mergeCell ref="${columnName(m.sc)}${m.sr + 1}:${columnName(m.ec)}${m.er + 1}"/>`).join('')}</mergeCells>`
    : '';
  const hyperlinksXml = hyperlinks.length
    ? `<hyperlinks>${hyperlinks.map((h, i) => `<hyperlink ref="${h.ref}" r:id="rId${i + 1}"/>`).join('')}</hyperlinks>`
    : '';
  const sheetViewXml = sheet.rows.length > headerRows && headerRows > 0
    ? `<sheetView workbookViewId="0"><pane ySplit="${headerRows}" topLeftCell="A${headerRows + 1}" activePane="bottomLeft" state="frozen"/></sheetView>`
    : `<sheetView workbookViewId="0"/>`;
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews>${sheetViewXml}</sheetViews>${cols}<sheetData>${rows}</sheetData>${mergesXml}${hyperlinksXml}</worksheet>`;
  const relsXml = hyperlinks.length
    ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${hyperlinks
        .map(
          (h, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(h.target)}" TargetMode="External"/>`,
        )
        .join('')}</Relationships>`
    : null;
  return { xml, relsXml };
}

export function buildXlsx(sheets: XlsxSheet[]): Uint8Array {
  const effectiveSheets: XlsxSheet[] = sheets.length > 0 ? sheets : [{ name: 'Sheet1', rows: [] }];
  // sheet 名收敛后多个同名（大小写不敏感）时加序号，按码点截断保证 ≤31 字符且不拆代理对
  const names: string[] = [];
  const usedLower = new Set<string>();
  for (const sheet of effectiveSheets) {
    const base = safeSheetName(sheet.name);
    const baseCodePoints = [...base];
    let name = base;
    for (let k = 2; usedLower.has(name.toLowerCase()); k += 1) {
      const suffix = `-${k}`;
      const maxPrefixLen = Math.max(1, 31 - suffix.length);
      const prefix = baseCodePoints.slice(0, maxPrefixLen).join('').replace(/^['\s]+|['\s]+$/g, '') || 'S';
      name = `${prefix}${suffix}`;
    }
    names.push(name);
    usedLower.add(name.toLowerCase());
  }
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${names.map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets></workbook>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${names.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="0.0%"/><numFmt numFmtId="165" formatCode="#,##0.00##"/></numFmts><fonts count="3"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font><font><u/><sz val="11"/><color rgb="FF0070F3"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="9"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="3" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" applyFont="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" quotePrefix="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="0" quotePrefix="1" applyFont="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="0" borderId="0" applyFont="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="0" borderId="0" quotePrefix="1" applyFont="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="165" fontId="0" fillId="0" borderId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(types),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(workbook),
    'xl/_rels/workbook.xml.rels': strToU8(rels),
    'xl/styles.xml': strToU8(styles),
  };
  effectiveSheets.forEach((sheet, index) => {
    const built = worksheetXml(sheet);
    files[`xl/worksheets/sheet${index + 1}.xml`] = strToU8(built.xml);
    if (built.relsXml) {
      files[`xl/worksheets/_rels/sheet${index + 1}.xml.rels`] = strToU8(built.relsXml);
    }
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
  try {
    const safe = safeFileName(fileName);
    a.href = url;
    a.download = safe.endsWith('.xlsx') ? safe : `${safe}.xlsx`;
    document.body.appendChild(a);
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
