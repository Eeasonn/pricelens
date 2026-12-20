// ============================================================
// 数据管理台 · 账号与权限（admin 专属）：
//  · 顶栏：角色筛选（全部/管理员/数据维护/业务访客）+ 状态筛选（全部/启用/已停用）+ 搜索 + 「+ 新建账号」。
//  · 紧凑角色权限对照卡（3 行说明三种角色边界，状态靠文字表达，无 emoji）。
//  · 账号表：账号、姓名/备注、角色切换、启用/停用开关、最近登录、操作（重置密码 / 删除）。
//  · 安全保护：当前登录账号与最后一个启用中的管理员自动禁止降权、停用或删除。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Input, Modal, Segmented, Select, Space, Switch, Table, Tooltip } from 'antd';
import { DeleteOutlined, KeyOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { createUser, deleteUser, listUsers, updateUser, type UserAccount } from '../../data/adminApi';
import { ROLE_LABELS, type AccessRole } from '../../access/role';
import { useAuthSession } from '../../auth/session';
import { confirmCancelDefaults } from '../../components/confirmAction';
import { color, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { AdminFilterBar, AdminPageHeader, AdminProvider, ReadOnlyEditCell, StatusTag, adminFont, formatInt, formatTs } from './adminUi';

const ROLE_OPTIONS: { value: AccessRole; label: string }[] = [
  { value: 'admin', label: ROLE_LABELS.admin },
  { value: 'operator', label: ROLE_LABELS.operator },
  { value: 'viewer', label: ROLE_LABELS.viewer },
];

const ROLE_MATRIX: { role: AccessRole; board: string; data: string; ops: string }[] = [
  { role: 'admin', board: '看板浏览与导出', data: '全部 13 张表编辑与导入导出', ops: '账号权限管理 · 访问运营统计 · 备份恢复' },
  { role: 'operator', board: '看板浏览与导出', data: '日常维护与基础配置读写、模板导入导出', ops: '不可见（无账号、统计与备份恢复权限）' },
  { role: 'viewer', board: '看板浏览与报表导出', data: '无数据管理台入口（只读业务视图）', ops: '不可见' },
];

/** 账号名规则与服务端 auth.py 的 USERNAME_RE 一致（2026-12-04 审计 C-62：此前页面提示「字母 / 数字 / 下划线」，
 *  服务端其实还允许 . @ -、长度 2–64） */
export const USERNAME_RULE = /^[A-Za-z0-9_.@-]{2,64}$/;
export const USERNAME_RULE_TEXT = '2–64 位，可用字母 / 数字 / . _ - @';

/** 密码与账号相同的拦截口径（新建与重置共用） */
const passwordProblem = (username: string, password: string): string | null => {
  if (password.length < 6) return '密码至少 6 位';
  if (password === username) return '密码不能与账号名相同';
  return null;
};

export default function UsersPage() {
  const { message, modal } = App.useApp();
  const session = useAuthSession();
  const currentUser = session?.user ?? '';

  const [users, setUsers] = useState<UserAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // 在途账号集合（此前只记一个：两个账号同时在途时后一个会解除前一个的禁用态——审计 C-62）
  const [busyUsers, setBusyUsers] = useState<ReadonlySet<string>>(new Set());
  const setBusy = (username: string, on: boolean): void =>
    setBusyUsers((prev) => {
      const next = new Set(prev);
      if (on) next.add(username);
      else next.delete(username);
      return next;
    });

  // 筛选
  const [roleFilter, setRoleFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled'>('all');
  const [query, setQuery] = useState('');

  // 批量操作态
  const [selectedUsernames, setSelectedUsernames] = useState<string[]>([]);
  const [batchRole, setBatchRole] = useState<AccessRole>('viewer');
  const [batchBusy, setBatchBusy] = useState(false);

  // 新建账号弹窗
  const [createOpen, setCreateOpen] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const createBusyRef = useRef(false);
  const [createForm, setCreateForm] = useState<{ username: string; displayName: string; role: AccessRole; password: string }>({
    username: '',
    displayName: '',
    role: 'viewer',
    password: '',
  });

  // 重置密码弹窗
  const [resetTarget, setResetTarget] = useState<UserAccount | null>(null);
  const [resetPwd, setResetPwd] = useState('');
  const [resetPwd2, setResetPwd2] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const resetBusyRef = useRef(false);
  const reqSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const list = await listUsers();
      if (seq !== reqSeqRef.current) return;
      setUsers(list);
      const validSet = new Set(list.map((u) => u.username));
      setSelectedUsernames((prev) => prev.filter((name) => validSet.has(name)));
    } catch (e) {
      if (seq !== reqSeqRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      reqSeqRef.current += 1;
    };
  }, [load]);

  const activeAdminCount = useMemo(
    () => users.filter((u) => u.role === 'admin' && !u.disabled).length,
    [users],
  );

  const isProtectedAdmin = (u: UserAccount): boolean => u.role === 'admin' && !u.disabled && activeAdminCount <= 1;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter && u.role !== roleFilter) return false;
      if (statusFilter === 'active' && u.disabled) return false;
      if (statusFilter === 'disabled' && !u.disabled) return false;
      if (!q) return true;
      return u.username.toLowerCase().includes(q) || (u.displayName ?? '').toLowerCase().includes(q);
    });
  }, [users, roleFilter, statusFilter, query]);

  const handleDisplayNameChange = async (u: UserAccount, nextRaw: string): Promise<void> => {
    const displayName = nextRaw.trim();
    if (displayName === (u.displayName ?? '').trim()) return;
    setBusy(u.username, true);
    try {
      await updateUser(u.username, { displayName });
      message.success(`已更新 ${u.username} 的姓名 / 备注`);
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(u.username, false);
    }
  };

  const handleRoleChange = (u: UserAccount, nextRole: AccessRole): void => {
    if (nextRole === u.role) return;
    // 改角色会踢掉对方的登录、且一步到位——先确认（下拉是受控的，取消前界面仍是原角色；审计 C-62）
    modal.confirm({
      ...confirmCancelDefaults,
      title: `把 ${u.username} 的角色改为「${ROLE_LABELS[nextRole]}」？`,
      content: <span style={{ fontSize: adminFont.body }}>该账号的权限立即按新角色生效，正在登录的会话会失效、需要重新登录。</span>,
      okText: '确认修改',
      cancelText: '取消',
      onOk: async () => {
        setBusy(u.username, true);
        try {
          await updateUser(u.username, { role: nextRole });
          message.success(`已将 ${u.username} 的角色更新为「${ROLE_LABELS[nextRole]}」`);
          await load();
        } catch (e) {
          message.error(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(u.username, false);
        }
      },
    });
  };

  const handleToggleDisabled = (u: UserAccount, enabled: boolean): void => {
    const apply = async (): Promise<void> => {
      setBusy(u.username, true);
      try {
        await updateUser(u.username, { disabled: !enabled });
        message.success(enabled ? `已启用账号 ${u.username}` : `已停用账号 ${u.username}`);
        await load();
      } catch (e) {
        message.error(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(u.username, false);
      }
    };
    // 停用会立即踢掉对方的登录——先确认；启用不需要
    if (enabled) {
      void apply();
      return;
    }
    modal.confirm({
      ...confirmCancelDefaults,
      title: `停用账号 ${u.username}？`,
      content: <span style={{ fontSize: adminFont.body }}>停用后该账号立即无法登录，正在登录的会话会失效。</span>,
      okText: '确认停用',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: apply,
    });
  };

  const [deleteBusyUser, setDeleteBusyUser] = useState<string | null>(null);

  const selectedAccountObjs = useMemo(() => {
    const byName = new Map(users.map((u) => [u.username, u]));
    return selectedUsernames.map((n) => byName.get(n)).filter((u): u is UserAccount => Boolean(u));
  }, [users, selectedUsernames]);

  const wouldExhaustAdmins = (targets: UserAccount[], action: 'disable' | 'delete' | 'role', nextRole?: AccessRole): boolean => {
    if (action === 'role' && nextRole === 'admin') return false;
    const affectedActiveAdmins = targets.filter((u) => u.role === 'admin' && !u.disabled).length;
    return activeAdminCount - affectedActiveAdmins < 1;
  };

  const runBatchUserAction = (action: 'enable' | 'disable' | 'delete' | 'role'): void => {
    if (!selectedAccountObjs.length || batchBusy) return;
    const targets = selectedAccountObjs.filter((u) => u.username !== currentUser);
    if (!targets.length) {
      message.warning('当前登录账号受保护，无可批量操作的账号');
      return;
    }
    if (action !== 'enable' && wouldExhaustAdmins(targets, action, batchRole)) {
      message.warning('至少保留一个启用中的系统管理员，请取消勾选管理员账号后重试');
      return;
    }
    const exec = async (): Promise<void> => {
      setBatchBusy(true);
      let ok = 0;
      const errs: string[] = [];
      try {
        for (const u of targets) {
          try {
            if (action === 'enable') await updateUser(u.username, { disabled: false });
            else if (action === 'disable') await updateUser(u.username, { disabled: true });
            else if (action === 'role') await updateUser(u.username, { role: batchRole });
            else await deleteUser(u.username);
            ok += 1;
          } catch (e) {
            errs.push(`${u.username}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        setSelectedUsernames([]);
        await load();
        const verb =
          action === 'enable'
            ? '启用'
            : action === 'disable'
              ? '停用'
              : action === 'role'
                ? `改为「${ROLE_LABELS[batchRole]}」`
                : '删除';
        if (errs.length > 0) {
          message.warning(`已批量${verb} ${ok} 个账号，另有 ${errs.length} 个失败（${errs[0]}）`);
        } else {
          message.success(`已批量${verb} ${ok} 个账号`);
        }
      } finally {
        setBatchBusy(false);
      }
    };
    if (action === 'enable') {
      void exec();
      return;
    }
    const title =
      action === 'disable'
        ? `批量停用 ${targets.length} 个账号？`
        : action === 'role'
          ? `批量将 ${targets.length} 个账号改为「${ROLE_LABELS[batchRole]}」？`
          : `批量删除 ${targets.length} 个账号？`;
    modal.confirm({
      ...confirmCancelDefaults,
      title,
      content: (
        <span style={{ fontSize: adminFont.body }}>
          涉及账号：{targets.slice(0, 6).map((u) => u.username).join('、')}
          {targets.length > 6 ? ` 等 ${targets.length} 个` : ''}。操作后立即生效，对应在线会话将失效。
        </span>
      ),
      okText: action === 'delete' ? '确认删除' : '确认执行',
      okButtonProps: action === 'disable' || action === 'delete' ? { danger: true } : undefined,
      cancelText: '取消',
      onOk: exec,
    });
  };

  const handleDelete = (u: UserAccount): void => {
    if (deleteBusyUser) return;
    modal.confirm({
      ...confirmCancelDefaults,
      title: `删除账号「${u.username}」？`,
      content: <span style={{ fontSize: adminFont.body }}>删除后该账号立即无法登录，历史操作日志中的操作者记录仍保留。</span>,
      okText: '删除账号',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        setDeleteBusyUser(u.username);
        try {
          await deleteUser(u.username);
          message.success(`已删除账号 ${u.username}`);
          await load();
        } catch (e) {
          message.error(e instanceof Error ? e.message : String(e));
        } finally {
          setDeleteBusyUser(null);
        }
      },
    });
  };

  const handleCreate = async (): Promise<void> => {
    if (createBusyRef.current) return;
    const username = createForm.username.trim();
    const password = createForm.password;
    if (!username) {
      message.warning('请输入账号名');
      return;
    }
    if (!USERNAME_RULE.test(username)) {
      message.warning(`账号名需为${USERNAME_RULE_TEXT}`);
      return;
    }
    const pwdProblem = passwordProblem(username, password);
    if (pwdProblem) {
      message.warning(pwdProblem.startsWith('密码至少') ? `初始密码至少 6 位` : pwdProblem);
      return;
    }
    createBusyRef.current = true;
    setCreateBusy(true);
    try {
      await createUser({
        username,
        password,
        role: createForm.role,
        displayName: createForm.displayName.trim() || undefined,
      });
      message.success(`已创建账号 ${username}（${ROLE_LABELS[createForm.role]}）`);
      setCreateOpen(false);
      setCreateForm({ username: '', displayName: '', role: 'viewer', password: '' });
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      createBusyRef.current = false;
      setCreateBusy(false);
    }
  };

  const handleResetPassword = async (): Promise<void> => {
    if (!resetTarget || resetBusyRef.current) return;
    const pwdProblem = passwordProblem(resetTarget.username, resetPwd);
    if (pwdProblem) {
      message.warning(pwdProblem);
      return;
    }
    if (resetPwd !== resetPwd2) {
      message.warning('两次输入的密码不一致');
      return;
    }
    resetBusyRef.current = true;
    setResetBusy(true);
    try {
      await updateUser(resetTarget.username, { password: resetPwd });
      message.success(`已重置 ${resetTarget.username} 的密码`);
      setResetTarget(null);
      setResetPwd('');
      setResetPwd2('');
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      resetBusyRef.current = false;
      setResetBusy(false);
    }
  };

  return (
    <AdminProvider>
      <div className="lpl-admin-page">
        <AdminPageHeader
          title="账号与权限"
          meta={`共 ${formatInt(filtered.length)} / ${formatInt(users.length)} 个账号`}
          extra={
            <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
              新建账号
            </Button>
          }
        />

        {/* 筛选条 */}
        <AdminFilterBar>
          <Segmented
            size="small"
            aria-label="角色筛选"
            value={roleFilter}
            onChange={(v) => setRoleFilter(String(v))}
            options={[
              { label: '全部', value: '' },
              { label: ROLE_LABELS.admin, value: 'admin' },
              { label: ROLE_LABELS.operator, value: 'operator' },
              { label: ROLE_LABELS.viewer, value: 'viewer' },
            ]}
          />
          <Segmented
            size="small"
            aria-label="状态筛选"
            value={statusFilter}
            onChange={(v) => setStatusFilter(v as 'all' | 'active' | 'disabled')}
            options={[
              { label: '全部', value: 'all' },
              { label: '启用', value: 'active' },
              { label: '已停用', value: 'disabled' },
            ]}
          />
          <Input
            allowClear
            size="small"
            aria-label="搜索账号"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索账号 / 姓名备注"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ width: 196 }}
          />
        </AdminFilterBar>

        {/* 紧凑角色权限对照表（平铺分隔，无卡包卡） */}
        <section className="lpl-admin-section" aria-label="角色权限说明">
          <div className="lpl-admin-section-title">角色权限说明</div>
          <div style={{ display: 'grid', gridTemplateColumns: '112px 1fr 1.3fr 1.4fr', gap: 0, border: `1px solid ${color.hairline}`, borderRadius: radius.control, overflow: 'hidden', fontSize: adminFont.body }}>
            {['角色', '价格看板', '数据管理维护', '运营与安全'].map((h, i) => (
              <div
                key={h}
                style={{
                  padding: `5px ${space.sm}px`,
                  background: color.canvasSoft,
                  borderBottom: `1px solid ${color.hairline}`,
                  borderRight: i < 3 ? `1px solid ${color.hairline}` : undefined,
                  fontSize: adminFont.note,
                  fontWeight: 600,
                  color: color.mute,
                }}
              >
                {h}
              </div>
            ))}
            {ROLE_MATRIX.map((row, rIdx) => {
              const last = rIdx === ROLE_MATRIX.length - 1;
              const cellStyle = {
                padding: `5px ${space.sm}px`,
                borderBottom: last ? undefined : `1px solid ${color.hairline}`,
                color: color.body,
                background: color.canvas,
              };
              return (
                <div key={row.role} style={{ display: 'contents' }}>
                  <div style={{ ...cellStyle, borderRight: `1px solid ${color.hairline}`, fontWeight: 600, color: color.ink }}>
                    {ROLE_LABELS[row.role]}
                  </div>
                  <div style={{ ...cellStyle, borderRight: `1px solid ${color.hairline}` }}>{row.board}</div>
                  <div style={{ ...cellStyle, borderRight: `1px solid ${color.hairline}` }}>{row.data}</div>
                  <div style={cellStyle}>{row.ops}</div>
                </div>
              );
            })}
          </div>
        </section>

        <div className="lpl-admin-content-pad">
          {error && <Alert type="error" showIcon message={`账号列表读取失败：${error}`} style={{ marginBottom: space.md }} />}

          {selectedAccountObjs.length > 0 && (
            <div
              data-testid="users-batch-bar"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: space.sm,
                padding: `${space.xs + 2}px ${space.md}px`,
                marginBottom: space.sm,
                borderRadius: radius.control,
                background: selectSoft,
                border: `1px solid ${color.hairline}`,
                fontSize: adminFont.body,
              }}
            >
              <span className="tnum" style={{ color: selectSoftInk, fontWeight: 500 }}>
                已选 {formatInt(selectedAccountObjs.length)} 个账号
              </span>
              <Space size={space.xs} wrap>
                <Select
                  size="small"
                  value={batchRole}
                  disabled={batchBusy}
                  options={ROLE_OPTIONS}
                  onChange={setBatchRole}
                  style={{ width: 108 }}
                  aria-label="批量目标角色"
                />
                <Button size="small" loading={batchBusy} data-testid="users-batch-role-btn" onClick={() => runBatchUserAction('role')}>
                  批量改角色
                </Button>
                <Button size="small" loading={batchBusy} data-testid="users-batch-enable-btn" onClick={() => runBatchUserAction('enable')}>
                  批量启用
                </Button>
                <Button size="small" loading={batchBusy} data-testid="users-batch-disable-btn" onClick={() => runBatchUserAction('disable')}>
                  批量停用
                </Button>
                <Button size="small" danger loading={batchBusy} data-testid="users-batch-delete-btn" onClick={() => runBatchUserAction('delete')}>
                  批量删除
                </Button>
                <Button size="small" type="link" disabled={batchBusy} onClick={() => setSelectedUsernames([])}>
                  取消选择
                </Button>
              </Space>
            </div>
          )}

          <Table<UserAccount>
            className="lpl-admin-table"
            size="small"
            loading={loading}
            rowKey="username"
            dataSource={filtered}
            rowSelection={{
              selectedRowKeys: selectedUsernames,
              onChange: (keys) => setSelectedUsernames(keys.map(String)),
              getCheckboxProps: (u) => ({
                disabled: u.username === currentUser || isProtectedAdmin(u) || batchBusy,
              }),
            }}
            scroll={{ x: 'max-content' }}
            pagination={filtered.length > 30 ? { pageSize: 30, showSizeChanger: false } : false}
            locale={{ emptyText: '没有匹配的账号' }}
            columns={[
              {
                title: '账号',
                dataIndex: 'username',
                width: 160,
                render: (v: string) => (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontWeight: 500, color: color.ink }}>{v}</span>
                    {v === currentUser && (
                      <span style={{ fontSize: adminFont.note, padding: '0 6px', borderRadius: radius.pill, background: selectSoft, color: selectSoftInk }}>
                        当前
                      </span>
                    )}
                  </span>
                ),
              },
              {
                title: '姓名 / 备注',
                dataIndex: 'displayName',
                width: 180,
                ellipsis: true,
                render: (v: string, u: UserAccount) => (
                  <ReadOnlyEditCell
                    value={v ?? ''}
                    canEdit={!busyUsers.has(u.username)}
                    ariaLabel={`${u.username} 姓名 / 备注`}
                    placeholder="输入姓名或备注"
                    emptyText="—"
                    onChange={(next) => void handleDisplayNameChange(u, next)}
                  />
                ),
              },
              {
                title: '角色',
                dataIndex: 'role',
                width: 140,
                render: (v: AccessRole, u) => {
                  const isSelf = u.username === currentUser;
                  const lastAdmin = isProtectedAdmin(u);
                  const locked = isSelf || lastAdmin;
                  const reason = isSelf ? '不能修改当前登录账号的角色' : lastAdmin ? '至少保留一个启用中的管理员' : undefined;
                  return (
                    <Tooltip title={reason}>
                      <Select
                        size="small"
                        popupMatchSelectWidth={false}
                        value={v}
                        disabled={locked || busyUsers.has(u.username)}
                        options={ROLE_OPTIONS}
                        onChange={(next) => handleRoleChange(u, next)}
                        style={{ width: 112 }}
                        aria-label={`修改 ${u.username} 角色`}
                      />
                    </Tooltip>
                  );
                },
              },
              {
                title: '状态',
                dataIndex: 'disabled',
                width: 120,
                render: (disabled: boolean, u) => {
                  const isSelf = u.username === currentUser;
                  const lastAdmin = isProtectedAdmin(u);
                  const locked = isSelf || lastAdmin;
                  const reason = isSelf ? '不能停用当前登录账号' : lastAdmin ? '至少保留一个启用中的管理员' : undefined;
                  return (
                    <Tooltip title={reason}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <Switch
                          size="small"
                          checked={!disabled}
                          disabled={locked || busyUsers.has(u.username)}
                          onChange={(checked) => handleToggleDisabled(u, checked)}
                          aria-label={`切换 ${u.username} 启用状态`}
                        />
                        <StatusTag tone={disabled ? 'neutral' : 'ok'}>{disabled ? '已停用' : '启用'}</StatusTag>
                      </span>
                    </Tooltip>
                  );
                },
              },
              {
                title: '最近登录',
                dataIndex: 'lastLoginAt',
                width: 156,
                render: (v: string | null) => <span className="tnum" style={{ color: v ? color.body : color.mute }}>{formatTs(v, '从未登录')}</span>,
              },
              {
                title: '创建时间',
                dataIndex: 'createdAt',
                width: 148,
                render: (v: string) => <span className="tnum" style={{ color: color.mute }}>{v ? formatTs(v) : '—'}</span>,
              },
              {
                title: '操作',
                key: 'op',
                width: 148,
                render: (_: unknown, u) => {
                  const isSelf = u.username === currentUser;
                  const lastAdmin = isProtectedAdmin(u);
                  const lockDel = isSelf || lastAdmin;
                  const delTip = isSelf ? '不能删除当前登录账号' : lastAdmin ? '至少保留一个启用中的管理员' : undefined;
                  return (
                    <Space size={4}>
                      <Tooltip title={isSelf ? '请通过顶栏账号菜单修改本人密码' : undefined}>
                        <span>
                          <Button
                            size="small"
                            type="link"
                            icon={<KeyOutlined />}
                            disabled={isSelf}
                            style={{ padding: '0 4px', fontSize: adminFont.body }}
                            onClick={() => {
                              setResetTarget(u);
                              setResetPwd('');
                              setResetPwd2('');
                            }}
                          >
                            重置密码
                          </Button>
                        </span>
                      </Tooltip>
                      <Tooltip title={delTip}>
                        <span>
                          <Button
                            size="small"
                            type="text"
                            className="lpl-admin-quiet-danger"
                            disabled={lockDel || deleteBusyUser === u.username}
                            loading={deleteBusyUser === u.username}
                            icon={<DeleteOutlined />}
                            aria-label={`删除 ${u.username}`}
                            onClick={() => handleDelete(u)}
                          />
                        </span>
                      </Tooltip>
                    </Space>
                  );
                },
              },
            ]}
          />
        </div>
      </div>

      {/* 新建账号弹窗 */}
      <Modal
        title="新建账号"
        open={createOpen}
        onCancel={() => {
          if (!createBusy) setCreateOpen(false);
        }}
        onOk={() => void handleCreate()}
        okText="创建账号"
        cancelText="取消"
        cancelButtonProps={{ disabled: createBusy }}
        closable={!createBusy}
        maskClosable={!createBusy}
        confirmLoading={createBusy}
        width={420}
        destroyOnHidden
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.md, fontSize: adminFont.body }}>
          <div>
            <label htmlFor="users-create-username" style={{ display: 'block', fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>
              登录账号 *（{USERNAME_RULE_TEXT}）
            </label>
            <Input
              size="small"
              autoFocus
              id="users-create-username"
              value={createForm.username}
              onChange={(e) => setCreateForm((f) => ({ ...f, username: e.target.value }))}
              placeholder="如 zhangsan"
            />
          </div>
          <div>
            <label htmlFor="users-create-display-name" style={{ display: 'block', fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>
              姓名 / 备注（可选）
            </label>
            <Input
              size="small"
              id="users-create-display-name"
              value={createForm.displayName}
              onChange={(e) => setCreateForm((f) => ({ ...f, displayName: e.target.value }))}
              placeholder="如 张三 · 中东区 GTM"
            />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>角色 *</div>
            <Select
              size="small"
              popupMatchSelectWidth={false}
              style={{ width: '100%' }}
              aria-label="角色"
              value={createForm.role}
              onChange={(role) => setCreateForm((f) => ({ ...f, role }))}
              options={ROLE_OPTIONS}
            />
          </div>
          <div>
            <label htmlFor="users-create-password" style={{ display: 'block', fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>
              初始密码 *（至少 6 位）
            </label>
            <Input.Password
              size="small"
              id="users-create-password"
              value={createForm.password}
              onChange={(e) => setCreateForm((f) => ({ ...f, password: e.target.value }))}
              placeholder="输入初始密码"
              onPressEnter={() => void handleCreate()}
            />
          </div>
        </div>
      </Modal>

      {/* 重置密码弹窗 */}
      <Modal
        title={resetTarget ? `重置密码 · ${resetTarget.username}` : '重置密码'}
        open={resetTarget != null}
        onCancel={() => {
          if (!resetBusy) setResetTarget(null);
        }}
        onOk={() => void handleResetPassword()}
        okText="确认重置"
        cancelText="取消"
        cancelButtonProps={{ disabled: resetBusy }}
        closable={!resetBusy}
        maskClosable={!resetBusy}
        confirmLoading={resetBusy}
        width={400}
        destroyOnHidden
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.md, fontSize: adminFont.body }}>
          <div>
            <label htmlFor="users-reset-password" style={{ display: 'block', fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>
              新密码 *（至少 6 位）
            </label>
            <Input.Password
              size="small"
              autoFocus
              id="users-reset-password"
              value={resetPwd}
              onChange={(e) => setResetPwd(e.target.value)}
              placeholder="输入新密码"
            />
          </div>
          <div>
            <label htmlFor="users-reset-password2" style={{ display: 'block', fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>
              再次输入新密码 *
            </label>
            <Input.Password
              size="small"
              id="users-reset-password2"
              value={resetPwd2}
              onChange={(e) => setResetPwd2(e.target.value)}
              placeholder="再次输入确认"
              onPressEnter={() => void handleResetPassword()}
            />
          </div>
        </div>
      </Modal>
    </AdminProvider>
  );
}
