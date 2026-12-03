// 对比品牌顺序（2026-12-01）：前端不再写死任何品牌名——顺序全部来自「对比品牌配置」表（dims.brandOrder）。
import { afterEach, describe, expect, it } from 'vitest';
import { dimBrandOrder } from '../../data';
import type { DimBrandOrder } from '../types';
import { brandOrderFor, brandRankOf, brandOrderScopeOf, sortBrandsByOrder } from '../brandOrder';

const snapshot = (): DimBrandOrder[] => dimBrandOrder.map((r) => ({ ...r, brands: [...r.brands] }));
let restore: DimBrandOrder[] = [];
afterEach(() => {
  dimBrandOrder.splice(0, dimBrandOrder.length, ...restore);
});

describe('brandOrderFor：最具体的规则生效', () => {
  it('内置包里既有全局初值，也有分国家×产业规则（未配置国家回落全局）', () => {
    restore = snapshot();
    expect(brandOrderFor(undefined, undefined)).toEqual(['APPLE', 'SAMSUNG', 'HONOR', 'XIAOMI']);
    expect(brandOrderFor('ZZ', 'phone')).toEqual(['APPLE', 'SAMSUNG', 'HONOR', 'XIAOMI']);
    const saPhone = brandOrderFor('SA', 'phone');
    expect(saPhone.length).toBeGreaterThanOrEqual(3);
    expect(saPhone).toContain('SAMSUNG');
    expect(saPhone).toContain('APPLE');
  });

  it('国家+产业 → 国家 → 产业 → 全部，逐级回落', () => {
    restore = snapshot();
    dimBrandOrder.splice(0, dimBrandOrder.length,
      { country_code: null, industry: null, brands: ['G'] },
      { country_code: 'SA', industry: null, brands: ['SA-ALL'] },
      { country_code: null, industry: 'phone', brands: ['PHONE-ALL'] },
      { country_code: 'SA', industry: 'phone', brands: ['SA-PHONE'] },
      { country_code: 'DE', industry: 'tablet', brands: ['DE-TABLET'] });
    expect(brandOrderFor('SA', 'phone')).toEqual(['SA-PHONE']);
    expect(brandOrderFor('SA', 'tablet')).toEqual(['SA-ALL']);
    expect(brandOrderFor('DE', 'phone')).toEqual(['PHONE-ALL']);
    expect(brandOrderFor('DE', 'tablet')).toEqual(['DE-TABLET']);
    expect(brandOrderFor('FR', 'audio')).toEqual(['G']);
    expect(brandOrderFor(null, null)).toEqual(['G']);
  });

  it('没有任何配置 = 空数组（调用方按字母序），不会冒出写死的品牌', () => {
    restore = snapshot();
    dimBrandOrder.splice(0, dimBrandOrder.length);
    expect(brandOrderFor('SA', 'phone')).toEqual([]);
    expect(sortBrandsByOrder(['XIAOMI', 'APPLE', 'HONOR'], (x) => x, brandOrderFor('SA', 'phone'))).toEqual(['APPLE', 'HONOR', 'XIAOMI']);
  });
});

describe('brandRankOf / sortBrandsByOrder / brandOrderScopeOf', () => {
  it('表内按下标、表外排在后面', () => {
    const rank = brandRankOf(['HONOR', 'APPLE']);
    expect(rank('HONOR')).toBe(0);
    expect(rank('APPLE')).toBe(1);
    expect(rank('SAMSUNG')).toBe(2);
    expect(rank('XIAOMI')).toBe(2);
  });

  it('排序 = 配置顺序优先，其余按字母序殿后', () => {
    const sorted = sortBrandsByOrder(['XIAOMI', 'SAMSUNG', 'APPLE', 'HONOR', 'GARMIN', 'AMAZFIT'], (x) => x, ['HONOR', 'APPLE']);
    expect(sorted).toEqual(['HONOR', 'APPLE', 'AMAZFIT', 'GARMIN', 'SAMSUNG', 'XIAOMI']);
  });

  it('适用范围文字', () => {
    expect(brandOrderScopeOf({ country_code: 'SA', industry: 'phone' })).toBe('SA · phone');
    expect(brandOrderScopeOf({ country_code: 'SA', industry: null })).toBe('SA · 全部产业');
    expect(brandOrderScopeOf({ country_code: null, industry: 'tablet' })).toBe('全部国家 · tablet');
    expect(brandOrderScopeOf({ country_code: null, industry: null }, (i) => (i === 'tablet' ? '平板' : i))).toBe('全部国家 · 全部产业');
    expect(brandOrderScopeOf({ country_code: null, industry: 'tablet' }, (i) => (i === 'tablet' ? '平板' : i))).toBe('全部国家 · 平板');
  });
});
