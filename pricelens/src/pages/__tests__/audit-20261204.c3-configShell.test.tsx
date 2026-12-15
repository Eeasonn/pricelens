// C3 批（2026-12-04 审计余项）整页层面的 Config 回归（C-70）：
//  · 「每页只渲染一个页头」此前只跑了 dashboard / volume / pricing，没有 ?p=config——这里对九个分区各跑一遍；
//  · 九个分区页面全部桩掉（别的用例注释写「六个分区全部 mock」，实际漏了 国家与基础表 / 访问运营 / 账号与权限）。
// 用真实 <App />：页头由 App 渲染，Config 不再自带。echarts 在 jsdom 无 canvas，按 appShell.test 的办法桩掉。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';

vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: vi.fn(() => ({ setOption: vi.fn(), resize: vi.fn(), clear: vi.fn(), dispose: vi.fn() })),
}));
vi.mock('echarts/charts', () => ({ BarChart: {}, LineChart: {}, ScatterChart: {} }));
vi.mock('echarts/components', () => ({
  GridComponent: {},
  TooltipComponent: {},
  LegendComponent: {},
  MarkAreaComponent: {},
  MarkLineComponent: {},
  MarkPointComponent: {},
  DataZoomComponent: {},
  BrushComponent: {},
  VisualMapComponent: {},
}));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }));
// 「运营与安全」三个分区只在服务器模式对管理员显示：测试环境里按服务器模式算（会话默认是管理员）
vi.mock('../../data/serviceMode', async (orig) => ({
  ...(await orig<typeof import('../../data/serviceMode')>()),
  isServiceMode: () => true,
}));

vi.mock('../../data/adminApi', async (orig) => ({
  ...(await orig<typeof import('../../data/adminApi')>()),
  fetchAllRows: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
  fetchAdjudicationQueue: vi.fn(async () => ({
    total: 9,
    rows: [],
    queueCounts: { outlier: 2, gap: 3, mom: 4, promo: 99, unmapped: 88 },
  })),
}));

// 11 个分区页面全部桩掉：每个只渲染一个带分区名的标记，页头不在里面
const stub = (name: string) => ({ default: () => <div data-testid={`stub-${name}`}>{name}</div> });
vi.mock('../admin/ProductTreePage', () => stub('tree'));
vi.mock('../admin/BenchmarkPage', () => stub('benchmark'));
vi.mock('../admin/SalesDetailPage', () => stub('sales'));
vi.mock('../admin/PromoPage', () => stub('promo'));
vi.mock('../admin/PriceDetailPage', () => stub('price'));
vi.mock('../admin/MasterTablesPage', () => stub('master'));
vi.mock('../admin/BrandOrderPage', () => stub('brands'));
vi.mock('../admin/AnalyticsPage', () => stub('analytics'));
vi.mock('../admin/UsersPage', () => stub('users'));
vi.mock('../admin/BackupsPage', () => stub('backups'));
vi.mock('../admin/ImportExportPage', () => ({ default: () => null, ImportPanel: () => null, OTHER_TABLES: [] }));

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverStub;

import App from '../../App';

const SECTIONS = ['tree', 'benchmark', 'sales', 'promo', 'price', 'master', 'brands', 'analytics', 'users', 'backups'] as const;

beforeEach(() => {
  window.history.replaceState(null, '', '/');
});

afterEach(cleanup);

describe('数据管理台（?p=config）在整页里：每个分区只渲染一个页头', () => {
  it.each(SECTIONS)('?p=config&s=%s：页头恰好 1 个，分区内容与导航都在', async (s) => {
    window.history.replaceState(null, '', `/?p=config&s=${s}`);
    render(<App />);
    await waitFor(() => expect(document.querySelector(`[data-testid="stub-${s}"]`)).not.toBeNull(), { timeout: 5000 });
    expect(document.querySelectorAll('header.lpl-page-header'), `${s} 分区的页头数`).toHaveLength(1);
    // 管理台内页头上的入口原位变「返回看板」
    expect(document.querySelector('[data-testid="header-admin"]')?.textContent).toBe('返回看板');
    // 左侧分区导航 + 面板各一个
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(document.querySelectorAll('[role="tabpanel"]').length).toBe(1);
  });

  it('nav groups: 日常维护含销量明细，基础配置已移除国家产业默认呈现（?s=defaults 回退产品覆盖），价格异常角标只合计三类核心异常', async () => {
    window.history.replaceState(null, '', '/?p=config&s=defaults');
    render(<App />);
    await waitFor(() => expect(document.querySelector('[data-testid="stub-tree"]')).not.toBeNull());
    const dailyGroup = document.querySelector('[role="group"][aria-label="日常维护"]');
    const configGroup = document.querySelector('[role="group"][aria-label="基础配置"]');
    expect(dailyGroup?.textContent).toContain('销量明细');
    expect(configGroup?.textContent).not.toContain('国家产业默认呈现');
    expect(configGroup?.textContent).toContain('对比品牌顺序');
    await waitFor(() => expect(document.querySelector('[data-testid="admin-badge-price"]')?.textContent).toBe('9'));
  });
});
