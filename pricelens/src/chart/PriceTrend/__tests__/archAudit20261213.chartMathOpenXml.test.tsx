// @vitest-environment jsdom
// ============================================================
// 2026-12-13 Track 3 架构审计回归测试：
// 覆盖 P0-3、P1-8、P1-9、P1-11、P1-12、P1-13、P1-14、P1-15、P1-18 全部数学、导出与简报契约。
// ============================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App as AntdApp } from 'antd';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { strFromU8, unzipSync } from 'fflate';
import { dimChannel, dimProduct, dimTime, factPriceWeekly } from '../../../data';
import { buildSeries } from '../../../dataModel/aggregate';
import { buildXlsx, normalizeSafeHttpLink } from '../../../dataModel/xlsx';
import type { DimProduct, FactPriceWeekly, Series, SeriesPoint } from '../../../dataModel/types';
import { CONFIG_CHANGED_EVENT } from '../../../state/lplKeys';
import { PageProvider } from '../../../state/PageContext';
import { FiltersProvider } from '../../../state/FiltersContext';
import { ChartContentProvider } from '../../../state/chartContent';
import { writePageViewState } from '../../../state/usePageViewState';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import type { FiltersState } from '../../../state/filtersTypes';
import { clearAuthSession, startAuthSession } from '../../../auth/session';
import FloatingQuickMenu from '../../../components/FloatingQuickMenu';
import Dashboard from '../../../pages/Dashboard';
import { clearMediaMemoryForTest, putMediaBlob } from '../../../briefing/mediaDb';
import {
  addBriefingSlide,
  deckSlideMediaKey,
  ensureBriefingMediaHydrated,
  getBriefingSnapshot,
  loadBriefingDeck,
  resetBriefingStoreForTest,
  saveBriefingDeck,
  setBriefingOpen,
  setBriefingPanelLayout,
  slideMediaKey,
  startEditingBriefingSlide,
} from '../../../briefing/store';
import {
  buildFilterRecipe,
  extractBriefingTableSnapshot,
  prepareCleanCaptureClone,
} from '../../../briefing/capture';
import { buildW49PptxBytes, readPngDimensions } from '../../../briefing/pptxExport';
import BriefingSidebar from '../../../briefing/BriefingSidebar';
import BriefingPreviewModal from '../../../briefing/BriefingPreviewModal';
import type { BriefingFilterRecipe, BriefingSlide } from '../../../briefing/types';
import {
  carriedPriceMapOf,
  collectVisibleValues,
  computeYAxis,
  enumerateBuckets,
  resolveNextYLimit,
  sliceSeriesWindow,
} from '../helpers';
import { rulerLayerOf } from '../rangeRuler';
import RangeRulerLayer from '../RangeRulerLayer';
import TrendTables, { type DetailBucket } from '../TrendTables';
import DrillModal from '../DrillModal';
import Chart from '../Chart';
import { waitForGeom } from './chartTestUtils';

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

/** 构造具有指定 IHDR 宽高的合法 PNG DataURL（验证 PPTX 从 PNG IHDR 读取真实纵横比） */
function makePngWithDimensions(width: number, height: number): string {
  const bytes = new Uint8Array(33);
  // PNG 8-byte magic
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13, false); // IHDR length
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // 'IHDR'
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  bytes[24] = 8; // bit depth
  bytes[25] = 2; // color type RGB
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return `data:image/png;base64,${btoa(bin)}`;
}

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

function createSpyIndexedDb(): {
  factory: IDBFactory;
  backing: Map<string, string>;
  getKeysRead: () => string[];
} {
  const backing = new Map<string, string>();
  const keysRead: string[] = [];
  const storeNames = new Set<string>(['blobs']);
  const makeStore = () => ({
    put(val: string, key: string) {
      backing.set(key, val);
      const req = { result: key, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
    get(key: string) {
      keysRead.push(key);
      const req = {
        result: backing.get(key),
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
      };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
    delete(key: string) {
      backing.delete(key);
      const req = { result: undefined, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
    getAllKeys() {
      const req = {
        result: [...backing.keys()],
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
      };
      queueMicrotask(() => req.onsuccess?.());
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
      queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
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
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  } as unknown as IDBFactory;
  return { factory, backing, getKeysRead: () => [...keysRead] };
}

// 可控宽度的 ResizeObserver 桩（供 Chart 几何就绪验证浮卡 zIndex 与 RangeRulerLayer 越界裁剪）
let roBoxWidth = 760;
const roCallbacks = new Set<ResizeObserverCallback>();
class ControlledResizeObserver {
  private cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(target: Element): void {
    roCallbacks.add(this.cb);
    setTimeout(
      () =>
        this.cb(
          [
            {
              target,
              contentRect: { width: roBoxWidth, height: 360 } as DOMRectReadOnly,
            } as ResizeObserverEntry,
          ],
          this as unknown as ResizeObserver,
        ),
      0,
    );
  }
  unobserve(): void {}
  disconnect(): void {
    roCallbacks.delete(this.cb);
  }
}

vi.mock('echarts/core', () => ({
  use: () => {},
  init: () => ({
    setOption: () => {},
    resize: () => {},
    dispose: () => {},
    on: () => {},
    off: () => {},
    getDom: () => document.createElement('div'),
  }),
}));

const mkPt = (bucketId: string, price: number | null, extra?: Partial<SeriesPoint>): SeriesPoint => ({
  bucketId,
  xLabel: `11-${bucketId.slice(-2)}`,
  anchorDate: `2026-11-${bucketId.slice(-2)}`,
  rrp: price != null ? price + 100 : null,
  price,
  missing: price == null,
  offer: null,
  url: 'https://example.com/item',
  shopName: 'Shop',
  platform: 'Amazon',
  ...extra,
});

const mkSeries = (key: string, brand: string, label: string, points: SeriesPoint[], extra?: Partial<Series>): Series => ({
  key,
  brand,
  label,
  color: brand === 'HUAWEI' ? '#c7000b' : '#1d1d1f',
  isOwn: brand === 'HUAWEI',
  skuIds: [],
  points,
  ...extra,
});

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
  weekLabel: 'W48',
  periodLabel: '2026W48（11-25）',
  currencyLabel: 'USD',
  title,
  footnote: `注：数据来源于${countryName}Amazon电渠 · 2026W48（11-25）`,
  viewTag: '产品组走势',
  captureKind: 'chart',
  imageDataUrl: TINY_PNG,
  imageWidth: 1200,
  imageHeight: 620,
  recipe: dummyRecipe(countryCode),
  ...extra,
});

const ORIG_PRODUCTS = dimProduct.slice();
const ORIG_FACTS = factPriceWeekly.slice();

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ControlledResizeObserver);
  roBoxWidth = 760;
  installMemoryStorage('localStorage');
  installMemoryStorage('sessionStorage');
  localStorage.clear();
  sessionStorage.clear();
  clearAuthSession();
  clearMediaMemoryForTest();
  resetBriefingStoreForTest();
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
  roCallbacks.clear();
  if (dimProduct.length !== ORIG_PRODUCTS.length) {
    dimProduct.splice(0, dimProduct.length, ...ORIG_PRODUCTS);
  }
  if (factPriceWeekly.length !== ORIG_FACTS.length) {
    factPriceWeekly.splice(0, factPriceWeekly.length, ...ORIG_FACTS);
    window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
  }
  clearAuthSession();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('P0-3 · F2 调出修改保存时保留原幻灯片 captureKind（chart_table / table / chart）', () => {
  it('Dashboard 调出修改 chart_table 幻灯片后点击 F2 顶舱 ✓ 蓝球（briefing-collect-btn）保留 chart_table 与原生 PPTX 明细表', async () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
    const prod = ORIG_PRODUCTS.find((p) => p.industry === 'phone' && p.countries.includes('SA'))!;
    const recipe = buildFilterRecipe(
      makeFiltersState({
        countryCode: 'SA',
        industry: 'phone',
        mains: [
          {
            id: 'g-sa-1',
            main: { modelId: prod.model_id, romram: prod.romram, skuIds: [prod.sku_id], platform: null },
            compares: [],
          },
        ],
      }),
      false,
      'products',
    );
    const initialTable = {
      currencyCode: 'USD',
      headers: ['产品', '配置', '指标 (USD)', 'W48 (11-25)'],
      rows: [[prod.model_name, prod.romram, '折后价', '999']],
      totalRows: 1,
    };
    const slide = addBriefingSlide(
      makeSlide('SA', '沙特', '沙特手机图加表页', {
        captureKind: 'chart_table',
        table: initialTable,
        recipe,
      }),
    );
    setBriefingOpen(true);

    render(
      <AntdApp>
        <PageProvider>
          <FiltersProvider>
            <ChartContentProvider>
              <SlotUiProvider>
                <Dashboard />
              </SlotUiProvider>
            </ChartContentProvider>
          </FiltersProvider>
        </PageProvider>
      </AntdApp>,
    );

    fireEvent.click(screen.getByTestId('briefing-slide-reedit'));
    await waitFor(() => expect(getBriefingSnapshot().editingSlideId).toBe(slide.id));
    await waitFor(() => expect(screen.getByTestId('detail-table-section')).toBeTruthy());

    // 点击 F2 顶舱蓝色 ✓ 按钮：不得把 chart_table 降级成纯 chart 删掉明细表
    fireEvent.click(screen.getByTestId('briefing-collect-btn'));
    await waitFor(() => expect(getBriefingSnapshot().editingSlideId).toBeNull());

    const updated = getBriefingSnapshot().slides.find((s) => s.id === slide.id)!;
    expect(updated.captureKind).toBe('chart_table');
    expect(updated.table).toBeDefined();
    expect(updated.table!.rows.length).toBeGreaterThan(0);
  });
});

describe('P1-8 & P1-9 · 简报冷启动按需懒水合、退出登录自动关抽屉与屏外 Canvas 零编码跳过', () => {
  it('冷启动仅从 IndexedDB 回填当前活跃 slides，不预载 10 套已存套组大图；loadBriefingDeck 按需加载目标套组；退出登录自动收起浮板', async () => {
    const prevIdb = globalThis.indexedDB;
    const { factory, backing, getKeysRead } = createSpyIndexedDb();
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory });

    try {
      clearMediaMemoryForTest();
      resetBriefingStoreForTest();

      const activeSlide = addBriefingSlide(makeSlide('SA', '沙特', '活跃页'));
      const saved1 = saveBriefingDeck('历史套组一');
      const saved2 = saveBriefingDeck('历史套组二');
      expect(saved1.ok && saved2.ok).toBe(true);
      const deck1Id = saved1.ok ? saved1.deck.id : '';
      const deck2Id = saved2.ok ? saved2.deck.id : '';

      await waitFor(() => {
        expect(backing.get(slideMediaKey(activeSlide.id))).toBe(TINY_PNG);
        expect(backing.get(deckSlideMediaKey(deck1Id, activeSlide.id))).toBe(TINY_PNG);
        expect(backing.get(deckSlideMediaKey(deck2Id, activeSlide.id))).toBe(TINY_PNG);
      });

      // 模拟浏览器冷启动刷新：清空内存缓存后重建 store 并等待活跃页水合完毕
      clearMediaMemoryForTest();
      resetBriefingStoreForTest();
      await ensureBriefingMediaHydrated();

      // 活跃页截图已水合；已存套组在内存中保持轻量元数据（imageDataUrl 为 undefined，未读取 deck:* 大图）
      expect(getBriefingSnapshot().slides[0].imageDataUrl).toBe(TINY_PNG);
      expect(getBriefingSnapshot().decks[0].slides[0].imageDataUrl).toBeUndefined();
      expect(getBriefingSnapshot().decks[1].slides[0].imageDataUrl).toBeUndefined();
      expect(getKeysRead().filter((k) => k.startsWith('deck:'))).toHaveLength(0);

      // 按需载入套组一：仅从 IndexedDB 加载套组一，套组二仍不加载到内存
      clearMediaMemoryForTest();
      loadBriefingDeck(deck1Id);
      await waitFor(() => expect(getBriefingSnapshot().slides[0].imageDataUrl).toBe(TINY_PNG));
      expect(getBriefingSnapshot().decks.find((d) => d.id === deck2Id)?.slides[0].imageDataUrl).toBeUndefined();

      // 登录态退出（clearAuthSession -> AUTH_CHANGED_EVENT）：立即关闭 open 并清除 editingSlideId
      startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
      setBriefingOpen(true);
      startEditingBriefingSlide(getBriefingSnapshot().slides[0].id, dummyRecipe('SA'));
      setBriefingOpen(true);
      expect(getBriefingSnapshot().open).toBe(true);
      expect(getBriefingSnapshot().editingSlideId).not.toBeNull();

      clearAuthSession('logout');
      expect(getBriefingSnapshot().open).toBe(false);
      expect(getBriefingSnapshot().editingSlideId).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: prevIdb });
    }
  });

  it('prepareCleanCaptureClone 跳过横向滚出视口外的屏外 <canvas> toDataURL 调用', () => {
    const mockRect = (el: Element, left: number, width: number): void => {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        left,
        top: 0,
        right: left + width,
        bottom: 400,
        width,
        height: 400,
        x: left,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect);
    };

    const root = document.createElement('div');
    mockRect(root, 0, 800);

    const visibleCanvas = document.createElement('canvas');
    mockRect(visibleCanvas, 40, 360);
    const visSpy = vi.spyOn(visibleCanvas, 'toDataURL').mockReturnValue(TINY_PNG);

    const offRightCanvas = document.createElement('canvas');
    mockRect(offRightCanvas, 820, 360);
    const offRightSpy = vi.spyOn(offRightCanvas, 'toDataURL').mockReturnValue(TINY_PNG);

    const offLeftCanvas = document.createElement('canvas');
    mockRect(offLeftCanvas, -380, 360);
    const offLeftSpy = vi.spyOn(offLeftCanvas, 'toDataURL').mockReturnValue(TINY_PNG);

    root.append(visibleCanvas, offRightCanvas, offLeftCanvas);
    document.body.appendChild(root);

    try {
      const { clone } = prepareCleanCaptureClone(root, { width: 800, height: 420 });
      expect(visSpy).toHaveBeenCalledTimes(1);
      expect(offRightSpy).not.toHaveBeenCalled();
      expect(offLeftSpy).not.toHaveBeenCalled();
      expect(clone.querySelectorAll('img')).toHaveLength(1);
      expect(clone.querySelectorAll('[data-offscreen-canvas-skipped="true"]')).toHaveLength(2);
    } finally {
      root.remove();
    }
  });

  it('Dashboard 多分屏采集：临时置 scrollSnapType="none" 并在 finally 还原，按子面板真实 offsetLeft/gap 去重步进，不重复采集钳制尾页', async () => {
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
    const saPhones = ORIG_PRODUCTS.filter((p) => p.industry === 'phone' && p.countries.includes('SA')).slice(0, 4);
    writeFilterMainsForTest(saPhones);

    const { container } = render(
      <AntdApp>
        <PageProvider>
          <FiltersProvider>
            <ChartContentProvider>
              <SlotUiProvider>
                <Dashboard />
              </SlotUiProvider>
            </ChartContentProvider>
          </FiltersProvider>
        </PageProvider>
      </AntdApp>,
    );

    const scroller = await waitFor(() => {
      const el = container.querySelector<HTMLElement>('.price-trend-split-scroll');
      expect(el).toBeTruthy();
      return el!;
    });

    // 模拟 1200px 视口 + 12px gap 的 4 面板分图轨道（总宽 1604，maxScroll = 404）
    scroller.style.scrollSnapType = 'x proximity';
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 1200 });
    Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 1604 });
    let curScrollLeft = 0;
    const snapStatesDuringScroll: string[] = [];
    Object.defineProperty(scroller, 'scrollLeft', {
      configurable: true,
      get: () => curScrollLeft,
      set: (val: number) => {
        snapStatesDuringScroll.push(scroller.style.scrollSnapType);
        curScrollLeft = Math.max(0, Math.min(404, val));
      },
    });
    const childPanels = Array.from(scroller.children) as HTMLElement[];
    childPanels.forEach((panel, idx) => {
      Object.defineProperty(panel, 'offsetLeft', { configurable: true, value: idx * 404 });
      Object.defineProperty(panel, 'offsetWidth', { configurable: true, value: 392 });
    });

    fireEvent.click(screen.getByTestId('briefing-collect-btn'));
    await waitFor(() => expect(getBriefingSnapshot().slides.length).toBe(2));

    // 步进滚动期间 scrollSnapType 临时被置为 'none'，采集完成后精确还原为 'x proximity' 且 scrollLeft 归零
    expect(snapStatesDuringScroll.some((s) => s === 'none')).toBe(true);
    expect(scroller.style.scrollSnapType).toBe('x proximity');
    expect(scroller.scrollLeft).toBe(0);
    expect(getBriefingSnapshot().slides[0].title).toContain('（1/2）');
    expect(getBriefingSnapshot().slides[1].title).toContain('（2/2）');
  });
});

function writeFilterMainsForTest(products: DimProduct[]): void {
  const state = makeFiltersState({
    countryCode: 'SA',
    industry: 'phone',
    viewMode: 'compare',
    mains: products.map((p, i) => ({
      id: `slot-${i + 1}`,
      main: { modelId: p.model_id, romram: p.romram, skuIds: [p.sku_id], platform: null },
      compares: [],
    })),
  });
  localStorage.setItem('LPL3.filters', JSON.stringify(state));
}

describe('P1-11 · OpenXML (.xlsx & .pptx) 严格规范合规校验', () => {
  it('xlsx.ts：Shopee/MercadoLibre 特殊字符 URL 百分号编码（不二次编码已有 %XX、保留 IPv6 主机字面量），整数与 4 位汇率小数分样式，表头 applyFont="1"', () => {
    const shopeeUrl = 'https://shopee.co.th/Phone-i.10.20?sp_atk=a{1}|b^c`d&arr=[1,2]&space=hello world&enc=%20%7B';
    const normalized = normalizeSafeHttpLink(shopeeUrl)!;
    expect(normalized).toBe(
      'https://shopee.co.th/Phone-i.10.20?sp_atk=a%7B1%7D%7Cb%5Ec%60d&arr=%5B1,2%5D&space=hello%20world&enc=%20%7B',
    );

    const ipv6Url = normalizeSafeHttpLink('http://[2001:db8::1]:8080/item/[tag]{ok}')!;
    expect(ipv6Url).toBe('http://[2001:db8::1]:8080/item/%5Btag%5D%7Bok%7D');
    expect(normalizeSafeHttpLink('javascript:alert(1)')).toBeNull();

    const files = unzipSync(
      buildXlsx([
        {
          name: 'OpenXML合规',
          rows: [
            ['产品', '折后价', '汇率', '渠道链接'],
            ['Mate 70', 1282, 0.2666, { v: 'Shopee', l: shopeeUrl }],
            ['Pura 80', { v: 12.5, f: 'num' }, { v: 0.125, f: 'pct' }, '—'],
          ],
        },
      ]),
    );
    const stylesXml = strFromU8(files['xl/styles.xml']);
    const sheetXml = strFromU8(files['xl/worksheets/sheet1.xml']);
    const relsXml = strFromU8(files['xl/worksheets/_rels/sheet1.xml.rels']);

    // 表头加粗 xf 具备 applyFont="1" 与 vertical="center"；自定义格式含 0.0% 与 #,##0.00##
    expect(stylesXml).toContain('<numFmt numFmtId="165" formatCode="#,##0.00##"/>');
    expect(stylesXml).toContain(
      '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" applyFont="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>',
    );
    // 整数 1282 走 s="2"（#,##0），小数 0.2666 与 12.5 走 s="8"（#,##0.00##），百分比走 s="1"
    expect(sheetXml).toContain('<c r="B2" s="2"><v>1282</v></c>');
    expect(sheetXml).toContain('<c r="C2" s="8"><v>0.2666</v></c>');
    expect(sheetXml).toContain('<c r="B3" s="8"><v>12.5</v></c>');
    expect(sheetXml).toContain('<c r="C3" s="1"><v>0.125</v></c>');
    // 外部超链接 Target 不含裸 { } | ^ ` [ ]
    expect(relsXml).not.toMatch(/[{}|^`[\]]/);
    expect(relsXml).toContain('%7B1%7D%7Cb%5Ec%60d');
  });

  it('pptxExport.ts：校验 PNG 魔数、宽高缺失时从 PNG IHDR 读取精确纵横比，且 presentation.xml.rels 声明 theme1.xml 无 rId 冲突', () => {
    const customPng = makePngWithDimensions(800, 200); // 4:1 宽高比（明显区别于默认 1200:620）
    const rawHeaderBytes = Uint8Array.from(atob(customPng.split(',')[1]), (c) => c.charCodeAt(0));
    expect(readPngDimensions(rawHeaderBytes)).toEqual({ width: 800, height: 200 });

    const corruptPng = `data:image/png;base64,${btoa('not-a-valid-png-binary-payload-at-all')}`;

    const sValid = addBriefingSlide(
      makeSlide('SA', '沙特', 'IHDR宽高读取页', {
        imageDataUrl: customPng,
        imageWidth: undefined,
        imageHeight: undefined,
      }),
    );
    addBriefingSlide(
      makeSlide('SA', '沙特', '损坏PNG降级页', {
        imageDataUrl: corruptPng,
        imageWidth: 0,
        imageHeight: 0,
      }),
    );
    expect(sValid.imageWidth).toBeUndefined();

    const { bytes } = buildW49PptxBytes(getBriefingSnapshot().slides, true);
    const files = unzipSync(bytes);
    const presRels = strFromU8(files['ppt/_rels/presentation.xml.rels']);
    const presXml = strFromU8(files['ppt/presentation.xml']);

    // presentation.xml.rels 必须声明 theme/theme1.xml，且所有 rId 唯一无冲突
    expect(presRels).toContain('Target="theme/theme1.xml"');
    const rIds = Array.from(presRels.matchAll(/Id="(rId\d+)"/g), (m) => m[1]);
    expect(new Set(rIds).size).toBe(rIds.length);
    const sldRefs = Array.from(presXml.matchAll(/<p:sldId id="\d+" r:id="(rId\d+)"\/>/g), (m) => m[1]);
    expect(sldRefs).toHaveLength(3); // 1 封面 + 2 内容页
    for (const ref of sldRefs) {
      expect(rIds).toContain(ref);
    }

    // 第 2 页（IHDR 800×200 = 4:1）：areaW = 11627364 -> fitW = 11627364, fitH = round(11627364 / 4) = 2906841
    const slide2Xml = strFromU8(files['ppt/slides/slide2.xml']);
    expect(slide2Xml).toContain('cx="11627364" cy="2906841"');

    // 第 3 页（非法 PNG 魔数）：安全降级为提示框，不写入损坏媒体文件
    const slide3Xml = strFromU8(files['ppt/slides/slide3.xml']);
    expect(slide3Xml).toContain('EmptyCaptureNote');
    expect(files['ppt/media/image2.png']).toBeUndefined();
  });
});

describe('P1-12 · carrySingleGap 跨不连续面板合并宽表、PPTX 快照窗口边缘沿用与自动 Y 轴防裁切', () => {
  it('合并视图跨两个不连续面板拼接点列时绝不伪造多周缺口假沿用价', () => {
    // 真实全序列中 W41..W43 连续缺 3 周（绝非单周缺口）：面板 1 看 [W40, W41]，面板 2 看 [W44, W45]
    const full = mkSeries('m1__256GB', 'HUAWEI', 'Mate 70', [
      mkPt('202640', 1000),
      mkPt('202641', null),
      mkPt('202642', null),
      mkPt('202643', null),
      mkPt('202644', 900),
      mkPt('202645', 880),
    ]);
    const [panel1Series] = sliceSeriesWindow([full], 0, 1); // W40=1000, W41=null
    const [panel2Series] = sliceSeriesWindow([full], 4, 5); // W44=900, W45=880
    expect(carriedPriceMapOf(panel1Series.points).size).toBe(0);
    expect(carriedPriceMapOf(panel2Series.points).size).toBe(0);

    const bks1: DetailBucket[] = panel1Series.points.map((p) => ({ id: p.bucketId, xLabel: p.xLabel, anchorDate: p.anchorDate }));
    const bks2: DetailBucket[] = panel2Series.points.map((p) => ({ id: p.bucketId, xLabel: p.xLabel, anchorDate: p.anchorDate }));
    writePageViewState('dashboard.detailLayout', 'merged');

    // 同时测试经 sliceSeriesWindow 切片的面板与直接构造的裸点列在「合并视图」下均不伪造沿用价
    const rawPanel1 = mkSeries('m2__512GB', 'APPLE', 'iPhone 18', [mkPt('202640', 1200), mkPt('202641', null)]);
    const rawPanel2 = mkSeries('m2__512GB', 'APPLE', 'iPhone 18', [mkPt('202644', 1100), mkPt('202645', 1080)]);

    const { container } = render(
      <FiltersProvider>
        <SlotUiProvider>
          <TrendTables
            groups={[
              { id: 'g1', mainKey: panel1Series.key, series: [panel1Series, rawPanel1], buckets: bks1 },
              { id: 'g2', mainKey: panel2Series.key, series: [panel2Series, rawPanel2], buckets: bks2 },
            ]}
            buckets={[...bks1, ...bks2]}
            currency="usd"
            granularity="week"
            carrySingleGap
          />
        </SlotUiProvider>
      </FiltersProvider>,
    );

    // W41 属于 3 周缺口，合并视图拼接 [W40, W41(null), W44, W45] 后仍绝不能标出任何 (沿用)
    expect(container.querySelectorAll('[data-carried-cell="true"]')).toHaveLength(0);
  });

  it('extractBriefingTableSnapshot 保留窗口首尾单周沿用价（<price>*），且非同步多面板同型号/SKU 跨周归并不丢数据', () => {
    const full = mkSeries('m1__256GB', 'HUAWEI', 'Mate 70', [
      mkPt('202640', 1100),
      mkPt('202641', null), // 单周缺口，切片后位于 index 0（窗口左边界）
      mkPt('202642', 980),
      mkPt('202643', 960),
      mkPt('202644', 940),
    ]);
    const [winLeft] = sliceSeriesWindow([full], 1, 2); // W41(carried 1100), W42(980)
    const [winRight] = sliceSeriesWindow([full], 3, 4); // W43(960), W44(940)

    const bksLeft = winLeft.points.map((p) => ({ id: p.bucketId, xLabel: p.xLabel, anchorDate: p.anchorDate }));
    const bksRight = winRight.points.map((p) => ({ id: p.bucketId, xLabel: p.xLabel, anchorDate: p.anchorDate }));

    const snap = extractBriefingTableSnapshot({
      groups: [
        { id: 'g1', mainKey: winLeft.key, series: [winLeft], buckets: bksLeft },
        { id: 'g2', mainKey: winRight.key, series: [winRight], buckets: bksRight },
      ],
      buckets: [...bksLeft, ...bksRight],
      currency: 'usd',
      countryCode: 'SA',
      granularity: 'week',
      priceTypes: { discounted: true, rrp: false },
      carrySingleGap: true,
    })!;

    expect(snap).toBeDefined();
    expect(snap.rows).toHaveLength(1);
    // W41 窗口左边缘沿用 1,100*，且第 2 面板 W43=960、W44=940 完整合入同一行而非被 seenSeries 丢弃
    expect(snap.rows[0].slice(3)).toEqual(['1,100*', '980', '960', '940']);

    // 同时验证自动 Y 轴包含窗口左边缘沿用高价 1500，绝不把沿用空心点裁出绘图区顶边
    const highEdgeFull = mkSeries('m2__256GB', 'HUAWEI', 'Pura 90', [
      mkPt('202640', 1500),
      mkPt('202641', null), // 沿用 1500
      mkPt('202642', 900),
      mkPt('202643', 880),
    ]);
    const [highEdgeSliced] = sliceSeriesWindow([highEdgeFull], 1, 3);
    const visVals = collectVisibleValues([highEdgeSliced], { discounted: true, rrp: false });
    expect(visVals).toContain(1500);
    const scale = computeYAxis({
      series: [highEdgeSliced],
      priceTypes: { discounted: true, rrp: false },
      sliderScale: 1,
    });
    expect(scale.max).toBeGreaterThanOrEqual(1500);
  });
});

describe('P1-13 · 裸机 RRP 与套装行隔离（aggregate.ts）及 DrillModal 同型号多 SKU / 多平台消歧', () => {
  it('仅含套装行的周次绝不将套装 MSRP 写入裸机 RRP；无折后价的纯裸机 RRP 行正常输出 RRP 点', () => {
    const baseProd = ORIG_PRODUCTS.find((p) => p.industry === 'phone' && p.countries.includes('SA'))!;
    const ch = dimChannel.find((c) => c.country_code === 'SA')!;
    const w1 = dimTime[0]!.week_id;
    const w2 = dimTime[1]!.week_id;

    const modelId = 'syn-rrp-isolation-model';
    const skuId = `${modelId}__12-256gb`;
    const synProd: DimProduct = {
      ...baseProd,
      model_id: modelId,
      sku_id: skuId,
      model_name: 'Syn RRP Isolation',
      romram: '12+256GB',
      countries: ['SA'],
    };
    dimProduct.push(synProd);

    const mkFact = (weekId: string, overrides: Partial<FactPriceWeekly>): FactPriceWeekly => ({
      country_code: 'SA',
      sku_id: skuId,
      week_id: weekId,
      channel_id: ch.channel_id,
      seller: 'Official',
      rrp_local: null,
      price_local: null,
      fx: 3.75,
      rrp_usd: null,
      price_usd: null,
      discount_display: null,
      discount_actual: null,
      bundle: false,
      installment: null,
      promo_text: null,
      url: 'https://example.com',
      screenshot: '',
      crawled_at: '2026-11-01',
      crawl_status: 'ok',
      ...overrides,
    });

    // w1: 只有套装行（bundle: true，套装划线价 $1399）→ 折后价回退套装价 $899，但裸机 rrp 必须为 null！
    // w2: 只有裸机官方划线价行（bundle: false, price_usd: null, rrp_usd: 1099）→ price 为 null，但裸机 rrp 正常输出 1099！
    factPriceWeekly.push(
      mkFact(w1, { bundle: true, price_usd: 899, price_local: 899 * 3.75, rrp_usd: 1399, rrp_local: 1399 * 3.75 }),
      mkFact(w2, { bundle: false, price_usd: null, price_local: null, rrp_usd: 1099, rrp_local: 1099 * 3.75 }),
    );
    window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));

    const [built] = buildSeries({
      groups: [
        {
          modelId,
          romram: '12+256GB',
          skuIds: [skuId],
          isOwn: true,
          platform: { platforms: [ch.platform], shopIds: [] },
        },
      ],
      granularity: 'week',
      startBucket: w1,
      endBucket: w2,
      currency: 'usd',
      agg: 'avg',
      scope: { countryCode: 'SA', industry: 'phone' },
    });

    expect(built.points[0].bucketId).toBe(w1);
    expect(built.points[0].price).toBe(899);
    expect(built.points[0].rrp).toBeNull();

    expect(built.points[1].bucketId).toBe(w2);
    expect(built.points[1].price).toBeNull();
    expect(built.points[1].rrp).toBe(1099);
  });

  it('DrillModal 对共享 modelId + romram 的多 SKU / 多平台 peerGroups 零碰撞保留全部折线，并在切换焦点时动态更新顶部平台口径标签', async () => {
    const monthId = dimTime[dimTime.length - 1]!.month_id;
    const gAmazon = {
      modelId: 'own-mate-70',
      romram: '12+512GB',
      skuIds: ['own-mate-70__512__black'],
      isOwn: true,
      platform: { platforms: ['Amazon'], shopIds: [] },
    };
    const gNoon = {
      modelId: 'own-mate-70',
      romram: '12+512GB',
      skuIds: ['own-mate-70__512__white'],
      isOwn: true,
      platform: { platforms: ['Noon'], shopIds: [] },
    };

    render(
      <DrillModal
        info={{
          group: gAmazon,
          label: 'Mate 70 (Amazon)',
          originGran: 'month',
          originBucket: monthId,
          peerGroups: [
            { group: gAmazon, label: 'Mate 70 · Amazon', isTarget: true, color: '#c7000b' },
            { group: gNoon, label: 'Mate 70 · Noon', isTarget: false, color: '#0070f3' },
          ],
        }}
        currency="usd"
        agg="min"
        priceTypes={{ discounted: true, rrp: false }}
        platform={gAmazon.platform}
        buildRange={(grp, gran, s, e) => {
          const bks = enumerateBuckets(gran, s, e);
          const isAmazon = grp.platform?.platforms[0] === 'Amazon';
          // 故意返回相同的裸 s.key（模拟单组调用 buildSeries 未附加 __sku: 后缀）
          return [
            mkSeries(
              `${grp.modelId}__${grp.romram}`,
              'HUAWEI',
              isAmazon ? 'Mate 70 Amazon' : 'Mate 70 Noon',
              bks.map((b, idx) => mkPt(b.id, (isAmazon ? 900 : 940) + idx * 5)),
              { skuIds: grp.skuIds, platform: grp.platform },
            ),
          ];
        }}
        onClose={vi.fn()}
      />,
    );

    const legend = await screen.findByTestId('drill-peer-legend');
    const pills = within(legend).getAllByTestId('drill-peer-pill');
    // 两条同 modelId+romram 系列均完整保留，零丢线
    expect(pills).toHaveLength(2);
    expect(document.body.textContent).toContain('口径：Amazon');

    // 点击切换到 Noon 系列：顶部「口径：」动态更新为 Noon
    fireEvent.click(pills[1]);
    expect(pills[1].getAttribute('aria-pressed')).toBe('true');
    expect(document.body.textContent).toContain('口径：Noon');
  });
});

describe('P1-14 & P1-15 & P1-18 · RangeRulerLayer 越界隐藏、手动 yLimit 禁断轴、浮卡 240 层级与简报去毛玻璃视觉契约', () => {
  it('手动 yLimit 激活时强制禁用自动断轴（breaks: []），且清空单侧限位后保留另一侧限位绝不反转 min >= max', () => {
    // 构造上下悬殊两簇数据（自动模式下必触发断轴）
    const bimodalSeries = [
      mkSeries('s-high', 'HUAWEI', 'Mate XT', [mkPt('202641', 2200), mkPt('202642', 2250)]),
      mkSeries('s-low', 'HUAWEI', 'Band 10', [mkPt('202641', 40), mkPt('202642', 45)]),
    ];
    const autoScale = computeYAxis({
      series: bimodalSeries,
      priceTypes: { discounted: true, rrp: false },
      sliderScale: 1,
      allowBreak: true,
    });
    expect(autoScale.breaks.length).toBeGreaterThan(0);

    // 激活任意单侧或双侧手动 yLimit → 自动断轴必须关闭（breaks: []）且段域严格递增
    const manualScale = computeYAxis({
      series: bimodalSeries,
      priceTypes: { discounted: true, rrp: false },
      sliderScale: 1,
      allowBreak: true,
      yMin: 800,
      yMax: null,
    });
    expect(manualScale.breaks).toEqual([]);
    expect(manualScale.max).toBeGreaterThan(manualScale.min);

    // 数据在 [850, 1150] 时设置上限 600 后再清空下限（min -> null, max = 600）：computeYAxis 不反转、不丢弃上限 600
    const midSeries = [mkSeries('s-mid', 'HUAWEI', 'Pura', [mkPt('202641', 850), mkPt('202642', 1150)])];
    const clearedMin = resolveNextYLimit({ min: 0, max: 600 }, 'min', null, {
      dataMin: 850,
      dataMax: 1150,
    });
    expect(clearedMin).toEqual({ min: null, max: 600 });
    const singleMaxScale = computeYAxis({
      series: midSeries,
      priceTypes: { discounted: true, rrp: false },
      sliderScale: 1,
      yMin: clearedMin.min,
      yMax: clearedMin.max,
    });
    expect(singleMaxScale.min).toBeLessThan(singleMaxScale.max);
    expect(singleMaxScale.max).toBe(600);
    expect(singleMaxScale.manualMax).toBe(true);
  });

  it('RangeRulerLayer 在端点超出手动 Y 轴量程时裁切量尺竖线并隐藏越界端点圆点与价标，不把越界价格钉在顶/底框线上', () => {
    // 期初 $1400 超出手动 yMax=$1000（y 被钳在 plotTop=36），期末 $800 在量程内（y=180）
    const model = rulerLayerOf({
      mode: 'trend',
      start: 0,
      end: 2,
      unitNoun: '周',
      plotLeft: 80,
      plotRight: 680,
      colW: 200,
      formatPrice: (v) => `$${v}`,
      measure: (t, sz) => t.length * sz * 0.6,
      sides: [
        {
          kind: 'price',
          values: [1400, 1100, 800],
          valid: (v): v is number => v != null && v > 0,
          yOf: (v) => Math.min(260, Math.max(36, 36 + ((1000 - v) / 400) * 224)),
          top: 36,
          bottom: 260,
          color: '#c7000b',
        },
      ],
      others: [
        {
          key: 'cmp-out',
          color: '#1d1d1f',
          values: [1500, 1450, 1300], // 全部越界 -> yOf 返回 NaN
          valid: (v): v is number => v != null && v > 0,
          yOf: (v) => (v >= 600 && v <= 1000 ? 120 : Number.NaN),
          top: 36,
          bottom: 260,
        },
      ],
    });

    const { container } = render(
      <div style={{ position: 'relative', width: 720, height: 300 }}>
        <RangeRulerLayer
          model={model}
          mode="trend"
          onClear={vi.fn()}
          dragging={false}
          plotLeft={80}
          plotRight={680}
          plotTop={36}
          bandBottom={260}
          rangeText="W41 – W43"
          unitNoun="周"
          summary="摘要"
          formatMarker={(_k, v) => String(v)}
          measure={(t, sz) => t.length * sz * 0.6}
          isPriceInScale={(v) => v >= 600 && v <= 1000}
        />
      </div>,
    );

    const rulerSvg = container.querySelector('[data-testid="range-ruler"]')!;
    // 越界的 1400 不得渲染端点标价与圆点，仅有量程内的 800 渲染 1 枚端点价标
    const markerTexts = Array.from(rulerSvg.querySelectorAll('text')).map((el) => el.textContent);
    expect(markerTexts).toContain('800');
    expect(markerTexts).not.toContain('1400');
    // 越界竞品变价点被彻底隐藏，不压在 plotTop 框线上
    expect(rulerSvg.querySelectorAll('[data-testid="range-change-dot"]')).toHaveLength(0);
    // 量尺竖线本身仍保留并被裁切在 [36, 260] 之内
    const priceGroup = rulerSvg.querySelector('[data-testid="range-ruler-price"]')!;
    expect(priceGroup.querySelectorAll('line').length).toBeGreaterThanOrEqual(1);
  });

  it('Chart 悬停浮卡默认 zIndex 提升至 240（高于 F2 水银柱 220），且 BriefingSidebar / BriefingPreviewModal 移除毛玻璃并对齐标准圆角令牌', async () => {
    const s = [mkSeries('s1', 'HUAWEI', 'Mate 70', [mkPt('202641', 900), mkPt('202642', 920)])];
    const { container } = render(
      <Chart
        series={s}
        granularity="week"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        gridLeft={80}
        gridTop={36}
        tipMode="wow"
      />,
    );

    await waitForGeom(container);
    const host = container.firstElementChild as HTMLElement;
    fireEvent.mouseMove(host, { clientX: 220, clientY: 120 });

    const tipStack = await screen.findByTestId('tip-stack');
    expect(tipStack.style.zIndex).toBe('240');

    // 验证 BriefingSidebar（filmstrip 与 popover 双态）零 backdropFilter、纯白实底与 12px 圆角令牌
    const slide = addBriefingSlide(makeSlide('SA', '沙特', '视觉令牌校验页'));
    setBriefingOpen(true);
    setBriefingPanelLayout('filmstrip');

    render(
      <AntdApp>
        <BriefingSidebar onReEditSlide={vi.fn()} />
        <BriefingPreviewModal
          open
          slides={[slide]}
          autoCountryCover={false}
          onClose={vi.fn()}
          onDownload={vi.fn()}
        />
      </AntdApp>,
    );

    const sidebar = screen.getByTestId('briefing-sidebar');
    expect(sidebar.style.backdropFilter).toBe('');
    expect(sidebar.style.borderRadius).toBe('12px');
    expect(sidebar.style.background).toBe('rgb(255, 255, 255)');

    const thumb = screen.getByTestId('briefing-preview-thumb');
    expect(thumb.style.borderRadius).toBe('8px');

    // 报告面板展开期间（data-report-open="true"），F2 顶舱悬停不滑出横向快选胶囊条，但直接点 + 仍可工作
    const onAddDirect = vi.fn();
    render(
      <AntdApp>
        <FloatingQuickMenu fixMode={false} onToggleFixMode={vi.fn()} onAddReport={onAddDirect} hasDetailTable />
      </AntdApp>,
    );
    const dock = screen.getByTestId('floating-quick-menu');
    expect(dock.getAttribute('data-report-open')).toBe('true');
    const collectBtn = screen.getByTestId('briefing-collect-btn');
    fireEvent.mouseEnter(collectBtn.parentElement!);
    expect(screen.getByTestId('briefing-collect-chart-table').getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(collectBtn);
    expect(onAddDirect).toHaveBeenCalledWith('chart');
  });
});
