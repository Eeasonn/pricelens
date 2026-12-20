// ============================================================
// 2026-12-07 数据方案 7 项改造 + P0/P1/P2 前端交互回归测试
// @vitest-environment jsdom
// ============================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    importFile: vi.fn(),
    queryTable: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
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
  importFile,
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

const activeConfirmTitle = (text: string): HTMLElement | undefined =>
  Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-confirm-title')).find(
    (el) => el.textContent === text && !el.closest('.ant-modal')?.className.includes('leave'),
  );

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

  it('ProductTreePage 有待保存链接时同步先经应用内确认，取消不刷新且保留草稿', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({ total: 0, rows: [], columns: [] });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(
      <AntdApp>
        <ProductTreePage />
      </AntdApp>,
    );
    await screen.findByTestId('coverage-view-mode');
    fireEvent.click(screen.getByText('明细表格'));
    fireEvent.click(await screen.findByTestId('add-link-row-btn'));
    await screen.findByTestId('admin-dirty-bar');

    fireEvent.click(await screen.findByTestId('sync-links-btn'));
    const title = await screen.findByText('同步最新链接？', { selector: '.ant-modal-confirm-title' });
    const dialog = title.closest<HTMLElement>('.ant-modal')!;
    expect(dialog.textContent).toContain('链接运营表 · 1 处待保存修改');
    expect(dialog.textContent).toContain('同步将重新拉取最新链接并放弃当前页面的待保存修改');
    fireEvent.click(within(dialog).getByRole('button', { name: /取\s*消/ }));

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(syncLinksFromPrices).not.toHaveBeenCalled();
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    confirmSpy.mockRestore();

    fireEvent.click(await screen.findByTestId('sync-links-btn'));
    await waitFor(() => expect(activeConfirmTitle('同步最新链接？')).toBeTruthy());
    const reopened = activeConfirmTitle('同步最新链接？')!.closest<HTMLElement>('.ant-modal')!;
    fireEvent.click(within(reopened).getByRole('button', { name: '确认同步' }));
    await waitFor(() => expect(syncLinksFromPrices).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());
    fireEvent.transitionEnd(reopened);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('sync-links-btn')));
  });

  it('QuickIO 切换到产品树后按实际目标确认，成功仅刷新一次并清草稿', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({ total: 0, rows: [], columns: [] });
    vi.mocked(importFile)
      .mockResolvedValueOnce({
        results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: null,
        dryRun: true,
      })
      .mockResolvedValueOnce({
        results: [],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: 'BK-TREE-IMPORT',
      });
    render(
      <AntdApp>
        <ProductTreePage />
      </AntdApp>,
    );
    await screen.findByTestId('coverage-view-mode');
    fireEvent.click(screen.getByText('明细表格'));
    fireEvent.click(await screen.findByTestId('add-link-row-btn'));
    await screen.findByTestId('admin-dirty-bar');

    const importTrigger = screen.getByRole('button', { name: '导入 链接运营表' });
    fireEvent.click(importTrigger);
    fireEvent.mouseDown(await screen.findByRole('combobox', { name: '导入表' }));
    fireEvent.click(await screen.findByTitle('产品树'));
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput!, { target: { files: [new File(['a'], 'tree.csv', { type: 'text/csv' })] } });
    const commitBtn = (await screen.findByRole('button', { name: /全部入库/ })) as HTMLButtonElement;
    await waitFor(() => expect(commitBtn.disabled).toBe(false));
    const linkCallsBefore = vi.mocked(fetchAllRows).mock.calls.filter((c) => c[0] === '链接运营表').length;
    const treeCallsBefore = vi.mocked(fetchAllRows).mock.calls.filter((c) => c[0] === '产品树').length;
    fireEvent.click(commitBtn);

    const title = await screen.findByText('导入后刷新产品树？', { selector: '.ant-modal-confirm-title' });
    const dialog = title.closest<HTMLElement>('.ant-modal')!;
    expect(dialog.textContent).toContain('产品树 · 1 处待保存修改');
    expect(dialog.textContent).not.toContain('链接运营表 · 1 处待保存修改');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认刷新' }));

    await waitFor(() => {
      expect(vi.mocked(fetchAllRows).mock.calls.filter((c) => c[0] === '链接运营表').length).toBe(linkCallsBefore + 1);
      expect(vi.mocked(fetchAllRows).mock.calls.filter((c) => c[0] === '产品树').length).toBe(treeCallsBefore + 1);
    });
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());
    fireEvent.transitionEnd(dialog);
    await waitFor(() => expect(document.activeElement).toBe(importTrigger));
  });
});
