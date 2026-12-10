// ============================================================
// 原始全量表清洗决策暂存比对纯工具（2026-12-10）：
// 用户逐条确认差异（采用标准名、确认为全新产品、国家/平台映射、跳过行、规则项）时
// 仅本地暂存、不反复触发大文件重新解析；本工具计算当前暂存态相对上次已解析快照的
// 待生效变更项数，供顶部/实体卡「统一生效并重新清洗（N 项）」提示条与撤销使用。
// ============================================================
import type { RawCleanDecisions } from '../../data/adminApi';

/** 深拷贝清洗决策快照（不含易变缓存键 cacheKey），用于记录已生效基线与撤销暂存 */
export function cloneRawDecisions(d: RawCleanDecisions): RawCleanDecisions {
  return {
    ...(d.updateMode !== undefined ? { updateMode: d.updateMode } : {}),
    ...(d.weekBasis !== undefined ? { weekBasis: d.weekBasis } : {}),
    ...(d.duplicatePolicy !== undefined ? { duplicatePolicy: d.duplicatePolicy } : {}),
    ...(d.autoFixVariants !== undefined ? { autoFixVariants: Boolean(d.autoFixVariants) } : {}),
    ...(d.autoDeclareNew !== undefined ? { autoDeclareNew: Boolean(d.autoDeclareNew) } : {}),
    ...(d.allowPartialReplace !== undefined ? { allowPartialReplace: Boolean(d.allowPartialReplace) } : {}),
    ...(d.uploadKey ? { uploadKey: d.uploadKey } : {}),
    ...(d.modelMap ? { modelMap: Object.fromEntries(Object.entries(d.modelMap).map(([k, v]) => [k, { ...v }])) } : {}),
    ...(d.specMap ? { specMap: Object.fromEntries(Object.entries(d.specMap).map(([k, v]) => [k, { ...v }])) } : {}),
    ...(d.seriesMap ? { seriesMap: { ...d.seriesMap } } : {}),
    ...(d.confirmedNewProducts ? { confirmedNewProducts: [...d.confirmedNewProducts] } : {}),
    ...(d.countryMap ? { countryMap: Object.fromEntries(Object.entries(d.countryMap).map(([k, v]) => [k, { ...v }])) } : {}),
    ...(d.newCountries ? { newCountries: Object.fromEntries(Object.entries(d.newCountries).map(([k, v]) => [k, { ...v }])) } : {}),
    ...(d.confirmedNewPlatforms ? { confirmedNewPlatforms: [...d.confirmedNewPlatforms] } : {}),
    ...(d.skipLines ? { skipLines: [...d.skipLines] } : {}),
  };
}

function stableJson(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const rec = v as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(rec[k])}`).join(',')}}`;
}

function diffRecordEntries(
  cur: Record<string, unknown> | undefined,
  base: Record<string, unknown> | undefined,
): number {
  const c = cur ?? {};
  const b = base ?? {};
  const keys = new Set([...Object.keys(c), ...Object.keys(b)]);
  let n = 0;
  for (const k of keys) {
    if (stableJson(c[k]) !== stableJson(b[k])) n += 1;
  }
  return n;
}

function diffSetItems<T extends string | number>(
  cur: readonly T[] | undefined,
  base: readonly T[] | undefined,
): number {
  const c = new Set(cur ?? []);
  const b = new Set(base ?? []);
  let n = 0;
  for (const x of c) if (!b.has(x)) n += 1;
  for (const x of b) if (!c.has(x)) n += 1;
  return n;
}

/** 统计当前本地暂存决策相对上次预览基线（applied）的未生效变更条数。 */
export function countPendingDecisionChanges(
  current: RawCleanDecisions,
  applied: RawCleanDecisions | null,
): number {
  if (!applied) return 0;
  let total = 0;

  // 实体映射类：避免把「点一次确认为全新产品（同时写 confirmedNewProducts + seriesMap）」重复计两次，按实体键合并计数
  const productKeys = new Set<string>([
    ...Object.keys(current.modelMap ?? {}),
    ...Object.keys(applied.modelMap ?? {}),
    ...(current.confirmedNewProducts ?? []),
    ...(applied.confirmedNewProducts ?? []),
    ...Object.keys(current.seriesMap ?? {}),
    ...Object.keys(applied.seriesMap ?? {}),
  ]);
  const curConfSet = new Set(current.confirmedNewProducts ?? []);
  const appConfSet = new Set(applied.confirmedNewProducts ?? []);
  for (const k of productKeys) {
    const curTuple = [current.modelMap?.[k] ?? null, curConfSet.has(k), current.seriesMap?.[k] ?? ''];
    const appTuple = [applied.modelMap?.[k] ?? null, appConfSet.has(k), applied.seriesMap?.[k] ?? ''];
    if (stableJson(curTuple) !== stableJson(appTuple)) total += 1;
  }

  const countryKeys = new Set<string>([
    ...Object.keys(current.countryMap ?? {}),
    ...Object.keys(applied.countryMap ?? {}),
    ...Object.keys(current.newCountries ?? {}),
    ...Object.keys(applied.newCountries ?? {}),
  ]);
  for (const k of countryKeys) {
    const curTuple = [current.countryMap?.[k] ?? null, current.newCountries?.[k] ?? null];
    const appTuple = [applied.countryMap?.[k] ?? null, applied.newCountries?.[k] ?? null];
    if (stableJson(curTuple) !== stableJson(appTuple)) total += 1;
  }

  total += diffRecordEntries(current.specMap, applied.specMap);
  total += diffSetItems(current.confirmedNewPlatforms, applied.confirmedNewPlatforms);
  total += diffSetItems(current.skipLines, applied.skipLines);

  if ((current.updateMode ?? 'incremental') !== (applied.updateMode ?? 'incremental')) total += 1;
  if ((current.weekBasis ?? 'crawl') !== (applied.weekBasis ?? 'crawl')) total += 1;
  if ((current.duplicatePolicy ?? 'last') !== (applied.duplicatePolicy ?? 'last')) total += 1;
  if (Boolean(current.autoFixVariants) !== Boolean(applied.autoFixVariants)) total += 1;
  if (Boolean(current.autoDeclareNew) !== Boolean(applied.autoDeclareNew)) total += 1;

  return total;
}
