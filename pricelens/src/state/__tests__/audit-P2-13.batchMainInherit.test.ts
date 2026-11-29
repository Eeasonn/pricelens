// ============================================================
// 2026-11-29 审计修复 P2-13：勾「型号」行首复选框批量更换主品时，手动补充对比被丢弃。
// 批量路径（ProductPickerModal.pickAllConfigs）只在来源卡为手动时才继承对比，且不带来源
// 登记；来源卡自动匹配开着时（默认形态）整段跳过——新主品的对比区只剩矩阵产出，用户手动
// 加的对比（如同档推荐）静默丢失。单点路径（点配置行 → withMain）会带来源登记。
// 真机（子 Agent B）：Pura 90s Pro Max（auto 开，对比含手动的 iPhone 16）→ 勾型号换成
// nova 14 Pro → 对比为空；点配置行换 → iPhone 16 保留。
// 契约：批量换主品的首张新卡沿用 withMain 语义——手动 / 同档对比保留并带来源登记；
// 与新主品同组的对比剔除；自动匹配按新主品是否华为重算。
// ============================================================
import { describe, expect, it } from 'vitest';
import { inheritComparesOnBatchMain } from '../mainSelection';
import type { MainProduct, ProductSelection } from '../filtersTypes';

const sel = (modelId: string, romram = '12+256 GB'): ProductSelection => ({ modelId, romram, skuIds: [`${modelId}__x`] });
const card = (main: ProductSelection | null, compares: ProductSelection[], extra: Partial<MainProduct> = {}): MainProduct => ({
  id: `c-${main?.modelId ?? 'none'}`, main, compares, ...extra,
});

describe('P2-13 · 批量换主品继承对比区', () => {
  it('来源卡自动匹配开 + 手动对比：手动对比保留并带来源登记（修前整段跳过 → 对比丢失）', () => {
    const manualIphone = sel('cmp-apple-iphone-16');
    const active = card(sel('own-huawei-pura-90s-pro-max'), [sel('cmp-apple-iphone-17-pro'), sel('cmp-samsung-s26'), manualIphone], {
      auto: true, compareSources: { [`${manualIphone.modelId}|${manualIphone.romram}`.replace(/\s/g, '')]: 'manual' },
    });
    const fresh = card(sel('own-huawei-nova-14-pro'), [], { auto: true });
    const next = inheritComparesOnBatchMain(active, fresh);
    // 矩阵产出（17 Pro / S26）属于旧主品的矩阵，不继承；手动项 iPhone 16 保留
    expect(next.compares.map((c) => c.modelId)).toEqual(['cmp-apple-iphone-16']);
    expect(next.compareSources?.[Object.keys(active.compareSources!)[0]]).toBe('manual');
    expect(next.auto).toBe(true);   // 新主品是华为：自动匹配保持开
  });

  it('来源卡为手动（自动匹配关）：全部对比保留并登记为 manual（既有行为不变）', () => {
    const a = sel('cmp-apple-iphone-17-pro'); const b = sel('cmp-samsung-s26');
    const active = card(sel('own-huawei-pura-90s-pro-max'), [a, b], { auto: false });
    const fresh = card(sel('own-huawei-nova-14-pro'), [], { auto: false });
    const next = inheritComparesOnBatchMain(active, fresh);
    expect(next.compares.map((c) => c.modelId)).toEqual([a.modelId, b.modelId]);
    expect(Object.values(next.compareSources ?? {})).toEqual(['manual', 'manual']);
  });

  it('与新主品同组的对比被剔除；新主品不是华为 → 自动匹配关', () => {
    const same = sel('cmp-apple-iphone-17'); const other = sel('cmp-xiaomi-15');
    const active = card(sel('own-huawei-pura-90s-pro-max'), [same, other], { auto: false });
    const fresh = card(sel('cmp-apple-iphone-17'), [], { auto: false });   // 新主品正好在来源卡的对比区里
    const next = inheritComparesOnBatchMain(active, fresh);
    expect(next.compares.map((c) => c.modelId)).toEqual([other.modelId]);
    expect(next.auto).toBe(false);
  });

  it('来源卡没有对比区 / 没有主品：新卡原样返回', () => {
    const fresh = card(sel('own-huawei-nova-14-pro'), [], { auto: true });
    expect(inheritComparesOnBatchMain(card(sel('own-huawei-pura-90s-pro-max'), [], { auto: true }), fresh)).toBe(fresh);
    expect(inheritComparesOnBatchMain(card(null, [], {}), fresh)).toBe(fresh);
  });
});
