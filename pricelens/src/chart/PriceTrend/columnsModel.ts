// ============================================================
// 分列视图分组纯模型（2026-11-27 二轮「视图：对标 / 分列」）：把唯一选择草稿
// mains 的全部在册选择（逐卡 主品 → 对比，卡序保序、selKey 首次出现为准）按
// 分组依据切成若干列组，喂给 ColumnsView 逐组一张图。分组规则：
// · brand  = 型号事实品牌（brandOfModel），组序 = brandOrder（选择产品树序：我司
//   置顶 → 矩阵列序 → 型号数），label = 品牌显示名；
// · series = 选择产品树同一系列节点（产品树表的系列列，与树完全同
//   口径——不自造规则），组序 = 品牌序 × 树内系列序，label = `{品牌} {系列}`；
// · tier   = 现价落档（tierPrice 口径，currentPricesByGroup 批量裁定；组键
//   `${modelId}|${romram}` 空白归一匹配——选择里的配置原文与维表一致，归一仅防
//   手工编辑载荷），组序 = 档位从高到低，无现价归末组「暂无现价」，
//   label = tierLabelShort 式短标（UI 另附「按现价落档」提示）。
// 组内保持输入顺序；空 mains → []。无副作用、无 React；事实表索引按调用现算。
// ============================================================
import { dimProduct } from '../../data';
import { TIER_LABELS, tierBandsOf } from '../../dataModel/aggregate';
import { currentPricesByGroup, groupKeyOf } from '../../dataModel/tierPrice';
import type { CurrencyMode, Granularity, Industry, Series } from '../../dataModel/types';
import type { ColumnsGroupBy, ColumnsLayout, ColumnsView, MainProduct, ProductSelection } from '../../state/filtersTypes';
import { selKey } from '../../state/mainSelection';
import { brandOfModel, configTextOf, modelNameOf } from '../../components/ProductCascader/tree';
import { brandLabelOf } from '../../components/BrandMark';
import { formatPrice } from '../../theme/tokens';
import { bucketLatestWeekLabel, niceStep, tierLabelShort, type Bucket, type YScale } from './helpers';
import { seriesKeyMatches, seriesKeyOf } from './tableModel';

export interface ColumnGroup {
  key: string;
  label: string;
  /** 分组依据为品牌时的品牌键（BrandDot / brandColorOf 用）；series/tier 组跨品牌 = undefined */
  brand?: string;
  sels: ProductSelection[];
}

/** mains → 在册选择序列（卡序；卡内主品在前、对比随后；selKey 首次出现为准） */
export function selectionsOfMains(mains: readonly MainProduct[]): ProductSelection[] {
  const seen = new Set<string>();
  const out: ProductSelection[] = [];
  for (const card of mains) {
    for (const sel of [card.main, ...card.compares]) {
      if (!sel) continue;
      const k = selKey(sel);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(sel);
    }
  }
  return out;
}

const norm = (s: string): string => s.replace(/\s+/g, '');
const boardKeyOf = (sel: ProductSelection): string => groupKeyOf(sel.modelId, sel.romram);

/** 型号 → dimProduct 行（系列 / 档位解析用；同型号任意一行即可——系列按型号裁定） */
const rowByModel = new Map<string, (typeof dimProduct)[number]>();
function dimRowOfModel(modelId: string): (typeof dimProduct)[number] | undefined {
  if (!rowByModel.size) {
    for (const p of dimProduct) {
      if (!rowByModel.has(p.model_id)) rowByModel.set(p.model_id, p);
    }
  }
  return rowByModel.get(modelId);
}

/** 型号系列名（产品树表的系列列，与选择产品树同源） */
function seriesOfModelId(modelId: string): string {
  const row = dimRowOfModel(modelId);
  return row ? row.series : modelId;
}

/** 分列分组（纯函数）：mains 在册选择 → 按 groupBy 分柱，组序规则见文件头 */
export function columnsOf(
  mains: readonly MainProduct[],
  groupBy: ColumnsGroupBy,
  ctx: { industry: Industry; countryCode: string; brandOrder: readonly string[] },
): ColumnGroup[] {
  const sels = selectionsOfMains(mains);
  if (!sels.length) return [];
  const brandRank = new Map(ctx.brandOrder.map((b, i) => [b, i] as const));
  const rankOfBrand = (b: string): number => brandRank.get(b) ?? 999;

  if (groupBy === 'brand') {
    const groups = new Map<string, ProductSelection[]>();
    for (const sel of sels) {
      const b = brandOfModel(sel.modelId);
      const list = groups.get(b);
      if (list) list.push(sel);
      else groups.set(b, [sel]);
    }
    return [...groups.entries()]
      .sort((a, b) => rankOfBrand(a[0]) - rankOfBrand(b[0]) || a[0].localeCompare(b[0]))
      .map(([brand, list]) => ({ key: `brand|${brand}`, label: brandLabelOf(brand), brand, sels: list }));
  }

  if (groupBy === 'series') {
    // 组序 = 品牌序 × 树内系列序（localeCompare numeric，与 buildProductTree 内排序同口径）
    const groups = new Map<string, { brand: string; series: string; sels: ProductSelection[] }>();
    for (const sel of sels) {
      const brand = brandOfModel(sel.modelId);
      const series = seriesOfModelId(sel.modelId);
      const key = `${brand}|${series}`;
      const g = groups.get(key);
      if (g) g.sels.push(sel);
      else groups.set(key, { brand, series, sels: [sel] });
    }
    return [...groups.values()]
      .sort((a, b) =>
        rankOfBrand(a.brand) - rankOfBrand(b.brand)
        || a.series.localeCompare(b.series, undefined, { numeric: true })
        || a.brand.localeCompare(b.brand))
      .map((g) => ({
        key: `series|${g.brand}|${g.series}`,
        label: `${brandLabelOf(g.brand)} ${g.series}`,
        sels: g.sels,
      }));
  }

  // tier：现价落档（tierPrice 批量裁定）；无现价 → 末组「暂无现价」
  const byGroup = currentPricesByGroup(ctx.industry, ctx.countryCode);
  const tierRank = new Map(tierBandsOf(ctx.industry).map((b, i) => [b.code, i] as const));
  const groups = new Map<string, ProductSelection[]>();
  const noPrice: ProductSelection[] = [];
  for (const sel of sels) {
    const entry = byGroup.get(boardKeyOf(sel));
    const band = entry?.tier ?? null;
    if (band == null) {
      noPrice.push(sel);
      continue;
    }
    const list = groups.get(band);
    if (list) list.push(sel);
    else groups.set(band, [sel]);
  }
  const out: ColumnGroup[] = [...groups.entries()]
    .sort((a, b) => (tierRank.get(b[0]) ?? -1) - (tierRank.get(a[0]) ?? -1)) // 高档在前
    .map(([band, list]) => ({
      key: `tier|${band}`,
      label: tierLabelShort(TIER_LABELS[band] ?? band),
      sels: list,
    }));
  if (noPrice.length) out.push({ key: 'tier|none', label: '暂无现价', sels: noPrice });
  return out;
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

/** 分列实际生效的展示形态：只有「按品牌」认 placement，其余分组恒为趋势 */
export function effectiveColumnsLayout(c: Pick<ColumnsView, 'groupBy' | 'layout'>): ColumnsLayout {
  return c.groupBy === 'brand' && c.layout === 'placement' ? 'placement' : 'trend';
}

/** 摆位图轴域外扩比例（两端各 8%） */
export const PLACEMENT_DOMAIN_PAD = 0.08;
/** 摆位图绘图区最小高度（px）与单框估高（两行 + 内边距；折行时由渲染层实测覆盖） */
export const PLACEMENT_MIN_PLOT_H = 320;
export const PLACEMENT_BOX_EST_H = 44;
export const PLACEMENT_BOX_GAP = 6;

/** 摆位框第一行命名（集中一处，分支 1 统一药丸命名合入时只换这里）：
 *  品牌显示名（mute）+ 标准型号名（ink）+ 配置（非 `—` 时） */
export function placementLabelOf(sel: { modelId: string; romram: string }): { brand: string; model: string; config: string } {
  return {
    brand: brandLabelOf(brandOfModel(sel.modelId)),
    model: modelNameOf(sel.modelId),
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

/** 共享轴域：min/max 外扩 8%；单值 / 同值按值的 8% 外扩（值为 0 时 ±1） */
export function placementDomainOf(prices: readonly number[]): { min: number; max: number } | null {
  if (!prices.length) return null;
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  const span = hi - lo;
  const pad = span > 0 ? span * PLACEMENT_DOMAIN_PAD : Math.max(1, Math.abs(hi) * PLACEMENT_DOMAIN_PAD);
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
  const interval = niceStep((d.max - d.min) / 5);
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

/**
 * 摆位模型（纯函数）：panels × 时点 → 共享轴域 + 每图有价框 / 缺采列。
 * 价格取 primary 口径（折后价；只勾 RRP 时取 RRP，与 primaryPriceOf 同语义）。
 */
export function placementModelOf(
  panels: readonly PlacementPanelInput[],
  endBucket: string | null,
  currency: CurrencyMode,
  opts: {
    plotHeight?: number;
    priceTypes?: { discounted: boolean; rrp: boolean };
    /** 图例隐藏的系列 key：整条剔除（不进框、不进缺采列、不进轴域） */
    hidden?: ReadonlySet<string>;
    /** 第六轮 E11「按最近有价显示」：true = 该时点无价的产品按各自最近有价周的价格
     *  摆到图上（stale 标记，空心点 / 虚线区分、旁注周次），不强求拉齐时间 */
    placeMissingAtLastPrice?: boolean;
  } = {},
): PlacementModel {
  const useRrp = opts.priceTypes ? !opts.priceTypes.discounted : false;
  const priceOf = (pt: Series['points'][number] | undefined): number | null => (pt ? (useRrp ? pt.rrp : pt.price) : null);
  const raw = panels.map((p) => {
    const items: PlacementItem[] = [];
    for (const sel of p.sels) {
      const base = seriesKeyOf(sel);
      const matched = p.series.filter((s) => seriesKeyMatches(s.key, base));
      const label = placementLabelOf(sel);
      const brand = brandOfModel(sel.modelId);
      if (!matched.length) {
        items.push({
          selKey: selKey(sel), seriesKey: null, brand, isOwn: false, label,
          price: null, rrp: null, change: null, missing: true, lastPriced: null, y: null, yLabel: formatPrice(null, currency),
        });
        continue;
      }
      for (const s of matched) {
        if (opts.hidden?.has(s.key)) continue;
        const idx = endBucket == null ? -1 : s.points.findIndex((pt) => pt.bucketId === endBucket);
        const pt = idx >= 0 ? s.points[idx] : undefined;
        const price = priceOf(pt);
        // 上一有价桶 = 时点之前最近一个有价点（桶 id 字符串序 = 时间序）
        let prev: { bucketId: string; price: number } | null = null;
        if (endBucket != null) {
          for (let i = s.points.length - 1; i >= 0; i--) {
            if (s.points[i].bucketId >= endBucket) continue;
            const v = priceOf(s.points[i]);
            if (v != null) {
              prev = { bucketId: s.points[i].bucketId, price: v };
              break;
            }
          }
        }
        // 同一选择命中多条（融资期数变体）时型号名改用系列全名（去品牌前缀）以资区分
        const lbl = matched.length > 1
          ? { ...label, model: s.label.startsWith(`${s.brand} `) ? s.label.slice(s.brand.length + 1) : s.label, config: '' }
          : label;
        // 「按最近有价显示」（第六轮 E11）：该时点无价但有最近有价 → 按最近价摆位（stale）
        const stale = price == null && opts.placeMissingAtLastPrice === true && prev != null;
        items.push({
          selKey: selKey(sel),
          seriesKey: s.key,
          brand: s.brand || brand,
          isOwn: s.isOwn,
          label: lbl,
          price: stale ? prev!.price : price,
          rrp: pt?.rrp ?? null,
          change: price != null && prev != null && prev.price > 0 ? price / prev.price - 1 : null,
          missing: price == null && !stale,
          lastPriced: price == null ? prev : null,
          stale,
          staleWeek: stale ? prev!.bucketId : null,
          y: null,
          yLabel: formatPrice(stale ? prev!.price : price, currency),
        });
      }
    }
    return { key: p.key, items };
  });
  const prices = raw.flatMap((p) => p.items.filter((it) => it.price != null).map((it) => it.price!));
  const domain = placementDomainOf(prices);
  const maxItems = Math.max(0, ...raw.map((p) => p.items.filter((it) => !it.missing).length));
  const plotHeight = opts.plotHeight ?? placementPlotHeightOf(maxItems);
  return {
    domain,
    plotHeight,
    panels: raw.map((p) => {
      const priced = p.items
        .map((it, i) => ({ it, i }))
        .filter(({ it }) => it.price != null)
        .sort((a, b) => b.it.price! - a.it.price! || a.i - b.i)
        .map(({ it }) => ({ ...it, y: domain ? placementYOf(domain, plotHeight, it.price!) : null }));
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
