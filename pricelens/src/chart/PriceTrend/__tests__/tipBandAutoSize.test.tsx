// ============================================================
// 列顶悬停卡高度自适应（2026-12-04 Eason「上面这个卡片的高度要自适应，可以再小一点」）
// 契约：
//  · 带高 = 基础 44 + 每行 18 × 行数；行数由图表按本卡真实宽度精算（chartModel.tipBandPlanOf）：
//    数值列宽取整个查看窗口里最宽的读数（不随悬停周变），产品名可用宽 = 卡宽 − 内边距 −
//    色点 − 数值区，逐个产品量折行行数后求和——卡底不再按保守估算留白；
//  · 行数经 onTipBandRows 回传（分列布局用它下移共享 Y 轴）；
//  · 窄列折行超过行数上限（8）：按「行」截产品并在卡底提示款数，最后一行不被裁掉半截；
//  · 精算不可用时（带价差列 / 卡宽没量到）用外部 tipBandRows 兜底。
// Chart 用 echarts 桩（jsdom 无 canvas），容器宽度由 ResizeObserver 桩派发。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { waitForGeom } from './chartTestUtils';
import Chart, { tipTopBandHeightOf } from '../Chart';
import { tipBandPlanOf, TIP_BAND_MAX_ROWS } from '../chartModel';
import type { Series } from '../../../dataModel/types';

vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));

let roW = 900;
class ROStub {
  cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(el: Element): void {
    setTimeout(() => this.cb([{ target: el, contentRect: { width: roW } } as ResizeObserverEntry], this as unknown as ResizeObserver), 0);
  }
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ROStub;
}

const mk = (key: string, brand: string, label: string, price: number): Series => ({
  key,
  isOwn: brand === 'HUAWEI',
  brand,
  label,
  skuIds: [], // 不查产品树：带内名称 = 去品牌词的型号
  color: '#c7000b',
  points: Array.from({ length: 5 }, (_, i) => ({
    bucketId: `2026${40 + i}`,
    xLabel: '10-01',
    anchorDate: '2026-10-01',
    rrp: price + 100,
    price,
    missing: false,
    offer: null,
    url: '',
    shopName: null,
  })),
  platform: null,
  channelBadge: null,
});
const series = [
  mk('a', 'HUAWEI', 'HUAWEI Mate X7', 1000),
  mk('b', 'HUAWEI', 'HUAWEI Pura 90s Pro Max', 1000),
  mk('c', 'HUAWEI', 'HUAWEI Mate 80 Pro', 1000),
  mk('d', 'HUAWEI', 'HUAWEI Pura 80', 1000),
];
const opts = { currency: 'usd' as const, tipMode: 'wow' as const, priceTypes: { discounted: true, rrp: false } };
const base = {
  series,
  granularity: 'week' as const,
  currency: 'usd' as const,
  priceTypes: { discounted: true, rrp: false },
  gridLeft: 60,
  gridTop: 36,
  showXLabels: true,
  tipMode: 'wow' as const,
  nameZoneWidth: 160,
  tipBand: 'top' as const,
};

beforeEach(() => {
  roW = 900;
});
afterEach(() => {
  cleanup();
});

describe('tipBandPlanOf：按真实卡宽精算行数', () => {
  it('宽卡：产品名都放得下 = 每个产品 1 行，行数 = 产品数；名称可用宽 = 卡宽 − 描边 2 − 内边距 20 − 间距 36 − 竖线 2 − 色点 8 − 数值区', () => {
    const plan = tipBandPlanOf(series, 398, opts);
    expect(plan.lines).toEqual([1, 1, 1, 1]);
    expect(plan.rows).toBe(4);
    expect(plan.nameW).toBe(398 - 2 - 20 - 36 - 2 - 8 - (plan.rrpW + plan.priceW + plan.rateW));
    expect(plan.priceW).toBeGreaterThan(0);
    expect(plan.rrpW).toBeGreaterThanOrEqual(30);
    expect(plan.rateW).toBeGreaterThanOrEqual(52);
  });

  it('卡变窄：名称折行、行数随之增加（带高跟内容走，不再按保守估算留白）；上限 8 行', () => {
    const wide = tipBandPlanOf(series, 398, opts);
    const mid = tipBandPlanOf(series, 300, opts);
    const narrow = tipBandPlanOf(series, 260, opts);
    expect(wide.rows).toBe(4);
    expect(mid.rows).toBeGreaterThanOrEqual(wide.rows);
    expect(narrow.rows).toBeGreaterThan(wide.rows);
    expect(narrow.rows).toBeLessThanOrEqual(TIP_BAND_MAX_ROWS);
    // 数值区不随卡宽变（列宽由读数定，不随悬停周变）
    expect([narrow.rrpW, narrow.priceW, narrow.rateW]).toEqual([wide.rrpW, wide.priceW, wide.rateW]);
    expect(narrow.nameW).toBe(wide.nameW - (398 - 260));
  });

  it('数值列宽按整个查看窗口里最宽的读数定：窗口里有 6,000 这类五位数时折后价列按它放宽（悬停到三位数的周列也不收窄）', () => {
    const small = mk('s', 'HUAWEI', 'HUAWEI A', 600);
    const big: Series = { ...mk('g', 'HUAWEI', 'HUAWEI B', 600), points: mk('g', 'HUAWEI', 'HUAWEI B', 600).points.map((pt, i) => ({ ...pt, price: i === 2 ? 60000 : pt.price })) };
    const onlySmall = tipBandPlanOf([small], 500, opts);
    const withBig = tipBandPlanOf([small, big], 500, opts);
    expect(withBig.priceW).toBeGreaterThan(onlySmall.priceW);
    // 卡宽不变：数值区放宽多少，名称可用宽就收窄多少
    const zone = (p: { rrpW: number; priceW: number; rateW: number }): number => p.rrpW + p.priceW + p.rateW;
    expect(zone(withBig)).toBeGreaterThan(zone(onlySmall));
    expect(withBig.nameW).toBe(onlySmall.nameW - (zone(withBig) - zone(onlySmall)));
  });

  it('空系列：至少 1 行', () => {
    expect(tipBandPlanOf([], 300, opts).rows).toBe(1);
  });
});

describe('Chart 列顶带：带高 = 基础高 + 每行高 × 精算行数', () => {
  it('宽卡：4 个产品各 1 行 → 带高 44 + 18×4，行数回传 4', async () => {
    const onTipBandRows = vi.fn();
    const { container } = render(<Chart {...base} onTipBandRows={onTipBandRows} /> as ReactElement);
    await waitForGeom(container);
    const plan = tipBandPlanOf(series, 900, opts);
    const band = container.querySelector('[data-testid="tip-top-band"]') as HTMLElement;
    expect(band.style.height).toBe(`${tipTopBandHeightOf(plan.rows)}px`);
    expect(plan.rows).toBe(4);
    expect(band.style.height).toBe('116px');
    expect(container.querySelectorAll('[data-testid="tip-row"]')).toHaveLength(4);
    expect(onTipBandRows).toHaveBeenLastCalledWith(4);
  });

  it('窄卡：名称折行后行数 > 产品数，带高随之增大并回传精算行数（全部产品都还在卡里）', async () => {
    roW = 300;
    const onTipBandRows = vi.fn();
    const { container } = render(<Chart {...base} onTipBandRows={onTipBandRows} /> as ReactElement);
    await waitForGeom(container);
    const plan = tipBandPlanOf(series, 300, opts);
    expect(plan.rows).toBeGreaterThan(4);
    const band = container.querySelector('[data-testid="tip-top-band"]') as HTMLElement;
    expect(band.style.height).toBe(`${tipTopBandHeightOf(plan.rows)}px`);
    expect(onTipBandRows).toHaveBeenLastCalledWith(plan.rows);
    expect(container.querySelectorAll('[data-testid="tip-row"]')).toHaveLength(4);
  });

  it('窄到超过行数上限：按折行后的行截产品并提示款数，行数回传 = 上限', async () => {
    roW = 260;
    const onTipBandRows = vi.fn();
    const { container } = render(<Chart {...base} onTipBandRows={onTipBandRows} /> as ReactElement);
    await waitForGeom(container);
    const plan = tipBandPlanOf(series, 260, opts);
    expect(plan.rows).toBe(TIP_BAND_MAX_ROWS);
    const band = container.querySelector('[data-testid="tip-top-band"]') as HTMLElement;
    expect(band.style.height).toBe(`${tipTopBandHeightOf(TIP_BAND_MAX_ROWS)}px`);
    expect(onTipBandRows).toHaveBeenLastCalledWith(TIP_BAND_MAX_ROWS);
    const kept = container.querySelectorAll('[data-testid="tip-row"]').length;
    // 留下的产品折行总数不超过上限；至少保留第一个产品
    expect(kept).toBeLessThan(4);
    expect(kept).toBeGreaterThanOrEqual(1);
    expect(plan.lines.slice(0, kept).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(TIP_BAND_MAX_ROWS);
    const card = container.querySelector('[data-testid="tip-top-card"]') as HTMLElement;
    expect(card.textContent).toContain(`+${4 - kept} 款`);
  });

  it('精算不可用时（带价差列：行数估算不含价差列宽）带高按外部 tipBandRows 兜底', async () => {
    const { container } = render(<Chart {...base} tipDiffBaseKey="a" tipBandRows={3} onTipBandRows={vi.fn()} /> as ReactElement);
    await waitForGeom(container);
    const band = container.querySelector('[data-testid="tip-top-band"]') as HTMLElement;
    expect(band.style.height).toBe(`${tipTopBandHeightOf(3)}px`);
    expect(container.querySelectorAll('[data-testid="tip-row"]').length).toBeLessThanOrEqual(3);
  });
});
