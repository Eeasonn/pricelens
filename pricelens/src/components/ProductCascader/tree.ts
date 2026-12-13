// ============================================================
// 产品主数据 → 级联树（反馈第 1 条重构：RAM+ROM 独立一层、颜色列删除）
// 我司：系列 → 产品名（仅展开）→ RAM+ROM（勾选层）
// 竞品：品牌 → 产品名（仅展开）→ RAM+ROM（勾选层）
// modelId 约定 = sku_id 前缀（如 `own-pura-90s-pro-max`），与 dim_benchmark.own_model_id、
// next_model_id 及 aggregate 的 modelId 同一 id 空间（已对真实产物核验）
// ============================================================
import { dimProduct, dimRegion, factPriceWeekly } from '../../data';
import type { DimProduct, Industry, PlatformQuery } from '../../dataModel/types';
import { effectiveChannelIds, minPriceOfRows, mostDataColorSku, pricedSkuSetForScope, sellerOfQuery, tierOf, tierOrderOf } from '../../dataModel/aggregate';
import { productDisplayName } from '../../dataModel/displayName';
import { brandOrderFor, brandRankOf } from '../../dataModel/brandOrder';
import { getCurrentCountry } from '../../state/currentScope';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import type { ProductSelection } from '../../state/filtersTypes';

let ownBrandCache: string | null = null;

/** 我司品牌（触发器 / 面板品牌图标用）：取产品树里「是否我司」= 是 的品牌，前端不写死任何品牌名；
 *  数据里没有我司产品时返回空串（调用方按「未知品牌」处理，不出图标）。 */
export function ownBrand(): string {
  if (ownBrandCache === null) ownBrandCache = dimProduct.find((p) => p.is_own)?.brand ?? '';
  return ownBrandCache;
}

/** 竞品品牌列顺序：读「对比品牌配置」表（国家+产业 → 产业默认）；
 *  没有配置 = 空表，全部按字母序（2026-12-07 Eason：未配品牌跟在配置品牌之后按首字母排列）。 */
function competitorOrder(industry?: Industry, countryCode?: string): string[] {
  return brandOrderFor(countryCode, industry);
}

let modelBrandCache: Map<string, string> | null = null;

/** 型号 id → 品牌（未知 id 返回空串，图标组件据此不出图） */
export function brandOfModel(modelId: string): string {
  if (!modelBrandCache) {
    modelBrandCache = new Map();
    for (const p of dimProduct) {
      const id = modelIdOf(p);
      if (!modelBrandCache.has(id)) modelBrandCache.set(id, p.brand);
    }
  }
  return modelBrandCache.get(modelId) ?? '';
}

/** 型号 id = sku_id 前缀（`own-xxx` / `cmp-xxx`），全数据集与 model_name 一一对应 */
export function modelIdOf(p: DimProduct): string {
  return p.sku_id.split('__')[0];
}

let modelNameCache: Map<string, string> | null = null;

/** 型号 id → 产品名（触发器/面板展示用；未知 id 回退显示 id 本身）。
 *  显示名口径 = 传播名 ‖ 型号（Eason 2026-12-02：产品树「传播名」列专治脱离品牌看不懂的型号名，见 dataModel/displayName） */
export function modelNameOf(modelId: string): string {
  if (!modelNameCache) {
    modelNameCache = new Map();
    for (const p of dimProduct) {
      const id = modelIdOf(p);
      if (!modelNameCache.has(id)) modelNameCache.set(id, productDisplayName(p));
    }
  }
  return modelNameCache.get(modelId) ?? modelId;
}

export function resetProductTreeCaches(): void {
  ownBrandCache = null;
  modelBrandCache = null;
  modelNameCache = null;
  latestCache = new Map();
}
if (typeof window !== 'undefined') {
  window.addEventListener(CONFIG_CHANGED_EVENT, resetProductTreeCaches);
}

export interface ColorInfo {
  skuId: string;
  color: string; // '—' = 无颜色行（§8.1，不进颜色级联展示）
  latestLocal: number | null; // 最新折后价（本币；当前国家默认电渠口径，取最大 week_id 的有值行）
  latestUsd: number | null;
}

export interface RomramNode {
  key: string; // `${modelId}|${romram}`
  modelId: string;
  romram: string; // 主数据原值，如 '12+256 GB'
  shortRomram: string; // '12+256'
  label: string; // `Pura 90s Pro · 12+256`
  colors: ColorInfo[];
  selectableColors: ColorInfo[]; // color !== '—'
  /** 当前国家（全渠道）下是否有数据；缺省或 true = 本国在售，false = 仅他国在售 */
  inCurrentCountry?: boolean;
  /** 当前国家当前所选渠道下是否有报价；false = 本国其他渠道在售但当前渠道无报价 */
  inCurrentChannel?: boolean;
  /** 全产业有数据的国家编码集合（按 dimRegion.sort 排） */
  sellingCountries?: string[];
}

export interface ModelNode {
  key: string;
  modelId: string;
  label: string;
  romrams: RomramNode[];
  /** 品牌（统一树各列同语言：品牌点 + 名称） */
  brand: string;
  /** 首次采集周三（≈上市）；型号列按此新→旧排序 */
  launchDate: string;
  /** 退市（eol_date 有值）：置底灰显、仍可勾选做历史分析 */
  eol: boolean;
  /** 当前国家（全渠道）下是否有数据；缺省或 true = 本国在售，false = 仅他国在售 */
  inCurrentCountry?: boolean;
  /** 当前国家当前所选渠道下是否有报价；false = 本国其他渠道在售但当前渠道无报价 */
  inCurrentChannel?: boolean;
  /** 全产业有数据的国家编码集合（按 dimRegion.sort 排） */
  sellingCountries?: string[];
}

/** 我司层 1 = 系列；竞品层 1 = 品牌（结构通用） */
export interface GroupNode {
  key: string;
  title: string;
  models: ModelNode[];
}

/** 统一产品树（第一百一十七轮）：品牌 → 系列 → 型号 → 配置 */
export interface SeriesNode {
  key: string; // `${brand}|${series}`
  title: string;
  models: ModelNode[];
  eol: boolean; // 全部型号退市
  latestLaunch: string;
}

export interface BrandNode {
  key: string; // brand
  title: string;
  series: SeriesNode[];
  modelCount: number;
}

/** 产品在该国有数据（dim_product.countries 含该国）= 筛选器可选 */
export function productHasDataInCountry(product: DimProduct, countryCode: string): boolean {
  return product.countries.includes(countryCode);
}

function sortCountryCodes(codes: Iterable<string>): string[] {
  const rank = new Map<string, number>();
  const nameMap = new Map<string, string>();
  dimRegion.forEach((r, idx) => {
    rank.set(r.country_code, r.sort ?? idx);
    nameMap.set(r.country_code, r.country_name);
  });
  return [...new Set([...codes].filter(Boolean))].sort(
    (a, b) => (rank.get(a) ?? 9999) - (rank.get(b) ?? 9999) || (nameMap.get(a) ?? a).localeCompare(nameMap.get(b) ?? b),
  );
}

/** 查询某型号（及可选规格）在全产业有数据的国家编码集合（按地区表顺序排列） */
export function sellingCountryCodesOfSelection(
  modelId: string,
  romram?: string | null,
  industry?: Industry,
): string[] {
  const normRom = romram != null ? romram.replace(/\s+/g, '') : null;
  const matched = dimProduct.filter(
    (p) =>
      modelIdOf(p) === modelId
      && (industry == null || p.industry === industry)
      && (normRom == null || p.romram.replace(/\s+/g, '') === normRom),
  );
  const rows = matched.length > 0
    ? matched
    : dimProduct.filter((p) => modelIdOf(p) === modelId && (industry == null || p.industry === industry));
  return sortCountryCodes(rows.flatMap((p) => p.countries));
}

/** 将在售国家编码集合格式化为中文摘要（自动剔除当前国，最多展开前 3 个国家名） */
export function formatSellingCountriesText(
  countryCodes: readonly string[],
  excludeCountryCode?: string,
): { count: number; names: string[]; summary: string } {
  const nameByCode = new Map(dimRegion.map((r) => [r.country_code, r.country_name] as const));
  const codes = excludeCountryCode ? countryCodes.filter((c) => c !== excludeCountryCode) : [...countryCodes];
  const names = codes.map((c) => nameByCode.get(c) ?? c);
  const count = names.length;
  if (count === 0) return { count: 0, names: [], summary: '' };
  if (count <= 3) return { count, names, summary: names.join('、') };
  return { count, names, summary: `${names.slice(0, 3).join('、')} 等 ${count} 国` };
}

/** `12+256 GB` → `12+256`；`256 GB` → `256`；`1TB` → `1TB` */
export function shortRomram(romram: string): string {
  return romram.replace(/\s*GB$/i, '').trim();
}

/** 配置展示段（第一百五十三轮）：'—' = 无配置层级（穿戴/音频等产品），展示为空——
 *  消费方对空串整段隐藏（chip 不渲染、文本不留「· —」尾缀、表格留空格）。 */
export function configTextOf(romram: string | null | undefined): string {
  return romram && romram !== '—' ? romram : '';
}

/** 配置容量解析（排序用）：`12+256 GB` → [12, 256]；`16+1 TB` → [16, 1024]；
 *  `256 GB` → [0, 256]；无 GB/TB 单位（如 46mm GPS / —）→ [0, 0] 排最前，再按文本自然序。 */
export function parseCapacity(romram: string): [number, number] {
  if (!/\d\s*(gb|tb)(\b|$)/i.test(romram)) return [0, 0];
  const tb = /\d\s*tb(\b|$)/i.test(romram);
  const nums = (romram.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (nums.length === 0) return [0, 0];
  if (nums.length === 1) return [0, tb ? nums[0] * 1024 : nums[0]];
  const ram = nums[nums.length - 2];
  const rom = nums[nums.length - 1];
  return [ram, tb ? rom * 1024 : rom];
}

/** 配置列排序：存储（ROM）升序 → 内存（RAM）升序 → 文本自然序 */
export function compareRomram(a: string, b: string): number {
  const [ra, oa] = parseCapacity(a);
  const [rb, ob] = parseCapacity(b);
  return oa - ob || ra - rb || a.localeCompare(b, undefined, { numeric: true });
}

/** 型号列排序：在售在前（退市置底）→ 上市新→旧 → 名称自然序 */
function compareModel(a: ModelNode, b: ModelNode): number {
  return Number(a.eol) - Number(b.eol)
    || b.launchDate.localeCompare(a.launchDate)
    || a.label.localeCompare(b.label, undefined, { numeric: true });
}

/** 型号入门信息（选择产品浮窗型号行尾「档位 · 现价」）：现价 = 各配置默认版本
 *  （有价周数最多的颜色，defaultColorSkuIds）最新价的最低值（入门配置口径，币种随筛选）；
 *  档位 = 该入门配置的配置级档位代码。无任何有价配置 → price 为 null。 */
export function modelEntryInfo(m: ModelNode, currency: 'usd' | 'local' = 'usd'): { tierCode: string; price: number | null } {
  let price: number | null = null;
  let tierCode = '';
  for (const r of m.romrams) {
    const def = defaultColorSkuIds(r)[0];
    const info = def ? r.colors.find((c) => c.skuId === def) : undefined;
    const v = info ? (currency === 'usd' ? info.latestUsd : info.latestLocal) : null;
    if (v == null) continue;
    if (price == null || v < price) {
      price = v;
      const row = dimProduct.find((p) => modelIdOf(p) === m.modelId && p.romram === r.romram);
      tierCode = row ? tierOf(row) : '';
    }
  }
  return { tierCode, price };
}

export type ModelSortMode = 'default' | 'price' | 'name';

/** 型号列排序（选择产品浮窗「默认 | 价格 | 名称」）：默认 = 树内现序（在售在前、
 *  上市新→旧）；价格 = 入门现价升序、无价殿后、同价按名称；名称 = 型号名自然倒序。 */
export function sortModelNodes(models: ModelNode[], mode: ModelSortMode, currency: 'usd' | 'local' = 'usd'): ModelNode[] {
  const byName = (a: ModelNode, b: ModelNode): number => a.label.localeCompare(b.label, undefined, { numeric: true });
  if (mode === 'default') return models;
  if (mode === 'name') return [...models].sort((a, b) => byName(b, a));
  const priceOf = (m: ModelNode): number | null => modelEntryInfo(m, currency).price;
  return [...models].sort((a, b) => {
    const pa = priceOf(a);
    const pb = priceOf(b);
    if (pa == null && pb == null) return byName(a, b);
    if (pa == null) return 1;
    if (pb == null) return -1;
    return pa - pb || byName(a, b);
  });
}

// ---- 最新折后价索引（懒构建一次；数据静态于模块装载） ----

let latestCache: Map<string, Map<string, { local: number | null; usd: number | null }>> = new Map();

/** 配置变更（默认店铺覆盖保存/清除、对标矩阵更新）后由 FiltersContext 的
 *  CONFIG_CHANGED_EVENT 处理器调用：现价索引按默认店铺口径取数，覆盖变化须重建，
 *  否则选择产品树的行尾现价与图上折线两处数字不同步 */
export function invalidateLatestPriceCache(): void {
  latestCache = new Map();
}

/** 当前国家生效电渠口径下各 SKU 最新有值周的最低折后价（本币/USD）；
 *  与 aggregate.minPriceOfRows 同规则（采信优先 → 非套装优先 → 5% 低价守卫） */
function latestPrices(
  cc: string = getCurrentCountry(),
  platform: PlatformQuery | null = null,
): Map<string, { local: number | null; usd: number | null }> {
  const chList = effectiveChannelIds(cc, platform);
  const seller = sellerOfQuery(platform);
  const cacheKey = `${cc}|${[...chList].sort().join(',')}|${seller ?? ''}`;
  const cached = latestCache.get(cacheKey);
  if (cached) return cached;
  const bySkuWeek = new Map<string, Map<string, (typeof factPriceWeekly)[number][]>>();
  const channels = new Set(chList);
  for (const row of factPriceWeekly) {
    if (row.country_code !== cc || row.price_local == null || row.price_local <= 0) continue;
    if (!channels.has(row.channel_id)) continue;
    if (seller != null && row.seller !== seller) continue;
    let weeks = bySkuWeek.get(row.sku_id);
    if (!weeks) {
      weeks = new Map();
      bySkuWeek.set(row.sku_id, weeks);
    }
    let arr = weeks.get(row.week_id);
    if (!arr) {
      arr = [];
      weeks.set(row.week_id, arr);
    }
    arr.push(row);
  }
  const values = new Map<string, { local: number | null; usd: number | null }>();
  for (const [skuId, weeks] of bySkuWeek) {
    const descWeeks = [...weeks.keys()].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
    for (const wk of descWeeks) {
      const hit = minPriceOfRows(weeks.get(wk)!, (r) => (r.price_local != null && r.price_local > 0 ? r.price_local : null));
      if (hit) {
        values.set(skuId, { local: hit.row.price_local, usd: hit.row.price_usd });
        break;
      }
    }
  }
  latestCache.set(cacheKey, values);
  return values;
}

function buildRomramNode(
  skus: DimProduct[],
  modelId: string,
  modelName: string,
  romram: string,
  countryCode: string = getCurrentCountry(),
  platform: PlatformQuery | null = null,
): RomramNode {
  const lp = latestPrices(countryCode, platform);
  const hasRealSecondary = skus.some((s) => s.color !== '—');
  const hasBlankSecondary = skus.some((s) => s.color === '—');
  const mixedSecondary = hasRealSecondary && hasBlankSecondary;
  const colors: ColorInfo[] = skus.map((s) => ({
    skuId: s.sku_id,
    color: mixedSecondary && s.color === '—' ? '未标注' : s.color,
    latestLocal: lp.get(s.sku_id)?.local ?? null,
    latestUsd: lp.get(s.sku_id)?.usd ?? null,
  }));
  const short = shortRomram(romram);
  // 配置段置空时（—）节点名不带「· …」尾缀
  const hasCfg = configTextOf(romram) !== '';
  return {
    key: `${modelId}|${romram}`,
    modelId,
    romram,
    shortRomram: short,
    label: hasCfg ? `${modelName} · ${short}` : modelName,
    colors,
    selectableColors: colors.filter((c) => c.color !== '—'),
  };
}

function groupBy<T>(rows: T[], keyOf: (row: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const arr = m.get(keyOf(r)) ?? [];
    arr.push(r);
    m.set(keyOf(r), arr);
  }
  return m;
}

function groupModels(
  skus: DimProduct[],
  countryCode: string = getCurrentCountry(),
  platform: PlatformQuery | null = null,
): ModelNode[] {
  // 分组键仍是 model_name（配置行归并）；节点显示名 = 传播名 ‖ 型号（Eason 2026-12-02）
  return [...groupBy(skus, (s) => s.model_name).entries()].map(([model, modelSkus]) => {
    const modelId = modelIdOf(modelSkus[0]);
    const shown = productDisplayName(modelSkus[0]);
    const romrams = [...groupBy(modelSkus, (s) => s.romram).entries()]
      .map(([rom, romSkus]) => buildRomramNode(romSkus, modelId, shown, rom, countryCode, platform))
      .sort((a, b) => compareRomram(a.romram, b.romram));
    const head = modelSkus[0];
    return {
      key: modelId,
      modelId,
      label: shown,
      romrams,
      brand: head.brand,
      launchDate: head.launch_date,
      eol: modelSkus.every((s) => s.eol_date != null),
    };
  }).sort(compareModel);
}

/** 我司级联树（当前国家有数据的产品）：系列 → 产品名（仅展开）→ 配置（勾选层） */
export function buildOwnTree(
  industry: Industry = 'phone',
  countryCode: string = getCurrentCountry(),
): GroupNode[] {
  return [...groupBy(dimProduct.filter((p) => p.is_own && p.industry === industry && productHasDataInCountry(p, countryCode)), (p) => p.series).entries()].map(([series, skus]) => ({
    key: series,
    title: series,
    models: groupModels(skus, countryCode),
  }));
}

/** 竞品级联树（当前国家、同产业）：品牌（按「对比品牌配置」的顺序，没配置的按字母序殿后）→ 产品名 → 配置 */
export function buildCompetitorTree(
  industry?: Industry,
  countryCode: string = getCurrentCountry(),
): GroupNode[] {
  const comp = dimProduct.filter((p) => !p.is_own && productHasDataInCountry(p, countryCode) && (industry == null || p.industry === industry));
  const brandRank = brandRankOf(competitorOrder(industry, countryCode));
  return [...groupBy(comp, (p) => p.brand).entries()]
    .sort((a, b) => brandRank(a[0]) - brandRank(b[0]) || a[0].localeCompare(b[0]))
    .map(([brand, skus]) => ({ key: brand, title: brand, models: groupModels(skus, countryCode) }));
}

/** SKU 选项（品牌内按产品分组，供 Select group 用；配置页矩阵单元格复用） */
export function skuOptionLabel(p: DimProduct): string {
  const config = configTextOf(p.romram);
  const colorPart = p.color === '—' ? '' : ` · ${p.color}`;
  return [productDisplayName(p), config].filter(Boolean).join(' · ') + colorPart;
}

// ---------------- 勾选组（ProductSelection[]）纯函数 ----------------

export function findSelection(list: ProductSelection[], node: RomramNode): ProductSelection | undefined {
  return list.find((s) => s.modelId === node.modelId && s.romram === node.romram);
}

/**
 * §5.2②（2026-12-01 Eason 改规则）：ROMRAM 勾选时的默认 SKU = 该 ROMRAM 下**有价周数最多**的
 * 颜色（mostDataColorSku：默认平台池内有价周数 → 价格行数 → 原最低价规则 → sku_id 序）。
 * 次级配置（网络制式 / 材质 / 表盘）默认只取一个版本、不平均、不逐周取最低；药丸里仍可切换。
 * countryCode（可选）：按哪个国家数，缺省 = 当前国家。页头快搜（2026-11-30 独立评审 m13）
 * 显式传入查询国家——它是「快搜与树同一口径」的唯一来源。
 * mostDataColorSku 无结果时回退本地按最新折后价取最低；再退化取首个颜色。
 */
export function defaultColorSkuIds(
  node: RomramNode,
  countryCode?: string,
  platform: PlatformQuery | null = null,
): string[] {
  const viaAggregate = mostDataColorSku(node.modelId, node.romram, countryCode, platform);
  if (viaAggregate && node.colors.some((c) => c.skuId === viaAggregate)) return [viaAggregate];
  const pool = node.selectableColors.length ? node.selectableColors : node.colors;
  if (!pool.length) return [];
  const priced = pool.filter((c) => c.latestLocal != null || c.latestUsd != null);
  if (priced.length) {
    const lowest = priced.reduce((a, b) =>
      ((a.latestUsd ?? a.latestLocal) ?? Infinity) <= ((b.latestUsd ?? b.latestLocal) ?? Infinity) ? a : b,
    );
    return [lowest.skuId];
  }
  return [pool[0].skuId];
}

export function defaultConfigOfModel(model: ModelNode): RomramNode | null {
  return model.romrams.find((item) => item.romram !== '—' || model.romrams.length === 1) ?? null;
}

/** 配置节点默认版本（有价周数最多的颜色）的最新折后价；传入非空 skuIds 且命中颜色行时按命中 SKU 最新价算术均值计算。 */
export function referencePriceOf(
  node: RomramNode | undefined,
  currency: 'usd' | 'local',
  skuIds?: readonly string[],
): number | null {
  if (!node) return null;
  if (skuIds && skuIds.length > 0) {
    const skuSet = new Set(skuIds);
    const matched = node.colors.filter((c) => skuSet.has(c.skuId));
    if (matched.length > 0) {
      const pricedMatched = matched
        .map((c) => (currency === 'usd' ? c.latestUsd : c.latestLocal))
        .filter((v): v is number => v != null);
      return pricedMatched.length
        ? pricedMatched.reduce((sum, v) => sum + v, 0) / pricedMatched.length
        : null;
    }
  }
  const valueOf = (skuId: string): number | null => {
    const c = node.colors.find((x) => x.skuId === skuId);
    return c ? (currency === 'usd' ? c.latestUsd : c.latestLocal) : null;
  };
  const def = defaultColorSkuIds(node)[0];
  const viaDefault = def ? valueOf(def) : null;
  if (viaDefault != null) return viaDefault;
  const priced = node.colors
    .map((c) => (currency === 'usd' ? c.latestUsd : c.latestLocal))
    .filter((v): v is number => v != null);
  return priced.length ? Math.min(...priced) : null;
}

export function checkStateOfRomram(
  list: ProductSelection[],
  node: RomramNode,
): 'checked' | 'indeterminate' | 'none' {
  const sel = findSelection(list, node);
  if (!sel || !sel.skuIds.length) return 'none';
  // 与 SkuModal 可勾池同口径（'—' 颜色不进弹框时不算满选基数）
  const pool = node.selectableColors.length ? node.selectableColors : node.colors;
  return sel.skuIds.length >= pool.length ? 'checked' : 'indeterminate';
}

export function checkStateOfChildren(list: ProductSelection[], nodes: RomramNode[]): 'checked' | 'indeterminate' | 'none' {
  if (!nodes.length) return 'none';
  const flags = nodes.map((n) => checkStateOfRomram(list, n) !== 'none');
  if (flags.every(Boolean)) return 'checked';
  if (flags.some(Boolean)) return 'indeterminate';
  return 'none';
}

export function addRomram(list: ProductSelection[], node: RomramNode): ProductSelection[] {
  if (findSelection(list, node)) return list;
  return [...list, { modelId: node.modelId, romram: node.romram, skuIds: defaultColorSkuIds(node) }];
}

export function removeRomram(list: ProductSelection[], node: RomramNode): ProductSelection[] {
  return list.filter((s) => !(s.modelId === node.modelId && s.romram === node.romram));
}

export function addRomrams(list: ProductSelection[], nodes: RomramNode[]): ProductSelection[] {
  let next = list;
  for (const n of nodes) next = addRomram(next, n);
  return next;
}

export function removeRomrams(list: ProductSelection[], nodes: RomramNode[]): ProductSelection[] {
  let next = list;
  for (const n of nodes) next = removeRomram(next, n);
  return next;
}

/** SKU 抽屉勾选/取消；取消该组最后一个 SKU = 取消整个 ROMRAM（勾选组不允许空 SKU） */
export function toggleSku(list: ProductSelection[], node: RomramNode, skuId: string, next: boolean): ProductSelection[] {
  const sel = findSelection(list, node);
  if (next) {
    if (!sel) return [...list, { modelId: node.modelId, romram: node.romram, skuIds: [skuId] }];
    if (sel.skuIds.includes(skuId)) return list;
    return list.map((s) => (s === sel ? { ...s, skuIds: [...s.skuIds, skuId] } : s));
  }
  if (!sel) return list;
  const rest = sel.skuIds.filter((id) => id !== skuId);
  if (!rest.length) return removeRomram(list, node);
  return list.map((s) => (s === sel ? { ...s, skuIds: rest } : s));
}

/** 触发器/面板展示用：勾选组的显示名（产品名 · ROMRAM；无配置层级只显产品名） */
export function selectionLabel(sel: ProductSelection): string {
  return [modelNameOf(sel.modelId), configTextOf(sel.romram)].filter(Boolean).join(' · ');
}

// ---------------- 统一产品树（第一百一十七轮，选择产品浮窗用） ----------------

/** 统一产品树（全部品牌，含我司；当前国家有数据、可选传产业收窄）：
 *  品牌（我司置顶 → 对比品牌配置顺序 → 其余品牌按首字母顺序排列）→ 系列 → 型号 → 配置（容量升序）。
 *  竞品系列来自维表 series（scripts/series_rules.py 的「代际+产品线」规则）。 */
export function buildProductTree(
  industry?: Industry,
  countryCode: string = getCurrentCountry(),
  platform?: PlatformQuery | null,
): BrandNode[] {
  const pricedSkus = platform !== undefined ? pricedSkuSetForScope(countryCode, platform) : null;
  const rows = dimProduct.filter(
    (p) => productHasDataInCountry(p, countryCode)
      && (industry == null || p.industry === industry)
      && (!pricedSkus || pricedSkus.has(p.sku_id)),
  );
  const ob = ownBrand();
  const configuredRank = brandRankOf(competitorOrder(industry, countryCode));
  const brandRank = (b: string): number => (b === ob ? -1 : configuredRank(b));
  const brands = [...groupBy(rows, (p) => p.brand).entries()].map(([brand, skus]) => {
    const models = groupModels(skus, countryCode, platform ?? null);
    const seriesMap = new Map<string, SeriesNode>();
    for (const m of models) {
      const seriesTitle = (() => {
        const sku = skus.find((s) => modelIdOf(s) === m.modelId);
        return sku ? sku.series : m.label;
      })();
      const key = `${brand}|${seriesTitle}`;
      let node = seriesMap.get(key);
      if (!node) {
        node = { key, title: seriesTitle, models: [], eol: true, latestLaunch: '' };
        seriesMap.set(key, node);
      }
      node.models.push(m);
      if (!m.eol) node.eol = false;
      if (m.launchDate > node.latestLaunch) node.latestLaunch = m.launchDate;
    }
    const series = [...seriesMap.values()].sort(
      (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }),
    );
    return { key: brand, title: brand, series, modelCount: models.length } satisfies BrandNode;
  });
  return brands.sort(
    (a, b) => brandRank(a.key) - brandRank(b.key) || a.key.localeCompare(b.key, 'en'),
  );
}

/** 全产业跨国产品树（专供编辑「公共模板」时的全产业规格回退与「按产品」全产业目录）：
 *  包含本产业在任一国家有数据的全部型号与配置；
 *  · 当前国（及激活渠道）在售者标记 inCurrentCountry=true 并保留当前国现价，排在同系列前列；
 *  · 仅他国在售者标记 inCurrentCountry=false 并附 sellingCountries，排在同系列末尾供跨国检索勾选。 */
export function buildIndustryProductTree(
  industry: Industry,
  countryCode: string = getCurrentCountry(),
  platform?: PlatformQuery | null,
): BrandNode[] {
  const pricedSkus = platform !== undefined ? pricedSkuSetForScope(countryCode, platform) : null;
  const inCurrentScope = (p: DimProduct): boolean =>
    productHasDataInCountry(p, countryCode) && (!pricedSkus || pricedSkus.has(p.sku_id));
  const rows = dimProduct.filter((p) => p.industry === industry && p.countries.length > 0);
  const ob = ownBrand();
  const configuredRank = brandRankOf(competitorOrder(industry, countryCode));
  const brandRank = (b: string): number => (b === ob ? -1 : configuredRank(b));

  const brands = [...groupBy(rows, (p) => p.brand).entries()].map(([brand, skus]) => {
    const models = [...groupBy(skus, (s) => s.model_name).entries()]
      .map(([, modelSkus]) => {
        const modelId = modelIdOf(modelSkus[0]);
        const shown = productDisplayName(modelSkus[0]);
        const modelInCountry = modelSkus.some((p) => productHasDataInCountry(p, countryCode));
        const modelInChannel = modelSkus.some(inCurrentScope);
        const modelCountries = sortCountryCodes(modelSkus.flatMap((s) => s.countries));
        const romrams = [...groupBy(modelSkus, (s) => s.romram).entries()]
          .map(([rom, romSkus]) => {
            const base = buildRomramNode(romSkus, modelId, shown, rom, countryCode, platform ?? null);
            return {
              ...base,
              inCurrentCountry: romSkus.some((p) => productHasDataInCountry(p, countryCode)),
              inCurrentChannel: romSkus.some(inCurrentScope),
              sellingCountries: sortCountryCodes(romSkus.flatMap((s) => s.countries)),
            } satisfies RomramNode;
          })
          .sort((a, b) => compareRomram(a.romram, b.romram));
        const head = modelSkus[0];
        return {
          key: modelId,
          modelId,
          label: shown,
          romrams,
          brand: head.brand,
          launchDate: head.launch_date,
          eol: modelSkus.every((s) => s.eol_date != null),
          inCurrentCountry: modelInCountry,
          inCurrentChannel: modelInChannel,
          sellingCountries: modelCountries,
        } satisfies ModelNode;
      })
      .sort(
        (a, b) =>
          Number(b.inCurrentCountry !== false) - Number(a.inCurrentCountry !== false)
          || Number(b.inCurrentChannel !== false) - Number(a.inCurrentChannel !== false)
          || compareModel(a, b),
      );

    const seriesMap = new Map<string, SeriesNode>();
    for (const m of models) {
      const sku = skus.find((s) => modelIdOf(s) === m.modelId);
      const seriesTitle = sku ? sku.series : m.label;
      const key = `${brand}|${seriesTitle}`;
      let node = seriesMap.get(key);
      if (!node) {
        node = { key, title: seriesTitle, models: [], eol: true, latestLaunch: '' };
        seriesMap.set(key, node);
      }
      node.models.push(m);
      if (!m.eol) node.eol = false;
      if (m.launchDate > node.latestLaunch) node.latestLaunch = m.launchDate;
    }
    const series = [...seriesMap.values()].sort(
      (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }),
    );
    return { key: brand, title: brand, series, modelCount: models.length } satisfies BrandNode;
  });

  return brands.sort(
    (a, b) => brandRank(a.key) - brandRank(b.key) || a.key.localeCompare(b.key, 'en'),
  );
}

const compact = (s: string): string => s.toLowerCase().replace(/\s+/g, '');

/** 树内搜索（选择产品浮窗）：仅按型号名（含传播名）模糊匹配（大小写与空格不敏感）。
 *  命中型号保留其品牌→系列祖先链；无命中返回空数组（调用方显空态）。 */
export function searchProductTree(tree: BrandNode[], query: string): BrandNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return tree;
  const qCompact = compact(q);
  const out: BrandNode[] = [];
  for (const brand of tree) {
    const seriesOut: SeriesNode[] = [];
    for (const s of brand.series) {
      const models = s.models.filter((m) => {
        const raw = m.label.toLowerCase();
        return raw.includes(q) || compact(m.label).includes(qCompact);
      });
      if (!models.length) continue;
      seriesOut.push({ ...s, models });
    }
    if (seriesOut.length) {
      out.push({ ...brand, series: seriesOut, modelCount: seriesOut.reduce((n, s) => n + s.models.length, 0) });
    }
  }
  return out;
}

// ---------------- 档位筛选（第一百二十三轮：档位融入选择产品浮窗） ----------------

/** 该国某产业实际存在的价格档位（高→低；配置行去重，阶梯外档位殿后按代码序）。
 *  浮窗「档位」下拉的选项来源——只列有产品的档位，避免空选项。 */
export function tiersOfScope(
  industry?: Industry,
  countryCode: string = getCurrentCountry(),
  platform?: PlatformQuery | null,
  includeCrossCountry = false,
): string[] {
  const pricedSkus = platform !== undefined ? pricedSkuSetForScope(countryCode, platform) : null;
  const present = new Set<string>();
  for (const p of dimProduct) {
    if (industry != null && p.industry !== industry) continue;
    if (productHasDataInCountry(p, countryCode) && (!pricedSkus || pricedSkus.has(p.sku_id))) {
      present.add(tierOf(p, countryCode));
    } else if (includeCrossCountry && p.countries.length > 0) {
      present.add(tierOf(p));
    }
  }
  const ladder = industry == null ? [] : [...tierOrderOf(industry)].reverse(); // 阶梯序高→低
  const rest = [...present].filter((t) => !ladder.includes(t)).sort();
  return [...ladder.filter((t) => present.has(t)), ...rest];
}

/** 档位筛选树（配置级档位：tier_by_country 分国优先，同型号不同配置可跨档）——
 *  品牌/系列/型号列只留含该档配置者，配置列只列该档配置；空层整链剪除。
 *  与树内搜索可叠加（先档位后搜索，两者都是纯剪枝）。 */
export function filterProductTreeByTier(
  tree: BrandNode[],
  tier: string,
  countryCode: string = getCurrentCountry(),
  includeCrossCountry = false,
): BrandNode[] {
  const hitKeys = new Set<string>();
  for (const p of dimProduct) {
    if (productHasDataInCountry(p, countryCode)) {
      if (tierOf(p, countryCode) === tier) hitKeys.add(`${modelIdOf(p)}|${p.romram}`);
    } else if (includeCrossCountry && p.countries.length > 0) {
      if (tierOf(p) === tier) hitKeys.add(`${modelIdOf(p)}|${p.romram}`);
    }
  }
  const out: BrandNode[] = [];
  for (const brand of tree) {
    const seriesOut: SeriesNode[] = [];
    for (const s of brand.series) {
      const models = s.models
        .map((m) => ({ ...m, romrams: m.romrams.filter((r) => hitKeys.has(r.key)) }))
        .filter((m) => m.romrams.length > 0);
      if (models.length) seriesOut.push({ ...s, models });
    }
    if (seriesOut.length) {
      out.push({ ...brand, series: seriesOut, modelCount: seriesOut.reduce((n, s) => n + s.models.length, 0) });
    }
  }
  return out;
}
