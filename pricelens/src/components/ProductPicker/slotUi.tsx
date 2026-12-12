import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useFilters } from '../../state/FiltersContext';
import usePageViewState from '../../state/usePageViewState';
import { readUrlMergeView, setLiveMergeView } from '../../state/urlSync';
import { writeUrlPatch } from '../../state/urlPatch';

interface SlotUiValue {
  activeId: string | null;
  targetGroupId: string | null;
  open: boolean;
  mergeView: boolean;
  setActiveId: (id: string | null) => void;
  setTargetGroupId: (id: string) => void;
  onOpenChange: (open: boolean) => void;
  setMergeView: (value: boolean) => void;
}

const Ctx = createContext<SlotUiValue | null>(null);

export function SlotUiProvider({ children }: { children: ReactNode }) {
  const { state } = useFilters();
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
    if (initialUrlMergeRef.current !== null && storedMergeView !== initialUrlMergeRef.current) {
      setStoredMergeView(initialUrlMergeRef.current);
    }
    initialUrlMergeRef.current = null;
  }, [storedMergeView, setStoredMergeView]);

  const mergeView = initialUrlMergeRef.current ?? storedMergeView;
  const setMergeView = useCallback(
    (value: boolean) => {
      initialUrlMergeRef.current = null;
      setStoredMergeView(value);
      setLiveMergeView(value);
      if (value) {
        writeUrlPatch({ view: 'merged' });
      } else if (state.viewMode !== 'columns') {
        writeUrlPatch({ view: null });
      }
    },
    [setStoredMergeView, state.viewMode],
  );

  useEffect(() => {
    setLiveMergeView(mergeView && state.viewMode === 'compare');
  }, [mergeView, state.viewMode]);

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
  const value = useMemo<SlotUiValue>(() => ({
    activeId,
    targetGroupId,
    open,
    mergeView,
    setActiveId,
    setTargetGroupId,
    onOpenChange,
    setMergeView,
  }), [activeId, targetGroupId, open, mergeView, setMergeView]);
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
