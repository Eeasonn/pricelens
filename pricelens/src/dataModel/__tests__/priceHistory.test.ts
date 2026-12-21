import { describe, expect, it } from 'vitest';
import { dimProduct, factPriceWeekly } from '../../data';
import { buildSeries, factRows } from '../aggregate';
import { withPriceHistory, type FactIndex } from '../priceHistory';
import type { DimProduct, FactPriceWeekly } from '../types';

const product = (name: string) => dimProduct.find((p) =>
  p.model_name === name && p.brand === 'HUAWEI' && p.cat1 === '16+1TB')!;
const old = product('Mate XT');
const next = product('Mate XT | ULTIMATE DESIGN');
const dns = (sku: string, week: string) => factRows('RU', sku, week).find((r) => r.channel_id === 'RU:dns')!;
const left = dns(old.sku_id, '202650');
const right = dns(next.sku_id, '202651');

function index(rows: FactPriceWeekly[]) {
  const idx: FactIndex = new Map();
  for (const row of rows) {
    if (!idx.has(row.country_code)) idx.set(row.country_code, new Map());
    const bySku = idx.get(row.country_code)!;
    if (!bySku.has(row.sku_id)) bySku.set(row.sku_id, new Map());
    const byWeek = bySku.get(row.sku_id)!;
    byWeek.set(row.week_id, [...(byWeek.get(row.week_id) ?? []), row]);
  }
  return idx;
}

describe('跨周名称变更只影响同一商品页的走势读取', () => {
  it('沿用新旧两种选择均可看到原报价与真实候选 SKU，精确查询不新增记录', () => {
    expect(left?.price_local).toBe(194999);
    expect(right?.url).toBe(left.url);
    for (const p of [old, next]) {
      const [series] = buildSeries({
        scope: { countryCode: 'RU', industry: 'phone' },
        groups: [{ modelId: p.model_id, romram: p.romram, skuIds: [p.sku_id], isOwn: true,
          platform: { platforms: ['DNS'], shopIds: [] } }],
        granularity: 'week', startBucket: '202650', endBucket: '202651', currency: 'local', agg: 'avg',
      });
      expect(series.points.map((point) => point.price)).toEqual([194999, 194999]);
      expect(series.points.map((point) => point.candSkuId)).toEqual([old.sku_id, next.sku_id]);
      expect(series.points.map((point) => point.url)).toEqual([left.url, right.url]);
    }
    expect(dns(old.sku_id, '202651')).toBeUndefined();
    expect(dns(next.sku_id, '202650')).toBeUndefined();
  });

  it('逐渠道保持原始报价对象，不改输入索引，不跨国家或改写已有报价', () => {
    const other = { ...right, channel_id: 'RU:other', sku_id: old.sku_id };
    const before = index([left, right, other]);
    const after = withPriceHistory(before, [old, next]);
    expect(after.get('RU')!.get(old.sku_id)!.get('202651')).toEqual([other, right]);
    expect(after.get('RU')!.get(next.sku_id)!.get('202650')![0]).toBe(left);
    expect(before.get('RU')!.get(old.sku_id)!.get('202651')).toEqual([other]);
    expect(before.get('RU')!.get(next.sku_id)!.has('202650')).toBe(false);
    const coexist = index([left, right, { ...right, sku_id: old.sku_id, price_local: 188888 }]);
    expect(withPriceHistory(coexist, [old, next])).toEqual(coexist);
  });

  it('配置、代际、品牌、卖家、地址、周次或候选数量有歧义就分开', () => {
    const exact = index([left, right]);
    const variants: Partial<DimProduct>[] = [
      { cat1: '12+256GB' }, { cat2: '5G' }, { cat3: '柔光版' }, { cat4: 'A' },
      { cat5: '金色' }, { cat5: undefined }, { model_name: 'Mate XTs | ULTIMATE DESIGN' }, { brand: 'OTHER' },
    ];
    for (const change of variants) {
      expect(withPriceHistory(exact, [old, { ...next, ...change }])).toEqual(exact);
    }
    expect(withPriceHistory(exact, [old, next, { ...next, sku_id: 'duplicate' }])).toEqual(exact);
    const offers: Partial<FactPriceWeekly>[] = [
      { country_code: 'SA' }, { channel_id: 'RU:other' }, { week_id: '202652' },
      { url: right.url + '?sku=other' }, { seller: 'other' }, { bundle: !right.bundle },
      { cand_color: 'other' }, { cand_store: 'other' },
    ];
    for (const change of offers) {
      const rows = index([left, { ...right, ...change }]);
      expect(withPriceHistory(rows, [old, next])).toEqual(rows);
    }
    const duplicate = index([left, right, right]);
    expect(withPriceHistory(duplicate, [old, next])).toEqual(duplicate);
  });

  it('每个显示在旧选择下的 W51 报价都能回到原始候选和同网址的上周报价', () => {
    const raw = index(factPriceWeekly);
    const projected = withPriceHistory(raw, dimProduct);
    const extra = [];
    for (const [cc, bySku] of projected) {
      for (const [sku, weeks] of bySku) {
        for (const row of weeks.get('202651') ?? []) {
          if (sku === row.sku_id) continue;
          expect(raw.get(cc)!.get(row.sku_id)!.get('202651')).toContain(row);
          const prior = raw.get(cc)!.get(sku)!.get('202650')!.filter((v) => v.channel_id === row.channel_id);
          expect(prior).toHaveLength(1);
          expect(prior[0].url).toEqual(row.url);
          extra.push(row);
        }
      }
    }
    expect(new Set(extra).size).toBe(extra.length);
    // 罗马尼亚的两个 S10 FE 名称当周各有报价，不能以不同网址的价格相互覆盖。
    expect(extra.some((r) => r.country_code === 'RO')).toBe(false);
    expect(extra).toHaveLength(19);
  });
});
