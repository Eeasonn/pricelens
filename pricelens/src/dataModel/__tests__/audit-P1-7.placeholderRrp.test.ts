// ============================================================
// 2026-11-29 审计修复 P1-7：占位划线价（999 / 9999 / 99999）既原样进入 RRP 与折扣率
// （−93%），又触发低价守卫规则 ①（p < rrp × 5%）把正常价整行剔除成「缺采」。
// 口径：RRP ≥ 该 SKU × 国家成交价中位的 3 倍 → 不可信 RRP（全 9 串不单独作规则——
// SAR Watch GT 6 的 999 是真实定价）。displayRrpOf 对不可信 RRP 返回 null；
// implausiblyLowRow 规则 ① 只在行内 RRP 可信时生效；规则 ②（ref_price_usd）不变。
// 真机事实（内置数据）：
//  · MY FreeBuds Neo（Shopee 3P）W41=412 / W42=412 / W44=426 / W45=426 / W48=435
//    （这些行 rrp=9999）此前被剔除成缺采，修完后重新出点且不带 RRP；
//  · MY FreeBuds Pro 5（灰）202631: 678 / 699、202632: 678 / rrp=9999 → 202632 不再带 RRP；
//  · SAR Watch GT 6：rrp=999 与成交价（699–989 SAR）同量级 → 照常带出；
//  · RU W19 iPhone $6.76（price 与 rrp 同被污染）仍被规则 ② 剔除。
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
import { factPriceWeekly } from '../../data';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import { buildSeries, factRows, minPriceOfRows } from '../aggregate';
import { volumeOfConfig } from '../volume';
import { displayPriceOf, displayRrpOf, rrpTrustedOf } from '../currency';
import type { FactPriceWeekly, SeriesQuery } from '../types';

const NEO = 'own-huawei-freebuds-neo__std__x';
const PRO5_GREY = 'own-huawei-freebuds-pro-5__std__x';
const GT6_BLACK = 'own-huawei-watch-gt-6__41mm__x';
const IPHONE_DIRTY = 'cmp-apple-iphone-16-pro-max__12-256gb__x';

const rowOf = (sku: string, cc: string, week: string, pick: (r: FactPriceWeekly) => boolean = () => true): FactPriceWeekly =>
  factPriceWeekly.find((r) => r.sku_id === sku && r.country_code === cc && r.week_id === week && pick(r))!;

const weeklyOf = (cc: string, modelId: string, romram: string, sku: string, currency: 'local' | 'usd'): SeriesQuery => ({
  groups: [{ modelId, romram, skuIds: [sku], isOwn: true, platform: null }],
  granularity: 'week',
  startBucket: '202619',
  endBucket: '202648',
  currency,
  agg: 'avg',
  scope: { countryCode: cc, industry: 'audio' },
});

const byWeek = (points: { bucketId: string; price: number | null; rrp: number | null }[]): Record<string, string> =>
  Object.fromEntries(points.map((p) => [p.bucketId, `${p.price}/${p.rrp}`]));

// ---- 受控事实行：原位置换（applyDataPack 同款：引用不变、内容置换、广播重建事件） ----
const ORIGINAL_ROWS = factPriceWeekly.slice();
const mkRow = (overrides: Partial<FactPriceWeekly> & Pick<FactPriceWeekly, 'sku_id' | 'week_id'>): FactPriceWeekly => ({
  country_code: 'ZZ',
  channel_id: 'ZZ:test:3P',
  seller: 'Test',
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

// 2026-12-01 数据重构：真实数据里的占位划线价行（rrp=9999 等）已在清洗时整行剔除
// （见新旧对账报告「划线价虚高整行剔除」），原「真实内置数据」锚点不再存在；
// 判定规则本身由下方受控事实行用例覆盖。

describe('P1-7 · 受控事实行：成交价中位口径与守卫规则 ① 的前提', () => {
  const sku = (id: string, prices: number[], rrpOf: (price: number, i: number) => number | null, week = '202619'): FactPriceWeekly[] =>
    prices.map((price, i) => mkRow({
      sku_id: id, week_id: week, channel_id: `ZZ:shop:${i}`,
      price_local: price, rrp_local: rrpOf(price, i), price_usd: price, rrp_usd: rrpOf(price, i),
    }));

  it('RRP ≥ 成交价中位 × 3 → 不可信；< 3 倍 → 可信（边界：恰为 3 倍算不可信）', () => {
    swapRows([
      ...sku('s-at-3x', [100, 100, 300], () => null),
      mkRow({ sku_id: 's-at-3x', week_id: '202619', channel_id: 'ZZ:x', price_local: 100, price_usd: 100, rrp_local: 300, rrp_usd: 300 }),
      mkRow({ sku_id: 's-under-3x', week_id: '202619', channel_id: 'ZZ:x', price_local: 100, price_usd: 100, rrp_local: 299, rrp_usd: 299 }),
    ]);
    expect(displayRrpOf(mkRow({ sku_id: 's-at-3x', week_id: '202620', channel_id: 'ZZ:y', price_local: 100, rrp_local: 300, rrp_usd: 300 }), 'local')).toBeNull();
    expect(displayRrpOf(mkRow({ sku_id: 's-under-3x', week_id: '202620', channel_id: 'ZZ:y', price_local: 100, rrp_local: 299, rrp_usd: 299 }), 'usd')).toBe(299);
  });

  it('成交价中位：偶数个取中间两值的平均（与服务端 median_of 同式）', () => {
    swapRows(sku('s-even', [100, 200], () => null));
    // 中位 = 150：449 可信、450 不可信
    expect(rrpTrustedOf(mkRow({ sku_id: 's-even', week_id: '202619', channel_id: 'ZZ:x', rrp_local: 449 }))).toBe(true);
    expect(rrpTrustedOf(mkRow({ sku_id: 's-even', week_id: '202619', channel_id: 'ZZ:x', rrp_local: 450 }))).toBe(false);
  });

  it('行内没有 USD 值时按本币中位判；SKU × 国家没有任何成交价可参照时按可信处理（无从判定，维持原口径）', () => {
    swapRows([
      mkRow({ sku_id: 's-local-only', week_id: '202619', channel_id: 'ZZ:a', price_local: 412, rrp_local: 9999 }),
      mkRow({ sku_id: 's-local-only', week_id: '202620', channel_id: 'ZZ:a', price_local: 426, rrp_local: null }),
      mkRow({ sku_id: 's-local-only', week_id: '202621', channel_id: 'ZZ:a', price_local: 435, rrp_local: null }),
    ]);
    expect(displayRrpOf(mkRow({ sku_id: 's-local-only', week_id: '202622', channel_id: 'ZZ:b', price_local: 412, rrp_local: 9999 }), 'local')).toBeNull();
    expect(displayRrpOf(mkRow({ sku_id: 's-no-facts', week_id: '202619', channel_id: 'ZZ:b', price_local: 1, rrp_local: 9999 }), 'local')).toBe(9999);
    // 脏行（零 / 负价）不进中位
    swapRows([
      mkRow({ sku_id: 's-zero', week_id: '202619', channel_id: 'ZZ:a', price_local: 0, price_usd: 0 }),
      mkRow({ sku_id: 's-zero', week_id: '202620', channel_id: 'ZZ:a', price_local: 100, price_usd: 100 }),
      mkRow({ sku_id: 's-zero', week_id: '202621', channel_id: 'ZZ:a', price_local: 100, price_usd: 100 }),
    ]);
    expect(rrpTrustedOf(mkRow({ sku_id: 's-zero', week_id: '202622', channel_id: 'ZZ:b', rrp_local: 299, rrp_usd: 299 }))).toBe(true);
  });

  it('守卫规则 ① 只在 RRP 可信时生效：占位 RRP 的正常价留下；RRP 可信时的超低价仍剔除', () => {
    swapRows(sku('s-mixed', [390, 400, 410], (p) => p)); // 中位 400、各行 rrp = price
    const placeholder = mkRow({ sku_id: 's-mixed', week_id: '202619', channel_id: 'ZZ:x', price_local: 412, price_usd: 412, rrp_local: 9999, rrp_usd: 9999 });
    expect(minPriceOfRows([placeholder], (r) => displayPriceOf(r, 'local'))?.price).toBe(412);
    // 10 < 400 × 5%：RRP（400，与成交价中位同量级）可信 → 规则 ① 照常剔除
    const dirtyLow = mkRow({ sku_id: 's-mixed', week_id: '202619', channel_id: 'ZZ:y', price_local: 10, price_usd: 10, rrp_local: 400, rrp_usd: 400 });
    expect(rrpTrustedOf(dirtyLow)).toBe(true);
    expect(minPriceOfRows([dirtyLow], (r) => displayPriceOf(r, 'local'))).toBeNull();
    expect(minPriceOfRows([dirtyLow, placeholder], (r) => displayPriceOf(r, 'local'))?.price).toBe(412);
  });

  it('数据包置换后索引重建：同一行在不同事实包下的可信判定随包变化', () => {
    const probe = mkRow({ sku_id: 's-swap', week_id: '202619', channel_id: 'ZZ:x', price_local: 100, price_usd: 100, rrp_local: 250, rrp_usd: 250 });
    swapRows(sku('s-swap', [100, 100, 100], () => null)); // 中位 100：250 < 300 可信
    expect(rrpTrustedOf(probe)).toBe(true);
    swapRows(sku('s-swap', [50, 60, 70], () => null)); // 中位 60：250 ≥ 180 不可信
    expect(rrpTrustedOf(probe)).toBe(false);
    expect(displayRrpOf(probe, 'usd')).toBeNull();
  });
});
