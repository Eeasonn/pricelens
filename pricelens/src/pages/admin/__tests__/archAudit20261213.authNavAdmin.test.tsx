// @vitest-environment jsdom
// 2026-12-13 架构审计回归（Track 2：认证、导航 popstate、懒加载拆分与数据管理台）
// 覆盖：P0-4、P0-5、P1-7、P1-8、P1-15、P1-17、P1-18
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { useState } from 'react';
import type { DataHealthResult, ImportResult, QueryParams, TableRow } from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  serviceMode: true,
  role: 'admin' as 'admin' | 'operator' | 'viewer',
  unsavedAdmin: false,
  actualFetchServerPack: null as null | typeof import('../../../data/serviceMode').fetchServerPack,
  actualShowRefreshBanner: null as null | typeof import('../../../data/serviceMode').showRefreshBanner,
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  h.actualFetchServerPack = actual.fetchServerPack;
  h.actualShowRefreshBanner = actual.showRefreshBanner;
  return {
    ...actual,
    isServiceMode: vi.fn(() => h.serviceMode),
    hasUnsavedAdminChanges: vi.fn(() => h.unsavedAdmin),
  };
});

vi.mock('../../../access/role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../access/role')>();
  return {
    ...actual,
    useRole: vi.fn(() => h.role),
    canEditConfig: vi.fn(() => h.serviceMode && h.role !== 'viewer'),
    isStaticReadOnly: vi.fn(() => !h.serviceMode),
  };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchAllRows: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    queryTable: vi.fn(async () => ({ total: 0, rows: [], columns: actual.DISPLAY_PRICE_COLUMNS })),
    writeRows: vi.fn(async () => ({
      results: [],
      summary: { update: 1, new: 0, unchanged: 0, error: 0 },
      backupId: 'BK-ARCH-1',
    })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    importFile: vi.fn(),
    detectPriceUploadFormat: vi.fn(async () => ({ kind: 'display', targetTable: '看板价格表', matchedColumns: [] })),
    fetchImportReviewBatches: vi.fn(async () => []),
    fetchRawCommitStatus: vi.fn(async () => null),
    fetchAdjudicationProducts: vi.fn(async () => ({
      stats: { totalRows: 10, totalGroups: 5, multiGroups: 1, spreadGroups: 1, samePriceGroups: 0, adoptedGroups: 0, gapIssues: 0 },
      counts: { all: 7, outlier: 3, mom: 2, spread: 2, totalPendingWeeks: 7 },
      queue: 'all',
      total: 1,
      items: [],
    })),
    fetchAdjudicationQueue: vi.fn(async () => ({
      total: 7,
      rows: [],
      queueCounts: { outlier: 3, gap: 2, mom: 2, promo: 0, unmapped: 0 },
    })),
    fetchDataHealth: vi.fn(async () => null),
    fetchCleanCheck: vi.fn(async () => ({
      total: 0,
      counts: {},
      issues: [],
      config: { ...actual.DEFAULT_CLEAN_CONFIG },
      defaults: { ...actual.DEFAULT_CLEAN_CONFIG },
    })),
    trackAnalyticsEvent: vi.fn(),
    fetchServerInfo: vi.fn(async () => null),
  };
});

import * as adminApi from '../../../data/adminApi';
import { dimProduct, dimRegion } from '../../../data';
import { AUTH_CHANGED_EVENT, clearAuthSession, startAuthSession, stripAdminUrlParamsForViewer } from '../../../auth/session';
import LoginGate from '../../../auth/LoginGate';
import { confirmLeave, registerLeaveGuard, setLeaveGuard } from '../../../state/leaveGuard';
import { PageProvider, usePage } from '../../../state/PageContext';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import { ChartContentProvider, useChartContent } from '../../../state/chartContent';
import { CONFIG_CHANGED_EVENT } from '../../../state/lplKeys';
import { setLoadedPackScope } from '../../../data/packScope';
import { clearPickerModeSnapshots, readGroupModeSnapshot, saveGroupModeSnapshot } from '../../../components/ProductPicker/freeSelection';
import ShareViewCapsule from '../../../components/leibox/ShareViewCapsule';
import Config from '../../Config';
import { AdminProvider, DirtyBar } from '../adminUi';
import DataHealthBanner from '../DataHealthBanner';
import DefaultPresentationPage from '../DefaultPresentationPage';
import OtherTablesIO from '../ImportExportPage';
import PriceDetailPage, { type PriceFilters } from '../PriceDetailPage';
import ProductTreePage from '../ProductTreePage';
import {
  ensureAdminTreeRowsLoaded,
  getCachedAdminTreeRows,
  invalidateAdminTreeRowsCache,
  setCachedAdminTreeRows,
} from '../productTreeModel';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  if (!Element.prototype.scrollIntoView) {
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = vi.fn();
  }
});

const enabledRegions = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort);
const ccSA = enabledRegions.find((r) => r.country_code === 'SA')?.country_code ?? enabledRegions[0]?.country_code ?? 'SA';
const ccRU = enabledRegions.find((r) => r.country_code === 'RU')?.country_code ?? enabledRegions[1]?.country_code ?? 'RU';

beforeEach(() => {
  vi.clearAllMocks();
  h.serviceMode = true;
  h.role = 'admin';
  h.unsavedAdmin = false;
  setLeaveGuard(null);
  invalidateAdminTreeRowsCache();
  clearPickerModeSnapshots();
  setLoadedPackScope('published');
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
  try {
    sessionStorage.clear();
  } catch {
    /* ignore */
  }
  startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
  document.getElementById('lpl-server-refresh-banner')?.remove();
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  setLeaveGuard(null);
  invalidateAdminTreeRowsCache();
  document.getElementById('lpl-server-refresh-banner')?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('P0-4 · 浏览器前进/后退 popstate 状态还原与价格明细深链 history.state 持久化', () => {
  it('Dashboard (?c=SA&i=phone&sub=platforms) -> Admin (?p=config&cfg1=12+512GB) -> Dashboard (?c=RU&i=tablet) 后退还原 SA/phone/platforms 且不覆写 URL', async () => {
    window.history.replaceState(null, '', `/?c=${ccSA}&i=phone&sub=platforms`);

    function NavHarness() {
      const { page, go } = usePage();
      const { state, actions } = useFilters();
      const { priceSubview, setPriceSubview } = useChartContent();
      return (
        <div>
          <div data-testid="nav-state">
            {page}|{state.countryCode}|{state.industry}|{priceSubview}
          </div>
          <button type="button" data-testid="go-config" onClick={() => go('config')}>
            去管理台
          </button>
          <button type="button" data-testid="go-dash" onClick={() => go('dashboard')}>
            回看板
          </button>
          <button
            type="button"
            data-testid="switch-ru-tablet"
            onClick={() => {
              actions.set({ countryCode: ccRU, industry: 'tablet' });
              setPriceSubview('products');
            }}
          >
            切RU平板
          </button>
        </div>
      );
    }

    render(
      <PageProvider>
        <FiltersProvider>
          <ChartContentProvider>
            <NavHarness />
          </ChartContentProvider>
        </FiltersProvider>
      </PageProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('nav-state').textContent).toBe(`dashboard|${ccSA}|phone|platforms`);
    });
    const saDashboardHref = window.location.href;
    expect(saDashboardHref).toContain(`c=${ccSA}`);
    expect(saDashboardHref).toContain('sub=platforms');

    // 切管理台并带 cfg1 参数，再回看板验证 cfg1 被 PageContext 清理
    fireEvent.click(screen.getByTestId('go-config'));
    await waitFor(() => expect(screen.getByTestId('nav-state').textContent).toContain('config|'));
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}&cfg1=12%2B512GB`);

    fireEvent.click(screen.getByTestId('go-dash'));
    await waitFor(() => expect(screen.getByTestId('nav-state').textContent).toContain('dashboard|'));
    expect(new URLSearchParams(window.location.search).has('cfg1')).toBe(false);

    // 在第二条看板历史记录切到 RU + tablet + products
    fireEvent.click(screen.getByTestId('switch-ru-tablet'));
    await waitFor(() => {
      expect(screen.getByTestId('nav-state').textContent).toBe(`dashboard|${ccRU}|tablet|products`);
    });
    expect(window.location.search).toContain(`c=${ccRU}`);
    expect(window.location.search).toContain('i=tablet');

    // 模拟浏览器后退回到最初的 SA + phone + sub=platforms 历史记录
    act(() => {
      window.history.pushState(null, '', saDashboardHref);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('nav-state').textContent).toBe(`dashboard|${ccSA}|phone|platforms`);
    });
    const poppedParams = new URLSearchParams(window.location.search);
    expect(poppedParams.get('c')).toBe(ccSA);
    expect(poppedParams.get('i')).toBe('phone');
    expect(poppedParams.get('sub')).toBe('platforms');
  });

  it('PriceDetailPage 剥离深链查询参数前存入 history.state.plPriceDeepLink，后退再前进仍完整还原筛选与目标行', async () => {
    const targetRow: TableRow = {
      行ID: 'D0000777',
      周: '2026W48',
      国家编码: ccSA,
      国家名: '沙特',
      产业: '手机',
      品牌: 'HUAWEI',
      型号: 'Mate 80 Pro',
      配置1: '12+512GB',
      平台: 'Amazon',
      平台成交价: '3999',
      平台划线价: '4499',
    };
    vi.mocked(adminApi.queryTable).mockImplementation(async (tbl, _p?: QueryParams) => {
      if (tbl === '看板价格表') return { total: 1, rows: [targetRow], columns: adminApi.DISPLAY_PRICE_COLUMNS };
      return { total: 0, rows: [], columns: [] };
    });

    window.history.replaceState(
      null,
      '',
      `/?p=config&s=price&view=table&cc=${ccSA}&industry=phone&brand=HUAWEI&model=Mate%2080%20Pro&cfg1=12%2B512GB&platform=Amazon&week=2026W48&row=D0000777`,
    );

    const capturedFilters: { current: PriceFilters } = { current: {} };
    const capturedScope: { current: { countryCode?: string; industry?: string } } = { current: {} };
    function Host() {
      const [filters, setFilters] = useState<PriceFilters>({});
      capturedFilters.current = filters;
      return (
        <AntdApp>
          <PriceDetailPage
            canEdit
            filters={filters}
            onFiltersChange={setFilters}
            onScopeChange={(patch) => {
              capturedScope.current = { ...capturedScope.current, ...patch };
            }}
          />
        </AntdApp>
      );
    }

    const firstMount = render(<Host />);
    await waitFor(() => {
      expect(capturedFilters.current).toMatchObject({
        国家编码: ccSA,
        产业: '手机',
        品牌: 'HUAWEI',
        型号: 'Mate 80 Pro',
        配置1: '12+512GB',
        平台: 'Amazon',
        weekFrom: '2026W48',
        weekTo: '2026W48',
      });
    });
    expect(capturedScope.current).toMatchObject({ countryCode: ccSA, industry: 'phone' });

    // URL 已干净剥离深链参数，而 history.state.plPriceDeepLink 保留完整深链载荷
    const cleanedSearch = new URLSearchParams(window.location.search);
    expect(cleanedSearch.get('p')).toBe('config');
    expect(cleanedSearch.get('s')).toBe('price');
    expect(cleanedSearch.has('cc')).toBe(false);
    expect(cleanedSearch.has('cfg1')).toBe(false);
    expect(cleanedSearch.has('row')).toBe(false);
    const savedHistoryState = window.history.state as { plPriceDeepLink?: unknown };
    expect(savedHistoryState?.plPriceDeepLink).toMatchObject({
      row: 'D0000777',
      view: 'table',
      filters: expect.objectContaining({ 国家编码: ccSA, 品牌: 'HUAWEI', 型号: 'Mate 80 Pro', 配置1: '12+512GB' }),
    });

    // 模拟后退离开并再次前进（URL 只有 ?p=config&s=price，靠 history.state 恢复）
    const preservedState = window.history.state;
    firstMount.unmount();

    window.history.replaceState(preservedState, '', '/?p=config&s=price');
    capturedFilters.current = {};
    render(<Host />);

    await waitFor(() => {
      expect(capturedFilters.current).toMatchObject({
        国家编码: ccSA,
        产业: '手机',
        品牌: 'HUAWEI',
        型号: 'Mate 80 Pro',
        配置1: '12+512GB',
        平台: 'Amazon',
        weekFrom: '2026W48',
        weekTo: '2026W48',
      });
    });
    const highlightedRow = await waitFor(() => document.querySelector('tr.lpl-admin-price-target'));
    expect(highlightedRow?.getAttribute('data-row-key')).toBe('D0000777');
  });
});

describe('P0-5 · Z-Index 层级顺序、刷新横幅离开守卫与 LoginGate 渲染/会话清理', () => {
  it('leaveGuard + showRefreshBanner：z-index 为 2100，点击「立即刷新」前走 confirmLeave 拦截未保存草稿', () => {
    const guardSpy = vi.fn(() => false);
    const unregister = registerLeaveGuard(guardSpy);
    expect(confirmLeave()).toBe(false);

    h.actualShowRefreshBanner!('服务器数据已更新，请刷新');
    const banner = document.getElementById('lpl-server-refresh-banner')!;
    expect(banner).toBeTruthy();
    expect(banner.style.zIndex).toBe('2100');

    // confirmLeave 返回 false 时点击「立即刷新」直接中止，不触发 location.reload
    const refreshBtn = within(banner).getByTestId('server-refresh-now');
    fireEvent.click(refreshBtn);
    expect(guardSpy).toHaveBeenCalled();

    unregister();
    expect(confirmLeave()).toBe(true);
  });

  it('LoginGate 401 重登遮罩通过 Portal 挂载到 document.body 且 zIndex=2200 高于刷新横幅（2100）；viewer 自动剥离 config/cfg1', async () => {
    h.serviceMode = false;
    h.unsavedAdmin = true;
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });

    const { container } = render(
      <LoginGate>
        <div data-testid="protected-admin-draft">未保存草稿</div>
      </LoginGate>,
    );
    expect(screen.getByTestId('protected-admin-draft')).toBeTruthy();

    act(() => {
      clearAuthSession('session_expired');
    });

    const overlay = await screen.findByTestId('login-reauth-overlay');
    expect(overlay.parentElement).toBe(document.body);
    expect(container.contains(overlay)).toBe(false);
    expect(overlay.style.zIndex).toBe('2200');

    // viewer URL 净化同时剥离 config 与 cfg1
    window.history.replaceState(null, '', `/?p=config&s=price&cc=${ccSA}&config=12%2B256GB&cfg1=16%2B512GB&c=${ccRU}`);
    stripAdminUrlParamsForViewer();
    const q = new URLSearchParams(window.location.search);
    expect(q.has('p')).toBe(false);
    expect(q.has('config')).toBe(false);
    expect(q.has('cfg1')).toBe(false);
    expect(q.get('c')).toBe(ccRU);
  });
});

describe('P1-7 · 产品树缓存按需加载与自动失效、0价虚拟行编辑配置落草稿、快照清洗与全局角标防重拉', () => {
  it('ensureAdminTreeRowsLoaded 并发去重，深链直达 DefaultPresentationPage 即刻识别 0 价新品，且在 CONFIG/AUTH/SCOPE 事件自动失效', async () => {
    const preLaunchRow: TableRow = {
      行ID: 'T0099001',
      产业: '手机',
      品牌: 'HUAWEI',
      系列: 'Mate 系列',
      型号: 'Mate 99 Ultra Pre',
      传播名: 'HUAWEI Mate 99 Ultra',
      配置1: '16+1TB',
      配置2: '',
      配置3: '',
      配置4: '',
      上一代产品: '',
    };
    let treeFetchCalls = 0;
    vi.mocked(adminApi.fetchAllRows).mockImplementation(async (tbl) => {
      if (tbl === '产品树') {
        treeFetchCalls += 1;
        return { total: 1, rows: [preLaunchRow], columns: [] };
      }
      return { total: 0, rows: [], columns: [] };
    });

    // 并发调用只发 1 次请求
    const [r1, r2] = await Promise.all([ensureAdminTreeRowsLoaded(), ensureAdminTreeRowsLoaded()]);
    expect(treeFetchCalls).toBe(1);
    expect(r1).toHaveLength(1);
    expect(r2).toHaveLength(1);

    // 三类事件均自动清空缓存
    window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
    expect(getCachedAdminTreeRows()).toHaveLength(0);

    await ensureAdminTreeRowsLoaded();
    expect(getCachedAdminTreeRows()).toHaveLength(1);
    window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));
    expect(getCachedAdminTreeRows()).toHaveLength(0);

    await ensureAdminTreeRowsLoaded();
    expect(getCachedAdminTreeRows()).toHaveLength(1);
    setLoadedPackScope('draft');
    expect(getCachedAdminTreeRows()).toHaveLength(0);

    // 清空缓存后深链直接挂载 DefaultPresentationPage（未先打开产品覆盖）：自动加载产品树 0 价新品进可选主品池
    invalidateAdminTreeRowsCache();
    render(
      <AntdApp>
        <DefaultPresentationPage canEdit scopeCountry={ccSA} scopeIndustry="phone" />
      </AntdApp>,
    );
    await screen.findByTestId('defaults-add-group-btn');
    await waitFor(() => {
      expect(getCachedAdminTreeRows().some((r) => r['型号'] === 'Mate 99 Ultra Pre')).toBe(true);
    });
  });

  it('ProductTreePage 明细表格点击 0 价虚拟行「编辑配置」并确定后，自动物化进入草稿而非静默丢弃', async () => {
    const zeroRow: TableRow = {
      行ID: 'T0088001',
      产业: '手机',
      品牌: 'HUAWEI',
      系列: 'Pura 系列',
      型号: 'Pura 99 Zero',
      传播名: 'HUAWEI Pura 99',
      配置1: '12+256GB',
      配置2: '',
      配置3: '',
      配置4: '',
      上一代产品: '',
    };
    vi.mocked(adminApi.fetchAllRows).mockImplementation(async (tbl) => {
      if (tbl === '产品树') return { total: 1, rows: [zeroRow], columns: [] };
      if (tbl === '链接运营表') return { total: 0, rows: [], columns: [] };
      return { total: 0, rows: [], columns: [] };
    });

    render(
      <AntdApp>
        <ProductTreePage scopeCountry={ccSA} scopeIndustry="phone" />
      </AntdApp>,
    );

    await screen.findAllByText(/Pura 99/i);
    // 切换到「明细表格」视图
    fireEvent.click(screen.getByText('明细表格', { selector: '.ant-segmented-item-label' }));
    const editCfgBtn = await screen.findByRole('button', { name: '编辑配置' });
    fireEvent.click(editCfgBtn);

    const cfg1Input = await screen.findByLabelText('配置1');
    fireEvent.change(cfg1Input, { target: { value: '16+512GB' } });
    fireEvent.click(screen.getByRole('button', { name: /确\s*定/ }));

    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    expect(dirtyBar.textContent).toContain('待保存 1 处');
  });

  it('readGroupModeSnapshot 过滤/淘汰已从数据包删除的失效型号，防止死卡从 sessionStorage 复活', () => {
    const validProd = dimProduct.find((p) => p.industry === 'phone' && p.countries.includes(ccRU))!;
    expect(validProd).toBeTruthy();

    saveGroupModeSnapshot(ccRU, 'phone', [
      {
        id: 'dead-card',
        main: { modelId: 'deleted-brand-ghost-model', romram: '8+128GB', skuIds: ['ghost-sku'] },
        compares: [],
        auto: false,
      },
    ]);
    // 内存与 sessionStorage 均不应返回已失效的死卡
    clearPickerModeSnapshots();
    sessionStorage.setItem(
      `LPL3.filters.pickerSnap.group.${ccRU}.phone`,
      JSON.stringify([
        {
          id: 'dead-card',
          main: { modelId: 'deleted-brand-ghost-model', romram: '8+128GB', skuIds: ['ghost-sku'] },
          compares: [],
          auto: false,
        },
      ]),
    );
    expect(readGroupModeSnapshot(ccRU, 'phone')).toBeNull();

    // 混合有效主品与失效竞品时：保留有效主品并剔除失效竞品
    sessionStorage.setItem(
      `LPL3.filters.pickerSnap.group.${ccRU}.phone`,
      JSON.stringify([
        {
          id: 'valid-card',
          main: { modelId: validProd.model_id, romram: validProd.romram, skuIds: [validProd.sku_id] },
          compares: [{ modelId: 'deleted-comp-ghost', romram: '8+128GB', skuIds: ['ghost-2'] }],
          auto: false,
        },
      ]),
    );
    const sanitized = readGroupModeSnapshot(ccRU, 'phone');
    expect(sanitized).toHaveLength(1);
    expect(sanitized![0].main?.modelId).toBe(validProd.model_id);
    expect(sanitized![0].compares).toEqual([]);
  });

  it('Config.tsx 切换本地国家/产业范围时不重复拉取全局 priceSpread 角标', async () => {
    window.history.replaceState(null, '', '/?p=config&s=tree');
    setCachedAdminTreeRows([{ 行ID: 'T1', 产业: '手机', 品牌: 'HUAWEI', 型号: 'Mate 80' }]);

    render(
      <AntdApp>
        <PageProvider>
          <FiltersProvider>
            <Config />
          </FiltersProvider>
        </PageProvider>
      </AntdApp>,
    );

    await waitFor(() => {
      expect(adminApi.fetchAdjudicationProducts).toHaveBeenCalledTimes(1);
    });

    // 在产品覆盖页切换产业：全局 priceSpread 不应重新请求
    const tabletSeg = await screen.findByText('平板', { selector: '.ant-segmented-item-label' });
    fireEvent.click(tabletSeg);
    await new Promise((r) => setTimeout(r, 40));
    expect(adminApi.fetchAdjudicationProducts).toHaveBeenCalledTimes(1);
  });
});

describe('P1-8 · fetchServerPack 内联携带 ETag 消除单例竞态', () => {
  it('无 ETag 头时返回纯净 { ok: true, pack }；有 ETag 头时直接挂在返回结果上，并发请求互不覆盖', async () => {
    const packA = { kind: 'pricelens-data-pack', v: 2, tag: 'draft' };
    const packB = { kind: 'pricelens-data-pack', v: 2, tag: 'published' };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('scope=draft')) {
          await new Promise((r) => setTimeout(r, 25));
          return new Response(JSON.stringify(packA), {
            status: 200,
            headers: { 'Content-Type': 'application/json', ETag: 'W/"draft-etag-1"' },
          });
        }
        return new Response(JSON.stringify(packB), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const [draftRes, pubRes] = await Promise.all([
      h.actualFetchServerPack!('draft'),
      h.actualFetchServerPack!('published'),
    ]);

    expect(draftRes).toEqual({ ok: true, pack: packA, etag: 'W/"draft-etag-1"' });
    expect(pubRes).toEqual({ ok: true, pack: packB });
    expect('etag' in pubRes).toBe(false);
  });
});

describe('P1-15 & P1-17 & P1-18 · 胶囊层级、DirtyBar 吸顶、弹窗写入防误关与 DataHealthBanner 展示净化', () => {
  it('ShareViewCapsule 弹层 zIndex=900；DirtyBar 吸顶（position: sticky, top: 60px, zIndex: 25）', () => {
    render(
      <AntdApp>
        <AdminProvider>
          <ShareViewCapsule user="admin" role="admin" viewLabel="价格走势看板" />
          <DirtyBar count={3} onSave={() => undefined} onDiscard={() => undefined} />
        </AdminProvider>
      </AntdApp>,
    );

    fireEvent.click(screen.getByTestId('header-share-btn'));
    const pop = screen.getByTestId('header-share-popover');
    expect(pop.style.zIndex).toBe('900');

    const dirty = screen.getByTestId('admin-dirty-bar');
    expect(dirty.style.position).toBe('sticky');
    expect(dirty.style.top).toBe('60px');
    expect(dirty.style.zIndex).toBe('25');
  });

  it('ImportPanel 通过 onBusyChange 在试运行/入库期间锁定宿主 Modal，防止中途点击关闭按钮', async () => {
    let resolveDry!: (v: ImportResult) => void;
    vi.mocked(adminApi.importFile).mockImplementation(
      () =>
        new Promise<ImportResult>((resolve) => {
          resolveDry = resolve;
        }),
    );

    const onClose = vi.fn();
    render(
      <AntdApp>
        <OtherTablesIO open canEdit onClose={onClose} />
      </AntdApp>,
    );

    const csvFile = new File(['国家,促销名,开始,结束\nSA,斋月大促,2026-03-01,2026-03-20\n'], 'promo.csv', {
      type: 'text/csv',
    });
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(fileInput, { target: { files: [csvFile] } });

    // 试运行在途：Modal 的右上角关闭按钮应隐藏（closable=false），Esc 不触发 onClose
    await waitFor(() => {
      expect(document.querySelector('.ant-modal-close')).toBeNull();
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    // 试运行完成后解锁关闭按钮
    await act(async () => {
      resolveDry({
        results: [{ line: 2, rowId: '', status: 'new', reasons: [], suggestions: [] }],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: null,
        dryRun: true,
      });
    });

    await waitFor(() => {
      expect(document.querySelector('.ant-modal-close')).not.toBeNull();
    });
  });

  it('DataHealthBanner 不显示裸「行ID」列（仅作 title 提示），周编码经 weekLabel 格式化且计数具备 tabular-nums', async () => {
    const healthPayload: DataHealthResult = {
      rejectsCount: 1,
      rejectsFile: '价格主表.csv',
      rejects: [
        {
          stage: 'parse',
          file: '价格主表.csv',
          table: '价格主表',
          line: 12,
          rowId: 'P0000012',
          field: '周',
          value: '202648',
          reason: '周次 202648 超出登记范围',
          preview: 'P0000012,202648,...',
        },
      ],
      droppedEmptyGroups: 2,
      unresolvedDefaultPresentation: [
        { rowId: 'V0000123', country: ccSA, industry: '手机', brand: 'HUAWEI', model: 'MateLegacy', config: '12+256GB', sort: '1' },
      ],
      unresolvedBenchmark: [
        {
          rowId: 'B0000456',
          country: ccSA,
          industry: '手机',
          ownBrand: 'HUAWEI',
          ownModel: 'MateLegacy',
          compBrand: 'APPLE',
          compModel: 'iPhone 17',
          compConfig: '256GB',
        },
      ],
      effectiveSalesRows: 100,
      rawSalesRows: 100,
      tablesVersion: 'tv-arch',
    };
    vi.mocked(adminApi.fetchDataHealth).mockResolvedValue(healthPayload);

    render(
      <AntdApp>
        <AdminProvider>
          <DataHealthBanner canEdit onNavigateTree={() => undefined} />
        </AdminProvider>
      </AntdApp>,
    );

    const banner = await screen.findByTestId('admin-data-health-banner');
    fireEvent.click(within(banner).getByText('查看并处理'));

    const thTexts = Array.from(banner.querySelectorAll('th')).map((th) => th.textContent?.trim());
    expect(thTexts).not.toContain('行ID');
    expect(banner.textContent).not.toContain('V0000123');
    expect(banner.textContent).not.toContain('B0000456');
    expect(banner.querySelector('[title="行ID：V0000123"]')).not.toBeNull();
    expect(banner.querySelector('[title="行ID：B0000456"]')).not.toBeNull();
    expect(banner.textContent).toContain('2026W48');

    const tnumEls = Array.from(banner.querySelectorAll<HTMLElement>('.tnum'));
    expect(tnumEls.length).toBeGreaterThan(0);
    for (const el of tnumEls) {
      expect(el.style.fontVariantNumeric).toBe('tabular-nums');
    }
  });
});
