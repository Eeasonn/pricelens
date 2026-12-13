// ============================================================
// 自由选品（纯手动平权多选）纯计算与会话记忆（2026-12-10 策略 1）：
// - 无主品 / 无产品组 / 零自动匹配竞品，专注摆位图与品牌分图快速批量选品。
// - 勾选品牌 / 系列 / 快捷全选时，默认采用「每型号 1 个主力配置」（防多配置炸图）；
//   用户可随时切到「全部配置」或直接点型号行上的配置胶囊追加任意配置。
// - 切换「对标组 ⇄ 自由选品」按 国家 × 产业 各自记忆选品，互不覆盖。
// ============================================================
import { dimDefaultPresentation, dimProduct, factPriceWeekly } from '../../data';
import { effectiveChannelIds, tierOf } from '../../dataModel/aggregate';
import type { Industry } from '../../dataModel/types';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import { newCardId, remapMainsForScope, selKey, selectionValidFor } from '../../state/mainSelection';
import { selectionsOfMains } from '../../chart/PriceTrend/columnsModel';
import { CONFIG_CHANGED_EVENT, LPL } from '../../state/lplKeys';
import {
  defaultColorSkuIds,
  modelIdOf,
  ownBrand,
  type BrandNode,
  type ModelNode,
  type RomramNode,
  type SeriesNode,
} from '../ProductCascader/tree';

export type ConfigPickScope = 'primary' | 'all';
export type TriCheckState = 'none' | 'indeterminate' | 'checked';

const norm = (s: string): string => s.replace(/\s+/g, '').toLowerCase();

/** 有效配置池：仅剩占位「—」时保留，否则剔除占位项 */
export function usableRomramsOf(nodes: readonly RomramNode[]): RomramNode[] {
  const real = nodes.filter((r) => r.romram !== '—');
  return real.length > 0 ? real : [...nodes];
}

// ---- 按国家统计各 SKU 有价周数（懒构建一次，配置变更时清空） ----

let pricedWeeksCache: { cc: string; counts: Map<string, number> } | null = null;

export function resetFreeSelectionCaches(): void {
  pricedWeeksCache = null;
}

if (typeof window !== 'undefined') {
  window.addEventListener(CONFIG_CHANGED_EVENT, resetFreeSelectionCaches);
}

function pricedWeeksBySku(countryCode: string): Map<string, number> {
  if (pricedWeeksCache?.cc === countryCode) return pricedWeeksCache.counts;
  const weeksPerSku = new Map<string, Set<string>>();
  const modelBySku = new Map(dimProduct.map((p) => [p.sku_id, p.model_id]));
  const channelsByModel = new Map<string, Set<string>>();
  for (const row of factPriceWeekly) {
    if (row.country_code !== countryCode || row.price_local == null || row.price_local <= 0) continue;
    const modelId = modelBySku.get(row.sku_id);
    let ch = modelId ? channelsByModel.get(modelId) : undefined;
    if (!ch) {
      ch = new Set(effectiveChannelIds(countryCode, null, modelId));
      if (modelId) channelsByModel.set(modelId, ch);
    }
    if (!ch.has(row.channel_id)) continue;
    let set = weeksPerSku.get(row.sku_id);
    if (!set) {
      set = new Set();
      weeksPerSku.set(row.sku_id, set);
    }
    set.add(row.week_id);
  }
  const counts = new Map<string, number>();
  for (const [skuId, set] of weeksPerSku) counts.set(skuId, set.size);
  pricedWeeksCache = { cc: countryCode, counts };
  return counts;
}

/** 单型号的 1 个「主力配置」：
 *  1) 优先命中「国家产业默认呈现」该国（其次跨国）配置的主配置（穿戴基配置前缀兼容）；
 *  2) 其次取该国默认平台池内有价周数最多的配置（同周数取最新折后价非空且更低的入门主力）；
 *  3) 兜底取首个可用配置。 */
export function primaryRomramOf(
  model: ModelNode,
  countryCode: string,
  industry: Industry,
): RomramNode | null {
  const pool = usableRomramsOf(model.romrams);
  if (!pool.length) return null;
  if (pool.length === 1) return pool[0];

  // 1) 查「国家产业默认呈现」：优先本国，其次跨国兜底
  const defMatch =
    dimDefaultPresentation.find(
      (d) => d.industry === industry && d.country_code === countryCode && d.own_model_id === model.modelId,
    ) ??
    dimDefaultPresentation.find(
      (d) => d.industry === industry && d.country_code == null && d.own_model_id === model.modelId,
    );
  if (defMatch?.own_romram) {
    const target = norm(defMatch.own_romram);
    const exact = pool.find((r) => norm(r.romram) === target);
    if (exact) return exact;
    const prefix = pool.find((r) => norm(r.romram).startsWith(`${target}/`));
    if (prefix) return prefix;
  }

  // 2) 有价周数最多 → 最新价非空 → 最低价入门主力 → 原序
  const wkMap = pricedWeeksBySku(countryCode);
  let best = pool[0];
  let bestWeeks = -1;
  let bestPrice = Infinity;
  for (const r of pool) {
    const defSku = defaultColorSkuIds(r, countryCode)[0];
    const wks = defSku ? (wkMap.get(defSku) ?? 0) : 0;
    const cInfo = defSku ? r.colors.find((c) => c.skuId === defSku) : r.colors[0];
    const price = cInfo?.latestUsd ?? cInfo?.latestLocal ?? Infinity;
    if (wks > bestWeeks || (wks === bestWeeks && price < bestPrice)) {
      best = r;
      bestWeeks = wks;
      bestPrice = price;
    }
  }
  return best;
}

export function selectionOfRomram(node: RomramNode, countryCode: string): ProductSelection {
  return { modelId: node.modelId, romram: node.romram, skuIds: defaultColorSkuIds(node, countryCode) };
}

export function picksForModel(
  model: ModelNode,
  scope: ConfigPickScope,
  countryCode: string,
  industry: Industry,
): ProductSelection[] {
  if (scope === 'all') {
    return usableRomramsOf(model.romrams).map((r) => selectionOfRomram(r, countryCode));
  }
  const primary = primaryRomramOf(model, countryCode, industry);
  return primary ? [selectionOfRomram(primary, countryCode)] : [];
}

export function picksForSeries(
  series: SeriesNode,
  scope: ConfigPickScope,
  countryCode: string,
  industry: Industry,
): ProductSelection[] {
  return series.models.flatMap((m) => picksForModel(m, scope, countryCode, industry));
}

export function picksForBrand(
  brand: BrandNode,
  scope: ConfigPickScope,
  countryCode: string,
  industry: Industry,
): ProductSelection[] {
  return brand.series.flatMap((s) => picksForSeries(s, scope, countryCode, industry));
}

export function picksForBrands(
  brands: readonly BrandNode[],
  scope: ConfigPickScope,
  countryCode: string,
  industry: Industry,
): ProductSelection[] {
  return brands.flatMap((b) => picksForBrand(b, scope, countryCode, industry));
}

export function picksForOwn(
  tree: readonly BrandNode[],
  scope: ConfigPickScope,
  countryCode: string,
  industry: Industry,
): ProductSelection[] {
  const ob = ownBrand();
  if (!ob) return [];
  return picksForBrands(
    tree.filter((b) => b.key === ob),
    scope,
    countryCode,
    industry,
  );
}

export function picksForCompetitors(
  tree: readonly BrandNode[],
  scope: ConfigPickScope,
  countryCode: string,
  industry: Industry,
): ProductSelection[] {
  const ob = ownBrand();
  return picksForBrands(
    tree.filter((b) => b.key !== ob),
    scope,
    countryCode,
    industry,
  );
}

/** 多档位并集过滤（tiers 为空 = 不过滤） */
export function filterTreeByTiers(
  tree: readonly BrandNode[],
  tiers: ReadonlySet<string>,
  countryCode: string,
): BrandNode[] {
  if (tiers.size === 0) return [...tree];
  const matchedModelIds = new Set<string>();
  for (const p of dimProduct) {
    if (!p.countries.includes(countryCode)) continue;
    if (tiers.has(tierOf(p, countryCode))) matchedModelIds.add(modelIdOf(p));
  }
  const out: BrandNode[] = [];
  for (const b of tree) {
    const series: SeriesNode[] = [];
    for (const s of b.series) {
      const models = s.models.filter((m) => matchedModelIds.has(m.modelId));
      if (models.length) {
        series.push({ ...s, models, eol: models.every((m) => m.eol) });
      }
    }
    if (series.length) {
      out.push({ ...b, series, modelCount: series.reduce((n, s) => n + s.models.length, 0) });
    }
  }
  return out;
}

/** 计算复选框三态：targets 为全选时的目标集合，scopeKeys 可选（若提供则判断是否存在任意同型号/同品牌已选作为 indeterminate） */
export function checkStateForTargets(
  selectedKeys: ReadonlySet<string>,
  targets: readonly ProductSelection[],
  anyScopeKeys?: readonly string[],
): TriCheckState {
  if (!targets.length) return 'none';
  const hitTarget = targets.filter((s) => selectedKeys.has(selKey(s))).length;
  if (hitTarget === targets.length) return 'checked';
  if (hitTarget > 0) return 'indeterminate';
  if (anyScopeKeys && anyScopeKeys.some((k) => selectedKeys.has(k))) return 'indeterminate';
  return 'none';
}

/** 批量勾选 / 取消：add = true 去重追加；add = false 移出指定 keys */
export function applyFreeToggleMany(
  current: readonly ProductSelection[],
  targets: readonly ProductSelection[],
  add: boolean,
  removeKeys?: ReadonlySet<string>,
): ProductSelection[] {
  if (add) {
    const seen = new Set(current.map(selKey));
    const added: ProductSelection[] = [];
    for (const t of targets) {
      const k = selKey(t);
      if (seen.has(k)) continue;
      seen.add(k);
      added.push({ ...t });
    }
    return added.length ? [...current, ...added] : [...current];
  }
  const drop = removeKeys ?? new Set(targets.map(selKey));
  return current.filter((s) => !drop.has(selKey(s)));
}

/** 扁平自由选品 → MainProduct[]（1 产品 1 轻量项，零自动匹配、零 compares） */
export function mainsFromFreeSelections(sels: readonly ProductSelection[]): MainProduct[] {
  const seen = new Set<string>();
  const out: MainProduct[] = [];
  for (const sel of sels) {
    const k = selKey(sel);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ id: newCardId(), main: { ...sel }, compares: [], auto: false });
  }
  return out;
}

/** MainProduct[] → 去重保序扁平 ProductSelection[] */
export function freeSelectionsFromMains(mains: readonly MainProduct[]): ProductSelection[] {
  return selectionsOfMains(mains).map((s) => ({ ...s, skuIds: [...s.skuIds] }));
}

// ---- 双模式会话记忆（切「对标组 ⇄ 自由选品」不丢各模式选品） ----

const memGroupSnaps = new Map<string, MainProduct[]>();
const memFreeSnaps = new Map<string, ProductSelection[]>();

const snapKey = (cc: string, ind: Industry, mode: 'group' | 'free'): string =>
  `${LPL.filters}.pickerSnap.${mode}.${cc}.${ind}`;

export function saveGroupModeSnapshot(cc: string, ind: Industry, mains: readonly MainProduct[]): void {
  const copy = mains.map((c) => ({
    ...c,
    main: c.main ? { ...c.main, skuIds: [...c.main.skuIds] } : null,
    compares: c.compares.map((x) => ({ ...x, skuIds: [...x.skuIds] })),
  }));
  const k = snapKey(cc, ind, 'group');
  memGroupSnaps.set(k, copy);
  try {
    sessionStorage.setItem(k, JSON.stringify(copy));
  } catch {
    /* ignore */
  }
}

export function readGroupModeSnapshot(cc: string, ind: Industry): MainProduct[] | null {
  const k = snapKey(cc, ind, 'group');
  let raw = memGroupSnaps.get(k) ?? null;
  if (!raw) {
    try {
      const txt = sessionStorage.getItem(k);
      if (txt) raw = JSON.parse(txt) as MainProduct[];
    } catch {
      raw = null;
    }
  }
  if (!raw || !Array.isArray(raw)) return null;
  if (raw.length === 0) return [];
  const cloned = raw.map((c) => ({
    ...c,
    main: c.main ? { ...c.main, skuIds: [...c.main.skuIds] } : null,
    compares: Array.isArray(c.compares) ? c.compares.map((x) => ({ ...x, skuIds: [...x.skuIds] })) : [],
  }));
  return remapMainsForScope(cloned, cc, ind);
}

export function saveFreeModeSnapshot(cc: string, ind: Industry, sels: readonly ProductSelection[]): void {
  const copy = sels.map((s) => ({ ...s, skuIds: [...s.skuIds] }));
  const k = snapKey(cc, ind, 'free');
  memFreeSnaps.set(k, copy);
  try {
    sessionStorage.setItem(k, JSON.stringify(copy));
  } catch {
    /* ignore */
  }
}

export function readFreeModeSnapshot(cc: string, ind: Industry): ProductSelection[] | null {
  const k = snapKey(cc, ind, 'free');
  let raw = memFreeSnaps.get(k) ?? null;
  if (!raw) {
    try {
      const txt = sessionStorage.getItem(k);
      if (txt) raw = JSON.parse(txt) as ProductSelection[];
    } catch {
      raw = null;
    }
  }
  if (!raw || !Array.isArray(raw)) return null;
  const valid = raw.filter((s) => selectionValidFor(s, cc, ind));
  return valid.length > 0 || raw.length === 0 ? valid : null;
}

export function clearPickerModeSnapshots(): void {
  memGroupSnaps.clear();
  memFreeSnaps.clear();
}
