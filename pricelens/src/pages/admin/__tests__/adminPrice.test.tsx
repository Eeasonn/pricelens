// 价格明细页（2026-12-10 收窄后双视图：30 列展示明细 CRUD + Raw 清洗确认）交互回归：
// 渲染结构 / 30 列纯净表头 / 国家中文名 / 无等宽字体 / 无行ID与Raw字段列 /
// 补采任务面板 / 深链参数预设筛选 / 批量改价编辑 / Raw 清洗确认写入展示明细 /
// 阈值设置弹窗 / Config ?s= 分区直达（含旧 ?s=cleaner 重定向）。
// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntApp } from 'antd';
import * as adminApi from '../../../data/adminApi';
import type { QueryParams } from '../../../data/adminApi';
import type { PriceFilters } from '../PriceDetailPage';

const onFiltersChange = vi.fn();

if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = ((query: string): MediaQueryList => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  function displayRow(
    id: string,
    week: string,
    date: string,
    cc: string,
    brand: string,
    model: string,
    c1: string,
    platform: string,
    price: string,
    fx: string,
  ): Record<string, string> {
    return {
      行ID: id, 周: week, 采集日期: date, 国家编码: cc, 国家名: cc === 'RU' ? 'R国' : '沙特',
      区域: '', 币种: cc === 'RU' ? 'RUB' : 'SAR', '汇率(本币/美元)': fx, 产业: '手机', 品牌: brand, 型号: model,
      配置1: c1, 配置2: '', 配置3: '', 配置4: '', 网络制式: '', 材质: '', 平台: platform,
      平台成交价: price, 平台划线价: '', 折扣率: '', '平台成交价(美元)': String(Number(price) / Number(fx)),
      '平台划线价(美元)': '', 是否套装: '否', 分期: '', 促销权益: '', 链接: '', 截图: '',
    };
  }
  const DISPLAY_ROWS = [
    displayRow('D0000001', '2026W48', '2026-11-25', 'RU', 'HUAWEI', 'Pura 90s Pro Max', '12+256GB', 'OZON', '69990', '90'),
    displayRow('D0000002', '2026W48', '2026-11-25', 'RU', 'HUAWEI', 'Pura 90s Pro Max', '12+256GB', 'DNS', '71990', '90'),
    displayRow('D0000003', '2026W48', '2026-11-26', 'RU', 'HUAWEI', 'Pura 90s Pro Max', '12+512GB', 'OZON', '78990', '90'),
    displayRow('D0000004', '2026W47', '2026-11-18', 'SA', 'HUAWEI', 'Pura 90s Pro Max', '12+256GB', 'NOON', '3599', '3.75'),
    displayRow('D0000005', '2026W47', '2026-11-18', 'RU', 'HUAWEI', 'Pura 90s Pro Max', '12+256GB', 'OZON', '61450', '90'),
    displayRow('D0000006', '2026W46', '2026-11-11', 'RU', 'HUAWEI', 'Pura 90s Pro Max', '12+256GB', 'OZON', '61990', '90'),
  ];
  const TASK_ROWS = [Object.fromEntries(actual.PRICE_COLUMNS.concat(['创建时间', '原因', '状态', '关联行ID', '备注']).map((c: string) => [c, '']))];
  TASK_ROWS[0]['行ID'] = 'R0000001';
  TASK_ROWS[0]['国家编码'] = 'RU';
  TASK_ROWS[0]['国家名'] = 'R国';
  TASK_ROWS[0]['品牌'] = 'HUAWEI';
  TASK_ROWS[0]['型号'] = 'Pura 90s Pro Max';
  TASK_ROWS[0]['平台'] = 'DNS';
  TASK_ROWS[0]['周'] = '2026W46';
  TASK_ROWS[0]['原因'] = '该周价格缺失';
  TASK_ROWS[0]['状态'] = '待补采';
  const ISSUES = [
    { id: 'iss1', kind: 'outlier' as const, kindLabel: '极值', key: ['RU', 'HUAWEI', 'Pura 90s Pro Max', '2026W48', 'DNS'], rowIds: ['P0000002'], detail: '成交价 $800.00，同产品同国家中位 $770.00（1.04 倍）' },
    { id: 'iss2', kind: 'mom' as const, kindLabel: '环比异常', key: ['RU', 'DNS'], rowIds: ['P0000001', 'P0000002'], detail: '2026W47 $700.00 → 2026W48 $800.00（+14%）' },
  ];
  const applyQuery = (table: string, params: QueryParams): { total: number; rows: Record<string, string>[] } => {
    let rs = table === '补采任务' ? TASK_ROWS : DISPLAY_ROWS;
    for (const [k, v] of Object.entries(params.filters ?? {})) {
      if (v === '' || v == null) continue;
      rs = rs.filter((r) => (r[k] ?? '') === v);
    }
    if (params.weekFrom || params.weekTo) {
      const lo = params.weekFrom ?? '';
      const hi = params.weekTo ?? '￭';
      rs = rs.filter((r) => lo <= r['周'] && r['周'] <= hi);
    }
    if (params.q) {
      const needle = params.q.toLowerCase();
      rs = rs.filter((r) => Object.values(r).some((v) => (v ?? '').toLowerCase().includes(needle)));
    }
    return { total: rs.length, rows: rs.slice(params.offset ?? 0, (params.offset ?? 0) + (params.limit ?? 100)) };
  };
  const queryTable = vi.fn(async (table: string, params: QueryParams = {}) => {
    const { total, rows } = applyQuery(table, params);
    const columns = table === actual.DISPLAY_PRICE_TABLE ? actual.DISPLAY_PRICE_COLUMNS : actual.PRICE_COLUMNS;
    return { total, rows, columns };
  });
  return {
    ...actual,
    queryTable,
    fetchAllRows: vi.fn(async (table: string, params: QueryParams = {}) => {
      const { total, rows } = applyQuery(table, { ...params, offset: 0, limit: 5000 });
      const columns = table === actual.DISPLAY_PRICE_TABLE ? actual.DISPLAY_PRICE_COLUMNS : actual.PRICE_COLUMNS;
      return { total, rows, columns };
    }),
    fetchCleanCheck: vi.fn(async () => ({
      total: ISSUES.length,
      counts: { outlier: 1, mom: 1 },
      issues: ISSUES,
      config: { ...actual.DEFAULT_CLEAN_CONFIG },
      defaults: { ...actual.DEFAULT_CLEAN_CONFIG },
    })),
    fetchRawCommitStatus: vi.fn(async () => ({
      rawRows: 8,
      displayRows: 6,
      hasPendingRawCommit: true,
      tablesVersion: 'viewed-price-version',
      preview: {
        rawRows: 8,
        dashboardRows: 6,
        collapsedVersions: 2,
        manualTrusted: 1,
        willInsert: 1,
        willUpdate: 2,
        willRemoveOnReplace: 0,
      },
    })),
    commitRawToDisplay: vi.fn(async (mode: 'upsert' | 'replace' = 'upsert') => ({
      ok: true,
      mode,
      changed: true,
      rawRows: 8,
      displayRows: 7,
      collapsedVersions: 2,
      manualTrusted: 1,
      inserted: 1,
      updated: 2,
      removed: 0,
      backupId: 'BK-COMMIT-1',
    })),
    clearTable: vi.fn(async () => ({
      cleared: 6,
      backupId: 'BK-CLEAR-1',
      tablesVersion: 'v-clear',
      packVersion: 'p-clear',
      autoPublished: true,
      packError: null,
    })),
    updateCleanConfig: vi.fn(async (body: { config?: Partial<typeof actual.DEFAULT_CLEAN_CONFIG>; reset?: boolean }) => ({
      ok: true,
      config: body.reset ? { ...actual.DEFAULT_CLEAN_CONFIG } : { ...actual.DEFAULT_CLEAN_CONFIG, ...body.config },
      defaults: { ...actual.DEFAULT_CLEAN_CONFIG },
      total: ISSUES.length,
      counts: { outlier: 1, mom: 1 },
    })),
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 0, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-1', deleted: 0 })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    resolveIssue: vi.fn(async () => ({ ok: true, backupId: 'BK-2' })),
    ignoreIssuesBatch: vi.fn(async (ids: string[]) => ({ ok: true, ignored: ids.length, missing: [] })),
  };
});

// Config 深链测试里的旁支页面 / 页头减负（Config 只挂当前分区）
vi.mock('../../../components/PageHeader', () => ({ default: () => null }));
vi.mock('../ProductTreePage', () => ({ default: () => null }));
vi.mock('../BenchmarkPage', () => ({ default: () => null }));
vi.mock('../PromoPage', () => ({ default: () => null }));
vi.mock('../BrandOrderPage', () => ({ default: () => null }));
vi.mock('../BackupsPage', () => ({ default: () => null }));

import PriceDetailPage from '../PriceDetailPage';
import { dimProduct } from '../../../data';
import { INDUSTRY_LABELS } from '../../../dataModel/scope';
import Config from '../../Config';
import { commitRawToDisplay, DISPLAY_PRICE_TABLE, queryTable, refreshPack, writeRows } from '../../../data/adminApi';

type Mock = { mock: { calls: unknown[][] } };
const callsOf = (fn: unknown): unknown[][] => (fn as Mock).mock.calls;

const renderPage = (): void => {
  function Host() {
    const [filters, setFilters] = useState<PriceFilters>({});
    return <PriceDetailPage canEdit filters={filters} onFiltersChange={(f) => { onFiltersChange(f); setFilters(f); }} />;
  }
  render(
    <AntApp>
      <Host />
    </AntApp>,
  );
};

beforeEach(() => {
  onFiltersChange.mockClear();
  window.history.replaceState(null, '', '/?p=config&s=price');
  if (!Element.prototype.scrollIntoView) (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.mocked(adminApi.fetchCleanCheck).mockImplementation(async () => ({
    total: 2, counts: { outlier: 1, mom: 1 },
    issues: [
      { id: 'iss1', kind: 'outlier' as const, kindLabel: '极值', key: ['RU', 'HUAWEI', 'Pura 90s Pro Max', '2026W48', 'DNS'], rowIds: ['P0000002'], detail: '' },
      { id: 'iss2', kind: 'mom' as const, kindLabel: '环比异常', key: ['RU', 'DNS'], rowIds: ['P0000001', 'P0000002'], detail: '' },
    ],
    config: { ...adminApi.DEFAULT_CLEAN_CONFIG },
    defaults: { ...adminApi.DEFAULT_CLEAN_CONFIG },
  }));
});

describe('价格明细页（30 列展示明细 + Raw 清洗确认）', () => {
  it('默认落 30 列展示明细：表头不含行ID/店铺/颜色/版本/采信；国家列显示中文名；无等宽字体', async () => {
    renderPage();
    // 顶部视图切换默认是「展示明细」
    expect(screen.getByTestId('price-view-switch')).toBeTruthy();
    // 筛选行（antd Select 的占位文字；产业默认锁定「手机」）
    const placeholders = () => [...document.querySelectorAll('.ant-select-selection-placeholder')].map((el) => el.textContent);
    expect(placeholders()).toEqual(expect.arrayContaining(['国家', '品牌', '起始周', '结束周', '平台']));
    expect(document.querySelector('.ant-select[aria-label="产业"]')).not.toBeNull();
    expect(screen.getByPlaceholderText('搜索型号 / 品牌 / 规格 / 平台')).toBeTruthy();
    expect(screen.queryByTestId('only-issues')).toBeNull();
    // 工具行
    expect(screen.getByTestId('open-import')).toBeTruthy();
    expect(screen.getByTestId('open-export')).toBeTruthy();
    expect(screen.getByTestId('open-tasks')).toBeTruthy();
    expect(screen.getByTestId('open-other-io')).toBeTruthy();
    expect(screen.getByTestId('add-row').textContent).toContain('新增一行');
    // 表格头：纯净 30 列，不含 Raw 专属列与行ID
    await screen.findAllByText('Pura 90s Pro Max');
    const headers = [...document.querySelectorAll('.ant-table-thead th')].map((th) => th.textContent);
    expect(headers).toContain('周');
    expect(headers).toContain('型号');
    expect(headers).toContain('平台成交价');
    expect(headers).toContain('系列');
    expect(headers).toContain('店铺');
    expect(headers).not.toContain('行ID');
    expect(headers).not.toContain('颜色');
    expect(headers).not.toContain('版本');
    expect(headers).not.toContain('版本说明');
    expect(headers).not.toContain('采信');
    // 国家中文名（R国），编码只在悬停 title
    const cells = screen.getAllByTitle('R国（RU）');
    expect(cells.length).toBeGreaterThanOrEqual(1);
    expect(cells[0].textContent).toBe('R国');
    // 数字列：界面字体 + tabular-nums（tnum class），全页无等宽字体；整数去 .0 并加千分位
    expect(document.body.innerHTML).not.toContain('Geist Mono');
    expect(document.body.innerHTML).not.toContain('ui-monospace');
    expect(screen.getByText('69,990').closest('.tnum')).toBeTruthy();
    // 补采任务计数（待补采 1 条）
    await waitFor(() => expect(screen.getByTestId('open-tasks').textContent).toContain('1'));
    // 品牌列显示品牌显示名（Huawei），键只进 title
    const brandCells = screen.getAllByTitle('HUAWEI').filter((el) => el.getAttribute('role') === 'button' && (el.getAttribute('aria-label') ?? '').startsWith('品牌：'));
    expect(brandCells.length).toBeGreaterThan(0);
    expect(brandCells[0].textContent).toBe('Huawei');
  });

  it('补采任务面板列出待补采任务并可导出清单', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    fireEvent.click(screen.getByTestId('open-tasks'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog as HTMLElement).findByText('该周价格缺失')).toBeTruthy();
    expect(within(dialog as HTMLElement).getByText('待补采')).toBeTruthy();
    const fetchMock = vi.fn(async (_url: unknown) => new Response(new Blob(['x']), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:export') });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      fireEvent.click(within(dialog as HTMLElement).getByTestId('export-recrawl'));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/export?');
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain(encodeURIComponent('状态'));
    } finally {
      clickSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('深链 ?cc=&industry=&brand=&model=&week=&row= 预设筛选并高亮目标行', async () => {
    window.history.replaceState(null, '', '/?p=config&s=price&cc=RU&industry=手机&brand=HUAWEI&model=Pura%2090s%20Pro%20Max&week=2026W48&row=D0000002');
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    await waitFor(() =>
      expect(onFiltersChange).toHaveBeenCalledWith(
        expect.objectContaining({ 国家编码: 'RU', 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 90s Pro Max', weekFrom: '2026W48', weekTo: '2026W48' }),
      ),
    );
    const dlCall = callsOf(queryTable)
      .filter((c) => c[0] === DISPLAY_PRICE_TABLE)
      .map((c) => c[1] as QueryParams)
      .find((p) => p.weekFrom === '2026W48');
    expect(dlCall).toBeTruthy();
    expect(dlCall?.weekTo).toBe('2026W48');
    await waitFor(() => expect(document.querySelector('tr[data-row-key="D0000002"]')?.className).toContain('lpl-admin-price-target'));
  });

  it('30 列展示明细支持常驻多选、全选当前页/全部筛选及批量改价编辑（写入看板价格表，不含店铺字段）', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    const boxes = document.querySelectorAll('.ant-table-tbody td.ant-table-selection-column .ant-checkbox-input');
    expect(boxes.length).toBe(6);
    expect((screen.getByTestId('table-batch-edit-btn') as HTMLButtonElement).disabled).toBe(true);

    // 点「全选当前页」→ 选中本页 6 行
    fireEvent.click(screen.getByTestId('table-select-page'));
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('6'));
    expect((screen.getByTestId('table-batch-edit-btn') as HTMLButtonElement).disabled).toBe(false);

    // 点「全选全部筛选」→ 通过 fetchAllRows 查看板价格表选中全部筛选结果
    fireEvent.click(screen.getByTestId('table-select-all'));
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('6'));

    // 清空后仅勾选 D0000001 与 D0000002 并打开「批量改价 / 编辑」
    fireEvent.click(screen.getByTestId('table-clear-selection'));
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('0'));
    const row1Box = document.querySelector('tr[data-row-key="D0000001"] td.ant-table-selection-column .ant-checkbox-input')!;
    const row2Box = document.querySelector('tr[data-row-key="D0000002"] td.ant-table-selection-column .ant-checkbox-input')!;
    fireEvent.click(row1Box);
    fireEvent.click(row2Box);

    fireEvent.click(await screen.findByTestId('table-batch-edit-btn'));
    const modal = await screen.findByTestId('table-batch-edit-modal');
    const dialog = modal.closest('.ant-modal') as HTMLElement;
    expect(within(dialog).queryByTestId('table-batch-store-input')).toBeNull();
    fireEvent.change(within(dialog).getByTestId('table-batch-price-input'), { target: { value: '65000' } });
    fireEvent.change(within(dialog).getByTestId('table-batch-rrp-input'), { target: { value: '70000' } });
    fireEvent.change(within(dialog).getByTestId('table-batch-platform-input'), { target: { value: 'DNS' } });

    const beforeWrites = callsOf(writeRows).length;
    fireEvent.click(within(dialog).getByTestId('table-batch-edit-submit'));
    await waitFor(() => expect(callsOf(writeRows).length).toBe(beforeWrites + 1));
    expect(callsOf(writeRows)[beforeWrites]).toEqual([
      DISPLAY_PRICE_TABLE,
      [
        { 行ID: 'D0000001', 平台成交价: '65000', 平台划线价: '70000', 平台: 'DNS' },
        { 行ID: 'D0000002', 平台成交价: '65000', 平台划线价: '70000' },
      ],
      [],
      '表格批量改价编辑-2行',
      { patch: true },
    ]);
    expect(adminApi.refreshPack).toHaveBeenCalled();
  });

  it('切到「Raw 清洗确认」后显示确认写入横幅，并可通过弹窗把 Raw 收敛写入展示明细', async () => {
    vi.mocked(commitRawToDisplay).mockClear();
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    fireEvent.click(screen.getByText(/Raw 清洗确认/));
    const bar = await screen.findByTestId('raw-commit-bar');
    expect(bar.textContent).toContain('Raw 候选');
    fireEvent.click(screen.getByTestId('open-commit-raw-modal'));
    const commitModal = await screen.findByTestId('commit-raw-modal');
    expect(commitModal.textContent).toContain('按组更新（推荐）');
    expect(commitModal.textContent).toContain('全量覆盖展示明细');
    fireEvent.click(screen.getByTestId('confirm-commit-raw'));
    await waitFor(() => expect(commitRawToDisplay).toHaveBeenCalledWith('upsert', 'viewed-price-version'));
    expect(adminApi.refreshPack).toHaveBeenCalled();
  });

  it('确认前重新查预览，预览失败、空结果或无版本号时不能沿用旧版本覆盖', async () => {
    const status = await adminApi.fetchRawCommitStatus();
    const fetchStatus = vi.mocked(adminApi.fetchRawCommitStatus);
    vi.mocked(commitRawToDisplay).mockClear();
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    fireEvent.click(screen.getByText(/Raw 清洗确认/));
    await screen.findByTestId('raw-commit-bar');
    fetchStatus.mockRejectedValueOnce(new Error('离线'));
    fireEvent.click(screen.getByTestId('open-commit-raw-modal'));
    const dlg = await screen.findByTestId('commit-raw-modal');
    const confirm = screen.getByTestId('confirm-commit-raw') as HTMLButtonElement;
    await within(dlg).findByText('重新加载预览');
    expect(confirm.disabled).toBe(true);
    fetchStatus.mockResolvedValueOnce({ ...status, tablesVersion: null });
    fireEvent.click(within(dlg).getByText('重新加载预览'));
    await within(dlg).findByText('重新加载预览');
    expect(confirm.disabled).toBe(true);
    fetchStatus.mockResolvedValueOnce({ ...status, rawRows: 0, preview: { ...status.preview, dashboardRows: 0 } });
    fireEvent.click(within(dlg).getByText('重新加载预览'));
    await within(dlg).findByText(/没有可写入的 Raw 价格/);
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(commitRawToDisplay).not.toHaveBeenCalled();
  });

  it('没有待发布标记仍展示实际差异，覆盖预览包括受保护的手工修订', async () => {
    const status = await adminApi.fetchRawCommitStatus();
    const diff = { ...status, hasPendingRawCommit: false, preview: { ...status.preview, protectedManual: 2, willRemoveOnReplace: 1 } };
    vi.mocked(adminApi.fetchRawCommitStatus).mockResolvedValueOnce(diff);
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    fireEvent.click(screen.getByText(/Raw 清洗确认/));
    const bar = await screen.findByTestId('raw-commit-bar');
    expect(bar.textContent).toContain('与展示明细有差异');
    vi.mocked(adminApi.fetchRawCommitStatus).mockResolvedValueOnce({ ...diff, tablesVersion: 'fresh-v2' });
    fireEvent.click(screen.getByTestId('open-commit-raw-modal'));
    const dlg = await screen.findByTestId('commit-raw-modal');
    expect(dlg.textContent).toContain('+1 / 2');
    fireEvent.click(within(dlg).getByText('全量覆盖展示明细'));
    expect(dlg.textContent).toContain('+1 / 4');
    expect(dlg.textContent).toContain('覆盖 2 行手工修订');
    fireEvent.click(screen.getByTestId('confirm-commit-raw'));
    await waitFor(() => expect(commitRawToDisplay).toHaveBeenCalledWith('replace', 'fresh-v2'));
  });

  it('清空全表前无法读取整表行数和版本时保持禁用', async () => {
    vi.mocked(adminApi.clearTable).mockClear();
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    vi.mocked(adminApi.fetchRawCommitStatus).mockRejectedValueOnce(new Error('离线'));
    fireEvent.click(screen.getByTestId('table-clear-all-btn'));
    const dlg = await screen.findByTestId('table-clear-all-modal');
    fireEvent.change(screen.getByTestId('table-clear-all-confirm-input'), { target: { value: '清空全表' } });
    await within(dlg).findByText(/无法核对整表行数/);
    const submit = screen.getByTestId('table-clear-all-submit') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(adminApi.clearTable).not.toHaveBeenCalled();
  });

  it('支持切换每页条数与二次确认「清空全表」（输入「清空全表」后调用 clearTable）', async () => {
    vi.mocked(adminApi.clearTable).mockClear();
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    // 分页条启用每页条数选择器（ant-pagination-options-size-changer）
    expect(document.querySelector('.ant-pagination-options-size-changer')).toBeTruthy();

    // 点击「清空全表」打开强确认弹窗：未输入「清空全表」前提交按钮禁用
    fireEvent.click(screen.getByTestId('table-clear-all-btn'));
    const clearModal = await screen.findByTestId('table-clear-all-modal');
    expect(clearModal.textContent).toContain('看板价格表');
    const submitBtn = screen.getByTestId('table-clear-all-submit') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('table-clear-all-confirm-input'), { target: { value: '清空全表' } });
    expect(submitBtn.disabled).toBe(false);
    fireEvent.click(submitBtn);
    await waitFor(() => expect(adminApi.clearTable).toHaveBeenCalledWith(DISPLAY_PRICE_TABLE, `清空全表-${DISPLAY_PRICE_TABLE}`, 'viewed-price-version'));
    expect(adminApi.refreshPack).toHaveBeenCalled();
  });

  // ---- 阈值设置弹窗（2026-12-04 审计 C-23）----
  const openThreshold = async (config: Record<string, number>): Promise<void> => {
    vi.mocked(adminApi.fetchCleanCheck).mockResolvedValue({
      total: 0, counts: {}, issues: [],
      config: { ...adminApi.DEFAULT_CLEAN_CONFIG, ...config },
      defaults: { ...adminApi.DEFAULT_CLEAN_CONFIG },
    });
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    fireEvent.click(screen.getByTestId('clean-threshold-btn'));
    await screen.findByTestId('clean-threshold-modal');
  };
  const messageText = (): string => [...document.querySelectorAll('.ant-message-notice-content')].map((el) => el.textContent ?? '').join('|');
  const isClosing = (el: Element | null): boolean => !!el?.closest('.ant-fade-leave, .ant-zoom-leave');
  const liveConfirms = (): HTMLElement[] =>
    [...document.querySelectorAll('.ant-modal-confirm')].filter((el) => !isClosing(el)) as HTMLElement[];
  const confirmDialog = (): HTMLElement => liveConfirms()[liveConfirms().length - 1];

  it('阈值弹窗：百分比保留一位小数（0.205 显示 20.5 而不是 21）；没改的字段提交时沿用服务端现值', async () => {
    const mockUpdate = vi.mocked(adminApi.updateCleanConfig);
    mockUpdate.mockClear();
    await openThreshold({ mom_ratio: 0.205, cross_platform_ratio: 0.3333 });
    expect(screen.getByLabelText('离均值偏离倍率')).toBeTruthy();
    const momInput = screen.getByLabelText('环比波动阈值') as HTMLInputElement;
    expect(momInput.value, '百分比字段应保留一位小数').toBe('20.5');
    expect((screen.getByLabelText('跨平台偏离') as HTMLInputElement).value).toBe('33.3');
    fireEvent.change(momInput, { target: { value: '15' } });
    fireEvent.click(screen.getByTestId('clean-threshold-save'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0]?.[0]).toEqual({ config: { ...adminApi.DEFAULT_CLEAN_CONFIG, mom_ratio: 0.15, cross_platform_ratio: 0.3333 } });
    await waitFor(() => expect(isClosing(screen.getByTestId('clean-threshold-modal')), '保存成功后弹层关闭').toBe(true));
    await waitFor(() => expect(messageText()).toContain('异常阈值已保存并重算'));
  });

  it('阈值弹窗：清空输入后保存被拦——不发请求、指明哪一项没填', async () => {
    const mockUpdate = vi.mocked(adminApi.updateCleanConfig);
    mockUpdate.mockClear();
    await openThreshold({});
    const momInput = screen.getByLabelText('环比波动阈值') as HTMLInputElement;
    fireEvent.change(momInput, { target: { value: '' } });
    expect(momInput.value).toBe('');
    const alert = screen.getByTestId('clean-threshold-error');
    expect(alert.textContent).toBe('环比波动阈值未填写');
    expect(alert.getAttribute('role')).toBe('alert');
    const save = screen.getByTestId('clean-threshold-save');
    expect((save as HTMLButtonElement).disabled, '有未填写项时保存置灰').toBe(true);
    fireEvent.click(save);
    expect(mockUpdate, '清空后不得发请求').not.toHaveBeenCalled();
    expect(screen.getByTestId('clean-threshold-modal')).toBeTruthy();
    fireEvent.change(momInput, { target: { value: '30' } });
    expect(screen.queryByTestId('clean-threshold-error')).toBeNull();
    expect((screen.getByTestId('clean-threshold-save') as HTMLButtonElement).disabled).toBe(false);
  });

  it('阈值弹窗：划线价上限不大于下限时拦住并提示；越界值在提交前校验', async () => {
    const mockUpdate = vi.mocked(adminApi.updateCleanConfig);
    mockUpdate.mockClear();
    await openThreshold({ rrp_ratio_low: 1.0, rrp_ratio_high: 2.0 });
    fireEvent.change(screen.getByLabelText('划线价比例下限'), { target: { value: '3' } });
    expect(screen.getByTestId('clean-threshold-error').textContent).toBe('划线价比例上限须大于下限');
    expect((screen.getByTestId('threshold-rrp-high') as HTMLInputElement).closest('.ant-input-number')?.classList.contains('ant-input-number-status-error'), '不合法的那一项标红').toBe(true);
    expect((screen.getByTestId('clean-threshold-save') as HTMLButtonElement).disabled).toBe(true);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('阈值弹窗：保存被服务端拒绝时弹层不关、输入保留，并提示服务端原因', async () => {
    vi.mocked(adminApi.updateCleanConfig).mockRejectedValueOnce(new adminApi.AdminApiError(400, '环比波动阈值应在 0.01–5 之间'));
    await openThreshold({});
    fireEvent.change(screen.getByLabelText('环比波动阈值'), { target: { value: '15' } });
    fireEvent.click(screen.getByTestId('clean-threshold-save'));
    await waitFor(() => expect(messageText()).toContain('环比波动阈值应在 0.01–5 之间'));
    expect(screen.getByTestId('clean-threshold-modal'), '失败后弹层应保留').toBeTruthy();
    expect((screen.getByLabelText('环比波动阈值') as HTMLInputElement).value, '失败后输入应保留').toBe('15.0');
  });

  it('阈值弹窗：现值已等于默认值时「恢复默认」置灰', async () => {
    await openThreshold({});
    expect((screen.getByTestId('clean-threshold-reset') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('clean-threshold-undo')).toBeNull();
  });

  it('恢复默认先确认：列出会被改掉的现值与默认值；取消不发请求；确认后成功提示带旧值，并可一步撤销', async () => {
    const mockUpdate = vi.mocked(adminApi.updateCleanConfig);
    mockUpdate.mockClear();
    const custom = { ...adminApi.DEFAULT_CLEAN_CONFIG, mom_ratio: 0.3, outlier_factor: 2 };
    await openThreshold({ mom_ratio: 0.3, outlier_factor: 2 });
    fireEvent.click(screen.getByTestId('clean-threshold-reset'));
    const dlg = await waitFor(() => { const d = confirmDialog(); expect(d, '应弹出恢复默认确认框').toBeTruthy(); return d; });
    expect(dlg.textContent).toContain('恢复默认阈值？');
    expect(dlg.textContent).toContain('当前：离均值偏离倍率 2倍 · 环比波动阈值 30%');
    expect(dlg.textContent).toContain('恢复为：离均值偏离倍率 1.8倍 · 环比波动阈值 20%');
    expect(dlg.textContent).not.toContain('跨平台偏离');
    fireEvent.click(within(dlg).getByRole('button', { name: /取\s*消/ }));
    await waitFor(() => expect(liveConfirms()).toHaveLength(0));
    expect(mockUpdate, '取消不得发请求').not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('clean-threshold-reset'));
    const dlg2 = await waitFor(() => { const d = confirmDialog(); expect(d, '再次点击应重新弹出确认框').toBeTruthy(); return d; });
    fireEvent.click(within(dlg2).getByRole('button', { name: /恢复默认/ }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0]?.[0]).toEqual({ reset: true });
    await waitFor(() => expect(messageText()).toContain('已恢复默认并重算；此前为 离均值偏离倍率 2倍 · 环比波动阈值 30%'));
    expect(screen.getByTestId('clean-threshold-modal')).toBeTruthy();
    const undo = await screen.findByTestId('clean-threshold-undo');
    fireEvent.click(undo);
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2));
    expect(mockUpdate.mock.calls[1]?.[0]).toEqual({ config: custom });
    await waitFor(() => expect(screen.queryByTestId('clean-threshold-undo')).toBeNull());
    await waitFor(() => expect(messageText()).toContain('已撤销恢复并重算'));
  });
  it('保存成功但看板刷新失败时给警告和实际原因，不宣称刷新成功', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    const cell = screen.getAllByLabelText(/^周：2026W48/)[0];
    fireEvent.doubleClick(cell);
    const input = await screen.findByDisplayValue('2026W48');
    fireEvent.change(input, { target: { value: '2026W47' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    vi.mocked(refreshPack).mockResolvedValue({ ok: false, reason: '看板构建失败' });
    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(within(dirtyBar).getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => expect(messageText()).toContain('看板构建失败'));
    expect(messageText()).toContain('已保存，备份编号');
    expect(messageText()).not.toContain('已保存并刷新看板');
  });

  it('价格链接通过共享外链打开，零草稿零请求；独立编辑仍写入草稿', async () => {
    const row = Object.fromEntries(adminApi.DISPLAY_PRICE_COLUMNS.map((c) => [c, '']));
    Object.assign(row, {
      行ID: 'D-LINK', 周: '2026W48', 采集日期: '2026-11-25', 国家编码: 'RU', 国家名: 'R国',
      区域: '欧亚', 币种: 'RUB', '汇率(本币/美元)': '90', 产业: '手机', 品牌: 'HUAWEI',
      型号: 'Pura 90s Pro Max', 配置1: '12+256GB', 平台: 'OZON', 平台成交价: '69990',
      链接: 'https://example.com/item',
    });
    vi.mocked(adminApi.queryTable).mockImplementation(async (table: string) => table === adminApi.DISPLAY_PRICE_TABLE
      ? { total: 1, rows: [row], columns: adminApi.DISPLAY_PRICE_COLUMNS }
      : { total: 0, rows: [], columns: [] });
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    const link = screen.queryByRole('link', { name: /打开商品链接/ });
    expect(link).not.toBeNull();
    link!.addEventListener('click', (event) => event.preventDefault(), { once: true });
    vi.mocked(writeRows).mockClear();
    vi.mocked(refreshPack).mockClear();
    const queryCalls = vi.mocked(adminApi.queryTable).mock.calls.length;
    fireEvent.click(link!);
    expect(vi.mocked(adminApi.queryTable).mock.calls).toHaveLength(queryCalls);
    expect(writeRows).not.toHaveBeenCalled();
    expect(refreshPack).not.toHaveBeenCalled();
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '编辑链接' }));
    const input = screen.getByRole('textbox', { name: '链接' });
    fireEvent.change(input, { target: { value: 'https://example.com/edited' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect((await screen.findByTestId('admin-dirty-bar')).textContent).toContain('待保存 1 处');
  });

  it('空价格链接单击即可编辑，并按 draft.edit 产生一处草稿', async () => {
    const row = Object.fromEntries(adminApi.DISPLAY_PRICE_COLUMNS.map((c) => [c, '']));
    Object.assign(row, {
      行ID: 'D-EMPTY-LINK', 周: '2026W48', 采集日期: '2026-11-25', 国家编码: 'RU', 国家名: 'R国',
      区域: '欧亚', 币种: 'RUB', '汇率(本币/美元)': '90', 产业: '手机', 品牌: 'HUAWEI',
      型号: 'Pura 90s Pro Max', 配置1: '12+256GB', 平台: 'OZON', 平台成交价: '69990', 链接: '',
    });
    vi.mocked(adminApi.queryTable).mockImplementation(async (table: string) => table === adminApi.DISPLAY_PRICE_TABLE
      ? { total: 1, rows: [row], columns: adminApi.DISPLAY_PRICE_COLUMNS }
      : { total: 0, rows: [], columns: [] });
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    const empty = screen.queryByLabelText('链接：空，单击编辑');
    expect(empty).not.toBeNull();
    fireEvent.click(empty!);
    const input = screen.getByRole('textbox', { name: '链接' });
    fireEvent.change(input, { target: { value: 'https://example.com/new' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.blur(input);
    expect((await screen.findByTestId('admin-dirty-bar')).textContent).toContain('待保存 1 处');
  });

  it('顶部国家筛选支持完整国家代码，并清空失效依赖条件', async () => {
    renderPage();
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '国家' }));
    fireEvent.change(screen.getByRole('combobox', { name: '国家' }), { target: { value: 'my' } });
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /马来西亚/ }));
    await waitFor(() => {
      expect(onFiltersChange).toHaveBeenCalledWith(expect.objectContaining({
        国家编码: 'MY', 平台: undefined, 品牌: undefined, 型号: undefined, 配置1: undefined,
      }));
    });
  });

  it('周列保留完整周次宽度，型号正文显示传播名并保留原型号提示', async () => {
    const marketed = dimProduct.find((p) => (p.marketing_name ?? '').trim());
    expect(marketed).toBeTruthy();
    vi.mocked(adminApi.queryTable).mockImplementation(async (table: string) => {
      if (table !== adminApi.DISPLAY_PRICE_TABLE) return { total: 0, rows: [], columns: [] };
      const row = Object.fromEntries(adminApi.DISPLAY_PRICE_COLUMNS.map((c) => [c, '']));
      Object.assign(row, {
        行ID: 'D-MARKETING', 周: '2026W48', 采集日期: '2026-11-25', 国家编码: 'RU', 国家名: 'R国',
        区域: '欧亚', 币种: 'RUB', '汇率(本币/美元)': '90', 产业: INDUSTRY_LABELS[marketed!.industry],
        品牌: marketed!.brand, 型号: marketed!.model_name, 平台: 'OZON', 平台成交价: '69990',
      });
      return { total: 1, rows: [row], columns: adminApi.DISPLAY_PRICE_COLUMNS };
    });
    renderPage();
    const name = await screen.findByText(marketed!.marketing_name!);
    expect(name.getAttribute('title')).toContain(marketed!.model_name);
    await waitFor(() => {
      const weekHeader = screen.getByRole('columnheader', { name: /^周/ });
      expect(weekHeader).toBeTruthy();
      const index = Array.from(weekHeader.parentElement!.children).indexOf(weekHeader);
      const col = weekHeader.closest('table')!.querySelectorAll('colgroup col')[index] as HTMLElement;
      expect(Number.parseFloat(col.style.width)).toBeGreaterThanOrEqual(88);
    });
  });
});

describe('Config 分区与 ?s= 深链', () => {
  const selectedTab = (): string => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? '';

  it('?s=price 直达价格明细页；旧链接 ?s=io / ?s=clean / ?s=cleaner 也落到价格明细页且侧边栏无全量表清洗工具', async () => {
    for (const s of ['price', 'io', 'clean', 'cleaner']) {
      cleanup();
      window.history.replaceState(null, '', `/?p=config&s=${s}`);
      render(<Config />);
      await waitFor(() => expect(selectedTab()).toBe('价格明细'));
      const tabs = [...document.querySelectorAll('[role="tab"]')].map((el) => el.textContent ?? '');
      expect(tabs.join('|')).not.toContain('全量表清洗');
    }
  });

  it('?s=benchmark 直达竞品对标（「编辑对标」链接落点）；切换分区写回 ?s=', async () => {
    window.history.replaceState(null, '', '/?p=config&s=benchmark');
    render(<Config />);
    await waitFor(() => expect(selectedTab()).toBe('竞品对标'));
    fireEvent.click(screen.getByRole('tab', { name: '备份恢复' }));
    await waitFor(() => expect(selectedTab()).toBe('备份恢复'));
    expect(window.location.search).toContain('s=backups');
  });

  it('?s=abc（未知分区）回落到首个可见分区后地址栏同步；旧链接 ?s=io 与「价格明细」同义，不改写', async () => {
    window.history.replaceState(null, '', '/?p=config&s=abc');
    render(<Config />);
    await waitFor(() => expect(selectedTab()).toBe('产品覆盖'));
    await waitFor(() => expect(window.location.search).toBe('?p=config&s=tree'));
    cleanup();

    window.history.replaceState(null, '', '/?p=config&s=io');
    render(<Config />);
    await waitFor(() => expect(selectedTab()).toBe('价格明细'));
    expect(window.location.search).toBe('?p=config&s=io');
  });
});
