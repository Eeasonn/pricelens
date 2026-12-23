// 保持触发器、定位、焦点和引导事件始终可用。仅在打开时挂载选品和模板编辑器。
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type ComponentType, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { useFilters } from '../../state/FiltersContext';
import { PANEL_EXIT_MS, prefersReducedMotion } from '../../theme/motion';
import { color, radius } from '../../theme/tokens';
import { ESC_SELF_ATTR, PANEL_Z, captureFocusRestore, innerLayerOpen, panelBoxOf } from './pickerBits';
import { G, contentHeightOf } from './pickerGeometry';
import type { PickerPanel } from './ProductPickerModal';

/** 列表态面板最小宽（2026-12-10 Eason：不要自适应过窄，最小宽度放宽至 560px，窄视口兜底 100vw - 48） */
const LIST_MIN_W = 560;
/** 精细化使用引导控制选品浮窗开关与子态的自定义事件 */
export const PICKER_TOUR_CONTROL_EVENT = 'lpl:picker-tour-control';
/** 选品浮窗向交互式使用引导同步实时状态（用于用户真点击后自动推进引导） */
export const PICKER_TOUR_STATE_EVENT = 'lpl:picker-tour-state';

export interface PickerTourControlDetail {
  open: boolean;
  view?: 'list' | 'ws';
  startCreate?: boolean;
}

export function dispatchPickerControl(detail: PickerTourControlDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<PickerTourControlDetail>(PICKER_TOUR_CONTROL_EVENT, { detail }));
}

export interface PickerTourStateDetail {
  open: boolean;
  view: 'list' | 'ws';
  groupCount: number;
  draftCount: number;
  hasPendingChanges: boolean;
  justApplied?: boolean;
}

export function emitPickerTourState(detail: PickerTourStateDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<PickerTourStateDetail>(PICKER_TOUR_STATE_EVENT, { detail }));
}

// ---------------- 外壳：定位 / 关闭 / 焦点 ----------------

export interface FlyoutProps {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  children: ReactNode;
}

export default function ProductPickerFlyout({
  open, onOpenChange, children, Panel, prepare,
}: FlyoutProps & { Panel: ComponentType<ComponentProps<typeof PickerPanel>>; prepare?: () => void }) {
  const { state: filterState } = useFilters();
  const [panelW, setPanelW] = useState<number>(G.panelW);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  /** 面板当前是列表态还是编辑态放在外壳：两态定宽规则不同（列表态随内容收缩，编辑态用宽栏），落位要知道现在是哪一态 */
  const [view, setView] = useState<'list' | 'ws'>('list');
  const [pos, setPos] = useState<{ left: number; top: number; maxH: number; contentH: number; width?: number } | null>(null);
  const didFocusRef = useRef(false);
  // 退场动画：open 变假先挂 .lpl-fade-out 播 140ms 淡出再卸载；减少动态效果时瞬时
  const [renderState, setRenderState] = useState<'closed' | 'open' | 'closing'>('closed');
  useEffect(() => {
    if (open) {
      setRenderState('open');
      return;
    }
    setRenderState((s) => (s === 'open' ? 'closing' : s));
  }, [open]);
  useEffect(() => {
    if (renderState !== 'closing') return;
    const t = window.setTimeout(() => setRenderState('closed'), prefersReducedMotion() ? 0 : PANEL_EXIT_MS);
    return () => window.clearTimeout(t);
  }, [renderState]);
  useEffect(() => {
    if (renderState !== 'closed') return;
    setHost(null);
    setPos(null);
    setView('list');
    setPanelW(G.panelW);
    didFocusRef.current = false;
  }, [renderState]);

  // 列表态面板宽 = 顶栏内容的 max-content 宽，落位（panelBoxOf）那一刻还量不到——布局完成后按实测宽
  // 再钳一次横向位置（layout effect 里完成，绘制前生效，不闪）；列表 ⇄ 编辑切换、顶栏内容变化带来的
  // 宽度变化由 ResizeObserver 再触发同一件事。jsdom 量不到宽（offsetWidth = 0）时跳过。
  // 写法上两条纪律（2026-12-04 真机踩坑：进编辑态整页崩 React #185「更新深度超限」，jsdom 量不到宽测不出）：
  //  ① 不在这里用函数式 setPos——React 重放队列里的更新时，函数式更新每次产出新对象，「更新 → 提交 →
  //     再钳 → 更新」成环；② 自校 effect 不把 pos 放进依赖、每次提交后跑，拿 ref 里的最新位置比对，
  //     只有真的变了才派发一次。
  const posRef = useRef(pos);
  posRef.current = pos;
  const reclamp = useCallback((): void => {
    const el = panelRef.current;
    const rect = anchorRef.current?.getBoundingClientRect();
    const p = posRef.current;
    if (!el || !rect || !p) return;
    const width = el.offsetWidth;
    if (!width) return;
    const box = panelBoxOf(rect.left, rect.bottom, window.innerWidth, window.innerHeight, width);
    if (p.width === width && p.left === box.left) return;
    setPos({ ...p, left: box.left, width });
  }, []);
  useLayoutEffect(() => {
    if (renderState === 'open') reclamp();
  });
  useEffect(() => {
    if (renderState !== 'open' || typeof ResizeObserver === 'undefined') return;
    const el = panelRef.current;
    if (!el) return;
    const ro = new ResizeObserver(reclamp);
    ro.observe(el);
    return () => ro.disconnect();
  }, [renderState, reclamp]);

  // 落位：触发器左下 + 4，不纵向翻转；只横向钳制在视口 24 内。内容区高按视口算一次（打开 / resize）
  useEffect(() => {
    if (!open) return;
    const measure = (ev?: Event): void => {
      // 面板是 fixed 定位：面板内部的滚动（列表、级联列、面板自身）不改变触发器位置，不必重定位——
      // 否则滚一帧就重算一次落位、整棵面板跟着重渲染（2026-12-04 审计修复 D-40）
      const target = ev?.target;
      if (target instanceof Node && panelRef.current?.contains(target)) return;
      setHost(document.body);
      const rect = anchorRef.current?.getBoundingClientRect();
      if (!rect) return;
      const box = panelBoxOf(rect.left, rect.bottom, window.innerWidth, window.innerHeight, panelW);
      setPos({ ...box, contentH: contentHeightOf(box.top, window.innerHeight) });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { capture: true, passive: true });
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, { capture: true });
    };
  }, [open, panelW]);

  // 焦点归还：关闭时把焦点还回触发器
  useEffect(() => {
    if (!open) return;
    const restore = captureFocusRestore();
    return () => restore();
  }, [open]);
  useEffect(() => {
    if (!open || !pos || didFocusRef.current) return;
    didFocusRef.current = true;
    panelRef.current?.focus();
  }, [open, pos]);

  // 外点应用并关闭：锚点、本浮层、嵌套弹层内的点击不关；点外部空白区等同点击「应用」
  const commitAndCloseRef = useRef<(() => void) | null>(null);
  const discardAndCloseRef = useRef<(() => void) | null>(null);
  const commitOnlyRef = useRef<(() => void) | null>(null);
  const closeReasonRef = useRef<'commit' | 'discard' | null>(null);
  const prevOpenRef = useRef(open);
  const flyoutOpenViewRef = useRef<'list' | 'ws' | null>(null);
  useEffect(() => {
    if (open) {
      if (!prevOpenRef.current) {
        const nextView = flyoutOpenViewRef.current ?? 'list';
        flyoutOpenViewRef.current = null;
        setView(nextView);
        didFocusRef.current = false;
      }
      closeReasonRef.current = null;
    } else if (prevOpenRef.current && closeReasonRef.current == null) {
      commitOnlyRef.current?.();
    }
    prevOpenRef.current = open;
  }, [open]);

  const handleCommitClose = useCallback((): void => {
    closeReasonRef.current = 'commit';
    onOpenChange(false);
    emitPickerTourState({ open: false, view: 'list', groupCount: 0, draftCount: 0, hasPendingChanges: false, justApplied: true });
  }, [onOpenChange]);
  const handleDiscardClose = useCallback((): void => {
    closeReasonRef.current = 'discard';
    onOpenChange(false);
    emitPickerTourState({ open: false, view: 'list', groupCount: 0, draftCount: 0, hasPendingChanges: false, justApplied: false });
  }, [onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent): void => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      if (anchorRef.current?.contains(t)) return;
      if (t.closest('[data-lpl-picker-panel]')) return;
      if (t.closest('[data-testid="onboarding-tour"], .ant-popover, .ant-select-dropdown, .ant-dropdown, .ant-modal, .ant-modal-mask, .ant-message')) return;
      if (commitAndCloseRef.current) commitAndCloseRef.current();
      else handleCommitClose();
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open, handleCommitClose]);

  // 精细化使用引导联动：按需展开选品浮窗（列表态 / 工作区）或在结束时无损收起
  const tourRequestedViewRef = useRef<'list' | 'ws' | null>(null);
  useEffect(() => {
    const onTourControl = (ev: Event): void => {
      const detail = (ev as CustomEvent<PickerTourControlDetail>).detail;
      if (!detail) return;
      if (!detail.open) {
        flyoutOpenViewRef.current = null;
        tourRequestedViewRef.current = null;
        if (discardAndCloseRef.current) discardAndCloseRef.current();
        else handleDiscardClose();
        return;
      }
      const desiredView: 'list' | 'ws' =
        detail.view ?? (detail.startCreate && filterState.mains.length === 0 ? 'ws' : 'list');
      if (!open) {
        flyoutOpenViewRef.current = desiredView;
        tourRequestedViewRef.current = desiredView;
        setView(desiredView);
        onOpenChange(true);
      }
    };
    window.addEventListener(PICKER_TOUR_CONTROL_EVENT, onTourControl);
    return () => window.removeEventListener(PICKER_TOUR_CONTROL_EVENT, onTourControl);
  }, [open, onOpenChange, handleDiscardClose, filterState.mains.length]);

  // Esc 关闭（内层弹层 / 自管 Esc 控件 / 编辑态先处理，列表态 Esc 放弃未应用改动并关闭）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        const t = e.target instanceof Element ? e.target : null;
        if (innerLayerOpen() || t?.closest(`[${ESC_SELF_ATTR}]`) != null) return;
        if (discardAndCloseRef.current) discardAndCloseRef.current();
        else handleDiscardClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, handleDiscardClose]);

  return (
    <>
      <span ref={anchorRef} onPointerEnter={prepare} onFocus={prepare} onPointerDown={prepare} style={{ display: 'inline-flex', flex: 1, minWidth: 0 }}>
        {children}
      </span>
      {renderState !== 'closed' && host && createPortal(
        <div
          ref={panelRef}
          data-lpl-picker-panel
          className={renderState === 'closing' ? 'lpl-fade-out' : 'lpl-fade-in'}
          id="product-picker-dropdown"
          role="dialog"
          aria-label="产业与产品"
          data-testid="product-picker-dropdown"
          tabIndex={-1}
          style={{
            position: 'fixed',
            left: pos?.left,
            top: pos?.top,
            // 列表态：宽 = 内容自适应（max-content），最小 560px、上限 920px / 100vw − 48，确保同型号多配置胶囊 + 「+」按钮同排显示不折行；编辑态：max(panelW, 四列内容宽 + 32)
            width: view === 'list' ? 'max-content' : `min(${panelW}px, calc(100vw - 48px))`,
            maxWidth: view === 'list' ? 'min(920px, calc(100vw - 48px))' : 'calc(100vw - 48px)',
            minWidth: view === 'list' ? `min(${LIST_MIN_W}px, calc(100vw - 48px))` : undefined,
            maxHeight: pos?.maxH,
            overflowY: 'auto',
            overflowX: 'hidden',
            zIndex: PANEL_Z,
            background: color.canvas,
            borderRadius: radius.modal,
            border: '1px solid rgba(0, 0, 0, 0.07)',
            boxShadow: '0 2px 4px rgba(0, 0, 0, 0.03), 0 12px 32px -8px rgba(0, 0, 0, 0.11), 0 0 0 1px rgba(0, 0, 0, 0.06)',
            boxSizing: 'border-box',
            transformOrigin: 'top left',
          }}
        >
          <Panel
            open={open}
            contentH={pos?.contentH ?? G.contentH}
            onClose={handleDiscardClose}
            onCommitClose={handleCommitClose}
            commitAndCloseRef={commitAndCloseRef}
            discardAndCloseRef={discardAndCloseRef}
            commitOnlyRef={commitOnlyRef}
            view={view}
            onViewChange={setView}
            onPanelWidthChange={setPanelW}
            tourRequestedViewRef={tourRequestedViewRef}
          />
        </div>,
        host,
      )}
    </>
  );
}
