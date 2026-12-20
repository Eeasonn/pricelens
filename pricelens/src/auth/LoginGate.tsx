// ============================================================
// 登录门（2026-12-16 精简双门改版）：
// · 合并原 PRO 版与管理员登录，首页去除左右两翼差异说明卡片，收敛为居中「2/3 + 1/3」双门主视觉：
//   - 左侧 2/3「标准版」：纯白卡片，点击免密进入访客标准版（产品组单视图 + 按产品/按档位选品）；
//   - 右侧 1/3「管理员版」：曜石银芒卡片，点击弹出账号密码登录弹窗，登录后解锁全部视图与数据管理权限；
// · 数据工具独占 / 过期保留草稿重登覆盖态仍直出紧凑 360px 管理员认证卡；
// · 应用树唯一入口门禁，会话口径见 ./session.ts，局部决策见 .impeccable/surfaces/login-gate.md。
// ============================================================
import { Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Button, Form, Input, Modal, Spin } from 'antd';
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
} from './session';

/** 静态模式到期复查间隔 */
const STATIC_RECHECK_MS = 60_000;

interface LoginFormValues {
  account: string;
  password: string;
}

function isConfigRouteRequested(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('p') === 'config';
  } catch {
    return false;
  }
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
  const [error, setError] = useState<string | null>(() =>
    !preserveDraft && logoutNotice === 'session_expired' ? '登录会话已过期，请重新登录' : null,
  );
  const [busy, setBusy] = useState(false);
  const [guestBusy, setGuestBusy] = useState(false);
  const rawUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const proGlowId = `lpl-pro-glow-${rawUid}`;
  const proRayId = `lpl-pro-ray-${rawUid}`;
  const mountedRef = useRef(true);
  const staticMode = !isServiceMode();
  const dataToolOnly = isDataToolOnly();
  const dashboardOnly = isDashboardOnly();
  const adminOnlyMode = dataToolOnly || preserveDraft;
  const [adminModalOpen, setAdminModalOpen] = useState<boolean>(
    () => !adminOnlyMode && (logoutNotice === 'session_expired' || (!dashboardOnly && isConfigRouteRequested())),
  );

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
      if (!adminOnlyMode) setAdminModalOpen(true);
    }
  }, [logoutNotice, preserveDraft, adminOnlyMode]);

  useEffect(() => {
    if (!adminModalOpen) return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape' && !busy) {
        setAdminModalOpen(false);
        setError(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [adminModalOpen, busy]);

  const finish = async (values: LoginFormValues): Promise<void> => {
    if (preserveDraft && draftOwner && values.account.trim() !== draftOwner) {
      setError('请使用创建这份草稿的原账号登录');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await login(values.account, values.password);
      if (!mountedRef.current) return;
      if (!r.ok) {
        setError(r.error);
        if (!adminOnlyMode) setAdminModalOpen(true);
        return;
      }
      if (preserveDraft && !canAccessAdmin(r.session.role)) {
        setError('当前账号无数据管理权限，请使用管理员账号重新验证');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const enterStandardGuest = async (): Promise<void> => {
    setGuestBusy(true);
    setError(null);
    try {
      const r = await loginAsGuest('normal');
      if (!mountedRef.current) return;
      if (!r.ok) setError(r.error);
    } finally {
      if (mountedRef.current) setGuestBusy(false);
    }
  };

  const openAdminModal = (): void => {
    setError(null);
    setAdminModalOpen(true);
  };

  const closeAdminModal = (): void => {
    if (busy) return;
    setAdminModalOpen(false);
    setError(null);
  };

  const footnoteText = staticMode
    ? '在线预览版仅提供只读访问；标准版可免密直接浏览价格走势看板。'
    : dataToolOnly
      ? '数据配置与处理工具仅限管理员或数据维护账号登录。'
      : dashboardOnly
        ? '当前为只读看板模式；标准版可免密浏览，管理员版登录后解锁全部视图。'
        : '标准版可免密浏览看板（只读）；管理员版登录后解锁全部视图与数据管理。';

  const adminDoorDesc = staticMode
    ? '全量分析视图（只读），需账号登录。'
    : dashboardOnly
      ? '全量分析视图，需账号登录。'
      : '全量分析视图与数据管理，需账号登录。';

  const adminModalSubtitle = staticMode
    ? '在线预览版登录后解锁全量分析视图（只读）'
    : dashboardOnly
      ? '登录后解锁品牌组、价格摆位与合并单图等全部视图'
      : '登录后解锁品牌组、价格摆位、合并单图与数据管理权限';

  const adminFormBody = (
    <Form<LoginFormValues> layout="vertical" requiredMark={false} onFinish={(v) => void finish(v)} autoComplete="on">
      <Form.Item
        label="账号"
        name="account"
        rules={[{ required: true, whitespace: true, message: '请输入账号' }]}
        style={{ marginBottom: space.sm }}
      >
        <Input autoFocus={adminOnlyMode || adminModalOpen} autoComplete="username" placeholder={dashboardOnly ? '请输入账号' : '请输入管理员账号'} size="large" />
      </Form.Item>
      <Form.Item
        label="密码"
        name="password"
        rules={[{ required: true, message: '请输入密码' }]}
        style={{ marginBottom: space.md }}
      >
        <Input.Password autoComplete="current-password" placeholder="请输入密码" size="large" />
      </Form.Item>
      <Button type="primary" htmlType="submit" block size="large" loading={busy} disabled={guestBusy}>
        {dashboardOnly ? '账号登录' : adminOnlyMode ? '管理员登录' : '登录管理员版'}
      </Button>
    </Form>
  );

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
          {error && <Alert type="error" showIcon message={error} style={{ marginBottom: space.md }} />}
          {adminFormBody}
          {onDiscard && <Button type="text" block disabled={busy} onClick={onDiscard}>放弃本页草稿</Button>}
          <p data-testid="login-footnote" style={{ margin: `${space.md}px 0 0`, fontSize: fontSize.caption, lineHeight: '16px', color: color.mute }}>
            {footnoteText}
          </p>
        </section>
      </main>
    );
  }

  // 居中「2/3 标准版 × 1/3 管理员版」精简双门主视觉 + 点击管理员版弹出登录 Modal
  return (
    <main className="lpl-login-stage" style={{ background: overlay ? 'transparent' : undefined }}>
      <section
        aria-labelledby="lpl-login-title"
        data-testid="login-card"
        className="lpl-login-wrap"
      >
        {/* 顶部极简品牌识别 */}
        <header style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 6 }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
            <PriceAgentMark size={28} />
            <h1
              id="lpl-login-title"
              style={{ margin: 0, fontSize: fontSize.displaySm, fontWeight: 600, lineHeight: '28px', color: color.ink }}
            >
              {BRAND_NAME}
            </h1>
          </div>
          <p style={{ margin: 0, fontSize: 12.5, lineHeight: '19px', color: color.mute }}>
            选择版本进入价格走势看板
          </p>
        </header>

        {error && !adminModalOpen && (
          <div style={{ width: 420, maxWidth: '100%' }}>
            <Alert type="error" showIcon message={error} />
          </div>
        )}

        {/* 双门主视觉：左侧 2/3 标准版 | 右侧 1/3 管理员版（点击弹窗登录） */}
        <div className="lpl-login-doors" data-testid="login-guest-row">
          <button
            type="button"
            className="lpl-login-door lpl-login-door-std"
            data-testid="login-guest-btn"
            aria-label="进入标准版"
            aria-busy={guestBusy || undefined}
            disabled={busy || guestBusy}
            onClick={() => void enterStandardGuest()}
          >
            <div className="lpl-login-door-visual" aria-hidden="true">
              <svg width="100%" height="96" viewBox="0 0 460 96" fill="none" preserveAspectRatio="xMidYMid meet">
                <rect x="12" y="6" width="436" height="84" rx="8" fill="#ffffff" stroke="#e4e4e7" />
                <circle cx="28" cy="21" r="3" fill="#cf0a2c" />
                <rect x="37" y="18.5" width="66" height="5" rx="2.5" fill="#171717" fillOpacity="0.22" />
                <rect x="372" y="16" width="62" height="10" rx="5" fill="#f1f2f5" />
                <line x1="24" y1="38" x2="436" y2="38" stroke="#171717" strokeOpacity="0.06" strokeDasharray="3 4" />
                <line x1="24" y1="56" x2="436" y2="56" stroke="#171717" strokeOpacity="0.06" strokeDasharray="3 4" />
                <line x1="24" y1="74" x2="436" y2="74" stroke="#171717" strokeOpacity="0.09" />
                <path d="M32 46 L112 46 L192 52 L272 50 L352 58 L426 56" stroke="#171717" strokeOpacity="0.20" strokeWidth="1.4" strokeLinecap="round" />
                <path d="M32 64 L112 62 L192 54 L272 52 L352 43 L426 39" stroke="#cf0a2c" strokeWidth="2.1" strokeLinecap="round" />
                <circle cx="426" cy="39" r="3.2" fill="#cf0a2c" />
              </svg>
            </div>
            <div style={{ position: 'relative', zIndex: 2, display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 17, fontWeight: 600, letterSpacing: '-0.015em', color: color.ink }}>标准版</span>
                <span style={{ fontSize: 11, lineHeight: '18px', padding: '0 8px', borderRadius: 999, background: '#f1f2f5', color: color.body, fontWeight: 500 }}>
                  免密访问
                </span>
              </div>
              <p style={{ margin: 0, fontSize: 12.5, lineHeight: '19px', color: color.mute }}>
                聚焦「产品组」视图，支持按产品与按档位选品，开箱即看。
              </p>
            </div>
            <span className="lpl-login-door-cta">
              {guestBusy ? '进入中…' : '进入标准版 →'}
            </span>
          </button>

          <button
            type="button"
            className="lpl-login-door lpl-login-door-pro"
            data-testid="login-admin-door"
            aria-label="进入管理员版（需登录）"
            aria-haspopup="dialog"
            disabled={busy || guestBusy}
            onClick={openAdminModal}
          >
            <span className="lpl-guest-pro-bg" aria-hidden="true">
              <svg className="lpl-guest-pro-rays" viewBox="0 0 260 300" preserveAspectRatio="none">
                <defs>
                  <radialGradient id={proGlowId} cx="88%" cy="10%" r="74%">
                    <stop offset="0%" stopColor="#9cc7ff" stopOpacity="0.44" />
                    <stop offset="45%" stopColor="#3b82f6" stopOpacity="0.13" />
                    <stop offset="100%" stopColor="#14171c" stopOpacity="0" />
                  </radialGradient>
                  <linearGradient id={proRayId} x1="88%" y1="10%" x2="8%" y2="95%">
                    <stop offset="0%" stopColor="#e0eeff" stopOpacity="0.48" />
                    <stop offset="60%" stopColor="#7ab3ff" stopOpacity="0.10" />
                    <stop offset="100%" stopColor="#7ab3ff" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <rect width="260" height="300" fill={`url(#${proGlowId})`} />
                <g stroke={`url(#${proRayId})`} strokeWidth="0.7" strokeLinecap="round">
                  <line x1="238" y1="14" x2="10" y2="264" />
                  <line x1="238" y1="14" x2="82" y2="300" />
                  <line x1="238" y1="14" x2="156" y2="300" />
                  <line x1="238" y1="14" x2="226" y2="300" />
                  <line x1="238" y1="14" x2="0" y2="152" />
                  <line x1="238" y1="14" x2="0" y2="68" />
                  <line x1="238" y1="14" x2="96" y2="0" />
                  <line x1="238" y1="14" x2="180" y2="0" />
                  <line x1="238" y1="14" x2="260" y2="108" />
                </g>
                <path
                  d="M238 6 L239.1 12.9 L246 14 L239.1 15.1 L238 22 L236.9 15.1 L230 14 L236.9 12.9 Z"
                  fill="#e8f2ff"
                  fillOpacity="0.74"
                />
                <circle cx="184" cy="72" r="1.15" fill="#ffffff" fillOpacity="0.48" />
                <circle cx="122" cy="176" r="0.95" fill="#bfd9ff" fillOpacity="0.42" />
                <circle cx="66" cy="112" r="0.9" fill="#ffffff" fillOpacity="0.32" />
              </svg>
            </span>

            <div className="lpl-login-door-visual" aria-hidden="true">
              <svg width="100%" height="96" viewBox="0 0 216 96" fill="none" preserveAspectRatio="xMidYMid meet">
                <rect x="8" y="8" width="96" height="36" rx="5" fill="#ffffff" fillOpacity="0.06" stroke="#93c5fd" strokeOpacity="0.28" />
                <path d="M16 34 L42 28 L68 20 L96 16" stroke="#f43f5e" strokeWidth="1.5" strokeLinecap="round" />
                <path d="M16 22 L42 25 L68 29 L96 31" stroke="#93c5fd" strokeOpacity="0.7" strokeWidth="1.1" strokeLinecap="round" />
                <rect x="112" y="8" width="96" height="36" rx="5" fill="#ffffff" fillOpacity="0.06" stroke="#93c5fd" strokeOpacity="0.40" />
                <rect x="120" y="14" width="22" height="8" rx="2.5" fill="#f43f5e" fillOpacity="0.40" />
                <rect x="148" y="18" width="22" height="8" rx="2.5" fill="#60a5fa" fillOpacity="0.40" />
                <rect x="176" y="24" width="22" height="8" rx="2.5" fill="#ffffff" fillOpacity="0.22" />
                <rect x="8" y="52" width="96" height="36" rx="5" fill="#ffffff" fillOpacity="0.05" stroke="#ffffff" strokeOpacity="0.16" />
                <rect x="16" y="59" width="22" height="22" rx="3" fill="#ffffff" fillOpacity="0.07" />
                <rect x="44" y="59" width="22" height="22" rx="3" fill="#ffffff" fillOpacity="0.07" />
                <rect x="72" y="59" width="22" height="22" rx="3" fill="#ffffff" fillOpacity="0.07" />
                <rect x="112" y="52" width="96" height="36" rx="5" fill="#ffffff" fillOpacity="0.05" stroke="#ffffff" strokeOpacity="0.16" />
                <rect x="120" y="60" width="80" height="5.5" rx="2.5" fill="#60a5fa" fillOpacity="0.32" />
                <rect x="120" y="70" width="80" height="5.5" rx="2.5" fill="#ffffff" fillOpacity="0.12" />
              </svg>
            </div>

            <div style={{ position: 'relative', zIndex: 2, display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ fontSize: 16.5, fontWeight: 600, letterSpacing: '-0.015em', color: '#f8fafc', display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
                  <svg className="lpl-guest-pro-star" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M8 1.4L9.45 6.55L14.6 8L9.45 9.45L8 14.6L6.55 9.45L1.4 8L6.55 6.55L8 1.4Z"
                      fill="#DCEAFF"
                      stroke="#FFFFFF"
                      strokeWidth="0.4"
                    />
                  </svg>
                  管理员版
                </span>
                <span style={{ fontSize: 11, lineHeight: '18px', padding: '0 7px', borderRadius: 999, background: 'rgba(59, 130, 246, 0.22)', color: '#cfe3ff', border: '1px solid rgba(147, 197, 253, 0.24)', fontWeight: 500, whiteSpace: 'nowrap' }}>
                  需登录
                </span>
              </div>
              <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'rgba(226, 236, 255, 0.76)' }}>
                {adminDoorDesc}
              </p>
            </div>

            <span className="lpl-login-door-cta">
              ✦ 管理员登录 →
            </span>
          </button>
        </div>

        <p
          data-testid="login-footnote"
          style={{ margin: 0, fontSize: fontSize.caption, lineHeight: '16px', color: color.mute, textAlign: 'center' }}
        >
          {footnoteText}
        </p>
      </section>

      {adminModalOpen && (
        <Modal
          open
          onCancel={closeAdminModal}
          footer={null}
          width={380}
          centered
          destroyOnHidden
          zIndex={2300}
          title={null}
          styles={{
            mask: {
              backgroundColor: 'rgba(15, 23, 42, 0.42)',
              backdropFilter: 'blur(2px)',
            },
            content: {
              background: color.canvas,
              padding: `${space.lg}px ${space.lg}px ${space.lg}px`,
              borderRadius: radius.modal,
              boxShadow: shadow.l5,
            },
          }}
        >
          <div data-testid="login-admin-panel">
            <div style={{ display: 'flex', alignItems: 'center', gap: space.sm, marginBottom: space.xs }}>
              <PriceAgentMark size={24} />
              <h2 style={{ margin: 0, fontSize: 17, fontWeight: 600, lineHeight: '24px', color: color.ink }}>
                {dashboardOnly ? '账号登录' : '管理员版登录'}
              </h2>
            </div>
            <p style={{ margin: `0 0 ${space.md}px`, fontSize: fontSize.caption, lineHeight: '18px', color: color.mute }}>
              {adminModalSubtitle}
            </p>
            {error && <Alert type="error" showIcon message={error} style={{ marginBottom: space.md }} />}
            {adminFormBody}
          </div>
        </Modal>
      )}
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
  const ownerRef = useRef<string | null>(null);
  const [draftGeneration, setDraftGeneration] = useState(0);
  const logoutNoticeRef = useRef<AuthClearReason | null>(null);

  const otherAccount = live && ownerRef.current != null && ownerRef.current !== session.user;
  if (live) {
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
