// ============================================================
// 登录门 · 会话（2026-11-28 Eason）：固定账号密码 +「浏览器不关，24 小时免登录」。
// - 会话 = localStorage（浏览器级）里的登录时刻，24 小时内有效；到期需重新登录——页面开着时
//   切回前台 / 定时复查同样会落回登录页（见 LoginGate）。
//   2026-11-29 审计修复 P2-33：原存 sessionStorage（页签级）——真机上第一个页签登录后新开
//   页签又是登录页，关掉页签但浏览器不关再打开也要重登，与拍板和界面文案「浏览器未关闭时，
//   登录后 24 小时内无需重新登录」不符（多开页签对比多国是分析人员的常规用法）。浏览器
//   关闭无法可靠探测，浏览器级会话的实际效果是「24 小时内重开浏览器也免登录」，比原承诺
//   略宽松——这是界面级门禁，可接受。
// - 凭据是前端内置的固定值（Eason 指定）：这是界面级门禁，不是安全边界——静态产物与
//   /api 数据接口本身不鉴权。需要真实鉴权时在服务端加会话校验，本模块是唯一判定源。
// - 存储不可用（隐私模式 / 受限环境）时会话只留在内存，页面刷新即需重登；内存副本与
//   role.ts 的「存储不可用时仅当次会话内兜底」同一约定。
// - 键登记在此（LPL3.* 前缀）：lplKeys.ts 是 localStorage 冻结登记表，会话键不进那张表。
// ============================================================

/** localStorage 键（浏览器级；原 sessionStorage，见文件头 P2-33 说明） */
export const AUTH_SESSION_KEY = 'LPL3.auth.session';

/** 免登录时长：登录后 24 小时 */
export const AUTH_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/** 固定账号（Eason 2026-11-28 指定）；邮箱本地部分按大小写不敏感处理 */
const ACCOUNT = 'priceagent@agent.com';
/** 固定密码（原样比较，不去空白、区分大小写） */
const PASSWORD = 'priceagent';

export interface AuthSession {
  /** 登录时刻（epoch ms） */
  signedInAt: number;
  /** 到期时刻（epoch ms）= 登录时刻 + 24 小时 */
  expiresAt: number;
}

function isSession(v: unknown): v is AuthSession {
  if (v == null || typeof v !== 'object') return false;
  const s = v as Partial<AuthSession>;
  return typeof s.signedInAt === 'number' && Number.isFinite(s.signedInAt) && typeof s.expiresAt === 'number' && Number.isFinite(s.expiresAt);
}

/** 会话在 now 时刻是否仍有效（未到期；到期时刻不得晚于 登录时刻 + 24 小时——手改存储延长无效） */
export function isSessionLive(session: AuthSession | null, now: number): boolean {
  if (!session) return false;
  return session.expiresAt - session.signedInAt <= AUTH_SESSION_TTL_MS && now < session.expiresAt;
}

/** 凭据校验：账号去首尾空白、大小写不敏感；密码原样比较 */
export function verifyCredentials(account: string, password: string): boolean {
  return account.trim().toLowerCase() === ACCOUNT && password === PASSWORD;
}

let memorySession: AuthSession | null = null;

function readStoredSession(): AuthSession | null {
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

/** 当前会话（存储优先，其次内存副本）；无 / 坏数据 = null */
export function readAuthSession(): AuthSession | null {
  return readStoredSession() ?? memorySession;
}

/** 是否已登录（会话存在且未到期） */
export function isSignedIn(now: number = Date.now()): boolean {
  return isSessionLive(readAuthSession(), now);
}

/** 登录成功：写会话（登录时刻 + 24 小时到期），同时留内存副本 */
export function startAuthSession(now: number = Date.now()): AuthSession {
  const session: AuthSession = { signedInAt: now, expiresAt: now + AUTH_SESSION_TTL_MS };
  memorySession = session;
  try {
    // 老版本把会话写在 sessionStorage（页签级）：顺手清掉，避免两处并存语义混乱
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(AUTH_SESSION_KEY);
    } catch {
      /* sessionStorage 不可用：忽略 */
    }
    if (typeof localStorage !== 'undefined') localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
  } catch {
    /* 存储不可用：仅内存会话 */
  }
  return session;
}

/** 退出登录：清存储与内存副本 */
export function clearAuthSession(): void {
  memorySession = null;
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(AUTH_SESSION_KEY);
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(AUTH_SESSION_KEY);
  } catch {
    /* 存储不可用：内存副本已清 */
  }
}
