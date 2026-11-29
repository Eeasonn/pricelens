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

const NEO = 'own-huawei-freebuds-neo__std__black';
const PRO5_GREY = 'own-huawei-freebuds-pro-5__std__grey';
const GT6_BLACK = 'own-huawei-watch-gt-6__41mm__black';
const IPHONE_DIRTY = 'cmp-apple-iphone-16-pro-max__12-256gb__white';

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

describe('P1-7 · 真实内置数据：占位划线价不再进 RRP、也不再吞掉正常价', () => {
  it('MY FreeBuds Neo：rrp=9999 的行（412 / 412 / 426 / 426 / 435）重新出点，RRP 为空', () => {
    const series = buildSeries(weeklyOf('MY', 'own-huawei-freebuds-neo', '—', NEO, 'local'));
    expect(series).toHaveLength(1);
    const got = byWeek(series[0].points.filter((p) => p.price != null));
    expect(got).toEqual({
      '202641': '412/null',
      '202642': '412/null',
      '202644': '426/null',
      '202645': '426/null',
      // 这两周源行 rrp = price（非占位），RRP 照常带出
      '202646': '426/426',
      '202647': '435/435',
      '202648': '435/null',
    });
    // USD 视图同样重新出点
    const usd = byWeek(buildSeries(weeklyOf('MY', 'own-huawei-freebuds-neo', '—', NEO, 'usd'))[0].points.filter((p) => p.price != null));
    expect(Object.keys(usd)).toEqual(['202641', '202642', '202644', '202645', '202646', '202647', '202648']);
    expect(usd['202641']).toBe('101/null');
    expect(usd['202648']).toBe('106/null');
  });

  it('MY FreeBuds Pro 5（灰）：202631 仍带 699，202632（price=678 / rrp=9999）不再带 RRP', () => {
    const series = buildSeries(weeklyOf('MY', 'own-huawei-freebuds-pro-5', '—', PRO5_GREY, 'local'));
    const got = byWeek(series[0].points);
    expect(got['202631']).toBe('678/699');
    expect(got['202632']).toBe('678/null');
    expect(got['202633']).toBe('621/null');
  });

  it('displayRrpOf：占位 RRP → null（本币 / USD 同判）；同 SKU 的非占位行照常带出', () => {
    const placeholder = rowOf(NEO, 'MY', '202641');
    expect(placeholder.price_local).toBe(412);
    expect(placeholder.rrp_local).toBe(9999);
    expect(displayRrpOf(placeholder, 'local')).toBeNull();
    expect(displayRrpOf(placeholder, 'usd')).toBeNull();
    expect(rrpTrustedOf(placeholder)).toBe(false);
    const normal = rowOf(NEO, 'MY', '202646');
    expect(displayRrpOf(normal, 'local')).toBe(425.79);
    expect(rrpTrustedOf(normal)).toBe(true);
  });

  it('rrp_local=9999, price_local=412 的行参与取最低价（修复前被规则 ① 当脏点剔除）', () => {
    const rows = factRows('MY', NEO, '202641');
    expect(rows).toHaveLength(1);
    expect(minPriceOfRows(rows, (r) => displayPriceOf(r, 'local'))?.price).toBe(412);
    expect(minPriceOfRows(rows, (r) => displayPriceOf(r, 'usd'))?.price).toBe(100.73);
  });

  it('真实 999 定价不受影响：SAR Watch GT 6（成交价 699–989 SAR）RRP 照常 = 999 / 266.4', () => {
    const row = rowOf(GT6_BLACK, 'SA', '202638', (r) => r.rrp_local === 999);
    expect(row.price_local).toBe(799);
    expect(rrpTrustedOf(row)).toBe(true);
    expect(displayRrpOf(row, 'local')).toBe(999);
    expect(displayRrpOf(row, 'usd')).toBe(266.4);
    // 系列点同样带 RRP（W38 / W39 两周 Jarir 行 rrp=999）
    const series = buildSeries({
      groups: [{ modelId: 'own-huawei-watch-gt-6', romram: '41mm', skuIds: [GT6_BLACK], isOwn: true, platform: null }],
      granularity: 'week', startBucket: '202637', endBucket: '202640', currency: 'local', agg: 'avg',
      scope: { countryCode: 'SA', industry: 'wearable' },
    });
    const rrp38 = series[0].points.find((p) => p.bucketId === '202638')?.rrp;
    expect(rrp38 === 999 || rrp38 === 799).toBe(true);
  });

  it('真脏点仍被剔除：RU W19 iPhone $6.76（price 与 rrp 同被污染）不进最低价', () => {
    const dirty = factRows('RU', IPHONE_DIRTY, '202619').find((r) => r.price_usd === 6.76)!;
    expect(dirty).toBeDefined();
    expect(dirty.rrp_usd).toBe(6.76);
    const hit = minPriceOfRows(factRows('RU', IPHONE_DIRTY, '202619'), (r) => displayPriceOf(r, 'usd'));
    expect(hit == null || hit.price > 100).toBe(true);
    // 看板序列：W19 不出现 $7 的点
    const series = buildSeries({
      groups: [{ modelId: 'cmp-apple-iphone-16-pro-max', romram: '12+256 GB', skuIds: [IPHONE_DIRTY], isOwn: false, platform: null }],
      granularity: 'week', startBucket: '202619', endBucket: '202619', currency: 'usd', agg: 'avg',
      scope: { countryCode: 'RU', industry: 'phone' },
    });
    const p = series[0].points[0];
    expect(p.price == null || p.price > 100).toBe(true);
  });

  it('模拟销量的折扣拉动不读占位 RRP：MY FreeBuds Neo 估算销量 = 占位行无 RRP 时的估算销量', () => {
    // volumeOfConfig 的折扣拉动 = 1 + 1.8 × (1 − price / rrp)：占位行此前被规则 ① 剔除、
    // 进不了这个因子；P1-7 让占位行正常参与取最低价后，若仍读原始 rrp_local（9999），
    // 412 MYR 的周会被当成 −96% 折扣、估算销量凭空放大到 2.7 倍
    const withPlaceholder = volumeOfConfig('own-huawei-freebuds-neo', '—', 'MY');
    expect(withPlaceholder.size).toBeGreaterThan(0);
    expect(withPlaceholder.get('202641')).toBeGreaterThan(0);
    swapRows(ORIGINAL_ROWS.map((r) => (r.sku_id === NEO && r.country_code === 'MY' && r.rrp_local === 9999 ? { ...r, rrp_local: null } : r)));
    const withoutRrp = volumeOfConfig('own-huawei-freebuds-neo', '—', 'MY');
    expect([...withPlaceholder.entries()]).toEqual([...withoutRrp.entries()]);
  });
});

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
