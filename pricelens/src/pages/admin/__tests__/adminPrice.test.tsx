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
    // 与真实链路同口径（2026-12-04 审计 C-01）：空值筛选不生效（queryString 丢空值、服务器 parse_qs 不留空值）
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
  // 表格视图回归：通过 ?view=table 打开表格模式（服务器默认视角为裁决工作台）
  window.history.replaceState(null, '', '/?p=config&s=price&view=table');
  if (!Element.prototype.scrollIntoView) (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  // 阈值用例会临时改写异常清单的返回（换一份现值阈值）：每条用例结束后还原，不串到下一条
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

describe('价格明细合并页', () => {
  it('渲染筛选行 / 工具行 / 表格头；国家列显示中文名；没有行ID列；不用等宽字体', async () => {
    renderPage();
    // 筛选行（antd Select 的占位文字；产业默认锁定「手机」不再提供空/全部产业）
    const placeholders = () => [...document.querySelectorAll('.ant-select-selection-placeholder')].map((el) => el.textContent);
    expect(placeholders()).toEqual(expect.arrayContaining(['国家', '品牌', '起始周', '结束周', '平台']));
    expect(document.querySelector('.ant-select[aria-label="产业"]')).not.toBeNull();
    expect(screen.getByPlaceholderText('搜索型号 / 品牌 / 店铺 / 规格')).toBeTruthy();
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
    // 数字列：界面字体 + tabular-nums（tnum class），全页无等宽字体；整数去 .0 并加千分位
    expect(document.body.innerHTML).not.toContain('Geist Mono');
    expect(document.body.innerHTML).not.toContain('ui-monospace');
    expect(screen.getByText('69,990').closest('.tnum')).toBeTruthy();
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
    expect(await screen.findByText('候选（当周各候选 / 采信）')).toBeTruthy();
    expect(screen.getByText('删除此候选')).toBeTruthy();
    expect(screen.getByText('删除该周数据')).toBeTruthy();
    expect(screen.getByText('重新采集并补录')).toBeTruthy();
    expect(screen.getByText('忽略此异常')).toBeTruthy();
  });

  it('候选对比弹层列出该周×产品×平台×配置的全部候选行，可采信任一行', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    const row1 = document.querySelector('tr[data-row-key="P0000001"]')!;
    fireEvent.click(within(row1 as HTMLElement).getByTestId('row-actions'));
    fireEvent.click(await screen.findByText('候选（当周各候选 / 采信）'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog as HTMLElement).findByText('补采')).toBeTruthy(); // 候选 2 的版本说明
    const trustButtons = await within(dialog as HTMLElement).findAllByTestId('trust-candidate');
    expect(trustButtons.length).toBe(2);
    fireEvent.click(trustButtons[1]); // 采信第 2 条候选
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
    // 导出改走 fetch 下载（2026-12-04 审计 C-17：<a href> 遇到登录失效 / 服务器报错没有任何提示）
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

  it('异常类型 chip 仅暴露 3 类核心异常，数字按行去重，缺数类标「无具体行」（审计 C-25）', async () => {
    // 两个环比问题：m1 挂 [P1, P2]、m2 挂 [P2, P3]（中间周既是上一对的 b 又是下一对的 a）→ 3 行，不是 2 个问题
    const issue = (id: string, kind: 'mom' | 'gap', rowIds: string[]): { id: string; kind: 'mom' | 'gap'; kindLabel: string; key: string[]; rowIds: string[]; detail: string } =>
      ({ id, kind, kindLabel: kind === 'mom' ? '环比异常' : '缺数', key: ['RU', 'OZON'], rowIds, detail: '' });
    vi.mocked(adminApi.fetchCleanCheck).mockResolvedValue({
      total: 2, counts: { mom: 2, gap: 4, outlier: 1 },
      issues: [issue('m1', 'mom', ['P0000001', 'P0000002']), issue('m2', 'mom', ['P0000002', 'P0000003']), issue('o1', 'mom', ['P0000001'])],
      config: { ...adminApi.DEFAULT_CLEAN_CONFIG },
      defaults: { ...adminApi.DEFAULT_CLEAN_CONFIG },
    });
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    expect(screen.getByTestId('kind-chip-outlier').textContent).toContain('离均值差过大');
    expect(screen.queryByTestId('kind-chip-cross_platform')).toBeNull();
    expect(screen.queryByTestId('kind-chip-version_diff')).toBeNull();
    expect(screen.queryByTestId('kind-chip-rrp_ratio')).toBeNull();
    expect(screen.queryByTestId('kind-chip-single_week')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('kind-chip-mom').textContent).toMatch(/环比异常\s*3/));
    // 服务端按问题计是 3（m1 / m2 / o1 都记在 mom 下），chip 上是去重后的 3 行；这里 o1 与 m1 共用 P1，不重复计
    expect(screen.getByTestId('kind-chip-mom').getAttribute('aria-label')).toBe('mom：3 行'.replace('mom', '环比异常'));
    // 缺数类没有具体行：数字取服务端的问题数，并标注清楚
    const gapChip = screen.getByTestId('kind-chip-gap');
    expect(gapChip.textContent).toMatch(/缺数\s*4/);
    expect(gapChip.getAttribute('aria-label'), '缺数 chip 要标明数字是问题数、无具体行').toBe('缺数：4 个问题，无具体行');
    expect(gapChip.getAttribute('title')).toBe('缺数：4 个问题，无具体行');
    // 点缺数：没有行可看，空态说明原因
    fireEvent.click(gapChip);
    await waitFor(() => expect(document.querySelector('.ant-table-placeholder')?.textContent).toContain('缺数类问题没有具体行'));
  });

  it('环比参考展开前一周（a 行）也看得到被标记的 a→b 跳变（审计 C-24）', async () => {
    vi.mocked(adminApi.fetchCleanCheck).mockResolvedValue({
      total: 1, counts: { mom: 1 },
      issues: [{
        id: 'm46', kind: 'mom', kindLabel: '环比异常',
        key: ['RU', 'RUB', 'OZON', 'HUAWEI', 'Pura 90s Pro Max', '12+256GB', '2026W46→2026W47'],
        rowIds: ['P0000006', 'P0000005'], detail: '2026W46 61,990 → 2026W47 61,450（-0.9%）',
      }],
      config: { ...adminApi.DEFAULT_CLEAN_CONFIG },
      defaults: { ...adminApi.DEFAULT_CLEAN_CONFIG },
    });
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    // 展开 a 行（W46）：此前窗口「截至本行周」，表格只有 W46 一行
    const rowA = document.querySelector('tr[data-row-key="P0000006"]')!;
    const expand = rowA.querySelector('.ant-table-row-expand-icon') as HTMLElement | null;
    expect(expand, '环比问题的前一周那一行也应可展开').not.toBeNull();
    fireEvent.click(expand!);
    const panel = await screen.findByTestId('ref-mom');
    const weeks = within(panel).getAllByRole('row').map((tr) => tr.textContent ?? '');
    expect(weeks.join('|')).toContain('2026W46');
    expect(weeks.join('|'), 'a 行展开后参考应延伸到 b 周').toContain('2026W47');
    // 跳变那一周（W47）带 ⚠ 并给出环比
    const w47 = within(panel).getByText(/2026W47/).closest('tr')!;
    expect(w47.textContent).toContain('⚠');
    expect(within(w47 as HTMLElement).getByText('-0.9%')).toBeTruthy();
  });

  it('异常类型 chip：带各类计数，点 chip = 只看该类（多选叠加 / 再点恢复）', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    const momChip = screen.getByTestId('kind-chip-mom');
    expect(momChip.textContent).toContain('环比异常');
    // 数字是「点下去能看到的行数」而不是问题数（2026-12-04 审计 C-25）：iss2 一个问题挂两行
    expect(momChip.textContent).toMatch(/环比异常\s*2/);
    expect(momChip.getAttribute('aria-label')).toBe('环比异常：2 行');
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

  it('异常模式批量处理：不再隐式全选，显式点击「全选全部筛选」后全选当前异常结果，批量菜单三项在位', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    fireEvent.click(screen.getByTestId('only-issues'));
    await waitFor(() => expect(document.querySelectorAll('.ant-table-tbody tr[data-row-key]').length).toBe(2));
    expect(screen.getByTestId('batch-menu').textContent).toContain('0');
    fireEvent.click(screen.getByTestId('table-select-all'));
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('2')); // 当前筛选结果 2 行
    fireEvent.click(screen.getByTestId('batch-menu'));
    expect(await screen.findByText('批量忽略（必填备注）')).toBeTruthy();
    expect(screen.getByText('批量重新采集并补录')).toBeTruthy();
    expect(screen.getByText('批量删除该周数据')).toBeTruthy();
    // 两行勾选框显式全选后勾选（勾选列 = td.ant-table-selection-column 内的 checkbox）
    const boxes = document.querySelectorAll('.ant-table-tbody td.ant-table-selection-column .ant-checkbox-input');
    expect(boxes.length).toBe(2);
    for (const b of boxes) expect((b as HTMLInputElement).checked).toBe(true);
  });

  it('批量处理一次请求整批（第六轮待办④）：忽略调一次 ignoreIssuesBatch 带全部问题 ID；补采一次写入全部任务；完成后留汇总', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    fireEvent.click(screen.getByTestId('only-issues'));
    await waitFor(() => expect(document.querySelectorAll('.ant-table-tbody tr[data-row-key]').length).toBe(2));
    fireEvent.click(screen.getByTestId('table-select-all'));
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('2'));
    // 批量忽略：一次请求、全部问题 ID（iss1 覆盖 P0000002；iss2 覆盖两行 → 去重后两条）
    fireEvent.click(screen.getByTestId('batch-menu'));
    fireEvent.click(await screen.findByText('批量忽略（必填备注）'));
    fireEvent.change(screen.getByLabelText('批量忽略备注'), { target: { value: '已核对' } });
    fireEvent.click(screen.getByRole('button', { name: '批量忽略' }));
    await waitFor(() => expect(callsOf(ignoreIssuesBatch).length).toBe(1));
    expect([...(callsOf(ignoreIssuesBatch)[0] as [string[]])[0]].sort()).toEqual(['iss1', 'iss2']);
    await waitFor(() => expect(screen.getByTestId('batch-progress').textContent).toContain('批量忽略完成：2 项'));
    // 忽略完成后重拉异常列表重置了勾选，再次显式全选后做批量补采
    fireEvent.click(screen.getByTestId('table-select-all'));
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('2'));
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

  it('异常清单超过单页上限时自动翻页拉全，不截断靠后异常（如离均值差过大）', async () => {
    const mockFetch = vi.mocked(adminApi.fetchCleanCheck);
    mockFetch.mockClear();
    const page1 = {
      total: 2,
      counts: { mom: 1, outlier: 1 },
      issues: [{ id: 'iss-p1', kind: 'mom' as const, kindLabel: '环比异常', key: ['RU', 'OZON'], rowIds: ['P0000001'], detail: 'p1' }],
    };
    const page2 = {
      total: 2,
      counts: { mom: 1, outlier: 1 },
      issues: [{ id: 'iss-p2', kind: 'outlier' as const, kindLabel: '极值', key: ['RU', 'DNS'], rowIds: ['P0000003'], detail: 'p2' }],
    };
    mockFetch.mockResolvedValueOnce(page1).mockResolvedValueOnce(page2);
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    await waitFor(() => {
      const outlierChip = screen.getByTestId('kind-chip-outlier');
      expect(outlierChip.textContent).toContain('1');
    });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1]?.[1]).toBe(1);
  });

  it('普通模式（未开「只看异常」）常驻多选勾选列、全选当前页/全选全部筛选、以及批量改价 / 编辑弹窗', async () => {
    renderPage();
    await screen.findAllByText('Pura 90s Pro Max');
    // 未开「只看异常」时行勾选列与批量工具栏也在位
    expect(screen.getByTestId('only-issues').getAttribute('aria-checked')).toBe('false');
    const boxes = document.querySelectorAll('.ant-table-tbody td.ant-table-selection-column .ant-checkbox-input');
    expect(boxes.length).toBe(6);
    expect((screen.getByTestId('table-batch-edit-btn') as HTMLButtonElement).disabled).toBe(true);

    // 点「全选当前页」→ 选中本页 6 行
    fireEvent.click(screen.getByTestId('table-select-page'));
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('6'));
    expect((screen.getByTestId('table-batch-edit-btn') as HTMLButtonElement).disabled).toBe(false);

    // 点「全选全部筛选」→ 通过 fetchAllRows 选中全部筛选结果
    fireEvent.click(screen.getByTestId('table-select-all'));
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('6'));

    // 清空后仅勾选 P0000001 与 P0000002 并打开「批量改价 / 编辑」
    fireEvent.click(screen.getByTestId('table-clear-selection'));
    await waitFor(() => expect(screen.getByTestId('batch-menu').textContent).toContain('0'));
    const row1Box = document.querySelector('tr[data-row-key="P0000001"] td.ant-table-selection-column .ant-checkbox-input')!;
    const row2Box = document.querySelector('tr[data-row-key="P0000002"] td.ant-table-selection-column .ant-checkbox-input')!;
    fireEvent.click(row1Box);
    fireEvent.click(row2Box);

    fireEvent.click(await screen.findByTestId('table-batch-edit-btn'));
    const modal = await screen.findByTestId('table-batch-edit-modal');
    const dialog = modal.closest('.ant-modal') as HTMLElement;
    fireEvent.change(within(dialog).getByTestId('table-batch-price-input'), { target: { value: '65000' } });
    fireEvent.change(within(dialog).getByTestId('table-batch-rrp-input'), { target: { value: '70000' } });
    fireEvent.change(within(dialog).getByTestId('table-batch-platform-input'), { target: { value: 'DNS' } });
    fireEvent.change(within(dialog).getByTestId('table-batch-store-input'), { target: { value: 'Official Flagship' } });

    const beforeWrites = callsOf(writeRows).length;
    fireEvent.click(within(dialog).getByTestId('table-batch-edit-submit'));
    await waitFor(() => expect(callsOf(writeRows).length).toBe(beforeWrites + 1));
    expect(callsOf(writeRows)[beforeWrites]).toEqual([
      '价格主表',
      [
        { 行ID: 'P0000001', 平台成交价: '65000', 平台划线价: '70000', 平台: 'DNS', 店铺: 'Official Flagship' },
        { 行ID: 'P0000002', 平台成交价: '65000', 平台划线价: '70000', 店铺: 'Official Flagship' },
      ],
      [],
      '表格批量改价编辑-2行',
      { patch: true },
    ]);
    expect(adminApi.refreshPack).toHaveBeenCalled();
  });

  // ---- 阈值设置弹窗（2026-12-04 审计 C-23）：百分比一位小数 / 没改的字段沿用现值 / 清空被拦 / 保存失败弹层不关 / 恢复默认先确认 ----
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
  // jsdom 里关闭动画不会结束、关掉的弹层 DOM 会留着（带 leave 类名）：isClosing = 已进入关闭态
  const isClosing = (el: Element | null): boolean => !!el?.closest('.ant-fade-leave, .ant-zoom-leave');
  // 只数「没在关闭中」的确认框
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
    // 只改了环比：跨平台仍提交服务端现值 0.3333（不被界面显示精度改写成 0.333）
    expect(mockUpdate.mock.calls[0]?.[0]).toEqual({ config: { ...adminApi.DEFAULT_CLEAN_CONFIG, mom_ratio: 0.15, cross_platform_ratio: 0.3333 } });
    await waitFor(() => expect(isClosing(screen.getByTestId('clean-threshold-modal')), '保存成功后弹层关闭').toBe(true));
    await waitFor(() => expect(messageText()).toContain('异常阈值已保存并重算'));
  });

  it('阈值弹窗：清空输入后保存被拦——不发请求、指明哪一项没填（此前显示空却把旧值提交上去）', async () => {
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
    // 重新填上后提示消失、保存恢复可用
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
    // 只列与默认值不同的项；现值在前、默认值在后
    expect(dlg.textContent).toContain('恢复默认阈值？');
    expect(dlg.textContent).toContain('当前：离均值偏离倍率 2倍 · 环比波动阈值 30%');
    expect(dlg.textContent).toContain('恢复为：离均值偏离倍率 1.8倍 · 环比波动阈值 20%');
    expect(dlg.textContent).not.toContain('跨平台偏离');
    // 取消：不发请求
    fireEvent.click(within(dlg).getByRole('button', { name: /取\s*消/ }));
    await waitFor(() => expect(liveConfirms()).toHaveLength(0));
    expect(mockUpdate, '取消不得发请求').not.toHaveBeenCalled();
    // 确认：发 reset，成功提示带旧值
    fireEvent.click(screen.getByTestId('clean-threshold-reset'));
    const dlg2 = await waitFor(() => { const d = confirmDialog(); expect(d, '再次点击应重新弹出确认框').toBeTruthy(); return d; });
    fireEvent.click(within(dlg2).getByRole('button', { name: /恢复默认/ }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0]?.[0]).toEqual({ reset: true });
    await waitFor(() => expect(messageText()).toContain('已恢复默认并重算；此前为 离均值偏离倍率 2倍 · 环比波动阈值 30%'));
    expect(screen.getByTestId('clean-threshold-modal')).toBeTruthy(); // 外层阈值弹层仍开着
    // 撤销恢复：把之前那份阈值原样写回
    const undo = await screen.findByTestId('clean-threshold-undo');
    fireEvent.click(undo);
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2));
    expect(mockUpdate.mock.calls[1]?.[0]).toEqual({ config: custom });
    await waitFor(() => expect(screen.queryByTestId('clean-threshold-undo')).toBeNull());
    await waitFor(() => expect(messageText()).toContain('已撤销恢复并重算'));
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

  // 2026-12-04 审计修复 E-48：未知 / 无权的 ?s= 回落到首个可见分区后，地址栏要跟着改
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
