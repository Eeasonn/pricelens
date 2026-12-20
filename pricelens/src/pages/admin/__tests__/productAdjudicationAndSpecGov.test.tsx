// @vitest-environment jsdom
// 2026-12-12 零表结构改动新增测试：
//  1) ProductAdjudicationPanel：「国家 × 产品」主视角全周多轨清洗、一键整品锁定轨道、最平滑推荐与一次原子提交；
//  2) SpecGovernancePanel：6 维规格碎片体检（沙特 Watch Ultra 3 时间接力 + 空规格混存）与一键推荐 strip_dim；
//  3) EntityReconciliationCard：增量导入 6 维规格变动 & 在售旧规格消失预警。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type {
  AdjudicationProductDetailResult,
  AdjudicationProductsResult,
  EntityCheckResult,
  SpecFragmentsScanResult,
} from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  productsRes: null as AdjudicationProductsResult | null,
  detailRes: null as AdjudicationProductDetailResult | null,
  specScanRes: null as SpecFragmentsScanResult | null,
  adoptPicksMock: vi.fn(),
  applySpecMock: vi.fn(),
  specScanMock: vi.fn(),
  refreshPackMock: vi.fn(),
  writeRowsMock: vi.fn(),
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: () => true };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchAdjudicationProducts: vi.fn(async () => h.productsRes!),
    fetchAdjudicationProductDetail: vi.fn(async () => h.detailRes!),
    adoptProductPicks: (...args: unknown[]) => h.adoptPicksMock(...args),
    fetchSpecFragmentsScan: (...args: unknown[]) => h.specScanMock(...args),
    applySpecGovernance: (...args: unknown[]) => h.applySpecMock(...args),
    refreshPack: (...args: unknown[]) => h.refreshPackMock(...args),
    writeRows: (...args: unknown[]) => h.writeRowsMock(...args),
  };
});

import ProductAdjudicationPanel from '../ProductAdjudicationPanel';
import SpecGovernancePanel from '../SpecGovernancePanel';
import { EntityReconciliationCard } from '../EntityReconciliationCard';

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

beforeEach(() => {
  vi.clearAllMocks();
  h.refreshPackMock.mockResolvedValue({ ok: true, reason: null });
  h.adoptPicksMock.mockResolvedValue({
    ok: true,
    adopted: 2,
    switchedNormal: 0,
    alreadyAdopted: 0,
    skipped: 0,
    adoptedGroupIds: ['G-W48', 'G-W49'],
    backupId: 'BK-PROD-1',
    restoreRows: [{ 行ID: 'R1', 采信: '' }],
  });
  h.applySpecMock.mockResolvedValue({
    ok: true,
    action: 'strip_dim',
    updatedRows: 32,
    backupId: 'BK-SPEC-1',
    message: '已去掉漂移维度「网络制式」，共更新 32 行',
  });

  h.specScanMock.mockImplementation(async () => h.specScanRes);

  h.productsRes = {
    stats: {
      totalRows: 120,
      totalGroups: 40,
      multiGroups: 12,
      spreadGroups: 6,
      samePriceGroups: 6,
      adoptedGroups: 2,
      gapIssues: 0,
    },
    counts: { all: 1, outlier: 0, mom: 1, spread: 1, totalPendingWeeks: 2 },
    queue: 'all',
    total: 1,
    items: [
      {
        seriesId: 'SER-HONOR-V5',
        cc: 'RU',
        countryName: 'R国',
        industry: '手机',
        brand: 'HONOR',
        model: 'Magic V5',
        displayName: 'Magic V5',
        config: '16+512GB',
        platform: 'DNS',
        currency: 'RUB',
        pendingWeekCount: 2,
        totalWeekCount: 3,
        adoptedWeekCount: 0,
        outlierWeeks: 0,
        momWeeks: 1,
        spreadWeeks: 2,
        colorDivergent: true,
        maxSpreadPct: 16.5,
        latestWeek: '2026W49',
        groupIds: ['G-W48', 'G-W49'],
        tracks: [
          { label: 'Black · DNS', count: 3 },
          { label: 'Dawn Gold · DNS', count: 3 },
        ],
      },
    ],
  };

  h.detailRes = {
    seriesId: 'SER-HONOR-V5',
    cc: 'RU',
    countryName: 'R国',
    industry: '手机',
    brand: 'HONOR',
    model: 'Magic V5',
    displayName: 'Magic V5',
    config: '16+512GB',
    platform: 'DNS',
    currency: 'RUB',
    weeks: [
      {
        week: '2026W47',
        groupId: 'G-W47',
        hasConflict: false,
        hasSpread: false,
        candidateCount: 1,
        anomalyKinds: [],
        anomalyLabels: [],
        pickedRowId: 'R-47-B',
        pickedPrice: 149999,
        hasAdopted: true,
        adoptedRowId: 'R-47-B',
        smoothRowId: 'R-47-B',
        baselinePrice: 149999,
      },
      {
        week: '2026W48',
        groupId: 'G-W48',
        hasConflict: true,
        hasSpread: true,
        candidateCount: 2,
        anomalyKinds: ['mom'],
        anomalyLabels: ['环比异常'],
        pickedRowId: 'R-48-G',
        pickedPrice: 129999,
        hasAdopted: false,
        adoptedRowId: '',
        smoothRowId: 'R-48-B',
        baselinePrice: 149999,
      },
      {
        week: '2026W49',
        groupId: 'G-W49',
        hasConflict: true,
        hasSpread: true,
        candidateCount: 2,
        anomalyKinds: [],
        anomalyLabels: [],
        pickedRowId: 'R-49-B',
        pickedPrice: 148999,
        hasAdopted: false,
        adoptedRowId: '',
        smoothRowId: 'R-49-B',
        baselinePrice: 149999,
      },
    ],
    tracks: [
      {
        trackKey: 'Black|DNS',
        label: 'Black · DNS',
        color: 'Black',
        store: 'DNS',
        weekCount: 3,
        avgPrice: 149332,
        cells: {
          '2026W47': {
            rowId: 'R-47-B', groupId: 'G-W47', price: 149999, rrp: 159999, color: 'Black', store: 'DNS',
            collectedDate: '2026-11-18', isPicked: true, isAdopted: true, isDirty: false, isBundle: false, note: '', url: '', screenshot: '',
          },
          '2026W48': {
            rowId: 'R-48-B', groupId: 'G-W48', price: 148999, rrp: 159999, color: 'Black', store: 'DNS',
            collectedDate: '2026-11-25', isPicked: false, isAdopted: false, isDirty: false, isBundle: false, note: '', url: '', screenshot: '',
          },
          '2026W49': {
            rowId: 'R-49-B', groupId: 'G-W49', price: 148999, rrp: 159999, color: 'Black', store: 'DNS',
            collectedDate: '2026-12-02', isPicked: true, isAdopted: false, isDirty: false, isBundle: false, note: '', url: '', screenshot: '',
          },
        },
        lockPicks: { 'G-W47': 'R-47-B', 'G-W48': 'R-48-B', 'G-W49': 'R-49-B' },
      },
      {
        trackKey: 'Dawn Gold|DNS',
        label: 'Dawn Gold · DNS',
        color: 'Dawn Gold',
        store: 'DNS',
        weekCount: 2,
        avgPrice: 129999,
        cells: {
          '2026W48': {
            rowId: 'R-48-G', groupId: 'G-W48', price: 129999, rrp: 159999, color: 'Dawn Gold', store: 'DNS',
            collectedDate: '2026-11-25', isPicked: true, isAdopted: false, isDirty: false, isBundle: false, note: '', url: '', screenshot: '',
          },
          '2026W49': {
            rowId: 'R-49-G', groupId: 'G-W49', price: 129999, rrp: 159999, color: 'Dawn Gold', store: 'DNS',
            collectedDate: '2026-12-02', isPicked: false, isAdopted: false, isDirty: false, isBundle: false, note: '', url: '', screenshot: '',
          },
        },
        lockPicks: { 'G-W48': 'R-48-G', 'G-W49': 'R-49-G' },
      },
    ],
    smoothPicks: { 'G-W47': 'R-47-B', 'G-W48': 'R-48-B', 'G-W49': 'R-49-B' },
  };

  h.specScanRes = {
    totalModelsScanned: 24,
    flaggedCount: 1,
    summary: { timeRelayCount: 1, emptyMixedCount: 1, partialSubsetCount: 1 },
    rulesCount: 0,
    confirmedCount: 0,
    items: [
      {
        modelKey: '穿戴|APPLE|Watch Ultra 3',
        industry: '穿戴',
        brand: 'APPLE',
        model: 'Watch Ultra 3',
        specCount: 4,
        totalRows: 128,
        countries: ['SA'],
        weekRange: ['2026W23', '2026W49'],
        issueKinds: ['time_relay', 'empty_mixed', 'partial_subset'],
        severity: 6,
        confirmed: false,
        specs: [
          {
            spec: ['', '', '', '', '', ''], label: '<空>', isEmpty: true, rowCount: 64,
            weekStart: '2026W31', weekEnd: '2026W49', weekCount: 19, countries: ['SA'], sampleColors: ['Black'], avgPriceUsd: 800,
          },
          {
            spec: ['', '', '', '', '蓝牙', ''], label: '蓝牙', isEmpty: false, rowCount: 22,
            weekStart: '2026W23', weekEnd: '2026W30', weekCount: 8, countries: ['SA'], sampleColors: ['Black'], avgPriceUsd: 810,
          },
        ],
        recommendations: [
          {
            action: 'strip_dim',
            dim: '网络制式',
            label: '去掉漂移维度「网络制式」并接通走势（4→2）',
            targetCount: 2,
          },
        ],
      },
    ],
  };
});

afterEach(cleanup);

describe('ProductAdjudicationPanel · 国家×产品主视角快速清洗', () => {
  it('展示多轨走势与周×候选矩阵，支持一键整品锁定轨道并一次原子提交', async () => {
    const onMutated = vi.fn();
    render(
      <AntdApp>
        <ProductAdjudicationPanel
          filters={{}}
          onFiltersChange={() => {}}
          countries={[{ value: 'RU', label: 'R国' }]}
          canEdit
          reloadToken={0}
          onMutated={onMutated}
          onSwitchToWeekView={() => {}}
          onOpenSpecGovernance={() => {}}
        />
      </AntdApp>,
    );

    await screen.findByTestId('prod-adj-svg');
    expect(screen.getAllByTestId('prod-adj-item')).toHaveLength(1);
    expect(screen.getByTestId('prod-adj-matrix')).toBeTruthy();
    expect(screen.getByTestId('prod-adj-workbench').textContent).not.toMatch(/Honor\s+Honor/i);

    // 一键整品锁定 Black · DNS，W48 应切至 R-48-B
    fireEvent.click(screen.getByTestId('prod-adj-lock-track-0'));
    const w48BlackCell = document.querySelector('[data-testid="prod-adj-cell"][data-row-id="R-48-B"]');
    expect(w48BlackCell?.getAttribute('aria-pressed')).toBe('true');

    // 点击确认整品采信并切下一款
    fireEvent.click(screen.getByTestId('prod-adj-commit-btn'));
    await waitFor(() => expect(h.adoptPicksMock).toHaveBeenCalledTimes(1));
    expect(h.adoptPicksMock).toHaveBeenCalledWith(
      expect.arrayContaining([
        { groupId: 'G-W48', rowId: 'R-48-B' },
        { groupId: 'G-W49', rowId: 'R-49-B' },
      ]),
    );
    expect(await screen.findByTestId('prod-adj-undo-bar')).toBeTruthy();
    expect(onMutated).toHaveBeenCalled();
  });
  it('整品筛选支持完整国家代码并保留后续过滤入口', async () => {
    const onFiltersChange = vi.fn();
    render(
      <AntdApp>
        <ProductAdjudicationPanel
          filters={{}}
          onFiltersChange={onFiltersChange}
          countries={[{ value: 'RU', label: 'R国' }, { value: 'MY', label: '马来西亚' }]}
          canEdit
          reloadToken={0}
          onMutated={() => {}}
          onSwitchToWeekView={() => {}}
          onOpenSpecGovernance={() => {}}
        />
      </AntdApp>,
    );
    await screen.findByTestId('prod-adj-svg');
    const select = screen.getByRole('combobox', { name: '国家' });
    fireEvent.mouseDown(select);
    fireEvent.change(select, { target: { value: 'my' } });
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /马来西亚/ }));
    await waitFor(() => expect(onFiltersChange).toHaveBeenCalledWith({ 国家编码: 'MY', 平台: undefined }));
  });
});

describe('SpecGovernancePanel · 6 维规格碎片体检与无损治理', () => {
  it('识别沙特 Watch Ultra 3 时间接力与空规格混存，并触发推荐 strip_dim', async () => {
    const onMutated = vi.fn();
    render(
      <AntdApp>
        <SpecGovernancePanel
          defaultCc="SA"
          defaultIndustry="穿戴"
          countries={[{ value: 'SA', label: '沙特' }]}
          canEdit
          reloadToken={0}
          onMutated={onMutated}
        />
      </AntdApp>,
    );

    const card = await screen.findByTestId('spec-gov-card');
    expect(card.textContent).toContain('Watch Ultra 3');
    expect(card.textContent).toContain('时间接力漂移');
    expect(card.textContent).toContain('空规格混存');

    fireEvent.click(screen.getByTestId('spec-gov-rec-btn-0'));
    const confirmBtn = await screen.findByRole('button', { name: '确认执行' });
    fireEvent.click(confirmBtn);

    await waitFor(() =>
      expect(h.applySpecMock).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'strip_dim',
          industry: '穿戴',
          brand: 'APPLE',
          model: 'Watch Ultra 3',
          cc: 'SA',
          dim: '网络制式',
        }),
      ),
    );
    expect(onMutated).toHaveBeenCalled();
  });
  it('规格体检国家筛选支持完整国家代码', async () => {
    render(
      <AntdApp>
        <SpecGovernancePanel
          defaultCc="SA"
          defaultIndustry="穿戴"
          countries={[{ value: 'SA', label: '沙特' }, { value: 'MY', label: '马来西亚' }]}
          canEdit
          reloadToken={0}
          onMutated={() => {}}
        />
      </AntdApp>,
    );
    await screen.findByTestId('spec-governance-panel');
    const select = screen.getByRole('combobox', { name: '国家' });
    fireEvent.mouseDown(select);
    fireEvent.change(select, { target: { value: 'my' } });
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /马来西亚/ }));
    await waitFor(() => expect(h.specScanMock).toHaveBeenCalledWith(expect.objectContaining({ cc: 'MY' })));
  });
});

describe('EntityReconciliationCard · 增量导入 6 维规格变动与在售规格缺失预警', () => {
  it('展示 6 维规格漂移预警与在售旧规格消失预警', () => {
    const check: EntityCheckResult = {
      newCountries: [],
      similarProducts: [],
      newProducts: [],
      newPlatforms: [],
      newFullSpecs: [
        {
          industry: '穿戴',
          brand: 'APPLE',
          model: 'Watch Ultra 3',
          fullSpec: ['', '', '', '', '', ''],
          specLabel: '<空>',
          suspectedReason: '本批规格为空，而现有数据均为非空规格，疑似采集漏填网络制式或材质',
          isSuspectedDrift: true,
          existingFullSpecs: [{ spec: ['', '', '', '', '蓝牙', ''], label: '蓝牙' }],
          rowCount: 4,
          sampleLines: [12, 13],
        },
      ],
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
        totalRows: 4,
        newCountryCount: 0,
        newProductCount: 0,
        similarProductCount: 0,
        newFullSpecCount: 1,
        missingActiveSpecCount: 1,
        newPlatformCount: 0,
      },
    };

    render(
      <AntdApp>
        <EntityReconciliationCard entityCheck={check} />
      </AntdApp>,
    );

    expect(screen.getByTestId('entity-new-full-specs').textContent).toContain('Watch Ultra 3');
    expect(screen.getByTestId('entity-missing-active-specs').textContent).toContain('蓝牙');
  });
});
