import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useFilters } from '../../state/FiltersContext';
import usePageViewState from '../../state/usePageViewState';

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
  const [mergeView, setMergeView] = usePageViewState<boolean>('dashboard.mergeView', () => false);
  useEffect(() => {
    if (targetGroupId && state.mains.some((card) => card.id === targetGroupId)) return;
    setTargetGroupId(firstId);
  }, [state.mains, targetGroupId, firstId]);
  useEffect(() => {
    if (state.viewMode === 'columns' && mergeView) setMergeView(false);
  }, [state.viewMode, mergeView, setMergeView]);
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
