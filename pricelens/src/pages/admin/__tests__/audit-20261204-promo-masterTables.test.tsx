// 2026-12-04 审计回归：PromoPage（C-49 / C-50 / C-51 / C-02 / C-18）与 MasterTablesPage（C-54 / C-55 / C-57 / C-07 / C-02 / C-18）
// @vitest-environment jsdom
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
    restoreBackup: vi.fn(async () => ({ restored: ['大促表'], preRestoreBackupId: 'BK-PRE-UNDO' })),
    importFile: vi.fn(),
  };
});

import PromoPage from '../PromoPage';
import MasterTablesPage, { appendTierToRow, validateTierLadderRow, validateTimeMappingRow } from '../MasterTablesPage';
import { dimRegion } from '../../../data';
import { fetchAllRows, importFile, refreshPack, writeRows } from '../../../data/adminApi';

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
  vi.mocked(refreshPack).mockResolvedValue({ ok: true, reason: null });
  // 子页现在记在标签页级存储里（审计 C-59）：每个用例从第一个子页开始，不受前面用例切过的子页影响
  try {
    window.sessionStorage.removeItem('LPL3.admin.masterTab');
  } catch {
    /* 存储不可用 */
  }
});

afterEach(() => {
  cleanup();
});

const firstCc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? 'AE';

describe('PromoPage 审计回归（C-49 / C-50 / C-51 / C-02 / C-18）', () => {
  const promoRows: TableRow[] = [
    { 行ID: 'M0000001', 国家: firstCc, 促销名: '2026 黑五', 开始: '2026-11-20', 结束: '2026-11-30', 关联平台: '' },
    { 行ID: 'M0000002', 国家: firstCc, 促销名: '2027 新年', 开始: '2027-01-01', 结束: '2027-01-05', 关联平台: '' },
    { 行ID: 'M0000003', 国家: firstCc, 促销名: '2026 圣诞', 开始: '2026-12-20', 结束: '2026-12-26', 关联平台: '' },
  ];

  it('C-49: 切换年份到 2027 后保存，重载不会把年份重置回 2026', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({ total: promoRows.length, rows: promoRows, columns: [] });
    render(
      <AntdApp>
        <PromoPage canEdit />
      </AntdApp>,
    );

    // 首次加载默认落到数据最多的 2026 年
    await waitFor(() => expect(screen.getByText('国家（2026 年）')).toBeTruthy());

    // 切到 2027 年
    const yearSelect = screen.getByRole('combobox', { name: '年份' });
    fireEvent.mouseDown(yearSelect);
    fireEvent.click(await screen.findByTitle('2027 年'));
    await waitFor(() => expect(screen.getByText('国家（2027 年）')).toBeTruthy());

    // 点开国家抽屉，改一条促销名并保存
    fireEvent.click(screen.getByTestId(`promo-country-row-${firstCc}`));
    const nameInput = (await screen.findAllByPlaceholderText(/输入促销名称/))[0];
    fireEvent.change(nameInput, { target: { value: '2027 新年大促' } });
    // 关闭抽屉或直接点顶部保存条
    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar.textContent).toContain('待保存 1 处');
    expect(screen.getAllByText('待保存').length).toBeGreaterThanOrEqual(1);
    fireEvent.click(within(dirtyBar).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(1));
    // 保存重新 load 后年份仍为 2027 年
    await waitFor(() => expect(screen.getByText('国家（2027 年）')).toBeTruthy());
  });

  it('C-50: 斋月/开斋节模板不填死 2026 年日期，新增档期默认日期留空（不写死黑五区间）', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({ total: promoRows.length, rows: promoRows, columns: [] });
    render(
      <AntdApp>
        <PromoPage canEdit />
      </AntdApp>,
    );
    await waitFor(() => expect(screen.getByText('国家（2026 年）')).toBeTruthy());

    // 切到 2027 年，打开「按节日批量配多国」并点「斋月 Ramadan」
    const yearSelect = screen.getByRole('combobox', { name: '年份' });
    fireEvent.mouseDown(yearSelect);
    fireEvent.click(await screen.findByTitle('2027 年'));

    fireEvent.click(screen.getByRole('button', { name: /按节日批量配多国/ }));
    fireEvent.click(await screen.findByRole('button', { name: '斋月 Ramadan' }));

    // 抽屉里的起止日期输入框均为空，不出现 2027-02-18 或 2027-03-19
    expect(document.body.textContent).not.toContain('2027-02-18');
    const dateInputs = Array.from(document.querySelectorAll<HTMLInputElement>('.ant-picker-input input'));
    expect(dateInputs.every((inp) => inp.value === '')).toBe(true);
  });

  it('C-51: 明细列表在配置状态=「未配」下点击「新增一条档期」，新行立即可见且日期留空', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({ total: promoRows.length, rows: promoRows, columns: [] });
    render(
      <AntdApp>
        <PromoPage canEdit />
      </AntdApp>,
    );
    await waitFor(() => expect(screen.getByTestId('promo-gantt')).toBeTruthy());

    // 切到明细列表 + 配置状态选「未配」
    fireEvent.click(screen.getByText('明细列表'));
    fireEvent.click(screen.getByText('未配'));
    // 点「新增一条档期」
    fireEvent.click(screen.getByRole('button', { name: /新增一条档期/ }));

    await waitFor(() => {
      expect(screen.getByText('新增')).toBeTruthy();
      expect(screen.getAllByLabelText('促销名').length).toBeGreaterThan(0);
    });
    // 新行开始/结束日期留空（不默认黑五 11-20）
    const startInputs = screen.getAllByLabelText('开始') as HTMLInputElement[];
    expect(startInputs.some((el) => el.value === '')).toBe(true);
    expect(startInputs.some((el) => el.value.endsWith('-11-20'))).toBe(true); // 已有行 2026-11-20 不受影响
  });

  it('C-02 / C-18: 有未保存草稿时快捷导入刷新前先确认，且 refreshPack 失败时不提示已刷新', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({ total: promoRows.length, rows: promoRows, columns: [] });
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
        backupId: 'BK-IMP-P',
      });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);

    render(
      <AntdApp>
        <PromoPage canEdit />
      </AntdApp>,
    );
    await waitFor(() => expect(screen.getByTestId('promo-gantt')).toBeTruthy());

    fireEvent.click(screen.getByText('明细列表'));
    fireEvent.click(screen.getByRole('button', { name: /新增一条档期/ }));
    await screen.findByTestId('admin-dirty-bar');

    // 快捷导入完成 → 应用内确认，取消后不刷新且草稿保留
    const loadCallsBeforeImport = vi.mocked(fetchAllRows).mock.calls.length;
    const importTrigger = screen.getByRole('button', { name: '导入 大促表' });
    fireEvent.click(importTrigger);
    expect(await screen.findByText(/当前页面有 1 处待保存修改/)).toBeTruthy();
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput!, { target: { files: [new File(['a'], 'p.csv', { type: 'text/csv' })] } });
    const commitBtn = await screen.findByRole('button', { name: /全部入库/ });
    fireEvent.click(commitBtn);

    const confirmTitle = await screen.findByText('导入后刷新大促表？', { selector: '.ant-modal-confirm-title' });
    const confirmDialog = confirmTitle.closest<HTMLElement>('.ant-modal')!;
    expect(confirmDialog.textContent).toContain('大促表 · 1 处待保存修改');
    expect(confirmDialog.textContent).toContain('刷新列表将放弃当前页面的待保存修改；已完成的导入不会撤销。');
    const cancelRefresh = within(confirmDialog).getByRole('button', { name: /取\s*消/ });
    await waitFor(() => expect(document.activeElement).toBe(cancelRefresh));
    fireEvent.click(cancelRefresh);
    expect(vi.mocked(fetchAllRows).mock.calls.length).toBe(loadCallsBeforeImport);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(importTrigger));
    confirmSpy.mockRestore();

    // 关掉导入弹窗后保存，验证 C-18
    const closeBtns = document.querySelectorAll<HTMLButtonElement>('.ant-modal-close');
    if (closeBtns.length) fireEvent.click(closeBtns[closeBtns.length - 1]);
    vi.mocked(refreshPack).mockResolvedValueOnce({ ok: false, reason: '500' });
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => {
      expect(document.body.textContent).toContain('但图表数据刷新失败');
    });
    expect(document.body.textContent).not.toContain('档期带已刷新');
  });

  it('QuickIO 普通导入与撤销导入使用各自确认语义，取消与成功刷新均只执行一次', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({ total: promoRows.length, rows: promoRows, columns: [] });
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
        backupId: 'BK-IMP-UNDO',
      });
    render(
      <AntdApp>
        <PromoPage canEdit />
      </AntdApp>,
    );
    await waitFor(() => expect(screen.getByTestId('promo-gantt')).toBeTruthy());
    fireEvent.click(screen.getByText('明细列表'));
    fireEvent.click(screen.getByRole('button', { name: /新增一条档期/ }));
    await screen.findByTestId('admin-dirty-bar');

    const importTrigger = screen.getByRole('button', { name: '导入 大促表' });
    fireEvent.click(importTrigger);
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput!, { target: { files: [new File(['a'], 'undo.csv', { type: 'text/csv' })] } });
    const commitBtn = (await screen.findByRole('button', { name: /全部入库/ })) as HTMLButtonElement;
    await waitFor(() => expect(commitBtn.disabled).toBe(false));
    fireEvent.click(commitBtn);
    const importTitle = await screen.findByText('导入后刷新大促表？', { selector: '.ant-modal-confirm-title' });
    const initialLoads = vi.mocked(fetchAllRows).mock.calls.length;
    fireEvent.click(within(importTitle.closest<HTMLElement>('.ant-modal')!).getByRole('button', { name: '确认刷新' }));
    await waitFor(() => expect(vi.mocked(fetchAllRows).mock.calls.length).toBe(initialLoads + 1));
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: /新增一条档期/ }));
    await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(screen.getByRole('button', { name: /撤销这次导入/ }));
    const undoTitle = await screen.findByText('撤销这次导入？', { selector: '.ant-modal-confirm-title' });
    fireEvent.click(within(undoTitle.closest<HTMLElement>('.ant-modal')!).getByRole('button', { name: '撤销导入' }));

    const undoRefreshTitle = await screen.findByText('撤销导入后刷新大促表？', { selector: '.ant-modal-confirm-title' });
    const undoDialog = undoRefreshTitle.closest<HTMLElement>('.ant-modal')!;
    expect(undoDialog.textContent).toContain('大促表 · 1 处待保存修改');
    expect(undoDialog.textContent).toContain('本次撤销导入已恢复数据');
    expect(undoDialog.textContent).not.toContain('已完成的导入不会撤销');
    const loadsBeforeCancel = vi.mocked(fetchAllRows).mock.calls.length;
    fireEvent.click(within(undoDialog).getByRole('button', { name: /取\s*消/ }));
    expect(vi.mocked(fetchAllRows).mock.calls.length).toBe(loadsBeforeCancel);
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
  });

  it('QuickIO 普通导入与撤销确认成功各只刷新一次并回焦', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({ total: promoRows.length, rows: promoRows, columns: [] });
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
        backupId: 'BK-IMP-UNDO-SUCCESS',
      });
    render(
      <AntdApp>
        <PromoPage canEdit />
      </AntdApp>,
    );
    await waitFor(() => expect(screen.getByTestId('promo-gantt')).toBeTruthy());
    fireEvent.click(screen.getByText('明细列表'));
    fireEvent.click(screen.getByRole('button', { name: /新增一条档期/ }));
    await screen.findByTestId('admin-dirty-bar');

    const importTrigger = screen.getByRole('button', { name: '导入 大促表' });
    fireEvent.click(importTrigger);
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput!, { target: { files: [new File(['a'], 'undo-success.csv', { type: 'text/csv' })] } });
    const commitBtn = (await screen.findByRole('button', { name: /全部入库/ })) as HTMLButtonElement;
    await waitFor(() => expect(commitBtn.disabled).toBe(false));
    fireEvent.click(commitBtn);
    const importTitle = await screen.findByText('导入后刷新大促表？', { selector: '.ant-modal-confirm-title' });
    const initialLoads = vi.mocked(fetchAllRows).mock.calls.length;
    fireEvent.click(within(importTitle.closest<HTMLElement>('.ant-modal')!).getByRole('button', { name: '确认刷新' }));
    await waitFor(() => expect(vi.mocked(fetchAllRows).mock.calls.length).toBe(initialLoads + 1));
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: /新增一条档期/ }));
    await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(screen.getByRole('button', { name: /撤销这次导入/ }));
    const undoTitle = await screen.findByText('撤销这次导入？', { selector: '.ant-modal-confirm-title' });
    fireEvent.click(within(undoTitle.closest<HTMLElement>('.ant-modal')!).getByRole('button', { name: '撤销导入' }));
    const undoRefreshTitle = await screen.findByText('撤销导入后刷新大促表？', { selector: '.ant-modal-confirm-title' });
    const loadsBeforeUndoConfirm = vi.mocked(fetchAllRows).mock.calls.length;
    fireEvent.click(within(undoRefreshTitle.closest<HTMLElement>('.ant-modal')!).getByRole('button', { name: '确认刷新' }));
    await waitFor(() => expect(vi.mocked(fetchAllRows).mock.calls.length).toBe(loadsBeforeUndoConfirm + 1));
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(importTrigger));
  });
});

describe('MasterTablesPage 校验与组件回归（C-54 / C-55 / C-57 / C-07 / C-02 / C-18）', () => {
  it('C-54 / C-55 纯函数校验：档位阶梯与时间匹配规则', () => {
    expect(validateTierLadderRow({ 产业: '手机', 档位: '<200 / 200-400 / 400+', '分界点(美元)': '200 / 400' })).toBeNull();
    expect(validateTierLadderRow({ 产业: '手机', 档位: '<200 / 400+', '分界点(美元)': '200 / 400' })).toContain('必须等于分界点数量 + 1');
    expect(validateTierLadderRow({ 产业: '手机', 档位: '<200 / 200-400 / 400+', '分界点(美元)': '400 / 200' })).toContain('严格递增');
    expect(validateTierLadderRow({ 产业: '手机', 档位: '<200 / 200+', '分界点(美元)': 'abc' })).toContain('大于 0 的数字');

    const appended = appendTierToRow({ 产业: '手机', 档位: '<200 / 200-400 / 400+', '分界点(美元)': '200 / 400' });
    expect(appended).toEqual({ 档位: '<200 / 200-400 / 400-600 / 600+', '分界点(美元)': '200 / 400 / 600' });
    expect(validateTierLadderRow({ 产业: '手机', ...appended })).toBeNull();

    expect(validateTimeMappingRow({ 周: '2026W48', '起始日(周一)': '2026-11-23', '结束日(周日)': '2026-11-29', 月: '202611', 季: '2026Q4' })).toBeNull();
    expect(validateTimeMappingRow({ 周: 'BAD', '起始日(周一)': '2026-11-23', '结束日(周日)': '2026-11-29', 月: '202611', 季: '2026Q4' })).toContain('格式须为 YYYYWW');
    expect(validateTimeMappingRow({ 周: '2026W48', '起始日(周一)': '2026-11-24', '结束日(周日)': '2026-11-29', 月: '202611', 季: '2026Q4' })).toContain('不是周一');
    expect(validateTimeMappingRow({ 周: '2026W48', '起始日(周一)': '2026-11-23', '结束日(周日)': '2026-12-06', 月: '202611', 季: '2026Q4' })).toContain('相差 6 天');
  });

  it('C-54 / C-55: 档位阶梯点「新增档位」在原产业行追加一档并成功保存；格式错时拦住保存', async () => {
    const tierRows: TableRow[] = [
      { 行ID: 'G0000001', 产业: '手机', 档位: '<200 / 200-400 / 400+', '分界点(美元)': '200 / 400' },
    ];
    vi.mocked(fetchAllRows).mockImplementation(async (table) => {
      if (table === '档位阶梯') return { total: 1, rows: tierRows, columns: [] };
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <MasterTablesPage canEdit />
      </AntdApp>,
    );

    fireEvent.click(screen.getByText('档位阶梯'));
    await waitFor(() => expect(screen.getByText('200 / 400')).toBeTruthy());

    // 点「新增档位」：往已有手机行追加一档（仍是 1 行，不重复建行）
    fireEvent.click(screen.getByRole('button', { name: /新增档位/ }));
    await waitFor(() => {
      expect(screen.getByText('200 / 400 / 600')).toBeTruthy();
      expect(screen.getAllByRole('button', { name: '编辑档位' })).toHaveLength(1);
    });

    // 改成错误格式（标签数 != 分界点数 + 1）点保存 → 被拦住，不发 writeRows
    fireEvent.click(screen.getByRole('button', { name: '编辑分界点(美元)' }));
    const boundInput1 = await screen.findByLabelText('分界点(美元)');
    fireEvent.change(boundInput1, { target: { value: '200 / 400' } });
    fireEvent.blur(boundInput1);
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => {
      expect(screen.getByText(/必须等于分界点数量 \+ 1/)).toBeTruthy();
    });
    expect(writeRows).not.toHaveBeenCalled();

    // 改回合法值再保存（同时验证 C-18 refreshPack 失败提示）
    fireEvent.click(screen.getByRole('button', { name: '编辑分界点(美元)' }));
    const boundInput2 = await screen.findByLabelText('分界点(美元)');
    fireEvent.change(boundInput2, { target: { value: '200 / 400 / 600' } });
    fireEvent.blur(boundInput2);
    vi.mocked(refreshPack).mockResolvedValueOnce({ ok: false, reason: '500' });
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => {
      expect(writeRows).toHaveBeenCalledWith(
        '档位阶梯',
        [expect.objectContaining({ 行ID: 'G0000001', 产业: '手机', '分界点(美元)': '200 / 400 / 600' })],
        [],
        expect.any(String),
      );
    });
    await waitFor(() => {
      expect(document.body.textContent).toContain('但图表数据刷新失败');
    });
  });

  it('C-57: 时间匹配子页「共 N 周」只出现一遍，且严格只读无新增/编辑/删除/导入入口', async () => {
    const timeRows: TableRow[] = [
      { 行ID: 'W0000001', 周: '2026W48', '起始日(周一)': '2026-11-23', '结束日(周日)': '2026-11-29', 月: '202611', 季: '2026Q4' },
      { 行ID: 'W0000002', 周: '2026W47', '起始日(周一)': '2026-11-16', '结束日(周日)': '2026-11-22', 月: '202611', 季: '2026Q4' },
    ];
    vi.mocked(fetchAllRows).mockImplementation(async (table) => {
      if (table === '时间匹配') return { total: 2, rows: timeRows, columns: [] };
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <MasterTablesPage canEdit />
      </AntdApp>,
    );

    fireEvent.click(screen.getByText('时间匹配'));
    await waitFor(() => expect(screen.getByText('2026W48')).toBeTruthy());

    // 「共 2 周」全屏仅出现一次
    expect(screen.getAllByText('共 2 周')).toHaveLength(1);
    expect(screen.getByTestId('time-mapping-readonly-banner').textContent).toContain('时间由价格主表自动推导 · 只读查看');
    expect(screen.queryByRole('button', { name: /新增周次/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '编辑起始日(周一)' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull();
    expect(screen.queryByRole('button', { name: '导入 时间匹配' })).toBeNull();
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
  });

  it('会话存储残留旧页签名称（链接运营表 / 销量表）时安全回退到首个有效页签', async () => {
    try {
      window.sessionStorage.setItem('LPL3.admin.masterTab', '销量表');
    } catch {
      /* 存储不可用 */
    }
    vi.mocked(fetchAllRows).mockResolvedValue({
      total: 1,
      rows: [{ 行ID: 'C0000001', 国家编码: 'AE', 国家名: '阿联酋', 区域: '中东非', 币种: 'AED', 默认平台: 'Amazon' }],
      columns: [],
    });

    render(
      <AntdApp>
        <MasterTablesPage canEdit />
      </AntdApp>,
    );

    await screen.findByText('Amazon');
    expect(screen.queryByText('链接运营表')).toBeNull();
    expect(screen.queryByText('销量表')).toBeNull();
  });

  it('C-02: 国家默认平台有未保存草稿时，快捷导入完成刷新前先确认，取消则保留草稿', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({
      total: 1,
      rows: [{ 行ID: 'C0000001', 国家编码: 'AE', 国家名: '阿联酋', 区域: '中东', 币种: 'AED', 默认平台: 'Amazon' }],
      columns: [],
    });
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
        backupId: 'BK-IMP-C',
      });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);

    render(
      <AntdApp>
        <MasterTablesPage canEdit />
      </AntdApp>,
    );

    await screen.findByText('Amazon');
    fireEvent.click(screen.getByRole('button', { name: '编辑默认平台' }));
    const platInput = await screen.findByLabelText('默认平台');
    fireEvent.change(platInput, { target: { value: 'Noon' } });
    fireEvent.blur(platInput);
    await screen.findByTestId('admin-dirty-bar');

    const loadCallsBeforeImport = vi.mocked(fetchAllRows).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: '导入 国家默认平台' }));
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput!, { target: { files: [new File(['a'], 'c.csv', { type: 'text/csv' })] } });
    fireEvent.click(await screen.findByRole('button', { name: /全部入库/ }));

    const confirmTitle = await screen.findByText('导入后刷新国家默认平台？', { selector: '.ant-modal-confirm-title' });
    const confirmDialog = confirmTitle.closest<HTMLElement>('.ant-modal')!;
    expect(confirmDialog.textContent).toContain('国家默认平台 · 1 处待保存修改');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /取\s*消/ }));
    expect(vi.mocked(fetchAllRows).mock.calls.length).toBe(loadCallsBeforeImport);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.getByText('NOON')).toBeTruthy();
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    confirmSpy.mockRestore();
  });
});
