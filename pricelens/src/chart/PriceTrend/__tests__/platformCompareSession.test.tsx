// ============================================================
// 多平台对比 · 会话快照与键盘（2026-12-04 审计 B-07 / B-08）
// B-07：「切回多产品再进，恢复此前产品 / 店铺 / 屏蔽选择」——此前两个重置效果挂载时也跑，
//       把刚恢复的店铺 / 屏蔽又重置成默认，随后的落盘效果把快照永久覆盖。
// B-08：店铺 chip 外壳（role=button）的 Enter / 空格 = 隐藏 / 恢复折线；chip 内嵌的「改选平台」
//       「移除」是原生按钮——按键冒泡到外壳被 preventDefault 吃掉，按钮自己的激活没了，线反而被隐藏。
// 接法同 audit-P2-28.platformBrushSemantics（真实数据型号 + Chart 桩）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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

function Shell(): ReactElement {
  return (
    <SlotUiProvider>
      <ChartContentProvider>
        <PriceTrend />
      </ChartContentProvider>
    </SlotUiProvider>
  );
}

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


describe('多平台对比 · 切回再进恢复此前的店铺与屏蔽选择（B-07）', () => {
  it('隐藏一条店铺线 → 返回多产品 → 再进：这条线仍是隐藏态；移除的店铺 chip 不回来', () => {
    render(<Shell />);
    enterPlatformView();
    const chips = (): HTMLElement[] => screen.getAllByRole('button', { name: /^取数平台：/ });
    expect(chips().length).toBeGreaterThan(1); // 前置：有可移除的店铺 chip
    const hiddenName = chips()[0].getAttribute('aria-label');
    fireEvent.click(chips()[0]);
    expect(chips()[0].getAttribute('aria-pressed')).toBe('true');
    const removedName = chips()[1].getAttribute('aria-label')!;
    const namesBefore = chips().map((c) => c.getAttribute('aria-label'));
    fireEvent.click(within(chips()[1]).getByRole('button', { name: /^移除 / }));
    const namesAfterRemove = chips().map((c) => c.getAttribute('aria-label'));
    expect(namesAfterRemove).toEqual(namesBefore.filter((n) => n !== removedName));

    backToProducts();
    enterPlatformView();

    // 此前：隐藏态被重置（aria-pressed 回到 false）、移除的 chip 重新出现
    const again = chips().map((c) => c.getAttribute('aria-label'));
    expect(again).toEqual(namesAfterRemove);
    expect(chips()[0].getAttribute('aria-label')).toBe(hiddenName);
    expect(chips()[0].getAttribute('aria-pressed')).toBe('true');
  });
});

describe('多平台对比 · 店铺 chip 的键盘（B-08）', () => {
  // pcSession 是模块级快照（同文件前一个用例留下的隐藏态会被下一个用例的挂载恢复）——
  // 两个用例都按「相对初始态」断言，不依赖初始是显示还是隐藏
  const firstChip = (): HTMLElement => screen.getAllByRole('button', { name: /^取数平台：/ })[0];

  it('内嵌「改选平台」「移除」按钮上按 Enter / 空格：不触发外壳的隐藏 / 恢复折线', () => {
    render(<Shell />);
    enterPlatformView();
    const before = firstChip().getAttribute('aria-pressed');
    const edit = within(firstChip()).getByRole('button', { name: /^改选平台：/ });
    const remove = within(firstChip()).getByRole('button', { name: /^移除 / });
    fireEvent.keyDown(edit, { key: 'Enter' });
    fireEvent.keyDown(edit, { key: ' ' });
    fireEvent.keyDown(remove, { key: ' ' });
    expect(firstChip().getAttribute('aria-pressed')).toBe(before); // 此前被外壳吃掉按键并翻转了隐藏态
  });

  it('外壳自己聚焦时 Enter / 空格仍是隐藏 / 恢复折线', () => {
    render(<Shell />);
    enterPlatformView();
    const before = firstChip().getAttribute('aria-pressed');
    fireEvent.keyDown(firstChip(), { key: 'Enter' });
    expect(firstChip().getAttribute('aria-pressed')).toBe(before === 'true' ? 'false' : 'true');
    fireEvent.keyDown(firstChip(), { key: ' ' });
    expect(firstChip().getAttribute('aria-pressed')).toBe(before);
  });
});
