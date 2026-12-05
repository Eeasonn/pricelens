// @vitest-environment jsdom
// 2026-12-04 审计回归：MasterTablesPage 的 C-56 / C-59
//  · 删除国家、改已有国家的编码前提示价格主表里的受影响行数；默认主品不是产品树型号时保存前提示（C-56）；
//  · 监控链接超过 3 个时可以展开看全部（C-59）；
//  · 子页记在本机标签页级存储里，刷新后回到原来的子页（C-59）。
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
    fetchAllRows: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    queryTable: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 1, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-M-1' })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    importFile: vi.fn(),
  };
});

import MasterTablesPage from '../MasterTablesPage';
import { dimProduct, dimRegion } from '../../../data';
import { fetchAllRows, queryTable, writeRows } from '../../../data/adminApi';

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

// 本机 Node 的 window.sessionStorage 是实验性访问器（取出来 undefined）：装一份内存实现
const sessionStore = new Map<string, string>();
Object.defineProperty(window, 'sessionStorage', {
  configurable: true,
  writable: true,
  value: {
    get length(): number {
      return sessionStore.size;
    },
    getItem: (k: string): string | null => sessionStore.get(k) ?? null,
    setItem: (k: string, v: string): void => {
      sessionStore.set(k, String(v));
    },
    removeItem: (k: string): void => {
      sessionStore.delete(k);
    },
    clear: (): void => {
      sessionStore.clear();
    },
  },
});

const firstCc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? 'AE';
const ownModel = dimProduct.find((p) => p.is_own && p.industry === 'phone')?.model_name ?? 'Mate 80 Pro';

const countryRows: TableRow[] = [
  {
    行ID: 'D0000001',
    国家编码: firstCc,
    国家名: '测试国',
    区域: '',
    币种: '',
    默认平台: 'NOON',
    '默认主品·手机': ownModel,
    '默认主品·平板': '',
    '默认主品·穿戴': '',
    '默认主品·音频': '',
    '默认主品·IoT': '',
    '默认主品·PC': '',
  },
];
const linkRows: TableRow[] = [
  { 行ID: 'L0000001', 国家: firstCc, 产业: '手机', 平台: 'NOON', 品牌: 'XIAOMI', 型号: '15', 配置1: '12+256', 配置2: '', 配置3: '', 配置4: '', '次要配置·网络制式': '', '次要配置·材质': '', 采集行数: '5',
    ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`链接${i + 1}`, `https://example.test/${i + 1}`])) },
];

beforeEach(() => {
  vi.clearAllMocks();
  sessionStore.clear();
  vi.mocked(fetchAllRows).mockImplementation(async (table) => {
    const rows = table === '国家默认平台' ? countryRows : table === '链接运营表' ? linkRows : [];
    return { total: rows.length, rows: rows.map((r) => ({ ...r })), columns: [] };
  });
  vi.mocked(queryTable).mockImplementation(async (table) =>
    table === '链接运营表' ? { total: linkRows.length, rows: linkRows.map((r) => ({ ...r })), columns: [] } : { total: 1234, rows: [], columns: [] },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const renderPage = async (): Promise<void> => {
  render(
    <AntdApp>
      <MasterTablesPage canEdit />
    </AntdApp>,
  );
  // 国家列默认只读显示中文国名（ISO 编码放悬停）
  await screen.findByText('测试国', undefined, { timeout: 8000 });
};

const clickTab = async (label: string): Promise<void> => {
  fireEvent.click(within(screen.getByLabelText('基础表切换')).getByText(label, { selector: '.ant-segmented-item-label' }));
};

describe('C-56 · 国家默认平台的保护与提示', () => {
  it('删除已有国家前提示价格主表里的行数；取消则不移除', async () => {
    await renderPage();
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
    expect(confirmSpy.mock.calls[0][0]).toContain('价格主表里有 1,234 行数据');
    expect(screen.getByText('测试国')).toBeTruthy();
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
  });

  it('默认主品不是产品树里的型号：保存前提示，确认后才写表', async () => {
    await renderPage();
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: '编辑主品·手机' }));
    const mainInput = await screen.findByLabelText('主品·手机');
    fireEvent.change(mainInput, { target: { value: '不存在的型号 X' } });
    fireEvent.blur(mainInput);
    fireEvent.click(within(await screen.findByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
    expect(confirmSpy.mock.calls[0][0]).toContain('不是产品树里的型号');
    expect(writeRows).not.toHaveBeenCalled();

    confirmSpy.mockReturnValueOnce(true);
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(1));
  });

  it('改已有国家的编码：保存前提示受影响行数', async () => {
    await renderPage();
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: '编辑国家 测试国' }));
    const codeInput = await screen.findByLabelText('国家编码');
    fireEvent.change(codeInput, { target: { value: 'ZZ' } });
    fireEvent.click(within(await screen.findByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
    expect(confirmSpy.mock.calls[0][0]).toContain(`国家编码「${firstCc}」被改成「ZZ」`);
    expect(writeRows).not.toHaveBeenCalled();
  });
});

describe('C-59 · 国家与基础表页', () => {
  it('监控链接超过 3 个：默认显示 3 个，点「展开」看全部', async () => {
    await renderPage();
    await clickTab('链接运营表');
    await waitFor(() => expect(screen.getByText('展开其余 2 个')).toBeTruthy());
    expect(screen.getByText('链接3')).toBeTruthy();
    expect(screen.queryByText('链接4')).toBeNull();
    fireEvent.click(screen.getByText('展开其余 2 个'));
    expect(screen.getByText('链接5')).toBeTruthy();
    expect(screen.getByText('收起')).toBeTruthy();
  });

  it('子页记在标签页级存储里：切到销量表后重新进入仍是销量表', async () => {
    await renderPage();
    await clickTab('销量表');
    await screen.findByPlaceholderText('搜索品牌 / 型号 / 来源');
    expect(sessionStore.get('LPL3.admin.masterTab')).toBe('销量表');
    cleanup();

    render(
      <AntdApp>
        <MasterTablesPage canEdit />
      </AntdApp>,
    );
    await screen.findByPlaceholderText('搜索品牌 / 型号 / 来源');
    expect(screen.queryByLabelText('主品·手机')).toBeNull();
  });
});
