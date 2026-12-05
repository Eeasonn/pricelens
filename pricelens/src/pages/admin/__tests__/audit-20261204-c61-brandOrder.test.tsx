// @vitest-environment jsdom
// 2026-12-04 审计回归：BrandOrderPage（C-61）——此前本页没有任何用例（只在别的套件里被 mock 成空组件）。
//  · 默认只看「手机」；通配规则在「默认通配」下才出现；
//  · 上移 / 下移 / 移除改的是草稿（出未保存标记），保存才写表；
//  · 「新增规则」继承当前国家 / 产业筛选，新行不会被默认筛选滤掉（C-60）。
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
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 1, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-B-1' })),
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
  { 行ID: 'C0000001', 国家编码: firstCc, 产业: '手机', 品牌顺序: `${b1}、${b2}、${b3}`, 备注: '' },
  { 行ID: 'C0000002', 国家编码: firstCc, 产业: '平板', 品牌顺序: `${b2}、${b1}`, 备注: '' },
  { 行ID: 'C0000003', 国家编码: '', 产业: '', 品牌顺序: `${b3}、${b1}`, 备注: '全局兜底' },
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
  await screen.findByText('共 1 / 3 条规则');
};

describe('C-61 · 对比品牌顺序页', () => {
  it('默认只看手机规则；切到「默认通配」才出现全局规则', async () => {
    await renderPage();
    expect(screen.queryByText('全局兜底')).toBeNull();
    // 芯片不再常驻 3 图标，支持拖拽与键盘方向键调序
    expect(screen.getByRole('listitem', { name: new RegExp(`^${brandLabelOf(b2)}，`) })).toBeTruthy();
    expect(screen.getByRole('listitem', { name: new RegExp(`^${brandLabelOf(b1)}，`) })).toBeTruthy();

    fireEvent.mouseDown(screen.getByRole('combobox', { name: '按产业筛选' }));
    fireEvent.click(await screen.findByTitle('默认通配'));
    await screen.findByText('全局兜底');
    expect(screen.getByText('共 1 / 3 条规则')).toBeTruthy();
  });

  it('芯片调序只改草稿并标未保存；保存时写回的是调好顺序的字符串', async () => {
    await renderPage();
    const chipB2 = screen.getByRole('listitem', { name: new RegExp(`^${brandLabelOf(b2)}，`) });
    fireEvent.keyDown(chipB2, { key: 'ArrowLeft' });
    await screen.findByTestId('admin-dirty-bar');
    expect(screen.getByText('未保存')).toBeTruthy();
    expect(writeRows).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(1));
    expect(vi.mocked(writeRows).mock.calls[0][1][0]).toMatchObject({ 行ID: 'C0000001', 品牌顺序: `${b2}、${b1}、${b3}` });
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());
  });

  it('「新增规则」继承当前产业筛选，新行在默认筛选下可见', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /新增规则/ }));
    await screen.findByText('新增');
    expect(screen.getByText('共 2 / 4 条规则')).toBeTruthy();
  });
});
