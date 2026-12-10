// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fixHrefOf, fixWeekParams } from '../fixMode';
import { dimProduct, dimTime } from '../../../data';
import { readDeepLink } from '../../../pages/admin/PriceDetailPage';

// 纠错模式：价格点 → 管理台价格明细深链；月 / 季粒度一桶 = 多个周，按时间表换成周区间
describe('fixWeekParams', () => {
  it('周粒度：2026Wxx 自己', () => {
    expect(fixWeekParams('202644', 'week')).toEqual({ week: '2026W44', weekFrom: '2026W44', weekTo: '2026W44' });
  });
  it('月 / 季粒度：这一桶覆盖的周区间（按 dimTime）', () => {
    const month = dimTime[dimTime.length - 1].month_id;
    const weeks = dimTime.filter((t) => t.month_id === month).map((t) => t.week_id).sort();
    const m = fixWeekParams(month, 'month');
    expect(m.week).toBeUndefined();
    expect(m.weekFrom).toBe(`${weeks[0].slice(0, 4)}W${weeks[0].slice(4)}`);
    expect(m.weekTo).toBe(`${weeks[weeks.length - 1].slice(0, 4)}W${weeks[weeks.length - 1].slice(4)}`);
    const quarter = dimTime[dimTime.length - 1].quarter_id;
    const q = fixWeekParams(quarter, 'quarter');
    expect(q.weekFrom).toMatch(/^2026W\d\d$/);
    expect(q.weekTo! >= q.weekFrom!).toBe(true);
  });
  it('查不到的桶 = 空对象；空串 = 空对象', () => {
    expect(fixWeekParams('209913', 'month')).toEqual({});
    expect(fixWeekParams('', 'week')).toEqual({});
  });
});

describe('fixHrefOf', () => {
  it('带国家 / 产业中文 / 品牌 / 型号原文 + 时间；周粒度同时带 week 与周区间', () => {
    const p = dimProduct.find((x) => x.is_own && x.industry === 'phone')!;
    const href = fixHrefOf({ skuId: p.sku_id, bucketId: '202644' }, 'RU', 'week');
    const q = new URLSearchParams(href.slice(1));
    expect(Object.fromEntries(q)).toEqual({ p: 'config', s: 'price', view: 'table', cc: 'RU', industry: '手机', brand: p.brand, model: p.model_name, week: '2026W44', weekFrom: '2026W44', weekTo: '2026W44' });
  });
  it('月粒度：不带 week、带周区间', () => {
    const month = dimTime[0].month_id;
    const q = new URLSearchParams(fixHrefOf({ bucketId: month }, 'RU', 'month').slice(1));
    expect(q.has('week')).toBe(false);
    expect(q.get('weekFrom')).toMatch(/^2026W\d\d$/);
    expect(q.get('weekTo')).toMatch(/^2026W\d\d$/);
  });
});

describe('管理台深链读 weekFrom / weekTo', () => {
  it('只带 week = 单周；带 weekFrom / weekTo = 周区间；两者都无 = 不预设周', () => {
    expect(readDeepLink('?p=config&s=price&week=2026W44').filters).toMatchObject({ weekFrom: '2026W44', weekTo: '2026W44' });
    expect(readDeepLink('?weekFrom=2026W44&weekTo=2026W47').filters).toMatchObject({ weekFrom: '2026W44', weekTo: '2026W47' });
    expect(readDeepLink('?cc=RU').filters).toEqual({ 国家编码: 'RU', 产业: undefined, 品牌: undefined, 型号: undefined, weekFrom: undefined, weekTo: undefined });
  });
});
