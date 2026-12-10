// ============================================================
// 2026-12-07 数据方案 7 项改造 + P0/P1/P2 前端交互回归测试
// @vitest-environment jsdom
// ============================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchAllRows: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    syncLinksFromPrices: vi.fn(async () => ({
      created: 2,
      updated: 3,
      preservedManual: 1,
      changed: 5,
      total: 6,
      backupId: 'BK-SYNC-1',
    })),
    fetchImportReviewBatches: vi.fn(async () => []),
    dismissImportReviewBatch: vi.fn(async () => []),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 0, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-1' })),
  };
});

import { parsePromoPlatforms, serializePromoPlatforms } from '../PromoPage';
import { ImportPanel } from '../ImportExportPage';
import ProductTreePage from '../ProductTreePage';
import { dimBrandOrder, dimDefaultPresentation, dimProduct, dimRegion } from '../../../data';
import {
  dismissImportReviewBatch,
  fetchAllRows,
  fetchImportReviewBatches,
  syncLinksFromPrices,
} from '../../../data/adminApi';
import { buildProductTree } from '../../../components/ProductCascader/tree';
import { defaultAutoComparesFor } from '../../../state/benchmark';
import { isServiceMode } from '../../../data/serviceMode';
import type { DimBrandOrder, DimDefaultPresentation } from '../../../dataModel/types';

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

let restoreBrandOrder: DimBrandOrder[] = [];
let restoreDefaults: DimDefaultPresentation[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isServiceMode).mockReturnValue(true);
  restoreBrandOrder = dimBrandOrder.map((r) => ({ ...r, brands: [...r.brands] }));
  restoreDefaults = dimDefaultPresentation.map((r) => ({
    ...r,
    own_sku_ids: [...r.own_sku_ids],
    competitor_sku_ids: r.competitor_sku_ids ? [...r.competitor_sku_ids] : undefined,
  }));
});

afterEach(() => {
  cleanup();
  dimBrandOrder.splice(0, dimBrandOrder.length, ...restoreBrandOrder);
  dimDefaultPresentation.splice(0, dimDefaultPresentation.length, ...restoreDefaults);
});

describe('2026-12-07 需求 4 & 5 & 6 · 数据规则与自动竞品', () => {
  it('Item 4: parsePromoPlatforms / serializePromoPlatforms 正确归一化 ALL 与剔除占位词', () => {
    expect(parsePromoPlatforms('ALL')).toEqual([]);
    expect(parsePromoPlatforms('全平台')).toEqual([]);
    expect(parsePromoPlatforms('Shopee、Amazon')).toEqual(['Shopee', 'Amazon']);
    expect(serializePromoPlatforms(['线下', 'Shopee', '全渠道', 'Amazon', 'Shopee'])).toBe('Shopee、Amazon');
  });

  it('Item 5: buildProductTree 将未在对比品牌配置列出的竞品品牌按首字母排序接在配置品牌之后', () => {
    const firstCc = dimRegion.find((r) => r.enabled)?.country_code ?? 'SA';
    const cmpBrands = [...new Set(dimProduct.filter((p) => !p.is_own && p.industry === 'phone' && p.countries.includes(firstCc)).map((p) => p.brand))];
    const picked = cmpBrands[cmpBrands.length - 1];
    dimBrandOrder.splice(0, dimBrandOrder.length, { country_code: firstCc, industry: 'phone', brands: [picked] });
    const tree = buildProductTree('phone', firstCc);
    const nonOwnOrder = tree.slice(1).map((b) => b.key);
    expect(nonOwnOrder[0]).toBe(picked);
    const tail = nonOwnOrder.slice(1);
    const tailAlpha = [...tail].sort((a, b) => a.localeCompare(b, 'en'));
    expect(tail).toEqual(tailAlpha);
  });

  it('Item 6: defaultAutoComparesFor 至多取对比品牌顺位前二品牌各 1 竞品', () => {
    const firstCc = dimRegion.find((r) => r.enabled)?.country_code ?? 'SA';
    const own = dimProduct.find((p) => p.is_own && p.industry === 'phone' && p.countries.includes(firstCc));
    if (!own) return;
    const sel = { modelId: own.model_id, romram: own.romram, skuIds: [own.sku_id] };
    const auto = defaultAutoComparesFor(sel, firstCc, 'phone');
    expect(auto.length).toBeLessThanOrEqual(2);
    const skuMap = new Map(dimProduct.map((p) => [p.sku_id, p]));
    const brands = auto.map((a) => skuMap.get(a.skuIds[0])?.brand).filter(Boolean);
    expect(new Set(brands).size).toBe(brands.length);
  });
});

describe('2026-12-07 P0-P2 · ImportPanel / ProductTreePage 交互', () => {
  it('ImportPanel 展示 P2-3 自动新增/入库待复核记录并支持已核对归档', async () => {
    vi.mocked(fetchImportReviewBatches).mockResolvedValueOnce([
      {
        batchId: 'B-REV-1',
        createdAt: '2026-12-07T20:00:00',
        operator: 'admin',
        skippedCount: 2,
      },
    ]);
    vi.mocked(dismissImportReviewBatch).mockResolvedValueOnce([]);

    render(
      <AntdApp>
        <ImportPanel tables={['价格主表']} defaultTable="价格主表" canEdit />
      </AntdApp>,
    );

    await screen.findByTestId('import-review-batches-card');
    fireEvent.click(screen.getByTestId('dismiss-batch-B-REV-1'));
    await waitFor(() => expect(dismissImportReviewBatch).toHaveBeenCalledWith('B-REV-1'));
    await waitFor(() => expect(screen.queryByTestId('import-review-batches-card')).toBeNull());
  });

  it('ProductTreePage 明细表格支持一键同步最新链接（Item 7）', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({ total: 0, rows: [], columns: [] });
    render(
      <AntdApp>
        <ProductTreePage />
      </AntdApp>,
    );
    const viewSeg = await screen.findByTestId('coverage-view-mode');
    fireEvent.click(screen.getByText('明细表格'));
    const syncBtn = await screen.findByTestId('sync-links-btn');
    fireEvent.click(syncBtn);
    await waitFor(() => expect(syncLinksFromPrices).toHaveBeenCalledTimes(1));
  });
});
