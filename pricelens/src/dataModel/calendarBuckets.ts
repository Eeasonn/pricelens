// ============================================================
// 日历桶枚举（2026-11-29 审计修复 P1-1）：月（YYYYMM）/ 季（YYYYQn）桶 id 按日历
// 连续枚举——只看起止桶，不看 dimTime 里有没有该月 / 季的周行。
// 取数层与图表层（helpers.enumerateBuckets 出桶）一律走这里：两侧同源才能保证「序列
// 点与时间桶同长同序」，看板 / 分列 / 宽表按 points[i] ↔ buckets[i] 下标切片才不错位。
// 零依赖叶子模块：取数层与图表层都可安全引用（不经由 aggregate，避免环）。
// ============================================================

/** ISO 周的周一，按 UTC 毫秒计。该周周四必须仍在目标年，年末最后一周也要能完整表示。 */
export function isoMondayMs(year: number, week: number): number | null {
  if (!Number.isInteger(year) || year < 1 || year > 9999 || !Number.isInteger(week) || week < 1 || week > 53) return null;
  const jan4 = new Date(0);
  jan4.setUTCFullYear(year, 0, 4);
  const monday = jan4.getTime() + ((week - 1) * 7 - ((jan4.getUTCDay() + 6) % 7)) * 86400000;
  if (week === 53 && new Date(monday + 3 * 86400000).getUTCFullYear() !== year) return null;
  if (year === 9999 && new Date(monday + 6 * 86400000).getUTCFullYear() > year) return null;
  return monday;
}

/** 月和季度的连续序号。六位数字在月视图代表 YYYYMM，在周视图代表 YYYYWW。 */
export function calendarIndex(g: 'month' | 'quarter', id: string): number | null {
  const m = g === 'quarter' ? /^(\d{4})Q([1-4])$/.exec(id) : /^(\d{4})(0[1-9]|1[0-2])$/.exec(id);
  return m && Number(m[1]) > 0 ? Number(m[1]) * (g === 'month' ? 12 : 4) + Number(m[2]) - 1 : null;
}

/**
 * startBucket..endBucket 之间的全部月 / 季桶 id，升序、跨年连续。
 * 入参非法（月号不在 1–12、季号不在 1–4、起点晚于终点）→ []。
 */
export function calendarBucketIdsBetween(g: 'month' | 'quarter', startBucket: string, endBucket: string): string[] {
  const perYear = g === 'month' ? 12 : 4;
  const start = calendarIndex(g, startBucket);
  const end = calendarIndex(g, endBucket);
  if (start == null || end == null || start > end) return [];
  return Array.from({ length: end - start + 1 }, (_, index) => {
    const absolute = start + index;
    const year = String(Math.floor(absolute / perYear)).padStart(4, '0');
    const n = (absolute % perYear) + 1;
    return g === 'month' ? `${year}${String(n).padStart(2, '0')}` : `${year}Q${n}`;
  });
}
