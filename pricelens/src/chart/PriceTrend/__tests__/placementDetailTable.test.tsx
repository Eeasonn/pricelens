// ============================================================
// Item 7 & Item 8 专项测试：
// 1) PlacementDetailTable（价格摆位单时点快照表）：顶栏仅 2 控件、行序（品牌列序 + 降价 + 当期无价置底）、
//    历史回填（含 rrp/altRrp/point 完整补齐折扣率/offer/外链）、表内独立双币开关、USD 本币禁用、Excel 导出；
// 2) Dashboard 四视图明细路由：
//    - 产品组：开放价差基准切换（dashboard.compareBaselineByGroup，不修改 state.mains）、组名展示、过期覆盖回落；
//    - 品牌组：分列价格明细 + columns.baselineByGroup；
//    - 价格摆位：挂载 PlacementDetailTable，不出现价差/基准/分页签/密度/去处理；
//    - 合并单图：挂载 TrendTables(mergedOnly=true)，不出现分页签切换/价差/基准，保留双币/密度/导出。
// ============================================================
// @vitest-environment jsdom
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App as AntdApp } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PlacementDetailTable from '../PlacementDetailTable';
import type { DetailBucket, TableGroup } from '../TrendTables';
import type { Series, SeriesPoint } from '../../../dataModel/types';
import type { XlsxSheet } from '../../../dataModel/xlsx';
import * as fx from '../../../state/fx';

const xlsxCalls: { sheets: XlsxSheet[]; file: string }[] = [];
vi.mock('../../../dataModel/xlsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/xlsx')>();
  return {
    ...actual,
    downloadXlsx: (sheets: XlsxSheet[], file: string) => {
      xlsxCalls.push({ sheets, file });
    },
  };
});

// 轻量桩件：隔离 Dashboard 路由测试，不依赖主图 ECharts 渲染
const stubWindowRef: {
  compare?: { groups: TableGroup[]; buckets: DetailBucket[]; highlightBucketIds?: string[] };
  columns?: { groups: TableGroup[]; buckets: DetailBucket[]; highlightBucketIds?: string[] };
} = {};

vi.mock('../index', () => ({
  default: (props: { onSeriesWindow?: (g: TableGroup[], b: DetailBucket[], h?: string[]) => void }) => {
    useEffect(() => {
      if (stubWindowRef.compare) {
        props.onSeriesWindow?.(
          stubWindowRef.compare.groups,
          stubWindowRef.compare.buckets,
          stubWindowRef.compare.highlightBucketIds,
        );
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <div data-testid="stub-price-trend" />;
  },
}));

vi.mock('../ColumnsView', () => ({
  default: (props: { onSeriesWindow?: (g: TableGroup[], b: DetailBucket[], h?: string[]) => void }) => {
    useEffect(() => {
      if (stubWindowRef.columns) {
        props.onSeriesWindow?.(
          stubWindowRef.columns.groups,
          stubWindowRef.columns.buckets,
          stubWindowRef.columns.highlightBucketIds,
        );
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <div data-testid="stub-columns-view" />;
  },
}));

import Dashboard from '../../../pages/Dashboard';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import { ChartContentProvider } from '../../../state/chartContent';
import { SlotUiProvider, useSlotUi } from '../../../components/ProductPicker/slotUi';

const mkPt = (
  bucketId: string,
  xLabel: string,
  price: number | null,
  rrp: number | null,
  extra?: Partial<SeriesPoint>,
): SeriesPoint => ({
  bucketId,
  xLabel,
  anchorDate: '2026-12-09',
  rrp,
  price,
  priceUsd: price,
  priceLocal: price != null ? price * 80 : null,
  rrpUsd: rrp,
  rrpLocal: rrp != null ? rrp * 80 : null,
  missing: price == null,
  offer: null,
  url: price != null ? `https://shop.example/${bucketId}` : '',
  shopName: null,
  platform: price != null ? 'Ozon' : null,
  channelName: price != null ? 'Ozon' : null,
  ...extra,
});

const buckets: DetailBucket[] = [
  { id: '202648', xLabel: '11-25', anchorDate: '2026-11-25' },
  { id: '202650', xLabel: '12-09', anchorDate: '2026-12-09' },
];

const hwHigh: Series = {
  key: 'own-huawei-mate-xt__16+512gb',
  isOwn: true,
  brand: 'HUAWEI',
  label: 'Mate XT 16+512GB',
  skuIds: ['sku-hw-high'],
  color: '#c7000b',
  points: [
    mkPt('202648', '11-25', 2200, 2500),
    mkPt('202650', '12-09', 2100, 2500, {
      platform: 'DNS',
      url: 'https://dns.example/mate-xt',
      offer: {
        discount: {
          kind: 'discount',
          promoName: '年终促',
          headline: '-16%',
          detail: '年终满减立减 $400，赠原装保护壳与两年碎屏险',
          endDate: '2026-12-20',
          remainingDays: 10,
        },
      },
    }),
  ],
};

const hwLowBackfill: Series = {
  key: 'own-huawei-pura-90s__12+256gb',
  isOwn: true,
  brand: 'HUAWEI',
  label: 'Pura 90s 12+256GB',
  skuIds: ['sku-hw-low'],
  color: '#c7000b',
  points: [
    mkPt('202648', '11-25', 900, 1000, {
      platform: 'MVideo',
      url: 'https://mvideo.example/pura-90s',
    }),
    mkPt('202650', '12-09', null, null),
  ],
};

const hwMissing: Series = {
  key: 'own-huawei-nova-15__8+256gb',
  isOwn: true,
  brand: 'HUAWEI',
  label: 'nova 15 8+256GB',
  skuIds: ['sku-hw-miss'],
  color: '#c7000b',
  points: [mkPt('202648', '11-25', null, null), mkPt('202650', '12-09', null, null)],
};

const appleMid: Series = {
  key: 'cmp-apple-iphone-17__12+256gb',
  isOwn: false,
  brand: 'APPLE',
  label: 'iPhone 17 12+256GB',
  skuIds: ['sku-ap-mid'],
  color: '#1d1d1f',
  points: [
    mkPt('202648', '11-25', 1350, 1400),
    mkPt('202650', '12-09', 1300, 1400, { platform: 'Ozon', url: 'https://ozon.example/ip17' }),
  ],
};

const appleTop: Series = {
  key: 'cmp-apple-iphone-17-pro__12+512gb',
  isOwn: false,
  brand: 'APPLE',
  label: 'iPhone 17 Pro 12+512GB',
  skuIds: ['sku-ap-top'],
  color: '#1d1d1f',
  points: [
    mkPt('202648', '11-25', 1650, 1700),
    mkPt('202650', '12-09', 1600, 1700, { platform: 'Ozon', url: 'https://ozon.example/ip17pro' }),
  ],
};

afterEach(() => {
  cleanup();
  xlsxCalls.length = 0;
  stubWindowRef.compare = undefined;
  stubWindowRef.columns = undefined;
  window.sessionStorage?.clear?.();
  window.localStorage?.clear?.();
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('PlacementDetailTable · 价格摆位单时点快照表（Item 8A）', () => {
  const buildGroups = (): TableGroup[] => [
    {
      id: 'columns-brand|HUAWEI',
      label: '华为',
      mainKey: null,
      // 故意乱序：missing / low / high，验证排序按品牌列序 + 价降序 + 无价置底
      series: [hwMissing, hwLowBackfill, hwHigh],
      placementBackfill: {
        [hwLowBackfill.key]: {
          price: 900,
          altPrice: 72000,
          rrp: 1000,
          altRrp: 80000,
          weekId: '202648',
          targetBucketId: '202650',
          point: hwLowBackfill.points[0],
        },
      },
    },
    {
      id: 'columns-brand|APPLE',
      label: 'Apple',
      mainKey: null,
      series: [appleMid, appleTop],
    },
  ];

  it('渲染干净单时点快照表：顶栏仅 2 控件、无价差/分页签/密度/去处理、排序正确且补全项带历史标签/RRP/折扣率/外链', () => {
    fx.setLocalCurrencyByCountry('RU');
    render(
      <PlacementDetailTable
        groups={buildGroups()}
        buckets={buckets}
        currency="usd"
        granularity="week"
        highlightBucketIds={['202650']}
      />,
    );

    const root = screen.getByTestId('placement-detail-table');
    expect(within(root).getByRole('heading', { level: 2 }).textContent).toBe('价格摆位明细');
    expect(within(root).getByTestId('placement-detail-period').textContent).toBe('2026W50（12-09）');
    expect(within(root).getByTestId('placement-detail-backfill-pill').textContent).toBe('含历史补全（1 款）');

    // 仅 2 控件，不含 TrendTables 专属杂项
    expect(within(root).getByTestId('placement-detail-dual-currency')).toBeTruthy();
    expect(within(root).getByTestId('placement-detail-export')).toBeTruthy();
    expect(within(root).queryByTestId('detail-layout-toggle')).toBeNull();
    expect(within(root).queryByTestId('detail-density-toggle')).toBeNull();
    expect(within(root).queryByTestId('detail-baseline')).toBeNull();
    expect(within(root).queryByTestId('detail-go-fix')).toBeNull();
    expect(within(root).queryByText('产品价差')).toBeNull();

    // 8 列标准表头
    const headers = within(root).getAllByRole('columnheader').map((el) => el.textContent);
    expect(headers).toEqual(['品牌', '产品', '配置', '折后价', 'RRP', '折扣率', '促销权益', '平台 / 链接']);

    // 行序：华为有价降序（Mate XT $2,100 → Pura 90s $900 补全）→ Apple 有价降序（iPhone 17 Pro $1,600 → iPhone 17 $1,300）→ 无价置底（nova 15）
    const rows = within(root).getAllByTestId('placement-detail-row');
    expect(rows).toHaveLength(5);
    expect(rows.map((r) => within(r).getByTestId('placement-detail-prod-name').textContent)).toEqual([
      'Mate XT',
      'Pura 90s 12+256GB',
      'iPhone 17 Pro',
      'iPhone 17',
      'nova 15',
    ]);

    // 历史补全行：带 2026W48 标签、保留 RRP $1,000、算出折扣率 −10.0%、保留 MVideo 链接
    const bfRow = rows[1];
    expect(bfRow.getAttribute('data-backfill')).toBe('true');
    expect(within(bfRow).getByTestId('placement-detail-backfill-tag').textContent).toBe('2026W48');
    expect(bfRow.textContent).toContain('$900');
    expect(bfRow.textContent).toContain('$1,000');
    expect(bfRow.textContent).toContain('−10.0%');
    expect(within(bfRow).getByTestId('placement-detail-link').getAttribute('href')).toBe('https://mvideo.example/pura-90s');

    // 无价行置底并显示「当期无价」
    const missRow = rows[4];
    expect(missRow.getAttribute('data-missing')).toBe('true');
    expect(within(missRow).getByTestId('placement-detail-missing-price').textContent).toBe('当期无价');

    // 独立双币开关：开启后单行展示「USD / 本币」，并带 spaces around `/`
    const dualBtn = within(root).getByTestId('placement-detail-dual-currency');
    expect(dualBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(dualBtn);
    expect(dualBtn.getAttribute('aria-pressed')).toBe('true');
    expect(rows[0].textContent).toContain('$2,100 / 168 000 ₽');
    expect(rows[0].textContent).toContain('$2,500 / 200 000 ₽');
    expect(bfRow.textContent).toContain('$900 / 72 000 ₽');

    // 导出 Excel：单 sheet「价格摆位明细」，含双币文本、折扣率数值、平台超链接与「当期无价」
    fireEvent.click(within(root).getByTestId('placement-detail-export'));
    expect(xlsxCalls).toHaveLength(1);
    const { sheets, file } = xlsxCalls[0];
    expect(file).toMatch(/^价格摆位明细-[A-Z]{2}-周-2026W50\.xlsx$/);
    expect(sheets).toHaveLength(1);
    expect(sheets[0].name).toBe('价格摆位明细');
    expect(sheets[0].rows[0]).toEqual(['品牌', '产品', '配置', '折后价（双币）', 'RRP（双币）', '折扣率', '促销权益', '平台 / 链接']);
    expect(sheets[0].rows[1][3]).toBe('$2,100 / 168 000 ₽');
    expect(sheets[0].rows[1][7]).toEqual({ v: 'DNS', l: 'https://dns.example/mate-xt' });
    expect(sheets[0].rows[2][3]).toBe('$900 / 72 000 ₽（2026W48）');
    expect(sheets[0].rows[5][3]).toBe('当期无价');
  });

  it('本币即为 USD 时禁用「美金 / 本币」按钮且不重复双币', () => {
    const spy = vi.spyOn(fx, 'getLocalCurrency').mockReturnValue('USD');
    render(
      <PlacementDetailTable
        groups={buildGroups()}
        buckets={buckets}
        currency="usd"
        granularity="week"
      />,
    );
    const dualBtn = screen.getByTestId('placement-detail-dual-currency') as HTMLButtonElement;
    expect(dualBtn.disabled).toBe(true);
    fireEvent.click(dualBtn);
    expect(dualBtn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getAllByTestId('placement-detail-row')[0].textContent).not.toContain(' / ');
    spy.mockRestore();
  });
});

describe('Dashboard · 四视图明细表路由与产品组基准切换（Items 7 & 8）', () => {
  function ModeHarness(props: {
    initViewMode: 'compare' | 'columns';
    initLayout?: 'trend' | 'placement';
    initMerge?: boolean;
    onInspectMains?: (mainsJson: string) => void;
  }) {
    const { state, actions } = useFilters();
    const { setMergeView } = useSlotUi();
    useEffect(() => {
      actions.set({
        viewMode: props.initViewMode,
        columns: { ...state.columns, layout: props.initLayout ?? 'trend' },
      });
      setMergeView(Boolean(props.initMerge));
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    useEffect(() => {
      props.onInspectMains?.(JSON.stringify(state.mains));
    }, [state.mains, props]);
    return <Dashboard />;
  }

  const renderDash = (opts: {
    initViewMode: 'compare' | 'columns';
    initLayout?: 'trend' | 'placement';
    initMerge?: boolean;
    onInspectMains?: (mainsJson: string) => void;
  }) =>
    render(
      <AntdApp>
        <FiltersProvider>
          <ChartContentProvider>
            <SlotUiProvider>
              <ModeHarness {...opts} />
            </SlotUiProvider>
          </ChartContentProvider>
        </FiltersProvider>
      </AntdApp>,
    );

  it('产品组模式：支持切换价差基准与「无（只看价格）」，仅写会话态不修改 state.mains，且页签显示组名', async () => {
    const groupA: TableGroup = {
      id: 'card-a',
      label: 'Mate XT',
      mainKey: hwHigh.key,
      series: [hwHigh, appleTop],
    };
    const groupB: TableGroup = {
      id: 'card-b',
      label: '自定义对比组',
      mainKey: appleMid.key,
      series: [appleMid, hwLowBackfill],
    };
    stubWindowRef.compare = { groups: [groupA, groupB], buckets };

    const mainsHistory: string[] = [];
    renderDash({
      initViewMode: 'compare',
      initMerge: false,
      onInspectMains: (s) => mainsHistory.push(s),
    });

    const detailSec = await screen.findByTestId('detail-table-section');
    // 页签展示准确组名
    const tabs = within(detailSec).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Mate XT', '自定义对比组']);

    // 产品组开放价差基准选择器与产品价差
    const picker = within(detailSec).getByTestId('detail-baseline');
    expect(picker.textContent).toContain('价差基准');
    expect(within(detailSec).getByText('产品价差')).toBeTruthy();

    const mainsBefore = mainsHistory[mainsHistory.length - 1];

    // 将 Mate XT 组基准切为 iPhone 17 Pro
    const combobox = within(picker).getByRole('combobox');
    fireEvent.mouseDown(combobox.closest('.ant-select-selector') ?? combobox);
    const opts = await screen.findAllByRole('option');
    const appleOpt = opts.find((o) => o.textContent?.includes('iPhone 17 Pro'))!;
    expect(appleOpt).toBeTruthy();
    fireEvent.click(appleOpt);

    await waitFor(() => {
      const baseRow = within(detailSec).getByText('基准').closest('[role="row"]');
      expect(baseRow?.textContent).toContain('iPhone 17 Pro');
    });
    // 绝不修改 state.mains
    expect(mainsHistory[mainsHistory.length - 1]).toBe(mainsBefore);

    // 切为「无（只看价格）」→ 隐藏产品价差
    fireEvent.mouseDown(combobox.closest('.ant-select-selector') ?? combobox);
    const opts2 = await screen.findAllByRole('option');
    const noneOpt = opts2.find((o) => o.textContent === '无（只看价格）')!;
    fireEvent.click(noneOpt);

    await waitFor(() => {
      expect(within(detailSec).queryByText('产品价差')).toBeNull();
    });
    expect(mainsHistory[mainsHistory.length - 1]).toBe(mainsBefore);
  });

  it('合并单图模式：强制 mergedOnly 价格明细，隐藏分页签切换、产品价差与价差基准', async () => {
    stubWindowRef.compare = {
      groups: [
        { id: 'card-a', label: 'Mate XT', mainKey: hwHigh.key, series: [hwHigh, appleTop] },
        { id: 'card-b', label: 'Apple 组', mainKey: appleMid.key, series: [appleTop, appleMid] },
      ],
      buckets,
    };

    window.history.replaceState(null, '', '/?i=phone');
    renderDash({ initViewMode: 'compare', initMerge: true });

    const detailSec = await screen.findByTestId('detail-table-section');
    await waitFor(() => {
      expect(within(detailSec).getByRole('heading', { level: 2 }).textContent).toBe('价格明细');
    });
    expect(within(detailSec).queryByTestId('detail-layout-toggle')).toBeNull();
    expect(within(detailSec).queryByRole('tablist')).toBeNull();
    expect(within(detailSec).queryByTestId('detail-baseline')).toBeNull();
    expect(within(detailSec).queryByText('产品价差')).toBeNull();
    // 保留双币 / 密度 / 导出 Excel
    expect(within(detailSec).getByTestId('detail-dual-currency-toggle')).toBeTruthy();
    expect(within(detailSec).getByTestId('detail-density-toggle')).toBeTruthy();
    expect(within(detailSec).getByTestId('export-detail-xlsx')).toBeTruthy();
  });

  it('价格摆位模式：挂载独立 PlacementDetailTable，不出现产品价差与趋势表控件', async () => {
    stubWindowRef.columns = {
      groups: [
        { id: 'columns-brand|HUAWEI', label: '华为', mainKey: hwHigh.key, series: [hwHigh] },
        { id: 'columns-brand|APPLE', label: 'Apple', mainKey: appleTop.key, series: [appleTop] },
      ],
      buckets,
      highlightBucketIds: ['202650'],
    };

    renderDash({ initViewMode: 'columns', initLayout: 'placement', initMerge: false });

    const placementTable = await screen.findByTestId('placement-detail-table');
    expect(within(placementTable).getByRole('heading', { level: 2 }).textContent).toBe('价格摆位明细');
    expect(within(placementTable).queryByText('产品价差')).toBeNull();
    expect(within(placementTable).queryByTestId('detail-baseline')).toBeNull();
    expect(within(placementTable).queryByTestId('detail-layout-toggle')).toBeNull();
    expect(within(placementTable).queryByTestId('detail-density-toggle')).toBeNull();
  });
});
