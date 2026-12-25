import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

type AppSurface = 'full' | 'dashboard' | 'datatool';
const configDir = dirname(fileURLToPath(import.meta.url));
const pagesRuntime = process.env.VITE_PAGES_RUNTIME === '1' && !process.env.VITEST;
const rawSurface = pagesRuntime ? 'dashboard' : (process.env.VITE_APP_SURFACE || 'full').trim().toLowerCase();
const appSurface: AppSurface =
  rawSurface === 'dashboard' || rawSurface === 'datatool' ? rawSurface : 'full';
const isVitest = Boolean(process.env.VITEST);
const isServerBundle = process.env.VITE_SERVER_BUNDLE === '1' && !isVitest;
const feedbackConsole = process.env.PRICEAGENT_FEEDBACK_CONSOLE === '1' && !pagesRuntime && !isVitest;
const stripStaticSeed = (feedbackConsole || isServerBundle || appSurface !== 'full') && !isVitest;
const surfaceOutDir = pagesRuntime ? 'dist' :
  appSurface === 'dashboard'
    ? 'dist-dashboard'
    : appSurface === 'datatool'
      ? 'dist-datatool'
      : isServerBundle
        ? 'dist-server'
        : 'dist';

const gzipJsonB64 = (obj: unknown): string => gzipSync(Buffer.from(JSON.stringify(obj), 'utf8')).toString('base64');

// Only preload, never import App early: its module-level indexes require a verified data pack.
// Derive URLs from this build so a data-only deployment can reuse the same checked HTML.
const pagesPreload: Plugin = {
  name: 'priceagent-pages-preload',
  apply: 'build',
  enforce: 'pre',
  transform(code, id) {
    if (id !== resolve(configDir, 'src/assets/fonts/fonts.css')) return;
    // Group corresponding CJK subsets across weights within gzip's window. Keep the exact
    // source order inside each weight, and preserve every glyph rule and local fallback.
    const faces = /@font-face\s*\{[^{}]*font-family:\s*"HarmonyOS Sans SC";[^{}]*\}/g;
    const positions = new Map<string, number>();
    const groups = (code.match(faces) ?? []).map(rule => {
      const weight = rule.match(/font-weight:\s*(\d+)/)?.[1] ?? '';
      const pos = positions.get(weight) ?? 0;
      positions.set(weight, pos + 1);
      return { rule, pos };
    }).sort((a, b) => a.pos - b.pos);
    let next = 0;
    return code.replace(faces, () => groups[next++].rule);
  },
  buildStart() {
    // Send only the tiny public file reader ahead of React and the chart library.
    // The main application imports the very same module URL and consumes its one-shot promise.
    this.emitFile({ type: 'chunk', id: resolve(configDir, 'src/data/pagesAssets.ts'), name: 'pagesAssets', preserveSignature: 'strict' });
  },
  transformIndexHtml(html, { bundle }) {
    // The boot indicator has its own inline CSS. Download the app style immediately,
    // but let main.tsx activate it before React renders rather than blocking that indicator.
    const shell = html.replace('<link rel="stylesheet" crossorigin', '<link rel="preload" as="style" data-boot-style crossorigin');
    const tags = [];
    for (const item of Object.values(bundle ?? {})) {
      if (item.type === 'chunk' && item.name === 'pagesAssets') {
        tags.push({ tag: 'script', attrs: { type: 'module', async: true, crossorigin: true, src: './' + item.fileName } });
        continue;
      }
      const script = item.type === 'chunk' && /\/(?:App|pagesSnapshot|pagesNavigation|pagesHistory|serviceMode)-[^/]+\.js$/.test(item.fileName);
      const style = item.type === 'asset' && /\/App-[^/]+\.css$/.test(item.fileName);
      if (!script && !style) continue;
      tags.push({
        tag: 'link',
        injectTo: item.fileName.includes('/App-') && script ? 'head-prepend' as const : 'head' as const,
        attrs: {
          rel: script ? 'modulepreload' : 'preload',
          as: script ? 'script' : 'style',
          crossorigin: true,
          href: './' + item.fileName,
        },
      });
    }
    // Don't wait for the module graph before asking which release is current.
    // This hands off bytes only. pagesAssets still validates the manifest and
    // every immutable file. A blocked inline script just uses the normal path.
    tags.unshift({
      tag: 'script', injectTo: 'head-prepend' as const,
      children: `(() => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        window.__priceAgentFirstVersion = fetch('./published/current.json?v=' + Date.now(), {
          cache: 'no-store', credentials: 'omit', mode: 'same-origin', redirect: 'error', signal: controller.signal
        }).then(r => r.ok ? r.arrayBuffer() : null).catch(() => null).finally(() => clearTimeout(timer));
      })()`,
    });
    return { html: shell, tags };
  },
};

const serverSeedStubPlugin = () => {
  if (!stripStaticSeed) return null;
  const dataDir = resolve(configDir, 'src/data');
  const emptyFactPackB64 = gzipJsonB64({
    v: 2,
    weeks: [],
    skus: [],
    channels: [],
    dict: { url: [''], shot: [''], inst: [null], promo: [null], seller: ['—'] },
    cols: {
      w: [], s: [], h: [], rrp: [], p: [], fx: [], dd: [], da: [],
      b: [], inst: [], promo: [], url: [], shot: [], seller: [], t: [],
    },
  });
  const emptySalesPrevGenB64 = gzipJsonB64({
    sales: { dict: { cc: [], model: [], cat: [], period: [], type: [] }, rows: [] },
    prevGen: [],
  });
  const emptyTablesStaticB64 = gzipJsonB64({});

  const stubs = new Map<string, string>([
    [`${resolve(dataDir, 'fact_pack_gzip.b64.txt')}?raw`, `export default ${JSON.stringify(emptyFactPackB64)};`],
    [`${resolve(dataDir, 'sales_prevgen_gzip.b64.txt')}?raw`, `export default ${JSON.stringify(emptySalesPrevGenB64)};`],
    [`${resolve(dataDir, 'tables_static_gzip.b64.txt')}?raw`, `export default ${JSON.stringify(emptyTablesStaticB64)};`],
    [resolve(dataDir, 'dim_tier.json'), 'export default { ladders: {}, labels: {} };'],
    [resolve(dataDir, 'meta.json'), 'export default { generatedAt: null, tablesVersion: "server-stub" };'],
    [resolve(dataDir, 'dim_region.json'), 'export default [];'],
    [resolve(dataDir, 'dim_product.json'), 'export default [];'],
    [resolve(dataDir, 'dim_channel.json'), 'export default [];'],
    [resolve(dataDir, 'dim_time.json'), 'export default [];'],
    [resolve(dataDir, 'dim_fx.json'), 'export default [];'],
    [resolve(dataDir, 'dim_promo.json'), 'export default [];'],
    [resolve(dataDir, 'dim_benchmark.json'), 'export default [];'],
    [resolve(dataDir, 'dim_brandOrder.json'), 'export default [];'],
    [resolve(dataDir, 'dim_default_presentation.json'), 'export default [];'],
  ]);
  // The paired console needs country names only. Never include price seeds or private data.
  if (feedbackConsole) stubs.delete(resolve(dataDir, 'dim_region.json'));
  const virtualPrefix = '\0pricelens-seed-stub:';
  const idToCode = new Map<string, string>();
  let idx = 0;
  const keyToVirtual = new Map<string, string>();
  for (const [k, code] of stubs.entries()) {
    const vid = `${virtualPrefix}${idx++}`;
    keyToVirtual.set(k, vid);
    idToCode.set(vid, code);
  }

  return {
    name: 'pricelens-server-seed-stub',
    enforce: 'pre' as const,
    resolveId(source: string, importer?: string) {
      if (!importer || importer.startsWith('\0')) return null;
      const impPath = importer.split('?', 1)[0];
      const [srcPath, query] = source.split('?', 2);
      if (!srcPath.startsWith('.')) return null;
      const absTarget = resolve(dirname(impPath), srcPath);
      const key = query ? `${absTarget}?${query}` : absTarget;
      return keyToVirtual.get(key) ?? null;
    },
    load(id: string) {
      return idToCode.get(id) ?? null;
    },
  };
};

const surfaceExclusionPlugin = () => {
  const dashMap = new Map<string, string>([
    [resolve(configDir, 'src/surfaces/ConfigEntry.ts'), resolve(configDir, 'src/surfaces/EmptySurface.tsx')],
    [resolve(configDir, 'src/surfaces/OpsEntry.ts'), resolve(configDir, 'src/surfaces/EmptySurface.tsx')],
    [resolve(configDir, 'src/surfaces/OnlinePublishEntry.ts'), resolve(configDir, 'src/surfaces/EmptySurface.tsx')],
    [resolve(configDir, 'src/surfaces/PublishModalEntry.ts'), resolve(configDir, 'src/surfaces/EmptySurface.tsx')],
    [resolve(configDir, 'src/surfaces/AdminChunksEntry.ts'), resolve(configDir, 'src/surfaces/EmptyAdminChunks.ts')],
  ]);
  if (pagesRuntime) {
    dashMap.set(resolve(configDir, 'src/surfaces/AccountEntry.ts'), resolve(configDir, 'src/surfaces/PagesAccountEntry.tsx'));
    dashMap.set(resolve(configDir, 'src/surfaces/ProductPickerEntry.ts'), resolve(configDir, 'src/surfaces/PagesPanels.tsx'));
    dashMap.set(resolve(configDir, 'src/surfaces/DashboardPanels.ts'), resolve(configDir, 'src/surfaces/PagesPanels.tsx'));
  }
  const toolMap = new Map<string, string>([
    [resolve(configDir, 'src/surfaces/DashboardEntry.ts'), resolve(configDir, 'src/surfaces/EmptySurface.tsx')],
  ]);
  const active = appSurface === 'dashboard' ? dashMap : appSurface === 'datatool' ? toolMap : null;
  if (!active) return null;
  return {
    name: 'pricelens-surface-exclusion',
    enforce: 'pre' as const,
    async resolveId(this: { resolve: (s: string, i?: string, o?: Record<string, unknown>) => Promise<{ id: string } | null> }, source: string, importer?: string, options?: Record<string, unknown>) {
      const resolved = await this.resolve(source, importer, { ...(options ?? {}), skipSelf: true });
      if (resolved && active.has(resolved.id)) {
        return active.get(resolved.id)!;
      }
      return null;
    },
  };
};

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
  plugins: [serverSeedStubPlugin(), surfaceExclusionPlugin(), pagesRuntime && pagesPreload, react()].filter(Boolean),
  define: {
    __PRICE_WEEKLY_DATA_VERSION__: JSON.stringify(
      stripStaticSeed ? 'server-runtime-pack' : dataVersion('weekly', ['fact_pack_gzip.b64.txt', 'dim_time.json', ...sharedDataFiles]),
    ),
    __APP_SURFACE__: JSON.stringify(appSurface),
  },
  build: {
    outDir: feedbackConsole ? '.impeccable/review/feedback-console' : surfaceOutDir,
    ...(feedbackConsole && {
      copyPublicDir: false,
      rollupOptions: { input: resolve(configDir, 'feedback-admin.html') },
    }),
    target: 'es2020',
    chunkSizeWarningLimit: 8000,
  },
  test: {
    setupFiles: ['./src/test/browserSetup.ts'],
    // 设计验收目录里可能有历史源码快照，不能作为应用的第二套测试运行。
    exclude: ['**/node_modules/**', '**/dist/**', '**/dist-server/**', '**/dist-dashboard/**', '**/dist-datatool/**', '**/.consolidation-backup-*/**', '**/.impeccable/review/**'],
    // 单条用例 / 钩子的上限放宽到 60 秒（2026-12-14）：W50 真实数据整页/选品多步交互用例在 2 vCPU 云端 CI 上
    // 并发跑 253 个测试文件时可能超过 30 秒，提高上限不会拖慢通过的用例，只避免被慢机器误杀。
    testTimeout: 60_000,
    hookTimeout: 60_000,
    minWorkers: 1,
    maxWorkers: 4,
  },
  server: {
    // 保留 Vite 默认拒绝清单，开发预览也不得直接读取反馈库及其事务文件。
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/feedback/inbox.sqlite3*'] },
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
