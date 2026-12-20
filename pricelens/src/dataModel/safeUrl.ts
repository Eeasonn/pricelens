// ============================================================
// 外链协议白名单（2026-12-04 审计 B-16 / C-20）
// 链接来自人工录入 / 导入表（价格主表的取数链接、链接运营表），不是程序生成——
// 只放行 http / https；其余（javascript: / data: / 普通文字如「打开链接」/ 空）返回 ''，
// 调用方据此不渲染可点链接。此前 `href` 原样写入：非 URL 文字会变成站内相对路径（点开 404）。
// ============================================================

/** 只放行 http(s) 绝对地址；其余一律返回空串（调用方据此不渲染链接） */
export function safeHttpUrl(url: unknown): string {
  if (typeof url !== 'string') return '';
  let t = url.trim();
  if (!/^https?:\/\/[^/?#\s]/i.test(t) || /[\x00-\x1f\x7f]|\shttps?:\/\//i.test(t)) return '';
  try {
    // 与 tables.product_http_url 同步，只修复能确定含义的转义和路径空格。
    if (t.endsWith('\\')) {
      const match = /[?&][^=&#]+=([^&#]+)\\$/.exec(t);
      if (!match || t.includes('#')) return '';
      const value: unknown = JSON.parse(decodeURIComponent(match[1]));
      if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
      t = t.slice(0, -1);
    }
    if (t.includes('\\')) return '';
    t = t.replace(/^(https?:\/\/[^/?#\s]+)(\/[^?#]*)/i, (_all, base: string, path: string) =>
      base + path.replace(/ +\/$/, '/').replace(/ /g, '%20'));
    if (/\s/.test(t)) return '';
    const parsed = new URL(t);
    return parsed.hostname.replace(/\./g, '') && parsed.port !== '0' ? t : '';
  } catch {
    return '';
  }
}
