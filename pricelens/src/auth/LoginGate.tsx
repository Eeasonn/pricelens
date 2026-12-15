// ============================================================
// 登录门（2026-12-15 L3-C 访客主视觉改版）：
// · 访客双门主视觉：左「纯白标准版」、右「曜石银芒 PRO 版」，宽屏左右两翼呈现详卡对照
//   （标准版聚焦产品组单视图与按产品直选；PRO 版重点介绍品牌组/价格摆位/合并单图等分析视图拓展及按档位选品）；
// · 管理员登录收纳于底部折叠区（数据工具独占 / 过期保留草稿重登覆盖态 / ?p=config 直达时默认展开）；
// · 应用树唯一入口门禁，会话口径见 ./session.ts，局部决策见 .impeccable/surfaces/login-gate.md。
// ============================================================
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Button, Form, Input, Spin } from 'antd';
import { DownOutlined } from '@ant-design/icons';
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
  const [focusTier, setFocusTier] = useState<GuestTier | 'idle'>('idle');
  const guestBusy = guestBusyTier !== null;
  const rawUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const proGlowId = `lpl-pro-glow-${rawUid}`;
  const proRayId = `lpl-pro-ray-${rawUid}`;
  const mountedRef = useRef(true);
  const staticMode = !isServiceMode();
  const dataToolOnly = isDataToolOnly();
  const dashboardOnly = isDashboardOnly();
  const adminOnlyMode = dataToolOnly || preserveDraft;
  const [adminOpen, setAdminOpen] = useState<boolean>(
    () => adminOnlyMode || logoutNotice === 'session_expired' || isConfigRouteRequested(),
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
      setAdminOpen(true);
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
        setAdminOpen(true);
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

  const footnoteText = staticMode
    ? '在线预览版仅提供只读访问；访客可直接浏览价格走势看板。'
    : dataToolOnly
      ? '数据配置与处理工具仅限管理员或数据维护账号登录。'
      : dashboardOnly
        ? '当前为只读看板模式；访客可直接浏览价格走势看板。'
        : '访客可直接浏览看板（只读）；数据管理与发布需使用管理员账号登录。';

  const adminFormBody = (
    <Form<LoginFormValues> layout="vertical" requiredMark={false} onFinish={(v) => void finish(v)} autoComplete="on">
      <Form.Item
        label="账号"
        name="account"
        rules={[{ required: true, whitespace: true, message: '请输入账号' }]}
        style={{ marginBottom: space.sm }}
      >
        <Input autoFocus={adminOnlyMode || adminOpen} autoComplete="username" placeholder={dashboardOnly ? '请输入账号' : '请输入管理员账号'} size={adminOnlyMode ? 'large' : 'middle'} />
      </Form.Item>
      <Form.Item
        label="密码"
        name="password"
        rules={[{ required: true, message: '请输入密码' }]}
        style={{ marginBottom: space.md }}
      >
        <Input.Password autoComplete="current-password" placeholder="请输入密码" size={adminOnlyMode ? 'large' : 'middle'} />
      </Form.Item>
      <Button type="primary" htmlType="submit" block size={adminOnlyMode ? 'large' : 'middle'} loading={busy} disabled={guestBusy}>
        {dashboardOnly ? '账号登录' : '管理员登录'}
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
          <p data-testid="login-footnote" style={{ margin: `${space.md}px 0 0`, fontSize: fontSize.caption, lineHeight: '16px', color: color.mute }}>
            {footnoteText}
          </p>
        </section>
      </main>
    );
  }

  // 主视觉 L3-C：居中「纯白标准版 × 曜石银芒 PRO 版」双门 + 宽屏两翼视图详卡 + 底部折叠管理员登录
  return (
    <main className="lpl-login-stage" style={{ background: overlay ? 'transparent' : undefined }}>
      <section
        aria-labelledby="lpl-login-title"
        data-testid="login-card"
        className="lpl-login-wrap"
        data-focus={focusTier}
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
            选择访客版本即刻进入价格走势看板，悬停卡片可查看两版分析视图差异
          </p>
        </header>

        {error && !adminOpen && (
          <div style={{ width: 420, maxWidth: '100%' }}>
            <Alert type="error" showIcon message={error} />
          </div>
        )}

        {/* 三列宽屏舞台：左翼标准版详卡 | 中央双门主视觉 | 右翼 PRO 版视图拓展详卡 */}
        <div className="lpl-login-arena">
          {/* 左翼：标准版能力详卡 */}
          <aside className="lpl-login-flank lpl-login-flank-left" data-testid="login-flank-standard" aria-label="标准版视图说明">
            <div className="lpl-login-flank-card is-std">
              <span style={{ fontSize: 11.5, fontWeight: 600, color: color.ink }}>① 聚焦「产品组」单视图</span>
              <p style={{ margin: 0, fontSize: 11.5, lineHeight: '17px', color: color.mute }}>
                固定呈现我司与竞品的价格走势曲线，隐藏视图切换条，专注单组日常跟踪。
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                <span className="lpl-login-flank-tag">折后价 / RRP</span>
                <span className="lpl-login-flank-tag">促销带</span>
                <span className="lpl-login-flank-tag">周环比</span>
              </div>
            </div>
            <div className="lpl-login-flank-card is-std">
              <span style={{ fontSize: 11.5, fontWeight: 600, color: color.ink }}>② 按产品直选产品组</span>
              <p style={{ margin: 0, fontSize: 11.5, lineHeight: '17px', color: color.mute }}>
                品牌 → 系列 → 型号 → 配置四栏逐级勾选，直达目标型号对比，零多余切换。
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                <span className="lpl-login-flank-tag">按产品级联</span>
                <span className="lpl-login-flank-tag">多配置胶囊</span>
              </div>
            </div>
            <div className="lpl-login-flank-card is-std">
              <span style={{ fontSize: 11.5, fontWeight: 600, color: color.ink }}>③ 分页签价格明细</span>
              <p style={{ margin: 0, fontSize: 11.5, lineHeight: '17px', color: color.mute }}>
                按产品组独立查看折后价、价差、促销权益与商品链接，适合快速查价。
              </p>
            </div>
          </aside>

          {/* 中央双门：纯白标准版 × 曜石银芒 PRO 版 */}
          <div className="lpl-login-doors" data-testid="login-guest-row">
            <button
              type="button"
              className="lpl-login-door lpl-login-door-std"
              data-testid="login-guest-btn"
              aria-label="以访客身份进入标准版"
              aria-busy={guestBusyTier === 'normal' || undefined}
              disabled={busy || guestBusy}
              onMouseEnter={() => setFocusTier('normal')}
              onFocus={() => setFocusTier('normal')}
              onMouseLeave={() => setFocusTier('idle')}
              onBlur={() => setFocusTier('idle')}
              onClick={() => void enterAsGuest('normal')}
            >
              <div className="lpl-login-door-visual" aria-hidden="true">
                <svg width="260" height="92" viewBox="0 0 260 92" fill="none">
                  <rect x="10" y="6" width="240" height="80" rx="8" fill="#ffffff" stroke="#e4e4e7" />
                  <circle cx="24" cy="20" r="2.8" fill="#cf0a2c" />
                  <rect x="32" y="17.5" width="52" height="5" rx="2.5" fill="#171717" fillOpacity="0.22" />
                  <line x1="20" y1="36" x2="240" y2="36" stroke="#171717" strokeOpacity="0.06" strokeDasharray="2 3" />
                  <line x1="20" y1="54" x2="240" y2="54" stroke="#171717" strokeOpacity="0.06" strokeDasharray="2 3" />
                  <line x1="20" y1="72" x2="240" y2="72" stroke="#171717" strokeOpacity="0.09" />
                  <path d="M26 44 L78 44 L130 51 L182 51 L232 56" stroke="#171717" strokeOpacity="0.22" strokeWidth="1.3" strokeLinecap="round" />
                  <path d="M26 60 L78 60 L130 48 L182 48 L232 40" stroke="#cf0a2c" strokeWidth="2" strokeLinecap="round" />
                  <circle cx="232" cy="40" r="2.8" fill="#cf0a2c" />
                </svg>
              </div>
              <div style={{ position: 'relative', zIndex: 2, display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 16.5, fontWeight: 600, letterSpacing: '-0.015em', color: color.ink }}>标准版</span>
                  <span style={{ fontSize: 11, lineHeight: '18px', padding: '0 8px', borderRadius: 999, background: '#f1f2f5', color: color.body, fontWeight: 500 }}>
                    日常看价
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: color.mute }}>
                  聚焦「产品组」单视图，开箱即看、零视图切换负担。
                </p>
              </div>
              <span className="lpl-login-door-cta">
                {guestBusyTier === 'normal' ? '进入中…' : '进入标准版 →'}
              </span>
            </button>

            <button
              type="button"
              className="lpl-login-door lpl-login-door-pro"
              data-testid="login-guest-pro-btn"
              aria-label="以访客身份进入 PRO 版"
              aria-busy={guestBusyTier === 'pro' || undefined}
              disabled={busy || guestBusy}
              onMouseEnter={() => setFocusTier('pro')}
              onFocus={() => setFocusTier('pro')}
              onMouseLeave={() => setFocusTier('idle')}
              onBlur={() => setFocusTier('idle')}
              onClick={() => void enterAsGuest('pro')}
            >
              <span className="lpl-guest-pro-bg" aria-hidden="true">
                <svg className="lpl-guest-pro-rays" viewBox="0 0 340 300" preserveAspectRatio="none">
                  <defs>
                    <radialGradient id={proGlowId} cx="88%" cy="10%" r="72%">
                      <stop offset="0%" stopColor="#9cc7ff" stopOpacity="0.44" />
                      <stop offset="45%" stopColor="#3b82f6" stopOpacity="0.13" />
                      <stop offset="100%" stopColor="#14171c" stopOpacity="0" />
                    </radialGradient>
                    <linearGradient id={proRayId} x1="88%" y1="10%" x2="10%" y2="95%">
                      <stop offset="0%" stopColor="#e0eeff" stopOpacity="0.48" />
                      <stop offset="60%" stopColor="#7ab3ff" stopOpacity="0.10" />
                      <stop offset="100%" stopColor="#7ab3ff" stopOpacity="0" />
                    </linearGradient>
                  </defs>
                  <rect width="340" height="300" fill={`url(#${proGlowId})`} />
                  <g stroke={`url(#${proRayId})`} strokeWidth="0.7" strokeLinecap="round">
                    <line x1="316" y1="14" x2="16" y2="264" />
                    <line x1="316" y1="14" x2="104" y2="300" />
                    <line x1="316" y1="14" x2="200" y2="300" />
                    <line x1="316" y1="14" x2="292" y2="300" />
                    <line x1="316" y1="14" x2="0" y2="152" />
                    <line x1="316" y1="14" x2="0" y2="68" />
                    <line x1="316" y1="14" x2="122" y2="0" />
                    <line x1="316" y1="14" x2="236" y2="0" />
                    <line x1="316" y1="14" x2="340" y2="108" />
                  </g>
                  <path
                    d="M316 6 L317.1 12.9 L324 14 L317.1 15.1 L316 22 L314.9 15.1 L308 14 L314.9 12.9 Z"
                    fill="#e8f2ff"
                    fillOpacity="0.74"
                  />
                  <circle cx="242" cy="72" r="1.15" fill="#ffffff" fillOpacity="0.48" />
                  <circle cx="164" cy="176" r="0.95" fill="#bfd9ff" fillOpacity="0.42" />
                  <circle cx="88" cy="112" r="0.9" fill="#ffffff" fillOpacity="0.32" />
                </svg>
              </span>

              <div className="lpl-login-door-visual" aria-hidden="true">
                <svg width="260" height="92" viewBox="0 0 260 92" fill="none">
                  <rect x="10" y="6" width="114" height="36" rx="5" fill="#ffffff" fillOpacity="0.06" stroke="#93c5fd" strokeOpacity="0.28" />
                  <path d="M20 32 L50 26 L80 18 L114 14" stroke="#f43f5e" strokeWidth="1.5" strokeLinecap="round" />
                  <path d="M20 20 L50 23 L80 28 L114 30" stroke="#93c5fd" strokeOpacity="0.7" strokeWidth="1.1" strokeLinecap="round" />
                  <rect x="134" y="6" width="116" height="36" rx="5" fill="#ffffff" fillOpacity="0.06" stroke="#93c5fd" strokeOpacity="0.40" />
                  <rect x="142" y="12" width="26" height="8" rx="2.5" fill="#f43f5e" fillOpacity="0.40" />
                  <rect x="176" y="16" width="26" height="8" rx="2.5" fill="#60a5fa" fillOpacity="0.40" />
                  <rect x="210" y="22" width="26" height="8" rx="2.5" fill="#ffffff" fillOpacity="0.22" />
                  <rect x="10" y="50" width="114" height="36" rx="5" fill="#ffffff" fillOpacity="0.05" stroke="#ffffff" strokeOpacity="0.16" />
                  <rect x="18" y="57" width="28" height="22" rx="3" fill="#ffffff" fillOpacity="0.07" />
                  <rect x="52" y="57" width="28" height="22" rx="3" fill="#ffffff" fillOpacity="0.07" />
                  <rect x="86" y="57" width="28" height="22" rx="3" fill="#ffffff" fillOpacity="0.07" />
                  <rect x="134" y="50" width="116" height="36" rx="5" fill="#ffffff" fillOpacity="0.05" stroke="#ffffff" strokeOpacity="0.16" />
                  <rect x="142" y="57" width="98" height="5.5" rx="2.5" fill="#60a5fa" fillOpacity="0.32" />
                  <rect x="142" y="67" width="98" height="5.5" rx="2.5" fill="#ffffff" fillOpacity="0.12" />
                </svg>
              </div>

              <div style={{ position: 'relative', zIndex: 2, display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 16.5, fontWeight: 600, letterSpacing: '-0.015em', color: '#f8fafc', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <svg className="lpl-guest-pro-star" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M8 1.4L9.45 6.55L14.6 8L9.45 9.45L8 14.6L6.55 9.45L1.4 8L6.55 6.55L8 1.4Z"
                        fill="#DCEAFF"
                        stroke="#FFFFFF"
                        strokeWidth="0.4"
                      />
                    </svg>
                    PRO 版
                  </span>
                  <span style={{ fontSize: 11, lineHeight: '18px', padding: '0 8px', borderRadius: 999, background: 'rgba(59, 130, 246, 0.22)', color: '#cfe3ff', border: '1px solid rgba(147, 197, 253, 0.24)', fontWeight: 500 }}>
                    四视图全开
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'rgba(226, 236, 255, 0.76)' }}>
                  拓展品牌组、价格摆位与合并单图视角，兼顾按档位选品。
                </p>
              </div>

              <span className="lpl-login-door-cta">
                {guestBusyTier === 'pro' ? '进入中…' : '✦ 进入 PRO 版 →'}
              </span>
            </button>
          </div>

          {/* 右翼：PRO 版分析视图拓展详卡 */}
          <aside className="lpl-login-flank lpl-login-flank-right" data-testid="login-flank-pro" aria-label="PRO 版分析视图拓展说明">
            <div className="lpl-login-flank-card is-pro">
              <span style={{ fontSize: 11.5, fontWeight: 600, color: '#dbeafe' }}>✦ 品牌组 · 分品牌全景对照</span>
              <p style={{ margin: 0, fontSize: 11.5, lineHeight: '17px', color: 'rgba(226, 236, 255, 0.76)' }}>
                按品牌分列展示各机型走势，横向比较不同品牌内部定价梯队与折扣变化。
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                <span className="lpl-login-flank-tag">品牌分列</span>
                <span className="lpl-login-flank-tag">共享纵轴</span>
              </div>
            </div>
            <div className="lpl-login-flank-card is-pro">
              <span style={{ fontSize: 11.5, fontWeight: 600, color: '#dbeafe' }}>✦ 价格摆位 · 同周价位格局</span>
              <p style={{ margin: 0, fontSize: 11.5, lineHeight: '17px', color: 'rgba(226, 236, 255, 0.76)' }}>
                纵向呈现同周绝对价格落点，支持美金 / 本币同行显示与近 N 周历史价补全。
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                <span className="lpl-login-flank-tag">绝对价位</span>
                <span className="lpl-login-flank-tag">美金 / 本币</span>
                <span className="lpl-login-flank-tag">历史补全</span>
              </div>
            </div>
            <div className="lpl-login-flank-card is-pro">
              <span style={{ fontSize: 11.5, fontWeight: 600, color: '#dbeafe' }}>✦ 合并单图 & 按档位选品</span>
              <p style={{ margin: 0, fontSize: 11.5, lineHeight: '17px', color: 'rgba(226, 236, 255, 0.76)' }}>
                跨组曲线同图叠加与合并明细同表比对；选品器同时支持「按档位」快速挑机。
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                <span className="lpl-login-flank-tag">合并单图</span>
                <span className="lpl-login-flank-tag">合并明细</span>
                <span className="lpl-login-flank-tag">按档位选品</span>
              </div>
            </div>
          </aside>
        </div>

        {/* 底部低调管理员登录折叠区 */}
        <div
          data-testid="login-admin-section"
          style={{ width: 380, maxWidth: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}
        >
          <button
            type="button"
            className="lpl-login-admin-toggle"
            data-testid="login-admin-toggle"
            aria-expanded={adminOpen}
            onClick={() => setAdminOpen((v) => !v)}
          >
            <span>{dashboardOnly ? '账号登录' : '管理员登录（数据维护与发布）'}</span>
            <DownOutlined
              aria-hidden
              style={{
                fontSize: 10,
                transform: adminOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                transition: 'transform 180ms ease',
              }}
            />
          </button>

          {adminOpen && (
            <div
              data-testid="login-admin-panel"
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: `${space.md}px ${space.lg}px`,
                background: color.canvas,
                border: `1px solid ${color.hairline}`,
                borderRadius: radius.modal,
                boxShadow: shadow.l2,
              }}
            >
              {error && <Alert type="error" showIcon message={error} style={{ marginBottom: space.sm }} />}
              {adminFormBody}
            </div>
          )}

          <p
            data-testid="login-footnote"
            style={{ margin: 0, fontSize: fontSize.caption, lineHeight: '16px', color: color.mute, textAlign: 'center' }}
          >
            {footnoteText}
          </p>
        </div>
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
