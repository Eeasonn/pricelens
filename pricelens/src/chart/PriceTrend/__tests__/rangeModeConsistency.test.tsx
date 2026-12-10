// ============================================================
// 区间模式 / 时间轨在三种显示模式下都生效（2026-12-03 Eason：「我们现在声明的这些改动，
// 应该在产品组、品牌、合并的显示模式下都生效。包括声明的横向滚动条，其调整也应该在
// 所有模式下都生效。现在第一点只有在合并模式下生效，而滚动条又只有在产品组下生效」）
// 契约：
//  · 三种模式给 Chart 的 rangeMode / onRangeMode 是同一份会话态（dashboard.rangeMode），
//    在哪个视图切「区间极差 / 区间涨跌」，另两个视图跟着切；
//  · 品牌分列没有基准线 → Chart 收到 rangeRuler=false（不出幅度框，每条线读数进药丸）；
//  · 合并图底部 = SplitTimeTrack（与产品组 / 品牌分列同一条），两手柄 = 最早 / 最晚时间；
//  · 品牌分列底部有横向滑动块（SplitScrollBar，与产品组同一条）。
// Chart 用桩捕获 props（ECharts 在 jsdom 无 canvas）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import PriceTrend from '../index';
import ColumnsView from '../ColumnsView';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import { dataBucketRange, enumerateBuckets } from '../helpers';
import type { ColumnGroup } from '../columnsModel';
import type { FiltersActions, MainProduct } from '../../../state/filtersTypes';

const harness = vi.hoisted(() => ({
  mains: [] as unknown[] as MainProduct[],
  /** 每个图实例最新一次的 props（按实例 id；桩组件里用 useRef 取 id） */
  byId: new Map<number, Record<string, unknown>>(),
  nextId: 0,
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
        price: 900 + k,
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
      state: { ...actual.defaultFilters, mains: harness.mains as MainProduct[], adaptive: false, rangeStart: '', rangeEnd: '' },
      actions,
    }),
  };
});

vi.mock('../Chart', async () => {
  const React = await import('react');
  return {
    tipTopBandHeightOf: (rows: number) => 44 + 18 * Math.max(1, rows),
    default: (props: Record<string, unknown>) => {
      const id = React.useRef<number>(harness.nextId++);
      harness.byId.set(id.current, props);
      return (props.timeTrackSlot as import('react').ReactNode) ?? null;
    },
  };
});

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

// 数据全集存在（前置：页面按周桶枚举）
expect(Array.isArray(enumerateBuckets('week', ...dataBucketRange('week')))).toBe(true);

const card = (id: string, modelId: string): MainProduct => ({
  id,
  main: { modelId, romram: '12GB+256GB', skuIds: ['sku'], platform: null },
  compares: [],
});
const groups: ColumnGroup[] = [
  { key: 'brand|HUAWEI', label: 'Huawei', brand: 'HUAWEI', sels: [{ modelId: 'm-huawei-a', romram: '12GB+256GB', skuIds: [], platform: null }] },
  { key: 'brand|APPLE', label: 'Apple', brand: 'APPLE', sels: [{ modelId: 'm-apple-b', romram: '12GB+256GB', skuIds: [], platform: null }] },
];
const viewState = (key: string): unknown => JSON.parse(sessionStorage.getItem(`LPL3.view.${key}`) ?? 'null');
/** 每个图实例最新一次的 props（按实例顺序） */
const latestCharts = (): Record<string, unknown>[] => [...harness.byId.values()];

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  harness.byId.clear();
  harness.nextId = 0;
  harness.mains = [card('c1', 'HUA-A'), card('c2', 'HUA-B')]; // 两张卡 → 默认产品组分图
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('区间模式在三种显示模式下生效', () => {
  it('品牌分列：Chart 收到 rangeMode / onRangeMode（不出量尺幅度框），读数方式是三种模式共用的会话态', async () => {
    render(<SlotUiProvider><ColumnsView groups={groups} /></SlotUiProvider>);
    await waitFor(() => expect(latestCharts().length).toBeGreaterThan(0));
    const charts = latestCharts();
    expect(charts.length).toBeGreaterThanOrEqual(2);
    for (const p of charts) {
      expect(p.rangeMode).toBe('extreme');
      expect(typeof p.onRangeMode).toBe('function');
      expect(p.rangeRuler).toBe(false);
    }
    act(() => (charts[0].onRangeMode as (m: 'trend') => void)('trend'));
    expect(viewState('dashboard.rangeMode')).toBe('trend');
    // 2026-12-10 Eason：各列底部小卡片分别控制不同图的展示（切第 0 列不联动覆盖第 1 列）
    await waitFor(() => {
      const latest = latestCharts();
      expect(latest[0].rangeMode).toBe('trend');
      expect(latest[1].rangeMode).toBe('extreme');
    });
  });

  it('产品组分图：读数方式跟着同一份会话态；量尺照出（rangeRuler 不传 = 缺省出）', async () => {
    sessionStorage.setItem('LPL3.view.dashboard.rangeMode', JSON.stringify('trend'));
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    await waitFor(() => expect(latestCharts().length).toBeGreaterThan(1));
    const charts = latestCharts();
    for (const p of charts) {
      expect(p.rangeMode).toBe('trend');
      expect(typeof p.onRangeMode).toBe('function');
      expect(p.rangeRuler).toBeUndefined();
      expect(typeof p.rulerKey).toBe('string');
    }
    act(() => (charts[0].onRangeMode as (m: 'extreme') => void)('extreme'));
    expect(viewState('dashboard.rangeMode')).toBe('extreme');
  });

  it('合并图：底部 = 与产品组 / 品牌分列同一条时间轨（两手柄 = 最早 / 最晚时间），不再有旧的通栏毛刷', async () => {
    sessionStorage.setItem('LPL3.view.dashboard.mergeView', 'true');
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    await waitFor(() => expect(latestCharts().length).toBeGreaterThan(0));
    // 合并图独有的接线：时点摘要面板开关只在合并图上传
    const merged = latestCharts().find((p) => typeof p.onPointPanelToggle === 'function');
    expect(merged).toBeTruthy();
    expect(merged?.rangeMode).toBe('extreme');
    expect(typeof merged?.onRangeMode).toBe('function');
    expect(merged?.rangeRuler).toBeUndefined();
    expect(screen.getByRole('slider', { name: '最早时间' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: '最晚时间' })).toBeTruthy();
    expect(screen.getByLabelText('平移时间范围').getAttribute('title')).toContain('最早时间');
    // 旧毛刷的两端日期标签不在了
    expect(screen.queryByRole('slider', { name: '本图时间起点' })).toBeNull();
  });
});

describe('横向滑动块在多图模式下生效', () => {
  it('品牌分列：底部出 SplitScrollBar（与产品组同一条）', async () => {
    // jsdom 没有布局：把滚动容器量成「内容 1700 > 可视 400」的溢出态（滑动块只在溢出时出现）
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(1700);
    const { container } = render(<SlotUiProvider><ColumnsView groups={groups} /></SlotUiProvider>);
    await waitFor(() => expect(screen.getAllByRole('slider', { name: '最早时间' }).length).toBeGreaterThan(0)); // 同步态 = 筛选范围语义（2026-12-04 审计 B-11）
    expect(container.querySelector('.lpl-split-bar')).toBeTruthy();
    expect(container.querySelector('[role="scrollbar"]')).toBeTruthy();
    // 卡片滚动容器的原生滚动条隐藏（与产品组共用同一个类）
    expect(container.querySelector('.price-trend-split-scroll')).toBeTruthy();
    expect(container.querySelector('.price-trend-split-body')).toBeTruthy();
  });
});
