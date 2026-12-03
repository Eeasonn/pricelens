// ============================================================
// FluidRailTooltip（借鉴 LeiBox fluid-tooltip）
// 数据管理台左侧栏收起态时，用一枚墨色流体胶囊随指针连续滑动、
// 自适应宽度，并以反向位移裁切文字轨实现无缝切换。
// ============================================================
import { useEffect, useLayoutEffect, useRef } from 'react';
import './leibox.css';

export interface FluidRailItem {
  key: string;
  label: string;
}

export default function FluidRailTooltip({
  items,
  activeIndex,
  anchorRects,
  visible,
}: {
  items: FluidRailItem[];
  activeIndex: number;
  anchorRects: { top: number; left: number; height: number }[];
  visible: boolean;
}) {
  const pillRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const widthsRef = useRef<number[]>([]);
  const stateRef = useRef({ y: 0, w: 96, op: 0, ty: 0, tw: 96, top: 0 });
  const rafRef = useRef<number>(0);

  useLayoutEffect(() => {
    widthsRef.current = rowRefs.current.map((el) => Math.ceil((el?.offsetWidth || 76) + 4));
  }, [items]);

  useEffect(() => {
    const pill = pillRef.current;
    const track = trackRef.current;
    if (!pill || !track) return;

    const valid = visible && activeIndex >= 0 && activeIndex < anchorRects.length;
    if (!valid) {
      stateRef.current.top = 0;
    } else {
      const rect = anchorRects[activeIndex];
      const baseTop = anchorRects[0]?.top ?? rect.top;
      const targetY = rect.top + rect.height / 2 - 15;
      const targetW = widthsRef.current[activeIndex] || 96;
      const first = stateRef.current.op < 0.05;
      pill.style.left = `${Math.round(rect.left + 44)}px`;
      // 给每一行定位到对应项的绝对 Y 偏移（相对首个图标）
      rowRefs.current.forEach((row, i) => {
        if (!row || !anchorRects[i]) return;
        const ry = anchorRects[i].top + anchorRects[i].height / 2 - 15 - baseTop;
        row.style.top = `${Math.round(ry)}px`;
      });
      const relY = targetY - baseTop;
      stateRef.current.ty = relY;
      stateRef.current.tw = targetW;
      stateRef.current.top = 1;
      pill.style.top = `${Math.round(baseTop)}px`;
      if (first) {
        stateRef.current.y = relY;
        stateRef.current.w = targetW;
      }
    }

    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const apply = () => {
      const st = stateRef.current;
      pill.style.transform = `translate3d(0, ${st.y.toFixed(2)}px, 0)`;
      pill.style.width = `${st.w.toFixed(1)}px`;
      pill.style.opacity = st.op.toFixed(3);
      track.style.transform = `translate3d(0, ${(-st.y).toFixed(2)}px, 0)`;
    };

    if (reduced) {
      stateRef.current.y = stateRef.current.ty;
      stateRef.current.w = stateRef.current.tw;
      stateRef.current.op = stateRef.current.top;
      apply();
      return;
    }

    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    const tick = () => {
      rafRef.current = 0;
      const st = stateRef.current;
      st.y += (st.ty - st.y) * 0.28;
      st.w += (st.tw - st.w) * 0.28;
      st.op += (st.top - st.op) * 0.3;
      apply();
      if (Math.abs(st.ty - st.y) > 0.15 || Math.abs(st.tw - st.w) > 0.25 || Math.abs(st.top - st.op) > 0.01) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        st.y = st.ty;
        st.w = st.tw;
        st.op = st.top;
        apply();
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    };
  }, [activeIndex, anchorRects, visible]);

  return (
    <div
      ref={pillRef}
      data-testid="admin-fluid-tooltip"
      className="lpl-fluid-tip"
      role="tooltip"
      aria-hidden={!visible || activeIndex < 0}
      style={{ opacity: 0, width: 96 }}
    >
      <div ref={trackRef} className="lpl-fluid-tip-track">
        {items.map((item, i) => (
          <div
            key={item.key}
            ref={(el) => { rowRefs.current[i] = el; }}
            className="lpl-fluid-tip-row"
            aria-hidden={i !== activeIndex}
          >
            {item.label}
          </div>
        ))}
      </div>
    </div>
  );
}
