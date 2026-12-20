// ============================================================
// 管理台级联选项（B2 对标表 / B3 价格明细共用）：品牌 → 型号 → 配置。
// 来源 = 数据包（产品树打包结果 dimProduct + 事实行），限定「该国有价格」的组合——
// 与服务器对标表校验同一口径（国家 + 品牌 + 型号 + 配置1–5 在主表有价格行）。
// 型号 label = 传播名 ‖ 型号（第六轮⑥）；value 仍是 model_name（匹配键不变）。
// ============================================================
import { productConfig } from '../../dataModel/productConfig';
import { dimProduct, factPriceWeekly } from '../../data';
import { productDisplayName } from '../../dataModel/displayName';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import { configKeyOf } from './productTreeModel';

export interface CascadeOption {
  value: string;
  label: string;
  children?: CascadeOption[];
}

/** 配置选项值：保留中间的空位置，用 \u001f 连接 */
export const CFG_SEP = '\u001f';
export const encodeCfg = (c1: string, c2: string, ...rest: string[]): string => [c1, c2, ...rest].join(CFG_SEP);
export const cfgLabel = (c1: string, c2: string, ...rest: string[]): string => configKeyOf([c1, c2, ...rest]) || '（无配置）';

const cache = new Map<string, CascadeOption[]>();
let cacheSig = '';
let cachedFactsRef: readonly unknown[] | null = null;
let cachedProductsRef: readonly unknown[] | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener(CONFIG_CHANGED_EVENT, () => {
    cache.clear();
    cacheSig = '';
    cachedFactsRef = null;
    cachedProductsRef = null;
  });
}

/** 某国有价格的 品牌 → 型号 → 配置 选项（country = '' 时全部国家） */
export function productOptionsFor(country: string): CascadeOption[] {
  const firstFact = factPriceWeekly[0];
  const lastFact = factPriceWeekly[factPriceWeekly.length - 1];
  const firstProd = dimProduct[0];
  const lastProd = dimProduct[dimProduct.length - 1];
  const nextSig = `${factPriceWeekly.length}:${firstFact?.sku_id ?? ''}:${firstFact?.week_id ?? ''}:${firstFact?.price_local ?? ''}:${lastFact?.sku_id ?? ''}:${lastFact?.price_local ?? ''}|${dimProduct.length}:${firstProd?.sku_id ?? ''}:${firstProd?.marketing_name ?? ''}:${lastProd?.sku_id ?? ''}:${lastProd?.marketing_name ?? ''}`;
  if (cachedFactsRef !== factPriceWeekly || cachedProductsRef !== dimProduct || cacheSig !== nextSig) {
    cache.clear();
    cachedFactsRef = factPriceWeekly;
    cachedProductsRef = dimProduct;
    cacheSig = nextSig;
  }
  const hit = cache.get(country);
  if (hit) return hit;
  const productBy = new Map(dimProduct.map((p) => [p.sku_id, p]));
  const tree = new Map<string, Map<string, { label: string; cfgs: Map<string, string> }>>();
  for (const f of factPriceWeekly) {
    if (country && f.country_code !== country) continue;
    if (f.price_local == null) continue;
    const p = productBy.get(f.sku_id);
    if (!p) continue;
    let models = tree.get(p.brand);
    if (!models) tree.set(p.brand, (models = new Map()));
    let entry = models.get(p.model_name);
    if (!entry) models.set(p.model_name, (entry = { label: productDisplayName(p), cfgs: new Map<string, string>() }));
    const config = productConfig(p);
    const v = encodeCfg(...config);
    if (!entry.cfgs.has(v)) entry.cfgs.set(v, cfgLabel(...config));
  }
  const byName = (a: CascadeOption, b: CascadeOption): number => a.label.localeCompare(b.label, 'en', { numeric: true });
  const out = [...tree.entries()]
    .map(([brand, models]) => ({
      value: brand,
      label: brand,
      children: [...models.entries()]
        .map(([model, entry]) => ({
          value: model,
          label: entry.label,
          children: [...entry.cfgs.entries()].map(([value, label]) => ({ value, label })).sort(byName),
        }))
        .sort(byName),
    }))
    .sort(byName);
  cache.set(country, out);
  return out;
}

/** 某国有价格的平台（大促表关联平台选项） */
export function platformsOf(country: string, channels: { country_code: string; platform: string }[]): string[] {
  return [...new Set(channels.filter((c) => !country || c.country_code === country).map((c) => c.platform))].sort();
}
