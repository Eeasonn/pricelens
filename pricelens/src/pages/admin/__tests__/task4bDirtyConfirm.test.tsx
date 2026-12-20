// @vitest-environment jsdom
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { AdminProvider, DirtyBar } from '../adminUi';
import { useDraftRows } from '../useDraftRows';
import { confirmLeave, setLeaveGuard } from '../../../state/leaveGuard';
import { confirmAction } from '../../../components/confirmAction';

function DirtyHarness({ subject }: { subject?: string }) {
  const [draft, setDraft] = useState('尚未提交的销量草稿');
  const [discardCalls, setDiscardCalls] = useState(0);
  const fallbackFocus = useRef<HTMLButtonElement>(null);
  return (
    <AntdApp>
      <AdminProvider>
        <button ref={fallbackFocus} type="button">稳定编辑入口</button>
        <output data-testid="draft-value">{draft}</output>
        <output data-testid="discard-calls">{discardCalls}</output>
        <DirtyBar
          count={draft ? 3 : 0}
          subject={subject}
          fallbackFocus={fallbackFocus}
          onSave={() => undefined}
          onDiscard={() => {
            setDiscardCalls((n) => n + 1);
            setDraft('');
          }}
        />
      </AdminProvider>
    </AntdApp>
  );
}

afterEach(() => {
  cleanup();
  setLeaveGuard(null);
  vi.restoreAllMocks();
});

describe('Task 4B · DirtyBar 放弃确认', () => {
  it('默认与 Benchmark 均显示待保存对象和数量', async () => {
    const { unmount } = render(<DirtyHarness />);
    expect(screen.getByTestId('admin-dirty-bar').textContent).toContain('待保存 3 处');
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /放\s*弃/ }));
    expect(await screen.findByText('放弃 3 处待保存修改？')).toBeTruthy();
    unmount();

    render(<DirtyHarness subject="个主品规格的竞品配置" />);
    expect(screen.getByTestId('admin-dirty-bar').textContent).toContain('待保存 3 个主品规格的竞品配置');
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /放\s*弃/ }));
    expect(await screen.findByText('放弃 3 个主品规格的竞品配置待保存修改？')).toBeTruthy();
  });

  it('取消保留草稿并恢复触发按钮焦点，安全按钮默认获得焦点', async () => {
    render(<DirtyHarness />);
    const trigger = within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /放\s*弃/ });
    trigger.focus();
    fireEvent.click(trigger);

    const cancel = await screen.findByRole('button', { name: '继续编辑' });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    fireEvent.click(cancel);

    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(screen.getByTestId('draft-value').textContent).toBe('尚未提交的销量草稿');
    expect(screen.getByTestId('discard-calls').textContent).toBe('0');
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
  });

  it('连续打开两个 DirtyBar 确认时安全焦点属于当前弹窗', async () => {
    render(<><DirtyHarness /><DirtyHarness /></>);
    const bars = screen.getAllByTestId('admin-dirty-bar');
    fireEvent.click(within(bars[0]).getByRole('button', { name: /放\s*弃/ }));
    expect(await screen.findByRole('button', { name: '继续编辑' })).toBeTruthy();
    fireEvent.click(within(bars[1]).getByRole('button', { name: /放\s*弃/ }));
    const cancelButtons = await screen.findAllByRole('button', { name: '继续编辑' });
    const currentCancel = cancelButtons[cancelButtons.length - 1];
    await waitFor(() => expect(document.activeElement).toBe(currentCancel));
  });

  it('一次确认即使重复点击也只放弃一次', async () => {
    render(<DirtyHarness />);
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /放\s*弃/ }));
    const confirm = await screen.findByRole('button', { name: '放弃修改' });
    act(() => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });

    await waitFor(() => expect(screen.getByTestId('discard-calls').textContent).toBe('1'));
    expect(screen.getByTestId('draft-value').textContent).toBe('');
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '稳定编辑入口' })));
    expect((document.activeElement as HTMLElement).isConnected).toBe(true);
    expect((document.activeElement as HTMLButtonElement).disabled).toBe(false);
  });
});

function ConfirmHarness() {
  const { modal } = AntdApp.useApp();
  const [confirmedCount, setConfirmedCount] = useState(0);
  return (
    <>
      <output data-testid="async-confirm-calls">{confirmedCount}</output>
      <button
        type="button"
        onClick={async () => {
          const confirmed = await confirmAction(modal, {
            title: '同步 2 行销量？',
            object: '销量表',
            count: 2,
            unit: '处待保存修改',
            impact: '同步将覆盖当前国家的 2 行待保存销量。',
            okText: '确认同步',
          });
          if (confirmed) setConfirmedCount((n) => n + 1);
        }}
      >
        异步同步
      </button>
    </>
  );
}

describe('Task 4B · 异步确认助手', () => {
  it('取消后重新打开仍可确认一次，并恢复触发焦点', async () => {
    render(<AntdApp><ConfirmHarness /></AntdApp>);
    const trigger = screen.getByRole('button', { name: '异步同步' });
    trigger.focus();
    fireEvent.click(trigger);
    const cancel = await screen.findByRole('button', { name: /取\s*消/ });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    fireEvent.click(cancel);
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(screen.getByTestId('async-confirm-calls').textContent).toBe('0');

    fireEvent.click(trigger);
    const confirmButtons = await screen.findAllByRole('button', { name: '确认同步' });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);
    await waitFor(() => expect(screen.getByTestId('async-confirm-calls').textContent).toBe('1'));
  });
});

describe('Task 4B · 同步离开守卫契约', () => {
  it('useDraftRows 同步返回 false、使用待保存数量文案并保留 beforeunload', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { result } = renderHook(() => useDraftRows('大促表'));
    act(() => {
      result.current.setBase([{ 行ID: 'M1', 国家: 'AE', 促销名: '原档期' }]);
      result.current.edit('M1', { 促销名: '待保存档期' });
    });

    const decision = confirmLeave();
    expect(decision).toBe(false);
    expect(decision).not.toBeInstanceOf(Promise);
    expect(confirmSpy).toHaveBeenCalledWith('有 1 处待保存修改，离开后将丢失。确定离开？');
    expect(result.current.rows[0]['促销名']).toBe('待保存档期');

    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});
