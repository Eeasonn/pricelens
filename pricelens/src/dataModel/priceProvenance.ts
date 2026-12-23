import { dataMeta, dimProduct, factPriceWeekly } from '../data';
import { marketBasis } from '../data/priceWindows';
import { CONFIG_CHANGED_EVENT } from '../state/lplKeys';
import type { DataProvenance } from './provenance';
import type { DataScope, DimProduct, FactPriceWeekly } from './types';

export const weeklyPriceDataVersion = __PRICE_WEEKLY_DATA_VERSION__;

const runtimePriceVersion = (): string => {
  const m = dataMeta();
  return m.source === 'server' && m.tablesVersion ? m.tablesVersion : weeklyPriceDataVersion;
};

/** 当前数据版本（全部国家同一份周度数据；切换服务端数据包后跟随 tablesVersion） */
export function priceDataVersionOf(_scope: Pick<DataScope, 'countryCode'>): string {
  return runtimePriceVersion();
}

const weekLabel = (weekId: string): string => `${weekId.slice(0, 4)}-W${weekId.slice(4)}`;
const scopeKey = (scope: DataScope): string => `${scope.countryCode}|${scope.industry}`;

/**
 * Country/industry source coverage, not a count of alerts or filtered chart points.
 * Use only the runtime's published weekly facts. An empty subscription or a rule
 * that never fires must not make an existing source appear to have no data.
 * No machine-readable ingest timestamp/SLA is available, so freshness is unknown.
 */
export function createWeeklyPriceProvenanceLookup(
  facts: readonly Pick<FactPriceWeekly, 'sku_id' | 'country_code' | 'week_id' | 'price_local' | 'crawl_status'>[],
  products: readonly Pick<DimProduct, 'sku_id' | 'industry'>[],
  dataVersion: string,
): (scope: DataScope) => DataProvenance {
  const industryBySku = new Map(products.map((product) => [product.sku_id, product.industry]));
  const coverage = new Map<string, { from: string; to: string; records: number }>();
  for (const fact of facts) {
    const industry = industryBySku.get(fact.sku_id);
    if (!industry || fact.crawl_status !== 'ok' || fact.price_local == null || !Number.isFinite(fact.price_local)) continue;
    const key = scopeKey({ countryCode: fact.country_code, industry });
    const current = coverage.get(key);
    if (current) {
      if (fact.week_id < current.from) current.from = fact.week_id;
      if (fact.week_id > current.to) current.to = fact.week_id;
      current.records += 1;
    } else coverage.set(key, { from: fact.week_id, to: fact.week_id, records: 1 });
  }
  const cache = new Map<string, DataProvenance>();
  return (scope) => {
    const key = scopeKey(scope);
    const cached = cache.get(key);
    if (cached) return cached;
    const available = coverage.get(key);
    const result: DataProvenance = {
      dataStatus: 'real',
      source: { id: 'fact-price-weekly', label: '周度平台价格事实表', kind: 'internal_fact', version: dataVersion },
      asOf: available ? weekLabel(available.to) : null,
      freshness: available ? 'unknown' : 'missing',
      ...(available ? { coverage: { from: weekLabel(available.from), to: weekLabel(available.to), grain: 'week' as const, records: available.records } } : {}),
      notes: [
        `来源覆盖按 ${scope.countryCode} × ${scope.industry} 的有效周度价格事实统计；不是触发条数或单条预警的输入行数。`,
        '缺价周不插值；未接入可核验的刷新批次时间与时效规则，刷新状态待确认。',
      ],
    };
    cache.set(key, result);
    return result;
  };
}

// 事实按包聚合一次、不在每次渲染重扫；但包本身可在运行期置换（applyDataPack：隐私
// 模式 / 配额下导入不刷新）。2026-11-29 审计修复 P2-7：此前是模块级 const、建模块时
// 算一次——换包后来源覆盖仍停在旧包的末周（新包更晚的周 asOf / coverage 全缺）。
// 监听 CONFIG_CHANGED_EVENT（applyDataPack 末尾已派发）后按新包重建，与 aggregate /
// volume 的装载索引同一通道。
let weeklyPriceLookup = createWeeklyPriceProvenanceLookup(factPriceWeekly, dimProduct, runtimePriceVersion());

export function weeklyPriceProvenanceOf(scope: DataScope): DataProvenance {
  const current = weeklyPriceLookup(scope);
  // TimeBox uses source coverage to label short histories. A week in the
  // second file is still a published week before its offers arrive.
  const span = marketBasis(scope.countryCode)?.scopes[scope.industry];
  if (!span) return current;
  return {
    ...current, asOf: weekLabel(span.toWeek), freshness: 'unknown',
    coverage: { from: weekLabel(span.fromWeek), to: weekLabel(span.toWeek), grain: 'week', records: span.records },
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener(CONFIG_CHANGED_EVENT, () => {
    weeklyPriceLookup = createWeeklyPriceProvenanceLookup(factPriceWeekly, dimProduct, runtimePriceVersion());
  });
}
