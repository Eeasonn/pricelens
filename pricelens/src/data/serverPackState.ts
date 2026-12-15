// ============================================================
// 启动时「服务器包回落原因」的会话级状态（2026-11-29 审计修复 P1-4）。
// 单独成叶子模块的原因：bootstrap 在启动流程里记原因、配置页「数据来源」读原因；而
// serviceMode.ts 带着探测 / 取包 / 看门狗，多处测试把它整个打桩成只剩 isServiceMode——
// 把状态留在那里，任何从 serviceMode 读原因的消费方都会在那些测试里拿到 undefined。
// 类型仍由 serviceMode 的取包结果派生，这里零依赖、不打桩也安全。
// ============================================================
import type { ServerPackResult } from './serviceMode';

/** 启动时没取到服务器包而回落的原因；invalid = 取到了包但 applyDataPack 拒绝了它。
 *  配置页「数据来源」据此如实区分——此前只看 source 是否 imported，回落时一律写
 *  「服务器尚无数据包」，等待超时与请求失败时都是错的 */
export type ServerPackFallbackReason = Exclude<ServerPackResult, { ok: true }>['reason'] | 'invalid';

let serverPackFallback: ServerPackFallbackReason | null = null;
let serverDbHealthWarn: string | null = null;

/** 记下启动时没取到服务器包的原因：bootstrap 记，配置页「数据来源」读 */
export function noteServerPackFallback(reason: ServerPackFallbackReason | null): void {
  serverPackFallback = reason;
}

export function serverPackFallbackReason(): ServerPackFallbackReason | null {
  return serverPackFallback;
}

/** 记下服务端存储健康告警（如运行期 MySQL 断连）；返回状态是否发生变化 */
export function noteServerDbHealth(
  health: { ok?: unknown; error?: unknown; hint?: unknown } | null | undefined,
): boolean {
  const next =
    health && health.ok === false
      ? String(health.hint || health.error || '数据库连接异常，请检查 MySQL 服务状态后重试').trim() || null
      : null;
  if (next === serverDbHealthWarn) return false;
  serverDbHealthWarn = next;
  return true;
}

export function serverDbHealthWarning(): string | null {
  return serverDbHealthWarn;
}
