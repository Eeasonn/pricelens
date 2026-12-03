// ============================================================
// 数据管理台（Direction B · 矩阵全景台）：
// 页头下左侧 196px 精简分组导航轨（窄屏 <900px 自动折为顶部横向换行条）：
//  · 日常维护：产品覆盖 · 竞品对标 · 大促档期 · 价格明细
//  · 基础配置：国家与基础表 · 对比品牌顺序
//  · 运营与安全（仅服务器模式 & admin）：访问运营 · 账号与权限 · 备份恢复
// 保留 ?s= URL 同步、confirmLeave 离开守卫、lazyAdmin 自愈加载、ADMIN_SECTIONS 导出。
// operator 可访问日常维护与基础配置，运营与安全组仅对 admin 展示。
// ============================================================
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ConfigProvider, Spin, Tooltip } from 'antd';
import FluidRailTooltip from '../components/leibox/FluidRailTooltip';
import {
  AppstoreOutlined,
  BarChartOutlined,
  CalendarOutlined,
  DatabaseOutlined,
  HistoryOutlined,
  OrderedListOutlined,
  SwapOutlined,
  TableOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import PageHeader from '../components/PageHeader';
import {
  canAccessAdmin,
  canEditConfig,
  canManageUsers,
  canRestoreBackups,
  canViewAnalytics,
  isStaticReadOnly,
  useRole,
} from '../access/role';
import { trackAnalyticsEvent } from '../data/adminApi';
import { color, space } from '../theme/tokens';
import { StaticNotice } from './admin/adminUi';
import { lazyAdmin } from './admin/adminChunks';
import type { PriceFilters } from './admin/PriceDetailPage';
import { confirmLeave } from '../state/PageContext';
import { writeUrlPatch } from '../state/urlSync';
import './admin/adminShell.css';

const ProductTreePage = lazyAdmin(() => import('./admin/ProductTreePage'));
const BenchmarkPage = lazyAdmin(() => import('./admin/BenchmarkPage'));
const PromoPage = lazyAdmin(() => import('./admin/PromoPage'));
const PriceDetailPage = lazyAdmin(() => import('./admin/PriceDetailPage'));
const MasterTablesPage = lazyAdmin(() => import('./admin/MasterTablesPage'));
const BrandOrderPage = lazyAdmin(() => import('./admin/BrandOrderPage'));
const AnalyticsPage = lazyAdmin(() => import('./admin/AnalyticsPage'));
const UsersPage = lazyAdmin(() => import('./admin/UsersPage'));
const BackupsPage = lazyAdmin(() => import('./admin/BackupsPage'));

export const ADMIN_SECTIONS = [
  { key: 'tree', label: '产品覆盖', group: 'daily' },
  { key: 'benchmark', label: '竞品对标', group: 'daily' },
  { key: 'promo', label: '大促档期', group: 'daily' },
  { key: 'price', label: '价格明细', group: 'daily' },
  { key: 'master', label: '国家与基础表', group: 'config' },
  { key: 'brands', label: '对比品牌顺序', group: 'config' },
  { key: 'analytics', label: '访问运营', group: 'ops' },
  { key: 'users', label: '账号与权限', group: 'ops' },
  { key: 'backups', label: '备份恢复', group: 'ops' },
] as const;

export type AdminSection = (typeof ADMIN_SECTIONS)[number]['key'];
type NavGroupKey = (typeof ADMIN_SECTIONS)[number]['group'];

const GROUP_LABELS: Record<NavGroupKey, string> = {
  daily: '日常维护',
  config: '基础配置',
  ops: '运营与安全',
};

const GROUP_ORDER: NavGroupKey[] = ['daily', 'config', 'ops'];

const SECTION_ICONS: Record<AdminSection, ReactNode> = {
  tree: <AppstoreOutlined style={{ fontSize: 13 }} />,
  benchmark: <SwapOutlined style={{ fontSize: 13 }} />,
  promo: <CalendarOutlined style={{ fontSize: 13 }} />,
  price: <TableOutlined style={{ fontSize: 13 }} />,
  master: <DatabaseOutlined style={{ fontSize: 13 }} />,
  brands: <OrderedListOutlined style={{ fontSize: 13 }} />,
  analytics: <BarChartOutlined style={{ fontSize: 13 }} />,
  users: <TeamOutlined style={{ fontSize: 13 }} />,
  backups: <HistoryOutlined style={{ fontSize: 13 }} />,
};

/** ?s= 参数 → 分区。旧链接的 io / clean 已并入「价格明细」合并页；未知值落产品覆盖 */
function resolveSection(s: string | null | undefined): AdminSection | null {
  const v = (s ?? '').trim();
  if (v === 'io' || v === 'clean') return 'price';
  return ADMIN_SECTIONS.some((x) => x.key === v) ? (v as AdminSection) : null;
}

function initialSection(): AdminSection {
  try {
    return resolveSection(new URLSearchParams(window.location.search).get('s')) ?? 'tree';
  } catch {
    return 'tree';
  }
}

const RAIL_COLLAPSED_KEY = 'LPL3.admin.railCollapsed';

function readRailCollapsed(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(RAIL_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

/** 侧边栏伸缩图标（常见面板收起/展开造型；内部箭头随折叠态平滑旋转 180°） */
function SidebarToggleIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" strokeWidth="1.25" />
      <line x1="5.5" y1="2.5" x2="5.5" y2="13.5" stroke="currentColor" strokeWidth="1.25" />
      <g className="lpl-admin-rail-toggle-arrow" style={{ transformOrigin: '10.25px 8px' }}>
        <path d="M11.2 5.8L8.9 8L11.2 10.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  );
}

export default function Config() {
  const role = useRole();
  const canEdit = canEditConfig(role);
  const staticRO = isStaticReadOnly();
  const allowAnalytics = canViewAnalytics(role);
  const allowUsers = canManageUsers(role);
  const allowBackups = canRestoreBackups(role);
  const [railCollapsed, setRailCollapsed] = useState<boolean>(readRailCollapsed);
  const [fluidIndex, setFluidIndex] = useState<number>(-1);
  const [fluidVisible, setFluidVisible] = useState<boolean>(false);
  const [fluidRects, setFluidRects] = useState<{ top: number; left: number; height: number }[]>([]);
  const railBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const hideTipTimer = useRef<number>(0);

  const measureFluidRects = (): void => {
    const rects = visibleSections.map((s) => {
      const el = railBtnRefs.current.get(s.key);
      if (!el) return { top: 0, left: 0, height: 32 };
      const r = el.getBoundingClientRect();
      return { top: r.top, left: r.left, height: r.height };
    });
    setFluidRects(rects);
  };

  const showFluidTip = (key: AdminSection): void => {
    if (!railCollapsed) return;
    window.clearTimeout(hideTipTimer.current);
    const idx = visibleSections.findIndex((x) => x.key === key);
    if (idx < 0) return;
    measureFluidRects();
    setFluidIndex(idx);
    setFluidVisible(true);
  };

  const leaveFluidTip = (): void => {
    window.clearTimeout(hideTipTimer.current);
    hideTipTimer.current = window.setTimeout(() => setFluidVisible(false), 90);
  };

  useEffect(() => {
    if (!railCollapsed) setFluidVisible(false);
    return () => window.clearTimeout(hideTipTimer.current);
  }, [railCollapsed]);

  const toggleRail = (): void => {
    setRailCollapsed((prev) => {
      const next = !prev;
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(RAIL_COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        /* 忽略存储异常 */
      }
      return next;
    });
  };

  const visibleSections = useMemo(
    () =>
      ADMIN_SECTIONS.filter((s) => {
        if (s.key === 'analytics') return allowAnalytics;
        if (s.key === 'users') return allowUsers;
        if (s.key === 'backups') return allowBackups;
        return true;
      }),
    [allowAnalytics, allowUsers, allowBackups],
  );

  const [section, setSectionRaw] = useState<AdminSection>(initialSection);
  const [priceFilters, setPriceFilters] = useState<PriceFilters>({ 产业: '手机' });

  // 当前角色无权访问 URL 指定分区时，自动落回首个可见分区
  const activeSection: AdminSection = visibleSections.some((s) => s.key === section) ? section : visibleSections[0]?.key ?? 'tree';

  const setSection = (key: AdminSection): void => {
    setSectionRaw(key);
    writeUrlPatch({ s: key });
  };

  useEffect(() => {
    if (!canAccessAdmin(role)) return;
    trackAnalyticsEvent({ type: 'pageview', page: 'config', section: activeSection });
  }, [activeSection, role]);

  if (!canAccessAdmin(role)) {
    return (
      <div style={{ height: '100%', background: color.canvasSoft }}>
        <PageHeader />
        <main style={{ padding: space.lg, fontSize: 12, color: color.body }}>数据管理只对管理员和数据维护人员开放。</main>
      </div>
    );
  }

  const grouped = GROUP_ORDER.map((g) => ({
    key: g,
    label: GROUP_LABELS[g],
    items: visibleSections.filter((s) => s.group === g),
  })).filter((g) => g.items.length > 0);

  return (
    <div style={{ height: '100%', overflowY: 'auto', background: color.canvasSoft }} data-lpl-scroll>
      <PageHeader />
      <div className="lpl-admin-shell">
        <nav
          aria-label="数据管理分区"
          role="tablist"
          className="lpl-admin-rail"
          data-testid="admin-nav-rail"
          data-collapsed={railCollapsed ? 'true' : 'false'}
        >
          <div className="lpl-admin-rail-top">
            <Tooltip title={railCollapsed ? '展开侧边栏' : '收起侧边栏'} placement="right">
              <button
                type="button"
                className="lpl-admin-rail-toggle"
                data-testid="admin-rail-toggle"
                aria-label={railCollapsed ? '展开侧边栏' : '收起侧边栏'}
                aria-expanded={!railCollapsed}
                onClick={toggleRail}
              >
                <SidebarToggleIcon />
              </button>
            </Tooltip>
          </div>
          {grouped.map((g) => (
            <div key={g.key} className="lpl-admin-rail-group">
              <div className="lpl-admin-rail-heading">{g.label}</div>
              {g.items.map((s) => {
                const on = s.key === activeSection;
                return (
                  <button
                    key={s.key}
                    ref={(el) => {
                      if (el) railBtnRefs.current.set(s.key, el);
                      else railBtnRefs.current.delete(s.key);
                    }}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    aria-label={s.label}
                    data-testid={`admin-nav-${s.key}`}
                    className="lpl-admin-rail-item"
                    onMouseEnter={() => showFluidTip(s.key)}
                    onMouseLeave={leaveFluidTip}
                    onFocus={() => showFluidTip(s.key)}
                    onBlur={leaveFluidTip}
                    onClick={() => {
                      if (!on && confirmLeave()) setSection(s.key);
                    }}
                  >
                    <span aria-hidden style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0, color: on ? color.ink : color.mute }}>
                      {SECTION_ICONS[s.key]}
                    </span>
                    <span className="lpl-admin-rail-label">{s.label}</span>
                  </button>
                );
              })}
            </div>
          ))}
          {railCollapsed && (
            <FluidRailTooltip
              items={visibleSections.map((s) => ({ key: s.key, label: s.label }))}
              activeIndex={fluidIndex}
              anchorRects={fluidRects}
              visible={fluidVisible}
            />
          )}
        </nav>

        <main className="lpl-admin-main">
          {staticRO && <StaticNotice />}
          <ConfigProvider button={{ autoInsertSpace: false }}>
            <Suspense fallback={<Spin style={{ display: 'block', margin: `${space.xl}px auto` }} />}>
              {activeSection === 'tree' && <ProductTreePage />}
              {activeSection === 'benchmark' && <BenchmarkPage canEdit={canEdit} />}
              {activeSection === 'promo' && <PromoPage canEdit={canEdit} />}
              {activeSection === 'price' && <PriceDetailPage canEdit={canEdit} filters={priceFilters} onFiltersChange={setPriceFilters} />}
              {activeSection === 'master' && <MasterTablesPage canEdit={canEdit} />}
              {activeSection === 'brands' && <BrandOrderPage canEdit={canEdit} />}
              {activeSection === 'analytics' && allowAnalytics && <AnalyticsPage />}
              {activeSection === 'users' && allowUsers && <UsersPage />}
              {activeSection === 'backups' && allowBackups && <BackupsPage canEdit={canEdit} />}
            </Suspense>
          </ConfigProvider>
        </main>
      </div>
    </div>
  );
}
