// @vitest-environment jsdom
// 2026-12-09 管理台交互与数据一致性审计回归套件：
// 覆盖 P0-1, P0-2, P0-4, P1-13, P1-14, P1-15, P2-1, P2-2, P2-3
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type {
  AdjudicationQueueResult,
  CleanIssue,
  ImportResult,
  QueryParams,
  RawCleanCompareRow,
  RawCleanPreview,
  TableRow,
} from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  serviceMode: true,
  fetchStatusMock: vi.fn(),
  publishMock: vi.fn(),
  exportZipMock: vi.fn(),
  fetchAllRowsMock: vi.fn(),
  queryTableMock: vi.fn(),
  writeRowsMock: vi.fn(),
  downloadExportMock: vi.fn(),
  listBackupsMock: vi.fn(),
  listTableCountsMock: vi.fn(),
  restoreBackupMock: vi.fn(),
  refreshPackMock: vi.fn(),
  fetchCleanCheckMock: vi.fn(),
  fetchAdjudicationQueueMock: vi.fn(),
  previewRawMock: vi.fn(),
  queryRawCompareMock: vi.fn(),
  applyRawMock: vi.fn(),
}));

vi.mock('../../../data/publishApi', () => ({
  fetchDashboardPublishStatus: (...args: unknown[]) => h.fetchStatusMock(...args),
  publishDashboardData: (...args: unknown[]) => h.publishMock(...args),
  downloadDashboardBundleZip: (...args: unknown[]) => h.exportZipMock(...args),
}));

vi.mock('../../../access/role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../access/role')>();
  return {
    ...actual,
    useRole: () => 'admin' as const,
    canAccessAdmin: () => true,
    canEditConfig: () => true,
    canRestoreBackups: () => true,
    canManageUsers: () => true,
    canViewAnalytics: () => true,
    isStaticReadOnly: () => !h.serviceMode,
  };
});

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return {
    ...actual,
    isServiceMode: () => h.serviceMode,
  };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchAllRows: (...args: unknown[]) => h.fetchAllRowsMock(...args),
    queryTable: (...args: unknown[]) => h.queryTableMock(...args),
    writeRows: (...args: unknown[]) => h.writeRowsMock(...args),
    downloadExport: (...args: unknown[]) => h.downloadExportMock(...args),
    listBackups: (...args: unknown[]) => h.listBackupsMock(...args),
    listTableCounts: (...args: unknown[]) => h.listTableCountsMock(...args),
    restoreBackup: (...args: unknown[]) => h.restoreBackupMock(...args),
    refreshPack: (...args: unknown[]) => h.refreshPackMock(...args),
    fetchCleanCheck: (...args: unknown[]) => h.fetchCleanCheckMock(...args),
    fetchAdjudicationQueue: (...args: unknown[]) => h.fetchAdjudicationQueueMock(...args),
    previewRawPriceFile: (...args: unknown[]) => h.previewRawMock(...args),
    queryRawCleanCompare: (...args: unknown[]) => h.queryRawCompareMock(...args),
    applyRawPriceClean: (...args: unknown[]) => h.applyRawMock(...args),
    trackAnalyticsEvent: vi.fn(),
  };
});

import Config from '../../Config';
import PublishDashboardModal from '../PublishDashboardModal';
import BackupsPage from '../BackupsPage';
import PriceDetailPage, { type PriceFilters } from '../PriceDetailPage';
import BenchmarkPage from '../BenchmarkPage';
import PromoPage from '../PromoPage';
import RawCleanerWorkbenchPage from '../RawCleanerWorkbenchPage';
import { RawPriceCleanerPanel } from '../RawCleanerPanel';
import TableQuickIO from '../TableQuickIO';
import DefaultPresentationPage from '../DefaultPresentationPage';
import ProductTreePage from '../ProductTreePage';
import MasterTablesPage from '../MasterTablesPage';
import BrandOrderPage from '../BrandOrderPage';
import SalesDetailPage from '../SalesDetailPage';
import { ADMIN_BADGE_EVENT, emitAdminBadges, type AdminBadgeDetail } from '../adminUi';
import { hasUnsavedAdminChanges, setReloadDirtyCheck } from '../../../data/serviceMode';
import { confirmLeave, setLeaveGuard } from '../../../state/PageContext';
import { getUnpublishedChanges, noteUnpublishedChanges, resetUnpublishedChangesForTest } from '../../../data/packScope';
import { dimProduct, dimRegion } from '../../../data';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (!Element.prototype.scrollIntoView) {
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
  }
});

const firstCc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? 'RU';
const secondCc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[1]?.country_code ?? 'SA';

const makeQueueResult = (outlier = 2, mom = 1, gap = 1): AdjudicationQueueResult => ({
  queue: 'outlier',
  total: outlier,
  items: [],
  queueCounts: {
    spread: 0,
    same_price: 0,
    mom,
    cross_platform: 0,
    outlier,
    rrp_ratio: 0,
    single_week: 0,
    version_diff: 0,
    gap,
  },
  stats: {
    totalRows: 100,
    totalGroups: 50,
    multiGroups: 3,
    spreadGroups: 0,
    samePriceGroups: 3,
    adoptedGroups: 5,
    gapIssues: gap,
  },
});

const makePriceRow = (id: string, over: Partial<TableRow> = {}): TableRow => ({
  行ID: id,
  周: '2026W48',
  版本: '1',
  版本说明: '',
  采信: '',
  采集日期: '2026-11-25',
  国家编码: firstCc,
  国家名: '测试国',
  币种: 'USD',
  '汇率(本币/美元)': '1',
  产业: '手机',
  品牌: 'HUAWEI',
  型号: 'Mate 80 Pro',
  配置1: '12+512GB',
  配置2: '',
  配置3: '',
  配置4: '',
  网络制式: '',
  材质: '',
  颜色: 'Black',
  平台: 'Amazon',
  店铺: 'Official',
  平台成交价: '999',
  平台划线价: '1099',
  '平台成交价(美元)': '999',
  '平台划线价(美元)': '1099',
  是否套装: '否',
  促销权益: '',
  链接: '',
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.serviceMode = true;
  setReloadDirtyCheck(null);
  setLeaveGuard(null);
  resetUnpublishedChangesForTest();
  window.history.replaceState(null, '', '/');

  h.refreshPackMock.mockResolvedValue({ ok: true, reason: null });
  h.writeRowsMock.mockResolvedValue({
    results: [],
    summary: { update: 1, new: 0, unchanged: 0, error: 0 },
    backupId: 'BK-20261209',
  });
  h.downloadExportMock.mockResolvedValue('exported.xlsx');
  h.fetchAllRowsMock.mockResolvedValue({ total: 0, rows: [], columns: [] });
  h.queryTableMock.mockResolvedValue({ total: 0, rows: [], columns: [] });
  h.fetchCleanCheckMock.mockResolvedValue({
    total: 0,
    counts: {},
    issues: [],
    config: { outlier_factor: 2, mom_ratio: 0.3, rrp_min_ratio: 0.4, rrp_max_ratio: 1.5, cross_platform_ratio: 0.25, version_diff_ratio: 0.25 },
    defaults: { outlier_factor: 2, mom_ratio: 0.3, rrp_min_ratio: 0.4, rrp_max_ratio: 1.5, cross_platform_ratio: 0.25, version_diff_ratio: 0.25 },
  });
  h.fetchAdjudicationQueueMock.mockResolvedValue(makeQueueResult());
  h.fetchStatusMock.mockResolvedValue({
    appMode: 'full',
    storageMode: 'csv',
    targetKind: 'csv',
    targetLabel: '/tmp/dashboard-data',
    workTablesVersion: 'v2',
    preview: { workRows: 100, dashboardRows: 60, collapsedVersions: 40, invalidSkipped: 0, trustedUsedCount: 5 },
    lastPublish: null,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setReloadDirtyCheck(null);
  setLeaveGuard(null);
  resetUnpublishedChangesForTest();
  window.history.replaceState(null, '', '/');
});

describe('P0-1 · PublishDashboardModal 未保存草稿阻断发布与导出', () => {
  it('存在未保存修改时显示醒目警告并禁用「立即发布到看板」与「导出洁净数据包」按钮', async () => {
    setReloadDirtyCheck(() => true);
    render(
      <AntdApp>
        <PublishDashboardModal open onClose={() => undefined} />
      </AntdApp>,
    );

    const warn = await screen.findByTestId('publish-unsaved-warning');
    expect(warn.textContent).toContain('当前页面有尚未保存的修改');
    await waitFor(() => expect(screen.getByText('/tmp/dashboard-data')).toBeTruthy());

    const publishBtn = screen.getByTestId('publish-confirm-btn') as HTMLButtonElement;
    const exportBtn = screen.getByTestId('publish-export-zip-btn') as HTMLButtonElement;
    expect(publishBtn.disabled).toBe(true);
    expect(exportBtn.disabled).toBe(true);

    fireEvent.click(publishBtn);
    fireEvent.click(exportBtn);
    expect(h.publishMock).not.toHaveBeenCalled();
    expect(h.exportZipMock).not.toHaveBeenCalled();
  });
});

describe('P0-2 · BackupsPage 同步重新发布勾选项与 Config 徽标实时重拉', () => {
  it('恢复确认框默认勾选同步发布，支持取消勾选，调用 refreshPack("draft") 并发出 refresh 徽标事件', async () => {
    const badgeEvents: AdminBadgeDetail[] = [];
    const onBadge = (e: Event) => badgeEvents.push((e as CustomEvent<AdminBadgeDetail>).detail);
    window.addEventListener(ADMIN_BADGE_EVENT, onBadge);

    h.listBackupsMock.mockResolvedValue([
      { id: 'BK-101', reason: '管理台-价格主表', operator: 'admin', time: '2026-12-09T10:00:00', tables: { 价格主表: 500 } },
    ]);
    h.listTableCountsMock.mockResolvedValue({ 价格主表: 520 });
    h.restoreBackupMock
      .mockResolvedValueOnce({ restored: ['价格主表'], preRestoreBackupId: 'BK-PRE-1', alsoPublished: true })
      .mockResolvedValueOnce({ restored: ['价格主表'], preRestoreBackupId: 'BK-PRE-2', alsoPublished: false, hasUnpublishedChanges: true });

    try {
      noteUnpublishedChanges(true);
      render(
        <AntdApp>
          <BackupsPage canEdit />
        </AntdApp>,
      );
      await screen.findByText('管理台-价格主表');

      // 第 1 次：保持默认勾选 alsoPublish=true
      fireEvent.click(screen.getByRole('button', { name: '恢复到此' }));
      const dialog1 = await screen.findByRole('dialog');
      const cb1 = within(dialog1).getByTestId('backup-restore-also-publish') as HTMLInputElement;
      expect(cb1.checked).toBe(true);

      fireEvent.click(within(dialog1).getByRole('button', { name: /恢复到此/ }));
      await waitFor(() => expect(h.restoreBackupMock).toHaveBeenCalledWith('BK-101', { alsoPublish: true }));
      expect(h.refreshPackMock).toHaveBeenCalledWith('draft');
      expect(getUnpublishedChanges()).toBe(false);
      expect(badgeEvents).toContainEqual({ refresh: true });
      await waitFor(() => expect(document.body.textContent).toContain('并同步重新发布到正式看板'));

      // 第 2 次：重新打开时重置为 true，取消勾选后传 alsoPublish=false
      fireEvent.click(screen.getAllByRole('button', { name: '恢复到此' })[0]);
      const dialog2 = await screen.findByRole('dialog');
      const cb2 = within(dialog2).getByTestId('backup-restore-also-publish') as HTMLInputElement;
      expect(cb2.checked).toBe(true);
      fireEvent.click(cb2);
      expect(cb2.checked).toBe(false);

      fireEvent.click(within(dialog2).getByRole('button', { name: /恢复到此/ }));
      await waitFor(() => expect(h.restoreBackupMock).toHaveBeenLastCalledWith('BK-101', { alsoPublish: false }));
      await waitFor(() => expect(document.body.textContent).toContain('正式看板需点击「发布到看板」后更新'));
    } finally {
      window.removeEventListener(ADMIN_BADGE_EVENT, onBadge);
    }
  });

  it('Config 收到 emitAdminBadges({ refresh: true }) 时重新拉取服务端价格异常与对标未配计数', async () => {
    window.history.replaceState(null, '', '/?p=config&s=backups');
    h.listBackupsMock.mockResolvedValue([]);
    h.listTableCountsMock.mockResolvedValue({});
    h.fetchAdjudicationQueueMock.mockResolvedValueOnce(makeQueueResult(1, 1, 0));

    render(
      <AntdApp>
        <Config />
      </AntdApp>,
    );
    await waitFor(() => expect(screen.getByTestId('admin-badge-price').textContent).toBe('2'));

    h.fetchAdjudicationQueueMock.mockResolvedValueOnce(makeQueueResult(5, 3, 1));
    act(() => {
      emitAdminBadges({ refresh: true });
    });
    await waitFor(() => expect(screen.getByTestId('admin-badge-price').textContent).toBe('9'));
  });
});

describe('P0-4 · 消除隐式全选重载与跨筛选隐藏行残留勾选', () => {
  it('PriceDetailPage：只看异常下不再隐式全选；清空选择 → 勾选 2 行 → 批量改价只改这 2 行且完成后重置为空', async () => {
    window.history.replaceState(null, '', '/?p=config&s=price&view=table');
    const rows = [
      makePriceRow('P1', { 平台成交价: '900' }),
      makePriceRow('P2', { 平台成交价: '910' }),
      makePriceRow('P3', { 平台成交价: '920' }),
      makePriceRow('P4', { 平台成交价: '930' }),
    ];
    const issues: CleanIssue[] = [
      { id: 'i1', kind: 'outlier', kindLabel: '极值', key: [firstCc], rowIds: ['P1', 'P2', 'P3', 'P4'], detail: '异常' },
    ];
    h.queryTableMock.mockImplementation(async (t: string) =>
      t === '补采任务' ? { total: 0, rows: [], columns: [] } : { total: rows.length, rows, columns: Object.keys(rows[0]) },
    );
    h.fetchAllRowsMock.mockImplementation(async (t: string) =>
      t === '补采任务' ? { total: 0, rows: [], columns: [] } : { total: rows.length, rows, columns: Object.keys(rows[0]) },
    );
    h.fetchCleanCheckMock.mockResolvedValue({
      total: 1,
      counts: { outlier: 1 },
      issues,
      config: { outlier_factor: 2, mom_ratio: 0.3, rrp_min_ratio: 0.4, rrp_max_ratio: 1.5, cross_platform_ratio: 0.25, version_diff_ratio: 0.25 },
      defaults: { outlier_factor: 2, mom_ratio: 0.3, rrp_min_ratio: 0.4, rrp_max_ratio: 1.5, cross_platform_ratio: 0.25, version_diff_ratio: 0.25 },
    });

    function Host() {
      const [filters, setFilters] = useState<PriceFilters>({ 产业: '手机' });
      return <PriceDetailPage canEdit filters={filters} onFiltersChange={setFilters} />;
    }
    render(
      <AntdApp>
        <Host />
      </AntdApp>,
    );
    await screen.findAllByText('Mate 80 Pro');

    fireEvent.click(screen.getByTestId('only-issues'));
    await waitFor(() => expect(document.querySelectorAll('.ant-table-tbody tr[data-row-key]').length).toBe(4));
    // 开启只看异常后不自动勾选任何行
    expect(screen.getByTestId('batch-menu').textContent).toContain('0');

    // 全选全部筛选 -> 清空选择 -> 仅手勾 P1、P2
    fireEvent.click(screen.getByTestId('table-select-all'));
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('4'));
    fireEvent.click(screen.getByTestId('table-clear-selection'));
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('0'));

    fireEvent.click(document.querySelector('tr[data-row-key="P1"] td.ant-table-selection-column .ant-checkbox-input')!);
    fireEvent.click(document.querySelector('tr[data-row-key="P2"] td.ant-table-selection-column .ant-checkbox-input')!);
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('2'));

    fireEvent.click(screen.getByTestId('table-batch-edit-btn'));
    const modal = await screen.findByTestId('table-batch-edit-modal');
    const dialog = modal.closest('.ant-modal') as HTMLElement;
    fireEvent.change(within(dialog).getByTestId('table-batch-price-input'), { target: { value: '888' } });
    fireEvent.click(within(dialog).getByTestId('table-batch-edit-submit'));

    await waitFor(() => expect(h.writeRowsMock).toHaveBeenCalledTimes(1));
    const [, upserts] = h.writeRowsMock.mock.calls[0] as [string, TableRow[]];
    expect(upserts.map((u) => u['行ID'])).toEqual(['P1', 'P2']);
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('0'));
  });

  it('PromoPage：勾选多国后输入搜索词过滤，已隐藏的国家从 selectedCountries 中自动剔除', async () => {
    const cc1Name = dimRegion.find((r) => r.country_code === firstCc)?.country_name ?? firstCc;
    h.fetchAllRowsMock.mockResolvedValue({
      total: 1,
      rows: [{ 行ID: 'M1', 国家: firstCc, 促销名: '黑五', 开始: '2026-11-20', 结束: '2026-11-28', 关联平台: '' }],
      columns: [],
    });

    render(
      <AntdApp>
        <PromoPage canEdit />
      </AntdApp>,
    );
    await screen.findByTestId('promo-gantt');

    fireEvent.click(screen.getByLabelText('全选当前筛选国家'));
    await waitFor(() => {
      const text = document.body.textContent ?? '';
      expect(text).toMatch(/已选\s*[2-9]\d*\s*国|已选\s*\d{2,}\s*国/);
    });

    fireEvent.change(screen.getByLabelText('搜索大促'), { target: { value: cc1Name } });
    await waitFor(() => {
      expect(document.body.textContent).toContain('已选 1 国');
    });
  });

  it('BenchmarkPage：筛选变化时自动裁剪屏外勾选；含未保存草稿卸载时触发徽标 refresh', async () => {
    const badgeEvents: AdminBadgeDetail[] = [];
    const onBadge = (e: Event) => badgeEvents.push((e as CustomEvent<AdminBadgeDetail>).detail);
    window.addEventListener(ADMIN_BADGE_EVENT, onBadge);

    const ownP = dimProduct.find((p) => p.is_own && p.industry === 'phone' && p.countries.includes(firstCc)) ?? dimProduct.find((p) => p.is_own && p.industry === 'phone')!;
    const compP = dimProduct.find((p) => !p.is_own && p.industry === 'phone' && p.countries.includes(firstCc)) ?? dimProduct.find((p) => !p.is_own && p.industry === 'phone')!;
    h.fetchAllRowsMock.mockImplementation(async (table: string) => {
      if (table === '价格主表') {
        return {
          total: 2,
          rows: [
            makePriceRow('BP1', { 国家编码: firstCc, 产业: '手机', 品牌: ownP.brand, 型号: ownP.model_name, 配置1: ownP.cat1 ?? '', 配置2: ownP.cat2 ?? '', 平台成交价: '999', '平台成交价(美元)': '999' }),
            makePriceRow('BP2', { 国家编码: firstCc, 产业: '手机', 品牌: compP.brand, 型号: compP.model_name, 配置1: compP.cat1 ?? '', 配置2: compP.cat2 ?? '', 平台成交价: '980', '平台成交价(美元)': '980' }),
          ],
          columns: [],
        };
      }
      return { total: 0, rows: [], columns: [] };
    });
    try {
      const { unmount } = render(
        <AntdApp>
          <BenchmarkPage canEdit scopeCountry={firstCc} scopeIndustry="phone" />
        </AntdApp>,
      );
      const selectAll = await screen.findByLabelText('全选当前筛选主品');
      fireEvent.click(selectAll);
      await waitFor(() => expect(document.body.textContent).toMatch(/已勾\s*[1-9]/));

      // 搜索不存在的型号 → 可见规格为 0 → 勾选集被自动裁剪为空
      const searchInput = screen.getByPlaceholderText(/搜索型号/);
      fireEvent.change(searchInput, { target: { value: '__NO_SUCH_MODEL_XYZ__' } });
      await waitFor(() => expect(document.body.textContent).not.toMatch(/已勾\s*[1-9]/));

      // 清空搜索后不应恢复先前被裁剪的勾选；执行一次近价补齐产生未保存草稿，卸载后应触发 refresh 事件还原侧栏徽标
      fireEvent.change(searchInput, { target: { value: '' } });
      await screen.findByLabelText('全选当前筛选主品');
      expect(document.body.textContent).not.toMatch(/已勾\s*[1-9]/);

      fireEvent.click(screen.getByLabelText('一键近价补齐空白格'));
      if (!hasUnsavedAdminChanges()) {
        fireEvent.click(screen.getByLabelText('按档位自动配'));
      }
      expect(hasUnsavedAdminChanges()).toBe(true);
      badgeEvents.length = 0;
      unmount();
      expect(badgeEvents).toContainEqual({ refresh: true });
    } finally {
      window.removeEventListener(ADMIN_BADGE_EVENT, onBadge);
    }
  });
});

describe('P1-13 & P2-3 · 全量表清洗工作台与实体系列失焦自动提交', () => {
  const row150: RawCleanCompareRow = {
    line: 150,
    outcome: 'error',
    action: 'error',
    before: { '国家/地区': '沙特', 品牌: 'HUAWEI', 型号: 'Mate 80', 型号规格: '12+512GB', 平台: 'UnknownPlat', 平台成交价: '3999' },
    after: { 周: '2026W49', 国家编码: 'SA', 国家名: '沙特', 产业: '手机', 品牌: 'HUAWEI', 型号: 'Mate 80', 配置1: '12+512GB', 平台: 'UnknownPlat', 平台成交价: '3999' },
    transforms: ['规格拆分'],
    issues: ['平台不在名录'],
  };

  const makeWbPreview = (over?: Partial<RawCleanPreview>): RawCleanPreview => ({
    sheet: '全量数据',
    columns: ['行ID', '周', '型号'],
    columnMapping: [{ source: '型号规格', target: '配置1' }],
    totalRawRows: 160,
    cleanedCount: 160,
    reviewCount: 0,
    updateMode: 'incremental',
    weekBasis: 'crawl',
    duplicatePolicy: 'last',
    cacheKey: 'ck-wb-160',
    uploadKey: 'uk-wb-160',
    entityCheck: {
      newCountries: [],
      similarProducts: [],
      newProducts: [{ industry: '手机', brand: 'HUAWEI', model: 'Nova Z9', rowCount: 2, sampleLines: [5] }],
      newPlatforms: [],
      summary: { totalRows: 160, newCountryCount: 0, newProductCount: 1, similarProductCount: 0, newPlatformCount: 0 },
    },
    validationSummary: { update: 0, new: 159, unchanged: 0, error: 1 },
    validationErrors: [{ line: 150, rowId: '', status: 'error', reasons: ['平台不在名录'], suggestions: [] }],
    errorLines: [150],
    comparisonSummary: { totalRows: 160, cleanCount: 159, errorCount: 1, reviewCount: 0, duplicateDroppedCount: 0, transformedCount: 20 },
    // comparisonSample 仅含第 2 行，不含第 150 行（模拟 >100 行翻页场景）
    comparisonSample: [
      {
        line: 2,
        outcome: 'clean',
        action: 'new',
        before: { '国家/地区': '沙特', 品牌: 'HUAWEI', 型号: 'Pura 80', 型号规格: '12+256GB', 平台: 'Amazon', 平台成交价: '3200' },
        after: { 周: '2026W49', 国家编码: 'SA', 国家名: '沙特', 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 80', 配置1: '12+256GB', 平台: 'Amazon', 平台成交价: '3200' },
        transforms: ['规格拆分'],
        issues: [],
      },
    ],
    cleanedSample: [],
    reviewSample: [],
    ...over,
  });

  it('上传后注册离开守卫；第 150 行核验/跳过切至胶囊筛选不显示 0 条；跳过防抖刷新预览；写入后按钮锁为「已写入价格主表」；系列输入框失焦自动提交', async () => {
    h.previewRawMock.mockResolvedValue(makeWbPreview());
    h.queryRawCompareMock.mockImplementation(async (opts: { offset?: number; lines?: number[] }) => {
      if (opts.lines?.includes(150) || (opts.offset ?? 0) >= 100) {
        return { total: 160, offset: opts.offset ?? 0, limit: 50, items: [row150], transformStats: {}, comparisonSummary: makeWbPreview().comparisonSummary! };
      }
      return { total: 160, offset: 0, limit: 50, items: makeWbPreview().comparisonSample!, transformStats: {}, comparisonSummary: makeWbPreview().comparisonSummary! };
    });
    const applyRes: ImportResult = {
      summary: { new: 159, update: 0, unchanged: 0, error: 0 },
      results: [],
      backupId: 'BK-CLEAN-1',
    };
    h.applyRawMock.mockResolvedValue(applyRes);

    render(
      <AntdApp>
        <RawCleanerWorkbenchPage canEdit />
      </AntdApp>,
    );

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(fileInput, { target: { files: [new File(['x'], 'big.xlsx')] } });
    await screen.findByTestId('cleaner-wb-row-2');

    // 1. 未写入前注册了离开守卫与未保存标记
    expect(hasUnsavedAdminChanges()).toBe(true);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(confirmLeave()).toBe(false);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    confirmSpy.mockRestore();

    // 2. 新产品系列输入框失焦后本地暂存 seriesMap + confirmedNewProducts（不反复触发大文件重新解析）
    const prevCallsAfterUpload = h.previewRawMock.mock.calls.length;
    const seriesInput = screen.getByTestId('entity-new-product-series') as HTMLInputElement;
    fireEvent.change(seriesInput, { target: { value: 'Nova 系列' } });
    fireEvent.blur(seriesInput);
    expect(h.previewRawMock.mock.calls.length).toBe(prevCallsAfterUpload);
    expect(screen.getByTestId('cleaner-wb-pending-bar').textContent).toContain('已暂存 1 项');

    // 3. 翻页至第 3 页（offset=100），对第 150 行标记「核验通过」与「跳过此行」（同样仅本地暂存）
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() => expect(h.queryRawCompareMock).toHaveBeenCalledWith(expect.objectContaining({ offset: 50 })));
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findByTestId('cleaner-wb-row-150');

    fireEvent.click(screen.getByTestId('cleaner-wb-verify-150'));
    fireEvent.click(screen.getByTestId('cleaner-wb-skip-150'));
    expect(h.previewRawMock.mock.calls.length).toBe(prevCallsAfterUpload);
    expect(screen.getByTestId('cleaner-wb-pending-bar').textContent).toContain('已暂存 2 项');

    // 切到「已核验 (1)」与「已标跳过 (1)」均能看到第 150 行，绝不显示 0 条
    fireEvent.click(screen.getByTestId('cleaner-wb-filter-verified'));
    expect(await screen.findByTestId('cleaner-wb-row-150')).toBeTruthy();
    fireEvent.click(screen.getByTestId('cleaner-wb-filter-skipped'));
    expect(await screen.findByTestId('cleaner-wb-row-150')).toBeTruthy();

    // 统一点击「统一生效并重新清洗」：合并提交全部 2 项处理，仅触发 1 次重新清洗预览
    fireEvent.click(screen.getByTestId('cleaner-wb-apply-pending'));
    await waitFor(() => expect(h.previewRawMock.mock.calls.length).toBe(prevCallsAfterUpload + 1));
    expect(h.previewRawMock).toHaveBeenLastCalledWith(
      expect.any(File),
      expect.objectContaining({
        seriesMap: { '手机|HUAWEI|Nova Z9': 'Nova 系列' },
        confirmedNewProducts: expect.arrayContaining(['手机|HUAWEI|Nova Z9']),
        skipLines: [150],
      }),
      expect.any(Object),
    );

    // 4. 第 150 行已跳过，剩余阻断错误为 0，点击「写入价格主表」后按钮置灰并文案变为「已写入价格主表」
    const applyBtn = screen.getByTestId('cleaner-wb-apply') as HTMLButtonElement;
    await waitFor(() => expect(applyBtn.disabled).toBe(false));
    fireEvent.click(applyBtn);

    await waitFor(() => expect(h.applyRawMock).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const btnAfter = screen.getByTestId('cleaner-wb-apply') as HTMLButtonElement;
      expect(btnAfter.disabled).toBe(true);
      expect(btnAfter.textContent).toBe('已写入价格主表');
    });
    expect(hasUnsavedAdminChanges()).toBe(false);
  });

  it('RawPriceCleanerPanel：相似型号与全新产品系列失焦均自动写入 seriesMap 并加入 confirmedNewProducts', () => {
    const onUpdateDecisions = vi.fn();
    const preview: RawCleanPreview = {
      sheet: '全量数据',
      columns: ['行ID', '周', '型号'],
      columnMapping: [],
      totalRawRows: 2,
      cleanedCount: 2,
      reviewCount: 0,
      entityCheck: {
        newCountries: [],
        newProducts: [{ industry: '手机', brand: 'HUAWEI', model: 'BrandNew1', rowCount: 1, sampleLines: [2] }],
        similarProducts: [
          {
            industry: '平板',
            brand: 'HUAWEI',
            rawModel: 'MatePad Z',
            rowCount: 1,
            sampleLines: [3],
            candidates: [{ brand: 'HUAWEI', model: 'MatePad Pro', marketingName: '', series: 'MatePad', matchType: 'fuzzy', score: 0.84 }],
          },
        ],
        newPlatforms: [],
        summary: { totalRows: 2, newCountryCount: 0, newProductCount: 1, similarProductCount: 1, newPlatformCount: 0 },
      },
      validationSummary: { update: 0, new: 2, unchanged: 0, error: 0 },
      validationErrors: [],
      cleanedSample: [],
      reviewSample: [],
    };

    render(
      <AntdApp>
        <RawPriceCleanerPanel
          preview={preview}
          decisions={{}}
          busy={false}
          canEdit
          onUpdateDecisions={onUpdateDecisions}
          onExport={vi.fn()}
          onCommit={vi.fn()}
        />
      </AntdApp>,
    );

    const newSeriesInput = screen.getByTestId('entity-new-product-series');
    fireEvent.change(newSeriesInput, { target: { value: 'NewSeriesA' } });
    fireEvent.blur(newSeriesInput);
    expect(onUpdateDecisions).toHaveBeenLastCalledWith(
      expect.objectContaining({
        seriesMap: { '手机|HUAWEI|BrandNew1': 'NewSeriesA' },
        confirmedNewProducts: ['手机|HUAWEI|BrandNew1'],
      }),
    );

    const simSeriesInput = screen.getByTestId('entity-similar-series-input');
    fireEvent.change(simSeriesInput, { target: { value: 'MatePad 新系' } });
    fireEvent.blur(simSeriesInput);
    expect(onUpdateDecisions).toHaveBeenLastCalledWith(
      expect.objectContaining({
        seriesMap: { '平板|HUAWEI|MatePad Z': 'MatePad 新系' },
        confirmedNewProducts: ['平板|HUAWEI|MatePad Z'],
      }),
    );
  });
});

describe('P1-14 · 价格明细深链直落表格、产业继承、搜索防抖/同步冲刷与裁决↔表格筛选同步', () => {
  it('带 week 深链直落表格视图；无 ind 参数时继承 scope.industry；搜索自动防抖且全选/视图切换同步筛选上下文', async () => {
    window.history.replaceState(null, '', `/?p=config&s=price&cc=${firstCc}&week=2026W48`);
    const rows = [makePriceRow('P-TAB-1', { 产业: '平板', 型号: 'MatePad Pro', 店铺: 'FlagshipStore' })];
    h.queryTableMock.mockImplementation(async (t: string) =>
      t === '补采任务' ? { total: 0, rows: [], columns: [] } : { total: rows.length, rows, columns: Object.keys(rows[0]) },
    );
    h.fetchAllRowsMock.mockImplementation(async (t: string) =>
      t === '补采任务' ? { total: 0, rows: [], columns: [] } : { total: rows.length, rows, columns: Object.keys(rows[0]) },
    );

    function Host() {
      const [filters, setFilters] = useState<PriceFilters>({});
      return <PriceDetailPage canEdit filters={filters} onFiltersChange={setFilters} scope={{ countryCode: firstCc, industry: 'tablet' }} />;
    }
    render(
      <AntdApp>
        <Host />
      </AntdApp>,
    );

    // week 深链（无 openCandidates=1）直接进入表格视图，且继承 scope.industry = 'tablet' -> '平板'
    await screen.findByTestId('only-issues');
    await waitFor(() =>
      expect(h.queryTableMock).toHaveBeenCalledWith(
        '价格主表',
        expect.objectContaining({
          filters: expect.objectContaining({ 国家编码: firstCc, 产业: '平板' }),
          weekFrom: '2026W48',
          weekTo: '2026W48',
        }),
      ),
    );

    // 搜索框无需按回车，失焦 / 全选全部筛选立即冲刷 qInput，250ms 防抖也会自动生效
    const searchInput = screen.getByPlaceholderText('搜索型号 / 品牌 / 店铺 / 规格');
    fireEvent.change(searchInput, { target: { value: 'FlagshipStore' } });
    fireEvent.click(screen.getByTestId('table-select-all'));
    await waitFor(() =>
      expect(h.fetchAllRowsMock).toHaveBeenCalledWith(
        '价格主表',
        expect.objectContaining({ q: 'FlagshipStore' }),
      ),
    );

    // 切到「裁决」视图时同步 国家编码 / 产业 / q 等共享筛选字段
    fireEvent.click(within(screen.getByLabelText('视图切换')).getByText('裁决', { selector: '.ant-segmented-item-label' }));
    await screen.findByTestId('price-adjudication-view');
    await waitFor(() =>
      expect(h.fetchAdjudicationQueueMock).toHaveBeenCalledWith(
        expect.objectContaining({
          cc: firstCc,
          industry: '平板',
          q: 'FlagshipStore',
        }),
      ),
    );
  });
});

describe('P1-15, P2-1, P2-2 · 导出未保存确认守卫、孤儿容错与筛选态新增可见性', () => {
  const stubBlobDownload = () => {
    const captured: { blobs: Blob[]; names: string[] } = { blobs: [], names: [] };
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn((b: Blob) => {
        captured.blobs.push(b);
        return 'blob:audit-20261209';
      }),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      captured.names.push(this.download);
    });
    return captured;
  };

  it('TableQuickIO：unsavedCount > 0 时导出前弹窗确认，取消则不下载，确认后才执行', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(
      <AntdApp>
        <TableQuickIO table="大促表" canEdit unsavedCount={3} />
      </AntdApp>,
    );

    fireEvent.click(screen.getByRole('button', { name: '导出 大促表' }));
    fireEvent.click(await screen.findByText('导出 csv'));
    expect(confirmSpy).toHaveBeenCalledWith('当前有 3 处未保存的修改，导出的文件仅包含已保存的服务端数据。确定继续导出已保存版本？');
    expect(h.downloadExportMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '导出 大促表' }));
    fireEvent.click(await screen.findByText('导出 csv'));
    await waitFor(() => expect(h.downloadExportMock).toHaveBeenCalledTimes(1));
  });

  it('DefaultPresentationPage：产业默认（国家编码为空）仅导出匹配行，且调序不触碰无现价历史行', async () => {
    const dl = stubBlobDownload();
    const ownProducts = dimProduct.filter((p) => p.is_own && p.industry === 'phone');
    const p1 = ownProducts[0];
    const p2 = ownProducts[1] ?? ownProducts[0];
    h.fetchAllRowsMock.mockResolvedValue({
      total: 4,
      rows: [
        { 行ID: 'DP1', 国家编码: '', 产业: '手机', 组序: '1', 主品牌: 'HUAWEI', 主型号: '__LEGACY_NO_PRICE__', 主配置1: '8+128GB', 主配置2: '', 主配置3: '', 主配置4: '', 备注: '历史遗留' },
        { 行ID: 'DP2', 国家编码: '', 产业: '手机', 组序: '2', 主品牌: p1.brand, 主型号: p1.model_name, 主配置1: p1.cat1 ?? '', 主配置2: p1.cat2 ?? '', 主配置3: '', 主配置4: '', 备注: '默认2' },
        { 行ID: 'DP3', 国家编码: '', 产业: '手机', 组序: '3', 主品牌: p2.brand, 主型号: p2.model_name, 主配置1: p2.cat1 ?? '', 主配置2: p2.cat2 ?? '', 主配置3: '', 主配置4: '', 备注: '默认3' },
        { 行ID: 'DP4', 国家编码: firstCc, 产业: '手机', 组序: '1', 主品牌: p1.brand, 主型号: p1.model_name, 主配置1: p1.cat1 ?? '', 主配置2: p1.cat2 ?? '', 主配置3: '', 主配置4: '', 备注: '单国配置' },
      ],
      columns: [],
    });

    render(
      <AntdApp>
        <DefaultPresentationPage canEdit />
      </AntdApp>,
    );
    await screen.findByTestId('default-presentation-page');

    // 切换到「产业默认（不带国家）」
    fireEvent.click(screen.getByText('产业默认（不带国家）'));
    await screen.findAllByText('历史遗留');

    // 把第 3 行上移到第 2 位：第 1 行无现价历史行（DP1）保持未触碰，仅 DP2 / DP3 进入草稿
    const upBtns = screen.getAllByRole('button', { name: '上移' });
    fireEvent.click(upBtns[2]);
    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar.textContent).toContain('2 处未保存');

    // 导出当前筛选（确认导出已保存版本）→ 只含国家编码为空的产业默认行，不混入单国配置 DP4
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: '导出 国家产业默认呈现' }));
    fireEvent.click(await screen.findByText('仅导出当前筛选（csv）'));
    await waitFor(() => expect(dl.blobs.length).toBe(1));
    const csvText = await dl.blobs[0].text();
    expect(csvText).toContain('DP2');
    expect(csvText).not.toContain('DP4');
  });

  it('ProductTreePage：明细草稿在切换「按国家 / 按产品」视角后仍保留顶部 DirtyBar，且导出仅含已保存基线行', async () => {
    const dl = stubBlobDownload();
    h.fetchAllRowsMock.mockImplementation(async (table: string) => {
      if (table === '链接运营表') {
        return {
          total: 1,
          rows: [
            {
              行ID: 'L001',
              国家: firstCc,
              产业: '手机',
              平台: 'Amazon',
              品牌: 'HUAWEI',
              型号: 'SavedModel',
              配置1: '12+256GB',
              配置2: '',
              配置3: '',
              配置4: '',
              网络制式: '',
              材质: '',
              链接: '',
              链接来源: '人工',
              备注: '',
            },
          ],
          columns: [],
        };
      }
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <ProductTreePage />
      </AntdApp>,
    );
    await screen.findByTestId('coverage-view-mode');

    // 切到明细表格，新增一条草稿并勾选「只看缺链接」以触发客户端筛选导出
    fireEvent.click(within(screen.getByTestId('coverage-view-mode')).getByText('明细表格'));
    fireEvent.click(await screen.findByTestId('add-link-row-btn'));
    expect(await screen.findByTestId('admin-dirty-bar')).toBeTruthy();

    fireEvent.click(screen.getByTestId('detail-missing-link-toggle'));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: '导出 链接运营表' }));
    fireEvent.click(await screen.findByText('仅导出当前筛选（csv）'));
    await waitFor(() => expect(dl.blobs.length).toBe(1));
    const csvText = await dl.blobs[0].text();
    expect(csvText).toContain('L001');
    // 新增的未保存空行（行ID为空）不进入导出文件
    expect(csvText.trim().split('\r\n')).toHaveLength(2);

    // 切回「按国家」与「按产品」视角，顶部 DirtyBar 依然可见不消失
    fireEvent.click(within(screen.getByTestId('coverage-view-mode')).getByText('按国家'));
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    fireEvent.click(within(screen.getByTestId('coverage-view-mode')).getByText('按产品'));
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
  });

  it('MasterTablesPage：删除国家前核查全 7 张关联表行数，且搜索过滤态点「新增国家」自动清空搜索使新行可见', async () => {
    const queriedTables: string[] = [];
    h.fetchAllRowsMock.mockResolvedValue({
      total: 1,
      rows: [{ 行ID: 'C1', 国家编码: firstCc, 国家名: '测试国A', 默认平台: 'Amazon' }],
      columns: [],
    });
    h.queryTableMock.mockImplementation(async (table: string) => {
      queriedTables.push(table);
      if (table === '大促表') return { total: 8, rows: [], columns: [] };
      if (table === '对标表') return { total: 15, rows: [], columns: [] };
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <MasterTablesPage canEdit />
      </AntdApp>,
    );
    await screen.findByText('测试国A');

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
    expect(queriedTables).toEqual(
      expect.arrayContaining(['价格主表', '对标表', '销量表', '大促表', '链接运营表', '国家产业默认呈现', '对比品牌配置']),
    );
    expect(confirmSpy.mock.calls[0][0]).toContain('对标表 15 行');
    expect(confirmSpy.mock.calls[0][0]).toContain('大促表 8 行');
    confirmSpy.mockRestore();

    // 输入不匹配的搜索词使列表为空，点击「新增国家」自动清空搜索词并立即展现新行编辑框
    const searchInput = screen.getByLabelText('搜索国家配置') as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: '__NOT_MATCH__' } });
    expect(screen.queryByText('测试国A')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /新增国家/ }));
    expect(searchInput.value).toBe('');
    expect(await screen.findByPlaceholderText('国家名')).toBeTruthy();
  });

  it('BrandOrderPage：孤儿品牌胶囊带告警提示，且行内修改产业离开顶部筛选后仍保留可见直至保存', async () => {
    const validBrand = dimProduct.find((p) => !p.is_own && p.industry === 'phone')?.brand ?? 'APPLE';
    h.fetchAllRowsMock.mockImplementation(async (table: string) => {
      if (table === '对比品牌配置') {
        return {
          total: 2,
          rows: [
            { 行ID: 'BO1', 国家编码: firstCc, 产业: '手机', 排序: '1', 品牌: validBrand, 备注: '测试顺位' },
            { 行ID: 'BO2', 国家编码: firstCc, 产业: '手机', 排序: '2', 品牌: 'ORPHAN_OLD_BRAND', 备注: '测试顺位' },
          ],
          columns: [],
        };
      }
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <BrandOrderPage canEdit />
      </AntdApp>,
    );
    const orphanChip = await screen.findByTestId('brand-chip-orphan-ORPHAN_OLD_BRAND');
    expect(orphanChip.getAttribute('data-orphan')).toBe('true');
    expect(orphanChip.getAttribute('aria-label')).toContain('该品牌已不在产品树中，点击 × 移除后可正常保存');

    // 新增一条规则并把该行的产业改为「平板」（顶部产业筛选仍为「手机」），新规则不会在屏幕上凭空消失
    fireEvent.click(screen.getByTestId('brand-order-add-btn'));
    await screen.findByText('新增');
    const rowSelects = screen.getAllByRole('combobox', { name: '产业' });
    fireEvent.mouseDown(rowSelects[rowSelects.length - 1]);
    const tabletOpts = await screen.findAllByTitle('平板');
    fireEvent.click(tabletOpts[tabletOpts.length - 1]);
    expect(screen.getByText('新增')).toBeTruthy();
  });

  it('SalesDetailPage：有草稿时输入搜索确认一次后立即丢弃草稿不再逐字弹窗；跳周多选仅导出所选周', async () => {
    const dl = stubBlobDownload();
    const salesRows: TableRow[] = [
      { 行ID: 'S48', 周: '2026W48', 国家: firstCc, 产业: '手机', 品牌: 'HUAWEI', 型号: 'Mate 80', 配置1: '12+512GB', 配置2: '', 配置3: '', 配置4: '', 销量: '500', 来源: 'PSI' },
      { 行ID: 'S47', 周: '2026W47', 国家: secondCc, 产业: '手机', 品牌: 'HUAWEI', 型号: 'Mate 80', 配置1: '12+512GB', 配置2: '', 配置3: '', 配置4: '', 销量: '400', 来源: 'PSI' },
      { 行ID: 'S45', 周: '2026W45', 国家: firstCc, 产业: '手机', 品牌: 'HUAWEI', 型号: 'Mate 80', 配置1: '12+512GB', 配置2: '', 配置3: '', 配置4: '', 销量: '300', 来源: 'PSI' },
    ];
    h.queryTableMock.mockImplementation(async (_t: string, _p?: QueryParams) => ({
      total: salesRows.length,
      rows: salesRows.map((r) => ({ ...r })),
      columns: Object.keys(salesRows[0]),
    }));

    render(
      <AntdApp>
        <SalesDetailPage canEdit />
      </AntdApp>,
    );
    await screen.findAllByText('Mate 80');

    // 改一条销量制造未保存草稿
    fireEvent.click(screen.getAllByRole('button', { name: '编辑销量' })[0]);
    const qtyInput = await screen.findByLabelText('销量');
    fireEvent.change(qtyInput, { target: { value: '999' } });
    fireEvent.blur(qtyInput);
    expect(await screen.findByTestId('admin-dirty-bar')).toBeTruthy();

    // 连续在搜索框输入 3 个字符，window.confirm 只在首字符弹 1 次
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const searchInput = screen.getByLabelText('搜索销量表');
    fireEvent.change(searchInput, { target: { value: 'M' } });
    fireEvent.change(searchInput, { target: { value: 'Ma' } });
    fireEvent.change(searchInput, { target: { value: 'Mat' } });
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    confirmSpy.mockRestore();

    // 跳周多选 2026W48 + 2026W45（中间跳过 2026W47）：仅导出当前筛选不混入 S47
    fireEvent.change(searchInput, { target: { value: '' } });
    const weekCombo = screen.getByRole('combobox', { name: '周次筛选' });
    fireEvent.mouseDown(weekCombo);
    const opt48 = await waitFor(() => {
      const el = Array.from(document.querySelectorAll('.ant-select-dropdown .ant-select-item-option')).find((n) =>
        (n.textContent ?? '').includes('2026W48'),
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(opt48);
    const opt45 = await waitFor(() => {
      const el = Array.from(document.querySelectorAll('.ant-select-dropdown .ant-select-item-option')).find((n) =>
        (n.textContent ?? '').includes('2026W45'),
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(opt45);

    await waitFor(() => expect(screen.getByTestId('sales-stat-qty').textContent).toContain('800'));
    fireEvent.click(screen.getByRole('button', { name: '导出 销量表' }));
    fireEvent.click(await screen.findByText('仅导出当前筛选（csv）'));
    await waitFor(() => expect(dl.blobs.length).toBe(1));
    const csvText = await dl.blobs[0].text();
    expect(csvText).toContain('S48');
    expect(csvText).toContain('S45');
    expect(csvText).not.toContain('S47');
  });
});
