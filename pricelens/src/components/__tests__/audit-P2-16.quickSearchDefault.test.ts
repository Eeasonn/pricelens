// ============================================================
// 2026-11-29 审计修复 P2-16：页头快搜选品的「默认配置 / 颜色」口径与选品树不一致；
// productHits 的默认 = romram.localeCompare 再 skuId.localeCompare 的第一项（字符串序首个
// 配置 + 字母序首个颜色）；选品树的默认 = compareRomram 容量序首个配置 + 最低价颜色
// （defaultColorSkuIds → lowestPriceColorSku）。同一条「默认」在两个入口指向不同配置和颜色，
// 价格线不同（子 Agent B 在 RU 手机 109 款上测得：默认颜色不一致 5 款、默认配置不一致
// 23 款，如 Pura 90s Pro 快搜默认黑色 / 选品树默认橙色；14T Pro 快搜 12+1 TB / 树首个 12+512GB）。
// 快搜的可用性判断也只看 countries，没走 productHasDataInCountry（命中树里没有的款）。
// ============================================================
import { describe, expect, it } from 'vitest';
import { dimProduct } from '../../data';
import { compareRomram, productHasDataInCountry } from '../ProductCascader/tree';
import { productHits, selectionOf } from '../PriceTrendSearch';
import { lowestPriceColorSku } from '../../dataModel/aggregate';

const compareDefault = (countryCode: string, industry: string): void => {
  const hits = productHits('', countryCode, industry);
  let checked = 0;
  for (const hit of hits) {
    // 选品树自己的比较器：期望值与树完全同源，不在测试里另写一套排序
    const cfgs = [...hit.configOptions].sort((a, b) => compareRomram(a.romram, b.romram));
    const def = cfgs[0];
    const sku = lowestPriceColorSku(hit.modelId, def.romram) ?? def.skuId;
    expect(hit.romram, `${hit.modelName} 默认配置`).toBe(def.romram);
    expect(hit.skuId, `${hit.modelName} 默认颜色`).toBe(sku);
    checked += 1;
  }
  expect(checked).toBeGreaterThan(0);
};

describe('P2-16 · 快搜默认口径与选品树一致', () => {
  it('RU 手机：每个命中的默认配置 = 容量序首个配置，默认颜色 = 最低价颜色', () => {
    compareDefault('RU', 'phone');
  });

  it('只出该国有价格数据的产品（与选品树同一判定）', () => {
    const hits = productHits('', 'ZA', 'phone');
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) {
      const rows = dimProduct.filter((p) => p.model_id === hit.modelId);
      expect(rows.some((p) => productHasDataInCountry(p, 'ZA'))).toBe(true);
    }
  });

  it('selectionOf 取到的 SKU 就是快搜条目显示的那个', () => {
    const hit = productHits('pura 90s pro', 'RU', 'phone')[0];
    const sel = selectionOf(hit);
    expect(sel.skuIds[0]).toBe(hit.skuId);
  });
});
