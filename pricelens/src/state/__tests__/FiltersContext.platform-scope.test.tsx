// ============================================================
// t428u Round 5 R5-M1 · FiltersContext 落地与 Agent 计算口径一致性。
// 复现（第五轮评审）：AE NOON 优势卡 scopePatch 带 NOON 进 RU，FiltersContext
// applyScopeDefaults 用 platformSelectionValidFor 整选判定 → 清 null；同一问题
// 两处政策不同 → 「计算 0 行 / 落地后 18+ 行」。
// 契约：applyScopeDefaults 与 Agent 查询共用 lawfulPlatformScope——
//  - 混合合法/非法平台/店铺：保留合法子集（不再整选清 null）；
//  - 全部非法：null（自动全平台口径）；
//  - 结果卡 open filterPatch 经 actions.set 落地后，state 的国家/平台/主品与
//    补丁一致，且在该 state 上重算优势卡行数/价格与原卡逐条相同——
//    计算口径不可能与导航落地口径分叉。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { FiltersProvider, useFilters, defaultFilters } from '../FiltersContext';
import type { FiltersActions, FiltersState, PlatformSelection, ProductSelection } from '../filtersTypes';
import { buildCards } from '../mainSelection';

// 本仓库 vitest jsdom 不带 localStorage：装内存桩（同 scope-rework.test 手法）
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
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
  try { localStorage.clear(); } catch { /* 内存桩缺失时忽略 */ }
});

afterEach(cleanup);

// matrix-only（2026-11-10）：优势卡用例主品改用 AE/RU 双在架且两国矩阵都有覆盖的
// nova 15 Max 8+256（旧锚 nova 14 Pro 在 RU 无矩阵对比位，优势恒 0 行）；
// FR/DE 平台归一用例不取价，沿用同常量不受影响。
const NOVA: ProductSelection = { modelId: 'own-huawei-nova-15-max', romram: '8+256GB', skuIds: ['own-huawei-nova-15-max__8-256gb__x'] };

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

/** 复制评审浏览器场景：?c=AE&main=own-huawei-nova-14-pro__12%2B512GB&plat=NOON 的净初始态 */
function seedAeNoonNova(handle: { state: () => FiltersState; actions: () => FiltersActions }): void {
  act(() => {
    handle.actions().set({ countryCode: 'AE', mains: buildCards([NOVA]), platform: { platforms: ['NOON'], shopIds: [], seller: null } });
  });
  expect(handle.state().countryCode).toBe('AE');
  expect(handle.state().platform).toEqual({ platforms: ['NOON'], shopIds: [], seller: null } satisfies PlatformSelection);
}

describe('t428u R5-M1 · applyScopeDefaults 平台归一（共享 lawfulPlatformScope）', () => {
  it('全部非法（AE NOON → RU）：回落 null = 自动全平台口径', () => {
    const handle = renderFilters();
    seedAeNoonNova(handle);
    act(() => { handle.actions().set({ countryCode: 'RU' }); });
    expect(handle.state().countryCode).toBe('RU');
    expect(handle.state().platform).toBeNull();
  });

  it('混合合法/非法（FR 的 Amazon+NOON）：保留 Amazon 子集；切首访国 DE 回落默认 null，切回 FR 恢复快照', () => {
    const handle = renderFilters();
    act(() => {
      // FR 渠道表有 Amazon（无 NOON）：seed 时 Amazon 合法保留、NOON 剔除，不再整选清空；
      // P1-5：跨国切换到未访问国 DE 时恢复 DE 的 ScopeSnapshot（首访为 null = 目标国默认），不把 FR 显式平台带入 DE；
      // 切回 FR 时从 FR 的 ScopeSnapshot 恢复 Amazon。
      handle.actions().set({ countryCode: 'FR', mains: buildCards([NOVA]), platform: { platforms: ['Amazon', 'NOON'], shopIds: [], seller: null } });
    });
    expect(handle.state().platform).toEqual({ platforms: ['Amazon'], shopIds: [], seller: null });
    act(() => { handle.actions().set({ countryCode: 'DE' }); });
    expect(handle.state().countryCode).toBe('DE');
    expect(handle.state().platform).toBeNull();
    act(() => { handle.actions().set({ countryCode: 'FR' }); });
    expect(handle.state().countryCode).toBe('FR');
    expect(handle.state().platform).toEqual({ platforms: ['Amazon'], shopIds: [], seller: null });
  });

  it('跨国平台隔离与快照记忆（FR Amazon → DE 默认 null → FR 恢复 Amazon）', () => {
    const handle = renderFilters();
    act(() => {
      handle.actions().set({ countryCode: 'FR', mains: buildCards([NOVA]), platform: { platforms: ['Amazon'], shopIds: [], seller: null } });
    });
    expect(handle.state().platform).toEqual({ platforms: ['Amazon'], shopIds: [], seller: null });
    act(() => { handle.actions().set({ countryCode: 'DE' }); });
    expect(handle.state().countryCode).toBe('DE');
    expect(handle.state().platform).toBeNull();
    act(() => { handle.actions().set({ countryCode: 'FR' }); });
    expect(handle.state().countryCode).toBe('FR');
    expect(handle.state().platform).toEqual({ platforms: ['Amazon'], shopIds: [], seller: null });
  });

  it('同国合法 OZON 切产业/重置不受影响（回归）', () => {
    const handle = renderFilters();
    act(() => { handle.actions().set({ platform: { platforms: ['OZON'], shopIds: [], seller: null } }); });
    expect(handle.state().platform).toEqual({ platforms: ['OZON'], shopIds: [], seller: null });
    act(() => { handle.actions().reset(); });
    expect(handle.state().platform).toBeNull();
  });
});
