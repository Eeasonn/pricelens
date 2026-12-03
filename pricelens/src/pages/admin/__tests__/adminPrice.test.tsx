// 价格明细合并页（2026-12-02）交互回归：渲染结构 / 国家中文名 / 无等宽字体 / 无行ID列 /
// 异常标记与处理入口 / 改版本弹层 / 补采任务面板 / 深链参数预设筛选 / Config ?s= 分区直达。
// adminApi 用 importOriginal + 覆盖写函数：queryTable 模拟服务端筛选 / 周区间 / 分页口径。
// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntApp } from 'antd';
import * as adminApi from '../../../data/adminApi';
import type { QueryParams } from '../../../data/adminApi';
import type { PriceFilters } from '../PriceDetailPage';

const onFiltersChange = vi.fn();

// jsdom 没有 matchMedia（antd 响应式栅格 / Modal 需要断点查询）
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
  function row(id: string, week: string, ver: string, note: string, date: string, cc: string, brand: string, model: string,
               c1: string, platform: string, price: string, fx: string): Record<string, string> {
    return {
      行ID: id, 周: week, 版本: ver, 版本说明: note, 采信: '', 采集日期: date, 国家编码: cc, 国家名: cc === 'RU' ? 'R国' : '沙特',
      区域: '', 币种: cc === 'RU' ? 'RUB' : 'SAR', '汇率(本币/美元)': fx, 产业: '手机', 品牌: brand, 型号: model,
      配置1: c1, 配置2: '', 配置3: '', 配置4: '', 网络制式: '', 材质: '', 平台: platform,
      平台成交价: price, 平台划线价: '', 折扣率: '', '平台成交价(美元)': String(Number(price) / Number(fx)),
      '平台划线价(美元)': '', 是否套装: '否', 分期: '', 促销权益: '', 链接: '', 截图: '',
    };
  }
  const PRICE_ROWS = [
    row('P0000001', '2026W48', '1', '', '2026-11-25', 'RU', 'HUAWEI', 'Pura 90s Pro Max', '12+256GB', 'OZON', '69990', '90'),
    row('P0000002', '2026W48', '1', '', '2026-11-25', 'RU', 'HUAWEI', 'Pura 90s Pro Max', '12+256GB', 'DNS', '71990', '90'),
    row('P0000003', '2026W48', '2', '补采', '2026-11-26', 'RU', 'HUAWEI', 'Pura 90s Pro Max', '12+256GB', 'OZON', '68990', '90'),
    row('P0000004', '2026W47', '1', '', '2026-11-18', 'SA', 'HUAWEI', 'Pura 90s Pro Max', '12+256GB', 'NOON', '3599', '3.75'),
    // 环比异常的「参考」需要历史周：给 OZON 补 W46 / W47 两周
    row('P0000005', '2026W47', '1', '', '2026-11-18', 'RU', 'HUAWEI', 'Pura 90s Pro Max', '12+256GB', 'OZON', '61450', '90'),
    row('P0000006', '2026W46', '1', '', '2026-11-11', 'RU', 'HUAWEI', 'Pura 90s Pro Max', '12+256GB', 'OZON', '61990', '90'),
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
    let rs = table === '补采任务' ? TASK_ROWS : PRICE_ROWS;
    for (const [k, v] of Object.entries(params.filters ?? {})) rs = rs.filter((r) => (r[k] ?? '') === v);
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
    return { total, rows, columns: actual.PRICE_COLUMNS };
  });
  return {
    ...actual,
    queryTable,
    fetchAllRows: vi.fn(async (table: string, params: QueryParams = {}) => {
      const { total, rows } = applyQuery(table, { ...params, offset: 0, limit: 5000 });
      return { total, rows, columns: actual.PRICE_COLUMNS };
    }),
    fetchCleanCheck: vi.fn(async () => ({
      total: ISSUES.length,
      counts: { outlier: 1, mom: 1 },
      issues: ISSUES,
      config: { ...actual.DEFAULT_CLEAN_CONFIG },
      defaults: { ...actual.DEFAULT_CLEAN_CONFIG },
    })),
    updateCleanConfig: vi.fn(async (body: { config?: Partial<typeof actual.DEFAULT_CLEAN_CONFIG>; reset?: boolean }) => ({
      ok: true,
      config: body.reset ? { ...actual.DEFAULT_CLEAN_CONFIG } : { ...actual.DEFAULT_CLEAN_CONFIG, ...body.config },
      defaults: { ...actual.DEFAULT_CLEAN_CONFIG },
      total: ISSUES.length,
      counts: { outlier: 1, mom: 1 },
    })),
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 0, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-1', deleted: 0 })),
    refreshPack: vi.fn(async () => true),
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
import Config from '../../Config';
import { ignoreIssuesBatch, queryTable, writeRows } from '../../../data/adminApi';

type Mock = { mock: { calls: unknown[][] } };
const callsOf = (fn: unknown): unknown[][] => (fn as Mock).mock.calls;

const renderPage = (): void => {
  // Config 持有筛选 state：Host 用 state 承接 onFiltersChange（深链预设后触发按新筛选重查）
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
  if (!Element.prototype.scrollIntoView) (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('价格明细合并页', () => {
  it('渲染筛选行 / 工具行 / 表格头；国家列显示中文名；没有行ID列；不用等宽字体', async () => {
    renderPage();
    // 筛选行（antd Select 的占位文字；产业默认锁定「手机」不再提供空/全部产业）
    const placeholders = () => [...document.querySelectorAll('.ant-select-selection-placeholder')].map((el) => el.textContent);
    expect(placeholders()).toEqual(expect.arrayContaining(['国家', '品牌', '起始周', '结束周', '平台']));
    expect(document.querySelector('.ant-select[aria-label="产业"]')).not.toBeNull();
    expect(screen.getByPlaceholderText('全文搜索（任一列包含）')).toBeTruthy();
    expect(screen.getByTestId('only-issues')).toBeTruthy();
    // 工具行
    expect(screen.getByTestId('open-import')).toBeTruthy();
    expect(screen.getByTestId('open-export')).toBeTruthy();
    expect(screen.getByTestId('open-tasks')).toBeTruthy();
    expect(screen.getByTestId('open-other-io')).toBeTruthy();
    expect(screen.getByTestId('add-row').textContent).toContain('新增一行');
    // 表格头：有「采信 / 版本」，没有「行ID」列
    await screen.findAllByText('Pura 90s Pro Max');
    const headers = [...document.querySelectorAll('.ant-table-thead th')].map((th) => th.textContent);
    expect(headers).toContain('采信');
    expect(headers).toContain('版本');
    expect(headers).not.toContain('行ID');
    // 国家中文名（R国），编码只在悬停 title
    const cells = screen.getAllByTitle('R国（RU）');
    expect(cells.length).toBeGreaterThanOrEqual(1);
    expect(cells[0].textContent).toBe('R国');
    // 数字列：界面字体 + tabular-nums（tnum class），全页无等宽字体
    expect(document.body.innerHTML).not.toContain('Geist Mono');
    expect(document.body.innerHTML).not.toContain('ui-monospace');
    expect(screen.getByText('69990').closest('.tnum')).toBeTruthy();
    // 补采任务计数（待补采 1 条）
    await waitFor(() => expect(screen.getByTestId('open-tasks').textContent).toContain('1'));
    // 品牌列显示品牌显示名（Huawei），键只进 title（第六轮复核：可编辑态此前只显 HUAWEI）
    const brandCells = screen.getAllByTitle('HUAWEI').filter((el) => el.getAttribute('role') === 'button' && (el.getAttribute('aria-label') ?? '').startsWith('品牌：'));
    expect(brandCells.length).toBeGreaterThan(0);
    expect(brandCells[0].textContent).toBe('Huawei');
  });

  it('异常行有 ⚠ 标记，行尾「处理」给出三个入口 + 忽略', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    const marks = screen.getAllByTestId('anomaly-mark');
    expect(marks.length).toBe(2); // P0000001（环比）、P0000002（极值 + 环比）
    const row2 = document.querySelector('tr[data-row-key="P0000002"]')!;
    expect(within(row2 as HTMLElement).getByTestId('anomaly-mark')).toBeTruthy();
    const row4 = document.querySelector('tr[data-row-key="P0000004"]');
    expect(row4?.querySelector('[data-testid="anomaly-mark"]')).toBeNull();
    fireEvent.click(within(row2 as HTMLElement).getByTestId('row-actions'));
    expect(await screen.findByText('改版本（当周各版本 / 采信）')).toBeTruthy();
    expect(screen.getByText('删除该周数据')).toBeTruthy();
    expect(screen.getByText('重新采集并补录')).toBeTruthy();
    expect(screen.getByText('忽略此异常')).toBeTruthy();
  });

  it('改版本弹层列出该周×产品×平台×配置的全部版本行，可采信任一行', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    const row1 = document.querySelector('tr[data-row-key="P0000001"]')!;
    fireEvent.click(within(row1 as HTMLElement).getByTestId('row-actions'));
    fireEvent.click(await screen.findByText('改版本（当周各版本 / 采信）'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog as HTMLElement).findByText('补采')).toBeTruthy(); // 版本 2 的版本说明
    const trustButtons = await within(dialog as HTMLElement).findAllByTestId('trust-version');
    expect(trustButtons.length).toBe(2);
    fireEvent.click(trustButtons[1]); // 采信版本 2
    await waitFor(() => expect(callsOf(writeRows).length).toBeGreaterThan(0));
    const [table, upserts] = callsOf(writeRows)[0] as [string, Record<string, string>[]];
    expect(table).toBe('价格主表');
    expect(upserts[0]['采信']).toBe('是');
    expect(upserts[0]['版本']).toBe('2');
    // 查询用了「周 × 国家 × 平台 × 型号 × 配置」的组筛选
    const groupCall = callsOf(queryTable).find(
      ([t, p]) => t === '价格主表' && (p as QueryParams).filters?.['平台'] === 'OZON',
    );
    expect(groupCall).toBeTruthy();
  });

  it('补采任务面板列出待补采任务并可导出清单', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    fireEvent.click(screen.getByTestId('open-tasks'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog as HTMLElement).findByText('该周价格缺失')).toBeTruthy();
    expect(within(dialog as HTMLElement).getByText('待补采')).toBeTruthy();
    expect(within(dialog as HTMLElement).getByTestId('export-recrawl').getAttribute('href')).toContain('export');
  });

  it('深链 ?cc=&industry=&brand=&model=&week=&row= 预设筛选并高亮目标行', async () => {
    window.history.replaceState(null, '', '/?p=config&s=price&cc=RU&industry=手机&brand=HUAWEI&model=Pura%2090s%20Pro%20Max&week=2026W48&row=P0000002');
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    await waitFor(() =>
      expect(onFiltersChange).toHaveBeenCalledWith(
        expect.objectContaining({ 国家编码: 'RU', 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 90s Pro Max', weekFrom: '2026W48', weekTo: '2026W48' }),
      ),
    );
    // 深链查询把 week 透传成周区间（首帧空筛选的那次查询之后，按预设筛选重查）
    const dlCall = callsOf(queryTable).map((c) => c[1] as QueryParams).find((p) => p.weekFrom === '2026W48');
    expect(dlCall).toBeTruthy();
    expect(dlCall?.weekTo).toBe('2026W48');
    // 目标行高亮
    await waitFor(() => expect(document.querySelector('tr[data-row-key="P0000002"]')?.className).toContain('lpl-admin-price-target'));
  });

  it('「只看异常」走全量行客户端过滤：只剩异常行', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    fireEvent.click(screen.getByTestId('only-issues'));
    await waitFor(() => expect(document.querySelectorAll('.ant-table-tbody tr[data-row-key]').length).toBe(2));
    expect(document.querySelector('tr[data-row-key="P0000004"]')).toBeNull();
  });

  // ---- 第六轮⑤：异常固定列 / 异常类型 chip / 批量处理 / 分类型参考 ----

  it('异常固定列：⚠ + 类型短名（非只看异常模式同样显示），悬停有说明', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    const row1 = document.querySelector('tr[data-row-key="P0000001"]')!;
    const mark = within(row1 as HTMLElement).getByTestId('anomaly-mark');
    expect(mark.textContent).toContain('⚠');
    expect(mark.textContent).toContain('环比异常');
    expect(mark.getAttribute('aria-label')).toContain('环比异常');
  });

  it('异常类型 chip：带各类计数，点 chip = 只看该类（多选叠加 / 再点恢复）', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    const momChip = screen.getByTestId('kind-chip-mom');
    expect(momChip.textContent).toContain('环比异常');
    expect(momChip.textContent).toMatch(/1/); // 环比异常 1 类问题
    const rowCount = () => document.querySelectorAll('.ant-table-tbody tr[data-row-key]').length;
    // 点「环比异常」→ 只剩带环比问题的两行（P0000001 / P0000002）
    fireEvent.click(momChip);
    await waitFor(() => expect(rowCount()).toBe(2));
    expect(document.querySelector('tr[data-row-key="P0000004"]')).toBeNull();
    // 叠加「极值」→ 仍是这两行
    fireEvent.click(screen.getByTestId('kind-chip-outlier'));
    await waitFor(() => expect(rowCount()).toBe(2));
    // 只留「极值」→ 只剩 P0000002
    fireEvent.click(momChip);
    await waitFor(() => expect(rowCount()).toBe(1));
    expect(document.querySelector('tr[data-row-key="P0000001"]')).toBeNull();
    // 全部取消 → 回到普通模式（全量 6 行）
    fireEvent.click(screen.getByTestId('kind-chip-outlier'));
    await waitFor(() => expect(rowCount()).toBe(6));
  });

  it('异常模式批量处理：默认全选当前筛选结果，批量菜单三项在位', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    fireEvent.click(screen.getByTestId('only-issues'));
    await waitFor(() => expect(screen.getByTestId('batch-menu')).toBeTruthy());
    expect(screen.getByTestId('batch-menu').textContent).toContain('2'); // 当前筛选结果 2 行
    fireEvent.click(screen.getByTestId('batch-menu'));
    expect(await screen.findByText('批量忽略（必填备注）')).toBeTruthy();
    expect(screen.getByText('批量重新采集并补录')).toBeTruthy();
    expect(screen.getByText('批量删除该周数据')).toBeTruthy();
    // 两行勾选框默认全选（勾选列 = td.ant-table-selection-column 内的 checkbox）
    const boxes = document.querySelectorAll('.ant-table-tbody td.ant-table-selection-column .ant-checkbox-input');
    expect(boxes.length).toBe(2);
    for (const b of boxes) expect((b as HTMLInputElement).checked).toBe(true);
  });

  it('批量处理一次请求整批（第六轮待办④）：忽略调一次 ignoreIssuesBatch 带全部问题 ID；补采一次写入全部任务；完成后留汇总', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    fireEvent.click(screen.getByTestId('only-issues'));
    await waitFor(() => expect(screen.getByTestId('batch-menu')).toBeTruthy());
    expect(screen.getByTestId('batch-scope').textContent).toContain('全部 2');
    expect(screen.getByTestId('batch-scope').textContent).toContain('当前页');
    // 批量忽略：一次请求、全部问题 ID（iss1 覆盖 P0000002；iss2 覆盖两行 → 去重后两条）
    fireEvent.click(screen.getByTestId('batch-menu'));
    fireEvent.click(await screen.findByText('批量忽略（必填备注）'));
    fireEvent.change(screen.getByLabelText('批量忽略备注'), { target: { value: '已核对' } });
    fireEvent.click(screen.getByRole('button', { name: '批量忽略' }));
    await waitFor(() => expect(callsOf(ignoreIssuesBatch).length).toBe(1));
    expect([...(callsOf(ignoreIssuesBatch)[0] as [string[]])[0]].sort()).toEqual(['iss1', 'iss2']);
    await waitFor(() => expect(screen.getByTestId('batch-progress').textContent).toContain('批量忽略完成：2 项'));
    // 批量补采：一次写入、两条任务
    fireEvent.click(screen.getByTestId('batch-menu'));
    fireEvent.click(await screen.findByText('批量重新采集并补录'));
    fireEvent.change(screen.getByLabelText('批量补采原因'), { target: { value: '复核' } });
    const before = callsOf(writeRows).length;
    fireEvent.click(screen.getByRole('button', { name: '生成补采任务' }));
    await waitFor(() => expect(callsOf(writeRows).length).toBe(before + 1));
    const [table, upserts] = callsOf(writeRows)[before] as [string, Record<string, string>[]];
    expect(table).toBe('补采任务');
    expect(upserts).toHaveLength(2);
    expect(upserts.every((t) => t['原因'] === '复核' && t['状态'] === '待补采')).toBe(true);
  });

  it('环比异常参考展开：最近几周价格 + 环比% + 异常周高亮 + 当周其它平台价', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    const row1 = document.querySelector('tr[data-row-key="P0000001"]')!;
    const expand = row1.querySelector('.ant-table-row-expand-icon') as HTMLElement | null;
    expect(expand, '异常行应有展开按钮').not.toBeNull();
    fireEvent.click(expand!);
    const panel = await screen.findByTestId('ref-mom');
    expect(panel.textContent).toContain('最近 8 周价格');
    expect(panel.textContent).toContain('2026W46');
    expect(panel.textContent).toContain('2026W47');
    expect(panel.textContent).toContain('2026W48');
    expect(panel.textContent).toContain('+12.3%'); // 61450 → 68990（同周多版本取最低）
    // 当周该产品其它平台价（DNS 71990）
    expect(panel.textContent).toContain('DNS');
    expect(panel.textContent).toContain('71,990');
  });

  it('异常清单超过单页上限时自动翻页拉全，不截断靠后异常（如划线价比例异常）', async () => {
    const mockFetch = vi.mocked(adminApi.fetchCleanCheck);
    mockFetch.mockClear();
    const page1 = {
      total: 2,
      counts: { mom: 1, rrp_ratio: 1 },
      issues: [{ id: 'iss-p1', kind: 'mom' as const, kindLabel: '环比异常', key: ['RU', 'OZON'], rowIds: ['P0000001'], detail: 'p1' }],
    };
    const page2 = {
      total: 2,
      counts: { mom: 1, rrp_ratio: 1 },
      issues: [{ id: 'iss-p2', kind: 'rrp_ratio' as const, kindLabel: '划线价比例异常', key: ['RU', 'DNS'], rowIds: ['P0000003'], detail: 'p2' }],
    };
    mockFetch.mockResolvedValueOnce(page1).mockResolvedValueOnce(page2);
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    await waitFor(() => {
      const rrpChip = screen.getByTestId('kind-chip-rrp_ratio');
      expect(rrpChip.textContent).toContain('1');
    });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1]?.[1]).toBe(1);
  });

  it('阈值设置弹窗：可调整异常阈值保存并重算，也支持一键恢复默认', async () => {
    const mockUpdate = vi.mocked(adminApi.updateCleanConfig);
    mockUpdate.mockClear();
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    fireEvent.click(screen.getByTestId('clean-threshold-btn'));
    await screen.findByTestId('clean-threshold-modal');
    const momInput = screen.getByLabelText('环比波动') as HTMLInputElement;
    fireEvent.change(momInput, { target: { value: '15' } });
    fireEvent.click(screen.getByTestId('clean-threshold-save'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0]?.[0]).toMatchObject({ config: expect.objectContaining({ mom_ratio: 0.15 }) });

    // 再打开并点恢复默认
    fireEvent.click(screen.getByTestId('clean-threshold-btn'));
    await screen.findByTestId('clean-threshold-modal');
    fireEvent.click(screen.getByTestId('clean-threshold-reset'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2));
    expect(mockUpdate.mock.calls[1]?.[0]).toEqual({ reset: true });
  });
});

describe('Config 分区与 ?s= 深链', () => {
  const selectedTab = (): string => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? '';

  it('?s=price 直达价格明细合并页；旧链接 ?s=io / ?s=clean 也落到合并页', async () => {
    for (const s of ['price', 'io', 'clean']) {
      cleanup();
      window.history.replaceState(null, '', `/?p=config&s=${s}`);
      render(<Config />);
      await waitFor(() => expect(selectedTab()).toBe('价格明细'));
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
});
