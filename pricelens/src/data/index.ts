// ============================================================
// 数据装载层（唯一定点，2026-12-01 数据重构）：10 张表 → 数据包（server/pack_builder.py）。
// 两种来源、同一份打包规则：
//   - 静态模式（GitHub Pages）：scripts/build_static_pack.py 生成的内置文件（本目录 dim_*.json /
//     fact_pack_gzip.b64.txt / sales_prevgen_gzip.b64.txt），模块加载时同步解压展开；
//   - 服务器模式：启动时 GET /api/pack，applyDataPack 原位置换全部导出数组（引用不变）。
// 事实包 = 列式 JSON（周 / SKU / 渠道走索引、长文本走字典）→ gzip → base64。
// 系统里只有通用规则：不按具体型号 / 品牌 / 国家分支。
// ============================================================
import { gunzipSync, strFromU8 } from 'fflate';
import type {
  DimBenchmark,
  DimBrandOrder,
  DimChannel,
  DimDefaultPresentation,
  DimFx,
  DimProduct,
  DimPromo,
  DimRegion,
  DimTier,
  DimTime,
  FactPriceWeekly,
  FactSalesWeekly,
  PrevGenGroup,
  PrevGenTarget,
  SalesSourceRow,
} from '../dataModel/types';
import { normalizePeriodId, normalizeSalesRows } from '../dataModel/salesIngest';
import { indexBasis, restoreOffsets, restoreOrder, setMarketBasis, type EarlierRows, type PriceWindow } from './priceWindows';
import { CONFIG_CHANGED_EVENT } from '../state/lplKeys';
import regionJson from './dim_region.json';
// 内置包的元信息（scripts/build_static_pack.py 写出：生成时间 / 表版本 / PackBuilder meta）
import builtinPackMeta from './meta.json';
import productJson from './dim_product.json';
import channelJson from './dim_channel.json';
import timeJson from './dim_time.json';
import fxJson from './dim_fx.json';
import promoJson from './dim_promo.json';
import benchmarkJson from './dim_benchmark.json';
import brandOrderJson from './dim_brandOrder.json';
import defaultPresentationJson from './dim_default_presentation.json';
import tierJson from './dim_tier.json';
import packB64 from './fact_pack_gzip.b64.txt?raw';
import salesPrevGenB64 from './sales_prevgen_gzip.b64.txt?raw';

export const dimRegion = regionJson as unknown as DimRegion[];
export const dimProduct = productJson as unknown as DimProduct[];
export const dimChannel = channelJson as unknown as DimChannel[];
export const dimTime = timeJson as unknown as DimTime[];
export const dimFx = fxJson as unknown as DimFx[];
export const dimPromo = promoJson as unknown as DimPromo[];
export const dimBenchmark = benchmarkJson as unknown as DimBenchmark[];
export const dimBrandOrder = brandOrderJson as unknown as DimBrandOrder[];
export const dimDefaultPresentation = defaultPresentationJson as unknown as DimDefaultPresentation[];
export const dimTier = tierJson as unknown as DimTier;

interface FactPack {
  v: number;
  weeks: string[];
  skus: string[];
  channels: string[];
  dict: {
    url: string[];
    shot: string[];
    inst: (string | null)[];
    promo: (string | null)[];
    seller: string[];
    /** 候选颜色字典（可选，旧数据包无此字段） */
    candColor?: string[];
    /** 候选店铺字典（可选，旧数据包无此字段） */
    candStore?: string[];
  };
  cols: {
    w: number[]; s: number[]; h: number[];
    rrp: (number | null)[]; p: (number | null)[];
    fx: number[]; dd: (number | null)[]; da: (number | null)[];
    b: number[]; inst: number[]; promo: number[]; url: number[]; shot: number[]; seller: number[]; t: string[];
    /** 价格主表行ID 的数字部分（P + 7 位）；缺列 = 无行ID */
    rid?: number[];
    /** 采信版本（价格主表「采信」=是 → 1）；缺列 = 全部未采信（旧数据包兼容） */
    tr?: number[];
    /** 候选颜色字典索引（可选，旧数据包兼容） */
    ccol?: number[];
    /** 候选店铺字典索引（可选，旧数据包兼容） */
    cstore?: number[];
  };
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

const gunzipJson = <T,>(b64: string): T => JSON.parse(strFromU8(gunzipSync(b64ToBytes(b64.trim())))) as T;

const round2 = (v: number): number => Math.round(v * 100) / 100;

/** 索引列：必须是整数。null（NaN 经 JSON 落盘的形态）/ 1.5 / "0" 此前都能越过越界比较
 *  （比较结果全为 false），落成 week_id / sku_id: undefined（2026-11-29 审计修复 P2-6） */
const FACT_INDEX_COLS = ['w', 's', 'h', 'inst', 'promo', 'url', 'shot', 'seller'] as const;

/** 价格列的合法取值：缺采（null）或非负有限数——负价 / 字符串此前原样放行进图 */
const isPrice = (v: unknown): boolean => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);

/** 报错里回显坏值：字符串带引号（"0" 与 0 分得清），字面 NaN 不显示成它的 JSON 形态 null */
const shown = (v: unknown): string => (typeof v === 'number' && Number.isNaN(v) ? 'NaN' : String(JSON.stringify(v)));

/** 维表行的最小形状校验（2026-11-29 审计修复 P2-6）：每一行都得是非数组对象；
 *  product.sku_id / channel.channel_id / time.week_id 必须是非空字符串且唯一（全站查表键）；
 *  dimTime 按 week_id 升序（图表按下标切桶的前提）。返回 null = 通过。 */
function validateDims(dims: PricelensDataPack['dims']): string | null {
  for (const name of ['region', 'product', 'channel', 'time', 'fx', 'promo', 'benchmark'] as const) {
    const rows = dims[name] as unknown as unknown[];
    for (let i = 0; i < rows.length; i++) {
      const row: unknown = rows[i];
      if (row == null || typeof row !== 'object' || Array.isArray(row)) return `维表 ${name} 第 ${i + 1} 行不是对象`;
    }
  }
  for (const [name, idKey] of [['product', 'sku_id'], ['channel', 'channel_id'], ['time', 'week_id']] as const) {
    const rows = dims[name] as unknown as Record<string, unknown>[];
    const seen = new Set<string>();
    for (let i = 0; i < rows.length; i++) {
      const id: unknown = rows[i][idKey];
      if (typeof id !== 'string' || !id) return `维表 ${name} 第 ${i + 1} 行的 ${idKey} 为空或不是字符串`;
      if (seen.has(id)) return `维表 ${name} 的 ${idKey} 重复：${id}`;
      seen.add(id);
    }
  }
  const weeks = dims.time.map((t) => t.week_id);
  for (let i = 1; i < weeks.length; i++) {
    if (weeks[i] < weeks[i - 1]) return `维表 time 未按 week_id 升序（第 ${i + 1} 行 ${weeks[i]} 排在 ${weeks[i - 1]} 之后）`;
  }
  return validateDimFields(dims);
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isNonEmptyStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPlainObject = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);

/** 被全站直接读取的维表字段的最小形状（2026-12-04 审计 E-33）。此前只查「是不是对象」和三个键列，
 *  `product.countries` 这类字段形状不对要到渲染期才抛 TypeError——而包已经置换进去、applyDataPack
 *  已经回了 ok:true。现在装载时就拒收并点名维表 / 行 / 字段。region 的键列仍不设约束（P2-6 既定）。 */
const DIM_FIELD_RULES: Array<{ name: keyof PricelensDataPack['dims']; field: string; ok: (v: unknown) => boolean; expect: string }> = [
  { name: 'product', field: 'model_id', ok: isNonEmptyStr, expect: '非空字符串' },
  { name: 'product', field: 'industry', ok: isNonEmptyStr, expect: '非空字符串' },
  { name: 'product', field: 'romram', ok: isStr, expect: '字符串' },
  { name: 'product', field: 'countries', ok: isStrArray, expect: '字符串数组' },
  { name: 'product', field: 'tier_by_country', ok: isPlainObject, expect: '对象' },
  { name: 'product', field: 'ref_price_usd', ok: (v) => v == null || isFiniteNum(v), expect: '数值或 null' },
  { name: 'region', field: 'enabled', ok: (v) => typeof v === 'boolean', expect: '布尔值' },
  { name: 'region', field: 'core_platforms', ok: isStrArray, expect: '字符串数组' },
  { name: 'region', field: 'default_own_models', ok: isPlainObject, expect: '对象' },
  { name: 'region', field: 'currency', ok: (v) => v == null || isNonEmptyStr(v), expect: '非空字符串或 null' },
  { name: 'region', field: 'default_platform', ok: (v) => v == null || isNonEmptyStr(v), expect: '非空字符串或 null' },
  { name: 'channel', field: 'country_code', ok: isNonEmptyStr, expect: '非空字符串' },
  { name: 'time', field: 'week_wed_date', ok: (v) => isStr(v) && /^\d{4}-\d{2}-\d{2}$/.test(v), expect: 'YYYY-MM-DD 日期' },
  { name: 'time', field: 'month_id', ok: isNonEmptyStr, expect: '非空字符串' },
  { name: 'time', field: 'quarter_id', ok: isNonEmptyStr, expect: '非空字符串' },
  { name: 'fx', field: 'currency', ok: isNonEmptyStr, expect: '非空字符串' },
  { name: 'fx', field: 'month_id', ok: isNonEmptyStr, expect: '非空字符串' },
  { name: 'fx', field: 'per_usd', ok: (v) => isFiniteNum(v) && v > 0, expect: '正数' },
  { name: 'benchmark', field: 'own_model_id', ok: isNonEmptyStr, expect: '非空字符串' },
  { name: 'benchmark', field: 'competitor_sku_id', ok: isNonEmptyStr, expect: '非空字符串' },
  { name: 'benchmark', field: 'sort', ok: isFiniteNum, expect: '数值' },
  { name: 'promo', field: 'promo_id', ok: isNonEmptyStr, expect: '非空字符串' },
];

function validateDimFields(dims: PricelensDataPack['dims']): string | null {
  for (const rule of DIM_FIELD_RULES) {
    const rows = dims[rule.name] as unknown as Record<string, unknown>[];
    for (let i = 0; i < rows.length; i++) {
      if (!rule.ok(rows[i][rule.field])) return `维表 ${rule.name} 第 ${i + 1} 行的 ${rule.field} 应为${rule.expect}`;
    }
  }
  // dim_tier：两个按产业分组的映射（ladders = 各产业档位序列，labels = 各产业档位显示名）
  for (const field of ['ladders', 'labels'] as const) {
    const group = (dims.tier as unknown as Record<string, unknown>)[field];
    if (!isPlainObject(group)) return `维表 tier 的 ${field} 应为对象`;
    for (const [industry, value] of Object.entries(group)) {
      if (!isPlainObject(value) && !isStrArray(value)) return `维表 tier 的 ${field}.${industry} 应为对象或字符串数组`;
    }
  }
  if (dims.brandOrder != null) {
    for (let i = 0; i < dims.brandOrder.length; i++) {
      const row = dims.brandOrder[i] as unknown as Record<string, unknown>;
      if (!isStrArray(row.brands)) return `维表 brandOrder 第 ${i + 1} 行的 brands 应为字符串数组`;
    }
  }
  if (dims.defaultPresentation != null) {
    if (!Array.isArray(dims.defaultPresentation)) return '维表 defaultPresentation 应为数组';
    for (let i = 0; i < dims.defaultPresentation.length; i++) {
      const row: unknown = dims.defaultPresentation[i];
      if (!isPlainObject(row)) return `维表 defaultPresentation 第 ${i + 1} 行不是对象`;
      if (row.country_code !== null && !isNonEmptyStr(row.country_code)) return `维表 defaultPresentation 第 ${i + 1} 行的 country_code 应为非空字符串或 null`;
      if (!isNonEmptyStr(row.industry)) return `维表 defaultPresentation 第 ${i + 1} 行的 industry 应为非空字符串`;
      if (!isFiniteNum(row.sort)) return `维表 defaultPresentation 第 ${i + 1} 行的 sort 应为数值`;
      if (!isNonEmptyStr(row.own_model_id)) return `维表 defaultPresentation 第 ${i + 1} 行的 own_model_id 应为非空字符串`;
      if (!isStr(row.own_romram)) return `维表 defaultPresentation 第 ${i + 1} 行的 own_romram 应为字符串`;
      if (!isStrArray(row.own_sku_ids)) return `维表 defaultPresentation 第 ${i + 1} 行的 own_sku_ids 应为字符串数组`;
      if (!isStrArray(row.competitor_sku_ids)) return `维表 defaultPresentation 第 ${i + 1} 行的 competitor_sku_ids 应为字符串数组`;
      if (row.note !== undefined && !isStr(row.note)) return `维表 defaultPresentation 第 ${i + 1} 行的 note 应为字符串`;
    }
  }
  return null;
}

/** 解码前的结构校验（2026-11-16 审视修复）：「能解压」≠「结构完好」——列长错位会静默产出
 *  undefined 行、fx≤0 会产出 Infinity 价格直接进图。任何一条不满足即抛错，走 applyDataPack
 *  的整体放弃。 */
function validateFactPack(pack: FactPack): void {
  const fail = (msg: string): never => { throw new Error(`事实包结构无效：${msg}`); };
  const { weeks, skus, channels, dict, cols } = pack;
  if (!Array.isArray(weeks) || !weeks.every((w) => typeof w === 'string')) fail('weeks 表缺失或非字符串数组');
  if (!Array.isArray(skus) || !skus.every((s) => typeof s === 'string')) fail('skus 表缺失或非字符串数组');
  if (!Array.isArray(channels) || !channels.every((c) => typeof c === 'string')) fail('channels 表缺失或非字符串数组');
  for (const key of ['url', 'shot', 'inst', 'promo', 'seller'] as const) {
    if (!Array.isArray(dict?.[key])) fail(`字典 ${key} 缺失`);
  }
  const n = cols?.w?.length;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) fail('列式数据长度无效');
  for (const key of ['w', 's', 'h', 'rrp', 'p', 'fx', 'dd', 'da', 'b', 'inst', 'promo', 'url', 'shot', 'seller', 't'] as const) {
    const col = cols[key];
    if (!Array.isArray(col) || col.length !== n) fail(`列 ${key} 长度 (${col?.length}) 与行数 (${n}) 不一致`);
  }
  if (cols.rid != null && (!Array.isArray(cols.rid) || cols.rid.length !== n)) fail(`列 rid 长度 (${cols.rid?.length}) 与行数 (${n}) 不一致`);
  if (cols.tr != null && (!Array.isArray(cols.tr) || cols.tr.length !== n)) fail(`列 tr 长度 (${cols.tr?.length}) 与行数 (${n}) 不一致`);
  if (cols.ccol != null) {
    if (!Array.isArray(dict.candColor)) fail('字典 candColor 缺失');
    if (!Array.isArray(cols.ccol) || cols.ccol.length !== n) fail(`列 ccol 长度 (${cols.ccol?.length}) 与行数 (${n}) 不一致`);
  }
  if (cols.cstore != null) {
    if (!Array.isArray(dict.candStore)) fail('字典 candStore 缺失');
    if (!Array.isArray(cols.cstore) || cols.cstore.length !== n) fail(`列 cstore 长度 (${cols.cstore?.length}) 与行数 (${n}) 不一致`);
  }
  for (let i = 0; i < n; i++) {
    for (const key of FACT_INDEX_COLS) {
      const v = cols[key][i];
      if (typeof v !== 'number' || !Number.isInteger(v)) fail(`行 ${i} 的 ${key} 索引不是整数（${shown(v)}）`);
    }
    if (cols.w[i] < 0 || cols.w[i] >= weeks.length) fail(`行 ${i} 的周索引越界`);
    if (cols.s[i] < 0 || cols.s[i] >= skus.length) fail(`行 ${i} 的 SKU 索引越界`);
    if (cols.h[i] < 0 || cols.h[i] >= channels.length) fail(`行 ${i} 的渠道索引越界`);
    const fx = cols.fx[i];
    if (typeof fx !== 'number' || !Number.isFinite(fx) || fx <= 0) fail(`行 ${i} 的汇率非正数（会产生 Infinity 价格）`);
    if (!isPrice(cols.rrp[i])) fail(`行 ${i} 的 rrp 价格为负数或不是有限数（${shown(cols.rrp[i])}）`);
    if (!isPrice(cols.p[i])) fail(`行 ${i} 的 p 价格为负数或不是有限数（${shown(cols.p[i])}）`);
    if (cols.inst[i] < 0 || cols.inst[i] >= dict.inst.length
      || cols.promo[i] < 0 || cols.promo[i] >= dict.promo.length
      || cols.url[i] < 0 || cols.url[i] >= dict.url.length
      || cols.shot[i] < 0 || cols.shot[i] >= dict.shot.length
      || cols.seller[i] < 0 || cols.seller[i] >= dict.seller.length) {
      fail(`行 ${i} 的字典索引越界`);
    }
    if (cols.ccol != null) {
      const ci = cols.ccol[i];
      if (typeof ci !== 'number' || !Number.isInteger(ci) || ci < 0 || ci >= dict.candColor!.length) {
        fail(`行 ${i} 的 ccol 索引越界（${shown(ci)}）`);
      }
    }
    if (cols.cstore != null) {
      const si = cols.cstore[i];
      if (typeof si !== 'number' || !Number.isInteger(si) || si < 0 || si >= dict.candStore!.length) {
        fail(`行 ${i} 的 cstore 索引越界（${shown(si)}）`);
      }
    }
  }
}

/** 行ID 数字 → 'P0000001'（0 / 缺 = 无行ID） */
const rowIdOf = (n: number | undefined): string | undefined => (n ? `P${String(n).padStart(7, '0')}` : undefined);

function decodePack(pack: FactPack): FactPriceWeekly[] {
  const { weeks, skus, channels, dict, cols } = pack;
  const n = cols.w.length;
  const out: FactPriceWeekly[] = new Array(n);
  const ccOfChannel = channels.map((c) => c.split(':')[0]);
  for (let i = 0; i < n; i++) {
    const fx = cols.fx[i];
    const rrp = cols.rrp[i];
    const price = cols.p[i];
    const rowId = rowIdOf(cols.rid?.[i]);
    out[i] = {
      week_id: weeks[cols.w[i]],
      sku_id: skus[cols.s[i]],
      country_code: ccOfChannel[cols.h[i]],
      channel_id: channels[cols.h[i]],
      seller: dict.seller[cols.seller[i]],
      rrp_local: rrp,
      price_local: price,
      fx,
      rrp_usd: rrp == null ? null : round2(rrp / fx),
      price_usd: price == null ? null : round2(price / fx),
      discount_display: cols.dd[i],
      discount_actual: cols.da[i],
      bundle: cols.b[i] === 1,
      installment: dict.inst[cols.inst[i]] ?? null,
      promo_text: dict.promo[cols.promo[i]] ?? null,
      url: dict.url[cols.url[i]],
      screenshot: dict.shot[cols.shot[i]],
      crawled_at: cols.t[i],
      crawl_status: 'ok',
      ...(rowId ? { row_id: rowId } : {}),
      ...(cols.tr?.[i] === 1 ? { trusted: true } : {}),
      ...(cols.ccol != null && dict.candColor?.[cols.ccol[i]] ? { cand_color: dict.candColor[cols.ccol[i]] } : {}),
      ...(cols.cstore != null && dict.candStore?.[cols.cstore[i]] ? { cand_store: dict.candStore[cols.cstore[i]] } : {}),
    };
  }
  return out;
}

export const factPriceWeekly: FactPriceWeekly[] = decodePack(gunzipJson<FactPack>(packB64));

// ---------------- 销量 + 上一代（内置：sales_prevgen_gzip.b64.txt 列式；服务器：包内 sales / prevGen） ----------------

interface StaticSalesPrevGen {
  sales: {
    dict: { cc: string[]; model: string[]; cat: string[]; period: string[]; type: string[] };
    rows: [number, number, number, number, number, number, number, number, number?, number?][];
  };
  prevGen: PrevGenGroup[];
}

function expandStaticSales(s: StaticSalesPrevGen['sales']): SalesSourceRow[] {
  const d = s.dict;
  return s.rows.map(([cc, model, c1, c2, c3, period, qty, type, c4, c5]) => ({
    country: d.cc[cc], product: '', modelId: d.model[model], category1: d.cat[c1], category2: d.cat[c2],
    category3: d.cat[c3], category4: c4 == null ? '' : d.cat[c4], category5: c5 == null ? '' : d.cat[c5],
    periodId: d.period[period], qty, psiType: d.type[type] || null,
  }));
}

const builtinSalesPrevGen = gunzipJson<StaticSalesPrevGen>(salesPrevGenB64);

/** 已解析销量事实（销量表）；数据包置换时原位置换（引用不变） */
const builtinSales = normalizeSalesRows(expandStaticSales(builtinSalesPrevGen.sales), {
  regions: dimRegion, products: dimProduct,
});
export const factSalesWeekly: FactSalesWeekly[] = builtinSales.facts;

// ---------------- 数据包 ----------------

/** 数据包 v2（server/pack_builder.py 产出）：维表 + gzip 事实包 + 销量 + 上一代映射 + 元信息。 */
export interface PricelensDataPack {
  kind: 'pricelens-data-pack';
  v: 2;
  generatedAt: string;
  /** 10 张表内容的版本（sha256 前 12 位）；同版本 = 同一份数据 */
  tablesVersion?: string;
  dims: {
    region: DimRegion[];
    product: DimProduct[];
    channel: DimChannel[];
    time: DimTime[];
    fx: DimFx[];
    promo: DimPromo[];
    benchmark: DimBenchmark[];
    tier: DimTier;
    /** 对比品牌顺序配置；旧包没有这一段 = 没有配置（按字母序） */
    brandOrder?: DimBrandOrder[];
    /** 国家产业默认呈现；旧包没有这一段 = 空（回退 dimRegion.default_own_models） */
    defaultPresentation?: DimDefaultPresentation[];
  };
  factPackB64: string;
  /** 销量表列式 gzip 包（服务端 v2.1 起与静态包同构，优先于明文 sales 对象） */
  salesPackB64?: string;
  /** 销量表行（已解析：带 modelId）；空 / 缺省 = 销量走估算 */
  sales?: SalesSourceRow[];
  /** 上一代配置映射（当前「型号 × 配置组」→ 上一代配置组列表）；缺省 = 无上一代关系 */
  prevGen?: PrevGenGroup[];
}

export interface DataPackMeta {
  source: 'builtin' | 'server';
  /** 仅分国加载的 Pages 版本有此项。 */
  market?: string;
  /** 数据包生成时间；内置包 = 打包时间（meta.json 的 generatedAt），读不到 = null */
  generatedAt: string | null;
  /** 应用时间；内置 = null */
  appliedAt: string | null;
  /** 10 张表内容版本 */
  tablesVersion: string | null;
  counts: {
    factWeekly: number;
    factSales: number;
    products: number;
    channels: number;
    regions: number;
    timeBuckets: number;
  };
  /** 销量行里型号不在当前维表 / 周期间非法被跳过的行数 */
  salesUnmatched: number;
  salesSkipped: number;
  /** 销量行配置与产品树对不上、取不到数的行数（2026-12-04 审计修复 E-02 / E-21） */
  salesConfigUnmatched: number;
}

const countsNow = (): DataPackMeta['counts'] => ({
  factWeekly: factPriceWeekly.length,
  factSales: factSalesWeekly.length,
  products: dimProduct.length,
  channels: dimChannel.length,
  regions: dimRegion.length,
  timeBuckets: dimTime.length,
});

let dataMetaState: DataPackMeta = {
  source: 'builtin',
  // 内置包的生成时间取自 meta.json——此前恒为 null，管理台「数据状态」卡的生成时间只能写「—」（2026-12-04 审计 E-34）
  generatedAt: typeof builtinPackMeta.generatedAt === 'string' && builtinPackMeta.generatedAt ? builtinPackMeta.generatedAt : null,
  appliedAt: null,
  tablesVersion: (gunzipJson<{ tablesVersion?: string }>(salesPrevGenB64).tablesVersion) ?? null,
  counts: countsNow(),
  // 内置包的销量归一计数同样留底（此前静态路径直接丢弃，界面无从得知销量丢行）
  salesUnmatched: builtinSales.unmatched,
  salesSkipped: builtinSales.skipped,
  salesConfigUnmatched: builtinSales.configUnmatched,
};
export function dataMeta(): DataPackMeta {
  return { ...dataMetaState, counts: { ...dataMetaState.counts } };
}

const replaceInPlace = <T,>(target: T[], next: T[]): void => {
  if (target === next) return;
  target.length = 0;
  for (const item of next) target.push(item);
};

const rebuildFxIndex = (): void => {
  latestFxByCurrency.clear();
  for (const f of [...dimFx].sort((a, b) => (a.month_id < b.month_id ? -1 : 1))) latestFxByCurrency.set(f.currency, f.per_usd);
};

/** sku → 主数据行活索引（2026-11-19）：applyDataPack 置换 dimProduct 后必须重建。
 *  消费方一律走 productRowBySku，不许再自建快照 Map。 */
let dataPackEpoch = 0;

/** 数据包置换纪元（每次 applyDataPack 原位置换成功自增 1），供下游缓存立即感知行级原地变更 */
export function getDataPackEpoch(): number {
  return dataPackEpoch;
}

let productIndex: Map<string, DimProduct> | null = null;
let productIndexEpoch = -1;
const rebuildProductIndex = (): void => {
  productIndex = new Map(dimProduct.map((p) => [p.sku_id, p]));
  productIndexEpoch = dataPackEpoch;
};
export function productRowBySku(skuId: string): DimProduct | undefined {
  let idx = productIndex;
  if (!idx || idx.size !== dimProduct.length || productIndexEpoch !== dataPackEpoch) {
    idx = new Map(dimProduct.map((p) => [p.sku_id, p]));
    productIndex = idx;
    productIndexEpoch = dataPackEpoch;
  }
  return idx.get(skuId);
}

// ---------------- 上一代配置映射 ----------------

/** 上一代配置映射的配置组键：与包内 prevGen[].r / p[].romram 同一取值（dims.product[].romram），
 *  只把空白归一成 '—'。非空值原样比较。 */
export function prevGenRomramKey(romram: string | null | undefined): string {
  const text = typeof romram === 'string' ? romram.trim() : '';
  return text === '' ? '—' : text;
}

const prevGenGroupKey = (modelId: string, romram: string | null | undefined): string =>
  `${modelId}|${prevGenRomramKey(romram)}`;

/** 数据包 prevGen 段的防御性解析：段缺失 / 非数组 = 空映射；形状不对的条目与目标逐个
 *  丢弃（辅助段不触发整包放弃）；同一当前组的目标去重，重复出现的当前组合并。 */
function parsePrevGen(raw: unknown): PrevGenGroup[] {
  if (!Array.isArray(raw)) return [];
  const byGroup = new Map<string, PrevGenGroup>();
  for (const item of raw) {
    if (item == null || typeof item !== 'object' || Array.isArray(item)) continue;
    const { m, r, p } = item as { m?: unknown; r?: unknown; p?: unknown };
    if (typeof m !== 'string' || !m || typeof r !== 'string' || !Array.isArray(p)) continue;
    const group = byGroup.get(prevGenGroupKey(m, r)) ?? { m, r, p: [] };
    for (const target of p) {
      if (!Array.isArray(target) || typeof target[0] !== 'string' || !target[0] || typeof target[1] !== 'string') continue;
      if (!group.p.some((x) => prevGenGroupKey(x[0], x[1]) === prevGenGroupKey(target[0], target[1]))) {
        group.p.push([target[0], target[1]]);
      }
    }
    if (group.p.length) byGroup.set(prevGenGroupKey(m, r), group);
  }
  return [...byGroup.values()];
}

let prevGenIndex: Map<string, PrevGenTarget[]> = new Map();
const setPrevGen = (raw: unknown): void => {
  prevGenIndex = new Map(parsePrevGen(raw).map((g) => [prevGenGroupKey(g.m, g.r), g.p]));
};
setPrevGen(builtinSalesPrevGen.prevGen);

/** 「当前配置组 → 上一代配置组」查表（「匹配上一代」的数据源）：无映射 = 空数组。
 *  romram 传主数据原值（ProductSelection.romram）即可，空白自动归一。 */
export function prevGenTargetsFor(modelId: string, romram: string | null | undefined): PrevGenTarget[] {
  const targets = prevGenIndex.get(prevGenGroupKey(modelId, romram));
  return targets ? [...targets] : [];
}

function decodeRows(p: PricelensDataPack | EarlierRows, compact = false) {
  const raw = gunzipJson<FactPack>(p.factPackB64);
  if (compact) restoreOffsets(raw);
  validateFactPack(raw);
  const sales = typeof p.salesPackB64 === 'string' && p.salesPackB64.trim()
    ? expandStaticSales(gunzipJson<StaticSalesPrevGen['sales']>(p.salesPackB64))
    : 'sales' in p && Array.isArray(p.sales) ? p.sales : [];
  return { decoded: decodePack(raw), sales };
}

function readWindow(p: PricelensDataPack, part: PriceWindow, country: string) {
  const { start } = part;
  const calendar = new Set(p.dims.time.map(r => r.week_id));
  if (!calendar.has(start)) throw new Error('近段起始周不在看板周历内');
  const recent = decodeRows(p, part.compact);
  const inPeriod = (week: string | null, earlier: boolean) => week && (week < start) === earlier;
  function check(rows: ReturnType<typeof decodeRows>, earlier: boolean) {
    if (rows.decoded.some(r => !calendar.has(r.week_id) || !inPeriod(r.week_id, earlier))
      || rows.sales.some(r => !inPeriod(normalizePeriodId(r.periodId), earlier))) {
      throw new Error('分段周次不一致');
    }
  }
  check(recent, false);
  if ('basis' in part) {
    return { ...recent, basis: indexBasis(part.basis, country, p.dims.product, p.dims.channel, calendar, start) };
  }
  const { history } = part;
  if (history.start !== start || history.country !== country) throw new Error('历史数据范围不符');
  const old = decodeRows(history);
  check(old, true);
  return {
    decoded: restoreOrder(recent.decoded, old.decoded, history.priceOrder),
    sales: restoreOrder(recent.sales, old.sales, history.salesOrder),
    basis: undefined,
  };
}

/** 校验并应用服务器数据包：全部置换原位完成（导出引用不变），任一步失败即整体放弃
 *  （先解码校验、后提交），内置数据不受污染。成功后广播 CONFIG_CHANGED_EVENT 让下游
 *  缓存（销量 / 现价索引等）整包失效。 */
export function applyDataPack(pack: unknown, expectedFactRows?: number, expectedCountry?: string, part?: PriceWindow): { ok: true; counts: DataPackMeta['counts'] } | { ok: false; error: string } {
  let counts: DataPackMeta['counts'];
  try {
    const p = pack as PricelensDataPack | null;
    if (!p || typeof p !== 'object') return { ok: false, error: '不是有效的数据包' };
    if (p.kind !== 'pricelens-data-pack' || p.v !== 2) return { ok: false, error: '数据包类型或版本不匹配（需要 pricelens-data-pack v2）' };
    const dims = p.dims;
    if (!dims || typeof dims !== 'object') return { ok: false, error: '数据包缺少维表' };
    const required = { region: dims.region, product: dims.product, channel: dims.channel, time: dims.time, fx: dims.fx, promo: dims.promo, benchmark: dims.benchmark } as Record<string, unknown>;
    for (const [key, value] of Object.entries(required)) {
      if (!Array.isArray(value)) return { ok: false, error: `数据包缺少维表 ${key}` };
    }
    if (!dims.tier || typeof dims.tier !== 'object' || !dims.tier.ladders) return { ok: false, error: '数据包缺少维表 tier' };
    const dimsError = validateDims(dims);
    if (dimsError) return { ok: false, error: dimsError };
    if (typeof p.factPackB64 !== 'string' || !p.factPackB64.trim()) return { ok: false, error: '数据包缺少事实包' };
    const { sales, decoded, basis } = part && expectedCountry
      ? readWindow(p, part, expectedCountry)
      : { ...decodeRows(p), basis: undefined };
    // 校验必须发生在替换全局数组之前，失败时保留用户正在看的版本。
    if (expectedFactRows !== undefined && decoded.length !== expectedFactRows) {
      return { ok: false, error: '已发布价格条数不一致' };
    }
    if (expectedCountry && (!dims.region.some((r) => r.country_code === expectedCountry && r.enabled)
        || !dims.product.some((p) => p.countries.includes(expectedCountry))
        || decoded.some((r) => r.country_code !== expectedCountry)
        || sales.some((r) => r.country !== expectedCountry))) {
      return { ok: false, error: '已发布数据与所选国家不一致' };
    }
    // 销量归一排在置换之前：中途抛错 = 什么都没改
    const resolvedSales = normalizeSalesRows(sales, { regions: dims.region, products: dims.product });
    // ---- 至此没有任何内存态改动；以下全是不会抛错的提交 ----
    replaceInPlace(dimRegion, dims.region);
    replaceInPlace(dimProduct, dims.product);
    replaceInPlace(dimChannel, dims.channel);
    replaceInPlace(dimTime, dims.time);
    replaceInPlace(dimFx, dims.fx);
    replaceInPlace(dimPromo, dims.promo);
    replaceInPlace(dimBenchmark, dims.benchmark);
    replaceInPlace(dimBrandOrder, Array.isArray(dims.brandOrder) ? dims.brandOrder : []);
    replaceInPlace(dimDefaultPresentation, Array.isArray(dims.defaultPresentation) ? dims.defaultPresentation : []);
    // tier = 对象（ladders/labels），按键在位替换；不走 Object.assign（会命中 __proto__ setter）
    if (dims.tier !== dimTier) {
      const nextTier = dims.tier as unknown as Record<string, unknown>;
      for (const key of Object.keys(dimTier) as (keyof DimTier)[]) delete dimTier[key];
      for (const key of Object.keys(nextTier)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        (dimTier as unknown as Record<string, unknown>)[key] = nextTier[key];
      }
    }
    replaceInPlace(factPriceWeekly, decoded);
    replaceInPlace(factSalesWeekly, resolvedSales.facts);
    setMarketBasis(basis);
    dataPackEpoch += 1;
    rebuildFxIndex();
    rebuildProductIndex();
    setPrevGen(p.prevGen);
    counts = countsNow();
    dataMetaState = {
      source: 'server',
      ...(expectedCountry ? { market: expectedCountry } : {}),
      generatedAt: typeof p.generatedAt === 'string' && p.generatedAt ? p.generatedAt : null,
      appliedAt: new Date().toISOString(),
      tablesVersion: typeof p.tablesVersion === 'string' ? p.tablesVersion : null,
      counts,
      salesUnmatched: resolvedSales.unmatched,
      salesSkipped: resolvedSales.skipped,
      salesConfigUnmatched: resolvedSales.configUnmatched,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  // 监听方抛错不能把一次已经生效的应用报成失败
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
  return { ok: true, counts };
}

/** 币种 → 最新月份汇率（本币 / USD）；未知币种回 1（即视为 USD） */
const latestFxByCurrency = new Map<string, number>();
rebuildFxIndex();
export function latestPerUsd(currency: string): number {
  return latestFxByCurrency.get(currency) ?? 1;
}

/** 国家 → 本币代码（无数据国家回 'USD'） */
export function currencyOfCountry(countryCode: string): string {
  return dimRegion.find((r) => r.country_code === countryCode)?.currency ?? 'USD';
}
