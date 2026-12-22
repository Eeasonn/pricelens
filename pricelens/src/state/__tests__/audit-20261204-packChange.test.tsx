// ============================================================
// 2026-12-04 审计修复 E-26 回归：数据包置换（CONFIG_CHANGED_EVENT）后的选品合法化。
//  管理台保存后页面原位置换数据包；此前处理器只重算自动匹配的对比区——
//  新包里已经不存在的型号仍留在卡里（图上那条线静默消失）、平台口径不归一、失效的基准不收口。
//  现在：与启动 / 切口径走同一套合法化（applyScopeDefaults，force = false）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { FiltersProvider, useFilters } from '../FiltersContext';
import type { FiltersActions, FiltersState, MainProduct, ProductSelection } from '../filtersTypes';
import { CONFIG_CHANGED_EVENT } from '../lplKeys';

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
  window.history.replaceState(null, '', '/?i=phone');
  sessionStorage.clear();
  try { localStorage.clear(); } catch { /* 内存桩缺失时忽略 */ }
});

afterEach(cleanup);

// 数据事实（dim_product RU phone）：nova 14 12+256GB 与 iPhone 17 8+256GB 在 RU 在售
const NOVA14_RU: ProductSelection = { modelId: 'own-huawei-nova-14', romram: '12+256 GB', skuIds: ['own-huawei-nova-14__12-256gb__black'] };
const IPHONE17_RU: ProductSelection = { modelId: 'cmp-apple-iphone-17', romram: '8+256 GB', skuIds: ['cmp-apple-iphone-17__8-256gb__black'] };
const GHOST: ProductSelection = { modelId: 'ghost-model', romram: '12+256 GB', skuIds: ['ghost-model__12-256gb__x'] };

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

const firePackChanged = (): void => {
  act(() => {
    window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
  });
};

describe('E-26 数据包置换后选品重新合法化', () => {
  it('卡里的型号在新包里已不存在 → 这张卡被剔除，选品回落默认卡（不停在指向不存在产品的卡上）', () => {
    const first = renderFilters();
    const defaults = first.state().mains;
    expect(defaults.length).toBeGreaterThan(0);
    const ghostCard: MainProduct = { id: 'card-ghost', main: GHOST, compares: [], auto: false };
    act(() => first.actions().setMains([ghostCard]));
    expect(first.state().mains.map((c) => c.id)).toEqual(['card-ghost']);

    firePackChanged();

    const after = first.state().mains;
    expect(after.length).toBeGreaterThan(0);
    expect(after.some((c) => c.main?.modelId === GHOST.modelId)).toBe(false);
    expect(after.map((c) => c.main?.modelId)).toEqual(defaults.map((c) => c.main?.modelId));
  });

  it('型号仍在包里的卡原样保留（用户显式选的主品与手动对比不被动）', () => {
    const first = renderFilters();
    const card: MainProduct = { id: 'card-nova', main: NOVA14_RU, compares: [IPHONE17_RU], auto: false, compareSources: { [`${IPHONE17_RU.modelId}|8+256GB`]: 'manual' } };
    act(() => first.actions().setMains([card]));

    firePackChanged();

    const after = first.state().mains;
    expect(after.length).toBe(1);
    expect(after[0].id).toBe('card-nova');
    expect(after[0].main?.modelId).toBe(NOVA14_RU.modelId);
    expect(after[0].compares.map((c) => c.modelId)).toEqual([IPHONE17_RU.modelId]);
    expect(after[0].auto).toBe(false);
  });
});
