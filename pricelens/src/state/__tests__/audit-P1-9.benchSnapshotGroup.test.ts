// ============================================================
// 2026-11-29 审计修复 P1-9：对标配置弹窗每保存一次，就把整份生效矩阵固化成人工快照。
// 弹窗草稿初值 = getEffectiveBenchmark() 全表，save 把整份草稿写进 LPL3.config.benchmark——
// 于是全部组都成了人工组，读取时人工行按「国家 × 型号 × 配置」遮蔽矩阵：此后矩阵更新
//（服务器配置表 / 数据包下发）在本机不再生效，界面仍把这些行标成「矩阵」。
// 真机：只把 Mate X7 一组的两个竞品换个次序并保存 → 落盘 932 行 / 422 组。
// 契约：保存只落本次改过的组；某组改回与矩阵一致时从快照移除（重新跟随矩阵）；
// clearBenchmarkEntry 直接从快照删组，不再整表回写、不再用 dimBenchmark 补回。
// ============================================================
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BENCHMARK_EMPTY_SLOT,
  benchmarkSkuIdsFor,
  clearBenchmarkEntry,
  getEffectiveBenchmark,
  mergeBenchmarkGroup,
  saveBenchmarkGroup,
} from '../configStore';
import { dimBenchmark, dimProduct } from '../../data';
import { LPL } from '../lplKeys';
import type { DimBenchmark } from '../../dataModel/types';

const mem = new Map<string, string>();
beforeAll(() => {
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };
});
beforeEach(() => {
  mem.clear();
});

const rawBench = (): DimBenchmark[] | null => {
  const raw = mem.get(LPL.cfgBenchmark);
  return raw == null ? null : (JSON.parse(raw) as DimBenchmark[]);
};
const groupOf = (r: { country_code?: string | null; own_model_id: string; own_romram?: string | null }): string =>
  `${r.country_code ?? ''}|${r.own_model_id}|${(r.own_romram ?? '').replace(/\s+/g, '')}`;
const realSku = (i: number): string => dimProduct.filter((p) => !p.is_own).map((p) => p.sku_id)[i] ?? '';

/** 从内置矩阵里取两组真实存在的组（不写死型号：不同数据包里 RU 的手机组未必存在） */
const groupsIn = (rows: DimBenchmark[]): DimBenchmark[][] => {
  const by = new Map<string, DimBenchmark[]>();
  for (const r of rows) by.set(groupOf(r), [...(by.get(groupOf(r)) ?? []), r]);
  return [...by.values()];
};
const GROUPS = groupsIn(dimBenchmark);
const g1Rows = (): DimBenchmark[] => GROUPS[0];
const g2Rows = (): DimBenchmark[] => GROUPS.find((g) => groupOf(g[0]) !== groupOf(GROUPS[0][0]))!;
const CC = String(g1Rows()[0].country_code ?? '');
const MID = g1Rows()[0].own_model_id;
const ROM = String(g1Rows()[0].own_romram ?? '');

describe('P1-9 · 人工快照只存改过的组', () => {
  it('mergeBenchmarkGroup：无快照时保存一组 → 快照只含这一组', () => {
    const before = getEffectiveBenchmark().filter((r) => groupOf(r) === groupOf(g1Rows()[0]));
    expect(before.length).toBeGreaterThan(0);
    const edited = before.map((r, i) => ({ ...r, competitor_sku_id: realSku(i + 3), source: 'manual' as const }));
    const next = mergeBenchmarkGroup(edited, groupOf);
    expect(next).toHaveLength(edited.length);
    expect(new Set(next.map(groupOf)).size).toBe(1);
    saveBenchmarkGroup(edited);
    const raw = rawBench()!;
    expect(raw).toHaveLength(edited.length);            // 修前：932 行 / 422 组
    expect(new Set(raw.map(groupOf)).size).toBe(1);
  });

  it('已有快照再保存另一组 → 两组都在，别组不进来', () => {
    const g1 = g1Rows();
    const g2 = g2Rows();
    const edited = (g: DimBenchmark[]): DimBenchmark[] =>
      g.map((r, i) => ({ ...r, competitor_sku_id: realSku(20 + i), source: 'manual' as const }));
    saveBenchmarkGroup(edited(g1));
    saveBenchmarkGroup(edited(g2));
    const raw = rawBench()!;
    expect(new Set(raw.map(groupOf)).size).toBe(2);
    expect(new Set(raw.map(groupOf))).toEqual(new Set([groupOf(g1[0]), groupOf(g2[0])]));
  });

  it('改回与矩阵一致 → 该组从快照移除，重新跟随矩阵', () => {
    const g = g1Rows();
    saveBenchmarkGroup([{ ...g[0], competitor_sku_id: realSku(7), source: 'manual' }]);
    expect(rawBench()).not.toBeNull();
    saveBenchmarkGroup(g);                               // 恢复成矩阵原样
    expect(rawBench()).toBeNull();                      // 快照清空 = 回到「全随矩阵」
  });

  it('未编辑的组随矩阵更新（修前被整份快照遮蔽）', () => {
    const g = g1Rows();
    saveBenchmarkGroup(g.map((r, i) => ({ ...r, competitor_sku_id: realSku(i + 3), source: 'manual' as const })));
    // 别的组没有进快照 → 生效矩阵里仍是维表行
    const untouched = getEffectiveBenchmark().filter((r) => groupOf(r) !== groupOf(g[0]));
    const matrixRows = dimBenchmark.filter((r) => groupOf(r) !== groupOf(g[0]));
    expect(untouched.length).toBe(matrixRows.length);
  });
});

describe('P1-9 · 把某配置的竞品全删', () => {
  it('空组落占位行：刷新后不会被矩阵默认填回来，别的组不受影响', () => {
    const g = g1Rows();
    const key = groupOf(g[0]);
    saveBenchmarkGroup([], key);
    const raw = rawBench()!;
    expect(raw).toHaveLength(1);
    expect(raw[0].competitor_sku_id).toBe(BENCHMARK_EMPTY_SLOT);
    expect(benchmarkSkuIdsFor(g[0].own_model_id, String(g[0].own_romram ?? ''), CC)).toEqual([]);
    // 其它组照常
    const g2 = g2Rows();
    expect(benchmarkSkuIdsFor(g2[0].own_model_id, String(g2[0].own_romram ?? ''), String(g2[0].country_code ?? '')).length)
      .toBe(g2.length);
  });

  it('矩阵默认本来就为空的组：清空 = 与矩阵一致 → 不留快照', () => {
    const key = 'ZZ|own-no-such-model|—';           // 矩阵里没有这个组 → 默认为空
    saveBenchmarkGroup([], key);
    expect(rawBench()).toBeNull();
  });
});

describe('P1-9 · clearBenchmarkEntry 只删该组', () => {
  it('恢复默认后快照里只剩其它人工组，不再整表回写', () => {
    const g = g1Rows();
    const g2 = g2Rows();
    const edited = (rows: DimBenchmark[]): DimBenchmark[] =>
      rows.map((r, i) => ({ ...r, competitor_sku_id: realSku(20 + i), source: 'manual' as const }));
    saveBenchmarkGroup(edited(g));
    saveBenchmarkGroup(edited(g2));
    clearBenchmarkEntry(CC, MID, ROM);
    const raw = rawBench()!;
    expect(new Set(raw.map(groupOf))).toEqual(new Set([groupOf(g2[0])]));   // 修前：整份生效矩阵（几百行）
    // 该组回到维表默认
    expect(benchmarkSkuIdsFor(MID, ROM, CC)).toEqual(
      g.map((r) => r.competitor_sku_id),      // 回到矩阵默认（同次序）
    );
  });
});
