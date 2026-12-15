// ============================================================
// 2026-12-14（需求 10）：「销毛率」入口与悬停销毛迷你卡彻底移除；
// 本测试锁测 Chart 悬停主卡正常显示且不再渲染「销毛率」占位卡，
// ChartToolbar 统一设置中不再出现「销毛率」且「销量带」已更名为「销量」。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { waitForGeom } from './chartTestUtils';
import Chart from '../Chart';
import ChartToolbar from '../ChartToolbar';
import type { Series } from '../../../dataModel/types';

vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));

class ResizeObserverStub {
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
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

const pts = (prices: (number | null)[]) =>
  prices.map((p, i) => ({
    bucketId: `2026${20 + i}`,
    xLabel: '05-06',
    anchorDate: '2026-05-06',
    rrp: p != null ? p + 100 : null,
    price: p,
    missing: p == null,
    offer: null,
    url: '',
    shopName: null,
  }));

const series: Series[] = [
  {
    key: 'OWN__12GB',
    isOwn: true,
    brand: 'HUAWEI',
    label: 'HUAWEI Mate 70 12GB',
    skuIds: ['sku-1'],
    color: '#c7000b',
    points: pts([1000, 990, 980, 970, 960]),
    platform: null,
    channelBadge: null,
  },
];

function hoverColumn(container: HTMLElement, col: number, n = 5): void {
  const plotLeft = 60;
  const plotWidth = 900 - 60 - 24;
  const colW = plotWidth / n;
  fireEvent.mouseMove(container.firstElementChild as Element, { clientX: plotLeft + colW * (col + 0.5), clientY: 200 });
}

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe('需求 10：彻底移除销毛率功能并将「销量带」更名为「销量」', () => {
  it('Chart 悬停只渲染价格主卡，不再渲染「销毛率」迷你卡或「xx.x%」占位', async () => {
    const { container } = render(
      <Chart
        series={series}
        granularity="week"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        gridLeft={60}
        gridTop={36}
        tipMode="wow"
      /> as ReactElement,
    );
    await waitForGeom(container);
    hoverColumn(container, 1);
    expect(screen.getByText('周环比')).toBeTruthy();
    expect(screen.queryByText('销毛率')).toBeNull();
    expect(screen.queryByText('xx.x%')).toBeNull();
  });

  it('ChartToolbar 统一设置中只渲染「销量」（无「销量带」与「销毛率」）', async () => {
    const onVolumeOn = vi.fn();
    render(
      <ChartToolbar
        mode="unified"
        currency="usd"
        volumeOn={false}
        onVolumeOn={onVolumeOn}
        promoBandsOn={false}
        onPromoBandsOn={vi.fn()}
        offersOn={false}
        onOffersOn={vi.fn()}
        carryGapOn
        onCarryGapOn={vi.fn()}
        priceTypes={{ discounted: true, rrp: false }}
        onPriceTypeToggle={vi.fn()}
      /> as ReactElement,
    );
    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    const panel = await screen.findByTestId('chart-unified-settings');
    expect(within(panel).getByText('销量')).toBeTruthy();
    expect(within(panel).queryByText('销量带')).toBeNull();
    expect(within(panel).queryByText('销毛率')).toBeNull();
    fireEvent.click(within(panel).getByText('销量'));
    expect(onVolumeOn).toHaveBeenCalledWith(true);
  });
});
