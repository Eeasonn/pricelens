// ============================================================
// §7.3 显示层聚合契约 —— 真实数据版（2026-10-20 多国多产业 cutover）
// 签名与类型冻结；图表层（Agent C）只消费 Series[]
// 确定性：真实事实数据无随机数；同输入两次调用输出逐字节一致。
// 口径：
//   - 单平台多产品（迪总定口径）：未选平台 = 该国「国家主要电渠」首个平台（分国默认电渠）；
//     渠道（平台×店铺类型）内多店铺取最低在架价，取价店铺随点带出（shopName）。
//   - 币种：真实行自带汇率，USD 已在装载层按行折算；本币 = 源表本币。
//   - RRP = 平台划线价，随取价行带出；多 SKU 组 = 与价格同一批行的逐 SKU 均值
//     （2026-11-29 审计修复 P1-6）；占位划线价（RRP ≥ 成交价中位 3 倍）不可信 → 不带出
//     （P1-7，判定见 currency.rrpTrustedOf）。
//   - 低侧异常价：零/负价、低于参照价（RRP/产品参考价）5% 的脏点不参与取最低
//     （minPriceOfRows 行级剔除；详见该函数上方守卫注释）。
//   - 采信版本（2026-12-02 待办 61）：候选行里有「采信」行时只在采信行里取最低，
//     没有采信行时维持原口径（minPriceOfRows 唯一入口；价格主表「采信」列 → 数据包 tr 列）。
// ============================================================
import type {
  CurrencyMode,
  DataScope,
  DimBenchmark,
  DimChannel,
  DimProduct,
  DimPromo,
  DimTime,
  FactPriceWeekly,
  Industry,
  OfferDetail,
  OfferInfo,
  OfferKind,
  PlatformQuery,
  Series,
  SeriesPoint,
  SeriesQuery,
  SkuGroupQuery,
} from './types';
import { calendarBucketIdsBetween } from './calendarBuckets';
import { marketBasis } from '../data/priceWindows';
import { dimBenchmark, dimChannel, dimProduct, dimPromo, dimRegion, dimTier, dimTime, factPriceWeekly, productRowBySku } from '../data';
import { CONFIG_CHANGED_EVENT } from '../state/lplKeys';
import { brandColorOf } from '../theme/tokens';
import { DEFAULT_DATA_SCOPE, isDataScopeSupported } from './scope';
import { displayPriceOf, displayRrpOf, rrpTrustedOf } from './currency';
import { getCurrentCountry } from '../state/currentScope';
import { modelNameWithoutBrand, productDisplayName } from './displayName';
import { withPriceHistory, type FactIndex } from './priceHistory';

// ---------------- 基础工具 ----------------
const normRom = (s: string): string => s.replace(/\s+/g, '');
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
/** 周锚日（周三）速查：异常判定促销带豁免按锚日比对。
 *  2026-11-19：装载索引整体改为「数据包置换后可重建」——原先模块级 const 只在
 *  首帧建一次，服务器/导入模式 applyDataPack 换数据后全部查旧（此前靠 reload
 *  刷新掩盖；boot 内 apply 不 reload 时即命中）。重建通道 = CONFIG_CHANGED_EVENT
 *  （applyDataPack 末尾已派发，量价 volCache 同款）。 */
let timeRowByWeek = new Map<string, DimTime>(dimTime.map((w) => [w.week_id, w]));

function minOfArray(vals: readonly number[]): number {
  let lo = vals[0];
  for (let i = 1; i < vals.length; i++) {
    if (vals[i] < lo) lo = vals[i];
  }
  return lo;
}

// ---------------- 装载索引（懒构建 + 数据包置换后重建，见 resetAggregateCaches） ----------------
let timeRows: DimTime[] = [...dimTime].sort((a, b) => (a.week_id < b.week_id ? -1 : a.week_id > b.week_id ? 1 : 0));
let channelById = new Map<string, DimChannel>(dimChannel.map((c) => [c.channel_id, c]));

let factIdx: FactIndex | null = null;
let historyIdx: FactIndex | null = null;
function factIndex(): FactIndex {
  if (!factIdx) {
    factIdx = new Map();
    for (const row of factPriceWeekly) {
      let bySku = factIdx.get(row.country_code);
      if (!bySku) {
        bySku = new Map();
        factIdx.set(row.country_code, bySku);
      }
      let byWeek = bySku.get(row.sku_id);
      if (!byWeek) {
        byWeek = new Map();
        bySku.set(row.sku_id, byWeek);
      }
      const rows = byWeek.get(row.week_id);
      if (rows) rows.push(row);
      else byWeek.set(row.week_id, [row]);
    }
  }
  return factIdx;
}

/** 数据包置换后的装载索引重建（2026-11-19）：applyDataPack 末尾派发
 *  CONFIG_CHANGED_EVENT（与量价 volCache 失效同通道），此处重建时间/渠道快照并
 *  作废事实索引——下一次查询按新数据懒建。sku 维度不走快照（productRowBySku 活索引）。 */
export function resetAggregateCaches(): void {
  timeRows = [...dimTime].sort((a, b) => (a.week_id < b.week_id ? -1 : a.week_id > b.week_id ? 1 : 0));
  timeRowByWeek = new Map<string, DimTime>(dimTime.map((w) => [w.week_id, w]));
  quarterByWeek = new Map<string, string>(dimTime.map((w) => [w.week_id, w.quarter_id]));
  channelById = new Map<string, DimChannel>(dimChannel.map((c) => [c.channel_id, c]));
  factIdx = null;
  historyIdx = null;
  pricedSkuCache = new Map();
  mostPricesCache = null;
  sellersCache = null;
  platformSellersCache = null;
  for (const k of Object.keys(TIER_LABELS)) delete TIER_LABELS[k];
  for (const [, labels] of Object.entries(dimTier.labels) as [Industry, Record<string, string>][]) {
    for (const [code, label] of Object.entries(labels)) TIER_LABELS[code] = label;
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener(CONFIG_CHANGED_EVENT, resetAggregateCaches);
}
/** 某国某 SKU 某周的全部渠道行（店铺级） */
export function factRows(countryCode: string, skuId: string, weekId: string): FactPriceWeekly[] {
  return factIndex().get(countryCode)?.get(skuId)?.get(weekId) ?? [];
}

function trendRows(countryCode: string, skuId: string, weekId: string): FactPriceWeekly[] {
  historyIdx ??= withPriceHistory(factIndex(), dimProduct);
  return historyIdx.get(countryCode)?.get(skuId)?.get(weekId) ?? [];
}

// ---------------- 桶（bucket）计算 ----------------
interface Bucket {
  id: string; // 周 YYYYWW / 月 YYYYMM / 季 YYYYQn
  xLabel: string; // 周=周三 MM-DD / 月=YYYYMM / 季=YYYYQn
  anchorDate: string; // 代表周周三
  anchorWeekId: string; // 代表周 week_id（fact 查询键）
  weekIds: string[]; // 桶内周（升序）
}
function calendarMidDate(g: 'month' | 'quarter', bucketId: string): string {
  const m = g === 'month' ? /^(\d{4})(\d{2})$/.exec(bucketId) : /^(\d{4})Q([1-4])$/.exec(bucketId);
  if (!m) return bucketId;
  const year = Number(m[1]);
  const n = Number(m[2]);
  const firstMonth = g === 'month' ? n - 1 : (n - 1) * 3;
  const lastMonth = g === 'month' ? firstMonth : firstMonth + 2;
  const mid = Math.floor((Date.UTC(year, firstMonth, 1) + Date.UTC(year, lastMonth + 1, 0)) / 2);
  return new Date(mid).toISOString().slice(0, 10);
}

function buildBuckets(q: SeriesQuery): Bucket[] {
  const inRange = (id: string) => q.startBucket <= id && id <= q.endBucket;
  if (q.granularity === 'week') {
    return timeRows
      .filter((w) => inRange(w.week_id))
      .map((w) => ({ id: w.week_id, xLabel: w.week_wed_date.slice(5), anchorDate: w.week_wed_date, anchorWeekId: w.week_id, weekIds: [w.week_id] }));
  }
  const field = q.granularity === 'month' ? 'month_id' : 'quarter_id';
  const grouped = new Map<string, DimTime[]>();
  let lo: string | null = null;
  let hi: string | null = null;
  for (const w of timeRows) {
    const id = w[field];
    if (lo == null || id < lo) lo = id;
    if (hi == null || id > hi) hi = id;
    if (!inRange(id)) continue;
    const arr = grouped.get(id);
    if (arr) arr.push(w);
    else grouped.set(id, [w]);
  }
  if (!lo || !hi) return [];
  const g = q.granularity;
  return calendarBucketIdsBetween(g, lo, hi)
    .filter(inRange)
    .map((id) => {
      const weeks = grouped.get(id) ?? [];
      if (weeks.length > 0) {
        const mid = weeks[Math.floor(weeks.length / 2)];
        return {
          id,
          xLabel: id,
          anchorDate: mid.week_wed_date,
          anchorWeekId: mid.week_id,
          weekIds: weeks.map((w) => w.week_id),
        };
      }
      return {
        id,
        xLabel: id,
        anchorDate: calendarMidDate(g, id),
        anchorWeekId: '',
        weekIds: [],
      };
    });
}

// ---------------- 组解析 ----------------
interface ResolvedGroup {
  skuIds: string[];
  /** 选择没有指定 SKU（整配置）：次要配置不指定 = 每周取最低价（交接说明 §1）；
   *  用户显式多选 SKU 时按「多选均价」取均值 */
  wholeConfig: boolean;
  brand: string;
  modelName: string;
  romram: string;
  isOwn: boolean;
}
function resolveGroup(g: SkuGroupQuery): ResolvedGroup | null {
  const prefix = g.modelId + '__';
  const modelRows = dimProduct.filter((p) => p.sku_id.startsWith(prefix));
  if (modelRows.length === 0) return null;
  let skuIds = g.skuIds.filter((id) => productRowBySku(id) != null);
  const wholeConfig = skuIds.length === 0;
  if (wholeConfig) {
    // 防御：未带 SKU 时回落到该型号+配置的全部颜色
    skuIds = modelRows.filter((p) => normRom(p.romram) === normRom(g.romram)).map((p) => p.sku_id);
  }
  if (skuIds.length === 0) return null;
  const repr = productRowBySku(skuIds[0]) ?? modelRows[0];
  return {
    skuIds,
    wholeConfig,
    brand: repr.brand,
    // 传播名（2026-12-02）：有维护 = 传播名原文，空 = 回落型号（displayName.ts 唯一出口）
    modelName: productDisplayName(repr),
    romram: repr.romram,
    isOwn: g.isOwn || modelRows[0].is_own === true,
  };
}

// ---------------- 平台口径 ----------------
let mostPricesCache: { key: string; by: Map<string, string | null> } | null = null;

/** 某国「价格行数最多」的平台（2026-12-01 Eason：平台选择器默认选价格最多的平台）；该国无价格 = null。
 *  事实表一遍扫描，按（国家 × 事实表长度）缓存；数据包置换后长度变化即重算。 */
export function mostPricesPlatformOf(countryCode: string): string | null {
  const key = String(factPriceWeekly.length);
  if (!mostPricesCache || mostPricesCache.key !== key) mostPricesCache = { key, by: new Map() };
  const cache = mostPricesCache.by;
  if (cache.has(countryCode)) return cache.get(countryCode) ?? null;
  const platformOf = new Map<string, string>();
  for (const c of dimChannel) if (c.country_code === countryCode) platformOf.set(c.channel_id, c.platform);
  const count = new Map<string, number>();
  for (const [channel, rows] of Object.entries(marketBasis(countryCode)?.channelRows ?? {})) {
    const p = platformOf.get(channel);
    if (p) count.set(p, (count.get(p) ?? 0) + rows);
  }
  for (const row of factPriceWeekly) {
    if (row.country_code !== countryCode || row.price_usd == null) continue;
    const p = platformOf.get(row.channel_id);
    if (p) count.set(p, (count.get(p) ?? 0) + 1);
  }
  let best: string | null = null;
  let n = -1;
  for (const [p, c] of count) {
    if (c > n || (c === n && best != null && p < best)) {
      best = p;
      n = c;
    }
  }
  cache.set(countryCode, best);
  return best;
}

/** 国家默认平台 = dim_region.default_platform（「国家主要电渠」首个；ingest 已按数据兜底）；
 *  维表缺失时 = 该国价格行数最多的平台（2026-12-01 Eason：「直接默认选中价格最多的平台」），再无 = null */
export function defaultPlatformOf(countryCode: string): string | null {
  const dp = dimRegion.find((r) => r.country_code === countryCode)?.default_platform ?? null;
  if (dp && dimChannel.some((c) => c.country_code === countryCode && c.platform === dp)) {
    return dp;
  }
  return mostPricesPlatformOf(countryCode);
}

/** 未选平台/店铺时的「平台锚点」= 国家默认平台（国家默认平台表；置空 = 价格行数最多的平台）。
 *  促销档期（平台限定档期是否显示/生效）等按平台对齐的口径统一走这里，与价格取数点
 *  （effectiveChannelIds）锚定同一平台。 */
export function defaultPlatformAnchorOf(countryCode: string): string | null {
  return defaultPlatformOf(countryCode);
}

/** 生效渠道集合：未选 = 国家默认平台的全部渠道（每周取该平台最低价）；
 *  显式勾选 = 平台/渠道并集，types 只过滤平台级命中（shopIds 命中直通；渠道没有店铺类型时
 *  类型子集不生效——新数据不记类型）。modelId 参数保留签名（调用方不变），不参与取值。 */
export function effectiveChannelIds(countryCode: string, platform: PlatformQuery | null, _modelId?: string): string[] {
  const all = dimChannel.filter((c) => c.country_code === countryCode);
  if (!platform || (platform.platforms.length === 0 && platform.shopIds.length === 0)) {
    const dp = defaultPlatformOf(countryCode);
    return all.filter((c) => c.platform === dp).map((c) => c.channel_id);
  }
  const types = platform.types ?? [];
  const out: string[] = [];
  for (const c of all) {
    if (platform.shopIds.includes(c.channel_id)) {
      out.push(c.channel_id); // 店铺精确命中直通，不受类型过滤
      continue;
    }
    if (platform.platforms.includes(c.platform)) {
      if (types.length > 0 && c.store_type != null && !types.includes(c.store_type)) continue;
      out.push(c.channel_id);
    }
  }
  return out;
}

/** 平台勾选是否整体属于该国（渠道与整平台都按该国渠道表核对；null = 默认电渠恒合法）。
 *  口径切换/读链接时不合法即回默认电渠——否则旧国家的整平台勾选解析成空渠道集，
 *  所有取价落空、整页空白。 */
export function platformSelectionValidFor(countryCode: string, platform: PlatformQuery | null): boolean {
  if (!platform) return true;
  const ccPlatforms = new Set<string>();
  for (const c of dimChannel) if (c.country_code === countryCode) ccPlatforms.add(c.platform);
  return (
    platform.shopIds.every((id) => channelById.get(id)?.country_code === countryCode)
    && platform.platforms.every((p) => ccPlatforms.has(p))
  );
}

/** R5-M1（目标国可落地平台归一化 · 计算与落地共用的共享规则）：平台勾选按目标国
 *  渠道表逐项过滤——整平台勾选须在该国在架，店铺（渠道）勾选须属于该国；有任一
 *  可落地部分则保留该子集（同国 RU+OZON 等有效平台与 shopIds 原样保留，不整体
 *  清空），全部不可落地 = null（回落目标国默认电渠，绝不解析成空渠道集导致取价
 *  全空）。完全可落地时返回原引用（调用方可用 === 判定「未发生归一化」）。
 *  seller 仅在其所属渠道保留时随行。 */
export function platformSelectionForCountry(platform: PlatformQuery | null | undefined, countryCode: string): PlatformQuery | null {
  if (!platform) return null;
  const platforms = platform.platforms.filter((p) => dimChannel.some((c) => c.country_code === countryCode && c.platform === p));
  const shopIds = platform.shopIds.filter((id) => channelById.get(id)?.country_code === countryCode);
  if (!platforms.length && !shopIds.length) return null;
  if (platforms.length === platform.platforms.length && shopIds.length === platform.shopIds.length) return platform;
  const seller = platform.seller != null && shopIds.length === 1 && shopIds[0] === platform.shopIds[0] ? platform.seller : null;
  return { platforms, shopIds, seller, ...(platform.types !== undefined ? { types: platform.types } : {}) };
}

/** 平台口径项的用户可读标签：平台名原样（dim_channel.platform 即展示名，如
 *  "OZON"/"NOON"）；渠道 id 补渠道显示名（"RU:ozon:3P（OZON 3P）"）——归一化
 *  说明里同时保留源标识（渠道 id 可核查）与可读名，不裸吐机器 id。 */
export function platformScopeLabel(value: string): string {
  const hit = channelById.get(value);
  if (!hit || hit.display_name === value) return value;
  return `${value}（${hit.display_name}）`;
}

/** R4（三审 M1 · 共享作用域解析）：一条产品线的生效取价口径——每线显式
 *  selection.platform 优先；未带每线口径（或空勾选）回落全局筛选
 *  state.platform（URL shop=/plat=、Agent patch 落地、量价页全局口径来源）；
 *  两者皆无 = null（自动：该国全部渠道每周最低价）。趋势图、Agent 趋势
 *  queryCards、价格优势 buildPriceAdvantageResult、行级/整卡回看 patch 的
 *  每条线一律经此解析——不允许任何消费方只读其中一层造成「趋势 395、优势
 *  333」的双口径。店铺级（shopIds）原样参与 effectiveChannelIds 严格交集，
 *  不降平台、不混池（迭代线店铺级策略）；空勾选视为未选，不挡全局回落。 */
export function effectiveLinePlatform(
  selection: { platform?: PlatformQuery | null },
  statePlatform: PlatformQuery | null,
): PlatformQuery | null {
  const own = selection.platform;
  if (own && (own.platforms.length > 0 || own.shopIds.length > 0)) return own;
  if (statePlatform && (statePlatform.platforms.length > 0 || statePlatform.shopIds.length > 0)) return statePlatform;
  return null;
}

/** 取价店铺文案：渠道显示名（如 "DNS 独立站"）+ 具体店铺（有意义时） */
function shopLabelOf(row: FactPriceWeekly): string {
  const ch = channelById.get(row.channel_id);
  const sellerRaw = (row.seller ?? '').trim();
  const placeholder = /^(—|unknown|unreadable|not_displayed|n\/a|nan|-)$/i.test(sellerRaw);
  const seller = placeholder ? '' : sellerRaw;
  const base = ch?.display_name ?? row.channel_id;
  const redundant = !seller || base.toLowerCase().includes(seller.toLowerCase()) || seller.toLowerCase() === (ch?.platform ?? '').toLowerCase();
  return redundant ? base : `${base} · ${seller}`;
}

/** 裸机口径取最低价行：组合销售（套装）行不参与比较，仅当全部为套装时回退套装最低价；
 *  priceOf 返回 null 的行跳过（渠道过滤也可收进 priceOf 以免分配中间数组）。
 *  第一百二十五轮：看板取价、总览现价/火花线、代表色、平台价差、浮窗现价、量价折扣因子
 *  全部走此函数——此前仅看板排除套装，同一 SKU 同一周跨页面出现两个价格。 */

/** 低侧异常价判定阈值：价格低于参照价 5% 视为采集脏点、不参与最低价比较 */
export const MIN_PLAUSIBLE_PRICE_FRACTION = 0.05;

export interface ImplausibleContext {
  /** 可选覆盖：用于脱离全局包的单测或管理台参考（本币成交价中位） */
  medianDealLocal?: number | null;
  /** 可选覆盖：用于脱离全局包的单测或管理台参考（型号美元基准价） */
  refPriceUsd?: number | null;
}

/** 行ID 比较键：P0000012 → [0, 12, 'P0000012']，确保数字序与字符串序在三端完全一致；空 ID 排最后 */
export function rowIdSortKey(id: string | undefined): [number, number, string] {
  const s = (id ?? '').trim();
  if (!s) return [2, 0, ''];
  const m = /^[A-Za-z]?(\d+)$/.exec(s);
  return m ? [0, Number(m[1]), s] : [1, 0, s];
}

/** 同价平局确定性规则（REQ-07）：先比价格低；同价时采集日期较新优先；同日期再按行ID 较小优先。
 *  若两行都无日期且无行ID，保持先出现者优先（兼容旧合成单测）。 */
export function isBetterCandidateRow(
  candPrice: number,
  candDate: string | undefined,
  candRowId: string | undefined,
  bestPrice: number,
  bestDate: string | undefined,
  bestRowId: string | undefined,
): boolean {
  if (candPrice !== bestPrice) return candPrice < bestPrice;
  const cd = (candDate ?? '').trim().slice(0, 10);
  const bd = (bestDate ?? '').trim().slice(0, 10);
  if (cd !== bd) return cd > bd;
  const [ck0, ck1, ck2] = rowIdSortKey(candRowId);
  const [bk0, bk1, bk2] = rowIdSortKey(bestRowId);
  if (ck0 !== bk0) return ck0 < bk0;
  if (ck1 !== bk1) return ck1 < bk1;
  return ck2 < bk2;
}

function defaultPreferRow<R>(cand: { row: R; price: number }, best: { row: R; price: number }): boolean {
  const cr = cand.row as Partial<FactPriceWeekly>;
  const br = best.row as Partial<FactPriceWeekly>;
  return isBetterCandidateRow(cand.price, cr.crawled_at, cr.row_id, best.price, br.crawled_at, br.row_id);
}

/**
 * 低侧异常价守卫（数据正确性）：零/负价与「低于参照价 5%」的超低价不参与取最低——
 * 脏点直插最低价线会拉穿看板 / 总览 / 预警等全部取价路径（已知脏点：RU W19 批量
 * iPhone 折后 $6.76、Amazfit $1.83；PH/TH Shopee 十几美元的名表）。参照分两层：
 * ① 行内 rrp_usd（或本币缺失 USD 时用 rrp_local）——抓 RRP 正常、仅价格列脏的行；仅当行内 RRP 可信时生效
 *    （2026-11-29 审计修复 P1-7：占位划线价 999 / 9999 / 99999 时方向相反——脏的是 RRP
 *    列、价格是正常价，如 MY FreeBuds Neo 412 MYR 对 rrp=9999，此前被本规则整行剔除
 *    成缺采；可信判定见 currency.rrpTrustedOf）；
 * ② 该 SKU 的 ref_price_usd（跨国官网 RRP 中位数）——W19 脏批整行自洽（rrp 与
 *    price 同被污染、rrp_usd == price_usd），行内参照失效，只能靠跨行参照识别。
 * 价格缺失无法判定时不拦，维持原口径。
 */
export function implausiblyLowRow(row: Partial<FactPriceWeekly>, ctx?: ImplausibleContext): boolean {
  const pUsd = row.price_usd;
  const pLoc = row.price_local;
  if (pUsd != null && (!Number.isFinite(pUsd) || pUsd <= 0)) return true;
  if (pLoc != null && (!Number.isFinite(pLoc) || pLoc <= 0)) return true;
  const rrpTrusted = (): boolean => {
    if (ctx && ctx.medianDealLocal != null && row.rrp_local != null) {
      return row.rrp_local < ctx.medianDealLocal * 3;
    }
    return rrpTrustedOf(row);
  };
  if (pUsd != null && row.rrp_usd != null && Number.isFinite(row.rrp_usd) && pUsd < row.rrp_usd * MIN_PLAUSIBLE_PRICE_FRACTION && rrpTrusted()) return true;
  if (pUsd == null && pLoc != null && row.rrp_local != null && Number.isFinite(row.rrp_local) && pLoc < row.rrp_local * MIN_PLAUSIBLE_PRICE_FRACTION && rrpTrusted()) return true;
  const ref = ctx && ctx.refPriceUsd !== undefined ? ctx.refPriceUsd : productRowBySku(row.sku_id ?? '')?.ref_price_usd;
  return pUsd != null && ref != null && Number.isFinite(ref) && pUsd < ref * MIN_PLAUSIBLE_PRICE_FRACTION;
}

export function minPriceOfRows<R extends { bundle: boolean }>(
  rows: Iterable<R>,
  priceOf: (row: R) => number | null,
  prefer: (cand: { row: R; price: number }, best: { row: R; price: number }) => boolean = defaultPreferRow,
  ctx?: ImplausibleContext,
): { row: R; price: number } | null {
  // 采信版本规则（2026-12-02 待办 61，唯一一处新取价规则、全站通用）：候选行里有
  // 「采信」行（价格主表「采信」= 是，事实行 trusted）时只在采信行里取最低；
  // 没有采信行时维持原口径。取最低价的多条路径（看板 / 预警 / 总览 / 平台价差等）
  // 都经本函数，天然同受益；不按具体型号 / 品牌 / 国家分支。
  // 候选 = priceOf 给出正价格的行（渠道 / 卖家口径的过滤写在 priceOf 里）且不是异常价行；
  // 采信只在候选行里判（2026-12-04 审计 E-01：此前对传入的全部行判采信——同一 SKU 同一周
  // 只要在别的平台 / 卖家有一条采信行，当前口径里的非采信行就全被跳过，该周变成缺采）
  const candidates: { row: R; price: number }[] = [];
  for (const row of rows) {
    const v = priceOf(row);
    if (v == null || !Number.isFinite(v) || v <= 0) continue;
    // 异常价行整行剔除（含套装兜底路径），取最低的多条路径同受益
    if (implausiblyLowRow(row as Partial<FactPriceWeekly>, ctx)) continue;
    candidates.push({ row, price: v });
  }
  const trustedOnly = candidates.some((c) => (c.row as Partial<FactPriceWeekly>).trusted === true);
  let best: { row: R; price: number } | null = null;
  let bestBundle: { row: R; price: number } | null = null;
  for (const cand of candidates) {
    if (trustedOnly && (cand.row as Partial<FactPriceWeekly>).trusted !== true) continue;
    if (cand.row.bundle) {
      if (!bestBundle || prefer(cand, bestBundle)) bestBundle = cand;
    } else if (!best || prefer(cand, best)) {
      best = cand;
    }
  }
  return best ?? bestBundle;
}

/** 渠道集合内取最低在架价行（折后价口径 = 可抓取渠道最低在架价） */
function minPriceRow(
  countryCode: string,
  skuId: string,
  weekId: string,
  channels: Set<string>,
  currency: CurrencyMode,
  seller: string | null = null,
): { row: FactPriceWeekly; price: number } | null {
  return minPriceOfRows(trendRows(countryCode, skuId, weekId), (row) =>
    channels.has(row.channel_id) && (seller == null || row.seller === seller)
      ? displayPriceOf(row, currency)
      : null,
  );
}

// ---------------- 卖家店铺（第一百四十一轮：渠道内可下钻到具体卖家） ----------------

export interface ChannelSeller {
  seller: string; // 事实行 seller（源表「店铺名称」）
  weeks: number; // 该卖家在此渠道的有价周数（覆盖越全越靠前）
}

let sellersCache: { cc: string; values: Map<string, ChannelSeller[]> } | null = null;

/** 渠道内卖家清单（有价行口径）：按覆盖周数降序、同数按名称；懒构建缓存（事实静态）。
 *  独立站类渠道通常 1 家；平台 3P 渠道可达数百——供筛选第三列与 seller 合法性校验。 */
export function sellersOfChannel(countryCode: string, channelId: string): ChannelSeller[] {
  if (sellersCache?.cc !== countryCode) {
    // 单遍扫描：渠道 → 卖家 → 有价周集合（同卖家多 SKU/多行同周去重）
    const weeksByChannel = new Map<string, Map<string, Set<string>>>();
    for (const r of factPriceWeekly) {
      if (r.country_code !== countryCode || r.price_local == null) continue;
      let bySeller = weeksByChannel.get(r.channel_id);
      if (!bySeller) {
        bySeller = new Map();
        weeksByChannel.set(r.channel_id, bySeller);
      }
      let w = bySeller.get(r.seller);
      if (!w) {
        w = new Set();
        bySeller.set(r.seller, w);
      }
      w.add(r.week_id);
    }
    const out = new Map<string, ChannelSeller[]>();
    for (const [ch, bySeller] of weeksByChannel) {
      out.set(
        ch,
        [...bySeller.entries()]
          .map(([seller, w]) => ({ seller, weeks: w.size }))
          .sort((a, b) => b.weeks - a.weeks || a.seller.localeCompare(b.seller)),
      );
    }
    sellersCache = { cc: countryCode, values: out };
  }
  return sellersCache.values.get(channelId) ?? [];
}

/** 平台选择中的卖家细化：仅单渠道选择时有意义（normalizePlatformSelection 保证），其余 = null */
export function sellerOfQuery(platform: PlatformQuery | null): string | null {
  return platform && platform.shopIds.length === 1 ? platform.seller ?? null : null;
}

let platformSellersCache: { cc: string; values: Map<string, ChannelSeller[]> } | null = null;

/** 平台内卖家清单（跨该平台全部渠道合并；第一百四十二轮追补三：多平台比价下钻用）。
 *  同名卖家跨渠道（1P/3P）取覆盖周并集；按覆盖周数降序、同数按名称。 */
export function sellersOfPlatform(countryCode: string, platform: string): ChannelSeller[] {
  if (platformSellersCache?.cc !== countryCode) {
    const weeksByPlatform = new Map<string, Map<string, Set<string>>>();
    const platformOfChannel = new Map(dimChannel.filter((c) => c.country_code === countryCode).map((c) => [c.channel_id, c.platform]));
    for (const r of factPriceWeekly) {
      if (r.country_code !== countryCode || r.price_local == null) continue;
      const pf = platformOfChannel.get(r.channel_id);
      if (!pf) continue;
      let bySeller = weeksByPlatform.get(pf);
      if (!bySeller) {
        bySeller = new Map();
        weeksByPlatform.set(pf, bySeller);
      }
      let w = bySeller.get(r.seller);
      if (!w) {
        w = new Set();
        bySeller.set(r.seller, w);
      }
      w.add(r.week_id);
    }
    const out = new Map<string, ChannelSeller[]>();
    for (const [pf, bySeller] of weeksByPlatform) {
      out.set(
        pf,
        [...bySeller.entries()]
          .map(([seller, w]) => ({ seller, weeks: w.size }))
          .sort((a, b) => b.weeks - a.weeks || a.seller.localeCompare(b.seller)),
      );
    }
    platformSellersCache = { cc: countryCode, values: out };
  }
  return platformSellersCache.values.get(platform) ?? [];
}

/** 平台（可指定卖家）周内最低折后价：多平台比价的卖家下钻取数——
 *  seller null = 平台全部卖家取最低（与 platformPriceSpread 单平台价同口径） */
export function priceForPlatformSeller(
  countryCode: string,
  skuId: string,
  weekId: string,
  platform: string,
  seller: string | null,
  currency: CurrencyMode,
): { price: number } | null {
  return minPriceOfRows(trendRows(countryCode, skuId, weekId), (row) => {
    if (seller != null && row.seller !== seller) return null;
    const ch = dimChannel.find((c) => c.channel_id === row.channel_id);
    return ch?.platform === platform ? displayPriceOf(row, currency) : null;
  });
}

/** 单点取价（预警引擎与看板共享）：该国渠道选择内的最低折后价。
 *  2026-11-29 审计修复 P2-22：增 modelId 入参并透传 effectiveChannelIds——未选平台时
 *  产品级默认店铺覆盖与看板同口径生效（buildSeries 走 effectiveChannelIds(cc, null, g.modelId)）。
 *  此前预警不带 modelId：代表色按覆盖渠道选（lowestPriceColorSku 自带）、价格却按
 *  默认平台取，报出图上根本没有价的周、价格也对不上图上的线。显式勾选平台时
 *  modelId 不参与（与 effectiveChannelIds 同语义）。 */
export function priceForSelection(
  skuId: string,
  weekId: string,
  countryCode: string,
  platform: PlatformQuery | null,
  currency: CurrencyMode,
  modelId?: string,
): { price: number; row: FactPriceWeekly } | null {
  const set = new Set(effectiveChannelIds(countryCode, platform, modelId));
  return minPriceRow(countryCode, skuId, weekId, set, currency, sellerOfQuery(platform));
}

/** 周内各平台真实最低价（升序）：预警「平台价差」与总览「多平台对比」共用 */
export function platformPriceSpread(
  skuId: string,
  weekId: string,
  countryCode: string,
  currency: CurrencyMode,
): { platform: string; price: number }[] {
  const byPlatform = new Map<string, FactPriceWeekly[]>();
  for (const row of trendRows(countryCode, skuId, weekId)) {
    const ch = channelById.get(row.channel_id);
    if (!ch) continue;
    const arr = byPlatform.get(ch.platform);
    if (arr) arr.push(row);
    else byPlatform.set(ch.platform, [row]);
  }
  const out: { platform: string; price: number }[] = [];
  for (const [platform, rows] of byPlatform) {
    const hit = minPriceOfRows(rows, (row) => displayPriceOf(row, currency));
    if (hit) out.push({ platform, price: hit.price });
  }
  return out.sort((a, b) => a.price - b.price);
}

/** R5（四审 m2 · 整配置平台比较）：按整条产品线选择展开平台价目——skuIds=[]
 *  （整配置）解析为该型号该配置在维表内的全部颜色 SKU（resolveGroup 同规则），
 *  多 SKU 部分选择同样按实际选择聚合，不再只取首 SKU。各平台价 = 选择内各
 *  SKU 在该平台渠道集内最低在架价（minPriceRow，裸机优先、异常价剔除）的
 *  算术平均——与 buildSeries 周聚合（先每 SKU 渠道内最低、再跨 SKU 均值）
 *  同构，绝不把单颜色价（黑 333）套给整配置（334）。单 SKU 时与
 *  platformPriceSpread 数值一致。
 *  R6（五审 M2 · 生效口径）：scope 非空（每线 selection.platform > 全局
 *  state.platform，即 effectiveLinePlatform）时平台比较仅在该口径解析出的渠道
 *  集合内进行——店铺级口径（OZON 3P）绝不以同平台 1P+3P 池价（333）冒充
 *  3P 价（395），平台级口径只在勾选平台渠道内取价，seller 随口径生效；scope
 *  空/未传（自动）= 该国全部渠道（旧行为，无 scope 默认全平台仍合法）。 */
export function platformPriceSpreadOfSelection(
  sel: { modelId: string; romram: string; skuIds: readonly string[] },
  weekId: string,
  countryCode: string,
  currency: CurrencyMode,
  scope?: PlatformQuery | null,
): { members: number; wholeConfig: boolean; rows: Array<{ platform: string; price: number; skuCount: number }> } {
  let skuIds = sel.skuIds.filter((id) => productRowBySku(id) != null);
  const wholeConfig = skuIds.length === 0;
  if (wholeConfig) {
    const prefix = sel.modelId + '__';
    skuIds = dimProduct.filter((p) => p.sku_id.startsWith(prefix) && normRom(p.romram) === normRom(sel.romram)).map((p) => p.sku_id);
  }
  if (!skuIds.length) return { members: 0, wholeConfig, rows: [] };
  const scopeOn = scope != null && (scope.platforms.length > 0 || scope.shopIds.length > 0);
  const allowed = scopeOn ? new Set(effectiveChannelIds(countryCode, scope)) : null;
  const seller = scopeOn ? sellerOfQuery(scope) : null;
  const rows: Array<{ platform: string; price: number; skuCount: number }> = [];
  const byPlatform = new Map<string, string[]>();
  for (const channel of dimChannel) {
    if (channel.country_code !== countryCode) continue;
    if (allowed && !allowed.has(channel.channel_id)) continue;
    const arr = byPlatform.get(channel.platform);
    if (arr) arr.push(channel.channel_id);
    else byPlatform.set(channel.platform, [channel.channel_id]);
  }
  for (const [platform, channelIds] of byPlatform) {
    const channels = new Set(channelIds);
    let sum = 0;
    let cnt = 0;
    for (const sid of skuIds) {
      const hit = minPriceRow(countryCode, sid, weekId, channels, currency, seller);
      if (!hit) continue;
      sum += hit.price;
      cnt += 1;
    }
    if (cnt > 0) rows.push({ platform, price: sum / cnt, skuCount: cnt });
  }
  rows.sort((a, b) => a.price - b.price);
  return { members: skuIds.length, wholeConfig, rows };
}

/** R6（五审 m1 · 真实最近有价周）：选择（单 SKU / 多 SKU / 整配置 skuIds=[]）
 *  在给定周序列（升序）内的实际最近有价周——从序列尾向前找第一个「至少一个
 *  SKU 在口径渠道集内有有效价（minPriceRow，异常价守卫同源）」的周；范围内
 *  全无价 = null（如实空：不跑出范围找价、不拿日历尾周伪装有价周）。scope
 *  口径与 platformPriceSpreadOfSelection 一致：空 = 该国全部渠道；口径内全
 *  程无价同样返回 null，不静默扩大口径找其他渠道价。 */
export function latestPricedWeekOfSelection(
  sel: { modelId: string; romram: string; skuIds: readonly string[] },
  weekIds: readonly string[],
  countryCode: string,
  currency: CurrencyMode,
  scope?: PlatformQuery | null,
): string | null {
  let skuIds = sel.skuIds.filter((id) => productRowBySku(id) != null);
  if (!skuIds.length) {
    skuIds = dimProduct.filter((p) => p.sku_id.startsWith(sel.modelId + '__') && normRom(p.romram) === normRom(sel.romram)).map((p) => p.sku_id);
  }
  if (!skuIds.length || !weekIds.length) return null;
  const scopeOn = scope != null && (scope.platforms.length > 0 || scope.shopIds.length > 0);
  const channels = scopeOn
    ? new Set(effectiveChannelIds(countryCode, scope))
    : new Set(dimChannel.filter((c) => c.country_code === countryCode).map((c) => c.channel_id));
  const seller = scopeOn ? sellerOfQuery(scope) : null;
  for (let i = weekIds.length - 1; i >= 0; i -= 1) {
    const wid = weekIds[i];
    for (const sid of skuIds) {
      if (minPriceRow(countryCode, sid, wid, channels, currency, seller) != null) return wid;
    }
  }
  return null;
}

const normPromoPlatform = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

// ---------------- offer 解析（真实分期/促销/组合三列 → 三类权益） ----------------
const INVALID_OFFER_TOKENS = new Set([
  '无', '没有', '暂无', '不适用',
  'not_displayed', 'not displayed', 'false', 'none', 'null', 'n/a', 'na', 'nan',
  '-', '--', '---', '—', '–', '/',
]);

export function cleanOfferText(raw?: string | null): string {
  const s = (raw ?? '').trim();
  if (!s || INVALID_OFFER_TOKENS.has(s.toLowerCase())) return '';
  return s;
}

function findPromoForDate(countryCode: string, anchorDate: string, platform?: string): DimPromo | undefined {
  const platKey = platform ? normPromoPlatform(platform) : '';
  const hit = dimPromo.filter(
    (p) => p.country_code === countryCode && p.start_date <= anchorDate && anchorDate <= p.end_date
      && (p.platforms == null || p.platforms.length === 0
        || (platKey !== '' && p.platforms.some((pl) => normPromoPlatform(pl) === platKey))),
  );
  return hit[0];
}

function toOfferInfo(row: FactPriceWeekly, countryCode: string, anchorDate: string): OfferInfo | null {
  const ch = channelById.get(row.channel_id);
  const promo = findPromoForDate(countryCode, anchorDate, ch?.platform);
  const promoName = promo?.promo_name ?? '平台促销';
  const mk = (kind: OfferKind, headline: string, detail: string, endDate: string): OfferDetail => ({
    kind,
    promoName,
    headline,
    detail,
    endDate,
    remainingDays: Math.max(0, daysBetween(anchorDate, endDate)),
  });
  const out: OfferInfo = {};
  const promoText = cleanOfferText(row.promo_text);
  if (promoText) {
    const first = promoText.split('/')[0]?.trim() ?? '';
    out.discount = mk('discount', first.length > 32 ? `${first.slice(0, 32)}…` : first || '平台促销', promoText, promo?.end_date ?? anchorDate);
  }
  const installmentText = cleanOfferText(row.installment);
  if (installmentText) {
    const head = installmentText.split('/')[0]?.trim() ?? '';
    out.installment = mk('installment', head.length > 24 ? `${head.slice(0, 24)}…` : head || '分期付款', installmentText, anchorDate);
  }
  if (row.bundle) {
    out.gift = mk('gift', '组合销售', '该上架为组合/套装销售，页面价为套装价', anchorDate);
  }
  return out.discount || out.installment || out.gift ? out : null;
}

// ---------------- §7.3 取数契约唯一入口 ----------------
export function buildSeries(q: SeriesQuery): Series[] {
  if (!isDataScopeSupported(q.scope)) return [];
  const cc = q.scope.countryCode;
  const buckets = buildBuckets(q);
  const out: Series[] = [];
  const baseKeyCounts = new Map<string, number>();
  for (const g of q.groups) {
    const rg = resolveGroup(g);
    if (!rg) continue;
    const bk = `${g.modelId}__${normRom(rg.romram)}`;
    baseKeyCounts.set(bk, (baseKeyCounts.get(bk) ?? 0) + 1);
  }
  const usedSeriesKeys = new Set<string>();
  for (const g of q.groups) {
    const rg = resolveGroup(g);
    if (!rg) continue;
    // 每组独立取价口径（第一百六十轮起；第一百六十二轮自动语义改每周动态）——
    // 显式勾选按平台/渠道并集解析；缺省 = 自动：每周取该国全部平台-店铺的最低价
    // （哪家最低显示哪家，取证随行），主品渠道不再牵连对比品
    const explicit = g.platform ?? null;
    const explicitOn = explicit != null && (explicit.platforms.length > 0 || explicit.shopIds.length > 0);
    let channels: Set<string>;
    let badge: Series['channelBadge'];
    if (explicitOn && explicit) {
      channels = new Set(effectiveChannelIds(cc, explicit));
      const chs = dimChannel.filter((c) => channels.has(c.channel_id));
      const platforms = [...new Set(chs.map((c) => c.platform))];
      // R6（六审透明说明）：店铺级口径用渠道显示名（如 "OZON 3P"）点名实际
      // 参与计算的渠道——只挂平台名会把严格店铺级价误读成平台内最低价口径。
      const label = explicit.shopIds.length ? chs.map((c) => c.display_name).join('/') : platforms.join('/');
      badge = { label: label || '已选渠道', auto: false, platforms };
    } else {
      // 自动口径（2026-11-17 Eason 推翻第一百六十轮「未配置产品全平台动态最低价」）：
      // 未显式勾选 = 按默认锚取价——产品级默认店铺覆盖 → 国家默认店铺（dim_default_channel
      // 预填，RU = DNS 独立站）→ 默认平台全部渠道。所选产品每一周都从同一默认锚取价，
      // 不再每周跨平台漂移；该周默认锚无价 = 缺采（虚线桥接），不回落其他平台。
      channels = new Set(effectiveChannelIds(cc, null, g.modelId));
      badge = {
        label: '自动', // 自动态在 weeklyBest 求出后回填为最新有价周的实际平台名
        auto: true,
        platforms: [...new Set([...channels].map((id) => channelById.get(id)?.platform ?? ''))],
      };
    }
    const seller = sellerOfQuery(explicitOn ? explicit : null);
    const earlier = marketBasis(cc)?.coverage;
    const priorWeeks = new Set<string>();
    if (earlier) {
      for (const sku of rg.skuIds) {
        for (const entry of earlier.get(sku) ?? []) {
          if (!channels.has(entry.channel) || (seller != null && entry.seller !== seller)) continue;
          for (const week of entry.weeks) priorWeeks.add(week);
        }
      }
    }
    const baseKey = `${g.modelId}__${normRom(rg.romram)}`;
    let key = baseKey;
    if ((baseKeyCounts.get(baseKey) ?? 0) > 1) {
      const skuTag = [...rg.skuIds].sort().join('+');
      key = `${baseKey}__sku:${skuTag}`;
      if (usedSeriesKeys.has(key)) {
        let dupIdx = 2;
        while (usedSeriesKeys.has(`${key}#${dupIdx}`)) dupIdx++;
        key = `${key}#${dupIdx}`;
      }
    }
    usedSeriesKeys.add(key);
    const color = brandColorOf(rg.brand);

    // 周级取数预计算（整段范围一次）：桶循环复用
    const otherCurrency: CurrencyMode = q.currency === 'usd' ? 'local' : 'usd';
    const weekVal = new Map<string, number | null>();
    const weekAltVal = new Map<string, number | null>();
    const weekBest = new Map<string, { row: FactPriceWeekly; price: number } | null>();
    // 组 RRP（2026-11-29 审计修复 P1-6）：与价格同一批行的逐 SKU RRP 均值——每个 SKU
    // 取自己该周最低价行的 displayRrpOf，只统计有可信 RRP 的 hit（分子分母同一批行；
    // 单 SKU 组与「取最低价行 RRP」等价）。修复前分母取跨 SKU 最低价那一款的划线价：
    // 平台划线价随渠道行走后同组各色可以不同，FR FreeBuds SE 2 W42 白 24/24、黑 30/30
    // 两色都原价，整组 27 ÷ 24 却显示 +12.5%。
    const weekRrp = new Map<string, number | null>();
    const weekAltRrp = new Map<string, number | null>();
    for (const bucket of buckets) {
      for (const wid of bucket.weekIds) {
        let sum = 0;
        let cnt = 0;
        let altSum = 0;
        let altCnt = 0;
        let rrpSum = 0;
        let rrpCnt = 0;
        let altRrpSum = 0;
        let altRrpCnt = 0;
        let best: { row: FactPriceWeekly; price: number } | null = null;
        for (const sid of rg.skuIds) {
          const hit = minPriceRow(cc, sid, wid, channels, q.currency, seller);
          if (!hit) continue;
          sum += hit.price;
          cnt++;
          const hitAlt = displayPriceOf(hit.row, otherCurrency);
          if (hitAlt != null) {
            altSum += hitAlt;
            altCnt++;
          }
          if (!hit.row.bundle) {
            const hitRrp = displayRrpOf(hit.row, q.currency);
            if (hitRrp != null) {
              rrpSum += hitRrp;
              rrpCnt++;
            }
            const hitAltRrp = displayRrpOf(hit.row, otherCurrency);
            if (hitAltRrp != null) {
              altRrpSum += hitAltRrp;
              altRrpCnt++;
            }
          }
          if (!best || hit.price < best.price) best = hit;
        }
        if (rg.wholeConfig) {
          // 整配置：取该周跨次要配置的最低价行（仅非套装行记录裸机 RRP，严防套装 MSRP 污染裸机 RRP）
          weekVal.set(wid, best ? best.price : null);
          weekAltVal.set(wid, best ? displayPriceOf(best.row, otherCurrency) : null);
          weekRrp.set(wid, best && !best.row.bundle ? displayRrpOf(best.row, q.currency) : null);
          weekAltRrp.set(wid, best && !best.row.bundle ? displayRrpOf(best.row, otherCurrency) : null);
        } else {
          weekVal.set(wid, cnt > 0 ? sum / cnt : null);
          weekAltVal.set(wid, altCnt > 0 ? altSum / altCnt : null);
          weekRrp.set(wid, rrpCnt > 0 ? rrpSum / rrpCnt : null);
          weekAltRrp.set(wid, altRrpCnt > 0 ? altRrpSum / altRrpCnt : null);
        }
        weekBest.set(wid, best);
      }
    }

    const points: SeriesPoint[] = [];
    let earlierSpan: Series['earlierSpan'];
    for (const bucket of buckets) {
      if (priorWeeks.size && bucket.weekIds.some(week => priorWeeks.has(week))) {
        earlierSpan = [earlierSpan?.[0] ?? bucket.id, bucket.id];
      }
      // 折后价：显式多选 = 组内多 SKU 算术均值；整配置 = 跨 SKU 最低价；各 SKU 取渠道内最低在架价；全缺 = missing
      const weeklyVals: (number | null)[] = bucket.weekIds.map((wid) => weekVal.get(wid) ?? null);
      const present: number[] = [];
      const altPresent: number[] = [];
      bucket.weekIds.forEach((wid, wi) => {
        const v = weeklyVals[wi];
        if (v != null && Number.isFinite(v)) {
          present.push(v);
          const av = weekAltVal.get(wid) ?? null;
          if (av != null && Number.isFinite(av)) altPresent.push(av);
        }
      });
      const price =
        present.length > 0
          ? q.granularity !== 'week' && q.agg === 'min'
            ? minOfArray(present)
            : present.reduce((a, b) => a + b, 0) / present.length
          : null;
      const altPrice =
        altPresent.length > 0
          ? q.granularity !== 'week' && q.agg === 'min'
            ? minOfArray(altPresent)
            : altPresent.reduce((a, b) => a + b, 0) / altPresent.length
          : null;

      // 每周最低价行（跨 SKU；minPriceRow 已按「裸机优先」排除套装行）——
      // RRP 与 url/取价店铺/offer/平台 都随桶代表周（repBest）一致带出：
      // - 周粒度 / 月季均值（agg='avg'）：取桶内最后一个有值周（lastBest），证据链接与当期最新在架态对齐；
      // - 月季最低价（agg='min'）：取桶内最低价所在周（同最低价并列时取最晚一周），避免价格取最低周而证据/权益错挂首周。
      const weeklyBest: ({ row: FactPriceWeekly; price: number } | null)[] = bucket.weekIds.map((wid) => weekBest.get(wid) ?? null);
      const isBucketMin = q.granularity !== 'week' && q.agg === 'min';
      let repIdx = -1;
      if (isBucketMin) {
        let bestCmp = Number.POSITIVE_INFINITY;
        for (let i = 0; i < bucket.weekIds.length; i++) {
          const wb = weeklyBest[i];
          const wv = weeklyVals[i];
          const cmp = wv ?? wb?.price ?? null;
          if (wb && cmp != null && cmp <= bestCmp) {
            bestCmp = cmp;
            repIdx = i;
          }
        }
      } else {
        for (let i = weeklyBest.length - 1; i >= 0; i--) {
          if (weeklyBest[i] != null) {
            repIdx = i;
            break;
          }
        }
      }
      const repBest = repIdx >= 0 ? weeklyBest[repIdx] : null;
      const repWid = repIdx >= 0 ? bucket.weekIds[repIdx] : null;
      const effAltPrice =
        isBucketMin && repWid != null && weekAltVal.get(repWid) != null
          ? (weekAltVal.get(repWid) ?? altPrice)
          : altPrice;

      // RRP：优先取代表周（repWid）的组 RRP（agg='min' 时即最低价周 RRP；agg='avg' 时即最晚有值周 RRP）；
      // 若代表周缺失可信 RRP，再回退到桶内最后一个有可信 RRP 的有值周或非套装行兜底。
      let rrp: number | null = null;
      let altRrp: number | null = null;
      if (repWid != null && weekVal.get(repWid) != null) {
        const repWr = weekRrp.get(repWid);
        if (repWr != null) {
          rrp = repWr;
          altRrp = weekAltRrp.get(repWid) ?? null;
        }
      }
      if (rrp == null && repBest && !repBest.row.bundle) {
        const repRowRrp = displayRrpOf(repBest.row, q.currency);
        if (repRowRrp != null) {
          rrp = repRowRrp;
          altRrp = displayRrpOf(repBest.row, otherCurrency);
        }
      }
      if (rrp == null) {
        bucket.weekIds.forEach((wid) => {
          if (weekVal.get(wid) == null) return;
          const wr = weekRrp.get(wid);
          if (wr != null) {
            rrp = wr;
            altRrp = weekAltRrp.get(wid) ?? null;
          }
        });
      }
      if (rrp == null) {
        for (let i = weeklyBest.length - 1; i >= 0 && rrp == null; i--) {
          const wid = bucket.weekIds[i];
          const bareRrpRows: FactPriceWeekly[] = [];
          for (const sid of rg.skuIds) {
            for (const row of trendRows(cc, sid, wid)) {
              if (!channels.has(row.channel_id) || row.bundle) continue;
              if (seller != null && row.seller !== seller) continue;
              if (implausiblyLowRow(row)) continue;
              if (displayRrpOf(row, q.currency) == null) continue;
              bareRrpRows.push(row);
            }
          }
          if (bareRrpRows.length === 0) continue;
          const trustedBare = bareRrpRows.filter((r) => r.trusted === true);
          const pool = trustedBare.length > 0 ? trustedBare : bareRrpRows;
          if (rg.wholeConfig || pool.length === 1) {
            rrp = displayRrpOf(pool[0], q.currency);
            altRrp = displayRrpOf(pool[0], otherCurrency);
          } else {
            let sRrp = 0;
            let cRrp = 0;
            let sAlt = 0;
            let cAlt = 0;
            const seenSku = new Set<string>();
            for (const row of pool) {
              if (seenSku.has(row.sku_id)) continue;
              seenSku.add(row.sku_id);
              const v = displayRrpOf(row, q.currency);
              if (v != null) {
                sRrp += v;
                cRrp += 1;
              }
              const av = displayRrpOf(row, otherCurrency);
              if (av != null) {
                sAlt += av;
                cAlt += 1;
              }
            }
            if (cRrp > 0) {
              rrp = sRrp / cRrp;
              altRrp = cAlt > 0 ? sAlt / cAlt : null;
            }
          }
        }
      }

      // url / 取价店铺 / offer / 平台 / 取价候选来源：统一由代表周 repBest 带出，保证价格、权益与溯源证据同一事实行。
      let url = '';
      let shopName: string | null = null;
      let platform: string | null = null;
      let offer: OfferInfo | null = null;
      let candColor: string | undefined;
      let candStore: string | undefined;
      let crawledAt: string | undefined;
      let rowId: string | undefined;
      let candWeek: string | undefined;
      let candidateCount: number | undefined;
      let candSkuId: string | undefined;
      let candTrusted: boolean | undefined;
      if (repBest) {
        const br = repBest.row;
        url = br.url || '';
        shopName = shopLabelOf(br);
        platform = channelById.get(br.channel_id)?.platform ?? null;
        offer = toOfferInfo(br, cc, bucket.anchorDate);
        candColor = br.cand_color || undefined;
        candStore = br.cand_store || undefined;
        crawledAt = (br.crawled_at || '').slice(0, 10) || undefined;
        rowId = br.row_id || undefined;
        candWeek = br.week_id && /^\d{6}$/.test(br.week_id) ? `${br.week_id.slice(0, 4)}W${br.week_id.slice(4)}` : undefined;
        candSkuId = br.sku_id || undefined;
        candTrusted = br.trusted === true ? true : undefined;
        let candCnt = 0;
        for (const r of factRows(cc, br.sku_id, br.week_id)) {
          if (r.channel_id === br.channel_id && displayPriceOf(r, q.currency) != null) candCnt += 1;
        }
        candidateCount = candCnt > 0 ? candCnt : 1;
      }
      const channelName = repBest ? (channelById.get(repBest.row.channel_id)?.display_name ?? null) : null;
      // 自动态平台小药丸显示具体平台名（第一百六十二轮，Eason）：取最新有价周的实际
      // 取数平台（口径本身仍是每周动态跟随最低价）
      if (badge != null && badge.auto) {
        for (let i = weeklyBest.length - 1; i >= 0; i--) {
          const b = weeklyBest[i];
          if (!b) continue;
          const pf = channelById.get(b.row.channel_id)?.platform;
          if (pf) {
            badge.label = pf;
            break;
          }
        }
      }

      const priceRounded = price != null ? Math.round(price) : null;
      const altPriceRounded = effAltPrice != null ? Math.round(effAltPrice) : null;
      const rrpRounded = rrp != null ? Math.round(rrp) : null;
      const altRrpRounded = altRrp != null ? Math.round(altRrp) : null;
      points.push({
        bucketId: bucket.id,
        xLabel: bucket.xLabel,
        anchorDate: bucket.anchorDate,
        rrp: rrpRounded,
        price: priceRounded,
        priceUsd: q.currency === 'usd' ? priceRounded : altPriceRounded,
        priceLocal: q.currency === 'local' ? priceRounded : altPriceRounded,
        rrpUsd: q.currency === 'usd' ? rrpRounded : altRrpRounded,
        rrpLocal: q.currency === 'local' ? rrpRounded : altRrpRounded,
        missing: price == null,
        offer,
        url,
        shopName,
        channelName,
        platform,
        ...(candColor ? { candColor } : {}),
        ...(candStore ? { candStore } : {}),
        ...(crawledAt ? { crawledAt } : {}),
        ...(rowId ? { rowId } : {}),
        ...(candWeek ? { candWeek } : {}),
        ...(candidateCount != null ? { candidateCount } : {}),
        ...(candSkuId ? { candSkuId } : {}),
        ...(candTrusted ? { candTrusted } : {}),
      });
    }
    const minorSuffix =
      (baseKeyCounts.get(baseKey) ?? 0) > 1
        ? (() => {
            const minors = rg.skuIds
              .map((sid) => productRowBySku(sid)?.color ?? '—')
              .filter((c) => c && c !== '—');
            return minors.length ? ` (${minors.join('+')})` : '';
          })()
        : '';
    out.push({
      key,
      isOwn: rg.isOwn,
      brand: rg.brand,
      // 无配置层级的产品（romram '—'，第一百五十三轮）系列名不带「—」尾缀
      label: [rg.brand, modelNameWithoutBrand(rg.brand, rg.modelName), rg.romram === '—' ? '' : rg.romram].filter(Boolean).join(' ') + minorSuffix,

      skuIds: [...rg.skuIds],
      color,
      points,
      ...(earlierSpan ? { earlierSpan } : {}),
      platform: explicitOn ? explicit : null,
      channelBadge: badge,
    });
  }
  return out;
}

let pricedSkuCache = new Map<string, Set<string> | null>();

/** 某国某平台口径下实际至少有 1 个合法有效正价点的 SKU 集合（缓存随数据包重置）。
 *  若该国在事实表完全无任何记录（如纯维表合成单测），返回 null 表示不做事实层剪枝。 */
export function pricedSkuSetForScope(countryCode: string, platform: PlatformQuery | null = null): Set<string> | null {
  const bySku = factIndex().get(countryCode);
  const earlier = marketBasis(countryCode)?.coverage;
  if (!bySku?.size && !earlier?.size) return null;
  const channels = effectiveChannelIds(countryCode, platform);
  const seller = sellerOfQuery(platform);
  const key = `${countryCode}|${[...channels].sort().join(',')}|${seller ?? ''}`;
  if (pricedSkuCache.has(key)) return pricedSkuCache.get(key) ?? null;
  const chSet = new Set(channels);
  const priced = new Set<string>();
  for (const [skuId, byWeek] of bySku ?? []) {
    let hit = false;
    for (const rows of byWeek.values()) {
      const ok = minPriceOfRows(rows, (row) =>
        chSet.has(row.channel_id) && (seller == null || row.seller === seller) ? displayPriceOf(row, 'usd') : null,
      );
      if (ok) {
        hit = true;
        break;
      }
    }
    if (hit) priced.add(skuId);
  }
  for (const [sku, entries] of earlier ?? []) {
    if (entries.some(e => chSet.has(e.channel) && (seller == null || seller === e.seller))) priced.add(sku);
  }
  pricedSkuCache.set(key, priced);
  return priced;
}

/**
 * 某型号+配置下"最新折后价最低的颜色" sku_id（默认平台口径，缺省国家 = 当前分析国；可传 platform）。
 * 从最新周向前回溯，第一个"至少一个渠道行有价"的周内取最低者（同价取 sku_id 字典序最小）。
 * 币种默认 usd = 看板/预警/总览的默认显示币种——代表色应在用户看到的币种下最便宜
 * （行内汇率同一周可不同，本币排序在 USD 视图下可能标错最便宜色）。
 */
export function lowestPriceColorSku(
  modelId: string,
  romram: string,
  countryCode: string = getCurrentCountry(),
  currency: CurrencyMode = 'usd',
  platform: PlatformQuery | null = null,
): string | null {
  const rows = dimProduct.filter((p) => p.sku_id.startsWith(modelId + '__') && normRom(p.romram) === normRom(romram));
  if (rows.length === 0) return null;
  const channels = new Set(effectiveChannelIds(countryCode, platform, modelId));
  const seller = sellerOfQuery(platform);
  const preferCheaperThenSku = (c: { row: FactPriceWeekly; price: number }, b: { row: FactPriceWeekly; price: number }): boolean =>
    c.price < b.price || (c.price === b.price && c.row.sku_id < b.row.sku_id);
  for (let i = timeRows.length - 1; i >= 0; i--) {
    const wid = timeRows[i].week_id;
    const weekRows: FactPriceWeekly[] = [];
    for (const r of rows) {
      for (const row of factRows(countryCode, r.sku_id, wid)) {
        if (channels.has(row.channel_id) && (seller == null || row.seller === seller)) weekRows.push(row);
      }
    }
    const hit = minPriceOfRows(weekRows, (row) => displayPriceOf(row, currency), preferCheaperThenSku);
    if (hit) return hit.row.sku_id;
  }
  return null;
}

/**
 * 某型号+配置下「有价周数最多」的颜色 SKU（2026-12-01 Eason 定次级配置默认规则：
 * 「每个产品都默认选中数最多的那个选项」——网络制式 / 材质这类次级配置只取一个版本，
 * 不平均、不逐周取最低）。口径：该国生效平台池（effectiveChannelIds，缺省 = 默认平台）内，
 * 每个颜色 SKU 至少有一条有价行的周数；平台池内全无价 = null（与 lowestPriceColorSku 同语义，
 * 调用方据此判定「该配置在此国此平台无价」）。
 * 并列 → 价格行数多者 → 最新有价周最低价（lowestPriceColorSku，原默认规则）→ sku_id 字典序。
 * 通用规则：只看数据量，不按型号 / 品牌 / 国家分支。
 */
export function mostDataColorSku(
  modelId: string,
  romram: string,
  countryCode: string = getCurrentCountry(),
  platform: PlatformQuery | null = null,
): string | null {
  const rows = dimProduct.filter((p) => p.sku_id.startsWith(modelId + '__') && normRom(p.romram) === normRom(romram));
  if (rows.length === 0) return null;
  const channels = new Set(effectiveChannelIds(countryCode, platform, modelId));
  const seller = sellerOfQuery(platform);
  // 每个颜色 SKU：当前平台池内至少一条有价行的周数 + 价格行数
  const stats = new Map<string, { weeks: number; points: number }>();
  const earlier = marketBasis(countryCode)?.coverage;
  for (const r of rows) {
    const old = earlier?.get(r.sku_id)?.filter(e => channels.has(e.channel) && (seller == null || seller === e.seller));
    let weeks = old ? new Set(old.flatMap(e => e.weeks)).size : 0;
    let points = old?.reduce((n, e) => n + e.weeks.length, 0) ?? 0;
    for (const w of timeRows) {
      const weekRows = factRows(countryCode, r.sku_id, w.week_id).filter(
        (row) => channels.has(row.channel_id) && (seller == null || row.seller === seller),
      );
      if (!minPriceOfRows(weekRows, (row) => displayPriceOf(row, 'usd'))) continue;
      let priced = 0;
      for (const row of weekRows) {
        if (displayPriceOf(row, 'usd') != null) priced += 1;
      }
      if (priced > 0) {
        weeks += 1;
        points += priced;
      }
    }
    stats.set(r.sku_id, { weeks, points });
  }
  // 平台池内全无价 = null（与 lowestPriceColorSku 同语义：调用方据此判定「该配置在此国无价」）
  const priced = rows.filter((r) => (stats.get(r.sku_id)?.weeks ?? 0) > 0);
  if (!priced.length) return null;
  const low = lowestPriceColorSku(modelId, romram, countryCode, 'usd', platform);
  const better = (a: string, b: string): boolean => {
    const sa = stats.get(a)!;
    const sb = stats.get(b)!;
    if (sa.weeks !== sb.weeks) return sa.weeks > sb.weeks;
    if (sa.points !== sb.points) return sa.points > sb.points;
    if (a === low) return true;
    if (b === low) return false;
    return a < b;
  };
  let best = priced[0].sku_id;
  for (const r of priced) if (r.sku_id !== best && better(r.sku_id, best)) best = r.sku_id;
  return best;
}

/** 配置（型号 × romram）的代表颜色 SKU——全站唯一的「这个配置默认看哪个颜色」：
 *  生效平台池内有价周数最多的颜色，全无价退到最新有价周最低价色。
 *  2026-12-04 审计修复 E-07：此前总览矩阵 / 上一代带出 / 国家总览跳看板用「最新周最低价」，默认卡 /
 *  链接用「有价周数最多」，同一配置两套规则（真实数据 4,850 组里 36 组选出不同版本：总览行的价与
 *  点进走势图后最新一点对不上）。现在默认卡、链接、总览、上一代、国家总览都走这里。 */
export function representativeColorSku(
  modelId: string,
  romram: string,
  countryCode: string = getCurrentCountry(),
  platform: PlatformQuery | null = null,
): string | null {
  return mostDataColorSku(modelId, romram, countryCode, platform) ?? lowestPriceColorSku(modelId, romram, countryCode, 'usd', platform);
}

/**
 * R3（M2 · 型号在架判定的渠道回退，与 lowestPriceColorSku 同源规则）：某型号+
 * 配置在目标国「全部在架渠道」范围内，从最新周向前回溯第一个有价周内取最低折后价
 * 颜色的 SKU。默认电渠（lowestPriceColorSku 的渠道口径）没有任何价格事实时使用——
 * 型号在该国 3P / 其他电渠有真实在架价 ≠ 型号无在架（真实事实：FR Mate X6 12+512
 * 仅 Amazon 3P 有 202638–202642 五条事实，默认 Amazon 1P 全程无价）。周回溯方向、
 * 同价 SKU 字典序与异常价守卫（minPriceOfRows 内建）完全一致，仅渠道范围放宽。
 */
export function lowestPriceColorSkuAnyChannel(
  modelId: string,
  romram: string,
  countryCode: string = getCurrentCountry(),
  currency: CurrencyMode = 'usd',
): string | null {
  const rows = dimProduct.filter((p) => p.sku_id.startsWith(modelId + '__') && normRom(p.romram) === normRom(romram));
  if (rows.length === 0) return null;
  const channels = new Set(dimChannel.filter((c) => c.country_code === countryCode).map((c) => c.channel_id));
  const preferCheaperThenSku = (c: { row: FactPriceWeekly; price: number }, b: { row: FactPriceWeekly; price: number }): boolean =>
    c.price < b.price || (c.price === b.price && c.row.sku_id < b.row.sku_id);
  for (let i = timeRows.length - 1; i >= 0; i--) {
    const wid = timeRows[i].week_id;
    const weekRows: FactPriceWeekly[] = [];
    for (const r of rows) {
      for (const row of factRows(countryCode, r.sku_id, wid)) if (channels.has(row.channel_id)) weekRows.push(row);
    }
    const hit = minPriceOfRows(weekRows, (row) => displayPriceOf(row, currency), preferCheaperThenSku);
    if (hit) return hit.row.sku_id;
  }
  return null;
}

/**
 * R3（M2 · 型号在架判定 / 渠道回退共用）：产品选择在目标国「有真实价格事实」的
 * 渠道 channel_id 列表（渠道表序去重，异常价守卫同源）。存在性探测专用——用于
 * 说明「型号在该国哪些渠道在架」与默认电渠无价时的透明渠道回退，不参与常规
 * 取价计算；skuIds 空 = 该配置全部颜色。
 */
export function pricedChannelIdsOfSelection(
  sel: { modelId: string; romram: string; skuIds: string[] },
  countryCode: string,
): string[] {
  const configRows = dimProduct.filter((p) => p.sku_id.startsWith(sel.modelId + '__') && normRom(p.romram) === normRom(sel.romram));
  const skuIds = sel.skuIds.length ? sel.skuIds.filter((id) => productRowBySku(id) != null) : configRows.map((p) => p.sku_id);
  if (skuIds.length === 0) return [];
  const countryChannels = dimChannel.filter((c) => c.country_code === countryCode);
  const byChannel = new Map<string, FactPriceWeekly[]>(countryChannels.map((c) => [c.channel_id, []]));
  for (const wid of timeRows) {
    for (const sid of skuIds) {
      for (const row of factRows(countryCode, sid, wid.week_id)) {
        byChannel.get(row.channel_id)?.push(row);
      }
    }
  }
  const out: string[] = [];
  const earlier = marketBasis(countryCode)?.coverage;
  for (const channel of countryChannels) {
    const rows = byChannel.get(channel.channel_id) ?? [];
    if (minPriceOfRows(rows, (row) => row.price_local) != null
      || skuIds.some(sid => earlier?.get(sid)?.some(entry => entry.channel === channel.channel_id))) {
      out.push(channel.channel_id);
    }
  }
  return out;
}

// ---------------- 上市基线（促销力度表用） ----------------

/** 上市基线信息（促销力度 = 折后价相对上市价的降幅；缺省国家 = 当前分析国） */
export interface LaunchInfo {
  launchPriceLocal: number | null;
  launchPriceUsd: number | null;
  launchDate: string; // YYYY-MM-DD（首次采集周三）
  eolDate: string | null; // null=在售
}

export function launchInfoOf(skuIds: string[], countryCode: string = getCurrentCountry()): LaunchInfo | null {
  const prows = skuIds.map((id) => productRowBySku(id)).filter((p): p is DimProduct => !!p);
  if (prows.length === 0) return null;
  const channels = new Set(effectiveChannelIds(countryCode, null));
  let launchPriceLocal: number | null = null;
  let launchPriceUsd: number | null = null;
  for (const w of timeRows) {
    for (const id of skuIds) {
      for (const row of factRows(countryCode, id, w.week_id)) {
        if (!channels.has(row.channel_id)) continue;
        if (row.rrp_local != null && launchPriceLocal == null) {
          launchPriceLocal = row.rrp_local;
          launchPriceUsd = row.rrp_usd;
        }
      }
    }
    if (launchPriceLocal != null) break;
  }
  const launchDate = prows.map((p) => p.launch_date).sort()[0];
  const eolDate = prows.map((p) => p.eol_date).filter((d): d is string => !!d).sort()[0] ?? null;
  return { launchPriceLocal, launchPriceUsd, launchDate, eolDate };
}

// ---------------- 生命周期调价幅度（季粒度系列名第二行） ----------------
export interface LifecycleDelta {
  /** 末季季均折后(本币) / 首销季季均折后(本币) − 1；恒本币口径，与显示币种/刷选窗口无关 */
  pct: number;
  /** 生命周期进行中（eol_date 为空）；展示层统显「生命周期 −X%」，仅数据语义 */
  ongoing: boolean;
}

const quarterIdOfDate = (date: string): string => {
  const [y, m] = date.split('-').map(Number);
  return `${y}Q${Math.floor((m - 1) / 3) + 1}`;
};
let quarterByWeek = new Map<string, string>(dimTime.map((w) => [w.week_id, w.quarter_id]));

/**
 * 生命周期调价幅度：「首销季 → 末季」季均折后价(本币) 变化（缺省国家 = 当前分析国）。
 * - 首销季 = launch_date 所在季；该季无采数时回退首个有值季
 * - 末季：完结产品 = eol 前最后有值季；在售产品 = 数据最后有值季（暂计）
 * - 仅季粒度消费；周/月粒度不渲染
 */
export function lifecycleDeltaOf(skuIds: string[], countryCode: string = getCurrentCountry()): LifecycleDelta | null {
  const prows = skuIds.map((id) => productRowBySku(id)).filter((p): p is DimProduct => !!p);
  if (prows.length === 0) return null;
  const launchDate = prows.map((p) => p.launch_date).sort()[0];
  const eolDate = prows.map((p) => p.eol_date).filter((d): d is string => !!d).sort()[0] ?? null;
  const acc = new Map<string, { s: number; n: number }>();
  for (const id of skuIds) {
    // 2026-11-29 审计修复 P2-23：渠道集与看板同口径（带 modelId → 产品级默认店铺覆盖
    // 生效），逐周取价走 minPriceOfRows（裸机优先 + 异常价守卫）。此前直接取 price_local
    // 最小值：国家级默认店铺设到含脏行的渠道时（RU W19 批量 iPhone 在 mvideo 抓成
    // $6.76），首销季季均被一个脏点拉穿，季粒度名称第二行显示「生命周期 +26198%」。
    const channels = new Set(effectiveChannelIds(countryCode, null, productRowBySku(id)?.model_id));
    const byWeek = factIndex().get(countryCode)?.get(id);
    if (!byWeek) continue;
    for (const [weekId, rows] of byWeek) {
      if (rows[0]?.crawl_status !== 'ok') continue;
      const wed = timeRowByWeek.get(weekId)?.week_wed_date;
      if (!wed || wed < launchDate || (eolDate != null && wed > eolDate)) continue;
      const q = quarterByWeek.get(weekId);
      const hit = minPriceOfRows(rows, (row) => (channels.has(row.channel_id) ? row.price_local : null));
      if (!hit || !q) continue;
      const best = hit.price;
      const o = acc.get(q);
      if (o) {
        o.s += best;
        o.n += 1;
      } else {
        acc.set(q, { s: best, n: 1 });
      }
    }
  }
  if (acc.size === 0) return null;
  const launchQ = quarterIdOfDate(launchDate);
  const firstQ = acc.has(launchQ) ? launchQ : [...acc.keys()].sort()[0];
  const lastQ = [...acc.keys()].sort().reverse()[0];
  if (lastQ === firstQ) return null;
  const first = acc.get(firstQ)!;
  const last = acc.get(lastQ)!;
  if (first.s <= 0) return null;
  return { pct: last.s / last.n / (first.s / first.n) - 1, ongoing: eolDate == null };
}

// ---------------- benchmark 快捷查询（配置页/级联默认勾选可用） ----------------
/** 某国某我司型号+配置的默认竞品 sku_id 列表（按 sort 升序；缺省国家 = 当前分析国） */
export function defaultCompetitorSkus(ownModelId: string, ownRomram: string, countryCode: string = getCurrentCountry()): string[] {
  const norm = normRom(ownRomram);
  return dimBenchmark
    .filter((b) => b.country_code === countryCode && b.own_model_id === ownModelId && normRom(b.own_romram) === norm)
    .sort((a, b) => a.sort - b.sort)
    .map((b) => b.competitor_sku_id);
}

// ============================================================
// 国家总览矩阵：档位带（产业 USD 阶梯，高→低）× 型号组 × ROM 行。
// 与图表层零耦合：Overview 页直用。
// ============================================================

export interface OverviewSparkPoint {
  weekId: string;
  monthId: string;
  price: number | null; // 显示币种折后价（默认渠道口径）；缺采 = null
}

export interface OverviewColorOpt {
  color: string;
  skuId: string;
  price: number | null;
}

export interface OverviewRow {
  skuId: string; // 代表色 SKU（representativeColorSku：与默认卡 / 链接同一规则）
  brand: string;
  modelName: string;
  romram: string;
  isOwn: boolean;
  lineColor: string;
  price: number | null;
  rrp: number | null;
  discountPct: number | null;
  asOfWeek: string;
  colors: OverviewColorOpt[];
  points: OverviewSparkPoint[];
  maxV: number | null;
  maxIdx: number;
  minV: number | null;
  minIdx: number;
}

export interface OverviewCompRow {
  skuId: string;
  brand: string;
  modelName: string;
  romram: string;
  color: string;
  lineColor: string;
  price: number | null;
  rrp: number | null;
  /** 现价采集周（该竞品最后有价周）：points 含缺价周、末点不恒有价，取日期须以此为准 */
  asOfWeek: string;
  ownRomrams: string[];
  primary: boolean;
  colors: OverviewColorOpt[];
  points: OverviewSparkPoint[];
  maxV: number | null;
  maxIdx: number;
  minV: number | null;
  minIdx: number;
}

export interface OverviewModel {
  modelId: string;
  modelName: string;
  brand: string;
  isOwn: boolean;
  tierCode: string;
  launchPriceUsd: number;
  lifecyclePct: number | null;
  rows: OverviewRow[];
  comps: OverviewCompRow[];
}

export interface OverviewTierBand {
  tierCode: string;
  models: OverviewModel[];
}

/** 档位显示名（跨产业平铺：代码本身含金额，不会互撞） */
export const TIER_LABELS: Record<string, string> = Object.fromEntries(
  (Object.entries(dimTier.labels) as [Industry, Record<string, string>][]).flatMap(([, labels]) =>
    Object.entries(labels).map(([code, label]) => [code, label] as const),
  ),
);

/** 产业档位序（低 → 高）；总览展示时反转为高 → 低 */
export function tierOrderOf(industry: Industry): string[] {
  return dimTier.ladders[industry] ?? [];
}

/** 产业档位值域带（低 → 高）：`<200` → {0, 200}、`200-400` → {200, 400}、`1000+` → {1000, null}；
 *  label 与 Y 轴档位带同格式（'-' → '~'，tierLabelShort 继续适用） */
export function tierBandsOf(industry: Industry): { code: string; label: string; min: number; max: number | null }[] {
  const codes = tierOrderOf(industry);
  const bounds = dimTier.bounds?.[industry];
  const hasExplicitBounds = Array.isArray(bounds) && bounds.length === codes.length - 1;
  return codes.map((code, idx) => {
    if (hasExplicitBounds) {
      return {
        code,
        label: code.replace('-', '~'),
        min: idx === 0 ? 0 : bounds[idx - 1]!,
        max: idx < bounds.length ? bounds[idx]! : null,
      };
    }
    const open = /^<(\d+(?:\.\d+)?)$/.exec(code);
    const range = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(code);
    const topOpen = /^(\d+(?:\.\d+)?)\+$/.exec(code);
    return {
      code,
      label: code.replace('-', '~'),
      min: open ? 0 : range ? Number(range[1]) : topOpen ? Number(topOpen[1]) : 0,
      max: open ? Number(open[1]) : range ? Number(range[2]) : null,
    };
  });
}

/** 某国口径下的产品档位（分国档位优先，无该国记录回全局兜底） */
export function tierOf(p: DimProduct, countryCode: string = getCurrentCountry()): string {
  return p.tier_by_country?.[countryCode] ?? p.tier_code;
}

/** 某 SKU 在默认渠道口径下的最新有值周 */
function latestOf(
  skuId: string,
  cc: string,
  currency: CurrencyMode,
  channels: Set<string>,
): { price: number | null; rrp: number | null; weekId: string } {
  for (let i = timeRows.length - 1; i >= 0; i--) {
    const w = timeRows[i].week_id;
    const weekRows = factRows(cc, skuId, w);
    const hit = minPriceOfRows(weekRows, (row) => (channels.has(row.channel_id) ? displayPriceOf(row, currency) : null));
    if (!hit) continue;
    // RRP 随最低价行带出（与看板/预警同口径，且天然避开套装组合价）；该行无 RRP
    // 再回退扫非套装行——多卖家渠道下同 SKU 同周 RRP 有多个值，原「首个非空」
    // 取到哪行取决于行序，折扣率会与其他页面分叉
    let rrp = displayRrpOf(hit.row, currency);
    if (rrp == null) {
      for (const row of weekRows) {
        if (!channels.has(row.channel_id) || row.bundle) continue;
        const v = displayRrpOf(row, currency);
        if (v != null) {
          rrp = v;
          break;
        }
      }
    }
    return { price: hit.price, rrp, weekId: w };
  }
  return { price: null, rrp: null, weekId: timeRows[timeRows.length - 1]?.week_id ?? '' };
}

function sparkPoints(skuId: string, cc: string, currency: CurrencyMode, channels: Set<string>): OverviewSparkPoint[] {
  return timeRows.map((w) => {
    const hit = minPriceOfRows(factRows(cc, skuId, w.week_id), (row) =>
      channels.has(row.channel_id) ? displayPriceOf(row, currency) : null,
    );
    return { weekId: w.week_id, monthId: w.month_id, price: hit?.price ?? null };
  });
}

function extremes(points: OverviewSparkPoint[]): { maxV: number | null; maxIdx: number; minV: number | null; minIdx: number } {
  let maxV: number | null = null;
  let maxIdx = -1;
  let minV: number | null = null;
  let minIdx = -1;
  for (let i = 0; i < points.length; i++) {
    const v = points[i].price;
    if (v == null) continue;
    if (maxV == null || v > maxV) {
      maxV = v;
      maxIdx = i;
    }
    if (minV == null || v < minV) {
      minV = v;
      minIdx = i;
    }
  }
  return { maxV, maxIdx, minV, minIdx };
}

/**
 * 国家总览矩阵。确定性纯函数。
 * - 我司 ROM 行代表色 = representativeColorSku（与看板默认卡 / 链接同一规则，见该函数注释）
 * - 竞品行 = benchmark（分国）对该型号全部配置的映射并集；主竞品在前
 */
export function buildOverviewMatrix(
  currency: CurrencyMode,
  bench: DimBenchmark[] = dimBenchmark,
  platform: PlatformQuery | null = null,
  scope: DataScope = DEFAULT_DATA_SCOPE,
): OverviewTierBand[] {
  if (!isDataScopeSupported(scope)) return [];
  const cc = scope.countryCode;
  const byModel = new Map<string, DimProduct[]>();
  for (const p of dimProduct) {
    if (p.industry !== scope.industry || !p.countries.includes(cc)) continue;
    const arr = byModel.get(p.model_id);
    if (arr) arr.push(p);
    else byModel.set(p.model_id, [p]);
  }

  const models: OverviewModel[] = [];
  for (const [modelId, prows] of byModel) {
    const head = prows[0];
    const channels = new Set(effectiveChannelIds(cc, platform, modelId));
    const romrams = [...new Set(prows.map((p) => p.romram))];
    const rows: OverviewRow[] = [];
    for (const rom of romrams) {
      const repSku = representativeColorSku(modelId, rom, cc);
      const romRows = prows.filter((p) => normRom(p.romram) === normRom(rom));
      const skuId = repSku ?? [...romRows].sort((a, b) => a.sku_id.localeCompare(b.sku_id))[0].sku_id;
      const lat = latestOf(skuId, cc, currency, channels);
      const points = sparkPoints(skuId, cc, currency, channels);
      const ex = extremes(points);
      const discountPct = lat.price != null && lat.rrp != null && lat.rrp > 0 ? lat.price / lat.rrp - 1 : null;
      rows.push({
        skuId,
        brand: head.brand,
        modelName: productDisplayName(head),
        romram: rom,
        isOwn: head.is_own,
        lineColor: brandColorOf(head.brand),
        price: lat.price,
        rrp: lat.rrp,
        discountPct,
        asOfWeek: lat.weekId,
        colors: [...romRows]
          .sort((a, b) => a.sku_id.localeCompare(b.sku_id))
          .map((p) => ({ color: p.color, skuId: p.sku_id, price: latestOf(p.sku_id, cc, currency, channels).price })),
        points,
        ...ex,
      });
    }
    rows.sort((a, b) => (b.price ?? -1) - (a.price ?? -1) || a.romram.localeCompare(b.romram));

    const compMap = new Map<string, { romrams: Set<string>; primary: boolean }>();
    if (head.is_own) {
      for (const b of bench) {
        // 国家留空 = 对所有国家生效（打包层 pack_builder 支持；与 state/benchmark.benchmarkSkuIdsFor 同一匹配。
        // 2026-12-04 审计 E-14：此前总览整行跳过这种行，走势页却带得出来）
        if ((b.country_code != null && b.country_code !== cc) || b.own_model_id !== modelId) continue;
        const e = compMap.get(b.competitor_sku_id);
        if (e) {
          e.romrams.add(b.own_romram);
          e.primary = e.primary || b.sort === 1;
        } else {
          compMap.set(b.competitor_sku_id, { romrams: new Set([b.own_romram]), primary: b.sort === 1 });
        }
      }
    }
    const comps: OverviewCompRow[] = [];
    for (const [skuId, agg] of compMap) {
      const p = productRowBySku(skuId);
      if (!p || !p.countries.includes(cc)) continue;
      const lat = latestOf(skuId, cc, currency, channels);
      const points = sparkPoints(skuId, cc, currency, channels);
      const compModelRows = byModel.get(p.model_id) ?? [];
      const compRomRows = compModelRows.filter((pp) => normRom(pp.romram) === normRom(p.romram));
      comps.push({
        skuId,
        brand: p.brand,
        modelName: productDisplayName(p),
        romram: p.romram,
        color: p.color,
        lineColor: brandColorOf(p.brand),
        price: lat.price,
        rrp: lat.rrp,
        asOfWeek: lat.weekId,
        ownRomrams: [...agg.romrams].sort(),
        primary: agg.primary,
        colors: [...compRomRows]
          .sort((a, b) => a.sku_id.localeCompare(b.sku_id))
          .map((pp) => ({ color: pp.color, skuId: pp.sku_id, price: latestOf(pp.sku_id, cc, currency, channels).price })),
        points,
        ...extremes(points),
      });
    }
    comps.sort((a, b) => Number(b.primary) - Number(a.primary) || (b.price ?? -1) - (a.price ?? -1));

    models.push({
      modelId,
      modelName: productDisplayName(head),
      brand: head.brand,
      isOwn: head.is_own,
      tierCode: tierOf(head, cc),
      launchPriceUsd: head.ref_price_usd ?? 0,
      lifecyclePct: head.is_own ? lifecycleDeltaOf(prows.map((p) => p.sku_id), cc)?.pct ?? null : null,
      rows,
      comps,
    });
  }

  const order = [...tierOrderOf(scope.industry)].reverse();
  return order.map((tierCode) => ({
    tierCode,
    models: models
      .filter((m) => m.tierCode === tierCode)
      .sort((a, b) => b.launchPriceUsd - a.launchPriceUsd || a.modelName.localeCompare(b.modelName)),
  })).filter((b) => b.models.length > 0);
}
