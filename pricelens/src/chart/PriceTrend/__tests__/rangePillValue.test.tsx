// ============================================================
// 区间模式下其它线的变化读数（2026-12-03 三轮 Eason「线末标注还是看不清，需要重新设计」）：
// 数字从图上线尾挪进各线名称带药丸；图上只留变价点。
// Chart：rangeMode + 选区 → 量尺那条线不出读数（它的读数在幅度框里）、其余线各出一个；
// rangeRuler=false（品牌分列，没有基准线）→ 不出幅度框，每条线都出读数；
// 读数方式（极差 / 涨跌）与幅度框同一套写法。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { waitForGeom } from './chartTestUtils';
import Chart from '../Chart';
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

const mk = (key: string, isOwn: boolean, brand: string, label: string, colorHex: string, prices: number[]): Series => ({
  key,
  isOwn,
  brand,
  label,
  skuIds: [`${key.toLowerCase()}-sku`],
  color: colorHex,
  points: prices.map((p, i) => ({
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
});
// 我司主品：每周 −1% 左右；竞品 A：选区 [1,3] 内 1200 → 1320 = +10.0%（第 2 周变价）；
// 竞品 B：全程不变
const own = mk('OWN__12GB', true, 'HUAWEI', 'HUAWEI Mate 70 12GB', '#c7000b', [1000, 990, 980, 970, 960]);
const cmpA = mk('CMP_A__256GB', false, 'APPLE', 'APPLE iPhone 16 256GB', '#1d1d1f', [1200, 1200, 1320, 1320, 1320]);
const cmpB = mk('CMP_B__12GB', false, 'SAMSUNG', 'SAMSUNG Galaxy S24 12GB', '#1428a0', [900, 900, 900, 900, 900]);

const baseProps = {
  series: [own, cmpA, cmpB],
  granularity: 'week' as const,
  currency: 'usd' as const,
  priceTypes: { discounted: true, rrp: false },
  gridLeft: 60,
  gridTop: 36,
  showXLabels: true,
  tipMode: 'wow' as const,
  nameZoneWidth: 160,
  rangeMode: 'extreme' as const,
};

const pillValueOf = (container: HTMLElement, label: string): HTMLElement | null => {
  const pill = [...container.querySelectorAll('[data-testid="name-pill-text"]')].find((el) => (el.getAttribute('title') ?? el.textContent ?? '').includes(label));
  return pill?.closest('button')?.parentElement?.querySelector('[data-testid="name-pill-range"]') ?? null;
};

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe('区间模式 · 左侧名称药丸去 % 徽章（区间读数统一收口到摘要卡）', () => {
  it('有选区：左侧名称药丸不再叠放 % 区间徽章，图上只留关键节点与摘要卡', async () => {
    const { container } = render(<Chart {...baseProps} brush={[1, 3]} onBrushChange={() => {}} onRangeMode={() => {}} /> as ReactElement);
    await waitForGeom(container);
    expect(document.querySelector('[data-testid="range-ruler-chip-price"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="range-summary-card"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-testid="name-pill-range"]')).toHaveLength(0);
    expect(pillValueOf(container, 'Mate 70')).toBeNull();
    expect(pillValueOf(container, 'iPhone 16')).toBeNull();
    expect(pillValueOf(container, 'Galaxy S24')).toBeNull();
    // 图上：竞品 A 的极值关键节点 2 颗，不再有挂在图上的读数文字
    const dots = document.querySelectorAll('[data-testid="range-change-dot"]');
    expect(dots).toHaveLength(2);
    expect(document.querySelector('[data-testid="range-ruler"]')?.textContent).not.toContain('%');
  });

  it('rangeRuler=false（品牌分列）：不出幅度框与左侧药丸 % 徽章，时间胶囊、读数切换与摘要卡照常渲染', async () => {
    const { container } = render(<Chart {...baseProps} brush={[1, 3]} onBrushChange={() => {}} onRangeMode={() => {}} rangeRuler={false} /> as ReactElement);
    await waitForGeom(container);
    expect(document.querySelector('[data-testid^="range-ruler-chip-"]')).toBeNull();
    expect(screen.getByText('W21 – W23')).toBeTruthy();
    expect(screen.getByRole('button', { name: '区间极差' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '区间涨跌' })).toBeTruthy();
    expect(container.querySelectorAll('[data-testid="name-pill-range"]')).toHaveLength(0);
    const summaryRows = screen.getAllByTestId('range-summary-row');
    expect(summaryRows).toHaveLength(3);
    expect(summaryRows.map((r) => r.textContent).join(' ')).toContain('2.1%');
  });

  it('涨跌模式下摘要卡读数带正负号与 ±0.0%，左侧名称药丸保持干净无 % 徽章', async () => {
    const trend = render(<Chart {...baseProps} brush={[1, 3]} onBrushChange={() => {}} rangeMode="trend" rangeRuler={false} /> as ReactElement);
    await waitForGeom(trend.container);
    expect(trend.container.querySelectorAll('[data-testid="name-pill-range"]')).toHaveLength(0);
    const text = screen.getByTestId('range-summary-card').textContent ?? '';
    expect(text).toContain('+10.0%');
    expect(text).toContain('−2.0%');
    expect(text).toContain('±0.0%');
    trend.unmount();
  });

  it('选区清掉：区间量尺与摘要卡一并撤下', async () => {
    const { container } = render(<Chart {...baseProps} brush={null} onBrushChange={() => {}} rangeRuler={false} /> as ReactElement);
    await waitForGeom(container);
    expect(container.querySelector('[data-testid="name-pill-range"]')).toBeNull();
    expect(document.querySelector('[data-testid="range-ruler"]')).toBeNull();
  });
});
