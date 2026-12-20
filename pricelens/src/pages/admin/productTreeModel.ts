// ============================================================
// 数据管理台 · 产品树模型（B1，纯函数，可单测）。
// 旧产品树（buildProductTree，供回归与既有单测）：国家 → 产业 → 品牌 → 系列 → 型号 → 配置
// （型号无配置时型号即叶子）。每个节点两项计数：
//  · 价格行数 = 价格主表行数（事实行与主表 1:1，取数据包事实行计数，按 SKU → 产品属性归位）；
//  · 监控链接数 = 链接运营表该节点下「链接1–链接12」非空单元格个数。
// 2026-12-02 起页面改用「产品覆盖矩阵」（buildCoverageMatrix / coverageDetail / searchCoverage，
// 见文件尾部）：行 = 品牌（可展开系列 → 型号）、列 = 国家（中文名），点格子直接出明细，
// 不再逐层点开。两套共用同一数据口径。
// 节点过滤条件（NodeFilter）对两张表用同一口径；单测保证「节点链接数 = 对链接运营表按同一过滤直接计数」。
// 通用规则：不按具体型号 / 品牌 / 国家分支；国家顺序 = 国家默认平台表行序（dimRegion.sort）。
// ============================================================
import { productConfig } from '../../dataModel/productConfig';
import type { DimChannel, DimProduct, DimRegion, FactPriceWeekly } from '../../dataModel/types';
import { minPriceOfRows } from '../../dataModel/aggregate';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import { productDisplayName } from '../../dataModel/displayName';
import { fetchAllRows, type TableRow } from '../../data/adminApi';
import { isServiceMode } from '../../data/serviceMode';
import { AUTH_CHANGED_EVENT } from '../../auth/session';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';

export const TREE_LEVELS = ['国家', '产业', '品牌', '系列', '型号', '配置'] as const;
export type TreeLevel = (typeof TREE_LEVELS)[number];

/** 节点过滤：从根到该节点的各层取值（缺省 = 不限） */
export type NodeFilter = Partial<Record<TreeLevel, string>>;

export const LEGACY_LINK_COLS = Array.from({ length: 12 }, (_, i) => `链接${i + 1}`);
const CONFIG_COLS = ['配置1', '配置2', '配置3', '配置4', '配置5'];

/** 从链接运营表行提取有效监控 URL（2026-12-07 改为单链接列「链接」，兼容旧 链接1..12 测试夹具） */
export function linkUrlsOf(r: TableRow): string[] {
  const single = (r['链接'] ?? '').trim();
  if (single) return [single];
  const out: string[] = [];
  for (const c of LEGACY_LINK_COLS) {
    const u = (r[c] ?? '').trim();
    if (u) out.push(u);
  }
  return out;
}

/** 由产品维表建 产业|品牌|型号 → 系列 索引（新版 15 列链接运营表不再冗余存「系列」列） */
export function buildSeriesLookup(products: readonly DimProduct[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const p of products) {
    const s = (p.series ?? '').trim();
    if (!s) continue;
    const ind = INDUSTRY_LABELS[p.industry] ?? p.industry;
    const k1 = [ind, p.brand, p.model_name].join(SEP);
    if (!map.has(k1)) map.set(k1, s);
    const k2 = ['', p.brand, p.model_name].join(SEP);
    if (!map.has(k2)) map.set(k2, s);
  }
  return map;
}

/** 配置键 = 配置1–5 非空值以「 / 」连接（与打包 romram 同一规则）；全空 = ''（型号即叶子） */
export function configKeyOf(parts: (string | null | undefined)[]): string {
  return parts.map((x) => (x ?? '').trim()).filter(Boolean).join(' / ');
}

function dimProductConfigKey(p: DimProduct): string {
  if (p.romram && p.romram !== '—') return p.romram;
  return configKeyOf(productConfig(p));
}

export interface LinkItem {
  rowId: string;
  /** 该链接在树上的 6 层路径（国家 / 产业 / 品牌 / 系列 / 型号 / 配置） */
  path: string[];
  country: string;
  platform: string;
  brand: string;
  model: string;
  config: string;
  url: string;
  rows: number;
}

/** 一条事实 / 链接行在树上的位置（6 层取值） */
type Path = [string, string, string, string, string, string];

export interface TreeNode {
  key: string;
  level: TreeLevel;
  name: string;
  /** 根到本节点的过滤条件 */
  filter: NodeFilter;
  priceRows: number;
  links: number;
  /** 采到价格的平台 */
  platforms: Set<string>;
  /** 最近有价周（YYYYWW） */
  latestWeek: string;
  children: Map<string, TreeNode>;
}

export interface ProductTree {
  roots: TreeNode[];
  byKey: Map<string, TreeNode>;
  linkItems: LinkItem[];
}

const SEP = '\u001f';

function newNode(level: TreeLevel, name: string, filter: NodeFilter, key: string): TreeNode {
  return { key, level, name, filter, priceRows: 0, links: 0, platforms: new Set(), latestWeek: '', children: new Map() };
}

/** 链接运营表行 → 路径；产业列是中文（手机 / 平板…），与事实行产业代码经 INDUSTRY_LABELS 对齐 */
export function linkPathOf(r: TableRow, seriesByModel?: Map<string, string>): Path {
  const ind = (r['产业'] ?? '').trim();
  const brand = (r['品牌'] ?? '').trim();
  const model = (r['型号'] ?? '').trim();
  const series =
    (r['系列'] ?? '').trim() ||
    seriesByModel?.get([ind, brand, model].join(SEP)) ||
    seriesByModel?.get(['', brand, model].join(SEP)) ||
    '';
  return [r['国家'] ?? '', ind, brand, series, model, configKeyOf(CONFIG_COLS.map((c) => r[c]))];
}

export function linkCountOf(r: TableRow): number {
  return linkUrlsOf(r).length;
}

/** 行是否落在节点过滤内（链接运营表口径）——单测与右侧清单共用 */
export function linkRowMatches(r: TableRow, f: NodeFilter, seriesByModel?: Map<string, string>): boolean {
  const p = linkPathOf(r, seriesByModel);
  return TREE_LEVELS.every((lv, i) => f[lv] == null || f[lv] === p[i]);
}

export function buildProductTree(input: {
  regions: DimRegion[];
  products: DimProduct[];
  channels: DimChannel[];
  facts: FactPriceWeekly[];
  linkRows: TableRow[];
}): ProductTree {
  const byKey = new Map<string, TreeNode>();
  const rootMap = new Map<string, TreeNode>();
  const touch = (path: Path): TreeNode[] => {
    const chain: TreeNode[] = [];
    let level = rootMap;
    const filter: NodeFilter = {};
    let key = '';
    for (let i = 0; i < TREE_LEVELS.length; i++) {
      const lv = TREE_LEVELS[i];
      const name = path[i];
      if (lv === '配置' && !name) break; // 无配置：型号即叶子
      filter[lv] = name;
      key = key ? `${key}${SEP}${name}` : name;
      let node = level.get(name);
      if (!node) {
        node = newNode(lv, name, { ...filter }, key);
        level.set(name, node);
        byKey.set(key, node);
      }
      chain.push(node);
      level = node.children;
    }
    return chain;
  };

  const productBy = new Map(input.products.map((p) => [p.sku_id, p]));
  const platformBy = new Map(input.channels.map((c) => [c.channel_id, c.platform]));
  for (const f of input.facts) {
    const p = productBy.get(f.sku_id);
    if (!p) continue;
    const path: Path = [
      f.country_code,
      INDUSTRY_LABELS[p.industry] ?? p.industry,
      p.brand,
      p.series,
      p.model_name,
      dimProductConfigKey(p),
    ];
    const platform = platformBy.get(f.channel_id) ?? '';
    for (const n of touch(path)) {
      n.priceRows += 1;
      if (platform) n.platforms.add(platform);
      if (f.price_local != null && f.week_id > n.latestWeek) n.latestWeek = f.week_id;
    }
  }

  const seriesByModel = buildSeriesLookup(input.products);
  const linkItems: LinkItem[] = [];
  for (const r of input.linkRows) {
    const urls = linkUrlsOf(r);
    const count = urls.length;
    const path = linkPathOf(r, seriesByModel);
    for (const n of touch(path)) n.links += count;
    for (const url of urls) {
      linkItems.push({
        rowId: r['行ID'] ?? '',
        path,
        country: path[0],
        platform: r['平台'] ?? '',
        brand: path[2],
        model: path[4],
        config: path[5],
        url,
        rows: Number(r['采集行数']) || 0,
      });
    }
  }

  const countryOrder = new Map([...input.regions].sort((a, b) => a.sort - b.sort).map((r, i) => [r.country_code, i]));
  const roots = [...rootMap.values()].sort(
    (a, b) => (countryOrder.get(a.name) ?? 1e9) - (countryOrder.get(b.name) ?? 1e9) || a.name.localeCompare(b.name),
  );
  return { roots, byKey, linkItems };
}

/** 型号名规范化键（与服务端 nk 同口径：NFKC → 小写 → 去空白与标点，+ 号保留） */
export function nk(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/英寸/g, '')
    .replace(/[\s–—/\\()（）[\]【】"'“”‘’,，.。·:：;；|、\-_`]+/g, '');
}

/** 搜索：型号名 nk 包含查询 nk 的型号节点 key 列表（含其祖先，用于自动展开） */
export function searchModels(tree: ProductTree, query: string, limit = 200): { matches: string[]; expand: string[] } {
  const q = nk(query);
  if (!q) return { matches: [], expand: [] };
  const matches: string[] = [];
  const expand = new Set<string>();
  for (const [key, n] of tree.byKey) {
    if (n.level !== '型号' || !nk(n.name).includes(q)) continue;
    matches.push(key);
    const parts = key.split(SEP);
    for (let i = 1; i < parts.length; i++) expand.add(parts.slice(0, i).join(SEP));
    if (matches.length >= limit) break;
  }
  return { matches, expand: [...expand] };
}

export function nodeLinkItems(tree: ProductTree, f: NodeFilter): LinkItem[] {
  return tree.linkItems.filter((it) => TREE_LEVELS.every((lv, i) => f[lv] == null || f[lv] === it.path[i]));
}

let cachedAdminTreeRows: TableRow[] = [];
let adminTreeRowsLoaded = false;
let adminTreeRowsGeneration = 0;
let inFlightAdminTreeLoad: Promise<readonly TableRow[]> | null = null;

/** 失效管理台「产品树」行缓存（配置包刷新 / 会话切换 / 数据包作用域切换时自动失效） */
export function invalidateAdminTreeRowsCache(): void {
  cachedAdminTreeRows = [];
  adminTreeRowsLoaded = false;
  inFlightAdminTreeLoad = null;
  adminTreeRowsGeneration += 1;
}

if (typeof window !== 'undefined') {
  window.addEventListener(CONFIG_CHANGED_EVENT, invalidateAdminTreeRowsCache);
  window.addEventListener(AUTH_CHANGED_EVENT, invalidateAdminTreeRowsCache);
  window.addEventListener('lpl:loaded-pack-scope', invalidateAdminTreeRowsCache);
}

/** 缓存管理台最新读取的「产品树」行，供竞品对标与默认呈现即时识别 0 价格待上市新品 */
export function setCachedAdminTreeRows(rows: readonly TableRow[] | null | undefined): void {
  if (!rows || rows.length === 0) {
    cachedAdminTreeRows = [];
    adminTreeRowsLoaded = false;
    inFlightAdminTreeLoad = null;
    adminTreeRowsGeneration += 1;
    return;
  }
  cachedAdminTreeRows = [...rows];
  adminTreeRowsLoaded = true;
  inFlightAdminTreeLoad = null;
}

export function getCachedAdminTreeRows(): readonly TableRow[] {
  return cachedAdminTreeRows;
}

/** 按需拉取并缓存管理台「产品树」行（并发在途去重；深链直达竞品对标 / 默认呈现无需先打开产品覆盖） */
export function ensureAdminTreeRowsLoaded(): Promise<readonly TableRow[]> {
  if (!isServiceMode()) return Promise.resolve(cachedAdminTreeRows);
  if (adminTreeRowsLoaded) return Promise.resolve(cachedAdminTreeRows);
  if (inFlightAdminTreeLoad) return inFlightAdminTreeLoad;
  const gen = adminTreeRowsGeneration;
  const task = fetchAllRows('产品树')
    .then((r) => {
      if (gen === adminTreeRowsGeneration) {
        cachedAdminTreeRows = r?.rows ? [...r.rows] : [];
        adminTreeRowsLoaded = true;
      }
      return cachedAdminTreeRows as readonly TableRow[];
    })
    .catch(() => cachedAdminTreeRows as readonly TableRow[])
    .finally(() => {
      if (inFlightAdminTreeLoad === task) inFlightAdminTreeLoad = null;
    });
  inFlightAdminTreeLoad = task;
  return task;
}

export interface ZeroPriceTreeEntry {
  rowId: string;
  industry: string;
  brand: string;
  series: string;
  model: string;
  marketingName: string;
  cfg1: string;
  cfg2: string;
  cfg3: string;
  cfg4: string;
  cfg5: string;
  config: string;
  prevGen: string;
  own: boolean;
}

/** 提取没有任何价格事实行的「产品树」预录入新品/新规格（跳过已有价格型号的空配置占位行） */
export function extractZeroPriceTreeEntries(input: {
  products: readonly DimProduct[];
  facts: readonly FactPriceWeekly[];
  treeRows?: readonly TableRow[];
  industry?: string;
}): ZeroPriceTreeEntry[] {
  const productBy = new Map(input.products.map((p) => [p.sku_id, p]));
  const ownBrands = new Set(input.products.filter((p) => p.is_own).map((p) => p.brand.toUpperCase()));
  ownBrands.add('HUAWEI');
  const pricedModels = new Set<string>();
  const pricedModelConfigs = new Set<string>();

  for (const f of input.facts) {
    if (f.price_local == null) continue;
    const p = productBy.get(f.sku_id);
    if (!p) continue;
    const ind = INDUSTRY_LABELS[p.industry] ?? p.industry;
    const cfg = dimProductConfigKey(p);
    pricedModels.add([ind, p.brand.toUpperCase(), nk(p.model_name)].join(SEP));
    pricedModelConfigs.add([ind, p.brand.toUpperCase(), nk(p.model_name), cfg].join(SEP));
  }

  const seen = new Set<string>();
  const out: ZeroPriceTreeEntry[] = [];

  for (const r of input.treeRows ?? []) {
    const ind = (r['产业'] ?? '').trim();
    const brand = (r['品牌'] ?? '').trim();
    const model = (r['型号'] ?? '').trim();
    if (!ind || !brand || !model) continue;
    if (input.industry && ind !== input.industry) continue;
    const cfg1 = (r['配置1'] ?? '').trim();
    const cfg2 = (r['配置2'] ?? '').trim();
    const cfg3 = (r['配置3'] ?? '').trim();
    const cfg4 = (r['配置4'] ?? '').trim();
    const cfg5 = (r['配置5'] ?? '').trim();
    const cfg = configKeyOf([cfg1, cfg2, cfg3, cfg4, cfg5]);
    const mk = [ind, brand.toUpperCase(), nk(model)].join(SEP);
    const mck = [ind, brand.toUpperCase(), nk(model), cfg].join(SEP);
    const modelHasPrice = pricedModels.has(mk);
    if (modelHasPrice && (!cfg || pricedModelConfigs.has(mck))) continue;
    if (seen.has(mck)) continue;
    seen.add(mck);
    out.push({
      rowId: (r['行ID'] ?? '').trim(),
      industry: ind,
      brand,
      series: (r['系列'] ?? '').trim(),
      model,
      marketingName: (r['传播名'] ?? '').trim(),
      cfg1,
      cfg2,
      cfg3,
      cfg4,
      cfg5,
      config: cfg,
      prevGen: (r['上一代产品'] ?? '').trim(),
      own: ownBrands.has(brand.toUpperCase()),
    });
  }

  for (const p of input.products) {
    if (p.countries.length > 0) continue;
    const ind = INDUSTRY_LABELS[p.industry] ?? p.industry;
    if (input.industry && ind !== input.industry) continue;
    const cfg = dimProductConfigKey(p);
    const mk = [ind, p.brand.toUpperCase(), nk(p.model_name)].join(SEP);
    const mck = [ind, p.brand.toUpperCase(), nk(p.model_name), cfg].join(SEP);
    if (pricedModels.has(mk) && (!cfg || pricedModelConfigs.has(mck))) continue;
    if (seen.has(mck)) continue;
    seen.add(mck);
    const [cfg1, cfg2, cfg3, cfg4, cfg5] = productConfig(p);
    out.push({
      rowId: '',
      industry: ind,
      brand: p.brand,
      series: (p.series ?? '').trim(),
      model: p.model_name,
      marketingName: (p.marketing_name ?? '').trim(),
      cfg1, cfg2, cfg3, cfg4, cfg5,
      config: cfg,
      prevGen: '',
      own: p.is_own || ownBrands.has(p.brand.toUpperCase()),
    });
  }

  return out;
}

// ============================================================
// 产品覆盖矩阵（2026-12-02 重做，替代逐层树）：行 = 品牌（可展开 系列 → 型号），
// 列 = 国家（中文名，按国家默认平台表顺序）；格子 = 该行在该国有价格数据的计数
// （品牌 / 系列行 = 型号数，型号行 = 配置数），空 = 留空。点格子 → 明细（型号 × 配置：
// 在采平台、监控链接、价格行数、最近有价周）。纯函数、可单测；通用规则不按品牌 / 国家分支。
// ============================================================

/** 一个平台在指定「型号 × 配置 × 国家」下的统计（C-34：避免明细拆平台行重复显示整款合计） */
export interface CoveragePlatformStat {
  priceRows: number;
  latestWeek: string;
}

/** 一个「型号 × 配置」在一个国家的事实（价格行 + 链接） */
export interface CoverageUnitCell {
  priceRows: number;
  platforms: string[];
  latestWeek: string;
  links: { platform: string; url: string }[];
  platformStats: Map<string, CoveragePlatformStat>;
}

/** 明细单元：型号 × 配置（该国） */
export interface CoverageUnit {
  brand: string;
  series: string;
  model: string;
  /** 显示名 = 传播名 ‖ 型号（Eason 2026-12-02 第六轮⑥；匹配键仍是 model） */
  modelDisplay: string;
  /** configKeyOf（cat1 / cat2 / cat3 以「 / 」连接）；型号无配置 = '' */
  config: string;
  /** 是否我司品牌（产品树「是否我司 = 是」，通用规则不写品牌名） */
  own: boolean;
  /** 产品树已录入但尚未导入任何价格事实 */
  preLaunch?: boolean;
  cells: Map<string, CoverageUnitCell>;
}

export interface CoverageCell {
  /** 品牌 / 系列行 = 有价型号数；型号行恒 1 */
  models: number;
  /** 型号行 = 有价配置数 */
  configs: number;
  priceRows: number;
  links: number;
}

export interface CoverageRow {
  key: string;
  level: '品牌' | '系列' | '型号';
  name: string;
  /** 显示名：品牌 = 品牌显示名；型号 = 传播名 ‖ 型号（第六轮⑥）；系列原样 */
  display: string;
  own: boolean;
  /** 型号行：产品树已录入但全国家暂无任何价格数据 */
  preLaunch?: boolean;
  cells: Map<string, CoverageCell>;
  children: CoverageRow[];
}

export interface CoverageMatrix {
  /** 列：启用国家（默认平台表序），含中文名 */
  countries: { code: string; name: string }[];
  rows: CoverageRow[];
  units: CoverageUnit[];
}

/** 覆盖矩阵（industry = 中文产业名，'' = 全部；行品牌我司置顶，其余按名称自然序） */
export function buildCoverageMatrix(input: {
  regions: DimRegion[];
  products: DimProduct[];
  channels: DimChannel[];
  facts: FactPriceWeekly[];
  linkRows: TableRow[];
  industry: string;
  treeRows?: readonly TableRow[];
}): CoverageMatrix {
  const productBy = new Map(input.products.map((p) => [p.sku_id, p]));
  const platformBy = new Map(input.channels.map((c) => [c.channel_id, c.platform]));
  const ownBrands = new Set(input.products.filter((p) => p.is_own).map((p) => p.brand));
  // 型号显示名（传播名 ‖ 型号，第六轮⑥）：brand|series|model → display；品牌显示名由页面 brandLabelOf 承担
  const modelDisplay = new Map<string, string>();
  for (const p of input.products) {
    const k = [p.brand, p.series, p.model_name].join(SEP);
    if (!modelDisplay.has(k)) modelDisplay.set(k, productDisplayName(p));
  }
  const displayOf = (brand: string, series: string, name: string): string => modelDisplay.get([brand, series, name].join(SEP)) ?? name;

  // 型号 × 配置 单元（只收有价或链接的）
  const unitKeyOf = (brand: string, series: string, model: string, config: string): string => [brand, series, model, config].join(SEP);
  const units = new Map<string, CoverageUnit>();
  const unitOf = (brand: string, series: string, model: string, config: string, own: boolean): CoverageUnit => {
    const k = unitKeyOf(brand, series, model, config);
    let u = units.get(k);
    if (!u) {
      u = { brand, series, model, modelDisplay: displayOf(brand, series, model), config, own, cells: new Map() };
      units.set(k, u);
    }
    return u;
  };
  const cellOf = (u: CoverageUnit, cc: string): CoverageUnitCell => {
    let c = u.cells.get(cc);
    if (!c) {
      c = { priceRows: 0, platforms: [], latestWeek: '', links: [], platformStats: new Map() };
      u.cells.set(cc, c);
    }
    return c;
  };

  for (const f of input.facts) {
    const p = productBy.get(f.sku_id);
    if (!p) continue;
    const industryLabel = INDUSTRY_LABELS[p.industry] ?? p.industry;
    if (input.industry && industryLabel !== input.industry) continue;
    const platform = platformBy.get(f.channel_id) ?? '';
    const platKey = platform.trim() || '未标注平台';
    const u = unitOf(p.brand, p.series, p.model_name, dimProductConfigKey(p), ownBrands.has(p.brand));
    const c = cellOf(u, f.country_code);
    c.priceRows += 1;
    if (platform && !c.platforms.includes(platform)) c.platforms.push(platform);
    if (f.price_local != null && f.week_id > c.latestWeek) c.latestWeek = f.week_id;
    let ps = c.platformStats.get(platKey);
    if (!ps) {
      ps = { priceRows: 0, latestWeek: '' };
      c.platformStats.set(platKey, ps);
    }
    ps.priceRows += 1;
    if (f.price_local != null && f.week_id > ps.latestWeek) ps.latestWeek = f.week_id;
  }

  const seriesByModel = buildSeriesLookup(input.products);
  for (const r of input.linkRows) {
    if (input.industry && (r['产业'] ?? '') !== input.industry) continue;
    const cc = r['国家'] ?? '';
    const path = linkPathOf(r, seriesByModel);
    for (const url of linkUrlsOf(r)) {
      const u = unitOf(path[2], path[3], path[4], path[5], ownBrands.has(path[2]));
      cellOf(u, cc).links.push({ platform: r['平台'] ?? '', url });
    }
  }

  if (input.treeRows?.length) {
    const zeroEntries = extractZeroPriceTreeEntries({
      products: input.products,
      facts: input.facts,
      treeRows: input.treeRows,
      industry: input.industry,
    });
    for (const z of zeroEntries) {
      if (z.own) ownBrands.add(z.brand);
      const dk = [z.brand, z.series, z.model].join(SEP);
      if (!modelDisplay.has(dk)) modelDisplay.set(dk, z.marketingName || z.model);
      const k = unitKeyOf(z.brand, z.series, z.model, z.config);
      if (!units.has(k)) {
        const u = unitOf(z.brand, z.series, z.model, z.config, z.own);
        u.preLaunch = true;
      }
    }
  }

  // 行树：品牌 → 系列 → 型号；格子自单元聚合（models = 有价型号数，configs = 有价配置数）
  const agg = (): { models: Set<string>; configs: Set<string>; priceRows: number; links: number } => ({
    models: new Set(),
    configs: new Set(),
    priceRows: 0,
    links: 0,
  });
  const brandAgg = new Map<string, Map<string, ReturnType<typeof agg>>>();
  const seriesAgg = new Map<string, Map<string, ReturnType<typeof agg>>>();
  const modelAgg = new Map<string, Map<string, ReturnType<typeof agg>>>();
  const add = (store: Map<string, Map<string, ReturnType<typeof agg>>>, key: string, cc: string, modelKey: string | null, configKey: string | null, priceRows: number, links: number): void => {
    let perCc = store.get(key);
    if (!perCc) store.set(key, (perCc = new Map()));
    let a = perCc.get(cc);
    if (!a) perCc.set(cc, (a = agg()));
    a.priceRows += priceRows;
    a.links += links;
    if (modelKey) a.models.add(modelKey);
    if (configKey) a.configs.add(configKey);
  };
  for (const u of units.values()) {
    for (const [cc, c] of u.cells) {
      const modelKey = [u.brand, u.series, u.model].join(SEP);
      const cfgKey = u.config || '—';
      const links = c.links.length;
      if (c.priceRows > 0) {
        // 型号 / 配置计数只看有价格数据的；链接数按全部归位单元格（与旧产品树口径一致）
        add(brandAgg, u.brand, cc, modelKey, null, c.priceRows, links);
        add(seriesAgg, [u.brand, u.series].join(SEP), cc, modelKey, null, c.priceRows, links);
        add(modelAgg, modelKey, cc, u.model, cfgKey, c.priceRows, links);
      } else if (links > 0) {
        // 只有链接、没有价格的产品：链接计入格子链接数，但不占型号 / 配置计数
        add(brandAgg, u.brand, cc, null, null, 0, links);
        add(seriesAgg, [u.brand, u.series].join(SEP), cc, null, null, 0, links);
        add(modelAgg, modelKey, cc, null, null, 0, links);
      }
    }
  }
  const cellsOf = (store: Map<string, Map<string, ReturnType<typeof agg>>>, key: string): Map<string, CoverageCell> => {
    const out = new Map<string, CoverageCell>();
    for (const [cc, a] of store.get(key) ?? []) out.set(cc, { models: a.models.size, configs: a.configs.size, priceRows: a.priceRows, links: a.links });
    return out;
  };

  const seriesByBrand = new Map<string, Set<string>>();
  const modelsBySeries = new Map<string, Set<string>>();
  const modelOwn = new Map<string, boolean>();
  const modelHasPricedOrLinked = new Set<string>();
  const modelHasPreLaunch = new Set<string>();
  for (const u of units.values()) {
    let s = seriesByBrand.get(u.brand);
    if (!s) seriesByBrand.set(u.brand, (s = new Set()));
    s.add(u.series);
    const sk = [u.brand, u.series].join(SEP);
    let m = modelsBySeries.get(sk);
    if (!m) modelsBySeries.set(sk, (m = new Set()));
    m.add(u.model);
    const mk = [u.brand, u.series, u.model].join(SEP);
    modelOwn.set(mk, u.own);
    if (u.preLaunch) modelHasPreLaunch.add(mk);
    if (u.cells.size > 0) modelHasPricedOrLinked.add(mk);
  }

  const compareSeriesName = (a: string, b: string): number => {
    if (!a && !b) return 0;
    if (!a) return 1;
    if (!b) return -1;
    return a.localeCompare(b, 'en', { numeric: true });
  };
  const buildModelRows = (brand: string, series: string): CoverageRow[] => {
    const sk = [brand, series].join(SEP);
    return [...(modelsBySeries.get(sk) ?? [])].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).map((model) => {
      const mk = [brand, series, model].join(SEP);
      const isPreLaunch = modelHasPreLaunch.has(mk) && !modelHasPricedOrLinked.has(mk);
      return {
        key: mk,
        level: '型号' as const,
        name: model,
        display: displayOf(brand, series, model),
        own: modelOwn.get(mk) ?? false,
        ...(isPreLaunch ? { preLaunch: true } : {}),
        cells: cellsOf(modelAgg, mk),
        children: [] as CoverageRow[],
      };
    });
  };
  const rows: CoverageRow[] = [...seriesByBrand.keys()]
    .sort((a, b) => Number(ownBrands.has(b)) - Number(ownBrands.has(a)) || a.localeCompare(b, 'en', { numeric: true }))
    .map((brand) => {
      const seriesList = [...(seriesByBrand.get(brand) ?? [])].sort(compareSeriesName);
      const onlyBlankSeries = seriesList.length === 1 && seriesList[0] === '';
      return {
        key: brand,
        level: '品牌' as const,
        name: brand,
        display: brand,
        own: ownBrands.has(brand),
        cells: cellsOf(brandAgg, brand),
        children: onlyBlankSeries
          ? buildModelRows(brand, '')
          : seriesList.map((series) => {
              const sk = [brand, series].join(SEP);
              return {
                key: sk,
                level: '系列' as const,
                name: series,
                display: series || '未指定系列',
                own: ownBrands.has(brand),
                cells: cellsOf(seriesAgg, sk),
                children: buildModelRows(brand, series),
              };
            }),
      };
    });

  const countries = [...input.regions]
    .filter((r) => r.enabled)
    .sort((a, b) => a.sort - b.sort)
    .map((r) => ({ code: r.country_code, name: r.country_name }));
  return { countries, rows, units: [...units.values()] };
}

/** 按 key 找行（品牌 / 系列 / 型号） */
export function findCoverageRow(rows: readonly CoverageRow[], key: string): CoverageRow | null {
  for (const r of rows) {
    if (r.key === key) return r;
    const hit = findCoverageRow(r.children, key);
    if (hit) return hit;
  }
  return null;
}

/** 点格子后的明细（该行范围 × 国家）：型号 × 配置，含价格事实与链接；有价或有链接都列出 */
export function coverageDetail(matrix: CoverageMatrix, rowKey: string, country: string): CoverageUnit[] {
  const prefix = rowKey === '' ? '' : `${rowKey}${SEP}`;
  return matrix.units
    .filter((u) => `${u.brand}${SEP}${u.series}${SEP}${u.model}${SEP}`.startsWith(prefix) && u.cells.has(country))
    .sort((a, b) => a.model.localeCompare(b.model, 'en', { numeric: true }) || a.config.localeCompare(b.config, 'en', { numeric: true }));
}

/** 覆盖矩阵搜索（型号 nk 模糊）：命中型号行 key + 需要展开 / 显示的祖先 key 集合 */
export function searchCoverage(matrix: CoverageMatrix, query: string, limit = 300): Set<string> {
  const q = nk(query);
  const out = new Set<string>();
  if (!q) return out;
  let n = 0;
  for (const brand of matrix.rows) {
    for (const child of brand.children) {
      if (child.level === '型号') {
        if (!nk(child.name).includes(q) && !nk(child.display).includes(q)) continue;
        out.add(brand.key);
        out.add(child.key);
        if (++n >= limit) return out;
      } else {
        for (const model of child.children) {
          if (!nk(model.name).includes(q) && !nk(model.display).includes(q)) continue;
          out.add(brand.key);
          out.add(child.key);
          out.add(model.key);
          if (++n >= limit) return out;
        }
      }
    }
  }
  return out;
}

// ============================================================
// 按国家视角（2026-12-02 第六轮②，Eason）：先选国家（地区部 → 国家双层筛选器）再看产品——
// 主体 = 该国（该产业）的品牌产品树：品牌（我司置顶 + 我司标）→ 系列 → 型号
// （显示名 = 传播名 ‖ 型号）→ 配置，配置行 = 该国的采集链接 + 价格行数 / 最新有价周 +
// 最新价（本币，最新有价周内最低一条，与主图取最低同口径）。纯函数、可单测；
// 通用规则不按品牌 / 国家分支。
// ============================================================

/** 单个平台在指定「型号 × 配置」下的独立行事实（Eason 2026-12-03：平台作为独立字段在产品下方拆行显示） */
export interface CountryPlatformEntry {
  platform: string;
  priceRows: number;
  latestWeek: string;
  latestPrice: number | null;
  links: string[];
}

/** 一条「型号 × 配置」在指定国家的采集事实 */
export interface CountryUnit {
  brand: string;
  series: string;
  model: string;
  /** 显示名 = 传播名 ‖ 型号（第六轮⑥） */
  modelDisplay: string;
  /** configKeyOf；型号无配置 = '' */
  config: string;
  /** 产品树表的产业中文（传播名写回 / 链接表对齐用） */
  industry: string;
  /** 产品树预录入尚未导入价格 */
  preLaunch?: boolean;
  priceRows: number;
  platforms: string[];
  latestWeek: string;
  /** 最新有价周内的最低本币价；该单元无价 = null */
  latestPrice: number | null;
  links: { platform: string; url: string }[];
  /** 按平台拆开的独立明细（按价格行数降序、名称升序） */
  platformEntries: CountryPlatformEntry[];
}

export interface CountryNode {
  key: string;
  level: '品牌' | '系列' | '型号';
  name: string;
  /** 显示名：品牌 = 品牌键（页面再翻显示名）；型号 = 传播名 ‖ 型号 */
  display: string;
  own: boolean;
  /** 产品树表的产业中文（型号级；品牌 / 系列级取首个子节点的） */
  industry: string;
  /** 型号级：产品树已录入但暂无任何价格行 */
  preLaunch?: boolean;
  priceRows: number;
  latestWeek: string;
  /** 有价格数据的型号 / 配置数（只有链接的单元不占计数，与覆盖矩阵同口径） */
  models: number;
  configs: number;
  children: CountryNode[];
  /** 型号行挂该国的全部单元（配置行数据） */
  units: CountryUnit[];
}

export interface CountryTree {
  country: string;
  countryName: string;
  brands: CountryNode[];
  /** 展平（型号 × 配置，按 名称 → 配置 排序），明细 / 计数用 */
  units: CountryUnit[];
}

/** 该国（可再限产业）的品牌产品树 */
export function buildCountryTree(input: {
  country: string;
  /** 中文产业名（'' = 全部产业） */
  industry: string;
  regions: DimRegion[];
  products: DimProduct[];
  channels: DimChannel[];
  facts: FactPriceWeekly[];
  linkRows: TableRow[];
  treeRows?: readonly TableRow[];
}): CountryTree {
  const productBy = new Map(input.products.map((p) => [p.sku_id, p]));
  const platformBy = new Map(input.channels.map((c) => [c.channel_id, c.platform]));
  const ownBrands = new Set(input.products.filter((p) => p.is_own).map((p) => p.brand));
  const modelDisplay = new Map<string, string>();
  for (const p of input.products) {
    const k = [p.brand, p.series, p.model_name].join(SEP);
    if (!modelDisplay.has(k)) modelDisplay.set(k, productDisplayName(p));
  }

  const units = new Map<string, CountryUnit>();
  const platMapByUnit = new Map<string, Map<string, CountryPlatformEntry>>();
  const unitOf = (brand: string, series: string, model: string, config: string, industry: string): CountryUnit => {
    const k = [brand, series, model, config].join(SEP);
    let u = units.get(k);
    if (!u) {
      u = {
        brand,
        series,
        model,
        modelDisplay: modelDisplay.get([brand, series, model].join(SEP)) ?? model,
        config,
        industry,
        priceRows: 0,
        platforms: [],
        latestWeek: '',
        latestPrice: null,
        links: [],
        platformEntries: [],
      };
      units.set(k, u);
      platMapByUnit.set(k, new Map());
    }
    return u;
  };
  const platEntryOf = (u: CountryUnit, rawPlat: string): CountryPlatformEntry => {
    const k = [u.brand, u.series, u.model, u.config].join(SEP);
    const plat = rawPlat.trim() || '未标注平台';
    const pm = platMapByUnit.get(k)!;
    let pe = pm.get(plat);
    if (!pe) {
      pe = { platform: plat, priceRows: 0, latestWeek: '', latestPrice: null, links: [] };
      pm.set(plat, pe);
    }
    return pe;
  };

  const unitLatestFacts = new Map<string, FactPriceWeekly[]>();
  const platLatestFacts = new Map<string, FactPriceWeekly[]>();

  for (const f of input.facts) {
    if (f.country_code !== input.country || f.price_local == null) continue;
    const p = productBy.get(f.sku_id);
    if (!p) continue;
    const industryLabel = INDUSTRY_LABELS[p.industry] ?? p.industry;
    if (input.industry && industryLabel !== input.industry) continue;
    const u = unitOf(p.brand, p.series, p.model_name, dimProductConfigKey(p), industryLabel);
    const uk = [u.brand, u.series, u.model, u.config].join(SEP);
    u.priceRows += 1;
    const platform = platformBy.get(f.channel_id) ?? '';
    if (platform && !u.platforms.includes(platform)) u.platforms.push(platform);
    if (f.week_id > u.latestWeek) {
      u.latestWeek = f.week_id;
      unitLatestFacts.set(uk, [f]);
    } else if (f.week_id === u.latestWeek) {
      unitLatestFacts.get(uk)?.push(f);
    }
    const pe = platEntryOf(u, platform);
    const pk = `${uk}${SEP}${pe.platform}`;
    pe.priceRows += 1;
    if (f.week_id > pe.latestWeek) {
      pe.latestWeek = f.week_id;
      platLatestFacts.set(pk, [f]);
    } else if (f.week_id === pe.latestWeek) {
      platLatestFacts.get(pk)?.push(f);
    }
  }

  // 与主图同一取价口径（minPriceOfRows：采信优先 → 非套装优先 → 低价守卫，C-38）
  for (const [uk, u] of units) {
    const uFacts = unitLatestFacts.get(uk);
    u.latestPrice = uFacts?.length ? (minPriceOfRows(uFacts, (f) => f.price_local)?.price ?? null) : null;
    const pm = platMapByUnit.get(uk);
    if (pm) {
      for (const pe of pm.values()) {
        const pFacts = platLatestFacts.get(`${uk}${SEP}${pe.platform}`);
        pe.latestPrice = pFacts?.length ? (minPriceOfRows(pFacts, (f) => f.price_local)?.price ?? null) : null;
      }
    }
  }

  const seriesByModel = buildSeriesLookup(input.products);
  for (const r of input.linkRows) {
    if ((r['国家'] ?? '') !== input.country) continue;
    if (input.industry && (r['产业'] ?? '') !== input.industry) continue;
    const path = linkPathOf(r, seriesByModel);
    const plat = (r['平台'] ?? '').trim();
    for (const url of linkUrlsOf(r)) {
      const u = unitOf(path[2], path[3], path[4], path[5], path[1]);
      u.links.push({ platform: plat, url });
      platEntryOf(u, plat).links.push(url);
    }
  }

  if (input.treeRows?.length) {
    const zeroEntries = extractZeroPriceTreeEntries({
      products: input.products,
      facts: input.facts,
      treeRows: input.treeRows,
      industry: input.industry,
    });
    for (const z of zeroEntries) {
      if (z.own) ownBrands.add(z.brand);
      const dk = [z.brand, z.series, z.model].join(SEP);
      if (!modelDisplay.has(dk)) modelDisplay.set(dk, z.marketingName || z.model);
      const uk = [z.brand, z.series, z.model, z.config].join(SEP);
      if (!units.has(uk)) {
        const u = unitOf(z.brand, z.series, z.model, z.config, z.industry);
        u.preLaunch = true;
      }
    }
  }

  for (const [k, u] of units) {
    const pm = platMapByUnit.get(k);
    u.platformEntries = pm
      ? [...pm.values()].sort((a, b) => b.priceRows - a.priceRows || a.platform.localeCompare(b.platform, 'en', { numeric: true }))
      : [];
  }

  // 节点树（品牌 → 系列 → 型号），单元上卷计数
  interface Draft {
    key: string;
    level: '品牌' | '系列' | '型号';
    name: string;
    display: string;
    own: boolean;
    industry: string;
    priceRows: number;
    latestWeek: string;
    models: Set<string>;
    configs: Set<string>;
    children: Map<string, Draft>;
    units: CountryUnit[];
  }
  const newDraft = (level: Draft['level'], key: string, name: string, display: string, own: boolean, industry: string): Draft => ({
    key,
    level,
    name,
    display,
    own,
    industry,
    priceRows: 0,
    latestWeek: '',
    models: new Set(),
    configs: new Set(),
    children: new Map(),
    units: [],
  });
  const brandDrafts = new Map<string, Draft>();
  for (const u of units.values()) {
    const modelKey = [u.brand, u.series, u.model].join(SEP);
    const priced = u.priceRows > 0;
    const roll = (d: Draft): void => {
      d.priceRows += u.priceRows;
      if (u.latestWeek > d.latestWeek) d.latestWeek = u.latestWeek;
      if (priced) {
        d.models.add(modelKey);
        d.configs.add(modelKey + SEP + (u.config || '—'));
      }
    };
    let brand = brandDrafts.get(u.brand);
    if (!brand) brandDrafts.set(u.brand, (brand = newDraft('品牌', u.brand, u.brand, u.brand, ownBrands.has(u.brand), u.industry)));
    roll(brand);
    let series = brand.children.get(u.series);
    if (!series) series = brand.children.set(u.series, newDraft('系列', [u.brand, u.series].join(SEP), u.series, u.series, brand.own, u.industry)).get(u.series)!;
    roll(series);
    let model = series.children.get(u.model);
    if (!model) model = series.children.set(u.model, newDraft('型号', modelKey, u.model, u.modelDisplay, brand.own, u.industry)).get(u.model)!;
    roll(model);
    model.units.push(u);
  }

  const compareDraftName = (a: Draft, b: Draft): number => {
    if (a.level === '系列' && b.level === '系列') {
      if (!a.name && !b.name) return 0;
      if (!a.name) return 1;
      if (!b.name) return -1;
    }
    return a.name.localeCompare(b.name, 'en', { numeric: true });
  };
  const finalize = (d: Draft): CountryNode => {
    const onlyBlankSeries = d.level === '品牌' && d.children.size === 1 && d.children.has('');
    const rawKids = onlyBlankSeries
      ? [...(d.children.get('')?.children.values() ?? [])]
      : [...d.children.values()];
    return {
      key: d.key,
      level: d.level,
      name: d.name,
      display: d.level === '系列' && !d.display ? '未指定系列' : d.display,
      own: d.own,
      industry: d.industry,
      ...(d.level === '型号' && d.priceRows === 0 && d.units.some((u) => u.preLaunch) ? { preLaunch: true } : {}),
      priceRows: d.priceRows,
      latestWeek: d.latestWeek,
      models: d.models.size,
      configs: d.configs.size,
      children: rawKids.sort(compareDraftName).map(finalize),
      units: [...d.units].sort((a, b) => a.config.localeCompare(b.config, 'en', { numeric: true })),
    };
  };
  const countryName = input.regions.find((r) => r.country_code === input.country)?.country_name ?? input.country;
  const brands = [...brandDrafts.values()]
    .sort((a, b) => Number(ownBrands.has(b.name)) - Number(ownBrands.has(a.name)) || a.name.localeCompare(b.name, 'en', { numeric: true }))
    .map(finalize);
  const flatUnits = [...units.values()].sort(
    (a, b) => a.brand.localeCompare(b.brand, 'en', { numeric: true }) || a.model.localeCompare(b.model, 'en', { numeric: true }) || a.config.localeCompare(b.config, 'en', { numeric: true }),
  );
  return { country: input.country, countryName, brands, units: flatUnits };
}
