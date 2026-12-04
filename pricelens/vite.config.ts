import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Content identity follows the actual build inputs, including a frozen data copy.
// This is a version, not an ingest/collection timestamp or a freshness claim.
const dataVersion = (kind: 'weekly', files: string[]): string => {
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file).update('\0').update(readFileSync(new URL(`./src/data/${file}`, import.meta.url))).update('\0');
  }
  return `${kind}-sha256-${hash.digest('hex')}`;
};
const sharedDataFiles = ['dim_product.json', 'dim_channel.json', 'dim_benchmark.json', 'dim_region.json', 'dim_promo.json', 'sales_prevgen_gzip.b64.txt'];

// 离线单文件已于 2026-11-27 退役；当前产物为 index.html + assets/ 下分离的 js / css。
export default defineConfig({
  // 相对 base './' 让同一份 dist 既可落在 GitHub Pages 子路径（/pricelens/），
  // 也可被本机 Python 服务器在根路径直接托管；应用状态全在查询串里，无路径路由副作用。
  base: './',
  plugins: [react()],
  define: {
    __PRICE_WEEKLY_DATA_VERSION__: JSON.stringify(dataVersion('weekly', ['fact_pack_gzip.b64.txt', 'dim_time.json', ...sharedDataFiles])),
  },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 8000,
  },
  test: {
    setupFiles: ['./src/test/browserSetup.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/.consolidation-backup-*/**'],
    // 单条用例 / 钩子的上限从默认 5 秒 / 10 秒放宽到 30 秒（2026-12-04）。跑真实数据整页的用例本机 1 秒出头，
    // 云端机器要 4–5 秒，且同一套代码两轮 CI 的快慢差了约 1.5 倍——默认值会把「慢机器」误判成用例失败。
    // 通过的用例不会因此变慢，只是不再被机器快慢误杀。
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
  server: {
    proxy: {
      // /api/* → Python 本机数据服务器（8321，server/server.py——2026-11-18 前后端分离）。
      // 2026-12-01：PriceAgent 退役，/api/agent → Node 网关（8787）代理删除
      '/api': {
        target: 'http://127.0.0.1:8321',
        changeOrigin: true,
      },
    },
  },
});
