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
    detectPriceUploadFormat: vi.fn(async () => ({
      kind: 'display',
      sheet: null,
      matchedColumns: [],
      columns: [],
      targetTable: '看板价格表',
    })),
    queryTable: vi.fn(async () => ({ total: 10, rows: [], columns: [] })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    restoreBackup: vi.fn(async () => ({ restored: ['大促表'], preRestoreBackupId: 'BK-PRE' })),
    downloadExport: vi.fn(async () => '大促表.xlsx'),
  };
});

import OtherTablesIO, { ImportPanel } from '../ImportExportPage';
import {
  AdminApiError,
  detectPriceUploadFormat,
  downloadExport,
  importFile,
  refreshPack,
  restoreBackup,
  type ImportResult,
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
    const cancelUndo = await screen.findByRole('button', { name: /取\s*消/ });
    await waitFor(() => expect(document.activeElement).toBe(cancelUndo));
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

  it('价格双标准导入自动分流 28 列展示明细与 Raw 标准表，整表替换仍展示维表新增配置核对，并拦截原始全量表', async () => {
    // 1) 上传原始全量表 → 明确拦截，不调用 importFile
    vi.mocked(detectPriceUploadFormat).mockResolvedValueOnce({
      kind: 'raw_full_table',
      sheet: '全量数据',
      matchedColumns: ['时间周期', '型号规格'],
      columns: ['时间周期', '型号规格'],
      targetTable: null,
    });

    const onGoRawClean = vi.fn();
    const onNavigateSection = vi.fn();
    render(
      <AntdApp>
        <ImportPanel
          tables={['看板价格表', '价格主表']}
          defaultTable="看板价格表"
          canEdit
          onGoRawClean={onGoRawClean}
          onNavigateSection={onNavigateSection}
        />
      </AntdApp>,
    );

    uploadFile('raw-full.xlsx');
    const rej = await screen.findByTestId('raw-full-table-rejected-alert');
    expect(rej.textContent).toContain('全量数据');
    expect(rej.textContent).toContain('tools/raw-cleaner/clean_cli.py');
    expect(importFile).not.toHaveBeenCalled();

    // 2) 切整表替换并上传 28 列展示表（含已有型号新增配置 16+1TB）→ 命中展示明细并展示新增配置核对
    vi.mocked(detectPriceUploadFormat).mockResolvedValueOnce({
      kind: 'display',
      sheet: null,
      matchedColumns: [],
      columns: [],
      targetTable: '看板价格表',
    });
    vi.mocked(importFile)
      .mockResolvedValueOnce({
        dryRun: true,
        backupId: null,
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
        columns: ['周', '产业', '品牌', '型号', '配置1', '平台成交价'],
        parsedRows: [{ line: 2, row: { 周: '2026W48', 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 80', 配置1: '16+1TB', 平台成交价: '4599' } }],
        entityCheck: {
          newCountries: [],
          newProducts: [],
          similarProducts: [],
          newPlatforms: [],
          newConfigs: [
            {
              industry: '手机',
              brand: 'HUAWEI',
              model: 'Pura 80',
              cfg1: '16+1TB',
              cfg2: '',
              cfg3: '',
              cfg4: '',
              cfgLabel: '16+1TB',
              existingConfigs: [{ cfg1: '12+256GB', cfg2: '', cfg3: '', cfg4: '', label: '12+256GB' }],
              rowCount: 1,
              sampleLines: [2],
            },
          ],
          newWeeks: [{ week: '2026W49', rowCount: 1 }],
          summary: { totalRows: 1, newCountryCount: 0, newProductCount: 0, similarProductCount: 0, newConfigCount: 1, newPlatformCount: 0, newWeekCount: 1 },
        },
      })
      .mockResolvedValueOnce({
        dryRun: true,
        backupId: null,
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
        columns: ['周', '产业', '品牌', '型号', '配置1', '平台成交价', '新增配置'],
        parsedRows: [{ line: 2, row: { 周: '2026W48', 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 80', 配置1: '16+1TB', 平台成交价: '4599', 新增配置: '是' } }],
      })
      .mockResolvedValueOnce({
        backupId: 'BK-DISP-1',
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        results: [],
        autoPublished: true,
        sideEffects: { addedTreeRows: 1, addedModels: ['Pura 80'], addedCountries: [], addedWeeks: [] },
      });

    fireEvent.click(screen.getByLabelText('整表替换'));
    uploadFile('display-28.xlsx');

    const card = await screen.findByTestId('entity-reconciliation-card');
    expect(card.textContent).toContain('已有型号新配置 1');
    expect(card.textContent).toContain('16+1TB');
    expect(card.textContent).toContain('2026W49');

    // 点击「补入产品树」先本地暂存，再统一点击应用重跑校验
    fireEvent.click(screen.getByTestId('entity-confirm-new-config'));
    expect(importFile).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('entity-apply-staged-batch'));
    await waitFor(() => expect(importFile).toHaveBeenCalledTimes(2));

    // 勾选整表替换风险确认并提交，验证入库完成后展示产品树联动引导
    fireEvent.click(screen.getByTestId('std-replace-confirm'));
    fireEvent.click(await screen.findByRole('button', { name: /全部入库到展示明细/ }));

    const guidance = await screen.findByTestId('import-post-tree-guidance');
    expect(guidance.textContent).toContain('已同步补入产品树');
    fireEvent.click(screen.getByRole('button', { name: /去「产品覆盖」补全信息/ }));
    expect(onNavigateSection).toHaveBeenCalledWith('tree');
  });

  it('上传 Raw 标准价格表（含店铺/颜色）自动归入价格主表并在入库后给出前往「Raw 清洗确认」入口', async () => {
    vi.mocked(detectPriceUploadFormat).mockResolvedValueOnce({
      kind: 'raw_standard',
      sheet: null,
      matchedColumns: ['店铺', '颜色'],
      columns: ['周', '店铺', '颜色'],
      targetTable: '价格主表',
    });
    vi.mocked(importFile)
      .mockResolvedValueOnce({
        dryRun: true,
        backupId: null,
        summary: { update: 0, new: 2, unchanged: 0, error: 0 },
        results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
      })
      .mockResolvedValueOnce({
        backupId: 'BK-RAW-STD-1',
        summary: { update: 0, new: 2, unchanged: 0, error: 0 },
        results: [],
      });
    const onGoRawClean = vi.fn();

    render(
      <AntdApp>
        <ImportPanel
          tables={['看板价格表', '价格主表']}
          defaultTable="看板价格表"
          canEdit
          onGoRawClean={onGoRawClean}
        />
      </AntdApp>,
    );

    uploadFile('raw-standard.xlsx');
    const badge = await screen.findByTestId('import-detected-format');
    expect(badge.textContent).toContain('Raw 标准价格表');

    fireEvent.click(await screen.findByRole('button', { name: /全部入库到 Raw 清洗区/ }));
    const goBtn = await screen.findByTestId('import-go-raw-clean');
    fireEvent.click(goBtn);
    expect(onGoRawClean).toHaveBeenCalledTimes(1);
  });
});
