// ============================================================
// 登录门（2026-11-28 起；2026-12-01 B0 改为服务器账号 / 静态摘要账号两种模式）：
// 应用树的唯一入口门禁——未登录只渲染登录页，登录后才挂载数据与页面 Provider。
// 会话口径见 ./session.ts。服务器模式：启动 / 切回前台 / 每 5 分钟 GET /api/auth/me 复核，
// 401 即落回登录页；静态模式：24 小时到期，分钟级复查。
// 视觉 = 正式产品面（DESIGN.md：白卡、1px hairline、L5 投影、墨色主按钮、无渐变）；
// 局部决策见 .impeccable/surfaces/login-gate.md。
// ============================================================
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Divider, Form, Input, Spin } from 'antd';
import { BRAND_NAME, default as PriceAgentMark } from '../components/PriceAgentMark';
import { color, font, fontSize, radius, rangeRuler, shadow, space } from '../theme/tokens';
import { isDataToolOnly } from '../appSurface';
import { canAccessAdmin } from '../access/role';
import { hasUnsavedAdminChanges, isServiceMode } from '../data/serviceMode';
import { dataMeta } from '../data';
import { ensureServerPackLoaded } from '../data/bootstrap';
import { useLoadedPackScope } from '../data/packScope';
import { switchServerPackScope } from '../data/switchPackScope';
import {
  AUTH_RECHECK_MS,
  consumeAuthClearReason,
  currentSession,
  login,
  loginAsGuest,
  logout,
  recheckServerSession,
  useAuthSession,
  type AuthClearReason,
} from './session';

/** 静态模式到期复查间隔 */
const STATIC_RECHECK_MS = 60_000;

interface LoginFormValues {
  account: string;
  password: string;
}

function LoginForm({
  logoutNotice,
  preserveDraft = false,
  overlay = false,
}: {
  logoutNotice?: AuthClearReason | null;
  preserveDraft?: boolean;
  overlay?: boolean;
}) {
  const [error, setError] = useState<string | null>(() =>
    !preserveDraft && logoutNotice === 'session_expired' ? '登录会话已过期，请重新登录' : null,
  );
  const [busy, setBusy] = useState(false);
  const [guestBusy, setGuestBusy] = useState(false);
  const staticMode = !isServiceMode();
  const dataToolOnly = isDataToolOnly();
  useEffect(() => {
    document.title = `登录 · ${BRAND_NAME}`;
  }, []);
  useEffect(() => {
    if (!preserveDraft && logoutNotice === 'session_expired') {
      setError('登录会话已过期，请重新登录');
    }
  }, [logoutNotice, preserveDraft]);

  const finish = async (values: LoginFormValues): Promise<void> => {
    setBusy(true);
    setError(null);
    const r = await login(values.account, values.password);
    setBusy(false);
    if (!r.ok) setError(r.error);
  };

  const enterAsGuest = async (): Promise<void> => {
    setGuestBusy(true);
    setError(null);
    const r = await loginAsGuest();
    setGuestBusy(false);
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
        background: overlay ? 'transparent' : color.canvasSoft,
        fontFamily: font.family,
      }}
    >
      <section
        aria-labelledby="lpl-login-title"
        role={overlay ? 'dialog' : undefined}
        aria-modal={overlay ? true : undefined}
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
          {dataToolOnly ? '管理员登录后进入数据配置与处理工具' : '价格走势看板支持访客直接访问；数据管理需管理员登录'}
        </p>
        {preserveDraft && (
          <Alert
            type="warning"
            showIcon
            data-testid="login-draft-preserved-banner"
            message="会话已过期，重新登录后可继续保存当前未提交的修改"
            style={{ marginBottom: space.md }}
          />
        )}
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: space.md }} />}
        <Form<LoginFormValues> layout="vertical" requiredMark={false} onFinish={(v) => void finish(v)} autoComplete="on">
          <Form.Item label="账号" name="account" rules={[{ required: true, whitespace: true, message: '请输入账号' }]}>
            <Input autoFocus autoComplete="username" placeholder="请输入管理员账号" size="large" />
          </Form.Item>
          <Form.Item label="密码" name="password" rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password autoComplete="current-password" placeholder="请输入密码" size="large" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block size="large" loading={busy} disabled={guestBusy}>
            管理员登录
          </Button>
        </Form>
        {!dataToolOnly && !preserveDraft && (
          <>
            <Divider plain style={{ margin: `${space.md}px 0`, fontSize: fontSize.caption, color: color.mute }}>
              或
            </Divider>
            <Button
              type="default"
              block
              size="large"
              data-testid="login-guest-btn"
              loading={guestBusy}
              disabled={busy}
              onClick={() => void enterAsGuest()}
            >
              以访客身份直接访问
            </Button>
          </>
        )}
        <p data-testid="login-footnote" style={{ margin: `${space.md}px 0 0`, fontSize: fontSize.caption, lineHeight: '16px', color: color.mute }}>
          {staticMode
            ? '在线预览版仅提供只读访问；访客可直接浏览价格走势看板。'
            : dataToolOnly
              ? '数据配置与处理工具仅限管理员或数据维护账号登录。'
              : '访客可直接浏览看板（只读）；数据管理与发布需使用管理员账号登录。'}
        </p>
      </section>
    </main>
  );
}

/** 未登录 → 登录页；已登录 → children。会话失效（服务器 401 / 静态到期）自动落回登录页。 */
export default function LoginGate({ children }: { children: ReactNode }) {
  const session = useAuthSession();
  const loadedScope = useLoadedPackScope();
  const [, force] = useState(0);
  const [packSynced, setPackSynced] = useState(() => !isServiceMode() || dataMeta().source === 'server');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [retrySeq, setRetrySeq] = useState(0);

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
  const hadLiveMountRef = useRef(false);
  const wasLiveRef = useRef(false);
  const logoutNoticeRef = useRef<AuthClearReason | null>(null);

  if (live) {
    hadLiveMountRef.current = true;
    wasLiveRef.current = true;
    logoutNoticeRef.current = null;
  } else {
    const consumed = consumeAuthClearReason();
    if (consumed != null) {
      logoutNoticeRef.current = consumed;
    } else if (wasLiveRef.current) {
      logoutNoticeRef.current = session != null ? 'session_expired' : 'logout';
    }
    wasLiveRef.current = false;
    if (logoutNoticeRef.current !== 'session_expired') {
      hadLiveMountRef.current = false;
    }
  }

  const logoutNotice = logoutNoticeRef.current;
  const preserveUnsaved = !live && hadLiveMountRef.current && hasUnsavedAdminChanges();
  const viewerStuckOnDraft = live && isServiceMode() && !canAccessAdmin(session.role) && loadedScope === 'draft';

  useEffect(() => {
    if (!live || !isServiceMode()) {
      if (!preserveUnsaved) {
        setPackSynced(!isServiceMode());
      }
      setSyncError(null);
      return;
    }
    if (dataMeta().source === 'server' && !viewerStuckOnDraft) {
      setPackSynced(true);
      setSyncError(null);
      return;
    }
    let alive = true;
    setPackSynced(false);
    setSyncError(null);
    const task = viewerStuckOnDraft ? switchServerPackScope('published') : ensureServerPackLoaded();
    void task
      .then((ok) => {
        if (!alive || currentSession() == null) return;
        if (!ok && viewerStuckOnDraft) {
          setSyncError('无法切换回正式看板数据包，请重试或返回登录页。');
          return;
        }
        setPackSynced(true);
      })
      .catch(() => {
        if (!alive || currentSession() == null) return;
        if (viewerStuckOnDraft) {
          setSyncError('无法切换回正式看板数据包，请重试或返回登录页。');
          return;
        }
        setPackSynced(true);
      });
    return () => {
      alive = false;
    };
  }, [live, viewerStuckOnDraft, retrySeq]);

  if (!live && !preserveUnsaved) return <LoginForm logoutNotice={logoutNotice} />;
  if (live && isServiceMode() && (!packSynced || viewerStuckOnDraft)) {
    return (
      <main
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'column',
          gap: space.sm,
          padding: space.lg,
          boxSizing: 'border-box',
          background: color.canvasSoft,
          color: color.mute,
          fontFamily: font.family,
          fontSize: fontSize.bodySm,
        }}
      >
        {syncError ? (
          <section
            data-testid="login-sync-error"
            style={{
              width: 360,
              maxWidth: '100%',
              boxSizing: 'border-box',
              padding: space.lg,
              background: color.canvas,
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.modal,
              boxShadow: shadow.l2,
              display: 'flex',
              flexDirection: 'column',
              gap: space.md,
            }}
          >
            <Alert type="error" showIcon message="数据包同步失败" description={syncError} />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: space.sm }}>
              <Button onClick={() => void logout()}>返回登录</Button>
              <Button type="primary" onClick={() => setRetrySeq((n) => n + 1)}>
                重试
              </Button>
            </div>
          </section>
        ) : (
          <>
            <Spin />
            <span>正在同步服务器价格数据包…</span>
          </>
        )}
      </main>
    );
  }
  return (
    <>
      <div
        data-testid="login-gate-shell"
        aria-hidden={preserveUnsaved ? true : undefined}
        style={
          preserveUnsaved
            ? { height: '100%', pointerEvents: 'none', userSelect: 'none', opacity: 0.45 }
            : { height: '100%' }
        }
      >
        {children}
      </div>
      {preserveUnsaved && (
        <div
          data-testid="login-reauth-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 2000,
            background: rangeRuler.outside,
            overflowY: 'auto',
          }}
        >
          <LoginForm logoutNotice={logoutNotice} preserveDraft overlay />
        </div>
      )}
    </>
  );
}
