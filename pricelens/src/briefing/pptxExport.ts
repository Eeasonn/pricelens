// ============================================================
// W49 同款原生 OpenXML .pptx 导出引擎（零新增依赖，复用已装 fflate.zipSync）：
// · 严格对齐 Eason 参考模板《各国家产业价格监测_W49（马来西亚_沙特_墨西哥）.pptx》：
//   - 16:9 宽屏纯白画布（12192000 × 6858000 EMU = 13.333" × 7.5"）；
//   - 国家章节封面页：32pt 粗体「{国家}各产业价格监测」+ 24pt「——数据来自于 {电渠} 电渠 {周次} 数据」
//     + 右下角 12pt「价格数据（USD/本币）」；
//   - 内容图表页：左上 24pt 粗体标题 + 居中保纵横比 2× 高清去控件图表 PNG + 右下角 12pt 数据来源注记；
//   - 价格明细表页：左上 24pt 粗体标题 + 原生可编辑 PowerPoint 表格（<a:tbl>）+ 右下角 12pt 数据来源注记。
// · 纯浏览器端生成，离线 Windows 单机包 / 8322 服务 / 静态 GitHub Pages 均可零依赖秒出。
// ============================================================
import { strToU8, zipSync, type Zippable } from 'fflate';
import { buildDeckOutline, slideHasRenderableContent } from './store';
import type { BriefingSlide, DeckRenderSlide } from './types';

export const SLIDE_W_EMU = 12192000;
export const SLIDE_H_EMU = 6858000;

const XML_ILLEGAL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const XML_LONE_SURROGATES = /([\uD800-\uDBFF][\uDC00-\uDFFF])|[\uD800-\uDBFF]|[\uDC00-\uDFFF]/g;

/** XML 文本安全转义（剔除 XML 1.0 非法控制字符、U+FFFE/FFFF 与孤立 UTF-16 代理项，防 PowerPoint 修复提示） */
export function escXml(s: string): string {
  return String(s ?? '')
    .replace(XML_ILLEGAL_CHARS, '')
    .replace(XML_LONE_SURROGATES, (_m, pair: string | undefined) => pair ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** 校验 PNG 8 字节魔数与 IHDR 块，并按大端 uint32 读取真实像素宽高 [16..19] / [20..23] */
export function readPngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 24) return null;
  for (let i = 0; i < PNG_MAGIC.length; i += 1) {
    if (bytes[i] !== PNG_MAGIC[i]) return null;
  }
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

/** 解析 data:image/png;base64,... 为原始 Uint8Array 字节流（强制校验 PNG 魔数与 IHDR，防损坏图像引发 PowerPoint 修复弹窗） */
function decodePngDataUrl(dataUrl: string | undefined): Uint8Array | null {
  if (!dataUrl) return null;
  const idx = dataUrl.indexOf(',');
  if (idx < 0) return null;
  const b64 = dataUrl.slice(idx + 1).trim();
  if (!b64) return null;
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return readPngDimensions(bytes) ? bytes : null;
  } catch {
    return null;
  }
}

const HEX6_RE = /^[0-9A-Fa-f]{6}$/;

function safeHexColor(hex: string | undefined, fallback = '0D0D12'): string {
  if (!hex) return fallback;
  const cleaned = hex.trim().replace(/^#/, '');
  return HEX6_RE.test(cleaned) ? cleaned.toUpperCase() : fallback;
}

function safeEmuCoord(v: number): number {
  return Number.isFinite(v) ? Math.round(v) : 0;
}

function safeEmuExt(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
}

function safeShapeId(id: number): number {
  return Number.isFinite(id) && id >= 1 ? Math.floor(id) : 2;
}

/** 构造纯文本框形状（Microsoft YaHei 中英文统一字体；支持 normAutofit 自动缩字防长标题压挡图表） */
export function textBoxXml(opts: {
  id: number;
  name: string;
  x: number;
  y: number;
  cx: number;
  cy: number;
  autoFit?: 'shrink' | 'grow' | 'none';
  paragraphs: {
    text: string;
    sizePt: number;
    bold?: boolean;
    colorHex?: string;
    align?: 'l' | 'r' | 'ctr';
    spaceAfterPt?: number;
  }[];
}): string {
  const ps = opts.paragraphs
    .map((p) => {
      const sz = Number.isFinite(p.sizePt) && p.sizePt > 0 ? Math.max(100, Math.round(p.sizePt * 100)) : 1200;
      const bAttr = p.bold ? ' b="1"' : '';
      const algn = p.align ?? 'l';
      const clr = safeHexColor(p.colorHex, '0D0D12');
      const spcAft =
        p.spaceAfterPt && Number.isFinite(p.spaceAfterPt) && p.spaceAfterPt > 0
          ? `<a:spcAft><a:spcPts val="${Math.round(p.spaceAfterPt * 100)}"/></a:spcAft>`
          : '';
      return `<a:p><a:pPr algn="${algn}">${spcAft}</a:pPr><a:r><a:rPr lang="zh-CN" altLang="en-US" sz="${sz}"${bAttr} dirty="0"><a:solidFill><a:srgbClr val="${clr}"/></a:solidFill><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>${escXml(p.text)}</a:t></a:r><a:endParaRPr lang="zh-CN" sz="${sz}"/></a:p>`;
    })
    .join('');

  const fitMode = opts.autoFit ?? 'grow';
  const fitXml =
    fitMode === 'shrink'
      ? '<a:normAutofit fontScale="75000" lnSpcReduction="10000"/>'
      : fitMode === 'none'
        ? '<a:noAutofit/>'
        : '<a:spAutoFit/>';

  return `<p:sp><p:nvSpPr><p:cNvPr id="${safeShapeId(opts.id)}" name="${escXml(opts.name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${safeEmuCoord(opts.x)}" y="${safeEmuCoord(opts.y)}"/><a:ext cx="${safeEmuExt(opts.cx)}" cy="${safeEmuExt(opts.cy)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="45720" tIns="22860" rIns="45720" bIns="22860">${fitXml}</a:bodyPr><a:lstStyle/>${ps}</p:txBody></p:sp>`;
}

/** 构造保纵横比居中的图片形状（<p:pic>） */
export function pictureXml(opts: {
  id: number;
  name: string;
  rId: string;
  x: number;
  y: number;
  cx: number;
  cy: number;
}): string {
  return `<p:pic><p:nvPicPr><p:cNvPr id="${safeShapeId(opts.id)}" name="${escXml(opts.name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${escXml(opts.rId)}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${safeEmuCoord(opts.x)}" y="${safeEmuCoord(opts.y)}"/><a:ext cx="${safeEmuExt(opts.cx)}" cy="${safeEmuExt(opts.cy)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

const WEEK_HEADER_SPLIT_RE = /^(W\d{1,2}|\d{4}W\d{1,2})\s+(\([^)]+\)|（[^）]+）)$/i;

/** 构造原生可编辑 PowerPoint 表格（<p:graphicFrame><a:tbl>） */
function tableFrameXml(opts: {
  id: number;
  name: string;
  x: number;
  y: number;
  cx: number;
  cy: number;
  headers: string[];
  rows: string[][];
}): string {
  const safeCx = safeEmuExt(opts.cx);
  const safeCy = safeEmuExt(opts.cy);
  const colCount = Math.max(1, opts.headers.length);
  const dataCols = Math.max(0, colCount - 3);
  const wProd = colCount >= 3 ? Math.round(safeCx * 0.24) : Math.round(safeCx / colCount);
  const wSpec = colCount >= 3 ? Math.round(safeCx * 0.12) : 0;
  const wMetric = colCount >= 3 ? Math.round(safeCx * 0.09) : 0;
  const remain = Math.max(0, safeCx - wProd - wSpec - wMetric);
  const wTime = dataCols > 0 ? Math.floor(remain / dataCols) : 0;

  const colWidths: number[] = opts.headers.map((_, idx) => {
    if (colCount < 3) return Math.floor(safeCx / colCount);
    if (idx === 0) return wProd;
    if (idx === 1) return wSpec;
    if (idx === 2) return wMetric;
    return wTime;
  });

  const gridXml = colWidths.map((w) => `<a:gridCol w="${w}"/>`).join('');
  const headH = 440000;
  const bodyAvailCy = Math.max(250000, safeCy - headH);
  const rowH = Math.min(390000, Math.max(250000, Math.floor(bodyAvailCy / Math.max(4, opts.rows.length))));

  const makeCell = (text: string, isHeader: boolean, isAlt: boolean, align: 'l' | 'r' | 'ctr'): string => {
    const fillHex = isHeader ? 'F4F4F5' : isAlt ? 'FAFAFB' : 'FFFFFF';
    const textHex = isHeader ? '0D0D12' : '27272A';
    const borderHex = isHeader ? 'D4D4D8' : 'E4E4E7';
    const sz = isHeader ? 950 : 900;
    const boldAttr = isHeader ? ' b="1"' : '';
    const rPr = `<a:rPr lang="zh-CN" altLang="en-US" sz="${sz}"${boldAttr} dirty="0"><a:solidFill><a:srgbClr val="${textHex}"/></a:solidFill><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:rPr>`;
    const weekSplit = isHeader ? WEEK_HEADER_SPLIT_RE.exec(text.trim()) : null;
    const runsXml = weekSplit
      ? `<a:r>${rPr}<a:t>${escXml(weekSplit[1])}</a:t></a:r><a:br/><a:r>${rPr}<a:t>${escXml(weekSplit[2])}</a:t></a:r>`
      : `<a:r>${rPr}<a:t>${escXml(text)}</a:t></a:r>`;
    return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="${align}"/>${runsXml}<a:endParaRPr lang="zh-CN" sz="${sz}"/></a:p></a:txBody><a:tcPr marL="36000" marR="36000" marT="30000" marB="30000" anchor="ctr"><a:lnL w="6350"><a:solidFill><a:srgbClr val="${borderHex}"/></a:solidFill></a:lnL><a:lnR w="6350"><a:solidFill><a:srgbClr val="${borderHex}"/></a:solidFill></a:lnR><a:lnT w="6350"><a:solidFill><a:srgbClr val="${borderHex}"/></a:solidFill></a:lnT><a:lnB w="6350"><a:solidFill><a:srgbClr val="${borderHex}"/></a:solidFill></a:lnB><a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill></a:tcPr></a:tc>`;
  };

  const headCells = opts.headers.map((h, ci) => makeCell(h, true, false, ci >= 3 ? 'r' : 'l')).join('');
  const headRow = `<a:tr h="${headH}">${headCells}</a:tr>`;

  const bodyRows = opts.rows
    .map((r, ri) => {
      const cells = opts.headers.map((_, ci) => makeCell(r[ci] ?? '—', false, ri % 2 === 1, ci >= 3 ? 'r' : 'l')).join('');
      return `<a:tr h="${rowH}">${cells}</a:tr>`;
    })
    .join('');

  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${safeShapeId(opts.id)}" name="${escXml(opts.name)}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${safeEmuCoord(opts.x)}" y="${safeEmuCoord(opts.y)}"/><a:ext cx="${safeCx}" cy="${safeCy}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${gridXml}</a:tblGrid>${headRow}${bodyRows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

function wrapSlideXml(shapesXml: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">`
    + `<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`
    + `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
    + `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`
    + shapesXml
    + `</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

const THEME_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="PriceAgent W49">
  <a:themeElements>
    <a:clrScheme name="PriceAgent">
      <a:dk1><a:srgbClr val="0D0D12"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="27272A"/></a:dk2>
      <a:lt2><a:srgbClr val="F4F4F5"/></a:lt2>
      <a:accent1><a:srgbClr val="0070F3"/></a:accent1>
      <a:accent2><a:srgbClr val="D92626"/></a:accent2>
      <a:accent3><a:srgbClr val="1428A0"/></a:accent3>
      <a:accent4><a:srgbClr val="FF6900"/></a:accent4>
      <a:accent5><a:srgbClr val="059669"/></a:accent5>
      <a:accent6><a:srgbClr val="6366F1"/></a:accent6>
      <a:hlink><a:srgbClr val="0070F3"/></a:hlink>
      <a:folHlink><a:srgbClr val="52525B"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="PriceAgent">
      <a:majorFont>
        <a:latin typeface="Microsoft YaHei"/>
        <a:ea typeface="Microsoft YaHei"/>
        <a:cs typeface="Microsoft YaHei"/>
      </a:majorFont>
      <a:minorFont>
        <a:latin typeface="Microsoft YaHei"/>
        <a:ea typeface="Microsoft YaHei"/>
        <a:cs typeface="Microsoft YaHei"/>
      </a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="PriceAgent">
      <a:fillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:fillStyleLst>
      <a:lnStyleLst>
        <a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
      </a:lnStyleLst>
      <a:effectStyleLst>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
      </a:effectStyleLst>
      <a:bgFillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`;

const SLIDE_MASTER_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
  <p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles>
</p:sldMaster>`;

const SLIDE_LAYOUT_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Blank">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`;

/** 计算 W49 同款文件名：《各国家产业价格监测_W49（马来西亚_沙特_墨西哥）.pptx》（跨周期自动合并为 W49_W50） */
export function buildW49PptxFilename(slides: readonly BriefingSlide[]): string {
  const validSlides = slides.filter(slideHasRenderableContent);
  const pool = validSlides.length > 0 ? validSlides : slides;
  const countries = [...new Set(pool.map((s) => s.countryName).filter(Boolean))];
  const weeks = [
    ...new Set(
      pool
        .map((s) => (s.weekLabel ?? '').replace(/[\\/:*?"<>|\s]+/g, ''))
        .filter(Boolean),
    ),
  ];
  const cleanWeek = weeks.length > 0 ? weeks.join('_') : '最新期';
  const cleanCountries = countries.map((c) => c.replace(/[\\/:*?"<>|\s]+/g, '')).join('_') || '全区域';
  return `各国家产业价格监测_${cleanWeek}（${cleanCountries}）.pptx`;
}

/** 根据已收藏页面生成标准 OpenXML .pptx 二进制字节流（纯函数，可用于单测和浏览器下载） */
export function buildW49PptxBytes(
  slides: readonly BriefingSlide[],
  autoCountryCover: boolean,
): { bytes: Uint8Array; filename: string; outline: DeckRenderSlide[] } {
  const outline = buildDeckOutline(slides, autoCountryCover);
  if (outline.length === 0) {
    throw new Error('EMPTY_DECK');
  }
  const files: Zippable = {};
  const slideOverrides: string[] = [];
  const presRels: string[] = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>`,
  ];
  const sldIdEntries: string[] = [];
  let mediaSeq = 0;

  for (let i = 0; i < outline.length; i += 1) {
    const item = outline[i];
    const slideIdx = i + 1;
    const rels: string[] = [
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`,
    ];

    let shapes = '';
    if (item.kind === 'cover') {
      // W49 国家章节封面页：完全对齐 Slide 1 / 10 / 19 几何与字号，优先展示带日期的完整时间口径
      const coverPeriodText = item.periodLabel || item.weekLabel;
      shapes += textBoxXml({
        id: 2,
        name: 'CoverTitle',
        x: 316185,
        y: 1889146,
        cx: 11200000,
        cy: 1600000,
        paragraphs: [
          { text: `${item.countryName}各产业价格监测`, sizePt: 32, bold: true, colorHex: '0D0D12', spaceAfterPt: 14 },
          { text: `——数据来自于 ${item.channelLabel} 电渠 ${coverPeriodText} 数据`, sizePt: 24, bold: false, colorHex: '27272A' },
        ],
      });
      shapes += textBoxXml({
        id: 3,
        name: 'CoverFootnote',
        x: 7600000,
        y: 5741480,
        cx: 4250000,
        cy: 420000,
        paragraphs: [
          { text: `价格数据（${item.currencyLabel}）`, sizePt: 12, colorHex: '52525B', align: 'r' },
        ],
      });
    } else if (item.kind === 'chart') {
      // W49 内容图表页：左上 24pt 粗体标题 + 右上 12pt 价格时间口径 + 居中图表 + 右下含时间注记
      const periodText = item.slide.periodLabel || item.slide.weekLabel;
      const chartFootnote = periodText && !item.slide.footnote.includes(periodText)
        ? `${item.slide.footnote} · ${periodText}`
        : item.slide.footnote;
      shapes += textBoxXml({
        id: 2,
        name: 'SlideTitle',
        x: 282318,
        y: 200000,
        cx: 8150000,
        cy: 480000,
        autoFit: 'shrink',
        paragraphs: [
          { text: item.slide.title, sizePt: 24, bold: true, colorHex: '0D0D12' },
        ],
      });
      if (periodText) {
        shapes += textBoxXml({
          id: 5,
          name: 'SlidePeriod',
          x: 8480000,
          y: 255000,
          cx: 3429682,
          cy: 340000,
          paragraphs: [
            { text: `价格周期：${periodText}`, sizePt: 12, colorHex: '52525B', align: 'r' },
          ],
        });
      }

      const pngBytes = decodePngDataUrl(item.slide.imageDataUrl);
      if (pngBytes) {
        mediaSeq += 1;
        const mediaName = `image${mediaSeq}.png`;
        files[`ppt/media/${mediaName}`] = [pngBytes, { level: 0 }];
        rels.push(
          `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${mediaName}"/>`,
        );
        // 安全画幅区域：等比居中，不拉伸失真（宽高缺失或 <= 0 时直接读取 PNG IHDR 真实像素比）
        const areaX = 282318;
        const areaY = 760000;
        const areaW = 11627364;
        const areaH = 5520000;
        const ihdr = readPngDimensions(pngBytes);
        const rawW = item.slide.imageWidth;
        const rawH = item.slide.imageHeight;
        const hasValidExplicitDims =
          typeof rawW === 'number' && Number.isFinite(rawW) && rawW > 0
          && typeof rawH === 'number' && Number.isFinite(rawH) && rawH > 0;
        const imgW = hasValidExplicitDims ? rawW : Math.max(1, ihdr?.width ?? 1200);
        const imgH = hasValidExplicitDims ? rawH : Math.max(1, ihdr?.height ?? 620);
        const scale = Math.min(areaW / imgW, areaH / imgH);
        const fitW = Math.round(imgW * scale);
        const fitH = Math.round(imgH * scale);
        const fitX = Math.round(areaX + (areaW - fitW) / 2);
        const fitY = Math.round(areaY + (areaH - fitH) / 2);
        shapes += pictureXml({ id: 3, name: 'ChartCapture', rId: 'rId2', x: fitX, y: fitY, cx: fitW, cy: fitH });
      } else {
        shapes += textBoxXml({
          id: 3,
          name: 'EmptyCaptureNote',
          x: 282318,
          y: 2800000,
          cx: 11627364,
          cy: 600000,
          paragraphs: [{ text: '（该页截图缓存已清理，请在看板中点「调出修改」重新保存刷新）', sizePt: 14, colorHex: '71717A', align: 'ctr' }],
        });
      }

      shapes += textBoxXml({
        id: 4,
        name: 'SlideFootnote',
        x: 5200000,
        y: 6400000,
        cx: 6709682,
        cy: 340000,
        autoFit: 'shrink',
        paragraphs: [
          { text: chartFootnote, sizePt: 12, colorHex: '52525B', align: 'r' },
        ],
      });
    } else {
      // 原生可编辑明细表页（<a:tbl>）：优先采用表格实际截断后的 slicedBuckets 时间区间
      const periodText = item.slide.table?.periodLabel || item.slide.periodLabel || item.slide.weekLabel;
      const baseFootnote =
        item.slide.periodLabel
        && periodText
        && item.slide.periodLabel !== periodText
        && item.slide.footnote.includes(item.slide.periodLabel)
          ? item.slide.footnote.replace(item.slide.periodLabel, periodText)
          : item.slide.footnote;
      const tableFootnote = periodText && !baseFootnote.includes(periodText)
        ? `${baseFootnote} · ${periodText}`
        : baseFootnote;
      const suffix = item.totalChunks > 1
        ? `（价格明细 ${item.chunkIndex + 1}/${item.totalChunks}）`
        : item.slide.captureKind === 'chart_table'
          ? '（价格明细）'
          : '';
      shapes += textBoxXml({
        id: 2,
        name: 'TableTitle',
        x: 282318,
        y: 200000,
        cx: 8150000,
        cy: 480000,
        autoFit: 'shrink',
        paragraphs: [
          { text: `${item.slide.title}${suffix}`, sizePt: 24, bold: true, colorHex: '0D0D12' },
        ],
      });
      if (periodText) {
        shapes += textBoxXml({
          id: 5,
          name: 'TablePeriod',
          x: 8480000,
          y: 255000,
          cx: 3429682,
          cy: 340000,
          paragraphs: [
            { text: `价格周期：${periodText}`, sizePt: 12, colorHex: '52525B', align: 'r' },
          ],
        });
      }
      shapes += tableFrameXml({
        id: 3,
        name: 'PriceDetailTable',
        x: 282318,
        y: 780000,
        cx: 11627364,
        cy: 5440000,
        headers: item.headers,
        rows: item.rows,
      });
      shapes += textBoxXml({
        id: 4,
        name: 'TableFootnote',
        x: 5200000,
        y: 6400000,
        cx: 6709682,
        cy: 340000,
        autoFit: 'shrink',
        paragraphs: [
          { text: tableFootnote, sizePt: 12, colorHex: '52525B', align: 'r' },
        ],
      });
    }

    files[`ppt/slides/slide${slideIdx}.xml`] = strToU8(wrapSlideXml(shapes));
    files[`ppt/slides/_rels/slide${slideIdx}.xml.rels`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`,
    );
    slideOverrides.push(
      `<Override PartName="/ppt/slides/slide${slideIdx}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    );
    const presSlideRId = `rId${slideIdx + 2}`;
    presRels.push(
      `<Relationship Id="${presSlideRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${slideIdx}.xml"/>`,
    );
    sldIdEntries.push(`<p:sldId id="${256 + i}" r:id="${presSlideRId}"/>`);
  }

  const nowIso = new Date().toISOString();
  files['[Content_Types].xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + `<Default Extension="xml" ContentType="application/xml"/>`
    + `<Default Extension="png" ContentType="image/png"/>`
    + `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`
    + `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>`
    + `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>`
    + `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>`
    + `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>`
    + `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>`
    + slideOverrides.join('')
    + `</Types>`,
  );

  files['_rels/.rels'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>`
    + `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`
    + `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/package/2006/relationships/extended-properties" Target="docProps/app.xml"/>`
    + `</Relationships>`,
  );

  files['docProps/core.xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
    + `<dc:title>各国家产业价格监测</dc:title>`
    + `<dc:creator>PriceAgent</dc:creator>`
    + `<dcterms:created xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:created>`
    + `<dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified>`
    + `</cp:coreProperties>`,
  );

  files['docProps/app.xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">`
    + `<Application>PriceAgent</Application>`
    + `<Slides>${outline.length}</Slides>`
    + `<PresentationFormat>Widescreen</PresentationFormat>`
    + `</Properties>`,
  );

  files['ppt/presentation.xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">`
    + `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>`
    + `<p:sldIdLst>${sldIdEntries.join('')}</p:sldIdLst>`
    + `<p:sldSz cx="${SLIDE_W_EMU}" cy="${SLIDE_H_EMU}" type="screen16x9"/>`
    + `<p:notesSz cx="6858000" cy="9144000"/>`
    + `</p:presentation>`,
  );

  files['ppt/_rels/presentation.xml.rels'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels.join('')}</Relationships>`,
  );

  files['ppt/theme/theme1.xml'] = strToU8(THEME_XML);
  files['ppt/slideMasters/slideMaster1.xml'] = strToU8(SLIDE_MASTER_XML);
  files['ppt/slideMasters/_rels/slideMaster1.xml.rels'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`
    + `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>`
    + `</Relationships>`,
  );
  files['ppt/slideLayouts/slideLayout1.xml'] = strToU8(SLIDE_LAYOUT_XML);
  files['ppt/slideLayouts/_rels/slideLayout1.xml.rels'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>`
    + `</Relationships>`,
  );

  const bytes = zipSync(files, { level: 6 });
  const filename = buildW49PptxFilename(slides);
  return { bytes, filename, outline };
}

/** 触发浏览器直接下载 W49 同款 .pptx 文件 */
export function downloadW49Pptx(
  slides: readonly BriefingSlide[],
  autoCountryCover: boolean,
): { filename: string; pageCount: number } {
  const { bytes, filename, outline } = buildW49PptxBytes(slides, autoCountryCover);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], {
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  try {
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  return { filename, pageCount: outline.length };
}
