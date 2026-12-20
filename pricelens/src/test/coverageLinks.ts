import { dimChannel, dimProduct, factPriceWeekly } from '../data';
import { productConfig } from '../dataModel/productConfig';
import { INDUSTRY_LABELS } from '../dataModel/scope';

// 公开看板不含运营表。用真实国家、渠道和配置组合模拟已登录的运营接口。
function makeCoverageLinks(): Record<string, string>[] {
  const products = new Map(dimProduct.map((p) => [p.sku_id, p]));
  const platforms = new Map(dimChannel.map((c) => [c.channel_id, c.platform]));
  const rows = new Map<string, Record<string, string>>();
  const missing = new Set(dimProduct.filter((_, i) => i % 3 === 0).map((p) => p.sku_id));
  for (const f of factPriceWeekly) {
    const p = products.get(f.sku_id);
    const platform = platforms.get(f.channel_id);
    if (!p || !platform || missing.has(p.sku_id)) continue;
    const [配置1, 配置2, 配置3, 配置4, 配置5] = productConfig(p);
    const fields = {
      国家: f.country_code, 产业: INDUSTRY_LABELS[p.industry] ?? p.industry,
      品牌: p.brand, 型号: p.model_name, 配置1, 配置2, 配置3, 配置4, 配置5, 平台: platform,
    };
    const key = JSON.stringify(fields);
    if (rows.has(key)) continue;
    rows.set(key, {
      ...fields, 行ID: 'L' + String(rows.size + 1).padStart(7, '0'),
      销售状态: '在售', 链接: 'https://example.org/sku/' + (rows.size + 1),
    });
  }
  return [...rows.values()];
}

export const linkRows = makeCoverageLinks();
