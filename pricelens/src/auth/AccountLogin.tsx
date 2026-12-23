import { useRef, useState } from 'react';
import { LockOutlined } from '@ant-design/icons';
import { Alert, Button, Form, Input, Modal, type InputRef } from 'antd';
import { canAccessAdmin } from '../access/role';
import { color, fontSize, space } from '../theme/tokens';
import { login } from './session';

interface LoginFormValues {
  account: string;
  password: string;
}

interface AccountLoginProps {
  expired?: boolean;
  draftOwner?: string | null;
  onDiscard?: () => void;
  onClose?: () => void;
}

/** 入口和看板共用登录框。数据工具、受保护草稿直接嵌入同一表单。 */
export function AccountLogin({ expired, draftOwner, onDiscard, onClose }: AccountLoginProps) {
  const [error, setError] = useState<string | null>(expired ? '登录会话已过期，请重新登录' : null);
  const accountRef = useRef<InputRef>(null);
  const passwordRef = useRef<InputRef>(null);
  const [busy, setBusy] = useState(false);

  const finish = async (values: LoginFormValues): Promise<void> => {
    if (busy) return;
    if (draftOwner && values.account.trim() !== draftOwner) {
      setError('请使用创建这份草稿的原账号登录');
      accountRef.current?.focus({ cursor: 'all' });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await login(values.account, values.password);
      if (!result.ok) {
        setError(result.error);
        // 不禁用正在编辑的控件，避免焦点滑出对话框导致 Escape 无法取消。
        passwordRef.current?.focus({ cursor: 'all' });
      } else if (onDiscard && !canAccessAdmin(result.session.role)) {
        setError('当前账号无数据管理权限，请使用管理员账号重新验证');
      } else {
        onClose?.();
      }
    } finally {
      setBusy(false);
    }
  };

  const fields = (
    <>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: space.md }} />}
      <Form<LoginFormValues> name="account-login" className="lpl-account-login" layout="vertical" requiredMark={false} onFinish={(v) => void finish(v)} autoComplete="on">
        <Form.Item
          label="账号"
          name="account"
          rules={[{ required: true, whitespace: true, message: '请输入账号' }]}
          style={{ marginBottom: space.sm }}
        >
          <Input ref={accountRef} readOnly={busy} autoFocus={!onClose} autoComplete="username" placeholder="请输入账号" size="large" />
        </Form.Item>
        <Form.Item
          label="密码"
          name="password"
          rules={[{ required: true, message: '请输入密码' }]}
          style={{ marginBottom: space.md }}
        >
          <Input.Password ref={passwordRef} readOnly={busy} autoComplete="current-password" placeholder="请输入密码" size="large" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block size="large" loading={busy}>
          {onClose ? '登录' : '管理员登录'}
        </Button>
      </Form>
      {onDiscard && <Button type="text" block disabled={busy} onClick={onDiscard}>放弃本页草稿</Button>}
    </>
  );
  if (!onClose) return fields;
  return (
    <Modal
      open
      title="管理员登录"
      afterOpenChange={(visible) => {
        if (visible) accountRef.current?.focus();
      }}
      onCancel={onClose}
      keyboard={!busy}
      maskClosable={!busy}
      closable={!busy}
      footer={null}
      width={380}
      centered
      zIndex={2300}
    >
      <div data-testid="login-admin-panel">
        {import.meta.env.VITE_PAGES_RUNTIME === '1' && (
          <p style={{ margin: 0, marginBottom: space.md, color: color.body, fontSize: fontSize.bodySm }}>
            登录后可使用完整看板，仅查看已发布数据。
          </p>
        )}
        {fields}
      </div>
    </Modal>
  );
}

export default function AdminLoginButton({
  testId,
  disabled,
  defaultOpen,
  expired,
}: {
  testId: string;
  disabled?: boolean;
  defaultOpen?: boolean;
  expired?: boolean;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(Boolean(defaultOpen || expired));
  const [showExpiry, setShowExpiry] = useState(expired);
  return (
    <>
      <Button
        ref={triggerRef}
        type="text"
        className="lpl-admin-login"
        size="small"
        icon={<LockOutlined aria-hidden />}
        aria-haspopup="dialog"
        data-testid={testId}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        管理员登录
      </Button>
      {open && (
        <AccountLogin
          expired={showExpiry}
          onClose={() => {
            setOpen(false);
            setShowExpiry(false);
            triggerRef.current?.focus();
          }}
        />
      )}
    </>
  );
}
