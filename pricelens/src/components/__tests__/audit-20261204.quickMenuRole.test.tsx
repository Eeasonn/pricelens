// ============================================================
// 2026-12-04 审计修复 D-06（角色判断响应式这一半）· 悬浮快捷球在渲染期读 localStorage 判角色，不订阅会话变化。
// 修复前：菜单已经展开时会话角色被改写（如 recheckServerSession），再点「纠错模式」用的还是展开那一刻的
// canFix——业务访客也会触发 onToggleFixMode，而不是提示「业务访客无修改权限」。
// 联系人姓名 + 工号是 Eason 指定要显示的，这里不动。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import FloatingQuickMenu from '../FloatingQuickMenu';
import { startAuthSession } from '../../auth/session';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('D-06 · 快捷球的角色判断跟着会话走', () => {
  it('菜单展开后会话降为业务访客：点「纠错模式」提示无权限，不触发回调', async () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
    const onToggle = vi.fn();
    render(
      <AntdApp>
        <FloatingQuickMenu fixMode={false} onToggleFixMode={onToggle} />
      </AntdApp>,
    );
    fireEvent.click(screen.getByTestId('floating-quick-trigger')); // 先展开（此刻是管理员）
    expect(screen.getByTestId('floating-quick-menu').getAttribute('data-open')).toBe('true');

    // 展开期间会话角色变了（别的标签页 / 服务端复查），父组件没有重渲染
    act(() => {
      startAuthSession(Date.now(), { user: 'guest', role: 'viewer', mode: 'server' });
    });

    fireEvent.click(screen.getByTestId('floating-quick-fix'));
    // 修复前：沿用展开那一刻的 canFix = true，直接回调
    expect(await screen.findByText(/业务访客无修改权限/)).toBeTruthy();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('对照组：会话没变时管理员点「纠错模式」照常触发回调', () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
    const onToggle = vi.fn();
    render(
      <AntdApp>
        <FloatingQuickMenu fixMode={false} onToggleFixMode={onToggle} />
      </AntdApp>,
    );
    fireEvent.click(screen.getByTestId('floating-quick-trigger'));
    fireEvent.click(screen.getByTestId('floating-quick-fix'));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
