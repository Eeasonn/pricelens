// @vitest-environment jsdom
// 2026-12-04 审计回归：BackupsPage（C-67）
//  · 恢复确认框写明「整表替换、之后的改动都会丢失」，并逐表列出 当前 N 行 → 恢复后 M 行；
//  · 列表的「原因」改叫「触发操作」（备份是那次操作之前的状态）；筛选控件有无障碍名称。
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
    listBackups: vi.fn(),
    listTableCounts: vi.fn(),
    restoreBackup: vi.fn(),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
  };
});

import BackupsPage from '../BackupsPage';
import { listBackups, listTableCounts, restoreBackup } from '../../../data/adminApi';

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
  vi.mocked(listBackups).mockResolvedValue([
    { id: 'BK-20261204-1', reason: '管理台-大促表（1 处）', operator: 'admin', time: '2026-12-04T01:00:00', tables: { 大促表: 170, 对标表: 919 } },
  ]);
  vi.mocked(listTableCounts).mockResolvedValue({ 大促表: 172, 对标表: 919 });
  vi.mocked(restoreBackup).mockResolvedValue({ restored: ['大促表', '对标表'], preRestoreBackupId: 'BK-PRE' });
});

afterEach(() => cleanup());

describe('C-67 · 备份恢复页', () => {
  it('恢复确认框：整表替换、之后改动丢失、逐表行数对照', async () => {
    render(
      <AntdApp>
        <BackupsPage canEdit />
      </AntdApp>,
    );
    await screen.findByText('管理台-大促表（1 处）');
    expect(screen.getByText('触发操作')).toBeTruthy();
    expect(screen.queryByText('原因')).toBeNull();
    // antd Select 把 aria-label 同时给到容器与输入框：只验「有无障碍名称」
    expect(screen.getAllByLabelText('按涉及表筛选').length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText('按操作者筛选').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('搜索备份')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '恢复到此' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('这是「管理台-大促表（1 处）」操作之前的内容');
    expect(dialog.textContent).toContain('这之后在表上的所有改动都会丢失（包括别人做的）');
    const counts = within(dialog).getByTestId('backup-restore-rowcounts').textContent;
    expect(counts).toContain('大促表：172 行 → 恢复后 170 行');
    expect(counts).toContain('对标表：919 行 → 恢复后 919 行');
    expect(restoreBackup).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: '恢复到此' }));
    await waitFor(() => expect(restoreBackup).toHaveBeenCalledWith('BK-20261204-1', { alsoPublish: true }));
  });

  it('读不到当前行数时确认框仍可用（只显示恢复后的行数）', async () => {
    vi.mocked(listTableCounts).mockResolvedValue(null);
    render(
      <AntdApp>
        <BackupsPage canEdit />
      </AntdApp>,
    );
    await screen.findByText('管理台-大促表（1 处）');
    fireEvent.click(screen.getByRole('button', { name: '恢复到此' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('backup-restore-rowcounts').textContent).toContain('大促表：恢复后 170 行');
  });
});
