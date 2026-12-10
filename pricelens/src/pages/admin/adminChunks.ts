// ============================================================
// 管理台 chunk 自愈加载（2026-12-02，Eason 第六轮①）：
// 「首次点击进入数据管理经常失效，必须刷新页面才行」——页面是旧构建的标签页，服务器重启后新构建的
// chunk 哈希变了，lazy(() => import()) 拉不到。整改（自愈机制本体在 components/chunkSelfHeal，与 main.tsx /
// AppErrorBoundary 共用）：
//  · Config 的每个管理台页面都经 lazyAdmin() 加载：import 失败且是 chunk 加载错 → 自动整页刷新（有守卫）；
//  · 任一管理台 chunk 成功加载即清守卫——下一轮新构建发布后又能自愈一次；
//  · prefetchAdminSections()：页头「数据管理」按钮 hover 时预热全部管理台 chunk，降低首次点击延迟。
// ============================================================
import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import { clearSelfHealGuard, isChunkLoadError, selfHealReload } from '../../components/chunkSelfHeal';

export { canSelfHealReload, clearSelfHealGuard, isChunkLoadError, isSelfHealPending, selfHealReload } from '../../components/chunkSelfHeal';

/**
 * Config 管理台分区专用的 lazy 包装：加载失败且是 chunk 加载错 → 触发自愈刷新（有守卫），
 * 同时照常抛给错误边界兜底；任一页面成功加载即清守卫。泛型透传页面 props 类型。
 */
export function lazyAdmin<P>(loader: () => Promise<{ default: ComponentType<P> }>): LazyExoticComponent<ComponentType<P>> {
  return lazy(
    (): Promise<{ default: ComponentType<P> }> =>
      loader().then(
        (mod) => {
          clearSelfHealGuard();
          return mod;
        },
        (err: unknown) => {
          if (isChunkLoadError(err)) selfHealReload();
          throw err;
        },
      ),
  );
}

const SECTION_LOADERS: (() => Promise<unknown>)[] = [
  () => import('./ProductTreePage'),
  () => import('./BenchmarkPage'),
  () => import('./SalesDetailPage'),
  () => import('./PromoPage'),
  () => import('./PriceDetailPage'),
  () => import('./RawCleanerWorkbenchPage'),
  () => import('./DefaultPresentationPage'),
  () => import('./MasterTablesPage'),
  () => import('./BrandOrderPage'),
  () => import('./AnalyticsPage'),
  () => import('./UsersPage'),
  () => import('./BackupsPage'),
];

/** 页头「数据管理」按钮 hover / 聚焦时预热管理台全部 chunk（只热身一次） */
let prefetched = false;
export function prefetchAdminSections(): void {
  if (prefetched) return;
  prefetched = true;
  for (const load of SECTION_LOADERS) void load().catch(() => undefined);
}
