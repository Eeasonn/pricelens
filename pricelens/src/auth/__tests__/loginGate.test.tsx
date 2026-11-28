// ============================================================
// 登录门（2026-11-28 Eason）测试：固定账号密码 + sessionStorage 会话 + 24 小时免登录。
// 覆盖：凭据校验、会话有效期与防篡改、存储读写与坏数据兜底、LoginGate 未登录 / 已登录 /
// 登录成功 / 密码错误 / 到期落回（定时复查与回到前台）、存储不可用时内存兜底，
// 以及 App 级接线（未登录不挂页面树；登录后页头出现）。
// 全局 setup 默认已登录（browserSetup.ts）；本文件每个用例先 clearAuthSession()。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import LoginGate from '../LoginGate';
import {
  AUTH_SESSION_KEY,
  AUTH_SESSION_TTL_MS,
  clearAuthSession,
  isSessionLive,
  isSignedIn,
  readAuthSession,
  startAuthSession,
  verifyCredentials,
} from '../session';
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
// jsdom 无 matchMedia；antd Form.Item 走栅格 Row 的断点订阅会调它（同 AgentThread / ModelPicker 测试手法）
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

const T0 = Date.UTC(2026, 10, 28, 9, 0, 0); // 2026-11-28 09:00Z
const HOUR = 60 * 60 * 1000;
const PROBE = <div data-testid="app-probe">应用内容</div>;

const fillAndSubmit = (account: string, password: string): void => {
  fireEvent.change(screen.getByLabelText('账号'), { target: { value: account } });
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: /登\s*录/ }));
};

beforeEach(() => {
  clearAuthSession(); // 覆盖全局 setup 的默认登录态
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('auth/session：凭据与会话有效期', () => {
  it('固定账号密码：账号去首尾空白且大小写不敏感；密码原样比较', () => {
    expect(verifyCredentials('priceagent@agent.com', 'priceagent')).toBe(true);
    expect(verifyCredentials('  PriceAgent@Agent.com ', 'priceagent')).toBe(true);
    expect(verifyCredentials('priceagent@agent.com', 'priceAgent')).toBe(false);
    expect(verifyCredentials('priceagent@agent.com', ' priceagent')).toBe(false);
    expect(verifyCredentials('priceagent@agent.com', '')).toBe(false);
    expect(verifyCredentials('other@agent.com', 'priceagent')).toBe(false);
  });

  it('会话自登录起 24 小时有效，到期即失效', () => {
    const s = startAuthSession(T0);
    expect(s.expiresAt - s.signedInAt).toBe(AUTH_SESSION_TTL_MS);
    expect(isSessionLive(s, T0)).toBe(true);
    expect(isSessionLive(s, T0 + 24 * HOUR - 1)).toBe(true);
    expect(isSessionLive(s, T0 + 24 * HOUR)).toBe(false);
    expect(isSessionLive(s, T0 + 30 * HOUR)).toBe(false);
    expect(isSessionLive(null, T0)).toBe(false);
  });

  it('手改存储把到期时间往后拉无效：有效期上限仍是 24 小时', () => {
    const tampered = { signedInAt: T0, expiresAt: T0 + 365 * 24 * HOUR };
    sessionStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(tampered));
    expect(isSignedIn(T0 + 25 * HOUR)).toBe(false);
  });

  it('登录只写 sessionStorage（浏览器 / 页签关闭即弃），不写 localStorage', () => {
    startAuthSession(T0);
    expect(sessionStorage.getItem(AUTH_SESSION_KEY)).toBe(JSON.stringify({ signedInAt: T0, expiresAt: T0 + AUTH_SESSION_TTL_MS }));
    // 本 jsdom 环境 window.localStorage 可能缺省不可用；可用时必须为空
    expect(window.localStorage?.getItem(AUTH_SESSION_KEY) ?? null).toBeNull();
    expect(readAuthSession()).toEqual({ signedInAt: T0, expiresAt: T0 + AUTH_SESSION_TTL_MS });
    clearAuthSession();
    expect(sessionStorage.getItem(AUTH_SESSION_KEY)).toBeNull();
    expect(readAuthSession()).toBeNull();
  });

  it('存储里是坏数据 / 不成形的数据 → 视为未登录', () => {
    for (const raw of ['not json', 'null', '123', '{"signedInAt":"x","expiresAt":1}', '{"expiresAt":999999999999999}']) {
      sessionStorage.setItem(AUTH_SESSION_KEY, raw);
      expect(isSignedIn(T0)).toBe(false);
    }
  });

  it('存储不可用（写入抛错）：登录不崩，当次页面生命周期内靠内存副本保持登录', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => startAuthSession(T0)).not.toThrow();
    expect(isSignedIn(T0 + HOUR)).toBe(true);
    setItem.mockRestore();
    expect(isSignedIn(T0 + 25 * HOUR)).toBe(false);
  });
});

describe('LoginGate：未登录 / 登录 / 到期', () => {
  it('无会话：只渲染登录页，children 不挂载；标题带品牌', () => {
    const { container } = render(<LoginGate>{PROBE}</LoginGate>);
    expect(screen.getByTestId('login-card')).toBeTruthy();
    expect(screen.queryByTestId('app-probe')).toBeNull();
    expect(container.textContent).toContain('PriceAgent');
    expect(document.title).toBe('登录 · PriceAgent');
    // 登录页不展示账号密码本身
    expect(container.textContent).not.toContain('priceagent');
  });

  it('账号密码正确 → 写入 24 小时会话、children 挂载、登录页消失', async () => {
    vi.useFakeTimers({ now: T0 });
    vi.setSystemTime(T0);
    render(<LoginGate>{PROBE}</LoginGate>);
    fillAndSubmit('priceagent@agent.com', 'priceagent');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByTestId('login-card')).toBeNull();
    expect(screen.getByTestId('app-probe')).toBeTruthy();
    expect(JSON.parse(sessionStorage.getItem(AUTH_SESSION_KEY) ?? 'null')).toEqual({ signedInAt: T0, expiresAt: T0 + AUTH_SESSION_TTL_MS });
  });

  it('密码错误 → 行内错误提示「账号或密码不正确」，不写会话，children 不挂载', async () => {
    render(<LoginGate>{PROBE}</LoginGate>);
    fillAndSubmit('priceagent@agent.com', 'wrong');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('账号或密码不正确'));
    expect(screen.queryByTestId('app-probe')).toBeNull();
    expect(sessionStorage.getItem(AUTH_SESSION_KEY)).toBeNull();
  });

  it('账号或密码留空 → 表单校验提示，不提交', async () => {
    render(<LoginGate>{PROBE}</LoginGate>);
    fillAndSubmit('', '');
    await waitFor(() => expect(screen.getByText('请输入账号')).toBeTruthy());
    expect(screen.getByText('请输入密码')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('app-probe')).toBeNull();
  });

  it('已有有效会话：挂载即 children，不出登录页', () => {
    startAuthSession(Date.now() - 23 * HOUR);
    render(<LoginGate>{PROBE}</LoginGate>);
    expect(screen.getByTestId('app-probe')).toBeTruthy();
    expect(screen.queryByTestId('login-card')).toBeNull();
  });

  it('会话已过期（超过 24 小时）：挂载即登录页', () => {
    startAuthSession(Date.now() - 24 * HOUR - 1);
    render(<LoginGate>{PROBE}</LoginGate>);
    expect(screen.getByTestId('login-card')).toBeTruthy();
    expect(screen.queryByTestId('app-probe')).toBeNull();
  });

  it('页面开着跨过 24 小时：定时复查发现到期 → children 卸载、落回登录页', async () => {
    vi.useFakeTimers({ now: T0 });
    vi.setSystemTime(T0);
    startAuthSession(T0); // 09:00 登录
    vi.setSystemTime(T0 + 23 * HOUR); // 次日 08:00 仍登录
    render(<LoginGate>{PROBE}</LoginGate>);
    expect(screen.getByTestId('app-probe')).toBeTruthy();
    await act(async () => {
      vi.setSystemTime(T0 + 24 * HOUR + 1); // 09:00 过后
      await vi.advanceTimersByTimeAsync(60_000 + 1); // 等下一次分钟级复查
    });
    expect(screen.queryByTestId('app-probe')).toBeNull();
    expect(screen.getByTestId('login-card')).toBeTruthy();
  });

  it('页面开着跨过 24 小时后切回前台：立即复查并落回登录页', async () => {
    vi.useFakeTimers({ now: T0 });
    vi.setSystemTime(T0);
    startAuthSession(T0);
    render(<LoginGate>{PROBE}</LoginGate>);
    expect(screen.getByTestId('app-probe')).toBeTruthy();
    await act(async () => {
      vi.setSystemTime(T0 + 25 * HOUR);
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.queryByTestId('app-probe')).toBeNull();
    expect(screen.getByTestId('login-card')).toBeTruthy();
  });
});

describe('App 接线：登录门在数据与页面 Provider 之外', () => {
  it('未登录渲染 <App /> 只有登录页（页头 / 页面树不挂载）；登录后页面才出现', async () => {
    render(<App /> as ReactElement);
    expect(screen.getByTestId('login-card')).toBeTruthy();
    expect(document.querySelectorAll('header.lpl-page-header')).toHaveLength(0);
    expect(screen.queryByText('价格走势')).toBeNull();

    fillAndSubmit('priceagent@agent.com', 'priceagent');
    await waitFor(() => expect(document.querySelectorAll('header.lpl-page-header')).toHaveLength(1));
    expect(screen.queryByTestId('login-card')).toBeNull();
  });

  it('已登录渲染 <App />：直接进页面，无登录页', async () => {
    startAuthSession(Date.now() - HOUR);
    render(<App /> as ReactElement);
    await waitFor(() => expect(document.querySelectorAll('header.lpl-page-header')).toHaveLength(1));
    expect(screen.queryByTestId('login-card')).toBeNull();
  });
});
