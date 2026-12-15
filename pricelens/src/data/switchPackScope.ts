// ============================================================
// 方案 1（统一双层）视角切换工具：
// · 显式拉取并应用指定 scope（'published' | 'draft'）的数据包；
// · 'draft' 不可用或无权限时（除 401 外）自动回退到 'published'，同步更新 loadedPackScope
//   并显式回报 fellBack: true，防止 ?preview=draft 停留并误称当前展示草稿数据。
// ============================================================
import { applyDataPack } from './index';
import { clearAuthSession } from '../auth/session';
import { noteTablesVersion } from './adminApi';
import { bumpPackScopeEpoch, isDraftPreviewUrl, setDraftPreviewUrl, setLoadedPackScope, type PackScope } from './packScope';
import { consumeServerPackEtag, fetchServerPack, fetchServerPackWhenReady, setWatchedPackBaseline } from './serviceMode';

export interface SwitchPackScopeResult {
  ok: boolean;
  effectiveScope: PackScope;
  fellBack: boolean;
}

let switchSeq = 0;
let activeAbort: AbortController | null = null;

export function cancelServerPackScopeSwitch(): void {
  ++switchSeq;
  bumpPackScopeEpoch();
  activeAbort?.abort();
  activeAbort = null;
}

export async function switchServerPackScopeDetailed(scope: PackScope): Promise<SwitchPackScopeResult> {
  const seq = ++switchSeq;
  bumpPackScopeEpoch();
  activeAbort?.abort();
  const ctl = new AbortController();
  activeAbort = ctl;

  try {
    let effectiveScope: PackScope = scope;
    let fellBack = false;
    const first = await fetchServerPack(scope, { signal: ctl.signal });
    if (seq !== switchSeq) return { ok: false, effectiveScope, fellBack };
    let result = await fetchServerPackWhenReady(first, { scope, signal: ctl.signal });
    if (seq !== switchSeq) return { ok: false, effectiveScope, fellBack };
    if (!result.ok && scope === 'draft' && result.reason !== 'unauthorized' && !ctl.signal.aborted) {
      effectiveScope = 'published';
      fellBack = true;
      const fbFirst = await fetchServerPack('published', { signal: ctl.signal });
      if (seq !== switchSeq) return { ok: false, effectiveScope, fellBack };
      result = await fetchServerPackWhenReady(fbFirst, { scope: 'published', signal: ctl.signal });
      if (seq !== switchSeq) return { ok: false, effectiveScope, fellBack };
    }
    if (!result.ok) {
      if (result.reason === 'unauthorized') clearAuthSession('session_expired');
      return { ok: false, effectiveScope, fellBack };
    }
    const fallbackEtag = consumeServerPackEtag();
    const etag = ('etag' in result && result.etag) ? result.etag : fallbackEtag;
    const applied = applyDataPack(result.pack);
    if (!applied.ok || seq !== switchSeq) return { ok: false, effectiveScope, fellBack };
    setLoadedPackScope(effectiveScope);
    if (fellBack && isDraftPreviewUrl()) {
      setDraftPreviewUrl(false, { push: false });
    }
    if (effectiveScope === 'draft') {
      noteTablesVersion(etag);
    } else {
      const gen = (result.pack as { generatedAt?: unknown }).generatedAt;
      setWatchedPackBaseline(typeof gen === 'string' ? gen : null);
    }
    return { ok: true, effectiveScope, fellBack };
  } finally {
    if (activeAbort === ctl) activeAbort = null;
  }
}

export async function switchServerPackScope(scope: PackScope): Promise<boolean> {
  const res = await switchServerPackScopeDetailed(scope);
  return res.ok && !res.fellBack;
}
