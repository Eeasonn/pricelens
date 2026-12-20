// ============================================================
// 2026-11-29 审计修复 P1-6：多版本（多颜色）组的折扣率口径错位——组价是各 SKU 最低价
// 的均值，分母却取「组内最低价那一款」的划线价，能把 0% 折扣显示成「溢价」。
// 修复口径：组 RRP = 与价格同一批行的逐 SKU RRP 均值（每个 SKU 该周最低价行的
// displayRrpOf；只统计有可信 RRP 的 hit）；桶内取最后一个有值周；单 SKU 行为不变；
// 最低价行无 RRP 时回退扫非套装行的兜底保留。
// 2026-12-01 数据重构：SKU = 型号 × 配置 × 次要配置（颜色不再采集）；次要配置不指定（skuIds 空 =
// 整配置）时每周取最低价（交接说明 §1），用户显式多选时仍按逐 SKU 均值（本修复的口径）。
// 探针事实（内置数据，2026-12-14 清洗 Band 11 空材质后切至双材质真实款 Watch GT 6 Pro）：
// AR Mercado Libre Watch GT 6 Pro W42——46mm 标准款 419,999 / 707,999、46mm titanium 款 549,999 / 873,999。
// ============================================================
// @vitest-environment jsdom
// （jsdom 取数层读配置需要 localStorage——装内存桩，与 monthlyFacts.test.ts 同款）
import { afterEach, describe, expect, it } from 'vitest';

if (typeof window.localStorage !== 'object') {
  const map = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, String(value)); },
      removeItem: (key: string) => { map.delete(key); },
      clear: () => { map.clear(); },
      key: (index: number) => [...map.keys()][index] ?? null,
      get length() { return map.size; },
    },
  });
}
import { dimProduct, dimRegion, factPriceWeekly } from '../../data';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import { buildSeries } from '../aggregate';
import type { FactPriceWeekly, SeriesQuery } from '../types';

const MODEL = 'own-huawei-watch-gt-6-pro';
const WHITE = 'own-huawei-watch-gt-6-pro__46mm__x';
const BLACK = 'own-huawei-watch-gt-6-pro__46mm-titanium__x';
/** 显式勾 Mercado Libre 整平台 */
const ML = { platforms: ['Mercado Libre'], shopIds: [], seller: null };

const query = (country: 'AR' | 'FR', skuIds: string[], granularity: 'week' | 'month', startBucket: string, endBucket: string, currency: 'local' | 'usd'): SeriesQuery => ({
  groups: [{ modelId: MODEL, romram: '46mm', skuIds, isOwn: true, platform: country === 'AR' ? ML : { platforms: ['Amazon'], shopIds: [], seller: null } }],
  granularity,
  startBucket,
  endBucket,
  currency,
  agg: 'avg',
  scope: { countryCode: country, industry: 'wearable' },
});
const frQuery = (skuIds: string[], granularity: 'week' | 'month', startBucket: string, endBucket: string, currency: 'local' | 'usd'): SeriesQuery =>
  query('FR', skuIds, granularity, startBucket, endBucket, currency);

const cellOf = (q: SeriesQuery, bucketId: string): { price: number | null; rrp: number | null } => {
  const series = buildSeries(q);
  expect(series).toHaveLength(1);
  const point = series[0].points.find((p) => p.bucketId === bucketId);
  expect(point).toBeDefined();
  return { price: point!.price, rrp: point!.rrp };
};

describe('P1-6 · 真实内置数据：AR Mercado Libre Watch GT 6 Pro W42', () => {
  it('显式多选两款：组价 = 两款均值、组 RRP = 同一批行的 RRP 均值', () => {
    expect(cellOf(query('AR', [WHITE, BLACK], 'week', '202642', '202642', 'local'), '202642')).toEqual({ price: 484999, rrp: 790999 });
  });

  it('2026-12-10 扁平化后材质已拼入配置：romram="46mm" 仅命中标准款，titanium 归属独立配置', () => {
    expect(cellOf(query('AR', [], 'week', '202642', '202642', 'local'), '202642')).toEqual({ price: 419999, rrp: 707999 });
  });

  it('单 SKU 行为不变', () => {
    expect(cellOf(query('AR', [WHITE], 'week', '202642', '202642', 'local'), '202642')).toEqual({ price: 419999, rrp: 707999 });
    expect(cellOf(query('AR', [BLACK], 'week', '202642', '202642', 'local'), '202642')).toEqual({ price: 549999, rrp: 873999 });
  });
});

// ---- 受控事实行（原位置换 + 广播重建事件，applyDataPack 同款） ----
const ORIGINAL_ROWS = factPriceWeekly.slice();
const mkRow = (overrides: Partial<FactPriceWeekly> & Pick<FactPriceWeekly, 'sku_id' | 'week_id'>): FactPriceWeekly => ({
  country_code: 'FR',
  channel_id: 'FR:amazon',
  seller: 'Amazon',
  rrp_local: null,
  price_local: null,
  fx: 1,
  rrp_usd: null,
  price_usd: null,
  discount_display: null,
  discount_actual: null,
  bundle: false,
  installment: null,
  promo_text: null,
  url: '',
  screenshot: '',
  crawled_at: '',
  crawl_status: 'ok',
  ...overrides,
});
const swapRows = (rows: FactPriceWeekly[]): void => {
  factPriceWeekly.length = 0;
  for (const r of rows) factPriceWeekly.push(r);
  window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
};

afterEach(() => {
  swapRows(ORIGINAL_ROWS);
});

describe('P1-6 · 受控事实行：组 RRP 的桶内规则', () => {
  it('只统计有可信 RRP 的 hit：一色有 RRP、一色没有 → 组 RRP = 有 RRP 那款的均值，价格仍是两色均值', () => {
    swapRows([
      mkRow({ sku_id: WHITE, week_id: '202642', price_local: 24, price_usd: 24, rrp_local: 24, rrp_usd: 24 }),
      mkRow({ sku_id: BLACK, week_id: '202642', price_local: 30, price_usd: 30 }),
    ]);
    expect(cellOf(frQuery([WHITE, BLACK], 'week', '202642', '202642', 'local'), '202642')).toEqual({ price: 27, rrp: 24 });
  });

  it('逐 SKU RRP 与价格同一批行：组价 = (24 + 30) / 2、组 RRP = (20 + 30) / 2', () => {
    swapRows([
      mkRow({ sku_id: WHITE, week_id: '202642', price_local: 24, price_usd: 24, rrp_local: 20, rrp_usd: 20 }),
      mkRow({ sku_id: BLACK, week_id: '202642', price_local: 30, price_usd: 30, rrp_local: 30, rrp_usd: 30 }),
    ]);
    expect(cellOf(frQuery([WHITE, BLACK], 'week', '202642', '202642', 'local'), '202642')).toEqual({ price: 27, rrp: 25 });
  });

  it('每个 SKU 取自己「最低价行」的 RRP：同 SKU 多行时不是最小 RRP、也不是任意行的 RRP', () => {
    swapRows([
      mkRow({ sku_id: WHITE, week_id: '202642', channel_id: 'FR:amazon', seller: 'A', price_local: 24, price_usd: 24, rrp_local: 24, rrp_usd: 24 }),
      mkRow({ sku_id: WHITE, week_id: '202642', channel_id: 'FR:amazon', seller: 'B', price_local: 28, price_usd: 28, rrp_local: 19, rrp_usd: 19 }),
      mkRow({ sku_id: BLACK, week_id: '202642', channel_id: 'FR:amazon', seller: 'A', price_local: 30, price_usd: 30, rrp_local: 35, rrp_usd: 35 }),
      mkRow({ sku_id: BLACK, week_id: '202642', channel_id: 'FR:amazon', seller: 'B', price_local: 26, price_usd: 26, rrp_local: 50, rrp_usd: 50 }),
    ]);
    // 白取 24 那行（rrp 24）、黑取 26 那行（rrp 50）：price = 25、rrp = 37
    expect(cellOf(frQuery([WHITE, BLACK], 'week', '202642', '202642', 'local'), '202642')).toEqual({ price: 25, rrp: 37 });
  });

  it('月桶：取桶内最后一个有值周的组 RRP', () => {
    swapRows([
      mkRow({ sku_id: WHITE, week_id: '202640', price_local: 24, price_usd: 24, rrp_local: 30, rrp_usd: 30 }),
      mkRow({ sku_id: BLACK, week_id: '202640', price_local: 30, price_usd: 30, rrp_local: 40, rrp_usd: 40 }),
      mkRow({ sku_id: WHITE, week_id: '202641', price_local: 24, price_usd: 24, rrp_local: 24, rrp_usd: 24 }),
      mkRow({ sku_id: BLACK, week_id: '202641', price_local: 30, price_usd: 30, rrp_local: 30, rrp_usd: 30 }),
      mkRow({ sku_id: WHITE, week_id: '202643', price_local: 24, price_usd: 24, rrp_local: 22, rrp_usd: 22 }),
      mkRow({ sku_id: BLACK, week_id: '202643', price_local: 30, price_usd: 30, rrp_local: 26, rrp_usd: 26 }),
    ]);
    // 202610 = W40..W44：末个有值周 W43 → rrp = (22 + 26) / 2 = 24
    expect(cellOf(frQuery([WHITE, BLACK], 'month', '202610', '202610', 'local'), '202610')).toEqual({ price: 27, rrp: 24 });
  });

  it('兜底保留：最低价行都没有 RRP 时回退扫非套装行（仍取最后有值）', () => {
    swapRows([
      mkRow({ sku_id: WHITE, week_id: '202642', channel_id: 'FR:amazon', seller: 'A', price_local: 24, price_usd: 24 }),
      mkRow({ sku_id: WHITE, week_id: '202642', channel_id: 'FR:amazon', seller: 'B', price_local: 28, price_usd: 28, rrp_local: 20, rrp_usd: 20 }),
      mkRow({ sku_id: BLACK, week_id: '202642', channel_id: 'FR:amazon', seller: 'A', price_local: 30, price_usd: 30 }),
    ]);
    // 两色最低价行都无 RRP → 回退扫到白 28 那行的 20
    expect(cellOf(frQuery([WHITE, BLACK], 'week', '202642', '202642', 'local'), '202642')).toEqual({ price: 27, rrp: 20 });
  });
});

describe('P1-6 · 真实内置数据全量：我司产品「价格高于 RRP」的点数', () => {
  it('周粒度 × 全部启用国家 × 本币：回到个位数（审计修复前 821）', () => {
    const enabled = new Set(dimRegion.filter((r) => r.enabled).map((r) => r.country_code));
    const groups = new Map<string, { cc: string; industry: string; modelId: string; romram: string; skus: string[] }>();
    for (const p of dimProduct) {
      if (!p.is_own || !['phone', 'tablet', 'wearable', 'audio'].includes(p.industry)) continue;
      for (const cc of p.countries) {
        if (!enabled.has(cc)) continue;
        const key = `${cc}|${p.model_id}|${p.romram}|${p.industry}`;
        const g = groups.get(key) ?? { cc, industry: p.industry, modelId: p.model_id, romram: p.romram, skus: [] };
        g.skus.push(p.sku_id);
        groups.set(key, g);
      }
    }
    let points = 0;
    const over: string[] = [];
    for (const g of groups.values()) {
      const series = buildSeries({
        groups: [{ modelId: g.modelId, romram: g.romram, skuIds: g.skus, isOwn: true, platform: null }],
        granularity: 'week',
        startBucket: '202619',
        endBucket: '202648',
        currency: 'local',
        agg: 'avg',
        scope: { countryCode: g.cc, industry: g.industry as SeriesQuery['scope']['industry'] },
      })[0];
      if (!series) continue;
      for (const p of series.points) {
        if (p.price == null || p.rrp == null) continue;
        points += 1;
        if (p.price > p.rrp) over.push(`${g.cc} ${series.key} ${p.bucketId}: ${p.price}/${p.rrp}`);
      }
    }
    // 留在个位数；把仍高于 RRP 的点如实列出，便于数据侧逐条核对
    expect(over.length, `仍高于 RRP 的点：${over.join('；')}`).toBeLessThan(10);
    expect(points).toBeGreaterThan(1000);
  });
});
