// ============================================================
// 2026-11-29 审计修复 P2-25（页面层，接法同 stableGlobalPlatform.test：桩 useFilters、
// 桩 Chart 捕获 props）：多平台对比视图从不给图传 enableOffer → ⋯ 里勾上「促销权益」
// 后那个视图里什么也不出现；月粒度下主图同样不画，菜单项却照常可勾。
// 契约：多平台视图的图与主图同条件收到 enableOffer；月粒度下页面工具行的促销权益
// 禁用并注明「仅周粒度」、⋯ 不亮蓝点。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import PriceTrend from '../index';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import { ChartContentProvider } from '../../../state/chartContent';

// ---- 受控桩（hoisted：mock 工厂与用例共享） ----
const harness = vi.hoisted(() => ({
  mains: [] as unknown[],
  granularity: 'week' as 'week' | 'month' | 'quarter',
  chartProps: [] as Record<string, unknown>[],
  set: vi.fn(),
  noop: vi.fn(),
}));

vi.mock('../../../dataModel/aggregate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/aggregate')>();
  const stubBuildSeries = (q: { groups: { modelId: string; platform: unknown }[] }) =>
    q.groups.map((g, i) => ({
      key: `${g.modelId}__12GB+256GB`,
      isOwn: i === 0,
      brand: 'X',
      label: `${g.modelId} 12GB+256GB`,
      skuIds: ['sku'],
      color: '#4C6EF5',
      points: [
        {
          bucketId: '202642',
          xLabel: '12-31',
          anchorDate: '2026-12-30',
          rrp: 1000,
          price: 900,
          missing: false,
          offer: null,
          url: '',
          shopName: null,
        },
      ],
      platform: g.platform as never,
      channelBadge: { label: 'OZON', auto: true, platforms: ['OZON'] },
    }));
  return { ...actual, buildSeries: stubBuildSeries };
});

vi.mock('../../../state/FiltersContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../state/FiltersContext')>();
  const actions = {
    set: harness.set,
    reset: harness.noop,
    setMains: harness.noop,
    setCardCompares: harness.noop,
    autoMatchCard: harness.noop,
    autoMatchAll: harness.noop,
    setSelectionPlatform: harness.noop,
    setGranularity: harness.noop,
    toggleAlertSub: harness.noop,
    setAlertSubs: harness.noop,
    setAlertTypes: harness.noop,
    setAlertThresholds: harness.noop,
    setAlertProductRule: harness.noop,
  } as unknown as import('../../../state/filtersTypes').FiltersActions;
  return {
    ...actual,
    useFilters: () => ({
      state: {
        ...actual.defaultFilters,
        mains: harness.mains as never,
        granularity: harness.granularity,
        // 手动范围桶与粒度自洽（月用月桶 id）
        rangeStart: harness.granularity === 'week' ? actual.defaultFilters.rangeStart : '202605',
        rangeEnd: harness.granularity === 'week' ? actual.defaultFilters.rangeEnd : '202611',
        adaptive: false,
      },
      actions,
    }),
  };
});

// 图主体桩（ECharts 在 jsdom 无 canvas）：本测试只关心页面给图的接线，捕获 props
vi.mock('../Chart', () => ({
  // 2026-12-02：页面层从 Chart 导入列顶悬停带高度（桩里补上，保持真实公式）
  tipTopBandHeightOf: (rows: number) => 44 + 18 * Math.max(1, rows),
  default: (p: Record<string, unknown>) => {
    harness.chartProps.push(p);
    return null;
  },
}));

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

/** 页面外壳：tick 按钮让外壳重渲染，页面随之读到桩里的新粒度（等价于 store 变更） */
function Shell(): ReactElement {
  const [, tick] = useState(0);
  return (
    <SlotUiProvider>
      <ChartContentProvider>
        <PriceTrend />
        <button type="button" data-testid="shell-tick" onClick={() => tick((t) => t + 1)}>
          tick
        </button>
      </ChartContentProvider>
    </SlotUiProvider>
  );
}

const moreButton = (): HTMLElement => screen.getByTestId('chart-settings-btn');
const offersCheckbox = (): HTMLInputElement => screen.getByRole('checkbox', { name: /促销权益/ }) as HTMLInputElement;
const blueDot = (): Element | null => screen.queryByTestId('chart-settings-badge');
/** 主图（合并图 / 分图面板）的最近一次 Chart 调用 */
const lastOf = (rows: Record<string, unknown>[]): Record<string, unknown> | undefined => rows[rows.length - 1];
const mainChartProps = (): Record<string, unknown> | undefined => lastOf(harness.chartProps.filter((p) => p.hideNamePills !== true));
/** 多平台对比视图的图（唯一传 hideNamePills 的调用点） */
const platformChartProps = (): Record<string, unknown> | undefined => lastOf(harness.chartProps.filter((p) => p.hideNamePills === true));

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  harness.mains = [
    {
      id: 'card-p225',
      main: { modelId: 'HUA-Main', romram: '12GB+256GB', skuIds: ['sku-main'], platform: null },
      compares: [],
    },
  ];
  harness.granularity = 'week';
  harness.chartProps = [];
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('P2-25 · 页面层', () => {
  it('周粒度：⋯ 勾上「促销权益」→ 主图与多平台对比视图的图都收到 enableOffer=true（修复前多平台从不传）', () => {
    render(<Shell />);
    expect(mainChartProps()?.enableOffer).toBe(false); // 默认关（第七十七轮起）
    fireEvent.click(moreButton());
    fireEvent.click(screen.getByText('促销权益'));
    expect(mainChartProps()?.enableOffer).toBe(true);

    // 打开 2.0 功能二级菜单进入多平台对比
    fireEvent.click(screen.getByTestId('chart-settings-v2-trigger'));
    fireEvent.click(screen.getByText('多平台对比 →'));

    expect(platformChartProps()).toBeTruthy();
    expect(platformChartProps()?.enableOffer).toBe(true);
  });

  it('月粒度：促销权益禁用 + 说明、⋯ 不亮蓝点，两处图的 enableOffer 都是 false', () => {
    const { getByTestId } = render(<Shell />);
    // 周粒度下先勾上（开关状态为真），再收起弹层切粒度
    fireEvent.click(moreButton());
    fireEvent.click(screen.getByText('促销权益'));
    expect(blueDot()).toBeTruthy();
    fireEvent.click(moreButton());

    // 换粒度：store 变更 → 消费者重渲染（这里用外壳组件的 state 触发同一次重渲染；
    // 同一个元素对象直接 rerender 会被 React 整棵跳过）
    harness.granularity = 'month';
    fireEvent.click(getByTestId('shell-tick'));

    expect(blueDot()).toBeNull();
    fireEvent.click(moreButton());
    expect(offersCheckbox().disabled).toBe(true);
    expect(offersCheckbox().checked).toBe(false);
    expect(screen.getByText(/仅周粒度/)).toBeTruthy();
    expect(mainChartProps()?.enableOffer).toBe(false);

    fireEvent.click(screen.getByTestId('chart-settings-v2-trigger'));
    fireEvent.click(screen.getByText('多平台对比 →')); // 入口位于 2.0 功能二级菜单
    expect(platformChartProps()?.enableOffer).toBe(false);
  });
});
