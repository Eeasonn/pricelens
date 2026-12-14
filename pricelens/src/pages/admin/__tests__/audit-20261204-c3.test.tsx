// C3 批（2026-12-04 审计余项）组件 / hook 回归：
//  C-26 价格主表导入预览的「连带新增」（前端半）、C-27 校验原因里「第 N 行」的定位（导入重交 / 行内保存）。
// 后续 C3 批条目的组件用例也加在这个文件里。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    importFile: vi.fn(),
    queryTable: vi.fn(async () => ({ total: 10, rows: [], columns: [] })),
    fetchAllRows: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    writeRows: vi.fn(),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    restoreBackup: vi.fn(),
    downloadExport: vi.fn(async () => '表.xlsx'),
  };
});

import { ImportPanel } from '../ImportExportPage';
import { localizeReason, useDraftRows } from '../useDraftRows';
import { AdminApiError, fetchAllRows, importFile, writeRows, type ImportResult, type RowResult, type TableRow } from '../../../data/adminApi';

if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = ((query: string): MediaQueryList => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

// clearAllMocks 只清调用记录、不动各 mock 的默认实现（工厂里给的那些）
beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

const uploadFile = (name = 'test.csv'): void => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input).not.toBeNull();
  fireEvent.change(input!, { target: { files: [new File(['a,b\n1,2'], name, { type: 'text/csv' })] } });
};

type Status = RowResult['status'];
const res = (line: number, rowId: string, status: Status, extra: Partial<RowResult> = {}): RowResult =>
  ({ line, rowId, status, reasons: [], suggestions: [], ...extra });

/** 一条价格主表模板行（含末尾四列声明） */
const priceRow = (over: Record<string, string>): TableRow => ({
  行ID: '', 周: '2026W48', 版本: '1', 版本说明: '', 采信: '', 采集日期: '2026-11-25', 国家编码: 'RU', 国家名: 'R国', 区域: '', 币种: 'RUB',
  '汇率(本币/美元)': '90', 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 90', 配置1: '12+256GB', 配置2: '', 配置3: '', 配置4: '', 网络制式: '', 材质: '',
  平台: 'OZON', 平台成交价: '69990', 平台划线价: '', 折扣率: '', '平台成交价(美元)': '777', '平台划线价(美元)': '', 是否套装: '否', 分期: '',
  促销权益: '', 链接: '', 截图: '', 新增型号: '', 系列: '', 新增平台: '', 新增国家: '',
  ...over,
});

describe('C-26 价格主表导入预览的连带新增（前端半）', () => {
  const treeRow = (over: Record<string, string>): TableRow => ({ 行ID: 'T1', 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 90', 配置1: '12+256GB', 配置2: '', 配置3: '', 配置4: '', 系列: 'Pura', 是否我司: '是', 在采国家: '', 价格行数: '0', ...over });

  it('校验汇总下方列出入库时会连带写入的内容：产品树 / 国家 / 周 / 新平台声明 / 自动了结的补采任务', async () => {
    const cn = { 国家编码: 'CN', 国家名: '中国', 币种: 'CNY', '汇率(本币/美元)': '7.2', 平台: '京东', 周: '2026W49', 型号: 'NewModel', 新增平台: '是', 新增国家: '是' };
    const dry: ImportResult = {
      dryRun: true, backupId: null,
      summary: { update: 1, new: 3, unchanged: 40, error: 1 },
      results: [
        res(2, 'P0000100', 'new'),
        res(3, 'P0000101', 'new'),
        res(4, 'P0000001', 'update'),
        res(5, '', 'error', { reasons: ['必填列「平台」为空'] }),
        res(6, 'P0000102', 'new'),
      ],
      columns: Object.keys(priceRow({})),
      parsedRows: [
        // 行 2：声明新型号（带系列）+ 新国家 + 新周 + 新平台；命中一条待补采任务
        { line: 2, row: priceRow({ ...cn, 新增型号: '是', 系列: 'New' }) },
        // 行 3：同型号另一配置，没再声明——也会补进产品树
        { line: 3, row: priceRow({ ...cn, 配置1: '12+512GB', 新增平台: '' }) },
        // 行 4：已有行小改，各表都已登记，不产生连带
        { line: 4, row: priceRow({ 行ID: 'P0000001', 平台成交价: '69000' }) },
        // 行 5：校验不通过的行不入库，它的「新增国家 = 是」不计
        { line: 5, row: priceRow({ ...cn, 国家编码: 'BR', 国家名: '巴西', 平台: '', 新增型号: '是' }) },
        // 行 6：新国家、同一定位键的第二行（不再重复计国家 / 周 / 产品树）
        { line: 6, row: priceRow({ ...cn, 新增平台: '' }) },
      ],
    };
    vi.mocked(importFile).mockResolvedValueOnce(dry);
    vi.mocked(fetchAllRows).mockImplementation(async (table: string) => {
      if (table === '产品树') return { total: 1, rows: [treeRow({})], columns: [] };
      if (table === '国家默认平台') return { total: 1, rows: [{ 行ID: 'C1', 国家编码: 'RU', 默认平台: 'OZON' }], columns: [] };
      if (table === '时间匹配') return { total: 1, rows: [{ 行ID: 'T1', 周: '2026W48' }], columns: [] };
      if (table === '补采任务') {
        return {
          total: 2, columns: [],
          rows: [priceRow({ 行ID: 'R1', ...cn }), priceRow({ 行ID: 'R2', ...cn })],
        };
      }
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <ImportPanel tables={['价格主表']} canEdit />
      </AntdApp>,
    );
    uploadFile();

    const row = await screen.findByTestId('import-side-effects');
    const text = row.textContent ?? '';
    expect(text).toContain('入库时连带新增');
    expect(text).toContain('产品树 2 行');
    expect(text).toContain('国家 1（中国）');
    expect(text, '校验不通过那一行声明的国家不计').not.toContain('巴西');
    expect(text).toContain('周 1（2026W49）');
    expect(text).toContain('新平台 1（京东，仅声明）');
    expect(text).toContain('自动了结补采任务 2 条');
    // 只读「待补采」状态的任务
    expect(vi.mocked(fetchAllRows).mock.calls.find((c) => c[0] === '补采任务')?.[1]).toEqual({ filters: { 状态: '待补采' } });
  });

  it('比对用的表读不到时不显示连带新增（宁可不显示，也不显示错的）；校验结果照常', async () => {
    vi.mocked(importFile).mockResolvedValueOnce({
      dryRun: true, backupId: null,
      summary: { update: 0, new: 1, unchanged: 0, error: 0 },
      results: [res(2, '', 'new')],
      columns: Object.keys(priceRow({})),
      parsedRows: [{ line: 2, row: priceRow({ 国家编码: 'CN', 新增国家: '是' }) }],
    });
    vi.mocked(fetchAllRows).mockRejectedValue(new AdminApiError(500, '服务器开小差'));
    render(
      <AntdApp>
        <ImportPanel tables={['价格主表']} canEdit />
      </AntdApp>,
    );
    uploadFile();
    expect(await screen.findByRole('button', { name: /全部入库/ })).toBeTruthy();
    expect(screen.queryByTestId('import-side-effects')).toBeNull();
  });

  it('其它表的导入不估连带新增，也不多读那四张表', async () => {
    vi.mocked(importFile).mockResolvedValueOnce({
      dryRun: true, backupId: null,
      summary: { update: 0, new: 1, unchanged: 0, error: 0 },
      results: [res(2, '', 'new')],
    });
    render(
      <AntdApp>
        <ImportPanel tables={['大促表']} canEdit />
      </AntdApp>,
    );
    uploadFile();
    await screen.findByRole('button', { name: /全部入库/ });
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('import-side-effects')).toBeNull();
    expect(vi.mocked(fetchAllRows)).not.toHaveBeenCalled();
  });
});

describe('C-27 校验原因里的「第 N 行」定位到用户看得见的行', () => {
  it('导入：点过「替换建议值」后重交，原因里的行号换成原文件行号（行号列同口径）', async () => {
    const columns = Object.keys(priceRow({}));
    vi.mocked(importFile)
      .mockResolvedValueOnce({
        dryRun: true, backupId: null,
        summary: { update: 0, new: 0, unchanged: 30, error: 2 },
        results: [
          res(3, 'P0000003', 'update', { reasons: ['平台「ozon」不在现有平台名录'], suggestions: ['OZON'], suggestFields: ['平台'] }),
          res(7, 'P0000007', 'update'),
          res(9, 'P0000009', 'error', { reasons: ['必填列「平台」为空'] }),
        ],
        columns,
        parsedRows: [
          { line: 3, row: priceRow({ 行ID: 'P0000003', 平台: 'ozon' }) },
          { line: 7, row: priceRow({ 行ID: 'P0000007' }) },
          { line: 9, row: priceRow({ 行ID: 'P0000009', 平台: '' }) },
        ],
      })
      // 重交的 csv 只含这 3 行：新行号 2 / 3 / 4 ↔ 原文件 3 / 7 / 9
      .mockResolvedValueOnce({
        dryRun: true, backupId: null,
        summary: { update: 2, new: 0, unchanged: 0, error: 1 },
        results: [
          res(2, 'P0000003', 'update'),
          res(3, 'P0000007', 'error', { reasons: ['行键与第 2 行重复（周×版本×国家×平台×品牌×型号×配置×次要配置）'] }),
          res(4, 'P0000009', 'error', { reasons: ['必填列「平台」为空'] }),
        ],
        columns,
        parsedRows: [
          { line: 2, row: priceRow({ 行ID: 'P0000003', 平台: 'OZON' }) },
          { line: 3, row: priceRow({ 行ID: 'P0000007', 平台: 'OZON' }) },
          { line: 4, row: priceRow({ 行ID: 'P0000009', 平台: '' }) },
        ],
      });

    render(
      <AntdApp>
        <ImportPanel tables={['价格主表']} canEdit />
      </AntdApp>,
    );
    uploadFile();
    fireEvent.click(await screen.findByRole('button', { name: /暂存替换为「OZON」/ }));
    fireEvent.click(screen.getByTestId('entity-apply-staged-batch'));
    await waitFor(() => expect(screen.getByText(/行键与第 2 行/)).toBeTruthy());

    // 行号列显示原文件行号 7；原因里的「第 2 行」是重交 csv 的行号，括注给出原文件行号 3
    const reason = screen.getByText(/行键与第 2 行/);
    expect(reason.textContent).toBe('行键与第 2 行（原文件第 3 行）重复（周×版本×国家×平台×品牌×型号×配置×次要配置）');
    const tr = reason.closest('tr')!;
    expect(within(tr as HTMLElement).getAllByRole('cell')[0]?.textContent, '行号列仍是原文件行号').toBe('7');
    expect(within(tr as HTMLElement).getByText('P0000007')).toBeTruthy();
    // 没有映射变化的行保持原文
    expect(screen.getByText('必填列「平台」为空')).toBeTruthy();
  });

  it('行内保存被拒：原因里的「第 N 行」= 本次第 N 处改动，括注给出那一行的可读摘要', async () => {
    vi.mocked(writeRows).mockRejectedValue(
      new AdminApiError(
        400,
        '有不通过的行，整批未入库',
        [
          { line: 2, rowId: '', status: 'error', reasons: ['行键与第 1 行重复（周×版本×国家×平台×品牌×型号×配置×次要配置）'], suggestions: [] },
        ],
        { update: 1, new: 0, unchanged: 0, error: 1 },
      ),
    );
    const rowLabelOf = (r: TableRow): string => `${r['品牌']} ${r['型号']} · ${r['平台']} · ${r['周']}`;
    const { result } = renderHook(() => useDraftRows('价格主表', { rowLabelOf }));
    act(() => {
      result.current.setBase([
        priceRow({ 行ID: 'P0000001' }),
        priceRow({ 行ID: 'P0000002' }),
      ]);
    });
    // 第 1 处改动：新增行；第 2 处改动：改 P0000002
    act(() => {
      result.current.add({ ...priceRow({}), 品牌: 'XIAOMI', 型号: '17', 平台: 'DNS', 周: '2026W49' });
      result.current.edit('P0000002', { 平台: 'DNS' });
    });
    let out: Awaited<ReturnType<typeof result.current.save>> | undefined;
    await act(async () => {
      out = await result.current.save('测试保存');
    });
    expect(out?.ok).toBe(false);
    // 错误摘要里的「第 2 行」是出错的那一处改动，同样带上它的行摘要
    expect(result.current.error).toBe(
      '有不通过的行，整批未入库：第 2 行（HUAWEI Pura 90 · DNS · 2026W48）：行键与第 1 行（新增行 XIAOMI 17 · DNS · 2026W49）重复（周×版本×国家×平台×品牌×型号×配置×次要配置）',
    );
    expect(result.current.results.get('P0000002')?.reasons[0]).toBe('行键与第 1 行（新增行 XIAOMI 17 · DNS · 2026W49）重复（周×版本×国家×平台×品牌×型号×配置×次要配置）');
  });

  it('行内保存被拒：没传行摘要时用默认摘要（行里前 2 个非空列）；找不到对应改动时保持原文', async () => {
    vi.mocked(writeRows).mockRejectedValue(
      // 服务端的 line = 本次提交的第几处改动：第 2 处（M0000002）出错，与第 1 处（M0000001）重复
      new AdminApiError(400, '有不通过的行，整批未入库', [
        { line: 2, rowId: 'M0000002', status: 'error', reasons: ['行键与第 1 行重复'], suggestions: [] },
      ], { update: 1, new: 0, unchanged: 0, error: 1 }),
    );
    const { result } = renderHook(() => useDraftRows('大促表'));
    act(() => {
      result.current.setBase([{ 行ID: 'M0000001', 国家: 'AE', 促销名: '斋月' }, { 行ID: 'M0000002', 国家: 'AE', 促销名: '斋月' }]);
      result.current.edit('M0000002', { 促销名: '白色星期五' });
      result.current.edit('M0000001', { 促销名: '黑五' });
    });
    await act(async () => {
      await result.current.save('测试保存');
    });
    // 第 1 处改动是 M0000001（AE · 黑五）：表格没有行号列，括注给出那一行的内容
    expect(result.current.results.get('M0000002')?.reasons[0]).toBe('行键与第 1 行（AE · 黑五）重复');
    expect(localizeReason('行键与第 9 行重复', () => null)).toBe('行键与第 9 行重复');
  });
});
