// @vitest-environment jsdom
// 2026-12-07 对比品牌配置（6 列：排序 / 品牌 / 产业默认不带国家）审计回归
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { TableRow } from '../../../data/adminApi';

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchAllRows: vi.fn(),
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 2, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-B-1' })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    importFile: vi.fn(),
  };
});

import BrandOrderPage from '../BrandOrderPage';
import { dimProduct, dimRegion } from '../../../data';
import { fetchAllRows, refreshPack, writeRows } from '../../../data/adminApi';
import { brandLabelOf } from '../../../components/BrandMark';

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

const firstCc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? 'AE';

const compBrands = [...new Set(dimProduct.filter((p) => !p.is_own && p.industry === 'phone').map((p) => p.brand))].sort();
const [b1, b2, b3] = compBrands;

const rows: TableRow[] = [
  { 行ID: 'D0000001', 国家编码: firstCc, 产业: '手机', 排序: '1', 品牌: b1, 备注: '第一顺位' },
  { 行ID: 'D0000002', 国家编码: firstCc, 产业: '手机', 排序: '2', 品牌: b2, 备注: '第二顺位' },
  { 行ID: 'D0000003', 国家编码: '', 产业: '手机', 排序: '1', 品牌: b3, 备注: '手机产业默认' },
  { 行ID: 'D0000004', 国家编码: firstCc, 产业: '平板', 排序: '1', 品牌: b2, 备注: '平板顺位' },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchAllRows).mockResolvedValue({ total: rows.length, rows: rows.map((r) => ({ ...r })), columns: [] });
  vi.mocked(refreshPack).mockResolvedValue({ ok: true, reason: null });
});

afterEach(() => cleanup());

const renderPage = async (): Promise<void> => {
  render(
    <AntdApp>
      <BrandOrderPage canEdit />
    </AntdApp>,
  );
  await screen.findByText('共 3 / 4 条配置（手机）');
};

describe('C-61 · 对比品牌顺序页', () => {
  it('默认看「手机」含国家配置与产业默认；切到「仅产业默认（不带国家）」只显示产业默认行，且尾随未配品牌字母序预览', async () => {
    await renderPage();
    expect(screen.getByText('第一顺位')).toBeTruthy();
    expect(screen.getByText('手机产业默认')).toBeTruthy();
    expect(screen.queryByText('平板顺位')).toBeNull();
    expect(screen.getByTestId('brand-order-effective-preview').textContent).toContain(brandLabelOf(b3));

    fireEvent.mouseDown(screen.getByRole('combobox', { name: '按国家筛选' }));
    fireEvent.click(await screen.findByTitle('仅产业默认（不带国家）'));
    await screen.findByText('共 1 / 4 条配置（手机）');
    expect(screen.getByText('手机产业默认')).toBeTruthy();
    expect(screen.queryByText('第一顺位')).toBeNull();
  });

  it('上移调序只改草稿并标未保存；保存时写回更新后的「排序」列', async () => {
    await renderPage();
    const row2 = document.querySelector<HTMLElement>('tr[data-row-key="D0000002"]')!;
    const upBtn = within(row2).getByRole('button', { name: '上移' });
    fireEvent.click(upBtn);

    await screen.findByTestId('admin-dirty-bar');
    expect(screen.getAllByText('未保存').length).toBeGreaterThanOrEqual(1);
    expect(writeRows).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(1));
    expect(vi.mocked(writeRows).mock.calls[0][1]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ 行ID: 'D0000002', 排序: '1', 品牌: b2 }),
        expect.objectContaining({ 行ID: 'D0000001', 排序: '2', 品牌: b1 }),
      ]),
    );
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());
  });

  it('「新增顺位」继承当前产业筛选并自增排序，新行在默认筛选下可见', async () => {
    await renderPage();
    fireEvent.click(screen.getByTestId('brand-order-add-btn'));
    await screen.findByText('新增');
    expect(screen.getByText('共 4 / 5 条配置（手机）')).toBeTruthy();
  });
});
