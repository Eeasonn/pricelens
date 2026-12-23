// PriceAgent 单入口。免密进入只读看板，管理账号按需登录。
// 数据工具和过期草稿直接要求身份验证，业务树仍由会话与数据包状态控制。
import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Button, Spin } from 'antd';
import { ArrowRightOutlined } from '@ant-design/icons';
import AdminLoginButton, { AccountLogin } from './AccountLogin';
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
  loginAsGuest,
  logout,
  readAuthSession,
  recheckServerSession,
  stripAdminUrlParamsForViewer,
  useAuthSession,
  type AuthClearReason,
} from './session';

/** 静态模式到期复查间隔 */
const STATIC_RECHECK_MS = 60_000;

function isAdminRouteRequested(): boolean {
  if (typeof window === 'undefined' || isDashboardOnly()) return false;
  const page = new URLSearchParams(window.location.search).get('p');
  return page === 'config' || (page === 'ops' && isServiceMode());
}

function LoginForm({
  logoutNotice,
  preserveDraft = false,
  preserveDraftMessage,
  draftOwner,
  onDiscard,
  overlay = false,
}: {
  logoutNotice?: AuthClearReason | null;
  preserveDraft?: boolean;
  preserveDraftMessage?: string;
  draftOwner?: string | null;
  onDiscard?: () => void;
  overlay?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [guestBusy, setGuestBusy] = useState(false);
  const dataToolOnly = isDataToolOnly();
  const adminOnlyMode = dataToolOnly || preserveDraft;
  const expired = !preserveDraft && logoutNotice === 'session_expired';

  useEffect(() => {
    document.title = adminOnlyMode ? `登录 · ${BRAND_NAME}` : BRAND_NAME;
  }, [adminOnlyMode]);

  const enterDashboard = async (): Promise<void> => {
    if (guestBusy) return;
    setGuestBusy(true);
    setError(null);
    try {
      const result = await loginAsGuest();
      if (!result.ok) setError(result.error);
    } finally {
      setGuestBusy(false);
    }
  };

  // 数据处理工具独占或未保存草稿会话过期重登覆盖层：直接展示紧凑管理员认证卡
  if (adminOnlyMode) {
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
              : '请重新验证管理员账号以继续保存修改'}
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
          <AccountLogin expired={expired} draftOwner={draftOwner} onDiscard={onDiscard} />
        </section>
      </main>
    );
  }

  return (
    <main className="lpl-login-stage">
      <section aria-labelledby="lpl-login-title" data-testid="login-card" className="lpl-login-wrap">
        <h1 id="lpl-login-title" style={{ fontSize: fontSize.wordmark }}>
          <PriceAgentMark size={40} />
          {BRAND_NAME}
        </h1>
        <p data-testid="login-footnote">
          {isServiceMode() ? '对比产品走势，查看品牌价格摆位' : '价格走势看板仅提供只读访问'}
        </p>
        <Button
          type="primary"
          size="large"
          block
          data-testid="login-guest-btn"
          loading={guestBusy}
          onClick={() => void enterDashboard()}
        >
          进入 {BRAND_NAME}
          {!guestBusy && <ArrowRightOutlined />}
        </Button>
        {error && <Alert type="error" showIcon message={error} style={{ marginTop: space.md }} />}
      </section>
      <AdminLoginButton
        testId="login-admin-door"
        disabled={guestBusy}
        defaultOpen={logoutNotice !== 'logout' && isAdminRouteRequested()}
        expired={expired}
      />
    </main>
  );
}

// 会话失效时后台页面也会收到角色变化。先暂停整棵业务树，避免 Config 切到无权限页、
// Ops 切回看板并卸载编辑器。仅保留 React 内存状态，不缓存身份或放宽请求鉴权。
function DraftContent({ pause, children }: { pause: Promise<void> | null; children: ReactNode }) {
  if (pause) throw pause;
  return <>{children}</>;
}

function DraftBoundary({ locked, children }: { locked: boolean; children: ReactNode }) {
  const hold = useMemo(() => {
    if (!locked) return null;
    let resume: () => void;
    const pause = new Promise<void>((resolve) => { resume = resolve; });
    return { pause, resume: () => resume() };
  }, [locked]);
  useEffect(() => hold?.resume, [hold]);
  return (
    <Suspense fallback={null}>
      <DraftContent pause={hold?.pause ?? null}>{children}</DraftContent>
    </Suspense>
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
        if (import.meta.env.VITE_PAGES_RUNTIME === '1') void loginAsGuest();
        else force((n) => n + 1);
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
  const wasGuestRef = useRef(false);
  const hadAdminLiveRef = useRef(false);
  const crossTabProtectedRef = useRef(false);
  const ownerRef = useRef<string | null>(null);
  const [draftGeneration, setDraftGeneration] = useState(0);
  const logoutNoticeRef = useRef<AuthClearReason | null>(null);

  const otherAccount = live && ownerRef.current != null && ownerRef.current !== session.user;
  if (live) {
    wasGuestRef.current = Boolean(session.guest);
    if (canAccessAdmin(session.role) && !(otherAccount && hadAdminLiveRef.current && hasUnsavedAdminChanges())) {
      ownerRef.current = session.user;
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
      // 另一页切换到访客或不同账号时，当前草稿只让原账号恢复。
      crossTabProtectedRef.current = true;
    } else {
      hadLiveMountRef.current = true;
      wasLiveRef.current = true;
      hadAdminLiveRef.current = false;
      ownerRef.current = null;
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

  // 访客会话过期后仍走公开入口，不要求访客填写管理员凭据。
  const logoutNotice = wasGuestRef.current ? null : logoutNoticeRef.current;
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
  const discardDraft = (): void => {
    if (!window.confirm('放弃本页未保存的修改？此操作无法撤销。')) return;
    ownerRef.current = null;
    hadLiveMountRef.current = false;
    hadAdminLiveRef.current = false;
    wasLiveRef.current = false;
    crossTabProtectedRef.current = false;
    logoutNoticeRef.current = null;
    setDraftGeneration((n) => n + 1);
  };
  const preserveDraftMessage = otherAccount && canAccessAdmin(session.role)
    ? '另一标签页已切换账号。请使用原账号登录，继续编辑本页草稿。'
    : crossTabPreserve
      ? '另一标签页已退出或切换为访客。请使用原账号登录，继续编辑本页草稿。'
      : '会话已过期，重新登录后可继续保存当前未提交的修改';
  return (
    <>
      <div
        data-testid="login-gate-shell"
        aria-hidden={preserveUnsaved ? true : undefined}
        style={
          preserveUnsaved
            ? { height: '100%', pointerEvents: 'none', userSelect: 'none', visibility: 'hidden' }
            : { height: '100%' }
        }
      >
        <DraftBoundary key={draftGeneration} locked={preserveUnsaved}>{children}</DraftBoundary>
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
            <LoginForm
              logoutNotice={logoutNotice}
              preserveDraft
              preserveDraftMessage={preserveDraftMessage}
              draftOwner={ownerRef.current}
              onDiscard={discardDraft}
              overlay
            />
          </div>,
          document.body,
        )}
    </>
  );
}
