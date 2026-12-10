// ============================================================
// 2026-12-04 审计修复 D-36 · 草稿来源登记残留（recommend.ts 纯函数，真实数据）。
// ① 经推荐浮框加入的价格项（src = 'tier'）在看板里取消后来源键不清；再手动勾回来仍带 'tier' →
//    列表上显示为「价格」来源、换主品时被当成价格项移除。推荐浮框里取消勾选已在组内的行同样不清。
// ② 同型号换配置：旧配置的来源键留下、新配置没有来源。
// ③ 取消主品、首位竞品递补时不清理来源：相对旧主品算出的价格项留给了新主品。
// ④ 已选行换配置不查重：换成组里已有的配置会出现两条同键竞品（前提：同型号多配置已并存）。
// ============================================================
import { describe, expect, it } from 'vitest';
import { currentPricesByGroup } from '../../../dataModel/tierPrice';
import { selKey } from '../../../state/mainSelection';
import type { ProductSelection } from '../../../state/filtersTypes';
import { removeDraftComps, swapDraftConfig, toggleDraftComp, type Draft, type RecommendContext } from '../recommend';

const CC = 'RU';
const ctx: RecommendContext = { industry: 'tablet', countryCode: CC, byGroup: currentPricesByGroup('tablet', CC) };
/** 找一个有现价的配置（可加条件） */
const priced = (pred: (sel: ProductSelection) => boolean = () => true): ProductSelection => {
  for (const entry of ctx.byGroup.values()) {
    if (entry.price.usd != null && pred(entry.sel)) return entry.sel;
  }
  throw new Error('没有符合条件的有价配置');
};
const main = priced();
/** 另外两个型号的配置（彼此不同型号） */
const a = priced((s) => s.modelId !== main.modelId);
const b = priced((s) => s.modelId !== main.modelId && s.modelId !== a.modelId);
/** a 的另一个配置（a 只有一个配置时为空 → 相关用例以护栏方式跳过） */
const aAlt = [...ctx.byGroup.values()].find((e) => e.sel.modelId === a.modelId && selKey(e.sel) !== selKey(a))?.sel ?? null;
const keysOf = (d: Draft): string[] => d.comps.map(selKey);

describe('D-36 · 草稿来源登记', () => {
  it('取消勾选价格项：来源键一并清掉；再手动勾回来是手动项，换主品时不再被当成价格项', () => {
    let d: Draft = { main, comps: [a, b], src: { [selKey(a)]: 'tier', [selKey(b)]: 'manual' } };
    d = toggleDraftComp(d, a);
    expect(keysOf(d)).toEqual([selKey(b)]);
    expect(d.src).toEqual({ [selKey(b)]: 'manual' }); // 修复前：还留着 a 的 'tier'
    d = toggleDraftComp(d, a);
    expect(d.src[selKey(a)]).toBeUndefined();
  });

  it('推荐浮框里取消勾选已在组内的行：来源键一并清掉，原草稿不被改动', () => {
    const d: Draft = { main, comps: [a, b], src: { [selKey(a)]: 'tier', [selKey(b)]: 'tier' } };
    const out = removeDraftComps(d, [a]);
    expect(keysOf(out)).toEqual([selKey(b)]);
    expect(out.src).toEqual({ [selKey(b)]: 'tier' });
    expect(d.src[selKey(a)]).toBe('tier');
  });

  it('同型号多规格可同时勾选共存，互不覆盖各自来源登记', () => {
    if (!aAlt) return; // a 只有一个配置：无从复现
    let d: Draft = { main, comps: [a], src: { [selKey(a)]: 'tier' } };
    d = toggleDraftComp(d, aAlt);
    expect(keysOf(d)).toEqual([selKey(a), selKey(aAlt)]);
    expect(d.src).toEqual({ [selKey(a)]: 'tier' });
    d = toggleDraftComp(d, a);
    expect(keysOf(d)).toEqual([selKey(aAlt)]);
    expect(d.src).toEqual({});
  });

  it('取消主品、首位竞品递补：相对旧主品的价格项随之移除、登记清空（与换主关注品同一规则）', () => {
    let d: Draft = { main, comps: [b, a], src: { [selKey(a)]: 'tier' } }; // 首位竞品是手动项 b，a 是价格项
    d = toggleDraftComp(d, main, CC);
    // 修复前：a 留下来、src 仍是 { a: 'tier' }——相对旧主品的价格项给了新主品 b
    expect(selKey(d.main!)).toBe(selKey(b));
    expect(keysOf(d)).not.toContain(selKey(a));
    expect(d.src).toEqual({});
  });

  it('递补的那一位自己就是价格项时：它成为主品，其余价格项照删', () => {
    let d: Draft = { main, comps: [a, b], src: { [selKey(a)]: 'tier', [selKey(b)]: 'tier' } };
    d = toggleDraftComp(d, main, CC);
    expect(selKey(d.main!)).toBe(selKey(a));
    expect(d.comps).toEqual([]);
    expect(d.src).toEqual({});
  });

  it('手动项在递补时原样保留（换主关注品一贯的规则，不回退）', () => {
    let d: Draft = { main, comps: [a, b], src: { [selKey(a)]: 'manual', [selKey(b)]: 'manual' } };
    d = toggleDraftComp(d, main, CC);
    expect(selKey(d.main!)).toBe(selKey(a));
    expect(keysOf(d)).toEqual([selKey(b)]);
    expect(d.src).toEqual({ [selKey(b)]: 'manual' });
  });

  it('已选行换配置：换成组里已有的配置时合并成一条，不留两条同键竞品', () => {
    if (!aAlt) return; // a 只有一个配置：无从复现
    const d: Draft = { main, comps: [a, aAlt], src: { [selKey(a)]: 'tier' } };
    const out = swapDraftConfig(d, a, aAlt);
    expect(keysOf(out)).toEqual([selKey(aAlt)]);
    expect(out.src).toEqual({ [selKey(aAlt)]: 'tier' });
  });
});
