// @vitest-environment jsdom
// 选品浮窗列表卡片（listCardsOf）：产品组 / 合并 = 每组一卡（组名 = 主品名）；品牌 = 分列图同一依据（columnsOf）
// 重排成小卡片、左上角写品牌名（Eason 2026-12-01 深夜第四轮：「上面切换显示的时候，底下的分组也应该要适当变化……跟底下的图表要直接一致」）
// 2026-12-02 Eason：系列 / 档位两档在整个系统中删除；「合并」并入「显示」档（列表同产品组卡）
import { describe, expect, it } from 'vitest';
import { listCardsOf, cardUnitOf } from '../GroupCardList';
import { columnsOf } from '../../../chart/PriceTrend/columnsModel';
import type { MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { selKey } from '../../../state/mainSelection';

const sel = (modelId: string, romram: string): ProductSelection => ({ modelId, romram, skuIds: [] });
const card = (id: string, main: ProductSelection, compares: ProductSelection[]): MainProduct => ({ id, main, compares });
// 用 RU × 手机真实产品树里的型号（品牌取自数据），不自造规则
import { brandOfModel, buildProductTree, modelNameOf } from '../../ProductCascader/tree';

const tree = buildProductTree('phone', 'RU');
const modelOf = (brandIdx: number, modelIdx: number): { modelId: string; romram: string } => {
  const brand = tree[brandIdx];
  const model = brand.series.flatMap((s) => s.models)[modelIdx];
  return { modelId: model.modelId, romram: model.romrams[0].romram };
};

describe('listCardsOf', () => {
  it('产品组：每组一张卡，左上角 = 序号，行 = 主品（isMain）+ 竞品', () => {
    const a = modelOf(0, 0);
    const b = modelOf(1, 0);
    const mains = [card('g1', sel(a.modelId, a.romram), [sel(b.modelId, b.romram)]), card('g2', sel(b.modelId, b.romram), [sel(a.modelId, a.romram)])];
    const cards = listCardsOf(mains, 'compare', { industry: 'phone', countryCode: 'RU', brandOrder: [] });
    expect(cards.map((c) => c.key)).toEqual(['g1', 'g2']);
    // 2026-12-02 Eason：卡左上角不写产品名（与标题行重复），改成序号 1 / 2；无障碍名仍是主品名
    expect(cards.map((c) => c.title)).toEqual(['1', '2']);
    expect(cards[0].ariaLabel).toBe(modelNameOf(a.modelId));
    expect(cards[0].rows.map((r) => r.isMain)).toEqual([true, false]);
    expect(cards[0].card?.id).toBe('g1');
    expect(cardUnitOf('compare')).toBe('组');
  });

  it('合并：去重汇总成一张「合并展示」只读卡（主品优先在前）', () => {
    const a = modelOf(0, 0);
    const b = modelOf(1, 0);
    const mains = [card('g1', sel(a.modelId, a.romram), [sel(b.modelId, b.romram)]), card('g2', sel(b.modelId, b.romram), [])];
    const ctx = { industry: 'phone' as const, countryCode: 'RU', brandOrder: tree.map((x) => x.key) };
    const merged = listCardsOf(mains, 'merge', ctx);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ key: 'merge|all', title: '合并展示', kind: 'merge', card: null });
    expect(merged[0].rows.map((r) => selKey(r.sel))).toEqual([selKey(sel(a.modelId, a.romram)), selKey(sel(b.modelId, b.romram))]);
    expect(merged[0].rows.every((r) => r.isMain)).toBe(true);
    expect(cardUnitOf('merge')).toBe('合并');
  });

  it('品牌：卡片 = 分列图的品牌列（同序同名），行 = 该品牌在册产品，记着所属产品组（当主品的组优先）', () => {
    const own = modelOf(0, 0);
    const other = modelOf(1, 0);
    const third = modelOf(2, 0);
    const mains = [card('g1', sel(own.modelId, own.romram), [sel(other.modelId, other.romram), sel(third.modelId, third.romram)]), card('g2', sel(other.modelId, other.romram), [])];
    const brandOrder = tree.map((b) => b.key);
    const ctx = { industry: 'phone' as const, countryCode: 'RU', brandOrder };
    const cards = listCardsOf(mains, 'brand', ctx);
    const cols = columnsOf(mains, ctx);
    expect(cards.map((c) => c.key)).toEqual(cols.map((c) => c.key));
    expect(cards.map((c) => c.title)).toEqual(cols.map((c) => c.label));
    expect(cards.every((c) => c.card === null && c.kind === 'brand')).toBe(true);
    // 第二组的主品（other）在第一组里是竞品：它在品牌卡里的那一行归属 = 它当主品的那组
    const otherCard = cards.find((c) => c.rows.some((r) => selKey(r.sel) === selKey(sel(other.modelId, other.romram))))!;
    const otherRow = otherCard.rows.find((r) => selKey(r.sel) === selKey(sel(other.modelId, other.romram)))!;
    expect(otherRow.card.id).toBe('g2');
    expect(otherRow.isMain).toBe(true);
    // 同一品牌的所有在册产品只出现一次（与图上一条线一个产品一致）
    const keys = cards.flatMap((c) => c.rows.map((r) => selKey(r.sel)));
    expect(new Set(keys).size).toBe(keys.length);
    expect(cardUnitOf('brand')).toBe('品牌');
    expect(brandOfModel(otherRow.sel.modelId)).toBe(brandOfModel(other.modelId));
  });
});
