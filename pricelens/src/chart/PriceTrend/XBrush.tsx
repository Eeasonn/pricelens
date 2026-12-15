// ============================================================
// §6.5 时间范围：时间筛选簇（TimeRangeCluster = 最晚时间单值选择器，2026-11-13
// 单值化：「自动时间」按钮退役、区间选择改单值——最早时间由底部时间轨控制）。
// 2026-12-03 Eason「时间轴的调整在所有显示模式下都生效」：原默认导出 XBrush（通栏毛刷，
// 合并图 / 多平台对比底部）退役，全部换成 SplitTimeTrack（同一条轨道，语义用
// SplitTimeTrack.TRACK_LABELS 区分）；本文件只剩 TimeRangeCluster。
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
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { bucketIdOfDate, dateOfBucket } from '../../components/FilterBar/timeUtils';
import { filterBarTheme } from '../../components/FilterBar';
import type { AggMode, Granularity } from '../../dataModel/types';
import { useNarrowViewport } from '../../state/useNarrowViewport';
import type { Bucket } from './helpers';
import { color, fontSize } from '../../theme/tokens';

export interface TimeRangeClusterProps {
  buckets: Bucket[];
  /** 当前最晚桶（筛选范围右端 = 单值选择器的值）。 */
  endId: string;
  granularity: Granularity;
  /** 改最晚时间（2026-11-13 单值化：最早时间由看板底部时间轨的最早时间拖柄控制）。
   *  手动选定 = 固定时间范围（退出跟随产品的默认窗口）。 */
  onEndChange: (endId: string) => void;
  /** 月/季聚合。周粒度不展示；不传则面板里不出现聚合方式。 */
  agg?: AggMode;
  onAggChange?: (agg: AggMode) => void;
  /** 弹层展开方向：位于页面顶部时向下展开。 */
  placement?: 'topLeft' | 'bottomLeft' | 'bottomRight';
  /** 弹层挂载容器（缺省挂在组件自身根节点）。 */
  popupContainerRef?: RefObject<HTMLDivElement | null>;
  /** 摆位单时点模式：顶栏改称「摆位时点」并隐去底部时间轨拖动提示 */
  singlePoint?: boolean;
}

/** 时间筛选簇 = 最晚时间单值选择器（2026-11-13 Eason：自动时间按钮退役、
 *  区间选择改单值——最早时间由看板底部时间轨的最早时间拖柄控制）。
 *  独立导出：顶部筛选条 TimeBox 在用。
 *  弹层交互契约沿用：①弹层显隐不依赖 CSS 过渡（transitionName 置空，即时开关）；
 *  ②外点/Escape 关闭改由本组件直接 setState（rc-picker 把关闭延迟一帧 raf，
 *  在 rAF 挂起的嵌入 webview 里永不执行 → 弹层关不掉）；③再点输入框 = 关闭切换
 *  （rc-picker 原生对输入框点击恒保持打开）；④弹层内点击经 xbrush-range-popup
 *  类白名单放行（选段/切聚合不收面板）。 */
export function TimeRangeCluster(props: TimeRangeClusterProps) {
  const { buckets, endId, granularity, onEndChange, agg, onAggChange, placement = 'topLeft', popupContainerRef, singlePoint = false } = props;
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
      if (e.key !== 'Escape') return;
      // 面板开着时这次 Esc 归面板（一次 Esc 只关最上层，2026-12-04 审计 A-03）：不再冒泡到
      // window 上的区间量尺监听——那会把已提交的选区一并清掉
      e.preventDefault();
      e.stopPropagation();
      setRangeOpen(false);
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
  // endId 解析不出日期时回落到最晚一桶（2026-12-04 审计 A-27：此前回落到「今天」——数据是历史周，
  // 选择器会跳到一个数据里不存在的周）
  const pickerValue = dayjs(dateOfBucket(endId, granularity) ?? dateOfBucket(buckets[n - 1].id, granularity) ?? new Date());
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
    const active = document.activeElement;
    if (active instanceof HTMLElement && rootRef.current?.contains(active)) active.blur();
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
            {singlePoint ? '摆位时点' : '最晚时间'}（{granularityLabel[granularity]}）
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
        {!singlePoint && (
          <div style={{ color: color.mute, fontSize: 11, lineHeight: '16px' }}>
            选最晚时间；更早范围用看板底部时间轨的最早时间拖柄向左拉
          </div>
        )}
      </div>
      {panel}
    </div>
  );

  // 单值选择器可访问名（第一百八十二轮双输入区分开始/结束的机制随区间退役）
  useEffect(() => {
    const inputs = rootRef.current?.querySelectorAll<HTMLInputElement>('.xbrush-range-picker input');
    if (!inputs) return;
    inputs[0]?.setAttribute('aria-label', `${singlePoint ? '摆位时点' : '最晚时间'}（${granularityLabel[granularity]}）`);
  }, [singlePoint, granularity]);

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
