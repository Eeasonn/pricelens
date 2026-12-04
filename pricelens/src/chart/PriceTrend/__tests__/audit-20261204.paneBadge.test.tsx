// @vitest-environment jsdom
// 2026-12-04 审计修复 A-09：销量图层标题的口径徽标与量带同源——真实与模拟并存（mixed）时写「混合」，
// 此前标题把 mixed 并进「模拟」（同一屏里量带写「混合」、标题写「模拟」）。纯 PSI 口径写「PSI」。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { waitForGeom } from './chartTestUtils';
import Chart from '../Chart';
import type { Series } from '../../../dataModel/types';
import type { SalesSource } from '../../../dataModel/volume';

const src = vi.hoisted(() => ({ source: 'mixed' as SalesSource }));
vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));
vi.mock('../../../dataModel/volume', async (orig) => {
  const actual = await orig<typeof import('../../../dataModel/volume')>();
  return { ...actual, salesSourceOf: () => src.source, salesSourceBadge: (s: SalesSource = src.source) => actual.salesSourceBadge(s) };
});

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

const OWN = 'OWN__12GB';
const series: Series[] = [{
  key: OWN, isOwn: true, brand: 'HUAWEI', label: 'HUAWEI Mate 70 12GB', skuIds: ['sku-1'], color: '#c7000b',
  points: [1000, 990, 980, 970, 960].map((p, i) => ({ bucketId: `2026${20 + i}`, xLabel: '05-06', anchorDate: '2026-05-06', rrp: p + 100, price: p, missing: false, offer: null, url: '', shopName: null })),
  platform: null, channelBadge: null,
}];
const props = {
  series, granularity: 'week' as const, currency: 'usd' as const, priceTypes: { discounted: true, rrp: false },
  gridLeft: 60, gridTop: 36, showXLabels: true, tipMode: 'wow' as const, volumeOn: true,
  volumes: [5200, 4800, null, 6100, 3900], volumeMode: 'bar' as const, volumeColor: '#c7000b', volumeHeight: 120,
  volumeOwner: { key: OWN, brand: 'HUAWEI', text: 'Mate 70 12GB' }, nameZoneWidth: 120, paneLabels: true,
};

afterEach(cleanup);

describe('A-09 · 销量图层标题的口径徽标', () => {
  it('混合口径写「混合」；纯模拟写「模拟」；PSI 真实写「PSI」', async () => {
    const read = async (): Promise<string> => {
      const { container } = render(<Chart {...props} /> as ReactElement);
      await waitForGeom(container);
      const text = document.querySelector('[data-testid="pane-label-volume"]')?.textContent ?? '';
      cleanup();
      return text;
    };
    src.source = 'mixed';
    expect(await read()).toBe('销量台混合');
    src.source = 'simulated';
    expect(await read()).toBe('销量台模拟');
    src.source = 'psi-weekly';
    expect(await read()).toBe('销量台PSI');
  });
});
