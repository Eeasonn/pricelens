// ============================================================
// useFlipLayout（借鉴 LeiBox collection-layout-morph）
// 利用原生 Web Animations API 在视图/筛选切换前后做 FLIP 连续位移过渡，
// 保持视觉锚点；在 jsdom 或 prefers-reduced-motion 下自动降级静默。
// ============================================================
import { useLayoutEffect, useRef } from 'react';

export function useFlipLayout(containerRef: React.RefObject<HTMLElement | null>, deps: readonly unknown[]): void {
  const rectsRef = useRef<Map<string, DOMRect>>(new Map());

  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const nodes = [...root.querySelectorAll<HTMLElement>('[data-flip-key]')];
    const nextRects = new Map<string, DOMRect>();
    for (const el of nodes) {
      const key = el.dataset.flipKey;
      if (!key) continue;
      const rect = el.getBoundingClientRect();
      nextRects.set(key, rect);
      const prev = rectsRef.current.get(key);
      if (prev && !reduced && typeof el.animate === 'function') {
        const dx = prev.left - rect.left;
        const dy = prev.top - rect.top;
        const sx = prev.width / Math.max(1, rect.width);
        const sy = prev.height / Math.max(1, rect.height);
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || Math.abs(sx - 1) > 0.02 || Math.abs(sy - 1) > 0.02) {
          el.animate(
            [
              { transformOrigin: 'top left', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
              { transformOrigin: 'top left', transform: 'translate(0, 0) scale(1, 1)' },
            ],
            { duration: 240, easing: 'cubic-bezier(0.25, 0.8, 0.3, 1)' },
          );
        }
      }
    }
    rectsRef.current = nextRects;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
