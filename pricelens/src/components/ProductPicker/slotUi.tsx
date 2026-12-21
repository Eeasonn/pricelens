import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { canUseAdminViews } from '../../access/role';
import { isNormalGuestSession, useAuthSession } from '../../auth/session';
import type { Industry } from '../../dataModel/types';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import { selKey } from '../../state/mainSelection';
import usePageViewState from '../../state/usePageViewState';
import { readUrlMergeView, setLiveMergeView } from '../../state/urlSync';
import { writeUrlPatch } from '../../state/urlPatch';

export interface AutoSplitUndoState {
  countryCode: string;
  industry: Industry;
  totalGroups: number;
  benchGroups: number;
  ungroupedItems: number;
  mergedMains: MainProduct[];
  splitCardIds: string[];
  afterSig: string;
  /** 浮窗内刚拆组尚未点「应用」写回 state.mains 时的基线签名；写回后归一为 null */
  pendingLiveSig?: string | null;
}

const selFullSig = (s: ProductSelection): string => `${selKey(s)}@${[...s.skuIds].sort().join(',')}`;

export function mainsUndoListSig(mains: readonly MainProduct[]): string {
  return mains
    .map((c) => `${c.id}:${c.auto ? '1' : '0'}:${c.label ?? ''}:${c.main ? selFullSig(c.main) : ''}:${c.compares.map(selFullSig).join(',')}`)
    .join('|');
}

function isAutoSplitUndoState(v: unknown): v is AutoSplitUndoState | null {
  if (v === null) return true;
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.countryCode === 'string' &&
    typeof o.industry === 'string' &&
    typeof o.totalGroups === 'number' &&
    typeof o.benchGroups === 'number' &&
    typeof o.ungroupedItems === 'number' &&
    Array.isArray(o.mergedMains) &&
    Array.isArray(o.splitCardIds) &&
    typeof o.afterSig === 'string'
  );
}

interface SlotUiValue {
  activeId: string | null;
  targetGroupId: string | null;
  open: boolean;
  mergeView: boolean;
  autoSplitUndo: AutoSplitUndoState | null;
  setActiveId: (id: string | null) => void;
  setTargetGroupId: (id: string) => void;
  onOpenChange: (open: boolean) => void;
  setMergeView: (value: boolean) => void;
  setAutoSplitUndo: (value: AutoSplitUndoState | null) => void;
}

const Ctx = createContext<SlotUiValue | null>(null);

export function SlotUiProvider({ children }: { children: ReactNode }) {
  const { state } = useFilters();
  const session = useAuthSession();
  const allowMerge = canUseAdminViews(session);
  const firstId = state.mains[0]?.id ?? null;
  const [activeId, setActiveId] = useState<string | null>(firstId);
  const [targetGroupId, setTargetGroupId] = useState<string | null>(firstId);
  const [open, onOpenChange] = useState(false);
  const [storedMergeView, setStoredMergeView] = usePageViewState<boolean>(
    'dashboard.mergeView',
    () => readUrlMergeView() ?? false,
  );
  const initialUrlMergeRef = useRef<boolean | null>(readUrlMergeView());
  useLayoutEffect(() => {
    if (!allowMerge) {
      initialUrlMergeRef.current = null;
      if (storedMergeView) setStoredMergeView(false);
      return;
    }
    if (initialUrlMergeRef.current !== null && storedMergeView !== initialUrlMergeRef.current) {
      setStoredMergeView(initialUrlMergeRef.current);
    }
    initialUrlMergeRef.current = null;
  }, [allowMerge, storedMergeView, setStoredMergeView]);

  const mergeView = allowMerge && (initialUrlMergeRef.current ?? storedMergeView);
  const setMergeView = useCallback(
    (value: boolean) => {
      const next = allowMerge && value;
      initialUrlMergeRef.current = null;
      setStoredMergeView(next);
      setLiveMergeView(next);
      if (next) {
        writeUrlPatch({ view: 'merged' });
      } else if (state.viewMode !== 'columns') {
        writeUrlPatch({ view: null });
      }
    },
    [allowMerge, setStoredMergeView, state.viewMode],
  );

  useEffect(() => {
    setLiveMergeView(mergeView && state.viewMode === 'compare');
  }, [mergeView, state.viewMode]);

  // P0-4：浏览器前进 / 后退（popstate）时从地址栏同步合并单图态，且不反向改写 URL
  useEffect(() => {
    const onPopState = (): void => {
      try {
        const q = new URLSearchParams(window.location.search);
        if (q.get('p') === 'config') return;
      } catch {
        return;
      }
      const nextMerge = allowMerge && readUrlMergeView() === true;
      initialUrlMergeRef.current = null;
      setStoredMergeView(nextMerge);
      setLiveMergeView(nextMerge);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [allowMerge, setStoredMergeView]);

  // UX-5：「按对标拆组」后的「重新合并」跨浮窗收起/重开保留；切国家/产业或做任何后续手动选品改动自动清空
  const [autoSplitUndo, setAutoSplitUndo] = usePageViewState<AutoSplitUndoState | null>(
    'picker.autoSplitUndo',
    () => null,
    isAutoSplitUndoState,
  );
  const liveMainsSig = useMemo(() => mainsUndoListSig(state.mains), [state.mains]);
  useEffect(() => {
    if (!autoSplitUndo) return;
    if (autoSplitUndo.countryCode !== state.countryCode || autoSplitUndo.industry !== state.industry) {
      setAutoSplitUndo(null);
      return;
    }
    if (liveMainsSig === autoSplitUndo.afterSig) {
      if (autoSplitUndo.pendingLiveSig != null) {
        setAutoSplitUndo({ ...autoSplitUndo, pendingLiveSig: null });
      }
      return;
    }
    if (open && autoSplitUndo.pendingLiveSig != null && liveMainsSig === autoSplitUndo.pendingLiveSig) {
      return;
    }
    setAutoSplitUndo(null);
  }, [autoSplitUndo, state.countryCode, state.industry, liveMainsSig, open, setAutoSplitUndo]);

  const populatedCount = useMemo(
    () => state.mains.filter((c) => c.main != null || c.compares.length > 0).length,
    [state.mains],
  );
  useEffect(() => {
    if (targetGroupId && state.mains.some((card) => card.id === targetGroupId)) return;
    setTargetGroupId(firstId);
  }, [state.mains, targetGroupId, firstId]);
  useEffect(() => {
    if ((state.viewMode === 'columns' || populatedCount <= 1) && mergeView) {
      setMergeView(false);
    }
  }, [state.viewMode, populatedCount, mergeView, setMergeView]);
  useEffect(() => {
    if (state.viewMode !== 'compare') return;
    if (activeId && state.mains.some((card) => card.id === activeId)) return;
    setActiveId(targetGroupId && state.mains.some((card) => card.id === targetGroupId) ? targetGroupId : firstId);
  }, [state.viewMode, state.mains, activeId, targetGroupId, firstId]);
  const effectiveAutoSplitUndo = isNormalGuestSession(session) ? null : autoSplitUndo;
  const value = useMemo<SlotUiValue>(() => ({
    activeId,
    targetGroupId,
    open,
    mergeView,
    autoSplitUndo: effectiveAutoSplitUndo,
    setActiveId,
    setTargetGroupId,
    onOpenChange,
    setMergeView,
    setAutoSplitUndo,
  }), [activeId, targetGroupId, open, mergeView, effectiveAutoSplitUndo, setMergeView, setAutoSplitUndo]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSlotUi(): SlotUiValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useSlotUi must be used inside SlotUiProvider');
  return value;
}

export function useOptionalSlotUi(): SlotUiValue | null {
  return useContext(Ctx);
}
