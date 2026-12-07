// ============================================================
// 选品浮窗 · 产品组列表的纵向滑动块（2026-12-04 Eason：「删除这个位置，直接在筛选器中上下滑动即可
// 查看更多产品；纵向上要出现和主图横向滚动条风格一致的滚动条」）：分图横向滑动块（SplitScrollBar）
// 转九十度的同款——轨 = 2px 细线贯通整条，滑块 = 10px 胶囊 + 竖排三点握柄，三档透明灰
// （鼠标离开列表 / 在列表或滑动块上 / 拖动）；列表溢出时才渲染。
// 滚动的是列表本身：触控板 / 滚轮照常，这里补上拖拽滑块、点击轨跳转、滚轮与键盘。
// 列表的原生滚动条已隐藏（.lpl-picker-list，index.css）；样式类 .lpl-vbar*，数值同 tokens.scrollbar。
// ============================================================
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { scrollbar } from '../../theme/tokens';

/** PageUp / PageDown 翻过一屏的九成（留一截做上下文） */
const PAGE_SKIP = 0.9;

export default function PickerListScrollBar({ listRef, ariaLabel = '产品组列表纵向滑动块' }: { listRef: RefObject<HTMLDivElement | null>; ariaLabel?: string }) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startY: number; startTop: number } | null>(null);
  const roRef = useRef<ResizeObserver | null>(null);
  const observedRef = useRef<{ child: Element | null; bar: Element | null }>({ child: null, bar: null });
  const [st, setSt] = useState({ frac: 0, ratio: 1, laneH: 0 });
  /** st 的最新值（含已派发未提交的）：scroll / ResizeObserver 回调在渲染之外调用 sync，靠它比对、去重 */
  const stRef = useRef(st);
  stRef.current = st;
  const [dragging, setDragging] = useState(false);

  const sync = (): void => {
    const el = listRef.current;
    if (!el) return;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    const next = {
      frac: max > 0 ? Math.min(1, Math.max(0, el.scrollTop / max)) : 0,
      ratio: el.scrollHeight > 0 ? Math.min(1, el.clientHeight / el.scrollHeight) : 1,
      laneH: barRef.current?.clientHeight ?? 0,
    };
    // 没变就不派发（每渲染自校会高频调用；无变化的更新入队后会被 React 重放，见 ProductPickerModal reclamp 的说明）
    const prev = stRef.current;
    if (prev.frac === next.frac && prev.ratio === next.ratio && prev.laneH === next.laneH) return;
    stRef.current = next;
    setSt(next);
  };

  const visible = st.ratio < 0.999;

  // 与 SplitScrollBar 同一套监听：scroll / resize 事件 + 字体就绪 + ResizeObserver（列表、首子元素、本条）
  // + MutationObserver（切换品牌替换 colBody 子树时重新挂接 ResizeObserver）；
  // 首次用 layout effect：滑块长度要量到轨高才准，赶在绘制前算完，不闪一帧错的。
  useLayoutEffect(() => {
    sync();
    const el = listRef.current;
    if (!el) return;
    el.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
    document.fonts?.ready?.then(sync).catch(() => {});
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    roRef.current = ro;
    if (ro) {
      ro.observe(el);
      if (el.firstElementChild) {
        ro.observe(el.firstElementChild);
        observedRef.current.child = el.firstElementChild;
      }
      if (barRef.current) {
        ro.observe(barRef.current);
        observedRef.current.bar = barRef.current;
      }
    }
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
      const nextChild = el.firstElementChild;
      if (ro && nextChild !== observedRef.current.child) {
        if (observedRef.current.child) ro.unobserve(observedRef.current.child);
        observedRef.current.child = nextChild;
        if (nextChild) ro.observe(nextChild);
      }
      sync();
    });
    mo?.observe(el, { childList: true });
    return () => {
      el.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
      mo?.disconnect();
      ro?.disconnect();
      roRef.current = null;
      observedRef.current = { child: null, bar: null };
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listRef]);
  useLayoutEffect(() => {
    const ro = roRef.current;
    const barEl = barRef.current;
    if (ro && barEl !== observedRef.current.bar) {
      if (observedRef.current.bar) ro.unobserve(observedRef.current.bar);
      observedRef.current.bar = barEl;
      if (barEl) ro.observe(barEl);
    }
    sync();
  }, [visible]);
  useLayoutEffect(() => {
    sync();
  });

  if (!visible) return null; // 放得下就不出现
  /** 滑块长 = 可见占比 × 轨高，内容很长时也不短于 minThumb */
  const thumbHOf = (laneH: number): number => (laneH > 0 ? Math.min(laneH, Math.max(scrollbar.minThumb, st.ratio * laneH)) : 0);
  const laneH = Math.max(0, st.laneH);
  const thumbH = thumbHOf(laneH);
  const maxScroll = (): number => {
    const el = listRef.current;
    return el ? Math.max(0, el.scrollHeight - el.clientHeight) : 0;
  };
  const scrollToFraction = (frac: number): void => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = Math.max(0, Math.min(maxScroll(), frac * maxScroll()));
  };
  const endDrag = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    const el = listRef.current;
    if (!el) return;
    const step: Record<string, number> = {
      ArrowDown: 40,
      ArrowUp: -40,
      PageDown: el.clientHeight * PAGE_SKIP,
      PageUp: -(el.clientHeight * PAGE_SKIP),
    };
    if (e.key === 'Home') el.scrollTop = 0;
    else if (e.key === 'End') el.scrollTop = el.scrollHeight;
    else if (e.key in step) el.scrollTop += step[e.key];
    else return;
    e.preventDefault();
  };
  return (
    <div
      ref={barRef}
      className="lpl-vbar"
      role="scrollbar"
      aria-label={ariaLabel}
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(st.frac * 100)}
      tabIndex={0}
      title="拖动滑块或点击此处上下查看更多产品"
      onPointerDown={(e) => {
        // 点击轨的空白（整条的留白或细线）：滑块中心跳到点击处；滑块自己的按下在滑块层处理
        const railOnly = e.target === e.currentTarget || (e.target as HTMLElement).classList?.contains('lpl-vbar-rail');
        if (!railOnly) return;
        const rect = e.currentTarget.getBoundingClientRect();
        scrollToFraction((e.clientY - rect.top) / rect.height - st.ratio / 2);
      }}
      onWheel={(e) => {
        const el = listRef.current;
        if (el) el.scrollTop += e.deltaY;
      }}
      onKeyDown={onKeyDown}
      style={{ position: 'relative', width: scrollbar.barLane, flexShrink: 0, cursor: 'pointer' }}
    >
      <span className="lpl-vbar-rail" aria-hidden="true" />
      <div
        role="presentation"
        className={dragging ? 'lpl-vbar-thumb is-dragging' : 'lpl-vbar-thumb'}
        onPointerDown={(e: ReactPointerEvent<HTMLDivElement>) => {
          e.stopPropagation();
          const el = listRef.current;
          if (!el) return;
          dragRef.current = { pointerId: e.pointerId, startY: e.clientY, startTop: el.scrollTop };
          setDragging(true);
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e: ReactPointerEvent<HTMLDivElement>) => {
          const el = listRef.current;
          const d = dragRef.current;
          if (!el || !d) return;
          // 滑块跟着指针走：指针走过的距离占「滑块可行程」的比例 = 滚动距离占「可滚动总量」的比例
          const laneH = barRef.current?.clientHeight ?? 0;
          const travel = Math.max(1, laneH - thumbHOf(laneH));
          el.scrollTop = d.startTop + ((e.clientY - d.startY) / travel) * maxScroll();
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={() => {
          dragRef.current = null;
          setDragging(false);
        }}
        style={{ top: laneH > 0 ? st.frac * Math.max(0, laneH - thumbH) : 0, height: thumbH }}
      >
        <span className="lpl-vbar-grip" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </div>
    </div>
  );
}
