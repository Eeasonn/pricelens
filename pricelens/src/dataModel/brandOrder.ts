// ============================================================
// 对比品牌顺序（2026-12-01，Eason：前端不留任何品牌逻辑，全部改成后台配置）。
// 配置来自「对比品牌配置」表（数据包 dims.brandOrder）：每条规则 = 国家编码 / 产业 / 品牌顺序，
// 国家、产业留空 = 通配。取用时最具体的规则生效：国家+产业 → 国家 → 产业 → 全部；
// 没有任何配置返回空数组，调用方按字母序排——前端不再出现任何写死的品牌名。
// ============================================================
import { dimBrandOrder } from '../data';
import type { DimBrandOrder, Industry } from './types';

/** 某国某产业的对比品牌顺序：命中那条规则里的牌子（顺序即列序）；没有配置 = 空数组 */
export function brandOrderFor(countryCode?: string | null, industry?: Industry | null): string[] {
  const cc = countryCode ?? null;
  const ind = industry ?? null;
  const hit = (ruleCc: string | null, ruleInd: Industry | null): string[] | undefined =>
    dimBrandOrder.find((r) => r.country_code === ruleCc && r.industry === ruleInd)?.brands;
  return hit(cc, ind) ?? hit(cc, null) ?? hit(null, ind) ?? hit(null, null) ?? [];
}

/** 顺序表 → 排名函数：表内按下标，表外一律排在后面（调用方再按字母序细分） */
export function brandRankOf(order: readonly string[]): (brand: string) => number {
  const idx = new Map(order.map((b, i) => [b, i] as const));
  return (brand: string): number => idx.get(brand) ?? order.length;
}

/** 按配置顺序 + 字母序排品牌（产品树 / 选品器 / 总览竞品列共用一个口径） */
export function sortBrandsByOrder<T>(items: T[], brandOf: (item: T) => string, order: readonly string[]): T[] {
  const rank = brandRankOf(order);
  return [...items].sort((a, b) => rank(brandOf(a)) - rank(brandOf(b)) || brandOf(a).localeCompare(brandOf(b), 'en'));
}

/** 规则的适用范围文字（管理台列表用）：空 = 通配 */
export function brandOrderScopeOf(rule: Pick<DimBrandOrder, 'country_code' | 'industry'>, industryLabel?: (ind: Industry) => string): string {
  const cc = rule.country_code ?? '';
  const ind = rule.industry ? (industryLabel ? industryLabel(rule.industry) : rule.industry) : '';
  if (cc && ind) return `${cc} · ${ind}`;
  if (cc) return `${cc} · 全部产业`;
  if (ind) return `全部国家 · ${ind}`;
  return '全部国家 · 全部产业';
}
