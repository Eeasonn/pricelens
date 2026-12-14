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
import { Button, ConfigProvider, Segmented } from 'antd';
import { EyeInvisibleOutlined, HolderOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import { useChartContent } from '../../state/chartContent';
import { useOptionalSlotUi } from '../../components/ProductPicker/slotUi';
import { antdEscLayerOpen, hasOpenEscLayers } from '../../components/ProductPicker/pickerBits';
import { filterBarTheme } from '../../components/FilterBar';
import { selKey } from '../../state/mainSelection';
import { buildSeries } from '../../dataModel/aggregate';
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
import PlacementPanel, { placementAriaOf, type PlacementLockTarget } from './PlacementPanel';
import { consumeUrlViewFlagOverrides, dismissLegendToast, flyToLegend, readUrlViewFlagDefault } from './flyToLegend';
// 取数口径 = 顶部全局平台筛选器（与价格页同口径；2026-11-27 演进版退场后是唯一口径）
import { platformLevelForChannel } from '../../state/urlSync';
import usePageViewState, { isStringPair } from '../../state/usePageViewState';
import { dimPromo } from '../../data';
import type { Granularity, Series, SeriesQuery, SkuGroupQuery } from '../../dataModel/types';
import type { PlacementMode } from '../../state/filtersTypes';
import { brandColorOf, color, fontSize, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { getLocalCurrency } from '../../state/fx';
import Chart from './Chart';
import ChartToolbar from './ChartToolbar';
import ChartToolRow from './ChartToolRow';
import DrillModal, { type DrillInfo } from './DrillModal';
import PlatformCompareView from './PlatformCompareView';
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
  YAlignPill,
  Y_ALIGN_PRICE_HEADER_TOP,
} from './SyncControls';
import { brushInWindow, type RangeMode } from './rangeRuler';
import {
  GRID,
  PANE_HEAD_H,
  axisTickTextsOf,
  bucketAnchorDate,
  bucketSpans,
  collectVisibleValues,
  computeYAxis,
  convertWindowIds,
  dataBucketRange,
  enumerateBuckets,
  estGridLeft,
  evenAxisTickStep,
  MIN_WINDOW,
  normalizeWindow,
  padYScaleToHeight,
  perUsdOf,
  readInitialUrlBrushSeed,
  resolveNextYLimit,
  seriesDataBoundsOf,
  seriesSpanRange,
  sliceSeriesWindow,
  splitAxisWidth,
  syncBrushUrlParams,
  tailDefaultRange,
  tailWindowIds,
  NARROW_DEFAULT_BUCKETS,
  type Bucket,
  type StripGeom,
  type YScale,
} from './helpers';
import { createCrosshairYBus } from './crosshairYBus';
import {
  buildPromoBands,
  collectTierValues,
  nameZonePlan,
  normalizeLineShape,
  scaleToDisplay,
  seriesPillMetaOf,
  type LineShapeChoice,
  type PromoBand,
} from './chartModel';
import { writeUrlPatch } from '../../state/urlPatch';
import { seriesKeyMatches, seriesKeyOf, type DetailBucket } from './tableModel';
import type { PlacementBackfillEntry, TableGroup } from './TrendTables';
import { useNarrowViewport } from '../../state/useNarrowViewport';
import { useConfigVersion } from '../../state/benchmark';
import BrandDot from '../../components/BrandMark';
import { useSlotNavigation } from '../../components/ProductPicker/useSlotNavigation';
import SlotNavButtons from '../../components/ProductPicker/SlotNavButtons';
import DisplayBasisSwitch from '../../components/ProductPicker/DisplayBasisSwitch';
import { useCardDragReorder } from './useCardDragReorder';
import { FixModeBar, fixHrefOf, navigateToFixHref } from './fixMode';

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

const EMPTY_COL_PANEL_LIMITS: Record<string, ColumnsYLimit> = {};

export default function ColumnsView(props: {
  /** 品牌列组（columnsOf 产出）；组件只管摆放与交互 */
  groups: ColumnGroup[];
  /** 图下「分列价格明细」取数口（与 PriceTrend.onSeriesWindow 同契约，Dashboard 渲染） */
  onSeriesWindow?: (groups: TableGroup[], buckets: DetailBucket[], highlightBucketIds?: string[]) => void;
  /** 纠错模式（由看板右侧悬浮球统一控制；摆位视图无价格点时不生效） */
  fixMode?: boolean;
  onExitFixMode?: () => void;
  /** 从 ⚙ 设置「多平台对比 →」切入多平台对比子视图（可选覆盖） */
  onOpenPlatformCompare?: () => void;
}) {
  const { state, actions } = useFilters();
  const { priceSubview, setPriceSubview } = useChartContent();
  const slotUi = useOptionalSlotUi();
  const configVersion = useConfigVersion();
  const narrowViewport = useNarrowViewport();
  const columns = state.columns;
  // 摆位图（2026-12-01）：单时点摆位；摆位时没有时间轨（轴同步不出现）
  const placement = effectiveColumnsLayout(columns) === 'placement';
  const compareTab = priceSubview === 'platforms';
  const hasPlatformSubviewRoute = props.onOpenPlatformCompare != null || setPriceSubview.length > 0;
  const colCompareEnteredRef = useRef(false);
  useEffect(() => {
    if (!compareTab && colCompareEnteredRef.current) {
      writeUrlPatch({ pcp: null, pcs: null, pch: null });
    }
    colCompareEnteredRef.current = compareTab;
  }, [compareTab]);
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
  const [carryGapOn, setCarryGapOn] = usePageViewState<boolean>('dashboard.carryGap', () => readUrlViewFlagDefault('cf'));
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
  const [colPanelLimits, setColPanelLimits] = usePageViewState<Record<string, ColumnsYLimit>>('columns.yLimitByPanel', () => EMPTY_COL_PANEL_LIMITS);
  const [activeColKey, setActiveColKey] = useState<string | null>(null);
  const [gearOpen, setGearOpen] = useState(false);
  const [tipMode, setTipMode] = usePageViewState<'discount' | 'wow'>('dashboard.tipMode', () => 'wow');
  // 与产品组视图共用同一份时间同步会话键（dashboard.synced），避免跨视图脑裂
  const [synced, setSynced] = usePageViewState<boolean>('dashboard.synced', () => readUrlViewFlagDefault('ts'));
  const [yAlign, setYAlign] = usePageViewState<boolean>('dashboard.yAlign', () => readUrlViewFlagDefault('ys'));
  useLayoutEffect(() => {
    const seeds = consumeUrlViewFlagOverrides();
    if (!seeds) return;
    if (seeds.cfFalse) setCarryGapOn(false);
    if (seeds.tsFalse) setSynced(false);
    if (seeds.ysFalse) setYAlign(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => dismissLegendToast(), []);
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
  const [hiddenSeriesKeys, setHiddenSeriesKeys] = usePageViewState<string[]>(
    'dashboard.hiddenSeriesKeys',
    () => [],
    (v): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  );
  const hiddenKeys = useMemo(() => new Set(hiddenSeriesKeys), [hiddenSeriesKeys]);
  const setHiddenKeys = useCallback(
    (next: Set<string> | ((prev: Set<string>) => Set<string>)): void => {
      setHiddenSeriesKeys((prevArr) => {
        const prevSet = new Set(prevArr);
        const resolved = typeof next === 'function' ? next(prevSet) : next;
        const nextArr = [...resolved];
        if (nextArr.length === prevArr.length && nextArr.every((k, i) => k === prevArr[i])) {
          return prevArr;
        }
        return nextArr;
      });
    },
    [setHiddenSeriesKeys],
  );
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const [brushRange, setBrushRange] = useState<[number, number] | null>(null);
  const [brandBrushes, setBrandBrushes] = useState<Record<string, [number, number] | null>>({});
  const brandBrushesRef = useRef(brandBrushes);
  brandBrushesRef.current = brandBrushes;
  const [lastBrushCol, setLastBrushCol] = useState<string | null>(null);
  // 2026-12-10 Eason：时间段分析同步与轴同步彻底解耦，各列底部卡片可独立切换区间极差/区间涨跌
  const [rangeSynced, setRangeSynced] = usePageViewState<boolean>('dashboard.rangeSync', () => true);
  useLayoutEffect(() => {
    if (
      synced &&
      !rangeSynced &&
      brushRange == null &&
      Object.values(brandBrushes).every((v) => v == null)
    ) {
      setRangeSynced(true);
    }
  }, [synced, rangeSynced, brushRange, brandBrushes, setRangeSynced]);
  const [rangeMode, setRangeMode] = usePageViewState<RangeMode>('dashboard.rangeMode', () => 'extreme');
  const [colRangeModes, setColRangeModes] = useState<Record<string, RangeMode>>({});
  const [crossIdx, setCrossIdx] = useState<number | null>(null);
  const [brandCross, setBrandCross] = useState<Record<string, number | null>>({});
  const [drill, setDrill] = useState<DrillInfo | null>(null);
  useEffect(() => {
    setDrill(null);
  }, [state.countryCode, state.industry]);
  const crosshairYBusRef = useRef(createCrosshairYBus());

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
  const selectedProductKey = useMemo(
    () => JSON.stringify(sels.map((g) => `${g.modelId}|${g.romram}`).sort()),
    [sels],
  );
  // 共享 Y 轴限位：签名与当前作用域一致才生效，否则按自动。必须按值记忆——每渲染新建对象会让
  // scaleFor 换新 → scales 重算 → effect 回写，等于无限重渲染
  const yLimitSig = useMemo(
    () => JSON.stringify([selectedProductKey, stablePlatform, state.currency, state.countryCode, state.industry]),
    [selectedProductKey, stablePlatform, state.currency, state.countryCode, state.industry],
  );
  // 作用域（币种/国家/产业/平台/产品集）切换时清理签名失配的陈旧 Y 轴限位，防止切回旧币种时复活旧数值
  useLayoutEffect(() => {
    setColYLimitRaw((prev) => {
      if ((prev.min == null && prev.max == null) || prev.sig === yLimitSig) return prev;
      return { min: null, max: null, sig: null };
    });
    setColPanelLimits((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      let changed = false;
      const next: Record<string, ColumnsYLimit> = {};
      for (const k of keys) {
        const entry = prev[k];
        if (entry && entry.sig === `${yLimitSig}#${k}`) {
          next[k] = entry;
        } else {
          changed = true;
        }
      }
      if (!changed) return prev;
      return Object.keys(next).length > 0 ? next : EMPTY_COL_PANEL_LIMITS;
    });
  }, [yLimitSig, setColYLimitRaw, setColPanelLimits]);
  const colYLimitLive = useMemo<YLimitState>(
    () => (colYLimitRaw.sig === yLimitSig && (colYLimitRaw.min != null || colYLimitRaw.max != null) ? { min: colYLimitRaw.min, max: colYLimitRaw.max } : AUTO_Y_LIMIT),
    [colYLimitRaw, yLimitSig],
  );
  const colPanelLimitOf = useCallback(
    (key: string): YLimitState => {
      const e = colPanelLimits[key];
      const sig = `${yLimitSig}#${key}`;
      return e && e.sig === sig && (e.min != null || e.max != null) ? { min: e.min, max: e.max } : AUTO_Y_LIMIT;
    },
    [colPanelLimits, yLimitSig],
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
    brandBrushesRef.current = {};
    setBrandBrushes({});
    setLastBrushCol(null);
    setBrushRange(null);
    if (synced && !rangeSynced) setRangeSynced(true);
    if (prev.gran !== state.granularity) return;
    commitWindowIds(null);
  }, [state.granularity, state.rangeStart, state.rangeEnd]);
  // 桶集合或国家/产业/平台变化 = 下标/选区失义，刷选、独立窗口与悬停清掉（挂载首跑保留 URL br 注入的初始选区）
  const bucketIdsKey = useMemo(() => bucketIds.join(','), [bucketIds]);
  const scopeBrushResetKey = useMemo(
    () => `${bucketIdsKey}|${state.countryCode}|${state.industry}|${JSON.stringify(stablePlatform)}`,
    [bucketIdsKey, state.countryCode, state.industry, stablePlatform],
  );
  const scopeBrushSeenRef = useRef<string | null>(null);
  useEffect(() => {
    if (scopeBrushSeenRef.current === null || scopeBrushSeenRef.current === scopeBrushResetKey) {
      scopeBrushSeenRef.current = scopeBrushResetKey;
      return;
    }
    scopeBrushSeenRef.current = scopeBrushResetKey;
    brandBrushesRef.current = {};
    setBrushRange(null);
    setBrandBrushes({});
    setLastBrushCol(null);
    if (synced && !rangeSynced) setRangeSynced(true);
    setCrossIdx(null);
    setBrandCross({});
    crosshairYBusRef.current.emit(null);
    commitBrandWins({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeBrushResetKey]);

  // 分享 URL 框选区间（br=<startBucket>..<endBucket> & rm=trend）双向同步
  const urlBrushSeedRef = useRef<{ startId: string; endId: string; mode: RangeMode | null } | null | undefined>(
    undefined,
  );
  if (urlBrushSeedRef.current === undefined) {
    urlBrushSeedRef.current = placement ? null : readInitialUrlBrushSeed();
  }
  useLayoutEffect(() => {
    const seed = urlBrushSeedRef.current;
    if (!seed || buckets.length === 0) return;
    urlBrushSeedRef.current = null;
    const i0 = buckets.findIndex((b) => b.id === seed.startId);
    const i1 = buckets.findIndex((b) => b.id === seed.endId);
    if (i0 >= 0 && i1 >= 0) {
      setBrushRange([Math.min(i0, i1), Math.max(i0, i1)]);
    }
    if (seed.mode) {
      setRangeMode(seed.mode);
    }
  }, [buckets, setRangeMode]);
  useEffect(() => {
    if (urlBrushSeedRef.current != null || placement || compareTab) return;
    const activeRange = rangeSynced
      ? brushRange
      : (lastBrushCol ? brandBrushes[lastBrushCol] : null) ??
        Object.values(brandBrushes).find((r) => r != null) ??
        null;
    const activeMode =
      (!rangeSynced && lastBrushCol ? colRangeModes[lastBrushCol] : undefined) ?? rangeMode;
    if (activeRange && buckets[activeRange[0]] && buckets[activeRange[1]]) {
      syncBrushUrlParams(
        `${buckets[activeRange[0]].id}..${buckets[activeRange[1]].id}`,
        activeMode === 'trend' ? 'trend' : null,
      );
    } else {
      syncBrushUrlParams(null, null);
    }
  }, [placement, compareTab, rangeSynced, brushRange, lastBrushCol, brandBrushes, colRangeModes, rangeMode, buckets]);
  // 国家/产业/选品结构真正变化时清理图例隐藏与悬停残留（挂载首跑保留跨视图共享的 hiddenSeriesKeys）
  const selSig = useMemo(
    () => JSON.stringify([state.countryCode, state.industry, sels.map(selKey)]),
    [state.countryCode, state.industry, sels],
  );
  const selSigSeenRef = useRef<string | null>(null);
  useEffect(() => {
    if (selSigSeenRef.current === null || selSigSeenRef.current === selSig) {
      selSigSeenRef.current = selSig;
      return;
    }
    selSigSeenRef.current = selSig;
    setHiddenSeriesKeys([]);
    setHoverKey(null);
  }, [selSig, setHiddenSeriesKeys]);
  // 换主品 / 价格类型 / 币种 → 滑杆倍率复位 ×1（2026-12-04 审计 B-28，与产品组视图同一规则）：两个视图
  // 共用同一份会话态，此前只有产品组视图复位——在品牌视图调到 ×2 后换产品仍是 ×2，切回产品组却变回 ×1。
  // 只在键相对「上次见到的值」变化时复位，挂载首跑不动会话里恢复的倍率
  const yAxisResetKey = useMemo(
    () => JSON.stringify([state.mains, state.priceTypes, state.currency]),
    [state.mains, state.priceTypes, state.currency],
  );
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
  // 2026-12-12 摆位图「补全历史价」：默认关闭，仅显示当前时点有价机型；用户显式开启时回溯此前最近有价周（可选仅补近 N 周）
  const placementHistoryPref = Boolean(columns.historyFallback);
  const placementHistoryOn = placement && placementHistoryPref;
  const placementHistoryWeeks =
    typeof columns.historyFallbackWeeks === 'number'
    && Number.isInteger(columns.historyFallbackWeeks)
    && columns.historyFallbackWeeks >= 1
      ? columns.historyFallbackWeeks
      : null;
  const placementHistoryUnit = state.granularity === 'month' ? '月' : state.granularity === 'quarter' ? '季' : '周';
  // 2026-12-12 摆位排布模式：默认 list（偏紧 C1 列表排布）；exact = A4-2 中置标尺左右对称羽翼
  const placementMode: PlacementMode = columns.placementMode === 'exact' ? 'exact' : 'list';
  const placementExactOn = placement && placementMode === 'exact';
  // H3 单击锁定（零「已锁定」字样）：存 (panelKey, itemId)，y 与文案实时从 placementModel 派生防陈旧
  const [placementLockedId, setPlacementLockedId] = useState<{ panelKey: string; itemId: string } | null>(null);
  const togglePlacementLock = useCallback((target: PlacementLockTarget) => {
    setPlacementLockedId((prev) =>
      prev && prev.panelKey === target.panelKey && prev.itemId === target.itemId
        ? null
        : { panelKey: target.panelKey, itemId: target.itemId },
    );
  }, []);
  useEffect(() => {
    if (!placement) setPlacementLockedId(null);
  }, [placement]);
  useEffect(() => {
    if (!placement || !placementLockedId) return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape' || ev.defaultPrevented) return;
      if (hasOpenEscLayers() || antdEscLayerOpen()) return;
      if (typeof document !== 'undefined') {
        const modalOpen = Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-wrap')).some(
          (el) => getComputedStyle(el).display !== 'none',
        );
        if (
          modalOpen ||
          document.querySelector(
            '[data-testid="header-share-popover"], .ant-popover:not(.ant-popover-hidden), [data-lpl-picker-panel]',
          )
        ) {
          return;
        }
      }
      setPlacementLockedId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [placement, placementLockedId]);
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
    for (const p of panelData) {
      m[p.key] = synced
        ? [win.s, win.e]
        : normalizePanelWindow(brandWins[p.key] ?? null, win.s, win.e, fullBounds[0], fullBounds[1]);
    }
    return m;
  }, [synced, panelData, brandWins, win.s, win.e, fullBounds]);
  const panelViews = useMemo(
    () =>
      panelData.map((p) => {
        const [ps, pe] = effWins[p.key] ?? [win.s, win.e];
        const all = sliceSeriesWindow(p.series, ps, pe);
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
  // 2026-12-12 精确位置（A4-2 中置双轨）每列需容纳左右对称羽翼，最小列宽放宽至 300px（同趋势 3 列分页节奏）。
  const navOpts = useMemo(
    () => (placement
      ? (placementExactOn
        ? { maxCapacity: COLUMNS_GRID, minSlideWidth: 300 }
        : { maxCapacity: PLACEMENT_COLUMNS_GRID, minSlideWidth: 192 })
      : {}),
    [placement, placementExactOn],
  );
  const [colTrackEl, setColTrackEl] = useState<HTMLDivElement | null>(null);
  const columnsNavigation = useSlotNavigation(visPanels.length, undefined, navOpts);
  const cols = placement
    ? Math.min(placementExactOn ? columnsGridOf(visPanels.length) : placementGridOf(visPanels.length), columnsNavigation.capacity)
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
    padBottom: 2,
    onNavScroll: columnsNavigation.onScroll,
  });
  const visibleSlotPanels = useMemo(() => {
    const visSet = new Set(visibleColKeys);
    const slice = visPanels.filter((p) => visSet.has(p.key));
    return slice.length > 0 ? slice : visPanels;
  }, [visPanels, visibleColKeys]);
  const visibleSlotKeySig = useMemo(() => visibleSlotPanels.map((p) => p.key).join(','), [visibleSlotPanels]);
  const placementPruneSig = `${selectedProductKey}|${state.countryCode}|${state.industry}|${endBucket ?? ''}|${state.currency}|${placementDualOn ? 'dual' : 'single'}|${placementHistoryOn ? `hf:${placementHistoryWeeks ?? 'all'}` : 'cur'}|${placementMode}|${hiddenCols.join(',')}|${visibleSlotKeySig}`;
  useEffect(() => {
    setPlacementNeed({});
    setPlacementLockedId(null);
  }, [placementPruneSig]);
  const placementModel = useMemo(() => {
    if (!placement) return null;
    const visKeySet = new Set(visPanels.map((p) => p.key));
    const pageKeySet = new Set(visibleSlotPanels.map((p) => p.key));
    const visGroups = groups.filter((g) => visKeySet.has(g.key));
    const opts = {
      priceTypes: state.priceTypes,
      hidden: hiddenKeys,
      placeMissingAtLastPrice: placementHistoryOn,
      maxBackfillBuckets: placementHistoryWeeks,
      includeRrp: includeRrpDumbbell,
      domainKeys: pageKeySet,
      exactMode: placementExactOn,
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
  }, [placement, groups, visPanels, visibleSlotPanels, allSeries, endBucket, state.currency, state.priceTypes, hiddenKeys, placementNeed, includeRrpDumbbell, placementHistoryOn, placementHistoryWeeks, placementExactOn]);
  /** H3 实时解析的摆位锁定目标：随 plotHeight / 隐藏系列 / 翻页离屏自动更新，永不陈旧 */
  const resolvedPlacementLock = useMemo<PlacementLockTarget | null>(() => {
    if (!placement || !placementLockedId || !placementModel) return null;
    if (!visibleColKeys.includes(placementLockedId.panelKey)) return null;
    const panel = placementModel.panels.find((p) => p.key === placementLockedId.panelKey);
    if (!panel) return null;
    const item = panel.items.find((it) => (it.seriesKey ?? it.selKey) === placementLockedId.itemId);
    if (!item || (item.seriesKey && hiddenKeys.has(item.seriesKey)) || item.y == null) return null;
    return {
      panelKey: panel.key,
      itemId: placementLockedId.itemId,
      y: item.y,
      yLabel: item.yLabel,
      brand: item.brand,
    };
  }, [placement, placementLockedId, placementModel, visibleColKeys, hiddenKeys]);
  useEffect(() => {
    if (placementLockedId && !resolvedPlacementLock) setPlacementLockedId(null);
  }, [placementLockedId, resolvedPlacementLock]);
  /** 摆位图历史回溯件数：开启时为图上实际补齐的旧周机型数，关闭时为可补齐的缺价历史机型数（用于按钮文案与悬停提示） */
  const placementHistoryCount = useMemo(() => {
    if (!placementModel) return 0;
    let n = 0;
    for (const p of placementModel.panels) {
      if (placementHistoryOn) {
        for (const it of p.items) {
          if (it.stale && !(it.seriesKey && hiddenKeys.has(it.seriesKey))) n += 1;
        }
      } else {
        for (const it of p.missing) {
          if (it.lastPriced != null && !(it.seriesKey && hiddenKeys.has(it.seriesKey))) n += 1;
        }
      }
    }
    return n;
  }, [placementModel, placementHistoryOn, hiddenKeys]);
  const placementScale = useMemo(
    () => (placementModel ? placementScaleOf(placementModel.domain, placementModel.plotHeight, perUsdOf(state.currency)) : null),
    [placementModel, state.currency],
  );
  // 列集合变化（换选品）后，隐藏记录与顺序表只保留当前还存在的列键（2026-12-04 审计 B-05）：
  // 此前会话里的旧品牌键仍被计进「显示全部（N 列已隐藏）」；新选品只有那一列时会被旧记录判成
  // 「已隐藏」——靠兜底才显示出来，眼睛按钮因「只剩一列」被禁用
  const panelKeysSig = useMemo(() => JSON.stringify(panelViews.map((p) => p.key)), [panelViews]);
  useEffect(() => {
    const live = new Set(JSON.parse(panelKeysSig) as string[]);
    setHiddenCols((prev) => (prev.every((k) => live.has(k)) ? prev : prev.filter((k) => live.has(k))));
    setColOrder((prev) => (prev.every((k) => live.has(k)) ? prev : prev.filter((k) => live.has(k))));
    setColGeomByKey((prev) => {
      const keys = Object.keys(prev);
      if (keys.every((k) => live.has(k))) return prev;
      const next: Record<string, StripGeom | null> = {};
      for (const k of keys) if (live.has(k)) next[k] = prev[k];
      return next;
    });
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
  const activeCol = useMemo(
    () => visPanels.find((p) => p.key === activeColKey) ?? visPanels[0] ?? null,
    [visPanels, activeColKey],
  );
  const activeColLimit = useMemo(
    () => (!colYAlign && activeCol ? colPanelLimitOf(activeCol.key) : colYLimitLive),
    [colYAlign, activeCol, colPanelLimitOf, colYLimitLive],
  );
  const hasAnyColYLimit = useMemo(() => {
    if (placement) return false;
    if (colYAlign) return colYLimitLive.min != null || colYLimitLive.max != null;
    return visPanels.some((p) => {
      const lim = colPanelLimitOf(p.key);
      return lim.min != null || lim.max != null;
    });
  }, [placement, colYAlign, colYLimitLive, visPanels, colPanelLimitOf]);
  // Y 轴范围提交（设置弹层，与产品组分图同口径）：拉齐态共用 colYLimitRaw，独立态逐品牌列写入 colPanelLimits
  const commitYLimit = (kind: 'min' | 'max', v: number | null): void => {
    if (!colYAlign && activeCol) {
      const key = activeCol.key;
      const scale = scales[key] ?? null;
      const bounds = seriesDataBoundsOf(activeCol.vis, state.priceTypes);
      const sig = `${yLimitSig}#${key}`;
      setColPanelLimits((p) => {
        const cur = p[key];
        const live = cur && cur.sig === sig ? { min: cur.min, max: cur.max } : AUTO_Y_LIMIT;
        const nextPair = resolveNextYLimit(live, kind, v, {
          scaleMin: scale?.min ?? null,
          scaleMax: scale?.max ?? null,
          dataMin: bounds.dataMin,
          dataMax: bounds.dataMax,
        });
        if (nextPair.min == null && nextPair.max == null) {
          if (!p[key]) return p;
          const nextMap = { ...p };
          delete nextMap[key];
          return Object.keys(nextMap).length > 0 ? nextMap : EMPTY_COL_PANEL_LIMITS;
        }
        return { ...p, [key]: { min: nextPair.min, max: nextPair.max, sig } };
      });
      return;
    }
    const sharedSeries = visibleSlotPanels.flatMap((p) => p.vis);
    const scale = visPanels[0] ? (scales[visPanels[0].key] ?? null) : null;
    const bounds = seriesDataBoundsOf(sharedSeries, state.priceTypes);
    setColYLimitRaw((p) => {
      const live = p.sig === yLimitSig ? { min: p.min, max: p.max } : AUTO_Y_LIMIT;
      const nextPair = resolveNextYLimit(live, kind, v, {
        scaleMin: scale?.min ?? null,
        scaleMax: scale?.max ?? null,
        dataMin: bounds.dataMin,
        dataMax: bounds.dataMax,
      });
      return nextPair.min == null && nextPair.max == null
        ? { min: null, max: null, sig: null }
        : { min: nextPair.min, max: nextPair.max, sig: yLimitSig };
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
  const visibleWinSig = useMemo(() => visibleSlotPanels.map((p) => p.win.join(':')).join('|'), [visibleSlotPanels]);
  const hiddenKeysSig = useMemo(() => [...hiddenKeys].sort().join(','), [hiddenKeys]);
  const hiddenColsSig = useMemo(() => [...hiddenCols].sort().join(','), [hiddenCols]);
  const adaptKey = useMemo(
    () =>
      JSON.stringify([
        selectedProductKey,
        state.countryCode,
        state.industry,
        hiddenKeysSig,
        hiddenColsSig,
        visibleSlotKeySig,
        colYAlign,
        state.priceTypes.discounted,
        state.priceTypes.rrp,
        state.currency,
        state.granularity,
        state.rangeStart,
        state.rangeEnd,
        stablePlatform,
        visibleWinSig,
      ]),
    [
      selectedProductKey,
      state.countryCode,
      state.industry,
      hiddenKeysSig,
      hiddenColsSig,
      visibleSlotKeySig,
      colYAlign,
      state.priceTypes.discounted,
      state.priceTypes.rrp,
      state.currency,
      state.granularity,
      state.rangeStart,
      state.rangeEnd,
      stablePlatform,
      visibleWinSig,
    ],
  );
  // 刻度基线（步长滞回 + 非触发时机冻结）按键存：共享 Y 轴用 __shared__，独立 Y 轴按列 key 各自存
  const SHARED_SCALE_KEY = '__shared__';
  const scaleBaseRef = useRef<{ key: string; intervalUsd: Record<string, number> } | null>(null);
  const scalePrevRef = useRef<Record<string, YScale>>({});
  const frozenScalesRef = useRef<Record<string, YScale> | null>(null);
  const colPrevVisibleSigRef = useRef<string | null>(null);
  const scaleFor = useCallback(
    (series: Series[], seriesGroups?: readonly (readonly Series[])[]): YScale => {
      if (adjusting && scalePrevRef.current[SHARED_SCALE_KEY]) return scalePrevRef.current[SHARED_SCALE_KEY];
      const hasSharedManual = colYLimitLive.min != null || colYLimitLive.max != null;
      const frozenUsd = !hasSharedManual && scaleBaseRef.current?.key === adaptKey ? scaleBaseRef.current.intervalUsd[SHARED_SCALE_KEY] : undefined;
      const frozen = frozenUsd != null ? { intervalUsd: frozenUsd } : undefined;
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
        yMin: colYLimitLive.min, // 共享 Y 轴上下限（设置弹层「Y 轴范围」）；null = 该侧自动
        yMax: colYLimitLive.max,
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [adaptKey, visibleSlotKeySig, state.priceTypes, sliderScale, state.currency, adjusting, colYLimitLive],
  );
  const scales = useMemo(() => {
    const m: Record<string, YScale> = {};
    if (adjusting && frozenScalesRef.current) return frozenScalesRef.current;
    if (colYAlign) {
      // 2026-12-10：仅按当前同屏可见页算共享 Y 轴，无数据时回落全部可见列；全部无真实价格时不生成假 0–100 轴
      const pageSeries = visibleSlotPanels.flatMap((p) => p.vis);
      const allVisSeries = visPanels.flatMap((p) => p.vis);
      const hasPageData = collectVisibleValues(pageSeries, state.priceTypes).length > 0;
      const hasAnyData = hasPageData || collectVisibleValues(allVisSeries, state.priceTypes).length > 0;
      if (!hasAnyData) return m;
      const union = hasPageData
        ? scaleFor(pageSeries, visibleSlotPanels.map((p) => p.vis))
        : scaleFor(allVisSeries, visPanels.map((p) => p.vis));
      for (const p of visPanels) m[p.key] = union;
      return m;
    }
    // 独立 Y 轴模式：每列按自身系列、自身滞回与自身 Y 轴限位独立缩放，自动列仅在自动列内补齐高度，再将较矮列仅做像素等高对齐
    for (const p of visPanels) {
      if (collectVisibleValues(p.vis, state.priceTypes).length === 0) continue;
      const lim = colPanelLimitOf(p.key);
      const hasPanelManual = lim.min != null || lim.max != null;
      const frozenUsd = !hasPanelManual && scaleBaseRef.current?.key === adaptKey ? scaleBaseRef.current.intervalUsd[p.key] : undefined;
      const frozen = frozenUsd != null ? { intervalUsd: frozenUsd } : undefined;
      m[p.key] = computeYAxis({
        series: p.vis,
        seriesGroups: [p.vis],
        priceTypes: state.priceTypes,
        sliderScale,
        allowBreak: false,
        perUsd: perUsdOf(state.currency),
        prev: scalePrevRef.current[p.key],
        freeze: frozen,
        yMin: lim.min,
        yMax: lim.max,
      });
    }
    const visKeySet = new Set(visibleSlotPanels.map((p) => p.key));
    const autoVisHeights = Object.entries(m)
      .filter(([k]) => {
        if (!visKeySet.has(k)) return false;
        const lim = colPanelLimitOf(k);
        return lim.min == null && lim.max == null;
      })
      .map(([, s]) => s.plotHeight);
    const allAutoHeights = Object.entries(m)
      .filter(([k]) => {
        const lim = colPanelLimitOf(k);
        return lim.min == null && lim.max == null;
      })
      .map(([, s]) => s.plotHeight);
    const targetH = Math.max(0, ...(autoVisHeights.length > 0 ? autoVisHeights : allAutoHeights));
    for (const k of Object.keys(m)) {
      if (!visKeySet.has(k)) continue;
      const lim = colPanelLimitOf(k);
      if (lim.min == null && lim.max == null && targetH > 0) m[k] = padYScaleToHeight(m[k], targetH);
    }
    const rowMaxPlotHeight = Math.max(
      0,
      ...Object.entries(m)
        .filter(([k]) => visKeySet.has(k))
        .map(([, s]) => s.plotHeight),
    );
    if (rowMaxPlotHeight > 0) {
      for (const k of Object.keys(m)) {
        if (!visKeySet.has(k)) continue;
        const curH = m[k].plotHeight;
        if (curH > 0 && curH < rowMaxPlotHeight) {
          m[k] = scaleToDisplay(m[k], rowMaxPlotHeight / curH);
        }
      }
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colYAlign, adjusting, visPanels, visibleSlotPanels, scaleFor, state.priceTypes, sliderScale, state.currency, colPanelLimitOf, adaptKey]);
  useEffect(() => {
    if (adjusting) return; // 刷选拖动中冻结：不更新基线
    frozenScalesRef.current = scales;
    const prevBase = scaleBaseRef.current?.key === adaptKey ? scaleBaseRef.current.intervalUsd : {};
    const intervalUsd: Record<string, number> = {};
    const prev: Record<string, YScale> = {};
    if (colYAlign) {
      const first = visPanels.find((p) => scales[p.key] != null);
      if (first) {
        prev[SHARED_SCALE_KEY] = scales[first.key];
        if (colYLimitLive.min == null && colYLimitLive.max == null) {
          intervalUsd[SHARED_SCALE_KEY] = scales[first.key].intervalUsd;
        } else if (prevBase[SHARED_SCALE_KEY] != null) {
          intervalUsd[SHARED_SCALE_KEY] = prevBase[SHARED_SCALE_KEY];
        }
      }
    } else {
      for (const [k, sc] of Object.entries(scales)) {
        prev[k] = sc;
        const lim = colPanelLimitOf(k);
        if (lim.min == null && lim.max == null) {
          intervalUsd[k] = sc.intervalUsd;
        } else if (prevBase[k] != null) {
          intervalUsd[k] = prevBase[k];
        }
      }
    }
    scalePrevRef.current = prev;
    scaleBaseRef.current = { key: adaptKey, intervalUsd };
    colPrevVisibleSigRef.current = visibleSlotKeySig;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adaptKey, visibleSlotKeySig, scales, adjusting, visPanels, colYAlign, colYLimitLive, colPanelLimitOf]);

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
    const first = visPanels.find((p) => scales[p.key] != null);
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
      if (win.e - win.s + 1 < MIN_WINDOW) {
        commitBrandWins({});
      } else {
        commitBrandWins((prev) => {
          const next = { ...prev };
          for (const p of panelViews) next[p.key] = [win.s, win.e];
          return next;
        });
      }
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
        const rawCandidate =
          (lastBrushCol && !hiddenCols.includes(lastBrushCol) ? brandBrushes[lastBrushCol] : null) ??
          visPanels.map((p) => brandBrushes[p.key]).find((r): r is [number, number] => r != null) ??
          Object.values(brandBrushes).find((r): r is [number, number] => r != null) ??
          null;
        const candidateBrush =
          rawCandidate && Math.max(rawCandidate[0], win.s) <= Math.min(rawCandidate[1], win.e)
            ? rawCandidate
            : null;
        setBrandBrushes({});
        setLastBrushCol(null);
        setBrushRange(candidateBrush ? [candidateBrush[0], candidateBrush[1]] : null);
        setRangeSynced(true);
      }
    }
    setSynced(!synced);
    setCrossIdx(null);
    setBrandCross({});
    crosshairYBusRef.current.emit(null);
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
  //      隐藏列整列退出（不渲染图也不出页签，恢复经「显示全部」）；隐藏系列不进明细与导出 ----
  const sharedSlice = useMemo(
    () =>
      visPanels.map((p) => {
        const pd = panelData.find((x) => x.key === p.key);
        return { key: p.key, label: p.label, brand: p.brand, vis: sliceSeriesWindow(pd?.series ?? [], win.s, win.e) };
      }),
    [visPanels, panelData, win.s, win.e],
  );
  const placementBackfillByCol = useMemo(() => {
    const out: Record<string, Record<string, PlacementBackfillEntry>> = {};
    if (!placement || !placementHistoryOn || !placementModel) return out;
    for (const pm of placementModel.panels) {
      const map: Record<string, PlacementBackfillEntry> = {};
      for (const it of pm.items) {
        if (it.stale && it.seriesKey && it.price != null && it.staleWeek && !hiddenKeys.has(it.seriesKey)) {
          map[it.seriesKey] = {
            price: it.price,
            altPrice: it.altPrice ?? null,
            weekId: it.staleWeek,
            targetBucketId: endBucket,
          };
        }
      }
      if (Object.keys(map).length > 0) out[pm.key] = map;
    }
    return out;
  }, [placement, placementHistoryOn, placementModel, hiddenKeys, endBucket]);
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
        const rawSrcSeries = synced ? (sharedSlice.find((x) => x.key === p.key)?.vis ?? p.all) : p.all;
        const srcSeries = rawSrcSeries.filter((s) => !hiddenKeys.has(s.key));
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
        ? [...visibleInSlice].sort((a, b) => (seriesKeyMatches(a.key, base) ? -1 : seriesKeyMatches(b.key, base) ? 1 : 0))
        : visibleInSlice;
      return {
        id: `columns-${p.key}`,
        mainKey: base,
        series,
        label: p.label,
        // 2026-12-14 Eason：摆位图「美金 / 本币」仅作用于上方摆位图，不再联动下方价格明细（明细表自带独立双币开关）
        ...(placement && placementBackfillByCol[p.key]
          ? { placementBackfill: placementBackfillByCol[p.key] }
          : {}),
      };
    });
  }, [placement, placementDualOn, placementBackfillByCol, synced, rangeSynced, brushRange, win.s, win.e, visPanels, buckets, state.granularity, brandBrushes, sharedSlice, hiddenKeys, baselineKeyOfPanel]);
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
    if (compareTab) return;
    onSeriesWindowRef.current?.(tableGroups, tableBuckets, highlightBucketIds);
  }, [compareTab, tableGroups, tableBuckets, highlightBucketIds]);

  const selByKey = useMemo(() => {
    const m = new Map<string, (typeof sels)[number]>();
    for (const s of sels) {
      m.set(`${s.modelId}__${s.romram.replace(/\s+/g, '')}`, s);
    }
    return m;
  }, [sels]);

  const makeColDrill = (p: (typeof panelViews)[number]) => (seriesKey: string, bucketId: string): void => {
    if (placement || state.granularity === 'week') return;
    const s = p.series.find((x) => x.key === seriesKey) ?? allSeries.find((x) => x.key === seriesKey);
    const sel = [...selByKey.entries()].find(([k]) => seriesKeyMatches(seriesKey, k))?.[1];
    if (!s || !sel) return;
    const group: SkuGroupQuery = {
      modelId: sel.modelId,
      romram: sel.romram,
      skuIds: s.skuIds,
      isOwn: s.isOwn,
      platform: s.platform ?? null,
    };
    const peerGroups = p.vis
      .map((ps) => {
        const pSel = [...selByKey.entries()].find(([k]) => seriesKeyMatches(ps.key, k))?.[1];
        if (!pSel) return null;
        return {
          group: {
            modelId: pSel.modelId,
            romram: pSel.romram,
            skuIds: ps.skuIds,
            isOwn: ps.isOwn,
            platform: ps.platform ?? null,
          },
          label: ps.label,
          isTarget: ps.key === s.key,
          color: ps.color,
          lineDash: ps.lineDash,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x != null);
    setDrill({
      group,
      label: s.label,
      originGran: state.granularity === 'quarter' ? 'quarter' : 'month',
      originBucket: bucketId,
      ...(peerGroups.length > 1 ? { peerGroups } : {}),
    });
  };

  const buildRange = useCallback(
    (group: SkuGroupQuery, gran: Granularity, startBucket: string, endBucketId: string): Series[] => {
      try {
        return buildSeries({
          groups: [group],
          granularity: gran,
          startBucket,
          endBucket: endBucketId,
          currency: state.currency,
          agg: state.agg,
          scope: { countryCode: state.countryCode, industry: state.industry },
        });
      } catch {
        return [];
      }
    },
    [state.currency, state.agg, state.countryCode, state.industry],
  );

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

  const primarySyncKey = visibleSlotPanels[0]?.key ?? visPanels[0]?.key ?? null;
  const hasAnyColScale = visPanels.some((p) => scales[p.key] != null);
  const showYAlignToggle = !placement && yAxisVisible && visPanels.length > 1 && axisW > 0 && hasAnyColScale;

  /** 共享 Y 轴列（2026-12-14 Eason：「Y 轴同步」迁入工具行后，轴列宽仅由币种单位与刻度自身决定） */
  const axisColumn = (scale: YScale) => {
    const headerMinW = axisW > 0 ? priceHeaderMinWidth(state.currency) : 0;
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

  /** 当前生效 Y 轴模型（拉齐态共用第一份，独立态取当前聚焦品牌列）：设置弹层「Y 轴范围」来源 */
  const activeColScale = colYAlign
    ? (visPanels.find((p) => scales[p.key] != null) ? scales[visPanels.find((p) => scales[p.key] != null)!.key] : null)
    : (activeCol ? (scales[activeCol.key] ?? null) : null);
  const colYLimitCapable = useMemo(
    () => !placement && visPanels.some((p) => scales[p.key] != null),
    [placement, visPanels, scales],
  );
  const stableHasAnyColYLimit = useMemo(
    () => (colYLimitCapable ? hasAnyColYLimit : false),
    [colYLimitCapable, hasAnyColYLimit],
  );
  const openPlatformCompareHandler = hasPlatformSubviewRoute
    ? (props.onOpenPlatformCompare ?? (() => setPriceSubview('platforms')))
    : undefined;

  return (
    <div data-testid="columns-view" className="lpl-fade-in" style={{ position: 'relative' }}>
      {/* 工具行（2026-12-11/12 方案 1 拍板）：左 = 4 视图平铺分段器（产品组｜品牌组｜价格摆位｜合并单图）+ 摆位双币开关；
          右 = 翻页 → 图例 → 唯一「⚙ 设置」 */}
      <ChartToolRow
        display={<DisplayBasisSwitch testId="chart-display-basis" />}
        form={
          compareTab ? (
            <span
              data-testid="chart-platform-subview-tag"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                height: 24,
                padding: '0 9px',
                borderRadius: radius.pill,
                background: selectSoft,
                color: selectSoftInk,
                fontSize: 11.5,
                fontWeight: 600,
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              多平台对比
            </span>
          ) : placement && groups.length > 0 ? (
            <ConfigProvider theme={filterBarTheme}>
              {/* 2026-12-12 P-B 摆位极简工具组：竖线分隔 + 28px 同高双字「列表｜精确」分段 + 轻量「美金 / 本币」勾选；「补全历史价」收进 ⚙ 设置 */}
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                <span aria-hidden style={{ width: 1, height: 14, background: color.hairlineStrong, flexShrink: 0 }} />
                <span
                  data-testid="placement-mode-switch"
                  style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}
                >
                  <Segmented
                    size="small"
                    aria-label="摆位排布方式"
                    value={placementMode}
                    onChange={(v) => actions.setColumns({ placementMode: v as PlacementMode })}
                    options={[
                      {
                        value: 'list',
                        label: (
                          <span
                            data-testid="placement-mode-list"
                            aria-pressed={placementMode === 'list'}
                            title="列表排布（默认）：紧凑纯白双行卡顺序排列，信息密度最高"
                            style={{ fontWeight: placementMode === 'list' ? 600 : 400 }}
                          >
                            列表
                          </span>
                        ),
                      },
                      {
                        value: 'exact',
                        label: (
                          <span
                            data-testid="placement-mode-exact"
                            aria-pressed={placementMode === 'exact'}
                            title="精确位置：中置标尺左右对称羽翼，严格体现纵向绝对价格位置"
                            style={{ fontWeight: placementMode === 'exact' ? 600 : 400 }}
                          >
                            精确
                          </span>
                        ),
                      },
                    ]}
                  />
                </span>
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
                    gap: 6,
                    height: 28,
                    padding: '0 8px',
                    borderRadius: radius.control,
                    border: 'none',
                    background: 'transparent',
                    color: localCcyIsUsd ? color.mute : placementDualOn ? color.ink : color.body,
                    font: 'inherit',
                    fontSize: fontSize.caption,
                    fontWeight: 500,
                    lineHeight: '14px',
                    cursor: localCcyIsUsd ? 'not-allowed' : 'pointer',
                    opacity: localCcyIsUsd ? 0.55 : undefined,
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                    transition: 'background-color 140ms ease, color 140ms ease',
                  }}
                >
                  <span
                    aria-hidden
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: 4,
                      border: `1.5px solid ${localCcyIsUsd ? color.hairline : placementDualOn ? selectAccent : color.hairlineStrong}`,
                      background: localCcyIsUsd ? color.canvasSoft : placementDualOn ? selectAccent : color.canvas,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      boxSizing: 'border-box',
                      flexShrink: 0,
                      transition: 'border-color 140ms ease, background-color 140ms ease',
                    }}
                  >
                    {placementDualOn && !localCcyIsUsd && (
                      <svg width="9" height="9" viewBox="0 0 10 10" fill="none" aria-hidden>
                        <path d="M2 5.2L4.2 7.4L8.2 2.8" stroke={color.onPrimary} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    )}
                  </span>
                  <span>美金 / 本币</span>
                </button>
                {placementHistoryOn && (
                  <button
                    type="button"
                    data-testid="placement-history-active-pill"
                    aria-label="关闭补全历史价"
                    title={
                      placementHistoryWeeks != null
                        ? `当前已开启「补全历史价（仅近 ${placementHistoryWeeks} ${placementHistoryUnit}）」（可在「设置」调整或点此关闭）`
                        : '当前已开启「补全历史价」（可在「设置」调整或点此关闭）'
                    }
                    onClick={() => actions.setColumns({ historyFallback: false })}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      height: 22,
                      padding: '0 8px',
                      borderRadius: radius.pill,
                      border: 'none',
                      background: selectSoft,
                      color: selectSoftInk,
                      font: 'inherit',
                      fontSize: 11,
                      fontWeight: 500,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    }}
                  >
                    <span>
                      {placementHistoryWeeks != null
                        ? `已补近 ${placementHistoryWeeks} ${placementHistoryUnit}`
                        : '已补全历史价'}
                    </span>
                    {placementHistoryCount > 0 && (
                      <span className="tnum" style={{ opacity: 0.85 }}>· {placementHistoryCount} 款</span>
                    )}
                    <span aria-hidden style={{ opacity: 0.72, marginLeft: 1 }}>×</span>
                  </button>
                )}
              </span>
            </ConfigProvider>
          ) : showYAlignToggle ? (
            <span
              data-testid="y-align-anchor"
              data-export-hide="visibility"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}
            >
              <span aria-hidden style={{ width: 1, height: 14, background: color.hairlineStrong, flexShrink: 0 }} />
              <YAlignPill
                aligned={colYAlign}
                onToggle={() => {
                  crosshairYBusRef.current.emit(null);
                  setYAlign((v) => !v);
                }}
              />
            </span>
          ) : undefined
        }
        pager={!compareTab ? <SlotNavButtons navigation={columnsNavigation} /> : undefined}
        legend={!compareTab && (allWindowSeries.length > 0 || hiddenCols.length > 0) ? (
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
          compareTab ? (
            <ChartToolbar
              key="platform-settings"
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
              priceTypes={state.priceTypes}
              onPriceTypeToggle={setPriceType}
              lineShape={lineShape}
              onLineShape={setLineShapePref}
              carryGapOn={state.granularity === 'week' && state.priceTypes.discounted && carryGapOn}
              onCarryGapOn={setCarryGapOn}
              carryGapAvailable={state.granularity === 'week' && state.priceTypes.discounted}
              carryGapDisabledReason={
                !state.priceTypes.discounted
                  ? '仅在显示折后价时支持缺周沿用（RRP 参照线不沿用）'
                  : '仅周粒度支持缺周沿用'
              }
              promoBandsOn={promoBandsOn}
              onPromoBandsOn={setPromoBandsOn}
              offersOn={offersOn}
              onOffersOn={setOffersOn}
              offersAvailable={state.granularity === 'week'}
              changeThreshold={changeThreshold}
              onChangeThreshold={setChangeThreshold}
              tipMode={tipMode}
              onTipMode={setTipMode}
              labelMode={labelMode}
              onLabelMode={setLabelMode}
            />
          ) : (
            <ChartToolbar
              key="columns-settings"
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
              yLimit={activeColLimit}
              hasAnyYLimit={stableHasAnyColYLimit}
              yLimitCapable={colYLimitCapable}
              onYLimit={commitYLimit}
              yRangeScale={placement ? null : activeColScale}
              yLimitScopeLabel={!placement && !colYAlign && activeCol ? activeCol.label : undefined}
              panelOptions={!placement && !colYAlign ? visPanels.map((p) => ({ key: p.key, label: p.label })) : undefined}
              activePanelKey={activeCol?.key ?? null}
              onSelectPanel={setActiveColKey}
              onGearOpenChange={setGearOpen}
              priceTypes={state.priceTypes}
              onPriceTypeToggle={setPriceType}
              onOpenPlatformCompare={openPlatformCompareHandler}
              {...(placement
                ? {
                    placementHistoryOn,
                    placementHistoryCount,
                    onPlacementHistoryOn: (next: boolean) => actions.setColumns({ historyFallback: next }),
                    placementHistoryWeeks,
                    placementHistoryUnit,
                    onPlacementHistoryWeeks: (weeks: number | null) => actions.setColumns({ historyFallbackWeeks: weeks }),
                  }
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
          )
        }
      />
      {!placement && props.fixMode && (
        <div data-export-hide="true">
          <FixModeBar onExit={() => props.onExitFixMode?.()} />
        </div>
      )}

      {compareTab ? (
        <PlatformCompareView
          chrome={false}
          preset={null}
          buckets={buckets}
          win={win}
          filterBounds={filterBounds}
          adjusting={adjusting}
          onWindowChange={(s, e) => {
            if (!buckets[s] || !buckets[e]) return;
            rangeWatchRef.current = { gran: state.granularity, key: `${buckets[s].id}|${buckets[e].id}` };
            commitWindowIds([buckets[s].id, buckets[e].id]);
            actions.set({ adaptive: false, rangeStart: buckets[s].id, rangeEnd: buckets[e].id });
          }}
          onAdjusting={setAdjusting}
          sliderScale={sliderScale}
          onSliderScale={setSliderScale}
          showYTicks={showYTicks}
          showTiers={showTiers}
          onShowTiers={setShowTiers}
          onShowYTicks={setShowYTicks}
          lineShape={lineShape}
          onLineShape={setLineShapePref}
          carrySingleGap={state.granularity === 'week' && state.priceTypes.discounted && carryGapOn}
          onCarryGapOn={setCarryGapOn}
          labelMode={labelMode}
          onLabelMode={setLabelMode}
          tipMode={tipMode}
          onTipMode={setTipMode}
          priceTypes={state.priceTypes}
          onPriceTypeToggle={setPriceType}
          promoBandsOn={promoBandsOn}
          onPromoBandsOn={setPromoBandsOn}
          offersOn={offersOn}
          onOffersOn={setOffersOn}
          changeThreshold={changeThreshold}
          onChangeThreshold={setChangeThreshold}
          fixMode={props.fixMode}
          onExitFixMode={props.onExitFixMode}
          onPlatformWindow={(pGroups, pBuckets) => onSeriesWindowRef.current?.(pGroups, pBuckets)}
        />
      ) : groups.length === 0 ? (
        <div
          role="status"
          data-testid="columns-empty"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            minHeight: 220,
            border: `1px dashed ${color.hairlineStrong}`,
            borderRadius: radius.card,
            background: color.canvas,
            color: color.mute,
            fontSize: 13,
            textAlign: 'center',
            padding: space.lg,
          }}
        >
          <div style={{ fontWeight: 500, color: color.body }}>
            尚未选择分析产品，点击上方「产业与产品」选择产品开始分析
          </div>
          <Button
            type="primary"
            size="small"
            data-testid="empty-select-products-btn"
            onClick={() => {
              slotUi?.onOpenChange(true);
              if (typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('lpl:picker-control', { detail: { open: true, startCreate: true } }),
                );
              }
            }}
          >
            选择产品
          </Button>
        </div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'stretch', gap: space.xs }}>
          {/* price-trend-split-body = 卡片滚动区 + 底部滑动块的共同父级：滑动块「鼠标在分列区域内」
              （加重档）的判定范围（index.css .price-trend-split-body:hover），与产品组同一套 */}
          <div className="lpl-card-scroll price-trend-split-body" style={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', gap: space.md }}>
            {rows.map((row, ri) => (
              <div key={`row-${ri}`} style={{ position: 'relative', display: 'flex', alignItems: 'flex-start', gap: space.md }}>
                {(placementScale
                  ? axisW > 0 && axisColumn(placementScale)
                  : colYAlign && yAxisVisible && axisW > 0 && activeColScale && axisColumn(activeColScale))}
                {placement &&
                  placementModel != null &&
                  resolvedPlacementLock != null &&
                  resolvedPlacementLock.y >= 0 &&
                  resolvedPlacementLock.y <= placementModel.plotHeight &&
                  ri === 0 &&
                  (() => {
                  const axisColW = placementScale && axisW > 0
                    ? Math.max(axisW, priceHeaderMinWidth(state.currency, false))
                    : 0;
                  const crossTop = SCROLL_PAD_TOP + PANEL_HEAD_H + 1 + axisGridTop + resolvedPlacementLock.y;
                  return (
                    <>
                      <div
                        data-testid="placement-cross-line"
                        aria-hidden
                        style={{
                          position: 'absolute',
                          left: axisColW > 0 ? axisColW + Number(space.md) : 0,
                          right: 0,
                          top: crossTop,
                          height: 0,
                          borderTop: '1px dashed rgba(0, 112, 243, 0.58)',
                          pointerEvents: 'none',
                          zIndex: 12,
                        }}
                      />
                      {axisColW > 0 && (
                        <div
                          data-testid="placement-cross-pill"
                          aria-hidden
                          className="tnum"
                          style={{
                            position: 'absolute',
                            left: 0,
                            width: Math.max(46, axisColW),
                            top: crossTop,
                            transform: 'translateY(-50%)',
                            display: 'flex',
                            justifyContent: 'flex-end',
                            pointerEvents: 'none',
                            zIndex: 13,
                          }}
                        >
                          <span
                            style={{
                              background: color.link,
                              color: color.onPrimary,
                              fontSize: 10.5,
                              fontWeight: 600,
                              lineHeight: '14px',
                              padding: '2px 6px',
                              borderRadius: 5,
                              whiteSpace: 'nowrap',
                              boxShadow: `0 0 0 2px ${color.canvas}, 0 2px 6px rgba(0, 112, 243, 0.28)`,
                            }}
                          >
                            {resolvedPlacementLock.yLabel}
                          </span>
                        </div>
                      )}
                    </>
                  );
                })()}
                <div
                  ref={trackAndGridRef}
                  onScroll={onColumnsTrackScroll}
                  onClick={placement && placementLockedId ? () => setPlacementLockedId(null) : undefined}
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
                    const pm = placementModel
                      ? (placementModel.panels.find((x) => x.key === p.key) ?? { key: p.key, items: [], missing: [] })
                      : null;
                    const notchCount = pm
                      ? pm.items.filter((it) => !(it.seriesKey && hiddenKeys.has(it.seriesKey))).length
                      : p.series.length;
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
                        onMouseEnter={() => {
                          if (!gearOpen) setActiveColKey(p.key);
                        }}
                        role="figure"
                        aria-label={pm
                          ? placementAriaOf(
                            p.label,
                            endBucket ? placementBucketLabel(state.granularity, endBucket) : '—',
                            pm,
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
                        {/* 2026-12-14：品牌名压在左上角圆角缺角边缘（「Y 轴同步」已迁入工具行，标题恒定居左无需让位） */}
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
                            {notchCount} 款
                          </span>
                        </span>
                        <div
                          data-export-hide="visibility"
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
                            onClick={(e) => {
                              if (visPanels.length > 1) {
                                flyToLegend({
                                  sourceEl: e.currentTarget,
                                  label: p.label,
                                  dotColor: p.brand ? brandColorOf(p.brand) : color.link,
                                });
                              }
                              toggleColHidden(p.key);
                            }}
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
                        {placementModel && pm ? (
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
                            mode={placementMode}
                            hoverKey={hoverHere}
                            activeLock={resolvedPlacementLock}
                            onToggleLock={togglePlacementLock}
                            onNeedHeight={onPlacementNeed}
                            needSig={placementPruneSig}
                            failed={p.failed}
                            domain={placementModel.domain}
                            industry={state.industry}
                            showTiers={showTiers}
                            showRrpDumbbell={includeRrpDumbbell}
                            compact={!placementExactOn && cols >= 4}
                            dualCurrency={placementDualOn}
                            historyFallback={placementHistoryOn}
                          />
                        ) : (<>
                        <Chart
                          hidePillBrand={hidePillBrand}
                          // 2026-12-10 Eason：品牌图与产品组数值卡片统一固定放图下方（紧跟时间轨之下），
                          // 图顶紧凑、各列折线与时间轨天然对齐；区间态原地切区间极差/涨跌且冻结图内悬停。
                          tipBand="bottom"
                          timeTrackSlot={(
                            <div data-export-hide="true" style={{ display: 'flex', alignItems: 'center', margin: `2px ${GRID.right}px 6px 0` }}>
                              <div
                                style={{
                                  minWidth: colGeomByKey[p.key]?.plotLeft ?? (colYAlign ? colNameZoneW : colGridLeft),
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
                                    <TimeSyncPill synced={synced} onClick={toggleTimeSync} />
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
                          )}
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
                              const nextMap: Record<string, [number, number] | null> = { ...brandBrushesRef.current, [p.key]: abs };
                              brandBrushesRef.current = nextMap;
                              setBrandBrushes(nextMap);
                              if (abs) {
                                setLastBrushCol(p.key);
                              } else {
                                const liveFallback = visPanels.find((vp) => vp.key !== p.key && nextMap[vp.key] != null)?.key ?? null;
                                setLastBrushCol((cur) => (cur === p.key || (cur != null && nextMap[cur] == null) ? liveFallback : cur));
                                if (liveFallback == null && synced) {
                                  setRangeSynced(true);
                                }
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
                          enableDrill={state.granularity !== 'week'}
                          onDrill={makeColDrill(p)}
                          enableOffer={state.granularity === 'week' && offersOn}
                          windowKey={`${pw[0]}:${pw[1]}:${p.key}`}
                          yScale={scale}
                          nameZoneWidth={colNameZoneW}
                          paneLabels={!colYAlign && yAxisVisible}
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
                          onFixPointClick={(seriesKey, bucketId, ptInfo) => {
                            const srs = p.all.find((x) => x.key === seriesKey) ?? null;
                            const pt = srs?.points.find((x) => x.bucketId === bucketId);
                            const sel = [...selByKey.entries()].find(([k]) => seriesKeyMatches(seriesKey, k))?.[1];
                            const activePlatform =
                              ptInfo?.platform ??
                              pt?.platform ??
                              state.platform?.platforms?.[0] ??
                              srs?.platform?.platforms?.[0] ??
                              null;
                            navigateToFixHref(
                              fixHrefOf(
                                {
                                  seriesKey,
                                  skuId: ptInfo?.skuId ?? pt?.candSkuId ?? srs?.skuIds[0] ?? null,
                                  brand: srs?.brand ?? null,
                                  platform: activePlatform,
                                  config: sel ? configTextOf(sel.romram) || null : null,
                                  rowId: ptInfo?.rowId ?? pt?.rowId ?? null,
                                  bucketId,
                                },
                                state.countryCode,
                                state.granularity,
                              ),
                            );
                          }}
                          onExitFixMode={props.onExitFixMode}
                          onCrosshairMove={onCrossOf(p.key)}
                          crosshairYBus={colYAlign && synced ? crosshairYBusRef.current : null}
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
            {/* 横向滑动块（2026-12-03 Eason：滑动条的调整在所有显示模式下都生效）——与产品组同一条；
                容器原生滚动条已隐藏（index.css .price-trend-split-scroll） */}
            <SplitScrollBar trackRef={gridRef} contentKey={visPanels.length} />
          </div>
        </div>
      )}
      <DrillModal
        info={drill}
        currency={state.currency}
        agg={state.agg}
        priceTypes={state.priceTypes}
        platform={drill?.group.platform ?? null}
        buildRange={buildRange}
        lineShape={lineShape}
        carrySingleGap={state.priceTypes.discounted && carryGapOn}
        labelMode={labelMode}
        tipMode={tipMode}
        onClose={() => setDrill(null)}
      />
    </div>
  );
}
