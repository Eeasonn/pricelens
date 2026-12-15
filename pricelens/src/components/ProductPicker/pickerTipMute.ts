// ============================================================
// 选品工作区提示浮窗（自动带出竞品 / 按对标拆组）单次登录内「不再显示」记忆
// ------------------------------------------------------------
// · 绑定当前登录会话指纹（user | role/guestTier | signedInAt），
//   单次登录期间（含切国/切产业/重开选品窗/刷新页面）持续生效；
// · 退出重登或切换账号/标准版↔Pro 版产生新的 signedInAt 后自动失效，重新计为新一次登录。
// ============================================================
import { useSyncExternalStore } from 'react';
import * as authSession from '../../auth/session';

export type PickerTipKind = 'autoBench' | 'split';

const STORAGE_KEY = 'LPL3.picker.tipMuted';
const AUTH_EVENT_NAME: string = (() => {
  try {
    return authSession.AUTH_CHANGED_EVENT || 'lpl3-auth-changed';
  } catch {
    return 'lpl3-auth-changed';
  }
})();

interface StoredTipMute {
  sessionKey: string;
  autoBench?: boolean;
  split?: boolean;
}

const listeners = new Set<() => void>();
let memoryState: StoredTipMute | null = null;

function emit(): void {
  for (const fn of listeners) fn();
}

function currentLoginSessionKey(): string {
  let s: ReturnType<typeof authSession.currentSession> = null;
  try {
    s = typeof authSession.currentSession === 'function' ? authSession.currentSession() : null;
  } catch {
    s = null;
  }
  if (!s) return 'anon';
  const tierOrRole = s.guest ? `guest:${s.guestTier ?? 'normal'}` : s.role;
  return `${s.user}|${tierOrRole}|${s.signedInAt}`;
}

function readState(): StoredTipMute | null {
  const key = currentLoginSessionKey();
  try {
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredTipMute>;
        if (parsed && typeof parsed.sessionKey === 'string') {
          if (parsed.sessionKey === key) {
            return {
              sessionKey: parsed.sessionKey,
              autoBench: Boolean(parsed.autoBench),
              split: Boolean(parsed.split),
            };
          }
          // 已切换为新一次登录会话：清理旧登录态遗留记录
          sessionStorage.removeItem(STORAGE_KEY);
          memoryState = null;
          return null;
        }
      }
    }
  } catch {
    /* sessionStorage 不可用时回退内存态 */
  }
  if (memoryState && memoryState.sessionKey === key) return memoryState;
  return null;
}

function writeState(next: StoredTipMute | null): void {
  memoryState = next;
  try {
    if (typeof sessionStorage !== 'undefined') {
      if (next == null) sessionStorage.removeItem(STORAGE_KEY);
      else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    /* ignore quota / privacy errors */
  }
  emit();
}

if (typeof window !== 'undefined') {
  window.addEventListener(AUTH_EVENT_NAME, () => {
    const key = currentLoginSessionKey();
    if (memoryState && memoryState.sessionKey !== key) {
      memoryState = null;
    }
    try {
      if (typeof sessionStorage !== 'undefined') {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<StoredTipMute>;
          if (!parsed || parsed.sessionKey !== key) {
            sessionStorage.removeItem(STORAGE_KEY);
          }
        }
      }
    } catch {
      /* ignore */
    }
    emit();
  });
}

export function isPickerTipMuted(kind: PickerTipKind): boolean {
  const st = readState();
  return Boolean(st?.[kind]);
}

export function mutePickerTip(kind: PickerTipKind): void {
  const key = currentLoginSessionKey();
  const prev = readState();
  const next: StoredTipMute = {
    sessionKey: key,
    autoBench: prev?.autoBench ?? false,
    split: prev?.split ?? false,
    [kind]: true,
  };
  writeState(next);
}

export function resetPickerTipMutes(): void {
  writeState(null);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePickerTipMuted(kind: PickerTipKind): boolean {
  return useSyncExternalStore(
    subscribe,
    () => isPickerTipMuted(kind),
    () => false,
  );
}
