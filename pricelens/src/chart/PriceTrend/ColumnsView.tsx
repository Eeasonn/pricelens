// ============================================================
// 分列视图图（2026-11-27 二轮「视图：对标 / 分列」；前身 = 品牌全景 BrandPanorama）：
// 选择草稿恒为 mains（唯一草稿），本组件接收 columnsOf 分好的品牌列组逐组一张图、
// 单行横向轨道。分组依据只剩品牌（2026-12-02 系列 / 档位退役）。
// 口径与交互（决策记录见 .impeccable/surfaces/stable-optimization-20261127.md §4）：
// · 无默认主品；每列的价差基准默认 = 该列第一个产品，只在图下「分列价格明细」里体现——
//   图上列顶悬停卡不出价差列（2026-12-02 Eason：价差在品牌显示下删除）。
// · 默认共享：查看时间轴（各图底部时间轨、拖任一条全部联动）、区间刷选、Y 轴
//   （全部图并集算一次受控传入，不可切独立；上下限 = 齿轮弹层「Y 轴范围」，全部图一份）、
//   跨图悬停十字线；「轴同步」关 = 各图独立调整查看时间。
// · 工具行（2026-12-02 Eason：「现在不同显示模式下这一栏的功能完全不一样，位置也不一样；
//   这是不合理的」「设置齿轮放到显示的左侧去放置」）：与产品组（合并图 / 分图）共用同一条
//   工具行 ChartToolRow 的同一套槽位——齿轮 → 显示 产品组｜品牌｜合并 → 展示 趋势｜摆位
//   （摆位：时点 + 「按最近有价显示」）→ 阶梯｜平滑（摆位无）‖ 右簇（靠右）：显示全部 →
//   翻页 → 图例 → ⋮。「轴同步」不在工具行，停在共享 Y 轴列正下方、时间轨同一行（AxisSyncDock；
//   2026-12-02 Eason：「轴同步还是放在轴旁边比较合理」）。
//   品牌图本来就按同一批会话态设置（线形 / 缺周沿用 / 刻度 / 悬停比率…）画，现在改这些设置的控件也在：
//   ⋮ 只列对品牌图生效的项（大促档期、折后价 / RRP、缺周沿用、价格显示、价格变化提醒、悬停比率），
//   量 / 促销权益 / 销毛率 / 时点摘要 / 多平台对比品牌图没有、不出。
// · 颜色 = 品牌色（brandColorOf）；组内多条线靠直接标签、tooltip 与悬停隔离辨认。
// · 折线全画：不设条数上限、不自动减少、不强制切图；可读性由图例搜索 / 隔离 / 主动隐藏
//   （LegendTools）与标签 / 图体适应承担。
// · 缺采不造点（buildSeries 同口径：缺采周 null、实线跨接真实锚点）；图下为分列价格明细
//   （Dashboard 经 onSeriesWindow 渲染 TrendTables）。
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ConfigProvider } from 'antd';
import { EyeInvisibleOutlined, HolderOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import { filterBarTheme } from '../../components/FilterBar';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import { selKey } from '../../state/mainSelection';
import { buildSeries, lifecycleDeltaOf } from '../../dataModel/aggregate';
import { brandOfModel, modelNameOf } from '../../components/ProductCascader/tree';
import { configTextOf } from '../../components/ProductCascader';
import {
  effectiveColumnsLayout,
  endBucketOfRange,
  placementBucketLabel,
  placementModelOf,
  placementScaleOf,
  swapWithVisible,
  type ColumnGroup,
} from './columnsModel';
import PlacementPanel, { placementAriaOf } from './PlacementPanel';
// 取数口径 = 顶部全局平台筛选器（与价格页同口径；2026-11-27 演进版退场后是唯一口径）
import { platformLevelForChannel } from '../../state/urlSync';
import usePageViewState, { isStringPair } from '../../state/usePageViewState';
import { dimPromo } from '../../data';
import type { Granularity, Series, SeriesPoint, SeriesQuery } from '../../dataModel/types';
import { color, fontSize, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { getLocalCurrency } from '../../state/fx';
import Chart from './Chart';
import ChartToolbar from './ChartToolbar';
import ChartToolRow from './ChartToolRow';
import { type YLimitState } from './YLimitInputs';
import SplitAxisColumn, { priceHeaderMinWidth } from './SplitAxisColumn';
import SplitTimeTrack, { normalizePanelWindow, TRACK_LABELS } from './SplitTimeTrack';
import SplitScrollBar from './SplitScrollBar';
import { useSettledVisibleTrack } from './useVisibleTrackHeight';
import LegendTools, { type LegendSection } from './LegendTools';
import { PanelToolBtn } from './PanelTools';
import {
  RangeDetachPill,
  TimeSyncMini,
  TimeSyncPill,
  UnifiedTimeTrackBar,
  YAlignPill,
  Y_ALIGN_ANCHOR_LEFT,
  Y_ALIGN_ANCHOR_TOP,
  Y_ALIGN_PRICE_HEADER_TOP,
} from './SyncControls';
import { readTrackLayoutMode } from './trackMode';
import { brushInWindow, type RangeMode } from './rangeRuler';
import {
  GRID,
  PANE_HEAD_H,
  axisTickTextsOf,
  bucketAnchorDate,
  bucketSpans,
  computeYAxis,
  convertWindowIds,
  dataBucketRange,
  enumerateBuckets,
  estGridLeft,
  evenAxisTickStep,
  normalizeWindow,
  padYScaleToHeight,
  perUsdOf,
  seriesSpanRange,
  splitAxisWidth,
  tailDefaultRange,
  tailWindowIds,
  NARROW_DEFAULT_BUCKETS,
  type Bucket,
  type StripGeom,
  type YScale,
} from './helpers';
import {
  buildPromoBands,
  collectTierValues,
  nameZonePlan,
  normalizeLineShape,
  seriesPillMetaOf,
  type LineShapeChoice,
  type PromoBand,
} from './chartModel';
import { seriesKeyMatches, seriesKeyOf, type DetailBucket, type TableGroup } from './tableModel';
import { useNarrowViewport } from '../../state/useNarrowViewport';
import { useConfigVersion } from '../../state/benchmark';
import BrandDot from '../../components/BrandMark';
import { useSlotNavigation } from '../../components/ProductPicker/useSlotNavigation';
import SlotNavButtons from '../../components/ProductPicker/SlotNavButtons';
import DisplayBasisSwitch from '../../components/ProductPicker/DisplayBasisSwitch';
import { useCardDragReorder } from './useCardDragReorder';
import { FixModeBar, fixHrefOf } from './fixMode';

export const COLUMNS_DASH_PATTERNS: readonly (readonly number[])[] = [[]];
/** 没有逐列基准时的空表（模块级常量：引用稳定，否则每次渲染都是新对象 → 明细组重算 → 上报 → 父组件重渲染的死循环） */
const EMPTY_BASELINE_BY_GROUP: Record<string, string | null> = {};

/** 列（页签）的默认价差基准（2026-12-02 第六轮 E2，Eason「价差基准不应该默认无，
 *  而是默认第一个值」）= 该列图上可见系列里的第一个产品；用户显式选过「无」才无
 *  （baselineByGroup[groupKey] = null）。列里没有任何可见系列 = null。 */
export function defaultBaselineKeyOf(vis: readonly Series[]): string | null {
  return vis[0]?.key ?? null;
}

/** 分列不再用线型区分产品；保留旧调用方的统一实线出口。 */
export function dashPatternAt(_i: number): number[] | undefined {
  return undefined;
}

/** 三列网格（趋势模式）；品牌摆位采用最多 5 列并行对照 */
export const COLUMNS_GRID = 3;
export const PLACEMENT_COLUMNS_GRID = 5;
export function columnsGridOf(groupCount: number): number {
  return Math.max(1, Math.min(COLUMNS_GRID, groupCount));
}
export function placementGridOf(groupCount: number): number {
  return Math.max(1, Math.min(PLACEMENT_COLUMNS_GRID, groupCount));
}

const SCROLL_PAD_TOP = 11; // 顶部垫高容纳左上角缺角标题上探半高，与产品组分图逐像素一致
const PANEL_HEAD_H = 26; // 分列卡内顶行（右置显隐 / 换位 / 拖拽把手，避开左上角压边标题）
const Y_AXIS_TOP_BAND = 12;

/** 共享 Y 轴上下限（会话态 columns.yLimit）：sig = 写入时的作用域签名，产品集 / 平台 / 币种一变即视为过期（按自动） */
type ColumnsYLimit = { min: number | null; max: number | null; sig: string | null };
const AUTO_Y_LIMIT: YLimitState = { min: null, max: null };

/** 取数异常占位（与 PriceTrend 同语言） */
const LOAD_ERROR_HINT = (
  <>
    数据加载异常
    <div style={{ marginTop: 4, fontSize: 12 }}>请刷新重试</div>
  </>
);

const listed = (p?: SeriesPoint): boolean => !!p && (p.price != null || p.rrp != null);

/** 窗口切片 + 边缘续接标记（与 PriceTrend.sliceVis 同逻辑） */
function sliceVis(list: Series[], s: number, e: number): Series[] {
  if (s > e) return [];
  return list
    .map((x) => {
      const points = x.points.slice(s, e + 1);
      const edgeStart = listed(points[0]) && (listed(x.points[s - 1]) || listed(x.points[s - 2]));
      const edgeEnd = listed(points[points.length - 1]) && (listed(x.points[e + 1]) || listed(x.points[e + 2]));
      return { ...x, points, edgeStart, edgeEnd };
    })
    .filter((x) => x.points.length > 0);
}

export default function ColumnsView(props: {
  /** 品牌列组（columnsOf 产出）；组件只管摆放与交互 */
  groups: ColumnGroup[];
  /** 图下「分列价格明细」取数口（与 PriceTrend.onSeriesWindow 同契约，Dashboard 渲染） */
  onSeriesWindow?: (groups: TableGroup[], buckets: DetailBucket[], highlightBucketIds?: string[]) => void;
  /** 纠错模式（由看板右侧悬浮球统一控制；摆位视图无价格点时不生效） */
  fixMode?: boolean;
  onExitFixMode?: () => void;
}) {
  const { state, actions } = useFilters();
  const configVersion = useConfigVersion();
  const narrowViewport = useNarrowViewport();
  const columns = state.columns;
  // 摆位图（2026-12-01）：单时点摆位；摆位时没有时间轨（轴同步不出现）
  const placement = effectiveColumnsLayout(columns) === 'placement';
  const groups = props.groups;
  const sels = useMemo(() => groups.flatMap((g) => g.sels), [groups]);

  // ---- 视图设置：与对标视图共用同一批会话态键（两视图切换时显示设置一致）----
  const [sliderScale, setSliderScale] = usePageViewState<number>('dashboard.sliderScale', () => 1);
  const [showYTicks, setShowYTicks] = usePageViewState<boolean>('dashboard.showYTicks', () => true);
  const [showTiers, setShowTiers] = usePageViewState<boolean>('dashboard.showTiers', () => false);
  const [lineShapePref, setLineShapePref] = usePageViewState<LineShapeChoice>('dashboard.lineShape', () => 'smooth');
  // 2026-11-28 前的会话可能存着已退役的 'auto'：读出即归一为平滑
  const lineShapePrefNorm = normalizeLineShape(lineShapePref);
  const lineShape: LineShapeChoice = lineShapePrefNorm;
  // 缺周沿用（2026-12-10 Eason：默认打开；与产品组同一会话态键）
  const [carryGapOn, setCarryGapOn] = usePageViewState<boolean>('dashboard.carryGap', () => true);
  const [labelMode, setLabelMode] = usePageViewState<'detail' | 'compact'>('dashboard.labelMode', () => 'compact');
  // 大促档期 / 促销权益 / 价格变化提醒：与对标视图同一会话态键（阈值包在 { at } 里存——usePageViewState 的 null 默认值只放行对象）
  const [promoBandsOn, setPromoBandsOn] = usePageViewState<boolean>('dashboard.promoBandsOn', () => false);
  const [offersOn, setOffersOn] = usePageViewState<boolean>('dashboard.offersOn', () => false);
  const [changeMarkState, setChangeMarkState] = usePageViewState<{ at: number | null }>('dashboard.changeThreshold', () => ({ at: null }));
  const changeThreshold = changeMarkState.at;
  const setChangeThreshold = (v: number | null): void => setChangeMarkState({ at: v });
  // 共享 Y 轴范围（2026-12-02：与合并图 / 分图同一套工具行——齿轮弹层「Y 轴范围」）。品牌图全部
  // 共用一根轴，限位也只有一份；sig = 写入时的作用域签名，产品集 / 平台 / 币种一变即视为过期
  // （按自动），与合并图同一契约
  const [colYLimitRaw, setColYLimitRaw] = usePageViewState<ColumnsYLimit>('columns.yLimit', () => ({ min: null, max: null, sig: null }));
  const [tipMode, setTipMode] = usePageViewState<'discount' | 'wow'>('dashboard.tipMode', () => 'wow');
  // 分列视图自己的视图态：时间联动 / Y 轴拉齐 / 各图独立窗口
  const [synced, setSynced] = usePageViewState<boolean>('columns.synced', () => true);
  const [yAlign, setYAlign] = usePageViewState<boolean>('dashboard.yAlign', () => true);
  const colYAlign = placement ? true : yAlign;
  const [brandWins, setBrandWins] = usePageViewState<Record<string, [number, number] | null>>('columns.groupWins', () => ({}));
  const [brandWinsGran, setBrandWinsGran] = usePageViewState<string>('columns.groupWinsGran', () => state.granularity);
  // 列显隐 / 列顺序（2026-12-02 第六轮 E6）：每列可一键隐藏与恢复（至少留一列）、
  // 「‹ ›」本地换位；都会话态跨页保留、可重置（与页内视图态同机制）
  const [hiddenCols, setHiddenCols] = usePageViewState<string[]>('columns.hiddenCols', () => []);
  const [colOrder, setColOrder] = usePageViewState<string[]>('columns.colOrder', () => []);
  const commitBrandWins = (
    v: Record<string, [number, number] | null> | ((p: Record<string, [number, number] | null>) => Record<string, [number, number] | null>),
  ): void => {
    setBrandWins(v);
    setBrandWinsGran(state.granularity);
  };
  const [hiddenKeys, setHiddenKeys] = useState<Set<string>>(new Set());
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const [brushRange, setBrushRange] = useState<[number, number] | null>(null);
  const [brandBrushes, setBrandBrushes] = useState<Record<string, [number, number] | null>>({});
  const [lastBrushCol, setLastBrushCol] = useState<string | null>(null);
  // 2026-12-10 Eason：时间段分析同步与轴同步彻底解耦，各列底部卡片可独立切换区间极差/区间涨跌
  const [rangeSynced, setRangeSynced] = usePageViewState<boolean>('dashboard.rangeSync', () => true);
  const [rangeMode, setRangeMode] = usePageViewState<RangeMode>('dashboard.rangeMode', () => 'extreme');
  const [colRangeModes, setColRangeModes] = useState<Record<string, RangeMode>>({});
  const [crossIdx, setCrossIdx] = useState<number | null>(null);
  const [brandCross, setBrandCross] = useState<Record<string, number | null>>({});
  const [crossY, setCrossY] = useState<number | null>(null);

  // ---- 取数：列组选择 → SeriesQuery → buildSeries（与对标视图同口径）----
  const [dataStart, dataEnd] = useMemo(() => dataBucketRange(state.granularity), [state.granularity, configVersion]);
  const stablePlatform = useMemo(() => platformLevelForChannel(state.platform), [state.platform]);
  const query: SeriesQuery = useMemo(
    () => ({
      groups: sels.map((g) => ({
        ...g,
        isOwn: false,
        platform: stablePlatform,
      })),
      granularity: state.granularity,
      startBucket: dataStart,
      endBucket: dataEnd,
      currency: state.currency,
      agg: state.agg,
      scope: { countryCode: state.countryCode, industry: state.industry },
    }),
    [sels, stablePlatform, state.platform, state.granularity, dataStart, dataEnd, state.currency, state.agg, state.countryCode, state.industry],
  );
  const allSeriesRes = useMemo<{ series: Series[]; failed: boolean }>(() => {
    if (query.groups.length === 0) return { series: [], failed: false };
    try {
      return { series: buildSeries(query), failed: false };
    } catch {
      return { series: [], failed: true };
    }
  }, [query, configVersion]);
  // 产品辨识使用品牌色与直接标签，不再按组内序改变线型。
  const allSeries = useMemo<Series[]>(() => allSeriesRes.series, [allSeriesRes]);
  // ---- 全集桶 / 默认近段窗口 / 查看窗口（与 PriceTrend 同口径；视图态键共用）----
  const buckets: Bucket[] = useMemo(() => enumerateBuckets(state.granularity, dataStart, dataEnd), [state.granularity, dataStart, dataEnd, configVersion]);
  const bucketIds = useMemo(() => buckets.map((b) => b.id), [buckets]);
  const span = useMemo(() => seriesSpanRange(allSeries), [allSeries]);
  const tailBounds = useMemo(
    () => state.adaptive ? tailDefaultRange(buckets, span, state.granularity) : null,
    [state.adaptive, buckets, span, state.granularity],
  );
  const selectedProductKey = JSON.stringify(sels.map((g) => `${g.modelId}|${g.romram}`).sort());
  // 共享 Y 轴限位：签名与当前作用域一致才生效，否则按自动。必须按值记忆——每渲染新建对象会让
  // scaleFor 换新 → scales 重算 → effect 回写，等于无限重渲染
  const yLimitSig = JSON.stringify([selectedProductKey, stablePlatform, state.currency, state.countryCode, state.industry]); // 国家 / 产业进签名：换国家价格水平不同（2026-12-04 审计 B-20）
  const colYLimitLive = useMemo<YLimitState>(
    () => (colYLimitRaw.sig === yLimitSig && (colYLimitRaw.min != null || colYLimitRaw.max != null) ? { min: colYLimitRaw.min, max: colYLimitRaw.max } : AUTO_Y_LIMIT),
    [colYLimitRaw, yLimitSig],
  );
  const tailKey = tailBounds ? `${state.granularity}|${tailBounds[0]}|${tailBounds[1]}|${selectedProductKey}` : '';
  const tailAppliedRef = useRef('');
  const windowKey = 'dashboard.windowIds';
  const windowGranKey = 'dashboard.windowIdsGran';
  const [windowIds, setWindowIdsRaw] = usePageViewState<[string, string] | null>(windowKey, () => null, (v): v is [string, string] | null => v === null || isStringPair(v));
  const [windowIdsGran, setWindowIdsGran] = usePageViewState<string>(windowGranKey, () => state.granularity);
  const commitWindowIds = (v: [string, string] | null | ((p: [string, string] | null) => [string, string] | null)): void => {
    setWindowIdsRaw(v);
    setWindowIdsGran(state.granularity);
  };
  // 挂载首跑若范围已与默认窗口一致，保留会话里的查看窗口（2026-12-04 审计 B-28，与产品组视图同一规则）：
  // 此前每次挂载都把查看窗口写回整段——从多平台对比收窄的窗口经一次「品牌」就丢了
  const tailMountedRef = useRef(false);
  useLayoutEffect(() => {
    if (!tailBounds) {
      tailAppliedRef.current = '';
      return;
    }
    if (tailAppliedRef.current === tailKey) return;
    tailAppliedRef.current = tailKey;
    const rangeUnchanged = state.rangeStart === tailBounds[0] && state.rangeEnd === tailBounds[1];
    if (!rangeUnchanged) actions.set({ rangeStart: tailBounds[0], rangeEnd: tailBounds[1] });
    if (tailMountedRef.current || !rangeUnchanged) {
      commitWindowIds(null);
      commitBrandWins({});
    }
    tailMountedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tailKey]);
  // 粒度切换：窗口端点换算到新粒度桶边界；独立窗口失义回落共享窗口
  const granRef = useRef(state.granularity);
  useLayoutEffect(() => {
    if (granRef.current === state.granularity) return;
    const prev = granRef.current;
    granRef.current = state.granularity;
    setWindowIdsRaw((ids) => (ids ? convertWindowIds(ids, prev, state.granularity) : null));
    setWindowIdsGran(state.granularity);
    commitBrandWins({});
  }, [state.granularity]);
  useLayoutEffect(() => {
    if (brandWinsGran === state.granularity) return;
    setBrandWins({});
    setBrandWinsGran(state.granularity);
  }, [brandWinsGran, state.granularity, setBrandWins, setBrandWinsGran]);
  // 仅挂载期判定一次（2026-12-04 审计 B-12，与 index.tsx 2026-11-29 的修复对齐）：此前依赖是全量的，
  // 页内切粒度时本 effect 与上方换算 effect 在同一次提交里先后执行——拿到旧闭包里的戳，把刚换算好
  // 的窗口复位成整段（从多平台对比带着收窄窗口进来再切粒度，窗口变回整个筛选范围）
  useLayoutEffect(() => {
    if (windowIdsGran === state.granularity) return;
    setWindowIdsRaw(null);
    setWindowIdsGran(state.granularity);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 时间筛选器在图外改范围或切粒度 → 查看窗口与各品牌独立时间窗/选区一并复位为新范围
  const rangeWatchRef = useRef({ gran: state.granularity, key: `${state.rangeStart}|${state.rangeEnd}` });
  useEffect(() => {
    const prev = rangeWatchRef.current;
    const key = `${state.rangeStart}|${state.rangeEnd}`;
    if (prev.gran === state.granularity && prev.key === key) return;
    rangeWatchRef.current = { gran: state.granularity, key };
    commitBrandWins({});
    setBrandBrushes({});
    setLastBrushCol(null);
    setBrushRange(null);
    if (prev.gran !== state.granularity) return;
    commitWindowIds(null);
  }, [state.granularity, state.rangeStart, state.rangeEnd]);
  // 桶集合变化（粒度 / 国家 / 时间筛选）= 下标失义，刷选与悬停清掉
  const bucketIdsKey = bucketIds.join(',');
  useEffect(() => {
    setBrushRange(null);
    setBrandBrushes({});
    setLastBrushCol(null);
    setCrossIdx(null);
    setBrandCross({});
  }, [bucketIdsKey]);
  // 选择集变化 = 图例隐藏 / 悬停残留失效
  const selSig = JSON.stringify(sels.map(selKey));
  useEffect(() => {
    setHiddenKeys(new Set());
    setHoverKey(null);
  }, [selSig]);
  // 换主品 / 价格类型 / 币种 → 滑杆倍率复位 ×1（2026-12-04 审计 B-28，与产品组视图同一规则）：两个视图
  // 共用同一份会话态，此前只有产品组视图复位——在品牌视图调到 ×2 后换产品仍是 ×2，切回产品组却变回 ×1。
  // 只在键相对「上次见到的值」变化时复位，挂载首跑不动会话里恢复的倍率
  const yAxisResetKey = JSON.stringify([state.mains, state.priceTypes, state.currency]);
  const yAxisResetSeenRef = useRef<string | null>(null);
  useEffect(() => {
    if (yAxisResetSeenRef.current === null || yAxisResetSeenRef.current === yAxisResetKey) {
      yAxisResetSeenRef.current = yAxisResetKey;
      return;
    }
    yAxisResetSeenRef.current = yAxisResetKey;
    setSliderScale(1);
  }, [yAxisResetKey]);

  const filterBounds = useMemo<[number, number]>(() => {
    const indexOf = (id: string, fallback: number): number => {
      const i = buckets.findIndex((b) => b.id === id);
      return i >= 0 ? i : fallback;
    };
    const start = indexOf(state.rangeStart, 0);
    const end = indexOf(state.rangeEnd, Math.max(0, buckets.length - 1));
    return start <= end ? [start, end] : [end, start];
  }, [buckets, state.rangeStart, state.rangeEnd]);
  // ---- 摆位图：时点 = 顶部时间筛选器终点；默认按最近有价显示、单时点无对比 ----
  const endBucket = useMemo(() => endBucketOfRange(buckets, state.rangeStart, state.rangeEnd), [buckets, state.rangeStart, state.rangeEnd]);
  const [placementNeed, setPlacementNeed] = useState<Record<string, number>>({});
  const onPlacementNeed = useCallback((key: string, h: number) => {
    setPlacementNeed((prev) => (prev[key] === h ? prev : { ...prev, [key]: h }));
  }, []);
  const placementDualPref = Boolean(columns.dualCurrency);
  const localCcyIsUsd = getLocalCurrency() === 'USD';
  const placementDualOn = placement && placementDualPref && !localCcyIsUsd;
  const placementPruneSig = `${selectedProductKey}|${state.countryCode}|${state.industry}|${endBucket ?? ''}|${state.currency}|${placementDualOn ? 'dual' : 'single'}|${hiddenCols.join(',')}`;
  useEffect(() => {
    setPlacementNeed({});
  }, [placementPruneSig]);
  const includeRrpDumbbell = Boolean(state.priceTypes.discounted && state.priceTypes.rrp);
  const win = useMemo(
    () =>
      normalizeWindow(
        buckets,
        windowIds ??
          (narrowViewport && state.granularity === 'week' && state.adaptive
            ? tailWindowIds(bucketIds.slice(filterBounds[0], filterBounds[1] + 1), NARROW_DEFAULT_BUCKETS)
            : null),
        [state.rangeStart, state.rangeEnd],
      ),
    [buckets, windowIds, narrowViewport, state.granularity, state.adaptive, bucketIds, filterBounds, state.rangeStart, state.rangeEnd],
  );

  // ---- 品牌图集合：系列归属 = 选择按 selKey 落到组（series.brand 只用于配色） ----
  const groupSig = groups.map((g) => g.key).join('|');
  const panelData = useMemo(
    () =>
      groups.map((g) => {
        const keys = g.sels.map((sel) => seriesKeyOf(sel));
        return {
          key: g.key,
          label: g.label,
          brand: g.brand,
          series: allSeries.filter((s) => keys.some((k) => seriesKeyMatches(s.key, k))),
          failed: allSeriesRes.failed,
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [groupSig, allSeries, allSeriesRes.failed],
  );
  // 2026-12-03 Eason「条的左边界应该是最早周」：时间轨可调全域 = 数据全集（不再是筛选范围）——
  // 独立态的品牌窗口可以拉到筛选范围之前，不被钳回 rangeStart
  const fullBounds = useMemo<[number, number]>(() => [0, Math.max(0, buckets.length - 1)], [buckets.length]);
  const effWins = useMemo(() => {
    const m: Record<string, [number, number]> = {};
    for (const p of panelData) m[p.key] = normalizePanelWindow(brandWins[p.key] ?? null, win.s, win.e, fullBounds[0], fullBounds[1]);
    return m;
  }, [panelData, brandWins, win.s, win.e, fullBounds]);
  const panelViews = useMemo(
    () =>
      panelData.map((p) => {
        const [ps, pe] = effWins[p.key] ?? [win.s, win.e];
        const all = sliceVis(p.series, ps, pe);
        return { ...p, all, vis: all.filter((x) => !hiddenKeys.has(x.key)), win: [ps, pe] as [number, number] };
      }),
    [panelData, effWins, win.s, win.e, hiddenKeys],
  );
  // 第六轮 E6：可见列 = 未被一键隐藏的列（colOrder 本地换位保序）；至少保留一列
  // （最后一张不可隐藏由 toggle 阻止，这里再兜底）。隐藏列 = 整列退出布局：
  // Y 并集 / 名称带宽 / 档位判定 / 摆位轴域都按可见列算
  const orderedPanels = useMemo(() => {
    if (colOrder.length === 0) return panelViews;
    const rank = new Map(colOrder.map((k, i) => [k, i] as const));
    return [...panelViews].sort((a, b) => (rank.get(a.key) ?? 999) - (rank.get(b.key) ?? 999));
  }, [panelViews, colOrder]);
  const visPanels = useMemo(() => {
    const hidden = new Set(hiddenCols);
    const list = orderedPanels.filter((p) => !hidden.has(p.key));
    return list.length > 0 ? list : orderedPanels.slice(0, 1);
  }, [orderedPanels, hiddenCols]);
  // 2026-12-10 Eason：按当前同屏可见页自适应共享 Y 轴（与产品组分图同口径），避免屏外高价品牌把当前页拉出大片空白；
  // 2026-12-11 Eason：同时按停留位置可见卡片实测轨道高度，避免屏外更长的底部卡片把当前页底下撑出大片空白。
  const navOpts = useMemo(() => (placement ? { maxCapacity: PLACEMENT_COLUMNS_GRID, minSlideWidth: 192 } : {}), [placement]);
  const [colTrackEl, setColTrackEl] = useState<HTMLDivElement | null>(null);
  const columnsNavigation = useSlotNavigation(visPanels.length, undefined, navOpts);
  const cols = placement
    ? Math.min(placementGridOf(visPanels.length), columnsNavigation.capacity)
    : Math.min(columnsGridOf(visPanels.length), columnsNavigation.capacity);
  const visColAllKeys = useMemo(() => visPanels.map((p) => p.key), [visPanels]);
  const {
    visibleKeys: visibleColKeys,
    trackHeight: colTrackHeight,
    onTrackScroll: onColumnsTrackScroll,
  } = useSettledVisibleTrack({
    trackEl: colTrackEl,
    allKeys: visColAllKeys,
    navOffset: columnsNavigation.offset,
    capacity: cols,
    padTop: SCROLL_PAD_TOP,
    padBottom: 0,
    onNavScroll: columnsNavigation.onScroll,
  });
  const visibleSlotPanels = useMemo(() => {
    const visSet = new Set(visibleColKeys);
    const slice = visPanels.filter((p) => visSet.has(p.key));
    return slice.length > 0 ? slice : visPanels;
  }, [visPanels, visibleColKeys]);
  const visibleSlotKeySig = useMemo(() => visibleSlotPanels.map((p) => p.key).join(','), [visibleSlotPanels]);
  const placementModel = useMemo(() => {
    if (!placement) return null;
    const visKeySet = new Set(visPanels.map((p) => p.key));
    const pageKeySet = new Set(visibleSlotPanels.map((p) => p.key));
    const visGroups = groups.filter((g) => visKeySet.has(g.key));
    const opts = {
      priceTypes: state.priceTypes,
      hidden: hiddenKeys,
      placeMissingAtLastPrice: true,
      includeRrp: includeRrpDumbbell,
      domainKeys: pageKeySet,
    };
    const base = placementModelOf(
      visGroups.map((g) => ({ key: g.key, sels: g.sels, series: allSeries })),
      endBucket,
      state.currency,
      opts,
    );
    const need = Math.max(0, ...visibleSlotPanels.map((p) => placementNeed[p.key] ?? 0));
    return need > base.plotHeight
      ? placementModelOf(
        visGroups.map((g) => ({ key: g.key, sels: g.sels, series: allSeries })),
        endBucket,
        state.currency,
        { ...opts, plotHeight: need },
      )
      : base;
  }, [placement, groups, visPanels, visibleSlotPanels, allSeries, endBucket, state.currency, state.priceTypes, hiddenKeys, placementNeed, includeRrpDumbbell]);
  const placementScale = useMemo(
    () => (placementModel ? placementScaleOf(placementModel.domain, placementModel.plotHeight, perUsdOf(state.currency)) : null),
    [placementModel, state.currency],
  );
  // 列集合变化（换选品）后，隐藏记录与顺序表只保留当前还存在的列键（2026-12-04 审计 B-05）：
  // 此前会话里的旧品牌键仍被计进「显示全部（N 列已隐藏）」；新选品只有那一列时会被旧记录判成
  // 「已隐藏」——靠兜底才显示出来，眼睛按钮因「只剩一列」被禁用
  const panelKeysSig = JSON.stringify(panelViews.map((p) => p.key));
  useEffect(() => {
    const live = new Set(JSON.parse(panelKeysSig) as string[]);
    setHiddenCols((prev) => (prev.every((k) => live.has(k)) ? prev : prev.filter((k) => live.has(k))));
    setColOrder((prev) => (prev.every((k) => live.has(k)) ? prev : prev.filter((k) => live.has(k))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelKeysSig]);
  // 至少一列可见与状态对齐（2026-12-04 审计 B-07）：只剩的那一列正好带着旧隐藏记录时，此前靠
  //「全隐藏兜底显示第一列」才看得见，状态里它仍是「已隐藏」——「显示全部（1 列已隐藏）」常驻、
  // 眼睛按钮禁用；摆位模型只收未隐藏列 → 整列「均无价格」。现在直接去掉第一列的隐藏记录
  const allColsHidden = orderedPanels.length > 0 && orderedPanels.every((p) => hiddenCols.includes(p.key));
  useEffect(() => {
    if (!allColsHidden) return;
    const first = orderedPanels[0]?.key;
    setHiddenCols((prev) => prev.filter((k) => k !== first));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allColsHidden]);
  const toggleColHidden = (key: string): void => {
    setHiddenCols((prev) => {
      const set = new Set(prev);
      if (set.has(key)) {
        set.delete(key);
        return [...set];
      }
      const visibleCount = panelViews.filter((p) => !set.has(p.key)).length;
      if (visibleCount <= 1) return prev; // 至少留一列（最后一张不可隐藏）
      set.add(key);
      return [...set];
    });
  };
  const showAllCols = (): void => setHiddenCols([]);
  const isolateCol = (key: string): void => {
    if (orderedPanels.length <= 1) return;
    setHiddenCols(orderedPanels.filter((p) => p.key !== key).map((p) => p.key));
  };
  // Y 轴范围提交（齿轮弹层，与合并图同一收口规则）：null = 该侧恢复自动；否则按百位收口、
  // 与对侧至少保留一格（防拖越对侧把轴挤翻）、下限不为负。全部品牌图共用这一份
  const commitYLimit = (kind: 'min' | 'max', v: number | null): void => {
    let next: number | null = null;
    if (v != null && Number.isFinite(v)) {
      const scale = visPanels[0] ? scales[visPanels[0].key] : null;
      next = Math.max(0, v);
      if (scale) {
        const step = scale.interval;
        if (kind === 'max') next = Math.max(next, scale.min + step);
        else next = Math.min(next, Math.max(0, scale.max - step));
      }
    }
    // 对侧在 updater 里读上一份状态：「自适应」= 同一次点击里先后交回上限、下限，用渲染闭包里的
    // 旧值会把先清掉的一侧又写回去（与产品组分图同一处修复）；签名过期的旧限位不顺带复活
    setColYLimitRaw((p) => {
      const live = p.sig === yLimitSig ? p : AUTO_Y_LIMIT;
      return { min: kind === 'min' ? next : live.min, max: kind === 'max' ? next : live.max, sig: yLimitSig };
    });
  };
  // 折后价 / RRP 显隐（⋮ 菜单）：与 PriceTrend 同规则——至少保留一种价格
  const setPriceType = (key: 'discounted' | 'rrp', val: boolean): void => {
    const next = { ...state.priceTypes, [key]: val };
    if (!next.discounted && !next.rrp) return;
    actions.set({ priceTypes: next });
  };
  // ‹ › 换位 = 在当前显示顺序里与相邻的可见列交换（2026-12-04 审计 B-01：此前按「基础序 +
  // 一次交换」整体覆盖顺序表，同一列连点两次第二次没变化、排好的顺序被重置）
  const moveColTo = (dragKey: string, targetKey: string): void => {
    if (dragKey === targetKey) return;
    const keys = orderedPanels.map((p) => p.key);
    const from = keys.indexOf(dragKey);
    const to = keys.indexOf(targetKey);
    if (from < 0 || to < 0) return;
    keys.splice(to, 0, keys.splice(from, 1)[0]);
    setColOrder(keys);
  };
  const cardDragRef = useRef<(() => void) | null>(null);
  const moveColDir = (key: string, dir: -1 | 1): void => {
    const hidden = new Set(hiddenCols);
    const next = swapWithVisible(orderedPanels.map((p) => p.key), (k) => hidden.has(k), key, dir);
    if (next) {
      cardDragRef.current?.();
      setColOrder(next);
    }
  };

  // ---- Y 轴：按当前同屏可见品牌页（visibleSlotPanels，如 1–3 / 4）的可见系列并集计算共享 Y 轴，
  //      避免翻页外高价品牌把当前页拉出大片空白；翻页静止后动态重算 ----
  const adaptKey = JSON.stringify([
    selectedProductKey,
    state.countryCode, state.industry,
    [...hiddenKeys].sort().join(','),
    [...hiddenCols].sort().join(','),
    visibleSlotKeySig,
    state.priceTypes.discounted, state.priceTypes.rrp,
    state.currency, state.granularity, state.rangeStart, state.rangeEnd,
    stablePlatform,
    visibleSlotPanels.map((p) => p.win.join(':')).join('|'),
  ]);
  // 刻度基线（步长滞回 + 非触发时机冻结）按键存：共享 Y 轴全部图共用一个键
  const SHARED_SCALE_KEY = '__shared__';
  const scaleBaseRef = useRef<{ key: string; intervalUsd: number } | null>(null);
  const scalePrevRef = useRef<Record<string, YScale>>({});
  const colPrevVisibleSigRef = useRef<string | null>(null);
  const scaleFor = useCallback(
    (series: Series[], seriesGroups?: readonly (readonly Series[])[]): YScale => {
      if (adjusting && scalePrevRef.current[SHARED_SCALE_KEY]) return scalePrevRef.current[SHARED_SCALE_KEY];
      const frozen = scaleBaseRef.current && scaleBaseRef.current.key === adaptKey ? { intervalUsd: scaleBaseRef.current.intervalUsd } : undefined;
      const sameVisiblePage = colPrevVisibleSigRef.current === visibleSlotKeySig;
      return computeYAxis({
        series,
        seriesGroups,
        priceTypes: state.priceTypes,
        sliderScale,
        allowBreak: false,
        perUsd: perUsdOf(state.currency),
        prev: sameVisiblePage ? scalePrevRef.current[SHARED_SCALE_KEY] : undefined,
        freeze: frozen,
        yMin: colYLimitLive.min, // 共享 Y 轴上下限（齿轮弹层「Y 轴范围」）；null = 该侧自动
        yMax: colYLimitLive.max,
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [adaptKey, visibleSlotKeySig, state.priceTypes, sliderScale, state.currency, adjusting, colYLimitLive],
  );
  const scales = useMemo(() => {
    const m: Record<string, YScale> = {};
    if (colYAlign) {
      // 2026-12-10：仅按当前同屏可见页算共享 Y 轴，无数据时回落全部可见列；
      // 2026-12-11：按单列分组传 seriesGroups，避免把多列系列数相加导致单图无谓拔高
      const pageSeries = visibleSlotPanels.flatMap((p) => p.vis);
      const union = pageSeries.length > 0
        ? scaleFor(pageSeries, visibleSlotPanels.map((p) => p.vis))
        : scaleFor(visPanels.flatMap((p) => p.vis), visPanels.map((p) => p.vis));
      for (const p of visPanels) m[p.key] = union;
      return m;
    }
    // 独立 Y 轴模式：每列按自身系列独立缩放，再把同屏可见列绘图区对齐等高
    for (const p of visPanels) {
      m[p.key] = computeYAxis({
        series: p.vis,
        seriesGroups: [p.vis],
        priceTypes: state.priceTypes,
        sliderScale,
        allowBreak: false,
        perUsd: perUsdOf(state.currency),
        yMin: colYLimitLive.min,
        yMax: colYLimitLive.max,
      });
    }
    const visKeySet = new Set(visibleSlotPanels.map((p) => p.key));
    const visHeights = Object.entries(m)
      .filter(([k]) => visKeySet.has(k))
      .map(([, s]) => s.plotHeight);
    const targetH = Math.max(0, ...(visHeights.length > 0 ? visHeights : Object.values(m).map((s) => s.plotHeight)));
    for (const k of Object.keys(m)) {
      if (!visKeySet.has(k)) continue;
      if (colYLimitLive.min == null && colYLimitLive.max == null) m[k] = padYScaleToHeight(m[k], targetH);
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colYAlign, visPanels, visibleSlotPanels, scaleFor, state.priceTypes, sliderScale, state.currency, colYLimitLive]);
  useEffect(() => {
    if (adjusting) return; // 刷选拖动中冻结：不更新基线
    // 未选品牌时没有任何图：不建基线（空态不渲染图）
    const first = visPanels[0];
    if (!first) return;
    scalePrevRef.current = { [SHARED_SCALE_KEY]: scales[first.key] };
    scaleBaseRef.current = { key: adaptKey, intervalUsd: scales[first.key].intervalUsd };
    colPrevVisibleSigRef.current = visibleSlotKeySig;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adaptKey, visibleSlotKeySig, scales, adjusting, visPanels]);

  const yAxisVisible = showYTicks || (state.currency === 'usd' && showTiers);
  const panelGridTop = (yAxisVisible ? Y_AXIS_TOP_BAND : 8) + PANE_HEAD_H;
  // 名称带宽：全部品牌图统一取全局最长名（各图等宽，名称完整）
  // 2026-11-28（Eason「显示全名」）：带宽 / 降级 / 折行走 nameZonePlan，名称按药丸真实字体量宽。
  // 2026-12-02（Eason：侧边小药丸别占那么大空间）：整列同品牌，药丸不显示品牌名，
  // 算带宽时也不算品牌词（Chart 内部 hidePillBrand 同一口径）
  const hidePillBrand = true;
  const { nameZoneW, colNameZoneWMap } = useMemo(() => {
    const widthOf = (list: Series[], plotH: number, cap?: number): number => {
      return nameZonePlan(
        list.map((s) => { const meta = seriesPillMetaOf(s); return meta.brandWord ? { ...meta, brandWord: null } : meta; }),
        plotH,
        () => false,
        cap,
      ).width;
    };
    const map: Record<string, number> = {};
    let w = 0;
    for (const p of visPanels) {
      const cw = widthOf(p.vis, scales[p.key]?.plotHeight ?? Number.POSITIVE_INFINITY);
      map[p.key] = cw;
      if (cw > w) w = cw;
    }
    return { nameZoneW: w, colNameZoneWMap: map };
  }, [visPanels, scales, state.granularity]);
  const tickTexts = useMemo(() => {
    // 共享 Y 轴 = 全图同一份刻度文案
    if (placementScale) return axisTickTextsOf(placementScale);
    const first = visPanels[0];
    return first ? axisTickTextsOf(scales[first.key]) : [];
  }, [scales, visPanels, placementScale]);
  const axisW = splitAxisWidth(state.currency, showYTicks, showTiers, tickTexts);
  const tierValues = useMemo(() => collectTierValues(visPanels.flatMap((p) => p.vis), state.priceTypes), [visPanels, state.priceTypes]);

  // ---- 大促背景带（随国家日历；各图按自己的生效窗口自算）----
  const scopedPromos = useMemo(() => {
    const fromSeries = new Set<string>();
    for (const s of allSeries) for (const pl of s.channelBadge?.platforms ?? []) fromSeries.add(pl);
    const lower = new Set([...fromSeries].map((p) => p.toLowerCase().replace(/[^a-z0-9]/g, '')));
    return dimPromo.filter(
      (p) => p.country_code === state.countryCode
        && (p.platforms == null || p.platforms.some((pl) => lower.has(pl.toLowerCase().replace(/[^a-z0-9]/g, ''))) || fromSeries.size === 0),
    );
  }, [state.countryCode, allSeries, configVersion]);
  const promoBandsOf = useCallback(
    (p: { key: string; win: [number, number] }): PromoBand[] => {
      if (!promoBandsOn) return [];
      return buildPromoBands({ promos: scopedPromos, spans: bucketSpans(state.granularity, buckets.slice(p.win[0], p.win[1] + 1)) });
    },
    [promoBandsOn, scopedPromos, state.granularity, buckets],
  );

  // ---- 交互 ----
  // 同步态拖时间轨（2026-12-03）：轨道全域 = 数据全集，两端直接写筛选范围（与合并图底部拖块、
  // 产品组分图同语义）——不再只动共享查看窗口，最晚时间选择器 / 地址栏 rs、re 与图面一致
  const onFilterRangeChange = (s: number, e: number): void => {
    if (!buckets[s] || !buckets[e]) return;
    actions.set({ adaptive: false, rangeStart: buckets[s].id, rangeEnd: buckets[e].id });
  };
  const onGroupWindowChange = (groupKey: string) => (s: number, e: number): void => {
    if (!buckets[s] || !buckets[e]) return;
    commitBrandWins((prev) => ({ ...prev, [groupKey]: [s, e] }));
  };
  // S1 双同步模型：时间联动统一控制横轴时间窗与区间框选；区间摘要卡内仍保留临时脱离按钮
  const toggleTimeSync = (): void => {
    if (synced) {
      commitBrandWins((prev) => {
        const next = { ...prev };
        for (const p of panelViews) next[p.key] = [win.s, win.e];
        return next;
      });
      if (rangeSynced) {
        if (brushRange) {
          const nextBrushes: Record<string, [number, number] | null> = {};
          for (const p of panelViews) nextBrushes[p.key] = [...brushRange];
          setBrandBrushes(nextBrushes);
          setLastBrushCol(panelViews[0]?.key ?? null);
          setBrushRange(null);
        }
        setRangeSynced(false);
      }
    } else {
      commitBrandWins({});
      if (!rangeSynced) {
        const candidateBrush =
          (lastBrushCol && !hiddenCols.includes(lastBrushCol) ? brandBrushes[lastBrushCol] : null) ??
          visPanels.map((p) => brandBrushes[p.key]).find((r): r is [number, number] => r != null) ??
          Object.values(brandBrushes).find((r): r is [number, number] => r != null) ??
          null;
        setBrandBrushes({});
        setLastBrushCol(null);
        setBrushRange(candidateBrush ? [candidateBrush[0], candidateBrush[1]] : null);
        setRangeSynced(true);
      }
    }
    setSynced(!synced);
    setCrossIdx(null);
    setBrandCross({});
  };
  const toggleRangeSynced = (): void => {
    if (rangeSynced) {
      if (brushRange) {
        const nextBrushes: Record<string, [number, number] | null> = {};
        for (const p of panelViews) nextBrushes[p.key] = [...brushRange];
        setBrandBrushes(nextBrushes);
        setLastBrushCol(panelViews[0]?.key ?? null);
        setBrushRange(null);
      }
      setRangeSynced(false);
    } else {
      const candidateBrush =
        (lastBrushCol && !hiddenCols.includes(lastBrushCol) ? brandBrushes[lastBrushCol] : null) ??
        visPanels.map((p) => brandBrushes[p.key]).find((r): r is [number, number] => r != null) ??
        Object.values(brandBrushes).find((r): r is [number, number] => r != null) ??
        null;
      setBrandBrushes({});
      setLastBrushCol(null);
      setBrushRange(candidateBrush ? [candidateBrush[0], candidateBrush[1]] : null);
      setRangeSynced(true);
    }
  };
  const setColRangeMode = (key: string, nextMode: RangeMode): void => {
    setColRangeModes((prev) => {
      const next: Record<string, RangeMode> = { ...prev };
      for (const p of panelViews) {
        if (!(p.key in next)) next[p.key] = rangeMode;
      }
      next[key] = nextMode;
      return next;
    });
    setRangeMode(nextMode);
  };
  const onCrossOf = (groupKey: string) => (v: number | null): void => {
    if (synced) setCrossIdx((cur) => (cur === v ? cur : v));
    else setBrandCross((prev) => (prev[groupKey] === v ? prev : { ...prev, [groupKey]: v }));
  };
  const toggleHidden = (key: string): void => {
    setHiddenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const allWindowSeries = useMemo(() => panelViews.flatMap((p) => p.all), [panelViews]);
  const colLegendSections = useMemo<LegendSection[]>(() => {
    const visibleCount = visPanels.length;
    return orderedPanels.map((p) => {
      const hidden = hiddenCols.includes(p.key);
      return {
        key: p.key,
        title: p.label,
        brand: p.brand,
        items: p.all,
        chartHidden: hidden,
        chartHideDisabled: !hidden && visibleCount <= 1,
      };
    });
  }, [orderedPanels, visPanels.length, hiddenCols]);
  // ---- 价差基准（第六轮 E1/E2）：
  //      工具行的全局「价差基准」下拉删除（Eason：工具行的记忆不应该存在，没有在这里
  //      存在的必要和作用）；每列（= 明细页签）自己的基准记在 columns.baselineByGroup，
  //      没有记录的列默认 = 该列可见系列里的第一个产品（不再是「无」）；记录为 null
  //      （用户显式选过「无（只看价格）」）才真的无基准；系列不在该列 = 当 null ----
  const baselineByGroup = columns.baselineByGroup ?? EMPTY_BASELINE_BY_GROUP;
  const baselineKeyOfPanel = useCallback((p: { key: string; vis: Series[] }): string | null => {
    if (Object.prototype.hasOwnProperty.call(baselineByGroup, p.key)) {
      const k = baselineByGroup[p.key];
      return k && p.vis.some((x) => seriesKeyMatches(x.key, k)) ? k : null;
    }
    return defaultBaselineKeyOf(p.vis);
  }, [baselineByGroup]);

  // ---- 图下「品牌价格明细」取数：每品牌一组、按共享窗口切片（宽表列头 = 共享窗口桶）；
  //      隐藏列整列退出（不渲染图也不出页签，恢复经「显示全部」）----
  const sharedSlice = useMemo(
    () =>
      visPanels.map((p) => {
        const pd = panelData.find((x) => x.key === p.key);
        return { key: p.key, label: p.label, brand: p.brand, vis: sliceVis(pd?.series ?? [], win.s, win.e) };
      }),
    [visPanels, panelData, win.s, win.e],
  );
  const tableGroups: TableGroup[] = useMemo(() => {
    if (!placement && (!synced || !rangeSynced)) {
      return visPanels.map((p) => {
        const [ps, pe] = synced ? [win.s, win.e] : p.win;
        const panelBuckets: DetailBucket[] = buckets.slice(ps, pe + 1).map((b) => ({
          id: b.id,
          xLabel: b.xLabel,
          anchorDate: bucketAnchorDate(state.granularity, b.id) ?? '',
        }));
        const colBrush = rangeSynced ? brushRange : brandBrushes[p.key];
        const colHighlightIds =
          colBrush && Math.max(ps, colBrush[0]) <= Math.min(pe, colBrush[1])
            ? buckets.slice(Math.max(ps, colBrush[0]), Math.min(pe, colBrush[1]) + 1).map((b) => b.id)
            : [];
        const base = baselineKeyOfPanel({ key: p.key, vis: p.vis });
        const srcSeries = synced ? (sharedSlice.find((x) => x.key === p.key)?.vis ?? p.all) : p.all;
        const series = base
          ? [...srcSeries].sort((a, b) => (seriesKeyMatches(a.key, base) ? -1 : seriesKeyMatches(b.key, base) ? 1 : 0))
          : srcSeries;
        return {
          id: `columns-${p.key}`,
          mainKey: base,
          series,
          label: p.label,
          buckets: panelBuckets,
          highlightBucketIds: colHighlightIds,
        };
      });
    }
    return sharedSlice.map((p) => {
      const visibleInSlice = p.vis.filter((s) => !hiddenKeys.has(s.key));
      const base = baselineKeyOfPanel({ key: p.key, vis: visibleInSlice });
      const series = base
        ? [...p.vis].sort((a, b) => (seriesKeyMatches(a.key, base) ? -1 : seriesKeyMatches(b.key, base) ? 1 : 0))
        : p.vis;
      return { id: `columns-${p.key}`, mainKey: base, series, label: p.label };
    });
  }, [placement, synced, rangeSynced, brushRange, win.s, win.e, visPanels, buckets, state.granularity, brandBrushes, sharedSlice, hiddenKeys, baselineKeyOfPanel]);
  const tableBuckets = useMemo<DetailBucket[]>(
    () =>
      buckets.slice(win.s, win.e + 1).map((b) => ({
        id: b.id,
        xLabel: b.xLabel,
        anchorDate: bucketAnchorDate(state.granularity, b.id) ?? '',
      })),
    [buckets, win.s, win.e, state.granularity],
  );
  const highlightBucketIds = useMemo(() => {
    if (placement) return endBucket ? [endBucket] : undefined;
    const activeRange = rangeSynced
      ? brushRange
      : (lastBrushCol ? brandBrushes[lastBrushCol] : null) ??
        Object.values(brandBrushes).find((r) => r != null) ??
        null;
    return activeRange ? buckets.slice(activeRange[0], activeRange[1] + 1).map((b) => b.id) : undefined;
  }, [placement, endBucket, rangeSynced, brushRange, lastBrushCol, brandBrushes, buckets]);
  const onSeriesWindowRef = useRef(props.onSeriesWindow);
  onSeriesWindowRef.current = props.onSeriesWindow;
  useEffect(() => {
    onSeriesWindowRef.current?.(tableGroups, tableBuckets, highlightBucketIds);
  }, [tableGroups, tableBuckets, highlightBucketIds]);

  // ---- 渲染 ----
  const rows: typeof visPanels[] = visPanels.length ? [visPanels] : [];
  // ---- 列顶固定悬停带（第六轮 E6 门控）：只在可见列 ≥ 2 时使用；只剩 1 列 = 图内
  //      跟随鼠标浮卡（与合并图 / 分图一致）。带高随产品名折行后的实际行数变化：
  //      2026-12-04（Eason「卡片高度要自适应，可以再小一点」）行数改由每张图按自己
  //      真实卡宽精算（chartModel.tipBandPlanOf）并经 onTipBandRows 回传——此前布局层
  //      不知道卡片内边距，按「名称列 = 列宽 − 300」估折行，估窄了，四行内容按六行留白。
  //      这里取各列最大值，轴列 / gridTop 同步下移（上报在 layout effect 里，首帧即对齐） ----
  const bandOn = !placement && visPanels.length >= 2;
  const gridRef = useRef<HTMLDivElement | null>(null); // 滚动容器（底部横向滑动块观察它）
  // 轨道 ref + 滚动容器 ref 合一：必须用稳定 identity 的 ref 回调（useCallback）——内联箭头每次
  // 渲染换新 identity，React 逐渲染 detach/attach，会反复触发 useSlotNavigation 的 setTrackNode →
  // scrollTo → setOffset 重渲染循环（真机死循环根因）。（2026-12-04 审计 B-13：原先这里还挂一个
  // 只在挂载时跑一次的轨道宽度测量，空选品挂载后再选品它不会重跑——带高已改由各图按自身卡宽精算，
  // 测量随之删除）
  const trackAndGridRef = useCallback(
    (el: HTMLDivElement | null) => {
      gridRef.current = el;
      setColTrackEl(el);
      columnsNavigation.setTrackRef(el);
    },
    [columnsNavigation.setTrackRef],
  );
  const [bandRowsBy, setBandRowsBy] = useState<Record<string, number>>({});
  const tipBandCbRef = useRef<Record<string, (r: number) => void>>({});
  const getTipBandCb = useCallback((key: string) => {
    if (!tipBandCbRef.current[key]) {
      tipBandCbRef.current[key] = (r: number) => setBandRowsBy((m) => (m[key] === r ? m : { ...m, [key]: r }));
    }
    return tipBandCbRef.current[key];
  }, []);
  const [colGeomByKey, setColGeomByKey] = useState<Record<string, StripGeom | null>>({});
  const colGeomCbRef = useRef<Record<string, (g: StripGeom | null) => void>>({});
  const getColGeomCb = useCallback((key: string) => {
    if (!colGeomCbRef.current[key]) {
      colGeomCbRef.current[key] = (g: StripGeom | null) =>
        setColGeomByKey((m) => {
          const prev = m[key] ?? null;
          if (
            (prev == null && g == null)
            || (prev != null && g != null && prev.plotWidth === g.plotWidth && prev.n === g.n)
          ) {
            return m;
          }
          return { ...m, [key]: g };
        });
    }
    return colGeomCbRef.current[key];
  }, []);
  const colXTickStepByN = useMemo(() => {
    const maxStep = new Map<number, number>();
    for (const p of visPanels) {
      const g = colGeomByKey[p.key];
      if (!g || g.n <= 0 || g.plotWidth <= 0) continue;
      maxStep.set(g.n, Math.max(maxStep.get(g.n) ?? 0, evenAxisTickStep(g.n, g.plotWidth)));
    }
    return maxStep;
  }, [visPanels, colGeomByKey]);
  const visColKeys = useMemo(() => visPanels.map((p) => p.key), [visPanels]);
  const colDrag = useCardDragReorder({
    keys: visColKeys,
    onReorder: moveColTo,
    onRestoreOrder: setColOrder,
    scrollerRef: gridRef,
    disabled: visPanels.length <= 1,
  });
  cardDragRef.current = colDrag.captureRects;
  // 2026-12-10 Eason：品牌图与产品组数值卡片统一放图下方（tipBand='bottom'），图顶部不再预留卡片带，
  // 共享 Y 轴列顶边直接与 panelGridTop 对齐，彻底消除上部大片空白。
  const axisGridTop = panelGridTop;

  const trackMode = readTrackLayoutMode();
  const primarySyncKey = visibleSlotPanels[0]?.key ?? visPanels[0]?.key ?? null;
  const p4UnifiedTrack = !placement && trackMode === 'p4' && synced && visPanels.length > 1;
  const showYAlignToggle = !placement && yAxisVisible && visPanels.length > 1 && axisW > 0;

  /** 共享 Y 轴列（2026-12-12 Eason：轴顶仅留纯币种单位，去掉冗余「价格」二字；
   *  Y 轴拉齐按钮挂在外层固定锚点上按与不按零位移；摆位图恒定拉齐且不出切换按钮） */
  const axisColumn = (scale: YScale, opts: { noTrack?: boolean } = {}) => {
    const withAlignToggle = !placement && !opts.noTrack && visPanels.length > 1;
    const headerMinW = axisW > 0 ? priceHeaderMinWidth(state.currency, withAlignToggle) : 0;
    const colW = Math.max(axisW, headerMinW);
    return (
      <div
        data-testid="columns-shared-y-axis"
        style={{
          flex: `0 0 ${colW}px`,
          paddingTop: SCROLL_PAD_TOP + PANEL_HEAD_H + 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-end',
          flexShrink: 0,
          overflow: 'visible',
        }}
      >
        <SplitAxisColumn
          yScale={scale}
          currency={state.currency}
          industry={state.industry}
          gridLeft={axisW}
          panelGridTop={axisGridTop}
          showYTicks={showYTicks}
          showTiers={showTiers}
          showPriceHeader
          tickTexts={tickTexts}
          tierValues={tierValues}
        />
      </div>
    );
  };

  /** 共享 Y 轴当前模型（全部品牌图同一份）：设置弹层「Y 轴范围」的自动值与刻度缩写来源 */
  const sharedScale = visPanels[0] ? scales[visPanels[0].key] : null;

  return (
    <div data-testid="columns-view" className="lpl-fade-in" style={{ position: 'relative' }}>
      {/* 工具行（2026-12-11/12 方案 1 拍板）：左 = 4 视图平铺分段器（按组对比｜按品牌｜价格摆位｜合并单图）+ 摆位双币开关；
          右 = 翻页 → 图例 → 唯一「⚙ 设置」 */}
      <ChartToolRow
        display={<DisplayBasisSwitch testId="chart-display-basis" />}
        form={
          placement ? (
            <ConfigProvider theme={filterBarTheme}>
              <button
                type="button"
                data-testid="placement-dual-currency-toggle"
                aria-label="美金 / 本币双币显示"
                aria-pressed={placementDualOn}
                disabled={localCcyIsUsd}
                title={
                  localCcyIsUsd
                    ? '当前国家本币即为 USD，无需双币并列'
                    : '摆位卡片同时显示美金与本币（xx / xx）'
                }
                className={localCcyIsUsd ? undefined : 'lpl-only-main'}
                onClick={() => {
                  if (localCcyIsUsd) return;
                  actions.setColumns({ dualCurrency: !placementDualPref });
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  height: 24,
                  padding: '0 10px',
                  borderRadius: radius.control,
                  border: `1px solid ${localCcyIsUsd ? color.hairline : placementDualOn ? selectAccent : color.hairline}`,
                  background: localCcyIsUsd ? color.canvasSoft : placementDualOn ? selectSoft : color.canvas,
                  color: localCcyIsUsd ? color.mute : placementDualOn ? selectSoftInk : color.body,
                  font: 'inherit',
                  fontSize: fontSize.caption,
                  fontWeight: 600,
                  lineHeight: '13px',
                  cursor: localCcyIsUsd ? 'not-allowed' : 'pointer',
                  opacity: localCcyIsUsd ? 0.55 : undefined,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  transition: 'border-color 160ms ease, background-color 160ms ease, color 160ms ease, box-shadow 160ms ease',
                }}
              >
                美金 / 本币
              </button>
            </ConfigProvider>
          ) : undefined
        }
        pager={<SlotNavButtons navigation={columnsNavigation} />}
        legend={(allWindowSeries.length > 0 || hiddenCols.length > 0) ? (
          <LegendTools
            series={allWindowSeries}
            sections={colLegendSections}
            sectionKind="brand"
            hiddenKeys={hiddenKeys}
            onSetHidden={setHiddenKeys}
            onToggleChartHidden={orderedPanels.length > 1 ? toggleColHidden : undefined}
            onIsolateChart={orderedPanels.length > 1 ? isolateCol : undefined}
            onShowAllCharts={orderedPanels.length > 1 ? showAllCols : undefined}
            onUnhideCharts={orderedPanels.length > 1 ? (keys) => setHiddenCols((prev) => prev.filter((k) => !keys.includes(k))) : undefined}
            onHover={setHoverKey}
          />
        ) : undefined}
        more={
          <ChartToolbar
            mode="unified"
            compactLeft
            currency={state.currency}
            sliderScale={sliderScale}
            onSliderScale={setSliderScale}
            showYTicks={showYTicks}
            onShowYTicks={setShowYTicks}
            showTiers={showTiers}
            onShowTiers={setShowTiers}
            tiersDefault={false}
            featureVisibility={{ scale: !placement, lineShape: !placement }}
            yLimit={colYLimitLive}
            onYLimit={commitYLimit}
            yRangeScale={placement ? null : sharedScale}
            priceTypes={state.priceTypes}
            onPriceTypeToggle={setPriceType}
            {...(placement
              ? {}
              : {
                  lineShape,
                  onLineShape: setLineShapePref,
                  carryGapOn: state.granularity === 'week' && state.priceTypes.discounted && carryGapOn,
                  onCarryGapOn: setCarryGapOn,
                  carryGapAvailable: state.granularity === 'week' && state.priceTypes.discounted,
                  carryGapDisabledReason: !state.priceTypes.discounted
                    ? '仅在显示折后价时支持缺周沿用（RRP 参照线不沿用）'
                    : '仅周粒度支持缺周沿用',
                  promoBandsOn,
                  onPromoBandsOn: setPromoBandsOn,
                  offersOn,
                  onOffersOn: setOffersOn,
                  offersAvailable: state.granularity === 'week',
                  changeThreshold,
                  onChangeThreshold: setChangeThreshold,
                  tipMode,
                  onTipMode: setTipMode,
                  labelMode,
                  onLabelMode: setLabelMode,
                })}
          />
        }
      />
      {!placement && props.fixMode && <FixModeBar onExit={() => props.onExitFixMode?.()} />}

      {groups.length === 0 ? (
        <div role="status" data-testid="columns-empty" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 220, border: `1px dashed ${color.hairlineStrong}`, borderRadius: radius.card, background: color.canvas, color: color.mute, fontSize: 13, textAlign: 'center', padding: space.lg }}>
          <div style={{ fontWeight: 600, color: color.body }}>分列视图尚未选择产品</div>
          <div>点击筛选条「{INDUSTRY_LABELS[state.industry] ?? ''}」入口选择产品（按产品或按档位）；可选多个品牌，每个品牌一张图。</div>
        </div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'stretch', gap: space.xs }}>
          {/* price-trend-split-body = 卡片滚动区 + 底部滑动块的共同父级：滑动块「鼠标在分列区域内」
              （加重档）的判定范围（index.css .price-trend-split-body:hover），与产品组同一套 */}
          <div className="lpl-card-scroll price-trend-split-body" style={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', gap: space.md }}>
            {rows.map((row, ri) => (
              <div key={`row-${ri}`} style={{ position: 'relative', display: 'flex', alignItems: 'flex-start', gap: space.md }}>
                {showYAlignToggle && ri === 0 && scales[row[0].key] != null && (
                  <div
                    data-testid="y-align-anchor"
                    style={{
                      position: 'absolute',
                      left: Y_ALIGN_ANCHOR_LEFT,
                      top: Y_ALIGN_ANCHOR_TOP,
                      zIndex: 11,
                    }}
                  >
                    <YAlignPill aligned={colYAlign} onToggle={() => setYAlign((v) => !v)} />
                  </div>
                )}
                {(placementScale
                  ? axisW > 0 && axisColumn(placementScale, { noTrack: true })
                  : colYAlign && yAxisVisible && axisW > 0 && scales[row[0].key] && axisColumn(scales[row[0].key]))}
                <div
                  ref={trackAndGridRef}
                  onScroll={onColumnsTrackScroll}
                  className="price-trend-split-scroll"
                  style={{
                    flex: '1 1 0', minWidth: 0, display: 'grid', gap: space.md,
                    alignItems: 'start',
                    gridAutoFlow: 'column',
                    gridAutoRows: 'max-content',
                    gridAutoColumns: `calc((100% - ${(cols - 1) * Number(space.md)}px) / ${cols})`,
                    gridTemplateColumns: 'none',
                    overflowX: 'auto',
                    overflowY: 'hidden',
                    boxSizing: 'border-box',
                    height: colTrackHeight,
                    paddingTop: SCROLL_PAD_TOP,
                    scrollSnapType: 'x mandatory',
                    overscrollBehaviorX: 'contain',
                  }}
                >
                  {row.map((p) => {
                    const scale = scales[p.key];
                    const colNameZoneW = colNameZoneWMap[p.key] ?? nameZoneW;
                    const colTickTexts = scale ? axisTickTextsOf(scale) : [];
                    const colGridLeft = estGridLeft(state.currency, showYTicks, showTiers, colTickTexts, colNameZoneW);
                    const pw = p.win;
                    const panelBrush = rangeSynced ? brushRange : (brandBrushes[p.key] ?? null);
                    const ownBrush = brushInWindow(panelBrush, pw[0], pw[1]);
                    const hoverHere = hoverKey != null && p.all.some((x) => x.key === hoverKey) ? hoverKey : null;
                    const isDraggingCol = colDrag.isDraggingCard(p.key);
                    const colHandleProps = colDrag.dragHandleProps(p.key);
                    return (
                      <div
                        key={p.key}
                        ref={colDrag.setCardRef(p.key)}
                        role="figure"
                        aria-label={placementModel
                          ? placementAriaOf(
                            p.label,
                            endBucket ? placementBucketLabel(state.granularity, endBucket) : '—',
                            placementModel.panels.find((x) => x.key === p.key) ?? { key: p.key, items: [], missing: [] },
                            hiddenKeys,
                            placementDualOn,
                          )
                          : `${p.label} 价格走势`}
                        data-testid="columns-card"
                        data-column-key={p.key}
                        style={{
                          position: 'relative',
                          minWidth: 0,
                          display: 'flex',
                          flexDirection: 'column',
                          border: `1px solid ${isDraggingCol ? color.link : color.hairline}`,
                          borderRadius: radius.card,
                          padding: '0 8px',
                          background: color.canvas,
                          boxSizing: 'border-box',
                        }}
                      >
                        {/* 2026-12-11 Eason：品牌名统一压在左上角圆角缺角边缘（13px 加粗，与产品组分图同款） */}
                        <span
                          data-testid="column-notch-title"
                          title={p.label}
                          onPointerDown={colHandleProps.onPointerDown}
                          style={{
                            position: 'absolute',
                            top: -1,
                            left: 10,
                            transform: 'translateY(-50%)',
                            zIndex: 10,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '0 6px',
                            background: color.canvas,
                            maxWidth: 'calc(100% - 28px)',
                            lineHeight: '18px',
                            ...colHandleProps.style,
                          }}
                        >
                          {p.brand ? <BrandDot brand={p.brand} /> : null}
                          <span style={{ fontSize: 13, fontWeight: 600, color: color.ink, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.label}</span>
                          <span className="tnum" style={{ fontSize: 11, color: color.mute, whiteSpace: 'nowrap', flexShrink: 0 }}>
                            {p.series.length} 款
                          </span>
                        </span>
                        <div
                          onPointerDown={colHandleProps.onPointerDown}
                          style={{
                            height: PANEL_HEAD_H,
                            boxSizing: 'border-box',
                            padding: '8px 4px 0',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'flex-end',
                            gap: 4,
                            minWidth: 0,
                            ...colHandleProps.style,
                          }}
                        >
                          {/* 列级显隐 + 「‹ ›」换位 + 拖拽把手居右，错开左上角缺角标题下缘 */}
                          <PanelToolBtn
                            testid={`column-hide-${p.key}`}
                            label="隐藏该列"
                            onClick={() => toggleColHidden(p.key)}
                            disabled={visPanels.length <= 1}
                          >
                            <EyeInvisibleOutlined style={{ fontSize: 10 }} />
                          </PanelToolBtn>
                          <PanelToolBtn
                            testid={`column-move-prev-${p.key}`}
                            label="向左换位"
                            onClick={() => moveColDir(p.key, -1)}
                            disabled={visPanels[0]?.key === p.key}
                          >
                            <LeftOutlined style={{ fontSize: 9 }} />
                          </PanelToolBtn>
                          <PanelToolBtn
                            testid={`column-move-next-${p.key}`}
                            label="向右换位"
                            onClick={() => moveColDir(p.key, 1)}
                            disabled={visPanels[visPanels.length - 1]?.key === p.key}
                          >
                            <RightOutlined style={{ fontSize: 9 }} />
                          </PanelToolBtn>
                          {visPanels.length > 1 && (
                            <HolderOutlined style={{ fontSize: 10, color: color.mute, flexShrink: 0 }} />
                          )}
                        </div>
                        {placementModel ? (() => {
                          const pm = placementModel.panels.find((x) => x.key === p.key) ?? { key: p.key, items: [], missing: [] };
                          return (
                            <PlacementPanel
                              label={p.label}
                              panel={pm}
                              plotHeight={placementModel.plotHeight}
                              plotTop={panelGridTop}
                              endBucket={endBucket}
                              granularity={state.granularity}
                              currency={state.currency}
                              priceTypes={state.priceTypes}
                              hiddenKeys={hiddenKeys}
                              hoverKey={hoverHere}
                              onNeedHeight={onPlacementNeed}
                              failed={p.failed}
                              domain={placementModel.domain}
                              industry={state.industry}
                              showTiers={showTiers}
                              showRrpDumbbell={includeRrpDumbbell}
                              compact={cols >= 4}
                              dualCurrency={placementDualOn}
                            />
                          );
                        })() : (<>
                        <Chart
                          hidePillBrand={hidePillBrand}
                          // 2026-12-10 Eason：品牌图与产品组数值卡片统一固定放图下方（紧跟时间轨之下），
                          // 图顶紧凑、各列折线与时间轨天然对齐；区间态原地切区间极差/涨跌且冻结图内悬停。
                          tipBand="bottom"
                          timeTrackSlot={
                            p4UnifiedTrack ? undefined : (
                              <div style={{ display: 'flex', alignItems: 'center', margin: `2px ${GRID.right}px 6px 0` }}>
                                <div
                                  style={{
                                    minWidth: colYAlign ? colNameZoneW : colGridLeft,
                                    flexShrink: 0,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'flex-start',
                                    paddingRight: 8,
                                    boxSizing: 'border-box',
                                  }}
                                >
                                  {visPanels.length > 1 && (
                                    p.key === primarySyncKey ? (
                                      <TimeSyncPill
                                        synced={synced}
                                        variant={trackMode === 'p4' ? 'p4-split' : 'p1'}
                                        onClick={toggleTimeSync}
                                      />
                                    ) : (
                                      <TimeSyncMini synced={synced} onClick={toggleTimeSync} />
                                    )
                                  )}
                                </div>
                                <div style={{ flex: '1 1 0', minWidth: 0 }}>
                                  <SplitTimeTrack
                                    ids={bucketIds}
                                    lo={fullBounds[0]}
                                    hi={fullBounds[1]}
                                    s={pw[0]}
                                    e={pw[1]}
                                    granularity={state.granularity}
                                    onChange={synced ? onFilterRangeChange : onGroupWindowChange(p.key)}
                                    onAdjusting={setAdjusting}
                                    labels={synced ? TRACK_LABELS.filter : TRACK_LABELS.panel}
                                  />
                                </div>
                              </div>
                            )
                          }
                          series={p.vis}
                          hiddenKeys={hiddenKeys}
                          nameSeries={p.all}
                          onToggleHidden={toggleHidden}
                          brush={ownBrush}
                          onBrushChange={(r) => {
                            const abs: [number, number] | null = r ? [r[0] + pw[0], r[1] + pw[0]] : null;
                            if (rangeSynced) {
                              setBrushRange(abs);
                            } else {
                              setBrandBrushes((prev) => ({ ...prev, [p.key]: abs }));
                              if (abs) setLastBrushCol(p.key);
                              else if (lastBrushCol === p.key) {
                                setLastBrushCol(Object.keys(brandBrushes).find((k) => k !== p.key && brandBrushes[k] != null) ?? null);
                              }
                            }
                          }}
                          rangeMode={colRangeModes[p.key] ?? rangeMode}
                          onRangeMode={(m) => setColRangeMode(p.key, m)}
                          rangeRuler={false}
                          granularity={state.granularity}
                          currency={state.currency}
                          priceTypes={state.priceTypes}
                          tipMode={tipMode}
                          gridLeft={colYAlign ? colNameZoneW : colGridLeft}
                          gridTop={panelGridTop}
                          chrome={false}
                          axisChrome={colYAlign ? false : undefined}
                          axisTickTexts={colYAlign ? undefined : colTickTexts}
                          showYTicks={showYTicks}
                          showTiers={showTiers}
                          enableOffer={state.granularity === 'week' && offersOn}
                          windowKey={`${pw[0]}:${pw[1]}:${p.key}`}
                          yScale={scale}
                          nameZoneWidth={colNameZoneW}
                          paneLabels={!colYAlign}
                          paneLabelLayout="head"
                          paneLabelPriceTop={!colYAlign && showYAlignToggle ? Y_ALIGN_PRICE_HEADER_TOP : undefined}
                          rangeSyncAction={visPanels.length > 1 && synced ? <RangeDetachPill rangeSynced={rangeSynced} onToggle={toggleRangeSynced} /> : undefined}
                          legendHoverKey={hoverHere}
                          lineShape={lineShape}
                          solidMissingBridge
                          carrySingleGap={state.granularity === 'week' && state.priceTypes.discounted && carryGapOn}
                          labelMode={labelMode}
                          changeThreshold={changeThreshold} // 价格变化提醒（⋮ 菜单，与产品组同一份会话态）
                          promoBandsOn={promoBandsOn}
                          promoBands={promoBandsOf(p)}
                          showXLabels
                          onGeom={getColGeomCb(p.key)}
                          xTickStep={colXTickStepByN.get(pw[1] - pw[0] + 1)}
                          crosshairIdx={synced ? crossIdx : brandCross[p.key] ?? null}
                          fixMode={!placement && props.fixMode}
                          onFixPointClick={(seriesKey, bucketId) => {
                            const srs = p.all.find((x) => x.key === seriesKey) ?? null;
                            const activePlatform = state.platform?.platforms?.[0] ?? srs?.platform?.platforms?.[0] ?? null;
                            window.location.href = fixHrefOf(
                              { seriesKey, skuId: srs?.skuIds[0] ?? null, brand: srs?.brand ?? null, platform: activePlatform, bucketId },
                              state.countryCode,
                              state.granularity,
                            );
                          }}
                          onExitFixMode={props.onExitFixMode}
                          onCrosshairMove={onCrossOf(p.key)}
                          crosshairY={colYAlign && synced ? crossY : null}
                          onCrosshairYMove={colYAlign && synced ? setCrossY : undefined}
                          emptyHint={
                            p.failed
                              ? LOAD_ERROR_HINT
                              : p.all.length > 0 && p.vis.length === 0
                                ? '该列已选产品均已隐藏，点击顶部图例恢复'
                                : '该组已选产品在所选时间范围内无数据'
                          }
                        />
                        </>)}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
            {/* P4 联动态（?tm=p4）：下方合一全宽共享时间轨，点击左端按钮拆回各品牌卡各自时间轨 */}
            {p4UnifiedTrack && buckets.length > 0 && (
              <div style={{ paddingLeft: colYAlign && yAxisVisible && axisW > 0 ? Math.max(axisW, priceHeaderMinWidth(state.currency, visPanels.length > 1)) + Number(space.md) : 0 }}>
                <UnifiedTimeTrackBar
                  ids={bucketIds}
                  lo={fullBounds[0]}
                  hi={fullBounds[1]}
                  s={win.s}
                  e={win.e}
                  granularity={state.granularity}
                  onChange={onFilterRangeChange}
                  onAdjusting={setAdjusting}
                  onSplit={toggleTimeSync}
                />
              </div>
            )}
            {/* 横向滑动块（2026-12-03 Eason：滑动条的调整在所有显示模式下都生效）——与产品组同一条；
                容器原生滚动条已隐藏（index.css .price-trend-split-scroll） */}
            <SplitScrollBar trackRef={gridRef} />
          </div>
        </div>
      )}
    </div>
  );
}
