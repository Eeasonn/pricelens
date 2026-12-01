// ============================================================
// 销量取数层（2026-12-01，Eason：「删掉（前端销量估算），未来全部按后端销量接入」）。
// 现在销量只有一个来源 = 数据包 sales（销量表）。这里锁住三件事：
//  ① 有销量行的 型号 × 国家：周值 = 销量表按配置维度逐周求和，月 / 季 = 桶内周求和；
//  ② 没有销量行的 型号 × 国家：空 Map / null——不再有任何估算，品牌 / 国家系数随之删除；
//  ③ 口径标注照旧（内置包全是模拟数据 → simulated）。
// ============================================================
// @vitest-environment jsdom
// （jsdom 取数层读配置需要 localStorage——装内存桩，与 audit-P1-7 同款）
import { describe, expect, it } from 'vitest';

if (typeof window.localStorage !== 'object') {
  const map = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, String(value)); },
      removeItem: (key: string) => { map.delete(key); },
      clear: () => { map.clear(); },
      key: (index: number) => [...map.keys()][index] ?? null,
      get length() { return map.size; },
    },
  });
}
import { dimProduct, dimRegion, dimTime, factSalesWeekly } from '../../data';
import type { DimProduct } from '../types';
import { effectiveCat3Of, effectiveCatsOf } from '../salesIngest';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import { hash01, niceCeil, salesSourceBadge, salesSourceNote, salesSourceOf, volumeByBuckets, volumeOfConfig } from '../volume';

/** 找一个「该型号在该国有销量行」的产品配置（与销量行同维度：cat1 / cat2 精确、cat3 相等或行上没带） */
function pickWithSales(): { p: DimProduct; cc: string; modelId: string } {
  for (const row of factSalesWeekly) {
    for (const p of dimProduct) {
      if (p.model_id !== row.model_id) continue;
      const { cat1, cat2 } = effectiveCatsOf(p);
      if (cat1 === row.cat1 && cat2 === row.cat2 && (!row.cat3 || row.cat3 === effectiveCat3Of(p))) {
        return { p, cc: row.country_code, modelId: row.model_id };
      }
    }
  }
  throw new Error('内置数据里找不到有销量行的型号（测试前提不成立）');
}

describe('销量只来自销量表', () => {
  it('有销量行的型号 × 国家：周值 = 销量表逐周求和（非负整数）；月 / 季 = 桶内周求和；空桶 null', () => {
    const { p, cc, modelId } = pickWithSales();
    const { cat1, cat2 } = effectiveCatsOf(p);
    const cat3 = effectiveCat3Of(p);
    const expectWeeks = new Map<string, number>();
    for (const row of factSalesWeekly) {
      if (row.country_code !== cc || row.model_id !== modelId) continue;
      if (row.cat1 === cat1 && row.cat2 === cat2 && (!row.cat3 || row.cat3 === cat3)) {
        expectWeeks.set(row.week_id, (expectWeeks.get(row.week_id) ?? 0) + row.qty);
      }
    }
    expect(expectWeeks.size).toBeGreaterThan(0);
    const got = volumeOfConfig(modelId, p.romram, cc);
    expect([...got.entries()].sort()).toEqual([...expectWeeks.entries()].sort());
    expect([...got.values()].every((v) => Number.isInteger(v) && v >= 0)).toBe(true);

    const weekIds = [...expectWeeks.keys()].sort();
    const weekly = volumeByBuckets(modelId, p.romram, cc, 'week', weekIds);
    expect(weekly).toEqual(weekIds.map((w) => expectWeeks.get(w) ?? null));
    const monthOf = new Map(dimTime.map((t) => [t.week_id, t.month_id]));
    const firstMonth = monthOf.get(weekIds[0])!;
    const expectMonth = [...expectWeeks.entries()].filter(([w]) => monthOf.get(w) === firstMonth).reduce((a, [, v]) => a + v, 0);
    expect(volumeByBuckets(modelId, p.romram, cc, 'month', [firstMonth, '1999-01'])).toEqual([expectMonth, null]);
  });

  it('没有销量行的型号 × 国家：空 Map（不估算）', () => {
    const has = new Set(factSalesWeekly.map((r) => `${r.country_code}|${r.model_id}`));
    const enabled = dimRegion.filter((r) => r.enabled).map((r) => r.country_code);
    const hit = dimProduct.flatMap((p) => enabled.map((cc) => ({ p, cc }))).find(({ p, cc }) => !has.has(`${cc}|${p.model_id}`));
    expect(hit, '内置数据里应存在没有销量行的 型号 × 国家').toBeTruthy();
    expect(volumeOfConfig(hit!.p.model_id, hit!.p.romram, hit!.cc).size).toBe(0);
    expect(volumeByBuckets(hit!.p.model_id, hit!.p.romram, hit!.cc, 'week', ['202648'])).toEqual([null]);
  });

  it('缓存随数据包置换事件失效（结果不变）；hash01 确定性；niceCeil 取整档位不变', () => {
    const { p, cc, modelId } = pickWithSales();
    const before = volumeOfConfig(modelId, p.romram, cc);
    expect(volumeOfConfig(modelId, p.romram, cc)).toBe(before); // 命中缓存 = 同一个 Map
    window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
    const after = volumeOfConfig(modelId, p.romram, cc);
    expect(after).not.toBe(before);
    expect([...after.entries()].sort()).toEqual([...before.entries()].sort());
    expect(hash01('a')).toBe(hash01('a'));
    expect(hash01('a')).not.toBe(hash01('b'));
    expect(niceCeil(0)).toBe(1);
    expect(niceCeil(80)).toBe(100);
    expect(niceCeil(91)).toBe(200);
  });

  it('口径标注：内置包全是模拟销量 → simulated；徽标「模拟」、说明「模拟销量，非真实销量」', () => {
    expect(factSalesWeekly.length).toBeGreaterThan(0);
    expect(salesSourceOf()).toBe('simulated');
    expect(salesSourceBadge()).toBe('模拟');
    expect(salesSourceNote()).toBe('模拟销量，非真实销量');
    expect(salesSourceBadge('psi-weekly')).toBe('PSI');
    expect(salesSourceBadge('none')).toBe('');
    expect(salesSourceNote('none')).toBe('没有接入销量数据');
  });
});
