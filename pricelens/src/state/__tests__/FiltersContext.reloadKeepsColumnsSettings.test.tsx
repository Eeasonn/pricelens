// ============================================================
// 2026-11-29 审计修复 P2-2 · 分列 / 代际视图刷新丢失「Y 轴独立」与临时价差基准。
// 复现（真机）：分列里选「独立」后刷新 → sharedY 回到 true。
// 机理：这两个视图地址栏恒带 view=，读侧一见 view=columns|lineage 就整包重建
// columns = { groupBy, sharedY: true, baselineKey: null }，把持久化里的
// sharedY=false / baselineKey 覆盖掉。
// 契约：
//  - 读侧 view= 只覆盖 columns.groupBy；sharedY / baselineKey 沿用持久化；
//  - baselineKey 仅当它指向的产品在合并后的 mains（主品或对比条目）里存在才保留，
//    否则置 null（与「基准随 mains 收口」同规则）；
//  - by= 仍生效：链接声明的分列依据覆盖持久化。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { FiltersProvider, useFilters, defaultFilters } from '../FiltersContext';
import type { FiltersActions, FiltersState, ProductSelection, ViewMode } from '../filtersTypes';
import { selKey } from '../mainSelection';
import { LPL } from '../lplKeys';

// 本仓库 vitest jsdom 不带 localStorage：装内存桩（同 autoMatchDefault.test 手法）
beforeEach(() => {
  const w = window as unknown as { localStorage?: Storage };
  if (!w.localStorage) {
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
    Object.defineProperty(w, 'localStorage', { configurable: true, value: shim });
  }
  window.history.replaceState(null, '', '/');
  sessionStorage.clear();
  try { localStorage.clear(); } catch { /* 内存桩缺失时忽略 */ }
});

afterEach(cleanup);

// 数据事实（dim_product RU phone）：Pura 90s Pro Max 12+256GB 是 RU 默认主品，矩阵对比
// iPhone 17 Pro / S26 Ultra；nova 14 12+256GB 与 iPhone 17 8+256GB 在 RU 在售
const NOVA14_RU: ProductSelection = { modelId: 'own-huawei-nova-14', romram: '12+256 GB', skuIds: ['own-huawei-nova-14__12-256gb__black'] };
const IPHONE17_RU: ProductSelection = { modelId: 'cmp-apple-iphone-17', romram: '8+256 GB', skuIds: ['cmp-apple-iphone-17__8-256gb__black'] };

let currentState: FiltersState | null = null;
let currentActions: FiltersActions | null = null;

function Probe(): ReactNode {
  const { state, actions } = useFilters();
  currentState = state;
  currentActions = actions;
  return null;
}

function renderFilters(): { state: () => FiltersState; actions: () => FiltersActions } {
  currentState = null;
  currentActions = null;
  render(<FiltersProvider><Probe /></FiltersProvider>);
  expect(currentState).toBeTruthy();
  expect(currentActions).toBeTruthy();
  return { state: () => currentState!, actions: () => currentActions! };
}

/** 模拟 F5：同一份持久化 + 同一条地址栏，换一个新的 Provider 挂载 */
function reload(): FiltersState {
  cleanup();
  return renderFilters().state();
}

// 代际视图随 Kimi 前端迭代退役，本组用例只保留 columns 参数化（原 ['columns', 'lineage']）
describe.each<ViewMode>(['columns'])('2026-11-29 审计修复 P2-2 · view=%s 重挂不丢「Y 轴独立」与价差基准', (view) => {
  it('分列里选「独立」并设价差基准 → 刷新后 sharedY=false 与 baselineKey 都保留', () => {
    const first = renderFilters();
    const baselineKey = selKey(first.state().mains[0].compares[0]);
    act(() => first.actions().setViewMode(view));
    act(() => first.actions().setColumns({ sharedY: false }));
    act(() => first.actions().setColumns({ baselineKey }));
    const before = first.state().columns;
    expect(before).toEqual({ groupBy: 'brand', sharedY: false, baselineKey });
    // 真实刷新的前提：这两个视图地址栏恒带 view=
    expect(window.location.search).toContain(`view=${view}`);

    const after = reload();
    expect(after.viewMode).toBe(view);
    expect(after.columns).toEqual(before);
  });

  it('by= 仍生效：链接声明的分列依据覆盖持久化，sharedY / baselineKey 沿用持久化', () => {
    localStorage.setItem(LPL.filters, JSON.stringify({
      ...defaultFilters,
      countryCode: 'RU',
      viewMode: 'compare',
      // 持久化：上次在分列里选过「独立」与基准，分组 = 品牌
      columns: { groupBy: 'brand', sharedY: false, baselineKey: selKey(IPHONE17_RU) },
      mains: [{ id: 'card-nova', main: NOVA14_RU, compares: [IPHONE17_RU], auto: false, compareSources: { [selKey(IPHONE17_RU)]: 'manual' } }],
      v: 12,
    }));
    window.history.replaceState(null, '', `/?c=RU&view=${view}&by=series`);
    const state = renderFilters().state();
    expect(state.viewMode).toBe(view);
    expect(state.columns).toEqual({ groupBy: 'series', sharedY: false, baselineKey: selKey(IPHONE17_RU) });
  });
});

describe('2026-11-29 审计修复 P2-2 · 价差基准随链接合并后的 mains 收口', () => {
  it('基准指向的产品不在链接声明的选品里 → 置 null（不指向不在册的产品）', () => {
    localStorage.setItem(LPL.filters, JSON.stringify({
      ...defaultFilters,
      countryCode: 'RU',
      viewMode: 'columns',
      columns: { groupBy: 'brand', sharedY: false, baselineKey: selKey(IPHONE17_RU) },
      mains: [{ id: 'card-nova', main: NOVA14_RU, compares: [IPHONE17_RU], auto: false, compareSources: { [selKey(IPHONE17_RU)]: 'manual' } }],
      v: 12,
    }));
    // 链接换成另一张卡（Pura 90s Pro Max）：它的对比区里没有 iPhone 17 8+256
    window.history.replaceState(null, '', '/?c=RU&view=columns&main=own-huawei-pura-90s-pro-max__12%2B256GB');
    const state = renderFilters().state();
    expect(state.mains).toHaveLength(1);
    expect(state.mains[0].main?.modelId).toBe('own-huawei-pura-90s-pro-max');
    expect(state.mains[0].compares.map(selKey)).not.toContain(selKey(IPHONE17_RU));
    expect(state.columns.sharedY).toBe(false); // Y 轴设置与选品无关，照常沿用
    expect(state.columns.baselineKey).toBeNull();
  });

  it('基准指向链接选品里的对比条目 → 保留', () => {
    localStorage.setItem(LPL.filters, JSON.stringify({
      ...defaultFilters,
      countryCode: 'RU',
      viewMode: 'compare',
      columns: { groupBy: 'tier', sharedY: false, baselineKey: selKey(IPHONE17_RU) },
      mains: [{ id: 'card-nova', main: NOVA14_RU, compares: [IPHONE17_RU], auto: false, compareSources: { [selKey(IPHONE17_RU)]: 'manual' } }],
      v: 12,
    }));
    window.history.replaceState(null, '', '/?c=RU&view=columns&main=own-huawei-nova-14__12%2B256GB');
    const state = renderFilters().state();
    expect(state.columns).toEqual({ groupBy: 'brand', sharedY: false, baselineKey: selKey(IPHONE17_RU) });
  });
});

// 2026-12-01 摆位图：layout 与 sharedY 同一持久化 / URL 路径
describe('2026-12-01 摆位图 · columns.layout 持久化与 URL 同步', () => {
  it('选「摆位」→ 地址栏带 lay=placement；刷新往返保留', () => {
    const first = renderFilters();
    act(() => first.actions().setViewMode('columns'));
    act(() => first.actions().setColumns({ layout: 'placement' }));
    expect(window.location.search).toContain('lay=placement');
    const after = reload();
    expect(after.columns.layout).toBe('placement');
  });

  it('分组切走（系列）→ 链接不写 lay、layout 保留；切回品牌 → 仍是摆位', () => {
    const first = renderFilters();
    act(() => first.actions().setViewMode('columns'));
    act(() => first.actions().setColumns({ layout: 'placement' }));
    act(() => first.actions().setColumns({ groupBy: 'series' }));
    expect(window.location.search).not.toContain('lay=');
    expect(first.state().columns.layout).toBe('placement');
    const mid = reload();
    expect(mid.columns.groupBy).toBe('series');
    expect(mid.columns.layout).toBe('placement');
    act(() => currentActions!.setColumns({ groupBy: 'brand' }));
    expect(currentState!.columns.layout).toBe('placement');
    expect(window.location.search).toContain('lay=placement');
  });

  it('旧持久化缺 layout = 趋势（不写键）；坏值作废 columns 字段回默认', () => {
    localStorage.setItem(LPL.filters, JSON.stringify({
      ...defaultFilters, countryCode: 'RU', viewMode: 'columns',
      columns: { groupBy: 'brand', sharedY: true, baselineKey: null }, v: 12,
    }));
    const s1 = renderFilters().state();
    expect(s1.columns.layout).toBeUndefined();
    expect(window.location.search).not.toContain('lay=');
    cleanup();
    localStorage.setItem(LPL.filters, JSON.stringify({
      ...defaultFilters, countryCode: 'RU', viewMode: 'columns',
      columns: { groupBy: 'tier', sharedY: false, baselineKey: null, layout: 'bogus' }, v: 12,
    }));
    window.history.replaceState(null, '', '/');
    const s2 = renderFilters().state();
    expect(s2.columns.groupBy).toBe('brand');
    expect(s2.columns.layout).toBeUndefined();
  });

  it('分享链接 ?view=columns&lay=placement 直开 = 摆位', () => {
    window.history.replaceState(null, '', '/?c=RU&view=columns&lay=placement');
    const s = renderFilters().state();
    expect(s.viewMode).toBe('columns');
    expect(s.columns.layout).toBe('placement');
  });
});
