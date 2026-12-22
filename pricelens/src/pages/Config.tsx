// ============================================================
// 数据管理台（Direction B · 矩阵全景台）：
// 页头下左侧 196px 精简分组导航轨（窄屏 <900px 自动折为顶部横向换行条）：
//  · 日常维护：产品覆盖 · 竞品对标 · 销量明细 · 大促档期 · 价格明细
//  · 基础配置：国家与基础表 · 对比品牌顺序（国家产业默认呈现已先移除配置入口，历史数据已备份）
//  · 运营与安全（仅服务器模式 & admin）：访问运营 · 反馈管理 · 账号与权限 · 备份恢复
// 保留 ?s= URL 同步、confirmLeave 离开守卫、lazyAdmin 自愈加载、ADMIN_SECTIONS 导出。
// operator 可访问日常维护与基础配置，运营与安全组仅对 admin 展示。
// ============================================================
import { productConfig, rowConfig } from '../dataModel/productConfig';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button, ConfigProvider, Spin, Tooltip } from 'antd';
import { logout } from '../auth/session';
import FluidRailTooltip from '../components/leibox/FluidRailTooltip';
import {
  AppstoreOutlined,
  BarChartOutlined,
  CalendarOutlined,
  DatabaseOutlined,
  HistoryOutlined,
  LineChartOutlined,
  MessageOutlined,
  OrderedListOutlined,
  SwapOutlined,
  TableOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import PageHeader from '../components/PageHeader';
import { hasDashboardSurface, isDataToolOnly } from '../appSurface';
import {
  canAccessAdmin,
  canEditConfig,
  canManageUsers,
  canRestoreBackups,
  canViewAnalytics,
  isStaticReadOnly,
  useRole,
} from '../access/role';
import { fetchAdjudicationProducts, fetchAdjudicationQueue, fetchAllRows, trackAnalyticsEvent } from '../data/adminApi';
import { dimProduct, dimRegion } from '../data';
import { currentPricesByGroup } from '../dataModel/tierPrice';
import { brandOfModel, ownBrand } from '../components/ProductCascader/tree';
import { color, selectSoftInk, space } from '../theme/tokens';
import { ADMIN_BADGE_EVENT, AdminProvider, StaticNotice, countryOptions, formatInt, type AdminBadgeCounts, type AdminBadgeDetail } from './admin/adminUi';
import { ADMIN_INDUSTRY_ENTRIES, DEFAULT_ADMIN_INDUSTRY, DEFAULT_ADMIN_INDUSTRY_CODE } from './admin/adminIndustries';
import { lazyAdmin } from './admin/adminChunks';
import type { PriceFilters } from './admin/PriceDetailPage';
import { confirmLeave, usePage } from '../state/PageContext';
import { useConfigVersion } from '../state/benchmark';
import { useFilters } from '../state/FiltersContext';
import type { Industry } from '../dataModel/types';
import type { FeedbackFilters } from '../feedback/schema';
import { writeUrlPatch } from '../state/urlSync';
import { observeUrlWrites, restoreAfterCanceledNavigation } from '../state/urlPatch';
import DataHealthBanner from './admin/DataHealthBanner';
import './admin/adminShell.css';

const ProductTreePage = lazyAdmin(() => import('./admin/ProductTreePage'));
const BenchmarkPage = lazyAdmin(() => import('./admin/BenchmarkPage'));
const SalesDetailPage = lazyAdmin(() => import('./admin/SalesDetailPage'));
const PromoPage = lazyAdmin(() => import('./admin/PromoPage'));
const PriceDetailPage = lazyAdmin(() => import('./admin/PriceDetailPage'));
const MasterTablesPage = lazyAdmin(() => import('./admin/MasterTablesPage'));
const BrandOrderPage = lazyAdmin(() => import('./admin/BrandOrderPage'));
const AnalyticsPage = lazyAdmin(() => import('./admin/AnalyticsPage'));
const FeedbackPage = lazyAdmin(() => import('./admin/FeedbackPage'));
const UsersPage = lazyAdmin(() => import('./admin/UsersPage'));
const BackupsPage = lazyAdmin(() => import('./admin/BackupsPage'));

export const ADMIN_SECTIONS = [
  { key: 'tree', label: '产品覆盖', group: 'daily' },
  { key: 'benchmark', label: '竞品对标', group: 'daily' },
  { key: 'sales', label: '销量明细', group: 'daily' },
  { key: 'promo', label: '大促档期', group: 'daily' },
  { key: 'price', label: '价格明细', group: 'daily' },
  { key: 'master', label: '国家与基础表', group: 'config' },
  { key: 'brands', label: '对比品牌顺序', group: 'config' },
  { key: 'analytics', label: '访问运营', group: 'ops' },
  { key: 'feedback', label: '反馈管理', group: 'ops' },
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
  sales: <LineChartOutlined style={{ fontSize: 13 }} />,
  promo: <CalendarOutlined style={{ fontSize: 13 }} />,
  price: <TableOutlined style={{ fontSize: 13 }} />,
  master: <DatabaseOutlined style={{ fontSize: 13 }} />,
  brands: <OrderedListOutlined style={{ fontSize: 13 }} />,
  analytics: <BarChartOutlined style={{ fontSize: 13 }} />,
  feedback: <MessageOutlined style={{ fontSize: 13 }} />,
  users: <TeamOutlined style={{ fontSize: 13 }} />,
  backups: <HistoryOutlined style={{ fontSize: 13 }} />,
};

/** ?s= 参数 → 分区。旧链接的 io / clean / cleaner 已收窄或并入「价格明细」；未知值落产品覆盖 */
function resolveSection(s: string | null | undefined): AdminSection | null {
  const v = (s ?? '').trim();
  if (v === 'io' || v === 'clean' || v === 'cleaner') return 'price';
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
  const { go } = usePage();
  const role = useRole();
  const canEdit = canEditConfig(role);
  const staticRO = isStaticReadOnly();
  const allowFeedback = !staticRO && role === 'admin' && canAccessAdmin(role);
  const allowAnalytics = canViewAnalytics(role);
  const allowUsers = canManageUsers(role);
  const allowBackups = canRestoreBackups(role);
  const [railCollapsed, setRailCollapsed] = useState<boolean>(readRailCollapsed);
  const [fluidIndex, setFluidIndex] = useState<number>(-1);
  const [fluidVisible, setFluidVisible] = useState<boolean>(false);
  const [fluidRects, setFluidRects] = useState<{ top: number; left: number; height: number }[]>([]);
  const railBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const hideTipTimer = useRef<number>(0);

  const visibleSections = useMemo(
    () =>
      ADMIN_SECTIONS.filter((s) => {
        if (s.key === 'analytics') return allowAnalytics;
        if (s.key === 'feedback') return allowFeedback;
        if (s.key === 'users') return allowUsers;
        if (s.key === 'backups') return allowBackups;
        return true;
      }),
    [allowAnalytics, allowUsers, allowBackups, allowFeedback],
  );

  const fluidItems = useMemo(
    () => visibleSections.map((s) => ({ key: s.key, label: s.label })),
    [visibleSections],
  );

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

  const { state: dashFilters } = useFilters();
  const configVersion = useConfigVersion();
  const [adminScope, setAdminScope] = useState<{ countryCode: string; industry: Industry }>(() => {
    let deepCc: string | undefined;
    let deepIndCode: Industry | undefined;
    try {
      const sp = new URLSearchParams(window.location.search);
      const rawCc = (sp.get('cc') ?? '').trim();
      const rawInd = (sp.get('industry') ?? sp.get('ind') ?? '').trim();
      const histDl =
        window.history.state && typeof window.history.state === 'object'
          ? (window.history.state as { plPriceDeepLink?: { filters?: PriceFilters } }).plPriceDeepLink
          : undefined;
      const candidateCc = rawCc || histDl?.filters?.国家编码 || '';
      if (candidateCc && dimRegion.some((r) => r.enabled && r.country_code === candidateCc)) {
        deepCc = candidateCc;
      }
      const candidateInd = rawInd || histDl?.filters?.产业 || '';
      if (candidateInd) {
        const hit = ADMIN_INDUSTRY_ENTRIES.find(([code, label]) => code === candidateInd || label === candidateInd);
        if (hit) deepIndCode = hit[0];
      }
    } catch {
      /* 测试环境无 window 忽略 */
    }
    const validCc =
      deepCc ??
      (dimRegion.some((r) => r.enabled && r.country_code === dashFilters.countryCode)
        ? dashFilters.countryCode
        : [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? 'RU');
    const validIndustry =
      deepIndCode ??
      (ADMIN_INDUSTRY_ENTRIES.some(([code]) => code === dashFilters.industry)
        ? dashFilters.industry
        : DEFAULT_ADMIN_INDUSTRY_CODE);
    return { countryCode: validCc, industry: validIndustry };
  });

  // 国家默认平台保存删除或改码后，若当前管理范围的国家编码已不在启用国家列表中，自动回退到首个启用国家
  useEffect(() => {
    const opts = countryOptions();
    if (opts.length > 0 && !opts.some((o) => o.value === adminScope.countryCode)) {
      setAdminScope((prev) =>
        opts.some((o) => o.value === prev.countryCode) ? prev : { ...prev, countryCode: opts[0].value },
      );
    }
  }, [configVersion, adminScope.countryCode]);

  const [section, setSectionRaw] = useState<AdminSection>(initialSection);
  const [inboxFilters, setInboxFilters] = useState<FeedbackFilters>();
  const sectionRef = useRef<AdminSection>(section);
  sectionRef.current = section;
  const lastSectionHrefRef = useRef<string>(typeof window !== 'undefined' ? window.location.href : '');
  const [priceFilters, setPriceFilters] = useState<PriceFilters>(() => {
    let deepCc: string | undefined;
    try {
      const rawCc = (new URLSearchParams(window.location.search).get('cc') ?? '').trim();
      const histCc =
        window.history.state && typeof window.history.state === 'object'
          ? (window.history.state as { plPriceDeepLink?: { filters?: PriceFilters } }).plPriceDeepLink?.filters?.国家编码
          : undefined;
      if (rawCc) deepCc = rawCc;
      else if (histCc) deepCc = histCc;
    } catch {
      /* 测试环境无 window 忽略 */
    }
    return {
      国家编码: deepCc ?? adminScope.countryCode,
      产业: ADMIN_INDUSTRY_ENTRIES.find(([code]) => code === adminScope.industry)?.[1] ?? DEFAULT_ADMIN_INDUSTRY,
    };
  });
  const updateAdminScope = (patch: Partial<{ countryCode: string; industry: Industry }>): void => {
    setAdminScope((prev) => ({
      countryCode: patch.countryCode ?? prev.countryCode,
      industry: patch.industry ?? prev.industry,
    }));
    setPriceFilters((prev) => {
      let next = prev;
      if (patch.countryCode !== undefined && prev.国家编码 !== patch.countryCode) {
        next = { ...next, 国家编码: patch.countryCode || undefined };
      }
      if (patch.industry) {
        const zh = ADMIN_INDUSTRY_ENTRIES.find(([code]) => code === patch.industry)?.[1];
        if (zh && next.产业 !== zh) next = { ...next, 产业: zh };
      }
      return next;
    });
  };
  const [badges, setBadges] = useState<AdminBadgeCounts>({});
  const priceBadgeReqSeqRef = useRef(0);
  const benchBadgeReqSeqRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 全局价格异常角标（查询不带国家/产业过滤）：仅在挂载、数据版本变更或显式 refresh 时拉取，切本地 adminScope 不重拉
  const fetchPriceSpreadBadge = useCallback((): void => {
    if (staticRO || !canAccessAdmin(role)) return;
    const seq = ++priceBadgeReqSeqRef.current;
    void Promise.resolve()
      .then(() =>
        typeof fetchAdjudicationProducts === 'function'
          ? Promise.resolve(fetchAdjudicationProducts({ limit: 1 })).catch(() => null)
          : null,
      )
      .then(async (prodRes) => {
        if (!mountedRef.current || seq !== priceBadgeReqSeqRef.current) return;
        if (prodRes && typeof prodRes.counts?.all === 'number' && prodRes.counts.all > 0) {
          setBadges((prev) => ({ ...prev, priceSpread: prodRes.counts.all }));
          return;
        }
        const res = await fetchAdjudicationQueue({ queue: 'outlier', limit: 1 });
        if (!mountedRef.current || seq !== priceBadgeReqSeqRef.current) return;
        if (res?.queueCounts) {
          const coreCount = (res.queueCounts.gap ?? 0) + (res.queueCounts.mom ?? 0) + (res.queueCounts.outlier ?? 0);
          setBadges((prev) => ({ ...prev, priceSpread: coreCount }));
        } else if (prodRes && typeof prodRes.counts?.all === 'number') {
          setBadges((prev) => ({ ...prev, priceSpread: prodRes.counts.all }));
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staticRO, role, configVersion]);

  const fetchBenchUnpairedBadge = useCallback((): void => {
    if (staticRO || !canAccessAdmin(role)) return;
    const seq = ++benchBadgeReqSeqRef.current;
    void Promise.resolve()
      .then(() => fetchAllRows('对标表'))
      .then((r) => {
        if (!mountedRef.current || seq !== benchBadgeReqSeqRef.current || !r?.rows) return;
        const cc =
          adminScope.countryCode ||
          ([...dimRegion].filter((x) => x.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? '');
        const ind = adminScope.industry || DEFAULT_ADMIN_INDUSTRY_CODE;
        if (!cc) return;
        const ob = ownBrand();
        const byGroup = currentPricesByGroup(ind, cc);
        const norm = (s: string): string => (s ?? '').replace(/\s+/g, '');
        const byRomram = new Map<string, (typeof dimProduct)[number]>();
        for (const p of dimProduct) {
          const k = `${p.model_id}|${norm(p.romram)}`;
          if (!byRomram.has(k)) byRomram.set(k, p);
        }
        const paired = new Set<string>();
        for (const row of r.rows) {
          if (row['国家'] === cc && (row['主品牌'] ?? '') === ob) {
            paired.add(JSON.stringify([row['主型号'] ?? '', ...rowConfig(row, '主')]));
          }
        }
        let unpaired = 0;
        for (const entry of byGroup.values()) {
          if (brandOfModel(entry.sel.modelId) !== ob) continue;
          const p = byRomram.get(`${entry.sel.modelId}|${norm(entry.sel.romram)}`);
          const key = `${p?.model_name ?? ''}\u001f${(p?.cat1 ?? '').trim()}\u001f${(p?.cat2 ?? '').trim()}`;
          if (!paired.has(key)) unpaired += 1;
        }
        setBadges((prev) => ({ ...prev, benchUnpaired: unpaired }));
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staticRO, role, adminScope.countryCode, adminScope.industry, configVersion]);

  // 监听子页（价格裁决台 / 竞品对标矩阵 / 备份恢复 / 清洗工具）发出的实时待办计数更新与强制重拉请求
  useEffect(() => {
    const onBadge = (e: Event): void => {
      const detail = (e as CustomEvent<AdminBadgeDetail>).detail;
      if (!detail || typeof detail !== 'object') return;
      const patch: AdminBadgeCounts = {};
      let hasPatch = false;
      if ('priceSpread' in detail) {
        patch.priceSpread = detail.priceSpread;
        hasPatch = true;
      }
      if ('benchUnpaired' in detail) {
        patch.benchUnpaired = detail.benchUnpaired;
        hasPatch = true;
      }
      if (hasPatch) {
        setBadges((prev) => ({ ...prev, ...patch }));
      }
      if (detail.refresh) {
        fetchPriceSpreadBadge();
        fetchBenchUnpairedBadge();
      }
    };
    window.addEventListener(ADMIN_BADGE_EVENT, onBadge);
    return () => window.removeEventListener(ADMIN_BADGE_EVENT, onBadge);
  }, [fetchPriceSpreadBadge, fetchBenchUnpairedBadge]);

  useEffect(() => {
    fetchPriceSpreadBadge();
    return () => {
      priceBadgeReqSeqRef.current += 1;
    };
  }, [fetchPriceSpreadBadge]);

  useEffect(() => {
    fetchBenchUnpairedBadge();
    return () => {
      benchBadgeReqSeqRef.current += 1;
    };
  }, [fetchBenchUnpairedBadge]);

  // 当前角色无权访问 URL 指定分区时，自动落回首个可见分区
  const activeSection: AdminSection = visibleSections.some((s) => s.key === section) ? section : visibleSections[0]?.key ?? 'tree';
  // 地址栏与实际显示的分区对不上时同步（2026-12-04 审计修复 E-48：?s=abc / ?s=users（无权）回落之后，
  // 地址栏仍写着原值）。旧链接的 ?s=io / clean 与「价格明细」同义，不改写
  useEffect(() => {
    if (!canAccessAdmin(role)) return;
    if (visibleSections.length === 0) return;
    try {
      const raw = new URLSearchParams(window.location.search).get('s');
      if (raw && resolveSection(raw) !== activeSection) {
        const prevState = window.history.state;
        writeUrlPatch({ s: activeSection });
        if (prevState != null && window.history.state == null) {
          window.history.replaceState(prevState, '', window.location.href);
        }
      }
      lastSectionHrefRef.current = window.location.href;
    } catch {
      /* 无 window（测试）忽略 */
    }
  }, [activeSection, visibleSections, role]);

  useEffect(() => {
    const unsubscribe = observeUrlWrites((href) => { lastSectionHrefRef.current = href; });
    const onPopState = (event: PopStateEvent): void => {
      try {
        const sp = new URLSearchParams(window.location.search);
        if (sp.get('p') === 'ops' || (sp.get('p') !== 'config' && !isDataToolOnly())) return;
        const next = resolveSection(sp.get('s')) ?? 'tree';
        if (next === sectionRef.current) {
          lastSectionHrefRef.current = window.location.href;
          return;
        }
        if (!confirmLeave()) {
          if (lastSectionHrefRef.current) {
            restoreAfterCanceledNavigation(lastSectionHrefRef.current);
            event.stopImmediatePropagation();
          }
          return;
        }
        lastSectionHrefRef.current = window.location.href;
        setSectionRaw(next);
      } catch {
        /* 忽略 */
      }
    };
    window.addEventListener('popstate', onPopState, true);
    return () => {
      unsubscribe();
      window.removeEventListener('popstate', onPopState, true);
    };
  }, []);

  const setSection = (key: AdminSection): void => {
    setSectionRaw(key);
    writeUrlPatch(isDataToolOnly() ? { s: key } : { p: 'config', s: key }, { push: true });
    if (typeof window !== 'undefined') lastSectionHrefRef.current = window.location.href;
  };

  /** 分区标签的键盘切换（2026-12-04 审计 C-32，WAI-ARIA tabs 模式）：← → ↑ ↓ 在可见分区里循环，Home / End 到首尾。
   *  焦点移到哪个标签就切到哪个分区——和鼠标点它走同一个入口（先过离开守卫，再切换并写回 ?s=）；
   *  守卫没过（用户取消离开）时焦点也不动。 */
  const onTablistKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    const target = e.target as HTMLElement | null;
    if (target?.getAttribute('role') !== 'tab') return;
    const keys = visibleSections.map((s) => s.key);
    const cur = keys.indexOf(activeSection);
    if (cur < 0 || keys.length === 0) return;
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (cur + 1) % keys.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (cur - 1 + keys.length) % keys.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = keys.length - 1;
    else return;
    e.preventDefault();
    if (next === cur) return;
    if (!confirmLeave()) return;
    const key = keys[next];
    setSection(key);
    railBtnRefs.current.get(key)?.focus();
  };

  useEffect(() => {
    if (!canAccessAdmin(role)) return;
    trackAnalyticsEvent({ type: 'pageview', page: 'config', section: activeSection });
  }, [activeSection, role]);

  if (!canAccessAdmin(role)) {
    return (
      <AdminProvider>
        <div style={{ height: '100%', background: color.canvasSoft }}>
          <PageHeader />
          <main style={{ padding: space.lg, fontSize: 12, color: color.body, display: 'flex', alignItems: 'center', gap: space.md, flexWrap: 'wrap' }}>
            <span>数据管理只对管理员和数据维护人员开放。</span>
            {hasDashboardSurface() && (
              <Button size="small" data-testid="config-back-dashboard-btn" onClick={() => go('dashboard')}>
                返回看板
              </Button>
            )}
            <Button size="small" type="primary" data-testid="config-admin-login-btn" onClick={() => void logout()}>
              管理员登录
            </Button>
          </main>
        </div>
      </AdminProvider>
    );
  }

  const grouped = GROUP_ORDER.map((g) => ({
    key: g,
    label: GROUP_LABELS[g],
    items: visibleSections.filter((s) => s.group === g),
  })).filter((g) => g.items.length > 0);

  return (
    <div style={{ height: '100%', overflowY: 'auto', background: color.canvas }} data-lpl-scroll>
      <div style={{ position: 'sticky', top: 0, zIndex: 40, background: color.canvas }}>
        <PageHeader feedbackContext={{
          page: 'config',
          section: activeSection,
          filters: activeSection === 'price' ? {
            country: priceFilters.国家编码, industry: priceFilters.产业,
            brands: priceFilters.品牌 ? [priceFilters.品牌] : undefined,
            products: priceFilters.型号 ? [[priceFilters.型号, priceFilters.配置1].filter(Boolean).join(' ')] : undefined,
            platforms: priceFilters.平台 ? [priceFilters.平台] : undefined,
            start: priceFilters.weekFrom?.replace('W', ''), end: priceFilters.weekTo?.replace('W', ''),
          } : activeSection === 'feedback' ? inboxFilters
            : visibleSections.find(s => s.key === activeSection)?.group === 'ops' ? undefined : {
            country: adminScope.countryCode,
            industry: ADMIN_INDUSTRY_ENTRIES.find(([code]) => code === adminScope.industry)?.[1],
          },
        }} />
      </div>
      <div className="lpl-admin-shell">
        <nav
          aria-label="数据管理分区"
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
          {/* tablist 里只有分区标签（折叠按钮、分组标题都在 role=group / tablist 之外或对读屏隐藏）：
              结构与 <main> 里的 tabpanel 通过 id / aria-controls / aria-labelledby 互相关联 */}
          <div role="tablist" aria-label="数据管理分区" className="lpl-admin-rail-tabs" onKeyDown={onTablistKeyDown}>
          {grouped.map((g) => (
            <div key={g.key} role="group" aria-label={g.label} className="lpl-admin-rail-group">
              <div className="lpl-admin-rail-heading" aria-hidden>{g.label}</div>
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
                    id={`admin-tab-${s.key}`}
                    aria-selected={on}
                    aria-controls="admin-tabpanel"
                    tabIndex={on ? 0 : -1}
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
                    <span aria-hidden style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0, color: on ? selectSoftInk : color.mute }}>
                      {SECTION_ICONS[s.key]}
                    </span>
                    <span className="lpl-admin-rail-label">{s.label}</span>
                    {s.key === 'price' && badges.priceSpread != null && badges.priceSpread > 0 && (
                      <span className="lpl-admin-rail-badge is-err" data-testid="admin-badge-price">
                        {formatInt(badges.priceSpread)}
                      </span>
                    )}
                    {s.key === 'benchmark' && badges.benchUnpaired != null && badges.benchUnpaired > 0 && (
                      <span className="lpl-admin-rail-badge" data-testid="admin-badge-benchmark">
                        未配 {formatInt(badges.benchUnpaired)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
          </div>
          {railCollapsed && (
            <FluidRailTooltip
              items={fluidItems}
              activeIndex={fluidIndex}
              anchorRects={fluidRects}
              visible={fluidVisible}
            />
          )}
        </nav>

        <AdminProvider>
          <main className="lpl-admin-main">
            {staticRO && <StaticNotice />}
            {!staticRO && (
              <DataHealthBanner
                canEdit={canEdit}
                onNavigateTree={() => {
                  if (activeSection === 'tree') return;
                  if (!confirmLeave()) return;
                  setSection('tree');
                }}
              />
            )}
            {/* 当前分区的面板：aria-labelledby 指向选中的那个标签；可聚焦，分区内容里没有可聚焦元素时键盘也进得来 */}
            <div role="tabpanel" id="admin-tabpanel" className="lpl-admin-tabpanel" aria-labelledby={`admin-tab-${activeSection}`} tabIndex={0}>
            <ConfigProvider button={{ autoInsertSpace: false }}>
              <Suspense fallback={<Spin style={{ display: 'block', margin: `${space.xl}px auto` }} />}>
                {activeSection === 'tree' && (
                  <ProductTreePage
                    scopeCountry={adminScope.countryCode}
                    scopeIndustry={adminScope.industry}
                    onScopeChange={updateAdminScope}
                  />
                )}
                {activeSection === 'benchmark' && (
                  <BenchmarkPage
                    canEdit={canEdit}
                    scopeCountry={adminScope.countryCode}
                    scopeIndustry={adminScope.industry}
                    onScopeChange={updateAdminScope}
                  />
                )}
                {activeSection === 'sales' && (
                  <SalesDetailPage
                    canEdit={canEdit}
                    scopeCountry={adminScope.countryCode}
                    scopeIndustry={adminScope.industry}
                    onScopeChange={updateAdminScope}
                  />
                )}
                {activeSection === 'promo' && (
                  <PromoPage
                    canEdit={canEdit}
                    scopeCountry={adminScope.countryCode}
                    scopeIndustry={adminScope.industry}
                    onScopeChange={updateAdminScope}
                  />
                )}
                {activeSection === 'price' && (
                  <PriceDetailPage
                    canEdit={canEdit}
                    filters={priceFilters}
                    onFiltersChange={setPriceFilters}
                    scope={adminScope}
                    onScopeChange={updateAdminScope}
                    onNavigateSection={(sec) => {
                      const target = resolveSection(sec) ?? 'tree';
                      if (target === activeSection) return;
                      if (!confirmLeave()) return;
                      setSection(target);
                    }}
                  />
                )}
                {activeSection === 'master' && (
                  <MasterTablesPage
                    canEdit={canEdit}
                    scopeCountry={adminScope.countryCode}
                    scopeIndustry={adminScope.industry}
                    onScopeChange={updateAdminScope}
                  />
                )}
                {activeSection === 'brands' && (
                  <BrandOrderPage
                    canEdit={canEdit}
                    scopeCountry={adminScope.countryCode}
                    scopeIndustry={adminScope.industry}
                    onScopeChange={updateAdminScope}
                  />
                )}
                {activeSection === 'analytics' && allowAnalytics && <AnalyticsPage />}
                {activeSection === 'feedback' && allowFeedback && <FeedbackPage onFiltersChange={setInboxFilters} />}
                {activeSection === 'users' && allowUsers && <UsersPage />}
                {activeSection === 'backups' && allowBackups && <BackupsPage canEdit={canEdit} />}
              </Suspense>
            </ConfigProvider>
            </div>
          </main>
        </AdminProvider>
      </div>
    </div>
  );
}
