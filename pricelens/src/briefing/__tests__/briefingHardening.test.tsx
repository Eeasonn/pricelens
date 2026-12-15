// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App as AntdApp } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { strFromU8, unzipSync } from 'fflate';
import { dimProduct, dimRegion, dimTime } from '../../data';
import type { Series } from '../../dataModel/types';
import type { FiltersState } from '../../state/filtersTypes';
import { VIEW_STATE_PREFIX, writePageViewState } from '../../state/usePageViewState';
import {
  clearMediaMemoryForTest,
  deleteMediaBlob,
  getMediaBlob,
  pruneMediaBlobs,
  putMediaBlob,
} from '../mediaDb';
import {
  BRIEFING_DECKS_KEY,
  BRIEFING_STATE_KEY,
  BRIEFING_TABLE_ROWS_PER_SLIDE,
  addBriefingSlide,
  buildDeckOutline,
  clearBriefingSlides,
  deckSlideMediaKey,
  getBriefingSnapshot,
  hydrateBriefingMedia,
  loadBriefingDeck,
  resetBriefingStoreForTest,
  saveBriefingDeck,
  setBriefingOpen,
  slideMediaKey,
  updateBriefingSlide,
} from '../store';
import {
  INLINED_STYLE_PROPS,
  buildFilterRecipe,
  deriveBriefingMeta,
  extractBriefingTableSnapshot,
  prepareCleanCaptureClone,
} from '../capture';
import * as pptxExportMod from '../pptxExport';
import { buildW49PptxBytes, escXml } from '../pptxExport';
import BriefingSidebar from '../BriefingSidebar';
import Dashboard from '../../pages/Dashboard';
import { PageProvider } from '../../state/PageContext';
import { FiltersProvider } from '../../state/FiltersContext';
import { ChartContentProvider } from '../../state/chartContent';
import { SlotUiProvider } from '../../components/ProductPicker/slotUi';
import type { BriefingFilterRecipe, BriefingSlide } from '../types';

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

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

/** 轻量同步微任务模拟 IDBFactory，用于单测完整覆盖 IndexedDB 读写与冷启动异步回填 */
function createFakeIndexedDb(): { factory: IDBFactory; backing: Map<string, string> } {
  const backing = new Map<string, string>();
  const storeNames = new Set<string>(['blobs']);

  const makeStore = (onWrite?: () => void) => ({
    put(val: string, key: string) {
      backing.set(key, val);
      onWrite?.();
      const req = { result: key, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
    get(key: string) {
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
      onWrite?.();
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
    objectStoreNames: {
      contains: (n: string) => storeNames.has(n),
    },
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
      queueMicrotask(() => {
        queueMicrotask(() => tx.oncomplete?.());
      });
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

  return { factory, backing };
}

const makeFiltersState = (overrides?: Partial<FiltersState>): FiltersState => ({
  countryCode: 'SA',
  industry: 'phone',
  mains: [],
  viewMode: 'columns',
  columns: {
    groupBy: 'brand',
    baselineKey: null,
    layout: 'placement',
    placementMode: 'exact',
    dualCurrency: true,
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
  currencyLabel: 'USD/本币',
  title,
  footnote: `注：数据来源于${countryName}Amazon电渠 · 2026W48（11-25）`,
  viewTag: '价格摆位 · 精确',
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
  clearMediaMemoryForTest();
  resetBriefingStoreForTest();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('capture.ts · DOM 克隆、滚动分页偏移、SVG 渐变与动画残影修复 [R-P0-1/R-P0-2/R-P1-1]', () => {
  it('剥离 [data-export-hide="true"]，对 [data-export-hide="visibility"] 的 HTML/SVG 后代强制 visibility:hidden，保留 url(#id) 并固化淡入态', () => {
    for (const prop of ['text-shadow', 'vertical-align', 'grid-auto-flow', 'grid-auto-columns', 'grid-auto-rows'] as const) {
      expect(INLINED_STYLE_PROPS).toContain(prop);
    }

    const root = document.createElement('div');
    root.className = 'lpl-fade-in';
    root.style.opacity = '0.25';
    root.style.transform = 'translateY(6px)';

    // 1. data-export-hide="true" 节点整体剥离
    const toolRow = document.createElement('div');
    toolRow.setAttribute('data-export-hide', 'true');
    const toolBtn = document.createElement('button');
    toolBtn.textContent = '工具栏按钮';
    toolRow.appendChild(toolBtn);
    root.appendChild(toolRow);

    // 2. data-export-hide="visibility" 父容器 + HTML/SVG 后代（live DOM 计算样式为 visible）
    const panelHead = document.createElement('div');
    panelHead.setAttribute('data-export-hide', 'visibility');
    const childBtn = document.createElement('button');
    childBtn.setAttribute('data-testid', 'vis-child-btn');
    childBtn.style.visibility = 'visible';
    const childSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    childSvg.setAttribute('data-testid', 'vis-child-svg');
    childSvg.setAttribute('style', 'overflow: visible'); // 故意缺尾分号
    const childPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    childPath.setAttribute('data-testid', 'vis-child-path');
    childSvg.appendChild(childPath);
    childBtn.appendChild(childSvg);
    panelHead.appendChild(childBtn);
    root.appendChild(panelHead);

    // 3. 含本地 <linearGradient> url(#id) 的图表 SVG
    const chartSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    chartSvg.setAttribute('style', 'display: block');
    const areaPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    areaPath.setAttribute('data-testid', 'grad-area');
    areaPath.setAttribute('fill', 'url(#vol-grad-1)');
    areaPath.setAttribute('stroke', 'url(#line-grad-1)');
    areaPath.setAttribute('clip-path', 'url(#plot-clip-1)');
    chartSvg.appendChild(areaPath);
    root.appendChild(chartSvg);

    // 4. 分页横向滚动容器（scrollLeft > 0）
    const scroller = document.createElement('div');
    scroller.setAttribute('data-testid', 'split-scroller');
    Object.defineProperty(scroller, 'scrollLeft', { configurable: true, value: 640 });
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 12 });
    Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 1920 });
    const card4 = document.createElement('div');
    card4.setAttribute('data-testid', 'panel-card-4');
    card4.textContent = 'Panel 4';
    scroller.appendChild(card4);
    root.appendChild(scroller);

    document.body.appendChild(root);
    try {
      const { clone } = prepareCleanCaptureClone(root, { width: 1200, height: 640 });

      // data-export-hide="true" 完全移除
      expect(clone.textContent).not.toContain('工具栏按钮');

      // lpl-fade-in 固化为完全不透明、无位移、无动画
      expect(clone.style.opacity).toBe('1');
      expect(clone.style.transform).toBe('none');
      expect(clone.style.animation).toBe('none');

      // data-export-hide="visibility" 的所有 HTML 与 SVG 子孙末尾强制 visibility:hidden;
      const clonedBtn = clone.querySelector('[data-testid="vis-child-btn"]') as HTMLElement;
      const clonedVisSvg = clone.querySelector('[data-testid="vis-child-svg"]') as SVGElement;
      const clonedVisPath = clone.querySelector('[data-testid="vis-child-path"]') as SVGElement;
      expect(clonedBtn.style.visibility).toBe('hidden');
      expect(clonedVisSvg.getAttribute('style') ?? '').toMatch(/overflow:\s*visible;/);
      expect(clonedVisSvg.getAttribute('style') ?? '').toMatch(/visibility:hidden;\s*$/);
      expect(clonedVisPath.getAttribute('style') ?? '').toMatch(/visibility:hidden;\s*$/);

      // 本地 url(#...) 渐变/裁剪引用不被 getComputedStyle 覆盖
      const clonedArea = clone.querySelector('[data-testid="grad-area"]') as SVGElement;
      expect(clonedArea.getAttribute('fill')).toBe('url(#vol-grad-1)');
      expect(clonedArea.getAttribute('stroke')).toBe('url(#line-grad-1)');
      expect(clonedArea.getAttribute('clip-path')).toBe('url(#plot-clip-1)');
      const areaInline = clonedArea.getAttribute('style') ?? '';
      expect(areaInline).not.toContain('fill:');
      expect(areaInline).not.toContain('stroke:');
      expect(areaInline).not.toContain('clip-path:');

      // scrollLeft > 0 容器设为 overflow:hidden，并由零边距平移包装层承接子节点
      const clonedScroller = clone.querySelector('[data-testid="split-scroller"]') as HTMLElement;
      expect(clonedScroller.style.overflow).toBe('hidden');
      const wrapper = clonedScroller.firstElementChild as HTMLElement;
      expect(wrapper.tagName).toBe('DIV');
      expect(wrapper.getAttribute('style')).toContain('transform:translate(-640px, -12px)');
      expect(wrapper.getAttribute('style')).toContain('width:1920px');
      expect(wrapper.querySelector('[data-testid="panel-card-4"]')?.textContent).toBe('Panel 4');
    } finally {
      root.remove();
    }
  });

  it('防产品名截断回归（2026-12-14）：不对无显式宽高的静态文本 span / -webkit-box 固化计算像素宽高，并把 -webkit-box 归一化为块级可见流', () => {
    for (const prop of ['flex-grow', 'flex-shrink', 'flex-basis', 'overflow-wrap', '-webkit-box-orient', '-webkit-line-clamp'] as const) {
      expect(INLINED_STYLE_PROPS).toContain(prop);
    }

    const root = document.createElement('div');
    const card = document.createElement('div');
    card.style.position = 'absolute';
    card.style.width = '280px';

    const nameSpan = document.createElement('span');
    nameSpan.setAttribute('data-testid', 'placement-model-name');
    nameSpan.textContent = 'Galaxy S26 Ultra';

    const dotSpan = document.createElement('span');
    dotSpan.setAttribute('data-testid', 'explicit-dot');
    dotSpan.style.width = '7px';
    dotSpan.style.height = '7px';

    card.appendChild(nameSpan);
    card.appendChild(dotSpan);
    root.appendChild(card);
    document.body.appendChild(root);

    const origGetCS = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const base = origGetCS(el, pseudo);
      if (el === nameSpan) {
        return new Proxy(base, {
          get(target, key, receiver) {
            if (key === 'getPropertyValue') {
              return (prop: string) => {
                if (prop === 'display') return '-webkit-box';
                if (prop === 'position') return 'static';
                if (prop === 'width') return '82.4px';
                if (prop === 'height') return '15px';
                if (prop === 'overflow') return 'hidden';
                return target.getPropertyValue(prop);
              };
            }
            const val = Reflect.get(target, key, receiver);
            return typeof val === 'function' ? val.bind(target) : val;
          },
        });
      }
      return base;
    });

    try {
      const { clone } = prepareCleanCaptureClone(root, { width: 600, height: 320 });
      const clonedName = clone.querySelector('[data-testid="placement-model-name"]') as HTMLElement;
      const nameStyle = clonedName.getAttribute('style') ?? '';
      expect(nameStyle).not.toContain('width:82.4px');
      expect(nameStyle).not.toContain('height:15px');
      expect(nameStyle).not.toContain('-webkit-box');
      expect(nameStyle).toContain('display:block;height:auto;overflow:visible;');

      // 显式写明宽高的 BrandDot span 仍精确保留 7px×7px
      const clonedDot = clone.querySelector('[data-testid="explicit-dot"]') as HTMLElement;
      expect(clonedDot.style.width).toBe('7px');
      expect(clonedDot.style.height).toBe('7px');
    } finally {
      root.remove();
    }
  });
});

describe('mediaDb.ts & store.ts · IndexedDB 媒体剥离、冷启动回填与套组校验 [R-P0-3/R-P1-3/R-P2-1]', () => {
  it('localStorage 严禁写入 imageDataUrl 大图；IndexedDB 存取、清理与冷启动异步回填完整闭环', async () => {
    const prevIdb = globalThis.indexedDB;
    const { factory, backing } = createFakeIndexedDb();
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory });

    try {
      clearMediaMemoryForTest();
      resetBriefingStoreForTest();

      const s1 = addBriefingSlide(makeSlide('SA', '沙特', '沙特手机摆位'));
      const saved = saveBriefingDeck('W48周报');
      expect(saved.ok).toBe(true);
      const deckId = saved.ok ? saved.deck.id : '';

      // 内存中立即可取，供同步预览与导出
      expect(getBriefingSnapshot().slides[0].imageDataUrl).toBe(TINY_PNG);

      // localStorage 绝不包含 data:image/png，彻底消除 5 MB 配额挤占
      const rawState = localStorage.getItem(BRIEFING_STATE_KEY) ?? '';
      const rawDecks = localStorage.getItem(BRIEFING_DECKS_KEY) ?? '';
      expect(rawState).not.toContain('data:image/png');
      expect(rawDecks).not.toContain('data:image/png');

      // 等待异步落盘 IndexedDB
      await waitFor(() => {
        expect(backing.get(slideMediaKey(s1.id))).toBe(TINY_PNG);
        expect(backing.get(deckSlideMediaKey(deckId, s1.id))).toBe(TINY_PNG);
      });

      // 模拟浏览器冷重启：清空内存镜像并重读 localStorage
      clearMediaMemoryForTest();
      resetBriefingStoreForTest();
      await hydrateBriefingMedia();

      expect(getBriefingSnapshot().slides[0].imageDataUrl).toBe(TINY_PNG);
      expect(getBriefingSnapshot().decks[0].slides[0].imageDataUrl).toBe(TINY_PNG);

      // 测试显式媒体 CRUD 与孤儿键清理
      await putMediaBlob('orphan:1', TINY_PNG);
      expect(await getMediaBlob('orphan:1')).toBe(TINY_PNG);
      await pruneMediaBlobs([slideMediaKey(s1.id), deckSlideMediaKey(deckId, s1.id)]);
      expect(await getMediaBlob('orphan:1')).toBeUndefined();
      await deleteMediaBlob(slideMediaKey(s1.id));
      expect(await getMediaBlob(slideMediaKey(s1.id))).toBeUndefined();
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: prevIdb });
    }
  });

  it('readPersistedDecks 过滤非法 slide 与空套组；buildDeckOutline 修复多周期封面与空表孤儿封面；跨国覆盖自动重归组', () => {
    localStorage.setItem(
      BRIEFING_DECKS_KEY,
      JSON.stringify([
        {
          id: 'deck-empty',
          name: '坏套组',
          autoCountryCover: true,
          slides: [{ broken: true }, null, 'bad'],
          savedAt: 1,
        },
        {
          id: 'deck-mixed',
          name: '有效套组',
          autoCountryCover: true,
          slides: [
            { broken: true },
            {
              ...makeSlide('SA', '沙特', '有效页'),
              id: 's-ok',
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          savedAt: 2,
        },
      ]),
    );
    resetBriefingStoreForTest();
    expect(getBriefingSnapshot().decks).toHaveLength(1);
    expect(getBriefingSnapshot().decks[0].id).toBe('deck-mixed');
    expect(getBriefingSnapshot().decks[0].slides).toHaveLength(1);

    // 同国存在不同 periodLabel 时，封面 cover.periodLabel 为 undefined（回退展示 weekLabel，而非盲取第 1 页区间）
    const a = addBriefingSlide(makeSlide('SA', '沙特', 'SA-1', { periodLabel: '2026W48（11-25）' }));
    addBriefingSlide(makeSlide('SA', '沙特', 'SA-2', { periodLabel: '2026W41 – 2026W48（10-07 至 11-25）' }));
    // 空表孤儿国家（MY 仅有一张无 table 数据的纯表项）：不得生成孤儿 MY 国家封面
    addBriefingSlide(makeSlide('MY', '马来西亚', 'MY-空表', { captureKind: 'table', imageDataUrl: undefined, table: undefined }));
    const mx = addBriefingSlide(makeSlide('MX', '墨西哥', 'MX-1'));

    const outline = buildDeckOutline(getBriefingSnapshot().slides, true);
    const covers = outline.filter((x) => x.kind === 'cover');
    expect(covers.map((c) => c.countryCode)).toEqual(['SA', 'MX']);
    expect(covers[0].kind === 'cover' ? covers[0].periodLabel : 'x').toBeUndefined();

    // 将 SA-1 跨国修改为 MX：应自动移至 MX 邻居之后，不拆散原顺序造成两个 MX 封面
    updateBriefingSlide(a.id, { countryCode: 'MX', countryName: '墨西哥', title: 'MX-2' });
    const regroupedOutline = buildDeckOutline(getBriefingSnapshot().slides, true);
    expect(regroupedOutline.filter((x) => x.kind === 'cover').map((c) => c.countryCode)).toEqual(['SA', 'MX']);
    const mxIdx = getBriefingSnapshot().slides.findIndex((s) => s.id === mx.id);
    const aIdx = getBriefingSnapshot().slides.findIndex((s) => s.id === a.id);
    expect(aIdx).toBe(mxIdx + 1);
  });
});

describe('capture.ts · 摆位单期时点、非同步多面板时间并集、__sku 配置列、双币守卫与隐藏系列过滤 [R-P1-2]', () => {
  it('摆位模式取 active endBucketOfRange 而非陈旧趋势窗口；本币为 USD 的国家不显示 USD/本币', () => {
    const firstWeek = dimTime[0];
    const targetWeek = dimTime[dimTime.length - 1];
    const staleBuckets = [
      { id: firstWeek.week_id, xLabel: firstWeek.week_wed_date.slice(5), anchorDate: firstWeek.week_wed_date },
    ];

    const saMeta = deriveBriefingMeta({
      state: makeFiltersState({
        countryCode: 'SA',
        viewMode: 'columns',
        columns: { groupBy: 'brand', baselineKey: null, layout: 'placement', placementMode: 'exact', dualCurrency: true },
        rangeStart: firstWeek.week_id,
        rangeEnd: targetWeek.week_id,
      }),
      mergeView: false,
      priceSubview: 'products',
      buckets: staleBuckets,
      captureKind: 'chart',
    });

    const expectWeekNum = String(Number(targetWeek.week_id.slice(4))).padStart(2, '0');
    expect(saMeta.weekLabel).toBe(`W${expectWeekNum}`);
    expect(saMeta.periodLabel).toContain(`${targetWeek.week_id.slice(0, 4)}W${expectWeekNum}`);
    expect(saMeta.currencyLabel).toBe('USD/本币');

    // 本币本身为 USD 的国家（或未知回退 USD 国家）：即使开启 dualCurrency 也只标 USD
    const usdRegion = dimRegion.find((r) => r.currency === 'USD');
    const usdCc = usdRegion?.country_code ?? 'US';
    const usdMeta = deriveBriefingMeta({
      state: makeFiltersState({
        countryCode: usdCc,
        viewMode: 'columns',
        columns: { groupBy: 'brand', baselineKey: null, layout: 'placement', dualCurrency: true },
      }),
      mergeView: false,
      priceSubview: 'products',
      buckets: staleBuckets,
      captureKind: 'chart',
    });
    expect(usdMeta.currencyLabel).toBe('USD');
  });

  it('非同步多面板按 g.buckets 并集提取时间列；剥离 __sku: 后缀填出配置；排除 hiddenSeriesKeys', () => {
    const sampleProd = dimProduct.find((p) => p.romram && p.romram !== '—')!;
    const cleanRomNoSpace = sampleProd.romram.replace(/\s+/g, '');
    const multiSkuKey = `${sampleProd.model_id}__${cleanRomNoSpace}__sku:${sampleProd.sku_id}`;
    const hiddenKey = 'cmp-hidden__256GB';

    writePageViewState('dashboard.hiddenSeriesKeys', [hiddenKey]);

    const b1 = { id: '202641', xLabel: '10-07', anchorDate: '2026-10-07' };
    const b2 = { id: '202642', xLabel: '10-14', anchorDate: '2026-10-14' };
    const b3 = { id: '202645', xLabel: '11-04', anchorDate: '2026-11-04' };

    const visibleSeries: Series = {
      key: multiSkuKey,
      label: sampleProd.model_name,
      brand: sampleProd.brand,
      isOwn: sampleProd.is_own,
      skuIds: [sampleProd.sku_id],
      color: 'rgb(199, 0, 11)',
      points: [
        { bucketId: '202641', xLabel: '10-07', anchorDate: '2026-10-07', price: 999, rrp: 1099, missing: false, url: '', shopName: null, offer: null },
        { bucketId: '202645', xLabel: '11-04', anchorDate: '2026-11-04', price: 949, rrp: 1099, missing: false, url: '', shopName: null, offer: null },
      ],
    };
    const hiddenSeries: Series = {
      key: hiddenKey,
      label: 'Hidden Phone',
      brand: 'APPLE',
      isOwn: false,
      skuIds: [],
      color: 'rgb(29, 29, 31)',
      points: [{ bucketId: '202645', xLabel: '11-04', anchorDate: '2026-11-04', price: 1299, rrp: 1299, missing: false, url: '', shopName: null, offer: null }],
    };

    const groups = [
      { id: 'g1', mainKey: multiSkuKey, series: [visibleSeries], buckets: [b3] },
      { id: 'g2', mainKey: null, series: [hiddenSeries], buckets: [b1, b2] },
    ];

    const meta = deriveBriefingMeta({
      state: makeFiltersState({ viewMode: 'compare', rangeStart: '202641', rangeEnd: '202645' }),
      mergeView: false,
      priceSubview: 'products',
      buckets: [b2],
      groups,
      captureKind: 'chart_table',
    });
    expect(meta.periodLabel).toBe('2026W41 – 2026W45（10-07 至 11-04）');

    const snap = extractBriefingTableSnapshot({
      groups,
      buckets: [b2],
      currency: 'usd',
      countryCode: 'SA',
      granularity: 'week',
      priceTypes: { discounted: true, rrp: false },
      carrySingleGap: false,
    });
    expect(snap).toBeDefined();
    expect(snap!.headers).toEqual(['产品', '配置', '指标 (USD)', 'W41 (10-07)', 'W42 (10-14)', 'W45 (11-04)']);
    // hiddenSeries 被剔除，仅剩 visibleSeries 1 行；且配置列非空
    expect(snap!.rows).toHaveLength(1);
    expect(snap!.rows[0][1]).toBe(sampleProd.romram);
    expect(snap!.rows[0].slice(3)).toEqual(['999', '—', '949']);
  });
});

describe('视图态快照、BriefingSidebar 交互加固与 PPTX 版式/XML 硬化 [R-P1-4/R-P1-5/R-P1-6/R-P1-7/R-P2-2]', () => {
  it('buildFilterRecipe 快照全部非 admin.* 的 LPL3.view.* 会话视图态', () => {
    sessionStorage.setItem(`${VIEW_STATE_PREFIX}dashboard.synced`, 'false');
    sessionStorage.setItem(`${VIEW_STATE_PREFIX}dashboard.yAlign`, 'false');
    sessionStorage.setItem(`${VIEW_STATE_PREFIX}dashboard.hiddenSeriesKeys`, JSON.stringify(['s1']));
    sessionStorage.setItem(`${VIEW_STATE_PREFIX}columns.hiddenCols`, JSON.stringify(['brand|APPLE']));
    sessionStorage.setItem(`${VIEW_STATE_PREFIX}admin.priceDetail.pageSize`, '100');

    const recipe = buildFilterRecipe(makeFiltersState(), false, 'products');
    expect(recipe.viewState).toMatchObject({
      'dashboard.synced': false,
      'dashboard.yAlign': false,
      'dashboard.hiddenSeriesKeys': ['s1'],
      'columns.hiddenCols': ['brand|APPLE'],
    });
    expect(recipe.viewState).not.toHaveProperty('admin.priceDetail.pageSize');
  });

  it('BriefingSidebar：区分无截图提示「待刷新截图」与纯表图标；Esc 取消改标题不落库；导出防连点并提示缺失截图数', async () => {
    const sChartNoImg = addBriefingSlide(
      makeSlide('SA', '沙特', '原始自动标题', { imageDataUrl: undefined, captureKind: 'chart' }),
    );
    addBriefingSlide(
      makeSlide('SA', '沙特', '沙特手机明细表', {
        imageDataUrl: undefined,
        captureKind: 'table',
        table: {
          currencyCode: 'USD',
          headers: ['产品', '配置', '指标 (USD)', 'W48 (11-25)'],
          rows: [['Mate 70', '12+512GB', '折后价', '999']],
          totalRows: 1,
        },
      }),
    );
    setBriefingOpen(true);

    const downloadSpy = vi
      .spyOn(pptxExportMod, 'downloadW49Pptx')
      .mockReturnValue({ filename: '测试导出.pptx', pageCount: 3 });

    render(
      <AntdApp>
        <BriefingSidebar onReEditSlide={vi.fn()} />
      </AntdApp>,
    );

    const sidebar = screen.getByTestId('briefing-sidebar');
    // 缺截图的图表页展示「待刷新截图」而非伪装成表格
    expect(within(sidebar).getByTestId('briefing-missing-capture').textContent).toBe('待刷新截图');

    // 点击标题进入编辑 → 输入新文字 → 按 Esc 取消（即便触发 blur 也绝不覆盖原标题）
    const titleBtns = within(sidebar).getAllByTestId('briefing-slide-title');
    fireEvent.click(titleBtns[0]);
    const input = await within(sidebar).findByTestId('briefing-slide-title-input');
    fireEvent.change(input, { target: { value: '误操作未确认标题' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.blur(input);
    expect(getBriefingSnapshot().slides.find((x) => x.id === sChartNoImg.id)?.title).toBe('原始自动标题');
    expect(getBriefingSnapshot().slides.find((x) => x.id === sChartNoImg.id)?.customTitle).toBeUndefined();

    // 正常回车提交定制标题 → 标记 customTitle: true
    fireEvent.click(within(screen.getByTestId('briefing-sidebar')).getAllByTestId('briefing-slide-title')[0]);
    const input2 = await within(screen.getByTestId('briefing-sidebar')).findByTestId('briefing-slide-title-input');
    fireEvent.change(input2, { target: { value: '人工精修标题' } });
    fireEvent.keyDown(input2, { key: 'Enter' });
    fireEvent.blur(input2);
    await waitFor(() => {
      const updated = getBriefingSnapshot().slides.find((x) => x.id === sChartNoImg.id);
      expect(updated?.title).toBe('人工精修标题');
      expect(updated?.customTitle).toBe(true);
    });

    // 快速双击「导出 PPTX」只触发 1 次下载（exportingRef 互斥锁），且弹出缺截图提示
    const exportBtn = within(screen.getByTestId('briefing-sidebar')).getByTestId('briefing-export-btn');
    fireEvent.click(exportBtn);
    fireEvent.click(exportBtn);
    expect(downloadSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(document.body.textContent).toContain('缺少截图缓存');
    });
  });

  it('PPTX 硬核校验：normAutofit 缩字、10 行分页、marL/R=36000、双行周表头 h=440000、>7 列真实区间、XML 非法字符清洗与空包拦截', () => {
    expect(BRIEFING_TABLE_ROWS_PER_SLIDE).toBe(10);
    expect(() => buildW49PptxBytes([], true)).toThrow('EMPTY_DECK');
    expect(escXml('正常\u0000\u0007\u000B\uFFFF文字😀\uD800')).toBe('正常文字😀');

    // 构造 9 个时间桶（> maxCols=7），校验表格快照截断为最近 7 桶且 periodLabel 同步更新为 W43–W49
    const nineBuckets = [
      { id: '202641', xLabel: '10-07', anchorDate: '2026-10-07' },
      { id: '202642', xLabel: '10-14', anchorDate: '2026-10-14' },
      { id: '202643', xLabel: '10-21', anchorDate: '2026-10-21' },
      { id: '202644', xLabel: '10-28', anchorDate: '2026-10-28' },
      { id: '202645', xLabel: '11-04', anchorDate: '2026-11-04' },
      { id: '202646', xLabel: '11-11', anchorDate: '2026-11-11' },
      { id: '202647', xLabel: '11-18', anchorDate: '2026-11-18' },
      { id: '202648', xLabel: '11-25', anchorDate: '2026-11-25' },
      { id: '202649', xLabel: '12-02', anchorDate: '2026-12-02' },
    ];

    const twelveSeries: Series[] = Array.from({ length: 12 }, (_, idx) => ({
      key: `m-${idx}__256GB`,
      label: `Model ${idx + 1}`,
      brand: 'HUAWEI',
      isOwn: idx === 0,
      skuIds: [],
      color: 'rgb(199, 0, 11)',
      points: nineBuckets.map((b) => ({
        bucketId: b.id,
        xLabel: b.xLabel,
        anchorDate: b.anchorDate,
        price: 800 + idx * 10,
        rrp: 899 + idx * 10,
        missing: false,
        url: '',
        shopName: null,
        offer: null,
      })),
    }));

    const tableSnap = extractBriefingTableSnapshot({
      groups: [{ id: 'g1', mainKey: 'm-0__256GB', series: twelveSeries }],
      buckets: nineBuckets,
      currency: 'usd',
      countryCode: 'SA',
      granularity: 'week',
      priceTypes: { discounted: true, rrp: false },
      carrySingleGap: false,
    })!;
    expect(tableSnap.periodLabel).toBe('2026W43 – 2026W49（10-21 至 12-02）');

    addBriefingSlide(
      makeSlide('SA', '沙特', '沙特手机超长标题测试——多产品组全档位走势与价格明细对比\u0007', {
        captureKind: 'chart_table',
        periodLabel: '2026W41 – 2026W49（10-07 至 12-02）',
        footnote: '注：数据来源于沙特Amazon电渠 · 2026W41 – 2026W49（10-07 至 12-02）',
        table: tableSnap,
      }),
    );

    const { bytes, outline } = buildW49PptxBytes(getBriefingSnapshot().slides, false);
    // 无封面：1 张图表页 + 2 张明细表页（12 行按 10 + 2 切分）= 3 页
    expect(outline).toHaveLength(3);
    expect(outline[1].kind === 'table' ? outline[1].rows.length : 0).toBe(10);
    expect(outline[2].kind === 'table' ? outline[2].rows.length : 0).toBe(2);

    const files = unzipSync(bytes);
    const chartXml = strFromU8(files['ppt/slides/slide1.xml']);
    const tableXml = strFromU8(files['ppt/slides/slide2.xml']);

    // 图表页保持完整 9 周区间，且 SlideTitle + SlideFootnote 均启用 normAutofit
    expect(chartXml).toContain('价格周期：2026W41 – 2026W49（10-07 至 12-02）');
    expect(chartXml).toContain('<a:normAutofit fontScale="75000" lnSpcReduction="10000"/>');
    expect(chartXml).not.toContain('\u0007');

    // 明细表页反映实际展示的 7 列区间（W43–W49）、表头高 440000、双行周表头 <a:br/>、紧凑左右内边距 36000
    expect(tableXml).toContain('价格周期：2026W43 – 2026W49（10-21 至 12-02）');
    expect(tableXml).toContain('注：数据来源于沙特Amazon电渠 · 2026W43 – 2026W49（10-21 至 12-02）');
    expect(tableXml).toContain('<a:normAutofit fontScale="75000" lnSpcReduction="10000"/>');
    expect(tableXml).toContain('<a:tr h="440000">');
    expect(tableXml).toContain('<a:t>W49</a:t></a:r><a:br/><a:r>');
    expect(tableXml).toContain('<a:t>(12-02)</a:t></a:r>');
    expect(tableXml).toContain('marL="36000" marR="36000"');
  });

  it('Dashboard 调出修改闭环：无损还原 LPL3.view.*、拦截无表空存、区分手工/自动标题覆盖、F2 另存退出编辑、卸载自动关浮板', async () => {
    const savedSlide = addBriefingSlide(
      makeSlide('SA', '沙特', '旧自动标题', {
        captureKind: 'chart',
        customTitle: false,
        recipe: {
          ...dummyRecipe('SA'),
          priceSubview: 'platforms',
          viewState: {
            'dashboard.carryGap': false,
            'dashboard.lineShape': 'step',
            'dashboard.synced': false,
            'dashboard.yAlign': false,
          },
        },
      }),
    );
    const tableOnlySlide = addBriefingSlide(
      makeSlide('SA', '沙特', '沙特手机明细表', {
        captureKind: 'table',
        imageDataUrl: undefined,
        table: {
          currencyCode: 'USD',
          headers: ['产品', '配置', '指标 (USD)', 'W48 (11-25)'],
          rows: [['Mate 70', '12+512GB', '折后价', '999']],
          totalRows: 1,
        },
        recipe: {
          ...dummyRecipe('SA'),
          viewMode: 'compare',
          priceSubview: 'platforms', // 多平台子视图无明细宽表，用于测试空表保存拦截
        },
      }),
    );

    // 预埋污染项与 admin 项：调出修改时应清理非配方视图态但保留 admin.*
    sessionStorage.setItem(`${VIEW_STATE_PREFIX}dashboard.panelHidden`, JSON.stringify(['card-stale']));
    sessionStorage.setItem(`${VIEW_STATE_PREFIX}admin.keepMe`, JSON.stringify(42));

    setBriefingOpen(true);

    const { unmount } = render(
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

    // 1. 点击第 1 页「调出修改」：自动收起浮板，完整还原 LPL3.view.* 并清理污染键
    const reeditBtns = screen.getAllByTestId('briefing-slide-reedit');
    fireEvent.click(reeditBtns[0]);

    await waitFor(() => {
      expect(getBriefingSnapshot().editingSlideId).toBe(savedSlide.id);
      expect(getBriefingSnapshot().open).toBe(false);
      expect(sessionStorage.getItem(`${VIEW_STATE_PREFIX}dashboard.carryGap`)).toBe('false');
      expect(sessionStorage.getItem(`${VIEW_STATE_PREFIX}dashboard.lineShape`)).toBe('"step"');
      expect(sessionStorage.getItem(`${VIEW_STATE_PREFIX}dashboard.synced`)).toBe('false');
      expect(sessionStorage.getItem(`${VIEW_STATE_PREFIX}dashboard.yAlign`)).toBe('false');
      expect(sessionStorage.getItem(`${VIEW_STATE_PREFIX}dashboard.panelHidden`)).toBeNull();
      expect(sessionStorage.getItem(`${VIEW_STATE_PREFIX}admin.keepMe`)).toBe('42');
    });

    // 2. 未手工定制标题（customTitle=false）覆盖保存时，自动刷新为最新视图标题而非锁死「旧自动标题」
    fireEvent.click(screen.getByTestId('briefing-edit-save'));
    await waitFor(() => {
      expect(getBriefingSnapshot().editingSlideId).toBeNull();
      const refreshed = getBriefingSnapshot().slides.find((s) => s.id === savedSlide.id);
      expect(refreshed?.title).toContain('多平台价格对比');
      expect(refreshed?.title).not.toBe('旧自动标题');
    });

    // 3. 调出纯表页并在无明细表视图（platforms）点覆盖保存 / 另存为新页：拦截并告警，绝不生成 0 页空表
    setBriefingOpen(true);
    const reeditBtns2 = await screen.findAllByTestId('briefing-slide-reedit');
    const tableSlideIdx = getBriefingSnapshot().slides.findIndex((s) => s.id === tableOnlySlide.id);
    fireEvent.click(reeditBtns2[tableSlideIdx]);
    await waitFor(() => expect(getBriefingSnapshot().editingSlideId).toBe(tableOnlySlide.id));

    const beforeCount = getBriefingSnapshot().slides.length;
    fireEvent.click(screen.getByTestId('briefing-edit-save'));
    await waitFor(() => {
      expect(document.body.textContent).toContain('当前视图暂无可导出的价格明细表');
    });
    // 仍处于修改态，原表格数据未被空覆盖，也未新增空页
    expect(getBriefingSnapshot().editingSlideId).toBe(tableOnlySlide.id);
    expect(getBriefingSnapshot().slides.find((s) => s.id === tableOnlySlide.id)?.table?.rows).toHaveLength(1);

    fireEvent.click(screen.getByTestId('briefing-edit-save-as'));
    await waitFor(() => {
      expect(getBriefingSnapshot().slides).toHaveLength(beforeCount);
    });

    // 4. 在修改会话中点击右侧 F2「另存新页」（另存新页为图表）：加入新页后自动退出修改态
    fireEvent.click(screen.getByTestId('briefing-save-as-new'));
    await waitFor(() => {
      expect(getBriefingSnapshot().slides).toHaveLength(beforeCount + 1);
      expect(getBriefingSnapshot().editingSlideId).toBeNull();
    });

    // 5. 打开报告浮板后卸载 Dashboard（模拟切往「数据管理」）：自动收起浮板
    setBriefingOpen(true);
    expect(getBriefingSnapshot().open).toBe(true);
    unmount();
    expect(getBriefingSnapshot().open).toBe(false);
  });
});

describe('Round 2 深度回归 · [F-P0-1 / F-P1-1 / F-P1-2 / F-P2-1]', () => {
  it('[F-P0-1] 多卡并排 timeTrackSlot 纵向区间归并：3 张同高卡片仅扣减 1 次 36px，屏外第 4 卡不参与扣减，且 .price-trend-split-scroll 高度同步收缩', () => {
    const mockRect = (el: Element, box: { left: number; top: number; width: number; height: number }): void => {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        left: box.left,
        top: box.top,
        right: box.left + box.width,
        bottom: box.top + box.height,
        width: box.width,
        height: box.height,
        x: box.left,
        y: box.top,
        toJSON: () => ({}),
      } as DOMRect);
    };

    const root = document.createElement('div');
    mockRect(root, { left: 0, top: 0, width: 1200, height: 600 });

    const toolRow = document.createElement('div');
    toolRow.setAttribute('data-export-hide', 'true');
    mockRect(toolRow, { left: 0, top: 0, width: 1200, height: 36 });
    root.appendChild(toolRow);

    const splitScroller = document.createElement('div');
    splitScroller.className = 'price-trend-split-scroll';
    splitScroller.style.height = '480px';
    mockRect(splitScroller, { left: 0, top: 36, width: 1200, height: 480 });

    // 3 张同屏并排卡片，底部各有 36px timeTrackSlot（纵向同处 y: 480..516）
    for (let idx = 0; idx < 3; idx += 1) {
      const card = document.createElement('div');
      mockRect(card, { left: idx * 400, top: 36, width: 390, height: 480 });
      const trackSlot = document.createElement('div');
      trackSlot.setAttribute('data-export-hide', 'true');
      mockRect(trackSlot, { left: idx * 400, top: 480, width: 390, height: 36 });
      card.appendChild(trackSlot);
      splitScroller.appendChild(card);
    }

    // 第 4 张滚出右侧视口外（left: 1240 > root.right: 1200），其更高的隐藏块不应误扣当前视口高度
    const offscreenCard = document.createElement('div');
    mockRect(offscreenCard, { left: 1240, top: 36, width: 390, height: 540 });
    const offscreenSlot = document.createElement('div');
    offscreenSlot.setAttribute('data-export-hide', 'true');
    mockRect(offscreenSlot, { left: 1240, top: 480, width: 390, height: 96 });
    offscreenCard.appendChild(offscreenSlot);
    splitScroller.appendChild(offscreenCard);

    root.appendChild(splitScroller);
    document.body.appendChild(root);

    try {
      const { clone, height } = prepareCleanCaptureClone(root);
      // 顶栏 36px + 并排时间轨归并后 36px = 72px → 600 - 72 = 528px（绝不是 600 - 36 - 3*36 - 96 = 360px）
      expect(height).toBe(528);
      const clonedScroller = clone.querySelector('.price-trend-split-scroll') as HTMLElement;
      expect(clonedScroller.style.height).toBe('444px');
    } finally {
      root.remove();
    }
  });

  it('[F-P1-1] writePageViewState(k, undefined) 直接 removeItem 不写 "undefined"；调出无 viewState 旧页同步清理 URL cf/ts/ys 杜绝图表与明细表脑裂', async () => {
    writePageViewState('dashboard.carryGap', false);
    expect(sessionStorage.getItem(`${VIEW_STATE_PREFIX}dashboard.carryGap`)).toBe('false');
    writePageViewState('dashboard.carryGap', undefined);
    expect(sessionStorage.getItem(`${VIEW_STATE_PREFIX}dashboard.carryGap`)).toBeNull();

    // 模拟当前处于 URL ?cf=0&ts=0&ys=0 且 sessionStorage 关闭了 carryGap/synced/yAlign
    window.history.replaceState(null, '', '/?p=dashboard&c=SA&i=phone&cf=0&ts=0&ys=0');
    writePageViewState('dashboard.carryGap', false);
    writePageViewState('dashboard.synced', false);
    writePageViewState('dashboard.yAlign', false);

    // 收藏一张旧版本（无 viewState 字段）的默认开关幻灯片，以及一张显式 cf=false 幻灯片
    const legacyDefaultSlide = addBriefingSlide(
      makeSlide('SA', '沙特', '旧版默认开关页', {
        recipe: { ...dummyRecipe('SA'), viewState: undefined },
      }),
    );
    const customOffSlide = addBriefingSlide(
      makeSlide('SA', '沙特', '关闭缺周沿用页', {
        recipe: {
          ...dummyRecipe('SA'),
          viewState: { 'dashboard.carryGap': false, 'dashboard.synced': false, 'dashboard.yAlign': true },
        },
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

    // 调出 legacyDefaultSlide：URL 中的 cf=0/ts=0/ys=0 与 sessionStorage 旧覆盖必须同步清空
    fireEvent.click(screen.getAllByTestId('briefing-slide-reedit')[0]);
    await waitFor(() => {
      expect(getBriefingSnapshot().editingSlideId).toBe(legacyDefaultSlide.id);
      const q = new URLSearchParams(window.location.search);
      expect(q.get('cf')).toBeNull();
      expect(q.get('ts')).toBeNull();
      expect(q.get('ys')).toBeNull();
      expect(sessionStorage.getItem(`${VIEW_STATE_PREFIX}dashboard.carryGap`)).toBeNull();
    });

    // 再调出 customOffSlide：URL 同步写入 cf=0&ts=0（ys 为默认 true 故为 null）
    setBriefingOpen(true);
    const btns = await screen.findAllByTestId('briefing-slide-reedit');
    fireEvent.click(btns[1]);
    await waitFor(() => {
      expect(getBriefingSnapshot().editingSlideId).toBe(customOffSlide.id);
      const q = new URLSearchParams(window.location.search);
      expect(q.get('cf')).toBe('0');
      expect(q.get('ts')).toBe('0');
      expect(q.get('ys')).toBeNull();
    });
  });

  it('[F-P1-2] 冷启动 IndexedDB 未回填完成前立即 loadBriefingDeck / saveBriefingDeck：先异步复制媒体再 prune，零丢图', async () => {
    const prevIdb = globalThis.indexedDB;
    const { factory, backing } = createFakeIndexedDb();
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory });

    try {
      clearMediaMemoryForTest();
      resetBriefingStoreForTest();

      // 1) 创建页面并存为套组，随后清空当前报告（此时 IndexedDB 仅剩 deck:<deckId>:<slideId>，无 slide:<slideId>）
      const s = addBriefingSlide(makeSlide('SA', '沙特', '冷启动套组页'));
      const saved = saveBriefingDeck('冷启动套组');
      expect(saved.ok).toBe(true);
      const deckId = saved.ok ? saved.deck.id : '';
      await waitFor(() => expect(backing.get(deckSlideMediaKey(deckId, s.id))).toBe(TINY_PNG));

      clearBriefingSlides();
      await waitFor(() => expect(backing.get(slideMediaKey(s.id))).toBeUndefined());
      expect(backing.get(deckSlideMediaKey(deckId, s.id))).toBe(TINY_PNG);

      // 模拟冷重启且不等待 hydrateBriefingMedia() 完成，立即调用 loadBriefingDeck
      clearMediaMemoryForTest();
      resetBriefingStoreForTest();
      expect(getBriefingSnapshot().decks[0].slides[0].imageDataUrl).toBeUndefined();

      loadBriefingDeck(deckId);
      await waitFor(() => {
        expect(backing.get(slideMediaKey(s.id))).toBe(TINY_PNG);
        expect(getBriefingSnapshot().slides[0].imageDataUrl).toBe(TINY_PNG);
      });

      // 2) 反向场景：冷重启后 state.slides 尚未完成内存回填（仅 IndexedDB 有 slide:<s.id>），立即同名覆盖 saveBriefingDeck
      clearMediaMemoryForTest();
      resetBriefingStoreForTest();
      expect(getBriefingSnapshot().slides[0].imageDataUrl).toBeUndefined();

      const resaved = saveBriefingDeck('冷启动套组');
      expect(resaved.ok).toBe(true);
      await waitFor(() => {
        expect(backing.get(deckSlideMediaKey(deckId, s.id))).toBe(TINY_PNG);
        expect(getBriefingSnapshot().decks[0].slides[0].imageDataUrl).toBe(TINY_PNG);
      });
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: prevIdb });
    }
  });

  it('[F-P2-1] BriefingSidebar「套组」气泡 Esc 逐级收起（不误关侧栏）且侧栏收起时自动复位套组展开态', async () => {
    addBriefingSlide(makeSlide('SA', '沙特', '测试页'));
    setBriefingOpen(true);

    render(
      <AntdApp>
        <BriefingSidebar onReEditSlide={vi.fn()} />
      </AntdApp>,
    );

    // 打开「套组」气泡
    fireEvent.click(screen.getByTestId('briefing-decks-btn'));
    await screen.findByTestId('briefing-decks-popover');

    // 第 1 次按 Esc：仅关闭「套组」气泡，报告侧栏保持打开
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(getBriefingSnapshot().open).toBe(true);
    expect(screen.getByTestId('briefing-sidebar')).toBeTruthy();

    // 第 2 次按 Esc：此时套组已关闭，正常收起报告侧栏
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(getBriefingSnapshot().open).toBe(false);

    // 再次打开侧栏并展开「套组」，外部直接 setBriefingOpen(false) 收起侧栏后再重开：套组不应残留弹出
    setBriefingOpen(true);
    const decksBtn = await screen.findByTestId('briefing-decks-btn');
    fireEvent.click(decksBtn);
    await screen.findByTestId('briefing-decks-popover');

    setBriefingOpen(false);
    await waitFor(() => expect(screen.queryByTestId('briefing-sidebar')).toBeNull());
    setBriefingOpen(true);
    await screen.findByTestId('briefing-sidebar');
    const pop = screen.queryByTestId('briefing-decks-popover');
    expect(!pop || pop.closest('.ant-popover-hidden') != null).toBe(true);
  });
});
