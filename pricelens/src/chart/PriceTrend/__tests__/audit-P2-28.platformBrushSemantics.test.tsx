// ============================================================
// 2026-11-29 审计修复 P2-28：多平台对比底部拖块与主图拖块外观、title、aria-label 完全
// 相同，语义不同——主图合并态拖块直接改筛选范围（2026-11-13 时间筛选单值化），多平台
// 对比的拖块只改查看窗口。在多平台对比里收窄后返回多产品：主图（合并态）停在收窄的时间
// 段，而它下面的拖块仍显示整段筛选范围，没有任何控件反映查看窗口。
// 契约：① 多平台对比的拖块用「查看窗口」语义的可访问名与提示，不再冒充「最早 / 最晚
// 时间」；② 返回多产品对比时主图若是合并态 → 查看窗口复位为整个筛选范围（与底下拖块
// 一致）；分离态有面板时间轴反映查看窗口，保留。接法同 stableGlobalPlatform.test。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import PriceTrend from '../index';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import { ChartContentProvider } from '../../../state/chartContent';

const harness = vi.hoisted(() => ({
  mains: [] as unknown[],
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
      // 桩数据给满整条时间轴：多平台视图按桶下标切查看窗口，点数不够切片为空、拖块不渲染
      points: Array.from({ length: 60 }, (_, k) => ({
        bucketId: `2026${String(k + 1).padStart(2, '0')}`,
        xLabel: '12-31',
        anchorDate: '2026-12-30',
        rrp: 1000 + k,
        price: 900 + k,
        missing: false,
        offer: null,
        url: '',
        shopName: null,
      })),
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
    useFilters: () => ({ state: { ...actual.defaultFilters, mains: harness.mains as never }, actions }),
  };
});

// 图主体桩（ECharts 在 jsdom 无 canvas）：本测试只关心底部拖块与查看窗口的接线
vi.mock('../Chart', () => ({
  // 2026-12-02：页面层从 Chart 导入列顶悬停带高度（桩里补上，保持真实公式）
  tipTopBandHeightOf: (rows: number) => 44 + 18 * Math.max(1, rows),
  default: (p: Record<string, unknown>) => {
    harness.chartProps.push(p);
    return (p.timeTrackSlot as ReactElement | null | undefined) ?? null;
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

function Shell(): ReactElement {
  return (
    <SlotUiProvider>
      <ChartContentProvider>
        <PriceTrend />
      </ChartContentProvider>
    </SlotUiProvider>
  );
}

const viewStateRaw = (key: string): string | null => sessionStorage.getItem(`LPL3.view.${key}`) ?? null;
/** 真实存在的我司型号（多平台视图要按型号取到代表色 SKU 才会画店铺线与拖块） */
const NOVA = 'own-huawei-nova-15';
const PURA = 'own-huawei-pura-90s-pro';
const cardOf = (id: string, modelId: string): unknown => ({
  id,
  main: { modelId, romram: '12+256 GB', skuIds: [`${modelId}__12-256gb__black`], platform: null },
  compares: [],
});

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  harness.mains = [cardOf('card-a', NOVA)];
  harness.chartProps = [];
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

const enterPlatformView = (): void => {
  // 方案 C1：入口在统一「⚙ 设置」→「2.0 功能」二级菜单
  fireEvent.click(screen.getByTestId('chart-settings-btn'));
  fireEvent.click(screen.getByTestId('chart-settings-v2-trigger'));
  fireEvent.click(screen.getByText('多平台对比 →'));
};
const backToProducts = (): void => {
  fireEvent.click(screen.getByText('← 返回多产品对比'));
};
/** 在多平台对比的拖块上把查看窗口终点左移一格 */
const narrowPlatformWindow = (): void => {
  fireEvent.keyDown(screen.getByRole('slider', { name: '显示时段终点' }), { key: 'ArrowLeft' });
};

describe('P2-28 · 多平台对比底部拖块的语义', () => {
  it('多平台对比的拖块用「显示时段」语义：手柄 = 显示时段起点 / 终点，提示写明不改变筛选范围；主图拖块仍是「最早 / 最晚时间」', () => {
    render(<Shell />);
    expect(screen.getByRole('slider', { name: '最早时间' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: '最晚时间' })).toBeTruthy();
    expect(screen.getByLabelText('平移时间范围').getAttribute('title')).toContain('最早时间');

    enterPlatformView();

    expect(screen.getByRole('slider', { name: '显示时段起点' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: '显示时段终点' })).toBeTruthy();
    expect(screen.queryByRole('slider', { name: '最早时间' })).toBeNull();
    expect(screen.queryByRole('slider', { name: '最晚时间' })).toBeNull();
    expect(screen.getByLabelText('平移显示时段').getAttribute('title')).toContain('不改变筛选范围');
    expect(screen.queryByLabelText('平移时间范围')).toBeNull();
  });
});

describe('P2-28 · 返回多产品对比时查看窗口的去向', () => {
  it('合并态：对比页收窄 → 返回 → 查看窗口复位为整个筛选范围（与底下拖块一致）', () => {
    render(<Shell />);
    enterPlatformView();
    expect(viewStateRaw('dashboard.windowIds')).toBe('null');
    narrowPlatformWindow();
    expect(viewStateRaw('dashboard.windowIds')).not.toBe('null'); // 收窄只写查看窗口

    backToProducts();

    expect(viewStateRaw('dashboard.windowIds')).toBe('null');
    expect(screen.getByRole('slider', { name: '最早时间' })).toBeTruthy();
  });

  it('两张产品卡切成合并态：同样复位', () => {
    harness.mains = [cardOf('card-a', NOVA), cardOf('card-b', PURA)];
    // 合并/分图开关随 Kimi 前端迭代收进选品面板的图位条（slot-merge），价格页本身不再
    // 渲染该控件——用例直接预置会话态（与点「合并展示」同为 mergeView=true 入口）。
    sessionStorage.setItem('LPL3.view.dashboard.mergeView', 'true');
    render(<Shell />);
    enterPlatformView();
    narrowPlatformWindow();
    expect(viewStateRaw('dashboard.windowIds')).not.toBe('null');

    backToProducts();

    expect(viewStateRaw('dashboard.windowIds')).toBe('null');
  });

  it('分离态：面板时间轴反映查看窗口 → 保留收窄结果', () => {
    harness.mains = [cardOf('card-a', NOVA), cardOf('card-b', PURA)];
    render(<Shell />);
    enterPlatformView();
    narrowPlatformWindow();
    const narrowed = viewStateRaw('dashboard.windowIds');
    expect(narrowed).not.toBe('null');

    backToProducts();

    expect(viewStateRaw('dashboard.windowIds')).toBe(narrowed);
  });

  it('没动过查看窗口就返回：不凭空写入窗口状态', () => {
    render(<Shell />);
    enterPlatformView();
    backToProducts();
    // 复位写入的仍是 null（与初始一致），不产生非空窗口
    expect(JSON.parse(viewStateRaw('dashboard.windowIds') ?? 'null')).toBeNull();
  });
});
