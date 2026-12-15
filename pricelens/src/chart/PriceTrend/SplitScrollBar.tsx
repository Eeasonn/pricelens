// ============================================================
// 分离轨道的常驻横向滑动块（第七十九轮）：macOS 原生滚动条悬浮且自动隐藏，
// 用户感知不到右侧还有面板——这里在轨道底部放一条高显性滑动块：溢出时才
// 渲染，支持拖拽滑块与点击轨道跳转；容器原生滚动条已隐藏（index.css）。
// 2026-12-03 重设计（Eason：「新设计一下滚动条…包括这个横向的」）：与全站滚动条同族的
// 「轨 + 胶囊滑块」——浅轨贯通整条（看得出两边还有多少），滑块骑在轨上、中间三点握柄
// 提示可拖；静止 / 悬停 / 拖动逐级加深（tokens.scrollbar，样式在 index.css）。
// 此前是 12px 淡底 + 大块浅灰条，读起来像进度条。
// ============================================================
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { scrollbar } from '../../theme/tokens';

export default function SplitScrollBar({
  trackRef,
  ariaLabel = '面板轨道横向滑动块',
  title = '拖动滑块、点击轨道或使用左右方向键查看更多面板',
  contentKey,
}: {
  trackRef: RefObject<HTMLDivElement | null>;
  ariaLabel?: string;
  title?: string;
  /** 轨道内卡片集合/数量变化时的轻量签名，用于刷新监听而无需每帧无依赖重测 */
  contentKey?: string | number;
}) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startLeft: number } | null>(null);
  const [st, setSt] = useState({ frac: 0, ratio: 1 });
  const [dragging, setDragging] = useState(false);

  const sync = (): void => {
    const el = trackRef.current;
    if (!el) return;
    const max = Math.max(0, el.scrollWidth - el.clientWidth);
    setSt((prev) => {
      const next = {
        frac: max > 0 ? Math.min(1, Math.max(0, el.scrollLeft / max)) : 0,
        ratio: el.scrollWidth > 0 ? Math.min(1, el.clientWidth / el.scrollWidth) : 1,
      };
      return prev.frac === next.frac && prev.ratio === next.ratio ? prev : next;
    });
  };

  // 监听 scroll / resize / ResizeObserver / MutationObserver / 字体就绪（不再使用无依赖 useEffect 每渲染强迫回流）
  useEffect(() => {
    sync();
    const el = trackRef.current;
    if (!el) return;
    el.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
    document.fonts?.ready?.then(sync).catch(() => {});
    const t = window.setTimeout(sync, 250);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    ro?.observe(el);
    for (let i = 0; i < el.children.length; i += 1) ro?.observe(el.children[i]);
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
      if (ro) {
        ro.disconnect();
        ro.observe(el);
        for (let i = 0; i < el.children.length; i += 1) ro.observe(el.children[i]);
      }
      sync();
    });
    mo?.observe(el, { childList: true });
    return () => {
      el.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
      window.clearTimeout(t);
      ro?.disconnect();
      mo?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentKey]);

  if (st.ratio >= 0.999) return null; // 放得下就不出现
  const thumbW = Math.max(10, st.ratio * 100);
  const scrollToFraction = (frac: number): void => {
    const el = trackRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    el.scrollLeft = Math.max(0, Math.min(max, frac * max));
  };
  const endDrag = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      /* 指针已非 active 时忽略 */
    }
  };
  return (
    <div
      ref={barRef}
      className="lpl-split-bar"
      data-export-hide="true"
      role="scrollbar"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(st.frac * 100)}
      title={title}
      onKeyDown={(e) => {
        const el = trackRef.current;
        if (!el) return;
        const max = Math.max(0, el.scrollWidth - el.clientWidth);
        if (max <= 0) return;
        const step = Math.max(40, Math.round(el.clientWidth * 0.25));
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          el.scrollLeft = Math.max(0, el.scrollLeft - step);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          el.scrollLeft = Math.min(max, el.scrollLeft + step);
        } else if (e.key === 'Home') {
          e.preventDefault();
          el.scrollLeft = 0;
        } else if (e.key === 'End') {
          e.preventDefault();
          el.scrollLeft = max;
        }
      }}
      onPointerDown={(e) => {
        // 点击轨道空白（轨道条或整条的留白）：滑块中心对准点击处，再按可移动行程 [0, 1 - thumbW/100] 换算比例
        const railOnly = e.target === e.currentTarget || (e.target as HTMLElement).classList?.contains('lpl-split-bar-rail');
        if (!railOnly) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const thumbFrac = thumbW / 100;
        const travel = Math.max(0.001, 1 - thumbFrac);
        scrollToFraction(((e.clientX - rect.left) / Math.max(1, rect.width) - thumbFrac / 2) / travel);
      }}
      style={{ position: 'relative', height: scrollbar.barLane, marginTop: 4, cursor: 'pointer' }}
    >
      <span className="lpl-split-bar-rail" aria-hidden="true" />
      <div
        role="presentation"
        className={dragging ? 'lpl-split-bar-thumb is-dragging' : 'lpl-split-bar-thumb'}
        onPointerDown={(e: ReactPointerEvent<HTMLDivElement>) => {
          e.stopPropagation();
          const el = trackRef.current;
          if (!el) return;
          dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startLeft: el.scrollLeft };
          setDragging(true);
          try {
            e.currentTarget.setPointerCapture?.(e.pointerId);
          } catch {
            /* jsdom 或指针已抬起时忽略 */
          }
        }}
        onPointerMove={(e: ReactPointerEvent<HTMLDivElement>) => {
          const el = trackRef.current;
          const d = dragRef.current;
          if (!el || !d || e.pointerId !== d.pointerId) return;
          const barW = barRef.current?.clientWidth ?? 1;
          const max = Math.max(0, el.scrollWidth - el.clientWidth);
          const travelPx = Math.max(1, barW * (1 - thumbW / 100));
          el.scrollLeft = Math.max(0, Math.min(max, d.startLeft + ((e.clientX - d.startX) / travelPx) * max));
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={(e: ReactPointerEvent<HTMLDivElement>) => {
          const d = dragRef.current;
          if (!d || e.pointerId !== d.pointerId) return;
          dragRef.current = null;
          setDragging(false);
        }}
        style={{ left: `${st.frac * (100 - thumbW)}%`, width: `${thumbW}%` }}
      >
        <span className="lpl-split-bar-grip" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </div>
    </div>
  );
}
