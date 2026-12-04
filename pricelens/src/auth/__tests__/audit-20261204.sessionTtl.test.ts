// ============================================================
// 2026-12-04 审计修复 E-37 回归：服务器模式的前端会话时长与服务端 Cookie 一致（12 小时）。
// 此前两种模式都按 24 小时写 expiresAt——Cookie 到期后最长 5 分钟里界面仍像已登录。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  AUTH_SERVER_SESSION_TTL_MS,
  AUTH_SESSION_TTL_MS,
  clearAuthSession,
  currentSession,
  isSessionLive,
  startAuthSession,
} from '../session';

afterEach(() => clearAuthSession());

describe('E-37 会话时长按模式', () => {
  it('服务器模式：会话时长 = 服务端 Cookie 的 12 小时；静态模式仍为 24 小时', () => {
    const t = Date.parse('2026-12-04T09:00:00+08:00');
    const server = startAuthSession(t, { user: 'admin', role: 'admin', mode: 'server' });
    expect(server.expiresAt - server.signedInAt).toBe(AUTH_SERVER_SESSION_TTL_MS);
    expect(AUTH_SERVER_SESSION_TTL_MS).toBe(12 * 60 * 60 * 1000);
    clearAuthSession();
    const statik = startAuthSession(t, { user: 'admin', role: 'admin', mode: 'static' });
    expect(statik.expiresAt - statik.signedInAt).toBe(AUTH_SESSION_TTL_MS);
    expect(AUTH_SESSION_TTL_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('服务器会话在第 12 小时之外不再算已登录（不再多出 12 小时的「看着像登录」窗口）', () => {
    const t = Date.parse('2026-12-04T09:00:00+08:00');
    startAuthSession(t, { user: 'admin', role: 'admin', mode: 'server' });
    expect(currentSession(t + 11 * 3600 * 1000)?.user).toBe('admin');
    expect(currentSession(t + 12 * 3600 * 1000 + 1)).toBeNull();
    // 到期时间手改延长仍然无效（既有的「到期 − 登录 ≤ 上限」校验对两种时长都成立）
    const forged = { ...serverSession(t), expiresAt: t + AUTH_SESSION_TTL_MS + 1000 };
    expect(isSessionLive(forged, t + 1000)).toBe(false);
  });
});

function serverSession(t: number): { user: string; role: 'admin'; mode: 'server'; signedInAt: number; expiresAt: number } {
  return { user: 'admin', role: 'admin', mode: 'server', signedInAt: t, expiresAt: t + AUTH_SERVER_SESSION_TTL_MS };
}
