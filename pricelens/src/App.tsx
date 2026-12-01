import { useEffect, useRef, useState, type ReactNode } from 'react';
import { App as AntdApp, Button, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { ArrowUpOutlined } from '@ant-design/icons';
import { usePage, PageProvider } from './state/PageContext';
import { FiltersProvider, useFilters } from './state/FiltersContext';
import { OverviewViewProvider } from './state/OverviewViewContext';
import { scopeLabels } from './dataModel/scope';
import Overview from './pages/Overview';
import Dashboard from './pages/Dashboard';
import VolumePrice from './pages/VolumePrice';
import PricingPage from './pages/pricing/PricingPage';
import Config from './pages/Config';
import AlertsPage from './pages/AlertsPage';
import PageHeader from './components/PageHeader';
import FilterBar from './components/FilterBar';
import { SlotUiProvider } from './components/ProductPicker/slotUi';
import { ChartContentProvider } from './state/chartContent';
// 2026-11-27 演进版退场：Agent 栈只剩稳定线实现（agent-stable 内核 + CopilotStable
// 面板，经 state/AgentContext 的 Provider 与上下文取值）。迭代线（src/agent +
// components/Copilot）与按构建通道切换的门面已随双通道一并删除。
import { AgentProvider } from './state/AgentContext';
import AgentPanel from './components/CopilotStable/AgentPanel';
import { color, font, shadow, space } from './theme/tokens';
import AppErrorBoundary from './components/AppErrorBoundary';
import { BRAND_NAME } from './components/PriceAgentMark';
// 登录门（2026-11-28 Eason）：固定账号密码 + 浏览器不关 24 小时免登录；未登录时整棵
// 数据 / 页面 Provider 不挂载（不取数、不建图），与业务角色门控（access/role）无关
import LoginGate from './auth/LoginGate';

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
      <AntdApp component={false}>
        <AppErrorBoundary>
          {/* 登录门在数据 Provider 之外：未登录 → 只有登录页；登录后 children 首次挂载 */}
          <LoginGate>
            <PageProvider>
              <FiltersProvider>
                {/* Agent Provider 挂在整棵分析树外层：页头入口（AgentLauncher /
                    PriceTrendSearch）、面板（CopilotStable）与页面消费者（AlertsPage）
                    都从同一个上下文取值。 */}
                <AgentProvider>
                  <OverviewViewProvider>
                    <ChartContentProvider>
                      <AppBody />
                      <AgentPanel />
                    </ChartContentProvider>
                  </OverviewViewProvider>
                </AgentProvider>
              </FiltersProvider>
            </PageProvider>
          </LoginGate>
        </AppErrorBoundary>
      </AntdApp>
    </ConfigProvider>
  );
}

function AppBody() {
  const { page } = usePage();
  const { state } = useFilters();
  // 标签页标题随当前国家（index.html 的静态标题只是首帧占位；多国接入后不再是单一 R国）
  const { region, country } = scopeLabels(state);
  const pageLabel: Record<string, string> = {
    overview: '国家总览',
    dashboard: '价格走势',
    volume: '量价走势',
    pricing: '定价推演',
    config: '数据管理',
    alerts: '预警',
  };
  useEffect(() => {
    document.title = `${BRAND_NAME} · ${pageLabel[page] ?? '价格分析'} · ${region} / ${country}`;
  }, [page, region, country]);
  // 第一百八十四轮（Eason）：分析页（价格走势/量价走势/定价推演）共享同一页面
  // 壳（页头+筛选条+滚动容器）——页内切换只换图表主体，不再整页重挂载（顶部
  // 筛选器不刷新）；非分析页仍按页 key 重挂载播淡入。
  // 2026-11-27（演进版退场）：大盘走势 / 量价预测两页下线，不再在分析壳内渲染。
  const analysis = page === 'dashboard' || page === 'volume' || page === 'pricing';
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
      <div key={analysis ? 'analysis' : page} id="lpl-main-content" tabIndex={-1} className="lpl-page-fade">
        {page === 'overview' ? (
          <Overview />
        ) : analysis ? (
          <AnalysisShell>
            {page === 'volume' ? <VolumePrice /> : page === 'pricing' ? <PricingPage /> : <Dashboard />}
          </AnalysisShell>
        ) : page === 'config' ? (
          <Config />
        ) : (
          <AlertsPage />
        )}
      </div>
    </>
  );
}

/** 分析页共享壳（第一百八十四轮）：页头、顶部筛选条、滚动容器与回滚按钮只挂载
 *  一次，价格走势/量价走势（定价推演就绪后同）在壳内换主体——切页签不再触发
 *  筛选器刷新（原各页自带壳，切换即整页重挂）。滚动容器原属价格看板页（第五十
 *  四轮的顶部居中 ↑ 回滚按钮随迁，量价页同样生效）。 */
function AnalysisShell({ children }: { children: ReactNode }) {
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
      {/* 顶部居中圆形 ↑（第五十四轮追补）：滚过筛选器后浮现，点击平滑回滚筛选器 */}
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
            top: 12,
            left: '50%',
            transform: 'translateX(-50%)',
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
        {/* 顶栏 64px（共享 PageHeader，预警中心重构统一四页铬架） */}
        <PageHeader />
        {/* 分析对象与当前对比口径；showTime = 时间筛选簇（第一百三十一轮波2上移） */}
        <FilterBar showTime showPlatform={false} />
        <main style={{ flex: 1, padding: `${space.md}px ${space.lg}px ${space.lg}px`, minWidth: 0 }}>{children}</main>
      </div>
      </SlotUiProvider>
    </div>
  );
}
