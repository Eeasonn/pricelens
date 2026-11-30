// ============================================================
// 2026-11-29 审计修复 P1-1：南非（锁月国家）月度序列点与时间桶按下标错位 4 个月。
// 根因：buildMonthlySeries 按日历月逐月出点（ZA 月度事实 202601–202610 →
// dataBucketRange 扩到 202601–202611 共 11 个点），而 enumerateBuckets 只枚举
// dimTime 里出现过的月（周维表 W19–W48 → 202605–202611 共 7 个桶）。看板 / 分列 /
// 宽表 / 量价页都假设「points 与全集 buckets 同长同序」按下标切片 → 列头 8–11 月、
// 格子里是 4–7 月的价，已发布的 8 / 9 / 10 月不可达。
// 修复：月 / 季桶改为按数据全集的日历月 / 季枚举，与 buildMonthlySeries 的区间
// 函数同源；没有周行的月份也给出锚日与日期覆盖区间。
// 真机事实（内置数据）：ZA · 手机 · Mate 80 Pro 16+512GB · 36 期月供（USD）按月 =
// 202604: 50.59 / 202605: 50.56 / 202606: 52.23 / 202607: 42.53 / 202608: 无 /
// 202609: 43.27 / 202610: 42.25；默认近段窗口落在有数据的末尾（202605–202610）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { dimPromo, dimTime } from '../../../data';
import { buildSeries } from '../../../dataModel/aggregate';
import type { SeriesQuery } from '../../../dataModel/types';
import { setCurrentCountry } from '../../../state/currentScope';
import type { FiltersActions, FiltersState, MainProduct } from '../../../state/filtersTypes';
import {
  assertSeriesBucketAligned,
  bucketAnchorDate,
  bucketSpans,
  dataBucketRange,
  enumerateBuckets,
  normalizeWindow,
  seriesSpanRange,
  tailDefaultRange,
  type Bucket,
} from '../helpers';
import { buildPromoBands } from '../chartModel';
import { marginCostOf } from '../../../pages/volume/marginCost';
import PriceTrend from '../index';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import type { DetailBucket, TableGroup } from '../tableModel';

const MODEL = 'own-huawei-mate-80-pro';
const ROMRAM = '16+512 GB';
const SKU = 'own-huawei-mate-80-pro__16-512gb__black';

/** 与 index.tsx 的取数 query 同形（ZA = 后付 36 期 · USD · 月粒度） */
const zaQuery = (startBucket: string, endBucket: string): SeriesQuery => ({
  groups: [{ modelId: MODEL, romram: ROMRAM, skuIds: [SKU], isOwn: false, platform: null }],
  granularity: 'month',
  startBucket,
  endBucket,
  currency: 'usd',
  agg: 'avg',
  financingType: 'installment',
  financingTerms: [36],
  scope: { countryCode: 'ZA', industry: 'phone' },
});

/** 真机事实：月桶 id → 36 期月供 USD（null = 该月无已发布事实） */
const TRUTH: Record<string, number | null> = {
  '202604': 50.59,
  '202605': 50.56,
  '202606': 52.23,
  '202607': 42.53,
  '202608': null,
  '202609': 43.27,
  '202610': 42.25,
};

const priceById = (points: { bucketId: string; price: number | null }[]): Record<string, number | null> =>
  Object.fromEntries(points.map((p) => [p.bucketId, p.price]));

let previousCountry: string;

beforeEach(() => {
  sessionStorage.clear();
  previousCountry = 'RU';
  setCurrentCountry('ZA');
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  setCurrentCountry(previousCountry);
});

describe('P1-1 · 模型层：ZA 月度点与月桶逐位对齐', () => {
  it('enumerateBuckets 按数据全集的日历月枚举（202601–202611 共 11 个），不再只认 dimTime 里出现过的月', () => {
    const [lo, hi] = dataBucketRange('month');
    expect([lo, hi]).toEqual(['202601', '202611']);
    expect(enumerateBuckets('month', lo, hi).map((b) => b.id)).toEqual([
      '202601', '202602', '202603', '202604', '202605', '202606', '202607', '202608', '202609', '202610', '202611',
    ]);
    // xLabel = 桶 id（月桶与 aggregate 同口径）
    expect(enumerateBuckets('month', '202603', '202605').map((b) => b.xLabel)).toEqual(['202603', '202604', '202605']);
  });

  it('buildSeries 点数 = enumerateBuckets 桶数，且 points[i].bucketId === buckets[i].id', () => {
    const [lo, hi] = dataBucketRange('month');
    const buckets = enumerateBuckets('month', lo, hi);
    const series = buildSeries(zaQuery(lo, hi));
    expect(series).toHaveLength(1);
    expect(series[0].points).toHaveLength(buckets.length);
    expect(() => assertSeriesBucketAligned(series, buckets)).not.toThrow();
  });

  it('逐月核对真机事实：202604: 50.59 … 202607: 42.53 / 202608: 无 / 202609: 43.27 / 202610: 42.25', () => {
    const [lo, hi] = dataBucketRange('month');
    const byId = priceById(buildSeries(zaQuery(lo, hi))[0].points);
    expect(byId).toEqual({ ...TRUTH, '202601': null, '202602': null, '202603': null, '202611': null });
  });

  it('默认近段窗口末端落在有数据的末尾：202605–202610（最晚有价桶 = 202610）', () => {
    const [lo, hi] = dataBucketRange('month');
    const buckets = enumerateBuckets('month', lo, hi);
    const series = buildSeries(zaQuery(lo, hi));
    const span = seriesSpanRange(series);
    expect(span).toEqual([3, 9]);
    expect(tailDefaultRange(buckets, span, 'month')).toEqual(['202605', '202610']);
  });

  it('按下标切片（看板 visSeries / 宽表列头同一路径）：切片后 points[i].bucketId === 列头 buckets[i].id', () => {
    const [lo, hi] = dataBucketRange('month');
    const buckets = enumerateBuckets('month', lo, hi);
    const series = buildSeries(zaQuery(lo, hi));
    const slice = (bounds: [string, string]): { ids: string[]; pointIds: string[] } => {
      const win = normalizeWindow(buckets, null, bounds);
      return {
        ids: buckets.slice(win.s, win.e + 1).map((b) => b.id),
        pointIds: series[0].points.slice(win.s, win.e + 1).map((p) => p.bucketId),
      };
    };
    // 全程（审计真机：手动选全程时图上是 202601–202606、轨道标 202605–202610）
    const full = slice(['202601', '202611']);
    expect(full.ids).toEqual(full.pointIds);
    expect(full.ids).toEqual(['202601', '202602', '202603', '202604', '202605', '202606', '202607', '202608', '202609', '202610', '202611']);
    // 默认近段窗口
    const tail = slice(['202605', '202610']);
    expect(tail.ids).toEqual(tail.pointIds);
    expect(tail.ids).toEqual(['202605', '202606', '202607', '202608', '202609', '202610']);
  });

  it('宽表列头与格内价格同月：列 202608 / 09 / 10 / 11 = 无 / 43.27 / 42.25 / 无，202604 = 50.59（修复前这四列读成 4–7 月的价）', () => {
    const [lo, hi] = dataBucketRange('month');
    const buckets = enumerateBuckets('month', lo, hi);
    const series = buildSeries(zaQuery(lo, hi));
    const win = normalizeWindow(buckets, null, [lo, hi]);
    const columns = buckets.slice(win.s, win.e + 1);
    const cells = series[0].points.slice(win.s, win.e + 1);
    const cellOf = (id: string): number | null => cells[columns.findIndex((b) => b.id === id)].price;
    expect(cellOf('202604')).toBe(50.59);
    expect(cellOf('202608')).toBeNull();
    expect(cellOf('202609')).toBe(43.27);
    expect(cellOf('202610')).toBe(42.25);
    expect(cellOf('202611')).toBeNull();
  });

  it('量价页回归 ④：成本点所属月 = 价格点所属月（价格按下标切、成本 / 销量按桶 id 取，两条路径同桶）', () => {
    const [lo, hi] = dataBucketRange('month');
    const buckets = enumerateBuckets('month', lo, hi);
    const series = buildSeries(zaQuery(lo, hi));
    for (const bounds of [['202601', '202611'], ['202605', '202610']] as [string, string][]) {
      const win = normalizeWindow(buckets, null, bounds);
      const points = series[0].points.slice(win.s, win.e + 1);
      const bucketIds = buckets.slice(win.s, win.e + 1).map((b) => b.id);
      // VolumePrice.tsx 同款两条路径：mPts = points.slice(...)；成本 = marginCostOf(bucketIds.slice(...))
      const costs = marginCostOf({ modelId: MODEL, romram: ROMRAM, countryCode: 'ZA', points, bucketIds });
      expect(costs).toHaveLength(points.length);
      points.forEach((p, i) => {
        expect(costs[i]?.monthId ?? p.bucketId).toBe(p.bucketId);
        expect(costs[i] != null).toBe(p.price != null);
      });
    }
  });
});

describe('P1-1 · 没有周行的月份也要能给出锚日与日期覆盖区间', () => {
  it('bucketAnchorDate：202601–202604（dimTime 无周行）= 该月最后一个周三；有周行的月份行为不变', () => {
    expect(bucketAnchorDate('month', '202601')).toBe('2026-01-28');
    expect(bucketAnchorDate('month', '202602')).toBe('2026-02-25');
    expect(bucketAnchorDate('month', '202603')).toBe('2026-03-25');
    expect(bucketAnchorDate('month', '202604')).toBe('2026-04-29');
    // 有周行的月份：桶内最后一个周三（W22 = 05-27），与修复前一致
    expect(bucketAnchorDate('month', '202605')).toBe('2026-05-27');
    expect(bucketAnchorDate('month', '202611')).toBe('2026-11-25');
    // 完全无法解析的桶 id 仍如实返回 null
    expect(bucketAnchorDate('month', '000000')).toBeNull();
  });

  it('bucketSpans：无周行的月份按日历首末周三 ±3 天给覆盖区间，大促带能与 3–4 月相交', () => {
    const buckets: Bucket[] = [{ id: '202603', xLabel: '202603' }, { id: '202604', xLabel: '202604' }];
    // 3 月：首末周三 03-04 / 03-25；4 月：首末周三 04-01 / 04-29（各 ±3 天）
    expect(bucketSpans('month', buckets)).toEqual([
      { start: '2026-03-01', end: '2026-03-28' },
      { start: '2026-03-29', end: '2026-05-02' },
    ]);
    const bands = buildPromoBands({
      promos: dimPromo.filter((p) => p.country_code === 'ZA'),
      spans: bucketSpans('month', buckets),
    });
    // 开斋节 2026-03-01 → 04-30 覆盖整个 3–4 月窗口（4 月桶内止于 04-30：
    // 03-29 起算 32 天 / 桶跨 34 天）
    expect(bands.map((b) => b.key)).toEqual(['ZA-eid-al-fitr-2026-03-01']);
    expect(bands[0]).toMatchObject({ startIdx: 0, endIdx: 1, startFrac: 0 });
    expect(bands[0].endFrac).toBeCloseTo(32 / 34, 10);
  });
});

describe('P1-1 · 非 ZA 口径逐位不变（周维表月 / 季都在 dimTime 里）', () => {
  beforeEach(() => {
    setCurrentCountry('RU');
  });

  const legacyIds = (field: 'month_id' | 'quarter_id'): string[] => {
    const ids: string[] = [];
    for (const r of dimTime) if (!ids.includes(r[field])) ids.push(r[field]);
    return ids.sort();
  };

  it('月 / 季桶枚举 = 修复前的 dimTime 口径（全集、子区间、越界区间三种调用形态）', () => {
    for (const g of ['month', 'quarter'] as const) {
      const field = g === 'month' ? 'month_id' : 'quarter_id';
      const legacy = legacyIds(field);
      const [lo, hi] = dataBucketRange(g);
      expect(enumerateBuckets(g, lo, hi).map((b) => b.id)).toEqual(legacy);
      expect(enumerateBuckets(g, legacy[1], legacy[legacy.length - 2]).map((b) => b.id)).toEqual(legacy.slice(1, -1));
      // 越出数据全集的区间：仍钳在数据范围内，不凭空造桶
      expect(enumerateBuckets(g, '000001', '999999').map((b) => b.id)).toEqual(legacy);
      expect(enumerateBuckets(g, legacy[legacy.length - 1], '9999Q9').map((b) => b.id)).toEqual([legacy[legacy.length - 1]]);
    }
  });

  it('周粒度不受影响', () => {
    const [lo, hi] = dataBucketRange('week');
    const ids = enumerateBuckets('week', lo, hi).map((b) => b.id);
    expect(ids).toEqual(dimTime.map((r) => r.week_id));
    expect(enumerateBuckets('week', '202620', '202623').map((b) => b.xLabel)).toEqual(
      dimTime.filter((r) => r.week_id >= '202620' && r.week_id <= '202623').map((r) => r.week_wed_date.slice(5)),
    );
  });

  it('RU 真实序列（nova 14 12+256GB）月 / 季粒度同样满足 points[i].bucketId === buckets[i].id', () => {
    for (const g of ['month', 'quarter'] as const) {
      const [lo, hi] = dataBucketRange(g);
      const buckets = enumerateBuckets(g, lo, hi);
      const series = buildSeries({
        groups: [{ modelId: 'own-huawei-nova-14', romram: '12+256 GB', skuIds: ['own-huawei-nova-14__12-256gb__black'], isOwn: true, platform: null }],
        granularity: g,
        startBucket: lo,
        endBucket: hi,
        currency: 'usd',
        agg: 'avg',
        scope: { countryCode: 'RU', industry: 'phone' },
      });
      expect(series[0].points.map((p) => p.bucketId)).toEqual(buckets.map((b) => b.id));
      expect(() => assertSeriesBucketAligned(series, buckets)).not.toThrow();
    }
  });
});

describe('P1-1 · assertSeriesBucketAligned 不变量（供测试断言 points 与 buckets 同长同序）', () => {
  const bucket = (id: string): Bucket => ({ id, xLabel: id });
  const point = (bucketId: string, price: number | null) => ({
    bucketId, xLabel: bucketId, anchorDate: `${bucketId.slice(0, 4)}-${bucketId.slice(4, 6)}-01`, rrp: null, price, missing: price == null,
    offer: null, url: '', shopName: null,
  });
  const seriesOf = (points: ReturnType<typeof point>[]) => ({
    key: 'k', isOwn: true, brand: 'HUAWEI', label: 'HUAWEI x', skuIds: ['s'], color: '#c7000b', points, platform: null, channelBadge: null,
  });

  it('同长同序通过；空系列集 / 空桶表通过', () => {
    expect(() => assertSeriesBucketAligned([], [])).not.toThrow();
    const buckets = [bucket('202601'), bucket('202602')];
    expect(() => assertSeriesBucketAligned([seriesOf([point('202601', 1), point('202602', 2)])], buckets)).not.toThrow();
  });

  it('点数 ≠ 桶数时报错并点名系列与数量', () => {
    expect(() => assertSeriesBucketAligned([seriesOf([point('202601', 1), point('202602', 2)])], [bucket('202601')]))
      .toThrow(/「k」点数 2 ≠ 桶数 1/);
  });

  it('同长但某一位桶号不同时报错并点名首个错位位', () => {
    expect(() => assertSeriesBucketAligned([seriesOf([point('202601', 1), point('202603', 2)])], [bucket('202601'), bucket('202602')]))
      .toThrow(/「k」下标 \[1\] 桶号错位：points=202603，buckets=202602/);
  });
});

// ---- 组件接线：真实 <PriceTrend />（index.tsx 按下标切片的原路径）+ 真实 buildSeries ----
const harness = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  version: 0,
  listeners: new Set<() => void>(),
  chartProps: [] as Record<string, unknown>[],
  windows: [] as { groups: TableGroup[]; buckets: DetailBucket[] }[],
  noop: vi.fn(),
}));

vi.mock('../../../state/FiltersContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../state/FiltersContext')>();
  // actions.set 真的落进受控状态并触发重渲染：跟随态默认窗口经 actions.set 写范围后，
  // 窗口要按新范围重新钳取（no-op 桩验不到「默认窗口末桶可到 202610」）
  const actions = new Proxy({}, {
    get: (_t, key) => (key === 'set'
      ? (patch: Record<string, unknown>) => {
          Object.assign(harness.state, patch);
          harness.version += 1;
          for (const listener of harness.listeners) listener();
        }
      : harness.noop),
  });
  return {
    ...actual,
    useFilters: () => {
      useSyncExternalStore(
        (cb: () => void) => {
          harness.listeners.add(cb);
          return () => harness.listeners.delete(cb);
        },
        () => harness.version,
      );
      return { state: { ...actual.defaultFilters, ...harness.state } as FiltersState, actions: actions as FiltersActions };
    },
  };
});

// 图主体桩（ECharts 在 jsdom 无 canvas）：只捕获喂给图上的 series（= visSeries）
vi.mock('../Chart', () => ({
  default: (p: Record<string, unknown>) => {
    harness.chartProps.push(p);
    return null;
  },
}));

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverStub;
}

const ZA_CARD: MainProduct = {
  id: 'card-za',
  main: { modelId: MODEL, romram: ROMRAM, skuIds: [SKU], platform: null },
  compares: [],
};

const mountZa = (overrides: Record<string, unknown> = {}) => {
  harness.state = {
    countryCode: 'ZA',
    industry: 'phone',
    mains: [ZA_CARD],
    granularity: 'month',
    financingType: 'installment',
    financingTerms: [36],
    currency: 'usd',
    adaptive: true,
    rangeStart: '202601',
    rangeEnd: '202611',
    ...overrides,
  };
  harness.version = 0;
  harness.chartProps = [];
  harness.windows = [];
  render(<SlotUiProvider><PriceTrend onSeriesWindow={(groups, buckets) => harness.windows.push({ groups, buckets })} /></SlotUiProvider>);
  return harness.windows[harness.windows.length - 1];
};

describe('P1-1 · 组件接线：<PriceTrend /> 宽表列头与切片后的点逐列相等', () => {
  it('跟随态默认窗口：列头 = 202605–202610，格内价 = 50.56 / 52.23 / 42.53 / 无 / 43.27 / 42.25', () => {
    const last = mountZa();
    expect(last).toBeDefined();
    const ids = last.buckets.map((b) => b.id);
    const points = last.groups[0].series[0].points;
    expect(points.map((p) => p.bucketId)).toEqual(ids);
    expect(() => assertSeriesBucketAligned(last.groups[0].series, last.buckets)).not.toThrow();
    expect(ids).toEqual(['202605', '202606', '202607', '202608', '202609', '202610']);
    expect(points.map((p) => p.price)).toEqual([50.56, 52.23, 42.53, null, 43.27, 42.25]);
    // 写回筛选范围的默认窗口端点（量价页同口径消费）
    expect(harness.state.rangeStart).toBe('202605');
    expect(harness.state.rangeEnd).toBe('202610');
  });

  it('固定全程（adaptive=false，202601–202611）：11 列逐列对齐，8 / 9 / 10 月可达', () => {
    const last = mountZa({ adaptive: false });
    const ids = last.buckets.map((b) => b.id);
    const cells = priceById(last.groups[0].series[0].points);
    expect(last.groups[0].series[0].points.map((p) => p.bucketId)).toEqual(ids);
    expect(ids).toHaveLength(11);
    expect(cells).toEqual({ ...TRUTH, '202601': null, '202602': null, '202603': null, '202611': null });
    // 宽表列头锚日不再为空（无周行的 1–4 月也有锚日）
    expect(last.buckets.map((b) => b.anchorDate)).toEqual([
      '2026-01-28', '2026-02-25', '2026-03-25', '2026-04-29', '2026-05-27', '2026-06-24', '2026-07-29',
      '2026-08-26', '2026-09-30', '2026-10-28', '2026-11-25',
    ]);
  });
});
