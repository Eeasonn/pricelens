import type { DimChannel, DimProduct } from '../dataModel/types';

/** Only the public reader has a partial market. These summaries are for
 *  eligibility and RRP validation, never a substitute for a price point. */
export interface MarketBasis {
  medians: Record<string, number>;
  channelRows: Record<string, number>;
  scopes: Record<string, { fromWeek: string; toWeek: string; records: number }>;
  coverage: [string, string, string, string[]][];
}

export interface EarlierRows {
  country: string;
  start: string;
  priceOrder: string;
  salesOrder: string;
  factPackB64: string;
  salesPackB64?: string;
}

export type PriceWindow = { start: string; compact?: boolean } & ({ basis: MarketBasis } | { history: EarlierRows });

/** Restore only integer references in a fresh, uncommitted Pages pack, before normal row validation. */
export function restoreOffsets(
  pack: { cols: { w: number[]; url?: number[]; shot?: number[]; rid?: number[] }; offsets?: Record<string, number[]> },
) {
  const { cols, offsets } = pack;
  if (!offsets || !Array.isArray(cols?.w)) throw new Error('近期价格缺少索引');
  for (const key of ['url', 'shot', 'rid'] as const) {
    const deltas = offsets[key];
    if (key === 'rid' && deltas === undefined) continue;
    if (key in cols || !Array.isArray(deltas) || deltas.length !== cols.w.length) throw new Error('近期价格索引长度不符');
    let total = 0;
    cols[key] = deltas.map(delta => {
      if (!Number.isSafeInteger(delta)) throw new Error('近期价格索引无效');
      total += delta;
      if (!Number.isSafeInteger(total) || total < 0) throw new Error('近期价格索引无效');
      return total;
    });
  }
}

type BasisIndex = {
  country: string;
  medians: Record<string, number>;
  channelRows: Record<string, number>;
  scopes: MarketBasis['scopes'];
  coverage: Map<string, { channel: string; seller: string; weeks: string[] }[]>;
};
let current: BasisIndex | undefined;

export function indexBasis(basis: MarketBasis, country: string, products: DimProduct[], channels: DimChannel[],
  calendar: Set<string>, start: string): BasisIndex {
  const skus = new Set(products.map(p => p.sku_id));
  const shops = new Set(channels.filter(c => c.country_code === country).map(c => c.channel_id));
  const coverage: BasisIndex['coverage'] = new Map();
  for (const { fromWeek, toWeek, records } of Object.values(basis.scopes)) {
    if (!calendar.has(fromWeek) || !calendar.has(toWeek) || toWeek < fromWeek || !Number.isSafeInteger(records) || records <= 0) {
      throw new Error('历史周次覆盖无效');
    }
  }
  for (const [sku, value] of Object.entries(basis.medians)) {
    if (!skus.has(sku) || !Number.isFinite(value) || value <= 0) throw new Error('价格中位数无效');
  }
  for (const [channel, count] of Object.entries(basis.channelRows)) {
    if (!shops.has(channel) || !Number.isSafeInteger(count) || count <= 0) throw new Error('历史渠道条数无效');
  }
  for (const [sku, channel, seller, weeks] of basis.coverage) {
    if (!skus.has(sku) || !shops.has(channel) || typeof seller !== 'string' || !Array.isArray(weeks)
      || weeks.length === 0 || weeks.some(w => !calendar.has(w) || w >= start)) {
      throw new Error('历史覆盖范围无效');
    }
    const entries = coverage.get(sku) ?? [];
    entries.push({ channel, seller, weeks });
    coverage.set(sku, entries);
  }
  return { country, medians: basis.medians, channelRows: basis.channelRows, scopes: basis.scopes, coverage };
}

export function setMarketBasis(next?: BasisIndex) {
  current = next;
}

export function marketBasis(country: string) {
  return current?.country === country ? current : undefined;
}

/** The publisher records the original stable partition as a compressible mask.
 *  No sorting by week or row id: both can have ties. */
export function restoreOrder<T>(recent: T[], earlier: T[], order: string): T[] {
  if (typeof order !== 'string' || order.length !== recent.length + earlier.length) {
    throw new Error('分段数据条数不符');
  }
  let r = 0, h = 0;
  const all: T[] = [];
  for (const source of order) {
    if (source === '0' && r < recent.length) all.push(recent[r++]);
    else if (source === '1' && h < earlier.length) all.push(earlier[h++]);
    else throw new Error('分段数据顺序无效');
  }
  return all;
}
