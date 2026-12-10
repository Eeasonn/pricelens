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
  } catch {
    /* 无 window（SSG/测试）忽略 */
  }
}
