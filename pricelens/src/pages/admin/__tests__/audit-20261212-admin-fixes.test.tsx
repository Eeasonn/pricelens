// @vitest-environment jsdom
// 2026-12-12 管理台审计修复回归测试（Engineer E）：
//  · [A-P0-1] & [A-P1-3]: SpecGovernancePanel 部分归并后 fromIdx/toIdx 越界自愈、refreshPack('draft')、packError 告警与去重加载、collapse_all 文案
//  · [A-P0-2] & [A-P1-2] & [A-P2-1]: ProductAdjudicationPanel 未提交 stagedPicks 离开/切换/写入守卫、已采信无变更不入队、脏价格禁用、撤销带 { patch: true }
//  · [A-P0-3]: ProductAdjudicationPanel 与 PriceAdjudicationView 显式可清除「品牌 / 型号」筛选胶囊
//  · [A-P1-4]: useDraftRows / BrandOrderPage 在 409 version_conflict 后点「放弃」自动重拉同步版本锁
//  · [A-P1-6]: Config 访客访问 ?p=config&s=users 时不篡改 URL 的 ?s=users
//  · [R-P1-8]: BenchmarkPage 当前筛选导出超过 15,000 行时自动降级 CSV 避免 OOM
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import {
  AdminApiError,
  type AdjudicationProductDetailResult,
  type AdjudicationProductsResult,
  type AdjudicationQueueResult,
  type EntityCheckResult,
  type ImportResult,
  type SpecFragmentsScanResult,
  type TableRow,
} from '../../../data/adminApi';
import { confirmLeave, registerLeaveGuard, setLeaveGuard } from '../../../state/PageContext';
import { hasUnsavedAdminChanges, registerReloadDirtyCheck, setReloadDirtyCheck } from '../../../data/serviceMode';

const h = vi.hoisted(() => ({
  role: 'admin' as 'admin' | 'operator' | 'viewer' | null,
  productsRes: null as AdjudicationProductsResult | null,
  detailRes: null as AdjudicationProductDetailResult | null,
  specScanRes: null as SpecFragmentsScanResult | null,
  weekQueueRes: null as AdjudicationQueueResult | null,
  adoptPicksMock: vi.fn(),
  applySpecMock: vi.fn(),
  fetchProductsMock: vi.fn(),
  fetchProductDetailMock: vi.fn(),
  fetchSpecScanMock: vi.fn(),
  importFileMock: vi.fn(),
  queryTableMock: vi.fn(),
  refreshPackMock: vi.fn(),
  writeRowsMock: vi.fn(),
  fetchAllRowsMock: vi.fn(),
  downloadXlsxMock: vi.fn(),
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: () => true };
});

vi.mock('../../../access/role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../access/role')>();
  return { ...actual, useRole: () => h.role };
});

vi.mock('../../../dataModel/xlsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/xlsx')>();
  return { ...actual, downloadXlsx: (...args: unknown[]) => h.downloadXlsxMock(...args) };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchAdjudicationProducts: (...args: unknown[]) => h.fetchProductsMock(...args),
    fetchAdjudicationProductDetail: (...args: unknown[]) => h.fetchProductDetailMock(...args),
    adoptProductPicks: (...args: unknown[]) => h.adoptPicksMock(...args),
    fetchSpecFragmentsScan: (...args: unknown[]) => h.fetchSpecScanMock(...args),
    applySpecGovernance: (...args: unknown[]) => h.applySpecMock(...args),
    fetchAdjudicationQueue: vi.fn(async () => h.weekQueueRes!),
    fetchAdjudicationDetail: vi.fn(async () => ({
      group: h.weekQueueRes!.items[0],
      candidates: [],
      history: { weeks: [], currentWeek: '2026W48', series: [], otherPlatforms: [] },
      issues: [],
    })),
    importFile: (...args: unknown[]) => h.importFileMock(...args),
    fetchImportReviewBatches: vi.fn(async () => []),
    queryTable: (...args: unknown[]) => h.queryTableMock(...args),
    refreshPack: (...args: unknown[]) => h.refreshPackMock(...args),
    writeRows: (...args: unknown[]) => h.writeRowsMock(...args),
    fetchAllRows: (...args: unknown[]) => h.fetchAllRowsMock(...args),
    trackAnalyticsEvent: vi.fn(),
  };
});

import SpecGovernancePanel from '../SpecGovernancePanel';
import ProductAdjudicationPanel from '../ProductAdjudicationPanel';
import PriceAdjudicationView from '../PriceAdjudicationView';
import BrandOrderPage from '../BrandOrderPage';
import BenchmarkPage from '../BenchmarkPage';
import MasterTablesPage from '../MasterTablesPage';
import OtherTablesIO, { ImportPanel } from '../ImportExportPage';
import { EntityReconciliationCard } from '../EntityReconciliationCard';
import { countryNameOf } from '../adminUi';
import Config from '../../Config';
import { useDraftRows } from '../useDraftRows';
import { dimProduct, dimRegion } from '../../../data';

if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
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

beforeEach(() => {
  vi.clearAllMocks();
  h.role = 'admin';
  setLeaveGuard(null);
  setReloadDirtyCheck(null);
  h.refreshPackMock.mockResolvedValue({ ok: true, reason: null });
  h.writeRowsMock.mockResolvedValue({
    results: [],
    summary: { update: 1, new: 0, unchanged: 0, error: 0 },
    backupId: 'BK-1',
  });
  h.fetchAllRowsMock.mockResolvedValue({ total: 0, rows: [], columns: [] });
  h.queryTableMock.mockResolvedValue({ total: 0, rows: [], columns: [] });
  h.fetchProductsMock.mockImplementation(async () => h.productsRes!);
  h.fetchProductDetailMock.mockImplementation(async () => h.detailRes!);

  h.specScanRes = {
    totalModelsScanned: 10,
    flaggedCount: 1,
    summary: { timeRelayCount: 1, emptyMixedCount: 0, partialSubsetCount: 0 },
    rulesCount: 0,
    confirmedCount: 0,
    items: [
      {
        modelKey: '穿戴|APPLE|Watch Ultra 3',
        industry: '穿戴',
        brand: 'APPLE',
        model: 'Watch Ultra 3',
        specCount: 4,
        totalRows: 80,
        countries: ['SA'],
        weekRange: ['2026W23', '2026W48'],
        issueKinds: ['time_relay'],
        severity: 5,
        confirmed: false,
        specs: [
          { spec: ['A', '', '', '', '', ''], label: 'A', isEmpty: false, rowCount: 20, weekStart: '2026W23', weekEnd: '2026W30', weekCount: 8, countries: ['SA'], sampleColors: [], avgPriceUsd: 800 },
          { spec: ['B', '', '', '', '', ''], label: 'B', isEmpty: false, rowCount: 20, weekStart: '2026W31', weekEnd: '2026W36', weekCount: 6, countries: ['SA'], sampleColors: [], avgPriceUsd: 805 },
          { spec: ['C', '', '', '', '', ''], label: 'C', isEmpty: false, rowCount: 20, weekStart: '2026W37', weekEnd: '2026W42', weekCount: 6, countries: ['SA'], sampleColors: [], avgPriceUsd: 810 },
          { spec: ['D', '', '', '', '', ''], label: 'D', isEmpty: false, rowCount: 20, weekStart: '2026W43', weekEnd: '2026W48', weekCount: 6, countries: ['SA'], sampleColors: [], avgPriceUsd: 815 },
        ],
        recommendations: [
          { action: 'strip_dim', dim: '网络制式', label: '去掉漂移维度（4→2）', targetCount: 2 },
        ],
      },
    ],
  };
  h.fetchSpecScanMock.mockImplementation(async () => h.specScanRes!);

  h.productsRes = {
    stats: { totalRows: 40, totalGroups: 10, multiGroups: 4, spreadGroups: 2, samePriceGroups: 2, adoptedGroups: 1, gapIssues: 0 },
    counts: { all: 2, outlier: 0, mom: 1, spread: 2, totalPendingWeeks: 1 },
    queue: 'all',
    total: 2,
    items: [
      {
        seriesId: 'SER-1',
        cc: 'RU',
        countryName: '俄罗斯',
        industry: '手机',
        brand: 'HUAWEI',
        model: 'Mate 80',
        displayName: 'Mate 80',
        config: '12+512GB',
        platform: 'DNS',
        currency: 'RUB',
        pendingWeekCount: 1,
        totalWeekCount: 2,
        adoptedWeekCount: 1,
        outlierWeeks: 0,
        momWeeks: 1,
        spreadWeeks: 2,
        colorDivergent: true,
        maxSpreadPct: 12,
        latestWeek: '2026W49',
        groupIds: ['G-48', 'G-49'],
        tracks: [{ label: 'Black · DNS', count: 2 }, { label: 'White · DNS', count: 2 }],
      },
      {
        seriesId: 'SER-2',
        cc: 'RU',
        countryName: '俄罗斯',
        industry: '手机',
        brand: 'APPLE',
        model: 'iPhone 17',
        displayName: 'iPhone 17',
        config: '256GB',
        platform: 'DNS',
        currency: 'RUB',
        pendingWeekCount: 1,
        totalWeekCount: 1,
        adoptedWeekCount: 0,
        outlierWeeks: 0,
        momWeeks: 0,
        spreadWeeks: 1,
        colorDivergent: false,
        maxSpreadPct: 5,
        latestWeek: '2026W49',
        groupIds: ['G2-49'],
        tracks: [{ label: 'Black · DNS', count: 1 }],
      },
    ],
  };

  h.detailRes = {
    seriesId: 'SER-1',
    cc: 'RU',
    countryName: '俄罗斯',
    industry: '手机',
    brand: 'HUAWEI',
    model: 'Mate 80',
    displayName: 'Mate 80',
    config: '12+512GB',
    platform: 'DNS',
    currency: 'RUB',
    weeks: [
      {
        // W48 已采信但仍有价差 (hasConflict=true, hasAdopted=true)：未改动时不应进入 pendingCommitPicks
        week: '2026W48',
        groupId: 'G-48',
        hasConflict: true,
        hasSpread: true,
        candidateCount: 2,
        anomalyKinds: [],
        anomalyLabels: [],
        pickedRowId: 'R-48-BLK',
        pickedPrice: 89999,
        hasAdopted: true,
        adoptedRowId: 'R-48-BLK',
        smoothRowId: 'R-48-BLK',
        baselinePrice: 89999,
      },
      {
        week: '2026W49',
        groupId: 'G-49',
        hasConflict: true,
        hasSpread: true,
        candidateCount: 2,
        anomalyKinds: [],
        anomalyLabels: [],
        pickedRowId: 'R-49-BLK',
        pickedPrice: 88999,
        hasAdopted: false,
        adoptedRowId: '',
        smoothRowId: 'R-49-BLK',
        baselinePrice: 89999,
      },
    ],
    tracks: [
      {
        trackKey: 'Black|DNS',
        label: 'Black · DNS',
        color: 'Black',
        store: 'DNS',
        weekCount: 2,
        avgPrice: 89499,
        cells: {
          '2026W48': { rowId: 'R-48-BLK', groupId: 'G-48', price: 89999, rrp: 99999, color: 'Black', store: 'DNS', collectedDate: '2026-11-25', isPicked: true, isAdopted: true, isDirty: false, isBundle: false, note: '', url: '', screenshot: '' },
          '2026W49': { rowId: 'R-49-BLK', groupId: 'G-49', price: 88999, rrp: 99999, color: 'Black', store: 'DNS', collectedDate: '2026-12-02', isPicked: true, isAdopted: false, isDirty: false, isBundle: false, note: '', url: '', screenshot: '' },
        },
        lockPicks: { 'G-48': 'R-48-BLK', 'G-49': 'R-49-BLK' },
      },
      {
        trackKey: 'White|DNS',
        label: 'White · DNS',
        color: 'White',
        store: 'DNS',
        weekCount: 2,
        avgPrice: 45999,
        cells: {
          '2026W48': { rowId: 'R-48-WHT', groupId: 'G-48', price: 87999, rrp: 99999, color: 'White', store: 'DNS', collectedDate: '2026-11-25', isPicked: false, isAdopted: false, isDirty: false, isBundle: false, note: '', url: '', screenshot: '' },
          // 超低脏价配件格：必须禁用不可点击
          '2026W49': { rowId: 'R-49-DIRTY', groupId: 'G-49', price: 1999, rrp: 99999, color: 'White', store: 'DNS', collectedDate: '2026-12-02', isPicked: false, isAdopted: false, isDirty: true, isBundle: false, note: '手机壳', url: '', screenshot: '' },
        },
        lockPicks: { 'G-48': 'R-48-WHT', 'G-49': 'R-49-DIRTY' },
      },
    ],
    smoothPicks: { 'G-48': 'R-48-BLK', 'G-49': 'R-49-BLK' },
  };
});

afterEach(() => {
  cleanup();
  setLeaveGuard(null);
  setReloadDirtyCheck(null);
  vi.restoreAllMocks();
});

describe('[A-P0-1] & [A-P1-3] SpecGovernancePanel 边界自愈与草稿刷新', () => {
  it('部分归并缩减规格数组后自动钳位 fromIdx/toIdx 不崩溃，refreshPack 传 draft 且披露 packError', async () => {
    h.applySpecMock.mockResolvedValue({
      ok: true,
      action: 'strip_dim',
      updatedRows: 40,
      backupId: 'BK-SPEC-9',
      packError: '草稿包局部警告',
      message: '已去掉漂移维度',
    });

    function Harness() {
      const [token, setToken] = useState(0);
      return (
        <AntdApp>
          <SpecGovernancePanel
            defaultCc="SA"
            defaultIndustry="穿戴"
            countries={[{ value: 'SA', label: '沙特' }]}
            canEdit
            reloadToken={token}
            onMutated={() => setToken((t) => t + 1)}
          />
        </AntdApp>
      );
    }

    render(<Harness />);
    await screen.findByTestId('spec-gov-card');
    expect(h.fetchSpecScanMock).toHaveBeenCalledTimes(1);

    // 校验合并单标准版确认说明包含 配置1..4 跨表合并警示
    fireEvent.click(screen.getByRole('button', { name: '合并单标准版' }));
    expect((await screen.findByText(/配置1\.\.5/)).textContent).toContain('标准版 SKU');

    // 先将源规格 / 目标规格切到高下标 (2 -> 3)
    const srcSelect = screen.getByRole('combobox', { name: '源规格' });
    fireEvent.mouseDown(srcSelect);
    fireEvent.click((await screen.findAllByText('C')).slice(-1)[0]);

    const dstSelect = screen.getByRole('combobox', { name: '目标规格' });
    fireEvent.mouseDown(dstSelect);
    fireEvent.click((await screen.findAllByText('D')).slice(-1)[0]);

    // 执行部分归并后服务端只剩 2 套规格 (A, B)
    h.specScanRes = {
      ...h.specScanRes!,
      items: [
        {
          ...h.specScanRes!.items[0],
          specCount: 2,
          specs: h.specScanRes!.items[0].specs.slice(0, 2),
        },
      ],
    };

    fireEvent.click(screen.getByTestId('spec-gov-rec-btn-0'));
    fireEvent.click(await screen.findByRole('button', { name: '确认执行' }));

    await waitFor(() => expect(h.applySpecMock).toHaveBeenCalledTimes(1));
    // 必须刷新 draft 而非 published，且不重复调用 fetchSpecFragmentsScan（初始 1 次 + reloadToken 1 次 = 2 次）
    expect(h.refreshPackMock).toHaveBeenCalledWith('draft');
    await waitFor(() => expect(h.fetchSpecScanMock).toHaveBeenCalledTimes(2));

    // 缩减到 2 项后点手动「归并」不应因越界下标抛错，且能正常提交 clamped 的 A -> B
    fireEvent.click(await screen.findByRole('button', { name: /归\s*并/ }));
    const manualConfirm = (await screen.findAllByRole('button', { name: /归\s*并/ })).slice(-1)[0];
    fireEvent.click(manualConfirm);

    await waitFor(() =>
      expect(h.applySpecMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: 'merge_spec',
          fromSpec: ['A', '', '', '', '', ''],
          toSpec: ['B', '', '', '', '', ''],
        }),
      ),
    );
  });
});

describe('[A-P0-2] & [A-P1-2] & [A-P2-1] & [A-P0-3] ProductAdjudicationPanel 与筛选胶囊', () => {
  it('排除已采信未变更周、禁用超低脏价单元格、未提交 stagedPicks 触发全路径离开守卫、撤销透传 { patch: true }', async () => {
    h.adoptPicksMock.mockResolvedValue({
      ok: true,
      adopted: 2,
      switchedNormal: 0,
      alreadyAdopted: 0,
      skipped: 0,
      adoptedGroupIds: ['G-48', 'G-49'],
      backupId: 'BK-ADJ-1',
      restoreRows: [{ 行ID: 'R-48-WHT', 采信: '' }],
    });

    const confirmRef = { current: null as ((actionLabel?: string) => boolean) | null };
    const onFiltersChange = vi.fn();

    render(
      <AntdApp>
        <ProductAdjudicationPanel
          filters={{ 品牌: 'HUAWEI', 型号: 'Mate 80' }}
          onFiltersChange={onFiltersChange}
          countries={[{ value: 'RU', label: '俄罗斯' }]}
          canEdit
          reloadToken={0}
          onMutated={() => {}}
          onSwitchToWeekView={() => {}}
          onOpenSpecGovernance={() => {}}
          confirmDiscardStagedRef={confirmRef}
        />
      </AntdApp>,
    );

    await screen.findByTestId('prod-adj-svg');

    // [A-P0-3] 显式展示可移除的 品牌 / 型号 筛选胶囊与「清除筛选」
    expect(screen.getByTestId('prod-adj-chip-brand').textContent).toContain('品牌：');
    expect(screen.getByTestId('prod-adj-chip-model').textContent).toBe('型号：Mate 80 ×');
    expect(screen.getByTestId('prod-adj-clear-filters')).toBeTruthy();

    // 初始仅未采信的 W49 进入待提交（W48 已采信且未变更，不产生冗余提交）
    expect(screen.getByTestId('prod-adj-commit-btn').textContent).toContain('（1 周）');

    // 超低脏价单元格必须 disabled 且点击无效
    const dirtyBtn = document.querySelector<HTMLButtonElement>('[data-testid="prod-adj-cell"][data-row-id="R-49-DIRTY"]')!;
    expect(dirtyBtn.disabled).toBe(true);
    fireEvent.click(dirtyBtn);
    expect(dirtyBtn.getAttribute('aria-pressed')).toBe('false');

    // 点击 W48 的 White 正常候选产生 1 周未提交调整
    const w48White = document.querySelector<HTMLButtonElement>('[data-testid="prod-adj-cell"][data-row-id="R-48-WHT"]')!;
    fireEvent.click(w48White);
    expect(screen.getByTestId('prod-adj-commit-btn').textContent).toContain('2 周 · 改 1');
    expect(hasUnsavedAdminChanges()).toBe(true);

    // 切换产品 / 写入展示明细前拦截提示（取消时保留草稿）
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(confirmLeave()).toBe(false);
    fireEvent.click(screen.getAllByTestId('prod-adj-item')[1]);
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('尚未点击「确认整品采信」'));
    expect(confirmRef.current?.('commit-raw')).toBe(false);
    expect(confirmSpy).toHaveBeenLastCalledWith(expect.stringContaining('直接写入展示明细将不包含这些调整'));
    confirmSpy.mockRestore();

    // 确认整品采信 → 撤销时必须传 { patch: true }
    fireEvent.click(screen.getByTestId('prod-adj-commit-btn'));
    await waitFor(() => expect(h.adoptPicksMock).toHaveBeenCalledWith([
      { groupId: 'G-48', rowId: 'R-48-WHT' },
      { groupId: 'G-49', rowId: 'R-49-BLK' },
    ]));

    const undoBar = await screen.findByTestId('prod-adj-undo-bar');
    fireEvent.click(within(undoBar).getByRole('button', { name: /撤销此次整品采信/ }));
    await waitFor(() =>
      expect(h.writeRowsMock).toHaveBeenCalledWith(
        '价格主表',
        [{ 行ID: 'R-48-WHT', 采信: '' }],
        [],
        '撤销整品采信',
        { patch: true },
      ),
    );
  });

  it('[A-P0-3] PriceAdjudicationView 在 filters.型号 存在时渲染可一键移除的型号胶囊', async () => {
    h.weekQueueRes = {
      stats: { totalRows: 10, totalGroups: 2, multiGroups: 1, spreadGroups: 1, samePriceGroups: 0, adoptedGroups: 0, gapIssues: 0 },
      queueCounts: { spread: 1, same_price: 0, mom: 0, cross_platform: 0, outlier: 1, rrp_ratio: 0, single_week: 0, version_diff: 0, gap: 0 },
      queue: 'outlier',
      total: 0,
      items: [],
    };
    const onFiltersChange = vi.fn();
    render(
      <AntdApp>
        <PriceAdjudicationView
          canEdit
          filters={{ 品牌: 'HUAWEI', 型号: 'Pura 80 Ultra' }}
          onFiltersChange={onFiltersChange}
          onOpenRecrawl={() => {}}
          onOpenIgnore={() => {}}
          onOpenGapList={() => {}}
          onOpenThresholds={() => {}}
          onOpenCandidateModal={() => {}}
          onDeleteCandidate={() => {}}
          onDeleteWeek={() => {}}
          onMutated={() => {}}
          onSwitchToTable={() => {}}
          reloadToken={0}
        />
      </AntdApp>,
    );

    const chip = await screen.findByTestId('adj-chip-model');
    expect(chip.textContent).toBe('型号：Pura 80 Ultra ×');
    fireEvent.click(chip);
    expect(onFiltersChange).toHaveBeenCalledWith({ 型号: undefined });
  });
});

describe('[A-P1-4] 409 version_conflict 后点击「放弃」自动重拉最新表与版本锁', () => {
  it('useDraftRows: 409 冲突后 discard() 触发 onReload；普通编辑 discard() 不多发请求', async () => {
    const onReload = vi.fn();
    const { result } = renderHook(() => useDraftRows('大促表', { onReload }));
    act(() => {
      result.current.setBase([{ 行ID: 'M1', 促销名: '旧名' }]);
      result.current.edit('M1', { 促销名: '普通修改' });
    });
    act(() => {
      result.current.discard();
    });
    expect(onReload).not.toHaveBeenCalled();

    h.writeRowsMock.mockRejectedValueOnce(
      new AdminApiError(409, '版本冲突', [], null, 'version_conflict', 'v-new'),
    );
    act(() => {
      result.current.edit('M1', { 促销名: '冲突修改' });
    });
    await act(async () => {
      const res = await result.current.save('保存');
      expect(res.ok).toBe(false);
    });
    act(() => {
      result.current.discard();
    });
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('BrandOrderPage: 保存遇 409 后点「放弃」重新拉取对比品牌配置', async () => {
    const compBrands = [...new Set(dimProduct.filter((p) => !p.is_own && p.industry === 'phone').map((p) => p.brand))].sort();
    const [b1, b2] = compBrands;
    h.fetchAllRowsMock.mockImplementation(async (table: string) => {
      if (table === '对比品牌配置') {
        return {
          total: 2,
          rows: [
            { 行ID: 'BO1', 国家编码: '', 产业: '手机', 排序: '1', 品牌: b1, 备注: '手机默认顺位' },
            { 行ID: 'BO2', 国家编码: '', 产业: '手机', 排序: '2', 品牌: b2, 备注: '手机默认顺位' },
          ],
          columns: ['行ID', '国家编码', '产业', '排序', '品牌', '备注'],
        };
      }
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <BrandOrderPage canEdit />
      </AntdApp>,
    );

    await screen.findByText('手机默认顺位');
    const callsAfterMount = h.fetchAllRowsMock.mock.calls.filter((c) => c[0] === '对比品牌配置').length;

    // 调序产生 dirty，点保存返回 409，再点放弃应触发重拉
    h.writeRowsMock.mockRejectedValueOnce(
      new AdminApiError(409, '版本冲突', [], null, 'version_conflict', 'v2'),
    );
    const items = screen.getAllByRole('listitem');
    fireEvent.keyDown(items[1], { key: 'ArrowLeft' });
    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(within(dirtyBar).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => expect(h.writeRowsMock).toHaveBeenCalledTimes(1));
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /放\s*弃/ }));
    fireEvent.click(await screen.findByRole('button', { name: '放弃修改' }));

    await waitFor(() => {
      const callsNow = h.fetchAllRowsMock.mock.calls.filter((c) => c[0] === '对比品牌配置').length;
      expect(callsNow).toBeGreaterThan(callsAfterMount);
    });
  });
});

describe('[A-P1-6] & [R-P1-8] Config 访客深链保护与 BenchmarkPage 15k 导出降级', () => {
  it('[A-P1-6] 访客打开 /?p=config&s=users 时保留地址栏 ?s=users 不被覆写为 ?s=tree', () => {
    h.role = 'viewer';
    window.history.replaceState(null, '', '/?p=config&s=users');
    render(
      <AntdApp>
        <Config />
      </AntdApp>,
    );
    expect(screen.getByText('数据管理只对管理员和数据维护人员开放。')).toBeTruthy();
    expect(window.location.search).toContain('s=users');
  });

  it('[R-P1-8] BenchmarkPage 当前筛选行数超过 15,000 行时导出 Excel 自动降级为 CSV', async () => {
    const enabledCcs = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort).map((r) => r.country_code);
    const ownProds = dimProduct.filter((p) => p.is_own && p.industry === 'phone');
    const bigRows: TableRow[] = [];
    let seq = 0;
    outer: for (const c of enabledCcs) {
      for (const op of ownProds) {
        for (let k = 1; k <= 25; k += 1) {
          seq += 1;
          bigRows.push({
            行ID: `B${seq}`,
            国家: c,
            主品牌: op.brand,
            主型号: op.model_name,
            主配置1: op.cat1 ?? '',
            主配置2: op.cat2 ?? '',
            对标次序: String(k),
            竞品品牌: 'APPLE',
            竞品型号: `iPhone-${k}`,
            竞品配置1: `${k * 64}GB`,
            竞品配置2: '',
          });
          if (bigRows.length >= 15005) break outer;
        }
      }
    }
    h.fetchAllRowsMock.mockResolvedValue({ total: bigRows.length, rows: bigRows, columns: [] });
    const createObjectURLMock = vi.fn(() => 'blob:mock-bench-csv');
    const revokeObjectURLMock = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURLMock });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeObjectURLMock });
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    render(
      <AntdApp>
        <BenchmarkPage canEdit scopeCountry={enabledCcs[0]} scopeIndustry="phone" />
      </AntdApp>,
    );

    // 默认即纯多国配置（覆盖全部启用国家，总匹配行 > 15,000；不因传入 scopeCountry 收窄为单国）
    await screen.findByTestId('bench-matrix');
    expect(screen.queryByTestId('bench-scope-mode')).toBeNull();
    expect(screen.queryByTestId('bench-country-box')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '导出 对标表' }));
    const exportFilteredXlsx = await screen.findByText('仅导出当前筛选（xlsx）');
    fireEvent.click(exportFilteredXlsx);

    await waitFor(() => expect(createObjectURLMock).toHaveBeenCalledTimes(1));
    expect(h.downloadXlsxMock).not.toHaveBeenCalled();
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);

    anchorClickSpy.mockRestore();
  });
});

describe('[B2-P1-4] 409 version_conflict 破除死锁 + 重置修改 / 队列刷新控件', () => {
  it('ProductAdjudicationPanel: 无手动修改遇 409 自动重拉；有修改遇 409 后点「重置修改」重拉；左栏「刷新」带脏守卫', async () => {
    render(
      <AntdApp>
        <ProductAdjudicationPanel
          filters={{}}
          onFiltersChange={() => {}}
          countries={[{ value: 'RU', label: '俄罗斯' }]}
          canEdit
          reloadToken={0}
          onMutated={() => {}}
          onSwitchToWeekView={() => {}}
          onOpenSpecGovernance={() => {}}
        />
      </AntdApp>,
    );

    await screen.findByTestId('prod-adj-svg');
    expect(h.fetchProductsMock).toHaveBeenCalledTimes(1);
    expect(h.fetchProductDetailMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('prod-adj-reset-btn')).toBeNull();

    // 1) changedWeeksCount === 0 时点击采信遇 409 → 自动重拉列表与详情，刷新版本锁
    h.adoptPicksMock.mockRejectedValueOnce(
      new AdminApiError(409, '版本冲突', [], null, 'version_conflict', 'v-fresh-1'),
    );
    fireEvent.click(screen.getByTestId('prod-adj-commit-btn'));
    await waitFor(() => expect(h.fetchProductsMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(h.fetchProductDetailMock).toHaveBeenCalledTimes(2));

    // 2) changedWeeksCount > 0 时出现「重置修改」，提交遇 409 保留草稿；点「重置修改」回退并自动重拉
    const w48White = document.querySelector<HTMLButtonElement>('[data-testid="prod-adj-cell"][data-row-id="R-48-WHT"]')!;
    fireEvent.click(w48White);
    const resetBtn = await screen.findByTestId('prod-adj-reset-btn');
    expect(resetBtn.textContent).toContain('重置修改');

    // 左栏「刷新」按钮在有未提交修改时先走 confirmDiscardStaged
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByTestId('prod-adj-refresh-btn'));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(h.fetchProductsMock).toHaveBeenCalledTimes(2);
    confirmSpy.mockRestore();

    h.adoptPicksMock.mockRejectedValueOnce(
      new AdminApiError(409, '版本冲突', [], null, 'version_conflict', 'v-fresh-2'),
    );
    fireEvent.click(screen.getByTestId('prod-adj-commit-btn'));
    await waitFor(() => expect(h.adoptPicksMock).toHaveBeenCalledTimes(2));
    // 草稿尚未被清掉，不自动冲掉用户的手动选择
    expect(h.fetchProductsMock).toHaveBeenCalledTimes(2);

    // 用户点击「重置修改」→ 清空草稿并因 conflictStale 自动重拉列表与详情
    fireEvent.click(screen.getByTestId('prod-adj-reset-btn'));
    await waitFor(() => expect(h.fetchProductsMock).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(h.fetchProductDetailMock).toHaveBeenCalledTimes(3));
    expect(screen.queryByTestId('prod-adj-reset-btn')).toBeNull();

    // 无修改时点击左栏「刷新」直接重拉
    fireEvent.click(screen.getByTestId('prod-adj-refresh-btn'));
    await waitFor(() => expect(h.fetchProductsMock).toHaveBeenCalledTimes(4));
  });

  it('SpecGovernancePanel & MasterTablesPage: 409 自动重扫规格碎片；基础表 409 后点「放弃」重拉', async () => {
    h.applySpecMock.mockRejectedValueOnce(
      new AdminApiError(409, '版本冲突', [], null, 'version_conflict', 'v-spec-2'),
    );
    render(
      <AntdApp>
        <SpecGovernancePanel
          defaultCc="SA"
          defaultIndustry="穿戴"
          countries={[{ value: 'SA', label: '沙特' }]}
          canEdit
          reloadToken={0}
          onMutated={() => {}}
        />
      </AntdApp>,
    );
    await screen.findByTestId('spec-gov-card');
    expect(h.fetchSpecScanMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('spec-gov-rec-btn-0'));
    fireEvent.click(await screen.findByRole('button', { name: '确认执行' }));
    await waitFor(() => expect(h.fetchSpecScanMock).toHaveBeenCalledTimes(2));

    cleanup();

    // MasterTablesPage 国家默认平台：保存遇 409 后点击「放弃」通过 onReload 重拉最新表
    h.fetchAllRowsMock.mockImplementation(async (t: string) => {
      if (t === '国家默认平台') {
        return {
          total: 1,
          rows: [{ 行ID: 'CP1', 国家编码: 'RU', 国家名: '俄罗斯', 默认平台: 'DNS' }],
          columns: ['行ID', '国家编码', '国家名', '默认平台'],
        };
      }
      return { total: 0, rows: [], columns: [] };
    });
    render(
      <AntdApp>
        <MasterTablesPage canEdit />
      </AntdApp>,
    );
    await screen.findByText('DNS');
    const beforeCalls = h.fetchAllRowsMock.mock.calls.filter((c) => c[0] === '国家默认平台').length;

    fireEvent.click(screen.getByRole('button', { name: /新增国家/ }));
    h.writeRowsMock.mockRejectedValueOnce(
      new AdminApiError(409, '版本冲突', [], null, 'version_conflict', 'v-cp-2'),
    );
    fireEvent.click(within(await screen.findByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => expect(h.writeRowsMock).toHaveBeenCalledTimes(1));

    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /放\s*弃/ }));
    fireEvent.click(await screen.findByRole('button', { name: '放弃修改' }));
    await waitFor(() => {
      const afterCalls = h.fetchAllRowsMock.mock.calls.filter((c) => c[0] === '国家默认平台').length;
      expect(afterCalls).toBeGreaterThan(beforeCalls);
    });
  });
});

describe('[B2-P1-5] & [B2-P2-3] ImportPanel 暂存脏守卫与 EntityReconciliationCard 中文国家名', () => {
  it('[B2-P1-5] ImportPanel 上传暂存未入库期间登记 setReloadDirtyCheck 与 setLeaveGuard，取消后清理', async () => {
    const dryRes: ImportResult = {
      results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
      summary: { update: 0, new: 1, unchanged: 0, error: 0 },
      backupId: null,
      columns: ['国家', '促销名', '开始', '结束', '关联平台'],
      parsedRows: [{ line: 2, row: { 国家: 'RU', 促销名: '黑五', 开始: '2026-11-20', 结束: '2026-11-30', 关联平台: '' } }],
    };
    h.importFileMock.mockResolvedValue(dryRes);

    render(
      <AntdApp>
        <ImportPanel tables={['大促表']} canEdit />
      </AntdApp>,
    );

    // 初始空闲态不抢占脏检查
    expect(hasUnsavedAdminChanges()).toBe(false);
    expect(confirmLeave()).toBe(true);

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const f = new File(['国家,促销名\nRU,黑五'], 'promo.csv', { type: 'text/csv' });
    fireEvent.change(fileInput, { target: { files: [f] } });

    await screen.findByText(/全部入库/);
    expect(hasUnsavedAdminChanges()).toBe(true);

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(confirmLeave()).toBe(false);
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('尚未确认入库'));
    confirmSpy.mockRestore();

    // 点击「取消」重置暂存文件后，脏检查与离开守卫恢复干净
    fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
    await waitFor(() => expect(hasUnsavedAdminChanges()).toBe(false));
    expect(confirmLeave()).toBe(true);
  });

  it('[B2-P2-3] EntityReconciliationCard 在在售规格缺失与新增平台中展示中文国家名（title 保留编码）', () => {
    const check: EntityCheckResult = {
      newCountries: [],
      similarProducts: [],
      newProducts: [],
      newPlatforms: [{ country: 'AE', platform: 'Noon SuperMall', rowCount: 6 }],
      missingActiveSpecs: [
        {
          cc: 'SA',
          industry: '穿戴',
          brand: 'APPLE',
          model: 'Watch Ultra 3',
          hasDriftReplacement: true,
          missingSpecs: [{ spec: ['', '', '', '', '蓝牙', ''], label: '蓝牙' }],
          incomingSpecs: [{ spec: ['', '', '', '', '', ''], label: '<空>' }],
        },
      ],
      summary: {
        totalRows: 6,
        newCountryCount: 0,
        newProductCount: 0,
        similarProductCount: 0,
        missingActiveSpecCount: 1,
        newPlatformCount: 1,
      },
    };

    render(
      <AntdApp>
        <EntityReconciliationCard entityCheck={check} />
      </AntdApp>,
    );

    const missingRow = screen.getByTestId('entity-missing-spec-row');
    expect(missingRow.textContent).toContain(`${countryNameOf('SA')} ·`);
    expect(missingRow.querySelector('[title="SA"]')?.textContent).toBe(countryNameOf('SA'));

    const platItem = screen.getByTestId('entity-new-platform-item');
    expect(platItem.textContent).toContain(`${countryNameOf('AE')} · Noon SuperMall`);
    expect(platItem.querySelector('[title="AE"]')?.textContent).toBe(countryNameOf('AE'));
  });

  it('[R2-P1-1] OtherTablesIO / ImportPanel 弹窗暂存取消或关闭销毁后，不抹掉底层父页面已登记的脏草稿与离开守卫', async () => {
    const dryRes: ImportResult = {
      results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
      summary: { update: 0, new: 1, unchanged: 0, error: 0 },
      backupId: null,
      columns: ['国家编码', '汇率', '币种'],
      parsedRows: [{ line: 2, row: { 国家编码: 'SA', 汇率: '3.75', 币种: 'SAR' } }],
    };
    h.importFileMock.mockResolvedValue(dryRes);

    // 模拟底层父页面（如 BenchmarkPage / PriceDetailPage）正持有未保存草稿
    let parentDirty = true;
    const unregisterParentDirty = registerReloadDirtyCheck(() => parentDirty);
    const unregisterParentLeave = registerLeaveGuard(
      () => !parentDirty || window.confirm('父页面有未保存的竞品配置，确定离开？'),
    );

    try {
      const { rerender } = render(
        <AntdApp>
          <OtherTablesIO open canEdit onClose={() => {}} />
        </AntdApp>,
      );

      expect(hasUnsavedAdminChanges()).toBe(true);

      const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
      const f = new File(['国家编码,汇率,币种\nSA,3.75,SAR'], 'fx.csv', { type: 'text/csv' });
      fireEvent.change(fileInput, { target: { files: [f] } });
      await screen.findByText(/全部入库/);
      expect(hasUnsavedAdminChanges()).toBe(true);

      // 1) 在弹窗内点「取消」重置暂存文件：父页面的脏守卫与离开守卫必须仍然生效
      fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
      await waitFor(() => expect(screen.queryByText(/全部入库/)).toBeNull());
      expect(hasUnsavedAdminChanges()).toBe(true);

      // 2) 再次上传预览后直接关闭 destroyOnHidden 弹窗卸载 ImportPanel：父页面守卫同样必须毫发无损
      const fileInput2 = document.querySelector<HTMLInputElement>('input[type="file"]')!;
      fireEvent.change(fileInput2, { target: { files: [f] } });
      await screen.findByText(/全部入库/);

      rerender(
        <AntdApp>
          <OtherTablesIO open={false} canEdit onClose={() => {}} />
        </AntdApp>,
      );

      expect(hasUnsavedAdminChanges()).toBe(true);
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
      expect(confirmLeave()).toBe(false);
      expect(confirmSpy).toHaveBeenCalledWith('父页面有未保存的竞品配置，确定离开？');
      confirmSpy.mockRestore();

      // 父页面保存清空后，全局才真正回到干净态
      parentDirty = false;
      expect(hasUnsavedAdminChanges()).toBe(false);
      expect(confirmLeave()).toBe(true);
    } finally {
      unregisterParentDirty();
      unregisterParentLeave();
    }
  });
});
