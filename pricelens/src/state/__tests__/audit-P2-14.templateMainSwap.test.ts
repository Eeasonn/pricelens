// ============================================================
// 2026-11-29 审计修复 P2-14：模板编辑里换主品后，模板卡仍挂旧主品的矩阵竞品。
// TemplateEditorFlyout 换主品此前只做 { ...c, main: nextMain }（剔同组对比），保留 auto:true
// 与旧对比。模板加入看板走 setMains、不重算矩阵 → 卡片显示「匹配竞品已开」，对比区却是
// 别的产品的竞品；下一次矩阵重算后对比区又变。
// 模板卡与看板卡同构（MainProduct），换主品应与主浮窗单点路径同口径：withMain——带走手动对比
// 的来源登记、剔除与新主品同组的对比、按新主品是否华为重算自动匹配。
// 浮窗的换主品补丁收拢为 mainSwappedCardOf（浮窗只调它）：测试直接钉它，并钉住它与旧实现
// （{ ...c, main } + 剔同组）的差别——第一版测试只钉了既有的 withMain，基线上也是绿的。
// ============================================================
import { describe, expect, it } from 'vitest';
import { mainSwappedCardOf, selKey, withMain } from '../mainSelection';
import type { MainProduct, ProductSelection } from '../filtersTypes';

const sel = (modelId: string, romram = '12+256 GB'): ProductSelection => ({ modelId, romram, skuIds: [`${modelId}__x`] });
const NOVA = 'own-huawei-nova-14-pro'; // 内置数据里在 RU 没有矩阵对比
/** 自动匹配开着的模板卡：对比区 = 两个矩阵产出（未入册）+ 一个手动项（已入册） */
const autoCard = (): MainProduct => {
  const manual = sel('cmp-apple-iphone-16');
  return {
    id: 't1',
    main: sel('own-huawei-pura-90s-pro-max'),
    auto: true,
    compares: [sel('cmp-apple-iphone-17-pro'), sel('cmp-samsung-galaxy-s26'), manual],
    compareSources: { [selKey(manual)]: 'manual' },
  };
};
/** 修复前浮窗里的换主品补丁（{ ...c, main } + 只剔同组对比） */
const legacySwap = (card: MainProduct, nextMain: ProductSelection): MainProduct => ({
  ...card,
  main: nextMain,
  compares: card.compares.filter((x) => selKey(x) !== selKey(nextMain)),
});

describe('P2-14 · 模板卡换主品（mainSwappedCardOf，浮窗调用的补丁）', () => {
  it('换成 RU 没有矩阵对比的型号：旧主品的矩阵竞品不再挂着，手动项保留、来源登记带走', () => {
    const next = mainSwappedCardOf(autoCard(), sel(NOVA));
    expect(next.main?.modelId).toBe(NOVA);
    expect(next.auto).toBe(true);
    expect(next.compares.map((c) => c.modelId)).toEqual(['cmp-apple-iphone-16']);
    expect(Object.values(next.compareSources ?? {})).toEqual(['manual']);
  });

  it('与修复前的内联写法结果不同：旧写法原样留下旧主品的两个矩阵竞品', () => {
    const card = autoCard();
    const nextMain = sel(NOVA);
    expect(legacySwap(card, nextMain).compares.map((c) => c.modelId)).toEqual([
      'cmp-apple-iphone-17-pro',
      'cmp-samsung-galaxy-s26',
      'cmp-apple-iphone-16',
    ]);
    expect(mainSwappedCardOf(card, nextMain).compares).not.toEqual(legacySwap(card, nextMain).compares);
  });

  it('与主浮窗单点换主品（withMain）逐字段同一结果', () => {
    const card = autoCard();
    const nextMain = sel(NOVA);
    expect(mainSwappedCardOf(card, nextMain)).toEqual(withMain(card, nextMain));
    // 显式 auto=false 的卡换主品不翻案（Kimi 前端迭代：自动匹配 = 后台设置，不因换主品静默翻开）；
    // 未显式关过（auto 缺省）的卡换华为且对比区空 → 仍默认开
    const manualCard: MainProduct = { id: 't2', main: sel('own-huawei-pura-90s-pro-max'), auto: false, compares: [] };
    expect(mainSwappedCardOf(manualCard, sel(NOVA)).auto).toBe(false);
    expect(mainSwappedCardOf(manualCard, sel('cmp-apple-iphone-16')).auto).toBe(false);
    const freshCard: MainProduct = { id: 't3', main: sel('own-huawei-pura-90s-pro-max'), compares: [] };
    expect(mainSwappedCardOf(freshCard, sel(NOVA)).auto).toBe(true);
  });
});
