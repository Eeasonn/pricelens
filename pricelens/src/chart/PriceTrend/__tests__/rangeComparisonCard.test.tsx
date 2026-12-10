// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { waitForGeom } from './chartTestUtils';
import Chart from '../Chart';
import type { Series } from '../../../dataModel/types';
import type { PromoBand } from '../chartModel';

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
    bucketId: `2026${41 + i}`,
    xLabel: '10-10',
    anchorDate: '2026-10-10',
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

const own = mk('OWN__12GB', true, 'HUAWEI', 'HUAWEI Mate 80 12GB', '#c7000b', [1000, 1000, 960, 940, 940]);
const cmpA = mk('CMP_A__256GB', false, 'APPLE', 'APPLE iPhone 17 256GB', '#1d1d1f', [1200, 1200, 1140, 1100, 1100]);

const promoBands: PromoBand[] = [
  {
    key: 'bf-2026',
    name: '黑五',
    shortName: '黑五',
    depth: '深',
    startIdx: 1,
    endIdx: 3,
    startFrac: 0,
    endFrac: 1,
    weeks: 3,
    dateText: '11.10–11.30',
  },
];

const baseProps = {
  series: [own, cmpA],
  granularity: 'week' as const,
  currency: 'usd' as const,
  priceTypes: { discounted: true, rrp: false },
  gridLeft: 60,
  gridTop: 36,
  showXLabels: true,
  tipMode: 'wow' as const,
  nameZoneWidth: 160,
  rangeMode: 'trend' as const,
};

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe('区间选择升级（多系列汇总卡 / 切换基准线 / 拖拽句柄 / 档期一键框选）', () => {
  it('多系列摘要卡列出双线涨跌、价差变化，支持切换量尺基准行与触发 AI 解读', async () => {
    const onAskAiRange = vi.fn();
    const { container } = render(
      <Chart
        {...baseProps}
        brush={[1, 3]}
        onBrushChange={() => {}}
        onRangeMode={() => {}}
        onAskAiRange={onAskAiRange}
      /> as ReactElement,
    );
    await waitForGeom(container);

    const card = screen.getByTestId('range-summary-card');
    expect(card).toBeTruthy();
    expect(screen.getByTestId('range-summary-title').textContent).toBe('区间涨跌');
    expect(card.textContent).not.toContain('区间对比');
    expect(card.textContent).not.toContain('涨跌 · 绝对差');
    expect(card.textContent).not.toContain('极差 · 波动幅');

    const rows = screen.getAllByTestId('range-summary-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute('data-active')).toBe('1');
    expect(rows[0].textContent).toContain('−6.0%');
    expect(rows[1].getAttribute('data-active')).toBe('0');
    expect(rows[1].textContent).toContain('−8.3%');

    // 2026-12-10 Eason：删除底部 vs 价差变化行
    expect(screen.queryByTestId('range-spread-shift')).toBeNull();

    // Click competitor row to switch ruler target dynamically
    fireEvent.click(rows[1]);
    const updatedRows = screen.getAllByTestId('range-summary-row');
    expect(updatedRows[0].getAttribute('data-active')).toBe('0');
    expect(updatedRows[1].getAttribute('data-active')).toBe('1');

    // Click AI button triggers grounded prompt callback
    fireEvent.click(screen.getByTestId('range-ask-ai'));
    expect(onAskAiRange).toHaveBeenCalledTimes(1);
    expect(onAskAiRange.mock.calls[0][0]).toContain('W42 – W44');
  });

  it('选区边手柄拖动扩边 & 顶部时间胶囊拖动平移', async () => {
    const onBrushChange = vi.fn();
    const { container } = render(
      <Chart
        {...baseProps}
        brush={[1, 2]}
        onBrushChange={onBrushChange}
        onRangeMode={() => {}}
      /> as ReactElement,
    );
    await waitForGeom(container);

    const host = container.firstElementChild as HTMLElement;
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 900,
      bottom: 400,
      width: 900,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const rightHandle = screen.getByTestId('range-handle-right');
    fireEvent.mouseDown(rightHandle, { button: 0, clientX: 550 });
    fireEvent.mouseMove(window, { clientX: 850 });
    fireEvent.mouseUp(window);
    expect(onBrushChange).toHaveBeenLastCalledWith([1, 4], true);

    onBrushChange.mockClear();
    const pillPan = screen.getByTestId('range-pill-pan');
    fireEvent.mouseDown(pillPan, { button: 0, clientX: 400 });
    // plotWidth ~= 656 across 5 cols -> ~131px per col -> +140px shifts range [1,2] -> [2,3]
    fireEvent.mouseMove(window, { clientX: 540 });
    fireEvent.mouseUp(window);
    expect(onBrushChange).toHaveBeenCalledWith([2, 3], true);
  });

  it('大促背景带支持顶缘一键框选整个档期区间', async () => {
    const onBrushChange = vi.fn();
    const { container } = render(
      <Chart
        {...baseProps}
        brush={null}
        onBrushChange={onBrushChange}
        onRangeMode={() => {}}
        promoBandsOn
        promoBands={promoBands}
      /> as ReactElement,
    );
    await waitForGeom(container);

    const btn = screen.getByTestId('promo-band-select');
    expect(btn.textContent).toContain('黑五');
    fireEvent.click(btn);
    expect(onBrushChange).toHaveBeenCalledWith([1, 3], true);
  });

  it('区间极差模式下标题直接显示「区间极差」，不显示冗余副标题，且无滚动条、完整显示长产品名', async () => {
    const longOwn = mk('OWN__LONG', true, 'HUAWEI', 'HUAWEI MatePad Pro 2025 13.2 12+512GB / 柔光屏', '#c7000b', [1000, 1000, 960, 940, 940]);
    const longCmp = mk('CMP__LONG', false, 'APPLE', 'APPLE iPad Pro 13 M4 16+1TB Nano-Texture', '#1d1d1f', [1200, 1200, 1140, 1100, 1100]);
    const { container } = render(
      <Chart
        {...baseProps}
        series={[longOwn, longCmp]}
        rangeMode="extreme"
        brush={[1, 3]}
        onBrushChange={() => {}}
        onRangeMode={() => {}}
      /> as ReactElement,
    );
    await waitForGeom(container);

    const card = screen.getByTestId('range-summary-card') as HTMLElement;
    expect(screen.getByTestId('range-summary-title').textContent).toBe('区间极差');
    expect(card.textContent).not.toContain('区间对比');
    expect(card.textContent).not.toContain('极差 · 波动幅');
    expect(card.textContent).not.toContain('涨跌 · 绝对差');
    expect(card.style.overflowY).not.toBe('auto');
    expect(card.style.overflowY).not.toBe('scroll');
    expect(card.style.maxHeight).toBe('');
    expect(card.textContent).toContain('柔光屏');
    expect(card.textContent).toContain('Nano-Texture');
    expect(card.getAttribute('data-side')).not.toBe('inside');
  });

  it('产品组模式切换产品后卡片位置不变；品牌图模式无选中态；悬停卡片不透传触发图表悬停浮卡', async () => {
    const hostMockRect = (el: Element): void => {
      vi.spyOn(el as HTMLElement, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 900,
        bottom: 400,
        width: 900,
        height: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
    };

    // 1) 产品组模式：切换选中行，卡片位置保持稳定；悬停卡片不会触发图表 hover-tip
    const { container, unmount } = render(
      <Chart
        {...baseProps}
        brush={[1, 3]}
        onBrushChange={() => {}}
        onRangeMode={() => {}}
      /> as ReactElement,
    );
    await waitForGeom(container);
    hostMockRect(container.firstElementChild!);

    const card = screen.getByTestId('range-summary-card') as HTMLElement;
    const posBefore = { side: card.getAttribute('data-side'), left: card.style.left, top: card.style.top, width: card.style.width };
    const rows = screen.getAllByTestId('range-summary-row');
    fireEvent.click(rows[1]);
    expect({ side: card.getAttribute('data-side'), left: card.style.left, top: card.style.top, width: card.style.width }).toEqual(posBefore);

    // 先把鼠标放到绘图区第 2 列触发 tip-main，再移入区间摘要卡 -> tip-main 消失且不透传
    fireEvent.mouseMove(container.firstElementChild!, { clientX: 430, clientY: 180 });
    expect(document.querySelector('[data-testid="tip-main"]')).toBeTruthy();
    fireEvent.mouseEnter(card);
    fireEvent.mouseMove(card, { clientX: 430, clientY: 180 });
    expect(document.querySelector('[data-testid="tip-main"]')).toBeNull();
    unmount();

    // 2) 品牌图模式（rangeRuler={false}）：无任何选中态（data-active="0"，且行不可点选）
    const brand = render(
      <Chart
        {...baseProps}
        rangeRuler={false}
        brush={[1, 3]}
        onBrushChange={() => {}}
        onRangeMode={() => {}}
      /> as ReactElement,
    );
    await waitForGeom(brand.container);
    const brandRows = screen.getAllByTestId('range-summary-row');
    expect(brandRows.every((el) => el.getAttribute('data-active') === '0')).toBe(true);
    expect(brandRows.every((el) => el.tagName !== 'BUTTON')).toBe(true);
  });

  it('选区内仅有 1 条有效系列时仍显示极差/涨跌卡片（不可选），停靠图下时水平居中对齐', async () => {
    const emptyCmp: Series = {
      ...cmpA,
      points: cmpA.points.map((pt) => ({ ...pt, price: null, rrp: null, missing: true })),
    };
    const { container } = render(
      <Chart
        {...baseProps}
        series={[own, emptyCmp]}
        rangeMode="extreme"
        rangeRuler={false}
        brush={[0, 4]}
        onBrushChange={() => {}}
        onRangeMode={() => {}}
      /> as ReactElement,
    );
    await waitForGeom(container);

    const card = screen.getByTestId('range-summary-card') as HTMLElement;
    expect(card.getAttribute('data-side')).toBe('below');
    expect(card.style.margin).toBe('0px auto');

    const dock = screen.getByTestId('range-summary-dock') as HTMLElement;
    expect(dock.style.display).toBe('flex');
    expect(dock.style.justifyContent).toBe('center');

    const rows = screen.getAllByTestId('range-summary-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute('data-active')).toBe('0');
    expect(rows[0].tagName).not.toBe('BUTTON');
    expect(screen.queryByTestId('range-spread-shift')).toBeNull();
  });

  it('分列图上下明细合一（tipBandRows > 0）：区间摘要原地合一进顶部明细卡，底部不再渲染第二张卡', async () => {
    const onRangeMode = vi.fn();
    const onBrushChange = vi.fn();
    const { container } = render(
      <Chart
        {...baseProps}
        tipBand="top"
        tipBandRows={4}
        rangeMode="extreme"
        rangeRuler={false}
        brush={[1, 3]}
        onBrushChange={onBrushChange}
        onRangeMode={onRangeMode}
      /> as ReactElement,
    );
    await waitForGeom(container);

    const topCard = screen.getByTestId('tip-top-card');
    expect(topCard.getAttribute('data-mode')).toBe('range');
    const summaryCard = within(topCard).getByTestId('range-summary-card');
    expect(summaryCard.getAttribute('data-side')).toBe('top');
    expect(screen.queryByTestId('range-summary-dock')).toBeNull();
    expect(screen.queryByTestId('range-spread-shift')).toBeNull();
    expect(within(topCard).getAllByTestId('range-summary-row')).toHaveLength(2);
    // 顶部卡内嵌「区间极差 | 区间涨跌」与 × 清除按钮
    fireEvent.click(within(topCard).getByRole('button', { name: '区间涨跌' }));
    expect(onRangeMode).toHaveBeenCalledWith('trend');
    fireEvent.click(within(topCard).getByRole('button', { name: '清除区间选择' }));
    expect(onBrushChange).toHaveBeenCalledWith(null, true);
  });
});
