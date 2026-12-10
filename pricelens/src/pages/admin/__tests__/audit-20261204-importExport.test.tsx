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
    previewRawPriceFile: vi.fn(),
    applyRawPriceClean: vi.fn(),
    queryTable: vi.fn(async () => ({ total: 10, rows: [], columns: [] })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    restoreBackup: vi.fn(async () => ({ restored: ['大促表'], preRestoreBackupId: 'BK-PRE' })),
    downloadExport: vi.fn(async () => '大促表.xlsx'),
  };
});

import OtherTablesIO, { ImportPanel } from '../ImportExportPage';
import {
  AdminApiError,
  applyRawPriceClean,
  downloadExport,
  importFile,
  previewRawPriceFile,
  refreshPack,
  restoreBackup,
  type ImportResult,
  type RawCleanPreview,
} from '../../../data/adminApi';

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

  it('原始全量表支持增量 / 仅追加 / 整表替换模式切换与整表替换风险确认入库', async () => {
    const basePrev: RawCleanPreview = {
      sheet: '全量数据',
      columns: ['行ID', '周', '型号'],
      columnMapping: [{ source: '型号', target: '型号' }],
      totalRawRows: 4,
      cleanedCount: 4,
      reviewCount: 0,
      updateMode: 'incremental',
      incrementalSummary: {
        totalCleaned: 4,
        insertedNew: 1,
        updatedExisting: 1,
        unchangedExisting: 2,
        skippedExisting: 0,
        duplicateInFile: 0,
      },
      entityCheck: {
        newCountries: [],
        newProducts: [],
        similarProducts: [],
        newPlatforms: [],
        summary: { totalRows: 4, newCountryCount: 0, newProductCount: 0, similarProductCount: 0, newPlatformCount: 0 },
      },
      validationSummary: { update: 1, new: 1, unchanged: 0, error: 0 },
      validationErrors: [],
      cleanedSample: [],
      reviewSample: [],
    };
    vi.mocked(previewRawPriceFile)
      .mockResolvedValueOnce(basePrev)
      .mockResolvedValueOnce({
        ...basePrev,
        updateMode: 'append_only',
        incrementalSummary: { totalCleaned: 4, insertedNew: 1, updatedExisting: 0, unchangedExisting: 0, skippedExisting: 3, duplicateInFile: 0 },
        validationSummary: { update: 0, new: 1, unchanged: 0, error: 0 },
      })
      .mockResolvedValueOnce({
        ...basePrev,
        updateMode: 'replace',
        validationSummary: { update: 0, new: 4, unchanged: 0, error: 0 },
      });
    vi.mocked(applyRawPriceClean).mockResolvedValueOnce({
      results: [],
      summary: { update: 0, new: 4, unchanged: 0, error: 0 },
      backupId: 'BK-RAW-REP',
      updateMode: 'replace',
      incrementalSummary: basePrev.incrementalSummary,
    });

    render(
      <AntdApp>
        <ImportPanel tables={['价格主表']} defaultTable="价格主表" canEdit />
      </AntdApp>,
    );

    fireEvent.click(screen.getByText('原始全量表智能清洗'));
    uploadFile('raw.xlsx');

    await screen.findByTestId('raw-incremental-summary');
    expect(screen.getByTestId('raw-apply-clean').textContent).toContain('2');

    // 切仅追加新行
    fireEvent.click(screen.getByText('仅追加新行'));
    await waitFor(() => expect(previewRawPriceFile).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('raw-apply-clean').textContent).toContain('1');

    // 切整表替换：需勾选确认框后才可提交
    fireEvent.click(screen.getByText('整表替换'));
    await waitFor(() => expect(previewRawPriceFile).toHaveBeenCalledTimes(3));
    const applyBtn = screen.getByTestId('raw-apply-clean') as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('raw-replace-confirm'));
    expect(applyBtn.disabled).toBe(false);
    fireEvent.click(applyBtn);

    await waitFor(() =>
      expect(applyRawPriceClean).toHaveBeenCalledWith(
        expect.any(File),
        expect.objectContaining({ updateMode: 'replace' }),
        expect.objectContaining({ mode: 'replace', updateMode: 'replace', partial: false }),
      ),
    );
    await screen.findByText('导入完成');
  });

  it('原始全量表存在校验错误行时支持局部入库（partial: true）', async () => {
    vi.mocked(previewRawPriceFile).mockResolvedValueOnce({
      sheet: '全量数据',
      columns: ['行ID', '周', '型号'],
      columnMapping: [{ source: '型号', target: '型号' }],
      totalRawRows: 3,
      cleanedCount: 3,
      reviewCount: 0,
      updateMode: 'incremental',
      incrementalSummary: {
        totalCleaned: 3,
        insertedNew: 2,
        updatedExisting: 0,
        unchangedExisting: 0,
        skippedExisting: 0,
        duplicateInFile: 0,
      },
      entityCheck: {
        newCountries: [],
        newProducts: [],
        similarProducts: [],
        newPlatforms: [],
        summary: { totalRows: 3, newCountryCount: 0, newProductCount: 0, similarProductCount: 0, newPlatformCount: 0 },
      },
      validationSummary: { update: 0, new: 2, unchanged: 0, error: 1 },
      validationErrors: [{ line: 4, rowId: '', status: 'error', reasons: ['缺少系列'], suggestions: [] }],
      cleanedSample: [],
      reviewSample: [],
    });
    vi.mocked(applyRawPriceClean).mockResolvedValueOnce({
      results: [],
      summary: { update: 0, new: 2, unchanged: 0, error: 1 },
      backupId: 'BK-RAW-PARTIAL',
    });

    render(
      <AntdApp>
        <ImportPanel tables={['价格主表']} defaultTable="价格主表" canEdit />
      </AntdApp>,
    );

    fireEvent.click(screen.getByText('原始全量表智能清洗'));
    uploadFile('raw-err.xlsx');

    const partialBtn = await screen.findByTestId('raw-apply-partial');
    expect((screen.getByTestId('raw-apply-clean') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(partialBtn);

    await waitFor(() =>
      expect(applyRawPriceClean).toHaveBeenCalledWith(
        expect.any(File),
        expect.any(Object),
        expect.objectContaining({ mode: 'upsert', updateMode: 'incremental', partial: true }),
      ),
    );
  });

  it('原始全量表支持在上传前于顶部工具栏预设「整表替换」且首次预览即按所选模式清洗并展示唯一切换器', async () => {
    const replacePrev: RawCleanPreview = {
      sheet: '全量数据',
      columns: ['行ID', '周', '型号'],
      columnMapping: [{ source: '型号', target: '型号' }],
      totalRawRows: 4,
      cleanedCount: 4,
      reviewCount: 0,
      updateMode: 'replace',
      incrementalSummary: {
        totalCleaned: 4,
        insertedNew: 1,
        updatedExisting: 1,
        unchangedExisting: 2,
        skippedExisting: 0,
        duplicateInFile: 0,
      },
      entityCheck: {
        newCountries: [],
        newProducts: [],
        similarProducts: [],
        newPlatforms: [],
        summary: { totalRows: 4, newCountryCount: 0, newProductCount: 0, similarProductCount: 0, newPlatformCount: 0 },
      },
      validationSummary: { update: 0, new: 4, unchanged: 0, error: 0 },
      validationErrors: [],
      cleanedSample: [],
      reviewSample: [],
    };
    let resolvePreview!: (value: RawCleanPreview) => void;
    vi.mocked(previewRawPriceFile).mockImplementationOnce((_file, _decisions, opts) => {
      opts?.onProgress?.({
        jobId: 'job-pre-1',
        kind: 'preview',
        status: 'running',
        stage: 'parsing',
        progress: 0.45,
        message: '正在读取全量表…',
        etaSeconds: 3,
      });
      return new Promise<RawCleanPreview>((resolve) => {
        resolvePreview = resolve;
      });
    });

    render(
      <AntdApp>
        <ImportPanel tables={['价格主表']} defaultTable="价格主表" canEdit />
      </AntdApp>,
    );

    fireEvent.click(screen.getByText('原始全量表智能清洗'));

    const switchesBeforeUpload = screen.getAllByTestId('raw-update-mode');
    expect(switchesBeforeUpload).toHaveLength(1);
    expect(switchesBeforeUpload[0].textContent).toContain('增量更新（推荐）');
    expect(switchesBeforeUpload[0].textContent).toContain('仅追加新行');
    expect(switchesBeforeUpload[0].textContent).toContain('整表替换');

    fireEvent.click(screen.getByLabelText('整表替换'));
    expect(previewRawPriceFile).not.toHaveBeenCalled();

    uploadFile('full-replace.xlsx');

    await waitFor(() =>
      expect(previewRawPriceFile).toHaveBeenCalledWith(
        expect.any(File),
        expect.objectContaining({ updateMode: 'replace' }),
        expect.any(Object),
      ),
    );
    expect(previewRawPriceFile).toHaveBeenCalledTimes(1);

    // 首次清洗尚未返回 rawPreview 时，顶部上传区下方即可看到进度条
    const progressBanner = await screen.findByTestId('raw-job-progress');
    expect(progressBanner.textContent).toContain('正在读取全量表');
    expect(progressBanner.textContent).toContain('45%');

    resolvePreview(replacePrev);

    await screen.findByTestId('raw-replace-warning');
    expect(screen.getByTestId('raw-replace-confirm')).toBeTruthy();
    expect(screen.getAllByTestId('raw-update-mode')).toHaveLength(1);
  });

  it('在「标准模板导入」先选整表替换后再转智能清洗（直接切换与误传分流），保留整表替换模式', async () => {
    const prevReplace: RawCleanPreview = {
      sheet: '全量数据',
      columns: ['行ID', '周', '型号'],
      columnMapping: [{ source: '型号', target: '型号' }],
      totalRawRows: 2,
      cleanedCount: 2,
      reviewCount: 0,
      updateMode: 'replace',
      incrementalSummary: {
        totalCleaned: 2,
        insertedNew: 2,
        updatedExisting: 0,
        unchangedExisting: 0,
        skippedExisting: 0,
        duplicateInFile: 0,
      },
      entityCheck: {
        newCountries: [],
        newProducts: [],
        similarProducts: [],
        newPlatforms: [],
        summary: { totalRows: 2, newCountryCount: 0, newProductCount: 0, similarProductCount: 0, newPlatformCount: 0 },
      },
      validationSummary: { update: 0, new: 2, unchanged: 0, error: 0 },
      validationErrors: [],
      cleanedSample: [],
      reviewSample: [],
    };
    vi.mocked(importFile).mockRejectedValueOnce(
      new AdminApiError(
        400,
        '检测到原始「全量表」格式，请切换至智能清洗',
        [],
        null,
        'raw_full_table_detected',
        undefined,
        { sheet: '全量数据' },
      ),
    );
    vi.mocked(previewRawPriceFile).mockResolvedValueOnce(prevReplace);

    render(
      <AntdApp>
        <ImportPanel tables={['价格主表']} defaultTable="价格主表" canEdit />
      </AntdApp>,
    );

    fireEvent.click(screen.getByLabelText('整表替换'));
    uploadFile('handoff-raw.xlsx');

    const switchBtn = await screen.findByTestId('switch-to-raw-cleaner');
    fireEvent.click(switchBtn);

    await waitFor(() =>
      expect(previewRawPriceFile).toHaveBeenCalledWith(
        expect.any(File),
        expect.objectContaining({ updateMode: 'replace' }),
        expect.any(Object),
      ),
    );
    await screen.findByTestId('raw-replace-warning');
    expect((screen.getByLabelText('整表替换') as HTMLInputElement).checked).toBe(true);
  });
});
