// ============================================================
// 独立评审 m15（2026-11-30）：审计 P2-4 的后半句「空态文案区分『未选产品』与『该国暂无数据』」。
// P2-4 已给「数据缺席导致的空选品」打了标（state.mainsEmptiedByData），但全仓没有组件读它：
// 无论用户自己清空、还是该国该口径确实没有数据，引导带都写「点击上方「选择产品」开始分析」
// ——后者点进去也选不出有价产品。顺带：入口 2026-11-27 起叫「产业与产品」，文案里的
// 「选择产品」是旧名。
// 契约：mainsEmptiedByData === true → 「当前国家在该口径下暂无产品数据…」；否则 →
// 「点击上方「产业与产品」选择产品开始分析」。接法同 audit-N1（桩 useFilters / Chart）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import PriceTrend from '../index';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';

const harness = vi.hoisted(() => ({
  emptiedByData: false,
  chartProps: [] as Record<string, unknown>[],
  set: vi.fn(),
  noop: vi.fn(),
}));

vi.mock('../../../dataModel/aggregate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/aggregate')>();
  const stubBuildSeries = (q: { groups: { modelId: string; platform: unknown }[] }) =>
    q.groups.map((g, i) => ({
      key: `${g.modelId}__12GB+256GB`, isOwn: i === 0, brand: 'X', label: `${g.modelId} 12GB+256GB`,
      skuIds: ['sku'], color: '#4C6EF5',
      points: Array.from({ length: 40 }, (_, k) => ({
        bucketId: `2026${String(k + 10).padStart(2, '0')}`, xLabel: '12-31', anchorDate: '2026-12-30',
        rrp: 1000 + k, price: 900 + k, missing: false, offer: null, url: '', shopName: null,
      })),
      platform: g.platform as never, channelBadge: { label: 'OZON', auto: true, platforms: ['OZON'] },
    }));
  return { ...actual, buildSeries: stubBuildSeries };
});

vi.mock('../../../state/FiltersContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../state/FiltersContext')>();
  const actions = {
    set: harness.set, reset: harness.noop, setMains: harness.noop, setCardCompares: harness.noop,
    autoMatchCard: harness.noop, autoMatchAll: harness.noop, setSelectionPlatform: harness.noop,
    setGranularity: harness.noop, toggleAlertSub: harness.noop, setAlertSubs: harness.noop,
    setAlertTypes: harness.noop, setAlertThresholds: harness.noop, setAlertProductRule: harness.noop,
  } as unknown as import('../../../state/filtersTypes').FiltersActions;
  return {
    ...actual,
    useFilters: () => ({
      state: { ...actual.defaultFilters, mains: [] as never, mainsEmptiedByData: harness.emptiedByData },
      actions,
    }),
  };
});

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

const NO_DATA = '当前国家在该口径下暂无产品数据';
const PICK = '点击上方「产业与产品」选择产品开始分析';

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  harness.emptiedByData = false;
  harness.chartProps = [];
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe('m15 · 空态文案按来由区分', () => {
  it('数据缺席导致的空选品：图表中心空态写「暂无产品数据」，不出「选择产品」按钮', () => {
    harness.emptiedByData = true;
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const main = harness.chartProps.find((p) => p.hideNamePills !== true);
    expect(main).toBeTruthy();
    expect(String(main!.emptyHint)).toContain(NO_DATA);
    expect(String(main!.emptyHint)).not.toContain(PICK);
    expect(main!.emptyAction).toBeFalsy();
  });

  it('用户显式清空：图表中心空态写「点击上方「产业与产品」选择产品开始分析」并带「选择产品」按钮', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const main = harness.chartProps.find((p) => p.hideNamePills !== true);
    expect(main).toBeTruthy();
    expect(String(main!.emptyHint)).toContain(PICK);
    expect(String(main!.emptyHint)).not.toContain(NO_DATA);
    expect(main!.emptyAction).toBeTruthy();
  });

  it('图主体的空提示同口径：数据缺席 → 暂无产品数据', () => {
    harness.emptiedByData = true;
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const main = harness.chartProps.find((p) => p.hideNamePills !== true);
    expect(main).toBeTruthy();
    expect(main!.emptyHint).toContain('暂无产品数据');
  });
});
