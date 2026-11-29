import { buildSeries } from '../dataModel/aggregate';
import { normalizePlatformScope, platformScopeProvenanceNote } from '../dataModel/platformScope';
import { dimChannel, dimProduct, dimTime } from '../data';
import { tidyMains, flatSelections } from '../state/mainSelection';
import type { FiltersState, MainProduct, ProductSelection } from '../state/filtersTypes';
import type { PlatformQuery, Series, SeriesQuery } from '../dataModel/types';
import type { AgentActionTarget, AgentCardAction, AgentStep, FilterPatch, PriceAdvantageDirection, PriceAdvantageResultCard, PriceAdvantageRow, PriceAdvantageSkuOption } from './contracts';

export interface PriceAdvantageResult {
  card: PriceAdvantageResultCard;
  summary: string;
  steps: AgentStep[];
  citations: Array<{ id: string; kind: 'fact' | 'calculation'; label: string; detail: string }>;
}

// buildSeries keeps model ids case-sensitive and only removes whitespace from
// the configuration key. Preserve that exact key so local cards can be joined
// without silently dropping every competitor row.
const modelKey = (selection: ProductSelection): string => `${selection.modelId}__${selection.romram.replace(/\s+/g, '')}`;
// 融资后缀感知（2026-11-16 审视修复，与 tableModel.seriesKeyMatches 同语义）：
// ZA 月度融资系列 key 带 __i24/__pp 后缀——裸相等会让优势卡对比行整行静默落空
const seriesKey = (series: Series, selection: ProductSelection): boolean =>
  series.key === modelKey(selection) || series.key.startsWith(`${modelKey(selection)}__`);
const ownSelection = (selection: ProductSelection): boolean => selection.skuIds.some((skuId) => dimProduct.find((row) => row.sku_id === skuId)?.is_own === true);
const rowId = (own: ProductSelection, competitor: ProductSelection, weekId: string): string => `${own.modelId}:${own.romram}:${own.skuIds[0] ?? ''}::${competitor.modelId}:${competitor.romram}:${competitor.skuIds[0] ?? ''}::${weekId}`;

function stateGroups(state: FiltersState, platformOverride?: PlatformQuery | null): SeriesQuery | null {
  const { mainSels, compareSels } = flatSelections(state.mains);
  const selections = [...mainSels, ...compareSels];
  if (!selections.length) return null;
  return {
    scope: { countryCode: state.countryCode, industry: state.industry },
    groups: selections.map((selection) => ({
      modelId: selection.modelId,
      romram: selection.romram,
      skuIds: selection.skuIds,
      isOwn: ownSelection(selection),
      platform: platformOverride
        ? { platforms: platformOverride.platforms, shopIds: platformOverride.shopIds, seller: platformOverride.seller ?? null }
        : selection.platform ? { platforms: selection.platform.platforms, shopIds: selection.platform.shopIds, seller: selection.platform.seller } : null,
    })),
    granularity: state.granularity,
    startBucket: state.rangeStart,
    endBucket: state.rangeEnd,
    currency: state.currency,
    agg: state.agg,
    financingType: state.financingType,
    financingTerms: state.financingTerms,
  };
}

/** 取数候选 = 口径查询 + 行渠道标签（平台级候选按平台；2026-11-13 店铺级恢复后
 *  店铺级候选 = 店铺集本身严格取价，行渠道标签取店铺所属平台名并集） */
interface PlatformCandidate {
  label: string;
  query: PlatformQuery | null;
}

function platformCandidates(state: FiltersState): PlatformCandidate[] {
  const selected = state.platform;
  // 店铺标签：dimChannel 反查平台名（渠道 id 的机器形态不该直接出现在结果卡上）
  const shopLabelOf = (id: string): string => dimChannel.find((channel) => channel.channel_id === id)?.platform ?? id.split(':')[1] ?? id;
  if (selected?.platforms?.length) {
    const platCands = [...new Set(selected.platforms)].map((p) => ({ label: p, query: { platforms: [p], shopIds: [], seller: null } }));
    // 混合并集（显式平台 + 店铺，2026-11-14 起 URL 双端保留）此前在此整支被吞：
    // 只按显式平台出候选，钉定的店铺既不算店铺候选也不并入平台候选——优势
    // 计算静默缩窄口径。补店铺级候选（2026-11-16 审视修复）
    const shopCands = [...new Set(selected.shopIds ?? [])].map((id) => ({
      label: shopLabelOf(id),
      query: { platforms: [], shopIds: [id], seller: selected.seller ?? null } as PlatformQuery,
    }));
    return [...platCands, ...shopCands];
  }
  if (selected?.shopIds?.length) {
    // 店铺级候选 = 店铺集本身（不映射回平台名放大成平台级——2026-11-14 修复：
    // 旧逻辑把 RU:ozon:3P 放大成 OZON 全渠道，优势卡我司价取到平台级 1025 而非
    // 严格 3P 的 1047）；行渠道标签 = 店铺所属平台名并集
    const label = [...new Set(selected.shopIds.map((id) => dimChannel.find((channel) => channel.channel_id === id)?.platform ?? id.split(':')[1] ?? ''))].filter(Boolean).join('、');
    return [{ label, query: { platforms: [], shopIds: [...selected.shopIds], seller: selected.seller ?? null } }];
  }
  const platforms = dimChannel.filter((channel) => channel.country_code === state.countryCode).map((channel) => channel.platform);
  return platforms.length ? [...new Set(platforms)].map((p) => ({ label: p, query: { platforms: [p], shopIds: [], seller: null } })) : [{ label: 'auto', query: null }];
}

function bySelection(series: readonly Series[], selection: ProductSelection): Series | undefined {
  return series.find((item) => seriesKey(item, selection));
}

function weekLabelOf(weekId: string): string {
  return dimTime.find((time) => time.week_id === weekId)?.week_wed_date?.slice(5) ?? weekId;
}

function directionOf(gap: number): PriceAdvantageDirection {
  return gap > 0 ? 'advantage' : gap < 0 ? 'lagging' : 'parity';
}

/**
 * Build the price-advantage facts from the same local series engine used by
 * the dashboard. The remote adapter may narrate this card, but it cannot
 * author or replace these rows.
 */
/** 对比桶的粒度与中文单位（2026-11-29 审计修复 P2-20）：行桶 / 回看补丁 / 卡片文案三者同形——
 *  此前 `weekId = bucketId` 而补丁恒写 `granularity: 'week'`，月 / 季粒度下范围是月桶 id
 *  （如 202608–202610），落地时 normalizeWindow 把起止都钳到 0，回看只剩 1 周；文案也把
 *  月均对比说成「周对齐」。周粒度下取值与此前逐字相同。 */
const GRANULARITY_UNIT: Record<'week' | 'month' | 'quarter', string> = { week: '周', month: '月', quarter: '季' };

function granularityOf(state: FiltersState): 'week' | 'month' | 'quarter' {
  return state.granularity;
}

/** 步骤文案用的粒度单位：读卡片下发的粒度（周桶与月桶 id 同为 6 位数字，不能从行反推）；
 *  旧卡没有该字段 = 周。 */
function unitOfCard(card: PriceAdvantageResultCard): string {
  return GRANULARITY_UNIT[card.granularity ?? 'week'];
}

export function calculatePriceAdvantage(state: FiltersState, contextFingerprint = ''): PriceAdvantageResultCard | null {
  // R5-M1 + R6-M1：取数前先把平台/店铺口径经 normalizePlatformScope 归一
  // （国家合法性；2026-11-14 店铺级恢复后 = lawful 透传，与
  // FiltersContext.applyScopeDefaults 同一政策）。跨国查询沿用的旧国平台
  //（如 AE 的 NOON 带进 RU）不再以空渠道集参与计算产出 0 行假空卡；店铺级
  // 选择按店铺集严格取价（不放大成平台级），剔除/展开说明仅在非法剔除时出现。
  const platformScope = normalizePlatformScope(state.countryCode, state.platform);
  // R7-M1：Provider 已提前归一（load/setter）时现场归一无说明——用落地
  // provenance（口径吻合时），原始店铺输入的展开事实在优势卡判断边界保留。
  const provenanceNote = platformScope.note
    ?? platformScopeProvenanceNote(state.platformScopeNotice, state.countryCode, platformScope.platform);
  const scoped: FiltersState = platformScope.platform === state.platform ? state : { ...state, platform: platformScope.platform };
  const options: PriceAdvantageSkuOption[] = [];
  const seenOptions = new Set<string>();
  const rows: PriceAdvantageRow[] = [];
  for (const candidate of platformCandidates(scoped)) {
    const query = stateGroups(scoped, candidate.query);
    if (!query) continue;
    const series = buildSeries(query);
    for (const main of state.mains) {
      if (!main.main || !ownSelection(main.main)) continue;
      const own = bySelection(series, main.main);
      if (!own) continue;
      const ownSkuId = main.main.skuIds[0] ?? '';
      const optionKey = `${main.main.modelId}:${main.main.romram}:${ownSkuId}`;
      if (!seenOptions.has(optionKey)) {
        seenOptions.add(optionKey);
        const product = dimProduct.find((item) => item.sku_id === ownSkuId) ?? dimProduct.find((item) => item.model_id === main.main!.modelId);
        options.push({ skuId: ownSkuId, modelId: main.main.modelId, modelName: product?.model_name ?? main.main.modelId, romram: main.main.romram, label: `${product?.model_name ?? main.main.modelId} · ${main.main.romram}` });
      }
      for (const compare of main.compares) {
        const competitor = bySelection(series, compare);
        if (!competitor) continue;
        const competitorProduct = dimProduct.find((item) => item.sku_id === (compare.skuIds[0] ?? '')) ?? dimProduct.find((item) => item.model_id === compare.modelId);
        const ownProduct = dimProduct.find((item) => item.sku_id === ownSkuId) ?? dimProduct.find((item) => item.model_id === main.main!.modelId);
        const pointsByWeek = new Map(competitor.points.map((point) => [point.bucketId, point]));
        for (const ownPoint of own.points) {
          const competitorPoint = pointsByWeek.get(ownPoint.bucketId);
          if (!competitorPoint || ownPoint.price == null || competitorPoint.price == null) continue;
          const gap = competitorPoint.price - ownPoint.price;
          rows.push({
            id: rowId(main.main, compare, `${candidate.label ?? 'auto'}:${ownPoint.bucketId}`),
            countryCode: state.countryCode,
            channel: candidate.label || ownPoint.platform || competitorPoint.platform || '自动渠道',
            weekId: ownPoint.bucketId,
            weekLabel: weekLabelOf(ownPoint.bucketId),
            ownModelId: main.main.modelId,
            ownModelName: ownProduct?.model_name ?? main.main.modelId,
            ownRomram: main.main.romram,
            ownSkuId,
            competitorModelId: compare.modelId,
            competitorModelName: competitorProduct?.model_name ?? compare.modelId,
            competitorBrand: competitorProduct?.brand ?? '竞品',
            competitorRomram: compare.romram,
            competitorSkuId: compare.skuIds[0] ?? '',
            ownPrice: ownPoint.price,
            competitorPrice: competitorPoint.price,
            gap,
            gapPct: competitorPoint.price === 0 ? null : gap / competitorPoint.price,
            direction: directionOf(gap),
            currency: state.currency,
            target: { modelId: main.main.modelId, romram: main.main.romram, skuIds: [...main.main.skuIds], weekId: ownPoint.bucketId, platform: candidate.label || ownPoint.platform || competitorPoint.platform || null },
          });
        }
      }
    }
  }
  rows.sort((left, right) => right.weekId.localeCompare(left.weekId) || left.ownModelName.localeCompare(right.ownModelName) || left.competitorModelName.localeCompare(right.competitorModelName));
  const advantageCount = rows.filter((row) => row.direction === 'advantage').length;
  const laggingCount = rows.filter((row) => row.direction === 'lagging').length;
  const unit = GRANULARITY_UNIT[granularityOf(state)];
  const target: AgentActionTarget = { page: 'dashboard', contextFingerprint };
  // R5：跨国自然语言查询（如在 AE 页问 RU 价格优势）的跳页动作必须携带该卡
  // 计算时的请求国家/范围，回看时切到请求国家再打开对应页，而不是跳回旧国家。
  // 二轮返修：只带国家/范围不够——回看 patch 还必须携带计算该卡的完整主品/SKU
  // 口径（我司主卡的 SKU、对比区与 auto 标记；auto 卡对比区由 Filters 侧按目标
  // 国矩阵重算）与参与计算的平台口径，否则跨国 switchScope 会把主品重置成
  // 目标国第一默认主品，回看结果与卡脱节。
  const scopeMains: MainProduct[] = tidyMains(state.mains
    .filter((card): card is MainProduct & { main: ProductSelection } => card.main != null && ownSelection(card.main))
    .map((card) => ({ ...card, main: { ...card.main }, compares: card.compares.map((compare) => ({ ...compare })) })));
  const scopePatch: FilterPatch = {
    countryCode: state.countryCode,
    industry: state.industry,
    // R3（三轮返修 m2）：粒度与范围桶必须同形——有对比行时按实际参与对比的周
    //（rows 已按周倒序）给真实周桶 + 周粒度；空结果回退原状态口径时保持原粒度
    // 与原桶（季粒度 2025Q1–2025Q2 的空卡回看不得变成 week + 2025Q1 的错配）。
    ...(rows.length
      ? { granularity: granularityOf(state), rangeStart: rows[rows.length - 1].weekId, rangeEnd: rows[0].weekId }
      : { granularity: state.granularity, rangeStart: state.rangeStart, rangeEnd: state.rangeEnd }),
    adaptive: false,
    // R5-M1 + R6-M1：补丁平台 = 归一后的实际计算口径（不是原始 state.platform）
    // ——FiltersContext 落地用同一 normalizePlatformScope 校验，合法即原样保留
    //（2026-11-14 店铺级恢复：店铺级补丁携带 shopIds，与计算口径一致），计算
    // 口径与回看口径不可能再分叉。
    platform: platformScope.platform,
    // R4-M1 同口径补全：币种/价格类型/汇总参与计算，回看必须一并带回，
    // 否则「用 USD 重算的优势卡」回看落回本币口径，结果与卡脱节。
    currency: state.currency,
    priceTypes: state.priceTypes,
    agg: state.agg,
    ...(scopeMains.length ? { mains: scopeMains } : {}),
  };
  const actions: AgentCardAction[] = [
    // 三个药丸动作都绑定真实能力：open=保留上下文跳页，evidence=卡内展开证据。
    { id: 'price-advantage-open', label: '回看价格走势', kind: 'open', prompt: '把价格优势对比定位回价格走势看板', target: { ...target, filterPatch: scopePatch } },
    { id: 'price-advantage-alerts', label: '打开价格预警', kind: 'open', prompt: '打开价格预警中心', target: { page: 'alerts', contextFingerprint, filterPatch: scopePatch } },
    { id: 'price-advantage-evidence', label: '查看证据', kind: 'evidence' },
  ];
  if (!rows.length) {
    // 空结果不给死按钮：给出可执行的调整范围追问（重跑仍是只读查询）。
    actions.push({ id: 'price-advantage-adjust-range', label: '调整范围 · 最近 12 周', kind: 'followup', prompt: '用最近 12 周重新计算价格优势' });
  }
  return {
    kind: 'price_advantage',
    id: `price-advantage-${contextFingerprint || state.countryCode}`,
    title: '价格优势对比',
    countryCode: state.countryCode,
    currency: state.currency,
    rows,
    skuOptions: options,
    selectedSkuId: options[0]?.skuId,
    filter: 'all',
    granularity: granularityOf(state),
    note: rows.length ? `按 ${state.countryCode} × 渠道 × ${unit}对齐折后价；我司更低记为占优，数字来自本地确定性价格引擎。占优 ${advantageCount} 条，落后 ${laggingCount} 条。` : `当前国家、渠道和时间范围没有同时具备我司与竞品价格事实的${unit}。`,
    boundaries: [
      // R5-M1：平台/店铺口径剔除必须透明（如「NOON 在R国没有渠道」），放在判断边界首位
      // R7-M1：Provider 提前归一时取落地 provenance（同一条展开说明）
      ...(provenanceNote ? [provenanceNote] : []),
      `仅统计同一${unit}内我司与竞品都有有效折后价的对比；缺价${unit}不插值、不外推。`,
      '占优/落后只描述相对价位，不构成因果结论；促销与渠道快照需按证据逐条核对。',
    ],
    actions,
    evidence: [{ id: 'price-advantage-facts', label: '价格事实', detail: `${rows.length} 条国家 × 渠道 × ${unit}对比 · ${state.rangeStart}–${state.rangeEnd}`, source: '统一价格聚合引擎' }],
    target,
  };
}

export function priceAdvantageSummary(card: PriceAdvantageResultCard): string {
  const latest = card.rows[0];
  if (!latest) return '当前范围没有可同时比较我司与核心竞品的价格事实。';
  const direction = latest.direction === 'advantage' ? '占优' : latest.direction === 'lagging' ? '落后' : '持平';
  const pct = latest.gapPct == null ? '' : `（${Math.abs(latest.gapPct * 100).toFixed(1)}%）`;
  return `已按本地确定性价格数据完成价格优势计算：${latest.ownModelName} 相对 ${latest.competitorBrand} ${latest.competitorModelName} 在 ${latest.weekId} ${direction} ${Math.abs(latest.gap).toLocaleString()}${card.currency === 'usd' ? ' USD' : ''}${pct}。`;
}

export function priceAdvantageSteps(card: PriceAdvantageResultCard): AgentStep[] {
  return [
    { id: 'advantage-intent', tool: 'catalog.resolve', label: '解析意图', status: 'success', detail: `${card.countryCode} · 价格优势`, durationMs: 18 },
    { id: 'advantage-read', tool: 'series.query', label: '读取价格', status: card.rows.length ? 'success' : 'warning', detail: `${card.rows.length} 条本地价格事实`, durationMs: 18 },
    { id: 'advantage-calc', tool: 'series.compare', label: '计算优势', status: card.rows.length ? 'success' : 'warning', detail: `按国家 × 渠道 × ${unitOfCard(card)}对齐我司与竞品`, durationMs: 18 },
    { id: 'advantage-conclusion', tool: 'view.preview', label: '生成结论', status: 'success', detail: '结果可筛选并定位回看板', durationMs: 18 },
  ];
}

export function buildPriceAdvantageResult(state: FiltersState, contextFingerprint = ''): PriceAdvantageResult | null {
  const card = calculatePriceAdvantage(state, contextFingerprint);
  if (!card) return null;
  return {
    card,
    summary: priceAdvantageSummary(card),
    steps: priceAdvantageSteps(card),
    citations: [{ id: 'price-advantage-calc', kind: 'calculation', label: '价格优势确定性计算', detail: `${card.countryCode} · ${card.rows.length} 条对比 · 本地价格聚合引擎` }],
  };
}
