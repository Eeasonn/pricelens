import { buildSeries, lowestPriceColorSku, platformPriceSpread } from '../dataModel/aggregate';
import { normalizePlatformScope, platformScopeProvenanceNote } from '../dataModel/platformScope';
import { dimChannel, dimProduct, dimRegion, dimTime } from '../data';
import { INDUSTRY_LABELS } from '../dataModel/scope';
import { platformLevelForChannel } from '../state/urlSync';
import { buildCards, tidyMains, flatSelections, remapSelectionForCountry, selKey, withAutoOn } from '../state/mainSelection';
import type { FiltersState, MainProduct, ProductSelection } from '../state/filtersTypes';
import type { SeriesQuery } from '../dataModel/types';
import type { AgentActionTarget, AgentAlertRecord, AgentContextSnapshot, AgentIntent, AgentResponse, AgentResultCard, AgentStep, FilterPatch, FilterResultCard, ForecastContextInput, AgentSuggestion } from './contracts';
import { contextFingerprint } from './contracts';
import { BASELINE_DRAFT, type ForecastDataset, type ScenarioDraft } from './forecast/forecastModel';
import type { ForecastDraftInput } from './contracts';
import { simpleDemoDataset as forecastFixture } from './forecast/forecastDatasetRegistry';
import { createForecastSnapshot, type ForecastSnapshot } from './forecast/forecastSnapshot';
import { provenanceSummary } from '../dataModel/provenance';
import { buildPriceAdvantageResult } from './priceAdvantage';
import { priceDataVersionOf } from '../dataModel/priceProvenance';

const id = (prefix: string): string => `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
const norm = (s: string): string => s.replace(/\s+/g, '').toLowerCase();
const compact = (s: string): string => s.toLocaleLowerCase().replace(/[\s_\-]+/g, '').replace(/[’']/g, '');
const suggestion = (label: string, prompt: string, intent: AgentIntent, target?: AgentSuggestion['target']): AgentSuggestion => ({ label, prompt, intent, target });
const CORE_SUGGESTIONS: AgentSuggestion[] = [
  suggestion('价格优势', '比较我司与核心竞品的价格优势', 'query', 'comparison'),
  suggestion('价格预警', '查看价格预警', 'alert', 'evidence'),
  suggestion('基础我司快搜', '查看当前我司产品价格概览', 'query', 'query'),
];

function scopeLabelOf(state: FiltersState): string {
  const country = dimRegion.find((item) => item.country_code === state.countryCode)?.country_name ?? state.countryCode;
  const products = state.mains.flatMap((card) => [card.main, ...card.compares].filter(Boolean).map((selection) => {
    const row = dimProduct.find((item) => item.model_id === selection!.modelId && norm(item.romram) === norm(selection!.romram));
    return `${row?.model_name ?? selection!.modelId} ${selection!.romram}`;
  }));
  const lineScopes = state.mains.flatMap((card) => [card.main, ...card.compares].filter((selection): selection is ProductSelection => Boolean(selection?.platform))).length;
  // 店铺键反查显示名（2026-11-16 审视修复）：渠道 id（RU:ozon:3P 机器形态）此前
  // 直接拼进口径标签，与演进栈的 display_name 口径不一致
  const shopDisplay = (id: string): string => dimChannel.find((channel) => channel.channel_id === id)?.display_name ?? id;
  const globalPlatform = state.platform ? [...state.platform.platforms, ...state.platform.shopIds.map(shopDisplay)].join('、') : '全部平台（自动）';
  const platform = lineScopes ? `每线店铺优先 · 全局 ${globalPlatform}` : globalPlatform;
  const range = `${state.rangeStart}–${state.rangeEnd}`;
  return `${country} · ${INDUSTRY_LABELS[state.industry] ?? state.industry} · ${products.length ? products.join('、') : '未选产品'} · ${platform} · ${range} · ${state.currency === 'usd' ? 'USD' : '本币'}`;
}

const COUNTRY_ALIASES: Record<string, string> = {
  巴西: 'BR', 中国: 'CN', 俄罗斯: 'RU', 俄国: 'RU', 美国: 'US', 英国: 'GB',
  'R国': 'RU', 'R 国': 'RU',
  法国: 'FR', 德国: 'DE', 西班牙: 'ES', 意大利: 'IT', 土耳其: 'TR', 墨西哥: 'MX',
  沙特: 'SA', 沙特阿拉伯: 'SA', 阿联酋: 'AE', 阿拉伯联合酋长国: 'AE',
  印度尼西亚: 'ID', 印尼: 'ID', 马来西亚: 'MY', 新加坡: 'SG', 泰国: 'TH',
  越南: 'VN', 南非: 'ZA', 菲律宾: 'PH', 波兰: 'PL', 罗马尼亚: 'RO',
};

interface ProductEntity {
  modelId: string;
  modelName: string;
  brand: string;
  industry: string;
  rows: typeof dimProduct;
  score: number;
  exact: boolean;
}

export interface AgentEntityResolution {
  countryCode: string;
  countryName: string;
  explicitCountry: boolean;
  explicitProduct: boolean;
  productLabels: string[];
  selections: ProductSelection[];
  unavailableProducts: string[];
}

function modelPrefixes(modelName: string): string[] {
  const words = modelName.split(/\s+/).filter(Boolean);
  const out = new Set<string>([compact(modelName)]);
  // 允许用户说“Pura 90s”来指代“Pura 90s Pro/Pro Max”，但保留完整型号优先级。
  for (let i = words.length - 1; i >= 2; i -= 1) out.add(compact(words.slice(0, i).join(' ')));
  return [...out].filter((value) => value.length >= 4).sort((a, b) => b.length - a.length);
}

/**
 * 文本里的显式国家码（2026-11-29 审计修复 P2-19）：只在全大写且两侧非字母时才算。
 * 此前不分大小写，英文句子里的普通词被当成国家——`show it in USD` → IT、
 * `give us the trend` → US、`my price trend` → MY、`price id 12` → ID，页头 AI
 * 搜索直接切国家。小写 / 大小写混合的码不算显式（如实回落当前国家，不猜）。
 * 独立评审 m12（2026-11-30）：两侧改成「非字母数字」——`12GB` / `256GB` / `MX5` 里的
 * GB / MX 前面是数字，左界只排除字母时照样命中，页头搜「红米 K80 12GB 价格」会切到英国。
 */
const COUNTRY_CODE_RE = /(?:^|[^A-Za-z0-9])(BR|CN|RU|US|GB|FR|DE|ES|IT|TR|MX|SA|AE|ID|MY|SG|TH|VN|ZA|PH|PL|RO)(?:$|[^A-Za-z0-9])/;

function knownEntityInText(text: string): boolean {
  const haystack = compact(text);
  if (Object.keys(COUNTRY_ALIASES).some((alias) => text.includes(alias))) return true;
  if (COUNTRY_CODE_RE.test(text)) return true;
  const byModel = new Map<string, string>();
  for (const row of dimProduct) byModel.set(row.model_id, row.model_name);
  return [...byModel.values()].some((name) => modelPrefixes(name).some((prefix) => haystack.includes(prefix)));
}

// ---- 「最近 N 周 / 月 / 季」（2026-11-29 审计修复 P2-18） ----
// 此前只认阿拉伯数字 + 周 / 星期 / 月，且月这一支也返回周桶、不写粒度：
// 「最近3月」@周 = 3 周（202646..202648）；@月 = 周 id 进月状态，预览显示
// 「时间起点 202605 → 202646」。而「最近三个月 / 最近3个月 / 最近半年」解析不出，
// 走澄清并引导用户改写成会出错的写法。现在：数量认阿拉伯数字 / 中文数字（两、十二），
// 「个」可有可无，「半年」= 6 个月；单位决定桶与粒度（周 → week、月 → month、季 → quarter）。
const RECENT_RANGE_SOURCE = String.raw`最近\s*(?:(\d+|[一二两三四五六七八九十]+)\s*个?\s*(周|星期|月|季|季度)|(半)\s*年)`;
const RECENT_RANGE_RE = new RegExp(RECENT_RANGE_SOURCE);
const CN_DIGITS: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 数量词 → 数字（阿拉伯数字或中文数字，支持到「九十九」）；解析不出 → null */
function recentCountOf(raw: string): number | null {
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw === '十') return 10;
  const parts = raw.split('十');
  if (parts.length > 2) return null;
  const tens = parts[0] === '' ? 1 : CN_DIGITS[parts[0]];
  const ones = parts.length === 1 || parts[1] === '' ? 0 : CN_DIGITS[parts[1]];
  if (tens == null || ones == null) return null;
  return parts.length === 1 ? tens : tens * 10 + ones;
}

type RecentUnit = 'week' | 'month' | 'quarter';

/** 解析「最近 N 周 / 月 / 季」；解析不出 → null（调用方如实澄清时间范围） */
export function parseRecentRange(text: string): { count: number; unit: RecentUnit } | null {
  const match = text.match(RECENT_RANGE_RE);
  if (!match) return null;
  if (match[3]) return { count: 6, unit: 'month' };
  const count = recentCountOf(match[1]);
  if (count == null) return null;
  const unit: RecentUnit = match[2] === '周' || match[2] === '星期' ? 'week' : match[2] === '月' ? 'month' : 'quarter';
  return { count, unit };
}

/** 显式时间范围：「最近 N 周 / 月 / 季」（见 parseRecentRange）或年月 / 季度字面量 */
const EXPLICIT_LITERAL_RANGE_RE = /\d{4}\s*(年|年初|年末)?\s*(?:第?\d+\s*(周|月)|Q[1-4])|\d{4}(?:\d{2}|Q[1-4])/;
const FILTER_INTENT_RE = new RegExp(`只看|切换|显示|带上|去掉|(?:${RECENT_RANGE_SOURCE})|usd|美元|本币|rrp|划线价`, 'i');

function countryOfText(text: string, fallback: string): { code: string; explicit: boolean } {
  for (const [alias, code] of Object.entries(COUNTRY_ALIASES)) if (text.includes(alias)) return { code, explicit: true };
  const byName = dimRegion.find((region) => text.includes(region.country_name));
  if (byName) return { code: byName.country_code, explicit: true };
  const code = text.match(COUNTRY_CODE_RE)?.[1];
  return code ? { code, explicit: true } : { code: fallback, explicit: false };
}

function productEntitiesOfText(text: string, industry: FiltersState['industry']): ProductEntity[] {
  const haystack = compact(text);
  const groups = new Map<string, ProductEntity>();
  for (const row of dimProduct) {
    const existing = groups.get(row.model_id);
    if (existing) {
      existing.rows.push(row);
      continue;
    }
    const prefixes = modelPrefixes(row.model_name);
    const exact = prefixes.some((prefix) => prefix === compact(row.model_name) && haystack.includes(prefix));
    const score = Math.max(...prefixes.filter((prefix) => haystack.includes(prefix)).map((prefix) => prefix.length), 0);
    groups.set(row.model_id, { modelId: row.model_id, modelName: row.model_name, brand: row.brand, industry: row.industry, rows: [row], score, exact });
  }
  const matched = [...groups.values()]
    .filter((entity) => entity.industry === industry && entity.score > 0)
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || a.modelName.localeCompare(b.modelName));
  // 2026-11-10 ZA 新册全量换后目录存在同名双条目（za-booklet-huawei-matex6『Mate X6』
  // 与主目录 own-huawei-mate-x6）：实体扫描按名称折叠为一则——小册子条目的行并入
  // 主目录实体（modelId 取非 booklet 侧），否则「分别/和列表」的数量判定会数重。
  // 仅 booklet 独有的名字（Y74s 等）保留，南非文本查询不受影响。
  const nameKey = (entity: { brand: string; modelName: string }): string => `${entity.brand}|${entity.modelName.toUpperCase()}`;
  const bookletRowsByName = new Map<string, typeof dimProduct>();
  const folded: Array<{ modelId: string; modelName: string; brand: string; industry: string; rows: typeof dimProduct; score: number; exact: boolean }> = [];
  for (const entity of matched) {
    if (entity.modelId.startsWith('za-booklet-')) {
      const rows = bookletRowsByName.get(nameKey(entity)) ?? [];
      rows.push(...entity.rows);
      bookletRowsByName.set(nameKey(entity), rows);
      continue;
    }
    folded.push(entity);
  }
  for (const entity of folded) {
    const extra = bookletRowsByName.get(nameKey(entity));
    if (extra?.length) entity.rows.push(...extra);
  }
  const exact = folded.filter((entity) => entity.exact);
  return exact.length ? exact : folded;
}

function selectionsForEntity(entity: ProductEntity, countryCode: string): { selections: ProductSelection[]; available: boolean } {
  const countryRows = entity.rows.filter((row) => row.countries.includes(countryCode));
  const rows = countryRows.length ? countryRows : entity.rows;
  const romrams = [...new Set(countryRows.map((row) => row.romram))];
  if (!countryRows.length) return { selections: [], available: false };
  return {
    selections: romrams.map((romram) => {
      const configRows = rows.filter((row) => norm(row.romram) === norm(romram));
      const skuId = lowestPriceColorSku(entity.modelId, romram, countryCode) ?? configRows[0]?.sku_id;
      return { modelId: entity.modelId, romram, skuIds: skuId ? [skuId] : [] };
    }).filter((selection) => selection.skuIds.length > 0),
    available: true,
  };
}

/** 从自然语言中解析国家和产品实体，供查询与筛选共用。 */
export function resolveAgentEntities(text: string, state: FiltersState): AgentEntityResolution {
  const country = countryOfText(text, state.countryCode);
  const entities = productEntitiesOfText(text, state.industry);
  const exact = entities.filter((entity) => entity.exact);
  const candidates = exact.length
    ? exact.filter((entity) => !exact.some((other) => other.modelId !== entity.modelId && compact(other.modelName).includes(compact(entity.modelName))))
    : entities;
  const topScore = candidates[0]?.score ?? 0;
  const selectedEntities = exact.length ? candidates : candidates.filter((entity) => entity.score === topScore);
  const selections: ProductSelection[] = [];
  const unavailableProducts: string[] = [];
  for (const entity of selectedEntities) {
    const resolved = selectionsForEntity(entity, country.code);
    if (!resolved.available) unavailableProducts.push(`${entity.brand} ${entity.modelName}`);
    selections.push(...resolved.selections);
  }
  return {
    countryCode: country.code,
    countryName: dimRegion.find((region) => region.country_code === country.code)?.country_name ?? country.code,
    explicitCountry: country.explicit,
    explicitProduct: selectedEntities.length > 0,
    productLabels: selectedEntities.map((entity) => `${entity.brand} ${entity.modelName}`),
    selections,
    unavailableProducts,
  };
}

function step(tool: AgentStep['tool'], label: string, detail: string, status: AgentStep['status'] = 'success'): AgentStep {
  return { id: id('step'), tool, label, detail, status, durationMs: 18 };
}

export function classifyIntent(text: string): AgentIntent {
  if (/预警|异常|阈值|触发原因|为什么.*变/.test(text)) return 'alert';
  if (/(?:量价预测|简单版预测|预测)/.test(text) && /解释|假设|证据|风险|不确定|为什么/.test(text)) return 'forecast_explain';
  // 价格优势类指令即使带范围/币种词（如「用最近 12 周重新计算价格优势」）也必须
  // 重算优势，不能先落进筛选分支只改筛选不重跑（R4）。
  if (/价格优势/.test(text)) return 'query';
  if (FILTER_INTENT_RE.test(text)) return 'filter';
  if (/价格优势|优势|领先|落后|最低|最便宜|价差|趋势|价格|平台|多少|均值|变化|情报|预测|销量|需求|供给|库存|汇率|大盘/.test(text)) return 'query';
  if (knownEntityInText(text) && /看|查|查询|了解|情况|表现|分析|走势/.test(text)) return 'query';
  return 'clarify';
}

/**
 * 查询命中关键词并不代表口径已经明确。没有产品上下文时，
 * “最便宜/最低/平台/趋势”等问题不能猜测当前产品；模糊时间也应先让用户确认。
 * 这个检查只作用于查询意图，不改变筛选预览、预警解释和演示预测的确定性流程。
 */
export function clarificationReasonForQuery(text: string, state: FiltersState, entities = resolveAgentEntities(text, state)): string | null {
  const hasSelectedProduct = state.mains.some((card) => Boolean(card.main));
  const targeted = /价格优势|优势|领先|落后|比较|对比|打开依据|依据|解释当前|主竞品|最新预警|市场情报|事件|汇率|量价|销量|预测|不确定性|价格下调|价格上调|趋势/.test(text);
  const isForecast = /量价预测|价格下调|价格上调|调整\s*\d+(?:\.\d+)?\s*%|预测情景/.test(text);
  if (isForecast) return null;
  if (!entities.explicitProduct && !hasSelectedProduct && !targeted) return '产品';

  const hasExplicitRange = RECENT_RANGE_RE.test(text) || EXPLICIT_LITERAL_RANGE_RE.test(text);
  const usesBusinessLatestBucket = /(?:最近|最新)有价周/.test(text);
  if (/最近|近期|近段时间|这段时间/.test(text) && !hasExplicitRange && !usesBusinessLatestBucket) return '时间范围';
  if (targeted) return null;

  return null;
}

function recentRange(state: FiltersState, count: number, unit: RecentUnit = 'week'): Pick<FilterPatch, 'adaptive' | 'rangeStart' | 'rangeEnd'> {
  // 月 / 季桶 = 数据（dimTime）里出现过的月 / 季升序去重；范围取数据末尾 N 个桶
  const buckets = unit === 'week'
    ? dimTime.map((t) => t.week_id)
    : [...new Set(dimTime.map((t) => (unit === 'month' ? t.month_id : t.quarter_id)))].sort();
  const end = buckets[buckets.length - 1] ?? state.rangeEnd;
  const start = buckets[Math.max(0, buckets.length - count)] ?? state.rangeStart;
  return { adaptive: false, rangeStart: start, rangeEnd: end };
}

export function buildFilterPatch(text: string, state: FiltersState): FilterPatch {
  const patch: FilterPatch = {};
  if (/\b(usd|美元)\b/i.test(text)) patch.currency = 'usd';
  if (/本币|当地币|local/i.test(text)) patch.currency = 'local';
  if (/带上\s*(rrp|划线价)|显示\s*(rrp|划线价)/i.test(text)) patch.priceTypes = { ...state.priceTypes, rrp: true };
  if (/去掉\s*(rrp|划线价)|只看折后/i.test(text)) patch.priceTypes = { discounted: true, rrp: false };
  const recent = parseRecentRange(text);
  if (recent) {
    const { unit } = recent;
    // 数量下限沿用既有口径（周至少 2 桶）；非法 / 0 回落默认（周 8 / 月 3 / 季 1）
    const clamp = unit === 'week' ? [2, 52, 8] : unit === 'month' ? [1, 36, 3] : [1, 12, 1];
    const count = Math.max(clamp[0], Math.min(clamp[1], recent.count || clamp[2]));
    Object.assign(patch, recentRange(state, count, recent.unit));
    // R6（二轮返修）：范围桶必须与粒度同形——单位直接决定粒度。否则周桶 id 会塞进
    // 月 / 季查询（真实机型最新价 / 环比全为空），月桶 id 也会塞进周状态。
    patch.granularity = recent.unit;
  }
  const entities = resolveAgentEntities(text, state);
  if (entities.explicitCountry) patch.countryCode = entities.countryCode;
  if (entities.explicitProduct && entities.selections.length) {
    // Keep natural-language filtering on the same card builder as header
    // search. This preserves the default own-product competitor matrix and
    // enforces the shared 8-card / 3-compare caps.
    patch.mains = tidyMains(buildCards(entities.selections, { auto: true, countryCode: entities.countryCode }));
  }
  return patch;
}

function formatPatchValue(value: unknown, key?: keyof FilterPatch): string {
  if (value === undefined || value === null) return key === 'platform' ? '自动取价' : '—';
  if (key === 'currency') return value === 'usd' ? 'USD' : '本币';
  if (key === 'countryCode') {
    const country = dimRegion.find((item) => item.country_code === value)?.country_name;
    return country ? `${country}（${String(value)}）` : String(value);
  }
  if (key === 'industry') return INDUSTRY_LABELS[value as FiltersState['industry']] ?? String(value);
  if (key === 'agg') return value === 'avg' ? '平均价' : String(value);
  if (key === 'viewMode') return ({ compare: '对标', columns: '分列', lineage: '代际' } as Record<string, string>)[String(value)] ?? String(value);
  if (key === 'columns' && typeof value === 'object') {
    const groupBy = (value as { groupBy?: string }).groupBy ?? '';
    return ({ brand: '品牌', series: '系列', tier: '档位' } as Record<string, string>)[groupBy] ?? groupBy;
  }
  if (key === 'platform' && typeof value === 'object') {
    const selection = value as NonNullable<FiltersState['platform']>;
    const shopLabel = (shopId: string): string => dimChannel.find((channel) => channel.channel_id === shopId)?.display_name ?? shopId;
    const labels = [...selection.platforms, ...selection.shopIds.map(shopLabel)];
    if (selection.seller) labels.push(`卖家 ${selection.seller}`);
    if (selection.types?.length) labels.push(`类型 ${selection.types.join('/')}`);
    return labels.length ? labels.join('、') : '自动取价';
  }
  if (typeof value === 'boolean') return value ? '开' : '关';
  if (typeof value === 'object' && 'rrp' in value) return (value as { rrp: boolean }).rrp ? '折后价 + RRP' : '仅折后价';
  if (value === 'week' || value === 'month' || value === 'quarter') return ({ week: '周', month: '月', quarter: '季' })[value];
  if (Array.isArray(value) && value.every((item) => typeof item === 'object' && item !== null && 'main' in item)) {
    const selectionLabel = (selection: ProductSelection): string => {
      const name = dimProduct.find((row) => row.model_id === selection.modelId)?.model_name ?? selection.modelId;
      const skus = selection.skuIds.length ? ` · ${selection.skuIds.join('/')}` : '';
      const platform = selection.platform ? ` · 取价 ${formatPatchValue(selection.platform, 'platform')}` : '';
      return `${name} · ${selection.romram}${skus}${platform}`;
    };
    const labels = (value as MainProduct[]).map((item) => {
      const parts = [item.main ? `主品 ${selectionLabel(item.main)}` : '未选主品'];
      if (item.compares.length) parts.push(`对比 ${item.compares.map(selectionLabel).join('、')}`);
      parts.push(`自动匹配 ${item.auto ? '开' : '关'}`);
      return parts.join('；');
    });
    return labels.length ? labels.join(' | ') : '未选择';
  }
  return String(value);
}

function filterLabelOf(key: keyof FilterPatch): string {
  return key === 'priceTypes' ? '价格类型'
    : key === 'rangeStart' ? '时间起点'
      : key === 'rangeEnd' ? '时间终点'
        : key === 'adaptive' ? '自动时间范围'
          : key === 'currency' ? '币种'
            : key === 'countryCode' ? '国家'
              : key === 'mains' ? '产品'
                : key === 'granularity' ? '时间粒度'
                  : key === 'platform' ? '平台 / 店铺'
                    : key === 'industry' ? '产业'
                      : key === 'agg' ? '汇总方式'
                        : key === 'viewMode' ? '视图'
                          : key === 'columns' ? '分列依据' : key;
}

function canonicalPlatform(value: ProductSelection['platform']): unknown {
  if (value === undefined || value === null) return null;
  return {
    platforms: [...value.platforms].sort(),
    shopIds: [...value.shopIds].sort(),
    seller: value.seller ?? null,
    types: value.types ? [...value.types].sort() : [],
  };
}

function canonicalSelection(value: ProductSelection | null): unknown {
  if (!value) return null;
  return {
    modelId: value.modelId,
    romram: value.romram,
    skuIds: [...value.skuIds].sort(),
    platform: canonicalPlatform(value.platform),
  };
}

function filterValueSignature(key: keyof FilterPatch, value: unknown): string {
  if (key === 'mains') return JSON.stringify((value as MainProduct[]).map((card) => ({
    main: canonicalSelection(card.main),
    compares: card.compares.map(canonicalSelection),
    auto: Boolean(card.auto),
  })));
  if (key === 'platform') return JSON.stringify(canonicalPlatform(value as ProductSelection['platform']));
  if (key === 'priceTypes') {
    const priceTypes = value as FiltersState['priceTypes'];
    return JSON.stringify({ discounted: priceTypes.discounted, rrp: priceTypes.rrp });
  }
  return JSON.stringify(value);
}

export function buildFilterChanges(state: FiltersState, patch: FilterPatch): FilterResultCard['changes'] {
  const changes: FilterResultCard['changes'] = [];
  for (const key of Object.keys(patch) as Array<keyof FilterPatch>) {
    if (filterValueSignature(key, state[key]) === filterValueSignature(key, patch[key])) continue;
    changes.push({ label: filterLabelOf(key), before: formatPatchValue(state[key], key), after: formatPatchValue(patch[key], key) });
  }
  return changes;
}

export function buildFilterCard(text: string, state: FiltersState): FilterResultCard | null {
  const patch = buildFilterPatch(text, state);
  if (!Object.keys(patch).length) return null;
  const changes = buildFilterChanges(state, patch);
  return {
    kind: 'filter',
    id: id('filter'),
    title: '筛选预览（尚未应用）',
    prompt: text,
    patch,
    changes,
    warning: changes.length ? undefined : '当前筛选已经是目标状态，无需应用。',
  };
}

function selections(state: FiltersState): ProductSelection[] {
  const { mainSels, compareSels } = flatSelections(state.mains);
  return [...mainSels, ...compareSels];
}

function seriesQueryOf(state: FiltersState): SeriesQuery | null {
  // R5-M1：看板取数每组 platform = 全局平台/店铺（PriceTrend 第196轮整改3
  // 口径；2026-11-14 店铺级恢复，platformLevelForChannel = 透传）；Agent 趋势/平台
  // 查询必须同口径，否则卡上数值与回看落地后的看板渠道集不同（如全局选 OZON 时
  // 卡按全渠道自动算、落地却是 OZON）。2026-11-27 演进版退场：原迭代通道的
  // 「每线覆写 platform」分支随之删除，只保留全局平台口径。
  const platform = platformLevelForChannel(state.platform);
  const groups = selections(state).map((selection) => ({
    modelId: selection.modelId,
    romram: selection.romram,
    skuIds: selection.skuIds,
    isOwn: selection.skuIds.some((sku) => dimProduct.find((p) => p.sku_id === sku)?.is_own),
    platform,
  }));
  if (!groups.length) return null;
  return { scope: { countryCode: state.countryCode, industry: state.industry }, groups, granularity: state.granularity, startBucket: state.rangeStart, endBucket: state.rangeEnd, currency: state.currency, agg: state.agg, financingType: state.financingType, financingTerms: state.financingTerms };
}

/** Resolve the last fact week inside the active bucket range for platform cards. */
function latestWeekForRange(state: FiltersState): string {
  const bucketOf = (time: (typeof dimTime)[number]): string => {
    if (state.granularity === 'month') return time.month_id;
    if (state.granularity === 'quarter') return time.quarter_id;
    return time.week_id;
  };
  const inRange = dimTime.filter((time) => {
    const bucket = bucketOf(time);
    return bucket >= state.rangeStart && bucket <= state.rangeEnd;
  }).sort((a, b) => a.week_id.localeCompare(b.week_id));
  return inRange[inRange.length - 1]?.week_id ?? state.rangeEnd;
}

function modelLabelOf(modelId: string): string {
  return dimProduct.find((row) => row.model_id === modelId)?.model_name ?? modelId;
}

/** 实体查询的目标口径 + 口径映射说明（R4-M2）。
 *  跨国不带产品名时不再用「romram 精确存在」硬过滤（那会把 RU Mate X6 12+512
 *  在 ID 整条丢掉、错误回落 Mate 80 Pro），改用与看板共用的 mainSelection
 *  同型号合法映射：精确合法配置保留 → 同型号该国首个合法配置 → 型号缺席剔除；
 *  映射/剔除/回落都产生 note，供结果卡边界说明。 */
interface EntityQueryPlan {
  state: FiltersState;
  notes: string[];
}

function stateForEntityQuery(state: FiltersState, entities: AgentEntityResolution): EntityQueryPlan {
  const notes: string[] = [];
  // R5-M1：平台/店铺口径在进入任何实际取数前先归一到目标国合法范围（唯一
  // 共享政策 lawfulPlatformScope，与 FiltersContext 落地校验同源）。跨国查询
  // 沿用的旧国平台（AE 的 NOON 进 RU）剔除合法子集保留、全部非法回落未选
  // 平台口径，并产出透明说明；同国合法选择幂等无说明。
  const withLawfulPlatform = (queryState: FiltersState): FiltersState => {
    // 归一在进入任何实际取数前完成——计算口径、结果卡 filterPatch 与落地 state 同源。
    // normalizePlatformScope 自 2026-11-14 起是 lawfulPlatformScope 的透传（合法的
    // 店铺级选择原样保留）；2026-11-27 演进版退场后只剩一条路径，不再按通道分流。
    const scope = normalizePlatformScope(queryState.countryCode, queryState.platform);
    if (scope.note) notes.push(scope.note);
    return scope.platform === queryState.platform ? queryState : { ...queryState, platform: scope.platform };
  };
  // R7-M1：Provider 落地归一留下的 provenance 说明（稳定版 load/setter 已把
  // 店铺级原始输入归一为平台级，原始输入只在 platformScopeNotice 里保留）在
  // 「查询最终口径 = 说明描述的口径」时进入卡边界——图卡图注、最新价格摘要、
  // 最新有价周平台比较与优势卡的判断边界据此展示展开/剔除事实。换国/换口径后
  // helper 内判定失效返回 null，不携带旧口径噪音；与现场归一说明互斥（已归一
  // 输入幂等无 note），includes 去重为双保险。
  const seedProvenance = (finalState: FiltersState): FiltersState => {
    const provenance = platformScopeProvenanceNote(state.platformScopeNotice, finalState.countryCode, finalState.platform);
    if (provenance && !notes.includes(provenance)) notes.push(provenance);
    return finalState;
  };
  if (!entities.explicitCountry && !entities.explicitProduct) {
    return { state: seedProvenance(withLawfulPlatform(state)), notes };
  }
  let targetSelections = entities.selections;
  if (!entities.explicitProduct && entities.explicitCountry) {
    const remapped: ProductSelection[] = [];
    const seen = new Set<string>();
    for (const selection of selections(state)) {
      // 合法化按勾选组自身的产业维表校验（看板可跨产业保留旧卡，如穿戴卡留在
      // 手机产业页）；型号维表不存在时才回落看板产业
      const industryOfSel = dimProduct.find((row) => row.model_id === selection.modelId)?.industry ?? state.industry;
      const legal = remapSelectionForCountry(selection, entities.countryCode, industryOfSel);
      if (!legal) {
        notes.push(`${modelLabelOf(selection.modelId)} 在${entities.countryName}没有在售型号，未沿用原选择。`);
        continue;
      }
      if (norm(legal.romram) !== norm(selection.romram)) {
        notes.push(`${modelLabelOf(selection.modelId)} ${selection.romram} 在${entities.countryName}不在售，已映射同型号 ${legal.romram}。`);
      }
      const key = selKey(legal);
      if (seen.has(key)) continue;
      seen.add(key);
      remapped.push(legal);
    }
    targetSelections = remapped;
  }
  const mains: MainProduct[] = targetSelections.map((selection, index) => ({ id: `agent-query-${index}`, main: selection, compares: [] }));
  return { state: seedProvenance(withLawfulPlatform({ ...state, countryCode: entities.countryCode, mains })), notes };
}

function stateForPriceAdvantage(state: FiltersState, entities: AgentEntityResolution): EntityQueryPlan {
  const plan = stateForEntityQuery(state, entities);
  const next = plan.state;
  const notes = [...plan.notes];
  // A competitor-only page selection must not make the core price-advantage
  // entry point silently compare Apple/Samsung against each other. Materialize
  // an own product when the current scope has no Huawei main card. R4-M2：
  // 只有同型号映射后确实没有我司主卡时才回落该国首个我司产品，且必须把
  // 回落原因写进卡边界（Mate X6 缺席 DE → nova 14 Pro），不能静默替换。
  const requestedCompares = entities.explicitProduct
    ? next.mains.flatMap((card) => card.main && !ownSelectionForAgent(card.main) ? [card.main] : [])
    : [];
  const withRequestedCompares = (cards: MainProduct[]): MainProduct[] => {
    if (!requestedCompares.length) return tidyMains(cards);
    const ownerId = cards.find((card) => card.main && ownSelectionForAgent(card.main))?.id;
    if (!ownerId) return tidyMains(cards);
    return tidyMains(cards.map((card) => card.id === ownerId ? { ...card, compares: requestedCompares, auto: false } : card));
  };
  const ownCard = next.mains.find((card) => card.main && ownSelectionForAgent(card.main));
  if (ownCard) {
    const cards = next.mains.map((card) => card.id === ownCard.id ? withAutoOn(card, next.countryCode) : card);
    return { state: { ...next, mains: withRequestedCompares(cards) }, notes };
  }
  const countryCode = entities.countryCode || state.countryCode;
  const own = dimProduct.find((row) => row.is_own && row.industry === state.industry && row.countries.includes(countryCode));
  if (!own) return { state: next, notes };
  const skuId = lowestPriceColorSku(own.model_id, own.romram, countryCode) ?? own.sku_id;
  notes.push(`当前口径没有可沿用的我司主品，已回落${entities.countryName}有数据的我司产品 ${own.model_name}（${own.romram}）计算价格优势。`);
  return { state: { ...next, countryCode, mains: withRequestedCompares(buildCards([{ modelId: own.model_id, romram: own.romram, skuIds: [skuId] }], { auto: true, countryCode })) }, notes };
}

function ownSelectionForAgent(selection: ProductSelection): boolean {
  return selection.skuIds.some((skuId) => dimProduct.find((row) => row.sku_id === skuId)?.is_own === true);
}

function noDataResult(entities: AgentEntityResolution, state: FiltersState): { cards: AgentResultCard[]; citations: AgentResponse['citations']; steps: AgentStep[]; summary: string } {
  const labels = entities.unavailableProducts.length ? entities.unavailableProducts : entities.productLabels;
  const productText = labels.length ? labels.join('、') : '当前页面选择的产品';
  const rows = labels.length ? labels.map((label) => [label, entities.countryName, '无可用价格数据']) : [[productText, entities.countryName, '无可用价格数据']];
  const table: AgentResultCard = {
    kind: 'table', id: id('table'), title: '目标查询结果', columns: ['产品', '国家', '结果'], rows,
    note: '已按请求的国家和产品查询；当前数据集没有可用的价格事实，因此没有沿用原看板产品代替。',
    actions: [
      // 空结果也给真实可执行动作：回到当前页面所选产品重新查（只读）。
      { id: id('action'), label: '调整范围 · 当前页面产品', kind: 'followup', prompt: '查看当前页面所选产品的价格趋势' },
    ],
  };
  return {
    cards: [table],
    citations: [{ id: id('citation'), kind: 'fact', label: '产品与国家维表', detail: `${productText} · ${entities.countryName}` }],
    steps: [step('catalog.resolve', '解析产品与国家', `${productText} · ${entities.countryName}`, 'success'), step('series.query', '查询价格序列', '没有可用价格事实', 'warning')],
    summary: `${productText}在${entities.countryName}没有可用的价格数据；我没有用当前页面的其他产品冒充结果。`,
  };
}

/** R4-M1：结果卡 open 动作必须携带「实际计算口径」的完整 filterPatch——
 *  国家、产品卡、平台、粒度、范围、币种等一并带上，点击后精确落回计算该卡
 *  的看板口径（AE 页问 RU 趋势 → 回看切 RU + 实际产品/范围），而不是停在
 *  当前页口径。与 priceAdvantage 的 scopePatch 同一条口径快照规则。 */
function scopePatchOf(state: FiltersState): FilterPatch {
  return {
    countryCode: state.countryCode,
    industry: state.industry,
    mains: tidyMains(state.mains.map((card) => ({
      ...card,
      main: card.main ? { ...card.main } : null,
      compares: card.compares.map((compare) => ({ ...compare })),
    }))),
    platform: state.platform,
    granularity: state.granularity,
    adaptive: false,
    rangeStart: state.rangeStart,
    rangeEnd: state.rangeEnd,
    currency: state.currency,
    priceTypes: state.priceTypes,
    agg: state.agg,
  };
}

function queryCards(
  state: FiltersState,
  text: string,
  entities: AgentEntityResolution = resolveAgentEntities(text, state),
  contextFingerprint = '',
): { cards: AgentResultCard[]; citations: AgentResponse['citations']; steps: AgentStep[]; summary: string } {
  const plan = stateForEntityQuery(state, entities);
  let queryState = plan.state;
  const notes = [...plan.notes];
  // Preset comparison/evidence chips are actionable even when the shell has
  // not materialized a product selection yet: use the first country-valid
  // own product as a deterministic target instead of falling into clarify.
  // R4-M2：这是真正的型号缺席回落——必须把回落原因写进卡边界。
  if (!queryState.mains.some((card) => card.main) && /比较|对比|依据|解释当前|主竞品|最新预警|市场情报|事件|汇率|量价|销量|预测|不确定性|价格下调|价格上调|趋势/.test(text)) {
    const own = dimProduct.find((row) => row.is_own && row.industry === state.industry && row.countries.includes(state.countryCode));
    if (own) {
      const reason = notes.length
        ? '当前页面产品在目标国家没有在售型号'
        : '当前页面还没有选中的产品';
      notes.push(`${reason}，已回落${entities.countryName}有数据的我司产品 ${own.model_name} 计算本结果。`);
      queryState = { ...queryState, mains: buildCards([{ modelId: own.model_id, romram: own.romram, skuIds: [own.sku_id] }], { auto: true, countryCode: queryState.countryCode }) };
    }
  }
  const query = seriesQueryOf(queryState);
  if (!query) {
    if (entities.explicitCountry || entities.explicitProduct) return noDataResult(entities, queryState);
    return { cards: [], citations: [], steps: [step('catalog.resolve', '解析当前产品', '当前页面还没有可查询的产品', 'warning')], summary: '当前看板还没有选中的产品，请先选择一个主品或竞品。' };
  }
  try {
    const series = buildSeries(query);
    const hasValue = series.some((item) => item.points.some((point) => point.price != null));
    if (!hasValue && (entities.explicitCountry || entities.explicitProduct)) return noDataResult(entities, queryState);
    const scopeLabel = entities.explicitCountry || entities.explicitProduct
      ? `${entities.countryName}${entities.productLabels.length ? ` · ${entities.productLabels.join('、')}` : ''}`
      : '当前页面';
    // R4-M1：open 动作带完整计算口径（卡上每个 open 都共享这份 filterPatch）
    const openTarget: AgentActionTarget = { page: 'dashboard', contextFingerprint, filterPatch: scopePatchOf(queryState) };
    const scopeNote = notes.length ? `${notes.join(' ')}` : undefined;
    const chart = {
      kind: 'chart' as const,
      id: id('chart'),
      title: /最低|最便宜|平台/.test(text) ? `${scopeLabel}价格走势` : `${scopeLabel}价格走势摘要`,
      series: series.slice(0, 6).map((s) => ({ label: s.label, color: s.color, values: s.points.slice(-8).map((p) => ({ bucket: p.xLabel, value: p.price })) })),
      note: `${queryState.currency === 'usd' ? 'USD' : '本币'} · ${queryState.granularity} · ${queryState.rangeStart}–${queryState.rangeEnd}；数值来自统一价格聚合引擎。${scopeNote ? `判断边界：${scopeNote}` : ''}`,
      actions: [{ id: id('action'), label: '解释趋势变化', kind: 'followup' as const, prompt: '解释这组价格趋势的关键变化和需要核查的异常点', target: openTarget }, { id: id('action'), label: '回看板定位', kind: 'open' as const, prompt: '把这组价格趋势定位回当前看板', target: openTarget }],
      evidence: [{ id: id('evidence'), label: '价格序列', detail: `${series.length} 条系列 · ${queryState.rangeStart}–${queryState.rangeEnd}`, source: '统一价格聚合引擎' }],
    };
    const rows = series.slice(0, 8).map((s) => {
      const valued = s.points.filter((p) => p.price != null);
      const latest = valued[valued.length - 1]?.price ?? null;
      const previous = valued[valued.length - 2]?.price ?? null;
      const change = latest != null && previous != null && previous !== 0 ? `${(((latest - previous) / previous) * 100).toFixed(1)}%` : '—';
      return [s.label, latest == null ? '—' : latest.toLocaleString(), change, s.channelBadge?.label ?? '自动'];
    });
    const platformQuestion = /最低|最便宜|平台/.test(text);
    let table: AgentResultCard;
    if (platformQuestion) {
      const first = selections(queryState)[0];
      const latestWeek = latestWeekForRange(queryState);
      const spread = first ? platformPriceSpread(first.skuIds[0], latestWeek, queryState.countryCode, queryState.currency) : [];
      const lowest = spread[0]?.price ?? null;
      table = { kind: 'table', id: id('table'), title: '最新有价周平台比较', columns: ['平台', '最低价', '相对最低价'], rows: spread.slice(0, 8).map((item) => [item.platform, item.price.toLocaleString(), lowest == null || lowest === 0 ? '—' : item.price === lowest ? '最低' : `+${(((item.price - lowest) / lowest) * 100).toFixed(1)}%`]), note: spread.length ? `按 ${latestWeek} 的平台最低在架价排序；当前最便宜平台为 ${spread[0].platform}。` : '当前产品在最新有价周没有可比较的平台数据。', ...(notes.length ? { boundaries: notes } : {}), actions: [{ id: id('action'), label: '查看价差解释', kind: 'followup', prompt: '解释最新有价周的平台价差及可能的核查方向', target: openTarget }, { id: id('action'), label: '定位到看板', kind: 'open', prompt: `把 ${latestWeek} 的平台比较定位回看板`, target: openTarget }], evidence: [{ id: id('evidence'), label: '平台比较', detail: `${latestWeek} · ${spread.length} 个平台`, source: '统一价格聚合引擎' }] };
    } else {
      table = { kind: 'table', id: id('table'), title: '最新价格摘要', columns: ['产品', '最新价', '环比', '取价口径'], rows, note: '少于两个有效点时不计算环比；结果可回到看板继续下钻。', ...(notes.length ? { boundaries: notes } : {}), actions: [{ id: id('action'), label: '比较主竞品', kind: 'followup', prompt: '把当前产品和主竞品放在同一张价格表里比较', target: openTarget }, { id: id('action'), label: '回看板下钻', kind: 'open', prompt: '把这张价格摘要定位回当前看板继续下钻', target: openTarget }], evidence: [{ id: id('evidence'), label: '价格摘要', detail: `${rows.length} 个产品 · ${queryState.rangeStart}–${queryState.rangeEnd}`, source: '统一价格聚合引擎' }] };
    }
    return { cards: [chart, table], citations: [{ id: id('citation'), kind: 'calculation', label: '统一价格聚合引擎', detail: `${series.length} 条系列 · ${queryState.countryCode} · ${queryState.rangeStart}–${queryState.rangeEnd}` }], steps: [step('catalog.resolve', '解析产品与口径', `${query.groups.length} 个产品组`), step('series.query', '查询价格序列', `${series.length} 条系列`), step('series.compare', '计算变化', '已完成确定性计算')], summary: rows.length ? `已按${scopeLabel}整理 ${rows.length} 个产品的价格结果。` : '当前范围没有足够的价格数据。' };
  } catch {
    return { cards: [], citations: [], steps: [step('series.query', '查询价格序列', '价格引擎返回异常', 'failed')], summary: '价格数据暂时无法读取，请刷新后重试。' };
  }
}

function forecastCards(
  text: string,
  target: { page: string; contextFingerprint: string },
  forecastDraft: ForecastDraftInput = BASELINE_DRAFT,
  forecastDataset: ForecastDataset = forecastFixture,
  forecastSnapshot?: ForecastSnapshot,
): { cards: AgentResultCard[]; citations: AgentResponse['citations']; steps: AgentStep[]; summary: string } {
  const baselineSnapshot = forecastSnapshot ?? createForecastSnapshot(forecastDataset, forecastDraft, target.contextFingerprint);
  const currentIndex = forecastDataset.params.currentWeekIndex;
  const firstForecastWeek = baselineSnapshot.forecastWeeks[0] ?? baselineSnapshot.current;
  const basePrice = firstForecastWeek?.price ?? forecastDataset.params.referencePrice;
  const elasticity = forecastSnapshot?.fit.application?.priceElasticity ?? forecastDataset.params.priceElasticity;
  const requested = text.match(/(?:下调|上调|调整)\s*(\d+(?:\.\d+)?)\s*%/);
  const offsets = requested ? [-(Number(requested[1]) || 5), 0, Number(requested[1]) || 5] : [-10, -5, 0, 5, 10];
  const rows = offsets.map((offset) => {
    const netOffset = forecastDraft.priceDeltaPct + offset;
    const scenarioSnapshot = createForecastSnapshot(forecastDataset, { ...forecastDraft, priceDeltaPct: netOffset }, target.contextFingerprint);
    const future = scenarioSnapshot.forecastWeeks;
    const demand = future.reduce((sum, week) => sum + week.unconstrainedDemand, 0);
    const supply = future.reduce((sum, week) => sum + week.so, 0);
    const price = Math.round(basePrice * (1 + netOffset / 100));
    return [`${netOffset > 0 ? '+' : ''}${netOffset}%`, price.toLocaleString(), demand.toLocaleString(), supply.toLocaleString()];
  });
  const actionTarget = { page: target.page, contextFingerprint: target.contextFingerprint, forecastDraft, forecastSnapshot: baselineSnapshot, forecastDataset };
  const table: AgentResultCard = { kind: 'table', id: id('forecast'), title: '量价预测情景', columns: ['价格变化', '预测价格', '预测窗口理论需求', '预测窗口 SO'], rows, note: `模型 ${forecastDataset.meta.modelVersion}：参考价 ${forecastDataset.params.referencePrice}，价格弹性 ${elasticity.toFixed(2)}；结果来自 ${forecastDataset.context.weekRange} 的确定性计算，供方向性判断。`, actions: [{ id: id('action'), label: '查看预测假设', kind: 'followup', prompt: '解释量价预测的关键假设、不确定性和需要补充的数据', target: actionTarget }], evidence: [{ id: id('evidence'), label: '预测模型', detail: `${forecastDataset.context.product} · ${forecastDataset.context.country} · ${forecastDataset.meta.modelVersion}`, source: forecastDataset.meta.source }] };
  return { cards: [table], citations: [{ id: id('citation'), kind: 'calculation', label: '量价预测确定性模型', detail: `${forecastDataset.meta.modelVersion} · 参考价 ${forecastDataset.params.referencePrice} · 弹性 ${elasticity.toFixed(2)}` }], steps: [step('catalog.resolve', '读取预测口径', `${forecastDataset.context.product} · ${forecastDataset.context.country}`), step('series.query', '计算价格情景', `${rows.length} 个情景`), step('series.compare', '约束可售销量', '已应用每周可供量上限')], summary: requested ? `已基于${forecastDataset.meta.modelVersion}计算价格${requested[1]}%变动下的预测窗口需求与 SO；结果受每周可供量约束。` : `已基于${forecastDataset.meta.modelVersion}整理价格、理论需求和 SO 的预测窗口情景；结果用于方向性判断。` };
}

function signedUnits(value: number): string {
  return `${value > 0 ? '+' : ''}${value.toLocaleString()} 台`;
}

function forecastExplanationCards(
  target: { page: string; contextFingerprint: string },
  forecastDraft: ForecastDraftInput = BASELINE_DRAFT,
  forecastDataset: ForecastDataset = forecastFixture,
  forecastSnapshot?: ForecastSnapshot,
): { cards: AgentResultCard[]; citations: AgentResponse['citations']; steps: AgentStep[]; summary: string } {
  const snapshot = forecastSnapshot ?? createForecastSnapshot(forecastDataset, forecastDraft, target.contextFingerprint);
  const computation = snapshot.computation;
  const current = snapshot.current;
  const effectiveElasticity = snapshot.fit.application?.priceElasticity ?? forecastDataset.params.priceElasticity;
  const driverByKey = new Map(computation.drivers.map((driver) => [driver.key, driver]));
  const factors = snapshot.factors.map((profile) => {
    const driver = driverByKey.get(profile.key);
    return {
      key: profile.key,
      label: profile.label,
      role: profile.scope,
      window: profile.window,
      shape: profile.shape,
      status: profile.status,
      confidence: profile.confidence,
      evidence: profile.evidence,
      effect: driver ? signedUnits(driver.value) : '—',
    };
  });
  const actionTarget = { page: target.page, contextFingerprint: target.contextFingerprint, weekId: current.week, forecastDraft, forecastSnapshot: snapshot, forecastDataset };
  const card: AgentResultCard = {
    kind: 'forecast_explanation',
    id: id('forecast-explain'),
    title: '简单版预测：假设、证据与风险',
    contextFingerprint: target.contextFingerprint,
    fitWindow: `${snapshot.fit.fitWindow.start}–${snapshot.fit.fitWindow.end}（模拟历史段）`,
    sampleCount: snapshot.fit.sampleCount,
    scope: {
      country: forecastDataset.context.country,
      channel: forecastDataset.context.channel,
      product: forecastDataset.context.product,
      currency: forecastDataset.meta.currency,
      modelVersion: forecastDataset.meta.modelVersion,
    },
    dataStatus: snapshot.dataStatus,
    provenanceSummary: provenanceSummary(snapshot.provenance),
    fitStatus: snapshot.fit.status,
    fitAppliedToForecast: snapshot.fitAppliedToForecast,
    intervalCalibrated: Boolean(snapshot.computation.modelEvidence?.intervalCalibrated),
    current: {
      week: current.week,
      price: current.price,
      baseDemand: current.baseDemand,
      unconstrainedDemand: current.unconstrainedDemand,
      available: current.available,
      so: current.so,
      inventory: current.inventory,
      risk: computation.kpi.risk.label,
    },
    scenario: snapshot.scenario,
    factors,
    assumptions: [
      '无约束需求 = 基线 × 感知价格 × 促销 × 竞品压力；供给只作为 SO 上限。',
      `价格因子使用参考价 ${forecastDataset.params.referencePrice} 与当前弹性 ${effectiveElasticity.toFixed(2)}；fit 是否注入预测由快照安全门决定。`,
      `当前 fit 状态为${snapshot.fit.status === 'completed' ? '已完成' : '证据不足，回退先验'}；总体有效样本 ${snapshot.fit.sampleCount} 周，排除删失 ${snapshot.fit.excluded.censored}、混杂 ${snapshot.fit.excluded.confounded}、缺失 ${snapshot.fit.excluded.missing}。`,
      snapshot.competitorEvents.some((event) => event.marketEffect === 'unknown') ? '竞品上市的市场扩盘 / 分流状态仍待验证，当前只作为份额压力情景。' : '竞品事件已带有显式市场效应状态，仍需结合证据核对。',
      // 2026-11-27 演进版退场：原 A4 同步的四条里，参照品联动 / 大盘月粒度 / 复制关键假设
      // 是已下线的推演工作台界面能力（共用模型里没有对应实现），随工作台一并移除；
      // 只保留模型本身仍成立的供给上限口径，不再描述任何页面上的操作。
      '库存上限修正：SO = min(基线 SO, 可售)，供给截断的事实独立保留。',
    ],
    boundaries: [
      `${forecastDataset.meta.status === 'simulated' ? '当前数据为模拟演示，不能当作真实销量、库存或利润事实。' : '当前数据状态已标记。'}`,
      `历史段为${forecastDataset.meta.status === 'simulated' ? '模拟输入' : '观测输入'}（${forecastDataset.weeks.filter((week) => week.status === 'actual').length} 周），不构成因果证明；${snapshot.computation.modelEvidence?.intervalCalibrated ? '预测区间已用留出残差校准，并受可供量上限截断。' : '结果为模型点估计，暂未校准预测区间。'}`,
      current.stockout ? `${current.week} 可供量低于无约束需求，SO 被供给截断；需核对真实配额与缺货状态。` : '当前周未出现供给截断，但仍需核对实际 SO 与可供量。',
    ],
    actions: [
      { id: id('action'), label: '查看计算路径', kind: 'open', prompt: '展开这次预测的计算路径', target: actionTarget },
      { id: id('action'), label: '继续做价格情景', kind: 'followup', prompt: '如果价格下调 5% 会怎样？', target: actionTarget },
    ],
    evidence: [
      { id: id('evidence'), label: '预测输入', detail: `${forecastDataset.context.country} · ${forecastDataset.context.channel} · ${forecastDataset.context.product} · ${forecastDataset.context.weekRange}`, source: forecastDataset.meta.source },
      { id: id('evidence'), label: '当前周计算', detail: `${current.week} · 基线 ${current.baseDemand.toLocaleString()} · 无约束需求 ${current.unconstrainedDemand.toLocaleString()} · SO ${current.so.toLocaleString()}`, source: forecastDataset.meta.modelVersion },
    ],
  };
  return {
    cards: [card],
    citations: [{ id: id('citation'), kind: 'calculation', label: '量价预测确定性模型', detail: `${forecastDataset.meta.modelVersion} · ${forecastDataset.meta.source} · ${forecastDataset.context.weekRange}` }],
    steps: [step('catalog.resolve', '读取预测口径', `${forecastDataset.context.product} · ${forecastDataset.context.country}`), step('series.query', '读取模型输入', `${forecastDataset.weeks.length} 周 · ${forecastDataset.meta.status}`), step('series.compare', '展开假设与风险', `${factors.length} 项考量 · 当前周 ${current.week}`)],
    summary: `当前简单版预测基于${forecastDataset.context.product}的${forecastDataset.meta.modelVersion}${forecastDataset.meta.status === 'simulated' ? '模拟' : '观测'}输入：${current.week} 无约束需求 ${current.unconstrainedDemand.toLocaleString()} 台，SO ${current.so.toLocaleString()} 台，主要风险为${computation.kpi.risk.label}。`,
  };
}

/** 给所有确定性结果卡补上生成时的作用域，避免卡片按钮在筛选变化后误操作。 */
function scopeCardActions(cards: AgentResultCard[], target: { page: string; contextFingerprint: string }): AgentResultCard[] {
  return cards.map((card) => {
    if (!card.actions?.length) return card;
    return {
      ...card,
      // kind: 'evidence' 只在卡内原地展开自身证据区（只读），不依赖当前上下文，
      // 不能被挂上 target 后又被 stale gate 禁用（R1）。
      actions: card.actions.map((action) => action.target || action.kind === 'evidence' ? action : { ...action, target }),
    } as AgentResultCard;
  });
}

function alertSelectionOf(alert: AgentAlertRecord, state: FiltersState): ProductSelection | null {
  const seriesKey = alert.seriesKey ?? '';
  const separator = seriesKey.indexOf('__');
  if (separator < 0) return null;
  const modelId = seriesKey.slice(0, separator);
  const romram = seriesKey.slice(separator + 2);
  const product = dimProduct.find((row) => row.model_id === modelId && norm(row.romram) === norm(romram) && row.industry === state.industry && row.countries.includes(state.countryCode));
  if (!product) return null;
  const skuId = lowestPriceColorSku(modelId, product.romram, state.countryCode, state.currency) ?? product.sku_id;
  return { modelId, romram: product.romram, skuIds: skuId ? [skuId] : [] };
}

function alertFilterPatch(alert: AgentAlertRecord, state: FiltersState): FilterPatch {
  const selection = alertSelectionOf(alert, state);
  const patch: FilterPatch = {
    countryCode: state.countryCode,
    // R5-M1 + R6-M1：预警跳转补丁同用 normalizePlatformScope 归一（幂等；活态
    // state 本就合法，防御陈旧/手工构造的非法口径），稳定版店铺级选择同样先
    // 透明展开为平台级——落地 state 与计算/导航口径不再分叉。
    platform: normalizePlatformScope(state.countryCode, state.platform).platform,
    granularity: 'week',
    adaptive: false,
    rangeStart: alert.weekId,
    rangeEnd: alert.weekId,
  };
  if (selection) patch.mains = tidyMains(buildCards([selection], { auto: true, countryCode: state.countryCode }));
  return patch;
}

function alertTarget(alert: AgentAlertRecord, state: FiltersState, page: 'alerts' | 'dashboard'): AgentActionTarget {
  const seriesKey = alert.seriesKey ?? '';
  const modelId = seriesKey.split('__')[0];
  return {
    page,
    contextFingerprint: alert.contextFingerprint ?? contextFingerprint(state, page),
    weekId: alert.weekId,
    modelId,
    seriesKey,
    alertId: alert.alertId,
    alertType: alert.type,
    alertSeriesKey: seriesKey,
    filterPatch: alertFilterPatch(alert, state),
  };
}

function alertCard(text: string, alerts: readonly AgentAlertRecord[], state: FiltersState, targetFingerprint?: string): { card: AgentResultCard | null; summary: string; steps: AgentStep[]; citations: AgentResponse['citations'] } {
  // R6-M1：预警跳转补丁的平台归一说明（稳定版店铺级 → 平台级透明展开）同样
  // 进入判断边界——活态 state 已是平台级时幂等无说明（不添噪音），只有陈旧/
  // 手工构造的店铺级口径才会出现，与趋势/优势卡同一套透明规则。
  // R7-M1：Provider 已提前归一（load/setter）时，现场归一无说明——改用落地
  // provenance（口径吻合时），启动归一的展开事实在预警卡边界同样可见。
  const platformScope = normalizePlatformScope(state.countryCode, state.platform);
  const platformScopeNote = platformScope.note
    ?? platformScopeProvenanceNote(state.platformScopeNotice, state.countryCode, platformScope.platform);
  const records = alerts.slice(0, 8);
  const alert = records[0];
  if (!alert) {
    // 空态/未监控卡同样遵循 B1 固定结构：事实(表) → 计算/规则 → 判断边界 → 动作（R2）。
    const enabledRules = (['price-change', 'promo', 'platform-gap', 'own-gap'] as const)
      .filter((type) => state.alertTypes[type])
      .map((type) => ({ 'price-change': '调价', promo: '折扣', 'platform-gap': '平台价差', 'own-gap': '档位间距' })[type])
      .join(' / ');
    const rules = `已按本地预警规则快照核对启用中的规则（${enabledRules || '无启用规则'}）与当前阈值（调价 ±${(state.alertThresholds['price-change'] * 100).toFixed(1)}% · 折扣 ${(state.alertThresholds.promo * 100).toFixed(1)}% · 平台价差 ${(state.alertThresholds['platform-gap'] * 100).toFixed(1)}% · 档位间距 低于${(state.alertThresholds['own-gap'] * 100).toFixed(0)}%）；核对 ${state.alertSubs.length} 个订阅系列在 ${state.countryCode} / ${state.industry} 口径下的触发结果；规则版本 price-rules-v1 · 数据 ${priceDataVersionOf(state)}。`;
    const card: AgentResultCard = {
      kind: 'table',
      id: id('alert-empty'),
      title: '价格预警 · 当前口径没有触发事件',
      columns: ['状态', '口径', '下一步'],
      rows: [['暂无预警', `${state.countryCode} · ${state.industry} · 当前预警订阅`, '可在预警中心添加监控产品']],
      note: '结果来自现有预警规则与当前订阅范围；没有触发事实时不编造事件。',
      rules,
      boundaries: [
        ...(platformScopeNote ? [platformScopeNote] : []),
        `覆盖范围限于当前预警订阅（${state.alertSubs.length} 个系列）与 ${state.countryCode} / ${state.industry} 渠道口径；未订阅或未监控的产品不会出现在结果里。`,
        '没有触发事实只代表当前规则与阈值未命中，不等于价格没有变化；缺采周不参与规则计算，也不推断原因。',
      ],
      evidence: [{ id: id('evidence'), label: '预警规则快照', detail: '当前订阅范围没有返回触发事件', source: '本地预警确定性引擎' }],
      actions: [{ id: id('action'), label: '打开预警中心', kind: 'open', prompt: '打开预警中心添加监控产品', target: { page: 'alerts', contextFingerprint: targetFingerprint ?? contextFingerprint(state, 'alerts') } }],
    };
    return { card, summary: '当前订阅范围没有可解释的预警事件；结果已按本地规则核对。', steps: [step('alerts.query', '查询预警', '当前口径没有预警', 'warning')], citations: [] };
  }
  const direction = alert.wowPct != null ? `${alert.wowPct < 0 ? '下降' : '上涨'} ${Math.abs(alert.wowPct * 100).toFixed(1)}%` : '已触发规则';
  const actionsFor = (item: AgentAlertRecord) => [
    { id: id('action'), label: '应用预警筛选', kind: 'apply' as const, target: alertTarget(item, state, 'dashboard') },
    { id: id('action'), label: '回看板定位', kind: 'open' as const, prompt: '把这条预警定位回对应产品、渠道和国家的看板', target: alertTarget(item, state, 'dashboard') },
    { id: id('action'), label: '预警中心详情', kind: 'open' as const, prompt: '打开这条预警的证据与处理状态', target: alertTarget(item, state, 'alerts') },
  ];
  const card: AgentResultCard = {
    kind: 'alert',
    id: id('alert'),
    title: `价格预警 · ${records.length} 条最新事件`,
    alert: { ...alert, evidence: alert.evidence ?? [], actions: actionsFor(alert) },
    alerts: records,
    facts: [`${alert.weekLabel}（${alert.weekId}）触发${alert.type}规则`, `折后价${direction}`, alert.gapPct != null ? `平台价差为 ${(alert.gapPct * 100).toFixed(1)}%` : '当前事件没有平台价差字段'],
    checks: ['核对促销记录与商品页面快照', '对比其他平台是否同步变化', '确认是否为单平台的短期变化'],
    boundaries: [
      ...(platformScopeNote ? [platformScopeNote] : []),
      '预警是规则触发的确定性结果，不推断唯一因果；价格变化原因需按证据核查。',
      `覆盖范围限于当前预警订阅与 ${state.countryCode} / 当前渠道口径。`,
    ],
    evidence: alert.evidence?.length ? alert.evidence : [{ id: id('evidence'), label: '预警事件', detail: `${alert.brand} ${alert.modelName} · ${alert.weekId}`, source: '预警中心事件流' }],
    actions: [
      { id: id('action'), label: '查看证据', kind: 'evidence' },
      { id: id('action'), label: '打开价格预警', kind: 'open', prompt: '打开价格预警中心', target: alertTarget(alert, state, 'alerts') },
    ],
  };
  // Keep each row independently actionable; the first record remains on the
  // legacy `alert` field for consumers that only understand one alert.
  (card as Extract<AgentResultCard, { kind: 'alert' }>).alerts = records.map((item) => ({ ...item, evidence: item.evidence ?? [], actions: actionsFor(item) }));
  return { card, summary: `已读取当前口径下 ${records.length} 条真实预警；每条都可展开证据、应用筛选或回看板定位。当前结果不推断唯一因果。`, steps: [step('catalog.resolve', '解析意图', '价格预警 · 当前国家、渠道与时间口径'), step('alerts.query', '读取预警', `${records.length} 条最新事件`), step('alerts.explain', '核对规则与证据', '已读取当前规则、触发值和来源'), step('alerts.explain', '生成结论', '保留事实、证据和下一步动作')], citations: [{ id: id('citation'), kind: 'alert', label: '预警事件', detail: records.map((item) => item.key).join('；') }] };
}

export async function runAgent(
  text: string,
  context: AgentContextSnapshot,
  signal?: AbortSignal,
  forcedIntent?: AgentIntent,
  forecastDraft?: ForecastDraftInput,
  forecastSnapshot?: ForecastContextInput['forecastSnapshot'],
  forecastDataset?: ForecastContextInput['forecastDataset'],
): Promise<AgentResponse> {
  const classifiedIntent = forcedIntent ?? classifyIntent(text);
  const entities = resolveAgentEntities(text, context.state);
  const clarificationReason = classifiedIntent === 'query' ? clarificationReasonForQuery(text, context.state, entities) : null;
  const intent: AgentIntent = clarificationReason ? 'clarify' : classifiedIntent;
  if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
  await new Promise<void>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => { cleanup(); resolve(); }, 120);
    const onAbort = () => { cleanup(); reject(new DOMException('已取消', 'AbortError')); };
    const cleanup = () => {
      globalThis.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
  const cards: AgentResultCard[] = [];
  let summary = '';
  let steps: AgentStep[] = [];
  let citations: AgentResponse['citations'] = [];
  let suggestions: AgentResponse['suggestions'] = CORE_SUGGESTIONS;
  let responseScopeState = context.state;
  if (intent === 'filter') {
    const card = buildFilterCard(text, context.state);
    if (card) cards.push(card);
    responseScopeState = { ...context.state, ...buildFilterPatch(text, context.state) };
    summary = card ? '我先生成筛选预览，当前看板尚未改变。确认后才会应用。' : '我没有识别到明确的筛选变化，可以补充国家、时间、币种或 RRP 条件。';
    steps = [step('catalog.resolve', '解析筛选条件', card ? `${card.changes.length} 项待变更` : '需要补充口径', card ? 'success' : 'warning'), ...(card ? [step('view.preview', '生成筛选预览', '等待用户确认')] : [])];
  } else if (intent === 'alert') {
    const result = alertCard(text, context.alerts, context.state, context.fingerprint);
    if (result.card) cards.push(result.card);
    summary = result.summary; steps = result.steps; citations = result.citations;
  } else if (intent === 'forecast_explain') {
    const result = forecastExplanationCards({ page: 'forecast', contextFingerprint: context.fingerprint }, forecastDraft, forecastDataset, forecastSnapshot);
    cards.push(...result.cards); summary = result.summary; steps = result.steps; citations = result.citations;
  } else if (intent === 'query') {
    // R4/R6：建议动作带来的范围/币种/国家变更先并入查询口径再执行——
    // 输出卡必须反映新范围（重算），而不是只改筛选预览后仍读旧 state。
    const queryBase: FiltersState = { ...context.state, ...buildFilterPatch(text, context.state) };
    if (/价格优势|优势|领先|落后/.test(text)) {
      // R4-M2：跨国查询先走 mainSelection 同型号合法映射再定查询主品
      //（RU Mate X6 12+512 → ID 16+512，而不是丢掉后回落 Mate 80 Pro）；
      // 型号确实缺席才回落该国默认我司产品，回落/映射原因写进卡边界。
      const plan = stateForPriceAdvantage(queryBase, entities);
      responseScopeState = plan.state;
      const result = buildPriceAdvantageResult(plan.state, context.fingerprint);
      if (result) {
        // R5-M1：查询口径说明（含平台剔除说明）与卡内判断边界合并去重——同一条
        // 说明（stateForEntityQuery 与 calculatePriceAdvantage 共用同一 helper）
        // 不重复出现
        const mergedBoundaries = [...plan.notes, ...(result.card.boundaries ?? [])];
        const boundaries = mergedBoundaries.filter((line, index) => mergedBoundaries.indexOf(line) === index);
        cards.push(boundaries.length !== (result.card.boundaries?.length ?? 0)
          ? { ...result.card, boundaries }
          : result.card);
        summary = result.summary;
        steps = result.steps;
        citations = result.citations;
      } else {
        summary = '当前范围没有可用于价格优势比较的产品事实。';
        steps = [step('catalog.resolve', '解析意图', '价格优势', 'success'), step('series.query', '读取价格', '没有可用产品事实', 'warning'), step('series.compare', '计算优势', '缺少我司与竞品的共同价格点', 'warning'), step('view.preview', '生成结论', '无法计算', 'warning')];
      }
    } else {
      const isForecastQuery = /量价预测|价格下调|价格上调|调整\s*\d+(?:\.\d+)?\s*%|预测情景/.test(text);
      if (!isForecastQuery) responseScopeState = stateForEntityQuery(queryBase, entities).state;
      const result = isForecastQuery ? forecastCards(text, { page: 'forecast', contextFingerprint: context.fingerprint }, forecastDraft, forecastDataset, forecastSnapshot) : queryCards(queryBase, text, entities, context.fingerprint);
      cards.push(...result.cards); summary = result.summary; steps = result.steps; citations = result.citations;
    }
  } else {
    summary = clarificationReason === '产品'
      ? '我可以继续查，但需要先确认产品。请选择一个主品或竞品，或直接告诉我型号；这样“最便宜/趋势/平台价差”才有明确对象。'
      : clarificationReason === '时间范围'
        ? '我可以继续查，但需要先确认时间范围。请指定最近几周/几个月，或直接说最新有价周。'
        : '你可以让我查询价格走势、比较平台价差、解释预警，或先生成筛选预览。';
    steps = [step('catalog.resolve', '识别问题', clarificationReason ? `需要补充${clarificationReason}` : '需要选择一个分析方向', 'warning')];
    // 上下文不足要给出能直接补齐口径的动作（context-insufficient 可操作），
    // 追问提示词都通过 clarificationReasonForQuery 预检，避免再落入 clarify。
    suggestions = clarificationReason === '产品'
      ? [suggestion('补齐产品 · 当前我司产品', '查看当前我司产品价格趋势', 'query', 'query'), ...CORE_SUGGESTIONS]
      : clarificationReason === '时间范围'
        ? [suggestion('补齐时间 · 最近 8 周', '查看最近 8 周的价格趋势', 'query', 'query'), ...CORE_SUGGESTIONS]
        : CORE_SUGGESTIONS;
  }
  return {
    intent,
    summary,
    steps,
    cards: scopeCardActions(cards, { page: context.page, contextFingerprint: context.fingerprint }),
    citations,
    suggestions,
    contextFingerprint: context.fingerprint,
    scopeLabel: scopeLabelOf(responseScopeState),
    provenance: context.provenance ?? {
      source: 'local-deterministic',
      dataVersion: context.dataVersion,
      ruleVersion: context.ruleVersion,
      contextFingerprint: context.fingerprint,
      generatedAt: new Date().toISOString(),
    },
  };
}

export function buildAgentContext(page: string, state: FiltersState, alerts: readonly AgentAlertRecord[]): AgentContextSnapshot {
  const pageLabel: Record<string, string> = {
    overview: '国家总览',
    dashboard: '价格走势',
    volume: '量价走势',
    marketboard: '大盘走势',
    pricing: '定价推演',
    intelligence: '情报中心',
    forecast: '量价预测',
    alerts: '预警中心',
    config: '配置',
  };
  const fingerprint = contextFingerprint(state, page);
  return {
    page,
    pageLabel: pageLabel[page] ?? page,
    state,
    alerts,
    createdAt: new Date().toISOString(),
    fingerprint,
    dataVersion: priceDataVersionOf(state),
    ruleVersion: 'price-rules-v1',
    provenance: {
      source: 'pricelens-context',
      dataVersion: priceDataVersionOf(state),
      ruleVersion: 'price-rules-v1',
      contextFingerprint: fingerprint,
    },
  };
}
