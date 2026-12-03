// ============================================================
// 悬停小卡贴着十字交点（2026-12-04 Eason「产品小卡应该跟随鼠标十字中心位置移动，最左边的
// 图小卡可以跑到右边去」）：卡比绘图区宽、左右都放不下时，留在十字交点上往宽裕的一侧展开
//（允许溢出绘图区、盖到名称带 / 相邻卡片上）。此前这种情况一律左翻，左翻再被视口钳制
// 钉到页面左缘——产品组最左那张图的卡离十字线很远。
// 契约：
//  · 十字在绘图区左半 → 卡在十字右侧（左下角钉交点，无水平位移）；
//  · 十字在绘图区右半 → 卡在十字左侧（右下角钉交点）；
//  · 放得下的一侧优先（宽绘图区右侧优先、右缘放不下翻左），不受「宽裕侧」规则影响。
// Chart 用 echarts 桩；容器宽度由 ResizeObserver 桩派发（先量成产品组分图的窄卡）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { waitForGeom } from './chartTestUtils';
import Chart from '../Chart';
import type { Series } from '../../../dataModel/types';

vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));

/** 产品组分图单卡宽度（绘图区 200 → 406，宽 206——比悬停卡窄） */
const NARROW_W = 430;
let roW = NARROW_W;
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

const mk = (key: string, isOwn: boolean, brand: string, label: string, base: number): Series => ({
  key,
  isOwn,
  brand,
  label,
  skuIds: [`${key.toLowerCase()}-sku`],
  color: isOwn ? '#c7000b' : '#1d1d1f',
  points: Array.from({ length: 5 }, (_, i) => ({
    bucketId: `2026${40 + i}`,
    xLabel: '10-01',
    anchorDate: '2026-10-01',
    rrp: base + i + 100,
    price: base + i,
    missing: false,
    offer: null,
    url: '',
    shopName: null,
  })),
  platform: null,
  channelBadge: null,
});
const series = [mk('OWN__12GB', true, 'HUAWEI', 'HUAWEI Mate 70 12GB', 1000), mk('CMP_A__128GB', false, 'APPLE', 'APPLE iPhone 17 128GB', 1100)];
const props = {
  series,
  granularity: 'week' as const,
  currency: 'usd' as const,
  priceTypes: { discounted: true, rrp: false },
  gridLeft: 200,
  gridTop: 36,
  showXLabels: true,
  tipMode: 'wow' as const,
  nameZoneWidth: 188,
  lineShape: 'step' as const,
};
const PLOT_LEFT = 200;
const colX = (i: number): number => PLOT_LEFT + ((roW - 24 - PLOT_LEFT) / 5) * (i + 0.5);
const px = (v: string): number => Number(v.replace('px', ''));
/** 悬停卡定位 wrapper（portal 到 body，fixed + zIndex 46；left 恒 = 十字交点 x0） */
const mainCard = (): HTMLElement => screen.getByText('周环比').closest('div[style*="z-index"]') as HTMLElement;
const hover = (container: HTMLElement, x: number): void => {
  fireEvent.mouseMove(container.firstElementChild as Element, { clientX: x, clientY: 150 });
};

beforeEach(() => {
  roW = NARROW_W;
});
afterEach(cleanup);

describe('悬停小卡：窄卡里左右都放不下时往宽裕的一侧展开，钉在十字交点上', () => {
  it('十字在绘图区左半 → 卡在十字右侧（左下角钉交点，不再被钉到页面左缘）', async () => {
    const { container } = render(<Chart {...props} /> as ReactElement);
    await waitForGeom(container);
    hover(container, colX(1));
    const card = mainCard();
    expect(card.style.transform).toBe('translateY(-100%)');
    expect(px(card.style.left)).toBeCloseTo(colX(1), 0);
    // 往右展开会溢出本卡（卡宽 > 绘图区右缘到十字的距离）——允许盖到相邻卡片上
    const cardW = px(getComputedStyle(card.firstElementChild as Element).width);
    expect(cardW).toBeGreaterThan(NARROW_W - 24 - colX(1));
  });

  it('十字在绘图区右半 → 卡翻到十字左侧（右下角钉交点；溢出视口左缘时仍按视口钳制兜底）', async () => {
    const { container } = render(<Chart {...props} /> as ReactElement);
    await waitForGeom(container);
    hover(container, colX(3));
    const card = mainCard();
    expect(card.style.transform).toBe('translate(-100%, -100%)');
    // 左翻后的视觉左缘 = left − 卡宽 < 8 → 钳回 8（style.left = 8 + 卡宽，比十字交点更靠右）
    expect(px(card.style.left)).toBeGreaterThan(colX(3));
  });

  it('绘图区够宽：哪侧放得下放哪侧（右侧放得下直接右放、右缘放不下翻左），「宽裕侧」规则不介入', async () => {
    roW = 900; // jsdom 视口宽 1024：卡与十字都留在视口内，不触发左右两侧的视口钳制
    const { container } = render(<Chart {...props} /> as ReactElement);
    await waitForGeom(container);
    hover(container, colX(0));
    expect(mainCard().style.transform).toBe('translateY(-100%)');
    hover(container, colX(4));
    const card = mainCard();
    expect(card.style.transform).toBe('translate(-100%, -100%)');
    // 放得下 → 不触发视口钳制：left 就是十字交点
    expect(px(card.style.left)).toBeCloseTo(colX(4), 0);
  });
});
