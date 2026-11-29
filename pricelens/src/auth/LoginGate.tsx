// ============================================================
// 登录门（2026-11-28 Eason）：应用树的唯一入口门禁——未登录只渲染登录页，登录后才挂载
// 数据与页面 Provider（未登录时不取数、不建图）。会话口径见 ./session.ts：
// localStorage（浏览器级，2026-11-29 审计修复 P2-33）+ 24 小时；页面开着时切回前台 / 每分钟复查一次，
// 到期即落回登录页。
// 视觉 = 正式产品面（DESIGN.md：白卡、1px hairline、L5 投影、墨色主按钮、无渐变）；
// 局部决策见 .impeccable/surfaces/login-gate.md。
// ============================================================
import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Button, Form, Input } from 'antd';
import { BRAND_NAME, default as PriceAgentMark } from '../components/PriceAgentMark';
import { color, font, fontSize, radius, shadow, space } from '../theme/tokens';
import { isSignedIn, startAuthSession, verifyCredentials } from './session';

/** 到期复查间隔：分钟级足够（到期本身由时间戳判定，不是靠轮询计时） */
const RECHECK_MS = 60_000;

interface LoginFormValues {
  account: string;
  password: string;
}

function LoginForm({ onSignedIn }: { onSignedIn: () => void }) {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    document.title = `登录 · ${BRAND_NAME}`;
  }, []);

  const finish = (values: LoginFormValues): void => {
    if (verifyCredentials(values.account, values.password)) {
      startAuthSession();
      onSignedIn();
      return;
    }
    setError('账号或密码不正确');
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
          登录后进入价格情报与量价分析工作台
        </p>
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: space.md }} />}
        <Form<LoginFormValues> layout="vertical" requiredMark={false} onFinish={finish} autoComplete="on">
          <Form.Item label="账号" name="account" rules={[{ required: true, whitespace: true, message: '请输入账号' }]}>
            <Input autoFocus autoComplete="username" placeholder="请输入账号" size="large" />
          </Form.Item>
          <Form.Item label="密码" name="password" rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password autoComplete="current-password" placeholder="请输入密码" size="large" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block size="large">
            登录
          </Button>
        </Form>
        <p style={{ margin: `${space.md}px 0 0`, fontSize: fontSize.caption, lineHeight: '16px', color: color.mute }}>
          浏览器未关闭时，登录后 24 小时内无需重新登录。
        </p>
      </section>
    </main>
  );
}

/** 未登录 → 登录页；已登录 → children。会话到期（页面仍开着）自动落回登录页，children 卸载。
 *  登录成功后 children 首次挂载，页面标题由 AppBody 按当前页接管。 */
export default function LoginGate({ children }: { children: ReactNode }) {
  const [signedIn, setSignedIn] = useState<boolean>(isSignedIn);
  useEffect(() => {
    const recheck = (): void => setSignedIn(isSignedIn());
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') recheck();
    };
    const timer = window.setInterval(recheck, RECHECK_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  if (!signedIn) return <LoginForm onSignedIn={() => setSignedIn(true)} />;
  return <>{children}</>;
}
