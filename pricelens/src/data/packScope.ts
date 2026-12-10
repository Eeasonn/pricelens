// ============================================================
// 统一双层数据包视图范围与未发布状态管理（方案 1）：
// · 'published'：正式看板层（10 张洁净表，全员 /api/pack 默认读取）
// · 'draft'：工作草稿层（12 张工作表实时派生，仅 admin / operator 在配置与预检中使用）
// ============================================================
import { useEffect, useState } from 'react';
import { writeUrlPatch } from '../state/urlPatch';

export type PackScope = 'published' | 'draft';

const UNPUBLISHED_EVENT = 'lpl:unpublished-changes';
const DRAFT_PREVIEW_EVENT = 'lpl:draft-preview-change';
const LOADED_SCOPE_EVENT = 'lpl:loaded-pack-scope';
export const OPEN_PUBLISH_MODAL_EVENT = 'lpl:open-publish-modal';

let loadedPackScope: PackScope = 'published';
let unpublishedFlag = false;
let packScopeEpoch = 0;

export function currentPackScopeEpoch(): number {
  return packScopeEpoch;
}

export function bumpPackScopeEpoch(): number {
  packScopeEpoch += 1;
  return packScopeEpoch;
}

export function getLoadedPackScope(): PackScope {
  return loadedPackScope;
}

export function setLoadedPackScope(scope: PackScope): void {
  const changed = loadedPackScope !== scope;
  loadedPackScope = scope;
  if (changed && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<PackScope>(LOADED_SCOPE_EVENT, { detail: scope }));
  }
}

export function useLoadedPackScope(): PackScope {
  const [scope, setScope] = useState<PackScope>(() => loadedPackScope);
  useEffect(() => {
    setScope(loadedPackScope);
    const handler = (ev: Event): void => {
      const detail = (ev as CustomEvent<PackScope>).detail;
      setScope(detail === 'draft' ? 'draft' : 'published');
    };
    window.addEventListener(LOADED_SCOPE_EVENT, handler);
    return () => window.removeEventListener(LOADED_SCOPE_EVENT, handler);
  }, []);
  return scope;
}

export function getUnpublishedChanges(): boolean {
  return unpublishedFlag;
}

export function noteUnpublishedChanges(dirty: boolean): void {
  const next = Boolean(dirty);
  if (unpublishedFlag === next) return;
  unpublishedFlag = next;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<boolean>(UNPUBLISHED_EVENT, { detail: next }));
  }
}

export function resetUnpublishedChangesForTest(): void {
  unpublishedFlag = false;
  loadedPackScope = 'published';
  packScopeEpoch = 0;
}

export function useUnpublishedChanges(): boolean {
  const [dirty, setDirty] = useState<boolean>(() => unpublishedFlag);
  useEffect(() => {
    setDirty(unpublishedFlag);
    const handler = (ev: Event): void => {
      const detail = (ev as CustomEvent<boolean>).detail;
      setDirty(Boolean(detail));
    };
    window.addEventListener(UNPUBLISHED_EVENT, handler);
    return () => window.removeEventListener(UNPUBLISHED_EVENT, handler);
  }, []);
  return dirty;
}

export function isDraftPreviewUrl(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('preview') === 'draft';
  } catch {
    return false;
  }
}

export function setDraftPreviewUrl(enabled: boolean, opts?: { push?: boolean }): void {
  writeUrlPatch({ preview: enabled ? 'draft' : null }, { push: opts?.push ?? true });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<boolean>(DRAFT_PREVIEW_EVENT, { detail: enabled }));
  }
}

export function useDraftPreview(): boolean {
  const [draft, setDraft] = useState<boolean>(() => isDraftPreviewUrl());
  useEffect(() => {
    const sync = (): void => setDraft(isDraftPreviewUrl());
    window.addEventListener(DRAFT_PREVIEW_EVENT, sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener(DRAFT_PREVIEW_EVENT, sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);
  return draft;
}
