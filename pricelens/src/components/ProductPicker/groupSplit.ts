// ============================================================
// 产品组命名与按对标关系拆组（纯函数，2026-12-10）：
// · 前端彻底去「主产品」心智：组内产品全部平权，底层仍以 card.main 承接首位锚点
//   （优先取组内首款我司产品，全竞品组则取首款）确保图表/明细表/URL/模板 100% 兼容。
// · groupDisplayName：优先返回用户自定义组名（card.label），否则自动派生：
//   - 统一返回首款型号名（有我司优先首款我司，全竞品取首款），不再拼接「等 N 款」避免与款数标注重复。
// · splitCardByBenchmark：把大杂烩组按官方对标矩阵一键拆成多个独立产品组：
//   - 组内每款我司产品各建 1 组（带上组内属于其对标矩阵的竞品；共享竞品允许进多组）；
//   - 不属于组内任何我司产品对标矩阵的剩余竞品统一归入末尾「未分组」；
//   - 仅当拆完能产生 ≥ 2 个组时才返回拆分结果，否则返回 null（不显示拆组按钮）。
// ============================================================
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import type { PlatformQuery } from '../../dataModel/types';
import { groupsFromBenchmark } from '../../state/benchmark';
import { isHuaweiModel, newCardId, selKey } from '../../state/mainSelection';
import { modelNameWithoutBrand } from '../BrandMark';
import { brandOfModel, modelNameOf } from '../ProductCascader/tree';

/** 组内去重后的全部产品（按原序） */
export function groupItemsOf(card: Pick<MainProduct, 'main' | 'compares'>): ProductSelection[] {
  const seen = new Set<string>();
  const out: ProductSelection[] = [];
  for (const s of [card.main, ...card.compares]) {
    if (!s) continue;
    const k = selKey(s);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out;
}

/** 选品集合的默认锚点排序：若有我司产品，优先把首款我司排在首位（作为明细表默认价差基准）；
 *  全竞品集合则保持原序。返回 { main, compares }。 */
export function normalizeGroupAnchor(items: readonly ProductSelection[]): {
  main: ProductSelection | null;
  compares: ProductSelection[];
} {
  const seen = new Set<string>();
  const deduped: ProductSelection[] = [];
  for (const s of items) {
    const k = selKey(s);
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push({ ...s });
  }
  if (!deduped.length) return { main: null, compares: [] };
  const ownIdx = deduped.findIndex((s) => isHuaweiModel(s.modelId));
  if (ownIdx > 0) {
    const [ownFirst] = deduped.splice(ownIdx, 1);
    return { main: ownFirst, compares: deduped };
  }
  return { main: deduped[0], compares: deduped.slice(1) };
}

/** 产品组默认自动名称（忽略自定义 label）：一律取首款型号名（有我司优先首款我司），且不带品牌前缀、不再拼「等 N 款」 */
export function defaultGroupName(card: Pick<MainProduct, 'main' | 'compares'>): string {
  const items = groupItemsOf(card);
  if (!items.length) return '对比产品';
  const ownItems = items.filter((s) => isHuaweiModel(s.modelId));
  const pick = ownItems.length >= 1 ? ownItems[0] : items[0];
  return modelNameWithoutBrand(brandOfModel(pick.modelId), modelNameOf(pick.modelId));
}

/** 产品组展示名称：自定义名优先，否则走 defaultGroupName */
export function groupDisplayName(card: Pick<MainProduct, 'label' | 'main' | 'compares'>): string {
  const custom = card.label?.trim();
  if (custom) return custom;
  return defaultGroupName(card);
}

/** 按官方对标关系把一组产品拆成多个独立产品组。
 *  仅当拆完能产生 ≥ 2 个组时返回新卡片数组，否则返回 null（表示无需拆分）。 */
export function splitSelectionsByBenchmark(
  items: readonly ProductSelection[],
  countryCode: string,
  platform?: PlatformQuery | null,
  opts?: { crossCountryFallback?: boolean },
): MainProduct[] | null {
  const seen = new Set<string>();
  const deduped: ProductSelection[] = [];
  for (const s of items) {
    const k = selKey(s);
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(s);
  }
  if (deduped.length < 2) return null;
  const ownItems = deduped.filter((s) => isHuaweiModel(s.modelId));
  const compItems = deduped.filter((s) => !isHuaweiModel(s.modelId));
  if (ownItems.length === 0) return null;

  const matchedCompKeys = new Set<string>();
  const groups: MainProduct[] = [];

  // 2026-12-14 多配置按型号聚组：同一我司型号的多个配置归入同一个对标组，避免拆出重名组
  const ownByModel = new Map<string, ProductSelection[]>();
  for (const own of ownItems) {
    const bucket = ownByModel.get(own.modelId);
    if (bucket) bucket.push(own);
    else ownByModel.set(own.modelId, [own]);
  }

  for (const ownConfigs of ownByModel.values()) {
    const bench = groupsFromBenchmark(ownConfigs, countryCode, platform, {
      allowCrossCountryFallback: opts?.crossCountryFallback,
    });
    const benchKeys = new Set(bench.map(selKey));
    const benchModelIds = new Set(bench.map((b) => b.modelId));
    const matched = compItems.filter((c) => benchKeys.has(selKey(c)) || benchModelIds.has(c.modelId));
    for (const c of matched) matchedCompKeys.add(selKey(c));
    const [primaryOwn, ...extraOwnConfigs] = ownConfigs;
    groups.push({
      id: newCardId(),
      main: { ...primaryOwn },
      compares: [...extraOwnConfigs.map((o) => ({ ...o })), ...matched.map((c) => ({ ...c }))],
      auto: false,
    });
  }

  const unmatched = compItems.filter((c) => !matchedCompKeys.has(selKey(c)));
  if (unmatched.length > 0) {
    groups.push({
      id: newCardId(),
      label: '未分组',
      main: { ...unmatched[0] },
      compares: unmatched.slice(1).map((c) => ({ ...c })),
      auto: false,
    });
  }

  return groups.length >= 2 ? groups : null;
}

/** 按官方对标关系把单张卡片拆成多个产品组。
 *  仅当拆完能产生 ≥ 2 个组时返回新卡片数组，否则返回 null（表示无需拆分）。 */
export function splitCardByBenchmark(
  card: MainProduct,
  countryCode: string,
  platform?: PlatformQuery | null,
  opts?: { crossCountryFallback?: boolean },
): MainProduct[] | null {
  return splitSelectionsByBenchmark(groupItemsOf(card), countryCode, platform, opts);
}

/** 选品工作区「我司主品 ↔ 对应竞品」圆形编号映射（1, 2, 3…）：
 *  TierBoardView 与 ProductCascade 共用，消除重复循环与口径漂移。 */
export function computeGroupIndexInfo(
  orderedOwnModelIds: readonly string[],
  allDraftSels: readonly ProductSelection[],
  countryCode: string,
  platform?: PlatformQuery | null,
  opts?: { crossCountryFallback?: boolean },
): {
  ownIndexByModelId: Map<string, number>;
  ownLabelByIndex: Map<number, string>;
  compIndicesByModelId: Map<string, number[]>;
} {
  const ownIndexByModelId = new Map<string, number>();
  const ownLabelByIndex = new Map<number, string>();
  const compIndicesByModelId = new Map<string, number[]>();
  orderedOwnModelIds.forEach((mid, i) => {
    const idx = i + 1;
    ownIndexByModelId.set(mid, idx);
    ownLabelByIndex.set(idx, modelNameWithoutBrand(brandOfModel(mid), modelNameOf(mid)));
    const ownSels = allDraftSels.filter((s) => s.modelId === mid);
    const benches = groupsFromBenchmark(ownSels, countryCode, platform, {
      allowCrossCountryFallback: opts?.crossCountryFallback,
    });
    for (const b of benches) {
      const arr = compIndicesByModelId.get(b.modelId) ?? [];
      if (!arr.includes(idx)) {
        arr.push(idx);
        compIndicesByModelId.set(b.modelId, arr);
      }
    }
  });
  return { ownIndexByModelId, compIndicesByModelId, ownLabelByIndex };
}
