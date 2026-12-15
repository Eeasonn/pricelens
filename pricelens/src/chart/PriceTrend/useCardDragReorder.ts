// ============================================================
// 整卡实时指针拖拽重排 + FLIP 邻卡滑移动画 Hook（分图与品牌分列共用）
// - 取代原生 HTML5 draggable（消除半透明鬼影与原地不动）；
// - 拖动过程零 60fps React 重渲染：直接通过 DOM transform/zIndex/boxShadow 实时跟随指针；
// - 跨过相邻卡片几何中线即实时换位，并用 Web Animations API（useLayoutEffect FLIP）
//   为所有邻卡补间（点击 ‹ › 换位按钮前调用 captureRects() 同样触发 FLIP）；
// - 支持容器边缘自动滚动、Escape / pointercancel 回退原始顺序、jsdom 与
//   prefers-reduced-motion 自动降级。
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { prefersReducedMotion } from '../../theme/motion';
import { motion, shadow } from '../../theme/tokens';

const DRAG_THRESHOLD_PX = 5;
const SWAP_HYSTERESIS_PX = 6;
const EDGE_SCROLL_ZONE_PX = 48;
const EDGE_SCROLL_MAX_STEP = 12;

export interface CardDragReorderOptions {
  keys: readonly string[];
  onReorder: (fromKey: string, toKey: string) => void;
  onRestoreOrder?: (originalKeys: string[]) => void;
  scrollerRef?: RefObject<HTMLDivElement | null>;
  disabled?: boolean;
}

interface ActiveDrag {
  key: string;
  pointerId: number;
  startX: number;
  lastClientX: number;
  startScrollLeft: number;
  startVisualContentLeft: number;
  prevBaseContentLeft: number;
  slotShift: number;
  lastDx: number;
  cardWidth: number;
  active: boolean;
  originalKeys: string[];
  handleEl: HTMLElement | null;
  prevUserSelect: string;
  prevSnapType: string;
  lastSwapAt: number;
}

interface CapturedRect {
  left: number;
  scrollLeft: number;
}

interface RestBox {
  center: number;
  width: number;
}

export function useCardDragReorder(opts: CardDragReorderOptions) {
  const { keys, onReorder, onRestoreOrder, scrollerRef, disabled } = opts;
  const [draggingKey, setDraggingKey] = useState<string | null>(null);

  const keysRef = useRef<readonly string[]>(keys);
  keysRef.current = keys;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
  const onRestoreRef = useRef(onRestoreOrder);
  onRestoreRef.current = onRestoreOrder;
  const scrollerRefRef = useRef(scrollerRef);
  scrollerRefRef.current = scrollerRef;

  const elementsRef = useRef<Map<string, HTMLElement>>(new Map());
  const prevLeftsRef = useRef<Map<string, CapturedRect> | null>(null);
  const swappingKeyRef = useRef<string | null>(null);
  const restBoxesRef = useRef<Map<string, RestBox>>(new Map());
  const dragRef = useRef<ActiveDrag | null>(null);
  const edgeRafRef = useRef<number | null>(null);
  const cleanupWinRef = useRef<(() => void) | null>(null);

  const setCardRef = useCallback(
    (key: string) => (el: HTMLElement | null) => {
      if (el) elementsRef.current.set(key, el);
      else elementsRef.current.delete(key);
    },
    [],
  );

  const getScrollLeft = (): number => scrollerRefRef.current?.current?.scrollLeft ?? 0;

  /** 记录所有当前卡片的视觉左缘（‹ › 换位或实时换位前调用，供 useLayoutEffect 算 FLIP） */
  const captureRects = useCallback(() => {
    const scrollLeft = getScrollLeft();
    const m = new Map<string, CapturedRect>();
    for (const k of keysRef.current) {
      const el = elementsRef.current.get(k);
      if (!el) continue;
      m.set(k, { left: el.getBoundingClientRect().left, scrollLeft });
    }
    prevLeftsRef.current = m;
  }, []);

  const refreshRestBoxes = useCallback(() => {
    const scrollLeft = getScrollLeft();
    const next = new Map<string, RestBox>();
    for (const k of keysRef.current) {
      const el = elementsRef.current.get(k);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      next.set(k, { center: r.left + scrollLeft + r.width / 2, width: r.width });
    }
    restBoxesRef.current = next;
  }, []);

  const applyDragVisual = useCallback((d: ActiveDrag): number => {
    const el = elementsRef.current.get(d.key);
    if (!el) return 0;
    const dx = d.lastClientX - d.startX + (getScrollLeft() - d.startScrollLeft) - d.slotShift;
    d.lastDx = dx;
    el.style.transform = `translate3d(${dx}px, -3px, 0) scale(1.01)`;
    el.style.zIndex = '12';
    el.style.boxShadow = shadow.l5;
    el.style.transition = 'none';
    return dx;
  }, []);

  const checkMidpointSwap = useCallback((d: ActiveDrag) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - d.lastSwapAt < 40) return;
    const ordered = keysRef.current;
    const idx = ordered.indexOf(d.key);
    if (idx < 0) return;
    const curScrollLeft = getScrollLeft();
    const curVisualContentLeft =
      d.startVisualContentLeft + (d.lastClientX - d.startX) + (curScrollLeft - d.startScrollLeft);
    const curCenter = curVisualContentLeft + d.cardWidth / 2;

    if (idx > 0) {
      const leftKey = ordered[idx - 1];
      const leftBox = restBoxesRef.current.get(leftKey);
      if (leftBox && curCenter < leftBox.center - SWAP_HYSTERESIS_PX) {
        d.lastSwapAt = now;
        swappingKeyRef.current = d.key;
        captureRects();
        onReorderRef.current(d.key, leftKey);
        return;
      }
    }
    if (idx < ordered.length - 1) {
      const rightKey = ordered[idx + 1];
      const rightBox = restBoxesRef.current.get(rightKey);
      if (rightBox && curCenter > rightBox.center + SWAP_HYSTERESIS_PX) {
        d.lastSwapAt = now;
        swappingKeyRef.current = d.key;
        captureRects();
        onReorderRef.current(d.key, rightKey);
      }
    }
  }, [captureRects]);

  const stopEdgeScroll = useCallback(() => {
    if (edgeRafRef.current != null) {
      cancelAnimationFrame(edgeRafRef.current);
      edgeRafRef.current = null;
    }
  }, []);

  const clearDragStyles = useCallback((el: HTMLElement | undefined) => {
    if (!el) return;
    el.style.transform = '';
    el.style.zIndex = '';
    el.style.boxShadow = '';
    el.style.transition = '';
  }, []);

  const finishDrag = useCallback(
    (mode: 'commit' | 'cancel') => {
      const d = dragRef.current;
      dragRef.current = null;
      stopEdgeScroll();
      cleanupWinRef.current?.();
      cleanupWinRef.current = null;
      if (!d) return;

      const scroller = scrollerRefRef.current?.current;
      if (d.active) {
        if (typeof document !== 'undefined') document.body.style.userSelect = d.prevUserSelect;
        if (scroller) scroller.style.scrollSnapType = d.prevSnapType;
        if (d.handleEl?.hasPointerCapture?.(d.pointerId)) {
          try {
            d.handleEl.releasePointerCapture(d.pointerId);
          } catch {
            /* noop */
          }
        }
      }

      const el = elementsRef.current.get(d.key);
      const lastDx = d.lastDx;
      clearDragStyles(el);

      if (mode === 'cancel' && d.active) {
        const curKeys = [...keysRef.current];
        const changed =
          curKeys.length !== d.originalKeys.length || curKeys.some((k, i) => k !== d.originalKeys[i]);
        if (changed) {
          captureRects();
          onRestoreRef.current?.(d.originalKeys);
        }
      } else if (
        mode === 'commit' &&
        d.active &&
        el &&
        !prefersReducedMotion() &&
        typeof el.animate === 'function' &&
        Math.abs(lastDx) > 0.5
      ) {
        el.animate(
          [
            { transform: `translate3d(${lastDx}px, -3px, 0) scale(1.01)`, boxShadow: shadow.l5 },
            { transform: 'translate3d(0, 0, 0) scale(1)', boxShadow: 'none' },
          ],
          { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        );
      }

      setDraggingKey(null);
    },
    [captureRects, clearDragStyles, stopEdgeScroll],
  );

  // keys 顺序变化后执行 FLIP 滑移动画，并同步修正正在拖拽卡片的槽位位移
  const keysSig = keys.join('|');
  useLayoutEffect(() => {
    const prevMap = prevLeftsRef.current;
    const swapKey = swappingKeyRef.current;
    prevLeftsRef.current = null;
    swappingKeyRef.current = null;

    const d = dragRef.current;
    const scroller = scrollerRefRef.current?.current;
    const curScrollLeft = scroller?.scrollLeft ?? 0;

    // 若被拖卡片发生实时换位：临时清掉 inline transform 测出新槽位基准左缘，
    // 再按 slotShift 补偿并立即写回 transform，确保视觉上纹丝不动
    if (d && d.active && swapKey === d.key) {
      const dragEl = elementsRef.current.get(d.key);
      if (dragEl) {
        dragEl.style.transform = '';
        const newBaseViewportLeft = dragEl.getBoundingClientRect().left;
        const newBaseContentLeft = newBaseViewportLeft + curScrollLeft;
        d.slotShift += newBaseContentLeft - d.prevBaseContentLeft;
        d.prevBaseContentLeft = newBaseContentLeft;
        applyDragVisual(d);
      }
    }

    const reduced = prefersReducedMotion();
    const targetBoxes = new Map<string, RestBox>();
    const animQueue: Array<{ el: HTMLElement; deltaX: number }> = [];

    for (const k of keysRef.current) {
      const el = elementsRef.current.get(k);
      if (!el) continue;
      if (d && d.active && k === d.key) {
        // 拖拽卡片的休息位以当前无偏移公式估算，免破坏 transform
        targetBoxes.set(k, { center: d.prevBaseContentLeft + d.cardWidth / 2, width: d.cardWidth });
        continue;
      }
      if (prevMap && !reduced && typeof el.getAnimations === 'function') {
        for (const anim of el.getAnimations()) anim.cancel();
      }
      const nextRect = el.getBoundingClientRect();
      targetBoxes.set(k, { center: nextRect.left + curScrollLeft + nextRect.width / 2, width: nextRect.width });
      const prev = prevMap?.get(k);
      if (prev && !reduced && typeof el.animate === 'function') {
        const prevViewportAtCurScroll = prev.left - (curScrollLeft - prev.scrollLeft);
        const deltaX = prevViewportAtCurScroll - nextRect.left;
        if (Math.abs(deltaX) > 1) animQueue.push({ el, deltaX });
      }
    }

    restBoxesRef.current = targetBoxes;

    for (const { el, deltaX } of animQueue) {
      el.animate(
        [{ transform: `translate3d(${deltaX}px, 0, 0)` }, { transform: 'translate3d(0, 0, 0)' }],
        { duration: motion.base, easing: motion.enter },
      );
    }
  }, [keysSig, applyDragVisual]);

  // 组件卸载清理
  useEffect(() => () => finishDrag('cancel'), [finishDrag]);

  const startEdgeLoop = useCallback(() => {
    if (edgeRafRef.current != null) return;
    const tick = () => {
      const d = dragRef.current;
      const scroller = scrollerRefRef.current?.current;
      if (!d || !d.active || !scroller || scroller.scrollWidth <= scroller.clientWidth) {
        edgeRafRef.current = null;
        return;
      }
      const sr = scroller.getBoundingClientRect();
      let step = 0;
      if (d.lastClientX < sr.left + EDGE_SCROLL_ZONE_PX && scroller.scrollLeft > 0) {
        const t = Math.min(1, (sr.left + EDGE_SCROLL_ZONE_PX - d.lastClientX) / EDGE_SCROLL_ZONE_PX);
        step = -Math.max(2, Math.round(t * EDGE_SCROLL_MAX_STEP));
      } else if (
        d.lastClientX > sr.right - EDGE_SCROLL_ZONE_PX &&
        scroller.scrollLeft < scroller.scrollWidth - scroller.clientWidth
      ) {
        const t = Math.min(1, (d.lastClientX - (sr.right - EDGE_SCROLL_ZONE_PX)) / EDGE_SCROLL_ZONE_PX);
        step = Math.max(2, Math.round(t * EDGE_SCROLL_MAX_STEP));
      }
      if (step !== 0) {
        scroller.scrollLeft += step;
        applyDragVisual(d);
        checkMidpointSwap(d);
        edgeRafRef.current = requestAnimationFrame(tick);
      } else {
        edgeRafRef.current = null;
      }
    };
    edgeRafRef.current = requestAnimationFrame(tick);
  }, [applyDragVisual, checkMidpointSwap]);

  const handlePointerDown = useCallback(
    (key: string) => (e: ReactPointerEvent<HTMLElement>) => {
      if (disabled || e.button !== 0 || keysRef.current.length <= 1) return;
      const target = e.target as Element | null;
      if (target) {
        if (target.closest('button, a, input, select, textarea, [role="slider"], [data-no-drag="true"]')) return;
        const roleBtn = target.closest('[role="button"]');
        if (roleBtn && !roleBtn.hasAttribute('data-drag-grip')) return;
      }

      e.stopPropagation();
      // 防止未收尾的旧拖拽句柄在重入 pointerdown 时残留 window 全局监听器
      if (dragRef.current) finishDrag('cancel');
      const handleEl = e.currentTarget;
      const scroller = scrollerRefRef.current?.current;
      const startScrollLeft = scroller?.scrollLeft ?? 0;

      dragRef.current = {
        key,
        pointerId: e.pointerId,
        startX: e.clientX,
        lastClientX: e.clientX,
        startScrollLeft,
        startVisualContentLeft: 0,
        prevBaseContentLeft: 0,
        slotShift: 0,
        lastDx: 0,
        cardWidth: 0,
        active: false,
        originalKeys: [...keysRef.current],
        handleEl,
        prevUserSelect: typeof document !== 'undefined' ? document.body.style.userSelect : '',
        prevSnapType: scroller?.style.scrollSnapType ?? '',
        lastSwapAt: 0,
      };

      const onWinMove = (ev: PointerEvent) => {
        const d = dragRef.current;
        if (!d || ev.pointerId !== d.pointerId) return;
        d.lastClientX = ev.clientX;
        if (!d.active) {
          if (Math.abs(ev.clientX - d.startX) < DRAG_THRESHOLD_PX) return;
          const cardEl = elementsRef.current.get(d.key);
          if (!cardEl) return;
          const sc = scrollerRefRef.current?.current;
          const curScroll = sc?.scrollLeft ?? 0;
          const rect = cardEl.getBoundingClientRect();
          d.active = true;
          d.prevBaseContentLeft = rect.left + curScroll;
          d.startVisualContentLeft = rect.left + curScroll;
          d.cardWidth = rect.width;
          refreshRestBoxes();
          if (typeof document !== 'undefined') document.body.style.userSelect = 'none';
          if (sc) sc.style.scrollSnapType = 'none';
          if (d.handleEl?.setPointerCapture) {
            try {
              d.handleEl.setPointerCapture(d.pointerId);
            } catch {
              /* jsdom 或已释放时忽略 */
            }
          }
          setDraggingKey(d.key);
        }
        applyDragVisual(d);
        checkMidpointSwap(d);
        startEdgeLoop();
      };

      const onWinUp = (ev: PointerEvent) => {
        const d = dragRef.current;
        if (!d || ev.pointerId !== d.pointerId) return;
        finishDrag('commit');
      };

      const onWinCancel = (ev: PointerEvent) => {
        const d = dragRef.current;
        if (!d || ev.pointerId !== d.pointerId) return;
        finishDrag('cancel');
      };

      const onWinBlur = () => {
        if (!dragRef.current) return;
        finishDrag('cancel');
      };

      const onWinKeyDown = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape') return;
        const d = dragRef.current;
        if (!d) return;
        if (d.active) {
          ev.preventDefault();
          ev.stopPropagation();
        }
        finishDrag('cancel');
      };

      window.addEventListener('pointermove', onWinMove);
      window.addEventListener('pointerup', onWinUp);
      window.addEventListener('pointercancel', onWinCancel);
      window.addEventListener('blur', onWinBlur);
      window.addEventListener('keydown', onWinKeyDown, true);
      cleanupWinRef.current = () => {
        window.removeEventListener('pointermove', onWinMove);
        window.removeEventListener('pointerup', onWinUp);
        window.removeEventListener('pointercancel', onWinCancel);
        window.removeEventListener('blur', onWinBlur);
        window.removeEventListener('keydown', onWinKeyDown, true);
      };
    },
    [disabled, applyDragVisual, checkMidpointSwap, finishDrag, refreshRestBoxes, startEdgeLoop],
  );

  const dragHandleProps = useCallback(
    (key: string): { onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void; style: CSSProperties } => ({
      onPointerDown: handlePointerDown(key),
      style: {
        cursor: disabled || keys.length <= 1 ? undefined : draggingKey === key ? 'grabbing' : 'grab',
        userSelect: 'none',
        touchAction: 'pan-y',
      },
    }),
    [handlePointerDown, disabled, keys.length, draggingKey],
  );

  return {
    draggingKey,
    setCardRef,
    captureRects,
    dragHandleProps,
    isDraggingCard: (key: string) => draggingKey === key,
  };
}
