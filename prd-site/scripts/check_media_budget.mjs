// 媒体体量守卫（遵循 AGENTS.md 仓库大资产红线）：
// 单文件严格 ≤ 700 KB，媒体目录总计 ≤ 10 MB，防止未经压缩的 PNG / GIF 污染仓库。
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const mediaDir = resolve(here, '..', 'docs', 'public', 'media');
const MAX_FILE_BYTES = 700 * 1024;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

const files = walk(mediaDir).filter((f) => !f.endsWith('.DS_Store'));
let total = 0;
const oversized = [];
for (const f of files) {
  const sz = statSync(f).size;
  total += sz;
  if (sz > MAX_FILE_BYTES) {
    oversized.push({ file: relative(mediaDir, f), kb: Math.round(sz / 1024) });
  }
}

const totalMb = (total / 1024 / 1024).toFixed(2);
console.log(`[prd-media-budget] files=${files.length} total=${totalMb} MB (limit ${(MAX_TOTAL_BYTES / 1024 / 1024).toFixed(0)} MB)`);
if (oversized.length > 0) {
  console.error('[prd-media-budget] FAIL oversized files (>700 KB):', oversized);
  process.exit(1);
}
if (total > MAX_TOTAL_BYTES) {
  console.error(`[prd-media-budget] FAIL total size ${totalMb} MB exceeds limit`);
  process.exit(1);
}
console.log('[prd-media-budget] PASS');
