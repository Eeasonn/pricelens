import { useRef, useState } from 'react';
import { LockOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { AccountLogin, prepareLogin } from '../surfaces/AccountEntry';

export { AccountLogin };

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
        onMouseEnter={prepareLogin}
        onFocus={prepareLogin}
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
