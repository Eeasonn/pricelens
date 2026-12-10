// ============================================================
// 模板（产品对组合）存储与纯计算 —— 「选择产品」浮窗与模板编辑浮窗共用。
// 持久化 = localStorage LPL3.ui.mainCombos（第一百三十轮起显式保存：
// 不再随浮窗收起自动记录；单模板 = 一个产品对，多对 = 模板组，上限 8 淘汰最旧）。
// 读写在 try 内兜底。2026-12-04 审计修复 D-28：补「模板变更通知」——写入后通知订阅方
// 重读（模板行经 useSyncExternalStore 订阅，见文末）；模块加载时不触碰 window / localStorage。
// ============================================================
import type { MainProduct, PickerMode, ProductSelection } from '../../state/filtersTypes';
import { LPL } from '../../state/lplKeys';
import type { DimProduct } from '../../dataModel/types';
import { newCardId, remapMainsForScope, selKey } from '../../state/mainSelection';
import { modelNameOf } from '../ProductCascader/tree';
import { groupDisplayName } from './groupSplit';

export interface StoredCombo {
  label: string;
  cards: MainProduct[];
  /** 所属产业（第一百五十四轮：模板跟着产业走，各产业模板互相不可见）；
   *  旧数据无此字段 = 归手机产业（历史主战场） */
  industry?: string;
  /** 保存来源选品模式（2026-12-10 策略 1）：缺省 = 'group'（对标组）；'free' = 自由选品 */
  pickerMode?: PickerMode;
}

/** 旧数据（无 industry 字段）的归属产业 */
export const LEGACY_COMBO_INDUSTRY = 'phone';

const comboIndustryOf = (c: StoredCombo): string => c.industry ?? LEGACY_COMBO_INDUSTRY;

/** 当前产业的模板（第一百五十四轮：模板跟着产业走） */
export function readCombosOf(industry: string): StoredCombo[] {
  return readCombos().filter((c) => comboIndustryOf(c) === industry);
}

/** 写回当前产业模板（其余产业的条目原样保留） */
export function writeCombosOf(industry: string, list: StoredCombo[]): void {
  const rest = readCombos().filter((c) => comboIndustryOf(c) !== industry);
  writeCombos([...rest, ...list.map((c) => ({ ...c, industry }))]);
}

function isChannelTypes(v: unknown): boolean {
  return v === undefined || (Array.isArray(v) && v.every((t) => t === '1P' || t === '3P' || t === '独立站'));
}

function isPlatformOk(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v !== 'object') return false;
  const p = v as { platforms?: unknown; shopIds?: unknown; seller?: unknown; types?: unknown };
  return Array.isArray(p.platforms)
    && p.platforms.every((x) => typeof x === 'string')
    && Array.isArray(p.shopIds)
    && p.shopIds.every((x) => typeof x === 'string')
    && (p.seller === undefined || p.seller === null || typeof p.seller === 'string')
    && isChannelTypes(p.types);
}

function isSelection(v: unknown): v is ProductSelection {
  return typeof v === 'object' && v !== null
    && typeof (v as ProductSelection).modelId === 'string'
    && typeof (v as ProductSelection).romram === 'string'
    && Array.isArray((v as ProductSelection).skuIds)
    && (v as ProductSelection).skuIds.every((s) => typeof s === 'string')
    && isPlatformOk((v as ProductSelection).platform);
}

function isStoredCard(v: unknown): v is MainProduct {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as MainProduct;
  const sourcesOk = c.compareSources === undefined
    || (typeof c.compareSources === 'object' && c.compareSources !== null && !Array.isArray(c.compareSources)
      && Object.values(c.compareSources).every((s) => s === 'manual' || s === 'tier'));
  const excludedOk = c.excluded === undefined
    || (Array.isArray(c.excluded) && c.excluded.every((x) => typeof x === 'string'));
  const labelOk = c.label === undefined || typeof c.label === 'string';
  const autoOk = c.auto === undefined || typeof c.auto === 'boolean';
  return typeof c.id === 'string'
    && labelOk
    && (c.main === null || isSelection(c.main))
    && Array.isArray(c.compares)
    && c.compares.every(isSelection)
    && autoOk
    && sourcesOk
    && excludedOk;
}

export function readCombos(): StoredCombo[] {
  try {
    const raw = localStorage.getItem(LPL.uiMainCombos);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (c): c is StoredCombo =>
        typeof c === 'object' && c !== null && typeof (c as StoredCombo).label === 'string'
        && Array.isArray((c as StoredCombo).cards) && (c as StoredCombo).cards.length > 0
        && (c as StoredCombo).cards.every(isStoredCard),
    );
  } catch {
    return [];
  }
}

/** 模板持久化（写入失败静默忽略，仅内存生效）；写入后通知订阅方（模板行随即刷新） */
export function writeCombos(combos: StoredCombo[]): void {
  try {
    const raw = JSON.stringify(combos);
    localStorage.setItem(LPL.uiMainCombos, raw);
    cachedRaw = raw;
    cacheByIndustry.clear();
  } catch {
    /* 存储不可用忽略 */
  }
  emitCombosChange();
}

/** 模板数上限：存满后再存新的 = 替换最旧的（保存前在弹窗里提示，
 *  2026-12-04 审计修复 D-29；2026-12-07 扩充至 16 个并配模板栏折叠态）。 */
export const TEMPLATE_CAP = 16;

/** 主品集合签名（去重口径：只看主品，不看对比区/颜色） */
export function comboSignature(cards: MainProduct[]): string {
  return cards.map((c) => (c.main ? selKey(c.main) : `~${c.compares.map(selKey).join('+')}`)).join('|');
}

/** 完整内容签名（主品 + 对比区 + 颜色）：恢复是否会覆盖当前已选的判定依据
 *  （comboSignature 只看主品集合，是模板列表去重口径，不够严） */
export function contentSignature(cards: MainProduct[]): string {
  const sel = (s: ProductSelection): string => `${selKey(s)}#${[...s.skuIds].sort().join(',')}`;
  return cards.map((c) => `${c.main ? sel(c.main) : '~'}:${c.compares.map(sel).join('+')}`).join('|');
}

/** 模板默认名 = 产品组名（优先自定义组名）；同组名多组「X · N 组」，多组「A、B」/「A 等 N 款」 */
export function defaultTemplateName(cards: MainProduct[]): string {
  const names = [...new Set(cards.map((c) => groupDisplayName(c)))];
  if (names.length === 1) return cards.length === 1 ? names[0] : `${names[0]} · ${cards.length} 组`;
  if (names.length === 2) return names.join('、');
  return `${names[0]} 等 ${names.length} 款`;
}

/** 「＋ 加入当前选择」增量计划（逐模板卡，纯函数；第一百三十一轮第二次修订）：
 *  ①模板卡主品不在当前选择 → 整卡追加（内容含对比区/auto 原样带入，新 id）；
 *  ②模板卡主品已在当前选择 → 只把缺失的对比合并进现有卡（selKey 去重、与目标
 *    卡主品同组的跳过）；确有新增对比的卡由调用方经 setCardCompares 落地——
 *    2026-11-27 起该动作不再关闭自动匹配，新增对比登记为手动补充、与矩阵产出并存
 *    （同型号同配置已在对比区的不重复加）。同一张现有卡被多个模板对命中时合并累计。
 *  2026-11-27：卡数与对比条数均不设上限（原 MAINS_CAP / 卡配额封顶与 overflow
 *    计数随「取消 8 线 / 8 卡」退役——模板里的产品一律放得下）。 */
export function planAppend(
  mains: MainProduct[],
  combo: StoredCombo,
): {
  fresh: MainProduct[];
  merges: { cardId: string; compares: ProductSelection[] }[];
} {
  const fresh: MainProduct[] = [];
  const freshKeys = new Set<string>();
  const mergeMap = new Map<string, { adds: ProductSelection[]; have: Set<string> }>();
  for (const t of combo.cards) {
    if (!t.main) continue;
    const k = selKey(t.main);
    const existing = mains.find((x) => x.main != null && selKey(x.main) === k);
    if (!existing) {
      if (!freshKeys.has(k)) {
        freshKeys.add(k);
        fresh.push({ ...t, id: newCardId() });
      }
      continue;
    }
    let entry = mergeMap.get(existing.id);
    if (!entry) {
      entry = { adds: [], have: new Set([k, ...existing.compares.map(selKey)]) };
      mergeMap.set(existing.id, entry);
    }
    for (const cmp of t.compares) {
      const ck = selKey(cmp);
      if (entry.have.has(ck)) continue;
      entry.have.add(ck);
      entry.adds.push(cmp);
    }
  }
  return {
    fresh,
    // 只产出确有新增对比的合并项（零新增的卡不进计划 → tooltip 如实）
    merges: [...mergeMap.entries()].flatMap(([cardId, m]) => (m.adds.length ? [{ cardId, compares: m.adds }] : [])),
  };
}

// ---------------- 模板变更通知（2026-12-04 审计修复 D-28） ----------------
// 模板行此前是本地 state、只在换产业时重读：同一屏点「存为模板」成功后模板行里没有新 chip，
// 要关掉浮窗重开或切一次产业才出现。这里做一个最小的外部 store：writeCombos 之后通知订阅方
// 重读；别的标签页改了同一个键（storage 事件）也通知。订阅方 = TemplateRow（useSyncExternalStore）。

const listeners = new Set<() => void>();
const emitCombosChange = (): void => listeners.forEach((l) => l());

/** 订阅模板变更；返回退订函数（useSyncExternalStore 的 subscribe） */
export function subscribeCombos(listener: () => void): () => void {
  listeners.add(listener);
  // localStorage.clear() 触发的 storage 事件 key 为 null：一律当作「可能变了」
  const onStorage = (e: StorageEvent): void => {
    if (e.key == null || e.key === LPL.uiMainCombos) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

let cachedRaw: string | null | undefined;
const cacheByIndustry = new Map<string, StoredCombo[]>();

/** 2026-12-10 方案 C（产业共享模板 + 按当前国可用度排序与过滤）：
 *  计算一套模板在目标国家 × 产业下的可用产品数与适配后的卡片（缺席型号剔除，同型号漂移规格自动适配）。 */
export function comboCountryAvailability(
  combo: StoredCombo,
  countryCode: string,
  industry: DimProduct['industry'],
): { total: number; available: number; remappedCards: MainProduct[] } {
  const totalKeys = new Set<string>();
  for (const c of combo.cards) {
    if (c.main) totalKeys.add(selKey(c.main));
    for (const cmp of c.compares) totalKeys.add(selKey(cmp));
  }
  const remappedCards = remapMainsForScope(combo.cards, countryCode, industry) ?? [];
  const availKeys = new Set<string>();
  for (const c of remappedCards) {
    if (c.main) availKeys.add(selKey(c.main));
    for (const cmp of c.compares) availKeys.add(selKey(cmp));
  }
  return { total: totalKeys.size, available: availKeys.size, remappedCards };
}

/** 模板行的快照读取（useSyncExternalStore 的 getSnapshot）：存储里的原始串没变就返回同一个数组
 *  引用——快照引用稳定是 useSyncExternalStore 的契约；存储被本页写过的，writeCombos 已同步缓存。 */
export function readCombosSnapshot(industry: string): StoredCombo[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(LPL.uiMainCombos);
  } catch {
    /* 存储不可用：按空处理 */
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cacheByIndustry.clear();
  }
  let list = cacheByIndustry.get(industry);
  if (!list) {
    list = readCombosOf(industry);
    cacheByIndustry.set(industry, list);
  }
  return list;
}
