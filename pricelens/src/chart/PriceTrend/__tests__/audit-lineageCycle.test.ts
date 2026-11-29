// ============================================================
// 2026-11-29 审计待核 2：代际映射成环（prevGen 两两互指）时，两个在册选择在代际视图
// 整体消失——lineageChainsOf 把每个在册选择都判成「是别人的上一代」，链尖为空、返回 []。
// 契约：成环的映射按「未登记上一代」处理——每个在册选择各成一链（仅本代），不再消失；
// 自环、正常链、一对多、maxBack 的既有行为不变。
// ============================================================
import { describe, expect, it } from 'vitest';
import { lineageChainsOf } from '../lineageModel';
import type { ProductSelection } from '../../../state/filtersTypes';

const sel = (modelId: string, romram: string): ProductSelection => ({ modelId, romram, skuIds: [`${modelId}__x`] });

describe('代际映射成环（审计待核 2）', () => {
  it('两个在册选择互为上一代：各成一链（仅本代、registered=false），不再整体消失', () => {
    const prevOf = (m: string): [string, string][] => {
      if (m === 'm-a') return [['m-b', '8+256 GB']];
      if (m === 'm-b') return [['m-a', '8+256 GB']];
      return [];
    };
    const chains = lineageChainsOf([sel('m-a', '8+256 GB'), sel('m-b', '8+256 GB')], prevOf);
    expect(chains).toHaveLength(2);
    const keysOf = chains.map((c) => c.gens.map((g) => g.key).sort()).sort((a, b) => a[0].localeCompare(b[0]));
    expect(keysOf).toEqual([['m-b|8+256GB'], ['m-a|8+256GB']].sort((a, b) => a[0].localeCompare(b[0])));
    for (const c of chains) {
      expect(c.gens).toHaveLength(1);
      expect(c.registered).toBe(false); // 成环的映射按「未登记上一代」处理：只有本代
      expect(c.gens[0].selected).toBe(true);
    }
  });

  it('三节点环 + 一个挂在环上的在册选择：环上三张卡都在', () => {
    const prevOf = (m: string): [string, string][] => {
      if (m === 'm-a') return [['m-b', '8+256 GB']];
      if (m === 'm-b') return [['m-c', '8+256 GB']];
      if (m === 'm-c') return [['m-a', '8+256 GB']];
      return [];
    };
    const chains = lineageChainsOf([sel('m-a', '8+256 GB'), sel('m-b', '8+256 GB'), sel('m-c', '8+256 GB')], prevOf);
    expect(chains).toHaveLength(3);
    expect(new Set(chains.flatMap((c) => c.gens.map((g) => g.key))).size).toBe(3);
  });

  it('环外还有一个正常下游：下游仍拼成「… → 下游」的链，且环上成员不会被这条链吞掉', () => {
    const prevOf = (m: string): [string, string][] => {
      if (m === 'm-a') return [['m-b', '8+256 GB']];
      if (m === 'm-b') return [['m-a', '8+256 GB']];
      if (m === 'm-new') return [['m-a', '8+256 GB']];
      return [];
    };
    const chains = lineageChainsOf([sel('m-a', '8+256 GB'), sel('m-b', '8+256 GB'), sel('m-new', '8+256 GB')], prevOf);
    const downstream = chains.find((c) => c.gens[c.gens.length - 1].key === 'm-new|8+256GB')!;
    expect(downstream).toBeTruthy();
    // 下游 → m-a 是正常映射（m-new 走得到 m-a，m-a 走不回 m-new）：链上在册的 m-a 与 m-new
    expect(downstream.gens.map((g) => g.key)).toEqual(['m-a|8+256GB', 'm-new|8+256GB']);
    expect(downstream.registered).toBe(true);
    // 环上的另一张卡 m-b（不是任何非环关系的上一代）仍自成一链，不消失
    const own = chains.find((c) => c.gens.length === 1 && c.gens[0].key === 'm-b|8+256GB')!;
    expect(own).toBeTruthy();
    // 三个在册选择都出现在某条链上
    const allSelected = new Set(chains.flatMap((c) => c.gens.filter((g) => g.selected).map((g) => g.key)));
    expect([...allSelected].sort()).toEqual(['m-a|8+256GB', 'm-b|8+256GB', 'm-new|8+256GB']);
  });

  it('自环（型号指向自己）与既有行为一致：自成一链、不消失', () => {
    const prevOf = (m: string): [string, string][] => (m === 'm-a' ? [['m-a', '8+256 GB']] : []);
    const chains = lineageChainsOf([sel('m-a', '8+256 GB')], prevOf);
    expect(chains).toHaveLength(1);
    expect(chains[0].gens.map((g) => g.key)).toEqual(['m-a|8+256GB']);
  });
});
