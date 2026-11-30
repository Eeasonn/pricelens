// ============================================================
// 2026-11-29 审计修复 P2-13（独立评审 m16：补走真实面板的组件级用例，此前只测新 helper）。
// 产品选择浮窗「勾型号复选框」批量换主品：此前只在来源卡为手动（自动匹配关）时承接对比区、
// 且不带来源登记；自动匹配开着时（默认形态）整段跳过——手动加的对比静默丢失，而点配置行的
// 单点路径（withMain）会保留。修复 = 两条路径统一走 inheritComparesOnBatchMain。
// 契约（真实 PickerPanel + 真实 FiltersProvider）：来源卡自动匹配开着、对比区含手动项 →
// 勾另一型号的复选框 → 首张新卡（承接原卡对比区的那张）保留手动项与来源登记，自动匹配仍开。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersActions, FiltersState } from '../../../state/filtersTypes';
import { selKey } from '../../../state/mainSelection';
import { dimProduct } from '../../../data';
import { modelNameOf, productHasDataInCountry } from '../../ProductCascader/tree';
import { PickerPanel } from '../ProductPickerModal';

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
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
});
afterEach(() => {
  cleanup();
});

let currentState: FiltersState | null = null;
let currentActions: FiltersActions | null = null;
function Probe(): ReactNode {
  const { state, actions } = useFilters();
  currentState = state;
  currentActions = actions;
  return null;
}

const sourceKeyOf = (sel: { modelId: string; romram: string }): string => `${sel.modelId}|${sel.romram.replace(/\s/g, '')}`;

describe('P2-13 · 勾型号复选框批量换主品（真实 PickerPanel）', () => {
  it('来源卡自动匹配开着、对比区含手动项：批量换主品后手动项与来源登记保留，自动匹配仍开', async () => {
    currentState = null;
    currentActions = null;
    render(<FiltersProvider><Probe /><PickerPanel /></FiltersProvider>);
    const st = currentState!;
    const usable = (own: boolean) => dimProduct.filter((p) => p.is_own === own && p.industry === st.industry
      && productHasDataInCountry(p, st.countryCode, st.financingType, st.financingTerms));
    const ownModels = [...new Set(usable(true).map((p) => p.model_id))];
    expect(ownModels.length).toBeGreaterThanOrEqual(2);
    const [srcId, dstId] = ownModels;
    const srcRow = usable(true).find((p) => p.model_id === srcId)!;
    const dstName = dimProduct.find((p) => p.model_id === dstId)!.model_name;
    const comp = usable(false)[0];
    expect(comp, '当前口径下应有竞品在售').toBeTruthy();
    const manual = { modelId: comp.model_id, romram: comp.romram, skuIds: [comp.sku_id] };

    act(() => {
      currentActions!.setMains([{
        id: 'card-src',
        main: { modelId: srcId, romram: srcRow.romram, skuIds: [srcRow.sku_id] },
        auto: true,                                   // 默认形态：自动匹配开着
        compares: [manual],
        compareSources: { [sourceKeyOf(manual)]: 'manual' },
      }] as FiltersState['mains']);
    });
    expect(currentState!.mains).toHaveLength(1);

    // 打开「更换主分析产品」浮层，勾目标型号的复选框（= 该型号全部配置批量成卡）
    fireEvent.click(screen.getByRole('button', { name: `更换主分析产品 ${modelNameOf(srcId)}` }));
    const item = await screen.findByRole('treeitem', { name: dstName });
    fireEvent.click(within(item).getByRole('checkbox'));

    const first = currentState!.mains.find((card) => card.main?.modelId === dstId);
    expect(first, '目标型号应成为主品').toBeTruthy();
    // 修前：自动匹配开着时整段跳过，对比区是空的（手动加的竞品丢失）
    expect(first!.compares.map(selKey)).toContain(selKey(manual));
    expect(first!.compareSources?.[sourceKeyOf(manual)]).toBe('manual');
    expect(first!.auto).toBe(true);
  });
});
