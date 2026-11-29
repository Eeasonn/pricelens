// ============================================================
// 2026-11-29 审计修复 P1-5：时点摘要面板头写窗口末桶日期，行内价格却取各产品自己的最后有价点。
// buildPriceSummary 缺省从尾向前找 price != null || rrp != null，asOf = pt.xLabel；行内只渲染
// RRP / 现价 / 折扣徽章 / 来源，不显示 asOf——末周缺采的产品把 1–6 周前的价格与折扣当成
// 「时点 11-25」的读数，行内无任何标记。真机：RU · iPhone 16 Pro 1 TB，窗口 W41–W48，面板头
// 「时点 11-25」、行内 $1,856 / 0%，而明细表里该产品只有 W41、W42 有价。
// 规模：默认尾窗内约 1/4 的行 asOf 不是窗口末周。
// 契约：行内价格的时点 ≠ 面板头日期时，在该行显示「截至 MM-DD」小标；末桶有价的行不出现；
// 悬停模式（atIdx 给定）下各系列时点一致，也不出现。面板头 title 说明「各产品为最新有价时点」。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import PriceSummary from '../PriceSummary';
import PointPanel from '../PointPanel';
import { buildPriceSummary } from '../chartModel';
import type { Series, SeriesPoint } from '../../../dataModel/types';

afterEach(() => {
  cleanup();
});

const wed = (weekNo: number): string => {
  // 与 dim_time 一致：W41 的周三 = 2026-10-07，每周 +7 天；返回 MM-DD
  const d = new Date(Date.UTC(2026, 9, 7 + (weekNo - 41) * 7));
  return `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};
const pt = (weekNo: number, price: number | null): SeriesPoint => ({
  bucketId: `2026${String(weekNo).padStart(2, '0')}`, xLabel: wed(weekNo), anchorDate: `2026-${wed(weekNo)}`,
  rrp: price, price, missing: price == null, offer: null, url: '', shopName: null,
});
const series = (key: string, prices: (number | null)[], fromWeek = 41): Series => ({
  key, isOwn: !key.startsWith('cmp'), brand: key.startsWith('cmp') ? 'APPLE' : 'HUAWEI',
  label: key === 'cmp-fresh' ? 'iPhone fresh' : key === 'cmp-stale' ? 'iPhone stale' : 'Mate fresh',
  skuIds: [`${key}__x`], color: '#000', platform: null,
  points: prices.map((p, i) => pt(fromWeek + i, p)),
});

// 窗口 W41–W48：新鲜产品末周有价；过时产品只有 W41、W42 有价
const FRESH = series('cmp-fresh', [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000]);
const STALE = series('cmp-stale', [1856, 1856, null, null, null, null, null, null]);
const POINT_DATE = '11-25';   // = bucketLatestWeekLabel('week', '202648')

describe('P1-5 · 时点摘要行内时点', () => {
  it('buildPriceSummary：过时产品的 asOf 是它自己最后的有价周（数据层口径不变）', () => {
    const [fresh, stale] = buildPriceSummary([FRESH, STALE]);
    expect(fresh.asOf).toBe('11-25');
    expect(stale.asOf).toBe('10-14');
    expect(stale.price).toBe(1856);
  });

  it('默认态：过时行出现「截至 10-14」，新鲜行不出现', () => {
    render(<PriceSummary items={buildPriceSummary([FRESH, STALE])} currency="usd" granularity="week" pointDate={POINT_DATE} stack />);
    expect(screen.getByText('截至 10-14')).toBeTruthy();
    expect(screen.queryByText('截至 11-25')).toBeNull();
    expect(screen.getAllByText(/^截至 /)).toHaveLength(1);
  });

  it('悬停模式（atIdx 给定）：各系列时点一致，任何行都不出现小标', () => {
    render(<PriceSummary items={buildPriceSummary([FRESH, STALE], 1)} currency="usd" granularity="week" pointDate="10-14" stack />);
    expect(screen.queryByText(/^截至 /)).toBeNull();
  });

  it('面板头的 title 说明「各产品为最新有价时点」', () => {
    render(<PriceSummary items={buildPriceSummary([FRESH, STALE])} currency="usd" granularity="week" pointDate={POINT_DATE} stack />);
    const titled = screen.getAllByText(/^时点 /);
    expect(titled.length).toBeGreaterThan(0);
    for (const el of titled) expect(el.getAttribute('title')).toContain('最新有价时点');
  });
});

describe('P1-5 · 真实入口：图右侧时点面板（PointPanel，审计复现路径）', () => {
  it('窗口 W41–W48：面板头「时点 11-25」，过时行带「截至 10-14」，新鲜行不带；多卡分组同样生效', () => {
    const items = buildPriceSummary([FRESH, STALE]);
    const { container } = render(
      <PointPanel
        open
        onCollapse={(): void => undefined}
        items={items}
        currency="usd"
        granularity="week"
        pointDate={POINT_DATE}
      />,
    );
    const head = screen.getByText(/^时点 11-25/);
    expect(head.getAttribute('title')).toContain('最新有价时点');
    expect(screen.getByText('截至 10-14')).toBeTruthy();
    expect(screen.queryByText('截至 11-25')).toBeNull();
    expect(container.querySelectorAll('[title^="该产品在查看窗口的最后一周没有价格"]')).toHaveLength(1);

    cleanup();
    render(
      <PointPanel
        open
        onCollapse={(): void => undefined}
        items={items}
        currency="usd"
        granularity="week"
        pointDate={POINT_DATE}
        groups={[
          { ordinal: 0, mainKey: 'cmp-fresh', items: [items[0]] },
          { ordinal: 1, mainKey: null, items: [items[1]] },
        ]}
      />,
    );
    expect(screen.getByText('截至 10-14')).toBeTruthy();
    expect(screen.queryByText('截至 11-25')).toBeNull();
  });

  it('收起态不渲染', () => {
    const { container } = render(
      <PointPanel open={false} onCollapse={(): void => undefined} items={buildPriceSummary([FRESH, STALE])} currency="usd" granularity="week" pointDate={POINT_DATE} />,
    );
    expect(container.textContent).toBe('');
  });
});
