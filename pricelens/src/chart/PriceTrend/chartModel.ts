// ============================================================
// Chart 纯计算层（第十八轮抽离）：几何 / 标签避让计划 / 端点标记 /
// ECharts option 构建 / DOM 刻度与档位带数据。全部是显式入参 → 显式输出的
// 纯函数（无 hooks、无副作用、同输入同输出），Chart.tsx 只做 useMemo 调用与渲染。
// 抽离为机械搬移：逐行对应原 Chart.tsx 的同名 useMemo，行为不变；
// 金测（chartModel.golden.test.ts）以快照+不变量钉住 17 轮迭代沉淀的边界行为。
// 第一百八十五轮（外部 UX 审计落地）：新增 Y 轴刻度字号共享常量 Y_TICK_FONT
//（8px → 10px 可读性修正），图内时间刻度字号 10px → 11px。
// ============================================================
import type { EChartsOption } from 'echarts';
import type { CurrencyMode, DimPromo, Granularity, Industry, OfferDetail, OfferInfo, OfferKind, Series, SeriesPoint } from '../../dataModel/types';
import { tierBandsOf } from '../../dataModel/aggregate';
import { hasMarketingName, productDisplayName } from '../../dataModel/displayName';
import { productRowBySku } from '../../data';
import { brandLabelOf, modelNameWithoutBrand } from '../../components/BrandMark';
import { color, font, fontSize } from '../../theme/tokens';
import {
  GRID,
  NAME_BAND_MAX_W,
  NAME_BAND_MIN_W,
  NAME_BAND_W,
  NAME_ZONE_W,
  evenAxisTickPlan,
  evenAxisTickStep,
  carriedPriceAt,
  carriedWeekIdxsInWindow,
  collectVisibleValues,
  estGridLeft,
  fmtAxisTick,
  fmtInt,
  fmtSignedPct,
  gapRuns,
  isValueInScale,
  moneyPlain,
  resolveCollisions,
  segTicks,
  weekLabeledIdx,
  xPxOf,
  yNormOf,
  yPxOf,
  type AvoidItem,
  type AvoidResult,
  type Geom,
  type YScale,
  AVOID_GAP,
} from './helpers';

// ---------------- 共享类型与排版常量（Chart 渲染层也用） ----------------

export type PriceTypes = { discounted: boolean; rrp: boolean };
export type SeriesMark = 'S' | 'E' | 'in' | 'out';
export type SeriesNameItem = AvoidResult['names'][number];

export const LABEL_DISTANCE = 4;
export const LABEL_LINE_HEIGHT = 20;
/** 精简标签样式（第一百二十三轮）：无框、只留数字；细白描边让压线处的数字仍可读
 *  （白底方框胶囊退役——评审：数值外侧不要方框） */
export const COMPACT_LABEL_HALO = { textBorderColor: '#fff', textBorderWidth: 3.5 } as const;
/** 端点徽标点的标签距离（第二十轮）：徽标直径 15px（S/E）/13px（‹›）大于普通符号 7px，
 *  canvas 标签需让出徽标半径再留呼吸位，否则标签下缘压进徽标 */
export const endpointLabelDistance = (kind: SeriesMark): number => (kind === 'S' || kind === 'E' ? 12 : 10);
export const NAME_FONT_SIZE = 13;
export const NAME_LINE_HEIGHT = 18;
const NAME_LOGO_W = 12; // 系列名前置品牌色小点（8px）+ 间距 4，避让宽度估算用
export const ZONE_FONT = 12; // 名称预留带内字号（小一号）+ 两行换行
export const ZONE_LINE_H = 15; // 2026-11-19 二次收紧 16→15（11px 字号 15px 行高）——量层开启压缩绘图区后六系列两行药丸仍贴阈值
/** 生命周期第二行占高（第三十二轮）：11px 字号 13px 行高 + 行距 1——
 *  必须计入名称避让盒，否则相邻名称互压 ~14px（用户底线：名称互不遮挡） */
export const LIFECYCLE_ROW_H = 14;
/** 名称带两行药丸的第二行（配置 chip）占高：10px 字号 11px 行高 + 行距 1
 *  （2026-11-19 收紧 16→12：行距 2→1、行高 14→13→11——Eason 真机「量+销毛率」
 *  六系列场景绘图区仅 201px（5 格 × 40.2px），纯数字配置文案 10px 字号在 11px
 *  行高内可读）。同样计入避让盒（计划盒 = 渲染盒纪律同生命周期行） */
export const ZONE_CFG_ROW_H = 12;
/** 名称药丸纵向内边距（2026-11-19 收紧：NAME_PILL_BOX 上下 3px→2px） */
export const ZONE_PILL_PAD_V = 4;
/** 带内相邻药丸堆叠间隙 = 避让器强制的间隙（2026-12-04 审计 A-04：此前判定按 1px、避让器按
 *  4px 各算各的——绘图区 195～209px、六条两行药丸时判定放行、避让器把药丸推到底界后相互叠住。
 *  Eason 2026-11-18 底线「不能出现卡片重叠」优先：这种高度下整带降级单行（21×6 + 4×5 = 154 装得下） */
export const NAME_ZONE_STACK_GAP = AVOID_GAP;
/** 药丸上下描边共 2px：渲染盒含描边，计划盒此前漏算（A-04 同批修正，计划盒 = 渲染盒） */
export const ZONE_PILL_BORDER_V = 2;
/** 名称药丸计划盒高（2026-11-19 与 index.tsx 带宽 memo 共享的唯一算法）。
 *  extraLines = 行1 产品名折行后多出的行数（2026-11-28 全名显示：带宽封顶时折行不截断，
 *  每多一行加一行 ZONE_LINE_H）。单行 21 / 两行 33（含描边 2）。 */
export function nameZonePillH(cfgText: string, lifecycle: boolean, extraLines = 0): number {
  return ZONE_LINE_H * (1 + Math.max(0, extraLines)) + (cfgText ? ZONE_CFG_ROW_H : 0) + ZONE_PILL_PAD_V + ZONE_PILL_BORDER_V + (lifecycle ? LIFECYCLE_ROW_H : 0);
}
/** 名称带「整带降级单行」判定（2026-11-19 同源化，原 buildLabelPlan 内联 +
 *  index memo 带 18px 保守余量的两套口径合并）：Σ盒高 + 间隙 ×(n−1) > 绘图区高 − 4
 *  = 装不下 → 整带降级单行（名称+配置并一行）。两侧必须同一函数——口径漂移会造成
 *  「带宽按单行预留、实际渲染两行」（宽度方向安全但带虚宽）或反向（单行全名被
 *  带宽截断）。cfgTexts 顺序 = 带内候选顺序；lifecycleOf(i) = 第 i 个候选是否带
 *  生命周期行（季粒度），缺省无；extraLinesOf(i) = 第 i 个候选行1 折行多出的行数
 *  （2026-11-28，缺省 0）。 */
export function nameZoneTwoRowDegraded(
  cfgTexts: readonly string[],
  plotHeight: number,
  lifecycleOf?: (i: number) => boolean,
  extraLinesOf?: (i: number) => number,
): boolean {
  if (cfgTexts.length === 0) return false;
  const total = cfgTexts.reduce(
    (acc, cfg, i) => acc + nameZonePillH(cfg, lifecycleOf?.(i) ?? false, extraLinesOf?.(i) ?? 0),
    0,
  ) + NAME_ZONE_STACK_GAP * (cfgTexts.length - 1);
  return total > plotHeight - 4;
}
/** 聚焦模式阈值（第三十二轮）：系列数 > 阈值时图面名称/生命周期行退场，
 *  识别走「悬停折线高亮单系列」+ 钉顶图例卡——0 个常驻名称 = 0 遮挡 */
export const FOCUS_MODE_THRESHOLD = 8;
/** 名称被避让推离锚点超过该像素 → 画细引线连回首点（第三十二轮） */
export const NAME_LEADER_PX = 14;
/** Y 轴刻度标签字号。主图 DOM 刻度与分离面板共享轴列同款取值，避免两处字号漂移。 */
export const Y_TICK_FONT = 12;

// ---------------- 名称预留带（第196轮整改3恢复，zone 模式） ----------------

/** 名称药丸的排版常量——与 Chart.tsx 的 NAME_PILL_BOX / NAME_PILL_TEXT 及
 *  Category1QuickSwitch 触发器逐项对应（计划盒 = 渲染盒纪律：改样式必须同步这里）。 */
/** 行1 产品名字号 */
export const ZONE_NAME_FONT = 11;
/** 行1 内联品牌词字号 */
const ZONE_BRAND_FONT = 11; // C5：品牌显示名与 Chart.tsx ZONE_BRAND_WORD 同字号
/** 行2 配置文案字号（Category1QuickSwitch 的静态文案与多配置触发器都从这里取——
 *  2026-12-04 审计 A-13：触发器曾按 12px 渲染、这里按 10px 量宽，计划盒比渲染盒窄） */
export const ZONE_CFG_FONT = 10;
/** 行2 多配置下拉箭头（7px 图标）与其前间距 3；单配置静态文案没有 */
const ZONE_CFG_ARROW_W = 10;
const ZONE_PILL_PAD_X = 5; // 2026-12-02 第六轮（Eason「药丸位置空间进一步压缩留给图表」）：8→6→5
const ZONE_PILL_BORDER = 1;
const ZONE_PILL_DOT_W = 8;
const ZONE_PILL_GAP = 4;
/** 药丸横向 chrome：左右内边距 + 描边 + 品牌色点 + 色点到文字的 gap，再加
 *  量带归属药丸每侧多出的 1px 内边距（2）——同一条名称带要同时装下两种药丸 */
const ZONE_PILL_CHROME_W = 24; // 2026-12-02 第六轮：内边距 8→5（Chart.NAME_PILL_BOX 同步 5px）
/** canvas 量宽与浏览器排版之间的亚像素余量（每个文字段 1px）：估宽宁可偏宽，不可偏窄 */
const ZONE_TEXT_SAFETY = 1;
/** 带内左右各留 4（buildLabelPlan：盒宽 = 带宽 − 8） */
const ZONE_BAND_PAD = 8;

let pillMeasureCtx: CanvasRenderingContext2D | null | undefined;

/** 无 canvas 环境（node / jsdom）的字符估宽：CJK 全角 1em、其余 0.62em——偏保守
 *  （偏宽），只影响测试里的像素数值 */
function pillTextFallbackW(text: string, px: number): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) > 0x2e7f ? px : px * 0.62;
  return w;
}

/** 名称药丸文字实宽：用药丸的真实字体（tokens.font.family）与真实字号量。
 *  2026-11-28 Eason「名称药丸要显示全名」：此前借 13px 级联量宽再按字号比例折算，
 *  而那套字体栈与药丸字体不同——实测 1084 个产品名里 852 个估窄、最多 5.2px，
 *  药丸被省略号截掉末尾（如「Samsung S26 Ult…」）。 */
export function measurePillText(text: string, px: number): number {
  if (!text) return 0;
  if (typeof document !== 'undefined') {
    if (pillMeasureCtx === undefined) {
      let ctx: CanvasRenderingContext2D | null = null;
      try {
        ctx = document.createElement('canvas').getContext('2d');
      } catch {
        ctx = null;
      }
      pillMeasureCtx = ctx;
    }
    if (pillMeasureCtx) {
      pillMeasureCtx.font = `${px}px ${font.family}`;
      return pillMeasureCtx.measureText(text).width;
    }
  }
  return pillTextFallbackW(text, px);
}

/** 两行药丸各行的内容实宽（不含药丸 chrome）：行1 = 品牌词（含其后 gap）+ 产品名；
 *  行2 = 配置 chip（文案 + 下拉箭头）。 */
export interface NameZonePillRows {
  row1: number;
  row2: number;
}

function nameZonePillRows(spec: NameZonePillSpec): NameZonePillRows {
  const brandW = spec.brandWord ? measurePillText(spec.brandWord, ZONE_BRAND_FONT) + ZONE_TEXT_SAFETY + ZONE_PILL_GAP : 0;
  const row1 = brandW + measurePillText(spec.name, ZONE_NAME_FONT) + ZONE_TEXT_SAFETY;
  const row2 = spec.cfg ? measurePillText(spec.cfg, ZONE_CFG_FONT) + ZONE_TEXT_SAFETY + ZONE_CFG_ARROW_W : 0;
  return { row1, row2 };
}

/** 名称药丸不折行时需要的盒宽 = 较宽一行 + chrome（带宽另加左右各 4，见 nameZoneWidthOf） */
export function nameZonePillW(spec: NameZonePillSpec): number {
  const { row1, row2 } = nameZonePillRows(spec);
  return Math.max(row1, row2) + ZONE_PILL_CHROME_W;
}

const PILL_TOKEN_RE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]|[^\s\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]+|\s+/g;

interface PillToken {
  text: string;
  w: number;
  space: boolean;
}

/** 文本拆成折行 token：CJK 逐字可断，其余按空格分词（空格 token 只在行内起衔接作用） */
function pillTokens(text: string, px: number): PillToken[] {
  return (text.match(PILL_TOKEN_RE) ?? []).map((tok) => ({ text: tok, w: measurePillText(tok, px), space: /^\s+$/.test(tok) }));
}

/** token 序列在 avail 宽内按浏览器规则折成几行（贪心）：空格处优先断行；单个 token 整行都
 *  放不下时任意位置断（CSS overflow-wrap: anywhere）。返回 ≥ 1。 */
function pillWrapLines(tokens: readonly PillToken[], avail: number): number {
  if (avail <= 0) return 1;
  let lines = 1;
  let cur = 0; // 当前行已占宽（不含行尾空格）
  let pendingSpace = 0;
  for (const tok of tokens) {
    if (tok.space) {
      if (cur > 0) pendingSpace = tok.w;
      continue;
    }
    const start = cur > 0 ? cur + pendingSpace : 0;
    pendingSpace = 0;
    if (start + tok.w <= avail) {
      cur = start + tok.w;
      continue;
    }
    if (cur > 0) {
      lines += 1; // 当前行已有内容：换行
      cur = 0;
    }
    if (tok.w > avail) {
      // 单个 token 比整行还宽：任意位置断成 ceil(w / avail) 行
      const n = Math.ceil(tok.w / avail);
      lines += n - 1;
      cur = tok.w - (n - 1) * avail;
    } else {
      cur = tok.w;
    }
  }
  return lines;
}

/** 行1（品牌词 + 产品名）在盒宽 boxW 内折成几行（≥1；= 1 即单行放得下）。
 *  与 ZoneNamePill 的排版同模型：色点独占一段，品牌词是文字流里的第一个 token（其后 4px
 *  间距），名称紧随其后；放不下时在文字流里断行，续行从文字段左缘起算。
 *  可用宽按最坏情况算（不留富余）——只许多算行数、不可少算：少算 = 避让盒高度不足，
 *  相邻名称互压。 */
export function nameZoneNameLines(spec: NameZonePillSpec, boxW: number): number {
  const avail = boxW - (ZONE_PILL_PAD_X * 2 + ZONE_PILL_BORDER * 2 + ZONE_PILL_DOT_W + ZONE_PILL_GAP);
  const tokens: PillToken[] = [];
  if (spec.brandWord) tokens.push({ text: spec.brandWord, w: measurePillText(spec.brandWord, ZONE_BRAND_FONT) + ZONE_PILL_GAP, space: false });
  tokens.push(...pillTokens(spec.name, ZONE_NAME_FONT));
  return pillWrapLines(tokens, avail);
}

/** 名称带两行药丸规格（2026-12-01 C5 统一规则）：行1 = 色点 + 品牌显示名（mute，恒显）+
 *  标准型号名（数据包 model_name）；行2 = 配置 chip（'' = 无配置层级，单行回落）。
 *  字符串入参 = 单行药丸（量价页同源调用不变）。 */
export interface NameZonePillSpec {
  /** 行1 产品名（curveNameOf 全名去配置后缀） */
  name: string;
  /** 行1 品牌显示名（C5：一律显示；null 只出现在查不到产品行的兜底） */
  brandWord?: string | null;
  /** 行2 配置 chip 文案（如「12+256 GB」；空 = 不出 chip） */
  cfg?: string | null;
}

const nameZoneBandW = (need: number): number =>
  Math.min(NAME_BAND_MAX_W, Math.max(NAME_BAND_MIN_W, Math.ceil(need) + ZONE_BAND_PAD));

/** 名称带自适应宽（第196轮整改3）：以「名称完整」为准——取最长药丸实宽（单行不折行），
 *  钳 [NAME_BAND_MIN_W, NAME_BAND_MAX_W]；旧版（987da34^）为固定 188px 基准。
 *  2026-11-28 Eason「显示全名」：按药丸真实字体量宽（见 measurePillText）、上限 320 → 360
 *  （2026-12-02 第六轮起带宽钳 [96, 256]，现行上限以 helpers.NAME_BAND_MAX_W 为准）
 *  （现有 1084 个产品名最长 299px 文字 + chrome 全部单行放得下）；仍超上限的名字由
 *  ZoneNamePill 折行显示、不再省略号截断（行数见 nameZoneNameLines）。
 *  两行药丸取行1 与行2 的较宽者；字符串入参按单行。names 传空 = 回落基准
 *  NAME_BAND_W（带常驻，图例带之外的第二定位语言） */
export function nameZoneWidthOf(names: readonly (string | NameZonePillSpec)[]): number {
  if (names.length === 0) return NAME_BAND_W;
  const need = names.reduce((max, it) => Math.max(max, nameZonePillW(typeof it === 'string' ? { name: it } : it)), 0);
  return nameZoneBandW(need);
}

/** 名称带整体规划（2026-11-28）：带宽、是否整带降级单行、每个药丸行1 的折行数。
 *  页面带宽 memo 与 buildLabelPlan 共用——降级判定要把折行多出的行高算进去，
 *  两边必须同一结论。 */
export interface NameZonePlan {
  /** 带宽（钳 [NAME_BAND_MIN_W, NAME_BAND_MAX_W]） */
  width: number;
  /** 整带降级单行（两行药丸总高装不下绘图区） */
  degraded: boolean;
  /** 每个药丸行1 的折行数（与入参等长；降级后按「名称 + 配置」合并后的单行名计） */
  lines: number[];
}

export function nameZonePlan(
  specs: readonly NameZonePillSpec[],
  plotHeight: number,
  lifecycleOf?: (i: number) => boolean,
  /** 带宽上限（缺省 NAME_BAND_MAX_W）。页面另有收窄时传入（如分列-代际视图封顶 120）；
   *  buildLabelPlan 传页面已定的带宽——折行数永远按实际带宽算。 */
  cap: number = NAME_BAND_MAX_W,
): NameZonePlan {
  const planAt = (list: readonly NameZonePillSpec[], degradedIn: boolean): NameZonePlan => {
    const width = Math.min(cap, list.length === 0 ? NAME_BAND_W : nameZoneBandW(Math.max(...list.map(nameZonePillW))));
    const lines = list.map((spec) => nameZoneNameLines(spec, Math.max(24, width - ZONE_BAND_PAD)));
    const degraded = nameZoneTwoRowDegraded(
      list.map((spec) => spec.cfg || ''),
      plotHeight,
      lifecycleOf,
      (i) => lines[i] - 1,
    );
    return { width, degraded: degraded || degradedIn, lines };
  };
  const twoRow = planAt(specs, false);
  if (!twoRow.degraded) return twoRow;
  // 装不下两行：配置并进名称行（信息不丢、盒高减半），按合并后的单行名重算带宽与折行
  const merged = specs.map((p) => (p.cfg ? { ...p, name: `${p.name} ${p.cfg}`.trim(), cfg: '' } : p));
  return planAt(merged, true);
}

// ---------------- 列顶悬停带（58-A；2026-12-02 第六轮 E4：带高随产品名折行行数变化） ----------------

/** 列顶带内产品行统一字号（E3：带内所有数字 / 文字与产品名同字号 11） */
export const TIP_BAND_FS = 11;
/** 带内排版常量——与 Chart.tsx 列顶带渲染逐项对应（改样式必须同步这里） */
export const TIP_BAND_PAD_X = 10; // 卡片左右内边距
export const TIP_BAND_GAP = 6; // 行内相邻格间距（色点 | 名称 | RRP | 竖线 | 折后价 | 竖线 | 环比 = 6 道）
export const TIP_BAND_DOT_W = 8; // 行首品牌色点
/** 带高行数上限：长名列不把绘图区挤没，超出截行并在卡底提示款数 */
export const TIP_BAND_MAX_ROWS = 8;
/** 产品名折行估算的安全余量（像素）：canvas 量宽与浏览器排版有 1–2px 出入——估可用宽时
 *  先扣掉，宁多算一行（卡底留一行白）也不少算（少算 = 名字被卡片裁掉一行） */
const TIP_BAND_NAME_SAFETY = 6;
/** 列顶带产品名折行行数估算（E4）：量宽用药丸真实字体（measurePillText）；折行模型
 *  与名称带药丸同一套（CJK 逐字可断、其余按空格分词、单 token 超宽任意断）。
 *  availW ≤ 0（布局层未量到列宽）= 按 1 行兜底。行数 ≥ 1。 */
export function tipBandLinesOf(spec: NameZonePillSpec, availW: number): number {
  const text = [spec.name, spec.cfg].filter(Boolean).join(' ');
  if (!text || availW <= 0) return 1;
  return pillWrapLines(pillTokens(text, TIP_BAND_FS), Math.max(24, availW));
}
/** 小卡表头文字估宽（11px：中文全角 ≈11、拉丁 ≈6.5）——列宽取「表头文字」与「数值」较大者 */
export function tipHeaderWOf(label: string): number {
  let w = 0;
  for (const ch of label) w += ch.charCodeAt(0) > 0x2e7f ? 11 : 6.5;
  return Math.ceil(w) + 8;
}
/** 周环比 / 折扣率列宽：表头三个汉字与最长读数取大（读数 ≈6.6px/字符 + 左右余量 14），下限 52 */
export function tipRateColWidth(label: string, maxTextLen: number): number {
  return Math.max(52, label.length * 11 + 6, maxTextLen > 0 ? Math.round(maxTextLen * 6.6) + 14 : 0);
}

/** 列顶带行数精算结果（2026-12-04 Eason「卡片高度要自适应，可以再小一点」）：
 *  此前布局层按「名称列只剩卡宽 − 300」估折行，估窄了 → 四行内容按六行留白；现由图表按
 *  本卡真实宽度算：数值列宽取整个查看窗口里最宽的读数（列宽不随悬停周变），
 *  产品名可用宽 = 卡宽 − 内边距 − 色点 − 数值区，逐个产品量折行行数后求和。 */
export interface TipBandPlan {
  rrpW: number;
  priceW: number;
  rateW: number;
  /** 产品名列可用宽（像素） */
  nameW: number;
  /** 各系列产品名折行行数（与入参 series 同序） */
  lines: number[];
  /** 本列总行数（各系列行数之和，1 ～ TIP_BAND_MAX_ROWS） */
  rows: number;
}
export function tipBandPlanOf(
  series: readonly Series[],
  cardW: number,
  p: { currency: CurrencyMode; tipMode: 'discount' | 'wow'; priceTypes: PriceTypes },
): TipBandPlan {
  // 数值列：窗口内最宽的读数定列宽（悬停换周时列不抖，名称折行也就稳定）
  let priceCh = 1;
  let rrpCh = 2;
  let rateLen = 0;
  for (const s of series) {
    let prev: number | null = null;
    for (const pt of s.points) {
      const v = primaryPriceOf(pt, p.priceTypes);
      if (pt.rrp != null) rrpCh = Math.max(rrpCh, moneyPlain(Math.round(pt.rrp), p.currency).length);
      if (v == null) continue;
      priceCh = Math.max(priceCh, moneyPlain(Math.round(v), p.currency).length);
      if (p.tipMode === 'discount') {
        if (p.priceTypes.discounted && pt.rrp != null && pt.rrp > 0) {
          const pct = Math.round(Math.abs(v / pt.rrp - 1) * 100);
          rateLen = Math.max(rateLen, (pct === 0 ? '0%' : `${v / pt.rrp - 1 < 0 ? '−' : '+'}${pct}%`).length);
        }
      } else if (prev != null && prev > 0) {
        rateLen = Math.max(rateLen, fmtSignedPct(v / prev - 1).length);
      }
      prev = v;
    }
  }
  const rrpW = Math.max(30, Math.round(rrpCh * 7.4) + 8, tipHeaderWOf('RRP'));
  const rateW = tipRateColWidth(p.tipMode === 'discount' ? '折扣率' : '周环比', rateLen);
  // 仅勾 RRP 时不出「折后价」列（2026-12-04 审计 A-01）：它和 RRP 列是同一个数——列宽 0，
  // 少一道竖线与两道间距，名称列相应变宽
  const priceW = p.priceTypes.discounted ? Math.max(Math.round(priceCh * 7.4) + 8, tipHeaderWOf('折后价')) : 0;
  // 卡宽 − 描边 2 − 内边距 − 间距（6 道 / 无折后价列 4 道）− 竖线占位（2 / 1）− 色点 − 数值区（RRP + 折后价 + 环比）
  const nameW = cardW - 2 - TIP_BAND_PAD_X * 2 - TIP_BAND_GAP * (priceW > 0 ? 6 : 4) - (priceW > 0 ? 2 : 1) - TIP_BAND_DOT_W - (rrpW + priceW + rateW);
  const lines = series.map((s) => tipBandLinesOf(seriesPillMetaOf(s), nameW - TIP_BAND_NAME_SAFETY));
  return { rrpW, priceW, rateW, nameW, lines, rows: Math.max(1, Math.min(TIP_BAND_MAX_ROWS, lines.reduce((a, b) => a + b, 0))) };
}

/** 曲线上的系列名（第十轮）：去品牌前缀（品牌由色点/图例卡表达）+ 去容量后缀 GB。
 *  第一百一十五轮：TB 场景保留单位（"16+1 TB" 不缩成 "16+1"，否则容量读歧义）。 */
export function curveNameOf(s: Series): string {
  const bp = `${s.brand} `;
  const noBrand = s.label.startsWith(bp) ? s.label.slice(bp.length) : s.label;
  const base = noBrand.replace(/\s*GB$/i, '').trim();
  return base;
}

/** 名称带两行药丸元信息单一来源（2026-12-01 C5 统一规则；图例条、悬停卡、明细表、选品器同口径）：
 *  行1 = 品牌显示名（brandLabelOf，恒显）+ 标准型号名（数据包 model_name，型号名以品牌开头时
 *  按 nk 去重）；行2 = 配置 chip（romram；'—' = 无配置层级，不出 chip）。产品行按系列首个 SKU 查回。
 *  SKU 查行走 src/data 活索引 productRowBySku（2026-11-19：原模块级 Map 在
 *  applyDataPack 置换 dimProduct 后不刷新——服务器/导入模式换数据后全部查空，
 *  药丸静默退单行、品牌词消失）。配置后缀不匹配时保留全名不出行2（与 BrandLegendStrip
 *  的守卫口径对齐）。 */
export function seriesPillMetaOf(s: Series): NameZonePillSpec {
  const row = s.skuIds.length ? productRowBySku(s.skuIds[0]) : undefined;
  if (!row) return { name: curveNameOf(s), brandWord: null, cfg: '' };
  // 传播名（2026-12-02 Eason）：型号维护了传播名 = 药丸/悬停卡用传播名原文、不再叠品牌词
  //（品牌已在传播名里，任何显示模式都不做去品牌词处理）；没维护维持「去品牌词型号 + 品牌词」
  if (hasMarketingName(row)) {
    const romRaw = (row.romram ?? '').trim();
    return { name: productDisplayName(row), brandWord: null, cfg: romRaw === '—' ? '' : romRaw };
  }
  // C5：型号名一律取数据包 model_name（= 产品树标准名），不再从系列 label 去前缀猜
  const romRaw = (row.romram ?? '').trim();
  return {
    name: modelNameWithoutBrand(row.brand, row.model_name),
    brandWord: brandLabelOf(row.brand),
    cfg: romRaw === '—' ? '' : romRaw,
  };
}

/** 渲染期文案去重（第110轮，评审）：产品标签偶发单位重复（如「16+1 TB TB」）或
 *  整串两半完全重复（如「Mate 70 Mate 70」）→ 收敛为单次。只做保守去重：
 *  ① 相邻重复的 GB/TB 单位（词边界保护，"12+512 GB" 这类正常文案不受影响）；
 *  ② 词数 为偶且两半完全一致时折半。对干净数据是恒等变换。 */
export function dedupeSpecText(text: string): string {
  const t = text.replace(/\b(GB|TB)\s+\1\b/gi, '$1').trim();
  const words = t.split(/\s+/);
  if (words.length >= 2 && words.length % 2 === 0) {
    const h = words.length / 2;
    if (words.slice(0, h).every((w, i) => w === words[h + i])) return words.slice(0, h).join(' ');
  }
  return t;
}

/** 主价线：折后价优先；仅勾 RRP 时 RRP 成为主价线（标签/下钻/跳转跟随） */
export function primaryPriceOf(p: SeriesPoint, priceTypes: PriceTypes): number | null {
  return priceTypes.discounted ? p.price : p.rrp;
}

/** 月/季桶的 P1 候选（第三十二轮）：标签文案（fmtInt 口径）发生变化的首个点。
 *  桶聚合值几乎逐桶微动，旧口径「全部点都试放」在长窗口下制造数值噪声；
 *  与周视图 weekLabeledIdx 同构，只是比较口径 = 显示值而非原始值。 */
export function bucketLabeledIdx(pts: SeriesPoint[], priceTypes: PriceTypes): Set<number> {
  const out = new Set<number>();
  let last: string | null = null;
  pts.forEach((pt, i) => {
    const v = primaryPriceOf(pt, priceTypes);
    if (v == null) return;
    const text = fmtInt(v);
    if (last == null || text !== last) out.add(i);
    last = text;
  });
  return out;
}

// ---------------- 高度过渡帧的显示模型（第十一轮动画的等比缩放） ----------------

/** 动画期间按比例 k 缩放整段纵向几何（段 pTop/pH、断裂条中心、plotHeight）——
 *  yPxOf/yNormOf 只依赖这些字段，canvas 伪值与 DOM 覆盖层天然同源跟随 */
export function scaleToDisplay(scale: YScale, k: number): YScale {
  if (k === 1) return scale;
  return {
    ...scale,
    plotHeight: scale.plotHeight * k,
    segs: scale.segs.map((s) => ({ ...s, pTop: s.pTop * k, pH: s.pH * k })),
    breaks: scale.breaks.map((b) => b * k),
  };
}

// ---------------- 几何（grid 纯公式复现，DOM 与 canvas 同源） ----------------

/** 容器过窄/无数据/放不下左缘布局 → null（图退化为空态，图例卡走回退几何） */
export function buildGeom(p: {
  width: number;
  totalH: number;
  gridTop: number;
  series: Series[];
  scale: YScale;
  currency: CurrencyMode;
  gridLeft?: number;
  /** 右侧留白（第一百一十五轮：量价面板预留销量轴列，缺省 GRID.right） */
  gridRight?: number;
}): Geom | null {
  const n = p.series[0]?.points.length ?? 0;
  if (!p.width || p.width < 160 || n === 0 || p.totalH < 160) return null;
  const gl = p.gridLeft ?? estGridLeft(p.currency);
  const gr = p.gridRight ?? GRID.right;
  if (gl + gr > p.width - 48) return null;
  return {
    gridLeft: gl,
    plotLeft: gl,
    plotTop: p.gridTop,
    plotWidth: p.width - gl - gr,
    plotHeight: p.scale.plotHeight,
    scale: p.scale,
    n,
  };
}

/** 名称带让位的收窄步长 / 最小保留绘图区宽（2026-11-29 审计待核 10） */
export const NAME_ZONE_FIT_STEP = 8;
export const NAME_ZONE_FIT_MIN_PLOT = 96;

/** 带名称带的几何：能放下时与 buildGeom 逐位一致；只在「左缘 + 右缘放不下」这一种失败上
 *  让位——分图 / 分列的带宽取「全部面板最长名」（上限 NAME_BAND_MAX_W）直接当面板左缘，
 *  面板窄时 buildGeom 返回 null、整面板落「绘图区空间不足」空态。此时按步长收窄本面板的
 *  名称带（长名在药丸里折行显示），至少给绘图区留 NAME_ZONE_FIT_MIN_PLOT；名称带不收窄到
 *  NAME_BAND_MIN_W 以下（那是带宽的设计下限，再窄药丸里放不下字）。其余失败（容器过窄 /
 *  无数据 / 高度不足）不是名称带的锅，照旧 null、带宽原样。 */
export function fitNameZoneGeom(
  p: Parameters<typeof buildGeom>[0] & { nameZoneWidth?: number },
): { geom: Geom | null; nameZoneWidth: number | null } {
  const zone = p.nameZoneWidth;
  const geom = buildGeom(p);
  if (zone == null) return { geom, nameZoneWidth: null };
  if (geom != null) return { geom, nameZoneWidth: zone };
  const n = p.series[0]?.points.length ?? 0;
  if (!p.width || p.width < 160 || n === 0 || p.totalH < 160) return { geom: null, nameZoneWidth: zone };
  if (p.gridLeft == null) return { geom: null, nameZoneWidth: zone };
  // 轴列宽 = 左缘 − 名称带（分图共享 Y 轴时左缘就是名称带本身，轴列宽 0）；只收名称带
  const axisLeft = Math.max(0, p.gridLeft - zone);
  const gridRight = p.gridRight ?? GRID.right;
  const feasible = p.width - axisLeft - gridRight - NAME_ZONE_FIT_MIN_PLOT;
  if (feasible < NAME_BAND_MIN_W) return { geom: null, nameZoneWidth: zone };
  const fitted = Math.min(zone, Math.floor(feasible / NAME_ZONE_FIT_STEP) * NAME_ZONE_FIT_STEP);
  const geom2 = buildGeom({ ...p, gridLeft: axisLeft + fitted });
  return geom2 == null ? { geom: null, nameZoneWidth: zone } : { geom: geom2, nameZoneWidth: fitted };
}

// ---------------- 端点标记（第十三轮引入、第十四轮改为 DOM 徽标） ----------------

/** S = 真实开头（该段连续有值区间的首点）；E = 真实截止（其后连续 3 个区间均无值才
 *  确认——数据末端/最新批次一律不标 E）；in/out = 窗口左/右缘的续接点（窗口外
 *  2 周内仍有数据，非真实首尾）。key = `${seriesKey}|${pointIdx}`。
 *  priceTypes（2026-11-16 审视修复）：端点判定要与画出来的主价线同价源——仅勾
 *  RRP 时折线画的是 rrp，此前只读 price，「有价无折」的段首/截止点一个徽标
 *  都不出（与锚 primaryPriceOf 的徽标落点错位）。 */
export function buildEndpointMarks(series: Series[], priceTypes?: PriceTypes): Map<string, SeriesMark> {
  const marks = new Map<string, SeriesMark>();
  const val = priceTypes
    ? (s: Series, i: number): number | null => (s.points[i] ? primaryPriceOf(s.points[i], priceTypes) : null)
    : (s: Series, i: number): number | null => s.points[i]?.price ?? null;
  for (const s of series) {
    const n = s.points.length;
    const isStart = (i: number): boolean => {
      if (val(s, i) == null) return false;
      if (i === 0) return !s.edgeStart;
      if (val(s, i - 1) != null) return false;
      return i === 1 || val(s, i - 2) == null; // 前面连续两周无值才算新开头（1 周断采视为连续）
    };
    const isEnd = (i: number): boolean => {
      if (val(s, i) == null) return false;
      if (i + 1 < n && val(s, i + 1) != null) return false; // 非段尾
      // 其后连续 3 个区间都无值才确认截止；数据末端观察不足 3 个区间，不标 E
      return i + 3 < n && val(s, i + 1) == null && val(s, i + 2) == null && val(s, i + 3) == null;
    };
    for (let i = 0; i < n; i++) {
      if (val(s, i) == null) continue;
      const st = isStart(i);
      const en = isEnd(i);
      if (i === 0 && s.edgeStart) marks.set(`${s.key}|${i}`, 'in');
      else if (st) marks.set(`${s.key}|${i}`, 'S');
      if (i === n - 1 && s.edgeEnd) marks.set(`${s.key}|${i}`, 'out');
      else if (en) marks.set(`${s.key}|${i}`, 'E');
    }
  }
  return marks;
}

// ---------------- 标签避让计划（价格标签 dy + 系列名位置 + 可见集） ----------------
// 自适应规则（长窗口数值防叠）：
// P0 必放 = 每系列首个/末个有值点 + 窗口内最大/最小（形状锚点，冲突时纵向推挤）+ S/E；
//   第三十二轮：系列数超聚焦阈值时最大/最小降为 P1（冲突即隐）——多系列下
//   每系列 4~6 个必放标签会堆出脱离曲线的数值塔；
// P1 候选 = 变价点（周）/ 显示值变化点（月/季，第三十二轮），期望位无冲突才显示；
// 系列名（第十轮）= 右缘锚在起点左侧 8px、随窗口平移连续左移；滑到名称预留带
// 左界即停驻带内（同一文案同一锚点语义，位置连续不跳变），折线永不进入预留带。
// 第三十二轮：季粒度生命周期第二行计入名称避让盒（LIFECYCLE_ROW_H），整个名称块
// 以锚点为中心——渲染层不再自行上移 7px，计划盒 = 渲染盒。

export interface LabelPlan {
  dy: Record<string, Record<number, number>>;
  names: SeriesNameItem[];
  /** 第一百一十四轮（精简标签模式）：seriesKey → pointIdx → 'top' | 'bottom'。
   *  仅 compact 模式填充（最高=点上、最低=点下、最新=按来向避线）；detail 模式
   *  恒 'top'（buildOption 缺省），输出与旧口径逐字节一致 */
  pos?: Record<string, Record<number, 'top' | 'bottom'>>;
}

const EMPTY_LABEL_PLAN: LabelPlan = { dy: {}, names: [] };

export function buildLabelPlan(p: {
  geom: Geom | null;
  series: Series[];
  granularity: Granularity;
  priceTypes: PriceTypes;
  /** 端点标记（第二十轮）：S/E 点即使不是首末/极值（段中截止的 E）也必放数值标签 */
  endpointMarks: Map<string, SeriesMark>;
  /** 该系列是否渲染「生命周期 −X%」第二行（季粒度；第三十二轮起计入名称避让盒） */
  lifecycleRow?: (seriesKey: string) => boolean;
  /** 隐藏系列不生成名称药丸；恢复入口统一在图例 */
  hiddenKeys?: Set<string>;
  /** 第一百一十三轮（评审）：true = 不生成任何名称药丸（量价看板面板头已带产品名，
   *  面板内折线起点旁的药丸撤掉，空间留给绘图区） */
  hideNames?: boolean;
  /** 第一百一十四轮（评审）：'compact' = 精简标签——每系列只标最高/最低/最新三个价，
   *  且位置避开折线（最高=点上、最低=点下、最新=按来向反向）；不进避让推挤
   *  （三标签几何上天然分离，白底胶囊兜底可读）。缺省 'detail' = 全量标签+避让 */
  labelMode?: 'detail' | 'compact';
  /** compact 时是否标最高/最低。缺省标出。量价常驻只留最新价。 */
  markExtremes?: boolean;
  /** 精简标签在 ≥3 款有价产品且存在底部摘要卡时隐藏右缘最新周标签（最新看底卡）；未传时按有价可见系列 ≥3 兜底 */
  hideLatestOnDense?: boolean;
  /** 名称带两行药丸元信息（2026-11-13 Eason 名称带改版）：传入 = zone 项携带
   *  nameText/brandWord/cfgText（行1 = 色点+[品牌词]+产品名、行2 = 配置 chip，
   *  chip 行计入避让盒）；缺省 = 单行药丸（原几何与字段，金测不受影响） */
  pillSpecOf?: (s: Series) => NameZonePillSpec;
  /** 第196轮整改3（zone 模式恢复，蓝本 = 987da34^ buildLabelPlan forceNameZone）；
   *  2026-11-05 复检定版：传入 = 全部名称药丸固定进「Y 轴刻度标签右侧、绘图区
   *  左缘」的名称预留带（width = 带宽，带右缘贴绘图区左缘），药丸期望位 = 该线
   *  首个可见桶的 y（钳在带内），重叠时经 resolveCollisions 最小位移上下避让
   *  （不再等距分布）；名称项带 zone 标记（渲染单行 nowrap）。缺省 = 锚定模式
   *  （起点旁）不变 */
  nameZone?: { width: number };
}): LabelPlan {
  if (!p.geom) return EMPTY_LABEL_PLAN;
  const { geom, series, granularity, priceTypes, endpointMarks } = p;
  const items: AvoidItem[] = [];
  // 第一百一十四轮：精简标签直出表（不进避让推挤；几何天然分离 + 细白描边兜底）
  const compactDy: Record<string, Record<number, number>> = {};
  const compactPos: Record<string, Record<number, 'top' | 'bottom'>> = {};
  const compact = p.labelMode === 'compact';
  const nameW = (t: string): number => NAME_LOGO_W + t.length * (11 * 0.62) + 6;
  const priceW = priceLabelW; // 第一百三十二轮：与 buildOption 右缘钳位同口径（提升为共享）
  // 多系列（超聚焦阈值）：最大/最小从必放降为候选——必放项只保留首/末/S/E
  const demoteExtremes = series.length > FOCUS_MODE_THRESHOLD;
  const pricedSeriesCount = compact
    ? series.reduce((cnt, s) => {
        if (p.hiddenKeys?.has(s.key)) return cnt;
        return cnt + (s.points.some((pt) => primaryPriceOf(pt, priceTypes) != null) ? 1 : 0);
      }, 0)
    : 0;
  for (const s of series) {
    const pts = s.points;
    const valIdx: number[] = [];
    pts.forEach((pt, i) => {
      if (primaryPriceOf(pt, priceTypes) != null) valIdx.push(i);
    });
    if (valIdx.length === 0) continue;
    let maxI = valIdx[0];
    let minI = valIdx[0];
    for (const i of valIdx) {
      if ((primaryPriceOf(pts[i], priceTypes) ?? 0) > (primaryPriceOf(pts[maxI], priceTypes) ?? 0)) maxI = i;
      if ((primaryPriceOf(pts[i], priceTypes) ?? 0) < (primaryPriceOf(pts[minI], priceTypes) ?? 0)) minI = i;
    }
    // ---- 第一百一十四轮：精简标签（评审）——2026-12-11 Eason 拍板按产品数分层 ----
    // 1–2 款保留最高/最低/最新；≥3 款且有底卡时自动改为只标极值（最新周由底卡承载，消除右缘数字叠压）。
    if (compact) {
      const lastI = valIdx[valIdx.length - 1];
      const hideLatestDense =
        p.markExtremes !== false &&
        (p.hideLatestOnDense !== undefined ? p.hideLatestOnDense : pricedSeriesCount >= 3);
      const allowed = new Set<number>(
        p.markExtremes === false
          ? [lastI]
          : hideLatestDense
            ? [maxI, minI]
            : [maxI, minI, lastI],
      );
      const posOf = (i: number): 'top' | 'bottom' => {
        if (i === maxI) return 'top';
        if (i === minI) return 'bottom';
        const prev = primaryPriceOf(pts[valIdx[valIdx.length - 2]], priceTypes);
        const cur = primaryPriceOf(pts[i], priceTypes);
        return prev != null && cur != null && cur < prev ? 'bottom' : 'top';
      };
      const manualClip = Boolean(geom.scale.manualMin || geom.scale.manualMax);
      for (const i of allowed) {
        const v = primaryPriceOf(pts[i], priceTypes);
        if (v == null || (manualClip && !isValueInScale(geom.scale, v))) continue;
        (compactDy[s.key] ??= {})[i] = 0;
        (compactPos[s.key] ??= {})[i] = posOf(i);
      }
      continue;
    }
    const markOf = (i: number): SeriesMark | undefined => endpointMarks.get(`${s.key}|${i}`);
    const manualClip = Boolean(geom.scale.manualMin || geom.scale.manualMax);
    const pushPrice = (i: number, pinned: boolean, dist: number = LABEL_DISTANCE): void => {
      const v = primaryPriceOf(pts[i], priceTypes);
      if (v == null || (manualClip && !isValueInScale(geom.scale, v))) return;
      const text = fmtInt(v);
      // 全点时按实际字宽避让，避免相邻周的空白内边距连锁推高整排价格。
      const full = p.labelMode === 'detail';
      const cx = xPxOf(geom, i) + (full ? flipLabelDxOf({ v, i, geom }) : 0);
      const w = full ? measurePillText(text, fontSize.bodySm) + 1 : priceW(text);
      items.push({
        kind: 'price',
        seriesKey: s.key,
        pointIdx: i,
        pinned,
        left: cx - w / 2,
        right: cx + w / 2,
        top: yPxOf(geom, v) - dist - LABEL_LINE_HEIGHT,
        belowTop: full ? yPxOf(geom, v) + dist : undefined,
        h: LABEL_LINE_HEIGHT,
        text,
        color: color.ink,
      });
    };
    // 全点包括连续同价，不对缺采点造价。沿用端点间距、手动 Y 轴范围和标签避让。
    if (p.labelMode === 'detail') {
      for (const i of valIdx) {
        const mark = markOf(i);
        pushPrice(i, true, mark ? endpointLabelDistance(mark) : LABEL_DISTANCE);
      }
      continue;
    }
    const p0 = new Set<number>([valIdx[0], valIdx[valIdx.length - 1]]);
    if (!demoteExtremes) {
      p0.add(maxI);
      p0.add(minI);
    }
    // 端点标记点（S/E）必放（第二十轮）：E 是"段中真实截止"时未必是首末/极值，
    // 单独并入 P0，保证 S/E 徽标旁恒有数值
    for (const i of valIdx) {
      const mk = markOf(i);
      if (mk === 'S' || mk === 'E') p0.add(i);
    }
    const change = granularity === 'week'
      ? weekLabeledIdx(pts, !priceTypes.discounted)
      : bucketLabeledIdx(pts, priceTypes);
    if (demoteExtremes) {
      change.add(maxI);
      change.add(minI);
    }
    p0.forEach((i) => {
      const mk = markOf(i);
      pushPrice(i, true, mk ? endpointLabelDistance(mk) : LABEL_DISTANCE);
    });
    valIdx.forEach((i) => {
      if (p0.has(i)) return;
      const mk = markOf(i);
      if (change.has(i)) pushPrice(i, false, mk ? endpointLabelDistance(mk) : LABEL_DISTANCE);
    });
  }
  // 多系列时额外检查精简标签盒是否被任意系列折线穿过；若反向位穿越数严格更少则翻转上下位
  if (compact && series.length >= 2) {
    const dist = 6;
    const hitSegBox = (
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      left: number,
      right: number,
      top: number,
      bottom: number,
    ): boolean => {
      if (Math.max(x1, x2) < left || Math.min(x1, x2) > right) return false;
      if (Math.max(y1, y2) < top || Math.min(y1, y2) > bottom) return false;
      let t0 = 0;
      let t1 = 1;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const clip = (p0: number, q0: number): boolean => {
        if (Math.abs(p0) < 1e-9) return q0 >= 0;
        const r = q0 / p0;
        if (p0 < 0) {
          if (r > t1) return false;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return false;
          if (r < t1) t1 = r;
        }
        return true;
      };
      return (
        clip(-dx, x1 - left)
        && clip(dx, right - x1)
        && clip(-dy, y1 - top)
        && clip(dy, bottom - y1)
      );
    };
    const allSegs: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    for (const s of series) {
      let prevIdx = -1;
      let prevV: number | null = null;
      for (let j = 0; j < s.points.length; j++) {
        const v = primaryPriceOf(s.points[j], priceTypes);
        if (v == null) continue;
        if (prevIdx >= 0 && prevV != null) {
          allSegs.push({
            x1: xPxOf(geom, prevIdx),
            y1: yPxOf(geom, prevV),
            x2: xPxOf(geom, j),
            y2: yPxOf(geom, v),
          });
        }
        prevIdx = j;
        prevV = v;
      }
    }
    const countCrossings = (left: number, right: number, top: number): number => {
      const bottom = top + LABEL_LINE_HEIGHT;
      let count = 0;
      for (const seg of allSegs) {
        if (hitSegBox(seg.x1, seg.y1, seg.x2, seg.y2, left, right, top, bottom)) count += 1;
      }
      return count;
    };
    for (const s of series) {
      const posMap = compactPos[s.key];
      if (!posMap) continue;
      for (const [idxStr, pos] of Object.entries(posMap)) {
        const i = Number(idxStr);
        const v = primaryPriceOf(s.points[i], priceTypes);
        if (v == null) continue;
        const cx = xPxOf(geom, i);
        const w = priceW(fmtInt(v));
        const y = yPxOf(geom, v);
        const dx = flipLabelDxOf({ v, i, geom });
        const left = cx - w / 2 + dx;
        const right = cx + w / 2 + dx;
        const curTop = pos === 'bottom' ? y + dist : y - dist - LABEL_LINE_HEIGHT;
        const altPos: 'top' | 'bottom' = pos === 'bottom' ? 'top' : 'bottom';
        const altTop = altPos === 'bottom' ? y + dist : y - dist - LABEL_LINE_HEIGHT;
        if (countCrossings(left, right, altTop) < countCrossings(left, right, curTop)) {
          posMap[i] = altPos;
        }
      }
    }
  }
  // 2026-11-10 审计修（精简标签末端防碰撞）：compact 标签不进避让推挤（三标签几何
  // 天然分离的假设只对单系列成立），相邻系列的终点价相近时右缘标签字面相触（实拍
  // 「1 115」与「1 042」）。轻量防碰：两标签横向重叠且期望位纵向间距 < 一行高时，
  // 上标上移半行、下标下移半行（dy ∓ 半行，ECharts offset 同轴）；无碰撞 dy 恒 0，
  // 常规布局分毫不变。三枚以上连撞时按 y 序逐对让位（确定性序：上标先处理）。
  // 2026-12-04 审计 A-06：让位后的位置回写到盒（此前只累加 dy、盒的 top 不动——三枚同高时
  // A −半行、B +半行、C +半行，B 与 C 位移完全相同仍然相叠）；且「都还没动过」才对半让，
  // 否则后来者整行下移到不与已放置的盒相交
  if (compact) {
    const half = LABEL_LINE_HEIGHT / 2;
    const dist = 6; // 与 buildOption compact 标签 distance 同值
    type CompactBox = { key: string; i: number; left: number; right: number; top: number };
    const boxes: CompactBox[] = [];
    for (const s of series) {
      const posMap = compactPos[s.key];
      if (!posMap) continue;
      for (const [idxStr, pos] of Object.entries(posMap)) {
        const i = Number(idxStr);
        const v = primaryPriceOf(s.points[i], priceTypes);
        if (v == null) continue;
        const cx = xPxOf(geom, i);
        const w = priceW(fmtInt(v));
        const y = yPxOf(geom, v);
        // 盒按渲染实位算：靠绘图区右缘的标签渲染时会左翻（flipLabelDxOf），此前一律按居中算，
        // 桶距在 1～1.5 倍标签宽之间时会漏判（2026-12-04 审计 A-32）
        const dx = flipLabelDxOf({ v, i, geom });
        boxes.push({
          key: s.key,
          i,
          left: cx - w / 2 + dx,
          right: cx + w / 2 + dx,
          top: pos === 'bottom' ? y + dist : y - dist - LABEL_LINE_HEIGHT,
        });
      }
    }
    boxes.sort((a, b) => a.top - b.top || a.left - b.left); // 自上而下（确定序）
    for (let a = 0; a < boxes.length; a++) {
      for (let b = a + 1; b < boxes.length; b++) {
        const A = boxes[a];
        const B = boxes[b];
        const xOverlap = A.left < B.right && B.left < A.right;
        // 有序遍历保证 B 不在 A 上方：只需看 B.top − A.top 是否不足一行高
        if (!xOverlap || B.top - A.top >= LABEL_LINE_HEIGHT) continue;
        const dyA = compactDy[A.key]?.[A.i] ?? 0;
        const dyB = compactDy[B.key]?.[B.i] ?? 0;
        if (dyA === 0 && dyB === 0) {
          A.top -= half;
          B.top += half;
          (compactDy[A.key] ??= {})[A.i] = -half;
          (compactDy[B.key] ??= {})[B.i] = half;
        } else {
          const need = A.top + LABEL_LINE_HEIGHT - B.top;
          B.top += need;
          (compactDy[B.key] ??= {})[B.i] = dyB + need;
        }
      }
    }
  }
  // 系列名称小药丸：品牌点+型号名，统一灰字；点击隐藏，恢复统一走图例。
  // 隐藏系列不进入候选，也不参与两行降级与碰撞避让。
  // 第一百一十五轮：名称带（forceNameZone 等距分布）随「名称上移顶部品牌图例带」
  // 整体退役；第196轮整改3（Eason）恢复 zone 模式；2026-11-05 复检双改：
  // ① 位置 = Y 轴刻度标签右侧、绘图区左缘之间（带右缘贴绘图区，视觉顺序
  //    刻度 → 名称带 → 绘图区，「产品名称显示应该是在 Y 轴的右侧预留空间」）；
  // ② 对齐 = 药丸尽量与价格线位置对齐——期望位取该线首个可见桶的 y（钳在带内），
  //    重叠时经 resolveCollisions 最小位移上下避让（不再等距分布）。
  const zone = p.nameZone;
  const zoneBoxW = zone ? Math.max(24, zone.width - 8) : 0;
  const zoneLeft = zone ? Math.max(2, geom.plotLeft - zone.width + 4) : 0;
  // 名称药丸两段式（2026-11-18 Eason「不能出现卡片重叠」）：先收集全部候选，再判
  // 「两行药丸总高 + 间隙是否装得下绘图区」——装不下 = 整带降级单行（名称 + 配置
  // 并一行，信息不丢、盒高减半）。此前直接入队，避让向下堆叠无底界，多系列两行
  // 药丸会溢出绘图区底部、落进量带与量带归属药丸叠置（真机复现）。
  interface NameCandidate {
    s: Series;
    pillSpec: NameZonePillSpec | undefined;
    cfgText: string;
    fullH: number;
    fi: number;
    px: number;
    py: number;
    nameText: string;
    nw: number;
  }
  const nameCandidates: NameCandidate[] = [];
  const collectNameItem = (s: Series): void => {
    if (p.hideNames === true) return; // 第一百一十三轮：整体禁画名称药丸
    const pts = s.points;
    const valIdx: number[] = [];
    pts.forEach((pt, i) => {
      if (primaryPriceOf(pt, priceTypes) != null) valIdx.push(i);
    });
    if (valIdx.length === 0) return;
    const fi = valIdx[0];
    const v0 = primaryPriceOf(pts[fi], priceTypes) ?? 0;
    const px = xPxOf(geom, fi);
    const py = Math.min(geom.plotTop + geom.plotHeight, Math.max(geom.plotTop, yPxOf(geom, v0)));
    const nameText = curveNameOf(s);
    const nw = nameW(nameText);
    // 两行药丸元信息（2026-11-13 Eason 名称带改版）：行2 配置 chip 行计入避让盒；
    // 缺省（未传 pillSpecOf）= 单行，几何与字段与旧版一致
    const pillSpec = p.pillSpecOf?.(s);
    const cfgText = pillSpec?.cfg || '';
    const fullH = nameZonePillH(cfgText, p.lifecycleRow?.(s.key) ?? false);
    nameCandidates.push({ s, pillSpec, cfgText, fullH, fi, px, py, nameText, nw });
  };
  for (const s of series) {
    if (!p.hiddenKeys?.has(s.key)) collectNameItem(s);
  }
  // 带内药丸的降级与折行（2026-11-28 起统一走 nameZonePlan——与页面带宽 memo 同一函数、
  // 同一结论）。降级 = 两行药丸总高（含折行多出的行）装不下绘图区 → 整带降级单行
  // （配置并进名称行，信息不丢；两行字段不再携带 → 渲染走单行路径）。折行 = 名称超出
  // 实际带宽时行1 多出的行数，计入避让盒高（ZoneNamePill 同规则折行、不再省略号截断）。
  // 生命周期行保留（行高另计，随 fullH 重算）。
  if (zone && nameCandidates.length > 0) {
    const lifecycleOf = (i: number): boolean => p.lifecycleRow?.(nameCandidates[i].s.key) ?? false;
    if (p.pillSpecOf) {
      const plan = nameZonePlan(
        nameCandidates.map((c) => c.pillSpec ?? { name: c.nameText }),
        geom.plotHeight,
        lifecycleOf,
        zone.width,
      );
      nameCandidates.forEach((c, i) => {
        if (plan.degraded && c.cfgText) {
          // 降级单行：配置并进名称行（C5：行1 名称取 model_name，配置不再藏在系列 label 里）
          c.pillSpec = c.pillSpec ? { ...c.pillSpec, name: `${c.pillSpec.name} ${c.pillSpec.cfg ?? ''}`.trim(), cfg: '' } : undefined;
          c.cfgText = '';
        }
        c.fullH = nameZonePillH(c.cfgText, lifecycleOf(i), plan.lines[i] - 1);
      });
    } else {
      // 未传 pillSpecOf = 单行药丸：几何与字段与旧版一致，仅名称超出带宽时按折行加高
      nameCandidates.forEach((c, i) => {
        c.fullH = nameZonePillH('', lifecycleOf(i), nameZoneNameLines({ name: c.nameText }, zoneBoxW) - 1);
      });
    }
  }
  for (const c of nameCandidates) {
    const { s, pillSpec, cfgText, fullH, fi, px, py, nameText, nw } = c;
    if (zone) {
      // 名称带内：盒宽 = 带宽（带宽按名称自适应预留，见 nameZoneWidthOf / nameZonePlan；
      // 名称超出带宽时药丸内折行，见 ZoneNamePill）。期望位 = 首桶 y 居中，钳在带内
      // （带 = 绘图区同高）——重叠避让交给 resolveCollisions
      const desired = Math.min(
        Math.max(py - fullH / 2, geom.plotTop + 2),
        geom.plotTop + geom.plotHeight - fullH - 2,
      );
      items.push({
        kind: 'name',
        seriesKey: s.key,
        pointIdx: fi,
        pinned: true,
        left: zoneLeft,
        right: zoneLeft + zoneBoxW,
        top: desired,
        h: fullH,
        text: nameText,
        color: s.color,
        maxW: zoneBoxW,
        anchorX: px,
        anchorY: py,
        zone: true,
        // 两行字段仅在传了 pillSpecOf 且带配置行时携带（降级单行 = cfgText 空 →
        // 渲染走单行路径、显示 nm.text 全名）
        ...(pillSpec
          ? {
              nameText: pillSpec.name,
              brandWord: pillSpec.brandWord ?? null,
              ...(cfgText ? { cfgText } : {}),
            }
          : {}),
        // 线型样例（2026-11-27 分列视图）：系列带 lineDash 才携带
        ...(s.lineDash ? { lineDash: s.lineDash } : {}),
      });
      continue;
    }
    // 起点太靠左时名称钳到容器左缘（原停驻名称预留带的分支已随名称带上移退役）
    const left = Math.max(2, px - 8 - nw);
    items.push({
      kind: 'name',
      seriesKey: s.key,
      pointIdx: fi,
      pinned: true,
      left,
      right: left + nw,
      top: py - fullH / 2,
      h: fullH,
      text: nameText,
      color: s.color,
      anchorX: px,
      anchorY: py,
      // 线型样例（2026-11-27 分列视图）：锚定模式与名称带同口径——系列带 lineDash 才携带
      ...(s.lineDash ? { lineDash: s.lineDash } : {}),
    });
  }
  // 带内名称与价格标签同走一遍避让（pinned = 期望位冲突时最小位移上推；带内同 x，
  // 线位相邻的名称互相推离，极端贴顶时钳 plotTop+2 再向下堆叠——resolveCollisions
  // 既有守卫；2026-11-18 起带底界 = 绘图区底，堆叠永不越界侵量带）。
  // 锚定模式语义不变。
  const res = resolveCollisions(items, geom.plotTop, geom.plotTop + geom.plotHeight);
  const names = res.names;
  // 精简标签直出表覆盖合并（compact 模式下 res.dy 恒空——价格项未进避让）
  return compact
    ? { dy: { ...res.dy, ...compactDy }, names, pos: compactPos }
    : { dy: res.dy, names };
}

// ---------------- ECharts option（值轴隐藏，数据喂归一化伪值） ----------------

/** 折线形态二选一（第五十四轮追补③，齿轮；2026-11-28 Eason：自适应档退役、切换上主屏）：
 *  smooth = 圆滑曲线（任何粒度的默认）；step = 方形阶梯。 */
export type LineShapeChoice = 'step' | 'smooth';

/** 会话态 / 入参归一：2026-11-28 之前 sessionStorage 可能存着已退役的 'auto'（周=阶梯 /
 *  月季=平滑）——一律按默认平滑处理，其余非法值同。 */
export function normalizeLineShape(choice: unknown): LineShapeChoice {
  return choice === 'step' ? 'step' : 'smooth';
}

/** 价格标签像素宽估算（第一百三十二轮从 buildLabelPlan 的局部 priceW 提升为共享：
 *  14px 字号 ×0.62/字符 + 8px 呼吸；buildOption 右缘钳位与避让计划同口径，
 *  金测断言「翻转后右缘 ≤ 绘图区右缘」也复用本函数） */
export const priceLabelW = (text: string): number => text.length * (fontSize.bodySm * 0.62) + 8;
/** 标签右缘与绘图区右缘的安全间距（居中标签右缘越过 plotRight − PAD 才触发翻转） */
export const LABEL_RIGHT_PAD = 4;

/**
 * 标签右缘钳位/翻转（第一百三十二轮修 GUI 走查：量价面板价格标签压进右侧销量轴列）：
 * ECharts 折线数值标签默认以数据点为中心，末点距绘图区右缘仅半桶宽（量价面板桶宽
 * ~7px），4 位数标签右伸 ~20px 即越过 plotRight、压进 gridRight 预留的销量轴列
 * （轨道线/刻度数字/拉伸柄）；价格看板右缘虽只是 24px 画布留白，同样构成越界。
 * 规则：居中标签的估算右缘（cx + w/2）> plotRight − LABEL_RIGHT_PAD 时整体左翻
 * （dx = −w/2）——翻转后标签右缘 = 数据点 x，点恒在绘图区内（距右缘 ≥ 半桶宽），
 * 右缘必不越界。上下位（top/bottom、dy 避让）语义不变；翻转后与折线尾段的重叠
 * 可接受（2px 细线 + 精简标签白描边）。compact/detail 两口径、两页通用。
 */
export function flipLabelDxOf(p: { v: number; i: number; geom: Geom }): number {
  const { v, i, geom } = p;
  const w = priceLabelW(fmtInt(v));
  if (xPxOf(geom, i) + w / 2 <= geom.plotLeft + geom.plotWidth - LABEL_RIGHT_PAD) return 0;
  return -w / 2;
}

export function buildOption(p: {
  geom: Geom | null;
  series: Series[];
  priceTypes: PriceTypes;
  granularity: Granularity;
  labelPlan: LabelPlan;
  gridTop: number;
  endpointMarks: Map<string, SeriesMark>;
  /** 聚焦模式（第三十二轮）：非聚焦系列整体降透明 0.15、数值标签隐藏；
   *  null/缺省 = 无聚焦，输出与旧口径逐字段一致 */
  focusKey?: string | null;
  /** 第八十八轮：联动高亮集合（悬停我司药丸 → 其映射竞品系列同时保持高亮）；
   *  提供时优先于 focusKey */
  focusKeys?: string[];
  /** 折线形态（第三十八轮，齿轮可选）：step=方形阶梯（价格在期内恒定）；smooth=平滑曲线。
   *  只换线形，数据/标签/避让不受影响；缺省 step */
  lineShape?: 'step' | 'smooth';
  /** 缺采跨接段保持实线（分列）；缺省 false = 原短虚线桥 */
  solidMissingBridge?: boolean;
  /** 「缺周沿用」（2026-11-28 Eason）：中间只缺一周的缺口按上一周价格画平。阶梯模式下
   *  该段桥改实线（step:end 几何本就是「持有到下一有值点」，只去掉缺采虚线标记）；
   *  平滑模式见 smoothPricePaths。纯呈现层：不往 series.points 写价格 */
  carrySingleGap?: boolean;
  /** 第110轮（评审）：分离模式下每张小图自带时间轴标签（单图可整卡截图进 PPT）；
   *  缺省 false = 与旧口径一致（时间标签由底部刷选条统一承担）。开启后 ECharts
   *  自动按宽度抽稀（hideOverlap），标签画在绘图区下缘的既有留白内 */
  xLabels?: boolean;
  /** 第一百一十四轮（评审）：'compact' = 精简标签——数字直标（第一百二十三轮：白底方框退役，
   *  只留数字 + 细白描边保压线可读）；标签集已在 buildLabelPlan 按模式裁剪（最高/最低/最新），
   *  此处只管样式与上下位 */
  labelMode?: 'detail' | 'compact';
  /** 第一百一十五轮：ECharts grid 右留白跟随 buildGeom 的 gridRight（量价销量轴列），
   *  缺省 GRID.right——canvas 网格与 DOM 覆盖层横向几何必须同源 */
  gridRight?: number;
  /** 第196轮整改5（量层）：量带高度 px——grid.bottom 让出量带、x 轴线隐藏
   *  （价格区与量带之间无分界线）、时间标签 margin 随之下移到量带之下。缺省 0 */
  bottomExtra?: number;
  /** 外部统一传入的时间轴抽稀步长（分离面板/品牌分列全行按最窄图对齐用）；缺省按本图 plotWidth 计算 */
  xTickStep?: number;
}): EChartsOption | null {
  if (!p.geom) return null;
  const { geom, series, priceTypes, granularity, labelPlan, gridTop, endpointMarks } = p;
  const first = series[0];
  if (!first) return null;
  const compact = p.labelMode === 'compact';
  const focusOn = p.focusKey != null || (p.focusKeys != null && p.focusKeys.length > 0);
  const isLit = (key: string): boolean =>
    p.focusKeys != null && p.focusKeys.length > 0 ? p.focusKeys.includes(key) : key === p.focusKey;
  const xLabels = first.points.map((pt) => pt.xLabel);
  // 自控抽稀（不交给 auto）；第一百二十三轮改口径：刻度主行恒短格式（周=Wxx/月=MM/季=Qn），
  // 年份独立第二行——最左显示刻度恒带年份、换年刻度带年份。
  // 2026-12-03 Eason：「底部这个时间轴刻度必须要时刻保持等分」——此前首末刻度恒显示并进抽稀
  // 序列，末周离上一刻度不足一步时挤上去（W38 W42 W46 W48）；改自末周起等距往前排，
  // 步长同时受像素间距下限约束（窄图跳更稀，不靠 hideOverlap 从左往右藏）
  const xIds = first.points.map((pt) => pt.bucketId);
  const axisPlan = evenAxisTickPlan(granularity, xIds, p.xTickStep ?? evenAxisTickStep(xIds.length, geom.plotWidth));
  const axisShown = new Set(axisPlan.indexes);
  // 第一百一十五轮（评审）：自有产品线不再加粗——全部系列同宽（粗细只表达「主价/参照」层级）
  const shape = p.lineShape === 'smooth'
    ? ({ smooth: true, smoothMonotone: 'x' as const } as const)
    : ({ step: 'end' as const } as const); // 第三十六轮：方形阶梯（Keepa 式，跳变发生在新价点横轴位置）
  const sArr: Record<string, unknown>[] = [];

  for (const s of series) {
    const dyMap = labelPlan.dy[s.key] ?? {};
    const posMap = labelPlan.pos?.[s.key];
    const dim = focusOn && !isLit(s.key); // 聚焦高亮：其余系列降透明
    if (priceTypes.discounted) {
      // 端点（第十四轮徽标 + 第二十轮修复）：带标记的点不再画默认符号——改用
      // symbolSize 0 而非 symbol 'none'（ECharts 的 line 标签画在符号元素上，
      // symbol 'none' 会连数值标签一起吞掉；size 0 只隐符号、标签照常渲染）。
      // 被跨接段吸收的孤立有值周同样不画点（第二十四轮：标签在 buildLabelPlan 一并抑制）
      const data = s.points.map((pt, i) => {
        const mark = endpointMarks.get(`${s.key}|${i}`);
        return {
          value: pt.price != null ? yNormOf(geom, pt.price) : null,
          symbolSize: mark ? 0 : undefined,
          label: {
            show: pt.price != null && isValueInScale(geom.scale, pt.price) && !dim && dyMap[i] !== undefined,
            position: posMap?.[i] ?? ('top' as const),
            distance: compact ? 6 : mark ? endpointLabelDistance(mark) : LABEL_DISTANCE,
            // 第一百三十二轮：锚点靠绘图区右缘的标签左翻（dx 负值），右缘不越界
            offset: [pt.price != null ? flipLabelDxOf({ v: pt.price, i, geom }) : 0, dyMap[i] ?? 0],
            color: s.color, // 第四十二轮：数值标签跟品牌色
            fontSize: fontSize.bodySm,
            fontWeight: 400,
            fontFamily: font.family,
            lineHeight: LABEL_LINE_HEIGHT,
            formatter: pt.price != null ? fmtInt(pt.price) : '',
            // 第一百一十四轮精简标签白底描边胶囊 → 第一百二十三轮退役：只留数字，
            // 以细白描边保住压线处可读（无框）。2026-12-02 第六轮（E9）：白描边 halo
            // 推广到全部价格标签（详细 / 精简两口径）——折线不再穿过数字
            ...COMPACT_LABEL_HALO,
          },
        };
      });
      sArr.push({
        type: 'line',
        data,
        ...shape,
        clip: true,
        connectNulls: false,
        // 数据点圆点删除（第三十八轮）：悬停浮窗承担点检视，线面更干净；
        // symbolSize 0 而非 symbol 'none'（第二十轮教训：'none' 会吞数值标签）
        symbolSize: 0,
        // 线型：分列视图按系列 lineDash 区分同组产品。平滑模式的线体透明，
        // 这里只保留真实点标签；阶梯模式仍由本系列与下方固定 [4,4] 缺采桥描边。
        lineStyle: {
          color: s.color,
          width: 2,
          ...(s.lineDash?.length ? { type: s.lineDash } : {}),
          ...(p.lineShape === 'smooth' ? { opacity: 0 } : dim ? { opacity: 0.15 } : {}),
        },
        z: 12,
        silent: true,
      });
      // 平滑折后价由 Chart 的共享控制点 SVG 层绘制；阶梯模式保留原虚线桥。
      if (p.lineShape !== 'smooth') {
        const carried = p.carrySingleGap === true ? new Set(carriedWeekIdxsInWindow(s.points)) : null;
        for (const [a, b] of gapRuns(s.points)) {
          const vp = s.points[a - 1].price;
          const vn = s.points[b + 1].price;
          if (vp == null || vn == null) continue;
          // 缺周沿用：只缺一周且两侧可信 → 该桥是上周价的持有段，实线、满不透明
          const held = carried != null && carried.has(a);
          const bridge = s.points.map((_, i) =>
            i === a - 1 ? yNormOf(geom, vp) : i === b + 1 ? yNormOf(geom, vn) : null,
          );
          sArr.push({
            type: 'line',
            data: bridge,
            ...shape,
            clip: true,
            connectNulls: true,
            symbol: 'none',
            lineStyle: { color: s.color, width: 2, ...(p.solidMissingBridge || held ? {} : { type: [4, 4] }), opacity: dim ? 0.15 : held ? 1 : 0.9 },
            z: 11,
            silent: true,
          });
        }
        // 窗口首/末恰逢单周缺口沿用（窗口外邻周有实价）：补齐边缘实线阶梯持有段，不改主线 !connectNulls 数据契约
        if (carried && s.points.length >= 2) {
          if (carried.has(0) && s.points[1]?.price != null) {
            const v0 = carriedPriceAt(s.points, 0);
            const v1 = s.points[1].price;
            if (v0 != null && v1 != null) {
              const bridge = s.points.map((_, i) =>
                i === 0 ? yNormOf(geom, v0) : i === 1 ? yNormOf(geom, v1) : null,
              );
              sArr.push({
                type: 'line',
                data: bridge,
                ...shape,
                clip: true,
                connectNulls: true,
                symbol: 'none',
                lineStyle: { color: s.color, width: 2, opacity: dim ? 0.15 : 1 },
                z: 11,
                silent: true,
              });
            }
          }
          const last = s.points.length - 1;
          if (last > 0 && carried.has(last) && s.points[last - 1]?.price != null) {
            const vPrev = s.points[last - 1].price;
            const vLast = carriedPriceAt(s.points, last);
            if (vPrev != null && vLast != null) {
              const bridge = s.points.map((_, i) =>
                i === last - 1 ? yNormOf(geom, vPrev) : i === last ? yNormOf(geom, vLast) : null,
              );
              sArr.push({
                type: 'line',
                data: bridge,
                ...shape,
                clip: true,
                connectNulls: true,
                symbol: 'none',
                lineStyle: { color: s.color, width: 2, opacity: dim ? 0.15 : 1 },
                z: 11,
                silent: true,
              });
            }
          }
        }
      }
    }
    if (priceTypes.rrp) {
      const rrpOnly = !priceTypes.discounted;
      // 两价同选不标 RRP（避免重复）；仅 RRP 时 = 主价线，可见集与折后价同源（避让后 dy）
      const rdata = s.points.map((pt, i) => {
        const isolatedRrp =
          rrpOnly &&
          pt.rrp != null &&
          (i === 0 || s.points[i - 1]?.rrp == null) &&
          (i === s.points.length - 1 || s.points[i + 1]?.rrp == null);
        return {
          value: pt.rrp != null ? yNormOf(geom, pt.rrp) : null,
          ...(isolatedRrp
            ? {
                symbol: 'circle',
                symbolSize: 6,
                itemStyle: { color: s.color, opacity: dim ? 0.15 : 0.85 },
              }
            : {}),
          label: {
            show: !dim && !priceTypes.discounted && pt.rrp != null && isValueInScale(geom.scale, pt.rrp) && dyMap[i] !== undefined,
            position: posMap?.[i] ?? ('top' as const),
            distance: compact ? 6 : LABEL_DISTANCE,
            // 第一百三十二轮：同主线——仅 RRP 视图的右缘标签同样左翻钳位
            offset: [pt.rrp != null ? flipLabelDxOf({ v: pt.rrp, i, geom }) : 0, dyMap[i] ?? 0],
            color: s.color, // 第四十二轮：数值标签跟品牌色
            fontSize: fontSize.bodySm,
            fontWeight: 400,
            fontFamily: font.family,
            lineHeight: LABEL_LINE_HEIGHT,
            formatter: pt.rrp != null ? fmtInt(pt.rrp) : '',
            ...COMPACT_LABEL_HALO,
          },
        };
      });
      sArr.push({
        type: 'line',
        data: rdata,
        ...shape,
        clip: true,
        // symbolSize 0（第二十轮修复）：原 symbol 'none' 会让 ECharts 吞掉整条系列的
        // 数值标签（仅 RRP 模式下一个标签都不渲染）；size 0 只隐符号（孤立单点除外）
        symbolSize: 0,
        connectNulls: false,
        // 第五十二轮：RRP 改细实线（比折后价细一档，取代虚线）——账面价作参照线
        // 退居背景层，粗细对比表达「主价/参照」层级，不再用线型区分
        lineStyle: { color: s.color, width: 1, opacity: dim ? 0.15 : 0.85 },
        z: 6,
        silent: true,
      });
      if (rrpOnly) {
        const rrpMissingRuns: [number, number][] = [];
        let runStart = -1;
        for (let i = 0; i < s.points.length; i++) {
          if (s.points[i].rrp == null) {
            if (runStart < 0) runStart = i;
          } else if (runStart >= 0) {
            rrpMissingRuns.push([runStart, i - 1]);
            runStart = -1;
          }
        }
        if (runStart >= 0) rrpMissingRuns.push([runStart, s.points.length - 1]);
        for (const [a, b] of rrpMissingRuns) {
          if (a - 1 < 0 || b + 1 >= s.points.length) continue;
          const vp = s.points[a - 1].rrp;
          const vn = s.points[b + 1].rrp;
          if (vp == null || vn == null) continue;
          const bridge = s.points.map((_, i) =>
            i === a - 1 ? yNormOf(geom, vp) : i === b + 1 ? yNormOf(geom, vn) : null,
          );
          sArr.push({
            type: 'line',
            data: bridge,
            ...shape,
            clip: true,
            connectNulls: true,
            symbol: 'none',
            lineStyle: { color: s.color, width: 1, ...(p.solidMissingBridge ? {} : { type: [4, 4] }), opacity: dim ? 0.15 : 0.85 },
            z: 5,
            silent: true,
          });
        }
      }
    }
  }

  return {
    animation: false,
    tooltip: { show: false },
    textStyle: { fontFamily: font.family },
    // 第196轮整改5（量层）：bottomExtra = 量带高——canvas 网格下边距让出量带，
    // 时间标签下移到量带之下；价格绘图区与量带之间不画轴线（无分界线）
    grid: { left: geom.gridLeft, right: p.gridRight ?? GRID.right, top: gridTop, bottom: GRID.bottom + (p.bottomExtra ?? 0) },
    xAxis: {
      type: 'category',
      data: xLabels,
      boundaryGap: true,
      axisLine: { show: !p.bottomExtra, lineStyle: { color: color.hairline } },
      axisTick: { show: false },
      // 第十二轮：月/季标签弃 mono rich，与周视图同一字体字号（全页数字字体统一）
      // 时间标签由 XBrush 统一承担，图表只保留轴线和大促图标专用行，避免两组日期叠在一起。
      // 第110轮（评审）：分离模式小图传入 xLabels → 各面板自带日期标签（可独立截图）
      // 第123轮：主行恒短格式（边界不再 YYYYMMDD 完整格式），年份走第二行
      //（最左显示刻度恒带、换年刻度带——axisTickPlan 同源口径）
      axisLabel: p.xLabels
        ? {
            show: true,
            color: color.mute,
            fontSize: 13,
            fontFamily: font.family,
            // 第196轮整改5（量层）：margin 随量带高度下推——时间标签画到量带之下
            margin: 6 + (p.bottomExtra ?? 0),
            lineHeight: 16,
            hideOverlap: true,
            interval: (index: number) => axisShown.has(index),
            formatter: (val: string, index: number) => {
              // 周刻度自带年份（2026W24，第一百五十二轮），不再追加年份第二行
              if (granularity === 'week') return axisPlan.dateText(index);
              const year = axisPlan.yearText(index);
              return year ? `${axisPlan.dateText(index)}\n${year}` : axisPlan.dateText(index);
            },
          }
        : { show: false },
    },
    // 值轴整体隐藏（第七轮）：刻度线/标签/断裂符号/档位带全部 DOM 层绘制
    yAxis: { show: false, min: 0, max: 1 },
    series: sArr,
  } as unknown as EChartsOption;
}

// ---------------- DOM 覆盖层数据（刻度/端点徽标/offer 图标/档位带） ----------------

/** offer 三权益展开为列表（折扣→分期→赠品固定次序，第四十八轮） */
export function offerList(offer: OfferInfo | null | undefined): OfferDetail[] {
  if (!offer) return [];
  return [offer.discount, offer.installment, offer.gift].filter((d): d is OfferDetail => d != null);
}

/** 悬停摘要一行：「券 −10% · 6 期免息 · 赠无线耳机」 */
export function offerSummary(offer: OfferInfo | null | undefined): string {
  return offerList(offer)
    .map((d) => d.headline)
    .join(' · ');
}

const BUNDLE_DEFAULT_DETAIL = '该上架为组合/套装销售，页面价为套装价';

/** 结构化三字段行（2026-12-10 Eason 口径）：固定「是否绑赠 → 分期 → 促销权益」顺序、
 *  带中文冒号分条展示（只出有值的字段），供价格明细表、Excel 导出与走势小卡共源使用。 */
export function offerLineItems(
  offer: OfferInfo | null | undefined,
): { kind: OfferKind; label: string; text: string; detail: string; note?: string }[] {
  if (!offer) return [];
  const ordered: OfferDetail[] = [offer.gift, offer.installment, offer.discount].filter(
    (d): d is OfferDetail => d != null,
  );
  const out: { kind: OfferKind; label: string; text: string; detail: string; note?: string }[] = [];
  for (const d of ordered) {
    if (d.kind === 'gift') {
      const isDefaultBundle = d.detail === BUNDLE_DEFAULT_DETAIL || d.headline === '组合销售';
      const detailText = (isDefaultBundle ? '是' : d.detail || d.headline || '是').trim();
      const headText = (isDefaultBundle ? '是' : d.headline || d.detail || '是').trim();
      out.push({
        kind: d.kind,
        label: '是否绑赠',
        text: headText,
        detail: detailText,
        ...(isDefaultBundle ? { note: BUNDLE_DEFAULT_DETAIL } : undefined),
      });
      continue;
    }
    const detailText = (d.detail || '').trim();
    const headText = (d.headline || '').trim();
    if (!detailText && !headText) continue;
    out.push({
      kind: d.kind,
      label: d.kind === 'installment' ? '分期' : '促销权益',
      text: headText || detailText,
      detail: detailText || headText,
    });
  }
  return out;
}

/** offer 徽章：同一系列「同档期+同权益组合」只标首周（窗口内；原按 title 去重的口径，
 *  结构化后签名 = 档期+headline 集合）。第一百二十五轮：y 锚定主价口径
 *  （primaryPriceOf）——仅 RRP 视图贴 RRP 线，不再偏到折后价或漏出绘图区 */
export function buildOfferMarkers(p: {
  enabled: boolean | undefined;
  geom: Geom | null;
  series: Series[];
  priceTypes: PriceTypes;
}): { key: string; x: number; y: number; offer: OfferInfo }[] {
  if (!p.enabled || !p.geom) return [];
  const out: { key: string; x: number; y: number; offer: OfferInfo }[] = [];
  for (const s of p.series) {
    const seen = new Set<string>();
    s.points.forEach((pt, i) => {
      const sig = offerList(pt.offer)
        .map((d) => `${d.promoName}|${d.headline}`)
        .join(';');
      const v = primaryPriceOf(pt, p.priceTypes);
      if (!pt.offer || v == null || !isValueInScale(p.geom!.scale, v) || seen.has(sig)) return;
      seen.add(sig);
      out.push({ key: `${s.key}|${sig}|${i}`, x: xPxOf(p.geom!, i), y: yPxOf(p.geom!, v), offer: pt.offer });
    });
  }
  return out;
}

/** 端点徽标几何（第十四轮 + 第二十轮口径跟随）：S/E = 实心品牌色圆内白字（稍大于普通点）；
 *  ‹/› = 窗口边缘续接点（白底品牌描边 + 外向箭头），替代原灰色延长线。
 *  位置跟随主价线（primaryPriceOf）：仅 RRP 时贴 RRP 虚线，不再钳在折后价的轴外 */
export function buildEndpointBadges(p: {
  geom: Geom | null;
  series: Series[];
  marks: Map<string, SeriesMark>;
  priceTypes: PriceTypes;
}): { key: string; x: number; y: number; kind: SeriesMark; color: string }[] {
  if (!p.geom) return [];
  const out: { key: string; x: number; y: number; kind: SeriesMark; color: string }[] = [];
  for (const s of p.series) {
    s.points.forEach((pt, i) => {
      const kind = p.marks.get(`${s.key}|${i}`);
      const v = kind ? primaryPriceOf(pt, p.priceTypes) : null;
      if (!kind || v == null || !isValueInScale(p.geom!.scale, v)) return;
      out.push({ key: `${s.key}|${i}`, x: xPxOf(p.geom!, i), y: yPxOf(p.geom!, v), kind, color: s.color });
    });
  }
  return out;
}

// ---------------- 量带（2026-11-05 复检五件套） ----------------

/** 销量 → 量带内柱高/面积高 px：非零至少 1px 可见，超上限贴顶；vMax 无效或销量 ≤ 0 = 0
 *  （0 与柱层「v ≤ 0 不画」同口径——2026-12-04 审计 A-32：此前 0 也给 1px） */
export function volumeBarHeightOf(v: number, vMax: number, bandH: number): number {
  return vMax > 0 && v > 0 ? Math.max(1, Math.min(bandH, (v / vMax) * bandH)) : 0;
}

/** 量带三点标注行高（10px 纯数字，无框） */
export const VOL_MARK_H = 14;
export type VolumeMarkKind = 'max' | 'min' | 'latest' | 'plain';
/** 2026-11-10 审计修（标注规则统一）：有效柱数 ≤ 此值 = 全部柱标注——实拍 5 柱只标
 *  3 根（最高/最低/最新）像渲染遗漏；> 此值沿用三点规则（极值 + 最新，窄窗口不堆数字） */
export const VOL_ALL_MARK_MAX = 8;
export interface VolumeMark {
  idx: number;
  kind: VolumeMarkKind;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 量带常驻数值标注（2026-11-10 审计修：规则统一）：有效柱数 ≤ VOL_ALL_MARK_MAX（8）
 *  时全部柱标注（普通柱贴自己柱顶上方），> 8 沿用三点规则——最高点标上方、最低点标
 *  下方、最新点看来向（较前一有值桶回落标下、否则标上，与价格精简标签 posOf 同规则）；
 *  同一桶身兼多职只出一枚（最高 > 最低 > 最新）。null = 无数据不参与；0 是真实值
 *  （退市后估算为 0）参与最低/最新。文案走 en-US 逗号千分位（与量轴刻度 / 悬停量卡同源）。
 *  横向钳入绘图区（最新点常在最右桶，不钳会压到右轴刻度）；带内独立走 resolveCollisions，
 *  与价格标签互不影响。 */
export function buildVolumeMarks(p: {
  values: readonly (number | null)[];
  vMax: number;
  plotLeft: number;
  plotWidth: number;
  n: number;
  bandTop: number;
  bandH: number;
}): VolumeMark[] {
  if (!(p.vMax > 0) || p.n <= 0) return [];
  const idxs: number[] = [];
  p.values.forEach((v, i) => {
    if (v != null && Number.isFinite(v) && i < p.n) idxs.push(i);
  });
  if (idxs.length === 0) return [];
  const val = (i: number): number => p.values[i] as number;
  let maxI = idxs[0];
  let minI = idxs[0];
  for (const i of idxs) {
    if (val(i) > val(maxI)) maxI = i;
    if (val(i) < val(minI)) minI = i;
  }
  const lastI = idxs[idxs.length - 1];
  const prevOfLast = idxs.length >= 2 ? val(idxs[idxs.length - 2]) : null;
  // 标注集：少柱全标、多柱三点（确定性规则，两分支都不看窗宽——同一规则恒定执行）
  const labeled = idxs.length <= VOL_ALL_MARK_MAX ? idxs : [...new Set([maxI, minI, lastI])];
  const kindOf = (i: number): VolumeMarkKind => (i === maxI ? 'max' : i === minI ? 'min' : i === lastI ? 'latest' : 'plain');
  const below = (i: number): boolean => {
    const kind = kindOf(i);
    if (kind === 'max') return false;
    if (kind === 'min') return true;
    if (kind === 'plain') return false; // 全标模式的普通柱：贴柱顶上方（柱向上生长，上方必空）
    return prevOfLast != null && val(i) < prevOfLast;
  };
  const colW = p.plotWidth / p.n;
  const bandBottom = p.bandTop + p.bandH;
  // 落位次序：最高 > 最低 > 最新 > 普通柱，先落定的按期望位放，其余绕着它推挤；带内放不下的
  // 标注不画（放不下还画 = 两枚数字叠在一起，两枚都读不出来）。
  // 2026-12-04 审计 A-14：此前避让不带底界、事后各自钳回带底——窄图里相近柱的数字落在同一处
  const priorityOf = (kind: VolumeMarkKind): number => (kind === 'max' ? 3 : kind === 'min' ? 2 : kind === 'latest' ? 1 : 0);
  const base = p.bandTop + 2;
  const floorTop = bandBottom - VOL_MARK_H - 1;
  const rowStep = VOL_MARK_H + AVOID_GAP; // 错行堆叠的行距 = 避让器的推挤步长
  /** snap=false：各枚贴自己柱顶的期望位。snap=true：期望位对齐到行距网格——矮量带里「先落的
   *  那枚停在带子中间、上下都差几像素」的死局只有贴行才解得开，所以只在自然位放不下时兜底 */
  const place = (snap: boolean): VolumeMark[] => {
    const items: AvoidItem[] = labeled.map((i) => {
      // 销量标注走 en-US 逗号千分位（与量轴刻度/悬停量卡同源；fmtInt 是价格侧
      // ru-RU 空格千分位——同一根柱图上标「4 582」轴上读「4,582」的混排不再）
      const text = Math.round(val(i)).toLocaleString('en-US');
      const w = Math.round(text.length * 6.2) + 2; // 10px 等宽数字（无框，只留描边余量）
      const left = Math.max(p.plotLeft, Math.min(p.plotLeft + colW * (i + 0.5) - w / 2, p.plotLeft + p.plotWidth - w));
      const pointY = bandBottom - volumeBarHeightOf(val(i), p.vMax, p.bandH);
      const wanted = below(i) ? pointY + 2 : pointY - VOL_MARK_H - 2;
      const kind = kindOf(i);
      // 上方标签落「不压柱顶」的最低一行，下方标签落「不压柱顶」的最高一行（都朝柱子贴）
      const rowsFromBase = (wanted - base) / rowStep;
      const aligned = base + (below(i) ? Math.ceil(rowsFromBase) : Math.floor(rowsFromBase)) * rowStep;
      return {
        kind: 'name',
        seriesKey: String(i),
        pointIdx: i,
        pinned: true,
        pinPriority: priorityOf(kind),
        dropSaturated: true,
        left,
        right: left + w,
        top: Math.max(base, Math.min(snap ? aligned : wanted, floorTop)),
        h: VOL_MARK_H,
        text,
        color: '',
      };
    });
    return resolveCollisions(items, p.bandTop, bandBottom - 1).names
      .map((nm) => {
        const idx = Number(nm.seriesKey);
        return {
          idx,
          kind: kindOf(idx),
          text: nm.text,
          x: nm.x,
          y: nm.y,
          w: nm.w,
          h: VOL_MARK_H,
        };
      })
      .sort((a, b) => a.idx - b.idx);
  };
  const natural = place(false);
  if (natural.length === labeled.length) return natural;
  const aligned = place(true);
  return aligned.length > natural.length ? aligned : natural;
}

/** DOM 刻度线行：各段的 interval 整数倍刻度 + 绝对 y 像素 + 步长感知缩写文案
 *  （第二十二轮：50 步长在 K 级曾是 1.05K/1.1K/1.15K 三档同显 1.1K）。
 *  第一百六十六轮修：输出恒按 y 升序（自上而下）——segTicks 按值升序产出、而像素
 *  纵轴向下，直接产出是「值升序 = y 降序」，thinTickRows 的保距贪心按 y 升序判距，
 *  乱序输入会把同段相邻刻度全部判成负间距丢弃（一百四十七轮起线上每段只剩段底
 *  一个刻度，Eason 截图报「价格刻度显示缺失」即此） */
export function buildTickRows(geom: Geom | null): { v: number; y: number; text: string }[] {
  if (!geom) return [];
  const out: { v: number; y: number; text: string }[] = [];
  for (const seg of geom.scale.segs) {
    for (const v of segTicks(seg, geom.scale.interval)) {
      out.push({ v, y: yPxOf(geom, v), text: fmtAxisTick(v, geom.scale.interval) });
    }
  }
  return out.sort((a, b) => a.y - b.y);
}

/** 刻度可读最小间距 px：8px 字加呼吸余量，低于此间距相邻刻度互相叠压
 *  （第一百四十七轮，Eason：禁止 Y 轴刻度挤到显示不下） */
export const TICK_MIN_GAP = 16;

/** 刻度抽稀：自上而下保距贪心，首、尾刻度恒保留——尾刻度放不下时顶掉与它
 *  贴得最近的最后一个中间刻度。压缩轴最矮段处刻度互相叠压、甚至越出绘图区
 *  下缘的守卫；正常轴刻度间距远大于阈值时原样通过 */
export function thinTickRows(
  rows: { v: number; y: number; text: string }[],
  minGap: number = TICK_MIN_GAP,
): { v: number; y: number; text: string }[] {
  if (rows.length <= 2) return rows;
  const kept: typeof rows = [rows[0]];
  for (let i = 1; i < rows.length - 1; i++) {
    if (rows[i].y - kept[kept.length - 1].y >= minGap) kept.push(rows[i]);
  }
  const last = rows[rows.length - 1];
  if (last.y - kept[kept.length - 1].y >= minGap) {
    kept.push(last);
  } else if (kept.length > 1) {
    kept[kept.length - 1] = last;
  }
  return kept;
}

/** 当前显示口径下全部价格值（两价同收，档位带有无数据以此判定） */
export function collectTierValues(series: Series[], priceTypes: PriceTypes): number[] {
  return collectVisibleValues(series, priceTypes);
}

/** 档位带区块（TierBand 渲染契约）：top/h 为调用方坐标系内的绝对定位值。 */
export interface TierBox {
  label: string;
  top: number;
  h: number;
  empty: boolean;
}

/** 档位带按段裁剪：档位只画在与其值域相交的段上（跨断裂的档不会画出"跨越"错觉）。
 *  阶梯按产业取自 dimTier（tierBandsOf）；第三十二轮：完全无数据的档不再整档
 *  消失——标记 empty 交渲染层画虚线占位框（第八轮"空档不画"针对的是实心框像
 *  数据区；相邻档都在时缺一档读起来像 bug，虚线+透明占位无此歧义且保持梯子连续可读） */
export function buildTierBoxes(p: {
  enabled: boolean;
  geom: Geom | null;
  tierValues: number[];
  industry: Industry;
}): TierBox[] {
  if (!p.enabled || !p.geom) return [];
  const out: TierBox[] = [];
  for (const tier of tierBandsOf(p.industry)) {
    const tHi = tier.max ?? Number.POSITIVE_INFINITY;
    const hasData = p.tierValues.some((v) => v >= tier.min && v < tHi);
    for (const seg of p.geom.scale.segs) {
      const lo = Math.max(tier.min, seg.min);
      const hi = Math.min(tHi, seg.max); // tHi=∞（1000+ 档）时即 seg.max
      if (lo >= hi - 1e-9) continue;
      const top = yPxOf(p.geom, hi);
      const h = yPxOf(p.geom, lo) - top;
      if (h < 2) continue;
      out.push({ label: tier.label, top, h, empty: !hasData });
    }
  }
  return out;
}

// ---------------- 价格摘要条（第三十四轮：账面价 vs 成交价三件套） ----------------

/** 摘要条一项 = 一条系列某时点的三元组（折后价 / RRP / 折扣率）+ 来源店铺 */
export interface PriceSummaryItem {
  key: string;
  brand: string;
  name: string; // curveNameOf 同款（去品牌前缀/容量后缀）
  color: string;
  price: number | null; // 折后价
  rrp: number | null; // RRP（划线价）
  /** 折扣率 = price/rrp − 1（负 = 低于账面价）；两者不全或 rrp≤0 为 null */
  discount: number | null;
  asOf: string | null; // 该点的 xLabel（周=MM-DD / 月=YYYYMM / 季=YYYYQn）
  /** 该点所在桶 id（2026-11-29 审计修复 P1-5）：行内「截至 MM-DD」用 bucketLatestWeekLabel(granularity, asOfBucket)
   *  换算，三种粒度都与面板头的 pointDate 同源可比 */
  asOfBucket: string | null;
  shop: string | null; // 该点来源店铺（来源口径随点走）
  url: string; // 取证跳转链接（摘要条「来源」超链接用）
}


/**
 * 摘要条纯计算（第三十四轮引入，第三十五轮扩展时点模式）：口径固定「折后价 vs RRP」，
 * 与图表 priceTypes 无关。
 * - atIdx 缺省 = 窗口内最后有值点（默认态「最新」）；
 * - atIdx 给定 = 悬停时点模式（迪总：划过图表摘要条显示所选时点）——固定取该下标，
 *   该时点无值的系列输出全 null 项（摘要条显示「—」）。
 */
export function buildPriceSummary(
  series: Series[],
  atIdx?: number | null,
  priceTypes?: PriceTypes,
  opts?: { carrySingleGap?: boolean },
): PriceSummaryItem[] {
  const rrpOnly = priceTypes != null && !priceTypes.discounted && priceTypes.rrp;
  const discOnly = priceTypes != null && priceTypes.discounted && !priceTypes.rrp;
  const carryOn = Boolean(opts?.carrySingleGap && !rrpOnly);
  const items: PriceSummaryItem[] = series.map((s) => {
    let idx = -1;
    if (atIdx != null) {
      idx = atIdx >= 0 && atIdx < s.points.length ? atIdx : -1;
    } else {
      for (let i = s.points.length - 1; i >= 0; i--) {
        const pt = s.points[i];
        const held = carryOn ? carriedPriceAt(s.points, i) : null;
        const effPrice = pt.price ?? held;
        const hasVal = rrpOnly
          ? pt.rrp != null
          : discOnly
            ? effPrice != null
            : effPrice != null || pt.rrp != null;
        if (hasVal) {
          idx = i;
          break;
        }
      }
    }
    const pt = idx >= 0 ? s.points[idx] : null;
    const carriedVal = idx >= 0 && carryOn ? carriedPriceAt(s.points, idx) : null;
    const isCarried = pt != null && pt.price == null && carriedVal != null;
    const price = rrpOnly ? null : (pt?.price ?? carriedVal ?? null);
    const rrp = pt?.rrp ?? null;
    const discount = !rrpOnly && !isCarried && price != null && rrp != null && rrp > 0 ? price / rrp - 1 : null;
    return {
      key: s.key,
      brand: s.brand,
      name: curveNameOf(s),
      color: s.color,
      price,
      rrp,
      discount,
      asOf: pt?.xLabel ?? null,
      asOfBucket: pt?.bucketId ?? null,
      shop: pt?.shopName ?? null,
      url: pt?.url ?? '',
    };
  });
  return items;
}

// ---------------- 大促背景带（第三十四轮：俄区促销日历 → 图内时间带 + 图下事件行） ----------------

export interface PromoBand {
  key: string; // promo_id
  name: string; // 全名（事件卡用）
  shortName: string; // 带内缩写 = promo_name 首段（如「黑五」「11.11」「开学季」）
  depth: DimPromo['depth_hint'];
  startIdx: number; // 覆盖的首桶（窗口局部下标）
  endIdx: number; // 覆盖的末桶
  startFrac: number; // 首桶内左缘分数 [0,1)
  endFrac: number; // 末桶内右缘分数 (0,1]
  weeks: number; // 覆盖桶数（endIdx − startIdx + 1）
  dateText: string; // MM.DD–MM.DD
}

/**
 * 促销日历 → 窗口内时间带（第三十四轮）：桶覆盖区间由 bucketSpans 给出，promo 与桶按
 * 日期区间相交判定；边缘分数 = 相交天数 / 桶跨天数，渲染层据 (idx, frac) 换算像素。
 * 输出按 startIdx 升序（= 图内编号锚点顺序）。
 */
export function buildPromoBands(p: {
  promos: Pick<DimPromo, 'promo_id' | 'promo_name' | 'start_date' | 'end_date' | 'depth_hint'>[];
  spans: { start: string; end: string }[];
}): PromoBand[] {
  const DAY = 86400000;
  const utc = (s: string): number => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  const out: PromoBand[] = [];
  for (const promo of p.promos) {
    const ps = utc(promo.start_date);
    const pe = utc(promo.end_date);
    // 非日期串（dimTime 缺行时 bucketSpans 回退桶 id）解析出 NaN 后，下面的
    // 相交比较恒 false → 每条促销都「相交」，产出 NaN 分数把渲染层像素算成
    // NaN。不可解析一律跳过该促销（2026-11-16 审视修复）
    if (!Number.isFinite(ps) || !Number.isFinite(pe)) continue;
    let startIdx = -1;
    let endIdx = -1;
    let startFrac = 0;
    let endFrac = 1;
    for (let i = 0; i < p.spans.length; i++) {
      const bs = utc(p.spans[i].start);
      const be = utc(p.spans[i].end);
      if (!Number.isFinite(bs) || !Number.isFinite(be)) continue;
      if (ps > be || pe < bs) continue;
      const len = Math.max(1, be - bs);
      if (startIdx < 0) {
        startIdx = i;
        startFrac = Math.min(1, Math.max(0, (ps - bs) / len));
      }
      endIdx = i;
      endFrac = Math.min(1, Math.max(0, (pe - bs) / len));
    }
    if (startIdx < 0) continue;
    out.push({
      key: promo.promo_id,
      name: promo.promo_name,
      shortName: promo.promo_name.split(/\s+/)[0] ?? promo.promo_name,
      depth: promo.depth_hint,
      startIdx,
      endIdx,
      startFrac,
      endFrac,
      weeks: endIdx - startIdx + 1,
      // 跨年档期起止各带年份（2026-12-04 审计 A-20：此前「11.25 ~ 01.05」看不出是哪两年）
      dateText:
        promo.start_date.slice(0, 4) === promo.end_date.slice(0, 4)
          ? `${promo.start_date.slice(5).replace('-', '.')}–${promo.end_date.slice(5).replace('-', '.')}`
          : `${promo.start_date.replace(/-/g, '.')}–${promo.end_date.replace(/-/g, '.')}`,
    });
  }
  // promo_id 重复时给后续同 id 的带加序号：它直接作 React key 与锚点 id，重号会撞（审计 A-20）
  const seen = new Map<string, number>();
  for (const band of out) {
    const before = seen.get(band.key) ?? 0;
    seen.set(band.key, before + 1);
    if (before > 0) band.key = `${band.key}#${before + 1}`;
  }
  return out.sort((a, b) => a.startIdx - b.startIdx || a.endIdx - b.endIdx);
}

/**
 * 桶的日期覆盖区间（促销带相交判定用）已移至 helpers.bucketSpans（那边可读 dimTime）。
 */

// ---------------- 特殊降价点 / 最高最低参照线（第三十五轮） ----------------

/** 降价点判定阈值：折后价相对前一个有值点下降 ≥ 5% 视为「特殊降价」
 *  （月/季桶下 5% 已是明显异动；10% 在本数据集永不触发，demo 不可见） */
export const DROP_THRESHOLD = 0.05;

/**
 * 特殊降价点（第三十五轮，迪总：特殊降价点显示降价幅度）：
 * 折后价相对前一个有值点降幅 ≥ DROP_THRESHOLD 的点位；首点不标；缺采跨接后仍与前
 * 有值点比较。key = `${seriesKey}|${idx}`，值 = 降幅正数（0.23 → 渲染 ↓23%）。
 */
/**
 * 价格变化标记（第四十二轮：阈值可调 + 含上涨；第四十六轮：threshold 0 = 标出全部
 * 真实变化——价格未动的点仍不标，关闭语义由调用方传负值/null 承担）：相较前一有值点
 * |Δ| ≥ threshold 的点返回带符号变化率（负=降、正=升），渲染层据此出 ↓/↑ 徽标。
 * epsilon 兜浮点边界（90/100−1 = −0.0999…98）。
 * 主价口径（2026-12-04 审计 A-01）：按 priceTypes 取主价——徽标贴在主价线上（仅 RRP 视图贴
 * RRP 线），变化率必须也是同一条线的；此前恒按折后价比较。
 */
export function buildChangeMarks(
  series: Series[],
  threshold: number = DROP_THRESHOLD,
  priceTypes: PriceTypes = { discounted: true, rrp: false },
): Map<string, number> {
  const out = new Map<string, number>();
  if (!(threshold >= 0)) return out;
  for (const s of series) {
    let prev: number | null = null;
    s.points.forEach((pt, i) => {
      const v = primaryPriceOf(pt, priceTypes);
      if (v == null) return;
      if (prev != null && prev > 0) {
        const chg = v / prev - 1;
        if (Math.abs(chg) > 1e-9 && Math.abs(chg) >= threshold - 1e-9) out.set(`${s.key}|${i}`, chg);
      }
      prev = v;
    });
  }
  return out;
}

/** 价格变化徽标的百分比读数（2026-12-04 审计 A-10 / A-25）：整数百分比；整数位是 0 时保留一位小数——
 *  阈值拉到 0 时 1000 → 1003（+0.3%）此前四舍五入成「↑0%」（箭头说有涨跌、数字说没有）。
 *  一位小数仍是 0.0（< 0.05%）返回空串 = 不出徽标。 */
export function changePctText(chg: number): string {
  const abs = Math.abs(chg) * 100;
  const whole = Math.round(abs);
  if (whole > 0) return String(whole);
  const tenth = Math.round(abs * 10) / 10;
  return tenth > 0 ? tenth.toFixed(1) : '';
}

 // 最高/最低价点标记（buildExtremeMarks）已随功能删除（本轮，Eason）。
