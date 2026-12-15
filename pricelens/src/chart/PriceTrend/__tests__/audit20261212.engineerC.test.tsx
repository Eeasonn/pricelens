// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Chart from '../Chart';
import ChartToolbar from '../ChartToolbar';
import ColumnsView from '../ColumnsView';
import PriceTrend from '../index';
import TrendTables, { type TableGroup } from '../TrendTables';
import { enumerateBuckets } from '../helpers';
import { useSettledVisibleTrack } from '../useVisibleTrackHeight';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import { waitForGeom } from './chartTestUtils';
import type { ColumnGroup } from '../columnsModel';
import type { DetailBucket } from '../tableModel';
import type { MainProduct } from '../../../state/filtersTypes';
import type { Granularity, Series, SeriesPoint } from '../../../dataModel/types';

vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));

class ROStub {
  private cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(el: Element): void {
    setTimeout(() => this.cb([{ target: el, contentRect: { width: 880 } } as ResizeObserverEntry], this as unknown as ResizeObserver), 0);
  }
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ROStub as unknown as typeof ResizeObserver;
}

const harness = vi.hoisted(() => ({
  mains: [] as MainProduct[],
  stateOver: {} as Record<string, unknown>,
  seriesByModel: {} as Record<string, (number | null)[]>,
  weekIds: ['202641', '202642', '202643', '202644', '202645', '202646'],
  setPatch: vi.fn(),
  setColumns: vi.fn(),
}));

vi.mock('../../../dataModel/aggregate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/aggregate')>();
  const stubBuildSeries = (q: {
    groups: { modelId: string; romram: string }[];
    granularity: string;
    startBucket?: string;
    endBucket?: string;
  }): Series[] => {
    const enumerated =
      q.startBucket && q.endBucket
        ? enumerateBuckets(q.granularity as Granularity, q.startBucket, q.endBucket).map((b) => b.id)
        : [];
    const ids =
      enumerated.length > 0
        ? enumerated
        : q.granularity === 'quarter'
          ? ['2026Q3', '2026Q4']
          : q.granularity === 'month'
            ? ['202609', '202610', '202611']
            : harness.weekIds;
    return q.groups.map((g, idx) => {
      const custom = harness.seriesByModel[g.modelId];
      return {
        key: `${g.modelId}__${g.romram.replace(/\s+/g, '')}`,
        isOwn: g.modelId.startsWith('HUA'),
        brand: g.modelId.split('-')[0] || 'HUAWEI',
        label: `${g.modelId} ${g.romram}`,
        skuIds: [`${g.modelId}-sku`],
        color: '#c7000b',
        points: ids.map((id, i) => {
          const customIdx = harness.weekIds.indexOf(id);
          const p = custom
            ? (customIdx >= 0 ? (custom[customIdx] ?? null) : null)
            : 900 + idx * 120 + (i % 8) * 20;
          return {
            bucketId: id,
            xLabel: id,
            anchorDate: '2026-10-14',
            rrp: p != null ? p + 100 : null,
            rrpUsd: p != null ? p + 100 : null,
            rrpLocal: p != null ? (p + 100) * 4 : null,
            price: p,
            priceUsd: p,
            priceLocal: p != null ? p * 4 : null,
            missing: p == null,
            offer: null,
            url: '',
            platform: p != null ? 'OZON' : null,
            shopName: null,
          };
        }),
        platform: null,
        channelBadge: null,
      };
    });
  };
  return {
    ...actual,
    buildSeries: stubBuildSeries,
    dataBucketRange: (g: string) =>
      g === 'quarter' ? ['2026Q3', '2026Q4'] : g === 'month' ? ['202609', '202611'] : ['202641', '202646'],
  };
});

vi.mock('../../../state/FiltersContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../state/FiltersContext')>();
  return {
    ...actual,
    useFilters: () => ({
      state: {
        ...actual.defaultFilters,
        rangeStart: '202641',
        rangeEnd: '202646',
        adaptive: false,
        ...harness.stateOver,
        mains: harness.mains,
      },
      actions: {
        set: (patch: Record<string, unknown>) => {
          harness.setPatch(patch);
          Object.assign(harness.stateOver, patch);
        },
        setColumns: (patch: Record<string, unknown>) => {
          harness.setColumns(patch);
        },
        setMains: (next: MainProduct[]) => {
          harness.mains = next;
        },
      },
    }),
  };
});

const mkCard = (id: string, modelId: string): MainProduct => ({
  id,
  main: { modelId, romram: '12+256GB', skuIds: [`${modelId}-sku`], platform: null },
  compares: [],
});

const mkPt = (id: string, price: number | null): SeriesPoint => ({
  bucketId: id,
  xLabel: id,
  anchorDate: '2026-10-14',
  rrp: price != null ? price + 100 : null,
  price,
  missing: price == null,
  offer: null,
  url: '',
  shopName: null,
});

function ensureStorage(name: 'localStorage' | 'sessionStorage'): Storage {
  const w = window as unknown as Record<string, Storage | undefined>;
  if (w[name] && typeof w[name]!.clear === 'function') return w[name]!;
  const mem = new Map<string, string>();
  const shim: Storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, String(v)),
    removeItem: (k) => void mem.delete(k),
    clear: () => void mem.clear(),
    key: (i) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  };
  Object.defineProperty(window, name, { value: shim, configurable: true, writable: true });
  Object.defineProperty(globalThis, name, { value: shim, configurable: true, writable: true });
  return shim;
}

beforeEach(() => {
  ensureStorage('sessionStorage').clear();
  ensureStorage('localStorage').clear();
  window.history.replaceState(null, '', '/');
  harness.stateOver = {};
  harness.seriesByModel = {};
  harness.weekIds = ['202641', '202642', '202643', '202644', '202645', '202646'];
  harness.mains = [mkCard('c1', 'HUA-A'), mkCard('c2', 'APP-B')];
  harness.setPatch.mockClear();
  harness.setColumns.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('2026-12-12 Engineer C 专项回归（同步 / 摆位锁定与双币 / Y 轴 / 区间卡 / 导出钩子）', () => {
  it('[C-P0-1] 移除「区间同步」后，残留历史 dashboard.rangeSync=false 不再影响 synced=true 同步态，也不渲染区间同步开关', async () => {
    sessionStorage.setItem('LPL3.view.dashboard.synced', JSON.stringify(true));
    sessionStorage.setItem('LPL3.view.dashboard.rangeSync', JSON.stringify(false));

    const view = render(
      <SlotUiProvider>
        <PriceTrend />
      </SlotUiProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('time-sync-toggle').getAttribute('aria-pressed')).toBe('true');
    });
    expect(screen.queryByTestId('range-card-sync-toggle')).toBeNull();
    expect(screen.queryByTestId('range-sync-toggle')).toBeNull();
    expect(screen.queryByText('区间同步')).toBeNull();
    view.unmount();

    const groups: ColumnGroup[] = [
      { key: 'brand|HUA', label: 'Huawei', brand: 'HUAWEI', sels: [harness.mains[0].main!] },
      { key: 'brand|APP', label: 'Apple', brand: 'APPLE', sels: [harness.mains[1].main!] },
    ];
    render(
      <SlotUiProvider>
        <ColumnsView groups={groups} />
      </SlotUiProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('time-sync-toggle').getAttribute('aria-pressed')).toBe('true');
    });
    expect(screen.queryByTestId('range-card-sync-toggle')).toBeNull();
    expect(screen.queryByTestId('range-sync-toggle')).toBeNull();
    expect(screen.queryByText('区间同步')).toBeNull();
  });

  it('[C-P0-2] & [C-P1-2] & [C-P2-3] 价格摆位：翻页离开锁定列自动清除 H3 锁定防全暗、无幽灵 ⚙ 设置 1 角标、列头展示实际在架款数、设置展示可补款数', async () => {
    // 构造 6 个品牌列（列表摆位最多一屏 5 列 → 第 6 列在第二页）；其中 HUA 有 1 款当期有价 + 1 款历史有价当期缺价
    harness.seriesByModel = {
      'HUA-NOW': [900, 910, 920, 930, 940, 950],
      'HUA-OLD': [800, 810, 820, null, null, null],
      'XIA-1': [9000, 9000, 9000, 9000, 9000, 9000],
    };
    // 预写入历史残留的 columns.yLimit，验证价格摆位不会冒出幽灵「设置 1」角标
    const groups: ColumnGroup[] = [
      {
        key: 'brand|HUA',
        label: 'Huawei',
        brand: 'HUAWEI',
        sels: [
          { modelId: 'HUA-NOW', romram: '12+256GB', skuIds: ['HUA-NOW-sku'], platform: null },
          { modelId: 'HUA-OLD', romram: '12+256GB', skuIds: ['HUA-OLD-sku'], platform: null },
        ],
      },
      ...['APP', 'SAM', 'HON', 'VIV', 'XIA'].map((b) => ({
        key: `brand|${b}`,
        label: b,
        brand: b,
        sels: [{ modelId: `${b}-1`, romram: '12+256GB', skuIds: [`${b}-1-sku`], platform: null }],
      })),
    ];
    harness.stateOver = {
      viewMode: 'columns',
      columns: { groupBy: 'brand', layout: 'placement', placementMode: 'list', historyFallback: false },
    };

    render(
      <SlotUiProvider>
        <ColumnsView groups={groups} />
      </SlotUiProvider>,
    );
    await waitFor(() => expect(screen.getAllByTestId('placement-box').length).toBeGreaterThanOrEqual(6));

    // 价格摆位不显示幽灵 ⚙ 设置 1 角标
    expect(screen.queryByTestId('chart-settings-badge')).toBeNull();

    // 首列 Huawei 选了 2 款但当期仅 1 款有价：缺角标题应显示实际摆位 1 款而非历史 2 款
    const notchTitles = screen.getAllByTestId('column-notch-title');
    expect(notchTitles[0].textContent).toContain('1 款');

    // 打开 ⚙ 设置：补全历史价未开启时仍展示「· 可补 1 款」
    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    const settings = await screen.findByTestId('chart-unified-settings');
    expect(settings.textContent).toContain('· 可补 1 款');
    fireEvent.keyDown(document, { key: 'Escape' });

    const boxes = screen.getAllByTestId('placement-box');
    // 若点击尚未进入当前可见轴域的第 6 列超高价卡（y < 0 越出当前页 plotHeight 上界）：
    // 由于第 6 列不在首页 visibleColKeys 内会被自动清除，绝不渲染越界负坐标跨列横线
    fireEvent.click(boxes[5]);
    await waitFor(() => {
      expect(screen.queryByTestId('placement-cross-line')).toBeNull();
    });

    // 锁定首列 Huawei 卡片：跨列参考虚线出现、其余卡半透明
    fireEvent.click(boxes[0]);
    expect(boxes[0].getAttribute('data-locked')).toBe('true');
    expect(screen.getByTestId('placement-cross-line')).toBeTruthy();
    expect(Number(boxes[5].style.opacity)).toBeLessThan(0.5);

    // 点击翻页按钮滚离首列（offset 前进使首列离开当前页可见集）：自动解除锁定，第 6 列卡片不再幽灵变暗
    const nextBtn = screen.getByTestId('slot-next');
    fireEvent.click(nextBtn);
    await waitFor(() => {
      expect(boxes[0].getAttribute('data-locked')).toBeNull();
      expect(screen.queryByTestId('placement-cross-line')).toBeNull();
      expect(boxes[5].style.opacity).toBe('1');
    });
  });

  it('[C-P1-2] ChartToolbar：yRangeScale=null 时即使传入 hasAnyYLimit=true 也不产生幽灵设置计数角标', () => {
    render(
      <ChartToolbar
        mode="unified"
        compactLeft
        currency="usd"
        hasAnyYLimit
        yLimit={{ min: 100, max: 2000 }}
        onYLimit={() => {}}
        yRangeScale={null}
        placementHistoryOn={false}
        placementHistoryCount={3}
        onPlacementHistoryOn={() => {}}
      />,
    );
    expect(screen.queryByTestId('chart-settings-badge')).toBeNull();
  });

  it('摆位设置「补全历史价」：移除旧「全部｜仅近」双钮，统一 AntD 下拉默认「近 4 周」，改选范围自动开启并支持切至「全部」', async () => {
    const onHistoryOn = vi.fn();
    const onHistoryWeeks = vi.fn();
    render(
      <ChartToolbar
        mode="unified"
        compactLeft
        currency="usd"
        placementHistoryOn={false}
        placementHistoryCount={5}
        onPlacementHistoryOn={onHistoryOn}
        placementHistoryUnit="周"
        onPlacementHistoryWeeks={onHistoryWeeks}
      />,
    );
    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    const row = await screen.findByTestId('placement-history-scope-row');
    expect(screen.queryByTestId('placement-history-mode-all')).toBeNull();
    expect(screen.queryByTestId('placement-history-mode-recent')).toBeNull();
    // 默认展示「近 4 周」
    const sel = within(row).getByTestId('placement-history-weeks-select');
    expect(sel.textContent).toContain('近 4 周');

    // 打开下拉选择「近 8 周」→ 自动开启补全历史价并提交 8
    const selector = sel.querySelector('.ant-select-selector') as HTMLElement;
    fireEvent.mouseDown(selector);
    const opt8 = await screen.findByText('近 8 周');
    fireEvent.click(opt8);
    expect(onHistoryWeeks).toHaveBeenCalledWith(8);
    expect(onHistoryOn).toHaveBeenCalledWith(true);

    // 切至「全部」→ 提交 null
    fireEvent.mouseDown(selector);
    const optAll = await screen.findByText('全部');
    fireEvent.click(optAll);
    expect(onHistoryWeeks).toHaveBeenLastCalledWith(null);
    // 点选下拉选项不关闭设置弹层
    expect(screen.getByTestId('chart-unified-settings')).toBeTruthy();
  });

  it('[C-P1-3] Chart：框选 2+ 周但有效价不足 2 期时保持区间卡并提示「所选区间有效价格不足 2 期」，且本币宽涨跌额列宽自适应', async () => {
    const sparseSeries: Series[] = [
      {
        key: 'HUA-S__12',
        isOwn: true,
        brand: 'HUAWEI',
        label: 'HUAWEI Mate 80 12GB',
        skuIds: ['s1'],
        color: '#c7000b',
        points: [mkPt('202641', null), mkPt('202642', 120000), mkPt('202643', 280000), mkPt('202644', 130000)],
        platform: null,
        channelBadge: null,
      },
    ];
    const { container, rerender } = render(
      <Chart
        series={sparseSeries}
        granularity="week"
        currency="local"
        priceTypes={{ discounted: true, rrp: false }}
        tipBand="bottom"
        brush={[0, 1]}
        onBrushChange={() => {}}
        rangeMode="trend"
        onRangeMode={() => {}}
      />,
    );
    await waitForGeom(container);

    // [0, 1] 仅 1 个有效点：保持区间模式卡片，不回退到 W44 最新单周卡
    const emptyNote = await screen.findByTestId('range-summary-empty');
    expect(emptyNote.textContent).toBe('所选区间有效价格不足 2 期');
    expect(screen.getByTestId('tip-bottom-card').getAttribute('data-mode')).toBe('range');

    // 切换到含 2+ 有效点且本币差额较长（如 −RUB / −CLP 大数）的区间：涨跌额列宽自适应 > 56px
    rerender(
      <Chart
        series={sparseSeries}
        granularity="week"
        currency="local"
        priceTypes={{ discounted: true, rrp: false }}
        tipBand="bottom"
        brush={[1, 2]}
        onBrushChange={() => {}}
        rangeMode="trend"
        onRangeMode={() => {}}
      />,
    );
    const row = await screen.findByTestId('range-summary-row');
    const absSpan = row.lastElementChild as HTMLElement;
    expect(parseFloat(absSpan.style.width)).toBeGreaterThan(56);
  });

  it('[C-P1-3] Chart 月/季粒度：彻底移除点击折线下钻，双击时间线仍正常固定单期', async () => {
    const monthSeries: Series[] = [
      {
        key: 'HUA-M__12',
        isOwn: true,
        brand: 'HUAWEI',
        label: 'HUAWEI Pura 90 12GB',
        skuIds: ['m1'],
        color: '#c7000b',
        points: [mkPt('202609', 1000), mkPt('202610', 1000), mkPt('202611', 1000)],
        platform: null,
        channelBadge: null,
      },
    ];
    const onBrushChange = vi.fn();
    const { container } = render(
      <Chart
        series={monthSeries}
        granularity="month"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        gridLeft={60}
        gridTop={36}
        onBrushChange={onBrushChange}
      />,
    );
    await waitForGeom(container);
    const plot = container.firstElementChild as HTMLElement;
    Object.defineProperty(plot, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, right: 880, bottom: 320, width: 880, height: 320, x: 0, y: 0, toJSON: () => ({}) }),
    });

    // 双击有价点：固定第 2 个月桶 [1, 1]
    fireEvent.doubleClick(plot, { clientX: 440, clientY: 150 });
    expect(onBrushChange).toHaveBeenCalledWith([1, 1], true);

    // 单击不触发任何弹窗或下钻
    fireEvent.click(plot, { clientX: 440, clientY: 150, detail: 1 });
    expect(document.querySelector('.ant-modal-wrap')).toBeNull();
  });

  it('[C-P1-4] 时间同步解锁（开→关）：当共享窗口 < 4 桶（如 2 个季度）时不强塞 [win.s, win.e] 触发 4 桶跳变', async () => {
    harness.stateOver = { granularity: 'quarter', rangeStart: '2026Q3', rangeEnd: '2026Q4', adaptive: false };
    render(
      <SlotUiProvider>
        <PriceTrend />
      </SlotUiProvider>,
    );
    const syncBtn = await screen.findByTestId('time-sync-toggle');
    expect(syncBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(syncBtn);
    expect(syncBtn.getAttribute('aria-pressed')).toBe('false');
    expect(JSON.parse(sessionStorage.getItem('LPL3.view.dashboard.panelWins') ?? '{}')).toEqual({});
  });

  it('[C-P1-5] & [C-P2-5] TrendTables：合并视图切国家即使桶 ID 不变也自动滚回最新周；最新周按钮遵循 scrollBehaviorOf()', () => {
    const bks: DetailBucket[] = Array.from({ length: 10 }, (_, i) => ({
      id: `2026${39 + i}`,
      xLabel: `10-${10 + i}`,
      anchorDate: '2026-10-14',
    }));
    const mkGrp = (id: string, key: string): TableGroup => ({
      id,
      label: id,
      mainKey: key,
      series: [
        {
          key,
          isOwn: true,
          brand: 'HUAWEI',
          label: key,
          skuIds: [`${key}-sku`],
          color: '#c7000b',
          points: bks.map((b) => mkPt(b.id, 999)),
          platform: null,
          channelBadge: null,
        },
      ],
    });
    sessionStorage.setItem('LPL3.view.dashboard.detailLayout', JSON.stringify('merged'));
    harness.stateOver = { countryCode: 'RU' };

    const { rerender } = render(
      <TrendTables
        groups={[mkGrp('g1', 'HUA-1__12'), mkGrp('g2', 'APP-2__12')]}
        buckets={bks}
        currency="usd"
        granularity="week"
      />,
    );
    const scroller = screen.getByTestId('trend-table-scroll');
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 400 });
    Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 1400 });

    // 用户在 RU 向左横滚到历史周
    scroller.scrollLeft = 120;
    fireEvent.scroll(scroller);
    expect(scroller.scrollLeft).toBe(120);

    // 减少动态效果开启时，「最新周 →」使用 behavior: 'auto'
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((q: string) => ({
      matches: q.includes('prefers-reduced-motion'),
      media: q,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    const scrollToSpy = vi.fn();
    scroller.scrollTo = scrollToSpy;
    fireEvent.click(screen.getByTestId('detail-jump-latest'));
    expect(scrollToSpy).toHaveBeenCalledWith({ left: 1400, behavior: 'auto' });
    window.matchMedia = origMatchMedia;

    // 再次滚回左侧，然后切换国家到 SA（桶 ID 相同）：应重新自动钉到最新周（maxScroll = 1000）
    scroller.scrollLeft = 80;
    fireEvent.scroll(scroller);
    harness.stateOver = { countryCode: 'SA' };
    rerender(
      <TrendTables
        groups={[mkGrp('g1', 'HUA-1__12'), mkGrp('g2', 'APP-2__12')]}
        buckets={bks}
        currency="usd"
        granularity="week"
      />,
    );
    expect(scroller.scrollLeft).toBe(1000);
  });

  it('[C-P2-1] useSettledVisibleTrack：横向滚动途中冻结 visibleKeys，但滑入更高卡片时立即扩展 trackHeight，滚停 120ms 后再收紧', () => {
    vi.useFakeTimers();
    const track = document.createElement('div');
    Object.defineProperty(track, 'clientWidth', { value: 800, configurable: true });
    track.getBoundingClientRect = () =>
      ({ left: 0, right: 800, top: 0, bottom: 500, width: 800, height: 500, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    let cardLefts = [0, 410, 820];
    const cardHeights = [360, 380, 640];
    cardHeights.forEach((h, idx) => {
      const child = document.createElement('div');
      Object.defineProperty(child, 'offsetHeight', { value: h, configurable: true });
      child.getBoundingClientRect = () =>
        ({
          left: cardLefts[idx],
          right: cardLefts[idx] + 390,
          top: 0,
          bottom: h,
          width: 390,
          height: h,
          x: cardLefts[idx],
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect;
      track.appendChild(child);
    });

    function Probe({ offset }: { offset: number }) {
      const res = useSettledVisibleTrack({
        trackEl: track,
        allKeys: ['k1', 'k2', 'k3'],
        navOffset: offset,
        capacity: 2,
        padTop: 11,
        padBottom: 2,
        onNavScroll: () => {},
        settleMs: 120,
      });
      return (
        <div>
          <span data-testid="vis">{res.visibleKeys.join(',')}</span>
          <span data-testid="th">{String(res.trackHeight ?? 'auto')}</span>
          <button type="button" data-testid="trig-scroll" onClick={res.onTrackScroll}>
            scroll
          </button>
        </div>
      );
    }

    const { rerender } = render(<Probe offset={0} />);
    expect(screen.getByTestId('vis').textContent).toBe('k1,k2');
    expect(screen.getByTestId('th').textContent).toBe(String(380 + 11 + 2));

    // 向右滚动途中：k3（640px 高）进入视口，visibleKeys 保持冻结在 k1,k2，但 trackHeight 立即扩展至 653 防裁切
    cardLefts = [-410, 0, 410];
    fireEvent.click(screen.getByTestId('trig-scroll'));
    rerender(<Probe offset={1} />);
    expect(screen.getByTestId('vis').textContent).toBe('k1,k2');
    expect(screen.getByTestId('th').textContent).toBe(String(640 + 11 + 2));

    // 120ms 滚停结算后 visibleKeys 更新为 k2,k3
    act(() => {
      vi.advanceTimersByTime(130);
    });
    expect(screen.getByTestId('vis').textContent).toBe('k2,k3');

    // 再滚回矮卡 k1,k2：滚动途中不立刻收缩（保持 653），120ms 滚停后才收紧回 393
    cardLefts = [0, 410, 820];
    fireEvent.click(screen.getByTestId('trig-scroll'));
    rerender(<Probe offset={0} />);
    expect(screen.getByTestId('th').textContent).toBe(String(640 + 11 + 2));
    act(() => {
      vi.advanceTimersByTime(130);
    });
    expect(screen.getByTestId('vis').textContent).toBe('k1,k2');
    expect(screen.getByTestId('th').textContent).toBe(String(380 + 11 + 2));
  });

  it('[C-P2-4] & [P-P1-4] & [R-P0-1] 跨视图共享 hiddenSeriesKeys、URL cf=0/ts=0/ys=0 种子与 Briefing 导出隐藏钩子', async () => {
    window.history.replaceState(null, '', '/?cf=0&ts=0&ys=0');
    sessionStorage.setItem('LPL3.view.dashboard.hiddenSeriesKeys', JSON.stringify(['HUA-A__12+256GB']));

    const pg = render(
      <SlotUiProvider>
        <PriceTrend fixMode onExitFixMode={() => {}} />
      </SlotUiProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('y-align-toggle').getAttribute('aria-pressed')).toBe('false'));
    expect(screen.getByTestId('time-sync-toggle').getAttribute('aria-pressed')).toBe('false');
    expect(JSON.parse(sessionStorage.getItem('LPL3.view.dashboard.carryGap') ?? 'true')).toBe(false);

    // 导出隐藏钩子检查：y-align-anchor 为 visibility，纠错条外层与时间轨行为 true
    expect(screen.getByTestId('y-align-anchor').getAttribute('data-export-hide')).toBe('visibility');
    expect(screen.getByTestId('fix-mode-bar').parentElement?.getAttribute('data-export-hide')).toBe('true');
    expect(screen.getByTestId('time-sync-toggle').closest('[data-export-hide="true"]')).not.toBeNull();

    pg.unmount();

    // 切换到品牌视图（ColumnsView 挂载）：同一选品下 hiddenSeriesKeys 持久保留不被挂载清空
    const groups: ColumnGroup[] = [
      { key: 'brand|HUA', label: 'Huawei', brand: 'HUAWEI', sels: [harness.mains[0].main!] },
      { key: 'brand|APP', label: 'Apple', brand: 'APPLE', sels: [harness.mains[1].main!] },
    ];
    render(
      <SlotUiProvider>
        <ColumnsView groups={groups} fixMode onExitFixMode={() => {}} />
      </SlotUiProvider>,
    );
    await waitFor(() => expect(screen.getAllByTestId('columns-card')).toHaveLength(2));
    expect(JSON.parse(sessionStorage.getItem('LPL3.view.dashboard.hiddenSeriesKeys') ?? '[]')).toEqual(['HUA-A__12+256GB']);
    expect(screen.getByTestId('y-align-anchor').getAttribute('data-export-hide')).toBe('visibility');
    expect(screen.getByTestId('fix-mode-bar').parentElement?.getAttribute('data-export-hide')).toBe('true');
    expect(screen.getByTestId('time-sync-toggle').closest('[data-export-hide="true"]')).not.toBeNull();
  });

  it('Plumbing：PriceTrend 为每个 TableGroup 附带真实产品组名且同名按配置消歧；ColumnsView 摆位补全历史价回传 rrp / altRrp / point 与状态胶囊', async () => {
    // 1) PriceTrend：同名型号不同配置 + 自定义组名均准确落入 onSeriesWindow 的 TableGroup.label
    harness.mains = [
      {
        id: 'card-a',
        main: { modelId: 'HUA-A', romram: '12+256GB', skuIds: ['s-ha'], platform: null },
        compares: [],
      },
      {
        id: 'card-a-2',
        main: { modelId: 'HUA-A', romram: '16+512GB', skuIds: ['s-ha2'], platform: null },
        compares: [],
      },
      {
        id: 'card-b',
        label: '旗舰自定义组',
        main: { modelId: 'APP-B', romram: '256GB', skuIds: ['s-ab'], platform: null },
        compares: [],
      },
    ];
    const reportedTrendGroups: TableGroup[][] = [];
    const ptView = render(
      <SlotUiProvider>
        <PriceTrend onSeriesWindow={(g) => reportedTrendGroups.push(g)} />
      </SlotUiProvider>,
    );
    await waitFor(() => expect(reportedTrendGroups.length).toBeGreaterThan(0));
    const latestTrend = reportedTrendGroups[reportedTrendGroups.length - 1];
    expect(latestTrend.map((g) => g.label)).toEqual([
      'HUA-A（12+256GB）',
      'HUA-A（16+512GB）',
      '旗舰自定义组',
    ]);
    ptView.unmount();

    // 2) ColumnsView 摆位模式开启补全历史价（默认近 4 周）：状态胶囊显示「已补近 4 周 · 1 款」，
    //    且 onSeriesWindow 上报的 placementBackfill 含 rrp / altRrp / point 完整字段
    harness.seriesByModel = {
      'HUA-A': [760, 770, 775, 780, 790, 799],
      'HUA-OLD': [610, 620, 630, 640, 650, null],
    };
    harness.stateOver = {
      viewMode: 'columns',
      columns: { groupBy: 'brand', baselineKey: null, layout: 'placement', historyFallback: true },
      rangeStart: '202641',
      rangeEnd: '202646',
    };
    const colGroups: ColumnGroup[] = [
      {
        key: 'brand|HUAWEI',
        label: 'Huawei',
        brand: 'HUAWEI',
        sels: [
          { modelId: 'HUA-A', romram: '12+256GB', skuIds: ['HUA-A-sku'], platform: null },
          { modelId: 'HUA-OLD', romram: '12+256GB', skuIds: ['HUA-OLD-sku'], platform: null },
        ],
      },
    ];
    const reportedColGroups: TableGroup[][] = [];
    const { rerender } = render(
      <SlotUiProvider>
        <ColumnsView groups={colGroups} onSeriesWindow={(g) => reportedColGroups.push(g)} />
      </SlotUiProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('placement-history-active-pill').textContent).toContain('已补近 4 周'));
    expect(screen.getByTestId('placement-history-active-pill').textContent).toContain('1 款');

    const latestCol = reportedColGroups[reportedColGroups.length - 1];
    const bf = latestCol[0]?.placementBackfill?.['HUA-OLD__12+256GB'] as
      | (NonNullable<TableGroup['placementBackfill']>[string] & { rrp?: number | null; altRrp?: number | null; point?: { bucketId: string; platform?: string | null } | null })
      | undefined;
    expect(bf).toBeTruthy();
    expect(bf?.price).toBe(650);
    expect(bf?.altPrice).toBe(2600);
    expect(bf?.rrp).toBe(750);
    expect(bf?.altRrp).toBe(3000);
    expect(bf?.weekId).toBe('202645');
    expect(bf?.targetBucketId).toBe('202646');
    expect(bf?.point?.bucketId).toBe('202645');
    expect(bf?.point?.platform).toBe('OZON');

    // 显式选择「全部」（historyFallbackWeeks: null）→ 状态胶囊显示「已补全部 · 1 款」
    harness.stateOver = {
      ...harness.stateOver,
      columns: { groupBy: 'brand', baselineKey: null, layout: 'placement', historyFallback: true, historyFallbackWeeks: null },
    };
    rerender(
      <SlotUiProvider>
        <ColumnsView groups={colGroups} onSeriesWindow={(g) => reportedColGroups.push(g)} />
      </SlotUiProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('placement-history-active-pill').textContent).toContain('已补全部'));
  });
});
