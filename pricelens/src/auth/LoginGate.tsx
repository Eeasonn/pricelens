// ============================================================
// 登录门（2026-11-28 起；2026-12-01 B0 改为服务器账号 / 静态摘要账号两种模式）：
// 应用树的唯一入口门禁——未登录只渲染登录页，登录后才挂载数据与页面 Provider。
// 会话口径见 ./session.ts。服务器模式：启动 / 切回前台 / 每 5 分钟 GET /api/auth/me 复核，
// 401 即落回登录页；静态模式：24 小时到期，分钟级复查。
// 视觉 = 正式产品面（DESIGN.md：白卡、1px hairline、L5 投影、墨色主按钮、无渐变）；
// 局部决策见 .impeccable/surfaces/login-gate.md。
// ============================================================
import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Button, Form, Input, Spin } from 'antd';
import { BRAND_NAME, default as PriceAgentMark } from '../components/PriceAgentMark';
import { color, font, fontSize, radius, shadow, space } from '../theme/tokens';
import { isServiceMode } from '../data/serviceMode';
import { dataMeta } from '../data';
import { ensureServerPackLoaded } from '../data/bootstrap';
import { AUTH_RECHECK_MS, changeOwnPassword, currentSession, login, logout, recheckServerSession, useAuthSession } from './session';

/** 静态模式到期复查间隔 */
const STATIC_RECHECK_MS = 60_000;

interface LoginFormValues {
  account: string;
  password: string;
}

interface ForcePwdValues {
  oldPassword: string;
  newPassword: string;
  confirmPassword: string;
}

function ForcePasswordChangeCard({ username }: { username: string }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = `首次登录修改密码 · ${BRAND_NAME}`;
  }, []);

  const submit = async (values: ForcePwdValues): Promise<void> => {
    if (values.newPassword !== values.confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }
    setBusy(true);
    setError(null);
    const r = await changeOwnPassword(values.oldPassword, values.newPassword);
    setBusy(false);
    if (!r.ok) setError(r.error);
  };

  return (
    <main
      style={{
        minHeight: '100vh',
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: space.lg,
        background: color.canvasSoft,
        fontFamily: font.family,
      }}
    >
      <section
        aria-labelledby="lpl-force-pwd-title"
        data-testid="force-password-card"
        style={{
          width: 380,
          maxWidth: '100%',
          boxSizing: 'border-box',
          padding: `${space.xl}px ${space.xl}px ${space.lg}px`,
          background: color.canvas,
          border: `1px solid ${color.hairline}`,
          borderRadius: radius.modal,
          boxShadow: shadow.l5,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: space.sm }}>
          <PriceAgentMark size={28} />
          <h1
            id="lpl-force-pwd-title"
            style={{ margin: 0, fontSize: fontSize.displaySm, fontWeight: 600, lineHeight: '28px', color: color.ink }}
          >
            {BRAND_NAME}
          </h1>
        </div>
        <p style={{ margin: `${space.xs}px 0 ${space.lg}px`, fontSize: fontSize.bodySm, lineHeight: '20px', color: color.body }}>
          账号 <b>{username}</b> 首次登录须设置新密码后方可访问数据
        </p>
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: space.md }} />}
        <Form<ForcePwdValues> layout="vertical" requiredMark={false} onFinish={(v) => void submit(v)}>
          <Form.Item label="当前密码" name="oldPassword" rules={[{ required: true, message: '请输入当前密码' }]}>
            <Input.Password autoFocus autoComplete="current-password" placeholder="请输入初始或当前密码" size="large" />
          </Form.Item>
          <Form.Item
            label="新密码（至少 6 位）"
            name="newPassword"
            rules={[
              { required: true, message: '请输入新密码' },
              { min: 6, message: '新密码长度不能少于 6 位' },
            ]}
          >
            <Input.Password autoComplete="new-password" placeholder="至少 6 位" size="large" />
          </Form.Item>
          <Form.Item label="确认新密码" name="confirmPassword" rules={[{ required: true, message: '请再次输入新密码' }]}>
            <Input.Password autoComplete="new-password" placeholder="请再次输入新密码" size="large" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block size="large" loading={busy}>
            保存新密码并进入
          </Button>
        </Form>
        <div style={{ marginTop: space.md, display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            onClick={() => void logout()}
            style={{ border: 'none', background: 'transparent', color: color.mute, fontSize: fontSize.caption, cursor: 'pointer', padding: 0 }}
          >
            切换其他账号
          </button>
        </div>
      </section>
    </main>
  );
}

function LoginForm() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const staticMode = !isServiceMode();
  useEffect(() => {
    document.title = `登录 · ${BRAND_NAME}`;
  }, []);

  const finish = async (values: LoginFormValues): Promise<void> => {
    setBusy(true);
    setError(null);
    const r = await login(values.account, values.password);
    setBusy(false);
    if (!r.ok) setError(r.error);
  };

  return (
    <main
      style={{
        minHeight: '100vh',
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: space.lg,
        background: color.canvasSoft,
        fontFamily: font.family,
      }}
    >
      <section
        aria-labelledby="lpl-login-title"
        data-testid="login-card"
        style={{
          width: 360,
          maxWidth: '100%',
          boxSizing: 'border-box',
          padding: `${space.xl}px ${space.xl}px ${space.lg}px`,
          background: color.canvas,
          border: `1px solid ${color.hairline}`,
          borderRadius: radius.modal,
          boxShadow: shadow.l5,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: space.sm }}>
          <PriceAgentMark size={28} />
          <h1
            id="lpl-login-title"
            style={{ margin: 0, fontSize: fontSize.displaySm, fontWeight: 600, lineHeight: '28px', color: color.ink }}
          >
            {BRAND_NAME}
          </h1>
        </div>
        <p style={{ margin: `${space.xs}px 0 ${space.lg}px`, fontSize: fontSize.bodySm, lineHeight: '20px', color: color.mute }}>
          登录后进入价格情报工作台
        </p>
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: space.md }} />}
        <Form<LoginFormValues> layout="vertical" requiredMark={false} onFinish={(v) => void finish(v)} autoComplete="on">
          <Form.Item label="账号" name="account" rules={[{ required: true, whitespace: true, message: '请输入账号' }]}>
            <Input autoFocus autoComplete="username" placeholder="请输入账号" size="large" />
          </Form.Item>
          <Form.Item label="密码" name="password" rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password autoComplete="current-password" placeholder="请输入密码" size="large" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block size="large" loading={busy}>
            登录
          </Button>
        </Form>
        <p data-testid="login-footnote" style={{ margin: `${space.md}px 0 0`, fontSize: fontSize.caption, lineHeight: '16px', color: color.mute }}>
          {staticMode
            ? '静态版只是界面门禁，不是安全边界；静态版一律只读，编辑数据请使用服务器版。'
            : '账号由服务器管理；退出或会话失效后需重新登录。'}
        </p>
      </section>
    </main>
  );
}

/** 未登录 → 登录页；已登录 → children。会话失效（服务器 401 / 静态到期）自动落回登录页。 */
export default function LoginGate({ children }: { children: ReactNode }) {
  const session = useAuthSession();
  const [, force] = useState(0);
  const [packSynced, setPackSynced] = useState(() => !isServiceMode() || dataMeta().source === 'server');

  useEffect(() => {
    const server = isServiceMode();
    const recheck = (): void => {
      if (server) void recheckServerSession();
      else if (!currentSession()) force((n) => n + 1);
      else force((n) => n + 1);
    };
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') recheck();
    };
    if (server) void recheckServerSession(); // 启动复核：缓存的 {user, role} 可能已在服务端失效
    const timer = window.setInterval(recheck, server ? AUTH_RECHECK_MS : STATIC_RECHECK_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // 每次渲染按当前时刻重判（静态会话到期由定时 force 触发重渲染）
  const live = session != null && currentSession() != null;
  const mustChange = live && isServiceMode() && session?.mustChangePassword === true;

  useEffect(() => {
    if (!live || mustChange || !isServiceMode() || dataMeta().source === 'server') {
      setPackSynced(!isServiceMode() || dataMeta().source === 'server');
      return;
    }
    let alive = true;
    setPackSynced(false);
    void ensureServerPackLoaded().finally(() => {
      if (alive && currentSession() != null) setPackSynced(true);
    });
    return () => {
      alive = false;
    };
  }, [live, mustChange]);

  if (!live) return <LoginForm />;
  if (mustChange) return <ForcePasswordChangeCard username={session.user} />;
  if (isServiceMode() && !packSynced) {
    return (
      <main
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'column',
          gap: space.sm,
          background: color.canvasSoft,
          color: color.mute,
          fontFamily: font.family,
          fontSize: fontSize.bodySm,
        }}
      >
        <Spin />
        <span>正在同步服务器价格数据包…</span>
      </main>
    );
  }
  return <>{children}</>;
}
