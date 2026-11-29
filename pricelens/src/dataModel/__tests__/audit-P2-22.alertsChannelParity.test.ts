// ============================================================
// 2026-11-29 审计修复 P2-22：预警引擎取价渠道与看板不一致（配置了产品级默认店铺时）。
// priceForSelection 调 effectiveChannelIds(cc, platform) 不带 modelId——产品级默认店铺
// 覆盖不生效；看板 buildSeries 走 effectiveChannelIds(cc, null, g.modelId)（带 modelId）。
// 代表色按覆盖渠道选（lowestPriceColorSku 自带 modelId）、价格却按默认平台取 →
// 预警报图上根本不存在的周、价格也对不上图上的线。
// 修复：priceForSelection 增 modelId 入参并透传；alerts.ts 三处调用点同步。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

// 本 vitest jsdom 环境：window.localStorage 是 jsdom 的，但源码里的裸标识符 localStorage
// 解析到 Node 全局的实验属性（未带 --localstorage-file 时为 undefined）——桩必须打到
// globalThis 上，defaultShopStore / role 的读写才真的落盘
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
import { buildAlerts, type AlertCfg, type AlertItem } from '../alerts';
import { buildSeries, lowestPriceColorSku, priceForSelection } from '../aggregate';
import { saveDefaultShopOverrides } from '../../state/defaultShopStore';
import type { SeriesQuery } from '../types';

const SCOPE = { countryCode: 'RU', industry: 'phone' } as const;
const MODEL = 'own-huawei-nova-14';
const ROMRAM = '12+256 GB';
const SERIES_KEY = 'own-huawei-nova-14__12+256GB';
/** 产品级默认店铺覆盖：该型号在 RU 固定取 OZON 3P（严格单渠道） */
const OVERRIDE = { 'RU::own-huawei-nova-14': 'RU:ozon:3P' };

/** 阈值压到极小：除首个有价周外每周都触发调价预警，预警价序列 ≡ 取价序列 */
const cfgOf = (platform: AlertCfg['platform']): AlertCfg => ({
  subs: [SERIES_KEY],
  enabled: { 'price-change': true, promo: false, 'platform-gap': false, 'own-gap': false },
  thresholds: { 'price-change': 1e-9, promo: 0, 'platform-gap': 0, 'own-gap': 0 },
  currency: 'usd',
  scope: SCOPE,
  platform,
});

/** 看板同款取数：代表色单 SKU、未选平台（自动口径，产品级覆盖经 modelId 生效） */
const dashboardPrices = (repSkuId: string): Map<string, number> => {
  const q: SeriesQuery = {
    groups: [{ modelId: MODEL, romram: ROMRAM, skuIds: [repSkuId], isOwn: true, platform: null }],
    granularity: 'week',
    startBucket: '202619',
    endBucket: '202648',
    currency: 'usd',
    agg: 'avg',
    scope: SCOPE,
  };
  const series = buildSeries(q);
  expect(series).toHaveLength(1);
  return new Map(series[0].points.filter((p) => p.price != null).map((p) => [p.bucketId, p.price!]));
};

const priceByWeek = (alerts: AlertItem[]): Map<string, number> => new Map(alerts.map((a) => [a.weekId, a.price!]));

afterEach(() => {
  saveDefaultShopOverrides({});
});

describe('P2-22 · 设产品级默认店铺覆盖后，buildAlerts 的价格序列与 buildSeries 逐周相等', () => {
  it('RU nova 14 12+256GB → OZON 3P：预警周 ⊆ 看板有价周，且每周价格逐周相等', () => {
    saveDefaultShopOverrides(OVERRIDE);
    const repSkuId = lowestPriceColorSku(MODEL, ROMRAM, 'RU', 'usd');
    expect(repSkuId).toBeTruthy();
    const dashboard = dashboardPrices(repSkuId!);
    const alerts = buildAlerts(cfgOf(null));
    expect(alerts.length).toBeGreaterThan(5);
    for (const [weekId, price] of priceByWeek(alerts)) {
      expect(dashboard.has(weekId), `${weekId}：预警报了看板上没有价的周`).toBe(true);
      expect(price, `${weekId} 预警价 ≠ 看板价`).toBe(dashboard.get(weekId)!);
    }
    // 反向：看板有价的周，除首周（无前周可比）外都应进入预警链
    const alertWeeks = new Set(alerts.map((a) => a.weekId));
    const dashboardWeeks = [...dashboard.keys()].sort();
    for (const w of dashboardWeeks.slice(1)) expect(alertWeeks.has(w), `${w}：看板有价周没进预警链`).toBe(true);
    expect(alertWeeks.size).toBe(dashboardWeeks.length - 1);
  });

  it('priceForSelection 带 modelId = 覆盖渠道严格取价；不带 modelId 仍是默认平台口径（既有调用方行为不变）', () => {
    const sku = 'own-huawei-nova-14__12-256gb__black';
    const before = priceForSelection(sku, '202619', 'RU', null, 'usd');
    saveDefaultShopOverrides(OVERRIDE);
    // 不带 modelId：默认平台池（336，见 shopCaliber 金测）
    expect(priceForSelection(sku, '202619', 'RU', null, 'usd')?.price).toBeCloseTo(before!.price, 2);
    // 带 modelId：产品级覆盖 → OZON 3P 严格（394.59）
    expect(priceForSelection(sku, '202619', 'RU', null, 'usd', MODEL)?.price).toBeCloseTo(394.59, 2);
    // 显式勾选平台时 modelId 不参与（与 effectiveChannelIds 同语义）
    const ozon = { platforms: ['OZON'], shopIds: [], seller: null };
    expect(priceForSelection(sku, '202619', 'RU', ozon, 'usd', MODEL)?.price).toBe(
      priceForSelection(sku, '202619', 'RU', ozon, 'usd')?.price,
    );
  });

  it('显式勾选平台：覆盖前后的预警逐条不变（modelId 只在未选平台时生效）', () => {
    const baseline = buildAlerts(cfgOf({ platforms: ['OZON'], shopIds: [], seller: null }));
    saveDefaultShopOverrides(OVERRIDE);
    expect(buildAlerts(cfgOf({ platforms: ['OZON'], shopIds: [], seller: null }))).toEqual(baseline);
  });
});
