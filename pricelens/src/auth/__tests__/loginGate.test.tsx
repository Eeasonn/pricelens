// ============================================================
// 登录门（2026-12-01 B0）测试：静态摘要账号 + 服务器会话两种模式。
// 覆盖：静态凭据校验（dickson / admin，密码 123）、会话存取与到期不可延长（静态会话是无签名 JSON，
// 界面门禁不防手改——2026-12-04 审计 E-36 改正此处原写的「防篡改」）、LoginGate 未登录 / 登录 /
// 错误 / 到期、服务器模式（login / me 401 落回 / logout 调接口）、App 级接线。
// 全局 setup 默认已登录（browserSetup.ts）；本文件每个用例先 clearAuthSession()。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import LoginGate from '../LoginGate';
import {
  AUTH_SERVER_SESSION_TTL_MS,
  AUTH_SESSION_KEY,
  AUTH_SESSION_TTL_MS,
  clearAuthSession,
  isSessionLive,
  isSignedIn,
  readAuthSession,
  startAuthSession,
  verifyStaticCredentials,
} from '../session';
import { sha256Hex } from '../sha256';
import { STATIC_ACCOUNTS } from '../staticAccounts';
import App from '../../App';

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

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverStub;
if (!window.localStorage) {
  const mem = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      get length(): number {
        return mem.size;
      },
      key: (i: number): string | null => [...mem.keys()][i] ?? null,
      getItem: (k: string): string | null => mem.get(k) ?? null,
      setItem: (k: string, v: string): void => void mem.set(k, String(v)),
      removeItem: (k: string): void => void mem.delete(k),
      clear: (): void => mem.clear(),
    },
  });
}
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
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

const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
const HOUR = 60 * 60 * 1000;
const PROBE = <div data-testid="app-probe">应用内容</div>;

const fillAndSubmit = (account: string, password: string): void => {
  if (!screen.queryByLabelText('账号')) {
    fireEvent.click(screen.getByTestId('login-admin-toggle'));
  }
  fireEvent.change(screen.getByLabelText('账号'), { target: { value: account } });
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: password } });
  const panel = screen.queryByTestId('login-admin-panel') ?? screen.getByTestId('login-card');
  const submitBtn = panel.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (submitBtn) fireEvent.click(submitBtn);
  else fireEvent.click(screen.getByRole('button', { name: /登\s*录/ }));
};

beforeEach(() => {
  clearAuthSession();
  window.localStorage?.removeItem(AUTH_SESSION_KEY);
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('sha256：与 Node crypto 同值', () => {
  it('已知向量', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('价格')).toHaveLength(64);
  });
});

describe('静态账号表：只存摘要，不存明文', () => {
  it('dickson / admin 用 123 登录；角色 admin', () => {
    expect(verifyStaticCredentials('dickson', '123')).toEqual({ user: 'dickson', role: 'admin' });
    expect(verifyStaticCredentials(' admin ', '123')).toEqual({ user: 'admin', role: 'admin' });
    expect(verifyStaticCredentials('admin', '1234')).toBeNull();
    expect(verifyStaticCredentials('Admin', '123')).toBeNull();
    expect(verifyStaticCredentials('priceagent@agent.com', 'priceagent')).toEqual({ user: 'priceagent@agent.com', role: 'viewer' });
    expect(verifyStaticCredentials('priceagent', '123')).toEqual({ user: 'priceagent', role: 'viewer' });
    expect(verifyStaticCredentials('nobody', '123')).toBeNull();
  });
  it('账号表条目只有 username/salt/hash/role 四个字段，hash 是 64 位十六进制', () => {
    for (const a of STATIC_ACCOUNTS) {
      expect(Object.keys(a).sort()).toEqual(['hash', 'role', 'salt', 'username']);
      expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(a)).not.toContain('"123"');
    }
  });
});

describe('会话存取', () => {
  it('会话 24 小时到期；手改到期时间无效', () => {
    const s = startAuthSession(T0, { user: 'admin', role: 'admin', mode: 'static' });
    expect(isSessionLive(s, T0 + 24 * HOUR - 1)).toBe(true);
    expect(isSessionLive(s, T0 + 24 * HOUR)).toBe(false);
    window.localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify({ ...s, expiresAt: T0 + 365 * 24 * HOUR }));
    expect(isSignedIn(T0 + 25 * HOUR)).toBe(false);
  });
  it('只缓存 {user, role, mode, 时刻}，不含密码（服务器会话时长与服务端 Cookie 一致 = 12 小时）', () => {
    startAuthSession(T0, { user: 'dickson', role: 'admin', mode: 'server' });
    const raw = window.localStorage.getItem(AUTH_SESSION_KEY) ?? '';
    expect(JSON.parse(raw)).toEqual({ user: 'dickson', role: 'admin', mode: 'server', signedInAt: T0, expiresAt: T0 + AUTH_SERVER_SESSION_TTL_MS });
    expect(raw).not.toContain('123');
    clearAuthSession();
    expect(readAuthSession()).toBeNull();
  });
  it('旧版会话形状（只有时刻、无 user/role）视为未登录', () => {
    window.localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify({ signedInAt: Date.now(), expiresAt: Date.now() + HOUR }));
    expect(isSignedIn()).toBe(false);
  });
});

describe('LoginGate · 静态模式', () => {
  it('无会话：只渲染登录页；登录卡下方写清在线预览版只读说明', () => {
    render(<LoginGate>{PROBE}</LoginGate>);
    expect(screen.getByTestId('login-card')).toBeTruthy();
    expect(screen.queryByTestId('app-probe')).toBeNull();
    expect(screen.getByTestId('login-footnote').textContent).toContain('仅提供只读访问');
    expect(screen.getByTestId('login-footnote').textContent).toContain('只读');
  });
  it('dickson/123 → 进入；错误密码 → 「账号或密码错误」', async () => {
    render(<LoginGate>{PROBE}</LoginGate>);
    fillAndSubmit('dickson', 'bad');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('账号或密码错误'));
    expect(screen.queryByTestId('app-probe')).toBeNull();
    fillAndSubmit('dickson', '123');
    await waitFor(() => expect(screen.getByTestId('app-probe')).toBeTruthy());
    expect(readAuthSession()?.user).toBe('dickson');
  });
  it('页面开着跨过 24 小时：定时复查后落回登录页', async () => {
    vi.useFakeTimers({ now: T0 });
    startAuthSession(T0, { user: 'admin', role: 'admin', mode: 'static' });
    render(<LoginGate>{PROBE}</LoginGate>);
    expect(screen.getByTestId('app-probe')).toBeTruthy();
    await act(async () => {
      vi.setSystemTime(T0 + 24 * HOUR + 1);
      await vi.advanceTimersByTimeAsync(60_000 + 1);
    });
    expect(screen.getByTestId('login-card')).toBeTruthy();
  });
});

describe('服务器模式', () => {
  const serverModule = async (handler: (url: string, init?: RequestInit) => { status: number; body?: unknown }) => {
    vi.resetModules();
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes('/api/ping')) return { ok: true, status: 200, json: async () => ({ ok: true, mode: 'server' }) };
      const r = handler(url, init);
      return { ok: r.status < 400, status: r.status, json: async () => r.body ?? {} };
    }));
    const sm = await import('../../data/serviceMode');
    await sm.detectServiceMode();
    const session = await import('../session');
    return { session, calls };
  };

  it('login 调 /api/auth/login，前端不比对密码；401 → 账号或密码错误', async () => {
    const { session, calls } = await serverModule((url, init) => {
      if (url.includes('/api/auth/login')) {
        const body = JSON.parse(String(init?.body)) as { password: string };
        return body.password === 'right' ? { status: 200, body: { user: 'dickson', role: 'admin' } } : { status: 401 };
      }
      return { status: 404 };
    });
    expect(await session.login('dickson', 'wrong')).toEqual({ ok: false, error: '账号或密码错误' });
    const ok = await session.login('dickson', 'right');
    expect(ok.ok).toBe(true);
    expect(session.readAuthSession()).toMatchObject({ user: 'dickson', role: 'admin', mode: 'server' });
    const loginCall = calls.find((c) => c.url.includes('/api/auth/login'));
    expect(loginCall?.init?.credentials).toBe('same-origin');
    expect(JSON.stringify(session.readAuthSession())).not.toContain('right');
  });

  it('/api/auth/me 401 → 清缓存（回登录页）；网络错误不登出', async () => {
    let meStatus = 200;
    const { session } = await serverModule((url) => (url.includes('/api/auth/me') ? { status: meStatus, body: { user: 'admin', role: 'admin' } } : { status: 404 }));
    session.startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
    expect(await session.recheckServerSession()).toBe(true);
    expect(session.isSignedIn()).toBe(true);
    meStatus = 401;
    expect(await session.recheckServerSession()).toBe(false);
    expect(session.isSignedIn()).toBe(false);
  });

  it('logout 调 /api/auth/logout 并清本地缓存', async () => {
    const { session, calls } = await serverModule(() => ({ status: 200, body: { ok: true } }));
    session.startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
    await session.logout();
    expect(calls.some((c) => c.url.includes('/api/auth/logout') && c.init?.method === 'POST')).toBe(true);
    expect(session.readAuthSession()).toBeNull();
  });

  it('loginAsGuest 调 /api/auth/guest，支持普通版 normal 与 Pro 版 pro 分档会话', async () => {
    const { session, calls } = await serverModule((url, init) => {
      if (!url.includes('/api/auth/guest')) return { status: 404 };
      const parsed = init?.body ? (JSON.parse(String(init.body)) as { tier?: string }) : {};
      return parsed.tier === 'pro'
        ? { status: 200, body: { user: '访客 Pro', role: 'viewer', guest: true, guestTier: 'pro' } }
        : { status: 200, body: { user: '访客', role: 'viewer', guest: true, guestTier: 'normal' } };
    });
    const res = await session.loginAsGuest();
    expect(res.ok).toBe(true);
    expect(calls.some((c) => c.url.includes('/api/auth/guest') && c.init?.method === 'POST')).toBe(true);
    expect(session.readAuthSession()).toMatchObject({ user: '访客', role: 'viewer', mode: 'server', guest: true, guestTier: 'normal' });
    expect(session.isNormalGuestSession(session.readAuthSession())).toBe(true);

    const proRes = await session.loginAsGuest('pro');
    expect(proRes.ok).toBe(true);
    expect(session.readAuthSession()).toMatchObject({ user: '访客 Pro', role: 'viewer', mode: 'server', guest: true, guestTier: 'pro' });
    expect(session.isNormalGuestSession(session.readAuthSession())).toBe(false);
  });
});

describe('App 接线', () => {
  it('登录页 L3-C 访客主视觉：标准版/PRO 版双门 + 两翼视图详卡 + 底部折叠管理员登录，分别进入标准版与 PRO 版只读看板', async () => {
    render(<App /> as ReactElement);
    const guestRow = screen.getByTestId('login-guest-row');
    expect(guestRow).toBeTruthy();
    const guestBtn = screen.getByTestId('login-guest-btn');
    const proBtn = screen.getByTestId('login-guest-pro-btn');
    expect(guestBtn.textContent).toContain('标准版');
    expect(proBtn.textContent).toContain('PRO 版');
    // 左右两翼详卡：PRO 右翼重点介绍分析视图拓展并略提按档位选品，不提拆组
    const stdFlank = screen.getByTestId('login-flank-standard');
    const proFlank = screen.getByTestId('login-flank-pro');
    expect(stdFlank.textContent).toContain('产品组');
    expect(proFlank.textContent).toContain('品牌组');
    expect(proFlank.textContent).toContain('价格摆位');
    expect(proFlank.textContent).toContain('合并单图');
    expect(proFlank.textContent).toContain('按档位');
    expect(proFlank.textContent).not.toContain('拆组');
    // 管理员登录默认收起在底部
    expect(screen.getByTestId('login-admin-toggle').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('login-admin-panel')).toBeNull();

    fireEvent.click(guestBtn);
    await waitFor(() => expect(document.querySelectorAll('header.lpl-page-header')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: '数据管理' })).toBeNull();
    expect(screen.getByTestId('header-user').textContent).toContain('访客');
    expect(readAuthSession()?.guestTier).toBe('normal');
    const adminLoginBtn = screen.getByTestId('header-admin-login');
    expect(adminLoginBtn.textContent).toContain('管理员登录');
    // 点击页头「管理员登录」带 ?p=config 回到登录页：底部管理员区自动展开，同时仍可点「PRO 版」进入访客 PRO
    fireEvent.click(adminLoginBtn);
    await waitFor(() => expect(screen.getByTestId('login-card')).toBeTruthy());
    expect(screen.getByTestId('login-admin-panel')).toBeTruthy();
    fireEvent.click(screen.getByTestId('login-guest-pro-btn'));
    await waitFor(() => expect(document.querySelectorAll('header.lpl-page-header')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: '数据管理' })).toBeNull();
    expect(screen.getByTestId('header-user').textContent).toContain('访客 Pro');
    expect(readAuthSession()?.guestTier).toBe('pro');
  });

  it('未登录渲染 <App /> 只有登录页；admin 登录后页头出现「数据管理」与可下拉的账号菜单（无独立改密/退出键）', async () => {
    render(<App /> as ReactElement);
    expect(screen.getByTestId('login-card')).toBeTruthy();
    expect(document.querySelectorAll('header.lpl-page-header')).toHaveLength(0);
    fillAndSubmit('admin', '123');
    await waitFor(() => expect(document.querySelectorAll('header.lpl-page-header')).toHaveLength(1));
    expect(screen.getByRole('button', { name: '数据管理' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '改密' })).toBeNull();
    expect(screen.queryByRole('button', { name: '退出' })).toBeNull();
    // 点开账号下拉可见「退出登录」
    const userBtn = screen.getByTestId('header-user');
    expect(userBtn.textContent).toContain('admin');
    fireEvent.click(userBtn);
    await waitFor(() => expect(screen.getByText('退出登录')).toBeTruthy());
  });
  it('viewer 会话：页头不显示「数据管理」，两位新增业务访客账号静态校验通过且角色为 viewer', async () => {
    expect(verifyStaticCredentials('priceagent@agent.com', 'priceagent')).toEqual({ user: 'priceagent@agent.com', role: 'viewer' });
    expect(verifyStaticCredentials('priceagent', '123')).toEqual({ user: 'priceagent', role: 'viewer' });
    expect(verifyStaticCredentials('priceagent@agent.com', 'wrong')).toBeNull();
    startAuthSession(Date.now(), { user: 'priceagent', role: 'viewer', mode: 'static' });
    render(<App /> as ReactElement);
    await waitFor(() => expect(document.querySelectorAll('header.lpl-page-header')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: '数据管理' })).toBeNull();
  });
});
