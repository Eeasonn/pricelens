// 选品撤销的状态（叶子模块：只依赖 react 与类型，测试 setup 可安全引入清空函数）
import { useSyncExternalStore } from 'react';
import type { MainProduct } from '../../state/filtersTypes';

export const UNDO_TTL_MS = 8000;

interface UndoEntry {
  id: number;
  label: string;
  previous: MainProduct[];
}

let current: UndoEntry | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const emit = (): void => listeners.forEach((l) => l());

/** 记下一次选品写入（写入前调用，previous = 写入前的 mains） */
export function recordMainsChange(label: string, previous: MainProduct[]): void {
  current = { id: ++seq, label, previous };
  emit();
}

export function clearMainsUndo(): void {
  if (!current) return;
  current = null;
  emit();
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
