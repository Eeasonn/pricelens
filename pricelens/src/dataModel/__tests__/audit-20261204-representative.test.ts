// ============================================================
// 2026-12-04 审计修复 E-07 回归：代表 SKU 全站只有一个规则
// 此前总览矩阵 / 上一代带出 / 国家总览跳看板用「最新有价周最低价」，默认卡 / 链接用「有价周数最多」
// （2026-12-01 Eason 定的规则）——真实数据 4,850 个「国家 × 型号 × 配置」里 36 组选出不同版本，
// 总览行的价与点进走势图后最新一点对不上。现在都走 aggregate.representativeColorSku。
// ============================================================
import { describe, expect, it } from 'vitest';
import { dimProduct } from '../../data';
import type { Industry } from '../types';
import {
  buildOverviewMatrix,
  lowestPriceColorSku,
  mostDataColorSku,
  representativeColorSku,
} from '../aggregate';
import { isDataScopeSupported } from '../scope';

const norm = (s: string): string => s.replace(/\s+/g, '');

/** 找一个两种旧规则选出不同颜色的（型号， 配置， 国家， 产业），且该口径下总览矩阵可用 */
function findDivergent(): { modelId: string; romram: string; cc: string; industry: Industry; most: string; low: string } | null {
  for (const p of dimProduct) {
    for (const cc of p.countries) {
      if (!isDataScopeSupported({ countryCode: cc, industry: p.industry as Industry })) continue;
      const most = mostDataColorSku(p.model_id, p.romram, cc);
      const low = lowestPriceColorSku(p.model_id, p.romram, cc);
      if (most && low && most !== low) return { modelId: p.model_id, romram: p.romram, cc, industry: p.industry as Industry, most, low };
    }
  }
  return null;
}

describe('E-07 代表 SKU 全站只有一个规则', () => {
  it('representativeColorSku = 有价周数最多的颜色；两套旧规则分叉时取「有价周数最多」', () => {
    const found = findDivergent();
    expect(found, '内置数据里应存在两种旧规则选出不同颜色的配置').toBeTruthy();
    expect(representativeColorSku(found!.modelId, found!.romram, found!.cc)).toBe(found!.most);
  });

  it('总览矩阵该配置行的代表色与默认卡 / 链接同源（不再另取最新周最低价）', () => {
    const found = findDivergent()!;
    const bands = buildOverviewMatrix('usd', undefined, null, { countryCode: found.cc, industry: found.industry });
    const model = bands.flatMap((b) => b.models).find((m) => m.modelId === found.modelId);
    expect(model, '总览矩阵里应有这个型号').toBeTruthy();
    const row = model!.rows.find((r) => norm(r.romram) === norm(found.romram));
    expect(row, '总览矩阵里应有这个配置行').toBeTruthy();
    expect(row!.skuId).toBe(found.most);
    expect(row!.skuId).not.toBe(found.low);
  });
});
