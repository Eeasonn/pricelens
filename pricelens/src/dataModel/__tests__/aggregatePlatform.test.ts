// ============================================================
// aggregate 平台/店铺口径 + 本币汇率注册（2026-10-20 真实数据版）：
// - 真实数据无平台因子：shopName = 所选渠道的显示名 · 店铺，取价 = 渠道集合内最低在架价；
// - 参考汇率已删（fact 行内汇率）：getFxRate() = 当前国家本币的最新 per-USD 中位数。
// 锚点均从 factPriceWeekly / dimChannel 独立直算，随数据重生成自动对齐。
// 第一百六十轮：平台口径下沉到每组——显式勾选随组传入。2026-11-17 Eason 推翻
// 第一百六十二轮「自动 = 全渠道每周动态最低价」：组缺省 = 默认锚严格取价
//（产品级默认店铺覆盖 → dim_default_channel 预填主店 → 默认平台渠道集），
// 每周都从同一锚取价不跨平台漂移；badge = 「自动」+ 锚渠道集。
// ============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { dimChannel, dimProduct, factPriceWeekly, latestPerUsd } from '../../data';
import { buildSeries, effectiveChannelIds } from '../aggregate';
import { getFxRate, getLocalCurrency, setLocalCurrencyByCountry } from '../../state/fx';
import { perUsdOf } from '../../chart/PriceTrend/helpers';

// HUAWEI nova 14 12+256GB（黑）：RU 同时有 DNS 与 OZON(3P) 行，是「渠道选择改取价」的锚 SKU。
// （RU 默认我司机型 Pura 90s Pro Max 仅有 DNS 行，改用 nova 14 覆盖多渠道口径。）
const anchorSku = dimProduct.find((p) => p.sku_id === 'own-huawei-nova-14__12-256gb__x')!;
const ANCHOR_WEEK = '202640'; // 该周 fact：DNS 28999₽ / OZON 3P 22099₽（行内汇率 85.45）

const baseQuery = {
  scope: { countryCode: 'RU', industry: 'phone' } as const,
  groups: [{ modelId: anchorSku.model_id, romram: anchorSku.romram, skuIds: [anchorSku.sku_id], isOwn: true }],
  granularity: 'week' as const,
  startBucket: ANCHOR_WEEK,
  endBucket: ANCHOR_WEEK,
  currency: 'usd' as const,
  agg: 'avg' as const,
};

/** fact 直算：某渠道集合内最低 price_usd（与 aggregate 的 minPriceRow 同口径、独立实现） */
function minUsdPrice(skuId: string, weekId: string, channelIds: string[]): number | null {
  const set = new Set(channelIds);
  const vals = factPriceWeekly
    .filter((r) => r.sku_id === skuId && r.week_id === weekId && set.has(r.channel_id) && r.price_usd != null)
    .map((r) => r.price_usd!);
  return vals.length ? Math.min(...vals) : null;
}

const channelsOfPlatform = (platform: string): string[] =>
  dimChannel.filter((c) => c.country_code === 'RU' && c.platform === platform).map((c) => c.channel_id);

describe('aggregate platform/source口径', () => {
  it('来源文案跟随渠道选择：缺省 = 该国默认平台（DNS），显式 OZON / 单渠道 shopId 各随其渠道', () => {
    const pt = (platform: { platforms: string[]; shopIds: [] | string[] } | null) =>
      buildSeries({ ...baseQuery, groups: baseQuery.groups.map((g) => ({ ...g, platform })) })[0].points[0];

    // 缺省 = 自动（2026-11-17 默认锚口径）：每周取默认锚渠道集内最低价（RU =
    // dim_default_channel 预填主店 DNS 独立站），badge.platforms = 锚平台集；
    // label = 最新有价周的实际取数平台（自动态不显示「自动」）。
    const autoSeries = buildSeries({ ...baseQuery })[0];
    const anchorChannels = effectiveChannelIds('RU', null, anchorSku.model_id);
    expect(anchorChannels).toEqual(['RU:dns']); // 国家默认锚 = 预填主店
    const anchorPlatforms = [...new Set(dimChannel.filter((c) => anchorChannels.includes(c.channel_id)).map((c) => c.platform))];
    const channelById = new Map(dimChannel.map((c) => [c.channel_id, c]));
    const lastPriced = [...autoSeries.points].reverse().find((p) => p.price != null)!;
    const bestRow = factPriceWeekly
      .filter((r) => r.country_code === 'RU' && r.sku_id === anchorSku.sku_id && r.week_id === lastPriced.bucketId && r.price_usd != null && !r.bundle && anchorChannels.includes(r.channel_id))
      .sort((a, b) => a.price_usd! - b.price_usd!)[0];
    const lastPlatform = channelById.get(bestRow.channel_id)!.platform;
    expect(autoSeries.channelBadge).toEqual({ label: lastPlatform, auto: true, platforms: anchorPlatforms });
    // 首点价 = 该周默认锚内最低价（fact 直算对拍）
    expect(autoSeries.points[0].price).toBe(Math.round(minUsdPrice(anchorSku.sku_id, ANCHOR_WEEK, anchorChannels)!));
    // 显式 OZON → 该平台最低价行（3P 渠道）文案以 OZON 开头（卖家名 UNREADABLE 不冗余，带出）
    expect(pt({ platforms: ['OZON'], shopIds: [] })!.shopName).toMatch(/^OZON/);
    // 勾到具体渠道（channel_id）→ 同渠道文案
    expect(pt({ platforms: [], shopIds: ['RU:dns'] })!.shopName).toBe('DNS');
    // 多平台并选取最低在架价：OZON 3P 22 099₽ < DNS 28 999₽ → 取价店铺随最低价渠道
    const union = pt({ platforms: ['DNS', 'OZON'], shopIds: [] })!;
    const expectUsd = minUsdPrice(anchorSku.sku_id, ANCHOR_WEEK, [...channelsOfPlatform('DNS'), ...channelsOfPlatform('OZON')]);
    expect(union.price).toBe(Math.round(expectUsd!));
    expect(union.shopName).toBe(pt({ platforms: ['OZON'], shopIds: [] })!.shopName);
  });

  it('自动 = 默认锚每周严格取价（渠道名恒主店，不跨平台漂移）；显式勾选压过自动且 label 为平台名', () => {
    const s = buildSeries({ ...baseQuery })[0];
    const anchorChannels = effectiveChannelIds('RU', null, anchorSku.model_id);
    // 每个有价点 = 该周默认锚内最低价；渠道名恒锚主店（2026-11-17：不再随全渠道漂移）
    for (let i = 0; i < s.points.length; i++) {
      const pt = s.points[i];
      const wk = pt.bucketId;
      const expectV = minUsdPrice(anchorSku.sku_id, wk, anchorChannels);
      if (expectV == null) {
        expect(pt.price).toBeNull();
        continue;
      }
      expect(pt.price).toBe(Math.round(expectV));
      const nameById = new Map(dimChannel.map((c) => [c.channel_id, c.display_name]));
      const bestCh = anchorChannels
        .map((id) => ({ id, v: minUsdPrice(anchorSku.sku_id, wk, [id]) }))
        .filter((x) => x.v != null)
        .sort((a, b) => a.v! - b.v!)[0];
      expect(pt.channelName).toBe(nameById.get(bestCh.id));
    }
    // 显式勾选（哪怕更高价渠道）压过自动；label = 平台名（第一百六十二轮）
    const dns = buildSeries({
      ...baseQuery,
      groups: baseQuery.groups.map((g) => ({ ...g, platform: { platforms: ['DNS'], shopIds: [] } })),
    })[0];
    expect(dns.channelBadge).toEqual({ label: 'DNS', auto: false, platforms: ['DNS'] });
  });

  it('取价 = 渠道集合内真实最低在架价（无平台因子）：单平台选择锚到 fact 直算', () => {
    const dns = buildSeries({ ...baseQuery, groups: baseQuery.groups.map((g) => ({ ...g, platform: { platforms: ['DNS'], shopIds: [] } })) })[0].points[0];
    const ozon = buildSeries({ ...baseQuery, groups: baseQuery.groups.map((g) => ({ ...g, platform: { platforms: ['OZON'], shopIds: [] } })) })[0].points[0];
    expect(dns!.price).toBe(Math.round(minUsdPrice(anchorSku.sku_id, ANCHOR_WEEK, channelsOfPlatform('DNS'))!));
    expect(ozon!.price).toBe(Math.round(minUsdPrice(anchorSku.sku_id, ANCHOR_WEEK, channelsOfPlatform('OZON'))!));
    // 锚周真实数据：OZON 明显低于 DNS（202640：22099₽ vs 28999₽），不应再有任何固定因子序
    expect(ozon!.price!).toBeLessThan(dns!.price!);
  });
});

describe('reference FX getter', () => {
  afterEach(() => {
    setLocalCurrencyByCountry('RU'); // 还原模块级本币注册，避免跨用例污染
  });

  it('getFxRate() = 当前国家本币的最新 per-USD（dim_fx 最新月中位数）；不再是可保存的用户参考汇率', () => {
    setLocalCurrencyByCountry('RU');
    // 83.305556 = dim_fx RUB 202612 per_usd（最新月，打包时按已发布看板价格表行内汇率取中位数；2026W50 批次）
    expect(getLocalCurrency()).toBe('RUB');
    expect(getFxRate()).toBe(latestPerUsd('RUB'));
    expect(getFxRate()).toBe(83.21); // 2026W51 发布后，12 月 RUB 事实行汇率中位数

    // 图表 perUsd 锚定与 FX 注册同源：local → 当前本币 per-USD；usd → 1
    expect(perUsdOf('local')).toBe(getFxRate());
    expect(perUsdOf('usd')).toBe(1);

    // 国家切换 → 本币注册随之切换（FiltersProvider 的行为）
    setLocalCurrencyByCountry('SA');
    expect(getFxRate()).toBe(latestPerUsd('SAR'));
    expect(getFxRate()).toBeCloseTo(3.75, 2); // SAR pegged ~3.75
  });

  it('USD 折算恒为行内汇率，不随本币注册变化：切国前后同一查询 USD 值逐字节一致', () => {
    setLocalCurrencyByCountry('RU');
    const dnsGroup = baseQuery.groups.map((g) => ({ ...g, platform: { platforms: ['DNS'], shopIds: [] } }));
    const usdBefore = buildSeries({ ...baseQuery, currency: 'usd', groups: dnsGroup })[0].points[0].price;
    const localBefore = buildSeries({ ...baseQuery, currency: 'local', groups: dnsGroup })[0].points[0].price;
    setLocalCurrencyByCountry('SA'); // 只改展示态，不得影响数据层折算
    expect(buildSeries({ ...baseQuery, currency: 'usd', groups: dnsGroup })[0].points[0].price).toBe(usdBefore);
    expect(buildSeries({ ...baseQuery, currency: 'local', groups: dnsGroup })[0].points[0].price).toBe(localBefore);
    // 本币锚点：nova 14 12+256 DNS @202640 = 28 999 ₽（fact price_local 直读）
    expect(localBefore).toBe(28999);
  });
});
