// 页内筛选、页签和跨模块导航都可能更新地址。取消后退时需要最近一次成功写入的地址。
const subscribers = new Set<(href: string) => void>();

export function observeUrlWrites(onWrite: (href: string) => void): () => void {
  subscribers.add(onWrite);
  return () => { subscribers.delete(onWrite); };
}

function notifyUrlWrite(): void {
  for (const subscriber of subscribers) subscriber(window.location.href);
}

export function restoreAfterCanceledNavigation(href: string): void {
  window.history.pushState(null, '', href);
  notifyUrlWrite();
}

/** 合并写单个 URL 查询参数（null 或空串 = 删除该键）；纯 URL 工具，不依赖数据模块。 */
export function writeUrlPatch(patch: Record<string, string | null>, opts?: { push?: boolean }): void {
  try {
    const url = new URL(window.location.href);
    for (const [k, v] of Object.entries(patch)) {
      if (v == null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    if (opts?.push && url.href !== window.location.href) {
      window.history.pushState(null, '', url);
    } else {
      window.history.replaceState(null, '', url);
    }
    notifyUrlWrite();
  } catch {
    /* 无 window（SSG/测试）忽略 */
  }
}
