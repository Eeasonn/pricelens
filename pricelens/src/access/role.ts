// ============================================================
// 访问角色（2026-12-01 B0 重写）：角色只来自登录会话（auth/session），不再有本机切换。
// 旧的 LPL3.access.role 键与「GTM / 查阅者」切换已删除。
// - 'admin'：可进「数据管理」；服务器模式下可编辑 / 导入 / 恢复 / 处理清洁问题。
// - 'viewer'：预留只读角色（服务器写接口回 403），不显示「数据管理」入口。
// - 静态模式（GitHub Pages）一律只读：admin 可进入数据管理浏览，但看不到任何写入口。
// 服务端是真正的边界（写接口校验会话与角色）；本模块只决定界面显示什么。
// ============================================================
import { hasAdminSurface } from '../appSurface';
import { isServiceMode } from '../data/serviceMode';
import { currentSession, useAuthSession, type AuthRole } from '../auth/session';

export type AccessRole = AuthRole;

export const ROLE_LABELS: Record<AccessRole, string> = {
  admin: '管理员',
  operator: '数据维护',
  viewer: '业务访客',
};

/** 当前角色；未登录 = null */
export function getRole(): AccessRole | null {
  return currentSession()?.role ?? null;
}

/** 能否看到「数据管理」入口：当前表面包含管理端，且登录为 admin 或 operator */
export function canAccessAdmin(role: AccessRole | null = getRole()): boolean {
  return hasAdminSurface() && (role === 'admin' || role === 'operator');
}

/** 能否写业务数据：当前表面包含管理端、服务器模式且 admin 或 operator */
export function canEditConfig(role: AccessRole | null = getRole()): boolean {
  return hasAdminSurface() && isServiceMode() && (role === 'admin' || role === 'operator');
}

/** 能否管理账号与权限：服务器模式且 admin */
export function canManageUsers(role: AccessRole | null = getRole()): boolean {
  return isServiceMode() && role === 'admin';
}

/** 能否查看访问运营统计：服务器模式且 admin */
export function canViewAnalytics(role: AccessRole | null = getRole()): boolean {
  return isServiceMode() && role === 'admin';
}

/** 能否执行备份恢复：服务器模式且 admin */
export function canRestoreBackups(role: AccessRole | null = getRole()): boolean {
  return isServiceMode() && role === 'admin';
}

/** 静态只读版（没有服务器） */
export function isStaticReadOnly(): boolean {
  return !isServiceMode();
}

/** 响应式角色（会话变化后重渲染） */
export function useRole(): AccessRole | null {
  return useAuthSession()?.role ?? null;
}
