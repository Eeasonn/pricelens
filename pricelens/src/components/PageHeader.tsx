// ============================================================
// 共享页头（预警中心重构）：四页统一 64px 铬架——左 = 品牌标记 + 快捷搜索；
// 右 = 管理页签（配置/预警）。价格/量价/定价推演改由筛选栏下的图表页签承接。
// 2026-11-27（PriceAgent 改造）：
// · 品牌名 PriceLens → PriceAgent，品牌标记 = 墨色圆角方块 + 白色 P
//   （PriceAgentMark，与 favicon 同造型）；
// · 「单国家分析」徽标退役（入口不再重复口径文字，国家口径由筛选栏国家选择器表达）；
// · 国家选择器（地区部 → 国家）从页头下移到筛选栏原「产业」槽位——产业不再作为
//   独立筛选控件，并入「产业与产品」选择面板作全局范围开关（见 FilterBar /
//   ProductPickerModal）。
// + 页签当前页墨色下划线指示。配置页的「保存配置」走 extra 插槽。
// 第一百三十七轮：右上角新增问号入口 → 数据口径说明弹窗（取价/默认店铺/
// 比价/销量估算/数据质量等全部处理规则的业务语言说明）。
// 第一百八十二轮（评审落地）：①置灰的「总览」「区域分析」撤出页头（不可用的
// 入口不再长期占据主导航，功能随迭代回归时再上架）②描边按钮页签改安静的文字
// 页签 + 当前页唯一下划线指示，降低控制面板感 ③分析页签与管理页签之间加短
// 竖线轻微分组 ④当前页 aria-current="page" ⑤页头允许换行（窄视口不再横向裁切）。
// 第一百八十五轮（外部 UX 审计落地）：管理页返回入口从「仅站点徽标可点」补上
// 可见的「返回看板」轻量文字按钮——徽标自身不表意，纯图标/文字化名不可发现；
// 文字按钮紧随徽标、同行为（回看板），分析页不显示。
// 2026-12-02（第六轮④，Eason）：上述左侧「返回看板」文字按钮删除——进入管理台后
// 右上角「数据管理」pill 原位替换成「返回看板」（点击回看板，同样 24 高 pill、
// 当前态描边），返回动作不再左右横跳；站点徽标仍可点回看板。
// （第六轮①④）「数据管理」按钮 hover / 聚焦时预热管理台全部 chunk，降低首次点击延迟。
// ============================================================
import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { App, Dropdown, Form, Input, Modal, Tooltip, type MenuProps } from 'antd';
import { DownOutlined, KeyOutlined, LogoutOutlined, QuestionCircleOutlined, CloudUploadOutlined, CompassOutlined } from '@ant-design/icons';
import { confirmLeave, usePage, type Page } from '../state/PageContext';
import { writeUrlPatch } from '../state/urlSync';
import { hasAdminSurface, isDataToolOnly } from '../appSurface';
const DataHelpModal = lazy(() => import('./DataHelpModal'));
import { openOnboardingTour } from './OnboardingTour';
import PriceAgentMark, { BRAND_NAME } from './PriceAgentMark';
import AdminLoginButton from '../auth/AccountLogin';
import ComingSoonEntry from './ComingSoonEntry';
import { color, fontSize, radius, shadow, space } from '../theme/tokens';
import { canAccessAdmin, canUseAdminViews, ROLE_LABELS } from '../access/role';
import { changeOwnPassword, logout, useAuthSession } from '../auth/session';
import { OPEN_PUBLISH_MODAL_EVENT, noteUnpublishedChanges, setDraftPreviewUrl, useDraftPreview, useUnpublishedChanges } from '../data/packScope';
import { CONFIG_CHANGED_EVENT } from '../state/lplKeys';
import { isServiceMode } from '../data/serviceMode';
import { switchServerPackScope } from '../data/switchPackScope';
import { fetchDashboardPublishStatus, prefetchAdminSections } from '../surfaces/AdminChunksEntry';
const OnlinePublishButton = lazy(() => import('../surfaces/OnlinePublishEntry'));
const PublishDashboardModal = lazy(() => import('../surfaces/PublishModalEntry'));
import ShareViewCapsule from './leibox/ShareViewCapsule';
import { OPS_BADGE_EVENT } from '../pages/ops/opsConfig';
import { fetchOpsSummary } from '../pages/ops/opsApi';

/** 分享胶囊里的视图名：与 `?p=` 的页面一一对应 */
const VIEW_LABELS: Record<Page, string> = { dashboard: '价格走势看板', ops: '产品与链接工作台', config: '数据管理台' };

function currentOpsTabFromUrl(): 'pre' | 'post' {
  try {
    return new URLSearchParams(window.location.search).get('tab') === 'post' ? 'post' : 'pre';
  } catch {
    return 'pre';
  }
}

export default function PageHeader({ extra, onPricesImported }: { extra?: ReactNode; onPricesImported?: () => void }) {
  const { go, page } = usePage();
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpMounted, setHelpMounted] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [onlineEnabled, setOnlineEnabled] = useState(false);
  const [publishMounted, setPublishMounted] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [pwdBusy, setPwdBusy] = useState(false);
  const mountedRef = useRef(true);
  const [pwdForm] = Form.useForm<{ oldPassword: string; newPassword: string; confirmPassword: string }>();
  const { message } = App.useApp();
  const session = useAuthSession();
  const adminViews = canUseAdminViews(session);
  const serverMode = isServiceMode();
  const adminSurface = hasAdminSurface();
  const dataToolOnly = isDataToolOnly();
  const unpublished = useUnpublishedChanges();
  const draftPreview = useDraftPreview();
  const managementPage = page === 'config' || (dataToolOnly && page !== 'ops');
  const showOnline = onlineEnabled && adminSurface && serverMode && !dataToolOnly && session?.role === 'admin'
    && (managementPage || page === 'ops');
  const showOpsNav = adminSurface && serverMode && Boolean(session && canAccessAdmin(session.role ?? null));
  const [opsTab, setOpsTab] = useState<'pre' | 'post'>(currentOpsTabFromUrl);
  const [opsPostBadge, setOpsPostBadge] = useState<number>(0);

  useEffect(() => {
    if (!showOpsNav) return;
    let alive = true;
    void fetchOpsSummary()
      .then((res) => {
        if (alive && typeof res?.postOpenTotal === 'number') setOpsPostBadge(res.postOpenTotal);
      })
      .catch(() => {});
    const onBadge = (ev: Event): void => {
      const cnt = (ev as CustomEvent<{ postOpenCount?: number }>).detail?.postOpenCount;
      if (typeof cnt === 'number') setOpsPostBadge(cnt);
    };
    const onTabSync = (ev: Event): void => {
      const next = (ev as CustomEvent<{ tab?: 'pre' | 'post' }>).detail?.tab;
      if (next === 'pre' || next === 'post') setOpsTab(next);
    };
    const onPop = (): void => setOpsTab(currentOpsTabFromUrl());
    window.addEventListener(OPS_BADGE_EVENT, onBadge);
    window.addEventListener('lpl:ops-tab-changed', onTabSync);
    window.addEventListener('popstate', onPop);
    return () => {
      alive = false;
      window.removeEventListener(OPS_BADGE_EVENT, onBadge);
      window.removeEventListener('lpl:ops-tab-changed', onTabSync);
      window.removeEventListener('popstate', onPop);
    };
  }, [showOpsNav]);

  const navigateOps = (targetTab: 'pre' | 'post'): void => {
    if (page === 'ops') {
      setOpsTab(targetTab);
      writeUrlPatch({ p: 'ops', tab: targetTab });
      window.dispatchEvent(new CustomEvent('lpl:ops-switch-tab', { detail: { tab: targetTab } }));
      return;
    }
    // P1-7：先通过 go('ops') 检查 confirmLeave 离开守卫，用户取消离开时不污染 URL 或高亮态
    if (!go('ops')) return;
    setOpsTab(targetTab);
    writeUrlPatch({ p: 'ops', tab: targetTab });
    window.dispatchEvent(new CustomEvent('lpl:ops-switch-tab', { detail: { tab: targetTab } }));
  };

  const openOpsPartnerSpec = (): void => {
    window.dispatchEvent(new CustomEvent('lpl:ops-open-partner-spec'));
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!adminSurface || !serverMode || !canAccessAdmin(session?.role ?? null)) return;
    let alive = true;
    const syncPublishFlag = (): void => {
      void fetchDashboardPublishStatus()
        .then((st) => {
          if (!alive || !st) return;
          setOnlineEnabled(st.onlineEnabled === true);
          const pendingRaw = Boolean((st as { hasPendingRawCommit?: boolean }).hasPendingRawCommit);
          noteUnpublishedChanges(Boolean(st.hasUnpublishedChanges || pendingRaw));
        })
        .catch(() => {});
    };
    syncPublishFlag();
    window.addEventListener(CONFIG_CHANGED_EVENT, syncPublishFlag);
    return () => {
      alive = false;
      window.removeEventListener(CONFIG_CHANGED_EVENT, syncPublishFlag);
    };
  }, [adminSurface, serverMode, session?.role, managementPage]);

  const returnToDashboard = (): void => {
    if (!go('dashboard')) return;
    setDraftPreviewUrl(false, { push: false });
    if (unpublished && serverMode) {
      message.info('当前工作层有未发布改动；正式看板显示已发布版本，点击顶栏「有待发布改动」可随时预检或发布');
    }
  };

  useEffect(() => {
    if (helpOpen) setHelpMounted(true);
  }, [helpOpen]);

  useEffect(() => {
    if (publishOpen) setPublishMounted(true);
  }, [publishOpen]);

  useEffect(() => {
    if (!adminSurface || !serverMode || !canAccessAdmin(session?.role ?? null)) return;
    const onOpen = (): void => {
      setPublishMounted(true);
      setPublishOpen(true);
    };
    window.addEventListener(OPEN_PUBLISH_MODAL_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PUBLISH_MODAL_EVENT, onOpen);
  }, [adminSurface, serverMode, session?.role]);
  const submitPwd = async (): Promise<void> => {
    let vals: { oldPassword: string; newPassword: string };
    try {
      vals = await pwdForm.validateFields();
    } catch {
      return; // 校验失败：行内红字已经说明，不往下走，也不留下未处理的 rejection（审计 D-04）
    }
    setPwdBusy(true);
    try {
      const res = await changeOwnPassword(vals.oldPassword, vals.newPassword);
      if (!mountedRef.current) return;
      if (!res.ok) {
        message.error(res.error);
        return;
      }
      message.success('密码已修改');
      pwdForm.resetFields();
      setPwdOpen(false);
    } finally {
      if (mountedRef.current) setPwdBusy(false);
    }
  };
  return (
    <header
      className="lpl-page-header"
      style={{
        minHeight: 52,
        flexShrink: 0,
        background: color.canvas,
        boxShadow: shadow.l1,
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: `4px ${space.md}px`,
        padding: `4px ${space.lg}px`,
        boxSizing: 'border-box',
      }}
    >
      <div className="lpl-page-header-main" style={{ display: 'flex', alignItems: 'center', gap: space.md, minWidth: 0 }}>
        {(managementPage || page === 'ops') && !dataToolOnly ? (
          // 独立子页面（数据管理 / 运营工作台）的返回入口：站点徽标承担「回看板」
          <button
            type="button"
            onClick={returnToDashboard}
            title="返回价格走势"
            aria-label="返回价格走势"
            className="lpl-logo-home"
            style={{
              padding: 0,
              border: 'none',
              background: 'transparent',
              font: 'inherit',
              fontSize: fontSize.bodyMd,
              fontWeight: 600,
              color: color.ink,
              cursor: 'pointer',
              transition: 'color 160ms ease',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <PriceAgentMark size={22} />
            {BRAND_NAME}
          </button>
        ) : (
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              fontSize: fontSize.bodyMd,
              fontWeight: 600,
              color: color.ink,
              whiteSpace: 'nowrap',
            }}
          >
            <PriceAgentMark size={22} />
            {BRAND_NAME}
            {dataToolOnly && (
              <span
                style={{
                  fontSize: fontSize.caption,
                  fontWeight: 500,
                  color: color.body,
                  background: color.canvasSoft2,
                  border: `1px solid ${color.hairline}`,
                  borderRadius: radius.pill,
                  padding: '1px 8px',
                }}
              >
                数据配置与处理中心
              </span>
            )}
          </span>
        )}
        {/* 独立运营工作台专属子导航：绝不与「价格走势」并排；仅在进入运营工作台后呈现「产品与链接 | 采后确认」 */}
        {showOpsNav && page === 'ops' && (
          <>
            <span
              style={{
                fontSize: fontSize.caption,
                fontWeight: 500,
                color: color.body,
                background: color.canvasSoft2,
                border: `1px solid ${color.hairline}`,
                borderRadius: radius.pill,
                padding: '1px 8px',
                whiteSpace: 'nowrap',
              }}
            >
              运营工作台
            </span>
            <nav className="lpl-header-ops-nav" aria-label="运营工作台导航">
              <button
                type="button"
                data-testid="header-nav-ops-pre"
                className={`lpl-header-ops-tab ${opsTab === 'pre' ? 'active' : ''}`}
                aria-current={opsTab === 'pre' ? 'page' : undefined}
                onClick={() => navigateOps('pre')}
              >
                产品与链接
              </button>
              <button
                type="button"
                data-testid="header-nav-ops-post"
                className={`lpl-header-ops-tab ${opsTab === 'post' ? 'active' : ''}`}
                aria-current={opsTab === 'post' ? 'page' : undefined}
                onClick={() => navigateOps('post')}
              >
                <span>采后确认</span>
                {opsTab === 'post' && opsPostBadge > 0 && (
                  <span className="lpl-header-ops-badge" data-testid="header-ops-post-badge">
                    {opsPostBadge}
                  </span>
                )}
              </button>
            </nav>
          </>
        )}
      </div>
      <div className="lpl-page-header-actions" style={{ display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' }}>
        {adminViews && !dataToolOnly && page !== 'ops' && (
          <>
            <ComingSoonEntry
              label={`问 ${BRAND_NAME}`}
              icon={<PriceAgentMark size={14} />}
              style={{ height: 30, padding: '0 10px', border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvas, fontSize: 12 }}
            />
            <ComingSoonEntry label="预警" />
          </>
        )}
        {extra}
        {page === 'ops' && opsTab === 'post' && showOpsNav && (
          <button
            type="button"
            data-testid="header-ops-partner-spec"
            onClick={openOpsPartnerSpec}
            title="查看并导出给外部采集合作方的对接方案与字段规范"
            style={{
              height: 24,
              padding: '0 10px',
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.pill,
              background: color.canvas,
              color: color.ink,
              font: 'inherit',
              fontSize: fontSize.caption,
              fontWeight: 500,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              flexShrink: 0,
            }}
          >
            采集对接方案
          </button>
        )}
        {page === 'dashboard' && !dataToolOnly && session && (
          <Tooltip title="重新查看首次使用交互引导">
            <button
              type="button"
              data-testid="header-onboarding-btn"
              aria-label="使用引导"
              onClick={() => openOnboardingTour()}
              style={{
                height: 24,
                padding: '0 9px',
                border: `1px solid ${color.hairline}`,
                borderRadius: radius.pill,
                background: color.canvas,
                color: color.body,
                font: 'inherit',
                fontSize: fontSize.caption,
                fontWeight: 400,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                flexShrink: 0,
              }}
            >
              <CompassOutlined aria-hidden style={{ fontSize: 11, color: color.mute }} />
              <span>使用引导</span>
            </button>
          </Tooltip>
        )}
        <Tooltip title="数据口径说明">
          <button
            type="button"
            aria-label="数据口径说明"
            onClick={() => {
              setHelpMounted(true);
              setHelpOpen(true);
            }}
            style={{
              width: 24,
              height: 24,
              display: 'grid',
              placeItems: 'center',
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.pill,
              background: color.canvas,
              color: color.mute,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <QuestionCircleOutlined style={{ fontSize: 13 }} />
          </button>
        </Tooltip>
        {!dataToolOnly && page !== 'ops' && session && (
          <ShareViewCapsule
            user={session.user}
            role={session.role}
            viewLabel={VIEW_LABELS[page]}
          />
        )}
        {adminSurface && !showOnline && !managementPage && !dataToolOnly && serverMode && session && canAccessAdmin(session.role ?? null) && unpublished && (
          <button
            type="button"
            data-testid="header-unpublished-pill"
            onClick={() => {
              setPublishMounted(true);
              setPublishOpen(true);
            }}
            title="工作层有尚未发布到正式看板的修改，点击预检或发布"
            style={{
              height: 24,
              padding: '0 10px',
              border: `1px solid ${color.warning}`,
              borderRadius: radius.pill,
              background: color.warningSoft,
              color: color.warningInk,
              font: 'inherit',
              fontSize: fontSize.caption,
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              flexShrink: 0,
            }}
          >
            有待发布改动
          </button>
        )}
        {showOnline && <Suspense fallback={null}><OnlinePublishButton onPricesImported={onPricesImported} /></Suspense>}
        {adminSurface && (managementPage || dataToolOnly) && serverMode && session && canAccessAdmin(session.role ?? null) && (
          <button
            type="button"
            data-testid="header-publish-dashboard"
            onClick={() => {
              setPublishMounted(true);
              setPublishOpen(true);
            }}
            title="同步洁净 10 表数据到独立看板或导出离线数据包"
            style={{
              height: 24,
              padding: '0 10px',
              border: `1px solid ${color.ink}`,
              borderRadius: radius.pill,
              background: showOnline ? color.canvas : color.ink,
              color: showOnline ? color.ink : color.canvas,
              font: 'inherit',
              fontSize: fontSize.caption,
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              flexShrink: 0,
            }}
          >
            <CloudUploadOutlined style={{ fontSize: 11 }} />
            {showOnline ? '本机看板' : '发布到看板'}
            {unpublished && (
              <span
                data-testid="header-publish-dirty-badge"
                style={{
                  padding: '0 6px',
                  borderRadius: radius.pill,
                  background: color.warningSoft,
                  color: color.warningInk,
                  fontWeight: 600,
                }}
              >
                待发布
              </span>
            )}
          </button>
        )}
        {showOpsNav && page !== 'ops' && (
          <button
            type="button"
            data-testid="header-ops-entry"
            onClick={() => navigateOps('pre')}
            title="进入独立国家运营工作台（产品与链接 + 采后确认）"
            style={{
              height: 24,
              padding: '0 10px',
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.pill,
              background: color.canvas,
              color: color.body,
              font: 'inherit',
              fontSize: fontSize.caption,
              fontWeight: 400,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              flexShrink: 0,
            }}
          >
            <span>运营工作台</span>
            {opsPostBadge > 0 && (
              <span className="lpl-header-ops-badge" data-testid="header-ops-post-badge">
                {opsPostBadge}
              </span>
            )}
          </button>
        )}
        {showOpsNav && dataToolOnly && page === 'ops' && (
          <button
            type="button"
            data-testid="header-nav-config"
            onClick={() => go('config')}
            title="返回数据管理台"
            style={{
              height: 24,
              padding: '0 10px',
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.pill,
              background: color.canvas,
              color: color.body,
              font: 'inherit',
              fontSize: fontSize.caption,
              fontWeight: 400,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            数据管理
          </button>
        )}
        {adminSurface && !dataToolOnly && session && canAccessAdmin(session.role ?? null) && (
          // 独立子页面（数据管理 / 运营工作台）右侧提供清晰切换，绝不把运营页与价格走势并排在主导航栏
          <>
            {page === 'ops' && (
              <button
                type="button"
                data-testid="header-ops-to-config"
                onMouseEnter={prefetchAdminSections}
                onFocus={prefetchAdminSections}
                onClick={() => go('config')}
                title="进入数据管理"
                style={{ height: 24, padding: '0 10px', border: `1px solid ${color.hairline}`, borderRadius: radius.pill, background: color.canvas, color: color.body, font: 'inherit', fontSize: fontSize.caption, fontWeight: 400, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                数据管理
              </button>
            )}
            <button
              type="button"
              data-testid="header-admin"
              onMouseEnter={prefetchAdminSections}
              onFocus={prefetchAdminSections}
              onClick={() => {
                if (managementPage || page === 'ops') {
                  returnToDashboard();
                } else {
                  go('config');
                }
              }}
              title={managementPage || page === 'ops' ? '返回价格走势' : '数据管理'}
              style={{ height: 24, padding: '0 10px', border: `1px solid ${managementPage ? color.ink : color.hairline}`, borderRadius: radius.pill, background: color.canvas, color: managementPage ? color.ink : color.body, font: 'inherit', fontSize: fontSize.caption, fontWeight: managementPage ? 600 : 400, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}
            >
              {managementPage || page === 'ops' ? '返回看板' : '数据管理'}
            </button>
          </>
        )}
        {import.meta.env.VITE_PAGES_RUNTIME !== '1' && !dataToolOnly && session && !adminViews && (
          <AdminLoginButton key={session.user} testId="header-admin-login" />
        )}
        {session && !session.guest && (
          <Dropdown
            trigger={['click']}
            placement="bottomRight"
            menu={{
              items: [
                {
                  key: 'role',
                  disabled: true,
                  label: (
                    <span style={{ fontSize: 12, color: color.mute }}>
                      {session.user} · {ROLE_LABELS[session.role]}
                    </span>
                  ),
                },
                { type: 'divider' },
                ...(serverMode
                  ? [
                      {
                        key: 'password',
                        icon: <KeyOutlined style={{ fontSize: 12 }} />,
                        label: <span data-testid="header-change-pwd">修改密码</span>,
                        onClick: () => setPwdOpen(true),
                      },
                    ]
                  : []),
                {
                  key: 'logout',
                  icon: <LogoutOutlined style={{ fontSize: 12 }} />,
                  danger: true,
                  label: '退出登录',
                  onClick: () => {
                    if (!confirmLeave()) return;
                    void logout();
                  },
                },
              ] as MenuProps['items'],
            }}
          >
            <button
              type="button"
              data-testid="header-user"
              aria-label={`当前账号 ${session.user}`}
              title={`角色：${ROLE_LABELS[session.role]}`}
              style={{
                height: 24,
                padding: '0 8px',
                border: `1px solid ${color.hairline}`,
                borderRadius: radius.pill,
                background: color.canvas,
                color: color.body,
                font: 'inherit',
                fontSize: fontSize.caption,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                flexShrink: 0,
              }}
            >
              <span>{session.user}</span>
              <DownOutlined style={{ fontSize: 9, color: color.mute }} />
            </button>
          </Dropdown>
        )}
      </div>
      {helpMounted && (
        <Suspense fallback={null}>
          <DataHelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />
        </Suspense>
      )}
      {publishMounted && adminSurface && serverMode && session && canAccessAdmin(session.role ?? null) && (
        <Suspense fallback={null}>
          <PublishDashboardModal
            open={publishOpen}
            onClose={() => setPublishOpen(false)}
            onPreviewDraft={() => {
              if (!go('dashboard')) return;
              setPublishOpen(false);
              setDraftPreviewUrl(true, { push: false });
            }}
            onPublished={() => {
              const wasDraft = draftPreview;
              setDraftPreviewUrl(false);
              if (!managementPage && !wasDraft && isServiceMode()) {
                void switchServerPackScope('published');
              }
            }}
          />
        </Suspense>
      )}
      {serverMode && (
        <Modal
          title="修改登录密码"
          open={pwdOpen}
          destroyOnHidden
          width={380}
          confirmLoading={pwdBusy}
          okText="确认修改"
          cancelText="取消"
          onOk={() => void submitPwd()}
          onCancel={() => {
            pwdForm.resetFields();
            setPwdOpen(false);
          }}
        >
          <Form form={pwdForm} layout="vertical" size="small" style={{ marginTop: 8 }}>
            <Form.Item label="原密码" name="oldPassword" rules={[{ required: true, message: '请输入原密码' }]}>
              <Input.Password autoComplete="current-password" placeholder="请输入原密码" />
            </Form.Item>
            <Form.Item
              label="新密码"
              name="newPassword"
              rules={[
                { required: true, min: 6, message: '新密码至少 6 位' },
                {
                  validator(_, value) {
                    if (value && session?.user && String(value).trim() === session.user.trim()) {
                      return Promise.reject(new Error('新密码不能与账号名相同'));
                    }
                    return Promise.resolve();
                  },
                },
              ]}
            >
              <Input.Password autoComplete="new-password" placeholder="至少 6 位字符" />
            </Form.Item>
            <Form.Item
              label="确认新密码"
              name="confirmPassword"
              dependencies={['newPassword']}
              rules={[
                { required: true, message: '请再次输入新密码' },
                ({ getFieldValue }) => ({
                  validator(_, value) {
                    if (!value || getFieldValue('newPassword') === value) return Promise.resolve();
                    return Promise.reject(new Error('两次输入的新密码不一致'));
                  },
                }),
              ]}
            >
              <Input.Password autoComplete="new-password" placeholder="再次输入新密码" />
            </Form.Item>
          </Form>
        </Modal>
      )}
    </header>
  );
}
