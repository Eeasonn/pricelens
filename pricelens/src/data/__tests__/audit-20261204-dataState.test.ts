// ============================================================
// 数据与状态层审计修复回归（2026-12-04，E 批）：
//  · E-04 销毛成本：锚日按本地日期取月份（UTC 以西的时区不再把周三 7/1 算进 6 月）；
//  · E-08 RRP 可信判定本币优先：同一个划线价原值在各周汇率不同时判定一致；
//  · E-16 销量来源判定：归一层已数过就不再全表扫描，事实表被直接改动时仍现算；
//  · E-31 静态版价格明细的版本列不再一律写 1。
// 每个用例先 applyDataPack 自己的最小包（形状同 dataPackHardening 的 tinyPack）。
// ============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { gzipSync, strToU8 } from 'fflate';
import { marginCostOf } from '../../dataModel/marginCost';
import { rrpTrustedOf } from '../../dataModel/currency';
import { salesSourceOf } from '../../dataModel/volume';
import { salesSourceTally } from '../../dataModel/salesIngest';
import type { SalesSourceRow, SeriesPoint } from '../../dataModel/types';
import {
  applyDataPack, dimBenchmark, dimChannel, dimFx, dimProduct, dimPromo, dimRegion, dimTier, dimTime,
  factPriceWeekly, factSalesWeekly, type PricelensDataPack,
} from '../index';
import { priceRowsFromFacts } from '../adminApi';

/** 改进程时区（本项目没装 @types/node：从 globalThis 取，不引用 process 全局名） */
const proc = (globalThis as unknown as { process?: { env: Record<string, string | undefined> } }).process;
const setTz = (tz: string | undefined): void => {
  if (!proc) return;
  if (tz) proc.env.TZ = tz;
  else delete proc.env.TZ;
};

const WEEKLY_CHANNEL = dimChannel.find((c) => c.channel_id.startsWith('RU:')) ?? dimChannel[0];

/** 最小合法包：手写 2 行事实（同一 SKU 两周，汇率不同）+ 可选销量行 */
const packOf = (opts: { sales?: PricelensDataPack['sales'] } = {}): PricelensDataPack => {
  const fact = {
    v: 1, weeks: [dimTime[0].week_id, dimTime[1].week_id], skus: [dimProduct[0].sku_id, dimProduct[1].sku_id],
    channels: [WEEKLY_CHANNEL.channel_id],
    dict: { url: ['https://example.test/a'], shot: [''], inst: [null], promo: [null], seller: ['—'] },
    cols: {
      w: [0, 1], s: [0, 0], h: [0, 0], rrp: [2900, 2900], p: [1000, 1000], fx: [100, 80], dd: [null, null],
      da: [null, null], b: [0, 0], inst: [0, 0], promo: [0, 0], url: [0, 0], shot: [0, 0], seller: [0, 0],
      t: ['2026-10-07 10:00', '2026-10-14 10:00'],
    },
  };
  return {
    kind: 'pricelens-data-pack', v: 2, generatedAt: '2026-12-04T00:00:00.000Z', tablesVersion: 'test-e', dims: {
      region: dimRegion, product: dimProduct, channel: dimChannel, time: dimTime, fx: dimFx, promo: dimPromo,
      benchmark: dimBenchmark, tier: dimTier,
    },
    factPackB64: btoa(String.fromCharCode(...gzipSync(strToU8(JSON.stringify(fact))))),
    sales: opts.sales ?? [],
  };
};

const MODEL = dimProduct[0].model_id;
const saleRow = (week: string, psiType: string): SalesSourceRow => ({
  country: 'RU', product: '', modelId: MODEL, category1: '', category2: '', category3: '', periodId: week, qty: 10, psiType,
});

afterEach(() => {
  setTz(undefined);
});

describe('E-04 销毛成本的月份归属不随浏览器时区变', () => {
  const point = (bucketId: string, anchorDate: string, price: number): SeriesPoint => ({
    bucketId, anchorDate, xLabel: bucketId, price, rrp: null, missing: false, offer: null, url: '', shopName: null,
  });
  const input = { modelId: 'own-a', romram: '12+256GB', countryCode: 'MX', bucketIds: ['202626', '202627', '202628'] };

  it('UTC−5 下周三 7 月 1 号的周归 7 月（与 dim_time.month_id 一致）', () => {
    setTz('America/Mexico_City');
    const rows = marginCostOf({
      ...input,
      points: [point('202626', '2026-06-24', 1000), point('202627', '2026-07-01', 900), point('202628', '2026-07-08', 800)],
    });
    expect(rows.map((r) => r?.monthId)).toEqual(['202606', '202607', '202607']);
  });

  it('UTC+8 下结果相同', () => {
    setTz('Asia/Shanghai');
    const rows = marginCostOf({
      ...input,
      points: [point('202626', '2026-06-24', 1000), point('202627', '2026-07-01', 900), point('202628', '2026-07-08', 800)],
    });
    expect(rows.map((r) => r?.monthId)).toEqual(['202606', '202607', '202607']);
  });
});

describe('E-08 RRP 可信判定：同一个划线价原值各周一致', () => {
  it('汇率漂移的两周：划线价 2900 对成交 1000 两周都可信（此前按 USD 比时第二周被误判为虚高）', () => {
    // 成交 1000 / 汇率 100 = $10；1000 / 80 = $12.50 → USD 中位 $11.25，阈值 ×3 = $33.75
    // 划线价 2900 / 80 = $36.25 ≥ 33.75：USD 口径第二周不可信；本币口径 2900 < 3000 两周都可信
    expect(applyDataPack(packOf()).ok).toBe(true);
    expect(factPriceWeekly.length).toBe(2);
    expect(factPriceWeekly.map((r) => r.price_usd)).toEqual([10, 12.5]);
    expect(factPriceWeekly.map((r) => rrpTrustedOf(r))).toEqual([true, true]);
  });

  it('本币口径下确实虚高的划线价（≥ 成交中位 × 3）仍判不可信', () => {
    const pack = packOf();
    expect(applyDataPack(pack).ok).toBe(true);
    // 9000 ≥ 1000 × 3
    expect(rrpTrustedOf({ country_code: factPriceWeekly[0].country_code, sku_id: factPriceWeekly[0].sku_id, rrp_local: 9000, rrp_usd: 90 })).toBe(false);
  });
});

describe('E-16 销量来源判定', () => {
  it('归一层数过的结果直接用；事实表被直接改动（行数对不上）时现算', () => {
    const week = dimTime[2].week_id;
    const applied = applyDataPack(packOf({ sales: [saleRow(week, 'simulated')] }));
    expect(applied.ok).toBe(true);
    expect(factSalesWeekly.length).toBe(1);
    expect(salesSourceTally()?.rows).toBe(1);
    expect(salesSourceOf()).toBe('simulated');
    // 绕过归一层直接往事实表里塞一行没有来源的行 → 行数对不上 → 走现算 → 混合
    factSalesWeekly.push({ ...factSalesWeekly[0], week_id: dimTime[3].week_id, psiType: undefined } as (typeof factSalesWeekly)[number]);
    expect(salesSourceOf()).toBe('mixed');
  });
});

describe('E-31 静态版价格明细的版本列', () => {
  it('事实包不带版本列：版本显示「—」，不再一律写 1', () => {
    expect(applyDataPack(packOf()).ok).toBe(true);
    const rows = priceRowsFromFacts();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r['版本'] === '—')).toBe(true);
  });
});
