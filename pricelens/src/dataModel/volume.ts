// ============================================================
// 第112轮（2026-10-21）量价看板 · 销量估算纯计算层。
// 2026-11-17（Eason 真实销量契约）：接入 PSI 周销量（数据包 v2 sales →
// factSalesWeekly）——真实优先：某型号某国存在任何销量行即整模型走真实口径
// （配置粒度按维度 cat1/cat2 精确匹配，同维度不同 info 的配置共享同一销量 =
// Eason「不同 info 的销量视为一致」）；该国无该型号销量行 → 回落估算（新旧
// 国家/型号覆盖差异不混口径在同一系列上）。真实口径下销量周独立于价格事实周。
// 估算口径（事实表无销量时的推算，全链路无随机数、可金测）：
//   产业基准 × 档位 × 品牌 × 国家 × 配置份额 × 生命周期 × 折扣深度 × 促销档期
//   × 确定性微扰；
//   - 只对「该周该配置在该国至少有一条事实行」的周给值（任意渠道行即算在架）；
//   - 月/季 = 桶内周求和；无任何周有值 → null；
//   - 结果 Math.round 为非负整数；不随平台/币种变化（恒本币口径的事实行）。
// ============================================================
import { dimProduct, dimPromo, dimTime, factSalesWeekly } from '../data';
import type { DimProduct, FactPriceWeekly, Granularity, Industry } from './types';
import { effectiveCat3Of, effectiveCatsOf } from './salesIngest';
import { defaultPlatformAnchorOf, factRows, minPriceOfRows, tierOf, tierOrderOf } from './aggregate';
import { displayRrpOf } from './currency';
import { CONFIG_CHANGED_EVENT } from '../state/lplKeys';

const normRom = (s: string): string => s.replace(/\s+/g, '');

// 时间维快照（2026-11-19：数据包置换后随 CONFIG_CHANGED_EVENT 重建，原 const
// 首帧一次终身查旧——同 aggregate 装载索引同类问题）
let timeRows: typeof dimTime = [...dimTime].sort((a, b) => (a.week_id < b.week_id ? -1 : a.week_id > b.week_id ? 1 : 0));

/** 产业周销基准（台/周）：量级锚，仅供估算 */
const INDUSTRY_BASE: Record<Industry, number> = {
  phone: 6000,
  tablet: 1800,
  wearable: 2600,
  audio: 3800,
  iot: 900,
  pc: 700,
};

/** 档位梯序（低 → 高）→ 销量因子：档位越低销量越大（1.6 × 0.62^idx） */
export function tierFactor(ladderIdx: number): number {
  const i = Number.isFinite(ladderIdx) ? Math.max(0, Math.floor(ladderIdx)) : 0;
  return 1.6 * Math.pow(0.62, i);
}

const BRAND_FACTORS: Record<string, number> = {
  APPLE: 1.7,
  SAMSUNG: 1.6,
  XIAOMI: 1.25,
  HUAWEI: 1.0,
  HONOR: 0.8,
};

/** 品牌因子：未登记品牌 0.6 */
export function brandFactor(brand: string): number {
  return BRAND_FACTORS[brand.trim().toUpperCase()] ?? 0.6;
}

const COUNTRY_FACTORS: Record<string, number> = {
  RU: 1.0, BR: 1.2, MX: 0.9, ID: 1.1, JP: 1.0, DE: 0.8, GB: 0.75, FR: 0.7,
  IT: 0.6, ES: 0.55, TR: 0.7, PL: 0.4, RO: 0.2, CO: 0.35, AR: 0.3, PE: 0.2,
  ZA: 0.3, SA: 0.4, AE: 0.25, MY: 0.3, SG: 0.12, TH: 0.45, PH: 0.5, VN: 0.5,
};

/** 国家市场体量因子：未登记国家 0.3 */
export function countryFactor(cc: string): number {
  return COUNTRY_FACTORS[cc] ?? 0.3;
}

/** 上市周期：自首个有事实行的周起 w=0/1/2 爬坡 0.55/0.8/1.0，其后每周边际 ×0.985；eol 后为 0 */
export function lifecycleFactor(weeksSinceFirst: number, isAfterEol: boolean): number {
  if (isAfterEol) return 0;
  const w = Number.isFinite(weeksSinceFirst) ? Math.max(0, Math.floor(weeksSinceFirst)) : 0;
  if (w === 0) return 0.55;
  if (w === 1) return 0.8;
  if (w === 2) return 1;
  return Math.pow(0.985, w - 2);
}

/** 折扣拉动：d = max(0, 1 − price/rrp)，×(1 + 1.8d)；缺价/缺 RRP = 无拉动 */
export function discountFactor(price: number | null, rrp: number | null): number {
  if (price == null || rrp == null || !(rrp > 0) || !(price > 0)) return 1;
  return 1 + 1.8 * Math.max(0, 1 - price / rrp);
}

/** 促销档期深度 → 拉动因子（浅/中/深） */
/** 促销深浅系数；大促表不记深浅（缺省）= 按「中」 */
export function promoFactor(depth: '浅' | '中' | '深' = '中'): number {
  return depth === '深' ? 1.6 : depth === '中' ? 1.35 : 1.15;
}

export type PromoPhase = 'preheat' | 'peak' | 'aftermath';
export interface PromoWindow { start_date: string; end_date: string }

/** 大促阶段：正式期前 6 天预热，区间内为峰值，结束后 7 天允许需求透支。先命中的档期生效。 */
export function promoPhaseOf(weekWed: string, promos: readonly PromoWindow[]): PromoPhase | null {
  const t = Date.parse(`${weekWed}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  const day = 86_400_000;
  for (const promo of promos) {
    const start = Date.parse(`${promo.start_date}T00:00:00Z`);
    const end = Date.parse(`${promo.end_date}T00:00:00Z`);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (t >= start - 6 * day && t < start) return 'preheat';
    if (t >= start && t <= end) return 'peak';
    if (t > end && t <= end + 7 * day) return 'aftermath';
  }
  return null;
}

export function promoPhaseFactor(phase: PromoPhase | null): number {
  if (phase === 'preheat') return 1.05;
  if (phase === 'peak') return 1;
  if (phase === 'aftermath') return 0.9;
  return 1;
}

/** 确定性微扰，收窄到约 ±3%，避免噪声盖过大促形状。 */
export function volumeNoiseOf(key: string): number {
  return 0.97 + 0.06 * hash01(key);
}

/** FNV-1a 32 位 → [0,1)：确定性微扰源（同 key 恒同值） */
export function hash01(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}

/** 轴上限取整：先留 10% 余量，再向上取 1/2/2.5/5 ×10^k 档；非正值保底 1 */
export function niceCeil(v: number): number {
  const t = v * 1.1;
  if (!(t > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(t)));
  const r = t / p;
  const m = r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10;
  return m * p;
}

// ---------------- 配置份额（同型号内按参考价分配） ----------------

const shareCache = new Map<string, Map<string, number>>();

/** 参考价（USD）：ref_price_usd（配置内各行同值，取首个非空）；缺 → 该国事实行 rrp_usd 中位；再缺 → 排最后。
 *  回退口径必须同为 USD——同型号内若部分配置缺 ref_price_usd，本币中位数会与美元值混排、排名全错。 */
function refPriceOf(rows: DimProduct[], cc: string): number {
  const ref = rows.find((r) => r.ref_price_usd != null)?.ref_price_usd;
  if (ref != null) return ref;
  const vals: number[] = [];
  for (const r of rows) {
    for (const w of timeRows) {
      for (const row of factRows(cc, r.sku_id, w.week_id)) {
        if (row.rrp_usd != null) vals.push(row.rrp_usd);
      }
    }
  }
  if (!vals.length) return Number.POSITIVE_INFINITY;
  vals.sort((a, b) => a - b);
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 === 1 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
}

/**
 * 配置份额：同型号各配置按参考价升序排名 rank0 1.0 / rank1 0.65 / rank2 0.4 /
 * rank3+ 0.25，归一化使同型号份额和为 1。同价按配置名字典序（确定性）。
 */
function configShares(modelId: string, cc: string): Map<string, number> {
  const key = `${cc}|${modelId}`;
  const hit = shareCache.get(key);
  if (hit) return hit;
  const groups = new Map<string, DimProduct[]>();
  for (const p of dimProduct) {
    if (p.model_id !== modelId) continue;
    const arr = groups.get(p.romram);
    if (arr) arr.push(p);
    else groups.set(p.romram, [p]);
  }
  const ranked = [...groups.entries()]
    .map(([romram, rows]) => ({ romram, ref: refPriceOf(rows, cc) }))
    .sort((a, b) => (a.ref !== b.ref ? a.ref - b.ref : a.romram < b.romram ? -1 : 1));
  const RAW = [1, 0.65, 0.4];
  const raws = ranked.map((e, i) => ({ romram: e.romram, raw: i < RAW.length ? RAW[i] : 0.25 }));
  const total = raws.reduce((acc, r) => acc + r.raw, 0);
  const out = new Map<string, number>();
  for (const r of raws) out.set(r.romram, r.raw / total);
  shareCache.set(key, out);
  return out;
}

// ---------------- 周销量（真实优先，估算兜底） ----------------

/** 当前销量口径：'psi-weekly' = 已导入 PSI 真实销量（数据包 v2）；'simulated' = 已导入的
 *  销量全部是模拟数据；'mixed' = 真实与模拟并存；'estimated' = 无销量事实，估算口径。
 *  页面脚注 / 悬停说明据此显性标注。2026-11-26 修：此前只判断「有无销量数据」，
 *  模拟销量（PSI Type = simulated）会被标成「PSI 真实」。 */
export type SalesSource = 'estimated' | 'psi-weekly' | 'simulated' | 'mixed';

/** 行级来源类型是否属于模拟数据（PSI Type 原文：simulated / sim / mock / 模拟） */
export function isSimulatedPsiType(psiType?: string | null): boolean {
  const t = (psiType || '').trim().toLowerCase();
  return t.includes('sim') || t.includes('mock') || t.includes('模拟');
}

export function salesSourceOf(): SalesSource {
  if (factSalesWeekly.length === 0) return 'estimated';
  // 「沾了模拟」= 纯模拟行，或真实与模拟并进同一行的 mixed 行；两者都不是才算真实。
  // 只有全部是纯模拟行才标 simulated——否则一律 mixed，绝不把沾了模拟的数据标成 PSI 真实
  let tainted = 0;
  let pureSimulated = 0;
  for (const row of factSalesWeekly) {
    if ((row.psiType || '').trim().toLowerCase() === 'mixed') tainted += 1;
    else if (isSimulatedPsiType(row.psiType)) { tainted += 1; pureSimulated += 1; }
  }
  if (tainted === 0) return 'psi-weekly';
  return pureSimulated === factSalesWeekly.length ? 'simulated' : 'mixed';
}

/** 口径徽标文案。估算与模拟都沿用既定的「模拟」字样（估算即模拟口径）；真实 = PSI。 */
export function salesSourceBadge(source: SalesSource = salesSourceOf()): string {
  if (source === 'psi-weekly') return 'PSI';
  return source === 'mixed' ? '混合' : '模拟';
}

/** 口径说明短语（悬停提示 / 说明弹层用）。 */
export function salesSourceNote(source: SalesSource = salesSourceOf()): string {
  if (source === 'psi-weekly') return 'PSI 真实销量';
  if (source === 'simulated') return '模拟销量，非真实销量';
  if (source === 'mixed') return '真实与模拟销量混合，请按来源核对';
  return '估算口径，非真实销量';
}

const volCache = new Map<string, Map<string, number>>();

// 默认平台店铺配置变化 → 促销档期的平台锚点（defaultPlatformAnchorOf）随之变化，
// 缓存整包失效（2026-11-01 审查；Config 页承诺「看板取价即时生效」，不失效会让
// 量价页销量估算沿用旧平台口径一整个会话）。node 测试环境无 window，守卫跳过。
// 2026-11-19 扩：shareCache（参考价含事实行中位数）与时间维快照同批重建——
// applyDataPack 换数据后照旧查旧会让估算沿旧包口径跑。
if (typeof window !== 'undefined') {
  window.addEventListener(CONFIG_CHANGED_EVENT, () => {
    volCache.clear();
    shareCache.clear();
    timeRows = [...dimTime].sort((a, b) => (a.week_id < b.week_id ? -1 : a.week_id > b.week_id ? 1 : 0));
  });
}

/** PSI 真实周销量（真实优先路径）：该型号在该国存在任何销量行 → 返回本配置
 *  维度（cat1/cat2 按 effectiveCatsOf、cat3 按 effectiveCat3Of 解析，与销量事实同键）的周求和 Map；
 *  该型号该国完全无销量行 → null（整系列回落估算，不混口径）。
 *  同维度不同 info（颜色/联网等）的配置共享同一销量（Eason 2026-11-17 口径）。
 *  cat3（平板柔光）是配置维度而非 info：事实行带了 cat3 的必须相等——同存储同尺寸的
 *  Normal 与 PaperMatte 各取各的数（2026-11-27）；事实行没带 cat3 的（历史包 / 不带柔光的
 *  模拟数据）按通配，保持旧行为。 */
function realSalesOf(head: DimProduct, countryCode: string): Map<string, number> | null {
  if (factSalesWeekly.length === 0) return null;
  const { cat1, cat2 } = effectiveCatsOf(head);
  const cat3 = effectiveCat3Of(head);
  const byWeek = new Map<string, number>();
  let modelCovered = false;
  for (const row of factSalesWeekly) {
    if (row.country_code !== countryCode || row.model_id !== head.model_id) continue;
    modelCovered = true;
    if (row.cat1 === cat1 && row.cat2 === cat2 && (!row.cat3 || row.cat3 === cat3)) {
      byWeek.set(row.week_id, (byWeek.get(row.week_id) ?? 0) + row.qty);
    }
  }
  return modelCovered ? byWeek : null;
}

/**
 * 某型号 × 配置（汇总全部颜色 SKU）在某国的周销量：PSI 真实优先（该型号该国
 * 有销量行即整模型走真实），否则估算。
 * 估算口径只含「该周该配置在该国至少有一条事实行」的周；值为非负整数（台）。
 */
export function volumeOfConfig(modelId: string, romram: string, countryCode: string): Map<string, number> {
  const cacheKey = `${countryCode}|${modelId}|${romram}`;
  const hit = volCache.get(cacheKey);
  if (hit) return hit;
  const out = new Map<string, number>();
  const rows = dimProduct.filter((p) => p.model_id === modelId && normRom(p.romram) === normRom(romram));
  if (rows.length === 0) {
    volCache.set(cacheKey, out);
    return out;
  }
  const head = rows[0];
  // 真实优先：该型号在该国有 PSI 销量行 → 整模型真实口径（真实周独立于价格事实周）
  const real = realSalesOf(head, countryCode);
  if (real) {
    volCache.set(cacheKey, real);
    return real;
  }
  const ladder = tierOrderOf(head.industry);
  const tierCode = tierOf(head, countryCode);
  const share = configShares(modelId, countryCode).get(head.romram) ?? 1;
  const eol = rows.map((r) => r.eol_date).filter((d): d is string => !!d).sort()[0] ?? null;
  // 促销档期平台锚点 = 默认店铺归属平台（未配置回国家默认平台）——与价格取数口径同锚
  const dp = defaultPlatformAnchorOf(countryCode);
  const scale =
    INDUSTRY_BASE[head.industry]
    * tierFactor(ladder.indexOf(tierCode))
    * brandFactor(head.brand)
    * countryFactor(countryCode)
    * share;

  // 首个有事实行的周 = 生命周期 w=0 起点（按全时间周序的下标差计，缺采周也计入 w）
  let firstIdx = -1;
  const weekly: { idx: number; weekId: string; wed: string; rows: FactPriceWeekly[] }[] = [];
  timeRows.forEach((t, idx) => {
    const weekRows: FactPriceWeekly[] = [];
    for (const r of rows) weekRows.push(...factRows(countryCode, r.sku_id, t.week_id));
    if (weekRows.length === 0) return;
    if (firstIdx < 0) firstIdx = idx;
    weekly.push({ idx, weekId: t.week_id, wed: t.week_wed_date, rows: weekRows });
  });
  for (const w of weekly) {
    // 折扣深度：该周事实行里最低 price_local 那行的价格与其 rrp_local（裸机口径：套装行殿后）
    const best = minPriceOfRows(w.rows, (row) => row.price_local);
    const bestPrice = best?.price ?? null;
    // 2026-11-29 审计修复 P1-7：RRP 经可信判定（占位划线价 999 / 9999 → null = 无拉动）。
    // 占位行此前被低价守卫剔除、进不了折扣因子；守卫修正后它们正常参与取最低价，
    // 再读原始 rrp_local 会把 412 MYR 当成 −96% 折扣、估算销量凭空放大到 2.7 倍
    const bestRrp = best ? displayRrpOf(best.row, 'local') : null;
    // 促销档期：周三落在正式区间内才叠深度系数；预热/尾声按阶段系数，不在正式期再叠一层。
    let promo = 1;
    const applicablePromos: PromoWindow[] = [];
    for (const p of dimPromo) {
      if (p.country_code !== countryCode) continue;
      if (p.platforms != null && (dp == null || !p.platforms.includes(dp))) continue;
      applicablePromos.push({ start_date: p.start_date, end_date: p.end_date });
      if (p.start_date <= w.wed && w.wed <= p.end_date) promo = Math.max(promo, promoFactor(p.depth_hint));
    }
    promo *= promoPhaseFactor(promoPhaseOf(w.wed, applicablePromos));
    const noise = volumeNoiseOf(`${countryCode}|${modelId}|${romram}|${w.weekId}`);
    const v =
      scale
      * lifecycleFactor(w.idx - firstIdx, eol != null && w.wed > eol)
      * discountFactor(bestPrice, bestRrp)
      * promo
      * noise;
    out.set(w.weekId, Math.max(0, Math.round(v)));
  }
  volCache.set(cacheKey, out);
  return out;
}

/** 粒度桶销量：周 = 直接取；月/季 = 按周求和；桶内无任何有值周 → null */
export function volumeByBuckets(
  modelId: string,
  romram: string,
  countryCode: string,
  granularity: Granularity,
  bucketIds: string[],
): (number | null)[] {
  const weekly = volumeOfConfig(modelId, romram, countryCode);
  if (granularity === 'week') return bucketIds.map((id) => weekly.get(id) ?? null);
  const field = granularity === 'month' ? ('month_id' as const) : ('quarter_id' as const);
  const sumBy = new Map<string, number>();
  for (const t of timeRows) {
    const v = weekly.get(t.week_id);
    if (v == null) continue;
    sumBy.set(t[field], (sumBy.get(t[field]) ?? 0) + v);
  }
  return bucketIds.map((id) => sumBy.get(id) ?? null);
}
