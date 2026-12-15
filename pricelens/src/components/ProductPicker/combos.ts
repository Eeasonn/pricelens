// ============================================================
// 模板（产品对组合）存储与纯计算 —— 「选择产品」浮窗与模板原地编辑（M2）共用。
// 持久化 = localStorage LPL3.ui.mainCombos：
// · 2026-12-12 T4 + E1 + M2 升级：模板按「本国（仅当前国家）/ 公共（本产业全国家共享）」两层分存；
// · 每层独立上限 TEMPLATE_SCOPE_CAP = 10（存满严格阻断，不静默淘汰最旧模板）；
// · 同一层级内模板名唯一（不同国家本国模板可同名，本国与公共也可同名）；
// · 支持 M2 原地编辑（改名 / 调整本国⇄公共层级 / 直接复用产品组卡片编辑内容）；
// · 历史无 scope 字段的存量模板默认归入「公共」（保留跨国共享兼容）。
// ============================================================
import type { MainProduct, PickerMode, ProductSelection } from '../../state/filtersTypes';
import { LPL } from '../../state/lplKeys';
import type { DimProduct, PlatformQuery } from '../../dataModel/types';
import { newCardId, remapMainsForScope, selKey } from '../../state/mainSelection';
import { groupDisplayName } from './groupSplit';

export type ComboScope = 'country' | 'public';

export interface StoredCombo {
  /** 唯一稳定 ID（新保存与编辑写回自动赋予，旧数据缺省时按签名兜底） */
  id?: string;
  label: string;
  cards: MainProduct[];
  /** 所属产业（模板跟着产业走，各产业模板互相不可见）；旧数据无此字段 = 归手机产业 */
  industry?: string;
  /** 模板层级：'country' = 本国专属；'public' = 产业公共（历史无此字段默认 'public'） */
  scope?: ComboScope;
  /** scope === 'country' 时的归属国家编码（如 'SA' / 'RU'） */
  countryCode?: string;
  /** 保存来源选品模式：缺省 = 'group'（对标组）；'free' = 自由选品 */
  pickerMode?: PickerMode;
}

/** 旧数据（无 industry 字段）的归属产业 */
export const LEGACY_COMBO_INDUSTRY = 'phone';

/** 单层级（本国 / 公共各自独立）模板上限：最多 10 个，存满阻断，不静默淘汰 */
export const TEMPLATE_SCOPE_CAP = 10;

/** 兼容导出：每层级上限（与 TEMPLATE_SCOPE_CAP 同值） */
export const TEMPLATE_CAP = TEMPLATE_SCOPE_CAP;

const comboIndustryOf = (c: StoredCombo): string => c.industry ?? LEGACY_COMBO_INDUSTRY;

/** 归属层级：显式 'country' 且带有非空 countryCode 归本国，其余（含历史旧数据）归公共 */
export function comboScopeOf(c: StoredCombo): ComboScope {
  return c.scope === 'country' && typeof c.countryCode === 'string' && c.countryCode.trim() !== ''
    ? 'country'
    : 'public';
}

export function newComboId(): string {
  return `tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** 稳定身份键（优先 id，旧数据回退「层级 + 国家 + 名称 + 完整内容签名」） */
export function comboIdentity(c: StoredCombo): string {
  if (c.id) return c.id;
  const sc = comboScopeOf(c);
  return `${sc}:${sc === 'country' ? (c.countryCode ?? '') : ''}:${c.label}#${contentSignature(c.cards)}`;
}

/** 当前产业的全部模板（含本国与公共） */
export function readCombosOf(industry: string): StoredCombo[] {
  return readCombos().filter((c) => comboIndustryOf(c) === industry);
}

/** 当前产业 × 当前国家的两层模板分桶 */
export function readScopedCombos(
  industry: string,
  countryCode: string,
): { country: StoredCombo[]; public: StoredCombo[] } {
  const all = readCombosOf(industry);
  const country: StoredCombo[] = [];
  const pub: StoredCombo[] = [];
  for (const c of all) {
    if (comboScopeOf(c) === 'country') {
      if (c.countryCode === countryCode) country.push(c);
    } else {
      pub.push(c);
    }
  }
  return { country, public: pub };
}

/** 指定层级的模板列表 */
export function readCombosByScope(
  industry: string,
  scope: ComboScope,
  countryCode?: string,
): StoredCombo[] {
  const all = readCombosOf(industry);
  if (scope === 'country') {
    return all.filter((c) => comboScopeOf(c) === 'country' && c.countryCode === countryCode);
  }
  return all.filter((c) => comboScopeOf(c) === 'public');
}

/** 指定层级当前已存模板数 */
export function scopeCountOf(
  industry: string,
  scope: ComboScope,
  countryCode?: string,
): number {
  return readCombosByScope(industry, scope, countryCode).length;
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

export function parseStoredList(raw: string | null): StoredCombo[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(
      (c): c is StoredCombo => {
        if (typeof c !== 'object' || c === null) return false;
        const item = c as StoredCombo;
        const scopeOk = item.scope === undefined || item.scope === 'country' || item.scope === 'public';
        const countryOk = item.countryCode === undefined || typeof item.countryCode === 'string';
        const idOk = item.id === undefined || typeof item.id === 'string';
        return typeof item.label === 'string'
          && scopeOk
          && countryOk
          && idOk
          && Array.isArray(item.cards) && item.cards.length > 0
          && item.cards.every(isStoredCard);
      },
    );
    const seenScopeLabels = new Set<string>();
    const deduped: StoredCombo[] = [];
    for (const item of valid) {
      const ind = comboIndustryOf(item);
      const sc = comboScopeOf(item);
      const scopeKey = `${ind}:${sc}:${sc === 'country' ? (item.countryCode?.trim() ?? '') : ''}`;
      const key = `${scopeKey}::${item.label.trim()}`;
      if (seenScopeLabels.has(key)) continue;
      seenScopeLabels.add(key);
      deduped.push(item);
    }
    return deduped;
  } catch {
    return [];
  }
}

export function readCombos(): StoredCombo[] {
  try {
    return parseStoredList(localStorage.getItem(LPL.uiMainCombos));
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

/** 在列表里定位目标模板（依次按引用、id、层级+国家+名称+内容签名） */
export function locateCombo(list: readonly StoredCombo[], target: StoredCombo): number {
  const byRef = list.findIndex((c) => c === target);
  if (byRef >= 0) return byRef;
  if (target.id) {
    const byId = list.findIndex((c) => c.id === target.id);
    if (byId >= 0) return byId;
  }
  const targetScope = comboScopeOf(target);
  const targetCountry = targetScope === 'country' ? target.countryCode : undefined;
  const sig = contentSignature(target.cards);
  return list.findIndex(
    (c) =>
      c.label === target.label
      && comboScopeOf(c) === targetScope
      && (targetScope === 'public' || c.countryCode === targetCountry)
      && contentSignature(c.cards) === sig,
  );
}

const sameBucket = (c: StoredCombo, scope: ComboScope, countryCode: string): boolean => {
  const sc = comboScopeOf(c);
  if (sc !== scope) return false;
  return scope === 'public' || c.countryCode === countryCode;
};

const cloneCards = (cards: readonly MainProduct[]): MainProduct[] =>
  cards.map((c) => ({
    ...c,
    main: c.main ? { ...c.main, skuIds: [...c.main.skuIds] } : null,
    compares: c.compares.map((x) => ({ ...x, skuIds: [...x.skuIds] })),
    ...(c.compareSources ? { compareSources: { ...c.compareSources } } : {}),
    ...(c.excluded ? { excluded: [...c.excluded] } : {}),
  }));

export type SaveScopedComboResult =
  | { ok: true; updated: boolean; combo: StoredCombo }
  | { ok: false; reason: 'empty' | 'duplicate' | 'cap_reached'; message: string };

/** 保存新模板或原地更新已有模板（严格校验同层级 10 个上限与同层级唯一命名） */
export function saveScopedCombo(params: {
  industry: string;
  countryCode: string;
  scope: ComboScope;
  label: string;
  cards: MainProduct[];
  editingTarget?: StoredCombo;
}): SaveScopedComboResult {
  const name = params.label.trim();
  if (!name || params.cards.length === 0) {
    return { ok: false, reason: 'empty', message: '请输入模板名称并至少保留 1 个产品组' };
  }
  const scopeLabel = params.scope === 'country' ? '本国' : '公共';
  const all = readCombosOf(params.industry);

  if (params.editingTarget) {
    const origIdx = locateCombo(all, params.editingTarget);
    const targetPeers = all.filter((c, i) => i !== origIdx && sameBucket(c, params.scope, params.countryCode));
    if (targetPeers.some((c) => c.label.trim() === name)) {
      return { ok: false, reason: 'duplicate', message: `${scopeLabel}已有同名模板「${name}」，请换个名称` };
    }
    if (targetPeers.length >= TEMPLATE_SCOPE_CAP) {
      return {
        ok: false,
        reason: 'cap_reached',
        message: `${scopeLabel}模板已满（${TEMPLATE_SCOPE_CAP}/${TEMPLATE_SCOPE_CAP}），请先删除旧模板或改存另一层级`,
      };
    }
    const existing = origIdx >= 0 ? all[origIdx] : params.editingTarget;
    const entry: StoredCombo = {
      id: existing.id ?? newComboId(),
      label: name,
      industry: params.industry,
      scope: params.scope,
      ...(params.scope === 'country' ? { countryCode: params.countryCode } : {}),
      cards: cloneCards(params.cards),
    };
    const next = origIdx >= 0 ? all.map((c, i) => (i === origIdx ? entry : c)) : [entry, ...all];
    writeCombosOf(params.industry, next);
    return { ok: true, updated: true, combo: entry };
  }

  // 新建保存：仅当同层级存在完全同名（trim 后一致）的模板时原地覆盖；新名称一律新增模板（遵守 10 个上限）
  const sameNameIdx = all.findIndex(
    (c) => sameBucket(c, params.scope, params.countryCode) && c.label.trim() === name,
  );
  const bucketPeers = all.filter((c, i) => i !== sameNameIdx && sameBucket(c, params.scope, params.countryCode));
  if (sameNameIdx < 0 && bucketPeers.length >= TEMPLATE_SCOPE_CAP) {
    return {
      ok: false,
      reason: 'cap_reached',
      message: `${scopeLabel}模板已满（${TEMPLATE_SCOPE_CAP}/${TEMPLATE_SCOPE_CAP}），请先删除旧模板或切换另一层级保存`,
    };
  }
  const entry: StoredCombo = {
    id: sameNameIdx >= 0 ? (all[sameNameIdx].id ?? newComboId()) : newComboId(),
    label: name,
    industry: params.industry,
    scope: params.scope,
    ...(params.scope === 'country' ? { countryCode: params.countryCode } : {}),
    cards: cloneCards(params.cards),
  };
  const next = sameNameIdx >= 0 ? all.map((c, i) => (i === sameNameIdx ? entry : c)) : [entry, ...all];
  writeCombosOf(params.industry, next);
  return { ok: true, updated: sameNameIdx >= 0, combo: entry };
}

/** 删除单条模板 */
export function removeScopedCombo(industry: string, target: StoredCombo): boolean {
  const all = readCombosOf(industry);
  const idx = locateCombo(all, target);
  if (idx < 0) return false;
  writeCombosOf(industry, all.filter((_, i) => i !== idx));
  return true;
}

/** 一键清空指定层级（本国或公共）下的全部模板，返回被移除的模板列表 */
export function clearScopedCombos(
  industry: string,
  scope: ComboScope,
  countryCode?: string,
): StoredCombo[] {
  const cc = countryCode ?? '';
  const all = readCombosOf(industry);
  const removed = all.filter((c) => sameBucket(c, scope, cc));
  if (removed.length === 0) return [];
  writeCombosOf(
    industry,
    all.filter((c) => !sameBucket(c, scope, cc)),
  );
  return removed;
}

/** 模板产品组结构签名（含主品 selKey + 排序后对比品 selKey 集合 + 自定义组名，避免同主品不同竞品的模板撞签名） */
export function comboSignature(cards: MainProduct[]): string {
  return cards
    .map((c) => {
      const mainPart = c.main ? selKey(c.main) : '~';
      const compPart = [...c.compares.map(selKey)].sort().join('+');
      const labelPart = c.label?.trim() ?? '';
      return `${mainPart}:${compPart}#${labelPart}`;
    })
    .join('|');
}

/** 完整内容签名（主品 + 对比区 + 颜色）：恢复是否会覆盖当前已选的判定依据 */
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

/** 「＋ 加入当前选择」增量计划（逐模板卡，纯函数） */
export function planAppend(
  mains: MainProduct[],
  combo: StoredCombo | readonly MainProduct[],
): {
  fresh: MainProduct[];
  merges: { cardId: string; compares: ProductSelection[] }[];
} {
  const sourceCards: readonly MainProduct[] = 'cards' in combo ? combo.cards : combo;
  const emptyCompSig = (comps: readonly ProductSelection[]): string => `~${comps.map(selKey).join('+')}`;
  const existingEmptySigs = new Set(
    mains
      .filter((x) => x.main == null && x.compares.length > 0)
      .map((x) => emptyCompSig(x.compares)),
  );
  const fresh: MainProduct[] = [];
  const freshKeys = new Set<string>();
  const mergeMap = new Map<string, { adds: ProductSelection[]; have: Set<string> }>();
  for (const t of sourceCards) {
    if (!t.main) {
      if (t.compares.length > 0) {
        const sig = emptyCompSig(t.compares);
        if (!existingEmptySigs.has(sig) && !freshKeys.has(sig)) {
          freshKeys.add(sig);
          fresh.push({ ...t, id: newCardId(), compares: [...t.compares] });
        }
      }
      continue;
    }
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
    merges: [...mergeMap.entries()].flatMap(([cardId, m]) => (m.adds.length ? [{ cardId, compares: m.adds }] : [])),
  };
}

// ---------------- 模板变更通知 ----------------

const listeners = new Set<() => void>();
const emitCombosChange = (): void => listeners.forEach((l) => l());

/** 订阅模板变更；返回退订函数（useSyncExternalStore 的 subscribe） */
export function subscribeCombos(listener: () => void): () => void {
  listeners.add(listener);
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

/** 计算一套模板在目标国家 × 产业下的可用产品数与适配后的卡片（缺席型号剔除，同型号漂移规格自动适配） */
export function comboCountryAvailability(
  combo: StoredCombo,
  countryCode: string,
  industry: DimProduct['industry'],
  platform?: PlatformQuery | null,
): { total: number; available: number; remappedCards: MainProduct[] } {
  const totalKeys = new Set<string>();
  for (const c of combo.cards) {
    if (c.main) totalKeys.add(selKey(c.main));
    for (const cmp of c.compares) totalKeys.add(selKey(cmp));
  }
  const remappedCards = remapMainsForScope(combo.cards, countryCode, industry, platform) ?? [];
  const availKeys = new Set<string>();
  for (const c of remappedCards) {
    if (c.main) availKeys.add(selKey(c.main));
    for (const cmp of c.compares) availKeys.add(selKey(cmp));
  }
  return { total: totalKeys.size, available: availKeys.size, remappedCards };
}

/** 模板行的快照读取（useSyncExternalStore 的 getSnapshot） */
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
