// ============================================================
// 访问角色（2026-12-01 B0）：角色只来自登录会话；canEditConfig = 服务器模式且 admin。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canAccessAdmin, canEditConfig, canManageUsers, canRestoreBackups, canViewAnalytics, getRole, ROLE_LABELS } from '../role';
import { clearAuthSession, startAuthSession } from '../../auth/session';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('access/role', () => {
  it('未登录 → null，不能进数据管理', () => {
    clearAuthSession();
    expect(getRole()).toBeNull();
    expect(canAccessAdmin()).toBe(false);
    expect(canEditConfig()).toBe(false);
  });
  it('静态模式 admin：能进数据管理，但不能写', () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
    expect(getRole()).toBe('admin');
    expect(canAccessAdmin()).toBe(true);
    expect(canEditConfig()).toBe(false);
  });
  it('viewer：不显示数据管理入口', () => {
    startAuthSession(Date.now(), { user: 'v', role: 'viewer', mode: 'static' });
    expect(canAccessAdmin()).toBe(false);
  });
  it('静态模式 operator：能进数据管理浏览，但不能写、不能管账号', () => {
    startAuthSession(Date.now(), { user: 'editor', role: 'operator', mode: 'static' });
    expect(canAccessAdmin()).toBe(true);
    expect(canEditConfig()).toBe(false);
    expect(canManageUsers()).toBe(false);
  });
  it('三个角色都有中文名', () => {
    expect(ROLE_LABELS).toEqual({ admin: '管理员', operator: '数据维护', viewer: '业务访客' });
  });
  it('服务器模式：admin 全能；operator 可写数据但管不了账号 / 备份 / 运营；viewer 只读', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, mode: 'server' }) })));
    const sm = await import('../../data/serviceMode');
    await sm.detectServiceMode();
    const role = await import('../role');
    const session = await import('../../auth/session');
    const as = (user: string, r: 'admin' | 'operator' | 'viewer'): void => {
      session.startAuthSession(Date.now(), { user, role: r, mode: 'server' });
    };
    as('admin', 'admin');
    expect(role.canEditConfig()).toBe(true);
    expect(role.canManageUsers()).toBe(true);
    expect(role.canViewAnalytics()).toBe(true);
    expect(role.canRestoreBackups()).toBe(true);
    as('editor', 'operator');
    expect(role.canAccessAdmin()).toBe(true);
    expect(role.canEditConfig()).toBe(true);
    expect(role.canManageUsers()).toBe(false);
    expect(role.canViewAnalytics()).toBe(false);
    expect(role.canRestoreBackups()).toBe(false);
    as('viewer', 'viewer');
    expect(role.canAccessAdmin()).toBe(false);
    expect(role.canEditConfig()).toBe(false);
    expect(role.canManageUsers()).toBe(false);
  });
});
