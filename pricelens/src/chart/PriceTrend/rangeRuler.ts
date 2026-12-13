// ============================================================
// 区间量尺（2026-11-06 Eason 拍板，规则见 .impeccable/surfaces/range-ruler-volume-skeleton.md）：
// 价格走势与量价走势共用的纯计算——选区内的读数（区间极差 / 区间涨跌）、幅度框两行
// 文案、量尺列位置、量带上限取整。图形绘制在 Chart.tsx。
// ============================================================
import type { SeriesPoint } from '../../dataModel/types';
import { formatVolumeAmount, shouldUseWanUnits } from '../../dataModel/volumeFormat';
import { carriedPriceAt } from './helpers';

/** 区间量尺价格序列取值：开启缺周沿用（carrySingleGap）时在缺采单周处回落到沿用折后价（含窗口首尾单周缺口），否则只读原始值 */
export function rulerEffectivePricesOf(
  points: readonly SeriesPoint[],
  primaryOf: (pt: SeriesPoint) => number | null,
  opts?: { carrySingleGap?: boolean; discounted?: boolean },
): (number | null)[] {
  const carryOn = Boolean(opts?.carrySingleGap && opts?.discounted !== false);
  return points.map((pt, i) => {
    const v = primaryOf(pt);
    if (v != null) return v;
    return carryOn ? carriedPriceAt(points, i) : null;
  });
}

/** 区间读数方式：区间极差（最高与最低之差）| 区间涨跌（期末相对期初） */
export type RangeMode = 'extreme' | 'trend';

export const RANGE_MODE_LABEL: Record<RangeMode, string> = {
  extreme: '区间极差',
  trend: '区间涨跌',
};

/** 按钮 title：写清百分比的分母 */
export const RANGE_MODE_HINT: Record<RangeMode, string> = {
  extreme: '区间内最高与最低之差，百分比相对最低',
  trend: '期末相对期初的变化，百分比相对期初',
};

export interface RulerPoint {
  /** 全序列下标（不是区间内下标） */
  index: number;
  value: number;
}

export type RangeRuler =
  | { state: 'empty' }
  /** 区间内只有一个有效桶 */
  | { state: 'single'; a: RulerPoint }
  /** 有两个以上有效桶，但没有高低差（极差）或期末等于期初（涨跌） */
  | { state: 'flat'; a: RulerPoint; b: RulerPoint }
  /** a / b：极差 = 最高 / 最低；涨跌 = 期初 / 期末。dir 只在涨跌时非 0 */
  | { state: 'ok'; a: RulerPoint; b: RulerPoint; dir: -1 | 0 | 1; delta: number; rate: number | null };

export function rangeRulerOf(
  values: readonly (number | null | undefined)[],
  start: number,
  end: number,
  mode: RangeMode,
  valid: (v: number | null | undefined, index: number) => v is number,
  opts?: { carriedValues?: readonly (number | null | undefined)[]; carrySingleGap?: boolean },
): RangeRuler {
  const src =
    opts?.carrySingleGap && opts.carriedValues
      ? values.map((v, i) => (v != null ? v : opts.carriedValues![i]))
      : values;
  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.min(src.length - 1, Math.max(start, end));
  const idx: number[] = [];
  for (let i = lo; i <= hi; i += 1) if (valid(src[i], i)) idx.push(i);
  if (idx.length === 0) return { state: 'empty' };
  const at = (i: number): RulerPoint => ({ index: i, value: src[i] as number });
  if (idx.length === 1) return { state: 'single', a: at(idx[0]) };

  if (mode === 'trend') {
    const a = at(idx[0]);
    const b = at(idx[idx.length - 1]);
    const delta = b.value - a.value;
    if (delta === 0) return { state: 'flat', a, b };
    return { state: 'ok', a, b, dir: delta > 0 ? 1 : -1, delta, rate: a.value > 0 ? (delta / a.value) * 100 : null };
  }

  // 与量价页 periodSummary.rangeSpreadOf 同口径：取最早的最高点、最早的最低点
  // （这里直接遍历有效下标）
  let max = at(idx[0]);
  let min = at(idx[0]);
  for (const i of idx) {
    const v = src[i] as number;
    if (v > max.value) max = at(i);
    if (v < min.value) min = at(i);
  }
  const delta = max.value - min.value;
  if (delta === 0) return { state: 'flat', a: max, b: min };
  return { state: 'ok', a: max, b: min, dir: 0, delta, rate: min.value > 0 ? (delta / min.value) * 100 : null };
}

const signOf = (n: number): string => (n > 0 ? '+' : n < 0 ? '−' : '±');

/** 幅度框两行：第一行率，第二行数量（价格 = 金额，销量 = 台） */
export function rangeRulerTexts(
  r: RangeRuler,
  opts: {
    kind: 'price' | 'volume';
    formatPrice: (v: number) => string;
    /** 粒度名词：周 / 月 / 季 */
    unitNoun: string;
    /** flat 时区分 0.0%（极差）与 ±0.0%（涨跌）；ok 态从 dir 判断 */
    mode?: RangeMode;
  },
): { primary: string; secondary: string } {
  const amountOf = (n: number, scale: readonly (number | null)[]): string => {
    if (opts.kind === 'price') return opts.formatPrice(Math.abs(n));
    const wan = shouldUseWanUnits(scale);
    return formatVolumeAmount(Math.abs(n), wan) + (wan ? '台' : ' 台');
  };
  if (r.state === 'empty') return { primary: '—', secondary: '—' };
  if (r.state === 'single') return { primary: '—', secondary: `仅 1 个有效${opts.unitNoun}` };
  if (r.state === 'flat') {
    return {
      primary: opts.mode === 'trend' ? '±0.0%' : '0.0%',
      secondary: amountOf(0, [0]),
    };
  }
  const scale = [r.a.value, r.b.value, Math.abs(r.delta)];
  const sign = r.dir === 0 ? '' : signOf(r.delta);
  const rate = r.rate == null ? '—' : `${sign}${Math.abs(r.rate).toFixed(1)}%`;
  return { primary: rate, secondary: `${sign}${amountOf(r.delta, scale)}` };
}

/** 量尺列横坐标：选区右外侧优先，放不下翻左外侧，都放不下放选区内靠右 */
export function rulerColumnOf(p: {
  bandLeft: number;
  bandRight: number;
  plotLeft: number;
  plotRight: number;
  chipW: number;
}): { x: number; side: 'right' | 'left' | 'inside' } {
  const GAP = 12;
  const EDGE = 4;
  const half = p.chipW / 2;
  if (p.bandRight + GAP + p.chipW + EDGE <= p.plotRight) return { x: p.bandRight + GAP + half, side: 'right' };
  if (p.bandLeft - GAP - p.chipW - EDGE >= p.plotLeft) return { x: p.bandLeft - GAP - half, side: 'left' };
  const lo = p.plotLeft + half + EDGE;
  const hi = p.plotRight - half - EDGE;
  const raw = p.bandRight - 10 - half;
  return { x: lo >= hi ? (p.plotLeft + p.plotRight) / 2 : Math.min(Math.max(raw, lo), hi), side: 'inside' };
}

const BAND_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] as const;

/** 量带上限（2026-11-06 Eason 拍板「收紧」）：最大值留 10% 余量后按细档向上取整 */
export function volumeBandMaxOf(maxValue: number): number {
  const t = maxValue * 1.1;
  if (!(t > 0) || !Number.isFinite(t)) return 0;
  const p = 10 ** Math.floor(Math.log10(t));
  const step = BAND_STEPS.find((s) => t / p <= s) ?? 10;
  return Number((step * p).toPrecision(12));
}

// ---------------- 其它线在选区内的变化（2026-12-03 Eason：区间模式要把竞品自身的价格变化
// 体现出来，呈现务必简洁）。同日三轮：数字从图上线尾挪进名称带药丸（线挤在一起时线末标注
// 互相压、压量尺，Eason「还是看不清，需要重新设计」）；图上只留变价点 ----------------

/** 变价点 / 读数的最小幅度（%）：不足 1% 视为没变价——读数降为灰色、不画变价点 */
export const RANGE_CHANGE_MIN_PCT = 1;

export interface RangeChange {
  /** ok = 选区内有两个以上有效点，出标注（没变价也标，见 flat）；none = 不足两个有效点 */
  state: 'none' | 'ok';
  /** 没变价（幅度 < 1%）：标注降为灰色、不加粗——2026-12-03 Eason：「竞品自身价格的变化还是没
   *  实现标出来呀」，此前没变价的线不标，他选的区间里竞品全没动价，于是一个数都看不到 */
  flat: boolean;
  /** 百分比（涨跌 = 期末相对期初，带符号；极差 = 最高减最低相对最低，恒 ≥ 0） */
  rate: number;
  dir: -1 | 0 | 1;
  /** 选区内最后一个有效点的全序列下标（-1 = 没有） */
  lastIndex: number;
  /** 选区内需要高亮的关键节点（涨跌 = 期初/期末；极差 = 最高/最低；无有效变化 = 空）的全序列下标，升序去重 */
  changes: number[];
}

/** 一条线在选区内的变化：口径与 rangeRulerOf 同源（同样的有效点判定、极差取最早的最高 / 最低）；
 *  图上仅高亮当前读数模式对应的关键节点（期初/期末或极值点），不再标注全区间所有变化点。 */
export function rangeChangeOf(
  values: readonly (number | null | undefined)[],
  start: number,
  end: number,
  mode: RangeMode,
  valid: (v: number | null | undefined, index: number) => v is number,
): RangeChange {
  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.min(values.length - 1, Math.max(start, end));
  const idx: number[] = [];
  for (let i = lo; i <= hi; i += 1) if (valid(values[i], i)) idx.push(i);
  if (idx.length < 2) return { state: 'none', flat: true, rate: 0, dir: 0, lastIndex: idx[idx.length - 1] ?? -1, changes: [] };
  let rate: number;
  let dir: -1 | 0 | 1 = 0;
  let keyIndices: number[] = [];
  if (mode === 'trend') {
    const startIdx = idx[0];
    const endIdx = idx[idx.length - 1];
    const a = values[startIdx] as number;
    const b = values[endIdx] as number;
    rate = a > 0 ? ((b - a) / a) * 100 : 0;
    dir = rate > 0 ? 1 : rate < 0 ? -1 : 0;
    keyIndices = startIdx === endIdx ? [startIdx] : [startIdx, endIdx];
  } else {
    let maxIdx = idx[0];
    let minIdx = idx[0];
    let max = values[maxIdx] as number;
    let min = max;
    for (const i of idx) {
      const v = values[i] as number;
      if (v > max) {
        max = v;
        maxIdx = i;
      }
      if (v < min) {
        min = v;
        minIdx = i;
      }
    }
    rate = min > 0 ? ((max - min) / min) * 100 : 0;
    keyIndices = minIdx === maxIdx ? [minIdx] : [minIdx, maxIdx].sort((a, b) => a - b);
  }
  const flat = Math.abs(rate) < RANGE_CHANGE_MIN_PCT;
  return { state: 'ok', flat, rate, dir, lastIndex: idx[idx.length - 1], changes: flat ? [] : keyIndices };
}

/** 药丸里的读数：涨跌带符号（+7.6% / −7.5%，幅度为 0 写 ±0.0%），极差不带方向（7.6% / 0.0%）；
 *  幅度不足 1% 仍写实际数字（0.9%），只是降为灰色——与量尺幅度框 rangeRulerTexts 同一套写法 */
export function rangeChangeText(c: RangeChange, mode: RangeMode): string {
  return `${mode === 'trend' ? signOf(c.rate) : ''}${Math.abs(c.rate).toFixed(1)}%`;
}

/** 读数的数据源：量尺之外的一条线（竞品 / 我司其他版本） */
export interface RulerEndSource {
  key: string;
  color: string;
  values: readonly (number | null | undefined)[];
  valid: (v: number | null | undefined, index: number) => v is number;
  yOf: (v: number) => number;
  top: number;
  bottom: number;
}

/** 量尺之外一条线在选区内的变化：读数写在该线名称带药丸的第 2 行（Chart.ZoneNamePill），
 *  变价点画在图上（RangeRulerLayer）。各线各占自己的药丸，不存在相撞，不需要避让几何 */
export interface RulerLineChange {
  key: string;
  color: string;
  text: string;
  dir: -1 | 0 | 1;
  /** 没变价（< 1%）：灰字、常规字重 */
  flat: boolean;
  /** 选区内的变价点（像素） */
  changes: { x: number; y: number }[];
}

// ---------------- 量尺图层几何（纯计算；绘制在 RangeRulerLayer） ----------------

/** 幅度框固定高（两行：13px 率 行高 16 + 11px 数量 行高 14 = 30）。2026-11-07 改产品卡同款容器后
 *  34 → 40：1px 描边内上下各留 4px，字不贴边 */
export const RULER_CHIP_H = 40;
/** 幅度框左右内边距（与悬停产品卡同为 10px）+ 1px 描边 */
const CHIP_PAD_X = 10 + 1;
/** 箭头短于「框高 + 这个余量」时不画箭头，只留虚线连到框 */
const ARROW_MIN_EXTRA = 12;

export interface RulerLayerSide {
  kind: 'price' | 'volume';
  values: readonly (number | null | undefined)[];
  valid: (v: number | null | undefined, index: number) => v is number;
  /** 数值 → 像素 y */
  yOf: (v: number) => number;
  /** 该层纵向范围（像素），幅度框钳在其内 */
  top: number;
  bottom: number;
  color: string;
}

export interface RulerPointPx extends RulerPoint {
  x: number;
  y: number;
}

export interface RulerLayerPart {
  kind: 'price' | 'volume';
  ruler: RangeRuler;
  texts: { primary: string; secondary: string };
  color: string;
  top: number;
  bottom: number;
  a: RulerPointPx | null;
  b: RulerPointPx | null;
  /** 幅度框中心 y；null = 不出框（single / empty） */
  chipY: number | null;
  drawArrow: boolean;
}

export interface RulerLayerModel {
  single: boolean;
  bandLeft: number;
  bandRight: number;
  columnX: number;
  side: 'right' | 'left' | 'inside';
  chipW: number;
  parts: RulerLayerPart[];
  /** 其它线的变化（2026-12-03）：量尺之外的系列各一条（读数进药丸 + 变价点）；单桶选区不出 */
  lineChanges: RulerLineChange[];
}

export function rulerLayerOf(p: {
  mode: RangeMode;
  start: number;
  end: number;
  unitNoun: string;
  plotLeft: number;
  plotRight: number;
  colW: number;
  formatPrice: (v: number) => string;
  /** (文本, 字号, 字重) → 像素宽 */
  measure: (text: string, size: number, weight: number) => number;
  sides: RulerLayerSide[];
  /** 其它线变化的数据源 = 量尺之外的系列（不传 = 只画量尺） */
  others?: RulerEndSource[];
}): RulerLayerModel {
  const lo = Math.min(p.start, p.end);
  const hi = Math.max(p.start, p.end);
  const xOf = (i: number): number => p.plotLeft + p.colW * (i + 0.5);
  const px = (side: RulerLayerSide, pt: RulerPoint): RulerPointPx => ({ ...pt, x: xOf(pt.index), y: side.yOf(pt.value) });
  const parts: RulerLayerPart[] = p.sides.map((side) => {
    const ruler = rangeRulerOf(side.values, lo, hi, p.mode, side.valid);
    const texts = rangeRulerTexts(ruler, { kind: side.kind, formatPrice: p.formatPrice, unitNoun: p.unitNoun, mode: p.mode });
    const a = ruler.state === 'empty' ? null : px(side, ruler.a);
    const b = ruler.state === 'ok' || ruler.state === 'flat' ? px(side, ruler.b) : null;
    const half = RULER_CHIP_H / 2;
    const clampY = (y: number): number => {
      const lo = side.top + half;
      const hi = side.bottom - half;
      return lo >= hi ? (side.top + side.bottom) / 2 : Math.min(hi, Math.max(lo, y));
    };
    let chipY: number | null = null;
    let drawArrow = false;
    if (ruler.state === 'ok' && a && b) {
      chipY = clampY((a.y + b.y) / 2);
      drawArrow = Math.abs(a.y - b.y) >= RULER_CHIP_H + ARROW_MIN_EXTRA;
    } else if (ruler.state === 'flat' && a) {
      chipY = clampY(a.y);
    }
    return { kind: side.kind, ruler, texts, color: side.color, top: side.top, bottom: side.bottom, a, b, chipY, drawArrow };
  });
  const chipW = parts.reduce(
    (w, part) =>
      part.chipY == null
        ? w
        : Math.max(w, Math.ceil(Math.max(p.measure(part.texts.primary, 13, 600), p.measure(part.texts.secondary, 11, 400))) + CHIP_PAD_X * 2),
    0,
  );
  const bandLeft = p.plotLeft + lo * p.colW;
  const bandRight = p.plotLeft + (hi + 1) * p.colW;
  const col = rulerColumnOf({ bandLeft, bandRight, plotLeft: p.plotLeft, plotRight: p.plotRight, chipW });
  // 其它线的变化：选区内有两个以上有效点的线各一条（没变价也出，读数 0.0% 灰字）
  const lineChanges: RulerLineChange[] = [];
  if (lo < hi) {
    for (const o of p.others ?? []) {
      const c = rangeChangeOf(o.values, lo, hi, p.mode, o.valid);
      if (c.state !== 'ok') continue;
      lineChanges.push({
        key: o.key,
        color: o.color,
        text: rangeChangeText(c, p.mode),
        dir: c.dir,
        flat: c.flat,
        changes: c.changes.map((i) => ({ x: xOf(i), y: o.yOf(o.values[i] as number) })),
      });
    }
  }
  return { single: lo === hi, bandLeft, bandRight, columnX: col.x, side: col.side, chipW, parts, lineChanges };
}

/** 无障碍朗读：一句话说清选区读数。销量那一路的名称带口径（labels.volumeName，如
 *  「销量（PSI）」「销量（混合）」）——2026-11-29 审计修复 P2-29：此前写死「销量（模拟）」，
 *  导入 PSI 真实销量后图上量带 / 悬停卡 / 脚注都按口径标注，唯独读屏摘要仍说模拟。
 *  未传时沿用「销量（模拟）」。 */
export function rulerSummaryOf(
  model: RulerLayerModel,
  labels: { range: string; bucketOf: (index: number) => string; formatPrice: (v: number) => string; unitNoun: string; volumeName?: string },
): string {
  if (model.single) return `已选 ${labels.range}。请选择${labels.unitNoun}范围，才能看到变化幅度。`;
  const parts = model.parts.map((part) => {
    const name = part.kind === 'price' ? '价格' : (labels.volumeName ?? '销量（模拟）');
    // 销量数值带单位「台」（2026-12-04 审计 A-28：图上量带标题写「销量 台」，读屏摘要只有裸数）
    const fmt = (v: number): string => (part.kind === 'price' ? labels.formatPrice(v) : `${Math.round(v).toLocaleString('en-US')} 台`);
    const r = part.ruler;
    if (r.state === 'empty') return `${name}区间内无数据。`;
    if (r.state === 'single') return `${name}仅 1 个有效${labels.unitNoun}。`;
    if (r.state === 'flat') return `${name}${part.texts.primary === '±0.0%' ? '无变化' : '无波动'}。`;
    if (r.dir !== 0) {
      return `${name}期初 ${fmt(r.a.value)}（${labels.bucketOf(r.a.index)}），期末 ${fmt(r.b.value)}（${labels.bucketOf(r.b.index)}），涨跌 ${part.texts.primary}，${part.texts.secondary}。`;
    }
    return `${name}最高 ${fmt(r.a.value)}（${labels.bucketOf(r.a.index)}），最低 ${fmt(r.b.value)}（${labels.bucketOf(r.b.index)}），极差率 ${part.texts.primary}，极差 ${part.texts.secondary}。`;
  });
  return `已选 ${labels.range}。${parts.join('')}`;
}

/** 全量桶下标的选区 → 某个查看窗口内的下标（Chart 的 brush 按窗口切片计）；与窗口不相交 = null */
export function brushInWindow(range: readonly [number, number] | null, start: number, end: number): [number, number] | null {
  if (!range) return null;
  const lo = Math.max(Math.min(range[0], range[1]), start);
  const hi = Math.min(Math.max(range[0], range[1]), end);
  return lo > hi ? null : [lo - start, hi - start];
}

// ---------------- 多系列区间对比摘要（2026-12-07 选区升级） ----------------

export interface RangeSummarySeriesInput {
  key: string;
  label: string;
  brand: string;
  color: string;
  isOwn: boolean;
  values: readonly (number | null | undefined)[];
  points?: readonly SeriesPoint[];
}

export interface RangeSummaryRow {
  key: string;
  label: string;
  brand: string;
  color: string;
  isOwn: boolean;
  active: boolean;
  startVal: number;
  endVal: number;
  lowVal: number;
  highVal: number;
  pct: number;
  pctText: string;
  absText: string;
  dir: -1 | 0 | 1;
  flat: boolean;
}

export interface RangeSpreadShift {
  baseLabel: string;
  compLabel: string;
  startDiffText: string;
  endDiffText: string;
  deltaText: string;
  narrowed: boolean;
}

export interface RangeSummaryModel {
  rows: RangeSummaryRow[];
  spreadShift: RangeSpreadShift | null;
}

function fmtSignedAmount(delta: number, formatPrice: (v: number) => string): string {
  const rounded = Math.round(Math.abs(delta));
  if (rounded === 0) return `±${formatPrice(0)}`;
  return `${delta > 0 ? '+' : '−'}${formatPrice(rounded)}`;
}

/** 计算选区内多系列区间变化摘要 + 基准线与主竞品价差演变 */
export function buildRangeSummary(p: {
  series: readonly RangeSummarySeriesInput[];
  activeKey: string | null;
  start: number;
  end: number;
  mode: RangeMode;
  formatPrice: (v: number) => string;
  carrySingleGap?: boolean;
}): RangeSummaryModel {
  const lo = Math.max(0, Math.min(p.start, p.end));
  const hi = Math.max(p.start, p.end);
  if (hi <= lo || p.series.length === 0) return { rows: [], spreadShift: null };

  const valid = (v: number | null | undefined): v is number => v != null && Number.isFinite(v) && v > 0;
  const rows: RangeSummaryRow[] = [];

  for (const s of p.series) {
    const effValues =
      p.carrySingleGap && s.points
        ? s.values.map((v, i) => (v != null ? v : carriedPriceAt(s.points!, i)))
        : s.values;
    const bound = Math.min(effValues.length - 1, hi);
    const idxs: number[] = [];
    for (let i = lo; i <= bound; i += 1) {
      if (valid(effValues[i])) idxs.push(i);
    }
    if (idxs.length < 2) continue;

    const startVal = effValues[idxs[0]] as number;
    const endVal = effValues[idxs[idxs.length - 1]] as number;
    let lowVal = startVal;
    let highVal = startVal;
    for (const i of idxs) {
      const v = effValues[i] as number;
      if (v < lowVal) lowVal = v;
      if (v > highVal) highVal = v;
    }

    if (p.mode === 'trend') {
      const delta = endVal - startVal;
      const pct = startVal > 0 ? (delta / startVal) * 100 : 0;
      const dir: -1 | 0 | 1 = pct > 0 ? 1 : pct < 0 ? -1 : 0;
      const flat = Math.abs(pct) < RANGE_CHANGE_MIN_PCT;
      const pctSign = Math.abs(pct) < 0.05 ? (dir === 0 ? '±' : '') : pct > 0 ? '+' : '−';
      rows.push({
        key: s.key,
        label: s.label,
        brand: s.brand,
        color: s.color,
        isOwn: s.isOwn,
        active: s.key === p.activeKey,
        startVal,
        endVal,
        lowVal,
        highVal,
        pct,
        pctText: `${pctSign}${Math.abs(pct).toFixed(1)}%`,
        absText: fmtSignedAmount(delta, p.formatPrice),
        dir,
        flat,
      });
    } else {
      const spread = highVal - lowVal;
      const pct = lowVal > 0 ? (spread / lowVal) * 100 : 0;
      const flat = Math.abs(pct) < RANGE_CHANGE_MIN_PCT;
      rows.push({
        key: s.key,
        label: s.label,
        brand: s.brand,
        color: s.color,
        isOwn: s.isOwn,
        active: s.key === p.activeKey,
        startVal,
        endVal,
        lowVal,
        highVal,
        pct,
        pctText: `${Math.abs(pct).toFixed(1)}%`,
        absText: p.formatPrice(Math.round(spread)),
        dir: 0,
        flat,
      });
    }
  }

  let spreadShift: RangeSpreadShift | null = null;
  if (rows.length >= 2) {
    const base = rows.find((r) => r.key === p.activeKey) ?? rows.find((r) => r.isOwn) ?? rows[0];
    const comp =
      (base.isOwn ? rows.find((r) => !r.isOwn) : rows.find((r) => r.isOwn))
      ?? rows.find((r) => r.key !== base.key)
      ?? null;
    if (comp) {
      const startGap = comp.startVal - base.startVal;
      const endGap = comp.endVal - base.endVal;
      const absStart = Math.abs(startGap);
      const absEnd = Math.abs(endGap);
      const shift = absEnd - absStart;
      const roundedShift = Math.round(Math.abs(shift));
      spreadShift = {
        baseLabel: base.label,
        compLabel: comp.label,
        startDiffText: fmtSignedAmount(startGap, p.formatPrice),
        endDiffText: fmtSignedAmount(endGap, p.formatPrice),
        deltaText:
          roundedShift < 1
            ? '价差持平'
            : shift < 0
              ? `价差收窄 ${p.formatPrice(roundedShift)}`
              : `价差扩大 ${p.formatPrice(roundedShift)}`,
        narrowed: shift < -0.5,
      };
    }
  }

  return { rows, spreadShift };
}

export interface RangeSummaryBox {
  x: number;
  y: number;
  w: number;
  h: number;
  side: 'left' | 'right' | 'below';
}

/** 计算区间摘要卡布局：
 *  1) 绝不依赖会随激活产品改变的 chipBottom / rulerX 等字段，切换产品位置 100% 不跳动；
 *  2) 优先停靠在选区左 / 右外侧，绝不覆盖 [bandLeft, bandRight] 内的曲线与关键点；
 *  3) 区间外水平或垂直空间不足以无滚动完整展示时，退回 'below' 在图区下方停靠展示。 */
export function summaryCardRectOf(p: {
  bandLeft: number;
  bandRight: number;
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  bandBottom: number;
  hasRuler: boolean;
  desiredW: number;
  rowCount: number;
  hasSpreadShift: boolean;
  hasAskAi: boolean;
}): RangeSummaryBox | null {
  const plotW = p.plotRight - p.plotLeft;
  const plotH = p.bandBottom - p.plotTop;
  if (plotW < 80 || plotH < 40 || p.rowCount < 1) return null;

  const NOMINAL_RULER_W = 86;
  const MIN_SIDE_W = 196;
  const MAX_FLOAT_W = 340;
  const GAP_FROM_BAND = 10;
  const RULER_GAP = 10;
  const EDGE = 6;
  const targetW = Math.min(MAX_FLOAT_W, Math.max(MIN_SIDE_W, Math.ceil(p.desiredW)));
  const sideMinW = targetW;

  const leftEdgeLimit = p.plotLeft + EDGE;
  const rightEdgeLimit = p.plotRight - EDGE;
  const leftAvail = p.bandLeft - GAP_FROM_BAND - leftEdgeLimit;
  const rightAvail = rightEdgeLimit - (p.bandRight + GAP_FROM_BAND);

  let chosenSide: 'left' | 'right' | null = null;
  let chosenAvail = 0;
  let anchorLeftEnd = p.bandLeft - GAP_FROM_BAND;
  let anchorRightStart = p.bandRight + GAP_FROM_BAND;

  if (p.hasRuler) {
    const nomCol = rulerColumnOf({
      bandLeft: p.bandLeft,
      bandRight: p.bandRight,
      plotLeft: p.plotLeft,
      plotRight: p.plotRight,
      chipW: NOMINAL_RULER_W,
    });
    if (nomCol.side === 'right') {
      const rightStart = nomCol.x + NOMINAL_RULER_W / 2 + RULER_GAP;
      const rightAfterRuler = rightEdgeLimit - rightStart;
      if (leftAvail >= sideMinW) {
        chosenSide = 'left';
        chosenAvail = leftAvail;
        anchorLeftEnd = p.bandLeft - GAP_FROM_BAND;
      } else if (rightAfterRuler >= sideMinW) {
        chosenSide = 'right';
        chosenAvail = rightAfterRuler;
        anchorRightStart = rightStart;
      }
    } else if (nomCol.side === 'left') {
      const leftEnd = nomCol.x - NOMINAL_RULER_W / 2 - RULER_GAP;
      const leftBeforeRuler = leftEnd - leftEdgeLimit;
      if (rightAvail >= sideMinW) {
        chosenSide = 'right';
        chosenAvail = rightAvail;
        anchorRightStart = p.bandRight + GAP_FROM_BAND;
      } else if (leftBeforeRuler >= sideMinW) {
        chosenSide = 'left';
        chosenAvail = leftBeforeRuler;
        anchorLeftEnd = leftEnd;
      }
    } else {
      if (rightAvail >= leftAvail && rightAvail >= sideMinW) {
        chosenSide = 'right';
        chosenAvail = rightAvail;
      } else if (leftAvail >= sideMinW) {
        chosenSide = 'left';
        chosenAvail = leftAvail;
      }
    }
  } else {
    if (rightAvail >= leftAvail && rightAvail >= sideMinW) {
      chosenSide = 'right';
      chosenAvail = rightAvail;
    } else if (leftAvail >= sideMinW) {
      chosenSide = 'left';
      chosenAvail = leftAvail;
    }
  }

  const belowBox = (): RangeSummaryBox => {
    const baseH = 28 + p.rowCount * 24 + (p.hasSpreadShift ? 26 : 0) + (p.hasAskAi ? 28 : 4);
    return {
      x: p.plotLeft,
      y: p.bandBottom + 6,
      w: Math.min(460, Math.max(MIN_SIDE_W, Math.floor(plotW))),
      h: baseH,
      side: 'below',
    };
  };

  if (!chosenSide) return belowBox();

  const w = Math.min(targetW, Math.floor(chosenAvail));
  const needsWrap = w + 4 < p.desiredW;
  const estH = 26 + p.rowCount * (needsWrap ? 34 : 24) + (p.hasSpreadShift ? 26 : 0) + (p.hasAskAi ? 28 : 4);
  if (estH > plotH - 16) return belowBox();

  const minY = p.plotTop + 10;
  const maxY = Math.max(minY, p.bandBottom - estH - 6);
  const y = Math.min(Math.max(minY, p.plotTop + 34), maxY);
  const x = chosenSide === 'left' ? Math.max(leftEdgeLimit, anchorLeftEnd - w) : Math.min(rightEdgeLimit - w, anchorRightStart);
  return { x, y, w, h: estH, side: chosenSide };
}
