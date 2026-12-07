// ============================================================
// 同组规格同步引擎与开关状态（2026-12-07）：
// 1. 严格四层匹配优先级（改某款产品规格时，同步同产品组其余产品）：
//    T0: RAM + ROM 完全一致（双双含 RAM 时 RAM、ROM 均相等；均无 RAM 时 ROM 相等）
//    T1: ROM 完全一致（优先同有无 RAM，再按 RAM 距离最近）
//    T2: RAM 完全一致（ROM 距离最近）
//    T3: 都不一致则找总容差距离最近；多个并列最近时，ROM 更近者严格胜出
// 2. 非容量型号（穿戴 mm）：按数值最近优先。
// 3. 「同步同组规格」持久化开关（GroupCardList ConfigChip 与主图 Category1QuickSwitch 共用）。
// ============================================================
import { useSyncExternalStore } from 'react';
import { compareRomram, referencePriceOf, type RomramNode } from '../components/ProductCascader/tree';
import { remapSelection, selKey, withGroupSelections } from './mainSelection';
import type { MainProduct, ProductSelection } from './filtersTypes';

const SPEC_SYNC_KEY = 'lpl.picker.specSync';
const SPEC_SYNC_EVENT = 'lpl:spec-sync-changed';

export type ParsedSpec =
  | { kind: 'cap'; ram: number; rom: number; hasRam: boolean }
  | { kind: 'mm'; mm: number };

/** 解析规格串容量或表径：
 *  `12+256GB` / `Core Ultra 7 / 16+1TB` -> { kind: 'cap', ram: 16, rom: 1024, hasRam: true }
 *  `256GB` / `1TB` -> { kind: 'cap', ram: 0, rom: 256|1024, hasRam: false }
 *  `46mm` -> { kind: 'mm', mm: 46 } */
export function parseSpecCapacity(romram: string): ParsedSpec | null {
  if (!romram) return null;
  const combo = romram.match(/(\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)\s*(GB|TB)\b/i);
  if (combo) {
    const ram = Number(combo[1]);
    const rom = Number(combo[2]) * (combo[3].toUpperCase() === 'TB' ? 1024 : 1);
    return Number.isFinite(ram) && Number.isFinite(rom) ? { kind: 'cap', ram, rom, hasRam: true } : null;
  }
  const single = romram.match(/(\d+(?:\.\d+)?)\s*(GB|TB)\b/i);
  if (single) {
    const rom = Number(single[1]) * (single[2].toUpperCase() === 'TB' ? 1024 : 1);
    return Number.isFinite(rom) ? { kind: 'cap', ram: 0, rom, hasRam: false } : null;
  }
  const mmMatch = romram.match(/(\d+(?:\.\d+)?)\s*mm\b/i);
  if (mmMatch) {
    const mm = Number(mmMatch[1]);
    return Number.isFinite(mm) ? { kind: 'mm', mm } : null;
  }
  return null;
}

const normSpec = (s: string): string => s.replace(/\s+/g, '').toLowerCase();

interface CapScore {
  tier: 0 | 1 | 2 | 3;
  hasRamDiff: number;
  totalDist: number;
  romLog: number;
  romAbs: number;
  ramLog: number;
  ramAbs: number;
  exactText: number;
  romram: string;
}

function scoreCapCandidate(
  targetStr: string,
  target: Extract<ParsedSpec, { kind: 'cap' }>,
  candStr: string,
  cand: Extract<ParsedSpec, { kind: 'cap' }>,
): CapScore {
  const exactBoth = (target.hasRam && cand.hasRam && cand.ram === target.ram && cand.rom === target.rom)
    || (!target.hasRam && !cand.hasRam && cand.rom === target.rom);
  const exactRom = cand.rom === target.rom;
  const exactRam = target.hasRam && cand.hasRam && cand.ram === target.ram;
  const romLog = cand.rom > 0 && target.rom > 0 ? Math.abs(Math.log2(cand.rom / target.rom)) : 999;
  const ramLog = target.hasRam && cand.hasRam && cand.ram > 0 && target.ram > 0
    ? Math.abs(Math.log2(cand.ram / target.ram))
    : (!target.hasRam && !cand.hasRam ? 0 : 999);
  const romAbs = Math.abs(cand.rom - target.rom);
  const ramAbs = target.hasRam && cand.hasRam ? Math.abs(cand.ram - target.ram) : 999;
  const exactText = normSpec(candStr) === normSpec(targetStr) ? 0 : 1;

  if (exactBoth) {
    return { tier: 0, hasRamDiff: 0, totalDist: 0, romLog: 0, romAbs: 0, ramLog: 0, ramAbs: 0, exactText, romram: candStr };
  }
  if (exactRom) {
    const hasRamDiff = cand.hasRam === target.hasRam ? 0 : 1;
    return { tier: 1, hasRamDiff, totalDist: ramLog, romLog: 0, romAbs: 0, ramLog, ramAbs, exactText, romram: candStr };
  }
  if (exactRam) {
    return { tier: 2, hasRamDiff: 0, totalDist: romLog, romLog, romAbs, ramLog: 0, ramAbs: 0, exactText, romram: candStr };
  }
  const hasRamDiff = cand.hasRam === target.hasRam ? 0 : 1;
  const totalDist = romLog + (ramLog < 900 ? ramLog : 2);
  return { tier: 3, hasRamDiff, totalDist, romLog, romAbs, ramLog, ramAbs, exactText, romram: candStr };
}

const EPS = 1e-9;
const cmpFloat = (a: number, b: number): number => (Math.abs(a - b) <= EPS ? 0 : a < b ? -1 : 1);

function compareCapScore(a: CapScore, b: CapScore): number {
  if (a.tier !== b.tier) return a.tier - b.tier;
  if (a.tier === 0) return a.exactText - b.exactText || compareRomram(a.romram, b.romram);
  if (a.tier === 1) {
    return (a.hasRamDiff - b.hasRamDiff)
      || cmpFloat(a.ramAbs, b.ramAbs)
      || cmpFloat(a.ramLog, b.ramLog)
      || (a.exactText - b.exactText)
      || compareRomram(a.romram, b.romram);
  }
  if (a.tier === 2) {
    return cmpFloat(a.romLog, b.romLog)
      || cmpFloat(a.romAbs, b.romAbs)
      || (a.exactText - b.exactText)
      || compareRomram(a.romram, b.romram);
  }
  // Tier 3：总距最近；并列最近时 ROM 更近者严格胜出
  return cmpFloat(a.totalDist, b.totalDist)
    || cmpFloat(a.romLog, b.romLog)
    || cmpFloat(a.romAbs, b.romAbs)
    || cmpFloat(a.ramAbs, b.ramAbs)
    || (a.exactText - b.exactText)
    || compareRomram(a.romram, b.romram);
}

/** 按严格 4 层优先级从候选规格中选出最匹配 `targetRomram` 的项 */
export function pickBestMatchingRomram<T extends { romram: string }>(
  targetRomram: string,
  candidates: readonly T[],
): T | null {
  if (!candidates.length) return null;
  const targetNorm = normSpec(targetRomram);
  const parsedTarget = parseSpecCapacity(targetRomram);
  if (!parsedTarget) {
    return candidates.find((c) => normSpec(c.romram) === targetNorm) ?? null;
  }
  if (parsedTarget.kind === 'mm') {
    const mmCands = candidates
      .map((item) => ({ item, spec: parseSpecCapacity(item.romram) }))
      .filter((x): x is { item: T; spec: Extract<ParsedSpec, { kind: 'mm' }> } => x.spec?.kind === 'mm');
    if (!mmCands.length) return candidates.find((c) => normSpec(c.romram) === targetNorm) ?? null;
    mmCands.sort((a, b) => (
      cmpFloat(Math.abs(a.spec.mm - parsedTarget.mm), Math.abs(b.spec.mm - parsedTarget.mm))
      || (normSpec(a.item.romram) === targetNorm ? 0 : 1) - (normSpec(b.item.romram) === targetNorm ? 0 : 1)
      || compareRomram(a.item.romram, b.item.romram)
    ));
    return mmCands[0].item;
  }
  const capCands = candidates
    .map((item) => ({ item, spec: parseSpecCapacity(item.romram) }))
    .filter((x): x is { item: T; spec: Extract<ParsedSpec, { kind: 'cap' }> } => x.spec?.kind === 'cap');
  if (!capCands.length) return candidates.find((c) => normSpec(c.romram) === targetNorm) ?? null;
  capCands.sort((a, b) => compareCapScore(
    scoreCapCandidate(targetRomram, parsedTarget, a.item.romram, a.spec),
    scoreCapCandidate(targetRomram, parsedTarget, b.item.romram, b.spec),
  ));
  return capCands[0].item;
}

export interface SyncGroupResult {
  card: MainProduct;
  syncedCount: number;
  keyMap: Map<string, string>;
}

/** 修改组内某款产品规格时，按四层优先级同步同组其余产品到最匹配的规格 */
export function syncGroupSpecs(
  card: MainProduct,
  changed: ProductSelection,
  next: ProductSelection,
  nodesByModel: ReadonlyMap<string, readonly RomramNode[]>,
  currency: 'usd' | 'local',
  countryCode: string,
): SyncGroupResult {
  const keyMap = new Map<string, string>();
  const changedKey = selKey(changed);
  const nextWithPlatform: ProductSelection = next.platform === undefined && changed.platform !== undefined
    ? { ...next, platform: changed.platform }
    : next;
  keyMap.set(changedKey, selKey(nextWithPlatform));

  const rawList: ProductSelection[] = [card.main, ...card.compares]
    .filter((s): s is ProductSelection => s != null)
    .map((s) => (selKey(s) === changedKey ? nextWithPlatform : s));

  const keys = rawList.map(selKey);
  const updated = [...rawList];
  let syncedCount = 0;

  for (let i = 0; i < updated.length; i += 1) {
    const item = updated[i];
    if (selKey(item) === selKey(nextWithPlatform) && selKey(rawList[i]) === selKey(nextWithPlatform)) continue;
    const modelNodes = nodesByModel.get(item.modelId);
    if (!modelNodes || modelNodes.length <= 1) continue;
    const priced = modelNodes.filter((n) => referencePriceOf(n, currency) != null);
    const pool = priced.length ? priced : modelNodes;
    const best = pickBestMatchingRomram(nextWithPlatform.romram, pool);
    if (!best || normSpec(best.romram) === normSpec(item.romram)) continue;

    const oldNode = modelNodes.find((n) => normSpec(n.romram) === normSpec(item.romram));
    const remappedBase = remapSelection(item, oldNode, best);
    const remapped: ProductSelection = item.platform !== undefined ? { ...remappedBase, platform: item.platform } : remappedBase;
    const newKey = selKey(remapped);
    // 同模型多个配置共存时不把兄弟条目合并删掉
    const collision = keys.some((k, idx) => idx !== i && k === newKey);
    if (collision) continue;

    keyMap.set(selKey(item), newKey);
    keys[i] = newKey;
    updated[i] = remapped;
    syncedCount += 1;
  }

  return {
    card: withGroupSelections(card, updated, countryCode),
    syncedCount,
    keyMap,
  };
}

/** 按 `modelId` 归拢全部可用 `RomramNode` */
export function groupNodesByModel(nodes: Iterable<RomramNode>): Map<string, RomramNode[]> {
  const map = new Map<string, RomramNode[]>();
  for (const node of nodes) {
    const list = map.get(node.modelId) ?? [];
    list.push(node);
    map.set(node.modelId, list);
  }
  return map;
}

// ---------------- 持久化开关（默认关闭；选品浮窗与主图快捷切换共享） ----------------

const listeners = new Set<() => void>();
let memorySpecSync = false;

function usableStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.getItem !== 'function' || typeof localStorage.setItem !== 'function') {
      return null;
    }
    return localStorage;
  } catch {
    return null;
  }
}

export function readSpecSync(): boolean {
  const storage = usableStorage();
  if (storage) {
    try {
      return storage.getItem(SPEC_SYNC_KEY) === '1';
    } catch {
      /* fallback to memory */
    }
  }
  return memorySpecSync;
}

export function writeSpecSync(next: boolean): void {
  memorySpecSync = next;
  const storage = usableStorage();
  if (storage) {
    try {
      if (next) storage.setItem(SPEC_SYNC_KEY, '1');
      else storage.removeItem(SPEC_SYNC_KEY);
    } catch {
      /* ignore storage errors */
    }
  }
  for (const fn of listeners) fn();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SPEC_SYNC_EVENT, { detail: next }));
  }
}

export function subscribeSpecSync(fn: () => void): () => void {
  listeners.add(fn);
  const onStorage = (e: StorageEvent): void => {
    if (e.key === null || e.key === SPEC_SYNC_KEY) fn();
  };
  const onCustom = (): void => fn();
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
    window.addEventListener(SPEC_SYNC_EVENT, onCustom);
  }
  return () => {
    listeners.delete(fn);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(SPEC_SYNC_EVENT, onCustom);
    }
  };
}

export function useSpecSync(): [boolean, (next: boolean) => void] {
  const value = useSyncExternalStore(subscribeSpecSync, readSpecSync, () => false);
  return [value, writeSpecSync];
}
