// ============================================================
// specSync 单元测试：严格四层匹配优先级 + 同组同步 + 持久开关
// ============================================================
// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { buildProductTree, defaultColorSkuIds, type RomramNode } from '../../components/ProductCascader/tree';
import type { MainProduct, ProductSelection } from '../filtersTypes';
import { selKey } from '../mainSelection';
import {
  groupNodesByModel,
  parseSpecCapacity,
  pickBestMatchingRomram,
  readSpecSync,
  syncGroupSpecs,
  writeSpecSync,
} from '../specSync';

beforeEach(() => {
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
  writeSpecSync(false);
});

describe('parseSpecCapacity', () => {
  it('解析手机 / 平板 / PC / 穿戴规格串', () => {
    expect(parseSpecCapacity('12+256GB')).toEqual({ kind: 'cap', ram: 12, rom: 256, hasRam: true });
    expect(parseSpecCapacity('16+1TB')).toEqual({ kind: 'cap', ram: 16, rom: 1024, hasRam: true });
    expect(parseSpecCapacity('12+256GB / 柔光屏')).toEqual({ kind: 'cap', ram: 12, rom: 256, hasRam: true });
    expect(parseSpecCapacity('Core Ultra 7 / 32+2TB')).toEqual({ kind: 'cap', ram: 32, rom: 2048, hasRam: true });
    expect(parseSpecCapacity('256GB')).toEqual({ kind: 'cap', ram: 0, rom: 256, hasRam: false });
    expect(parseSpecCapacity('46mm')).toEqual({ kind: 'mm', mm: 46 });
    expect(parseSpecCapacity('—')).toBeNull();
  });
});

describe('pickBestMatchingRomram（严格四层优先级）', () => {
  it('L1：优先 RAM+ROM 完全一致', () => {
    const cands = [{ romram: '8+256GB' }, { romram: '12+512GB' }, { romram: '12+256GB' }];
    expect(pickBestMatchingRomram('12+256GB', cands)?.romram).toBe('12+256GB');
  });

  it('L2：无完全一致时，优先确保 ROM 一致（哪怕另有 RAM 一致项）', () => {
    // 目标 16+512GB：竞品有 8+512GB（ROM=512一致）与 16+1TB（RAM=16一致），必须选 8+512GB
    const cands = [{ romram: '16+1TB' }, { romram: '16+256GB' }, { romram: '8+512GB' }];
    expect(pickBestMatchingRomram('16+512GB', cands)?.romram).toBe('8+512GB');
    // 多个 ROM 一致项时取 RAM 更近者
    const cands2 = [{ romram: '8+512GB' }, { romram: '12+512GB' }];
    expect(pickBestMatchingRomram('16+512GB', cands2)?.romram).toBe('12+512GB');
  });

  it('L3：ROM 不一致时，确保 RAM 一致（多候选取 ROM 最近）', () => {
    // 目标 12+512GB：竞品无 512GB；有 12+256GB（RAM=12一致）、8+256GB、16+1TB
    const cands = [{ romram: '8+256GB' }, { romram: '12+256GB' }, { romram: '12+128GB' }, { romram: '16+1TB' }];
    expect(pickBestMatchingRomram('12+512GB', cands)?.romram).toBe('12+256GB');
  });

  it('L4：RAM 和 ROM 都不一致时，找总距离最近；并列最近时 ROM 更近者严格胜出', () => {
    // 目标 12+512GB（无任何 RAM=12 或 ROM=512）：
    // A = 6+256GB（log2(12/6)=1, log2(512/256)=1 → 总距 2, romLog=1）
    // B = 12±? 无；换对称例子：目标 8+256GB
    // cand1 = 4+256? 那是 T1。改为：目标 8+256GB，竞品有：
    //   X = 4+512GB（ramLog=1, romLog=1 → total=2, romLog=1）
    //   Y = 16+128GB（ramLog=1, romLog=1 → total=2, romLog=1）
    // 再构造严格不等的 romLog 同 totalDist：
    // 目标 16+256GB：
    //   P = 4+256? T1；取目标 16+512GB vs
    //   P = 8+128GB（ramLog=1, romLog=2 → total=3, romLog=2）
    //   Q = 4+256GB（ramLog=2, romLog=1 → total=3, romLog=1）
    // P 与 Q 的总对数距离都是 3，但 Q 的 ROM（256 vs 512）比 P（128 vs 512）更近 → Q 严格胜出！
    const cands = [{ romram: '8+128GB' }, { romram: '4+256GB' }];
    expect(pickBestMatchingRomram('16+512GB', cands)?.romram).toBe('4+256GB');
  });

  it('穿戴表径（mm）按数值最近匹配', () => {
    const cands = [{ romram: '40mm' }, { romram: '44mm' }];
    expect(pickBestMatchingRomram('46mm', cands)?.romram).toBe('44mm');
    expect(pickBestMatchingRomram('41mm', cands)?.romram).toBe('40mm');
  });
});

describe('syncGroupSpecs（同组连带切换与颜色/平台保留）', () => {
  it('改组内任一品规格时按四层规则同步其余成员，同时保留渠道口径并防同模型兄弟冲突', () => {
    const tree = buildProductTree('phone', 'RU');
    const nodes = new Map<string, RomramNode>(
      tree.flatMap((b) => b.series).flatMap((s) => s.models).flatMap((m) => m.romrams).map((r) => [r.key, r]),
    );
    const byModel = groupNodesByModel(nodes.values());
    const own = tree.flatMap((b) => b.series).flatMap((s) => s.models).find((m) => m.label === 'Pura 90s Pro Max')!;
    const apple = tree.flatMap((b) => b.series).flatMap((s) => s.models).find((m) => m.label === 'iPhone 17 Pro')!;
    const s256 = own.romrams.find((r) => r.romram === '12+256GB')!;
    const s512 = own.romrams.find((r) => r.romram === '12+512GB')!;
    const a256 = apple.romrams.find((r) => r.romram === '12+256GB')!;

    const mainSel: ProductSelection = { modelId: own.modelId, romram: s256.romram, skuIds: defaultColorSkuIds(s256) };
    const compSel: ProductSelection = {
      modelId: apple.modelId,
      romram: a256.romram,
      skuIds: defaultColorSkuIds(a256),
      platform: { platforms: ['DNS'], shopIds: [] },
    };
    const card: MainProduct = { id: 'c1', main: mainSel, compares: [compSel], auto: false };
    const nextMain: ProductSelection = { modelId: own.modelId, romram: s512.romram, skuIds: defaultColorSkuIds(s512) };

    const res = syncGroupSpecs(card, mainSel, nextMain, byModel, 'usd', 'RU');
    expect(res.syncedCount).toBe(1);
    expect(res.card.main?.romram).toBe('12+512GB');
    expect(res.card.compares[0].romram).toBe('12+512GB');
    expect(res.card.compares[0].platform).toEqual({ platforms: ['DNS'], shopIds: [] });
    expect(res.keyMap.get(selKey(compSel))).toBe(selKey(res.card.compares[0]));
  });
});

describe('specSync 持久开关', () => {
  it('默认关闭，切换持久化写入且可通知外部读数', () => {
    expect(readSpecSync()).toBe(false);
    writeSpecSync(true);
    expect(readSpecSync()).toBe(true);
    writeSpecSync(false);
    expect(readSpecSync()).toBe(false);
  });
});
