// 2026-12-04 审计回归：useDraftRows (C-29, C-18)、TableQuickIO (C-17)、BackupsPage (C-66, C-18)、adminShell.css (C-68)
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';

interface FsLike {
  readFileSync(path: string, encoding: 'utf8'): string;
}
const readAdminShellCss = async (): Promise<string> => {
  const fs = (await import(/* @vite-ignore */ ('node:fs' as string))) as FsLike;
  // vitest（jsdom）里 import.meta.url 是 '/src/…' 形态，解析不成磁盘路径——按进程工作目录（pricelens/）读
  const cwd = (globalThis as unknown as { process: { cwd: () => string } }).process.cwd();
  return fs.readFileSync(`${cwd}/src/pages/admin/adminShell.css`, 'utf8');
};

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    writeRows: vi.fn(async () => ({
      results: [],
      summary: { update: 1, new: 0, unchanged: 0, error: 0 },
      backupId: 'BK-001',
    })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    downloadExport: vi.fn(async () => 'test.xlsx'),
    listBackups: vi.fn(async () => []),
    restoreBackup: vi.fn(async () => ({ restored: ['大促表'], preRestoreBackupId: 'BK-PRE' })),
  };
});

import { useDraftRows } from '../useDraftRows';
import TableQuickIO from '../TableQuickIO';
import BackupsPage from '../BackupsPage';
import { AdminApiError, downloadExport, listBackups, refreshPack, restoreBackup, writeRows } from '../../../data/adminApi';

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

describe('useDraftRows 回归（C-29 / C-18）', () => {
  it('草稿使用原始查询的版本，只有本次成功写入才推进版本', async () => {
    const { result } = renderHook(() => useDraftRows('大促表'));
    const row = { 行ID: 'M0000001', 促销名: '旧名' };
    act(() => result.current.setBase([row], 'first'));
    vi.mocked(writeRows).mockResolvedValueOnce({
      results: [], summary: { update: 1, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-01', tablesVersion: 'second',
    });
    for (const version of ['first', 'second']) {
      act(() => result.current.edit(row.行ID, { 促销名: version }));
      await act(async () => { await result.current.save('改名'); });
      expect(writeRows).toHaveBeenLastCalledWith('大促表', [{ ...row, 促销名: version }], [], '改名', { expectedVersion: version });
    }
  });

  it('C-29: edit 改回原值后不再计未保存', () => {
    const { result } = renderHook(() => useDraftRows('大促表'));
    act(() => {
      result.current.setBase([{ 行ID: 'M0000001', 促销名: '圣诞季' }]);
    });
    expect(result.current.count).toBe(0);

    act(() => {
      result.current.edit('M0000001', { 促销名: '黑五' });
    });
    expect(result.current.count).toBe(1);
    expect(result.current.dirtyKeys.has('M0000001')).toBe(true);

    act(() => {
      result.current.edit('M0000001', { 促销名: '圣诞季' });
    });
    expect(result.current.count).toBe(0);
    expect(result.current.dirtyKeys.has('M0000001')).toBe(false);
  });

  it('C-29: 默认空 opts 重渲染时 save 引用保持稳定', () => {
    const { result, rerender } = renderHook(() => useDraftRows('大促表'));
    const save1 = result.current.save;
    rerender();
    expect(result.current.save).toBe(save1);
  });

  it('C-29 / C-18: save 成功后立即清空草稿并回传 refreshPack 结果', async () => {
    vi.mocked(refreshPack).mockResolvedValueOnce({ ok: false, reason: '数据包接口返回 500' });
    const { result } = renderHook(() => useDraftRows('大促表'));
    act(() => {
      result.current.setBase([{ 行ID: 'M0000001', 促销名: '旧名' }]);
      result.current.add({ 促销名: '新档期' });
    });
    expect(result.current.count).toBe(1);

    let out: Awaited<ReturnType<typeof result.current.save>> | undefined;
    await act(async () => {
      out = await result.current.save('测试保存');
    });

    expect(out?.ok).toBe(true);
    expect(out?.refreshed).toEqual({ ok: false, reason: '数据包接口返回 500' });
    // 未调用外部 setBase 时钩子自身也已清空草稿，避免二次保存重复插行
    expect(result.current.count).toBe(0);
    expect(result.current.dirtyKeys.size).toBe(0);
    expect(result.current.deleted.size).toBe(0);
    expect(writeRows).toHaveBeenCalledTimes(1);
  });
});

describe('TableQuickIO 导出走 downloadExport（C-17）', () => {
  it('导出失败（401）时调用 downloadExport 并提示错误，不跳转页面', async () => {
    vi.mocked(downloadExport).mockRejectedValueOnce(new AdminApiError(401, '登录已失效，请重新登录'));
    render(
      <AntdApp>
        <TableQuickIO table="大促表" canEdit />
      </AntdApp>,
    );
    fireEvent.click(screen.getByRole('button', { name: '导出 大促表' }));
    const xlsxItem = await screen.findByText('导出全表数据（xlsx）');
    fireEvent.click(xlsxItem);

    await waitFor(() => {
      expect(downloadExport).toHaveBeenCalledWith(expect.stringContaining('/api/tables/'), '大促表.xlsx');
    });
    await waitFor(() => {
      expect(document.body.textContent).toContain('登录已失效，请重新登录');
    });
  });
});

describe('BackupsPage 回归（C-66 / C-18）', () => {
  it('C-66: listBackups 失败后停止加载态并支持点击重试恢复', async () => {
    vi.mocked(listBackups)
      .mockRejectedValueOnce(new Error('无法连接服务器'))
      .mockResolvedValueOnce([{ id: 'BK-2026', reason: '管理台-大促表', operator: 'admin', time: '2026-12-04T01:00:00', tables: { 大促表: 10 } }]);

    render(
      <AntdApp>
        <BackupsPage canEdit />
      </AntdApp>,
    );

    await waitFor(() => {
      expect(screen.getByText('无法连接服务器')).toBeTruthy();
    });
    // 表格不再处于 loading 旋转状态
    expect(document.querySelector('.ant-spin-spinning')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => {
      expect(screen.getByText('管理台-大促表')).toBeTruthy();
    });
  });

  it('C-18: 恢复后 refreshPack 失败时给出刷新失败提示而非静默忽略', async () => {
    vi.mocked(listBackups).mockResolvedValue([
      { id: 'BK-2026', reason: '管理台-大促表', operator: 'admin', time: '2026-12-04T01:00:00', tables: { 大促表: 10 } },
    ]);
    vi.mocked(restoreBackup).mockResolvedValueOnce({ restored: ['大促表'], preRestoreBackupId: 'BK-PRE' });
    vi.mocked(refreshPack).mockResolvedValueOnce({ ok: false, reason: '数据包接口返回 500' });

    render(
      <AntdApp>
        <BackupsPage canEdit />
      </AntdApp>,
    );

    const restoreBtn = await screen.findByRole('button', { name: '恢复到此' });
    fireEvent.click(restoreBtn);
    const confirmBtn = await screen.findAllByRole('button', { name: '恢复到此' });
    fireEvent.click(confirmBtn[confirmBtn.length - 1]);

    await waitFor(() => {
      expect(restoreBackup).toHaveBeenCalledWith('BK-2026', { alsoPublish: true });
    });
    await waitFor(() => {
      expect(document.body.textContent).toContain('但图表数据刷新失败');
    });
  });
});

describe('adminShell.css 窄屏折叠态首组标题（C-68）', () => {
  it('C-68: 900px 媒体查询内用同优先级选择器恢复第一个分组标题 display: block', async () => {
    const adminShellCss = await readAdminShellCss();
    const mediaIdx = adminShellCss.indexOf('@media (max-width: 900px)');
    expect(mediaIdx).toBeGreaterThan(-1);
    const mediaBlock = adminShellCss.slice(mediaIdx);
    expect(mediaBlock).toContain(".lpl-admin-rail[data-collapsed='true'] .lpl-admin-rail-group:first-of-type .lpl-admin-rail-heading");
    expect(mediaBlock).toContain('display: block');
  });
});
