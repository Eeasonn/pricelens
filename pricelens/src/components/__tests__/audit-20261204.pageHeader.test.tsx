// @vitest-environment jsdom
// ============================================================
// 2026-12-04 审计修复 D-04 / D-05（页头）。这两条要改 PageHeader.tsx——当时该文件在另一会话手里，
// 它的改动进 main 之后才补（改法见 ~/lpl-sandbox/audit-20261204/D-fix-log.md 第二节）。
// D-04 修改密码弹窗：表单校验失败时 validateFields() 的 rejection 没人接（onOk={() => void submitPwd()}），
//      控制台出现 Uncaught (in promise)。现在校验失败就地返回：行内红字说明，不调接口、不弹错误提示。
// D-05 分享胶囊里的视图名：此前除管理台外一律写「价格走势看板」，?p=overview 时也是。现在与 ?p= 一一对应。
// ============================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp, ConfigProvider } from 'antd';

// 服务器模式才有「修改密码」菜单项
vi.mock('../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});
vi.mock('../../auth/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../auth/session')>();
  return { ...actual, changeOwnPassword: vi.fn() };
});

import PageHeader from '../PageHeader';
import { PageProvider } from '../../state/PageContext';
import { changeOwnPassword } from '../../auth/session';

Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  writable: true,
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

/** 进程钩子（项目没装 @types/node，不经由 `process` 全局名取） */
interface ProcLike {
  on(event: string, listener: (reason: unknown) => void): unknown;
  off(event: string, listener: (reason: unknown) => void): unknown;
}
const proc = (globalThis as { process?: ProcLike }).process;

const renderAt = (search: string): void => {
  window.history.replaceState(null, '', search);
  render(
    <AntdApp>
      <ConfigProvider button={{ autoInsertSpace: false }}>
        <PageProvider>
          <PageHeader />
        </PageProvider>
      </ConfigProvider>
    </AntdApp>,
  );
};

/** 打开右上角账号菜单 → 修改密码 → 等弹窗出来 */
const openPwdDialog = async (): Promise<HTMLElement> => {
  fireEvent.click(screen.getByTestId('header-user'));
  fireEvent.click(await screen.findByTestId('header-change-pwd'));
  return screen.findByRole('dialog');
};
const inputOf = (dialog: HTMLElement, placeholder: string): HTMLInputElement =>
  dialog.querySelector(`input[placeholder="${placeholder}"]`) as HTMLInputElement;

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/');
});
afterEach(cleanup);

describe('D-04 · 修改密码弹窗', () => {
  it('两个字段留空点「确认修改」：出行内红字，不调接口，没有未处理的 rejection', async () => {
    renderAt('/');
    const dialog = await openPwdDialog();
    const unhandled = vi.fn();
    proc?.on('unhandledRejection', unhandled);
    try {
      fireEvent.click(within(dialog).getByRole('button', { name: '确认修改' }));
      expect(await screen.findByText('请输入原密码')).toBeTruthy();
      expect(await screen.findByText('新密码至少 6 位')).toBeTruthy();
      expect(await screen.findByText('请再次输入新密码')).toBeTruthy();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(changeOwnPassword).not.toHaveBeenCalled();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      proc?.off('unhandledRejection', unhandled);
    }
  });

  it('对照：填写合规时调接口，成功后提示「密码已修改」', async () => {
    vi.mocked(changeOwnPassword).mockResolvedValue({ ok: true });
    renderAt('/');
    const dialog = await openPwdDialog();
    fireEvent.change(inputOf(dialog, '请输入原密码'), { target: { value: 'old123' } });
    fireEvent.change(inputOf(dialog, '至少 6 位字符'), { target: { value: 'newpass1' } });
    fireEvent.change(inputOf(dialog, '再次输入新密码'), { target: { value: 'newpass1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认修改' }));
    await waitFor(() => expect(changeOwnPassword).toHaveBeenCalledWith('old123', 'newpass1'));
    expect(await screen.findByText('密码已修改')).toBeTruthy();
  });

  it('对照：服务器拒绝时把原因原样提示', async () => {
    vi.mocked(changeOwnPassword).mockResolvedValue({ ok: false, error: '原密码不正确' });
    renderAt('/');
    const dialog = await openPwdDialog();
    fireEvent.change(inputOf(dialog, '请输入原密码'), { target: { value: 'wrong' } });
    fireEvent.change(inputOf(dialog, '至少 6 位字符'), { target: { value: 'newpass2' } });
    fireEvent.change(inputOf(dialog, '再次输入新密码'), { target: { value: 'newpass2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认修改' }));
    await waitFor(() => expect(changeOwnPassword).toHaveBeenCalledWith('wrong', 'newpass2'));
    expect(await screen.findByText('原密码不正确')).toBeTruthy();
  });
});

describe('D-05 · 分享胶囊里的视图名', () => {
  it('看板与已下线 ?p=overview 落回均写「价格走势看板」，管理台写「数据管理台」', () => {
    renderAt('/?p=overview');
    fireEvent.click(screen.getByTestId('header-share-btn'));
    expect(within(screen.getByTestId('header-share-popover')).getByText('价格走势看板')).toBeTruthy();
    cleanup();

    renderAt('/');
    fireEvent.click(screen.getByTestId('header-share-btn'));
    expect(within(screen.getByTestId('header-share-popover')).getByText('价格走势看板')).toBeTruthy();
    cleanup();

    renderAt('/?p=config');
    fireEvent.click(screen.getByTestId('header-share-btn'));
    expect(within(screen.getByTestId('header-share-popover')).getByText('数据管理台')).toBeTruthy();
  });
});
