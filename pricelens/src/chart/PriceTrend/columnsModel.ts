// ============================================================
// 分列视图分组纯模型（2026-11-27 二轮「视图：对标 / 分列」）：把唯一选择草稿
// mains 的全部在册选择（逐卡 主品 → 对比，卡序保序、selKey 首次出现为准）按
// 品牌切成若干列组，喂给 ColumnsView 逐组一张图。分组规则：
// · brand  = 型号事实品牌（brandOfModel），组序 = brandOrder（选择产品树序：我司
//   置顶 → 矩阵列序 → 型号数），label = 品牌显示名。
// 2026-12-02 Eason：「by 系列 / by 档位模式在整个系统中删除」——这两种分组及其
// 分组规则（产品树系列节点 / 现价落档）一并退役，不再有任何入口。
// 组内保持输入顺序；空 mains → []。无副作用、无 React。
// ============================================================
import type { CurrencyMode, Granularity, Series } from '../../dataModel/types';
import type { ColumnsLayout, ColumnsView, MainProduct, ProductSelection } from '../../state/filtersTypes';
import { selKey } from '../../state/mainSelection';
import { brandOfModel, configTextOf, modelNameOf } from '../../components/ProductCascader/tree';
import { brandLabelOf, modelNameWithoutBrand } from '../../components/BrandMark';
import { formatPrice } from '../../theme/tokens';
import { bucketLatestWeekLabel, niceStep, type Bucket, type YScale } from './helpers';
import { seriesKeyMatches, seriesKeyOf } from './tableModel';

export interface ColumnGroup {
  key: string;
  /** 品牌显示名 */
  label: string;
  /** 品牌键（BrandDot / brandColorOf 用） */
  brand?: string;
  sels: ProductSelection[];
}

const skuSigOf = (skuIds: readonly string[] | undefined): string =>
  skuIds?.length ? [...skuIds].sort().join('+') : '';

/** mains → 在册选择序列（卡序；卡内主品在前、对比随后；同配置不同次级 SKU 变体各自保留） */
export function selectionsOfMains(mains: readonly MainProduct[]): ProductSelection[] {
  const seen = new Set<string>();
  const out: ProductSelection[] = [];
  for (const card of mains) {
    for (const sel of [card.main, ...card.compares]) {
      if (!sel) continue;
      const k = `${selKey(sel)}@${skuSigOf(sel.skuIds)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(sel);
    }
  }
  return out;
}

/** 分列分组（纯函数）：mains 在册选择 → 按品牌分柱，组序规则见文件头 */
export function columnsOf(
  mains: readonly MainProduct[],
  ctx: { countryCode: string; brandOrder: readonly string[] },
): ColumnGroup[] {
  const sels = selectionsOfMains(mains);
  if (!sels.length) return [];
  const brandRank = new Map(ctx.brandOrder.map((b, i) => [b, i] as const));
  const groups = new Map<string, ProductSelection[]>();
  for (const sel of sels) {
    const b = brandOfModel(sel.modelId);
    const list = groups.get(b);
    if (list) list.push(sel);
    else groups.set(b, [sel]);
  }
  return [...groups.entries()]
    .sort((a, b) => (brandRank.get(a[0]) ?? 999) - (brandRank.get(b[0]) ?? 999) || a[0].localeCompare(b[0]))
    .map(([brand, list]) => ({ key: `brand|${brand}`, label: brandLabelOf(brand), brand, sels: list }));
}

// ============================================================
// 摆位图纯模型（2026-12-01 Eason「分列 · 按品牌」下的单时点摆位）：
// 每个品牌小图只看一个时点 = 当前筛选器时间范围的末端桶（endBucketOfRange），
// 每个产品一个框，框的垂直中心对齐价格刻度；全部小图强制共享同一价格轴。
// · 缺采不造点：该时点无价 → missing（不进轴域、不进避让），可带「最近有价」灰字；
// · 轴域 = 全部可见产品该时点价格 min/max 外扩 8%（单值按量级 8%）；
// · 防重叠：layoutPlacement 一维避让，自下而上放、不足则上推、再整体回压进轴域，
//   避让后框序 = 价格序（同价按输入序稳定）。
// 决策记录见 .impeccable/surfaces/placement-view.md。无副作用、无 React。
// ============================================================

/** 分列实际生效的展示形态：选了「摆位」= 摆位，其余（含缺省 / 旧载荷）= 趋势 */
export function effectiveColumnsLayout(c: Pick<ColumnsView, 'layout'>): ColumnsLayout {
  return c.layout === 'placement' ? 'placement' : 'trend';
}

/** 摆位图轴域外扩比例（两端各 8%） */
export const PLACEMENT_DOMAIN_PAD = 0.08;
/** 近同值最小轴宽 = max(1, 2% 量级)（主图 computeYAxis 的 minSpan 同口径） */
export const PLACEMENT_MIN_SPAN_RATIO = 0.02;
/** 摆位图绘图区最小高度（px）与单框估高（2026-12-12 偏紧 C1 双行纯白卡：42px + 7px 间距；折行时由渲染层实测覆盖） */
export const PLACEMENT_MIN_PLOT_H = 320;
export const PLACEMENT_BOX_EST_H = 42;
export const PLACEMENT_BOX_GAP = 7;
/** 摆位图「精确位置」（2026-12-12 Eason 拍板 A4-2 中置标尺左右对称羽翼）：双轨紧凑双行卡估高与间距 */
export const PLACEMENT_EXACT_BOX_H = 40;
export const PLACEMENT_EXACT_GAP = 6;
export const PLACEMENT_EXACT_MIN_PLOT_H = 440;

/** 摆位框第一行命名（集中一处，分支 1 统一药丸命名合入时只换这里）：
 *  品牌显示名（mute）+ 标准型号名（ink）+ 配置（非 `—` 时） */
export function placementLabelOf(sel: { modelId: string; romram: string }): { brand: string; model: string; config: string } {
  const brand = brandOfModel(sel.modelId);
  return {
    brand: brandLabelOf(brand),
    model: modelNameWithoutBrand(brand, modelNameOf(sel.modelId)),
    config: configTextOf(sel.romram),
  };
}

/** 时点 = 筛选器时间范围的末端桶（与 ColumnsView.filterBounds 同一裁定：端点找不到
 *  时 start 落首桶、end 落末桶，两端颠倒取较晚者）。无桶 = null。 */
export function endBucketOfRange(buckets: readonly Bucket[], rangeStart: string, rangeEnd: string): string | null {
  if (!buckets.length) return null;
  const idx = (id: string, fallback: number): number => {
    const i = buckets.findIndex((b) => b.id === id);
    return i >= 0 ? i : fallback;
  };
  const s = idx(rangeStart, 0);
  const e = idx(rangeEnd, buckets.length - 1);
  return buckets[Math.max(s, e)].id;
}

/** 时点技术标记：周 = 2026W48；月 = 2026-10；季 = 2026Q4 */
export function placementBucketLabel(g: Granularity, id: string): string {
  if (g === 'week') return /^\d{6}$/.test(id) ? `${id.slice(0, 4)}W${id.slice(4)}` : id;
  if (g === 'month') return /^\d{6}$/.test(id) ? `${id.slice(0, 4)}-${id.slice(4)}` : id;
  return id;
}

/** 时点日期（与价格摘要面板头「时点 MM-DD」同一函数：桶内最新一周的周三） */
export function placementDateOf(g: Granularity, id: string): string | null {
  return bucketLatestWeekLabel(g, id);
}

export interface PlacementItem {
  selKey: string;
  /** 系列 key（悬停 / 隐藏与图例同空间）；该选择在全集内无任何系列 = null */
  seriesKey: string | null;
  brand: string; // 品牌键（brandColorOf / BrandDot 用）
  isOwn: boolean;
  label: { brand: string; model: string; config: string };
  /** 该时点价格（显示币种整数）；missing 时 null（stale = 最近有价价，见下） */
  price: number | null;
  rrp: number | null;
  /** 相对上一有价桶的变化（小数）；缺上一价 = null */
  change: number | null;
  missing: boolean;
  /** 缺采时的「最近有价」（不参与摆位）：桶 id + 价格；无 = null */
  lastPriced: { bucketId: string; price: number } | null;
  /** 第六轮 E11「按最近有价显示」：true = 该产品该时点无价，按最近有价周的价格摆位
   *  （空心点 / 虚线区分，旁注 staleWeek 周次）；缺省 false */
  stale?: boolean;
  /** stale 摆位所用的最近有价周（桶 id）；非 stale = null */
  staleWeek?: string | null;
  /** 价格刻度像素（相对绘图区顶）；missing = null */
  y: number | null;
  /** 价格文案（formatPrice，随币种） */
  yLabel: string;
  /** 2026-12-10 摆位图双币模式：另一币种整数价与格式化文案（当前 USD 时存本币，当前本币时存 USD） */
  altPrice?: number | null;
  altRrp?: number | null;
  altYLabel?: string | null;
  /** 划线价 → 成交价哑铃线顶端像素（可选） */
  rrpY?: number | null;
}

export interface PlacementPanelModel {
  key: string;
  /** 有价产品，按价格降序（同价按输入序） */
  items: PlacementItem[];
  /** 该时点无价产品（输入序） */
  missing: PlacementItem[];
}

export interface PlacementModel {
  /** 共享轴域；无任何有价产品 = null */
  domain: { min: number; max: number } | null;
  plotHeight: number;
  panels: PlacementPanelModel[];
}

export interface PlacementPanelInput {
  key: string;
  sels: readonly ProductSelection[];
  /** 该组全集系列（未切窗口；点下标与桶无关，按 bucketId 取时点） */
  series: readonly Series[];
}

/** 共享轴域：min/max 外扩 8%；近同值（价差小于「1 与 2% 量级取大」，含单值 / 同值）按值的 8%
 *  以中点对称外扩（值为 0 时 ±1）。近同值分支（2026-12-04 审计 B-04）：此前只有 span = 0 才走这条路，
 *  价差 1～几个单位时轴域只有 1 点几宽，刻度步长取到 0.25 / 0.5，文案取整后连续几个刻度显示同一个数
 *  （499 / 499 / 500 / 500），≥1000 时出现「1.2993K」 */
export function placementDomainOf(prices: readonly number[]): { min: number; max: number } | null {
  if (!prices.length) return null;
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  const span = hi - lo;
  const minSpan = Math.max(1, Math.abs(hi) * PLACEMENT_MIN_SPAN_RATIO);
  if (span < minSpan) {
    const mid = (lo + hi) / 2;
    const pad = Math.max(1, Math.abs(mid) * PLACEMENT_DOMAIN_PAD);
    return { min: mid - pad, max: mid + pad };
  }
  const pad = span * PLACEMENT_DOMAIN_PAD;
  return { min: lo - pad, max: hi + pad };
}

/** 价格 → 绘图区像素（顶 = max，底 = min） */
export function placementYOf(domain: { min: number; max: number }, plotHeight: number, price: number): number {
  const span = Math.max(1e-9, domain.max - domain.min);
  return ((domain.max - price) / span) * plotHeight;
}

/** 摆位图共享轴 → SplitAxisColumn 可读的单段 YScale（无断轴；步长 = nice(跨度/5)） */
export function placementScaleOf(domain: { min: number; max: number } | null, plotHeight: number, perUsd = 1): YScale {
  const d = domain ?? { min: 0, max: 100 };
  // 步长不小于 1：价格读数取整到个位（<1000），步长小于 1 的刻度文案会重复（2026-12-04 审计 B-04）
  const interval = Math.max(1, niceStep((d.max - d.min) / 5));
  return {
    min: d.min,
    max: d.max,
    interval,
    intervalUsd: interval / (perUsd > 0 ? perUsd : 1),
    cells: Math.max(1, Math.round((d.max - d.min) / interval)),
    plotHeight,
    segs: [{ min: d.min, max: d.max, pTop: 0, pH: plotHeight }],
    breaks: [],
    sliderScale: 1,
  };
}

/** 绘图区高：容纳最挤一图的全部框（估高）且不低于最小高 */
export function placementPlotHeightOf(maxItems: number): number {
  return Math.max(PLACEMENT_MIN_PLOT_H, maxItems * (PLACEMENT_BOX_EST_H + PLACEMENT_BOX_GAP) + PLACEMENT_BOX_GAP);
}

/** 精确位置（A4-2 中置双轨）绘图区高：按单轨容量留足纵轴伸展空间，保证密集低价段也紧贴真实价格刻度 */
export function placementExactPlotHeightOf(maxItems: number): number {
  if (maxItems <= 6) return PLACEMENT_EXACT_MIN_PLOT_H;
  const perLane = Math.ceil(maxItems / 2);
  const step = PLACEMENT_EXACT_BOX_H + PLACEMENT_EXACT_GAP;
  const relaxed = perLane * step * 2 + 80;
  const minCapacity = perLane * step + PLACEMENT_EXACT_GAP * 2 + 48;
  return Math.max(560, minCapacity, Math.min(1260, relaxed));
}

/**
 * 摆位模型（纯函数）：panels × 时点 → 共享轴域 + 每图有价框 / 缺采列。
 * 价格取 primary 口径（折后价；只勾 RRP 时取 RRP，与 primaryPriceOf 同语义）。
 */
/** 计算两个时间桶 ID 之间的自然间隔数（支持周 YYYYWW / YYYY-Www、月 YYYY-MM / YYYYMM、季 YYYY-Qn / YYYYQn），
 *  跨年周按 ISO 周周一精确换算天数差 / 7，避免 202552 → 202601 误算为 49 周 */
export function bucketDistance(fromBucketId: string, toBucketId: string): number | null {
  const parseIsoWeekMondayMs = (id: string): number | null => {
    const m = /^(\d{4})-?W?(\d{2})$/i.exec(id.trim());
    if (!m) return null;
    const year = Number(m[1]);
    const week = Number(m[2]);
    if (week < 1 || week > 53) return null;
    // ISO 周第 1 周必包含 1 月 4 日；取该周周一 UTC 零点
    const jan4 = new Date(Date.UTC(year, 0, 4));
    const jan4Dow = jan4.getUTCDay() || 7; // 周一=1..周日=7
    const week1Monday = jan4.getTime() - (jan4Dow - 1) * 86_400_000;
    return week1Monday + (week - 1) * 7 * 86_400_000;
  };
  const parseMonth = (id: string): number | null => {
    const m = /^(\d{4})-(\d{2})$/.exec(id.trim());
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    return mo >= 1 && mo <= 12 ? y * 12 + (mo - 1) : null;
  };
  const parseQuarter = (id: string): number | null => {
    const m = /^(\d{4})-?Q([1-4])$/i.exec(id.trim());
    if (!m) return null;
    return Number(m[1]) * 4 + (Number(m[2]) - 1);
  };
  const q1 = parseQuarter(fromBucketId);
  const q2 = parseQuarter(toBucketId);
  if (q1 != null && q2 != null) return q2 - q1;
  const m1 = parseMonth(fromBucketId);
  const m2 = parseMonth(toBucketId);
  if (m1 != null && m2 != null) return m2 - m1;
  const w1 = parseIsoWeekMondayMs(fromBucketId);
  const w2 = parseIsoWeekMondayMs(toBucketId);
  if (w1 != null && w2 != null) return Math.round((w2 - w1) / (7 * 86_400_000));
  return null;
}

export function placementModelOf(
  panels: readonly PlacementPanelInput[],
  endBucket: string | null,
  currency: CurrencyMode,
  opts: {
    plotHeight?: number;
    priceTypes?: { discounted: boolean; rrp: boolean };
    /** 图例隐藏的系列 key：整条剔除（不进框、不进缺采列、不进轴域） */
    hidden?: ReadonlySet<string>;
    /** 2026-12-12 摆位图「补全历史价」（默认关闭）：true = 该时点无价的产品按不晚于当前时点的
     *  最近一次有价周价格补齐摆位（stale 标记，旁注历史周次），绝不向未来借价 */
    placeMissingAtLastPrice?: boolean;
    /** 2026-12-14 摆位图「仅补近 N 周」回溯窗口：null / undefined = 全部历史不限；
     *  正整数 N = 仅当最近历史有价桶距 endBucket 不超过 N 期时允许补全（并同步影响可补计数） */
    maxBackfillBuckets?: number | null;
    /** 勾选「折后价 + RRP」时将 RRP 纳入轴域与 rrpY 哑铃定位 */
    includeRrp?: boolean;
    /** 2026-12-10 按当前可见页自适应 Y 轴：传入当前页可见面板 key 集合时，轴域与默认图高仅按该集合计算 */
    domainKeys?: ReadonlySet<string>;
    /** 2026-12-12 精确位置模式（A4-2 中置双轨）：默认 false；true 时按双轨纵轴伸展高度计算默认 plotHeight */
    exactMode?: boolean;
  } = {},
): PlacementModel {
  const useRrp = opts.priceTypes ? !opts.priceTypes.discounted : false;
  const altCurrency: CurrencyMode = currency === 'usd' ? 'local' : 'usd';
  const priceOf = (pt: Series['points'][number] | undefined): number | null => (pt ? (useRrp ? pt.rrp : pt.price) : null);
  const altPriceOf = (pt: Series['points'][number] | undefined): number | null => {
    if (!pt) return null;
    if (useRrp) return currency === 'usd' ? (pt.rrpLocal ?? null) : (pt.rrpUsd ?? null);
    return currency === 'usd' ? (pt.priceLocal ?? null) : (pt.priceUsd ?? null);
  };
  const altRrpOf = (pt: Series['points'][number] | undefined): number | null => {
    if (!pt) return null;
    return currency === 'usd' ? (pt.rrpLocal ?? null) : (pt.rrpUsd ?? null);
  };
  const raw = panels.map((p) => {
    const items: PlacementItem[] = [];
    const usedSeries = new Set<string>();
    for (const sel of p.sels) {
      const base = seriesKeyOf(sel);
      const selSkuSig = skuSigOf(sel.skuIds);
      const exactSku = selSkuSig
        ? p.series.filter((s) => !usedSeries.has(s.key) && seriesKeyMatches(s.key, base) && skuSigOf(s.skuIds) === selSkuSig)
        : [];
      const matched = exactSku.length > 0
        ? exactSku
        : p.series.filter((s) => !usedSeries.has(s.key) && seriesKeyMatches(s.key, base));
      for (const s of matched) usedSeries.add(s.key);
      const label = placementLabelOf(sel);
      const brand = brandOfModel(sel.modelId);
      if (!matched.length) {
        items.push({
          selKey: selKey(sel), seriesKey: null, brand, isOwn: false, label,
          price: null, rrp: null, altPrice: null, altRrp: null, altYLabel: null,
          change: null, missing: true, lastPriced: null, y: null, yLabel: formatPrice(null, currency),
        });
        continue;
      }
      for (const s of matched) {
        if (opts.hidden?.has(s.key)) continue;
        const idx = endBucket == null ? -1 : s.points.findIndex((pt) => pt.bucketId === endBucket);
        const pt = idx >= 0 ? s.points[idx] : undefined;
        const price = priceOf(pt);
        // 上一有价桶 = 时点之前最近一个有价点（桶 id 字符串序 = 时间序）
        let prev: { bucketId: string; price: number; rrp: number | null; altPrice: number | null; altRrp: number | null } | null = null;
        if (endBucket != null) {
          for (let i = s.points.length - 1; i >= 0; i--) {
            if (s.points[i].bucketId >= endBucket) continue;
            const v = priceOf(s.points[i]);
            if (v != null) {
              prev = {
                bucketId: s.points[i].bucketId,
                price: v,
                rrp: s.points[i].rrp ?? null,
                altPrice: altPriceOf(s.points[i]),
                altRrp: altRrpOf(s.points[i]),
              };
              break;
            }
          }
        }
        // 同一选择命中多条（融资期数变体）时型号名改用系列全名（去品牌前缀）以资区分
        const lbl = matched.length > 1
          ? { ...label, model: s.label.startsWith(`${s.brand} `) ? s.label.slice(s.brand.length + 1) : s.label, config: '' }
          : label;
        // 2026-12-12 摆位图「补全历史价」（默认关）：仅在显式开启时回溯不晚于当前时点的最近历史价（不借未来周）
        // 2026-12-14 支持「仅补近 N 周」窗口：超出 maxBackfillBuckets 期的过旧价格不参与补全与可补计数
        const maxBackfill = typeof opts.maxBackfillBuckets === 'number' && opts.maxBackfillBuckets > 0
          ? opts.maxBackfillBuckets
          : null;
        const prevDist = prev != null && endBucket != null ? bucketDistance(prev.bucketId, endBucket) : null;
        const prevWithinWindow = prev != null && (maxBackfill == null || (prevDist != null && prevDist >= 1 && prevDist <= maxBackfill));
        const stale = price == null && opts.placeMissingAtLastPrice === true && prevWithinWindow;
        const resolvedPrice = stale ? prev!.price : price;
        const resolvedRrp = stale ? prev!.rrp : (pt?.rrp ?? null);
        const resolvedAltPrice = stale ? prev!.altPrice : altPriceOf(pt);
        const resolvedAltRrp = stale ? prev!.altRrp : altRrpOf(pt);
        items.push({
          selKey: selKey(sel),
          seriesKey: s.key,
          brand: s.brand || brand,
          isOwn: s.isOwn,
          label: lbl,
          price: resolvedPrice,
          rrp: resolvedRrp,
          altPrice: resolvedAltPrice,
          altRrp: resolvedAltRrp,
          altYLabel: resolvedAltPrice != null ? formatPrice(resolvedAltPrice, altCurrency) : null,
          change: price != null && prev != null && prev.price > 0 ? price / prev.price - 1 : null,
          missing: price == null && !stale,
          lastPriced: price == null && prevWithinWindow ? { bucketId: prev!.bucketId, price: prev!.price } : null,
          stale,
          staleWeek: stale ? prev!.bucketId : null,
          y: null,
          yLabel: formatPrice(resolvedPrice, currency),
        });
      }
    }
    return { key: p.key, items };
  });
  const scopedRaw = opts.domainKeys && opts.domainKeys.size > 0
    ? raw.filter((p) => opts.domainKeys!.has(p.key))
    : raw;
  const extractPrices = (list: typeof raw): number[] => list.flatMap((p) => p.items.flatMap((it) => {
    const out: number[] = [];
    if (it.price != null) {
      out.push(it.price);
      if (opts.includeRrp && it.rrp != null && it.rrp > it.price) out.push(it.rrp);
    }
    return out;
  }));
  const scopedPrices = extractPrices(scopedRaw);
  const prices = scopedPrices.length > 0 ? scopedPrices : extractPrices(raw);
  const domain = placementDomainOf(prices);
  const maxItems = Math.max(0, ...(scopedRaw.length > 0 ? scopedRaw : raw).map((p) => p.items.filter((it) => !it.missing).length));
  const plotHeight = opts.plotHeight ?? (opts.exactMode ? placementExactPlotHeightOf(maxItems) : placementPlotHeightOf(maxItems));
  return {
    domain,
    plotHeight,
    panels: raw.map((p) => {
      const priced = p.items
        .map((it, i) => ({ it, i }))
        .filter(({ it }) => it.price != null)
        .sort((a, b) => b.it.price! - a.it.price! || a.i - b.i)
        .map(({ it }) => {
          const itemPrice = it.price!;
          const rrpVal = opts.includeRrp && it.rrp != null && it.rrp > itemPrice ? it.rrp : null;
          return {
            ...it,
            y: domain ? placementYOf(domain, plotHeight, itemPrice) : null,
            ...(rrpVal != null ? {
              rrpY: domain ? placementYOf(domain, plotHeight, rrpVal) : null,
            } : {}),
          };
        });
      return { key: p.key, items: priced, missing: p.items.filter((it) => it.price == null) };
    }),
  };
}

/**
 * 一维避让（纯函数）：items[i].y = 真实价格像素（相对绘图区顶，越小价越高）；
 * 返回与输入同序的框中心像素。按 y 自下而上（价低先放）：首框中心 ≤ 底缘可容位置，
 * 其后每框与下一框中心间距 ≥ (h_i + h_j)/2 + gap，不足就往上推；顶框越出顶缘时
 * 整体回压（自上而下把顶框压回、逐框下推保距）。空间不足以容纳全部框时以不越顶为先、
 * 底部可能越出（调用方按估高留足绘图区）。boxHeight 可为单值或逐项数组。
 */
/** 「‹ ›」换位（2026-12-04 审计 B-01）：在**当前显示顺序**里与同方向相邻的可见项交换——被隐藏的
 *  项原地不动（越过它们找邻居）。返回新顺序；已到头 / 找不到可见邻居 = null（调用方不写状态）。
 *  此前分列按「基础序 + 一次交换」整体覆盖顺序表：同一列连点两次第二次没变化、排好的顺序被重置；
 *  邻居是隐藏列时按钮可点、点了没动。 */
export function swapWithVisible<T>(ordered: readonly T[], isHidden: (item: T) => boolean, item: T, dir: -1 | 1): T[] | null {
  const i = ordered.indexOf(item);
  if (i < 0) return null;
  let j = i + dir;
  while (j >= 0 && j < ordered.length && isHidden(ordered[j])) j += dir;
  if (j < 0 || j >= ordered.length) return null;
  const next = ordered.slice();
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export function layoutPlacement(
  items: readonly { y: number }[],
  plotHeight: number,
  boxHeight: number | readonly number[],
  gap: number,
): number[] {
  const n = items.length;
  if (!n) return [];
  const h = (i: number): number => (typeof boxHeight === 'number' ? boxHeight : boxHeight[i] ?? 0);
  // 自下而上 = y 降序；同 y 按输入序（稳定）
  const order = items.map((it, i) => ({ y: it.y, i })).sort((a, b) => b.y - a.y || a.i - b.i).map((x) => x.i);
  const c = new Array<number>(n).fill(0);
  for (let k = 0; k < n; k++) {
    const i = order[k];
    const want = Math.min(items[i].y, plotHeight - h(i) / 2);
    if (k === 0) {
      c[i] = want;
      continue;
    }
    const j = order[k - 1];
    c[i] = Math.min(want, c[j] - (h(i) + h(j)) / 2 - gap);
  }
  // 回压：顶框（order 末）越顶 → 压回，自上而下逐框保距下推
  const top = order[n - 1];
  if (c[top] < h(top) / 2) {
    c[top] = h(top) / 2;
    for (let k = n - 2; k >= 0; k--) {
      const i = order[k];
      const above = order[k + 1];
      c[i] = Math.max(c[i], c[above] + (h(i) + h(above)) / 2 + gap);
    }
  }
  return c;
}

/** 精确位置模式（A4-2 中置标尺左右羽翼）单卡落位结果 */
export interface PlacementExactNode {
  /** 0 = 左侧羽翼（右对齐紧贴中轴），1 = 右侧羽翼（左对齐紧贴中轴） */
  lane: 0 | 1;
  /** 避让后卡片垂直中心像素（紧贴真实价格 y，同轨零重叠） */
  cy: number;
}

/**
 * A4-2 中置标尺左右双轨避让（纯函数）：
 * · 按价格降序（y 升序，同价按输入序稳定）遍历；
 * · 左右两轨（0=左羽翼 / 1=右羽翼）顺滑交替落位，优先贴合真实价格 y 零漂移；
 * · 同轨严格保证中心间距 ≥ (h_a + h_b)/2 + gap；底缘越界时各轨独立自下而上回压，顶缘越界时再顺推保距。
 * 返回与输入 items 同序的 PlacementExactNode 数组。
 */
export function layoutPlacementExact(
  items: readonly { y: number }[],
  plotHeight: number,
  boxHeight: number | readonly number[],
  gap: number,
): PlacementExactNode[] {
  const n = items.length;
  if (!n) return [];
  const pad = 4;
  const h = (i: number): number => (typeof boxHeight === 'number' ? boxHeight : boxHeight[i] ?? PLACEMENT_EXACT_BOX_H);
  const order = items.map((it, i) => ({ y: it.y, i })).sort((a, b) => a.y - b.y || a.i - b.i).map((x) => x.i);
  const out: PlacementExactNode[] = new Array(n);
  const laneLastCenter: [number, number] = [-Infinity, -Infinity];
  const laneLastHalfH: [number, number] = [0, 0];
  const laneIndices: [number[], number[]] = [[], []];

  for (let k = 0; k < n; k++) {
    const i = order[k];
    const hi = h(i);
    const half = hi / 2;
    const min0 = laneLastCenter[0] === -Infinity ? -Infinity : laneLastCenter[0] + laneLastHalfH[0] + half + gap;
    const min1 = laneLastCenter[1] === -Infinity ? -Infinity : laneLastCenter[1] + laneLastHalfH[1] + half + gap;
    const pref = (k % 2) as 0 | 1;
    const other = (1 - pref) as 0 | 1;
    const minPref = pref === 0 ? min0 : min1;
    const minOther = other === 0 ? min0 : min1;

    let lane: 0 | 1;
    if (items[i].y >= minPref) lane = pref;
    else if (items[i].y >= minOther) lane = other;
    else lane = min0 <= min1 ? 0 : 1;

    const minY = lane === 0 ? min0 : min1;
    const cy = Math.max(half + pad, items[i].y, minY);
    laneLastCenter[lane] = cy;
    laneLastHalfH[lane] = half;
    laneIndices[lane].push(i);
    out[i] = { lane, cy };
  }

  for (const lane of [0, 1] as const) {
    const arr = laneIndices[lane];
    if (!arr.length) continue;
    const lastIdx = arr[arr.length - 1];
    const maxBot = plotHeight - h(lastIdx) / 2 - pad;
    if (out[lastIdx].cy > maxBot) {
      out[lastIdx].cy = maxBot;
      for (let m = arr.length - 2; m >= 0; m--) {
        const cur = arr[m];
        const below = arr[m + 1];
        const limit = out[below].cy - (h(cur) + h(below)) / 2 - gap;
        if (out[cur].cy > limit) out[cur].cy = limit;
      }
    }
    const firstIdx = arr[0];
    const minTop = h(firstIdx) / 2 + pad;
    if (out[firstIdx].cy < minTop) {
      out[firstIdx].cy = minTop;
      for (let m = 1; m < arr.length; m++) {
        const cur = arr[m];
        const above = arr[m - 1];
        const limit = out[above].cy + (h(cur) + h(above)) / 2 + gap;
        if (out[cur].cy < limit) out[cur].cy = limit;
      }
    }
  }

  return out;
}
