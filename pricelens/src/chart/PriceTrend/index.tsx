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
import { Button, Tooltip } from 'antd';
import { EyeInvisibleOutlined, HolderOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import { useChartContent } from '../../state/chartContent';
import { useSlotUi } from '../../components/ProductPicker/slotUi';
import { slotTrackFlush, useSlotNavigation } from '../../components/ProductPicker/useSlotNavigation';
import SlotNavButtons from '../../components/ProductPicker/SlotNavButtons';
import { navBus, subscribeNavBus } from '../../state/navBus';
import { brandOfModel, configTextOf, modelNameOf } from '../../components/ProductCascader/tree';
import { buildSeries, defaultPlatformAnchorOf, lifecycleDeltaOf, tierOf, tierOrderOf } from '../../dataModel/aggregate';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import { FixModeBar, fixHrefOf } from './fixMode';
import { flatSelections } from '../../state/mainSelection';
import usePageViewState, { isStringPair } from '../../state/usePageViewState';
import { dimPromo, dimProduct, dimRegion, dimTime } from '../../data';
import type {
  Granularity,
  Series,
  SeriesPoint,
  SeriesQuery,
  SkuGroupQuery,
} from '../../dataModel/types';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import { color, fontSize, motion, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import Chart from './Chart';
// 区间量尺（2026-11-06 Eason 拍板）：读数方式类型与默认值
import { brushInWindow, type RangeMode } from './rangeRuler';
import ChartToolbar from './ChartToolbar';
import SplitAxisColumn from './SplitAxisColumn';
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
  seriesPillMetaOf,
  type LineShapeChoice,
  type PromoBand,
} from './chartModel';
import { type YLimitState } from './YLimitInputs';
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
  computeYAxis,
  padYScaleToHeight,
  splitAxisWidth,
  convertWindowIds,
  dataBucketRange,
  enumerateBuckets,
  estGridLeft,
  evenAxisTickStep,
  normalizeWindow,
  NARROW_DEFAULT_BUCKETS,
  perUsdOf,
  rangeBucketLabel,
  seriesSpanRange,
  bucketIdOfWeek,
  bucketAnchorDate,
  tailWindowIds,
  type Bucket,
  type StripGeom,
  type YScale,
} from './helpers';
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
import PlatformCompareView from './PlatformCompareView';
import PointPanel from './PointPanel';
import { compareKeysOfGroups, groupSummaryByCardsWithIndex, groupsOfCards, onlyMainState, seriesKeyMatches, seriesKeyOf, type DetailBucket, type LegendGroup, type TableGroup } from './tableModel';
import { swapWithVisible } from './columnsModel';
import SplitScrollBar from './SplitScrollBar';
import { AXIS_SYNC_TOGGLE_MIN_W, PanelToolBtn } from './PanelTools';
import AxisSyncDock from './AxisSyncDock';
import LegendTools, { type LegendSection } from './LegendTools';
import { useCardDragReorder } from './useCardDragReorder';
import DisplayBasisSwitch from '../../components/ProductPicker/DisplayBasisSwitch';
import { groupDisplayName } from '../../components/ProductPicker/groupSplit';
import ChartToolRow, { CarryGapToggle, RangeModeBar } from './ChartToolRow';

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
  const [yCompress, setYCompress] = usePageViewState<boolean>('dashboard.yCompress', () => false); // Y 轴自动压缩（第三十五轮起默认关 = 完全连续；迪总「不自动选择」）
  const [adjusting, setAdjusting] = useState(false); // 刷选拖动中（冻结 Y 轴自适应）
  // Y 轴上下限（第一百六十六轮，Eason）：拖柄自定义价格上限/下限，null = 该侧自动。
  // 只在所选产品不变的期间有效——产品集或币种变化即整体回自动（对比基准变了，
  // 旧限位只会误裁新数据；内容签名含主品+对比区+渠道）；跨看板切换保留（192 轮）
  const [yLimit, setYLimit] = usePageViewState<YLimitState>('dashboard.yLimit', () => ({ min: null, max: null }));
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
  // 币种或产品集一变，旧限位还停在上一币种的数字上。若等 effect 再清，
  // 这一帧会用错的端点算出过细的步长，并被冻结进后续自适应（USD→本币时刻度炸开）。
  const limitScopeSeenRef = useRef<string | null>(null);
  const yLimitStale = limitScopeSeenRef.current !== null && limitScopeSeenRef.current !== limitScopeSig;
  const yLimitLive = yLimitStale ? { min: null, max: null } : yLimit;
  useLayoutEffect(() => {
    const prev = limitScopeSeenRef.current;
    limitScopeSeenRef.current = limitScopeSig;
    if (prev !== null && prev !== limitScopeSig) {
      setYLimit((p) => (p.min == null && p.max == null ? p : { min: null, max: null }));
    }
  }, [limitScopeSig]);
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
  // 预警事件焦点周（第一百九十轮，外部 UX 审计落地）：预警页跳转经 navBus 一次性
  // 消费后留存触发周 id——图上画焦点带标注「预警触发周」；用户主动改查看窗口即清
  // （刷选提交 / 分离轨道拖动点选 / 时间筛选器变化三类入口，见下方交互回调）。
  // 纯会话内瞬态，不落 sessionStorage（刷新后无焦点 = 合理初始态）
  const [focusWeekId, setFocusWeekId] = useState<string | null>(null);
  // 分离模式同步/独立查看时间：同步（默认）= 全面板共用共享窗口，拖任一面板的时间轴
  // 全部联动；独立 = 各面板单独调整（panelWins 按面板 key 记窗口，未单独调整过的
  // 面板回落共享窗口）。粒度切换/自适应重算/换卡后独立窗口整体回落共享窗口。
  // 会话态跨页保留（与量价页对齐：synced/panelWins 同保留）
  const [synced, setSynced] = usePageViewState<boolean>('dashboard.synced', () => true);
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
  const [hiddenKeys, setHiddenKeys] = useState<Set<string>>(new Set()); // 图例取消选中的系列（折线隐藏）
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
  const [yAlign, setYAlign] = usePageViewState<boolean>('dashboard.yAlign', () => true);
  // 折线形态（第五十四轮追补③）：曾为 auto=按粒度自适应（周=阶梯 / 月季=平滑）。
  // 2026-11-26 Eason：默认改 smooth = 圆滑曲线（与量价页同默认）。
  // 2026-11-28 Eason：自适应档退役、切换上主屏——任何粒度缺省平滑；旧会话存着的 'auto'
  // 读出即归一为平滑（存储边界上的历史值，类型仍按 LineShapeChoice 标注）
  const [lineShapePref, setLineShape] = usePageViewState<LineShapeChoice>('dashboard.lineShape', () => 'smooth');
  const lineShape = normalizeLineShape(lineShapePref);
  // 缺周沿用（2026-11-28 Eason）：中间只缺一周的缺口按上一周价格画平（沿用周空心点、
  // 悬停卡标「沿用」；只进画线层，不进任何派生计算）。缺省关；会话态跨页保留
  // 缺周沿用（2026-12-10 Eason：默认打开，并在按钮上带清晰释义）
  const [carryGapOn, setCarryGapOn] = usePageViewState<boolean>('dashboard.carryGap', () => true);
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
  const [lastBrushPanel, setLastBrushPanel] = useState<string | null>(null);
  const [rangeMode, setRangeMode] = usePageViewState<RangeMode>('dashboard.rangeMode', () => 'extreme');
  const [panelLegendHover, setPanelLegendHover] = useState<{ panel: string; key: string } | null>(null);
  const [gearOpen, setGearOpen] = useState(false);
  const carryAvailable = state.granularity === 'week' && state.priceTypes.discounted;
  const carryDisabledReason = !state.priceTypes.discounted
    ? '仅在显示折后价时支持缺周沿用（RRP 参照线不沿用）'
    : '仅周粒度支持缺周沿用';

  // §5.6/§6.6：切换产品/价格类型/币种 → 滑杆倍率复位 ×1（保持图例显隐/只看与隐藏对比品，与分列视图对齐）。
  // 只在键相对「上次见到的值」变化时复位。挂载时键总会算出来，若无条件 setSliderScale(1)
  // 会把会话里恢复的每格高度覆写成 1。布尔首跑守卫在开发模式双调用 effect 时会失效。
  const yAxisResetKey = JSON.stringify([effMains, state.priceTypes, state.currency]);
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
  const mainsSelResetKey = JSON.stringify([state.countryCode, state.industry, effMains]);
  const mainsSelSeenRef = useRef<string | null>(null);
  useEffect(() => {
    if (mainsSelSeenRef.current === null || mainsSelSeenRef.current === mainsSelResetKey) {
      mainsSelSeenRef.current = mainsSelResetKey;
      return;
    }
    mainsSelSeenRef.current = mainsSelResetKey;
    setHiddenKeys(new Set());
  }, [mainsSelResetKey]);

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
  const selectedProductKey = JSON.stringify([
    mainSels.map(({ modelId, romram }) => `${modelId}|${romram}`).sort(),
    compareSels.map(({ modelId, romram }) => `${modelId}|${romram}`).sort(),
  ]);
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
  const panelKeysKey = JSON.stringify(effMains.map((c) => c.id));
  const panelKeysSeenRef = useRef<string | null>(null);
  useEffect(() => {
    const live = new Set(JSON.parse(panelKeysKey) as string[]);
    const changed = panelKeysSeenRef.current !== null && panelKeysSeenRef.current !== panelKeysKey;
    const orphan = Object.keys(panelWins).some((k) => !live.has(k));
    panelKeysSeenRef.current = panelKeysKey;
    if (changed || orphan) commitPanelWins({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelKeysKey]);

  // 追补⑧（总览↔看板闭环②）：总览下钻（竞品对比/迷你图点周）携带「焦点周」——
  // 挂载后窗口对准该周 ±8 周（月 ±2 桶、季 ±1 桶，时间跨度近似），直接回答
  // 「这个低价是怎么发生的」。声明在自适应 effect 之后：挂载首帧自适应先落范围，
  // 这里再聚焦（最终窗口以焦点为准）；normalizeWindow 渲染期会把窗口钳入筛选范围。
  // 焦点周经 bucketIdOfWeek 跨粒度换算（总览给周 id，看板可能停在月/季）。navBus 一次性消费
  const focusWeekRef = useRef({ gran: state.granularity, buckets, commitWindowIds });
  focusWeekRef.current = { gran: state.granularity, buckets, commitWindowIds };
  useEffect(() => {
    const applyFocus = (): void => {
      const wk = navBus.dashboardFocusWeekId;
      if (!wk) return;
      navBus.dashboardFocusWeekId = null;
      const { gran, buckets: curBuckets, commitWindowIds: commit } = focusWeekRef.current;
      const id = bucketIdOfWeek(gran, wk);
      const i = id != null ? curBuckets.findIndex((b) => b.id === id) : -1;
      if (i < 0) return;
      // 本轮起留存焦点周（第一百九十轮）：图上画「预警触发周」焦点带，直到用户
      // 主动改动查看窗口（窗口本身仍按 ±8 周/±2 月/±1 季对准该周，逻辑不变）
      setFocusWeekId(wk);
      const half = gran === 'week' ? 8 : gran === 'month' ? 2 : 1;
      commit([curBuckets[Math.max(0, i - half)].id, curBuckets[Math.min(curBuckets.length - 1, i + half)].id]);
    };
    applyFocus();
    return subscribeNavBus(applyFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    setPanelBrushes({});
    setLastBrushPanel(null);
    setBrushRange(null);
    if (prev.gran !== state.granularity) return; // 换粒度：窗口已按跨度换桶
    commitWindowIds(null); // 范围在图外被改 → 窗口复位为整个新范围
    setFocusWeekId(null); // 时间筛选器变化 = 焦点周完成使命（第一百九十轮）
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
  // 预警事件焦点周 → 当前粒度桶下标（第一百九十轮）：跨粒度换算后对位全集桶，
  // 切换粒度自动跟随（换算天然生效）；找不到（不在数据范围）= -1 视为无焦点
  const focusIdx = useMemo(
    () => (focusWeekId == null ? -1 : buckets.findIndex((b) => b.id === bucketIdOfWeek(state.granularity, focusWeekId))),
    [buckets, state.granularity, focusWeekId],
  );

  // §6.5 窗口内所有桶压满绘图宽度（重采样重绘，无横向滚动条）
  // 第十三轮：edgeStart/edgeEnd = 边缘点在窗口外 2 周内仍有数据（该点非真实开头/截止，
  // 图上画灰色续接短线；右缘为最新时间时无续接 → 按真实截止处理）
  const visSeries: Series[] = useMemo(() => {
    if (win.s > win.e) return [];
    const listed = (p?: SeriesPoint) => !!p && (p.price != null || p.rrp != null);
    return allSeries
      .map((s) => {
        const points = s.points.slice(win.s, win.e + 1);
        const edgeStart = listed(points[0]) && (listed(s.points[win.s - 1]) || listed(s.points[win.s - 2]));
        const edgeEnd =
          listed(points[points.length - 1]) && (listed(s.points[win.e + 1]) || listed(s.points[win.e + 2]));
        return { ...s, points, edgeStart, edgeEnd };
      })
      .filter((s) => s.points.length > 0);
  }, [allSeries, win]);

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
      m[p.key] = normalizePanelWindow(panelWins[p.key] ?? null, win.s, win.e, fullBounds[0], fullBounds[1]);
    }
    return m;
  }, [panelData, panelWins, win.s, win.e, fullBounds]);

  // 「同步」开关：开→关 = 各面板以当前共享窗口为起点（此后可各自调整）；
  // 关→开 = 全部回落共享窗口。联动行为切换后跨面板参考线的时间列下标失义，一并清空
  const toggleSynced = (): void => {
    if (synced) {
      commitPanelWins((prev) => {
        const next = { ...prev };
        for (const p of panelData) next[p.key] = [win.s, win.e];
        return next;
      });
      if (brushRange) {
        const nextBrushes: Record<string, [number, number] | null> = {};
        for (const p of panelData) nextBrushes[p.key] = [...brushRange];
        setPanelBrushes(nextBrushes);
        setLastBrushPanel(panelData[0]?.key ?? null);
        setBrushRange(null);
      }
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
      const carriedBrush: [number, number] | null =
        candidateBrush && candidateBrush[0] >= win.s && candidateBrush[1] <= win.e
          ? [candidateBrush[0], candidateBrush[1]]
          : null;
      commitPanelWins({});
      setPanelBrushes({});
      setLastBrushPanel(null);
      setBrushRange(carriedBrush);
    }
    setSynced(!synced);
    setSplitHoverIdx(null);
    setPanelHoverIdxs({});
  };

  // 面板窗口切片（与单图 visSeries 同逻辑：窗口切片 + 边缘续接标记）；独立模式下
  // 各面板按各自生效窗口切
  const sliceVis = (list: Series[], s: number, e: number): Series[] => {
    if (s > e) return [];
    const listed = (p?: SeriesPoint) => !!p && (p.price != null || p.rrp != null);
    return list
      .map((x) => {
        const points = x.points.slice(s, e + 1);
        const edgeStart = listed(points[0]) && (listed(x.points[s - 1]) || listed(x.points[s - 2]));
        const edgeEnd = listed(points[points.length - 1]) && (listed(x.points[e + 1]) || listed(x.points[e + 2]));
        return { ...x, points, edgeStart, edgeEnd };
      })
      .filter((x) => x.points.length > 0);
  };
  const panelViews = useMemo(
    () =>
      panelData.map((p) => {
        const [ps, pe] = effWins[p.key] ?? [win.s, win.e];
        const all = sliceVis(p.series, ps, pe); // 全量（含被图例页签屏蔽的系列，页签要能恢复显示）
        return { ...p, all, vis: all.filter((x) => !hiddenKeys.has(x.key)) };
      }),
    [panelData, effWins, hiddenKeys, win.s, win.e],
  );

  // 图例工具的数据与悬停（2026-11-27）：合并 = 窗口内全部系列；分离 = 各面板系列并集
  //（含被图例隐藏者——隐藏的条目要能在清单里恢复）。悬停按系列所在视图分发：
  // 合并走 legendHoverKey；分离按面板记 { panel, key }（面板图例悬停同一通道）
  // 分离 = 各面板系列并集，按系列 key 去重（2026-12-04 审计 B-02：对标矩阵常让几张卡共用同一批
  // 竞品，此前同一个竞品在图例里出现 N 次、「共 N 条 / 已隐藏 N」按次数虚高、React 重复 key）
  const legendSeries: Series[] = useMemo(() => {
    if (!splitActive) return visSeries;
    const seen = new Set<string>();
    const out: Series[] = [];
    for (const p of panelViews) {
      for (const s of p.all) {
        if (seen.has(s.key)) continue;
        seen.add(s.key);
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
  const panelKeysSig = JSON.stringify(splitActive ? panelViews.map((p) => p.key) : effMains.map((c) => c.id));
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
  const slotNavigation = useSlotNavigation(visOrderedPanels.length, splitScrollRef, { minSlideWidth: yAlign ? 380 : 440 });
  const splitColumns = Math.min(slotNavigation.capacity, Math.max(1, visOrderedPanels.length));
  // 横向滚动静止结算后再重算当前可见面板的共享 Y 轴，避免滚动期间每帧重算/重绘 ECharts
  const [settledSlotOffset, setSettledSlotOffset] = useState(slotNavigation.offset);
  const scrollSettleTimerRef = useRef<number | null>(null);
  const scrollingRef = useRef(false);
  const slotOffsetRef = useRef(slotNavigation.offset);
  slotOffsetRef.current = slotNavigation.offset;
  if (!scrollingRef.current && settledSlotOffset !== slotNavigation.offset) {
    setSettledSlotOffset(slotNavigation.offset);
  }
  useEffect(() => () => {
    if (scrollSettleTimerRef.current != null) window.clearTimeout(scrollSettleTimerRef.current);
  }, []);
  const visibleSlotPanels = useMemo(() => {
    if (!splitActive || !yAlign) return visOrderedPanels;
    const start = Math.max(0, Math.min(settledSlotOffset, Math.max(0, visOrderedPanels.length - 1)));
    const end = Math.min(visOrderedPanels.length, start + Math.max(1, slotNavigation.capacity));
    const slice = visOrderedPanels.slice(start, end);
    return slice.length > 0 ? slice : visOrderedPanels;
  }, [splitActive, yAlign, visOrderedPanels, settledSlotOffset, slotNavigation.capacity]);
  // 整卡指针拖拽重排 + 邻卡 FLIP 滑移动画
  const visPanelKeys = useMemo(() => visOrderedPanels.map((p) => p.key), [visOrderedPanels]);
  const cardDrag = useCardDragReorder({
    keys: visPanelKeys,
    onReorder: movePanelTo,
    onRestoreOrder: applyOrderedPanelKeys,
    scrollerRef: splitScrollRef,
    disabled: !splitActive || visOrderedPanels.length <= 1,
  });
  // 轨道左下角停的「轴同步」（仅不拉齐模式使用）：停稳在卡片贴左缘时显示，滚动途中淡出
  const [splitFlush, setSplitFlush] = useState(true);
  const [splitGeomByKey, setSplitGeomByKey] = useState<Record<string, StripGeom | null>>({});
  const splitGeomCbRef = useRef<Record<string, (g: StripGeom | null) => void>>({});
  const getSplitGeomCb = useCallback((key: string) => {
    if (!splitGeomCbRef.current[key]) {
      splitGeomCbRef.current[key] = (g: StripGeom | null) =>
        setSplitGeomByKey((m) => {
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
    return splitGeomCbRef.current[key];
  }, []);
  const splitXTickStepByN = useMemo(() => {
    const maxStep = new Map<number, number>();
    for (const p of visOrderedPanels) {
      const g = splitGeomByKey[p.key];
      if (!g || g.n <= 0 || g.plotWidth <= 0) continue;
      maxStep.set(g.n, Math.max(maxStep.get(g.n) ?? 0, evenAxisTickStep(g.n, g.plotWidth)));
    }
    return maxStep;
  }, [visOrderedPanels, splitGeomByKey]);
  const onSlotScroll = slotNavigation.onScroll;
  const onSplitTrackScroll = useCallback(() => {
    scrollingRef.current = true;
    onSlotScroll();
    const track = splitScrollRef.current;
    if (track) setSplitFlush(slotTrackFlush(track));
    if (scrollSettleTimerRef.current != null) window.clearTimeout(scrollSettleTimerRef.current);
    scrollSettleTimerRef.current = window.setTimeout(() => {
      scrollingRef.current = false;
      setSettledSlotOffset(slotOffsetRef.current);
    }, 120);
  }, [onSlotScroll]);
  // 拉齐分图的跨面板横向价格参考线（同一像素 = 同一价格）
  const [splitHoverY, setSplitHoverY] = useState<number | null>(null);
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
      setDrill({
        // platform 随系列带出（与合并图 onDrill 同口径）：钉定平台/店铺的面板线
        // 下钻后弹窗取数与面板折线同一渠道，不回落自动全渠道最低价
        group: { modelId: grp.modelId, romram: grp.romram, skuIds: s.skuIds, isOwn: s.isOwn, platform: s.platform ?? null },
        label: s.label,
        originGran: state.granularity === 'quarter' ? 'quarter' : 'month',
        originBucket: bucketId,
      });
    };
  };

  // ---- 价格摘要条（第三十六轮定版）：固定显示窗口内最新时点（不随悬停变换，
  //      时点明细看悬停浮窗）；竞品与我司同款样式、来源为取证超链接 ----
  // 第110轮（评审）：时点摘要产品清单按价位档从高到低、同档按现价从高到低排列
  //（第一百二十五轮起档位 = skuIds[0] 的国别档位 tierOf（分国优先、全局兜底），
  //  产业档位梯 tierOrderOf 定序；只读维表）；
  // 渲染期对名称做单位/叠词去重（如「16+1 TB TB」类重复文案收敛）
  const summary = useMemo(() => {
    const items = buildPriceSummary(chartSeries, undefined, state.priceTypes);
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
  }, [chartSeries, state.priceTypes, state.industry, state.countryCode]);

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

  // ---- 图下「价差与明细」同源取数：分图下随可见顺序（隐藏/拖拽同步）及独立窗口对齐 ----
  const tableGroups: LegendGroup[] = useMemo(() => {
    if (!splitActive) {
      return groupsOfCards(orderedCards, visSeries);
    }
    if (synced) {
      return groupsOfCards(
        visOrderedPanels.map((p) => p.card),
        visOrderedPanels.flatMap((p) => sliceVis(p.series, win.s, win.e)),
      );
    }
    return visOrderedPanels.map((p, idx) => {
      const [ps, pe] = effWins[p.key] ?? [win.s, win.e];
      const panelBuckets: DetailBucket[] = buckets.slice(ps, pe + 1).map((b) => ({
        id: b.id,
        xLabel: b.xLabel,
        anchorDate: bucketAnchorDate(state.granularity, b.id) ?? '',
      }));
      const pBrush = panelBrushes[p.key];
      const panelHighlightIds =
        pBrush && Math.max(ps, pBrush[0]) <= Math.min(pe, pBrush[1])
          ? buckets.slice(Math.max(ps, pBrush[0]), Math.min(pe, pBrush[1]) + 1).map((b) => b.id)
          : [];
      const grp = groupsOfCards([p.card], p.all)[0] ?? {
        id: p.card.id,
        ordinal: idx + 1,
        mainKey: p.card.main ? seriesKeyOf(p.card.main) : null,
        series: [],
      };
      return { ...grp, ordinal: idx + 1, buckets: panelBuckets, highlightBucketIds: panelHighlightIds };
    });
  }, [splitActive, orderedCards, visSeries, synced, visOrderedPanels, win.s, win.e, effWins, buckets, panelBrushes, state.granularity]);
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
      splitActive && !synced
        ? (lastBrushPanel ? panelBrushes[lastBrushPanel] : null) ??
          Object.values(panelBrushes).find((r) => r != null) ??
          null
        : brushRange;
    return activeRange ? buckets.slice(activeRange[0], activeRange[1] + 1).map((b) => b.id) : undefined;
  }, [splitActive, synced, brushRange, lastBrushPanel, panelBrushes, buckets]);
  const onSeriesWindowRef = useRef(props.onSeriesWindow);
  onSeriesWindowRef.current = props.onSeriesWindow;
  useEffect(() => {
    onSeriesWindowRef.current?.(tableGroups, tableBuckets, highlightBucketIds);
  }, [tableGroups, tableBuckets, highlightBucketIds]);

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
      onClick={toggleOnlyMainAll}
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
    const last = winBuckets[winBuckets.length - 1];
    return last ? bucketLatestWeekLabel(state.granularity, last.id) : null;
  }, [winBuckets, state.granularity]);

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
  // 预警事件焦点带（合并主图，第一百九十轮）：焦点周落在当前可见窗口内才画，
  // 换算为相对窗口的局部下标（单桶）；窗口外不画
  const focusBand = useMemo(
    () => (focusIdx >= win.s && focusIdx <= win.e ? { startIdx: focusIdx - win.s, endIdx: focusIdx - win.s } : null),
    [focusIdx, win.s, win.e],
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
  // 焦点带逐面板换算（与大促带同一范式，第一百九十轮）：仅覆盖该周的面板出带
  //（独立窗口下面板可能看不到事件周——不画，不强行挪进窗口）
  const panelFocusBands = useMemo(() => {
    const m: Record<string, { startIdx: number; endIdx: number } | null> = {};
    if (focusIdx < 0) return m;
    for (const p of panelViews) {
      const [ps, pe] = effWins[p.key] ?? [win.s, win.e];
      m[p.key] = focusIdx >= ps && focusIdx <= pe ? { startIdx: focusIdx - ps, endIdx: focusIdx - ps } : null;
    }
    return m;
  }, [focusIdx, panelViews, effWins, win.s, win.e]);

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
  // 桶集合变化（粒度 / 国家 / 时间筛选）= 下标失义，选区清掉
  useEffect(() => {
    setBrushRange(null);
    setPanelBrushes({});
    setLastBrushPanel(null);
  }, [bucketIds]);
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
  const yAdaptKey = JSON.stringify([
    contentSignature(effMains),
    state.countryCode, state.industry,
    [...hiddenKeys].sort().join(','),
    state.priceTypes.discounted, state.priceTypes.rrp,
    state.currency, state.granularity, state.rangeStart, state.rangeEnd,
    yCompress,
    volumeOn, // 第196轮整改5：量层开合 = 价格区高度变化 → 步长冻结解冻重适配
    // 第196轮复检整改3：全局平台变化 = 价格线口径真实变化 → 解冻重适配
    stablePlatform,
    // 第六轮 E8①：自适应触发键包含显示模式（合并/分图）与可见图集合——切换显示模式、
    // 隐藏/恢复面板立即解冻重适配，不再复用上一模式的冻结步长（串档根因）
    splitActive,
    yAlign,
    yAlign ? visibleSlotPanels.map((p) => p.key).join(',') : '',
    [...hiddenPanels].sort().join(','),
  ]);
  const yBaseRef = useRef<{ key: string; intervalUsd: number } | null>(null);
  const yCfg = useMemo(() => {
    if (adjusting && scaleRef.current) return scaleRef.current;
    const frozen =
      yBaseRef.current && yBaseRef.current.key === yAdaptKey
        ? { intervalUsd: yBaseRef.current.intervalUsd }
        : undefined;
    return computeYAxis({
      series: chartSeries,
      priceTypes: state.priceTypes,
      sliderScale,
      allowBreak: yCompress,
      perUsd: perUsdOf(state.currency), // 档位锚定 USD（第二十三轮）：换币种格数/图高与 USD 相近
      prev: scaleRef.current,
      yMin: yLimitLive.min, // 上下限：null = 该侧自动。币种切换当帧不用上一币种的旧值
      yMax: yLimitLive.max,
      freeze: frozen, // 非触发时机冻结步长（第一百六十八轮；169 轮格数随范围自然伸缩）
    });
  }, [chartSeries, state.priceTypes, sliderScale, adjusting, yCompress, state.currency, yLimitLive, yAdaptKey]);
  // 分离面板图顶（第五十四轮追补）：面板 chrome=false 无工具行，只留窄空气带——
  // S/E 徽标上探 7.5px、名称避让钳 plotTop+2，14px 够用；极值胶囊已在 Chart 内钳回容器
  // 刻度和档位都关掉时，一起收起，图顶不再留那一块。
  // （第196轮整改5：上提到量带规划之前——量带高度以「图顶带 + 绘图区 + 底边距」为基数）
  const yAxisVisible = showYTicks || (state.currency === 'usd' && showTiers);
  // A1 收口（2026-11-02 Eason 拍板）：Y 轴范围编辑器移驻常驻工具行后，图顶带只剩
  // 档位小标 13px 与顶格刻度字上探 8px——原 Y_LIMIT_EDITOR_H（126px，其中卡片只占
  // 左侧 63px 宽）退役，收到 16px，合并/分图的整条空白一并归零。
  const Y_AXIS_TOP_BAND = 16;
  // 2026-11-07 稳定版三轮（Eason「标题还是不好」）：图层标题改 head 版式——价格标题独占图顶一行，
  // gridTop 计入 PANE_HEAD_H（分离共享轴列按同一 panelGridTop 对齐，不错位）
  const panelGridTop = (yAxisVisible ? Y_AXIS_TOP_BAND : 8) + PANE_HEAD_H;
  // 列顶固定悬停带（2026-12-02 第六轮 E5 撤出产品组模式，Eason「合并图与分图都改回
  // 跟随鼠标的图内浮卡」）：合并图 / 分离面板不再钉顶带——tipBandRows / tipBandH 随之
  // 退役；列顶带只保留在分列视图（ColumnsView，可见列 ≥ 2 时）。
  // 面板头行实际高度（共享轴列 paddingTop 与面板头行同源，2026-11-07 修轴列错位）：
  // 面板头不出药丸带（2026-11-07 采纳 A），只留拖柄呼吸位 10px
  const panelHeadRowH = 18;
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
      yBaseRef.current && yBaseRef.current.key === yAdaptKey
        ? { intervalUsd: yBaseRef.current.intervalUsd }
        : undefined;
    return {
      volH,
      scale: computeYAxis({
        series: chartSeries,
        priceTypes: state.priceTypes,
        sliderScale: sEff,
        allowBreak: yCompress,
        perUsd: perUsdOf(state.currency),
        prev: scaleRef.current,
        yMin: yLimitLive.min,
        yMax: yLimitLive.max,
        freeze: frozen,
      }),
    };
  }, [volumeOn, mergedVolumeCandidates.length, yCfg, panelGridTop, sliderScale, chartSeries, state.priceTypes, yCompress, state.currency, yLimitLive, yAdaptKey]);
  // 量层开启 = 用压缩后的模型喂主图（关闭 = 原模型，行为不变）
  const yFinal = volumeOn && volPlan ? volPlan.scale : yCfg;
  const mergedVolH = volumeOn && volPlan ? volPlan.volH : 0;
  // 自适应基线在渲染提交后写入（渲染期写 ref 会被并发渲染污染）；写「实际生效」的
  // yFinal——量层开合属于 yAdaptKey 触发时机，冻结步长在两种形态下保持一致
  useEffect(() => {
    yBaseRef.current = { key: yAdaptKey, intervalUsd: yFinal.intervalUsd };
  }, [yAdaptKey, yFinal]);
  // 限位提交（第一百六十六轮）：拖柄实时回传。钳制 = 与对侧至少保留一个刻度格
  // （防拖越对侧把轴挤翻）、下限不为负；null = 该侧恢复自动。落库前按方向吸附整格
  // （上限向上取整格、下限向下取整格，与 computeYAxis.snapWith 外缘吸附同口径）——
  // aria 读数 = 吸附后的轴缘值，拖柄/轴缘不错位，下次拖动起点也不再跳变
  const commitYLimit = (kind: 'min' | 'max', v: number | null): void => {
    if (splitActive && !yAlign && activePanel) {
      // 分图（不拉齐）：只改当前面板自己的限位（第六轮待办②）
      const key = activePanel.key;
      let next: number | null = null;
      if (v != null && Number.isFinite(v)) {
        const scale = panelScalePlans[key]?.scale;
        next = Math.max(0, v);
        if (scale) {
          const step = scale.interval;
          if (kind === 'max') next = Math.max(next, scale.min + step);
          else next = Math.min(next, Math.max(0, scale.max - step));
        }
      }
      // 对侧在 updater 里读上一份状态（2026-12-02 修复）：「自适应」= 同一次点击里先后交回
      // 上限、下限，两次调用拿到的是同一份渲染闭包——用闭包里的旧值会把先清掉的一侧又写回去
      const sig = `${limitScopeSig}#${key}`;
      setPanelLimits((p) => {
        const e = p[key];
        const live = e && e.sig === sig ? e : null;
        return { ...p, [key]: { min: kind === 'min' ? next : live?.min ?? null, max: kind === 'max' ? next : live?.max ?? null, sig } };
      });
      return;
    }
    if (v == null || !Number.isFinite(v)) {
      setYLimit((p) => ({ ...p, [kind]: null }));
      return;
    }
    let next = Math.max(0, v);
    const baseScale = splitActive ? (panelScalePlans[activePanel?.key ?? '']?.scale ?? yCfg) : yCfg;
    const step = baseScale.interval;
    if (kind === 'max') next = Math.max(next, baseScale.min + step);
    else next = Math.min(next, Math.max(0, baseScale.max - step));
    setYLimit((p) => ({ ...p, [kind]: next }));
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
  const splitScalePrevRef = useRef<Record<string, YScale>>({});
  const splitBaseRef = useRef<{ key: string; intervalUsd: Record<string, number> } | null>(null);
  const frozenPanelPlansRef = useRef<Record<string, { scale: YScale; volH: number }> | null>(null);
  const panelScalePlans = useMemo(() => {
    const m: Record<string, { scale: YScale; volH: number }> = {};
    if (!splitActive) return m;
    if (adjusting && frozenPanelPlansRef.current) return frozenPanelPlansRef.current;
    if (yAlign) {
      const unionSeries = visibleSlotPanels.flatMap((p) => p.vis);
      const fallbackSeries = unionSeries.length > 0 ? unionSeries : visOrderedPanels.flatMap((p) => p.vis);
      if (fallbackSeries.length === 0) return m;
      const ALIGN_KEY = '__aligned__';
      const frozen =
        splitBaseRef.current && splitBaseRef.current.key === yAdaptKey && splitBaseRef.current.intervalUsd[ALIGN_KEY] != null
          ? { intervalUsd: splitBaseRef.current.intervalUsd[ALIGN_KEY] }
          : undefined;
      let scale = computeYAxis({
        series: fallbackSeries,
        priceTypes: state.priceTypes,
        sliderScale,
        allowBreak: yCompress,
        perUsd: perUsdOf(state.currency),
        prev: splitScalePrevRef.current[ALIGN_KEY],
        freeze: frozen,
        yMin: yLimitLive.min,
        yMax: yLimitLive.max,
      });
      let volH = 0;
      if (volumeOn) {
        const breaks = scale.breaks.length * BREAK_PX;
        const unit = scale.plotHeight - breaks;
        const totalH0 = panelGridTop + scale.plotHeight + GRID.bottom;
        volH = Math.max(40, Math.round(totalH0 * VOL_BAND_RATIO));
        if (unit > 0) {
          const targetPlot = Math.max(breaks + TICK_PX, scale.plotHeight - volH);
          const sEff = Math.min(3, Math.max(0.5, ((targetPlot - breaks) / unit) * sliderScale));
          scale = computeYAxis({
            series: fallbackSeries,
            priceTypes: state.priceTypes,
            sliderScale: sEff,
            allowBreak: yCompress,
            perUsd: perUsdOf(state.currency),
            prev: splitScalePrevRef.current[ALIGN_KEY],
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
      if (p.vis.length === 0) continue;
      const frozen =
        splitBaseRef.current && splitBaseRef.current.key === yAdaptKey && splitBaseRef.current.intervalUsd[p.key] != null
          ? { intervalUsd: splitBaseRef.current.intervalUsd[p.key] }
          : undefined;
      const lim = panelLimitOf(p.key);
      let scale = computeYAxis({
        series: p.vis,
        priceTypes: state.priceTypes,
        sliderScale,
        allowBreak: yCompress,
        perUsd: perUsdOf(state.currency),
        prev: splitScalePrevRef.current[p.key],
        freeze: frozen, // 非触发时机冻结步长（格数随范围自然伸缩）
        yMin: lim.min, // 该面板自己的上下限（第六轮待办②）；null = 自动
        yMax: lim.max,
      });
      let volH = 0;
      if (volumeOn) {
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
            allowBreak: yCompress,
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
    // 一排面板的绘图区等高（时间轴同一水平线）：各自范围不变、步长不变，矮的往上 / 下补整格
    const targetH = Math.max(0, ...Object.values(m).map((x) => x.scale.plotHeight));
    for (const k of Object.keys(m)) {
      // 用户给这张面板设了上下限的，高度就是它的范围，不补格（补格会越过用户给的限位）
      const limited = panelLimitOf(k);
      if (limited.min == null && limited.max == null) m[k] = { ...m[k], scale: padYScaleToHeight(m[k].scale, targetH) };
    }
    return m;
  }, [splitActive, yAlign, adjusting, visibleSlotPanels, visOrderedPanels, state.priceTypes, sliderScale, yCompress, state.currency, volumeOn, panelGridTop, yAdaptKey, panelLimitOf, yLimitLive]);
  // 基线在渲染提交后写入（渲染期写 ref 会被并发渲染污染）；刷选拖动中不更新
  useEffect(() => {
    if (adjusting) return;
    if (!splitActive) {
      frozenPanelPlansRef.current = null;
      splitBaseRef.current = null;
      splitScalePrevRef.current = {};
      return;
    }
    frozenPanelPlansRef.current = panelScalePlans;
    const intervalUsd: Record<string, number> = {};
    const prev: Record<string, YScale> = {};
    if (yAlign) {
      const first = Object.values(panelScalePlans)[0];
      if (first) {
        intervalUsd.__aligned__ = first.scale.intervalUsd;
        prev.__aligned__ = first.scale;
      }
    } else {
      for (const [k, plan] of Object.entries(panelScalePlans)) {
        intervalUsd[k] = plan.scale.intervalUsd;
        prev[k] = plan.scale;
      }
    }
    splitBaseRef.current = { key: yAdaptKey, intervalUsd };
    splitScalePrevRef.current = prev;
  }, [splitActive, yAlign, panelScalePlans, adjusting, yAdaptKey]);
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
  // 面板头行高（追补⑤重排）：轴列用同一偏移对齐面板绘图区顶。
  // 第七十九轮：卡片顶部预留拖移把手行（PANEL_GRIP_H），滚动容器再垫 SCROLL_PAD_TOP
  // 容纳把手凸出上边线的上半——轴列偏移同步 = 各段之和。
  // PANEL_HEAD_H 已随面板头删除退役（第一百四十六轮，与药丸信息重复）
  const PANEL_GRIP_H = 14;
  const SCROLL_PAD_TOP = 10;
  // 分图卡片左右内边距、时间轨下方留白、滚动容器底部留白：轨道左下角停「轴同步」要贴到
  // 时间轨同一行，纵向 = 容器底部留白 + 卡片时间轨下方留白 + 卡片边框，横向 = 卡片边框 + 内边距
  const PANEL_PAD_X = 8;
  const SPLIT_TRACK_MARGIN_BELOW = 6;
  const SPLIT_TRACK_PAD_BOTTOM = 6;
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
    setDrill({
      group,
      label: s.label,
      originGran: state.granularity === 'quarter' ? 'quarter' : 'month',
      originBucket: bucketId,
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
    setFocusWeekId(null); // 用户主动刷选 = 焦点带完成使命（第一百九十轮）
    commitWindowIds([buckets[s].id, buckets[e].id]);
  };

  // 2026-11-13 时间筛选单值化：合并模式底部拖块 = 筛选范围编辑器——轨道全域 =
  // 数据全集，两手柄直接写最早/最晚时间（单值选择器只管最晚时间）。拖动 =
  // 固定范围（adaptive 置 false，退出跟随产品的默认近段窗口）。
  const onFilterRangeChange = (s: number, e: number): void => {
    if (!buckets[s] || !buckets[e]) return;
    setFocusWeekId(null);
    actions.set({ adaptive: false, rangeStart: buckets[s].id, rangeEnd: buckets[e].id });
  };

  /** 独立模式下面板时间轴只动自己的生效窗口（共享窗口未变）。 */
  const onPanelWindowChange = (key: string) => (s: number, e: number): void => {
    if (!buckets[s] || !buckets[e]) return;
    setFocusWeekId(null); // 分离轨道拖动/点选同样清除焦点周（第一百九十轮）
    commitPanelWins((prev) => ({ ...prev, [key]: [s, e] }));
  };

  // 跨面板悬停参考线：同步 = 任一面板悬停的时间列广播到全部面板（同一查看窗口，
  // 下标同义）；独立 = 各面板窗口不同，只亮本面板
  const onPanelHoverOf = (key: string) => (v: number | null): void => {
    if (synced) setSplitHoverIdx((cur) => (cur === v ? cur : v));
    else setPanelHoverIdxs((prev) => (prev[key] === v ? prev : { ...prev, [key]: v }));
  };

  /** 「轴同步」开关（开 = 各面板查看同一段时间，拖任一面板的时间轴全部联动；关 = 各面板时间范围
      独立调整，用于对齐不同上市节奏产品的可比区间）。2026-12-02 Eason「轴同步还是放在轴旁边比较
      合理」——不在工具行；分图没有共享轴列（每张面板自带 Y 轴，第六轮 E8②），停在横向轨道左下角 =
      最左一张卡片自己的 Y 轴下方、时间轨同一行，与品牌分列共用停靠位组件 AxisSyncDock（按钮中线
      对轨道线中线）。轨道没停在卡片贴左缘的位置时淡出（splitFlush），免得压住卡片的时间轨 */
  const syncDock = (
    <AxisSyncDock
      synced={synced}
      onClick={toggleSynced}
      titleOn="同步：各面板共用一段查看时间与区间选区，拖动全部联动"
      titleOff="独立：各面板分别调整查看时间与区间选区"
      style={{
        position: 'absolute',
        left: 1 + PANEL_PAD_X, // 卡片边框 + 卡片内边距 = 卡片内容左缘（自家 Y 轴刻度区左缘）
        bottom: SPLIT_TRACK_PAD_BOTTOM + SPLIT_TRACK_MARGIN_BELOW + 1, // 容器底部留白 + 卡片时间轨下方留白 + 卡片边框
        opacity: splitFlush ? 1 : 0,
        pointerEvents: splitFlush ? 'auto' : 'none',
        transition: `opacity ${motion.fast}ms`,
      }}
    />
  );

  const toolbarRangeInfo = useMemo(() => {
    if (compareTab || buckets.length === 0) return null;
    const rawRange: [number, number] | null = !splitActive
      ? brushRange
      : synced
        ? brushRange
        : (lastBrushPanel && !hiddenPanels.includes(lastBrushPanel) ? panelBrushes[lastBrushPanel] : null)
          ?? visOrderedPanels.map((p) => panelBrushes[p.key]).find((r): r is [number, number] => r != null && r[1] > r[0])
          ?? null;
    if (!rawRange || rawRange[1] <= rawRange[0]) return null;
    const loId = buckets[rawRange[0]]?.id ?? '';
    const hiId = buckets[rawRange[1]]?.id ?? '';
    if (!loId || !hiId) return null;
    const crossYear = /^\d{6}$/.test(loId) && /^\d{6}$/.test(hiId) && loId.slice(0, 4) !== hiId.slice(0, 4);
    const withYear = state.granularity !== 'week' || crossYear;
    const text = `${rangeBucketLabel(state.granularity, loId, withYear)} – ${rangeBucketLabel(state.granularity, hiId, withYear)}`;
    return {
      text,
      clear: () => {
        if (!splitActive || synced) {
          setBrushRange(null);
        } else {
          setPanelBrushes({});
          setLastBrushPanel(null);
        }
      },
    };
  }, [compareTab, buckets, splitActive, synced, brushRange, lastBrushPanel, hiddenPanels, panelBrushes, visOrderedPanels, state.granularity]);

  // ---- 渲染 ----
  // 多平台对比入口（2026-12-01 C1-2）：收进 ⋯ 菜单「视图」组首位；进入多平台后
  // 「← 返回多产品对比」仍在 PlatformCompareView 顶部行尾原位可见。
  return (
    <div>
      {/* 工具行：与品牌分列视图共用同一条工具行的同一套槽位（ChartToolRow，2026-12-02 Eason：
          「现在不同显示模式下这一栏的功能完全不一样，位置也不一样；这是不合理的」「设置齿轮放到显示的左侧去放置」）——
          齿轮 → 显示 → 阶梯｜平滑 ‖ 右簇（靠右）：显示全部 → 翻页 → 图例 → ⋮
          （翻页紧挨图例左边：「这个居右，放在图例左边」）。「轴同步」不在工具行 → 时间轨左侧（syncDock）；
          合并图没有翻页；药丸带在各面板内（见下），不再有共享药丸行 */}
      {!compareTab && (
        <ChartToolRow
          gear={
                <ChartToolbar
                  mode="gear"
                  currency={state.currency}
                  sliderScale={sliderScale}
                  onSliderScale={setSliderScale}
                  showYTicks={showYTicks}
                  showTiers={showTiers}
                  onShowTiers={setShowTiers}
                  onShowYTicks={setShowYTicks}
                  tiersDefault={false} // 第196轮整改2：本页档位默认关，蓝点按偏离默认判断
                  yCompress={yCompress}
                  onYCompress={setYCompress}
                  yAlign={yAlign}
                  onYAlign={splitActive ? setYAlign : undefined}
                  priceTypesAfter={onlyMainCtl}
                  compactLeft // 2026-11-05 Eason：左簇（隐藏对比产品/Y 轴范围）收进设置齿轮
                  yLimit={activePanelLimit} // A1 收口：显示画面实际生效值（范围过期时呈现自动）；分图不拉齐 = 当前面板限位，拉齐 = 全图共享限位
                  onYLimit={commitYLimit}
                  yRangeScale={splitActive ? (panelScalePlans[activePanel?.key ?? '']?.scale ?? null) : yFinal}
                  yLimitScopeLabel={splitActive && !yAlign && activePanel?.card.main ? modelNameOf(activePanel.card.main.modelId) : undefined}
                  onlyMainActive={onlyMain.active}
                  panelOptions={splitActive && !yAlign ? visOrderedPanels.map((p) => ({ key: p.key, label: panelLabelOf(p.card) })) : undefined}
                  activePanelKey={activePanel?.key ?? null}
                  onSelectPanel={setActivePanelKey}
                  onGearOpenChange={setGearOpen}
                />
          }
          // 「显示」= 产品组｜品牌｜合并：与选品浮窗顶行同一个控件、同一份状态（Eason 2026-12-01 深夜 57④）
          display={<DisplayBasisSwitch testId="chart-display-basis" />}
          settings={
                <ChartToolbar
                  mode="lineShape"
                  lineShape={lineShape}
                  onLineShape={setLineShape}
                />
          }
          rangeControl={
            toolbarRangeInfo ? (
              <RangeModeBar
                rangeText={toolbarRangeInfo.text}
                mode={rangeMode}
                onMode={setRangeMode}
                onClear={toolbarRangeInfo.clear}
              />
            ) : undefined
          }
          pager={splitActive ? <SlotNavButtons navigation={slotNavigation} /> : undefined}
          // 图例工具（整合产品组按组分类 + 按图显隐 / 恢复 + 搜索 / 隔离）
          legend={(legendSeries.length > 0 || hiddenPanels.length > 0) ? (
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
          carryGap={
            <CarryGapToggle
              active={carryAvailable && carryGapOn}
              disabled={!carryAvailable}
              disabledReason={carryDisabledReason}
              onToggle={setCarryGapOn}
            />
          }
          more={
                <ChartToolbar
                  mode="actions"
                  currency={state.currency}
                  sliderScale={sliderScale}
                  onSliderScale={setSliderScale}
                  showYTicks={showYTicks}
                  showTiers={showTiers}
                  onShowTiers={setShowTiers}
                  onShowYTicks={setShowYTicks}
                  tiersDefault={false} // 第196轮整改2：本页档位默认关，蓝点按偏离默认判断
                  yCompress={yCompress}
                  onYCompress={setYCompress}
                  priceTypes={state.priceTypes}
                  onPriceTypeToggle={setPriceType}
                  tipMode={tipMode}
                  onTipMode={setTipMode}
                  labelMode={labelMode}
                  onLabelMode={setLabelMode}
                  pointPanelOpen={pointPanelOpen}
                  onPointPanelToggle={() => setPointPanelOpen((v) => !v)}
                  volumeOn={volumeOn} // 组框只剩「量」（2026-11-28：大促档期/促销权益收回 ⋯）
                  onVolumeOn={setVolumeOn}
                  marginOn={marginOn} // 2026-11-17 Eason：销毛率小卡开关
                  onMarginOn={setMarginOn}
                  volumeMode={volumeMode}
                  onVolumeMode={setVolumeMode}
                  promoBandsOn={promoBandsOn} // 2026-11-28：大促档期 / 促销权益在 ⋯ 菜单；2026-12-09：缺周沿用外置到图例右侧
                  onPromoBandsOn={setPromoBandsOn}
                  offersOn={offersOn}
                  onOffersOn={setOffersOn}
                  offersAvailable={state.granularity === 'week'} // 月 / 季粒度不画促销徽章：菜单项禁用（2026-11-29 审计修复 P2-25）
                  changeThreshold={changeThreshold}
                  onChangeThreshold={setChangeThreshold}
                  // 2026-11-12 Eason：多平台对比进稳定版（第196轮曾随全局平台化隐藏
                  // 入口，现恢复；PlatformCompareView 本就无通道门禁）
                  onOpenPlatformCompare={() => setPriceSubview('platforms')} // 2026-12-01 C1-2：多平台对比入口收进 ⋯「视图」组
                />
          }
        />
      )}
      {/* 合并模式没有顶排药丸带（2026-11-07 Eason 采纳 A）：品牌信息由名称带（悬停展开）
          与悬停明细卡（产品名前品牌）承接；分离模式的药丸在各面板头内 */}

      {/* 纠错模式状态条：通过右侧悬浮球开启后出现，不占图表宽度（含多平台对比视图） */}
      {props.fixMode && <FixModeBar onExit={() => props.onExitFixMode?.()} />}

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
              preset={compareInit}
              buckets={buckets}
              win={win}
              filterBounds={filterBounds}
              adjusting={adjusting}
              onWindowChange={onWindowChange}
              onAdjusting={setAdjusting}
              sliderScale={sliderScale}
              onSliderScale={setSliderScale}
              yCompress={yCompress}
              onYCompress={setYCompress}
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
              display: 'flex',
              alignItems: 'flex-start',
              gap: space.md,
              marginBottom: space.sm,
            }}
          >
            {/* 拉齐分图共享 Y 轴列（2026-12-03 Eason：与品牌分列保持一致，只在最左侧显示唯一一根 Y 轴，
                「轴同步」停在轴列底部与卡片时间轨齐平）；取消拉齐后隐藏此列、每张卡片自画 Y 轴 */}
            {showSharedLeftAxis && alignedPlan && (
              <div
                data-testid="split-shared-y-axis"
                style={{
                  flex: `0 0 ${Math.max(alignedAxisW, AXIS_SYNC_TOGGLE_MIN_W)}px`,
                  paddingTop: SCROLL_PAD_TOP + 1 + PANEL_GRIP_H + panelHeadRowH,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-end',
                  flexShrink: 0,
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
                <AxisSyncDock
                  align={alignedAxisW >= AXIS_SYNC_TOGGLE_MIN_W ? 'center' : 'right'}
                  style={{ width: '100%', marginTop: 0 }}
                  synced={synced}
                  onClick={toggleSynced}
                  titleOn="同步：各面板共用一段查看时间与区间选区，拖动全部联动"
                  titleOff="独立：各面板分别调整查看时间与区间选区"
                />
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
                  ref={slotNavigation.setTrackRef}
                  className="price-trend-split-scroll"
                  role="region"
                  aria-label="分离走势面板，可横向滚动"
                  tabIndex={0}
                  onScroll={onSplitTrackScroll}
                  style={{
                    display: 'flex',
                    alignItems: 'stretch',
                    gap: space.md,
                    overflowX: 'auto',
                    overflowY: 'hidden',
                    scrollbarGutter: 'stable',
                    // 顶部垫高容纳拖移把手凸出上边线的上半；原生滚动条已隐藏，
                    // 溢出提示由下方常驻滑动块（SplitScrollBar）承担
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
                          padding: `${PANEL_GRIP_H}px ${PANEL_PAD_X}px 0`, // 顶部预留把手行（第七十九轮）
                          background: color.canvas,
                          boxSizing: 'border-box',
                        }}
                      >
                        {/* 拖移把手（第七十九轮）：整卡实时跟手拖移 + 邻卡 FLIP 滑移 */}
                        <span
                          role="button"
                          data-drag-grip="true"
                          aria-label={`拖动调整 ${panelLabelOf(p.card)} 面板位置`}
                          title="拖动调整面板顺序"
                          onPointerDown={handleProps.onPointerDown}
                          style={{
                            position: 'absolute',
                            top: 0,
                            left: '50%',
                            transform: 'translate(-50%, -50%)',
                            zIndex: 10,
                            display: 'inline-flex',
                            alignItems: 'center',
                            padding: '0 9px',
                            height: 18,
                            background: color.canvas,
                            border: `1px solid ${isDragging ? color.link : color.hairline}`,
                            borderRadius: radius.pill,
                            boxShadow: '0 1px 2px rgba(0, 0, 0, 0.06)',
                            color: isDragging ? color.link : color.mute,
                            lineHeight: '16px',
                            ...handleProps.style,
                          }}
                        >
                          <HolderOutlined style={{ fontSize: 10 }} />
                        </span>
                        {/* C2（2026-12-01）：组标题（支持溢出省略 tooltip；同为拖拽热区） */}
                        <span
                          onPointerDown={handleProps.onPointerDown}
                          style={{
                            position: 'absolute',
                            top: 0,
                            left: 10,
                            transform: 'translateY(-50%)',
                            zIndex: 10,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '0 4px',
                            background: color.canvas,
                            fontSize: 11,
                            color: color.body,
                            maxWidth: '40%',
                            ...handleProps.style,
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{panelLabelOf(p.card)}</span>
                        </span>
                        <div
                          onPointerDown={handleProps.onPointerDown}
                          style={{
                            height: panelHeadRowH,
                            boxSizing: 'border-box',
                            padding: '0 4px 2px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 2,
                            minWidth: 0,
                            ...handleProps.style,
                          }}
                        >
                          {/* 第六轮 E6：面板一键显隐（眼睛，贴卡片左缘、内容上方；至少保留
                              一张可见——最后一张不可隐藏）+ 常显「‹ ›」换位按钮（拖移把手保留） */}
                          <PanelToolBtn
                            testid={`panel-hide-${p.key}`}
                            label={panelHidden ? '显示该面板' : '隐藏该面板'}
                            onClick={() => togglePanelHidden(p.key)}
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
                        </div>
                        <Chart
                          /* 选区态所有线都留着（与合并图同规则），竞品自身的变化靠线末标注体现 */
                          series={p.vis}
                          hiddenKeys={hiddenKeys}
                          tipBand="bottom"
                          timeTrackSlot={(
                            <div style={{ display: 'flex', alignItems: 'center', margin: `2px ${volumeOn ? VOL_AXIS_RIGHT_W : GRID.right}px ${SPLIT_TRACK_MARGIN_BELOW}px 0` }}>
                              {!showSharedLeftAxis && pi === 0 ? (
                                <div style={{ width: panelGridLeft, flexShrink: 0, display: 'flex', justifyContent: 'flex-start' }}>
                                  <AxisSyncDock
                                    synced={synced}
                                    onClick={toggleSynced}
                                    titleOn="同步：各面板共用一段查看时间与区间选区，拖动全部联动"
                                    titleOff="独立：各面板分别调整查看时间与区间选区"
                                  />
                                </div>
                              ) : (
                                <div style={{ width: yAlign ? cardNameZoneW : panelGridLeft, flexShrink: 0 }} />
                              )}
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
                          brush={brushInWindow(synced ? brushRange : (panelBrushes[p.key] ?? null), pw[0], pw[1])}
                          onBrushChange={(r) => {
                            const abs: [number, number] | null = r ? [r[0] + pw[0], r[1] + pw[0]] : null;
                            if (synced) {
                              setBrushRange(abs);
                            } else {
                              const next = { ...panelBrushes, [p.key]: abs };
                              setPanelBrushes(next);
                              if (abs) setLastBrushPanel(p.key);
                              else if (lastBrushPanel === p.key) {
                                setLastBrushPanel(Object.keys(next).find((k) => next[k] != null) ?? null);
                              }
                            }
                          }}
                          rangeMode={rangeMode}
                          onRangeMode={setRangeMode}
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
                          paneLabels={!yAlign} // 拉齐模式下由最左共享轴列渲染唯一「价格 USD」标题
                          paneLabelLayout="head" // 2026-11-07 稳定版三轮：标题独占行（2026-11-27 起唯一口径）
                          tipDiffBaseKey={panelExtra[p.key]?.diffBaseKey ?? null} // 第196轮整改1：价差列基准 = 本卡主品
                          margins={panelExtra[p.key]?.margins ?? undefined} // 第196轮整改4：销毛迷你卡（我司主品）
                          marginMiniOn={marginOn} // 2026-11-17：销毛率小卡开关（与合并图同开关）
                          volumeOn={volumeOn} // 第196轮整改5：量层（面板各自主品销量）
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
                          focusBand={panelFocusBands[p.key] ?? null} // 预警触发周（第一百九十轮）：覆盖该周的面板画焦点带
                          changeThreshold={changeThreshold}
                          showXLabels // 第一百五十二轮追补：分离面板同恢复图内时间轴（与合并主图
                          // 同口径——周 YYYYWxx、axisTickPlan 抽稀；下方 SplitTimeTrack 保留
                          // 拖柄调整与首尾/跨年标注）
                          onGeom={getSplitGeomCb(p.key)}
                          xTickStep={splitXTickStepByN.get(pw[1] - pw[0] + 1)}
                          crosshairIdx={synced ? splitHoverIdx : panelHoverIdxs[p.key] ?? null}
                          onCrosshairMove={onPanelHoverOf(p.key)}
                          crosshairY={yAlign && synced ? splitHoverY : null}
                          onCrosshairYMove={yAlign && synced ? setSplitHoverY : undefined}
                          fixMode={props.fixMode}
                          onFixPointClick={(seriesKey, bucketId) => {
                            const s = p.series.find((x) => x.key === seriesKey) ?? null;
                            const activePlatform = state.platform?.platforms?.[0] ?? s?.platform?.platforms?.[0] ?? null;
                            window.location.href = fixHrefOf(
                              { seriesKey, skuId: s?.skuIds[0] ?? null, brand: s?.brand ?? null, platform: activePlatform, bucketId },
                              state.countryCode,
                              state.granularity,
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
              <SplitScrollBar trackRef={splitScrollRef} />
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
                <div style={{ margin: `2px ${volumeOn ? VOL_AXIS_RIGHT_W : GRID.right}px 6px ${gridLeft}px` }}>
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
            paneLabels // 2026-11-06：名称带列顶部写「价格 USD」「销量 台 模拟」
            paneLabelLayout="head" // 2026-11-07 稳定版三轮：标题独占行、左缘对齐轴列（2026-11-27 起唯一口径）
            axisTickTexts={yAxisTickTexts} // 第196轮整改2：仅刻度场景轴列宽随内容自适应
            tipDiffBaseKey={ownMainKey} // 第196轮整改1：价差列基准 = 第一组主品（第六轮 E2：合并图全局基准默认 = 第一组主品）
            fixMode={props.fixMode}
            onFixPointClick={(seriesKey, bucketId) => {
              const s = allSeries.find((x) => x.key === seriesKey) ?? null;
              const activePlatform = state.platform?.platforms?.[0] ?? s?.platform?.platforms?.[0] ?? null;
              window.location.href = fixHrefOf(
                { seriesKey, skuId: s?.skuIds[0] ?? null, brand: s?.brand ?? null, platform: activePlatform, bucketId },
                state.countryCode,
                state.granularity,
              );
            }}
            onExitFixMode={props.onExitFixMode}
            margins={mergedMargins ?? undefined} // 第196轮整改4：销毛迷你卡（我司主品）
            marginMiniOn={marginOn} // 2026-11-17 Eason：销毛率小卡开关（量旁按钮控制）
            volumeOn={volumeOn} // 第196轮整改5：量层（柱|面积 + 右轴）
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
            yCompress={yCompress}
            onYCompress={setYCompress}
            lineShape={lineShape}
            onLineShape={setLineShape}
            carrySingleGap={carryAvailable && carryGapOn} // 缺周沿用（2026-11-28）
            labelMode={labelMode} // 第一百一十四轮：价格显示 详细/精简
            promoBandsOn={promoBandsOn}
            onPromoBandsOn={setPromoBandsOn}
            promoBands={promoBands}
            focusBand={focusBand} // 预警触发周（第一百九十轮）：窗口内画蓝色焦点带 + 小标签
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
                    ? '点击上方「产业与产品」选择产品开始分析'
                    : visSeries.length > 0 && chartSeries.length === 0
                      ? '所有产品已隐藏，点击右上角「图例」恢复显示'
                      : undefined
            }
            emptyAction={
              !allSeriesRes.failed && mainsEmpty && state.mainsEmptiedByData !== true ? (
                <Button type="primary" size="small" onClick={() => setPickerOpen(true)}>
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
