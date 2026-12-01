// ============================================================
// 销量表 → 已解析销量事实（2026-12-01 数据重构）。
// 销量表行在打包时已经对好型号（modelId）与配置（category1..3 = 配置1..3 原值，
// 与 dim_product.cat1..cat3 同口径），这里只做通用归一：周期间、国家码、同键求和。
// 不按型号名猜型号、不维护别名表——对不上的行计入 unmatched。
// ============================================================
import type { DimProduct, DimRegion, SalesSourceRow } from './types';

// ---------------- 周期间：YYYY0WW（2026043）/ YYYYWW（202643）→ YYYYWW ----------------

/** 周期间 → 内部 week_id（YYYYWW，dim_time 同键）。YYYY0WW = 年 + 0 + 两位周
 *  （2026043 → 202643）；兼容已是 YYYYWW 的输入；周号 1–53 之外 = null（skipped）。 */
export function normalizePeriodId(raw: string | number | null | undefined): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!/^\d{6,7}$/.test(s)) return null;
  let year: string;
  let week: string;
  if (s.length === 7) {
    if (s[4] !== '0') return null; // YYYY0WW 固定分隔位
    year = s.slice(0, 4);
    week = s.slice(5);
  } else {
    year = s.slice(0, 4);
    week = s.slice(4);
  }
  const w = Number(week);
  if (!Number.isInteger(w) || w < 1 || w > 53) return null;
  return `${year}${String(w).padStart(2, '0')}`;
}

/** 国家码（大小写不敏感）→ country_code；不在 dim_region = null */
export function normalizeCountryCode(raw: string | null | undefined, regions: DimRegion[]): string | null {
  const upper = String(raw ?? '').trim().toUpperCase();
  return upper && regions.some((r) => r.country_code === upper) ? upper : null;
}

/** 型号维度口径（销量与价格两侧同用）：dim_product.cat1/cat2 = 配置1/配置2 原值，空 = ''。 */
export function effectiveCatsOf(p: DimProduct): { cat1: string; cat2: string } {
  return { cat1: p.cat1 ?? '', cat2: p.cat2 ?? '' };
}

/** 维度3 = 配置3 原值，空 = ''。 */
export function effectiveCat3Of(p: DimProduct): string {
  return p.cat3 ?? '';
}

export interface NormalizedSales {
  facts: {
    week_id: string;
    country_code: string;
    model_id: string;
    cat1: string;
    cat2: string;
    qty: number;
    psiType?: string;
    cat3?: string;
  }[];
  /** 国家 / 型号对不上当前维表的行数 */
  unmatched: number;
  /** 周期间非法 / 销量非正数的行数 */
  skipped: number;
}

/** 销量行归一 + 同键（国家 × 型号 × cat1 × cat2 × cat3 × 周）求和。纯函数：不改输入。 */
export function normalizeSalesRows(rows: SalesSourceRow[], ctx: { regions: DimRegion[]; products: DimProduct[] }): NormalizedSales {
  if (ctx.products.length === 0) return { facts: [], unmatched: rows.length, skipped: 0 };
  const models = new Set(ctx.products.map((p) => p.model_id));
  const summed = new Map<string, NormalizedSales['facts'][number]>();
  let skipped = 0;
  let bad = 0;
  for (const row of rows) {
    const qty = Number(row?.qty);
    const week = normalizePeriodId(row?.periodId);
    if (!Number.isFinite(qty) || qty <= 0 || week == null) {
      skipped += 1;
      continue;
    }
    const modelId = typeof row?.modelId === 'string' ? row.modelId.trim() : '';
    const cc = normalizeCountryCode(row?.country, ctx.regions);
    if (!modelId || !models.has(modelId) || cc == null) {
      bad += 1;
      continue;
    }
    const cat1 = row.category1 ?? '';
    const cat2 = row.category2 ?? '';
    const cat3 = row.category3 ?? '';
    const key = `${cc}|${modelId}|${cat1}|${cat2}|${cat3}|${week}`;
    // 来源类型随行保留：同键并入来源不同的行记成 mixed，页面按「混合」标注
    const psiType = typeof row.psiType === 'string' && row.psiType.trim() ? row.psiType.trim() : undefined;
    const cur = summed.get(key);
    if (cur) {
      cur.qty += qty;
      if (psiType && cur.psiType === undefined) cur.psiType = psiType;
      else if (psiType && cur.psiType !== psiType) cur.psiType = 'mixed';
    } else {
      summed.set(key, { week_id: week, country_code: cc, model_id: modelId, cat1, cat2, qty, ...(psiType ? { psiType } : {}), ...(cat3 ? { cat3 } : {}) });
    }
  }
  const facts = [...summed.values()].sort((a, b) =>
    a.week_id.localeCompare(b.week_id) || a.country_code.localeCompare(b.country_code)
      || a.model_id.localeCompare(b.model_id) || a.cat1.localeCompare(b.cat1) || a.cat2.localeCompare(b.cat2)
      || (a.cat3 ?? '').localeCompare(b.cat3 ?? ''));
  return { facts, unmatched: bad, skipped };
}
