// ============================================================
// S1 简报纯净截图（自动剥离交互控件）、明细表快照提取与 W49 标题/注记派生
// ============================================================
import { currencyOfCountry, dimChannel, dimProduct, dimTime } from '../data';
import { defaultPlatformOf } from '../dataModel/aggregate';
import { productDisplayName } from '../dataModel/displayName';
import { scopeLabels } from '../dataModel/scope';
import type { CurrencyMode, Granularity, Series, SeriesPoint } from '../dataModel/types';
import type { FiltersState } from '../state/filtersTypes';
import { readPageViewState, VIEW_STATE_PREFIX } from '../state/usePageViewState';
import { effectiveColumnsLayout, endBucketOfRange } from '../chart/PriceTrend/columnsModel';
import { dedupeSpecText } from '../chart/PriceTrend/chartModel';
import {
  carriedPriceMapOf,
  curCodeOf,
  dataBucketRange,
  enumerateBuckets,
  moneyPlain,
  rangeBucketLabel,
} from '../chart/PriceTrend/helpers';
import { preferredSelectedProduct, selectedProductsOf } from '../chart/PriceTrend/selectedProducts';
import { bucketDateText, discountOf, fmtPct, type DetailBucket } from '../chart/PriceTrend/tableModel';
import type { PlacementBackfillEntry, TableGroup } from '../chart/PriceTrend/TrendTables';
import { brandLabelOf, fullModelName } from '../components/BrandMark';
import { brandOfModel, configTextOf, modelNameOf } from '../components/ProductCascader/tree';
import { groupDisplayName } from '../components/ProductPicker/groupSplit';
import { color } from '../theme/tokens';
import type {
  BriefingCaptureKind,
  BriefingFilterRecipe,
  BriefingTableSnapshot,
  BriefingViewTag,
  PlatformCompareBriefingMeta,
} from './types';

/** 格式化 W49 风格周/月/季标签 */
export function formatBriefingPeriodLabel(bucketId: string | undefined, granularity: Granularity): string {
  if (!bucketId) return '最新期';
  if (granularity === 'week') {
    const m = /^(\d{4})W?(\d{1,2})$/i.exec(bucketId);
    if (m) return `W${String(Number(m[2])).padStart(2, '0')}`;
  }
  if (granularity === 'month') {
    const m = /^(\d{4})(\d{2})$/.exec(bucketId);
    if (m) return `${m[1]}年${Number(m[2])}月`;
  }
  return bucketId;
}

/** 快照当前 sessionStorage 中的看板视图态（LPL3.view.*，排除管理台 admin.*） */
export function snapshotDashboardViewState(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  try {
    if (typeof sessionStorage === 'undefined') return out;
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const fullKey = sessionStorage.key(i);
      if (!fullKey || !fullKey.startsWith(VIEW_STATE_PREFIX)) continue;
      const shortKey = fullKey.slice(VIEW_STATE_PREFIX.length);
      if (!shortKey || shortKey.startsWith('admin.')) continue;
      const raw = sessionStorage.getItem(fullKey);
      if (raw == null) continue;
      try {
        out[shortKey] = JSON.parse(raw);
      } catch {
        /* 忽略损坏 JSON */
      }
    }
  } catch {
    /* 受限环境下静默返回空快照 */
  }
  return out;
}

/** 从当前看板筛选态提取完整可还原配方（含 sessionStorage 视图设置快照） */
export function buildFilterRecipe(
  state: FiltersState,
  mergeView: boolean,
  priceSubview: 'products' | 'platforms',
): BriefingFilterRecipe {
  return {
    countryCode: state.countryCode,
    industry: state.industry,
    mains: state.mains.map((c) => ({
      ...c,
      main: c.main ? { ...c.main, skuIds: [...c.main.skuIds] } : null,
      compares: c.compares.map((x) => ({ ...x, skuIds: [...x.skuIds] })),
      ...(c.compareSources ? { compareSources: { ...c.compareSources } } : {}),
      ...(c.excluded ? { excluded: [...c.excluded] } : {}),
    })),
    pickerMode: state.pickerMode,
    viewMode: state.viewMode,
    columns: {
      ...state.columns,
      ...(state.columns.baselineByGroup ? { baselineByGroup: { ...state.columns.baselineByGroup } } : {}),
    },
    mergeView,
    priceSubview,
    platform: state.platform
      ? {
          platforms: [...state.platform.platforms],
          shopIds: [...state.platform.shopIds],
          ...(state.platform.seller !== undefined ? { seller: state.platform.seller } : {}),
          ...(state.platform.types ? { types: [...state.platform.types] } : {}),
        }
      : null,
    granularity: state.granularity,
    adaptive: state.adaptive,
    rangeStart: state.rangeStart,
    rangeEnd: state.rangeEnd,
    currency: state.currency,
    priceTypes: { ...state.priceTypes },
    agg: state.agg,
    viewState: snapshotDashboardViewState(),
  };
}

/** 合并多面板时间窗口桶（时间同步关闭时各组可能带独立 g.buckets，按时间序归并去重） */
export function resolveEffectiveBuckets(
  groups: readonly TableGroup[] | undefined,
  buckets: readonly DetailBucket[],
): DetailBucket[] {
  const hasGroupBuckets = Boolean(groups?.some((g) => g.buckets && g.buckets.length > 0));
  if (!hasGroupBuckets || !groups || groups.length === 0) {
    return [...buckets];
  }
  const byId = new Map<string, DetailBucket>();
  for (const g of groups) {
    const src = g.buckets && g.buckets.length > 0 ? g.buckets : buckets;
    for (const b of src) {
      if (!byId.has(b.id)) byId.set(b.id, b);
    }
  }
  const normKey = (id: string): string => {
    const m = /^(\d{4})W(\d{1,2})$/i.exec(id);
    return m ? `${m[1]}${String(Number(m[2])).padStart(2, '0')}` : id;
  };
  return [...byId.values()].sort((a, b) => normKey(a.id).localeCompare(normKey(b.id)));
}

/** 从 DetailBucket.xLabel 或 dimTime 中提取周三 MM-DD 日期（兼容纯 MM-DD 与带前缀格式） */
function extractWeekDate(bucketId: string | undefined, xLabel: string | undefined): string {
  if (xLabel) {
    const m = /(\d{2}-\d{2})/.exec(xLabel);
    if (m) return m[1];
  }
  if (bucketId) {
    const norm = bucketId.replace(/W/i, '');
    const hit = dimTime.find((t) => t.week_id === norm);
    if (hit?.week_wed_date && hit.week_wed_date.length >= 10) return hit.week_wed_date.slice(5, 10);
  }
  return '';
}

/** 格式化单期完整时间标签（含周次日期，如 2026W49（12-02） / 2026年12月 / 2026Q4） */
function formatSinglePeriodFull(
  bucketId: string | undefined,
  xLabel: string | undefined,
  granularity: Granularity,
): string {
  if (!bucketId) return '';
  if (granularity === 'week') {
    const m = /^(\d{4})W?(\d{1,2})$/i.exec(bucketId);
    const code = m ? `${m[1]}W${String(Number(m[2])).padStart(2, '0')}` : bucketId;
    const dt = extractWeekDate(bucketId, xLabel);
    return dt ? `${code}（${dt}）` : code;
  }
  if (granularity === 'month') {
    const m = /^(\d{4})(\d{2})$/.exec(bucketId);
    return m ? `${m[1]}年${Number(m[2])}月` : bucketId;
  }
  return bucketId;
}

/** 生成用于 PPT 幻灯片展示的完整价格时间口径（摆位 = 单期含日期；走势/表 = 起止区间含日期） */
export function formatBriefingPricePeriod(params: {
  buckets: readonly DetailBucket[];
  rangeStart: string;
  rangeEnd: string;
  granularity: Granularity;
  singlePoint: boolean;
}): string {
  const { buckets, rangeStart, rangeEnd, granularity, singlePoint } = params;
  const firstB = buckets.length > 0 ? buckets[0] : undefined;
  const lastB = buckets.length > 0 ? buckets[buckets.length - 1] : undefined;
  const endId = lastB?.id || rangeEnd;
  if (singlePoint) {
    return formatSinglePeriodFull(endId, lastB?.xLabel, granularity) || formatBriefingPeriodLabel(endId, granularity);
  }
  const startId = firstB?.id || rangeStart || endId;
  if (!startId || startId === endId) {
    return formatSinglePeriodFull(endId, lastB?.xLabel, granularity) || formatBriefingPeriodLabel(endId, granularity);
  }
  if (granularity === 'week') {
    const fmtW = (id: string): string => {
      const m = /^(\d{4})W?(\d{1,2})$/i.exec(id);
      return m ? `${m[1]}W${String(Number(m[2])).padStart(2, '0')}` : id;
    };
    const d1 = extractWeekDate(startId, firstB?.xLabel);
    const d2 = extractWeekDate(endId, lastB?.xLabel);
    const rangeStr = `${fmtW(startId)} – ${fmtW(endId)}`;
    return d1 && d2 ? `${rangeStr}（${d1} 至 ${d2}）` : rangeStr;
  }
  const sFull = formatSinglePeriodFull(startId, firstB?.xLabel, granularity);
  const eFull = formatSinglePeriodFull(endId, lastB?.xLabel, granularity);
  return `${sFull} – ${eFull}`;
}

/** 计算摆位模式当前激活的单时点桶（与 ColumnsView.endBucket 同源，不受陈旧趋势窗口干扰） */
function resolvePlacementEndBucket(
  state: FiltersState,
  fallbackBuckets: readonly DetailBucket[],
): { id: string; xLabel?: string } {
  const [dataStart, dataEnd] = dataBucketRange(state.granularity);
  const allBuckets = enumerateBuckets(state.granularity, dataStart, dataEnd);
  const pool = allBuckets.length > 0 ? allBuckets : fallbackBuckets;
  const endId = endBucketOfRange(pool, state.rangeStart, state.rangeEnd) || state.rangeEnd;
  const hit = pool.find((b) => b.id === endId);
  return { id: endId, xLabel: hit?.xLabel };
}

function formatPickedProductLabel(pick: { modelId?: unknown; romram?: unknown; skuIds?: unknown } | null | undefined): string {
  if (!pick || typeof pick.modelId !== 'string' || !pick.modelId) return '';
  const modelId = pick.modelId;
  const rawRom = typeof pick.romram === 'string' ? pick.romram : '';
  const cleanRom = rawRom.replace(/\s+/g, '');
  const skuIds = Array.isArray(pick.skuIds) ? pick.skuIds.filter((x): x is string => typeof x === 'string') : [];
  const hit =
    dimProduct.find((p) => p.model_id === modelId && p.romram.replace(/\s+/g, '') === cleanRom)
    ?? (skuIds.length > 0 ? dimProduct.find((p) => skuIds.includes(p.sku_id)) : undefined)
    ?? dimProduct.find((p) => p.model_id === modelId);
  const baseName = hit
    ? (productDisplayName(hit) !== hit.model_name ? productDisplayName(hit) : fullModelName(hit.brand, hit.model_name))
    : fullModelName(brandOfModel(modelId), modelNameOf(modelId));
  const cfg = configTextOf(hit?.romram ?? rawRom) || configTextOf(rawRom);
  return [baseName, cfg].filter(Boolean).join(' ').trim();
}

function readPersistedPlatformCompareRaw(): unknown {
  const fromSession = readPageViewState<unknown>('dashboard.platformCompare', () => null);
  if (fromSession && typeof fromSession === 'object') return fromSession;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(`${VIEW_STATE_PREFIX}dashboard.platformCompare`);
      if (raw) return JSON.parse(raw) as unknown;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function resolvePlatformCompareBriefingMeta(
  state: FiltersState,
  explicit?: PlatformCompareBriefingMeta,
): { productLabel: string; platforms: string[] } {
  let productLabel = explicit?.productLabel?.trim() ?? '';
  let platforms = explicit?.platforms
    ? [...new Set(explicit.platforms.map((p) => String(p).trim()).filter(Boolean))]
    : [];

  if (!productLabel || platforms.length === 0) {
    const raw = readPersistedPlatformCompareRaw();
    if (raw && typeof raw === 'object') {
      const top = raw as Record<string, unknown>;
      const scopedCandidate =
        !('shops' in top) && !('platforms' in top) && !('picked' in top) && !('productLabel' in top)
        && typeof top[state.countryCode] === 'object' && top[state.countryCode] !== null
          ? (top[state.countryCode] as Record<string, unknown>)
          : top;
      const ccField = typeof scopedCandidate.cc === 'string'
        ? scopedCandidate.cc
        : typeof scopedCandidate.countryCode === 'string'
          ? scopedCandidate.countryCode
          : null;
      if (!ccField || ccField === state.countryCode) {
        if (!productLabel) {
          if (typeof scopedCandidate.productLabel === 'string' && scopedCandidate.productLabel.trim()) {
            productLabel = scopedCandidate.productLabel.trim();
          } else {
            const pickObj = (scopedCandidate.picked ?? scopedCandidate.product) as
              | { modelId?: unknown; romram?: unknown; skuIds?: unknown }
              | null
              | undefined;
            productLabel = formatPickedProductLabel(pickObj);
          }
        }
        if (platforms.length === 0) {
          if (Array.isArray(scopedCandidate.platforms)) {
            platforms = [
              ...new Set(
                scopedCandidate.platforms
                  .filter((p): p is string => typeof p === 'string')
                  .map((p) => p.trim())
                  .filter(Boolean),
              ),
            ];
          } else if (Array.isArray(scopedCandidate.shops)) {
            const hiddenSet = new Set<string>(
              Array.isArray(scopedCandidate.hiddenIds)
                ? scopedCandidate.hiddenIds.filter((x): x is string => typeof x === 'string')
                : [],
            );
            const rawShops = scopedCandidate.shops as unknown[];
            const visibleNames: string[] = [];
            const allNames: string[] = [];
            for (const sh of rawShops) {
              if (typeof sh === 'string' && sh.trim()) {
                allNames.push(sh.trim());
                if (!hiddenSet.has(sh) && !hiddenSet.has(`pf:${sh.trim()}`)) visibleNames.push(sh.trim());
              } else if (typeof sh === 'object' && sh !== null) {
                const rec = sh as { id?: unknown; platform?: unknown };
                const pf = typeof rec.platform === 'string' ? rec.platform.trim() : '';
                if (!pf) continue;
                allNames.push(pf);
                const id = typeof rec.id === 'string' ? rec.id : `pf:${pf}`;
                if (!hiddenSet.has(id)) visibleNames.push(pf);
              }
            }
            const chosen = visibleNames.length > 0 ? visibleNames : allNames;
            platforms = [...new Set(chosen)];
          }
        }
      }
    }
  }

  if (!productLabel) {
    const options = selectedProductsOf(state.mains);
    const preferred = preferredSelectedProduct(state.mains, options);
    productLabel = formatPickedProductLabel(preferred);
  }
  if (platforms.length === 0) {
    platforms = [
      ...new Set(
        dimChannel
          .filter((c) => c.country_code === state.countryCode && c.platform)
          .map((c) => c.platform.trim())
          .filter(Boolean),
      ),
    ];
  }
  return { productLabel, platforms };
}

/** 按 W49 参考 PPTX 规范自动生成页面标题、电渠注记、周次、完整价格周期、币种与视图标签 */
export function deriveBriefingMeta(params: {
  state: FiltersState;
  mergeView: boolean;
  priceSubview: 'products' | 'platforms';
  buckets: readonly DetailBucket[];
  groups?: readonly TableGroup[];
  captureKind: BriefingCaptureKind;
  platformCompareMeta?: PlatformCompareBriefingMeta;
}): {
  countryCode: string;
  countryName: string;
  industryLabel: string;
  channelLabel: string;
  weekLabel: string;
  periodLabel: string;
  currencyLabel: string;
  viewTag: BriefingViewTag;
  title: string;
  footnote: string;
} {
  const { state, mergeView, priceSubview, buckets, groups, captureKind, platformCompareMeta } = params;
  const labels = scopeLabels({ countryCode: state.countryCode, industry: state.industry });
  const columnsMode = state.viewMode === 'columns' && !mergeView;
  const isPlacement = columnsMode && effectiveColumnsLayout(state.columns) === 'placement';
  const isPlatformCompare = priceSubview === 'platforms';

  const viewTag: BriefingViewTag =
    isPlatformCompare
      ? '多平台对比'
      : isPlacement
        ? state.columns.placementMode === 'exact'
          ? '价格摆位 · 精确'
          : '价格摆位 · 列表'
        : columnsMode
          ? '品牌组走势'
          : mergeView
            ? '合并单图'
            : '产品组走势';

  const pcMeta = isPlatformCompare ? resolvePlatformCompareBriefingMeta(state, platformCompareMeta) : null;

  // 电渠名：多平台对比使用实际对比的多平台列表（忽略被禁用的顶部单平台 state.platform）；其余优先用户显式选中的平台，其次国家默认主平台
  const explicitPlatforms = state.platform?.platforms?.length
    ? [...new Set(state.platform.platforms)]
    : state.platform?.shopIds?.length
      ? [...new Set(state.platform.shopIds.map((id) => id.split(':')[1]).filter(Boolean))]
      : [];
  const defaultPlat = defaultPlatformOf(state.countryCode);
  const channelLabel = isPlatformCompare
    ? (pcMeta && pcMeta.platforms.length > 0 ? pcMeta.platforms.join('、') : (defaultPlat || '官方监测'))
    : explicitPlatforms.length > 0
      ? explicitPlatforms.slice(0, 2).join('/')
      : defaultPlat || '官方监测';

  const effectiveBuckets = resolveEffectiveBuckets(groups, buckets);
  const placementPoint = isPlacement ? resolvePlacementEndBucket(state, effectiveBuckets) : null;

  const latestBucketId = placementPoint
    ? placementPoint.id
    : (effectiveBuckets.length > 0 ? effectiveBuckets[effectiveBuckets.length - 1].id : state.rangeEnd);

  const weekLabel = formatBriefingPeriodLabel(latestBucketId, state.granularity);

  const periodLabel = isPlacement && placementPoint
    ? formatBriefingPricePeriod({
        buckets: placementPoint.id
          ? [{ id: placementPoint.id, xLabel: placementPoint.xLabel ?? '', anchorDate: '' }]
          : [],
        rangeStart: placementPoint.id,
        rangeEnd: placementPoint.id,
        granularity: state.granularity,
        singlePoint: true,
      })
    : formatBriefingPricePeriod({
        buckets: effectiveBuckets,
        rangeStart: state.rangeStart,
        rangeEnd: state.rangeEnd,
        granularity: state.granularity,
        singlePoint: false,
      });

  const localCurrency = currencyOfCountry(state.countryCode);
  const currencyLabel =
    isPlacement && state.columns.dualCurrency && localCurrency !== 'USD'
      ? 'USD/本币'
      : state.currency === 'usd'
        ? 'USD'
        : localCurrency;

  let summary = '';
  if (captureKind === 'table') {
    summary = isPlatformCompare && pcMeta?.productLabel
      ? `${pcMeta.productLabel} 多平台价格明细`
      : isPlacement
        ? '价格摆位明细'
        : '价格明细';
  } else if (isPlatformCompare) {
    summary = pcMeta?.productLabel ? `${pcMeta.productLabel} 多平台价格对比` : '多平台价格对比';
  } else if (isPlacement) {
    summary = state.columns.placementMode === 'exact' ? '价格摆位（精确）' : '价格摆位';
  } else if (columnsMode) {
    summary = '分品牌走势';
  } else if (mergeView) {
    summary = '综合价格走势';
  } else {
    const names = [...new Set(state.mains.map((c) => groupDisplayName(c)).filter(Boolean))];
    if (names.length === 0) summary = '产品组走势';
    else if (names.length <= 2) summary = names.join('、');
    else summary = `${names[0]} 等 ${names.length} 组`;
  }

  const footnote = isPlatformCompare
    ? `注：数据来源于${labels.country} ${channelLabel} 电渠 ${periodLabel} 数据`
    : `注：数据来源于${labels.country}${channelLabel}电渠 · ${periodLabel}`;

  return {
    countryCode: state.countryCode,
    countryName: labels.country,
    industryLabel: labels.industry,
    channelLabel,
    weekLabel,
    periodLabel,
    currencyLabel,
    viewTag,
    title: `${labels.country}${labels.industry}价格监测——${summary}`,
    footnote,
  };
}

/** 将当前可见窗口明细提取为原生 PPTX 可编辑表格快照（趋势态保留最近 7 个时间列；摆位态输出单时点快照表） */
export function extractBriefingTableSnapshot(params: {
  groups: readonly TableGroup[];
  buckets: readonly DetailBucket[];
  currency: CurrencyMode;
  countryCode?: string;
  granularity: Granularity;
  priceTypes: { discounted: boolean; rrp: boolean };
  carrySingleGap: boolean;
  hiddenSeriesKeys?: Iterable<string>;
  maxCols?: number;
  placementSnapshot?: boolean;
  highlightBucketIds?: readonly string[];
}): BriefingTableSnapshot | undefined {
  const {
    groups,
    buckets,
    currency,
    countryCode,
    granularity,
    priceTypes,
    carrySingleGap,
    hiddenSeriesKeys,
    maxCols = 7,
    placementSnapshot = false,
    highlightBucketIds,
  } = params;
  const effectiveBuckets = resolveEffectiveBuckets(groups, buckets);
  if (!groups.length || !effectiveBuckets.length) return undefined;

  const hiddenSet = new Set<string>(
    hiddenSeriesKeys ?? readPageViewState<string[]>('dashboard.hiddenSeriesKeys', () => []),
  );

  const curCode = currency === 'usd'
    ? 'USD'
    : (countryCode ? currencyOfCountry(countryCode) : curCodeOf(currency));

  const specDisplayOf = (s: Series): { name: string; spec: string } => {
    const sep = s.key.indexOf('__');
    const modelId = sep >= 0 ? s.key.slice(0, sep) : s.key;
    const rawRom = sep >= 0 ? s.key.slice(sep + 2) : '';
    const rom = rawRom.replace(/__sku:.*$/, '');
    const hit = dimProduct.find((p) => p.model_id === modelId && p.romram.replace(/\s+/g, '') === rom)
      ?? (s.skuIds?.length ? dimProduct.find((p) => s.skuIds.includes(p.sku_id)) : undefined);
    if (!hit) return { name: dedupeSpecText(s.label), spec: configTextOf(rom) };
    const disp = productDisplayName(hit);
    const name = disp !== hit.model_name ? disp : fullModelName(s.brand, hit.model_name);
    return { name, spec: configTextOf(hit.romram) || configTextOf(rom) };
  };

  if (placementSnapshot) {
    const hi = highlightBucketIds?.[0];
    const targetBucket =
      (hi ? effectiveBuckets.find((b) => b.id === hi) : undefined)
      ?? effectiveBuckets[effectiveBuckets.length - 1];
    if (!targetBucket) return undefined;

    const rrpOnly = !priceTypes.discounted && priceTypes.rrp;
    interface PlacementSnapItem {
      brandOrder: number;
      seriesOrder: number;
      brandLabel: string;
      name: string;
      spec: string;
      effectivePrice: number | null;
      effectiveRrp: number | null;
      isBackfill: boolean;
      backfillWeekId: string | null;
      isMissing: boolean;
      sortPrice: number | null;
    }

    const seen = new Set<string>();
    const items: PlacementSnapItem[] = [];
    let seq = 0;

    groups.forEach((g, brandOrder) => {
      for (const s of g.series) {
        if (hiddenSet.has(s.key)) continue;
        const skuPart = s.skuIds?.length
          ? [...s.skuIds].sort().join('+')
          : ((s as Series & { skuId?: string }).skuId ?? '');
        const dedupeKey = `${s.key}__${skuPart}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        const pt = s.points.find((p) => p.bucketId === targetBucket.id);
        const rawBf: PlacementBackfillEntry | undefined = g.placementBackfill?.[s.key];
        const bf =
          rawBf && (rawBf.targetBucketId == null || rawBf.targetBucketId === targetBucket.id)
            ? rawBf
            : undefined;

        let isBackfill = false;
        let effectivePrice: number | null = null;
        let effectiveRrp: number | null = null;
        if (rrpOnly) {
          isBackfill = pt?.rrp == null && bf != null;
          effectiveRrp = pt?.rrp ?? (isBackfill ? (bf?.rrp ?? bf?.point?.rrp ?? bf?.price ?? null) : null);
          effectivePrice = pt?.price ?? (isBackfill ? (bf?.point?.price ?? null) : null);
        } else {
          isBackfill = pt?.price == null && bf != null;
          effectivePrice = pt?.price ?? (isBackfill ? (bf?.price ?? null) : null);
          effectiveRrp = pt?.rrp ?? (isBackfill ? (bf?.rrp ?? bf?.point?.rrp ?? null) : null);
        }

        const sortPrice = rrpOnly ? effectiveRrp : effectivePrice;
        const { name, spec } = specDisplayOf(s);
        items.push({
          brandOrder,
          seriesOrder: seq++,
          brandLabel: g.label?.trim() || brandLabelOf(s.brand),
          name,
          spec: spec || '—',
          effectivePrice,
          effectiveRrp,
          isBackfill,
          backfillWeekId: isBackfill ? (bf?.weekId ?? null) : null,
          isMissing: sortPrice == null,
          sortPrice,
        });
      }
    });

    if (items.length === 0) return undefined;

    items.sort((a, b) => {
      if (a.isMissing !== b.isMissing) return a.isMissing ? 1 : -1;
      if (a.brandOrder !== b.brandOrder) return a.brandOrder - b.brandOrder;
      if (!a.isMissing && !b.isMissing && a.sortPrice != null && b.sortPrice != null && a.sortPrice !== b.sortPrice) {
        return b.sortPrice - a.sortPrice;
      }
      return a.seriesOrder - b.seriesOrder;
    });

    const headers = ['产品', '配置', '品牌', `折后价 (${curCode})`, `RRP (${curCode})`, '折扣率'];
    const rows = items.map((it) => {
      const bfTag = it.isBackfill && it.backfillWeekId
        ? ` (${rangeBucketLabel(granularity, it.backfillWeekId, false)})`
        : '';
      const priceText = it.effectivePrice != null
        ? `${moneyPlain(it.effectivePrice, currency)}${!rrpOnly ? bfTag : ''}`
        : '当期无价';
      const rrpText = it.effectiveRrp != null
        ? `${moneyPlain(it.effectiveRrp, currency)}${rrpOnly ? bfTag : ''}`
        : '—';
      const disc = discountOf({ price: it.effectivePrice, rrp: it.effectiveRrp });
      const discText = disc != null ? fmtPct(disc) : '—';
      return [it.name, it.spec, it.brandLabel, priceText, rrpText, discText];
    });

    const periodLabel = formatBriefingPricePeriod({
      buckets: [targetBucket],
      rangeStart: targetBucket.id,
      rangeEnd: targetBucket.id,
      granularity,
      singlePoint: true,
    });

    return {
      currencyCode: curCode,
      headers,
      rows,
      totalRows: rows.length,
      periodLabel,
    };
  }

  const slicedBuckets = effectiveBuckets.length > maxCols
    ? effectiveBuckets.slice(effectiveBuckets.length - maxCols)
    : effectiveBuckets;

  const bucketColLabel = (b: DetailBucket): string => {
    if (granularity === 'week') {
      const m = /^(\d{4})W?(\d{1,2})$/i.exec(b.id);
      const w = m ? `W${Number(m[2])}` : b.id;
      const dt = bucketDateText(granularity, b.xLabel);
      return dt ? `${w} (${dt})` : w;
    }
    return bucketDateText(granularity, b.xLabel) || b.id;
  };

  const headers = ['产品', '配置', `指标 (${curCode})`, ...slicedBuckets.map(bucketColLabel)];
  const rows: string[][] = [];

  const showRrp = priceTypes.rrp;
  const showDisc = priceTypes.discounted || !priceTypes.rrp;
  const carryOn = carrySingleGap && granularity === 'week';

  interface MergedTableSeriesEntry {
    name: string;
    spec: string;
    byBucket: Map<string, SeriesPoint>;
    carriedByBucket: Map<string, number>;
  }
  const mergedEntries: MergedTableSeriesEntry[] = [];
  const entryById = new Map<string, MergedTableSeriesEntry>();

  for (const g of groups) {
    for (const s of g.series) {
      if (hiddenSet.has(s.key)) continue;
      const skuPart = s.skuIds?.length
        ? [...s.skuIds].sort().join('+')
        : ((s as Series & { skuId?: string }).skuId ?? '');
      const seriesId = `${s.key}__${skuPart}`;
      let entry = entryById.get(seriesId);
      if (!entry) {
        const { name, spec } = specDisplayOf(s);
        entry = {
          name,
          spec,
          byBucket: new Map<string, SeriesPoint>(),
          carriedByBucket: new Map<string, number>(),
        };
        entryById.set(seriesId, entry);
        mergedEntries.push(entry);
      }
      // 读取每个面板切片前预计算的沿用映射（杜绝跨不连续面板拼接后再跑 carriedWeekIdxs 伪造沿用价，并完整保留窗口边缘沿用价）
      if (carryOn) {
        for (const [bid, held] of carriedPriceMapOf(s.points)) {
          if (!entry.carriedByBucket.has(bid)) {
            entry.carriedByBucket.set(bid, held);
          }
        }
      }
      for (const pt of s.points) {
        const cur = entry.byBucket.get(pt.bucketId);
        if (!cur) {
          entry.byBucket.set(pt.bucketId, pt);
        } else if ((cur.price == null && pt.price != null) || (cur.rrp == null && pt.rrp != null)) {
          entry.byBucket.set(pt.bucketId, {
            ...cur,
            ...(cur.price == null && pt.price != null ? pt : {}),
            price: cur.price ?? pt.price,
            rrp: cur.rrp ?? pt.rrp,
            missing: (cur.price ?? pt.price) == null,
          });
        }
      }
    }
  }

  for (const entry of mergedEntries) {
    const rowVals = (metric: 'rrp' | 'discounted'): string[] =>
      slicedBuckets.map((b) => {
        const pt = entry.byBucket.get(b.id);
        const raw = metric === 'rrp' ? pt?.rrp ?? null : pt?.price ?? null;
        if (raw != null) return moneyPlain(raw, currency);
        if (metric === 'discounted' && carryOn) {
          const held = entry.carriedByBucket.get(b.id);
          if (held != null) return `${moneyPlain(held, currency)}*`;
        }
        return '—';
      });

    if (showRrp) rows.push([entry.name, entry.spec, 'RRP', ...rowVals('rrp')]);
    if (showDisc) rows.push([entry.name, entry.spec, '折后价', ...rowVals('discounted')]);
  }

  if (rows.length === 0) return undefined;

  const periodLabel = formatBriefingPricePeriod({
    buckets: slicedBuckets,
    rangeStart: slicedBuckets[0].id,
    rangeEnd: slicedBuckets[slicedBuckets.length - 1].id,
    granularity,
    singlePoint: slicedBuckets.length === 1,
  });

  return {
    currencyCode: curCode,
    headers,
    rows,
    totalRows: rows.length,
    periodLabel,
  };
}

// ---------------- 纯净 DOM → 2× Retina PNG 截图 ----------------

export const INLINED_STYLE_PROPS = [
  'display', 'position', 'top', 'right', 'bottom', 'left', 'inset',
  'flex', 'flex-grow', 'flex-shrink', 'flex-basis', 'flex-direction', 'flex-wrap', 'align-items', 'justify-content', 'align-self',
  'grid-template-columns', 'grid-template-rows', 'grid-auto-flow', 'grid-auto-columns', 'grid-auto-rows',
  'gap', 'row-gap', 'column-gap',
  'width', 'min-width', 'max-width', 'height', 'min-height', 'max-height',
  'margin', 'padding', 'box-sizing', 'overflow', 'overflow-x', 'overflow-y',
  'background', 'background-color', 'background-image',
  'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant-numeric',
  'line-height', 'letter-spacing', 'text-align', 'text-decoration', 'text-overflow', 'text-shadow',
  'vertical-align', 'white-space', 'word-break', 'overflow-wrap',
  '-webkit-box-orient', '-webkit-line-clamp',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius',
  'box-shadow', 'opacity', 'visibility', 'z-index', 'transform', 'transform-origin',
  'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'clip-path',
] as const;

let cachedEmbeddedFontCssPromise: Promise<string> | null = null;

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/** 将同源已加载的 Inter Variable @font-face（woff2）一次性转为 data URI 嵌入 SVG，
 *  避免 data:image/svg+xml 沙盒拒载外部字体导致字体回退变宽、折行截字。 */
async function getEmbeddedFontStyleCss(): Promise<string> {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof fetch !== 'function') {
    return '';
  }
  if (cachedEmbeddedFontCssPromise) return cachedEmbeddedFontCssPromise;
  let hadFetchFailure = false;
  let task: Promise<string> | null = null;
  task = (async () => {
    try {
      const rules: string[] = [];
      const seenUrls = new Set<string>();
      for (const sheet of Array.from(document.styleSheets)) {
        let cssRules: CSSRuleList;
        try {
          cssRules = sheet.cssRules;
        } catch {
          continue;
        }
        const fontFaceType = typeof CSSRule !== 'undefined' ? CSSRule.FONT_FACE_RULE : 5;
        for (const rule of Array.from(cssRules)) {
          if (rule.type !== fontFaceType) continue;
          const text = rule.cssText;
          if (!/Inter Variable/i.test(text)) continue;
          const m = /url\((["']?)([^)"']+\.woff2[^)"']*)\1\)/i.exec(text);
          if (!m) continue;
          const rawUrl = m[2];
          if (/^data:/i.test(rawUrl)) {
            rules.push(text);
            continue;
          }
          let absUrl: string;
          try {
            absUrl = new URL(rawUrl, sheet.href || window.location.href).href;
          } catch {
            continue;
          }
          if (new URL(absUrl).origin !== window.location.origin) continue;
          if (seenUrls.has(absUrl)) continue;
          seenUrls.add(absUrl);
          try {
            const resp = await fetch(absUrl, { credentials: 'same-origin' });
            if (!resp.ok) {
              hadFetchFailure = true;
              continue;
            }
            const buf = await resp.arrayBuffer();
            const b64 = arrayBufferToBase64(buf);
            const inlined = text.replace(m[0], `url("data:font/woff2;base64,${b64}")`);
            rules.push(inlined);
          } catch {
            hadFetchFailure = true;
            /* 单片字体读取失败时静默降级 */
          }
        }
      }
      return rules.join('\n');
    } catch {
      hadFetchFailure = true;
      return '';
    }
  })().then((css) => {
    if (!css && hadFetchFailure && cachedEmbeddedFontCssPromise === task) {
      cachedEmbeddedFontCssPromise = null;
    }
    return css;
  });
  cachedEmbeddedFontCssPromise = task;
  return task;
}

const URL_REF_STYLE_PROPS = new Set<string>(['fill', 'stroke', 'clip-path']);
const LAYOUT_WRAPPER_PROPS = [
  'display', 'flex-direction', 'flex-wrap', 'align-items', 'justify-content',
  'grid-template-columns', 'grid-template-rows', 'grid-auto-flow', 'grid-auto-columns', 'grid-auto-rows',
  'gap', 'row-gap', 'column-gap',
] as const;

function hasLocalUrlRef(el: Element, prop: string): string | null {
  if (!URL_REF_STYLE_PROPS.has(prop)) return null;
  const attr = el.getAttribute(prop)?.trim();
  if (attr && attr.startsWith('url(#')) return '__KEEP_ATTR__';
  const inlineVal = (el as HTMLElement | SVGElement).style?.getPropertyValue?.(prop)?.trim();
  if (inlineVal && inlineVal.startsWith('url(#')) return inlineVal;
  return null;
}

/** 归并纵向 [y0, y1] 区间并求和：多张横向并排卡片同高剥离控件（如底部 timeTrackSlot）只扣减一次高度，杜绝 N 倍误裁 */
function mergeVerticalIntervalsHeight(intervals: readonly [number, number][]): number {
  const valid = intervals
    .filter(([y0, y1]) => Number.isFinite(y0) && Number.isFinite(y1) && y1 > y0)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (valid.length === 0) return 0;
  let total = 0;
  let [curStart, curEnd] = valid[0];
  for (let i = 1; i < valid.length; i += 1) {
    const [s, e] = valid[i];
    if (s <= curEnd) {
      curEnd = Math.max(curEnd, e);
    } else {
      total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  total += curEnd - curStart;
  return total;
}

function collectRemovedVerticalIntervals(
  nodes: readonly Element[],
  container: Element,
  viewportBox: { left: number; right: number; width: number },
): { mergedHeight: number; fallbackSum: number; count: number } {
  const intervals: [number, number][] = [];
  let fallbackSum = 0;
  let count = 0;
  for (const el of nodes) {
    if (el === container || !container.contains(el)) continue;
    if (el.getAttribute('data-export-hide') !== 'true') continue;
    const parentInContainer = el.parentElement && container.contains(el.parentElement) ? el.parentElement : null;
    if (parentInContainer?.closest('[data-export-hide="true"]')) continue;

    const r = el.getBoundingClientRect();
    const rLeft = Number.isFinite(r.left) ? r.left : 0;
    const rWidth = Number.isFinite(r.width) ? r.width : 0;
    const rRight = Number.isFinite(r.right) && r.right !== 0 ? r.right : rLeft + rWidth;
    if (
      viewportBox.width > 0
      && rWidth > 0
      && !(rRight > viewportBox.left + 1 && rLeft < viewportBox.right - 1)
    ) {
      continue;
    }

    count += 1;
    const cs = window.getComputedStyle(el);
    const mt = parseFloat(cs.marginTop || '0') || 0;
    const mb = parseFloat(cs.marginBottom || '0') || 0;
    const rHeight = Number.isFinite(r.height) ? r.height : 0;
    if (rHeight > 0) {
      const rTop = Number.isFinite(r.top) ? r.top : 0;
      const rBottom = Number.isFinite(r.bottom) && r.bottom !== 0 ? r.bottom : rTop + rHeight;
      intervals.push([rTop - mt, rBottom + mb]);
    } else if (mt + mb > 0) {
      fallbackSum += mt + mb;
    }
  }
  return {
    mergedHeight: mergeVerticalIntervalsHeight(intervals),
    fallbackSum,
    count,
  };
}

/** 构造已剥离交互控件、修正滚动偏移与动画残影的洁净克隆节点（同时供单测断言 DOM 结构） */
export function prepareCleanCaptureClone(
  root: HTMLElement,
  rect: Pick<DOMRect, 'width' | 'height'> = root.getBoundingClientRect(),
): { clone: HTMLElement; width: number; height: number } {
  const clone = root.cloneNode(true) as HTMLElement;
  const origNodes: Element[] = [root, ...Array.from(root.querySelectorAll('*'))];
  const cloneNodes: Element[] = [clone, ...Array.from(clone.querySelectorAll('*'))];

  const toRemove: Element[] = [];
  const splitScrollers: { orig: HTMLElement; target: HTMLElement }[] = [];
  const scrollShifts: {
    orig: HTMLElement;
    target: HTMLElement;
    scrollLeft: number;
    scrollTop: number;
    scrollWidth: number;
    clientWidth: number;
  }[] = [];

  const liveRootBox = root.getBoundingClientRect();
  const rootClipLeft = 'left' in rect && typeof (rect as DOMRect).left === 'number'
    ? (rect as DOMRect).left
    : (Number.isFinite(liveRootBox.left) ? liveRootBox.left : 0);
  const rootClipWidth = Number.isFinite(liveRootBox.width) && liveRootBox.width > 0
    ? liveRootBox.width
    : (('left' in rect && 'right' in rect) ? rect.width : 0);
  const rootClipRight = 'right' in rect && typeof (rect as DOMRect).right === 'number' && (rect as DOMRect).right !== 0
    ? (rect as DOMRect).right
    : rootClipLeft + rootClipWidth;

  const isCanvasHorizontallyOffscreen = (canvasEl: HTMLCanvasElement, canvasRect: DOMRect): boolean => {
    const cWidth = Number.isFinite(canvasRect.width) ? canvasRect.width : 0;
    if (cWidth <= 0) return false;
    const cLeft = Number.isFinite(canvasRect.left) ? canvasRect.left : 0;
    const cRight = Number.isFinite(canvasRect.right) && canvasRect.right !== 0 ? canvasRect.right : cLeft + cWidth;
    if (rootClipWidth > 0 && (cRight <= rootClipLeft || cLeft >= rootClipRight)) {
      return true;
    }
    let anc = canvasEl.parentElement;
    while (anc && anc !== root && root.contains(anc)) {
      if (anc.scrollWidth > anc.clientWidth + 1 && anc.clientWidth > 0) {
        const ar = anc.getBoundingClientRect();
        const aW = Number.isFinite(ar.width) ? ar.width : 0;
        if (aW > 0) {
          const aL = Number.isFinite(ar.left) ? ar.left : 0;
          const aR = Number.isFinite(ar.right) && ar.right !== 0 ? ar.right : aL + aW;
          if (cRight <= aL || cLeft >= aR) return true;
        }
      }
      anc = anc.parentElement;
    }
    return false;
  };

  for (let i = 0; i < origNodes.length && i < cloneNodes.length; i += 1) {
    const orig = origNodes[i];
    const target = cloneNodes[i];

    if (orig.getAttribute('data-export-hide') === 'true') {
      toRemove.push(target);
      continue;
    }
    if (orig.closest('[data-export-hide="true"]')) {
      continue;
    }

    const hiddenByVisibility = Boolean(orig.closest('[data-export-hide="visibility"]'));

    if (orig instanceof HTMLCanvasElement && target instanceof HTMLCanvasElement) {
      try {
        const r = orig.getBoundingClientRect();
        const cs = window.getComputedStyle(orig);
        if (isCanvasHorizontallyOffscreen(orig, r)) {
          // 处于横向滚动视口之外的屏外 Canvas：跳过昂贵的 toDataURL 编码，仅保留同尺寸空占位盒维持布局几何
          const spacer = document.createElement('div');
          spacer.setAttribute('data-offscreen-canvas-skipped', 'true');
          spacer.style.width = `${r.width || orig.clientWidth}px`;
          spacer.style.height = `${r.height || orig.clientHeight}px`;
          spacer.style.display = 'block';
          spacer.style.position = cs.position;
          spacer.style.left = cs.left;
          spacer.style.top = cs.top;
          if (hiddenByVisibility) {
            spacer.style.visibility = 'hidden';
          }
          target.parentNode?.replaceChild(spacer, target);
          continue;
        }
        const img = document.createElement('img');
        img.src = orig.toDataURL('image/png');
        img.style.width = `${r.width || orig.clientWidth}px`;
        img.style.height = `${r.height || orig.clientHeight}px`;
        img.style.display = 'block';
        img.style.position = cs.position;
        img.style.left = cs.left;
        img.style.top = cs.top;
        if (hiddenByVisibility) {
          img.style.visibility = 'hidden';
        }
        target.parentNode?.replaceChild(img, target);
      } catch {
        /* ignore tainted canvas */
      }
      continue;
    }

    if (orig instanceof HTMLElement && target instanceof HTMLElement) {
      const cs = window.getComputedStyle(orig);
      const disp = cs.getPropertyValue('display');
      const pos = cs.getPropertyValue('position');
      const isWebkitBox = disp === '-webkit-box' || disp === '-webkit-inline-box';
      // 关键防截字保护（2026-12-14）：静态文本/弹性 <span> 与 -webkit-box 元素若原文未显式锁死 px 宽高，
      // 绝不把 getComputedStyle 算出的单行像素 width/height 固化到 SVG foreignObject——否则字体微差即导致换行后第二行被 height+overflow:hidden 切掉。
      const isAutoSizedTextNode =
        pos === 'static'
        && (orig.tagName === 'SPAN' || disp === 'inline' || isWebkitBox);
      const skipComputedWidth = isAutoSizedTextNode && !orig.style.width;
      const skipComputedHeight = isAutoSizedTextNode && !orig.style.height;
      let styleStr = '';
      for (const prop of INLINED_STYLE_PROPS) {
        if (prop === 'width' && skipComputedWidth) continue;
        if (prop === 'height' && skipComputedHeight) continue;
        if (isWebkitBox && (prop === 'display' || prop === '-webkit-box-orient' || prop === '-webkit-line-clamp' || prop === 'overflow' || prop === 'overflow-y')) {
          continue;
        }
        const urlRef = hasLocalUrlRef(orig, prop);
        if (urlRef === '__KEEP_ATTR__') continue;
        if (urlRef) {
          styleStr += `${prop}:${urlRef};`;
          continue;
        }
        const val = cs.getPropertyValue(prop);
        if (val) styleStr += `${prop}:${val};`;
      }
      if (isWebkitBox) {
        // Chromium SVG foreignObject 对 -webkit-box 有丢字/横排兼容缺陷，归一化为标准块级自动换行并解除高度硬裁切
        styleStr += 'display:block;height:auto;overflow:visible;';
      }
      if (orig.classList.contains('lpl-fade-in') || orig.classList.contains('lpl-fade-in-o')) {
        styleStr += 'opacity:1;transform:none;animation:none;';
      }
      if (orig.classList.contains('price-trend-split-scroll')) {
        splitScrollers.push({ orig, target });
      }
      if (orig.scrollLeft > 0 || orig.scrollTop > 0) {
        styleStr += 'overflow:hidden;overflow-x:hidden;overflow-y:hidden;';
        scrollShifts.push({
          orig,
          target,
          scrollLeft: orig.scrollLeft,
          scrollTop: orig.scrollTop,
          scrollWidth: orig.scrollWidth,
          clientWidth: orig.clientWidth,
        });
      }
      if (hiddenByVisibility) {
        styleStr += 'visibility:hidden;';
      }
      target.setAttribute('style', styleStr);
    } else if (orig instanceof SVGElement && target instanceof SVGElement) {
      const cs = window.getComputedStyle(orig);
      const svgProps = [
        'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'clip-path',
        'opacity', 'visibility', 'font-size', 'font-family', 'font-weight',
      ] as const;
      let styleStr = target.getAttribute('style') ?? '';
      if (styleStr && !styleStr.trim().endsWith(';')) {
        styleStr += ';';
      }
      for (const prop of svgProps) {
        const urlRef = hasLocalUrlRef(orig, prop);
        if (urlRef === '__KEEP_ATTR__') continue;
        if (urlRef) {
          styleStr += `${prop}:${urlRef};`;
          continue;
        }
        const val = cs.getPropertyValue(prop);
        if (val) styleStr += `${prop}:${val};`;
      }
      if (orig.classList.contains('lpl-fade-in') || orig.classList.contains('lpl-fade-in-o')) {
        styleStr += 'opacity:1;transform:none;animation:none;';
      }
      if (hiddenByVisibility) {
        styleStr += 'visibility:hidden;';
      }
      if (styleStr) target.setAttribute('style', styleStr);
    }
  }

  for (const el of toRemove) el.remove();

  // 横向/纵向分页滚动视口修正：包裹子节点并施加负向位移，使第 2 页面板（4–6）与左侧共享 Y 轴精确对位
  for (const { orig, target, scrollLeft, scrollTop, scrollWidth, clientWidth } of scrollShifts) {
    const cs = window.getComputedStyle(orig);
    const disp = cs.getPropertyValue('display');
    const isFlexOrGrid = disp.includes('flex') || disp.includes('grid');
    const wrap = document.createElement('div');
    let wrapStyle = '';

    if (isFlexOrGrid) {
      const origChildren = Array.from(orig.children).filter(
        (c): c is HTMLElement => c instanceof HTMLElement && c.getAttribute('data-export-hide') !== 'true',
      );
      const cloneChildren = Array.from(target.children).filter(
        (c): c is HTMLElement => c instanceof HTMLElement,
      );
      let lockedChildPixels = false;
      if (clientWidth > 0 && origChildren.length === cloneChildren.length) {
        for (let k = 0; k < origChildren.length; k += 1) {
          const cw = origChildren[k].getBoundingClientRect().width;
          if (cw > 0) {
            cloneChildren[k].style.width = `${cw}px`;
            cloneChildren[k].style.flex = '0 0 auto';
            lockedChildPixels = true;
          }
        }
      }
      for (const prop of LAYOUT_WRAPPER_PROPS) {
        if (prop === 'grid-auto-columns' && lockedChildPixels && cs.getPropertyValue(prop).includes('%')) {
          wrapStyle += 'grid-auto-columns:max-content;';
          continue;
        }
        const val = cs.getPropertyValue(prop);
        if (val) wrapStyle += `${prop}:${val};`;
      }
      target.style.display = 'block';
    }

    const dx = scrollLeft ? -scrollLeft : 0;
    const dy = scrollTop ? -scrollTop : 0;
    wrapStyle += `margin:0;padding:0;box-sizing:border-box;transform:translate(${dx}px, ${dy}px);width:${scrollWidth}px;`;
    wrap.setAttribute('style', wrapStyle);
    while (target.firstChild) {
      wrap.appendChild(target.firstChild);
    }
    target.appendChild(wrap);
  }

  // 同步收缩分图横向轨道（.price-trend-split-scroll）的显式实测高度，消除内部各卡底部 timeTrackSlot 剥离后的残留高度或截断
  for (const { orig, target } of splitScrollers) {
    const sr = orig.getBoundingClientRect();
    const sLeft = Number.isFinite(sr.left) ? sr.left : 0;
    const sWidth = Number.isFinite(sr.width) ? sr.width : 0;
    const sRight = Number.isFinite(sr.right) && sr.right !== 0 ? sr.right : sLeft + sWidth;
    const inside = collectRemovedVerticalIntervals(origNodes, orig, {
      left: sLeft,
      right: sRight,
      width: sWidth,
    });
    const deductInside = inside.mergedHeight > 0 ? inside.mergedHeight : inside.fallbackSum;
    if (deductInside > 0) {
      const curH = parseFloat(target.style.height || '');
      if (Number.isFinite(curH) && curH > deductInside) {
        target.style.height = `${Math.round(curH - deductInside)}px`;
      } else if (orig.scrollTop === 0) {
        target.style.height = 'auto';
      }
    } else if (inside.count > 0 && orig.scrollTop === 0) {
      const curH = parseFloat(target.style.height || '');
      if (!Number.isFinite(curH) || curH <= 0) {
        target.style.height = 'auto';
      }
    }
  }

  // 重新测算剥离顶层 ChartToolRow / SplitScrollBar / 并排卡片 timeTrackSlot 后的实际内容高度（按纵向区间归并去重）
  const liveRootRect = root.getBoundingClientRect();
  const rootLeft = 'left' in rect && typeof (rect as DOMRect).left === 'number'
    ? (rect as DOMRect).left
    : (Number.isFinite(liveRootRect.left) ? liveRootRect.left : 0);
  const rootWidth = Number.isFinite(liveRootRect.width) && liveRootRect.width > 0
    ? liveRootRect.width
    : (('left' in rect && 'right' in rect) ? rect.width : 0);
  const rootRight = 'right' in rect && typeof (rect as DOMRect).right === 'number' && (rect as DOMRect).right !== 0
    ? (rect as DOMRect).right
    : rootLeft + rootWidth;
  const rootRemoved = collectRemovedVerticalIntervals(origNodes, root, {
    left: rootLeft,
    right: rootRight,
    width: rootWidth,
  });
  const removedH = rootRemoved.mergedHeight > 0 ? rootRemoved.mergedHeight : rootRemoved.fallbackSum;

  const w = Math.max(320, Math.round(rect.width));
  const h = Math.max(220, Math.round(rect.height - removedH));
  clone.style.width = `${w}px`;
  clone.style.height = 'auto';
  clone.style.margin = '0';
  clone.style.background = color.canvas;
  clone.style.overflow = 'hidden';

  return { clone, width: w, height: h };
}

/** 构造 1×1 透明 PNG 或 Canvas2D 降级封面，保证任何环境（含 jsdom / CSP）都能稳定得到合法 PNG */
function makeFallbackPng(width: number, height: number, title: string): { dataUrl: string; width: number; height: number } {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    try {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = color.canvas;
        ctx.fillRect(0, 0, width, height);
        ctx.strokeStyle = color.hairline;
        ctx.lineWidth = 2;
        ctx.strokeRect(24, 24, width - 48, height - 48);
        ctx.fillStyle = color.ink;
        ctx.font = '600 24px "Microsoft YaHei", -apple-system, sans-serif';
        ctx.fillText(title || 'PriceAgent 图表快照', 48, 84);
        const url = canvas.toDataURL('image/png');
        if (url.startsWith('data:image/png')) return { dataUrl: url, width, height };
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch {
    /* jsdom 无 canvas 驱动时走固定合法 PNG */
  }
  // 1×1 合法纯白 PNG（供无图形环境单测稳定通过）
  return {
    dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC',
    width,
    height,
  };
}

/** 若主 SVG foreignObject 因跨域字体或样式失败，回退为合成页面内真实 ECharts Canvas */
function compositeLiveCanvases(root: HTMLElement, rootRect: DOMRect): { dataUrl: string; width: number; height: number } | null {
  const canvases = Array.from(root.querySelectorAll('canvas'));
  if (!canvases.length || rootRect.width <= 0 || rootRect.height <= 0) return null;
  try {
    const dpr = 2;
    const w = Math.round(rootRect.width);
    const h = Math.round(rootRect.height);
    const out = document.createElement('canvas');
    out.width = w * dpr;
    out.height = h * dpr;
    try {
      const ctx = out.getContext('2d');
      if (!ctx) return null;
      ctx.scale(dpr, dpr);
      ctx.fillStyle = color.canvas;
      ctx.fillRect(0, 0, w, h);
      let drew = 0;
      for (const c of canvases) {
        if (c.closest('[data-export-hide="true"]') || c.closest('[data-export-hide="visibility"]')) continue;
        const r = c.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        if (r.right <= rootRect.left || r.left >= rootRect.right) continue;
        ctx.drawImage(c, r.left - rootRect.left, r.top - rootRect.top, r.width, r.height);
        drew += 1;
      }
      if (drew === 0) return null;
      const url = out.toDataURL('image/png');
      return url.startsWith('data:image/png') ? { dataUrl: url, width: w, height: h } : null;
    } finally {
      out.width = 0;
      out.height = 0;
    }
  } catch {
    return null;
  }
}

/** 克隆并剥离所有 [data-export-hide] 控件后，将真实图表 DOM 渲染为 2× 高清白底 PNG */
export async function captureElementToPng(
  root: HTMLElement | null,
  fallbackTitle = 'PriceAgent',
): Promise<{ dataUrl: string; width: number; height: number }> {
  if (!root || typeof window === 'undefined') {
    return makeFallbackPng(1200, 620, fallbackTitle);
  }
  const rect = root.getBoundingClientRect();
  if (rect.width < 20 || rect.height < 20) {
    return makeFallbackPng(1200, 620, fallbackTitle);
  }

  try {
    const [fontCss, { clone, width: w, height: h }] = await Promise.all([
      getEmbeddedFontStyleCss(),
      Promise.resolve(prepareCleanCaptureClone(root, rect)),
    ]);

    const serializer = new XMLSerializer();
    const xhtml = serializer.serializeToString(clone);
    const safeFontCss = fontCss.replace(/]]>/g, ']]]]><![CDATA[>');
    const fontStyleTag = safeFontCss ? `<defs><style type="text/css"><![CDATA[${safeFontCss}]]></style></defs>` : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${fontStyleTag}<foreignObject x="0" y="0" width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;height:${h}px;background:${color.canvas};overflow:hidden;box-sizing:border-box;">${xhtml}</div></foreignObject></svg>`;
    const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

    const rendered = await new Promise<{ dataUrl: string; width: number; height: number } | null>((resolve) => {
      const img = new Image();
      let settled = false;
      const finish = (result: { dataUrl: string; width: number; height: number } | null, abortLoad = false): void => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
        if (abortLoad) {
          img.src = '';
        }
        resolve(result);
      };
      const timer = window.setTimeout(() => finish(null, true), 4000);
      img.onload = () => {
        if (settled) return;
        const dpr = 2;
        const out = document.createElement('canvas');
        try {
          out.width = w * dpr;
          out.height = h * dpr;
          const ctx = out.getContext('2d');
          if (!ctx) {
            finish(null);
            return;
          }
          ctx.scale(dpr, dpr);
          ctx.fillStyle = color.canvas;
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const png = out.toDataURL('image/png');
          finish(png.startsWith('data:image/png') ? { dataUrl: png, width: w, height: h } : null);
        } catch {
          finish(null);
        } finally {
          out.width = 0;
          out.height = 0;
        }
      };
      img.onerror = () => {
        finish(null);
      };
      img.src = svgDataUrl;
    });

    if (rendered) return rendered;
  } catch {
    /* 回退至 Canvas 合成 */
  }

  return compositeLiveCanvases(root, rect) ?? makeFallbackPng(Math.round(rect.width), Math.round(rect.height), fallbackTitle);
}
