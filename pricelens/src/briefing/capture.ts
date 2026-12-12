// ============================================================
// S1 简报纯净截图（自动剥离交互控件）、明细表快照提取与 W49 标题/注记派生
// ============================================================
import { dimProduct, dimTime } from '../data';
import { defaultPlatformOf } from '../dataModel/aggregate';
import { productDisplayName } from '../dataModel/displayName';
import { scopeLabels } from '../dataModel/scope';
import type { CurrencyMode, Granularity, Series } from '../dataModel/types';
import type { FiltersState } from '../state/filtersTypes';
import { effectiveColumnsLayout } from '../chart/PriceTrend/columnsModel';
import { dedupeSpecText } from '../chart/PriceTrend/chartModel';
import { carriedWeekIdxs, curCodeOf, moneyPlain } from '../chart/PriceTrend/helpers';
import { bucketDateText, type DetailBucket, type TableGroup } from '../chart/PriceTrend/tableModel';
import { fullModelName } from '../components/BrandMark';
import { configTextOf } from '../components/ProductCascader/tree';
import { groupDisplayName } from '../components/ProductPicker/groupSplit';
import type {
  BriefingCaptureKind,
  BriefingFilterRecipe,
  BriefingTableSnapshot,
  BriefingViewTag,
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

/** 从当前看板筛选态提取完整可还原配方 */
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
  };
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

/** 按 W49 参考 PPTX 规范自动生成页面标题、电渠注记、周次、完整价格周期、币种与视图标签 */
export function deriveBriefingMeta(params: {
  state: FiltersState;
  mergeView: boolean;
  priceSubview: 'products' | 'platforms';
  buckets: readonly DetailBucket[];
  captureKind: BriefingCaptureKind;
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
  const { state, mergeView, priceSubview, buckets, captureKind } = params;
  const labels = scopeLabels({ countryCode: state.countryCode, industry: state.industry });
  const columnsMode = state.viewMode === 'columns' && !mergeView;
  const isPlacement = columnsMode && effectiveColumnsLayout(state.columns) === 'placement';

  const viewTag: BriefingViewTag =
    priceSubview === 'platforms'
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

  // 电渠名：优先用户显式选中的平台，其次国家默认主平台
  const explicitPlatforms = state.platform?.platforms?.length
    ? [...new Set(state.platform.platforms)]
    : state.platform?.shopIds?.length
      ? [...new Set(state.platform.shopIds.map((id) => id.split(':')[1]).filter(Boolean))]
      : [];
  const defaultPlat = defaultPlatformOf(state.countryCode);
  const channelLabel = explicitPlatforms.length > 0
    ? explicitPlatforms.slice(0, 2).join('/')
    : defaultPlat || '官方监测';

  const latestBucketId = buckets.length > 0 ? buckets[buckets.length - 1].id : state.rangeEnd;
  const weekLabel = formatBriefingPeriodLabel(latestBucketId, state.granularity);
  const periodLabel = formatBriefingPricePeriod({
    buckets,
    rangeStart: state.rangeStart,
    rangeEnd: state.rangeEnd,
    granularity: state.granularity,
    singlePoint: isPlacement && captureKind !== 'table',
  });

  const currencyLabel =
    isPlacement && state.columns.dualCurrency
      ? 'USD/本币'
      : state.currency === 'usd'
        ? 'USD'
        : curCodeOf('local');

  let summary = '';
  if (captureKind === 'table') {
    summary = '价格明细';
  } else if (priceSubview === 'platforms') {
    summary = '多平台价格对比';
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
    footnote: `注：数据来源于${labels.country}${channelLabel}电渠 · ${periodLabel}`,
  };
}

/** 将当前可见窗口明细提取为原生 PPTX 可编辑表格快照（保留最近 7 个时间列以保证 16:9 清晰可读） */
export function extractBriefingTableSnapshot(params: {
  groups: readonly TableGroup[];
  buckets: readonly DetailBucket[];
  currency: CurrencyMode;
  granularity: Granularity;
  priceTypes: { discounted: boolean; rrp: boolean };
  carrySingleGap: boolean;
  maxCols?: number;
}): BriefingTableSnapshot | undefined {
  const { groups, buckets, currency, granularity, priceTypes, carrySingleGap, maxCols = 7 } = params;
  if (!groups.length || !buckets.length) return undefined;

  const slicedBuckets = buckets.length > maxCols ? buckets.slice(buckets.length - maxCols) : buckets;
  const curCode = curCodeOf(currency);

  const bucketColLabel = (b: DetailBucket): string => {
    if (granularity === 'week') {
      const m = /^(\d{4})(\d{1,2})$/.exec(b.id);
      const w = m ? `W${Number(m[2])}` : b.id;
      const dt = bucketDateText(granularity, b.xLabel);
      return dt ? `${w} (${dt})` : w;
    }
    return bucketDateText(granularity, b.xLabel) || b.id;
  };

  const headers = ['产品', '配置', `指标 (${curCode})`, ...slicedBuckets.map(bucketColLabel)];
  const rows: string[][] = [];
  const seenSeries = new Set<string>();

  const specDisplayOf = (s: Series): { name: string; spec: string } => {
    const sep = s.key.indexOf('__');
    const modelId = sep >= 0 ? s.key.slice(0, sep) : s.key;
    const rom = sep >= 0 ? s.key.slice(sep + 2) : '';
    const hit = dimProduct.find((p) => p.model_id === modelId && p.romram.replace(/\s+/g, '') === rom);
    if (!hit) return { name: dedupeSpecText(s.label), spec: '' };
    const disp = productDisplayName(hit);
    const name = disp !== hit.model_name ? disp : fullModelName(s.brand, hit.model_name);
    return { name, spec: configTextOf(hit.romram) || '' };
  };

  const showRrp = priceTypes.rrp;
  const showDisc = priceTypes.discounted || !priceTypes.rrp;

  for (const g of groups) {
    for (const s of g.series) {
      if (seenSeries.has(s.key)) continue;
      seenSeries.add(s.key);
      const { name, spec } = specDisplayOf(s);
      const byBucket = new Map(s.points.map((pt, idx) => [pt.bucketId, { pt, idx }]));
      const carriedBucketIds = carrySingleGap && granularity === 'week'
        ? new Set(carriedWeekIdxs(s.points).map((idx) => s.points[idx]?.bucketId).filter((id): id is string => Boolean(id)))
        : new Set<string>();

      const rowVals = (metric: 'rrp' | 'discounted'): string[] =>
        slicedBuckets.map((b) => {
          const hit = byBucket.get(b.id);
          const raw = metric === 'rrp' ? hit?.pt.rrp ?? null : hit?.pt.price ?? null;
          if (raw != null) return moneyPlain(raw, currency);
          if (metric === 'discounted' && carrySingleGap && hit && carriedBucketIds.has(b.id) && hit.idx > 0) {
            const prevPrice = s.points[hit.idx - 1]?.price ?? null;
            if (prevPrice != null) return `${moneyPlain(prevPrice, currency)}*`;
          }
          return '—';
        });

      if (showRrp) rows.push([name, spec, 'RRP', ...rowVals('rrp')]);
      if (showDisc) rows.push([name, spec, '折后价', ...rowVals('discounted')]);
    }
  }

  if (rows.length === 0) return undefined;
  return {
    currencyCode: curCode,
    headers,
    rows,
    totalRows: rows.length,
  };
}

// ---------------- 纯净 DOM → 2× Retina PNG 截图 ----------------

const INLINED_STYLE_PROPS = [
  'display', 'position', 'top', 'right', 'bottom', 'left', 'inset',
  'flex', 'flex-direction', 'flex-wrap', 'align-items', 'justify-content', 'align-self',
  'grid-template-columns', 'grid-template-rows', 'gap', 'row-gap', 'column-gap',
  'width', 'min-width', 'max-width', 'height', 'min-height', 'max-height',
  'margin', 'padding', 'box-sizing', 'overflow', 'overflow-x', 'overflow-y',
  'background', 'background-color', 'background-image',
  'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant-numeric',
  'line-height', 'letter-spacing', 'text-align', 'text-decoration', 'text-overflow', 'white-space', 'word-break',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius',
  'box-shadow', 'opacity', 'visibility', 'z-index', 'transform', 'transform-origin',
  'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin',
] as const;

/** 构造 1×1 透明 PNG 或 Canvas2D 降级封面，保证任何环境（含 jsdom / CSP）都能稳定得到合法 PNG */
function makeFallbackPng(width: number, height: number, title: string): { dataUrl: string; width: number; height: number } {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = '#e5e7eb';
      ctx.lineWidth = 2;
      ctx.strokeRect(24, 24, width - 48, height - 48);
      ctx.fillStyle = '#18181b';
      ctx.font = '600 24px "Microsoft YaHei", -apple-system, sans-serif';
      ctx.fillText(title || 'PriceAgent 图表快照', 48, 84);
      const url = canvas.toDataURL('image/png');
      if (url.startsWith('data:image/png')) return { dataUrl: url, width, height };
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
    const ctx = out.getContext('2d');
    if (!ctx) return null;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    let drew = 0;
    for (const c of canvases) {
      if (c.closest('[data-export-hide="true"]')) continue;
      const r = c.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      ctx.drawImage(c, r.left - rootRect.left, r.top - rootRect.top, r.width, r.height);
      drew += 1;
    }
    if (drew === 0) return null;
    const url = out.toDataURL('image/png');
    return url.startsWith('data:image/png') ? { dataUrl: url, width: w, height: h } : null;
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
    const clone = root.cloneNode(true) as HTMLElement;
    const origNodes: Element[] = [root, ...Array.from(root.querySelectorAll('*'))];
    const cloneNodes: Element[] = [clone, ...Array.from(clone.querySelectorAll('*'))];

    // 第一遍：按对位同步计算样式、把所有 ECharts <canvas> 替换成内联 PNG <img>
    const toRemove: Element[] = [];
    for (let i = 0; i < origNodes.length && i < cloneNodes.length; i += 1) {
      const orig = origNodes[i];
      const target = cloneNodes[i];
      const exportHide = orig.getAttribute('data-export-hide');
      if (exportHide === 'true') {
        toRemove.push(target);
        continue;
      }
      if (orig instanceof HTMLCanvasElement && target instanceof HTMLCanvasElement) {
        try {
          const img = document.createElement('img');
          img.src = orig.toDataURL('image/png');
          const r = orig.getBoundingClientRect();
          img.style.width = `${r.width || orig.clientWidth}px`;
          img.style.height = `${r.height || orig.clientHeight}px`;
          img.style.display = 'block';
          img.style.position = window.getComputedStyle(orig).position;
          img.style.left = window.getComputedStyle(orig).left;
          img.style.top = window.getComputedStyle(orig).top;
          target.parentNode?.replaceChild(img, target);
        } catch {
          /* ignore tainted canvas */
        }
        continue;
      }
      if (orig instanceof HTMLElement && target instanceof HTMLElement) {
        const cs = window.getComputedStyle(orig);
        let styleStr = '';
        for (const prop of INLINED_STYLE_PROPS) {
          const val = cs.getPropertyValue(prop);
          if (val) styleStr += `${prop}:${val};`;
        }
        if (exportHide === 'visibility') {
          styleStr += 'visibility:hidden;';
        }
        target.setAttribute('style', styleStr);
      } else if (orig instanceof SVGElement && target instanceof SVGElement) {
        const cs = window.getComputedStyle(orig);
        const svgProps = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'font-size', 'font-family', 'font-weight'] as const;
        let styleStr = target.getAttribute('style') ?? '';
        for (const prop of svgProps) {
          const val = cs.getPropertyValue(prop);
          if (val) styleStr += `${prop}:${val};`;
        }
        if (styleStr) target.setAttribute('style', styleStr);
      }
    }

    for (const el of toRemove) el.remove();

    // 重新测算剥离 ChartToolRow / SplitScrollBar 后的实际内容高度，消除上方空带
    const removedH = origNodes.reduce((acc, el) => {
      if (el.getAttribute('data-export-hide') === 'true') {
        const r = el.getBoundingClientRect();
        const cs = window.getComputedStyle(el);
        const mb = parseFloat(cs.marginBottom || '0') || 0;
        const mt = parseFloat(cs.marginTop || '0') || 0;
        return acc + r.height + mt + mb;
      }
      return acc;
    }, 0);

    const w = Math.max(320, Math.round(rect.width));
    const h = Math.max(220, Math.round(rect.height - removedH));
    clone.style.width = `${w}px`;
    clone.style.height = 'auto';
    clone.style.margin = '0';
    clone.style.background = '#ffffff';
    clone.style.overflow = 'hidden';

    const serializer = new XMLSerializer();
    const xhtml = serializer.serializeToString(clone);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject x="0" y="0" width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;height:${h}px;background:#ffffff;overflow:hidden;box-sizing:border-box;">${xhtml}</div></foreignObject></svg>`;
    const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

    const rendered = await new Promise<{ dataUrl: string; width: number; height: number } | null>((resolve) => {
      const img = new Image();
      const timer = window.setTimeout(() => resolve(null), 4000);
      img.onload = () => {
        window.clearTimeout(timer);
        try {
          const dpr = 2;
          const out = document.createElement('canvas');
          out.width = w * dpr;
          out.height = h * dpr;
          const ctx = out.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.scale(dpr, dpr);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const png = out.toDataURL('image/png');
          resolve(png.startsWith('data:image/png') ? { dataUrl: png, width: w, height: h } : null);
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => {
        window.clearTimeout(timer);
        resolve(null);
      };
      img.src = svgDataUrl;
    });

    if (rendered) return rendered;
  } catch {
    /* 回退至 Canvas 合成 */
  }

  return compositeLiveCanvases(root, rect) ?? makeFallbackPng(Math.round(rect.width), Math.round(rect.height), fallbackTitle);
}
