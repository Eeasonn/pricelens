// ============================================================
// 缺周沿用（2026-11-28 Eason）：中间只缺一周的缺口按上一周价格画平。
// 口径层 helpers.carriedWeekIdxs——只认「居中 + 只缺一周 + 左右相邻周都有可信有值点」。
// Chart 画线层：平滑模式沿用锚点把缺采桥填成水平实线，阶梯模式该桥改实线；两种线形
// 沿用周都出空心点；悬停卡该行照出上一周价格并标「沿用」，不算环比 / 折扣率。
// series.points 保持 price=null / missing=true——标签 / 极值 / 量尺 / 明细表 / Agent
// 读不到沿用值（下方用 buildChangeMarks 与最高/最低标签计划各验一次）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { waitForGeom } from './chartTestUtils';
import { lastSetOption } from './echartsStub';
import Chart from '../Chart';
import { carriedWeekIdxs } from '../helpers';
import type { Series, SeriesPoint } from '../../../dataModel/types';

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

const pts = (prices: (number | null)[], suspect: Record<number, 'quarantined' | 'pending'> = {}): SeriesPoint[] =>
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
    ...(suspect[i] ? { suspect: suspect[i] } : {}),
  }));

const mk = (key: string, brand: string, label: string, points: SeriesPoint[]): Series => ({
  key,
  isOwn: key.startsWith('OWN'),
  brand,
  label,
  skuIds: ['sku-1'],
  color: key.startsWith('OWN') ? '#c7000b' : '#1d1d1f',
  points,
  platform: null,
  channelBadge: null,
});

const OWN = 'OWN__12GB';
const COMP = 'COMP__12GB';
const comp = (): Series => mk(COMP, 'APPLE', 'iPhone 17 128GB', pts([1100, 1080, 1060, 1040, 1020]));
const own = (prices: (number | null)[], suspect?: Record<number, 'quarantined' | 'pending'>): Series =>
  mk(OWN, 'HUAWEI', 'HUAWEI Mate 70 12GB', pts(prices, suspect));
const baseProps = {
  granularity: 'week' as const,
  currency: 'usd' as const,
  priceTypes: { discounted: true, rrp: false },
  gridLeft: 60,
  gridTop: 36,
  tipMode: 'wow' as const,
};

/** 悬停第 col 列（列中点）：wrapper 是 render 容器首个 div（onMouseMove 载体） */
function hoverColumn(container: HTMLElement, col: number, n = 5): void {
  const plotLeft = 60;
  const colW = (900 - 60 - 24) / n;
  fireEvent.mouseMove(container.firstElementChild as Element, { clientX: plotLeft + colW * (col + 0.5), clientY: 200 });
}

const marksLayer = (container: HTMLElement): Element | null => container.querySelector('[data-testid="carried-week-marks"]');
const carriedCircles = (container: HTMLElement): Element[] => Array.from(container.querySelectorAll('circle[data-carried-week]'));
const bridgePaths = (container: HTMLElement): Element[] => Array.from(container.querySelectorAll('[data-testid="smooth-price-lines"] path[data-bridge="true"]'));
const ownPaths = (container: HTMLElement): string[] =>
  Array.from(container.querySelectorAll('[data-testid="smooth-price-lines"] path[stroke="#c7000b"]')).map((p) => p.getAttribute('d') ?? '');

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe('helpers.carriedWeekIdxs：沿用口径（居中 + 只缺一周 + 两侧可信）', () => {
  const idxs = (prices: (number | null)[], suspect?: Record<number, 'quarantined' | 'pending'>): number[] => carriedWeekIdxs(pts(prices, suspect));

  it('中间只缺一周 → 该周可沿用', () => {
    expect(idxs([1000, null, 980, 970, 960])).toEqual([1]);
    expect(idxs([1000, 990, null, 970, 960])).toEqual([2]);
  });

  it('连续缺两周及以上 / 首周缺 / 末周缺 → 都不沿用', () => {
    expect(idxs([1000, null, null, 970, 960])).toEqual([]);
    expect(idxs([1000, null, null, null, 960])).toEqual([]);
    expect(idxs([null, 990, 980, 970, 960])).toEqual([]);
    expect(idxs([1000, 990, 980, 970, null])).toEqual([]);
    expect(idxs([null, null])).toEqual([]);
  });

  it('两侧任一是被隔离点 → 不沿用（隔离值不作为可信锚点）；待核对 pending 仍算可信', () => {
    expect(idxs([1000, null, 980, 970, 960], { 2: 'quarantined' })).toEqual([]);
    expect(idxs([1000, null, 980, 970, 960], { 0: 'quarantined' })).toEqual([]);
    expect(idxs([1000, null, 980, 970, 960], { 2: 'pending' })).toEqual([1]);
  });

  it('全有价 / 全缺 → 空', () => {
    expect(idxs([1000, 990, 980])).toEqual([]);
    expect(idxs([null, null, null])).toEqual([]);
  });
});

describe('Chart · 缺周沿用：画线层（平滑 / 阶梯）与空心点', () => {
  it('平滑模式 + 开启：单周缺口被填成水平实线（无虚线桥），沿用周出一枚空心点', async () => {
    const { container } = render(<Chart {...baseProps} series={[own([1000, null, 980, 970, 960]), comp()]} lineShape="smooth" carrySingleGap /> as ReactElement);
    await waitForGeom(container);
    expect(bridgePaths(container)).toHaveLength(0);
    // 我司线 5 桶 4 段：i0→i1（持有段）与 i1→i2 两段都以沿用锚点为端点；
    // 持有段四个控制点同高 = 严格水平直线
    const paths = ownPaths(container);
    expect(paths).toHaveLength(4);
    const hold = paths[0].split(/[ ]+/).map(Number).filter((v) => !Number.isNaN(v));
    expect(hold[1]).toBeCloseTo(hold[3], 3);
    expect(hold[3]).toBeCloseTo(hold[5], 3);
    expect(hold[5]).toBeCloseTo(hold[7], 3);
    // 空心点：白芯 + 我司线色描边，落在我司线 i=1
    const circles = carriedCircles(container);
    expect(circles).toHaveLength(1);
    expect(circles[0].getAttribute('data-carried-week')).toBe(`${OWN}|1`);
    expect(circles[0].getAttribute('fill')).toBe('#ffffff');
    expect(circles[0].getAttribute('stroke')).toBe('#c7000b');
  });

  it('平滑模式 + 关闭（缺省）：同一缺口仍是一条虚线桥，无空心点', async () => {
    const { container } = render(<Chart {...baseProps} series={[own([1000, null, 980, 970, 960]), comp()]} lineShape="smooth" /> as ReactElement);
    await waitForGeom(container);
    expect(bridgePaths(container)).toHaveLength(1);
    expect(marksLayer(container)).toBeNull();
  });

  it('连续两周缺口即使开启也不沿用：照旧虚线桥、无空心点', async () => {
    const { container } = render(<Chart {...baseProps} series={[own([1000, null, null, 970, 960]), comp()]} lineShape="smooth" carrySingleGap /> as ReactElement);
    await waitForGeom(container);
    expect(bridgePaths(container)).toHaveLength(1);
    expect(carriedCircles(container)).toHaveLength(0);
  });

  it('首周 / 末周缺口、一侧被隔离 → 开启也不沿用', async () => {
    for (const series of [own([null, 990, 980, 970, 960]), own([1000, 990, 980, 970, null]), own([1000, null, 980, 970, 960], { 2: 'quarantined' })]) {
      const { container, unmount } = render(<Chart {...baseProps} series={[series, comp()]} lineShape="smooth" carrySingleGap /> as ReactElement);
      await waitForGeom(container);
      expect(carriedCircles(container)).toHaveLength(0);
      unmount();
    }
  });

  it('阶梯模式 + 开启：单周缺口的桥改实线满不透明；关闭 = [4,4] 虚线；两周缺口开启仍虚线', async () => {
    type Line = { lineStyle: { type?: number[]; opacity?: number } };
    const bridgeOf = (): Line[] => ((lastSetOption() as { series: unknown[] }).series as Line[]).filter((s) => s?.lineStyle?.opacity !== undefined && s.lineStyle.opacity !== 0);

    const on = render(<Chart {...baseProps} series={[own([1000, null, 980, 970, 960]), comp()]} lineShape="step" carrySingleGap /> as ReactElement);
    await waitForGeom(on.container);
    let bridge = bridgeOf();
    expect(bridge).toHaveLength(1);
    expect(bridge[0].lineStyle.type).toBeUndefined();
    expect(bridge[0].lineStyle.opacity).toBe(1);
    expect(carriedCircles(on.container)).toHaveLength(1);
    on.unmount();

    const off = render(<Chart {...baseProps} series={[own([1000, null, 980, 970, 960]), comp()]} lineShape="step" /> as ReactElement);
    await waitForGeom(off.container);
    bridge = bridgeOf();
    expect(bridge).toHaveLength(1);
    expect(bridge[0].lineStyle.type).toEqual([4, 4]);
    expect(marksLayer(off.container)).toBeNull();
    off.unmount();

    const two = render(<Chart {...baseProps} series={[own([1000, null, null, 970, 960]), comp()]} lineShape="step" carrySingleGap /> as ReactElement);
    await waitForGeom(two.container);
    bridge = bridgeOf();
    expect(bridge).toHaveLength(1);
    expect(bridge[0].lineStyle.type).toEqual([4, 4]);
    expect(carriedCircles(two.container)).toHaveLength(0);
  });

  it('只看 RRP（不显示折后价）时开启也不沿用：RRP 参照线不沿用', async () => {
    const { container } = render(
      <Chart {...baseProps} series={[own([1000, null, 980, 970, 960]), comp()]} lineShape="smooth" carrySingleGap priceTypes={{ discounted: false, rrp: true }} /> as ReactElement,
    );
    await waitForGeom(container);
    expect(marksLayer(container)).toBeNull();
  });

  it('沿用值不进派生计算：开启只多出沿用桥与空心点——series.points 仍缺采，喂给 ECharts 的主线数据与标签逐字不变', async () => {
    const series = [own([1000, null, 980, 970, 960]), comp()];
    type Line = { connectNulls?: boolean; data: { value: number | null; label: { show: boolean } }[] };
    const mainOf = async (carry: boolean): Promise<Line[]> => {
      const { container, unmount } = render(<Chart {...baseProps} series={series} lineShape="step" carrySingleGap={carry} /> as ReactElement);
      await waitForGeom(container);
      unmount();
      // 主线 = connectNulls:false 的系列；缺采桥（connectNulls:true）另行断言
      return (lastSetOption() as { series: Line[] }).series.filter((s) => !s.connectNulls);
    };
    const off = await mainOf(false);
    const on = await mainOf(true);
    expect(JSON.stringify(on)).toBe(JSON.stringify(off));
    // 沿用周在数据层仍是 null、不出生标
    expect(on[0].data[1].value).toBeNull();
    expect(on[0].data[1].label.show).toBe(false);
    // 数据点本身没被改写
    expect(series[0].points[1].price).toBeNull();
    expect(series[0].points[1].missing).toBe(true);
  });
});

describe('Chart · 缺周沿用：悬停卡', () => {
  /** 悬停卡主体 = 表头行（含「周环比」）的上一级容器；行名口径 = 品牌全名 + 曲线名（去品牌前缀、去 GB） */
  const tipCard = (): HTMLElement => screen.getByText('周环比').parentElement!.parentElement!;

  it('开启：悬停到沿用周，该行照出上一周价格并标「沿用」，不出环比胶囊', async () => {
    const { container } = render(<Chart {...baseProps} series={[own([1000, null, 980, 970, 960]), comp()]} lineShape="smooth" carrySingleGap /> as ReactElement);
    await waitForGeom(container);
    hoverColumn(container, 1);
    const tag = screen.getByTestId('tip-carried-tag');
    expect(tag.textContent).toBe('沿用');
    const row = tag.closest('div')!; // 该行容器
    expect(row.textContent).toContain('Huawei Mate 70 12');
    expect(row.textContent).not.toContain('%'); // 不出「±0.0%」之类环比胶囊
    // 价格格带沿用标记，口径 = 上一周真实价 1000
    const carriedCell = document.querySelector('[data-carried="true"]') as HTMLElement | null;
    expect(carriedCell).toBeTruthy();
    expect(carriedCell!.textContent).toContain('1,000');
    // 对比行当周有实价，照常在卡内
    expect(tipCard().textContent).toContain('Apple iPhone 17 128');
    expect(screen.queryByText('±0.0%')).toBeNull();
  });

  it('关闭：悬停到同一周，缺采的我司行不出（与改造前一致），对比行照常', async () => {
    const { container } = render(<Chart {...baseProps} series={[own([1000, null, 980, 970, 960]), comp()]} lineShape="smooth" /> as ReactElement);
    await waitForGeom(container);
    hoverColumn(container, 1);
    expect(document.querySelector('[data-carried="true"]')).toBeNull();
    expect(screen.queryByTestId('tip-carried-tag')).toBeNull();
    expect(tipCard().textContent).not.toContain('Mate 70');
    expect(tipCard().textContent).toContain('Apple iPhone 17 128');
  });

  it('阶梯模式同样出沿用行', async () => {
    const { container } = render(<Chart {...baseProps} series={[own([1000, null, 980, 970, 960]), comp()]} lineShape="step" carrySingleGap /> as ReactElement);
    await waitForGeom(container);
    hoverColumn(container, 1);
    expect(screen.getByTestId('tip-carried-tag').textContent).toBe('沿用');
  });
});
