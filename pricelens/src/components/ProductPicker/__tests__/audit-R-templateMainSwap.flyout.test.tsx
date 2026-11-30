// ============================================================
// 2026-11-29 审计修复 P2-14（独立评审 m16：补走真实组件的用例——此前的测试只调 helper，
// 「与旧写法不同」比的是测试里手写的一份旧逻辑）。
// 模板编辑浮窗换主品：此前只做 { ...c, main }（剔同组对比），保留 auto:true 与旧主品的矩阵
// 竞品；模板加入看板走 setMains 不重算矩阵——卡片显示「匹配竞品已开」，对比区却是别的产品的
// 竞品。修复 = 换主品的卡补丁走 withMain（带走手动对比的来源登记、剔除与新主品同组的对比、
// 按新主品是否华为重算自动匹配）。
// 契约（真实 TemplateEditorFlyout）：点「更换主分析产品」→ 在树里点另一型号的配置行 →
// onPatch 带出的卡 = withMain(原卡, 新主品)：旧主品的矩阵竞品不残留、手动项与来源登记带走。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersState } from '../../../state/filtersTypes';
import { selKey, withMain } from '../../../state/mainSelection';
import { dimProduct } from '../../../data';
import { buildProductTree, defaultColorSkuIds, productHasDataInCountry } from '../../ProductCascader/tree';
import TemplateEditorFlyout from '../TemplateEditorFlyout';
import type { StoredCombo } from '../combos';
import type { MainProduct } from '../../../state/filtersTypes';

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
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }),
  });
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

let scope: FiltersState | null = null;
function Probe(): null {
  scope = useFilters().state;
  return null;
}

describe('P2-14 · 模板编辑浮窗换主品（真实 TemplateEditorFlyout）', () => {
  it('点另一型号的配置行换主品 → onPatch 带出的卡 = withMain(原卡, 新主品)', async () => {
    // 先拿当前口径（国家 / 产业 / 付费方式），再按它造模板卡
    const probe = render(<FiltersProvider><Probe /></FiltersProvider>);
    const st = scope!;
    probe.unmount();

    const tree = buildProductTree(st.industry, st.countryCode, st.financingType, st.financingTerms);
    const romramByKey = new Map<string, ReturnType<typeof buildProductTree>[number]['series'][number]['models'][number]['romrams'][number]>();
    for (const b of tree) for (const s of b.series) for (const m of s.models) for (const r of m.romrams) romramByKey.set(r.key, r);
    const ownModels = [...new Set(dimProduct.filter((p) => p.is_own && p.industry === st.industry
      && productHasDataInCountry(p, st.countryCode, st.financingType, st.financingTerms)).map((p) => p.model_id))];
    expect(ownModels.length).toBeGreaterThanOrEqual(2);
    const [srcId, dstId] = ownModels;
    const nameOf = (id: string): string => dimProduct.find((p) => p.model_id === id)!.model_name;
    const srcRow = dimProduct.find((p) => p.model_id === srcId && romramByKey.has(`${srcId}|${p.romram}`))!;
    const srcNode = romramByKey.get(`${srcId}|${srcRow.romram}`)!;
    const dstNode = romramByKey.get(`${dstId}|${dimProduct.find((p) => p.model_id === dstId && romramByKey.has(`${dstId}|${p.romram}`))!.romram}`)!;
    const comps = dimProduct.filter((p) => !p.is_own && p.industry === st.industry).slice(0, 3);
    const selOf = (p: (typeof comps)[number]) => ({ modelId: p.model_id, romram: p.romram, skuIds: [p.sku_id] });
    const manual = selOf(comps[2]);
    const manualKey = `${manual.modelId}|${manual.romram.replace(/\s/g, '')}`;

    // 模板卡 = 自动匹配开、对比区含两条旧主品的矩阵产出 + 一条手动项（已登记来源）
    const card: MainProduct = {
      id: 't1',
      main: { modelId: srcId, romram: srcRow.romram, skuIds: [...srcNode.colors.map((c) => c.skuId)] },
      auto: true,
      compares: [selOf(comps[0]), selOf(comps[1]), manual],
      compareSources: { [manualKey]: 'manual' },
    };
    const combo: StoredCombo = { label: '测试模板', industry: st.industry, cards: [card] };
    const onPatch = vi.fn();
    render(
      <FiltersProvider>
        <TemplateEditorFlyout combo={combo} onPatch={onPatch} onDelete={() => {}} onClose={() => {}} />
      </FiltersProvider>,
    );

    // 换主品：打开浮层 → 点目标型号行（展开其配置列）→ 点配置行（= 选中）
    fireEvent.click(screen.getByRole('button', { name: `更换主分析产品 ${nameOf(srcId)}` }));
    const modelRow = await screen.findByRole('treeitem', { name: nameOf(dstId) });
    fireEvent.click(modelRow);
    const cfgRow = await screen.findByRole('treeitem', { name: dstNode.romram });
    fireEvent.click(cfgRow);

    expect(onPatch).toHaveBeenCalled();
    const next = onPatch.mock.lastCall![0] as StoredCombo;
    const nextMain = selKey(next.cards[0].main!);
    expect(nextMain).toBe(selKey({ modelId: dstId, romram: dstNode.romram, skuIds: [] }));

    // 期望值 = 单点路径同一函数（withMain）；旧主品的矩阵竞品不再挂着，手动项与来源登记带走
    const expected = withMain(card, { modelId: dstId, romram: dstNode.romram, skuIds: defaultColorSkuIds(dstNode) });
    expect([...next.cards[0].compares.map(selKey)].sort()).toEqual([...expected.compares.map(selKey)].sort());
    expect(next.cards[0].compareSources).toEqual(expected.compareSources);
    expect(next.cards[0].auto).toBe(expected.auto);
    expect(next.cards[0].compareSources?.[manualKey]).toBe('manual');
    // 与「修复前的内联写法」对比：旧写法原样留下旧主品的两条矩阵竞品
    const legacyCompares = card.compares.filter((x) => selKey(x) !== nextMain).map(selKey).sort();
    if (expected.compares.length !== legacyCompares.length || expected.compares.map(selKey).sort().some((k, i) => k !== legacyCompares[i])) {
      expect([...next.cards[0].compares.map(selKey)].sort()).not.toEqual(legacyCompares);
    }
  });
});
