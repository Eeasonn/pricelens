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

vi.mock('../../../data/serviceMode', () => ({
  isServiceMode: () => mockState.serviceMode,
}));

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

  it('只看多候选开关过滤出同周同平台 ≥2 候选的行，且展示颜色与店铺列', async () => {
    renderPricePage();
    expect(await screen.findAllByText('Obsidian Black')).toBeTruthy();
    expect(screen.getByText('ThirdParty')).toBeTruthy();
    expect(document.querySelector('tr[data-row-key="P0000003"]')).toBeTruthy();

    fireEvent.click(screen.getByTestId('only-multi-candidates'));
    await waitFor(() => expect(document.querySelector('tr[data-row-key="P0000003"]')).toBeNull());
    expect(document.querySelector('tr[data-row-key="P0000001"]')).toBeTruthy();
    expect(document.querySelector('tr[data-row-key="P0000002"]')).toBeTruthy();
  });

  it('深链带 platform & openCandidates=1 时自动解析并打开候选对比弹层', async () => {
    expect(readDeepLink('?p=config&s=price&cc=SA&platform=Amazon&week=2026W48&row=P0000002&openCandidates=1')).toEqual({
      filters: { 国家编码: 'SA', 产业: undefined, 品牌: undefined, 型号: undefined, 平台: 'Amazon', weekFrom: '2026W48', weekTo: '2026W48' },
      row: 'P0000002',
      openCandidates: true,
    });
    window.history.replaceState(null, '', '/?p=config&s=price&cc=SA&platform=Amazon&week=2026W48&row=P0000002&openCandidates=1');
    renderPricePage();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('当周候选对比与采信')).toBeTruthy();
    expect(within(dialog).getByTestId('candidate-picked-summary').textContent).toContain('3,000');
    expect(within(dialog).getByText('Obsidian Black')).toBeTruthy();
    expect(within(dialog).getByText('Pearl White')).toBeTruthy();
    expect(within(dialog).getByText('取价中')).toBeTruthy();
  });

  it('异常模式「批量采信」选中同组两行时直接阻断并列出冲突组', async () => {
    renderPricePage();
    await screen.findAllByText('Obsidian Black');
    fireEvent.click(screen.getByTestId('only-issues'));
    await waitFor(() => {
      const btn = screen.getByTestId('batch-menu') as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByTestId('batch-menu'));
    fireEvent.click(await screen.findByText('批量采信所选候选'));
    expect((await screen.findAllByText('无法批量采信：存在同组多选冲突')).length).toBeGreaterThan(0);
    expect(vi.mocked(adminApi.writeRows)).not.toHaveBeenCalled();
  });

  it('异常展开参考面板（候选价差）支持直接点击「采信此候选」原子提交', async () => {
    renderPricePage();
    await screen.findAllByText('Obsidian Black');
    const row1 = document.querySelector('tr[data-row-key="P0000001"]')!;
    const expandBtn = row1.querySelector('button.ant-table-row-expand-icon')!;
    fireEvent.click(expandBtn);
    const refSection = await screen.findByTestId('ref-version-diff');
    expect(refSection.textContent).toContain('当周同平台各候选');
    expect(refSection.textContent).toContain('Obsidian Black');
    expect(refSection.textContent).toContain('Pearl White');
    const trustBtns = within(refSection).getAllByTestId('ref-trust-candidate');
    expect(trustBtns.length).toBe(2);
    fireEvent.click(trustBtns[1]); // 在面板内直接采信 Pearl White
    await waitFor(() => expect(vi.mocked(adminApi.writeRows)).toHaveBeenCalledTimes(1));
    const [table, upserts, deletes, reason] = vi.mocked(adminApi.writeRows).mock.calls[0];
    expect(table).toBe('价格主表');
    expect(upserts[0]['行ID']).toBe('P0000002');
    expect(upserts[0]['采信']).toBe('是');
    expect(deletes).toEqual([]);
    expect(reason).toContain('采信');
  });

  it('TrendTables 展示取价来源（颜色·店铺·采集日期），仅服务器有权用户看到「N 个候选」链接', () => {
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

    // 服务器模式 + admin：既见取价来源，也见「3 个候选」直达链接
    mockState.serviceMode = true;
    startAuthSession(Date.now(), { user: 'admin', role: 'admin' });
    const { rerender } = render(<TrendTables {...props} />);
    expect(screen.getByTestId('detail-candidate-source').textContent).toBe('Obsidian Black · Amazon.sa · 2026-11-25');
    const link = screen.getByTestId('detail-candidates-link') as HTMLAnchorElement;
    expect(link.textContent).toContain('3 个候选');
    expect(link.getAttribute('href')).toContain('openCandidates=1');
    expect(link.getAttribute('href')).toContain('row=P0000001');

    // 静态只读模式：取价来源照常展示给所有用户，不显示「N 个候选」跳转入口
    mockState.serviceMode = false;
    rerender(<TrendTables {...props} />);
    expect(screen.getByTestId('detail-candidate-source').textContent).toBe('Obsidian Black · Amazon.sa · 2026-11-25');
    expect(screen.queryByTestId('detail-candidates-link')).toBeNull();
  });
});
