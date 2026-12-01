// ============================================================
// 独立评审 m13（2026-11-30）：页头快搜的默认颜色在「取不到最低价颜色」时与选品树不一致。
// P2-16 让快搜用 lowestPriceColorSku 取默认颜色，但它在 ZA（月度册子价口径）恒为 null，此时
// 快搜回落成「维表里该配置的第一个颜色」；选品树用的是 defaultColorSkuIds 的两级回落
// （池内最新有价最低 → 池首个）。内置数据里四国当前恰好 0 处不一致，所以这里把
// lowestPriceColorSku 打桩成恒 null，直接验回落口径。
// 契约：快搜默认颜色 = 选品树 defaultColorSkuIds（同一国家、同一配置节点）的默认颜色。
// ============================================================
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../dataModel/aggregate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../dataModel/aggregate')>();
  return { ...actual, lowestPriceColorSku: () => null };
});

import { setCurrentCountry } from '../../state/currentScope';
import { buildProductTree, compareRomram, defaultColorSkuIds } from '../ProductCascader/tree';
import { productHits } from '../PriceTrendSearch';

describe('m13 · 取不到最低价颜色时，快搜默认颜色与选品树同一回落', () => {
  // 2026-12-01：9 表数据里手机不记颜色（同配置单 SKU）；有次要配置变体的是平板（WiFi / 蜂窝）
  it('RU 平板：每个命中的默认 SKU = 选品树该配置节点的 defaultColorSkuIds', () => {
    setCurrentCountry('RU');
    const byKey = new Map<string, ReturnType<typeof buildProductTree>[number]['series'][number]['models'][number]['romrams'][number]>();
    for (const b of buildProductTree('tablet', 'RU')) for (const s of b.series) for (const m of s.models) for (const r of m.romrams) byKey.set(r.key, r);
    const hits = productHits('', 'RU', 'tablet');
    let checked = 0;
    let multiColor = 0;
    for (const hit of hits) {
      const node = byKey.get(`${hit.modelId}|${hit.romram}`);
      if (!node) continue;
      const def = [...hit.configOptions].sort((a, b) => compareRomram(a.romram, b.romram))[0];
      expect(hit.romram, hit.modelName).toBe(def.romram);
      expect(hit.skuId, `${hit.modelName} ${hit.romram} 的默认颜色`).toBe(defaultColorSkuIds(node, 'RU')[0]);
      checked += 1;
      if (node.colors.length > 1) multiColor += 1;
    }
    expect(checked).toBeGreaterThan(0);
    expect(multiColor).toBeGreaterThan(0); // 确实覆盖到了多 SKU 配置（回落口径才有意义）
  });
});
