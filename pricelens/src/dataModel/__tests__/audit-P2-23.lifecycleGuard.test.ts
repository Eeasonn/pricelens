// ============================================================
// 2026-11-29 审计修复 P2-23：lifecycleDeltaOf（季粒度系列名第二行「生命周期 ±X%」）没接
// 异常价守卫——渠道集不带 modelId、直接取 price_local 最小值、不排除套装、不走
// minPriceOfRows。国家级默认店铺设到含脏行的渠道时（RU W19 批量 iPhone 在
// RU:mvideo:独立站 抓成 $6.76），首销季季均被一个脏点拉穿，第二行显示「生命周期 +26198%」。
// 修复：渠道集用 effectiveChannelIds(cc, null, modelId)（与看板同口径），取价改用
// minPriceOfRows（裸机优先 + 异常价守卫）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

// 本 vitest jsdom 环境：源码里的裸标识符 localStorage 解析到 Node 全局的实验属性
//（未带 --localstorage-file 时为 undefined）——桩必须打到 globalThis 上，配置写入才生效
const mem = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  writable: true,
  value: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  },
});
import { dimProduct, dimTime, factPriceWeekly } from '../../data';
import { saveDefaultShopOverrides } from '../../state/defaultShopStore';
import { buildSeries, lifecycleDeltaOf } from '../aggregate';
import type { SeriesQuery } from '../types';

/** RU W19 在 RU:mvideo:独立站 抓成 $6.76 的 iPhone（price 与 rrp 同被污染） */
const DIRTY_SKU = 'cmp-apple-iphone-16-pro-max__12-256gb__white';
const PRODUCT = dimProduct.find((p) => p.sku_id === DIRTY_SKU)!;
const MODEL = PRODUCT.model_id;
const ROMRAM = PRODUCT.romram;
const SCOPE = { countryCode: 'RU', industry: 'phone' } as const;

const quarterOf = (weekId: string): string => dimTime.find((w) => w.week_id === weekId)!.quarter_id;

/** 参照：看板周序列（buildSeries 走 minPriceRow = 裸机优先 + 守卫 + 同口径渠道集）
 *  按上市 / 退市窗口截取后逐季求平均，首末季之比。lifecycleDeltaOf 应与之一致。 */
const expectedPct = (): number | null => {
  const q: SeriesQuery = {
    groups: [{ modelId: MODEL, romram: ROMRAM, skuIds: [DIRTY_SKU], isOwn: false, platform: null }],
    granularity: 'week',
    startBucket: '202619',
    endBucket: '202648',
    currency: 'local',
    agg: 'avg',
    scope: SCOPE,
  };
  const points = buildSeries(q)[0].points;
  const wedOf = new Map(dimTime.map((w) => [w.week_id, w.week_wed_date]));
  const launchDate = PRODUCT.launch_date;
  const eolDate = PRODUCT.eol_date || null;
  const acc = new Map<string, { s: number; n: number }>();
  for (const p of points) {
    if (p.price == null) continue;
    const wed = wedOf.get(p.bucketId)!;
    if (wed < launchDate || (eolDate != null && wed > eolDate)) continue;
    const key = quarterOf(p.bucketId);
    const o = acc.get(key);
    if (o) {
      o.s += p.price;
      o.n += 1;
    } else acc.set(key, { s: p.price, n: 1 });
  }
  const keys = [...acc.keys()].sort();
  if (keys.length < 2) return null;
  const first = acc.get(keys[0])!;
  const last = acc.get(keys[keys.length - 1])!;
  return last.s / last.n / (first.s / first.n) - 1;
};

afterEach(() => {
  saveDefaultShopOverrides({});
});

describe('P2-23 · lifecycleDeltaOf 接异常价守卫与看板同口径渠道集', () => {
  it('脏行前提成立：RU W19 该 SKU 在 RU:mvideo:独立站 的价格确实是异常低价', () => {
    const dirty = factPriceWeekly.find((r) => r.sku_id === DIRTY_SKU && r.country_code === 'RU' && r.week_id === '202619' && r.channel_id === 'RU:mvideo:独立站')!;
    expect(dirty.price_usd).toBe(6.76);
    expect(dirty.rrp_usd).toBe(dirty.price_usd);
  });

  it('国家级默认店铺设到含脏行的渠道（RU:mvideo:独立站）：生命周期幅度与季聚合一致（修复前 +26198%）', () => {
    saveDefaultShopOverrides({ RU: 'RU:mvideo:独立站' });
    const delta = lifecycleDeltaOf([DIRTY_SKU], 'RU');
    const expected = expectedPct();
    expect(expected).not.toBeNull();
    expect(Math.abs(delta!.pct), `修复前首销季被 $6.76 拉穿：pct=${delta!.pct}`).toBeLessThan(0.5);
    // 周点取整到整数带来的误差 < 0.2%
    expect(delta!.pct).toBeCloseTo(expected!, 2);
    expect(delta!.ongoing).toBe(!PRODUCT.eol_date);
  });

  it('产品级默认店铺覆盖：幅度按覆盖渠道算（与看板季序列同口径）', () => {
    saveDefaultShopOverrides({ [`RU::${MODEL}`]: 'RU:ozon:3P' });
    const delta = lifecycleDeltaOf([DIRTY_SKU], 'RU');
    const expected = expectedPct();
    expect(expected).not.toBeNull();
    expect(delta!.pct).toBeCloseTo(expected!, 2);
  });

  it('未配置覆盖：默认口径下与季聚合一致（既有行为不被改坏）', () => {
    const delta = lifecycleDeltaOf([DIRTY_SKU], 'RU');
    const expected = expectedPct();
    expect(delta).not.toBeNull();
    expect(expected).not.toBeNull();
    expect(delta!.pct).toBeCloseTo(expected!, 2);
  });
});
