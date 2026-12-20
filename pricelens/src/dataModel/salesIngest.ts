// ============================================================
// 销量表 → 已解析销量事实（2026-12-01 数据重构）。
// 销量表行在打包时已经对好型号（modelId）与配置（category1..5 = 配置1..5 原值，
// 与 dim_product.cat1..cat5 同口径），这里只做通用归一：周期间、国家码、同键求和。
// 不按型号名猜型号、不维护别名表——对不上的行计入 unmatched。
// ============================================================
import { isoMondayMs } from './calendarBuckets';
import { productConfig } from './productConfig';
import type { DimProduct, DimRegion, SalesSourceRow } from './types';

// ---------------- 周期间：YYYY0WW（2026043）/ YYYYWW（202643）→ YYYYWW ----------------

/** 周期间 → 内部 week_id（YYYYWW，dim_time 同键）。YYYY0WW = 年 + 0 + 两位周
 *  （2026043 → 202643）；兼容已是 YYYYWW 的输入；非法 ISO 周 = null（skipped）。 */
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
  if (isoMondayMs(Number(year), w) == null) return null;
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

/** 销量行与产品维表匹配口径（2026-12-17 V2.1 槽位对齐）：
 *  - 平板：cat2 为网络制式（PSI 销量通常留空→空通配），cat3 为屏幕工艺（柔光屏/普通屏严格区分）；
 *  - 手机 / 穿戴：cat2 为网络制式、cat3 为穿戴材质（销量留空时通配）；
 *  - PC / 音频 / IoT 及未标注产业的旧测试夹具：cat1 / cat2 精确匹配，cat3 留空通配。 */
export function salesRowMatchesProduct(
  row: { cat1: string; cat2: string; cat3?: string; cat4?: string; cat5?: string },
  p: DimProduct,
): boolean {
  const [cat1, cat2, cat3, cat4, cat5] = productConfig(p);
  // 无颜色的汇总销量不归到某一特定颜色，否则同一销量会在多条规格上重复显示。
  if (row.cat1 !== cat1 || (row.cat4 ?? '') !== cat4 || (row.cat5 ?? '') !== cat5) return false;
  if (p.industry === 'tablet') {
    return (!row.cat2 || row.cat2 === cat2) && (row.cat3 ?? '') === cat3;
  }
  if (p.industry === 'phone' || p.industry === 'wearable') {
    return (!row.cat2 || row.cat2 === cat2) && (!row.cat3 || row.cat3 === cat3);
  }
  return row.cat2 === cat2 && (!row.cat3 || row.cat3 === cat3);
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
    cat4?: string;
    cat5?: string;
  }[];
  /** 国家 / 型号对不上当前维表的行数 */
  unmatched: number;
  /** 周期间非法 / 销量非正数的行数 */
  skipped: number;
  /** 国家与型号都对得上、但配置1–5 与该型号在产品树里的任何配置都不相等的行数——取数时一行也匹配不上，
   *  量带恒为空（2026-12-04 审计修复 E-02：此前这类行不计任何数，管理员无从发现「某型号没有销量」
   *  其实是销量表的配置列没对上） */
  configUnmatched: number;
}

/** 最近一次归一的来源统计（行数 / 沾了模拟的行 / 纯模拟行 / 首末行的来源原文）：
 *  volume.salesSourceOf 据此免扫描（2026-12-04 审计 E-16——图每次渲染都调它，此前每次扫全表） */
let lastTally: { rows: number; tainted: number; pureSimulated: number; first: string | null; last: string | null } | null = null;
export function salesSourceTally(): typeof lastTally {
  return lastTally;
}

/** 销量行归一 + 同键（国家 × 型号 × 配置1–5 × 周）求和。纯函数：不改输入。 */
export function normalizeSalesRows(rows: SalesSourceRow[], ctx: { regions: DimRegion[]; products: DimProduct[] }): NormalizedSales {
  if (ctx.products.length === 0) {
    lastTally = { rows: 0, tainted: 0, pureSimulated: 0, first: null, last: null };
    return { facts: [], unmatched: rows.length, skipped: 0, configUnmatched: 0 };
  }
  const models = new Set(ctx.products.map((p) => p.model_id));
  const prodsByModel = new Map<string, DimProduct[]>();
  for (const p of ctx.products) {
    let arr = prodsByModel.get(p.model_id);
    if (!arr) prodsByModel.set(p.model_id, (arr = []));
    arr.push(p);
  }
  const summed = new Map<string, NormalizedSales['facts'][number]>();
  let skipped = 0;
  let bad = 0;
  let configUnmatched = 0;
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
    const cat4 = row.category4 ?? '';
    const cat5 = row.category5 ?? '';
    const candidates = prodsByModel.get(modelId) ?? [];
    if (!candidates.some((p) => salesRowMatchesProduct({ cat1, cat2, cat3, cat4, cat5 }, p))) configUnmatched += 1;
    const key = JSON.stringify([cc, modelId, cat1, cat2, cat3, cat4, cat5, week]);
    // 来源类型随行保留：同键并入来源不同的行记成 mixed，页面按「混合」标注
    const psiType = typeof row.psiType === 'string' && row.psiType.trim() ? row.psiType.trim() : undefined;
    const cur = summed.get(key);
    if (cur) {
      cur.qty += qty;
      if (cur.psiType !== psiType) cur.psiType = 'mixed';
    } else {
      summed.set(key, { week_id: week, country_code: cc, model_id: modelId, cat1, cat2, qty, ...(psiType ? { psiType } : {}), ...(cat3 ? { cat3 } : {}), ...(cat4 ? { cat4 } : {}), ...(cat5 ? { cat5 } : {}) });
    }
  }
  const facts = [...summed.values()].sort((a, b) =>
    a.week_id.localeCompare(b.week_id) || a.country_code.localeCompare(b.country_code)
      || a.model_id.localeCompare(b.model_id) || a.cat1.localeCompare(b.cat1) || a.cat2.localeCompare(b.cat2)
      || (a.cat3 ?? '').localeCompare(b.cat3 ?? '') || (a.cat4 ?? '').localeCompare(b.cat4 ?? '')
      || (a.cat5 ?? '').localeCompare(b.cat5 ?? ''));
  // 来源统计与 volume.salesSourceOf 同口径（sim / mock / 模拟 = 模拟；mixed = 混合）
  let tainted = 0;
  let pureSimulated = 0;
  for (const f of facts) {
    const t = (f.psiType || '').trim().toLowerCase();
    if (t === 'mixed') tainted += 1;
    else if (t.includes('sim') || t.includes('mock') || t.includes('模拟')) {
      tainted += 1;
      pureSimulated += 1;
    }
  }
  lastTally = { rows: facts.length, tainted, pureSimulated, first: facts[0]?.psiType ?? null, last: facts[facts.length - 1]?.psiType ?? null };
  return { facts, unmatched: bad, skipped, configUnmatched };
}
