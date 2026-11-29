// ============================================================
// 2026-11-29 审计修复 P2-4 · 空选品被当成「用户显式清空」持久化。
// 复现（真机）：P1-3 把南非月度数据抹掉期间打开南非页 → 以 mains: [] 落盘 → 数据
// 恢复后仍是「暂无数据」；空态落盘后，用不带 main 的链接进入别的口径也是空态
// （在应用内切换才会重算默认卡）。
// 机理：「空 mains = 显式清空」是既定语义，但数据缺席导致的清空走了同一条路：
// applyScopeDefaultsStable 里旧选择在该国全部失效 → 重算默认卡 → 该国该口径确实
// 没数据 → 仍是空，没有任何标记，此后读档 / 读链接一律按「用户清空」尊重。
// 契约：
//  - FiltersState.mainsEmptiedByData：needMain 为真、重算出的默认卡仍为空 → true；
//    其余情况 false。旧持久化没有这个字段 = 按原语义当显式清空。
//  - 显式清空（setMains([]) / 补丁显式 mains: []，含跨国）→ false，重挂后仍为空。
//  - 读档 / 读链接：mains 为空且 mainsEmptiedByData=true → 按 force=true 重算默认卡
//    （数据回来了就有默认卡）。字段随 state 持久化，URL 不需要带。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { FiltersProvider, useFilters, defaultFilters } from '../FiltersContext';
import type { FiltersActions, FiltersState } from '../filtersTypes';
import { LPL } from '../lplKeys';
import { factPriceMonthly } from '../../data';
import type { FactPriceMonthly } from '../../dataModel/types';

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

const persisted = (extra: Record<string, unknown>): void => {
  localStorage.setItem(LPL.filters, JSON.stringify({ ...defaultFilters, v: 12, ...extra }));
};

/** 数据事实：ZA / 手机默认主品 = Mate 80 Pro 16+512 GB（月度事实仅 36 期有价） */
const ZA_DEFAULT_MAIN_MODEL = 'own-huawei-mate-80-pro';

describe('2026-11-29 审计修复 P2-4 · 南非月度数据被抹掉又恢复（P1-3 事故同形）', () => {
  // 模拟「服务器上的南非月度数据被抹掉」：原位清空导出的月度事实数组（运行期
  // applyDataPack 同样是原位置换事实）。vitest 按文件隔离模块，用例结束原样恢复。
  let backupRows: FactPriceMonthly[] = [];
  beforeEach(() => {
    backupRows = factPriceMonthly.slice();
    factPriceMonthly.length = 0;
  });
  afterEach(() => {
    factPriceMonthly.length = 0;
    factPriceMonthly.push(...backupRows);
  });

  it('数据缺席期间打开南非页：旧主品失效、默认卡算不出来 → 空态并标记 mainsEmptiedByData=true 落盘', () => {
    // 持久化 = 事故前正常的南非状态（主品 Mate 80 Pro）
    persisted({
      countryCode: 'ZA',
      granularity: 'month',
      financingType: 'installment',
      financingTerms: [36],
      mains: [{ id: 'card-za', main: { modelId: ZA_DEFAULT_MAIN_MODEL, romram: '16+512 GB', skuIds: ['own-huawei-mate-80-pro__16-512gb__black'] }, compares: [], auto: true }],
    });
    const state = renderFilters().state();
    expect(state.countryCode).toBe('ZA');
    expect(state.mains).toHaveLength(0);
    expect(state.mainsEmptiedByData).toBe(true);
    // 落盘带标记
    expect(JSON.parse(localStorage.getItem(LPL.filters) ?? '{}')).toMatchObject({ mains: [], mainsEmptiedByData: true });
  });

  it('数据恢复后重挂：回落默认主品 Mate 80 Pro，标记清除', () => {
    persisted({
      countryCode: 'ZA',
      granularity: 'month',
      financingType: 'installment',
      financingTerms: [36],
      mains: [{ id: 'card-za', main: { modelId: ZA_DEFAULT_MAIN_MODEL, romram: '16+512 GB', skuIds: ['own-huawei-mate-80-pro__16-512gb__black'] }, compares: [], auto: true }],
    });
    expect(renderFilters().state().mains).toHaveLength(0); // 数据缺席期间落盘空态

    factPriceMonthly.push(...backupRows); // 数据恢复
    const state = reload();
    expect(state.countryCode).toBe('ZA');
    expect(state.mains).toHaveLength(1);
    expect(state.mains[0].main?.modelId).toBe(ZA_DEFAULT_MAIN_MODEL);
    expect(state.mainsEmptiedByData).toBe(false);
  });

  it('空态落盘后切走再切回南非：口径有数据了就落默认卡，会话快照不把它当成显式清空', () => {
    // 数据缺席期间进入南非（空态）后切到俄罗斯
    window.history.replaceState(null, '', '/?c=ZA');
    const first = renderFilters();
    expect(first.state().mains).toHaveLength(0);
    expect(first.state().mainsEmptiedByData).toBe(true);
    act(() => first.actions().set({ countryCode: 'RU' }));
    expect(first.state().countryCode).toBe('RU');

    // 数据恢复 + 重挂（快照在 sessionStorage，同一标签页刷新后仍在）→ 再切回南非
    factPriceMonthly.push(...backupRows);
    const second = renderFilters();
    expect(second.state().countryCode).toBe('RU');
    act(() => second.actions().set({ countryCode: 'ZA' }));
    expect(second.state().countryCode).toBe('ZA');
    expect(second.state().mains).toHaveLength(1);
    expect(second.state().mains[0].main?.modelId).toBe(ZA_DEFAULT_MAIN_MODEL);
    expect(second.state().mainsEmptiedByData).toBe(false);
  });

  it('对照：用户显式清空后切走再切回，口径有数据也保持空态（快照语义不变）', () => {
    persisted({
      countryCode: 'ZA',
      granularity: 'month',
      financingType: 'installment',
      financingTerms: [36],
      mains: [{ id: 'card-za', main: { modelId: ZA_DEFAULT_MAIN_MODEL, romram: '16+512 GB', skuIds: ['own-huawei-mate-80-pro__16-512gb__black'] }, compares: [], auto: true }],
    });
    factPriceMonthly.push(...backupRows); // 数据完好
    const first = renderFilters();
    expect(first.state().mains).toHaveLength(1);
    act(() => first.actions().setMains([])); // 用户清空
    act(() => first.actions().set({ countryCode: 'RU' }));
    act(() => first.actions().set({ countryCode: 'ZA' }));
    expect(first.state().mains).toHaveLength(0);
    expect(first.state().mainsEmptiedByData).toBe(false);
  });
});

describe('2026-11-29 审计修复 P2-4 · 默认口径下确实没有数据的国家', () => {
  // 数据事实：TR / 手机的 4 款我司手机在默认平台 Hepsiburada 下全部无价（只在 Amazon）
  it('TR / 手机全新首访：空态 + 标记 mainsEmptiedByData=true', () => {
    window.history.replaceState(null, '', '/?c=TR&i=phone');
    const state = renderFilters().state();
    expect(state.countryCode).toBe('TR');
    expect(state.industry).toBe('phone');
    expect(state.mains).toHaveLength(0);
    expect(state.mainsEmptiedByData).toBe(true);
  });

  it('空态落盘后用不带 main 的链接进入另一个有数据的口径（DE）→ 有默认卡', () => {
    persisted({ countryCode: 'TR', industry: 'phone', mains: [], mainsEmptiedByData: true });
    window.history.replaceState(null, '', '/?c=DE');
    const state = renderFilters().state();
    expect(state.countryCode).toBe('DE');
    expect(state.mains.length).toBeGreaterThan(0);
    expect(state.mains[0].main?.modelId).toBe('own-huawei-nova-14-pro');
    expect(state.mainsEmptiedByData).toBe(false);
  });

  it('旧持久化（没有 mainsEmptiedByData 字段）的空 mains 仍按显式清空处理：进入有数据的口径保持空态', () => {
    persisted({ countryCode: 'TR', industry: 'phone', mains: [] });
    window.history.replaceState(null, '', '/?c=DE');
    const state = renderFilters().state();
    expect(state.countryCode).toBe('DE');
    expect(state.mains).toHaveLength(0);
  });
});

describe('2026-11-29 审计修复 P2-4 · 用户显式清空不受影响', () => {
  it('setMains([])：标记 false，重挂后仍为空（不回填默认卡）', () => {
    const first = renderFilters();
    expect(first.state().mains.length).toBeGreaterThan(0);
    act(() => first.actions().setMains([]));
    expect(first.state().mains).toHaveLength(0);
    expect(first.state().mainsEmptiedByData).toBe(false);

    const after = reload();
    expect(after.mains).toHaveLength(0);
    expect(after.mainsEmptiedByData).toBe(false);
  });

  it('补丁显式 mains: []（同口径）：标记 false，重挂后仍为空', () => {
    const first = renderFilters();
    act(() => first.actions().set({ mains: [] }));
    expect(first.state().mains).toHaveLength(0);
    expect(first.state().mainsEmptiedByData).toBe(false);

    const after = reload();
    expect(after.mains).toHaveLength(0);
  });

  it('跨国补丁显式 mains: []：目标国有数据也不回填，重挂后仍为空', () => {
    const first = renderFilters();
    act(() => first.actions().set({ countryCode: 'ID', mains: [] }));
    expect(first.state().countryCode).toBe('ID');
    expect(first.state().mains).toHaveLength(0);
    expect(first.state().mainsEmptiedByData).toBe(false);

    const after = reload();
    expect(after.countryCode).toBe('ID');
    expect(after.mains).toHaveLength(0);
    expect(after.mainsEmptiedByData).toBe(false);
  });

  it('重置到有默认卡的口径：标记 false', () => {
    const first = renderFilters();
    act(() => first.actions().setMains([]));
    act(() => first.actions().reset());
    expect(first.state().mains.length).toBeGreaterThan(0);
    expect(first.state().mainsEmptiedByData).toBe(false);
  });
});
