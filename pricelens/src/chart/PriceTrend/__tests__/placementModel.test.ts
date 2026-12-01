// ============================================================
// 摆位图纯模型金测（2026-12-01）：时点取筛选器末端桶（周 / 月 / 季各一）；缺采进 missing
// 不进 domain；共享 domain 跨面板一致；避让后无重叠且保持价格序；单产品 / 零产品；
// 币种切换；生效形态只认「按品牌」。手造 fixture，产品与品牌均为虚构键。
// ============================================================
import { describe, expect, it } from 'vitest';
import type { Series, SeriesPoint } from '../../../dataModel/types';
import type { ProductSelection } from '../../../state/filtersTypes';
import { dimTime } from '../../../data';
import { enumerateBuckets, dataBucketRange } from '../helpers';
import {
  PLACEMENT_DOMAIN_PAD,
  effectiveColumnsLayout,
  endBucketOfRange,
  layoutPlacement,
  placementBucketLabel,
  placementDateOf,
  placementModelOf,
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
  it('只有按品牌认 placement；缺省 / 其他分组 = trend', () => {
    expect(effectiveColumnsLayout({ groupBy: 'brand', layout: 'placement' })).toBe('placement');
    expect(effectiveColumnsLayout({ groupBy: 'brand' })).toBe('trend');
    expect(effectiveColumnsLayout({ groupBy: 'series', layout: 'placement' })).toBe('trend');
    expect(effectiveColumnsLayout({ groupBy: 'tier', layout: 'placement' })).toBe('trend');
  });
});
