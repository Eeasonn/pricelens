// ============================================================
// 2026-12-02 第六轮（Eason 十一条，子代理 A 图表侧）回归：
// E2 价差基准默认第一个值（defaultBaselineKeyOf + ColumnsView 接线）；
// E6 面板 / 列显隐（至少留一张）+「‹ ›」换位按钮 + 列顶带只在分列视图可见列 ≥ 2 时用；
// E7 产品组药丸无品牌词（hidePillBrand 接线）+ 传播名进入药丸名；折行行数估算；
// E9 小图模式（不渲染悬停浮卡、出窄提示、只标最新时点价、标签 halo）。
// Chart / PriceTrend / ColumnsView 用桩或 mock 取数，行为断言落在 props 与 DOM 上。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';

import * as ChartModule from '../Chart';
import PriceTrend from '../index';
import ColumnsView, { defaultBaselineKeyOf } from '../ColumnsView';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import { seriesPillMetaOf, tipBandLinesOf } from '../chartModel';
import { waitForGeom } from './chartTestUtils';
import { lastSetOption } from './echartsStub';
import type { Series, SeriesPoint } from '../../../dataModel/types';
import type { ColumnGroup } from '../columnsModel';
import type { MainProduct, ProductSelection } from '../../../state/filtersTypes';

vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));

// ---------- 通用桩 ----------

/** RO 桩派发的容器宽（测试按场景改写：窄图模式 = 250） */
let roW = 900;
class ROStub {
  private cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) { this.cb = cb; }
  observe(el: Element): void {
    setTimeout(() => this.cb([{ target: el, contentRect: { width: roW } } as ResizeObserverEntry], this as unknown as ResizeObserver), 0);
  }
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ROStub as unknown as typeof ResizeObserver;
}

const pts = (n: number, base: number): SeriesPoint[] =>
  Array.from({ length: n }, (_, i) => ({
    bucketId: `2026${20 + i}`,
    xLabel: `05-0${i + 1}`,
    anchorDate: `2026-05-0${i + 1}`,
    rrp: base + 100,
    price: base + i * 10,
    missing: false,
    offer: null,
    url: '',
    shopName: null,
  }));

const mkSeries = (key: string, brand: string, label: string, base: number): Series => ({
  key,
  isOwn: key.startsWith('own-'),
  brand,
  label,
  skuIds: [],
  color: '#3b82f6',
  points: pts(6, base),
  platform: null,
  channelBadge: null,
});

const chartBase = {
  granularity: 'week' as const,
  currency: 'usd' as const,
  priceTypes: { discounted: true, rrp: false },
  gridLeft: 60,
  gridTop: 36,
  tipMode: 'wow' as const,
};

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  roW = 900;
});

// ---------- E2 + E4：纯函数 ----------

describe('第六轮 E2/E4：价差基准默认第一个值 · 带内折行估算', () => {
  it('defaultBaselineKeyOf = 该列可见系列里的第一个产品；空列 = null', () => {
    const a = mkSeries('m-a__12GB', 'HUAWEI', 'HUAWEI A', 900);
    const b = mkSeries('m-b__12GB', 'APPLE', 'iPhone B', 1000);
    expect(defaultBaselineKeyOf([a, b])).toBe('m-a__12GB');
    expect(defaultBaselineKeyOf([b, a])).toBe('m-b__12GB');
    expect(defaultBaselineKeyOf([])).toBeNull();
  });

  it('tipBandLinesOf：单行放得下 = 1 行；放不下按可用宽折行；可用宽未知（≤0）或空名 = 1 行兜底', () => {
    expect(tipBandLinesOf({ name: 'Mate 70' }, 400)).toBe(1);
    expect(tipBandLinesOf({ name: 'ABCDEFGHIJKLMN' }, 78)).toBe(2); // 95.48px 文字 / 54px 可用
    expect(tipBandLinesOf({ name: 'Mate 70 Pro Max', cfg: '12+256 GB' }, 0)).toBe(1);
    expect(tipBandLinesOf({ name: '' }, 400)).toBe(1);
  });
});

// ---------- E7：产品组药丸无品牌词 + 传播名 ----------

describe('第六轮 E7：产品组药丸无品牌词 + 传播名', () => {
  it('hidePillBrand：产品组（合并图）传入后，没维护传播名的型号药丸不再出现品牌词段（色点仍在）', async () => {
    const s: Series = { ...mkSeries('own-huawei-ax1__std__x', 'HUAWEI', 'HUAWEI AX1', 900), skuIds: ['own-huawei-ax1__std__x'] };
    // 该型号没维护传播名：元信息仍带品牌词（分列档位视图要用）
    expect(seriesPillMetaOf(s).brandWord).toBe('Huawei');
    const { container } = render(<RealChart {...chartBase} series={[s]} nameZoneWidth={188} hidePillBrand /> as ReactElement);
    await waitForGeom(container);
    expect(screen.getAllByTestId('name-pill-text').length).toBeGreaterThan(0);
    expect(document.querySelector('[data-testid="name-pill-brand"]')).toBeNull();
  });

  it('传播名：维护了传播名的型号 = 元信息用传播名原文、brandWord 置空（任何模式都不叠品牌词）', () => {
    // 真实数据：cmp-honor-earbuds-x10-lite 已维护传播名「Honor Earbuds X10 Lite」
    const s: Series = { ...mkSeries('cmp-honor-earbuds-x10-lite__std__x', 'HONOR', 'HONOR Earbuds X10 Lite', 900), skuIds: ['cmp-honor-earbuds-x10-lite__std__x'] };
    const meta = seriesPillMetaOf(s);
    expect(meta.name).toBe('Honor Earbuds X10 Lite');
    expect(meta.brandWord).toBeNull();
  });
});

// ---------- E9：小图模式 ----------

describe('第六轮 E9：小图 / 窄图', () => {
  function hoverColumn(container: HTMLElement, col = 0, n = 6): void {
    const plotLeft = 60;
    const plotWidth = roW - 60 - 24;
    const colW = plotWidth / n;
    fireEvent.mouseMove(container.firstElementChild as Element, { clientX: plotLeft + colW * (col + 0.5), clientY: 200 });
  }

  // 复核拆档（主代理）：Eason 两句话分开落——「小图表模式下只显示最新时间价格」= 小图（绘图区 < 300）只改标签、浮卡照常；
  // 「分辨率极端场景…直接不展示[卡片]，框内提示」= 窄图（绘图区 < 150 或容器 < 230）才不浮卡。
  it('小图（绘图区 166 < 300、容器 250 ≥ 230）：浮卡照常跟随鼠标，不出发窄提示', async () => {
    roW = 250;
    const s = mkSeries('own-a__1', 'HUAWEI', 'HUAWEI A', 900);
    const { container } = render(<RealChart {...chartBase} series={[s]} /> as ReactElement);
    await waitForGeom(container);
    hoverColumn(container);
    expect(document.querySelector('[data-testid="tip-row"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="tip-narrow-hint"]')).toBeNull();
  });

  it('窄图（容器 < 230）：悬停不渲染浮卡，改出 tip-narrow-hint 窄提示', async () => {
    roW = 200;
    const s = mkSeries('own-a__1', 'HUAWEI', 'HUAWEI A', 900);
    const { container } = render(<RealChart {...chartBase} series={[s]} /> as ReactElement);
    await waitForGeom(container);
    hoverColumn(container);
    expect(document.querySelector('[data-testid="tip-row"]')).toBeNull();
    expect(screen.getByTestId('tip-narrow-hint').textContent).toContain('窗口较窄');
  });

  it('正常宽度（绘图区 ≥ 300）：标签维持调用方口径（精简 = 最高 / 最低 / 最新）', async () => {
    roW = 900;
    const s = mkSeries('own-a__1', 'HUAWEI', 'HUAWEI A', 900);
    const { container } = render(<RealChart {...chartBase} series={[s]} labelMode="compact" /> as ReactElement);
    await waitForGeom(container);
    const opt = lastSetOption() as { series: { data: { label: { show: boolean } }[] }[] };
    const shown = opt.series[0].data.filter((d) => d.label.show);
    expect(shown.length).toBeGreaterThan(1); // 不再被强制只留最新
  });

  it('窄图价格标签：每系列只标最新时点（精简口径 + 不标极值）；全部标签带白描边 halo', async () => {
    roW = 250;
    const s = mkSeries('own-a__1', 'HUAWEI', 'HUAWEI A', 900);
    const { container } = render(<RealChart {...chartBase} series={[s]} labelMode="detail" /> as ReactElement);
    await waitForGeom(container);
    const opt = lastSetOption() as { series: { data: { label: { show: boolean; textBorderColor?: string } }[] }[] };
    const data = opt.series[0].data;
    const shown = data.map((d, i) => [i, d.label.show] as const).filter(([, show]) => show);
    expect(shown).toHaveLength(1);
    expect(shown[0][0]).toBe(data.length - 1); // 最新时点
    for (const d of data) {
      if (d.label.show) expect(d.label.textBorderColor).toBe('#fff'); // halo 避线（E9②）
    }
  });
});

// ---------- E6：分离面板显隐 / 换位（PriceTrend 接线，Chart 桩捕获 props） ----------

const harness = vi.hoisted(() => ({
  mains: [] as unknown[] as MainProduct[],
  chartProps: [] as Record<string, unknown>[],
  /** 共享 Y 轴列每轮 props（列顶带行数回传后轴刻度下移的断言用） */
  axisProps: [] as Record<string, unknown>[],
  noop: vi.fn(),
  /** 覆盖 useFilters 的 state 字段（如 columns.layout = 摆位）；每个用例前清空 */
  stateOver: {} as Record<string, unknown>,
}));

vi.mock('../../../dataModel/aggregate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/aggregate')>();
  const stubBuildSeries = (q: { groups: { modelId: string; romram: string }[] }) =>
    q.groups.map((g) => ({
      key: `${g.modelId}__${g.romram.replace(/\s+/g, '')}`,
      isOwn: g.modelId.startsWith('HUA'),
      brand: g.modelId.startsWith('HUA') ? 'HUAWEI' : 'APPLE',
      label: `${g.modelId} ${g.romram}`,
      skuIds: ['sku'],
      color: g.modelId.startsWith('HUA') ? '#c7000b' : '#1d1d1f',
      points: [{ bucketId: '202642', xLabel: '10-14', anchorDate: '2026-10-14', rrp: 1000, price: 900, missing: false, offer: null, url: '', shopName: null }],
      platform: null,
      channelBadge: null,
    }));
  return { ...actual, buildSeries: stubBuildSeries };
});

vi.mock('../../../state/FiltersContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../state/FiltersContext')>();
  const actions = new Proxy({}, { get: () => harness.noop });
  return {
    ...actual,
    useFilters: () => ({ state: { ...actual.defaultFilters, ...harness.stateOver, mains: harness.mains as MainProduct[] }, actions }),
  };
});

vi.mock('../Chart', async (importOriginal) => {
  const real = await importOriginal<typeof import('../Chart')>();
  return {
    ...real,
    tipTopBandHeightOf: (rows: number) => 44 + 18 * Math.max(1, rows),
    // 默认导出换成捕获桩（PriceTrend / ColumnsView 接线断言用）；真实组件经 __RealChart__ 取
    default: (p: Record<string, unknown>) => {
      harness.chartProps.push(p);
      return null;
    },
    __RealChart__: real.default,
  };
});
const RealChart = (ChartModule as unknown as { __RealChart__: typeof import('../Chart').default }).__RealChart__;

vi.mock('../SplitAxisColumn', async (importOriginal) => {
  const real = await importOriginal<typeof import('../SplitAxisColumn')>();
  return {
    ...real,
    // 真组件照常渲染，只记一份 props
    default: (p: Record<string, unknown>) => {
      harness.axisProps.push(p);
      return real.default(p as never);
    },
  };
});

const panelCard = (id: string, modelId: string): MainProduct => ({
  id,
  main: { modelId, romram: '12GB+256GB', skuIds: ['sku'], platform: null },
  compares: [],
});

/** 每个面板最后一轮 props（按 windowKey 归并；面板 windowKey = 三段） */
const latestPanels = (): Record<string, Record<string, unknown>> => {
  const out: Record<string, Record<string, unknown>> = {};
  for (const p of harness.chartProps) {
    if (typeof p.windowKey === 'string' && p.windowKey.split(':').length >= 3) out[p.windowKey] = p;
  }
  return out;
};

describe('第六轮 E6：分离面板显隐 / 换位', () => {
  beforeEach(() => {
    sessionStorage.clear();
    harness.chartProps = [];
    harness.mains = [panelCard('c1', 'HUA-A'), panelCard('c2', 'HUA-B')];
  });

  it('每张面板都有常显「眼睛 + ‹ ›」按钮；‹ 在第一张禁用', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    expect(screen.getByTestId('panel-hide-c1')).toBeTruthy();
    expect(screen.getByTestId('panel-hide-c2')).toBeTruthy();
    expect(screen.getByTestId('panel-move-prev-c1')).toHaveProperty('disabled', true);
    expect(screen.getByTestId('panel-move-next-c1')).toHaveProperty('disabled', false);
  });

  it('按图隐藏合并入图例：隐藏后面板从图上消失、图例标「隐藏 N 图」，支持在图例内逐张或全部恢复', async () => {
    const { container } = render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    harness.chartProps = [];
    fireEvent.click(screen.getByTestId('panel-hide-c1'));
    const panels = latestPanels();
    expect(Object.keys(panels).some((k) => k.endsWith(':c1'))).toBe(false);
    expect(Object.keys(panels).some((k) => k.endsWith(':c2'))).toBe(true);
    expect(screen.queryByTestId('panels-show-all')).toBeNull();
    expect(screen.getByTestId('legend-tools-trigger').textContent).toContain('隐藏 1 图');
    fireEvent.click(screen.getByTestId('legend-tools-trigger'));
    const restoreChip = await screen.findByTestId('legend-restore-chart-c1');
    fireEvent.click(restoreChip);
    await waitFor(() => expect(container.querySelectorAll('[data-testid^="panel-hide-"]').length).toBe(2));
    expect(screen.getByTestId('legend-tools-trigger').textContent).not.toContain('隐藏');
  });

  it('至少保留一张可见：只剩一张时其隐藏按钮禁用（不可隐藏最后一张）', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.click(screen.getByTestId('panel-hide-c1'));
    expect(screen.getByTestId('panel-hide-c2')).toHaveProperty('disabled', true);
  });

  it('「‹ ›」换位：点第二张的 ‹ 后两张面板顺序对调（DOM 顺序）', () => {
    const { container } = render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const orderOf = (): string[] =>
      Array.from(container.querySelectorAll('[data-testid^="panel-hide-"]')).map((el) => el.getAttribute('data-testid')!);
    expect(orderOf()).toEqual(['panel-hide-c1', 'panel-hide-c2']);
    fireEvent.click(screen.getByTestId('panel-move-prev-c2'));
    expect(orderOf()).toEqual(['panel-hide-c2', 'panel-hide-c1']);
  });

  it('‹ › 连续换位按当前显示顺序累计；邻居是隐藏面板时越过它交换（2026-12-04 审计 B-01）', () => {
    harness.mains = [panelCard('c1', 'HUA-A'), panelCard('c2', 'HUA-B'), panelCard('c3', 'HUA-C')];
    const { container } = render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const orderOf = (): string[] =>
      Array.from(container.querySelectorAll('[data-testid^="panel-hide-"]')).map((el) => el.getAttribute('data-testid')!.replace('panel-hide-', ''));
    expect(orderOf()).toEqual(['c1', 'c2', 'c3']);
    // 同一张连点两次 ›：持续右移（此前第二次从基础序重算 = 没变化）
    fireEvent.click(screen.getByTestId('panel-move-next-c1'));
    expect(orderOf()).toEqual(['c2', 'c1', 'c3']);
    fireEvent.click(screen.getByTestId('panel-move-next-c1'));
    expect(orderOf()).toEqual(['c2', 'c3', 'c1']);
    // 已到最右：按钮禁用
    expect(screen.getByTestId('panel-move-next-c1')).toHaveProperty('disabled', true);
    // 隐藏中间一张后，c1 的 › 越过隐藏的 c2 与 c3 交换（此前邻居是隐藏面板时点了没动）
    fireEvent.click(screen.getByTestId('panel-move-prev-c1'));
    fireEvent.click(screen.getByTestId('panel-hide-c3'));
    expect(orderOf()).toEqual(['c2', 'c1']);
    fireEvent.click(screen.getByTestId('panel-move-next-c2'));
    expect(orderOf()).toEqual(['c1', 'c2']);
  });

  it('产品组图例按产品组分类并按唯一系列计数（共享竞品不重复计、无重复 key）', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const shared: ProductSelection = { modelId: 'APPLE-X', romram: '12GB+256GB', skuIds: [], platform: null };
    harness.mains = [
      { ...panelCard('c1', 'HUA-A'), compares: [shared] },
      { ...panelCard('c2', 'HUA-B'), compares: [shared] },
    ];
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.click(screen.getByTestId('legend-tools-trigger'));
    const sections = await screen.findAllByTestId('legend-section');
    expect(sections).toHaveLength(2);
    expect(screen.getByText(/2 组 · 共 3 条/)).toBeTruthy();
    expect(screen.getAllByTestId('legend-main-tag')).toHaveLength(2);
    const dupKeys = errSpy.mock.calls.filter((args) => args.some((a) => typeof a === 'string' && a.includes('same key')));
    expect(dupKeys).toHaveLength(0);
    errSpy.mockRestore();
  });

  it('隐藏后删掉那张面板 / 换选品：图例「隐藏 N 图」与计数只算当前还存在的卡，旧隐藏记录被裁掉（2026-12-04 审计 B-05）', async () => {
    harness.mains = [panelCard('c1', 'HUA-A'), panelCard('c2', 'HUA-B'), panelCard('c3', 'HUA-C')];
    const { rerender } = render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.click(screen.getByTestId('panel-hide-c2'));
    expect(screen.getByTestId('legend-tools-trigger').textContent).toContain('隐藏 1 图');
    harness.mains = [panelCard('c1', 'HUA-A'), panelCard('c3', 'HUA-C')];
    rerender(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    await waitFor(() => expect(screen.getByTestId('legend-tools-trigger').textContent).not.toContain('隐藏'));
    expect(JSON.parse(sessionStorage.getItem('LPL3.view.dashboard.panelHidden') ?? '[]')).toEqual([]);
  });

  it('只剩的那张正好带着旧隐藏记录：隐藏记录自动去掉——不再靠「全隐藏兜底」显示（2026-12-04 审计 B-07）', async () => {
    harness.mains = [panelCard('c1', 'HUA-A'), panelCard('c2', 'HUA-B'), panelCard('c3', 'HUA-C')];
    const { rerender } = render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.click(screen.getByTestId('panel-hide-c1'));
    fireEvent.click(screen.getByTestId('panel-hide-c2'));
    expect(screen.getByTestId('legend-tools-trigger').textContent).toContain('隐藏 2 图');
    harness.mains = [panelCard('c1', 'HUA-A')];
    rerender(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    await waitFor(() => expect(screen.getByTestId('legend-tools-trigger').textContent).not.toContain('隐藏'));
    expect(JSON.parse(sessionStorage.getItem('LPL3.view.dashboard.panelHidden') ?? '[]')).toEqual([]);
  });
});

// ---------- E6 + E2：分列视图（ColumnsView 接线） ----------

// 只替换翻页钩子（jsdom 没有布局）；slotTrackFlush「轨道是否停在卡片贴左缘」用真的——
// 分图「轴同步」停靠位的显隐靠它，下面按 scrollLeft 逐档断言
vi.mock('../../../components/ProductPicker/useSlotNavigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../components/ProductPicker/useSlotNavigation')>()),
  useSlotNavigation: (_count: number, externalRef?: { current: HTMLDivElement | null }) => ({
    trackRef: externalRef ?? { current: null },
    // 真钩子的 setTrackRef 会把轨道节点写回调用方的引用；分图的滚动回调靠这个引用判断「是否停在卡片贴左缘」
    setTrackRef: (node: HTMLDivElement | null): void => {
      if (externalRef) externalRef.current = node;
    },
    offset: 0,
    capacity: 3,
    canPrevious: false,
    canNext: false,
    rangeText: '',
    go: vi.fn(),
    onScroll: vi.fn(),
  }),
}));

describe('第六轮 E6+E2：分列视图（品牌）', () => {
  const groups: ColumnGroup[] = [
    { key: 'brand|HUAWEI', label: 'Huawei', brand: 'HUAWEI', sels: [{ modelId: 'm-huawei-a', romram: '12GB+256GB', skuIds: [], platform: null }] },
    { key: 'brand|APPLE', label: 'Apple', brand: 'APPLE', sels: [{ modelId: 'm-apple-b', romram: '12GB+256GB', skuIds: [], platform: null }] },
  ];

  beforeEach(() => {
    sessionStorage.clear();
    harness.chartProps = [];
  });

  it('可见列 ≥ 2：每列钉列顶带（tipBand top，行数 ≥ 1）；图上不出价差列（2026-12-02 品牌显示下删除），明细每列默认基准 = 该列第一个产品（E2）', async () => {
    const tableGroups: { key: string; mainKey: string | null }[] = [];
    render(<SlotUiProvider><ColumnsView groups={groups} onSeriesWindow={(g) => { tableGroups.length = 0; tableGroups.push(...g.map((x) => ({ key: x.id, mainKey: x.mainKey }))); }} /></SlotUiProvider>);
    await waitFor(() => expect(harness.chartProps.length).toBeGreaterThan(0));
    const bandProps = harness.chartProps.filter((p) => p.tipBand === 'top');
    expect(bandProps.length).toBeGreaterThanOrEqual(2);
    // 2026-12-04（Eason「卡片高度要自适应，可以再小一点」）：卡片行数不再由布局层按「列宽 − 300」
    // 估折行后传入，而是每张图按真实卡宽精算后经 onTipBandRows 回传；tipBandRows 是回传的最大值
    //（带位行数，首帧还没有列回传 = 0）——2026-12-04 审计 B-13：带位各列统一、卡片各自定高
    for (const p of bandProps) {
      expect(p.tipBandRows).toBe(0);
      expect(typeof p.onTipBandRows).toBe('function');
    }
    // 共享 Y 轴刻度跟着回传的最大行数下移：两列分别报 2 行 / 5 行 → 轴按 5 行（44 + 18×5）
    const axisTopBefore = harness.axisProps[harness.axisProps.length - 1]?.panelGridTop as number;
    const [colA, colB] = bandProps;
    act(() => {
      (colA.onTipBandRows as (r: number) => void)(2);
      (colB.onTipBandRows as (r: number) => void)(5);
    });
    const axisTopAfter = harness.axisProps[harness.axisProps.length - 1]?.panelGridTop as number;
    // 回传前按 0 行兜底（44 + 18×1）；回传后 = 44 + 18×5
    expect(axisTopAfter - axisTopBefore).toBe(18 * 4);
    // B-13（25956d1 回归）：两列回传 2 / 5 行后，两列拿到的带位行数都是 5——绘图区顶边与共享 Y 轴
    // 刻度逐像素对上；此前每列只按自己的行数定占位高，2 行的那列比轴高出 18 × 3 = 54px
    const tail = harness.chartProps.filter((p) => p.tipBand === 'top').slice(-2);
    expect(tail.map((p) => p.tipBandRows)).toEqual([5, 5]);
    act(() => {
      (colB.onTipBandRows as (r: number) => void)(1);
    });
    const axisTopMin = harness.axisProps[harness.axisProps.length - 1]?.panelGridTop as number;
    expect(axisTopMin - axisTopBefore).toBe(18 * (2 - 1)); // 取各列最大：2 行
    // 品牌显示下图上只有价格：不传价差基准 → 卡片不出价差列、没有基准线量尺。2026-12-03 Eason
    // 「区间模式在产品组 / 品牌 / 合并都要生效」：读数方式照传（三种模式共用会话态），
    // 量尺用 rangeRuler=false 显式关掉（每条线的变化写进各自名称药丸）
    expect(bandProps.every((p) => p.tipDiffBaseKey == null && p.rulerKey == null)).toBe(true);
    expect(bandProps.every((p) => p.rangeMode === 'extreme' && typeof p.onRangeMode === 'function' && p.rangeRuler === false)).toBe(true);
    // E2：明细每列默认基准 = 该列（可见）第一个产品
    await waitFor(() => expect(tableGroups.length).toBe(2));
    expect(tableGroups.find((g) => g.key === 'columns-brand|HUAWEI')?.mainKey).toBe('m-huawei-a__12GB+256GB');
    expect(tableGroups.find((g) => g.key === 'columns-brand|APPLE')?.mainKey).toBe('m-apple-b__12GB+256GB');
  });

  it('分列 ‹ › 换位按当前显示顺序累计、越过隐藏列（2026-12-04 审计 B-01）', async () => {
    const three: ColumnGroup[] = [...groups, { key: 'brand|SAMSUNG', label: 'Samsung', brand: 'SAMSUNG', sels: [{ modelId: 'm-samsung-c', romram: '12GB+256GB', skuIds: [], platform: null }] }];
    const { container } = render(<SlotUiProvider><ColumnsView groups={three} /></SlotUiProvider>);
    await waitFor(() => expect(harness.chartProps.length).toBeGreaterThan(0));
    const orderOf = (): string[] =>
      Array.from(container.querySelectorAll('[data-testid^="column-hide-"]')).map((el) => el.getAttribute('data-testid')!.replace('column-hide-', ''));
    expect(orderOf()).toEqual(['brand|HUAWEI', 'brand|APPLE', 'brand|SAMSUNG']);
    fireEvent.click(screen.getByTestId('column-move-next-brand|HUAWEI'));
    expect(orderOf()).toEqual(['brand|APPLE', 'brand|HUAWEI', 'brand|SAMSUNG']);
    // 此前第二次从「基础序 + 一次交换」重算 → 顺序不变
    fireEvent.click(screen.getByTestId('column-move-next-brand|HUAWEI'));
    expect(orderOf()).toEqual(['brand|APPLE', 'brand|SAMSUNG', 'brand|HUAWEI']);
    fireEvent.click(screen.getByTestId('column-hide-brand|SAMSUNG'));
    expect(orderOf()).toEqual(['brand|APPLE', 'brand|HUAWEI']);
    // APPLE 的 ›：下一个是隐藏的 SAMSUNG，越过它换到最右（此前点了没动）
    fireEvent.click(screen.getByTestId('column-move-next-brand|APPLE'));
    expect(orderOf()).toEqual(['brand|HUAWEI', 'brand|APPLE']);
  });

  it('换选品后，会话里旧列的隐藏记录不再计数、被裁掉（2026-12-04 审计 B-05）', async () => {
    sessionStorage.setItem('LPL3.view.columns.hiddenCols', JSON.stringify(['brand|GONE']));
    render(<SlotUiProvider><ColumnsView groups={groups} /></SlotUiProvider>);
    // 此前：按钮常驻「显示全部（1 列已隐藏）」，但没有任何列被隐藏
    await waitFor(() => expect(screen.queryByTestId('columns-show-all')).toBeNull());
    expect(JSON.parse(sessionStorage.getItem('LPL3.view.columns.hiddenCols') ?? 'null')).toEqual([]);
  });

  it('只剩的那一列正好带着旧隐藏记录（换选品后）：记录自动去掉，不靠兜底显示（2026-12-04 审计 B-07）', async () => {
    sessionStorage.setItem('LPL3.view.columns.hiddenCols', JSON.stringify(['brand|HUAWEI']));
    render(<SlotUiProvider><ColumnsView groups={[groups[0]]} /></SlotUiProvider>);
    // 此前：这一列靠「全隐藏兜底」显示，「显示全部（1 列已隐藏）」常驻、眼睛按钮禁用、摆位下整列无价格
    await waitFor(() => expect(screen.queryByTestId('columns-show-all')).toBeNull());
    expect(JSON.parse(sessionStorage.getItem('LPL3.view.columns.hiddenCols') ?? 'null')).toEqual([]);
    // 状态与界面一致：眼睛按钮的提示是「隐藏该列」（只剩一列时按既有规则禁用，不是「显示该列」）
    expect(screen.getByTestId('column-hide-brand|HUAWEI').getAttribute('aria-label')).toBe('隐藏该列');
  });

  it('隐藏到只剩 1 列：该列改为图内跟随鼠标浮卡（tipBand 撤销）；图例标「隐藏 1 图」并可在图例恢复；最后一张隐藏按钮禁用', async () => {
    render(<SlotUiProvider><ColumnsView groups={groups} /></SlotUiProvider>);
    await waitFor(() => expect(screen.getAllByTestId('columns-card').length).toBe(2));
    fireEvent.click(screen.getByTestId('column-hide-brand|HUAWEI'));
    await waitFor(() => {
      const alive = harness.chartProps.filter((p) => p.tipBand === undefined && typeof p.windowKey === 'string' && String(p.windowKey).split(':').length >= 3);
      expect(alive.length).toBeGreaterThan(0);
    });
    expect(screen.queryByTestId('columns-show-all')).toBeNull();
    expect(screen.getByTestId('legend-tools-trigger').textContent).toContain('隐藏 1 图');
    expect(screen.getByTestId('column-hide-brand|APPLE')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByTestId('legend-tools-trigger'));
    fireEvent.click(await screen.findByTestId('legend-restore-chart-brand|HUAWEI'));
    await waitFor(() => expect(screen.getAllByTestId('columns-card').length).toBe(2));
  });

  it('「‹ ›」换位：列卡顺序随点击对调', async () => {
    const { container } = render(<SlotUiProvider><ColumnsView groups={groups} /></SlotUiProvider>);
    await waitFor(() => expect(screen.getAllByTestId('columns-card').length).toBe(2));
    const orderOf = (): (string | null)[] =>
      Array.from(container.querySelectorAll('[data-testid^="column-move-prev-"]')).map((el) => el.getAttribute('data-testid'));
    expect(orderOf()).toEqual(['column-move-prev-brand|HUAWEI', 'column-move-prev-brand|APPLE']);
    fireEvent.click(screen.getByTestId('column-move-prev-brand|APPLE'));
    await waitFor(() => expect(orderOf()).toEqual(['column-move-prev-brand|APPLE', 'column-move-prev-brand|HUAWEI']));
  });
});

// ---------- 2026-12-02 工具行归一（Eason：不同显示模式下这一栏的功能、位置要一致） ----------

describe('工具行归一：品牌分列与产品组共用 ChartToolRow 的同一套槽位', () => {
  const groups: ColumnGroup[] = [
    { key: 'brand|HUAWEI', label: 'Huawei', brand: 'HUAWEI', sels: [{ modelId: 'm-huawei-a', romram: '12GB+256GB', skuIds: [], platform: null }] },
    { key: 'brand|APPLE', label: 'Apple', brand: 'APPLE', sels: [{ modelId: 'm-apple-b', romram: '12GB+256GB', skuIds: [], platform: null }] },
  ];
  /** jsdom 没有布局：「同一套位置」按工具行内的 DOM 先后断言 */
  const lastChart = (): Record<string, unknown> => [...harness.chartProps].reverse().find((p) => p.yScale) ?? {};
  const menuGroups = (): (string | null)[] =>
    screen.getAllByRole('group').map((g) => g.getAttribute('aria-label')).filter((n) => n === '图层' || n === '标注' || n === '视图');

  beforeEach(() => {
    sessionStorage.clear();
    harness.chartProps = [];
    harness.stateOver = {};
    harness.mains = [panelCard('c1', 'HUA-A'), panelCard('c2', 'HUA-B')];
  });

  it('两种模式槽位同序：齿轮 → 显示 →（品牌：展示）→ 阶梯平滑 ‖ 右簇（靠右）显示全部 → 翻页 → 图例 → 缺周沿用 → ⋮；「轴同步」停在时间轨一侧；纠错模式已删除', async () => {
    // 每次调用时取当前工具行（两个视图先后各渲染一次）
    const before = (a: Element, b: Element): void => {
      const all = Array.from(screen.getByTestId('chart-tool-row').querySelectorAll('*'));
      expect(all.indexOf(a)).toBeGreaterThanOrEqual(0);
      expect(all.indexOf(b)).toBeGreaterThanOrEqual(0);
      expect(all.indexOf(a)).toBeLessThan(all.indexOf(b));
    };
    /** 右簇里一项叫什么：自己的 testid → 内部第一个 testid → 自己 / 内部的 aria-label */
    const tag = (el: Element): string | null =>
      el.getAttribute('data-testid') ?? el.querySelector('[data-testid]')?.getAttribute('data-testid') ?? el.getAttribute('aria-label') ?? el.querySelector('[aria-label]')?.getAttribute('aria-label') ?? null;
    const rightTags = (): (string | null)[] => Array.from(screen.getByTestId('chart-tool-right').children).map(tag);

    // 产品组（分图）
    const pg = render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    await waitFor(() => expect(screen.getByTestId('chart-tool-row')).toBeTruthy());
    const pgRow = within(screen.getByTestId('chart-tool-row'));
    before(screen.getByRole('button', { name: '图表显示设置' }), screen.getByTestId('chart-display-basis'));
    before(screen.getByTestId('chart-display-basis'), pgRow.getByText('平滑', { exact: true }));
    expect(pgRow.queryByText('趋势', { exact: true })).toBeNull(); // 「展示」是品牌形态自己的控件
    // 纠错模式已删除（2026-12-02 第十轮 Eason）
    expect(screen.queryByTestId('fix-mode-rail')).toBeNull();
    expect(screen.queryByTestId('fix-mode-enter')).toBeNull();
    expect(screen.queryByTestId('fix-mode-bar')).toBeNull();
    // 右簇（靠右）：翻页 → 图例 → 缺周沿用 → ⋮（没有「显示全部」时翻页是右簇第一项；2026-12-09 Eason「缺周延用的功能放出来放到图例右边」）
    expect(rightTags()).toEqual(['slot-previous', 'legend-tools', 'carry-gap-toggle', '更多显示选项']);
    // 「轴同步」不在工具行（2026-12-03 Eason：拉齐模式与品牌分列同版式，最左侧唯一共享 Y 轴，
    // 「轴同步」停在左轴列底部、时间轨同一行；点一下 = 开 / 关）
    const pgSync = screen.getByRole('button', { name: '轴同步' });
    expect(screen.getByTestId('chart-tool-row').contains(pgSync)).toBe(false);
    const pgDock = screen.getByTestId('axis-sync-dock');
    expect(pgDock.contains(pgSync)).toBe(true);
    expect(screen.getByTestId('split-shared-y-axis').contains(pgDock)).toBe(true);
    const pressedBefore = pgSync.getAttribute('aria-pressed');
    fireEvent.click(pgSync);
    expect(screen.getByRole('button', { name: '轴同步' }).getAttribute('aria-pressed')).not.toBe(pressedBefore);
    // 翻页钩子按「滚动容器的直接子元素 = 卡片」定位目标：卡片外面不能再包一层
    // （12-01 翻页进分图起卡片外多包了一层 → 点 › 只改范围文字、轨道不滚；第九轮修）
    const track = pg.container.querySelector('.price-trend-split-scroll') as HTMLElement;
    const kids = Array.from(track.children);
    expect(kids.length).toBe(2);
    for (const k of kids) expect(k.querySelector('[data-testid^="panel-hide-"]')).toBeTruthy();
    // 在齿轮取消「分图 Y 轴拉齐」后，左共享轴列隐藏，「轴同步」切回轨道左下角浮动停靠位：
    // 滚离卡片贴左缘 → 淡出不可点，滚回 → 淡入
    fireEvent.click(screen.getByRole('button', { name: '图表显示设置' }));
    const yAlignCb = await screen.findByLabelText('分图 Y 轴拉齐');
    fireEvent.click(yAlignCb);
    await waitFor(() => expect(screen.queryByTestId('split-shared-y-axis')).toBeNull());
    track.scrollLeft = 300;
    fireEvent.scroll(track);
    await waitFor(() => expect(screen.getByTestId('axis-sync-dock').style.opacity).toBe('0'));
    expect(screen.getByTestId('axis-sync-dock').style.pointerEvents).toBe('none');
    track.scrollLeft = 0;
    fireEvent.scroll(track);
    await waitFor(() => expect(screen.getByTestId('axis-sync-dock').style.opacity).toBe('1'));
    expect(screen.getByTestId('axis-sync-dock').style.pointerEvents).toBe('auto');
    cleanup();
    harness.chartProps = [];

    // 品牌（分列）
    render(<SlotUiProvider><ColumnsView groups={groups} /></SlotUiProvider>);
    await waitFor(() => expect(screen.getAllByTestId('columns-card').length).toBe(2));
    const row = within(screen.getByTestId('chart-tool-row'));
    before(screen.getByRole('button', { name: '图表显示设置' }), screen.getByTestId('chart-display-basis'));
    before(screen.getByTestId('chart-display-basis'), row.getByText('趋势', { exact: true }));
    before(row.getByText('趋势', { exact: true }), row.getByText('平滑', { exact: true }));
    expect(screen.queryByTestId('fix-mode-rail')).toBeNull();
    expect(screen.queryByTestId('fix-mode-enter')).toBeNull();
    expect(rightTags()).toEqual(['slot-previous', 'legend-tools', 'carry-gap-toggle', '更多显示选项']);
    // 隐藏一列 → 图表控制合入图例，工具行不再插独立「显示全部」按钮
    fireEvent.click(screen.getByTestId('column-hide-brand|HUAWEI'));
    await waitFor(() => expect(screen.getByTestId('legend-tools-trigger').textContent).toContain('隐藏 1 图'));
    expect(screen.queryByTestId('columns-show-all')).toBeNull();
    expect(rightTags()).toEqual(['slot-previous', 'legend-tools', 'carry-gap-toggle', '更多显示选项']);
    // 「轴同步」：不在工具行；全页只出一枚，停在共享 Y 轴列里、轴的正下方（轴列的最后一个孩子）
    const syncs = screen.getAllByRole('button', { name: '轴同步' });
    expect(syncs.length).toBe(1);
    expect(screen.getByTestId('chart-tool-row').contains(syncs[0])).toBe(false);
    const brandDock = screen.getByTestId('axis-sync-dock');
    expect(brandDock.contains(syncs[0])).toBe(true);
    expect(brandDock.style.position).toBe('relative');
    expect(brandDock.parentElement!.lastElementChild).toBe(brandDock);
    expect(brandDock.parentElement!.firstElementChild).not.toBe(brandDock);
  });

  it('品牌视图：齿轮 = 产品组同一颗（Y 轴范围 / 每格高度 / Y 刻度线 / 价格档位 / 自动压缩），改了就作用到品牌图', async () => {
    render(<SlotUiProvider><ColumnsView groups={groups} /></SlotUiProvider>);
    await waitFor(() => expect(screen.getAllByTestId('columns-card').length).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: '图表显示设置' }));
    for (const t of ['Y 轴范围', '每格高度', 'Y 刻度线', '价格档位', 'Y 轴自动压缩']) expect(screen.getByText(t)).toBeTruthy();
    // 阶梯 → 品牌图线形跟着变
    fireEvent.click(within(screen.getByTestId('chart-tool-row')).getByText('阶梯', { exact: true }));
    await waitFor(() => expect(lastChart().lineShape).toBe('step'));
    // 上限 +100 → 共享 Y 轴上沿抬高（两端各自吸附整格，下沿只可能更靠外、不会把数据挤出图）；「自适应」恢复
    const auto = lastChart().yScale as { min: number; max: number };
    fireEvent.click(screen.getByRole('button', { name: /^上限增加 \d+$/ }));
    await waitFor(() => expect((lastChart().yScale as { max: number }).max).toBeGreaterThan(auto.max));
    const raised = lastChart().yScale as { min: number; max: number };
    expect(raised.min).toBeLessThanOrEqual(auto.min);
    expect(screen.getByRole('button', { name: '恢复 Y 轴自适应' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '恢复 Y 轴自适应' }));
    await waitFor(() => expect((lastChart().yScale as { max: number }).max).toBeLessThan(raised.max));
  });

  it('品牌视图 ⋮ 与外置缺周沿用：⋮ 只列对品牌图生效的项（不再含缺周沿用），图例右侧「缺周沿用」按钮与产品组共用同一份会话态并直接作用到品牌图', async () => {
    render(<SlotUiProvider><ColumnsView groups={groups} /></SlotUiProvider>);
    await waitFor(() => expect(screen.getAllByTestId('columns-card').length).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: '更多显示选项' }));
    expect(menuGroups()).toEqual(['图层', '标注']); // 没有「视图」组：多平台对比 / 呈现方式品牌图没有
    const layer = screen.getByRole('group', { name: '图层' });
    expect(Array.from(layer.querySelectorAll('label')).map((el) => el.textContent)[0]).toBe('大促档期'); // 「量」不在
    for (const t of ['折后价', 'RRP']) expect(layer.textContent).toContain(t);
    expect(layer.textContent).not.toContain('缺周沿用');
    for (const t of ['量', '促销权益', '销毛率', '时点摘要', '多平台对比 →']) expect(screen.queryByText(t)).toBeNull();
    const mark = screen.getByRole('group', { name: '标注' });
    for (const t of ['价格显示', '价格变化提醒', '悬停比率']) expect(mark.textContent).toContain(t);
    fireEvent.click(screen.getByText('大促档期'));
    await waitFor(() => expect(lastChart().promoBandsOn).toBe(true));
    const carryBtn = screen.getByTestId('carry-gap-toggle');
    // 2026-12-10 Eason：缺周沿用默认打开并带清晰释义
    expect(carryBtn.getAttribute('aria-pressed')).toBe('true');
    expect(carryBtn.getAttribute('title')).toContain('沿用上一有效周价格');
    await waitFor(() => expect(lastChart().carrySingleGap).toBe(true));
    fireEvent.click(carryBtn);
    await waitFor(() => expect(lastChart().carrySingleGap).toBe(false));
    expect(carryBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(carryBtn);
    await waitFor(() => expect(lastChart().carrySingleGap).toBe(true));
    expect(carryBtn.getAttribute('aria-pressed')).toBe('true');
    // 与产品组共用同一批会话态键（切显示模式时设置跟着走）
    expect(JSON.parse(sessionStorage.getItem('LPL3.view.dashboard.promoBandsOn') ?? 'null')).toBe(true);
    expect(JSON.parse(sessionStorage.getItem('LPL3.view.dashboard.carryGap') ?? 'null')).toBe(true);
  });

  it('摆位：轴同步不出（没有时间轨，也没有停靠位）；阶梯平滑与缺周沿用不出；齿轮只剩对摆位生效的项；右簇翻页 → 图例 → ⋮ 同序', async () => {
    harness.stateOver = { columns: { groupBy: 'brand', baselineKey: null, layout: 'placement' } };
    render(<SlotUiProvider><ColumnsView groups={groups} /></SlotUiProvider>);
    await waitFor(() => expect(screen.getAllByTestId('placement-panel').length).toBe(2));
    expect(screen.queryByRole('button', { name: '轴同步' })).toBeNull();
    expect(screen.queryByTestId('axis-sync-dock')).toBeNull();
    expect(screen.queryByTestId('carry-gap-toggle')).toBeNull();
    expect(screen.queryByTestId('placement-time')).toBeNull();
    expect(screen.queryByTestId('placement-compare-select')).toBeNull();
    expect(screen.queryByTestId('placement-lastpriced-toggle')).toBeNull();
    expect(screen.queryByTestId('placement-missing')).toBeNull();
    const row = within(screen.getByTestId('chart-tool-row'));
    expect(row.queryByText('平滑', { exact: true })).toBeNull();
    const all = Array.from(screen.getByTestId('chart-tool-row').querySelectorAll('*'));
    const pos = (el: Element): number => all.indexOf(el);
    for (const el of [screen.getByRole('button', { name: '图表显示设置' }), screen.getByTestId('slot-previous'), screen.getByTestId('legend-tools'), screen.getByRole('button', { name: '更多显示选项' })]) {
      expect(pos(el)).toBeGreaterThanOrEqual(0);
    }
    expect(pos(screen.getByRole('button', { name: '图表显示设置' }))).toBeLessThan(pos(screen.getByTestId('slot-previous')));
    expect(pos(screen.getByTestId('slot-previous'))).toBeLessThan(pos(screen.getByTestId('legend-tools')));
    expect(pos(screen.getByTestId('legend-tools'))).toBeLessThan(pos(screen.getByRole('button', { name: '更多显示选项' })));
    fireEvent.click(screen.getByRole('button', { name: '图表显示设置' }));
    for (const t of ['Y 刻度线', '价格档位']) expect(screen.getByText(t)).toBeTruthy();
    for (const t of ['Y 轴范围', '每格高度', 'Y 轴自动压缩']) expect(screen.queryByText(t)).toBeNull();
  });
});
