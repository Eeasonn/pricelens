// ============================================================
// §6.5 时间范围：时间筛选簇（TimeRangeCluster = 最晚时间单值选择器，2026-11-13
// 单值化：「自动时间」按钮退役、区间选择改单值——最早时间由底部时间拖块控制）
// + 时间拖块（XBrush 默认导出 = 筛选范围编辑器：轨道全域 = 数据全集，两手柄
// 直接写最早/最晚时间）。
// 第一百一十九轮（走查会）：左侧时间筛选簇抽成 TimeRangeCluster 导出组件。
// 第一百三十一轮波2：时间筛选器统一上移顶部筛选条（FilterBar/TimeBox）。
// 刻度主行恒短格式、年份独立第二行、拖柄标签像素避让（第一百二十三轮）沿用。
// 弹层交互契约（即时开关/外点 Escape 直关/再点输入框切换/弹层内白名单）见
// TimeRangeCluster 注——历史轮记从略。
// ============================================================
import dayjs, { type Dayjs } from 'dayjs';
import { CalendarOutlined } from '@ant-design/icons';
import { ConfigProvider, DatePicker, Segmented } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { useEffect, useRef, useState, type CSSProperties, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { bucketIdOfDate, dateOfBucket } from '../../components/FilterBar/timeUtils';
import { filterBarTheme } from '../../components/FilterBar';
import type { AggMode, Granularity } from '../../dataModel/types';
import { useNarrowViewport } from '../../state/useNarrowViewport';
import { axisTickPlan, fullBucketLabel, GRID, hideOverlappingTicks, MIN_WINDOW, panWindow, type Bucket } from './helpers';
import { color, font, fontSize, radius, selectAccent, trackColors } from '../../theme/tokens';

export interface TimeRangeClusterProps {
  buckets: Bucket[];
  /** 当前最晚桶（筛选范围右端 = 单值选择器的值）。 */
  endId: string;
  granularity: Granularity;
  /** 改最晚时间（2026-11-13 单值化：最早时间由看板底部时间拖块控制）。
   *  手动选定 = 固定时间范围（退出跟随产品的默认窗口）。 */
  onEndChange: (endId: string) => void;
  /** 月/季聚合。周粒度不展示；不传则面板里不出现聚合方式。 */
  agg?: AggMode;
  onAggChange?: (agg: AggMode) => void;
  /** 弹层展开方向：位于页面顶部时向下展开。 */
  placement?: 'topLeft' | 'bottomLeft' | 'bottomRight';
  /** 弹层挂载容器（缺省挂在组件自身根节点）。 */
  popupContainerRef?: RefObject<HTMLDivElement | null>;
}

/** 时间筛选簇 = 最晚时间单值选择器（2026-11-13 Eason：自动时间按钮退役、
 *  区间选择改单值——最早时间由看板底部时间拖块控制）。
 *  独立导出：顶部筛选条 TimeBox 在用。
 *  弹层交互契约沿用：①弹层显隐不依赖 CSS 过渡（transitionName 置空，即时开关）；
 *  ②外点/Escape 关闭改由本组件直接 setState（rc-picker 把关闭延迟一帧 raf，
 *  在 rAF 挂起的嵌入 webview 里永不执行 → 弹层关不掉）；③再点输入框 = 关闭切换
 *  （rc-picker 原生对输入框点击恒保持打开）；④弹层内点击经 xbrush-range-popup
 *  类白名单放行（选段/切聚合不收面板）。 */
export function TimeRangeCluster(props: TimeRangeClusterProps) {
  const { buckets, endId, granularity, onEndChange, agg, onAggChange, placement = 'topLeft', popupContainerRef } = props;
  const narrow = useNarrowViewport();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [rangeOpen, setRangeOpen] = useState(false);
  // 输入框再点切换用：pointerdown 先于 focus/click 落表（focus 会把选择器打开，
  // 点击批内再取渲染值恒为"已开"），故在按下时刻捕获打开态，点击时据此判定切换。
  const rangeOpenRef = useRef(false);
  rangeOpenRef.current = rangeOpen;
  const pressOpenRef = useRef(false);
  // 完成选择的时刻戳：供 handleOpenChange 拦截 rc-picker 选择后的重开请求。
  const justPickedAtRef = useRef(0);
  const n = buckets.length;
  // 关闭兜底（第一百三十一轮波2修）：rc-picker 的外点/Escape 关闭被刻意延迟一帧
  // （useDelayState 的 raf(doUpdate)，防快速开→关抖动），在 rAF 被挂起的环境
  // （后台/遮挡的嵌入 webview）里该帧永不执行，经其内部的关闭路径全部失效、
  // 弹层关不掉（只有直接 setState 的"完成选择"能关）。弹层显隐跟随本组件受控
  // open，这里监听后直接同步 setState，不再等帧。面板挂载在卡片根、不在本簇
  // 子树内，故以 xbrush-range-popup 类白名单放行面板内部点击（选段/切粒度）。
  useEffect(() => {
    if (!rangeOpen) return undefined;
    const onDocPointerDown = (e: PointerEvent): void => {
      const path = (e.composedPath?.() ?? []) as Node[];
      const inPopup = path.some((n2) => n2 instanceof Element && n2.classList.contains('xbrush-range-popup'));
      const root = rootRef.current;
      if (inPopup || (root !== null && path.includes(root))) return;
      setRangeOpen(false);
    };
    const onDocKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setRangeOpen(false);
    };
    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onDocKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onDocKeyDown, true);
    };
  }, [rangeOpen]);
  // 窄屏双日历会把左侧年月挤出视口。隐藏第二张之后，再把弹层左缘拉回屏幕内。
  useEffect(() => {
    if (!rangeOpen || !narrow) return undefined;
    const fit = (): void => {
      const popup = document.querySelector<HTMLElement>('.xbrush-range-popup');
      if (!popup) return;
      const rect = popup.getBoundingClientRect();
      const left = parseFloat(popup.style.left || '0');
      if (rect.left < 8) popup.style.left = `${left + (8 - rect.left)}px`;
      else if (rect.right > window.innerWidth - 8) popup.style.left = `${left - (rect.right - (window.innerWidth - 8))}px`;
    };
    const frame = window.requestAnimationFrame(fit);
    return () => window.cancelAnimationFrame(frame);
  }, [rangeOpen, narrow, granularity]);
  if (n === 0) return null;

  const formatId = (id: string): string => {
    // 周 = YYYYWxx（第一百五十二轮与时间轴刻度统一口径，如 2026W24）
    if (granularity === 'week' && /^\d{6}$/.test(id)) return `${id.slice(0, 4)}W${id.slice(4)}`;
    if (granularity === 'month' && /^\d{6}$/.test(id)) return `${id.slice(0, 4)}-${id.slice(4)}`;
    return id;
  };
  const granularityLabel: Record<Granularity, string> = { week: '周', month: '月', quarter: '季' };
  const pickerMode: 'week' | 'month' | 'quarter' = granularity;
  const pickerValue = dayjs(dateOfBucket(endId, granularity) ?? new Date());
  const pickerFormat = (value: Dayjs): string => formatId(bucketIdOfDate(value.toDate(), granularity));
  const disabledDate = (value: Dayjs): boolean => {
    const id = bucketIdOfDate(value.toDate(), granularity);
    return buckets.findIndex((bucket) => bucket.id === id) < 0;
  };
  const onPickerChange = (value: Dayjs | null): void => {
    if (!value) return;
    onEndChange(bucketIdOfDate(value.toDate(), granularity));
    // 选周即关面板（完成选择）。主动 blur：rc-picker 选完值后 input 仍持焦点，
    // 会紧接着回调 onOpenChange(true) 把面板重新拉起——而其内部状态已随「完成
    // 选择」复位，重开的弹层点格子不再触发 onChange，表现为「第一次选周生效、
    // 之后再选全部卡死」（2026-11-17 Eason 报：面板内选 45 后改选 46 回不去）。
    // 焦点在，重开请求就在；blur 断根，短窗口守卫拦已排队的那一次。
    justPickedAtRef.current = Date.now();
    (document.activeElement as HTMLElement | null)?.blur?.();
    setRangeOpen(false);
  };
  // 选择后的重开拉扯守卫：同上，onOpenChange(true) 在完成选择后的短窗口内
  // 一律忽略（直 setState，不依赖 rc-picker 内部 raf——同关闭兜底思路）。
  const handleOpenChange = (open: boolean): void => {
    if (open && Date.now() - justPickedAtRef.current < 350) return;
    setRangeOpen(open);
  };
  const renderPickerPanel = (panel: ReactNode): ReactNode => (
    <div style={{ display: 'flex', flexDirection: 'column', maxWidth: narrow ? 'calc(100vw - 16px)' : undefined }}>
      <div style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 10px 6px', borderBottom: `1px solid ${color.hairline}` }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ color: color.body, fontSize: fontSize.caption, fontWeight: 600 }}>
            最晚时间（{granularityLabel[granularity]}）
          </span>
        </div>
        {granularity !== 'week' && onAggChange && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ color: color.body, fontSize: fontSize.caption, fontWeight: 600 }}>聚合方式</span>
            <Segmented
              size={narrow ? 'middle' : 'small'}
              aria-label="价格聚合方式"
              value={agg ?? 'avg'}
              options={[{ label: '平均价', value: 'avg' }, { label: '最低价', value: 'min' }]}
              onChange={(value) => onAggChange(value as AggMode)}
            />
            <span style={{ color: color.mute, fontSize: 11 }}>按周聚合</span>
          </div>
        )}
        <div style={{ color: color.mute, fontSize: 11, lineHeight: '16px' }}>
          选最晚时间；更早范围用看板底部时间拖块向左拉
        </div>
      </div>
      {panel}
    </div>
  );

  // 单值选择器可访问名（第一百八十二轮双输入区分开始/结束的机制随区间退役）
  useEffect(() => {
    const inputs = rootRef.current?.querySelectorAll<HTMLInputElement>('.xbrush-range-picker input');
    if (!inputs) return;
    inputs[0]?.setAttribute('aria-label', `最晚时间（${granularityLabel[granularity]}）`);
  });

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'flex', alignItems: narrow ? 'stretch' : 'center', flexDirection: narrow ? 'column' : 'row', gap: 6, minWidth: 0, width: narrow ? '100%' : undefined }}>
      {/* 输入框再点 = 开↔关切换（同步 setState）：打开/关闭都不依赖 rc-picker
          内部那帧 raf（受控开启同样被延迟，挂起环境里点输入框打不开），与关闭
          兜底同一思路。display:contents 不产生盒模型，选择器沿用簇内原 flex 尺寸。
          第一百五十一轮修：弹层经 React portal 挂到簇根，但 React 合成事件沿
          组件树冒泡——面板内点击（翻月箭头等）会从弹层一路冒进本 span，此前
          被误判为「再点输入框」而收起面板；按 DOM 包含关系过滤（弹层 DOM 在
          簇根下、不经过本 span），只认输入框本位点击。 */}
      <span
        onPointerDown={(e) => {
          if (!e.currentTarget.contains(e.target as Node)) return;
          pressOpenRef.current = rangeOpenRef.current;
        }}
        onClick={(e) => {
          if (!e.currentTarget.contains(e.target as Node)) return;
          if (pressOpenRef.current) setRangeOpen(false);
          else setRangeOpen(true);
        }}
        style={{ display: 'contents' }}
      >
        <ConfigProvider locale={zhCN} theme={filterBarTheme}>
          <DatePicker
            key={pickerMode}
            aria-label="最晚时间筛选器"
            className="xbrush-range-picker"
            classNames={{ popup: { root: 'xbrush-range-popup' } }}
            value={pickerValue}
            picker={pickerMode}
            format={pickerFormat}
            suffixIcon={<CalendarOutlined style={{ color: color.mute }} />}
            allowClear={false}
            inputReadOnly
            disabledDate={disabledDate}
            open={rangeOpen}
            onOpenChange={handleOpenChange}
            onChange={onPickerChange}
            panelRender={renderPickerPanel}
            placement={placement}
            transitionName="" // 弹层即时开关：不依赖 CSS transitionend（嵌入 webview 不回报，见上注）
            getPopupContainer={() => popupContainerRef?.current ?? rootRef.current ?? document.body}
            style={{ minWidth: 0, flex: narrow ? '1 1 auto' : '0 0 132px', width: narrow ? '100%' : 132, height: narrow ? 44 : 30 }}
          />
        </ConfigProvider>
      </span>
    </div>
  );
}

export interface XBrushProps {
  buckets: Bucket[];
  /** 当前筛选范围（轨道上的选中段），始终位于 [lo, hi] 内。 */
  s: number;
  e: number;
  /** 轨道全域 = 数据全集桶区间（2026-11-13 起拖块直接编辑筛选范围，
   *  轨道不再是筛选范围本身）。 */
  lo: number;
  hi: number;
  /** 与图表绘图区左缘对齐：轨道通栏一行，左缘内缩到绘图区、右缘到容器右缘。 */
  plotLeft: number;
  granularity: Granularity;
  /** 改筛选范围（2026-11-13：起点 = 最早时间、终点 = 最晚时间直接落筛选器；
   *  旧语义「只调查看窗口不改筛选」随时间筛选单值化退役）。 */
  onChange: (s: number, e: number) => void;
  onAdjusting?: (v: boolean) => void;
  /** 拖块语义（2026-11-29 审计修复 P2-28）：缺省 'filter' = 两手柄直接改筛选范围（最早 /
   *  最晚时间）；'window' = 只改图上的查看窗口、不动筛选范围（多平台对比视图）。控件外观
   *  相同、语义不同——可访问名与提示必须跟着区分，此前两处一字不差 */
  semantics?: 'filter' | 'window';
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
type DragKind = 'start' | 'end' | 'pan';

/** 元素实宽（ResizeObserver；第一百二十三轮像素让位——轨道宽度决定刻度标签像素区间） */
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

export default function XBrush(props: XBrushProps) {
  const {
    buckets, s, e, lo, hi, plotLeft, granularity, onChange, onAdjusting, semantics = 'filter',
  } = props;
  const n = buckets.length;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ kind: DragKind; startX: number; startS: number; startE: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const [activeDrag, setActiveDrag] = useState<DragKind | null>(null);
  const [widthRef, trackW] = useObservedWidth();
  const fontsTick = useFontsReadyTick(); // 字体就绪后让位判定重算一次
  if (n === 0) return null;
  // 可访问名与提示随语义变化（P2-28）：筛选范围编辑器 = 最早 / 最晚时间；查看窗口编辑器 =
  // 起点 / 终点，并写明不改变筛选范围
  const texts = semantics === 'window'
    ? {
        panTitle: '拖动调整查看窗口：只改变图上显示的时间段，不改变筛选范围',
        panLabel: '平移查看窗口',
        startLabel: '查看窗口起点',
        endLabel: '查看窗口终点',
      }
    : {
        panTitle: '拖动调整时间范围：起点 = 最早时间，终点 = 最晚时间',
        panLabel: '平移时间范围',
        startLabel: '最早时间',
        endLabel: '最晚时间',
      };

  const pct = (i: number): number => ((i - lo) / Math.max(1, hi - lo + 1)) * 100;
  const tickPct = (i: number): number => ((i - lo + 0.5) / Math.max(1, hi - lo + 1)) * 100;
  const rangeLabel = (i: number): string => fullBucketLabel(granularity, buckets[i].id);
  // 刻度计划（第123轮口径）：主行恒短格式；窗口两端拖柄标签 = 加粗短格式，
  // 年份行规则同中间刻度（最左显示刻度恒带、换年刻度带）
  const domainIds = buckets.slice(lo, hi + 1).map((b) => b.id);
  const span = Math.max(1, hi - lo + 1);
  // 刻度密度（第一百五十二轮再降一档）：周 ≈ span/4（保持 4 周对齐）/ 月季 ≈ span/5——
  // 轨道只承担拖柄首尾与跨年标注（图内时间轴恢复后中间刻度不再标日期），刻度线更稀
  const tickStep = granularity === 'week'
    ? Math.max(4, Math.ceil(span / 4 / 4) * 4)
    : Math.max(1, Math.ceil(span / 5));
  const plan = axisTickPlan(granularity, domainIds, tickStep, [s - lo, e - lo]);
  // 像素让位（第一百二十三轮）：拖柄两端标签像素区间 = 文本实宽 + 白底 padding；
  // 与之相交（含 4px 间距）的中间刻度标签与刻度线整组隐藏。轨道实宽未知（首帧）
  // 时先全显示，ResizeObserver 回调宽度后重算。
  const EDGE_PAD = 3;
  const labelWOf = (idx: number): number => {
    const year = plan.yearText(idx);
    return Math.max(measureTickText(plan.dateText(idx), 12), year ? measureTickText(year, 12) : 0);
  };
  const xPxOfTick = (i: number): number => ((i - lo + 0.5) / span) * trackW;
  const edgeIdx = plan.indexes.filter((i) => plan.isEdge(i));
  // 第一百五十二轮：中间刻度只画线不标日期，仅换年刻度带标签（拖柄首尾另由
  // edge 标签恒标）；像素让位只在带标签的刻度间判定
  const labeledMidIdx = plan.indexes.filter((i) => !plan.isEdge(i) && plan.yearText(i) !== null);
  const midHidden =
    trackW > 0
      ? hideOverlappingTicks(
          labeledMidIdx.map((i) => ({ x: xPxOfTick(i + lo), w: labelWOf(i) })),
          edgeIdx.map((i) => ({ x: xPxOfTick(i + lo), w: labelWOf(i) + EDGE_PAD * 2 })),
          4,
        )
      : labeledMidIdx.map(() => false);
  const hiddenSet = new Set(labeledMidIdx.filter((_, k) => midHidden[k]));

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
      const delta = Math.round(((ev.clientX - d.startX) / rect.width) * (hi - lo + 1));
      const w = panWindow(d.startS, d.startE, lo, hi, delta);
      if (w.s !== s || w.e !== e) onChange(w.s, w.e);
      return;
    }
    const i = clamp(Math.floor(((ev.clientX - rect.left) / rect.width) * (hi - lo + 1)) + lo, lo, hi);
    if (d.kind === 'start') {
      // 第一百二十五轮：起点上界 = 终点前留足 MIN_WINDOW 桶、终点不越过 hi（与键盘处理同款钳制口径）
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
    position: 'absolute', top: 0, width: 24, height: 28, border: 0, background: 'transparent',
    transform: 'translateX(-50%)', cursor: kind === 'pan' ? (panning ? 'grabbing' : 'grab') : 'ew-resize',
    touchAction: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3,
  });
  const handleGripStyle = (kind: DragKind): CSSProperties => ({
    width: activeDrag === kind ? 6 : 4,
    height: 28,
    borderRadius: radius.pill,
    background: activeDrag === kind ? selectAccent : trackColors.handle,
    boxShadow: activeDrag === kind ? '0 1px 3px rgba(0, 112, 243, 0.28)' : undefined,
  });
  const labelStyle = (i: number, edge: boolean): CSSProperties => ({
    position: 'absolute', left: `${tickPct(i)}%`, top: 34, transform: 'translateX(-50%)',
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0,
    fontSize: 12, lineHeight: '14px', fontFamily: font.family, fontVariantNumeric: 'tabular-nums',
    color: edge ? color.body : color.mute, fontWeight: edge ? 600 : 400, whiteSpace: 'nowrap',
    // 第一百二十三轮：拖柄两端标签白底 + 左右 padding——与相邻灰色刻度叠上时兜底遮盖
    background: edge ? color.canvas : undefined,
    padding: edge ? '0 3px' : undefined,
  });
  const tickStyle = (edge: boolean): CSSProperties => ({
    position: 'absolute', top: 10, width: 1,
    height: edge ? 8 : 5,
    transform: 'translateX(-50%)', background: edge ? color.hairlineStrong : trackColors.tick,
    pointerEvents: 'none',
  });

  return (
    <div
      style={{
        position: 'relative',
        // 通栏一行：左缘内缩到绘图区（plotLeft）、右缘贴容器（预留 GRID.right），
        // 轨道刻度与上方图表的横向位置逐像素对齐。
        margin: `0 ${GRID.right}px 0 0`,
        paddingLeft: plotLeft,
        zIndex: 12,
      }}
    >
      {/* 时间调整窗口轨道（第一百三十一轮波2起唯一内容；时间筛选/「同步」开关已上移）。 */}
      <div
        ref={(el) => {
          trackRef.current = el;
          widthRef.current = el;
        }}
        style={{ position: 'relative', height: 58, minWidth: 0 }}
      >
          <div style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 28, borderRadius: 6, background: trackColors.rail, boxShadow: `inset 0 0 0 1px ${color.hairline}` }} />
          <div
            title={texts.panTitle}
            aria-label={texts.panLabel}
            style={{
              position: 'absolute', left: `${pct(s)}%`, width: `${pct(e + 1) - pct(s)}%`, top: 0, height: 28,
              borderRadius: 6, background: panning ? trackColors.fillStrong : trackColors.fill,
              boxShadow: `inset 0 0 0 1px ${trackColors.handleSoft}`, cursor: panning ? 'grabbing' : 'grab', touchAction: 'none', zIndex: 1,
            }}
            onPointerDown={onDragDown('pan')} onPointerMove={onDragMove} onPointerUp={onDragUp} onPointerCancel={onDragUp}
          />
          {plan.indexes.map((idx) => {
            const i = idx + lo;
            const edge = plan.isEdge(idx);
            // 像素让位：与拖柄两端标签相交的中间刻度线一并隐藏（第一百二十三轮）
            if (hiddenSet.has(idx)) return null;
            return <span key={`tick-${idx}`} aria-hidden="true" style={{ ...tickStyle(edge), left: `${tickPct(i)}%` }} />;
          })}
          {plan.indexes.map((idx) => {
            const i = idx + lo;
            const edge = plan.isEdge(idx);
            const year = plan.yearText(idx);
            // 第一百五十二轮：只标拖柄首尾与跨年刻度，其余只画线；周标签自带
            // 年份（YYYYWxx）不再渲染年份第二行
            if (!edge && year === null) return null;
            if (hiddenSet.has(idx)) return null;
            return (
              <span key={`label-${idx}`} aria-hidden="true" style={{ ...labelStyle(i, edge) }}>
                <span>{plan.dateText(idx)}</span>
                {granularity !== 'week' && year && <em style={{ fontStyle: 'italic', color: color.mute }}>{year}</em>}
              </span>
            );
          })}
          <div
            style={{ ...handleStyle('start'), left: `${pct(s)}%` }} role="slider" tabIndex={0}
            aria-label={texts.startLabel} aria-valuemin={lo} aria-valuemax={Math.max(lo, e - MIN_WINDOW + 1)} aria-valuenow={s} aria-valuetext={rangeLabel(s)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
              event.preventDefault();
              const next = clamp(s + (event.key === 'ArrowRight' ? 1 : -1), lo, Math.max(lo, e - MIN_WINDOW + 1));
              if (next !== s) onChange(next, e);
            }}
            onPointerDown={onDragDown('start')} onPointerMove={onDragMove} onPointerUp={onDragUp} onPointerCancel={onDragUp}
          >
            <span style={handleGripStyle('start')} />
          </div>
          <div
            style={{ ...handleStyle('end'), left: `${pct(e + 1)}%` }} role="slider" tabIndex={0}
            aria-label={texts.endLabel} aria-valuemin={Math.min(hi, s + MIN_WINDOW - 1)} aria-valuemax={hi} aria-valuenow={e} aria-valuetext={rangeLabel(e)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
              event.preventDefault();
              const next = clamp(e + (event.key === 'ArrowRight' ? 1 : -1), Math.min(hi, s + MIN_WINDOW - 1), hi);
              if (next !== e) onChange(s, next);
            }}
            onPointerDown={onDragDown('end')} onPointerMove={onDragMove} onPointerUp={onDragUp} onPointerCancel={onDragUp}
          >
            <span style={handleGripStyle('end')} />
          </div>
      </div>
    </div>
  );
}

