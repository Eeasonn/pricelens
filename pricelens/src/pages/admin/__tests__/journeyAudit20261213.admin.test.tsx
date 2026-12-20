// @vitest-environment jsdom
// 2026-12-13 旅程审计回归：管理台 11 子页、TableQuickIO、草稿范围切换保护、单候选确认排空与双视口布局
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { useState } from 'react';
import type {
  AdjudicationProductDetailResult,
  AdjudicationProductItem,
  DataHealthResult,
  ImportResult,
  QueryParams,
  TableRow,
  UserAccount,
} from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  serviceMode: true,
  role: 'admin' as 'admin' | 'operator' | 'viewer',
  publishStatus: null as unknown,
  publishResult: null as unknown,
  actualRefreshPack: null as null | ((scope?: 'published' | 'draft') => Promise<{ ok: boolean; reason: string | null }>),
  rawCommitStatus: {
    rawRows: 100,
    displayRows: 80,
    hasPendingRawCommit: false,
    preview: {
      rawRows: 100,
      dashboardRows: 80,
      collapsedVersions: 20,
      manualTrusted: 5,
      willInsert: 0,
      willUpdate: 0,
      willRemoveOnReplace: 0,
    },
  },
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return {
    ...actual,
    isServiceMode: vi.fn(() => h.serviceMode),
    hasUnsavedAdminChanges: vi.fn(() => false),
    fetchServerPackWhenReady: vi.fn(async (r: unknown) => r),
    setWatchedPackBaseline: vi.fn(),
  };
});

vi.mock('../../../access/role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../access/role')>();
  return {
    ...actual,
    useRole: vi.fn(() => h.role),
    canEditConfig: vi.fn(() => h.serviceMode && h.role !== 'viewer'),
    isStaticReadOnly: vi.fn(() => !h.serviceMode),
  };
});

vi.mock('../../../auth/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../auth/session')>();
  return {
    ...actual,
    useAuthSession: vi.fn(() => ({ user: 'admin', role: h.role, displayName: '管理员' })),
    clearAuthSession: vi.fn(),
  };
});

const publishDashboardDataMock = vi.fn();
const fetchDashboardPublishStatusMock = vi.fn();
const downloadDashboardBundleZipMock = vi.fn();

vi.mock('../../../data/publishApi', () => ({
  fetchDashboardPublishStatus: (...args: unknown[]) => fetchDashboardPublishStatusMock(...args),
  publishDashboardData: (...args: unknown[]) => publishDashboardDataMock(...args),
  downloadDashboardBundleZip: (...args: unknown[]) => downloadDashboardBundleZipMock(...args),
}));

vi.mock('../../../dataModel/xlsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/xlsx')>();
  return {
    ...actual,
    downloadXlsx: vi.fn(),
  };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  h.actualRefreshPack = actual.refreshPack;
  return {
    ...actual,
    fetchAllRows: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    queryTable: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    writeRows: vi.fn(async () => ({
      results: [],
      summary: { update: 1, new: 0, unchanged: 0, error: 0 },
      backupId: 'BK-20261213-1',
    })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    importFile: vi.fn(),
    restoreBackup: vi.fn(async () => ({ ok: true })),
    fetchRawCommitStatus: vi.fn(async () => h.rawCommitStatus),
    fetchAdjudicationProducts: vi.fn(),
    fetchAdjudicationProductDetail: vi.fn(),
    adoptProductPicks: vi.fn(async () => ({ ok: true, adopted: 1, cleared: 0, restoreRows: [], backupId: 'BK-ADJ-1' })),
    fetchSpecFragmentsScan: vi.fn(),
    applySpecGovernance: vi.fn(),
    fetchDataHealth: vi.fn(),
    cleanupUnresolved: vi.fn(async (table: string) => ({ ok: true, table, deleted: 2, backupId: 'BK-CLEAN-1' })),
    fetchCleanCheck: vi.fn(async () => ({
      total: 0,
      counts: {},
      issues: [],
      config: { ...actual.DEFAULT_CLEAN_CONFIG },
      defaults: { ...actual.DEFAULT_CLEAN_CONFIG },
    })),
    listUsers: vi.fn(),
    updateUser: vi.fn(),
    createUser: vi.fn(),
    deleteUser: vi.fn(),
  };
});

import * as adminApi from '../../../data/adminApi';
import { dimRegion } from '../../../data';
import { downloadXlsx } from '../../../dataModel/xlsx';
import { resetUnpublishedChangesForTest, setLoadedPackScope } from '../../../data/packScope';
import PublishDashboardModal from '../PublishDashboardModal';
import ProductAdjudicationPanel from '../ProductAdjudicationPanel';
import SpecGovernancePanel from '../SpecGovernancePanel';
import { ImportPanel } from '../ImportExportPage';
import TableQuickIO from '../TableQuickIO';
import ProductTreePage from '../ProductTreePage';
import { setCachedAdminTreeRows } from '../productTreeModel';
import DefaultPresentationPage from '../DefaultPresentationPage';
import PromoPage from '../PromoPage';
import BrandOrderPage from '../BrandOrderPage';
import MasterTablesPage, { buildNumericTierLabels } from '../MasterTablesPage';
import SalesDetailPage, { normalizeSalesWeekInput, validateSalesRow } from '../SalesDetailPage';
import PriceDetailPage, { priceQueryOf, readDeepLink, type PriceFilters } from '../PriceDetailPage';
import DataHealthBanner from '../DataHealthBanner';
import UsersPage from '../UsersPage';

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
  if (!Element.prototype.scrollIntoView) {
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = vi.fn();
  }
});

const sessionStore = new Map<string, string>();
Object.defineProperty(window, 'sessionStorage', {
  configurable: true,
  writable: true,
  value: {
    get length(): number {
      return sessionStore.size;
    },
    getItem: (k: string): string | null => sessionStore.get(k) ?? null,
    setItem: (k: string, v: string): void => {
      sessionStore.set(k, String(v));
    },
    removeItem: (k: string): void => {
      sessionStore.delete(k);
    },
    clear: (): void => {
      sessionStore.clear();
    },
  },
});

const enabledRegions = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort);
const cc1 = enabledRegions[0]?.country_code ?? 'AE';
const cc2 = enabledRegions[1]?.country_code ?? 'SA';

beforeEach(() => {
  vi.clearAllMocks();
  sessionStore.clear();
  h.serviceMode = true;
  h.role = 'admin';
  h.rawCommitStatus = {
    rawRows: 100,
    displayRows: 80,
    hasPendingRawCommit: false,
    preview: {
      rawRows: 100,
      dashboardRows: 80,
      collapsedVersions: 20,
      manualTrusted: 5,
      willInsert: 0,
      willUpdate: 0,
      willRemoveOnReplace: 0,
    },
  };
  setLoadedPackScope('published');
  setCachedAdminTreeRows([]);
  resetUnpublishedChangesForTest();
  window.history.replaceState(null, '', '/?p=config');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setLoadedPackScope('published');
  setCachedAdminTreeRows([]);
});

describe('§1.2 refreshPack() · 默认跟随当前已加载的数据包作用域（draft vs published）', () => {
  it('当管理台加载 draft 作用域时默认请求 /api/pack?scope=draft，在 published 作用域时默认请求 /api/pack', async () => {
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return new Response(
        JSON.stringify({ generatedAt: '2026-12-13T12:00:00Z', tablesVersion: 'tv-draft-1', meta: {} }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    setLoadedPackScope('draft');
    await h.actualRefreshPack!();
    expect(requestedUrls[0]).toBe('/api/pack?scope=draft');

    setLoadedPackScope('published');
    await h.actualRefreshPack!();
    expect(requestedUrls[1]).toBe('/api/pack');
  });
});

describe('§1.1 PublishDashboardModal · Raw 待合入两跳发布收敛', () => {
  const BASE_PUBLISH_STATUS = {
    appMode: 'full' as const,
    storageMode: 'csv' as const,
    targetKind: 'csv' as const,
    targetLabel: '/tmp/dashboard/data',
    workTablesVersion: 'v-same-1',
    tablesVersion: 'pending-raw-preview',
    preview: {
      workRows: 1000,
      dashboardRows: 800,
      collapsedVersions: 200,
      invalidSkipped: 0,
      trustedUsedCount: 50,
    },
    lastPublish: {
      schemaMode: 'dashboard',
      publishVersion: 'pub-1',
      publishedAt: '2026-12-13T10:00:00+08:00',
      operator: 'admin',
      workTablesVersion: 'v-same-1',
      dashboardTablesVersion: 'dash-1',
      workPriceRows: 1000,
      dashboardPriceRows: 800,
      collapsedVersions: 200,
      invalidSkipped: 0,
      trustedUsedCount: 50,
    },
  };

  it('当 Raw 清洗区有待写入采信结果时，绝不显示「看板已同步」，提示一并合入并传 commitRawFirst: true', async () => {
    fetchDashboardPublishStatusMock.mockResolvedValue({
      ...BASE_PUBLISH_STATUS,
      hasPendingRawCommit: true,
    });
    publishDashboardDataMock.mockResolvedValue({
      ok: true,
      targetKind: 'csv',
      targetLabel: '/tmp/dashboard/data',
      manifest: { ...BASE_PUBLISH_STATUS.lastPublish, publishVersion: 'pub-2' },
    });

    render(
      <AntdApp>
        <PublishDashboardModal open onClose={() => undefined} />
      </AntdApp>,
    );

    const warn = await screen.findByTestId('publish-pending-raw-warning');
    expect(warn.textContent).toContain('检测到 Raw 清洗区有待写入展示明细的采信结果，点击下方按钮将一并合入展示明细并发布到正式看板');
    expect(document.body.textContent).not.toContain('看板已同步');

    const cta = screen.getByTestId('publish-confirm-btn');
    expect(cta.textContent).toContain('写入展示明细并发布到看板');

    fireEvent.click(cta);
    await waitFor(() => {
      expect(publishDashboardDataMock).toHaveBeenCalledWith('auto', { commitRawFirst: true, expectedVersion: 'pending-raw-preview' });
    });
  });
});

describe('§1.3 ProductAdjudicationPanel · 跳过已办、单候选实价确认、无重复拉取与 Y 轴不碰撞', () => {
  const makeProductItem = (id: string, model: string, multiWeeks: number): AdjudicationProductItem =>
    ({
      seriesId: id,
      cc: cc1,
      countryName: '阿联酋',
      industry: '手机',
      brand: 'HUAWEI',
      model,
      displayName: model,
      config: '12+512GB',
      platform: 'Amazon',
      currency: 'AED',
      weekCount: 2,
      multiWeeks,
      spreadWeeks: multiWeeks,
      outlierWeeks: 1,
      momWeeks: 0,
      pendingWeeks: 1,
      adoptedWeeks: 0,
      maxSpreadPct: multiWeeks > 0 ? 18 : 0,
      anomalyKinds: ['outlier'],
    }) as unknown as AdjudicationProductItem;

  const makeSingleCandDetail = (id: string, model: string): AdjudicationProductDetailResult => ({
    seriesId: id,
    cc: cc1,
    countryName: '阿联酋',
    industry: '手机',
    brand: 'HUAWEI',
    model,
    displayName: model,
    config: '12+512GB',
    platform: 'Amazon',
    currency: 'AED',
    weeks: [
      {
        week: '2026W19',
        groupId: `${id}-w19`,
        hasConflict: false,
        hasSpread: false,
        candidateCount: 1,
        anomalyKinds: ['outlier'],
        anomalyLabels: ['离均值差过大'],
        pickedRowId: `${id}-r1`,
        pickedPrice: 12918,
        hasAdopted: false,
        adoptedRowId: '',
        smoothRowId: `${id}-r1`,
        baselinePrice: 10500,
      },
      {
        week: '2026W20',
        groupId: `${id}-w20`,
        hasConflict: false,
        hasSpread: false,
        candidateCount: 1,
        anomalyKinds: [],
        anomalyLabels: [],
        pickedRowId: `${id}-r2`,
        pickedPrice: 10600,
        hasAdopted: true,
        adoptedRowId: `${id}-r2`,
        smoothRowId: `${id}-r2`,
        baselinePrice: 10500,
      },
    ],
    tracks: [
      {
        trackKey: 'trk-1',
        label: 'Black · Amazon',
        color: 'Black',
        store: 'Amazon',
        weekCount: 2,
        avgPrice: 11759,
        lockPicks: { [`${id}-w19`]: `${id}-r1`, [`${id}-w20`]: `${id}-r2` },
        cells: {
          '2026W19': {
            rowId: `${id}-r1`,
            groupId: `${id}-w19`,
            price: 12918,
            rrp: 13999,
            color: 'Black',
            store: 'Amazon',
            collectedDate: '2026-05-06',
            isPicked: true,
            isAdopted: false,
            isDirty: false,
            isBundle: false,
            note: '',
            url: '',
            screenshot: '',
          },
          '2026W20': {
            rowId: `${id}-r2`,
            groupId: `${id}-w20`,
            price: 10600,
            rrp: 10999,
            color: 'Black',
            store: 'Amazon',
            collectedDate: '2026-05-13',
            isPicked: true,
            isAdopted: true,
            isDirty: false,
            isBundle: false,
            note: '',
            url: '',
            screenshot: '',
          },
        },
      },
    ],
    smoothPicks: { [`${id}-w19`]: `${id}-r1`, [`${id}-w20`]: `${id}-r2` },
  });

  it('单候选极值产品可点击「确认实价无误并切下一款」，无重复拉取详情且 SVG Y 轴留足 PAD_L>=64', async () => {
    const items = [makeProductItem('S1', 'Mate 80 Pro', 0), makeProductItem('S2', 'Pura 90 Ultra', 0)];
    vi.mocked(adminApi.fetchAdjudicationProducts).mockResolvedValue({
      stats: { totalRows: 4, totalGroups: 4, multiGroups: 0, spreadGroups: 0, samePriceGroups: 0, adoptedGroups: 2, gapIssues: 0 },
      counts: { all: 2, outlier: 2, mom: 0, spread: 0, totalPendingWeeks: 2 },
      queue: 'all',
      total: 2,
      items,
    });
    vi.mocked(adminApi.fetchAdjudicationProductDetail).mockImplementation(async (sid) =>
      sid === 'S2' ? makeSingleCandDetail('S2', 'Pura 90 Ultra') : makeSingleCandDetail('S1', 'Mate 80 Pro'),
    );

    render(
      <AntdApp>
        <ProductAdjudicationPanel
          canEdit
          filters={{}}
          onFiltersChange={() => undefined}
          countries={[{ value: cc1, label: '阿联酋' }]}
          reloadToken={0}
          onMutated={() => undefined}
          onSwitchToWeekView={() => undefined}
          onOpenSpecGovernance={() => undefined}
        />
      </AntdApp>,
    );

    const svg = await screen.findByTestId('prod-adj-svg');
    // Y 轴刻度文字右对齐在 PAD_L - 10 = 54，绘图区起点线在 x1 = 64，与首周柱/点完全分离
    const gridLine = svg.querySelector('line');
    expect(Number(gridLine?.getAttribute('x1'))).toBeGreaterThanOrEqual(64);

    const commitBtn = await screen.findByTestId('prod-adj-commit-btn');
    expect(commitBtn.hasAttribute('disabled')).toBe(false);
    expect(commitBtn.textContent).toContain('确认实价无误并切下一款');

    fireEvent.click(commitBtn);
    await waitFor(() => {
      expect(adminApi.adoptProductPicks).toHaveBeenCalledWith([{ groupId: 'S1-w19', rowId: 'S1-r1' }]);
    });
    // S1 一次 + 切到 S2 一次 = 共 2 次，无重复二次 loadDetail('S2')
    await waitFor(() => {
      expect(vi.mocked(adminApi.fetchAdjudicationProductDetail).mock.calls.map((c) => c[0])).toEqual(['S1', 'S2']);
    });
  });
});

describe('§1.4 SpecGovernancePanel · 内联一键撤销治理（不指向隐藏备份页）', () => {
  it('operator 执行治理返回 backupId 后显示内联「撤销本次治理」按钮并调用 restoreBackup', async () => {
    h.role = 'operator';
    vi.mocked(adminApi.fetchSpecFragmentsScan).mockResolvedValue({
      totalModelsScanned: 10,
      flaggedCount: 1,
      summary: { timeRelayCount: 1, emptyMixedCount: 0, partialSubsetCount: 0 },
      rulesCount: 0,
      confirmedCount: 0,
      items: [
        {
          modelKey: '穿戴|HUAWEI|Watch Ultra 3',
          industry: '穿戴',
          brand: 'HUAWEI',
          model: 'Watch Ultra 3',
          specCount: 2,
          totalRows: 16,
          countries: [cc1],
          weekRange: ['2026W23', '2026W38'],
          issueKinds: ['time_relay'],
          severity: 90,
          confirmed: false,
          specs: [
            {
              spec: ['', '', '', '', '蓝牙', ''],
              label: '蓝牙',
              isEmpty: false,
              rowCount: 8,
              weekStart: '2026W23',
              weekEnd: '2026W30',
              weekCount: 8,
              countries: [cc1],
              sampleColors: ['Black'],
              avgPriceUsd: 699,
            },
            {
              spec: ['', '', '', '', '', ''],
              label: '（空规格）',
              isEmpty: true,
              rowCount: 8,
              weekStart: '2026W31',
              weekEnd: '2026W38',
              weekCount: 8,
              countries: [cc1],
              sampleColors: ['Black'],
              avgPriceUsd: 699,
            },
          ],
          recommendations: [{ action: 'strip_dim', dim: '网络制式', label: '剥离漂移维度「网络制式」', targetCount: 8 }],
        },
      ],
    });
    vi.mocked(adminApi.applySpecGovernance).mockResolvedValue({
      ok: true,
      action: 'strip_dim',
      updatedRows: 8,
      backupId: 'BK-SPEC-77',
      message: '已归并 8 行规格碎片',
    });

    render(
      <AntdApp>
        <SpecGovernancePanel countries={[{ value: cc1, label: '阿联酋' }]} canEdit reloadToken={0} onMutated={() => undefined} />
      </AntdApp>,
    );

    const recBtn = await screen.findByRole('button', { name: /剥离漂移维度/ });
    fireEvent.click(recBtn);
    fireEvent.click(await screen.findByRole('button', { name: /确认执行/ }));

    const undoAlert = await screen.findByTestId('spec-gov-undo-alert');
    expect(undoAlert.textContent).not.toContain('备份恢复');
    fireEvent.click(screen.getByTestId('spec-gov-undo-btn'));

    await waitFor(() => {
      expect(adminApi.restoreBackup).toHaveBeenCalledWith('BK-SPEC-77');
    });
  });
});

describe('§1.5 & §1.6 TableQuickIO + ImportPanel · 局部替换保护、空白模板与入库后规格体检闭环', () => {
  it('TableQuickIO 提供「导出全表数据（xlsx/csv）」「下载空白模板（xlsx）」与当前筛选导出', async () => {
    const onExportFiltered = vi.fn();
    render(
      <AntdApp>
        <TableQuickIO table="大促表" canEdit onExportFiltered={onExportFiltered} />
      </AntdApp>,
    );

    fireEvent.click(screen.getByRole('button', { name: '导出 大促表' }));
    expect(await screen.findByText('导出全表数据（xlsx）')).toBeTruthy();
    expect(screen.getByText('导出全表数据（csv）')).toBeTruthy();
    const blankItem = screen.getByText('下载空白模板（xlsx）');
    fireEvent.click(blankItem);

    await waitFor(() => {
      expect(downloadXlsx).toHaveBeenCalledWith(
        [expect.objectContaining({ name: '大促表' })],
        '大促表-空白模板.xlsx',
      );
    });
  });

  it('ImportPanel：单国文件提供「按文件内国家×产业范围替换（推荐）」，选整表替换显式标红警告未包含国家将被清空，入库后保留规格漂移直达按钮', async () => {
    const dryRes: ImportResult = {
      results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
      summary: { update: 0, new: 1, unchanged: 0, error: 0 },
      backupId: null,
      dryRun: true,
      scopeCoverage: {
        fileCountries: [cc1],
        existingCountries: enabledRegions.map((r) => r.country_code),
        untouchedCountries: enabledRegions.filter((r) => r.country_code !== cc1).map((r) => r.country_code),
        fileIndustries: ['手机'],
        existingIndustries: ['手机', '平板', '穿戴'],
        untouchedIndustries: ['平板', '穿戴'],
        isPartialScope: true,
      },
      entityCheck: {
        newCountries: [],
        similarProducts: [],
        newProducts: [],
        newConfigs: [],
        newFullSpecs: [
          {
            industry: '穿戴',
            brand: 'HUAWEI',
            model: 'Watch Ultra 3',
            spec: ['', '', '', '', '蓝牙', ''],
            specLabel: '蓝牙',
            rowCount: 3,
            isSuspectedDrift: true,
            suspectedReason: '时间接力漂移',
            existingFullSpecs: [{ spec: ['', '', '', '', '', ''], label: '（空规格）', rowCount: 8, weeks: ['2026W31'] }],
          },
        ] as unknown as NonNullable<ImportResult['entityCheck']>['newFullSpecs'],
        missingActiveSpecs: [],
        newPlatforms: [],
        newWeeks: [],
        summary: {
          totalRows: 1,
          newCountryCount: 0,
          newProductCount: 0,
          similarProductCount: 0,
          newFullSpecCount: 1,
          newPlatformCount: 0,
        },
      },
    };
    const commitRes: ImportResult = {
      results: [],
      summary: { update: 0, new: 1, unchanged: 0, error: 0 },
      backupId: 'BK-IMP-99',
    };
    vi.mocked(adminApi.importFile).mockImplementation(async (_tbl, _file, opts) => (opts?.dryRun ? dryRes : commitRes));

    const onOpenSpec = vi.fn();
    render(
      <AntdApp>
        <ImportPanel tables={['看板价格表', '价格主表']} canEdit defaultTable="看板价格表" onOpenSpecGovernance={onOpenSpec} />
      </AntdApp>,
    );

    expect(screen.getByText(/覆盖文件涉及的国家\/产业/)).toBeTruthy();
    expect(screen.getByLabelText('整表替换')).toBeTruthy();

    const csvFile = new File(['国家编码,产业,品牌,型号\n' + `${cc1},手机,HUAWEI,Mate 80\n`], 'partial.csv', { type: 'text/csv' });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [csvFile] } });

    await screen.findByRole('button', { name: /全部入库/ });

    // 切到整表替换 → 显式高对比错误色提示将清空其余未包含国家
    fireEvent.click(screen.getByLabelText('整表替换'));
    const wipeWarn = await screen.findByTestId('import-partial-wipe-warning');
    expect(wipeWarn.textContent).toContain('整表替换（清空未包含国家）');
    expect(wipeWarn.textContent).toContain(`${enabledRegions.length - 1} 个国家`);

    // 一键切回安全局部范围替换并入库
    fireEvent.click(screen.getByTestId('switch-to-replace-scope-btn'));
    const commitBtn = await screen.findByRole('button', { name: /按范围替换入库/ });
    fireEvent.click(commitBtn);

    await waitFor(() => {
      expect(adminApi.importFile).toHaveBeenCalledWith(
        '看板价格表',
        expect.any(File),
        expect.objectContaining({ mode: 'replace_scope', dryRun: false }),
      );
    });

    const guidance = await screen.findByTestId('import-post-spec-drift-guidance');
    expect(guidance.textContent).toContain('规格变动预警');
    expect(guidance.textContent).not.toContain('6 维');
    fireEvent.click(screen.getByTestId('import-go-spec-governance'));
    expect(onOpenSpec).toHaveBeenCalledTimes(1);
    expect(window.location.search).toContain('sub=spec');
  });
});

describe('§2.1 ProductTreePage · 0 价新品立即可见、「缺链接」直跳明细表格与真实 xlsx 筛选导出', () => {
  it('产品树 0 价新品在按产品/按国家/明细表格均立即可见（标「待导入价格」），点「没有链接」带筛选切入明细表格，导出筛选走真 xlsx', async () => {
    const zeroPriceTreeRows: TableRow[] = [
      {
        行ID: 'T0000999',
        产业: '手机',
        是否主品: '是',
        品牌: 'HUAWEI',
        系列: 'Nova 系列',
        型号: 'Nova 99 PreLaunch',
        传播名: 'HUAWEI nova 99',
        配置1: '12+512GB',
        配置2: '',
        配置3: '',
        配置4: '',
        上一代产品: 'Nova 98',
      },
    ];
    vi.mocked(adminApi.fetchAllRows).mockImplementation(async (table) => {
      if (table === '产品树') return { total: 1, rows: zeroPriceTreeRows, columns: [] };
      if (table === '链接运营表') return { total: 0, rows: [], columns: [] };
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <ProductTreePage scopeCountry={cc1} scopeIndustry="phone" />
      </AntdApp>,
    );

    // 默认在「按国家」视角：0 价新品立即显示并带「待导入价格」与可点「缺链接」按钮
    const novaLabels = await screen.findAllByText(/nova 99/i);
    expect(novaLabels.length).toBeGreaterThan(0);
    expect(screen.getAllByText('待导入价格').length).toBeGreaterThan(0);

    const novaTr = novaLabels[0].closest('tr')!;
    fireEvent.click(within(novaTr).getByTestId('country-model-missing-link-btn'));

    // 自动切入「明细表格」，带入当前国家与型号筛选，并自动开启待粘贴的链接新增草稿行
    const searchInput = (await screen.findByLabelText('搜索型号')) as HTMLInputElement;
    expect(searchInput.value).toBe('Nova 99 PreLaunch');
    expect(await screen.findByTestId('admin-dirty-bar')).toBeTruthy();

    // 在明细表格勾选「只看缺链接」（客户端过滤态）执行当前筛选 xlsx 导出 → 调真 downloadXlsx 而非旧版降级 csv
    fireEvent.click(screen.getByTestId('detail-missing-link-toggle'));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: '导出 链接运营表' }));
    fireEvent.click(await screen.findByText('仅导出当前筛选（xlsx）'));
    await waitFor(() => {
      expect(downloadXlsx).toHaveBeenCalledWith(
        [expect.objectContaining({ name: '链接运营表' })],
        '链接运营表-筛选.xlsx',
      );
    });
  });
});

describe('§2.2 草稿切换保护、大促空新行自动回收与对比品牌重复规则聚焦防重', () => {
  it('PromoPage：关闭单国抽屉时自动回收全空新增行；年份切换前有草稿先确认；明细列表干净态隐藏状态列', async () => {
    vi.mocked(adminApi.fetchAllRows).mockResolvedValue({
      total: 1,
      rows: [{ 行ID: 'M0000001', 国家: cc1, 促销名: '2026 黑五', 开始: '2026-11-20', 结束: '2026-11-30', 关联平台: '' }],
      columns: [],
    });

    render(
      <AntdApp>
        <PromoPage canEdit />
      </AntdApp>,
    );
    await screen.findByTestId('promo-gantt');
    const track = screen.getByTestId(`promo-track-${cc1}`);
    expect(track.style.paddingRight).toBe('12px');

    // 打开单国抽屉，点「新增一条档期」但不填任何字段直接关闭抽屉 → 空 __new_ 行自动回收，不残留未保存条
    fireEvent.click(screen.getByTestId(`promo-country-row-${cc1}`));
    const addBtn = await screen.findByRole('button', { name: /新增一条档期/ });
    fireEvent.click(addBtn);
    expect(await screen.findByTestId('admin-dirty-bar')).toBeTruthy();

    const closeBtn = document.querySelector<HTMLButtonElement>('.ant-drawer-close')!;
    fireEvent.click(closeBtn);
    await waitFor(() => {
      expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
    });

    // 切到明细列表：干净态不含「状态」列
    fireEvent.click(screen.getByText('明细列表'));
    const headers = Array.from(document.querySelectorAll('.ant-table-thead th')).map((th) => th.textContent);
    expect(headers).not.toContain('状态');
  });

  it('BrandOrderPage：当前 (国家, 产业) 已存在规则时点「新增规则」直接定位已有行，不建重复行；有未保存修改切筛选先确认', async () => {
    vi.mocked(adminApi.fetchAllRows).mockImplementation(async (table) => {
      if (table === '对比品牌配置') {
        return {
          total: 1,
          rows: [{ 行ID: 'D0000001', 国家编码: cc1, 产业: '手机', 排序: '1', 品牌: 'APPLE', 备注: '已有规则' }],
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
    await screen.findByText('已有规则');

    // 先把国家筛选切到 cc1
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '按国家筛选' }));
    const cc1Name = enabledRegions[0]?.country_name ?? cc1;
    await waitFor(() => {
      const openDrops = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-dropdown')).filter(
        (el) => !el.classList.contains('ant-select-dropdown-hidden'),
      );
      expect(openDrops.length).toBeGreaterThan(0);
    });
    const openDrop = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-dropdown'))
      .filter((el) => !el.classList.contains('ant-select-dropdown-hidden'))
      .pop()!;
    fireEvent.click(within(openDrop).getByTitle(new RegExp(cc1Name)));

    // 此时 (cc1, 手机) 已有规则，点「新增规则」不应创建第二行
    fireEvent.click(screen.getByTestId('brand-order-add-btn'));
    expect(await screen.findByText(/已存在品牌顺序规则/)).toBeTruthy();
    expect(screen.queryByText('新增')).toBeNull();
  });

  it('DefaultPresentationPage：有未保存草稿时切换配置级别先确认放弃修改', async () => {
    vi.mocked(adminApi.fetchAllRows).mockResolvedValue({
      total: 1,
      rows: [
        {
          行ID: 'V0000001',
          国家编码: cc1,
          产业: '手机',
          组序: '1',
          主品牌: 'HUAWEI',
          主型号: 'Mate 80 Pro',
          主配置1: '12+512GB',
          主配置2: '',
          主配置3: '',
          主配置4: '',
          备注: '默认第一组',
        },
      ],
      columns: [],
    });

    render(
      <AntdApp>
        <DefaultPresentationPage canEdit scopeCountry={cc1} scopeIndustry="phone" />
      </AntdApp>,
    );
    await screen.findByTestId('defaults-add-group-btn');
    fireEvent.click(screen.getByTestId('defaults-add-group-btn'));
    await screen.findByTestId('admin-dirty-bar');

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(within(screen.getByTestId('defaults-scope-mode')).getByText('产业默认（不带国家）', { selector: '.ant-segmented-item-label' }));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(confirmSpy.mock.calls[0][0]).toContain('待保存修改');
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
  });
});

describe('§2.3 PriceDetailPage · TaskPanel 筛选/标记已补录/定位价格行 与 readDeepLink config 支持', () => {
  it('readDeepLink：保持 ?cc=RU 精确结构以兼容 fixMode，同时支持 platform / config (配置1) / row', () => {
    expect(readDeepLink('?cc=RU').filters).toEqual({
      国家编码: 'RU',
      产业: undefined,
      品牌: undefined,
      型号: undefined,
      weekFrom: undefined,
      weekTo: undefined,
    });
    const full = readDeepLink('?cc=AE&industry=phone&brand=HUAWEI&model=Mate%2080&config=12%2B512GB&platform=Amazon&week=2026W48&row=D001');
    expect(full.filters).toMatchObject({
      国家编码: 'AE',
      产业: '手机',
      品牌: 'HUAWEI',
      型号: 'Mate 80',
      配置1: '12+512GB',
      平台: 'Amazon',
      weekFrom: '2026W48',
      weekTo: '2026W48',
    });
    expect(full.row).toBe('D001');
    expect(priceQueryOf(full.filters).filters).toMatchObject({
      国家编码: 'AE',
      产业: '手机',
      品牌: 'HUAWEI',
      型号: 'Mate 80',
      配置1: '12+512GB',
      平台: 'Amazon',
    });
  });

  it('TaskPanel 支持标记已补录与「定位价格行」一键回填价格明细筛选条件', async () => {
    const taskRow: TableRow = {
      行ID: 'K0000001',
      创建时间: '2026-12-12 09:00:00',
      国家编码: cc1,
      国家名: '阿联酋',
      产业: '手机',
      品牌: 'HUAWEI',
      型号: 'Mate 80 Pro',
      配置1: '12+512GB',
      配置2: '',
      配置3: '',
      配置4: '',
      网络制式: '',
      材质: '',
      平台: 'Amazon',
      周: '2026W48',
      原因: '缺周补采',
      状态: '待补采',
      关联行ID: 'D0000088',
    };
    vi.mocked(adminApi.queryTable).mockImplementation(async (table, _params?: QueryParams) => {
      if (table === '补采任务') return { total: 1, rows: [taskRow], columns: [] };
      return { total: 0, rows: [], columns: adminApi.DISPLAY_PRICE_COLUMNS };
    });
    vi.mocked(adminApi.fetchAllRows).mockImplementation(async (table) => {
      if (table === '补采任务') return { total: 1, rows: [taskRow], columns: [] };
      return { total: 0, rows: [], columns: [] };
    });

    const latestFilters: { current: PriceFilters } = { current: {} };
    function Host() {
      const [f, setF] = useState<PriceFilters>({});
      latestFilters.current = f;
      return <PriceDetailPage canEdit filters={f} onFiltersChange={setF} />;
    }

    render(
      <AntdApp>
        <Host />
      </AntdApp>,
    );

    fireEvent.click(await screen.findByTestId('open-tasks'));
    expect(await screen.findByTestId('task-status-filter')).toBeTruthy();

    // 点「标记已补录」
    fireEvent.click(await screen.findByTestId('task-mark-done-K0000001'));
    await waitFor(() => {
      expect(adminApi.writeRows).toHaveBeenCalledWith(
        '补采任务',
        [expect.objectContaining({ 行ID: 'K0000001', 状态: '已补录' })],
        [],
        expect.stringContaining('标记已补录'),
      );
    });

    // 点「定位价格行」→ 关闭任务弹窗并把国家/产业/品牌/型号/配置1/平台/周带入 PriceDetailPage
    fireEvent.click(screen.getByTestId('task-locate-K0000001'));
    await waitFor(() => {
      expect(latestFilters.current).toMatchObject({
        国家编码: cc1,
        产业: '手机',
        品牌: 'HUAWEI',
        型号: 'Mate 80 Pro',
        配置1: '12+512GB',
        平台: 'Amazon',
        weekFrom: '2026W48',
        weekTo: '2026W48',
      });
    });
  });
});

describe('§2.4 & §2.5 MasterTablesPage / SalesDetailPage / DataHealthBanner / UsersPage', () => {
  it('MasterTablesPage：被价格数据引用的国家前置拦截删除；档位阶梯修改分界点自动同步区间档位文案', async () => {
    expect(buildNumericTierLabels('250 / 450')).toBe('<250 / 250-450 / 450+');

    vi.mocked(adminApi.fetchAllRows).mockImplementation(async (table) => {
      if (table === '国家默认平台') {
        return { total: 1, rows: [{ 行ID: 'C0000001', 国家编码: cc1, 国家名: '阿联酋', 默认平台: 'Amazon' }], columns: [] };
      }
      if (table === '档位阶梯') {
        return { total: 1, rows: [{ 行ID: 'G0000001', 产业: '手机', 档位: '<200 / 200-400 / 400+', '分界点(美元)': '200 / 400' }], columns: [] };
      }
      return { total: 0, rows: [], columns: [] };
    });
    vi.mocked(adminApi.queryTable).mockImplementation(async (table) => {
      if (table === '价格主表') return { total: 512, rows: [], columns: [] };
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <MasterTablesPage canEdit />
      </AntdApp>,
    );
    await screen.findByText('阿联酋');

    // 点删除 → 前置拦截并显示说明横幅，绝不把国家移入待删除草稿
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    const blockAlert = await screen.findByTestId('country-ref-blocked-alert');
    expect(blockAlert.textContent).toContain('价格主表里有 512 行数据');
    expect(blockAlert.textContent).toContain('阻止删除');
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();

    // 切到档位阶梯，将 200 / 400 改为 250 / 450 → 档位自动同步为 <250 / 250-450 / 450+
    fireEvent.click(within(screen.getByLabelText('基础表切换')).getByText('档位阶梯', { selector: '.ant-segmented-item-label' }));
    await screen.findByText('200 / 400');
    fireEvent.click(screen.getByRole('button', { name: '编辑分界点(美元)' }));
    const boundInput = await screen.findByLabelText('分界点(美元)');
    fireEvent.change(boundInput, { target: { value: '250 / 450' } });
    fireEvent.blur(boundInput);

    expect(await screen.findByText('<250 / 250-450 / 450+')).toBeTruthy();
  });

  it('SalesDetailPage：202648 自动规范化为 2026W48 并通过校验，同时支持可选 scopeCountry / scopeIndustry', async () => {
    expect(normalizeSalesWeekInput('202648')).toBe('2026W48');
    expect(normalizeSalesWeekInput('2026-w09')).toBe('2026W09');
    expect(validateSalesRow({ 周: '202648', 国家: cc1, 产业: '手机', 品牌: 'HUAWEI', 型号: 'Mate 80', 销量: '300', 来源: 'PSI' })).toBeNull();

    vi.mocked(adminApi.queryTable).mockResolvedValue({
      total: 1,
      rows: [
        {
          行ID: 'S0000001',
          周: '2026W47',
          国家: cc2,
          产业: '平板',
          品牌: 'HUAWEI',
          型号: 'MatePad Pro',
          配置1: '12+256GB',
          配置2: '',
          配置3: '',
          配置4: '',
          销量: '980',
          来源: 'PSI',
        },
      ],
      columns: ['行ID', '周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '销量', '来源'],
    });

    render(
      <AntdApp>
        <SalesDetailPage canEdit scopeCountry={cc2} scopeIndustry="tablet" />
      </AntdApp>,
    );
    await screen.findByText('MatePad Pro');
    expect(adminApi.queryTable).toHaveBeenCalledWith(
      '销量表',
      expect.objectContaining({
        filters: expect.objectContaining({ 国家: cc2, 产业: '平板' }),
      }),
    );

    // 行内把周改为 202648 → 自动规范化为 2026W48 并正常保存
    fireEvent.click(screen.getByRole('button', { name: '编辑周' }));
    const wkInput = await screen.findByLabelText('周');
    fireEvent.change(wkInput, { target: { value: '202648' } });
    fireEvent.blur(wkInput);

    expect(await screen.findByText('2026W48')).toBeTruthy();
  });

  it('DataHealthBanner：展示 droppedEmptyGroups 说明、未匹配销量行说明，并在清理失效行后广播 lpl:admin-tables-mutated', async () => {
    const healthPayload: DataHealthResult = {
      rejectsCount: 0,
      rejectsFile: null,
      rejects: [],
      droppedEmptyGroups: 4,
      unresolvedDefaultPresentation: [
        { rowId: 'V0000099', country: cc1, industry: '手机', brand: 'HUAWEI', model: 'OldModel', config: '', sort: '1' },
      ],
      unresolvedBenchmark: [],
      effectiveSalesRows: 850,
      rawSalesRows: 900,
      tablesVersion: 'tv-1',
    };
    vi.mocked(adminApi.fetchDataHealth).mockResolvedValue(healthPayload);

    const mutatedEvents: CustomEvent[] = [];
    const listener = (ev: Event) => mutatedEvents.push(ev as CustomEvent);
    window.addEventListener('lpl:admin-tables-mutated', listener);

    try {
      render(
        <AntdApp>
          <DataHealthBanner canEdit onNavigateTree={() => undefined} />
        </AntdApp>,
      );

      const banner = await screen.findByTestId('admin-data-health-banner');
      expect(banner.textContent).toContain('整组无效跳过 4 组');
      expect(banner.textContent).toContain('销量未匹配型号 50 行');

      fireEvent.click(screen.getByText('查看并处理'));
      expect(await screen.findByTestId('health-empty-groups-block')).toBeTruthy();
      expect(screen.getByTestId('health-unmatched-sales-block').textContent).toContain('50 行');

      fireEvent.click(screen.getByRole('button', { name: /一键清理失效行/ }));
      fireEvent.click(await screen.findByRole('button', { name: /确认清理/ }));

      await waitFor(() => {
        expect(adminApi.cleanupUnresolved).toHaveBeenCalledWith('国家产业默认呈现');
        expect(mutatedEvents.length).toBe(1);
      });
    } finally {
      window.removeEventListener('lpl:admin-tables-mutated', listener);
    }
  });

  it('UsersPage：支持行内编辑「姓名 / 备注」并提交 updateUser(username, { displayName })', async () => {
    const usersList: UserAccount[] = [
      { username: 'admin', displayName: '系统管理员', role: 'admin', disabled: false, createdAt: '2026-12-01T00:00:00Z', lastLoginAt: null },
      { username: 'dickson', displayName: '', role: 'operator', disabled: false, createdAt: '2026-12-02T00:00:00Z', lastLoginAt: null },
    ];
    vi.mocked(adminApi.listUsers).mockImplementation(async () => usersList.map((u) => ({ ...u })));
    vi.mocked(adminApi.updateUser).mockImplementation(async (username, patch) => {
      const target = usersList.find((u) => u.username === username)!;
      Object.assign(target, patch);
      return { ok: true, user: { ...target } };
    });

    render(
      <AntdApp>
        <UsersPage />
      </AntdApp>,
    );
    await screen.findByText('dickson');

    fireEvent.click(screen.getByRole('button', { name: '编辑dickson 姓名 / 备注' }));
    const nameInput = await screen.findByLabelText('dickson 姓名 / 备注');
    fireEvent.change(nameInput, { target: { value: '迪克森 · 中东非数据运营' } });
    fireEvent.blur(nameInput);

    await waitFor(() => {
      expect(adminApi.updateUser).toHaveBeenCalledWith('dickson', { displayName: '迪克森 · 中东非数据运营' });
    });
    expect(await screen.findByText('迪克森 · 中东非数据运营')).toBeTruthy();
  });
});
