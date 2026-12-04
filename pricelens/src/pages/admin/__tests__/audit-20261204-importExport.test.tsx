// 2026-12-04 审计回归：ImportExportPage（C-15 / C-16 / C-17 / C-18 / C-19）
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';

const h = vi.hoisted(() => ({
  role: 'admin' as 'admin' | 'operator' | 'viewer' | null,
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../access/role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../access/role')>();
  return {
    ...actual,
    useRole: vi.fn(() => h.role),
    canRestoreBackups: vi.fn((r?: string | null) => (r ?? h.role) === 'admin'),
  };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    importFile: vi.fn(),
    queryTable: vi.fn(async () => ({ total: 10, rows: [], columns: [] })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    restoreBackup: vi.fn(async () => ({ restored: ['大促表'], preRestoreBackupId: 'BK-PRE' })),
    downloadExport: vi.fn(async () => '大促表.xlsx'),
  };
});

import OtherTablesIO, { ImportPanel } from '../ImportExportPage';
import { AdminApiError, downloadExport, importFile, refreshPack, restoreBackup, type ImportResult } from '../../../data/adminApi';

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
  h.role = 'admin';
});

afterEach(() => {
  cleanup();
});

const uploadFile = (name = 'test.csv') => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input).not.toBeNull();
  const f = new File(['a,b\n1,2'], name, { type: 'text/csv' });
  fireEvent.change(input!, { target: { files: [f] } });
  return f;
};

describe('ImportExportPage 审计回归', () => {
  it('C-15: 整表替换模式存在错误行时禁用「只导入通过的行」并给出警示', async () => {
    vi.mocked(importFile).mockResolvedValue({
      results: [
        { line: 2, rowId: 'M0000001', status: 'update', reasons: [], suggestions: [] },
        { line: 3, rowId: 'M0000002', status: 'error', reasons: ['日期格式不对'], suggestions: [] },
      ],
      summary: { update: 1, new: 0, unchanged: 0, error: 1 },
      backupId: null,
      dryRun: true,
    });

    render(
      <AntdApp>
        <ImportPanel tables={['大促表']} canEdit />
      </AntdApp>,
    );

    fireEvent.click(screen.getByLabelText('整表替换'));
    uploadFile();

    const partialBtn = await screen.findByRole('button', { name: /只导入通过的/ });
    expect((partialBtn as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('整表替换模式不支持只导入通过的行');
  });

  it('C-16: operator 角色导入完成后不显示必然失败的撤销按钮，改给管理员提示', async () => {
    h.role = 'operator';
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
        backupId: 'BK-OP-1',
      });

    render(
      <AntdApp>
        <ImportPanel tables={['大促表']} canEdit />
      </AntdApp>,
    );

    uploadFile();
    const commitBtn = await screen.findByRole('button', { name: /全部入库/ });
    fireEvent.click(commitBtn);

    await screen.findByText('导入完成');
    expect(screen.queryByRole('button', { name: /撤销这次导入/ })).toBeNull();
    expect(document.body.textContent).toContain('撤销需管理员在「备份恢复」操作');
  });

  it('C-16: 撤销接口失败时捕获并提示错误，不静默挂起', async () => {
    h.role = 'admin';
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
        backupId: 'BK-ADMIN-1',
      });
    vi.mocked(restoreBackup).mockRejectedValueOnce(new AdminApiError(403, '仅系统管理员可访问该功能'));

    render(
      <AntdApp>
        <ImportPanel tables={['大促表']} canEdit />
      </AntdApp>,
    );

    uploadFile();
    fireEvent.click(await screen.findByRole('button', { name: /全部入库/ }));
    fireEvent.click(await screen.findByRole('button', { name: /撤销这次导入/ }));
    fireEvent.click(await screen.findByRole('button', { name: '撤销导入' }));

    await waitFor(() => {
      expect(restoreBackup).toHaveBeenCalledWith('BK-ADMIN-1');
    });
    await waitFor(() => {
      expect(document.body.textContent).toContain('仅系统管理员可访问该功能');
    });
  });

  it('C-17: 其他表模板导出走 downloadExport，失败时弹窗提示', async () => {
    vi.mocked(downloadExport).mockRejectedValueOnce(new AdminApiError(401, '登录已失效，请重新登录'));
    render(
      <AntdApp>
        <OtherTablesIO open onClose={() => {}} canEdit />
      </AntdApp>,
    );
    const exportBtn = await screen.findByTestId('export-other-tables');
    // 不再使用直连 href
    expect(exportBtn.getAttribute('href')).toBeNull();
    fireEvent.click(exportBtn);

    await waitFor(() => {
      expect(downloadExport).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(document.body.textContent).toContain('登录已失效，请重新登录');
    });
  });

  it('C-18: 导入后 refreshPack 失败时提示图表数据刷新失败，不提示已刷新', async () => {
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
        backupId: 'BK-500',
      });
    vi.mocked(refreshPack).mockResolvedValueOnce({ ok: false, reason: '数据包接口返回 500' });

    render(
      <AntdApp>
        <ImportPanel tables={['大促表']} canEdit />
      </AntdApp>,
    );

    uploadFile();
    fireEvent.click(await screen.findByRole('button', { name: /全部入库/ }));

    await waitFor(() => {
      expect(document.body.textContent).toContain('但图表数据刷新失败');
    });
    expect(document.body.textContent).not.toContain('价格走势已刷新');
  });

  it('C-19: 校验在途时切表，旧表迟到的校验结果被丢弃', async () => {
    let resolveOld!: (v: ImportResult) => void;
    vi.mocked(importFile).mockImplementationOnce(
      () =>
        new Promise<ImportResult>((res) => {
          resolveOld = res;
        }),
    );

    render(
      <AntdApp>
        <ImportPanel tables={['大促表', '对标表']} canEdit />
      </AntdApp>,
    );

    uploadFile('promo.csv');
    // 在途校验期间切到另一张表
    const select = screen.getByRole('combobox', { name: '导入表' });
    fireEvent.mouseDown(select);
    const targetOption = await screen.findByTitle('对标表');
    fireEvent.click(targetOption);

    // 切表后旧表结果迟到落地
    resolveOld({
      results: [{ line: 2, rowId: 'M0000001', status: 'update', reasons: [], suggestions: [] }],
      summary: { update: 1, new: 0, unchanged: 0, error: 0 },
      backupId: null,
      dryRun: true,
    });

    await waitFor(() => {
      expect(screen.queryByTestId('import-result')).toBeNull();
    });
    // 拖拽区不再锁死在 busy 状态
    expect(document.body.textContent).toContain('把导出的模板改好后拖到这里');
  });
});
