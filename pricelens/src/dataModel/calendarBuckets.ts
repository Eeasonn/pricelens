// ============================================================
// 日历桶枚举（2026-11-29 审计修复 P1-1）：月（YYYYMM）/ 季（YYYYQn）桶 id 按日历
// 连续枚举——只看起止桶，不看 dimTime 里有没有该月 / 季的周行。
// 取数层（aggregate.buildMonthlySeries 出点）与图表层（helpers.enumerateBuckets 出
// 桶）一律走这里：两侧同源才能保证「序列点与时间桶同长同序」，看板 / 分列 / 宽表 /
// 量价页按 points[i] ↔ buckets[i] 下标切片才不错位。ZA 运营商小册子月度事实覆盖
// 202601–202610，周维表却只从 202605（W19）起——此前两侧各算各的，序列 11 个点对
// 7 个桶，南非全部页面月份错读 4 个月。
// 零依赖叶子模块：取数层与图表层都可安全引用（不经由 aggregate，避免环）。
// ============================================================

/**
 * startBucket..endBucket 之间的全部月 / 季桶 id，升序、跨年连续。
 * 入参非法（月号不在 1–12、季号不在 1–4、起点晚于终点）→ []。
 */
export function calendarBucketIdsBetween(g: 'month' | 'quarter', startBucket: string, endBucket: string): string[] {
  const perYear = g === 'month' ? 12 : 4;
  const absoluteOf = (id: string): number | null => {
    if (g === 'quarter') {
      const m = /^(\d{4})Q([1-4])$/.exec(id);
      return m ? Number(m[1]) * perYear + Number(m[2]) - 1 : null;
    }
    const year = Number(id.slice(0, 4));
    const month = Number(id.slice(4, 6));
    if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;
    return year * perYear + month - 1;
  };
  const start = absoluteOf(startBucket);
  const end = absoluteOf(endBucket);
  if (start == null || end == null || start > end) return [];
  return Array.from({ length: end - start + 1 }, (_, index) => {
    const absolute = start + index;
    const year = Math.floor(absolute / perYear);
    const n = (absolute % perYear) + 1;
    return g === 'month' ? `${year}${String(n).padStart(2, '0')}` : `${year}Q${n}`;
  });
}
