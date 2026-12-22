// C3 批（2026-12-04 审计余项）Config 管理台外壳回归：
//  C-32 左侧分区导航的无障碍（tablist / tab / tabpanel 关联、← → ↑ ↓ / Home / End 切换与点击同入口）；
//  C-48 / C-70 按角色渲染 Config，断言分区可见性与无权 ?s= 的回退（九个分区页面全部桩掉）。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const h = vi.hoisted(() => ({ role: 'admin' as 'admin' | 'operator' | 'viewer' | null, server: true }));

vi.mock('../../../data/serviceMode', async (orig) => ({
  ...(await orig<typeof import('../../../data/serviceMode')>()),
  isServiceMode: () => h.server,
}));
vi.mock('../../../access/role', async (orig) => ({
  ...(await orig<typeof import('../../../access/role')>()),
  useRole: () => h.role,
}));
vi.mock('../../../data/adminApi', async (orig) => ({
  ...(await orig<typeof import('../../../data/adminApi')>()),
  trackAnalyticsEvent: vi.fn(),
}));

// 页头 + 九个分区页面全部桩掉（此前 pageHeaderAdminToggle 的用例注释说「六个分区全部 mock」，实际漏了三个）
vi.mock('../../../components/PageHeader', () => ({ default: () => <div>页头</div> }));
const stubPage = (name: string) => ({ default: () => <div data-testid={`page-${name}`}>{`页面：${name}`}</div> });
vi.mock('../ProductTreePage', () => stubPage('产品覆盖'));
vi.mock('../BenchmarkPage', () => stubPage('竞品对标'));
vi.mock('../SalesDetailPage', () => stubPage('销量明细'));
vi.mock('../PromoPage', () => stubPage('大促档期'));
vi.mock('../PriceDetailPage', () => stubPage('价格明细'));
vi.mock('../RawCleanerWorkbenchPage', () => stubPage('全量表清洗工具'));
vi.mock('../MasterTablesPage', () => stubPage('国家与基础表'));
vi.mock('../BrandOrderPage', () => stubPage('对比品牌顺序'));
vi.mock('../AnalyticsPage', () => stubPage('访问运营'));
vi.mock('../FeedbackPage', () => stubPage('反馈管理'));
vi.mock('../UsersPage', () => stubPage('账号与权限'));
vi.mock('../BackupsPage', () => stubPage('备份恢复'));

import Config from '../../Config';
import { setLeaveGuard } from '../../../state/PageContext';

if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = ((query: string): MediaQueryList => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const ALL = ['产品覆盖', '竞品对标', '销量明细', '大促档期', '价格明细', '国家与基础表', '对比品牌顺序', '访问运营', '反馈管理', '账号与权限', '备份恢复'];
const OPERATOR = ['产品覆盖', '竞品对标', '销量明细', '大促档期', '价格明细', '国家与基础表', '对比品牌顺序'];

const tabs = (): HTMLButtonElement[] => within(screen.getByRole('tablist', { name: '数据管理分区' })).getAllByRole('tab') as HTMLButtonElement[];
const tabNames = (): string[] => tabs().map((t) => t.textContent ?? '');
const selectedTab = (): HTMLButtonElement => screen.getByRole('tab', { selected: true }) as HTMLButtonElement;
const panel = (): HTMLElement => screen.getByRole('tabpanel') as HTMLElement;
const renderAt = async (s: string, expectPage: string): Promise<void> => {
  window.history.replaceState(null, '', `/?p=config&s=${s}`);
  render(<Config />);
  await screen.findByTestId(`page-${expectPage}`);
};
const press = (el: Element, key: string): void => {
  fireEvent.keyDown(el, { key });
};

beforeEach(() => {
  h.role = 'admin';
  h.server = true;
  setLeaveGuard(null);
});

afterEach(() => {
  cleanup();
  setLeaveGuard(null);
  window.history.replaceState(null, '', '/');
});

describe('C-32 管理台分区导航的无障碍', () => {
  it('tablist 里只有分区标签（分组带名称、标题对读屏隐藏）；面板与选中的标签互相关联；只有选中的标签在 Tab 序列里', async () => {
    await renderAt('tree', '产品覆盖');
    const list = screen.getByRole('tablist', { name: '数据管理分区' });
    expect(tabNames()).toEqual(ALL);
    // 折叠按钮不在 tablist 里；标题文字对读屏隐藏，改由分组的名称表达
    expect(within(list).queryByRole('button', { name: /收起侧边栏/ })).toBeNull();
    expect(screen.getByRole('button', { name: '收起侧边栏' })).toBeTruthy();
    expect(within(list).getByRole('group', { name: '日常维护' })).toBeTruthy();
    expect(within(list).getByRole('group', { name: '运营与安全' })).toBeTruthy();
    // 标题文字本身带 aria-hidden（分组名已经说过了，不重复读）
    for (const heading of list.querySelectorAll('.lpl-admin-rail-heading')) expect(heading.getAttribute('aria-hidden'), '分组标题').toBe('true');

    expect(selectedTab().id).toBe('admin-tab-tree');
    expect(selectedTab().getAttribute('aria-controls')).toBe('admin-tabpanel');
    expect(panel().id).toBe('admin-tabpanel');
    expect(panel().getAttribute('aria-labelledby'), '面板指向选中的标签').toBe('admin-tab-tree');
    expect(panel().getAttribute('tabindex'), '面板可聚焦').toBe('0');
    expect(within(panel()).getByTestId('page-产品覆盖')).toBeTruthy();
    for (const t of tabs()) expect(t.tabIndex, `${t.textContent} 的 tabindex`).toBe(t.getAttribute('aria-selected') === 'true' ? 0 : -1);
  });

  it('→ / ← 在可见分区里循环，Home / End 到首尾：选中、焦点、地址栏、面板四处同步，和点标签一致', async () => {
    await renderAt('tree', '产品覆盖');
    const first = selectedTab();
    first.focus();
    press(first, 'ArrowRight');
    expect(selectedTab().textContent).toBe('竞品对标');
    expect(document.activeElement, '焦点跟着移过去').toBe(selectedTab());
    expect(window.location.search).toContain('s=benchmark');
    expect(panel().getAttribute('aria-labelledby')).toBe('admin-tab-benchmark');
    expect(await screen.findByTestId('page-竞品对标')).toBeTruthy();
    expect(selectedTab().tabIndex).toBe(0);

    press(selectedTab(), 'ArrowLeft');
    expect(selectedTab().textContent).toBe('产品覆盖');
    press(selectedTab(), 'ArrowLeft');
    expect(selectedTab().textContent, '← 从首个绕到最后一个').toBe('备份恢复');
    press(selectedTab(), 'ArrowRight');
    expect(selectedTab().textContent, '→ 从最后一个绕到首个').toBe('产品覆盖');
    press(selectedTab(), 'End');
    expect(selectedTab().textContent).toBe('备份恢复');
    expect(window.location.search).toContain('s=backups');
    expect(await screen.findByTestId('page-备份恢复')).toBeTruthy();
    press(selectedTab(), 'Home');
    expect(selectedTab().textContent).toBe('产品覆盖');
    // ↑ ↓ 同样可切（桌面端导航是纵向的）
    press(selectedTab(), 'ArrowDown');
    expect(selectedTab().textContent).toBe('竞品对标');
    press(selectedTab(), 'ArrowUp');
    expect(selectedTab().textContent).toBe('产品覆盖');
    // 其它按键不拦截
    press(selectedTab(), 'a');
    press(selectedTab(), 'Enter');
    expect(selectedTab().textContent).toBe('产品覆盖');
  });

  it('键盘切换与点击走同一个入口：有未保存改动、用户取消离开时不切换，焦点与地址栏都不动', async () => {
    await renderAt('tree', '产品覆盖');
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    setLeaveGuard(() => window.confirm('有未保存的修改'));
    const first = selectedTab();
    first.focus();
    press(first, 'ArrowRight');
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(selectedTab().textContent).toBe('产品覆盖');
    expect(document.activeElement).toBe(first);
    expect(window.location.search).toBe('?p=config&s=tree');
    // 用户确认离开 → 正常切换
    confirmSpy.mockReturnValue(true);
    press(first, 'ArrowRight');
    expect(selectedTab().textContent).toBe('竞品对标');
    confirmSpy.mockRestore();
  });

  it('焦点在折叠按钮上时方向键不切换分区（它不是标签）', async () => {
    await renderAt('tree', '产品覆盖');
    const toggle = screen.getByRole('button', { name: '收起侧边栏' });
    toggle.focus();
    press(toggle, 'ArrowRight');
    press(toggle, 'End');
    expect(selectedTab().textContent).toBe('产品覆盖');
    expect(window.location.search).toBe('?p=config&s=tree');
  });
});

describe('Config 按角色渲染：分区可见性与无权 ?s= 的回退', () => {
  it('管理员（服务器模式）：全部分区都在，三个分组齐全', async () => {
    await renderAt('feedback', '反馈管理');
    expect(tabNames()).toEqual(ALL);
    expect(screen.getByRole('group', { name: '基础配置' })).toBeTruthy();
    expect(screen.getByRole('group', { name: '运营与安全' })).toBeTruthy();
    expect(screen.queryByTestId('admin-static-notice')).toBeNull();
  });

  it('数据维护：只有日常维护与基础配置六个分区；?s= 指向无权分区时回落到首个可见分区并同步地址栏', async () => {
    h.role = 'operator';
    await renderAt('users', '产品覆盖');
    expect(tabNames()).toEqual(OPERATOR);
    expect(screen.queryByRole('group', { name: '运营与安全' })).toBeNull();
    expect(selectedTab().textContent).toBe('产品覆盖');
    await waitFor(() => expect(window.location.search).toBe('?p=config&s=tree'));
    // 键盘切换只在可见分区里循环：End 落在「对比品牌顺序」
    selectedTab().focus();
    press(selectedTab(), 'End');
    expect(selectedTab().textContent).toBe('对比品牌顺序');
    expect(await screen.findByTestId('page-对比品牌顺序')).toBeTruthy();
    expect(screen.queryByTestId('page-备份恢复')).toBeNull();
  });

  it.each([['operator', true], ['admin', false]] as const)('反馈仅限私有服务器管理员（账号 %s，服务器 %s）', async (role, server) => {
    h.role = role;
    h.server = server;
    await renderAt('feedback', '产品覆盖');
    expect(screen.queryByTestId('page-反馈管理')).toBeNull();
    expect(screen.queryByTestId('admin-nav-feedback')).toBeNull();
  });

  it('数据维护：备份恢复的旧深链不会渲染出备份页面', async () => {
    h.role = 'operator';
    await renderAt('backups', '产品覆盖');
    expect(screen.queryByTestId('page-备份恢复')).toBeNull();
  });

  it('业务访客：进不了数据管理，只看到说明；不渲染任何分区', async () => {
    h.role = 'viewer';
    window.history.replaceState(null, '', '/?p=config&s=tree');
    render(<Config />);
    expect(screen.getByText('数据管理只对管理员和数据维护人员开放。')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tabpanel')).toBeNull();
  });

  it('静态只读版：管理员可进入浏览并看到只读说明，运营与安全组不显示', async () => {
    h.server = false;
    await renderAt('tree', '产品覆盖');
    expect(screen.getByTestId('admin-static-notice')).toBeTruthy();
    expect(tabNames()).toEqual(OPERATOR);
    expect(screen.queryByRole('group', { name: '运营与安全' })).toBeNull();
  });

  it('未登录：同业务访客，不渲染分区', async () => {
    h.role = null;
    window.history.replaceState(null, '', '/?p=config&s=price');
    render(<Config />);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByText('数据管理只对管理员和数据维护人员开放。')).toBeTruthy();
  });
});
