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

describe('区间模式 · 其它线的变化读数写进名称药丸', () => {
  it('有选区：量尺量的那条线不出读数（读数在幅度框里），其余线各出一个；图上只有变价点、没有线末文字', async () => {
    const { container } = render(<Chart {...baseProps} brush={[1, 3]} onBrushChange={() => {}} onRangeMode={() => {}} /> as ReactElement);
    await waitForGeom(container);
    expect(document.querySelector('[data-testid="range-ruler-chip-price"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="range-summary-card"]')).toBeTruthy();
    expect(pillValueOf(container, 'Mate 70')).toBeNull();
    const a = pillValueOf(container, 'iPhone 16');
    expect(a?.textContent).toBe('10.0%');
    expect(a?.getAttribute('data-flat')).toBe('0');
    expect(a?.style.color).toBe('rgb(180, 83, 9)'); // 极差 ≥1% 波动 = color.attentionInk (#b45309) 语义柔底徽章
    expect(a?.style.backgroundColor).toBe('rgb(255, 239, 207)'); // color.warningSoft (#ffefcf)
    expect(a?.style.fontWeight).toBe('600');
    const b = pillValueOf(container, 'Galaxy S24');
    expect(b?.textContent).toBe('0.0%'); // 没变价也出读数 = 中性柔底灰徽章
    expect(b?.getAttribute('data-flat')).toBe('1');
    expect(b?.style.color).toBe('rgb(115, 115, 115)'); // color.mute
    expect(b?.style.backgroundColor).toBe('rgb(245, 245, 245)'); // color.canvasSoft2
    expect(b?.style.fontWeight).toBe('500');
    // 图上：竞品 A 的极值关键节点（选区 [1,3] 内最早最低 1 与最早最高 2）2 颗，竞品 B 没变价为 0 颗；不再有挂在图上的读数文字
    const dots = document.querySelectorAll('[data-testid="range-change-dot"]');
    expect(dots).toHaveLength(2);
    expect(document.querySelector('[data-testid="range-ruler"]')?.textContent).not.toContain('%');
  });

  it('rangeRuler=false（品牌分列：一列里没有基准线）：不出幅度框，每条线都出读数，时间胶囊与读数切换照出', async () => {
    const { container } = render(<Chart {...baseProps} brush={[1, 3]} onBrushChange={() => {}} onRangeMode={() => {}} rangeRuler={false} /> as ReactElement);
    await waitForGeom(container);
    expect(document.querySelector('[data-testid^="range-ruler-chip-"]')).toBeNull();
    expect(screen.getByText('W21 – W23')).toBeTruthy();
    expect(screen.getByRole('button', { name: '区间极差' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '区间涨跌' })).toBeTruthy();
    expect(container.querySelectorAll('[data-testid="name-pill-range"]')).toHaveLength(3);
    expect(pillValueOf(container, 'Mate 70')?.textContent).toBe('2.1%'); // 选区内最高 990、最低 970：(990 − 970) / 970
  });

  it('读数方式与幅度框同一套写法：极差不带符号；涨跌带正负号，没变价写 ±0.0%', async () => {
    const trend = render(<Chart {...baseProps} brush={[1, 3]} onBrushChange={() => {}} rangeMode="trend" rangeRuler={false} /> as ReactElement);
    await waitForGeom(trend.container);
    const trendRise = pillValueOf(trend.container, 'iPhone 16');
    const trendDrop = pillValueOf(trend.container, 'Mate 70');
    const trendFlat = pillValueOf(trend.container, 'Galaxy S24');
    expect(trendRise?.textContent).toBe('+10.0%');
    expect(trendRise?.style.color).toBe('rgb(0, 83, 194)'); // selectSoftInk（涨蓝）
    expect(trendRise?.style.backgroundColor).toBe('rgb(232, 241, 255)'); // selectSoft
    expect(trendDrop?.textContent).toBe('−2.0%');
    expect(trendDrop?.style.color).toBe('rgb(180, 83, 9)'); // attentionInk（跌琥珀）
    expect(trendDrop?.style.backgroundColor).toBe('rgb(255, 239, 207)'); // warningSoft
    expect(trendFlat?.textContent).toBe('±0.0%');
    trend.unmount();
    // 幅度不足 1% 但不为 0：写实际数字、仍是灰色
    const tiny = mk('CMP_T__12GB', false, 'XIAOMI', 'XIAOMI 14 12GB', '#ff6900', [800, 800, 803.2, 806.4, 806.4]);
    const small = render(<Chart {...baseProps} series={[own, cmpB, tiny]} brush={[1, 3]} onBrushChange={() => {}} rangeMode="trend" rangeRuler={false} /> as ReactElement);
    await waitForGeom(small.container);
    const values = [...small.container.querySelectorAll('[data-testid="name-pill-range"]')];
    expect(values.map((el) => el.textContent).sort()).toEqual(['+0.8%', '±0.0%', '−2.0%'].sort()); // 我司 −2.0% / 竞品 B 没变价 / 小米 +0.8%
    const tinyValue = values.find((el) => el.textContent === '+0.8%') as HTMLElement;
    expect(tinyValue.getAttribute('data-flat')).toBe('1');
    expect(tinyValue.style.color).toBe('rgb(115, 115, 115)');
    expect(tinyValue.style.backgroundColor).toBe('rgb(245, 245, 245)');
  });

  it('没有配置行的药丸：读数挂在药丸右侧与名字同行（不另起一行——名称带避让盒按原高度排好）', async () => {
    const { container } = render(<Chart {...baseProps} brush={[1, 3]} onBrushChange={() => {}} rangeRuler={false} /> as ReactElement);
    await waitForGeom(container);
    const value = pillValueOf(container, 'iPhone 16') as HTMLElement;
    // 测试数据没有产品树行 → 无配置行；读数的定位盒 = absolute + left 100%（药丸右缘外）
    const box = value.parentElement as HTMLElement;
    expect(box.style.position).toBe('absolute');
    expect(box.style.left).toBe('100%');
  });

  it('选区清掉：读数一并撤下', async () => {
    const { container } = render(<Chart {...baseProps} brush={null} onBrushChange={() => {}} rangeRuler={false} /> as ReactElement);
    await waitForGeom(container);
    expect(container.querySelector('[data-testid="name-pill-range"]')).toBeNull();
    expect(document.querySelector('[data-testid="range-ruler"]')).toBeNull();
  });
});
