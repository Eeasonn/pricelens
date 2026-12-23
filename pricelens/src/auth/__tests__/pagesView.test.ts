// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../sha256';

vi.mock('../../data/pagesSnapshot', () => ({ loadPagesSnapshot: vi.fn() }));
vi.mock('../../data/index', () => ({ applyDataPack: vi.fn(), dataMeta: vi.fn(), dimRegion: [] }));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_PAGES_RUNTIME', '1');
  vi.stubGlobal('__APP_SURFACE__', 'dashboard');
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('看板身份不应调用后台'); }));
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
});

afterEach(() => {
  vi.doUnmock('../staticAccounts');
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('GitHub Pages 完整前台', () => {
  it('沿用原静态管理账号，既不复用其他站点的登录状态也不提供管理或写权限', async () => {
    const { STATIC_ACCOUNTS } = await import('../staticAccounts');
    const managers = STATIC_ACCOUNTS.filter(a => a.role !== 'viewer');
    expect(managers.map(a => a.username)).toEqual(expect.arrayContaining(['admin', 'dickson', 'editor']));
    const auth = await import('../session');
    const access = await import('../../access/role');
    const { applyPersistedDataPack } = await import('../../data/bootstrap');
    expect(auth.AUTH_SESSION_KEY).not.toBe('LPL3.auth.session');
    for (const { username: user, role } of managers) {
      const s = auth.startAuthSession(Date.now(), { user, role });
      expect(auth.currentSession(s.expiresAt)).toBeNull();
      await applyPersistedDataPack();
      expect(auth.currentSession()).toEqual(s);
      expect(access.canUseAdminViews(s)).toBe(true);
      expect(access.canAccessAdmin()).toBe(false);
      expect(access.canEditConfig()).toBe(false);
      expect(access.canManageUsers()).toBe(false);
      expect(access.canViewAnalytics()).toBe(false);
      expect(access.canRestoreBackups()).toBe(false);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('直接进入，错误密码保留访客，登录后刷新仍在完整前台，退出直接回访客', async () => {
    const sample = 'ui-test-only';
    vi.doMock('../staticAccounts', () => ({ STATIC_ACCOUNTS: [
      { username: 'admin', role: 'admin', salt: 'test', hash: sha256Hex('test' + sample) },
      { username: 'viewer', role: 'viewer', salt: 'test', hash: sha256Hex('test' + sample) },
    ] }));
    const { applyPersistedDataPack } = await import('../../data/bootstrap');
    const auth = await import('../session');
    await applyPersistedDataPack();
    const guest = auth.currentSession();
    expect(guest).toMatchObject({ guest: true, role: 'viewer', guestTier: 'normal', mode: 'static' });
    expect((await auth.login('admin', 'wrong')).ok).toBe(false);
    expect((await auth.login('viewer', sample)).ok).toBe(false);
    expect(auth.currentSession()).toEqual(guest);
    expect((await auth.login(' admin ', sample)).ok).toBe(true);
    expect(localStorage.getItem(auth.AUTH_SESSION_KEY)).not.toContain(sample);
    vi.resetModules();
    const after = await import('../session');
    await (await import('../../data/bootstrap')).applyPersistedDataPack();
    expect(after.currentSession()).toMatchObject({ role: 'admin', mode: 'static' });
    await after.logout();
    expect(after.currentSession()).toMatchObject({ guest: true, role: 'viewer', guestTier: 'normal' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('过期、服务器身份、错误角色和旧访客级别都不带入完整视图', async () => {
    const { applyPersistedDataPack } = await import('../../data/bootstrap');
    const auth = await import('../session');
    for (const options of [
      { user: 'admin', role: 'admin', mode: 'server' },
      { user: 'editor', role: 'admin' },
      { user: 'viewer', role: 'viewer' },
      { user: '访客', role: 'viewer', guest: true, guestTier: 'pro' },
      { user: 'admin', role: 'admin', mustChangePassword: true },
    ] as const) {
      auth.startAuthSession(Date.now(), options);
      await applyPersistedDataPack();
      expect(auth.currentSession()).toMatchObject({ guest: true, role: 'viewer', guestTier: 'normal' });
    }
    auth.startAuthSession(Date.now() - auth.AUTH_SESSION_TTL_MS);
    await applyPersistedDataPack();
    expect(auth.currentSession()?.guest).toBe(true);
  });
});
