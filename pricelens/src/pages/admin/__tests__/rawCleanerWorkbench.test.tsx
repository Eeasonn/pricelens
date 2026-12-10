// 独立全量表清洗工作台前端回归测试（RawCleanerWorkbenchPage.tsx）
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';

const h = vi.hoisted(() => ({
  role: 'admin' as 'admin' | 'operator' | 'viewer' | null,
  server: true,
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => h.server) };
});

vi.mock('../../../access/role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../access/role')>();
  return {
    ...actual,
    useRole: vi.fn(() => h.role),
    canRestoreBackups: vi.fn((r?: string | null) => (r ?? h.role) === 'admin'),
  };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    previewRawPriceFile: vi.fn(),
    queryRawCleanCompare: vi.fn(),
    downloadRawCleanXlsx: vi.fn(async (_file, _dec, kind) => `${kind}.xlsx`),
    downloadRawCleanAgentPack: vi.fn(async () => 'PriceAgent-Agent清洗任务包.zip'),
    parseRawCleanMappingFile: vi.fn(),
    applyRawPriceClean: vi.fn(),
    restoreBackup: vi.fn(async () => ({ restored: ['价格主表'], preRestoreBackupId: 'BK-PRE' })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
  };
});

import RawCleanerWorkbenchPage from '../RawCleanerWorkbenchPage';
import {
  applyRawPriceClean,
  downloadRawCleanAgentPack,
  downloadRawCleanXlsx,
  parseRawCleanMappingFile,
  previewRawPriceFile,
  queryRawCleanCompare,
  refreshPack,
  restoreBackup,
  type ImportResult,
  type RawCleanCompareRow,
  type RawCleanPreview,
} from '../../../data/adminApi';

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

const SAMPLE_ROWS: RawCleanCompareRow[] = [
  {
    line: 2,
    outcome: 'clean',
    action: 'new',
    before: {
      时间周期: '2026W49',
      采集日期: '2026/12/01',
      '国家/地区': '沙特',
      货币: 'SAR',
      汇率: '3.75',
      品类: 'Smartphone',
      品牌: 'huawei',
      型号: 'Pura 80',
      型号规格: '12+512GB 钛金属 曜石黑 5G',
      平台: 'Amazon',
      平台成交价: '3600',
    },
    after: {
      周: '2026W49',
      采集日期: '2026-12-01',
      国家编码: 'SA',
      国家名: '沙特',
      币种: 'SAR',
      '汇率(本币/美元)': '3.75',
      产业: '手机',
      品牌: 'HUAWEI',
      型号: 'Pura 80',
      配置1: '12+512GB',
      网络制式: '5G',
      材质: '钛金属',
      颜色: '曜石黑',
      平台: 'Amazon',
      平台成交价: '3600',
      '平台成交价(美元)': '960.00',
    },
    transforms: ['规格拆分', '型号统一', '国家映射', '美元折算'],
    issues: [],
  },
  {
    line: 4,
    outcome: 'error',
    action: 'error',
    before: {
      时间周期: '2026W49',
      采集日期: '2026/12/01',
      '国家/地区': '沙特',
      品牌: 'HUAWEI',
      型号: 'Mate 70',
      型号规格: '12+512GB',
      平台: 'NoSuchPlat',
      平台成交价: '4500',
    },
    after: {
      周: '2026W49',
      采集日期: '2026-12-01',
      国家编码: 'SA',
      国家名: '沙特',
      产业: '手机',
      品牌: 'HUAWEI',
      型号: 'Mate 70',
      配置1: '12+512GB',
      平台: 'NoSuchPlat',
      平台成交价: '4500',
      '平台成交价(美元)': '1200.00',
    },
    transforms: ['国家映射', '美元折算'],
    issues: ['平台「NoSuchPlat」不在现有平台名录'],
    suggestions: ['Amazon'],
  },
];

function makePreview(overrides?: Partial<RawCleanPreview>): RawCleanPreview {
  return {
    sheet: '全量数据',
    columns: ['行ID', '周', '国家编码', '品牌', '型号'],
    columnMapping: [
      { source: '型号规格\nModel Spec', target: '配置1 / 配置2 / 材质 / 颜色 / 网络制式' },
      { source: '国家/地区\nCountry/Region', target: '国家编码 / 国家名 / 区域' },
    ],
    totalRawRows: 2,
    cleanedCount: 2,
    reviewCount: 0,
    entityCheck: {
      newCountries: [],
      similarProducts: [],
      newProducts: [],
      newPlatforms: [],
      summary: { totalRows: 2, newCountryCount: 0, newProductCount: 0, similarProductCount: 0, newPlatformCount: 0 },
    },
    updateMode: 'incremental',
    weekBasis: 'crawl',
    duplicatePolicy: 'last',
    validationSummary: { update: 0, new: 1, unchanged: 0, error: 1 },
    validationErrors: [{ line: 4, rowId: '', status: 'error', reasons: ['平台「NoSuchPlat」不在现有平台名录'], suggestions: ['Amazon'], suggestFields: ['平台'] }],
    transformStats: { 规格拆分: 1, 型号统一: 1, 国家映射: 2, 美元折算: 2 },
    comparisonSummary: {
      totalRows: 2,
      cleanCount: 1,
      errorCount: 1,
      reviewCount: 0,
      duplicateDroppedCount: 0,
      transformedCount: 2,
    },
    comparisonSample: SAMPLE_ROWS,
    cleanedSample: [],
    reviewSample: [],
    cacheKey: 'abcdef1234567890abcdef12',
    timing: { parseSec: 0.4, cleanSec: 0.8, validateSec: 0.3, totalSec: 1.5 },
    ...overrides,
  };
}

function renderWorkbench(canEdit = true) {
  return render(
    <AntdApp>
      <RawCleanerWorkbenchPage canEdit={canEdit} />
    </AntdApp>,
  );
}

function uploadSampleFile(name = 'raw-full.xlsx') {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input).not.toBeNull();
  const f = new File(['dummy'], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  fireEvent.change(input!, { target: { files: [f] } });
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.role = 'admin';
  h.server = true;
});

afterEach(() => {
  cleanup();
});

describe('RawCleanerWorkbenchPage 独立全量表清洗工具', () => {
  it('静态模式与只读权限优雅降级，不渲染上传入口', () => {
    h.server = false;
    renderWorkbench(true);
    expect(screen.getByTestId('admin-static-notice')).toBeTruthy();
    expect(screen.queryByTestId('cleaner-wb-upload')).toBeNull();

    cleanup();
    h.server = true;
    renderWorkbench(false);
    expect(screen.getByText(/当前账号为只读权限/)).toBeTruthy();
    expect(screen.queryByTestId('cleaner-wb-upload')).toBeNull();
  });

  it('上传后展示阶段进度条、四格质检卡、变换统计与清洗前后对照，并支持后端过滤与无缓存样本回退', async () => {
    const previewData = makePreview();
    let resolvePreview!: (v: RawCleanPreview) => void;
    vi.mocked(previewRawPriceFile).mockImplementation((_f, _dec, opts) => {
      opts?.onProgress?.({
        jobId: 'job-1',
        kind: 'preview',
        status: 'running',
        stage: 'clean',
        progress: 0.45,
        message: '正在拆分规格与推算汇率…',
      });
      return new Promise<RawCleanPreview>((res) => {
        resolvePreview = res;
      });
    });
    vi.mocked(queryRawCleanCompare).mockImplementation(async ({ outcome, transform, q }) => {
      let items = SAMPLE_ROWS;
      if (outcome === 'error') items = items.filter((r) => r.outcome === 'error');
      if (transform) items = items.filter((r) => r.transforms.includes(transform));
      if (q) items = items.filter((r) => JSON.stringify(r).toLowerCase().includes(q.toLowerCase()));
      return {
        total: items.length,
        offset: 0,
        limit: 50,
        items,
        transformStats: previewData.transformStats!,
        comparisonSummary: previewData.comparisonSummary!,
      };
    });

    renderWorkbench(true);
    uploadSampleFile('full-w49.xlsx');
    expect(await screen.findByTestId('raw-job-progress')).toBeTruthy();
    resolvePreview(previewData);

    expect(await screen.findByTestId('cleaner-wb-summary')).toBeTruthy();
    expect(screen.getByTestId('cleaner-wb-card-clean').textContent).toContain('1 行');
    expect(screen.getByTestId('cleaner-wb-card-transformed').textContent).toContain('2 行');
    expect(screen.getByTestId('cleaner-wb-card-error').textContent).toContain('1 行');

    await waitFor(() => expect(screen.getByTestId('cleaner-wb-row-2')).toBeTruthy());
    expect(screen.getByTestId('cleaner-wb-row-4')).toBeTruthy();

    // 点击「校验未通过」质检卡触发 queryRawCleanCompare
    fireEvent.click(screen.getByTestId('cleaner-wb-card-error'));
    await waitFor(() =>
      expect(vi.mocked(queryRawCleanCompare)).toHaveBeenCalledWith(
        expect.objectContaining({ cacheKey: previewData.cacheKey, outcome: 'error' }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId('cleaner-wb-row-2')).toBeNull());
    expect(screen.getByTestId('cleaner-wb-row-4')).toBeTruthy();

    // 再点一次恢复全部，然后点击变换标签与搜索词
    fireEvent.click(screen.getByTestId('cleaner-wb-card-error'));
    fireEvent.click(screen.getByTestId('cleaner-wb-transform-规格拆分'));
    fireEvent.change(screen.getByTestId('cleaner-wb-search'), { target: { value: 'Pura 80' } });
    await waitFor(() =>
      expect(vi.mocked(queryRawCleanCompare)).toHaveBeenCalledWith(
        expect.objectContaining({ transform: '规格拆分', q: 'Pura 80' }),
      ),
    );
    expect(screen.getByTestId('cleaner-wb-row-2')).toBeTruthy();

    // 无 cacheKey 时回退使用 comparisonSample 本地过滤
    cleanup();
    vi.clearAllMocks();
    vi.mocked(previewRawPriceFile).mockResolvedValue(makePreview({ cacheKey: undefined }));
    renderWorkbench(true);
    uploadSampleFile('no-cache.xlsx');
    await waitFor(() => expect(screen.getByTestId('cleaner-wb-row-2')).toBeTruthy());
    expect(vi.mocked(queryRawCleanCompare)).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('cleaner-wb-card-error'));
    expect(screen.queryByTestId('cleaner-wb-row-2')).toBeNull();
    expect(screen.getByTestId('cleaner-wb-row-4')).toBeTruthy();
  });

  it('逐字段 Diff 默认仅显示变化字段并可切换全部字段；核验/跳过/整表替换护栏/写入与撤销闭环生效', async () => {
    vi.mocked(previewRawPriceFile).mockResolvedValue(makePreview());
    vi.mocked(queryRawCleanCompare).mockResolvedValue({
      total: SAMPLE_ROWS.length,
      offset: 0,
      limit: 50,
      items: SAMPLE_ROWS,
      transformStats: makePreview().transformStats!,
      comparisonSummary: makePreview().comparisonSummary!,
    });
    const applyRes: ImportResult = {
      summary: { new: 1, update: 0, unchanged: 0, error: 0 },
      results: [],
      backupId: 'BK-WB-001',
    };
    vi.mocked(applyRawPriceClean).mockResolvedValue(applyRes);

    renderWorkbench(true);
    uploadSampleFile('wb.xlsx');
    await waitFor(() => expect(screen.getByTestId('cleaner-wb-row-2')).toBeTruthy());

    // 展开第 2 行逐字段对比，默认只显示变化字段（例如 采集日期 不该无端淹没，变化字段含 型号规格拆分 / 品牌）
    fireEvent.click(screen.getByTestId('cleaner-wb-expand-2'));
    const panel = await screen.findByTestId('cleaner-wb-diff-panel');
    expect(within(panel).getByText('型号规格拆分')).toBeTruthy();
    expect(within(panel).queryByText('分期')).toBeNull();

    fireEvent.click(screen.getByTestId('cleaner-wb-diff-mode'));
    expect(within(panel).getByText('分期')).toBeTruthy();

    // 标记第 2 行核验通过，第 4 行跳过
    fireEvent.click(screen.getByTestId('cleaner-wb-verify-2'));
    expect(screen.getByTestId('cleaner-wb-verify-counter').textContent).toContain('已核验 1');

    fireEvent.click(screen.getByTestId('cleaner-wb-skip-4'));
    expect(screen.getByTestId('cleaner-wb-filter-skipped').textContent).toContain('1');

    // 导出标准表时透传 skipLines=[4]
    fireEvent.click(screen.getByTestId('cleaner-wb-export-cleaned'));
    await waitFor(() =>
      expect(vi.mocked(downloadRawCleanXlsx)).toHaveBeenCalledWith(
        expect.any(File),
        expect.objectContaining({ skipLines: [4] }),
        'cleaned',
        'xlsx',
      ),
    );

    // 切换整表替换：未勾选确认前禁用写入；勾选确认后允许写入
    fireEvent.click(screen.getByDisplayValue('replace'));
    const applyBtn = screen.getByTestId('cleaner-wb-apply') as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);

    const guardBox = await screen.findByTestId('cleaner-wb-replace-guard');
    const confirmCheckbox = within(guardBox).getByText(/我已核对「整表替换」/);
    fireEvent.click(confirmCheckbox);
    await waitFor(() => expect((screen.getByTestId('cleaner-wb-apply') as HTMLButtonElement).disabled).toBe(false));

    fireEvent.click(screen.getByTestId('cleaner-wb-apply'));
    await waitFor(() =>
      expect(vi.mocked(applyRawPriceClean)).toHaveBeenCalledWith(
        expect.any(File),
        expect.objectContaining({ skipLines: [4], updateMode: 'replace' }),
        expect.objectContaining({ mode: 'replace', updateMode: 'replace' }),
      ),
    );

    // 写入成功显示撤销按钮并触发 restoreBackup + refreshPack
    await waitFor(() => expect(screen.getByTestId('cleaner-wb-apply-done')).toBeTruthy());
    fireEvent.click(screen.getByTestId('cleaner-wb-undo'));
    await waitFor(() => expect(vi.mocked(restoreBackup)).toHaveBeenCalledWith('BK-WB-001'));
    await waitFor(() => expect(vi.mocked(refreshPack)).toHaveBeenCalled());
  });

  it('跨表维表体检渲染、导出 Agent 清洗包与导入确认映射表闭环', async () => {
    const richPreview = makePreview({
      specAnomalies: [
        {
          industry: '平板',
          brand: 'APPLE',
          rawModel: 'iPad Air M4',
          rawSpec: '11"/WeirdToken',
          parsedModel: "iPad Air M4 11'",
          config1: '',
          config2: '',
          net: 'WiFi',
          mat: '',
          color: 'WeirdToken',
          rowCount: 12,
          reasons: ['未提取出主配置(配置1)'],
          candidateModels: [],
        },
      ],
      dimensionAudit: {
        compatible: false,
        updateMode: 'replace',
        summary: {
          totalIssues: 2,
          missingModelsInTree: 1,
          missingConfigsInTree: 0,
          orphanModelsInTree: 0,
          brokenBenchmarks: 1,
          brokenDefaultPresentations: 0,
          brokenDefaultPlatforms: 0,
          missingWeeksInTime: 0,
          unmatchedSalesModels: 0,
          unconfiguredBrands: 0,
        },
        missingModelsInTree: [{ industry: '平板', brand: 'APPLE', model: 'iPad Air M5 11\'', rowCount: 5, countries: ['RU'] }],
        missingConfigsInTree: [],
        orphanModelsInTree: [],
        brokenBenchmarks: [{ country: 'RU', mainBrand: 'HUAWEI', mainModel: 'MatePad X', compBrand: 'APPLE', compModel: 'iPad X', reason: '竞品缺失' }],
        brokenDefaultPresentations: [],
        brokenDefaultPlatforms: [],
        missingWeeksInTime: [],
        unmatchedSalesModels: [],
        unconfiguredBrands: [],
      },
    });
    vi.mocked(previewRawPriceFile).mockResolvedValue(richPreview);
    vi.mocked(queryRawCleanCompare).mockResolvedValue({
      total: SAMPLE_ROWS.length,
      offset: 0,
      limit: 50,
      items: SAMPLE_ROWS,
      transformStats: richPreview.transformStats!,
      comparisonSummary: richPreview.comparisonSummary!,
    });
    vi.mocked(parseRawCleanMappingFile).mockResolvedValue({
      ok: true,
      modelMap: { '平板|APPLE|iPad Air M5': { brand: 'APPLE', model: "iPad Air M5 11'" } },
      specMap: { '平板|APPLE|iPad Air M4|11"/WeirdToken': { model: "iPad Air M4 11'", color: '-' } },
      seriesMap: { "平板|APPLE|iPad Air M5 11'": 'iPad Air' },
      confirmedNewProducts: ["平板|APPLE|iPad Air M5 11'"],
      rowCount: 2,
      appliedRows: 2,
      warnings: [],
    });

    renderWorkbench(true);
    uploadSampleFile('audit.xlsx');
    const auditSec = await screen.findByTestId('cleaner-wb-dim-audit');
    expect(within(auditSec).getByText(/维表差异 2 项/)).toBeTruthy();
    expect(within(auditSec).getByText(/规格疑难残余 1 组/)).toBeTruthy();
    expect(within(auditSec).getByText(/产品树缺失型号/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('cleaner-wb-export-agent'));
    await waitFor(() =>
      expect(vi.mocked(downloadRawCleanAgentPack)).toHaveBeenCalledWith(
        expect.any(File),
        expect.any(Object),
        richPreview.cacheKey,
      ),
    );

    const mappingInput = screen.getByTestId('cleaner-wb-mapping-input') as HTMLInputElement;
    const mappingFile = new File(['产业,品牌,原始型号\n'], 'confirm-mapping.csv', { type: 'text/csv' });
    fireEvent.change(mappingInput, { target: { files: [mappingFile] } });

    await waitFor(() => expect(vi.mocked(parseRawCleanMappingFile)).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(vi.mocked(previewRawPriceFile)).toHaveBeenLastCalledWith(
        expect.any(File),
        expect.objectContaining({
          specMap: { '平板|APPLE|iPad Air M4|11"/WeirdToken': { model: "iPad Air M4 11'", color: '-' } },
          modelMap: { '平板|APPLE|iPad Air M5': { brand: 'APPLE', model: "iPad Air M5 11'" } },
        }),
        expect.any(Object),
      ),
    );
  });

  it('批量差异处理仅本地暂存（0 次重复解析），支持逐条撤销、清空暂存及一键统一生效', async () => {
    const entityPreview = makePreview({
      uploadKey: 'upkey_batch_stage_01',
      entityCheck: {
        newCountries: [],
        newProducts: [],
        similarProducts: [
          {
            industry: '手机',
            brand: 'HUAWEI',
            rawModel: 'Mate X7 Special',
            rowCount: 12,
            sampleLines: [2],
            candidates: [{ brand: 'HUAWEI', model: 'Mate X7', marketingName: '', series: 'Mate', matchType: 'fuzzy', score: 0.9 }],
          },
          {
            industry: '平板',
            brand: 'APPLE',
            rawModel: 'iPad Air M5',
            rowCount: 8,
            sampleLines: [4],
            candidates: [{ brand: 'APPLE', model: "iPad Air M4 11'", marketingName: '', series: 'iPad Air', matchType: 'fuzzy', score: 0.85 }],
          },
        ],
        newPlatforms: [{ country: 'SA', platform: 'NoSuchPlat', rowCount: 4 }],
        summary: { totalRows: 24, newCountryCount: 0, newProductCount: 0, similarProductCount: 2, newPlatformCount: 1 },
      },
    });
    vi.mocked(previewRawPriceFile).mockResolvedValue(entityPreview);
    vi.mocked(queryRawCleanCompare).mockResolvedValue({
      total: SAMPLE_ROWS.length,
      offset: 0,
      limit: 50,
      items: SAMPLE_ROWS,
      transformStats: entityPreview.transformStats!,
      comparisonSummary: entityPreview.comparisonSummary!,
    });

    renderWorkbench(true);
    uploadSampleFile('batch-40mb.xlsx');
    await screen.findByTestId('entity-reconciliation-card');
    expect(vi.mocked(previewRawPriceFile)).toHaveBeenCalledTimes(1);

    // 连续处理 3 项差异：采用标准名 + 确认为全新产品 + 确认为新平台 — 全程 0 次重复调用 previewRawPriceFile
    const adoptBtns = screen.getAllByTestId('entity-adopt-similar');
    fireEvent.click(adoptBtns[0]);
    const confirmNewBtns = screen.getAllByTestId('entity-confirm-new-product');
    fireEvent.click(confirmNewBtns[1]);
    fireEvent.click(screen.getByTestId('entity-confirm-new-platform'));

    expect(vi.mocked(previewRawPriceFile)).toHaveBeenCalledTimes(1);
    const pendingBar = screen.getByTestId('cleaner-wb-pending-bar');
    expect(pendingBar.textContent).toContain('已暂存 3 项');

    // 撤销其中 1 项（采用标准名）→ 待生效降为 2 项
    fireEvent.click(screen.getAllByTestId('entity-undo-similar')[0]);
    expect(screen.getByTestId('cleaner-wb-pending-bar').textContent).toContain('已暂存 2 项');

    // 重新采信并点击「统一生效并重新清洗」→ 一次性携带全部 3 项调用 previewRawPriceFile（第 2 次）
    fireEvent.click(screen.getAllByTestId('entity-adopt-similar')[0]);
    fireEvent.click(screen.getByTestId('cleaner-wb-apply-pending'));

    await waitFor(() => expect(vi.mocked(previewRawPriceFile)).toHaveBeenCalledTimes(2));
    expect(vi.mocked(previewRawPriceFile)).toHaveBeenLastCalledWith(
      expect.any(File),
      expect.objectContaining({
        uploadKey: 'upkey_batch_stage_01',
        modelMap: { '手机|HUAWEI|Mate X7 Special': { brand: 'HUAWEI', model: 'Mate X7' } },
        confirmedNewProducts: expect.arrayContaining(['平板|APPLE|iPad Air M5']),
        confirmedNewPlatforms: expect.arrayContaining(['SA|NoSuchPlat']),
      }),
      expect.any(Object),
    );
    await waitFor(() => expect(screen.queryByTestId('cleaner-wb-pending-bar')).toBeNull());
  });
});
