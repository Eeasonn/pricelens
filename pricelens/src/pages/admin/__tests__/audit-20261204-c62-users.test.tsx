// @vitest-environment jsdom
// 2026-12-04 审计回归：UsersPage（C-62）
//  · 改角色 / 停用账号先确认（会踢掉对方登录、一步到位）；启用不需要确认；
//  · 新建 / 重置弹窗的字段标签与输入框关联；账号名规则与服务端一致（2–64 位，. _ - @ 也可用）；
//  · 密码不能与账号名相同；当前账号与最后一个管理员被锁；两个账号同时在途互不解除禁用态。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { UserAccount } from '../../../data/adminApi';

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../data/adminApi', () => ({
  listUsers: vi.fn(),
  updateUser: vi.fn(async () => undefined),
  createUser: vi.fn(async () => undefined),
  deleteUser: vi.fn(async () => undefined),
}));

import UsersPage, { USERNAME_RULE } from '../UsersPage';
import { createUser, listUsers, updateUser } from '../../../data/adminApi';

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

const mk = (username: string, role: UserAccount['role'], disabled = false): UserAccount =>
  ({ username, displayName: '', role, disabled, lastLoginAt: null, createdAt: '2026-12-01T10:00:00+08:00' }) as UserAccount;

let users: UserAccount[];
beforeEach(() => {
  vi.clearAllMocks();
  users = [mk('admin', 'admin'), mk('dickson', 'operator'), mk('viewer1', 'viewer'), mk('paused', 'viewer', true)];
  vi.mocked(listUsers).mockImplementation(async () => users.map((u) => ({ ...u })));
  vi.mocked(updateUser).mockImplementation(async (name, patch) => {
    const u = users.find((x) => x.username === name);
    if (u && patch) Object.assign(u, patch);
    return { ok: true, user: { ...u! } };
  });
});

afterEach(() => cleanup());

/** 当前展开着的下拉里的选项（关着的下拉节点也留在文档里，按 title 找会重复） */
const openOption = async (title: string): Promise<HTMLElement> => {
  await waitFor(() => {
    const open = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-dropdown')).filter((el) => !el.classList.contains('ant-select-dropdown-hidden'));
    expect(open.length).toBeGreaterThan(0);
    expect(within(open[open.length - 1]).getByTitle(title)).toBeTruthy();
  });
  const open = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-dropdown')).filter((el) => !el.classList.contains('ant-select-dropdown-hidden'));
  return within(open[open.length - 1]).getByTitle(title);
};

const renderPage = async (): Promise<void> => {
  render(
    <AntdApp>
      <UsersPage />
    </AntdApp>,
  );
  await waitFor(() => expect(screen.getByText('dickson')).toBeTruthy());
};

describe('C-62 · 账号与权限页', () => {
  it('账号名规则与服务端一致', () => {
    expect(USERNAME_RULE.test('ab')).toBe(true);
    expect(USERNAME_RULE.test('priceagent@agent.com')).toBe(true);
    expect(USERNAME_RULE.test('a.b_c-d')).toBe(true);
    expect(USERNAME_RULE.test('a')).toBe(false);
    expect(USERNAME_RULE.test('has space')).toBe(false);
    expect(USERNAME_RULE.test('中文名')).toBe(false);
    expect(USERNAME_RULE.test('x'.repeat(65))).toBe(false);
  });

  it('改角色先确认：取消不调接口，确认后才写入', async () => {
    await renderPage();
    const sel = screen.getByRole('combobox', { name: '修改 dickson 角色' });
    fireEvent.mouseDown(sel);
    fireEvent.click(await openOption('业务访客'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('把 dickson 的角色改为「业务访客」？');
    expect(vi.mocked(updateUser)).not.toHaveBeenCalled();
    const cancel = within(dialog).getByRole('button', { name: /取\s*消/ });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    fireEvent.click(cancel);
    // 关掉的确认框节点还留在文档里（只是隐藏），这里只验「没调接口」
    await new Promise((r) => setTimeout(r, 30));
    expect(vi.mocked(updateUser)).not.toHaveBeenCalled();

    fireEvent.mouseDown(screen.getByRole('combobox', { name: '修改 dickson 角色' }));
    fireEvent.click(await openOption('业务访客'));
    await waitFor(() => expect(screen.getAllByRole('dialog').length).toBeGreaterThan(1));
    const dialog2 = screen.getAllByRole('dialog').pop()!;
    expect(dialog2.textContent).toContain('把 dickson 的角色改为');
    fireEvent.click(within(dialog2).getByRole('button', { name: '确认修改' }));
    await waitFor(() => expect(vi.mocked(updateUser)).toHaveBeenCalledWith('dickson', { role: 'viewer' }));
  });

  it('停用先确认、启用直接生效', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('switch', { name: '切换 paused 启用状态' }));
    await waitFor(() => expect(vi.mocked(updateUser)).toHaveBeenCalledWith('paused', { disabled: false }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('switch', { name: '切换 dickson 启用状态' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('停用账号 dickson？');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认停用' }));
    await waitFor(() => expect(vi.mocked(updateUser)).toHaveBeenCalledWith('dickson', { disabled: true }));
  });

  it('当前账号与最后一个启用中的管理员被锁（角色 / 状态 / 删除都不可操作）', async () => {
    await renderPage();
    expect(screen.getByRole('combobox', { name: '修改 admin 角色' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('switch', { name: '切换 admin 启用状态' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: '删除 admin' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('combobox', { name: '修改 dickson 角色' }).hasAttribute('disabled')).toBe(false);
  });

  it('新建账号：账号名不合规 / 密码与账号相同被拦；合规才提交', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /新建账号/ }));
    const user = await screen.findByLabelText(/登录账号/);
    expect(user.tagName).toBe('INPUT');
    const pwd = screen.getByLabelText(/初始密码/);
    const ok = screen.getByRole('button', { name: /创建账号/ });

    fireEvent.change(user, { target: { value: 'a' } });
    fireEvent.change(pwd, { target: { value: 'abc123' } });
    fireEvent.click(ok);
    expect(await screen.findByText(/账号名需为2–64 位/)).toBeTruthy();
    expect(vi.mocked(createUser)).not.toHaveBeenCalled();

    fireEvent.change(user, { target: { value: 'zhangsan' } });
    fireEvent.change(pwd, { target: { value: 'zhangsan' } });
    fireEvent.click(ok);
    expect(await screen.findByText('密码不能与账号名相同')).toBeTruthy();
    expect(vi.mocked(createUser)).not.toHaveBeenCalled();

    fireEvent.change(pwd, { target: { value: 'abc123' } });
    fireEvent.click(ok);
    await waitFor(() => expect(vi.mocked(createUser)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createUser).mock.calls[0][0]).toMatchObject({ username: 'zhangsan', password: 'abc123', role: 'viewer' });
  });

  it('重置密码弹窗的两个输入框都有可关联的标签', async () => {
    await renderPage();
    fireEvent.click(screen.getAllByRole('button', { name: /重置密码/ })[1]);
    const p1 = await screen.findByLabelText('新密码 *（至少 6 位）');
    const p2 = screen.getByLabelText('再次输入新密码 *');
    expect(p1.tagName).toBe('INPUT');
    expect(p2.tagName).toBe('INPUT');
  });
});
