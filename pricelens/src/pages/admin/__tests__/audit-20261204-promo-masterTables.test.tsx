// 2026-12-04 审计回归：PromoPage（C-49 / C-50 / C-51 / C-02 / C-18）与 MasterTablesPage（C-54 / C-55 / C-57 / C-07 / C-02 / C-18）
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { QueryParams, QueryResult, TableRow } from '../../../data/adminApi';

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

import PromoPage from '../PromoPage';
import MasterTablesPage, { appendTierToRow, validateTierLadderRow, validateTimeMappingRow } from '../MasterTablesPage';
import { dimRegion } from '../../../data';
import { fetchAllRows, importFile, queryTable, refreshPack, writeRows } from '../../../data/adminApi';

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

    // 快捷导入完成 → 触发 confirm，取消后草稿保留
    fireEvent.click(screen.getByRole('button', { name: '导入 大促表' }));
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput!, { target: { files: [new File(['a'], 'p.csv', { type: 'text/csv' })] } });
    fireEvent.click(await screen.findByRole('button', { name: /全部入库/ }));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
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

  it('C-57 / C-55: 时间匹配子页「共 N 周」只出现一遍，且非周一日期保存被拦', async () => {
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

    // 改起始日为周二 → 保存被拦
    fireEvent.click(screen.getAllByRole('button', { name: '编辑起始日(周一)' })[0]);
    const startInput = await screen.findByLabelText('起始日(周一)');
    fireEvent.change(startInput, { target: { value: '2026-11-24' } });
    fireEvent.blur(startInput);
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => expect(screen.getByText(/不是周一/)).toBeTruthy());
    expect(writeRows).not.toHaveBeenCalled();
  });

  it('C-07: 链接运营表搜索框连敲字符时，先发慢请求迟到不覆盖后发快请求', async () => {
    let resolveFirst!: (v: QueryResult) => void;
    let resolveSecond!: (v: QueryResult) => void;
    let calls = 0;
    vi.mocked(queryTable).mockImplementation((_table, params?: QueryParams) => {
      calls += 1;
      if (params?.q === 'a') {
        return new Promise((res) => { resolveFirst = res; });
      }
      if (params?.q === 'ab') {
        return new Promise((res) => { resolveSecond = res; });
      }
      return Promise.resolve({ total: 0, rows: [], columns: [] });
    });

    render(
      <AntdApp>
        <MasterTablesPage canEdit />
      </AntdApp>,
    );

    fireEvent.click(screen.getByText('链接运营表'));
    const searchInput = await screen.findByLabelText('搜索链接运营表');
    fireEvent.change(searchInput, { target: { value: 'a' } });
    fireEvent.change(searchInput, { target: { value: 'ab' } });

    await waitFor(() => expect(calls).toBeGreaterThanOrEqual(3));
    // 后发的 'ab' 先返回
    resolveSecond({
      total: 1,
      rows: [{ 行ID: 'L2', 国家: 'AE', 产业: '手机', 平台: 'Amazon', 品牌: 'APPLE', 型号: 'NEW_MODEL_AB', 采集行数: '5' }],
      columns: [],
    });
    await waitFor(() => expect(screen.getByText('NEW_MODEL_AB')).toBeTruthy());

    // 先发的 'a' 迟到 → 被丢弃，不覆盖
    resolveFirst({
      total: 1,
      rows: [{ 行ID: 'L1', 国家: 'AE', 产业: '手机', 平台: 'Noon', 品牌: 'SAMSUNG', 型号: 'STALE_MODEL_A', 采集行数: '1' }],
      columns: [],
    });
    await waitFor(() => {
      expect(screen.getByText('NEW_MODEL_AB')).toBeTruthy();
      expect(screen.queryByText('STALE_MODEL_A')).toBeNull();
    });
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

    fireEvent.click(screen.getByRole('button', { name: '导入 国家默认平台' }));
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput!, { target: { files: [new File(['a'], 'c.csv', { type: 'text/csv' })] } });
    fireEvent.click(await screen.findByRole('button', { name: /全部入库/ }));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    expect(screen.getByText('Noon')).toBeTruthy();
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    confirmSpy.mockRestore();
  });
});
