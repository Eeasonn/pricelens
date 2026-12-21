// ============================================================
// 页头管理台入口切换回归（2026-12-02 第六轮④，Eason）：
// 「点击数据管理再右边、返回再左边，交互不连贯——直接在管理界面时替换掉数据管理按钮，
// 以承载返回功能」——锁定：
//  · 看板上：右上角 pill = 「数据管理」（点击进管理台）；
//  · 管理台内：同一枚 pill 原位变「返回看板」（点击回看板，当前态描边），
//    且左侧不再有「返回看板」文字按钮（站点徽标仍承担返回）；
//  · hover / 聚焦管理台入口：预热管理台 chunk（第六轮①④ prefetchAdminSections）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App as AntdApp, ConfigProvider } from 'antd';

// Config 的六个分区页面全部 mock 掉（本测试只看页头接线，不渲染分区内容）
vi.mock('../../pages/admin/ProductTreePage', () => ({ default: () => null }));
vi.mock('../../pages/admin/BenchmarkPage', () => ({ default: () => null }));
vi.mock('../../pages/admin/PromoPage', () => ({ default: () => null }));
vi.mock('../../pages/admin/BrandOrderPage', () => ({ default: () => null }));
vi.mock('../../pages/admin/PriceDetailPage', () => ({ default: () => null }));
vi.mock('../../pages/admin/BackupsPage', () => ({ default: () => null }));
vi.mock('../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/adminApi')>();
  return { ...actual, fetchAllRows: vi.fn(async () => ({ total: 0, rows: [], columns: [] })) };
});

import Config from '../../pages/Config';
import PageHeader from '../PageHeader';
import { currentSession, startAuthSession } from '../../auth/session';
import { noteServerAppMode, resetServerAppModeForTest } from '../../appSurface';
import { PageProvider } from '../../state/PageContext';

afterEach(cleanup);

const renderAt = (search: string): void => {
  window.history.replaceState(null, '', search);
  render(
    <AntdApp>
      <ConfigProvider button={{ autoInsertSpace: false }}>
        <PageProvider>
          <Config />
        </PageProvider>
      </ConfigProvider>
    </AntdApp>,
  );
};

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch {
    /* 受限环境忽略 */
  }
});

describe('页头管理台入口（第六轮④）', () => {
  it('看板上：右上角 pill = 「数据管理」，无「返回看板」pill', () => {
    renderAt('/');
    const admin = document.querySelector('[data-testid="header-admin"]')!;
    expect(admin.textContent).toBe('数据管理');
    expect(screen.queryByRole('button', { name: '返回看板' })).toBeNull();
  });

  it('管理台内：同一枚 pill 原位变「返回看板」；页面上无「数据管理」，左侧文字按钮删除（徽标仍可回看板）', () => {
    renderAt('/?p=config&s=tree');
    const admin = document.querySelector('[data-testid="header-admin"]')!;
    expect(admin.textContent).toBe('返回看板');
    // 当前态描边（ink 边框）
    expect(admin.getAttribute('style')).toContain('rgb(23, 23, 23)'); // color.ink 边框
    // 整页不再有「数据管理」按钮
    const buttons = Array.from(document.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim());
    expect(buttons).not.toContain('数据管理');
    // 左侧「返回看板」文字按钮删除（.lpl-back-home 只剩「退出」）；站点徽标保留返回语义
    const backTextButtons = Array.from(document.querySelectorAll('button.lpl-back-home')).filter((b) => (b.textContent ?? '').trim() === '返回看板');
    expect(backTextButtons).toHaveLength(0);
    expect(document.querySelector('button.lpl-logo-home[aria-label="返回价格走势"]')).not.toBeNull();
  });

  it('管理台内点击「返回看板」→ 回看板（URL ?p= 清除）', () => {
    renderAt('/?p=config&s=tree');
    fireEvent.click(document.querySelector('[data-testid="header-admin"]')!);
    expect(window.location.search).not.toContain('p=config');
    expect(document.querySelector('[data-testid="header-admin"]')!.textContent).toBe('数据管理');
  });

  it('hover / 聚焦管理台入口预热管理台 chunk（prefetchAdminSections 只热身一次不抛错）', () => {
    renderAt('/');
    const admin = document.querySelector('[data-testid="header-admin"]')!;
    // 预热走动态 import（vitest 下真实执行，不抛错即可）；重复 hover 幂等
    expect(() => {
      fireEvent.mouseEnter(admin);
      fireEvent.mouseEnter(admin);
      fireEvent.focus(admin);
    }).not.toThrow();
  });

  it('独立看板只显示小型登录入口，隐藏访客账号菜单和管理工具', () => {
    noteServerAppMode('dashboard');
    try {
      startAuthSession(Date.now(), { user: '访客', role: 'viewer', mode: 'static', guest: true });
      renderAt('/');
      expect(screen.getByTestId('header-admin-login')).toBeTruthy();
      expect(screen.queryByTestId('header-user')).toBeNull();
      expect(screen.queryByTestId('header-admin')).toBeNull();
      expect(screen.queryByTestId('header-change-pwd')).toBeNull();
      expect(document.querySelector('[data-coming-soon]')).toBeNull();
    } finally {
      resetServerAppModeForTest();
    }
  });

  it('看板登录弹框取消后保留访客会话、网址和当前选品', async () => {
    window.history.replaceState(null, '', '/?c=RU&view=columns&lay=placement');
    startAuthSession(Date.now(), { user: '访客', role: 'viewer', mode: 'static', guest: true });
    render(
      <AntdApp>
        <ConfigProvider button={{ autoInsertSpace: false }}>
          <PageProvider>
            <PageHeader />
          </PageProvider>
        </ConfigProvider>
      </AntdApp>,
    );
    const loginBtn = document.querySelector('[data-testid="header-admin-login"]')!;
    expect(loginBtn).not.toBeNull();
    fireEvent.click(loginBtn);
    expect(await screen.findByTestId('login-admin-panel')).toBeTruthy();
    expect(currentSession()?.guest).toBe(true);
    fireEvent.keyDown(screen.getByLabelText('账号'), { key: 'Escape', keyCode: 27 });
    expect(screen.queryByTestId('login-admin-panel')).toBeNull();
    expect(window.location.search).toBe('?c=RU&view=columns&lay=placement');
    expect(currentSession()?.guest).toBe(true);
  });
});
