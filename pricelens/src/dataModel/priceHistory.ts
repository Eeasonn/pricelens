import type { DimProduct, FactPriceWeekly } from './types';

type Weeks = Map<string, FactPriceWeekly[]>;
export type FactIndex = Map<string, Map<string, Weeks>>;

// W50 → W51 逐渠道核对过的名称变化。只用于价格曲线，不能用于写回、归并产品树或采后换链。
// 不消去代际、年份、网络制式等词，也不把同页的不同配置视为同款。
const transitions = [
  ['phone', 'HUAWEI', 'Mate XT', 'Mate XT | ULTIMATE DESIGN'],
  ['wearable', 'FITBIT', 'Air', 'Fitbit Air'],
  ['tablet', 'SAMSUNG', "Galaxy Tab S12 Ultra 14.6'", 'Galaxy Tab S12 Ultra'],
  ['tablet', 'SAMSUNG', "Galaxy Tab S12+ 12.6'", 'Galaxy Tab S12+'],
] as const;
const previousWeek = '202650';
const changeWeek = '202651';

function sameSpec(a: DimProduct, b: DimProduct): boolean {
  return a.romram === b.romram && a.color === b.color &&
    (['cat1', 'cat2', 'cat3', 'cat4', 'cat5'] as const).every((key) =>
      typeof a[key] === 'string' && a[key] === b[key]);
}

function sameOffer(a: FactPriceWeekly, b: FactPriceWeekly): boolean {
  return a.country_code === b.country_code && a.channel_id === b.channel_id &&
    a.url === b.url && /^https?:\/\/[^/\s]+\//i.test(a.url) &&
    a.seller === b.seller && a.bundle === b.bundle &&
    a.cand_store === b.cand_store && a.cand_color === b.cand_color;
}

/** 旧选择只补改名后的真实记录，新选择只补改名前的真实记录。没有采价的周仍为空。 */
function linkWeeks(source: Weeks, target: Weeks, anchor: FactPriceWeekly, period: 'before' | 'after'): Weeks {
  const result = new Map(target);
  const channel = (row: FactPriceWeekly) => row.channel_id === anchor.channel_id;
  for (const [week, rows] of source) {
    if ((week < changeWeek ? 'before' : 'after') !== period || target.get(week)?.some(channel)) continue;
    const matches = rows.filter(channel);
    if (matches.length !== 1 || !sameOffer(anchor, matches[0])) continue;
    result.set(week, [...(target.get(week) ?? []), matches[0]]);
  }
  return result;
}

/** 只给缺失的渠道增加指向原始报价的索引。产品、金额、来源行及运营用的精确索引均不动。 */
export function withPriceHistory(facts: FactIndex, products: readonly DimProduct[]): FactIndex {
  const history = new Map(facts);
  for (const [industry, brand, oldName, newName] of transitions) {
    const sameBrand = products.filter((p) => p.industry === industry && p.brand === brand);
    const previous = sameBrand.filter((p) => p.model_name === oldName);
    const current = sameBrand.filter((p) => p.model_name === newName);
    for (const old of previous) {
      const targets = current.filter((p) => sameSpec(old, p));
      if (targets.length !== 1 || previous.filter((p) => sameSpec(old, p)).length !== 1) continue;
      const next = targets[0];
      for (const [country, bySku] of facts) {
        const left = bySku.get(old.sku_id);
        const right = bySku.get(next.sku_id);
        if (!left || !right) continue;
        const before = left.get(previousWeek) ?? [];
        const after = right.get(changeWeek) ?? [];
        for (const anchor of before) {
          const channel = (row: FactPriceWeekly) => row.channel_id === anchor.channel_id;
          const matches = after.filter(channel);
          // 同渠道同时存在两种型号、多个候选或更换了卖家/商品页时，都只取各自的原记录。
          if (before.filter(channel).length !== 1 || matches.length !== 1 || !sameOffer(anchor, matches[0]) ||
              right.get(previousWeek)?.some(channel) || left.get(changeWeek)?.some(channel)) continue;
          if (history.get(country) === bySku) history.set(country, new Map(bySku));
          const view = history.get(country)!;
          view.set(next.sku_id, linkWeeks(left, view.get(next.sku_id)!, anchor, 'before'));
          view.set(old.sku_id, linkWeeks(right, view.get(old.sku_id)!, anchor, 'after'));
        }
      }
    }
  }
  return history;
}
