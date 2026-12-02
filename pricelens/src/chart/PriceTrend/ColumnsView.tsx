// ============================================================
// 分列视图图（2026-11-27 二轮「视图：对标 / 分列」；前身 = 品牌全景 BrandPanorama）：
// 选择草稿恒为 mains（唯一草稿），本组件接收 columnsOf 分好的列组逐组一张图、
// 三列网格换行。分组依据（品牌 / 系列 / 档位）只是摆法，不改选择。
// 口径与交互（决策记录见 .impeccable/surfaces/stable-optimization-20261127.md §4）：
// · 无默认主品、无默认价差基准；基准只能由用户在工具行显式选「临时基准」——选定后
//   悬停明细出价差列、图下分列价格明细出价差区、区间量尺量基准线；未选 = 只看价格。
// · 默认共享：查看时间轴（各图底部时间轨、拖任一条全部联动）、区间刷选、Y 轴
//   （全部图并集算一次受控传入）、跨图悬停十字线；Y 轴可切「独立」（各图自适应、
//   各自带轴）；时间轴可切「轴同步」关（各图独立调整查看时间）。
// · 颜色 = 品牌色（brandColorOf，跨品牌分组照样可辨）；组内多条线靠直接标签、
//   tooltip 与悬停隔离辨认，不使用产品区分虚线。
// · 折线全画：不设条数上限、不自动减少、不强制切图（合并线数限制不在这里重现）；
//   可读性由图例搜索 / 隔离 / 主动隐藏（LegendTools）与标签 / 图体适应承担。
// · 缺采不造点（buildSeries 同口径：缺采周 null、实线跨接真实锚点）；图下为分列价格明细
//   （Dashboard 经 onSeriesWindow 渲染 TrendTables）。
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ConfigProvider, Segmented, Tooltip } from 'antd';
import { EyeOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons';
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
  type ColumnGroup,
} from './columnsModel';
import PlacementPanel, { placementAriaOf } from './PlacementPanel';
// 取数口径 = 顶部全局平台筛选器（与价格页同口径；2026-11-27 演进版退场后是唯一口径）
import { platformLevelForChannel } from '../../state/urlSync';
import usePageViewState from '../../state/usePageViewState';
import { dimPromo } from '../../data';
import type { Granularity, Series, SeriesPoint, SeriesQuery } from '../../dataModel/types';
import { color, fontSize, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import Chart, { tipTopBandHeightOf } from './Chart';
import SplitAxisColumn from './SplitAxisColumn';
import SplitTimeTrack, { normalizePanelWindow, SPLIT_TRACK_H } from './SplitTimeTrack';
import LegendTools from './LegendTools';
import { PanelToolBtn } from './PanelTools';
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
  normalizeWindow,
  perUsdOf,
  seriesSpanRange,
  splitAxisWidth,
  tailDefaultRange,
  tailWindowIds,
  NARROW_DEFAULT_BUCKETS,
  type Bucket,
  type YScale,
} from './helpers';
import {
  buildPromoBands,
  collectTierValues,
  nameZonePlan,
  normalizeLineShape,
  seriesPillMetaOf,
  TIP_BAND_NAME_FIXED_W,
  tipBandLinesOf,
  type LineShapeChoice,
  type PromoBand,
} from './chartModel';
import { seriesKeyMatches, seriesKeyOf, type DetailBucket, type TableGroup } from './tableModel';
import { useNarrowViewport } from '../../state/useNarrowViewport';
import { useConfigVersion } from '../../state/benchmark';
import BrandDot, { brandLabelOf } from '../../components/BrandMark';
import { useSlotNavigation } from '../../components/ProductPicker/useSlotNavigation';
import SlotNavButtons from '../../components/ProductPicker/SlotNavButtons';
import DisplayBasisSwitch from '../../components/ProductPicker/DisplayBasisSwitch';
import { FixModeBar, FixModeEnter, fixHrefOf } from './fixMode';
import { canAccessAdmin } from '../../access/role';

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

/** 三列网格：≤3 组 = 每组一列；更多组每行最多 3 个、换行 */
export const COLUMNS_GRID = 3;
export function columnsGridOf(groupCount: number): number {
  return Math.max(1, Math.min(COLUMNS_GRID, groupCount));
}

const PANEL_HEAD_H = 30; // 分列图卡头行（组名 + 款数）
const Y_AXIS_TOP_BAND = 16;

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
  /** 列组（columnsOf 产出：分组依据已由调用方决定）；组件只管摆放与交互 */
  groups: ColumnGroup[];
  /** 分组依据（brand 时卡头带品牌点、空态文案按品牌语义；series/tier 只出组名） */
  groupBy: 'brand' | 'series' | 'tier';
  /** 图下「分列价格明细」取数口（与 PriceTrend.onSeriesWindow 同契约，Dashboard 渲染） */
  onSeriesWindow?: (groups: TableGroup[], buckets: DetailBucket[]) => void;
}) {
  const { state, actions } = useFilters();
  const configVersion = useConfigVersion();
  const narrowViewport = useNarrowViewport();
  const columns = state.columns;
  // 摆位图（2026-12-01）：只在按品牌生效；摆位时强制共享 Y 轴（忽略 sharedY=false）
  const placement = props.groupBy === 'brand' && effectiveColumnsLayout(columns) === 'placement';
  // 2026-12-01 深夜 Eason：按品牌分图时不允许切换 Y 轴——独立分图一定共享（切换按钮直接不显示）
  const sharedY = placement || props.groupBy === 'brand' || columns.sharedY !== false;
  const groups = props.groups;
  const sels = useMemo(() => groups.flatMap((g) => g.sels), [groups]);
  const selCount = sels.length;

  // ---- 视图设置：与对标视图共用同一批会话态键（两视图切换时显示设置一致）----
  const [sliderScale] = usePageViewState<number>('dashboard.sliderScale', () => 1);
  const [yCompress] = usePageViewState<boolean>('dashboard.yCompress', () => false);
  const [showYTicks] = usePageViewState<boolean>('dashboard.showYTicks', () => true);
  const [showTiers] = usePageViewState<boolean>('dashboard.showTiers', () => false);
  const [lineShapePref] = usePageViewState<LineShapeChoice>('dashboard.lineShape', () => 'smooth');
  // 2026-11-28 前的会话可能存着已退役的 'auto'：读出即归一为平滑
  const lineShapePrefNorm = normalizeLineShape(lineShapePref);
  const lineShape: LineShapeChoice = lineShapePrefNorm;
  // 缺周沿用（2026-11-28 Eason）：与对标视图同一会话态键（两视图切换时显示设置一致）
  const [carryGapOn] = usePageViewState<boolean>('dashboard.carryGap', () => false);
  const [labelMode] = usePageViewState<'detail' | 'compact'>('dashboard.labelMode', () => 'compact');
  // 纠错模式（第六轮整改10，开发中）：分列视图与合并图 / 分图同一套——入口卡片右上角悬停淡入（仅管理员），
  // 进入后每列的价格点可点 → 管理台价格明细（带该点所在时间：月 / 季按周区间）；摆位视图没有价格点，不进
  const [fixMode, setFixMode] = useState(false);
  const [fixBtnHot, setFixBtnHot] = useState(false);
  const canFix = canAccessAdmin() && !placement;
  const fixHrefFor = (seriesKey: string, bucketId: string): string => {
    const srs = panelViews.flatMap((p) => p.all).find((x) => x.key === seriesKey) ?? null;
    return fixHrefOf({ seriesKey, skuId: srs?.skuIds[0] ?? null, brand: srs?.brand ?? null, bucketId }, state.countryCode, state.granularity);
  };
  const [tipMode] = usePageViewState<'discount' | 'wow'>('dashboard.tipMode', () => 'wow');
  const [rangeMode, setRangeMode] = usePageViewState<RangeMode>('dashboard.rangeMode', () => 'extreme');
  // 分列视图自己的视图态：时间轴同步 / 各图独立窗口
  const [synced, setSynced] = usePageViewState<boolean>('columns.synced', () => true);
  const [brandWins, setBrandWins] = usePageViewState<Record<string, [number, number] | null>>('columns.groupWins', () => ({}));
  const [brandWinsGran, setBrandWinsGran] = usePageViewState<string>('columns.groupWinsGran', () => state.granularity);
  // 列显隐 / 列顺序（2026-12-02 第六轮 E6）：每列可一键隐藏与恢复（至少留一列）、
  // 「‹ ›」本地换位；都会话态跨页保留、可重置（与页内视图态同机制）
  const [hiddenCols, setHiddenCols] = usePageViewState<string[]>('columns.hiddenCols', () => []);
  const [colOrder, setColOrder] = usePageViewState<string[]>('columns.colOrder', () => []);
  // 摆位「按最近有价显示」（2026-12-02 第六轮 E11）：该时点无价的产品按各自最近
  // 有价周的价格摆到图上（空心点 / 虚线区分）；会话态
  const [lastPricedOn, setLastPricedOn] = usePageViewState<boolean>('columns.placementLastPriced', () => false);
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
  const [crossIdx, setCrossIdx] = useState<number | null>(null);
  const [brandCross, setBrandCross] = useState<Record<string, number | null>>({});
  const [crossY, setCrossY] = useState<number | null>(null);
  const [promoBandsOn, setPromoBandsOn] = useState(false);

  // ---- 取数：列组选择 → SeriesQuery → buildSeries（与对标视图同口径）----
  const [dataStart, dataEnd] = useMemo(() => dataBucketRange(state.granularity), [state.granularity]);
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
  const buckets: Bucket[] = useMemo(() => enumerateBuckets(state.granularity, dataStart, dataEnd), [state.granularity, dataStart, dataEnd]);
  const bucketIds = useMemo(() => buckets.map((b) => b.id), [buckets]);
  const span = useMemo(() => seriesSpanRange(allSeries), [allSeries]);
  const tailBounds = useMemo(
    () => state.adaptive ? tailDefaultRange(buckets, span, state.granularity) : null,
    [state.adaptive, buckets, span, state.granularity],
  );
  const selectedProductKey = JSON.stringify(sels.map((g) => `${g.modelId}|${g.romram}`).sort());
  const tailKey = tailBounds ? `${state.granularity}|${tailBounds[0]}|${tailBounds[1]}|${selectedProductKey}` : '';
  const tailAppliedRef = useRef('');
  const windowKey = 'dashboard.windowIds';
  const windowGranKey = 'dashboard.windowIdsGran';
  const [windowIds, setWindowIdsRaw] = usePageViewState<[string, string] | null>(windowKey, () => null);
  const [windowIdsGran, setWindowIdsGran] = usePageViewState<string>(windowGranKey, () => state.granularity);
  const commitWindowIds = (v: [string, string] | null | ((p: [string, string] | null) => [string, string] | null)): void => {
    setWindowIdsRaw(v);
    setWindowIdsGran(state.granularity);
  };
  useLayoutEffect(() => {
    if (!tailBounds) {
      tailAppliedRef.current = '';
      return;
    }
    if (tailAppliedRef.current === tailKey) return;
    tailAppliedRef.current = tailKey;
    if (state.rangeStart !== tailBounds[0] || state.rangeEnd !== tailBounds[1]) {
      actions.set({ rangeStart: tailBounds[0], rangeEnd: tailBounds[1] });
    }
    commitWindowIds(null);
    commitBrandWins({});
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
  useLayoutEffect(() => {
    if (windowIdsGran === state.granularity) return;
    setWindowIdsRaw(null);
    setWindowIdsGran(state.granularity);
  }, [windowIdsGran, state.granularity, setWindowIdsRaw, setWindowIdsGran]);
  // 时间筛选器在图外改范围 → 查看窗口复位为新范围
  const rangeWatchRef = useRef({ gran: state.granularity, key: `${state.rangeStart}|${state.rangeEnd}` });
  useEffect(() => {
    const prev = rangeWatchRef.current;
    const key = `${state.rangeStart}|${state.rangeEnd}`;
    if (prev.gran === state.granularity && prev.key === key) return;
    rangeWatchRef.current = { gran: state.granularity, key };
    if (prev.gran !== state.granularity) return;
    commitWindowIds(null);
  }, [state.granularity, state.rangeStart, state.rangeEnd]);
  // 桶集合变化（粒度 / 国家 / 时间筛选）= 下标失义，刷选与悬停清掉
  const bucketIdsKey = bucketIds.join(',');
  useEffect(() => {
    setBrushRange(null);
    setCrossIdx(null);
    setBrandCross({});
  }, [bucketIdsKey]);
  // 选择集变化 = 图例隐藏 / 悬停残留失效
  const selSig = JSON.stringify(sels.map(selKey));
  useEffect(() => {
    setHiddenKeys(new Set());
    setHoverKey(null);
  }, [selSig]);

  const filterBounds = useMemo<[number, number]>(() => {
    const indexOf = (id: string, fallback: number): number => {
      const i = buckets.findIndex((b) => b.id === id);
      return i >= 0 ? i : fallback;
    };
    const start = indexOf(state.rangeStart, 0);
    const end = indexOf(state.rangeEnd, Math.max(0, buckets.length - 1));
    return start <= end ? [start, end] : [end, start];
  }, [buckets, state.rangeStart, state.rangeEnd]);
  // ---- 摆位图：时点 = 筛选器时间范围末端桶；全部品牌小图共享一根价格轴 ----
  const endBucket = useMemo(() => endBucketOfRange(buckets, state.rangeStart, state.rangeEnd), [buckets, state.rangeStart, state.rangeEnd]);
  const [placementNeed, setPlacementNeed] = useState<Record<string, number>>({});
  const onPlacementNeed = useCallback((key: string, h: number) => {
    setPlacementNeed((prev) => (prev[key] === h ? prev : { ...prev, [key]: h }));
  }, []);
  const placementModel = useMemo(() => {
    if (!placement) return null;
    // 隐藏列不进摆位轴域（第六轮 E6：隐藏 = 整列退出布局）；「按最近有价显示」
    // 开启时缺采产品按各自最近有价周的价格入轴（第六轮 E11）
    const visGroups = groups.filter((g) => !hiddenCols.includes(g.key));
    const base = placementModelOf(
      visGroups.map((g) => ({ key: g.key, sels: g.sels, series: allSeries })),
      endBucket,
      state.currency,
      { priceTypes: state.priceTypes, hidden: hiddenKeys, placeMissingAtLastPrice: lastPricedOn },
    );
    const need = Math.max(0, ...visGroups.map((g) => placementNeed[g.key] ?? 0));
    return need > base.plotHeight
      ? placementModelOf(
        visGroups.map((g) => ({ key: g.key, sels: g.sels, series: allSeries })),
        endBucket,
        state.currency,
        { priceTypes: state.priceTypes, hidden: hiddenKeys, placeMissingAtLastPrice: lastPricedOn, plotHeight: need },
      )
      : base;
  }, [placement, groups, allSeries, endBucket, state.currency, state.priceTypes, hiddenKeys, hiddenCols, lastPricedOn, placementNeed]);
  const placementScale = useMemo(
    () => (placementModel ? placementScaleOf(placementModel.domain, placementModel.plotHeight, perUsdOf(state.currency)) : null),
    [placementModel, state.currency],
  );

  const win = useMemo(
    () =>
      normalizeWindow(
        buckets,
        windowIds ??
          (narrowViewport && state.granularity === 'week'
            ? tailWindowIds(bucketIds.slice(filterBounds[0], filterBounds[1] + 1), NARROW_DEFAULT_BUCKETS)
            : null),
        [state.rangeStart, state.rangeEnd],
      ),
    [buckets, windowIds, narrowViewport, state.granularity, bucketIds, filterBounds, state.rangeStart, state.rangeEnd],
  );

  // ---- 列组图集合：系列归属 = 选择按 selKey 落到组（series.brand 只用于配色，
  //      series/tier 跨品牌组不能按 s.brand 归组） ----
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
  const effWins = useMemo(() => {
    const m: Record<string, [number, number]> = {};
    for (const p of panelData) m[p.key] = normalizePanelWindow(brandWins[p.key] ?? null, win.s, win.e, filterBounds[0], filterBounds[1]);
    return m;
  }, [panelData, brandWins, win.s, win.e, filterBounds]);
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
  const visPanels = useMemo(() => {
    const hidden = new Set(hiddenCols);
    const rank = new Map(colOrder.map((k, i) => [k, i] as const));
    const ordered = colOrder.length === 0
      ? panelViews
      : [...panelViews].sort((a, b) => (rank.get(a.key) ?? 999) - (rank.get(b.key) ?? 999));
    const list = ordered.filter((p) => !hidden.has(p.key));
    return list.length > 0 ? list : ordered.slice(0, 1);
  }, [panelViews, colOrder, hiddenCols]);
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
  const moveColDir = (key: string, dir: -1 | 1): void => {
    const keys = panelViews.map((p) => p.key);
    const i = keys.indexOf(key);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= keys.length) return;
    [keys[i], keys[j]] = [keys[j], keys[i]];
    setColOrder(keys);
  };

  // ---- Y 轴：共享 = 全部品牌可见系列并集算一次；独立 = 各图自适应。
  //      第六轮 E8①：自适应触发键包含可见列集合（显隐 / 换位即重适配）----
  const adaptKey = JSON.stringify([
    selectedProductKey,
    [...hiddenKeys].sort().join(','),
    [...hiddenCols].sort().join(','),
    state.priceTypes.discounted, state.priceTypes.rrp,
    state.currency, state.granularity, state.rangeStart, state.rangeEnd,
    yCompress,
    stablePlatform,
    panelViews.map((p) => p.win.join(':')).join('|'),
  ]);
  // 刻度基线（步长滞回 + 非触发时机冻结）按键存：共享 Y 轴全部图共用一个键，独立 Y 轴每品牌一键
  const SHARED_SCALE_KEY = '__shared__';
  const scaleBaseRef = useRef<{ key: string; intervalUsd: Record<string, number> } | null>(null);
  const scalePrevRef = useRef<Record<string, YScale>>({});
  const scaleFor = useCallback(
    (refKey: string, series: Series[]): YScale => {
      if (adjusting && scalePrevRef.current[refKey]) return scalePrevRef.current[refKey];
      const frozen = scaleBaseRef.current && scaleBaseRef.current.key === adaptKey && scaleBaseRef.current.intervalUsd[refKey] != null
        ? { intervalUsd: scaleBaseRef.current.intervalUsd[refKey] }
        : undefined;
      return computeYAxis({
        series,
        priceTypes: state.priceTypes,
        sliderScale,
        allowBreak: yCompress,
        perUsd: perUsdOf(state.currency),
        prev: scalePrevRef.current[refKey],
        freeze: frozen,
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [adaptKey, state.priceTypes, sliderScale, yCompress, state.currency, adjusting],
  );
  const scales = useMemo(() => {
    const m: Record<string, YScale> = {};
    if (sharedY) {
      // 并集算一次，全部品牌图受控传入同一模型（刻度逐像素一致）；隐藏列不入并集（E6）
      const union = scaleFor(SHARED_SCALE_KEY, visPanels.flatMap((p) => p.vis));
      for (const p of visPanels) m[p.key] = union;
      return m;
    }
    for (const p of visPanels) m[p.key] = scaleFor(p.key, p.vis);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedY, visPanels, scaleFor]);
  useEffect(() => {
    if (adjusting) return; // 刷选拖动中冻结：不更新基线
    const prev: Record<string, YScale> = {};
    const intervalUsd: Record<string, number> = {};
    if (sharedY) {
      // 未选品牌时没有任何图：不建基线（空态不渲染图）
      const first = visPanels[0];
      if (first) {
        prev[SHARED_SCALE_KEY] = scales[first.key];
        intervalUsd[SHARED_SCALE_KEY] = scales[first.key].intervalUsd;
      }
    } else {
      for (const p of visPanels) {
        prev[p.key] = scales[p.key];
        intervalUsd[p.key] = scales[p.key].intervalUsd;
      }
    }
    scalePrevRef.current = prev;
    scaleBaseRef.current = { key: adaptKey, intervalUsd };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adaptKey, scales, adjusting, sharedY, visPanels]);

  const yAxisVisible = showYTicks || (state.currency === 'usd' && showTiers);
  const panelGridTop = (yAxisVisible ? Y_AXIS_TOP_BAND : 8) + PANE_HEAD_H;
  // 名称带宽：合并 / 全部品牌图统一取全局最长名（各图等宽，名称完整）
  // 2026-11-28（Eason「显示全名」）：带宽 / 降级 / 折行走 nameZonePlan，名称按药丸真实字体量宽。
  // 2026-12-02（Eason：侧边小药丸别占那么大空间）：按品牌 / 系列分图时整列同品牌，药丸不显示品牌名，
  // 算带宽时也不算品牌词（Chart 内部 hidePillBrand 同一口径）
  const hidePillBrand = props.groupBy === 'brand' || props.groupBy === 'series';
  const nameZoneW = useMemo(() => {
    const widthOf = (list: Series[], plotH: number, cap?: number): number => {
      // 生命周期第二行只在季粒度渲染（与 PriceTrend.nameZoneW 同口径）
      const quarter = state.granularity === 'quarter';
      return nameZonePlan(
        list.map((s) => { const meta = seriesPillMetaOf(s); return hidePillBrand && meta.brandWord ? { ...meta, brandWord: null } : meta; }),
        plotH,
        (i) => quarter && lifecycleDeltaOf(list[i].skuIds) != null,
        cap,
      ).width;
    };
    const w = Math.max(0, ...visPanels.map((p) => widthOf(p.vis, scales[p.key]?.plotHeight ?? Number.POSITIVE_INFINITY)));
    return w;
  }, [visPanels, scales, state.granularity, hidePillBrand]);
  const tickTexts = useMemo(() => {
    // 共享 Y 轴 = 全图同一份刻度文案；独立 Y 轴 = 各图自己的（共享轴列不出）
    if (placementScale) return axisTickTextsOf(placementScale);
    const first = visPanels[0];
    return first ? axisTickTextsOf(scales[first.key]) : [];
  }, [scales, visPanels, placementScale]);
  const axisW = splitAxisWidth(state.currency, showYTicks, showTiers, tickTexts);
  const ownAxisGridLeft = estGridLeft(state.currency, showYTicks, showTiers, tickTexts, nameZoneW);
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
  }, [state.countryCode, allSeries]);
  const promoBandsOf = useCallback(
    (p: { key: string; win: [number, number] }): PromoBand[] => {
      if (!promoBandsOn) return [];
      return buildPromoBands({ promos: scopedPromos, spans: bucketSpans(state.granularity, buckets.slice(p.win[0], p.win[1] + 1)) });
    },
    [promoBandsOn, scopedPromos, state.granularity, buckets],
  );

  // ---- 交互 ----
  const onWindowChange = (s: number, e: number): void => {
    if (!buckets[s] || !buckets[e]) return;
    commitWindowIds([buckets[s].id, buckets[e].id]);
  };
  const onGroupWindowChange = (groupKey: string) => (s: number, e: number): void => {
    if (!buckets[s] || !buckets[e]) return;
    commitBrandWins((prev) => ({ ...prev, [groupKey]: [s, e] }));
  };
  const toggleSynced = (): void => {
    if (synced) commitBrandWins((prev) => {
      const next = { ...prev };
      for (const p of panelViews) next[p.key] = [win.s, win.e];
      return next;
    });
    else commitBrandWins({});
    setSynced(!synced);
    setCrossIdx(null);
    setBrandCross({});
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
  const tableGroups: TableGroup[] = useMemo(
    () =>
      sharedSlice.map((p, i) => {
        const base = baselineKeyOfPanel(p);
        const series = base
          ? [...p.vis].sort((a, b) => (seriesKeyMatches(a.key, base) ? -1 : seriesKeyMatches(b.key, base) ? 1 : 0))
          : p.vis;
        return { id: `columns-${p.key}`, ordinal: i + 1, mainKey: base, series, label: p.label };
      }),
    [sharedSlice, baselineKeyOfPanel],
  );
  const tableBuckets = useMemo<DetailBucket[]>(
    () =>
      buckets.slice(win.s, win.e + 1).map((b) => ({
        id: b.id,
        xLabel: b.xLabel,
        anchorDate: bucketAnchorDate(state.granularity, b.id) ?? '',
      })),
    [buckets, win.s, win.e, state.granularity],
  );
  const onSeriesWindowRef = useRef(props.onSeriesWindow);
  onSeriesWindowRef.current = props.onSeriesWindow;
  useEffect(() => {
    onSeriesWindowRef.current?.(tableGroups, tableBuckets);
  }, [tableGroups, tableBuckets]);

  // ---- 渲染 ----
  const horizontal = props.groupBy === 'brand';
  const columnsNavigation = useSlotNavigation(visPanels.length);
  const gridCols = columnsGridOf(visPanels.length);
  const cols = horizontal ? Math.min(gridCols, columnsNavigation.capacity) : gridCols;
  const rows: typeof visPanels[] = horizontal && visPanels.length ? [visPanels] : [];
  if (!horizontal) for (let i = 0; i < visPanels.length; i += cols) rows.push(visPanels.slice(i, i + cols));
  // ---- 列顶固定悬停带（第六轮 E6 门控）：只在可见列 ≥ 2 时使用；只剩 1 列 = 图内
  //      跟随鼠标浮卡（与合并图 / 分图一致）。行数（第六轮 E4）不再是产品数——产品名
  //      放不下要折行，带高随折行后的实际行数变化：布局层按「名字长度 vs 可用宽」
  //      估算每列总行数（tipBandLinesOf，真实字体量宽），取各列最大、上限 8 行，
  //      轴列 / gridTop 同步下移 ----
  const bandOn = !placement && visPanels.length >= 2;
  const gridRef = useRef<HTMLDivElement | null>(null);
  // 轨道 ref + 带宽测量 ref 合一：必须用稳定 identity 的 ref 回调（useCallback）——
  // 内联箭头每次渲染换新 identity，React 逐渲染 detach/attach，会反复触发
  // useSlotNavigation 的 setTrackNode → scrollTo → setOffset 重渲染循环（真机死循环根因）
  const trackAndGridRef = useCallback(
    (el: HTMLDivElement | null) => {
      gridRef.current = el;
      if (horizontal) columnsNavigation.setTrackRef(el);
    },
    [horizontal, columnsNavigation.setTrackRef],
  );
  const [gridW, setGridW] = useState(0);
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((entries) => {
      for (const en of entries) setGridW(en.contentRect.width);
    }) : null;
    ro?.observe(el);
    setGridW(el.clientWidth);
    return () => ro?.disconnect();
  }, []);
  const colWEst = gridW > 0 && cols > 0 ? Math.max(280, (gridW - (cols - 1) * Number(space.md)) / cols) : 0;
  const bandNameAvailW = Math.max(48, colWEst - TIP_BAND_NAME_FIXED_W);
  const tipBandRows = bandOn
    ? Math.max(1, Math.min(8, Math.max(0, ...visPanels.map((p) => p.vis.reduce((acc, s) => acc + tipBandLinesOf(seriesPillMetaOf(s), bandNameAvailW), 0)))))
    : 0;
  /** 共享 Y 轴列的刻度要跟着列顶带一起下移（图内 gridTop 已自带这段，轴列这里补同样的位移） */
  const axisGridTop = panelGridTop + (placement || !bandOn ? 0 : tipTopBandHeightOf(tipBandRows));

  /** 时间轴同步开关（与各品牌图底部时间轨同一水平线；共享 Y 轴时挂在第一行的轴列下，
   *  独立 Y 轴没有轴列则放回工具行——同一份状态、同一枚按钮） */
  const syncToggle = (
    <button
      type="button"
      aria-label="轴同步"
      aria-pressed={synced}
      title={synced ? '同步：各品牌图共用一段查看时间，拖任一时间轨全部联动' : '独立：各品牌图分别调整查看时间'}
      onClick={toggleSynced}
      style={{
        height: 30, padding: '0 9px', borderRadius: radius.control,
        border: `1px solid ${synced ? selectAccent : color.hairlineStrong}`,
        background: synced ? selectSoft : color.canvas,
        color: synced ? selectSoftInk : color.body,
        font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer', flexShrink: 0,
        whiteSpace: 'nowrap',
      }}
    >
      轴同步
    </button>
  );
  /** 共享 Y 轴列：每行一根（同一 yScale，三列网格换行后各行都读得到刻度） */
  const axisColumn = (scale: YScale, withToggle: boolean, noTrack = false) => (
    <div style={{ flex: `0 0 ${axisW}px`, paddingTop: PANEL_HEAD_H, display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
      <SplitAxisColumn
        yScale={scale}
        currency={state.currency}
        industry={state.industry}
        gridLeft={axisW}
        panelGridTop={axisGridTop}
        showYTicks={showYTicks}
        showTiers={showTiers}
        tickTexts={tickTexts}
        tierValues={tierValues}
      />
      {!noTrack && <div style={{ height: SPLIT_TRACK_H, position: 'relative', flexShrink: 0 }}>
        {withToggle && (
          <div style={{ position: 'absolute', left: 0, right: 0, top: -2, display: 'flex', justifyContent: 'center' }}>
            {syncToggle}
          </div>
        )}
      </div>}
    </div>
  );

  return (
    <div
      data-testid="columns-view"
      className="lpl-fade-in"
      style={{ position: 'relative' }}
      onMouseEnter={() => setFixBtnHot(true)}
      onMouseLeave={() => setFixBtnHot(false)}
    >
      {canFix && !fixMode && <FixModeEnter hot={fixBtnHot} onEnter={() => setFixMode(true)} />}
      {canFix && fixMode && <FixModeBar onExit={() => setFixMode(false)} />}
      {/* 工具行 */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: space.md, rowGap: 6, minHeight: 32, marginBottom: space.sm, padding: '0 6px' }}>
        {/* 分图切换放在主图左上角（Eason 2026-12-01 深夜 57④：与选品浮窗顶行同一个控件、同一份状态） */}
        <DisplayBasisSwitch testId="chart-display-basis" />
        <ConfigProvider theme={filterBarTheme}>
{props.groupBy !== 'brand' && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 12, color: color.mute }}>Y 轴</span>
            <Tooltip title={placement ? '摆位模式固定共享 Y 轴' : undefined}>
              <span>
                <Segmented
                  size="small"
                  aria-label="Y 轴"
                  value={sharedY ? 'shared' : 'independent'}
                  disabled={placement}
                  onChange={(v) => actions.setColumns({ sharedY: v === 'shared' })}
                  options={[
                    { label: '共享', value: 'shared' },
                    { label: '独立', value: 'independent' },
                  ]}
                />
              </span>
            </Tooltip>
          </span>
          )}
          {props.groupBy === 'brand' && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 12, color: color.mute }}>展示</span>
              <Segmented
                size="small"
                aria-label="展示形态"
                value={placement ? 'placement' : 'trend'}
                onChange={(v) => actions.setColumns({ layout: v === 'placement' ? 'placement' : 'trend' })}
                options={[
                  { label: '趋势', value: 'trend' },
                  { label: '摆位', value: 'placement' },
                ]}
              />
              {placement && (
                <span data-testid="placement-time" style={{ fontSize: 12, color: color.mute, whiteSpace: 'nowrap' }}>
                  时点 <span className="tnum" style={{ color: color.ink }}>{endBucket ? placementBucketLabel(state.granularity, endBucket) : '—'}</span>
                </span>
              )}
            </span>
          )}
          {/* 工具行的全局「价差基准」下拉已删除（2026-12-02 第六轮 E1，Eason：工具行的记忆
              不应该存在，没有在这里存在的必要和作用）——每列 / 每页签在各自卡上切自己的
              基准（图下明细页签旁），默认 = 该列第一个产品 */}
        </ConfigProvider>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          {!sharedY && !placement && groups.length > 0 && syncToggle}
          {hiddenCols.length > 0 && (
            <button
              type="button"
              data-testid="columns-show-all"
              onClick={showAllCols}
              style={{
                height: 24,
                padding: '0 10px',
                borderRadius: radius.control,
                border: `1px solid ${color.hairline}`,
                background: color.canvas,
                color: color.body,
                font: 'inherit',
                fontSize: fontSize.caption,
                fontWeight: 600,
                lineHeight: '13px',
                cursor: 'pointer',
                flexShrink: 0,
                whiteSpace: 'nowrap',
              }}
            >
              显示全部（{hiddenCols.length} 列已隐藏）
            </button>
          )}
          {allWindowSeries.length > 0 && (
            <LegendTools series={allWindowSeries} hiddenKeys={hiddenKeys} onSetHidden={setHiddenKeys} onHover={setHoverKey} />
          )}
          {horizontal && <SlotNavButtons navigation={columnsNavigation} />}
        </span>
      </div>

      {groups.length === 0 ? (
        <div role="status" data-testid="columns-empty" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 220, border: `1px dashed ${color.hairlineStrong}`, borderRadius: radius.card, background: color.canvas, color: color.mute, fontSize: 13, textAlign: 'center', padding: space.lg }}>
          <div style={{ fontWeight: 600, color: color.body }}>分列视图尚未选择产品</div>
          <div>点击筛选条「{INDUSTRY_LABELS[state.industry] ?? ''}」入口选择产品（按产品或按档位）；可选多个品牌 / 系列 / 档位，逐组一张图。</div>
        </div>
      ) : (
        <div className="lpl-card-scroll" style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
          {rows.map((row, ri) => (
            <div key={`row-${ri}`} style={{ display: 'flex', alignItems: 'flex-start', gap: space.md }}>
              {placementScale
                ? axisColumn(placementScale, false, true)
                : sharedY && scales[row[0].key] && axisColumn(scales[row[0].key], ri === 0)}
              <div
                ref={trackAndGridRef}
                onScroll={horizontal ? columnsNavigation.onScroll : undefined}
                style={{
                  flex: '1 1 0', minWidth: 0, display: 'grid', gap: space.md,
                  ...(horizontal ? {
                    gridAutoFlow: 'column',
                    gridAutoColumns: `calc((100% - ${(cols - 1) * Number(space.md)}px) / ${cols})`,
                    gridTemplateColumns: 'none',
                    overflowX: 'auto',
                    scrollSnapType: 'x mandatory',
                    overscrollBehaviorX: 'contain',
                  } : { gridTemplateColumns: `repeat(${cols}, minmax(280px, 1fr))` }),
                }}
              >
                {row.map((p) => {
                  const scale = scales[p.key];
                  const pw = p.win;
                  const ownBrush = brushInWindow(brushRange, pw[0], pw[1]);
                  const baselineHere = baselineKeyOfPanel(p);
                  const hoverHere = hoverKey != null && p.all.some((x) => x.key === hoverKey) ? hoverKey : null;
                  return (
                    <div
                      key={p.key}
                      role="figure"
                      aria-label={placementModel
                        ? placementAriaOf(
                          p.label,
                          endBucket ? placementBucketLabel(state.granularity, endBucket) : '—',
                          placementModel.panels.find((x) => x.key === p.key) ?? { key: p.key, items: [], missing: [] },
                        )
                        : `${p.label} 价格走势`}
                      data-testid="columns-card"
                      style={{
                        position: 'relative',
                        minWidth: horizontal ? 0 : 280,
                        border: `1px solid ${color.hairline}`,
                        borderRadius: radius.card,
                        padding: '0 8px',
                        background: color.canvas,
                        boxSizing: 'border-box',
                      }}
                    >
                      <div style={{ height: PANEL_HEAD_H, display: 'flex', alignItems: 'center', gap: 4, padding: '0 4px', minWidth: 0 }}>
                        {/* 第六轮 E6：列级显隐（眼睛，贴卡片左缘、内容上方；至少留一列）+
                            「‹ ›」换位（本地顺序，会话态保留）——交互显性化 */}
                        <PanelToolBtn
                          testid={`column-hide-${p.key}`}
                          label="隐藏该列"
                          onClick={() => toggleColHidden(p.key)}
                          disabled={visPanels.length <= 1}
                        >
                          <EyeOutlined style={{ fontSize: 11 }} />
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
                        {p.brand ? <BrandDot brand={p.brand} /> : null}
                        <span style={{ fontSize: 13, fontWeight: 600, color: color.ink, whiteSpace: 'nowrap' }}>{p.label}</span>
                        <span className="tnum" style={{ fontSize: 11, color: color.mute, whiteSpace: 'nowrap' }}>
                          {p.series.length} 款
                          {baselineHere ? ' · 含基准' : ''}
                        </span>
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
                            hiddenKeys={hiddenKeys}
                            hoverKey={hoverHere}
                            onToggleHidden={toggleHidden}
                            onNeedHeight={onPlacementNeed}
                            failed={p.failed}
                            lastPricedOn={lastPricedOn}
                            onToggleLastPriced={setLastPricedOn}
                          />
                        );
                      })() : (<>
                      <Chart
                        hidePillBrand={hidePillBrand}
                        // 列顶固定悬停卡（2026-12-01 深夜 Eason 58-A）：每列一张卡钉在该列顶部、不跟鼠标；
                        // 各列按折行后的最大行数统一带高，绘图区顶边对齐。
                        // 第六轮 E6：只在可见列 ≥ 2 时用带——只剩 1 列 = 跟随鼠标的图内浮卡
                        {...(bandOn ? { tipBand: 'top' as const, tipBandRows } : {})}
                        // 区间刷选：选了临时基准 = 量尺只量基准线（悬停药丸可临时带出一条）；
                        // 未选基准 = 普通高亮刷选，全部折线保留
                        series={ownBrush && baselineHere ? p.vis.filter((v) => seriesKeyMatches(v.key, baselineHere) || v.key === hoverHere) : p.vis}
                        hiddenKeys={hiddenKeys}
                        nameSeries={p.all}
                        onToggleHidden={toggleHidden}
                        brush={ownBrush}
                        onBrushChange={(r) => setBrushRange(r ? [r[0] + pw[0], r[1] + pw[0]] : null)}
                        rangeMode={baselineHere ? rangeMode : undefined}
                        onRangeMode={baselineHere ? setRangeMode : undefined}
                        rulerKey={baselineHere ?? null}
                        granularity={state.granularity}
                        currency={state.currency}
                        priceTypes={state.priceTypes}
                        tipMode={tipMode}
                        gridLeft={sharedY ? nameZoneW : ownAxisGridLeft}
                        gridTop={panelGridTop}
                        chrome={false}
                        axisChrome={sharedY ? false : undefined}
                        axisTickTexts={sharedY ? undefined : axisTickTextsOf(scale)}
                        showYTicks={showYTicks}
                        showTiers={showTiers}
                        enableOffer={false}
                        windowKey={`${pw[0]}:${pw[1]}:${p.key}:${sharedY ? 's' : 'i'}`}
                        yScale={scale}
                        nameZoneWidth={nameZoneW}
                        paneLabels
                        paneLabelLayout="head"
                        tipDiffBaseKey={baselineHere}
                        legendHoverKey={hoverHere}
                        lineShape={lineShape}
                        solidMissingBridge
                        carrySingleGap={carryGapOn}
                        labelMode={labelMode}
                        promoBandsOn={promoBandsOn}
                        promoBands={promoBandsOf(p)}
                        showXLabels
                        crosshairIdx={synced ? crossIdx : brandCross[p.key] ?? null}
                        fixMode={fixMode}
                        onFixPointClick={(key, bucketId) => { window.location.href = fixHrefFor(key, bucketId); }}
                        onExitFixMode={() => setFixMode(false)}
                        onCrosshairMove={onCrossOf(p.key)}
                        crosshairY={synced && sharedY ? crossY : null}
                        onCrosshairYMove={setCrossY}
                        emptyHint={p.failed ? LOAD_ERROR_HINT : '该组已选产品在所选时间范围内无数据'}
                      />
                      <div style={{ margin: `0 ${8 + GRID.right}px 6px ${8 + (sharedY ? nameZoneW : ownAxisGridLeft)}px` }}>
                        <SplitTimeTrack
                          ids={bucketIds}
                          lo={filterBounds[0]}
                          hi={filterBounds[1]}
                          s={pw[0]}
                          e={pw[1]}
                          granularity={state.granularity}
                          onChange={synced ? onWindowChange : onGroupWindowChange(p.key)}
                          onAdjusting={setAdjusting}
                        />
                      </div>
                      </>)}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
