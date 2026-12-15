// ============================================================
// 登录门（2026-11-28 起；2026-12-01 B0 改为服务器账号 / 静态摘要账号两种模式）：
// 应用树的唯一入口门禁——未登录只渲染登录页，登录后才挂载数据与页面 Provider。
// 会话口径见 ./session.ts。服务器模式：启动 / 切回前台 / 每 5 分钟 GET /api/auth/me 复核，
// 401 即落回登录页；静态模式：24 小时到期，分钟级复查。
// 视觉 = 正式产品面（DESIGN.md：白卡、1px hairline、L5 投影、墨色主按钮、无渐变）；
// 局部决策见 .impeccable/surfaces/login-gate.md。
// ============================================================
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Button, Divider, Form, Input, Spin } from 'antd';
import { BRAND_NAME, default as PriceAgentMark } from '../components/PriceAgentMark';
import { color, font, fontSize, radius, rangeRuler, shadow, space } from '../theme/tokens';
import { isDashboardOnly, isDataToolOnly } from '../appSurface';
import { canAccessAdmin } from '../access/role';
import { hasUnsavedAdminChanges, isServiceMode } from '../data/serviceMode';
import { dataMeta } from '../data';
import { ensureServerPackLoaded } from '../data/bootstrap';
import { useLoadedPackScope } from '../data/packScope';
import { switchServerPackScope } from '../data/switchPackScope';
import {
  consumeAuthClearReason,
  currentSession,
  login,
  loginAsGuest,
  logout,
  readAuthSession,
  recheckServerSession,
  stripAdminUrlParamsForViewer,
  useAuthSession,
  type AuthClearReason,
  type GuestTier,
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
  preserveDraftMessage,
  overlay = false,
}: {
  logoutNotice?: AuthClearReason | null;
  preserveDraft?: boolean;
  preserveDraftMessage?: string;
  overlay?: boolean;
}) {
  const [error, setError] = useState<string | null>(() =>
    !preserveDraft && logoutNotice === 'session_expired' ? '登录会话已过期，请重新登录' : null,
  );
  const [busy, setBusy] = useState(false);
  const [guestBusyTier, setGuestBusyTier] = useState<GuestTier | null>(null);
  const guestBusy = guestBusyTier !== null;
  const rawUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const proGlowId = `lpl-pro-glow-${rawUid}`;
  const proRayId = `lpl-pro-ray-${rawUid}`;
  const mountedRef = useRef(true);
  const staticMode = !isServiceMode();
  const dataToolOnly = isDataToolOnly();
  const dashboardOnly = isDashboardOnly();
  useEffect(() => {
    mountedRef.current = true;
    document.title = `登录 · ${BRAND_NAME}`;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (!preserveDraft && logoutNotice === 'session_expired') {
      setError('登录会话已过期，请重新登录');
    }
  }, [logoutNotice, preserveDraft]);

  const finish = async (values: LoginFormValues): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const r = await login(values.account, values.password);
      if (!mountedRef.current) return;
      if (!r.ok) {
        setError(r.error);
        return;
      }
      if (preserveDraft && !canAccessAdmin(r.session.role)) {
        setError('当前账号无数据管理权限，请使用管理员账号重新验证');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const enterAsGuest = async (tier: GuestTier = 'normal'): Promise<void> => {
    setGuestBusyTier(tier);
    setError(null);
    try {
      const r = await loginAsGuest(tier);
      if (!mountedRef.current) return;
      if (!r.ok) setError(r.error);
    } finally {
      if (mountedRef.current) setGuestBusyTier(null);
    }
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
          {dataToolOnly
            ? '管理员登录后进入数据配置与处理工具'
            : dashboardOnly
              ? '价格走势看板支持账号登录或访客直接访问'
              : '价格走势看板支持访客直接访问；数据管理需管理员登录'}
        </p>
        {preserveDraft && (
          <Alert
            type="warning"
            showIcon
            data-testid="login-draft-preserved-banner"
            message={preserveDraftMessage ?? '会话已过期，重新登录后可继续保存当前未提交的修改'}
            style={{ marginBottom: space.md }}
          />
        )}
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: space.md }} />}
        <Form<LoginFormValues> layout="vertical" requiredMark={false} onFinish={(v) => void finish(v)} autoComplete="on">
          <Form.Item label="账号" name="account" rules={[{ required: true, whitespace: true, message: '请输入账号' }]}>
            <Input autoFocus autoComplete="username" placeholder={dashboardOnly ? '请输入账号' : '请输入管理员账号'} size="large" />
          </Form.Item>
          <Form.Item label="密码" name="password" rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password autoComplete="current-password" placeholder="请输入密码" size="large" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block size="large" loading={busy} disabled={guestBusy}>
            {dashboardOnly ? '账号登录' : '管理员登录'}
          </Button>
        </Form>
        {!dataToolOnly && !preserveDraft && (
          <>
            <Divider plain style={{ margin: `${space.md}px 0`, fontSize: fontSize.caption, color: color.mute }}>
              或
            </Divider>
            <div className="lpl-guest-split-row" data-testid="login-guest-row">
              <Button
                type="default"
                size="large"
                data-testid="login-guest-btn"
                loading={guestBusyTier === 'normal'}
                disabled={busy || guestBusyTier === 'pro'}
                onClick={() => void enterAsGuest('normal')}
                style={{ width: '100%' }}
              >
                以访客身份访问
              </Button>
              <button
                type="button"
                className="lpl-guest-pro-btn"
                data-testid="login-guest-pro-btn"
                aria-label="以访客身份访问 Pro 版"
                aria-busy={guestBusyTier === 'pro' || undefined}
                title="访客 Pro 版：完整选品器与四大分析视图"
                disabled={busy || guestBusy}
                onClick={() => void enterAsGuest('pro')}
              >
                <span className="lpl-guest-pro-bg" aria-hidden="true">
                  <svg className="lpl-guest-pro-rays" viewBox="0 0 100 40" preserveAspectRatio="none">
                    <defs>
                      <radialGradient id={proGlowId} cx="82%" cy="20%" r="75%">
                        <stop offset="0%" stopColor="#9cc7ff" stopOpacity="0.52" />
                        <stop offset="45%" stopColor="#3b82f6" stopOpacity="0.14" />
                        <stop offset="100%" stopColor="#14171c" stopOpacity="0" />
                      </radialGradient>
                      <linearGradient id={proRayId} x1="82%" y1="20%" x2="0%" y2="100%">
                        <stop offset="0%" stopColor="#e0eeff" stopOpacity="0.62" />
                        <stop offset="55%" stopColor="#7ab3ff" stopOpacity="0.16" />
                        <stop offset="100%" stopColor="#7ab3ff" stopOpacity="0" />
                      </linearGradient>
                    </defs>
                    <rect width="100" height="40" fill={`url(#${proGlowId})`} />
                    <g stroke={`url(#${proRayId})`} strokeWidth="0.55" strokeLinecap="round">
                      <line x1="82" y1="8" x2="4" y2="38" />
                      <line x1="82" y1="8" x2="18" y2="40" />
                      <line x1="82" y1="8" x2="34" y2="40" />
                      <line x1="82" y1="8" x2="50" y2="40" />
                      <line x1="82" y1="8" x2="66" y2="40" />
                      <line x1="82" y1="8" x2="80" y2="40" />
                      <line x1="82" y1="8" x2="96" y2="39" />
                      <line x1="82" y1="8" x2="0" y2="24" />
                      <line x1="82" y1="8" x2="0" y2="11" />
                      <line x1="82" y1="8" x2="12" y2="0" />
                      <line x1="82" y1="8" x2="38" y2="0" />
                      <line x1="82" y1="8" x2="62" y2="0" />
                      <line x1="82" y1="8" x2="100" y2="18" />
                    </g>
                    <path
                      d="M82 3.2 L82.7 7.3 L86.8 8 L82.7 8.7 L82 12.8 L81.3 8.7 L77.2 8 L81.3 7.3 Z"
                      fill="#e8f2ff"
                      fillOpacity="0.72"
                    />
                    <circle cx="63" cy="14" r="0.75" fill="#ffffff" fillOpacity="0.55" />
                    <circle cx="46" cy="28" r="0.6" fill="#bfd9ff" fillOpacity="0.45" />
                    <circle cx="24" cy="17" r="0.65" fill="#ffffff" fillOpacity="0.35" />
                    <circle cx="71" cy="29" r="0.55" fill="#dceaff" fillOpacity="0.45" />
                    <circle cx="91" cy="24" r="0.6" fill="#ffffff" fillOpacity="0.4" />
                  </svg>
                </span>
                <span className="lpl-guest-pro-label">
                  <svg className="lpl-guest-pro-star" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M8 1.4L9.45 6.55L14.6 8L9.45 9.45L8 14.6L6.55 9.45L1.4 8L6.55 6.55L8 1.4Z"
                      fill="#DCEAFF"
                      stroke="#FFFFFF"
                      strokeWidth="0.4"
                    />
                  </svg>
                  <span>{guestBusyTier === 'pro' ? '进入中…' : 'Pro 版'}</span>
                </span>
              </button>
            </div>
          </>
        )}
        <p data-testid="login-footnote" style={{ margin: `${space.md}px 0 0`, fontSize: fontSize.caption, lineHeight: '16px', color: color.mute }}>
          {staticMode
            ? '在线预览版仅提供只读访问；访客可直接浏览价格走势看板。'
            : dataToolOnly
              ? '数据配置与处理工具仅限管理员或数据维护账号登录。'
              : dashboardOnly
                ? '当前为只读看板模式；访客可直接浏览价格走势看板。'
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
    if (isServiceMode()) {
      const s = currentSession();
      if (s && s.mode === 'server' && !s.guest) {
        void recheckServerSession(); // 启动复核：周期 /api/auth/me 轮询与切回前台复核统一由 session.ts 看门狗承担
      }
    }
    const checkLocalTtl = (): void => {
      if (readAuthSession() != null && currentSession() == null) {
        force((n) => n + 1);
      }
    };
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') checkLocalTtl();
    };
    const timer = window.setInterval(checkLocalTtl, STATIC_RECHECK_MS);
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
  const hadAdminLiveRef = useRef(false);
  const crossTabProtectedRef = useRef(false);
  const logoutNoticeRef = useRef<AuthClearReason | null>(null);

  if (live) {
    if (canAccessAdmin(session.role)) {
      hadLiveMountRef.current = true;
      wasLiveRef.current = true;
      hadAdminLiveRef.current = true;
      crossTabProtectedRef.current = false;
      logoutNoticeRef.current = null;
    } else if (
      (hadAdminLiveRef.current || crossTabProtectedRef.current)
      && hadLiveMountRef.current
      && hasUnsavedAdminChanges()
    ) {
      // 跨标签页降级为 viewer 时，若本页存在未保存的管理台修改，冻结保护后台组件树不卸载
      crossTabProtectedRef.current = true;
    } else {
      hadLiveMountRef.current = true;
      wasLiveRef.current = true;
      hadAdminLiveRef.current = false;
      crossTabProtectedRef.current = false;
      logoutNoticeRef.current = null;
    }
  } else {
    const consumed = consumeAuthClearReason();
    if (consumed != null) {
      logoutNoticeRef.current = consumed;
      crossTabProtectedRef.current = false;
      if (consumed !== 'session_expired') {
        hadLiveMountRef.current = false;
        hadAdminLiveRef.current = false;
      }
    } else if (wasLiveRef.current) {
      if (session != null) {
        // 本页静态会话 TTL 到期
        logoutNoticeRef.current = 'session_expired';
      } else {
        // 另一标签页经 storage 事件清除了会话
        logoutNoticeRef.current = 'logout';
        if (hadLiveMountRef.current && hasUnsavedAdminChanges()) {
          crossTabProtectedRef.current = true;
        } else {
          hadLiveMountRef.current = false;
          hadAdminLiveRef.current = false;
        }
      }
    } else if (!crossTabProtectedRef.current && logoutNoticeRef.current !== 'session_expired') {
      hadLiveMountRef.current = false;
      hadAdminLiveRef.current = false;
    }
    wasLiveRef.current = false;
  }

  const logoutNotice = logoutNoticeRef.current;
  const crossTabPreserve = crossTabProtectedRef.current && hadLiveMountRef.current && hasUnsavedAdminChanges();
  const expiredPreserve = !live && !crossTabPreserve && hadLiveMountRef.current && hasUnsavedAdminChanges();
  const preserveUnsaved = crossTabPreserve || expiredPreserve;
  const viewerStuckOnDraft =
    live
    && !preserveUnsaved
    && isServiceMode()
    && !canAccessAdmin(session.role)
    && loadedScope === 'draft';

  // viewer 会话挂载时（且非保护跨标签页管理台草稿）在提交布局阶段剥离管理台参数，禁止渲染期间同步派发 PopStateEvent
  useLayoutEffect(() => {
    if (live && !preserveUnsaved && session && !canAccessAdmin(session.role)) {
      stripAdminUrlParamsForViewer();
    }
  }, [live, preserveUnsaved, session]);

  useEffect(() => {
    if (preserveUnsaved) {
      setSyncError(null);
      return;
    }
    if (!live || !isServiceMode()) {
      setPackSynced(!isServiceMode());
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
  }, [live, preserveUnsaved, viewerStuckOnDraft, retrySeq]);

  if (!live && !preserveUnsaved) return <LoginForm logoutNotice={logoutNotice} />;
  if (live && !preserveUnsaved && isServiceMode() && (!packSynced || viewerStuckOnDraft)) {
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
  const preserveDraftMessage = crossTabPreserve
    ? '另一标签页已退出或切换为访客；为保护当前未保存修改，请重新验证管理员账号'
    : '会话已过期，重新登录后可继续保存当前未提交的修改';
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
      {preserveUnsaved &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            data-testid="login-reauth-overlay"
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 2200,
              background: rangeRuler.outside,
              overflowY: 'auto',
            }}
          >
            <LoginForm logoutNotice={logoutNotice} preserveDraft preserveDraftMessage={preserveDraftMessage} overlay />
          </div>,
          document.body,
        )}
    </>
  );
}
