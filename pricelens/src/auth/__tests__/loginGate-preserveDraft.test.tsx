// [A-P1-5] 回归：401 会话过期时若管理台存在未提交修改，保持 children 挂载并弹出重登覆盖层；主动退出则正常卸载
// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import LoginGate from '../LoginGate';
import { clearAuthSession, startAuthSession, useAuthSession } from '../session';
import { setReloadDirtyCheck } from '../../data/serviceMode';

if (typeof window !== 'undefined' && !window.matchMedia) {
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
}

function GuardedEditor() {
  const session = useAuthSession();
  return session?.role === 'admin' || session?.role === 'operator' ? <DraftStatefulChild /> : null;
}

function DraftStatefulChild() {
  const [draftText, setDraftText] = useState('初始值');
  return (
    <div data-testid="admin-child">
      <input
        aria-label="草稿输入"
        value={draftText}
        onChange={(e) => {
          setDraftText(e.target.value);
          setReloadDirtyCheck(() => true);
        }}
      />
      <span data-testid="draft-val">{draftText}</span>
    </div>
  );
}

beforeEach(() => {
  clearAuthSession();
  setReloadDirtyCheck(null);
  window.history.replaceState(null, '', '/?p=config&s=promo');
});

afterEach(() => {
  cleanup();
  setReloadDirtyCheck(null);
  clearAuthSession();
  vi.restoreAllMocks();
});

describe('[A-P1-5] LoginGate · 401 会话过期保留未保存管理台草稿', () => {
  it('另一名维护人员登录时保留原账号草稿，明确放弃才挂载新页面', async () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
    render(<LoginGate><GuardedEditor /></LoginGate>);
    fireEvent.change(screen.getByLabelText('草稿输入'), { target: { value: '原账号草稿' } });
    act(() => {
      startAuthSession(Date.now(), { user: 'editor', role: 'operator', mode: 'static' });
    });
    expect(await screen.findByTestId('login-reauth-overlay')).toBeTruthy();
    expect(screen.getByTestId('login-gate-shell').style.visibility).toBe('hidden');
    expect(screen.getByTestId('draft-val').textContent).toBe('原账号草稿');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    fireEvent.click(screen.getByText('放弃本页草稿'));
    expect(screen.getByTestId('login-reauth-overlay')).toBeTruthy();
    fireEvent.click(screen.getByText('放弃本页草稿'));
    await waitFor(() => expect(screen.queryByTestId('login-reauth-overlay')).toBeNull());
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('draft-val').textContent).toBe('初始值');
  });

  it('存在未保存修改时触发 session_expired：保持 children 挂载与本地状态不丢失，重登后无缝恢复；主动 logout 则卸载', async () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
    render(
      <LoginGate>
        <GuardedEditor />
      </LoginGate>,
    );

    const input = await screen.findByLabelText('草稿输入');
    fireEvent.change(input, { target: { value: '未保存的促销草稿-2026W49' } });
    expect(screen.getByTestId('draft-val').textContent).toBe('未保存的促销草稿-2026W49');

    // 模拟 401 会话过期
    act(() => {
      clearAuthSession('session_expired');
    });

    // 弹出全屏重登覆盖层与专属提示横幅，同时后台 children 仍挂载在 DOM 中且 aria-hidden + pointerEvents: none
    expect(await screen.findByTestId('login-reauth-overlay')).toBeTruthy();
    expect(screen.getByTestId('login-draft-preserved-banner').textContent).toContain(
      '会话已过期，重新登录后可继续保存当前未提交的修改',
    );
    const shell = screen.getByTestId('login-gate-shell');
    expect(shell.getAttribute('aria-hidden')).toBe('true');
    expect(shell.style.pointerEvents).toBe('none');
    expect(screen.getByTestId('draft-val').textContent).toBe('未保存的促销草稿-2026W49');

    // 重新登录：覆盖层消失，未保存草稿状态完好无损
    fireEvent.change(screen.getByLabelText('账号'), { target: { value: 'admin' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: '123' } });
    fireEvent.click(screen.getByRole('button', { name: /管理员登录/ }));

    await waitFor(() => expect(screen.queryByTestId('login-reauth-overlay')).toBeNull());
    expect(screen.getByTestId('login-gate-shell').getAttribute('aria-hidden')).toBeNull();
    expect(screen.getByTestId('login-gate-shell').style.pointerEvents).not.toBe('none');
    expect(screen.getByTestId('draft-val').textContent).toBe('未保存的促销草稿-2026W49');

    // 主动手动退出登录（logout）：即使 dirty check 为 true 也正常卸载应用树
    act(() => {
      clearAuthSession('logout');
    });
    await waitFor(() => expect(screen.queryByTestId('admin-child')).toBeNull());
    expect(screen.getByTestId('login-card')).toBeTruthy();
  });
});
