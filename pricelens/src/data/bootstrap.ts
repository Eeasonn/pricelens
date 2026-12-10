// ============================================================
// 两段式启动的数据前置段：mount 前先把服务器数据包 applyDataPack 原位置换——必须发生在
// 任何数据消费方模块初始化之前（main.tsx 据此动态 import App，App 树全部模块在置换后才
// 加载，各模块级缓存 Map 因此天然一致）。任何失败都回落内置数据（只在控制台警告，不阻塞 mount）。
// 2026-12-01 数据重构：数据只有两个来源——服务器模式 GET /api/pack（10 张表打包），
// 静态模式用构建期内置数据。浏览器本机导入包（IndexedDB）与配置镜像（/api/config →
// LPL3.config.*）随旧派生引擎一起退役。
// ============================================================
import { applyDataPack, dataMeta } from './index';
import { noteTablesVersion } from './adminApi';
import { clearAuthSession, currentSession } from '../auth/session';
import { canAccessAdmin } from '../access/role';
import { hasAdminSurface, isDataToolOnly } from '../appSurface';
import { isDraftPreviewUrl, setLoadedPackScope, type PackScope } from './packScope';
import { consumeServerPackEtag, detectServiceMode, fetchServerPack, fetchServerPackWhenReady, isServiceMode, markAwaitingServerPack, setWatchedPackBaseline, watchServerPack } from './serviceMode';
import { noteServerPackFallback } from './serverPackState';

/** index.html 首屏静态占位的文字：等待服务器重建期间如实说明在等什么（App 尚未挂载，
 *  不新增组件——改的是占位自己的文字；App 首次 render 会整体替换容器） */
const BOOT_TEXT_SELECTOR = '.boot-text';
const BOOT_TEXT_LOADING = '正在载入价格数据…';
const BOOT_TEXT_WAITING = '服务器数据更新中，正在等待重新打包…';

function setBootWaiting(waiting: boolean): void {
  const el = typeof document !== 'undefined' ? document.querySelector<HTMLElement>(BOOT_TEXT_SELECTOR) : null;
  if (el) el.textContent = waiting ? BOOT_TEXT_WAITING : BOOT_TEXT_LOADING;
}

function desiredBootScope(): PackScope {
  if (isDataToolOnly()) return 'draft';
  const sess = currentSession();
  if (sess && !canAccessAdmin(sess.role)) return 'published';
  if (hasAdminSurface() && isDraftPreviewUrl()) return 'draft';
  try {
    if (hasAdminSurface() && new URLSearchParams(window.location.search).get('p') === 'config') return 'draft';
  } catch {
    /* ignore */
  }
  return 'published';
}

export async function applyPersistedDataPack(): Promise<void> {
  let awaitingServerPack = false;
  if (await detectServiceMode()) {
    const scope = desiredBootScope();
    try {
      const first = await fetchServerPack(scope);
      if (!first.ok && first.reason === 'unauthorized') {
        // /api/pack 受会话保护：未登录时交由 LoginGate 登录后再调 ensureServerPackLoaded()
        watchServerPack(null, { awaitingPack: false });
        return;
      }
      let effectiveScope: PackScope = scope;
      let result = await fetchServerPackWhenReady(first, { onWait: setBootWaiting, scope });
      if (!result.ok && scope === 'draft' && result.reason !== 'unauthorized') {
        effectiveScope = 'published';
        result = await fetchServerPack('published');
      }
      if (result.ok) {
        const etag = consumeServerPackEtag();
        if (effectiveScope === 'draft') noteTablesVersion(etag);
        const applied = applyDataPack(result.pack);
        if (applied.ok) {
          setLoadedPackScope(effectiveScope);
          const gen = (result.pack as { generatedAt?: string })?.generatedAt ?? null;
          watchServerPack(effectiveScope === 'published' && typeof gen === 'string' ? gen : null);
          return;
        }
        console.warn('[PriceLens 数据] 服务器数据包无效，使用内置数据：', applied.error);
        noteServerPackFallback('invalid');
      } else if (result.reason === 'unauthorized') {
        watchServerPack(null, { awaitingPack: false });
        return;
      } else {
        console.warn('[PriceLens 数据] 未取到服务器数据包，使用内置数据：', result.reason);
        noteServerPackFallback(result.reason);
        awaitingServerPack = true;
      }
    } catch (error) {
      console.warn('[PriceLens 数据] 服务器数据包读取失败，使用内置数据：', error);
      noteServerPackFallback('error');
      awaitingServerPack = true;
    }
  }
  // 离线模式：挂离线自愈看门（服务器中途出现自动切入服务模式）；传 null 让首拍建立基线
  watchServerPack(null, { awaitingPack: awaitingServerPack });
}

let inFlightServerPack: Promise<boolean> | null = null;

/** 登录后（持有 pl_session）按需拉取并应用服务器数据包（幂等去重） */
export async function ensureServerPackLoaded(): Promise<boolean> {
  if (!isServiceMode() || dataMeta().source === 'server') return true;
  if (inFlightServerPack) return inFlightServerPack;
  inFlightServerPack = (async (): Promise<boolean> => {
    try {
      const scope = desiredBootScope();
      const first = await fetchServerPack(scope);
      if (!first.ok && first.reason === 'unauthorized') {
        clearAuthSession();
        return false;
      }
      let effectiveScope: PackScope = scope;
      let result = await fetchServerPackWhenReady(first, { scope });
      if (!result.ok && scope === 'draft' && result.reason !== 'unauthorized') {
        effectiveScope = 'published';
        result = await fetchServerPack('published');
      }
      if (result.ok) {
        const etag = consumeServerPackEtag();
        if (effectiveScope === 'draft') noteTablesVersion(etag);
        const applied = applyDataPack(result.pack);
        if (applied.ok) {
          setLoadedPackScope(effectiveScope);
          if (effectiveScope === 'published') {
            const gen = (result.pack as { generatedAt?: string })?.generatedAt ?? null;
            setWatchedPackBaseline(typeof gen === 'string' ? gen : null);
          }
          return true;
        }
        noteServerPackFallback('invalid');
        markAwaitingServerPack();
        return false;
      }
      if (result.reason === 'unauthorized') {
        clearAuthSession();
        return false;
      }
      noteServerPackFallback(result.reason);
      markAwaitingServerPack();
      return false;
    } catch {
      noteServerPackFallback('error');
      markAwaitingServerPack();
      return false;
    } finally {
      inFlightServerPack = null;
    }
  })();
  return inFlightServerPack;
}
