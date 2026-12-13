// ============================================================
// 2026-12-04 审计修复 E-07 回归：代表 SKU 全站只有一个规则
// 2026-12-10 扁平化后正式数据不再把次级配置放进 color（全部 color === '—'，每配置 1:1 唯一 SKU），
// 本测试用受控合成双色数据继续锁死「两套旧规则分叉时全站统一取有价周数最多」的算法契约，
// 同时断言正式数据中所有 SKU 均已扁平化（无次级 color 分叉）。
// ============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { dimProduct, factPriceWeekly } from '../../data';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import type { DimProduct, FactPriceWeekly, Industry } from '../types';
import {
  buildOverviewMatrix,
  effectiveChannelIds,
  lowestPriceColorSku,
  mostDataColorSku,
  representativeColorSku,
} from '../aggregate';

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

function injectDivergentFixture(): { modelId: string; romram: string; cc: string; industry: Industry; most: string; low: string } {
  const base = ORIG_PRODUCTS.find((p) => p.industry === 'phone' && p.countries.includes('RU'))!;
  const cc = 'RU';
  const ch = effectiveChannelIds(cc, null, base.model_id)[0];
  const modelId = 'syn-e07-model';
  const romram = '12+256GB';
  const skuMost = `${modelId}__12-256gb__a`;
  const skuLow = `${modelId}__12-256gb__b`;
  const mkProd = (skuId: string, color: string): DimProduct => ({
    ...base,
    sku_id: skuId,
    model_id: modelId,
    model_name: 'Syn E07',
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
  dimProduct.push(mkProd(skuMost, 'VerA'), mkProd(skuLow, 'VerB'));
  factPriceWeekly.push(
    mkFact(skuMost, '202646', 900),
    mkFact(skuMost, '202647', 900),
    mkFact(skuMost, '202648', 900),
    mkFact(skuLow, '202648', 700),
  );
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
  return { modelId, romram, cc, industry: 'phone', most: skuMost, low: skuLow };
}

afterEach(restoreData);

describe('E-07 代表 SKU 全站只有一个规则', () => {
  it('正式维表已将次级配置扁平化进 romram，不再存在 color !== "—"', () => {
    expect(ORIG_PRODUCTS.every((p) => p.color === '—')).toBe(true);
  });

  it('representativeColorSku = 有价周数最多的颜色；两套旧规则分叉时取「有价周数最多」', () => {
    const found = injectDivergentFixture();
    expect(mostDataColorSku(found.modelId, found.romram, found.cc)).toBe(found.most);
    expect(lowestPriceColorSku(found.modelId, found.romram, found.cc)).toBe(found.low);
    expect(representativeColorSku(found.modelId, found.romram, found.cc)).toBe(found.most);
  });

  it('总览矩阵该配置行的代表色与默认卡 / 链接同源（不再另取最新周最低价）', () => {
    const found = injectDivergentFixture();
    const bands = buildOverviewMatrix('usd', undefined, null, { countryCode: found.cc, industry: found.industry });
    const model = bands.flatMap((b) => b.models).find((m) => m.modelId === found.modelId);
    expect(model, '总览矩阵里应有这个型号').toBeTruthy();
    const row = model!.rows.find((r) => norm(r.romram) === norm(found.romram));
    expect(row, '总览矩阵里应有这个配置行').toBeTruthy();
    expect(row!.skuId).toBe(found.most);
    expect(row!.skuId).not.toBe(found.low);
  });
});
