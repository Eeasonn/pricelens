// ============================================================
// 每格高度横向滑杆（第十轮）：收进图内币种符号旁的齿轮弹层（Popover）里，
// 不占任何纵向/横向版面。只缩放每格像素高（0.5×–3×，不改刻度值），双击复位 ×1。
// 交互：拖动中握把 1:1 跟手（仅视觉），松手才提交 —— 与时间刷选一致，
// 避免拖动过程中图表高度实时变化带来的晃动感（用户反馈：调节完再统一自适应）。
// 样式沿用 X 刷选条语言：浅灰轨道 + 白底握把 + hairline 描边，悬停/拖动变蓝。
// 键盘（2026-12-04 审计 B-19）：握把可聚焦；← ↓ −0.05、→ ↑ +0.05、PageUp / PageDown ±0.25、
// Home / End 到两端、Enter 复位 ×1（与双击等价）——WAI-ARIA slider 惯例。
// ============================================================
import { useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { color, fontSize, radius, shadow } from '../../theme/tokens';

const SLIDER_MIN = 0.5;
const SLIDER_MAX = 3;
const SLIDER_STEP = 0.05;
const TRACK_W = 180;
const GRIP_W = 14;
const GRIP_H = 22;

export default function ScaleSlider({ scale, onCommit }: { scale: number; onCommit: (v: number) => void }) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; grabOffset: number } | null>(null);
  // 拖动中的握把视觉位置（相对轨道左缘 px）；null = 未拖动（按 scale 映射）
  const [dragLeft, setDragLeft] = useState<number | null>(null);
  const [lit, setLit] = useState(false);
  // 键盘连按时的起算值：父级按 onCommit 重渲染需要一帧，连按不能每次都从旧 scale 起算
  const liveScaleRef = useRef(scale);
  liveScaleRef.current = scale;

  const fracOf = (clientX: number): number => {
    const tr = trackRef.current?.getBoundingClientRect();
    if (!tr) return 0;
    return Math.min(1, Math.max(0, (clientX - tr.left - GRIP_W / 2) / Math.max(1, tr.width - GRIP_W)));
  };
  const clampScale = (v: number): number => Math.min(SLIDER_MAX, Math.max(SLIDER_MIN, v));
  const scaleOf = (frac: number): number => clampScale(Math.round((SLIDER_MIN + frac * (SLIDER_MAX - SLIDER_MIN)) / SLIDER_STEP) * SLIDER_STEP);

  const onDown = (ev: ReactPointerEvent<HTMLDivElement>) => {
    ev.preventDefault();
    ev.stopPropagation(); // 握把按下不再冒泡进轨道 handler（单一路径，避免二次 setPointerCapture）
    dragRef.current = { pointerId: ev.pointerId, grabOffset: 0 };
    setDragLeft(fracOf(ev.clientX) * (TRACK_W - GRIP_W));
    setLit(true);
    try {
      ev.currentTarget.setPointerCapture?.(ev.pointerId); // jsdom / 指针已抬起时可能不存在或抛错：可选调用
    } catch {
      /* jsdom 或指针已抬起时忽略 */
    }
  };
  /** 浏览器接管手势（滚动 / 系统返回）时拖动作废：恢复握把位置，不提交 */
  const onCancel = (ev: ReactPointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current;
    if (!d || ev.pointerId !== d.pointerId) return;
    dragRef.current = null;
    setLit(false);
    setDragLeft(null);
    try {
      if (ev.currentTarget.hasPointerCapture?.(ev.pointerId)) {
        ev.currentTarget.releasePointerCapture(ev.pointerId);
      }
    } catch {
      /* 指针已非 active 时忽略 */
    }
  };
  const onKeyDown = (ev: ReactKeyboardEvent<HTMLDivElement>): void => {
    const cur = liveScaleRef.current;
    let next: number | null = null;
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') next = clampScale(cur - SLIDER_STEP);
    else if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') next = clampScale(cur + SLIDER_STEP);
    else if (ev.key === 'PageDown') next = clampScale(cur - SLIDER_STEP * 5);
    else if (ev.key === 'PageUp') next = clampScale(cur + SLIDER_STEP * 5);
    else if (ev.key === 'Home') next = SLIDER_MIN;
    else if (ev.key === 'End') next = SLIDER_MAX;
    else if (ev.key === 'Enter') next = 1;
    if (next == null) return;
    ev.preventDefault();
    ev.stopPropagation(); // 弹层里的回车 / 方向键不再冒泡到外层快捷键
    const rounded = Math.round(next * 100) / 100;
    liveScaleRef.current = rounded;
    onCommit(rounded);
  };
  const onMove = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || ev.pointerId !== d.pointerId) return;
    setDragLeft(fracOf(ev.clientX) * (TRACK_W - GRIP_W));
  };
  const onUp = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || ev.pointerId !== d.pointerId) return;
    dragRef.current = null;
    setLit(false);
    onCommit(scaleOf(fracOf(ev.clientX))); // 松手统一提交（拖动中不触发图表重算）
    setDragLeft(null);
    // pointercancel 之后指针已不是 active，直接 release 会抛 NotFoundError：先判断再释放
    try {
      if (ev.currentTarget.hasPointerCapture?.(ev.pointerId)) {
        ev.currentTarget.releasePointerCapture(ev.pointerId);
      }
    } catch {
      /* 指针已非 active 时忽略 */
    }
  };

  const frac = (scale - SLIDER_MIN) / (SLIDER_MAX - SLIDER_MIN);
  const gripLeft = dragLeft ?? frac * (TRACK_W - GRIP_W);
  const liveScale = dragLeft != null ? scaleOf(dragLeft / Math.max(1, TRACK_W - GRIP_W)) : scale;

  const pill = (active: boolean): CSSProperties => ({
    background: active ? color.link : color.canvas,
    border: `1px solid ${active ? color.link : color.hairline}`,
    boxShadow: shadow.l2,
  });

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, height: 22 }}>
      {/* 轨道（含可点热区） */}
      <div
        ref={trackRef}
        onDoubleClick={() => onCommit(1)}
        style={{
          position: 'relative',
          width: TRACK_W,
          height: GRIP_H,
          display: 'flex',
          alignItems: 'center',
          cursor: 'ew-resize',
          touchAction: 'none',
        }}
        onPointerDown={(ev) => {
          // 点轨道 = 握把跳到该处并进入拖动
          ev.preventDefault();
          const tr = trackRef.current?.getBoundingClientRect();
          if (!tr) return;
          const left = Math.min(TRACK_W - GRIP_W, Math.max(0, ev.clientX - tr.left - GRIP_W / 2));
          dragRef.current = { pointerId: ev.pointerId, grabOffset: 0 };
          setDragLeft(left);
          setLit(true);
          try {
            (ev.currentTarget.querySelector('[role="slider"]') as HTMLElement | null)?.setPointerCapture?.(ev.pointerId);
          } catch {
            /* jsdom 或指针已抬起时忽略 */
          }
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: '50%',
            height: 4,
            transform: 'translateY(-50%)',
            borderRadius: radius.pill,
            background: color.canvasSoft2,
            boxShadow: `inset 0 0 0 1px ${color.hairline}`,
          }}
        />
        {/* 握把（三道横纹） */}
        <div
          role="slider"
          aria-label="每格高度倍率"
          aria-valuemin={SLIDER_MIN}
          aria-valuemax={SLIDER_MAX}
          aria-valuenow={liveScale}
          title={`×${liveScale.toFixed(2)}`}
          aria-valuetext={`每格高度 ×${liveScale.toFixed(2)}`}
          tabIndex={0}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onCancel}
          onLostPointerCapture={onCancel}
          onKeyDown={onKeyDown}
          onDoubleClick={() => onCommit(1)}
          onFocus={() => setLit(true)}
          onBlur={() => setLit((v) => (dragRef.current ? v : false))}
          onPointerEnter={() => setLit(true)}
          onPointerLeave={() => setLit((v) => (dragRef.current ? v : false))}
          style={{
            position: 'absolute',
            left: gripLeft,
            top: 0,
            width: GRIP_W,
            height: GRIP_H,
            borderRadius: 7,
            cursor: 'ew-resize',
            touchAction: 'none',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 2,
            ...pill(lit),
          }}
        >
          {[-3, 0, 3].map((dy) => (
            <span
              key={dy}
              style={{ width: 2, height: 8, borderRadius: 1, background: lit ? color.onPrimary : color.hairlineStrong }}
            />
          ))}
        </div>
      </div>
      <span className="tnum" style={{ fontSize: fontSize.caption, color: color.body, whiteSpace: 'nowrap' }}>
        ×{liveScale.toFixed(2)}
      </span>
    </div>
  );
}
