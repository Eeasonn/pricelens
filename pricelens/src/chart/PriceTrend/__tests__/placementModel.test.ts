// ============================================================
// 摆位图纯模型金测（2026-12-01）：时点取筛选器末端桶（周 / 月 / 季各一）；缺采进 missing
// 不进 domain；共享 domain 跨面板一致；避让后无重叠且保持价格序；单产品 / 零产品；
// 币种切换；生效形态只认「按品牌」。手造 fixture，产品与品牌均为虚构键。
// ============================================================
import { describe, expect, it } from 'vitest';
import type { Series, SeriesPoint } from '../../../dataModel/types';
import type { ProductSelection } from '../../../state/filtersTypes';
import { dimTime } from '../../../data';
import { enumerateBuckets, dataBucketRange, fmtAxisTick, segTicks } from '../helpers';
import {
  PLACEMENT_DOMAIN_PAD,
  bucketDistance,
  effectiveColumnsLayout,
  endBucketOfRange,
  layoutPlacement,
  placementBucketLabel,
  placementDateOf,
  placementModelOf,
  placementDomainOf,
  placementScaleOf,
} from '../columnsModel';

const pt = (bucketId: string, price: number | null, rrp: number | null = null): SeriesPoint => ({
  bucketId, xLabel: bucketId, anchorDate: '', rrp, price, missing: price == null, offer: null, url: '', shopName: null,
});
const sel = (modelId: string, romram = '8+256 GB'): ProductSelection => ({ modelId, romram, skuIds: [`${modelId}__x`] });
const ser = (modelId: string, points: SeriesPoint[], brand = 'BRANDX', isOwn = false, romram = '8+256GB'): Series => ({
  key: `${modelId}__${romram}`, isOwn, brand, label: `${brand} ${modelId} ${romram}`, skuIds: [], color: '#000', points,
});

describe('endBucketOfRange（时点 = 筛选器范围末端桶）', () => {
  it('周：末端桶 = rangeEnd 所在周', () => {
    const [s, e] = dataBucketRange('week');
    const buckets = enumerateBuckets('week', s, e);
    const end = buckets[buckets.length - 3].id;
    expect(endBucketOfRange(buckets, buckets[0].id, end)).toBe(end);
    expect(placementBucketLabel('week', end)).toBe(`${end.slice(0, 4)}W${end.slice(4)}`);
  });
  it('月：末端桶 = rangeEnd 月；时点日期与摘要「截至」同函数（桶内最新一周周三）', () => {
    const [s, e] = dataBucketRange('month');
    const buckets = enumerateBuckets('month', s, e);
    const end = buckets[buckets.length - 2].id;
    expect(endBucketOfRange(buckets, buckets[0].id, end)).toBe(end);
    expect(placementBucketLabel('month', end)).toBe(`${end.slice(0, 4)}-${end.slice(4)}`);
    const latest = dimTime.filter((r) => r.month_id === end).sort((a, b) => (a.week_id < b.week_id ? 1 : -1))[0];
    if (latest) expect(placementDateOf('month', end)).toBe(latest.week_wed_date.slice(5));
  });
  it('季：末端桶 = rangeEnd 季；端点找不到回落末桶；颠倒取较晚者；空桶 = null', () => {
    const [s, e] = dataBucketRange('quarter');
    const buckets = enumerateBuckets('quarter', s, e);
    const last = buckets[buckets.length - 1].id;
    expect(endBucketOfRange(buckets, buckets[0].id, last)).toBe(last);
    expect(placementBucketLabel('quarter', last)).toBe(last);
    expect(endBucketOfRange(buckets, buckets[0].id, 'bogus')).toBe(last);
    if (buckets.length > 1) expect(endBucketOfRange(buckets, last, buckets[0].id)).toBe(last);
    expect(endBucketOfRange([], 'a', 'b')).toBeNull();
  });
});

describe('placementModelOf', () => {
  const A = ser('m-a', [pt('202646', 900), pt('202647', null), pt('202648', 1000)]);
  const B = ser('m-b', [pt('202646', 1200), pt('202647', 1300), pt('202648', null)]);
  const C = ser('m-c', [pt('202648', 500)], 'BRANDY', true);
  const panels = [
    { key: 'brand|X', sels: [sel('m-a'), sel('m-b')], series: [A, B] },
    { key: 'brand|Y', sels: [sel('m-c')], series: [C] },
  ];

  it('缺采产品进 missing、不进 domain；可带最近有价（不参与摆位）', () => {
    const m = placementModelOf(panels, '202648', 'usd');
    const x = m.panels[0];
    expect(x.items.map((it) => it.price)).toEqual([1000]);
    expect(x.missing).toHaveLength(1);
    expect(x.missing[0].lastPriced).toEqual({ bucketId: '202647', price: 1300 });
    expect(x.missing[0].y).toBeNull();
    // domain = [500, 1000] ±8%（1300 未进）
    const pad = 500 * PLACEMENT_DOMAIN_PAD;
    expect(m.domain).toEqual({ min: 500 - pad, max: 1000 + pad });
  });

  it('共享 domain 跨面板一致：同价 → 同像素；我司标记随系列', () => {
    const m = placementModelOf(panels, '202648', 'usd', { plotHeight: 400 });
    expect(m.plotHeight).toBe(400);
    const yA = m.panels[0].items[0].y!;
    const yC = m.panels[1].items[0].y!;
    expect(yC).toBeGreaterThan(yA); // 价低在下
    expect(m.panels[1].items[0].isOwn).toBe(true);
    // 价格 → 像素线性：max 在顶 0、min 在底 plotHeight
    const d = m.domain!;
    expect(yA).toBeCloseTo(((d.max - 1000) / (d.max - d.min)) * 400, 6);
  });

  it('时点换桶 → 价格换：W46 时 A=900、B=1200 都有价，items 按价降序', () => {
    const m = placementModelOf(panels, '202646', 'usd');
    expect(m.panels[0].items.map((it) => it.price)).toEqual([1200, 900]);
    expect(m.panels[0].missing).toHaveLength(0);
    expect(m.panels[1].missing).toHaveLength(1); // C 在 W46 没有点
  });

  it('单产品：domain 按值 8% 外扩；零产品：domain = null、panels 照出空', () => {
    const one = placementModelOf([{ key: 'k', sels: [sel('m-c')], series: [C] }], '202648', 'usd');
    expect(one.domain).toEqual({ min: 500 - 40, max: 500 + 40 });
    const none = placementModelOf([{ key: 'k', sels: [], series: [] }], '202648', 'usd');
    expect(none.domain).toBeNull();
    expect(none.panels[0].items).toEqual([]);
    expect(placementModelOf([], null, 'usd').panels).toEqual([]);
  });

  it('币种切换：价格文案随 formatPrice（USD $ 千分位；本币另行格式）', () => {
    const usd = placementModelOf(panels, '202648', 'usd');
    const local = placementModelOf(panels, '202648', 'local');
    expect(usd.panels[0].items[0].yLabel).toBe('$1,000');
    expect(local.panels[0].items[0].yLabel).not.toBe('$1,000');
    expect(local.panels[0].items[0].yLabel).toMatch(/1[\s,]?000/);
  });

  it('图例隐藏的系列整条剔除（不进框、缺采列与轴域）', () => {
    const m = placementModelOf(panels, '202648', 'usd', { hidden: new Set([C.key]) });
    expect(m.panels[1].items).toHaveLength(0);
    expect(m.domain!.min).toBeGreaterThan(900);
  });

  it('「按最近有价显示」：该时点无价、之前有价 → 按之前最近有价周摆位（stale + 周次），从缺采清单退出', () => {
    const m = placementModelOf(panels, '202648', 'usd', { placeMissingAtLastPrice: true });
    const x = m.panels[0];
    const b = x.items.find((it) => it.seriesKey === B.key)!;
    expect(b.stale).toBe(true);
    expect(b.price).toBe(1300);
    expect(b.staleWeek).toBe('202647');
    expect(x.missing).toHaveLength(0);
    // 该时点有价的照常，不带 stale
    expect(x.items.find((it) => it.seriesKey === A.key)!.stale).toBe(false);
  });

  it('「补全历史价」仅回溯不晚于当前时点的历史有价周（2026-12-12）：时点之后才上市的产品不借未来价，留在缺采清单', () => {
    const Later = ser('m-later', [pt('202646', null), pt('202647', null), pt('202649', 700), pt('202650', 750)]); // 时点之后才上市
    const Never = ser('m-never', [pt('202646', null), pt('202648', null)]); // 任何时点都没价
    const Gone = ser('m-gone', []); // 没有任何点
    const ps = [{ key: 'brand|Z', sels: [sel('m-later'), sel('m-never'), sel('m-gone')], series: [Later, Never, Gone] }];
    // 开关关（默认）：三个都在「该时点无价」清单里
    const off = placementModelOf(ps, '202648', 'usd');
    expect(off.panels[0].items).toHaveLength(0);
    expect(off.panels[0].missing.map((it) => it.seriesKey)).toEqual([Later.key, Never.key, Gone.key]);
    // 开关开：绝不借用未来周（202649），三个仍留在 missing
    const on = placementModelOf(ps, '202648', 'usd', { placeMissingAtLastPrice: true });
    expect(on.panels[0].items).toHaveLength(0);
    expect(on.panels[0].missing.map((it) => it.seriesKey)).toEqual([Later.key, Never.key, Gone.key]);
    expect(on.panels[0].missing.every((it) => it.lastPriced === null)).toBe(true);
    // 之前有价（202647）的则按历史最近有价周补齐
    const before = placementModelOf(panels, '202648', 'usd', { placeMissingAtLastPrice: true }).panels[0].items.find((it) => it.seriesKey === B.key)!;
    expect(before.stale).toBe(true);
    expect(before.staleWeek).toBe('202647');
  });

  it('「仅补近 N 周」（2026-12-14）：精确跨年周距 + 仅回溯窗口内历史价并同步收敛可补计数', () => {
    expect(bucketDistance('202646', '202650')).toBe(4);
    expect(bucketDistance('202512', '202601', 'month')).toBe(1);
    expect(bucketDistance('202512', '202601', 'week')).toBe(41);
    expect(bucketDistance('2025W53', '202601')).toBeNull();
    expect(bucketDistance('2026W53', '202701')).toBe(1);
    expect(bucketDistance('202613', '202701', 'month')).toBeNull();
    const december = ser('from-dec', [pt('202512', 500), pt('202601', null)]);
    const crossing = placementModelOf(
      [{ key: 'brand|X', sels: [sel('from-dec')], series: [december] }], '202601', 'usd',
      { granularity: 'month', maxBackfillBuckets: 2, placeMissingAtLastPrice: true },
    );
    expect(crossing.panels[0].items[0].price).toBe(500);
    expect(crossing.panels[0].items[0].stale).toBe(true);
    expect(bucketDistance('202552', '202602')).toBe(2);
    expect(bucketDistance('2026-08', '2026-11')).toBe(3);
    expect(bucketDistance('2026-Q1', '2026-Q3')).toBe(2);

    const Recent = ser('m-recent', [pt('202647', 880), pt('202650', null)]); // 距 202650 仅 3 周
    const Old = ser('m-old', [pt('202640', 620), pt('202650', null)]); // 距 202650 达 10 周
    const Cur = ser('m-cur', [pt('202650', 999)]);
    const ps = [{ key: 'brand|W', sels: [sel('m-cur'), sel('m-recent'), sel('m-old')], series: [Cur, Recent, Old] }];

    // 不限周数：两款都可补
    const allOn = placementModelOf(ps, '202650', 'usd', { placeMissingAtLastPrice: true, maxBackfillBuckets: null });
    expect(allOn.panels[0].items.filter((it) => it.stale).map((it) => it.seriesKey)).toEqual([Recent.key, Old.key]);

    // 仅补近 4 周：只补 3 周前的 Recent，排除 10 周前的 Old
    const recentOn = placementModelOf(ps, '202650', 'usd', { placeMissingAtLastPrice: true, maxBackfillBuckets: 4 });
    expect(recentOn.panels[0].items.filter((it) => it.stale).map((it) => it.seriesKey)).toEqual([Recent.key]);
    expect(recentOn.panels[0].missing.map((it) => it.seriesKey)).toEqual([Old.key]);
    expect(recentOn.panels[0].missing[0].lastPriced).toBeNull();

    // 开关关闭但预设近 4 周：可补计数（lastPriced != null）同步只计 1 款
    const recentOff = placementModelOf(ps, '202650', 'usd', { placeMissingAtLastPrice: false, maxBackfillBuckets: 4 });
    expect(recentOff.panels[0].missing.filter((it) => it.lastPriced != null).map((it) => it.seriesKey)).toEqual([Recent.key]);
  });

  it('domainKeys 仅按当前可见页计算共享 Y 轴域（屏外高价列不拉高当前页上限）', () => {
    const lowBrand = ser('m-low', [pt('202648', 200)], 'XIAOMI');
    const highBrand = ser('m-high', [pt('202648', 1500)], 'APPLE');
    const twoPanels = [
      { key: 'brand:XIAOMI', sels: [sel('m-low')], series: [lowBrand] },
      { key: 'brand:APPLE', sels: [sel('m-high')], series: [highBrand] },
    ];
    const allDom = placementModelOf(twoPanels, '202648', 'usd');
    const page1Dom = placementModelOf(twoPanels, '202648', 'usd', { domainKeys: new Set(['brand:XIAOMI']) });
    expect(allDom.domain!.max).toBeGreaterThan(1400);
    expect(page1Dom.domain!.max).toBeLessThan(300);
  });

  it('恒取折后价定位且轴域不受更高 RRP 扩撑，同时保留 rrp 作为元数据', () => {
    const withRrp = ser('m-rrp', [pt('202648', 800, 1500)], 'BRANDX', true);
    const m = placementModelOf([{ key: 'brand|X', sels: [sel('m-rrp')], series: [withRrp] }], '202648', 'usd');
    expect(m.panels[0].items[0].price).toBe(800);
    expect(m.panels[0].items[0].rrp).toBe(1500);
    expect(m.domain!.max).toBeLessThan(1000);
  });
});

describe('layoutPlacement（一维避让）', () => {
  const noOverlap = (c: number[], h: number, gap: number): boolean => {
    const s = [...c].sort((a, b) => a - b);
    return s.every((v, i) => i === 0 || v - s[i - 1] >= h + gap - 1e-9);
  };
  it('价格相近的框被推开：无重叠且框序 = 价格序（y 升序 = 价降序）', () => {
    const ys = [200, 205, 203, 50, 210];
    const c = layoutPlacement(ys.map((y) => ({ y })), 400, 40, 6);
    expect(noOverlap(c, 40, 6)).toBe(true);
    const byY = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y || a.i - b.i).map((x) => x.i);
    const byC = c.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v).map((x) => x.i);
    expect(byC).toEqual(byY);
  });
  it('贴顶时整体回压进轴域；不挤时保持原位', () => {
    const c = layoutPlacement([{ y: 0 }, { y: 2 }, { y: 4 }], 400, 40, 6);
    expect(Math.min(...c)).toBeGreaterThanOrEqual(20);
    expect(noOverlap(c, 40, 6)).toBe(true);
    expect(layoutPlacement([{ y: 100 }, { y: 300 }], 400, 40, 6)).toEqual([100, 300]);
  });
  it('贴底时不越出底缘；逐项高度可变；空 / 单项', () => {
    const c = layoutPlacement([{ y: 400 }, { y: 398 }], 400, [40, 60], 6);
    expect(Math.max(c[0] + 20, c[1] + 30)).toBeLessThanOrEqual(400);
    expect(Math.abs(c[0] - c[1])).toBeGreaterThanOrEqual(50 + 6 - 1e-9);
    expect(layoutPlacement([], 400, 40, 6)).toEqual([]);
    expect(layoutPlacement([{ y: 120 }], 400, 40, 6)).toEqual([120]);
  });
});

describe('effectiveColumnsLayout', () => {
  it('选了摆位 = placement；缺省 / 趋势 = trend', () => {
    expect(effectiveColumnsLayout({ layout: 'placement' })).toBe('placement');
    expect(effectiveColumnsLayout({})).toBe('trend');
    expect(effectiveColumnsLayout({ layout: 'trend' })).toBe('trend');
  });
});

describe('共享轴域 · 近同值退化保护（2026-12-04 审计 B-04）', () => {
  const tickTexts = (prices: number[]): string[] => {
    const scale = placementScaleOf(placementDomainOf(prices), 320);
    return segTicks(scale.segs[0], scale.interval).map((t) => fmtAxisTick(t, scale.interval));
  };

  it('可见价差只有 1 个单位（499 / 500）：按值的 8% 对称外扩，刻度文案互不重复', () => {
    const texts = tickTexts([499, 500]);
    expect(texts.length).toBeGreaterThan(1);
    expect(new Set(texts).size).toBe(texts.length); // 此前「499 / 499 / 500 / 500」
    expect(placementScaleOf(placementDomainOf([499, 500]), 320).interval).toBeGreaterThanOrEqual(1);
  });

  it('≥1000 的窄价差（1,299 / 1,301）：不再出现「1.2993K」这类四五位小数的刻度', () => {
    const texts = tickTexts([1299, 1301]);
    expect(new Set(texts).size).toBe(texts.length);
    for (const t of texts) expect(t.split('.')[1]?.replace('K', '')?.length ?? 0).toBeLessThanOrEqual(2);
  });

  it('正常价差仍按跨度 8% 外扩；近同值 / 同值都按值的 8% 以中点对称外扩', () => {
    expect(placementDomainOf([1000, 2000])).toEqual({ min: 1000 - 1000 * PLACEMENT_DOMAIN_PAD, max: 2000 + 1000 * PLACEMENT_DOMAIN_PAD });
    expect(placementDomainOf([500, 500])).toEqual(placementDomainOf([499.5, 500.5]));
    expect(placementDomainOf([500, 500])).toEqual({ min: 460, max: 540 });
  });
});
