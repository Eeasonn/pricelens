import { describe, expect, it } from 'vitest';
import vectors from '../../../shared/pick_candidate_vectors.json';
import { minPriceOfRows } from '../aggregate';
import { pickWeekRow } from '../../pages/admin/priceReference';
import type { FactPriceWeekly } from '../types';
import type { TableRow } from '../../data/adminApi';

interface VectorRow {
  rowId: string;
  price: number | null;
  priceUsd: number | null;
  rrp?: number | null;
  rrpUsd?: number | null;
  crawledAt: string;
  bundle: boolean;
  trusted: boolean;
  inScope?: boolean;
}

interface VectorCase {
  name: string;
  medianDealLocal?: number;
  refPriceUsd?: number;
  rows: VectorRow[];
  expectedRowId: string | null;
}

describe('三端共享取价向量（REQ-07：aggregate.minPriceOfRows 与 priceReference.pickWeekRow）', () => {
  const cases = vectors.cases as VectorCase[];

  it.each(cases)('aggregate.minPriceOfRows · $name', (tc) => {
    const factRows: (FactPriceWeekly & { inScope: boolean })[] = tc.rows.map((r) => ({
      week_id: '202648',
      country_code: 'SA',
      sku_id: 'test-sku',
      channel_id: 'SA:amazon',
      seller: '—',
      price_local: r.price,
      price_usd: r.priceUsd,
      rrp_local: r.rrp ?? null,
      rrp_usd: r.rrpUsd ?? null,
      fx: 4,
      discount_display: null,
      discount_actual: null,
      bundle: r.bundle,
      trusted: r.trusted,
      installment: null,
      promo_text: null,
      url: '',
      screenshot: '',
      crawled_at: r.crawledAt,
      crawl_status: 'ok' as const,
      row_id: r.rowId,
      inScope: r.inScope ?? true,
    }));

    const picked = minPriceOfRows(
      factRows,
      (row) => (row.inScope ? row.price_local : null),
      undefined,
      {
        medianDealLocal: tc.medianDealLocal ?? null,
        refPriceUsd: tc.refPriceUsd ?? null,
      },
    );
    expect(picked?.row.row_id ?? null).toBe(tc.expectedRowId);
  });

  it.each(cases)('priceReference.pickWeekRow · $name', (tc) => {
    const tableRows: TableRow[] = tc.rows
      .filter((r) => r.inScope !== false)
      .map((r) => ({
        行ID: r.rowId,
        平台成交价: r.price == null ? '' : String(r.price),
        '平台成交价(美元)': r.priceUsd == null ? '' : String(r.priceUsd),
        平台划线价: r.rrp == null ? '' : String(r.rrp),
        '平台划线价(美元)': r.rrpUsd == null ? '' : String(r.rrpUsd),
        采集日期: r.crawledAt,
        是否套装: r.bundle ? '是' : '否',
        采信: r.trusted ? '是' : '',
      }));

    const picked = pickWeekRow(tableRows, {
      medianDealLocal: tc.medianDealLocal ?? null,
      refPriceUsd: tc.refPriceUsd ?? null,
    });
    expect(picked?.['行ID'] ?? null).toBe(tc.expectedRowId);
  });
});
