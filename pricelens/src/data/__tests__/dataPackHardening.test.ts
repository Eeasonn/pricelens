// ============================================================
// applyDataPack 加固（2026-11-29 审计修复 P2-6）：数据包是外部输入，任何失败都不得
// 改动内存态。
// ① 校验缺口：索引与维表行此前只做「越界 / 是不是数组」检查——null（NaN 经 JSON 落盘
//    的形态）与 1.5 索引越过越界比较、落成 undefined，负价放行，维表 [null] / 重复 id /
//    乱序时间放行。
// ② 原子性：销量归一此前排在维表 / 事实置换之后，中途抛错 = 半套状态（新维表 + 旧
//    事实），而 applyDataPack 已经回了 ok:false，界面提示「导入失败」后应用崩到错误边界。
//    维表形状校验补齐之后，纯 JSON 形态的输入已不会让归一抛错（读存储的异常也被
//    readRaw 吞掉），所以这一条用故障注入——把 normalizeSalesRows 包成可抛错的桩——
//    直接验证「归一先于置换」这条顺序本身；除该桩外全部走生产代码。
// 本文件不改内存态（会改的那一例排在最后），所以不需要 dataPack.test.ts 那样的逐例恢复，
// 事实包用例用手写的 3 行最小包（解开再压回 2.8MB 内置包要 0.7s）。
// ============================================================
import { describe, expect, it, vi } from 'vitest';
import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate';

vi.mock('../../dataModel/salesIngest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../dataModel/salesIngest')>();
  return { ...actual, normalizeSalesRows: vi.fn(actual.normalizeSalesRows) };
});

import { normalizeSalesRows } from '../../dataModel/salesIngest';
import { marketBasis } from '../priceWindows';
import {
  applyDataPack, dataMeta, dimBenchmark, dimPromo, dimChannel, dimFx, dimProduct, dimRegion, dimTier, dimTime,
  factPriceWeekly, factSalesWeekly, type PricelensDataPack,
} from '../index';

/** 周度事实国家的渠道（内置 dim_channel 首行不保证是周度国家，挑一个确定的） */
const WEEKLY_CHANNEL = dimChannel.find((c) => c.channel_id.startsWith('RU:')) ?? dimChannel[0];

/** 最小合法包：维表用内置的活引用（置换时同引用自换 = 维表不动），事实包是手写的 3 行
 *  （2 周 × 2 SKU）。SKU 表给 2 个——非整数索引只有落在 [0, 表长) 之内才越不过既有的越界检查。 */
const tinyPack = (sales: PricelensDataPack['sales'] = []): PricelensDataPack => {
  const fact = {
    v: 1, weeks: [dimTime[0].week_id, dimTime[1].week_id], skus: [dimProduct[0].sku_id, dimProduct[1].sku_id],
    channels: [WEEKLY_CHANNEL.channel_id],
    dict: { url: ['https://example.test/a'], shot: [''], inst: [null], promo: [null], seller: ['—'] },
    cols: {
      w: [0, 1, 0], s: [0, 0, 1], h: [0, 0, 0], rrp: [100, 100, 100], p: [90, 80, 70], fx: [1, 1, 1], dd: [null, null, null],
      da: [null, null, null], b: [0, 0, 0], inst: [0, 0, 0], promo: [0, 0, 0], url: [0, 0, 0], shot: [0, 0, 0], seller: [0, 0, 0],
      t: ['2026-10-07 10:00', '2026-10-14 10:00', '2026-10-07 10:00'],
    },
  };
  return {
    kind: 'pricelens-data-pack', v: 2, generatedAt: '2026-11-29T00:00:00.000Z', dims: {
      region: dimRegion, product: dimProduct, channel: dimChannel, time: dimTime, fx: dimFx, promo: dimPromo,
      benchmark: dimBenchmark, tier: dimTier,
    },
    factPackB64: btoa(String.fromCharCode(...gzipSync(strToU8(JSON.stringify(fact))))),
    sales,
  };
};

/** 改事实包列（解开 → 改 → 压回）；维表不动 */
const withFactCols = (mutate: (cols: Record<string, unknown[]>) => void): PricelensDataPack => {
  const pack = tinyPack();
  const fact = JSON.parse(strFromU8(gunzipSync(Uint8Array.from(atob(pack.factPackB64), (ch) => ch.charCodeAt(0))))) as Record<string, unknown>;
  mutate(fact.cols as Record<string, unknown[]>);
  pack.factPackB64 = btoa(String.fromCharCode(...gzipSync(strToU8(JSON.stringify(fact)))));
  return pack;
};

/** 内存态快照：导出引用不变的前提下，逐项记下「当前装的是哪一份数据」 */
const memoryState = () => ({
  meta: dataMeta(),
  weeklyLen: factPriceWeekly.length,
  weeklyHead: factPriceWeekly[0],
  salesLen: factSalesWeekly.length,
  productLen: dimProduct.length,
  productHead: dimProduct[0],
  productIds: dimProduct.slice(0, 3).map((p) => p?.sku_id ?? null), // 安全读：维表被污染成含 null 时快照自身不崩
  timeIds: dimTime.map((t) => t.week_id),
  channelHead: dimChannel[0],
  regionHead: dimRegion[0],
  fxHead: dimFx[0],
  tierKeys: Object.keys(dimTier),
  benchLen: dimBenchmark.length,
});

/** 拒绝 + 报出具体原因 + 内存态逐项不变 */
const expectRejected = (pack: unknown, error: RegExp, why: string): void => {
  const before = memoryState();
  const applied = applyDataPack(pack);
  expect(applied.ok, `${why}：${applied.ok ? '' : applied.error}`).toBe(false);
  if (applied.ok) return;
  expect(applied.error).toMatch(error);
  expect(memoryState(), `${why}：失败后内存态不得改变`).toEqual(before);
};

describe('applyDataPack 校验缺口（2026-11-29 审计修复 P2-6）', () => {
  it('Pages 清单条数与实际行数不同，原有数据和筛选依据保持不变', () => {
    const before = memoryState();
    expect(applyDataPack(tinyPack(), 4)).toMatchObject({ ok: false, error: expect.stringMatching(/条数/) });
    expect(memoryState()).toEqual(before);
  });

  it('Pages 分国包的价格或销量不属于目标国家时，保留原数据', () => {
    const before = memoryState();
    const country = WEEKLY_CHANNEL.country_code;
    const other = country === 'RU' ? 'DE' : 'RU';
    expect(applyDataPack(tinyPack(), 3, other)).toMatchObject({ ok: false, error: expect.stringMatching(/国家/) });
    const sales = [{ country: other, product: 'test', qty: 1, periodId: '202651' }];
    expect(applyDataPack(tinyPack(sales), 3, country)).toMatchObject({ ok: false, error: expect.stringMatching(/国家/) });
    expect(memoryState()).toEqual(before);
  });

  it.each([
    ['null（NaN 经 JSON 落盘的形态）', null],
    ['1.5', 1.5],
    ['字符串 "0"', '0'],
  ])('周索引为 %s → ok:false 报索引不是整数，内存态不变', (_, value) => {
    expectRejected(withFactCols((cols) => { cols.w[1] = value; }), /结构无效.*行 1 的 w 索引不是整数/, `w=${String(value)}`);
  });

  it('SKU 索引 1.5 → ok:false（此前落成 sku_id: undefined），内存态不变', () => {
    expectRejected(withFactCols((cols) => { cols.s[0] = 1.5; }), /行 0 的 s 索引不是整数（1\.5）/, 's=1.5');
  });

  it('字典索引 NaN 形态（null）→ ok:false，内存态不变', () => {
    expectRejected(withFactCols((cols) => { cols.url[0] = null; }), /行 0 的 url 索引不是整数（null）/, 'url=null');
  });

  it.each([
    ['成交价为负', (cols: Record<string, unknown[]>) => { cols.p[0] = -5; }, /行 0 的 p 价格为负数或不是有限数（-5）/],
    ['RRP 为负', (cols: Record<string, unknown[]>) => { cols.rrp[1] = -1; }, /行 1 的 rrp 价格为负数或不是有限数（-1）/],
    ['成交价是字符串', (cols: Record<string, unknown[]>) => { cols.p[0] = '90'; }, /行 0 的 p 价格为负数或不是有限数（"90"）/],
    ['成交价是布尔值', (cols: Record<string, unknown[]>) => { cols.p[0] = true; }, /行 0 的 p 价格为负数或不是有限数（true）/],
  ])('%s → ok:false，内存态不变', (_, mutate, error) => {
    expectRejected(withFactCols(mutate), error, '价格');
  });

  it('维表 product 含 null 行 → ok:false 报维表与行号，内存态不变（此前置换到一半才崩，留下半套状态）', () => {
    const before = memoryState();
    const pack = tinyPack();
    pack.dims = { ...pack.dims, product: [pack.dims.product[0], null as unknown as typeof pack.dims.product[number]] };
    const applied = applyDataPack(pack);
    // 失败点（310ea44）：维表已被换成 [行, null]、事实还是旧的，随后重建索引读 null.sku_id 才抛错
    expect(applied.ok).toBe(false);
    expect(memoryState(), '留下半套状态：维表已换、事实未换').toEqual(before);
    if (!applied.ok) expect(applied.error).toMatch(/维表 product 第 2 行不是对象/);
  });

  it('维表行是数组而不是对象 → ok:false，内存态不变', () => {
    const pack = tinyPack();
    pack.dims = { ...pack.dims, channel: [[]] as unknown as typeof pack.dims.channel };
    expectRejected(pack, /维表 channel 第 1 行不是对象/, 'channel [[]]');
  });

  it.each([
    ['product', 'sku_id', (d: PricelensDataPack['dims']) => ({ ...d, product: [...d.product, d.product[0]] })],
    ['channel', 'channel_id', (d: PricelensDataPack['dims']) => ({ ...d, channel: [...d.channel, d.channel[0]] })],
    ['time', 'week_id', (d: PricelensDataPack['dims']) => ({ ...d, time: [...d.time, d.time[0]] })],
  ])('维表 %s 的 %s 重复 → ok:false 报重复的 id，内存态不变', (name, key, replace) => {
    const pack = tinyPack();
    const dims = replace(pack.dims) as PricelensDataPack['dims'];
    pack.dims = dims;
    const id = (dims as unknown as Record<string, Array<Record<string, unknown>>>)[name][0][key];
    expectRejected(pack, new RegExp(`维表 ${name} 的 ${key} 重复：${String(id)}`), `${name} 重复 ${key}`);
  });

  it('dimTime 未按 week_id 升序（倒序）→ ok:false，内存态不变', () => {
    const pack = tinyPack();
    pack.dims = { ...pack.dims, time: [...pack.dims.time].reverse() };
    expectRejected(pack, /维表 time 未按 week_id 升序（第 2 行 \d+ 排在 \d+ 之后）/, 'time 倒序');
  });

  it('查表键列不是字符串 → ok:false，内存态不变；region 等无键维表只查是不是对象', () => {
    const pack = tinyPack();
    pack.dims = { ...pack.dims, region: [{ ...pack.dims.region[0], country_code: '' }, ...pack.dims.region.slice(1)] };
    expect(applyDataPack(pack).ok).toBe(true); // 对照：region 不设键约束，这个包能应用
    pack.dims = { ...pack.dims, product: [{ ...pack.dims.product[0], sku_id: 42 }, ...pack.dims.product.slice(1)] as unknown as typeof pack.dims.product };
    expectRejected(pack, /维表 product 第 1 行的 sku_id 为空或不是字符串/, 'sku_id=42');
  });
});

describe('被全站直接读取的维表字段形状（2026-12-04 审计 E-33）', () => {
  it('product.countries 不是数组 → 装载时拒收并点名维表 / 行 / 字段（此前要到渲染期 .includes 才抛错，而包已经置换进去）', () => {
    const pack = tinyPack();
    pack.dims = { ...pack.dims, product: [{ ...pack.dims.product[0], countries: 'RU' }, ...pack.dims.product.slice(1)] as unknown as typeof pack.dims.product };
    expectRejected(pack, /维表 product 第 1 行的 countries 应为字符串数组/, 'countries=字符串');
  });

  it('region.default_own_models 不是对象 / fx.per_usd 不是正数 / time.week_wed_date 不是日期 → 同样拒收', () => {
    const cases: Array<[string, (p: PricelensDataPack) => void, RegExp]> = [
      ['default_own_models', (p) => { p.dims = { ...p.dims, region: [{ ...p.dims.region[0], default_own_models: null }, ...p.dims.region.slice(1)] as unknown as typeof p.dims.region }; }, /维表 region 第 1 行的 default_own_models 应为对象/],
      ['per_usd=0', (p) => { p.dims = { ...p.dims, fx: [{ ...p.dims.fx[0], per_usd: 0 }, ...p.dims.fx.slice(1)] }; }, /维表 fx 第 1 行的 per_usd 应为正数/],
      ['per_usd=NaN 形态 null', (p) => { p.dims = { ...p.dims, fx: [{ ...p.dims.fx[0], per_usd: null }, ...p.dims.fx.slice(1)] as unknown as typeof p.dims.fx }; }, /维表 fx 第 1 行的 per_usd 应为正数/],
      ['week_wed_date', (p) => { p.dims = { ...p.dims, time: [{ ...p.dims.time[0], week_wed_date: 20260506 }, ...p.dims.time.slice(1)] as unknown as typeof p.dims.time }; }, /维表 time 第 1 行的 week_wed_date 应为YYYY-MM-DD 日期/],
    ];
    for (const [why, mutate, error] of cases) {
      const pack = tinyPack();
      mutate(pack);
      expectRejected(pack, error, why);
    }
  });

  it('dim_tier 的 labels 不是按产业分组的对象 → 拒收', () => {
    const pack = tinyPack();
    pack.dims = { ...pack.dims, tier: { ...pack.dims.tier, labels: ['x'] } as unknown as typeof pack.dims.tier };
    expectRejected(pack, /维表 tier 的 labels 应为对象/, 'labels=数组');
  });
});

describe('applyDataPack 原子性：销量归一先于置换（2026-11-29 审计修复 P2-6）', () => {
  it('销量归一抛错 → ok:false，事实 / 销量 / 元信息一项都不动（此前维表与事实已先置换，留半套状态）', () => {
    const before = memoryState();
    const weeklyHeadBefore = factPriceWeekly[0];
    vi.mocked(normalizeSalesRows).mockImplementationOnce(() => {
      throw new Error('销量归一中途失败');
    });

    // 销量行 = 销量表已解析形态（modelId + 国家码；不再按型号名 / 国家名猜）
    const applied = applyDataPack(tinyPack([{ country: WEEKLY_CHANNEL.country_code, product: '', modelId: dimProduct[0].model_id, category1: '', periodId: dimTime[0].week_id, qty: 123 }]));

    expect(applied.ok).toBe(false);
    if (!applied.ok) expect(applied.error).toContain('销量归一中途失败');
    expect(factPriceWeekly[0]).toBe(weeklyHeadBefore); // 事实首行的对象身份都没变 = 根本没置换
    expect(memoryState()).toEqual(before);
  });
});

describe('对照（排在最后：这一例会改内存态）', () => {
  it('历史包按原始行序拼回，越界、错市场、顺序损坏均不污染近期价格', () => {
    const country = WEEKLY_CHANNEL.country_code;
    const start = dimTime[1].week_id;
    const before = dimTime[0].week_id;
    const sku = dimProduct[0].sku_id;
    const channel = WEEKLY_CHANNEL.channel_id;
    const slice = (keep: number[]) => withFactCols(cols => {
      for (const [key, col] of Object.entries(cols)) cols[key] = keep.map(i => col[i]);
    });
    const recent = slice([1]);
    const history = { country, start, factPackB64: slice([0, 2]).factPackB64, priceOrder: '101', salesOrder: '' };
    const basis = {
      medians: { [sku]: 85 }, coverage: [[sku, channel, '—', [before]] as [string, string, string, string[]]],
      channelRows: { [channel]: 2 }, scopes: { phone: { fromWeek: before, toWeek: start, records: 3 } },
    };
    expect(applyDataPack(recent, 1, country, { start, basis }).ok).toBe(true);
    expect(factPriceWeekly.map(r => r.price_local)).toEqual([80]);
    const first = factPriceWeekly[0];
    for (const bad of [
      { country: 'XX' }, { start: before }, { priceOrder: '100' }, { priceOrder: '1' },
      { priceOrder: '10x' }, { factPackB64: slice([1, 2]).factPackB64 },
    ]) {
      expect(applyDataPack(recent, 3, country, { start, history: { ...history, ...bad } }).ok).toBe(false);
      expect(factPriceWeekly[0]).toBe(first);
      expect(marketBasis(country)?.medians[sku]).toBe(85);
    }
    expect(applyDataPack(recent, 3, country, { start, history }).ok).toBe(true);
    expect(factPriceWeekly.map(r => r.price_local)).toEqual([90, 80, 70]);
    expect(marketBasis(country)).toBeUndefined();
  });

  it('最小包本身可以应用——上面所有的拒绝都来自各自的畸形改动', () => {
    // 销量行 = 销量表已解析形态（modelId + 国家码；不再按型号名 / 国家名猜）
    const applied = applyDataPack(tinyPack([{ country: WEEKLY_CHANNEL.country_code, product: '', modelId: dimProduct[0].model_id, category1: '', periodId: dimTime[0].week_id, qty: 123 }]));

    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.counts.factWeekly).toBe(3);
    expect(applied.counts.factSales).toBe(1);
    expect(factPriceWeekly).toHaveLength(3);
    expect(factSalesWeekly).toHaveLength(1);
  });

  it('内存态快照能察觉置换（换了 SKU 维表后 productLen 变）——上面的「不变」断言不是空转', () => {
    const before = memoryState();
    const pack = tinyPack();
    pack.dims = { ...pack.dims, product: [pack.dims.product[0]] };
    expect(applyDataPack(pack).ok).toBe(true);
    expect(memoryState()).not.toEqual(before);
    expect(dimProduct).toHaveLength(1);
  });
});
