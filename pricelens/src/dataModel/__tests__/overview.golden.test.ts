// 国家总览矩阵金测（2026-12-01 9 表数据版）：锚定档位结构 / 排序 / 代表 SKU / 竞品映射 / 币种 / 平台口径。
// 作用域 = RU / phone（DEFAULT_DATA_SCOPE）。锚点优先从 factPriceWeekly / 维表独立直算；
// 钉死的数字均注明来源（dim_product.ref_price_usd / dim_benchmark / fact 最低价行）。
import { describe, expect, it } from 'vitest';
import { dimBenchmark, dimChannel, dimProduct, dimTime, dimTier, factPriceWeekly } from '../../data';
import { buildOverviewMatrix, lifecycleDeltaOf, TIER_LABELS, tierOrderOf } from '../aggregate';
import { DEFAULT_DATA_SCOPE } from '../scope';

const CC = 'RU';
const bands = buildOverviewMatrix('usd', undefined, null, DEFAULT_DATA_SCOPE);
const flatModels = bands.flatMap((b) => b.models);
const findModel = (modelId: string) => flatModels.find((m) => m.modelId === modelId)!;

/** fact 直算：某 SKU 某周在某平台集合内的最低 price_usd（与 latestOf 的取价口径同源、独立实现） */
function minUsdPriceAt(skuId: string, weekId: string, platform: string | null): number | null {
  const channels = dimChannel.filter((c) => c.country_code === CC && (platform == null || c.platform === platform));
  const ids = new Set(channels.map((c) => c.channel_id));
  const vals = factPriceWeekly
    .filter((r) => r.sku_id === skuId && r.week_id === weekId && ids.has(r.channel_id) && r.price_usd != null)
    .map((r) => r.price_usd!);
  return vals.length ? Math.min(...vals) : null;
}

describe('buildOverviewMatrix 金测', () => {
  it('档位带：完整覆盖 phone 阶梯（真实数据六档全有产品），顺序 = 阶梯高 → 低', () => {
    expect(bands.map((b) => b.tierCode)).toEqual([...tierOrderOf('phone')].reverse());
    expect(bands.map((b) => b.tierCode)).toEqual(['1000+', '800-1000', '600-800', '400-600', '200-400', '<200']);
    expect(bands.every((b) => b.models.length > 0)).toBe(true); // 空档不输出
  });

  it('各带型号数锚点（RU phone 实况：我司 20 + 竞品 94 = 114 型号全覆盖；2026W50 已发布看板版）', () => {
    // 已发布看板层分国档位分布：1000+ 38 / 800-1000 11 / 600-800 7 / 400-600 23 / 200-400 27 / <200 8
    expect(bands.map((b) => b.models.length)).toEqual([38, 11, 7, 23, 27, 8]);
    expect(flatModels.filter((m) => m.isOwn)).toHaveLength(20);
    expect(flatModels.filter((m) => !m.isOwn)).toHaveLength(94);
    // 覆盖完备：矩阵型号数 = 维表中 RU 有事实行的 phone 型号数
    const ruPhoneModels = new Set(
      dimProduct.filter((p) => p.industry === 'phone' && p.countries.includes(CC)).map((p) => p.model_id),
    );
    expect(flatModels).toHaveLength(ruPhoneModels.size);
  });

  it('带内按上市参考价（ref_price_usd）降序：1000+ 首位等于最高参考价型号，首位我司 = Mate XT', () => {
    const top = bands[0].models;
    const expectedTop = [...top].sort((a, b) => (b.launchPriceUsd - a.launchPriceUsd) || a.modelName.localeCompare(b.modelName))[0];
    expect(top[0].modelName).toBe(expectedTop.modelName); // 参考价 = 划线价中位（虚高划线价不进）
    const expectedRef = Math.max(
      ...dimProduct
        .filter((p) => p.model_name === top[0].modelName && p.countries.includes(CC))
        .map((p) => p.ref_price_usd)
        .filter((v): v is number => v != null),
    );
    expect(top[0].launchPriceUsd).toBe(expectedRef);
    expect(top.find((m) => m.isOwn)!.modelName).toBe('Mate XT');
    // 排序不变量：launchPriceUsd 降序，同价按名称字典序
    for (let i = 1; i < top.length; i++) {
      expect(top[i - 1].launchPriceUsd).toBeGreaterThanOrEqual(top[i].launchPriceUsd);
      if (top[i - 1].launchPriceUsd === top[i].launchPriceUsd) {
        expect(top[i - 1].modelName.localeCompare(top[i].modelName)).toBeLessThanOrEqual(0);
      }
    }
  });

  it('Pura 90s Pro Max 12+256（RU 默认我司机型）：行现价降序、代表色行价格锚定最新周 DNS 真实最低价', () => {
    const pura = findModel('own-huawei-pura-90s-pro-max');
    expect(pura.isOwn).toBe(true);
    expect(pura.rows.map((r) => r.romram)).toEqual(['12+512GB', '12+256GB']); // 现价降序（1142 > 1021）
    const row = pura.rows[1];
    expect(row.skuId).toBe('own-huawei-pura-90s-pro-max__12-256gb__x'); // 默认渠道最低价色
    expect(row.asOfWeek).toBe('202650'); // 2026W50 批次最新采数周
    expect(row.price).toBe(minUsdPriceAt(row.skuId, '202650', 'DNS'));
    expect(row.rrp).toBeGreaterThanOrEqual(row.price!);
    expect(row.discountPct).toBeLessThanOrEqual(0);
    expect(row.colors).toHaveLength(1); // 9 表数据不记颜色：同配置只有一个 SKU（次要配置为空）
    expect(row.points).toHaveLength(dimTime.length); // 序列 = dim_time 全周（缺采 = null 点）
    expect(row.maxV!).toBeCloseTo(Math.max(...row.points.map((p) => p.price).filter((v): v is number => v != null)), 6);
    expect(row.minV!).toBeCloseTo(Math.min(...row.points.map((p) => p.price).filter((v): v is number => v != null)), 6);
    // 与 fact 直算同源
    expect(row.price).toBe(minUsdPriceAt(row.skuId, row.asOfWeek!, 'DNS'));
  });

  it('竞品映射：Pura 90s Pro Max = 对标表 RU 全量配置（每品牌严格 1 对 1，主竞品在前）；映射与 dim_benchmark 一致', () => {
    const pura = findModel('own-huawei-pura-90s-pro-max');
    const benchRows = dimBenchmark.filter((b) => b.country_code === CC && b.own_model_id === 'own-huawei-pura-90s-pro-max');
    expect(benchRows.length).toBeGreaterThan(0);
    // 2026-12-07：每个我司配置 × 每个竞品品牌严格 1:1（不出现同品牌多型号/多规格重复）
    const seenUnitBrand = new Set<string>();
    for (const b of benchRows) {
      const k = `${b.own_romram}__${b.competitor_sku_id.split('-')[1] ?? ''}`;
      expect(seenUnitBrand.has(k), `同品牌重复对标 ${k}`).toBe(false);
      seenUnitBrand.add(k);
    }
    expect(pura.comps[0].primary).toBe(true);
    // 独立直算：comp 集合 = RU 矩阵中该型号的全部竞品 SKU；ownRomrams = 映射到的我司配置并集
    expect(new Set(pura.comps.map((c) => c.skuId))).toEqual(new Set(benchRows.map((b) => b.competitor_sku_id)));
    for (const c of pura.comps) {
      expect(c.ownRomrams).toEqual(
        [...new Set(benchRows.filter((b) => b.competitor_sku_id === c.skuId).map((b) => b.own_romram))].sort(),
      );
    }
    // 竞品行带 SKU 清单：含自身代表 SKU
    const c0 = pura.comps[0];
    expect(c0.colors.length).toBeGreaterThanOrEqual(1);
    expect(c0.colors.some((c) => c.skuId === c0.skuId)).toBe(true);
  });

  it('matrix-only（2026-11-10 Eason）：矩阵未覆盖的型号（如 FR / 音频无对标款）竞品列表为空数组；benchmark 入参可整体置空', () => {
    // 自动匹配层退役：矩阵没有映射行的型号不从「他国同款 + 同档 ±35%」补竞品（dim_benchmark 全为 source=matrix）
    expect(new Set(dimBenchmark.map((b) => b.source))).toEqual(new Set(['matrix']));
    // 无矩阵对标行（如 FR 的 nova 14 Pro）经 matrix 构建时不产生自动竞品
    expect(dimBenchmark.filter((b) => b.country_code === 'FR' && b.own_model_id === 'own-huawei-nova-14-pro')).toEqual([]);
    // benchmark 入参整体置空 → 全部型号竞品为空
    const empty = buildOverviewMatrix('usd', [], null, DEFAULT_DATA_SCOPE);
    expect(empty.flatMap((b) => b.models).every((m) => m.comps.length === 0)).toBe(true);
  });

  it('生命周期（模型全 SKU 口径）：等于 lifecycleDeltaOf 独立计算；真实数据口径为「首销季 → 末季季均折后价(本币)」', () => {
    // 取有跨季数据的我司型号逐个对账
    const own = flatModels.filter((m) => m.isOwn && m.lifecyclePct != null);
    expect(own.length).toBeGreaterThan(0);
    for (const m of own) {
      const allSkuIds = dimProduct.filter((p) => p.model_id === m.modelId).map((p) => p.sku_id);
      expect(m.lifecyclePct).toBe(lifecycleDeltaOf(allSkuIds, CC)!.pct);
    }
    // 2026-12-04 审计 F-66：此前这里断言 Pura 90s Pro Max「没有生命周期」，那是时间匹配表「季」列
    // 9 行错位（W36–W40 被记成 Q4）造成的假象——它在 RU 默认平台从 W39 起有价，W39 / W40 属
    // Q3、之后属 Q4，跨季成立。季列改正后它有了生命周期，且季度取值须与周三日期一致。
    const pura = findModel('own-huawei-pura-90s-pro-max');
    expect(pura.lifecyclePct).toBeGreaterThan(0);
    expect(dimTime.find((w) => w.week_id === '202639')!.quarter_id).toBe('2026Q3');
    expect(dimTime.find((w) => w.week_id === '202641')!.quarter_id).toBe('2026Q4');
    // 竞品型号不出生命周期
    expect(findModel('cmp-apple-iphone-17-pro').lifecyclePct).toBeNull();
  });

  it('币种自洽：₽ 口径 = USD 口径 × 行内汇率', () => {
    const rub = buildOverviewMatrix('local', undefined, null, DEFAULT_DATA_SCOPE);
    const usdRow = findModel('own-huawei-pura-90s-pro-max').rows[1];
    const rubRow = rub.flatMap((b) => b.models).find((m) => m.modelId === 'own-huawei-pura-90s-pro-max')!.rows[1];
    expect(rubRow.price).toBe(77999); // 2026W50 批次 fact price_local 直读（本币不折算）
    const fxRow = factPriceWeekly.find(
      (r) => r.sku_id === usdRow.skuId && r.week_id === String(usdRow.asOfWeek) && r.channel_id === 'RU:dns',
    )!;
    expect(rubRow.price!).toBe(Math.round(usdRow.price! * fxRow.fx)); // 行内汇率折算往返自洽（锚 usdRow 自身 asOfWeek，随数据刷新稳健）
  });

  it('确定性：同币种两次调用逐字节一致', () => {
    expect(JSON.stringify(buildOverviewMatrix('usd', undefined, null, DEFAULT_DATA_SCOPE))).toBe(
      JSON.stringify(buildOverviewMatrix('usd', undefined, null, DEFAULT_DATA_SCOPE)),
    );
  });

  it('平台筛选进矩阵口径 = 真实平台最低价（无因子）：Mate X7 16+512 该 Mvideo 低于默认 DNS', () => {
    const rowOf = (m: ReturnType<typeof buildOverviewMatrix>) =>
      m.flatMap((b) => b.models).find((x) => x.modelId === 'own-huawei-mate-x7')!.rows[0]; // 16+512GB
    const dns = rowOf(buildOverviewMatrix('usd', undefined, null, DEFAULT_DATA_SCOPE)); // 缺省 = RU 默认平台 DNS
    const mv = rowOf(buildOverviewMatrix('usd', undefined, { platforms: ['M.Video'], shopIds: [] }, DEFAULT_DATA_SCOPE));
    const all = rowOf(
      buildOverviewMatrix('usd', undefined, { platforms: ['DNS', 'M.Video'], shopIds: [] }, DEFAULT_DATA_SCOPE),
    );
    expect(dns.price).toBe(minUsdPriceAt('own-huawei-mate-x7__16-512gb__x', dns.asOfWeek!, 'DNS'));
    expect(mv.price).toBe(minUsdPriceAt('own-huawei-mate-x7__16-512gb__x', mv.asOfWeek!, 'M.Video'));
    expect(dns.price!).not.toBe(mv.price!); // 两平台按各自真实最新在架价直取，无固定因子序
    // 多平台并选取渠道内最低价：并集 = 两平台最小
    expect(all.price).toBe(Math.min(dns.price!, mv.price!));
    // RRP 随行（真实抓取：各渠道行自带 rrp_local）——DNS 官网价=成交价 1 588.52；
    // Mvideo 划线价 159 999₽/84.04 = 1 903.84，成交价 131 999₽ → 折扣率 <0
    expect(dns.rrp).toBeGreaterThan(0);
    expect(mv.rrp).toBeGreaterThan(0);
    // 迷你图同长，数值随平台不同
    expect(mv.points.length).toBe(dns.points.length);
    expect(mv.points.some((p, i) => p.price !== dns.points[i].price)).toBe(true);
  });

  it('TIER_LABELS 跨产业平铺（dim_tier 全部档位），tierOrderOf(phone) 为六档阶梯', () => {
    expect(tierOrderOf('phone')).toEqual(['<200', '200-400', '400-600', '600-800', '800-1000', '1000+']);
    const allCodes = new Set(Object.values(dimTier.ladders).flat());
    expect(Object.keys(TIER_LABELS).sort()).toEqual([...allCodes].sort());
    expect(TIER_LABELS['1000+']).toBe('旗舰 · $1000+');
  });

  it('作用域：不支持的国家恒空；SA（另一启用国）可出矩阵', () => {
    expect(buildOverviewMatrix('usd', undefined, null, { countryCode: 'CN', industry: 'phone' })).toEqual([]);
    const sa = buildOverviewMatrix('usd', undefined, null, { countryCode: 'SA', industry: 'phone' });
    expect(sa.length).toBeGreaterThan(0);
    expect(sa.flatMap((b) => b.models).every((m) => m.isOwn || m.modelId.includes('cmp-'))).toBe(true);
  });
});
