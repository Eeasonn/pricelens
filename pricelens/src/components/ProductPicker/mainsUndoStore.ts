// 选品撤销的状态（叶子模块：只依赖 react 与类型，测试 setup 可安全引入清空函数）
// 2026-12-04 审计修复 D-19：
//  · 8 秒有效期在这里起算（此前计时器写在撤销条的 effect 里——撤销条只在列表态挂载，进编辑态 /
//    关浮窗即卸载清掉计时器，条目却永远留在本模块，之后回到列表态照样「复活」、⌘Z 照样回滚）；
//  · 条目记下「本次写入刚落地时的选品签名」与「当时的国家 / 产业」：撤销前比对，期间被别的入口
//    （市场地图等不经本模块登记的 setMains）改过选品、或口径已变，条目作废、不拿旧快照覆盖。
import { useSyncExternalStore } from 'react';
import type { Industry } from '../../dataModel/types';
import type { MainProduct } from '../../state/filtersTypes';

export const UNDO_TTL_MS = 8000;

/** 记录时的口径：国家 / 产业变了，旧口径的选品不写回 */
export interface UndoScope {
  countryCode: string;
  industry: Industry;
}

interface UndoEntry {
  id: number;
  label: string;
  previous: MainProduct[];
  /** 本次写入刚落地时的选品签名（mainsSignatureOf）：撤销前与当前选品比对 */
  after: string;
  scope: UndoScope;
}

let current: UndoEntry | null = null;
let seq = 0;
let ttlTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
const emit = (): void => listeners.forEach((l) => l());

/** 稳定序列化（对象键排序、与引用和键序无关）：选品是纯数据，签名相同 = 逐项相同 */
function stableOf(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableOf).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableOf(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? String(value);
}

/** 选品签名（主品 / 对比区 / 颜色 / 取价口径 / 来源登记 / 排除清单 / 自动匹配开关，全量） */
export function mainsSignatureOf(mains: readonly MainProduct[]): string {
  return stableOf(mains);
}

/** 记下一次选品写入（写入前调用）：previous = 写入前的选品；next = 即将写入的选品。
 *  8 秒有效期从此刻起算，不依赖撤销条是否挂载。 */
export function recordMainsChange(label: string, previous: MainProduct[], next: MainProduct[], scope: UndoScope): void {
  if (ttlTimer != null) clearTimeout(ttlTimer);
  current = { id: ++seq, label, previous, after: mainsSignatureOf(next), scope: { ...scope } };
  ttlTimer = setTimeout(() => {
    ttlTimer = null;
    current = null;
    emit();
  }, UNDO_TTL_MS);
  emit();
}

export function clearMainsUndo(): void {
  if (ttlTimer != null) {
    clearTimeout(ttlTimer);
    ttlTimer = null;
  }
  if (!current) return;
  current = null;
  emit();
}

/** 条目是否仍有效：口径没变、且当前选品仍是本次写入刚落地时的样子（没被别处改过） */
export function isMainsUndoValid(entry: UndoEntry, mains: readonly MainProduct[], scope: UndoScope): boolean {
  return (
    entry.scope.countryCode === scope.countryCode
    && entry.scope.industry === scope.industry
    && entry.after === mainsSignatureOf(mains)
  );
}

/** 撤销：条目仍有效 → 清掉条目并返回写入前的选品（由调用方写回）；已失效 → 清掉条目、返回 null，
 *  不拿旧快照覆盖别处刚做的改动。 */
export function undoMains(mains: readonly MainProduct[], scope: UndoScope): MainProduct[] | null {
  const entry = current;
  clearMainsUndo();
  if (!entry || !isMainsUndoValid(entry, mains, scope)) return null;
  return entry.previous;
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useMainsUndoEntry(): UndoEntry | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}

export function getMainsUndo(): UndoEntry | null {
  return current;
}

// ---------------- 看板顶部的直拆撤回提示条（2026-12-11：工作区「按我司对标拆为 K 组」一步出图后的撤回） ----------------

export interface DashboardSplitNotice {
  id: number;
  label: string;
  previous: MainProduct[];
  after: string;
  scope: UndoScope;
}

let splitNotice: DashboardSplitNotice | null = null;
let splitSeq = 0;
const splitListeners = new Set<() => void>();
const emitSplit = (): void => splitListeners.forEach((l) => l());

export function recordDashboardSplitNotice(
  label: string,
  previous: MainProduct[],
  next: MainProduct[],
  scope: UndoScope,
): void {
  splitNotice = {
    id: ++splitSeq,
    label,
    previous,
    after: mainsSignatureOf(next),
    scope: { ...scope },
  };
  emitSplit();
}

export function clearDashboardSplitNotice(): void {
  if (!splitNotice) return;
  splitNotice = null;
  emitSplit();
}

export function isDashboardSplitNoticeValid(
  notice: DashboardSplitNotice,
  mains: readonly MainProduct[],
  scope: UndoScope,
): boolean {
  return (
    notice.scope.countryCode === scope.countryCode
    && notice.scope.industry === scope.industry
    && notice.after === mainsSignatureOf(mains)
  );
}

export function undoDashboardSplitNotice(mains: readonly MainProduct[], scope: UndoScope): MainProduct[] | null {
  const notice = splitNotice;
  clearDashboardSplitNotice();
  if (!notice || !isDashboardSplitNoticeValid(notice, mains, scope)) return null;
  return notice.previous;
}

function subscribeSplit(l: () => void): () => void {
  splitListeners.add(l);
  return () => splitListeners.delete(l);
}

export function useDashboardSplitNotice(): DashboardSplitNotice | null {
  return useSyncExternalStore(subscribeSplit, () => splitNotice, () => null);
}
