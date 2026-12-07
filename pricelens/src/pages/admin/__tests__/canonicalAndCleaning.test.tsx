// @vitest-environment jsdom
// Batch 4：智能实体核对（标准名 / 传播名 / 国家受控组件）+ 原始「全量表」识别与切换清洗单元测试
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { ImportResult, RawCleanPreview } from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  importImpl: vi.fn(),
  previewRawImpl: vi.fn(),
  applyRawImpl: vi.fn(),
  downloadRawImpl: vi.fn(),
}));

vi.mock('../../../data/serviceMode', async (orig) => ({
  ...(await orig<typeof import('../../../data/serviceMode')>()),
  isServiceMode: () => true,
}));

vi.mock('../../../access/role', async (orig) => ({
  ...(await orig<typeof import('../../../access/role')>()),
  useRole: () => 'admin',
  canRestoreBackups: () => true,
}));

vi.mock('../../../data/adminApi', async (orig) => {
  const actual = await orig<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    importFile: (...args: unknown[]) => h.importImpl(...args),
    previewRawPriceFile: (...args: unknown[]) => h.previewRawImpl(...args),
    applyRawPriceClean: (...args: unknown[]) => h.applyRawImpl(...args),
    downloadRawCleanXlsx: (...args: unknown[]) => h.downloadRawImpl(...args),
    queryTable: vi.fn(async () => ({ total: 5, rows: [], columns: [] })),
    fetchAllRows: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
  };
});

import { dimProduct } from '../../../data';
import { INDUSTRY_LABELS } from '../../../dataModel/scope';
import { AdminApiError } from '../../../data/adminApi';
import {
  CanonicalModelSelect,
  canonicalCountryOptions,
  findSimilarModels,
  isGenerationSiblingModel,
  normalizeBrandAlias,
  normalizeEntityKey,
  stripBrandPrefix,
} from '../CanonicalFieldControls';
import { EntityReconciliationCard } from '../EntityReconciliationCard';
import { ImportPanel } from '../ImportExportPage';
import { RawPriceCleanerPanel } from '../RawCleanerPanel';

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

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

const pickSampleWithMarketing = () =>
  dimProduct.find((p) => (p.marketing_name ?? '').trim() && p.marketing_name !== p.model_name) ??
  dimProduct.find((p) => p.model_name.includes(' '));

describe('Batch 4 · CanonicalFieldControls 通用实体匹配', () => {
  it('normalizeEntityKey：Fold 空白 / 标点 / 大小写且保留 + 差异', () => {
    expect(normalizeEntityKey('Galaxy S25+')).toBe('galaxys25+');
    expect(normalizeEntityKey('Galaxy S25')).toBe('galaxys25');
    expect(normalizeEntityKey('Pura  90s (Pro)')).toBe('pura90spro');
  });

  it('findSimilarModels：同时识别 型号变体 与 传播名 写法', () => {
    const sample = pickSampleWithMarketing();
    expect(sample).toBeTruthy();
    const indLabel = INDUSTRY_LABELS[sample!.industry] ?? sample!.industry;

    // 1. 仅改变大小写与空白的写法
    const spaced = sample!.model_name.toLowerCase().replace(/\s+/g, '  ');
    if (spaced !== sample!.model_name) {
      const hitsNk = findSimilarModels(spaced, { industry: indLabel, brand: sample!.brand });
      expect(hitsNk[0]?.option.model).toBe(sample!.model_name);
    }

    // 2. 传入已有 传播名 而不是标准 型号
    if ((sample!.marketing_name ?? '').trim()) {
      const hitsMkt = findSimilarModels(sample!.marketing_name!, { industry: indLabel, brand: sample!.brand });
      expect(hitsMkt[0]?.matchType).toBe('marketing_name');
      expect(hitsMkt[0]?.option.model).toBe(sample!.model_name);
    }

    // 3. 精准写入标准型号本身时不应报疑似同款重复
    expect(findSimilarModels(sample!.model_name, { industry: indLabel, brand: sample!.brand })).toEqual([]);
  });

  it('CanonicalModelSelect：输入相似词展示提醒并一键采用已有标准名', () => {
    const sample = pickSampleWithMarketing();
    expect(sample).toBeTruthy();
    const indLabel = INDUSTRY_LABELS[sample!.industry] ?? sample!.industry;
    const onChange = vi.fn();
    const onAdopt = vi.fn();
    const variantInput = (sample!.marketing_name ?? '').trim() || sample!.model_name.toLowerCase();

    render(
      <AntdApp>
        <CanonicalModelSelect
          value={variantInput}
          onChange={onChange}
          onAdopt={onAdopt}
          industry={indLabel}
          brand={sample!.brand}
        />
      </AntdApp>,
    );

    const hint = screen.getByTestId('canonical-model-hint');
    expect(hint.textContent).toContain(sample!.model_name);
    expect(hint.style.flexDirection).toBe('column');
    const adoptBtn = screen.getByTestId('canonical-adopt-model');
    expect(adoptBtn.style.color).toBe('rgb(0, 83, 194)');
    fireEvent.click(adoptBtn);
    expect(onAdopt).toHaveBeenCalledWith(expect.objectContaining({ model: sample!.model_name }));
  });

  it('canonicalCountryOptions：从 dimRegion 动态加载含中文名/编码/币种选项', () => {
    const opts = canonicalCountryOptions();
    expect(opts.length).toBeGreaterThan(0);
    expect(opts[0].label).toContain(opts[0].value);
  });

  it('品牌别名归一、前缀剥离、词序调换、跨品牌相近与相邻代际守卫', () => {
    expect(normalizeBrandAlias('华为')).toBe('HUAWEI');
    expect(normalizeBrandAlias('xiaomi')).toBe('XIAOMI');
    expect(stripBrandPrefix('HUAWEI Pura 90', 'HUAWEI')).toBe('Pura 90');
    expect(stripBrandPrefix('华为 Pura 90', '华为')).toBe('Pura 90');

    expect(isGenerationSiblingModel('Pura 70', 'Pura 80')).toBe(true);
    expect(isGenerationSiblingModel('iPhone 17', 'iPhone 18')).toBe(true);
    expect(isGenerationSiblingModel('Watch GT 6', 'Watch GT 7')).toBe(true);
    expect(isGenerationSiblingModel('Galaxy S25', 'Galaxy S25+')).toBe(false);

    const customTree = [
      { 产业: '手机', 品牌: 'APPLE', 型号: 'iPhone 16 Pro Max', 系列: 'iPhone', 传播名: '', 是否我司: '否' },
      { 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 80', 系列: 'Pura', 传播名: '', 是否我司: '是' },
      { 产业: '平板', 品牌: 'HUAWEI', 型号: "MatePad 11.5'", 系列: 'MatePad', 传播名: '', 是否我司: '是' },
    ];
    // 词序调换
    const reordered = findSimilarModels('iPhone Pro Max 16', { industry: '手机', brand: '苹果', treeRows: customTree });
    expect(reordered[0]?.option.model).toBe('iPhone 16 Pro Max');
    expect(reordered[0]?.score).toBeGreaterThanOrEqual(0.85);

    // 符号差异
    const quoteHits = findSimilarModels('MatePad 11.5"', { industry: '平板', brand: '华为', treeRows: customTree });
    expect(quoteHits[0]?.option.model).toBe("MatePad 11.5'");
    expect(quoteHits[0]?.matchType).toBe('exact_nk');

    // 同产业跨品牌（score >= 0.85）
    const crossHits = findSimilarModels('iPhone 16 Pro Max', { industry: '手机', brand: 'HUAWEI', treeRows: customTree });
    expect(crossHits.some((h) => h.option.brand === 'APPLE' && h.isCrossBrand)).toBe(true);

    // 相邻代际守卫（UI 不直接推荐覆盖）
    render(
      <AntdApp>
        <CanonicalModelSelect
          value="Pura 70"
          onChange={vi.fn()}
          industry="手机"
          brand="HUAWEI"
          treeRows={customTree}
        />
      </AntdApp>,
    );
    const hint = screen.getByTestId('canonical-model-hint');
    expect(hint.textContent).toContain('可能为相邻代际新品（非误拼）');
    expect(screen.queryByTestId('canonical-adopt-model')).toBeNull();
  });
});

describe('Batch 4 · ImportPanel 实体核对与原始全量表自动接力', () => {
  const uploadDummy = (name = 'raw.xlsx') => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const f = new File(['dummy'], name, { type: 'application/octet-stream' });
    fireEvent.change(input, { target: { files: [f] } });
  };

  it('标准试运行返回 entityCheck：展示疑似同款并支持一键改写标准型号重跑校验', async () => {
    const dryWithEntity: ImportResult = {
      dryRun: true,
      backupId: null,
      summary: { update: 0, new: 1, unchanged: 0, error: 1 },
      results: [{ line: 2, rowId: '', status: 'error', reasons: ['型号未在产品树定义'], suggestions: [] }],
      columns: ['产业', '品牌', '型号', '平台成交价'],
      parsedRows: [{ line: 2, row: { 产业: '手机', 品牌: 'BRAND_A', 型号: 'Variant Name', 平台成交价: '999' } }],
      entityCheck: {
        newCountries: [{ code: 'NC', rawName: '未知新国', currency: 'USD', rowCount: 1, sampleLines: [2], suggestions: [] }],
        newProducts: [{ industry: '手机', brand: 'BRAND_B', model: 'BrandNewX', rowCount: 1, sampleLines: [3] }],
        similarProducts: [
          {
            industry: '手机',
            brand: 'BRAND_A',
            rawModel: 'Variant Name',
            rowCount: 1,
            sampleLines: [2],
            candidates: [{ brand: 'BRAND_A', model: 'CanonModel', marketingName: 'Canon Mkt', series: 'Canon', matchType: 'marketing_name', score: 0.98 }],
          },
        ],
        newPlatforms: [],
        summary: { totalRows: 1, newCountryCount: 1, newProductCount: 1, similarProductCount: 1, newPlatformCount: 0 },
      },
    };
    const afterAdopt: ImportResult = {
      dryRun: true,
      backupId: null,
      summary: { update: 0, new: 1, unchanged: 0, error: 0 },
      results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
      columns: ['产业', '品牌', '型号', '平台成交价'],
      parsedRows: [{ line: 2, row: { 产业: '手机', 品牌: 'BRAND_A', 型号: 'CanonModel', 平台成交价: '999' } }],
    };

    h.importImpl.mockResolvedValueOnce(dryWithEntity).mockResolvedValueOnce(afterAdopt);

    render(
      <AntdApp>
        <ImportPanel tables={['价格主表']} defaultTable="价格主表" canEdit />
      </AntdApp>,
    );

    uploadDummy('std.csv');
    const card = await screen.findByTestId('entity-reconciliation-card');
    expect(within(card).getByText(/新增国家 1/)).toBeTruthy();
    expect(within(card).getByText(/新增产品 1/)).toBeTruthy();
    expect(within(card).getByText(/疑似同款异名 1/)).toBeTruthy();

    fireEvent.click(within(card).getByTestId('entity-adopt-similar'));
    await waitFor(() => expect(h.importImpl).toHaveBeenCalledTimes(2));
    // 重交后的 csv 内容已经替换成 CanonModel
    const secondBlob = h.importImpl.mock.calls[1][1] as Blob;
    expect(await secondBlob.text()).toContain('CanonModel');
  });

  it('上传公司原始全量表触发 raw_full_table_detected，一键切换智能清洗面板', async () => {
    h.importImpl.mockRejectedValueOnce(
      new AdminApiError(
        400,
        '检测到原始「全量表」格式，请切换至智能清洗',
        [],
        null,
        'raw_full_table_detected',
        undefined,
        { sheet: '全量数据', matchedColumns: ['时间周期', '型号规格'] },
      ),
    );
    const preview: RawCleanPreview = {
      sheet: '全量数据',
      columns: ['行ID', '周', '型号'],
      columnMapping: [{ source: '型号规格', target: '配置1 / 颜色' }],
      totalRawRows: 4,
      cleanedCount: 3,
      reviewCount: 1,
      updateMode: 'incremental',
      incrementalSummary: {
        totalCleaned: 3,
        insertedNew: 2,
        updatedExisting: 1,
        unchangedExisting: 0,
        skippedExisting: 0,
        duplicateInFile: 0,
        weekAlignedCount: 2,
      },
      savedAliasesApplied: 1,
      entityCheck: {
        newCountries: [],
        newProducts: [{ industry: '手机', brand: 'B1', model: 'NewRaw1', rowCount: 1, sampleLines: [2] }],
        similarProducts: [],
        newPlatforms: [],
        summary: { totalRows: 3, newCountryCount: 0, newProductCount: 1, similarProductCount: 0, newPlatformCount: 0 },
      },
      validationSummary: { update: 0, new: 3, unchanged: 0, error: 0 },
      validationErrors: [],
      cleanedSample: [],
      reviewSample: [{ 原始行号: '5', 待确认原因: '平台成交价非正数', '国家/地区': '某国', 品牌: 'B1', 型号: 'M1', 型号规格: 'bad', 平台成交价: '-1' }],
    };
    h.previewRawImpl.mockResolvedValueOnce(preview);

    render(
      <AntdApp>
        <ImportPanel tables={['价格主表']} defaultTable="价格主表" canEdit />
      </AntdApp>,
    );

    uploadDummy('全量表.xlsx');
    const handoff = await screen.findByTestId('raw-handoff-alert');
    expect(handoff.textContent).toContain('全量数据');

    fireEvent.click(screen.getByTestId('switch-to-raw-cleaner'));
    const panel = await screen.findByTestId('raw-cleaner-panel');
    expect(panel.textContent).toContain('已转标准行 3');
    expect(panel.textContent).toContain('待人工确认 1');
    // 原始清洗流现提供交互式更新模式分段器（增量更新 / 仅追加新行 / 整表替换），不再锁死为静态「按行更新」标签
    expect(screen.queryByText('按行更新')).toBeNull();
    const seg = screen.getByTestId('raw-update-mode');
    expect(seg.textContent).toContain('增量更新（推荐）');
    expect(seg.textContent).toContain('仅追加新行');
    expect(seg.textContent).toContain('整表替换');
    expect(h.previewRawImpl).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('raw-download-cleaned')).toBeTruthy();
    expect(screen.getByTestId('raw-download-review')).toBeTruthy();
    expect(screen.getByTestId('raw-apply-clean')).toBeTruthy();
  });

  it('RawPriceCleanerPanel：使用 flex + minWidth:0 与横向滚动包裹层防止弹层撑宽', () => {
    const preview: RawCleanPreview = {
      sheet: '全量数据',
      columns: ['行ID', '周', '型号'],
      columnMapping: [{ source: '型号规格', target: '配置1 / 颜色' }],
      totalRawRows: 2,
      cleanedCount: 1,
      reviewCount: 1,
      entityCheck: {
        newCountries: [{ code: 'ZZ', rawName: 'ZZ', currency: 'ZZD', rowCount: 1, sampleLines: [2], suggestions: [] }],
        newProducts: [],
        similarProducts: [
          {
            industry: 'IoT',
            brand: 'B1',
            rawModel: 'Var1',
            rowCount: 1,
            sampleLines: [2],
            candidates: [{ brand: 'B1', model: 'Std1', marketingName: '', series: 'S', matchType: 'exact_nk', score: 1 }],
          },
        ],
        newPlatforms: [],
        summary: { totalRows: 2, newCountryCount: 1, newProductCount: 0, similarProductCount: 1, newPlatformCount: 0 },
      },
      validationSummary: { update: 0, new: 1, unchanged: 0, error: 2 },
      validationErrors: [
        { line: 2, rowId: '', status: 'error', reasons: ['原因A'], suggestions: [] },
        { line: 3, rowId: '', status: 'error', reasons: ['原因B'], suggestions: [] },
      ],
      cleanedSample: [],
      reviewSample: [{ 原始行号: '5', 待确认原因: '未识别国家/地区「ZZ」', '国家/地区': 'ZZ', 品牌: 'B1', 型号: 'Var1', 型号规格: 'WiFi', 平台成交价: '120' }],
    };

    render(
      <AntdApp>
        <RawPriceCleanerPanel
          preview={preview}
          decisions={{}}
          busy={false}
          canEdit
          onUpdateDecisions={vi.fn()}
          onExport={vi.fn()}
          onCommit={vi.fn()}
        />
      </AntdApp>,
    );

    const panel = screen.getByTestId('raw-cleaner-panel');
    expect(panel.style.display).toBe('flex');
    expect(panel.style.minWidth).toBe('0px');
    expect(panel.style.maxWidth).toBe('100%');
    expect(panel.textContent).toContain('第 2 行：原因A');
    expect(panel.textContent).toContain('第 3 行：原因B');

    const card = screen.getByTestId('entity-reconciliation-card');
    expect(card.style.display).toBe('flex');
    expect(card.style.minWidth).toBe('0px');

    const tableWrap = screen.getByTestId('raw-review-table-wrap');
    expect(tableWrap.style.minWidth).toBe('0px');
    expect(tableWrap.style.overflowX).toBe('auto');
    expect(tableWrap.querySelector('table')?.style.tableLayout).toBe('fixed');
    expect(tableWrap.querySelectorAll('.tnum').length).toBeGreaterThanOrEqual(2);
  });

  it('EntityReconciliationCard：展示前 3 候选、确认为全新产品与系列、显式新增平台列表及声明新国家', () => {
    const onAdoptSimilar = vi.fn();
    const onConfirmNewProduct = vi.fn();
    const onSetSeries = vi.fn();
    const onResolveCountry = vi.fn();
    const onConfirmNewPlatform = vi.fn();

    render(
      <AntdApp>
        <EntityReconciliationCard
          entityCheck={{
            newCountries: [{ code: 'CO', rawName: '哥伦比亚新站', currency: 'COP', rowCount: 2, sampleLines: [2], suggestions: [] }],
            newProducts: [{ industry: '手机', brand: 'HUAWEI', model: 'Nova X1', rowCount: 1, sampleLines: [3] }],
            similarProducts: [
              {
                industry: '手机',
                brand: 'HUAWEI',
                rawModel: 'Pura 90',
                rowCount: 4,
                sampleLines: [2],
                candidates: [
                  { brand: 'HUAWEI', model: 'Pura 80', marketingName: '', series: 'Pura', matchType: 'fuzzy', score: 0.86, isGenerationSibling: true },
                  { brand: 'HUAWEI', model: 'Pura 80 Pro', marketingName: '', series: 'Pura', matchType: 'fuzzy', score: 0.81 },
                  { brand: 'HUAWEI', model: 'Pura 70', marketingName: '', series: 'Pura', matchType: 'fuzzy', score: 0.80 },
                  { brand: 'HUAWEI', model: 'Mate 80', marketingName: '', series: 'Mate', matchType: 'fuzzy', score: 0.78 },
                ],
              },
            ],
            newPlatforms: [{ country: 'CO', platform: 'MercadoLibre', rowCount: 2 }],
            summary: { totalRows: 4, newCountryCount: 1, newProductCount: 1, similarProductCount: 1, newPlatformCount: 1 },
          }}
          onAdoptSimilar={onAdoptSimilar}
          onConfirmNewProduct={onConfirmNewProduct}
          onSetSeries={onSetSeries}
          onResolveCountry={onResolveCountry}
          onConfirmNewPlatform={onConfirmNewPlatform}
        />
      </AntdApp>,
    );

    // 最多显示前 3 个候选（第 4 个 Mate 80 不展示）
    expect(screen.getAllByTestId('entity-similar-candidate')).toHaveLength(3);
    expect(screen.getAllByText(/可能为相邻代际新品（非误拼）/).length).toBeGreaterThanOrEqual(1);

    // 可采用第 2 候选
    fireEvent.click(screen.getByTestId('entity-adopt-similar-1'));
    expect(onAdoptSimilar).toHaveBeenCalledWith(
      expect.objectContaining({ rawModel: 'Pura 90' }),
      expect.objectContaining({ model: 'Pura 80 Pro' }),
    );

    // 或填写系列后确认为全新产品
    const seriesInput = screen.getByTestId('entity-similar-series-input') as HTMLInputElement;
    fireEvent.change(seriesInput, { target: { value: 'Pura' } });
    fireEvent.click(screen.getByTestId('entity-confirm-new-product'));
    expect(onConfirmNewProduct).toHaveBeenCalledWith(expect.objectContaining({ rawModel: 'Pura 90' }), 'Pura');

    // newPlatforms 显式列出并支持确认
    const plats = screen.getByTestId('entity-new-platforms');
    expect(plats.textContent).toContain('CO · MercadoLibre');
    fireEvent.click(screen.getByTestId('entity-confirm-new-platform'));
    expect(onConfirmNewPlatform).toHaveBeenCalledWith(expect.objectContaining({ country: 'CO', platform: 'MercadoLibre' }));

    // 声明为新国家
    fireEvent.click(screen.getByTestId('entity-declare-new-country'));
    fireEvent.change(screen.getByLabelText('区域'), { target: { value: '拉美' } });
    fireEvent.click(screen.getByTestId('entity-confirm-new-country'));
    expect(onResolveCountry).toHaveBeenCalledWith(
      '哥伦比亚新站',
      'CO',
      expect.objectContaining({ code: 'CO', name: '哥伦比亚新站', region: '拉美', currency: 'COP', isNew: true }),
    );
  });

  it('RawPriceCleanerPanel：增量汇总条、更新模式切换、整表替换确认、skipLines 与 partial 提交及未识别国家声明', () => {
    const onUpdateDecisions = vi.fn();
    const onCommit = vi.fn();
    const preview: RawCleanPreview = {
      sheet: '全量数据',
      columns: ['行ID', '周', '型号'],
      columnMapping: [{ source: '型号规格', target: '配置1' }],
      totalRawRows: 5,
      cleanedCount: 4,
      reviewCount: 1,
      updateMode: 'incremental',
      incrementalSummary: {
        totalCleaned: 4,
        insertedNew: 2,
        updatedExisting: 1,
        unchangedExisting: 1,
        skippedExisting: 0,
        duplicateInFile: 1,
      },
      entityCheck: {
        newCountries: [],
        newProducts: [],
        similarProducts: [],
        newPlatforms: [],
        summary: { totalRows: 4, newCountryCount: 0, newProductCount: 0, similarProductCount: 0, newPlatformCount: 0 },
      },
      validationSummary: { update: 1, new: 1, unchanged: 0, error: 1 },
      validationErrors: [{ line: 3, rowId: '', status: 'error', reasons: ['型号未在产品树定义'], suggestions: [] }],
      cleanedSample: [],
      reviewSample: [{ 原始行号: '5', 待确认原因: '未识别国家/地区「智利Test」', '国家/地区': '智利Test', 货币: 'CLP', 品牌: 'HUAWEI', 型号: 'Pura 80', 型号规格: '12+512GB', 平台成交价: '900' }],
      unresolvedCountries: ['智利Test'],
    };

    const { rerender } = render(
      <AntdApp>
        <RawPriceCleanerPanel
          preview={preview}
          decisions={{}}
          busy={false}
          canEdit
          onUpdateDecisions={onUpdateDecisions}
          onExport={vi.fn()}
          onCommit={onCommit}
        />
      </AntdApp>,
    );

    const incBar = screen.getByTestId('raw-incremental-summary');
    expect(incBar.textContent).toContain('新增 2 · 更新 1 · 未变跳过 1 · 重复剔除 1');

    // partial 入库按钮可用
    fireEvent.click(screen.getByTestId('raw-apply-partial'));
    expect(onCommit).toHaveBeenCalledWith({ partial: true });

    // 勾选跳过错误行与 review 行
    fireEvent.click(screen.getByTestId('raw-skip-error-3'));
    expect(onUpdateDecisions).toHaveBeenLastCalledWith(expect.objectContaining({ skipLines: [3] }));

    // 未识别国家声明为新国家
    fireEvent.click(screen.getByTestId('raw-declare-new-country'));
    fireEvent.change(screen.getByLabelText('国家编码'), { target: { value: 'CL' } });
    fireEvent.change(screen.getByLabelText('区域'), { target: { value: '拉美' } });
    fireEvent.click(screen.getByTestId('raw-confirm-new-country'));
    expect(onUpdateDecisions).toHaveBeenLastCalledWith(
      expect.objectContaining({
        newCountries: { 智利Test: { code: 'CL', name: '智利Test', region: '拉美', currency: 'CLP' } },
      }),
    );

    // 切换至整表替换：无确认勾选时禁止入库，勾选后解锁
    fireEvent.click(screen.getByText('整表替换'));
    expect(onUpdateDecisions).toHaveBeenLastCalledWith(expect.objectContaining({ updateMode: 'replace' }));

    rerender(
      <AntdApp>
        <RawPriceCleanerPanel
          preview={{ ...preview, updateMode: 'replace', validationSummary: { update: 0, new: 4, unchanged: 0, error: 0 }, validationErrors: [] }}
          decisions={{ updateMode: 'replace' }}
          busy={false}
          canEdit
          onUpdateDecisions={onUpdateDecisions}
          onExport={vi.fn()}
          onCommit={onCommit}
        />
      </AntdApp>,
    );
    expect(screen.getByTestId('raw-replace-warning')).toBeTruthy();
    const applyBtn = screen.getByTestId('raw-apply-clean') as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('raw-replace-confirm'));
    expect(applyBtn.disabled).toBe(false);
    fireEvent.click(applyBtn);
    expect(onCommit).toHaveBeenLastCalledWith({ partial: false });
  });

  it('标准 ImportPanel 接线 onResolveCountry 与 seriesMap 重交 dryRun', async () => {
    const dry1: ImportResult = {
      dryRun: true,
      backupId: null,
      summary: { update: 0, new: 0, unchanged: 0, error: 1 },
      results: [{ line: 2, rowId: '', status: 'error', reasons: ['国家编码不在名录'], suggestions: [] }],
      columns: ['周', '采集日期', '国家编码', '国家名', '区域', '币种', '产业', '品牌', '型号', '平台成交价'],
      parsedRows: [
        {
          line: 2,
          row: {
            周: '2026W48',
            采集日期: '2026-11-25',
            国家编码: 'NC',
            国家名: '未知新国',
            区域: '',
            币种: 'NCD',
            产业: '手机',
            品牌: 'BRAND_X',
            型号: 'NewX',
            平台成交价: '999',
          },
        },
      ],
      entityCheck: {
        newCountries: [{ code: 'NC', rawName: '未知新国', currency: 'NCD', rowCount: 1, sampleLines: [2], suggestions: [] }],
        newProducts: [{ industry: '手机', brand: 'BRAND_X', model: 'NewX', rowCount: 1, sampleLines: [2] }],
        similarProducts: [],
        newPlatforms: [],
        summary: { totalRows: 1, newCountryCount: 1, newProductCount: 1, similarProductCount: 0, newPlatformCount: 0 },
      },
    };
    const dry2: ImportResult = { ...dry1, results: [], summary: { update: 0, new: 1, unchanged: 0, error: 0 } };
    h.importImpl.mockResolvedValueOnce(dry1).mockResolvedValueOnce(dry2).mockResolvedValueOnce(dry2);

    render(
      <AntdApp>
        <ImportPanel tables={['价格主表']} defaultTable="价格主表" canEdit />
      </AntdApp>,
    );

    uploadDummy('std.csv');
    const card = await screen.findByTestId('entity-reconciliation-card');
    fireEvent.click(within(card).getByTestId('entity-declare-new-country'));
    fireEvent.change(within(card).getByLabelText('区域'), { target: { value: '南美' } });
    fireEvent.click(within(card).getByTestId('entity-confirm-new-country'));

    await waitFor(() => expect(h.importImpl).toHaveBeenCalledTimes(2));
    const csvAfterCountry = await (h.importImpl.mock.calls[1][1] as Blob).text();
    expect(csvAfterCountry).toContain('新增国家');
    expect(csvAfterCountry).toContain('南美');

    const seriesInput = within(card).getByTestId('entity-new-product-series') as HTMLInputElement;
    fireEvent.change(seriesInput, { target: { value: 'NovaSeries' } });
    fireEvent.click(within(card).getByTestId('entity-apply-series'));

    await waitFor(() => expect(h.importImpl).toHaveBeenCalledTimes(3));
    const csvAfterSeries = await (h.importImpl.mock.calls[2][1] as Blob).text();
    expect(csvAfterSeries).toContain('NovaSeries');
    expect(csvAfterSeries).toContain('新增型号');
  });
});
