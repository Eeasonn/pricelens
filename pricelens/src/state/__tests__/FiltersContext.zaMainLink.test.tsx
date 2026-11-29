// ============================================================
// 2026-11-29 审计修复 P2-11 · 南非的 main= 永远解析不出来。
// 复现（读码 + 真机）：打开 ?c=ZA&main=own-huawei-mate-80-pro__16+512GB 实际落到默认
// 产品；分享链接不带产品，预警跳转「看板」带不出产品。
// 机理：productSelectionOfSeriesKey 用 lowestPriceColorSku 取代表色，后者只查周度
// 事实；南非周度事实被整体滤掉 → 恒为 null。兜底的 firstLegalSelectionOfModel 同样
// 只查周度事实 → ZA 恒返回 null → 链接里的主品整条被丢，回落默认。
// 契约：ZA 走月度事实选 SKU（已发布 PASS + 有价的行对应的颜色）；RU 等周度国家不变。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { FiltersProvider, useFilters, defaultFilters } from '../FiltersContext';
import type { FiltersState } from '../filtersTypes';
import { selectionValidFor } from '../mainSelection';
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

function Probe(): ReactNode {
  const { state } = useFilters();
  currentState = state;
  return null;
}

function renderFilters(): FiltersState {
  currentState = null;
  render(<FiltersProvider><Probe /></FiltersProvider>);
  expect(currentState).toBeTruthy();
  return currentState!;
}

// 数据事实（ZA 月度事实）：Mate X7 12+512 GB 黑色有已发布行（36 期 / 先付），
// 且 Mate X7 不是 ZA / 手机的默认主品（默认 = Mate 80 Pro）——落到默认产品时能区分出来
const ZA_MATE_X7 = {
  modelId: 'own-huawei-mate-x7',
  romram: '12+512 GB',
  skuIds: ['own-huawei-mate-x7__12-512gb__black'],
};

describe('2026-11-29 审计修复 P2-11 · 南非的 main= 链接解析', () => {
  it('?c=ZA&main=… 重挂后主品是该型号（不是默认产品）', () => {
    window.history.replaceState(null, '', '/?c=ZA&main=own-huawei-mate-x7__12%2B512GB');
    const state = renderFilters();
    expect(state.countryCode).toBe('ZA');
    expect(state.mains).toHaveLength(1);
    expect(state.mains[0].main).toEqual(ZA_MATE_X7);
    expect(selectionValidFor(state.mains[0].main!, 'ZA', 'phone')).toBe(true);
    expect(state.mains[0].auto).toBe(true);
  });

  it('持久化是别国状态时同样生效：链接跨口径进南非，主品 = 链接声明的型号', () => {
    localStorage.setItem(LPL.filters, JSON.stringify({
      ...defaultFilters,
      countryCode: 'RU',
      mains: [{ id: 'card-ru', main: { modelId: 'own-huawei-nova-14', romram: '12+256 GB', skuIds: ['own-huawei-nova-14__12-256gb__black'] }, compares: [], auto: true }],
      v: 12,
    }));
    window.history.replaceState(null, '', '/?c=ZA&main=own-huawei-mate-80-pro__16%2B512GB');
    const state = renderFilters();
    expect(state.countryCode).toBe('ZA');
    expect(state.mains).toHaveLength(1);
    expect(state.mains[0].main).toEqual({
      modelId: 'own-huawei-mate-80-pro',
      romram: '16+512 GB',
      skuIds: ['own-huawei-mate-80-pro__16-512gb__black'],
    });
  });

  it('刷新往返：在南非选好产品后，地址栏的 main= 重挂还原同一主品', () => {
    window.history.replaceState(null, '', '/?c=ZA&main=own-huawei-mate-x7__12%2B512GB');
    const first = renderFilters();
    expect(first.mains[0].main).toEqual(ZA_MATE_X7);
    expect(window.location.search).toContain('main=own-huawei-mate-x7__12%2B512GB');

    cleanup();
    const after = renderFilters();
    expect(after.mains[0].main).toEqual(ZA_MATE_X7);
  });
});
