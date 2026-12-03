// ============================================================
// 分离面板独立时间轴：每张分离面板底部各自的查看时间调整条（价格走势分离模式，
// 对齐量价看板每图时间轴的交互与观感——轨道 + 两端拖柄 + 整段平移 + 键盘方向键；
// 第一百五十二轮标注口径：周刻度 YYYYWxx 自带年份、刻度密度再降一档，中间刻度
// 只画线，日期只标两端拖柄与跨年刻度）。本文件为 chart/PriceTrend 本地实现。
// ============================================================
import { useEffect, useRef, useState, type CSSProperties, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react';
import type { Granularity } from '../../dataModel/types';
import { axisTickPlan, hideOverlappingTicks, MIN_WINDOW, panWindow } from './helpers';
import { color, font, radius, selectAccent, trackColors } from '../../theme/tokens';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
type DragKind = 'start' | 'end' | 'pan';

/** 面板独立查看时间：未单独调整过 = 回落共享窗口；否则钳入可调全域并保住最小窗口跨度。
 *  （与量价看板同语义的本层实现；独立窗口在粒度切换/自适应重算后由上层整体回落。） */
export function normalizePanelWindow(
  pw: [number, number] | null,
  fallbackS: number,
  fallbackE: number,
  lo: number,
  hi: number,
): [number, number] {
  const cl = (v: number): number => Math.min(hi, Math.max(lo, v));
  if (!pw) return [cl(fallbackS), cl(fallbackE)];
  let s = cl(Math.min(pw[0], pw[1]));
  let e = cl(Math.max(pw[0], pw[1]));
  if (e - s < MIN_WINDOW - 1) {
    e = Math.min(hi, s + MIN_WINDOW - 1);
    s = Math.max(lo, e - (MIN_WINDOW - 1));
  }
  return [s, e];
}

/** 元素实宽（ResizeObserver；轨道宽度决定刻度标签像素区间） */
function useObservedWidth(): [MutableRefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const en of entries) setW(en.contentRect.width);
    });
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

let labelMeasureCtx: CanvasRenderingContext2D | null = null;
/** 刻度标签单行像素宽（让位判定用；无 DOM 环境按 0.6×字号/字符粗估） */
const measureTickText = (s: string, px: number): number => {
  if (!s) return 0;
  if (typeof document === 'undefined') return s.length * px * 0.6;
  if (!labelMeasureCtx) labelMeasureCtx = document.createElement('canvas').getContext('2d');
  if (!labelMeasureCtx) return s.length * px * 0.6;
  labelMeasureCtx.font = `${px}px ${font.family}`;
  return labelMeasureCtx.measureText(s).width;
};

/** 字体就绪补一拍：让位判定按 canvas 量宽，首帧 Inter 未加载会按回退字体量错——
 * 字体换装不改轨道宽（RO 不触发），须显式重算一次 */
function useFontsReadyTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    document.fonts?.ready?.then(() => {
      if (alive) setTick((t) => t + 1);
    }).catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return tick;
}

/** 分离面板时间轴轨道行高（「轴同步」停靠位 AxisSyncDock 按此占同一行） */
export const SPLIT_TRACK_H = 52;
/** 轨道行顶部那条可拖动轨道的高：轨道线中线 = 顶缘 + 此值 / 2（停靠的按钮按它垂直居中） */
export const SPLIT_TRACK_RAIL_H = 20;

export default function SplitTimeTrack(props: {
  /** 可调全域的桶 id（= 数据全集：轨道左边界是最早周；2026-12-03 Eason 起，此前限定为筛选范围导致往前拉不动）。 */
  ids: string[];
  lo: number;
  hi: number;
  s: number;
  e: number;
  granularity: Granularity;
  onChange: (s: number, e: number) => void;
  onAdjusting?: (v: boolean) => void;
}) {
  const { ids, lo, hi, s, e, granularity, onChange, onAdjusting } = props;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ kind: DragKind; startX: number; startS: number; startE: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const [activeDrag, setActiveDrag] = useState<DragKind | null>(null);
  const [widthRef, trackW] = useObservedWidth();
  const fontsTick = useFontsReadyTick(); // 字体就绪后让位判定重算一次
  const n = hi - lo + 1;
  if (n <= 0 || ids.length === 0) return null;

  const pct = (i: number): number => ((i - lo) / Math.max(1, n)) * 100;
  const domainIds = ids.slice(lo, hi + 1);
  const markS = s - lo;
  const markE = e - lo;
  // 刻度密度（第一百五十二轮再降一档）：n/5 → n/4——轨道只承担拖柄首尾与跨年标注
  const plan = axisTickPlan(granularity, domainIds, Math.max(1, Math.ceil(n / 4)), [markS, markE]);
  // 像素让位：两端拖柄标签的像素区间 = 轨道实宽定位 + 文本实宽（含白底 padding；
  // 边界标签向轨道内侧偏移 0.38×标签宽，与下方 translateX 对应），与之相交
  // （含 4px 间距）的中间刻度标签与刻度线整组隐藏。轨道实宽未知（首帧）时先全显示，
  // ResizeObserver 回调宽度后重算。
  const EDGE_PAD = 3;
  /** 两端标签之间、标签与窗口之间的最小间距 */
  const EDGE_GAP = 4;
  const textWOf = (idx: number): number => {
    const year = plan.yearText(idx);
    return Math.max(measureTickText(plan.dateText(idx), 12), year ? measureTickText(year, 12) : 0);
  };
  // 两端标签盒（文字 + 左右各 EDGE_PAD 白底）的左缘像素位。默认各自向窗口内侧缩 12%
  // （标签略探出窗口外缘）。2026-12-03：轨道全域改为数据全集后窗口可以很窄（默认近 8 周
  // ≈ 轨道的 1/4），两端标签会叠成一团——相撞时把起点标签挪到窗口左缘外；左缘外放不下
  // （窗口贴着轨道最左）改把终点标签挪到右缘外，且不出轨道。轨道实宽未知（首帧）时
  // 仍走原百分比定位
  const boxS = textWOf(markS) + EDGE_PAD * 2;
  const boxE = textWOf(markE) + EDGE_PAD * 2;
  const winL = (markS / n) * trackW;
  const winR = ((markE + 1) / n) * trackW;
  let startBoxLeft = winL - 0.12 * boxS;
  let endBoxLeft = winR + 0.12 * boxE - boxE;
  if (trackW > 0 && startBoxLeft + boxS + EDGE_GAP > endBoxLeft) {
    const outsideStart = winL - EDGE_GAP - boxS;
    if (outsideStart >= 0) startBoxLeft = outsideStart;
    else endBoxLeft = Math.min(winR + EDGE_GAP, trackW - boxE);
  }
  const midIdxAll = plan.indexes.filter((i) => !plan.isEdge(i));
  // 第一百五十二轮：中间刻度只画线不标日期，仅换年刻度带标签（拖柄首尾另由
  // edge 标签恒标）；像素让位只在带标签的刻度间判定
  const labeledMids = midIdxAll.filter((i) => plan.yearText(i) !== null);
  const edgeBoxes = trackW > 0
    ? [
        { x: startBoxLeft + boxS / 2, w: boxS },
        { x: endBoxLeft + boxE / 2, w: boxE },
      ]
    : [];
  const midHidden =
    trackW > 0
      ? hideOverlappingTicks(
          labeledMids.map((i) => ({ x: ((i + 0.5) / n) * trackW, w: textWOf(i) })),
          edgeBoxes,
          4,
        )
      : labeledMids.map(() => false);
  const keptSet = new Set(labeledMids.filter((_, k) => !midHidden[k]));
  const midLines = midIdxAll.filter((i) => !keptSet.has(i));
  const midLabels = labeledMids.filter((_, k) => !midHidden[k]);

  const onDragDown = (kind: DragKind) => (ev: ReactPointerEvent<HTMLDivElement>) => {
    ev.preventDefault();
    ev.stopPropagation();
    dragRef.current = { kind, startX: ev.clientX, startS: s, startE: e };
    setActiveDrag(kind);
    if (kind === 'pan') setPanning(true);
    onAdjusting?.(true);
    ev.currentTarget.setPointerCapture(ev.pointerId);
  };
  const onDragMove = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    const rect = trackRef.current?.getBoundingClientRect();
    if (!d || !rect || rect.width <= 0) return;
    if (d.kind === 'pan') {
      const delta = Math.round(((ev.clientX - d.startX) / rect.width) * n);
      const w = panWindow(d.startS, d.startE, lo, hi, delta);
      if (w.s !== s || w.e !== e) onChange(w.s, w.e);
      return;
    }
    const i = clamp(Math.floor(((ev.clientX - rect.left) / rect.width) * n) + lo, lo, hi);
    // 与键盘微调同钳法：起点 ≤ 终点−(MIN_WINDOW−1)、终点 ≥ 起点+MIN_WINDOW−1
    if (d.kind === 'start') {
      onChange(clamp(i, lo, Math.max(lo, d.startE - (MIN_WINDOW - 1))), d.startE);
    } else {
      onChange(d.startS, clamp(i, Math.min(hi, d.startS + MIN_WINDOW - 1), hi));
    }
  };
  const onDragUp = (ev: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setPanning(false);
    setActiveDrag(null);
    onAdjusting?.(false);
    ev.currentTarget.releasePointerCapture(ev.pointerId);
  };

  const handleStyle = (kind: DragKind): CSSProperties => ({
    position: 'absolute', top: 0, width: 18, height: 20, border: 0, background: 'transparent',
    transform: 'translateX(-50%)', cursor: kind === 'pan' ? (panning ? 'grabbing' : 'grab') : 'ew-resize',
    touchAction: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3,
  });
  const gripStyle = (kind: DragKind): CSSProperties => ({
    width: activeDrag === kind ? 5 : 3,
    height: 20,
    borderRadius: radius.pill,
    background: activeDrag === kind ? selectAccent : trackColors.handle,
  });
  const midLabelStyle = (i: number): CSSProperties => ({
    position: 'absolute', left: `${pct(i + lo) + 0.5 / n}%`, top: 26, transform: 'translateX(-50%)',
    display: 'flex', flexDirection: 'column', alignItems: 'center',
    fontSize: 12, lineHeight: '14px', fontFamily: font.family, fontVariantNumeric: 'tabular-nums',
    color: color.mute, whiteSpace: 'nowrap', pointerEvents: 'none',
  });

  /** 两端标签：轨道实宽已知时按上面算好的像素左缘定位；首帧（实宽未知）按百分比 + 向内偏移 */
  const edgeLabelStyle = (boxLeft: number, pctLeft: number, firstFrameTranslate: string): CSSProperties => ({
    position: 'absolute', top: 26,
    left: trackW > 0 ? `${boxLeft}px` : `${pctLeft}%`,
    transform: trackW > 0 ? undefined : `translateX(${firstFrameTranslate})`,
    display: 'flex', flexDirection: 'column', alignItems: 'center',
    fontSize: 12, lineHeight: '14px', fontFamily: font.family, fontVariantNumeric: 'tabular-nums',
    color: color.body, fontWeight: 600, whiteSpace: 'nowrap', pointerEvents: 'none',
    // 白底 + 左右 padding——与相邻灰色刻度叠上时兜底遮盖
    background: color.canvas, padding: '0 3px',
  });

  return (
    <div>
    <div
      ref={(el) => {
        trackRef.current = el;
        widthRef.current = el;
      }}
      style={{ position: 'relative', height: SPLIT_TRACK_H, minWidth: 0 }}
    >
      <div style={{ position: 'absolute', left: 0, right: 0, top: 0, height: SPLIT_TRACK_RAIL_H, borderRadius: 5, background: trackColors.rail, boxShadow: `inset 0 0 0 1px ${color.hairline}` }} />
      <div
        title="拖动调整查看窗口，不改变筛选范围"
        aria-label="平移本图时间段"
        style={{
          position: 'absolute', left: `${pct(s)}%`, width: `${pct(e + 1) - pct(s)}%`, top: 0, height: SPLIT_TRACK_RAIL_H,
          borderRadius: 5, background: panning ? trackColors.fillStrong : trackColors.fill,
          boxShadow: `inset 0 0 0 1px ${trackColors.handleSoft}`, cursor: panning ? 'grabbing' : 'grab', touchAction: 'none', zIndex: 1,
        }}
        onPointerDown={onDragDown('pan')} onPointerMove={onDragMove} onPointerUp={onDragUp} onPointerCancel={onDragUp}
      />
      {/* 单桶窗口（s===e）时 markS===markE，去重防 React 同 key 兄弟节点 */}
      {[...new Set([markS, markE])].map((m) => (
        <span key={`edge-tick-${m}`} aria-hidden="true" style={{ position: 'absolute', left: `${pct(m + lo) + 0.5 / n}%`, top: 4, width: 1, height: 12, transform: 'translateX(-50%)', background: color.hairlineStrong, pointerEvents: 'none' }} />
      ))}
      {midLines.map((i) => (
        <span key={`mid-tick-${i}`} aria-hidden="true" style={{ position: 'absolute', left: `${pct(i + lo) + 0.5 / n}%`, top: 7, width: 1, height: 6, transform: 'translateX(-50%)', background: trackColors.tick, pointerEvents: 'none' }} />
      ))}
      {/* 两端拖柄标签：短格式 + 年份第二行（2026-11-17 Eason：周短文案改 Wxx，
          年行由 yearText 决定——只在跨年处出现；月/季最左恒带保持原口径）。
          向轨道内侧偏移避免顶到轨道边缘裁切 */}
      <span data-testid="track-edge-start" aria-hidden="true" style={edgeLabelStyle(startBoxLeft, pct(markS + lo), '-12%')}>
        <span>{plan.dateText(markS)}</span>
        {plan.yearText(markS) && <em style={{ fontStyle: 'italic', color: color.mute }}>{plan.yearText(markS)}</em>}
      </span>
      <span data-testid="track-edge-end" aria-hidden="true" style={edgeLabelStyle(endBoxLeft, pct(markE + lo + 1), '-88%')}>
        <span>{plan.dateText(markE)}</span>
        {plan.yearText(markE) && <em style={{ fontStyle: 'italic', color: color.mute }}>{plan.yearText(markE)}</em>}
      </span>
      {midLabels.map((i) => {
        const year = plan.yearText(i);
        return (
          <span key={`mid-label-${i}`} aria-hidden="true" style={midLabelStyle(i)}>
            <span>{plan.dateText(i)}</span>
            {year && <em style={{ fontStyle: 'italic', color: color.mute }}>{year}</em>}
          </span>
        );
      })}
      <div
        style={{ ...handleStyle('start'), left: `${pct(s)}%` }} role="slider" tabIndex={0}
        aria-label="本图时间起点" aria-valuemin={lo} aria-valuemax={Math.max(lo, e - MIN_WINDOW + 1)} aria-valuenow={s}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const next = clamp(s + (event.key === 'ArrowRight' ? 1 : -1), lo, Math.max(lo, e - MIN_WINDOW + 1));
          if (next !== s) onChange(next, e);
        }}
        onPointerDown={onDragDown('start')} onPointerMove={onDragMove} onPointerUp={onDragUp} onPointerCancel={onDragUp}
      >
        <span style={gripStyle('start')} />
      </div>
      <div
        style={{ ...handleStyle('end'), left: `${pct(e + 1)}%` }} role="slider" tabIndex={0}
        aria-label="本图时间终点" aria-valuemin={Math.min(hi, s + MIN_WINDOW - 1)} aria-valuemax={hi} aria-valuenow={e}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const next = clamp(e + (event.key === 'ArrowRight' ? 1 : -1), Math.min(hi, s + MIN_WINDOW - 1), hi);
          if (next !== e) onChange(s, next);
        }}
        onPointerDown={onDragDown('end')} onPointerMove={onDragMove} onPointerUp={onDragUp} onPointerCancel={onDragUp}
      >
        <span style={gripStyle('end')} />
      </div>
    </div>
    </div>
  );
}
