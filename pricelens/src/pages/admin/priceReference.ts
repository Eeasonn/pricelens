// ============================================================
// 价格明细 · 异常参考（第六轮⑤，纯函数可单测）：
// 针对不同异常类型给到决策参考——环比异常 = 最近 8 周价格 + 环比%；极值 = 窗口价格分布
// （最低 / 25% / 中位 / 75% / 最高 + 本行位置）+ 同周其它平台价；缺周 = 缺口前后的日历周序列；
// 划线价比例 = 近几周 RRP / 折后价 / 折扣率；单周 = 该产品全部有价周。
// 口径：同一 平台 × 周 有多版本行时取哪一行，与主图取价同规则（pickWeekRow，待办 61）——有「采信」行
// 只在采信行里取最低，没有采信行取最低，套装行只在没有非套装行时兜底；周 = 2026W48 形态。
// ============================================================
import { dimProduct } from '../../data';
import type { TableRow } from '../../data/adminApi';
import { isBetterCandidateRow, MIN_PLAUSIBLE_PRICE_FRACTION, rowIdSortKey } from '../../dataModel/aggregate';
import { RRP_UNTRUSTED_MULTIPLE } from '../../dataModel/currency';

/** 取同型号（大小写无关匹配品牌）在主数据 dimProduct 中的上市/官网参考价（美元中位数），与后端 Store._model_ref_price_map 同口径。 */
export function refPriceUsdForRow(row: TableRow | undefined | null): number | null {
  if (!row) return null;
  const brand = (row['品牌'] ?? '').trim().toLowerCase();
  const model = (row['型号'] ?? '').trim();
  if (!brand || !model) return null;
  const refs = dimProduct
    .filter((p) => p.brand.trim().toLowerCase() === brand && p.model_name.trim() === model && p.ref_price_usd != null && p.ref_price_usd > 0)
    .map((p) => p.ref_price_usd!)
    .sort((a, b) => a - b);
  if (!refs.length) return null;
  const mid = refs.length >> 1;
  return refs.length % 2 ? refs[mid] : (refs[mid - 1] + refs[mid]) / 2;
}

export interface WeekPrice {
  week: string;
  price: number | null;
}

export interface PickWeekContext {
  /** 同 SKU × 国家本币成交价中位（用于识别占位划线价 99999，与前台 currency.rrpTrustedOf 同口径） */
  medianDealLocal?: number | null;
  /** 型号美元基准价（用于识别价格与划线价同时脏的超低价） */
  refPriceUsd?: number | null;
}

const num = (v: string | undefined): number | null => {
  const n = Number(v);
  return v != null && v.trim() !== '' && Number.isFinite(n) ? n : null;
};

const isTrusted = (r: TableRow): boolean => (r['采信'] ?? '').trim() === '是';
const isBundle = (r: TableRow): boolean => (r['是否套装'] ?? '').trim() === '是';

function isImplausiblyLowTableRow(r: TableRow, price: number, ctx?: PickWeekContext): boolean {
  if (price <= 0) return true;
  const rrp = num(r['平台划线价']);
  if (rrp != null && rrp > 0) {
    const rrpTrusted = ctx?.medianDealLocal == null || rrp < ctx.medianDealLocal * RRP_UNTRUSTED_MULTIPLE;
    if (rrpTrusted && price < rrp * MIN_PLAUSIBLE_PRICE_FRACTION) return true;
  }
  const refUsd = ctx?.refPriceUsd;
  const pUsd = num(r['平台成交价(美元)']);
  if (refUsd != null && refUsd > 0 && pUsd != null && pUsd < refUsd * MIN_PLAUSIBLE_PRICE_FRACTION) return true;
  return false;
}

function medianLocalOfRows(rows: readonly TableRow[]): number | null {
  const vals = rows
    .map((r) => num(r['平台成交价']))
    .filter((v): v is number => v != null && v > 0)
    .sort((a, b) => a - b);
  if (!vals.length) return null;
  const mid = vals.length >> 1;
  return vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
}

/** 同一 周 × 平台 的多候选行取哪一行——与主图取价（aggregate.minPriceOfRows）与服务端（Store._pick_week_row）同规则：
 *  过滤缺失/非正/超低脏价 → 有「采信」行时只在采信行里取 → 裸机优先（全是套装才回退套装）→
 *  最低价优先 → 同价按采集日期较新优先 → 同日期按行ID 较小优先。 */
export function pickWeekRow(rows: TableRow[], ctx?: PickWeekContext): TableRow | null {
  const valid: { row: TableRow; price: number }[] = [];
  for (const r of rows) {
    const p = num(r['平台成交价']);
    if (p == null || p <= 0) continue;
    if (isImplausiblyLowTableRow(r, p, ctx)) continue;
    valid.push({ row: r, price: p });
  }
  if (!valid.length) return null;
  const trusted = valid.filter((x) => isTrusted(x.row));
  const pool = trusted.length ? trusted : valid;
  const main = pool.filter((x) => !isBundle(x.row));
  const cand = main.length ? main : pool;
  let best = cand[0];
  for (let i = 1; i < cand.length; i += 1) {
    const cur = cand[i];
    if (isBetterCandidateRow(cur.price, cur.row['采集日期'], cur.row['行ID'], best.price, best.row['采集日期'], best.row['行ID'])) {
      best = cur;
    }
  }
  return best.row;
}

/** 同平台每周价格序列（按周升序；只含有价周；每周取哪一行见 pickWeekRow） */
export function weeklySeriesOf(rows: TableRow[], platform: string): WeekPrice[] {
  const med = medianLocalOfRows(rows);
  const byWeek = new Map<string, TableRow[]>();
  for (const r of rows) {
    if ((r['平台'] ?? '') !== platform || num(r['平台成交价']) == null) continue;
    const w = r['周'] ?? '';
    byWeek.set(w, [...(byWeek.get(w) ?? []), r]);
  }
  const out: WeekPrice[] = [];
  for (const [week, list] of byWeek.entries()) {
    const picked = pickWeekRow(list, { medianDealLocal: med });
    const p = picked ? num(picked['平台成交价']) : null;
    if (p != null) out.push({ week, price: p });
  }
  return out.sort((a, b) => (a.week < b.week ? -1 : a.week > b.week ? 1 : 0));
}

/** 环比参考：截至 week 的最近 limit 个有价周，环比相对上一条有价周（%） */
export function momSeriesOf(
  rows: TableRow[],
  platform: string,
  week: string,
  limit = 8,
): { week: string; price: number; mom: number | null }[] {
  const priced = weeklySeriesOf(rows, platform).filter((x): x is { week: string; price: number } => x.price != null);
  const upto = priced.filter((x) => x.week <= week);
  const tail = upto.slice(Math.max(0, upto.length - limit));
  return tail.map((x, i) => {
    const prev = i > 0 ? tail[i - 1].price : null;
    const mom = prev != null && prev > 0 ? Math.round(((x.price - prev) / prev) * 1000) / 10 : null;
    return { week: x.week, price: x.price, mom };
  });
}

/** 环比参考的窗口（2026-12-04 审计 C-24）：环比问题挂在 a / b 两行上，key 的最后一项是「a→b」。
 *  此前窗口一律「截至本行所在周」，展开 a 行时表格停在 a，被标记的 a→b 那次跳变看不到。
 *  现在 upto 取「本行所在周」与「本行所挂环比问题的后一周」里较晚的那个，并把被标记的跳变对一并返回给界面高亮。 */
export function momWindowOf(
  issues: { kind: string; key: string[]; rowIds: string[] }[],
  rowId: string,
  week: string,
): { upto: string; jumps: { from: string; to: string }[] } {
  let upto = week;
  const jumps: { from: string; to: string }[] = [];
  for (const i of issues) {
    if (i.kind !== 'mom' || !i.rowIds.includes(rowId)) continue;
    const [from, to] = (i.key[i.key.length - 1] ?? '').split('→');
    if (!from || !to) continue;
    jumps.push({ from, to });
    if (to > upto) upto = to;
  }
  return { upto, jumps };
}

/** 当周该产品其它平台价（同产品键、异平台；每平台一行，取法见 pickWeekRow） */
export function otherPlatformsAtWeek(rows: TableRow[], week: string, exceptPlatform: string): { platform: string; price: number | null }[] {
  const med = medianLocalOfRows(rows);
  const byPlatform = new Map<string, TableRow[]>();
  for (const r of rows) {
    if ((r['周'] ?? '') !== week || num(r['平台成交价']) == null) continue;
    const pf = r['平台'] ?? '';
    if (pf === exceptPlatform) continue;
    byPlatform.set(pf, [...(byPlatform.get(pf) ?? []), r]);
  }
  const out: { platform: string; price: number | null }[] = [];
  for (const [platform, list] of byPlatform.entries()) {
    const picked = pickWeekRow(list, { medianDealLocal: med });
    const p = picked ? num(picked['平台成交价']) : null;
    if (p != null) out.push({ platform, price: p });
  }
  return out.sort((a, b) => (a.platform < b.platform ? -1 : 1));
}

export interface PriceStats {
  min: number;
  p25: number;
  median: number;
  p75: number;
  max: number;
}

/** 价格分布（线性插值分位） */
export function priceStatsOf(prices: number[]): PriceStats | null {
  if (!prices.length) return null;
  const s = [...prices].sort((a, b) => a - b);
  const at = (q: number): number => {
    const pos = (s.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  };
  return { min: s[0], p25: at(0.25), median: at(0.5), p75: at(0.75), max: s[s.length - 1] };
}

/** 本行价格在序列中的位置（0–100 百分位；无从比较 = null） */
export function percentileRank(prices: number[], v: number): number | null {
  if (!prices.length) return null;
  const s = [...prices].sort((a, b) => a - b);
  let below = 0;
  let equal = 0;
  for (const p of s) {
    if (p < v) below += 1;
    else if (p === v) equal += 1;
  }
  return Math.round(((below + equal / 2) / s.length) * 1000) / 10;
}

/** 缺周参考：该平台有价周序列上叠日历周（dimTime），标出缺口；context = 缺口两侧各带几周 */
export function gapCalendarOf(
  rows: TableRow[],
  platform: string,
  week: string,
  dimWeeks: readonly string[],
): { week: string; price: number | null; priced: boolean }[] {
  const series = weeklySeriesOf(rows, platform);
  const priceOf = new Map(series.map((x) => [x.week, x.price]));
  const idx = dimWeeks.indexOf(week);
  if (idx < 0) return series.map((x) => ({ week: x.week, price: x.price, priced: true }));
  const window = dimWeeks.slice(Math.max(0, idx - 6), Math.min(dimWeeks.length, idx + 1 + 6));
  return window.map((w) => ({ week: w, price: priceOf.get(w) ?? null, priced: priceOf.has(w) }));
}

/** 划线价比例参考：截至 week 的近 limit 周（周 / 折后价 / RRP / 折扣率% = 折后 ÷ RRP） */
export function rrpSeriesOf(
  rows: TableRow[],
  platform: string,
  week: string,
  limit = 8,
): { week: string; price: number | null; rrp: number | null; discount: number | null }[] {
  const med = medianLocalOfRows(rows);
  const byWeek = new Map<string, TableRow[]>();
  for (const r of rows) {
    if ((r['平台'] ?? '') !== platform) continue;
    const w = r['周'] ?? '';
    if (w > week) continue;
    byWeek.set(w, [...(byWeek.get(w) ?? []), r]);
  }
  return [...byWeek.entries()]
    .map(([w, list]) => {
      // 折后价取选中的那一行（采信优先 → 非套装优先 → 最低）；该行没填划线价时退回同周其它行里最高的划线价
      const pick = pickWeekRow(list, { medianDealLocal: med });
      const price = pick ? num(pick['平台成交价']) : null;
      let rrp = pick ? num(pick['平台划线价']) : null;
      if (rrp == null) {
        for (const x of list) {
          const v = num(x['平台划线价']);
          if (v != null && (rrp == null || v > rrp)) rrp = v;
        }
      }
      return {
        week: w,
        price,
        rrp,
        discount: price != null && rrp != null && rrp > 0 ? Math.round((price / rrp) * 1000) / 10 : null,
      };
    })
    .sort((a, b) => (a.week < b.week ? -1 : 1))
    .slice(Math.max(0, [...byWeek.keys()].length - limit));
}

/** 该产品全部有价周（单周类参考；同平台每周最低价） */
export function pricedWeeksOf(rows: TableRow[], platform: string): WeekPrice[] {
  return weeklySeriesOf(rows, platform);
}

/** 同周全平台对比（跨平台偏离参考；每平台取哪一行见 pickWeekRow + 相对当周中位偏离%） */
export function allPlatformsAtWeek(
  rows: TableRow[],
  week: string,
): { platform: string; price: number; diffPct: number | null; median: number | null }[] {
  const medAll = medianLocalOfRows(rows);
  const byPf = new Map<string, TableRow[]>();
  for (const r of rows) {
    if ((r['周'] ?? '') !== week) continue;
    const pf = r['平台'] ?? '';
    if (!pf || num(r['平台成交价']) == null) continue;
    byPf.set(pf, [...(byPf.get(pf) ?? []), r]);
  }
  const picked: { platform: string; price: number }[] = [];
  for (const [pf, list] of byPf) {
    const pick = pickWeekRow(list, { medianDealLocal: medAll });
    if (pick) picked.push({ platform: pf, price: num(pick['平台成交价'])! });
  }
  picked.sort((a, b) => a.price - b.price);
  const stats = priceStatsOf(picked.map((x) => x.price));
  const med = stats?.median ?? null;
  return picked.map((x) => ({
    platform: x.platform,
    price: x.price,
    median: med,
    diffPct: med && med > 0 ? Math.round(((x.price - med) / med) * 1000) / 10 : null,
  }));
}

/** 候选组展示排序（REQ-03）：(采集日期, 颜色, 店铺, 版本说明, 行ID)，不依赖「版本」列 */
export function sortCandidateRows(rows: readonly TableRow[]): TableRow[] {
  const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return [...rows].sort((a, b) => {
    const c1 = cmpStr((a['采集日期'] ?? '').trim(), (b['采集日期'] ?? '').trim());
    if (c1 !== 0) return c1;
    const c2 = cmpStr((a['颜色'] ?? '').trim(), (b['颜色'] ?? '').trim());
    if (c2 !== 0) return c2;
    const c3 = cmpStr((a['店铺'] ?? '').trim(), (b['店铺'] ?? '').trim());
    if (c3 !== 0) return c3;
    const c4 = cmpStr((a['版本说明'] ?? '').trim(), (b['版本说明'] ?? '').trim());
    if (c4 !== 0) return c4;
    const [ak0, ak1, ak2] = rowIdSortKey(a['行ID']);
    const [bk0, bk1, bk2] = rowIdSortKey(b['行ID']);
    return ak0 - bk0 || ak1 - bk1 || cmpStr(ak2, bk2);
  });
}

export interface CandidateComparisonItem {
  row: TableRow;
  ordinal: number;
  rowId: string;
  color: string;
  store: string;
  crawledAt: string;
  version: string;
  note: string;
  trusted: boolean;
  bundle: boolean;
  price: number | null;
  rrp: number | null;
  url: string;
  screenshot: string;
  isPicked: boolean;
  isImplausiblyLow: boolean;
  diffFromPickedPct: number | null;
}

/** 同周同平台全部候选（候选弹层与异常展开面板共用）：按业务序排号，标出当前取价候选、超低脏价剔除与相对取价候选价差% */
export function candidatesAtWeek(
  rows: TableRow[],
  platform: string,
  week: string,
  ctx?: PickWeekContext,
): CandidateComparisonItem[] {
  const group = sortCandidateRows(
    rows.filter((r) => (r['平台'] ?? '') === platform && (r['周'] ?? '') === week),
  );
  const effCtx: PickWeekContext = {
    medianDealLocal: ctx?.medianDealLocal ?? medianLocalOfRows(rows),
    refPriceUsd: ctx?.refPriceUsd,
  };
  const picked = pickWeekRow(group, effCtx);
  const pickedId = picked?.['行ID'] ?? null;
  const pickedPrice = picked ? num(picked['平台成交价']) : null;
  return group.map((r, idx) => {
    const price = num(r['平台成交价']);
    const isPicked = picked != null && (pickedId ? r['行ID'] === pickedId : r === picked);
    const isImplausiblyLow = price != null && isImplausiblyLowTableRow(r, price, effCtx);
    const diffFromPickedPct =
      price != null && pickedPrice != null && pickedPrice > 0
        ? Math.round(((price - pickedPrice) / pickedPrice) * 1000) / 10
        : null;
    return {
      row: r,
      ordinal: idx + 1,
      rowId: r['行ID'] ?? '',
      color: (r['颜色'] ?? '').trim(),
      store: (r['店铺'] ?? '').trim(),
      crawledAt: (r['采集日期'] ?? '').trim(),
      version: (r['版本'] ?? '').trim() || '1',
      note: (r['版本说明'] ?? '').trim(),
      trusted: isTrusted(r),
      bundle: isBundle(r),
      price,
      rrp: num(r['平台划线价']),
      url: (r['链接'] ?? '').trim(),
      screenshot: (r['截图'] ?? '').trim(),
      isPicked,
      isImplausiblyLow,
      diffFromPickedPct,
    };
  });
}

/** 同周同平台全部版本（兼容旧调用与单测；按价升序 + 相对最低%） */
export function versionsAtWeek(
  rows: TableRow[],
  platform: string,
  week: string,
): { rowId: string; version: string; note: string; trusted: boolean; price: number; diffFromMinPct: number | null }[] {
  const list = rows
    .filter((r) => (r['平台'] ?? '') === platform && (r['周'] ?? '') === week && num(r['平台成交价']) != null)
    .map((r) => ({
      rowId: r['行ID'] ?? '',
      version: (r['版本'] ?? '').trim() || '1',
      note: (r['版本说明'] ?? '').trim(),
      trusted: (r['采信'] ?? '').trim() === '是',
      price: num(r['平台成交价'])!,
    }))
    .sort((a, b) => a.price - b.price);
  const lo = list[0]?.price ?? null;
  return list.map((x) => ({
    ...x,
    diffFromMinPct: lo && lo > 0 ? Math.round(((x.price - lo) / lo) * 1000) / 10 : null,
  }));
}
