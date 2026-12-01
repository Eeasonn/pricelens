// ============================================================
// 访问角色（2026-12-01 B0）：角色只来自登录会话；canEditConfig = 服务器模式且 admin。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canAccessAdmin, canEditConfig, getRole } from '../role';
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
  it('服务器模式 admin：可写；viewer 不可写', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, mode: 'server' }) })));
    const sm = await import('../../data/serviceMode');
    await sm.detectServiceMode();
    const role = await import('../role');
    const session = await import('../../auth/session');
    session.startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
    expect(role.canEditConfig()).toBe(true);
    session.startAuthSession(Date.now(), { user: 'v', role: 'viewer', mode: 'server' });
    expect(role.canEditConfig()).toBe(false);
  });
});
