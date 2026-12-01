// ============================================================
// 推荐竞品与编辑草稿（recommend.ts）纯函数测试——锚真实数据（RU × 平板 / 手机），期望值从
// 同一数据源独立直算，随数据重生成自动对齐。覆盖 Figma 方案 A v3 的 P2「价格相近 7 步规则」
// 与 §4「状态与数据」：每品牌 1 款、|Δ$| 升序、对标优先、预勾选、换主品移除旧推荐、写回产品卡。
// ============================================================
import { describe, expect, it } from 'vitest';
import { dimTime } from '../../../data';
import { currentPricesByGroup, groupKeyOf, type GroupPriceEntry } from '../../../dataModel/tierPrice';
import { groupsFromBenchmark } from '../../../state/benchmark';
import { isHuaweiModel, selKey } from '../../../state/mainSelection';
import type { MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { brandOfModel } from '../../ProductCascader/tree';
import {
  applyRecsToDraft,
  cardFromDraft,
  countByDraftSources,
  draftOfCard,
  emptyDraft,
  matrixKeysOf,
  priceMatches,
  PRICE_PRESET_N,
  PRICE_REC_N,
  recsFor,
  toggleDraftComp,
  withDraftMain,
  type Draft,
  type RecommendContext,
} from '../recommend';

const ctxOf = (industry: 'tablet' | 'phone', countryCode: string): RecommendContext => ({
  industry,
  countryCode,
  byGroup: currentPricesByGroup(industry, countryCode),
});

/** 找一个有现价的主品（可选：我司 / 有对标矩阵 / 指定品牌之外） */
function findMain(ctx: RecommendContext, pred: (sel: ProductSelection) => boolean = () => true): ProductSelection {
  for (const entry of ctx.byGroup.values()) {
    if (entry.price.usd == null) continue;
    if (pred(entry.sel)) return entry.sel;
  }
  throw new Error('没有符合条件的主品');
}

describe('priceMatches（价格相近 7 步规则）', () => {
  it('候选全部为其他品牌、窗口内、每品牌 1 款，按 |Δ$| 升序', () => {
    const ctx = ctxOf('tablet', 'RU');
    const main = findMain(ctx);
    const out = priceMatches(main, 15, ctx);
    const mainBrand = brandOfModel(main.modelId);
    const base = ctx.byGroup.get(groupKeyOf(main.modelId, main.romram))!.price.usd!;
    const weeks = [...dimTime].map((w) => w.week_id).sort();
    const floor = weeks[Math.max(0, weeks.length - 4)];
    const brands = new Set<string>();
    let lastGap = 0;
    for (const c of out) {
      expect(c.brand).not.toBe(mainBrand);
      expect(Math.abs(c.deltaPct)).toBeLessThanOrEqual(0.15 + 1e-9);
      expect(c.usd).toBe(base + c.delta);
      expect(ctx.byGroup.get(c.key)!.price.period! >= floor).toBe(true);
      expect(brands.has(c.brand)).toBe(false);
      brands.add(c.brand);
      expect(Math.abs(c.delta)).toBeGreaterThanOrEqual(lastGap - 1e-9);
      lastGap = Math.abs(c.delta);
    }
  });

  it('容差越小候选越少（5% ⊆ 15% ⊆ 30%）', () => {
    const ctx = ctxOf('tablet', 'RU');
    const main = findMain(ctx);
    const keys = (tol: number): string[] => priceMatches(main, tol, ctx).map((c) => c.key);
    expect(keys(30).length).toBeGreaterThanOrEqual(keys(15).length);
    expect(keys(15).length).toBeGreaterThanOrEqual(keys(5).length);
    for (const k of keys(5)) expect(keys(15)).toContain(k);
  });

  it('主品无现价 → 空集', () => {
    const ctx = ctxOf('tablet', 'RU');
    const main: ProductSelection = { modelId: 'cmp-no-such-model', romram: 'x', skuIds: [] };
    expect(priceMatches(main, 15, ctx)).toEqual([]);
  });
});

describe('recsFor（对标矩阵 + 价格相近；预勾选）', () => {
  it('我司主品：有对标 → 对标段全部列出、预勾对标；价格段不含与对标重复的项', () => {
    const ctx = ctxOf('tablet', 'RU');
    const main = findMain(ctx, (sel) => isHuaweiModel(sel.modelId) && groupsFromBenchmark([sel], 'RU').length > 0);
    const recs = recsFor(emptyDraftWith(main), 15, ctx);
    expect(recs.matrix.length).toBeGreaterThan(0);
    expect(recs.preset).toEqual(recs.matrix.map(selKey));
    const matrixKeys = new Set(recs.matrix.map(selKey));
    expect(recs.price.every((c) => !matrixKeys.has(c.key))).toBe(true);
    // 2026-12-01 深夜第四轮 Eason：价格相近列全部品牌（不再截前 3），按 |Δ$| 升序、每品牌 1 款
    expect(recs.price).toEqual(priceMatches(main, 15, ctx).filter((c) => !matrixKeys.has(c.key)));
    expect(new Set(recs.price.map((c) => c.brand)).size).toBe(recs.price.length);
    expect(recs.pending.length).toBe(recs.matrix.length + recs.price.length);
  });

  it('非我司主品或未配置对标：对标段空，预勾价格最近 2 个品牌', () => {
    const ctx = ctxOf('tablet', 'RU');
    const main = findMain(ctx, (sel) => groupsFromBenchmark([sel], 'RU').length === 0);
    const recs = recsFor(emptyDraftWith(main), 30, ctx);
    expect(recs.matrix).toEqual([]);
    expect(recs.preset.length).toBeLessThanOrEqual(PRICE_PRESET_N);
    expect(recs.preset).toEqual(recs.price.slice(0, PRICE_PRESET_N).map((c) => c.key));
  });

  it('已在草稿里的推荐不算「未处理」', () => {
    const ctx = ctxOf('tablet', 'RU');
    const main = findMain(ctx, (sel) => groupsFromBenchmark([sel], 'RU').length > 0);
    const recs = recsFor(emptyDraftWith(main), 15, ctx);
    const first = recs.pending[0];
    const draft = { main, comps: [first], src: {} };
    expect(recsFor(draft, 15, ctx).pending.map(selKey)).not.toContain(selKey(first));
  });
});

describe('withDraftMain（换主关注品）', () => {
  it('旧主品的对标 / 价格项移除、手动项保留，并报告移除数', () => {
    const ctx = ctxOf('tablet', 'RU');
    const oldMain = findMain(ctx, (sel) => isHuaweiModel(sel.modelId) && groupsFromBenchmark([sel], 'RU').length > 0);
    const matrix = groupsFromBenchmark([oldMain], 'RU');
    const matrixKeys = new Set(matrix.map(selKey));
    const manual = findMain(ctx, (sel) => !matrixKeys.has(selKey(sel)));
    const priceItem = { ...findMain(ctx, (sel) => !matrixKeys.has(selKey(sel)) && selKey(sel) !== selKey(manual)) };
    const draft = { main: oldMain, comps: [...matrix, manual, priceItem], src: { [selKey(priceItem)]: 'tier' as const } };
    const newMain = findMain(ctx, (sel) => sel.modelId !== oldMain.modelId && brandOfModel(sel.modelId) !== brandOfModel(oldMain.modelId) && sel.modelId !== manual.modelId && sel.modelId !== priceItem.modelId);
    const r = withDraftMain(draft, newMain, 'RU');
    expect(r.draft.main).toEqual(newMain);
    expect(r.draft.comps.map(selKey)).toEqual([selKey(manual)]);
    expect(r.removed).toBe(matrix.length + 1);
    expect(r.draft.src).toEqual({});
  });
});

describe('toggleDraftComp / applyRecsToDraft / cardFromDraft', () => {
  it('同型号只留一个配置；取消主品时首位竞品递补', () => {
    const ctx = ctxOf('tablet', 'RU');
    const main = findMain(ctx);
    const other = [...ctx.byGroup.values()].find((e) => e.sel.modelId === main.modelId && selKey(e.sel) !== selKey(main))!.sel;
    const third = findMain(ctx, (sel) => sel.modelId !== main.modelId);
    const thirdOther = [...ctx.byGroup.values()].find((e) => e.sel.modelId === third.modelId && selKey(e.sel) !== selKey(third))!.sel;
    let d: Draft = { main, comps: [third], src: {} };
    d = toggleDraftComp(d, thirdOther); // 同型号另一配置 → 替换
    expect(d.comps.map(selKey)).toEqual([selKey(thirdOther)]);
    d = toggleDraftComp(d, thirdOther); // 再点一次 → 移出
    expect(d.comps).toEqual([]);
    d = toggleDraftComp(d, third);
    d = toggleDraftComp(d, main); // 取消主品 → 首位竞品递补
    expect(selKey(d.main!)).toBe(selKey(third));
    expect(d.comps).toEqual([]);
    d = toggleDraftComp(d, d.main!); // 取消最后一个 → 空草稿
    expect(d.main).toBeNull();
    void other;
  });

  it('加入推荐：价格段登记 tier，已在草稿里的不重复', () => {
    const ctx = ctxOf('tablet', 'RU');
    const main = findMain(ctx);
    const a = findMain(ctx, (sel) => sel.modelId !== main.modelId);
    const b = [...ctx.byGroup.values()].find((e) => e.sel.modelId !== main.modelId && e.sel.modelId !== a.modelId)!.sel;
    const d = applyRecsToDraft({ main, comps: [a], src: {} }, [a, b], new Set([selKey(b)]));
    expect(d.comps.map(selKey)).toEqual([selKey(a), selKey(b)]);
    expect(d.src).toEqual({ [selKey(b)]: 'tier' });
    expect(countByDraftSources(d, 'RU').price).toBe(1);
  });

  it('写回已有卡：被移除的矩阵项进 excluded（跟随更新不再带回），价格项登记 tier', () => {
    const ctx = ctxOf('tablet', 'RU');
    const main = findMain(ctx, (sel) => isHuaweiModel(sel.modelId) && groupsFromBenchmark([sel], 'RU').length >= 1);
    const card: MainProduct = { id: 'c1', main, compares: groupsFromBenchmark([main], 'RU'), auto: true };
    const removed = card.compares[0];
    const price = [...ctx.byGroup.values()].find((e) => e.sel.modelId !== main.modelId && !card.compares.some((c) => selKey(c) === selKey(e.sel)))!.sel;
    const d = { main, comps: [...card.compares.slice(1), price], src: { [selKey(price)]: 'tier' as const } };
    const next = cardFromDraft(card, d, 'RU')!;
    expect(next.compares.map(selKey)).toEqual(d.comps.map(selKey));
    expect(next.excluded).toContain(selKey(removed));
    expect(next.compareSources?.[selKey(price)]).toBe('tier');
    expect(next.auto).toBe(true);
  });

  it('新建卡：我司主品默认开跟随；未经确认的矩阵项不进组（进 excluded），确认的在', () => {
    const ctx = ctxOf('tablet', 'RU');
    const main = findMain(ctx, (sel) => isHuaweiModel(sel.modelId) && groupsFromBenchmark([sel], 'RU').length >= 2);
    const matrix = groupsFromBenchmark([main], 'RU');
    const confirmed = matrix[0];
    const next = cardFromDraft(null, { main, comps: [confirmed], src: {} }, 'RU')!;
    expect(next.auto).toBe(true);
    expect(next.compares.map(selKey)).toEqual([selKey(confirmed)]);
    expect(next.excluded).toEqual(matrix.slice(1).map(selKey));
    expect(matrixKeysOf(main, 'RU')).toEqual(matrix.map(selKey));
  });

  it('draftOfCard 照搬来源登记', () => {
    const card: MainProduct = { id: 'c', main: null, compares: [], compareSources: { 'a|b': 'tier' } };
    expect(draftOfCard(card).src).toEqual({ 'a|b': 'tier' });
    expect(draftOfCard(null)).toEqual(emptyDraft());
  });
});

const emptyDraftWith = (main: ProductSelection) => ({ main, comps: [], src: {} });
