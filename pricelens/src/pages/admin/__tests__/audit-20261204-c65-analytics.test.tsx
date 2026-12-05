// @vitest-environment jsdom
// 2026-12-04 审计回归：AnalyticsPage（C-65）——此前本页没有任何用例。
//  · 趋势图可聚焦、左右方向键逐日读数；「逐日明细」展开一张逐日小表（触屏 / 读屏用）；
//  · 服务器信息只取一次，换时间范围不重复请求；
//  · 两个搜索框有无障碍名称。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { AnalyticsSummary } from '../../../data/adminApi';

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchAnalyticsSummary: vi.fn(),
    fetchServerInfo: vi.fn(),
    downloadExport: vi.fn(),
  };
});

import AnalyticsPage from '../AnalyticsPage';
import { fetchAnalyticsSummary, fetchServerInfo } from '../../../data/adminApi';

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

const summaryOf = (days: number): AnalyticsSummary => ({
  days,
  totals: { totalViews: 30, uniqueUsers: 3, uniqueIps: 2, todayViews: 4, todayUsers: 2, activeUsers7d: 3, totalLogins: 5, failedLogins: 1, totalExports: 2 },
  daily: Array.from({ length: days }, (_, i) => {
    const d = new Date(Date.UTC(2026, 10, 1 + i));
    const date = d.toISOString().slice(0, 10);
    return { date, views: 10 + i, uniqueUsers: 1 + (i % 3), logins: i % 2, exports: i % 4 === 0 ? 1 : 0 };
  }),
  byUser: [{ user: 'dickson', displayName: '迪克森', role: 'operator', views: 20, logins: 3, exports: 1, lastSeen: '2026-12-03T10:00:00', lastIp: '10.0.0.8', topCountry: 'SA' }],
  byPage: [{ page: 'dashboard', label: '价格走势', views: 25, uniqueUsers: 3 }],
  byCountry: [{ country: 'SA', views: 18, uniqueUsers: 2 }],
  recent: [{ ts: '2026-12-03T10:00:00', type: 'export', user: 'dickson', role: 'operator', ip: '10.0.0.8', page: 'config', country: 'SA', detail: '对标表:xlsx' }],
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchAnalyticsSummary).mockImplementation(async (days = 7) => summaryOf(days));
  vi.mocked(fetchServerInfo).mockResolvedValue({ host: '0.0.0.0', port: 8395, lanUrls: ['http://192.168.1.8:8395'], localUrl: 'http://127.0.0.1:8395', tablesVersion: 'abc' });
});

afterEach(() => cleanup());

const renderPage = async (): Promise<void> => {
  render(
    <AntdApp>
      <AnalyticsPage />
    </AntdApp>,
  );
  await screen.findByText('近 30 天', undefined, { timeout: 8000 });
  await waitFor(() => expect(screen.getByRole('img', { name: /每日访问量与独立访客趋势图/ })).toBeTruthy());
};

describe('C-65 · 访问运营页', () => {
  it('趋势图可聚焦、方向键逐日读数；「逐日明细」展开逐日小表', async () => {
    await renderPage();
    const svg = screen.getByRole('img', { name: /每日访问量与独立访客趋势图/ });
    expect(svg.getAttribute('tabindex')).toBe('0');
    expect(screen.queryByTestId('analytics-daily-table')).toBeNull();

    svg.focus();
    // 默认看近 7 天：第 7 天为 2026-11-07（views = 10 + 6 = 16）
    await waitFor(() => expect(svg.getAttribute('aria-label')).toContain('2026-11-07，访问量 16'));
    fireEvent.keyDown(svg, { key: 'ArrowLeft' });
    await waitFor(() => expect(svg.getAttribute('aria-label')).toContain('2026-11-06，访问量 15'));
    fireEvent.keyDown(svg, { key: 'ArrowLeft' });
    fireEvent.keyDown(svg, { key: 'ArrowLeft' });
    fireEvent.keyDown(svg, { key: 'ArrowLeft' });
    await waitFor(() => expect(svg.getAttribute('aria-label')).toContain('2026-11-03，访问量 12'));
    expect(screen.getByText(/2026-11-03 · PV 12/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '逐日明细' }));
    const table = screen.getByTestId('analytics-daily-table');
    expect(within(table).getAllByRole('row')).toHaveLength(8);
    expect(within(table).getByRole('columnheader', { name: '独立访客' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '收起逐日明细' }));
    expect(screen.queryByTestId('analytics-daily-table')).toBeNull();
  });

  it('换时间范围只重新取统计，服务器信息不重复请求；两个搜索框有无障碍名称', async () => {
    await renderPage();
    expect(fetchServerInfo).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('搜索访客')).toBeTruthy();
    expect(screen.getByLabelText('搜索访问明细')).toBeTruthy();

    fireEvent.click(within(screen.getByLabelText('统计范围')).getByText('近 30 天', { selector: '.ant-segmented-item-label' }));
    await waitFor(() => expect(fetchAnalyticsSummary).toHaveBeenCalledWith(30));
    expect(fetchServerInfo).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('img', { name: /共 30 天/ })).toBeTruthy());
  });
});
