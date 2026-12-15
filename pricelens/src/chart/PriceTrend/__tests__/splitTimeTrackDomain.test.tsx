// ============================================================
// 时间轨全域 = 数据全集（2026-12-03 Eason：「不能往前拉这是个问题，应该这个条的左边界是最早周才行」）
// 产品组分图 / 品牌分列的面板时间轨（SplitTimeTrack）此前把可调全域限定成筛选范围——默认只看
// 近 8 周时轨道只有 8 格，起点拉不到更早的周。契约：
//  · 两种多图视图的时间轨 lo / hi = 数据全集（左边界 = 最早周），筛选范围只是窗口的默认落点；
//  · 同步态拖两端 = 直接写筛选范围（adaptive:false + rangeStart / rangeEnd，与合并图底部拖块同语义）；
//  · 独立态只动本图窗口，且可以拉到筛选范围之前（不再被钳回 rangeStart），筛选范围不变。
// Chart 用桩捕获 props（ECharts 在 jsdom 无 canvas）；断言落在时间轨拖柄的 aria 值 / 会话态 / set 调用上。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PriceTrend from '../index';
import ColumnsView from '../ColumnsView';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import { dataBucketRange, enumerateBuckets } from '../helpers';
import type { ColumnGroup } from '../columnsModel';
import type { FiltersActions, MainProduct } from '../../../state/filtersTypes';

const harness = vi.hoisted(() => ({
  mains: [] as unknown[] as MainProduct[],
  /** 筛选范围（周桶 id）；每个用例前设成「全集后半段」——前面的周不在筛选范围内 */
  range: ['', ''] as [string, string],
  set: vi.fn(),
  noop: vi.fn(),
}));

vi.mock('../../../dataModel/aggregate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/aggregate')>();
  const stubBuildSeries = (q: { groups: { modelId: string; romram: string; platform?: unknown }[] }) =>
    q.groups.map((g, i) => ({
      key: `${g.modelId}__${g.romram.replace(/\s+/g, '')}`,
      isOwn: i === 0,
      brand: 'X',
      label: `${g.modelId} ${g.romram}`,
      skuIds: ['sku'],
      color: '#4C6EF5',
      points: Array.from({ length: 60 }, (_, k) => ({
        bucketId: `2026${String(k + 1).padStart(2, '0')}`,
        xLabel: '12-31',
        anchorDate: '2026-12-30',
        rrp: 1000,
        price: 900,
        missing: false,
        offer: null,
        url: '',
        shopName: null,
      })),
      platform: g.platform as never,
      channelBadge: null,
    }));
  return { ...actual, buildSeries: stubBuildSeries };
});

vi.mock('../../../state/FiltersContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../state/FiltersContext')>();
  const actions = new Proxy({}, { get: (_t, prop) => (prop === 'set' ? harness.set : harness.noop) }) as FiltersActions;
  return {
    ...actual,
    useFilters: () => ({
      state: {
        ...actual.defaultFilters,
        mains: harness.mains as MainProduct[],
        adaptive: false,
        rangeStart: harness.range[0],
        rangeEnd: harness.range[1],
      },
      actions,
    }),
  };
});

// 只替换翻页钩子（jsdom 没有布局）；与 round6.agentA 同款桩
vi.mock('../../../components/ProductPicker/useSlotNavigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../components/ProductPicker/useSlotNavigation')>()),
  useSlotNavigation: (_count: number, externalRef?: { current: HTMLDivElement | null }) => ({
    trackRef: externalRef ?? { current: null },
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

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

// 数据全集（周桶）与筛选范围落点：范围 = 全集后半段 → 范围起点下标 S_IDX > 0
const [dataStart, dataEnd] = dataBucketRange('week');
const ALL = enumerateBuckets('week', dataStart, dataEnd);
const S_IDX = Math.floor(ALL.length / 2);
const E_IDX = ALL.length - 1;

const card = (id: string, modelId: string): MainProduct => ({
  id,
  main: { modelId, romram: '12GB+256GB', skuIds: ['sku'], platform: null },
  compares: [],
});

const groups: ColumnGroup[] = [
  { key: 'brand|HUAWEI', label: 'Huawei', brand: 'HUAWEI', sels: [{ modelId: 'm-huawei-a', romram: '12GB+256GB', skuIds: [], platform: null }] },
  { key: 'brand|APPLE', label: 'Apple', brand: 'APPLE', sels: [{ modelId: 'm-apple-b', romram: '12GB+256GB', skuIds: [], platform: null }] },
];

type StubChartProps = {
  brush?: [number, number] | null;
  onBrushChange?: (r: [number, number] | null, clear?: boolean) => void;
  timeTrackSlot?: import('react').ReactNode;
};
vi.mock('../Chart', () => ({
  // 2026-12-02：页面层从 Chart 导入列顶悬停带高度（桩里补上，保持真实公式）
  tipTopBandHeightOf: (rows: number) => 44 + 18 * Math.max(1, rows),
  default: (p: StubChartProps) => (
    <>
      <div
        data-testid="stub-chart"
        data-brush={p.brush ? `${p.brush[0]}..${p.brush[1]}` : ''}
        onClick={() => p.onBrushChange?.([1, 3])}
        onDoubleClick={() => p.onBrushChange?.(null, true)}
      />
      {p.timeTrackSlot}
    </>
  ),
}));

/** 时间轨拖柄。可访问名随语义走（2026-12-04 审计 B-11）：轴同步开 = 直接改筛选范围 → 「最早 / 最晚时间」
 *  （与合并图底部同措辞）；轴同步关 = 只动本图窗口 → 「本图时间起点 / 终点」 */
const trackHandles = (names: string[]): HTMLElement[] =>
  screen.getAllByRole('slider').filter((el) => names.includes(el.getAttribute('aria-label') ?? ''));
const startHandles = (): HTMLElement[] => trackHandles(['最早时间', '本图时间起点']);
const endHandles = (): HTMLElement[] => trackHandles(['最晚时间', '本图时间终点']);
const viewState = (key: string): unknown => JSON.parse(sessionStorage.getItem(`LPL3.view.${key}`) ?? 'null');
/** 左移一格后同步态应写出的筛选范围 */
const rangeAfterLeft = { adaptive: false, rangeStart: ALL[S_IDX - 1].id, rangeEnd: ALL[E_IDX].id };

/** 左边界 = 最早周：起点拖柄的最小值是全集第 0 桶（不是筛选范围起点），当前值 = 范围起点 */
const expectLeftBoundaryIsEarliest = (): void => {
  const starts = startHandles();
  expect(starts.length).toBeGreaterThanOrEqual(2);
  expect(S_IDX).toBeGreaterThan(0); // 前置：筛选范围确实晚于最早周
  for (const h of starts) {
    expect(h.getAttribute('aria-valuemin')).toBe('0');
    expect(h.getAttribute('aria-valuenow')).toBe(String(S_IDX));
  }
  for (const h of endHandles()) {
    expect(h.getAttribute('aria-valuemax')).toBe(String(E_IDX));
    expect(h.getAttribute('aria-valuenow')).toBe(String(E_IDX));
  }
};

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  harness.mains = [card('c1', 'HUA-A'), card('c2', 'HUA-B')]; // 两张卡 → 产品组分图
  harness.range = [ALL[S_IDX].id, ALL[E_IDX].id];
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('产品组分图 · 时间轨全域 = 数据全集', () => {
  it('左边界 = 最早周（不是筛选范围起点）', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    expectLeftBoundaryIsEarliest();
  });

  it('同步态：拖柄 = 「最早 / 最晚时间」、提示写明直接落筛选器（文案与行为一致）', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    expect(screen.getAllByRole('slider', { name: '最早时间' })).toHaveLength(2);
    expect(screen.queryByRole('slider', { name: '本图时间起点' })).toBeNull();
    for (const pan of screen.getAllByLabelText('平移时间范围')) expect(pan.getAttribute('title')).toContain('起点 = 最早时间');
  });

  it('同步态：起点左移 → 直接写筛选范围（adaptive:false + rangeStart / rangeEnd），与合并图底部拖块同语义', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.keyDown(startHandles()[0], { key: 'ArrowLeft' });
    expect(harness.set).toHaveBeenCalledWith(rangeAfterLeft);
  });

  it('独立态：起点左移只动本图窗口，窗口到了筛选范围之前（不被钳回范围起点），筛选范围不变', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.click(screen.getByTestId('time-sync-toggle')); // 关时间联动：各面板以当前窗口为起点
    harness.set.mockClear();
    // 独立态才叫「本图时间起点」、提示才是「不改变筛选范围」
    expect(screen.getAllByRole('slider', { name: '本图时间起点' })).toHaveLength(2);
    expect(screen.getAllByLabelText('平移本图时间段')[0].getAttribute('title')).toContain('不改变筛选范围');
    fireEvent.keyDown(startHandles()[0], { key: 'ArrowLeft' });
    expect(harness.set).not.toHaveBeenCalled();
    expect(viewState('dashboard.panelWins')).toEqual({ c1: [S_IDX - 1, E_IDX], c2: [S_IDX, E_IDX] });
    expect(startHandles()[0].getAttribute('aria-valuenow')).toBe(String(S_IDX - 1));
    expect(startHandles()[1].getAttribute('aria-valuenow')).toBe(String(S_IDX));
    expect(startHandles()[0].getAttribute('aria-valuemin')).toBe('0');
  });
});

describe('分图独立窗口是会话态', () => {
  it('带着独立窗口重挂载（切页 / 切显示档再回来）窗口仍在（2026-12-04 审计 B-06：此前挂载即被清空）', () => {
    sessionStorage.setItem('LPL3.view.dashboard.synced', JSON.stringify(false));
    const stored = { c1: [S_IDX - 1, E_IDX], c2: [S_IDX, E_IDX] };
    sessionStorage.setItem('LPL3.view.dashboard.panelWins', JSON.stringify(stored));
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    expect(startHandles()[0].getAttribute('aria-valuenow')).toBe(String(S_IDX - 1));
    expect(startHandles()[1].getAttribute('aria-valuenow')).toBe(String(S_IDX));
    expect(viewState('dashboard.panelWins')).toEqual(stored);
  });
});

describe('品牌分列 · 时间轨全域 = 数据全集', () => {
  it('左边界 = 最早周；同步态起点左移 → 直接写筛选范围（拖柄文案 = 最早 / 最晚时间）', async () => {
    render(<SlotUiProvider><ColumnsView groups={groups} /></SlotUiProvider>);
    await waitFor(() => expect(startHandles().length).toBeGreaterThan(0));
    expect(screen.queryByRole('slider', { name: '本图时间起点' })).toBeNull();
    expectLeftBoundaryIsEarliest();
    fireEvent.keyDown(startHandles()[0], { key: 'ArrowLeft' });
    expect(harness.set).toHaveBeenCalledWith(rangeAfterLeft);
  });

  it('独立态：起点左移只动本列窗口，可以到筛选范围之前，筛选范围不变', async () => {
    render(<SlotUiProvider><ColumnsView groups={groups} /></SlotUiProvider>);
    await waitFor(() => expect(startHandles().length).toBeGreaterThan(0));
    fireEvent.click(screen.getByTestId('time-sync-toggle'));
    harness.set.mockClear();
    fireEvent.keyDown(startHandles()[0], { key: 'ArrowLeft' });
    expect(harness.set).not.toHaveBeenCalled();
    const wins = viewState('columns.groupWins') as Record<string, [number, number]>;
    expect(Object.values(wins)).toEqual(
      expect.arrayContaining([
        [S_IDX - 1, E_IDX], // 被拖的那列：到了筛选范围之前
        [S_IDX, E_IDX], // 另一列不动
      ]),
    );
    expect(startHandles()[0].getAttribute('aria-valuenow')).toBe(String(S_IDX - 1));
  });

  it('S1 合并 + P1 终版：「时间同步」直接控制时间轨与框选同步，不再渲染独立「区间同步 / 框选同步」开关', async () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    expect(screen.queryByTestId('range-sync-toggle')).toBeNull();
    expect(screen.queryByTestId('range-card-sync-toggle')).toBeNull();
    // 同步态框选：两张图同步框选，且不渲染任何「区间同步 / 框选同步」控件
    const splitCharts = screen.getAllByTestId('stub-chart');
    expect(splitCharts).toHaveLength(2);
    fireEvent.click(splitCharts[0]);
    expect(splitCharts[0].getAttribute('data-brush')).toBe('1..3');
    expect(splitCharts[1].getAttribute('data-brush')).toBe('1..3');
    expect(screen.queryByTestId('range-card-sync-toggle')).toBeNull();
    expect(screen.queryByText('区间同步')).toBeNull();
    expect(screen.queryByText('框选同步')).toBeNull();

    // 取消选中「时间同步」（开 → 关）：既有框选复制到各图独立维护，清除图 0 不影响图 1
    const timeSyncBtn = screen.getByTestId('time-sync-toggle');
    expect(timeSyncBtn.textContent).toBe('时间同步');
    expect(screen.getByTestId('time-sync-mini').getAttribute('data-locked')).toBe('true');
    fireEvent.click(timeSyncBtn);
    expect(screen.getByTestId('time-sync-toggle').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('time-sync-mini').getAttribute('data-locked')).toBe('false');
    expect(splitCharts[0].getAttribute('data-brush')).toBe('1..3');
    expect(splitCharts[1].getAttribute('data-brush')).toBe('1..3');
    fireEvent.doubleClick(splitCharts[0]);
    expect(splitCharts[0].getAttribute('data-brush')).toBe('');
    expect(splitCharts[1].getAttribute('data-brush')).toBe('1..3');

    // 重新选中「时间同步」（关 → 开）：图 1 的有效框选提升回共享态，两图重新同步
    fireEvent.click(screen.getByTestId('time-sync-toggle'));
    expect(screen.getByTestId('time-sync-toggle').getAttribute('aria-pressed')).toBe('true');
    expect(splitCharts[0].getAttribute('data-brush')).toBe('1..3');
    expect(splitCharts[1].getAttribute('data-brush')).toBe('1..3');

    // 独立态下新框选：仅本图生效、不联动其余面板
    cleanup();
    sessionStorage.clear();
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.click(screen.getByTestId('time-sync-toggle'));
    const splitCharts2 = screen.getAllByTestId('stub-chart');
    fireEvent.click(splitCharts2[0]);
    expect(splitCharts2[0].getAttribute('data-brush')).toBe('1..3');
    expect(splitCharts2[1].getAttribute('data-brush')).toBe('');
    expect(screen.queryByTestId('range-card-sync-toggle')).toBeNull();

    // 品牌分列 P1 同款：「时间同步」直接驱动时间轨与框选同步，不出现独立「区间同步 / 框选同步」开关
    cleanup();
    sessionStorage.clear();
    render(<SlotUiProvider><ColumnsView groups={groups} /></SlotUiProvider>);
    await waitFor(() => expect(screen.getByTestId('time-sync-toggle').textContent).toBe('时间同步'));
    expect(screen.getAllByRole('slider', { name: '最早时间' })).toHaveLength(2);
    const colCharts = screen.getAllByTestId('stub-chart');
    expect(colCharts).toHaveLength(2);
    fireEvent.click(colCharts[0]);
    expect(colCharts[0].getAttribute('data-brush')).toBe('1..3');
    expect(colCharts[1].getAttribute('data-brush')).toBe('1..3');
    expect(screen.queryByTestId('range-card-sync-toggle')).toBeNull();
    expect(screen.queryByTestId('range-sync-toggle')).toBeNull();
    fireEvent.click(screen.getByTestId('time-sync-toggle'));
    expect(screen.getAllByRole('slider', { name: '本图时间起点' })).toHaveLength(2);
    expect(screen.getByTestId('time-sync-toggle').textContent).toBe('时间同步');
    fireEvent.doubleClick(colCharts[0]);
    expect(colCharts[0].getAttribute('data-brush')).toBe('');
    expect(colCharts[1].getAttribute('data-brush')).toBe('1..3');
    fireEvent.click(screen.getByTestId('time-sync-toggle'));
    expect(colCharts[0].getAttribute('data-brush')).toBe('1..3');
    expect(colCharts[1].getAttribute('data-brush')).toBe('1..3');
  });
});
