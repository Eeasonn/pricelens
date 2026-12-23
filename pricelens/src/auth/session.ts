// ============================================================
// 登录会话（2026-12-01 B0 重写）：前端内置的固定账号（priceagent@agent.com）退役。
// 两种模式，入口统一：
//  · 服务器模式（/api/ping 回 mode:'server'，即 isServiceMode()）：登录调 POST /api/auth/login，
//    会话以服务端 HttpOnly Cookie 为准；前端只缓存 {user, role} 用于首帧渲染。启动 / 切回前台 /
//    每 5 分钟调 GET /api/auth/me 复核，401 → 清缓存回登录页；退出调 /api/auth/logout。
//    前端不存密码、不比对密码。
//  · 静态模式（GitHub Pages，无 /api）：账号表在 staticAccounts.ts（只有 salt + sha256 摘要），
//    界面级门禁，不是安全边界；静态版一律只读。会话 24 小时到期。
// 键：localStorage `LPL3.auth.session`（浏览器级，多页签共享）。
// ============================================================
import { useEffect, useState } from 'react';
import { fetchWithTimeout, isAbortError, isServiceMode } from '../data/serviceMode';
import { sha256Hex } from './sha256';
import { STATIC_ACCOUNTS } from './staticAccounts';

// 同一 GitHub Pages 站点可以承载多个项目，不复用本地预览版的身份。
const pages = import.meta.env.VITE_PAGES_RUNTIME === '1';
export const AUTH_SESSION_KEY = pages ? 'LPL3.auth.pages.view' : 'LPL3.auth.session';

/** 静态模式会话时长：24 小时 */
export const AUTH_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/** 服务器模式会话时长：与服务端 Cookie 一致（server/auth.py 的 SESSION_TTL = 12 小时）。
 *  2026-12-04 审计 E-37：此前前端本地也按 24 小时算，Cookie 12 小时到期后最长 5 分钟里
 *  界面仍像已登录、操作才报 401。 */
export const AUTH_SERVER_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** 服务器模式会话复核间隔：5 分钟 */
export const AUTH_RECHECK_MS = 5 * 60 * 1000;

/** 会话变化广播（登录 / 退出 / 复核失败）：LoginGate 与页头据此重渲染 */
export const AUTH_CHANGED_EVENT = 'lpl3-auth-changed';

export type AuthRole = 'admin' | 'operator' | 'viewer';
export type AuthMode = 'server' | 'static';
export type AuthClearReason = 'session_expired' | 'logout';

let lastClearReason: AuthClearReason | null = null;

/** 读取并消费最近一次清除会话的原因（例如 401 触发回登录页时给出过期提示） */
export function consumeAuthClearReason(): AuthClearReason | null {
  const r = lastClearReason;
  lastClearReason = null;
  return r;
}

export type GuestTier = 'normal' | 'pro';

export interface AuthSession {
  user: string;
  role: AuthRole;
  mode: AuthMode;
  signedInAt: number;
  expiresAt: number;
  mustChangePassword?: boolean;
  guest?: boolean;
  guestTier?: GuestTier;
}

const isRole = (v: unknown): v is AuthRole => v === 'admin' || v === 'operator' || v === 'viewer';
const isGuestTier = (v: unknown): v is GuestTier => v === 'normal' || v === 'pro';

function isSession(v: unknown): v is AuthSession {
  if (v == null || typeof v !== 'object') return false;
  const s = v as Partial<AuthSession>;
  return (
    typeof s.user === 'string' && !!s.user && isRole(s.role) && (s.mode === 'server' || s.mode === 'static') &&
    typeof s.signedInAt === 'number' && Number.isFinite(s.signedInAt) &&
    typeof s.expiresAt === 'number' && Number.isFinite(s.expiresAt) &&
    (s.mustChangePassword === undefined || typeof s.mustChangePassword === 'boolean') &&
    (s.guest === undefined || typeof s.guest === 'boolean') &&
    (s.guestTier === undefined || isGuestTier(s.guestTier))
  );
}

/** 免密入口沿用原选品默认值，保留旧会话字段兼容性。 */
export function isNormalGuestSession(session?: AuthSession | null): boolean {
  return Boolean(session?.guest && (session.guestTier ?? 'normal') === 'normal');
}

/** 会话在 now 时刻是否仍有效（未到期；到期 − 登录 ≤ 24h——手改存储延长无效） */
export function isSessionLive(session: AuthSession | null, now: number): boolean {
  if (!session) return false;
  return session.expiresAt - session.signedInAt <= AUTH_SESSION_TTL_MS && now < session.expiresAt;
}

const ADMIN_ONLY_QUERY_KEYS = [
  's',
  'tab',
  'cc',
  'industry',
  'ind',
  'brand',
  'model',
  'config',
  'cfg1',
  'platform',
  'week',
  'row',
  'openCandidates',
  'merge',
  'weekFrom',
  'weekTo',
  'preview',
] as const;

/** 清理管理台、运营台专属地址。处理浏览器后退时沿用当前事件，避免重复派发。 */
export function stripAdminUrlParamsForViewer({ notify = true }: { notify?: boolean } = {}): void {
  if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') return;
  try {
    const url = new URL(window.location.href);
    const q = url.searchParams;
    let changed = false;
    if (q.get('p') === 'config' || q.get('p') === 'ops') {
      q.delete('p');
      changed = true;
    }
    for (const k of ADMIN_ONLY_QUERY_KEYS) {
      if (q.has(k)) {
        q.delete(k);
        changed = true;
      }
    }
    const view = q.get('view');
    if (view === 'judge' || view === 'raw' || view === 'table') {
      q.delete('view');
      changed = true;
    }
    const sub = q.get('sub');
    if (sub != null && sub !== 'platforms') {
      q.delete('sub');
      changed = true;
    }
    if (changed) {
      const search = q.toString();
      const next = `${url.pathname}${search ? `?${search}` : ''}${url.hash}`;
      window.history.replaceState(window.history.state, '', next);
      if (notify) window.dispatchEvent(new PopStateEvent('popstate'));
    }
  } catch {
    /* ignore malformed location in test harnesses */
  }
}

let memorySession: AuthSession | null = null;
let watchdogTimer: number | null = null;
let watchdogVisBound = false;
let inFlightRecheck: Promise<boolean> | null = null;

function readStored(): AuthSession | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(AUTH_SESSION_KEY);
    if (raw == null) return null;
    const parsed: unknown = JSON.parse(raw);
    return isSession(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function broadcast(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));
}

function hasAuthenticatedNonGuestServerSession(): boolean {
  if (!isServiceMode()) return false;
  const s = readStored() ?? memorySession;
  return isSessionLive(s, Date.now()) && s?.mode === 'server' && !s?.guest;
}

const onWatchdogVisibilityChange = (): void => {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible' && hasAuthenticatedNonGuestServerSession()) {
    void recheckServerSession();
  }
};

function stopServerSessionWatchdog(): void {
  if (watchdogTimer != null && typeof window !== 'undefined') {
    window.clearInterval(watchdogTimer);
  }
  watchdogTimer = null;
  if (watchdogVisBound && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onWatchdogVisibilityChange);
  }
  watchdogVisBound = false;
}

function syncServerSessionWatchdog(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (!hasAuthenticatedNonGuestServerSession()) {
    stopServerSessionWatchdog();
    return;
  }
  if (!watchdogVisBound) {
    document.addEventListener('visibilitychange', onWatchdogVisibilityChange);
    watchdogVisBound = true;
  }
  if (watchdogTimer == null) {
    watchdogTimer = window.setInterval(() => {
      if (!hasAuthenticatedNonGuestServerSession()) {
        stopServerSessionWatchdog();
        return;
      }
      void recheckServerSession();
    }, AUTH_RECHECK_MS);
  }
}

if (typeof window !== 'undefined') {
  // 跨标签页登录 / 退出 / 账号切换：经原生 storage 事件同步本页内存会话，不误伤单页测试对 localStorage 的无事件置换
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key === null || e.key === AUTH_SESSION_KEY) {
      memorySession = readStored();
      syncServerSessionWatchdog();
      broadcast();
    }
  });
  syncServerSessionWatchdog();
}

/** 当前会话（存储优先，其次内存副本）；无 / 坏数据 = null */
export function readAuthSession(): AuthSession | null {
  return readStored() ?? memorySession;
}

/** 当前有效会话（到期 = null） */
export function currentSession(now: number = Date.now()): AuthSession | null {
  const s = readAuthSession();
  if (!s || !isSessionLive(s, now)) return null;
  if (pages) {
    if (s.mode !== 'static' || s.mustChangePassword || s.signedInAt > now) return null;
    if (s.guest) return s.role === 'viewer' && s.guestTier === 'normal' ? s : null;
    if (s.role === 'viewer' || !STATIC_ACCOUNTS.some(a => a.username === s.user && a.role === s.role)) return null;
  }
  return s;
}

export function isSignedIn(now: number = Date.now()): boolean {
  return currentSession(now) != null;
}

/** 写会话（登录成功后由 login() 调；测试 setup 也直接调它造登录态） */
export function startAuthSession(
  now: number = Date.now(),
  who: {
    user: string;
    role: AuthRole;
    mode?: AuthMode;
    mustChangePassword?: boolean;
    guest?: boolean;
    guestTier?: GuestTier;
  } = { user: 'admin', role: 'admin' },
): AuthSession {
  const mode = who.mode ?? (isServiceMode() ? 'server' : 'static');
  const guestTier: GuestTier | undefined = who.guest === true ? (who.guestTier === 'pro' ? 'pro' : 'normal') : undefined;
  const session: AuthSession = {
    user: who.user,
    role: who.role,
    mode,
    signedInAt: now,
    expiresAt: now + (mode === 'server' ? AUTH_SERVER_SESSION_TTL_MS : AUTH_SESSION_TTL_MS),
    ...(who.mustChangePassword === true ? { mustChangePassword: true } : {}),
    ...(who.guest === true ? { guest: true, guestTier } : {}),
  };
  lastClearReason = null;
  memorySession = session;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
  } catch {
    /* 存储不可用：仅内存会话 */
  }
  syncServerSessionWatchdog();
  broadcast();
  return session;
}

/** 清本地会话缓存（不调服务器；退出用 logout()） */
export function clearAuthSession(reason?: AuthClearReason): void {
  lastClearReason = reason ?? null;
  memorySession = null;
  stopServerSessionWatchdog();
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(AUTH_SESSION_KEY);
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(AUTH_SESSION_KEY);
  } catch {
    /* 存储不可用：内存副本已清 */
  }
  broadcast();
}

/** 静态模式凭据校验：账号去首尾空白；密码原样参与散列 */
export function verifyStaticCredentials(username: string, password: string): { user: string; role: AuthRole } | null {
  const name = username.trim();
  const acct = STATIC_ACCOUNTS.find((a) => a.username === name);
  if (!acct) return null;
  return sha256Hex(acct.salt + password) === acct.hash ? { user: acct.username, role: acct.role } : null;
}

export type LoginResult = { ok: true; session: AuthSession } | { ok: false; error: string };

const WRONG = '账号或密码错误';

/** 登录态请求的超时（2026-12-04 审计修复 E-34）：登录 / 改密 / 会话复核 / 退出此前都没有超时，
 *  服务器半死（连得上但不回包）时登录按钮一直转。 */
const AUTH_TIMEOUT_MS = 15_000;
const TIMEOUT_TEXT = '服务器响应超时，请稍后重试';
const authFetch = (url: string, init: RequestInit = {}, ms: number = AUTH_TIMEOUT_MS): Promise<Response> =>
  fetchWithTimeout(url, ms, { credentials: 'same-origin', ...init });

/** 登录：服务器模式走 /api/auth/login；静态模式走内置摘要表 */
export async function login(username: string, password: string): Promise<LoginResult> {
  if (isServiceMode()) {
    try {
      const res = await authFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      if (res.status === 401) return { ok: false, error: WRONG };
      if (res.status === 403) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        return { ok: false, error: b.error ?? '账号已停用' };
      }
      if (res.status === 429) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        return { ok: false, error: b.error ?? '登录尝试过于频繁，请稍后再试' };
      }
      if (!res.ok) return { ok: false, error: `登录失败（服务器返回 ${res.status}）` };
      const info = (await res.json()) as { user?: unknown; role?: unknown };
      if (typeof info.user !== 'string' || !isRole(info.role)) return { ok: false, error: '登录失败（服务器响应无效）' };
      if (info.role === 'viewer') stripAdminUrlParamsForViewer();
      return {
        ok: true,
        session: startAuthSession(Date.now(), {
          user: info.user,
          role: info.role,
          mode: 'server',
        }),
      };
    } catch (e) {
      return { ok: false, error: isAbortError(e) ? TIMEOUT_TEXT : '无法连接服务器，请稍后重试' };
    }
  }
  const hit = verifyStaticCredentials(username, password);
  if (!hit) return { ok: false, error: WRONG };
  if (pages && hit.role === 'viewer') return { ok: false, error: '此账号仅可查看普通看板，请使用管理员或数据维护账号' };
  if (hit.role === 'viewer') stripAdminUrlParamsForViewer();
  return { ok: true, session: startAuthSession(Date.now(), { ...hit, mode: 'static' }) };
}

/** 免密进入只读看板。保留 tier 字段兼容既有服务端与旧会话。 */
export async function loginAsGuest(tier: GuestTier = 'normal'): Promise<LoginResult> {
  const requestedTier: GuestTier = tier === 'pro' ? 'pro' : 'normal';
  const fallbackUser = requestedTier === 'pro' ? '访客 Pro' : '访客';
  if (isServiceMode()) {
    try {
      const res = await authFetch('/api/auth/guest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier: requestedTier }),
      });
      if (res.status === 403) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        return { ok: false, error: b.error ?? '当前模式不支持访客访问，请使用管理员账号登录' };
      }
      if (!res.ok) return { ok: false, error: `访客进入失败（服务器返回 ${res.status}）` };
      const info = (await res.json()) as { user?: unknown; role?: unknown; guest?: unknown; guestTier?: unknown };
      if (typeof info.user !== 'string' || info.role !== 'viewer') return { ok: false, error: '访客进入失败（服务器响应无效）' };
      const resolvedTier: GuestTier = isGuestTier(info.guestTier) ? info.guestTier : requestedTier;
      stripAdminUrlParamsForViewer();
      return {
        ok: true,
        session: startAuthSession(Date.now(), {
          user: info.user,
          role: info.role,
          mode: 'server',
          guest: true,
          guestTier: resolvedTier,
        }),
      };
    } catch (e) {
      return { ok: false, error: isAbortError(e) ? TIMEOUT_TEXT : '无法连接服务器，请稍后重试' };
    }
  }
  stripAdminUrlParamsForViewer();
  return {
    ok: true,
    session: startAuthSession(Date.now(), {
      user: fallbackUser,
      role: 'viewer',
      mode: 'static',
      guest: true,
      guestTier: requestedTier,
    }),
  };
}

/** 退出：服务器模式先作废服务端会话，再清本地缓存 */
export async function logout(): Promise<void> {
  if (pages) {
    // 原位切回普通看板，避免先清空会话导致看板被卸载、筛选重置。
    await loginAsGuest();
    return;
  }
  if (isServiceMode()) {
    try {
      await authFetch('/api/auth/logout', { method: 'POST' }, 5_000);
    } catch {
      /* 服务器不可达：本地照样退出 */
    }
  }
  clearAuthSession('logout');
}

/** 服务器模式会话复核：GET /api/auth/me；401 / 403 → 清缓存（回登录页）。
 *  网络失败不登出（服务器重启中 / 暂时不可达时不把人踢出去，下一拍再核）。
 *  返回 false = 已判定失效。静态模式恒 true。 */
export async function recheckServerSession(): Promise<boolean> {
  if (!isServiceMode()) return true;
  const s = readAuthSession();
  if (!s) return false;
  if (inFlightRecheck) return inFlightRecheck;
  const task = (async (): Promise<boolean> => {
    try {
      const res = await authFetch('/api/auth/me', {}, 10_000);
      if (res.status === 401 || res.status === 403) {
        clearAuthSession('session_expired');
        return false;
      }
      if (res.ok) {
        const info = (await res.json()) as { user?: unknown; role?: unknown; guest?: unknown; guestTier?: unknown };
        const nextGuest = info.guest === true;
        const nextGuestTier: GuestTier | undefined = nextGuest ? (info.guestTier === 'pro' ? 'pro' : 'normal') : undefined;
        const curGuestTier: GuestTier | undefined = s.guest ? (s.guestTier === 'pro' ? 'pro' : 'normal') : undefined;
        if (
          typeof info.user === 'string'
          && isRole(info.role)
          && (
            info.user !== s.user
            || info.role !== s.role
            || nextGuest !== Boolean(s.guest)
            || nextGuestTier !== curGuestTier
            || s.mustChangePassword
          )
        ) {
          startAuthSession(Date.now(), {
            user: info.user,
            role: info.role,
            mode: 'server',
            ...(nextGuest ? { guest: true, guestTier: nextGuestTier } : {}),
          });
        }
      }
    } catch {
      /* 暂不可达：保持 */
    }
    return true;
  })().finally(() => {
    if (inFlightRecheck === task) inFlightRecheck = null;
  });
  inFlightRecheck = task;
  return task;
}

/** 当前登录账号修改自己的密码（服务器模式） */
export async function changeOwnPassword(oldPassword: string, newPassword: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isServiceMode()) return { ok: false, error: '静态只读版不支持在线改密' };
  try {
    const res = await authFetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPassword, newPassword }),
    });
    if (res.ok) {
      const cur = readAuthSession();
      if (cur && cur.mustChangePassword) {
        const next: AuthSession = { ...cur };
        delete next.mustChangePassword;
        memorySession = next;
        try {
          if (typeof localStorage !== 'undefined') localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(next));
        } catch {
          /* 存储不可用：仅内存会话 */
        }
        broadcast();
      }
      return { ok: true };
    }
    if (res.status === 401) {
      clearAuthSession('session_expired');
      return { ok: false, error: '登录状态已失效，请重新登录' };
    }
    const b = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: b.error ?? `修改失败（${res.status}）` };
  } catch (e) {
    return { ok: false, error: isAbortError(e) ? TIMEOUT_TEXT : '无法连接服务器' };
  }
}

function sameAuthSession(a: AuthSession | null, b: AuthSession | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.user === b.user
    && a.role === b.role
    && a.mode === b.mode
    && a.signedInAt === b.signedInAt
    && a.expiresAt === b.expiresAt
    && Boolean(a.mustChangePassword) === Boolean(b.mustChangePassword)
    && Boolean(a.guest) === Boolean(b.guest)
    && (a.guest ? (a.guestTier ?? 'normal') : undefined) === (b.guest ? (b.guestTier ?? 'normal') : undefined)
  );
}

/** 响应式读取当前会话（登录 / 退出 / 复核后重渲染） */
export function useAuthSession(): AuthSession | null {
  const [s, setS] = useState<AuthSession | null>(() => currentSession());
  useEffect(() => {
    syncServerSessionWatchdog();
    const refresh = (e?: Event): void => {
      if (typeof StorageEvent !== 'undefined' && e instanceof StorageEvent && e.key !== null && e.key !== AUTH_SESSION_KEY) {
        return;
      }
      syncServerSessionWatchdog();
      const next = currentSession();
      setS((prev) => (sameAuthSession(prev, next) ? prev : next));
    };
    window.addEventListener(AUTH_CHANGED_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(AUTH_CHANGED_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  return s;
}

export function useIsNormalGuest(): boolean {
  const s = useAuthSession();
  return isNormalGuestSession(s);
}
