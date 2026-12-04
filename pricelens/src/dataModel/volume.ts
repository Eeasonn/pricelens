// ============================================================
// 销量取数层（2026-12-01，Eason：「删掉（前端销量估算），未来全部按后端销量接入」）。
// 销量只来自数据包 sales（销量表）：某型号某国存在销量行 → 按配置维度（cat1 / cat2 按 effectiveCatsOf、
// cat3 按 effectiveCat3Of 解析，与销量事实同键）逐周求和；该国无该型号销量行 → 空 Map（图上不出量，
// 不再估算）。真实口径下销量周独立于价格事实周。
//   - 月 / 季 = 桶内周求和；桶内无任何有值周 → null；
//   - 结果为非负整数（台）；不随平台 / 币种变化。
// 历史：第 112 轮（2026-10-21）起的「产业基准 × 档位 × 品牌 × 国家 × 配置份额 × 生命周期 × 折扣 × 促销 ×
// 微扰」估算口径整体移除——品牌系数 / 国家系数这类写死参数与 Eason 的硬约束冲突（系统里不留针对
// 具体品牌 / 国家的逻辑）。hash01 保留给 dataModel/marginCost 的确定性微扰用。
// ============================================================
import { dimProduct, dimTime, factSalesWeekly } from '../data';
import { salesSourceTally } from './salesIngest';
import type { DimProduct, Granularity } from './types';
import { effectiveCat3Of, effectiveCatsOf } from './salesIngest';
import { CONFIG_CHANGED_EVENT } from '../state/lplKeys';

const normRom = (s: string): string => s.replace(/\s+/g, '');

// 时间维快照（2026-11-19：数据包置换后随 CONFIG_CHANGED_EVENT 重建）
let timeRows: typeof dimTime = [...dimTime].sort((a, b) => (a.week_id < b.week_id ? -1 : a.week_id > b.week_id ? 1 : 0));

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

// ---------------- 销量口径标注 ----------------

/** 当前销量口径：'psi-weekly' = 已接入 PSI 真实销量；'simulated' = 已接入的销量全部是模拟数据；
 *  'mixed' = 真实与模拟并存；'none' = 没有任何销量行（图上不出量）。页面脚注 / 悬停说明据此显性标注。
 *  2026-11-26 修：此前只判断「有无销量数据」，模拟销量（PSI Type = simulated）会被标成「PSI 真实」。 */
export type SalesSource = 'none' | 'psi-weekly' | 'simulated' | 'mixed';

/** 行级来源类型是否属于模拟数据（PSI Type 原文：simulated / sim / mock / 模拟） */
export function isSimulatedPsiType(psiType?: string | null): boolean {
  const t = (psiType || '').trim().toLowerCase();
  return t.includes('sim') || t.includes('mock') || t.includes('模拟');
}

export function salesSourceOf(): SalesSource {
  if (factSalesWeekly.length === 0) return 'none';
  // 归一层（normalizeSalesRows）已经把来源数过：行数与首末行都对得上就直接用（2026-12-04 审计 E-16：
  // 图每次渲染都调本函数，此前每次扫全表 9 万多行）；对不上（有人直接改了事实表）才现算
  const tally = salesSourceTally();
  if (tally && tally.rows === factSalesWeekly.length
    && tally.first === (factSalesWeekly[0]?.psiType ?? null) && tally.last === (factSalesWeekly[factSalesWeekly.length - 1]?.psiType ?? null)) {
    if (tally.tainted === 0) return 'psi-weekly';
    return tally.pureSimulated === factSalesWeekly.length ? 'simulated' : 'mixed';
  }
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

/** 口径徽标文案。真实 = PSI；其余沿用既定的「模拟」字样；没有销量行不出徽标。 */
export function salesSourceBadge(source: SalesSource = salesSourceOf()): string {
  if (source === 'psi-weekly') return 'PSI';
  if (source === 'none') return '';
  return source === 'mixed' ? '混合' : '模拟';
}

/** 口径说明短语（悬停提示 / 说明弹层用）。 */
export function salesSourceNote(source: SalesSource = salesSourceOf()): string {
  if (source === 'psi-weekly') return 'PSI 真实销量';
  if (source === 'simulated') return '模拟销量，非真实销量';
  if (source === 'mixed') return '真实与模拟销量混合，请按来源核对';
  if (source === 'none') return '没有接入销量数据';
  return '';
}

const volCache = new Map<string, Map<string, number>>();

// 数据包置换后缓存整包失效（2026-11-19：applyDataPack 换数据后照旧查旧会沿旧包取数）。
// node 测试环境无 window，守卫跳过。
if (typeof window !== 'undefined') {
  window.addEventListener(CONFIG_CHANGED_EVENT, () => {
    volCache.clear();
    timeRows = [...dimTime].sort((a, b) => (a.week_id < b.week_id ? -1 : a.week_id > b.week_id ? 1 : 0));
  });
}

/** 后端销量（销量表）：该型号在该国存在销量行 → 返回本配置维度的周求和 Map；完全无销量行 → 空 Map。
 *  同维度不同 info（颜色 / 联网等）的配置共享同一销量（Eason 2026-11-17 口径）。
 *  cat3（平板柔光）是配置维度而非 info：事实行带了 cat3 的必须相等——同存储同尺寸的
 *  Normal 与 PaperMatte 各取各的数（2026-11-27）；事实行没带 cat3 的（不带柔光的模拟数据）按通配。 */
function salesOf(head: DimProduct, countryCode: string): Map<string, number> {
  const byWeek = new Map<string, number>();
  if (factSalesWeekly.length === 0) return byWeek;
  const { cat1, cat2 } = effectiveCatsOf(head);
  const cat3 = effectiveCat3Of(head);
  for (const row of factSalesWeekly) {
    if (row.country_code !== countryCode || row.model_id !== head.model_id) continue;
    if (row.cat1 === cat1 && row.cat2 === cat2 && (!row.cat3 || row.cat3 === cat3)) {
      byWeek.set(row.week_id, (byWeek.get(row.week_id) ?? 0) + row.qty);
    }
  }
  return byWeek;
}

/**
 * 某型号 × 配置（汇总全部颜色 SKU）在某国的周销量：只取销量表里的数；没有就是空（不估算）。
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
  const sales = salesOf(rows[0], countryCode);
  volCache.set(cacheKey, sales);
  return sales;
}

/** 粒度桶销量：周 = 直接取；月 / 季 = 按周求和；桶内无任何有值周 → null */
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
