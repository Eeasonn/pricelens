import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { App as AntdApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { ArrowUpOutlined } from '@ant-design/icons';
import { usePage, PageProvider } from './state/PageContext';
import { FiltersProvider, useFilters } from './state/FiltersContext';
import { scopeLabels } from './dataModel/scope';
import { hasAdminSurface, isDataToolOnly } from './appSurface';
import { canAccessAdmin } from './access/role';
import Dashboard from './surfaces/DashboardEntry';
const OpsWorkbench = lazy(() => import('./surfaces/OpsEntry'));
const Config = lazy(() => import('./surfaces/ConfigEntry'));
import PageHeader from './components/PageHeader';
import OnboardingTour from './components/OnboardingTour';
import DataFallbackNotice from './components/DataFallbackNotice';
import FilterBar from './components/FilterBar';
import { SlotUiProvider } from './components/ProductPicker/slotUi';
import { ChartContentProvider } from './state/chartContent';
// 2026-12-01（C1-4）：PriceAgent / 预警 / 量价走势 / 定价推演的实现代码移除——页头与图表页签
// 只留置灰的「2.0 功能」入口（components/ComingSoonEntry；定价推演按 Eason 的定义标「3.0 功能」），
// ?p=alerts|volume|pricing 静默落回价格走势。
import { color, font, fontSize, radius, shadow, space } from './theme/tokens';
import AppErrorBoundary from './components/AppErrorBoundary';
import OverflowTooltip from './components/OverflowTooltip';
import { BRAND_NAME } from './components/PriceAgentMark';
import { trackAnalyticsEvent } from './data/adminApi';
import { getLoadedPackScope, OPEN_PUBLISH_MODAL_EVENT, setDraftPreviewUrl, useDraftPreview, useLoadedPackScope, type PackScope } from './data/packScope';
import { isServiceMode } from './data/serviceMode';
import { cancelServerPackScopeSwitch, switchServerPackScope } from './data/switchPackScope';
// 登录门（2026-11-28 Eason）：固定账号密码 + 浏览器不关 24 小时免登录；未登录时整棵
// 数据 / 页面 Provider 不挂载（不取数、不建图），与业务角色门控（access/role）无关
import LoginGate from './auth/LoginGate';
import { useAuthSession } from './auth/session';

export default function App() {
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: color.ink,
          colorLink: color.link,
          colorError: color.error,
          colorWarning: color.warning,
          borderRadius: 6,
          fontFamily: font.family,
          colorBgLayout: color.canvasSoft,
          colorBgContainer: color.canvas,
          colorText: color.ink,
          colorTextSecondary: color.body,
          colorBorder: color.hairline,
          colorBorderSecondary: color.hairline,
        },
      }}
    >
      {/* R4（双 0 收口）：antd 上下文消息壳——AlertsPage 等页面改用 App.useApp()
          的 context hook 消息 API，静态 message.success 会打
          「Static function can not consume context」console.error，Chrome 全场景
          双 0 不允许；component={false} 不引入额外 DOM 包裹。 */}
      {/* 登录门在 AntdApp 与数据 Provider 之外：未登录 → 只有登录页；401/退出时连带卸载全局消息与确认弹层 */}
      <AppErrorBoundary>
        <LoginGate>
          <OverflowTooltip />
          <AntdApp component={false}>
            <PageProvider>
              <FiltersProvider>
                <ChartContentProvider>
                  <AppBody />
                </ChartContentProvider>
              </FiltersProvider>
            </PageProvider>
          </AntdApp>
        </LoginGate>
      </AppErrorBoundary>
    </ConfigProvider>
  );
}

function AppBody() {
  const { page } = usePage();
  const { state } = useFilters();
  const session = useAuthSession();
  const draftPreview = useDraftPreview();
  const loadedScope = useLoadedPackScope();
  const canDraft = hasAdminSurface() && Boolean(session && canAccessAdmin(session.role));

  useEffect(() => {
    if (draftPreview && !canDraft) setDraftPreviewUrl(false, { push: false });
  }, [draftPreview, canDraft]);

  // P1-5：国家运营工作台（ops）不消费看板 pack，保持已加载的 scope 不变，避免 config ↔ ops 或 dashboard ↔ ops 切页触发无意义的大包拉取
  const desiredScope: PackScope =
    page === 'ops'
      ? loadedScope
      : canDraft && (page === 'config' || isDataToolOnly() || draftPreview)
        ? 'draft'
        : 'published';
  const [scopeSwitchFailed, setScopeSwitchFailed] = useState(false);
  const scopeTransitioning = isServiceMode() && Boolean(session) && loadedScope !== desiredScope && !scopeSwitchFailed;
  useEffect(() => {
    if (!isServiceMode() || !session) {
      cancelServerPackScopeSwitch();
      setScopeSwitchFailed(false);
      return;
    }
    if (getLoadedPackScope() === desiredScope) {
      cancelServerPackScopeSwitch();
      setScopeSwitchFailed(false);
      return;
    }
    let alive = true;
    let inFlight = true;
    setScopeSwitchFailed(false);
    void switchServerPackScope(desiredScope)
      .then((ok) => {
        inFlight = false;
        if (alive && (!ok || getLoadedPackScope() !== desiredScope)) {
          setScopeSwitchFailed(true);
        }
      })
      .catch(() => {
        inFlight = false;
        if (alive) setScopeSwitchFailed(true);
      });
    return () => {
      alive = false;
      if (inFlight) cancelServerPackScopeSwitch();
    };
  }, [desiredScope, session]);

  // 运营台自行维护国家与采前/采后页签。管理台跨国，不继承上次看板的国家。
  const { region, country } = scopeLabels(state);
  const effectivePage = page === 'ops' && !canDraft ? 'dashboard' : page;
  useEffect(() => {
    if (effectivePage === 'ops') return;
    const title = effectivePage === 'config'
      ? (isDataToolOnly() ? '数据配置与处理工具' : '数据管理')
      : `价格走势 · ${region} / ${country}`;
    document.title = `${BRAND_NAME} · ${title}`;
  }, [effectivePage, region, country]);
  // 服务器模式访问量统计（按 页面 × 国家 × 产业 去重上报；静态版静默跳过）
  const lastTracked = useRef('');
  useEffect(() => {
    // Config 和 OpsWorkbenchPage 已按实际页签上报，避免重复计数。
    if (effectivePage !== 'dashboard') {
      lastTracked.current = '';
      return;
    }
    const key = `${effectivePage}|${state.countryCode}|${state.industry}`;
    if (lastTracked.current === key) return;
    const t = window.setTimeout(() => {
      lastTracked.current = key;
      trackAnalyticsEvent({ type: 'pageview', page: effectivePage, country: state.countryCode, industry: state.industry });
    }, 250);
    return () => window.clearTimeout(t);
  }, [effectivePage, state.countryCode, state.industry]);
  // 第一百八十四轮（Eason）：分析页（价格走势/量价走势/定价推演）共享同一页面
  // 壳（页头+筛选条+滚动容器）——页内切换只换图表主体，不再整页重挂载（顶部
  // 筛选器不刷新）；非分析页仍按页 key 重挂载播淡入。
  // 2026-11-27（演进版退场）：大盘走势 / 量价预测两页下线，不再在分析壳内渲染。
  const analysis = effectivePage === 'dashboard';
  const draftLoading = analysis && canDraft && isServiceMode() && scopeTransitioning && desiredScope === 'draft';
  const draftFallbackFailed = analysis && canDraft && draftPreview && scopeSwitchFailed && loadedScope !== 'draft';
  const showDraftBanner = analysis && canDraft && (
    draftLoading
    || draftFallbackFailed
    || (isServiceMode() ? (loadedScope === 'draft' && !scopeTransitioning) : draftPreview)
  );
  const draftBanner = showDraftBanner ? (
    <div
      data-testid="draft-preview-banner"
      role="status"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: space.sm,
        padding: `${space.xs + 2}px 20px`,
        background: color.warningSoft,
        borderBottom: `1px solid ${color.warning}`,
        color: color.warningInk,
        fontSize: fontSize.caption,
      }}
    >
      <span>
        {draftLoading
          ? '正在加载工作层待发布草稿数据，请稍候…'
          : draftFallbackFailed
            ? '待发布草稿数据加载失败，当前仍显示已发布正式看板数据'
            : '待发布预检视角 · 当前预览的是工作层草稿数据（含未发布修改），正式看板访客尚未看到这些变更'}
      </span>
      <div style={{ display: 'flex', alignItems: 'center', gap: space.xs }}>
        {draftFallbackFailed ? (
          <button
            type="button"
            data-testid="draft-preview-retry-btn"
            onClick={() => {
              setScopeSwitchFailed(false);
              void switchServerPackScope('draft')
                .then((ok) => {
                  if (!ok || getLoadedPackScope() !== 'draft') setScopeSwitchFailed(true);
                })
                .catch(() => setScopeSwitchFailed(true));
            }}
            style={{
              height: 24,
              padding: '0 10px',
              background: color.ink,
              color: color.canvas,
              border: `1px solid ${color.ink}`,
              borderRadius: radius.pill,
              font: 'inherit',
              fontSize: fontSize.caption,
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            重试预检
          </button>
        ) : (
          <button
            type="button"
            data-testid="draft-preview-publish-btn"
            onClick={() => window.dispatchEvent(new CustomEvent(OPEN_PUBLISH_MODAL_EVENT))}
            disabled={draftLoading}
            style={{
              height: 24,
              padding: '0 10px',
              background: color.ink,
              color: color.canvas,
              border: `1px solid ${color.ink}`,
              borderRadius: radius.pill,
              font: 'inherit',
              fontSize: fontSize.caption,
              fontWeight: 600,
              cursor: draftLoading ? 'not-allowed' : 'pointer',
              opacity: draftLoading ? 0.6 : 1,
              whiteSpace: 'nowrap',
            }}
          >
            去发布到看板
          </button>
        )}
        <button
          type="button"
          data-testid="draft-preview-exit-btn"
          onClick={() => {
            setDraftPreviewUrl(false);
            setScopeSwitchFailed(false);
          }}
          style={{
            height: 24,
            padding: '0 10px',
            background: color.canvas,
            color: color.ink,
            border: `1px solid ${color.warning}`,
            borderRadius: radius.pill,
            font: 'inherit',
            fontSize: fontSize.caption,
            fontWeight: 500,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          退出预检，回正式看板
        </button>
      </div>
    </div>
  ) : null;
  return (
    <>
      <a
        className="lpl-skip-link"
        href="#lpl-main-content"
        onClick={(event) => {
          // 页面内容使用内部滚动容器；默认锚点只会移动外层窗口，无法把
          // 已滚动的看板带回顶部。显式重置容器后再把焦点交给主内容。
          event.preventDefault();
          const target = document.getElementById('lpl-main-content');
          const scroller = target?.querySelector<HTMLElement>('[data-lpl-scroll]');
          if (scroller) {
            scroller.scrollTop = 0;
            scroller.scrollLeft = 0;
          }
          target?.focus({ preventScroll: true });
          window.history.replaceState(null, '', '#lpl-main-content');
        }}
      >
        跳转到主要内容
      </a>
      {/* 回落到内置数据时的常驻提示（2026-12-04 审计修复 E-21）；没有回落时不渲染任何东西 */}
      <DataFallbackNotice />
      <div key={analysis ? 'analysis' : effectivePage} id="lpl-main-content" tabIndex={-1} className="lpl-page-fade">
        {analysis ? (
          <AnalysisShell banner={draftBanner}>
            <Dashboard />
          </AnalysisShell>
        ) : effectivePage === 'ops' ? (
          <Suspense fallback={null}>
            <OpsWorkbench />
          </Suspense>
        ) : (
          <Suspense fallback={null}>
            <Config />
          </Suspense>
        )}
      </div>
    </>
  );
}

/** 分析页共享壳（第一百八十四轮）：页头、顶部筛选条、滚动容器与回滚按钮只挂载
 *  一次，价格走势/量价走势（定价推演就绪后同）在壳内换主体——切页签不再触发
 *  筛选器刷新（原各页自带壳，切换即整页重挂）。滚动容器原属价格看板页（第五十
 *  四轮的顶部居中 ↑ 回滚按钮随迁，量价页同样生效）。 */
function AnalysisShell({ children, banner }: { children: ReactNode; banner?: ReactNode }) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [showTop, setShowTop] = useState(false);
  const onScroll = (): void => setShowTop((rootRef.current?.scrollTop ?? 0) > 140);
  useEffect(() => {
    const root = rootRef.current;
    root?.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => root?.removeEventListener('scroll', onScroll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div ref={rootRef} id="lpl-analysis-scroll" className="lpl-analysis-shell" data-lpl-scroll style={{ height: '100%', overflowX: 'auto', overflowY: 'auto', background: color.canvasSoft }}>
      {/* 右下角圆形 ↑：滚过筛选器后浮现，点击回滚顶部，不遮挡图表与时间轴 */}
      {showTop && (
        <button
          title="回到筛选器"
          aria-label="返回筛选器顶部"
          aria-controls="lpl-analysis-scroll"
          className="lpl-scroll-top"
          onClick={() => {
            if (rootRef.current) rootRef.current.scrollTop = 0; // IAB 环境 scrollTo() 无效，直接赋值
          }}
          style={{
            position: 'fixed',
            bottom: 24,
            right: 24,
            zIndex: 60,
            width: 34,
            height: 34,
            borderRadius: '50%',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: color.canvas,
            border: `1px solid ${color.hairlineStrong}`,
            boxShadow: shadow.l2,
            color: color.body,
            cursor: 'pointer',
          }}
        >
          <ArrowUpOutlined style={{ fontSize: 14 }} />
        </button>
      )}
      <SlotUiProvider>
      <div style={{ minHeight: '100%', display: 'flex', flexDirection: 'column' }}>
        {/* 顶栏 52px（共享 PageHeader） */}
        <PageHeader />
        {banner}
        {/* 分析对象与当前对比口径；showTime = 时间筛选簇（第一百三十一轮波2上移） */}
        <FilterBar showTime showPlatform={false} />
        <main className="lpl-analysis-main">{children}</main>
        <OnboardingTour />
      </div>
      </SlotUiProvider>
    </div>
  );
}
