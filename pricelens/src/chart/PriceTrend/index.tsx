// ============================================================
// §4.1 图卡内容 + §6 价格走势全家桶编排：
// 第一行 = 左 [折后价|RRP 复选]；右 [汇总]（仅月/季，写回 state.agg）
// ——每格高度伸缩滑杆（第十轮）收进图内币种符号旁的齿轮弹层（Popover），不占版面；
//   倍率状态仍在本层（与刷选冻结共用 yCfg），经 yScale/sliderScale 受控传入 Chart
// 下方 = Chart（ECharts+覆盖层）> SplitTimeTrack（筛选范围编辑；2026-12-03 起与产品组 / 品牌分列同一条，
// 此前合并模式底部是 XBrush 通栏毛刷）。
// 第五十六轮（领导页面清洁要求）：最高/最低价与价格变化提醒等次级开关收进
// 「⋯ 更多」二级菜单且默认关闭。再版（第112轮）：时点摘要（折扣率/
// 现价/划线RRP/来源横排）唯一入口 = 标题行「时点摘要」按钮（打开态高亮），
// 点击后图右侧原地展开 336px 内嵌面板（纵向一行一产品框，图表收窄不遮挡）；
// 不持久化，每次进页默认收起。主视觉 = 标题行+工具行+图。
// Y 轴口径（第七/九轮）：纯自适应分段压缩刻度，无手动覆盖；刷选拖动中冻结 Y 轴
// （onAdjusting），松手统一重算一次——调节过程只有横向重采样，体验稳定。
// 容器高由 Y 模型派生：格数×TICK_PX + 断裂条 + 图顶卡片区 + 底边距（跨度大 → 自动变高）。
// 数据流 = useFilters().state.mains（主分析卡）→ SeriesQuery → buildSeries → 窗口切片 → PriceTrend
// 第一百一十七轮：面板 = 主分析卡（≥2 卡自动分离），配额在选择时收口，图上不截断
// 时间自适应（默认开）按所选产品最早/最晚有效价格桶确定上方极值筛选器；
// 底部刷选轨道只在该筛选范围内提供查看窗口。
// 上方极值筛选器手动改值即转入自定义；底部拖柄/平移只调整筛选范围内的查看窗口。
// 取数仍按数据全集（数据量小、内存计算）：窗口边缘的续接线需要范围外的邻点。
// 分离模式时间轴体系（本轮，对齐量价看板）：每张分离面板底部各自一条独立时间轴
// （SplitTimeTrack：轨道+拖柄+平移+键盘微调）；第一百五十二轮追补：分离面板图内
// 同恢复时间轴（showXLabels，与合并主图同口径）；「同步」开关默认开
// （放在共享轴列下方、与时间轴行齐平垂直居中）= 全面板共用查看窗口、拖任一面板
// 时间轴全部联动，关 = 各面板独立调整（panelWins，未单独设置的面板回落共享窗口），
// 粒度切换/自适应重算/换卡后独立窗口整体回落。
// 第一百三十一轮波2：时间筛选器统一上移顶部筛选条（FilterBar showTime）——
// 分离模式底部共享 XBrush 退役（每面板时间轴已承担全部调整）；合并模式底部
// XBrush 保留（单图唯一的查看窗口调整轴）但左列时间筛选簇收掉、轨道通栏。
// 顶部筛选器改范围时查看窗口整体复位为新范围（下方 rangeWatch 联动自理）。
// 第一百五十二轮（业务意见）：合并主图与分离面板恢复图内时间轴（showXLabels，
// 周刻度 YYYYWxx 自带年份）；三条轨道刻度密度再降、中间刻度只画线——日期标注
// 只保留拖柄首尾与跨年刻度（XBrush/SplitTimeTrack/PanelTimeTrack 同口径）。
// 本轮（多平台比价深化 + 视图态跨页保留）：
// ① 比价弹窗补「比当前看板」差价率（弹窗内自理）；比价入口 = 工具行「多平台
//    比价」胶囊按钮（图例块级「⇄ 比价」入口已随第一百四十二轮追补三退役，
//    弹窗不再带产品预选）；
// ③ mergeView、windowIds 改 usePageViewState（sessionStorage 会话态）——切页
//    返回保留上次分析状态；windowIds 恢复后仍走原有换算（粒度切换）/失义
//    （范围改动 rangeWatch）路径，自适应首跑在范围未变时不再复位窗口。
// 第一百八十五轮（外部 UX 审计落地）：取数异常 ≠ 空态——合并图与分离面板的
// buildSeries 异常不再静默回落「暂无数据」，改带 failed 标记并渲染
// 「数据加载异常 / 请刷新重试」（沿用空态居中排版，不弹全局报错）。
// 第一百九十轮（外部 UX 审计落地）：①预警事件周图上高亮——预警页跳转带的
//   navBus 焦点周留存为 focusWeekId，图上按大促带同通路画蓝色焦点带 +「预警
//   触发周」小标签（分离模式逐面板换算，同 promoBands 范式）；用户主动改查看
//   窗口（刷选 / 分离轨道拖动点选 / 时间筛选器变化）即清除，纯程序性复位不清；
// ②窄屏默认收窄可见段：<640px 视口 + 周粒度 + 未手动设过窗口时，默认可见段
//   取筛选范围末端 12 个周桶（点距过密改善；宽屏/月季/手动窗口行为不变）。
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from 'antd';
import { EyeInvisibleOutlined, HolderOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import { useChartContent } from '../../state/chartContent';
import { useSlotUi } from '../../components/ProductPicker/slotUi';
import { useSlotNavigation } from '../../components/ProductPicker/useSlotNavigation';
import SlotNavButtons from '../../components/ProductPicker/SlotNavButtons';
import { brandOfModel, configTextOf, modelNameOf } from '../../components/ProductCascader/tree';
import { buildSeries, defaultPlatformAnchorOf, tierOf, tierOrderOf } from '../../dataModel/aggregate';
import { FixModeBar, fixHrefOf, navigateToFixHref } from './fixMode';
import { flatSelections } from '../../state/mainSelection';
import usePageViewState, { isStringPair } from '../../state/usePageViewState';
import { dimPromo, dimProduct } from '../../data';
import type {
  Granularity,
  Series,
  SeriesQuery,
  SkuGroupQuery,
} from '../../dataModel/types';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import { brandColorOf, color, fontSize, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import Chart from './Chart';
import { consumeUrlViewFlagOverrides, dismissLegendToast, flyToLegend, readUrlViewFlagDefault } from './flyToLegend';
// 区间量尺（2026-11-06 Eason 拍板）：读数方式类型与默认值
import { brushInWindow, type RangeMode } from './rangeRuler';
import ChartToolbar from './ChartToolbar';
import SplitAxisColumn, { priceHeaderMinWidth } from './SplitAxisColumn';
import SplitTimeTrack, { normalizePanelWindow, TRACK_LABELS } from './SplitTimeTrack';
import DrillModal, { type DrillInfo } from './DrillModal';
import {
  buildPriceSummary,
  buildPromoBands,
  collectTierValues,
  curveNameOf,
  dedupeSpecText,
  nameZonePlan,
  normalizeLineShape,
  scaleToDisplay,
  seriesPillMetaOf,
  type LineShapeChoice,
  type PromoBand,
} from './chartModel';
import { type YLimitState } from './YLimitInputs';
/** 共享 / 合并图 Y 轴限位：带作用域签名 sig，卸载期间换国家/币种/产品后重挂首帧即自动失效 */
type StoredYLimit = { min: number | null; max: number | null; sig?: string | null };
/** 分图逐面板限位条目：sig = 写入时的作用域签名，签名变了就当没设过 */
type PanelYLimit = { min: number | null; max: number | null; sig: string | null };
const EMPTY_PANEL_LIMITS: Record<string, PanelYLimit> = {};
const AUTO_Y_LIMIT: YLimitState = { min: null, max: null };
import { contentSignature } from '../../components/ProductPicker/combos';
import {
  BREAK_PX,
  GRID,
  PANE_HEAD_H,
  TICK_PX,
  VOL_AXIS_RIGHT_W,
  tailDefaultRange,
  axisTickTextsOf,
  bucketLatestWeekLabel,
  bucketSpans,
  collectVisibleValues,
  computeYAxis,
  padYScaleToHeight,
  sliceSeriesWindow,
  splitAxisWidth,
  convertWindowIds,
  dataBucketRange,
  enumerateBuckets,
  estGridLeft,
  evenAxisTickStep,
  MIN_WINDOW,
  normalizeWindow,
  NARROW_DEFAULT_BUCKETS,
  perUsdOf,
  readInitialUrlBrushSeed,
  resolveNextYLimit,
  seriesDataBoundsOf,
  seriesSpanRange,
  bucketAnchorDate,
  syncBrushUrlParams,
  tailWindowIds,
  type Bucket,
  type StripGeom,
  type YScale,
} from './helpers';
import { createCrosshairYBus } from './crosshairYBus';
// 第196轮整改4/5（Eason）：只 import 量价侧模型——销毛（marginCostOf）与销量估算
// （volumeByBuckets），按当前价格页产品/国家/粒度取数；量价侧文件零改动
import { marginCostOf, type MarginCostPoint } from '../../dataModel/marginCost';
import { volumeByBuckets } from '../../dataModel/volume';
import { useNarrowViewport } from '../../state/useNarrowViewport';
import { useConfigVersion } from '../../state/benchmark';
// 第196轮复检整改3（2026-11-05，Eason：价格页全局平台化）：取数口径 = 顶部全局平台
// 筛选器（state.platform，与量价页同源同键；2026-11-14 店铺级恢复后
// platformLevelForChannel = 透传）。2026-11-27 演进版退场：原「iterate 保持每线
// 覆写」的通道分支删除，全局平台是唯一口径。
import { platformLevelForChannel } from '../../state/urlSync';
import { writeUrlPatch } from '../../state/urlPatch';
import PlatformCompareView from './PlatformCompareView';
import PointPanel from './PointPanel';
import { compareKeysOfGroups, groupSummaryByCardsWithIndex, groupsOfCards, onlyMainState, seriesKeyMatches, seriesKeyOf, type DetailBucket, type LegendGroup, type TableGroup } from './tableModel';
import { swapWithVisible } from './columnsModel';
import SplitScrollBar from './SplitScrollBar';
import { useSettledVisibleTrack } from './useVisibleTrackHeight';
import { PanelToolBtn } from './PanelTools';
import {
  RangeDetachPill,
  TimeSyncMini,
  TimeSyncPill,
  YAlignPill,
  Y_ALIGN_ANCHOR_LEFT,
  Y_ALIGN_ANCHOR_TOP,
  Y_ALIGN_NOTCH_SHIFT_LEFT,
  Y_ALIGN_PRICE_HEADER_TOP,
} from './SyncControls';
import LegendTools, { type LegendSection } from './LegendTools';
import { useCardDragReorder } from './useCardDragReorder';
import DisplayBasisSwitch from '../../components/ProductPicker/DisplayBasisSwitch';
import { groupDisplayName } from '../../components/ProductPicker/groupSplit';
import ChartToolRow from './ChartToolRow';

/** 分图滚动轨道上下内边距（模块常量，供停留可视高度测量与渲染同源） */
const SPLIT_SCROLL_PAD_TOP = 11;
const SPLIT_TRACK_PAD_BOTTOM = 6;

/** 面板头/无障碍文案：优先用户自定义组名（card.label），否则自动派生 */
const panelLabelOf = (card: MainProduct): string =>
  groupDisplayName(card);

/** 取数异常占位（第一百八十五轮，外部 UX 审计）：异常 ≠ 空态——主句 + 副句，
 *  样式沿用 Chart 空态居中排版（灰字），与「暂无数据」明确区分 */
const LOAD_ERROR_HINT = (
  <>
    数据加载异常
    <div style={{ marginTop: 4, fontSize: fontSize.caption }}>请刷新重试</div>
  </>
);

export default function PriceTrend(props: {
  /** 第110轮（评审）立、第一百二十三轮按组：图下「价差与明细」取数口——按主分析卡
   *  （选择浮窗卡序）上报各组 = 卡 id + 主品系列 key + 本卡全部系列（主品在前，含被
   *  图例屏蔽者）× 图上可见时间段，每次变化上报一次；页面层据此在图卡下方渲染
   *  同源宽表（币种/平台/粒度/时间段随图联动）。 */
  onSeriesWindow?: (groups: TableGroup[], buckets: DetailBucket[], highlightBucketIds?: string[]) => void;
  /** 纠错模式（2026-12-03：由看板右侧悬浮球统一控制） */
  fixMode?: boolean;
  onExitFixMode?: () => void;
} = {}) {
  const { state, actions } = useFilters();
  // 配置版本：任何配置保存（默认店铺等）后 buildSeries 立即重算——版本号进下方各取数 memo 依赖
  const configVersion = useConfigVersion();
  // 第一百一十七轮：每张卡 = 型号 + 配置 + 它自己的对比区，分离面板 = 直接展开卡。
  // 第一百二十三轮：「按档位」主体模式退役（档位批量动作并入选择产品浮窗），
  // 面板取数 = state.mains 原样。
  const effMains = state.mains;
  const mainsEmpty = effMains.length === 0;
  // 第196轮复检整改3（2026-11-05，Eason）：价格页取数口径 = 顶部全局平台
  // 筛选器（state.platform，与量价页 2026-11-05 同源同键）。2026-11-14（Eason「平台
  // 还是能选到店铺」）：店铺级降级退役（platformLevelForChannel = 透传）——店铺级
  // 全局选择原样钉该店铺取价；平台级/自动 = 平台内每周最低价（折扣率最大）店铺。
  // 每产品选择项上的 platform 覆写不参与取数。2026-11-27 演进版退场：原迭代通道的
  // 「每线 platform」分支删除，全局平台是唯一口径。
  const stablePlatform = useMemo(() => platformLevelForChannel(state.platform), [state.platform]);
  // 合并图（单卡）取数组：全部主品配置 + 全部对比区并集（按卡序去重）
  const { mainSels, compareSels } = useMemo(() => flatSelections(effMains), [effMains]);

  // ---- 图表内部状态 ----
  // 第一百九十二轮（Eason）：Y 轴设置改会话态（usePageViewState）——切看板
  // （价格↔量价）图表主体卸载重挂，普通 useState 会把设置清掉；会话态跨页
  // 保留（本页 windowIds/同步开关同约定）。yLimit 的「产品集/币种变化即回
  // 自动」契约由下方 limitScopeSig 效果继续承担，不受持久化影响。
  const [sliderScale, setSliderScale] = usePageViewState<number>('dashboard.sliderScale', () => 1); // 每格高度倍率（不改刻度值；松手才提交）
  const [adjusting, setAdjusting] = useState(false); // 刷选拖动中（冻结 Y 轴自适应）
  // Y 轴上下限（第一百六十六轮，Eason）：拖柄自定义价格上限/下限，null = 该侧自动。
  // 只在所选产品不变的期间有效——产品集或币种变化即整体回自动（对比基准变了，
  // 旧限位只会误裁新数据；内容签名含主品+对比区+渠道）；跨看板切换保留（192 轮）
  const [yLimit, setYLimit] = usePageViewState<StoredYLimit>('dashboard.yLimit', () => ({ min: null, max: null }));
  // 分图逐面板 Y 轴上下限（第六轮待办②）：分图每张面板范围各自独立，合并图的同一组限位会误裁别人的轴——
  // 改为 面板 key → { min, max, sig }；sig = 写入时的作用域签名（币种 / 产品集 / 窗口 / 显示模式），
  // 签名一变该面板的限位即视为过期（按自动处理）。工具行的「Y 轴范围」编辑器作用于「当前面板」= 鼠标所在面板（默认第一张可见面板）
  const [panelLimits, setPanelLimits] = usePageViewState<Record<string, PanelYLimit>>('dashboard.yLimitByPanel', () => EMPTY_PANEL_LIMITS);
  const [activePanelKey, setActivePanelKey] = useState<string | null>(null);
  // 限位作用域签名（2026-11-01 审查补：contentSignature 只含产品与 SKU，漏渠道——
  // 经平台小药丸/店铺同步换渠道后价格水平可能整体移动，旧限位要跟着回自动）：
  // 追加各组选择项的取价渠道 + 币种。
  const platformSig = useMemo(
    () => effMains
      .flatMap((card) => [card.main, ...card.compares])
      .filter((sel): sel is NonNullable<typeof sel> => sel != null)
      .map((sel) => (sel.platform ? `${sel.platform.platforms.join('|')}::${sel.platform.shopIds.join('|')}::${sel.platform.seller ?? ''}` : '-'))
      .join(','),
    [effMains],
  );
  // 第196轮复检整改3：实际取数口径 = 全局平台——全局平台变化必须进入限位
  // 作用域签名（换平台即回自动）
  // 国家 / 产业同样进签名（2026-12-04 审计 B-20）：换国家后同一批产品的价格水平整体不同，
  // 旧限位会把新数据钳在绘图区顶边——与「对比基准变了，旧限位只会误裁新数据」同一道理
  const limitScopeSig = useMemo(
    () => `${contentSignature(effMains)}#${platformSig}#${JSON.stringify(stablePlatform)}#${state.currency}#${state.countryCode}#${state.industry}`,
    [effMains, platformSig, stablePlatform, state.currency, state.countryCode, state.industry],
  );
  // 币种或产品集一变（包含卸载期间在其它视图切换币种/国家/产品后重挂），旧限位还停在上一口径的数字上。
  // 首帧直接校验 sig，不依赖 mount 后的 ref 对比，避免 USD→本币重挂首帧用错端点。
  const limitScopeSeenRef = useRef<string | null>(null);
  const hasStoredYLimit = yLimit.min != null || yLimit.max != null;
  const yLimitSigMismatch = hasStoredYLimit && yLimit.sig !== limitScopeSig;
  const yLimitStale = yLimitSigMismatch || (limitScopeSeenRef.current !== null && limitScopeSeenRef.current !== limitScopeSig);
  const yLimitLive: YLimitState = yLimitStale ? AUTO_Y_LIMIT : { min: yLimit.min, max: yLimit.max };
  useLayoutEffect(() => {
    const prev = limitScopeSeenRef.current;
    limitScopeSeenRef.current = limitScopeSig;
    if ((prev !== null && prev !== limitScopeSig) || yLimitSigMismatch) {
      setYLimit((p) => (p.min == null && p.max == null && p.sig === undefined ? p : { min: null, max: null }));
    }
    setPanelLimits((prevMap) => {
      const keys = Object.keys(prevMap);
      if (keys.length === 0) return prevMap;
      let dirty = false;
      const kept: Record<string, PanelYLimit> = {};
      for (const k of keys) {
        const entry = prevMap[k];
        if (entry && entry.sig === `${limitScopeSig}#${k}`) {
          kept[k] = entry;
        } else {
          dirty = true;
        }
      }
      return dirty ? kept : prevMap;
    });
  }, [limitScopeSig, yLimitSigMismatch, setYLimit, setPanelLimits]);
  // 查看窗口（null = 整个筛选范围）：会话态跨页保留（P1-5）——切页返回恢复；
  // 粒度切换换算 / 范围改动复位（rangeWatch）等失义路径不变
  const [windowIds, setWindowIdsRaw] = usePageViewState<[string, string] | null>('dashboard.windowIds', () => null, (v): v is [string, string] | null => v === null || isStringPair(v));
  // 查看窗口的粒度戳（2026-11-01 审查 P1）：windowIds 存桶 id，只在写入时的粒度下
  // 有意义——用户在别的页面换了粒度再回来，旧 id 会被字符串序兜底错读（周/月/季
  // id 字典序不可比，落到错误桶或被钳到端点）。写入一律走 commitWindowIds 盖当前
  // 粒度戳；挂载时戳对不上 → 整体复位（与下方 panelWinsGran 同款自愈）
  const [windowIdsGran, setWindowIdsGran] = usePageViewState<string>('dashboard.windowIdsGran', () => state.granularity);
  const commitWindowIds = (
    v: [string, string] | null | ((p: [string, string] | null) => [string, string] | null),
  ): void => {
    setWindowIdsRaw(v);
    setWindowIdsGran(state.granularity);
  };
  // 分离模式同步/独立查看时间：同步（默认）= 全面板共用共享窗口，拖任一面板的时间轴
  // 全部联动；独立 = 各面板单独调整（panelWins 按面板 key 记窗口，未单独调整过的
  // 面板回落共享窗口）。粒度切换/自适应重算/换卡后独立窗口整体回落共享窗口。
  // 会话态跨页保留（与量价页对齐：synced/panelWins 同保留）
  const [synced, setSynced] = usePageViewState<boolean>('dashboard.synced', () => readUrlViewFlagDefault('ts'));
  const [panelWins, setPanelWins] = usePageViewState<Record<string, [number, number] | null>>('dashboard.panelWins', () => ({}));
  // 面板独立时间段的粒度戳（本轮体检补）：panelWins 存的是时间桶下标，只在写入
  // 时的粒度下有意义——用户切去别的页面换了粒度再回来，旧下标会被新粒度错读，
  // 面板静默显示错误时间段。写 panelWins 一律走 commitPanelWins（同步盖当前
  // 粒度戳）；戳对不上时整体回落共享时间段（下方校验）
  const [panelWinsGran, setPanelWinsGran] = usePageViewState<string>('dashboard.panelWinsGran', () => state.granularity);
  const commitPanelWins = (
    v: Record<string, [number, number] | null> | ((p: Record<string, [number, number] | null>) => Record<string, [number, number] | null>),
  ): void => {
    setPanelWins(v);
    setPanelWinsGran(state.granularity);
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
  const [drill, setDrill] = useState<DrillInfo | null>(null);
  // 大促档期（第七十七轮起默认关）。2026-12-02 起会话态：品牌分列视图的 ⋮ 菜单也有这一项、
  // 读同一个键——两种显示模式的工具行是同一套功能（Eason），切显示模式时开着的设置跟着走
  const [promoBandsOn, setPromoBandsOn] = usePageViewState<boolean>('dashboard.promoBandsOn', () => false);
  // offer 权益显隐：关 = 不画徽章、浮窗不出权益行（第七十七轮起默认关）。2026-12-04 审计 B-28 起会话态：
  // 同一组的「大促档期」「缺周沿用」「价格变化提醒」都是会话态，只有它切页就回默认
  const [offersOn, setOffersOn] = usePageViewState<boolean>('dashboard.offersOn', () => false);
  // 价格变化提醒（最高/最低价标注已删，本轮 Eason）：null=关；阈值=小数
  //（0.05=5%），滑杆 0~15% 连贯可调（0.5 步进）；启用时 ⋯ 按钮带蓝点提示。
  // 2026-12-02 起会话态（品牌分列视图共用同一份）；usePageViewState 的 null 默认值只放行
  // 对象，阈值包在 { at } 里存
  const [changeMarkState, setChangeMarkState] = usePageViewState<{ at: number | null }>('dashboard.changeThreshold', () => ({ at: null }));
  const changeThreshold = changeMarkState.at;
  const setChangeThreshold = (v: number | null): void => setChangeMarkState({ at: v });
  // 多平台对比由筛选栏下方的呈现切换驱动（chartContent，会话保留）。
  // 进入该视图时默认落在已选产品里的主品上（compareInit）。
  const { priceSubview, setPriceSubview } = useChartContent();
  const compareTab = priceSubview === 'platforms';
  const [compareInit, setCompareInit] = useState<{ modelId: string; romram: string } | null>(null);

  // 时点摘要：入口在工具行 ⋯ 内，默认收起，不持久化
  const [pointPanelOpen, setPointPanelOpen] = useState(false);
  const compareEntered = useRef(false);
  useEffect(() => {
    if (compareTab && !compareEntered.current) {
      setPointPanelOpen(false);
      const main = effMains.find((c) => c.main)?.main ?? null;
      setCompareInit(main ? { modelId: main.modelId, romram: main.romram } : null);
    } else if (!compareTab && compareEntered.current) {
      writeUrlPatch({ pcp: null, pcs: null, pch: null });
    }
    compareEntered.current = compareTab;
  }, [compareTab, effMains]);
  // 齿轮弹层视图开关（第五十四轮追补上提到本层）：分离模式下由常驻工具行
  // 统一写，主图与全部分离面板同值（此前是各 Chart 实例内部状态，互相不同步）。
  // 第一百九十二轮：改会话态——与 Y 轴设置同批，切看板不再被清
  const [showYTicks, setShowYTicks] = usePageViewState<boolean>('dashboard.showYTicks', () => true); // Y 刻度线（第九十一轮恢复；默认开）
  // 价格档位带开关（第一百九十三轮，Eason）：与 Y 刻度线独立；第196轮整改2默认值
  // 翻转为关——Y 轴默认只显示刻度标签，档位带经齿轮「显示设置」打开（开关保留）
  const [showTiers, setShowTiers] = usePageViewState<boolean>('dashboard.showTiers', () => false);
  // 分图 Y 轴拉齐（2026-12-03 Eason）：默认拉齐（各分图共用同一价格刻度，避免窄范围卡片把轻微波动放大成“暴涨”）；
  // 可在设置齿轮中取消勾选改为逐面板独立自适应。会话态跨页保留
  const [yAlign, setYAlign] = usePageViewState<boolean>('dashboard.yAlign', () => readUrlViewFlagDefault('ys'));
  // 折线形态（第五十四轮追补③）：曾为 auto=按粒度自适应（周=阶梯 / 月季=平滑）。
  // 2026-11-26 Eason：默认改 smooth = 圆滑曲线（与量价页同默认）。
  // 2026-11-28 Eason：自适应档退役、切换上主屏——任何粒度缺省平滑；旧会话存着的 'auto'
  // 读出即归一为平滑（存储边界上的历史值，类型仍按 LineShapeChoice 标注）
  const [lineShapePref, setLineShape] = usePageViewState<LineShapeChoice>('dashboard.lineShape', () => 'smooth');
  const lineShape = normalizeLineShape(lineShapePref);
  // 缺周沿用（2026-11-28 Eason）：中间只缺一周的缺口按上一周价格画平（沿用周空心点、
  // 悬停卡标「沿用」；只进画线层，不进任何派生计算）。缺省关；会话态跨页保留
  // 缺周沿用（2026-12-10 Eason：默认打开，并在按钮上带清晰释义）
  const [carryGapOn, setCarryGapOn] = usePageViewState<boolean>('dashboard.carryGap', () => readUrlViewFlagDefault('cf'));
  useLayoutEffect(() => {
    const seeds = consumeUrlViewFlagOverrides();
    if (!seeds) return;
    if (seeds.cfFalse) setCarryGapOn(false);
    if (seeds.tsFalse) setSynced(false);
    if (seeds.ysFalse) setYAlign(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => dismissLegendToast(), []);
  // 价格显示（第一百一十四轮，评审）：精简 = 每系列仅最高/最低/最新三价直标（默认）；
  // 详细 = 现行全量标签口径。价格看板合并/分离两模式同值；会话态跨页保留（192 轮）
  const [labelMode, setLabelMode] = usePageViewState<'detail' | 'compact'>('dashboard.labelMode', () => 'compact');
  // 悬停小页签比率：默认周环比；「页签显示」在工具行 ⋯ 内；会话态跨页保留（192 轮）
  const [tipMode, setTipMode] = usePageViewState<'discount' | 'wow'>('dashboard.tipMode', () => 'wow');
  // 量层（第196轮整改5，Eason 领导要求）：默认关；开启 = 价格绘图区下方叠销量带
  // （柱|面积两模式，柱视觉与量价页 VolumeBars 同源）。会话态跨页保留（与 Y 轴设置同约定）
  const [volumeOn, setVolumeOn] = usePageViewState<boolean>('dashboard.volumeOn', () => false);
  // 销毛率小卡开关（2026-11-17 Eason「量旁边加一个销毛率的按钮」）：控制悬停浮层
  // 上方「销毛率」迷你卡显隐；1.0 默认关，可在 ⋯ 手动开启（会话态与量开关同约定）
  const [marginOn, setMarginOn] = usePageViewState<boolean>('dashboard.marginOn', () => false);
  const [volumeMode, setVolumeMode] = usePageViewState<'bar' | 'area'>('dashboard.volumeMode', () => 'bar');
  // 第一百一十五轮：顶部图例带悬停的产品——合并图单键；分离模式记录面板 + 系列
  //（悬停只作用于本图：高亮该系列 + 对标映射，其余降透明，图内起点画指引虚线）
  const [legendHoverKey, setLegendHoverKey] = useState<string | null>(null);
  // ---- 区间量尺（2026-11-06 Eason 拍板）：图内拖选 + 读数方式（区间极差/区间涨跌）。
  //      选区 = 全量桶下标（各图按自己的查看窗口换算）；分离面板共用一个选区。
  //      读数方式 = 会话态跨页保留 ----
  const [brushRange, setBrushRange] = useState<[number, number] | null>(null);
  const [panelBrushes, setPanelBrushes] = useState<Record<string, [number, number] | null>>({});
  const panelBrushesRef = useRef(panelBrushes);
  panelBrushesRef.current = panelBrushes;
  const [lastBrushPanel, setLastBrushPanel] = useState<string | null>(null);
  // 2026-12-10 Eason：时间段分析同步与轴同步（查看时间窗口同步）彻底解耦，跨产品组/品牌视图共用会话态
  const [rangeSynced, setRangeSynced] = usePageViewState<boolean>('dashboard.rangeSync', () => true);
  // 时间同步开启且当前没有任何活跃框选（含切视图卸载重挂 / 刷新恢复 / 框选清空）时，自动对齐区间同步为 true，防止静默失步
  useLayoutEffect(() => {
    if (
      synced &&
      !rangeSynced &&
      brushRange == null &&
      Object.values(panelBrushes).every((v) => v == null)
    ) {
      setRangeSynced(true);
    }
  }, [synced, rangeSynced, brushRange, panelBrushes, setRangeSynced]);
  const [rangeMode, setRangeMode] = usePageViewState<RangeMode>('dashboard.rangeMode', () => 'extreme');
  const [panelRangeModes, setPanelRangeModes] = useState<Record<string, RangeMode>>({});
  const [panelLegendHover, setPanelLegendHover] = useState<{ panel: string; key: string } | null>(null);
  const [gearOpen, setGearOpen] = useState(false);
  const carryAvailable = state.granularity === 'week' && state.priceTypes.discounted;
  const carryDisabledReason = !state.priceTypes.discounted
    ? '仅在显示折后价时支持缺周沿用（RRP 参照线不沿用）'
    : '仅周粒度支持缺周沿用';

  // §5.6/§6.6：切换产品/价格类型/币种 → 滑杆倍率复位 ×1（保持图例显隐/只看与隐藏对比品，与分列视图对齐）。
  // 只在键相对「上次见到的值」变化时复位。挂载时键总会算出来，若无条件 setSliderScale(1)
  // 会把会话里恢复的每格高度覆写成 1。布尔首跑守卫在开发模式双调用 effect 时会失效。
  const yAxisResetKey = useMemo(
    () => JSON.stringify([effMains, state.priceTypes, state.currency]),
    [effMains, state.priceTypes, state.currency],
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
  // 国家/产业/产品组选品结构变化时清理图例隐藏态，切换 RRP 或 USD/本币不清空
  const mainsSelResetKey = useMemo(
    () => JSON.stringify([state.countryCode, state.industry, effMains]),
    [state.countryCode, state.industry, effMains],
  );
  const mainsSelSeenRef = useRef<string | null>(null);
  useEffect(() => {
    if (mainsSelSeenRef.current === null || mainsSelSeenRef.current === mainsSelResetKey) {
      mainsSelSeenRef.current = mainsSelResetKey;
      return;
    }
    mainsSelSeenRef.current = mainsSelResetKey;
    setHiddenKeys(new Set());
  }, [mainsSelResetKey]);
  // 国家 / 产业 / 全局平台切换时清理分图独立窗口与区间框选，防止跨口径残留旧下标
  const scopePlatformSig = useMemo(
    () => `${state.countryCode}|${state.industry}|${JSON.stringify(stablePlatform)}`,
    [state.countryCode, state.industry, stablePlatform],
  );
  const scopePlatformSeenRef = useRef<string | null>(null);
  useEffect(() => {
    if (scopePlatformSeenRef.current === null || scopePlatformSeenRef.current === scopePlatformSig) {
      scopePlatformSeenRef.current = scopePlatformSig;
      return;
    }
    scopePlatformSeenRef.current = scopePlatformSig;
    commitPanelWins({});
    panelBrushesRef.current = {};
    setPanelBrushes({});
    setLastBrushPanel(null);
    setBrushRange(null);
    if (synced && !rangeSynced) setRangeSynced(true);
    setSplitHoverIdx(null);
    setPanelHoverIdxs({});
    crosshairYBusRef.current.emit(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopePlatformSig]);

  // §6.5 联动：粒度切换 → 窗口端点对齐新粒度桶边界（保持同一时间跨度）；
  // 面板独立窗口按桶号失义，一并回落共享窗口
  const granRef = useRef(state.granularity);
  useLayoutEffect(() => {
    if (granRef.current === state.granularity) return;
    const prev = granRef.current;
    granRef.current = state.granularity;
    setWindowIdsRaw((ids) => (ids ? convertWindowIds(ids, prev, state.granularity) : null));
    setWindowIdsGran(state.granularity); // 页内换算后窗口仍有效，直接盖新粒度戳
    commitPanelWins({}); // 独立时间段按桶号失义，回落共享时间段并盖新粒度戳
  }, [state.granularity]);
  // 面板独立时间段跨粒度自愈（本轮体检）：粒度戳与当前粒度对不上（用户在别的
  // 页面换了粒度再回来，或页内换粒度后戳未跟上）→ 旧下标按新粒度解释会让面板
  // 静默显示错误时间段——整体回落共享时间段并把戳对齐当前粒度。用布局 effect：
  // 回落在首帧绘制前完成，不露错位的一闪
  useLayoutEffect(() => {
    if (panelWinsGran === state.granularity) return;
    setPanelWins({});
    setPanelWinsGran(state.granularity);
  }, [panelWinsGran, state.granularity, setPanelWins, setPanelWinsGran]);
  // 查看窗口跨粒度自愈（2026-11-01 审查 P1）：粒度戳与当前粒度对不上（用户在别的
  // 页面换了粒度再回来）→ 旧桶 id 被新粒度字符串序兜底错读——复位为整个筛选范围。
  // 用布局 effect：回落在首帧绘制前完成，不露错位的一闪。
  // 仅挂载期判定一次（2026-11-29 审计修复回归时发现）：挂载后的粒度变化走上方 §6.5 的
  // 换算（保持时间跨度）并盖新戳；此前依赖是全量的，页内切粒度时本 effect 与换算 effect 在
  // 同一次提交里先后执行——本 effect 拿到的还是旧闭包里的戳，随即把刚换算好的窗口复位成
  // 整段（真机：收窄到 W43–W46 后切月粒度，窗口变回整个范围）。量价页 P2-27 同一做法
  useLayoutEffect(() => {
    if (windowIdsGran === state.granularity) return;
    setWindowIdsRaw(null);
    setWindowIdsGran(state.granularity);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- 取数：useFilters().state → SeriesQuery → buildSeries（§7.3 唯一口径） ----
  // 按数据全集取数（内存小数据集，成本可忽略）：跨度/自适应范围、窗口边缘续接
  // 都要看范围外的邻点；当前选区决定图上可见的数据段。
  const [dataStart, dataEnd] = useMemo(() => dataBucketRange(state.granularity), [state.granularity, configVersion]);

  const query: SeriesQuery = useMemo(
    () => ({
      // isOwn 由数据层按型号事实判定（华为产品恒真）；主分析/对比是角色，
      // 图上不因角色改样式（第一百一十七轮）。
      // 第196轮复检整改3：每组 platform = 全局平台（state.platform），每线
      // sel.platform 覆写不参与取数（与量价页全局化同款口径）。
      groups: [...mainSels, ...compareSels].map((g) => ({ ...g, isOwn: false, platform: stablePlatform })),
      granularity: state.granularity,
      startBucket: dataStart,
      endBucket: dataEnd,
      currency: state.currency,
      agg: state.agg,
      scope: { countryCode: state.countryCode, industry: state.industry },
    }),
    [mainSels, compareSels, stablePlatform, state.platform, state.granularity, dataStart, dataEnd, state.currency, state.agg, state.countryCode, state.industry],
  );

  // 取数异常 ≠ 空态（第一百八十五轮，外部 UX 审计）：异常不再静默回落空数组
  // 伪装「暂无数据」，failed 标记随结果上交，渲染层改显「数据加载异常」
  const allSeriesRes = useMemo<{ series: Series[]; failed: boolean }>(() => {
    if (query.groups.length === 0) return { series: [], failed: false };
    try {
      return { series: buildSeries(query), failed: false };
    } catch {
      return { series: [], failed: true };
    }
  }, [query, configVersion]);
  const allSeries = allSeriesRes.series;
  // 全集桶 = 桶枚举基准（自适应跨度、窗口下标、边缘续接都基于全集下标空间）
  const buckets: Bucket[] = useMemo(
    () => enumerateBuckets(state.granularity, dataStart, dataEnd),
    [state.granularity, dataStart, dataEnd, configVersion],
  );
  // 桶 id 序（面板时间轴的全域刻度输入，与 buckets 同序）
  const bucketIds = useMemo(() => buckets.map((b) => b.id), [buckets]);

  // ---- 默认时间窗口（2026-11-13 Eason 时间筛选单值化，取代自动全程跨度）：
  // 跟随态（adaptive 默认开）= 所选产品跨度末端向前取 N 桶（周12/月6/季4）——
  // 选完产品图表默认只展示近期窗口；更早历史靠底部时间拖块左拉（拖动即固定范围）。
  // 范围变化时窗口复位为整个范围。即使新增产品落在原有跨度内，也要重新套用一次
  // 默认窗口（例如从总览聚焦周进入后，清除局部窗口）。
  // 手动固定（拖块/单值选择器置 adaptive=false）后不再跟随；口径切换/重置视图回默认。
  // 注意本 effect 声明在 granRef 联动之后：粒度切换时先换桶、默认窗口随后覆盖。
  const span = useMemo(() => seriesSpanRange(allSeries), [allSeries]);
  const tailBounds = useMemo(
    () => (state.adaptive ? tailDefaultRange(buckets, span, state.granularity) : null),
    [state.adaptive, buckets, span, state.granularity],
  );
  const selectedProductKey = useMemo(
    () => JSON.stringify([
      mainSels.map(({ modelId, romram }) => `${modelId}|${romram}`).sort(),
      compareSels.map(({ modelId, romram }) => `${modelId}|${romram}`).sort(),
    ]),
    [mainSels, compareSels],
  );
  const tailKey = tailBounds
    ? `${state.granularity}|${tailBounds[0]}|${tailBounds[1]}|${selectedProductKey}`
    : '';
  const tailAppliedRef = useRef('');
  // 本轮（视图态跨页保留）：挂载首跑若范围已与默认窗口一致（会话态恢复场景，
  // rangeStart/End 已持久化）则不复位窗口——切页返回时持久化恢复的 windowIds
  // 不被默认窗口重套清掉；范围确有变化（如从总览换国进入）仍按原样复位
  const tailMountedRef = useRef(false);
  useLayoutEffect(() => {
    if (!tailBounds) {
      tailAppliedRef.current = '';
      return;
    }
    if (tailAppliedRef.current === tailKey) return;
    // 默认窗口 = 顶部所选全部产品（主品 + 对比产品）跨度的近段；量价页同一口径
    // （flatSelections 合并图取数），两页往返范围不再抖动。
    // 端点不一致就重套，不因现范围仍盖住一部分数据就沿用旧跨度。
    // 挂载时端点已经一致：保留会话里的查看窗口。范围若变化，先同步 rangeWatch 基线，
    // 避免紧随其后的 rangeWatch 清掉挂载焦点周刚设的查看窗口。
    tailAppliedRef.current = tailKey;
    const rangeUnchanged = state.rangeStart === tailBounds[0] && state.rangeEnd === tailBounds[1];
    if (!rangeUnchanged) {
      actions.set({ rangeStart: tailBounds[0], rangeEnd: tailBounds[1] });
      rangeWatchRef.current = { gran: state.granularity, key: `${tailBounds[0]}|${tailBounds[1]}` };
    }
    if (tailMountedRef.current || !rangeUnchanged) {
      commitWindowIds(null); // 窗口复位 = 整个默认窗口范围
      commitPanelWins({}); // 默认窗口重算 → 面板独立窗口一并回落共享窗口
    }
    tailMountedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tailKey]);

  // 面板集合变化（选择浮窗增删卡）→ 独立窗口失义，整体回落共享窗口。只在键集「相对上次
  // 见到的值」变化、或会话里恢复的独立窗口含已不存在的面板时回落（2026-12-04 审计 B-06）：
  // 此前挂载时无条件清空，把刚从会话态读回的独立窗口覆盖成 {}——「会话态跨页保留」不成立
  const panelKeysKey = useMemo(() => JSON.stringify(effMains.map((c) => c.id)), [effMains]);
  const panelKeysSeenRef = useRef<string | null>(null);
  useEffect(() => {
    const live = new Set(JSON.parse(panelKeysKey) as string[]);
    const changed = panelKeysSeenRef.current !== null && panelKeysSeenRef.current !== panelKeysKey;
    const orphan = Object.keys(panelWins).some((k) => !live.has(k));
    panelKeysSeenRef.current = panelKeysKey;
    if (changed || orphan) commitPanelWins({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelKeysKey]);

  // 第一百三十一轮波2：时间筛选器上移顶部筛选条后，改范围不再经过本组件——
  // 顶部时间簇手动选段（或页外改动）时查看窗口整体复位为新范围（原
  // onRangeFilterChange 的 setWindowIds(null) 语义随迁）。粒度切换不触发：
  // 范围端点随换粒度换算，窗口已按跨度对齐新桶（上方 granRef 联动）。
  const rangeWatchRef = useRef({ gran: state.granularity, key: `${state.rangeStart}|${state.rangeEnd}` });
  useEffect(() => {
    const prev = rangeWatchRef.current;
    const key = `${state.rangeStart}|${state.rangeEnd}`;
    if (prev.gran === state.granularity && prev.key === key) return;
    rangeWatchRef.current = { gran: state.granularity, key };
    commitPanelWins({});
    panelBrushesRef.current = {};
    setPanelBrushes({});
    setLastBrushPanel(null);
    setBrushRange(null);
    if (synced && !rangeSynced) setRangeSynced(true);
    if (prev.gran !== state.granularity) return; // 换粒度：窗口已按跨度换桶
    commitWindowIds(null); // 范围在图外被改 → 窗口复位为整个新范围
  }, [state.granularity, state.rangeStart, state.rangeEnd]);

  // 顶部时间筛选器（单值最晚时间）+ 底部拖块共同决定筛选范围 [rangeStart, rangeEnd]；
  // 查看窗口（焦点周下钻）仍可在筛选范围内临时缩放，筛选范围一变即复位。
  const filterBounds = useMemo<[number, number]>(() => {
    const indexOf = (id: string, fallback: number): number => {
      const i = buckets.findIndex((b) => b.id === id);
      return i >= 0 ? i : fallback;
    };
    const start = indexOf(state.rangeStart, 0);
    const end = indexOf(state.rangeEnd, Math.max(0, buckets.length - 1));
    return start <= end ? [start, end] : [end, start];
  }, [buckets, state.rangeStart, state.rangeEnd]);

  // 从总览带入焦点周时 windowIds 可暂时缩小可见段；刷选后回到完整选区。
  // 窄屏默认收窄（第一百九十轮，外部 UX 审计落地 P1-5）：窄视口 + 周粒度 + 用户
  // 未手动设过窗口时，默认可见段取筛选范围末端 12 个周桶——一屏周次过多点距过密，
  // 先看最近一段；宽屏 / 月季粒度 / 手动窗口行为与现状完全一致（windowIds 不因此
  // 落库，纯渲染期默认值，拖动刷选才真正写入）
  const narrowViewport = useNarrowViewport();
  const [stackPointPanel, setStackPointPanel] = useState(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && (window.matchMedia('(max-width: 900px)')?.matches ?? false),
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 900px)');
    if (!mq || typeof mq.addEventListener !== 'function') return;
    const onChange = (): void => setStackPointPanel(mq.matches);
    setStackPointPanel(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const pointPanelStacked = narrowViewport || stackPointPanel;
  const win = useMemo(
    () =>
      normalizeWindow(
        buckets,
        windowIds ??
          (narrowViewport && state.granularity === 'week' && state.adaptive
            ? tailWindowIds(bucketIds.slice(filterBounds[0], filterBounds[1] + 1), NARROW_DEFAULT_BUCKETS)
            : null),
        compareTab && windowIds ? undefined : [state.rangeStart, state.rangeEnd],
      ),
    [buckets, windowIds, narrowViewport, state.granularity, state.adaptive, bucketIds, filterBounds, compareTab, state.rangeStart, state.rangeEnd],
  );
  // §6.5 窗口内所有桶压满绘图宽度（重采样重绘，无横向滚动条）
  // 第十三轮：edgeStart/edgeEnd = 边缘点在窗口外 2 周内仍有数据（该点非真实开头/截止，
  // 图上画灰色续接短线；右缘为最新时间时无续接 → 按真实截止处理）
  const visSeries: Series[] = useMemo(() => sliceSeriesWindow(allSeries, win.s, win.e), [allSeries, win.s, win.e]);

  // 图例可见系列：声明下移至 cappedVisSeries 之后（见 splitActive 段）

  const toggleLegend = (key: string): void => {
    setHiddenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // ---- 分离显示（第一百一十七轮定版）：分离与否由主分析卡数决定——
  // ≥2 张卡默认分离（每面板 = 一张卡：型号全部配置线 + 它自己的对比线），
  // 单卡合并成图；手动开关与「折线超限强制分离」退役（配额已在选择时收口，
  // 图上永远装得下）。面板顺序 = 卡序（选择面板内拖拽），页内把手拖拽仍可覆盖。
  // 第一百二十三轮⑥（宽容合并）：≥2 组默认分图但可切回一张图（单产品多型号等
  // 用户认为该合并的场景）。2026-11-27 取消合并 16 线上限：合并恒可用（原超限置灰
  // 「合并」、选区变化致超限自动回落分图的逻辑退役——不自动减少、不强制切图）；
  // 线多时的可读性由图例搜索 / 隔离 / 主动隐藏（LegendTools）承担。mergeView 会话态
  // 跨页保留（P1-5，见下方 usePageViewState 声明）。
  const multiCards = effMains.length >= 2;
  // 合并/分图选择：会话态跨页保留（P1-5）——切页返回保持上次选择
  const { mergeView, onOpenChange: setPickerOpen } = useSlotUi();
  const splitActive = multiCards && !mergeView;
  // 从多平台对比回到多产品对比（2026-11-29 审计修复 P2-28）：多平台对比的底部拖块改的是
  // 查看窗口而不是筛选范围。主图是合并态时没有任何控件反映查看窗口——图停在收窄的时间段，
  // 底下拖块却仍显示整段筛选范围。此时把查看窗口复位为整个筛选范围；分离态有面板时间轴
  // 反映查看窗口，保留。布局 effect：回落在首帧绘制前完成，不露收窄图的一闪
  const wasCompareTabRef = useRef(compareTab);
  useLayoutEffect(() => {
    const was = wasCompareTabRef.current;
    wasCompareTabRef.current = compareTab;
    if (was && !compareTab && !splitActive) commitWindowIds(null);
    // splitActive 只在 compareTab 翻转的那一次读取；它单独变化（页内切合并 / 分图）不复位
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareTab]);
  // 图例取消选中的系列不画线、不占名称带；Y 轴自适应随之收缩，图例与促销表仍保留全集。
  const chartSeries: Series[] = useMemo(
    () => visSeries.filter((s) => !hiddenKeys.has(s.key)),
    [visSeries, hiddenKeys],
  );
  // 第110轮（评审）：分离模式跨图参考线——任一面板悬停的时间列下标共享给全部面板，
  // 其余面板在同一时间列画 1px 虚线；任意面板移出即清空。
  // 独立查看时间下面板窗口不同、下标失义：只亮悬停面板自己（panelHoverIdxs 按面板记）
  const [splitHoverIdx, setSplitHoverIdx] = useState<number | null>(null);
  const [panelHoverIdxs, setPanelHoverIdxs] = useState<Record<string, number | null>>({});
  // 2026-11-12 Eason：价格走势默认不开启「Y 轴自动压缩」——第192轮的多卡自动
  // 开启闩（multiCards 首现强制 setYCompress(true)）退役；yCompress 保持默认关，
  // 需要时在 Y 轴设置里手动开。
  // 面板顺序（第七十九轮：卡片上边线拖移把手拖拽换位；2026-12-02 第六轮 E6：补常显
  // 「‹ ›」换位按钮。顺序改会话态跨页保留、可重置——与显隐同一机制）
  const [panelOrder, setPanelOrder] = usePageViewState<string[]>('dashboard.panelOrder', () => []); // 面板 key 序；空 = own 序
  // 面板显隐（第六轮 E6）：每张面板可一键隐藏 / 恢复；至少保留一张可见（最后一张不可隐藏）
  const [hiddenPanels, setHiddenPanels] = usePageViewState<string[]>('dashboard.panelHidden', () => []);
  const panelData = useMemo(() => {
    if (!splitActive) return [];
    // 第一百一十七轮：面板 = 主分析卡直接展开（配置线 + 本卡对比线）——
    // 矩阵映射在选择时已算进卡的对比区，渲染层不再做映射/回退/截断。
    return effMains.map((card) => {
      let series: Series[] = [];
      // 第一百八十五轮（外部 UX 审计）：面板取数异常 ≠ 空态，failed 标记随面板上交
      let failed = false;
      try {
        series = buildSeries({
          // 第196轮复检整改3：每组 platform = 全局平台（与合并图同口径，每线覆写不参与）
          groups: [...(card.main ? [card.main] : []), ...card.compares].map((g) => ({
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
        });
      } catch {
        failed = true;
      }
      return { key: card.id, card, series, failed };
    });
  }, [splitActive, effMains, stablePlatform, state.platform, state.granularity, dataStart, dataEnd, state.currency, state.agg, state.countryCode, state.industry, configVersion]);

  // 各面板生效窗口：同步 = 全面板共用共享窗口；独立 = 面板自己的窗口
  //（未单独调整过回落共享窗口，越界钳回可调全域并保住最小窗口跨度）。
  // 2026-12-03 Eason「条的左边界应该是最早周」：可调全域 = 数据全集（不再是筛选范围）——独立态的
  // 面板窗口可以拉到筛选范围之前，不被钳回 rangeStart
  const fullBounds = useMemo<[number, number]>(() => [0, Math.max(0, buckets.length - 1)], [buckets.length]);
  const effWins = useMemo(() => {
    const m: Record<string, [number, number]> = {};
    for (const p of panelData) {
      m[p.key] = synced
        ? [win.s, win.e]
        : normalizePanelWindow(panelWins[p.key] ?? null, win.s, win.e, fullBounds[0], fullBounds[1]);
    }
    return m;
  }, [panelData, synced, panelWins, win.s, win.e, fullBounds]);

  // S1 双同步模型（2026-12-12 Eason 拍板）：「时间同步」统一联动横轴时间窗与区间框选；
  // 开→关 = 时间窗与区间框选一并复制到各卡独立维护；关→开 = 全部回落共享时间窗与窗口内最近区间框选（屏外幽灵选区丢弃）。
  const toggleTimeSync = (): void => {
    if (synced) {
      if (win.e - win.s + 1 < MIN_WINDOW) {
        commitPanelWins({});
      } else {
        commitPanelWins((prev) => {
          const next = { ...prev };
          for (const p of panelData) next[p.key] = [win.s, win.e];
          return next;
        });
      }
      if (rangeSynced) {
        if (brushRange) {
          const nextBrushes: Record<string, [number, number] | null> = {};
          for (const p of panelData) nextBrushes[p.key] = [...brushRange];
          setPanelBrushes(nextBrushes);
          setLastBrushPanel(panelData[0]?.key ?? null);
          setBrushRange(null);
        }
        setRangeSynced(false);
      }
    } else {
      commitPanelWins({});
      if (!rangeSynced) {
        const rawCandidate =
          (lastBrushPanel && !hiddenPanels.includes(lastBrushPanel) ? panelBrushes[lastBrushPanel] : null) ??
          (activePanelKey && !hiddenPanels.includes(activePanelKey) ? panelBrushes[activePanelKey] : null) ??
          panelData
            .filter((p) => !hiddenPanels.includes(p.key))
            .map((p) => panelBrushes[p.key])
            .find((r): r is [number, number] => r != null) ??
          Object.values(panelBrushes).find((r): r is [number, number] => r != null) ??
          null;
        const candidateBrush =
          rawCandidate && Math.max(rawCandidate[0], win.s) <= Math.min(rawCandidate[1], win.e)
            ? rawCandidate
            : null;
        setPanelBrushes({});
        setLastBrushPanel(null);
        setBrushRange(candidateBrush ? [candidateBrush[0], candidateBrush[1]] : null);
        setRangeSynced(true);
      }
    }
    setSynced(!synced);
    setSplitHoverIdx(null);
    setPanelHoverIdxs({});
    crosshairYBusRef.current.emit(null);
  };

  // 「时间段分析同步」开关（2026-12-10 Eason）：专门控制多图区间框选是否联动，与轴同步彻底解耦。
  // 开→关 = 将当前共享框选复制到各面板独立维护；关→开 = 将最近框选的面板区间同步到全部面板。
  const toggleRangeSynced = (): void => {
    if (rangeSynced) {
      if (brushRange) {
        const nextBrushes: Record<string, [number, number] | null> = {};
        for (const p of panelData) nextBrushes[p.key] = [...brushRange];
        setPanelBrushes(nextBrushes);
        setLastBrushPanel(panelData[0]?.key ?? null);
        setBrushRange(null);
      }
      setRangeSynced(false);
    } else {
      const candidateBrush =
        (lastBrushPanel && !hiddenPanels.includes(lastBrushPanel) ? panelBrushes[lastBrushPanel] : null) ??
        (activePanelKey && !hiddenPanels.includes(activePanelKey) ? panelBrushes[activePanelKey] : null) ??
        panelData
          .filter((p) => !hiddenPanels.includes(p.key))
          .map((p) => panelBrushes[p.key])
          .find((r): r is [number, number] => r != null) ??
        Object.values(panelBrushes).find((r): r is [number, number] => r != null) ??
        null;
      setPanelBrushes({});
      setLastBrushPanel(null);
      setBrushRange(candidateBrush ? [candidateBrush[0], candidateBrush[1]] : null);
      setRangeSynced(true);
    }
  };

  /** 单张面板底部卡片独立切换「区间极差 / 区间涨跌」（2026-12-10 Eason：各图底部卡片分别控制不同图的展示） */
  const setPanelRangeMode = (key: string, nextMode: RangeMode): void => {
    setPanelRangeModes((prev) => {
      const next: Record<string, RangeMode> = { ...prev };
      for (const p of panelData) {
        if (!(p.key in next)) next[p.key] = rangeMode;
      }
      next[key] = nextMode;
      return next;
    });
    setRangeMode(nextMode);
  };

  // 面板窗口切片（复用 helpers.sliceSeriesWindow）；独立模式下各面板按各自生效窗口切
  const panelViews = useMemo(
    () =>
      panelData.map((p) => {
        const [ps, pe] = effWins[p.key] ?? [win.s, win.e];
        const all = sliceSeriesWindow(p.series, ps, pe); // 全量（含被图例页签屏蔽的系列，页签要能恢复显示）
        return { ...p, all, vis: all.filter((x) => !hiddenKeys.has(x.key)) };
      }),
    [panelData, effWins, hiddenKeys, win.s, win.e],
  );

  // 图例工具的数据与悬停（2026-11-27）：合并 = 窗口内全部系列；分离 = 各面板系列并集
  //（含被图例隐藏者——隐藏的条目要能在清单里恢复）。悬停按系列所在视图分发：
  // 合并走 legendHoverKey；分离按面板记 { panel, key }（面板图例悬停同一通道）
  // 分离 = 各面板系列并集，按系列 key + 次级 skuIds 去重（同组复用竞品不重复计数，不同次级规格不被吞）
  const legendSeries: Series[] = useMemo(() => {
    if (!splitActive) return visSeries;
    const seen = new Set<string>();
    const out: Series[] = [];
    for (const p of panelViews) {
      for (const s of p.all) {
        const dedupeKey = s.skuIds.length > 0 ? `${s.key}@${[...s.skuIds].sort().join('+')}` : s.key;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        out.push(s);
      }
    }
    return out;
  }, [splitActive, panelViews, visSeries]);
  const legendHover = useCallback(
    (key: string | null, sectionKey?: string | null): void => {
      if (key == null) {
        setLegendHoverKey(null);
        setPanelLegendHover(null);
        return;
      }
      if (splitActive) {
        const owner = (sectionKey ? panelViews.find((p) => p.key === sectionKey) : undefined)
          ?? panelViews.find((p) => p.all.some((x) => x.key === key));
        setPanelLegendHover(owner ? { panel: owner.key, key } : null);
      } else {
        setLegendHoverKey(key);
      }
    },
    [splitActive, panelViews],
  );

  // 展示顺序：面板重排直接同步回 state.mains（保证图表、时点摘要、合并明细表、选品器与 URL 一致）；
  // panelOrder 作为受控桩测试与会话回退层，外部 mains 顺序变更后自动清零
  const effMainsOrderSig = effMains.map((c) => c.id).join('|');
  const effMainsOrderSeenRef = useRef(effMainsOrderSig);
  useEffect(() => {
    if (effMainsOrderSeenRef.current === effMainsOrderSig) return;
    effMainsOrderSeenRef.current = effMainsOrderSig;
    if (panelOrder.length > 0) setPanelOrder([]);
  }, [effMainsOrderSig, panelOrder.length, setPanelOrder]);

  const orderedCards = useMemo(() => {
    if (panelOrder.length === 0) return effMains;
    const idx = (k: string) => {
      const i = panelOrder.indexOf(k);
      return i === -1 ? 999 : i;
    };
    return [...effMains].sort((a, b) => idx(a.id) - idx(b.id));
  }, [effMains, panelOrder]);

  const orderedPanels = useMemo(() => {
    if (panelOrder.length === 0) return panelViews;
    const idx = (k: string) => {
      const i = panelOrder.indexOf(k);
      return i === -1 ? 999 : i;
    };
    return [...panelViews].sort((a, b) => idx(a.key) - idx(b.key));
  }, [panelViews, panelOrder]);

  const applyOrderedPanelKeys = useCallback(
    (orderedKeys: string[]): void => {
      setPanelOrder(orderedKeys);
      const rank = new Map(orderedKeys.map((k, i) => [k, i] as const));
      const nextMains = [...effMains].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
      if (!nextMains.every((c, i) => c.id === effMains[i]?.id)) {
        actions.setMains(nextMains);
      }
    },
    [effMains, actions, setPanelOrder],
  );
  // 面板集合变化（删卡 / 换选品）后，隐藏记录与顺序表只保留当前还存在的面板键（2026-12-04 审计 B-05）：
  // 此前删掉的卡仍被计进「显示全部（N 张已隐藏）」；换选品后旧键残留，新选品只有那一列时会被旧记录
  // 判成「已隐藏」——靠兜底才显示出来，眼睛按钮因「只剩一列」被禁用
  const panelKeysSig = useMemo(
    () => JSON.stringify(splitActive ? panelViews.map((p) => p.key) : effMains.map((c) => c.id)),
    [splitActive, panelViews, effMains],
  );
  useEffect(() => {
    if (mergeView) return;
    const live = new Set(JSON.parse(panelKeysSig) as string[]);
    setHiddenPanels((prev) =>
      live.size <= 1 ? (prev.length ? [] : prev) : prev.every((k) => live.has(k)) ? prev : prev.filter((k) => live.has(k)),
    );
    setPanelOrder((prev) => (prev.every((k) => live.has(k)) ? prev : prev.filter((k) => live.has(k))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergeView, panelKeysSig]);
  // 至少一张可见与状态对齐（2026-12-04 审计 B-07）：换选品后只剩的那张正好带着旧隐藏记录时，
  // 此前靠「全隐藏兜底显示第一张」才看得见，但状态里它仍是「已隐藏」——按钮写「显示该面板」
  // 且禁用。现在直接去掉第一张的隐藏记录，兜底分支不再被走到
  const allPanelsHidden = orderedPanels.length > 0 && orderedPanels.every((p) => hiddenPanels.includes(p.key));
  useEffect(() => {
    if (!allPanelsHidden) return;
    const first = orderedPanels[0]?.key;
    setHiddenPanels((prev) => prev.filter((k) => k !== first));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allPanelsHidden]);
  // 拖拽落点 = 把被拖面板插到目标面板当前位置并同步更新 state.mains
  const movePanelTo = (dragKey: string, targetKey: string): void => {
    if (dragKey === targetKey) return;
    const keys = orderedPanels.map((p) => p.key);
    const from = keys.indexOf(dragKey);
    const to = keys.indexOf(targetKey);
    if (from < 0 || to < 0) return;
    keys.splice(to, 0, keys.splice(from, 1)[0]);
    applyOrderedPanelKeys(keys);
  };
  // ---- 面板显隐 / ‹ › 换位（2026-12-02 第六轮 E6）：每张面板可一键隐藏与恢复，
  //      至少保留一张可见（最后一张不可隐藏）；有隐藏时工具行出「显示全部」。
  //      换位 = 与相邻（可见）面板交换顺序；显隐 / 顺序都会话态，可重置 ----
  const visOrderedPanels = useMemo(() => {
    const hidden = new Set(hiddenPanels);
    const list = orderedPanels.filter((p) => !hidden.has(p.key));
    return list.length > 0 ? list : orderedPanels.slice(0, 1); // 兜底：至少一张
  }, [orderedPanels, hiddenPanels]);

  // 分离卡片横向轨道的滚动引用 + 翻页钩子（上提到 Y 轴计算之前：拉齐模式下只按当前同屏可见卡片
  // 如 1–3 / 6 计算共享 Y 轴范围，避免屏幕外高价/低价卡片把当前画面上下撑出大段空白）。
  // 拉齐模式下每张卡片不再自带 Y 轴（左移为唯一共享轴列），minSlideWidth 380 保住 1440px 一排 3 卡；
  // 取消拉齐（逐面板自带 Y 轴）沿用 440。
  const splitScrollRef = useRef<HTMLDivElement | null>(null);
  const [splitTrackEl, setSplitTrackEl] = useState<HTMLDivElement | null>(null);
  const slotNavigation = useSlotNavigation(visOrderedPanels.length, splitScrollRef, { minSlideWidth: yAlign ? 380 : 440 });
  const setSplitTrackRef = useCallback((el: HTMLDivElement | null) => {
    setSplitTrackEl(el);
    slotNavigation.setTrackRef(el);
  }, [slotNavigation.setTrackRef]);
  const splitColumns = Math.min(slotNavigation.capacity, Math.max(1, visOrderedPanels.length));
  const visPanelKeys = useMemo(() => visOrderedPanels.map((p) => p.key), [visOrderedPanels]);
  const {
    visibleKeys: visibleSplitKeys,
    trackHeight: splitTrackHeight,
    isScrolling: splitTrackScrolling,
    onTrackScroll: onSplitTrackScroll,
  } = useSettledVisibleTrack({
    trackEl: splitActive ? splitTrackEl : null,
    allKeys: splitActive ? visPanelKeys : [],
    navOffset: slotNavigation.offset,
    capacity: splitColumns,
    padTop: SPLIT_SCROLL_PAD_TOP,
    padBottom: SPLIT_TRACK_PAD_BOTTOM,
    onNavScroll: slotNavigation.onScroll,
  });
  const visibleSlotPanels = useMemo(() => {
    if (!splitActive) return visOrderedPanels;
    const visSet = new Set(visibleSplitKeys);
    const slice = visOrderedPanels.filter((p) => visSet.has(p.key));
    return slice.length > 0 ? slice : visOrderedPanels;
  }, [splitActive, visOrderedPanels, visibleSplitKeys]);
  const visibleSlotKeySig = useMemo(() => visibleSlotPanels.map((p) => p.key).join(','), [visibleSlotPanels]);
  // 整卡指针拖拽重排 + 邻卡 FLIP 滑移动画
  const cardDrag = useCardDragReorder({
    keys: visPanelKeys,
    onReorder: movePanelTo,
    onRestoreOrder: applyOrderedPanelKeys,
    scrollerRef: splitScrollRef,
    disabled: !splitActive || visOrderedPanels.length <= 1,
  });
  const [splitGeomByKey, setSplitGeomByKey] = useState<Record<string, StripGeom | null>>({});
  const splitGeomCbRef = useRef<Record<string, (g: StripGeom | null) => void>>({});
  const getSplitGeomCb = useCallback((key: string) => {
    if (!splitGeomCbRef.current[key]) {
      splitGeomCbRef.current[key] = (g: StripGeom | null) =>
        setSplitGeomByKey((m) => {
          const prev = m[key] ?? null;
          if (
            (prev == null && g == null)
            || (prev != null && g != null && prev.plotWidth === g.plotWidth && prev.plotLeft === g.plotLeft && prev.n === g.n)
          ) {
            return m;
          }
          return { ...m, [key]: g };
        });
    }
    return splitGeomCbRef.current[key];
  }, []);
  // 面板删减后清理过期的几何缓存与回调映射，避免长期会话内存残留
  useEffect(() => {
    const live = new Set(visPanelKeys);
    for (const k of Object.keys(splitGeomCbRef.current)) {
      if (!live.has(k)) delete splitGeomCbRef.current[k];
    }
    setSplitGeomByKey((prev) => {
      const keys = Object.keys(prev);
      if (keys.every((k) => live.has(k))) return prev;
      const next: Record<string, StripGeom | null> = {};
      for (const k of keys) if (live.has(k)) next[k] = prev[k];
      return next;
    });
  }, [visPanelKeys]);
  const splitXTickStepByN = useMemo(() => {
    const maxStep = new Map<number, number>();
    for (const p of visOrderedPanels) {
      const g = splitGeomByKey[p.key];
      if (!g || g.n <= 0 || g.plotWidth <= 0) continue;
      maxStep.set(g.n, Math.max(maxStep.get(g.n) ?? 0, evenAxisTickStep(g.n, g.plotWidth)));
    }
    return maxStep;
  }, [visOrderedPanels, splitGeomByKey]);
  // 拉齐分图的跨面板横向价格参考线（零 React 整树重渲染，通过轻量订阅总线直接驱动每图 DOM 线条）
  const crosshairYBusRef = useRef(createCrosshairYBus());
  useEffect(() => {
    if (!(splitActive && yAlign && synced)) crosshairYBusRef.current.emit(null);
  }, [splitActive, yAlign, synced]);
  const togglePanelHidden = (key: string): void => {
    setHiddenPanels((prev) => {
      const set = new Set(prev);
      if (set.has(key)) {
        set.delete(key);
        return [...set];
      }
      // 至少保留一张可见：只剩一张时不再隐藏
      const visibleCount = orderedPanels.filter((p) => !set.has(p.key)).length;
      if (visibleCount <= 1) return prev;
      set.add(key);
      return [...set];
    });
  };
  const showAllPanels = (): void => setHiddenPanels([]);
  const isolatePanel = (key: string): void => {
    if (orderedPanels.length <= 1) return;
    setHiddenPanels(orderedPanels.filter((p) => p.key !== key).map((p) => p.key));
  };
  const legendSections = useMemo<LegendSection[] | undefined>(() => {
    if (mergeView) return undefined;
    if (splitActive) {
      const labelCounts = new Map<string, number>();
      for (const p of orderedPanels) {
        const lbl = panelLabelOf(p.card);
        labelCounts.set(lbl, (labelCounts.get(lbl) ?? 0) + 1);
      }
      const visibleCount = visOrderedPanels.length;
      return orderedPanels.map((p) => {
        const lbl = panelLabelOf(p.card);
        const cfg = !p.card.label?.trim() && p.card.main ? configTextOf(p.card.main.romram) : '';
        const panelHidden = hiddenPanels.includes(p.key);
        return {
          key: p.key,
          title: lbl,
          subtitle: (labelCounts.get(lbl) ?? 0) > 1 && cfg ? cfg : undefined,
          brand: p.card.main ? brandOfModel(p.card.main.modelId) : p.all[0]?.brand,
          items: p.all,
          mainSeriesKey: p.card.main ? seriesKeyOf(p.card.main) : null,
          chartHidden: panelHidden,
          chartHideDisabled: !panelHidden && visibleCount <= 1,
        };
      });
    }
    if (effMains.length === 1) {
      const card = effMains[0];
      return [{
        key: card.id,
        title: panelLabelOf(card),
        subtitle: !card.label?.trim() && card.main ? configTextOf(card.main.romram) || undefined : undefined,
        brand: card.main ? brandOfModel(card.main.modelId) : visSeries[0]?.brand,
        items: visSeries,
        mainSeriesKey: card.main ? seriesKeyOf(card.main) : null,
      }];
    }
    return undefined;
  }, [mergeView, splitActive, orderedPanels, visOrderedPanels.length, hiddenPanels, effMains, visSeries]);
  // ‹ › 换位 = 在当前显示顺序里与相邻的可见面板交换（2026-12-04 审计 B-01：邻居是隐藏面板时
  // 此前按钮可点、点了没动）
  const movePanelDir = (key: string, dir: -1 | 1): void => {
    const hidden = new Set(hiddenPanels);
    const next = swapWithVisible(orderedPanels.map((p) => p.key), (k) => hidden.has(k), key, dir);
    if (next) {
      cardDrag.captureRects();
      applyOrderedPanelKeys(next);
    }
  };

  // 共享 Y 轴：全面板 series 并集算一次（各面板受控传入同一 yScale，刻度逐像素一致）。
  // splitYCfg/splitGridLeft 声明在主图 gridLeft 之后（见下方）

  // 面板下钻：seriesKey 在面板内查找（主图 allSeries 不含面板 series）
  const makePanelDrill = (
    panel: (typeof panelViews)[number],
  ): ((seriesKey: string, bucketId: string) => void) => {
    const groups = [...(panel.card.main ? [panel.card.main] : []), ...panel.card.compares];
    return (seriesKey: string, bucketId: string) => {
      if (state.granularity === 'week') return;
      const s = panel.series.find((x) => x.key === seriesKey);
      const grp = groups.find((g) => seriesKeyMatches(seriesKey, `${g.modelId}__${g.romram.replace(/\s+/g, '')}`));
      if (!s || !grp) return;
      const peerGroups = panel.vis
        .map((ps) => {
          const pGrp = groups.find((g) => seriesKeyMatches(ps.key, `${g.modelId}__${g.romram.replace(/\s+/g, '')}`));
          if (!pGrp) return null;
          return {
            group: {
              modelId: pGrp.modelId,
              romram: pGrp.romram,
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
        group: { modelId: grp.modelId, romram: grp.romram, skuIds: s.skuIds, isOwn: s.isOwn, platform: s.platform ?? null },
        label: s.label,
        originGran: state.granularity === 'quarter' ? 'quarter' : 'month',
        originBucket: bucketId,
        ...(peerGroups.length > 1 ? { peerGroups } : {}),
      });
    };
  };

  // ---- 价格摘要条（第三十六轮定版）：固定显示窗口内最新时点（不随悬停变换，
  //      时点明细看悬停浮窗）；竞品与我司同款样式、来源为取证超链接 ----
  // 第110轮（评审）：时点摘要产品清单按价位档从高到低、同档按现价从高到低排列
  //（第一百二十五轮起档位 = skuIds[0] 的国别档位 tierOf（分国优先、全局兜底），
  //  产业档位梯 tierOrderOf 定序；只读维表）；
  // 渲染期对名称做单位/叠词去重（如「16+1 TB TB」类重复文案收敛）
  // 双击单周固定时，右侧时点摘要面板（PointPanel）同步锁定至该周（而非跳回最新周 W49）
  const activeSingleBrushAbs = useMemo<number | null>(() => {
    const activeRange =
      splitActive && !rangeSynced
        ? (lastBrushPanel ? panelBrushes[lastBrushPanel] : null) ??
          Object.values(panelBrushes).find((r) => r != null) ??
          null
        : brushRange;
    return activeRange && activeRange[0] === activeRange[1] ? activeRange[0] : null;
  }, [splitActive, rangeSynced, lastBrushPanel, panelBrushes, brushRange]);
  const singlePinnedIdx = useMemo<number | null>(() => {
    if (activeSingleBrushAbs == null) return null;
    if (activeSingleBrushAbs < win.s || activeSingleBrushAbs > win.e) return null;
    return activeSingleBrushAbs - win.s;
  }, [activeSingleBrushAbs, win.s, win.e]);
  const pointAtIdx: number | undefined = undefined;

  const summary = useMemo(() => {
    const items = buildPriceSummary(
      chartSeries,
      singlePinnedIdx ?? pointAtIdx,
      state.priceTypes,
      { carrySingleGap: carryAvailable && carryGapOn },
    );
    const ladder = tierOrderOf(state.industry);
    const tierRank = new Map<string, number>();
    for (const s of chartSeries) {
      const sku = s.skuIds[0] != null ? dimProduct.find((p) => p.sku_id === s.skuIds[0]) : null;
      const i = sku ? ladder.indexOf(tierOf(sku, state.countryCode)) : -1;
      tierRank.set(s.key, i < 0 ? -1 : i);
    }
    return items
      .map((it) => ({ ...it, name: dedupeSpecText(it.name) }))
      .sort((a, b) => {
        const r = (tierRank.get(b.key) ?? -1) - (tierRank.get(a.key) ?? -1);
        if (r !== 0) return r;
        return (b.price ?? b.rrp ?? Number.NEGATIVE_INFINITY) - (a.price ?? a.rrp ?? Number.NEGATIVE_INFINITY);
      });
  }, [chartSeries, singlePinnedIdx, pointAtIdx, state.priceTypes, carryAvailable, carryGapOn, state.industry, state.countryCode]);

  // 时点摘要按卡分组（第一百四十二轮）：≥2 张产品卡时每组一个小框（PointPanel），
  // 组序 = 当前面板/选品卡序；组内沿用上面的档位/现价排序
  const summaryGroups = useMemo(() => {
    if (orderedCards.length < 2) return null;
    const hiddenSet = splitActive ? new Set(hiddenPanels) : null;
    // 归组口径见 groupSummaryByCardsWithIndex（保留原卡序号，跳过隐藏面板且跳过空卡时不串号）
    return groupSummaryByCardsWithIndex(
      summary,
      orderedCards.map((card) => [card.main, ...card.compares].filter((sel): sel is NonNullable<typeof sel> => sel != null).map((sel) => seriesKeyOf(sel))),
    )
      .filter(({ cardIndex }) => !hiddenSet || !hiddenSet.has(orderedCards[cardIndex]?.id ?? ''))
      .map(({ cardIndex, items }) => ({
        ordinal: cardIndex + 1,
        mainKey: orderedCards[cardIndex]?.main ? seriesKeyOf(orderedCards[cardIndex].main!) : null,
        items,
      }));
  }, [summary, orderedCards, splitActive, hiddenPanels]);

  // ---- 大促背景带（第三十四轮）：dim_promo ∩ 窗口桶覆盖区间；随窗口联动 ----
  const winBuckets = useMemo(() => buckets.slice(win.s, win.e + 1), [buckets, win]);

  // ---- 图下「价差与明细」同源取数：分图下随可见顺序（隐藏/拖拽同步）、过滤已隐藏系列，并对齐独立窗口 ----
  const tableGroups: LegendGroup[] = useMemo(() => {
    if (!splitActive) {
      return groupsOfCards(orderedCards, chartSeries);
    }
    if (synced && rangeSynced) {
      return groupsOfCards(
        visOrderedPanels.map((p) => p.card),
        visOrderedPanels.flatMap((p) =>
          sliceSeriesWindow(p.series, win.s, win.e).filter((s) => !hiddenKeys.has(s.key)),
        ),
      );
    }
    return visOrderedPanels.map((p, idx) => {
      const [ps, pe] = synced ? [win.s, win.e] : (effWins[p.key] ?? [win.s, win.e]);
      const panelBuckets: DetailBucket[] = buckets.slice(ps, pe + 1).map((b) => ({
        id: b.id,
        xLabel: b.xLabel,
        anchorDate: bucketAnchorDate(state.granularity, b.id) ?? '',
      }));
      const pBrush = rangeSynced ? brushRange : panelBrushes[p.key];
      const panelHighlightIds =
        pBrush && Math.max(ps, pBrush[0]) <= Math.min(pe, pBrush[1])
          ? buckets.slice(Math.max(ps, pBrush[0]), Math.min(pe, pBrush[1]) + 1).map((b) => b.id)
          : [];
      const visiblePanelSeries = (synced ? sliceSeriesWindow(p.series, win.s, win.e) : p.all).filter(
        (s) => !hiddenKeys.has(s.key),
      );
      const grp = groupsOfCards([p.card], visiblePanelSeries)[0] ?? {
        id: p.card.id,
        ordinal: idx + 1,
        mainKey: p.card.main ? seriesKeyOf(p.card.main) : null,
        series: [],
      };
      return { ...grp, ordinal: idx + 1, buckets: panelBuckets, highlightBucketIds: panelHighlightIds };
    });
  }, [splitActive, orderedCards, chartSeries, hiddenKeys, synced, rangeSynced, brushRange, visOrderedPanels, win.s, win.e, effWins, buckets, panelBrushes, state.granularity]);
  const tableBuckets = useMemo<DetailBucket[]>(
    () =>
      winBuckets.map((b) => ({
        id: b.id,
        xLabel: b.xLabel,
        anchorDate: bucketAnchorDate(state.granularity, b.id) ?? '',
      })),
    [winBuckets, state.granularity],
  );
  const highlightBucketIds = useMemo(() => {
    const activeRange =
      splitActive && !rangeSynced
        ? (lastBrushPanel ? panelBrushes[lastBrushPanel] : null) ??
          Object.values(panelBrushes).find((r) => r != null) ??
          null
        : brushRange;
    return activeRange ? buckets.slice(activeRange[0], activeRange[1] + 1).map((b) => b.id) : undefined;
  }, [splitActive, rangeSynced, brushRange, lastBrushPanel, panelBrushes, buckets]);
  const onSeriesWindowRef = useRef(props.onSeriesWindow);
  onSeriesWindowRef.current = props.onSeriesWindow;
  useEffect(() => {
    if (compareTab) return;
    onSeriesWindowRef.current?.(tableGroups, tableBuckets, highlightBucketIds);
  }, [compareTab, tableGroups, tableBuckets, highlightBucketIds]);

  // 全局「隐藏对比品」（原「仅查看主产品」，第一百八十三轮改名，Eason；第一百七十
  // 四轮立、第一百七十八轮挪入工具行）：跨组同时生效——隐藏/恢复全部组（各卡）的
  // 对比产品折线。激活态 = 全部对比系列都在屏蔽集；恢复 = 整批出屏蔽集（与原组级
  // 按钮同语义，升全局口径）。依赖 tableGroups（组内跳过无数据系列）
  // 全局「隐藏对比品」：跨全部产品组（含当前被按图隐藏的分图面板 p.all）统一计算与切换，
  // 防止隐藏/恢复某张面板后对比品残留或误藏其他组的主品
  const allCardGroups: LegendGroup[] = useMemo(() => {
    if (!splitActive) return groupsOfCards(orderedCards, visSeries);
    return orderedPanels.map((p, idx) => {
      const grp = groupsOfCards([p.card], p.all)[0] ?? {
        id: p.card.id,
        ordinal: idx + 1,
        mainKey: p.card.main ? seriesKeyOf(p.card.main) : null,
        series: [],
      };
      return { ...grp, ordinal: idx + 1 };
    });
  }, [splitActive, orderedCards, visSeries, orderedPanels]);
  const onlyMain = useMemo(() => onlyMainState(allCardGroups, hiddenKeys), [allCardGroups, hiddenKeys]);
  const toggleOnlyMainAll = useCallback(() => {
    const keys = compareKeysOfGroups(allCardGroups);
    setHiddenKeys((prev) => {
      const next = new Set(prev);
      const activate = keys.some((k) => !prev.has(k)); // 还有没藏的对比 = 藏全部；否则整批恢复
      for (const k of keys) {
        if (activate) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  }, [allCardGroups]);
  // 工具行左簇（齿轮之后）的「隐藏对比产品」：风格与「时间轴同步」开关一致
  //（白底描边，按压态浅蓝底 + 蓝描边）——隐藏/恢复全部组对比产品。
  // 第一百八十八轮（Eason）：高度 30→24 与同排按钮（齿轮/⋯/大促组）齐线；
  // 非激活描边从 hairlineStrong 降为 hairline，与大促档期组框一致不再抢眼
  const hasCompares = state.mains.some((card) => card.compares.length > 0);
  const onlyMainCtl = hasCompares ? (
    <button
      type="button"
      aria-pressed={onlyMain.active}
      title={onlyMain.active ? '已隐藏对比产品，点击恢复显示' : '隐藏全部组的对比产品，只看主产品'}
      onClick={(e) => {
        if (!onlyMain.active) {
          flyToLegend({
            sourceEl: e.currentTarget,
            label: '全部对比产品',
            dotColor: color.link,
          });
        }
        toggleOnlyMainAll();
      }}
      className="lpl-only-main"
      style={{
        height: 24,
        padding: '0 10px',
        borderRadius: radius.control,
        border: `1px solid ${onlyMain.active ? selectAccent : color.hairline}`,
        background: onlyMain.active ? selectSoft : color.canvas,
        color: onlyMain.active ? selectSoftInk : color.body,
        font: 'inherit',
        fontSize: fontSize.caption,
        fontWeight: 600,
        lineHeight: '13px',
        cursor: 'pointer',
        flexShrink: 0,
        whiteSpace: 'nowrap',
        transition: 'border-color 160ms ease, background-color 160ms ease, color 160ms ease, box-shadow 160ms ease',
      }}
    >
      隐藏对比产品
    </button>
  ) : null;

  // 图例悬停键失效自愈（本轮体检）：悬停药丸期间该系列被筛选/增删产品移出集合时，
  // BrandLegendStrip 内部会自清并回调 onHover(null)——但整条图例带卸载（分离↔合并
  // 切换、面板随卡删除）时回调无从发出，这里残留的悬停键会让图继续错误降透明。
  // 按当前图上键集兜底校验：合并 = 合并图例的组键集；分离 = 对应面板的系列键集
  useEffect(() => {
    if (legendHoverKey != null && !tableGroups.some((g) => g.series.some((s) => s.key === legendHoverKey))) {
      setLegendHoverKey(null);
    }
  }, [legendHoverKey, tableGroups]);
  useEffect(() => {
    if (panelLegendHover == null) return;
    const p = panelViews.find((x) => x.key === panelLegendHover.panel);
    if (!p || !p.all.some((s) => s.key === panelLegendHover.key)) setPanelLegendHover(null);
  }, [panelLegendHover, panelViews]);

  // 时点页签日期（第五十四轮追补①）：窗口末桶内最新日历周的周三锚日（MM-DD）——
  // 月/季粒度不再显示 2026-10 / 2026Q4（用户：时点恒为最新那一周对应的那一天；
  // 窗口平移到过去时跟随窗口，与摘要条数值口径一致）
  const pointDate = useMemo(() => {
    const target = singlePinnedIdx != null ? winBuckets[singlePinnedIdx] : winBuckets[winBuckets.length - 1];
    return target ? bucketLatestWeekLabel(state.granularity, target.id) : null;
  }, [winBuckets, singlePinnedIdx, state.granularity]);

  const winSpans = useMemo(() => bucketSpans(state.granularity, winBuckets), [state.granularity, winBuckets]);
  // 大促档期按国家取日历；标注了适用平台的档期（如亚马逊 Prime Day）只在所选平台、
  // 或未选时的默认店铺归属平台（未配置回国家默认平台）显示
  const scopedPromos = useMemo(() => {
    // 第一百六十轮：平台口径下沉到每条产品线后，档期带 = 各线取价渠道平台的并集
    // （任一产品的渠道命中即显示）；无线可归时回默认店铺归属平台
    const fromSeries = new Set<string>();
    for (const s of allSeries) for (const pl of s.channelBadge?.platforms ?? []) fromSeries.add(pl);
    if (fromSeries.size === 0) {
      const dp = defaultPlatformAnchorOf(state.countryCode);
      if (dp) fromSeries.add(dp);
    }
    const selectedLower = new Set([...fromSeries].map((p) => p.toLowerCase().replace(/[^a-z0-9]/g, '')));
    return dimPromo.filter(
      (p) => p.country_code === state.countryCode
        && (p.platforms == null || p.platforms.some((pl) => selectedLower.has(pl.toLowerCase().replace(/[^a-z0-9]/g, '')))),
    );
  }, [state.countryCode, allSeries, configVersion]);
  const promoBands = useMemo(
    () => (promoBandsOn ? buildPromoBands({ promos: scopedPromos, spans: winSpans }) : []),
    [promoBandsOn, winSpans, scopedPromos],
  );
  // 各分离面板的大促带随面板生效窗口自算：startIdx/endIdx 是相对窗口的局部下标，
  // 独立窗口下直接喂共享窗口的带会整体错位/画出绘图区（同步模式两窗口一致，结果同价）
  const panelPromoBands = useMemo(() => {
    const m: Record<string, PromoBand[]> = {};
    if (!promoBandsOn) return m;
    for (const p of panelViews) {
      const [ps, pe] = effWins[p.key] ?? [win.s, win.e];
      m[p.key] = buildPromoBands({
        promos: scopedPromos,
        spans: bucketSpans(state.granularity, buckets.slice(ps, pe + 1)),
      });
    }
    return m;
  }, [promoBandsOn, panelViews, effWins, win.s, win.e, scopedPromos, state.granularity, buckets]);

  // ---- 第196轮整改4/5（Eason）：我司主品的销量与销毛——只 import 量价侧模型
  //      （dataModel/volume 与 pages/volume/marginCost，量价侧文件零改动）。销量 =
  //      量层柱/面积数据源；销毛 = 悬停小卡上方的迷你卡（月版本模拟模型，非真实成本；
  //      桶无有效价月 = null → 卡内显「—」，不造假口径）。对比产品不出销毛卡 ----
  // 我司主品（2026-11-13 Eason：销量只认我司）——竞品当第一组主品时量带回落到
  // 首个我司主品组；全竞品 = 无量带
  const mergedVolumeCandidates = useMemo(
    () =>
      orderedCards
        .flatMap((c) => (c.main ? [c.main] : []))
        .filter((sel) => chartSeries.find((v) => seriesKeyMatches(v.key, seriesKeyOf(sel)))?.isOwn === true),
    [orderedCards, chartSeries],
  );
  const ownMainSel = mergedVolumeCandidates[0] ?? null;
  const ownMainKey = ownMainSel ? seriesKeyOf(ownMainSel) : null;
  const winBucketIds = useMemo(() => bucketIds.slice(win.s, win.e + 1), [bucketIds, win.s, win.e]);
  // 合并图：主品周/月/季销量序列（与 points 同下标）+ 系列色（量层柱色 = 主品品牌色）
  // ---- 合并多组 · 方案 B（2026-11-08 Eason 选型「主品切换」）：量带归属候选 = 各组可见我司主品；
  //      一次只画一个（active 缺省第一组，会话态跨页保留，mains 变化后失效自动回落）；
  //      单组 = candidates null，量带行为与原先完全一致 ----
  const volumeCandidates = useMemo(
    () => {
      // 销量只认可见的我司主品（2026-11-13 Eason）：竞品主品或已隐藏主品不入候选、不出「量」带
      if (mergedVolumeCandidates.length <= 1) return null;
      return mergedVolumeCandidates.map((sel) => {
        const key = seriesKeyOf(sel);
        const s = chartSeries.find((v) => seriesKeyMatches(v.key, key));
        const pill = s ? seriesPillMetaOf(s) : null;
        return {
          key,
          brand: s?.brand ?? '',
          text: s ? curveNameOf(s) : key,
          name: pill?.name ?? (s ? curveNameOf(s) : key),
          cfg: pill?.cfg ?? '',
          color: s?.color ?? color.mute,
          volumes:
            winBucketIds.length > 0
              ? volumeByBuckets(sel.modelId, sel.romram, state.countryCode, state.granularity, winBucketIds)
              : [],
        };
      });
    },
    [mergedVolumeCandidates, chartSeries, state.countryCode, state.granularity, winBucketIds],
  );
  // 包在 { key } 里存（2026-12-04 审计 B-10）：usePageViewState 的 null 默认值只放行对象——此前直接存
  // 字符串键，切页 / 切显示档重挂载后读不回来，量带归属总是回到默认（决策记录写的是「跨页保留」）
  const [volumeOwner, setVolumeOwner] = usePageViewState<{ key: string | null }>('dashboard.volumeOwnerKey', () => ({ key: null }));
  const volumeOwnerKeyRaw = volumeOwner.key;
  const setVolumeOwnerKey = useCallback((key: string): void => setVolumeOwner({ key }), [setVolumeOwner]);
  const volumeActiveKey = useMemo(() => {
    if (!volumeCandidates) return null;
    if (volumeCandidates.some((c) => c.key === volumeOwnerKeyRaw)) return volumeOwnerKeyRaw;
    // 默认归属 = 最新有价最低的我司候选（2026-11-17 Eason：默认看最低价产品的量）；
    // 无价的候选排最后；并列保持候选序
    const latestPrice = (key: string): number => {
      const s = visSeries.find((v) => seriesKeyMatches(v.key, key));
      if (!s) return Number.POSITIVE_INFINITY;
      for (let i = s.points.length - 1; i >= 0; i--) {
        const p = s.points[i].price;
        if (p != null) return p;
      }
      return Number.POSITIVE_INFINITY;
    };
    return [...volumeCandidates].sort((a, b) => latestPrice(a.key) - latestPrice(b.key))[0].key;
  }, [volumeCandidates, volumeOwnerKeyRaw, visSeries]);
  const activeVolumeCandidate = volumeCandidates?.find((c) => c.key === volumeActiveKey) ?? null;
  // 量带数据/颜色/归属 = active 候选优先；单组（无候选）走原路径
  const mergedVolumes = useMemo(
    () => {
      if (activeVolumeCandidate) return activeVolumeCandidate.volumes;
      return ownMainSel && winBucketIds.length > 0
        ? volumeByBuckets(ownMainSel.modelId, ownMainSel.romram, state.countryCode, state.granularity, winBucketIds)
        : null;
    },
    [activeVolumeCandidate, ownMainSel, winBucketIds, state.countryCode, state.granularity],
  );
  const mergedMainSeries = useMemo(
    () => (ownMainKey ? chartSeries.find((s) => seriesKeyMatches(s.key, ownMainKey)) ?? null : null),
    [chartSeries, ownMainKey],
  );
  // 量带归属按全量系列找（主品线被图例隐藏时不在 chartSeries，药丸仍要说明这是谁的量）；
  // 方案 B：active 候选优先（归属药丸/色点直接用候选自带信息，不依赖系列可见性）
  const mergedOwnerSeries = useMemo(
    () => (ownMainKey ? chartSeries.find((s) => seriesKeyMatches(s.key, ownMainKey)) ?? null : null),
    [chartSeries, ownMainKey],
  );
  const mergedVolumeColor = activeVolumeCandidate
    ? activeVolumeCandidate.color
    : (mergedOwnerSeries?.color ?? color.mute);
  // 桶集合变化（粒度 / 国家 / 时间筛选）= 下标失义，选区清掉（挂载首帧跳过，保留 URL br= 恢复的框选区间）
  const bucketIdsSig = useMemo(() => bucketIds.join(','), [bucketIds]);
  const bucketIdsSeenRef = useRef<string | null>(null);
  useEffect(() => {
    if (bucketIdsSeenRef.current === null || bucketIdsSeenRef.current === bucketIdsSig) {
      bucketIdsSeenRef.current = bucketIdsSig;
      return;
    }
    bucketIdsSeenRef.current = bucketIdsSig;
    panelBrushesRef.current = {};
    setBrushRange(null);
    setPanelBrushes({});
    setLastBrushPanel(null);
    if (synced && !rangeSynced) setRangeSynced(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bucketIdsSig]);

  // 分享 URL 框选区间（br=<startBucket>..<endBucket> & rm=trend）双向同步：支持分享链接与刷新还原区间框选/单周固定
  const urlBrushSeedRef = useRef<{ startId: string; endId: string; mode: RangeMode | null } | null | undefined>(
    undefined,
  );
  if (urlBrushSeedRef.current === undefined) {
    urlBrushSeedRef.current = readInitialUrlBrushSeed();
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
    if (urlBrushSeedRef.current != null || compareTab) return;
    const activeRange =
      splitActive && !rangeSynced
        ? (lastBrushPanel ? panelBrushes[lastBrushPanel] : null) ??
          Object.values(panelBrushes).find((r) => r != null) ??
          null
        : brushRange;
    const activeMode =
      (splitActive && !rangeSynced && lastBrushPanel ? panelRangeModes[lastBrushPanel] : undefined) ??
      rangeMode;
    if (activeRange && buckets[activeRange[0]] && buckets[activeRange[1]]) {
      syncBrushUrlParams(
        `${buckets[activeRange[0]].id}..${buckets[activeRange[1]].id}`,
        activeMode === 'trend' ? 'trend' : null,
      );
    } else {
      syncBrushUrlParams(null, null);
    }
  }, [compareTab, splitActive, rangeSynced, lastBrushPanel, panelBrushes, brushRange, panelRangeModes, rangeMode, buckets]);
  // 合并图：选区换算到查看窗口；与窗口不相交时不显示（状态保留，窗口拖回来还在）
  const mergedBrush = useMemo(() => brushInWindow(brushRange, win.s, win.e), [brushRange, win.s, win.e]);
  const onMergedBrush = useCallback(
    (r: [number, number] | null): void => setBrushRange(r ? [r[0] + win.s, r[1] + win.s] : null),
    [win.s],
  );

  // 选区态（2026-12-03 Eason 选定「线末标注」，推翻 2026-11-06 的「只留主品」）：所有线都留着
  //（选区外仍被白幕盖住，只在选区段可见），量尺量主品——主品 = 第一组主品；悬停图顶对比品
  // 药丸可临时把量尺切到那条线；变过价的其它线在选区段末端挂变化数（见 RangeRulerLayer）
  const rangeMainKey = ownMainKey ?? chartSeries[0]?.key ?? null;
  const rangeFocusKey = legendHoverKey != null && mergedBrush ? legendHoverKey : null;

  const mergedVolumeOwner = useMemo(
    () => (mergedOwnerSeries ? { key: mergedOwnerSeries.key, brand: mergedOwnerSeries.brand, text: curveNameOf(mergedOwnerSeries), name: seriesPillMetaOf(mergedOwnerSeries).name, cfg: seriesPillMetaOf(mergedOwnerSeries).cfg ?? '' } : null),
    [mergedOwnerSeries],
  );
  // 合并图：主品逐桶销毛（输入 = 显示币种折后价窗口序列；模拟月版本模型）
  const mergedMargins = useMemo(
    () =>
      // isOwn 门控：主分析可任意品牌（第一百一十七轮），竞品当主品时不出销毛卡（口径 = 我司产品）
      mergedMainSeries?.isOwn && ownMainSel && winBucketIds.length > 0
        ? marginCostOf({
            modelId: ownMainSel.modelId,
            romram: ownMainSel.romram,
            countryCode: state.countryCode,
            points: mergedMainSeries.points,
            bucketIds: winBucketIds,
          })
        : null,
    [mergedMainSeries, ownMainSel, state.countryCode, winBucketIds],
  );
  // 分离面板：逐面板各自主品的销量/销毛/量色/价差基准（独立窗口按面板生效窗口切片）
  const panelExtra = useMemo(() => {
    const m: Record<
      string,
      {
        volumes: (number | null)[] | null;
        margins: (MarginCostPoint | null)[] | null;
        volumeColor: string;
        volumeOwner: { key: string; brand: string; text: string; name?: string; cfg?: string } | null;
        diffBaseKey: string | null;
      }
    > = {};
    if (!splitActive) return m;
    for (const p of panelViews) {
      const [ps, pe] = effWins[p.key] ?? [win.s, win.e];
      const ids = bucketIds.slice(ps, pe + 1);
      const sel = p.card.main;
      const key = sel ? seriesKeyOf(sel) : null;
      const mainSeries = key ? p.vis.find((s) => seriesKeyMatches(s.key, key)) ?? null : null;
      m[p.key] = {
        volumes:
          mainSeries?.isOwn === true && sel && ids.length > 0
            ? volumeByBuckets(sel.modelId, sel.romram, state.countryCode, state.granularity, ids)
            : null,
        margins:
          mainSeries?.isOwn && sel && ids.length > 0
            ? marginCostOf({
                modelId: sel.modelId,
                romram: sel.romram,
                countryCode: state.countryCode,
                points: mainSeries.points,
                bucketIds: ids,
              })
            : null,
        volumeColor: mainSeries?.color ?? color.mute,
        volumeOwner: mainSeries ? { key: mainSeries.key, brand: mainSeries.brand, text: curveNameOf(mainSeries), name: seriesPillMetaOf(mainSeries).name, cfg: seriesPillMetaOf(mainSeries).cfg ?? '' } : null,
        diffBaseKey: key,
      };
    }
    return m;
  }, [splitActive, panelViews, effWins, win.s, win.e, bucketIds, state.countryCode, state.granularity]);

  // Y 轴 = 自适应分段刻度；刷选拖动中冻结（沿用上次 scale，只做横向重采样），
  // 松手统一重算一次 —— 调节过程不再实时改变纵轴（第九轮反馈）。
  // scaleRef 同时是步长滞回的 prev（第十一轮）：存的是"上一次未冻结"的模型，
  // 只要旧步长仍给得出 5~13 格就沿用，窗口平移/价格小漂移不再触发刻度换档+图高突跳
  const scaleRef = useRef<YScale | null>(null);
  // 自适应触发键（第一百六十八轮，Eason）：仅产品集（含药丸显隐）与筛选口径
  // （价格类型/币种/粒度/时间范围/自动压缩）变化时解冻重自适应；窗口平移、
  // 上下限拖动、每格高度伸缩沿用既有步长与格数（图高与每格值跨度恒定）
  const hiddenKeysSig = useMemo(() => [...hiddenKeys].sort().join(','), [hiddenKeys]);
  const hiddenPanelsSig = useMemo(() => [...hiddenPanels].sort().join(','), [hiddenPanels]);
  const mainsContentSig = useMemo(() => contentSignature(effMains), [effMains]);
  const visibleSplitWinSig = useMemo(
    () => (splitActive ? visibleSlotPanels.map((p) => (effWins[p.key] ?? [win.s, win.e]).join(':')).join('|') : ''),
    [splitActive, visibleSlotPanels, effWins, win.s, win.e],
  );
  const yAdaptKey = useMemo(
    () => JSON.stringify([
      mainsContentSig,
      state.countryCode, state.industry,
      hiddenKeysSig,
      state.priceTypes.discounted, state.priceTypes.rrp,
      state.currency, state.granularity, state.rangeStart, state.rangeEnd,
      volumeOn, // 第196轮整改5：量层开合 = 价格区高度变化 → 步长冻结解冻重适配
      // 第196轮复检整改3：全局平台变化 = 价格线口径真实变化 → 解冻重适配
      stablePlatform,
      // 第六轮 E8①：自适应触发键包含显示模式（合并/分图）与可见图集合——切换显示模式、
      // 隐藏/恢复面板立即解冻重适配，不再复用上一模式的冻结步长（串档根因）
      splitActive,
      yAlign,
      splitActive ? visibleSlotKeySig : '',
      visibleSplitWinSig,
      hiddenPanelsSig,
    ]),
    [
      mainsContentSig, state.countryCode, state.industry, hiddenKeysSig,
      state.priceTypes.discounted, state.priceTypes.rrp,
      state.currency, state.granularity, state.rangeStart, state.rangeEnd,
      volumeOn, stablePlatform, splitActive, yAlign, visibleSlotKeySig, visibleSplitWinSig, hiddenPanelsSig,
    ],
  );
  const yBaseRef = useRef<{ key: string; intervalUsd: number } | null>(null);
  const hasMergedManualYLimit = yLimitLive.min != null || yLimitLive.max != null;
  const yCfg = useMemo(() => {
    if (adjusting && scaleRef.current) return scaleRef.current;
    const frozen =
      !hasMergedManualYLimit && yBaseRef.current && yBaseRef.current.key === yAdaptKey
        ? { intervalUsd: yBaseRef.current.intervalUsd }
        : undefined;
    return computeYAxis({
      series: chartSeries,
      priceTypes: state.priceTypes,
      sliderScale,
      allowBreak: false,
      perUsd: perUsdOf(state.currency), // 档位锚定 USD（第二十三轮）：换币种格数/图高与 USD 相近
      prev: scaleRef.current,
      yMin: yLimitLive.min, // 上下限：null = 该侧自动。币种切换当帧不用上一币种的旧值
      yMax: yLimitLive.max,
      freeze: frozen, // 非触发时机冻结步长；手动上下限时解冻由 computeYAxis 计算适配步长
    });
  }, [chartSeries, state.priceTypes, sliderScale, adjusting, state.currency, yLimitLive, hasMergedManualYLimit, yAdaptKey]);
  // 分离面板图顶（第五十四轮追补）：面板 chrome=false 无工具行，只留窄空气带——
  // S/E 徽标上探 7.5px、名称避让钳 plotTop+2，14px 够用；极值胶囊已在 Chart 内钳回容器
  // 刻度和档位都关掉时，一起收起，图顶不再留那一块。
  // （第196轮整改5：上提到量带规划之前——量带高度以「图顶带 + 绘图区 + 底边距」为基数）
  const yAxisVisible = showYTicks || (state.currency === 'usd' && showTiers);
  // A1 收口（2026-11-02 Eason 拍板）：Y 轴范围编辑器移驻常驻工具行后，图顶带只剩
  // 档位小标 13px 与顶格刻度字上探 8px——原 Y_LIMIT_EDITOR_H（126px，其中卡片只占
  // 2026-12-10 与品牌分列（ColumnsView）完全拉齐：Y_AXIS_TOP_BAND = 12 → panelGridTop = 32，
  // 切换产品组 ↔ 品牌时图顶基准线零像素跳动。
  const Y_AXIS_TOP_BAND = 12;
  const panelGridTop = (yAxisVisible ? Y_AXIS_TOP_BAND : 8) + PANE_HEAD_H;
  // ---- 第196轮整改5（量层）：量带高度规划——量带 = 压缩前总高 × 30%（Eason 口径
  //      28~32%，以视觉舒适为准），价格绘图区以有效 sliderScale 等比压缩：
  //      plot' = plot0 − volH ⇔ sEff = (plot' − 断裂条) / (cells×TICK_PX / s0)。格值与
  //      步长完全不变，只改每格像素高（线的纵向比例保持） ----
  const VOL_BAND_RATIO = 0.3;
  const volPlan = useMemo<{ scale: YScale; volH: number } | null>(() => {
    if (!volumeOn || mergedVolumeCandidates.length === 0) return null;
    const breaks = yCfg.breaks.length * BREAK_PX;
    const unit = yCfg.plotHeight - breaks; // cells × TICK_PX × sliderScale
    const totalH0 = panelGridTop + yCfg.plotHeight + GRID.bottom;
    const volH = Math.max(40, Math.round(totalH0 * VOL_BAND_RATIO));
    if (unit <= 0) return { scale: yCfg, volH };
    const targetPlot = Math.max(breaks + TICK_PX, yCfg.plotHeight - volH);
    const sEff = Math.min(3, Math.max(0.5, ((targetPlot - breaks) / unit) * sliderScale));
    const frozen =
      !hasMergedManualYLimit && yBaseRef.current && yBaseRef.current.key === yAdaptKey
        ? { intervalUsd: yBaseRef.current.intervalUsd }
        : undefined;
    return {
      volH,
      scale: computeYAxis({
        series: chartSeries,
        priceTypes: state.priceTypes,
        sliderScale: sEff,
        allowBreak: false,
        perUsd: perUsdOf(state.currency),
        prev: scaleRef.current,
        yMin: yLimitLive.min,
        yMax: yLimitLive.max,
        freeze: frozen,
      }),
    };
  }, [volumeOn, mergedVolumeCandidates.length, yCfg, panelGridTop, sliderScale, chartSeries, state.priceTypes, state.currency, yLimitLive, hasMergedManualYLimit, yAdaptKey]);
  // 量层开启 = 用压缩后的模型喂主图（关闭 = 原模型，行为不变）
  const yFinal = volumeOn && volPlan ? volPlan.scale : yCfg;
  const mergedVolH = volumeOn && volPlan ? volPlan.volH : 0;
  // 自适应基线在渲染提交后写入（仅记录自动范围下的步长，避免手动上下限大步长污染恢复自适应后的基线）
  useEffect(() => {
    if (!hasMergedManualYLimit) {
      yBaseRef.current = { key: yAdaptKey, intervalUsd: yFinal.intervalUsd };
    }
  }, [yAdaptKey, yFinal, hasMergedManualYLimit]);
  // 限位提交（第一百六十六轮）：拖柄实时回传。钳制 = 与对侧至少保留一个刻度格
  // （防拖越对侧把轴挤翻）、下限不为负；null = 该侧恢复自动。落库前按方向吸附整格
  // （上限向上取整格、下限向下取整格，与 computeYAxis.snapWith 外缘吸附同口径）——
  // aria 读数 = 吸附后的轴缘值，拖柄/轴缘不错位，下次拖动起点也不再跳变
  const commitYLimit = (kind: 'min' | 'max', v: number | null): void => {
    if (splitActive && !yAlign && activePanel) {
      // 分图（不拉齐）：只改当前面板自己的限位（第六轮待办②）
      const key = activePanel.key;
      const scale = panelScalePlans[key]?.scale;
      const bounds = seriesDataBoundsOf(activePanel.vis, state.priceTypes);
      const sig = `${limitScopeSig}#${key}`;
      setPanelLimits((p) => {
        const e = p[key];
        const live = e && e.sig === sig ? e : AUTO_Y_LIMIT;
        const nextPair = resolveNextYLimit(live, kind, v, {
          scaleMin: scale?.min ?? 0,
          scaleMax: scale?.max ?? null,
          dataMin: bounds.dataMin,
          dataMax: bounds.dataMax,
        });
        return { ...p, [key]: { min: nextPair.min, max: nextPair.max, sig } };
      });
      return;
    }
    const baseScale = splitActive ? (panelScalePlans[activePanel?.key ?? '']?.scale ?? yCfg) : yCfg;
    const targetSeries = splitActive ? visibleSlotPanels.flatMap((p) => p.vis) : chartSeries;
    const bounds = seriesDataBoundsOf(targetSeries, state.priceTypes);
    setYLimit((p) => {
      const live = p.sig === limitScopeSig ? p : AUTO_Y_LIMIT;
      const nextPair = resolveNextYLimit(live, kind, v, {
        scaleMin: baseScale.min,
        scaleMax: baseScale.max,
        dataMin: bounds.dataMin,
        dataMax: bounds.dataMax,
      });
      return nextPair.min == null && nextPair.max == null
        ? { min: null, max: null }
        : { min: nextPair.min, max: nextPair.max, sig: limitScopeSig };
    });
  };
  // 滞回基线在渲染提交后写入（渲染期写 ref 会被丢弃的并发渲染污染）
  useEffect(() => {
    if (!(adjusting && scaleRef.current)) scaleRef.current = yFinal;
  }, [yFinal, adjusting]);
  // 第八十三轮：关「显示 Y 刻度线」时刻度列塌缩，右侧内容左移对齐。
  // 第196轮整改2：仅刻度场景轴列宽随刻度文案自适应；整改3：名称带恢复（宽度按当前
  // 产品名自适应预留，见 nameZoneW）——总左缘 = 轴列 + 名称带，任何场景不留空。
  const yAxisTickTexts = useMemo(() => axisTickTextsOf(yFinal), [yFinal]);
  // 第196轮整改3（名称带恢复，蓝本 987da34^）：带宽 = 当前图上可见产品名自适应
  // （nameZoneWidthOf / nameZonePlan，钳 [112, 360]、以名称完整为准，旧基准 188）；合并图与
  // 全部分离面板统一取全局最长名（面板保持等宽）。2026-11-13 两行药丸：传两行
  // 规格（行1 = 品牌词+产品名、行2 = 配置 chip），带宽取两行较宽者
  // nameZoneW / gridLeft 移至 splitYFinal 之后（2026-11-18 审计：降级单行的带宽
  // 预留要与 buildLabelPlan 的降级判定同一条件、同一口径——需要 zoneScale.plotHeight）

  // ---- 分离显示 Y 轴（2026-12-03 Eason：默认拉齐 + 仅最左侧一根共享 Y 轴，可在设置齿轮取消勾选改为逐面板自适应）：
  //      · yAlign = true（默认）：按当前同屏可见分图（如 1–3 / 6）的系列并集算一套 computeYAxis，
  //        最左侧渲染唯一 SplitAxisColumn（与品牌分列同版式），每张卡片 axisChrome=false，
  //        避免屏幕外高低价面板撑出上下大段空白，也不再重复画 3 根 Y 轴；
  //      · yAlign = false（齿轮取消勾选）：每张面板自带 Y 轴、按各自系列与面板限位独立 computeYAxis，再补齐同高。 ----
  // 当前面板（分图）：鼠标所在面板；没悬停 / 已被隐藏 → 第一张可见面板。限位按签名判有效（过期 = 自动）
  const activePanel = splitActive ? (visOrderedPanels.find((p) => p.key === activePanelKey) ?? visOrderedPanels[0] ?? null) : null;
  const panelLimitSigOf = useCallback((pKey: string): string => `${limitScopeSig}#${pKey}`, [limitScopeSig]);
  const panelLimitOf = useCallback((key: string): YLimitState => {
    const e = panelLimits[key];
    return e && e.sig === panelLimitSigOf(key) && (e.min != null || e.max != null) ? { min: e.min, max: e.max } : AUTO_Y_LIMIT;
  }, [panelLimits, panelLimitSigOf]);
  const activePanelLimit = useMemo(
    () => (splitActive && !yAlign && activePanel ? panelLimitOf(activePanel.key) : yLimitLive),
    [splitActive, yAlign, activePanel, panelLimitOf, yLimitLive],
  );
  const hasAnyPanelYLimit = useMemo(() => {
    if (!splitActive || yAlign) return yLimitLive.min != null || yLimitLive.max != null;
    return visOrderedPanels.some((p) => {
      const lim = panelLimitOf(p.key);
      return lim.min != null || lim.max != null;
    });
  }, [splitActive, yAlign, yLimitLive, visOrderedPanels, panelLimitOf]);
  const splitScalePrevRef = useRef<Record<string, YScale>>({});
  const splitPrevVisibleSigRef = useRef<string | null>(null);
  const splitBaseRef = useRef<{ key: string; intervalUsd: Record<string, number> } | null>(null);
  const frozenPanelPlansRef = useRef<Record<string, { scale: YScale; volH: number }> | null>(null);
  const panelScalePlans = useMemo(() => {
    const m: Record<string, { scale: YScale; volH: number }> = {};
    if (!splitActive) return m;
    if (adjusting && frozenPanelPlansRef.current) return frozenPanelPlansRef.current;
    const sameVisiblePage = splitPrevVisibleSigRef.current === visibleSlotKeySig;
    if (yAlign) {
      const pageSeries = visibleSlotPanels.flatMap((p) => p.vis);
      const allVisSeries = visOrderedPanels.flatMap((p) => p.vis);
      const hasPageData = collectVisibleValues(pageSeries, state.priceTypes).length > 0;
      const hasAnyData = hasPageData || collectVisibleValues(allVisSeries, state.priceTypes).length > 0;
      if (!hasAnyData) return m;
      const fallbackSeries = hasPageData ? pageSeries : allVisSeries;
      const seriesGroups = hasPageData ? visibleSlotPanels.map((p) => p.vis) : visOrderedPanels.map((p) => p.vis);
      const ALIGN_KEY = '__aligned__';
      const hasAlignedManual = yLimitLive.min != null || yLimitLive.max != null;
      const frozen =
        !hasAlignedManual && splitBaseRef.current && splitBaseRef.current.key === yAdaptKey && splitBaseRef.current.intervalUsd[ALIGN_KEY] != null
          ? { intervalUsd: splitBaseRef.current.intervalUsd[ALIGN_KEY] }
          : undefined;
      const alignedPrev = sameVisiblePage ? splitScalePrevRef.current[ALIGN_KEY] : undefined;
      let scale = computeYAxis({
        series: fallbackSeries,
        seriesGroups,
        priceTypes: state.priceTypes,
        sliderScale,
        allowBreak: false,
        perUsd: perUsdOf(state.currency),
        prev: alignedPrev,
        freeze: frozen,
        yMin: yLimitLive.min,
        yMax: yLimitLive.max,
      });
      const hasAlignedVolume = volumeOn && visOrderedPanels.some((p) => panelExtra[p.key]?.volumes != null);
      let volH = 0;
      if (hasAlignedVolume) {
        const breaks = scale.breaks.length * BREAK_PX;
        const unit = scale.plotHeight - breaks;
        const totalH0 = panelGridTop + scale.plotHeight + GRID.bottom;
        volH = Math.max(40, Math.round(totalH0 * VOL_BAND_RATIO));
        if (unit > 0) {
          const targetPlot = Math.max(breaks + TICK_PX, scale.plotHeight - volH);
          const sEff = Math.min(3, Math.max(0.5, ((targetPlot - breaks) / unit) * sliderScale));
          scale = computeYAxis({
            series: fallbackSeries,
            seriesGroups,
            priceTypes: state.priceTypes,
            sliderScale: sEff,
            allowBreak: false,
            perUsd: perUsdOf(state.currency),
            prev: alignedPrev,
            freeze: frozen,
            yMin: yLimitLive.min,
            yMax: yLimitLive.max,
          });
        }
      }
      const sharedPlan = { scale, volH };
      for (const p of visOrderedPanels) {
        m[p.key] = sharedPlan;
      }
      return m;
    }
    for (const p of visOrderedPanels) {
      if (collectVisibleValues(p.vis, state.priceTypes).length === 0) continue;
      const lim = panelLimitOf(p.key);
      const hasPanelManual = lim.min != null || lim.max != null;
      const frozen =
        !hasPanelManual && splitBaseRef.current && splitBaseRef.current.key === yAdaptKey && splitBaseRef.current.intervalUsd[p.key] != null
          ? { intervalUsd: splitBaseRef.current.intervalUsd[p.key] }
          : undefined;
      let scale = computeYAxis({
        series: p.vis,
        priceTypes: state.priceTypes,
        sliderScale,
        allowBreak: false,
        perUsd: perUsdOf(state.currency),
        prev: splitScalePrevRef.current[p.key],
        freeze: frozen, // 非触发时机冻结步长（格数随范围自然伸缩）
        yMin: lim.min, // 该面板自己的上下限（第六轮待办②）；null = 自动
        yMax: lim.max,
      });
      const hasPanelVolume = volumeOn && panelExtra[p.key]?.volumes != null;
      let volH = 0;
      if (hasPanelVolume) {
        // 量带规划逐面板同算法同比例（与合并图 volPlan 一致）：量带 = 压缩前总高 × 30%
        const breaks = scale.breaks.length * BREAK_PX;
        const unit = scale.plotHeight - breaks;
        const totalH0 = panelGridTop + scale.plotHeight + GRID.bottom;
        volH = Math.max(40, Math.round(totalH0 * VOL_BAND_RATIO));
        if (unit > 0) {
          const targetPlot = Math.max(breaks + TICK_PX, scale.plotHeight - volH);
          const sEff = Math.min(3, Math.max(0.5, ((targetPlot - breaks) / unit) * sliderScale));
          scale = computeYAxis({
            series: p.vis,
            priceTypes: state.priceTypes,
            sliderScale: sEff,
            allowBreak: false,
            perUsd: perUsdOf(state.currency),
            prev: splitScalePrevRef.current[p.key],
            freeze: frozen,
            yMin: lim.min, // 量层只压缩绘图区高度，不改轴的范围（2026-12-04 审计 B-09：此前漏传，开「量」后该面板的上下限被丢掉）
            yMax: lim.max,
          });
        }
      }
      m[p.key] = { scale, volH };
    }
    // 一排可见面板的绘图区等高：自动面板仅按自动面板的最高值补齐（不被邻卡巨大的手动 Y 轴范围塞入大片空白格），
    // 再将绘图区较矮的面板（含手动设窄范围面板）仅做像素等高对齐（保持其 Y 值域不变），确保时间轨与底卡水平齐平
    const visKeySet = new Set(visibleSlotPanels.map((p) => p.key));
    const autoVisHeights = Object.entries(m)
      .filter(([k]) => {
        if (!visKeySet.has(k)) return false;
        const lim = panelLimitOf(k);
        return lim.min == null && lim.max == null;
      })
      .map(([, x]) => x.scale.plotHeight);
    const allAutoHeights = Object.entries(m)
      .filter(([k]) => {
        const lim = panelLimitOf(k);
        return lim.min == null && lim.max == null;
      })
      .map(([, x]) => x.scale.plotHeight);
    const targetH = Math.max(0, ...(autoVisHeights.length > 0 ? autoVisHeights : allAutoHeights));
    for (const k of Object.keys(m)) {
      if (!visKeySet.has(k)) continue;
      const limited = panelLimitOf(k);
      if (limited.min == null && limited.max == null && targetH > 0) {
        m[k] = { ...m[k], scale: padYScaleToHeight(m[k].scale, targetH) };
      }
    }
    const rowMaxPlotHeight = Math.max(
      0,
      ...Object.entries(m)
        .filter(([k]) => visKeySet.has(k))
        .map(([, x]) => x.scale.plotHeight),
    );
    if (rowMaxPlotHeight > 0) {
      for (const k of Object.keys(m)) {
        if (!visKeySet.has(k)) continue;
        const curH = m[k].scale.plotHeight;
        if (curH > 0 && curH < rowMaxPlotHeight) {
          m[k] = { ...m[k], scale: scaleToDisplay(m[k].scale, rowMaxPlotHeight / curH) };
        }
      }
    }
    return m;
  }, [splitActive, yAlign, adjusting, visibleSlotPanels, visibleSlotKeySig, visOrderedPanels, state.priceTypes, sliderScale, state.currency, volumeOn, panelExtra, panelGridTop, yAdaptKey, panelLimitOf, yLimitLive]);
  // 基线在渲染提交后写入（渲染期写 ref 会被并发渲染污染）；刷选拖动中不更新；手动上下限不覆写自动步长基线
  useEffect(() => {
    if (adjusting) return;
    if (!splitActive) {
      frozenPanelPlansRef.current = null;
      splitBaseRef.current = null;
      splitScalePrevRef.current = {};
      splitPrevVisibleSigRef.current = null;
      return;
    }
    frozenPanelPlansRef.current = panelScalePlans;
    const prevBase = splitBaseRef.current?.key === yAdaptKey ? splitBaseRef.current.intervalUsd : {};
    const intervalUsd: Record<string, number> = {};
    const prev: Record<string, YScale> = {};
    if (yAlign) {
      const first = Object.values(panelScalePlans)[0];
      if (first) {
        if (yLimitLive.min == null && yLimitLive.max == null) {
          intervalUsd.__aligned__ = first.scale.intervalUsd;
        } else if (prevBase.__aligned__ != null) {
          intervalUsd.__aligned__ = prevBase.__aligned__;
        }
        prev.__aligned__ = first.scale;
      }
    } else {
      for (const [k, plan] of Object.entries(panelScalePlans)) {
        const lim = panelLimitOf(k);
        if (lim.min == null && lim.max == null) {
          intervalUsd[k] = plan.scale.intervalUsd;
        } else if (prevBase[k] != null) {
          intervalUsd[k] = prevBase[k];
        }
        prev[k] = plan.scale;
      }
    }
    splitBaseRef.current = { key: yAdaptKey, intervalUsd };
    splitScalePrevRef.current = prev;
    splitPrevVisibleSigRef.current = visibleSlotKeySig;
  }, [splitActive, yAlign, panelScalePlans, adjusting, yAdaptKey, visibleSlotKeySig, yLimitLive, panelLimitOf]);
  // 名称带宽预留与「两行降级单行」判定同源（2026-11-18 审计：降级后单行全文
  // 「名称 + 配置」比两行的任一行都宽——带宽仍按两行预留会横向溢出名称带压进
  // 绘图区）。2026-11-19 起判定走共享函数 nameZoneTwoRowDegraded（与
  // buildLabelPlan 同一函数同一条件，含生命周期行精确计高，原 18px 保守余量
  // 退役）。分离模式按面板独立判定（候选 = p.vis，仅可见产品参与布局；
  // 带宽取面板最大 = 每个面板都装得下；分图逐面板 Y 后绘图区高也逐面板独立，
  // 降级判定取各面板自己的 plotHeight）。
  // 2026-11-28（Eason「显示全名」）：带宽、降级、折行统一走 nameZonePlan——名称按药丸
  // 真实字体量宽，上限内单行放得下全名；超出上限的折行（行高计入降级判定）。
  const { nameZoneW, panelNameZoneWMap } = useMemo(() => {
    const widthOf = (list: Series[], plotH: number): number =>
      nameZonePlan(
        // 合并图与产品组分图均传入 hidePillBrand（药丸内不渲染品牌词），算带宽同步去 brandWord 避免左缘虚胖
        list.map((s) => {
          const meta = seriesPillMetaOf(s);
          return meta.brandWord ? { ...meta, brandWord: null } : meta;
        }),
        plotH,
        () => false,
      ).width;
    if (splitActive) {
      const map: Record<string, number> = {};
      let w = 0;
      for (const p of visOrderedPanels) {
        const pw = widthOf(p.vis, panelScalePlans[p.key]?.scale.plotHeight ?? Number.POSITIVE_INFINITY);
        map[p.key] = pw;
        if (pw > w) w = pw;
      }
      return { nameZoneW: w, panelNameZoneWMap: map };
    }
    return {
      nameZoneW: widthOf(chartSeries, yFinal.plotHeight),
      panelNameZoneWMap: {} as Record<string, number>,
    };
  }, [splitActive, visOrderedPanels, panelScalePlans, chartSeries, yFinal, state.granularity]);
  const gridLeft = estGridLeft(state.currency, showYTicks, showTiers, yAxisTickTexts, nameZoneW);
  // 2026-12-11 Eason：产品组与品牌分列卡片名称统一压在左上角圆角缺角边缘（13px 加粗，与现行字号一致）；
  // 滚动容器顶部垫高 SCROLL_PAD_TOP = 11px 容纳标题上探半高，左轴列偏移同步对齐为 SCROLL_PAD_TOP + PANEL_HEAD_H + 1。
  const SCROLL_PAD_TOP = SPLIT_SCROLL_PAD_TOP;
  const PANEL_HEAD_H = 26;
  const PANEL_PAD_X = 8;
  const SPLIT_TRACK_MARGIN_BELOW = 6;
  // 拉齐分图的最左共享 Y 轴列（与品牌分列 ColumnsView 同款）：只显示唯一一根 Y 轴
  const alignedPlan = useMemo(
    () => (splitActive && yAlign ? (Object.values(panelScalePlans)[0] ?? null) : null),
    [splitActive, yAlign, panelScalePlans],
  );
  const alignedTickTexts = useMemo(() => (alignedPlan ? axisTickTextsOf(alignedPlan.scale) : []), [alignedPlan]);
  const alignedAxisW = useMemo(
    () => (alignedPlan ? splitAxisWidth(state.currency, showYTicks, showTiers, alignedTickTexts) : 0),
    [alignedPlan, state.currency, showYTicks, showTiers, alignedTickTexts],
  );
  const alignedTierValues = useMemo(
    () => (alignedPlan ? collectTierValues(visibleSlotPanels.flatMap((p) => p.vis), state.priceTypes) : []),
    [alignedPlan, visibleSlotPanels, state.priceTypes],
  );
  const showSharedLeftAxis = splitActive && yAlign && yAxisVisible && alignedPlan != null && alignedAxisW > 0;
  const showYAlignToggle = splitActive && yAxisVisible && visOrderedPanels.length > 1 && visOrderedPanels.some((p) => panelScalePlans[p.key] != null);

  // ---- 下钻（§6.3）：seriesKey → 取数组，单组重查 ----
  const selByKey = useMemo(() => {
    const m = new Map<string, ProductSelection>();
    for (const s of [...mainSels, ...compareSels]) {
      m.set(`${s.modelId}__${s.romram.replace(/\s+/g, '')}`, s);
    }
    return m;
  }, [mainSels, compareSels]);

  const onDrill = (seriesKey: string, bucketId: string): void => {
    const s = allSeries.find((x) => x.key === seriesKey);
    const sel = [...selByKey.entries()].find(([k]) => seriesKeyMatches(seriesKey, k))?.[1];
    if (!s || !sel || state.granularity === 'week') return;
    const group: SkuGroupQuery = { modelId: sel.modelId, romram: sel.romram, skuIds: s.skuIds, isOwn: s.isOwn, platform: s.platform ?? null };
    const peerGroups = chartSeries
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

  const buildRange = (group: SkuGroupQuery, gran: Granularity, startBucket: string, endBucket: string): Series[] => {
    try {
      return buildSeries({
        groups: [group],
        granularity: gran,
        startBucket,
        endBucket,
        currency: state.currency,
        agg: state.agg,
        scope: { countryCode: state.countryCode, industry: state.industry },
      });
    } catch {
      return [];
    }
  };

  // ---- 交互 handlers ----
  const setPriceType = (key: 'discounted' | 'rrp', val: boolean): void => {
    const next = { ...state.priceTypes, [key]: val };
    if (!next.discounted && !next.rrp) return; // 至少保留一种价格
    actions.set({ priceTypes: next });
  };

  /** 多平台对比视图的底部拖块：只动查看窗口、不改筛选范围（2026-11-29 审计 P2-28）。
   *  2026-12-03 起产品组分图 / 品牌分列的时间轨不再走这里——同步态直接写筛选范围
   *  （onFilterRangeChange，与合并图底部拖块同语义），独立态只动本图窗口。 */
  const onWindowChange = (s: number, e: number): void => {
    if (!buckets[s] || !buckets[e]) return;
    const nextStart = buckets[s].id;
    const nextEnd = buckets[e].id;
    rangeWatchRef.current = { gran: state.granularity, key: `${nextStart}|${nextEnd}` };
    commitWindowIds([nextStart, nextEnd]);
    actions.set({ adaptive: false, rangeStart: nextStart, rangeEnd: nextEnd });
  };

  // 2026-11-13 时间筛选单值化：合并模式底部拖块 = 筛选范围编辑器——轨道全域 =
  // 数据全集，两手柄直接写最早/最晚时间（单值选择器只管最晚时间）。拖动 =
  // 固定范围（adaptive 置 false，退出跟随产品的默认近段窗口）。
  const onFilterRangeChange = (s: number, e: number): void => {
    if (!buckets[s] || !buckets[e]) return;
    actions.set({ adaptive: false, rangeStart: buckets[s].id, rangeEnd: buckets[e].id });
  };

  /** 独立模式下面板时间轴只动自己的生效窗口（共享窗口未变）。 */
  const onPanelWindowChange = (key: string) => (s: number, e: number): void => {
    if (!buckets[s] || !buckets[e]) return;
    commitPanelWins((prev) => ({ ...prev, [key]: [s, e] }));
  };

  // 跨面板悬停参考线：同步 = 任一面板悬停的时间列广播到全部面板（同一查看窗口，
  // 下标同义）；独立 = 各面板窗口不同，只亮本面板
  const onPanelHoverOf = (key: string) => (v: number | null): void => {
    if (synced) setSplitHoverIdx((cur) => (cur === v ? cur : v));
    else setPanelHoverIdxs((prev) => (prev[key] === v ? prev : { ...prev, [key]: v }));
  };

  const primarySyncKey = visibleSlotPanels[0]?.key ?? visOrderedPanels[0]?.key ?? null;
  const yLimitCapable = useMemo(
    () => (splitActive ? visOrderedPanels.some((p) => panelScalePlans[p.key]?.scale != null) : chartSeries.length > 0),
    [splitActive, visOrderedPanels, panelScalePlans, chartSeries.length],
  );
  const stableHasAnyPanelYLimit = useMemo(
    () => (yLimitCapable ? hasAnyPanelYLimit : false),
    [yLimitCapable, hasAnyPanelYLimit],
  );

  // ---- 渲染 ----
  // 多平台对比入口（2026-12-01 C1-2）：收进统一「⚙ 设置」左栏底部；进入多平台对比后顶部 4 视图切换常驻可达（无高亮项，点击任意视图直接退出多平台对比并落入该视图），「← 返回多产品对比」同时保留。
  return (
    <div>
      {/* 工具行（2026-12-11/12 方案 1 拍板）：左 = 4 视图平铺分段器（产品组｜品牌组｜价格摆位｜合并单图）；
          右 = 翻页 → 图例 → 唯一「⚙ 设置」（合并原 ⚙ + ⋮ + 阶梯平滑 + 缺周沿用）。 */}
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
          ) : undefined
        }
        pager={!compareTab && splitActive ? <SlotNavButtons navigation={slotNavigation} /> : undefined}
        // 图例工具（整合产品组按组分类 + 按图显隐 / 恢复 + 搜索 / 隔离）
        legend={!compareTab && (legendSeries.length > 0 || hiddenPanels.length > 0) ? (
          <LegendTools
            series={legendSeries}
            sections={legendSections}
            sectionKind={mergeView ? undefined : 'group'}
            hiddenKeys={hiddenKeys}
            onSetHidden={setHiddenKeys}
            onToggleChartHidden={splitActive ? togglePanelHidden : undefined}
            onIsolateChart={splitActive ? isolatePanel : undefined}
            onShowAllCharts={splitActive || hiddenPanels.length > 0 ? showAllPanels : undefined}
            onUnhideCharts={splitActive ? (keys) => setHiddenPanels((prev) => prev.filter((k) => !keys.includes(k))) : undefined}
            onHover={legendHover}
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
              showTiers={showTiers}
              onShowTiers={setShowTiers}
              onShowYTicks={setShowYTicks}
              tiersDefault={false}
              lineShape={lineShape}
              onLineShape={setLineShape}
              priceTypes={state.priceTypes}
              onPriceTypeToggle={setPriceType}
              tipMode={tipMode}
              onTipMode={setTipMode}
              labelMode={labelMode}
              onLabelMode={setLabelMode}
              promoBandsOn={promoBandsOn}
              onPromoBandsOn={setPromoBandsOn}
              offersOn={offersOn}
              onOffersOn={setOffersOn}
              offersAvailable={state.granularity === 'week'}
              carryGapOn={carryAvailable && carryGapOn}
              onCarryGapOn={setCarryGapOn}
              carryGapAvailable={carryAvailable}
              carryGapDisabledReason={carryDisabledReason}
              changeThreshold={changeThreshold}
              onChangeThreshold={setChangeThreshold}
            />
          ) : (
            <ChartToolbar
              key="product-settings"
              mode="unified"
              currency={state.currency}
              sliderScale={sliderScale}
              onSliderScale={setSliderScale}
              showYTicks={showYTicks}
              showTiers={showTiers}
              onShowTiers={setShowTiers}
              onShowYTicks={setShowYTicks}
              tiersDefault={false}
              lineShape={lineShape}
              onLineShape={setLineShape}
              priceTypesAfter={onlyMainCtl}
              compactLeft
              yLimit={activePanelLimit}
              hasAnyYLimit={stableHasAnyPanelYLimit}
              yLimitCapable={yLimitCapable}
              onYLimit={commitYLimit}
              yRangeScale={splitActive ? (panelScalePlans[activePanel?.key ?? '']?.scale ?? null) : yFinal}
              yLimitScopeLabel={splitActive && !yAlign && activePanel?.card.main ? modelNameOf(activePanel.card.main.modelId) : undefined}
              onlyMainActive={onlyMain.active}
              panelOptions={splitActive && !yAlign ? visOrderedPanels.map((p) => ({ key: p.key, label: panelLabelOf(p.card) })) : undefined}
              activePanelKey={activePanel?.key ?? null}
              onSelectPanel={setActivePanelKey}
              onGearOpenChange={setGearOpen}
              priceTypes={state.priceTypes}
              onPriceTypeToggle={setPriceType}
              tipMode={tipMode}
              onTipMode={setTipMode}
              labelMode={labelMode}
              onLabelMode={setLabelMode}
              pointPanelOpen={pointPanelOpen}
              onPointPanelToggle={() => setPointPanelOpen((v) => !v)}
              volumeOn={volumeOn}
              onVolumeOn={setVolumeOn}
              marginOn={splitActive ? false : marginOn}
              onMarginOn={splitActive ? undefined : setMarginOn}
              marginAvailable={!splitActive}
              volumeMode={volumeMode}
              onVolumeMode={setVolumeMode}
              promoBandsOn={promoBandsOn}
              onPromoBandsOn={setPromoBandsOn}
              offersOn={offersOn}
              onOffersOn={setOffersOn}
              offersAvailable={state.granularity === 'week'}
              carryGapOn={carryAvailable && carryGapOn}
              onCarryGapOn={setCarryGapOn}
              carryGapAvailable={carryAvailable}
              carryGapDisabledReason={carryDisabledReason}
              changeThreshold={changeThreshold}
              onChangeThreshold={setChangeThreshold}
              onOpenPlatformCompare={() => setPriceSubview('platforms')}
            />
          )
        }
      />
      {/* 合并模式没有顶排药丸带（2026-11-07 Eason 采纳 A）：品牌信息由名称带（悬停展开）
          与悬停明细卡（产品名前品牌）承接；分离模式的药丸在各面板头内 */}

      {/* 纠错模式状态条：通过右侧悬浮球开启后出现，不占图表宽度（含多平台对比视图） */}
      {props.fixMode && (
        <div data-export-hide="true">
          <FixModeBar onExit={() => props.onExitFixMode?.()} />
        </div>
      )}

      {/* 图主体 + 图右侧时点面板（第112轮）：flex 行 = [图列 flex1][时点面板 336px]。
          时点摘要仅由标题行「时点摘要」按钮手动展开，收起时面板不渲染、图占满整行。
          （Y 轴纯自适应；合并模式的系列页签仍在工具行居中承载）。
          分离显示：多 ROM 勾选时主图变为单行横向轨道——每面板一个
          ROM+其对标竞品，共享 Y 轴（并集算一次受控传入）、X 轴各面板独立绘制；
          共享刷选条联动全部面板；系列页签按面板拆开、放各卡片顶部居中（第七十五轮）。
          第五十四轮追补：工具行不再随面板重复——面板网格上方常驻一条（ChartToolbar），
          面板 chrome=false，全部视图开关由常驻行统一控制 */}
      <div style={{ display: 'flex', flexDirection: pointPanelStacked ? 'column' : 'row', gap: 10, alignItems: 'stretch' }}>
        <div style={{ flex: pointPanelStacked ? '0 0 auto' : '1 1 0', minWidth: 0, position: 'relative' }}>
          {/* 多平台对比页签（第一百六十四轮）：次级界面 = 单产品筛选器 + 店铺
              chips + 主界面同款 Chart；时间窗/视图开关与主图共用，页签互切不重置 */}
          {compareTab ? (
            <PlatformCompareView
              chrome={false}
              preset={compareInit}
              buckets={buckets}
              win={win}
              filterBounds={filterBounds}
              adjusting={adjusting}
              onWindowChange={onWindowChange}
              onAdjusting={setAdjusting}
              sliderScale={sliderScale}
              onSliderScale={setSliderScale}
              showYTicks={showYTicks}
              showTiers={showTiers}
              onShowTiers={setShowTiers}
              onShowYTicks={setShowYTicks}
              lineShape={lineShape}
              onLineShape={setLineShape}
              carrySingleGap={carryAvailable && carryGapOn} // 缺周沿用（2026-11-28）：多平台对比与主图同开关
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
              onPlatformWindow={(groups, detailBuckets) => {
                onSeriesWindowRef.current?.(groups, detailBuckets);
              }}
            />
          ) : splitActive ? (
        <div className="lpl-fade-in">
          {/* 分离面板：所有卡片固定在同一横向轨道，轨道超出视口时横向滚动。
              每行最多 3 个，按所选面板数自适应，卡片保持最小宽度以避免图表与系列名拥挤。
              （189 定版：多产品/多平台互切用轻微淡入——分支根挂 lpl-fade-in，重挂即重放）
              第六轮 E8②：每张面板自带 Y 轴（按自己数据自适应），共享轴列退役；
              第六轮 E6：面板显隐 / ‹ › 换位按钮在卡片左上角（内容上方） */}
          <div
            style={{
              position: 'relative',
              display: 'flex',
              alignItems: 'flex-start',
              gap: space.md,
              marginBottom: space.sm,
            }}
          >
            {/* Y 轴拉齐按钮固定位锚点（2026-12-12 Eason：按与不按零位移，同坐标同宽）：
                拉齐态右缘齐左共享轴刻度，独立态左缘齐首卡内缘，均稳坐 USD 标题正上方 */}
            {showYAlignToggle && (
              <div
                data-testid="y-align-anchor"
                data-export-hide="visibility"
                style={{
                  position: 'absolute',
                  left: Y_ALIGN_ANCHOR_LEFT,
                  top: Y_ALIGN_ANCHOR_TOP,
                  display: 'flex',
                  zIndex: 11,
                  borderRadius: radius.control,
                  boxShadow: !yAlign ? `0 0 0 3px ${color.canvas}` : undefined,
                  opacity: !yAlign && splitTrackScrolling ? 0.18 : 1,
                  pointerEvents: !yAlign && splitTrackScrolling ? 'none' : 'auto',
                  transition: 'opacity 140ms ease',
                }}
              >
                <YAlignPill aligned={yAlign} onToggle={() => setYAlign((v) => !v)} />
              </div>
            )}
            {/* 拉齐分图共享 Y 轴列（2026-12-12 Eason：轴顶仅留纯币种单位，去掉冗余「价格」二字；
                取消拉齐后整列隐藏释放宽度，各卡自有 Y 轴顶按同一基线显币种单位） */}
            {showSharedLeftAxis && alignedPlan && (
              <div
                data-testid="split-shared-y-axis"
                style={{
                  flex: `0 0 ${Math.max(alignedAxisW, alignedAxisW > 0 ? priceHeaderMinWidth(state.currency, showYAlignToggle) : 0)}px`,
                  paddingTop: SCROLL_PAD_TOP + PANEL_HEAD_H + 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-end',
                  flexShrink: 0,
                  overflow: 'visible',
                }}
              >
                <SplitAxisColumn
                  yScale={alignedPlan.scale}
                  currency={state.currency}
                  industry={state.industry}
                  gridLeft={alignedAxisW}
                  panelGridTop={panelGridTop}
                  showYTicks={showYTicks}
                  showTiers={showTiers}
                  showPriceHeader
                  tickTexts={alignedTickTexts}
                  tierValues={alignedTierValues}
                />
                {volumeOn && alignedPlan.volH > 0 && <div style={{ height: alignedPlan.volH, flexShrink: 0 }} />}
              </div>
            )}
            {/* price-trend-split-body = 面板滚动区 + 底部滑动块的共同父级：滑动块「鼠标在分图区域内」
                （加重档）的判定范围（index.css .price-trend-split-body:hover） */}
            <div className="price-trend-split-body" style={{ flex: '1 1 0', minWidth: 0 }}>
              {/* 滚动容器就是卡片的父级（卡片是它的直接子元素）：翻页钩子 useSlotNavigation 按「滚动
                  容器的直接子元素 = 一张张卡片」定位目标卡片——卡片外不能再包一层（此前包了一层，
                  分图翻页只改范围文字、轨道不滚）。外层这枚 relative 盒给轨道左下角的「轴同步」定位 */}
              <div style={{ position: 'relative' }}>
                <div
                  ref={setSplitTrackRef}
                  className="price-trend-split-scroll"
                  role="region"
                  aria-label="分离走势面板，可横向滚动"
                  tabIndex={0}
                  onScroll={onSplitTrackScroll}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: space.md,
                    overflowX: 'auto',
                    overflowY: 'hidden',
                    scrollSnapType: 'x proximity',
                    scrollbarGutter: 'stable',
                    boxSizing: 'border-box',
                    height: splitTrackHeight,
                    padding: `${SCROLL_PAD_TOP}px 0 ${SPLIT_TRACK_PAD_BOTTOM}px`,
                  }}
                >
                    {visOrderedPanels.map((p, pi) => {
                    const isDragging = cardDrag.isDraggingCard(p.key);
                    const handleProps = cardDrag.dragHandleProps(p.key);
                    // 本面板生效窗口（同步 = 共享窗口；独立 = 面板自己的窗口）
                    const pw = effWins[p.key] ?? ([win.s, win.e] as [number, number]);
                    // 第六轮 E8②：本面板自己的 Y 轴模型（量层开启 = 压缩后模型）
                    const plan = panelScalePlans[p.key] ?? null;
                    const scale = plan?.scale;
                    const panelTickTexts = scale ? axisTickTextsOf(scale) : [];
                    const cardNameZoneW = panelNameZoneWMap[p.key] ?? nameZoneW;
                    const panelGridLeft = estGridLeft(state.currency, showYTicks, showTiers, panelTickTexts, cardNameZoneW);
                    const panelVolActive = volumeOn && (plan?.volH ?? 0) > 0;
                    const trackSpacerW = splitGeomByKey[p.key]?.plotLeft ?? (yAlign ? cardNameZoneW : panelGridLeft);
                    const panelHidden = hiddenPanels.includes(p.key);
                    const lastGuard = visOrderedPanels.length <= 1;
                    return (
                      <div
                        key={p.key}
                        ref={cardDrag.setCardRef(p.key)}
                        onMouseEnter={() => {
                          if (!gearOpen) setActivePanelKey(p.key);
                        }}
                        style={{
                          flex: `0 0 calc((100% - ${(splitColumns - 1) * Number(space.md)}px) / ${splitColumns})`,
                          minWidth: 0,
                          position: 'relative',
                          display: 'flex',
                          flexDirection: 'column',
                          border: `1px solid ${isDragging ? color.link : color.hairline}`,
                          borderRadius: radius.card,
                          padding: `0 ${PANEL_PAD_X}px`,
                          background: color.canvas,
                          boxSizing: 'border-box',
                        }}
                      >
                        {/* 2026-12-11/12 Eason：组名压在左上角圆角缺角边缘；取消 Y 轴同步时首可见卡标题让出左侧固定「Y 轴同步」胶囊位 */}
                        <span
                          data-testid="panel-notch-title"
                          title={panelLabelOf(p.card)}
                          onPointerDown={handleProps.onPointerDown}
                          style={{
                            position: 'absolute',
                            top: -1,
                            left: !yAlign && showYAlignToggle && p.key === primarySyncKey ? Y_ALIGN_NOTCH_SHIFT_LEFT : 10,
                            transform: 'translateY(-50%)',
                            zIndex: 10,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '0 6px',
                            background: color.canvas,
                            maxWidth: !yAlign && showYAlignToggle && p.key === primarySyncKey ? `calc(100% - ${Y_ALIGN_NOTCH_SHIFT_LEFT + 18}px)` : 'calc(100% - 28px)',
                            lineHeight: '18px',
                            ...handleProps.style,
                          }}
                        >
                          <span
                            style={{
                              fontSize: 13,
                              fontWeight: 600,
                              color: color.ink,
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {panelLabelOf(p.card)}
                          </span>
                          <span className="tnum" style={{ fontSize: 11, color: color.mute, whiteSpace: 'nowrap', flexShrink: 0 }}>
                            {p.all.length} 款
                          </span>
                        </span>
                        {/* 卡内顶行：显隐 / 换位 / 拖拽把手居右，错开左上角缺角标题下缘 */}
                        <div
                          data-export-hide="visibility"
                          onPointerDown={handleProps.onPointerDown}
                          style={{
                            height: PANEL_HEAD_H,
                            boxSizing: 'border-box',
                            padding: '8px 4px 0',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'flex-end',
                            gap: 4,
                            minWidth: 0,
                            ...handleProps.style,
                          }}
                        >
                          <PanelToolBtn
                            testid={`panel-hide-${p.key}`}
                            label={panelHidden ? '显示该面板' : '隐藏该面板'}
                            onClick={(e) => {
                              if (!panelHidden && !lastGuard) {
                                const leadBrand = p.card.main ? brandOfModel(p.card.main.modelId) : '';
                                flyToLegend({
                                  sourceEl: e.currentTarget,
                                  label: `产品组「${panelLabelOf(p.card)}」`,
                                  dotColor: leadBrand ? brandColorOf(leadBrand) : color.link,
                                });
                              }
                              togglePanelHidden(p.key);
                            }}
                            disabled={lastGuard}
                            active={false}
                          >
                            <EyeInvisibleOutlined style={{ fontSize: 10 }} />
                          </PanelToolBtn>
                          <PanelToolBtn
                            testid={`panel-move-prev-${p.key}`}
                            label="向前换位"
                            onClick={() => movePanelDir(p.key, -1)}
                            disabled={pi === 0}
                          >
                            <LeftOutlined style={{ fontSize: 9 }} />
                          </PanelToolBtn>
                          <PanelToolBtn
                            testid={`panel-move-next-${p.key}`}
                            label="向后换位"
                            onClick={() => movePanelDir(p.key, 1)}
                            disabled={pi === visOrderedPanels.length - 1}
                          >
                            <RightOutlined style={{ fontSize: 9 }} />
                          </PanelToolBtn>
                          {visOrderedPanels.length > 1 && (
                            <span
                              role="button"
                              data-drag-grip="true"
                              aria-label={`拖动调整 ${panelLabelOf(p.card)} 面板位置`}
                              title="拖动调整面板顺序"
                              onPointerDown={handleProps.onPointerDown}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                flexShrink: 0,
                                color: isDragging ? color.link : color.mute,
                                ...handleProps.style,
                              }}
                            >
                              <HolderOutlined style={{ fontSize: 10 }} />
                            </span>
                          )}
                        </div>
                        <Chart
                          /* 选区态所有线都留着（与合并图同规则），竞品自身的变化靠线末标注体现 */
                          series={p.vis}
                          hiddenKeys={hiddenKeys}
                          tipBand="bottom"
                          timeTrackSlot={(
                            <div data-export-hide="true" style={{ display: 'flex', alignItems: 'center', margin: `2px ${panelVolActive ? VOL_AXIS_RIGHT_W : GRID.right}px ${SPLIT_TRACK_MARGIN_BELOW}px 0` }}>
                              <div
                                style={{
                                  minWidth: trackSpacerW,
                                  flexShrink: 0,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'flex-start',
                                  paddingRight: 8,
                                  boxSizing: 'border-box',
                                }}
                              >
                                {visOrderedPanels.length > 1 && (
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
                                  s={synced ? win.s : pw[0]}
                                  e={synced ? win.e : pw[1]}
                                  granularity={state.granularity}
                                  onChange={synced ? onFilterRangeChange : onPanelWindowChange(p.key)}
                                  onAdjusting={setAdjusting}
                                  labels={synced ? TRACK_LABELS.filter : TRACK_LABELS.panel}
                                />
                              </div>
                            </div>
                          )}
                          nameSeries={p.all}
                          onToggleHidden={toggleLegend}
                          hidePillBrand // 第六轮 E7：产品组分图侧边药丸也不显示品牌词（与合并图 / 分列一致）
                          brush={brushInWindow(rangeSynced ? brushRange : (panelBrushes[p.key] ?? null), pw[0], pw[1])}
                          onBrushChange={(r) => {
                            const abs: [number, number] | null = r ? [r[0] + pw[0], r[1] + pw[0]] : null;
                            if (rangeSynced) {
                              setBrushRange(abs);
                            } else {
                              const nextMap: Record<string, [number, number] | null> = { ...panelBrushesRef.current, [p.key]: abs };
                              panelBrushesRef.current = nextMap;
                              setPanelBrushes(nextMap);
                              if (abs) {
                                setLastBrushPanel(p.key);
                              } else {
                                const liveFallback = visOrderedPanels.find((vp) => vp.key !== p.key && nextMap[vp.key] != null)?.key ?? null;
                                setLastBrushPanel((cur) => (cur === p.key || (cur != null && nextMap[cur] == null) ? liveFallback : cur));
                                if (!liveFallback && synced) setRangeSynced(true);
                              }
                            }
                          }}
                          rangeMode={panelRangeModes[p.key] ?? rangeMode}
                          onRangeMode={(m) => setPanelRangeMode(p.key, m)}
                          rulerKey={panelExtra[p.key]?.diffBaseKey ?? null}
                          granularity={state.granularity}
                          currency={state.currency}
                          priceTypes={state.priceTypes}
                          tipMode={tipMode}
                          gridLeft={yAlign ? cardNameZoneW : panelGridLeft}
                          gridTop={panelGridTop}
                          chrome={false} // 面板不渲染设置行（第五十四轮追补）：统管权在上方常驻行
                          axisChrome={yAlign ? false : undefined}
                          axisTickTexts={yAlign ? undefined : panelTickTexts}
                          showYTicks={showYTicks}
                          showTiers={showTiers}
                          enableDrill={state.granularity !== 'week'}
                          enableOffer={state.granularity === 'week' && offersOn}
                          onDrill={makePanelDrill(p)}
                          windowKey={`${pw[0]}:${pw[1]}:${p.key}`}
                          yScale={scale ?? undefined}
                          nameZoneWidth={cardNameZoneW} // 第196轮整改3（复检定版）：名称带恢复（刻度右→绘图区左、线位对齐）
                          paneLabels={!yAlign && yAxisVisible} // 拉齐模式由最左共享轴列渲染，关 Y 轴时不残留浮空 USD 标题
                          paneLabelLayout="head" // 2026-11-07 稳定版三轮：标题独占行（2026-11-27 起唯一口径）
                          paneLabelPriceTop={!yAlign && showYAlignToggle ? Y_ALIGN_PRICE_HEADER_TOP : undefined}
                          rangeSyncAction={visOrderedPanels.length > 1 && synced ? <RangeDetachPill rangeSynced={rangeSynced} onToggle={toggleRangeSynced} /> : undefined}
                          margins={panelExtra[p.key]?.margins ?? undefined} // 第196轮整改4：销毛迷你卡（我司主品）
                          marginMiniOn={marginOn} // 2026-11-17：销毛率小卡开关（与合并图同开关）
                          volumeOn={panelVolActive} // 第196轮整改5：量层（仅存在有效我司销量时占位与渲染）
                          volumeMode={volumeMode}
                          volumeColor={panelExtra[p.key]?.volumeColor}
                          volumes={panelExtra[p.key]?.volumes ?? undefined}
                          volumeHeight={plan?.volH ?? 0}
                          volumeOwner={panelExtra[p.key]?.volumeOwner ?? null} // 复检五件套：面板各自主品
                          legendHoverKey={panelLegendHover?.panel === p.key ? panelLegendHover.key : null}
                          lineShape={lineShape}
                          carrySingleGap={carryAvailable && carryGapOn} // 缺周沿用（2026-11-28）：分离面板与合并图同开关
                          labelMode={labelMode} // 第一百一十四轮：价格显示 详细/精简
                          promoBandsOn={promoBandsOn}
                          promoBands={panelPromoBands[p.key] ?? []}
                          changeThreshold={changeThreshold}
                          showXLabels // 第一百五十二轮追补：分离面板同恢复图内时间轴（与合并主图
                          // 同口径——周 YYYYWxx、axisTickPlan 抽稀；下方 SplitTimeTrack 保留
                          // 拖柄调整与首尾/跨年标注）
                          onGeom={getSplitGeomCb(p.key)}
                          xTickStep={splitXTickStepByN.get(pw[1] - pw[0] + 1)}
                          crosshairIdx={synced ? splitHoverIdx : panelHoverIdxs[p.key] ?? null}
                          onCrosshairMove={onPanelHoverOf(p.key)}
                          crosshairYBus={yAlign && synced ? crosshairYBusRef.current : null}
                          fixMode={props.fixMode}
                          onFixPointClick={(seriesKey, bucketId, ptInfo) => {
                            const s = p.series.find((x) => x.key === seriesKey) ?? null;
                            const pt = s?.points.find((x) => x.bucketId === bucketId);
                            const sel = [...selByKey.entries()].find(([k]) => seriesKeyMatches(seriesKey, k))?.[1];
                            const activePlatform =
                              ptInfo?.platform ??
                              pt?.platform ??
                              state.platform?.platforms?.[0] ??
                              s?.platform?.platforms?.[0] ??
                              null;
                            navigateToFixHref(
                              fixHrefOf(
                                {
                                  seriesKey,
                                  skuId: ptInfo?.skuId ?? pt?.candSkuId ?? s?.skuIds[0] ?? null,
                                  brand: s?.brand ?? null,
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
                          emptyHint={
                            p.failed
                              ? LOAD_ERROR_HINT
                              : p.all.length > 0 && p.vis.length === 0
                                ? '该组已选产品均已隐藏，点击顶部图例恢复'
                                : '该配置在所选时间范围内无数据'
                          }
                        />
                      </div>
                    );
                    })}
                </div>
              </div>
              {/* 常驻横向滑动块（第七十九轮）：轨道溢出时出现，拖拽/点按均可移动查看 */}
              <SplitScrollBar trackRef={splitScrollRef} contentKey={visOrderedPanels.length} />
            </div>
          </div>
          {/* 第一百三十一轮波2：分离模式底部共享 XBrush 退役——时间筛选器已上移顶部
              筛选条，共享/独立窗口调整由各面板底部 SplitTimeTrack（+「同步」开关）
              全权承担，底部不再有重复的时间条 */}
        </div>
      ) : (
        <div className="lpl-fade-in">
          {/* 产品药丸与工具行已在图主体外统一渲染；图表本身只保留绘图区。
              第六轮 E5：合并图回到跟随鼠标的图内浮卡（列顶固定带只在分列视图 ≥2 列时用） */}
          <Chart
            chrome={false}
            hidePillBrand // 第六轮 E7：产品组合并图侧边药丸不显示品牌词
            tipBand="bottom"
            timeTrackSlot={
              buckets.length > 0 && visSeries.length > 0 ? (
                <div data-export-hide="true" style={{ margin: `2px ${volumeOn && mergedVolH > 0 ? VOL_AXIS_RIGHT_W : GRID.right}px 6px ${gridLeft}px` }}>
                  <SplitTimeTrack
                    ids={bucketIds}
                    lo={0}
                    hi={buckets.length - 1}
                    s={win.s}
                    e={win.e}
                    granularity={state.granularity}
                    onChange={onFilterRangeChange}
                    onAdjusting={setAdjusting}
                    labels={TRACK_LABELS.filter}
                  />
                </div>
              ) : undefined
            }
            tipMode={tipMode}
            onTipMode={setTipMode}
            onLabelMode={setLabelMode}
            pointPanelOpen={pointPanelOpen}
            onPointPanelToggle={() => setPointPanelOpen((v) => !v)}
            series={chartSeries}
            hiddenKeys={hiddenKeys}
            nameSeries={visSeries}
            onToggleHidden={toggleLegend}
            brush={mergedBrush}
            onBrushChange={onMergedBrush}
            rangeMode={rangeMode}
            onRangeMode={setRangeMode}
            rulerKey={rangeFocusKey ?? rangeMainKey}
            granularity={state.granularity}
            currency={state.currency}
            priceTypes={state.priceTypes}
            gridLeft={gridLeft}
            gridTop={panelGridTop}
            showXLabels // 第一百五十二轮：图内恢复独立时间轴（业务意见）——周刻度 YYYYWxx、
            // 密度按 axisTickPlan 抽稀；底部轨道收敛为拖柄/跨年标注的查看窗口毛刷
            nameZoneWidth={nameZoneW} // 第196轮整改3：名称带恢复（与图顶品牌图例带并存）
            paneLabels={yAxisVisible} // 2026-11-06：名称带列顶部写币种单位；关 Y 轴时不残留浮空标题
            paneLabelLayout="head" // 2026-11-07 稳定版三轮：标题独占行、左缘对齐轴列（2026-11-27 起唯一口径）
            axisTickTexts={yAxisTickTexts} // 第196轮整改2：仅刻度场景轴列宽随内容自适应
            fixMode={props.fixMode}
            onFixPointClick={(seriesKey, bucketId, ptInfo) => {
              const s = allSeries.find((x) => x.key === seriesKey) ?? null;
              const pt = s?.points.find((x) => x.bucketId === bucketId);
              const sel = [...selByKey.entries()].find(([k]) => seriesKeyMatches(seriesKey, k))?.[1];
              const activePlatform =
                ptInfo?.platform ??
                pt?.platform ??
                state.platform?.platforms?.[0] ??
                s?.platform?.platforms?.[0] ??
                null;
              navigateToFixHref(
                fixHrefOf(
                  {
                    seriesKey,
                    skuId: ptInfo?.skuId ?? pt?.candSkuId ?? s?.skuIds[0] ?? null,
                    brand: s?.brand ?? null,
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
            margins={mergedMargins ?? undefined} // 第196轮整改4：销毛迷你卡（我司主品）
            marginMiniOn={marginOn} // 2026-11-17 Eason：销毛率小卡开关（量旁按钮控制）
            volumeOn={volumeOn && mergedVolH > 0} // 第196轮整改5：量层（仅存在有效我司销量时占位与渲染）
            volumeMode={volumeMode}
            volumeColor={mergedVolumeColor}
            volumes={mergedVolumes ?? undefined}
            volumeHeight={mergedVolH}
            volumeOwner={mergedVolumeOwner} // 复检五件套：量带归属药丸/小卡/联动高亮
            volumeCandidates={volumeCandidates ?? undefined} // 方案 B：合并多组量带归属可切换
            volumeActiveKey={volumeActiveKey}
            onVolumeActiveKey={setVolumeOwnerKey}
            legendHoverKey={legendHoverKey}
            showYTicks={showYTicks}
            showTiers={showTiers}
            onShowYTicks={setShowYTicks}
            enableDrill={state.granularity !== 'week'}
            enableOffer={state.granularity === 'week' && offersOn}
            onDrill={onDrill}
            windowKey={`${win.s}:${win.e}`}
            yScale={yFinal}
            sliderScale={sliderScale}
            onSliderScale={setSliderScale}
            lineShape={lineShape}
            onLineShape={setLineShape}
            carrySingleGap={carryAvailable && carryGapOn} // 缺周沿用（2026-11-28）
            labelMode={labelMode} // 第一百一十四轮：价格显示 详细/精简
            promoBandsOn={promoBandsOn}
            onPromoBandsOn={setPromoBandsOn}
            promoBands={promoBands}
            changeThreshold={changeThreshold}
            onPriceTypeToggle={setPriceType}
            offersOn={offersOn}
            onOffersOn={setOffersOn}
            onChangeThreshold={setChangeThreshold}
            emptyHint={
              // 第一百八十五轮（外部 UX 审计）：取数异常显「数据加载异常」，
              // 不再伪装成「暂无数据，请先在上方筛选器选择产品」
              allSeriesRes.failed
                ? LOAD_ERROR_HINT
                : state.mainsEmptiedByData === true // m15：数据缺席 ≠ 未选产品，由 Chart 居中空态统一承接
                  ? '当前国家在该口径下暂无产品数据，可切换国家'
                  : mainsEmpty
                    ? '尚未选择分析产品，点击上方「产业与产品」选择产品开始分析'
                    : visSeries.length > 0 && chartSeries.length === 0
                      ? '已选产品折线均已隐藏，点击右上角「图例」恢复显示'
                      : undefined
            }
            emptyAction={
              !allSeriesRes.failed && mainsEmpty && state.mainsEmptiedByData !== true ? (
                <Button
                  type="primary"
                  size="small"
                  data-testid="empty-select-product-btn"
                  onClick={() => {
                    setPickerOpen(true);
                    if (typeof window !== 'undefined') {
                      window.dispatchEvent(
                        new CustomEvent('lpl:picker-control', { detail: { open: true, startCreate: true } }),
                      );
                    }
                  }}
                >
                  选择产品
                </Button>
              ) : undefined
            }
          />
        </div>
      )}
        </div>
        {/* 图右侧时点摘要面板（第112轮）：仅标题行按钮手动开合；收起/多平台对比
            页签下不渲染 */}
        {!compareTab && pointPanelOpen && (
          pointPanelStacked ? (
            <div style={{ width: '100%' }}>
              <PointPanel
                open={pointPanelOpen}
                stacked
                onCollapse={() => setPointPanelOpen(false)}
                items={summary}
                groups={summaryGroups}
                currency={state.currency}
                granularity={state.granularity}
                priceTypes={state.priceTypes}
                pointDate={pointDate}
              />
            </div>
          ) : (
            <div style={{ width: 336, flexShrink: 0, position: 'relative' }}>
              <div style={{ position: 'absolute', inset: 0, display: 'flex' }}>
                <PointPanel
                  open={pointPanelOpen}
                  onCollapse={() => setPointPanelOpen(false)}
                  items={summary}
                  groups={summaryGroups}
                  currency={state.currency}
                  granularity={state.granularity}
                  priceTypes={state.priceTypes}
                  pointDate={pointDate}
                />
              </div>
            </div>
          )
        )}
      </div>

      {/* 多平台对比已收进标题行页签（第一百六十四轮）：原 PlatformCompareModal
          弹窗退役——页签主动进入不带产品筛选，图例药丸店铺按钮进入带上该产品 */}

      {/* 月/季下钻弹窗 */}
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
