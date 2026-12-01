// 销量表 → 已解析销量事实（2026-12-01 数据重构：销量行打包时已对好型号与配置，这里只做通用归一）
import { describe, expect, it } from 'vitest';
import type { DimProduct, DimRegion, SalesSourceRow } from '../types';
import { effectiveCat3Of, effectiveCatsOf, normalizeCountryCode, normalizePeriodId, normalizeSalesRows } from '../salesIngest';

const regions = [{ country_code: 'SA' }, { country_code: 'DE' }] as DimRegion[];
const products = [
  { model_id: 'own-huawei-pura-80', cat1: '12+256GB', cat2: '', cat3: '' },
  { model_id: 'cmp-samsung-galaxy-tab-s10', cat1: '8+256GB', cat2: '柔光屏', cat3: null },
] as unknown as DimProduct[];
const row = (over: Partial<SalesSourceRow> = {}): SalesSourceRow => ({
  country: 'SA', product: '', modelId: 'own-huawei-pura-80', category1: '12+256GB', category2: '', category3: '', periodId: '202648', qty: 10, psiType: 'simulated', ...over,
});

describe('normalizePeriodId', () => {
  it('YYYY0WW / YYYYWW → YYYYWW；周号越界或格式错 = null', () => {
    expect(normalizePeriodId('2026048')).toBe('202648');
    expect(normalizePeriodId('202648')).toBe('202648');
    expect(normalizePeriodId(202605)).toBe('202605');
    expect(normalizePeriodId('2026154')).toBeNull();
    expect(normalizePeriodId('202660')).toBeNull();
    expect(normalizePeriodId('2026W48')).toBeNull();
    expect(normalizePeriodId(null)).toBeNull();
  });
});

describe('normalizeCountryCode', () => {
  it('国家码大小写不敏感；不在 dim_region = null（不按国名猜）', () => {
    expect(normalizeCountryCode('sa', regions)).toBe('SA');
    expect(normalizeCountryCode('沙特', regions)).toBeNull();
    expect(normalizeCountryCode('', regions)).toBeNull();
  });
});

describe('effectiveCatsOf / effectiveCat3Of', () => {
  it('= dim_product.cat1..cat3 原值，空 = 空串', () => {
    expect(effectiveCatsOf(products[1])).toEqual({ cat1: '8+256GB', cat2: '柔光屏' });
    expect(effectiveCat3Of(products[1])).toBe('');
  });
});

describe('normalizeSalesRows', () => {
  it('同键求和、来源不同记 mixed、排序确定', () => {
    const { facts, unmatched, skipped } = normalizeSalesRows([
      row({ qty: 10 }),
      row({ qty: 5, psiType: 'PSI' }),
      row({ country: 'DE', qty: 3 }),
      row({ modelId: 'cmp-samsung-galaxy-tab-s10', category1: '8+256GB', category2: '柔光屏', qty: 7, periodId: '2026047' }),
    ], { regions, products });
    expect(unmatched).toBe(0);
    expect(skipped).toBe(0);
    expect(facts).toEqual([
      { week_id: '202647', country_code: 'SA', model_id: 'cmp-samsung-galaxy-tab-s10', cat1: '8+256GB', cat2: '柔光屏', qty: 7, psiType: 'simulated' },
      { week_id: '202648', country_code: 'DE', model_id: 'own-huawei-pura-80', cat1: '12+256GB', cat2: '', qty: 3, psiType: 'simulated' },
      { week_id: '202648', country_code: 'SA', model_id: 'own-huawei-pura-80', cat1: '12+256GB', cat2: '', qty: 15, psiType: 'mixed' },
    ]);
  });

  it('型号不在维表 / 没带 modelId / 国家不认识 → unmatched；销量非正或周非法 → skipped', () => {
    const { facts, unmatched, skipped } = normalizeSalesRows([
      row({ modelId: 'own-huawei-ghost' }),
      row({ modelId: null }),
      row({ country: 'XX' }),
      row({ qty: 0 }),
      row({ periodId: 'bad' }),
    ], { regions, products });
    expect(facts).toEqual([]);
    expect(unmatched).toBe(3);
    expect(skipped).toBe(2);
  });

  it('空维表：全部 unmatched', () => {
    expect(normalizeSalesRows([row()], { regions, products: [] })).toEqual({ facts: [], unmatched: 1, skipped: 0 });
  });
});
