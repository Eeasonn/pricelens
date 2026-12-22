// ============================================================
// 2026-11-29 审计修复 P1-8 · 四个口径首次进入时默认主品卡为空。
// 复现（真机，全新存储首访）：TR + 手机 / 穿戴 / 音频、MX + 手机首屏均为
// 「点击上方「选择产品」开始分析｜暂无数据」。
// 机理：computeDataDefaults 只取首选型号（dim_region.default_own_models），仅当首选
// 型号在该国维表里完全没有行时才回落到首个我司型号。首选型号在维表里有行、但
// 默认平台池内没有任何价格时，对每个配置都取不到代表色，直接返回空，不试其他
// 我司型号（MX / 手机：首选 Pura 90s Pro Max 只在 Amazon、Liverpool 有价，同国
// 默认平台 Mercado Libre 下 9 / 12 款我司手机有价）。
// 契约：
//  - 首选型号仍优先（首选在默认平台池内有有价配置 = 不变）；
//  - 首选型号在该国默认平台池内没有任何有价配置 → 按维表顺序取「首个在默认
//    平台池内有价的我司型号 × 配置」，不再直接返回空；
//  - 该国该口径确实没有任何有价的我司型号 × 配置（TR / 手机、MX / PC：默认平台
//    下全无价）→ 维持空态。默认平台对该国不适用时是否回落全渠道是产品口径问题，
//    不在本次修复范围。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { FiltersProvider, useFilters } from '../FiltersContext';
import type { FiltersState } from '../filtersTypes';
import { autoComparesFor, selectionValidFor, selKey } from '../mainSelection';
import { applyDataPack, dimChannel, dimDefaultPresentation, dimProduct, dimRegion } from '../../data';
import { builtinPack } from '../../test/builtinPack';
import { effectiveChannelIds, lowestPriceColorSku, mostDataColorSku, pricedChannelIdsOfSelection } from '../../dataModel/aggregate';
import { modelIdOf } from '../../components/ProductCascader/tree';
import type { Industry } from '../../dataModel/types';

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
let actions: ReturnType<typeof useFilters>['actions'];

function Probe(): ReactNode {
  const handle = useFilters();
  currentState = handle.state;
  actions = handle.actions;
  return null;
}

/** 全新存储首访某口径（地址栏只带国家 / 产业）：等价于新用户或清过存储的浏览器第一次进入 */
function freshVisit(countryCode: string, industry?: Industry): FiltersState {
  // 先空 act 冲刷上一轮 provider 挂起的 passive effect（持久化 / 地址栏写入），再清
  // 四条全局通道（sessionStorage / localStorage / 地址栏）——否则上一轮终态会被读回
  act(() => {});
  cleanup();
  currentState = null;
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, '', `/?c=${countryCode}` + (industry ? '&i=' + industry : ''));
  render(<FiltersProvider><Probe /></FiltersProvider>);
  expect(currentState).toBeTruthy();
  return currentState!;
}

const INDUSTRIES: Industry[] = ['phone', 'tablet', 'wearable', 'audio', 'iot', 'pc'];
const norm = (s: string): string => s.replace(/\s+/g, '');

/** 某国某口径的我司型号（维表序去重）及其配置（配置名升序） */
function ownConfigsOf(countryCode: string, industry: Industry, modelId: string): string[] {
  return [...new Set(dimProduct
    .filter((p) => p.is_own && p.industry === industry && p.countries.includes(countryCode) && modelIdOf(p) === modelId)
    .map((p) => p.romram))].sort();
}

/** 该型号 × 配置在该国默认口径下有没有价点 = 默认平台池内有价（最低价 SKU 取得到） */
function pricedInDefaultScope(countryCode: string, modelId: string, romram: string): boolean {
  return lowestPriceColorSku(modelId, romram, countryCode) != null;
}

describe('v0.8 beta 默认看板', () => {
  function expectOpening(state: FiltersState, cc: string, switched = false) {
    expect([state.countryCode, state.industry, state.viewMode, state.pickerMode], cc).toEqual([cc, 'wearable', 'compare', 'group']);
    expect(state.mains, cc).toHaveLength(1);
    const card = state.mains[0];
    expect(card.main?.modelId, cc).toBe('own-huawei-watch-gt-7-pro');
    expect(card.auto, cc).toBe(true);
    expect(card.compares.length, cc).toBeGreaterThan(0);
    const expected = autoComparesFor(card, cc, null).map(selKey);
    // 跨国时复用已有对标的相对顺序，首次打开按当地矩阵排序。
    const actual = card.compares.map(selKey);
    expect(switched ? actual.sort() : actual, cc).toEqual(switched ? expected.sort() : expected);
    expect(mostDataColorSku(card.main!.modelId, card.main!.romram, cc), cc).toBeTruthy();
  }

  it('仅指定国家时，各启用市场均只开 GT 7 Pro 并带出该国的对标竞品', () => {
    const markets = dimRegion.filter(r => r.enabled);
    expect(markets.length).toBeGreaterThan(0);
    for (const { country_code: cc } of markets) expectOpening(freshVisit(cc), cc);
  });

  it('跨国使用当地对标，用户切换的其他产业刷新保留，重置恢复单组', () => {
    expectOpening(freshVisit('RU'), 'RU');
    for (const { country_code: cc } of dimRegion.filter(r => r.enabled)) {
      act(() => { actions.set({ countryCode: cc }); });
      expectOpening(currentState!, cc, true);
    }
    act(() => { actions.set({ countryCode: 'RU', industry: 'phone' }); });
    const before = currentState!.mains.map(c => c.main?.modelId);
    expect(currentState!.industry).toBe('phone');
    cleanup();
    window.history.replaceState(null, '', '/');
    render(<FiltersProvider><Probe /></FiltersProvider>);
    expect(currentState!.mains.map(c => c.main?.modelId)).toEqual(before);
    act(() => { actions.reset(); });
    expectOpening(currentState!, 'RU');
  });
});

describe('2026-12-07 国家产业默认呈现与兜底回落', () => {
  it('全部启用国家 × 产业：优先按国家产业默认呈现生成多系列默认卡，均在默认平台池内有价', () => {
    const enabled = dimRegion.filter((r) => r.enabled);
    expect(enabled.length).toBeGreaterThan(0);
    let checked = 0;
    let multiSeriesCount = 0;
    let unconfiguredOrFallback = 0;
    for (const region of enabled) {
      const cc = region.country_code;
      for (const industry of INDUSTRIES) {
        const ownModels = [...new Set(dimProduct
          .filter((p) => p.is_own && p.industry === industry && p.countries.includes(cc))
          .map(modelIdOf))];
        if (!ownModels.length) continue;
        const configured = dimDefaultPresentation
          .filter((d) => d.country_code === cc && d.industry === industry)
          .sort((a, b) => a.sort - b.sort);
        const configuredPricedKeys: string[] = [];
        for (const entry of configured) {
          if (!mostDataColorSku(entry.own_model_id, entry.own_romram, cc)) continue;
          const k = `${entry.own_model_id}|${norm(entry.own_romram)}`;
          if (!configuredPricedKeys.includes(k)) configuredPricedKeys.push(k);
        }

        let expectedKeys = configuredPricedKeys;
        if (expectedKeys.length === 0) {
          const preferred = region.default_own_models[industry];
          const firstPricedOf = (modelId: string): string | null =>
            ownConfigsOf(cc, industry, modelId).find((romram) => pricedInDefaultScope(cc, modelId, romram)) ?? null;
          const preferredRom = preferred ? firstPricedOf(preferred) : null;
          if (preferred && preferredRom) {
            expectedKeys = [`${preferred}|${norm(preferredRom)}`];
          } else {
            for (const modelId of ownModels) {
              const romram = firstPricedOf(modelId);
              if (romram) {
                expectedKeys = [`${modelId}|${norm(romram)}`];
                break;
              }
            }
          }
        }

        const state = freshVisit(cc, industry);
        expect(state.countryCode).toBe(cc);
        expect(state.industry).toBe(industry);
        if (expectedKeys.length === 0) {
          expect(state.mains, `${cc}/${industry} 无默认平台有价主品应维持空态`).toEqual([]);
          continue;
        }
        checked += 1;
        if (configuredPricedKeys.length > 1) multiSeriesCount += 1;
        if (configuredPricedKeys.length === 0) unconfiguredOrFallback += 1;
        expect(state.mains.map((c) => selKey(c.main!)), `${cc}/${industry} 默认主品序列`).toEqual(expectedKeys);
        for (const card of state.mains) {
          const main = card.main!;
          expect(card.auto).toBe(true);
          expect(selectionValidFor(main, cc, industry)).toBe(true);
          for (const skuId of main.skuIds) {
            expect(dimProduct.find((p) => p.sku_id === skuId)?.countries.includes(cc), `${cc}/${industry} SKU ${skuId}`).toBe(true);
          }
          const defaultPool = new Set(effectiveChannelIds(cc, null, main.modelId));
          expect(defaultPool.size, `${cc} 默认平台池`).toBeGreaterThan(0);
          const pricedInPool = pricedChannelIdsOfSelection(main, cc).filter((ch) => defaultPool.has(ch));
          expect(pricedInPool.length, `${cc}/${industry} 默认主品在默认平台池内应有价点`).toBeGreaterThan(0);
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
    expect(multiSeriesCount).toBeGreaterThan(20);
    expect(unconfiguredOrFallback).toBeGreaterThanOrEqual(0);
  }, 60_000);

  it('RU / 手机：按国家产业默认呈现展示多系列（Mate XT → Pura 80 Ultra → nova 16s Pro）与前二对比品牌', () => {
    const state = freshVisit('RU', 'phone');
    expect(state.mains.map((c) => c.main?.modelId)).toEqual([
      'own-huawei-mate-xt',
      'own-huawei-pura-80-ultra',
      'own-huawei-nova-16s-pro',
    ]);
    expect(state.mains[0].auto).toBe(true);
    expect(state.mains[0].compares.map((c) => c.modelId)).toEqual([
      'cmp-samsung-galaxy-z-fold8-ultra',
      'cmp-honor-magic-v5',
    ]);
  });

  it('MX / 手机：多系列默认主品全落在默认平台 Mercado Libre 池内；MX / PC 默认平台无价保持空态', () => {
    const phoneState = freshVisit('MX', 'phone');
    expect(phoneState.mains.map((c) => c.main?.modelId)).toEqual([
      'own-huawei-mate-x7',
      'own-huawei-pura-80-ultra',
      'own-huawei-nova-14-pro',
    ]);
    for (const card of phoneState.mains) {
      const defaultPool = new Set(effectiveChannelIds('MX', null, card.main!.modelId));
      expect([...defaultPool].every((ch) => dimChannel.find((c) => c.channel_id === ch)?.platform === 'Mercado Libre')).toBe(true);
      expect(pricedChannelIdsOfSelection(card.main!, 'MX').some((ch) => defaultPool.has(ch))).toBe(true);
    }

    const pcState = freshVisit('MX', 'pc');
    expect(pcState.mains).toEqual([]);
  });

  it('向后兼容兜底：数据包缺少或未配国家产业默认呈现时，仍回落到 region.default_own_models / 首个默认平台有价我司型号', () => {
    const savedDefaults = structuredClone(dimDefaultPresentation);
    const basePack = builtinPack();
    try {
      applyDataPack({ ...basePack, dims: { ...basePack.dims, defaultPresentation: [] } });
      const dePhone = freshVisit('DE', 'phone');
      expect(dePhone.mains).toHaveLength(1);
      const regionDe = dimRegion.find((r) => r.country_code === 'DE')!;
      const preferredDe = regionDe.default_own_models.phone;
      const dePreferredPriced = preferredDe
        ? ownConfigsOf('DE', 'phone', preferredDe).some((romram) => pricedInDefaultScope('DE', preferredDe, romram))
        : false;
      if (preferredDe && dePreferredPriced) {
        expect(dePhone.mains[0].main?.modelId).toBe(preferredDe);
      } else {
        expect(pricedInDefaultScope('DE', dePhone.mains[0].main!.modelId, dePhone.mains[0].main!.romram)).toBe(true);
      }
    } finally {
      applyDataPack({ ...basePack, dims: { ...basePack.dims, defaultPresentation: savedDefaults } });
    }
  });
});
