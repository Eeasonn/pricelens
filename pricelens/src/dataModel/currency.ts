import type { CurrencyMode, FactPriceWeekly } from './types';
import { factPriceWeekly } from '../data';
import { marketBasis } from '../data/priceWindows';
import { CONFIG_CHANGED_EVENT } from '../state/lplKeys';

/**
 * 事实行 → 显示币种数值。真实数据每行自带汇率，USD 值已在装载层按行折算（price_usd / rrp_usd），
 * 本币直接取本币列；不再依赖全局参考汇率。
 */
export function displayPriceOf(row: FactPriceWeekly, currency: CurrencyMode): number | null {
  const v = currency === 'usd' ? row.price_usd : row.price_local;
  return v != null && Number.isFinite(v) ? v : null;
}

// ---------------- 占位划线价（2026-11-29 审计修复 P1-7） ----------------
// 部分市场（MY / SA / PH / MX / TH / AE…）源表把抓不到的划线价填成 999 / 9999 / 99999：
// 占位值原样进 RRP 线与折扣率（−93%），又触发低价守卫规则 ①（p < rrp × 5%）把正常价
// 整行剔除成「缺采」。全 9 串不能单独作规则（SAR Watch GT 6 的 999 是真实定价），口径
// 改为「RRP ≥ 该 SKU × 国家成交价中位的 3 倍 → 不可信」——与服务端派生引擎的
// rrp_suspect 同一判据（审计 P2-34）。成交价中位按 (country_code, sku_id) 惰性建索引；
// 数据包置换（applyDataPack）后经 CONFIG_CHANGED_EVENT 作废重建，与 aggregate 装载索引同通道。

/** RRP 达到成交价中位的这个倍数即判为占位 / 不可信 */
export const RRP_UNTRUSTED_MULTIPLE = 3;

interface DealMedian {
  usd: number | null;
  local: number | null;
}

let dealMedianIdx: Map<string, DealMedian> | null = null;

/** 中位数：奇数取中间值，偶数取中间两值平均（与服务端 median_of 同式） */
function medianOf(sorted: readonly number[]): number | null {
  const n = sorted.length;
  if (n === 0) return null;
  const mid = n >> 1;
  return n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function buildDealMedianIdx(): Map<string, DealMedian> {
  const usdBy = new Map<string, number[]>();
  const localBy = new Map<string, number[]>();
  for (const row of factPriceWeekly) {
    const key = `${row.country_code}\u0000${row.sku_id}`;
    if (row.price_usd != null && Number.isFinite(row.price_usd) && row.price_usd > 0) {
      const list = usdBy.get(key);
      if (list) list.push(row.price_usd);
      else usdBy.set(key, [row.price_usd]);
    }
    if (row.price_local != null && Number.isFinite(row.price_local) && row.price_local > 0) {
      const list = localBy.get(key);
      if (list) list.push(row.price_local);
      else localBy.set(key, [row.price_local]);
    }
  }
  const idx = new Map<string, DealMedian>();
  for (const [key, list] of usdBy) idx.set(key, { usd: medianOf(list.sort((a, b) => a - b)), local: null });
  for (const [key, list] of localBy) {
    const local = medianOf(list.sort((a, b) => a - b));
    const hit = idx.get(key);
    if (hit) hit.local = local;
    else idx.set(key, { usd: null, local });
  }
  return idx;
}

function dealMedianOf(countryCode: string | undefined, skuId: string | undefined): DealMedian | null {
  if (!countryCode || !skuId) return null;
  const local = marketBasis(countryCode)?.medians[skuId];
  if (local != null) return { local, usd: null };
  if (!dealMedianIdx) dealMedianIdx = buildDealMedianIdx();
  return dealMedianIdx.get(`${countryCode}\u0000${skuId}`) ?? null;
}

/** 作废成交价中位索引（数据包置换后由 CONFIG_CHANGED_EVENT 触发；下一次判定按新数据懒建） */
export function resetRrpTrustIndex(): void {
  dealMedianIdx = null;
}
if (typeof window !== 'undefined') {
  window.addEventListener(CONFIG_CHANGED_EVENT, resetRrpTrustIndex);
}

/**
 * 行内 RRP 是否可信：RRP ≥ 该 SKU × 国家成交价中位 × 3 → 不可信（占位划线价）。
 * 优先按 USD 比（与行内折算同汇率），行内没有 USD 值再按本币比；SKU × 国家没有任何
 * 成交价可参照、或行内无 RRP 时无从判定，按可信处理（维持原口径）。判定只看行本身，
 * 不随显示币种变化。
 */
export function rrpTrustedOf(row: Partial<Pick<FactPriceWeekly, 'country_code' | 'sku_id' | 'rrp_local' | 'rrp_usd'>>): boolean {
  if (row.rrp_local == null && row.rrp_usd == null) return true;
  const median = dealMedianOf(row.country_code, row.sku_id);
  if (!median) return true;
  // 本币优先比较（2026-12-04 审计 E-08）：此前 USD 优先——rrp_usd 按当周汇率折算，汇率漂移近 20% 的
  // 币种（卢布 / 比索）上，同一个划线价原值会在某些周越过阈值、另一些周不越过，RRP 线断续出现、
  // 折扣率忽有忽无；本币对中位不随汇率走，同一 SKU 同一划线价各周判定一致（与服务端虚高判据同样本币比）
  if (row.rrp_local != null && median.local != null) return row.rrp_local < median.local * RRP_UNTRUSTED_MULTIPLE;
  if (row.rrp_usd != null && median.usd != null) return row.rrp_usd < median.usd * RRP_UNTRUSTED_MULTIPLE;
  return true;
}

/** RRP = 平台划线价（2026-10-27 源表清洗后官网模拟价退役，rrp 即唯一账面价口径）。
 *  2026-11-29 审计修复 P1-7：占位划线价（不可信 RRP，见 rrpTrustedOf）返回 null——
 *  RRP 线、折扣率、预警都读这里，占位值不再进入任何派生读数。 */
export function displayRrpOf(row: FactPriceWeekly, currency: CurrencyMode): number | null {
  if (!rrpTrustedOf(row)) return null;
  const v = currency === 'usd' ? row.rrp_usd : row.rrp_local;
  return v != null && Number.isFinite(v) ? v : null;
}

/** 把一个本币数值按汇率折到显示币种（事实行外的衍生值用） */
export function displayLocalValue(value: number | null, currency: CurrencyMode, perUsd: number): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  if (currency !== 'usd') return value;
  if (!Number.isFinite(perUsd) || perUsd <= 0) return null;
  return Math.round(value / perUsd);
}
