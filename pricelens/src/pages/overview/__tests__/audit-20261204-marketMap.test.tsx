// ============================================================
// 2026-12-04 审计修复 · 市场摆位回归（E-38 / E-41 / E-42）
//  · E-38 金额走全站统一格式（此前本币一律「₽74,990」/「MXN10,499」，与走势图对不上）；
//  · E-41 跳看板的选品不再写 skuIds: [''] 哨兵；无价的配置格不出走势图标；
//  · E-42 可点击元素都是真按钮（进 Tab 序、回车 / 空格可触发）；品牌列换序可用键盘。
// 真实内置数据（RU × 手机）；只渲染 MarketMap + 两个 Provider，不验证像素。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import MarketMap from '../MarketMap';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import { PageProvider, usePage } from '../../../state/PageContext';
import { buildOverviewMatrix, type OverviewModel } from '../../../dataModel/aggregate';
import { DEFAULT_DATA_SCOPE, isDataScopeSupported } from '../../../dataModel/scope';
import type { MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { getLocalCurrency } from '../../../state/fx';
import { representativeSkuOf, selectionValidFor } from '../../../state/mainSelection';
import { dimRegion } from '../../../data';

const CC = DEFAULT_DATA_SCOPE.countryCode;
const INDUSTRY = DEFAULT_DATA_SCOPE.industry;
const MODELS: OverviewModel[] = buildOverviewMatrix('usd', undefined, null, DEFAULT_DATA_SCOPE).flatMap((b) => b.models);

/** 找一个「我司配置在该国有行、国家默认平台池里没有价」的口径（真实数据里 RU × 手机没有，AE 等国有） */
function findUnpricedScope(): { cc: string; models: OverviewModel[]; model: OverviewModel; romram: string } | null {
  for (const region of dimRegion) {
    if (!region.enabled) continue;
    const cc = region.country_code;
    if (!isDataScopeSupported({ countryCode: cc, industry: 'phone' })) continue;
    const models = buildOverviewMatrix('usd', undefined, null, { countryCode: cc, industry: 'phone' }).flatMap((b) => b.models);
    for (const model of models) {
      if (!model.isOwn) continue;
      const row = model.rows.find((r) => representativeSkuOf(model.modelId, r.romram, cc) == null);
      if (row) return { cc, models, model, romram: row.romram };
    }
  }
  return null;
}

let pageNow = '';
const PageProbe = (): null => {
  pageNow = usePage().page;
  return null;
};
let mainsSeen: MainProduct[] = [];
const FiltersProbe = (): null => {
  mainsSeen = useFilters().state.mains;
  return null;
};

const renderMap = (models: OverviewModel[] = MODELS, currency: 'usd' | 'local' = 'usd') =>
  render(
    <PageProvider>
      <FiltersProvider>
        <MarketMap models={models} currency={currency} industryLabel="手机" industry={INDUSTRY} />
        <PageProbe />
        <FiltersProbe />
      </FiltersProvider>
    </PageProvider>,
  );

const trendButtons = (): HTMLButtonElement[] =>
  screen.getAllByRole('button', { name: /^只看 .*的价格走势/ }) as HTMLButtonElement[];

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=overview');
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false, media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    })),
  });
  Element.prototype.scrollIntoView = vi.fn() as unknown as Element['scrollIntoView'];
});
afterEach(() => cleanup());

describe('E-38 市场摆位的金额格式与全站一致', () => {
  it('USD：$ + 逗号千分位的整数', () => {
    renderMap();
    expect(screen.getAllByText(/^\$\d{1,3}(,\d{3})*$/).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/^\$\d+\.\d+$/)).toHaveLength(0);
  });

  it('本币：按国家本币格式（RUB = 千分位空格 + 后缀 ₽），不再一律符号前置', () => {
    if (getLocalCurrency() !== 'RUB') return;
    renderMap(MODELS, 'local');
    expect(screen.getAllByText(/^\d{1,3}( \d{3})* ₽$/).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/^₽[\d,]+$/)).toHaveLength(0);
  });
});

describe('E-42 可点击元素都有键盘入口', () => {
  it('走势图标是真按钮（进 Tab 序），点我司走势图标 = 逐配置成卡并跳看板', () => {
    renderMap();
    const buttons = trendButtons();
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every((b) => b.tagName === 'BUTTON' && b.type === 'button')).toBe(true);
    expect(buttons.every((b) => !b.hasAttribute('tabindex'))).toBe(true); // 原生按钮：不需要手写 tabindex

    const own = MODELS.find((m) => m.isOwn && m.rows.length > 0 && m.rows.every((r) => r.price != null))!;
    fireEvent.click(screen.getByRole('button', { name: `只看 ${own.modelName} 的价格走势` }));
    expect(pageNow).toBe('dashboard');
    expect(mainsSeen.map((c) => c.main?.romram)).toEqual(own.rows.map((r) => r.romram));
  });

  it('键盘走到我司卡片：「查看详情」是按钮，打开对比明细后「收起」「查看价格走势」也都是按钮', () => {
    renderMap();
    const own = MODELS.find((m) => m.isOwn)!;
    const chip = document.querySelector(`[data-own-chip="${own.modelId}"]`) as HTMLElement;
    const detail = chip.querySelector('button[aria-label^="查看"]') as HTMLButtonElement;
    expect(detail).toBeTruthy();
    // 焦点进到卡片里的走势图标 = 悬停同态（「查看详情」滑出来）
    const trendDot = chip.querySelector('button[aria-label^="只看"]') as HTMLElement | null;
    expect(trendDot).toBeTruthy();
    // 焦点进到卡片里的走势图标 = 悬停同态（「查看详情」滑出来）
    fireEvent.focus(trendDot!);
    expect(detail.style.transform).toBe('translateX(0)');

    fireEvent.click(detail);
    const collapse = screen.getByRole('button', { name: '收起对比明细' }) as HTMLButtonElement;
    expect(screen.getByRole('button', { name: '查看价格走势' }).tagName).toBe('BUTTON');
    fireEvent.click(collapse);
    expect(screen.queryByRole('button', { name: '收起对比明细' })).toBeNull();
  });

  it('品牌列换序：聚焦列表头后按 → 与右邻换位、按 ← 换回', () => {
    renderMap();
    // 表头与数据格都带 data-brand-flip（换位动画用）：只读可拖拽的表头
    const order = (): string[] =>
      Array.from(document.querySelectorAll('[draggable="true"][data-brand-flip]')).map((el) => el.getAttribute('data-brand-flip') ?? '');
    const before = order();
    expect(before.length).toBeGreaterThanOrEqual(2);
    const first = document.querySelector('[draggable="true"][data-brand-flip]') as HTMLElement;
    expect(first.tabIndex).toBe(0);

    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(order()).toEqual([before[1], before[0], ...before.slice(2)]);

    const movedBack = document.querySelector(`[draggable="true"][data-brand-flip="${before[0]}"]`) as HTMLElement;
    fireEvent.keyDown(movedBack, { key: 'ArrowLeft' });
    expect(order()).toEqual(before);
  });
});

describe('E-41 没有价的配置', () => {
  it('在售产品表：默认平台池里无价的配置格不出走势图标；从产品名进看板时该配置是整配置口径（不再写空串哨兵）', () => {
    const found = findUnpricedScope();
    expect(found, '内置数据里应存在「该国有行、默认平台池无价」的我司配置').toBeTruthy();
    window.history.replaceState(null, '', `/?p=overview&c=${found!.cc}`);
    renderMap(found!.models);
    const { model, romram } = found!;

    // 切到「在售产品」
    const tableOption = screen.getByText('在售产品').closest('label')?.querySelector('input') as HTMLInputElement;
    fireEvent.click(tableOption);

    expect(screen.queryByRole('button', { name: `只看 ${model.modelName} ${romram} 的价格走势` })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: `只看 ${model.modelName} 的价格走势` }));
    const sel = mainsSeen.map((c) => c.main).find((m): m is ProductSelection => m?.romram === romram);
    expect(sel?.skuIds).toEqual([]);
    expect(sel && selectionValidFor(sel, found!.cc, 'phone')).toBe(true);
  });
});

describe('E-46 手动拖出来的品牌列序按「国家 × 产业」各存各的', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      get length() {
        return store.size;
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const headerOrder = (): string[] =>
    Array.from(document.querySelectorAll('[draggable="true"][data-brand-flip]')).map((el) => el.getAttribute('data-brand-flip') ?? '');

  it('在一个国家拖过的列序不带到别的国家（别的国家仍按「对比品牌顺序」表），也不再读写旧的全局键', () => {
    const otherCc = dimRegion.find((r) => r.enabled && r.country_code !== CC && isDataScopeSupported({ countryCode: r.country_code, industry: 'phone' }))!.country_code;
    const otherModels = buildOverviewMatrix('usd', undefined, null, { countryCode: otherCc, industry: 'phone' }).flatMap((b) => b.models);
    expect(new Set(otherModels.filter((m) => !m.isOwn).map((m) => m.brand)).size).toBeGreaterThanOrEqual(2);

    // 另一国的默认列序
    window.history.replaceState(null, '', `/?p=overview&c=${otherCc}`);
    const firstOther = renderMap(otherModels);
    const otherDefault = headerOrder();
    firstOther.unmount();

    // 在默认口径换一次列序
    window.history.replaceState(null, '', `/?p=overview&c=${CC}`);
    const home = renderMap();
    const before = headerOrder();
    fireEvent.keyDown(document.querySelector('[draggable="true"][data-brand-flip]')!, { key: 'ArrowRight' });
    expect(headerOrder()).toEqual([before[1], before[0], ...before.slice(2)]);
    expect(JSON.parse(store.get(`LPL3.map.brandOrder.${CC}.phone`) ?? 'null')).toEqual([before[1], before[0], ...before.slice(2)]);
    expect(store.has('LPL3.map.brandOrder')).toBe(false);
    home.unmount();

    // 另一国不受影响
    window.history.replaceState(null, '', `/?p=overview&c=${otherCc}`);
    renderMap(otherModels);
    expect(headerOrder()).toEqual(otherDefault);

    // 自己的口径里重开仍是拖过的顺序
    cleanup();
    window.history.replaceState(null, '', `/?p=overview&c=${CC}`);
    renderMap();
    expect(headerOrder()).toEqual([before[1], before[0], ...before.slice(2)]);
  });
});
