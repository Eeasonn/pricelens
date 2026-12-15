// ============================================================
// 图表底缘全宽微点阵拖拉调高条（2026-12-14 Eason 拍板 M1 方案）：
// · 与子卡顶边正中「横躺 6 点细线药丸（HorizontalSixDotGrip）」共用同一套抓手视觉语言；
// · 满宽 R5 双排精细微点阵（100% 占满主图白卡底缘），向正中柔和淡出留白，正中央嵌同款细线白底横 6 点药丸；
// · 悬停整条轻染浅蓝 + 顶线转蓝，提示文字落在中置药丸右侧不推歪药丸；
// · 非 1.00× 态于最右侧固定位常显「高度 X.XX×」与「复位」小钮，绝不随悬停位移；
// · 支持上下 1:1 预览拖拽（3px 启拖阈值避免误触双击）、松手提交（0.50×–3.00×，0.05 步进）、
//   任意位置双击复位 1.00×、Esc 取消拖拽与完整键盘无障碍控制；data-export-hide="true" 不入简报截图。
// ============================================================
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import {
  color,
  motion,
  radius,
  scrollbar,
  selectAccent,
  selectAccentFaint,
  selectSoft,
  selectSoftFaint,
  selectSoftInk,
  shadow,
} from '../../theme/tokens';

const SCALE_MIN = 0.5;
const SCALE_MAX = 3;
const SCALE_STEP = 0.05;
const DEFAULT_BASE_PLOT_H = 300;
const BAR_HEIGHT = 20;
const DRAG_THRESHOLD_PX = 3;

/** 90° 横躺 6 点（3×2）抓手图标：子卡顶中细线药丸与主卡底缘 M1 药丸同源复用 */
export function HorizontalSixDotGrip({ color: dotColor = 'currentColor' }: { color?: string }) {
  return (
    <svg
      aria-hidden
      width="16"
      height="8"
      viewBox="0 0 16 8"
      fill="none"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <circle cx="3" cy="2" r="1.15" fill={dotColor} />
      <circle cx="8" cy="2" r="1.15" fill={dotColor} />
      <circle cx="13" cy="2" r="1.15" fill={dotColor} />
      <circle cx="3" cy="6" r="1.15" fill={dotColor} />
      <circle cx="8" cy="6" r="1.15" fill={dotColor} />
      <circle cx="13" cy="6" r="1.15" fill={dotColor} />
    </svg>
  );
}

function clampScale(v: number): number {
  return Math.min(SCALE_MAX, Math.max(SCALE_MIN, v));
}

function snapScale(v: number): number {
  return Math.round(clampScale(v) / SCALE_STEP) * SCALE_STEP;
}

function fmtScale(v: number): string {
  return `${v.toFixed(2)}×`;
}

function measureBasePlotHeight(measureRef: RefObject<HTMLDivElement | null> | undefined, currentScale: number): number {
  const host = measureRef?.current;
  if (!host) return DEFAULT_BASE_PLOT_H;
  const plotEl = host.querySelector<HTMLElement>('svg[data-testid], canvas, .echarts-for-react');
  const rect = plotEl?.getBoundingClientRect() ?? host.getBoundingClientRect();
  const h = rect.height;
  if (!(h > 80)) return DEFAULT_BASE_PLOT_H;
  const safeScale = Math.max(SCALE_MIN, currentScale || 1);
  const rawBase = plotEl ? h / safeScale : Math.max(180, (h - 110) / safeScale);
  return Math.min(480, Math.max(180, rawBase));
}

export default function ChartHeightResizeBar({
  scale,
  onCommit,
  measureRef,
}: {
  scale: number;
  onCommit: (nextScale: number) => void;
  measureRef?: RefObject<HTMLDivElement | null>;
}) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startScale: number;
    basePlotH: number;
    moved: boolean;
  } | null>(null);
  const liveScaleRef = useRef(scale);
  liveScaleRef.current = scale;

  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dragState, setDragState] = useState<{ liveScale: number; deltaPx: number } | null>(null);

  const dragging = dragState != null;
  const displayScale = dragState?.liveScale ?? scale;
  const isScaled = Math.abs(displayScale - 1) > 0.005;

  useEffect(() => {
    if (!dragging) return;
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') {
        const pid = dragRef.current?.pointerId;
        dragRef.current = null;
        setDragState(null);
        if (pid != null) {
          try {
            if (barRef.current?.hasPointerCapture?.(pid)) {
              barRef.current.releasePointerCapture(pid);
            }
          } catch {
            /* 指针已非活跃态时忽略 */
          }
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dragging]);

  const onPointerDown = (ev: ReactPointerEvent<HTMLDivElement>): void => {
    if (ev.button !== 0 && ev.pointerType === 'mouse') return;
    if ((ev.target as HTMLElement | null)?.closest('[data-testid="chart-height-reset-btn"]')) return;
    // 浏览器原生双击事件（detail >= 2）直接走双击复位，不启动拖拉
    if (ev.detail >= 2) return;
    const startScale = clampScale(liveScaleRef.current || 1);
    const basePlotH = measureBasePlotHeight(measureRef, startScale);
    dragRef.current = {
      pointerId: ev.pointerId,
      startY: ev.clientY,
      startScale,
      basePlotH,
      moved: false,
    };
    try {
      ev.currentTarget.setPointerCapture?.(ev.pointerId);
    } catch {
      /* jsdom 或指针已抬起时忽略 */
    }
  };

  const onPointerMove = (ev: ReactPointerEvent<HTMLDivElement>): void => {
    const st = dragRef.current;
    if (!st || ev.pointerId !== st.pointerId) return;
    if (ev.pointerType === 'mouse' && ev.buttons === 0) {
      finishDrag(ev, false);
      return;
    }
    const dy = ev.clientY - st.startY;
    if (!st.moved) {
      if (Math.abs(dy) < DRAG_THRESHOLD_PX) return;
      st.moved = true;
    }
    const nextScale = snapScale(st.startScale + dy / st.basePlotH);
    const clampedDeltaPx = (nextScale - st.startScale) * st.basePlotH;
    setDragState({ liveScale: nextScale, deltaPx: clampedDeltaPx });
  };

  const finishDrag = (ev: ReactPointerEvent<HTMLDivElement>, commit: boolean): void => {
    const st = dragRef.current;
    if (!st || ev.pointerId !== st.pointerId) return;
    dragRef.current = null;
    if (commit && st.moved) {
      const dy = ev.clientY - st.startY;
      const nextScale = snapScale(st.startScale + dy / st.basePlotH);
      const rounded = Math.round(nextScale * 100) / 100;
      if (Math.abs(rounded - st.startScale) >= 0.005) {
        liveScaleRef.current = rounded;
        onCommit(rounded);
      }
    }
    setDragState(null);
    try {
      if (ev.currentTarget.hasPointerCapture?.(ev.pointerId)) {
        ev.currentTarget.releasePointerCapture(ev.pointerId);
      }
    } catch {
      /* 指针已非活跃态时忽略 */
    }
  };

  const onKeyDown = (ev: ReactKeyboardEvent<HTMLDivElement>): void => {
    const cur = liveScaleRef.current || 1;
    let next: number | null = null;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') next = clampScale(cur + SCALE_STEP);
    else if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') next = clampScale(cur - SCALE_STEP);
    else if (ev.key === 'PageDown') next = clampScale(cur + SCALE_STEP * 5);
    else if (ev.key === 'PageUp') next = clampScale(cur - SCALE_STEP * 5);
    else if (ev.key === 'Home') next = SCALE_MIN;
    else if (ev.key === 'End') next = SCALE_MAX;
    else if (ev.key === 'Enter') next = 1;
    if (next == null) return;
    ev.preventDefault();
    ev.stopPropagation();
    const rounded = Math.round(next * 100) / 100;
    liveScaleRef.current = rounded;
    onCommit(rounded);
  };

  const active = dragging || hovered || focused;
  const expandPreviewPx = dragState && dragState.deltaPx > 0 ? Math.round(dragState.deltaPx) : 0;
  const shrinkPreviewPx = dragState && dragState.deltaPx < -2 ? Math.round(-dragState.deltaPx) : 0;

  const pillDotColor = dragging
    ? color.onPrimary
    : active || isScaled
      ? selectAccent
      : scrollbar.thumbActive;

  const dotMatrixColor = dragging
    ? selectAccent
    : active || isScaled
      ? selectAccentFaint
      : scrollbar.thumb;

  // M1 中央渐隐留白蒙版：R5 满宽微点阵向正中 ±64px → ±26px 平滑隐去，与中央 44×14px 细线白药丸自然呼吸融合
  const centerFadeMask =
    'linear-gradient(90deg, transparent 0px, #000 18px, #000 calc(50% - 64px), transparent calc(50% - 26px), transparent calc(50% + 26px), #000 calc(50% + 64px), #000 calc(100% - 18px), transparent 100%)';

  return (
    <div data-export-hide="true" style={{ position: 'relative' }}>
      {/* 向上压缩拖拽时，在图表底部浮现目标边界蓝色参考线 + 实时倍率标 */}
      {shrinkPreviewPx > 0 && (
        <div
          aria-hidden
          data-testid="chart-height-shrink-guide"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: BAR_HEIGHT + shrinkPreviewPx,
            height: 2,
            background: selectAccent,
            pointerEvents: 'none',
            zIndex: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <span
            className="tnum"
            style={{
              height: 20,
              padding: '0 8px',
              borderRadius: radius.pill,
              background: selectAccent,
              color: color.onPrimary,
              fontSize: 11,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              boxShadow: shadow.l2,
              whiteSpace: 'nowrap',
            }}
          >
            <span>↕</span>
            <span>{fmtScale(displayScale)}</span>
          </span>
        </div>
      )}

      {/* 向下拉伸拖拽时，1:1 实时延展的浅蓝预览带 */}
      {expandPreviewPx > 0 && (
        <div
          aria-hidden
          data-testid="chart-height-expand-preview"
          style={{
            height: expandPreviewPx,
            background: selectSoftFaint,
            borderTop: `1px dashed ${selectAccentFaint}`,
            pointerEvents: 'none',
          }}
        />
      )}

      {/* M1 全宽 R5 满宽微点阵 + 中央渐隐留白 + 同族细线白底横 6 点药丸 */}
      <div
        ref={barRef}
        role="slider"
        tabIndex={0}
        className="lpl-height-resize-bar"
        data-testid="chart-height-resize-bar"
        aria-label="图表高度拖拉条"
        aria-orientation="vertical"
        aria-valuemin={SCALE_MIN}
        aria-valuemax={SCALE_MAX}
        aria-valuenow={Number(displayScale.toFixed(2))}
        aria-valuetext={`每格高度 ${fmtScale(displayScale)}`}
        title={isScaled ? `当前高度 ${fmtScale(displayScale)} · 上下拖动调节，双击复位 1.00×` : '上下拖动调节图表高度，双击复位 1.00×'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(ev) => finishDrag(ev, true)}
        onPointerCancel={(ev) => finishDrag(ev, false)}
        onLostPointerCapture={(ev) => finishDrag(ev, false)}
        onDoubleClick={(ev) => {
          if ((ev.target as HTMLElement | null)?.closest('[data-testid="chart-height-reset-btn"]')) return;
          dragRef.current = null;
          setDragState(null);
          liveScaleRef.current = 1;
          onCommit(1);
        }}
        onKeyDown={onKeyDown}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          position: 'relative',
          height: BAR_HEIGHT,
          width: '100%',
          boxSizing: 'border-box',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'ns-resize',
          userSelect: 'none',
          touchAction: 'none',
          borderTop: `1px solid ${dragging ? selectAccent : active ? selectAccentFaint : color.hairline}`,
          background: dragging ? selectSoft : hovered ? selectSoftFaint : color.canvasSoft,
          outline: 'none',
          transition: dragging
            ? 'none'
            : `background-color ${motion.fast}ms ease, border-color ${motion.fast}ms ease`,
        }}
      >
        {/* 满宽 R5 双排精细微点阵（中央平滑淡出留白） */}
        <span
          aria-hidden
          data-testid="chart-height-dot-field"
          style={{
            position: 'absolute',
            left: 12,
            right: 12,
            top: '50%',
            height: 8,
            transform: 'translateY(-50%)',
            pointerEvents: 'none',
            backgroundImage: `radial-gradient(circle, ${dotMatrixColor} 1px, transparent 1.25px)`,
            backgroundSize: '8px 4px',
            backgroundPosition: '0 0',
            maskImage: centerFadeMask,
            WebkitMaskImage: centerFadeMask,
            opacity: dragging ? 0.9 : active ? 0.85 : 0.78,
            transition: dragging ? 'none' : `opacity ${motion.fast}ms ease`,
          }}
        />

        {/* 正中同族细线白底横 6 点药丸（宽固定 44×14px，与子卡顶边抓手严格同语系，永不位移） */}
        <span
          data-testid="chart-height-resize-grip"
          style={{
            position: 'relative',
            zIndex: 2,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 44,
            height: 14,
            borderRadius: radius.pill,
            background: dragging ? selectAccent : isScaled || active ? selectSoft : color.canvas,
            border: `1px solid ${
              dragging
                ? selectAccent
                : active || isScaled
                  ? selectAccentFaint
                  : scrollbar.thumb
            }`,
            boxShadow: dragging ? shadow.l2 : shadow.l1,
            transition: dragging
              ? 'none'
              : `background-color ${motion.fast}ms ease, border-color ${motion.fast}ms ease`,
          }}
        >
          <HorizontalSixDotGrip color={pillDotColor} />
        </span>

        {/* 药丸右侧悬浮轻提示（不推歪居中定位）：拖动显实时倍率，默认悬停显「上下拖动调高」 */}
        {(dragging || (hovered && !isScaled)) && (
          <span
            aria-hidden
            className="tnum"
            style={{
              position: 'absolute',
              left: 'calc(50% + 30px)',
              top: '50%',
              transform: 'translateY(-50%)',
              zIndex: 2,
              padding: '0 6px',
              height: 15,
              borderRadius: radius.pill,
              background: dragging ? selectAccent : color.canvas,
              border: `1px solid ${dragging ? selectAccent : selectAccentFaint}`,
              color: dragging ? color.onPrimary : selectSoftInk,
              fontSize: 10.5,
              fontWeight: dragging ? 600 : 500,
              lineHeight: '13px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              whiteSpace: 'nowrap',
              pointerEvents: 'none',
            }}
          >
            {dragging ? `↕ ${fmtScale(displayScale)}` : '↕ 上下拖动调高 · 双击复位'}
          </span>
        )}

        {/* 最右侧固定读数与一键「复位」（非 1.00× 态常显，静止零位移） */}
        {isScaled && !dragging && (
          <span
            style={{
              position: 'absolute',
              right: 12,
              top: '50%',
              transform: 'translateY(-50%)',
              zIndex: 3,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              paddingLeft: 8,
              background: hovered ? selectSoftFaint : color.canvasSoft,
              borderRadius: radius.pill,
            }}
          >
            <span
              className="tnum"
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: selectSoftInk,
                whiteSpace: 'nowrap',
              }}
            >
              {fmtScale(displayScale)}
            </span>
            <button
              type="button"
              data-testid="chart-height-reset-btn"
              aria-label="复位图表高度至 1.00 倍"
              onClick={(ev) => {
                ev.stopPropagation();
                onCommit(1);
              }}
              style={{
                height: 15,
                padding: '0 6px',
                borderRadius: radius.pill,
                border: `1px solid ${selectAccentFaint}`,
                background: color.canvas,
                color: selectSoftInk,
                font: 'inherit',
                fontSize: 10.5,
                fontWeight: 500,
                lineHeight: '13px',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              复位
            </button>
          </span>
        )}
      </div>
    </div>
  );
}
