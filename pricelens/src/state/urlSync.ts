// ============================================================
// URL query 同步（第五十四轮追补⑩，总览↔看板闭环建议③）：
// 页签 / 粒度 / 币种 / 平台店铺 / 主分析产品 写入 location.search（replaceState，
// 不产生历史记录），启动时反向读取——任何页面状态都能复制链接分享/收藏。
// 设计约束：
// - 单一写入口 writeUrlPatch(patch)：读当前 query 合并后写，两个 Provider 各写
//   各的键互不覆盖；
// - main = 逗号分隔配置 key（modelId__romram去空格），恢复时反查 dimProduct 还原
//   ProductSelection（romram 原文 + 最低价颜色 SKU）并逐项成卡（第一百二十轮：
//   同型号不同配置 = 两张卡，不再按型号合并；未选主品的空对不写入 URL）；对比区
//   沿用持久化里同配置卡的手动搭配；第一百一十七轮起参数名 own → main（旧链接仍可读），
//   且任意品牌都可做主分析（角色由用户指定，不再限华为）；
// - 参数不合法（型号不存在等）静默忽略，回退默认/持久化值。
// - 时间键（rs/re + ad，2026-11-29 审计修复 P2-1）：筛选口径同步到地址栏（见
//   readUrlOverrides / FiltersContext 写侧）；跟随态带 ad=1，固定范围只带 rs/re。
// ============================================================
import { dimChannel, dimProduct, dimTime, getDataPackEpoch } from '../data';
type DimProduct = (typeof dimProduct)[number];
import { CONFIG_CHANGED_EVENT } from './lplKeys';
import type { ColumnsView, CompareSource, FiltersState, MainProduct, PickerMode, PlatformSelection, ProductSelection } from './filtersTypes';
import { calendarIndex, isoMondayMs } from '../dataModel/calendarBuckets';
import type { Granularity, StoreType } from '../dataModel/types';
import type { Page } from './PageContext';
import {
  autoComparesFor,
  cardsFromSelections,
  firstLegalSelectionOfModel,
  isHuaweiModel,
  newCardId,
  representativeSkuOf,
  selKey,
  tidyMains,
} from './mainSelection';
import { lowestPriceColorSkuAnyChannel } from '../dataModel/aggregate';
import { defaultAutoComparesFor } from './benchmark';
import { getCurrentCountry } from './currentScope';
import { defaultGroupName, groupDisplayName } from '../components/ProductPicker/groupSplit';

const norm = (s: string): string => s.replace(/\s+/g, '');

// 缓存 dimProduct SKU 索引，避免 URL 编解码逐个线性扫描 dimProduct
let cachedSkuCatalogSig = '';
let cachedSkuById = new Map<string, DimProduct>();
if (typeof window !== 'undefined') {
  window.addEventListener(CONFIG_CHANGED_EVENT, () => {
    cachedSkuCatalogSig = '';
  });
}
function getSkuByIdMap(): Map<string, DimProduct> {
  const len = dimProduct.length;
  const sig = `${getDataPackEpoch()}|${len}|${dimProduct[0]?.sku_id ?? ''}|${dimProduct[len - 1]?.sku_id ?? ''}`;
  if (sig === cachedSkuCatalogSig) return cachedSkuById;
  const map = new Map<string, DimProduct>();
  for (const p of dimProduct) map.set(p.sku_id, p);
  cachedSkuById = map;
  cachedSkuCatalogSig = sig;
  return map;
}

let liveMergeView = false;
const mergeViewListeners = new Set<() => void>();

export function getLiveMergeView(): boolean {
  return liveMergeView;
}

export function setLiveMergeView(next: boolean): void {
  if (liveMergeView === next) return;
  liveMergeView = next;
  for (const fn of mergeViewListeners) fn();
}

export function subscribeLiveMergeView(fn: () => void): () => void {
  mergeViewListeners.add(fn);
  return () => {
    mergeViewListeners.delete(fn);
  };
}

export type UrlViewToggleParam = 'cf' | 'ts' | 'ys';

/** 读取非默认视图开关参数（'0' -> false，'1' -> true，缺省/配置页 -> null，保持默认 URL 干净） */
export function readViewToggleFromUrl(param: UrlViewToggleParam, search?: string): boolean | null {
  try {
    const rawSearch = search ?? (typeof window !== 'undefined' ? window.location.search : '');
    const q = new URLSearchParams(rawSearch);
    if (q.get('p') === 'config') return null;
    const v = q.get(param);
    if (v === '0') return false;
    if (v === '1') return true;
    return null;
  } catch {
    return null;
  }
}

export function readUrlMergeView(): boolean | null {
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.get('p') === 'config') return null;
    const v = q.get('view');
    if (v === 'merged') return true;
    if (v === 'columns') return false;
    if (q.has('main') || q.has('own') || q.has('gcfg') || q.has('rs') || q.has('re') || q.has('pt')) {
      return false;
    }
    return null;
  } catch {
    return null;
  }
}

// ?p= 页参数白名单（与 PageContext 的页清单一致）。已下线页（含 2026-12-04 移除的
// overview 首页及历史演进/2.0 页）老链接静默忽略并回退默认价格走势页。
const PAGES: readonly Page[] = ['dashboard', 'config'];

/** 逗号列表参数 → 去空白、去空项 */
const listParam = (q: URLSearchParams, name: string): string[] =>
  (q.get(name) ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** 桶 id 形状 + 取值（周 YYYYWW 01–53 / 月 YYYYMM 01–12 / 季 YYYYQn）；字典序 = 时间序。
 *  2026-12-04 审计修复 E-25：此前只查形状，`202613`（13 月）、`202600` 这类不存在的桶
 *   也会被读进状态、原样写回地址栏。给了粒度就按粒度查取值范围与桶类型。 */
export function isBucketId(s: string | null | undefined, g?: Granularity | null): s is string {
  if (!s) return false;
  if (calendarIndex('quarter', s) != null) return g == null || g === 'quarter';
  const m = /^(\d{4})(\d{2})$/.exec(s);
  if (!m) return false;
  if (g != null && g !== 'week' && g !== 'month') return false;
  if (g === 'month') return calendarIndex('month', s) != null;
  return isoMondayMs(Number(m[1]), Number(m[2])) != null;
}

/** 数据全集在该粒度下的首尾桶（时间维表为空 = 数据未就绪，返回 null 不拦） */
function dataRangeOf(g: Granularity): [string, string] | null {
  const field = g === 'month' ? 'month_id' : g === 'quarter' ? 'quarter_id' : 'week_id';
  let lo: string | null = null;
  let hi: string | null = null;
  for (const r of dimTime) {
    const v = r[field];
    if (lo == null || v < lo) lo = v;
    if (hi == null || v > hi) hi = v;
  }
  return lo != null && hi != null ? [lo, hi] : null;
}

/** 把链接 / 快照里的时间范围收进数据全集（2026-12-04 审计修复 E-25）：落在数据之外的端点
 *  收到最近的现存桶（周按周表逐周对齐——全库缺采的周不是桶；月 / 季按日历连续），
 *  整个范围都在数据之外、或形状取值不合法 → null（当作没带时间键，不再出现
 *  「状态里是固定范围、图上却是全集」）。 */
export function clampRangeToData(rs: string, re: string, g: Granularity): [string, string] | null {
  if (!isBucketId(rs, g) || !isBucketId(re, g) || rs > re) return null;
  const range = dataRangeOf(g);
  if (range == null) return [rs, re];
  if (g === 'week') {
    const weeks = dimTime.map((r) => r.week_id);
    const start = weeks.find((w) => w >= rs);
    const end = [...weeks].reverse().find((w) => w <= re);
    return start != null && end != null && start <= end ? [start, end] : null;
  }
  const start = rs < range[0] ? range[0] : rs;
  const end = re > range[1] ? range[1] : re;
  return start <= end ? [start, end] : null;
}

/** 渠道 id → 所属平台（维表反查为主，id 三段式「国家:平台:店铺类型」兜底） */
function platformOfShopId(shopId: string): string {
  return dimChannel.find((c) => c.channel_id === shopId)?.platform ?? shopId.split(':')[1] ?? '';
}

/** 平台/店铺选择归一：筛选器选到「某平台下的某个店铺」，state.platform 承载
 *  单渠道（店铺级）、单平台（旧兼容）或混合并集（显式平台 + 店铺，2026-11-14
 *  店铺级恢复后合法——数据层 effectiveChannelIds = 平台渠道 ∪ 店铺）。
 *  归一守卫：渠道是否属于当前国家由 applyScopeDefaults 的
 *  platformSelectionValidFor 校验，越界渠道回落默认口径。
 *  - shopIds 有值 = 店铺（渠道）级。platforms 集合恰为店铺所属平台（旧链接
 *    「plat= 店铺归属平台 + shop=」）→ 按纯店铺级归一（platforms 清空，不放大
 *    成整平台口径）；platforms 里有店铺所属平台之外的显式平台 → 混合并集原样
 *    保留（多店铺照留，并集语义由 effectiveChannelIds 承担）；seller 仅单渠道
 *    时有意义（空串按未选处理，第一百四十一轮）；
 *  - 无 shopIds = 仅平台级多值取一（旧 plat= 链接 / 旧持久化兼容；R7-M1 的
 *    「多平台全量读入」在 readUrlOverrides 读侧先行保真，不经本函数塌缩）；
 *  - 空选 / null = null（默认口径：配置的默认平台店铺 → 默认平台全部渠道，
 *    取价 = 平台内每周折扣率最大的店铺）。 */
export function normalizePlatformSelection(platform: PlatformSelection | null): PlatformSelection | null {
  if (!platform) return null;
  if (platform.shopIds.length > 0) {
    // 卖家细化仅在单渠道时有意义；空串按未选处理（第一百四十一轮）。
    // types 只过滤平台级命中，店铺级归一时清掉（2026-11-17）
    const seller = platform.shopIds.length === 1 && platform.seller ? platform.seller : null;
    if (platform.platforms.length > 0) {
      const shopPlatform = platformOfShopId(platform.shopIds[0]);
      const extra = platform.platforms.filter((p) => p !== shopPlatform);
      if (extra.length > 0)
        return {
          platforms: extra,
          shopIds: [...platform.shopIds],
          seller,
          ...(platform.types?.length ? { types: platform.types } : {}),
        };
    }
    return { platforms: [], shopIds: [platform.shopIds[0]], seller };
  }
  if (platform.platforms.length > 0)
    return {
      platforms: [platform.platforms[0]],
      shopIds: [],
      ...(platform.types?.length ? { types: platform.types } : {}),
    };
  return null;
}

/** 状态 → URL 参数（写侧）：店铺级选择写 `shop={渠道id}` + `plat=`（混合口径 =
 *  显式平台集与店铺所属平台全量逗号序列化；纯店铺级 = 店铺归属平台，由维表
 *  反查，反查不出按渠道 id 三段式兜底）；平台级写 plat=（R7-M1：多平台
 *  并集按逗号全量序列化——读侧 listParam 对称拆分，parse/serialize/reload
 *  往返不丢；单平台输出与旧写侧逐字节相同）；未选两者皆空（调用方写 null 即
 *  删键，连带清掉旧链接残留）。 */
export function platformUrlParamsOf(
  platform: PlatformSelection | null,
): { plat: string | null; shop: string | null; seller: string | null; ctype: string | null } {
  const shopId = platform?.shopIds[0];
  // ctype = 平台勾选的类型子集（2026-11-17「平台、类型、店铺」筛选器）；店铺级直通不写
  const ctype = shopId ? null : platform?.types?.length ? platform.types.join(',') : null;
  if (shopId) {
    const shopPlatform = platformOfShopId(shopId);
    const mixed = [...new Set([...(platform?.platforms ?? []), shopPlatform])].filter(Boolean);
    return { plat: mixed.join(',') || null, shop: shopId, seller: shopId && platform?.seller ? platform.seller : null, ctype };
  }
  const platforms = platform?.platforms ?? [];
  return { plat: platforms.length ? platforms.join(',') : null, shop: null, seller: null, ctype };
}

/**
 * 退役透传（2026-11-14 Eason「平台还是能选到店铺」）：稳定版店铺级降级闸退役
 * ——店铺级（shopIds 单渠道）选择原样保留（数据层
 * effectiveChannelIds 店铺级 = 严格单渠道取价；平台级/自动 = 平台内每周最低价
 * 店铺 = 每周折扣率最大店铺口径，不变）。函数保留壳以稳住看板/持久化/URL 写侧/
 * Agent 四处调用点签名，不再改写任何输入。
 */
export function platformLevelForChannel(platform: PlatformSelection | null): PlatformSelection | null {
  return platform;
}

/** 系列反查：seriesKey → ProductSelection（romram 原文 + 代表色 SKU：周度国家 = 最新有价周
 *  最低折后价 SKU）；不存在 = null。
 *  第一百一十七轮：主分析可任意品牌（旧 ownOnly 白名单随之退役）。
 *  countryCode = 取代表色 SKU 的国家口径（链接自带 c= 时须显式传入：解析发生在
 *  数据层缺省国家切换之前，按持久化国家取色会在该国无价时把主品整个丢掉）。
 *  R2（本轮返修 M1a，同步稳定线 7edadc6）：精确配置在目标国不存在（RU 的
 *  12+512GB 链接进只有 16+512GB 的 ID）时不再整条丢弃，映射到同型号该国首个
 *  合法配置/SKU；型号整体不在目标国 = null（调用方回落默认）。 */
export function productSelectionOfSeriesKey(key: string, countryCode: string = getCurrentCountry()): ProductSelection | null {
  const sep = key.indexOf('__');
  if (sep < 0) return null;
  const modelId = key.slice(0, sep);
  const rom = key.slice(sep + 2);
  // 查询串里没编码的 + 会被读成空格（手敲 / 被中间环节解码过的链接）：'12 256GB' 也按 '12+256GB' 去对，
  // 2026-12-10 扁平化后配置含空格分隔的「 / WiFi」（如 '4+256GB / WiFi'），只替换数字间空格为 '+'，
  // 避免把 '/' 两侧空格误改成 '+/+' 导致对不上原配置（2026-12-04 审计 E-25）。
  const romVariants = new Set([norm(rom), norm(rom.replace(/(\d)\s+(\d)/g, '$1+$2')), norm(rom.replace(/\s+/g, '+'))]);
  const row = dimProduct.find(
    (p) => p.sku_id.startsWith(modelId + '__') && romVariants.has(norm(p.romram)) && p.countries.includes(countryCode),
  );
  if (row) {
    // 2026-12-04 审计：配置在目标国确有其行、只是国家默认平台池里没有价（真实数据里 77 个
    //「国家 × 配置」的链接，如 MX 的 iPad Air M4 8+128GB）——此前会被下面的回落换成同型号的
    // 另一个配置。链接点名了配置就保留它：代表色按任意平台取，都取不到 = 整配置口径。
    const skuId = representativeSkuOf(modelId, row.romram, countryCode) ?? lowestPriceColorSkuAnyChannel(modelId, row.romram, countryCode);
    return { modelId, romram: row.romram, skuIds: skuId ? [skuId] : [] };
  }
  return firstLegalSelectionOfModel(modelId, countryCode);
}

// 兼容旧名（预警跳转等按系列 key 解析任意产品）
export const productSelectionOfAnySeriesKey = productSelectionOfSeriesKey;

function defaultRepSkuOf(modelId: string, romram: string, countryCode: string): string | null {
  return representativeSkuOf(modelId, romram, countryCode) ?? lowestPriceColorSkuAnyChannel(modelId, romram, countryCode) ?? null;
}

function hasCustomRealSkus(sel: ProductSelection, countryCode: string): boolean {
  const skuMap = getSkuByIdMap();
  const realSkus = sel.skuIds.filter((id) => skuMap.has(id));
  if (realSkus.length === 0) return false;
  if (realSkus.length > 1) return true;
  const def = defaultRepSkuOf(sel.modelId, sel.romram, countryCode);
  return def != null && realSkus[0] !== def;
}

function encodeSelToken(sel: ProductSelection, countryCode: string): string {
  const base = `${sel.modelId}__${norm(sel.romram)}`;
  if (!hasCustomRealSkus(sel, countryCode)) return base;
  const skuMap = getSkuByIdMap();
  const realSkus = sel.skuIds.filter((id) => skuMap.has(id));
  const prefix = `${sel.modelId}__`;
  const shortSkus = realSkus.map((id) => (id.startsWith(prefix) ? id.slice(prefix.length) : id)).join('~');
  return shortSkus ? `${base}@${shortSkus}` : base;
}

function decodeSelToken(tok: string, countryCode: string): ProductSelection | null {
  if (!tok || tok === '-') return null;
  const atIdx = tok.indexOf('@');
  const seriesKey = atIdx >= 0 ? tok.slice(0, atIdx) : tok;
  const skuPart = atIdx >= 0 ? tok.slice(atIdx + 1) : '';
  const baseSel = productSelectionOfSeriesKey(seriesKey, countryCode);
  if (!baseSel) return null;
  if (!skuPart) return baseSel;
  const targetRom = norm(baseSel.romram);
  const skuMap = getSkuByIdMap();
  const validSkus = skuPart
    .split('~')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((suf) => {
      const prefixed = `${baseSel.modelId}__${suf}`;
      return skuMap.has(prefixed) ? prefixed : suf;
    })
    .filter((id) => {
      const p = skuMap.get(id);
      return (
        p != null &&
        p.model_id === baseSel.modelId &&
        norm(p.romram) === targetRom &&
        p.countries.includes(countryCode)
      );
    });
  return validSkus.length > 0 ? { ...baseSel, skuIds: validSkus } : baseSel;
}

function isPlainDefaultMains(mains: readonly MainProduct[], countryCode: string): boolean {
  if (mains.length === 0) return true;
  for (const card of mains) {
    if (!card.main) return false;
    if (card.label?.trim()) return false;
    if (hasCustomRealSkus(card.main, countryCode)) return false;
    if (card.compareSources && Object.keys(card.compareSources).length > 0) return false;
    for (const comp of card.compares) {
      if (hasCustomRealSkus(comp, countryCode)) return false;
    }
    const actualExcluded = card.excluded ?? [];
    if (isHuaweiModel(card.main.modelId)) {
      if (card.auto === false) return false;
      const actual = card.compares.map(selKey);
      if (!card.auto) {
        if (actualExcluded.length > 0 || actual.length > 0) return false;
        continue;
      }
      const fullMatrix = autoComparesFor({ id: card.id, main: card.main, compares: [], auto: true }, countryCode).map(selKey);
      const matchesFullMatrix =
        actualExcluded.length === 0
        && actual.length === fullMatrix.length
        && actual.every((k, idx) => k === fullMatrix[idx]);
      if (!matchesFullMatrix) {
        const defaultExpected = defaultAutoComparesFor(card.main, countryCode).map(selKey);
        const matchesDefault =
          actual.length === defaultExpected.length
          && actual.every((k, idx) => k === defaultExpected[idx]);
        if (!matchesDefault) return false;
        const defaultSet = new Set(defaultExpected);
        const expectedExcluded = fullMatrix.filter((k) => !defaultSet.has(k));
        const excludedMatchesDelta =
          actualExcluded.length === 0
          || (actualExcluded.length === expectedExcluded.length
            && expectedExcluded.every((k) => actualExcluded.includes(k)));
        if (!excludedMatchesDelta) return false;
      }
    } else if (actualExcluded.length > 0 || card.compares.length > 0) {
      return false;
    }
  }
  return true;
}

function isPlainFreeMains(mains: readonly MainProduct[], countryCode: string): boolean {
  if (mains.length === 0) return true;
  for (const card of mains) {
    if (!card.main) return false;
    if (card.label?.trim()) return false;
    if (card.compares.length > 0) return false;
    if (card.auto === true) return false;
    if (hasCustomRealSkus(card.main, countryCode)) return false;
  }
  return true;
}

/** 序列化完整产品组配置（含空主品卡、手动/同档对比品、排除项、自定义组名与次级配置多选 SKU）；常规默认卡或纯自由选品无自定义组名/次级 SKU 时返回 null 不入链 */
export function serializeGroupConfigParam(
  mains: readonly MainProduct[],
  countryCode: string,
  pickerMode: PickerMode = 'group',
): string | null {
  if (pickerMode === 'free' && isPlainFreeMains(mains, countryCode)) return null;
  if (pickerMode !== 'free' && isPlainDefaultMains(mains, countryCode)) return null;
  const chunks = mains
    .filter((card) => card.main != null || card.compares.length > 0)
    .map((card) => {
      const autoFlag = card.auto === true ? '1' : '0';
      const mainTok = card.main ? encodeSelToken(card.main, countryCode) : '-';
      const compToks = card.compares
        .map((c) => {
          const src = card.compareSources?.[selKey(c)];
          const prefix = src === 'tier' ? 't.' : src === 'manual' ? 'm.' : '';
          return `${prefix}${encodeSelToken(c, countryCode)}`;
        })
        .join('|');
      const exclToks = (card.excluded ?? []).map((ek) => ek.replace('|', '__')).join('|');
      const labelClean = card.label?.trim() ?? '';
      const labelTok = labelClean ? encodeURIComponent(labelClean) : '';
      if (labelTok) return `${autoFlag}:${mainTok}:${compToks}:${exclToks}:${labelTok}`;
      return exclToks ? `${autoFlag}:${mainTok}:${compToks}:${exclToks}` : `${autoFlag}:${mainTok}:${compToks}`;
    });
  return chunks.length > 0 ? chunks.join(';') : null;
}

export function decodeGroupConfigParam(raw: string, countryCode: string): MainProduct[] | null {
  if (!raw || !raw.trim()) return null;
  const cards: MainProduct[] = [];
  for (const chunk of raw.split(';')) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const [autoFlag = '0', mainTok = '-', compList = '', exclList = '', labelTok = ''] = trimmed.split(':');
    const main = mainTok === '-' ? null : decodeSelToken(mainTok, countryCode);
    if (mainTok !== '-' && !main) continue;
    const compares: ProductSelection[] = [];
    const compareSources: Record<string, CompareSource> = {};
    const seen = new Set<string>();
    const mainKey = main ? selKey(main) : null;
    for (const rawComp of compList.split('|').filter(Boolean)) {
      let src: CompareSource | undefined;
      let tok = rawComp;
      if (rawComp.startsWith('t.')) {
        src = 'tier';
        tok = rawComp.slice(2);
      } else if (rawComp.startsWith('m.')) {
        src = 'manual';
        tok = rawComp.slice(2);
      }
      const sel = decodeSelToken(tok, countryCode);
      if (!sel) continue;
      const k = selKey(sel);
      if (k === mainKey || seen.has(k)) continue;
      seen.add(k);
      compares.push(sel);
      if (src) compareSources[k] = src;
    }
    if (!main && compares.length === 0) continue;
    const excluded = exclList
      .split('|')
      .filter(Boolean)
      .map((ek) => {
        const sep = ek.indexOf('__');
        return sep > 0 ? `${ek.slice(0, sep)}|${norm(ek.slice(sep + 2))}` : null;
      })
      .filter((k): k is string => k != null && !seen.has(k) && k !== mainKey);
    let label: string | undefined;
    if (labelTok) {
      try {
        const decoded = decodeURIComponent(labelTok).trim();
        if (decoded) label = decoded;
      } catch {
        const fallbackLabel = labelTok.trim();
        if (fallbackLabel) label = fallbackLabel;
      }
    }
    const auto = autoFlag === '1' && main != null && isHuaweiModel(main.modelId);
    cards.push({
      id: newCardId(),
      main,
      compares,
      auto,
      ...(label ? { label } : {}),
      ...(Object.keys(compareSources).length > 0 ? { compareSources } : {}),
      ...(excluded.length > 0 ? { excluded } : {}),
    });
  }
  if (cards.length === 0) return null;
  const unlabeledCounts = new Map<string, number>();
  for (const card of cards) {
    if (!card.main || card.label?.trim()) continue;
    const k = selKey(card.main);
    unlabeledCounts.set(k, (unlabeledCounts.get(k) ?? 0) + 1);
  }
  if ([...unlabeledCounts.values()].some((cnt) => cnt >= 2)) {
    const seenUnlabeled = new Map<string, number>();
    const usedNames = new Set(cards.map((c) => groupDisplayName(c)));
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i];
      if (!card.main || card.label?.trim()) continue;
      const k = selKey(card.main);
      if ((unlabeledCounts.get(k) ?? 0) < 2) continue;
      const idx = (seenUnlabeled.get(k) ?? 0) + 1;
      seenUnlabeled.set(k, idx);
      if (idx === 1) continue;
      const baseName = defaultGroupName(card);
      let suffix = idx;
      while (usedNames.has(`${baseName} #${suffix}`)) suffix += 1;
      const assigned = `${baseName} #${suffix}`;
      usedNames.add(assigned);
      cards[i] = { ...card, label: assigned };
    }
  }
  return tidyMains(cards);
}

/** URL 覆写的筛选片段。2026-11-29 审计修复 P2-2：columns 只带分列依据（部分补丁）——
 *  Y 轴共享 / 价差基准不入链，由 FiltersContext 与持久化合并（此前 view= 一见就整包
 *  重建成「共享 Y 轴 + 无基准」，刷新丢失「独立」与基准）。 */
export type UrlFilterOverrides = Partial<Omit<FiltersState, 'columns'>> & { columns?: Partial<ColumnsView> };

/** 启动时读取 URL 覆写（在持久化/默认视图之后应用） */
export function readUrlOverrides(base: { granularity?: Granularity } = {}): {
  page?: Page;
  filters: UrlFilterOverrides;
  hasGroupConfig?: boolean;
  hasDashboardStateParams?: boolean;
} {
  const out: {
    page?: Page;
    filters: UrlFilterOverrides;
    hasGroupConfig?: boolean;
    hasDashboardStateParams?: boolean;
  } = { filters: {} };
  try {
    const q = new URLSearchParams(window.location.search);
    const p = q.get('p');
    if (p && (PAGES as readonly string[]).includes(p)) out.page = p as Page;
    const onConfigPage = p === 'config';
    const viewParam = q.get('view');
    if (
      !onConfigPage &&
      (
        q.has('main') ||
        q.has('own') ||
        q.has('gcfg') ||
        q.has('rs') ||
        q.has('re') ||
        q.has('pt') ||
        q.has('agg') ||
        viewParam === 'columns' ||
        viewParam === 'merged'
      )
    ) {
      out.hasDashboardStateParams = true;
    }
    const g = q.get('g');
    if (g === 'week' || g === 'month' || g === 'quarter') out.filters.granularity = g;
    const cur = q.get('cur');
    if (cur === 'usd' || cur === 'local') out.filters.currency = cur;
    const c = q.get('c');
    if (c) out.filters.countryCode = c;
    const i = q.get('i');
    if (i) out.filters.industry = i as FiltersState['industry'];
    // 第一百二十三轮：按档位主体模式退役，旧链接的 m=tier / t= 参数静默忽略
    // 平台/店铺单选：plat = 平台、shop = 渠道 id（店铺级）；同存时 shop= 优先
    // （normalizePlatformSelection 先吃 shopIds）；旧多值链接取第一个归一。
    // 是否属于链接国家由 applyScopeDefaults 校验（越界回落默认口径）。
    // 2026-11-14（Eason「平台还是能选到店铺」）：稳定版恢复读 shop=/seller=
    //（2026-11-05 复检整改3 的「stable 静默忽略店铺级」随店铺级恢复一并退役），
    // 统一经 normalizePlatformSelection 归一路径；是否钉到具体店铺由
    // ChannelScopeBox 的店铺行表达（2026-11-17 三级级联替换 PlatformSelectBox），
    // 自动口径 = 默认平台池内每周最低价店铺。
    const platforms = listParam(q, 'plat');
    const shopIds = listParam(q, 'shop');
    // ctype = 平台勾选的类型子集（2026-11-17「平台、类型、店铺」筛选器）；
    // 旧链接无此键 = 全部类型（缺省），与既有链接逐字节兼容
    const ctypes = listParam(q, 'ctype').filter((t): t is StoreType => t === '1P' || t === '3P' || t === '独立站');
    if (platforms.length || shopIds.length) {
      // 卖家细化仅店铺级链接可带（shop= 单渠道）；无 shop 时静默忽略
      const seller = shopIds.length === 1 ? q.get('seller') || null : null;
      if (shopIds.length) {
        // 店铺级（含混合并集）：normalizePlatformSelection 归一——旧链接
        // 「plat= 店铺归属平台」不放大成整平台，显式异平台混合原样保留
        out.filters.platform = normalizePlatformSelection({ platforms, shopIds, seller, types: ctypes });
      } else {
        // R7-M1：平台级列表原样读入（合法剔除交给 applyScopeDefaults），不取第一个；
        // 无 seller（平台级不吃 seller 键，与旧归一产出的形一致，锁测逐键可比）
        out.filters.platform = { platforms, shopIds: [], types: ctypes.length ? ctypes : undefined };
      }
    }
    // 2026-12-10 策略 1：pm=free = 自由选品模式（纯手动平权多选，不走对标矩阵自动带出）
    const pm = q.get('pm');
    if (pm === 'free') out.filters.pickerMode = 'free';
    // 第一百一十七轮：main = 主分析配置 key 列表；旧链接的 own 参数同语义读入；gcfg = 完整产品组配置（对比品/空主品/次要属性 SKU）
    const gcfgParam = q.get('gcfg');
    const mainParam = q.get('main') ?? q.get('own');
    const country = c || getCurrentCountry();
    const decodedGroups = gcfgParam ? decodeGroupConfigParam(gcfgParam, country) : null;
    if (decodedGroups && decodedGroups.length > 0) {
      out.filters.mains = decodedGroups;
      out.hasGroupConfig = true;
    } else if (mainParam) {
      const list = mainParam
        .split(',')
        .map((k) => productSelectionOfSeriesKey(k.trim(), country))
        .filter((x): x is ProductSelection => x != null);
      if (list.length > 0) {
        if (pm === 'free') {
          const seen = new Set<string>();
          const freeCards: MainProduct[] = [];
          for (const sel of list) {
            const k = selKey(sel);
            if (seen.has(k)) continue;
            seen.add(k);
            freeCards.push({ id: newCardId(), main: sel, compares: [], auto: false });
          }
          out.filters.mains = freeCards;
          out.hasGroupConfig = true;
        } else {
          // 2026-11-27 起链接里的主分析结构不设卡数上限：只做结构整理（去重、剔与主品同组项）
          out.filters.mains = tidyMains(cardsFromSelections(list));
        }
      }
    }
    // 第一百三十八轮：时间范围 / 价格显示 / 汇总口径进链接——价格操盘最核心的上下文
    // 就是「看哪段时间、折后价还是含 RRP、平均还是最小」。rs/re = 当前生效窗口（形状合法
    // 且 rs ≤ re）。2026-11-13 时间筛选单值化后「退出自适应提示条」随自动时间按钮一并退役。
    // 2026-11-29 审计修复 P2-1：跟随态下筛选条照样把当前生效窗口写进 rs/re（图表把近段
    // 窗口写回状态），所以 rs/re 本身不再等于「手动固定」——写侧跟随态额外带 ad=1。
    // 读侧：ad=1 → 跟随（范围照读入）；只有 rs/re 没有 ad → 固定范围（老链接语义不变）。
    // 2026-12-04 审计修复 E-25：不存在的桶（13 月）、与链接粒度不符的桶、数据之外的时间
    // 不再读进状态。链接没带 g= 时读不到持久化粒度：周 / 月两种粒度各收一次，收得进的那种算数。
    const rs = q.get('rs');
    const re = q.get('re');
    const gParam = out.filters.granularity ?? null;
    const baseGran = base.granularity ?? null;
    // 季桶 id 一眼可辨：没带 g= 也按季收
    const quarterShaped = (v: string | null): boolean => v != null && /^\d{4}Q[1-4]$/.test(v);
    const candidates: Granularity[] = gParam
      ? [gParam]
      : quarterShaped(rs) || quarterShaped(re)
        ? ['quarter']
        : baseGran
          // 没带 g=（手敲 / 老链接）：按启动后的粒度读，免得周 id 被当成月、写进周粒度的状态里
          ? [baseGran]
          : ['week', 'month'];
    const clamped = candidates
      .map((g) => (rs && re ? clampRangeToData(rs, re, g) : null))
      .find((x): x is [string, string] => x != null);
    if (clamped) {
      out.filters.rangeStart = clamped[0];
      out.filters.rangeEnd = clamped[1];
      out.filters.adaptive = q.get('ad') === '1';
    } else if (q.get('ad') === '1') {
      out.filters.adaptive = true;
    }
    const pt = q.get('pt');
    if (pt === 'd' || pt === 'r' || pt === 'dr') {
      out.filters.priceTypes = { discounted: pt.includes('d'), rrp: pt.includes('r') };
    }
    const agg = q.get('agg');
    if (agg === 'avg' || agg === 'min') out.filters.agg = agg;
    // 2026-11-27 二轮「视图：对标 / 分列」：view=columns = 分列视图（缺省/其他值 =
    // 对标，不写键）。分列只剩按品牌（2026-12-02 系列 / 档位退役）：旧链接的
    // by=series / by=tier 读入即落品牌，不再报错也不保留
    if (!onConfigPage && viewParam === 'columns') {
      out.filters.viewMode = 'columns';
      out.filters.columns = { groupBy: 'brand' };
      // 2026-12-01 摆位图：lay=placement = 分列的摆位形态。部分补丁：只在带键时覆写，
      // 缺键沿用持久化（写侧摆位恒写键，同一浏览器里地址栏与持久化同步）
      if (q.get('lay') === 'placement') {
        out.filters.columns.layout = 'placement';
        if (q.get('dc') === '1') out.filters.columns.dualCurrency = true;
        if (q.get('hf') === '1') {
          out.filters.columns.historyFallback = true;
          const hfwRaw = q.get('hfw');
          if (hfwRaw === 'all') {
            out.filters.columns.historyFallbackWeeks = null;
          } else if (hfwRaw != null && /^\d+$/.test(hfwRaw)) {
            const n = Number(hfwRaw);
            out.filters.columns.historyFallbackWeeks = Number.isInteger(n) && n >= 1 && n <= 52 ? n : 4;
          } else {
            out.filters.columns.historyFallbackWeeks = 4;
          }
        }
        if (q.get('plm') === 'exact') out.filters.columns.placementMode = 'exact';
      }
    } else if (!onConfigPage && viewParam === 'merged') {
      out.filters.viewMode = 'compare';
    }
  } catch {
    /* 无 window / 解析失败 = 无覆写 */
  }
  return out;
}

export { writeUrlPatch } from './urlPatch';
