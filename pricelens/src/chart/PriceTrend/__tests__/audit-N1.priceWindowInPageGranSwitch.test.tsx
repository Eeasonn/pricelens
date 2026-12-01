// ============================================================
// 2026-11-29 审计修复回归时发现（价格页，不在原审计清单）：页内切粒度时，收窄的查看窗口
// 被复位成整段，而不是按时间跨度换算到新粒度。
// 机理：index.tsx 里「粒度切换 → 窗口端点换算」的 granRef effect 与「查看窗口跨粒度自愈」
// effect 依赖是全量的——同一次提交里前者刚把窗口换算并盖上新戳，后者拿到的还是旧闭包里的
// 戳（≠ 新粒度），随即把窗口复位为 null。注释写的是「页内换算后窗口仍有效，直接盖新粒度戳」。
// 契约：页内切粒度（固定范围）→ 窗口按跨度换算成新桶并盖新戳；挂载时戳 ≠ 当前粒度
// （在别的页面换了粒度再回来）→ 仍复位为整个范围（2026-11-01 的自愈行为保留）。
// 量价页 P2-27 的实现就是「自愈只在挂载期判定」，价格页对齐。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import PriceTrend from '../index';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import { convertWindowIds } from '../helpers';

const harness = vi.hoisted(() => ({
  granularity: 'week' as 'week' | 'month' | 'quarter',
  range: ['202636', '202648'] as [string, string],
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
    useFilters: () => ({
      state: {
        ...actual.defaultFilters,
        mains: [
          {
            id: 'card-x',
            main: { modelId: 'own-huawei-nova-15', romram: '12+256 GB', skuIds: ['own-huawei-nova-15__12-256gb__black'], platform: null },
            compares: [],
          },
        ] as never,
        granularity: harness.granularity,
        rangeStart: harness.range[0],
        rangeEnd: harness.range[1],
        adaptive: false,
      },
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

/** 外壳的 tick 按钮让页面重渲染并读到桩里的新粒度（等价于 store 里的 setGranularity） */
function Shell(): ReactElement {
  const [, tick] = useState(0);
  return (
    <SlotUiProvider>
      <PriceTrend />
      <button type="button" data-testid="shell-tick" onClick={() => tick((t) => t + 1)}>
        tick
      </button>
    </SlotUiProvider>
  );
}

const viewState = (key: string): unknown => JSON.parse(sessionStorage.getItem(`LPL3.view.${key}`) ?? 'null');
const viewStateRaw = (key: string): string | null => sessionStorage.getItem(`LPL3.view.${key}`);

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  harness.granularity = 'week';
  harness.range = ['202636', '202648'];
  harness.chartProps = [];
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('价格页 · 页内切粒度时查看窗口的去向', () => {
  it('周粒度下收窄到 W43–W46，页内切到月（固定范围）→ 窗口按跨度换算成月桶并盖新戳，不被复位', () => {
    sessionStorage.setItem('LPL3.view.dashboard.windowIds', JSON.stringify(['202643', '202646']));
    sessionStorage.setItem('LPL3.view.dashboard.windowIdsGran', JSON.stringify('week'));
    const { getByTestId } = render(<Shell />);
    // 挂载：戳一致，窗口保留
    expect(viewState('dashboard.windowIds')).toEqual(['202643', '202646']);

    // store 的 setGranularity 保持时间跨度：周 36–48 → 月 09–11
    harness.granularity = 'month';
    harness.range = ['202609', '202611'];
    fireEvent.click(getByTestId('shell-tick'));

    expect(viewState('dashboard.windowIds')).toEqual(convertWindowIds(['202643', '202646'], 'week', 'month'));
    expect(viewState('dashboard.windowIds')).toEqual(['202610', '202611']);
    expect(viewStateRaw('dashboard.windowIdsGran')).toBe('"month"');
  });

  it('挂载时戳 ≠ 当前粒度（在别的页面换了粒度再回来）→ 复位为整个范围（2026-11-01 的自愈保留）', () => {
    sessionStorage.setItem('LPL3.view.dashboard.windowIds', JSON.stringify(['202643', '202646']));
    sessionStorage.setItem('LPL3.view.dashboard.windowIdsGran', JSON.stringify('week'));
    harness.granularity = 'month';
    harness.range = ['202609', '202611'];
    render(<Shell />);
    expect(viewState('dashboard.windowIds')).toBeNull();
    expect(viewStateRaw('dashboard.windowIdsGran')).toBe('"month"');
  });

  it('页内切到季同理：换算成季桶', () => {
    sessionStorage.setItem('LPL3.view.dashboard.windowIds', JSON.stringify(['202643', '202646']));
    sessionStorage.setItem('LPL3.view.dashboard.windowIdsGran', JSON.stringify('week'));
    const { getByTestId } = render(<Shell />);
    harness.granularity = 'quarter';
    harness.range = ['2026Q3', '2026Q4'];
    fireEvent.click(getByTestId('shell-tick'));
    expect(viewState('dashboard.windowIds')).toEqual(['2026Q4', '2026Q4']);
    expect(viewStateRaw('dashboard.windowIdsGran')).toBe('"quarter"');
  });
});
