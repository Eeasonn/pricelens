import { describe, expect, it } from 'vitest';
import { productConfig, rowConfig } from '../productConfig';
import { normalizeSalesRows, salesRowMatchesProduct } from '../salesIngest';
import type { DimProduct, DimRegion, SalesSourceRow } from '../types';

describe('五列结构化配置', () => {
  it('保留中间空列，CPU / GPU 自带分隔符也不挤占颜色位置', () => {
    const pc = { cat1: '16+512GB', cat2: 'Intel / RTX', cat3: '', romram: '16+512GB / Intel / RTX / Blue' };
    expect(productConfig(pc)).toEqual(['16+512GB', 'Intel / RTX', '', '', 'Blue']);
    expect(productConfig({ ...pc, cat5: '' })[4]).toBe('');
    expect(productConfig({ ...pc, cat5: 'Green' })[4]).toBe('Green');
    expect(productConfig({ cat3: '', romram: 'Gold', industry: 'audio' })).toEqual(['', '', '', '', 'Gold']);
    expect(rowConfig({ 主配置3: ' 柔光屏 ', 主配置5: 'Gold' }, '主')).toEqual(['', '', '柔光屏', '', 'Gold']);
  });

  it('销量汇总与独立跟踪的特殊颜色不互相分摊，新旧数据包一致', () => {
    const p = { model_id: 'm', industry: 'phone', cat1: '256GB', cat2: '5G', cat3: '', romram: '256GB / 5G / Gold' } as DimProduct;
    const standard = { ...p, cat5: '' };
    const row = { country: 'SA', product: 'X', modelId: 'm', category1: '256GB', category2: '5G', category3: '', periodId: '202648', qty: 8 } as SalesSourceRow;
    const result = normalizeSalesRows([row, { ...row, category5: 'Gold', qty: 3 }, { ...row, category5: 'Gold', qty: 2 }], {
      regions: [{ country_code: 'SA' } as DimRegion], products: [p, standard],
    });
    expect(result.configUnmatched).toBe(0);
    expect(result.facts.map((f) => [f.cat5 ?? '', f.qty])).toEqual([['', 8], ['Gold', 5]]);
    for (const sku of [p, { ...p, cat5: 'Gold' }]) {
      expect(result.facts.filter((f) => salesRowMatchesProduct(f, sku)).map((f) => f.qty)).toEqual([5]);
    }
    expect(result.facts.filter((f) => salesRowMatchesProduct(f, standard)).map((f) => f.qty)).toEqual([8]);
  });
});
