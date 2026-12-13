// ============================================================
// 次级配置默认版本（2026-12-01 Eason 定规则）：
// 2026-12-10 起穿戴材质与平板网络制式已全部扁平化拼入最后一层配置（romram），
// 正式数据中所有行 color === '—'、selectableColors 为空；
// 本测试通过受控合成多版本数据继续锁定 mostDataColorSku / defaultColorSkuIds 的算法契约。
// ============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { effectiveChannelIds, mostDataColorSku } from '../aggregate';
import { dimProduct, factPriceWeekly } from '../../data';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import { buildProductTree, defaultColorSkuIds, type RomramNode } from '../../components/ProductCascader/tree';
import { getCurrentCountry } from '../../state/currentScope';
import type { DimProduct, FactPriceWeekly } from '../types';

const norm = (s: string): string => s.replace(/\s+/g, '');
const ORIG_PRODUCTS = dimProduct.slice();
const ORIG_FACTS = factPriceWeekly.slice();

function restoreData(): void {
  dimProduct.length = 0;
  for (let i = 0; i < ORIG_PRODUCTS.length; i += 1) dimProduct.push(ORIG_PRODUCTS[i]);
  factPriceWeekly.length = 0;
  for (let i = 0; i < ORIG_FACTS.length; i += 1) factPriceWeekly.push(ORIG_FACTS[i]);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
}

function weeksBySku(countryCode: string, modelId: string, romram: string): Map<string, number> {
  const skus = dimProduct.filter((p) => p.sku_id.startsWith(modelId + '__') && norm(p.romram) === norm(romram)).map((p) => p.sku_id);
  const channels = new Set(effectiveChannelIds(countryCode, null, modelId));
  const weeks = new Map<string, Set<string>>();
  for (const row of factPriceWeekly) {
    if (row.country_code !== countryCode || row.price_usd == null || !channels.has(row.channel_id)) continue;
    if (!skus.includes(row.sku_id)) continue;
    let set = weeks.get(row.sku_id);
    if (!set) weeks.set(row.sku_id, (set = new Set()));
    set.add(row.week_id);
  }
  return new Map(skus.map((sku) => [sku, weeks.get(sku)?.size ?? 0]));
}

function injectSplitFixture(): { countryCode: string; modelId: string; romram: string; skuA: string; skuB: string } {
  const cc = getCurrentCountry();
  const base = ORIG_PRODUCTS.find((p) => p.industry === 'wearable' && p.countries.includes(cc))!;
  const ch = effectiveChannelIds(cc, null, base.model_id)[0];
  const modelId = 'syn-mostdata-watch';
  const romram = '42mm';
  const skuA = `${modelId}__42mm__a`;
  const skuB = `${modelId}__42mm__b`;
  const mkProd = (skuId: string, color: string): DimProduct => ({
    ...base,
    sku_id: skuId,
    model_id: modelId,
    model_name: 'Syn Watch',
    romram,
    color,
    countries: [cc],
  });
  const mkFact = (skuId: string, weekId: string, priceUsd: number): FactPriceWeekly => ({
    country_code: cc,
    sku_id: skuId,
    week_id: weekId,
    channel_id: ch,
    seller: 'Test',
    rrp_local: priceUsd * 80,
    price_local: priceUsd * 80,
    fx: 80,
    rrp_usd: priceUsd,
    price_usd: priceUsd,
    discount_display: null,
    discount_actual: null,
    bundle: false,
    installment: null,
    promo_text: null,
    url: '',
    screenshot: '',
    crawled_at: '',
    crawl_status: 'ok',
  });
  dimProduct.push(mkProd(skuA, 'VerA'), mkProd(skuB, 'VerB'));
  factPriceWeekly.push(
    mkFact(skuA, '202646', 400),
    mkFact(skuA, '202647', 400),
    mkFact(skuA, '202648', 400),
    mkFact(skuB, '202648', 350),
  );
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
  return { countryCode: cc, modelId, romram, skuA, skuB };
}

afterEach(restoreData);

describe('mostDataColorSku（次级配置默认 = 有价周数最多的版本）', () => {
  it('正式数据扁平化契约：所有产品不再出独立次级配置，selectableColors 为空', () => {
    const cc = getCurrentCountry();
    const nodes: RomramNode[] = [];
    for (const brand of buildProductTree(undefined, cc)) {
      for (const series of brand.series) for (const model of series.models) for (const node of model.romrams) nodes.push(node);
    }
    expect(nodes.length).toBeGreaterThan(0);
    expect(nodes.every((n) => n.selectableColors.length === 0)).toBe(true);
  });

  it('合成多版本：两个版本有价周数不同时，默认取周数多的那个（不是最低价的那个也可以）', () => {
    const { countryCode, modelId, romram, skuA } = injectSplitFixture();
    const weeks = weeksBySku(countryCode, modelId, romram);
    const maxWeeks = Math.max(...weeks.values());
    const picked = mostDataColorSku(modelId, romram, countryCode);
    expect(picked).toBe(skuA);
    expect(weeks.get(picked!)).toBe(maxWeeks);
  });

  it('默认平台池内全无价 → null（与 lowestPriceColorSku 同语义：调用方据此判定该配置在此国无价）', () => {
    let found: { countryCode: string; modelId: string; romram: string } | null = null;
    for (const p of dimProduct) {
      for (const cc of p.countries) {
        if ([...weeksBySku(cc, p.model_id, p.romram).values()].every((n) => n === 0)) {
          found = { countryCode: cc, modelId: p.model_id, romram: p.romram };
          break;
        }
      }
      if (found) break;
    }
    if (!found) return;
    expect(mostDataColorSku(found.modelId, found.romram, found.countryCode)).toBeNull();
  });

  it('defaultColorSkuIds（药丸默认版本）与 mostDataColorSku 同口径', () => {
    const { countryCode, modelId, romram } = injectSplitFixture();
    const nodes: RomramNode[] = [];
    for (const brand of buildProductTree('wearable', countryCode)) {
      for (const series of brand.series) for (const model of series.models) for (const node of model.romrams) nodes.push(node);
    }
    const target = nodes.find((n) => n.modelId === modelId && n.romram === romram);
    expect(target).toBeDefined();
    expect(target!.selectableColors.length).toBe(2);
    expect(defaultColorSkuIds(target!)[0]).toBe(mostDataColorSku(modelId, romram, countryCode));
  });
});
