// ============================================================
// 方案 1（统一双层）视角切换工具：
// · 显式拉取并应用指定 scope（'published' | 'draft'）的数据包；
// · 'draft' 不可用或无权限时（除 401 外）自动回退到 'published'，避免页面停留在旧数据。
// ============================================================
import { applyDataPack } from './index';
import { clearAuthSession } from '../auth/session';
import { noteTablesVersion } from './adminApi';
import { bumpPackScopeEpoch, setLoadedPackScope, type PackScope } from './packScope';
import { consumeServerPackEtag, fetchServerPack, fetchServerPackWhenReady, setWatchedPackBaseline } from './serviceMode';

let switchSeq = 0;
let activeAbort: AbortController | null = null;

export async function switchServerPackScope(scope: PackScope): Promise<boolean> {
  const seq = ++switchSeq;
  bumpPackScopeEpoch();
  activeAbort?.abort();
  const ctl = new AbortController();
  activeAbort = ctl;

  let effectiveScope: PackScope = scope;
  const first = await fetchServerPack(scope, { signal: ctl.signal });
  if (seq !== switchSeq) return false;
  let result = await fetchServerPackWhenReady(first, { scope, signal: ctl.signal });
  if (seq !== switchSeq) return false;
  if (!result.ok && scope === 'draft' && result.reason !== 'unauthorized' && !ctl.signal.aborted) {
    effectiveScope = 'published';
    result = await fetchServerPack('published', { signal: ctl.signal });
    if (seq !== switchSeq) return false;
  }
  if (!result.ok) {
    if (result.reason === 'unauthorized') clearAuthSession('session_expired');
    return false;
  }
  const etag = consumeServerPackEtag();
  const applied = applyDataPack(result.pack);
  if (!applied.ok || seq !== switchSeq) return false;
  setLoadedPackScope(effectiveScope);
  if (effectiveScope === 'draft') {
    noteTablesVersion(etag);
  } else {
    const gen = (result.pack as { generatedAt?: unknown }).generatedAt;
    setWatchedPackBaseline(typeof gen === 'string' ? gen : null);
  }
  return true;
}
