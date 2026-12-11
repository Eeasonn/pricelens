// Wave 4 回归：LoginGate 正式包切换失败逃生舱（重试 / 返回登录）与 401 会话过期提示
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  serviceMode: true,
  switchScope: vi.fn<() => Promise<boolean>>(async () => false),
  ensureLoaded: vi.fn<() => Promise<boolean>>(async () => true),
}));

vi.mock('../../data/serviceMode', async (orig) => ({
  ...(await orig<typeof import('../../data/serviceMode')>()),
  isServiceMode: () => h.serviceMode,
}));

vi.mock('../../data/switchPackScope', () => ({
  switchServerPackScope: h.switchScope,
}));

vi.mock('../../data/bootstrap', () => ({
  ensureServerPackLoaded: h.ensureLoaded,
}));

import LoginGate from '../LoginGate';
import { clearAuthSession, startAuthSession } from '../session';
import { setLoadedPackScope } from '../../data/packScope';

beforeEach(() => {
  vi.clearAllMocks();
  h.serviceMode = true;
  h.switchScope.mockResolvedValue(false);
  h.ensureLoaded.mockResolvedValue(true);
  clearAuthSession();
  setLoadedPackScope('published');
});

afterEach(() => {
  cleanup();
  clearAuthSession();
  setLoadedPackScope('published');
  vi.unstubAllGlobals();
});

describe('Wave 4 · LoginGate 异常逃生舱与过期提示', () => {
  it('P0-5: viewer 停留在 draft 包且 switchServerPackScope("published") 失败时，展示「重试」与「返回登录」而不无限转圈', async () => {
    setLoadedPackScope('draft');
    startAuthSession(Date.now(), { user: 'guest', role: 'viewer', mode: 'server' });

    render(
      <LoginGate>
        <div data-testid="app-children">DASHBOARD</div>
      </LoginGate>,
    );

    const errCard = await screen.findByTestId('login-sync-error');
    expect(errCard.textContent).toContain('数据包同步失败');
    expect(errCard.textContent).toContain('无法切换回正式看板数据包');
    expect(screen.queryByTestId('app-children')).toBeNull();

    // 点击「重试」且本次切换成功 → 顺利进入看板
    h.switchScope.mockImplementationOnce(async () => {
      setLoadedPackScope('published');
      return true;
    });
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => expect(screen.getByTestId('app-children')).toBeTruthy());
    expect(h.switchScope).toHaveBeenCalledTimes(2);
  });

  it('P0-5: 同步失败逃生舱点「返回登录」退出会话回到登录页', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
    setLoadedPackScope('draft');
    startAuthSession(Date.now(), { user: 'guest', role: 'viewer', mode: 'server' });

    render(
      <LoginGate>
        <div data-testid="app-children">DASHBOARD</div>
      </LoginGate>,
    );

    await screen.findByTestId('login-sync-error');
    fireEvent.click(screen.getByRole('button', { name: '返回登录' }));
    await waitFor(() => expect(screen.getByTestId('login-card')).toBeTruthy());
  });

  it('P1-8: clearAuthSession("session_expired") 触发回登录页时展示「登录会话已过期，请重新登录」', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ ok: true, user: 'admin', role: 'admin' }), { status: 200, headers: { 'Content-Type': 'application/json' } })),
    );
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
    render(
      <LoginGate>
        <div data-testid="app-children">APP</div>
      </LoginGate>,
    );
    await screen.findByTestId('app-children');

    act(() => {
      clearAuthSession('session_expired');
    });

    const err = await screen.findByRole('alert');
    expect(err.textContent).toContain('登录会话已过期，请重新登录');
  });
});
