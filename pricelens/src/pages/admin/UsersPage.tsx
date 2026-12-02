// ============================================================
// 数据管理台 · 账号与权限（admin 专属）：
//  · 顶栏：角色筛选（全部/管理员/数据维护/业务访客）+ 状态筛选（全部/启用/已停用）+ 搜索 + 「+ 新建账号」。
//  · 紧凑角色权限对照卡（3 行说明三种角色边界，状态靠文字表达，无 emoji）。
//  · 账号表：账号、姓名/备注、角色切换、启用/停用开关、最近登录、操作（重置密码 / 删除）。
//  · 安全保护：当前登录账号与最后一个启用中的管理员自动禁止降权、停用或删除。
// ============================================================
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Input, Modal, Segmented, Select, Space, Switch, Table, Tooltip } from 'antd';
import { DeleteOutlined, KeyOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { createUser, deleteUser, listUsers, updateUser, type UserAccount } from '../../data/adminApi';
import { ROLE_LABELS, type AccessRole } from '../../access/role';
import { useAuthSession } from '../../auth/session';
import { color, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { AdminCard, AdminProvider, StatusTag, adminFont, formatInt } from './adminUi';

const ROLE_OPTIONS: { value: AccessRole; label: string }[] = [
  { value: 'admin', label: ROLE_LABELS.admin },
  { value: 'operator', label: ROLE_LABELS.operator },
  { value: 'viewer', label: ROLE_LABELS.viewer },
];

const ROLE_MATRIX: { role: AccessRole; board: string; data: string; ops: string }[] = [
  { role: 'admin', board: '看板浏览与导出', data: '全部 11 张表编辑与导入导出', ops: '账号权限管理 · 访问运营统计 · 备份恢复' },
  { role: 'operator', board: '看板浏览与导出', data: '日常维护与基础配置读写、模板导入导出', ops: '不可见（无账号、统计与备份恢复权限）' },
  { role: 'viewer', board: '看板浏览与报表导出', data: '无数据管理台入口（只读业务视图）', ops: '不可见' },
];

const formatTs = (ts: string | null): string => (ts ? ts.replace('T', ' ').slice(0, 19) : '从未登录');

export default function UsersPage() {
  const { message, modal } = App.useApp();
  const session = useAuthSession();
  const currentUser = session?.user ?? '';

  const [users, setUsers] = useState<UserAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyUser, setBusyUser] = useState<string | null>(null);

  // 筛选
  const [roleFilter, setRoleFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled'>('all');
  const [query, setQuery] = useState('');

  // 新建账号弹窗
  const [createOpen, setCreateOpen] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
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

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setUsers(await listUsers());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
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

  const handleRoleChange = async (u: UserAccount, nextRole: AccessRole): Promise<void> => {
    setBusyUser(u.username);
    try {
      await updateUser(u.username, { role: nextRole });
      message.success(`已将 ${u.username} 的角色更新为「${ROLE_LABELS[nextRole]}」`);
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyUser(null);
    }
  };

  const handleToggleDisabled = async (u: UserAccount, enabled: boolean): Promise<void> => {
    setBusyUser(u.username);
    try {
      await updateUser(u.username, { disabled: !enabled });
      message.success(enabled ? `已启用账号 ${u.username}` : `已停用账号 ${u.username}`);
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyUser(null);
    }
  };

  const handleDelete = (u: UserAccount): void => {
    modal.confirm({
      title: `删除账号「${u.username}」？`,
      content: <span style={{ fontSize: adminFont.body }}>删除后该账号立即无法登录，历史操作日志中的操作者记录仍保留。</span>,
      okText: '删除账号',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteUser(u.username);
          message.success(`已删除账号 ${u.username}`);
          await load();
        } catch (e) {
          message.error(e instanceof Error ? e.message : String(e));
        }
      },
    });
  };

  const handleCreate = async (): Promise<void> => {
    const username = createForm.username.trim();
    const password = createForm.password;
    if (!username) {
      message.warning('请输入账号名');
      return;
    }
    if (password.length < 6) {
      message.warning('初始密码至少 6 位');
      return;
    }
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
      setCreateBusy(false);
    }
  };

  const handleResetPassword = async (): Promise<void> => {
    if (!resetTarget) return;
    if (resetPwd.length < 6) {
      message.warning('新密码至少 6 位');
      return;
    }
    if (resetPwd !== resetPwd2) {
      message.warning('两次输入的密码不一致');
      return;
    }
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
      setResetBusy(false);
    }
  };

  return (
    <AdminProvider>
      <div style={{ display: 'flex', flexDirection: 'column', gap: space.base }}>
        {/* 紧凑角色权限说明卡 */}
        <AdminCard title="角色权限说明">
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
        </AdminCard>

        {/* 账号管理主卡 */}
        <AdminCard
          title="账号与权限"
          extra={
            <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
              新建账号
            </Button>
          }
        >
          {/* 筛选条 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: space.sm,
              flexWrap: 'wrap',
              paddingBottom: space.md,
              marginBottom: space.md,
              borderBottom: `1px solid ${color.hairline}`,
            }}
          >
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
            <span className="tnum" style={{ marginLeft: 'auto', fontSize: adminFont.note, color: color.mute }}>
              共 {formatInt(filtered.length)} / {formatInt(users.length)} 个账号
            </span>
          </div>

          {error && <Alert type="error" showIcon message={`账号列表读取失败：${error}`} style={{ marginBottom: space.md }} />}

          <Table<UserAccount>
            className="lpl-admin-table"
            size="small"
            loading={loading}
            rowKey="username"
            dataSource={filtered}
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
                width: 160,
                ellipsis: true,
                render: (v: string) => v || <span style={{ color: color.mute }}>—</span>,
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
                        value={v}
                        disabled={locked || busyUser === u.username}
                        options={ROLE_OPTIONS}
                        onChange={(next) => void handleRoleChange(u, next)}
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
                          disabled={locked || busyUser === u.username}
                          onChange={(checked) => void handleToggleDisabled(u, checked)}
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
                render: (v: string | null) => <span className="tnum" style={{ color: v ? color.body : color.mute }}>{formatTs(v)}</span>,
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
                      <Button
                        size="small"
                        type="link"
                        icon={<KeyOutlined />}
                        style={{ padding: '0 4px', fontSize: adminFont.body }}
                        onClick={() => {
                          setResetTarget(u);
                          setResetPwd('');
                          setResetPwd2('');
                        }}
                      >
                        重置密码
                      </Button>
                      <Tooltip title={delTip}>
                        <span>
                          <Button
                            size="small"
                            type="text"
                            danger
                            disabled={lockDel}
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
        </AdminCard>
      </div>

      {/* 新建账号弹窗 */}
      <Modal
        title="新建账号"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={() => void handleCreate()}
        okText="创建账号"
        cancelText="取消"
        confirmLoading={createBusy}
        width={420}
        destroyOnHidden
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.md, fontSize: adminFont.body }}>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>登录账号 *（字母 / 数字 / 下划线）</div>
            <Input
              size="small"
              autoFocus
              value={createForm.username}
              onChange={(e) => setCreateForm((f) => ({ ...f, username: e.target.value }))}
              placeholder="如 zhangsan"
            />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>姓名 / 备注（可选）</div>
            <Input
              size="small"
              value={createForm.displayName}
              onChange={(e) => setCreateForm((f) => ({ ...f, displayName: e.target.value }))}
              placeholder="如 张三 · 中东区 GTM"
            />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>角色 *</div>
            <Select
              size="small"
              style={{ width: '100%' }}
              value={createForm.role}
              onChange={(role) => setCreateForm((f) => ({ ...f, role }))}
              options={ROLE_OPTIONS}
            />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>初始密码 *（至少 6 位）</div>
            <Input.Password
              size="small"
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
        onCancel={() => setResetTarget(null)}
        onOk={() => void handleResetPassword()}
        okText="确认重置"
        cancelText="取消"
        confirmLoading={resetBusy}
        width={400}
        destroyOnHidden
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.md, fontSize: adminFont.body }}>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>新密码 *（至少 6 位）</div>
            <Input.Password
              size="small"
              autoFocus
              value={resetPwd}
              onChange={(e) => setResetPwd(e.target.value)}
              placeholder="输入新密码"
            />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>再次输入新密码 *</div>
            <Input.Password
              size="small"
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
