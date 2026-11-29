// ============================================================
// 按档位「应用」后的撤销快照（2026-11-29 审计修复 P2-12）。
// 撤销快照原先是面板组件态里的 MainProduct[]，不随口径失效：按档位「应用本组」→ 在同一
// 面板把产业切到别的产业 → 点撤销条 → actions.setMains(旧卡) 把旧产业的卡写进新产业
//（setMains 不做口径合法化；resolveGroup 不校验产业，手机照样被画出来）——筛选条显示
// 「平板」、图上是手机；分列按档位、同档推荐里它归「暂无现价」。
// 快照补记应用时的国家与产业：撤销 = 回到应用前的完整口径。
// ============================================================
import type { Industry } from '../dataModel/types';
import type { MainProduct } from './filtersTypes';

export interface TierUndoSnapshot {
  countryCode: string;
  industry: Industry;
  mains: MainProduct[];
}

/** 记下应用前的口径（国家 + 产业 + 卡） */
export function tierUndoSnapshotOf(countryCode: string, industry: Industry, mains: MainProduct[]): TierUndoSnapshot {
  return { countryCode, industry, mains };
}

/** 快照是否仍属于当前口径：国家或产业变了就不再适用（调用方据此清掉撤销条） */
export function tierUndoMatchesScope(snapshot: TierUndoSnapshot, countryCode: string, industry: Industry): boolean {
  return snapshot.countryCode === countryCode && snapshot.industry === industry;
}

/** 撤销要写回的筛选补丁：口径 + 卡一起还原（经 actions.set 落地，走口径合法化） */
export function tierUndoPatchOf(snapshot: TierUndoSnapshot): Pick<import('./filtersTypes').FiltersState, 'countryCode' | 'industry' | 'mains'> {
  return { countryCode: snapshot.countryCode, industry: snapshot.industry, mains: snapshot.mains };
}
