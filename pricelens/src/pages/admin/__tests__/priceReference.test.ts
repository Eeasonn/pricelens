// ============================================================
// 价格明细 · 异常参考纯函数回归（第六轮⑤④）：环比（最近 8 周 + 环比%）、
// 极值（价格分布 + 本行位置）、同周其它平台价、缺周日历、划线价比例、全部有价周。
// 口径：同 周 × 平台 多版本行取最低成交价。
// ============================================================
import { describe, expect, it } from 'vitest';
import {
  gapCalendarOf, momSeriesOf, otherPlatformsAtWeek, percentileRank, priceStatsOf, pricedWeeksOf, rrpSeriesOf, weeklySeriesOf,
} from '../priceReference';
import type { TableRow } from '../../../data/adminApi';

const row = (week: string, platform: string, price: string, rrp = ''): TableRow => ({
  周: week,
  平台: platform,
  平台成交价: price,
  平台划线价: rrp,
});

const ROWS: TableRow[] = [
  row('2026W44', 'OZON', '60000'),
  row('2026W45', 'OZON', '61000', '70000'),
  row('2026W46', 'OZON', '62000'),
  row('2026W47', 'OZON', '61450'),
  row('2026W48', 'OZON', '69990', '71000'),
  row('2026W48', 'OZON', '69500'), // 同周同平台另一版本：取最低 69500
  row('2026W48', 'DNS', '71990'),
  row('2026W47', 'DNS', '70000'),
];

describe('priceReference', () => {
  it('weeklySeriesOf：同周多版本取最低价、按周升序', () => {
    const s = weeklySeriesOf(ROWS, 'OZON');
    expect(s.map((x) => x.week)).toEqual(['2026W44', '2026W45', '2026W46', '2026W47', '2026W48']);
    expect(s[4].price).toBe(69500);
  });

  it('momSeriesOf：截至目标周的最近 N 周 + 环比相对上一有价周', () => {
    const s = momSeriesOf(ROWS, 'OZON', '2026W48', 3);
    expect(s.map((x) => x.week)).toEqual(['2026W46', '2026W47', '2026W48']);
    expect(s[1].mom).toBeCloseTo(-0.9, 1); // 62000 → 61450 ≈ -0.9%
    expect(s[2].mom).toBeCloseTo(13.1, 1); // 61450 → 69500（同周多版本取最低）≈ +13.1%
    expect(momSeriesOf(ROWS, 'OZON', '2026W50').every((x) => x.week <= '2026W50')).toBe(true);
  });

  it('otherPlatformsAtWeek：当周其它平台（每平台最低）', () => {
    const others = otherPlatformsAtWeek(ROWS, '2026W48', 'OZON');
    expect(others).toEqual([{ platform: 'DNS', price: 71990 }]);
  });

  it('priceStatsOf + percentileRank：五数概括与本行位置', () => {
    const stats = priceStatsOf([60000, 61000, 62000, 61450, 69500]);
    expect(stats).toEqual({ min: 60000, p25: 61000, median: 61450, p75: 62000, max: 69500 });
    expect(percentileRank([60000, 61000, 62000, 61450, 69500], 69500)).toBe(90);
    expect(percentileRank([], 1)).toBeNull();
  });

  it('gapCalendarOf：缺口前后日历周，缺周标出', () => {
    const dimWeeks = ['2026W44', '2026W45', '2026W46', '2026W47', '2026W48'];
    const cal = gapCalendarOf(ROWS, 'OZON', '2026W45', dimWeeks);
    expect(cal.map((x) => x.week)).toEqual(dimWeeks);
    expect(cal[4].priced).toBe(true);
    // 换一个只有部分周的平台：W46 / W48 缺
    const dnsCal = gapCalendarOf(ROWS, 'DNS', '2026W48', dimWeeks);
    expect(dnsCal.find((x) => x.week === '2026W46')?.priced).toBe(false);
    expect(dnsCal.find((x) => x.week === '2026W48')?.priced).toBe(true);
  });

  it('rrpSeriesOf：折后价 / 划线价 / 折扣率（最近 limit 周）', () => {
    const s = rrpSeriesOf(ROWS, 'OZON', '2026W48', 2);
    expect(s.map((x) => x.week)).toEqual(['2026W47', '2026W48']);
    expect(s[0].price).toBe(61450);
    expect(s[0].rrp).toBeNull();
    expect(s[0].discount).toBeNull();
    expect(s[1].price).toBe(69500);
    expect(s[1].rrp).toBe(71000);
    expect(s[1].discount).toBeCloseTo(97.9, 0); // 69500 / 71000
  });

  it('pricedWeeksOf：该产品全部有价周', () => {
    expect(pricedWeeksOf(ROWS, 'OZON')).toHaveLength(5);
  });
});
