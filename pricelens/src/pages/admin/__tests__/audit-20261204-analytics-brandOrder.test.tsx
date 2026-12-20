// 2026-12-04 审计回归：AnalyticsPage（C-63 / C-64 / C-07 / C-17）与 BrandOrderPage（C-60 / C-02 / C-18）
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchAnalyticsSummary: vi.fn(),
    fetchServerInfo: vi.fn(async () => null),
    downloadExport: vi.fn(async () => 'analytics.csv'),
    fetchAllRows: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    // 试运行出结果后 ImportPanel 会查一次表的总行数（queryTable）：一并打桩，否则在 jsdom 里走真 fetch 失败、试运行结果被清空
    queryTable: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 0, new: 1, unchanged: 0, error: 0 }, backupId: 'BK-BO-1' })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    importFile: vi.fn(),
  };
});

import AnalyticsPage from '../AnalyticsPage';
import BrandOrderPage from '../BrandOrderPage';
import {
  AdminApiError,
  downloadExport,
  fetchAllRows,
  fetchAnalyticsSummary,
  importFile,
  refreshPack,
  type AnalyticsSummary,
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

function makeSummary(days: number, views: number, dailyMax = 10): AnalyticsSummary {
  return {
    days,
    totals: {
      totalViews: views,
      uniqueUsers: 3,
      uniqueIps: 2,
      todayViews: 1,
      todayUsers: 1,
      activeUsers7d: 2,
      totalLogins: 5,
      failedLogins: 0,
      totalExports: 1,
    },
    daily: [{ date: '2026-12-01', views: dailyMax, uniqueUsers: 1, logins: 1, exports: 0 }],
    byUser: [],
    byPage: [],
    byCountry: [],
    recent: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('AnalyticsPage 审计回归', () => {
  it('C-63: 切换到近 90 天失败时清掉旧 7 天数据，不出现「近 90 天」配旧数字，且禁用导出', async () => {
    vi.mocked(fetchAnalyticsSummary)
      .mockResolvedValueOnce(makeSummary(7, 1234))
      .mockRejectedValueOnce(new Error('接口超时'));

    render(
      <AntdApp>
        <AnalyticsPage />
      </AntdApp>,
    );

    await waitFor(() => {
      expect(screen.getByText('1,234')).toBeTruthy();
      expect(screen.getByText('近 7 天去重账号')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('近 90 天'));

    await waitFor(() => {
      expect(screen.getByText(/访问统计读取失败：接口超时/)).toBeTruthy();
    });
    expect(screen.queryByText('1,234')).toBeNull();
    expect(screen.queryByText('近 90 天去重账号')).toBeNull();
    const exportBtn = screen.getByRole('button', { name: /导出访问记录 CSV/ });
    expect((exportBtn as HTMLButtonElement).disabled).toBe(true);
  });

  it('C-64: 趋势图最大值为 1 时 Y 轴刻度不重复，只渲染 0 与 1', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(fetchAnalyticsSummary).mockResolvedValueOnce(makeSummary(7, 1, 1));

    render(
      <AntdApp>
        <AnalyticsPage />
      </AntdApp>,
    );

    const svg = await screen.findByRole('img', { name: /每日访问量与独立访客趋势图/ });
    const yTickTexts = Array.from(svg.querySelectorAll('text[text-anchor="end"]')).map((el) => el.textContent);
    expect(yTickTexts).toEqual(['0', '1']);
    expect(errSpy.mock.calls.some((args) => String(args[0]).includes('same key'))).toBe(false);
    errSpy.mockRestore();
  });

  it('C-07: 先发的慢范围请求后到达时不会覆盖后选范围的数据', async () => {
    let resolve30!: (v: AnalyticsSummary) => void;
    let resolve90!: (v: AnalyticsSummary) => void;
    vi.mocked(fetchAnalyticsSummary)
      .mockResolvedValueOnce(makeSummary(7, 300))
      .mockImplementationOnce(() => new Promise((r) => { resolve30 = r; }))
      .mockImplementationOnce(() => new Promise((r) => { resolve90 = r; }));

    render(
      <AntdApp>
        <AnalyticsPage />
      </AntdApp>,
    );
    await waitFor(() => expect(screen.getByText('300')).toBeTruthy());

    fireEvent.click(screen.getByText('近 30 天'));
    fireEvent.click(screen.getByText('近 90 天'));

    // 90 天先返回，30 天后返回
    resolve90(makeSummary(90, 9000));
    await waitFor(() => expect(screen.getByText('9,000')).toBeTruthy());

    resolve30(makeSummary(30, 77));
    await waitFor(() => {
      expect(screen.getByText('9,000')).toBeTruthy();
      expect(screen.queryByText('77')).toBeNull();
    });
  });

  it('C-17: 导出访问记录 CSV 走 downloadExport，401 时给出登录失效提示', async () => {
    vi.mocked(fetchAnalyticsSummary).mockResolvedValueOnce(makeSummary(7, 50));
    vi.mocked(downloadExport).mockRejectedValueOnce(new AdminApiError(401, '登录已失效，请重新登录'));

    render(
      <AntdApp>
        <AnalyticsPage />
      </AntdApp>,
    );
    await waitFor(() => expect(screen.getByText('50')).toBeTruthy());

    const exportBtn = screen.getByRole('button', { name: /导出访问记录 CSV/ });
    expect(exportBtn.getAttribute('href')).toBeNull();
    fireEvent.click(exportBtn);

    await waitFor(() => {
      expect(downloadExport).toHaveBeenCalledWith('/api/analytics/export?days=7', '访问记录-近7天.csv');
    });
    await waitFor(() => {
      expect(document.body.textContent).toContain('登录已失效，请重新登录');
    });
  });
});

describe('BrandOrderPage 审计回归（C-60 / C-02 / C-18）', () => {
  it('C-60: 默认筛选（产业=手机）下点「新增规则」立即在表格中显示新行', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({
      total: 1,
      rows: [{ 行ID: 'D0000001', 国家编码: '', 产业: '平板', 排序: '1', 品牌: 'APPLE', 备注: '平板顺位' }],
      columns: ['行ID', '国家编码', '产业', '排序', '品牌', '备注'],
    });

    render(
      <AntdApp>
        <BrandOrderPage canEdit />
      </AntdApp>,
    );

    await waitFor(() => expect(fetchAllRows).toHaveBeenCalledWith('对比品牌配置'));
    // 默认产业筛选为「手机」，表里目前 0 条手机配置
    fireEvent.click(screen.getByRole('button', { name: /新增规则/ }));

    await waitFor(() => {
      expect(screen.getByText('新增')).toBeTruthy();
      expect(screen.getByLabelText('备注')).toBeTruthy();
    });
  });

  it('C-18: 保存成功但 refreshPack 失败时提示图表刷新失败，不含「已刷新」', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({
      total: 1,
      rows: [{ 行ID: 'D0000002', 国家编码: 'AE', 产业: '手机', 排序: '1', 品牌: 'APPLE', 备注: '旧备注' }],
      columns: ['行ID', '国家编码', '产业', '排序', '品牌', '备注'],
    });
    vi.mocked(refreshPack).mockResolvedValueOnce({ ok: false, reason: '数据包接口返回 500' });

    render(
      <AntdApp>
        <BrandOrderPage canEdit />
      </AntdApp>,
    );

    fireEvent.click(await screen.findByRole('button', { name: '编辑备注' }));
    const remarkInput = await screen.findByLabelText('备注');
    fireEvent.change(remarkInput, { target: { value: '新备注' } });
    fireEvent.blur(remarkInput);

    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(within(dirtyBar).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => {
      expect(document.body.textContent).toContain('但图表数据刷新失败');
    });
    expect(document.body.textContent).not.toContain('品牌顺序已刷新');
  });

  it('C-02: 有未保存草稿时快捷导入完成刷新先确认，取消则保留未保存修改', async () => {
    vi.mocked(fetchAllRows).mockResolvedValue({
      total: 1,
      rows: [{ 行ID: 'D0000002', 国家编码: 'AE', 产业: '手机', 品牌顺序: 'APPLE', 备注: '旧备注' }],
      columns: ['行ID', '国家编码', '产业', '品牌顺序', '备注'],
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
        backupId: 'BK-IMP',
      });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);

    render(
      <AntdApp>
        <BrandOrderPage canEdit />
      </AntdApp>,
    );

    fireEvent.click(await screen.findByRole('button', { name: '编辑备注' }));
    const remarkInput = await screen.findByLabelText('备注');
    fireEvent.change(remarkInput, { target: { value: '未保存备注' } });
    fireEvent.blur(remarkInput);
    await screen.findByTestId('admin-dirty-bar');

    // 打开快捷导入并完成导入
    const loadCallsBeforeImport = vi.mocked(fetchAllRows).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: '导入 对比品牌配置' }));
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput!, { target: { files: [new File(['a'], 'b.csv', { type: 'text/csv' })] } });
    const commitBtn = (await screen.findByRole('button', { name: /全部入库/ })) as HTMLButtonElement;
    // 试运行出结果前按钮是禁用的（通过行数还是 0），等它可点
    await waitFor(() => expect(commitBtn.disabled).toBe(false));
    fireEvent.click(commitBtn);

    const confirmTitle = await screen.findByText('导入后刷新对比品牌配置？', { selector: '.ant-modal-confirm-title' });
    const confirmDialog = confirmTitle.closest<HTMLElement>('.ant-modal')!;
    expect(confirmDialog.textContent).toContain('对比品牌配置 · 1 处待保存修改');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /取\s*消/ }));
    // 取消刷新后不重新读表，草稿仍在
    expect(vi.mocked(fetchAllRows).mock.calls.length).toBe(loadCallsBeforeImport);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.getByText('未保存备注')).toBeTruthy();
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    confirmSpy.mockRestore();
  });
});
