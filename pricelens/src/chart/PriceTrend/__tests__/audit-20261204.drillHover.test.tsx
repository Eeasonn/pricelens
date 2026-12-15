// ============================================================
// 2026-12-04 审计修复 A-08（2026-12-14 更新：月/季点击下钻功能已彻底移除，
// DrillModal 已下线；保留 Chart 的 tipZIndex 高层级覆盖能力回归测试，并锁测月/季单击不下钻）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    setTimeout(() => this.cb([{ target: el, contentRect: { width: 760 } } as ResizeObserverEntry], this as unknown as ResizeObserver), 0);
  }
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ROStub;
}

const series: Series = {
  key: 'own-huawei-pura-90s-pro-max__12+256gb',
  isOwn: true,
  brand: 'HUAWEI',
  label: 'HUAWEI Pura 90s Pro Max 12+256GB',
  skuIds: ['s-own'],
  color: '#c7000b',
  points: [1000, 990, 980, 970].map((p, i) => ({
    bucketId: `2026${String(9 + i).padStart(2, '0')}`,
    xLabel: `2026-${String(9 + i).padStart(2, '0')}`,
    anchorDate: `2026-${String(9 + i).padStart(2, '0')}-01`,
    rrp: p + 100,
    price: p,
    missing: false,
    offer: null,
    url: '',
    shopName: null,
  })),
  platform: null,
  channelBadge: null,
};

afterEach(cleanup);

describe('A-08 · 悬停浮卡层级（tipZIndex）与月/季点击不下钻', () => {
  it('Chart 传入 tipZIndex=1010 时浮卡挂在 document.body 且层级高于 Modal（1000）；月粒度单击不弹下钻框', async () => {
    const { container } = render(
      <Chart
        series={[series]}
        granularity="month"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        gridLeft={60}
        gridTop={36}
        tipZIndex={1010}
      />,
    );
    await waitFor(() => {
      fireEvent.mouseMove(container.firstElementChild as Element, { clientX: 400, clientY: 150 });
      const card = screen.queryByText('月环比');
      if (!card) throw new Error('hover card not shown yet');
    });
    const stack = screen.getByTestId('tip-stack');
    expect(Number(stack.style.zIndex)).toBeGreaterThan(1000);
    expect(document.body.contains(stack)).toBe(true);

    // 月粒度单击不产生 pointer 下钻光标、不弹出任何 Modal
    expect((container.firstElementChild as HTMLElement).style.cursor).not.toBe('pointer');
    fireEvent.click(container.firstElementChild as Element, { clientX: 400, clientY: 150 });
    expect(document.querySelector('.ant-modal-wrap')).toBeNull();
  });
});
