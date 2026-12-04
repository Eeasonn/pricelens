// ============================================================
// 价格明细 · 异常参考（第六轮⑤，纯函数可单测）：
// 针对不同异常类型给到决策参考——环比异常 = 最近 8 周价格 + 环比%；极值 = 窗口价格分布
// （最低 / 25% / 中位 / 75% / 最高 + 本行位置）+ 同周其它平台价；缺周 = 缺口前后的日历周序列；
// 划线价比例 = 近几周 RRP / 折后价 / 折扣率；单周 = 该产品全部有价周。
// 口径：同一 平台 × 周 有多版本行时取哪一行，与主图取价同规则（pickWeekRow，待办 61）——有「采信」行
// 只在采信行里取最低，没有采信行取最低，套装行只在没有非套装行时兜底；周 = 2026W48 形态。
// ============================================================
import type { TableRow } from '../../data/adminApi';

export interface WeekPrice {
  week: string;
  price: number | null;
}

const num = (v: string | undefined): number | null => {
  const n = Number(v);
  return v != null && v.trim() !== '' && Number.isFinite(n) ? n : null;
};

const isTrusted = (r: TableRow): boolean => (r['采信'] ?? '').trim() === '是';
const isBundle = (r: TableRow): boolean => (r['是否套装'] ?? '').trim() === '是';

/** 同一 周 × 平台 的多版本行取哪一行——与主图取价同规则（dataModel/aggregate.minPriceOfRows）：
 *  有「采信」行时只在采信行里取最低；没有采信行取最低；套装行只在没有非套装行时兜底。
 *  （2026-12-04 审计 C-13：此前一律取全量最低，采信了较高价的版本之后，参考数据仍按没采信的低价算） */
export function pickWeekRow(rows: TableRow[]): TableRow | null {
  const priced = rows.filter((r) => num(r['平台成交价']) != null);
  if (!priced.length) return null;
  const trusted = priced.filter(isTrusted);
  const pool = trusted.length ? trusted : priced;
  const main = pool.filter((r) => !isBundle(r));
  const cand = main.length ? main : pool;
  let best = cand[0];
  for (const r of cand) if (num(r['平台成交价'])! < num(best['平台成交价'])!) best = r;
  return best;
}

/** 同平台每周价格序列（按周升序；只含有价周；每周取哪一行见 pickWeekRow） */
export function weeklySeriesOf(rows: TableRow[], platform: string): WeekPrice[] {
  const byWeek = new Map<string, TableRow[]>();
  for (const r of rows) {
    if ((r['平台'] ?? '') !== platform || num(r['平台成交价']) == null) continue;
    const w = r['周'] ?? '';
    byWeek.set(w, [...(byWeek.get(w) ?? []), r]);
  }
  return [...byWeek.entries()]
    .map(([week, list]) => ({ week, price: num(pickWeekRow(list)!['平台成交价'])! }))
    .sort((a, b) => (a.week < b.week ? -1 : a.week > b.week ? 1 : 0));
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
  const byPlatform = new Map<string, TableRow[]>();
  for (const r of rows) {
    if ((r['周'] ?? '') !== week || num(r['平台成交价']) == null) continue;
    const pf = r['平台'] ?? '';
    if (pf === exceptPlatform) continue;
    byPlatform.set(pf, [...(byPlatform.get(pf) ?? []), r]);
  }
  return [...byPlatform.entries()]
    .map(([platform, list]) => ({ platform, price: num(pickWeekRow(list)!['平台成交价'])! }))
    .sort((a, b) => (a.platform < b.platform ? -1 : 1));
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
      const pick = pickWeekRow(list);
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
  const byPf = new Map<string, TableRow[]>();
  for (const r of rows) {
    if ((r['周'] ?? '') !== week) continue;
    const pf = r['平台'] ?? '';
    if (!pf || num(r['平台成交价']) == null) continue;
    byPf.set(pf, [...(byPf.get(pf) ?? []), r]);
  }
  const picked: { platform: string; price: number }[] = [];
  for (const [pf, list] of byPf) {
    const pick = pickWeekRow(list);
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

/** 同周同平台全部版本（同周版本价差参考；按价升序 + 相对最低版本%） */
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
