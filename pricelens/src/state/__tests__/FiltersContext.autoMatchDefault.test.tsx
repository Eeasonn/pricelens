// ============================================================
// 自动匹配竞品 = 默认逻辑（2026-11-26 Eason）：
//  - 刷新/重开：持久化 / URL 恢复的华为主品卡一律默认 auto=true，
//    对比区按当前口径矩阵重算（「开 = 矩阵驱动」语义不变）——
//    上次会话手动关闭的状态不跨刷新存活。
//  - 单次界面交互内关闭有效：autoMatchCard 关 → 本会话保持手动对比区。
//  - 非华为主品卡（竞品视角）不适用矩阵，不受强制。
// 恢复链路：loadBaseState（持久化）→ applyUrlOverrides（URL 合并，
//   兜住「链接直开、持久化里没有的卡」）→ applyScopeDefaults 末尾
//   withAutoOn 统一按当前口径重算对比区。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { FiltersProvider, useFilters, defaultFilters } from '../FiltersContext';
import type { FiltersActions, FiltersState, MainProduct, PlatformSelection, ProductSelection } from '../filtersTypes';
import { buildCards, selKey } from '../mainSelection';
import { LPL } from '../lplKeys';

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

// 数据事实（dim_product RU）：nova 14 12+256GB 在售；手动对比区用 RU 合法竞品
// （iPhone 17 8+256 / S26 12+256——与矩阵产出不同款，便于断言「被矩阵重算替换」）
const NOVA14_RU: ProductSelection = { modelId: 'own-huawei-nova-14', romram: '12+256GB', skuIds: ['own-huawei-nova-14__12-256gb__x'] };
const IPHONE17_RU: ProductSelection = { modelId: 'cmp-apple-iphone-17', romram: '8+256GB', skuIds: ['cmp-apple-iphone-17__8-256gb__x'] };

/** 上次会话「手动关掉自动匹配、自己搭了对比区」的持久化卡（旧语义下刷新后原样复活） */
function manualOffCard(): MainProduct {
  return { id: 'card-manual-off', main: NOVA14_RU, compares: [IPHONE17_RU], auto: false };
}

interface ProbeHandle {
  state: () => FiltersState;
  actions: () => FiltersActions;
}

let currentState: FiltersState | null = null;
let currentActions: FiltersActions | null = null;

function Probe(): ReactNode {
  const { state, actions } = useFilters();
  currentState = state;
  currentActions = actions;
  return null;
}

function renderFilters(): ProbeHandle {
  currentState = null;
  currentActions = null;
  render(<FiltersProvider><Probe /></FiltersProvider>);
  expect(currentState).toBeTruthy();
  expect(currentActions).toBeTruthy();
  return {
    state: () => currentState!,
    actions: () => currentActions!,
  };
}

describe('自动匹配竞品默认逻辑（2026-11-26 Eason）', () => {
  it('刷新恢复：持久化里 auto=false + 手动对比区的华为主品卡 → 默认开 + 对比区按矩阵重算', () => {
    localStorage.setItem(LPL.filters, JSON.stringify({
      ...defaultFilters,
      countryCode: 'RU',
      mains: [manualOffCard()],
      v: 12,
    }));
    const { state } = renderFilters();
    expect(state().countryCode).toBe('RU');
    expect(state().mains).toHaveLength(1);
    expect(state().mains[0].auto).toBe(true);
    // 对比区 = 矩阵产出（「开 = 矩阵驱动」），不再是上次会话的手动搭配
    expect(state().mains[0].compares).toEqual(
      buildCards([NOVA14_RU], { auto: true, countryCode: 'RU', platform: null })[0].compares,
    );
    expect(state().mains[0].compares.some((c) => c.modelId === IPHONE17_RU.modelId && c.romram === IPHONE17_RU.romram && JSON.stringify(c.skuIds) === JSON.stringify(IPHONE17_RU.skuIds))).toBe(false);
  });

  it('单次界面交互内关闭有效：会话内关掉后保持手动态（不被动弹回）', () => {
    const { state, actions } = renderFilters();
    // 首次打开 = 默认卡 + 匹配竞品开
    expect(state().mains.length).toBeGreaterThan(0);
    expect(state().mains[0].auto).toBe(true);
    const cardId = state().mains[0].id;
    act(() => actions().autoMatchCard(cardId));
    expect(state().mains[0].auto).toBe(false);
    // 关 = 对比区保留转手动（会话内不回弹）
    expect(state().mains[0].compares.length).toBeGreaterThan(0);
  });

  it('URL 直开（持久化里没有的华为主品卡）→ 同样默认开 + 矩阵对比区', () => {
    window.history.replaceState(null, '', '/?c=RU&main=own-huawei-nova-14__12%2B256GB');
    const { state } = renderFilters();
    expect(state().countryCode).toBe('RU');
    expect(state().mains[0].main?.modelId).toBe('own-huawei-nova-14');
    expect(state().mains[0].auto).toBe(true);
    expect(state().mains[0].compares).toEqual(
      buildCards([NOVA14_RU], { auto: true, countryCode: 'RU', platform: null })[0].compares,
    );
  });

  it('非华为主品卡（竞品视角）不受强制：auto 原样、对比区原样', () => {
    localStorage.setItem(LPL.filters, JSON.stringify({
      ...defaultFilters,
      countryCode: 'RU',
      mains: [{ id: 'card-comp-main', main: IPHONE17_RU, compares: [], auto: false }],
      v: 12,
    }));
    const { state } = renderFilters();
    expect(state().mains).toHaveLength(1);
    expect(state().mains[0].main?.modelId).toBe('cmp-apple-iphone-17');
    expect(state().mains[0].auto).toBe(false);
    expect(state().mains[0].compares).toEqual([]);
  });
});

// -------------------------------------------------------------
// 2026-11-29 审计修复 P1-2：刷新 / 登录门重挂后，手动对比、同档推荐对比、
// 被移除矩阵项的排除记录、主品取价口径与多版本选择静默丢失。
// 根因：筛选条每次变更都把 main= 写进地址栏，真实刷新时地址栏恒带 main=；
// 读入时 URL 卡只从持久化卡带回 compares / auto，compareSources / excluded /
// 卡自己的 main 没带过来——华为主品卡随后被置为自动匹配开，无来源登记时
// 并集只保留矩阵产出。修复：持久化里有同键卡时卡的其余字段全部取持久化。
// -------------------------------------------------------------
describe('2026-11-29 审计修复 P1-2 · 地址栏带 main= 重挂不丢对比区与主品口径', () => {
  // 数据事实（RU phone 国家产业默认呈现 sort=1）：Mate XT 16+1TB 只有一个 SKU（不记颜色）；
  // RU 对标 = Galaxy Z Fold8 Ultra 16+1TB + Honor Magic V5 16+512GB——与下方手动 / 同档补充不同款
  const MATE_XT: ProductSelection = { modelId: 'own-huawei-mate-xt', romram: '16+1TB', skuIds: ['own-huawei-mate-xt__16-1tb__x'] };
  const PURA_MAX: ProductSelection = { modelId: 'own-huawei-pura-90s-pro-max', romram: '12+256GB', skuIds: ['own-huawei-pura-90s-pro-max__12-256gb__x'] };
  const MATE_XT_SKUS = ['own-huawei-mate-xt__16-1tb__x'];
  const S26_RU: ProductSelection = { modelId: 'cmp-samsung-galaxy-s26', romram: '12+256GB', skuIds: ['cmp-samsung-galaxy-s26__12-256gb__x'] };
  const DNS_PLATFORM: PlatformSelection = { platforms: ['DNS'], shopIds: [], seller: null };

  it('真实刷新（持久化终态 + 地址栏终态）：手动对比、tier 对比、excluded、main.platform、显式 skuIds 全保留', () => {
    window.history.replaceState(null, '', '/?c=RU&i=phone');
    const first = renderFilters();
    const card = first.state().mains[0];
    expect(card.main?.modelId).toBe(MATE_XT.modelId);
    const removedMatrixKey = selKey(card.compares[0]);

    act(() => first.actions().setMains([{ ...card, main: { ...card.main!, skuIds: MATE_XT_SKUS } }]));
    act(() => first.actions().setSelectionPlatform(selKey(card.main!), DNS_PLATFORM));
    act(() => first.actions().addCardCompares(card.id, [IPHONE17_RU], 'manual'));
    act(() => first.actions().addCardCompares(card.id, [S26_RU], 'tier'));
    act(() => first.actions().setCardCompares(card.id, first.state().mains[0].compares.filter((c) => selKey(c) !== removedMatrixKey)));
    const before = first.state().mains[0];
    // 前置：本会话内的终态确实是「矩阵 − 排除项 ∪ 手动 ∪ 同档」+ 主品口径 + 多版本
    expect(before.main?.skuIds).toEqual(MATE_XT_SKUS);
    expect(before.main?.platform).toEqual(DNS_PLATFORM);
    expect(before.compareSources).toEqual({ [selKey(IPHONE17_RU)]: 'manual', [selKey(S26_RU)]: 'tier' });
    expect(before.excluded).toEqual([removedMatrixKey]);
    expect(before.compares.map(selKey)).not.toContain(removedMatrixKey);
    // 真实刷新的前提：筛选条已把 main= 写进地址栏（恒带）
    expect(window.location.search).toContain('main=own-huawei-mate-xt__16%2B1TB');

    cleanup();
    const after = renderFilters().state().mains[0];
    expect(after.compares.map(selKey)).toEqual(before.compares.map(selKey));
    expect(after.compareSources).toEqual(before.compareSources);
    expect(after.excluded).toEqual(before.excluded);
    expect(after.compares.map(selKey)).not.toContain(removedMatrixKey);
    expect(after.main).toEqual(before.main);
  });

  it('多卡：卡序按地址栏声明，每张卡各取持久化里同键卡的对比区（按 selKey 配对，不按位）', () => {
    localStorage.setItem(LPL.filters, JSON.stringify({
      ...defaultFilters,
      countryCode: 'RU',
      // 持久化卡序：nova 14（带手动对比 iPhone 17）在前，Pura 90s Pro Max 在后
      mains: [
        { id: 'card-nova', main: NOVA14_RU, compares: [IPHONE17_RU], auto: false, compareSources: { [selKey(IPHONE17_RU)]: 'manual' } },
        { id: 'card-pura', main: PURA_MAX, compares: [], auto: true },
      ],
      v: 12,
    }));
    window.history.replaceState(null, '', '/?c=RU&main=own-huawei-pura-90s-pro-max__12%2B256GB,own-huawei-nova-14__12%2B256GB');
    const { state } = renderFilters();
    expect(state().mains.map((c) => c.main?.modelId)).toEqual(['own-huawei-pura-90s-pro-max', 'own-huawei-nova-14']);
    // Pura 卡：持久化里是纯矩阵卡——不把 nova 14 卡的手动对比并进来
    expect(state().mains[0].compares).toEqual(buildCards([PURA_MAX], { auto: true, countryCode: 'RU' })[0].compares);
    expect(state().mains[0].compareSources).toBeUndefined();
    // nova 14 卡：地址栏只声明「有这张卡」，手动对比与来源登记取持久化
    expect(state().mains[1].compares.map(selKey)).toContain(selKey(IPHONE17_RU));
    expect(state().mains[1].compareSources).toEqual({ [selKey(IPHONE17_RU)]: 'manual' });
  });

  it('链接直开、持久化里没有同键卡：仍按 URL 成卡并默认开矩阵（不改动边界行为）', () => {
    localStorage.setItem(LPL.filters, JSON.stringify({
      ...defaultFilters,
      countryCode: 'RU',
      mains: [manualOffCard()],
      v: 12,
    }));
    window.history.replaceState(null, '', '/?c=RU&main=own-huawei-pura-90s-pro-max__12%2B256GB');
    const { state } = renderFilters();
    expect(state().mains).toHaveLength(1);
    expect(state().mains[0].main?.modelId).toBe('own-huawei-pura-90s-pro-max');
    expect(state().mains[0].auto).toBe(true);
    expect(state().mains[0].compares).toEqual(buildCards([PURA_MAX], { auto: true, countryCode: 'RU' })[0].compares);
    // 持久化里另一张卡（nova 14）的手动对比不并进链接卡
    expect(state().mains[0].compares.some((c) => selKey(c) === selKey(IPHONE17_RU))).toBe(false);
  });
});
