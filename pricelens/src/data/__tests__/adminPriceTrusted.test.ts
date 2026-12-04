// 采信机制数据层测试（2026-12-02 待办 61）：
// ① 数据包事实列带 tr → decodePack 读成 FactPriceWeekly.trusted；缺 tr 的旧包 = 全部未采信（兼容）；
// ② 静态还原 priceRowsFromFacts 带出「采信」列；PRICE_COLUMNS 含「采信」且在「版本说明」之后；
// ③ 取价规则：候选行里有采信行时只在采信行里取最低；没有采信行时维持原口径（minPriceOfRows 唯一入口）。
// 每个用例先 applyDataPack 自己的最小包（形状同 dataPackHardening 的 tinyPack；维表用内置活引用）；
// 取价规则用合成行，不依赖全局事实表。vitest 按文件隔离模块状态，无需恢复内置数据。
import { describe, expect, it } from 'vitest';
import { gzipSync, strToU8 } from 'fflate';

import {
  applyDataPack, dimBenchmark, dimChannel, dimFx, dimProduct, dimPromo, dimRegion, dimTier, dimTime,
  factPriceWeekly, type PricelensDataPack,
} from '../index';
import { PRICE_COLUMNS, priceRowsFromFacts } from '../adminApi';
import { minPriceOfRows } from '../../dataModel/aggregate';

const WEEKLY_CHANNEL = dimChannel.find((c) => c.channel_id.startsWith('RU:')) ?? dimChannel[0];

/** 最小合法包（tr 列可选：缺 = 旧数据包形态） */
const tinyPack = (tr?: number[]): PricelensDataPack => {
  const fact = {
    v: 2, weeks: [dimTime[0].week_id, dimTime[1].week_id], skus: [dimProduct[0].sku_id, dimProduct[1].sku_id],
    channels: [WEEKLY_CHANNEL.channel_id],
    dict: { url: ['https://example.test/a'], shot: [''], inst: [null], promo: [null], seller: ['—'] },
    cols: {
      w: [0, 1, 0], s: [0, 0, 1], h: [0, 0, 0], rrp: [100, 100, 100], p: [90, 80, 70], fx: [1, 1, 1], dd: [null, null, null],
      da: [null, null, null], b: [0, 0, 0],
      ...(tr ? { tr } : {}),
      inst: [0, 0, 0], promo: [0, 0, 0], url: [0, 0, 0], shot: [0, 0, 0], seller: [0, 0, 0],
      t: ['2026-10-07 10:00', '2026-10-14 10:00', '2026-10-07 10:00'],
      rid: [1, 2, 3],
    },
  };
  return {
    kind: 'pricelens-data-pack', v: 2, generatedAt: '2026-12-02T00:00:00.000Z', tablesVersion: 'test-tr', dims: {
      region: dimRegion, product: dimProduct, channel: dimChannel, time: dimTime, fx: dimFx, promo: dimPromo,
      benchmark: dimBenchmark, tier: dimTier,
    },
    factPackB64: btoa(String.fromCharCode(...gzipSync(strToU8(JSON.stringify(fact))))),
    sales: [],
  };
};

/** minPriceOfRows 的合成行（barePrice.golden 同款形状，多带 price / trusted） */
const frow = (id: string, price: number | null, opts: { bundle?: boolean; trusted?: boolean } = {}) => ({
  id, price, bundle: opts.bundle ?? false, ...(opts.trusted ? { trusted: true } : {}),
});

describe('事实包 tr 列（采信）', () => {
  it('tr 列 → trusted=true；缺 tr 的旧包 → 全部未采信（兼容）', () => {
    const withTr = applyDataPack(tinyPack([0, 1, 0]));
    expect(withTr.ok).toBe(true);
    expect(factPriceWeekly[0].trusted).toBeUndefined();
    expect(factPriceWeekly[1].trusted).toBe(true);
    expect(factPriceWeekly[2].trusted).toBeUndefined();

    const noTr = applyDataPack(tinyPack());
    expect(noTr.ok).toBe(true);
    expect(factPriceWeekly.every((f) => !f.trusted)).toBe(true);
  });

  it('tr 列长度与行数不一致 → 整包拒绝', () => {
    expect(applyDataPack(tinyPack([1])).ok).toBe(false);
  });

  it('静态还原：PRICE_COLUMNS 含「采信」（版本说明之后）；priceRowsFromFacts 带出采信', () => {
    expect(PRICE_COLUMNS.indexOf('采信')).toBe(PRICE_COLUMNS.indexOf('版本说明') + 1);
    applyDataPack(tinyPack([0, 1, 0]));
    const rows = priceRowsFromFacts();
    expect(rows[0]['采信']).toBe('');
    expect(rows[1]['采信']).toBe('是');
    expect(rows[2]['采信']).toBe('');
  });
});

describe('采信取价规则（minPriceOfRows 唯一入口）', () => {
  const priceOf = (r: { price: number | null }): number | null => r.price;

  it('候选里有采信行：只在采信行里取最低（采信行更贵也选它）', () => {
    const rows = [frow('a', 100), frow('b', 80, { trusted: true })];
    expect(minPriceOfRows(rows, priceOf)?.row.id).toBe('b');
    const two = [frow('a', 100, { trusted: true }), frow('b', 80, { trusted: true }), frow('c', 50)];
    expect(minPriceOfRows(two, priceOf)?.row.id).toBe('b'); // 采信行之间取最低
  });

  it('没有采信行：维持原口径（最低价行）', () => {
    const rows = [frow('a', 100), frow('c', 90)];
    expect(minPriceOfRows(rows, priceOf)?.row.id).toBe('c');
  });

  it('没有价格 / 空候选 = null；套装兜底与采信规则叠加', () => {
    expect(minPriceOfRows([frow('a', null)], priceOf)).toBeNull();
    expect(minPriceOfRows([], priceOf)).toBeNull();
    const bundleOnly = [frow('a', 100, { bundle: true, trusted: true }), frow('b', 90, { bundle: true })];
    expect(minPriceOfRows(bundleOnly, priceOf)?.row.id).toBe('a'); // 有采信行时套装兜底也只看采信行
  });

  // 2026-12-04 审计 E-01：采信只在「当前口径的候选行」里判（渠道 / 卖家过滤写在 priceOf 里）
  describe('采信判定在渠道 / 卖家过滤之后（E-01）', () => {
    type R = { id: string; ch: string; price: number | null; bundle: boolean; trusted?: boolean };
    const r = (id: string, ch: string, price: number, trusted = false): R => ({ id, ch, price, bundle: false, ...(trusted ? { trusted: true } : {}) });
    /** 只看 DNS 平台的行 */
    const dnsPriceOf = (x: R): number | null => (x.ch === 'DNS' ? x.price : null);

    it('别的平台有采信行：当前平台仍取自己的最低价，不变成缺采', () => {
      const rows = [r('a', 'DNS', 100), r('b', 'OZON', 80, true)];
      expect(minPriceOfRows(rows, dnsPriceOf)?.row.id).toBe('a');
    });

    it('当前平台里有采信行：仍只在采信行里取最低', () => {
      const rows = [r('a', 'DNS', 100), r('b', 'DNS', 80), r('c', 'DNS', 120, true), r('d', 'OZON', 50)];
      expect(minPriceOfRows(rows, dnsPriceOf)?.row.id).toBe('c');
    });

    it('当前平台里没有采信行时，别的平台的采信行不影响：取当前平台最低价', () => {
      const rows = [r('a', 'DNS', 100), r('b', 'DNS', 95), r('c', 'OZON', 50, true)];
      expect(minPriceOfRows(rows, dnsPriceOf)?.row.id).toBe('b');
    });
  });
});
