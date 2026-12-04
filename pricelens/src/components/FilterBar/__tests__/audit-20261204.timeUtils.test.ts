// ============================================================
// 2026-12-04 审计修复 D-17 · timeUtils 混用 UTC 日期与本地时间字段。
// 修复前：周桶的代表日期是 UTC 零点的周三（wednesdayOfISOWeek 用 Date.UTC 构造），而 bucketIdOfDate 读的是
// 本地年月（getFullYear / getMonth）。在 UTC 负时区，UTC 零点的周三落在本地周二；这个周三恰好是月初 1 号时，
// 周 → 月的降级换算会落到上一个月。只有 dimTime 为空或区间内无行时才走这条降级分支（现网不可达）。
// 这里把 dimTime 置空走降级分支，并把进程时区切到 UTC 负时区复现。
// ============================================================
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../../data', () => ({ dimTime: [] }));

import { bucketIdOfDate, convertRangeBuckets, dateOfBucket, wednesdayOfISOWeek } from '../timeUtils';

/** 进程环境（项目没装 @types/node，不经由 `process` 全局名取） */
const nodeEnv = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;
const PREV_TZ = nodeEnv?.TZ;
/** 2026-04-01 是周三（ISO 周 202614），且是月初 1 号 */
const WEEK_OF_WED_APR_1 = '202614';
beforeAll(() => {
  if (nodeEnv) nodeEnv.TZ = 'America/Los_Angeles';
});
afterAll(() => {
  if (!nodeEnv) return;
  if (PREV_TZ == null) delete nodeEnv.TZ;
  else nodeEnv.TZ = PREV_TZ;
});
/** 运行时切换时区在本进程里生效（不生效时依赖时区的那条用例跳过，不以环境相关的结果冒充通过） */
const tzSwitched = new Date(Date.UTC(2026, 3, 1, 12)).getHours() !== 12;

describe('D-17 · 周桶代表日期用本地日期', () => {
  it('dateOfBucket / wednesdayOfISOWeek 返回的是本地零点的周三（与月 / 季分支同一口径）', () => {
    const d = dateOfBucket(WEEK_OF_WED_APR_1, 'week')!;
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2026, 3, 1]);
    expect(d.getDay()).toBe(3); // 周三
    // 修复前：UTC 零点 → 本地不是零点（UTC+8 是 08:00，UTC 负时区落在前一天）
    expect(d.getHours()).toBe(0);
    expect(d.getMinutes()).toBe(0);
    const w = wednesdayOfISOWeek(2026, 14);
    expect([w.getFullYear(), w.getMonth(), w.getDate(), w.getHours()]).toEqual([2026, 3, 1, 0]);
  });

  it.runIf(tzSwitched)('UTC 负时区：周三恰是月初 1 号时，周 → 月换算落在本月而不是上个月', () => {
    expect(bucketIdOfDate(dateOfBucket(WEEK_OF_WED_APR_1, 'week')!, 'month')).toBe('202604');
    // 修复前：UTC 零点的周三在洛杉矶是 3 月 31 日（周二）→ 换算成 202603
    expect(convertRangeBuckets(WEEK_OF_WED_APR_1, WEEK_OF_WED_APR_1, 'week', 'month')).toEqual({ start: '202604', end: '202604' });
  });

  it.runIf(tzSwitched)('UTC 负时区：周桶 → 季度同理，落在周三所在的季度', () => {
    // 2025-01-01 是周三（ISO 周 202501），也是 Q1 的第一天
    expect(convertRangeBuckets('202501', '202501', 'week', 'quarter')).toEqual({ start: '2025Q1', end: '2025Q1' });
  });
});
