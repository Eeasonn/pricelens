import { dimChannel, dimProduct, dimRegion } from '../data';
import { effectiveChannelIds } from '../dataModel/aggregate';
import { productDisplayName } from '../dataModel/displayName';
import { INDUSTRY_LABELS } from '../dataModel/scope';
import type { DimProduct } from '../dataModel/types';
import type { FiltersState, ProductSelection } from '../state/filtersTypes';
import type { PlatformComparison, PriceSubview } from '../state/chartContent';
import { cleanContext, type FeedbackContext } from './schema';

export function countryName(cc: string) {
  return dimRegion.find(row => row.country_code === cc)?.country_name ?? cc;
}

export function optionName(product: DimProduct) {
  return [productDisplayName(product), product.romram !== '—' && product.romram].filter(Boolean).join(' ');
}

export function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function productName(selection: ProductSelection) {
  const row = dimProduct.find(p => p.model_id === selection.modelId && p.romram === selection.romram);
  return row ? optionName(row) : [selection.modelId, selection.romram].join(' ');
}

/** Capture only explicitly displayed dimensions. Selection changes never call any dashboard actions. */
export function dashboardContext(
  state: FiltersState, subview: PriceSubview, merged: boolean, comparison?: PlatformComparison | null,
): FeedbackContext {
  const { countryCode, granularity, priceTypes, columns, viewMode } = state;
  const section = subview === 'platforms' ? 'platforms'
    : viewMode === 'columns' ? (columns.layout === 'placement' ? 'placement' : 'brand')
    : merged ? 'merged' : 'compare';
  const channelIds = new Set(effectiveChannelIds(countryCode, state.platform));
  const platforms = uniqueStrings(dimChannel.filter(c => channelIds.has(c.channel_id)).map(c => c.platform));
  return cleanContext({
    page: 'dashboard',
    section,
    filters: {
      country: countryCode,
      industry: INDUSTRY_LABELS[state.industry],
      platforms: section === 'platforms' ? uniqueStrings(comparison?.platforms ?? []) : platforms,
      products: section === 'platforms' ? (comparison?.productLabel ? [comparison.productLabel] : [])
        : uniqueStrings(state.mains.flatMap(c => c.main ? [productName(c.main)] : [])),
      compares: section === 'platforms' ? undefined : uniqueStrings(state.mains.flatMap(c => c.compares.map(productName))),
      granularity, start: state.rangeStart, end: state.rangeEnd,
      currency: section === 'placement' && columns.dualCurrency ? 'dual' : state.currency,
      priceType: priceTypes.discounted ? (priceTypes.rrp ? '折后价与 RRP' : '折后价') : priceTypes.rrp ? 'RRP' : undefined,
      aggregation: granularity === 'week' ? undefined : state.agg,
    },
  });
}
