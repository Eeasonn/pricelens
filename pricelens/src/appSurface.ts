// ============================================================
// 应用表面识别（full | dashboard | datatool）：
// - 编译期由 VITE_APP_SURFACE 注入（dist / dist-dashboard / dist-datatool），保证 Rollup 能按入口完成死代码裁剪；
// - 运行期若服务端 /api/ping 显式声明 appMode（例如开发态单进程用 --mode dashboard / datatool 启动），
//   自动同步收窄表面权限与页头展示。
// ============================================================

export type AppSurface = 'full' | 'dashboard' | 'datatool';

let runtimeServerMode: AppSurface | null = null;

function isAppSurface(v: unknown): v is AppSurface {
  return v === 'full' || v === 'dashboard' || v === 'datatool';
}

export function getBuildSurface(): AppSurface {
  const raw = typeof __APP_SURFACE__ !== 'undefined' ? __APP_SURFACE__ : 'full';
  return isAppSurface(raw) ? raw : 'full';
}

let independentLinks = false;

export function hasIndependentLinkCatalog(): boolean {
  return independentLinks;
}

export function noteServerAppMode(raw: unknown, ownCatalog = false): void {
  independentLinks = ownCatalog;
  runtimeServerMode = isAppSurface(raw) ? raw : null;
}

export function resetServerAppModeForTest(): void {
  runtimeServerMode = null;
  independentLinks = false;
}

export function getAppSurface(): AppSurface {
  const build = getBuildSurface();
  if (build !== 'full') return build;
  return runtimeServerMode ?? 'full';
}

export function isDashboardOnly(): boolean {
  return getAppSurface() === 'dashboard';
}

export function isDataToolOnly(): boolean {
  return getAppSurface() === 'datatool';
}

export function hasAdminSurface(): boolean {
  return getAppSurface() !== 'dashboard';
}

export function hasDashboardSurface(): boolean {
  return getAppSurface() !== 'datatool';
}
