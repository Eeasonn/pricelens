// ============================================================
// 筛选状态：五框状态 + §5.6 联动 + localStorage 持久化（LPL3.filters）
// + §13 CONFIG_CHANGED_EVENT 监听（配置保存后，自动匹配开 = 华为主品卡
//   对比区立即按新矩阵重算）
// 默认视图（2026-10-20 真实数据接入起）：周 · USD · 平台 = 该国默认电渠（「国家主要电渠」首个）
// · 新访客和重置只打开本国 GT 7 Pro 与配置的对标竞品。显式产业和选品继续按原规则恢复。
// 第一百一十七轮（统一产品选择器）：own/competitors → mains（每主品卡自带对比区）。
// 第一百二十轮（第三次迭代）：卡收敛为唯一主品（main: ProductSelection | null）；
// 持久化 v12（v10/v11 载荷自动迁移，见 mainSelection.migrateV10/expandV11Cards）。
// 导出名 FiltersProvider / useFilters 与返回结构 { state, actions } 不变。
// ============================================================
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  ColumnsView,
  CompareSource,
  FiltersActions,
  FiltersState,
  MainProduct,
  PlatformScopeNotice,
  PlatformSelection,
  ProductSelection,
} from './filtersTypes';
import type { Granularity } from '../dataModel/types';
import { useAdminViews } from '../access/role';
import { CONFIG_CHANGED_EVENT, LPL } from './lplKeys';
import { dataMeta, dimChannel, dimDefaultPresentation, dimProduct, dimRegion, dimTime, factPriceWeekly } from '../data';
import { mostDataColorSku, pricedSkuSetForScope, representativeColorSku } from '../dataModel/aggregate';
import { normalizePlatformScope, platformQueryEquals } from '../dataModel/platformScope';
import type { LawfulPlatformScope } from '../dataModel/platformScope';
import { getCurrentCountry, setCurrentCountry } from './currentScope';
import { installingMarket, withPagesMarket } from '../data/pagesNavigation';
import { setLocalCurrencyByCountry } from './fx';
import type { Industry } from '../dataModel/types';
import { convertRangeBuckets } from '../components/FilterBar/timeUtils';
import { compareRomram, modelIdOf, invalidateLatestPriceCache, productHasDataInCountry, brandOfModel, ownBrand } from '../components/ProductCascader/tree';
import { seriesKeyMatches, seriesKeyOf } from '../chart/PriceTrend/tableModel';
import { defaultAutoComparesFor } from './benchmark';
import { autoComparesFor, buildCards, expandV11Cards, migrateV10, mainsValidFor, newCardId, remapMainsForScope, restoreAutoOn, selKey, tidyMains, toggleAllAuto, toggleCardAuto, withAutoOn, withCompares, withComparesAdded } from './mainSelection';
import {
  getLiveMergeView,
  platformLevelForChannel,
  platformUrlParamsOf,
  readUrlMergeView,
  readUrlOverrides,
  readViewToggleFromUrl,
  serializeGroupConfigParam,
  setLiveMergeView,
  subscribeLiveMergeView,
  writeUrlPatch,
} from './urlSync';
import { isDataToolOnly } from '../appSurface';
import { readPageViewState, subscribePageViewState, writePageViewState } from './usePageViewState';
import { dataBucketRange, defaultTailBuckets, enumerateBuckets } from '../chart/PriceTrend/helpers';
import { normalizeDataScope } from '../dataModel/scope';
import { usePage } from './PageContext';

/** 平台默认选择：null = 该国默认电渠（数据层 effectiveChannelIds 解析） */
export const DEFAULT_PLATFORM_SELECTION: PlatformSelection | null = null;

/** 国家切换时同步数据层缺省国家与本币注册（纯函数层无 state 访问，靠此读取当前口径） */
function syncScopeRegistries(countryCode: string): void {
  setCurrentCountry(countryCode);
  setLocalCurrencyByCountry(countryCode);
}
syncScopeRegistries('RU');

const firstWeek = dimTime[0]?.week_id ?? '202619';
const lastWeek = dimTime[dimTime.length - 1]?.week_id ?? '202642';

/** §15.4-A13 默认视图（数据相关默认勾选在 loadInitialState 里按数据就绪情况叠加） */
export const defaultFilters: FiltersState = {
  countryCode: 'RU',
  industry: 'phone',
  mains: [],
  viewMode: 'compare', // 视图默认 = 对标；选择草稿恒为 mains，视图只决定怎么摆
  pickerMode: 'group', // 默认进入对标组模式（2026-12-10 策略 1）
  columns: { groupBy: 'brand', baselineKey: null }, // 分列：按品牌、Y 轴恒共享、无默认基准
  platform: DEFAULT_PLATFORM_SELECTION, // null = 该国默认电渠
  granularity: 'week', // 第四十二轮：默认周（迪总「时间默认取周」）
  adaptive: true, // 2026-11-13 时间筛选单值化：true = 默认近段窗口（周8/月6/季4，defaultTailBuckets）跟产品；手动改时间置 false 固定。「自动时间」按钮已退役，字段仅作状态壳（旧持久化/Agent 补丁兼容）
  rangeStart: firstWeek, // 与周粒度自洽的默认范围（跟随态会被默认近段窗口覆盖）
  rangeEnd: lastWeek,
  currency: 'usd', // 默认 USD（真实数据按行内汇率折算）
  priceTypes: { discounted: true, rrp: false }, // 第五十轮：RRP 默认不勾选（图面聚焦折后价；要看账面价手动勾回）
  agg: 'avg',
  platformScopeNotice: null, // R7-M1：稳定版平台口径归一说明（无归一 = null）
};

/**
 * 默认视图版本：默认态字段（粒度/币种/竞品带出等）变更时 +1。
 * 持久化载荷带上 v；旧版本视为过期 → 本次启动直接落新默认视图（其后照常留存用户改动）。
 * v3（2026-10-14）：+autoMatch 开关、RRP 默认开。
 * v4（2026-10-14）：平台默认选中 OZON（第三十六轮起数据=单平台口径，筛选器显性化）。
 * v5（2026-10-15）：时间默认取周。
 * v6（2026-10-15）：RRP 默认不勾选（第五十轮）。
 * v7（2026-10-14）：+预警中心订阅/阈值字段（第五十二轮）。
 * v8（2026-10-14）：平台默认 = 我司官方店铺「Ozon Россия」单店铺（第五十三轮）；
 *   本轮平台口径改为独立可选，不再随竞品匹配方式锁定。
 * v9（2026-10-16，追补⑨）：预警细化——alertThreshold 单阈值 → alertTypes/alertThresholds
 *   四类开关+阈值 + alertProducts 按产品覆写；v8 持久化迁移保留订阅与旧阈值（三类同值）。
 * v10（2026-10-20）：真实数据接入——SKU/渠道 id 空间全部更换，旧持久化整体失效落新默认。
 * v11（2026-10-21，第一百一十七轮）：own/competitors → mains（每主品卡自带对比区）；
 *   v10 载荷读入后自动迁移（migrateV10：矩阵补对比区）。
 * v12（2026-10-21，第一百二十轮）：卡收敛为唯一主品（main: ProductSelection | null）；
 *   v11 卡 configs[] 展开为逐配置卡（expandV11Cards：首卡继承对比区，其余落空）。
 */
const DEFAULTS_V = 12;

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** platform 字段形状（2026-11-16 审视修复）：undefined/null = 自动口径合法；
 *  显式对象必须 platforms/shopIds 双字符串数组 + seller 字符串|null。本文件
 *  自述威胁模型含「手工编辑过的存储」——坏 platform（如 shopIds 非数组）此前
 *  直通状态树，在 aggregate.effectiveChannelIds 的 .includes 处崩渲染。 */
function isChannelTypes(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every((t) => t === '1P' || t === '3P' || t === '独立站'));
}

function isPlatformSelectionShape(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (!isRecord(value)) return false;
  return isStringArray(value.platforms)
    && isStringArray(value.shopIds)
    && (value.seller === undefined || value.seller === null || typeof value.seller === 'string')
    && isChannelTypes(value.types);
}

function isProductSelection(value: unknown): value is ProductSelection {
  if (!isRecord(value)) return false;
  return typeof value.modelId === 'string'
    && typeof value.romram === 'string'
    && isStringArray(value.skuIds)
    && isPlatformSelectionShape(value.platform);
}

function isProductSelectionArray(value: unknown): value is ProductSelection[] {
  return Array.isArray(value) && value.every(isProductSelection);
}

function isMainProduct(value: unknown): value is MainProduct {
  if (!isRecord(value)) return false;
  return typeof value.id === 'string'
    && (value.main === null || isProductSelection(value.main))
    && isProductSelectionArray(value.compares)
    && (value.auto === undefined || typeof value.auto === 'boolean')
    && (value.label === undefined || typeof value.label === 'string')
    // 2026-11-27 来源并集：登记（selKey → manual|tier）与排除清单（selKey）形状校验——
    // 坏形状由调用方当作旧卡（无登记）处理，不作废整包
    && (value.compareSources === undefined || isCompareSources(value.compareSources))
    && (value.excluded === undefined || isStringArray(value.excluded));
}

function isCompareSources(value: unknown): value is Record<string, CompareSource> {
  return isRecord(value) && Object.values(value).every((v) => v === 'manual' || v === 'tier');
}

/** v11 旧卡形（modelId + configs[]）——读入后 expandV11Cards 展开 */
function isV11MainProduct(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return typeof value.modelId === 'string'
    && isProductSelectionArray(value.configs)
    && isProductSelectionArray(value.compares);
}

function isMainProductArray(value: unknown): value is MainProduct[] {
  return Array.isArray(value) && value.every(isMainProduct);
}

function isPlatformSelection(value: unknown): value is PlatformSelection | null {
  if (value === null) return true;
  return (
    isRecord(value) &&
    isStringArray(value.platforms) &&
    isStringArray(value.shopIds) &&
    (value.seller === undefined || value.seller === null || typeof value.seller === 'string') &&
    isChannelTypes(value.types)
  );
}

/** R7-M1：持久化里的归一说明（provenance）形状校验——note 文本 + 目标国 +
 *  描述的归一后口径；坏形状跳过该字段（不入 required，不作废整包）。 */
function isPlatformScopeNotice(value: unknown): value is PlatformScopeNotice {
  if (!isRecord(value)) return false;
  return typeof value.note === 'string'
    && typeof value.countryCode === 'string'
    && isPlatformSelection(value.platform);
}

function isPriceTypes(value: unknown): value is FiltersState['priceTypes'] {
  return isRecord(value) && typeof value.discounted === 'boolean' && typeof value.rrp === 'boolean';
}

/** 读出的持久化载荷：v12 载 mains；v11 载旧卡形（随后展开）；v10 载旧 own/competitors；
 *  旧载荷的 analysisMode / panorama（2026-11-27 一轮的分析结构）在 loadBaseState 迁移
 *  到视图字段（viewMode / columns）后丢弃 */
interface PersistedPayload extends Partial<FiltersState> {
  v?: number;
  legacyOwn?: ProductSelection[];
  legacyCompetitors?: ProductSelection[];
  legacyV11Mains?: { modelId: string; configs: ProductSelection[]; compares: ProductSelection[] }[];
  legacyAnalysisMode?: 'compare' | 'panorama';
  legacyPanorama?: LegacyPanorama;
}

/** 旧品牌全景草稿形状（迁移专用）：brands[].sels 逐条按选择形状校验 */
interface LegacyPanorama {
  brands: { brand: string; sels: ProductSelection[] }[];
  sharedY?: boolean;
  baselineKey?: string | null;
}

function isProductSelectionLike(value: unknown): value is ProductSelection {
  if (!isRecord(value)) return false;
  return typeof value.modelId === 'string' && typeof value.romram === 'string'
    && Array.isArray(value.skuIds) && value.skuIds.every((id) => typeof id === 'string');
}

function isLegacyPanorama(value: unknown): value is LegacyPanorama {
  if (!isRecord(value) || !Array.isArray(value.brands)) return false;
  if (value.sharedY !== undefined && typeof value.sharedY !== 'boolean') return false;
  if (value.baselineKey !== undefined && value.baselineKey !== null && typeof value.baselineKey !== 'string') return false;
  return value.brands.every((b) => isRecord(b) && typeof b.brand === 'string' && Array.isArray(b.sels) && b.sels.every(isProductSelectionLike));
}

/** 分列视图设置的形状校验（坏形状跳过字段，不作废整包）。
 *  2026-12-02 系列 / 档位分组退役：旧载荷的 groupBy = series / tier 仍是合法形状（读入后归一为品牌，
 *  见 normalizeColumnsView），旧字段 sharedY 不校验不读。 */
export function isColumnsView(value: unknown): value is ColumnsView {
  if (!isRecord(value)) return false;
  if (value.groupBy !== undefined && value.groupBy !== 'brand' && value.groupBy !== 'series' && value.groupBy !== 'tier') return false;
  if (value.baselineKey !== undefined && value.baselineKey !== null && typeof value.baselineKey !== 'string') return false;
  if (value.baselineByGroup !== undefined && (!isRecord(value.baselineByGroup) || !Object.values(value.baselineByGroup).every((v) => v === null || typeof v === 'string'))) return false;
  // 2026-12-01 摆位图：layout 可缺省（旧载荷 = 趋势）；非法值作废 columns 字段
  if (value.layout !== undefined && value.layout !== 'trend' && value.layout !== 'placement') return false;
  if (value.dualCurrency !== undefined && typeof value.dualCurrency !== 'boolean') return false;
  if (value.historyFallback !== undefined && typeof value.historyFallback !== 'boolean') return false;
  if (
    value.historyFallbackWeeks !== undefined
    && value.historyFallbackWeeks !== null
    && (typeof value.historyFallbackWeeks !== 'number'
      || !Number.isInteger(value.historyFallbackWeeks)
      || value.historyFallbackWeeks < 1
      || value.historyFallbackWeeks > 52)
  ) {
    return false;
  }
  if (value.placementMode !== undefined && value.placementMode !== 'list' && value.placementMode !== 'exact') return false;
  return true;
}

/** 持久化 / 旧链接里的分列设置 → 当前形状：分组依据归一为品牌，退役字段（sharedY）不进状态 */
export function normalizeColumnsView(value: ColumnsView): ColumnsView {
  const out: ColumnsView = { groupBy: 'brand', baselineKey: value.baselineKey ?? null };
  if (value.baselineByGroup) out.baselineByGroup = value.baselineByGroup;
  if (value.layout) out.layout = value.layout;
  if (value.dualCurrency === true) out.dualCurrency = true;
  if (value.historyFallback === true) out.historyFallback = true;
  if (value.historyFallbackWeeks === null) {
    out.historyFallbackWeeks = null;
  } else if (
    typeof value.historyFallbackWeeks === 'number'
    && Number.isInteger(value.historyFallbackWeeks)
    && value.historyFallbackWeeks >= 1
    && value.historyFallbackWeeks <= 52
  ) {
    out.historyFallbackWeeks = value.historyFallbackWeeks;
  }
  if (value.placementMode === 'exact') out.placementMode = 'exact';
  return out;
}

/**
 * 仅接收可安全消费的持久化字段。
 * localStorage 可能来自旧版本、手工编辑或损坏 JSON，不能直接 spread 到状态里，
 * 否则 `mains: null`、`platform: "..."` 等值会在渲染期间触发运行时异常。
 */
function readPersistedState(raw: string | null): PersistedPayload | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const v = typeof parsed.v === 'number' ? parsed.v : 0;
    if (v !== 10 && v !== 11 && v !== 12) return null;

    const mainsOk = v === 12 ? isMainProductArray(parsed.mains) : v === 11
      ? Array.isArray(parsed.mains) && parsed.mains.every(isV11MainProduct)
      : false;
    const checks: Array<[keyof FiltersState | 'legacyOwn' | 'legacyCompetitors' | 'legacyV11Mains', boolean]> = [
      [v === 12 ? 'mains' : v === 11 ? ('legacyV11Mains' as const) : 'legacyOwn', v === 10 ? isProductSelectionArray(parsed.own) : mainsOk],
      // 2026-11-29 审计修复 P2-4：空 mains 的来由标记（可缺省；坏形状跳过字段不作废整包）
      ['mainsEmptiedByData', parsed.mainsEmptiedByData == null || typeof parsed.mainsEmptiedByData === 'boolean'],
      [v === 10 ? 'legacyCompetitors' : 'platform', v === 10 ? isProductSelectionArray(parsed.competitors) : isPlatformSelection(parsed.platform)],
      ['platform', isPlatformSelection(parsed.platform)],
      // R7-M1：归一说明随包留存（坏形状跳过，不作废整包——口径本身仍合法可恢复）
      ['platformScopeNotice', parsed.platformScopeNotice == null || isPlatformScopeNotice(parsed.platformScopeNotice)],
      // 口径（国家/产业）随载荷恢复：写侧一直整包写入，读侧漏掉会让裸根链接的
      // 新会话静默回落 RU/phone 并把旧国家选择当无效覆盖掉。值非法/缺失 =
      // 跳过该项落默认口径（不入 required，不因此作废整包）。
      ['countryCode', typeof parsed.countryCode === 'string' && dimRegion.some((r) => r.country_code === parsed.countryCode)],
      ['industry', parsed.industry === 'phone' || parsed.industry === 'tablet' || parsed.industry === 'wearable'
        || parsed.industry === 'audio' || parsed.industry === 'iot' || parsed.industry === 'pc'],
      ['granularity', parsed.granularity === 'week' || parsed.granularity === 'month' || parsed.granularity === 'quarter'],
      ['adaptive', typeof parsed.adaptive === 'boolean'],
      ['rangeStart', typeof parsed.rangeStart === 'string'],
      ['rangeEnd', typeof parsed.rangeEnd === 'string'],
      ['currency', parsed.currency === 'usd' || parsed.currency === 'local'],
      ['priceTypes', isPriceTypes(parsed.priceTypes)],
      ['agg', parsed.agg === 'avg' || parsed.agg === 'min'],
      // 第一百二十六轮：autoMatch 键退役——旧载荷里的残留值不读不写
      // 预警订阅 / 阈值（alertSubs 等）随预警中心退役（2026-12-01）：旧载荷里的键不读，也不再要求存在
      // 2026-11-27 二轮「视图：对标 / 分列」：viewMode / columns 可缺省（旧载荷无此键
      // = 对标 + 默认分列设置）；坏形状跳过该字段（不入 required，不作废整包）。
      // 旧载荷的 analysisMode / panorama 不进 rest——在 loadBaseState 迁移后丢弃
      ['viewMode', parsed.viewMode == null || parsed.viewMode === 'compare' || parsed.viewMode === 'columns'],
      ['pickerMode', parsed.pickerMode == null || parsed.pickerMode === 'group' || parsed.pickerMode === 'free'],
      ['columns', parsed.columns == null || isColumnsView(parsed.columns)],
    ];
    const required = checks.filter(([key]) =>
      key !== 'countryCode' && key !== 'industry'
      // R7-M1：归一说明是可再生物质（口径本身可重新归一），坏形状/缺失只跳过字段
      && key !== 'platformScopeNotice'
      && key !== 'viewMode' && key !== 'pickerMode' && key !== 'columns'
      // P2-4：空 mains 来由标记可缺省（旧载荷没有 = 按原语义当显式清空），不入 required
      && key !== 'mainsEmptiedByData'
      // v10/v11 复用的 platform 键形随数据换代漂移（渠道 id 空间两度更换）：
      // 不再因它作废整包——无效时跳过该字段回落默认电渠（与 countryCode 同等
      // 宽限，可迁移的用户选择不陪葬）；v12 载荷 platform 仍在 required
      && !(v !== 12 && key === 'platform'));
    if (required.some(([, valid]) => !valid)) return null;

    const rest: PersistedPayload = { v };
    for (const [key, valid] of checks) {
      if (!valid) continue;
      if (key === 'legacyOwn') rest.legacyOwn = parsed.own as ProductSelection[];
      else if (key === 'legacyCompetitors') rest.legacyCompetitors = parsed.competitors as ProductSelection[];
      else if (key === 'legacyV11Mains')
        rest.legacyV11Mains = parsed.mains as { modelId: string; configs: ProductSelection[]; compares: ProductSelection[] }[];
      else if (key !== 'mains' || v === 12) {
        // 缺失的可选字段（R7-M1 platformScopeNotice 未写入时）不落显式 undefined，
        // 避免 spread 覆盖默认值
        const value = (parsed as UnknownRecord)[key];
        // 2026-12-02：分列设置读入即归一（旧 series / tier → 品牌，退役的 sharedY 不进状态）
        if (value !== undefined) (rest as UnknownRecord)[key] = key === 'columns' ? normalizeColumnsView(value as ColumnsView) : value;
      }
    }
    // 旧分析结构载荷（2026-11-27 一轮）：analysisMode / panorama 只作迁移输入带出，
    // 不进 rest（rest 直接 spread 进 FiltersState，旧字段必须留在状态之外）
    if (parsed.analysisMode === 'compare' || parsed.analysisMode === 'panorama') rest.legacyAnalysisMode = parsed.analysisMode;
    if (isLegacyPanorama(parsed.panorama)) rest.legacyPanorama = parsed.panorama;
    return rest;
  } catch {
    return null;
  }
}

/**
 * 某国某产业的默认勾选：
 * 1) 优先取「国家产业默认呈现」（dimDefaultPresentation：国家+产业 → 产业默认，按 sort 升序）：支持多系列多卡；
 *    主品须在默认口径有价（mostDataColorSku，产业默认本配置缺价时回落该型号在该国首个有价配置）；
 *    默认竞品若维表有遗留 SKU 则先过滤有价 SKU，否则按对比品牌顺位前二 + 对标表动态带出（defaultAutoComparesFor）。
 * 2) 若配置为空或没有任何有效卡，兜底回落 dim_region.default_own_models → 维表首个在默认平台池内有价的我司型号。
 */
function computeDataDefaults(countryCode: string, industry: Industry): Partial<FiltersState> {
  if (!dimProduct.length) return {};
  syncScopeRegistries(countryCode);
  const skuCatalog = new Map(dimProduct.map((p) => [p.sku_id, p]));
  const countryHasFacts = factPriceWeekly.some((f) => f.country_code === countryCode);
  const compSelOfSku = (skuId: string): ProductSelection | null => {
    const p = skuCatalog.get(skuId);
    if (!p || p.industry !== industry) return null;
    if (p.countries.length > 0 && !p.countries.includes(countryCode)) return null;
    const modelId = modelIdOf(p);
    if (countryHasFacts && !mostDataColorSku(modelId, p.romram, countryCode, null)) {
      return null;
    }
    return { modelId, romram: p.romram, skuIds: [skuId] };
  };

  const countryConfigured = dimDefaultPresentation.filter((d) => d.country_code === countryCode && d.industry === industry);
  const industryConfigured = countryConfigured.length > 0
    ? []
    : dimDefaultPresentation.filter((d) => (d.country_code == null || d.country_code === '') && d.industry === industry);
  const configured = (countryConfigured.length > 0 ? countryConfigured : industryConfigured)
    .slice()
    .sort((a, b) => a.sort - b.sort);
  if (configured.length > 0) {
    const cards: MainProduct[] = [];
    const seenMain = new Set<string>();
    for (const entry of configured) {
      let skuId = mostDataColorSku(entry.own_model_id, entry.own_romram, countryCode);
      if (!skuId && (entry.country_code == null || entry.country_code === '')) {
        const candidateRomrams = [
          ...new Set(
            dimProduct
              .filter((p) => p.model_id === entry.own_model_id && p.industry === industry && productHasDataInCountry(p, countryCode))
              .map((p) => p.romram),
          ),
        ].sort(compareRomram);
        for (const r of candidateRomrams) {
          skuId = mostDataColorSku(entry.own_model_id, r, countryCode);
          if (skuId) break;
        }
      }
      if (!skuId) continue;
      const ownRow = skuCatalog.get(skuId);
      const romram = ownRow?.romram ?? entry.own_romram;
      const mainSel: ProductSelection = { modelId: entry.own_model_id, romram, skuIds: [skuId] };
      const mainKey = selKey(mainSel);
      if (seenMain.has(mainKey)) continue;
      seenMain.add(mainKey);

      const matrixKeys = autoComparesFor({ id: '', main: mainSel, compares: [] }, countryCode, null).map(selKey);
      const matrixSet = new Set(matrixKeys);
      const compares: ProductSelection[] = [];
      const compareSources: Record<string, CompareSource> = {};
      const seenCmp = new Set<string>([mainKey]);
      for (const cmpSku of entry.competitor_sku_ids ?? []) {
        const cmpSel = compSelOfSku(cmpSku);
        if (!cmpSel) continue;
        const cmpKey = selKey(cmpSel);
        if (seenCmp.has(cmpKey)) continue;
        seenCmp.add(cmpKey);
        compares.push(cmpSel);
        if (!matrixSet.has(cmpKey)) {
          compareSources[cmpKey] = 'manual';
        }
      }
      if (compares.length === 0) {
        const derived = defaultAutoComparesFor(mainSel, countryCode, industry, null);
        const list = derived.length > 0 ? derived : autoComparesFor({ id: '', main: mainSel, compares: [] }, countryCode, null);
        for (const autoSel of list) {
          const cmpKey = selKey(autoSel);
          if (seenCmp.has(cmpKey)) continue;
          seenCmp.add(cmpKey);
          compares.push(autoSel);
          if (!matrixSet.has(cmpKey)) {
            compareSources[cmpKey] = 'manual';
          }
        }
      }
      const excluded = matrixKeys.filter((k) => !seenCmp.has(k));
      cards.push({
        id: newCardId(),
        main: mainSel,
        compares,
        auto: true,
        ...(Object.keys(compareSources).length > 0 ? { compareSources } : {}),
        ...(excluded.length > 0 ? { excluded } : {}),
      });
    }
    if (cards.length > 0) return { mains: cards };
  }

  const region = dimRegion.find((r) => r.country_code === countryCode);
  const preferred = region?.default_own_models[industry];
  const inCountry = (p: (typeof dimProduct)[number]) => p.is_own && p.industry === industry && productHasDataInCountry(p, countryCode);
  /** 型号 × 配置在默认口径下取得到代表 SKU = 成默认卡，否则 null */
  const cardOf = (modelId: string, romram: string): MainProduct | null => {
    // 代表 SKU = 该配置下有价周数最多的版本（2026-12-01 Eason：次级配置默认选数据最多的那个）
    const skuId = mostDataColorSku(modelId, romram, countryCode);
    if (!skuId) return null;
    const config: ProductSelection = { modelId, romram, skuIds: [skuId] };
    // 默认卡 = 匹配竞品开（与默认视图「对比自动匹配开」的既有语义一致；
    // 华为主品矩阵未覆盖时对比区为空、开关保持开着随矩阵更新跟随）。
    // 对比区与自动匹配路径同源（autoComparesFor：剔主品自身组、卡配额收口），
    // 不再直接取矩阵行——矩阵含主品自身组时会主品/对比重复占线
    return { id: newCardId(), main: config, compares: autoComparesFor({ id: '', main: config, compares: [] }, countryCode, null), auto: true };
  };
  /** 型号的配置名升序逐一试取，第一个在默认口径下有价的配置成卡 */
  const firstPricedCardOf = (modelId: string, pool: (typeof dimProduct)[number][]): MainProduct | null => {
    const romrams = [...new Set(pool.filter((p) => p.model_id === modelId).map((p) => p.romram))].sort();
    for (const romram of romrams) {
      const card = cardOf(modelId, romram);
      if (card) return card;
    }
    return null;
  };
  const preferredRows = preferred ? dimProduct.filter((p) => p.model_id === preferred && inCountry(p)) : [];
  if (preferredRows.length) {
    const card = firstPricedCardOf(modelIdOf(preferredRows[0]), preferredRows);
    if (card) return { mains: [card] };
  }
  // 首选型号无有价配置（或矩阵未覆盖该国该产业）→ 按维表顺序找首个有价的我司型号
  const others = dimProduct.filter((p) => p.model_id !== preferred && inCountry(p));
  if (!others.length) return { mains: [] };
  for (const modelId of [...new Set(others.map(modelIdOf))]) {
    const card = firstPricedCardOf(modelId, others);
    if (card) return { mains: [card] };
  }
  return { mains: [] };
}

/* ---------- 口径整理实现（原稳定线 4966d02；2026-11-27 演进版退场后是唯一实现） ---------- */
/** t428u R7-M1 · 归一说明（provenance）的统一收口：任何入口（load / actions.set /
 *  换国 applyScopeDefaults）过 normalizePlatformScope 后由此决定 state 上的说明——
 *  - 本次归一产生了说明（剔除/透明展开）→ 以本次结果为准（幂等：同输入同说明，
 *    单字段存续，不可能重复叠加）；
 *  - 归一幂等无说明（输入已是合法平台级）→ 沿用「仍能描述当前口径」的既有说明
 *    （补丁/快照随带的说明优先于继承值——undo 整态恢复），否则清空：换国、
 *    deliberate 换平台/重置后旧说明不再成立，绝不泄漏陈旧口径。
 *  t428u R8-M1 · 候选分两层：incoming（补丁/快照随带）之后还有 inherited（落地前
 *  state 上的既有说明）——Agent 结果卡 open/apply 补丁携带的是归一后的规范平台
 *  且不带说明键（validateFilterPatch 也不放行该键），幂等归一无新说明时按 R7 会
 *  把仍成立的说明清掉（同口径交接丢失 provenance）。继承同样过「国家 + 口径集合
 *  相等」校验：真正换国/换平台/重置的旧说明描述不了新口径，自然不成立；补丁
 *  显式 platformScopeNotice:null = deliberate 清除（跳过继承），缺键 ≠ 显式 null。 */
function resolveScopeNotice(
  countryCode: string,
  scope: LawfulPlatformScope,
  incoming: PlatformScopeNotice | null | undefined,
  inherited?: PlatformScopeNotice | null,
): PlatformScopeNotice | null {
  if (scope.note) return { note: scope.note, countryCode, platform: scope.platform };
  if (incoming && incoming.countryCode === countryCode && platformQueryEquals(incoming.platform, scope.platform)) return incoming;
  if (inherited && inherited.countryCode === countryCode && platformQueryEquals(inherited.platform, scope.platform)) return inherited;
  return null;
}

/** 口径（国家/产业）变化后的状态整理：规范作用域、平台/店铺归一到目标国合法
 *  口径（R5-M1：共享 lawfulPlatformScope——保留合法子集，全部非法才回 null，
 *  seller 合法性同函数处理；R6-M1：稳定版再经 normalizePlatformScope 把店铺级
 *  透明展开为平台级——Agent 结果卡 open/apply 补丁落地后的 state 不再保留
 *  shopIds，与计算/导航口径一致；R7-M1：归一说明随 state 落地，页内条幅与
 *  Agent 卡边界据此展示展开/剔除事实）、主分析先整组同型号合法化
 *  （R4-m1/S1：逐 SKU 过滤 / 同配置换 SKU / 同型号首个合法配置），全部型号
 *  缺席才重算默认卡；开启「自动匹配竞品」的组对比区随新口径矩阵重算（矩阵
 *  分国，维表换代同样在启动读档时借此自愈） */
/** 该国在渠道维表中登记的全部平台查询（用于跨平台检查产品在本国是否有价，避免非默认平台误删其他平台在售型号） */
function allCountryPlatformsOf(countryCode: string): PlatformSelection | undefined {
  const platforms = [...new Set(dimChannel.filter((c) => c.country_code === countryCode).map((c) => c.platform))];
  return platforms.length > 0 ? { platforms, shopIds: [], seller: null } : undefined;
}

/** 切换或恢复平台口径时无损重映射代表颜色 SKU：
 *  若当前 (modelId, romram) 所选 skuIds 在目标平台无报价，但同型号同规格的另一颜色 SKU 在目标平台有报价，
 *  则自动切换到目标平台的代表颜色 SKU；若该型号/规格在目标平台整体无报价（如仅 Amazon 在售而切到 Jarir），
 *  原样保留产品选择不删组、不删型号。 */
function remapMainsColorSkusForPlatform(
  mains: MainProduct[],
  countryCode: string,
  industry: Industry,
  platform: PlatformSelection | null,
): MainProduct[] {
  if (!mains.length) return mains;
  const pricedOnPlat = pricedSkuSetForScope(countryCode, platform);
  if (!pricedOnPlat) return mains;
  const remapSel = (sel: ProductSelection): ProductSelection => {
    if (sel.skuIds.length === 0) return sel;
    if (sel.platform && (sel.platform.platforms.length > 0 || sel.platform.shopIds.length > 0)) return sel;
    if (sel.skuIds.some((id) => pricedOnPlat.has(id))) return sel;
    const repSku = representativeColorSku(sel.modelId, sel.romram, countryCode, platform);
    if (!repSku || !pricedOnPlat.has(repSku)) return sel;
    const validInScope = dimProduct.some(
      (p) => p.sku_id === repSku && p.industry === industry && p.countries.includes(countryCode),
    );
    if (!validInScope) return sel;
    return sel.skuIds.length === 1 && sel.skuIds[0] === repSku ? sel : { ...sel, skuIds: [repSku] };
  };
  let anyChanged = false;
  const next = mains.map((card) => {
    const nextMain = card.main ? remapSel(card.main) : null;
    let compChanged = false;
    const nextComps = card.compares.map((c) => {
      const rc = remapSel(c);
      if (rc !== c) compChanged = true;
      return rc;
    });
    if (nextMain === card.main && !compChanged) return card;
    anyChanged = true;
    return {
      ...card,
      main: nextMain,
      compares: compChanged ? nextComps : card.compares,
    };
  });
  return anyChanged ? next : mains;
}

function applyScopeDefaultsStable(s: FiltersState, force: boolean): FiltersState {
  const scope = normalizeDataScope({ countryCode: s.countryCode, industry: s.industry });
  syncScopeRegistries(scope.countryCode);
  const platformScope = normalizePlatformScope(scope.countryCode, s.platform);
  const platformScopeNotice = resolveScopeNotice(scope.countryCode, platformScope, s.platformScopeNotice);
  // 空 mains = 用户显式清空（空态），读档/读链接时不回填默认卡；口径切换
  // 走 switchScope 的 force=true 照常重算默认卡。R4-m1：旧选择先尝试同型号
  // 合法化，落得下就保留（RU Mate X6 12+512 → ID 16+512），不再一律默认重算。
  // 2026-12-13 §3.3：先按国家全平台（countryWidePlatform）校验型号存在性，绝不因非默认平台（如 Jarir）F5 刷新删掉其他平台在售型号，随后再按当前平台重映射代表颜色 SKU。
  const countryWidePlatform = allCountryPlatformsOf(scope.countryCode);
  const sanitized = s.mains.length ? remapMainsForScope(s.mains, scope.countryCode, scope.industry, countryWidePlatform) : s.mains;
  const mains = sanitized
    ? remapMainsColorSkusForPlatform(sanitized, scope.countryCode, scope.industry, platformScope.platform)
    : [];
  // 2026-11-29 审计修复 P2-4：数据缺席导致的空选品（mainsEmptiedByData，见 filtersTypes）
  // 不算用户显式清空——读档 / 读链接走到这里时同样按「需要重算默认卡」处理，数据回来
  // 就有默认卡。此前数据缺席的清空与用户清空走同一条路，落盘后永远按「用户清空」尊重。
  const emptiedByData = s.mains.length === 0 && s.mainsEmptiedByData === true;
  const needMain = force || emptiedByData || (s.mains.length > 0 && mains.length === 0);
  const defaults = needMain ? computeDataDefaults(scope.countryCode, scope.industry) : {};
  const next: FiltersState = {
    ...s,
    ...scope,
    platform: platformScope.platform,
    platformScopeNotice,
    mains: needMain ? (defaults.mains ?? []) : mains,
    pickerMode: needMain ? 'group' : (s.pickerMode === 'free' ? 'free' : 'group'),
    // 需要默认卡却算不出来（该国该口径确实没数据）→ 标记为数据缺席；其余一律 false
    mainsEmptiedByData: needMain && !(defaults.mains?.length),
  };
  if (!needMain && next.pickerMode !== 'free') {
    const withMatrix = next.mains.map((c) => (c.auto && c.main ? withAutoOn(c, scope.countryCode, null) : c));
    next.mains = remapMainsColorSkusForPlatform(withMatrix, scope.countryCode, scope.industry, platformScope.platform);
  } else if (needMain && platformScope.platform != null) {
    next.mains = remapMainsColorSkusForPlatform(next.mains, scope.countryCode, scope.industry, platformScope.platform);
  }
  return next;
}

/** 2026-12-10 国家与产品同级筛选：跨国切换时 0 命中回落目标国默认产品的一次性轻提示通道（不落盘） */
const countryFallbackListeners = new Set<(text: string) => void>();
export function subscribeCountryFallbackNotice(listener: (text: string) => void): () => void {
  countryFallbackListeners.add(listener);
  return () => { countryFallbackListeners.delete(listener); };
}
function emitCountryFallbackNotice(text: string): void {
  for (const listener of countryFallbackListeners) listener(text);
}

const masterMainsKeyOf = (industry: string): string => `${LPL.filters}.masterMains.${industry}`;
interface MasterMainsSnap {
  mains: MainProduct[];
  emptied?: boolean;
}
function readMasterMains(industry: string): MasterMainsSnap | null {
  try {
    const raw = sessionStorage.getItem(masterMainsKeyOf(industry));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { mains?: unknown; emptied?: unknown };
    if (!isMainProductArray(parsed.mains)) return null;
    return { mains: parsed.mains, emptied: parsed.emptied === true };
  } catch {
    return null;
  }
}
function writeMasterMains(industry: string, mains: MainProduct[], emptied = false): void {
  try {
    sessionStorage.setItem(masterMainsKeyOf(industry), JSON.stringify({ mains, ...(emptied ? { emptied: true } : {}) }));
  } catch {
    /* ignore */
  }
}
function clearMasterMains(industry?: string): void {
  try {
    if (industry) {
      sessionStorage.removeItem(masterMainsKeyOf(industry));
      return;
    }
    const prefix = `${LPL.filters}.masterMains.`;
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(prefix)) sessionStorage.removeItem(k);
    }
  } catch {
    /* ignore */
  }
}

/** 选品浮窗跨产业暂存草稿点击「应用」时落盘其他产业的会话快照与跨国主选（不切换当前产业） */
export function persistIndustryMainsDraft(
  countryCode: string,
  industry: Industry,
  mains: MainProduct[],
  pickerMode: FiltersState['pickerMode'] = 'group',
): void {
  const snapKey = `${LPL.filters}.mainsOf.${countryCode}.${industry}`;
  let existingPlatform: PlatformSelection | null = null;
  try {
    const raw = sessionStorage.getItem(snapKey);
    if (raw) {
      const snap = JSON.parse(raw) as { platform?: unknown };
      if ('platform' in snap && snap.platform != null && isPlatformSelection(snap.platform)) {
        existingPlatform = snap.platform;
      }
    }
    sessionStorage.setItem(
      snapKey,
      JSON.stringify({
        mains,
        ...(existingPlatform != null ? { platform: existingPlatform } : {}),
        ...(pickerMode === 'free' ? { pickerMode: 'free' } : {}),
      }),
    );
  } catch {
    /* ignore */
  }
  writeMasterMains(industry, mains, mains.length === 0);
}

/** 口径切换（国家/产业变化）。2026-12-10 国家与产品同级筛选规则：
 *  · 同产业仅换国家（!industryChanged && !explicitMains）：
 *    优先以本产业跨国主选清单（masterMains，无则 prev.mains）映射到目标国——
 *    1) 至少有 1 组存活 → 保留存活产品（缺席产品隐藏，不覆盖 masterMains，切回原国可恢复）；
 *    2) 显式清空态 → 保持空态；
 *    3) 0 命中 → 回落目标国默认产品并通知轻提示（masterMains 仍保留原选）。
 *  · 切换产业（industryChanged）：各产业型号互不相交，按原「目标国×产业快照 → 目标产业 masterMains → 默认」恢复。 */
function switchScopeStable(prev: FiltersState, next: FiltersState, explicitMains: boolean, explicitPlatform = false): FiltersState {
  // 快照键含产业维度：纯产业切换同样要保住「回切后还原」，键只按国会把
  // 当前产业的卡覆盖进该国快照，回切时校验不过即永久丢卡
  const snapKeyOf = (cc: string, industry: string) => `${LPL.filters}.mainsOf.${cc}.${industry}`;
  const readSnapPlatform = (cc: string, industry: string): PlatformSelection | null => {
    try {
      const raw = sessionStorage.getItem(snapKeyOf(cc, industry));
      if (!raw) return null;
      const snap = JSON.parse(raw) as { platform?: unknown };
      if (!('platform' in snap) || snap.platform == null) return null;
      return isPlatformSelection(snap.platform) ? snap.platform : null;
    } catch {
      return null;
    }
  };
  const writeSnapshot = (
    cc: string,
    industry: string,
    mains: MainProduct[],
    emptiedByData = false,
    platform: PlatformSelection | null = null,
    pickerMode: FiltersState['pickerMode'] = 'group',
  ) => {
    try {
      // 2026-11-29 审计修复 P2-4：因数据缺席而空的快照带上标记——它不是用户清空。
      // 标记为假时不写键，快照载荷与此前逐字节相同（旧快照无此键 = 显式清空）；
      // 2026-12-09 P1-5：平台口径随国家×产业快照保存（null 默认口径不写冗余键），跨国切换时恢复目标国快照（首访回落 null = 国家默认平台）
      sessionStorage.setItem(
        snapKeyOf(cc, industry),
        JSON.stringify({
          mains,
          ...(emptiedByData ? { emptiedByData: true } : {}),
          ...(platform != null ? { platform } : {}),
          ...(pickerMode === 'free' ? { pickerMode: 'free' } : {}),
        }),
      );
    } catch {
      /* 存储不可用时跳过快照，走默认重算 */
    }
  };
  // 无条件落盘（含清空后的空数组）：空数组 = 用户显式清空的合法快照，不写
  // 会让清空前的旧快照残留，来回切口径时复活、显式清空被静默撤销
  writeSnapshot(
    prev.countryCode,
    prev.industry,
    prev.mains,
    prev.mains.length === 0 && prev.mainsEmptiedByData === true,
    prev.platform,
    prev.pickerMode,
  );
  const nextScope = normalizeDataScope({ countryCode: next.countryCode, industry: next.industry });
  const countryChanged = prev.countryCode !== nextScope.countryCode;
  const industryChanged = prev.industry !== nextScope.industry;
  const rawTargetPlatform = explicitPlatform
    ? next.platform
    : countryChanged
      ? readSnapPlatform(nextScope.countryCode, nextScope.industry)
      : next.platform;
  const scopedNext: FiltersState =
    !explicitPlatform && countryChanged
      ? {
          ...next,
          platform: normalizePlatformScope(nextScope.countryCode, rawTargetPlatform).platform,
          platformScopeNotice: null,
        }
      : next;
  if (explicitMains) {
    // R4-S3：显式空数组 = 清空态——落到空看板，不查快照、不回填默认，
    // 并把目标国快照与本产业跨国主选同步为空（此后普通切走/切回都保持空态）
    if (scopedNext.mains.length === 0) {
      const applied = applyScopeDefaultsStable({ ...scopedNext, mains: [] }, false);
      writeSnapshot(applied.countryCode, applied.industry, [], false, applied.platform, applied.pickerMode);
      writeMasterMains(applied.industry, [], true);
      return applied;
    }
    // R3 M1a/R5 + R4-S1：显式口径先整组合法化（逐 SKU 过滤/同型号映射）；
    // 合法化后的口径同步目标国快照与跨国主选。
    const remapped = remapMainsForScope(scopedNext.mains, nextScope.countryCode, nextScope.industry, allCountryPlatformsOf(nextScope.countryCode));
    if (remapped) {
      const applied = applyScopeDefaultsStable({ ...scopedNext, mains: remapped }, false);
      writeSnapshot(applied.countryCode, applied.industry, applied.mains, false, applied.platform, applied.pickerMode);
      writeMasterMains(applied.industry, applied.mains, false);
      return applied;
    }
    // 型号整体缺席 → 下方安全回落（快照 → 默认重算）；explicitAbsent 标记
    // 让回落不再对补丁里的缺席口径做同型号重映射（缺型号 = 落默认，不是猜旧选择）
    return scopeFallbackStable(scopedNext, snapKeyOf, true, industryChanged);
  }
  // 2026-12-10 国家与产品同级筛选：同产业切换国家时，始终保留当前已选产品（只过滤掉目标国无数据的型号），
  // 不被历史目标国快照覆盖；0 命中时才回落目标国默认产品并提示，且保留原跨国主选以便切回原国完整恢复。
  if (countryChanged && !industryChanged) {
    let master = readMasterMains(prev.industry);
    if (!master) {
      if (prev.mains.length > 0) {
        master = { mains: prev.mains, emptied: false };
        writeMasterMains(prev.industry, prev.mains, false);
      } else if (!prev.mainsEmptiedByData) {
        master = { mains: [], emptied: true };
        writeMasterMains(prev.industry, [], true);
      }
    }
    if (master?.emptied) {
      return applyScopeDefaultsStable({ ...scopedNext, mains: [], mainsEmptiedByData: false }, false);
    }
    const sourceMains = master?.mains.length ? master.mains : prev.mains;
    if (sourceMains.length > 0) {
      const remapped = remapMainsForScope(sourceMains, nextScope.countryCode, nextScope.industry, allCountryPlatformsOf(nextScope.countryCode));
      if (remapped && remapped.length > 0) {
        return applyScopeDefaultsStable({ ...scopedNext, mains: remapped, mainsEmptiedByData: false }, false);
      }
      const fallback = applyScopeDefaultsStable(scopedNext, true);
      const regionName = dimRegion.find((r) => r.country_code === nextScope.countryCode)?.country_name ?? nextScope.countryCode;
      emitCountryFallbackNotice(`原选产品在${regionName}暂无数据，已切换为默认产品`);
      return fallback;
    }
  }
  return scopeFallbackStable(scopedNext, snapKeyOf, false, industryChanged);
}

/** 快照 → 跨产业 masterMains → 同型号映射 → 默认重算的公共回落（R4-m1 优先级 1-3）。 */
function scopeFallbackStable(
  next: FiltersState,
  snapKeyOf: (cc: string, industry: string) => string,
  explicitAbsent: boolean,
  industryChanged = false,
): FiltersState {
  const applied = applyScopeDefaultsStable(next, true);
  try {
    const raw = sessionStorage.getItem(snapKeyOf(applied.countryCode, applied.industry));
    if (raw) {
      const snap = JSON.parse(raw) as { mains: unknown; emptiedByData?: unknown; pickerMode?: unknown };
      const snapMode = snap.pickerMode === 'free' ? 'free' : 'group';
      const mains = isMainProductArray(snap.mains) ? snap.mains : null;
      // 空数组也是合法快照：还原空态而非回落重算默认卡；非空快照仍须整组在新
      // 口径有效（R3 M1a 起含配置/SKU 校验）。mainsValidFor 对空数组返回 false
      // 的既有语义不动（读档重算判定还依赖它），此处单独放行空快照。
      // 2026-11-29 审计修复 P2-4：空快照分两种——用户显式清空 → 原样还原空态（标记
      // false）；因数据缺席而空（快照带 emptiedByData）→ 不算显式清空：口径现在有
      // 数据（applied 已算出默认卡）就落默认卡，仍没数据则保持空态与标记
      if (mains && !mains.length) {
        if (snap.emptiedByData === true) return applied;
        return { ...applied, mains: [], pickerMode: snapMode, mainsEmptiedByData: false };
      }
      if (mains && mainsValidFor(mains, applied.countryCode, applied.industry)) {
        // R4-S2：快照还原同样过整组合法化——主品逐 SKU 过滤，手动对比区按目标
        // 口径校验/剥离（型号缺席剔除、配置漂移同型号映射）、selKey 去重、对比区
        // 不按条数截断；auto 标记与合法手动搭配保留
        const restored = remapMainsForScope(mains, applied.countryCode, applied.industry, allCountryPlatformsOf(applied.countryCode));
        if (restored) {
          const withAuto = snapMode === 'free' ? restored : restored.map((c) => (c.auto && c.main ? withAutoOn(c, applied.countryCode, null) : c));
          return {
            ...applied,
            pickerMode: snapMode,
            mains: remapMainsColorSkusForPlatform(withAuto, applied.countryCode, applied.industry, applied.platform),
            mainsEmptiedByData: false,
          };
        }
      }
    }
  } catch {
    /* 坏 JSON / 类型不符：走 masterMains / 同型号映射 / 默认重算 */
  }
  if (industryChanged && !explicitAbsent) {
    const master = readMasterMains(applied.industry);
    if (master) {
      if (master.emptied) {
        return applyScopeDefaultsStable({ ...next, mains: [], mainsEmptiedByData: false }, false);
      }
      if (master.mains.length > 0) {
        const remappedMaster = remapMainsForScope(master.mains, applied.countryCode, applied.industry, allCountryPlatformsOf(applied.countryCode));
        if (remappedMaster && remappedMaster.length > 0) {
          return applyScopeDefaultsStable({ ...next, mains: remappedMaster, mainsEmptiedByData: false }, false);
        }
      }
    }
  }
  // R4-m1 (2)：无合法快照时，旧选择同型号映射目标国首个合法配置
  // （RU Mate X6 12+512 → ID 16+512）。显式缺型号的回落不走这条路
  if (!explicitAbsent && next.mains.length) {
    const remapped = remapMainsForScope(next.mains, next.countryCode, next.industry, allCountryPlatformsOf(next.countryCode));
    if (remapped) return applyScopeDefaultsStable({ ...next, mains: remapped }, false);
  }
  // (3) 同型号也无 → 目标国默认重算
  return applied;
}

// ------------------------------------------------------------
// 2026-11-27 演进版退场：口径整理收敛为单一实现（原稳定线 4966d02：含 R6–R8
// 平台级透明归一 + 归一说明）。迭代线实现（R5-M1 共享落地规则 + 每线口径归一）
// 与按构建通道 STABLE 分发的分支一并删除。
// ------------------------------------------------------------
function applyScopeDefaults(s: FiltersState, force: boolean): FiltersState {
  // 2026-11-27 二轮：品牌全景草稿退场——选择恒为 mains（其自有按口径快照与收口
  // 在 stable 实现内），分列视图设置（分组/共享/基准）不随口径切换重置；
  // 基准失效的清空在 mains 写入路径统一收口（sanitizeBaseline）
  return sanitizeBaseline(applyScopeDefaultsStable(s, force));
}

function switchScope(
  prev: FiltersState,
  next: FiltersState,
  explicitMains = false,
  explicitTime = false,
  explicitGranularity = false,
  explicitRange = false,
  explicitPlatform = false,
): FiltersState {
  const scoped = switchScopeStable(prev, next, explicitMains, explicitPlatform);
  return swapRangeSnapshot(prev, scoped, explicitTime, explicitGranularity, explicitRange);
}

// 2026-11-09 用户反馈「自动时间不按逻辑来」根因②：手动范围/自动态此前是全局
// 单份，切国家/产业把上一个口径的范围原样带进新口径（自动开着会自校正，手动
// 模式永远错位）。现随 mainsOf 快照同思路按 国家.产业 隔离：切走落盘、切入恢复；
// 目标口径无快照（首次到访）= 回自动重算，杜绝串扰。sessionStorage = 标签页各自
// 持有，双开标签互不污染。
const rangeSnapKeyOf = (cc: string, industry: string) => `${LPL.filters}.rangeOf.${cc}.${industry}`;
function swapRangeSnapshot(prev: FiltersState, scoped: FiltersState, explicitTime: boolean, explicitGranularity = false, explicitRange = false): FiltersState {
  try {
    sessionStorage.setItem(rangeSnapKeyOf(prev.countryCode, prev.industry), JSON.stringify({
      adaptive: prev.adaptive, rangeStart: prev.rangeStart, rangeEnd: prev.rangeEnd,
      // 2026-11-18 P1-5：快照必须带粒度，否则恢复成「粒度 + 另一粒度的桶 id」——
      // filterBounds indexOf 落空图表显全集，且错配被 URL/持久化写盘跨会话钉死
      granularity: prev.granularity,
    }));
  } catch {
    /* 存储不可用时跳过快照 */
  }
  const convertScopedGranularity = (state: FiltersState): FiltersState => {
    if (explicitRange || state.granularity === prev.granularity) return state;
    const conv = convertRangeBuckets(state.rangeStart, state.rangeEnd, prev.granularity, state.granularity);
    return { ...state, rangeStart: conv.start, rangeEnd: conv.end };
  };
  // 补丁显式带了时间（Agent 定位固定单周、链接 rs/re）= 以补丁为准，不做快照回填；但跨口径只切粒度而未传 rs/re 时仍须换算桶 ID
  if (explicitTime) return convertScopedGranularity(scoped);
  try {
    const raw = sessionStorage.getItem(rangeSnapKeyOf(scoped.countryCode, scoped.industry));
    if (raw) {
      const snap = JSON.parse(raw) as { adaptive?: unknown; rangeStart?: unknown; rangeEnd?: unknown; granularity?: unknown };
      if (typeof snap.adaptive === 'boolean') {
        let granularity = scoped.granularity;
        let rangeStart = typeof snap.rangeStart === 'string' ? snap.rangeStart : scoped.rangeStart;
        let rangeEnd = typeof snap.rangeEnd === 'string' ? snap.rangeEnd : scoped.rangeEnd;
        const snapGran = snap.granularity;
        const isGranularity = (v: unknown): v is Granularity => v === 'week' || v === 'month' || v === 'quarter';
        if (isGranularity(snapGran) && snapGran !== granularity) {
          if (explicitGranularity) {
            const conv = convertRangeBuckets(rangeStart, rangeEnd, snapGran, granularity);
            rangeStart = conv.start;
            rangeEnd = conv.end;
          } else {
            granularity = snapGran;
          }
        }
        return {
          ...scoped,
          adaptive: snap.adaptive,
          rangeStart,
          rangeEnd,
          granularity,
        };
      }
      return convertScopedGranularity(scoped);
    }
  } catch {
    /* 坏 JSON：保持现值 */
  }
  const next = scoped.adaptive || explicitTime ? scoped : { ...scoped, adaptive: true };
  return convertScopedGranularity(next);
}

/**
 * 启动恢复：
 * 1) 无持久化 / 持久化版本旧于 v10 → 新默认视图（周 · USD · 默认主分析卡 + 其配置对比）；
 * 2) v11/v12 → mains 照原样恢复；v10 → own/competitors 迁移成卡（migrateV10，矩阵补对比区）。
 * 第一百二十六轮起无启动自愈重算——对比区以持久化为准，可用「全部自动匹配」一键取回。
 * 2026-11-26 Eason（默认逻辑）：恢复时华为主品卡强制 auto=true（restoreAutoOn），
 * 对比区由 applyScopeDefaults 末尾 withAutoOn 按当前口径矩阵重算——刷新/重开一律
 * 默认开自动匹配；「关」只在单次界面交互内有效，不跨刷新存活。
 */

/** 分列基准随 mains 收口：基准（selKey）不再指向 mains 里任何主品/对比条目即清空。
 *  所有写 mains 的路径（setMains / setCardCompares / addCardCompares / autoMatch 开关 /
 *  set / 迁移 / scope 收口）统一过这里——基准只认「在册的选择」，不猜用户意图。 */
function sanitizeBaseline(s: FiltersState): FiltersState {
  const validKeys = new Set<string>();
  const validSeriesKeys: string[] = [];
  for (const c of s.mains) {
    if (c.main != null) {
      validKeys.add(selKey(c.main));
      validSeriesKeys.push(seriesKeyOf(c.main));
    }
    for (const cmp of c.compares) {
      validKeys.add(selKey(cmp));
      validSeriesKeys.push(seriesKeyOf(cmp));
    }
  }
  const hasValidBaselineKey = (k: string): boolean =>
    validKeys.has(k) || validSeriesKeys.some((sk) => seriesKeyMatches(k, sk));
  const key = s.columns?.baselineKey;
  const clearMain = key != null && !hasValidBaselineKey(key);
  const byGroup = s.columns?.baselineByGroup;
  let nextByGroup: Record<string, string | null> | undefined = byGroup;
  let groupChanged = false;
  if (byGroup) {
    for (const [grp, gKey] of Object.entries(byGroup)) {
      if (gKey != null && !hasValidBaselineKey(gKey)) {
        if (!groupChanged) {
          nextByGroup = { ...byGroup };
          groupChanged = true;
        }
        delete nextByGroup![grp];
      }
    }
  }
  if (!clearMain && !groupChanged) return s;
  return {
    ...s,
    columns: {
      ...s.columns,
      ...(clearMain ? { baselineKey: null } : {}),
      ...(groupChanged ? { baselineByGroup: nextByGroup } : {}),
    },
  };
}

/**
 * 旧分析结构迁移（2026-11-27 二轮「视图：对标 / 分列」；品牌全景草稿与
 * analysisMode 退场）：持久化 / URL 读入后统一调用。
 * - analysisMode === 'panorama' 且旧全景有选择：
 *   mains 空 → 全景选择折成一张卡（主品 = 首个我司品牌选择、其余 = 对比、来源
 *   manual、auto:false；无我司选择 = 无主的空对）；
 *   mains 非空 → mains 为准（全景选择是同一批产品的另一种摆法，不重复并入）。
 *   两路都 viewMode = 'columns'、groupBy = brand，沿用 baselineKey
 *   （基准不在迁移后选择中由随后的 mains 收口清空）。
 * - analysisMode === 'compare' / 缺省 → 视图字段原样（新载荷已带则尊重）。
 * 迁移后 legacyAnalysisMode / legacyPanorama 不再存在。
 */
function migrateLegacyView(base: FiltersState, legacy: { mode?: 'compare' | 'panorama'; panorama?: LegacyPanorama }): FiltersState {
  if (legacy.mode !== 'panorama') return base;
  const pano = legacy.panorama;
  const sels = pano ? pano.brands.flatMap((b) => b.sels) : [];
  const columns: ColumnsView = {
    groupBy: 'brand',
    baselineKey: pano?.baselineKey ?? null,
  };
  let mains = base.mains;
  const noSel = !mains.some((c) => c.main != null) && !mains.some((c) => c.compares.length > 0);
  if (sels.length > 0 && noSel) {
    const own = sels.find((s) => brandOfModel(s.modelId) === ownBrand()) ?? null;
    const seen = new Set<string>(own ? [selKey(own)] : []);
    const compares: ProductSelection[] = [];
    const compareSources: Record<string, CompareSource> = {};
    for (const s of sels) {
      const k = selKey(s);
      if (seen.has(k)) continue;
      seen.add(k);
      compares.push(s);
      compareSources[k] = 'manual';
    }
    mains = [{ id: newCardId(), main: own, compares, auto: false, compareSources }];
  }
  return { ...base, mains, viewMode: 'columns', columns };
}

/** 首屏只选一个真实在本国目录中的主品，竞品沿用本国自动对标。
 * 不修改管理台的国家产业模板。旧包没有该型号时沿用原有的产业默认呈现。 */
function openingDashboard(countryCode: string): FiltersState {
  const country = normalizeDataScope({ countryCode, industry: 'wearable' }).countryCode;
  const gt = dimProduct.find((p) => p.industry === 'wearable' && p.is_own &&
    p.model_id === 'own-huawei-watch-gt-7-pro' && p.countries.includes(country));
  if (!gt) return applyScopeDefaults({ ...defaultFilters, countryCode: country }, true);
  const sku = mostDataColorSku(gt.model_id, gt.romram, country, null) ?? gt.sku_id;
  const mains = buildCards([{ modelId: gt.model_id, romram: gt.romram, skuIds: [sku] }],
    { auto: true, countryCode: country, platform: null });
  return { ...defaultFilters, countryCode: country, industry: 'wearable', mains };
}

function loadBaseStateWithFlag(): { state: FiltersState; hasPersisted: boolean } {
  let restored: FiltersState | null = null;
  let raw: string | null = null;
  try {
    raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(LPL.filters);
  } catch {
    // 隐私模式/受限 iframe 中 localStorage 可能可见但不可读；直接走默认状态。
  }
  const parsed = readPersistedState(raw);
  if (parsed) {
    // ≤v9 一律落默认（readPersistedState 只放行 v10/11/12）
    const { v: _v, legacyOwn, legacyCompetitors, legacyV11Mains, legacyAnalysisMode, legacyPanorama, ...rest } = parsed;
    restored = { ...defaultFilters, ...rest } as FiltersState;
    // 2026-11-27 二轮：旧「分析结构」载荷迁移到视图字段（品牌全景 → 分列视图；
    // 先于 v10/v11 卡迁移——迁移产卡只发生在 mains 无任何选择时，次序不影响）
    // R7-M1（第七轮评审）：读档不做「多平台取一 / 店铺优先」的有损前置归一——
    // 那会先把原始完整输入裁掉（DNS+AE:noon:3P 丢 DNS、DNS+RU:ozon:3P 丢 DNS），
    // 后置的 normalizePlatformScope 只能对着残缺输入归一。原始输入原样进
    // applyScopeDefaults，由共享的「国家合法 + 能力」一体化归一处理：
    // 非法店铺剔除、合法店铺透明展开所属平台、与显式平台并集去重，全部过程
    // 进归一说明（platformScopeNotice，页内可见）。2026-11-27 演进版退场：原
    // 迭代通道专属的「读档前置归一」分支随之删除。
    // 迁移里的矩阵查询（groupsFromBenchmark）按数据层缺省国家取分国对标，须先切到载荷国家，
    // 否则迁移产出的对比区会被别的国家矩阵固化写回
    syncScopeRegistries(restored.countryCode);
    // v10 → v12（第一百一十七轮起）：own/competitors → 逐配置卡
    if (parsed.v === 10) {
      restored.mains = migrateV10(legacyOwn ?? [], legacyCompetitors ?? []);
    }
    // v11 → v12（第一百二十轮）：卡 configs[] 展开为逐配置卡
    if (parsed.v === 11 && legacyV11Mains) {
      restored.mains = expandV11Cards(legacyV11Mains);
    }
    // v12 主路径同样收口卡数/对比配额（与 v10/v11/URL 三条入口对称，
    // 手工编辑过的存储不至于把超限卡直接喂给图表）
    if (parsed.v === 12) {
      // 2026-11-27 起无卡数 / 对比条数上限：只做结构整理（去重、剔与主品同组项），不截断
      restored.mains = tidyMains(restored.mains);
    }
    // 2026-11-26 Eason：自动匹配竞品 = 默认逻辑——刷新/重开把持久化的华为主品卡
    // 强制回 auto=true（对比区由随后 applyScopeDefaults 末尾的 withAutoOn 按当前
    // 口径矩阵统一重算）；「关」只在单次界面交互内有效，不跨刷新存活。
    // 自由选品模式（pickerMode='free'）不强制打开自动匹配，免得刷新复活竞品。
    if (restored.pickerMode !== 'free') {
      restored.mains = restoreAutoOn(Array.isArray(restored.mains) ? restored.mains : []);
    }
    // 2026-11-27 二轮：旧「分析结构」载荷迁移到视图字段（品牌全景 → 分列视图）。
    // 放在卡迁移之后：「mains 是否有选择」按迁移后的最终 mains 判定
    restored = migrateLegacyView(restored, { mode: legacyAnalysisMode, panorama: legacyPanorama });
  }
  // 无持久化 = 首次打开：强制重算默认卡（默认视图 = 默认卡 + 匹配竞品）。
  // 只在「确有持久化载荷」时才尊重空 mains（用户显式清空态，刷新不回填）——
  // 139 轮把 needMain 收紧为「mains 非空且失效才重算」时漏了这条首次路径，
  // 新用户/清过存储的浏览器首屏永远空态（第 144 轮补）
  if (!restored) {
    const { filters } = readUrlOverrides({ granularity: defaultFilters.granularity });
    // 旧地址可能只给 main 而没有 i，继续按原链接的产业解析。
    const state = filters.industry || filters.mains?.length
      ? applyScopeDefaults({ ...defaultFilters }, true)
      : openingDashboard(filters.countryCode ?? defaultFilters.countryCode);
    return { state, hasPersisted: false };
  }
  // 2026-11-29 审计修复 P2-1：时间范围 / 自动态以持久化为准，不再取本口径（国家.产业）
  // 的会话快照（2026-11-09 引入「快照优先」）。快照只在离开某口径时写（swapRangeSnapshot），
  // 持久化 blob 每次变更都写——同一口径下 blob 恒不旧于快照，「快照优先」只会让裸链接
  // 重开时较旧的快照盖掉更新的手动范围（别的标签页改过、或离开后又改过）。快照只
  // 服务会话内的口径切换（切换路径照常读写，按 国家.产业 隔离的契约不变）；跨口径
  // 链接（?c= 目标口径 ≠ 持久化口径）的目标口径范围仍由 applyUrlOverrides →
  // swapRangeSnapshot 还原。
  return { state: applyScopeDefaults(restored, false), hasPersisted: true };
}

/** 启动时才应用 URL；reset 直接从默认态重建，不经此处（避免 URL 覆写锁死重置结果）。 */
function applyUrlOverrides(base: FiltersState, hasPersisted = true): FiltersState {
  // 追补⑩（建议③）：URL 覆写最后应用——分享链接 > 持久化 > 默认视图
  // 链接没带 g= 时时间键按启动后的粒度读（2026-12-04 审计修复 E-25）
  const url = readUrlOverrides({ granularity: base.granularity });
  let restored = base;
  // 先把数据层缺省国家切到链接指定国家（后续矩阵查询按它取分国对标）
  syncScopeRegistries(url.filters.countryCode ?? base.countryCode);
  // 2026-11-29 审计修复 P2-2：view= 入链只带分列依据（url.filters.columns 是部分补丁），
  // baselineKey / layout 不入链、沿用持久化——不能随 url.filters 整包 spread 覆盖
  //（分列视图地址栏恒带 view=，此前一见就重置成「无基准 + 趋势」）。
  // 基准是否仍指向在册产品，交给随后的 applyScopeDefaults → sanitizeBaseline 收口。
  const { columns: urlColumns, ...urlRest } = url.filters;
  if (url.filters.mains?.length) {
    const sameScopeAsBase =
      (urlRest.countryCode ?? base.countryCode) === base.countryCode &&
      (urlRest.industry ?? base.industry) === base.industry;
    const persistedQueues = new Map<string, MainProduct[]>();
    if (hasPersisted && sameScopeAsBase) {
      for (const c of base.mains) {
        if (!c.main) continue;
        const k = selKey(c.main);
        const q = persistedQueues.get(k);
        if (q) q.push(c);
        else persistedQueues.set(k, [c]);
      }
    }
    const takePersistedMatch = (card: MainProduct): MainProduct | undefined => {
      if (!card.main) return undefined;
      const q = persistedQueues.get(selKey(card.main));
      if (!q || q.length === 0) return undefined;
      const labelTrim = card.label?.trim() ?? '';
      if (labelTrim) {
        const idx = q.findIndex((item) => (item.label?.trim() ?? '') === labelTrim);
        if (idx >= 0) return q.splice(idx, 1)[0];
      }
      return q.shift();
    };
    if (url.hasGroupConfig) {
      const hydrated = url.filters.mains.map((card) => {
        const prev = takePersistedMatch(card);
        if (!prev) return card;
        const prevCompByKey = new Map(prev.compares.map((c) => [selKey(c), c] as const));
        return {
          ...card,
          id: prev.id,
          main:
            card.main && prev.main?.platform !== undefined && card.main.platform === undefined
              ? { ...card.main, platform: prev.main.platform }
              : card.main,
          compares: card.compares.map((comp) => {
            const prevComp = prevCompByKey.get(selKey(comp));
            return prevComp?.platform !== undefined && comp.platform === undefined
              ? { ...comp, platform: prevComp.platform }
              : comp;
          }),
        };
      });
      restored = {
        ...restored,
        ...urlRest,
        mains: hydrated,
      };
    } else {
      // URL 只声明主品结构（有哪些卡、卡序、每张卡的主品型号 × 配置）；地址栏没声明的
      // 字段（main 含取价口径与多版本、compares、auto、compareSources、excluded、label）一律
      // 取持久化里同「型号×配置」的卡——否则刷新/分享链接会清掉用户手动配好的对比。
      // 2026-11-29 审计修复 P1-2：此前只带回 compares / auto——compareSources / excluded
      // 丢失后，华为主品卡被置为自动匹配开，并集只保留矩阵产出：手动 / 同档推荐项被删、
      // 被移除的矩阵项复活；卡自己的 main（platform、多版本 skuIds）也被 URL 的新建空卡顶掉。
      // restoreAutoOn 兜住「链接直开、持久化里没有的华为主品卡」——自动匹配默认开
      //（2026-11-26 Eason）。
      const effPickerMode = url.filters.pickerMode ?? (url.hasDashboardStateParams ? 'group' : restored.pickerMode);
      const mergedRaw = url.filters.mains.map((card) => {
        const prev = takePersistedMatch(card);
        return prev ? { ...card, ...prev } : card;
      });
      const merged = effPickerMode === 'free' ? mergedRaw : restoreAutoOn(mergedRaw);
      restored = {
        ...restored,
        ...urlRest,
        mains: merged,
      };
    }
  } else if (Object.keys(urlRest).length > 0) {
    restored = { ...restored, ...urlRest };
  }
  if (urlColumns) {
    const nextCols: ColumnsView = { ...restored.columns, ...urlColumns };
    if (urlColumns.layout !== 'placement') {
      delete nextCols.layout;
      delete nextCols.dualCurrency;
      delete nextCols.historyFallback;
      delete nextCols.historyFallbackWeeks;
      delete nextCols.placementMode;
    } else {
      if (!urlColumns.dualCurrency) delete nextCols.dualCurrency;
      if (!urlColumns.historyFallback) {
        delete nextCols.historyFallback;
        delete nextCols.historyFallbackWeeks;
      } else if (urlColumns.historyFallbackWeeks === undefined) {
        nextCols.historyFallbackWeeks = 4;
      }
      if (urlColumns.placementMode !== 'exact') delete nextCols.placementMode;
    }
    restored = { ...restored, columns: nextCols };
  } else if (url.filters.viewMode === undefined && url.hasDashboardStateParams) {
    // 分享链接显式带看板态参数且无 view=columns/merged 时，明确落回「产品组」视图，不被本地旧 localStorage 的 viewMode='columns' 污染
    restored = { ...restored, viewMode: 'compare' };
  }
  if (url.filters.pickerMode === undefined && url.hasDashboardStateParams) {
    // 分享链接带看板态且未声明 pm=free 时，统一回到默认对标组模式，避免 localStorage 的 free 模式与 auto:true 卡冲突
    restored = { ...restored, pickerMode: 'group' };
  }
  // 2026-12-10 Eason：跨国 URL 直达且未显式指定 plat= 时，不沿用旧国平台（避免触发「xx国家没有xx渠道」归一说明）
  if (urlRest.countryCode != null && urlRest.countryCode !== base.countryCode && urlRest.platform === undefined) {
    restored = { ...restored, platform: null, platformScopeNotice: null };
  }
  // 2026-11-27 二轮：品牌全景从未进过 URL（视图无 legacy URL 参数可映射；
  // view / by 键由 readUrlOverrides 读入 url.filters）
  // 全新无持久化首访且 URL 切了国家/产业（未显式指定 main=）：按目标口径重算默认呈现，不将 defaultFilters(RU) 的重叠型号硬映射过去
  const freshScopeChange =
    !hasPersisted &&
    !url.filters.mains?.length &&
    ((urlRest.countryCode != null && urlRest.countryCode !== base.countryCode) ||
      (urlRest.industry != null && urlRest.industry !== base.industry));
  const withDefaults = applyScopeDefaults(restored, freshScopeChange);
  // 2026-11-16 审视修复：URL 直链跨口径（?c=/ind= 目标口径 ≠ 持久化口径）此前
  // 只走 applyScopeDefaults，绕过 switchScope 的范围快照交换——持久化口径的手动
  // 时间范围/自动态原样串进新口径（buildBuckets 按桶 id 过滤，目标国被截成错误
  // 窗口甚至整页空图）。现按 swapRangeSnapshot 同语义补齐：显式带时间键 = URL
  // 为准；否则读目标口径快照、无快照回自动重算。
  // 2026-11-29 审计修复 P2-1：「显式带时间键」= 链接写了 adaptive（rs/re → 固定，
  // 老链接语义不变；ad=1 → 跟随）——跟随态链接不得被目标口径的手动范围快照改成固定。
  const crossScope = withDefaults.countryCode !== base.countryCode || withDefaults.industry !== base.industry;
  if (!crossScope) {
    if (
      withDefaults.granularity !== base.granularity &&
      url.filters.rangeStart === undefined &&
      url.filters.rangeEnd === undefined
    ) {
      const { start, end } = convertRangeBuckets(
        withDefaults.rangeStart,
        withDefaults.rangeEnd,
        base.granularity,
        withDefaults.granularity,
      );
      return { ...withDefaults, rangeStart: start, rangeEnd: end };
    }
    return withDefaults;
  }
  const explicitRange = url.filters.rangeStart !== undefined || url.filters.rangeEnd !== undefined;
  return swapRangeSnapshot(base, withDefaults, url.filters.adaptive !== undefined, url.filters.granularity !== undefined, explicitRange);
}

function loadInitialState(): FiltersState {
  const { state, hasPersisted } = loadBaseStateWithFlag();
  const restored = applyUrlOverrides(state, hasPersisted);
  // A partially broken saved filter can still carry a valid country. Do not
  // render the default country's controls over that country's verified prices.
  const market = import.meta.env.VITE_PAGES_RUNTIME === '1' && dataMeta().market;
  return market && market !== restored.countryCode
    ? applyScopeDefaults(openingDashboard(market), false)
    : restored;
}

interface FiltersCtx {
  state: FiltersState;
  actions: FiltersActions;
}

const Ctx = createContext<FiltersCtx>({
  state: defaultFilters,
  actions: { set: () => {}, reset: () => {}, setMains: () => {}, setCardCompares: () => {}, addCardCompares: () => {}, autoMatchCard: () => {}, autoMatchAll: () => {}, setViewMode: () => {}, setColumns: () => {}, setSelectionPlatform: () => {}, setGranularity: () => {}, },
});

const GRAN_RANK: Record<Granularity, number> = { week: 0, month: 1, quarter: 2 };

function bucketSpanOf(g: Granularity, rs: string, re: string): number {
  if (!rs || !re) return 0;
  const [dStart, dEnd] = dataBucketRange(g);
  const list = enumerateBuckets(g, dStart, dEnd);
  const sIdx = list.findIndex((b) => b.id === rs);
  const eIdx = list.findIndex((b) => b.id === re);
  return sIdx >= 0 && eIdx >= sIdx ? eIdx - sIdx + 1 : 0;
}

const DASHBOARD_FILTER_URL_KEYS = [
  'c',
  'i',
  'g',
  'cur',
  'main',
  'own',
  'gcfg',
  'pm',
  'plat',
  'shop',
  'seller',
  'ctype',
  'rs',
  're',
  'ad',
  'pt',
  'agg',
  'view',
  'lay',
  'dc',
  'hf',
  'hfw',
  'plm',
] as const;

function parsePositiveWeekWindow(raw: string | null): number | null {
  if (raw == null || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 52 ? n : null;
}

function restoreFiltersFromPopState(prev: FiltersState, q: URLSearchParams): FiltersState {
  const viewParam = q.get('view');
  const hfOn = q.get('hf') === '1';
  const rawHfw = q.get('hfw');
  const hfwResolved: number | null | undefined = !hfOn
    ? undefined
    : rawHfw === 'all'
      ? null
      : (parsePositiveWeekWindow(rawHfw) ?? 4);
  const nextCols: ColumnsView =
    viewParam === 'columns' && q.get('lay') === 'placement'
      ? {
          groupBy: 'brand',
          baselineKey: prev.columns.baselineKey,
          ...(prev.columns.baselineByGroup ? { baselineByGroup: prev.columns.baselineByGroup } : {}),
          layout: 'placement',
          ...(q.get('dc') === '1' ? { dualCurrency: true } : {}),
          ...(hfOn ? { historyFallback: true, historyFallbackWeeks: hfwResolved } : {}),
          ...(q.get('plm') === 'exact' ? { placementMode: 'exact' } : {}),
        }
      : {
          groupBy: 'brand',
          baselineKey: prev.columns.baselineKey,
          ...(prev.columns.baselineByGroup ? { baselineByGroup: prev.columns.baselineByGroup } : {}),
        };
  const baseForPop: FiltersState = {
    ...prev,
    pickerMode: q.get('pm') === 'free' ? 'free' : 'group',
    viewMode: viewParam === 'columns' ? 'columns' : 'compare',
    columns: nextCols,
    ...(!q.has('plat') && !q.has('shop') ? { platform: null, platformScopeNotice: null } : {}),
    ...(!q.has('pt') && q.has('g') ? { priceTypes: { discounted: false, rrp: false } } : {}),
  };
  const hasUrlMains = q.has('main') || q.has('own') || q.has('gcfg');
  return applyUrlOverrides(baseForPop, hasUrlMains);
}

export function FiltersProvider({ children }: { children: ReactNode }) {
  const { page } = usePage();
  const allowMerge = useAdminViews();
  const skipNextUrlSyncRef = useRef(false);
  const lastDashboardUrl = useRef('');
  const [state, setState] = useState<FiltersState>(() => {
    if (page === 'dashboard') {
      const cfUrl = readViewToggleFromUrl('cf');
      if (cfUrl !== null) writePageViewState('dashboard.carryGap', cfUrl);
      const tsUrl = readViewToggleFromUrl('ts');
      if (tsUrl !== null) writePageViewState('dashboard.synced', tsUrl);
      const ysUrl = readViewToggleFromUrl('ys');
      if (ysUrl !== null) writePageViewState('dashboard.yAlign', ysUrl);
    }
    return loadInitialState();
  });
  const [mergeViewUrl, setMergeViewUrl] = useState<boolean>(() => allowMerge && (readUrlMergeView() ?? getLiveMergeView()));
  useEffect(() => subscribeLiveMergeView(() => setMergeViewUrl(getLiveMergeView())), []);

  const manualSpanByGranRef = useRef<Partial<Record<Granularity, number>>>(
    !state.adaptive
      ? { [state.granularity]: bucketSpanOf(state.granularity, state.rangeStart, state.rangeEnd) }
      : {},
  );

  // 浏览器前进 / 后退（popstate）：回到看板历史记录时，先从当前地址栏还原筛选口径，禁止旧 state 反向覆写刚弹出的 URL
  useEffect(() => {
    const restore = (): void => {
      if (isDataToolOnly()) return;
      let q: URLSearchParams;
      try {
        q = new URLSearchParams(window.location.search);
      } catch {
        return;
      }
      if (q.get('p') === 'config') return;
      const hasDashFilterKey = DASHBOARD_FILTER_URL_KEYS.some((k) => q.has(k));
      const hasToggleKey = q.has('cf') || q.has('ts') || q.has('ys');
      if (!hasDashFilterKey && !hasToggleKey) return;

      skipNextUrlSyncRef.current = true;

      const cfUrl = readViewToggleFromUrl('cf');
      if (cfUrl !== null) writePageViewState('dashboard.carryGap', cfUrl);
      else if (hasDashFilterKey) writePageViewState('dashboard.carryGap', true);

      const tsUrl = readViewToggleFromUrl('ts');
      if (tsUrl !== null) writePageViewState('dashboard.synced', tsUrl);
      else if (hasDashFilterKey) writePageViewState('dashboard.synced', true);

      const ysUrl = readViewToggleFromUrl('ys');
      if (ysUrl !== null) writePageViewState('dashboard.yAlign', ysUrl);
      else if (hasDashFilterKey) writePageViewState('dashboard.yAlign', true);

      const mv = readUrlMergeView();
      const nextMerge = allowMerge && mv === true;
      // 正常看板保留品牌、摆位及其参数。历史合并链接按原产品组读取，只移除合并标记。
      if (!allowMerge && mv === true) writeUrlPatch({ view: null });
      setLiveMergeView(nextMerge);
      setMergeViewUrl(nextMerge);

      if (!hasDashFilterKey) {
        skipNextUrlSyncRef.current = false;
        return;
      }
      setState((prev) => {
        const next = restoreFiltersFromPopState(prev, q);
        manualSpanByGranRef.current = !next.adaptive
          ? { [next.granularity]: bucketSpanOf(next.granularity, next.rangeStart, next.rangeEnd) }
          : {};
        return JSON.stringify(next) === JSON.stringify(prev) ? prev : next;
      });
    };
    const onPopState = (): void => {
      const address = window.location.href;
      const cc = new URLSearchParams(window.location.search).get('c');
      const switching = withPagesMarket(cc || getCurrentCountry(), () => {
        restore();
        lastDashboardUrl.current = window.location.href;
      });
      if (switching) void switching.then((ok) => {
        if (!ok && window.location.href === address && lastDashboardUrl.current) {
          window.history.replaceState(window.history.state, '', lastDashboardUrl.current);
        }
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [allowMerge]);

  // 持久化：任意变更写 LPL3.filters（§15.4 默认态可按用户习惯留存）；载荷带默认视图版本号
  useEffect(() => {
    try {
      localStorage.setItem(LPL.filters, JSON.stringify({ ...state, v: DEFAULTS_V }));
    } catch {
      /* 存储不可用时仅内存生效 */
    }
  }, [state]);

  // 追补⑩（建议③）：筛选口径同步到 URL query（replaceState 不产生历史记录；
  // 仅在价格走势页同步看板 query，避免在数据管理页覆写 ?p=config&s=price&view=judge）
  useEffect(() => {
    if (page !== 'dashboard') return;
    if (skipNextUrlSyncRef.current) return;
    const mainKeys = state.mains.flatMap((m) =>
      m.main ? [`${m.main.modelId}__${m.main.romram.replace(/\s+/g, '')}`] : [],
    );
    // 平台/店铺单选写入：店铺级选择 = plat={平台}&shop={渠道id}（平台由渠道反查）；
    // 仅平台级（旧兼容）只写 plat=；未选 = 双 null 删键（连同旧链接残留的 shop=）。
    // 与 readUrlOverrides 的归一化读取对称（读侧同存时 shop= 优先，数据层不动）。
    // 2026-11-14（Eason「平台还是能选到店铺」）：稳定版店铺级恢复——
    // platformLevelForChannel 退役为透传，店铺级写 plat+shop 双键、seller 随行；
    // 平台级/自动口径仍只写 plat=（价格/量价两页同键，与读侧成对）
    const { plat, shop, seller, ctype } = platformUrlParamsOf(platformLevelForChannel(state.platform));
    // 第一百三十八轮：时间范围/价格显示/汇总口径入链（rs/re/pt/agg）——分享链接
    // 带全取数上下文。2026-11-13 时间筛选单值化：范围恒为「当前生效窗口」（默认
    // 近段或手动固定），恒写 rs/re（旧自适应态不写键的口径随自动时间退役）。
    // 2026-11-29 审计修复 P2-1：跟随态下 rs/re 照写（它是当前生效窗口，不等于
    // 「手动固定」），额外带 ad=1 作跟随标记——否则刷新时读侧见到 rs/re 就置
    // adaptive=false，「跟随」刷一次变「固定」。固定范围不带 ad（老链接语义不变）。
    const ptCode = state.priceTypes.discounted && state.priceTypes.rrp
      ? 'dr'
      : state.priceTypes.discounted
        ? 'd'
        : state.priceTypes.rrp
          ? 'r'
          : null;
    const gcfg = serializeGroupConfigParam(state.mains, state.countryCode, state.pickerMode ?? 'group');
    writeUrlPatch({
      c: state.countryCode,
      i: state.industry,
      g: state.granularity,
      cur: state.currency,
      main: mainKeys.join(',') || null,
      gcfg,
      pm: state.pickerMode === 'free' ? 'free' : null,
      plat,
      shop,
      seller,
      ctype,
      rs: state.rangeStart || null,
      re: state.rangeEnd || null,
      ad: state.adaptive ? '1' : null,
      pt: ptCode,
      agg: state.agg,
      // 2026-11-27 二轮「视图：对标 / 分列」：视图与分列依据入链——view 缺省不写
      //（= 对标），by 缺省不写（= 品牌），合并视图写 view=merged，链接完整保真
      view: state.viewMode === 'columns' ? 'columns' : allowMerge && mergeViewUrl ? 'merged' : null,
      merge: null,
      by: null, // 分列依据键已退役（只剩品牌）：恒清旧地址栏里的 by=series / tier
      tm: null, // 已退役的时间轨模式旧键
      own: null, // 已退役的主分析旧键（已由 main 接管）
      m: null,
      t: null,
      // 2026-12-01 摆位图：分列且选「摆位」才写 lay=placement（缺省 = 趋势，不写键）
      lay: state.viewMode === 'columns' && state.columns.layout === 'placement' ? 'placement' : null,
      // 2026-12-10 摆位图双币模式：分列摆位且开启双币才写 dc=1
      dc: state.viewMode === 'columns' && state.columns.layout === 'placement' && state.columns.dualCurrency ? '1' : null,
      // 2026-12-12 摆位图补全历史价：分列摆位且开启补全历史价才写 hf=1（默认关闭，不写键）；默认 4 周写 hfw=4，显式选「全部」写 hfw=all
      hf: state.viewMode === 'columns' && state.columns.layout === 'placement' && state.columns.historyFallback ? '1' : null,
      hfw:
        state.viewMode === 'columns'
        && state.columns.layout === 'placement'
        && state.columns.historyFallback
          ? state.columns.historyFallbackWeeks === null
            ? 'all'
            : String(
                typeof state.columns.historyFallbackWeeks === 'number'
                && state.columns.historyFallbackWeeks >= 1
                  ? state.columns.historyFallbackWeeks
                  : 4,
              )
          : null,
      // 2026-12-12 摆位图精确位置（A4-2）：分列摆位且选精确位置才写 plm=exact（默认列表排布不写键）
      plm: state.viewMode === 'columns' && state.columns.layout === 'placement' && state.columns.placementMode === 'exact' ? 'exact' : null,
      // 非默认看板视图开关（默认 true 一律不写键，保持干净 URL）
      cf: readPageViewState<boolean>('dashboard.carryGap', () => readViewToggleFromUrl('cf') ?? true) ? null : '0',
      ts: readPageViewState<boolean>('dashboard.synced', () => readViewToggleFromUrl('ts') ?? true) ? null : '0',
      ys: readPageViewState<boolean>('dashboard.yAlign', () => readViewToggleFromUrl('ys') ?? true) ? null : '0',
    });
  }, [
    page,
    state.countryCode,
    state.industry,
    state.granularity,
    state.currency,
    state.mains,
    state.pickerMode,
    state.platform,
    state.adaptive,
    state.rangeStart,
    state.rangeEnd,
    state.priceTypes,
    state.agg,
    state.viewMode,
    state.columns,
    allowMerge,
    mergeViewUrl,
  ]);

  // 订阅看板视图开关（缺周沿用 / 时间同步 / Y 轴同步）：仅在非默认（false）时写 cf=0 / ts=0 / ys=0
  useEffect(() => {
    if (page !== 'dashboard') return;
    const syncViewToggles = () => {
      if (typeof window === 'undefined') return;
      if (skipNextUrlSyncRef.current) return;
      if (new URLSearchParams(window.location.search).get('p') === 'config') return;
      const carryGap = readPageViewState<boolean>('dashboard.carryGap', () => readViewToggleFromUrl('cf') ?? true);
      const synced = readPageViewState<boolean>('dashboard.synced', () => readViewToggleFromUrl('ts') ?? true);
      const yAlign = readPageViewState<boolean>('dashboard.yAlign', () => readViewToggleFromUrl('ys') ?? true);
      writeUrlPatch({
        cf: carryGap ? null : '0',
        ts: synced ? null : '0',
        ys: yAlign ? null : '0',
      });
    };
    const unsubCarry = subscribePageViewState('dashboard.carryGap', syncViewToggles);
    const unsubSynced = subscribePageViewState('dashboard.synced', syncViewToggles);
    const unsubYAlign = subscribePageViewState('dashboard.yAlign', syncViewToggles);
    return () => {
      unsubCarry();
      unsubSynced();
      unsubYAlign();
    };
  }, [page]);

  useEffect(() => {
    skipNextUrlSyncRef.current = false;
    if (page === 'dashboard') lastDashboardUrl.current = window.location.href;
  });

  // §13：对标配置保存（CONFIG_CHANGED_EVENT；2026-12-01 起浏览器里不再有人工对标层，入口 = 数据管理台
  // 「竞品对标」保存后重取数据包）。
  // 开启「自动匹配竞品」的组随新矩阵重算（开关的「开」= 矩阵驱动）；其余组不动，
  // 经「自动匹配竞品 / 全部自动匹配」按需取回。同时重建 state 让图表侧重读配置，
  // 并失效产品树现价索引（取价口径变化后行尾现价须重建，与图上折线同步）。
  useEffect(() => {
    const handler = () => {
      invalidateLatestPriceCache();
      if (installingMarket()) return;
      // 换包后与启动 / 切口径走同一套合法化（2026-12-04 审计 E-26）：此前只重算自动匹配的对比区，
      // 被删掉的型号仍留在卡里（图上那条线静默消失）、平台口径不按新渠道表归一、失效的基准不收口。
      // force=false：用户显式选的主品尽量保留，只有型号在新包里缺席才回落默认卡。
      setState((s) => applyScopeDefaults(s, false));
    };
    window.addEventListener(CONFIG_CHANGED_EVENT, handler);
    return () => window.removeEventListener(CONFIG_CHANGED_EVENT, handler);
  }, []);

  // actions 只依赖 setState（函数式更新），全量稳定，避免图表侧监听 actions 变化
  const actions = useMemo<FiltersActions>(
    () => ({
      /** 通用补丁（平台/币种/时间范围/价格类型/agg 等直接字段）；
       *  国家/产业变化 = 口径切换：同步数据层缺省国家，平台归一化到目标国可
       *  落地范围（R5-M1 共享规则），主分析按矩阵重算。
       *  patch 显式带 mains 时按 switchScope 的 R5 通道保留（新口径有效即不重算默认）。
       *  R4-m1：显式与否判定为 `"mains" in patch && patch.mains !== undefined`——
       *  `{ mains: undefined }` 不算显式，也不能把 undefined 展布进状态（后续
       *  .length/.map 会崩）；显式 `[]` 是合法显式口径（清空态，switchScope 里
       *  不查快照、不回填默认，不当「未传」处理）。
       *  R4-S3/S4（同步稳定线 5f5898d）：任何键存在但值为 undefined 都不得覆盖
       *  既有状态（spread 会把 undefined 写进去破坏 platform/granularity 等
       *  字段），先剥离 undefined 值；非数组的 mains 坏值整体忽略。同口径显式
       *  mains 也必须规范到当前口径（同scope非法 ID 12+512 → 16+512），显式
       *  空数组 = 清空态原样落地。 */
      set: (patch) =>
        withPagesMarket(patch.countryCode, () => setState((s) => {
          // R4-S4：补丁里键存在但值为 undefined 不得覆盖既有状态（spread 会把
          // undefined 写进去把 s.mains 变成 undefined），先剥离 undefined 值
          const clean = { ...patch };
          for (const key of Object.keys(clean) as Array<keyof FiltersState>) {
            if (clean[key] === undefined) delete clean[key];
          }
          // 非 mains 数组的坏值整体忽略（防御 Agent/undo 之外的 JS 调用方）
          if (clean.mains !== undefined && !Array.isArray(clean.mains)) delete clean.mains;
          // 2026-11-29 审计修复 P2-4：补丁显式带 mains = 明确写了选品（含显式空数组 =
          // 用户清空，同口径与跨国两条清空路径都经此），不是数据缺席造成的清空。
          // 整态快照（undo）自带 mainsEmptiedByData 时以补丁为准。
          if (clean.mains !== undefined && clean.mainsEmptiedByData === undefined) clean.mainsEmptiedByData = false;
          let next: FiltersState = { ...s, ...clean };
          // 2026-11-27 二轮：「补丁带 mains 回落产品对标」规则随品牌全景退场——
          // 视图共享同一草稿（mains），写选择不再隐含换视图；视图由用户/补丁显式切换
          // R7-M1（第七轮评审 Major）：稳定版带 platform 键的补丁在 setter 处
          // 立即走共享「国家合法 + 能力」归一——总览级联「全部店铺·最低价」提交
          // {shopIds:[RU:ozon:3P]} 即刻落为平台级 {platforms:[OZON]}（展开说明
          // 同步可见），不再等 Agent 打开才收敛。带 platform 键 = 一次明确的新
          // 输入：说明以本次归一结果为准，仅整态快照（undo/redo）随带的
          // platformScopeNotice 在口径吻合时优先沿用；
          // 不带 platform 键（切币种/粒度/时间等）不动平台与既有说明。跨口径
          // 补丁按目标国归一后交 switchScope/applyScopeDefaults（幂等，同政策）。
          // R8-M1（第八轮评审 Medium）：Agent 结果卡 open/apply 补丁同样带
          // platform 键（归一后的规范平台级、无说明键）——幂等归一无新说明时
          // R7 会把「仍能描述当前口径」的既有说明清掉，同口径交接后页内条幅/
          // 新查询/刷新全丢披露。缺说明键 = 继承落地前 state 上口径吻合的说明
          //（换国/换平台的旧说明经集合校验自然不成立）；补丁显式
          // platformScopeNotice:null = deliberate 清除，不继承。
          if (clean.platform !== undefined) {
            const scope = normalizePlatformScope(next.countryCode, next.platform);
            const incomingNotice = isPlatformScopeNotice(clean.platformScopeNotice)
              ? clean.platformScopeNotice
              : undefined;
            const inheritedNotice = clean.platformScopeNotice === null
              ? null
              : (isPlatformScopeNotice(s.platformScopeNotice) ? s.platformScopeNotice : null);
            next = {
              ...next,
              platform: scope.platform,
              platformScopeNotice: resolveScopeNotice(next.countryCode, scope, incomingNotice, inheritedNotice),
            };
          }
          const scopeChanged =
            (clean.countryCode != null && clean.countryCode !== s.countryCode) ||
            (clean.industry != null && clean.industry !== s.industry);
          const explicitMains = clean.mains !== undefined && Array.isArray(clean.mains);
          if (!scopeChanged) {
            if (
              next.granularity !== s.granularity &&
              clean.rangeStart === undefined &&
              clean.rangeEnd === undefined
            ) {
              let { start, end } = convertRangeBuckets(
                next.rangeStart,
                next.rangeEnd,
                s.granularity,
                next.granularity,
              );
              if (!next.adaptive && GRAN_RANK[s.granularity] > GRAN_RANK[next.granularity]) {
                const [dStart, dEnd] = dataBucketRange(next.granularity);
                const fineBuckets = enumerateBuckets(next.granularity, dStart, dEnd);
                const sIdx = fineBuckets.findIndex((b) => b.id === start);
                const eIdx = fineBuckets.findIndex((b) => b.id === end);
                const maxAllowedLen = Math.max(
                  defaultTailBuckets(next.granularity),
                  manualSpanByGranRef.current[next.granularity] ?? 0,
                );
                if (sIdx >= 0 && eIdx >= sIdx && eIdx - sIdx + 1 > maxAllowedLen) {
                  start = fineBuckets[Math.max(0, eIdx - maxAllowedLen + 1)].id;
                }
              }
              next = { ...next, rangeStart: start, rangeEnd: end };
            }
            if (next.adaptive) {
              manualSpanByGranRef.current = {};
            } else if (clean.adaptive === false || clean.rangeStart !== undefined || clean.rangeEnd !== undefined) {
              if (clean.adaptive === false && clean.rangeStart === undefined && clean.rangeEnd !== undefined) {
                // 粗粒度下 TimeBox 单点选锚时清空更细粒度的旧加宽记忆，防止切回周粒度暴涨至整季/整月跨度
                for (const fg of (['week', 'month'] as const)) {
                  if (GRAN_RANK[fg] < GRAN_RANK[next.granularity]) delete manualSpanByGranRef.current[fg];
                }
              }
              manualSpanByGranRef.current[next.granularity] = bucketSpanOf(next.granularity, next.rangeStart, next.rangeEnd);
            }
            if (!explicitMains) {
              if (clean.platform !== undefined && next.mains.length > 0) {
                const remappedMains = remapMainsColorSkusForPlatform(
                  next.mains,
                  next.countryCode,
                  next.industry,
                  next.platform,
                );
                if (remappedMains !== next.mains) {
                  next = { ...next, mains: remappedMains };
                }
              }
              return next;
            }
            // R4-S4：同口径显式 mains 规范到当前口径——逐 SKU 过滤 / 同型号首个
            // 合法配置映射 / selKey 去重 / 对比区排重主品；显式空 = 清空态原样落地；
            // 型号在当前国全缺席 → 默认安全回落（与跨国显式缺型号一致）
            if (next.mains.length === 0) {
              writeMasterMains(s.industry, [], true);
              return sanitizeBaseline(next);
            }
            const normalized = remapMainsForScope(next.mains, s.countryCode, s.industry, allCountryPlatformsOf(s.countryCode));
            if (normalized) {
              const applied = applyScopeDefaults({ ...next, mains: normalized }, false);
              writeMasterMains(applied.industry, applied.mains, false);
              return applied;
            }
            return applyScopeDefaults(next, true);
          }
          // 显式时间键（adaptive/rangeStart/rangeEnd 任一出现在补丁）= Agent 跳转 /
          // 链接 / 用户手选在改时间——目标口径的时间以此为准，不做快照回填/回自动
          const explicitTime = clean.adaptive !== undefined || clean.rangeStart !== undefined || clean.rangeEnd !== undefined;
          const explicitRange = clean.rangeStart !== undefined || clean.rangeEnd !== undefined;
          const explicitGranularity = clean.granularity !== undefined;
          const explicitPlatform = clean.platform !== undefined;
          const switched = switchScope(s, next, explicitMains, explicitTime, explicitGranularity, explicitRange, explicitPlatform);
          manualSpanByGranRef.current = !switched.adaptive
            ? { [switched.granularity]: bucketSpanOf(switched.granularity, switched.rangeStart, switched.rangeEnd) }
            : {};
          return switched;
        })),

      /** 回到默认视图（含数据默认主分析卡 + 其配置对比区）。直接从默认态重建，
       *  不读持久化——持久化里存的是「此刻的状态」，回头读等于没重置 */
      reset: () =>
        withPagesMarket(defaultFilters.countryCode, () => setState(() => {
          manualSpanByGranRef.current = {};
          clearMasterMains();
          return applyScopeDefaults(openingDashboard(defaultFilters.countryCode), false);
        })),

      /** 主分析卡结构变化（增删卡/换主品/换序）：照原样写入。
       *  2026-11-29 审计修复 P2-4：setMains([]) 是用户显式清空——标记 mainsEmptiedByData=false
       *  （非空选品同样不可能是数据缺席的空态），刷新后不回填默认卡 */
      setMains: (list) =>
        setState((s) => {
          writeMasterMains(s.industry, list, list.length === 0);
          return sanitizeBaseline({ ...s, mains: list, mainsEmptiedByData: false });
        }),

      /** 手动改某卡对比区（增删 / 调色 / 换条目 / 换序）。2026-11-27 起不再关闭
       *  「自动匹配竞品」：与矩阵产出按新旧键集对账（withCompares）——新增项登记为
       *  手动补充、移除的矩阵项记入 excluded、保留项来源不变。 */
      setCardCompares: (cardId, compares) =>
        setState((s) => {
          const mains = s.mains.map((c) => (c.id === cardId ? withCompares(c, compares) : c));
          writeMasterMains(s.industry, mains, mains.length === 0);
          return sanitizeBaseline({ ...s, mains });
        }),

      /** 加入对比（用户补充：手动 / 同档推荐）：与矩阵产出并存为并集、去重、不改开关 */
      addCardCompares: (cardId, sels, source) =>
        setState((s) => {
          const mains = s.mains.map((c) => (c.id === cardId ? withComparesAdded(c, sels, source) : c));
          writeMasterMains(s.industry, mains, mains.length === 0);
          return sanitizeBaseline({ ...s, mains });
        }),

      /** 切换视图（对标 / 分列）：只换怎么摆，选择草稿（mains）不动 */
      setViewMode: (mode) =>
        setState((s) => (s.viewMode === mode ? s : { ...s, viewMode: mode })),

      /** 分列视图设置（展示形态 / 临时基准，部分补丁）。显式写
       *  baselineKey 时同样收口——基准须指向在册选择，否则不落 */
      setColumns: (patch) =>
        setState((s) => {
          const next = { ...s, columns: { ...s.columns, ...patch } };
          return patch.baselineKey !== undefined ? sanitizeBaseline(next) : next;
        }),

      /** 单卡「自动匹配竞品」开关：开 = 按矩阵重算并保持驱动；关 = 保留转手动 */
      autoMatchCard: (cardId) =>
        setState((s) => {
          const mains = s.mains.map((c) => (c.id === cardId ? toggleCardAuto(c) : c));
          writeMasterMains(s.industry, mains, mains.length === 0);
          return sanitizeBaseline({ ...s, mains });
        }),

      /** 全局「全部自动匹配」开关：全部华为主品卡都在开 → 全部关；否则全部开 */
      autoMatchAll: () =>
        setState((s) => {
          const mains = toggleAllAuto(s.mains);
          writeMasterMains(s.industry, mains, mains.length === 0);
          return sanitizeBaseline({ ...s, mains });
        }),

      /** 单个产品的取价口径（第一百六十轮）：selKey 命中的主品/对比条目全部改写
       *  （同组多处出现保持一致）；platform = null 恢复自动（日常价最低渠道） */
      setSelectionPlatform: (selKeyStr, platform) =>
        setState((s) => {
          const mains = s.mains.map((c) => ({
            ...c,
            main: c.main && selKey(c.main) === selKeyStr ? { ...c.main, platform } : c.main,
            compares: c.compares.map((sel) => (selKey(sel) === selKeyStr ? { ...sel, platform } : sel)),
          }));
          writeMasterMains(s.industry, mains, mains.length === 0);
          return { ...s, mains };
        }),

      /**
       * §5.4/§5.6 切换粒度：保持可见时间跨度只换桶。
       * dimTime 就绪 = 精确映射；空数据降级为不换算（timeUtils.convertRangeBuckets）。
       */
      setGranularity: (g) =>
        setState((s) => {
          if (s.granularity === g) return s;
          let { start, end } = convertRangeBuckets(s.rangeStart, s.rangeEnd, s.granularity, g);
          if (!s.adaptive && GRAN_RANK[s.granularity] > GRAN_RANK[g]) {
            const [dStart, dEnd] = dataBucketRange(g);
            const fineBuckets = enumerateBuckets(g, dStart, dEnd);
            const sIdx = fineBuckets.findIndex((b) => b.id === start);
            const eIdx = fineBuckets.findIndex((b) => b.id === end);
            const maxAllowedLen = Math.max(
              defaultTailBuckets(g),
              manualSpanByGranRef.current[g] ?? 0,
            );
            if (sIdx >= 0 && eIdx >= sIdx && eIdx - sIdx + 1 > maxAllowedLen) {
              start = fineBuckets[Math.max(0, eIdx - maxAllowedLen + 1)].id;
            }
          }
          return { ...s, granularity: g, rangeStart: start, rangeEnd: end };
        }),

      /**
       * 自动匹配的开关已下沉到每张卡（MainProduct.auto，第一百二十八轮）：
       * autoMatchCard / autoMatchAll 切换，setCardCompares 手动编辑即退出。
       */

    }),
    [],
  );

  const value = useMemo<FiltersCtx>(() => ({ state, actions }), [state, actions]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useFilters() {
  return useContext(Ctx);
}
