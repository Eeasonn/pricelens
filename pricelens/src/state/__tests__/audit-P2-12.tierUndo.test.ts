// ============================================================
// 2026-11-29 审计修复 P2-12：按档位「应用本组」后切产业再点「撤销」，把旧产业的卡写进新产业。
// 撤销快照是面板组件态、不随口径失效；setMains 不做口径合法化 → 筛选条显示「平板」、图上是手机。
// 契约：快照记录应用时的国家与产业；撤销把口径 + 卡一起还原；口径变了撤销条不再适用。
// ============================================================
import { describe, expect, it } from 'vitest';
import { tierUndoMatchesScope, tierUndoPatchOf, tierUndoSnapshotOf } from '../tierUndo';
import type { MainProduct } from '../filtersTypes';

const phoneCard: MainProduct = { id: 'c-phone', main: { modelId: 'own-huawei-pura-90s-pro-max', romram: '12+256 GB', skuIds: ['s1'] }, compares: [], auto: true };

describe('P2-12 · 按档位撤销快照', () => {
  it('撤销补丁把国家 + 产业 + 卡一起还原（不只写卡）', () => {
    const snap = tierUndoSnapshotOf('RU', 'phone', [phoneCard]);
    expect(tierUndoPatchOf(snap)).toEqual({ countryCode: 'RU', industry: 'phone', mains: [phoneCard] });
  });

  it('切了产业之后：撤销补丁仍是原口径（手机），不会把手机卡留在平板口径下', () => {
    const snap = tierUndoSnapshotOf('RU', 'phone', [phoneCard]);
    const patch = tierUndoPatchOf(snap);       // 用户此时在 平板
    expect(patch.industry).toBe('phone');
    expect(patch.mains[0]?.main?.modelId).toBe('own-huawei-pura-90s-pro-max');
    // 口径已变：快照不再属于当前口径
    expect(tierUndoMatchesScope(snap, 'RU', 'tablet')).toBe(false);
    expect(tierUndoMatchesScope(snap, 'RU', 'phone')).toBe(true);
    expect(tierUndoMatchesScope(snap, 'DE', 'phone')).toBe(false);
  });
});
