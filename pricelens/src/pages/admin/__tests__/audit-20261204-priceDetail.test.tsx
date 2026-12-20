// 价格明细页（30 列展示明细 CRUD）审计修复回归：
// C-01 同组精确匹配 / 单行删除 / 新增行不可处理 / 待保存值不参与定位、
// C-02 待保存改动保护、C-03 缺周清单、C-17 导出失败提示、
// C-05 行级原因、C-06 补采去重、C-07 读取竞态、C-08 深链参数摘除、
// C-09 Esc 残留、C-11 国家列排序、C-14 读取失败提示、C-18 刷新结果、
// C-21 静态模式、C-22 角色提示 / 翻页清选 / 删光回退 / 批量删除所选行。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntApp } from 'antd';
import * as adminApi from '../../../data/adminApi';
import { AdminApiError, DEFAULT_CLEAN_CONFIG, DISPLAY_PRICE_TABLE, type CleanIssue, type QueryParams, type QueryResult, type TableRow } from '../../../data/adminApi';
import type { PriceFilters } from '../PriceDetailPage';

type Row = Record<string, string>;

const h = vi.hoisted(() => ({
  rows: [] as Row[],
  tasks: [] as Row[],
  issues: [] as CleanIssue[],
  counts: {} as Record<string, number>,
  config: null as Record<string, unknown> | null,
  issuesError: null as unknown,
  writeError: null as unknown,
  refresh: { ok: true, reason: null } as { ok: boolean; reason: string | null },
  server: true,
  queryImpl: null as null | ((table: string, params: QueryParams) => Promise<QueryResult>),
}));

if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = ((query: string): MediaQueryList => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: () => h.server };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  const applyQuery = (table: string, params: QueryParams): QueryResult => {
    let rs: Row[] =
      table === '补采任务'
        ? h.tasks
        : table === actual.DISPLAY_PRICE_TABLE || table === '价格主表'
          ? h.rows
          : [];
    for (const [k, v] of Object.entries(params.filters ?? {})) {
      if (v === '' || v == null) continue;
      rs = rs.filter((r) => (r[k] ?? '') === v);
    }
    if (params.weekFrom || params.weekTo) {
      const lo = params.weekFrom ?? '';
      const hi = params.weekTo ?? '￭';
      rs = rs.filter((r) => lo <= (r['周'] ?? '') && (r['周'] ?? '') <= hi);
    }
    if (params.q) {
      const needle = params.q.toLowerCase();
      rs = rs.filter((r) => Object.values(r).some((v) => (v ?? '').toLowerCase().includes(needle)));
    }
    const cols = table === actual.DISPLAY_PRICE_TABLE ? actual.DISPLAY_PRICE_COLUMNS : actual.PRICE_COLUMNS;
    return { total: rs.length, rows: rs.slice(params.offset ?? 0, (params.offset ?? 0) + (params.limit ?? 100)), columns: cols };
  };
  return {
    ...actual,
    queryTable: vi.fn(async (table: string, params: QueryParams = {}) => (h.queryImpl ? h.queryImpl(table, params) : applyQuery(table, params))),
    fetchAllRows: vi.fn(async (table: string, params: QueryParams = {}) => {
      if (h.queryImpl) return h.queryImpl(table, { ...params, offset: 0, limit: 5000 });
      const r = applyQuery(table, { ...params, offset: 0, limit: 5000 });
      return { total: r.total, rows: r.rows, columns: r.columns };
    }),
    fetchCleanCheck: vi.fn(async (kind: string, _offset: number, _limit: number, opts?: { hasRows?: boolean }) => {
      if (h.issuesError) throw h.issuesError;
      let list = h.issues.filter((i) => !kind || i.kind === kind);
      if (opts?.hasRows) list = list.filter((i) => i.rowIds.length > 0);
      return {
        total: list.length,
        counts: h.counts,
        issues: list,
        config: { ...DEFAULT_CLEAN_CONFIG, ...(h.config ?? {}) },
        defaults: { ...DEFAULT_CLEAN_CONFIG },
      };
    }),
    fetchRawCommitStatus: vi.fn(async () => ({
      rawRows: h.rows.length,
      displayRows: h.rows.length,
      hasPendingRawCommit: false,
      preview: {
        rawRows: h.rows.length,
        dashboardRows: h.rows.length,
        collapsedVersions: 0,
        manualTrusted: 0,
        willInsert: 0,
        willUpdate: 0,
        willRemoveOnReplace: 0,
      },
    })),
    commitRawToDisplay: vi.fn(async () => ({
      ok: true, mode: 'upsert' as const, changed: false, rawRows: h.rows.length, displayRows: h.rows.length,
      collapsedVersions: 0, manualTrusted: 0, inserted: 0, updated: 0, removed: 0, backupId: null,
    })),
    updateCleanConfig: vi.fn(async () => ({ ok: true, config: { ...DEFAULT_CLEAN_CONFIG }, defaults: { ...DEFAULT_CLEAN_CONFIG }, total: 0, counts: {} })),
    importFile: vi.fn(),
    detectPriceUploadFormat: vi.fn(async () => ({ kind: 'display', targetTable: actual.DISPLAY_PRICE_TABLE, matchedColumns: [] })),
    fetchImportReviewBatches: vi.fn(async () => []),
    restoreBackup: vi.fn(async () => ({ restored: ['看板价格表', '大促表'], preRestoreBackupId: 'BK-PRE-UNDO' })),
    writeRows: vi.fn(async () => {
      if (h.writeError) throw h.writeError;
      return { results: [], summary: { update: 0, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-9', deleted: 1 };
    }),
    refreshPack: vi.fn(async () => h.refresh),
    resolveIssue: vi.fn(async () => ({ ok: true, backupId: 'BK-2' })),
    ignoreIssuesBatch: vi.fn(async (ids: string[]) => ({ ok: true, ignored: ids.length, missing: [] })),
  };
});

vi.mock('../../../components/PageHeader', () => ({ default: () => null }));

import PriceDetailPage, { exactRowsOf } from '../PriceDetailPage';
import { writeRows } from '../../../data/adminApi';
import { clearAuthSession, startAuthSession } from '../../../auth/session';

type Mock = { mock: { calls: unknown[][] } };
const callsOf = (fn: unknown): unknown[][] => (fn as Mock).mock.calls;

const row = (id: string, week: string, c1: string, c2: string, platform: string, price: string, extra: Row = {}): TableRow => ({
  行ID: id, 周: week, 采集日期: '2026-11-25', 国家编码: 'RU', 国家名: 'R国', 区域: '', 币种: 'RUB',
  '汇率(本币/美元)': '90', 产业: '手机', 品牌: 'HUAWEI', 型号: 'M1', 配置1: c1, 配置2: c2, 配置3: '', 配置4: '', 网络制式: '', 材质: '',
  平台: platform, 平台成交价: price, 平台划线价: '', 折扣率: '', '平台成交价(美元)': '', '平台划线价(美元)': '', 是否套装: '否', 分期: '', 促销权益: '', 链接: '', 截图: '', ...extra,
});

const baseRows = (): TableRow[] => [
  row('D1', '2026W48', '12+256GB', '', 'OZON', '69990'),
  row('D2', '2026W48', '12+256GB', '', 'OZON', '68990'),
  row('D3', '2026W48', '12+512GB', '', 'OZON', '74990'),
  row('D4', '2026W48', '12+256GB', '赠耳机', 'OZON', '71990'),
  row('D5', '2026W47', '12+256GB', '', 'OZON', '61450'),
  row('D6', '2026W48', '12+256GB', '', 'DNS', '71990'),
  row('D7', '2026W48', '12+256GB', '', 'NOON', '3599', { 国家编码: 'SA', 国家名: '沙特', 币种: 'SAR' }),
];

const task = (id: string, week: string, c2: string, platform: string): TableRow => ({
  行ID: id, 国家编码: 'RU', 国家名: 'R国', 产业: '手机', 品牌: 'HUAWEI', 型号: 'M1', 配置1: '12+256GB', 配置2: c2, 配置3: '', 配置4: '',
  网络制式: '', 材质: '', 平台: platform, 周: week, 创建时间: '2026-12-01 08:00:00', 原因: '该周价格缺失', 状态: '待补采', 关联行ID: '', 备注: '',
});

const renderPage = (): void => {
  function Host() {
    const [filters, setFilters] = useState<PriceFilters>({});
    return (
      <>
        <button type="button" onClick={() => setFilters({ 国家编码: 'RU' })}>换筛选</button>
        <PriceDetailPage canEdit filters={filters} onFiltersChange={setFilters} />
      </>
    );
  }
  render(
    <AntApp>
      <Host />
    </AntApp>,
  );
};

const rowEl = (id: string): HTMLElement => {
  const el = document.querySelector(`tr[data-row-key="${id}"]`);
  if (!el) throw new Error(`没有行 ${id}`);
  return el as HTMLElement;
};

const openRowMenu = async (id: string): Promise<void> => {
  fireEvent.click(within(rowEl(id)).getByTestId('row-actions'));
};

const confirmBox = async (): Promise<HTMLElement> => {
  const el = await waitFor(() => {
    const n = document.querySelector('.ant-modal-confirm');
    if (!n) throw new Error('没有确认框');
    return n as HTMLElement;
  });
  return el;
};

const displayWrites = (): unknown[][] => callsOf(writeRows).filter((c) => c[0] === DISPLAY_PRICE_TABLE);
const taskWrites = (): unknown[][] => callsOf(writeRows).filter((c) => c[0] === '补采任务');
const cellOf = (r: HTMLElement, col: string): HTMLElement => {
  const el = r.querySelector(`[aria-label^="${col}："]`);
  if (!el) throw new Error(`这一行没有 ${col} 单元格`);
  return el as HTMLElement;
};

beforeEach(() => {
  h.rows = baseRows();
  h.tasks = [];
  h.issues = [];
  h.counts = {};
  h.config = null;
  h.issuesError = null;
  h.writeError = null;
  h.refresh = { ok: true, reason: null };
  h.server = true;
  h.queryImpl = null;
  window.history.replaceState(null, '', '/?p=config&s=price');
  vi.clearAllMocks();
  if (!Element.prototype.scrollIntoView) (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearAuthSession();
  window.history.replaceState(null, '', '/');
});

describe('C-01 同组精确匹配与展示明细单行操作', () => {
  it('exactRowsOf：全部列（含空列）逐列相等才算同组', () => {
    const group = { 国家编码: 'RU', 品牌: 'HUAWEI', 型号: 'M1', 平台: 'OZON', 周: '2026W48', 配置1: '12+256GB', 配置2: '' };
    const ids = exactRowsOf(h.rows, group).map((r) => r['行ID']);
    expect(ids).toEqual(['D1', 'D2']);
  });

  it('删除单条展示明细行：写入看板价格表并刷新看板数据包', async () => {
    renderPage();
    await screen.findAllByText('M1');
    await openRowMenu('D1');
    fireEvent.click(await screen.findByText('删除此行'));
    const box = await confirmBox();
    expect(box.textContent).toContain('删除这条展示明细');
    fireEvent.click(within(box).getByRole('button', { name: /删\s*除/ }));
    await waitFor(() => expect(displayWrites().length).toBe(1));
    const [, , deletes] = displayWrites()[0] as [string, TableRow[], string[], string];
    expect(deletes).toEqual(['D1']);
    expect(callsOf(adminApi.refreshPack).length).toBe(1);
  });

  it('新增行还没入库：操作菜单不执行，提示先保存', async () => {
    renderPage();
    await screen.findAllByText('M1');
    fireEvent.click(rowEl('D1'));
    fireEvent.click(screen.getByTestId('add-row'));
    const addModal = await screen.findByTestId('price-add-modal');
    fireEvent.change(within(addModal).getByTestId('price-add-price'), { target: { value: '69990' } });
    fireEvent.click(screen.getByTestId('price-add-draft-btn'));
    const fresh = await waitFor(() => {
      const n = document.querySelector('tr[data-row-key^="__new_"]');
      if (!n) throw new Error('没有新增草稿行');
      return n as HTMLElement;
    });
    expect(fresh).toBeTruthy();
    fireEvent.click(within(fresh).getByTestId('row-actions'));
    fireEvent.click(await screen.findByText('重新采集并补录'));
    expect(await screen.findByText('新增行保存后才能处理')).toBeTruthy();
    expect(document.querySelector('.ant-modal-wrap:not([style*="display: none"]) .ant-modal')).toBeNull();
    expect(displayWrites().length).toBe(0);
  });

  it('行上改了还没保存的列不参与定位：删除确认仍按已保存的平台展示', async () => {
    renderPage();
    await screen.findAllByText('M1');
    fireEvent.keyDown(cellOf(rowEl('D1'), '平台'), { key: 'Enter' });
    const input = within(rowEl('D1')).getByLabelText('平台');
    fireEvent.change(input, { target: { value: 'DNS' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await openRowMenu('D1');
    fireEvent.click(await screen.findByText('删除此行'));
    const box = await confirmBox();
    expect(box.textContent).toContain('OZON');
  });
});

describe('C-02 未保存的改动保护', () => {
  const editPlatform = (id: string, value: string): void => {
    fireEvent.keyDown(cellOf(rowEl(id), '平台'), { key: 'Enter' });
    const input = within(rowEl(id)).getByLabelText('平台');
    fireEvent.change(input, { target: { value } });
    fireEvent.keyDown(input, { key: 'Enter' });
  };

  it('操作菜单：有未保存改动先确认，取消则不弹层', async () => {
    renderPage();
    await screen.findAllByText('M1');
    editPlatform('D1', 'DNS');
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    await openRowMenu('D1');
    fireEvent.click(await screen.findByText('重新采集并补录'));
    expect(document.querySelector('.ant-modal')).toBeNull();
  });

  it('自有导入完成后取消刷新：应用内确认保留价格草稿且不额外重读', async () => {
    vi.mocked(adminApi.importFile)
      .mockResolvedValueOnce({
        results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: null,
        dryRun: true,
      })
      .mockResolvedValueOnce({
        results: [],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: 'BK-PRICE-IMPORT',
      });
    renderPage();
    await screen.findAllByText('M1');
    editPlatform('D1', 'DNS');
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByTestId('open-import'));
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput!, { target: { files: [new File(['a'], 'price.csv', { type: 'text/csv' })] } });
    const commitBtn = (await screen.findByRole('button', { name: /全部入库/ })) as HTMLButtonElement;
    await waitFor(() => expect(commitBtn.disabled).toBe(false));
    const queryCallsBeforeCommit = callsOf(adminApi.queryTable).length;
    fireEvent.click(commitBtn);

    const title = await screen.findByText('导入后刷新看板价格表？', { selector: '.ant-modal-confirm-title' });
    const dialog = title.closest<HTMLElement>('.ant-modal')!;
    expect(dialog.textContent).toContain('看板价格表 · 1 处待保存修改');
    fireEvent.click(within(dialog).getByRole('button', { name: /取\s*消/ }));
    expect(callsOf(adminApi.queryTable).length).toBe(queryCallsBeforeCommit);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    expect(rowEl('D1').textContent).toContain('DNS');
  });

  it('自有导入撤销完成按撤销语义确认，取消不刷新，成功仅重读一次', async () => {
    vi.mocked(adminApi.importFile)
      .mockResolvedValueOnce({
        results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: null,
        dryRun: true,
      })
      .mockResolvedValueOnce({
        results: [],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: 'BK-PRICE-UNDO',
      });
    renderPage();
    await screen.findAllByText('M1');
    editPlatform('D1', 'DNS');
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const importTrigger = screen.getByTestId('open-import');
    fireEvent.click(importTrigger);
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput!, { target: { files: [new File(['a'], 'price-undo.csv', { type: 'text/csv' })] } });
    const commitBtn = (await screen.findByRole('button', { name: /全部入库/ })) as HTMLButtonElement;
    await waitFor(() => expect(commitBtn.disabled).toBe(false));
    fireEvent.click(commitBtn);
    const importTitle = await screen.findByText('导入后刷新看板价格表？', { selector: '.ant-modal-confirm-title' });
    fireEvent.click(within(importTitle.closest<HTMLElement>('.ant-modal')!).getByRole('button', { name: '确认刷新' }));
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());

    editPlatform('D1', 'DNS');
    fireEvent.click(screen.getByRole('button', { name: /撤销这次导入/ }));
    const undoTitle = await screen.findByText('撤销这次导入？', { selector: '.ant-modal-confirm-title' });
    fireEvent.click(within(undoTitle.closest<HTMLElement>('.ant-modal')!).getByRole('button', { name: '撤销导入' }));
    const undoRefreshTitle = await screen.findByText('撤销导入后刷新看板价格表？', { selector: '.ant-modal-confirm-title' });
    const undoDialog = undoRefreshTitle.closest<HTMLElement>('.ant-modal')!;
    expect(undoDialog.textContent).toContain('看板价格表 · 1 处待保存修改');
    expect(undoDialog.textContent).toContain('本次撤销导入已恢复数据');
    expect(undoDialog.textContent).not.toContain('已完成的导入不会撤销');
    const queryBeforeCancel = callsOf(adminApi.queryTable).length;
    fireEvent.click(within(undoDialog).getByRole('button', { name: /取\s*消/ }));
    expect(callsOf(adminApi.queryTable).length).toBe(queryBeforeCancel);
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
  });

  it('其他表导入取消不刷新且保留草稿', async () => {
    vi.mocked(adminApi.importFile)
      .mockResolvedValueOnce({
        results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: null,
        dryRun: true,
      })
      .mockResolvedValueOnce({
        results: [],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: 'BK-OTHER-CANCEL',
      });
    renderPage();
    await screen.findAllByText('M1');
    editPlatform('D1', 'DNS');
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const otherTrigger = screen.getByTestId('open-other-io');
    fireEvent.click(otherTrigger);
    fireEvent.mouseDown(await screen.findByRole('combobox', { name: '导入表' }));
    fireEvent.click(await screen.findByTitle('大促表'));
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput!, { target: { files: [new File(['a'], 'other.csv', { type: 'text/csv' })] } });
    const commitBtn = (await screen.findByRole('button', { name: /全部入库/ })) as HTMLButtonElement;
    await waitFor(() => expect(commitBtn.disabled).toBe(false));
    fireEvent.click(commitBtn);

    const importTitle = await screen.findByText('导入后刷新大促表？', { selector: '.ant-modal-confirm-title' });
    const importDialog = importTitle.closest<HTMLElement>('.ant-modal')!;
    expect(importDialog.textContent).toContain('大促表 · 1 处待保存修改');
    const queryBeforeCancel = callsOf(adminApi.queryTable).length;
    const refreshBeforeCancel = callsOf(adminApi.refreshPack).length;
    fireEvent.click(within(importDialog).getByRole('button', { name: /取\s*消/ }));
    expect(callsOf(adminApi.queryTable).length).toBe(queryBeforeCancel);
    expect(callsOf(adminApi.refreshPack).length).toBe(refreshBeforeCancel);
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
  });

  it('自有导入撤销确认成功后仅重读一次并回焦', async () => {
    vi.mocked(adminApi.importFile)
      .mockResolvedValueOnce({
        results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: null,
        dryRun: true,
      })
      .mockResolvedValueOnce({
        results: [],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: 'BK-PRICE-UNDO-SUCCESS',
      });
    renderPage();
    await screen.findAllByText('M1');
    editPlatform('D1', 'DNS');
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const importTrigger = screen.getByTestId('open-import');
    fireEvent.click(importTrigger);
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput!, { target: { files: [new File(['a'], 'price-undo-success.csv', { type: 'text/csv' })] } });
    const commitBtn = (await screen.findByRole('button', { name: /全部入库/ })) as HTMLButtonElement;
    await waitFor(() => expect(commitBtn.disabled).toBe(false));
    fireEvent.click(commitBtn);
    const importTitle = await screen.findByText('导入后刷新看板价格表？', { selector: '.ant-modal-confirm-title' });
    fireEvent.click(within(importTitle.closest<HTMLElement>('.ant-modal')!).getByRole('button', { name: '确认刷新' }));
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());

    editPlatform('D1', 'DNS');
    fireEvent.click(screen.getByRole('button', { name: /撤销这次导入/ }));
    const undoTitle = await screen.findByText('撤销这次导入？', { selector: '.ant-modal-confirm-title' });
    fireEvent.click(within(undoTitle.closest<HTMLElement>('.ant-modal')!).getByRole('button', { name: '撤销导入' }));
    const undoRefreshTitle = await screen.findByText('撤销导入后刷新看板价格表？', { selector: '.ant-modal-confirm-title' });
    const issueCallsBeforeConfirm = callsOf(adminApi.fetchCleanCheck).length;
    fireEvent.click(within(undoRefreshTitle.closest<HTMLElement>('.ant-modal')!).getByRole('button', { name: '确认刷新' }));
    await waitFor(() => expect(callsOf(adminApi.fetchCleanCheck).length).toBe(issueCallsBeforeConfirm + 1));
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(importTrigger));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
  });

  it('其他表导入与撤销确认成功各只 afterMutation 一次并回焦', async () => {
    vi.mocked(adminApi.importFile)
      .mockResolvedValueOnce({
        results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: null,
        dryRun: true,
      })
      .mockResolvedValueOnce({
        results: [],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: 'BK-OTHER-SUCCESS',
      });
    renderPage();
    await screen.findAllByText('M1');
    editPlatform('D1', 'DNS');
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const otherTrigger = screen.getByTestId('open-other-io');
    fireEvent.click(otherTrigger);
    fireEvent.mouseDown(await screen.findByRole('combobox', { name: '导入表' }));
    fireEvent.click(await screen.findByTitle('大促表'));
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput!, { target: { files: [new File(['a'], 'other-success.csv', { type: 'text/csv' })] } });
    const commitBtn = (await screen.findByRole('button', { name: /全部入库/ })) as HTMLButtonElement;
    await waitFor(() => expect(commitBtn.disabled).toBe(false));
    fireEvent.click(commitBtn);

    const importTitle = await screen.findByText('导入后刷新大促表？', { selector: '.ant-modal-confirm-title' });
    const refreshBeforeImportConfirm = callsOf(adminApi.refreshPack).length;
    fireEvent.click(within(importTitle.closest<HTMLElement>('.ant-modal')!).getByRole('button', { name: '确认刷新' }));
    await waitFor(() => expect(callsOf(adminApi.refreshPack).length).toBe(refreshBeforeImportConfirm + 1));
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(otherTrigger));

    editPlatform('D1', 'DNS');
    fireEvent.click(screen.getByRole('button', { name: /撤销这次导入/ }));
    const undoTitle = await screen.findByText('撤销这次导入？', { selector: '.ant-modal-confirm-title' });
    fireEvent.click(within(undoTitle.closest<HTMLElement>('.ant-modal')!).getByRole('button', { name: '撤销导入' }));
    const undoRefreshTitle = await screen.findByText('撤销导入后刷新大促表？', { selector: '.ant-modal-confirm-title' });
    const refreshBeforeUndoConfirm = callsOf(adminApi.refreshPack).length;
    fireEvent.click(within(undoRefreshTitle.closest<HTMLElement>('.ant-modal')!).getByRole('button', { name: '确认刷新' }));
    await waitFor(() => expect(callsOf(adminApi.refreshPack).length).toBe(refreshBeforeUndoConfirm + 1));
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(otherTrigger));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
  });
});

describe('C-03 缺数清单', () => {
  it('列出缺数问题，并可按缺口把缺的周逐周生成补采任务（已有待补采任务的周跳过），也支持全选批量生成', async () => {
    h.rows = [
      row('G', '2026W45', '12+256GB', '', 'OZON', '61000'),
      row('D1', '2026W48', '12+256GB', '', 'OZON', '69990'),
      row('D3', '2026W48', '12+512GB', '', 'OZON', '74990'),
    ];
    h.tasks = [task('R47', '2026W47', '', 'OZON')];
    h.issues = [{ id: 'g1', kind: 'gap', kindLabel: '缺周', key: ['RU', 'OZON', 'HUAWEI', 'M1', '12+256GB'], rowIds: [], detail: '2026W45–2026W48 之间缺 2 周：2026W46、2026W47' }];
    h.counts = { gap: 1 };
    renderPage();
    await screen.findAllByText('M1');
    fireEvent.click(await screen.findByTestId('gap-list-open'));
    const modal = await screen.findByTestId('gap-list-modal');
    expect(within(modal).getByText('2026W45–2026W48 之间缺 2 周：2026W46、2026W47')).toBeTruthy();
    fireEvent.click(within(modal).getByTestId('gap-make-tasks'));
    await waitFor(() => expect(taskWrites().length).toBe(1));
    const [, upserts] = taskWrites()[0] as [string, TableRow[], string[], string];
    expect(upserts.length).toBe(1);
    expect(upserts[0]['周']).toBe('2026W46');
    expect(upserts[0]['状态']).toBe('待补采');
    expect(upserts[0]['平台']).toBe('OZON');
    expect(upserts[0]['型号']).toBe('M1');
    expect(upserts[0]['原因']).toContain('缺数补采');

    fireEvent.click(within(modal).getByTestId('gap-select-all'));
    fireEvent.click(within(modal).getByTestId('gap-batch-make-tasks'));
    await waitFor(() => expect(taskWrites().length).toBe(2));
  });
});

describe('C-17 导出', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('展示明细走服务端导出看板价格表；服务器报错时给出提示，不再静默下载坏文件', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      if (String(url).includes('/export?')) return new Response(JSON.stringify({ error: '导出失败：磁盘已满' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage();
    await screen.findAllByText('M1');
    fireEvent.click(screen.getByTestId('open-export'));
    fireEvent.click(await screen.findByTestId('export-price-filtered'));
    expect(await screen.findByText('导出失败：磁盘已满')).toBeTruthy();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(encodeURIComponent(DISPLAY_PRICE_TABLE));
  });
});

describe('C-05 / C-18 / C-14 失败如实呈现', () => {
  it('写入被拒时带出逐行原因', async () => {
    h.writeError = new AdminApiError(400, '有不通过的行，整批未入库', [{ line: 1, rowId: 'D1', status: 'error', reasons: ['必填列「平台」为空'], suggestions: [] }]);
    renderPage();
    await screen.findAllByText('M1');
    await openRowMenu('D1');
    fireEvent.click(await screen.findByText('删除此行'));
    const box = await confirmBox();
    fireEvent.click(within(box).getByRole('button', { name: /删\s*除/ }));
    const notice = await waitFor(() => {
      const n = document.querySelector('.ant-message-notice-content');
      if (!n) throw new Error('没有提示');
      return n as HTMLElement;
    });
    expect(notice.textContent).toContain('必填列「平台」为空');
  });

  it('删完展示明细行数据包重取失败：提示「刷新失败」', async () => {
    h.refresh = { ok: false, reason: '无法连接服务器' };
    renderPage();
    await screen.findAllByText('M1');
    await openRowMenu('D1');
    fireEvent.click(await screen.findByText('删除此行'));
    const box = await confirmBox();
    fireEvent.click(within(box).getByRole('button', { name: /删\s*除/ }));
    await waitFor(() => expect(document.body.textContent).toContain('图表数据刷新失败'));
  });

  it('异常清单读取失败：报出来并可重试', async () => {
    h.issuesError = new Error('服务器开小差');
    renderPage();
    expect(await screen.findByText(/异常清单读取失败：服务器开小差/)).toBeTruthy();
    vi.mocked(adminApi.fetchCleanCheck).mockClear();
    h.issuesError = null;
    fireEvent.click(screen.getByRole('button', { name: '重 试' }));
    await waitFor(() => expect(screen.queryByText(/异常清单读取失败/)).toBeNull());
  });
});

describe('C-06 补采去重', () => {
  it('批量补采：同一 周 × 产品 × 平台 只生成一条；已有待补采任务的跳过', async () => {
    h.tasks = [task('R4', '2026W48', '赠耳机', 'OZON')]; // D4 那一组已有待补采任务
    renderPage();
    await screen.findAllByText('M1');
    const d1Box = document.querySelector('tr[data-row-key="D1"] td.ant-table-selection-column .ant-checkbox-input')!;
    const d2Box = document.querySelector('tr[data-row-key="D2"] td.ant-table-selection-column .ant-checkbox-input')!;
    const d4Box = document.querySelector('tr[data-row-key="D4"] td.ant-table-selection-column .ant-checkbox-input')!;
    fireEvent.click(d1Box);
    fireEvent.click(d2Box);
    fireEvent.click(d4Box);
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('3'));
    fireEvent.click(screen.getByTestId('batch-menu'));
    fireEvent.click(await screen.findByText('批量重新采集并补录'));
    fireEvent.change(screen.getByLabelText('批量补采原因'), { target: { value: '复核' } });
    fireEvent.click(screen.getByRole('button', { name: '生成补采任务' }));
    await waitFor(() => expect(taskWrites().length).toBe(1));
    const [, upserts] = taskWrites()[0] as [string, TableRow[], string[], string];
    expect(upserts.length).toBe(1);
    expect(upserts[0]['配置2']).toBe('');
    expect(upserts[0]['原因']).toBe('复核');
    expect(await screen.findByText('另有 1 处已有待补采任务，未重复生成')).toBeTruthy();
  });

  it('单行补采：这一周已有待补采任务时不再生成', async () => {
    h.tasks = [task('R4', '2026W48', '赠耳机', 'OZON')];
    renderPage();
    await screen.findAllByText('M1');
    await openRowMenu('D4');
    fireEvent.click(await screen.findByText('重新采集并补录'));
    fireEvent.change(screen.getByLabelText('补采原因'), { target: { value: '请补采' } });
    fireEvent.click(screen.getByRole('button', { name: '生成补采任务' }));
    expect(await screen.findByText('这一周已有待补采任务，可在「补采任务」面板查看')).toBeTruthy();
    expect(taskWrites().length).toBe(0);
  });
});

describe('C-07 / C-08 / C-09 / C-11 / C-21', () => {
  it('先发的慢读取后到，不会盖掉后发的结果', async () => {
    const pending: { table: string; res: (r: QueryResult) => void }[] = [];
    h.queryImpl = (table) => new Promise<QueryResult>((res) => { pending.push({ table, res }); });
    renderPage();
    await waitFor(() => expect(pending.filter((p) => p.table === DISPLAY_PRICE_TABLE).length).toBeGreaterThan(0));
    const first = pending.filter((p) => p.table === DISPLAY_PRICE_TABLE)[0];
    fireEvent.click(screen.getByRole('button', { name: '换筛选' }));
    await waitFor(() => expect(pending.filter((p) => p.table === DISPLAY_PRICE_TABLE).length).toBe(2));
    const second = pending.filter((p) => p.table === DISPLAY_PRICE_TABLE)[1];
    second.res({ total: 1, rows: [row('NEW', '2026W48', '12+256GB', '', 'OZON', '69990', { 型号: 'NEW-MODEL' })], columns: ['行ID', '型号'] });
    await screen.findAllByText('NEW-MODEL');
    first.res({ total: 1, rows: [row('OLD', '2026W48', '12+256GB', '', 'OZON', '1', { 型号: 'OLD-MODEL' })], columns: ['行ID', '型号'] });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText('OLD-MODEL')).toBeNull();
    expect(screen.getByText('NEW-MODEL')).toBeTruthy();
  });

  it('深链参数用完即从地址栏摘掉（切走再切回来不会把筛选拉回深链那一次）', async () => {
    window.history.replaceState(null, '', '/?p=config&s=price&cc=RU&brand=HUAWEI&model=M1&week=2026W48&row=D1');
    renderPage();
    await screen.findAllByText('M1');
    await waitFor(() => expect(window.location.search).toBe('?p=config&s=price'));
  });

  it('单元格按 Esc 放弃后，再次进入编辑从当前值起（不接着显示半截输入）', async () => {
    renderPage();
    await screen.findAllByText('M1');
    const cell = cellOf(rowEl('D1'), '平台');
    expect(cell.textContent).toBe('OZON');
    fireEvent.doubleClick(cell);
    const input = within(rowEl('D1')).getByLabelText('平台') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'DNS-半截' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(within(rowEl('D1')).queryByLabelText('平台')).toBeNull());
    fireEvent.doubleClick(cellOf(rowEl('D1'), '平台'));
    expect((within(rowEl('D1')).getByLabelText('平台') as HTMLInputElement).value).toBe('OZON');
  });

  it('点国家列排序：按「国家编码」回传', async () => {
    renderPage();
    await screen.findAllByText('M1');
    const th = [...document.querySelectorAll('th')].find((n) => n.textContent === '国家');
    expect(th).toBeTruthy();
    fireEvent.click(th!);
    await waitFor(() => {
      const calls = callsOf(adminApi.queryTable).filter((c) => c[0] === DISPLAY_PRICE_TABLE);
      expect((calls[calls.length - 1]?.[1] as QueryParams).sort).toBe('国家编码');
    });
  });

  it('静态只读版没有写操作：不摆批量编辑与视图切换工具栏', async () => {
    h.server = false;
    renderPage();
    await screen.findAllByText('M1');
    expect(screen.queryByTestId('price-view-switch')).toBeNull();
    expect(screen.queryByTestId('gap-list-open')).toBeNull();
    expect(screen.queryByTestId('table-batch-edit-btn')).toBeNull();
    expect(screen.queryByTestId('batch-menu')).toBeNull();
  });
});

describe('C-22 展示明细页状态与文案', () => {
  const pagerItem = (n: number): HTMLElement => {
    const li = document.querySelector(`.ant-pagination-item-${n}`);
    if (!li) throw new Error(`没有第 ${n} 页的分页按钮`);
    return (li.querySelector('a, button') as HTMLElement | null) ?? (li as HTMLElement);
  };
  const manyRows = (n: number): TableRow[] => Array.from({ length: n }, (_, i) => row(`R${i}`, '2026W48', '12+256GB', '', 'OZON', '69990'));

  it('删除确认里的备份提示按角色：数据维护角色没有被指向他进不去的「备份恢复」', async () => {
    startAuthSession(Date.now(), { user: 'editor', role: 'operator' });
    renderPage();
    await screen.findAllByText('M1');
    await openRowMenu('D1');
    fireEvent.click(await screen.findByText('删除此行'));
    const box = await confirmBox();
    expect(box.textContent).toContain('写入前服务器会自动备份。');
    expect(box.textContent).not.toContain('备份恢复');
  });

  it('管理员：仍写明可在「备份恢复」恢复', async () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin' });
    renderPage();
    await screen.findAllByText('M1');
    await openRowMenu('D1');
    fireEvent.click(await screen.findByText('删除此行'));
    const box = await confirmBox();
    expect(box.textContent).toContain('写备份，可在「备份恢复」恢复。');
  });

  it('翻页后上一页的选中行不再算选中：按钮回到「新增一行」', async () => {
    h.rows = manyRows(250);
    renderPage();
    await screen.findAllByText('M1');
    expect(rowEl('R1').querySelector('input[type="radio"]')).toBeNull();
    fireEvent.click(rowEl('R1'));
    await waitFor(() => expect(screen.getByTestId('add-row').textContent).toBe('新增一行（复制选中行）'));
    fireEvent.click(pagerItem(3));
    await waitFor(() => expect(rowEl('R200')).toBeTruthy());
    expect(screen.getByTestId('add-row').textContent).toBe('新增一行');
  });

  it('当前页超出数据范围时退到最后一页有数据的页（删光最后一页后不停在空页）', async () => {
    h.rows = manyRows(250);
    renderPage();
    await screen.findAllByText('M1');
    fireEvent.click(pagerItem(3));
    await waitFor(() => expect(rowEl('R200')).toBeTruthy());
    h.rows = h.rows.slice(0, 150);
    fireEvent.click(screen.getByText('换筛选'));
    await waitFor(() => expect(rowEl('R100')).toBeTruthy());
    expect(document.querySelector('tr[data-row-key="R200"]')).toBeNull();
    expect(document.querySelector('.ant-pagination-item-active')?.textContent).toBe('2');
  });

  it('批量删除所选行：写入看板价格表，只删除勾选的 rowId', async () => {
    renderPage();
    await screen.findAllByText('M1');
    const delBtn = screen.getByTestId('table-batch-delete-btn') as HTMLButtonElement;
    expect(delBtn.disabled).toBe(true);

    const d1Box = document.querySelector('tr[data-row-key="D1"] td.ant-table-selection-column .ant-checkbox-input')!;
    const d3Box = document.querySelector('tr[data-row-key="D3"] td.ant-table-selection-column .ant-checkbox-input')!;
    fireEvent.click(d1Box);
    fireEvent.click(d3Box);
    await waitFor(() => expect(delBtn.disabled).toBe(false));
    expect(delBtn.textContent).toContain('2');

    fireEvent.click(delBtn);
    await screen.findByTestId('table-batch-delete-modal');
    const submitBtn = screen.getByTestId('table-batch-delete-submit') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('table-batch-delete-confirm-input'), { target: { value: '删除' } });
    await waitFor(() => expect(submitBtn.disabled).toBe(false));
    fireEvent.click(submitBtn);

    await waitFor(() => expect(displayWrites().length).toBe(1));
    const [table, upserts, deletes] = displayWrites()[0] as [string, TableRow[], string[], string];
    expect(table).toBe(DISPLAY_PRICE_TABLE);
    expect(upserts).toEqual([]);
    expect(deletes).toEqual(['D1', 'D3']);
  });
});
