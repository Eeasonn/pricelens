import { describe, expect, it } from 'vitest';
import { dimProduct, dimTime } from '../../data';
import { lowestPriceColorSku, lowestPriceColorSkuAnyChannel } from '../../dataModel/aggregate';
import { representativeSkuOf } from '../mainSelection';
import { isBucketId, normalizePlatformSelection, platformUrlParamsOf, productSelectionOfSeriesKey, readUrlOverrides } from '../urlSync';
import { setCurrentCountry } from '../currentScope';
import type { PlatformSelection } from '../filtersTypes';

// 第一百一十七轮：URL 主分析参数（main，旧名 own 兼容）不再限华为——
// 主分析/对比是用户指定的角色，任意品牌都可通过链接进入。
// 第一百二十三轮：按档位主体模式退役，旧链接的 m=tier / t= 参数静默忽略
// （readUrlOverrides 不再解析；readUrlOverrides 依赖 window，Node 金测
// 无法注入 location，故此处不覆盖该分支——解析层已无档位字段可写）。
// 第一百二十五轮：解析 main 时按链接自带的国家取代表色 SKU（此前按持久化国家，
// 跨国链接在该国无价即把主品整个丢掉）。
describe('合法日期范围', () => {
  it('分享链接在看板和销量表使用相同的 ISO 周规则', () => {
    expect(isBucketId('202553', 'week')).toBe(false);
    expect(isBucketId('202653', 'week')).toBe(true);
    expect(isBucketId('999952', 'week')).toBe(false);
    expect(isBucketId('202612', 'month')).toBe(true);
    expect(isBucketId('202613', 'month')).toBe(false);
    expect(isBucketId('0000Q1', 'quarter')).toBe(false);
  });
});

describe('series key selection', () => {
  it('resolves any-brand series keys (main analysis is role, not identity)', () => {
    const competitor = dimProduct.find((p) => !p.is_own)!;
    const key = `${competitor.sku_id.split('__')[0]}__${competitor.romram.replace(/\s+/g, '')}`;
    expect(productSelectionOfSeriesKey(key)?.modelId).toBe(competitor.sku_id.split('__')[0]);
  });

  it('returns null for unknown model or romram (hand-edited links are ignored)', () => {
    expect(productSelectionOfSeriesKey('cmp-not-exist__12256')).toBeNull();
    expect(productSelectionOfSeriesKey('no-separator')).toBeNull();
  });

  it('链接自带国家时按该国取代表色：只在非 RU 国家有数据的产品，缺省国家（RU）解析会丢、显式传国家能还原', () => {
    const foreign = dimProduct.find(
      (p) => !p.countries.includes('RU') && p.countries.length > 0 && lowestPriceColorSku(p.model_id, p.romram, p.countries[0]) != null,
    )!;
    expect(foreign).toBeDefined();
    const key = `${foreign.model_id}__${foreign.romram.replace(/\s+/g, '')}`;
    expect(productSelectionOfSeriesKey(key)).toBeNull();
    const sel = productSelectionOfSeriesKey(key, foreign.countries[0]);
    expect(sel?.modelId).toBe(foreign.model_id);
    expect(sel?.romram).toBe(foreign.romram);
    expect(sel?.skuIds[0].startsWith(`${foreign.model_id}__`)).toBe(true);
  });

  // 2026-11-29 审计修复 P2-11：南非（锁月国家）的周度事实被整体滤掉，lowestPriceColorSku
  // 在 ZA 恒为 null——ZA 的 main= 此前永远解析不出来（回落默认产品：分享链接不带产品、
  // 预警跳转带不出产品）。现 ZA 走月度事实选 SKU（已发布 PASS + 有价的行对应的颜色）。

});

// ---------------- 平台/店铺单选归一（筛选器选到「某平台下的某个店铺」） ----------------
// readUrlOverrides 只读 window.location.search（Node 金测无 location），
// 用最小伪 window 注入 search 串验证 plat=/shop= 的单选归一读写。
function withWindowSearch<T>(search: string, fn: () => T): T {
  const g = globalThis as { window?: unknown };
  const prev = g.window;
  g.window = { location: { search } };
  try {
    return fn();
  } finally {
    if (prev === undefined) delete g.window;
    else g.window = prev;
  }
}

describe('platform/shop single-select normalization', () => {
  it('normalizePlatformSelection：店铺级保留渠道 id 且 platforms 必须清空，多平台取第一个，空选/null = 默认口径', () => {
    // 店铺（渠道）级：保留 channel_id、platforms 清空——数据层 effectiveChannelIds
    // 为并集规则（platforms 命中即整平台渠道入池），店铺级残留 platforms 会放大口径
    expect(normalizePlatformSelection({ platforms: [], shopIds: ['RU:ozon'] })).toEqual({
      platforms: [],
      shopIds: ['RU:ozon'],
      seller: null,
    });
    // 旧多选持久化：platforms 多值 → 取第一个（平台级兼容），shopIds 清空
    const multi: PlatformSelection = { platforms: ['OZON', 'DNS'], shopIds: [] };
    expect(normalizePlatformSelection(multi)).toEqual({ platforms: ['OZON'], shopIds: [] });
    // platforms 与 shopIds 同存（2026-11-14 店铺级恢复）：plat= 恰为店铺归属平台
    // → 纯店铺级（platforms 清空，不放大成整平台口径）
    expect(normalizePlatformSelection({ platforms: ['OZON'], shopIds: ['RU:ozon'] })).toEqual({
      platforms: [],
      shopIds: ['RU:ozon'],
      seller: null,
    });
    // plat= 为店铺归属平台之外的显式平台 → 混合并集原样保留（effectiveChannelIds
    // = DNS 全渠道 ∪ 该店铺，R5 并集语义由数据层承担）
    expect(normalizePlatformSelection({ platforms: ['DNS'], shopIds: ['RU:ozon'] })).toEqual({
      platforms: ['DNS'],
      shopIds: ['RU:ozon'],
      seller: null,
    });
    // 空选 / null → null（= 默认口径）；多值渠道取第一个。越界/未知渠道 id 保留原值，
    // 国家校验交给 applyScopeDefaults 的 platformSelectionValidFor（越界回落默认口径）
    expect(normalizePlatformSelection({ platforms: [], shopIds: [] })).toBeNull();
    expect(normalizePlatformSelection(null)).toBeNull();
    expect(normalizePlatformSelection({ platforms: [], shopIds: ['XX:ghost:1P', 'junk'] })).toEqual({
      platforms: [],
      shopIds: ['XX:ghost:1P'],
      seller: null,
    });
  });

  it('readUrlOverrides：shop= 解析为单渠道口径（platforms 为空，不再映射平台）', () => {
    const out = withWindowSearch('?c=RU&shop=RU:ozon', () => readUrlOverrides());
    expect(out.filters.platform).toEqual({ platforms: [], shopIds: ['RU:ozon'], seller: null });
  });

  it('readUrlOverrides：旧多值链接 plat=OZON,DNS 全量读入（R7-M1 多平台不取一）', () => {
    const out = withWindowSearch('?c=RU&plat=OZON,DNS', () => readUrlOverrides());
    expect(out.filters.platform).toEqual({ platforms: ['OZON', 'DNS'], shopIds: [] });
  });

  it('readUrlOverrides：plat 与 shop 同存——plat= 恰为店铺归属平台 → 纯店铺级；异平台 → 混合并集', () => {
    // plat=OZON = RU:ozon 所属平台 → 纯店铺级（platforms 清空）
    const pure = withWindowSearch('?c=RU&plat=OZON&shop=RU:ozon', () => readUrlOverrides());
    expect(pure.filters.platform).toEqual({ platforms: [], shopIds: ['RU:ozon'], seller: null });
    // plat=DNS ≠ RU:ozon 所属平台（OZON）→ 混合并集原样保留
    const mixed = withWindowSearch('?c=RU&plat=DNS&shop=RU:ozon', () => readUrlOverrides());
    expect(mixed.filters.platform).toEqual({ platforms: ['DNS'], shopIds: ['RU:ozon'], seller: null });
  });

  it('readUrlOverrides：未带平台参数时不产生 platform 覆写', () => {
    const out = withWindowSearch('?c=RU&cur=usd', () => readUrlOverrides());
    expect(out.filters.platform).toBeUndefined();
  });
});

// ---------------- 卖家（seller）细化（第一百四十一轮） ----------------
describe('seller-level platform selection', () => {
  it('normalizePlatformSelection：单渠道保留 seller，多渠道/平台级/空串剥除', () => {
    expect(normalizePlatformSelection({ platforms: [], shopIds: ['RU:ozon'], seller: 'Epicenter Huawei Store' })).toEqual({
      platforms: [],
      shopIds: ['RU:ozon'],
      seller: 'Epicenter Huawei Store',
    });
    // 多渠道（旧多值兼容）：卖家无处附着，剥除
    expect(normalizePlatformSelection({ platforms: [], shopIds: ['RU:ozon', 'RU:ozon'], seller: 'X' })).toEqual({
      platforms: [],
      shopIds: ['RU:ozon'],
      seller: null,
    });
    // 平台级：剥除
    expect(normalizePlatformSelection({ platforms: ['OZON'], shopIds: [], seller: 'X' })).toEqual({
      platforms: ['OZON'],
      shopIds: [],
    });
    // 空串 = 未选卖家
    expect(normalizePlatformSelection({ platforms: [], shopIds: ['RU:ozon'], seller: '' })?.seller ?? null).toBeNull();
  });

  it('platformUrlParamsOf：店铺级带 seller，平台级/未选恒 null', () => {
    expect(platformUrlParamsOf({ platforms: [], shopIds: ['RU:ozon'], seller: 'Epicenter' })).toEqual({
      plat: 'OZON',
      shop: 'RU:ozon',
      seller: 'Epicenter',
      ctype: null,
    });
    expect(platformUrlParamsOf({ platforms: [], shopIds: ['RU:ozon'] })).toEqual({
      plat: 'OZON',
      shop: 'RU:ozon',
      seller: null,
      ctype: null,
    });
    expect(platformUrlParamsOf({ platforms: ['DNS'], shopIds: [] }).seller).toBeNull();
  });

  it('readUrlOverrides：seller= 仅与 shop= 同存时读入；无 shop 静默忽略', () => {
    const ok = withWindowSearch('?c=RU&shop=RU:ozon&seller=Epicenter', () => readUrlOverrides());
    expect(ok.filters.platform).toEqual({ platforms: [], shopIds: ['RU:ozon'], seller: 'Epicenter' });
    const noShop = withWindowSearch('?c=RU&plat=OZON&seller=Epicenter', () => readUrlOverrides());
    expect(noShop.filters.platform).toEqual({ platforms: ['OZON'], shopIds: [] });
  });
});

describe('platform/shop url params write', () => {
  it('platformUrlParamsOf：店铺级写 plat+shop（平台由维表反查），平台级只写 plat，未选两者皆空', () => {
    // 店铺级：plat 从 dimChannel 反查（RU:ozon → OZON）
    expect(platformUrlParamsOf({ platforms: [], shopIds: ['RU:ozon'] })).toEqual({ plat: 'OZON', shop: 'RU:ozon', seller: null, ctype: null });
    // 仅平台级（旧兼容）：只写 plat=（2026-11-17：ctype= 类型子集新键，未选恒 null 删键）
    expect(platformUrlParamsOf({ platforms: ['DNS'], shopIds: [] })).toEqual({ plat: 'DNS', shop: null, seller: null, ctype: null });
    // 未选：全键 null（写侧删键）
    expect(platformUrlParamsOf(null)).toEqual({ plat: null, shop: null, seller: null, ctype: null });
    expect(platformUrlParamsOf({ platforms: [], shopIds: [] })).toEqual({ plat: null, shop: null, seller: null, ctype: null });
    // 维表查不到的渠道 id：按三段式 id 的平台段兜底反查
    expect(platformUrlParamsOf({ platforms: [], shopIds: ['XX:ghost:1P'] })).toEqual({ plat: 'ghost', shop: 'XX:ghost:1P', seller: null, ctype: null });
    // 平台级 + 类型子集（2026-11-17「平台、类型、店铺」筛选器）：ctype= 逗号序列化
    expect(platformUrlParamsOf({ platforms: ['OZON'], shopIds: [], types: ['3P', '独立站'] })).toEqual({
      plat: 'OZON', shop: null, seller: null, ctype: '3P,独立站',
    });
  });
});

// ---------------- 时间范围 / 价格显示 / 汇总口径入链（第一百三十八轮） ----------------
// rs/re = 手动范围（读入即退出自适应）；pt = 价格显示（d/r/dr）；agg = avg/min。
// 分享链接带全取数上下文，参数不合法静默忽略。
describe('range / priceTypes / agg url params', () => {
  it('rs/re 形状合法且有序 → 固定范围 + 退出自适应（链接范围 = 手动范围语义）', () => {
    const out = withWindowSearch('?c=RU&rs=202619&re=202636', () => readUrlOverrides());
    expect(out.filters.rangeStart).toBe('202619');
    expect(out.filters.rangeEnd).toBe('202636');
    expect(out.filters.adaptive).toBe(false);
  });

  it('季桶 id（YYYYQn）可读（数据之外的端点收进数据全集）；范围倒挂 / 形状非法静默忽略（不写 adaptive）', () => {
    const ok = withWindowSearch('?rs=2026Q1&re=2026Q3', () => readUrlOverrides());
    // 2026-12-04 审计修复 E-25：数据全集从 2026 年第 2 季开始，第 1 季收不进来 → 起点收到 2026Q2
    expect(ok.filters.rangeStart).toBe('2026Q2');
    expect(ok.filters.rangeEnd).toBe('2026Q3');
    const inverted = withWindowSearch('?rs=202640&re=202610', () => readUrlOverrides());
    expect(inverted.filters.rangeStart).toBeUndefined();
    expect(inverted.filters.adaptive).toBeUndefined();
    const ugly = withWindowSearch('?rs=abc&re=202640', () => readUrlOverrides());
    expect(ugly.filters.rangeStart).toBeUndefined();
    expect(ugly.filters.adaptive).toBeUndefined();
  });

  it('pt=d/r/dr 三态与 agg=avg/min 读入；非法值忽略', () => {
    expect(withWindowSearch('?pt=dr&agg=min', () => readUrlOverrides()).filters).toMatchObject({
      priceTypes: { discounted: true, rrp: true },
      agg: 'min',
    });
    expect(withWindowSearch('?pt=d', () => readUrlOverrides()).filters.priceTypes).toEqual({ discounted: true, rrp: false });
    expect(withWindowSearch('?pt=r', () => readUrlOverrides()).filters.priceTypes).toEqual({ discounted: false, rrp: true });
    const bad = withWindowSearch('?pt=x&agg=max', () => readUrlOverrides());
    expect(bad.filters.priceTypes).toBeUndefined();
    expect(bad.filters.agg).toBeUndefined();
  });

  // 2026-11-29 审计修复 P2-1：跟随态下筛选条照样写当前生效窗口 rs/re（图表把近段窗口
  // 写回状态），读侧此前见到 rs/re 就置 adaptive=false，刷新一次「跟随」就变「固定」。
  // 现写侧带跟随标记 ad=1；读侧 ad=1 → 跟随，只有 rs/re 没有 ad → 固定（老链接不变）。
  it('rs/re + ad=1 → 跟随态（范围照读入，adaptive=true）', () => {
    const out = withWindowSearch('?c=RU&rs=202619&re=202636&ad=1', () => readUrlOverrides());
    expect(out.filters.rangeStart).toBe('202619');
    expect(out.filters.rangeEnd).toBe('202636');
    expect(out.filters.adaptive).toBe(true);
  });

  it('ad=1 单独出现（无 rs/re）→ 跟随态、不写范围；ad 的其它取值按缺失处理', () => {
    const follow = withWindowSearch('?ad=1', () => readUrlOverrides());
    expect(follow.filters.adaptive).toBe(true);
    expect(follow.filters.rangeStart).toBeUndefined();
    expect(follow.filters.rangeEnd).toBeUndefined();
    const adZero = withWindowSearch('?ad=0', () => readUrlOverrides());
    expect(adZero.filters.adaptive).toBeUndefined();
    const fixed = withWindowSearch('?rs=202619&re=202636&ad=0', () => readUrlOverrides());
    expect(fixed.filters.adaptive).toBe(false);
  });
});

describe('view / by url params（2026-11-27 二轮「视图：对标 / 分列」）', () => {
  it('view=columns → 分列视图；分列只剩品牌：旧链接 by=series/tier/bogus 一律落品牌；缺省 view 不写键', () => {
    const cols = withWindowSearch('?view=columns&by=tier', () => readUrlOverrides());
    expect(cols.filters.viewMode).toBe('columns');
    expect(cols.filters.columns?.groupBy).toBe('brand');
    expect(withWindowSearch('?view=columns&by=series', () => readUrlOverrides()).filters.columns?.groupBy).toBe('brand');
    expect(withWindowSearch('?view=columns', () => readUrlOverrides()).filters.columns?.groupBy).toBe('brand');
    expect(withWindowSearch('?view=columns&by=bogus', () => readUrlOverrides()).filters.columns?.groupBy).toBe('brand');
    const cmp = withWindowSearch('?c=RU', () => readUrlOverrides());
    expect(cmp.filters.viewMode).toBeUndefined();
    expect(cmp.filters.columns).toBeUndefined();
  });

  // 2026-11-29 审计修复 P2-2：分列视图地址栏恒带 view=，读侧此前一见就整包重建成
  // 「无基准」。现 view= 只声明分列依据——baselineKey / layout 不入链。
  // 代际视图退役后（Kimi 前端迭代并入）：view=lineage 老链接静默回落，不再解析 viewMode / columns。
  it('view=columns 的 columns 覆写只带 groupBy，不带 baselineKey；view=lineage 老链接静默忽略', () => {
    expect(withWindowSearch('?view=columns', () => readUrlOverrides()).filters.columns).toEqual({ groupBy: 'brand' });
    const legacy = withWindowSearch('?view=lineage&by=tier', () => readUrlOverrides());
    expect(legacy.filters.viewMode).toBeUndefined();
    expect(legacy.filters.columns).toBeUndefined();
  });

  it('2026-12-01 摆位图：lay=placement 带 key 才读入；缺键 / 坏值不覆写 layout', () => {
    expect(withWindowSearch('?view=columns&lay=placement', () => readUrlOverrides()).filters.columns).toEqual({ groupBy: 'brand', layout: 'placement' });
    expect(withWindowSearch('?view=columns&by=series&lay=placement', () => readUrlOverrides()).filters.columns).toEqual({ groupBy: 'brand', layout: 'placement' });
    expect(withWindowSearch('?view=columns&lay=bogus', () => readUrlOverrides()).filters.columns).toEqual({ groupBy: 'brand' });
    expect(withWindowSearch('?lay=placement', () => readUrlOverrides()).filters.columns).toBeUndefined();
  });
});

describe('retired pages url entry', () => {
  // 2026-11-27 演进版退场：情报中心 / 量价预测 / 大盘走势三页下线——老分享链接的
  // ?p= 静默忽略（不解析 page，回退默认页）；其余页照常解析（见 retiredPages.test）
  it('ignores retired intelligence / forecast / marketboard page ids from old shared links', () => {
    expect(withWindowSearch('?p=intelligence', () => readUrlOverrides()).page).toBeUndefined();
    expect(withWindowSearch('?p=forecast', () => readUrlOverrides()).page).toBeUndefined();
    expect(withWindowSearch('?p=marketboard', () => readUrlOverrides()).page).toBeUndefined();
  });
});

// ---------------- 2026-12-04 审计修复 E-25：链接里的时间键与配置名校验 ----------------
// 此前只查形状：13 月、第 0 周、与链接粒度不符的桶、数据之外的时间都能读进状态，
// 图上找不到桶又回落全集——「状态里是固定范围、图上却是全集」。
describe('E-25 时间键按取值 / 粒度 / 数据全集校验', () => {
  // 链接没带 g= 时按启动后的粒度读（与 FiltersContext 的调用一致）
  const rangeOf = (search: string, granularity: 'week' | 'month' | 'quarter' = 'week') => {
    const out = withWindowSearch(search, () => readUrlOverrides({ granularity })).filters;
    return out.rangeStart == null ? null : [out.rangeStart, out.rangeEnd];
  };

  it('不存在的桶（13 月、第 0 周）与粒度不符的桶不读入', () => {
    expect(rangeOf('?c=RU&g=month&rs=202613&re=202614')).toBeNull();
    expect(rangeOf('?c=RU&g=week&rs=202600&re=202648')).toBeNull();
    // 链接说看月，桶却是周 id
    expect(rangeOf('?c=RU&g=month&rs=202619&re=202636')).toBeNull();
    // 链接说看周，桶却是季 id
    expect(rangeOf('?c=RU&g=week&rs=2026Q2&re=2026Q4')).toBeNull();
  });

  it('落在数据之外的端点收进数据全集；整个范围都在数据之外 = 不带时间键', () => {
    const first = dimTime[0].week_id;
    const last = dimTime[dimTime.length - 1].week_id;
    const beyondStart = String(Number(last) + 1);
    const beyondEnd = String(Number(last) + 2);
    expect(rangeOf(`?c=RU&rs=202601&re=${first}`)).toEqual([first, first]);
    expect(rangeOf('?c=RU&rs=202601&re=202610')).toBeNull();
    expect(rangeOf(`?c=RU&rs=${beyondStart}&re=${beyondEnd}`)).toBeNull();
    // 同一对 id 在月粒度下是合法的 1–10 月 → 收进数据全集的 5–10 月
    expect(rangeOf('?c=RU&rs=202601&re=202610', 'month')).toEqual(['202605', '202610']);
  });

  it('全库缺采的周不是桶：端点收到最近的现存周；只选这一周 = 不带时间键', () => {
    const weeks = dimTime.map((r) => r.week_id);
    const gapIndex = weeks.findIndex((w, i) => i > 0 && Number(w) > Number(weeks[i - 1]) + 1);
    if (gapIndex < 0) return;
    const before = weeks[gapIndex - 1];
    const after = weeks[gapIndex];
    const missing = String(Number(before) + 1);
    expect(rangeOf(`?c=RU&rs=${missing}&re=${missing}`)).toBeNull();
    expect(rangeOf(`?c=RU&rs=${missing}&re=${after}`)).toEqual([after, after]);
    expect(rangeOf(`?c=RU&rs=${before}&re=${after}`)).toEqual([before, after]);
  });

  it('非法时间键不写 adaptive：带 ad=1 仍按跟随态读入', () => {
    const out = withWindowSearch('?c=RU&g=month&rs=202613&re=202614&ad=1', () => readUrlOverrides()).filters;
    expect(out.rangeStart).toBeUndefined();
    expect(out.adaptive).toBe(true);
  });
});

// ---------------- 2026-12-04 审计修复 E-25：链接里的配置名 ----------------
describe('E-25 链接里的配置名', () => {
  it('配置名里的 + 没编码（被读成空格）：仍对上原配置，不落到同型号的另一个配置', () => {
    // 找一个带 + 的配置，且链接写错时同型号在该国会落到配置名排在前面的另一个配置
    let found: { modelId: string; romram: string; cc: string; other: string } | null = null;
    outer: for (const p of dimProduct) {
      if (!/\d+\+\d+/.test(p.romram)) continue;
      const modelId = p.sku_id.split('__')[0];
      for (const cc of p.countries) {
        const good = productSelectionOfSeriesKey(`${modelId}__${p.romram}`, cc);
        const other = productSelectionOfSeriesKey(`${modelId}__不存在的配置`, cc)?.romram;
        if (good?.romram === p.romram && other != null && other !== p.romram) {
          found = { modelId, romram: p.romram, cc, other };
          break outer;
        }
      }
    }
    expect(found, '内置产品树里应存在这样的（型号， 配置， 国家）').toBeTruthy();
    const key = `${found!.modelId}__${found!.romram}`;
    const plusAsSpace = productSelectionOfSeriesKey(`${found!.modelId}__${found!.romram.replace(/\+/g, ' ')}`, found!.cc);
    expect(plusAsSpace?.romram).toBe(found!.romram);
    expect(plusAsSpace?.skuIds).toEqual(productSelectionOfSeriesKey(key, found!.cc)?.skuIds);
  });

  it('配置在目标国有行、只是默认平台池里没有价：保留链接点名的配置（不换成同型号另一个配置）', () => {
    let found: { modelId: string; romram: string; cc: string; sku: string | null } | null = null;
    outer: for (const p of dimProduct) {
      const modelId = p.sku_id.split('__')[0];
      for (const cc of p.countries) {
        if (representativeSkuOf(modelId, p.romram, cc) != null) continue;
        const sku = lowestPriceColorSkuAnyChannel(modelId, p.romram, cc);
        if (sku) {
          found = { modelId, romram: p.romram, cc, sku };
          break outer;
        }
      }
    }
    expect(found, '内置数据里应存在「该国有行、默认平台池无价」的配置').toBeTruthy();
    expect(productSelectionOfSeriesKey(`${found!.modelId}__${found!.romram}`, found!.cc)).toEqual({
      modelId: found!.modelId,
      romram: found!.romram,
      skuIds: [found!.sku],
    });
  });
});
