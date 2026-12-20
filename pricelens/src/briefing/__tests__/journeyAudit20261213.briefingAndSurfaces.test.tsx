// @vitest-environment jsdom
// ============================================================
// 2026-12-13 全链路走查回归测试（Engineer 5）：
// 覆盖 §1.5、§2.4、§3.4、§4.7、§5.2、§5.3、§5.4、§5.5、§5.6 全部边界契约。
// ============================================================
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App as AntdApp } from 'antd';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { strFromU8, unzipSync } from 'fflate';
import { applyDataPack, dimProduct, dimRegion, dimTime } from '../../data';
import { builtinPack } from '../../test/builtinPack';
import type { FiltersState } from '../../state/filtersTypes';
import { VIEW_STATE_PREFIX, writePageViewState } from '../../state/usePageViewState';
import { ChartContentProvider } from '../../state/chartContent';
import { PageProvider } from '../../state/PageContext';
import { FiltersProvider } from '../../state/FiltersContext';
import { SlotUiProvider } from '../../components/ProductPicker/slotUi';
import { noteServerAppMode, resetServerAppModeForTest } from '../../appSurface';
import {
  AUTH_RECHECK_MS,
  AUTH_SESSION_KEY,
  clearAuthSession,
  currentSession,
  loginAsGuest,
  startAuthSession,
  useAuthSession,
} from '../../auth/session';
import LoginGate from '../../auth/LoginGate';
import * as serviceModeMod from '../../data/serviceMode';
import {
  hasBlockingOverlay,
  setReloadDirtyCheck,
  showRefreshBanner,
} from '../../data/serviceMode';
import {
  getLoadedPackScope,
  isDraftPreviewUrl,
  resetUnpublishedChangesForTest,
  setDraftPreviewUrl,
  setLoadedPackScope,
} from '../../data/packScope';
import { switchServerPackScope, switchServerPackScopeDetailed } from '../../data/switchPackScope';
import { noteServerPackFallback } from '../../data/serverPackState';
import DataFallbackNotice from '../../components/DataFallbackNotice';
import ShareViewCapsule from '../../components/leibox/ShareViewCapsule';
import FloatingQuickMenu from '../../components/FloatingQuickMenu';
import OnboardingTour, {
  isOnboardingSeen,
  ONBOARDING_AUTO_DELAY_MS,
  openOnboardingTour,
  resetOnboardingSeen,
} from '../../components/OnboardingTour';
import {
  PICKER_TOUR_CONTROL_EVENT,
  PICKER_TOUR_STATE_EVENT,
  type PickerTourStateDetail,
} from '../../components/ProductPicker/ProductPickerModal';
import { clearMediaMemoryForTest, getMediaBlob, putMediaBlob } from '../mediaDb';
import {
  addBriefingSlide,
  BRIEFING_STORAGE_KEY,
  ensureBriefingMediaHydrated,
  getBriefingSnapshot,
  isBriefingDeckDirty,
  loadBriefingDeck,
  resetBriefingStoreForTest,
  saveBriefingDeck,
  setBriefingOpen,
  setBriefingPanelLayout,
  slideMediaKey,
  startEditingBriefingSlide,
  updateBriefingSlide,
} from '../store';
import { buildFilterRecipe, deriveBriefingMeta } from '../capture';
import * as pptxExportMod from '../pptxExport';
import { buildW49PptxBytes, buildW49PptxFilename } from '../pptxExport';
import BriefingSidebar from '../BriefingSidebar';
import type { BriefingFilterRecipe, BriefingSlide } from '../types';

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

interface FsLike {
  readFileSync(path: string, encoding: 'utf8'): string;
}
const readPricelensFile = async (relFromPricelens: string): Promise<string> => {
  const fs = (await import(/* @vite-ignore */ ('node:fs' as string))) as FsLike;
  const cwd = (globalThis as { process?: { cwd(): string } }).process?.cwd() ?? '.';
  return fs.readFileSync(`${cwd}/${relFromPricelens}`, 'utf8');
};

function installMemoryStorage(name: 'localStorage' | 'sessionStorage'): void {
  const w = window as unknown as Record<string, Storage | undefined>;
  const existing = w[name];
  if (
    existing &&
    typeof existing.setItem === 'function' &&
    (() => {
      try {
        existing.setItem('__probe', '1');
        existing.removeItem('__probe');
        return true;
      } catch {
        return false;
      }
    })()
  ) {
    return;
  }
  const mem = new Map<string, string>();
  const shim: Storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, String(v)),
    removeItem: (k) => void mem.delete(k),
    clear: () => void mem.clear(),
    key: (i) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  };
  Object.defineProperty(window, name, { configurable: true, value: shim });
  Object.defineProperty(globalThis, name, { configurable: true, value: shim });
}

function createDelayedFakeIndexedDb(delayTicks = 2): { factory: IDBFactory; backing: Map<string, string> } {
  const backing = new Map<string, string>();
  const storeNames = new Set<string>(['blobs']);
  const schedule = (fn: () => void): void => {
    let left = delayTicks;
    const step = (): void => {
      if (left <= 0) fn();
      else {
        left -= 1;
        Promise.resolve().then(step);
      }
    };
    Promise.resolve().then(step);
  };
  const makeStore = () => ({
    put(val: string, key: string) {
      backing.set(key, val);
      const req = { result: key, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
      schedule(() => req.onsuccess?.());
      return req;
    },
    get(key: string) {
      const req = {
        result: backing.get(key),
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
      };
      schedule(() => req.onsuccess?.());
      return req;
    },
    delete(key: string) {
      backing.delete(key);
      const req = { result: undefined, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
      schedule(() => req.onsuccess?.());
      return req;
    },
    getAllKeys() {
      const req = {
        result: [...backing.keys()],
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
      };
      schedule(() => req.onsuccess?.());
      return req;
    },
  });
  const db = {
    objectStoreNames: { contains: (n: string) => storeNames.has(n) },
    createObjectStore(n: string) {
      storeNames.add(n);
      return makeStore();
    },
    transaction() {
      const tx = {
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore: () => makeStore(),
      };
      schedule(() => tx.oncomplete?.());
      return tx;
    },
    close() {},
    onversionchange: null,
  };
  const factory = {
    open() {
      const req = {
        result: db,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onblocked: null as (() => void) | null,
      };
      schedule(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  } as unknown as IDBFactory;
  return { factory, backing };
}

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverStub;
}

const makeFiltersState = (overrides?: Partial<FiltersState>): FiltersState => ({
  countryCode: 'SA',
  industry: 'phone',
  mains: [],
  viewMode: 'compare',
  columns: {
    groupBy: 'brand',
    baselineKey: null,
    layout: 'trend',
    placementMode: 'exact',
    dualCurrency: false,
  },
  platform: null,
  granularity: 'week',
  adaptive: false,
  rangeStart: dimTime[0]?.week_id ?? '202619',
  rangeEnd: dimTime[dimTime.length - 1]?.week_id ?? '202648',
  currency: 'usd',
  priceTypes: { discounted: true, rrp: false },
  agg: 'avg',
  ...overrides,
});

const dummyRecipe = (countryCode = 'SA'): BriefingFilterRecipe =>
  buildFilterRecipe(makeFiltersState({ countryCode }), false, 'products');

const makeSlide = (
  countryCode: string,
  countryName: string,
  title: string,
  extra?: Partial<Omit<BriefingSlide, 'id' | 'createdAt' | 'updatedAt'>>,
): Omit<BriefingSlide, 'id' | 'createdAt' | 'updatedAt'> => ({
  countryCode,
  countryName,
  industryLabel: '手机',
  channelLabel: 'Amazon',
  weekLabel: 'W49',
  periodLabel: '2026W49（12-02）',
  currencyLabel: 'USD',
  title,
  footnote: `注：数据来源于${countryName}Amazon电渠 · 2026W49（12-02）`,
  viewTag: '产品组走势',
  captureKind: 'chart',
  imageDataUrl: TINY_PNG,
  imageWidth: 1200,
  imageHeight: 620,
  recipe: dummyRecipe(countryCode),
  ...extra,
});

beforeEach(() => {
  installMemoryStorage('localStorage');
  installMemoryStorage('sessionStorage');
  localStorage.clear();
  sessionStorage.clear();
  clearAuthSession();
  setReloadDirtyCheck(null);
  noteServerPackFallback(null);
  resetServerAppModeForTest();
  resetUnpublishedChangesForTest();
  resetOnboardingSeen();
  clearMediaMemoryForTest();
  resetBriefingStoreForTest();
  document.getElementById('lpl-server-refresh-banner')?.remove();
  window.history.replaceState(null, '', '/?p=dashboard');
  if (typeof window.matchMedia !== 'function') {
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
  }
});

afterEach(() => {
  cleanup();
  clearAuthSession();
  setReloadDirtyCheck(null);
  noteServerPackFallback(null);
  resetServerAppModeForTest();
  resetUnpublishedChangesForTest();
  document.getElementById('lpl-server-refresh-banner')?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('§1.5 ChartContentProvider 保留管理台 ?sub=spec|week 深链', () => {
  it('在 ?p=config 或 datatool 表面下绝不抹除 ?sub=spec|week；在 dashboard 下正常同步 ?sub=platforms', () => {
    window.history.replaceState(null, '', '/?p=config&s=price&sub=spec');
    const { unmount } = render(
      <PageProvider>
        <ChartContentProvider>
          <div>admin</div>
        </ChartContentProvider>
      </PageProvider>,
    );
    expect(new URLSearchParams(window.location.search).get('sub')).toBe('spec');
    unmount();

    noteServerAppMode('datatool');
    window.history.replaceState(null, '', '/?s=price&sub=week');
    const r2 = render(
      <ChartContentProvider>
        <div>datatool</div>
      </ChartContentProvider>,
    );
    expect(new URLSearchParams(window.location.search).get('sub')).toBe('week');
    r2.unmount();
    resetServerAppModeForTest();

    window.history.replaceState(null, '', '/?p=dashboard&sub=platforms');
    render(
      <PageProvider>
        <ChartContentProvider>
          <div>dashboard</div>
        </ChartContentProvider>
      </PageProvider>,
    );
    expect(new URLSearchParams(window.location.search).get('sub')).toBe('platforms');
  });
});

describe('§2.4 Dashboard 在线会话吊销实时复核 (auth/session.ts)', () => {
  it('无需挂载 LoginGate：serviceMode 下非访客会话在切回前台与定时周期均自动复核 /api/auth/me，停用/删除即踢出', async () => {
    vi.useFakeTimers();
    vi.spyOn(serviceModeMod, 'isServiceMode').mockReturnValue(true);
    let revoked = false;
    const fetchSpy = vi.fn(async () =>
      revoked
        ? new Response(JSON.stringify({ error: '账号已停用' }), { status: 401 })
        : new Response(JSON.stringify({ user: 'ops1', role: 'operator' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    function DashboardProbe() {
      const s = useAuthSession();
      return <div data-testid="dash-session">{s ? s.user : 'signed-out'}</div>;
    }

    startAuthSession(Date.now(), { user: 'ops1', role: 'operator', mode: 'server' });
    render(<DashboardProbe />);
    expect(screen.getByTestId('dash-session').textContent).toBe('ops1');

    // 定时周期复核（正常在岗）
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AUTH_RECHECK_MS + 50);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(currentSession()?.user).toBe('ops1');

    // 管理台停用账号后用户切回此 Dashboard 标签页 → visibilitychange 立即触发踢出
    revoked = true;
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentSession()).toBeNull();
    expect(screen.getByTestId('dash-session').textContent).toBe('signed-out');
  });
});

describe('§3.4 多平台对比简报元数据派生 (capture.ts)', () => {
  it('优先读取显式 platformCompareMeta 或 LPL3.view.dashboard.platformCompare，写入对比单品标题与多平台注记并忽略禁用单平台', () => {
    const sample = dimProduct.find((p) => p.romram && p.romram !== '—') ?? dimProduct[0];
    const buckets = [
      { id: '202642', xLabel: '10-14', anchorDate: '2026-10-14' },
      { id: '202649', xLabel: '12-02', anchorDate: '2026-12-02' },
    ];
    const stateWithDisabledSinglePlat = makeFiltersState({
      countryCode: 'SA',
      industry: 'phone',
      platform: { platforms: ['StaleSinglePlatform'], shopIds: [] },
      rangeStart: '202642',
      rangeEnd: '202649',
    });

    // 1. 显式传入 platformCompareMeta
    const explicitMeta = deriveBriefingMeta({
      state: stateWithDisabledSinglePlat,
      mergeView: false,
      priceSubview: 'platforms',
      buckets,
      captureKind: 'chart',
      platformCompareMeta: {
        productLabel: 'Huawei Mate X7 16+512GB',
        platforms: ['Amazon', 'Noon'],
      },
    });
    expect(explicitMeta.title).toBe('沙特手机价格监测——Huawei Mate X7 16+512GB 多平台价格对比');
    expect(explicitMeta.footnote).toBe(
      '注：数据来源于沙特 Amazon、Noon 电渠 2026W42 – 2026W49（10-14 至 12-02） 数据',
    );
    expect(explicitMeta.footnote).not.toContain('StaleSinglePlatform');

    // 2. 从持久化的 LPL3.view.dashboard.platformCompare 读取（同时过滤已隐藏平台）
    writePageViewState('dashboard.platformCompare', {
      cc: 'SA',
      picked: { modelId: sample.model_id, romram: sample.romram, skuIds: [sample.sku_id] },
      shops: [
        { id: 'pf:Amazon', kind: 'platform', platform: 'Amazon' },
        { id: 'pf:Jarir', kind: 'platform', platform: 'Jarir' },
        { id: 'pf:Extra', kind: 'platform', platform: 'Extra' },
      ],
      hiddenIds: ['pf:Extra'],
    });
    const storedMeta = deriveBriefingMeta({
      state: stateWithDisabledSinglePlat,
      mergeView: false,
      priceSubview: 'platforms',
      buckets,
      captureKind: 'chart',
    });
    expect(storedMeta.title).toContain('多平台价格对比');
    expect(storedMeta.title).toContain(sample.model_name);
    expect(storedMeta.footnote).toContain('Amazon、Jarir 电渠');
    expect(storedMeta.footnote).not.toContain('Extra');
    expect(storedMeta.footnote).not.toContain('StaleSinglePlatform');
  });
});

describe('§4.7 窄视口 F2 水银柱避让与横轨（filmstrip）底部留白', () => {
  it('挂载 F2 水银柱与切换横轨时写入 html/body 属性，且样式表声明窄屏右侧与底部 240px 安全留白', async () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
    addBriefingSlide(makeSlide('SA', '沙特', '横轨测试页'));
    setBriefingOpen(true);
    setBriefingPanelLayout('filmstrip');

    const { unmount } = render(
      <AntdApp>
        <BriefingSidebar onReEditSlide={vi.fn()} />
        <FloatingQuickMenu fixMode={false} onToggleFixMode={vi.fn()} onAddReport={vi.fn()} />
      </AntdApp>,
    );

    expect(document.documentElement.getAttribute('data-f2-dock')).toBe('active');
    expect(document.documentElement.getAttribute('data-briefing-filmstrip')).toBe('open');

    setBriefingPanelLayout('popover');
    await waitFor(() => expect(document.documentElement.getAttribute('data-briefing-filmstrip')).toBeNull());
    unmount();
    expect(document.documentElement.getAttribute('data-f2-dock')).toBeNull();

    const indexCss = await readPricelensFile('src/index.css');
    const f2Css = await readPricelensFile('src/components/FloatingQuickMenu.css');
    expect(indexCss).toContain("data-briefing-filmstrip='open'");
    expect(indexCss).toContain('padding-bottom: 240px');
    // 2026-12-14 Eason：右下角浮框纯悬浮，不得通过 padding-right 压缩主区横向空间
    expect(indexCss).not.toContain('padding-right: 64px');
    expect(indexCss).not.toContain('padding-right: 54px');
    expect(f2Css).toContain('@media (max-width: 1320px)');
  });
});

describe('§5.2 F2 调出修改蓝球模式、套组防丢与脏追踪、冷启动 PPTX 水合、多周文件名与预览增强', () => {
  it('调出修改期间 F2 顶舱切换为 ✓「更新报告第 N 页」，悬停提供「更新图+表」与「另存新页」，失焦按钮 tabIndex=-1', () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
    const onAdd = vi.fn();
    const onUpdate = vi.fn();
    const onSaveNew = vi.fn();

    render(
      <AntdApp>
        <FloatingQuickMenu
          fixMode={false}
          onToggleFixMode={vi.fn()}
          onAddReport={onAdd}
          onUpdateEditingSlide={onUpdate}
          onSaveEditingAsNew={onSaveNew}
          hasDetailTable
          editingSlideIndex={2}
        />
      </AntdApp>,
    );

    const primaryOrb = screen.getByTestId('briefing-collect-btn');
    expect(primaryOrb.getAttribute('aria-label')).toBe('更新报告第 2 页');
    expect(primaryOrb.getAttribute('title')).toBe('更新回报告第 2 页');

    const updateChartTableBtn = screen.getByTestId('briefing-update-chart-table');
    const saveAsNewBtn = screen.getByTestId('briefing-save-as-new');
    // 未悬停时飞出栏按钮禁止抢占 Tab 焦点
    expect(updateChartTableBtn.tabIndex).toBe(-1);
    expect(updateChartTableBtn.getAttribute('aria-hidden')).toBe('true');

    // 悬停后开放键盘焦点
    fireEvent.mouseEnter(primaryOrb.parentElement!);
    expect(updateChartTableBtn.tabIndex).toBe(0);
    expect(updateChartTableBtn.getAttribute('aria-hidden')).toBe('false');

    fireEvent.click(primaryOrb);
    expect(onUpdate).toHaveBeenCalledWith(undefined);

    fireEvent.click(updateChartTableBtn);
    expect(onUpdate).toHaveBeenCalledWith('chart_table');

    fireEvent.click(saveAsNewBtn);
    expect(onSaveNew).toHaveBeenCalledWith(undefined);
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('P0-3 调出修改「图+表」幻灯片后点击 F2 顶舱 ✓ 蓝球（briefing-collect-btn）保持 chart_table 类型与表格快照不丢失', () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
    const tableSnapshot = {
      currencyCode: 'USD',
      headers: ['产品', '配置', '指标 (USD)', 'W49 (12-02)'],
      rows: [['Huawei Mate X7', '16+512GB', '折后价', '1,466']],
      totalRows: 1,
      periodLabel: '2026W49（12-02）',
    };
    const slide = addBriefingSlide(
      makeSlide('SA', '沙特', '沙特手机图+表页', {
        captureKind: 'chart_table',
        table: tableSnapshot,
      }),
    );
    startEditingBriefingSlide(slide.id, dummyRecipe('SA'));

    render(
      <AntdApp>
        <FloatingQuickMenu
          fixMode={false}
          onToggleFixMode={vi.fn()}
          onAddReport={vi.fn()}
          onUpdateEditingSlide={(overrideKind) => {
            const cur = getBriefingSnapshot().slides.find((s) => s.id === slide.id)!;
            const targetKind = overrideKind ?? cur.captureKind;
            updateBriefingSlide(slide.id, {
              captureKind: targetKind,
              imageDataUrl: TINY_PNG,
              table: targetKind === 'table' || targetKind === 'chart_table' ? tableSnapshot : undefined,
            });
          }}
          hasDetailTable
          editingSlideIndex={1}
        />
      </AntdApp>,
    );

    fireEvent.click(screen.getByTestId('briefing-collect-btn'));
    const updated = getBriefingSnapshot().slides.find((s) => s.id === slide.id)!;
    expect(updated.captureKind).toBe('chart_table');
    expect(updated.table).toEqual(tableSnapshot);
  });

  it('套组脏状态追踪（已修改 + 更新当前套组）、未保存载入确认、调出修改自动取消、同名异套组覆盖确认与删除确认', async () => {
    const s1 = addBriefingSlide(makeSlide('SA', '沙特', 'SA-初始'));
    const d1Res = saveBriefingDeck('套组甲');
    expect(d1Res.ok).toBe(true);
    addBriefingSlide(makeSlide('MY', '马来西亚', 'MY-第二页'));
    const d2Res = saveBriefingDeck('套组乙');
    expect(d2Res.ok).toBe(true);
    expect(isBriefingDeckDirty(getBriefingSnapshot())).toBe(false);

    // 修改标题后标记「已修改」
    updateBriefingSlide(s1.id, { title: 'SA-已改标题', customTitle: true });
    expect(isBriefingDeckDirty(getBriefingSnapshot())).toBe(true);

    startEditingBriefingSlide(s1.id, dummyRecipe('SA'));
    setBriefingOpen(true);
    const onCancelReEdit = vi.fn();

    render(
      <AntdApp>
        <BriefingSidebar onReEditSlide={vi.fn()} onCancelReEdit={onCancelReEdit} />
      </AntdApp>,
    );

    fireEvent.click(screen.getByTestId('briefing-decks-btn'));
    const pop = await screen.findByTestId('briefing-decks-popover');
    expect(within(pop).getByTestId('briefing-deck-dirty-tag').textContent).toBe('已修改');

    // 未保存改动下载入「套组甲」：必须先弹 Popconfirm，未确认前不替换
    const loadBtns = within(pop).getAllByTestId('briefing-load-deck-btn');
    const loadDeck1Btn = loadBtns.find((b) => b.textContent?.includes('套组甲'))!;
    fireEvent.click(loadDeck1Btn);
    expect(await screen.findByText(/载入套组将替换当前报告中的 2 页内容/)).toBeTruthy();
    expect(getBriefingSnapshot().slides).toHaveLength(2);

    // 点击确认载入：先调用 onCancelReEdit，再替换为套组甲（1 页），且输入框记忆套组名
    fireEvent.click(screen.getByRole('button', { name: /确\s*定\s*载\s*入/ }));
    await waitFor(() => expect(getBriefingSnapshot().slides).toHaveLength(1));
    expect(onCancelReEdit).toHaveBeenCalledTimes(1);
    expect(getBriefingSnapshot().activeDeckId).toBe(d1Res.ok ? d1Res.deck.id : null);

    // 重新打开套组面板，修改页面后点击「更新当前套组」一键落盘恢复洁净态
    updateBriefingSlide(getBriefingSnapshot().slides[0].id, { title: '套组甲新标题' });
    fireEvent.click(screen.getByTestId('briefing-decks-btn'));
    const pop2 = await screen.findByTestId('briefing-decks-popover');
    fireEvent.click(within(pop2).getByTestId('briefing-update-active-deck-btn'));
    await waitFor(() => expect(isBriefingDeckDirty(getBriefingSnapshot())).toBe(false));

    // 输入另一已存套组名「套组乙」点保存：必须弹覆盖确认，未确认前不覆盖套组乙
    const nameInput = within(pop2).getByPlaceholderText(/输入套组名/) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '套组乙' } });
    fireEvent.click(within(pop2).getByTestId('briefing-save-deck-btn'));
    expect(await screen.findByText(/已存在同名套组「套组乙」/)).toBeTruthy();
    expect(getBriefingSnapshot().decks.find((d) => d.name === '套组乙')?.slides).toHaveLength(2);

    // 删除套组按钮同样受 Popconfirm 保护
    const delBtns = within(pop2).getAllByTestId('briefing-delete-deck-btn');
    fireEvent.click(delBtns[0]);
    expect(await screen.findByText('确定删除该已存套组？')).toBeTruthy();
    expect(getBriefingSnapshot().decks).toHaveLength(2);
  });

  it('冷启动秒点「导出 PPTX」自动等待 IndexedDB 截图水合，绝不导出「截图缓存已清理」占位；空大纲禁用预览/导出；混合周次文件名合并', async () => {
    const prevIdb = globalThis.indexedDB;
    const { factory } = createDelayedFakeIndexedDb(3);
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory });

    try {
      clearMediaMemoryForTest();
      resetBriefingStoreForTest();

      const s1 = addBriefingSlide(makeSlide('SA', '沙特', 'SA-W49', { weekLabel: 'W49' }));
      const s2 = addBriefingSlide(makeSlide('MY', '马来西亚', 'MY-W50', { weekLabel: 'W50' }));
      await putMediaBlob(slideMediaKey(s1.id), TINY_PNG);
      await putMediaBlob(slideMediaKey(s2.id), TINY_PNG);

      // 多周文件名：W49_W50
      expect(buildW49PptxFilename(getBriefingSnapshot().slides)).toBe(
        '各国家产业价格监测_W49_W50（沙特_马来西亚）.pptx',
      );

      // 模拟浏览器刷新冷启动：清空同步内存镜像并立即渲染点击导出（不等后台水合先完成）
      clearMediaMemoryForTest();
      resetBriefingStoreForTest();
      setBriefingOpen(true);
      expect(getBriefingSnapshot().slides[0].imageDataUrl).toBeUndefined();

      let exportedSlides: readonly BriefingSlide[] = [];
      vi.spyOn(pptxExportMod, 'downloadW49Pptx').mockImplementation((slides, autoCover) => {
        exportedSlides = slides;
        const { filename, outline } = buildW49PptxBytes(slides, autoCover);
        return { filename, pageCount: outline.length };
      });

      const { unmount } = render(
        <AntdApp>
          <BriefingSidebar onReEditSlide={vi.fn()} />
        </AntdApp>,
      );

      fireEvent.click(screen.getByTestId('briefing-export-btn'));
      await waitFor(() => expect(exportedSlides.length).toBe(2));
      expect(exportedSlides[0].imageDataUrl).toBe(TINY_PNG);
      expect(exportedSlides[1].imageDataUrl).toBe(TINY_PNG);

      const { bytes } = buildW49PptxBytes(exportedSlides, true);
      const unzipped = unzipSync(bytes);
      expect(strFromU8(unzipped['ppt/slides/slide2.xml'])).not.toContain('截图缓存已清理');
      expect(unzipped['ppt/media/image1.png']).toBeTruthy();
      unmount();

      // 0 行孤儿纯表项（outline.length === 0）时禁用「预览」与「导出 PPTX」
      localStorage.clear();
      clearMediaMemoryForTest();
      resetBriefingStoreForTest();
      addBriefingSlide(
        makeSlide('SA', '沙特', '空表孤儿', {
          captureKind: 'table',
          imageDataUrl: undefined,
          table: { currencyCode: 'USD', headers: ['产品'], rows: [], totalRows: 0 },
        }),
      );
      setBriefingOpen(true);
      render(
        <AntdApp>
          <BriefingSidebar onReEditSlide={vi.fn()} />
        </AntdApp>,
      );
      expect((screen.getByTestId('briefing-preview-btn') as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByTestId('briefing-export-btn') as HTMLButtonElement).disabled).toBe(true);
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: prevIdb });
    }
  });

  it('BriefingPreviewModal 支持左右方向键翻页（输入框聚焦时忽略）、画布内原地改标题与一键「调出此页修改」', async () => {
    const s = addBriefingSlide(makeSlide('SA', '沙特', '预览初始标题'));
    setBriefingOpen(true);
    const onReEdit = vi.fn();

    render(
      <AntdApp>
        <BriefingSidebar onReEditSlide={onReEdit} />
      </AntdApp>,
    );

    fireEvent.click(screen.getByTestId('briefing-preview-btn'));
    const modal = await screen.findByTestId('briefing-preview-modal');
    expect(within(modal).getByTestId('briefing-preview-page-indicator').textContent).toBe('1 / 2');
    // 第 1 页为国家封面，「调出此页修改」置灰禁用
    expect((within(modal).getByTestId('briefing-preview-reedit') as HTMLButtonElement).disabled).toBe(true);

    // 按 ArrowRight 翻到第 2 页（图表页）
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(within(modal).getByTestId('briefing-preview-page-indicator').textContent).toBe('2 / 2');

    // 点击标题原地修改；输入框内按 ArrowLeft 绝不误翻页
    fireEvent.click(within(modal).getByTestId('briefing-preview-title-btn'));
    const titleInput = await within(modal).findByTestId('briefing-preview-title-input');
    fireEvent.keyDown(titleInput, { key: 'ArrowLeft' });
    expect(within(modal).getByTestId('briefing-preview-page-indicator').textContent).toBe('2 / 2');

    fireEvent.change(titleInput, { target: { value: '预览内直改新标题' } });
    fireEvent.keyDown(titleInput, { key: 'Enter' });
    fireEvent.blur(titleInput);
    await waitFor(() => expect(getBriefingSnapshot().slides[0].title).toBe('预览内直改新标题'));

    // 点击底部「调出此页修改」直达编辑该页
    fireEvent.click(within(modal).getByTestId('briefing-preview-reedit'));
    expect(onReEdit).toHaveBeenCalledTimes(1);
    expect(onReEdit.mock.calls[0][0].id).toBe(s.id);
  });
});

describe('§5.3 跨标签页未保存草稿保护 (LoginGate & briefing/store)', () => {
  it('另一标签页退出或切换为 viewer 时，若本标签页有未保存管理台修改，保持 children 挂载并覆盖重登提示层（不因 viewerStuckOnDraft 卸载）', async () => {
    vi.spyOn(serviceModeMod, 'isServiceMode').mockReturnValue(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ user: 'admin', role: 'admin' }), { status: 200 })),
    );
    setLoadedPackScope('draft');
    applyDataPack(builtinPack({ generatedAt: '2026-12-13T00:00:00.000Z' }));

    function DirtyConfigMock() {
      const [val, setVal] = useState('重要未保存对标配置');
      return (
        <div data-testid="dirty-config-tree">
          <input value={val} onChange={(e) => setVal(e.target.value)} aria-label="配置草稿" />
          <span data-testid="dirty-text">{val}</span>
        </div>
      );
    }

    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
    setReloadDirtyCheck(() => true);

    render(
      <LoginGate>
        <DirtyConfigMock />
      </LoginGate>,
    );

    expect(await screen.findByTestId('dirty-config-tree')).toBeTruthy();

    // 1. 模拟另一标签页切换为访客 viewer（跨标签页 storage 事件）
    const viewerSession = {
      user: '访客',
      role: 'viewer' as const,
      mode: 'server' as const,
      guest: true,
      signedInAt: Date.now(),
      expiresAt: Date.now() + 3600_000,
    };
    act(() => {
      localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(viewerSession));
      window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_KEY, newValue: JSON.stringify(viewerSession) }));
    });

    expect(await screen.findByTestId('login-reauth-overlay')).toBeTruthy();
    expect(screen.getByTestId('login-draft-preserved-banner').textContent).toContain(
      '另一标签页已退出或切换为访客。请使用原账号登录，继续编辑本页草稿。',
    );
    expect(screen.getByTestId('dirty-text').textContent).toBe('重要未保存对标配置');

    // 2. 模拟另一标签页完全退出登录（session -> null）
    act(() => {
      localStorage.removeItem(AUTH_SESSION_KEY);
      window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_KEY, newValue: null }));
    });
    expect(screen.getByTestId('login-reauth-overlay')).toBeTruthy();
    expect(screen.getByTestId('dirty-text').textContent).toBe('重要未保存对标配置');
  });

  it('briefing/store 监听跨标签页 storage 事件同步页面并保留本地 open/editingSlideId，且写入/清理前合并最新 localStorage 不误删他页截图', async () => {
    const prevIdb = globalThis.indexedDB;
    const { factory } = createDelayedFakeIndexedDb(1);
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory });

    try {
      clearMediaMemoryForTest();
      resetBriefingStoreForTest();

      const localSlide = addBriefingSlide(makeSlide('SA', '沙特', 'TabB-本地页'));
      setBriefingOpen(true);
      startEditingBriefingSlide(localSlide.id, dummyRecipe('SA'));
      setBriefingOpen(true);

      // 模拟另一标签页 Tab A 写入新页面到 localStorage + IndexedDB（先不派发 storage 事件，测试写入合并防覆盖）
      const tabASlideId = 'slide-tab-a-external';
      await putMediaBlob(slideMediaKey(tabASlideId), TINY_PNG);
      const diskPayload = {
        autoCountryCover: true,
        panelLayout: 'popover',
        slides: [
          { ...getBriefingSnapshot().slides[0], imageDataUrl: undefined },
          {
            ...makeSlide('MY', '马来西亚', 'TabA-外部新增页', { imageDataUrl: undefined }),
            id: tabASlideId,
            createdAt: Date.now() + 10,
            updatedAt: Date.now() + 10,
          },
        ],
      };
      localStorage.setItem(BRIEFING_STORAGE_KEY, JSON.stringify(diskPayload));

      // Tab B 在收到 storage 事件前新增第三页并保存/删除套组触发 prune：绝不能丢失 Tab A 的页面或清理 Tab A 的截图 Blob
      const tabBSecond = addBriefingSlide(makeSlide('MX', '墨西哥', 'TabB-新增页'));
      expect(getBriefingSnapshot().slides.map((s) => s.id)).toContain(tabASlideId);
      expect(getBriefingSnapshot().slides.map((s) => s.id)).toContain(tabBSecond.id);

      const saved = saveBriefingDeck('临时套组');
      if (saved.ok) {
        loadBriefingDeck(saved.deck.id);
      }
      await ensureBriefingMediaHydrated();
      expect(await getMediaBlob(slideMediaKey(tabASlideId))).toBe(TINY_PNG);

      // 派发跨标签页 storage 事件：同步最新 slides，同时保留本地 open 与 editingSlideId
      startEditingBriefingSlide(localSlide.id, dummyRecipe('SA'));
      setBriefingOpen(true);
      act(() => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: BRIEFING_STORAGE_KEY,
            newValue: localStorage.getItem(BRIEFING_STORAGE_KEY),
          }),
        );
      });
      expect(getBriefingSnapshot().open).toBe(true);
      expect(getBriefingSnapshot().editingSlideId).toBe(localSlide.id);
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: prevIdb });
    }
  });
});

describe('§5.4 watchServerPack 自定义浮层守卫、非阻塞稍后横幅与 switchServerPackScopeDetailed', () => {
  it('hasBlockingOverlay 识别选品面板/简报侧栏/调出修改条/分享浮层；showRefreshBanner 停靠右下不挡顶栏并支持「稍后」关闭', () => {
    expect(hasBlockingOverlay()).toBe(false);

    for (const attr of [
      ['data-lpl-picker-panel', 'true'],
      ['data-testid', 'briefing-sidebar'],
      ['data-testid', 'briefing-edit-banner'],
      ['data-testid', 'header-share-popover'],
    ] as const) {
      const el = document.createElement('div');
      el.setAttribute(attr[0], attr[1]);
      document.body.appendChild(el);
      expect(hasBlockingOverlay()).toBe(true);
      el.remove();
      expect(hasBlockingOverlay()).toBe(false);
    }

    showRefreshBanner('服务器数据已更新', 'gen-v2');
    const banner = document.getElementById('lpl-server-refresh-banner')!;
    expect(banner).toBeTruthy();
    expect(banner.style.bottom).toBe('24px');
    expect(banner.style.top).toBe('');
    fireEvent.click(within(banner).getByTestId('server-refresh-later'));
    expect(document.getElementById('lpl-server-refresh-banner')).toBeNull();
  });

  it('switchServerPackScopeDetailed("draft") 失败回退至 published 时返回 fellBack: true、同步 loadedPackScope="published" 并清除 ?preview=draft', async () => {
    const pubPack = builtinPack({ generatedAt: '2026-12-13T06:00:00.000Z' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('scope=draft')) {
          return new Response(JSON.stringify({ error: 'no draft' }), { status: 404 });
        }
        return new Response(JSON.stringify(pubPack), { status: 200 });
      }),
    );

    setDraftPreviewUrl(true, { push: false });
    expect(isDraftPreviewUrl()).toBe(true);

    const detailed = await switchServerPackScopeDetailed('draft');
    expect(detailed).toEqual({ ok: true, effectiveScope: 'published', fellBack: true });
    expect(getLoadedPackScope()).toBe('published');
    expect(isDraftPreviewUrl()).toBe(false);

    // 布尔简版在 draft 回退 published 时返回 false，调用方明确获知草稿预检未成功
    const okBool = await switchServerPackScope('draft');
    expect(okBool).toBe(false);
    expect(getLoadedPackScope()).toBe('published');
  });
});

describe('§5.5 & §5.6 Esc 捕获分层、OnboardingTour 实操防丢与第5步标记、访客 URL 净化及无种子空包提示', () => {
  it('ShareViewCapsule 与 FloatingQuickMenu 在 document 捕获阶段消费 Escape 并阻断传播，不误触外层图表/纠错 Esc', () => {
    const outerEscSpy = vi.fn();
    document.addEventListener('keydown', outerEscSpy);
    try {
      startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
      render(
        <AntdApp>
          <ShareViewCapsule user="admin" role="admin" viewLabel="沙特 · 手机" />
          <FloatingQuickMenu fixMode onToggleFixMode={vi.fn()} />
        </AntdApp>,
      );

      // 1. 打开分享浮层 → 按 Escape 仅关闭分享浮层，外层冒泡监听器零触发
      fireEvent.click(screen.getByTestId('header-share-btn'));
      expect(screen.getByTestId('header-share-popover')).toBeTruthy();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(screen.queryByTestId('header-share-popover')).toBeNull();
      expect(outerEscSpy).not.toHaveBeenCalled();

      // 2. 打开快捷工具扇并让焦点落到 body → 按 Escape 照常收起且阻断向后传播
      fireEvent.click(screen.getByTestId('floating-quick-trigger'));
      expect(screen.getByTestId('floating-quick-menu').getAttribute('data-open')).toBe('true');
      document.body.focus();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(screen.getByTestId('floating-quick-menu').getAttribute('data-open')).toBe('false');
      expect(outerEscSpy).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', outerEscSpy);
    }
  });

  it('OnboardingTour：第 3 步暂存组后显示「应用并继续」且点遮罩自动提交不丢组；第 5 步点聚光灯「数据管理」先写已读', () => {
    vi.useFakeTimers();
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
    const listApplyClick = vi.fn();
    const headerAdminClick = vi.fn();

    render(
      <PageProvider>
        <FiltersProvider>
          <ChartContentProvider>
            <SlotUiProvider>
              <div>
                <button type="button" data-testid="header-admin" onClick={headerAdminClick}>
                  数据管理
                </button>
                <button type="button" data-testid="product-picker-entry">
                  产品入口
                </button>
                <div data-testid="product-picker-dropdown">
                  <button type="button" data-testid="picker-list-apply" onClick={listApplyClick}>
                    应用
                  </button>
                </div>
                <div data-lpl-trend>
                  <div className="lpl-card-body-pad">
                    <div data-export-hide="true" data-testid="mock-mp-bar">
                      <button type="button" className="lpl-text-entry">← 返回多产品对比</button>
                    </div>
                  </div>
                </div>
                <OnboardingTour />
              </div>
            </SlotUiProvider>
          </ChartContentProvider>
        </FiltersProvider>
      </PageProvider>,
    );

    act(() => {
      openOnboardingTour();
    });
    // 推进到第 3 步（picker-ws-try）
    fireEvent.click(screen.getByTestId('onboarding-next'));
    fireEvent.click(screen.getByTestId('onboarding-next'));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('3 / 5');
    expect(screen.getByTestId('onboarding-next').textContent).toBe('跳过实操');

    // 模拟用户已添加产品组回到列表待应用（stage === 'apply'）
    act(() => {
      window.dispatchEvent(
        new CustomEvent<PickerTourStateDetail>(PICKER_TOUR_STATE_EVENT, {
          detail: { open: true, view: 'list', groupCount: 2, draftCount: 0, hasPendingChanges: true },
        }),
      );
    });
    expect(screen.getByTestId('onboarding-next').textContent).toBe('应用并继续');

    // 点击「应用并继续」：触发 picker-list-apply 提交而非丢弃，并推进到第 4 步
    fireEvent.click(screen.getByTestId('onboarding-next'));
    expect(listApplyClick).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('4 / 5');

    // 推进到第 5 步（admin-publish），点击聚光灯内的「数据管理」按钮：卸载前先落盘 admin 已读
    expect(isOnboardingSeen('admin')).toBe(false);
    fireEvent.click(screen.getByTestId('onboarding-next'));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('5 / 5');
    fireEvent.click(screen.getByTestId('header-admin'));
    expect(headerAdminClick).toHaveBeenCalledTimes(1);
    expect(isOnboardingSeen('admin')).toBe(true);

    // 验证无 DOM 按钮兜底时点遮罩派发 { open: false, commit: true }
    resetOnboardingSeen();
    document.querySelector('[data-testid="picker-list-apply"]')?.remove();
    const controlEvents: unknown[] = [];
    const onCtl = (e: Event): void => {
      controlEvents.push((e as CustomEvent).detail);
    };
    window.addEventListener(PICKER_TOUR_CONTROL_EVENT, onCtl);
    try {
      act(() => {
        vi.advanceTimersByTime(ONBOARDING_AUTO_DELAY_MS + 50);
        openOnboardingTour();
      });
      fireEvent.click(screen.getByTestId('onboarding-next'));
      fireEvent.click(screen.getByTestId('onboarding-next'));
      act(() => {
        window.dispatchEvent(
          new CustomEvent<PickerTourStateDetail>(PICKER_TOUR_STATE_EVENT, {
            detail: { open: true, view: 'list', groupCount: 2, draftCount: 0, hasPendingChanges: true },
          }),
        );
      });
      fireEvent.click(screen.getByTestId('onboarding-backdrop'));
      expect(controlEvents).toContainEqual({ open: false, commit: true });
    } finally {
      window.removeEventListener(PICKER_TOUR_CONTROL_EVENT, onCtl);
    }
  });

  it('访客登录或 viewer 挂载自动剥离 ?p=config 与管理台专属参数；isDashboardOnly 隐藏数据管理登录文案', async () => {
    window.history.replaceState(null, '', '/?p=config&s=price&sub=spec&preview=draft&c=SA');
    const res = await loginAsGuest();
    expect(res.ok).toBe(true);
    const q = new URLSearchParams(window.location.search);
    expect(q.get('p')).toBeNull();
    expect(q.get('s')).toBeNull();
    expect(q.get('sub')).toBeNull();
    expect(q.get('preview')).toBeNull();
    expect(q.get('c')).toBe('SA');

    // 只读看板不支持管理路由。带旧参数访问时，登录页仍可直接选择标准版。
    clearAuthSession();
    window.history.replaceState(null, '', '/?p=config&s=price');
    noteServerAppMode('dashboard');
    vi.spyOn(serviceModeMod, 'isServiceMode').mockReturnValue(true);
    render(
      <LoginGate>
        <div>app</div>
      </LoginGate>,
    );
    const cardText = screen.getByTestId('login-card').textContent ?? '';
    expect(screen.queryByTestId('login-admin-panel')).toBeNull();
    expect(cardText).not.toContain('数据管理需管理员登录');
    expect(cardText).not.toContain('数据管理与发布需使用管理员账号登录');
  });

  it('DataFallbackNotice 在无内置种子包（dimRegion.length === 0）且 404/error 时绝不宣称「显示内置数据」，并提供行内「重试」按钮', () => {
    const savedRegions = [...dimRegion];
    const reloadSpy = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: { ...window.location, reload: reloadSpy },
    });

    try {
      dimRegion.splice(0, dimRegion.length);
      expect(dimRegion.length).toBe(0);

      noteServerPackFallback('none');
      const { rerender } = render(<DataFallbackNotice />);
      const notice = screen.getByTestId('data-fallback-notice');
      expect(notice.textContent).toContain(
        '服务器尚无已发布的看板数据（请管理员在数据管理台执行「发布到看板」）',
      );
      expect(notice.textContent).not.toContain('内置数据');

      fireEvent.click(screen.getByTestId('data-fallback-retry'));
      expect(reloadSpy).toHaveBeenCalledTimes(1);

      noteServerPackFallback('error');
      rerender(<DataFallbackNotice />);
      // 触发重读状态
      act(() => {
        window.dispatchEvent(new Event('lpl:config-changed'));
      });
      expect(screen.getByTestId('data-fallback-notice').textContent).not.toContain('内置数据');
      expect(screen.getByTestId('data-fallback-retry')).toBeTruthy();
    } finally {
      dimRegion.splice(0, dimRegion.length, ...savedRegions);
    }
  });
});
