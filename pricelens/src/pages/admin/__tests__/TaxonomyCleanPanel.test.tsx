// @vitest-environment jsdom
// 产品树清洗工作台 · 统一三级树（品牌 → 系列 → 型号明细）与表单一致性测试：
//  1) 移除割裂的「型号明细 | 系列整理」分段切换，统一为 品牌 → 系列（含未指定系列）→ 型号明细 三级交互树；
//  2) 品牌 / 系列 / 型号三态勾选级联联动，跨多系列勾选自动提示并支持一键「批量设 / 并系列」；
//  3) 系列节点行内直接「编辑 / 合并」（CanonicalSeriesSelect + 目标品牌 AutoComplete + 清空复选框）与「清空」（Popconfirm）；
//  4) 型号叶节点支持编辑（Item 5 必填/选填标识、品牌/上一代 AutoComplete）、级联删除（8 表预览）、批量合并与一键撤销；
//  5) 折叠/展开（单节点与「展开全部 / 收起全部」）及搜索 / 系列筛选自动展开命中分支；
//  6) 只读/静态模式守卫 + ProductTreePage 集成。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { TaxonomyGovernanceApplyResult, TaxonomyModelCatalogItem, TaxonomyScanResult } from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  serviceMode: true,
  scanRes: null as TaxonomyScanResult | null,
  fetchScanMock: vi.fn(),
  applyTaxonomyMock: vi.fn(),
  applySpecMock: vi.fn(),
  restoreBackupMock: vi.fn(),
  refreshPackMock: vi.fn(),
  fetchAllRowsMock: vi.fn(),
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: () => h.serviceMode };
});

vi.mock('../../../access/role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../access/role')>();
  return {
    ...actual,
    useRole: vi.fn(() => 'admin'),
    canEditConfig: vi.fn(() => true),
  };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchTaxonomySplitsScan: (...args: unknown[]) => h.fetchScanMock(...args),
    applyTaxonomyGovernance: (...args: unknown[]) => h.applyTaxonomyMock(...args),
    applySpecGovernance: (...args: unknown[]) => h.applySpecMock(...args),
    restoreBackup: (...args: unknown[]) => h.restoreBackupMock(...args),
    refreshPack: (...args: unknown[]) => h.refreshPackMock(...args),
    fetchAllRows: (...args: unknown[]) => h.fetchAllRowsMock(...args),
  };
});

import TaxonomyCleanPanel from '../TaxonomyCleanPanel';
import ProductTreePage from '../ProductTreePage';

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

function makeModel(overrides: Partial<TaxonomyModelCatalogItem>): TaxonomyModelCatalogItem {
  return {
    industry: '手机',
    brand: 'HONOR',
    series: 'Magic 系列',
    model: 'Magic V5',
    marketingName: '',
    prevGen: '',
    treeRows: 1,
    dashRows: 10,
    rawRows: 12,
    benchRows: 0,
    defaultRows: 0,
    linkRows: 0,
    salesRows: 0,
    taskRows: 0,
    countryCount: 1,
    countries: ['SA'],
    weekMin: '2026W45',
    weekMax: '2026W50',
    medianUsd: 1000,
    minUsd: 980,
    maxUsd: 1020,
    configs: [],
    ...overrides,
  };
}

function makeDefaultScan(): TaxonomyScanResult {
  return {
    tablesVersion: 'ver-tax-002',
    summary: {
      totalModels: 4,
      totalSeries: 3,
      unassignedSeriesModels: 1,
      seriesSuggestionCount: 0,
      modelSuggestionCount: 0,
      highConfidenceModelCount: 0,
    },
    seriesSuggestions: [],
    modelSuggestions: [],
    seriesCatalog: [
      {
        industry: '手机',
        brand: 'HONOR',
        series: 'Magic 系列',
        modelCount: 2,
        models: ['Magic V5', 'Magic V5 Fold'],
        rowCount: 3,
      },
      {
        industry: '手机',
        brand: 'HONOR',
        series: 'Magic V',
        modelCount: 1,
        models: ['Magic V6'],
        rowCount: 1,
      },
      {
        industry: 'IoT',
        brand: 'HUAWEI',
        series: '',
        modelCount: 1,
        models: ['X3 PRO'],
        rowCount: 1,
      },
    ],
    modelCatalog: [
      makeModel({
        industry: '手机',
        brand: 'HONOR',
        series: 'Magic 系列',
        model: 'Magic V5',
        marketingName: '荣耀 Magic V5',
        prevGen: 'Magic V3',
        treeRows: 2,
        dashRows: 42,
        rawRows: 60,
        benchRows: 4,
        defaultRows: 1,
        linkRows: 2,
        salesRows: 5,
        taskRows: 1,
        countryCount: 3,
        countries: ['AE', 'MY', 'SA'],
        weekMin: '2026W40',
        weekMax: '2026W50',
        medianUsd: 1450,
        minUsd: 1390,
        maxUsd: 1520,
        configs: [
          { spec: ['16+512GB', '', '', '', '', ''], label: '16+512GB', dashRows: 30, medianUsd: 1450 },
          { spec: ['16+1TB', '', '', '', '', ''], label: '16+1TB', dashRows: 12, medianUsd: 1620 },
        ],
      }),
      makeModel({
        industry: '手机',
        brand: 'HONOR',
        series: 'Magic 系列',
        model: 'Magic V5 Fold',
        treeRows: 1,
        dashRows: 3,
        rawRows: 4,
        benchRows: 1,
        defaultRows: 0,
        linkRows: 1,
        salesRows: 1,
        taskRows: 1,
        countryCount: 1,
        countries: ['SA'],
        weekMin: '2026W47',
        weekMax: '2026W48',
        medianUsd: 1480,
        minUsd: 1470,
        maxUsd: 1490,
        configs: [{ spec: ['16+512GB', '', '', '', '', ''], label: '16+512GB', dashRows: 3, medianUsd: 1480 }],
      }),
      makeModel({
        industry: '手机',
        brand: 'HONOR',
        series: 'Magic V',
        model: 'Magic V6',
        treeRows: 1,
        dashRows: 8,
        rawRows: 10,
        countryCount: 2,
        countries: ['AE', 'SA'],
        weekMin: '2026W48',
        weekMax: '2026W50',
        medianUsd: 1599,
        minUsd: 1550,
        maxUsd: 1640,
        configs: [{ spec: ['16+512GB', '', '', '', '', ''], label: '16+512GB', dashRows: 8, medianUsd: 1599 }],
      }),
      makeModel({
        industry: 'IoT',
        brand: 'HUAWEI',
        series: '',
        model: 'X3 PRO',
        treeRows: 1,
        dashRows: 15,
        rawRows: 18,
        linkRows: 1,
        countryCount: 4,
        countries: ['DE', 'ES', 'FR', 'SA'],
        weekMin: '2026W25',
        weekMax: '2026W50',
        medianUsd: 206,
        minUsd: 185,
        maxUsd: 230,
        configs: [],
      }),
    ],
    brands: ['HONOR', 'HUAWEI'],
    industries: ['手机', 'IoT'],
  };
}

function makeApplyOk(overrides: Partial<TaxonomyGovernanceApplyResult> = {}): TaxonomyGovernanceApplyResult {
  return {
    ok: true,
    backupId: 'bk-tax-20261214',
    tablesVersion: 'ver-tax-003',
    updatedTables: { 产品树: 2, 看板价格表: 3 },
    totalChangedRows: 5,
    published: true,
    message: '已完成产品树更新（影响 5 行）',
    ...overrides,
  };
}

beforeEach(() => {
  h.serviceMode = true;
  h.scanRes = makeDefaultScan();
  h.fetchScanMock.mockReset();
  h.fetchScanMock.mockImplementation(async (params?: { q?: string }) => {
    const base = h.scanRes!;
    const q = (params?.q ?? '').trim().toLowerCase();
    if (!q) return base;
    const filteredModels = (base.modelCatalog ?? []).filter((m) =>
      `${m.industry} ${m.brand} ${m.series || '未指定系列'} ${m.model} ${m.marketingName} ${m.prevGen}`
        .toLowerCase()
        .includes(q),
    );
    const filteredSeries = base.seriesCatalog.filter((s) =>
      `${s.industry} ${s.brand} ${s.series || '未指定系列'} ${s.models.join(' ')}`.toLowerCase().includes(q),
    );
    return {
      ...base,
      modelCatalog: filteredModels,
      seriesCatalog: filteredSeries,
      summary: {
        ...base.summary,
        totalModels: filteredModels.length,
        totalSeries: filteredSeries.length,
        unassignedSeriesModels: filteredModels.filter((m) => !m.series).length,
      },
    };
  });
  h.applyTaxonomyMock.mockReset();
  h.applyTaxonomyMock.mockImplementation(async () => makeApplyOk());
  h.applySpecMock.mockReset();
  h.restoreBackupMock.mockReset();
  h.restoreBackupMock.mockResolvedValue({ ok: true, restored: ['产品树'] });
  h.refreshPackMock.mockReset();
  h.refreshPackMock.mockResolvedValue({ ok: true, error: null });
  h.fetchAllRowsMock.mockReset();
  h.fetchAllRowsMock.mockResolvedValue({ total: 0, rows: [], columns: [] });
});

afterEach(() => {
  cleanup();
});

describe('TaxonomyCleanPanel · 统一三级树结构与折叠展开', () => {
  it('移除割裂的「型号明细 | 系列整理」页签，渲染 品牌 → 系列（含未指定系列）→ 型号明细 统一树', async () => {
    render(
      <AntdApp>
        <TaxonomyCleanPanel canEdit onMutated={vi.fn()} />
      </AntdApp>,
    );

    await screen.findByTestId('taxonomy-tree-table');
    expect(screen.queryByTestId('taxonomy-sub-tab')).toBeNull();

    // Level 0 品牌节点
    const honorBrand = screen.getByTestId('tree-brand-row-手机-HONOR');
    expect(honorBrand.textContent).toContain('2 个系列 · 3 款型号');
    expect(honorBrand.textContent).toContain('手机');

    const iotHuaweiBrand = screen.getByTestId('tree-brand-row-IoT-HUAWEI');
    expect(iotHuaweiBrand.textContent).toContain('0 个系列 · 1 款型号 · 1 款未指定');
    expect(iotHuaweiBrand.textContent).toContain('IoT');

    // Level 1 系列节点（含未指定系列）
    const magicSeries = screen.getByTestId('tree-series-row-手机-HONOR-Magic 系列');
    expect(magicSeries.textContent).toContain('Magic 系列');
    expect(magicSeries.textContent).toContain('2 款');
    expect(screen.getByTestId('tree-series-row-手机-HONOR-Magic V').textContent).toContain('1 款');

    const unassignedSeries = screen.getByTestId('tree-series-row-IoT-HUAWEI-');
    expect(unassignedSeries.textContent).toContain('未指定系列');
    expect(screen.queryByTestId('series-clear-btn-IoT-HUAWEI-')).toBeNull();

    // Level 2 型号明细叶节点
    const v5Row = screen.getByTestId('model-row-手机-HONOR-Magic V5');
    expect(v5Row.textContent).toContain('Magic V5');
    expect(v5Row.textContent).toContain('荣耀 Magic V5');
    expect(v5Row.textContent).toContain('16+512GB');
    expect(screen.getByTestId('model-row-IoT-HUAWEI-X3 PRO').textContent).toContain('X3 PRO');
  });

  it('支持单节点收起/展开以及顶栏「收起全部」「展开全部」', async () => {
    render(
      <AntdApp>
        <TaxonomyCleanPanel canEdit onMutated={vi.fn()} />
      </AntdApp>,
    );

    await screen.findByTestId('taxonomy-tree-table');

    // 收起单个系列 -> 隐藏其型号，保留其他系列
    fireEvent.click(screen.getByTestId('tree-series-toggle-手机-HONOR-Magic 系列'));
    expect(screen.queryByTestId('model-row-手机-HONOR-Magic V5')).toBeNull();
    expect(screen.getByTestId('model-row-手机-HONOR-Magic V6')).toBeTruthy();

    // 收起全部 -> 隐藏所有系列与型号，仅留品牌行
    fireEvent.click(screen.getByTestId('taxonomy-collapse-all-btn'));
    expect(screen.getByTestId('tree-brand-row-手机-HONOR')).toBeTruthy();
    expect(screen.queryByTestId('tree-series-row-手机-HONOR-Magic 系列')).toBeNull();
    expect(screen.queryByTestId('model-row-IoT-HUAWEI-X3 PRO')).toBeNull();

    // 展开全部 -> 全部三级节点重新出现
    fireEvent.click(screen.getByTestId('taxonomy-expand-all-btn'));
    expect(screen.getByTestId('tree-series-row-手机-HONOR-Magic 系列')).toBeTruthy();
    expect(screen.getByTestId('model-row-手机-HONOR-Magic V5')).toBeTruthy();
    expect(screen.getByTestId('model-row-IoT-HUAWEI-X3 PRO')).toBeTruthy();
  });

  it('多产业且型号超过 150 款时默认收起品牌，输入搜索关键词后自动展开命中的品牌与系列分支', async () => {
    const manyModels: TaxonomyModelCatalogItem[] = [];
    for (let i = 1; i <= 80; i += 1) {
      manyModels.push(
        makeModel({
          industry: '手机',
          brand: 'HONOR',
          series: 'Magic 系列',
          model: `Magic ${i}`,
        }),
      );
      manyModels.push(
        makeModel({
          industry: 'IoT',
          brand: 'HUAWEI',
          series: 'Router 系列',
          model: `AX${i}`,
        }),
      );
    }
    h.scanRes = {
      ...makeDefaultScan(),
      summary: {
        totalModels: manyModels.length,
        totalSeries: 2,
        unassignedSeriesModels: 0,
        seriesSuggestionCount: 0,
        modelSuggestionCount: 0,
        highConfidenceModelCount: 0,
      },
      seriesCatalog: [
        {
          industry: '手机',
          brand: 'HONOR',
          series: 'Magic 系列',
          modelCount: 80,
          models: manyModels.filter((m) => m.brand === 'HONOR').map((m) => m.model),
          rowCount: 80,
        },
        {
          industry: 'IoT',
          brand: 'HUAWEI',
          series: 'Router 系列',
          modelCount: 80,
          models: manyModels.filter((m) => m.brand === 'HUAWEI').map((m) => m.model),
          rowCount: 80,
        },
      ],
      modelCatalog: manyModels,
    };

    render(
      <AntdApp>
        <TaxonomyCleanPanel canEdit onMutated={vi.fn()} />
      </AntdApp>,
    );

    await screen.findByTestId('tree-brand-row-手机-HONOR');
    // 超过 150 款且多产业：默认收起品牌
    expect(screen.queryByTestId('tree-series-row-手机-HONOR-Magic 系列')).toBeNull();

    // 输入搜索词后自动展开命中的品牌与系列分支
    fireEvent.change(screen.getByTestId('taxonomy-search-input'), { target: { value: 'Magic 77' } });
    await screen.findByTestId('model-row-手机-HONOR-Magic 77');
    expect(screen.getByTestId('tree-series-row-手机-HONOR-Magic 系列')).toBeTruthy();
  });
});

describe('TaxonomyCleanPanel · 三态勾选联动、系列行内治理与型号编辑删并', () => {
  it('品牌与系列三态复选框级联联动：勾选跨 2 个系列时提示可直接合并并支持「批量设 / 并系列」', async () => {
    render(
      <AntdApp>
        <TaxonomyCleanPanel canEdit onMutated={vi.fn()} />
      </AntdApp>,
    );

    await screen.findByTestId('taxonomy-tree-table');

    // 先仅勾选 Magic V5 -> Magic 系列 & HONOR 品牌均进入半选态
    fireEvent.click(screen.getByTestId('model-check-HONOR-Magic V5'));
    const seriesCbWrap = screen.getByTestId('series-check-手机-HONOR-Magic 系列').closest('.ant-checkbox');
    const brandCbWrap = screen.getByTestId('brand-check-手机-HONOR').closest('.ant-checkbox');
    expect(seriesCbWrap?.className).toContain('ant-checkbox-indeterminate');
    expect(brandCbWrap?.className).toContain('ant-checkbox-indeterminate');

    // 再点击品牌勾选框 -> 选中 HONOR 下全部 3 款型号（跨 Magic 系列 & Magic V 两个系列）
    fireEvent.click(screen.getByTestId('brand-check-手机-HONOR'));
    const batchBar = await screen.findByTestId('model-batch-bar');
    expect(batchBar.textContent).toContain('已勾选 3 款型号');
    expect(screen.getByTestId('model-batch-series-merge-hint').textContent).toContain(
      '含 2 个系列，点「批量设/并系列」可直接合并',
    );

    // 点「批量设 / 并系列」弹出批量设系列弹窗，校验 Item 5 必填标签并提交 batch_set_series
    fireEvent.click(screen.getByTestId('model-batch-set-series-btn'));
    const modal = await screen.findByTestId('batch-series-modal');
    expect(modal.textContent).toContain('目标系列 *（可选已有系列合并或输入新名）');
    const targetInput = within(modal).getByTestId('batch-series-input') as HTMLInputElement;
    // 默认预填型号数最多的系列 Magic 系列
    expect(targetInput.value).toBe('Magic 系列');
    fireEvent.click(screen.getByRole('button', { name: '确认应用' }));

    await waitFor(() => expect(h.applyTaxonomyMock).toHaveBeenCalledTimes(1));
    expect(h.applyTaxonomyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'batch_set_series',
        targetSeries: 'Magic 系列',
        models: expect.arrayContaining([
          { industry: '手机', brand: 'HONOR', model: 'Magic V5' },
          { industry: '手机', brand: 'HONOR', model: 'Magic V5 Fold' },
          { industry: '手机', brand: 'HONOR', model: 'Magic V6' },
        ]),
      }),
    );
  });

  it('系列节点行内直接「编辑 / 合并」与「清空」', async () => {
    render(
      <AntdApp>
        <TaxonomyCleanPanel canEdit onMutated={vi.fn()} />
      </AntdApp>,
    );

    await screen.findByTestId('taxonomy-tree-table');

    // 1) 行内点击 Magic V 的「编辑 / 合并」并入 Magic 系列
    fireEvent.click(screen.getByTestId('series-edit-btn-手机-HONOR-Magic V'));
    const modal = await screen.findByTestId('series-edit-modal');
    expect(modal.textContent).toContain('目标品牌 *');
    expect(modal.textContent).toContain('目标系列 *（可选已有系列合并或输入新名）');
    expect(modal.textContent).toContain('清空为「不指定系列」');

    fireEvent.change(within(modal).getByTestId('series-edit-target-input'), {
      target: { value: 'Magic 系列' },
    });
    expect(modal.textContent).toContain('目标系列「Magic 系列」已存在，保存后将合并至该系列');

    fireEvent.click(screen.getByRole('button', { name: '确认应用' }));
    await waitFor(() => expect(h.applyTaxonomyMock).toHaveBeenCalledTimes(1));
    expect(h.applyTaxonomyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'merge_series',
        industry: '手机',
        brand: 'HONOR',
        sourceSeries: ['Magic V'],
        targetBrand: 'HONOR',
        targetSeries: 'Magic 系列',
      }),
    );

    // 2) 行内点击 Magic 系列 的「清空」Popconfirm
    h.applyTaxonomyMock.mockClear();
    fireEvent.click(screen.getByTestId('series-clear-btn-手机-HONOR-Magic 系列'));
    const confirmBtn = await screen.findByRole('button', { name: '确认清空' });
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(h.applyTaxonomyMock).toHaveBeenCalledTimes(1));
    expect(h.applyTaxonomyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'merge_series',
        industry: '手机',
        brand: 'HONOR',
        sourceSeries: ['Magic 系列'],
        targetSeries: '',
        clearSeries: true,
      }),
    );
  });

  it('编辑单款型号：展示 Item 5 必填/选填标识，清空系列并修改传播名/上一代后提交 edit_model 并支持撤销', async () => {
    const onMutated = vi.fn();
    render(
      <AntdApp>
        <TaxonomyCleanPanel canEdit onMutated={onMutated} />
      </AntdApp>,
    );

    await screen.findByTestId('taxonomy-tree-table');
    fireEvent.click(screen.getByTestId('model-edit-btn-HONOR-Magic V5'));
    const modal = await screen.findByTestId('model-edit-modal');

    // Item 5 字段标签一致性校验
    expect(modal.textContent).toContain('目标品牌 *');
    expect(modal.textContent).toContain('目标型号 *');
    expect(modal.textContent).toContain('所属系列（选填，留空 = 不指定系列）');
    expect(modal.textContent).toContain('传播名（选填）');
    expect(modal.textContent).toContain('上一代产品（选填）');

    // 点击「清空（不指定系列）」、修改传播名与上一代产品
    fireEvent.click(within(modal).getByTestId('edit-model-clear-series-btn'));
    fireEvent.change(within(modal).getByTestId('edit-model-marketing-input'), {
      target: { value: 'Honor Magic V5 Global' },
    });
    fireEvent.change(within(modal).getByTestId('edit-model-prevgen-input'), {
      target: { value: 'Magic V6' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => expect(h.applyTaxonomyMock).toHaveBeenCalledTimes(1));
    expect(h.applyTaxonomyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'edit_model',
        industry: '手机',
        brand: 'HONOR',
        model: 'Magic V5',
        targetBrand: 'HONOR',
        targetModel: 'Magic V5',
        targetSeries: '',
        marketingName: 'Honor Magic V5 Global',
        prevGen: 'Magic V6',
        expectedVersion: 'ver-tax-002',
      }),
    );

    // 撤销横幅出现并能一键 restoreBackup
    await screen.findByTestId('taxonomy-undo-banner');
    fireEvent.click(screen.getByTestId('taxonomy-undo-btn'));
    await waitFor(() => expect(h.restoreBackupMock).toHaveBeenCalledWith('bk-tax-20261214'));
    expect(onMutated).toHaveBeenCalled();
  });

  it('删除单款型号：弹窗展示精确 8 表预计清理行数并调用 delete_models', async () => {
    render(
      <AntdApp>
        <TaxonomyCleanPanel canEdit onMutated={vi.fn()} />
      </AntdApp>,
    );

    await screen.findByTestId('taxonomy-tree-table');
    fireEvent.click(screen.getByTestId('model-delete-btn-HONOR-Magic V5 Fold'));
    const modal = await screen.findByTestId('model-delete-modal');
    expect(modal.textContent).toContain('Magic V5 Fold');
    expect(modal.textContent).toContain('产品树 1');
    expect(modal.textContent).toContain('看板价格表 3');
    expect(modal.textContent).toContain('补采任务 1');

    fireEvent.click(screen.getByRole('button', { name: '确认级联删除（可撤销）' }));
    await waitFor(() => expect(h.applyTaxonomyMock).toHaveBeenCalledTimes(1));
    expect(h.applyTaxonomyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'delete_models',
        models: [{ industry: '手机', brand: 'HONOR', model: 'Magic V5 Fold' }],
      }),
    );
  });

  it('勾选系列复选框后支持「合并所选型号」（merge_models）', async () => {
    render(
      <AntdApp>
        <TaxonomyCleanPanel canEdit onMutated={vi.fn()} />
      </AntdApp>,
    );

    await screen.findByTestId('taxonomy-tree-table');
    // 直接勾选系列「Magic 系列」一次性选中其下 2 款型号
    fireEvent.click(screen.getByTestId('series-check-手机-HONOR-Magic 系列'));

    await screen.findByTestId('model-batch-bar');
    fireEvent.click(screen.getByTestId('model-batch-merge-btn'));
    await screen.findByTestId('merge-models-modal');
    fireEvent.click(screen.getByRole('button', { name: '确认合并（同步 8 表）' }));

    await waitFor(() => expect(h.applyTaxonomyMock).toHaveBeenCalledTimes(1));
    expect(h.applyTaxonomyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'merge_models',
        industry: '手机',
        brand: 'HONOR',
        sourceModel: 'Magic V5 Fold',
        targetBrand: 'HONOR',
        targetModel: 'Magic V5',
      }),
    );
  });
});

describe('TaxonomyCleanPanel · 权限守卫与 ProductTreePage 集成', () => {
  it('只读权限禁用树节点勾选框、系列与型号编辑/删除按钮，静态模式展示静态提示', async () => {
    const { unmount } = render(
      <AntdApp>
        <TaxonomyCleanPanel canEdit={false} onMutated={vi.fn()} />
      </AntdApp>,
    );
    await screen.findByTestId('taxonomy-tree-table');
    expect((screen.getByTestId('series-edit-btn-手机-HONOR-Magic 系列') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('series-clear-btn-手机-HONOR-Magic 系列') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('model-edit-btn-HONOR-Magic V5') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('model-delete-btn-HONOR-Magic V5') as HTMLButtonElement).disabled).toBe(true);
    unmount();

    h.serviceMode = false;
    render(
      <AntdApp>
        <TaxonomyCleanPanel canEdit onMutated={vi.fn()} />
      </AntdApp>,
    );
    expect(document.body.textContent).toContain('静态');
  });

  it('ProductTreePage 切到「产品树清洗」视角加载统一三级树工作台', async () => {
    render(
      <AntdApp>
        <ProductTreePage />
      </AntdApp>,
    );

    const viewSwitch = await screen.findByTestId('coverage-view-mode');
    fireEvent.click(within(viewSwitch).getByText('产品树清洗'));
    await screen.findByTestId('taxonomy-clean-panel');
    await screen.findByTestId('taxonomy-tree-table');
  });
});
