// ============================================================
// 2026-11-29 审计修复 P2-31：量价页宽窗口（超过 8 桶）下悬停读不到当周销量。
// 机理：量值小卡只由独立量带的悬停（volHover.idx）驱动；量价页用 volumeInline（量柱并入
// 绘图区，没有量带捕获层），volHover.idx 恒为 null，小卡从不出现；常驻量值标注超过 8 桶
// 后只标最高 / 最低 / 最新三点——手动拉到 12 周时有 9 周的销量读不到。悬停卡的销量行又
// 只在 tipBox（预留框）模式出现，量价页不传。
// 契约：volumeInline 下量值小卡跟随价格悬停列——悬停任一列都能看到该列销量（无值写 —）；
// 非 inline（独立量带）行为不变：价格区悬停不出小卡、量带悬停才出。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: vi.fn(() => ({ setOption: vi.fn(), resize: vi.fn(), clear: vi.fn(), dispose: vi.fn() })),
}));
vi.mock('echarts/charts', () => ({ BarChart: {}, LineChart: {}, ScatterChart: {} }));
vi.mock('echarts/components', () => ({
  GridComponent: {},
  TooltipComponent: {},
  LegendComponent: {},
  MarkAreaComponent: {},
  MarkLineComponent: {},
  MarkPointComponent: {},
  DataZoomComponent: {},
  BrushComponent: {},
  VisualMapComponent: {},
}));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }));

const RO_WIDTH = 1200;
class ResizeObserverStub {
  cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(el: Element): void {
    Object.defineProperty(el, 'clientWidth', { value: RO_WIDTH, configurable: true });
    this.cb([{ contentRect: { width: RO_WIDTH } } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverStub;

import App from '../../../App';
import Chart from '../../../chart/PriceTrend/Chart';
import type { Series } from '../../../dataModel/types';

afterEach(cleanup);
beforeEach(() => {
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch {
    /* 受限环境 localStorage 不可用（FiltersProvider 自带 try/catch 兜底） */
  }
});

// ---------------- Chart 层 ----------------
const OWN = 'OWN__12GB';
const N = 12;
/** 12 列销量，列列不同——卡上的数必须正好是悬停那一列的 */
const VOLUMES: number[] = Array.from({ length: N }, (_, i) => 4000 + i * 137);
const series: Series[] = [
  {
    key: OWN,
    isOwn: true,
    brand: 'HUAWEI',
    label: 'HUAWEI Mate 70 12GB',
    skuIds: ['sku-1'],
    color: '#c7000b',
    points: Array.from({ length: N }, (_, i) => ({
      bucketId: `2026${37 + i}`,
      xLabel: '09-09',
      anchorDate: '2026-09-09',
      rrp: 1100 + i,
      price: 1000 + i,
      missing: false,
      offer: null,
      url: '',
      shopName: null,
    })),
    platform: null,
    channelBadge: null,
  },
];
const GRID_LEFT = 200;
const PLOT_WIDTH = RO_WIDTH - GRID_LEFT - 56;
const colX = (i: number): number => GRID_LEFT + (PLOT_WIDTH / N) * (i + 0.5);
const OWNER = { key: OWN, brand: 'HUAWEI', text: 'Mate 70 12GB' };
const chartProps = {
  series,
  granularity: 'week' as const,
  currency: 'usd' as const,
  priceTypes: { discounted: true, rrp: false },
  gridLeft: GRID_LEFT,
  gridTop: 36,
  showXLabels: true,
  tipMode: 'wow' as const,
  nameZoneWidth: 188,
  volumeOn: true,
  volumes: VOLUMES,
  volumeHeight: 120,
  volumeColor: '#c7000b',
  volumeOwner: OWNER,
  volumeInline: true,
  paneLabels: true, // 量价页面板开着图层标注（量柱区标题贴量柱区顶）
};
const volCard = (): HTMLElement | null => document.querySelector('[data-testid="volume-hover-card"]');
const hoverPlot = (container: HTMLElement, col: number): void => {
  fireEvent.mouseMove(container.firstElementChild as Element, { clientX: colX(col), clientY: 120 });
};

describe('P2-31 · Chart · volumeInline：量值小卡跟随价格悬停列', () => {
  it('12 列、悬停第 5 列 → 出现该列销量（4,548）；换到第 9 列 → 跟着换；移开 → 消失', async () => {
    const { container } = render(<Chart {...chartProps} /> as ReactElement);
    await waitFor(() => expect(container.querySelector('svg')).toBeTruthy());
    // 宽窗口：常驻标注只标最高 / 最低 / 最新三点，第 5、9 列不在其中
    const pinTexts = Array.from(container.querySelectorAll('[data-testid^="volume-mark"]')).map((el) => el.textContent);
    expect(pinTexts.length).toBeLessThanOrEqual(3);

    hoverPlot(container, 4);
    await waitFor(() => expect(volCard()).toBeTruthy());
    expect(volCard()!.textContent).toBe(`销量 ${VOLUMES[4]!.toLocaleString('en-US')} 台`);

    hoverPlot(container, 8);
    await waitFor(() => expect(volCard()!.textContent).toBe(`销量 ${VOLUMES[8]!.toLocaleString('en-US')} 台`));

    fireEvent.mouseLeave(container.firstElementChild as Element);
    await waitFor(() => expect(volCard()).toBeNull());
  });

  it('该列无销量：明说无值，不造 0', async () => {
    const { container } = render(<Chart {...chartProps} volumes={[...VOLUMES.slice(0, 4), null, ...VOLUMES.slice(5)]} /> as ReactElement);
    await waitFor(() => expect(container.querySelector('svg')).toBeTruthy());
    hoverPlot(container, 4);
    await waitFor(() => expect(volCard()?.textContent).toBe('销量 —'));
  });
});

describe('P2-31 · Chart · 非 inline（独立量带）行为不变', () => {
  it('价格区悬停不出量值小卡；量带悬停才出', async () => {
    const { container } = render(<Chart {...chartProps} volumeInline={undefined} /> as ReactElement);
    await waitFor(() => expect(container.querySelector('svg')).toBeTruthy());
    hoverPlot(container, 4);
    await waitFor(() => expect(screen.getByText('周环比')).toBeTruthy());
    expect(volCard()).toBeNull();

    const layer = container.querySelector('[data-testid="volume-hover-layer"]') as HTMLElement;
    fireEvent.mouseMove(layer, { clientX: colX(4), clientY: 600 });
    await waitFor(() => expect(volCard()?.textContent).toBe(`销量 ${VOLUMES[4]!.toLocaleString('en-US')} 台`));
  });

  it('小卡位置：独立量带 = 绘图区下方量带顶；inline = 绘图区内量柱区上缘（不压 X 轴刻度行）', async () => {
    const px = (v: string): number => Number(v.replace('px', ''));
    const inline = render(<Chart {...chartProps} /> as ReactElement);
    await waitFor(() => expect(inline.container.querySelector('svg')).toBeTruthy());
    hoverPlot(inline.container, 4);
    await waitFor(() => expect(volCard()).toBeTruthy());
    const inlineTop = px(volCard()!.style.top);
    // 量柱区标题贴量柱区顶（top = 量柱区顶 − 15，见 Chart 的 volume-inline-caption）
    const captionTop = px((inline.container.querySelector('[data-testid="volume-inline-caption"]') as HTMLElement).style.top);
    const inlineBandTop = captionTop + 15;
    cleanup();

    const band = render(<Chart {...chartProps} volumeInline={undefined} /> as ReactElement);
    await waitFor(() => expect(band.container.querySelector('svg')).toBeTruthy());
    const layer = band.container.querySelector('[data-testid="volume-hover-layer"]') as HTMLElement;
    fireEvent.mouseMove(layer, { clientX: colX(4), clientY: 600 });
    await waitFor(() => expect(volCard()).toBeTruthy());
    const bandTopPx = px(volCard()!.style.top);

    expect(bandTopPx).toBe(px(layer.style.top) + 4); // 独立量带：绘图区底 + 4
    expect(inlineTop).toBe(inlineBandTop + 4); // inline：量柱区顶 + 4（同一「贴量带顶」语义）
    expect(inlineTop).toBeLessThan(bandTopPx - 40); // 在绘图区内，不压 X 轴刻度行
  });
});

describe('P2-31 · 页面层：量价页面板里悬停任一列出量值小卡', () => {
  it('主品视图首个面板：悬停绘图区 → 出现「销量 …」小卡', async () => {
    window.history.replaceState(null, '', '/?p=volume');
    render(<App />);
    await waitFor(() => expect(document.querySelectorAll('.lpl-volume-panel').length).toBeGreaterThan(0));
    const panel = document.querySelector('.lpl-volume-panel') as HTMLElement;
    // 面板内 Chart 的外层容器 = 第一个带 svg 祖先的图表根（捕获层就是它的首子元素）
    const svg = panel.querySelector('svg') as SVGSVGElement;
    let chartRoot: HTMLElement | null = svg.parentElement;
    // 向上找到「首子元素即捕获层」的图表根：取 svg 往上 6 层内第一个 clientWidth 可用的块
    for (let k = 0; k < 6 && chartRoot && !chartRoot.firstElementChild?.hasAttribute('style'); k += 1) chartRoot = chartRoot.parentElement;
    expect(chartRoot).toBeTruthy();
    const rect = { x: 0 } as DOMRect;
    chartRoot!.getBoundingClientRect = () => ({ ...rect, left: 0, top: 0, width: RO_WIDTH, height: 480, right: RO_WIDTH, bottom: 480, toJSON: () => ({}) }) as DOMRect;
    fireEvent.mouseMove(chartRoot!.firstElementChild as Element, { clientX: 420, clientY: 140 });
    await waitFor(() => expect(volCard()).toBeTruthy());
    expect(volCard()!.textContent).toMatch(/^销量 (—|[\d,.]+ 台)$/);
  });
});
