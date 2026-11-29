// ============================================================
// 2026-11-29 审计修复 P2-1 · 刷新后时间「跟随」态被改成固定范围。
// 复现（真机）：全新首访 adaptive=true，刷新一次后 adaptive=false。
// 机理：写侧恒写 rs/re（跟随态下图表把近段窗口写回状态，地址栏永远带），读侧见到
// rs/re 就置 adaptive=false，URL 最后应用。另：裸链接重开时启动取同标签页的范围
// 快照，会盖掉更新的手动范围。
// 契约：
//  - 写侧：跟随态地址栏带 ad=1（rs/re 照写）；固定范围只写 rs/re。
//  - 读侧：ad=1 → 跟随（即使有 rs/re）；只有 rs/re 没有 ad → 固定（老链接语义不变）。
//  - 启动恢复：地址栏没有时间键时以持久化的时间范围为准；同标签页的范围快照
//    （sessionStorage）只服务会话内的口径切换（RU → 别国 → RU 往返照常还原）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { FiltersProvider, useFilters, defaultFilters } from '../FiltersContext';
import type { FiltersActions, FiltersState } from '../filtersTypes';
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

const rangeSnapKey = (cc: string, industry = 'phone'): string => `${LPL.filters}.rangeOf.${cc}.${industry}`;

const persisted = (extra: Record<string, unknown>): void => {
  localStorage.setItem(LPL.filters, JSON.stringify({ ...defaultFilters, v: 12, ...extra }));
};

describe('2026-11-29 审计修复 P2-1 · 刷新后时间「跟随」态不被改成固定范围', () => {
  it('跟随态刷新后仍跟随：地址栏写当前窗口 rs/re + 跟随标记 ad=1，重挂后 adaptive 仍为 true', () => {
    const before = renderFilters().state();
    expect(before.adaptive).toBe(true);
    // 写侧：跟随态照样写当前生效窗口（分享链接带全取数上下文），并额外带 ad=1
    expect(window.location.search).toContain('ad=1');
    expect(window.location.search).toMatch(/[?&]rs=\d{6}/);
    expect(window.location.search).toMatch(/[?&]re=\d{6}/);

    const after = reload();
    expect(after.adaptive).toBe(true);
    expect(after.rangeStart).toBe(before.rangeStart);
    expect(after.rangeEnd).toBe(before.rangeEnd);
  });

  it('固定范围刷新后仍固定：手动范围地址栏只写 rs/re（不带 ad），重挂后 adaptive=false 且范围不变', () => {
    const first = renderFilters();
    act(() => first.actions().set({ adaptive: false, rangeStart: '202637', rangeEnd: '202644' }));
    expect(first.state().adaptive).toBe(false);
    expect(window.location.search).toContain('rs=202637');
    expect(window.location.search).toContain('re=202644');
    expect(window.location.search).not.toContain('ad=');

    const after = reload();
    expect(after.adaptive).toBe(false);
    expect(after.rangeStart).toBe('202637');
    expect(after.rangeEnd).toBe('202644');
  });

  it('老链接（只有 rs/re、没有 ad）仍落固定范围：链接范围直接生效', () => {
    persisted({ countryCode: 'RU', adaptive: true });
    window.history.replaceState(null, '', '/?c=RU&rs=202619&re=202636');
    const state = renderFilters().state();
    expect(state.adaptive).toBe(false);
    expect(state.rangeStart).toBe('202619');
    expect(state.rangeEnd).toBe('202636');
  });

  it('裸链接重开取持久化最新范围：同标签页较旧的范围快照不覆盖持久化范围', () => {
    // 持久化 = RU 手动 41–45（较新）；本标签页 RU.phone 快照 = 上次离开 RU 时的 25–32（较旧）
    persisted({ countryCode: 'RU', adaptive: false, rangeStart: '202641', rangeEnd: '202645' });
    sessionStorage.setItem(rangeSnapKey('RU'), JSON.stringify({ adaptive: false, rangeStart: '202625', rangeEnd: '202632', granularity: 'week' }));
    const first = renderFilters();
    expect(first.state().adaptive).toBe(false);
    expect(first.state().rangeStart).toBe('202641');
    expect(first.state().rangeEnd).toBe('202645');

    // 快照照常服务会话内的口径切换：切到没访问过的国家回自动，切回 RU 还原离开时的范围
    act(() => first.actions().set({ countryCode: 'AE' }));
    expect(first.state().adaptive).toBe(true);
    act(() => first.actions().set({ countryCode: 'RU' }));
    expect(first.state().adaptive).toBe(false);
    expect(first.state().rangeStart).toBe('202641');
    expect(first.state().rangeEnd).toBe('202645');
  });

  it('跨口径链接带 ad=1：以链接为准（跟随），目标口径的手动范围快照不覆盖', () => {
    // 持久化 = DE 手动 41–45；本标签页 RU.phone 快照 = RU 手动 25–32
    persisted({ countryCode: 'DE', adaptive: false, rangeStart: '202641', rangeEnd: '202645' });
    sessionStorage.setItem(rangeSnapKey('RU'), JSON.stringify({ adaptive: false, rangeStart: '202625', rangeEnd: '202632', granularity: 'week' }));
    window.history.replaceState(null, '', '/?c=RU&rs=202637&re=202644&ad=1');
    const first = renderFilters();
    expect(first.state().countryCode).toBe('RU');
    expect(first.state().adaptive).toBe(true);
    expect(first.state().rangeStart).toBe('202637');
    expect(first.state().rangeEnd).toBe('202644');
    // 离开的 DE 手动范围照样落盘保全，切回 DE 还能恢复
    act(() => first.actions().set({ countryCode: 'DE' }));
    expect(first.state().adaptive).toBe(false);
    expect(first.state().rangeStart).toBe('202641');
    expect(first.state().rangeEnd).toBe('202645');
  });
});
