// 测试辅助：把内置数据（scripts/build_static_pack.py 产物）拼回一个服务器形态的 v2 数据包，
// 供 applyDataPack / 启动流程测试使用。与 server/pack_builder.py 输出同一形状。
import { gunzipSync, strFromU8 } from 'fflate';
import type { PricelensDataPack } from '../data';
import type { SalesSourceRow } from '../dataModel/types';
import regionJson from '../data/dim_region.json';
import productJson from '../data/dim_product.json';
import channelJson from '../data/dim_channel.json';
import timeJson from '../data/dim_time.json';
import fxJson from '../data/dim_fx.json';
import promoJson from '../data/dim_promo.json';
import benchmarkJson from '../data/dim_benchmark.json';
import tierJson from '../data/dim_tier.json';
import packB64 from '../data/fact_pack_gzip.b64.txt?raw';
import salesPrevGenB64 from '../data/sales_prevgen_gzip.b64.txt?raw';

const unb64 = (b64: string): Uint8Array => Uint8Array.from(atob(b64.trim()), (ch) => ch.charCodeAt(0));

export function builtinPack(overrides: Partial<PricelensDataPack> = {}): PricelensDataPack {
  const sp = JSON.parse(strFromU8(gunzipSync(unb64(salesPrevGenB64)))) as {
    tablesVersion: string;
    sales: { dict: Record<string, string[]>; rows: number[][] };
    prevGen: PricelensDataPack['prevGen'];
  };
  const d = sp.sales.dict;
  const sales: SalesSourceRow[] = sp.sales.rows.map(([cc, model, c1, c2, c3, period, qty, type]) => ({
    country: d.cc[cc], product: '', modelId: d.model[model], category1: d.cat[c1], category2: d.cat[c2], category3: d.cat[c3],
    periodId: d.period[period], qty, psiType: d.type[type] || null,
  }));
  const clone = <T,>(v: unknown): T => JSON.parse(JSON.stringify(v)) as T;
  return {
    kind: 'pricelens-data-pack',
    v: 2,
    generatedAt: '2026-12-01T00:00:00.000',
    tablesVersion: sp.tablesVersion,
    dims: {
      region: clone(regionJson), product: clone(productJson), channel: clone(channelJson), time: clone(timeJson),
      fx: clone(fxJson), promo: clone(promoJson), benchmark: clone(benchmarkJson), tier: clone(tierJson),
    },
    factPackB64: packB64.trim(),
    sales,
    prevGen: sp.prevGen,
    ...overrides,
  };
}
