// @vitest-environment jsdom
/** 价格候选与采信 UI 单测（REQ-13 / REQ-14 / REQ-15 / REQ-16）：
 *  1) PriceDetailPage：「只看多候选」开关、颜色/店铺列、批量采信同组冲突阻断与原子切换、openCandidates 深链直开；
 *  2) CandidateModal：按 (采集日期, 颜色, 店铺, 版本说明, 行ID) 排号、取价中/已采信标签、原子采信/取消采信、编辑颜色店铺；
 *  3) TrendTables：所有用户可见取价来源（颜色·店铺·采集日期）；仅有权编辑用户在多候选时看到「N 个候选」入口。 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CleanIssue, QueryParams, TableRow } from '../../../data/adminApi';
import type { Series } from '../../../dataModel/types';
import { startAuthSession } from '../../../auth/session';

const mockState = vi.hoisted(() => ({
  serviceMode: true,
  rows: [] as TableRow[],
  issues: [] as CleanIssue[],
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return {
    ...actual,
    isServiceMode: () => mockState.serviceMode,
  };
});

vi.mock('../../../data/adminApi', async (orig) => {
  const actual = await orig<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    queryTable: vi.fn(async (table: string, p: QueryParams = {}) => {
      if (table === '补采任务') return { total: 0, rows: [], columns: [] };
      const filters = p.filters ?? {};
      const matched = mockState.rows.filter((r) =>
        Object.entries(filters).every(([k, v]) => !v || (r[k] ?? '') === v),
      );
      return { total: matched.length, rows: matched, columns: actual.PRICE_COLUMNS };
    }),
    fetchAllRows: vi.fn(async (table: string, p: QueryParams = {}) => {
      if (table === '补采任务') return { total: 0, rows: [], columns: [] };
      const filters = p.filters ?? {};
      const matched = mockState.rows.filter((r) =>
        Object.entries(filters).every(([k, v]) => !v || (r[k] ?? '') === v),
      );
      return { total: matched.length, rows: matched, columns: actual.PRICE_COLUMNS };
    }),
    fetchCleanCheck: vi.fn(async () => ({
      total: mockState.issues.length,
      counts: { version_diff: mockState.issues.length },
      issues: mockState.issues,
      config: actual.DEFAULT_CLEAN_CONFIG,
      defaults: actual.DEFAULT_CLEAN_CONFIG,
    })),
    writeRows: vi.fn(async (_table: string, upserts: TableRow[], deletes: string[]) => ({
      results: [],
      summary: { update: upserts.length, new: 0, unchanged: 0, error: 0 },
      backupId: '20261204-200000-采信',
      packVersion: 'v-next',
      deleted: deletes.length,
    })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    fetchRawCommitStatus: vi.fn(async () => ({
      rawRows: 3,
      displayRows: 2,
      hasPendingRawCommit: true,
      preview: {
        workRows: 3,
        dashboardRows: 2,
        collapsedVersions: 1,
        invalidSkipped: 0,
        trustedUsedCount: 1,
        displayRowsBefore: 2,
        willInsert: 0,
        willUpdate: 1,
        unchanged: 1,
        willKeepUntouched: 0,
        willRemoveOnReplace: 0,
      },
      tablesVersion: 'v1',
    })),
    commitRawToDisplay: vi.fn(async () => ({
      ok: true,
      mode: 'upsert',
      changed: true,
      backupId: 'BK-COMMIT-1',
      inserted: 0,
      updated: 1,
      unchanged: 1,
      removed: 0,
      displayRows: 2,
      tablesVersion: 'v2',
    })),
    fetchAdjudicationQueue: vi.fn(async () => ({
      queue: 'outlier',
      total: 0,
      items: [],
      queueCounts: { spread: 0, same_price: 0, mom: 0, cross_platform: 0, outlier: 0, rrp_ratio: 0, single_week: 0, version_diff: 0, gap: 0 },
      stats: { totalRows: 3, totalGroups: 2, multiGroups: 1, spreadGroups: 1, samePriceGroups: 0, adoptedGroups: 0, gapIssues: 0 },
    })),
    fetchAdjudicationProducts: vi.fn(async () => ({
      stats: { totalRows: 3, totalGroups: 2, multiGroups: 1, spreadGroups: 1, samePriceGroups: 0, adoptedGroups: 0, gapIssues: 0 },
      counts: { all: 0, outlier: 0, mom: 0, spread: 0, totalPendingWeeks: 0 },
      queue: 'all',
      total: 0,
      items: [],
    })),
    fetchSpecFragmentsScan: vi.fn(async () => ({
      totalModelsScanned: 0,
      flaggedCount: 0,
      summary: { timeRelayCount: 0, emptyMixedCount: 0, partialSubsetCount: 0 },
      rulesCount: 0,
      confirmedCount: 0,
      items: [],
    })),
  };
});

import * as adminApi from '../../../data/adminApi';
import PriceDetailPage, { readDeepLink } from '../PriceDetailPage';
import TrendTables from '../../../chart/PriceTrend/TrendTables';

if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const makeRow = (id: string, over: Partial<TableRow> = {}): TableRow => ({
  行ID: id,
  周: '2026W48',
  版本: '1',
  版本说明: '',
  采信: '',
  采集日期: '2026-11-25',
  国家编码: 'SA',
  国家名: '沙特',
  区域: '中东非',
  币种: 'SAR',
  '汇率(本币/美元)': '3.75',
  产业: '手机',
  品牌: 'HUAWEI',
  型号: 'Pura 80',
  配置1: '12+256GB',
  配置2: '',
  配置3: '',
  配置4: '',
  网络制式: '',
  材质: '',
  颜色: 'Black',
  平台: 'Amazon',
  店铺: 'Amazon.sa',
  平台成交价: '3000',
  平台划线价: '3500',
  折扣率: '',
  '平台成交价(美元)': '800',
  '平台划线价(美元)': '933.33',
  是否套装: '否',
  分期: '',
  促销权益: '',
  链接: 'https://example.com/item',
  截图: 'shot-1.png',
  ...over,
});

const renderPricePage = (canEdit = true) =>
  render(
    <AntdApp>
      <PriceDetailPage canEdit={canEdit} filters={{}} onFiltersChange={() => {}} />
    </AntdApp>,
  );

describe('价格候选与采信 UI（REQ-13..16）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.serviceMode = true;
    startAuthSession(Date.now(), { user: 'admin', role: 'admin' });
    // 表格视图回归：通过 ?view=table 进入明细表格（保留裁决工作台作为服务器默认视角）
    window.history.replaceState(null, '', '/?p=config&s=price&view=table');
    mockState.rows = [
      makeRow('P0000001', { 颜色: 'Obsidian Black', 店铺: 'Amazon.sa', 平台成交价: '3000', 采集日期: '2026-11-25' }),
      makeRow('P0000002', { 颜色: 'Pearl White', 店铺: 'ThirdParty', 平台成交价: '4200', 采集日期: '2026-11-26', 版本说明: '高价白款' }),
      makeRow('P0000003', { 周: '2026W47', 颜色: 'Obsidian Black', 店铺: 'Amazon.sa', 平台成交价: '3100', 采集日期: '2026-11-18' }),
    ];
    mockState.issues = [
      {
        id: 'iss-vd-1',
        kind: 'version_diff',
        kindLabel: '候选价差',
        key: ['SA', 'Amazon', 'HUAWEI', 'Pura 80', '12+256GB', '2026W48'],
        rowIds: ['P0000001', 'P0000002'],
        detail: '2026W48 同平台 2 个候选价差 +40%',
      },
    ];
  });

  afterEach(() => {
    cleanup();
  });

  it('28 列展示明细剥离颜色/店铺/版本/采信列，切换到 Raw 清洗确认可一键确认清洗并写入展示明细', async () => {
    renderPricePage();
    await screen.findAllByText('Pura 80');
    const headers = [...document.querySelectorAll('.ant-table-thead th')].map((th) => th.textContent ?? '');
    expect(headers).toContain('系列');
    expect(headers).toContain('店铺');
    for (const forbidden of ['颜色', '版本', '版本说明', '采信']) {
      expect(headers).not.toContain(forbidden);
    }

    fireEvent.click(within(screen.getByLabelText('视图切换')).getByText(/Raw 清洗确认/, { selector: '.ant-segmented-item-label' }));
    const commitBar = await screen.findByTestId('raw-commit-bar');
    expect(commitBar.textContent).toContain('Raw 候选 3 行');
    fireEvent.click(screen.getByTestId('open-commit-raw-modal'));
    await screen.findByTestId('commit-raw-modal');
    fireEvent.click(screen.getByTestId('confirm-commit-raw'));
    await waitFor(() => expect(vi.mocked(adminApi.commitRawToDisplay)).toHaveBeenCalledWith('upsert', 'v1'));
    expect(await screen.findByTestId('undo-commit-raw')).toBeTruthy();
  });

  it('深链带 view=table & platform & openCandidates=1 时自动解析并打开候选对比弹层；无 view=table 时留在 Raw 裁决台不后台拉展示明细', async () => {
    expect(readDeepLink('?p=config&s=price&cc=SA&platform=Amazon&week=2026W48&row=P0000002&openCandidates=1')).toEqual({
      filters: { 国家编码: 'SA', 产业: undefined, 品牌: undefined, 型号: undefined, 平台: 'Amazon', weekFrom: '2026W48', weekTo: '2026W48' },
      row: 'P0000002',
      openCandidates: true,
    });
    window.history.replaceState(null, '', '/?p=config&s=price&cc=SA&platform=Amazon&week=2026W48&row=P0000002&openCandidates=1');
    renderPricePage();
    await screen.findByTestId('price-adjudication-view');
    expect(vi.mocked(adminApi.queryTable).mock.calls.some(([tbl]) => tbl === adminApi.DISPLAY_PRICE_TABLE)).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    cleanup();

    window.history.replaceState(null, '', '/?p=config&s=price&view=table&cc=SA&platform=Amazon&week=2026W48&row=P0000002&openCandidates=1');
    renderPricePage();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('当周候选对比与采信')).toBeTruthy();
    expect(within(dialog).getByTestId('candidate-picked-summary').textContent).toContain('3,000');
    expect(within(dialog).getByText('Obsidian Black')).toBeTruthy();
    expect(within(dialog).getByText('Pearl White')).toBeTruthy();
    expect(within(dialog).getByText('取价中')).toBeTruthy();
  });

  it('CandidateModal 使用 ref_price_usd 超低价守卫：1409 配件误抓标为「超低脏价已排除」，30591 保持「取价中」', async () => {
    mockState.rows = [
      {
        行ID: 'P0090514', 周: '2026W28', 版本: '1', 采信: '', 采集日期: '2026-07-08',
        国家编码: 'TH', 产业: '穿戴', 品牌: 'HUAWEI', 型号: 'Watch Ultimate 2',
        配置1: '', 配置2: '', 配置3: '', 配置4: '', 网络制式: '', 材质: '',
        颜色: 'Black', 平台: 'Shopee', 店铺: 'Shopee 3P', 币种: 'THB',
        平台成交价: '1409', 平台划线价: '2199', '平台成交价(美元)': '41.97', 是否套装: '否', 版本说明: '',
      },
      {
        行ID: 'P0101449', 周: '2026W28', 版本: '1', 采信: '', 采集日期: '2026-07-15',
        国家编码: 'TH', 产业: '穿戴', 品牌: 'HUAWEI', 型号: 'Watch Ultimate 2',
        配置1: '', 配置2: '', 配置3: '', 配置4: '', 网络制式: '', 材质: '',
        颜色: 'Blue', 平台: 'Shopee', 店铺: 'Shopee 3P', 币种: 'THB',
        平台成交价: '30591', 平台划线价: '33990', '平台成交价(美元)': '911.26', 是否套装: '否', 版本说明: '',
      },
    ];
    mockState.issues = [];
    window.history.replaceState(null, '', '/?p=config&s=price&view=table&cc=TH&platform=Shopee&week=2026W28&row=P0090514&openCandidates=1');
    renderPricePage();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('当周候选对比与采信')).toBeTruthy();
    expect(within(dialog).getByTestId('candidate-picked-summary').textContent).toContain('30,591');
    expect(within(dialog).getByTestId('candidate-picked-summary').textContent).toContain('Blue');
    expect(within(dialog).getByText('超低脏价已排除')).toBeTruthy();
    expect(within(dialog).getByText('取价中')).toBeTruthy();
  });

  it('前台 TrendTables 只显示平台粒度，不再显示店铺或「N 个候选」', () => {
    const series: Series = {
      key: 'own-huawei-pura-80__12+256GB',
      isOwn: true,
      brand: 'HUAWEI',
      label: 'HUAWEI Pura 80 12+256GB',
      skuIds: [],
      color: '#d93829',
      points: [
        {
          bucketId: '202648',
          xLabel: '11-25',
          anchorDate: '2026-11-25',
          rrp: 3500,
          price: 3000,
          missing: false,
          offer: null,
          url: 'https://example.com/item',
          shopName: 'Amazon',
          channelName: 'Amazon',
          platform: 'Amazon',
          candColor: 'Obsidian Black',
          candStore: 'Amazon.sa',
          crawledAt: '2026-11-25',
          rowId: 'P0000001',
          candWeek: '2026W48',
          candidateCount: 3,
        },
      ],
    };
    const props = {
      groups: [{ id: 'g1', mainKey: series.key, series: [series] }],
      buckets: [{ id: '202648', xLabel: '11-25', anchorDate: '2026-11-25' }],
      currency: 'local' as const,
      granularity: 'week' as const,
    };

    mockState.serviceMode = true;
    startAuthSession(Date.now(), { user: 'admin', role: 'admin' });
    const { rerender } = render(<TrendTables {...props} />);
    expect(screen.getByText('平台')).toBeTruthy();
    expect(screen.queryByText('平台-店铺')).toBeNull();
    expect(screen.getByText('Amazon')).toBeTruthy();
    expect(screen.queryByTestId('detail-candidate-source')).toBeNull();
    expect(screen.queryByTestId('detail-candidates-link')).toBeNull();

    mockState.serviceMode = false;
    rerender(<TrendTables {...props} />);
    expect(screen.getByText('Amazon')).toBeTruthy();
    expect(screen.queryByTestId('detail-candidate-source')).toBeNull();
    expect(screen.queryByTestId('detail-candidates-link')).toBeNull();
  });
});
