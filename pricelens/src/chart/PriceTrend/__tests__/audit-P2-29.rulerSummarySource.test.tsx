// ============================================================
// 2026-11-29 审计修复 P2-29：区间量尺的读屏摘要把销量那一路写死成「销量（模拟）」。
// 导入 PSI 真实销量（或真实 / 模拟混合）后，图上量带、悬停卡、页面脚注都按 salesSourceOf()
// 标注口径，唯独读屏摘要仍说「模拟」——对读屏用户是错误的口径陈述。
// 契约：摘要里销量那一路的名称随销量口径变化（labels.volumeName，Chart 按
// salesSourceBadge() 给出：销量（PSI）/ 销量（混合）/ 销量（模拟））；未传时沿用旧文案。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { rulerLayerOf, rulerSummaryOf } from '../rangeRuler';
import { waitForGeom } from './chartTestUtils';
import Chart from '../Chart';
import type { Series } from '../../../dataModel/types';

vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));
// 销量口径桩：已导入 PSI 真实销量（内置包是模拟销量，不桩就测不到口径切换）。
// salesSourceBadge 的默认参数在原模块作用域里取 salesSourceOf，两个要一起桩才自洽
vi.mock('../../../dataModel/volume', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/volume')>();
  return { ...actual, salesSourceOf: () => 'psi-weekly', salesSourceBadge: () => 'PSI' };
});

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

// ---------------- 纯函数层 ----------------
const measure = (t: string, size: number): number => t.length * size * 0.6;
const base = {
  unitNoun: '周',
  plotLeft: 100,
  plotRight: 1100,
  colW: 40,
  formatPrice: (v: number): string => `$${Math.round(v)}`,
  measure,
};
const priceSide = (values: (number | null)[]) => ({
  kind: 'price' as const,
  values,
  valid: (v: number | null | undefined): v is number => v != null && v > 0,
  yOf: (v: number) => 400 - v / 2,
  top: 16,
  bottom: 400,
  color: '#c7000b',
});
const volSide = (values: (number | null)[]) => ({
  kind: 'volume' as const,
  values,
  valid: (v: number | null | undefined): v is number => v != null && Number.isFinite(v),
  yOf: (v: number) => 600 - v / 10,
  top: 420,
  bottom: 600,
  color: '#4c78a8',
});
const labels = (volumeName?: string) => ({
  range: 'W1 至 W3',
  bucketOf: (i: number) => `W${i}`,
  formatPrice: (v: number) => `$${Math.round(v)}`,
  unitNoun: '周',
  volumeName,
});
const model = rulerLayerOf({
  ...base,
  mode: 'extreme',
  start: 0,
  end: 2,
  sides: [priceSide([525, 678, 577]), volSide([1000, 2000, 1500])] as never,
});

describe('P2-29 · rulerSummaryOf：销量那一路的名称随口径变化', () => {
  it('PSI 真实销量 → 「销量（PSI）」，摘要里不再出现「模拟」', () => {
    const summary = rulerSummaryOf(model, labels('销量（PSI）'));
    expect(summary).toContain('销量（PSI）最高 2,000 台（W1）'); // 2026-12-04 审计 A-28：销量数值带单位
    expect(summary).not.toContain('模拟');
    expect(summary).toContain('价格最高 $678（W1）'); // 价格那一路不受影响
  });

  it('真实与模拟混合 → 「销量（混合）」', () => {
    const summary = rulerSummaryOf(model, labels('销量（混合）'));
    expect(summary).toContain('销量（混合）');
    expect(summary).not.toContain('（模拟）');
  });

  it('未传 volumeName：沿用「销量（模拟）」（既有调用方不变）', () => {
    expect(rulerSummaryOf(model, labels())).toContain('销量（模拟）最高 2,000 台（W1）');
  });
});

// ---------------- Chart 接线层 ----------------
const OWN = 'OWN__12GB';
const series: Series[] = [
  {
    key: OWN,
    isOwn: true,
    brand: 'HUAWEI',
    label: 'HUAWEI Mate 70 12GB',
    skuIds: ['sku-1'],
    color: '#c7000b',
    points: [1000, 990, 980, 970, 960].map((p, i) => ({
      bucketId: `2026${20 + i}`,
      xLabel: '05-06',
      anchorDate: '2026-05-06',
      rrp: p + 100,
      price: p,
      missing: false,
      offer: null,
      url: '',
      shopName: null,
    })),
    platform: null,
    channelBadge: null,
  },
];
const chartProps = {
  series,
  granularity: 'week' as const,
  currency: 'usd' as const,
  priceTypes: { discounted: true, rrp: false },
  gridLeft: 60,
  gridTop: 36,
  showXLabels: true,
  tipMode: 'wow' as const,
  volumeOn: true,
  volumes: [5200, 4800, null, 6100, 3900],
  volumeMode: 'bar' as const,
  volumeColor: '#c7000b',
  volumeHeight: 120,
  volumeOwner: { key: OWN, brand: 'HUAWEI', text: 'Mate 70 12GB' },
  nameZoneWidth: 120,
  paneLabels: true,
  rangeMode: 'extreme' as const,
};

afterEach(() => cleanup);

describe('P2-29 · Chart 接线：选区读屏摘要按当前销量口径标注', () => {
  it('PSI 真实销量口径下，量尺的读屏摘要写「销量（PSI）」', async () => {
    const { container } = render(<Chart {...chartProps} brush={[1, 3]} onBrushChange={() => {}} /> as ReactElement);
    await waitForGeom(container);
    const live = container.querySelector('[aria-live="polite"]');
    expect(live).toBeTruthy();
    expect(live!.textContent).toContain('销量（PSI）');
    expect(live!.textContent).not.toContain('销量（模拟）');
  });
});
