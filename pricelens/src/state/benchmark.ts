// ============================================================
// 对标与上一代（只读，2026-12-01 数据重构）：数据源 = 数据包（对标表 → dims.benchmark，
// 产品树「上一代产品」→ prevGen）。浏览器里不再有人工对标层（LPL3.config.benchmark 退役）——
// 对标的增删改只在服务器管理台做，保存即重打包，前端刷新数据包立即反映。
// ============================================================
import { useEffect, useState } from 'react';
import { CONFIG_CHANGED_EVENT } from './lplKeys';
import { dimBenchmark, dimProduct, prevGenRomramKey, prevGenTargetsFor } from '../data';
import { productDisplayName } from '../dataModel/displayName';
import { brandOrderFor, brandRankOf } from '../dataModel/brandOrder';
import type { DimBenchmark, DimProduct, PlatformQuery } from '../dataModel/types';
import { pricedSkuSetForScope, representativeColorSku } from '../dataModel/aggregate';
import type { ProductSelection } from './filtersTypes';
import { modelIdOf } from '../components/ProductCascader/tree';
import { getCurrentCountry } from './currentScope';

/** 每个我司「国家 × 型号 × 配置」的生效竞品上限（矩阵带出的数量；不限制手动添加对比） */
export const BENCHMARK_CAP_PER_CONFIG = 3;

const groupOf = (r: DimBenchmark): string => `${r.country_code}|${r.own_model_id}|${(r.own_romram ?? '').replace(/\s+/g, '')}`;

/** 生效的对标（对标表）：按「国家 × 型号 × 配置（去空格）」组内 sort 升序取前 BENCHMARK_CAP_PER_CONFIG 款，
 *  再按原表顺序过滤（不重排整表）；同组重复竞品首见保留。 */
export function getEffectiveBenchmark(): DimBenchmark[] {
  const seen = new Set<string>();
  const rows = dimBenchmark.filter((r) => {
    const k = `${groupOf(r)}|${r.competitor_sku_id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const keep = new Map<string, Set<string>>();
  for (const r of [...rows].sort((a, b) => a.sort - b.sort)) {
    const key = groupOf(r);
    let set = keep.get(key);
    if (!set) keep.set(key, (set = new Set()));
    if (set.size < BENCHMARK_CAP_PER_CONFIG) set.add(r.competitor_sku_id);
  }
  return rows.filter((r) => keep.get(groupOf(r))?.has(r.competitor_sku_id));
}

/** 某我司「型号 + 配置」的对标竞品 SKU（sort 升序，第 1 = 主竞品）。配置去空格精确匹配；
 *  该配置没有行时回退型号级行；再无 → 空。 */
export function benchmarkSkuIdsFor(modelId: string, romram: string, countryCode: string = getCurrentCountry()): string[] {
  const rows = getEffectiveBenchmark().filter(
    (r) => r.own_model_id === modelId && (r.country_code == null || r.country_code === countryCode),
  );
  const want = romram.replace(/\s+/g, '');
  const exact = rows.filter((r) => (r.own_romram ?? '').replace(/\s+/g, '') === want);
  // 穿戴网络制式拼入筛选末层后（如 40mm / LTE），若对标表只写了主配置前缀（40mm），自动前缀命中
  const prefix = exact.length
    ? []
    : rows.filter((r) => {
        const base = (r.own_romram ?? '').replace(/\s+/g, '');
        return Boolean(base) && base !== '—' && want.startsWith(`${base}/`);
      });
  const pool = exact.length ? exact : prefix.length ? prefix : rows;
  const seen = new Set<string>();
  const uniqueIds: string[] = [];
  for (const r of [...pool].sort((a, b) => a.sort - b.sort)) {
    if (seen.has(r.competitor_sku_id)) continue;
    seen.add(r.competitor_sku_id);
    uniqueIds.push(r.competitor_sku_id);
    if (uniqueIds.length >= BENCHMARK_CAP_PER_CONFIG) break;
  }
  return uniqueIds;
}

/** 某我司「型号 + 配置」在全产业（跨所有国家）对标表中的高频标准竞品 SKU（专供编辑公共模板时当前国无该主品数据回退使用） */
function crossCountryBenchmarkSkuIdsFor(modelId: string, romram: string): string[] {
  const rows = getEffectiveBenchmark().filter((r) => r.own_model_id === modelId);
  if (!rows.length) return [];
  const want = romram.replace(/\s+/g, '');
  const exact = rows.filter((r) => (r.own_romram ?? '').replace(/\s+/g, '') === want);
  const prefix = exact.length
    ? []
    : rows.filter((r) => {
        const base = (r.own_romram ?? '').replace(/\s+/g, '');
        return Boolean(base) && base !== '—' && want.startsWith(`${base}/`);
      });
  const pool = exact.length ? exact : prefix.length ? prefix : rows;
  const stats = new Map<string, { minSort: number; count: number; firstIdx: number }>();
  pool.forEach((r, idx) => {
    const cur = stats.get(r.competitor_sku_id);
    if (!cur) {
      stats.set(r.competitor_sku_id, { minSort: r.sort, count: 1, firstIdx: idx });
    } else {
      cur.minSort = Math.min(cur.minSort, r.sort);
      cur.count += 1;
    }
  });
  return [...stats.entries()]
    .sort((a, b) => a[1].minSort - b[1].minSort || b[1].count - a[1].count || a[1].firstIdx - b[1].firstIdx)
    .slice(0, BENCHMARK_CAP_PER_CONFIG)
    .map(([skuId]) => skuId);
}

/** 我司勾选组 → 对标竞品勾选组（ProductSelection[]，sort 升序，多我司产品按其顺序拼接）。
 *  SKU 不在主数据中时丢弃（防御）。
 *  opts.allowCrossCountryFallback = true（公共模板编辑态）：当主品在当前国无对标或未售卖时，回退查全产业对标表。 */
export function groupsFromBenchmark(
  own: ProductSelection[],
  countryCode: string = getCurrentCountry(),
  platform?: PlatformQuery | null,
  opts?: { allowCrossCountryFallback?: boolean },
): ProductSelection[] {
  if (!own.length || !dimProduct.length) return [];
  const pricedSkus = platform !== undefined ? pricedSkuSetForScope(countryCode, platform) : null;
  const bySku = new Map(dimProduct.map((p) => [p.sku_id, p]));
  const out = new Map<string, ProductSelection>();
  for (const sel of own) {
    let matchedLocal = 0;
    for (const skuId of benchmarkSkuIdsFor(sel.modelId, sel.romram, countryCode)) {
      const p = bySku.get(skuId);
      if (!p || (p.countries.length > 0 && !p.countries.includes(countryCode))) continue;
      const mid = modelIdOf(p);
      let effectiveSkuId = skuId;
      if (pricedSkus && !pricedSkus.has(skuId)) {
        const rep = representativeColorSku(mid, p.romram, countryCode, platform);
        if (!rep || !pricedSkus.has(rep)) continue;
        effectiveSkuId = rep;
      }
      const key = `${mid}|${p.romram}`;
      const group = out.get(key) ?? { modelId: mid, romram: p.romram, skuIds: [] };
      if (!group.skuIds.includes(effectiveSkuId)) group.skuIds.push(effectiveSkuId);
      out.set(key, group);
      matchedLocal += 1;
    }
    if (matchedLocal === 0 && opts?.allowCrossCountryFallback) {
      for (const skuId of crossCountryBenchmarkSkuIdsFor(sel.modelId, sel.romram)) {
        const p = bySku.get(skuId);
        if (!p) continue;
        const mid = modelIdOf(p);
        const rep = p.countries.includes(countryCode)
          ? representativeColorSku(mid, p.romram, countryCode, platform)
          : null;
        const effectiveSkuId = rep ?? skuId;
        const key = `${mid}|${p.romram}`;
        const group = out.get(key) ?? { modelId: mid, romram: p.romram, skuIds: [] };
        if (!group.skuIds.includes(effectiveSkuId)) group.skuIds.push(effectiveSkuId);
        out.set(key, group);
      }
    }
  }
  return [...out.values()];
}

/** 主品默认自动带出的竞品（2026-12-07 需求第 6 条）：按「对比品牌配置」前二竞品品牌，
 *  各取该主品配置在「对标表」中的第 1 条有效竞品（若前二品牌某品牌无对标则顺延至下一顺位品牌；不足 2 品牌取实际数量）。 */
export function defaultAutoComparesFor(
  main: ProductSelection,
  countryCode: string = getCurrentCountry(),
  industry?: DimProduct['industry'],
  platform?: PlatformQuery | null,
): ProductSelection[] {
  if (!dimProduct.length) return [];
  const pricedSkus = platform !== undefined ? pricedSkuSetForScope(countryCode, platform) : null;
  const bySku = new Map(dimProduct.map((p) => [p.sku_id, p]));
  const sampleOwn = main.skuIds.map((id) => bySku.get(id)).find(Boolean)
    ?? dimProduct.find((p) => modelIdOf(p) === main.modelId);
  const ind = industry ?? sampleOwn?.industry;
  const order = brandOrderFor(countryCode, ind);
  const rank = brandRankOf(order);
  const ownKey = `${main.modelId}|${main.romram}`;
  const candidates: { sel: ProductSelection; brand: string; bmIdx: number }[] = [];
  let bmIdx = 0;
  for (const skuId of benchmarkSkuIdsFor(main.modelId, main.romram, countryCode)) {
    const p = bySku.get(skuId);
    if (!p || (p.countries.length > 0 && !p.countries.includes(countryCode))) continue;
    const mid = modelIdOf(p);
    if (`${mid}|${p.romram}` === ownKey) continue;
    const repSku = representativeColorSku(mid, p.romram, countryCode, platform ?? null) ?? skuId;
    if (pricedSkus && !pricedSkus.has(repSku)) continue;
    candidates.push({ sel: { modelId: mid, romram: p.romram, skuIds: [repSku] }, brand: p.brand, bmIdx });
    bmIdx += 1;
  }
  candidates.sort(
    (a, b) => rank(a.brand) - rank(b.brand) || a.brand.localeCompare(b.brand, 'en') || a.bmIdx - b.bmIdx,
  );
  const out: ProductSelection[] = [];
  const seenBrand = new Set<string>();
  for (const item of candidates) {
    if (seenBrand.has(item.brand)) continue;
    seenBrand.add(item.brand);
    out.push(item.sel);
    if (out.length >= 2) break;
  }
  return out;
}

// ---------------- 上一代配置（「匹配上一代」；数据源 = 数据包 prevGen 段） ----------------

export interface PrevGenMatchResult {
  /** 新增的上一代勾选组（已剔除当前 own 里已有的组） */
  added: ProductSelection[];
  /** 已选产品中查不到可用上一代配置的型号名（型号级去重） */
  missing: string[];
}

/**
 * 「匹配上一代」：对每个已选组，用 (modelId, romram) 查包内 prevGen 映射拿上一代配置组并带出。
 * - 配置组以包内映射为准，不做任何猜测；
 * - SKU = 该配置组的代表颜色（representativeColorSku，与主品默认卡同一规则；2026-12-04 审计修复 E-07
 *   此前取「最新周最低价」，带出的上一代版本与主品不是同一套规则），无价数据回退该配置组首个产品行；
 * - 已在 own 里或已带出的上一代组不重复（幂等）；包内无映射的型号进 missing。
 */
export function groupsFromPrevGeneration(own: ProductSelection[]): PrevGenMatchResult {
  const added: ProductSelection[] = [];
  const missing: string[] = [];
  if (!own.length || !dimProduct.length) return { added, missing };
  const cc = getCurrentCountry();
  const modelNameById = new Map<string, string>();
  const firstRowOfGroup = new Map<string, Map<string, DimProduct>>();
  for (const p of dimProduct) {
    const mid = modelIdOf(p);
    if (!modelNameById.has(mid)) modelNameById.set(mid, productDisplayName(p)); // 显示名 = 传播名 ‖ 型号
    if (p.countries.length > 0 && !p.countries.includes(cc)) continue;
    let groups = firstRowOfGroup.get(mid);
    if (!groups) firstRowOfGroup.set(mid, (groups = new Map()));
    const groupKey = prevGenRomramKey(p.romram);
    if (!groups.has(groupKey)) groups.set(groupKey, p);
  }
  const selected = new Set(own.map((s) => `${s.modelId}|${prevGenRomramKey(s.romram)}`));
  const missingSeen = new Set<string>();
  for (const sel of own) {
    let matched = false;
    for (const [prevMid, prevRomram] of prevGenTargetsFor(sel.modelId, sel.romram)) {
      const row = firstRowOfGroup.get(prevMid)?.get(prevGenRomramKey(prevRomram));
      if (!row) continue;
      matched = true;
      const key = `${prevMid}|${prevGenRomramKey(row.romram)}`;
      if (selected.has(key)) continue;
      selected.add(key);
      added.push({ modelId: prevMid, romram: row.romram, skuIds: [representativeColorSku(prevMid, row.romram, cc) ?? row.sku_id] });
    }
    if (!matched) {
      const name = modelNameById.get(sel.modelId) ?? sel.modelId;
      if (!missingSeen.has(name)) {
        missingSeen.add(name);
        missing.push(name);
      }
    }
  }
  return { added, missing };
}

// ---------------- 数据变更广播 ----------------

/** 数据版本号：数据包置换（applyDataPack 广播 CONFIG_CHANGED_EVENT）后自增。buildSeries 结果被
 *  useMemo 缓存的页面把它加进依赖，换包立即重算。node 测试环境无 window，恒 0。 */
export function useConfigVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const bump = (): void => setVersion((v) => v + 1);
    window.addEventListener(CONFIG_CHANGED_EVENT, bump);
    return () => window.removeEventListener(CONFIG_CHANGED_EVENT, bump);
  }, []);
  return version;
}
