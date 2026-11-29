// ============================================================
// 2026-11-29 审计修复 P2-14：模板编辑里换主品后，模板卡仍挂旧主品的矩阵竞品。
// TemplateEditorFlyout.pickInCard 换主品只做 { ...c, main: nextMain }（剔同组对比），保留
// auto:true 与旧对比。模板加入看板走 setMains、不重算矩阵 → 卡片显示「匹配竞品已开」，对比区
// 却是别的产品的竞品；下一次矩阵重算后对比区又变。
// 模板卡与看板卡同构（MainProduct），换主品应与主浮窗单点路径同口径：withMain——带走手动对比
// 的来源登记、剔除与新主品同组的对比、按新主品是否华为重算自动匹配。
// ============================================================
import { describe, expect, it } from 'vitest';
import { withMain } from '../mainSelection';
import type { MainProduct, ProductSelection } from '../filtersTypes';

const sel = (modelId: string, romram = '12+256 GB'): ProductSelection => ({ modelId, romram, skuIds: [`${modelId}__x`] });

describe('P2-14 · 模板卡换主品走 withMain', () => {
  it('换成 RU 没有矩阵对比的型号：旧的矩阵竞品不再挂着（自动匹配开 → 对比区为空）', () => {
    const manual = sel('cmp-apple-iphone-16');
    const card: MainProduct = {
      id: 't1', main: sel('own-huawei-pura-90s-pro-max'), auto: true,
      compares: [sel('cmp-apple-iphone-17-pro'), sel('cmp-samsung-s26'), manual],
      compareSources: { [`${manual.modelId}|${manual.romram.replace(/\s/g, '')}`]: 'manual' },
    };
    const next = withMain(card, sel('own-huawei-nova-14-pro'));
    expect(next.main?.modelId).toBe('own-huawei-nova-14-pro');
    // 内置数据里 nova 14 Pro 在 RU 没有矩阵对比 → 自动匹配开着但对比区只有手动项
    expect(next.auto).toBe(true);
    expect(next.compares.map((c) => c.modelId)).toEqual(['cmp-apple-iphone-16']);
    expect(Object.values(next.compareSources ?? {})).toEqual(['manual']);
  });

  it('与单点换主品同一结果：手动项保留、来源登记带走', () => {
    const card: MainProduct = { id: 't2', main: sel('own-huawei-pura-90s-pro-max'), auto: false, compares: [sel('cmp-apple-iphone-16')] };
    const next = withMain(card, sel('own-huawei-nova-14-pro'));
    expect(next.compares.map((c) => c.modelId)).toEqual(['cmp-apple-iphone-16']);
    expect(next.compareSources?.['cmp-apple-iphone-16|12+256GB']).toBe('manual');
  });
});
