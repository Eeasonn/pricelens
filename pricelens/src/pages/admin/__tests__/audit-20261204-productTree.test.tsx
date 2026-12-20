// 2026-12-04 审计回归：ProductTreePage & productTreeModel（C-34 / C-35 / C-36 / C-38 / C-18）
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { DimChannel, DimProduct, DimRegion, FactPriceWeekly } from '../../../dataModel/types';

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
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
    fetchAllRows: vi.fn(),
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 1, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-PT-1' })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
  };
});

import ProductTreePage from '../ProductTreePage';
import { buildCountryTree, buildCoverageMatrix, searchCoverage } from '../productTreeModel';
import { dimChannel, dimProduct, dimRegion, factPriceWeekly } from '../../../data';
import { fetchAllRows, refreshPack, writeRows, type TableRow } from '../../../data/adminApi';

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

afterEach(() => {
  cleanup();
});

const REGIONS: DimRegion[] = [
  {
    country_code: 'AE',
    country_name: '阿联酋',
    region_code: 'ME',
    region_name: '中东',
    currency: 'AED',
    enabled: true,
    sort: 1,
    fx_to_usd: 0.27,
    default_platform: 'Amazon',
    core_platforms: ['Amazon'],
    default_own_models: {},
  } as unknown as DimRegion,
];

const CHANNELS: DimChannel[] = [
  { channel_id: 'CH1', country_code: 'AE', platform: 'Amazon', channel_type: 'platform', display_name: 'Amazon', shops: [] } as unknown as DimChannel,
  { channel_id: 'CH2', country_code: 'AE', platform: 'Noon', channel_type: 'platform', display_name: 'Noon', shops: [] } as unknown as DimChannel,
];

const PRODUCTS: DimProduct[] = [
  {
    sku_id: 'SKU1',
    model_id: 'MOD1',
    industry: 'phone',
    brand: 'ALPHA',
    series: 'S',
    model_name: 'InternalCode-99',
    marketing_name: 'Skyline Pro',
    romram: '12+256GB',
    cat1: '12+256GB',
    cat2: '',
    cat3: '',
    is_own: false,
    countries: ['AE'],
  } as DimProduct,
];

describe('productTreeModel 纯函数回归（C-34 / C-35 / C-38）', () => {
  it('C-34: buildCoverageMatrix 为每个平台独立累计价格行数与最近有价周，之和等于单元格合计', () => {
    const facts: FactPriceWeekly[] = [
      { country_code: 'AE', sku_id: 'SKU1', channel_id: 'CH1', week_id: '2026W45', price_local: 1000, price_usd: 270, bundle: false } as FactPriceWeekly,
      { country_code: 'AE', sku_id: 'SKU1', channel_id: 'CH1', week_id: '2026W46', price_local: 990, price_usd: 267, bundle: false } as FactPriceWeekly,
      { country_code: 'AE', sku_id: 'SKU1', channel_id: 'CH2', week_id: '2026W48', price_local: 950, price_usd: 256, bundle: false } as FactPriceWeekly,
    ];
    const m = buildCoverageMatrix({ regions: REGIONS, products: PRODUCTS, channels: CHANNELS, facts, linkRows: [], industry: '手机' });
    expect(m.units).toHaveLength(1);
    const cell = m.units[0].cells.get('AE')!;
    expect(cell.priceRows).toBe(3);
    expect(cell.platformStats.get('Amazon')).toEqual({ priceRows: 2, latestWeek: '2026W46' });
    expect(cell.platformStats.get('Noon')).toEqual({ priceRows: 1, latestWeek: '2026W48' });
    const sum = [...cell.platformStats.values()].reduce((a, b) => a + b.priceRows, 0);
    expect(sum).toBe(cell.priceRows);
  });

  it('C-35: searchCoverage 支持按传播名（display）匹配型号', () => {
    const facts: FactPriceWeekly[] = [
      { country_code: 'AE', sku_id: 'SKU1', channel_id: 'CH1', week_id: '2026W48', price_local: 1000, price_usd: 270, bundle: false } as FactPriceWeekly,
    ];
    const m = buildCoverageMatrix({ regions: REGIONS, products: PRODUCTS, channels: CHANNELS, facts, linkRows: [], industry: '手机' });
    const hits = searchCoverage(m, 'Skyline');
    expect(hits.size).toBeGreaterThan(0);
    expect(hits.has('ALPHA')).toBe(true);
    const modelKey = m.rows[0].children[0].children[0].key;
    expect(hits.has(modelKey)).toBe(true);
  });

  it('C-38: buildCountryTree 最新价与主图 minPriceOfRows 同口径（采信优先、非套装优先）', () => {
    // 同一最新周：未采信 800（更低）与 采信 1000（更高）→ 应取采信价 1000
    const factsTrusted: FactPriceWeekly[] = [
      { country_code: 'AE', sku_id: 'SKU1', channel_id: 'CH1', week_id: '2026W48', price_local: 800, price_usd: 216, bundle: false, trusted: false } as FactPriceWeekly,
      { country_code: 'AE', sku_id: 'SKU1', channel_id: 'CH1', week_id: '2026W48', price_local: 1000, price_usd: 270, bundle: false, trusted: true } as FactPriceWeekly,
    ];
    const t1 = buildCountryTree({ country: 'AE', industry: '手机', regions: REGIONS, products: PRODUCTS, channels: CHANNELS, facts: factsTrusted, linkRows: [] });
    expect(t1.units[0].latestPrice).toBe(1000);
    expect(t1.units[0].platformEntries[0].latestPrice).toBe(1000);

    // 无采信行时：套装 700 与非套装 900 → 应取非套装 900
    const factsBundle: FactPriceWeekly[] = [
      { country_code: 'AE', sku_id: 'SKU1', channel_id: 'CH1', week_id: '2026W48', price_local: 700, price_usd: 189, bundle: true } as FactPriceWeekly,
      { country_code: 'AE', sku_id: 'SKU1', channel_id: 'CH1', week_id: '2026W48', price_local: 900, price_usd: 243, bundle: false } as FactPriceWeekly,
    ];
    const t2 = buildCountryTree({ country: 'AE', industry: '手机', regions: REGIONS, products: PRODUCTS, channels: CHANNELS, facts: factsBundle, linkRows: [] });
    expect(t2.units[0].latestPrice).toBe(900);
    expect(t2.units[0].platformEntries[0].latestPrice).toBe(900);
  });
});

describe('ProductTreePage 组件回归（C-36 / C-18）', () => {
  it('C-36: 链接运营表读取失败有重试按钮，重试成功后清除错误并展示页面；产品树失败单独告警并禁用编辑', async () => {
    let linkAttempt = 0;
    vi.mocked(fetchAllRows).mockImplementation(async (table) => {
      if (table === '链接运营表') {
        linkAttempt += 1;
        if (linkAttempt === 1) throw new Error('网络超时');
        return { total: 0, rows: [], columns: [] };
      }
      if (table === '产品树') {
        throw new Error('产品树表读取异常');
      }
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <ProductTreePage />
      </AntdApp>,
    );

    await waitFor(() => {
      expect(screen.getByText(/链接运营表读取失败：网络超时/)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));

    await waitFor(() => {
      expect(screen.queryByText(/链接运营表读取失败/)).toBeNull();
      expect(screen.getByText(/产品树读取失败（暂不可编辑传播名）：产品树表读取异常/)).toBeTruthy();
    });
    // 产品树加载失败时不显示传播名编辑铅笔
    expect(screen.queryAllByTestId('marketing-edit')).toHaveLength(0);
  });

  it('C-18: 新增产品保存后 refreshPack 失败时提示图表刷新失败，不含「数据包已刷新」', async () => {
    const firstCc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? '';
    const sampleP = dimProduct.find((p) => p.industry === 'phone' && p.countries.includes(firstCc));
    vi.mocked(fetchAllRows).mockImplementation(async (table) => {
      if (table === '产品树' && sampleP) {
        return {
          total: 1,
          rows: [{ 行ID: 'T0000001', 产业: '手机', 品牌: sampleP.brand, 型号: sampleP.model_name, 系列: sampleP.series, 传播名: '' }],
          columns: [],
        };
      }
      return { total: 0, rows: [], columns: [] };
    });
    vi.mocked(refreshPack).mockResolvedValueOnce({ ok: false, reason: '数据包接口返回 500' });

    render(
      <AntdApp>
        <ProductTreePage />
      </AntdApp>,
    );

    const addBtn = await screen.findByRole('button', { name: /新增产品/ });
    fireEvent.click(addBtn);

    const dialog = await screen.findByRole('dialog');
    const brandInput = within(dialog).getByPlaceholderText('品牌');
    const modelInput = within(dialog).getByPlaceholderText('型号');
    fireEvent.change(brandInput, { target: { value: 'TESTBRAND' } });
    fireEvent.change(modelInput, { target: { value: 'Model Z1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /保存并刷新/ }));

    await waitFor(
      () => {
        expect(document.body.textContent).toContain('但图表数据刷新失败');
      },
      { timeout: 5000 },
    );
    expect(document.body.textContent).not.toContain('数据包已刷新');
  });
});

describe('Item 3 & Item 5 · 分离最新价/最新时间、产品名就地编辑与明细表格合并视图', () => {
  const firstCc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? 'AE';
  const phoneTree = buildCountryTree({
    country: firstCc,
    industry: '手机',
    regions: dimRegion,
    products: dimProduct,
    channels: dimChannel,
    facts: factPriceWeekly,
    linkRows: [],
  });
  const allPhoneModels = phoneTree.brands.flatMap((b) => b.children.flatMap((s) => s.children));
  const maintainedModel = allPhoneModels.find((m) => m.display !== m.name) ?? allPhoneModels[0];
  const unmaintainedModel = allPhoneModels.find((m) => m.display === m.name) ?? allPhoneModels[0];

  const makeMockTreeRows = (): TableRow[] =>
    allPhoneModels.map((m, idx) => ({
      行ID: `T${String(idx + 1).padStart(7, '0')}`,
      产业: '手机',
      品牌: m.key.split('\u001f')[0] ?? '',
      型号: m.name,
      系列: m.key.split('\u001f')[1] ?? '',
      传播名: m.display !== m.name ? m.display : '',
      配置1: m.units[0]?.config ?? '',
      配置2: '',
      配置3: '',
      配置4: '',
      上一代产品: 'PrevModel-X',
    }));

  const sampleUnit = maintainedModel.units[0];
  const samplePlat = sampleUnit.platformEntries[0]?.platform ?? 'Amazon';

  const mockLinkRows: TableRow[] = [
    {
      行ID: 'L0000001',
      国家: firstCc,
      产业: '手机',
      平台: samplePlat,
      品牌: maintainedModel.key.split('\u001f')[0] ?? '',
      型号: maintainedModel.name,
      配置1: sampleUnit.config.split(' / ')[0] ?? '',
      配置2: '',
      配置3: '',
      配置4: '',
      网络制式: '',
      材质: '',
      链接: 'https://example.test/p1',
      链接来源: '自动',
      备注: '',
    },
    {
      行ID: 'L0000002',
      国家: firstCc,
      产业: '手机',
      平台: 'Noon',
      品牌: unmaintainedModel.key.split('\u001f')[0] ?? '',
      型号: unmaintainedModel.name,
      配置1: unmaintainedModel.units[0]?.config.split(' / ')[0] ?? '',
      配置2: '',
      配置3: '',
      配置4: '',
      网络制式: '',
      材质: '',
      链接: '',
      链接来源: '',
      备注: '',
    },
  ];

  it('按国家视图：拆分 最新价 与 最新时间 两列，可直接在产品名称上编辑', async () => {
    vi.mocked(fetchAllRows).mockImplementation(async (table) => {
      if (table === '链接运营表') return { total: mockLinkRows.length, rows: mockLinkRows.map((r) => ({ ...r })), columns: [] };
      if (table === '产品树') return { total: allPhoneModels.length, rows: makeMockTreeRows(), columns: [] };
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <ProductTreePage />
      </AntdApp>,
    );

    const viewSeg = await screen.findByTestId('coverage-view-mode');
    expect(viewSeg.textContent).toContain('按国家');
    expect(viewSeg.textContent).toContain('按产品');
    expect(viewSeg.textContent).toContain('明细表格');

    // 表头拆成 最新价 / 最新时间 两列，产品名优先显示传播名
    const headers = Array.from(document.querySelectorAll('th')).map((th) => th.textContent?.trim());
    expect(headers).toContain('品牌 / 系列 / 产品名称 / 平台');
    expect(headers).not.toContain('传播名');
    expect(headers).toContain('最新价');
    expect(headers).toContain('最新时间');

    // 未填写传播名时显示原型号，可直接点击编辑产品名称。
    const modelRow = document.querySelector<HTMLElement>(`[data-testid="country-node"][data-node-key="${CSS.escape(unmaintainedModel.key)}"]`);
    expect(modelRow).not.toBeNull();
    expect(modelRow!.textContent).toContain(unmaintainedModel.name);
    if (unmaintainedModel.display === unmaintainedModel.name) {
      expect(modelRow!.textContent).not.toContain('未维护（点击填写）');
      const mktCell = modelRow!.querySelector<HTMLElement>('[data-testid="marketing-cell"]');
      expect(mktCell).not.toBeNull();
      fireEvent.click(mktCell!);
      const inp = await screen.findByTestId('marketing-input');
      fireEvent.change(inp, { target: { value: '全新传播名' } });
      fireEvent.keyDown(inp, { key: 'Enter' });
      await waitFor(() =>
        expect(writeRows).toHaveBeenCalledWith(
          '产品树',
          expect.arrayContaining([expect.objectContaining({ 型号: unmaintainedModel.name, 传播名: '全新传播名' })]),
          [],
          expect.any(String),
        ),
      );
      expect(refreshPack).toHaveBeenCalled();
    }

    // 展开有价型号 → 最新价 不再混入周次，最新时间 单独成列
    const targetRow = document.querySelector<HTMLElement>(`[data-testid="country-node"][data-node-key="${CSS.escape(maintainedModel.key)}"]`)!;
    fireEvent.click(targetRow);
    const prices = await screen.findAllByTestId('country-latest-price');
    const weeks = await screen.findAllByTestId('country-latest-week');
    expect(prices.length).toBeGreaterThan(0);
    expect(weeks.length).toBeGreaterThan(0);
    expect(prices[0].textContent).not.toMatch(/202\dW\d{2}/);
    expect(weeks.some((w) => /202\dW\d{2}/.test(w.textContent ?? ''))).toBe(true);
  });

  it('按产品视图：左表和 DetailPanel 均将传播名作为产品名', async () => {
    vi.mocked(fetchAllRows).mockImplementation(async (table) => {
      if (table === '链接运营表') return { total: mockLinkRows.length, rows: mockLinkRows.map((r) => ({ ...r })), columns: [] };
      if (table === '产品树') return { total: allPhoneModels.length, rows: makeMockTreeRows(), columns: [] };
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <ProductTreePage />
      </AntdApp>,
    );

    const viewSeg = await screen.findByTestId('coverage-view-mode');
    fireEvent.click(within(viewSeg).getByText('按产品'));

    await waitFor(() => {
      const ths = Array.from(document.querySelectorAll('th')).map((el) => el.textContent?.trim());
      expect(ths).toContain('品牌 / 系列 / 产品名称');
      expect(ths).not.toContain('传播名');
    });

    const firstCell = document.querySelector<HTMLElement>('[data-testid="coverage-cell"]');
    expect(firstCell).not.toBeNull();
    fireEvent.click(firstCell!);

    await waitFor(() => {
      const ths = Array.from(document.querySelectorAll('th')).map((el) => el.textContent?.trim());
      expect(ths).toContain('最近有价周');
      expect(ths).toContain('最新价');
    });
    expect(screen.getAllByTestId('product-detail-latest-price').length).toBeGreaterThan(0);
  });

  it('明细表格视图：合入链接运营表 CRUD、单链接编辑标人工、筛选项与 传播名 写回 产品树', async () => {
    vi.mocked(fetchAllRows).mockImplementation(async (table) => {
      if (table === '链接运营表') return { total: mockLinkRows.length, rows: mockLinkRows.map((r) => ({ ...r })), columns: [] };
      if (table === '产品树') return { total: allPhoneModels.length, rows: makeMockTreeRows(), columns: [] };
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <ProductTreePage />
      </AntdApp>,
    );

    const viewSeg = await screen.findByTestId('coverage-view-mode');
    expect(screen.getByTestId('quick-io-产品树')).toBeTruthy();
    fireEvent.click(within(viewSeg).getByText('明细表格'));

    const table = await screen.findByTestId('coverage-link-detail-table');
    expect(table.textContent).not.toContain('行ID');
    expect(table.querySelector('tr[data-row-key="L0000001"]')).not.toBeNull();
    expect(table.querySelector('tr[data-row-key="L0000002"]')).not.toBeNull();
    expect(screen.getByTestId('quick-io-链接运营表')).toBeTruthy();
    expect(screen.queryByTestId('quick-io-产品树')).toBeNull();
    expect(screen.getByTestId('sync-links-btn')).toBeTruthy();

    // 单链接展示「商品链接」与「自动」来源标签
    expect(screen.getByText('商品链接')).toBeTruthy();
    expect(screen.getByText('自动')).toBeTruthy();

    // 筛选「只看缺链接」：只剩 L0000002
    fireEvent.click(screen.getByTestId('detail-missing-link-toggle'));
    await waitFor(() => {
      expect(document.querySelector('tr[data-row-key="L0000001"]')).toBeNull();
      expect(document.querySelector('tr[data-row-key="L0000002"]')).not.toBeNull();
    });
    fireEvent.click(screen.getByTestId('detail-missing-link-toggle'));
    await waitFor(() => expect(document.querySelector('tr[data-row-key="L0000001"]')).not.toBeNull());

    // 在明细表格内行内编辑 传播名 → 写回 产品树
    const detailRow2 = document.querySelector<HTMLElement>('tr[data-row-key="L0000002"]')!;
    const mktCell = within(detailRow2).getByTestId('marketing-cell');
    fireEvent.click(mktCell);
    const mktInp = await screen.findByTestId('marketing-input');
    fireEvent.change(mktInp, { target: { value: '明细表传播名' } });
    fireEvent.keyDown(mktInp, { key: 'Enter' });
    await waitFor(() =>
      expect(writeRows).toHaveBeenCalledWith(
        '产品树',
        expect.arrayContaining([expect.objectContaining({ 型号: unmaintainedModel.name, 传播名: '明细表传播名' })]),
        [],
        expect.any(String),
      ),
    );

    vi.mocked(writeRows).mockClear();

    // 监控链接行内编辑 L0000002 自动置「链接来源=人工」 + 新增链接行 + 删除 L0000001 → DirtyBar 保存 链接运营表
    const editLinksBtns = screen.getAllByTestId('edit-links-btn');
    fireEvent.click(editLinksBtns[1]);
    const urlInput = within(document.querySelector<HTMLElement>('tr[data-row-key="L0000002"]')!).getByLabelText('监控链接');
    fireEvent.change(urlInput, { target: { value: 'https://example.test/added' } });
    fireEvent.blur(urlInput);

    fireEvent.click(screen.getByTestId('add-link-row-btn'));
    const newRow = document.querySelector<HTMLElement>('tr[data-row-key^="__new_"]')!;
    fireEvent.change(within(newRow).getByLabelText('品牌'), { target: { value: 'NEWBRAND' } });
    fireEvent.change(within(newRow).getByLabelText('型号'), { target: { value: 'NewX1' } });
    fireEvent.change(within(newRow).getByLabelText('平台'), { target: { value: 'Shopee' } });

    const delBtns = screen.getAllByRole('button', { name: '删除链接行' });
    fireEvent.click(delBtns[1]); // 删除 L0000001

    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(within(document.querySelector<HTMLElement>('tr[data-row-key="L0000002"]')!).getByText('待保存')).toBeTruthy();
    fireEvent.click(within(dirtyBar).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() =>
      expect(writeRows).toHaveBeenCalledWith(
        '链接运营表',
        expect.arrayContaining([
          expect.objectContaining({ 行ID: 'L0000002', 链接: 'https://example.test/added', 链接来源: '人工' }),
          expect.objectContaining({ 品牌: 'NEWBRAND', 型号: 'NewX1', 平台: 'Shopee' }),
        ]),
        ['L0000001'],
        expect.any(String),
      ),
    );
    expect(refreshPack).toHaveBeenCalled();
  });

  it('明细表格视图支持全选与批量删除，经 DirtyBar 保存提交 writeRows(deletes)', async () => {
    vi.mocked(fetchAllRows).mockImplementation(async (table) => {
      if (table === '链接运营表') return { total: mockLinkRows.length, rows: mockLinkRows.map((r) => ({ ...r })), columns: [] };
      if (table === '产品树') return { total: allPhoneModels.length, rows: makeMockTreeRows(), columns: [] };
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <ProductTreePage />
      </AntdApp>,
    );

    const viewSeg = await screen.findByTestId('coverage-view-mode');
    fireEvent.click(within(viewSeg).getByText('明细表格'));
    await screen.findByTestId('coverage-link-detail-table');

    const batchDelBtn = screen.getByTestId('link-detail-batch-delete') as HTMLButtonElement;
    expect(batchDelBtn.disabled).toBe(true);

    fireEvent.click(screen.getByTestId('link-detail-select-page'));
    await waitFor(() => expect(batchDelBtn.disabled).toBe(false));
    expect(batchDelBtn.textContent).toContain('2');

    fireEvent.click(batchDelBtn);
    await screen.findByTestId('link-detail-batch-delete-modal');
    fireEvent.click(screen.getByTestId('link-detail-batch-delete-confirm'));

    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar.textContent).toContain('待保存 2 处');
    fireEvent.click(within(dirtyBar).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() =>
      expect(writeRows).toHaveBeenCalledWith(
        '链接运营表',
        [],
        ['L0000001', 'L0000002'],
        expect.any(String),
      ),
    );
    expect(refreshPack).toHaveBeenCalled();
  });
});
