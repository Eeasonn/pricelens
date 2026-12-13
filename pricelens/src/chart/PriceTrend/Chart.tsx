// ============================================================
// §6.2/§6.3/§6.4 图主体：ECharts canvas + DOM 覆盖层。
// 第七轮（branch feature/y-axis-adaptive）Y 轴简化重构：
// - 值轴纯自适应（computeYAxis 分段压缩刻度），拖柄/档位 chips 删除；
// - ECharts 值轴整体隐藏，刻度线/刻度标签（12px K/M 缩写）/断轴符号/档位带全部 DOM 层绘制——
//   分段映射的数据喂归一化伪值（yNormOf），DOM 与 canvas 同源几何恒一致；
// - 断裂轴：值簇空白 ≥ 阈值（helpers 阈值常量）压成 BREAK_PX 条，双虚线 + 轴上断轴符号；
// - 档位带（仅 USD）：Y 轴左侧新增一列档位框（如 200~400 框住 200..400 刻度区段），
//   本币映射未定义不渲染；图隐藏（空态/几何失效）时随之隐藏；
// - 名称预留带：绘图区左缘常驻 NAME_ZONE_W 空白带，折线不进入——
//   系列名右缘锚在起点左侧、随窗口平移连续左移（第十轮：不再跳变），
//   滑到预留带左界即停驻带内（同一文案，位置连续）；文案去品牌前缀 + 去容量后缀 GB/TB
//   （品牌由色点/图例卡表达，第十轮）
// - 第十轮：每格高度伸缩滑杆收进币种符号旁的齿轮弹层（Popover），不占任何版面；
//   Y 轴模型可由外部传入（yScale，含刷选冻结与伸缩倍率），迷你图缺省内部自算
// - 折后价：monotone 平滑实线品牌色（第一百一十五轮起全系列同宽 2px，自有线不再加粗）
// - RRP：细实线（第五十二轮，比折后价细一档取代虚线）+ step 阶梯（平段+调价点垂直
//   跳变，不平滑），同色 85% 不透明度——粗细对比表达「主价/参照」层级
// - 缺采：跨接段仅虚线（第二十四轮撤销空心插值点）；价格标签自适应避让（resolveCollisions 两遍式）
// - 悬停：十字竖线（DOM）+ 钉顶附框（含折扣率胶囊，第五十二轮）+ 月/季下钻图标 +
//   offer 图标 + 商品现页链接；ECharts tooltip 禁用
// - 第五十二轮 图顶工具行单行三区：左 = $/齿轮 + 折后价/RRP 粗细线胶囊；中 = 系列图例页签
//   （由看板层注入并居中）；右 = 大促档期/offer/最高最低/价格变化提醒圆框组
// - 点击：月/季圈点（±12px 命中）触发下钻；周视图点击 = 锁定/解锁该时间列
// - 第二十轮：S/E 端点数值标签必放（symbolSize 0 修复 symbol 'none' 吞标签）；
//   齿轮弹层「Y 轴自动压缩」开关（关 = 无断轴完全连续）
// - 第三十二轮（多系列防挤）：
//   ① 生命周期第二行计入名称避让盒（此前盒高少算 ~14px + 渲染自行上移 7px → 名称互压）；
//   ② 名称被避让推离锚点超 NAME_LEADER_PX → 画细引线连回首点；
//   ③ 聚焦模式：系列数 > FOCUS_MODE_THRESHOLD 时图面名称/生命周期行退场（识别走
//      图例卡），悬停折线（±HIT_PX）高亮该系列、其余降透明 0.15，聚焦系列名称回归；
//   ④ 月/季 P1 标签候选改「显示值变化点」；多系列时最大/最小降 P1；
//   ⑤ 空档位画虚线占位框（梯子连续可读）
// - 第一百一十三轮（评审）：明细浮层联动——浮层取数列 tipIdx = 本图悬停列 ?? 外部
//   crosshairIdx（第110轮参考线机制的延伸）：分离模式悬停任一面板时间列，其余面板
//   同列同步出各自的明细浮层（各显各的系列价格；十字实线/参考线图标仍只跟真实鼠标）。
//   新增 volumes 入参：量价看板浮层在价格行后追加「销量 …台」行
// - 第一百一十四轮（评审）：①悬停数据点只画品牌色小圆点（下钻悬停图标全撤，
//   商品现页链接保留在核心信息明细产品名）；②横向虚线随鼠标 Y 实时横跨所有图
//   （crosshairY 受控联动，与竖向参考线同机制）；③tipBox=true 时浮层改为图下方
//   居中预留框（量价看板；无悬停显灰色斜体提示）；④labelMode='compact' 精简标签
//   （每系列仅最高/最低/最新三价，白底胶囊避线）
// - 第一百八十五轮（外部 UX 审计落地）：悬停浮层周环比徽章翻转为「涨蓝跌琥珀」
//   （与图上变化标记同一口径，全站唯一）；Y 轴刻度字号 8px → 10px（Y_TICK_FONT）；
//   高度动画在系统「减少动态效果」开启时跳过直接落终值；emptyHint 放宽为 ReactNode
//   供调用方区分「暂无数据」与「数据加载异常」
// - 第196轮（Eason 五条整改，2026-11-05）：
//   ① 悬停明细在「周环比/折扣率」后新增「价差」列（tipDiffBaseKey 传入主品 key 才
//      出现）：口径/格式与 TrendTables 宽表价差区完全同源（同一 diffPct），主品行留空、
//      对比行带符号百分比、缺值「—」；tip 浮层与 tipBox 预留框两模式同一 body 同源。
//   ② 「价格档位」内部缺省态翻转为关（showTiers 受控仍以调用方为准）；仅刻度场景
//      轴列宽随 axisTickTexts 自适应（tickZoneWidthFor）。
//   ③ 名称预留带（zone 模式）恢复：nameZoneWidth 传入 → 全部名称药丸进「Y 轴
//      刻度标签右侧、绘图区左缘」带（带右缘贴绘图区），药丸与价格线位置对齐
//      （首桶 y 钳带内，重叠最小位移避让，单行不换行）。
//   ④ 销毛迷你卡：margins 传入（我司主品逐桶销毛点）→ 悬停浮层上方 8px 处再浮一张
//      迷你卡（销毛率大数字 + 单台毛利/成本小字；缺数据显「—」）。
//   ⑤ 量层：volumeOn 开启 → 价格绘图区下方叠量带（volumeHeight 定高），柱/面积两
//      模式视觉常量与量价页 VolumeBars 同源；右轴刻度随量层缩放（gridRight 24→56），
//      价格区与量带之间无分界线（x 轴线隐藏、时间标签下移到量带之下）。
//      2026-11-05 复检五件套：面积渐变再淡 50%；量带左缘归属小药丸（volumeOwner）；
//      悬停量带出单行量值小卡 + 细竖参考线，并经 hoverNameKey 同通道高亮主品线；
//      最高/最低/最新常驻纯数字标注（buildVolumeMarks，带内独立避让）；
//      销毛 / 销量 / 价格主卡同组定侧（tipGroupPlacement）。
// ============================================================
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { Popover } from 'antd';
import { TagOutlined, CloseOutlined } from '@ant-design/icons';
// 按需注册（第十八轮）：core + Line/Scatter + Grid + Canvas；平滑折后价线体走共享控制点 SVG，
// ECharts 保留标签、阶梯线、RRP 与阶梯模式缺采桥。
import * as echarts from 'echarts/core';
import { LineChart, ScatterChart } from 'echarts/charts';
import { GridComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([LineChart, ScatterChart, GridComponent, CanvasRenderer]);
import type { CurrencyMode, Granularity, Series } from '../../dataModel/types';
import { brandColorOf, color, currencyCodeOf, font, fontSize, formatPrice, radius, rangeRuler, selectAccent, selectSoft, selectSoftInk, shadow } from '../../theme/tokens';
import { measureText } from '../../components/ProductCascader';
import Category1QuickSwitch from './Category1QuickSwitch';
import { antdEscLayerOpen, hasOpenEscLayers, useTopEscClose, useTreeData } from '../../components/ProductPicker/pickerBits';
import { lifecycleDeltaOf, type LifecycleDelta } from '../../dataModel/aggregate';
// 区间量尺（2026-11-06 Eason 拍板）：读数 / 量尺几何 / 量带细档上限（纯计算见 rangeRuler）
import { buildRangeSummary, RANGE_MODE_HINT, RANGE_MODE_LABEL, rulerEffectivePricesOf, rulerLayerOf, rulerSummaryOf, summaryCardRectOf, volumeBandMaxOf, type RangeMode, type RulerLayerSide } from './rangeRuler';
import RangeRulerLayer from './RangeRulerLayer';
import RangeSummaryCard from './RangeSummaryCard';
import { buildSmoothPriceSegments } from './smoothPricePaths';
import { flyToLegend } from './flyToLegend';
import type { CrosshairYBus } from './crosshairYBus';
// 第196轮整改4（销毛小卡）：只 import 量价侧销毛模型类型（数据由 index 层计算传入）
import type { MarginCostPoint } from '../../dataModel/marginCost';
import { salesSourceBadge, salesSourceNote, salesSourceOf } from '../../dataModel/volume';
import { useFilters } from '../../state/FiltersContext';
// 第一百八十五轮（外部 UX 审计）：JS 动画统一吃系统「减少动态效果」设置
import { prefersReducedMotion } from '../../theme/motion';
import {
  BREAK_PX,
  GRID,
  TICK_PX,
  TICK_DASH_W,
  VOL_AXIS_RIGHT_W,
  axisChrome,
  carriedPriceAt,
  carriedWeekIdxsInWindow,
  computeYAxis,
  curCodeOf,
  diffPct,
  discountBadgeOf,
  fmtInt,
  fmtSignedPct,
  isValueInScale,
  moneyPlain,
  perUsdOf,
  rangeBucketLabel,
  smoothAreaSegments,
  xPxOf,
  yPxOf,
  type Geom,
  type StripGeom,
  type YScale,
} from './helpers';
import TierBand from './TierBand';
// 纯计算层（第十八轮抽离）：几何/标签计划/端点/option/DOM 数据全部显式入参纯函数
import {
  buildChangeMarks,
  changePctText,
  curveNameOf,
  FOCUS_MODE_THRESHOLD,
  Y_TICK_FONT, // 第一百八十五轮（外部 UX 审计）：Y 轴刻度字号 8px → 10px（共享常量）

  buildEndpointBadges,
  buildEndpointMarks,
  fitNameZoneGeom,
  buildLabelPlan,
  buildOfferMarkers,
  offerLineItems,
  buildOption,
  buildTierBoxes,
  buildTickRows,
  buildVolumeMarks,
  volumeBarHeightOf,
  collectTierValues,
  primaryPriceOf,
  scaleToDisplay,
  seriesPillMetaOf,
  thinTickRows,
  tipBandPlanOf,
  tipHeaderWOf,
  tipRateColWidth,
  type LineShapeChoice,
  type NameZonePillSpec,
  type PromoBand,
  type SeriesNameItem,
} from './chartModel';
import { seriesKeyMatches } from './tableModel';
import { createPortal } from 'react-dom';
import OfferPopover from './OfferPopover';
import ChartToolbar from './ChartToolbar';
import BrandDot, { brandLabelOf } from '../../components/BrandMark';

/** 悬停卡组定位（2026-11-18 审计清理：现行语义 = 内联 group 构造（left 恒 x0）
 *  + transform 锚定 + portal 视口钳制两层；旧「估算宽 + plot 级钳回」三函数
 *  （tipOverlayLeft/tipGroupPlacement/tipGroupAnchor）已无调用方，随死代码删除。
 *  TipGroupPlacement 接口保留——现行 group 构造的返回形态。 */
export interface TipGroupPlacement {
  mainLeft: number;
  side: 'right' | 'left';
  edgeX: number;
}

export interface ChartProps {
  series: Series[];
  granularity: Granularity;
  currency: CurrencyMode;
  priceTypes: { discounted: boolean; rrp: boolean };
  // 第七轮：height/y 已删 —— 容器高 = gridTop + plotHeight + GRID.bottom（自适应派生），
  // Y 轴 = 纯自适应分段刻度（无手动覆盖）
  /** Y 轴左边距；缺省按最长刻度估算 */
  gridLeft?: number;
  /** 第一百一十五轮：右侧留白（量价面板预留销量轴列，轴信息不与绘图区重叠）；缺省 GRID.right */
  gridRight?: number;
  /** 图顶卡片区预留高；缺省按 series 数量推（gridTopFor） */
  gridTop?: number;
  // 系列图例页签由看板层通过 legend 注入图顶工具行中央，底部只保留时间轴。
  enableDrill?: boolean; // 月/季视图圈点下钻
  enableOffer?: boolean; // 周视图 offer 图标
  /** 悬停浮卡的层级（2026-12-04 审计 A-08）：浮卡 portal 到 document.body、默认 z-index 46；
   *  图挂在 antd Modal（默认 1000）里时（下钻弹窗的迷你图）要传高于弹窗的值，否则浮卡被弹窗盖住 */
  tipZIndex?: number;
  onDrill?: (seriesKey: string, bucketId: string) => void;
  /** 空态文案（第一百八十五轮放宽为 ReactNode：调用方可用「主句 + 副句」节点
   *  区分「暂无数据」与「数据加载异常」，沿用同一居中排版） */
  emptyHint?: ReactNode;
  /** 空态下的快捷行动按钮（例如「选择产品」） */
  emptyAction?: ReactNode;
  /** 窗口标识（起止下标）；变化 = 重采样换列，锁定列下标失义 → 复位 */
  windowKey?: string;
  /** 外部计算的 Y 轴模型（主图传入，含刷选拖动冻结与伸缩倍率）；缺省内部自适应（迷你图） */
  yScale?: YScale;
  /** 每格高度伸缩倍率（受控；缺省用内部状态，齿轮弹层在两种模式下都可用） */
  sliderScale?: number;
  /** 伸缩倍率提交（滑杆松手回调；缺省写内部状态） */
  onSliderScale?: (v: number) => void;
  /** 绘图区横向几何原语上报（第十五轮：促销热力带与时间轴逐像素对齐用） */
  onGeom?: (g: StripGeom | null) => void;
  /** 大促背景带开关（第三十四轮，受控，缺省内部状态 true）：俄区促销档期在绘图区着色 */
  promoBandsOn?: boolean;
  /** 开关提交（缺省写内部状态） */
  onPromoBandsOn?: (v: boolean) => void;
  /** 促销带数据（index 层按窗口算好；空 = 无带） */
  promoBands?: PromoBand[];
  /** 预警事件焦点带（第一百九十轮，外部 UX 审计落地）：预警页跳转携带的事件周
   *  在绘图区着色——相对可见窗口的局部下标区间（预警触发周 = 单桶，startIdx =
   *  endIdx）；null/缺省 = 不画。视觉与大促带同构但用蓝色系（浅蓝底 + 顶缘细蓝线），
   *  不与大促带的红色档期语言混淆；带内放得下时另出「预警触发周」小标签 */
  focusBand?: { startIdx: number; endIdx: number } | null;
  /** 价格变化提醒阈值（第四十六轮挪出齿轮到标题行，受控）：相较前一有值点
   *  |Δ|≥阈值出 ↓/↑ 徽标；null=关闭；0=标出全部真实变化 */
  changeThreshold?: number | null;
  // ---- 第五十二轮 图顶工具行三区（全部受控入参，缺省 = 不渲染对应区，下钻弹窗复用） ----
  /** 折后价/RRP 显隐切换（左区粗/细线胶囊） */
  onPriceTypeToggle?: (key: 'discounted' | 'rrp', next: boolean) => void;
  /** offer 权益开关（中区圆框组） */
  offersOn?: boolean;
  /** offer 权益开关提交 */
  onOffersOn?: (v: boolean) => void;
  /** 价格变化提醒开关+阈值提交（中区圆框组；null=关） */
  onChangeThreshold?: (v: number | null) => void;
  // ---- 第五十四轮追补：工具行抽 ChartToolbar 共享组件；分离模式面板 chrome=false
  //      不渲染设置行，由面板网格上方的常驻工具行统一控制 ----
  /** 图顶工具行显隐（缺省 true）；false = 整行不渲染（含齿轮），gridTop 由调用方收窄 */
  chrome?: boolean;
  /** 图顶工具行中间的系列页签；用于把图例从时间区域上移到工具行中央。
   *  第一百七十八轮起 = 看板合并模式注入产品药丸带（工具行中区常驻居中） */
  legend?: ReactNode;
  /** RRP 胶囊之后的插槽（第一百七十八轮）：短竖线 + 全局「仅查看主产品」 */
  priceTypesAfter?: ReactNode;
  /** 悬停小页签比率口径：wow = 周环比（默认）；discount = 折扣率（vs RRP） */
  tipMode?: 'discount' | 'wow';
  onTipMode?: (v: 'discount' | 'wow') => void;
  onLabelMode?: (v: 'detail' | 'compact') => void;
  /** 时点摘要开合（工具行 ⋯ 菜单；不传 = 菜单里不出现） */
  pointPanelOpen?: boolean;
  onPointPanelToggle?: () => void;
  /** 轴列绘制（第五十四轮追补⑤）：false = 面板不画档位带/刻度标签/断轴省略号——
   *  分离模式这三样由卡片外侧的共享轴列（SplitAxisColumn）统一承担，面板只留绘图区。
   *  绘图区网格提示线已移除（第九十轮） */
  axisChrome?: boolean;
  /** Y 刻度线（第九十一轮恢复齿轮开关，缺省开 = 刻度值 + 短横线）；
   *  关 = 只保留价格档位带，档位文字居中整个轴区宽度。轴区总宽恒定不随开关变化。
   *  受控传 onShowYTicks（看板层统一写）；缺省用内部状态（下钻弹窗等自管场景） */
  showYTicks?: boolean;
  onShowYTicks?: (v: boolean) => void;
  /** 价格档位带开关（第一百九十三轮，Eason）：与 Y 刻度线独立——两个轴
   *  （数值刻度 / 价格档位）各自可显隐；关 = 轴列不画档位带，轴区总宽恒定不变。
   *  受控传 onShowTiers；缺省用内部状态（多平台对比等自带工具行的场景必须接上，
   *  否则勾选恒为开、点击无效）。 */
  showTiers?: boolean;
  onShowTiers?: (v: boolean) => void;
  /** 图例与联动查询使用的系列全集；名称带只渲染其中可见且属于本图的项 */
  nameSeries?: Series[];
  /** 隐藏系列 key 集；隐藏项不生成图内名称药丸 */
  hiddenKeys?: Set<string>;
  /** 名称药丸点击的隐藏回调；恢复统一走图例 */
  onToggleHidden?: (seriesKey: string) => void;
  /** 第一百一十五轮：顶部品牌图例带悬停的产品（受控入站）——图内高亮该系列，
   *  并在其价格线起点画竖向指引虚线；null = 无悬停（图内名称药丸悬停态不受影响） */
  legendHoverKey?: string | null;
  /** 折线形态（受控；缺省内部状态）。缺省 smooth = 圆滑曲线（2026-11-28 Eason：自适应档
   *  退役，任何粒度默认平滑；切换在工具行主屏） */
  lineShape?: LineShapeChoice;
  onLineShape?: (v: LineShapeChoice) => void;
  /** 分列：缺采段也使用实线，避免把线型误读成产品关系。 */
  solidMissingBridge?: boolean;
  /** 「缺周沿用」（2026-11-28 Eason）：中间只缺一周的缺口按上一周价格画平，沿用周画
   *  空心点、悬停卡该行标「沿用」。只作用于折后价线的画线层与悬停卡；series.points
   *  保持 price=null，标签 / 极值 / 区间量尺 / 明细表 / Agent 读不到沿用值。缺省 false */
  carrySingleGap?: boolean;
  // ---- 纠错模式（2026-12-03 回归：由右侧悬浮球触发，不占图面宽度）----
  /** true = 图上全部实采价格点变为可点击（命中直径 22px、点放大一号，cursor pointer）；
   *  点击经 onFixPointClick 跳管理台价格明细 */
  fixMode?: boolean;
  /** 纠错模式点按价格点（seriesKey + 该点 bucketId + 点位中标渠道/记录元信息）；页面层据此跳管理台 */
  onFixPointClick?: (
    seriesKey: string,
    bucketId: string,
    point?: { platform?: string | null; rowId?: string | null; skuId?: string | null },
  ) => void;
  /** 纠错模式 Esc 退出 */
  onExitFixMode?: () => void;
  /** 缺周沿用开关提交：图内自带工具行（多平台对比等）时 ⋯ 菜单出这一项；不传 = 菜单里
   *  不出（开关在页面的常驻工具行，如价格走势主图 / 分离面板） */
  onCarryGapOn?: (v: boolean) => void;
  /** 第110轮（评审）：true = 本图自带时间轴日期标签（分离模式每张小图可独立
   *  截图进 PPT）；缺省 false = 时间标签仍由底部刷选条统一承担 */
  showXLabels?: boolean;
  // ---- 第110轮（评审）：分离模式跨图参考线 ----
  /** 外部受控的悬停时间列下标（其他面板悬停时本面板同列画 1px 虚线参考线）；null = 无 */
  crosshairIdx?: number | null;
  /** 本图悬停时间列变化上报（分离模式联动用）；移出绘图区/图顶 = null */
  onCrosshairMove?: (idx: number | null) => void;
  // ---- 第一百一十四轮（评审）：横向虚线横跨所有图 ----
  /** 外部受控的悬停纵向位置（容器坐标 px，已钳入绘图区）——多面板共享 Y 轴时
   *  任一面板悬停，全部面板在同一高度画横向虚线；null = 无 */
  crosshairY?: number | null;
  /** 本图悬停纵向位置上报（与 onCrosshairMove 同一次 mousemove 内触发）；移出 = null */
  onCrosshairYMove?: (y: number | null) => void;
  /** 跨面板水平联动参考线订阅总线（零 React 重渲染，替代高开销根态 crosshairY） */
  crosshairYBus?: CrosshairYBus | null;
  // ---- 第一百一十三轮（评审）：联动明细浮层 + 销量行 ----
  /** 量价看板传入的销量序列，与 series.points 下标对齐（同窗同长）；浮层在系列价格行后、
   *  若该列值非 null 追加一行「销量 …台」；缺省不传或该列 null = 不渲染销量行 */
  volumes?: (number | null)[];
  /** 第一百一十三轮（评审）：true = 折线起点旁的系列名称药丸整体不画（量价看板：
   *  产品名已在面板头，面板内空间留给绘图区）；缺省 false 维持原语义 */
  hideNamePills?: boolean;
  /** 第一百一十四轮（评审）：true = 悬停明细改为「图下方居中预留框」（量价看板：
   *  浮层不再盖图；无悬停时框内显灰色斜体提示文案）；缺省 false = 跟随十字线的浮层 */
  tipBox?: boolean;
  /** 固定悬停/区间卡带位：
   *  - 'top'：列顶预留一条带（兼容既有单测），绘图区整体下移；
   *  - 'bottom'（2026-12-10 Eason 统一规范）：产品组/品牌/合并全部统一放图下方（紧跟时间轨下方），
   *    上部空间彻底紧凑、各列图表顶边与时间轨自然对齐，卡片高度按全量系列自由展开无滚动条。 */
  tipBand?: 'top' | 'bottom';
  /** 置于绘图区下方、底部数值卡上方的时间轨槽位（SplitTimeTrack 等），保证时间轨与左侧轴同步按钮对齐 */
  timeTrackSlot?: ReactNode;
  /** 列顶带容纳的行数上限。2026-12-04 起行数由本图按真实卡宽精算（chartModel.tipBandPlanOf）并经
   *  onTipBandRows 回传；这个值只在卡宽还没量到时（首帧 / 无布局环境）兜底 */
  tipBandRows?: number;
  /** 列顶带行数回传（2026-12-04 Eason「卡片高度要自适应」）：行数随卡宽 / 产品名 / 币种变化时上报，
   *  分列布局用它下移共享 Y 轴刻度——轴与各列绘图区顶边保持同一基准 */
  onTipBandRows?: (rows: number) => void;
  /** 第一百一十四轮（评审）：'compact' = 精简标签——每系列只标最高/最低/最新三价
   *  （数字直标无框、位置避线），其余数值标签不画；缺省 'detail' = 现行全量标签口径 */
  labelMode?: 'detail' | 'compact';
  /** compact 时是否标最高/最低。缺省标出。量价常驻传 false，只留最新价。 */
  markExtremes?: boolean;
  // ---- 第118轮（评审）：图内拖选时间段（量价看板三面板联动高亮分析） ----
  /** 已提交的高亮时间段（可见窗口桶下标 [起,止]）；null = 无。非空时：时间段外
   *  整体降透明、悬停明细只响应时间段内、高亮区顶部显示时间范围（点 × 清除） */
  brush?: [number, number] | null;
  /** 拖选上报：拖动中 committing=false 实时预览；松手 committing=true 提交或清除
   *  （拖距过小视为点击：已有高亮 = 清除，无高亮 = 忽略）。缺省 = 不启用拖选 */
  onBrushChange?: (r: [number, number] | null, committing: boolean) => void;
  /** 多系列区间对比卡内的 AI 追问入口（传入选区摘要文本） */
  onAskAiRange?: (summaryText: string) => void;
  /** 垂直定位线由面板统一绘制，图内不再另画一条。 */
  externalCrosshair?: boolean;
  /** 量价页用左右极差卡表达数值，不再在图中显示「拖动选择时间段」提示。缺省保留。 */
  showBrushHint?: boolean;
  /** 选择区间以外是否盖白幕。量价页关掉，避免卡片和折线上面再蒙一层。缺省盖上。 */
  dimOutsideBrush?: boolean;
  /** 量价页：竖线从绘图区顶延伸到图表容器底，与下方成本销毛带的同列竖线相接。 */
  extendCrosshair?: boolean;
  /** 第六轮（2026-12-02 Eason「跟随鼠标位置显示在图表中即可」）：true = 明细浮卡只在鼠标所在的那张图出现，
   *  联动列（crosshairIdx）只画竖参考线不出卡——分图一排 3 张窄面板时各面板同时浮卡会互相叠压 */
  tipOnOwnHoverOnly?: boolean;
  // ---- 第196轮（Eason 五条整改）----
  /** ①价差列基准（主分析产品系列 key）：传入且图上存在 ≥2 行时，悬停明细在
   *  「周环比/折扣率」后追加「价差」列——主品行留空（基准），对比行显示相对主品的
   *  价差百分比（与 TrendTables 宽表价差区同一 diffPct 同源）；缺省不传 = 不出该列 */
  tipDiffBaseKey?: string | null;
  /** ②仅刻度场景的轴列自适应宽输入（当前 Y 模型刻度文案集，axisTickTextsOf）：
   *  传入 → tick 列宽随内容收回；缺省 = 固定宽（量价/多平台/下钻等调用方不变） */
  axisTickTexts?: readonly string[];
  /** ③名称预留带宽（zone 模式恢复）：传入 = 全部名称药丸进图左侧名称带、按折线
   *  起点纵向等距分布；缺省 = 名称锚在折线起点旁（量价/多平台 hideNamePills 亦不变） */
  nameZoneWidth?: number;
  /** ④销毛迷你卡数据（我司主品逐桶销毛点，与 points 同下标对齐；index 层经
   *  marginCostOf 计算）：非空数组时悬停浮层上方再浮一张迷你卡；该桶无数据显「—」 */
  margins?: readonly (MarginCostPoint | null)[];
  /** 销毛率小卡开关（2026-11-17 Eason「量旁边加一个销毛率的按钮」）：false = 不渲染
   *  迷你卡；缺省 true = 既有调用方（量价页等）行为不变 */
  marginMiniOn?: boolean;
  /** ⑤量层开关（工具行「量」）：开启 = 价格绘图区下方叠量带（volumeHeight 定高），
   *  数据源 = volumes（与 points 同下标）。量价页等未传 = 不渲染 */
  volumeOn?: boolean;
  /** ⑤量层形态：柱（默认，视觉与量价页 VolumeBars 同常量）| 面积（纯半透明面积无描边） */
  volumeMode?: 'bar' | 'area';
  /** ⑤量柱并入价格绘图区（2026-11-10 Eason 量价页一个图）：不再有独立量带——
   *  柱贴绘图区底缘（右轴 = 销量三档刻度），图高不含量带；缺省 = 既有量带版式 */
  volumeInline?: boolean;
  /** ⑤量层柱/面积颜色（品牌色，index 层取我司主品系列色） */
  volumeColor?: string;
  /** ⑤量带高度 px（index 层按「压缩后总高 30%」算好传入）；缺省 = 图高 30% 兜底 */
  volumeHeight?: number;
  /** ⑤量带归属（2026-11-05 复检五件套）：这条量是谁的——量带左缘小药丸、量值小卡
   *  产品名、悬停联动高亮都以它为准。用对象不用 key：主品线被图例隐藏时不在 series
   *  里，药丸仍要能说明归属。未传 / 无量数据 = 药丸、悬停层、联动都不出 */
  volumeOwner?: { key: string; brand: string; text: string; name?: string; cfg?: string } | null;
  /** 合并多组 · 方案 B（2026-11-08 Eason 选型「主品切换」）：量带归属候选（各组主品）。
   *  传入 ≥2 个 = 量带一次只画一个主品（volumeActiveKey 指定，缺省第一个）——柱色/上限/
   *  极值标注/区间量尺/悬停量卡全部跟随 active；悬停量卡列出全部候选当周销量（不切换
   *  也能比数）。切换入口 = 销量归属药丸点击循环 + 名称带候选主品药丸右侧「量」按钮。
   *  缺省 / 单候选 = 现行为（volumeOwner/volumes/volumeColor 原样） */
  volumeCandidates?: { key: string; brand: string; text: string; name?: string; cfg?: string; color: string; volumes: (number | null)[] }[];
  /** 当前量带归属候选 key（受控）；缺省 = 第一个候选 */
  volumeActiveKey?: string | null;
  /** 切换量带归属（归属药丸循环 / 名称带「量」按钮） */
  onVolumeActiveKey?: (key: string) => void;
  // ---- 区间量尺与量价同骨架（2026-11-06 Eason 拍板；.impeccable/surfaces/range-ruler-volume-skeleton.md）----
  /** 区间读数方式。传入 = 选区改用量尺图层（时间胶囊 + 读数切换 + 每层量尺 + 极值点），
   *  选区态隐藏全局数值标签；缺省 = 旧版选区高亮（量价旧呈现） */
  rangeMode?: RangeMode;
  /** 切换读数方式；不传 = 胶囊下方不出切换 */
  onRangeMode?: (m: RangeMode) => void;
  /** 价格量尺量哪条线；缺省 = tipDiffBaseKey，再缺省 = 第一条 */
  rulerKey?: string | null;
  /** 区间模式不出量尺幅度框（没有基准线的图，如品牌分列——每列混着多个我司产品和竞品，量谁都不对）：
   *  false = 不量任何一条线，选区内每条线的变化都写进各自的名称药丸。缺省 = 出量尺，
   *  量尺那条线（及其它线）的分工见 rangeRuler.rulerLayerOf */
  rangeRuler?: boolean;
  /** 成本细线（与 points 同下标，显示币种；模拟成本）：价格层画成本细线、名称带出「成本 模拟」
   *  药丸、悬停主卡加「当月成本」脚行。Y 轴须由调用方把成本算进去 */
  costs?: readonly (number | null)[];
  /** 图层标注：名称带列顶部写「价格 USD」（有成本写「价格 / 成本」）与「销量 台 模拟」；需 nameZoneWidth */
  paneLabels?: boolean;
  /** 2026-12-01 深夜 Eason：按品牌分图时，图左侧产品药丸里的品牌名不显示（整列都是同一品牌） */
  hidePillBrand?: boolean;
  /** 外部统一传入的时间轴抽稀步长（分离面板/品牌分列全行按最窄图对齐用） */
  xTickStep?: number;
  /** 图层标题版式。'pill'（缺省）= 名称带列内、价格标题贴最高名称药丸上方、销量标题贴量带顶；
   *  'head'（2026-11-07 稳定版三轮）= 标题独占行、左缘 = 图左缘（轴列左缘）：价格标题在图顶行
   *  （调用方 gridTop 须计入 PANE_HEAD_H），销量标题在量带左上、与价格最低刻度字留白；
   *  销量归属药丸贴销量标题下，单线图（归属 = 唯一价格线）不重复出 */
  paneLabelLayout?: 'pill' | 'head';
  /** 分图独立 Y 轴模式下指定价格币种单位顶偏移（与共享轴列及固定位 Y 轴拉齐按钮对齐，零重叠） */
  paneLabelPriceTop?: number;
  /** 多图区间框选时，置于区间摘要卡头右侧的「区间同步」临时勾选开关 */
  rangeSyncAction?: ReactNode;
  // 第五十三轮：图例页签订阅铃铛撤除——订阅入口上移到时点页签（PriceSummary）尾
  // （用户：铃铛应在「上面大的页签」即来源链接之后，不该在图表小页签上）
}

const HIT_PX = 12; // 圈点点击/悬停命中半径
/** 小图 / 窄图阈值（2026-12-02 第六轮 E9，Eason 两句话分开落）：
 *  「小图表模式下只显示最新时间价格」→ 小图 = 绘图区宽 < 300（分图 3 列并排的 420px 面板、
 *  分列的窄列都算）：价格标签只保留最新时点（精简口径 + 不标极值），悬停浮卡照常跟随鼠标；
 *  「分辨率极端场景…直接不展示[卡片]，框内提示」→ 窄图 = 绘图区宽 < 150 或容器宽 < 230
 *  （6 列并排 / 手机级窗口）：不渲染悬停浮卡，悬停时出窄提示。阈值取经验值，可按真机再调 */
const SMALL_PLOT_W = 300;
const NARROW_PLOT_W = 150;
const NARROW_CONTAINER_W = 230;
/** 纠错模式价格点命中直径（≥10px 半径 → 22px 直径）与可见点直径 */
const FIX_HIT_D = 22;
const FIX_DOT_D = 9;
/** 第一百一十四轮：图下方居中明细预留框高度（tipBox 模式；日期行+一产品行+销量行 + 内边距） */
const TIP_BOX_H = 84;
/** 列顶固定悬停带的基础高：描边 2 + 内边距 4+5 + 卡头行 14 + 卡头下间距 2 + 表头行 17（行高 14 +
 *  下留白 2 + 分界线 1）= 44；每行 18 另计。2026-12-04 Eason「卡片高度要自适应，可以再小一点」：
 *  卡头行高 / 内边距在此钉死（此前卡头行高随级联 1.5 行高 = 16.5，内容比预留高出 2.5px）。
 *  分列视图的共享 Y 轴列要用同一份数字下移刻度，故导出 */
export const TIP_TOP_BASE = 44;
export const TIP_TOP_ROW_H = 18;
export const tipTopBandHeightOf = (rows: number): number => TIP_TOP_BASE + TIP_TOP_ROW_H * Math.max(1, rows);
/** 列顶带卡片内边距 / 卡头行高（与 TIP_TOP_BASE 的构成逐项对应；空态卡同款） */
const TIP_BAND_CARD_PAD = '4px 10px 5px';
const TIP_BAND_HEAD_LH = 14;
/** 悬停数据点小圆点直径（第一百一十四轮：替代下钻悬停图标） */
const HOVER_DOT_PX = 7;
/** 预警事件焦点带小标签（第一百九十轮，外部 UX 审计）：预警页跳转带来的触发周，
 *  图上焦点带顶缘的归属标注（业务语义，不带工程词） */
const FOCUS_BAND_LABEL = '预警触发周';
/** 第196轮整改4（2026-11-05 复检收敛）：销毛迷你卡高度——只留「销毛率 + 模拟
 *  徽标 + 大数字」单行（毛利/成本小字段随复检删除），高相应收窄 */
const MARGIN_MINI_H = 30;
/** 价格主卡外框比 W 多出的宽：content-box 下 width 只管内容区，左右内边距 10+10 与描边
 *  1+1 在外。翻侧与贴线边必须按外框算——此前按 W 算，左翻时主卡右缘越过触发线 6px，
 *  三卡贴线边对不齐 22px（2026-11-05 真机量出） */
const TIP_MAIN_CHROME_W = 22;
/** 名称药丸规格单一来源（名称带 / 量带归属同款，2026-11-05 Eason：两处完全一致）：
 *  单行外框高 = 行高 16 + 上下内边距 3 + 描边 1 = 24。名称带两行药丸（2026-11-13
 *  Eason 名称带改版：行1 = 色点+[品牌词]+产品名、行2 = 配置 chip）在此基础上叠
 *  column 方向（见 ZoneNamePill 内 nm.cfgText 分支） */
const NAME_PILL_BOX: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '2px 5px', // 2026-11-19 收紧 3px→2px；2026-12-02 第六轮左右 8→5（Eason：药丸位置空间再压缩留给图表；chrome 宽 chartModel.ZONE_PILL_CHROME_W 同步 30→24）
  background: color.canvas,
  borderRadius: radius.pill,
};
const NAME_PILL_TEXT: CSSProperties = { fontSize: 11, lineHeight: '15px', color: color.body, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }; // 2026-11-19 收紧 16→15；2026-11-28 代际返修②：药丸盒 maxWidth 内文本截断（全名留 title/悬停卡）
/** 名称带药丸行1 文本（2026-11-28 Eason「小药丸要显示全名，不行就换行」）：不再省略号截断——
 *  名称超出带宽时在药丸内折行（空格处优先断；单个词整行放不下时任意位置断；CJK 逐字可断），
 *  折成几行由 chartModel.nameZoneNameLines 用同一套量宽预先算出、计入避让盒高。
 *  与 chartModel 的 ZONE_* 排版常量逐项对应（计划盒 = 渲染盒）。 */
const ZONE_NAME_TEXT: CSSProperties = {
  fontSize: 11,
  lineHeight: '15px',
  color: color.body,
  flex: '0 1 auto',
  minWidth: 0,
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
  wordBreak: 'break-word',
};
/** 名称带药丸行内各段对齐到行1 文字（折行后色点不落到多行中间）：
 *  15px 行高内居中 8px 色点 / 线型样条 → 上沿 3.5px */
const ZONE_NAME_LINE_H = 15;
const zoneFirstLineOffset = (h: number): number => (ZONE_NAME_LINE_H - h) / 2;
/** 名称带药丸里的内联品牌词（文字流第一个 token）：10px、不折、其后 4px 间距——
 *  单行时视觉与原独立 flex 段一致（基线对齐） */
/** 悬停卡产品名（C5 统一规则）：品牌显示名 + 标准型号名（model_name）+ 配置；查不到产品行回落系列名 */
function tipNameOf(s: Series): string {
  const meta = seriesPillMetaOf(s);
  return meta.brandWord ? [meta.brandWord, meta.name, meta.cfg].filter(Boolean).join(' ') : `${brandLabelOf(s.brand)} ${curveNameOf(s)}`;
}

/** 鼠标跟随浮卡拆行版本：型号主行 + 配置次行（保持紧凑不拖宽浮卡；兼容维护了传播名的型号） */
function tipRowPartsOf(s: Series): { title: string; cfg: string } {
  const meta = seriesPillMetaOf(s);
  const cfg = meta.cfg || '';
  if (meta.brandWord) return { title: [meta.brandWord, meta.name].filter(Boolean).join(' '), cfg };
  if (cfg) return { title: meta.name, cfg };
  return { title: tipNameOf(s), cfg: '' };
}

/** 列顶固定带里的产品名：型号 + 配置，不带品牌（Eason 2026-12-02：所有显示模式都不呈现品牌名；色点仍在） */
function tipBandNameOf(s: Series): string {
  const meta = seriesPillMetaOf(s);
  return [meta.name, meta.cfg].filter(Boolean).join(' ') || curveNameOf(s);
}

const ZONE_BRAND_WORD: CSSProperties = {
  display: 'inline-block',
  fontSize: 11, // C5：品牌显示名 mute，比型号小一档
  color: color.mute,
  whiteSpace: 'nowrap',
  marginRight: 4,
};
/** 「模拟」徽标（销毛迷你卡原样式；图层标注、成本药丸、成本脚行共用） */
const SIM_BADGE: CSSProperties = {
  padding: '0 4px',
  fontSize: 9,
  lineHeight: '12px',
  fontWeight: 700,
  borderRadius: radius.pill,
  color: color.attentionInk,
  background: color.warningSoft,
  flexShrink: 0,
};
/** 图层标题 head 版式（2026-11-07 稳定版三轮）：名词 12px/600 墨色 + 单位 12px mute——比 10px 刻度字、
 *  11px 名称药丸高一档，读作层标题，不再像刻度注释 */
const PANE_TITLE_TEXT: CSSProperties = { fontSize: 12, lineHeight: '16px', fontWeight: 600, color: color.ink };
const PANE_TITLE_UNIT: CSSProperties = { fontSize: 12, lineHeight: '16px', color: color.mute };
/** 刻度字以刻度位为中线上下各探 8px（top = y − 8、行高 16）；标题行与刻度字之间留 8px */
const TICK_HALF_H = 8;
const PANE_TITLE_GAP = 8;
/** head 版式价格标题顶 = 图顶刻度字顶（plotTop − 8）再上让 8px 留白 + 16px 标题行；
 *  调用方 gridTop 计入 PANE_HEAD_H 后恰好落在图顶行内 */
const paneTitleTopOf = (plotTop: number): number => Math.max(0, plotTop - TICK_HALF_H - PANE_TITLE_GAP - 16);
/** head 版式销量标题顶相对量带顶的下沉：价格最低刻度字下探 8px + 留白 8px */
const VOL_TITLE_DROP = TICK_HALF_H + PANE_TITLE_GAP;
/** head 版式销量归属药丸中线相对量带顶：标题行底（下沉 + 16）+ 6px + 半个药丸高（24 / 2） */
const VOL_OWNER_MID = VOL_TITLE_DROP + 16 + 6 + 12;

/** 浮层/参照线数值格式（第三十五轮）：千分位整数 */
const fmt_mm = (v: number): string => v.toLocaleString('en-US');

/** 量尺文字宽度估算：measureText 按 13px 字体量，这里按字号与字重换算 */
const measureAt = (text: string, size: number, weight: number): number =>
  measureText(text) * (size / 13) * (weight >= 600 ? 1.06 : 1);

/** 品牌色 hex → rgba（第196轮整改5 量层；与量价页 VolumeBars 同名实现同语义） */
function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
/** 悬停浮层时间标题：周=MM-DD / 月=YYYY-MM / 季=YYYYQn */
const fmt_hoverDate = (gran: Granularity, x: string): string => {
  if (!x) return '';
  if (gran === 'week') return x;
  if (gran === 'month') return `${x.slice(0, 4)}-${x.slice(4)}`;
  return x;
};

/** 大促档期事件卡（第三十六轮；第四十七轮精简：只留名称/起止/深度） */
function PromoEventCard({ band }: { band: PromoBand }) {
  return (
    <div style={{ width: 208 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: color.ink, display: 'flex', alignItems: 'center', gap: 6 }}>
        <i
          style={{
            display: 'inline-block',
            width: 8,
            height: 8,
            borderRadius: radius.pill,
            background: `rgba(235, 87, 87, ${band.depth === '深' ? 0.75 : band.depth === '中' ? 0.5 : 0.3})`,
            boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.08)',
          }}
        />
        {band.name}
      </div>
      <div className="tnum" style={{ marginTop: 6, fontSize: 12, color: color.body }}>
        起止 {band.dateText.replace('–', ' ~ ')}
      </div>
      <div style={{ marginTop: 4, fontSize: 12, color: color.body }}>
        促销深度
        <span style={{ fontWeight: 600, color: color.attentionInk, marginLeft: 6 }}>{band.depth?.trim() || '—'}</span>
      </div>
    </div>
  );
}

/** 大促标志点击 Popover：受控开关 + useTopEscClose 分层关闭 + 阻止按压冒泡进入画布拖选 */
function PromoMarkerPopover({ band, children }: { band: PromoBand; children: JSX.Element }) {
  const [open, setOpen] = useState(false);
  useTopEscClose(open, () => setOpen(false));
  return (
    <Popover
      trigger="click"
      placement="top"
      open={open}
      onOpenChange={setOpen}
      content={(
        <div data-testid="promo-event-card" onMouseDown={(e) => e.stopPropagation()}>
          <PromoEventCard band={band} />
        </div>
      )}
    >
      {children}
    </Popover>
  );
}
/** 高度过渡动画（第十一轮）：高度变化超过 2 格（步长换档/换产品/伸缩大幅调整）时，
 *  以缓动缩放过渡而不是瞬跳；≤2 格的小步（整格吸附、断裂条）即时生效保持跟手 */
const H_ANIM_THRESHOLD_PX = 2 * TICK_PX;
const H_ANIM_MS = 280;

/** 折后价/RRP 切换胶囊已迁 ChartToolbar（第五十四轮追补，随工具行整体抽离） */

/** 周环比 / 折扣率列宽：表头与最长读数取大（公式在 chartModel.tipRateColWidth——列顶带行数精算同源） */
function rateColWidth(label: string, values: string[]): number {
  return tipRateColWidth(label, values.reduce((max, text) => Math.max(max, text.length), 0));
}

/** 悬停浮窗折扣率胶囊（第五十二轮）：时点卡 DiscountBadge 同语言——0% 中性蓝、
 *  深折扣（≤−15%）与溢价转琥珀；仅折后价口径下且双价齐全才出 */
function MiniDiscountBadge({ discount, dim }: { discount: number; dim?: boolean }) {
  // 读数与预警色按取整后的整数判（2026-12-04 审计 B-14，与时点卡 DiscountBadge 同源）
  const { pct, label, warn, premium } = discountBadgeOf(discount);
  return (
    <span
      className="tnum"
      title={premium ? `较 RRP 高 ${pct}%（溢价）` : `较 RRP 低 ${pct}%`}
      style={{
        // 第六轮（Eason「周环比换一种更简单的方式呈现颜色，现在底色面积太大了」）：折扣率同一语言——
        // 纯文字色（需要留意 = 琥珀，其余正文色），不再有底色胶囊
        flexShrink: 0,
        fontSize: 'inherit',
        fontWeight: 600,
        color: warn ? color.attentionInk : color.body,
        opacity: dim ? 0.3 : undefined,
        whiteSpace: 'nowrap',
      }}
    >
      {label}
    </span>
  );
}

/** 系列名称小药丸：统一灰字不取品牌色，点击隐藏该产品，恢复统一走图例。
 *  悬停药丸 = 显示该系列的起点指引线（默认全部隐藏）。
 *  避让盒 = 渲染盒（药丸行高 + 配置行 + 生命周期行）。 */
/** 名称药丸的识别标记：缺省 = 品牌色点；系列带线型（2026-11-27 分列视图：同品牌
 *  多条线同色、靠虚线节律区分）时改为「同色线段样条」——药丸直接给出该线的线型，
 *  便于对线辨认（直接标签 + 线型双重辨认，不新增色板） */
function NameMark({ brand, lineDash, style }: { brand: string; lineDash?: number[]; style?: CSSProperties }) {
  if (!lineDash?.length) return <BrandDot brand={brand} style={style} />;
  return (
    <svg aria-hidden width={14} height={8} viewBox="0 0 14 8" style={{ flexShrink: 0, ...style }}>
      <path d="M0 4H14" fill="none" stroke={brandColorOf(brand)} strokeWidth={2} strokeDasharray={lineDash.join(' ')} />
    </svg>
  );
}

function ZoneNamePill(props: {
  nm: SeriesNameItem;
  series: Series;
  romramByKey: ReturnType<typeof useTreeData>['romramByKey'];
  brand: string;
  deltaPct: { pct: number } | null;
  dimmed: boolean;
  /** 名称带右边界像素（超过不溢出进绘图区） */
  maxZoneRight?: number;
  /** 按品牌分图时不显示品牌名（整列同品牌） */
  hideBrand?: boolean;
  onToggle: (seriesKey: string) => void;
  onHover: (seriesKey: string | null) => void;
}) {
  const { nm } = props;
  // 品牌展开字（悬停 / 键盘聚焦时显示「Huawei ·」；2026-11-07 采纳 A）
  const [brandOpen, setBrandOpen] = useState(false);
  const delta = props.deltaPct != null;
  const pct = props.deltaPct?.pct ?? 0;
  const pctLabel = props.deltaPct != null
    ? (pct < 0 ? '\u2212' : pct > 0 ? '+' : '\u00b1') + Math.abs(pct * 100).toFixed(1) + '%'
    : '';
  return (
    <div
      style={{
        position: 'absolute',
        left: Math.max(2, nm.x),
        top: nm.y, // 计划盒 = 渲染盒
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: 1,
        opacity: props.dimmed ? 0.2 : undefined,
        zIndex: 9,
      }}
    >
      <button
        type="button"
        title="点击隐藏该产品"
        onClick={(e) => {
          e.stopPropagation();
          flyToLegend({
            sourceEl: e.currentTarget,
            label: nm.text || props.series.label,
            dotColor: props.series.color || brandColorOf(props.brand),
          });
          props.onToggle(nm.seriesKey);
        }}
        onMouseEnter={() => { setBrandOpen(true); props.onHover(nm.seriesKey); }}
        onMouseLeave={() => { setBrandOpen(false); props.onHover(null); }}
        onFocus={() => { setBrandOpen(true); props.onHover(nm.seriesKey); }}
        onBlur={() => { setBrandOpen(false); props.onHover(null); }}
        style={{
          ...NAME_PILL_BOX,
          maxWidth: nm.maxW ?? 200,
          overflow: 'hidden',
          // 名称带药丸：色点顶对齐并钉在行1（见 zoneFirstLineOffset）——行1 折成多行时
          // 它不落到多行中间；锚定模式仍整体居中（单行，行为不变）
          ...(nm.zone ? { alignItems: 'flex-start' as const } : {}),
          border: `1px solid ${color.hairline}`,
          cursor: 'pointer',
        }}
      >
        {/* 2026-11-07 二轮（Eason 定稿）：品牌行显示在药丸上方（药丸外面），与药丸
            左侧对齐、加粗——不再并入药丸文字（上一版会撑宽药丸、名字伸到绘图区）。
            absolute + bottom:100% 挂在 wrapper 顶，不推挤药丸本体位置 */}
        {brandOpen && (
          <span
            className="lpl-brand-row"
            aria-hidden="true"
            style={{
              position: 'absolute',
              bottom: '100%',
              left: 0,
              paddingBottom: 2,
              fontSize: 11,
              fontWeight: 700,
              lineHeight: '14px',
              color: color.ink,
              whiteSpace: 'nowrap',
              textShadow: `-1px 0 ${color.canvas}, 1px 0 ${color.canvas}, 0 -1px ${color.canvas}, 0 1px ${color.canvas}`,
            }}
          >
            {brandLabelOf(props.brand)}
          </span>
        )}
        <>
          <NameMark
            brand={props.brand}
            lineDash={nm.lineDash}
            style={nm.zone ? { marginTop: zoneFirstLineOffset(8) } : undefined}
          />
          <span
            data-testid="name-pill-text"
            title={nm.text}
            style={
              nm.zone
                ? ZONE_NAME_TEXT
                : nm.maxW != null
                  ? {
                      display: '-webkit-box',
                      WebkitBoxOrient: 'vertical' as const,
                      WebkitLineClamp: 2,
                      overflow: 'hidden',
                      wordBreak: 'break-word',
                      whiteSpace: 'normal',
                      fontSize: 11,
                      lineHeight: '16px',
                      color: color.body,
                    }
                  : { fontSize: 11, lineHeight: '16px', color: color.body, whiteSpace: 'nowrap' }
            }
          >
            {/* 名称带：品牌词是文字流里的第一个 token（其后 4px 间距）——行1 放不下时在文字流里
                断行、续行从文字段左缘起算；此前品牌词是独立 flex 段固定占在行1，折行后把名称
                挤成 6 行窄条。行数由 chartModel.nameZoneNameLines 按同一模型预算。 */}
            {nm.zone && nm.brandWord != null && !props.hideBrand && (
              <span data-testid="name-pill-brand" style={ZONE_BRAND_WORD}>
                {nm.brandWord}
              </span>
            )}
            {nm.zone && nm.nameText != null ? nm.nameText : nm.cfgText ? (nm.nameText ?? nm.text) : nm.text}
          </span>
        </>
      </button>
      {/* 2026-12-10 Eason：移除名称药丸旁的区间 % 读数徽章，避免多产品时图左拥挤难读；区间读数统一在摘要表查看 */}
      {nm.cfgText && (() => {
        const zoneW = props.maxZoneRight != null ? Math.max(80, props.maxZoneRight - Math.max(2, nm.x)) : (nm.maxW ?? 220);
        return (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', rowGap: 2, columnGap: 6, maxWidth: zoneW }}>
            <Category1QuickSwitch series={props.series} nodes={props.romramByKey} />
          </div>
        );
      })()}
      {/* 2026-12-10 Eason：取消「生命周期 −X%」展示行 */}
    </div>
  );
}

/** 图内 / 页内开着的浮层（antd 弹层、下拉、日期面板；模态框另见 visibleModalOpen）：
 *  用于「一次 Esc 只关最上层」的判定（2026-12-04 审计 A-03） */
const OPEN_LAYER_SELECTOR = [
  '.ant-popover:not(.ant-popover-hidden)',
  '.ant-dropdown:not(.ant-dropdown-hidden)',
  '.ant-picker-dropdown:not(.ant-picker-dropdown-hidden)',
  '.ant-select-dropdown:not(.ant-select-dropdown-hidden)',
].join(', ');

/** 可见的模态框在场才算在场：antd Modal 关闭后节点仍留在文档里（只是 .ant-modal-wrap 被置 display: none）。
 *  2026-12-04 审计 D-18 同款：此前按「节点存在」判定，开关过口径说明等弹窗之后，Esc 就清不掉图内选区了。 */
function visibleModalOpen(): boolean {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-wrap'))) {
    if (getComputedStyle(el).display !== 'none') return true;
  }
  // 没有 wrap 的自定义结构：看根节点本身
  for (const root of Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-root'))) {
    if (!root.querySelector('.ant-modal-wrap') && getComputedStyle(root).display !== 'none') return true;
  }
  return false;
}


const DEFAULT_TIP_Z_INDEX = 240;

function effectivePointPriceOf(
  s: Series,
  idx: number,
  priceTypes: { discounted: boolean; rrp: boolean },
  carryOn: boolean,
): number | null {
  const pt = s.points[idx];
  if (!pt) return null;
  const v = primaryPriceOf(pt, priceTypes);
  if (v != null) return v;
  if (carryOn && priceTypes.discounted) {
    return carriedPriceAt(s.points, idx);
  }
  return null;
}

export default function Chart(props: ChartProps) {
  const { series, granularity, currency, priceTypes } = props;
  // 档位带阶梯随产业（tierBandsOf）——产业属全局筛选，从 FiltersContext 直取，
  // 调用方（含量价看板/下钻弹窗）无需逐层传 prop
  const { state: filterState } = useFilters();
  const { romramByKey } = useTreeData();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const chartDivRef = useRef<HTMLDivElement | null>(null); // ECharts 挂载层（背景带之下、DOM 覆盖层之下）
  const chartRef = useRef<echarts.ECharts | null>(null);
  const [width, setWidth] = useState(0);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  // 第一百一十四轮：悬停纵向位置（容器坐标，钳入绘图区）——横向虚线跟随；
  // 多面板布局经 onCrosshairYMove 上报、crosshairY 受控回灌全部面板
  const [hoverY, setHoverY] = useState<number | null>(null);
  const busCrosshairYRef = useRef<HTMLDivElement | null>(null);
  // 聚焦模式（第三十二轮）：多系列时名称退场，悬停折线（±HIT_PX）高亮单系列，
  // 其余系列/徽标/标签降透明；识别职责 = 右上图例 chips（第三十五轮起）
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const focusMode = series.length > FOCUS_MODE_THRESHOLD;
  const focusActive = focusKey != null;
  // 悬停的名称药丸（第八十二轮）：仅该系列的起点指引线可见（默认全部隐藏）
  const [hoverNameKey, setHoverNameKey] = useState<string | null>(null);
  // 量带悬停态（2026-11-05 复检五件套③⑤）：null = 未悬停；idx = 捕获层 x→桶下标；
  // idx=null = 悬停/聚焦在量带药丸上（只联动高亮，不出量值小卡）
  const [volHover, setVolHover] = useState<{ idx: number | null } | null>(null);
  const volumeOwnerPillRef = useRef<HTMLButtonElement | null>(null);
  // 量带归属候选菜单（2026-11-17 Eason：点击归属药丸弹出候选列表选择，取代盲循环切换）
  const [ownerMenuOpen, setOwnerMenuOpen] = useState(false);
  // portal 悬停卡滚动跟随（2026-11-18 审计）：卡坐标 = 渲染期现读的容器视口
  // rect，而页面滚动/横滚容器拖动不触发任何状态变化 → fixed 卡钉死旧视口位置
  // 飘移。悬停存续时监听 scroll（capture 捕获一切滚动容器）+ 容器 wheel，rAF
  // 合帧强制一次重渲染（rect 重读）。
  const [ , setScrollTick] = useState(0);
  const hoverLiveRef = useRef(false);
  useEffect(() => {
    if (!ownerMenuOpen) return undefined;
    const onDocPointerDown = (e: PointerEvent): void => {
      const path = (e.composedPath?.() ?? []) as Node[];
      if (path.some((n) => n instanceof Element && (n.closest('[data-testid="volume-owner-pill"]') != null || n.closest('[data-testid="volume-owner-menu"]') != null))) return;
      setOwnerMenuOpen(false);
    };
    const onDocKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      // 一次 Esc 只关最上层（2026-11-29 审计修复 P2-24）：菜单开着时拦截这次 Esc，不再
      // 冒泡到 window 上的区间量尺监听——那会把已提交的选区一并清掉
      e.preventDefault();
      e.stopPropagation();
      setOwnerMenuOpen(false);
    };
    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onDocKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onDocKeyDown, true);
    };
  }, [ownerMenuOpen]);
  // ---- 第118轮：图内拖选时间段（量价看板）----
  // 拖动数据在 ref 内逐帧变化（anchor/当前列/起点横距/是否已越过拖动阈值），
  // dragging + brushTick 仅驱动重渲；松手提交或清除（见 window 监听 effect）
  const [brushDragging, setBrushDragging] = useState(false);
  const [, setBrushTick] = useState(0);
  const [activeRulerKey, setActiveRulerKey] = useState<string | null>(null);
  const [summaryHover, setSummaryHover] = useState(false);
  const brushDragRef = useRef<{
    a: number;
    b: number;
    origLo: number;
    origHi: number;
    anchorIdx: number;
    kind: 'new' | 'resize-left' | 'resize-right' | 'pan';
    startX: number;
    moved: boolean;
  } | null>(null);
  const brushEnabled = props.onBrushChange != null && series.length > 0;
  useEffect(() => {
    if (!props.brush) {
      setActiveRulerKey(null);
      setSummaryHover(false);
    }
  }, [props.brush]);
  // 回调与已提交选区放 ref（2026-12-04 审计 A-29）：拖选 / Esc 的监听在建立的那一刻拿到的是当时的
  // 闭包，此后父级传入的新回调、新选区要能被读到
  const onBrushChangeRef = useRef(props.onBrushChange);
  onBrushChangeRef.current = props.onBrushChange;
  const committedBrushRef = useRef(props.brush);
  committedBrushRef.current = props.brush;
  const onExitFixModeRef = useRef(props.onExitFixMode);
  onExitFixModeRef.current = props.onExitFixMode;
  const fixModeRef = useRef(Boolean(props.fixMode));
  fixModeRef.current = Boolean(props.fixMode);
  const onDrillRef = useRef(props.onDrill);
  onDrillRef.current = props.onDrill;
  const drillTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (drillTimerRef.current != null) {
        window.clearTimeout(drillTimerRef.current);
        drillTimerRef.current = null;
      }
    },
    [],
  );
  // 窗口标识变化 = 可见列整体重采样（第七轮契约，本轮体检补真消费）：悬停列下标
  // 按旧列号记、窗口一换继续保留会指错列；聚焦态与图内拖选草稿一并复位，避免
  // 跨窗口残留。键未变（含首次挂载）不动作
  const prevWindowKeyRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (prevWindowKeyRef.current === props.windowKey) return;
    prevWindowKeyRef.current = props.windowKey;
    setHoverIdx(null);
    setFocusKey(null);
    setVolHover(null); // 量带悬停下标同样按旧列号记，换窗口即失义
    setHoverNameKey(null);
    // 拖选进行中换窗口：草稿一并作废，光标也要还原（此前停在 ew-resize，直到鼠标再次移动；审计 A-17）
    if (brushDragRef.current) {
      brushDragRef.current = null;
      if (wrapRef.current) wrapRef.current.style.cursor = 'default';
    }
    setBrushDragging(false);
  }, [props.windowKey]);
  // 第一百一十五轮：顶部品牌图例带悬停的产品（受控入站）——与图内药丸悬停同语义
  const legendHoverKey = props.legendHoverKey ?? null;
  // 纠错模式：Esc 退出（先让位于未关闭的内层弹出层与自管 Esc 栈）
  useEffect(() => {
    if (!props.fixMode) return undefined;
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return;
      const t = ev.target as HTMLElement | null;
      if (t != null && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (ev.defaultPrevented || hasOpenEscLayers() || antdEscLayerOpen() || document.querySelector(OPEN_LAYER_SELECTOR) != null) return;
      ev.preventDefault();
      onExitFixModeRef.current?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.fixMode]);
  // 第一百一十六轮 联动高亮集合：悬停名称药丸/图例药丸时 = 仅该系列自身
  //（不再联动其对标竞品/我司）；折线悬停聚焦时 = 单系列。非空时集合外的一切
  //（线/药丸/徽标）降透明。
  // 2026-11-05 复检五件套⑤：记忆化——量带悬停逐桶重渲时高亮键不变，若每次新建数组
  // 会击穿 buildOption 的 memo，换一桶就整图 setOption 重绘一次
  const litKeys: string[] | null = useMemo(() => {
    if (legendHoverKey != null) return [legendHoverKey];
    if (hoverNameKey != null) return [hoverNameKey];
    return focusKey != null ? [focusKey] : null;
  }, [legendHoverKey, hoverNameKey, focusKey]);
  // Y 刻度线（第九十一轮）：受控开关，缺省开 = 刻度值+短横线；关 = 仅价格档位
  const [innerShowYTicks, setInnerShowYTicks] = useState(true);
  const showYTicks = props.showYTicks ?? innerShowYTicks;
  const commitShowYTicks = props.onShowYTicks ?? setInnerShowYTicks;
  // 价格档位带（第一百九十三轮立；第196轮整改2，Eason：默认值翻转为关——
  // Y 轴默认只显示刻度，档位带经齿轮显示设置打开。受控调用方（index 层等）
  // 传 showTiers 仍以其为准）
  const [innerShowTiers, setInnerShowTiers] = useState(false);
  const showTiers = props.showTiers ?? innerShowTiers;
  const commitShowTiers = props.onShowTiers ?? setInnerShowTiers;
  // 左缘布局（第196轮整改2）：[档位色块 | 刻度文字][短横线][名称带][绘图区]。
  // 仅刻度场景轴列宽随 axisTickTexts 自适应（tickZoneWidthFor）；档位/刻度各自
  // 开关，关掉的部分不占宽，绘图区跟着左移，任何场景左侧不留空。
  const chrome = axisChrome(currency, showYTicks, showTiers, props.axisTickTexts);
  // 大促背景带（第三十四轮）：俄区促销日历档期着色 + 带内锚点；图下事件行由 index 层渲染
  const [innerPromoBands, setInnerPromoBands] = useState(true);
  const promoBandsOn = props.promoBandsOn ?? innerPromoBands;
  const commitPromoBandsOn = props.onPromoBandsOn ?? setInnerPromoBands;
  const promoBands = props.promoBands ?? [];
  const focusBand = props.focusBand ?? null; // 预警事件焦点带（第一百九十轮）；null = 不画
  // 中区圆框组的渲染条件已随工具行迁入 ChartToolbar（第五十四轮追补）
  // 折线形态（第三十八轮齿轮可选；第五十四轮追补③曾加 auto 档）——2026-11-28 Eason：
  // 自适应档退役（周=阶梯 / 月季=平滑不再按粒度切换），任何粒度缺省平滑
  const [innerLineShape, setInnerLineShape] = useState<LineShapeChoice>('smooth');
  const lineShape = props.lineShape ?? innerLineShape;
  const commitLineShape = props.onLineShape ?? setInnerLineShape;
  // 价格变化阈值（第四十六轮起受控于标题行开关+连贯滑杆；旧版齿轮 Select 的内部
  // 默认 5 与档位 0.05 单位不一致 = 实际恒关闭，一并修正）
  const changeThreshold = props.changeThreshold ?? null;

  // 图顶预留（第三十五轮定版）：₽/$+齿轮（左）与图例 chips（右）单行 36px；
  // 第四十二轮：大促档期图标移到时间轴与图表之间的窄条，图顶不再随大促行数增高
  // 列顶固定悬停带（58-A）：占位高 = 基础 44（描边 + 内边距 + 卡头 + 表头）+ 每行 18；绘图区整体下移，不盖线
  const tipBandTopOn = props.tipBand === 'top';
  const tipBandBottomOn = props.tipBand === 'bottom';
  const tipBandOn = tipBandTopOn || tipBandBottomOn;
  // 列顶带行数（2026-12-04 Eason「卡片高度要自适应」）：按本卡真实宽度精算产品名折行（数值列宽取
  // 整个查看窗口里最宽的读数——列不随悬停周抖动，折行也就稳定）；卡宽没量到（首帧 / 无布局环境）时
  // 用外部传入的 tipBandRows 兜底。带价差列时（分列视图不传）沿用外部行数
  const bandPlan = useMemo(
    () =>
      tipBandOn && props.tipDiffBaseKey == null && width > 0
        ? tipBandPlanOf(series, width, { currency, tipMode: props.tipMode ?? 'wow', priceTypes })
        : null,
    [tipBandOn, props.tipDiffBaseKey, width, series, currency, props.tipMode, priceTypes],
  );
  const tipBandRows = Math.max(1, bandPlan?.rows ?? props.tipBandRows ?? series.length);
  const slotRows = bandPlan ? Math.max(tipBandRows, props.tipBandRows ?? 0) : tipBandRows;
  const tipTopBandH = tipBandTopOn ? tipTopBandHeightOf(slotRows) : 0;
  const tipCardH = tipBandTopOn ? tipTopBandHeightOf(tipBandRows) : 0;
  // 行数回报分列布局：共享 Y 轴列的刻度仅在顶部带位时按同一行数下移
  const onTipBandRows = props.onTipBandRows;
  useLayoutEffect(() => {
    if (tipBandTopOn && onTipBandRows) onTipBandRows(tipBandRows);
  }, [tipBandTopOn, tipBandRows, onTipBandRows]);
  const gridTop = (props.gridTop ?? 36) + tipTopBandH;
  /* 第三十五轮：点击锁定列（lockedIdx）整体删除——悬停即更新摘要条，无常驻锁定态 */

  // 每格高度伸缩（第十轮）：主图受控于上层 index（同一份 sliderScale 状态），迷你图用内部状态；
  // 齿轮弹层里的滑杆松手才提交，两种模式下都可用
  const [innerSliderScale, setInnerSliderScale] = useState(1);
  const sliderScale = props.sliderScale ?? innerSliderScale;
  const commitSliderScale = props.onSliderScale ?? setInnerSliderScale;

  // 「缺周沿用」（2026-11-28 Eason）：只作用于周粒度折后价线
  const carryAvailableInChart = (props.granularity == null || props.granularity === 'week') && priceTypes.discounted;
  const carryEffective = props.carrySingleGap === true && carryAvailableInChart;

  // ---- Y 轴：自适应分段刻度（外部 yScale 优先——主图用它承接刷选冻结与伸缩倍率；
  //      内部自算必须吃 sliderScale，第十轮修复：此前硬编码 ×1 导致滑杆提交后图表纹丝不动）。
  //      selfPrevRef 传 prev 做步长滞回（第十一轮），迷你图同样获得稳定刻度 ----
  const selfPrevRef = useRef<YScale | null>(null);
  const selfScale: YScale = useMemo(
    () =>
      computeYAxis({
        series,
        priceTypes,
        sliderScale,
        allowBreak: false,
        perUsd: perUsdOf(currency), // 档位锚定 USD（第二十三轮）：迷你图换币种不拉伸
        prev: selfPrevRef.current,
        carrySingleGap: carryEffective,
      }),
    [series, priceTypes, sliderScale, currency, carryEffective],
  );
  // 滞回基线在渲染提交后写入——useMemo 工厂里写 ref 会被并发丢弃的渲染/StrictMode
  // 双跑污染，被丢弃的中间刻度会成为下次滞回基线
  useEffect(() => {
    selfPrevRef.current = selfScale;
  }, [selfScale]);
  const scale = props.yScale ?? selfScale;

  // ---- 高度过渡动画：animH = 当前视觉高度，缓动逼近目标 scale.plotHeight。
  //      动画期间按比例 k 缩放整段纵向几何（段 pTop/pH、断裂条中心、plotHeight）——
  //      yPxOf/yNormOf 只依赖这些字段，canvas 伪值与 DOM 覆盖层天然同源跟随 ----
  const animHRef = useRef(scale.plotHeight);
  const [animH, setAnimH] = useState(scale.plotHeight);
  const animRafRef = useRef<number | null>(null);
  useEffect(() => {
    const to = scale.plotHeight;
    const from = animHRef.current;
    if (from === to) return;
    // 第一百八十五轮（外部 UX 审计）：系统开启「减少动态效果」时跳过 280ms 缓动，
    // 直接落终值（与 CSS 侧 prefers-reduced-motion 全局降级同语义）；
    // axisChrome === false（外部共享轴列直接按 scale.plotHeight 对齐）同样跳过异步缓动，避免轴刻度与折线 280ms 错位
    if (prefersReducedMotion() || props.axisChrome === false) {
      if (animRafRef.current != null) cancelAnimationFrame(animRafRef.current);
      animRafRef.current = null;
      animHRef.current = to;
      setAnimH(to);
      return;
    }
    if (Math.abs(to - from) <= H_ANIM_THRESHOLD_PX) {
      if (animRafRef.current != null) cancelAnimationFrame(animRafRef.current);
      animRafRef.current = null;
      animHRef.current = to;
      setAnimH(to);
      return;
    }
    const t0 = performance.now();
    const step = (now: number): void => {
      const p = Math.min(1, (now - t0) / H_ANIM_MS);
      const cur = from + (to - from) * (1 - Math.pow(1 - p, 3)); // easeOutCubic
      animHRef.current = cur;
      setAnimH(cur);
      animRafRef.current = p < 1 ? requestAnimationFrame(step) : null;
    };
    animRafRef.current = requestAnimationFrame(step);
    return () => {
      if (animRafRef.current != null) cancelAnimationFrame(animRafRef.current);
    };
  }, [scale.plotHeight, props.axisChrome]);
  const effectiveAnimH = props.axisChrome === false ? scale.plotHeight : animH;
  const k = scale.plotHeight > 0 ? effectiveAnimH / scale.plotHeight : 1;
  const displayScale: YScale = useMemo(() => scaleToDisplay(scale, k), [scale, k]);
  // 容器高由 Y 模型派生：格数×TICK_PX + 断裂条 + 图顶卡片区 + 底边距（跨度大 → 自动变高）；
  // 用 animH（动画中）而非目标高度，大变化时整体缓动伸缩。
  // 第一百一十四轮：tipBox 模式在底边距下再垫一条居中明细预留框（canvas 不进入）
  const tipBoxOn = props.tipBox === true;
  // ---- 第196轮整改5（量层）：量带在价格绘图区下方（plotBottom 起向下 volBandH），
  //      index 层压缩价格区后把「压缩前总高 × 30%」作为 volumeHeight 传入；缺省兜底
  //      = 当前图高 30%。量带开启时 canvas 高度同步加高（时间标签画到量带之下），
  //      右缘让出量轴列（VOL_AXIS_RIGHT_W），价格区与量带之间无分界线 ----
  const volOn = props.volumeOn === true;
  const volumeGradId = useId(); // 量层面积渐变 id（多面板实例防冲突）
  const priceClipId = useId();
  const costClipId = useId();
  const carriedClipId = useId(); // 沿用周空心点裁剪 id（与平滑线层各自独立，阶梯模式也渲染）
  // volumeInline：量柱并入绘图区——独立量带高度归零，柱高映射改为绘图区底部 30%
  const volBandH = volOn && props.volumeInline !== true
    ? Math.max(40, Math.round(props.volumeHeight ?? (gridTop + scale.plotHeight + GRID.bottom) * 0.3))
    : 0;
  const volInlineH = volOn && props.volumeInline === true
    // 页面（量价页）按「压缩前总高 × 30%」推导 volumeHeight 并已据此压缩价格区——
    // inline 分支必须用同一规划值；此前按压缩后 plotHeight×30% 再取，实际量带只有
    // 页面规划的 ~2/3。未传 volumeHeight 的调用方回落 plotHeight×30%
    ? Math.max(40, Math.round(props.volumeHeight ?? scale.plotHeight * 0.3))
    : 0;
  const gridRight = props.gridRight ?? (volOn ? VOL_AXIS_RIGHT_W : GRID.right);
  const chartH = gridTop + Math.round(effectiveAnimH) + GRID.bottom + volBandH;
  const totalH = chartH + (tipBoxOn ? TIP_BOX_H : 0);

  // ---- 容器宽度（ResizeObserver）+ 视口 rect 缓存（2026-11-18 审计 #挂账-性能：
  //  portal 悬停卡渲染期同步读 getBoundingClientRect 每次 mousemove 强制 reflow
  //  → rect 缓存到 ref，由 ResizeObserver / scroll bump 事件驱动更新，渲染只读缓存）----
  const rectCacheRef = useRef<DOMRect | null>(null);
  const updateRectCache = useCallback((): void => {
    rectCacheRef.current = wrapRef.current?.getBoundingClientRect() ?? null;
  }, []);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          for (const en of entries) setWidth(en.contentRect.width);
          updateRectCache();
        })
      : null;
    ro?.observe(el);
    setWidth(el.clientWidth);
    updateRectCache();
    // portal 悬停卡滚动跟随（2026-11-18 审计）：卡坐标 = rect 缓存，而页面滚动/
    // 横滚容器拖动不触发任何状态变化 → fixed 卡钉死旧视口位置飘移。悬停存续时
    // 监听 scroll（capture 捕获一切滚动容器），rAF 合帧更新 rect 缓存 + 强制一次
    // 重渲染（卡坐标随缓存重算）；未悬停零开销。
    // 滚屏刷新 rectCacheRef：未悬停时横滑 / 纵滚同样同步容器坐标，避免先滑后移入坐标错位
    let raf = 0;
    const bump = (): void => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        updateRectCache(); // 缓存随滚动更新（渲染读缓存，不再同步 reflow）
        if (hoverLiveRef.current) setScrollTick((t) => t + 1);
      });
    };
    window.addEventListener('scroll', bump, true); // capture：页面级+横滚容器全捕获
    return () => {
      ro?.disconnect();
      window.removeEventListener('scroll', bump, true);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [updateRectCache]);

  // ---- ECharts 实例 ----
  // 2026-12-03：改 layout effect——须排在下方同步 option 的 layout effect 之前（同一次提交内先有实例）
  useLayoutEffect(() => {
    const el = chartDivRef.current;
    if (!el) return;
    const chart = echarts.init(el, null, { renderer: 'canvas' });
    chartRef.current = chart;
    // 2026-12-04（Windows 自托管字体）：WebFont（Inter Variable / HarmonyOS Sans SC）加载完成后
    // Canvas 不会自动重绘；监听 fonts.ready / loadingdone 触发一次幂等重绘，避免首帧停在微软雅黑。
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    const onFonts = (): void => {
      if (chartRef.current === chart && appliedRef.current.option) {
        chart.setOption(appliedRef.current.option, { notMerge: true });
      }
    };
    fonts?.ready?.then(onFonts, () => {});
    fonts?.addEventListener?.('loadingdone', onFonts);
    return () => {
      fonts?.removeEventListener?.('loadingdone', onFonts);
      chart.dispose();
      chartRef.current = null;
      // 实例没了，「已应用 option」的记录一并清掉（2026-12-04 审计 A-30）：开发态 StrictMode 模拟
      // 卸载再挂载后是新实例，旧记录会让下面的同步效果以为已应用而直接返回——画布空白
      appliedRef.current = { option: null, geom: null };
    };
  }, []);

  // canvas 跟随容器宽度（第五十四轮：分离显示面板为半宽挂载/容器宽度变化时重设画布，
  // 否则 canvas 保持 init 时刻宽度溢出面板；主图尺寸稳定时 resize 为幂等空操作）
  useEffect(() => {
    chartRef.current?.resize();
  }, [width]);

  // ---- 几何（纯公式复现 grid，保证 DOM 层与 canvas 一致） ----
  // 名称带让位（2026-11-29 审计待核 10）：分图 / 分列面板宽度有限，名称带按「全部面板最长
  // 名」取宽直接当左缘，面板窄时放不下 → 此前整面板落「绘图区空间不足」空态。现只在放不下
  // 时按步长收窄本面板的名称带（fitNameZoneGeom，长名在药丸里折行）；正常路径逐位不变
  const fittedGeom = useMemo(
    () =>
      fitNameZoneGeom({
        width,
        totalH: chartH,
        gridTop,
        series,
        scale: displayScale,
        currency,
        gridLeft: props.gridLeft,
        gridRight,
        nameZoneWidth: props.nameZoneWidth,
      }),
    [width, chartH, gridTop, series, displayScale, currency, props.gridLeft, gridRight, props.nameZoneWidth],
  );
  const geom: Geom | null = fittedGeom.geom;
  // ---- 小图 / 窄图（第六轮 E9）：小图 = 只标最新时点价格（浮卡照常）；窄图 = 分辨率极端，
  //      浮卡不渲染（悬停改出窄提示）。width=0（jsdom/首帧）不算，保持既有测试几何 ----
  const narrowMode = width > 0 && (width < NARROW_CONTAINER_W || (geom != null && geom.plotWidth < NARROW_PLOT_W));
  const smallChart = width > 0 && geom != null && geom.plotWidth < SMALL_PLOT_W;

  // ---- 第一百一十五轮（评审）：量价明细框条位置 = 「时间 X 轴标签底」与「容器
  //      下边界」之间垂直居中（此前贴底偏下）；geom 未就绪时空态兜底贴 chartH ----
  // 第一百一十五轮（评审）：量价明细框条位置 = 「时间 X 轴标签底」与「容器
  //      下边界」之间垂直居中（此前贴底偏下）；geom 未就绪时空态兜底贴 chartH。
  //      第196轮整改5：量带开启时整体下移到量带之下（时间标签同步下移，不重叠）
  const tipBandTop = geom ? geom.plotTop + geom.plotHeight + volBandH + (props.showXLabels ? 22 : 6) : chartH;
  const tipBandH = Math.max(60, totalH - tipBandTop);

  // ---- 绘图区横向几何原语上报（第十五轮为图下热力带对齐引入；第五十六轮热力带
  //      收进二级抽屉后主流程不再消费，保留通用上报能力）；只按三个原语组成的
  //      key 触发，高度过渡帧（displayScale 变）不重发 ----
  const stripKey = geom ? `${geom.plotLeft}|${geom.plotWidth}|${geom.n}` : '';
  useLayoutEffect(() => {
    props.onGeom?.(geom ? { plotLeft: geom.plotLeft, plotWidth: geom.plotWidth, n: geom.n } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stripKey]);

  // ---- 区间量尺（2026-11-06）：拖动中的选区优先，其次已提交的选区 ----
  const rulerOn = props.rangeMode != null && brushEnabled;
  const dragNow = brushDragRef.current;
  const liveRange: [number, number] | null = !rulerOn
    ? null
    : dragNow && dragNow.moved
      ? [Math.min(dragNow.a, dragNow.b), Math.max(dragNow.a, dragNow.b)]
      : (props.brush ?? null);
  const rangeLo = liveRange ? liveRange[0] : -1;
  const rangeHi = liveRange ? liveRange[1] : -1;
  const rangeActive = liveRange != null && geom != null && rangeLo >= 0 && rangeHi >= rangeLo && rangeHi < geom.n;

  // 区间量尺：Esc 清除已提交的选区
  const brushSet = props.brush != null;
  useEffect(() => {
    if (!rulerOn || !brushSet) return;
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return;
      // 输入控件内的 Esc = 取消本次编辑（Y 轴上下限/销量上限输入框等），不清图内选区
      const t = ev.target as HTMLElement | null;
      if (t != null && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      // 一次 Esc 只关最上层（2026-12-04 审计 A-03，同量带归属菜单的既定口径）：图内还有弹层开着
      //（档期 / 权益详情、配置切换菜单、最晚时间面板）或图内菜单自己已处理了这次 Esc 时，选区不动。
      // 此前弹层关了、选区也被连带清掉
      // 纠错模式开启时 Esc 先剥离纠错模式（不受监听注册先后顺序影响），并 preventDefault 保证单次 Esc 最多清除一个面板的选区
      if (fixModeRef.current) return;
      if (ev.defaultPrevented || hasOpenEscLayers() || visibleModalOpen() || document.querySelector(OPEN_LAYER_SELECTOR) != null) return;
      ev.preventDefault();
      onBrushChangeRef.current?.(null, true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rulerOn, brushSet]);

  // ---- 第118轮：拖选时间段的 window 级监听（拖出图面仍跟手；松手处提交/清除）----
  const suppressClickRef = useRef(false);
  const lastClearedSingleRef = useRef<{ idx: number; ts: number } | null>(null);
  const geomRef = useRef<Geom | null>(null);
  geomRef.current = geom;
  useEffect(() => {
    if (!brushDragging) return;
    const idxAt = (clientX: number): number | null => {
      const el = wrapRef.current;
      const g = geomRef.current;
      if (!el || !g || g.n === 0) return null;
      const mx = clientX - el.getBoundingClientRect().left;
      return Math.min(g.n - 1, Math.max(0, Math.floor(((mx - g.plotLeft) / g.plotWidth) * g.n)));
    };
    const onMove = (ev: MouseEvent): void => {
      const st = brushDragRef.current;
      const g = geomRef.current;
      if (!st || !g || g.n === 0) return;
      if (Math.abs(ev.clientX - st.startX) > 4) st.moved = true;
      let nextA = st.a;
      let nextB = st.b;
      if (st.kind === 'pan') {
        const colW = g.plotWidth / g.n;
        const deltaCols = colW > 0 ? Math.round((ev.clientX - st.startX) / colW) : 0;
        const span = st.origHi - st.origLo;
        const clampedLo = Math.min(Math.max(0, st.origLo + deltaCols), Math.max(0, g.n - 1 - span));
        nextA = clampedLo;
        nextB = clampedLo + span;
      } else {
        const idx = idxAt(ev.clientX);
        if (idx != null) {
          if (st.kind === 'new') {
            nextB = idx;
          } else if (st.kind === 'resize-left') {
            nextA = idx;
            nextB = st.origHi;
          } else {
            nextA = st.origLo;
            nextB = idx;
          }
        }
      }
      if (nextA !== st.a || nextB !== st.b) {
        st.a = nextA;
        st.b = nextB;
        setBrushTick((t) => t + 1);
      }
      if (wrapRef.current) wrapRef.current.style.cursor = st.kind === 'pan' ? 'grabbing' : 'ew-resize';
    };
    const onUp = (): void => {
      const st = brushDragRef.current;
      brushDragRef.current = null;
      setBrushDragging(false);
      if (wrapRef.current) wrapRef.current.style.cursor = 'default';
      if (!st) return;
      // 拖完 / 点掉选区后紧跟的 click 不再当作下钻（月/季点击 = 下钻）
      if (st.moved || (st.kind === 'new' && committedBrushRef.current)) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
      if (!st.moved) {
        // 点击（未越过拖动阈值）：新建路径下已有高亮 = 清除；点拖柄/胶囊不动
        if (st.kind === 'new' && committedBrushRef.current) {
          const cur = committedBrushRef.current;
          if (cur[0] === cur[1]) {
            lastClearedSingleRef.current = { idx: cur[0], ts: Date.now() };
          }
          onBrushChangeRef.current?.(null, true);
        }
        return;
      }
      onBrushChangeRef.current?.([Math.min(st.a, st.b), Math.max(st.a, st.b)], true);
    };
    // 窗口失焦（切窗口 / 弹出系统对话框）时松手事件会丢：按松手收尾，拖选不再一直跟着鼠标走
    // （2026-12-04 审计 A-17）
    const onBlur = (): void => onUp();
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onBlur);
      if (wrapRef.current) wrapRef.current.style.cursor = 'default';
    };
  }, [brushDragging]);

  // ---- 端点标记（S=真实起点 / E=连续 3 区间无值才确认的截止 / in·out=窗口续接点），
  //      语义详见 chartModel.buildEndpointMarks；canvas 不画默认符号，DOM 徽标接管 ----
  const endpointMarks = useMemo(() => buildEndpointMarks(series, priceTypes), [series, priceTypes]);

  // ---- 生命周期调价幅度（2026-12-10 Eason：取消图面「生命周期 −X%」展示）----
  const lifecycleDeltas = useMemo(() => new Map<string, LifecycleDelta | null>(), []);

  // ---- 标签避让计划（价格标签 dy + 系列名位置 + 可见集）----
  // 规则详见 chartModel.buildLabelPlan（P0 必放首末 + S/E 端点（第二十轮），超聚焦阈值
  // 时最大/最小降 P1（第三十二轮）；P1 = 变价点（周）/显示值变化点（月/季）冲突即隐；
  // lifecycleRow：季粒度生命周期第二行计入名称避让盒（第三十二轮，名称互压根因修复））
  // 系列名跳转载体（第五十七轮建；第五十九轮改直显目的地）：每系列最后一个
  // 有值且带 url 的点（退市后停在清库末点，语义仍是「该产品现页」）
  const nameAll = props.nameSeries ?? series;
  const seriesByKey = useMemo(() => new Map(nameAll.map((s) => [s.key, s])), [nameAll]);
  // 小图（含窄图，第六轮 E9）1–2 款时「只标最新时点」；
  // 2026-12-11 Eason 拍板：有底部最新周摘要卡且可见有价产品 ≥3 款时，不强压最新周堆在右缘，改为只标极值（最新看底卡）；
  // 用户显式在 ⚙ 设置选择「曲线标价 = 全点」（detail）时，桌面端始终尊重全点，不被 smallChart 反转。
  const pricedVisibleSeriesCount = useMemo(() => {
    let n = 0;
    for (const s of series) {
      if (props.hiddenKeys?.has(s.key)) continue;
      if (s.points.some((_, i) => effectivePointPriceOf(s, i, priceTypes, carryEffective) != null)) n += 1;
    }
    return n;
  }, [series, props.hiddenKeys, priceTypes, carryEffective]);
  const singlePinnedIdxPre =
    rangeActive && rangeLo === rangeHi && brushDragRef.current?.moved !== true ? rangeLo : null;
  const multiRangeInBandPre = Boolean(
    tipBandOn && rangeActive && rangeHi > rangeLo && brushDragRef.current?.moved !== true,
  );
  const lastBucketIdx = Math.max(0, (series[0]?.points.length ?? 1) - 1);
  const bottomCardShowingLatest =
    tipBandBottomOn &&
    !multiRangeInBandPre &&
    (singlePinnedIdxPre == null || singlePinnedIdxPre === lastBucketIdx);
  const explicitDetail = props.labelMode === 'detail' && !narrowMode && width >= 300 && (geom == null || geom.plotWidth >= 190);
  const denseWithBottomCard = !explicitDetail && bottomCardShowingLatest && pricedVisibleSeriesCount >= 3;
  const latestOnly = !explicitDetail && (smallChart || narrowMode) && !denseWithBottomCard;
  const labelMode = explicitDetail ? 'detail' : (smallChart || narrowMode) ? 'compact' : (props.labelMode ?? 'detail');
  const markExtremesEff = latestOnly ? false : props.markExtremes;
  const hideLatestOnDense = labelMode === 'compact' && denseWithBottomCard && markExtremesEff !== false;
  // 第196轮整改3（2026-11-05 复检定版）：名称带在「Y 轴刻度标签右侧、绘图区左缘」
  // 之间（带右缘贴绘图区），药丸与价格线位置对齐、重叠最小位移避让——见
  // buildLabelPlan nameZone。依赖收原始值（nameZoneWProp），避免每渲染新建对象
  // 击穿 labelPlan memo
  // 名称带实际带宽 = 页面给的带宽，放不下时为让位后的收窄值（见 fittedGeom）
  const nameZoneWProp = fittedGeom.nameZoneWidth;

  // 名称带两行药丸元信息（2026-11-13 Eason 名称带改版）：品牌显示名（C5 恒显）+
  // 配置拆行。series ∪ nameAll 统一查表，名称带只渲染可见项，缺行回落单行
  const pillMetaByKey = useMemo(() => {
    const m = new Map<string, NameZonePillSpec>();
    // 按品牌 / 系列分图不显示品牌名（Eason 2026-12-02：侧边小药丸瘦身）：这里把品牌词从计划里去掉，
    // 折行行数才按「只算型号名」的带宽算——与页面算带宽时同一口径（ColumnsView 同样去掉品牌词）
    const specOf = (s: Series): NameZonePillSpec => {
      const meta = seriesPillMetaOf(s);
      return props.hidePillBrand && meta.brandWord ? { ...meta, brandWord: null } : meta;
    };
    for (const s of nameAll) m.set(s.key, specOf(s));
    for (const s of series) m.set(s.key, specOf(s));
    return m;
  }, [series, nameAll, props.hidePillBrand]);

  const labelPlan = useMemo(
    () =>
      buildLabelPlan({
        geom,
        series,
        granularity,
        priceTypes,
        endpointMarks,
        lifecycleRow: (key) => lifecycleDeltas.get(key) != null,
        hiddenKeys: props.hiddenKeys,
        hideNames: props.hideNamePills === true, // 第一百一十三轮：量价面板禁画名称药丸
        labelMode, // 第一百一十四轮：精简 = 仅最高/最低/最新三价；小图模式强制精简（第六轮 E9）
        markExtremes: markExtremesEff,
        hideLatestOnDense,
        // 两行药丸（2026-11-13 名称带改版）：zone 项带品牌词/配置拆行与 chip 行高
        pillSpecOf: (s) => pillMetaByKey.get(s.key) ?? { name: curveNameOf(s), brandWord: null, cfg: '' },
        // 第196轮整改3：名称带（传入才启用）
        nameZone: nameZoneWProp != null ? { width: nameZoneWProp } : undefined,
      }),
    [geom, series, granularity, priceTypes, endpointMarks, lifecycleDeltas, props.hiddenKeys, nameAll, props.hideNamePills, labelMode, markExtremesEff, hideLatestOnDense, latestOnly, narrowMode, nameZoneWProp, pillMetaByKey, props.hidePillBrand],
  );

  // ---- 成本细线几何（2026-11-10 Eason：成本从面积改细线；同日审计修：去平滑）：
  // 缺成本的桶断开成段，不插值。2026-11-10 审计修：不再复用面积上缘的 Fritsch–Carlson
  // 平滑曲线——月度模拟成本被平滑会画出「下滑回升」的曲线叙事，也与价格阶梯线混淆；
  // 改逐点直线段（每段 L 连接，open path 不闭合），断周分段 run 与样式（0.45 透明、
  // 1.25px）全不变，渲染处 path 只换 d 值来源。
  const costColor = props.volumeColor ?? series[0]?.color ?? color.mute;
  const costLine = useMemo(() => {
    if (!props.costs || !geom) return null;
    const colW = geom.plotWidth / geom.n;
    let d = '';
    let run: Array<{ x: number; y: number }> = [];
    const flush = (): void => {
      if (run.length >= 2) {
        d += `M ${run[0].x.toFixed(1)} ${run[0].y.toFixed(1)} ${run.slice(1).map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')} `;
      }
      run = [];
    };
    props.costs.forEach((v, i) => {
      if (v == null || !Number.isFinite(v) || i >= geom.n) {
        flush();
        return;
      }
      run.push({ x: geom.plotLeft + colW * (i + 0.5), y: yPxOf(geom, v) });
    });
    flush();
    return d || null;
  }, [props.costs, geom]);

  // 选区态数值标签策略：
  // 1) 单周双击固定（singlePinnedIdxPre != null）不出量尺，完整保留曲线标价（含最新周标价）；
  // 2) 多周区间框选且底部卡片已切为区间摘要（tipBandBottomOn）时，保留各系列最新有价点标价，避免最新周价格无处可读；
  // 3) 其余无底卡的多周量尺态撤下全局价格标签，名称药丸保留。
  const labelPlanView = useMemo(() => {
    if (!rangeActive || singlePinnedIdxPre != null) return labelPlan;
    if (tipBandBottomOn && rangeHi > rangeLo) {
      const keepDy: Record<string, Record<number, number>> = {};
      const keepPos: Record<string, Record<number, 'top' | 'bottom'>> = {};
      for (const s of series) {
        let lastValI = -1;
        for (let i = s.points.length - 1; i >= 0; i--) {
          if (primaryPriceOf(s.points[i], priceTypes) != null) {
            lastValI = i;
            break;
          }
        }
        if (lastValI >= 0 && labelPlan.dy[s.key]?.[lastValI] !== undefined) {
          keepDy[s.key] = { [lastValI]: labelPlan.dy[s.key][lastValI] };
          if (labelPlan.pos?.[s.key]?.[lastValI] !== undefined) {
            keepPos[s.key] = { [lastValI]: labelPlan.pos[s.key][lastValI] };
          }
        }
      }
      return { ...labelPlan, dy: keepDy, pos: keepPos };
    }
    return { ...labelPlan, dy: {}, pos: {} };
  }, [labelPlan, rangeActive, singlePinnedIdxPre, tipBandBottomOn, rangeLo, rangeHi, series, priceTypes]);

  // 「缺周沿用」（2026-11-28 Eason）：各系列可沿用周的集合（含窗口切片前捕获的首尾单周缺口沿用）。
  // 只作用于折后价线——RRP 参照线不沿用，与缺采桥同口径；空 Map = 选项关或当前不显示折后价
  const carriedBySeries = useMemo(() => {
    const out = new Map<string, Set<number>>();
    if (!carryEffective) return out;
    for (const s of series) out.set(s.key, new Set(carriedWeekIdxsInWindow(s.points)));
    return out;
  }, [series, carryEffective]);

  const smoothPriceLines = useMemo(() => {
    if (!geom || lineShape !== 'smooth' || !priceTypes.discounted) return [];
    return series.map((s) => {
      const carrySet = carriedBySeries.get(s.key);
      const lastIdx = s.points.length - 1;
      return {
        key: s.key,
        color: s.color,
        lineDash: s.lineDash,
        dim: litKeys != null && !litKeys.includes(s.key),
        segments: buildSmoothPriceSegments(
          s.points.map((pt, i) => {
            if (pt.price != null) {
              return { x: xPxOf(geom, i), y: yPxOf(geom, pt.price), missing: pt.missing };
            }
            if ((i === 0 || i === lastIdx) && carrySet?.has(i)) {
              const held = carriedPriceAt(s.points, i);
              if (held != null) {
                return { x: xPxOf(geom, i), y: yPxOf(geom, held), missing: false };
              }
            }
            return { x: xPxOf(geom, i), y: null, missing: pt.missing };
          }),
          { carry: carrySet },
        ),
      };
    }).filter((line) => line.segments.length > 0);
  }, [geom, series, lineShape, priceTypes.discounted, litKeys, carriedBySeries]);

  // 沿用周空心点（阶梯 / 平滑两种线形共用）：白芯 + 系列色描边——空心 = 沿用值而非实采，
  // 与悬停列的实心圆点区分。坐标取沿用上一周真实价的落点（含窗口边缘单周沿用）
  const carriedMarks = useMemo(() => {
    if (!geom || carriedBySeries.size === 0) return [];
    const out: { key: string; color: string; x: number; y: number; dim: boolean }[] = [];
    for (const s of series) {
      const idxs = carriedBySeries.get(s.key);
      if (!idxs) continue;
      const dim = litKeys != null && !litKeys.includes(s.key);
      for (const i of idxs) {
        const v = carriedPriceAt(s.points, i) ?? s.points[i - 1]?.price ?? null;
        if (v == null || i >= geom.n || !isValueInScale(geom.scale, v)) continue;
        out.push({ key: `${s.key}|${i}`, color: s.color, x: xPxOf(geom, i), y: yPxOf(geom, v), dim });
      }
    }
    return out;
  }, [geom, series, carriedBySeries, litKeys]);

  // ---- ECharts option（值轴隐藏，数据喂归一化伪值；纯构建见 chartModel.buildOption）----
  // focusKey（第三十二轮聚焦模式）：非聚焦系列降透明 0.15、数值标签隐藏
  const option = useMemo(
    () =>
      buildOption({
        geom,
        series,
        priceTypes,
        granularity,
        labelPlan: labelPlanView,
        gridTop,
        endpointMarks,
        focusKey,
        focusKeys: litKeys ?? undefined,
        lineShape,
        solidMissingBridge: props.solidMissingBridge,
        carrySingleGap: carryEffective,
        xLabels: props.showXLabels === true, // 第110轮：分离面板自带时间轴标签
        labelMode,
        gridRight,
        bottomExtra: volBandH, // 第196轮整改5：量带高度 → x 轴线隐藏、时间标签下移
        xTickStep: props.xTickStep,
      }),
    [geom, series, priceTypes, granularity, labelPlanView, gridTop, endpointMarks, focusKey, litKeys, lineShape, props.showXLabels, labelMode, gridRight, volBandH, props.solidMissingBridge, carryEffective, props.xTickStep],
  );

  // ---- setOption / resize ----
  // 2026-12-03 真机（分图拖选区间）踩到的坑：此前写成依赖 [option, geom] 的副作用（先 useEffect、
  // 换 useLayoutEffect 也一样），被拖的那张卡在多数加载里 React 判定依赖没变而整段跳过（同页其它
  // 卡都同步了）——选区态 React 侧已关掉数值标签，ECharts 实例却还是旧 option，画布上旧价签
  // 残留、和线末标注叠字。改为不带依赖的 layout effect + 自己比对「上次已应用 option / geom」：
  // 每次提交都核对一遍实例是否落后，不等调度；相同则直接返回，不多调 setOption。
  const appliedRef = useRef<{ option: ReturnType<typeof buildOption> | null; geom: Geom | null }>({ option: null, geom: null });
  useLayoutEffect(() => {
    const c = chartRef.current;
    if (!c) return;
    const nextOption = !empty && geom && option ? option : null;
    const applied = appliedRef.current;
    if (applied.option === nextOption && applied.geom === geom) return;
    applied.option = nextOption;
    applied.geom = geom;
    if (nextOption) {
      c.resize();
      c.setOption(nextOption, { notMerge: true });
    } else {
      c.clear();
    }
  });

  // ---- 悬停定位（鼠标 x → 桶下标；点左右各占一半区间的命中语义由取整保证） ----
  const locate = (e: { clientX: number; clientY: number }): { idx: number; mx: number; my: number } | null => {
    const el = wrapRef.current;
    if (!el || !geom) return null;
    const cached = rectCacheRef.current;
    const rect = cached && cached.width > 0 ? cached : el.getBoundingClientRect();
    if (!cached || cached.width <= 0) rectCacheRef.current = rect;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    if (mx < geom.plotLeft || mx > geom.plotLeft + geom.plotWidth) return null;
    const idx = Math.min(geom.n - 1, Math.max(0, Math.floor((mx - geom.plotLeft) / (geom.plotWidth / geom.n))));
    return { idx, mx, my };
  };

  const clearHover = useCallback((): void => {
    setHoverIdx(null);
    setHoverY(null);
    setFocusKey(null);
    props.onCrosshairMove?.(null); // 第110轮：跨图参考线随悬停列清空
    props.onCrosshairYMove?.(null); // 第一百一十四轮：横向虚线一并清空
    props.crosshairYBus?.emit(null);
    if (wrapRef.current) wrapRef.current.style.cursor = 'default';
  }, [props.onCrosshairMove, props.onCrosshairYMove, props.crosshairYBus]);

  const onMouseMove = (e: ReactMouseEvent<HTMLDivElement>): void => {
    if ((e.target as Element | null)?.closest?.('[data-testid="range-summary-card"]')) {
      clearHover();
      return;
    }
    const hit = locate(e);
    const el = wrapRef.current;
    // 2026-12-10 Eason：区间框选 / 单周固定激活态下，鼠标在图内移动不再触发悬停数值变动与十字线跟随
    const committed = committedBrushRef.current;
    const rangeLockedHere = Boolean(
      committed && committed[1] >= committed[0] && !brushDragRef.current && props.fixMode !== true,
    );
    if (rangeLockedHere) {
      if (hoverIdx != null || hoverY != null) clearHover();
      if (el) el.style.cursor = brushEnabled ? 'crosshair' : 'default';
      return;
    }
    // 图顶区（币种/齿轮/图例 chips 行）不是时间轴触发域：悬停列清空
    if (hit && hit.my < gridTop) {
      clearHover();
      return;
    }
    if (!hit) {
      clearHover();
      return;
    }
    setHoverIdx(hit.idx);
    props.onCrosshairMove?.(hit.idx); // 第110轮：上报时间列 → 其他分离面板画同列参考线
    // 第一百一十四轮：纵向位置钳入绘图区上报 → 全部面板同高度横向虚线（逐像素跟随）
    if (geom) {
      if (volBandH > 0 && hit.my > geom.plotTop + geom.plotHeight) {
        // 指针在量带内：钳到绘图区底缘会在价格区与量带交界画出一条横虚线，
        // 破坏「中间无分界线」（2026-11-05 复检五件套）；时间列联动不受影响
        setHoverY(null);
        props.onCrosshairYMove?.(null);
        props.crosshairYBus?.emit(null);
      } else {
        const y = Math.min(
          geom.plotTop + geom.plotHeight,
          Math.max(geom.plotTop, Math.round(hit.my)),
        );
        setHoverY(y);
        props.onCrosshairYMove?.(y);
        props.crosshairYBus?.emit(y);
      }
    }
    // 聚焦检测（第三十二轮）：悬停列上最近的有值系列（±HIT_PX）→ 高亮该系列；
    // 空白处悬停 = 取消聚焦（全部系列恢复常态）
    if (focusMode && geom) {
      let bestKey: string | null = null;
      let bestD = Number.POSITIVE_INFINITY;
      for (const s of series) {
        const v = effectivePointPriceOf(s, hit.idx, priceTypes, carryEffective);
        if (v == null) continue;
        const d = Math.abs(hit.my - yPxOf(geom, v));
        if (d < bestD) {
          bestD = d;
          bestKey = s.key;
        }
      }
      setFocusKey(bestKey != null && bestD <= HIT_PX ? bestKey : null);
    }
    if (el) el.style.cursor = brushDragging ? 'ew-resize' : brushEnabled ? 'crosshair' : props.enableDrill ? 'pointer' : 'default';
  };

  const onMouseLeave = (): void => {
    setHoverIdx(null);
    setHoverY(null);
    setFocusKey(null);
    props.onCrosshairMove?.(null); // 第110轮：移出图表 = 跨图参考线全部移除
    props.onCrosshairYMove?.(null); // 第一百一十四轮：横向虚线一并移除
    props.crosshairYBus?.emit(null);
    if (wrapRef.current) wrapRef.current.style.cursor = 'default';
  };

  const onClick = (e: ReactMouseEvent<HTMLDivElement>): void => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (e.detail >= 2) {
      if (drillTimerRef.current != null) {
        window.clearTimeout(drillTimerRef.current);
        drillTimerRef.current = null;
      }
      return;
    }
    if (!geom) return;
    const hit = locate(e);
    if (!hit || hit.my < gridTop) return; // 图顶区点击不进入图表（图例 chips 点击已 stopPropagation）
    // 第三十五轮：点击锁定列删除——点击仅保留月/季圈点下钻（180ms 防抖避让双击单期固定）
    if (props.enableDrill && props.onDrill) {
      let bestKey: string | null = null;
      let bestD = Number.POSITIVE_INFINITY;
      for (const s of series) {
        const v = effectivePointPriceOf(s, hit.idx, priceTypes, carryEffective);
        if (v == null) continue;
        const d = Math.abs(hit.my - yPxOf(geom, v));
        if (d < bestD) {
          bestD = d;
          bestKey = s.key;
        }
      }
      if (bestKey && bestD <= HIT_PX) {
        const targetKey = bestKey;
        const targetBucketId = series[0].points[hit.idx].bucketId;
        if (drillTimerRef.current != null) window.clearTimeout(drillTimerRef.current);
        drillTimerRef.current = window.setTimeout(() => {
          drillTimerRef.current = null;
          onDrillRef.current?.(targetKey, targetBucketId);
        }, 180);
      }
    }
  };

  // ---- 2026-12-11 Eason：在时间线竖线上双击 → 只选中该周（[idx, idx]），固定底部卡片 ----
  const onPlotDoubleClick = (e: ReactMouseEvent<HTMLDivElement>): void => {
    if (drillTimerRef.current != null) {
      window.clearTimeout(drillTimerRef.current);
      drillTimerRef.current = null;
    }
    if (e.button !== 0 || !brushEnabled || !geom || props.fixMode === true) return;
    if ((e.target as Element | null)?.closest?.('button, a, input, [role="menu"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [data-ruler-handle], [data-testid="range-summary-card"], .ant-popover, [data-testid="promo-event-card"]')) return;
    const hit = locate(e);
    if (!hit || hit.my < gridTop) return;
    const prevCleared = lastClearedSingleRef.current;
    lastClearedSingleRef.current = null;
    if (prevCleared && prevCleared.idx === hit.idx && Date.now() - prevCleared.ts < 450) {
      return;
    }
    clearHover();
    onBrushChangeRef.current?.([hit.idx, hit.idx], true);
  };

  // ---- 第118轮：图内按下开始拖选（绘图区内起手；图顶工具行不触发）----
  const onBrushMouseDown = (e: ReactMouseEvent<HTMLDivElement>): void => {
    // 2026-12-04 审计 A-02：只有左键按在图面空白处才起拖选 / 清选区——
    // ① 右键 / 中键（含按住右键拖动）不算；② 按在图内交互控件上（档期图标 / 权益图标 / 量带归属
    // 菜单项 / 名称药丸等按钮与链接）= 操作该控件，不是点空白图面。此前这两类按下再松开都会把
    // 已提交的选区清掉
    if (e.button !== 0) return;
    if ((e.target as Element | null)?.closest?.('button, a, input, [role="menu"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [data-ruler-handle], [data-testid="range-summary-card"], .ant-popover, [data-testid="promo-event-card"]')) return;
    if (!brushEnabled || !geom) return;
    const hit = locate(e);
    if (!hit || hit.my < gridTop) return;
    brushDragRef.current = {
      a: hit.idx,
      b: hit.idx,
      origLo: hit.idx,
      origHi: hit.idx,
      anchorIdx: hit.idx,
      kind: 'new',
      startX: e.clientX,
      moved: false,
    };
    setBrushDragging(true);
    if (wrapRef.current) wrapRef.current.style.cursor = 'ew-resize';
  };

  const startRangeHandleDrag = (kind: 'resize-left' | 'resize-right' | 'pan', e: ReactMouseEvent<HTMLElement>): void => {
    if (e.button !== 0 || !brushEnabled || !geom || !rangeActive) return;
    const hit = locate(e);
    brushDragRef.current = {
      a: rangeLo,
      b: rangeHi,
      origLo: rangeLo,
      origHi: rangeHi,
      anchorIdx: hit?.idx ?? rangeLo,
      kind,
      startX: e.clientX,
      moved: false,
    };
    setBrushDragging(true);
    if (wrapRef.current) wrapRef.current.style.cursor = kind === 'pan' ? 'grabbing' : 'ew-resize';
  };

  // ---- offer 图标与端点徽标的几何（纯构建见 chartModel） ----
  const offerMarkers = useMemo(
    () => buildOfferMarkers({ enabled: props.enableOffer, geom, series, priceTypes }),
    [props.enableOffer, geom, series, priceTypes],
  );
  const endpointBadges = useMemo(
    () => buildEndpointBadges({ geom, series, marks: endpointMarks, priceTypes }),
    [geom, series, endpointMarks, priceTypes],
  );
  // 特殊降价点（第三十五轮）：降幅 ≥10% 的点位 DOM 徽标数据
  const changeMarks = useMemo(
    () => (changeThreshold == null ? new Map<string, number>() : buildChangeMarks(series, changeThreshold, priceTypes)),
    [series, changeThreshold, priceTypes],
  );
  // 悬停浮卡的实际高度（2026-12-04 审计 A-05）：卡内容（行数 / 折行 / 迷你卡）变化后量一次，
  // 供纵向视口钳制判断「交点上方放不放得下」——内容不变不重量（鼠标逐像素移动时 hoverY 每帧变，
  // 卡高不变）。jsdom 量不到高度 = 0 → 不钳制
  const tipStackRef = useRef<HTMLDivElement | null>(null);
  const tipMainRef = useRef<HTMLDivElement | null>(null);
  const tipMiniRef = useRef<HTMLDivElement | null>(null);
  const [tipStack, setTipStack] = useState<{ main: number; mini: number; mainW: number }>({ main: 0, mini: 0, mainW: 0 });
  useLayoutEffect(() => {
    const mainRect = tipMainRef.current?.getBoundingClientRect();
    const main = mainRect?.height ?? 0;
    const mainW = mainRect?.width ?? 0;
    const mini = tipMiniRef.current?.getBoundingClientRect().height ?? 0;
    setTipStack((prev) => (prev.main === main && prev.mini === mini && prev.mainW === mainW ? prev : { main, mini, mainW }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hoverIdx, props.crosshairIdx, series, priceTypes, props.tipMode, props.tipDiffBaseKey, props.enableOffer, litKeys, tipBandOn, props.marginMiniOn, props.margins, granularity, currency, tipBandRows, hoverY == null]);
  // 有系列但所有点都缺价时也进入空态，不显示一张只有 0–100 轴的空白图（窗口边缘单周沿用点计入可渲染数据）。
  const hasRenderableData = series.some((item) =>
    item.points.some((_, i) => effectivePointPriceOf(item, i, priceTypes, carryEffective) != null),
  );
  const empty = series.length === 0 || !hasRenderableData;
  const brandByKey = useMemo(() => new Map([...series, ...nameAll].map((s) => [s.key, s.brand])), [series, nameAll]);

  // ---- DOM 刻度/断轴/档位带数据（纯构建见 chartModel） ----
  // 左缘布局：[档位色块 | 刻度文字叠在色块右段][短横线][名称预留带][绘图区]。
  // 刻度线、价格档位各自开关，关掉的部分不占宽，绘图区跟着左移。
  // （chrome 已上提到组件顶部——名称带 nameZone 与轴列宽同一来源，第196轮整改2/3）
  const tickRows = useMemo(() => thinTickRows(buildTickRows(geom)), [geom]);

  // 有值档位过滤（第八轮）：完全不存在该价格档位的数据时不显示该档（用户反馈 400~600 空档）
  const tierValues = useMemo(() => collectTierValues(series, priceTypes), [series, priceTypes]);

  const showTierBand = currency === 'usd' && geom != null && props.axisChrome !== false && showTiers;
  const tierBoxes = useMemo(
    () => buildTierBoxes({ enabled: showTierBand, geom, tierValues, industry: filterState.industry }),
    [showTierBand, geom, tierValues, filterState.industry],
  );

  // 第一百一十三轮（评审）：明细浮层取数列 = 本图真实悬停列优先，缺省回落外部联动列
  // （crosshairIdx，第110轮参考线机制延伸）——分离模式悬停任一面板时间列，其余面板
  // 同列同步出各自的明细浮层。十字实线/下钻图标仍只跟 hoverIdx（真实鼠标）
  // 第118轮：高亮时间段提交后，悬停明细只响应时间段内（时间段外整体降透明）
  const brushCommitted = props.brush ?? null;
  // 2026-12-10 Eason：区间模式与双击单周固定态均冻结悬停读数与十字线（与 onMouseMove >= 对齐）
  const rangeHoverLocked = Boolean(
    brushCommitted &&
      brushCommitted[1] >= brushCommitted[0] &&
      !brushDragging &&
      props.fixMode !== true,
  );
  // 零 React 重渲染订阅跨面板水平参考线：直接更新 DOM 节点的 display/top
  const ownHoverYActive = (hoverY ?? props.crosshairY) != null;
  useEffect(() => {
    const bus = props.crosshairYBus;
    const applyY = (y: number | null): void => {
      const el = busCrosshairYRef.current;
      if (!el) return;
      if (
        ownHoverYActive ||
        rangeHoverLocked ||
        !geom ||
        y == null ||
        y < geom.plotTop ||
        y > geom.plotTop + geom.plotHeight
      ) {
        el.style.display = 'none';
      } else {
        el.style.display = 'block';
        el.style.top = `${Math.round(y) - 0.5}px`;
      }
    };
    if (!bus) {
      applyY(null);
      return;
    }
    applyY(bus.get());
    return bus.subscribe(applyY);
  }, [props.crosshairYBus, geom, rangeHoverLocked, ownHoverYActive]);
  const tipIdxRaw =
    summaryHover || rangeHoverLocked
      ? null
      : (props.tipOnOwnHoverOnly ? hoverIdx : hoverIdx ?? props.crosshairIdx ?? null);
  const tipIdx =
    brushCommitted && tipIdxRaw != null && (tipIdxRaw < brushCommitted[0] || tipIdxRaw > brushCommitted[1])
      ? null
      : tipIdxRaw;
  // 第196轮整改5：量层上限 = 窗口内最大周量向上取整；2026-11-06 Eason 拍板「收紧」——
  // 改细档（volumeBandMaxOf），4,582 不再取到 10,000。全缺 = 0（量带保留但不画柱、不出刻度）
  // ---- 方案 B：量带归属生效值（候选缺省 = 单主品原行为）----
  const volCands = props.volumeCandidates;
  const volActive = volCands?.length
    ? (volCands.find((c) => c.key === (props.volumeActiveKey ?? null)) ?? volCands[0])
    : null;
  const effVolumes = volActive ? volActive.volumes : props.volumes;
  const effOwner = volActive
    ? { key: volActive.key, brand: volActive.brand, text: volActive.text, name: volActive.name, cfg: volActive.cfg }
    : props.volumeOwner;
  const effColor = volActive ? volActive.color : (props.volumeColor ?? color.mute);

  const vMax = useMemo(() => {
    let m = 0;
    for (const v of effVolumes ?? []) {
      if (v != null && Number.isFinite(v) && v > m) m = v;
    }
    return m > 0 ? volumeBandMaxOf(m) : 0;
  }, [effVolumes]);
  // 2026-11-05 复检五件套④：最高/最低/最新常驻小标（纯计算见 chartModel.buildVolumeMarks）
  const volMarks = useMemo(
    () =>
      volOn && geom && vMax > 0
        ? buildVolumeMarks({
            values: effVolumes ?? [],
            vMax,
            plotLeft: geom.plotLeft,
            plotWidth: geom.plotWidth,
            n: geom.n,
            bandTop: props.volumeInline === true ? geom.plotTop + geom.plotHeight - volInlineH : geom.plotTop + geom.plotHeight,
            bandH: props.volumeInline === true ? volInlineH : volBandH,
          })
        : [],
    [volOn, geom, vMax, effVolumes, volBandH, volInlineH, props.volumeInline],
  );
  // ---- 区间量尺几何（2026-11-06）：价格层量 rulerKey 那条线，销量层量量带 ----
  const unitNoun = granularity === 'week' ? '周' : granularity === 'month' ? '月' : '季';
  // 每条线一路「价格层」数据（量尺与线末标注共用同一套有效价判定与 y 映射）
  const priceSideOfAll = (list: typeof series): (RulerLayerSide & { key: string })[] => {
    if (!geom) return [];
    const plotBottom = geom.plotTop + geom.plotHeight;
    // 其它线变价点：超出手动 yLimit 量程的点返回 NaN 由 RangeRulerLayer 隐藏，绝不压扁在 plotTop / plotBottom 框线上
    const yOfInScale = (v: number): number => (isValueInScale(geom.scale, v) ? yPxOf(geom, v) : Number.NaN);
    return list.map((s) => ({
      key: s.key,
      kind: 'price' as const,
      values: rulerEffectivePricesOf(s.points, (pt) => primaryPriceOf(pt, priceTypes), {
        carrySingleGap: carryEffective,
        discounted: priceTypes.discounted,
      }),
      // 价格有效 = 有价且 > 0
      valid: ((v): v is number => v != null && v > 0) as (v: number | null | undefined, index: number) => v is number,
      yOf: yOfInScale,
      top: geom.plotTop,
      bottom: plotBottom,
      color: s.color,
    }));
  };
  const anyPriceInRange = useMemo(() => {
    if (!rangeActive) return false;
    for (const s of series) {
      const vals = rulerEffectivePricesOf(s.points, (pt) => primaryPriceOf(pt, priceTypes), {
        carrySingleGap: carryEffective,
        discounted: priceTypes.discounted,
      });
      for (let i = rangeLo; i <= rangeHi; i += 1) {
        const v = vals[i];
        if (v != null && v > 0) return true;
      }
    }
    return false;
  }, [rangeActive, series, rangeLo, rangeHi, priceTypes, carryEffective]);

  const rulerTarget =
    props.rangeRuler === false ? null
    : (activeRulerKey != null ? series.find((s) => s.key === activeRulerKey) : undefined)
      ?? series.find((s) => props.rulerKey != null && seriesKeyMatches(s.key, props.rulerKey))
      ?? series.find((s) => props.tipDiffBaseKey != null && seriesKeyMatches(s.key, props.tipDiffBaseKey))
      ?? series[0] ?? null;
  const rulerModel = useMemo(() => {
    if (!rangeActive || !geom) return null;
    const plotBottom = geom.plotTop + geom.plotHeight;
    const clampPlotY = (v: number): number => Math.min(plotBottom, Math.max(geom.plotTop, yPxOf(geom, v)));
    const sides: RulerLayerSide[] = [];
    if (rulerTarget) {
      const pts = rulerTarget.points;
      sides.push({
        kind: 'price',
        values: rulerEffectivePricesOf(pts, (pt) => primaryPriceOf(pt, priceTypes), {
          carrySingleGap: carryEffective,
          discounted: priceTypes.discounted,
        }),
        // 价格有效 = 有价且 > 0
        valid: (v): v is number => v != null && v > 0,
        yOf: clampPlotY,
        top: geom.plotTop,
        bottom: plotBottom,
        color: rulerTarget.color,
      });
    }
    if (volOn && vMax > 0 && effVolumes) {
      // inline：量柱并入绘图区——量尺销量层同样映射到绘图区底部 30% 区域；
      // classic：量带 = plotBottom 起向下 volBandH（第196轮整改5 布局，938 行同源）——
      // 2026-11-13 修复：原写成 plotBottom + volBandH（错下移一条带高，极值点/幅度框
      // 落到 x 轴标签与时间轨道上）
      const rBase = props.volumeInline === true ? plotBottom - volInlineH : plotBottom;
      const rH = props.volumeInline === true ? volInlineH : volBandH;
      sides.push({
        kind: 'volume',
        values: effVolumes,
        valid: (v): v is number => v != null && Number.isFinite(v),
        yOf: (v) => rBase + rH - volumeBarHeightOf(v, vMax, rH),
        top: rBase + 1,
        bottom: rBase + rH,
        color: effColor,
      });
    }
    return rulerLayerOf({
      mode: props.rangeMode ?? 'extreme',
      start: rangeLo,
      end: rangeHi,
      unitNoun,
      plotLeft: geom.plotLeft,
      plotRight: geom.plotLeft + geom.plotWidth,
      colW: geom.plotWidth / geom.n,
      formatPrice: (v) => formatPrice(Math.round(v), currency),
      measure: measureAt,
      sides,
      // 其它线的变化（2026-12-03 Eason）：量尺之外的线（竞品 / 我司其它版本）各出一个读数，
      // 写进各自的名称药丸；不出量尺时（rangeRuler=false）= 全部线
      others: priceSideOfAll(series).filter((o) => o.key !== rulerTarget?.key),
    });
  }, [rangeActive, geom, rangeLo, rangeHi, rulerTarget, priceTypes, volOn, vMax, effVolumes, volBandH, volInlineH, props.volumeInline, effColor, props.rangeMode, unitNoun, currency, series, carryEffective]);
  // 名称药丸里的区间读数（2026-12-03 三轮 Eason「线末标注还是看不清」）：数字跟着线名走——
  // 名称带是唯一每条线都有自己位置的地方，线再多再密也不会互相压
  const activeSummaryKey = props.rangeRuler === false ? null : (rulerTarget?.key ?? activeRulerKey ?? series[0]?.key ?? null);
  const rangeSummaryModel = useMemo(() => {
    if (!rangeActive || !geom || rangeHi <= rangeLo || series.length < 1) return null;
    const summary = buildRangeSummary({
      series: series.map((s) => ({
        key: s.key,
        label: curveNameOf(s),
        brand: s.brand,
        color: s.color,
        isOwn: s.isOwn,
        values: s.points.map((pt) => primaryPriceOf(pt, priceTypes)),
        points: s.points,
      })),
      activeKey: activeSummaryKey,
      start: rangeLo,
      end: rangeHi,
      mode: props.rangeMode ?? 'extreme',
      formatPrice: (v) => formatPrice(Math.round(v), currency),
      carrySingleGap: carryEffective,
    });
    return { ...summary, spreadShift: null };
  }, [rangeActive, geom, rangeLo, rangeHi, series, priceTypes, activeSummaryKey, props.rangeMode, currency, carryEffective]);
  const summaryDesiredW = useMemo(() => {
    if (!rangeSummaryModel || rangeSummaryModel.rows.length < 1) return 220;
    let w = measureAt(props.rangeMode === 'trend' ? '区间涨跌' : '区间极差', 11, 600) + 28;
    for (const r of rangeSummaryModel.rows) {
      const rowW =
        16 +
        measureAt(r.label, 11, 600) +
        measureAt(r.pctText, 10, 600) +
        measureAt(r.absText, 11, 400) +
        48;
      if (rowW > w) w = rowW;
    }
    return w;
  }, [rangeSummaryModel, props.rangeMode]);
  const rangeSummaryBox = useMemo(() => {
    if (tipBandOn || !rangeActive || !geom || !rulerModel || rulerModel.single || !rangeSummaryModel || rangeSummaryModel.rows.length < 1) {
      return null;
    }
    return summaryCardRectOf({
      bandLeft: rulerModel.bandLeft,
      bandRight: rulerModel.bandRight,
      plotLeft: geom.plotLeft,
      plotRight: geom.plotLeft + geom.plotWidth,
      plotTop: geom.plotTop,
      bandBottom: geom.plotTop + geom.plotHeight + volBandH,
      hasRuler: props.rangeRuler !== false,
      desiredW: summaryDesiredW,
      rowCount: rangeSummaryModel.rows.length,
      hasSpreadShift: false,
      hasAskAi: props.onAskAiRange != null,
    });
  }, [tipBandOn, rangeActive, geom, rulerModel, rangeSummaryModel, volBandH, props.rangeRuler, summaryDesiredW, props.onAskAiRange]);
  /** 2026-12-10 上下明细合一：分列图（已有顶部明细卡 tipBandOn）框选区间时，区间摘要直接合一到顶部卡片，不再在图底重复挂第二张卡 */
  const mergeRangeInTopBand = Boolean(
    tipBandOn &&
      rangeActive &&
      rangeHi > rangeLo &&
      geom != null &&
      rulerModel != null &&
      !rulerModel.single &&
      brushDragRef.current?.moved !== true &&
      rangeSummaryModel != null,
  );
  const activeRangeText = useMemo(() => {
    if (!rangeActive || !geom) return '';
    const ids = series[0]?.points.map((p) => p.bucketId) ?? [];
    const loId = ids[rangeLo] ?? '';
    const hiId = ids[rangeHi] ?? '';
    const weekPairCrossYear = /^\d{6}$/.test(loId) && /^\d{6}$/.test(hiId) && loId.slice(0, 4) !== hiId.slice(0, 4);
    const withYear = granularity !== 'week' || rangeLo === rangeHi || weekPairCrossYear;
    const lbl = (i: number): string => rangeBucketLabel(granularity, ids[i] ?? '', withYear);
    return rangeLo === rangeHi ? lbl(rangeLo) : `${lbl(rangeLo)} – ${lbl(rangeHi)}`;
  }, [rangeActive, geom, series, rangeLo, rangeHi, granularity]);
  // 柱模式下量尺两端的柱加深（与悬停列同深度）
  const rulerBarIdx = useMemo(() => {
    const part = rulerModel?.parts.find((p) => p.kind === 'volume');
    return new Set([part?.a?.index, part?.b?.index].filter((i): i is number => i != null));
  }, [rulerModel]);

  // 2026-11-05 复检五件套②③⑤：量带悬停 = 量值小卡 + 参考线 + 主品线高亮共用一个悬停态；
  // 高亮走名称药丸同一条线（setHoverNameKey → litKeys），不另开通道
  const volOwnerKey = effOwner?.key ?? null;
  const volBandLive = volOn && geom != null && vMax > 0 && volOwnerKey != null;
  // 图层标题 head 版式（2026-11-07 稳定版三轮）：归属药丸贴销量标题下；名称带只有一条线且就是
  // 归属品（量价页每面板 = 一款产品）时，归属药丸与名称带价格药丸同名，不重复出
  const paneHead = props.paneLabels === true && props.paneLabelLayout === 'head';
  const ownerPillOn = !(paneHead && nameAll.length === 1 && nameAll[0]?.key === volOwnerKey);
  const enterVolBand = (idx: number | null): void => {
    setVolHover((cur) => (cur != null && cur.idx === idx ? cur : { idx })); // 同桶不重渲
    setHoverNameKey(volOwnerKey);
  };
  const leaveVolBand = (): void => {
    setVolHover(null);
    setHoverNameKey(null);
  };
  // 悬停中量带被撤（关「量」/换产品无量数据）：捕获层直接卸载、mouseleave 不触发，
  // 不自愈的话对比品线会一直停在降淡态
  useEffect(() => {
    if (volHover == null || volBandLive) return;
    setVolHover(null);
    setHoverNameKey(null);
  }, [volHover, volBandLive]);
  // volumeInline（量柱并入绘图区、没有独立量带可悬停）：量值小卡跟随价格悬停列。此前这条
  // 路径上 volHover.idx 恒为 null、小卡从不出现；常驻量值标注超过 8 桶后只标最高 / 最低 /
  // 最新三点——宽窗口下 12 周里有 9 周读不到销量（2026-11-29 审计修复 P2-31）
  const volHoverIdx = volBandLive && geom
    ? props.volumeInline === true
      ? (tipIdx != null && tipIdx < geom.n ? tipIdx : null)
      : (volHover?.idx != null && volHover.idx < geom.n ? volHover.idx : null)
    : null;
  // portal 悬停卡滚动跟随（见上方 scroll 监听）：悬停存续标记（渲染期同步赋值，
  // bump 在事件期读 ref——值即本渲染的悬停态）
  hoverLiveRef.current = tipIdx != null || volHoverIdx != null;
  // 该列价格主卡是否在场（与下方悬停明细 rows 判定同源）：在场 = 销量卡随主卡定侧，否则自己定侧
  const mainTipShown =
    !tipBoxOn && geom != null && tipIdx != null && tipIdx < geom.n
    && series.some((s) => effectivePointPriceOf(s, tipIdx, priceTypes, carryEffective) != null);
  // 2026-11-10 审计修（浮层三层叠压）：销毛迷你卡开（margins 传入）且主卡在场时，
  // 「↔ 拖动选择时间段」提示退场——横向虚线（纯光标参考线，恒最低层）+ 迷你卡 + 主卡
  // 已是完整读数态，再叠提示就是三层浮层、间距只剩 ~13px。未悬停/悬停无价列时提示
  // 照常出现（拖选可发现性不丢）；tipBox 预留框模式主卡不入画，提示不受影响
  const marginTipLive = props.margins != null && mainTipShown;
  // 量值小卡（2026-11-05 Eason 看真机）：单行「销量 N 台」，容器与销毛卡同款；垂直贴量带顶。
  // 2026-11-17 M2 统一锚定：水平居中锚列（left = 列中心 + translateX(-50%)）。
  // 2026-11-18 Eason「销量卡片也要跟上面的卡片一样，保持左侧或右侧对齐」：主卡在
  // 场时改贴线边对齐——与主卡同 side（右 = 卡左缘贴 edgeX；左 = 卡右缘贴 edgeX，
  // translateX(-100%)），销量卡与主卡/销毛卡成组同侧；align 缺省（独立路径，该列
  // 无价主卡不在场）保留居中锚列。
  const renderVolCard = (align?: { x: number; side: 'left' | 'right' }): ReactNode => {
    if (volHoverIdx == null || !geom) return null;
    const v = effVolumes?.[volHoverIdx] ?? null;
    // 方案 B：候选 ≥2 = 每个候选主品一行（归属色点 + 名称 + 当周销量），柱只画 active
    const rows = volCands && volCands.length > 1
      ? volCands.map((c) => ({ key: c.key, text: c.text, color: c.color, v: c.volumes[volHoverIdx] ?? null }))
      : null;
    const x0 = xPxOf(geom, volHoverIdx);
    // 面板内水平钳制（2026-11-18 审计挂账项全修）：卡宽按内容估算（名称 11px 截
    // 132 + 「销量」行/数值/色点/padding chrome），锚点钳进 [8, 容器宽−估宽−8]——
    // 分图窄面板右放/左翻贴线越出面板（撑横滚/叠邻面板）的根治。容器宽未实测
    // （jsdom/首帧 width=0）不钳，保持各路径原生形态（居中/贴线）测试兼容
    const estName = rows ? Math.max(...rows.map((r) => measureText(r.text) * 0.85)) : 0;
    const estW = rows ? 118 + Math.min(estName, 132) : 150;
    const clampL = (l: number): number =>
      width > 0 ? Math.max(8, Math.min(l, Math.max(8, width - estW - 8))) : l;
    const hostRect = rectCacheRef.current;
    const usePortal = width > 0 && hostRect != null && hostRect.width > 0 && typeof document !== 'undefined';
    const vw = typeof window !== 'undefined' ? window.innerWidth : 0;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 0;
    const anchorStyle: CSSProperties = usePortal
      ? (() => {
          const rawX = hostRect.left + (align ? align.x : x0);
          const flipped = align?.side === 'left';
          const centered = align == null;
          const visualL = flipped ? rawX - estW : centered ? rawX - estW / 2 : rawX;
          const clampedL = vw > 0 ? Math.max(8, Math.min(visualL, Math.max(8, vw - estW - 8))) : visualL;
          return { left: clampedL };
        })()
      : align
        ? align.side === 'left'
          ? { left: width > 0 ? Math.max(estW + 8, Math.min(align.x, Math.max(estW + 8, width - 8))) : align.x, transform: 'translateX(-100%)' }
          : { left: width > 0 ? Math.min(align.x, Math.max(8, width - estW - 8)) : align.x }
        : { left: width > 0 ? Math.max(estW / 2 + 8, Math.min(x0, Math.max(estW / 2 + 8, width - estW / 2 - 8))) : x0, transform: 'translateX(-50%)' };
    // 卡顶 = 量带顶：独立量带在绘图区下方；inline（量柱并入绘图区底部）时量柱区顶 =
    // 绘图区底 − 量柱区高——仍按绘图区底放会压到 X 轴刻度行（P2-31）
    const volCardTop = props.volumeInline === true ? geom.plotTop + geom.plotHeight - volInlineH + 4 : geom.plotTop + geom.plotHeight + 4;
    const estCardH = rows ? 24 + rows.length * 20 : MARGIN_MINI_H;
    const fixedTop = usePortal
      ? (vh > 0 ? Math.max(8, Math.min(hostRect.top + volCardTop, Math.max(8, vh - estCardH - 8))) : hostRect.top + volCardTop)
      : volCardTop;
    const cardEl = !rows ? (
        <div
          data-testid="volume-hover-card"
          style={{
            position: usePortal ? 'fixed' : 'absolute',
            ...anchorStyle,
            top: fixedTop,
            height: MARGIN_MINI_H,
            boxSizing: 'border-box',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            background: color.canvas,
            border: `1px solid ${color.hairline}`,
            borderRadius: radius.card,
            boxShadow: shadow.l2,
            padding: '0 10px',
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
            zIndex: usePortal ? (props.tipZIndex ?? DEFAULT_TIP_Z_INDEX) : 20,
          }}
        >
          <span style={{ fontSize: 10, lineHeight: '13px', color: color.mute }}>销量</span>{' '}
          <span className="tnum" style={{ fontSize: 16, lineHeight: '20px', fontWeight: 700, color: color.ink }}>
            {v != null ? fmt_mm(Math.round(v)) : '—'}
          </span>
          {v != null && (
            <>
              {' '}
              <span style={{ fontSize: 10, lineHeight: '13px', color: color.mute }}>台</span>
            </>
          )}
        </div>
    ) : (
      <div
        data-testid="volume-hover-card"
        style={{
          position: usePortal ? 'fixed' : 'absolute',
          ...anchorStyle,
          top: fixedTop,
          boxSizing: 'border-box',
          display: 'grid',
          gap: 3,
          background: color.canvas,
          border: `1px solid ${color.hairline}`,
          borderRadius: radius.card,
          boxShadow: shadow.l2,
          padding: '5px 10px 6px',
          pointerEvents: 'none',
          whiteSpace: 'nowrap',
          zIndex: usePortal ? (props.tipZIndex ?? 46) : 20,
        }}
      >
        <span style={{ fontSize: 10, lineHeight: '13px', color: color.mute }}>销量</span>
        {rows.map((r) => (
          <div key={r.key} style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span aria-hidden style={{ width: 8, height: 8, borderRadius: '50%', background: r.color, flexShrink: 0 }} />
            <span style={{ fontSize: 11, lineHeight: '16px', color: color.body, maxWidth: 132, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.text}</span>
            <span className="tnum" style={{ fontSize: 13, lineHeight: '16px', fontWeight: 700, color: color.ink, marginLeft: 'auto' }}>
              {r.v != null ? fmt_mm(Math.round(r.v)) : '—'}
            </span>
            {r.v != null && <span style={{ fontSize: 10, lineHeight: '13px', color: color.mute }}>台</span>}
          </div>
        ))}
      </div>
    );
    return usePortal ? createPortal(cardEl, document.body) : cardEl;
  };

  const buildAskAiRangePrompt = useCallback((): string => {
    const ids = series[0]?.points.map((pt) => pt.bucketId) ?? [];
    const loId = ids[rangeLo] ?? '';
    const hiId = ids[rangeHi] ?? '';
    const weekPairCrossYear = /^\d{6}$/.test(loId) && /^\d{6}$/.test(hiId) && loId.slice(0, 4) !== hiId.slice(0, 4);
    const withYear = granularity !== 'week' || rangeLo === rangeHi || weekPairCrossYear;
    const labelOf = (i: number): string => rangeBucketLabel(granularity, ids[i] ?? '', withYear);
    const rangeText = rangeLo === rangeHi ? labelOf(rangeLo) : `${labelOf(rangeLo)} – ${labelOf(rangeHi)}`;
    if (!rangeSummaryModel || rangeSummaryModel.rows.length === 0) {
      return `请结合实表解读 ${rangeText} 区间价格走势。`;
    }
    const rowDesc = rangeSummaryModel.rows
      .slice(0, 5)
      .map((r) => `${r.label} ${r.pctText} (${r.absText})`)
      .join('，');
    return `分析 ${rangeText} 区间各机型价格变化：${rowDesc}。`;
  }, [series, rangeLo, rangeHi, granularity, rangeSummaryModel]);

  let bottomBandNode: ReactNode = null;

  return (
    <>
    <div
      ref={wrapRef}
      style={{ position: 'relative', width: '100%', height: totalH, flexShrink: 0 } as CSSProperties}
      onMouseEnter={updateRectCache}
      onMouseMove={onMouseMove}
      onMouseLeave={onMouseLeave}
      onMouseDown={onBrushMouseDown}
      onClick={onClick}
      onDoubleClick={onPlotDoubleClick}
    >
      {/* 背景带层（canvas 之下，第三十五轮：点击锁定的灰色列背景已删，只留大促带。
          第一百九十轮追补：预警事件焦点带与 promoBands 同通路着色，蓝色系区分档期语义） */}
      <div style={{ position: 'absolute', inset: 0, zIndex: 0, pointerEvents: 'none' }}>
        {geom &&
          promoBandsOn &&
          promoBands.map((b) => {
            const bw = geom.plotWidth / geom.n;
            const left = geom.plotLeft + (b.startIdx + b.startFrac) * bw;
            const right = geom.plotLeft + (b.endIdx + b.endFrac) * bw;
            const w = Math.max(2, right - left);
            const fill =
              b.depth === '深'
                ? 'rgba(235, 87, 87, 0.055)'
                : b.depth === '中'
                  ? 'rgba(235, 87, 87, 0.035)'
                  : 'rgba(235, 87, 87, 0.018)';
            return (
              <div key={`pb-${b.key}`}>
                <div
                  style={{
                    position: 'absolute',
                    left,
                    top: geom.plotTop,
                    width: w,
                    height: geom.plotHeight,
                    background: fill,
                  }}
                />
              </div>
            );
          })}
        {/* 预警事件焦点带（第一百九十轮）：浅蓝底 + 顶缘细蓝线（inset 阴影不占布局，
            与大促带同为纯背景色块）；下标越出可见窗口（外部换算兜底失败）则不画 */}
        {geom && focusBand != null && focusBand.startIdx >= 0 && focusBand.endIdx < geom.n && (() => {
          const bw = geom.plotWidth / geom.n;
          const left = geom.plotLeft + focusBand.startIdx * bw;
          const right = geom.plotLeft + (focusBand.endIdx + 1) * bw;
          return (
            <div
              key="focus-band"
              style={{
                position: 'absolute',
                left,
                top: geom.plotTop,
                width: Math.max(2, right - left),
                height: geom.plotHeight,
                background: 'rgba(0, 112, 243, 0.10)',
                boxShadow: 'inset 0 2px 0 rgba(0, 112, 243, 0.5)',
              }}
            />
          );
        })()}
      </div>
      {/* 成本细线（2026-11-10 Eason：成本从面积改细线）：同色降透明细线、不填充，
          与价格线同一层级但明显退后（模拟口径），不再出现「水味」浅填充。 */}
      {geom && costLine && (
        <svg aria-hidden data-testid="cost-line" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 0 }}>
          <defs>
            <clipPath id={costClipId}>
              <rect x={geom.plotLeft} y={geom.plotTop} width={geom.plotWidth} height={geom.plotHeight} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${costClipId})`}>
            <path d={costLine} fill="none" stroke={hexToRgba(costColor, 0.45)} strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </g>
        </svg>
      )}
      {geom && smoothPriceLines.length > 0 && (
        <svg
          aria-hidden
          data-testid="smooth-price-lines"
          style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: chartH, pointerEvents: 'none', zIndex: 1 }}
        >
          <defs>
            <clipPath id={priceClipId}>
              <rect x={geom.plotLeft} y={geom.plotTop} width={geom.plotWidth} height={geom.plotHeight} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${priceClipId})`}>
            {smoothPriceLines.flatMap((line) => line.segments.map((segment) => (
              <path
                key={`${line.key}:${segment.from}:${segment.to}`}
                data-bridge={segment.bridge ? 'true' : 'false'}
                d={segment.d}
                fill="none"
                stroke={line.color}
                strokeWidth={2}
                strokeDasharray={segment.bridge && props.solidMissingBridge !== true ? '4 4' : line.lineDash?.join(' ')}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={line.dim ? 0.15 : segment.bridge ? 0.9 : 1}
                vectorEffect="non-scaling-stroke"
              />
            )))}
          </g>
        </svg>
      )}
      {/* 沿用周空心点（2026-11-28 Eason「缺周沿用」）：该周缺采、按上一周价格画平——
          空心 = 沿用值而非实采；画在线层之上、悬停浮层之下 */}
      {geom && carriedMarks.length > 0 && (
        <svg
          aria-hidden
          data-testid="carried-week-marks"
          style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: chartH, pointerEvents: 'none', zIndex: 2 }}
        >
          <defs>
            <clipPath id={carriedClipId}>
              <rect x={geom.plotLeft} y={geom.plotTop} width={geom.plotWidth} height={geom.plotHeight} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${carriedClipId})`}>
            {carriedMarks.map((mark) => (
              <circle
                key={mark.key}
                data-carried-week={mark.key}
                cx={mark.x}
                cy={mark.y}
                r={3}
                fill={color.canvas}
                stroke={mark.color}
                strokeWidth={1.5}
                opacity={mark.dim ? 0.15 : 1}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </g>
        </svg>
      )}
      {/* ECharts 挂载层：平滑折后价的线体已在下方 SVG 统一绘制，这里保留标签与坐标。 */}
      <div
        ref={chartDivRef}
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: chartH,
          zIndex: 1,
          pointerEvents: empty || !geom ? 'none' : undefined,
        }}
      />
      {/* 第196轮整改5（量层，Eason 领导要求）：价格绘图区下方的销量带——量 Y=0 贴带底、
          最高柱顶 = 价格绘图区底缘，中间无分界线（x 轴线已随 buildOption bottomExtra 隐藏，
          时间标签画到量带之下）。柱模式视觉常量与量价页 VolumeBars 完全一致（柱宽
          0.62×列宽、rx=1、品牌色 α0.18、悬停列 α0.38）；面积模式 = 纯半透明面积无描边线。
          右轴 = 1px hairline + 三档刻度（vMax / vMax/2 / 0，随量层缩放），仅量层开启出现。
          volumes 未传或全缺 = 量带保留（布局稳定）但不画柱、不出刻度 */}
      {volOn && geom && (() => {
        const plotBottom = geom.plotTop + geom.plotHeight;
        // inline：柱贴绘图区底缘；量带版式：柱基线在图底下方的量带底
        const volBase = props.volumeInline === true ? plotBottom : plotBottom + volBandH;
        const effBandH = props.volumeInline === true ? volInlineH : volBandH;
        const volColor = effColor;
        const colW = geom.plotWidth / geom.n;
        const barW = Math.max(1, 0.62 * colW); // 与 VolumeBars 同：柱宽 = 0.62 列宽
        const litIdx = hoverIdx ?? props.crosshairIdx ?? null;
        const hOf = (v: number): number => volumeBarHeightOf(v, vMax, effBandH); // 与三点标注同一映射
        const volVals = effVolumes ?? [];
        const axisX = geom.plotLeft + geom.plotWidth + 10; // 与 VolumeBars 右轴同偏移
        const ticks = vMax > 0
          ? ([
              [vMax, volBase - effBandH],
              [vMax / 2, volBase - effBandH / 2],
              [0, volBase],
            ] as [number, number][]).map(([v, y]) => ({ label: v.toLocaleString('en-US', { maximumFractionDigits: 1 }), y }))
          : [];
        const bars = volVals.map((v, i) => {
          if (v == null || !Number.isFinite(v) || v <= 0 || vMax <= 0) return null;
          const h = hOf(v);
          return { i, x: geom.plotLeft + colW * (i + 0.5) - barW / 2, y: volBase - h, w: barW, h, lit: litIdx === i || rulerBarIdx.has(i) };
        });
        // 面积模式（2026-11-05 Eason：平滑曲线 + 纵向渐变填充）：单调三次平滑过全部
        // 桶心点，缺采桶断开成段（与柱模式同语义）；填充 = 底部实、向上渐隐的线性渐变
        const areaPath = (() => {
          if (vMax <= 0) return '';
          let d = '';
          let run: Array<{ x: number; y: number }> = [];
          const flush = (): void => {
            if (run.length >= 2) {
              // 起点必须拆出首点 x 再落基线：`M ${run[0]} ${volBase}` 会拼出
              // 「M x y volBase」奇数坐标序列，M 吞掉后续 L 的首 x 当配对值，
              // 整条路径坐标错乱画出界（同日更早的「面积无呈现」根因，勿回退）
              const x0 = run[0].x.toFixed(1);
              const xn = run[run.length - 1].x.toFixed(1);
              d += `M ${x0} ${volBase} L ${x0} ${run[0].y.toFixed(1)} ${smoothAreaSegments(run)} L ${xn} ${volBase} Z `;
            }
            run = [];
          };
          volVals.forEach((v, i) => {
            if (v == null || !Number.isFinite(v) || v <= 0) {
              flush();
              return;
            }
            run.push({ x: geom.plotLeft + colW * (i + 0.5), y: volBase - hOf(v) });
          });
          flush();
          return d;
        })();
        return (
          <>
            {/* inline：柱叠在价格绘图区内（画在 ECharts 之上、价格文字标注之下） */}
            <svg aria-hidden style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: props.volumeInline === true ? 2 : 1 }}>
              {props.volumeMode === 'area' ? (
                <>
                  {/* 纵向渐变（从下往上渐隐）：底部 0.17 → 顶部 0.02（2026-11-05 复检
                      第 1 条，Eason：再淡 50%——0.34/0.04 减半；仅面积模式，柱模式不动）；
                      useId 防多面板实例 id 冲突 */}
                  <defs>
                    <linearGradient id={volumeGradId} x1="0" y1="1" x2="0" y2="0">
                      <stop offset="0%" stopColor={hexToRgba(volColor, 0.17)} />
                      <stop offset="100%" stopColor={hexToRgba(volColor, 0.02)} />
                    </linearGradient>
                  </defs>
                  <path d={areaPath} fill={`url(#${volumeGradId})`} stroke="none" />
                </>
              ) : (
                bars.map((bar) =>
                  bar == null ? null : (
                    <rect
                      key={bar.i}
                      x={bar.x}
                      y={bar.y}
                      width={bar.w}
                      height={bar.h}
                      rx={1}
                      fill={hexToRgba(volColor, bar.lit ? 0.38 : 0.18)}
                    />
                  ),
                )
              )}
            </svg>
            <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 2 }}>
              {/* 右轴线（仅量层）：贴绘图区右缘外侧，随量层缩放的三档刻度；
                  inline = 轴画在绘图区内右缘（柱区高度），带版式画在量带 */}
              {vMax > 0 && (
                <>
                  <div style={{ position: 'absolute', left: axisX, top: volBase - effBandH, width: 1, height: effBandH, background: color.hairline }} />
                  {ticks.map((t, ti) => (
                    <div key={`vt-${ti}`} style={{ position: 'absolute', left: axisX - 4, top: t.y - 6, display: 'flex', alignItems: 'center', gap: 4 }}>
                      <span style={{ width: 4, height: 1, background: color.hairlineStrong }} />
                      <span className="tnum" style={{ fontSize: 10, lineHeight: '12px', color: color.mute, fontVariantNumeric: 'tabular-nums' }}>
                        {t.label}
                      </span>
                    </div>
                  ))}
                  {props.volumeInline === true && props.paneLabels && (
                    <div
                      data-testid="volume-inline-caption"
                      style={{
                        position: 'absolute', left: axisX - 118, top: volBase - effBandH - 15, width: 114,
                        display: 'flex', alignItems: 'baseline', justifyContent: 'flex-end', gap: 3,
                        fontSize: 10, lineHeight: '13px', color: color.mute, whiteSpace: 'nowrap',
                      }}
                    >
                      <span style={{ fontWeight: 600, color: color.ink, fontSize: 11 }}>销量</span>
                      <span>台</span>
                      {salesSourceBadge() && (
                      <span
                        aria-hidden
                        style={{
                          fontSize: 9, lineHeight: '12px', fontWeight: 600,
                          // 销量口径徽标（2026-11-18）：PSI 真实销量 = 绿「PSI」（tokens evidence.verified）；
                          // 模拟口径维持琥珀「模拟」；没有销量行时徽标为空不出。此前字面量「模拟」在真实口径下误标（演示事故级）。
                          color: salesSourceOf() === 'psi-weekly' ? '#15803d' : color.attentionInk,
                          background: salesSourceOf() === 'psi-weekly' ? '#f0fdf4' : '#fff7e6',
                          borderRadius: radius.pill, padding: '0 5px',
                        }}
                      >
                        {salesSourceBadge()}
                      </span>
                      )}
                    </div>
                  )}
                </>
              )}
              {/* 最高/最低/最新常驻标注（2026-11-05 Eason 看真机：去框，纯数字，与价格线
                  精简价标同语言——品牌色 + 细白描边保压柱可读）；柱|面积两模式同标，
                  随「量」开关出现/消失，无量数据不标 */}
              {(rangeActive ? [] : volMarks).map((m) => (
                <span
                  key={`vm-${m.idx}`}
                  // 2026-11-10 审计修：≤8 柱全标后普通柱不是三点极值，testid 带桶下标防重复
                  data-testid={m.kind === 'plain' ? `volume-mark-idx-${m.idx}` : `volume-mark-${m.kind}`}
                  style={{
                    position: 'absolute',
                    left: m.x,
                    top: m.y,
                    width: m.w,
                    fontSize: 10,
                    lineHeight: `${m.h}px`,
                    fontVariantNumeric: 'tabular-nums',
                    textAlign: 'center',
                    color: volColor,
                    textShadow: `-1px 0 ${color.canvas}, 1px 0 ${color.canvas}, 0 -1px ${color.canvas}, 0 1px ${color.canvas}`,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {m.text}
                </span>
              ))}
            </div>
            {/* 量带交互层（2026-11-05 复检五件套②③⑤）：归属药丸 + 透明捕获层 + 参考线 +
                量值小卡。捕获层只占量带（价格区悬停逻辑不动，事件照常冒泡给外层算时间列），
                层级低于异常胶囊（8/9）与浮层（20） */}
            {volBandLive && effOwner && (
              <>
                {nameZoneWProp != null && ownerPillOn && (() => {
                  // 方案 B 切换交互优化（2026-11-17 Eason「盲循环效果不好」）：候选 ≥2 =
                  // 点击归属药丸弹出候选菜单（色点+名称+型号，当前项 ✓），点选切换；
                  // 单主品 = 原样（只读、hairline 边）
                  const switchable = (volCands?.length ?? 0) > 1 && props.onVolumeActiveKey != null;
                  const pillLeft = Math.max(2, geom.plotLeft - nameZoneWProp + 4); // 与名称带药丸同列
                  const pillTop = props.volumeInline === true
                    ? plotBottom - (effOwner.cfg ? 26 : 16)
                    : props.paneLabels
                      ? Math.min(plotBottom + volBandH - 14, plotBottom + (paneHead ? VOL_OWNER_MID : 26))
                      : plotBottom + volBandH / 2;
                  return (
                  <>
                  <button
                    ref={volumeOwnerPillRef}
                    type="button"
                    data-testid="volume-owner-pill"
                    aria-label={`销量归属：${effOwner.text}${switchable ? '；点击选择量带归属产品' : ''}`}
                    aria-expanded={switchable ? ownerMenuOpen : undefined}
                    aria-haspopup={switchable ? 'menu' : undefined}
                    title={`销量归属：${effOwner.text}（${salesSourceNote()}）${switchable ? '；点击选择量带归属产品' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (switchable) setOwnerMenuOpen((o) => !o);
                    }}
                    onMouseEnter={() => enterVolBand(null)}
                    onMouseLeave={leaveVolBand}
                    onFocus={() => enterVolBand(null)}
                    onBlur={leaveVolBand}
                    style={{
                      ...NAME_PILL_BOX,
                      // 两行呈现（2026-11-17 Eason，与名称带两行药丸同款）：行1 = 色点+名称、
                      // 行2 = 型号纯文字；column + rowGap 2 与 ZoneNamePill 同款叠法
                      ...(effOwner.cfg ? { flexDirection: 'column' as const, alignItems: 'flex-start' as const, rowGap: 2 } : {}),
                      // V4（2026-11-17 Eason 选型）：两行保留、内边距收紧
                      padding: '3px 9px',
                      position: 'absolute',
                      left: pillLeft,
                      // 有图层节头时：贴节头下一行（节头 + 归属药丸成组，不再悬空带中）；
                      // head 版式 = 贴销量标题下（标题在量带左上、与价格最低刻度字留白）；
                      // 无节头 = 量带内垂直居中（原行为）；inline = 绘图区左下角内侧
                      top: pillTop,
                      transform: 'translateY(-50%)',
                      border: `1px solid ${switchable ? selectAccent : color.hairline}`,
                      cursor: switchable ? 'pointer' : 'default',
                      zIndex: 6,
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%' }}>
                      <BrandDot brand={effOwner.brand} />
                      <span data-testid="volume-owner-name" style={NAME_PILL_TEXT}>{effOwner.name ?? effOwner.text}</span>
                    </span>
                    {effOwner.cfg ? (
                      <span style={{ fontSize: 10, lineHeight: '14px', color: color.mute, whiteSpace: 'nowrap' }}>{effOwner.cfg}</span>
                    ) : null}
                  </button>
                  {switchable && ownerMenuOpen && (
                    <div
                      data-testid="volume-owner-menu"
                      role="menu"
                      aria-label="选择量带归属产品"
                      style={{
                        // V4：菜单从药丸右侧水平弹出、与药丸同一垂直中线（不再向下堆叠增高量带区）
                        position: 'absolute', zIndex: 30,
                        left: pillLeft + (volumeOwnerPillRef.current?.offsetWidth ?? 120) + 10,
                        top: pillTop, transform: 'translateY(-50%)',
                        width: 'max-content', minWidth: 124, maxWidth: 260, padding: 4, background: color.canvas, border: `1px solid ${color.hairlineStrong}`,
                        borderRadius: radius.control, boxShadow: shadow.l2, display: 'flex', flexDirection: 'column', gap: 2,
                      }}
                    >
                      {volCands!.map((c) => {
                        const active = c.key === volActive?.key;
                        return (
                          <button
                            key={c.key}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            onClick={(e) => {
                              e.stopPropagation();
                              props.onVolumeActiveKey!(c.key);
                              setOwnerMenuOpen(false);
                            }}
                            style={{
                              display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px',
                              borderRadius: radius.control, border: 'none', cursor: 'pointer',
                              background: active ? selectSoft : 'transparent', textAlign: 'left', fontFamily: font.family,
                            }}
                          >
                            <BrandDot brand={c.brand} />
                            <span style={{ fontSize: 11, lineHeight: '16px', color: active ? selectSoftInk : color.body, whiteSpace: 'nowrap' }}>{c.name ?? c.text}</span>
                            {c.cfg ? <span style={{ fontSize: 10, lineHeight: '14px', color: color.mute, whiteSpace: 'nowrap' }}>{c.cfg}</span> : null}
                            {active && <span aria-hidden style={{ marginLeft: 'auto', fontSize: 10, lineHeight: '14px', color: selectSoftInk }}>✓</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  </>
                  );
                })()}
                {/* inline：量柱悬停走绘图区既有 hover（柱随 hoverIdx 点亮），不再有独立量带捕获层 */}
                {props.volumeInline !== true && (
                <div
                  aria-hidden
                  data-testid="volume-hover-layer"
                  onMouseMove={(e) => {
                    const hit = locate(e);
                    if (hit) enterVolBand(hit.idx);
                  }}
                  onMouseLeave={leaveVolBand}
                  style={{ position: 'absolute', left: geom.plotLeft, top: plotBottom, width: geom.plotWidth, height: volBandH, zIndex: 6 }}
                />
                )}
                {volHoverIdx != null && (
                  <div
                    aria-hidden
                    data-testid="volume-hover-rule"
                    style={{
                      position: 'absolute',
                      left: Math.round(xPxOf(geom, volHoverIdx)) - 0.5,
                      top: plotBottom,
                      width: 1,
                      height: volBandH,
                      background: color.hairlineStrong,
                      pointerEvents: 'none',
                      zIndex: 5,
                    }}
                  />
                )}
                {/* 主卡在场时销量卡由主卡分支渲染；该列无价时自己出卡（同一居中锚列路径） */}
                {volHoverIdx != null && !mainTipShown && renderVolCard()}
              </>
            )}
          </>
        );
      })()}
      {(empty || !geom) && (
        <div
          style={{
            position: 'relative',
            zIndex: 5,
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            padding: '0 16px',
            textAlign: 'center',
            color: color.mute,
            fontSize: fontSize.bodySm,
          }}
        >
          {/* geom=null 且有数据（2026-11-16 审视修复）：此前只渲染空高度 div = 整块
              白卡无任何提示——buildGeom 宽度下限守卫触发（名称带 320 顶格 + 量轴 +
              面板 minWidth 组合）时用户面对无解释的空白。给出可行动的文案。 */}
          <span>
            {empty
              ? props.emptyHint ?? '暂无数据，请先在上方筛选器选择产品'
              // 第六轮待办⑤：极窄视口的空态与窄图提示同一语言（用户做不了「减少分图列数」这种操作，给可行的两条路）
              : '窗口较窄：请在电脑端全屏查看，或在下方明细表查看明细'}
          </span>
          {empty && props.emptyAction}
        </div>
      )}
      {geom && (
        <>
          {/* 图顶工具行（第五十二轮单行三区 → 第五十四轮追补抽 ChartToolbar 共享组件）：
              左 = 币种符号 + 齿轮弹层 + 折后价/RRP 胶囊；右 = 大促/offer/极值/变化提醒
              圆框组（居右，阈值数值定宽防抖动）。分离模式面板 chrome=false 整行不渲染——
              由面板网格上方的常驻工具行统一控制（index 层渲染同一组件） */}
          {props.chrome !== false && (
            <div
              data-export-hide="true"
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                height: gridTop,
                width: '100%',
                display: 'flex',
                // 功能键一行在上，产品药丸一行在下；两行之间、药丸与绘图区之间留出间距
                flexDirection: props.legend ? 'column' : 'row',
                alignItems: props.legend ? 'stretch' : 'center',
                justifyContent: 'flex-start',
                gap: props.legend ? 20 : 0,
                padding: props.legend ? '8px 6px 20px' : '0 6px',
                boxSizing: 'border-box',
                zIndex: 3,
              }}
            >
              <ChartToolbar
                priceTypesAfter={props.priceTypesAfter}
                currency={currency}
                tiersDefault={false}
                sliderScale={sliderScale}
                onSliderScale={commitSliderScale}
                showYTicks={showYTicks}
                onShowYTicks={commitShowYTicks}
                showTiers={showTiers}
                onShowTiers={commitShowTiers}
                // 追补⑤修：必须传「原始选择」——缺省平滑；切换已在工具行主屏
                lineShape={lineShape}
                onLineShape={commitLineShape}
                priceTypes={priceTypes}
                onPriceTypeToggle={props.onPriceTypeToggle}
                tipMode={props.tipMode}
                onTipMode={props.onTipMode}
                labelMode={props.labelMode}
                onLabelMode={props.onLabelMode}
                pointPanelOpen={props.pointPanelOpen}
                onPointPanelToggle={props.onPointPanelToggle}
                promoBandsOn={props.onPromoBandsOn != null || (props.promoBands?.length ?? 0) > 0 ? promoBandsOn : undefined}
                onPromoBandsOn={props.onPromoBandsOn != null || (props.promoBands?.length ?? 0) > 0 ? commitPromoBandsOn : undefined}
                offersOn={props.offersOn}
                onOffersOn={props.onOffersOn}
                offersAvailable={props.granularity === 'week'} // 促销徽章只在周粒度画（2026-11-29 审计修复 P2-25）
                carryGapOn={carryEffective}
                onCarryGapOn={props.onCarryGapOn}
                carryGapAvailable={carryAvailableInChart}
                carryGapDisabledReason={!priceTypes.discounted ? '仅在显示折后价时支持缺周沿用（RRP 参照线不沿用）' : '仅周粒度支持缺周沿用'}
                changeThreshold={changeThreshold}
                onChangeThreshold={props.onChangeThreshold}
              />
              {/* 药丸带整行（第一百七十九轮）：工具行之下的完整一行（左起满宽，
                  垂直居中于剩余高度）；横向超出隐匿（药丸带自带块内滚动） */}
              {props.legend && (
                <div style={{ minHeight: 0, display: 'flex', alignItems: 'center', overflow: 'hidden' }}>
                  {props.legend}
                </div>
              )}
            </div>
          )}
          {/* 悬停小页签的比率口径（第一百八十轮，Eason）：discount=折扣率（vs RRP，
              缺省）；wow=周环比（vs 上一周期折后价）——由标题行「页签显示」开关控制 */}
          {!empty && (<>
          {/* DOM 刻度标签（8px；ECharts 值轴已隐藏）。第九十一轮：随齿轮「Y 刻度线」
              开关显隐（关 = 只留档位带）；绘图区网格提示线已移除（第九十轮）；
              分离面板 axisChrome=false 时标签/短横线由共享轴列承担 */}
          {showYTicks && tickRows.map((t) => (
            <Fragment key={`tk-${t.v}`}>
              {props.axisChrome !== false && (
                <div
                  className="tnum"
                  style={{
                    position: 'absolute',
                    // 刻度文字右对齐、叠画在档位区块背景上（区块右段）；第一百八十五轮
                    // 起字号取共享常量 Y_TICK_FONT=10（原 8px 过小不可读）
                    left: chrome.tickLeft,
                    top: Math.round(t.y) - 8,
                    width: chrome.tickWidth,
                    paddingRight: 3,
                    boxSizing: 'border-box',
                    textAlign: 'right',
                    fontSize: Y_TICK_FONT,
                    lineHeight: '16px',
                    color: color.mute,
                    pointerEvents: 'none',
                    zIndex: 2,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {t.text}
                </div>
              )}
              {/* 刻度短横线：画在轴区右外侧、与刻度文字/绘图区刻度位对齐，
                  表达「文字 ↔ 折线位置」关系 */}
              {props.axisChrome !== false && (
                <div
                  style={{
                    position: 'absolute',
                    left: chrome.dashLeft,
                    top: Math.round(t.y) - 0.5,
                    width: TICK_DASH_W,
                    height: 1,
                    background: color.hairlineStrong,
                    pointerEvents: 'none',
                    zIndex: 1,
                  }}
                />
              )}
            </Fragment>
          ))}
          {/* 断裂轴：压缩空白条 = 绘图区极浅灰带（暗示该段值域被隐藏）+ 上下虚线边，
              轴上为纵向省略号标注（第八轮：替代斜线符号） */}
          {geom.scale.breaks.map((b, i) => {
            const stripTop = geom.plotTop + b - BREAK_PX / 2;
            return (
              <div key={`brk-${i}`}>
                {/* 极浅灰带（zIndex 0 = 画在数据线之下，但断裂带内本就无数据线） */}
                <div
                  style={{
                    position: 'absolute',
                    left: geom.plotLeft,
                    top: Math.round(stripTop),
                    width: geom.plotWidth,
                    height: BREAK_PX,
                    background: color.canvasSoft2,
                    borderTop: `1px dashed ${color.hairlineStrong}`,
                    borderBottom: `1px dashed ${color.hairlineStrong}`,
                    opacity: 0.85,
                    pointerEvents: 'none',
                    zIndex: 0,
                  }}
                />
                {/* 轴上纵向省略号（⋮）：刻度列居中（「Y 轴自动压缩」关闭 = 不产生断轴，自然无符号）；
                    分离面板 axisChrome=false 时由共享轴列绘制。第一百八十二轮：悬停提示 +
                    role=img 明示「刻度非连续」，避免把压缩段读成连续坐标 */}
                {props.axisChrome !== false && (
                  <svg
                    width="14"
                    height="16"
                    viewBox="0 0 14 16"
                    role="img"
                    aria-label="刻度非连续：段与段之间的值域已压缩"
                    style={{
                      position: 'absolute',
                      left: (showYTicks ? chrome.dashLeft + TICK_DASH_W / 2 : chrome.tierWidth / 2) - 7,
                      top: geom.plotTop + b - 8,
                      pointerEvents: 'auto',
                      cursor: 'help',
                      zIndex: 2,
                    }}
                  >
                    <title>刻度非连续：段与段之间的值域已压缩</title>
                    {[3, 8, 13].map((cy) => (
                      <circle key={cy} cx="7" cy={cy} r="1.5" fill={color.hairlineStrong} />
                    ))}
                  </svg>
                )}
              </div>
            );
          })}
          {/* 价格档位带（梯子 + 顶部小标）：与分离轴列 SplitAxisColumn 共用 TierBand
              公共组件（2026-11-01 审计 P3 抽取，两处逐像素同款由构造保证）；
              showTierBand 关（本币/开关关/无轴区/空态）时 tierBoxes 为空、整带消失 */}
          {showTierBand && (
            <TierBand
              tierBoxes={tierBoxes}
              tierWidth={chrome.tierWidth}
              showYTicks={showYTicks}
              plotTop={geom?.plotTop ?? 0}
              boxZIndex={1}
            />
          )}
          {/* Y 轴上下限编辑器（A1 收口，2026-11-02）：已移驻常驻工具行（ChartToolbar
              左簇 YLimitInputs），图内不再挂载——原卡片撑起 126px 图顶带只占 63px 宽。 */}
          {/* 价格变化点（第三十五轮起；第四十二轮阈值齿轮可调、含上涨）：相较前一有值点
              |Δ|≥阈值的点下方 ↓/↑X% 徽标（Keepa「价格下降了 30%」画法）；聚焦降透明。
              第一百二十五轮：y 锚定主价口径（primaryPriceOf）——仅 RRP 视图贴 RRP 线；
              2026-12-04（审计 A-01）：变化率同样按主价口径比较 */}
          {geom &&
            series.map((s) =>
              s.points.map((pt, i) => {
                const chg = changeMarks.get(`${s.key}|${i}`);
                const v = primaryPriceOf(pt, priceTypes);
                if (chg == null || v == null || !isValueInScale(geom.scale, v)) return null;
                const down = chg < 0;
                const pct = changePctText(chg);
                // 整数与小数位都是 0（< 0.05%）→ 不出徽标（2026-12-04 审计 A-10：此前出「↑0%」）
                if (!pct) return null;
                const dim = litKeys != null && !litKeys.includes(s.key);
                return (
                  <span
                    key={`dp-${s.key}|${i}`}
                    title={`较前一有值点${down ? '下降' : '上涨'} ${pct}%`}
                    style={{
                      position: 'absolute',
                      // 左右缘钳制（2026-11-17 全量审视 M6：translateX(-50%) 下端点胶囊半宽越界；窄图 lo >= hi 防反转）
                      left: geom.plotWidth <= 88 ? geom.plotLeft + geom.plotWidth / 2 : Math.max(geom.plotLeft + 44, Math.min(xPxOf(geom, i), geom.plotLeft + geom.plotWidth - 44)),
                      top: yPxOf(geom, v) + 9,
                      transform: 'translateX(-50%)',
                      padding: '0 5px',
                      fontSize: 10,
                      lineHeight: '14px',
                      fontWeight: 700,
                      color: down ? color.attentionInk : color.link,
                      background: color.canvas,
                      // 描边与文字同一色系（审计 A-25：此前下降徽标文字琥珀、描边红）
                      border: `1px solid ${down ? color.attentionInk : color.link}`,
                      borderRadius: radius.pill,
                      pointerEvents: 'none',
                      zIndex: 8,
                      opacity: dim ? 0.15 : undefined,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {down ? '↓' : '↑'}
                    {pct}%
                  </span>
                );
              }),
            )}
          {/* 大促档期标志（第四十二轮窄条）：默认纯图标（名称悬停可见）；空间够
              （与相邻标志互不重叠、不越绘图区左右缘）时显示「图标 + 档期名」胶囊，
              放不下自动回落纯图标（第一百四十七轮，Eason） */}
          {promoBandsOn &&
            geom &&
            (() => {
              const items = promoBands
                .map((b) => {
                  const colW = geom.plotWidth / geom.n;
                  const bandLeft = geom.plotLeft + (b.startIdx + b.startFrac) * colW;
                  const bandRight = geom.plotLeft + (b.endIdx + b.endFrac) * colW;
                  return {
                    b,
                    mid: (bandLeft + bandRight) / 2,
                    bandW: Math.max(0, bandRight - bandLeft),
                  };
                })
                .sort((x, y) => x.mid - y.mid);
              const ICON_W = 16;
              const labelW = (name: string): number => ICON_W + 4 + measureText(name) * (10 / 13) + 12;
              let lastRight = -Infinity;
              return items.map(({ b, mid, bandW }, i) => {
                const lo = i === 0 ? geom.plotLeft - 16 : lastRight + 8;
                const hi = i + 1 < items.length ? items[i + 1].mid - 10 : geom.plotLeft + geom.plotWidth + 16;
                const w = labelW(b.name);
                const withLabel = mid - w / 2 >= lo && mid + w / 2 <= hi;
                lastRight = mid + (withLabel ? w / 2 : ICON_W / 2);
                const canQuickSelect = rulerOn && brushEnabled && !rangeActive && b.endIdx > b.startIdx && bandW >= 36;
                const promoSelected = false;
                return (
                  <Fragment key={`pm-${b.key}`}>
                    {canQuickSelect && (
                      <button
                        type="button"
                        data-testid="promo-band-select"
                        data-promo-key={b.key}
                        aria-pressed={promoSelected}
                        title={promoSelected ? `取消${b.name}框选` : `一键框选${b.name}（${b.dateText}）`}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onBrushChange?.(promoSelected ? null : [b.startIdx, b.endIdx], true);
                        }}
                        style={{
                          position: 'absolute',
                          left: mid,
                          top: geom.plotTop + 4,
                          transform: 'translateX(-50%)',
                          zIndex: 10,
                          pointerEvents: 'auto',
                          maxWidth: Math.max(32, bandW - 6),
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          height: 18,
                          padding: '0 6px',
                          borderRadius: radius.pill,
                          border: `1px solid ${promoSelected ? selectAccent : 'rgba(235, 87, 87, 0.35)'}`,
                          background: promoSelected ? selectSoft : 'rgba(255, 255, 255, 0.92)',
                          color: promoSelected ? selectSoftInk : color.attentionInk,
                          fontSize: 10,
                          lineHeight: '16px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {b.shortName || b.name}
                      </button>
                    )}
                    <div
                      style={{
                        position: 'absolute',
                        left: mid,
                        // 专用行（第四十七轮）：轴标签 margin 22 下推，图标带 +4~18 独占；
                        // 第110轮：小图自带时间轴标签（占 +7~19）→ 档期标志下移让位（+24~38，
                        // 仍在 GRID.bottom=40 留白内）。第196轮整改5：量带开启时整体下移到量带之下
                        top: geom.plotTop + geom.plotHeight + volBandH + (props.showXLabels ? 24 : 4),
                        transform: 'translateX(-50%)',
                        zIndex: 9,
                      }}
                    >
                      <PromoMarkerPopover band={b}>
                        <button
                          type="button"
                          aria-label={`${b.name} ${b.dateText}，点击看档期详情`}
                          title={`${b.name} ${b.dateText} · 点击看档期详情`}
                          onClick={(e) => e.stopPropagation()}
                          className="lpl-hit"
                          style={{
                            position: 'relative',
                            pointerEvents: 'auto',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            height: 16,
                            padding: withLabel ? '0 7px 0 5px' : '0 2px',
                            borderRadius: radius.pill,
                            border: withLabel ? '1px solid rgba(180, 83, 9, 0.3)' : undefined,
                            background: withLabel ? color.canvas : undefined,
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <TagOutlined style={{ fontSize: withLabel ? 10 : 12, color: color.attentionInk }} />
                          {withLabel && (
                            <span style={{ fontSize: 10, lineHeight: '12px', color: color.attentionInk, fontWeight: 500 }}>{b.name}</span>
                          )}
                        </button>
                      </PromoMarkerPopover>
                    </div>
                  </Fragment>
                );
              });
            })()}
          {/* 预警事件周小标签（第一百九十轮）：贴焦点带顶缘居中；带内放不下时不出
              （与大促标志「放不下回落纯图标」同一克制的兜底策略），蓝带自身仍在 */}
          {geom && focusBand != null && focusBand.startIdx >= 0 && focusBand.endIdx < geom.n && (() => {
            const bw = geom.plotWidth / geom.n;
            const mid = geom.plotLeft + ((focusBand.startIdx + focusBand.endIdx + 1) / 2) * bw;
            const labelW = measureText(FOCUS_BAND_LABEL) * (10 / 13) + 12;
            const bandW = bw * (focusBand.endIdx - focusBand.startIdx + 1);
            if (bandW < labelW + 8) return null;
            return (
              <span
                style={{
                  position: 'absolute',
                  left: mid,
                  top: geom.plotTop + 2,
                  transform: 'translateX(-50%)',
                  zIndex: 8,
                  pointerEvents: 'none',
                  padding: '0 6px',
                  fontSize: 10,
                  lineHeight: '14px',
                  fontWeight: 600,
                  color: color.link,
                  background: color.canvas,
                  border: '1px solid rgba(0, 112, 243, 0.35)',
                  borderRadius: radius.pill,
                  whiteSpace: 'nowrap',
                }}
              >
                {FOCUS_BAND_LABEL}
              </span>
            );
          })()}
          {/* 悬停明细（第三十五轮，Keepa 式）：时间 + 各产品折后价。
              第一百一十三轮（评审）：取数列 tipIdx = 本图悬停列 ?? 外部联动列。
              第一百一十四轮（评审）：tipBox 模式（量价看板）不画浮层——同一份明细
              内容改渲在图下方居中预留框（无悬停显灰色斜体提示），不再遮挡图面 */}
          {(() => {
            if (!geom) return null;
            if (!tipBandOn && (tipIdx == null || tipIdx >= geom.n)) return null;
            // 小图模式（第六轮 E9）：不渲染悬停浮卡（极端窄图放不下卡片、数字堆叠难读）——
            // 鼠标移入时在绘图区内出一枚 11px mute 小提示，明细改去全屏 / 下方明细表看
            if (!tipBandOn && narrowMode && tipIdx != null && tipIdx < geom.n) {
              return (
                <div
                  data-testid="tip-narrow-hint"
                  style={{
                    position: 'absolute',
                    left: geom.plotLeft,
                    top: geom.plotTop,
                    width: geom.plotWidth,
                    height: geom.plotHeight,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    pointerEvents: 'none',
                    zIndex: 20,
                  }}
                >
                  <span
                    style={{
                      fontSize: 11,
                      lineHeight: '16px',
                      color: color.mute,
                      background: color.canvas,
                      border: `1px solid ${color.hairline}`,
                      borderRadius: radius.control,
                      padding: '3px 10px',
                      maxWidth: '92%',
                      textAlign: 'center',
                    }}
                  >
                    窗口较窄：请在电脑端全屏查看明细，或在下方明细表查看
                  </span>
                </div>
              );
            }
            // 2026-12-10 上下明细合一 + 区间冻结悬停：固定卡位（顶部或底部）框选有效区间后始终显示区间摘要，
            // 不再因鼠标移入绘图区切回单周数值变动。
            if (mergeRangeInTopBand && rangeSummaryModel) {
              const mode = props.rangeMode ?? 'extreme';
              const canSelectRow = rangeSummaryModel.rows.length >= 2 && props.rangeRuler !== false;
              const stopRangeEvt = (e: { stopPropagation: () => void }) => e.stopPropagation();
              const pctColLabel = mode === 'trend' ? '涨跌幅' : '极差幅度';
              const absColLabel = mode === 'trend' ? '涨跌额' : '极差额';
              const absFontSize = tipBandBottomOn ? 12 : 11;
              const absColW = Math.max(
                56,
                ...rangeSummaryModel.rows.map((r) => Math.ceil(measureAt(r.absText, absFontSize, 400)) + 8),
              );
              const hasSummaryRows = rangeSummaryModel.rows.length > 0;
              const rangeCardInner = (
                <div
                  data-testid="range-summary-card"
                  data-side={tipBandBottomOn ? 'below' : 'top'}
                  style={{ display: 'flex', flexDirection: 'column', height: tipBandBottomOn ? 'auto' : '100%', minHeight: 0 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: tipBandBottomOn ? 4 : 2, flexShrink: 0, flexWrap: 'wrap' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
                      <span data-testid="range-summary-title" className="tnum" style={{ fontSize: tipBandBottomOn ? 12 : 11, lineHeight: `${TIP_BAND_HEAD_LH}px`, fontWeight: 600, color: color.ink, whiteSpace: 'nowrap' }}>
                        {activeRangeText}
                      </span>
                      {props.onRangeMode && (
                        <span
                          role="group"
                          aria-label="区间读数方式"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 2,
                            padding: 2,
                            background: color.canvasSoft,
                            border: `1px solid ${color.hairline}`,
                            borderRadius: radius.control,
                            flexShrink: 0,
                          }}
                        >
                          {(['extreme', 'trend'] as const).map((k) => {
                            const on = mode === k;
                            return (
                              <button
                                key={k}
                                type="button"
                                aria-pressed={on}
                                title={RANGE_MODE_HINT[k]}
                                onClick={() => props.onRangeMode?.(k)}
                                style={{
                                  height: tipBandBottomOn ? 20 : 17,
                                  padding: tipBandBottomOn ? '0 8px' : '0 6px',
                                  border: 'none',
                                  borderRadius: 4,
                                  fontFamily: font.family,
                                  fontSize: 11,
                                  lineHeight: tipBandBottomOn ? '20px' : '17px',
                                  fontWeight: on ? 600 : 500,
                                  color: on ? selectSoftInk : color.mute,
                                  background: on ? selectSoft : 'transparent',
                                  cursor: 'pointer',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {RANGE_MODE_LABEL[k]}
                              </button>
                            );
                          })}
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label="清除区间选择"
                        title="清除区间选择（Esc）"
                        className="lpl-hit"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          props.onBrushChange?.(null, true);
                        }}
                        style={{
                          position: 'relative',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: 18,
                          height: 18,
                          padding: 0,
                          border: 'none',
                          borderRadius: '50%',
                          background: 'transparent',
                          color: color.mute,
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        <CloseOutlined style={{ fontSize: 10 }} />
                      </button>
                    </div>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      {props.rangeSyncAction}
                      <span className="tnum" style={{ fontSize: tipBandBottomOn ? 12 : 11, lineHeight: `${TIP_BAND_HEAD_LH}px`, color: color.mute, flexShrink: 0 }}>
                        {curCodeOf(currency)}
                      </span>
                    </span>
                  </div>
                  {hasSummaryRows ? (
                    <>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          fontSize: tipBandBottomOn ? 11 : 10,
                          lineHeight: '14px',
                          fontWeight: 600,
                          color: color.ink,
                          paddingBottom: 2,
                          borderBottom: `1px solid ${color.hairlineStrong}`,
                          flexShrink: 0,
                        }}
                      >
                        <span style={{ width: 8, flexShrink: 0 }} />
                        <span style={{ flex: '1 1 0', minWidth: 0 }}>产品</span>
                        <span style={{ width: 58, textAlign: 'right', flexShrink: 0, whiteSpace: 'nowrap' }}>{pctColLabel}</span>
                        <span style={{ width: absColW, textAlign: 'right', flexShrink: 0, whiteSpace: 'nowrap' }}>{absColLabel}</span>
                      </div>
                      <div
                        className={tipBandBottomOn ? undefined : 'lpl-tier-scroll'}
                        style={{
                          flex: tipBandBottomOn ? '0 0 auto' : '1 1 0',
                          minHeight: 0,
                          overflowY: tipBandBottomOn ? 'visible' : 'auto',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: tipBandBottomOn ? 2 : 0,
                          paddingTop: 2,
                        }}
                      >
                        {rangeSummaryModel.rows.map((row) => {
                          const tone = row.flat
                            ? { bg: color.canvasSoft2, fg: color.mute, fw: 500 }
                            : row.dir === 1
                              ? { bg: selectSoft, fg: selectSoftInk, fw: 600 }
                              : { bg: color.warningSoft, fg: color.attentionInk, fw: 600 };
                          const isActive = canSelectRow && row.active;
                          const inner = (
                            <>
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, flex: '1 1 0' }}>
                                <BrandDot brand={row.brand} />
                                <span
                                  className={tipBandBottomOn ? undefined : 'lpl-ellipsis'}
                                  title={row.label}
                                  style={{
                                    fontSize: tipBandBottomOn ? 12 : 11,
                                    lineHeight: tipBandBottomOn ? '18px' : '15px',
                                    fontWeight: isActive ? 600 : 400,
                                    color: color.ink,
                                    whiteSpace: tipBandBottomOn ? 'normal' : undefined,
                                    wordBreak: tipBandBottomOn ? 'break-word' : undefined,
                                  }}
                                >
                                  {row.label}
                                </span>
                              </span>
                              <span className="tnum" style={{ width: 58, display: 'inline-flex', justifyContent: 'flex-end', flexShrink: 0 }}>
                                <span
                                  style={{
                                    fontSize: tipBandBottomOn ? 11 : 10,
                                    lineHeight: '15px',
                                    padding: '0 5px',
                                    borderRadius: radius.control,
                                    background: tone.bg,
                                    color: tone.fg,
                                    fontWeight: tone.fw,
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {row.pctText}
                                </span>
                              </span>
                              <span
                                className="tnum"
                                style={{
                                  width: absColW,
                                  textAlign: 'right',
                                  fontSize: tipBandBottomOn ? 12 : 11,
                                  lineHeight: tipBandBottomOn ? '18px' : '15px',
                                  color: row.flat ? color.mute : color.body,
                                  whiteSpace: 'nowrap',
                                  flexShrink: 0,
                                }}
                              >
                                {row.absText}
                              </span>
                            </>
                          );
                          const baseStyle: CSSProperties = {
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            minHeight: tipBandBottomOn ? 19 : 16,
                            padding: tipBandBottomOn ? '1px 3px' : '0 2px',
                            borderRadius: radius.control,
                            background: isActive ? selectSoft : 'transparent',
                            boxShadow: isActive ? `inset 0 0 0 1px ${selectAccent}` : undefined,
                            textAlign: 'left',
                            flexShrink: 0,
                          };
                          if (!canSelectRow) {
                            return (
                              <div
                                key={row.key}
                                data-testid="range-summary-row"
                                data-series-key={row.key}
                                data-active="0"
                                onMouseEnter={() => setHoverNameKey(row.key)}
                                onMouseLeave={() => setHoverNameKey(null)}
                                style={baseStyle}
                              >
                                {inner}
                              </div>
                            );
                          }
                          return (
                            <button
                              key={row.key}
                              type="button"
                              data-testid="range-summary-row"
                              data-series-key={row.key}
                              data-active={isActive ? '1' : '0'}
                              title={`点击切换量尺基准为 ${row.label}`}
                              onClick={() => setActiveRulerKey(row.key)}
                              onMouseEnter={() => setHoverNameKey(row.key)}
                              onMouseLeave={() => setHoverNameKey(null)}
                              style={{ ...baseStyle, width: '100%', border: 'none', cursor: 'pointer', font: 'inherit' }}
                            >
                              {inner}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <div
                      data-testid="range-summary-empty"
                      style={{
                        fontSize: tipBandBottomOn ? 12 : 11,
                        lineHeight: '18px',
                        color: color.mute,
                        padding: '4px 2px 2px',
                      }}
                    >
                      所选区间有效价格不足 2 期
                    </div>
                  )}
                </div>
              );
              const rangeCardShellStyle: CSSProperties = {
                position: 'relative',
                boxSizing: 'border-box',
                width: '100%',
                height: tipBandBottomOn ? 'auto' : tipCardH,
                display: 'flex',
                flexDirection: 'column',
                overflow: tipBandBottomOn ? 'visible' : 'hidden',
                background: color.canvas,
                border: `1px solid ${rangeRuler.bandEdge}`,
                borderRadius: radius.card,
                padding: tipBandBottomOn ? '6px 10px 7px' : TIP_BAND_CARD_PAD,
                fontSize: 11,
                pointerEvents: 'auto',
              };
              const rangeCardEl = (
                <div
                  data-testid={tipBandBottomOn ? 'tip-bottom-card' : 'tip-top-card'}
                  data-mode="range"
                  onMouseDown={stopRangeEvt}
                  onMouseMove={stopRangeEvt}
                  onClick={stopRangeEvt}
                  onPointerMove={stopRangeEvt}
                  onMouseEnter={(e) => {
                    e.stopPropagation();
                    setSummaryHover(true);
                    clearHover();
                  }}
                  onMouseLeave={(e) => {
                    e.stopPropagation();
                    setSummaryHover(false);
                    setHoverNameKey(null);
                  }}
                  style={rangeCardShellStyle}
                >
                  {rangeCardInner}
                </div>
              );
              if (tipBandBottomOn) {
                bottomBandNode = (
                  <div
                    data-testid="tip-bottom-band"
                    data-mode="range"
                    style={{ width: '100%', padding: '2px 0 8px', boxSizing: 'border-box', flexShrink: 0 }}
                  >
                    {rangeCardEl}
                  </div>
                );
                return null;
              }
              return (
                <div
                  data-testid="tip-top-band"
                  data-mode="range"
                  style={{ position: 'absolute', top: 0, left: 0, right: 0, height: tipTopBandH, zIndex: 20, pointerEvents: 'none' }}
                >
                  {rangeCardEl}
                </div>
              );
            }
            // 列顶/底部带（58-A + 2026-12-11 单周双击固定）：若双击固定了单周，则卡片恒停在该周；
            // 否则未悬停 = 窗口内最新一桶，悬停 = 悬停列（或外部联动列）
            const singlePinnedIdx =
              rangeActive && rangeLo === rangeHi && brushDragRef.current?.moved !== true ? rangeLo : null;
            const ti = tipBandOn
              ? (singlePinnedIdx != null ? singlePinnedIdx : tipIdx != null && tipIdx < geom.n ? tipIdx : geom.n - 1)
              : tipIdx!;
            // 「缺周沿用」（2026-11-28）：该周缺采但被沿用上一周价格 → 行照出（价格 = 上一周）
            // 并标「沿用」；沿用值不是实采，不参与环比 / 折扣率 / 价差等派生读数；
            // 列顶带模式下有采数/沿用数在前按价格降序，同列内当周缺采款附在末尾标灰「—」，避免列顶卡平白少行留白
            type TipRowItem = { s: (typeof series)[number]; v: number | null; carried: boolean; absent: boolean };
            const pricedRows: TipRowItem[] = [];
            const absentRows: TipRowItem[] = [];
            for (const s of series) {
              const v = primaryPriceOf(s.points[ti], priceTypes);
              if (v != null) {
                pricedRows.push({ s, v, carried: false, absent: false });
                continue;
              }
              if (carriedBySeries.get(s.key)?.has(ti)) {
                const held = effectivePointPriceOf(s, ti, priceTypes, carryEffective)
                  ?? (ti > 0 ? primaryPriceOf(s.points[ti - 1], priceTypes) : null);
                if (held != null) {
                  pricedRows.push({ s, v: held, carried: true, absent: false });
                  continue;
                }
              }
              if (tipBandOn) absentRows.push({ s, v: null, carried: false, absent: true });
            }
            let bandOverflow = 0;
            if (tipBandOn) pricedRows.sort((a, b) => (b.v ?? 0) - (a.v ?? 0));
            const rows: TipRowItem[] = tipBandOn && pricedRows.length > 0 ? [...pricedRows, ...absentRows] : pricedRows;
            // 列顶带：列内产品按价格从高到低排（Eason 58-A）；超出带高的行截掉并提示款数。
            // 2026-12-04：行数预算按「折行后的行」记（bandPlan.lines）——窄列里长名一个产品占
            // 2～3 行，只数产品个数会让最后一个产品被卡片下沿裁掉半截
            // 仅顶部固定带受限于带高才做行数截断；图下方固定卡完整展示全部系列不隐藏
            if (tipBandTopOn && rows.length > 0) {
              const linesOf = bandPlan ? new Map(series.map((s, i) => [s.key, bandPlan.lines[i]] as const)) : null;
              let used = 0;
              let keep = 0;
              for (const r of rows) {
                const ln = linesOf?.get(r.s.key) ?? 1;
                if (keep > 0 && used + ln > tipBandRows) break; // 第一行无论如何保留（预算再小也不出空卡）
                used += ln;
                keep += 1;
              }
              if (keep < rows.length) {
                bandOverflow = rows.length - keep;
                rows.length = keep;
              }
            }
            // tipBox 模式悬停列无采数（如后上市产品悬停到上市前时间）：框内出日期 +
            // 灰字说明，不回落「请鼠标移入」提示（鼠标确已在图上）
            if (tipBoxOn && rows.length === 0) {
              return (
                <div
                  style={{
                    position: 'absolute',
                    top: tipBandTop,
                    left: 0,
                    right: 0,
                    height: tipBandH,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    pointerEvents: 'none',
                    zIndex: 20,
                  }}
                >
                  <div
                    style={{
                      minWidth: 240,
                      maxWidth: '86%',
                      padding: '7px 14px',
                      background: color.canvas,
                      border: `1px solid ${color.hairline}`,
                      borderRadius: radius.card,
                      fontSize: 12,
                      color: color.body,
                    }}
                  >
                    <span style={{ fontWeight: 600, color: color.ink }}>
                      {fmt_hoverDate(granularity, series[0]?.points[ti]?.xLabel ?? '')}
                    </span>
                    <span style={{ marginLeft: 10, color: color.mute }}>该时间无采集价格</span>
                  </div>
                </div>
              );
            }
            if (rows.length === 0 && !tipBandOn) return null;
            if (rows.length === 0) {
              const emptyCard = (
                <div
                  data-testid={tipBandBottomOn ? 'tip-bottom-card' : 'tip-top-card'}
                  data-pinned={singlePinnedIdx != null ? 'true' : undefined}
                  style={{
                    position: 'relative',
                    boxSizing: 'border-box',
                    width: '100%',
                    height: tipBandBottomOn ? 'auto' : tipCardH,
                    overflow: tipBandBottomOn ? 'visible' : 'hidden',
                    background: color.canvas,
                    border: `1px solid ${(tipIdx != null || singlePinnedIdx != null) ? 'rgba(0, 112, 243, 0.45)' : color.hairline}`,
                    borderRadius: radius.card,
                    padding: tipBandBottomOn ? '6px 10px 7px' : TIP_BAND_CARD_PAD,
                    transition: 'border-color 160ms ease',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 2 }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', fontSize: 11, lineHeight: `${TIP_BAND_HEAD_LH}px`, fontWeight: 600, color: color.ink, whiteSpace: 'nowrap' }}>
                      {granularity === 'week' && <span style={{ marginRight: 6, whiteSpace: 'nowrap' }}>{rangeBucketLabel('week', series[0]?.points[ti]?.bucketId ?? '')} ·</span>}
                      {fmt_hoverDate(granularity, series[0]?.points[ti]?.xLabel ?? '')}
                      {singlePinnedIdx != null && (
                        <button
                          type="button"
                          data-testid="tip-unpin-btn"
                          aria-label="取消固定该周期"
                          title="点击取消固定（或在图面空白处单击 / 按 Esc）"
                          onClick={() => props.onBrushChange?.(null, true)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            padding: '0 6px',
                            height: 18,
                            fontSize: 11,
                            lineHeight: '16px',
                            fontWeight: 500,
                            color: selectSoftInk,
                            background: selectSoft,
                            border: 'none',
                            borderRadius: radius.pill,
                            cursor: 'pointer',
                            marginLeft: 6,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <span>已固定</span>
                          <CloseOutlined style={{ fontSize: 8 }} />
                        </button>
                      )}
                    </div>
                    <span className="tnum" style={{ fontSize: 11, color: color.mute, flexShrink: 0 }}>{curCodeOf(currency)}</span>
                  </div>
                  <div style={{ fontSize: 11, color: color.mute }}>该时间无采集价格</div>
                </div>
              );
              if (tipBandBottomOn) {
                bottomBandNode = (
                  <div data-testid="tip-bottom-band" data-live={tipIdx != null ? 'true' : undefined} style={{ width: '100%', padding: '2px 0 8px', boxSizing: 'border-box', flexShrink: 0 }}>
                    {emptyCard}
                  </div>
                );
                return null;
              }
              return (
                <div data-testid="tip-top-band" data-live={tipIdx != null ? 'true' : undefined} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: tipTopBandH, zIndex: 20, pointerEvents: 'none' }}>
                  {emptyCard}
                </div>
              );
            }
            // 第一百一十三轮：量价看板传入的该列销量（与 points 同下标）；null = 不出销量行。
            // 第196轮整改5：销量行只在 tipBox 模式（量价看板预留框）出现——价格走势页的
            // volumes 现兼作量层数据源，量层开启时悬停卡仍保持五列（量层已有右轴刻度，
            // Eason 口径：卡片不膨胀），销量数字由右轴承载
            // 销量行跟随量层当前归属候选（effVolumes）——props.volumes 是首候选
            // 原始序列，候选切换后这里会错列（2026-11-16 审视修复）
            const volVal = tipBoxOn ? (effVolumes?.[ti] ?? null) : null;
            // 成本细线开着时，主卡多一行当月成本（模拟）
            const costVal = props.costs?.[ti] ?? null;
            const costDot = costVal != null && !tipBoxOn && isValueInScale(geom.scale, costVal) ? (
              <span
                aria-hidden
                style={{
                  position: 'absolute',
                  left: xPxOf(geom, ti) - 3.5,
                  top: yPxOf(geom, costVal) - 3.5,
                  width: 7,
                  height: 7,
                  boxSizing: 'border-box',
                  borderRadius: '50%',
                  border: `1.4px solid ${costColor}`,
                  background: color.canvas,
                  pointerEvents: 'none',
                  zIndex: 19,
                }}
              />
            ) : null;
            // 第四十八轮：有 offer 的系列在价格行下附权益行；第五十轮改结构化三字段
            // （折扣/分期/赠品 各占一行，只出有值的字段），随「offer 权益」开关整体显隐
            const offerRows = rows.map((r) =>
              !r.absent && props.enableOffer ? offerLineItems(r.s.points[ti]?.offer) : [],
            );
            const nOfferLines = offerRows.reduce((acc, l) => acc + l.length, 0);
            // 第六十一轮：浮窗宽度随内容动态适配——三列各取本列最宽数值，间距收紧
            //（gap 6），不再用固定 324 留白。第一百八十四轮：列宽换算成 px 供表头
            // 与数据行共用（ch 随字号变化，10px 表头与 13/14px 数值同 ch 数不同宽 =
            // 此前表头与列错位的根因），表头与数值一律列内居中
            // 2026-11-10 审计修：RRP/折后价是钱数读数，改用 formatPrice（与图下明细表
            // 同口径）；2026-11-17（Eason）：小卡片金额去货币符号 → moneyPlain（纯数，
            // 明细表同口径），币种缩写进表头括号；列宽同时容纳表头文字与数值。
            // 图上点标/量尺的 fmtInt 裸数惯例不变（helpers.fmtInt 注释明示的图表惯例）
            const cur = curCodeOf(currency);
            const priceCh = Math.max(1, ...rows.map((r) => (r.v != null ? moneyPlain(Math.round(r.v), currency).length : 0)));
            const rrpCh = Math.max(
              2,
              ...rows.map((r) => {
                if (r.absent) return 0;
                const rr = r.s.points[ti]?.rrp;
                return rr != null ? moneyPlain(Math.round(rr), currency).length : 0;
              }),
            );
            // 第六轮 E3：列标题去括号币种（币种在卡头右上角）；数字统一到与产品名同字号
            //（带内 11 / 浮卡 12）→ 数值列宽按 12px tabular（≈0.6em）估
            const rrpHeader = 'RRP';
            const priceHeader = '折后价';
            // 列顶带（2026-12-04）：列宽用行数精算的同一份（窗口内最宽读数定宽、不随悬停周变）——
            // 渲染出来的名称可用宽与估算折行时用的严格相等，不多留白也不截名
            // 仅勾 RRP 时不出「折后价」列（2026-12-04 审计 A-01）：主价就是 RRP，这一列与 RRP 列同数；
            // 环比 / 价差按主价（RRP）算，与卡面数字同一口径
            const showPriceCol = priceTypes.discounted;
            const priceName = showPriceCol ? priceHeader : rrpHeader;
            const priceW = showPriceCol ? (bandPlan?.priceW ?? Math.max(Math.round(priceCh * 7.4) + 8, tipHeaderWOf(priceHeader))) : 0; // 数值 12px tabular
            const rrpW = bandPlan?.rrpW ?? Math.max(30, Math.round(rrpCh * 7.4) + 8, tipHeaderWOf(rrpHeader));
            const periodRatioLabel =
              granularity === 'month' ? '月环比' : granularity === 'quarter' ? '季环比' : '周环比';
            const rateLabel = props.tipMode === 'discount' ? '折扣率' : periodRatioLabel;
            // 环比基线 = 上一有价点（跳过缺价列；与 buildChangeMarks 的基线链同口径——
            // 否则悬停卡与图上 ↓/↑ 变化徽标的读数互相矛盾）
            const prevPriceOf = (row: (typeof series)[number]): number | null => {
              for (let i = ti - 1; i >= 0; i--) {
                const pt = row.points[i];
                const v = primaryPriceOf(pt, priceTypes);
                if (v != null) return v;
              }
              return null;
            };
            const rateValues = rows.map(({ s, v, carried, absent }) => {
              if (carried || absent) return '';
              const pt = s.points[ti];
              if (props.tipMode === 'discount') {
                const disc = priceTypes.discounted && pt?.price != null && pt?.rrp != null && pt.rrp > 0 ? pt.price / pt.rrp - 1 : null;
                if (disc == null) return '';
                const pct = Math.round(Math.abs(disc) * 100);
                return pct === 0 ? '0%' : `${disc < 0 ? '−' : '+'}${pct}%`;
              }
              const prevV = prevPriceOf(s);
              const wow = prevV != null && prevV > 0 && v != null ? v / prevV - 1 : null;
              return wow == null ? '' : fmtSignedPct(wow);
            });
            const rateW = bandPlan?.rateW ?? rateColWidth(rateLabel, rateValues);
            // 第196轮整改1（价差列，Eason）：基准 = tipDiffBaseKey 指定的主分析产品
            // （index 层合并图传第一组主品、分离面板传各卡主品）；口径/格式/舍入与
            // TrendTables 宽表价差区完全同源——同一 helpers.diffPct(对比.price, 主品.price)，
            // 主品行留空、任一侧缺价或主品价 ≤ 0 显「—」（hairlineStrong 同明细表空格）。
            // 仅当图上还有对比行时出列（全部为主品 = 与宽表 hasDiff=false 同语义，不出）
            const diffBase =
              props.tipDiffBaseKey != null
                ? series.find((s) => seriesKeyMatches(s.key, props.tipDiffBaseKey!)) ?? null
                : null;
            const showDiffCol = diffBase != null && rows.some((r) => !r.absent && r.s.key !== diffBase.key);
            const diffCellOf = (s: (typeof series)[number]): { text: string; color: string } | null => {
              if (!diffBase || s.key === diffBase.key) return null; // 主品行留空（基准）
              // 主价口径（A-01）：仅勾 RRP 时此前仍按用户看不到的折后价算，与卡面数字对不上
              const pa = primaryPriceOf(s.points[ti], priceTypes);
              const pb = primaryPriceOf(diffBase.points[ti], priceTypes);
              if (pa == null || pb == null) return { text: '—', color: color.hairlineStrong };
              const d = diffPct(pa, pb);
              if (!d) return { text: '—', color: color.hairlineStrong };
              // 着色与明细表同口径（对齐 DESIGN.md）：行更贵（相对基准有利）蓝 / 更便宜（基准更贵）红 / 平 ±0.0% 中性
              return { text: d.text, color: d.text.startsWith('±') ? color.body : d.tone === 'rich' ? color.link : color.error };
            };
            const diffTexts = rows.map(({ s }) => diffCellOf(s)?.text ?? '');
            const diffW = rateColWidth('价差', diffTexts);
            // 2026-11-10 审计修：基准（我司）当周无价 → 它不在 rows（主列过滤有价行）、
            // 价差列全「—」，用户无从得知原因。置位后卡内出 12px mute 说明行；有数据不出
            const baseAbsent = showDiffCol && diffBase != null && primaryPriceOf(diffBase.points[ti], priceTypes) == null;
            // 列顶带（58-A）：窄顶带字号 11；底部固定卡与浮卡（2026-12-10 统一底部卡片）统一 12px，
            // 数字与产品名同字号（第六轮 E3），行高 18。
            const FS_ROW = tipBandTopOn ? 11 : 12;
            const ROW_LH = 18;
            const FS_NUM = tipBandTopOn ? 11 : 12;
            const FS_PRICE = tipBandTopOn ? 11 : 12;
            const FS_TITLE = tipBandTopOn ? 11 : 12;
            const FS_HEAD = 11;
            // ---- 列间竖线（2026-12-02 Eason：RRP / 折后价 / 周环比之间的分界线要连贯，表头和数据之间
            //      加一行分界线）：竖线不再逐行画短段（行高随折行变化时断开），改为在「表头 + 数据行」
            //      外包一层相对定位容器，竖线 absolute 自表头顶贯通到最后一行底；位置按列宽自右缘推算
            //      （…[RRP] gap 线 gap [折后价] gap 线 gap [周环比]（gap 线 gap [价差])）。行内的 1px
            //      占位 span 只管留位（透明） ----
            const GAP = 6;
            const diffZone = showDiffCol ? diffW + GAP + 1 + GAP : 0;
            const ruleRights = [diffZone + rateW + GAP];
            if (showPriceCol) ruleRights.push(diffZone + rateW + priceW + 2 * GAP + 1 + GAP);
            if (showDiffCol) ruleRights.push(diffW + GAP);
            /** 数值区总宽（右缘到 RRP 列左缘）：权益附行只写到数值区左边，不压竖线 */
            const numericZoneW = diffZone + rateW + (showPriceCol ? priceW + 2 * GAP + 1 : 0) + 2 * GAP + 1 + rrpW;
            const RULE_SPACER: CSSProperties = { width: 1, background: 'transparent', flexShrink: 0 };
            const headerRow = (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: tipBandOn ? 2 : 3 }}>
                <div style={{ display: 'inline-flex', alignItems: 'center', fontSize: FS_TITLE, lineHeight: tipBandOn ? `${TIP_BAND_HEAD_LH}px` : undefined, fontWeight: 600, color: color.ink, whiteSpace: 'nowrap' }}>
                  {/* 2026-11-10 审计修：周粒度卡头补双标识「2026W35 · 08-26」。
                      2026-11-17（Eason）：两段字体/颜色/字号统一——周 ID 不再走等宽
                      mute 差异化，与右侧日期同 ink 600 同字号（读感为一句话标题） */}
                  {granularity === 'week' && (
                    <span style={{ marginRight: 6, whiteSpace: 'nowrap' }}>
                      {rangeBucketLabel('week', series[0]?.points[ti]?.bucketId ?? '')}
                      {' ·'}
                    </span>
                  )}
                  {fmt_hoverDate(granularity, series[0]?.points[ti]?.xLabel ?? '')}
                  {singlePinnedIdx != null && tipBandBottomOn && (
                    <button
                      type="button"
                      data-testid="tip-unpin-btn"
                      aria-label="取消固定该周期"
                      title="点击取消固定（或在图面空白处单击 / 按 Esc）"
                      onClick={() => props.onBrushChange?.(null, true)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                        padding: '0 6px',
                        height: 18,
                        fontSize: 11,
                        lineHeight: '16px',
                        fontWeight: 500,
                        color: selectSoftInk,
                        background: selectSoft,
                        border: 'none',
                        borderRadius: radius.pill,
                        cursor: 'pointer',
                        marginLeft: 6,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span>已固定</span>
                      <CloseOutlined style={{ fontSize: 8 }} />
                    </button>
                  )}
                </div>
                <span className="tnum" style={{ fontSize: FS_TITLE, lineHeight: tipBandOn ? `${TIP_BAND_HEAD_LH}px` : undefined, color: color.mute, flexShrink: 0 }}>{cur}</span>
              </div>
            );
            const tableContent = (
              <>
                <div data-testid="tip-table" style={{ position: 'relative' }}>
                  {ruleRights.map((r) => (
                    <span aria-hidden key={r} style={{ position: 'absolute', top: 0, bottom: 0, right: r, width: 1, background: color.hairlineStrong, pointerEvents: 'none' }} />
                  ))}
                {/* 列标题行（第一百八十轮立完整表头；第一百八十四轮，Eason：列序改
                    RRP → 折后价 → 周环比|折扣率，表头与数据列同宽同居中）。
                    第一百八十八轮（Eason）：标题改墨色、与数据行紧贴，列间竖线
                    满行高——表头(13)接数据行(20)首尾相续成一条贯穿线，不再断线 */}
                {/* 第六轮 E4：数值列（RRP / 折后价 / 周环比 / 价差）全部右对齐（表头同列
                    右对齐、列间竖线保留）——数字与表头沿同一右缘对齐，扫读更快 */}
                {/* 2026-12-02 Eason：表头与数据之间加一行分界线 */}
                <div style={{ display: 'flex', alignItems: 'center', gap: GAP, fontSize: FS_HEAD, lineHeight: `${FS_HEAD + 3}px`, fontWeight: 600, color: color.ink, paddingBottom: 2, borderBottom: `1px solid ${color.hairlineStrong}`, position: 'relative' }}>
                  <span style={{ width: 8, flexShrink: 0 }} />
                  <span style={{ flex: '1 1 0', minWidth: 0 }}>产品</span>
                  <span className="tnum" style={{ width: rrpW, textAlign: 'right', flexShrink: 0, whiteSpace: 'nowrap' }}>{rrpHeader}</span>
                  {showPriceCol && (
                    <>
                      <span aria-hidden style={RULE_SPACER} />
                      <span className="tnum" style={{ width: priceW, textAlign: 'right', flexShrink: 0, whiteSpace: 'nowrap' }}>{priceHeader}</span>
                    </>
                  )}
                  <span aria-hidden style={RULE_SPACER} />
                  <span style={{ width: rateW, textAlign: 'right', flexShrink: 0, whiteSpace: 'nowrap' }}>
                    {rateLabel}
                  </span>
                  {/* 价差列（第196轮整改1）：列间竖线/表头样式沿悬停卡既有语言
                      （188 轮收口：表头与数据行逐元素 x 对齐、竖线满行高） */}
                  {showDiffCol && (
                    <>
                      <span aria-hidden style={RULE_SPACER} />
                      <span
                        className="tnum"
                        title={`相对主分析产品的价差 =（对比${priceName} − 主品${priceName}）/ 主品${priceName}`}
                        style={{ width: diffW, textAlign: 'right', flexShrink: 0, whiteSpace: 'nowrap' }}
                      >
                        价差
                      </span>
                    </>
                  )}
                  {/* 尾部快照占位已随快照入口一并删除（188 轮）：两侧 flex 分配必须
                      对称，否则数据行名称列比表头宽、整列右移错位 */}
                </div>
                {rows.map(({ s, v, carried, absent }, ri) => {
                  const pt = s.points[ti];
                  const dim = litKeys != null && !litKeys.includes(s.key);
                  const items = tipBandTopOn || absent ? [] : offerRows[ri];
                  // 周环比（第一百八十轮）：本列折后价相对上一列；首列/缺采 = null。
                  // 沿用行不算——沿用值对上一周恒为 0%，会被误读成「与上周持平」
                  const prevV = carried || absent ? null : prevPriceOf(s);
                  const wow = prevV != null && prevV > 0 && v != null ? v / prevV - 1 : null;
                  // 折扣率胶囊（第五十二轮）：与时点卡同语言（vs RRP；仅折后价口径出）
                  const disc =
                    !absent && priceTypes.discounted && pt?.price != null && pt?.rrp != null && pt.rrp > 0
                      ? pt.price / pt.rrp - 1
                      : null;
                  const parts = tipBandOn ? null : tipRowPartsOf(s);
                  const hasSubCfg = !!parts?.cfg;
                  return (
                    <Fragment key={s.key}>
                      <div
                        data-testid="tip-row"
                        data-price={v ?? undefined}
                        data-absent={absent ? 'true' : undefined}
                        style={{
                          display: 'flex',
                          alignItems: hasSubCfg ? 'flex-start' : 'center',
                          gap: 6,
                          fontSize: FS_ROW,
                          lineHeight: `${ROW_LH}px`,
                          opacity: dim ? 0.3 : undefined,
                        }}
                      >
                        <BrandDot brand={s.brand} style={hasSubCfg ? { marginTop: 5 } : undefined} />
                        {/* flex 1 吸收剩余宽度：右侧数值列定宽从右缘起算，跨行同列对齐。
                            2026-11-07（Eason，稳定版去顶排）：产品名前加品牌——顶排药丸带
                            不在了，品牌从色点升级为文字，色弱 / 截图场景同样可读。
                            第六轮 E4：产品名不允许显示不下——放不下换行（overflowWrap anywhere），
                            不再省略号截断；行高随折行自然增加。
                            2026-12-08：浮卡把配置拆到型号正下方 11px 淡灰次行，收窄浮卡避免右缘顶出屏幕 */}
                        <span
                          title={tipNameOf(s)}
                          style={{
                            flex: '1 1 0',
                            minWidth: 0,
                            color: absent ? color.mute : color.body,
                            whiteSpace: 'normal',
                            overflowWrap: 'anywhere',
                            ...(hasSubCfg ? { display: 'flex', flexDirection: 'column', gap: 1 } : undefined),
                          }}
                        >
                          {tipBandOn ? (
                            tipBandNameOf(s)
                          ) : hasSubCfg ? (
                            <>
                              <span style={{ lineHeight: '16px' }}>{parts!.title}</span>
                              <span className="tnum" data-testid="tip-row-config" style={{ fontSize: 11, lineHeight: '14px', color: color.mute }}>
                                {' '}{parts!.cfg}
                              </span>
                            </>
                          ) : (
                            parts!.title
                          )}
                        </span>
                        {/* 三列定宽列内居中（第一百八十四轮：同 px 宽与表头共列，居中
                            对齐；原右对齐 + 表头 ch 宽随字号缩水导致表头错位）。
                            现价字号=折线上价格标签同款 14px；span 用 inline-block 使
                            width+textAlign 生效 */}
                        {/* RRP 列（2026-11-19 Eason：去删除线与灰字，正常正文黑——
                            「划线价」语言退役；空值仍透明占位保列宽。第六轮 E4：右对齐） */}
                        <span
                          className="tnum"
                          title={!showPriceCol && absent ? '该周无采集价格' : undefined}
                          style={{
                            width: rrpW,
                            textAlign: 'right',
                            flexShrink: 0,
                            display: 'inline-block',
                            fontSize: FS_NUM,
                            color: !absent && pt?.rrp != null ? color.body : !showPriceCol && absent ? color.hairlineStrong : 'transparent',
                          }}
                        >
                          {!absent && pt?.rrp != null ? moneyPlain(Math.round(pt.rrp), currency) : !showPriceCol && absent ? '—' : '0'}
                        </span>
                        {showPriceCol && (
                          <>
                            {/* 竖线由外层 tip-table 的贯通线承担，这里只留位（188 轮的满行高短段退役） */}
                            <span aria-hidden style={{ ...RULE_SPACER, height: ROW_LH }} />
                            {/* 沿用行：价格降一档字重 + body 色（不与实采价的墨色 600 同级），悬停出说明；缺采行灰「—」 */}
                            <span
                              className="tnum"
                              data-carried={carried ? 'true' : undefined}
                              title={absent ? '该周无采集价格' : carried ? '该周缺采，价格沿用上一周（非实采）' : undefined}
                              style={{
                                width: priceW,
                                textAlign: 'right',
                                flexShrink: 0,
                                display: 'inline-block',
                                fontSize: FS_PRICE,
                                fontWeight: absent || carried ? 400 : 600,
                                color: absent ? color.hairlineStrong : carried ? color.body : color.ink,
                              }}
                            >
                              {v != null ? moneyPlain(Math.round(v), currency) : '—'}
                            </span>
                          </>
                        )}
                        <span aria-hidden style={{ ...RULE_SPACER, height: ROW_LH }} />
                        <span style={{ width: rateW, flexShrink: 0, display: 'inline-flex', justifyContent: 'flex-end', overflow: 'hidden' }}>
                          {absent ? (
                            <span
                              className="tnum"
                              title="该周无采集价格"
                              style={{ flexShrink: 0, fontSize: FS_NUM, color: color.hairlineStrong, whiteSpace: 'nowrap' }}
                            >
                              —
                            </span>
                          ) : carried ? (
                            <span
                              data-testid="tip-carried-tag"
                              title="该周缺采，价格沿用上一周（非实采）"
                              style={{ flexShrink: 0, fontSize: FS_ROW, lineHeight: `${ROW_LH - 3}px`, fontWeight: 600, color: color.mute, whiteSpace: 'nowrap' }}
                            >
                              沿用
                            </span>
                          ) : props.tipMode !== 'discount'
                            ? (wow != null && (
                                <span
                                  className="tnum"
                                  title={`${priceName}较上一周期${fmtSignedPct(wow)}`}
                                  // 第一百八十五轮（外部 UX 审计）：时间涨跌全站唯一口径
                                  // = 涨蓝（color.link）跌琥珀（#b45309）。
                                  // 第六轮 E3：底色胶囊退役——只用文字颜色表达方向
                                  //（涨蓝 / 跌琥珀 / ±0.5% 内中性 body），卡面不再有大块色底
                                  style={{
                                    flexShrink: 0,
                                    maxWidth: '100%',
                                    fontSize: FS_NUM,
                                    fontWeight: 700,
                                    color: wow > 0.005 ? color.link : wow < -0.005 ? color.attentionInk : color.body,
                                    opacity: dim ? 0.3 : undefined,
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {fmtSignedPct(wow)}
                                </span>
                              ))
                            : (disc != null && <MiniDiscountBadge discount={disc} dim={dim} />)}
                        </span>
                        {/* 价差列数据格（第196轮整改1）：与表头同宽居中、竖线满行高；
                            主品基准行留空 */}
                        {showDiffCol && (() => {
                          const cell = diffCellOf(s);
                          return (
                            <>
                              <span aria-hidden style={{ ...RULE_SPACER, height: ROW_LH }} />
                              <span
                                className="tnum"
                                style={{
                                  width: diffW,
                                  textAlign: 'right',
                                  flexShrink: 0,
                                  display: 'inline-block',
                                  fontSize: FS_NUM,
                                  fontWeight: 600,
                                  color: cell?.color,
                                  opacity: dim ? 0.3 : undefined,
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {cell?.text ?? ''}
                              </span>
                            </>
                          );
                        })()}
                        {/* 快照入口已删除（本轮，Eason）：悬停小卡只读；现页链接走明细表产品名 */}
                      </div>
                    {items.length > 0 && (
                      <div
                        data-testid="tip-offer-block"
                        style={{
                          position: 'relative',
                          zIndex: 1,
                          background: color.canvasSoft2,
                          borderRadius: 4,
                          padding: '2px 8px 2px 14px',
                          margin: '1px 0 3px',
                          fontSize: 11,
                          lineHeight: '16px',
                          color: color.body,
                          whiteSpace: 'normal',
                          overflowWrap: 'anywhere',
                          wordBreak: 'break-word',
                          opacity: dim ? 0.3 : undefined,
                        }}
                      >
                        {items.map((it, idx) => (
                          <span
                            key={it.kind}
                            data-testid="tip-offer-row"
                            title={it.note ? `${it.label}：${it.detail || it.text}（${it.note}）` : `${it.label}：${it.detail || it.text}`}
                            style={{
                              paddingRight: 2,
                              marginRight: idx < items.length - 1 ? 10 : 0,
                            }}
                          >
                            <strong style={{ color: color.ink, fontWeight: 600 }}>{it.label}：</strong>
                            <span
                              data-testid="tip-offer-text"
                              style={{
                                color: color.body,
                                whiteSpace: 'normal',
                                overflowWrap: 'anywhere',
                                wordBreak: 'break-word',
                              }}
                            >
                              {it.detail || it.text}
                            </span>
                          </span>
                        ))}
                      </div>
                    )}
                    </Fragment>
                  );
                })}
                </div>
                {/* 基准缺席说明（2026-11-10 审计修）：我司基准当周无数据时价差不可比，
                    文字明说而不是留一列空破折号；脚行语言与销量/成本行一致 */}
                {baseAbsent && (
                  <div
                    data-testid="tip-base-absent"
                    style={{
                      marginTop: 2,
                      paddingTop: 3,
                      borderTop: `1px solid ${color.hairline}`,
                      fontSize: 12,
                      lineHeight: '16px',
                      color: color.mute,
                    }}
                  >
                    基准（我司）当周无数据，价差不可比
                  </div>
                )}
                {/* 第一百一十三轮：销量行（量价看板传入 volumes 时）——价格行同语言：
                    顶部 1px hairline 分隔、行高 18px，小灰字 label + tnum 数值右对齐；
                    该列值 null（缺采/未传）整行不渲染 */}
                {volVal != null && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      marginTop: 2,
                      paddingTop: 3,
                      borderTop: `1px solid ${color.hairline}`,
                      fontSize: 11,
                      lineHeight: '18px',
                    }}
                  >
                    <span style={{ color: color.mute, flexShrink: 0 }}>销量</span>
                    <span
                      className="tnum"
                      style={{ marginLeft: 'auto', flexShrink: 0, fontWeight: 600, color: color.ink, whiteSpace: 'nowrap' }}
                    >
                      {fmt_mm(Math.round(volVal))}
                      <span style={{ marginLeft: 2, fontWeight: 400, color: color.mute }}>台</span>
                    </span>
                  </div>
                )}
                {costVal != null && (
                  <div
                    data-testid="tip-cost-row"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      marginTop: 2,
                      paddingTop: 3,
                      borderTop: `1px solid ${color.hairline}`,
                      fontSize: 12,
                      lineHeight: '18px',
                      color: color.body,
                    }}
                  >
                    <span style={{ flexShrink: 0 }}>当月成本</span>
                    <span style={SIM_BADGE}>模拟</span>
                    {/* 2026-11-10 审计修：成本同为钱数读数；2026-11-17 随小卡片去货币符号 → moneyPlain */}
                    <span className="tnum" style={{ marginLeft: 'auto', flexShrink: 0, fontWeight: 600, color: color.ink, whiteSpace: 'nowrap' }}>
                      {moneyPlain(Math.round(costVal), currency)}
                    </span>
                  </div>
                )}
              </>
            );
            const body = (
              <>
                {headerRow}
                {tableContent}
              </>
            );
            // ---- 列顶固定带（2026-12-01 深夜 Eason 58-A）：整列宽的一张卡钉在该列顶部，不跟鼠标、不与相邻列重叠；
            //      鼠标在本列（或联动列）或双击固定单周时描边变蓝 ----
            if (tipBandBottomOn) {
              bottomBandNode = (
                <div
                  data-testid="tip-bottom-band"
                  data-live={tipIdx != null ? 'true' : undefined}
                  data-pinned={singlePinnedIdx != null ? 'true' : undefined}
                  style={{ width: '100%', padding: '2px 0 8px', boxSizing: 'border-box', flexShrink: 0 }}
                >
                  <div
                    data-testid="tip-bottom-card"
                    data-pinned={singlePinnedIdx != null ? 'true' : undefined}
                    style={{
                      position: 'relative',
                      boxSizing: 'border-box',
                      width: '100%',
                      background: color.canvas,
                      border: `1px solid ${(tipIdx != null || singlePinnedIdx != null) ? 'rgba(0, 112, 243, 0.45)' : color.hairline}`,
                      borderRadius: radius.card,
                      padding: '6px 10px 7px',
                      transition: 'border-color 160ms ease',
                      fontSize: FS_ROW,
                    }}
                  >
                    {body}
                  </div>
                </div>
              );
              return null;
            }
            if (tipBandTopOn) {
              return (
                <div data-testid="tip-top-band" data-live={tipIdx != null ? 'true' : undefined} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: tipTopBandH, zIndex: 20, pointerEvents: 'none' }}>
                  {/* 卡片贴带位顶部、按自身行数定高；带位统一高（见 slotRows） */}
                  <div data-testid="tip-top-card" style={{ position: 'relative', boxSizing: 'border-box', width: '100%', height: tipCardH, overflow: 'hidden', background: color.canvas, border: `1px solid ${tipIdx != null ? 'rgba(0, 112, 243, 0.45)' : color.hairline}`, borderRadius: radius.card, padding: TIP_BAND_CARD_PAD, transition: 'border-color 160ms ease', fontSize: FS_ROW }}>
                    {body}
                    {bandOverflow > 0 && (
                      <span className="tnum" style={{ position: 'absolute', right: 8, bottom: 3, fontSize: 11, color: color.mute, background: color.canvas, padding: '0 3px' }}>+{bandOverflow} 款</span>
                    )}
                  </div>
                </div>
              );
            }
            // ---- tipBox 模式：图下方居中预留框（本图悬停 ?? 外部联动列均有内容） ----
            if (tipBoxOn) {
              return (
                <div
                  style={{
                    position: 'absolute',
                    top: tipBandTop,
                    left: 0,
                    right: 0,
                    height: tipBandH,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    pointerEvents: 'none',
                    zIndex: 20,
                  }}
                >
                  <div
                    style={{
                      minWidth: 240,
                      maxWidth: '86%',
                      padding: '7px 14px',
                      background: color.canvas,
                      border: `1px solid ${color.hairline}`,
                      borderRadius: radius.card,
                    }}
                  >
                    {body}
                  </div>
                </div>
              );
            }
            // ---- 浮层模式：transform 锚定 + portal 全局顶层（2026-11-18 Eason 两 BUG 收口：
            // ①「比较高的位置卡片被图表边界挡住」——卡片此前 absolute 定位在图容器内，
            // 祖先 .price-trend-split-scroll（overflowY hidden）/ .lpl-card-scroll / section
            // （overflow hidden）的裁剪 zIndex 穿不透 → 改 createPortal(document.body) +
            // position:fixed（视口坐标 = 容器 rect + 图内坐标），任何位置都完整浮在整页
            // 之上；②「分图模式卡片跑到十字线左下角」——旧 tipPanelClamp 钳制分支（左翻 +
            // top 钳在锚点下方）整体退役，分图与合并统一 transform 锚定：left 恒 = 十字
            // 交点 x0、top = hoverY 原值，translateY(-100%) 把左下角精确钉在十字上（零估算
            // 高度、右上展开）----
            const x0 = xPxOf(geom, ti);
            const nameEst = Math.min(
              220,
              Math.max(
                96,
                ...rows.map((r) => {
                  const p = tipRowPartsOf(r.s);
                  return Math.max(measureText(p.title) * (12 / 13), measureText(p.cfg) * (11 / 13)) + 14;
                }),
              ),
            );
            const hasPrice = rows.some((r) => r.s.points[ti]?.price != null);
            const rowContentW = Math.ceil(20 + 6 * 6 + 2 + rateW + Math.max(priceW, priceCh * 8.5) + Math.max(rrpW, rrpCh * 7.3) + nameEst) + (hasPrice ? 16 : 0) + (showDiffCol ? diffW + 7 : 0);
            const offerEstTotal = nOfferLines > 0
              ? Math.min(360, Math.max(240, ...offerRows.flat().map((it) => Math.ceil(measureText(it.detail || it.text) * (11 / 13) + 54))))
              : 0;
            const W = Math.max(rowContentW, offerEstTotal);
            const hostRect = rectCacheRef.current;
            const vw = typeof document !== 'undefined' ? (document.documentElement.clientWidth || window.innerWidth) : (typeof window !== 'undefined' ? window.innerWidth : 0);
            const fallbackCardW = vw > 0 ? Math.min(W + TIP_MAIN_CHROME_W, Math.max(220, vw - 16)) : W + TIP_MAIN_CHROME_W;
            // 2026-11-05 Eason 看真机：销毛 / 销量 / 主卡一组，主卡定侧，小卡贴主卡的贴线边对齐；
            // 优先用已测得的实际外框宽，未实测时用公式估算值 + 视口上限兜底
            const mainW = tipStack.mainW > 0 ? Math.ceil(tipStack.mainW) : fallbackCardW;
            const fitsRight = x0 + mainW <= geom.plotLeft + geom.plotWidth;
            const fitsLeftPlain = x0 - mainW >= geom.plotLeft;
            // 两侧都放不下（分图窄面板、卡比绘图区宽）：留在十字交点上，往宽裕的一侧展开，
            // 允许溢出绘图区（盖到名称带 / 相邻卡片上）。2026-12-04 Eason「产品小卡应该跟随
            // 鼠标十字中心位置移动，最左边的图小卡可以跑到右边去」——此前这种情况一律左翻，
            // 左翻再被视口钳制钉到页面左缘，卡片离十字线很远
            const preferRight = geom.plotLeft + geom.plotWidth - x0 >= x0 - geom.plotLeft;
            // 量尺在右侧放得下就放左，不盖量尺。left 恒 = 十字交点 x0
            //（2026-11-17「挪到后面应该自适应卡片在左上角」——translate 自身完成左右定位，
            // 绝不再减 mainW 或钳回图左缘）
            const summaryOverlapBox = !brushDragRef.current?.moved ? rangeSummaryBox : null;
            const overlapsSummary = (side: 'left' | 'right'): boolean => {
              if (!summaryOverlapBox) return false;
              const tipL = side === 'left' ? x0 - mainW : x0;
              const tipR = side === 'left' ? x0 : x0 + mainW;
              return tipL < summaryOverlapBox.x + summaryOverlapBox.w + 8 && tipR > summaryOverlapBox.x - 8;
            };
            const rightClear = fitsRight && !overlapsSummary('right');
            const leftClear = fitsLeftPlain && !overlapsSummary('left');
            const group: TipGroupPlacement =
              rulerModel && rulerModel.side !== 'left' && leftClear
                ? { mainLeft: x0, side: 'left', edgeX: x0 }
                : rightClear
                  ? { mainLeft: x0, side: 'right', edgeX: x0 }
                  : leftClear
                    ? { mainLeft: x0, side: 'left', edgeX: x0 }
                    : rulerModel && rulerModel.side !== 'left' && fitsLeftPlain
                      ? { mainLeft: x0, side: 'left', edgeX: x0 }
                      : fitsRight || (!fitsLeftPlain && preferRight)
                        ? { mainLeft: x0, side: 'right', edgeX: x0 }
                        : { mainLeft: x0, side: 'left', edgeX: x0 };
            const left = group.mainLeft;
            // 2026-11-17 Eason 终拍板「严格卡点在右上角」：top = hoverY 原值 + CSS
            // translateY(-100%) 把卡片**左下角精确钉在十字交点**（估算高度必有像素级
            // 偏差，transform 锚定零估算）；右缘放不下翻左 = 左下角镜像（translateX(-100%)）。
            // 允许溢出绘图区（贴顶钳制已退役），zIndex 46 = 全局最上层；销毛迷你卡与主卡
            // 同 top、translateY(calc(-100% - 8px)) 堆叠在主卡正上方，开关关闭自然无空位
            // 锚点：优先鼠标 hoverY（绘图区逐像素）；指针在量带内时 hoverY 为 null
            // （横虚线口径不画），但十字竖线与卡片仍在——锚到绘图区底缘，卡片同样
            // 严格右上展开（在量带上方空间，不压线）
            const tipAnchorY = hoverY ?? props.crosshairY ?? (tipIdxRaw != null ? geom.plotTop + geom.plotHeight : null);
            let tipTranslate = tipAnchorY == null
              ? undefined
              : group.side === 'left'
                ? 'translate(-100%, -100%)'
                : 'translateY(-100%)';
            let top = tipAnchorY ?? geom.plotTop + 8;
            // 纵向视口钳制（2026-12-04 审计 A-05；DESIGN.md：鼠标跟随浮卡 flipping and clamped inside
            // the viewport）。此前只有水平钳制：指针离视口上沿小于卡高时，卡头日期与价高的前几行被
            // 视口上沿裁掉。规则：交点上方放不下（卡顶会越出视口上沿 8px）→ 翻到十字下方（卡顶钉在
            // 交点下 8px，迷你卡相应落到主卡下方）；下方也放不下 → 整卡留在视口内（不再钉交点）。
            // 钳制只在量到卡高后生效
            const hostTop = rectCacheRef.current?.top ?? 0;
            const vh = typeof window !== 'undefined' ? window.innerHeight : 0;
            const marginOn = props.margins != null && props.marginMiniOn !== false;
            const stackH = tipStack.main + (marginOn && tipStack.mini > 0 ? 8 + tipStack.mini : 0);
            let tipBelow = false;
            if (tipAnchorY != null && vh > 0 && stackH > 0) {
              const anchorV = hostTop + tipAnchorY; // 十字交点的视口 y
              if (anchorV - stackH < 8) {
                if (anchorV + 8 + stackH <= vh - 8) {
                  tipBelow = true;
                  top = tipAnchorY + 8;
                  tipTranslate = group.side === 'left' ? 'translateX(-100%)' : 'none';
                } else {
                  // translateY(-100%) 下 style.top 是整叠的底缘：视觉范围 = [top − stackH, top]
                  // → 底缘取 [8 + stackH, vh − 8] 内离交点最近的位置（卡比视口还高时贴视口底）
                  top = Math.min(Math.max(8 + stackH, Math.min(anchorV, vh - 8)), vh - 8) - hostTop;
                }
              } else if (anchorV > vh - 8) {
                top = Math.max(8 + stackH, vh - 8) - hostTop;
              }
            }
            // 第196轮整改4（2026-11-05 复检收敛，Eason：只留销毛率）：悬停浮层上方
            // 8px、左右缘对齐同一 left——同一圆角/描边/投影语言；卡内单行 =
            // 「销毛率 + 模拟徽标 + 大数字销毛率」（单台毛利/成本小字段随复检删除，
            // 卡高相应收窄；该桶无数据显「—」）。tipBox 模式（量价看板预留框）不出
            // 迷你卡；margins 未传（量价/下钻等）不渲染
            // 2026-11-17 Eason「销毛率选中后小卡片不见了」：2a69768 改「严格卡点右上」
            // 后迷你卡仍按自身高度 translateY(calc(-100% - 8px)) 上移，而主卡按主卡
            // 高度上移（~60-100px）——迷你卡落进主卡矩形内被同 z-index 的主卡盖住。
            // 修复 = 迷你卡改为**主卡容器的子元素**、bottom: calc(100% + 8px) 精确
            // 叠在主卡上方 8px（% 基准 = 主卡高度，transform 翻转/钳制路径统一免估算）；
            // 贴线边对齐（side left = 右缘对齐，side right = 左缘对齐）。
            const marginMini = marginOn && (
              <div
                ref={tipMiniRef}
                style={{
                  position: 'absolute',
                  // 主卡翻到十字下方时，迷你卡落到主卡下方（否则又被视口上沿裁掉）
                  ...(tipBelow ? { top: 'calc(100% + 8px)' } : { bottom: 'calc(100% + 8px)' }),
                  ...(group.side === 'left' ? { right: 0 } : { left: 0 }),
                  width: 148,
                  height: MARGIN_MINI_H,
                  boxSizing: 'border-box',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  background: color.canvas,
                  border: `1px solid ${color.hairline}`,
                  borderRadius: radius.card,
                  boxShadow: shadow.l2,
                  padding: '0 10px',
                  pointerEvents: 'none',
                }}
              >
                <span style={{ fontSize: 10, lineHeight: '13px', color: color.mute, flexShrink: 0 }}>销毛率</span>
                {/* 数据状态显性（PRODUCT.md：simulated 必须文字标注）——销毛为
                    量价侧月版本模拟模型，非真实成本口径。2026-11-17 Eason：数值直接
                    写占位「xx.x%」——不放推算数，观众不会误读成真实销毛 */}
                <span style={SIM_BADGE}>模拟</span>
                <span className="tnum" style={{ fontSize: 16, lineHeight: '20px', fontWeight: 700, color: color.ink, marginLeft: 'auto', whiteSpace: 'nowrap' }}>
                  xx.x%
                </span>
              </div>
            );
            // 2026-11-18 portal 化：图内坐标（left/top 相对图容器原点）+ 容器视口 rect
            // = fixed 视口坐标。rect 读缓存（ResizeObserver/scroll bump 事件驱动更新，
            // 渲染零同步 reflow——2026-11-18 审计挂账项）；jsdom rect 全 0 → 视口坐标
            // = 图内坐标原值（测试兼容）。
            // 水平视口钳制（分图窄面板真机发现）：卡比面板宽且左翻时视觉左缘可越出
            // 视口被屏幕切掉——垂直锚定不动（严格钉点），水平按「transform 后的视觉
            // 左缘」钳回 [8, vw-卡宽-8] 再还原 style.left（右放 = left 本身；左翻 =
            // left-卡宽）。Eason「完全覆盖在界面之上」的完整性之义
            const cardW = mainW;
            const rawLeft = (hostRect?.left ?? 0) + left;
            const flipped = group.side === 'left';
            const visualLeft = flipped ? rawLeft - cardW : rawLeft;
            const clampedVisual = vw > 0 ? Math.max(8, Math.min(visualLeft, Math.max(8, vw - cardW - 8))) : visualLeft;
            const viewLeft = flipped ? clampedVisual + cardW : clampedVisual;
            // 钳制位移量（视口 px；图容器无缩放 → 同 px）：钳制激活时主卡贴线边
            // 视觉移位，销量卡 align.x 加同一 delta 才保持「成组一线」
            //（2026-11-18 审计：销量卡恒钉原始 edgeX，钳制一激活对齐即破）
            const clampDelta = clampedVisual - visualLeft;
            return (
              <>
                {costDot}
                {volHoverIdx != null && renderVolCard({ x: group.edgeX + clampDelta, side: group.side })}
                {/* 定位容器：portal 到 body + fixed（整页最上层、任何位置不被图容器/
                    页卡/横滚容器的 overflow 裁剪），left/top/transform（十字锚定 + 翻转）
                    全部上提一层，迷你卡（bottom 锚）与价格卡（relative）在其内堆叠 */}
                {createPortal(
                  <div
                    ref={tipStackRef}
                    data-testid="tip-stack"
                    style={{
                      position: 'fixed',
                      left: viewLeft,
                      top: (hostRect?.top ?? 0) + top,
                      transform: tipTranslate, // 左下角严格钉十字交点（右上；左翻=左下角镜像）；水平 / 纵向视口钳制已上提
                      zIndex: props.tipZIndex ?? DEFAULT_TIP_Z_INDEX, // 高于 F2 水银柱（220），低于弹窗/下拉菜单（1000+）
                      pointerEvents: 'none',
                    }}
                  >
                    {marginMini}
                    <div
                      ref={tipMainRef}
                      data-testid="tip-main"
                      style={{
                        position: 'relative',
                        boxSizing: 'border-box',
                        width: W + TIP_MAIN_CHROME_W,
                        maxWidth: 'calc(100vw - 16px)',
                        background: color.canvas,
                        border: `1px solid ${color.hairline}`,
                        borderRadius: radius.card,
                        boxShadow: shadow.l2,
                        padding: '6px 10px 7px',
                        pointerEvents: 'none',
                      }}
                    >
                      {body}
                    </div>
                  </div>,
                  document.body,
                )}
              </>
            );
          })()}
          {/* tipBox 模式无悬停时的居中提示（第一百一十四轮，评审：预留框常驻，
              灰色斜体提示引导鼠标移入上方图表；悬停在无采数列时改显「该时间无采集价格」） */}
          {tipBoxOn && (tipIdx == null || !geom || tipIdx >= geom.n) && (
            <div
              style={{
                position: 'absolute',
                top: tipBandTop,
                left: 0,
                right: 0,
                height: tipBandH,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                pointerEvents: 'none',
                zIndex: 20,
              }}
            >
              <span style={{ fontSize: 12, color: color.mute, fontStyle: 'italic' }}>
                请鼠标移入上方图表查看时点详细信息
              </span>
            </div>
          )}
          {/* 十字竖线（DOM 层，替代 ECharts axisPointer）。区间框选态下冻结不随鼠标移动。 */}
          {!rangeHoverLocked && !props.externalCrosshair && props.extendCrosshair && (hoverIdx ?? props.crosshairIdx) != null && (hoverIdx ?? props.crosshairIdx)! < geom.n && (
            <div
              aria-hidden
              style={{
                position: 'absolute',
                left: Math.round(xPxOf(geom, (hoverIdx ?? props.crosshairIdx)!)) - 0.5,
                top: geom.plotTop,
                width: 1,
                height: Math.max(0, totalH - geom.plotTop),
                background: color.hairlineStrong,
                pointerEvents: 'none',
                zIndex: 6,
              }}
            />
          )}
          {!rangeHoverLocked && !props.externalCrosshair && !props.extendCrosshair && hoverIdx != null && hoverIdx < geom.n && (
            <div
              style={{
                position: 'absolute',
                left: Math.round(xPxOf(geom, hoverIdx)) - 0.5,
                top: geom.plotTop,
                width: 1,
                height: geom.plotHeight,
                background: color.hairlineStrong,
                opacity: 0.7,
                pointerEvents: 'none',
                zIndex: 1,
              }}
            />
          )}
          {/* 跨图参考线 */}
          {!rangeHoverLocked && !props.externalCrosshair && !props.extendCrosshair && props.crosshairIdx != null &&
            props.crosshairIdx < geom.n &&
            hoverIdx == null && (
              <div
                style={{
                  position: 'absolute',
                  left: Math.round(xPxOf(geom, props.crosshairIdx)) - 0.5,
                  top: geom.plotTop,
                  width: 1,
                  height: geom.plotHeight,
                  background: `repeating-linear-gradient(180deg, ${color.hairlineStrong} 0 4px, transparent 4px 8px)`,
                  opacity: 0.55,
                  pointerEvents: 'none',
                  zIndex: 1,
                }}
              />
            )}
          {/* 横向虚线 */}
          {!rangeHoverLocked && (hoverY ?? props.crosshairY ?? null) != null &&
            (hoverY ?? props.crosshairY)! >= geom.plotTop &&
            (hoverY ?? props.crosshairY)! <= geom.plotTop + geom.plotHeight && (
              <div
                style={{
                  position: 'absolute',
                  left: geom.plotLeft,
                  top: Math.round(hoverY ?? props.crosshairY!) - 0.5,
                  width: geom.plotWidth,
                  height: 1,
                  background: `repeating-linear-gradient(90deg, ${color.hairlineStrong} 0 4px, transparent 4px 8px)`,
                  opacity: 0.55,
                  pointerEvents: 'none',
                  zIndex: 1,
                }}
              />
            )}
          {props.crosshairYBus != null && !rangeHoverLocked && (
            <div
              ref={busCrosshairYRef}
              style={{
                display: 'none',
                position: 'absolute',
                left: geom.plotLeft,
                top: 0,
                width: geom.plotWidth,
                height: 1,
                background: `repeating-linear-gradient(90deg, ${color.hairlineStrong} 0 4px, transparent 4px 8px)`,
                opacity: 0.55,
                pointerEvents: 'none',
                zIndex: 1,
              }}
            />
          )}
          {/* 图内拖选时间段（第118轮，量价看板三面板联动高亮分析）：拖动中/已提交的
              高亮带 + 时间段外整体降透明 + 高亮区顶部时间范围胶囊（点 × 清除）；
              无高亮悬停时出「↔ 拖动选择时间段」暗示（视觉暗示可拖选） */}
          {rulerOn && geom && (() => {
            // 区间量尺（2026-11-06）：没有选区时悬停给拖选提示；有选区画量尺图层
            if (!rangeActive || !rulerModel) {
              if (brushDragRef.current || hoverIdx == null || props.showBrushHint === false || marginTipLive) return null;
              return (
                <div
                  style={{
                    position: 'absolute',
                    left: geom.plotLeft + geom.plotWidth / 2,
                    top: Math.max(0, geom.plotTop - 22),
                    transform: 'translateX(-50%)',
                    zIndex: 16,
                    pointerEvents: 'none',
                  }}
                >
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '2px 10px',
                      fontSize: 11,
                      lineHeight: '16px',
                      color: color.body,
                      background: 'rgba(255, 255, 255, 0.92)',
                      border: `1px solid ${color.hairline}`,
                      borderRadius: radius.pill,
                      boxShadow: shadow.l2,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    ↔ 拖动选择时间段
                  </span>
                </div>
              );
            }
            const ids = series[0]?.points.map((pt) => pt.bucketId) ?? [];
            // 周配对感知（2026-11-17 Eason）：选区两端同年 = 两侧都只写 Wxx；
            // 跨年或单点选区 = 保留完整年周。非周粒度不变。
            const loId = ids[rangeLo] ?? '';
            const hiId = ids[rangeHi] ?? '';
            const weekPairCrossYear = /^\d{6}$/.test(loId) && /^\d{6}$/.test(hiId)
              && loId.slice(0, 4) !== hiId.slice(0, 4);
            const withYear = granularity !== 'week' || rangeLo === rangeHi || weekPairCrossYear;
            const labelOf = (i: number): string => rangeBucketLabel(granularity, ids[i] ?? '', withYear);
            const rangeText = rangeLo === rangeHi ? labelOf(rangeLo) : `${labelOf(rangeLo)} – ${labelOf(rangeHi)}`;
            const fmtPrice = (v: number): string => formatPrice(Math.round(v), currency);
            return (
              <RangeRulerLayer
                model={rulerModel}
                mode={props.rangeMode ?? 'extreme'}
                onMode={props.onRangeMode}
                onClear={() => props.onBrushChange?.(null, true)}
                dragging={brushDragRef.current?.moved === true}
                plotLeft={geom.plotLeft}
                plotRight={geom.plotLeft + geom.plotWidth}
                plotTop={geom.plotTop}
                bandBottom={geom.plotTop + geom.plotHeight + volBandH}
                rangeText={rangeText}
                unitNoun={unitNoun}
                summary={rulerSummaryOf(rulerModel, {
                  range: rangeLo === rangeHi ? labelOf(rangeLo) : `${labelOf(rangeLo)} 至 ${labelOf(rangeHi)}`,
                  bucketOf: labelOf,
                  formatPrice: fmtPrice,
                  unitNoun,
                  volumeName: salesSourceBadge() ? `销量（${salesSourceBadge()}）` : '销量', // 读屏口径与量带 / 悬停卡 / 脚注同源（P2-29）
                })}
                formatMarker={(kind, v) => (kind === 'price' ? fmtInt(v) : fmt_mm(Math.round(v)))}
                measure={measureAt}
                summaryModel={tipBandOn ? null : rangeSummaryModel}
                summaryBox={tipBandOn ? null : rangeSummaryBox}
                onSelectRulerKey={props.rangeRuler === false ? undefined : (key) => setActiveRulerKey(key)}
                onHoverSeries={setHoverNameKey}
                onSummaryHoverChange={(entering) => {
                  setSummaryHover(entering);
                  if (entering) clearHover();
                }}
                onHandleMouseDown={startRangeHandleDrag}
                barMinTop={tipBandTopOn ? tipTopBandH + 4 : 4}
                hideModeSwitch={mergeRangeInTopBand}
                hasAnyPriceInRange={anyPriceInRange}
                isPriceInScale={(v) => isValueInScale(geom.scale, v)}
                onAskAiRange={props.onAskAiRange ? () => props.onAskAiRange?.(buildAskAiRangePrompt()) : undefined}
              />
            );
          })()}
          {!rulerOn && (() => {
            if (!geom || !brushEnabled) return null;
            const drag = brushDragRef.current;
            const range: [number, number] | null = drag
              ? [Math.min(drag.a, drag.b), Math.max(drag.a, drag.b)]
              : (props.brush ?? null);
            const dateOf = (i: number): string => fmt_hoverDate(granularity, series[0]?.points[i]?.xLabel ?? '');
            if (!range || range[1] < range[0]) {
              if (drag || hoverIdx == null || props.showBrushHint === false || marginTipLive) return null;
              return (
                <div
                  style={{
                    position: 'absolute',
                    left: geom.plotLeft + geom.plotWidth / 2,
                    top: geom.plotTop + 6,
                    transform: 'translateX(-50%)',
                    zIndex: 16,
                    pointerEvents: 'none',
                  }}
                >
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '2px 10px',
                      fontSize: 11,
                      lineHeight: '16px',
                      color: color.body,
                      background: 'rgba(255, 255, 255, 0.92)',
                      border: `1px solid ${color.hairline}`,
                      borderRadius: radius.pill,
                      boxShadow: shadow.l2,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    ↔ 拖动选择时间段
                  </span>
                </div>
              );
            }
            const [bs, be] = range;
            const colW = geom.plotWidth / geom.n;
            const bandLeft = geom.plotLeft + bs * colW;
            const bandW = (be - bs + 1) * colW;
            const plotRight = geom.plotLeft + geom.plotWidth;
            const loClamp = geom.plotLeft + 96;
            const hiClamp = plotRight - 96;
            const chipCenter = loClamp >= hiClamp ? (geom.plotLeft + plotRight) / 2 : Math.min(Math.max(bandLeft + bandW / 2, loClamp), hiClamp);
            return (
              <>
                {/* 高亮带（绘图区全高，画在数据线之上、价格标记之下） */}
                <div
                  style={{
                    position: 'absolute',
                    left: bandLeft,
                    top: geom.plotTop,
                    width: bandW,
                    height: geom.plotHeight,
                    background: 'rgba(0, 112, 243, 0.08)',
                    borderTop: '1px solid rgba(0, 112, 243, 0.5)',
                    borderBottom: '1px solid rgba(0, 112, 243, 0.5)',
                    pointerEvents: 'none',
                    zIndex: 6,
                  }}
                />
                {/* 时间段外降透明（白幕盖住折线/柱/价格标记，浮层与胶囊在其上） */}
                {props.dimOutsideBrush !== false && bandLeft - geom.plotLeft > 0.5 && (
                  <div
                    style={{
                      position: 'absolute',
                      left: geom.plotLeft,
                      top: geom.plotTop,
                      width: bandLeft - geom.plotLeft,
                      height: geom.plotHeight,
                      background: rangeRuler.outside,
                      pointerEvents: 'none',
                      zIndex: 15,
                    }}
                  />
                )}
                {props.dimOutsideBrush !== false && plotRight - (bandLeft + bandW) > 0.5 && (
                  <div
                    style={{
                      position: 'absolute',
                      left: bandLeft + bandW,
                      top: geom.plotTop,
                      width: plotRight - (bandLeft + bandW),
                      height: geom.plotHeight,
                      background: rangeRuler.outside,
                      pointerEvents: 'none',
                      zIndex: 15,
                    }}
                  />
                )}
                {/* 高亮区顶部时间范围胶囊（× 清除；按下/点击不透传，避免误起拖选） */}
                <div
                  style={{
                    position: 'absolute',
                    left: chipCenter,
                    top: geom.plotTop + 4,
                    transform: 'translateX(-50%)',
                    zIndex: 16,
                  }}
                >
                  <span
                    onMouseDown={(ev) => ev.stopPropagation()}
                    onClick={(ev) => ev.stopPropagation()}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '1px 6px 1px 9px',
                      fontSize: 11,
                      lineHeight: '17px',
                      color: selectSoftInk,
                      background: color.canvas,
                      border: '1px solid rgba(0, 112, 243, 0.5)',
                      borderRadius: radius.pill,
                      boxShadow: shadow.l2,
                      whiteSpace: 'nowrap',
                      userSelect: 'none',
                    }}
                  >
                    <span className="tnum">
                      {dateOf(bs)} – {dateOf(be)}
                    </span>
                    {!drag && (
                      <button
                        type="button"
                        aria-label="清除时间段选择"
                        title="清除时间段选择"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          props.onBrushChange?.(null, true);
                        }}
                        className="lpl-hit"
                        style={{
                          position: 'relative',
                          display: 'inline-grid',
                          placeItems: 'center',
                          width: 14,
                          height: 14,
                          borderRadius: '50%',
                          cursor: 'pointer',
                          color: color.mute,
                        }}
                      >
                        <CloseOutlined style={{ fontSize: 8 }} />
                      </button>
                    )}
                  </span>
                </div>
              </>
            );
          })()}
          {/* 图例悬停指引线（第一百一十五轮）：顶部品牌图例带悬停某产品 → 图内该系列
              价格线起点画竖向虚线（横跨绘图区）+ 起点品牌色小圆点，提示线的位置；
              同时该系列与对标映射系列保持常态、其余降透明（litKeys 机制） */}
          {(() => {
            if (legendHoverKey == null || !geom) return null;
            const target = [...series, ...nameAll].find((s) => s.key === legendHoverKey);
            if (!target) return null;
            let idx = -1;
            let val: number | null = null;
            for (let i = 0; i < target.points.length; i++) {
              const v = primaryPriceOf(target.points[i], priceTypes);
              if (v != null) {
                idx = i;
                val = v;
                break;
              }
            }
            if (idx < 0 || val == null) return null;
            const gx = Math.round(xPxOf(geom, idx)) - 0.5;
            const brandDot = isValueInScale(geom.scale, val) ? (
              <span
                aria-hidden
                style={{
                  position: 'absolute',
                  left: xPxOf(geom, idx),
                  top: yPxOf(geom, val),
                  width: 7,
                  height: 7,
                  transform: 'translate(-50%, -50%)',
                  borderRadius: '50%',
                  boxSizing: 'border-box',
                  background: target.color,
                  border: `1.5px solid ${color.canvas}`,
                  boxShadow: '0 0 0 1px rgba(0,0,0,0.08)',
                  pointerEvents: 'none',
                  zIndex: 8,
                }}
              />
            ) : null;
            return (
              <div key="legend-guide">
                <div
                  style={{
                    position: 'absolute',
                    left: gx,
                    top: geom.plotTop,
                    width: 1,
                    height: geom.plotHeight,
                    background: `repeating-linear-gradient(180deg, ${color.hairlineStrong} 0 4px, transparent 4px 8px)`,
                    opacity: 0.8,
                    pointerEvents: 'none',
                    zIndex: 7,
                  }}
                />
                {brandDot}
              </div>
            );
          })()}
          {/* 悬停数据点小圆点（第一百一十四轮，评审）：悬停/联动时间列上有值的系列
              各画一枚品牌色小圆点（白描边），取代原下钻悬停图标；该点已有
              S/E/‹› 端点徽标或属跨接孤立点时不叠画 */}
          {tipIdx != null &&
            tipIdx < geom.n &&
            series.map((s) => {
              const pt = s.points[tipIdx];
              const v = pt ? primaryPriceOf(pt, priceTypes) : null;
              if (v == null || !isValueInScale(geom.scale, v)) return null;
              const mk = endpointMarks.get(`${s.key}|${tipIdx}`);
              if (mk) return null; // 端点徽标已在同位表达（2026-11-17 起孤立点保留落点与标签）
              const dim = litKeys != null && !litKeys.includes(s.key);
              return (
                <span
                  key={`hd-${s.key}`}
                  aria-hidden
                  style={{
                    position: 'absolute',
                    left: xPxOf(geom, tipIdx),
                    top: yPxOf(geom, v),
                    width: HOVER_DOT_PX,
                    height: HOVER_DOT_PX,
                    transform: 'translate(-50%, -50%)',
                    borderRadius: '50%',
                    boxSizing: 'border-box',
                    background: s.color,
                    border: '1.5px solid #fff',
                    boxShadow: '0 0 0 1px rgba(0,0,0,0.08)',
                    pointerEvents: 'none',
                    zIndex: 8,
                    opacity: dim ? 0.15 : undefined,
                  }}
                />
              );
            })}
          {/* 纠错模式：全部实采价格点变为可点击（命中直径 22px、可见点 9px）；点击跳管理台价格明细 */}
          {props.fixMode &&
            geom &&
            series.map((s) =>
              s.points.map((pt, i) => {
                if (i >= geom.n) return null;
                const v = primaryPriceOf(pt, priceTypes);
                if (v == null || !isValueInScale(geom.scale, v)) return null;
                return (
                  <button
                    key={`fix-${s.key}|${i}`}
                    type="button"
                    data-testid="fix-point"
                    aria-label={`到价格明细处理 ${tipNameOf(s)} 在 ${pt.xLabel} 的价格`}
                    title="点击去价格明细处理这条价格"
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onFixPointClick?.(s.key, pt.bucketId, {
                        platform: pt.platform ?? s.platform?.platforms?.[0] ?? null,
                        rowId: pt.rowId ?? null,
                        skuId: pt.candSkuId ?? s.skuIds[0] ?? null,
                      });
                    }}
                    style={{
                      position: 'absolute',
                      left: xPxOf(geom, i),
                      top: yPxOf(geom, v),
                      width: FIX_HIT_D,
                      height: FIX_HIT_D,
                      transform: 'translate(-50%, -50%)',
                      borderRadius: '50%',
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      cursor: 'pointer',
                      display: 'grid',
                      placeItems: 'center',
                      zIndex: 30,
                    }}
                  >
                    <span
                      aria-hidden
                      style={{
                        width: FIX_DOT_D,
                        height: FIX_DOT_D,
                        borderRadius: '50%',
                        boxSizing: 'border-box',
                        background: s.color,
                        border: '1.5px solid #fff',
                        boxShadow: '0 0 0 1px rgba(0,0,0,0.08)',
                        pointerEvents: 'none',
                      }}
                    />
                  </button>
                );
              }),
            )}
          {/* 端点徽标（第十四轮引入；第五十四轮追补④改版）：数据点圆点取消后 S/E 无需
              再用字母承载——S=起点 / E=截止改为品牌色实心小圆点（直径 8px = 原徽标一半，
              白描边浮在折线端点上方即可表达「开始/结束」）；‹/›=窗口边缘续接点维持
              白底品牌描边+外向箭头（数据在窗口外延续）。
              聚焦模式（第三十二轮）：非聚焦系列降透明 */}
          {endpointBadges.map((b) => {
            const se = b.kind === 'S' || b.kind === 'E';
            const dim = litKeys != null && !litKeys.includes(b.key.split('|')[0]);
            if (se) {
              return (
                <span
                  key={`ep-${b.key}`}
                  title={
                    b.kind === 'S'
                      ? '起点（该配置首个有价周）'
                      : '截止（其后连续数周无数据）'
                  }
                  style={{
                    position: 'absolute',
                    left: b.x,
                    top: b.y,
                    width: 8,
                    height: 8,
                    transform: 'translate(-50%, -50%)',
                    borderRadius: '50%',
                    boxSizing: 'border-box',
                    background: b.color,
                    border: '1.5px solid #fff',
                    boxShadow: '0 0 0 1px rgba(0,0,0,0.08)',
                    pointerEvents: 'none',
                    zIndex: 8,
                    opacity: dim ? 0.15 : undefined,
                  }}
                />
              );
            }
            return (
              <span
                key={`ep-${b.key}`}
                title={
                  b.kind === 'in'
                    ? '左侧还有更早的价格数据，可拉长时间范围查看'
                    : '右侧还有更新的价格数据，可拉长时间范围查看'
                }
                style={{
                  position: 'absolute',
                  left: b.x,
                  top: b.y,
                  width: 8,
                  height: 8,
                  transform: 'translate(-50%, -50%)',
                  borderRadius: '50%',
                  boxSizing: 'border-box',
                  background: color.canvas,
                  border: `2px solid ${b.color}`,
                  pointerEvents: 'none',
                  zIndex: 8,
                  opacity: dim ? 0.15 : undefined,
                }}
              />
            );
          })}
          {/* 系列名称小药丸：统一灰字不取品牌色，点击隐藏该产品，恢复统一走图例。
              指引线默认隐藏，悬停药丸才显示该系列的起点引线；隐藏项不生成药丸或引线。
              zIndex 9 = 全图层最上；悬停折线聚焦时非聚焦药丸降透明。 */}
          {(() => {
            return (
              <>
                {/* 名称引线（第八十二轮）：默认全部隐藏，悬停名称药丸时画该系列
                    起点连接线（zIndex 8，徽标层之下、药丸之下） */}
                <svg
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                    pointerEvents: 'none',
                    zIndex: 8,
                  }}
                >
                  {labelPlan.names
                    // 引线只属于悬停名称药丸；量带悬停借同一高亮通道时不画（否则从名称带拉出一条
                    // 横穿绘图区的长线，真机可见）
                    .filter((nm) => nm.seriesKey === hoverNameKey && volHover == null)
                    .map((nm) => (
                      <line
                        key={`ld-${nm.seriesKey}`}
                        x1={nm.x + nm.w + 3}
                        y1={nm.y + nm.h / 2}
                        x2={nm.anchorX - 8}
                        y2={nm.anchorY}
                        stroke={color.hairlineStrong}
                        strokeWidth={1}
                        opacity={0.9}
                      />
                    ))}
                </svg>
                {labelPlan.names.map((nm) => (
                  <ZoneNamePill
                    key={`nm-${nm.seriesKey}`}
                    nm={nm}
                    series={seriesByKey.get(nm.seriesKey)!}
                    romramByKey={romramByKey}
                    brand={brandByKey.get(nm.seriesKey) ?? ''}
                    deltaPct={lifecycleDeltas.get(nm.seriesKey) ?? null}
                    dimmed={litKeys != null && !litKeys.includes(nm.seriesKey)}
                    maxZoneRight={geom.plotLeft - 4}
                    hideBrand={props.hidePillBrand}
                    onToggle={(k) => props.onToggleHidden?.(k)}
                    onHover={setHoverNameKey}
                  />
                ))}
              </>
            );
          })()}
          {/* 图层标注（2026-11-06）：名称带列顶部写清每层是什么、单位是什么。
              2026-11-10 审计修（量价页图例去重）：浮动「成本·模拟」胶囊删除——
              成本层已由顶部图例行（成本·模拟）、图内成本细线与价格节头「价格 / 成本」
              承载，胶囊是第二处浮动标注（同名元素一次呈现原则）；价格系列名称药丸
              是系列锚点，保留不动 */}
          {props.paneLabels && geom && nameZoneWProp != null && (() => {
            const left = Math.max(2, geom.plotLeft - nameZoneWProp + 4);
            const plotBottom = geom.plotTop + geom.plotHeight;
            // 三轮（2026-11-07 Eason「标题还是不好」，稳定版 head 版式）：前两轮标题都落在名称带列、
            // 与 Y 刻度字同一行（读成「1.1K – 价格」「400 – 销量」），价格标题还随最高药丸漂到图中段。
            // head = 标题独占行、左缘 = 图左缘（轴列左缘，两标题一条竖线）：价格标题在图顶行
            // （刻度字之上留 8px），销量标题在量带左上（价格最低刻度字之下留 8px）；位置只由版式定，不随数据
            const head = props.paneLabelLayout === 'head';
            const titleLeft = head ? 0 : left;
            // 徽标文案随口径（2026-12-04 审计 A-09）：模拟 / 混合 / PSI，与量带上的徽标同源（salesSourceBadge）；
            // 此前是布尔「模拟」，真实与模拟并存的「混合」口径在这里被标成「模拟」
            const pane = (key: string, top: number, title: string, unit: string, badge: string | null, compactH = false): JSX.Element => (
              <span
                key={key}
                data-testid={`pane-label-${key}`}
                style={{ position: 'absolute', left: titleLeft, top, display: 'inline-flex', alignItems: 'center', gap: head ? 6 : 4, height: compactH ? 14 : 16, whiteSpace: 'nowrap', pointerEvents: 'none', zIndex: 6 }}
              >
                {title && <span style={head ? PANE_TITLE_TEXT : { fontSize: 11, lineHeight: '16px', fontWeight: 600, color: color.body }}>{title}</span>}
                <span style={head ? (title ? PANE_TITLE_UNIT : { ...PANE_TITLE_UNIT, fontSize: 12, fontWeight: 600, lineHeight: compactH ? '14px' : PANE_TITLE_UNIT.lineHeight }) : { fontSize: 11, lineHeight: '16px', fontWeight: title ? 400 : 600, color: color.mute }}>{unit}</span>
                {badge && <span style={SIM_BADGE}>{badge}</span>}
              </span>
            );
            // 二轮重排（Eason「位置有点奇怪」）：节头不再浮在层边缘——
            // 价格节头贴最高那颗名称药丸上方（成为药丸组的组头）；
            // 销量节头贴销量带顶，销量归属药丸移到节头同一行右侧（成组，不再悬空带中）。
            const zonePills = labelPlan.names.filter((nm) => nm.zone);
            const priceHeaderY = head
              ? (props.paneLabelPriceTop ?? paneTitleTopOf(geom.plotTop))
              : zonePills.length
                ? Math.max(2, Math.min(...zonePills.map((nm) => nm.y)) - 19)
                : Math.max(2, geom.plotTop - 19);
            const volHeaderY = head ? plotBottom + VOL_TITLE_DROP : plotBottom + 3;
            return (
              <>
                {pane('price', priceHeaderY, props.costs ? '价格 / 成本' : '', currencyCodeOf(currency), null, head && props.paneLabelPriceTop != null && !props.costs)}
                {/* 销量节头徽标接口径（2026-11-18）：PSI 真实销量不标「模拟」（此前硬编码 true
                    在真实口径下误标——演示事故级）；模拟口径维持「模拟」，没有销量行不出徽标。归属药丸 title 已有
                    PSI/模拟口径切换（salesSourceOf） */}
                {volOn && props.volumeInline !== true && pane('volume', volHeaderY, '销量', '台', salesSourceBadge() || null)}
              </>
            );
          })()}
          {/* offer 图标（仅周视图；点击浮窗） */}
          {offerMarkers.map((m) => (
            <OfferPopover
              key={m.key}
              x={geom.plotWidth <= 16 ? geom.plotLeft + geom.plotWidth / 2 : Math.max(geom.plotLeft + 8, Math.min(m.x, geom.plotLeft + geom.plotWidth - 8))}
              y={m.y}
              offer={m.offer}
            />
          ))}
          {/* 快照取证弹窗（第一百四十轮追补）：入口在悬停明细每行行尾（图面不画
              图标，第一百一十四轮撤图面悬停图标的原则不变）；图下明细表取证列
              仍各有一份入口，两路同弹窗 */} 
          {/* 悬停列上只画品牌色小圆点；月/季下钻仍由点击有值点（±HIT_PX）触发 */}
          </>)}
        </>
      )}
    </div>
    {props.timeTrackSlot}
    {bottomBandNode}
    {!tipBandOn &&
      rangeActive &&
      geom != null &&
      rulerModel != null &&
      !rulerModel.single &&
      brushDragRef.current?.moved !== true &&
      rangeSummaryModel != null &&
      rangeSummaryModel.rows.length >= 1 &&
      rangeSummaryBox != null &&
      rangeSummaryBox.side === 'below' && (
        <div
          data-testid="range-summary-dock"
          style={{
            display: 'flex',
            justifyContent: 'center',
            width: '100%',
            padding: '6px 8px 4px',
            boxSizing: 'border-box',
            flexShrink: 0,
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onMouseMove={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <RangeSummaryCard
            model={rangeSummaryModel}
            box={rangeSummaryBox}
            mode={props.rangeMode ?? 'extreme'}
            docked
            selectable={props.rangeRuler !== false}
            onSelectKey={props.rangeRuler === false ? undefined : (key) => setActiveRulerKey(key)}
            onHoverKey={setHoverNameKey}
            onCardHoverChange={(entering) => {
              setSummaryHover(entering);
              if (entering) clearHover();
            }}
            onAskAiRange={props.onAskAiRange ? () => props.onAskAiRange?.(buildAskAiRangePrompt()) : undefined}
          />
        </div>
      )}
    </>
  );
}
