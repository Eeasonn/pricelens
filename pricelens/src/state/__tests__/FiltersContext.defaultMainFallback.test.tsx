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
import { selectionValidFor, selKey } from '../mainSelection';
import { dimChannel, dimProduct, dimRegion, factPriceMonthly } from '../../data';
import { effectiveChannelIds, lowestPriceColorSku, pricedChannelIdsOfSelection } from '../../dataModel/aggregate';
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

function Probe(): ReactNode {
  const { state } = useFilters();
  currentState = state;
  return null;
}

/** 全新存储首访某口径（地址栏只带国家 / 产业）：等价于新用户或清过存储的浏览器第一次进入 */
function freshVisit(countryCode: string, industry: Industry): FiltersState {
  // 先空 act 冲刷上一轮 provider 挂起的 passive effect（持久化 / 地址栏写入），再清
  // 四条全局通道（sessionStorage / localStorage / 地址栏）——否则上一轮终态会被读回
  act(() => {});
  cleanup();
  currentState = null;
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, '', `/?c=${countryCode}&i=${industry}`);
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

/** 该型号 × 配置在该国默认口径下有没有价点：周度国家 = 默认平台池内有价（最低价颜色取得到）；
 *  ZA（锁月国家）= 月度事实里有已发布（PASS）且有价的行 */
function pricedInDefaultScope(countryCode: string, modelId: string, romram: string): boolean {
  if (countryCode !== 'ZA') return lowestPriceColorSku(modelId, romram, countryCode) != null;
  return dimProduct.some((p) => p.model_id === modelId && p.countries.includes(countryCode) && norm(p.romram) === norm(romram)
    && factPriceMonthly.some((row) => row.sku_id === p.sku_id && row.review_status === 'PASS' && row.price_local != null));
}

describe('2026-11-29 审计修复 P1-8 · 首选型号在默认平台池内无价时回落到首个有价的我司型号', () => {
  it('全部启用国家 × 产业：只要默认口径下有有价的我司型号 × 配置，首访就有默认卡，且主品有价点', () => {
    const enabled = dimRegion.filter((r) => r.enabled);
    expect(enabled.length).toBeGreaterThan(0);
    let checked = 0;
    let fellBack = 0;
    for (const region of enabled) {
      const cc = region.country_code;
      for (const industry of INDUSTRIES) {
        const ownModels = [...new Set(dimProduct
          .filter((p) => p.is_own && p.industry === industry && p.countries.includes(cc))
          .map(modelIdOf))];
        if (!ownModels.length) continue;
        // 期望值独立推算：首选型号的首个有价配置；首选型号一个有价配置都没有 →
        // 维表序首个有价配置的我司型号
        const preferred = region.default_own_models[industry];
        let expected: string | null = null;
        const firstPricedOf = (modelId: string): string | null =>
          ownConfigsOf(cc, industry, modelId).find((romram) => pricedInDefaultScope(cc, modelId, romram)) ?? null;
        const preferredRom = preferred ? firstPricedOf(preferred) : null;
        if (preferred && preferredRom) {
          expected = `${preferred}|${norm(preferredRom)}`;
        } else {
          for (const modelId of ownModels) {
            const romram = firstPricedOf(modelId);
            if (romram) {
              expected = `${modelId}|${norm(romram)}`;
              break;
            }
          }
        }

        const state = freshVisit(cc, industry);
        expect(state.countryCode).toBe(cc);
        expect(state.industry).toBe(industry);
        if (!expected) continue; // 该国该口径默认口径下没有任何有价的我司产品：维持空态（产品口径问题）
        checked += 1;
        if (!preferred || !preferredRom) fellBack += 1;
        expect(state.mains.length, `${cc}/${industry}`).toBeGreaterThan(0);
        const main = state.mains[0].main!;
        expect(selKey(main), `${cc}/${industry} 的默认主品`).toBe(expected);
        expect(state.mains[0].auto).toBe(true);
        // 默认主品的维表行必须属于该国（任何国家的默认卡都不得落在未在该国在架的颜色行上）
        for (const skuId of main.skuIds) {
          expect(dimProduct.find((p) => p.sku_id === skuId)?.countries.includes(cc), `${cc}/${industry} 默认主品 SKU ${skuId} 应在该国维表行内`).toBe(true);
        }
        // 主品在默认口径下有价点：周度国家 = 有真实价格事实的渠道与默认平台池有交集
        if (cc !== 'ZA') {
          const defaultPool = new Set(effectiveChannelIds(cc, null, main.modelId));
          expect(defaultPool.size, `${cc} 默认平台池`).toBeGreaterThan(0);
          const pricedInPool = pricedChannelIdsOfSelection(main, cc).filter((ch) => defaultPool.has(ch));
          expect(pricedInPool.length, `${cc}/${industry} 默认主品在默认平台池内应有价点`).toBeGreaterThan(0);
        } else {
          expect(selectionValidFor(main, 'ZA', industry)).toBe(true);
        }
      }
    }
    // 自检：这条用例确实覆盖到了「首选型号无价、靠回落才有默认卡」的口径，而不是空转
    expect(checked).toBeGreaterThan(50);
    expect(fellBack).toBeGreaterThan(0);
  }, 60_000);

  it('MX / 手机：首选 Pura 90s Pro Max 在默认平台 Mercado Libre 下无价 → 默认主品 = Mate 80 Pro 16+512 GB', () => {
    const region = dimRegion.find((r) => r.country_code === 'MX')!;
    expect(region.default_own_models.phone).toBe('own-huawei-pura-90s-pro-max');
    // 数据事实：首选型号在 MX 维表里有行，但默认平台池内没有任何有价配置
    expect(ownConfigsOf('MX', 'phone', 'own-huawei-pura-90s-pro-max').length).toBeGreaterThan(0);
    expect(ownConfigsOf('MX', 'phone', 'own-huawei-pura-90s-pro-max').some((romram) => pricedInDefaultScope('MX', 'own-huawei-pura-90s-pro-max', romram))).toBe(false);

    const state = freshVisit('MX', 'phone');
    expect(state.mains).toHaveLength(1);
    expect(state.mains[0].main).toEqual({
      modelId: 'own-huawei-mate-80-pro',
      romram: '16+512 GB',
      skuIds: ['own-huawei-mate-80-pro__16-512gb__black'],
    });
    // 回落不放宽口径：默认主品仍取默认平台（Mercado Libre）池内的价，不回落全渠道
    const defaultPool = new Set(effectiveChannelIds('MX', null, 'own-huawei-mate-80-pro'));
    expect([...defaultPool].every((ch) => dimChannel.find((c) => c.channel_id === ch)?.platform === 'Mercado Libre')).toBe(true);
    expect(pricedChannelIdsOfSelection(state.mains[0].main!, 'MX').some((ch) => defaultPool.has(ch))).toBe(true);
  });

  it('TR / 穿戴：首选 Watch Ultimate 2 在默认平台 Hepsiburada 下无价 → 默认主品 = Band 10', () => {
    const region = dimRegion.find((r) => r.country_code === 'TR')!;
    expect(region.default_own_models.wearable).toBe('own-huawei-watch-ultimate-2');
    expect(ownConfigsOf('TR', 'wearable', 'own-huawei-watch-ultimate-2').some((romram) => pricedInDefaultScope('TR', 'own-huawei-watch-ultimate-2', romram))).toBe(false);

    const state = freshVisit('TR', 'wearable');
    expect(state.mains).toHaveLength(1);
    expect(state.mains[0].main?.modelId).toBe('own-huawei-band-10');
    expect(state.mains[0].main?.romram).toBe('—');
    expect(selectionValidFor(state.mains[0].main!, 'TR', 'wearable')).toBe(true);
  });

  it('TR / 手机：默认平台 Hepsiburada 下 4 款我司手机全无价 → 仍是空态（不自行回落全渠道）', () => {
    const ownModels = [...new Set(dimProduct.filter((p) => p.is_own && p.industry === 'phone' && p.countries.includes('TR')).map(modelIdOf))];
    expect(ownModels.length).toBeGreaterThan(0);
    expect(ownModels.every((modelId) => !ownConfigsOf('TR', 'phone', modelId).some((romram) => pricedInDefaultScope('TR', modelId, romram)))).toBe(true);

    const state = freshVisit('TR', 'phone');
    expect(state.mains).toHaveLength(0);
  });

  it('首选型号仍优先：RU / 手机默认主品不变（Pura 90s Pro Max，不因维表序靠前的其它有价型号而改变）', () => {
    const state = freshVisit('RU', 'phone');
    expect(state.mains[0].main?.modelId).toBe('own-huawei-pura-90s-pro-max');
  });
});
