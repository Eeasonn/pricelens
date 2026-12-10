// ============================================================
// 推荐竞品与编辑草稿（2026-12-01 Figma 方案 A v3 §4「状态与数据」+ P2「价格相近 · 7 步规则」）。
// 纯函数、无 React；按档位与按产品两种筛选方式共用同一份规则。
// · 草稿 = { main, comps[], src }：一个主关注品 + 若干竞品，每个竞品记住来源
//   （tier = 价格相近推荐；manual = 手动 / 对标矩阵——是否「对标」由主品的对标矩阵动态判定，
//    与 mainSelection.compareSourcesOf 同口径：矩阵项不登记、跟随矩阵）
// · 价格相近 priceMatches：基准 = 主品最新有价周 USD 现价（tierPrice 现价口径，与看板同源）；
//   候选 = 同国家同产业、非主品品牌、近 4 周有价的型号 × 配置；|Δ%| ≤ 容差；
//   每品牌取 |Δ$| 最小 1 款（并列 → 有价周数多者 → 名称）；品牌按 |Δ$| 升序
// · recsFor：对标矩阵全部 + 价格相近全部品牌（与对标重复的只列对标段；2026-12-01 深夜第四轮起不再截前 3）；
//   预勾选 = 有对标勾对标，否则勾价格最近 2 个品牌；不点「加入」不进草稿
// · withDraftMain：换主关注品时，旧主品带来的对标 / 价格项随之移除，手动项保留
// · cardFromDraft：草稿写回产品卡（走 mainSelection 的 withMain / withCompares / withComparesAdded，
//   被移除的矩阵项自动记入 excluded）
// 通用规则：只看数据与登记，不按型号 / 品牌 / 国家分支。
// ============================================================
import { dimProduct, dimTime, factPriceWeekly } from '../../data';
import type { Industry } from '../../dataModel/types';
import { currentPricesByGroup, groupKeyOf, type GroupPriceEntry } from '../../dataModel/tierPrice';
import { groupsFromBenchmark } from '../../state/benchmark';
import {
  isHuaweiModel,
  newCardId,
  selKey,
  userCompareSourcesOf,
  withAutoOn,
  withCompares,
  withMain,
} from '../../state/mainSelection';
import type { CompareSource, MainProduct, ProductSelection } from '../../state/filtersTypes';
import { brandOfModel, modelNameOf } from '../ProductCascader/tree';

export type DraftSource = CompareSource;
export interface Draft {
  main: ProductSelection | null;
  comps: ProductSelection[];
  /** selKey → 来源（只有价格项需要登记 tier；手动项登记 manual；矩阵项由 matrixKeys 跟踪） */
  src: Record<string, DraftSource>;
  /** 当前草稿中跟随对标矩阵进入的竞品键集（换主品配置时随之剥离，避免被误标为手动） */
  matrixKeys?: string[];
  /** 本次草稿是否已确认采纳对标矩阵（新建卡仅在 autoBring 或 acceptedMatrix 为 true 时置 auto=true） */
  acceptedMatrix?: boolean;
}

export const emptyDraft = (): Draft => ({ main: null, comps: [], src: {} });

/** 从产品卡取草稿：主品 + 对比区；来源登记照搬（矩阵产出无登记 = 对标） */
export function draftOfCard(card: MainProduct | null | undefined): Draft {
  if (!card) return emptyDraft();
  const userSrc = userCompareSourcesOf(card);
  const matrixKeys = card.auto && card.main
    ? card.compares.map(selKey).filter((k) => !userSrc[k])
    : undefined;
  return {
    main: card.main ? { ...card.main } : null,
    comps: card.compares.map((sel) => ({ ...sel })),
    src: { ...(card.compareSources ?? {}) },
    ...(matrixKeys && matrixKeys.length > 0 ? { matrixKeys } : {}),
    ...(card.auto ? { acceptedMatrix: true } : {}),
  };
}

export const draftCount = (d: Draft): number => (d.main ? 1 : 0) + d.comps.length;

/** 草稿里各来源的款数：对标 = 在主品对标矩阵里；价格 = 登记 tier；其余手动 */
export function countByDraftSources(d: Draft, countryCode: string): { benchmark: number; price: number; manual: number } {
  const matrix = new Set(matrixKeysOf(d.main, countryCode));
  const out = { benchmark: 0, price: 0, manual: 0 };
  for (const sel of d.comps) {
    const k = selKey(sel);
    if (matrix.has(k)) out.benchmark += 1;
    else if (d.src[k] === 'tier') out.price += 1;
    else out.manual += 1;
  }
  return out;
}

/** 主品的对标矩阵产出键集（只为我司产品配置；非我司 / 空主品 = 空集） */
export function matrixKeysOf(main: ProductSelection | null, countryCode: string): string[] {
  if (!main) return [];
  return groupsFromBenchmark([main], countryCode).map(selKey);
}

/** 草稿里一条竞品的来源（展示用）：对标 / 价格 / 手动 */
export function draftSourceOf(d: Draft, sel: ProductSelection, countryCode: string): 'benchmark' | 'price' | 'manual' {
  const k = selKey(sel);
  if (matrixKeysOf(d.main, countryCode).includes(k)) return 'benchmark';
  return d.src[k] === 'tier' ? 'price' : 'manual';
}

// ---------------- 价格相近 ----------------

export const PRICE_TOLERANCES = [5, 10, 15, 20, 30] as const;
export const TIER_PRICE_TOLERANCE = 15;
/** 多选添加「按价格相近」兜底时每个主品带几个品牌（价格相近列表本身已不再截断） */
export const PRICE_REC_N = 3;
export const PRICE_PRESET_N = 2;
export const RECENT_WEEKS = 4;
const TOLERANCE_KEY = 'LPL3.ui.priceTolerance';

/** 价差容差按用户记忆（%）；非法 / 缺省 = TIER_PRICE_TOLERANCE (15%) */
export function readPriceTolerance(): number {
  try {
    const raw = Number(localStorage.getItem(TOLERANCE_KEY));
    return (PRICE_TOLERANCES as readonly number[]).includes(raw) ? raw : TIER_PRICE_TOLERANCE;
  } catch {
    return TIER_PRICE_TOLERANCE;
  }
}

export function writePriceTolerance(value: number): void {
  try {
    localStorage.setItem(TOLERANCE_KEY, String(value));
  } catch {
    /* 隐私模式等：记忆失败不影响使用 */
  }
}

export interface RecommendContext {
  industry: Industry;
  countryCode: string;
  /** currentPricesByGroup(industry, countryCode)（调用方 memo） */
  byGroup: ReadonlyMap<string, GroupPriceEntry>;
}

export interface PriceCandidate {
  sel: ProductSelection;
  key: string;
  brand: string;
  name: string;
  usd: number;
  /** Δ$ = 候选 − 基准 */
  delta: number;
  /** Δ% = Δ$ / 基准 */
  deltaPct: number;
  /** 该配置的有价周数（全部渠道；并列时多者胜） */
  weeks: number;
}

/** 各配置（型号 × 配置）在当前国家的有价周数（事实表一遍扫描） */
export function pricedWeeksByGroup(industry: Industry, countryCode: string): Map<string, number> {
  const skuToGroup = new Map<string, string>();
  for (const p of dimProduct) {
    if (p.industry === industry && p.countries.includes(countryCode)) skuToGroup.set(p.sku_id, groupKeyOf(p.model_id, p.romram));
  }
  const weeks = new Map<string, Set<string>>();
  for (const row of factPriceWeekly) {
    if (row.country_code !== countryCode || row.price_usd == null) continue;
    const gk = skuToGroup.get(row.sku_id);
    if (!gk) continue;
    let set = weeks.get(gk);
    if (!set) weeks.set(gk, (set = new Set()));
    set.add(row.week_id);
  }
  const out = new Map<string, number>();
  for (const [gk, set] of weeks) out.set(gk, set.size);
  return out;
}

/** 「近 4 周」的下界：时间维最后 4 个周 id 里最早的那个 */
function recentWeekFloor(): string | null {
  if (!dimTime.length) return null;
  const ids = [...dimTime].map((w) => w.week_id).sort();
  return ids[Math.max(0, ids.length - RECENT_WEEKS)] ?? null;
}

/** 价格相近（7 步规则，纯函数）：按 |Δ$| 升序的品牌推荐款；窗口内一个都没有 = [] */
export function priceMatches(main: ProductSelection, tolPct: number, ctx: RecommendContext): PriceCandidate[] {
  const base = ctx.byGroup.get(groupKeyOf(main.modelId, main.romram));
  if (!base || base.price.usd == null || !(base.price.usd > 0)) return [];
  const baseUsd = base.price.usd;
  const mainBrand = brandOfModel(main.modelId);
  const floor = recentWeekFloor();
  const weeks = pricedWeeksByGroup(ctx.industry, ctx.countryCode);
  const byBrand = new Map<string, PriceCandidate>();
  for (const entry of ctx.byGroup.values()) {
    const sel = entry.sel;
    const brand = brandOfModel(sel.modelId);
    if (brand === mainBrand) continue;
    if (entry.price.usd == null || entry.price.period == null) continue;
    if (floor && entry.price.period < floor) continue;
    const delta = entry.price.usd - baseUsd;
    const deltaPct = delta / baseUsd;
    if (Math.abs(deltaPct) > tolPct / 100 + 1e-9) continue;
    const candidate: PriceCandidate = {
      sel,
      key: selKey(sel),
      brand,
      name: modelNameOf(sel.modelId),
      usd: entry.price.usd,
      delta,
      deltaPct,
      weeks: weeks.get(selKey(sel)) ?? 0,
    };
    const cur = byBrand.get(brand);
    if (!cur || betterPriceCandidate(candidate, cur)) byBrand.set(brand, candidate);
  }
  return [...byBrand.values()].sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** 每品牌 1 款：|Δ$| 最小；并列 → 有价周数多者；再并列 → 名称 */
function betterPriceCandidate(a: PriceCandidate, b: PriceCandidate): boolean {
  const da = Math.abs(a.delta);
  const db = Math.abs(b.delta);
  if (Math.abs(da - db) > 1e-9) return da < db;
  if (a.weeks !== b.weeks) return a.weeks > b.weeks;
  return a.name.localeCompare(b.name, undefined, { numeric: true }) < 0;
}

// ---------------- 推荐内容 ----------------

export interface Recs {
  /** 对标矩阵产出（全部；仅我司主品有） */
  matrix: ProductSelection[];
  /** 价格相近（容差内每个品牌 1 款，|Δ$| 升序；与对标重复的只列在对标段） */
  price: PriceCandidate[];
  /** 未在草稿里的推荐（对标 + 价格）——「推荐 N」的 N */
  pending: ProductSelection[];
  /** 预勾选的键：有对标 → 对标；无对标 → 价格最近 2 个品牌 */
  preset: string[];
}

export function recsFor(d: Draft, tolPct: number, ctx: RecommendContext): Recs {
  if (!d.main) return { matrix: [], price: [], pending: [], preset: [] };
  const matrix = d.main && isHuaweiModel(d.main.modelId) ? groupsFromBenchmark([d.main], ctx.countryCode) : [];
  const matrixKeys = new Set(matrix.map(selKey));
  // 价格相近列全（容差内每个品牌 1 款，按 |Δ$| 升序）——Eason 2026-12-01 深夜第四轮：要能往下滚看到所有品牌；
  // 此前只取前 3 个品牌
  const price = d.main ? priceMatches(d.main, tolPct, ctx).filter((c) => !matrixKeys.has(c.key)) : [];
  const inDraft = new Set(d.comps.map(selKey));
  const all = [...matrix, ...price.map((c) => c.sel)];
  const pending = all.filter((sel) => !inDraft.has(selKey(sel)));
  const mxPending = matrix.filter((sel) => !inDraft.has(selKey(sel)));
  const preset = matrix.length
    ? mxPending.map(selKey)
    : price.map((c) => c.key).filter((k) => !inDraft.has(k)).slice(0, PRICE_PRESET_N);
  return { matrix, price, pending, preset };
}

// ---------------- 草稿操作 ----------------

/** 换主关注品：对标 / 价格两类竞品是相对旧主品推荐的，随旧主品一起移除；手动项原样保留。 */
export function withDraftMain(d: Draft, main: ProductSelection, countryCode: string): { draft: Draft; removed: number } {
  const matrix = new Set([...matrixKeysOf(d.main, countryCode), ...(d.matrixKeys ?? [])]);
  const keep = d.comps.filter((x) => {
    const k = selKey(x);
    if (k === selKey(main) || d.src[k] === 'tier') return false;
    if (d.src[k] === 'manual') return true;
    return !matrix.has(k);
  });
  const src: Draft['src'] = {};
  for (const x of keep) {
    const k = selKey(x);
    if (d.src[k]) src[k] = d.src[k];
  }
  return { draft: { main, comps: keep, src, matrixKeys: [], acceptedMatrix: false }, removed: d.comps.length - keep.length };
}

/** 来源登记只保留还在草稿里的竞品——被取消勾选 / 被替换 / 随主品递补一起走的项不留键。
 *  （2026-12-04 审计修复 D-36：此前键留在草稿里，再手动勾回来仍被当成价格项——来源标错、
 *  换主品时被误删） */
function srcOf(src: Draft['src'], comps: readonly ProductSelection[]): Draft['src'] {
  const out: Draft['src'] = {};
  for (const x of comps) {
    const v = src[selKey(x)];
    if (v) out[selKey(x)] = v;
  }
  return out;
}

function matrixKeysInComps(matrixKeys: readonly string[] | undefined, comps: readonly ProductSelection[]): string[] | undefined {
  if (!matrixKeys?.length) return undefined;
  const present = new Set(comps.map(selKey));
  const kept = matrixKeys.filter((k) => present.has(k));
  return kept.length ? kept : undefined;
}

/** 手动勾选 / 取消一条竞品（同型号只保留一个配置；换配置 = 来源不变）。
 *  countryCode：取消主品、首位竞品递补时按「换主关注品」处理（旧主品的对标 / 价格项随之移除）需要它；
 *  不传时只移除价格项（对标项按矩阵判定，没有国家就无从判定）。 */
export function toggleDraftComp(d: Draft, sel: ProductSelection, countryCode?: string): Draft {
  const k = selKey(sel);
  if (d.main && selKey(d.main) === k) {
    // 取消主品：首位竞品递补为主品 = 换主关注品——相对旧主品算出的对标 / 价格项随之移除，手动项保留
    const [next, ...rest] = d.comps;
    if (!next) return { main: null, comps: [], src: {} };
    if (countryCode) return withDraftMain(d, next, countryCode).draft;
    const oldMatrix = new Set(d.matrixKeys ?? []);
    const kept = rest.filter((x) => d.src[selKey(x)] !== 'tier' && (d.src[selKey(x)] === 'manual' || !oldMatrix.has(selKey(x))));
    return { main: next, comps: kept, src: srcOf(d.src, kept), matrixKeys: [], acceptedMatrix: false };
  }
  if (d.comps.some((x) => selKey(x) === k)) {
    const comps = d.comps.filter((x) => selKey(x) !== k);
    return { ...d, comps, src: srcOf(d.src, comps), matrixKeys: matrixKeysInComps(d.matrixKeys, comps) };
  }
  const same = d.comps.find((x) => x.modelId === sel.modelId);
  const comps = d.comps.filter((x) => x.modelId !== sel.modelId);
  const src = srcOf(d.src, comps);
  const carried = same ? d.src[selKey(same)] : undefined;
  if (carried) src[k] = carried;
  const nextComps = [...comps, { ...sel }];
  return { ...d, comps: nextComps, src, matrixKeys: matrixKeysInComps(d.matrixKeys, nextComps) };
}

/** 推荐浮框里取消勾选已在组内的行 = 从草稿移除；来源键一并清掉（审计 D-36） */
export function removeDraftComps(d: Draft, items: readonly ProductSelection[]): Draft {
  const gone = new Set(items.map(selKey));
  const comps = d.comps.filter((x) => !gone.has(selKey(x)));
  return { ...d, comps, src: srcOf(d.src, comps), matrixKeys: matrixKeysInComps(d.matrixKeys, comps) };
}

/** 勾选一条：没有主品 → 成为主品；否则作为竞品 */
export function toggleDraftProduct(d: Draft, sel: ProductSelection, countryCode: string): { draft: Draft; removed: number } {
  if (!d.main) return withDraftMain(d, sel, countryCode);
  return { draft: toggleDraftComp(d, sel), removed: 0 };
}

/** 按维表同型号新配置映射已选次要属性（如 WiFi + LTE / 钛金属），无交集时保留目标默认 SKU */
function remapDraftConfigSelection(
  existing: ProductSelection,
  to: ProductSelection,
  countryCode?: string,
): ProductSelection {
  if (to.skuIds.length > 1) return { ...to };
  const oldColors = new Set(
    dimProduct
      .filter((p) => existing.skuIds.includes(p.sku_id) && p.color && p.color !== '—')
      .map((p) => p.color.toLowerCase()),
  );
  if (oldColors.size === 0) return { ...to };
  const normRom = (s: string): string => s.replace(/\s+/g, '');
  const targetRom = normRom(to.romram);
  const pool = dimProduct.filter(
    (p) =>
      p.model_id === to.modelId &&
      normRom(p.romram) === targetRom &&
      (!countryCode || p.countries.includes(countryCode)),
  );
  const matched = pool
    .filter((p) => p.color && p.color !== '—' && oldColors.has(p.color.toLowerCase()))
    .map((p) => p.sku_id);
  return matched.length > 0 ? { ...to, skuIds: matched } : { ...to };
}

/** 已选行换配置：保留次要属性（材质 / 网络制式多选），主品换配置时剥离旧配置的对标矩阵项（避免被误固化为手动） */
export function swapDraftConfig(
  d: Draft,
  from: ProductSelection,
  to: ProductSelection,
  countryCode?: string,
): Draft {
  if (d.main && selKey(d.main) === selKey(from)) {
    const remappedMain = remapDraftConfigSelection(d.main, to, countryCode);
    if (selKey(remappedMain) === selKey(d.main)) {
      return { ...d, main: remappedMain };
    }
    const oldMatrix = new Set([
      ...(d.matrixKeys ?? []),
      ...(countryCode ? matrixKeysOf(d.main, countryCode) : []),
    ]);
    const nextMainKey = selKey(remappedMain);
    const keptComps = d.comps.filter((x) => {
      const k = selKey(x);
      if (k === nextMainKey) return false;
      if (d.src[k]) return true;
      return !oldMatrix.has(k);
    });
    return {
      ...d,
      main: remappedMain,
      comps: keptComps,
      src: srcOf(d.src, keptComps),
      matrixKeys: [],
      acceptedMatrix: false,
    };
  }
  const existingComp = d.comps.find((x) => selKey(x) === selKey(from)) ?? from;
  const remappedComp = remapDraftConfigSelection(existingComp, to, countryCode);
  const src = { ...d.src };
  const fromSrc = src[selKey(from)];
  delete src[selKey(from)];
  if (fromSrc) src[selKey(remappedComp)] = fromSrc;
  const swapped = d.comps.map((x) => (selKey(x) === selKey(from) ? remappedComp : x));
  // 组里已有目标配置时合并成一条（同键只留换过来的这条），不出两条同键竞品（审计 D-36 ④）
  const comps = swapped.filter((x, i) => swapped.findIndex((y) => selKey(y) === selKey(x)) === i);
  const nextMatrix = (d.matrixKeys ?? []).filter((k) => k !== selKey(from));
  return { ...d, comps, src: srcOf(src, comps), matrixKeys: matrixKeysInComps(nextMatrix, comps) };
}

/** 推荐浮框「加入 N 款」：勾选项写入草稿（同型号不同规格原地替换、保留顺序；价格段登记 tier，对标段记录 matrixKeys / acceptedMatrix） */
export function applyRecsToDraft(d: Draft, items: ProductSelection[], priceKeys: ReadonlySet<string>): Draft {
  const comps = [...d.comps];
  const src = { ...d.src };
  const mainKey = d.main ? selKey(d.main) : null;
  const nextMatrix = new Set(d.matrixKeys ?? []);
  let acceptedBenchmark = Boolean(d.acceptedMatrix);
  for (const sel of items) {
    const k = selKey(sel);
    if (mainKey && k === mainKey) continue;
    const isPrice = priceKeys.has(k);
    if (!isPrice) {
      nextMatrix.add(k);
      acceptedBenchmark = true;
    }
    if (comps.some((c) => selKey(c) === k)) continue;
    const sameIdx = comps.findIndex((c) => c.modelId === sel.modelId);
    if (sameIdx >= 0) {
      const oldKey = selKey(comps[sameIdx]);
      delete src[oldKey];
      nextMatrix.delete(oldKey);
      comps[sameIdx] = { ...sel };
    } else {
      comps.push({ ...sel });
    }
    if (isPrice) src[k] = 'tier';
  }
  return {
    ...d,
    comps,
    src,
    matrixKeys: matrixKeysInComps([...nextMatrix], comps),
    acceptedMatrix: acceptedBenchmark,
  };
}

/** 草稿写回产品卡：
 *  · 已有卡：换主品走 withMain（未采纳新对标且未开 autoBring 时不拉黑新矩阵项）；对比区走 withCompares；价格项补登 tier
 *  · 新卡：仅在 opts.autoBring 或 d.acceptedMatrix 为 true 时置 auto=true（跟随对标矩阵），否则保持 auto=false（纯手动组换国不复活未确认竞品） */
export function cardFromDraft(
  card: MainProduct | null,
  d: Draft,
  countryCode: string,
  opts?: { autoBring?: boolean },
): MainProduct | null {
  if (!d.main) return null;
  const shouldAuto = Boolean(opts?.autoBring || d.acceptedMatrix);
  let next: MainProduct;
  if (card && card.main) {
    if (selKey(card.main) === selKey(d.main)) {
      let base: MainProduct = { ...card, main: { ...d.main } };
      if (!base.auto && shouldAuto && isHuaweiModel(d.main.modelId)) {
        base = withAutoOn(base, countryCode);
      }
      next = withCompares(base, d.comps, countryCode);
    } else {
      const oldUserSrc = userCompareSourcesOf(card);
      const strippedCard: MainProduct = {
        ...card,
        compares: card.compares.filter((c) => Boolean(oldUserSrc[selKey(c)])),
      };
      if (card.auto && !shouldAuto) {
        const manualBase: MainProduct = {
          ...withMain({ ...strippedCard, auto: false }, { ...d.main }, countryCode),
          auto: false,
          excluded: [],
        };
        next = withCompares(manualBase, d.comps, countryCode);
      } else {
        let base = withMain(strippedCard, { ...d.main }, countryCode);
        if (!base.auto && shouldAuto && isHuaweiModel(d.main.modelId)) {
          base = withAutoOn(base, countryCode);
        }
        next = withCompares(base, d.comps, countryCode);
      }
    }
  } else {
    const fresh: MainProduct = {
      id: card?.id ?? newCardId(),
      main: { ...d.main },
      compares: [],
      auto: false,
    };
    next = shouldAuto && isHuaweiModel(d.main.modelId) ? withAutoOn(fresh, countryCode) : fresh;
    next = withCompares(next, d.comps, countryCode);
  }
  // 价格项来源登记为 tier（withCompares 新增项默认登记 manual，这里覆盖）
  const tierItems = d.comps.filter((sel) => d.src[selKey(sel)] === 'tier');
  if (tierItems.length) {
    next = {
      ...next,
      compareSources: { ...userCompareSourcesOf(next), ...Object.fromEntries(tierItems.map((sel) => [selKey(sel), 'tier' as const])) },
    };
  }
  return next;
}

/** 按档位快速多选（严格 ≤15% 容差，按后台对比品牌顺位排）：返回「全部可用品牌（all）」与「前 2 顺位（top2）」 */
export function tierNearestMatches(
  main: ProductSelection | null,
  brandOrder: readonly string[],
  ctx: RecommendContext,
): { all: PriceCandidate[]; top2: PriceCandidate[] } {
  if (!main) return { all: [], top2: [] };
  const matches = priceMatches(main, TIER_PRICE_TOLERANCE, ctx);
  if (!matches.length) return { all: [], top2: [] };
  const rank = new Map(brandOrder.map((b, i) => [b, i] as const));
  const ordered = [...matches].sort((a, b) => {
    const ra = rank.get(a.brand);
    const rb = rank.get(b.brand);
    if (ra != null && rb != null && ra !== rb) return ra - rb;
    if (ra != null && rb == null) return -1;
    if (ra == null && rb != null) return 1;
    return Math.abs(a.delta) - Math.abs(b.delta) || a.brand.localeCompare(b.brand);
  });
  return { all: ordered, top2: ordered.slice(0, 2) };
}

/** 按档位快速切换近价（≤15%）竞品：
 *  若当前已选中的近价竞品集合恰好等于 targetMatches（非空），则再点一次取消这组；
 *  否则将草稿中的近价竞品（in allMatches）整体替换为 targetMatches，保留其余手动/对标项且不产生同型号重复。 */
export function selectNearestCompsInDraft(
  draft: Draft,
  allMatches: readonly PriceCandidate[],
  targetMatches: readonly PriceCandidate[],
): Draft {
  const allKeys = new Set(allMatches.map((c) => c.key));
  const targetKeys = new Set(targetMatches.map((c) => c.key));
  const compKeys = new Set(draft.comps.map(selKey));
  const selectedFromAll = allMatches.filter((c) => compKeys.has(c.key)).map((c) => c.key);
  const alreadyExact = targetMatches.length > 0
    && selectedFromAll.length === targetMatches.length
    && selectedFromAll.every((k) => targetKeys.has(k));
  if (alreadyExact) {
    const comps = draft.comps.filter((x) => !targetKeys.has(selKey(x)));
    return { ...draft, comps, src: srcOf(draft.src, comps) };
  }
  const targetModels = new Set(targetMatches.map((c) => c.sel.modelId));
  const mainKey = draft.main ? selKey(draft.main) : null;
  const kept = draft.comps.filter((x) => {
    const k = selKey(x);
    if (allKeys.has(k)) return false;
    if (targetModels.has(x.modelId)) return false;
    return true;
  });
  const src = srcOf(draft.src, kept);
  const added: ProductSelection[] = [];
  for (const c of targetMatches) {
    if (mainKey && c.key === mainKey) continue;
    added.push({ ...c.sel });
    src[c.key] = 'tier';
  }
  return { ...draft, comps: [...kept, ...added], src };
}

/** 将对比区中某一款提升为主品，原主品退入对比区（保留同一产品组内多款同品牌选品，剥离原主品的旧矩阵带出项，不清手动/价格条目） */
export function promoteDraftMain(d: Draft, nextMain: ProductSelection): Draft {
  const nextKey = selKey(nextMain);
  if (d.main && selKey(d.main) === nextKey) return d;
  const oldMatrix = new Set(d.matrixKeys ?? []);
  const oldMain = d.main ? [{ ...d.main }] : [];
  const restComps = d.comps.filter((x) => {
    const k = selKey(x);
    if (k === nextKey) return false;
    if (d.src[k]) return true;
    return !oldMatrix.has(k);
  });
  const comps = [...oldMain, ...restComps];
  const nextSrc = srcOf(d.src, comps);
  if (d.main) nextSrc[selKey(d.main)] ??= 'manual';
  return {
    main: { ...nextMain },
    comps,
    src: nextSrc,
    matrixKeys: [],
    acceptedMatrix: false,
  };
}
