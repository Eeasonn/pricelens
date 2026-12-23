// ============================================================
// 分列视图与产品组视图的「复位」行为对等（2026-12-04 审计 B-28）：
//  · 换主品 / 价格类型 / 币种 → 滑杆倍率复位 ×1：两个视图共用同一份会话态（dashboard.sliderScale），
//    此前只有产品组视图复位——在品牌视图调到 ×2 后换产品仍是 ×2，切回产品组却变回 ×1；
//  · 挂载首跑若筛选范围已与默认窗口一致，保留会话里的查看窗口（与产品组视图同一规则）：
//    此前分列视图每次挂载都把查看窗口写回整段，从多平台对比收窄的窗口经一次「品牌」就丢了。
// Chart 用桩捕获 props（ECharts 在 jsdom 无 canvas）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useState } from 'react';
import ColumnsView from '../ColumnsView';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import type { ColumnGroup } from '../columnsModel';
import type { FiltersActions, MainProduct } from '../../../state/filtersTypes';

const harness = vi.hoisted(() => ({
  mains: [] as unknown[] as MainProduct[],
  byId: new Map<number, Record<string, unknown>>(),
  nextId: 0,
  set: vi.fn(),
  noop: vi.fn(),
  adaptive: false,
  placement: false,
  historyFallback: false,
  range: ['', ''] as [string, string],
  priceTypes: { discounted: true, rrp: false },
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
      state: {
        ...actual.defaultFilters,
        columns: harness.placement
          ? { ...actual.defaultFilters.columns, layout: 'placement', historyFallback: harness.historyFallback }
          : actual.defaultFilters.columns,
        mains: harness.mains as MainProduct[],
        adaptive: harness.adaptive,
        rangeStart: harness.range[0],
        rangeEnd: harness.range[1],
        priceTypes: harness.priceTypes,
      },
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
      return null;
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
const setViewState = (key: string, v: unknown): void => {
  sessionStorage.setItem(`LPL3.view.${key}`, JSON.stringify(v));
};
const ui = (): JSX.Element => (
  <SlotUiProvider>
    <ColumnsView groups={groups} />
  </SlotUiProvider>
);

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  harness.byId.clear();
  harness.nextId = 0;
  harness.mains = [card('c1', 'HUA-A'), card('c2', 'HUA-B')];
  harness.adaptive = false;
  harness.placement = false;
  harness.historyFallback = false;
  harness.range = ['', ''];
  harness.priceTypes = { discounted: true, rrp: false };
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('B-28 分列视图与产品组视图复位对等', () => {
  it.each([false, true])('恢复摆位时，测量卡片高度不会循环重报明细窗口（历史补全 %s）', (fallback) => {
    harness.placement = true;
    harness.historyFallback = fallback;
    harness.range = ['202644', '202651'];
    const report = vi.fn();
    function DashboardWindow() {
      const [, setWindow] = useState<unknown>();
      return (
        <SlotUiProvider>
          <ColumnsView groups={groups} onSeriesWindow={(series, buckets) => {
            report(buckets[buckets.length - 1]?.id);
            setWindow({ series, buckets });
          }} />
        </SlotUiProvider>
      );
    }
    const { rerender } = render(<DashboardWindow />);
    expect(report).toHaveBeenCalledTimes(1);
    harness.range = ['202643', '202650'];
    rerender(<DashboardWindow />);
    // A range change also clears per-brand brushes. Once settled, another
    // parent render must not send back an identical window.
    expect(report).toHaveBeenLastCalledWith('202650');
    report.mockClear();
    rerender(<DashboardWindow />);
    expect(report).not.toHaveBeenCalled();
  });

  it('换主品 → 滑杆倍率复位 ×1（会话里调到 ×2 也一样）', async () => {
    // 会话里的倍率是 ×2（在哪个视图调的都一样：同一份会话态）
    setViewState('dashboard.sliderScale', 2);
    const { rerender } = render(ui());
    // 挂载首跑不动会话里恢复的倍率
    expect(viewState('dashboard.sliderScale')).toBe(2);
    // 换主品 → 复位 ×1
    harness.mains = [card('c1', 'HUA-A2'), card('c2', 'HUA-B')];
    await act(async () => {
      rerender(ui());
    });
    expect(viewState('dashboard.sliderScale')).toBe(1);
  });

  it('挂载首跑：筛选范围已与默认窗口一致时，保留会话里的查看窗口；范围变了才复位', async () => {
    harness.adaptive = true;
    // 首次挂载：让组件把默认窗口范围报出来（actions.set 桩里捕获）
    const first = render(ui());
    first.unmount();
    const setCall = harness.set.mock.calls.map((c) => c[0] as { rangeStart?: string; rangeEnd?: string }).find((p) => p && 'rangeStart' in p);
    expect(setCall, '首次挂载应把筛选范围对齐默认窗口').toBeTruthy();
    const narrow: [string, string] = ['202603', '202605'];
    const gran = viewState('dashboard.windowIdsGran') as string;
    expect(typeof gran).toBe('string');
    // 会话里留着一个收窄的查看窗口（例如从多平台对比带来的），范围 = 默认窗口 → 再挂载
    harness.range = [setCall!.rangeStart!, setCall!.rangeEnd!];
    setViewState('dashboard.windowIds', narrow);
    setViewState('dashboard.windowIdsGran', gran);
    harness.set.mockClear();
    const second = render(ui());
    expect(viewState('dashboard.windowIds')).toEqual(narrow);
    second.unmount();
    // 范围与默认窗口不一致（例如从总览换了时间范围进来）→ 仍复位为整段
    harness.range = [setCall!.rangeStart!, setCall!.rangeEnd! + '0'];
    setViewState('dashboard.windowIds', narrow);
    setViewState('dashboard.windowIdsGran', gran);
    render(ui());
    expect(viewState('dashboard.windowIds')).toBeNull();
  });
});
