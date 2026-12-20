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
const firstCountryName = dimRegion.find((r) => r.country_code === firstCc)?.country_name ?? firstCc;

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

const activeConfirmTitle = (text: string): HTMLElement | undefined =>
  Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-confirm-title')).find(
    (el) => el.textContent === text && !el.closest('.ant-modal')?.className.includes('leave'),
  );

describe('C-56 · 国家默认平台的保护与提示', () => {
  it('单国删除前包含运营台和补采的全部引用，按各表实际国家列查询', async () => {
    vi.mocked(queryTable).mockImplementation(async (table) => ({
      total: ({ 补采任务: 1, 采后确认表: 2, 产品提议表: 3 } as Record<string, number>)[table] ?? 0,
      rows: [], columns: [],
    }));
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    const dialog = await screen.findByRole('dialog');
    for (const [table, count] of [['补采任务', 1], ['采后确认表', 2], ['产品提议表', 3]] as const) {
      expect(dialog.textContent).toContain(`${table} ${count} 行`);
      expect(queryTable).toHaveBeenCalledWith(table, {
        filters: { [table === '补采任务' ? '国家编码' : '国家']: firstCc }, limit: 1,
      });
    }
    fireEvent.click(within(dialog).getByRole('button', { name: /取\s*消/ }));
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
  });

  it('任一引用表读取失败时保留原国家，不把失败误认为零条', async () => {
    vi.mocked(queryTable).mockRejectedValue(new Error('临时不可用'));
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect((await screen.findByTestId('country-ref-blocked-alert')).textContent).toContain('未能核对');
    expect(screen.getByText('测试国')).toBeTruthy();
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
  });

  it('删除已有国家：价格主表仍有引用时前置拦截并提示行数，不进入脏草稿', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    const alert = await screen.findByTestId('country-ref-blocked-alert');
    expect(alert.textContent).toContain('价格主表里有 1,234 行数据');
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

  it('改已有国家的编码：价格主表仍有引用时保存前前置拦截并提示受影响行数', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: '编辑国家 测试国' }));
    const codeInput = await screen.findByLabelText('国家编码');
    fireEvent.change(codeInput, { target: { value: 'ZZ' } });
    expect(screen.getAllByText('待保存').length).toBeGreaterThanOrEqual(1);
    fireEvent.click(within(await screen.findByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));
    const alert = await screen.findByTestId('country-ref-blocked-alert');
    expect(alert.textContent).toContain(`国家编码「${firstCc}」被改成「ZZ」`);
    expect(writeRows).not.toHaveBeenCalled();
  });

  it('单国删除只有配置表引用：应用内弹窗披露表名与行数，取消保留，确认仅暂存一次删除', async () => {
    vi.mocked(queryTable).mockImplementation(async (table) => ({
      total: table === '对标表' ? 15 : table === '大促表' ? 8 : 0,
      rows: [],
      columns: [],
    }));
    await renderPage();
    const addCountryButton = screen.getByRole('button', { name: /新增国家/ });
    const deleteBtn = screen.getByRole('button', { name: '删除' });
    deleteBtn.focus();
    fireEvent.click(deleteBtn);

    const title = await screen.findByText(`删除国家「${firstCountryName}」？`, { selector: '.ant-modal-confirm-title' });
    const dialog = title.closest<HTMLElement>('.ant-modal')!;
    expect(dialog.textContent).toContain('对标表 15 行');
    expect(dialog.textContent).toContain('大促表 8 行');
    expect(dialog.textContent).toContain('移除国家配置后请同步清理关联配置行');
    const cancel = within(dialog).getByRole('button', { name: /取\s*消/ });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    fireEvent.click(cancel);
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
    expect(screen.getByText('测试国')).toBeTruthy();
    fireEvent.transitionEnd(document.querySelector('.ant-modal')!);
    await waitFor(() => expect(document.activeElement).toBe(deleteBtn));

    fireEvent.click(deleteBtn);
    await waitFor(() => expect(activeConfirmTitle(`删除国家「${firstCountryName}」？`)).toBeTruthy());
    const reopened = activeConfirmTitle(`删除国家「${firstCountryName}」？`)!.closest<HTMLElement>('.ant-modal')!;
    fireEvent.click(within(reopened).getByRole('button', { name: '确认移除' }));
    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar.textContent).toContain('待保存 1 处');
    fireEvent.transitionEnd(document.querySelector('.ant-modal')!);
    await waitFor(() => expect(document.activeElement).toBe(addCountryButton));
  });

  it('批量移除国家保留配置引用汇总，取消不生成删除草稿', async () => {
    vi.mocked(fetchAllRows).mockImplementation(async (table) => {
      const rows = table === '国家默认平台'
        ? [...countryRows, { 行ID: 'C0000002', 国家编码: 'SA', 国家名: '沙特', 默认平台: 'Amazon' }]
        : table === '档位阶梯' ? tierRows : [];
      return { total: rows.length, rows: rows.map((r) => ({ ...r })), columns: [] };
    });
    vi.mocked(queryTable).mockImplementation(async (table, params) => ({
      total: table === '对标表' ? (params?.filters?.['国家'] === firstCc ? 15 : 8) : 0,
      rows: [],
      columns: [],
    }));
    await renderPage();
    await screen.findByText('沙特');
    const firstRowCheckbox = document.querySelector<HTMLInputElement>('tr[data-row-key="C0000001"] input[type="checkbox"]')!;
    fireEvent.click(firstRowCheckbox);
    const secondRowCheckbox = document.querySelector<HTMLInputElement>('tr[data-row-key="C0000002"] input[type="checkbox"]')!;
    fireEvent.click(secondRowCheckbox);
    expect(document.querySelector<HTMLInputElement>('tr[data-row-key="C0000001"] input[type="checkbox"]')!.checked).toBe(true);
    expect(document.querySelector<HTMLInputElement>('tr[data-row-key="C0000002"] input[type="checkbox"]')!.checked).toBe(true);
    const batchButton = await screen.findByTestId('master-country-batch-del');
    expect(batchButton.textContent).toContain('2');
    fireEvent.click(batchButton);

    const title = await screen.findByText('批量移除 2 个国家？', { selector: '.ant-modal-confirm-title' });
    const dialog = title.closest<HTMLElement>('.ant-modal')!;
    expect(dialog.textContent).toContain('对标表 23 行');
    expect(dialog.textContent).toContain('仍有关联配置行');
    fireEvent.click(within(dialog).getByRole('button', { name: /取\s*消/ }));
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
    expect(screen.getByText('测试国')).toBeTruthy();
    expect(screen.getByText('沙特')).toBeTruthy();

    const addCountryButton = screen.getByRole('button', { name: /新增国家/ });
    await waitFor(() => expect(batchButton.className).not.toContain('ant-btn-loading'));
    fireEvent.click(batchButton);
    await waitFor(() => expect(activeConfirmTitle('批量移除 2 个国家？')).toBeTruthy());
    const reopened = activeConfirmTitle('批量移除 2 个国家？')!.closest<HTMLElement>('.ant-modal')!;
    fireEvent.click(within(reopened).getByRole('button', { name: '确认移除' }));

    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar.textContent).toContain('待保存 2 处');
    expect(screen.queryByTestId('master-country-batch-del')).toBeNull();
    expect(writeRows).not.toHaveBeenCalled();
    fireEvent.transitionEnd(document.querySelector('.ant-modal')!);
    await waitFor(() => expect(document.activeElement).toBe(addCountryButton));
  });

  it('改编码只有配置表引用：说明原编码影响范围，取消不写入，确认后只保存一次', async () => {
    vi.mocked(queryTable).mockImplementation(async (table) => ({
      total: table === '对标表' ? 15 : 0,
      rows: [],
      columns: [],
    }));
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: '编辑国家 测试国' }));
    const codeInput = await screen.findByLabelText('国家编码');
    fireEvent.change(codeInput, { target: { value: 'ZZ' } });
    fireEvent.click(within(await screen.findByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));

    const title = await screen.findByText('保存国家编码变更？', { selector: '.ant-modal-confirm-title' });
    const dialog = title.closest<HTMLElement>('.ant-modal')!;
    expect(dialog.textContent).toContain(`国家编码「${firstCc}」→「ZZ」`);
    expect(dialog.textContent).toContain('对标表 15 行');
    expect(dialog.textContent).toContain(`仍使用原编码 ${firstCc}`);
    fireEvent.click(within(dialog).getByRole('button', { name: /取\s*消/ }));
    expect(writeRows).not.toHaveBeenCalled();
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    await waitFor(() => {
      const saveButton = within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ });
      expect(saveButton.className).not.toContain('ant-btn-loading');
    });

    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => {
      const titles = screen.getAllByText('保存国家编码变更？', { selector: '.ant-modal-confirm-title' });
      expect(titles.some((el) => el !== title)).toBe(true);
    });
    const reopenedTitles = screen.getAllByText('保存国家编码变更？', { selector: '.ant-modal-confirm-title' });
    const reopenedTitle = reopenedTitles[reopenedTitles.length - 1];
    const reopened = reopenedTitle.closest<HTMLElement>('.ant-modal')!;
    fireEvent.click(within(reopened).getByRole('button', { name: '确认保存' }));
    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(1));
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
