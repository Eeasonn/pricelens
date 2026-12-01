// ============================================================
// 次级配置默认版本（2026-12-01 Eason 定规则：每个产品默认选中「数据最多」的那个选项——
// 网络制式 / 材质只取一个版本，不平均、不逐周取最低）：
// · mostDataColorSku = 该配置下默认平台池内「有价周数」最多的颜色 SKU；并列 → 价格行数多者
//   → 原最低价规则 → sku_id 序；默认池内全无价 = null（与 lowestPriceColorSku 同语义）
// · 锚真实数据：期望值从事实表独立直算（与 aggregatePlatform.test.ts 同手法），随数据重生成自动对齐
// ============================================================
import { describe, expect, it } from 'vitest';
import { effectiveChannelIds, mostDataColorSku } from '../aggregate';
import { dimProduct, factPriceWeekly } from '../../data';
import { buildProductTree, defaultColorSkuIds, type RomramNode } from '../../components/ProductCascader/tree';
import { getCurrentCountry } from '../../state/currentScope';

const norm = (s: string): string => s.replace(/\s+/g, '');

/** 事实表直算：某国某配置下各颜色 SKU 在默认平台池内的有价周数 */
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

/** 在真实数据里找一个「两个版本有价周数不同」的配置（任意国家） */
function findSplitConfig(): { countryCode: string; modelId: string; romram: string } {
  for (const p of dimProduct) {
    if (p.color === '—') continue;
    for (const cc of p.countries) {
      const w = weeksBySku(cc, p.model_id, p.romram);
      const vals = [...w.values()];
      if (w.size >= 2 && Math.max(...vals) > 0 && Math.min(...vals) !== Math.max(...vals)) {
        return { countryCode: cc, modelId: p.model_id, romram: p.romram };
      }
    }
  }
  throw new Error('真实数据里找不到两个版本有价周数不同的配置');
}

describe('mostDataColorSku（次级配置默认 = 有价周数最多的版本）', () => {
  it('真实数据：两个版本有价周数不同时，默认取周数多的那个（不是最低价的那个也可以）', () => {
    const { countryCode, modelId, romram } = findSplitConfig();
    const weeks = weeksBySku(countryCode, modelId, romram);
    const maxWeeks = Math.max(...weeks.values());
    const picked = mostDataColorSku(modelId, romram, countryCode);
    expect(picked).not.toBeNull();
    expect(weeks.get(picked!)).toBe(maxWeeks);
  });

  it('默认平台池内全无价 → null（与 lowestPriceColorSku 同语义：调用方据此判定该配置在此国无价）', () => {
    // 全部国家 × 配置里找一个默认池内 0 有价周的（找不到就说明数据里没有这种情况，跳过断言对象但函数须可调用）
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
    const cc = getCurrentCountry();
    const nodes: RomramNode[] = [];
    for (const brand of buildProductTree(undefined, cc)) {
      for (const series of brand.series) for (const model of series.models) for (const node of model.romrams) nodes.push(node);
    }
    const multi = nodes.filter((node) => node.selectableColors.length >= 2 && mostDataColorSku(node.modelId, node.romram, cc));
    expect(multi.length).toBeGreaterThan(0);
    for (const node of multi.slice(0, 50)) {
      expect(defaultColorSkuIds(node)[0]).toBe(mostDataColorSku(node.modelId, node.romram, cc));
    }
  });
});
