// @vitest-environment jsdom
// 2026-12-04 审计回归：MasterTablesPage 的 C-56 / C-59（2026-12-07 收敛为 3 个基础表页签）
//  · 删除国家、改已有国家的编码前提示价格主表里的受影响行数；国家默认平台仅保留基础元数据列（C-56）；
//  · 只保留 国家默认平台 / 档位阶梯 / 时间匹配 三页签，链接运营表与销量表已移出（C-59）；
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
import { dimRegion } from '../../../data';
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

const countryRows: TableRow[] = [
  {
    行ID: 'C0000001',
    国家编码: firstCc,
    国家名: '测试国',
    默认平台: 'NOON',
  },
];
const tierRows: TableRow[] = [
  { 行ID: 'G0000001', 产业: '手机', 档位: '<200 / 200+', '分界点(美元)': '200' },
];

beforeEach(() => {
  vi.clearAllMocks();
  sessionStore.clear();
  vi.mocked(fetchAllRows).mockImplementation(async (table) => {
    const rows = table === '国家默认平台' ? countryRows : table === '档位阶梯' ? tierRows : [];
    return { total: rows.length, rows: rows.map((r) => ({ ...r })), columns: [] };
  });
  vi.mocked(queryTable).mockResolvedValue({ total: 1234, rows: [], columns: [] });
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

  it('国家默认平台仅展示基础元数据列（无 区域 / 币种 / 默认主品·* 列）', async () => {
    await renderPage();
    expect(screen.getByText('测试国')).toBeTruthy();
    expect(screen.getByText('NOON')).toBeTruthy();
    expect(screen.queryByText('区域')).toBeNull();
    expect(screen.queryByText('币种')).toBeNull();
    expect(screen.queryByLabelText('主品·手机')).toBeNull();
    expect(screen.queryByText(/主品·手机/)).toBeNull();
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
  it('仅保留 国家默认平台 / 档位阶梯 / 时间匹配 三个页签', async () => {
    await renderPage();
    const seg = screen.getByLabelText('基础表切换');
    expect(within(seg).getByText('国家默认平台')).toBeTruthy();
    expect(within(seg).getByText('档位阶梯')).toBeTruthy();
    expect(within(seg).getByText('时间匹配')).toBeTruthy();
    expect(within(seg).queryByText('链接运营表')).toBeNull();
    expect(within(seg).queryByText('销量表')).toBeNull();
  });

  it('子页记在标签页级存储里：切到档位阶梯后重新进入仍是档位阶梯', async () => {
    await renderPage();
    await clickTab('档位阶梯');
    await screen.findByText('200');
    expect(sessionStore.get('LPL3.admin.masterTab')).toBe('档位阶梯');
    cleanup();

    render(
      <AntdApp>
        <MasterTablesPage canEdit />
      </AntdApp>,
    );
    await screen.findByText('200');
    expect(screen.queryByText('测试国')).toBeNull();
  });
});
