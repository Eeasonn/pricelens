// ============================================================
// chunk 加载失败自愈（2026-12-02，Eason 第六轮①「首次点击进入数据管理经常失效，必须刷新页面才行」）：
// 标签页是旧构建打开的，服务器重启 / 发布后新构建的 chunk 哈希变了，lazy(() => import()) 拉不到
// → 整页刷新一次即恢复（URL 不变，刷新后落在同一地址）。
//  · isChunkLoadError：错误文案像「拿到的不是当初请求的那份 JS」；
//  · selfHealReload：sessionStorage 守卫，10 秒内最多自动刷新一次（防死循环：刷新后仍失败 = 真故障，走手动刷新）；
//  · 任一延迟 chunk 成功加载即清守卫——下一轮新构建发布后又能自愈一次；
//  · isSelfHealPending：reload() 已触发、页面尚未卸载的那一小段时间（错误边界据此显示「正在刷新」而不是错误卡）。
// 与页面无关的纯机制放 components 层：main.tsx（vite:preloadError）、AppErrorBoundary、Config.lazyAdmin 共用。
// ============================================================

const CHUNK_ERR_RE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|dynamically imported module/i;

export function isChunkLoadError(error: unknown): boolean {
  if (error instanceof Error) return CHUNK_ERR_RE.test(error.message);
  return CHUNK_ERR_RE.test(String(error));
}

const RELOAD_KEY = 'LPL3.chunkSelfHeal';
const RELOAD_WINDOW_MS = 10_000;
let reloadPending = false;

/** 守卫：距上次自动刷新超过 10 秒才允许再一次（sessionStorage 不可用 = 不自动刷新） */
export function canSelfHealReload(now: number = Date.now()): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_KEY) ?? 0);
    return !Number.isFinite(last) || now - last > RELOAD_WINDOW_MS;
  } catch {
    return false;
  }
}

/** 自愈刷新：登记守卫后 reload；被守卫拦下（10 秒内刷过）或 storage 不可用时返回 false */
export function selfHealReload(now: number = Date.now()): boolean {
  try {
    if (!canSelfHealReload(now)) return false;
    window.sessionStorage.setItem(RELOAD_KEY, String(now));
  } catch {
    return false;
  }
  reloadPending = true;
  window.location.reload();
  return true;
}

/** reload() 已触发、页面还没卸载（同一错误先后被 lazy 包装与错误边界各看到一次时，边界不再重复触发） */
export function isSelfHealPending(): boolean {
  return reloadPending;
}

export function clearSelfHealGuard(): void {
  reloadPending = false;
  try {
    window.sessionStorage.removeItem(RELOAD_KEY);
  } catch {
    /* storage 不可用：守卫本就不生效 */
  }
}
