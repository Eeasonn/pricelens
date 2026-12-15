// ============================================================
// 分离面板独立时间轴：每张分离面板底部各自的查看时间调整条（价格走势分图 / 品牌分列），
// 对齐量价看板每图时间轴的交互——轨道 + 两端拖柄 + 整段平移 + 键盘方向键。
// 2026-12-03 Eason 选定「同族细条」（三版原型评审）：24px 胶囊轨、宽度对齐绘图区；轨下不再
// 标两端周次（图内横轴已经在标，且 12px 粗体字比轨重、读起来轨像装饰），周次改走
// aria-valuetext 与原生 title；两端拖柄 = 8×16 图钉（白底蓝边蓝芯，悬停 / 拖动变实心，
// 样式在 index.css `.lpl-split-track-*`）；窗口外三个小圆点把全域四等分，提示还能往哪边拉。
// 拖动语义不变：拖两端改起止、拖窗口平移、键盘方向键微调。本文件为 chart/PriceTrend 本地实现。
// ============================================================
import { useEffect, useRef, useState, type CSSProperties, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react';
import type { Granularity } from '../../dataModel/types';
import { MIN_WINDOW, panWindow, shortBucketLabel } from './helpers';
import { color, trackColors } from '../../theme/tokens';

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

/** 轨道行高（「轴同步」停靠位 AxisSyncDock 按此占同一行）= 上留白 + 轨 + 下留白 */
export const SPLIT_TRACK_RAIL_TOP = 4;
export const SPLIT_TRACK_RAIL_H = 24;
export const SPLIT_TRACK_H = SPLIT_TRACK_RAIL_TOP + SPLIT_TRACK_RAIL_H + 4;
/** 图钉可见尺寸（样式在 index.css `.lpl-split-track-pin`）；外层点击热区恒 18×轨高，窄窗口下两端也好抓 */
export const SPLIT_TRACK_PIN_W = 8;
export const SPLIT_TRACK_PIN_H = 16;

/** 轨道实宽（ResizeObserver）：窗口外小圆点的显隐按像素判定 */
function useObservedWidth(): [MutableRefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const en of entries) setW(en.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** 轨道的可访问名与提示（随语义变化，审计 P2-28）：拖动它改的是什么，读屏与悬停提示要说对 */
export interface TrackLabels {
  /** 平移块的可访问名与悬停提示 */
  pan: string;
  panTitle: string;
  /** 两端图钉的可访问名（读屏用全称）与悬停提示前缀（图上空间紧，用短称） */
  start: string;
  end: string;
  startTitle: string;
  endTitle: string;
}
export const TRACK_LABELS = {
  /** 分图 / 分列的面板轨道（缺省） */
  panel: { pan: '平移本图时间段', panTitle: '拖动调整显示时段，不改变筛选范围', start: '本图时间起点', end: '本图时间终点', startTitle: '起点', endTitle: '终点' },
  /** 合并图底部：两手柄 = 最早 / 最晚时间，直接落筛选器 */
  filter: { pan: '平移时间范围', panTitle: '拖动调整时间范围：起点 = 最早时间，终点 = 最晚时间', start: '最早时间', end: '最晚时间', startTitle: '最早时间', endTitle: '最晚时间' },
  /** 多平台对比底部：只改图上显示的时间段 */
  window: { pan: '平移显示时段', panTitle: '拖动调整显示时段：只改变图上显示的时间段，不改变筛选范围', start: '显示时段起点', end: '显示时段终点', startTitle: '显示时段起点', endTitle: '显示时段终点' },
} as const satisfies Record<string, TrackLabels>;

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
  /** 可访问名与提示（缺省 = 面板口径 TRACK_LABELS.panel）。2026-12-03 起合并图 / 多平台对比的底部
   *  轨道也换成这一条（Eason：时间轴的调整在所有显示模式下都生效），各自的语义沿用此前
   *  XBrush 的两套说法（审计 P2-28）：编辑筛选范围 = 最早 / 最晚时间；编辑查看窗口 = 起点 / 终点 */
  labels?: TrackLabels;
}) {
  const { ids, lo, hi, s, e, granularity, onChange, onAdjusting } = props;
  const labels = props.labels ?? TRACK_LABELS.panel;
  const [trackRef, trackW] = useObservedWidth();
  const dragRef = useRef<{ kind: DragKind; pointerId: number; startX: number; startS: number; startE: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const [activeDrag, setActiveDrag] = useState<DragKind | null>(null);
  // 回调放 ref（2026-12-04 审计 A-18）：卸载清理只跑一次，不能用挂载那一刻的旧闭包
  const onAdjustingRef = useRef(onAdjusting);
  onAdjustingRef.current = onAdjusting;
  useEffect(
    () => () => {
      // 拖动中卸载（数据包切换 / 显示模式切换恰好发生在拖动中）也要把「调整中」收尾——
      // 否则页面的 Y 轴会停在拖动前的模型，直到再完整拖一次
      if (dragRef.current) {
        dragRef.current = null;
        onAdjustingRef.current?.(false);
      }
    },
    [],
  );
  const n = hi - lo + 1;
  if (n <= 0 || ids.length === 0) return null;

  const pct = (i: number): number => ((i - lo) / Math.max(1, n)) * 100;
  const markS = s - lo;
  const markE = e - lo;
  const textOf = (i: number): string => shortBucketLabel(granularity, ids[i] ?? '');

  const onDragDown = (kind: DragKind) => (ev: ReactPointerEvent<HTMLDivElement>) => {
    ev.preventDefault();
    ev.stopPropagation();
    dragRef.current = { kind, pointerId: ev.pointerId, startX: ev.clientX, startS: s, startE: e };
    setActiveDrag(kind);
    if (kind === 'pan') setPanning(true);
    onAdjusting?.(true);
    try {
      ev.currentTarget.setPointerCapture?.(ev.pointerId); // jsdom 下可能不存在：可选调用
    } catch {
      /* 指针已抬起等情况下会抛错：捕获不到也不中断本次拖动 */
    }
  };
  const onDragMove = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || ev.pointerId !== d.pointerId) return;
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const delta = Math.round(((ev.clientX - d.startX) / rect.width) * n);
    if (d.kind === 'pan') {
      const w = panWindow(d.startS, d.startE, lo, hi, delta);
      if (w.s !== s || w.e !== e) onChange(w.s, w.e);
      return;
    }
    // 两侧手柄同样按相对起点的位移对称换算，值没变时不回调（2026-12-04 审计 A-24）
    if (d.kind === 'start') {
      const i = clamp(d.startS + delta, lo, Math.max(lo, d.startE - (MIN_WINDOW - 1)));
      if (i !== s) onChange(i, d.startE);
    } else {
      const i = clamp(d.startE + delta, Math.min(hi, d.startS + MIN_WINDOW - 1), hi);
      if (i !== e) onChange(d.startS, i);
    }
  };
  const onDragUp = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || ev.pointerId !== d.pointerId) return;
    dragRef.current = null;
    setPanning(false);
    setActiveDrag(null);
    onAdjusting?.(false);
    // pointercancel 之后指针已不是 active，直接 release 会抛 NotFoundError：先判断再释放
    try {
      if (ev.currentTarget.hasPointerCapture?.(ev.pointerId)) {
        ev.currentTarget.releasePointerCapture(ev.pointerId);
      }
    } catch {
      /* 指针已非 active 时忽略 */
    }
  };

  // 窗口外四等分点：离窗口边缘不足 7px 的不画（免得贴在图钉上）。轨道实宽未知（首帧）先全画
  const winLpx = (markS / n) * trackW;
  const winRpx = ((markE + 1) / n) * trackW;
  const narrowWindow = trackW > 0 && winRpx - winLpx < 28;
  const dotShown = (x: number): boolean => trackW <= 0 || x < winLpx - 7 || x > winRpx + 7;

  const handleStyle = (): CSSProperties => ({ cursor: 'ew-resize' });
  const handleClass = (kind: 'start' | 'end'): string => {
    const active = activeDrag === kind ? ' is-active' : '';
    const narrow = narrowWindow ? (kind === 'start' ? ' is-narrow-start' : ' is-narrow-end') : '';
    return `lpl-split-track-handle${active}${narrow}`;
  };

  return (
    <div ref={trackRef} style={{ position: 'relative', height: SPLIT_TRACK_H, minWidth: 0 }}>
      <div
        aria-hidden="true"
        style={{ position: 'absolute', left: 0, right: 0, top: SPLIT_TRACK_RAIL_TOP, height: SPLIT_TRACK_RAIL_H, borderRadius: 12, background: trackColors.rail, boxShadow: `inset 0 0 0 1px ${color.hairline}` }}
      />
      {[0.25, 0.5, 0.75].map((f) => (
        <span
          key={`quad-dot-${f}`}
          data-testid={`track-dot-${f}`}
          aria-hidden="true"
          style={{
            position: 'absolute', left: `${f * 100}%`, top: SPLIT_TRACK_RAIL_TOP + SPLIT_TRACK_RAIL_H / 2,
            width: 2.5, height: 2.5, borderRadius: '50%', background: trackColors.dot,
            transform: 'translate(-50%, -50%)', opacity: dotShown(f * trackW) ? 1 : 0,
            transition: 'opacity 160ms ease', pointerEvents: 'none',
          }}
        />
      ))}
      <div
        title={labels.panTitle}
        aria-label={labels.pan}
        role="slider"
        tabIndex={0}
        aria-valuemin={lo}
        aria-valuemax={Math.max(lo, hi - (e - s))}
        aria-valuenow={s}
        aria-valuetext={`${textOf(s)}–${textOf(e)}`}
        style={{
          position: 'absolute', left: `${pct(s)}%`, width: `${pct(e + 1) - pct(s)}%`, top: SPLIT_TRACK_RAIL_TOP, height: SPLIT_TRACK_RAIL_H,
          borderRadius: 12, background: panning ? trackColors.fillStrong : trackColors.fill,
          boxShadow: `inset 0 0 0 1px ${trackColors.handleSoft}`, cursor: panning ? 'grabbing' : 'grab', touchAction: 'none', zIndex: 1,
        }}
        /* 键盘入口（2026-12-04 审计 A-24）：平移块 = 整段窗口的滑块，方向键整体挪一格 */
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const w = panWindow(s, e, lo, hi, event.key === 'ArrowRight' ? 1 : -1);
          if (w.s !== s || w.e !== e) onChange(w.s, w.e);
        }}
        onPointerDown={onDragDown('pan')} onPointerMove={onDragMove} onPointerUp={onDragUp} onPointerCancel={onDragUp} onLostPointerCapture={onDragUp}
      />
      <div
        className={handleClass('start')}
        style={{ ...handleStyle(), left: `${pct(s)}%` }}
        role="slider"
        tabIndex={0}
        aria-label={labels.start}
        aria-valuemin={lo} aria-valuemax={Math.max(lo, e - MIN_WINDOW + 1)} aria-valuenow={s}
        aria-valuetext={textOf(s)}
        title={`${labels.startTitle} ${textOf(s)}`}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const next = clamp(s + (event.key === 'ArrowRight' ? 1 : -1), lo, Math.max(lo, e - MIN_WINDOW + 1));
          if (next !== s) onChange(next, e);
        }}
        onPointerDown={onDragDown('start')} onPointerMove={onDragMove} onPointerUp={onDragUp} onPointerCancel={onDragUp} onLostPointerCapture={onDragUp}
      >
        <span className="lpl-split-track-pin"><i /></span>
      </div>
      <div
        className={handleClass('end')}
        style={{ ...handleStyle(), left: `${pct(e + 1)}%` }}
        role="slider"
        tabIndex={0}
        aria-label={labels.end}
        aria-valuemin={Math.min(hi, s + MIN_WINDOW - 1)} aria-valuemax={hi} aria-valuenow={e}
        aria-valuetext={textOf(e)}
        title={`${labels.endTitle} ${textOf(e)}`}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const next = clamp(e + (event.key === 'ArrowRight' ? 1 : -1), Math.min(hi, s + MIN_WINDOW - 1), hi);
          if (next !== e) onChange(s, next);
        }}
        onPointerDown={onDragDown('end')} onPointerMove={onDragMove} onPointerUp={onDragUp} onPointerCancel={onDragUp} onLostPointerCapture={onDragUp}
      >
        <span className="lpl-split-track-pin"><i /></span>
      </div>
    </div>
  );
}
