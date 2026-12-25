import type { FiltersState } from '../state/filtersTypes';
import { VIEW_STATE_PREFIX } from '../state/usePageViewState';
import type { BriefingFilterRecipe } from './types';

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
