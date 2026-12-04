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
import { dimProduct, dimRegion } from '../../../data';
import { fetchAllRows, refreshPack } from '../../../data/adminApi';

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

    await waitFor(() => {
      expect(document.body.textContent).toContain('但图表数据刷新失败');
    });
    expect(document.body.textContent).not.toContain('数据包已刷新');
  });
});
