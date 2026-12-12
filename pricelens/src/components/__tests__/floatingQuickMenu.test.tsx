// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import FloatingQuickMenu from '../FloatingQuickMenu';
import { startAuthSession } from '../../auth/session';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const renderMenu = (fixMode = false, onToggle = vi.fn()) => {
  startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
  return {
    onToggle,
    ...render(
      <AntdApp>
        <FloatingQuickMenu fixMode={fixMode} onToggleFixMode={onToggle} />
      </AntdApp>,
    ),
  };
};

describe('FloatingQuickMenu · SVG Metaball 悬浮球', () => {
  it('默认收起；点击主球液态展开 3 枚操作球；点击纠错模式触发回调', () => {
    const { onToggle } = renderMenu(false);
    const dock = screen.getByTestId('floating-quick-menu');
    expect(dock.getAttribute('data-open')).toBe('false');
    expect((screen.getByTestId('floating-quick-fix') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId('floating-quick-trigger'));
    expect(dock.getAttribute('data-open')).toBe('true');
    expect((screen.getByTestId('floating-quick-fix') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId('floating-quick-fix'));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(dock.getAttribute('data-open')).toBe('false');
  });

  it('点击「优化功能」弹出平台开发周逸轩 00876281；点击「增加数据」弹出价格获取专家安卓 60118213', async () => {
    renderMenu(false);
    fireEvent.click(screen.getByTestId('floating-quick-trigger'));
    fireEvent.click(screen.getByTestId('floating-quick-dev'));
    await waitFor(() => {
      expect(screen.getByText('周逸轩')).toBeTruthy();
      expect(screen.getByText('00876281')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /关\s*闭/ }));

    fireEvent.click(screen.getByTestId('floating-quick-trigger'));
    fireEvent.click(screen.getByTestId('floating-quick-data'));
    await waitFor(() => {
      expect(screen.getByText('安卓')).toBeTruthy();
      expect(screen.getByText('60118213')).toBeTruthy();
    });
  });

  it('展开后按 Esc 收起', () => {
    renderMenu(false);
    const dock = screen.getByTestId('floating-quick-menu');
    fireEvent.click(screen.getByTestId('floating-quick-trigger'));
    expect(dock.getAttribute('data-open')).toBe('true');
    fireEvent.keyDown(dock, { key: 'Escape' });
    expect(dock.getAttribute('data-open')).toBe('false');
  });

  it('fixAvailable=false 时保留纠错球但点击提示切回折线图；fixAvailable=true 时正常切换', () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
    const onToggle = vi.fn();
    const { rerender } = render(
      <AntdApp>
        <FloatingQuickMenu fixMode={false} fixAvailable={false} onToggleFixMode={onToggle} />
      </AntdApp>,
    );
    fireEvent.click(screen.getByTestId('floating-quick-trigger'));
    fireEvent.click(screen.getByTestId('floating-quick-fix'));
    expect(onToggle).not.toHaveBeenCalled();
    expect(screen.getByText(/请切回折线趋势图后再开启纠错模式/)).toBeTruthy();

    rerender(
      <AntdApp>
        <FloatingQuickMenu fixMode={false} fixAvailable onToggleFixMode={onToggle} />
      </AntdApp>,
    );
    fireEvent.click(screen.getByTestId('floating-quick-trigger'));
    fireEvent.click(screen.getByTestId('floating-quick-fix'));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
