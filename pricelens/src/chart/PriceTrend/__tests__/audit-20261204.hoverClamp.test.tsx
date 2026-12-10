// ============================================================
// 2026-12-04 审计修复 A-05：悬停浮卡纵向钳在视口内（DESIGN.md：clamped inside the viewport）。
// 此前只有水平钳制——指针离视口上沿小于卡高时，卡头日期与价高的前几行被视口上沿裁掉。
// 规则：交点上方放不下 → 翻到十字下方（卡顶钉在交点下 8px）；上下都放不下 → 整卡留在视口内。
// Chart 用 echarts 桩；主卡高度用 getBoundingClientRect 桩成 300px（jsdom 量不到高度 = 不钳制）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { waitForGeom } from './chartTestUtils';
import Chart from '../Chart';
import type { Series } from '../../../dataModel/types';

vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));

class ROStub {
  cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(el: Element): void {
    setTimeout(() => this.cb([{ target: el, contentRect: { width: 900 } } as ResizeObserverEntry], this as unknown as ResizeObserver), 0);
  }
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ROStub;
}

const mk = (key: string, isOwn: boolean, brand: string, label: string, base: number): Series => ({
  key, isOwn, brand, label, skuIds: [`${key}-sku`], color: isOwn ? '#c7000b' : '#1d1d1f',
  points: Array.from({ length: 5 }, (_, i) => ({ bucketId: `2026${40 + i}`, xLabel: '10-01', anchorDate: '2026-10-01', rrp: base + i + 100, price: base + i, missing: false, offer: null, url: '', shopName: null })),
  platform: null, channelBadge: null,
});
const props = {
  series: [mk('OWN__12GB', true, 'HUAWEI', 'HUAWEI Mate 70 12GB', 1000), mk('CMP_A__128GB', false, 'APPLE', 'APPLE iPhone 17 128GB', 1100)],
  granularity: 'week' as const, currency: 'usd' as const, priceTypes: { discounted: true, rrp: false },
  gridLeft: 200, gridTop: 36, showXLabels: true, tipMode: 'wow' as const, nameZoneWidth: 188, lineShape: 'step' as const,
};
const colX = (i: number): number => 200 + ((900 - 24 - 200) / 5) * (i + 0.5);
const origRect = HTMLElement.prototype.getBoundingClientRect;
const setVh = (h: number): void => {
  Object.defineProperty(window, 'innerHeight', { value: h, configurable: true, writable: true });
};

beforeEach(() => {
  setVh(768);
  // 主卡量成 300px 高（真实高度由内容决定；这里固定值便于推算）
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const r = origRect.call(this);
    if (this.getAttribute('data-testid') === 'tip-main') return { ...r, height: 300, bottom: r.top + 300, y: r.top } as DOMRect;
    return r;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const hoverAt = async (clientY: number): Promise<HTMLElement> => {
  const { container } = render(<Chart {...props} /> as ReactElement);
  await waitForGeom(container);
  fireEvent.mouseMove(container.firstElementChild as Element, { clientX: colX(2), clientY });
  await screen.findByText('周环比');
  return screen.getByText('周环比').closest('div[style*="z-index"]') as HTMLElement;
};

describe('A-05 · 悬停浮卡纵向钳在视口内', () => {
  it('交点上方放得下：照旧右上展开（卡底钉在交点上）', async () => {
    // jsdom 里图高有限：hoverY 被钳在绘图区底缘（36 + 7×64 = 484），不取鼠标原值
    const card = await hoverAt(500);
    await waitFor(() => expect(card.getAttribute('data-testid')).toBe('tip-stack'));
    expect(card.style.top).toBe('484px');
    expect(card.style.transform).toBe('translateY(-100%)');
  });

  it('交点上方放不下（指针靠近视口上沿）：翻到十字下方，卡顶 = 交点 + 8px', async () => {
    const card = await hoverAt(50);
    await waitFor(() => expect(card.style.transform).toBe('none'));
    expect(card.style.top).toBe('58px');
    // 视口上沿内：卡顶 58 ≥ 8
    expect(parseFloat(card.style.top)).toBeGreaterThanOrEqual(8);
  });

  it('上下都放不下（视口比卡高不了多少）：整卡留在视口内', async () => {
    setVh(500);
    const card = await hoverAt(250); // 交点视口 y = 250：上方 250 − 300 < 8，下方 258 + 300 > 492
    // translateY(-100%) 下 style.top = 整叠底缘 = 8 + 300；视觉范围 [8, 308] 在视口内
    await waitFor(() => expect(card.style.top).toBe('308px'));
    expect(card.style.transform).toBe('translateY(-100%)');
    expect(parseFloat(card.style.top) - 300).toBeGreaterThanOrEqual(8);
    expect(parseFloat(card.style.top)).toBeLessThanOrEqual(500 - 8);
  });

  it('量不到卡高（jsdom 默认）时不钳制——保持原定位', async () => {
    vi.restoreAllMocks();
    const card = await hoverAt(50);
    await waitFor(() => expect(card.getAttribute('data-testid')).toBe('tip-stack'));
    expect(card.style.transform).toBe('translateY(-100%)');
    expect(card.style.top).toBe('50px');
  });
});
