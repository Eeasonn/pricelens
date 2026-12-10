// 价格明细页审计修复回归（2026-12-04）：C-01 同组精确匹配 / 新增行不可处理、C-02 未保存改动保护、
// C-03 缺周清单、C-04 异常模式导出、C-05 行级原因、C-06 补采去重、C-07 读取竞态、C-08 深链参数摘除、
// C-09 Esc 残留、C-11 国家列排序、C-12 参考阈值、C-14 读取失败提示、C-17 导出失败提示、C-18 刷新结果、
// C-21 静态模式。
// 查询桩与真实链路同口径：空值筛选不生效（queryString 丢空值、服务器 parse_qs 不留空值）。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntApp } from 'antd';
import * as adminApi from '../../../data/adminApi';
import { AdminApiError, DEFAULT_CLEAN_CONFIG, type CleanIssue, type QueryParams, type QueryResult, type TableRow } from '../../../data/adminApi';
import type { PriceFilters } from '../PriceDetailPage';
import { color } from '../../../theme/tokens';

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
    let rs: Row[] = table === '补采任务' ? h.tasks : table === '价格主表' ? h.rows : [];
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
    return { total: rs.length, rows: rs.slice(params.offset ?? 0, (params.offset ?? 0) + (params.limit ?? 100)), columns: actual.PRICE_COLUMNS };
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
    updateCleanConfig: vi.fn(async () => ({ ok: true, config: { ...DEFAULT_CLEAN_CONFIG }, defaults: { ...DEFAULT_CLEAN_CONFIG }, total: 0, counts: {} })),
    writeRows: vi.fn(async () => {
      if (h.writeError) throw h.writeError;
      return { results: [], summary: { update: 0, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-9', deleted: 2 };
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

const row = (id: string, week: string, ver: string, c1: string, c2: string, platform: string, price: string, extra: Row = {}): TableRow => ({
  行ID: id, 周: week, 版本: ver, 版本说明: '', 采信: '', 采集日期: '2026-11-25', 国家编码: 'RU', 国家名: 'R国', 币种: 'RUB',
  '汇率(本币/美元)': '90', 产业: '手机', 品牌: 'HUAWEI', 型号: 'M1', 配置1: c1, 配置2: c2, 配置3: '', 配置4: '', 网络制式: '', 材质: '',
  平台: platform, 平台成交价: price, 平台划线价: '', '平台成交价(美元)': '', '平台划线价(美元)': '', 是否套装: '否', 促销权益: '', 链接: '', ...extra,
});

/** 基础数据：P1 / P2 同组两个版本；P3 同型号不同配置；P4 同配置但配置2 不同；P5 上一周；P6 同组异平台；P7 另一国 */
const baseRows = (): TableRow[] => [
  row('P1', '2026W48', '1', '12+256GB', '', 'OZON', '69990'),
  row('P2', '2026W48', '2', '12+256GB', '', 'OZON', '68990'),
  row('P3', '2026W48', '1', '12+512GB', '', 'OZON', '74990'),
  row('P4', '2026W48', '1', '12+256GB', '赠耳机', 'OZON', '71990'),
  row('P5', '2026W47', '1', '12+256GB', '', 'OZON', '61450'),
  row('P6', '2026W48', '1', '12+256GB', '', 'DNS', '71990'),
  row('P7', '2026W48', '1', '12+256GB', '', 'NOON', '3599', { 国家编码: 'SA', 国家名: '沙特', 币种: 'SAR' }),
];

const task = (id: string, week: string, c2: string, platform: string): TableRow => ({
  行ID: id, 国家编码: 'RU', 国家名: 'R国', 产业: '手机', 品牌: 'HUAWEI', 型号: 'M1', 配置1: '12+256GB', 配置2: c2, 配置3: '', 配置4: '',
  网络制式: '', 材质: '', 平台: platform, 周: week, 创建时间: '2026-12-01 08:00:00', 原因: '该周价格缺失', 状态: '待补采', 关联行ID: '', 备注: '',
});

let setFiltersExternal: ((f: PriceFilters) => void) | null = null;

const renderPage = (): void => {
  function Host() {
    const [filters, setFilters] = useState<PriceFilters>({});
    setFiltersExternal = setFilters;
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

const priceWrites = (): unknown[][] => callsOf(writeRows).filter((c) => c[0] === '价格主表');
const taskWrites = (): unknown[][] => callsOf(writeRows).filter((c) => c[0] === '补采任务');
const rowIdsInTable = (): string[] => [...document.querySelectorAll('.ant-table-tbody tr[data-row-key]')].map((n) => n.getAttribute('data-row-key') ?? '');
const cellOf = (row: HTMLElement, col: string): HTMLElement => {
  const el = row.querySelector(`[aria-label^="${col}："]`);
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
  // 表格视图回归：显式通过 ?view=table 打开表格视图
  window.history.replaceState(null, '', '/?p=config&s=price&view=table');
  vi.clearAllMocks();
  if (!Element.prototype.scrollIntoView) (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearAuthSession();
  window.history.replaceState(null, '', '/');
});

describe('C-01 同组精确匹配（查询链路把空值筛选当「不筛」）', () => {
  it('exactRowsOf：全部列（含空列）逐列相等才算同组', () => {
    const group = { 国家编码: 'RU', 品牌: 'HUAWEI', 型号: 'M1', 平台: 'OZON', 周: '2026W48', 配置1: '12+256GB', 配置2: '' };
    const ids = exactRowsOf(h.rows, group).map((r) => r['行ID']);
    expect(ids).toEqual(['P1', 'P2']); // P3 配置不同、P4 配置2 非空、P6 平台不同，都不在组里
  });

  it('删除该周数据：只删同组的行，不把同型号其它配置 / 次要配置的行带进去', async () => {
    renderPage();
    await screen.findAllByText('M1');
    await openRowMenu('P1');
    fireEvent.click(await screen.findByText('删除该周数据'));
    const box = await confirmBox();
    expect(box.textContent).toContain('全部 2 行');
    fireEvent.click(within(box).getByRole('button', { name: /删\s*除/ }));
    await waitFor(() => expect(priceWrites().length).toBe(1));
    const [, , deletes] = priceWrites()[0] as [string, TableRow[], string[], string];
    expect([...deletes].sort()).toEqual(['P1', 'P2']);
    expect(h.refresh.ok).toBe(true);
    // 删的是价格行：页内重取了数据包（同步看门狗基线，不会隔十几秒整页刷新）
    expect(callsOf(adminApi.refreshPack).length).toBe(1);
  });

  it('候选对比弹层：只列同组候选（采信时不会被别组的采信行牵连）', async () => {
    h.rows = [
      ...baseRows(),
      row('P8', '2026W48', '1', '12+512GB', '', 'OZON', '74990', { 采信: '是' }),
    ];
    renderPage();
    await screen.findAllByText('M1');
    await openRowMenu('P1');
    fireEvent.click(await screen.findByText('候选（当周各候选 / 采信）'));
    const dialog = await screen.findByRole('dialog');
    await within(dialog as HTMLElement).findAllByTestId('trust-candidate');
    expect(within(dialog as HTMLElement).getAllByTestId('trust-candidate').length).toBe(2);
  });

  it('新增行还没入库：处理菜单不执行，提示先保存', async () => {
    renderPage();
    await screen.findAllByText('M1');
    fireEvent.click(screen.getByTestId('add-row'));
    const fresh = document.querySelector('tr[data-row-key^="__new_"]');
    expect(fresh).toBeTruthy();
    fireEvent.click(within(fresh as HTMLElement).getByTestId('row-actions'));
    fireEvent.click(await screen.findByText('候选（当周各候选 / 采信）'));
    expect(await screen.findByText('新增行保存后才能处理')).toBeTruthy();
    expect(document.querySelector('.ant-modal')).toBeNull();
    expect(priceWrites().length).toBe(0);
  });

  it('行上改了还没保存的列不参与定位：删该周按已保存的值找组', async () => {
    renderPage();
    await screen.findAllByText('M1');
    // 把 P1 的平台在页面上改成 DNS（未保存）
    fireEvent.keyDown(cellOf(rowEl('P1'), '平台'), { key: 'Enter' });
    const input = within(rowEl('P1')).getByLabelText('平台');
    fireEvent.change(input, { target: { value: 'DNS' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    // 有未保存改动 → 先确认（同意继续）
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await openRowMenu('P1');
    fireEvent.click(await screen.findByText('删除该周数据'));
    const box = await confirmBox();
    // 说明里仍是已保存的平台 OZON、同组 2 行（不是 DNS 那 1 行）
    expect(box.textContent).toContain('OZON');
    expect(box.textContent).toContain('全部 2 行');
  });
});

describe('C-02 未保存的改动不会被这些入口悄悄丢掉', () => {
  const editPlatform = (id: string, value: string): void => {
    fireEvent.keyDown(cellOf(rowEl(id), '平台'), { key: 'Enter' });
    const input = within(rowEl(id)).getByLabelText('平台');
    fireEvent.change(input, { target: { value } });
    fireEvent.keyDown(input, { key: 'Enter' });
  };

  it('切「只看异常」：有未保存改动先确认，取消则不切', async () => {
    renderPage();
    await screen.findAllByText('M1');
    editPlatform('P1', 'DNS');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByTestId('only-issues'));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('only-issues').getAttribute('aria-checked')).toBe('false');
    // 没有未保存改动时不问
    vi.spyOn(window, 'confirm').mockRestore();
  });

  it('处理菜单：有未保存改动先确认，取消则不弹层', async () => {
    renderPage();
    await screen.findAllByText('M1');
    editPlatform('P1', 'DNS');
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    await openRowMenu('P1');
    fireEvent.click(await screen.findByText('重新采集并补录'));
    expect(document.querySelector('.ant-modal')).toBeNull();
  });

  it('异常类型 chip：有未保存改动先确认', async () => {
    renderPage();
    await screen.findAllByText('M1');
    editPlatform('P1', 'DNS');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByTestId('kind-chip-mom'));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('kind-chip-mom').getAttribute('aria-pressed')).toBe('false');
  });
});

describe('C-03 缺数清单', () => {
  it('列出缺数问题，并可按缺口把缺的周逐周生成补采任务（已有待补采任务的周跳过），也支持全选批量生成', async () => {
    h.rows = [
      row('G', '2026W45', '1', '12+256GB', '', 'OZON', '61000'),
      row('P1', '2026W48', '1', '12+256GB', '', 'OZON', '69990'),
      row('P2', '2026W48', '2', '12+256GB', '', 'OZON', '68990'),
      row('P3', '2026W48', '1', '12+512GB', '', 'OZON', '74990'),
    ];
    // W47 已经有一条待补采任务；W46 没有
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

    // 全选 + 批量生成补采任务
    fireEvent.click(within(modal).getByTestId('gap-select-all'));
    fireEvent.click(within(modal).getByTestId('gap-batch-make-tasks'));
    await waitFor(() => expect(taskWrites().length).toBe(2));
  });
});

describe('C-04 / C-17 导出', () => {
  const stubDownload = (): { blobs: Blob[]; names: string[] } => {
    const out = { blobs: [] as Blob[], names: [] as string[] };
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn((b: Blob) => {
        out.blobs.push(b);
        return 'blob:test';
      }),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      out.names.push(this.download);
    });
    return out;
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('异常模式下「当前筛选」导出的是异常筛选结果（服务端导出不认识「只看异常」）', async () => {
    h.issues = [{ id: 'i1', kind: 'mom', kindLabel: '环比异常', key: ['RU', 'OZON'], rowIds: ['P1', 'P2'], detail: '环比 +13%' }];
    h.counts = { mom: 1 };
    const dl = stubDownload();
    renderPage();
    await screen.findAllByText('M1');
    fireEvent.click(screen.getByTestId('only-issues'));
    await waitFor(() => expect(rowIdsInTable().sort()).toEqual(['P1', 'P2']));
    fireEvent.click(screen.getByTestId('open-export'));
    fireEvent.click(await screen.findByTestId('export-price-csv'));
    await waitFor(() => expect(dl.blobs.length).toBe(1));
    const text = await dl.blobs[0].text();
    const lines = text.split('\r\n');
    // 列顺序与服务端导出一致（表头 = 表的全部列）
    expect(lines[0].startsWith('行ID,周,版本,')).toBe(true);
    expect(lines.length).toBe(3); // 表头 + 两行异常行
    expect(text).toContain('69990');
    expect(text).not.toContain('74990'); // P3 不在异常筛选结果里
    expect(dl.names[0]).toMatch(/^价格明细-异常筛选-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('普通模式走服务端导出；服务器报错时给出提示，不再静默下载一个坏文件', async () => {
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
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(encodeURIComponent('价格主表'));
  });
});

describe('C-05 / C-18 / C-14 失败如实呈现', () => {
  it('写入被拒时带出逐行原因', async () => {
    h.writeError = new AdminApiError(400, '有不通过的行，整批未入库', [{ line: 1, rowId: 'P1', status: 'error', reasons: ['必填列「平台」为空'], suggestions: [] }]);
    renderPage();
    await screen.findAllByText('M1');
    await openRowMenu('P1');
    fireEvent.click(await screen.findByText('删除该周数据'));
    const box = await confirmBox();
    fireEvent.click(within(box).getByRole('button', { name: /删\s*除/ }));
    const notice = await waitFor(() => {
      const n = document.querySelector('.ant-message-notice-content');
      if (!n) throw new Error('没有提示');
      return n as HTMLElement;
    });
    expect(notice.textContent).toContain('必填列「平台」为空');
  });

  it('删完价格行数据包重取失败：提示「刷新失败」而不是不说', async () => {
    h.refresh = { ok: false, reason: '无法连接服务器' };
    renderPage();
    await screen.findAllByText('M1');
    await openRowMenu('P1');
    fireEvent.click(await screen.findByText('删除该周数据'));
    const box = await confirmBox();
    fireEvent.click(within(box).getByRole('button', { name: /删\s*除/ }));
    await waitFor(() => expect(document.body.textContent).toContain('图表数据刷新失败'));
  });

  it('异常清单读取失败：报出来并可重试，不显示成「没有异常」', async () => {
    h.issuesError = new Error('服务器开小差');
    renderPage();
    expect(await screen.findByText(/异常清单读取失败：服务器开小差/)).toBeTruthy();
    vi.mocked(adminApi.fetchCleanCheck).mockClear();
    h.issuesError = null;
    fireEvent.click(screen.getByRole('button', { name: '重 试' }));
    await waitFor(() => expect(screen.queryByText(/异常清单读取失败/)).toBeNull());
  });
});

describe('C-06 批量补采去重', () => {
  it('同一 周 × 产品 × 平台 只生成一条；已有待补采任务的跳过', async () => {
    h.tasks = [task('R4', '2026W48', '赠耳机', 'OZON')]; // P4 那一组已有待补采任务
    h.issues = [
      { id: 'a', kind: 'mom', kindLabel: '环比异常', key: ['RU', 'OZON'], rowIds: ['P1', 'P2'], detail: 'a' },
      { id: 'c', kind: 'outlier', kindLabel: '极值', key: ['RU', 'OZON'], rowIds: ['P4'], detail: 'c' },
    ];
    h.counts = { mom: 1, outlier: 1 };
    renderPage();
    await screen.findAllByText('M1');
    fireEvent.click(screen.getByTestId('only-issues'));
    await waitFor(() => expect(rowIdsInTable().length).toBe(3));
    fireEvent.click(screen.getByTestId('table-select-all'));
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
    await openRowMenu('P4');
    fireEvent.click(await screen.findByText('重新采集并补录'));
    fireEvent.change(screen.getByLabelText('补采原因'), { target: { value: '请补采' } });
    fireEvent.click(screen.getByRole('button', { name: '生成补采任务' }));
    expect(await screen.findByText('这一周已有待补采任务，可在「补采任务」面板查看')).toBeTruthy();
    expect(taskWrites().length).toBe(0);
  });
});

describe('C-07 / C-08 / C-09 / C-11 / C-12 / C-21', () => {
  it('先发的慢读取后到，不会盖掉后发的结果', async () => {
    const pending: { table: string; res: (r: QueryResult) => void }[] = [];
    h.queryImpl = (table) => new Promise<QueryResult>((res) => { pending.push({ table, res }); });
    renderPage();
    await waitFor(() => expect(pending.length).toBeGreaterThan(0));
    const first = pending.filter((p) => p.table === '价格主表')[0];
    fireEvent.click(screen.getByRole('button', { name: '换筛选' }));
    await waitFor(() => expect(pending.filter((p) => p.table === '价格主表').length).toBe(2));
    const second = pending.filter((p) => p.table === '价格主表')[1];
    second.res({ total: 1, rows: [row('NEW', '2026W48', '1', '12+256GB', '', 'OZON', '69990', { 型号: 'NEW-MODEL' })], columns: ['行ID', '型号'] });
    await screen.findAllByText('NEW-MODEL');
    first.res({ total: 1, rows: [row('OLD', '2026W48', '1', '12+256GB', '', 'OZON', '1', { 型号: 'OLD-MODEL' })], columns: ['行ID', '型号'] });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText('OLD-MODEL')).toBeNull();
    expect(screen.getByText('NEW-MODEL')).toBeTruthy();
  });

  it('深链参数用完即从地址栏摘掉（切走再切回来不会把筛选拉回深链那一次）', async () => {
    window.history.replaceState(null, '', '/?p=config&s=price&cc=RU&brand=HUAWEI&model=M1&week=2026W48&row=P1');
    renderPage();
    await screen.findAllByText('M1');
    await waitFor(() => expect(window.location.search).toBe('?p=config&s=price'));
  });

  it('单元格按 Esc 放弃后，再次进入编辑从当前值起（不接着显示半截输入）', async () => {
    renderPage();
    await screen.findAllByText('M1');
    const cell = cellOf(rowEl('P1'), '平台');
    expect(cell.textContent).toBe('OZON');
    fireEvent.doubleClick(cell);
    const input = within(rowEl('P1')).getByLabelText('平台') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'DNS-半截' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(within(rowEl('P1')).queryByLabelText('平台')).toBeNull());
    fireEvent.doubleClick(cellOf(rowEl('P1'), '平台'));
    expect((within(rowEl('P1')).getByLabelText('平台') as HTMLInputElement).value).toBe('OZON');
  });

  it('点国家列排序：按「国家编码」回传（此前回传的是列的显示名，服务端没有这一列）', async () => {
    renderPage();
    await screen.findAllByText('M1');
    const th = [...document.querySelectorAll('th')].find((n) => n.textContent === '国家');
    expect(th).toBeTruthy();
    fireEvent.click(th!);
    await waitFor(() => {
      const calls = callsOf(adminApi.queryTable).filter((c) => c[0] === '价格主表');
      expect((calls[calls.length - 1]?.[1] as QueryParams).sort).toBe('国家编码');
    });
  });

  it('参考里的标红门槛跟随阈值设置（不再写死 25%）', async () => {
    h.issues = [{ id: 'x', kind: 'cross_platform', kindLabel: '跨平台偏离', key: ['RU', '2026W48', 'HUAWEI', 'M1'], rowIds: ['P1', 'P6'], detail: 'x' }];
    h.counts = { cross_platform: 1 };
    h.config = { cross_platform_ratio: 0.5, version_diff_ratio: 0.5 };
    renderPage();
    await screen.findAllByText('M1');
    const expand = rowEl('P1').querySelector('.ant-table-row-expand-icon') as HTMLElement | null;
    expect(expand, '异常行应有展开按钮').not.toBeNull();
    fireEvent.click(expand!);
    const panel = await screen.findByTestId('ref-cross-platform');
    expect(panel.textContent).toContain('阈值 ±50%');
    // OZON（同组两版本取最低 68,990）对 DNS 71,990：偏离中位约 ∓2.1%，在 50% 门槛内 → 不标红
    const dev = within(panel).getByText('-2.1%');
    expect(dev.style.color).not.toBe(normalized(color.warningInk));
  });

  it('静态只读版没有异常检测与写操作：不摆「只看异常」、异常类型与批量编辑工具栏', async () => {
    h.server = false;
    renderPage();
    await screen.findAllByText('M1');
    expect(screen.queryByTestId('only-issues')).toBeNull();
    expect(screen.queryByTestId('kind-chips')).toBeNull();
    expect(screen.queryByTestId('gap-list-open')).toBeNull();
    expect(screen.queryByTestId('table-batch-edit-btn')).toBeNull();
    expect(screen.queryByTestId('batch-menu')).toBeNull();
  });
});

/** jsdom 把 style.color 规范成 rgb() 形式——用探针元素取同一个规范值来比 */
function normalized(css: string): string {
  const probe = document.createElement('span');
  probe.style.color = css;
  document.body.appendChild(probe);
  const v = probe.style.color;
  probe.remove();
  return v;
}

describe('C-22 价格明细页状态与文案', () => {
  const trustBtn = (id: string): HTMLButtonElement => {
    const btn = rowEl(id).querySelector<HTMLButtonElement>('button[aria-label="采信此候选"], button[aria-label="取消采信此候选"]');
    if (!btn) throw new Error(`行 ${id} 没有采信按钮`);
    return btn;
  };
  const pagerItem = (n: number): HTMLElement => {
    const li = document.querySelector(`.ant-pagination-item-${n}`);
    if (!li) throw new Error(`没有第 ${n} 页的分页按钮`);
    return (li.querySelector('a, button') as HTMLElement | null) ?? (li as HTMLElement);
  };
  const manyRows = (n: number): TableRow[] => Array.from({ length: n }, (_, i) => row(`R${i}`, '2026W48', '1', '12+256GB', '', 'OZON', '69990'));

  it('采信格是真按钮：Tab 可达、单击就切换，提示与行为一致', async () => {
    renderPage();
    await screen.findAllByText('M1');
    expect(trustBtn('P1').tagName, '采信格是 button，不靠 role 假扮').toBe('BUTTON');
    expect(trustBtn('P1').tabIndex).toBe(0);
    expect(trustBtn('P1').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(trustBtn('P1'));
    await waitFor(() => expect(trustBtn('P1').getAttribute('aria-label')).toBe('取消采信此候选'));
    expect(trustBtn('P1').getAttribute('aria-pressed')).toBe('true');
    expect(trustBtn('P1').textContent).toBe('采信');
    fireEvent.click(trustBtn('P1'));
    await waitFor(() => expect(trustBtn('P1').getAttribute('aria-label')).toBe('采信此候选'));
  });

  it('删除确认里的备份提示按角色：数据维护角色没有被指向他进不去的「备份恢复」', async () => {
    startAuthSession(Date.now(), { user: 'editor', role: 'operator' });
    renderPage();
    await screen.findAllByText('M1');
    await openRowMenu('P1');
    fireEvent.click(await screen.findByText('删除该周数据'));
    const box = await confirmBox();
    expect(box.textContent).toContain('写入前服务器会自动备份。');
    expect(box.textContent).not.toContain('备份恢复');
  });

  it('管理员：仍写明可在「备份恢复」恢复', async () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin' });
    renderPage();
    await screen.findAllByText('M1');
    await openRowMenu('P1');
    fireEvent.click(await screen.findByText('删除该周数据'));
    const box = await confirmBox();
    expect(box.textContent).toContain('写备份，可在「备份恢复」恢复。');
  });

  it('翻页后上一页的选中行不再算选中：按钮回到「新增一行」，不会说复制却加出空白行', async () => {
    h.rows = manyRows(250);
    renderPage();
    await screen.findAllByText('M1');
    // 移除了常驻单选圆圈列：单击行任意非交互处即可选中复制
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
    // 数据只剩 150 行后重读（相当于删掉了 100 行）
    h.rows = h.rows.slice(0, 150);
    fireEvent.click(screen.getByText('换筛选'));
    await waitFor(() => expect(rowEl('R100')).toBeTruthy());
    expect(document.querySelector('tr[data-row-key="R200"]')).toBeNull();
    expect(document.querySelector('.ant-pagination-item-active')?.textContent).toBe('2');
  });

  it('忽略单个异常：备注必填，清空后「忽略」不可点；忽略成功只提示「已忽略」', async () => {
    h.issues = [{ id: 'i1', kind: 'mom', kindLabel: '环比异常', key: ['RU', 'OZON'], rowIds: ['P1'], detail: '环比 +13%' }];
    h.counts = { mom: 1 };
    renderPage();
    await screen.findAllByText('M1');
    await openRowMenu('P1');
    fireEvent.click(await screen.findByText('忽略此异常'));
    const note = (await screen.findByLabelText('忽略备注')) as HTMLTextAreaElement;
    expect(note.value).toBe('环比 +13%'); // 进弹窗时带上了异常说明
    const modal = note.closest('.ant-modal') as HTMLElement;
    const okBtn = (): HTMLButtonElement => within(modal).getByRole('button', { name: /忽\s*略/ }) as HTMLButtonElement;
    expect(okBtn().disabled).toBe(false);
    fireEvent.change(note, { target: { value: '   ' } });
    await waitFor(() => expect(okBtn().disabled).toBe(true));
    fireEvent.change(note, { target: { value: '页面确认是真实大促价' } });
    await waitFor(() => expect(okBtn().disabled).toBe(false));
    fireEvent.click(okBtn());
    await waitFor(() => expect(callsOf(adminApi.resolveIssue).length).toBe(1));
    const shown = (await screen.findByText('已忽略')).textContent ?? '';
    expect(shown).not.toContain('备份编号');
  });

  it('批量删除所选行：只删除勾选的 rowId，不波及同候选组未勾选的其他版本', async () => {
    renderPage();
    await screen.findAllByText('M1');
    const delBtn = screen.getByTestId('table-batch-delete-btn') as HTMLButtonElement;
    expect(delBtn.disabled).toBe(true);

    const p1Box = document.querySelector('tr[data-row-key="P1"] td.ant-table-selection-column .ant-checkbox-input')!;
    const p3Box = document.querySelector('tr[data-row-key="P3"] td.ant-table-selection-column .ant-checkbox-input')!;
    fireEvent.click(p1Box);
    fireEvent.click(p3Box);
    await waitFor(() => expect(delBtn.disabled).toBe(false));
    expect(delBtn.textContent).toContain('2');

    fireEvent.click(delBtn);
    await screen.findByTestId('table-batch-delete-modal');
    const submitBtn = screen.getByTestId('table-batch-delete-submit') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('table-batch-delete-confirm-input'), { target: { value: '删除' } });
    await waitFor(() => expect(submitBtn.disabled).toBe(false));
    fireEvent.click(submitBtn);

    await waitFor(() => expect(priceWrites().length).toBe(1));
    const [table, upserts, deletes] = priceWrites()[0] as [string, TableRow[], string[], string];
    expect(table).toBe('价格主表');
    expect(upserts).toEqual([]);
    expect(deletes).toEqual(['P1', 'P3']);
  });
});
