// ============================================================
// 2026-11-29 审计修复 P2-23：lifecycleDeltaOf（季粒度系列名第二行「生命周期 ±X%」）没接
// 异常价守卫——渠道集不带 modelId、直接取 price_local 最小值、不排除套装、不走
// minPriceOfRows。国家级默认店铺设到含脏行的渠道时（RU W19 批量 iPhone 在
// RU:m-video:独立站 抓成 $6.76），首销季季均被一个脏点拉穿，第二行显示「生命周期 +26198%」。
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
import { buildSeries, lifecycleDeltaOf } from '../aggregate';
import type { SeriesQuery } from '../types';

/** 2026-12-01 数据重构：旧的 RU W19 $6.76 脏行已在清洗里剔除、默认店铺覆盖层退役；
 *  保留「生命周期幅度 = 看板周序列逐季聚合」这条不变量，取 RU 有跨季数据的一个 SKU */
const PRODUCT = dimProduct.find((p) => p.countries.includes('RU') && p.first_week <= '202625' && p.last_week >= '202645'
  && p.industry === 'phone' && !p.is_own)!;
const DIRTY_SKU = PRODUCT.sku_id;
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
    startBucket: dimTime[0].week_id,
    endBucket: dimTime[dimTime.length - 1].week_id,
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

describe('P2-23 · lifecycleDeltaOf 接异常价守卫与看板同口径渠道集', () => {
  it('未配置覆盖：默认口径下与季聚合一致（既有行为不被改坏）', () => {
    const delta = lifecycleDeltaOf([DIRTY_SKU], 'RU');
    const expected = expectedPct();
    expect(delta).not.toBeNull();
    expect(expected).not.toBeNull();
    expect(delta!.pct).toBeCloseTo(expected!, 2);
  });
});
