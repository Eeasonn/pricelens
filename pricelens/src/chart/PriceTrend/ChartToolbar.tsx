// ============================================================
// 图顶工具行（第五十二轮单行三区 → 第五十四轮追补抽为独立组件）：
// 左 = 币种符号 + Y 轴设置齿轮（每格高度/刻度线/自动压缩/折线样式弹层）
//     + 折后价/RRP 粗细线胶囊；
// 右 = 大促档期 / offer 权益 圆框组 + 「多平台比价」胶囊按钮 + 「⋯ 更多」二级菜单。
// 第五十六轮（领导页面清洁要求）：最高/最低价、价格变化提醒不是主要功能——
// 从常驻圆框组撤出，收进「⋯ 更多」Popover（默认关闭；启用时 ⋯ 按钮带蓝点
// 提示有隐藏的激活功能）。
// 本轮：多平台比价从 ⋯ 菜单上浮为带文字的胶囊按钮（单一显性入口，避免分叉）；
// ⋯ 菜单只保留最高/最低价标注与价格变化提醒两个开关。
// 第五十四轮追补（用户反馈）：
// ① 圆框组居右（原 margin auto 居中）——右侧空间留白可读性更好；
// ② 阈值数值占位定宽（≥ 5% / ≥ 12.5% 同宽）——拖滑杆时组宽不再逐帧抖动；
// ③ 分离模式下本行在面板网格上方常驻一条（index 层渲染），统一控制全部面板，
//    面板内不再渲染各自的设置行（Chart chrome=false）。
// 第一百八十三轮（Eason，两行定版）：pills 模式 = 药丸行专属——药丸区居中。
// 本轮（Eason 拍板回退+上移）：①齿轮与「隐藏对比产品」上移到工具行（大促/权益
// 那一行）居左——新增 cluster 模式（只出左簇）；②分离模式药丸带回归各面板内
// （index 层），pills 模式只在合并模式渲染、仅承载药丸；③圆形图标钮 20 → 24，
// 与 small 按钮/Segmented 同高（隐藏对比产品此前 61px 过高，改 24）。
// 第一百九十轮（外部 UX 审计落地）：齿轮「Y 轴显示设置」与「⋯ 更多」两处弹层
// 改受控 + useTopEscClose——此前非受控 trigger="click" 自身不响应 Esc（外层
// 浮窗又已让位给它），Esc 成死区；现每次 Esc 只关最上层弹层、焦点归还触发按钮。
// A1 收口（2026-11-02 Eason 拍板）：Y 轴上限/下限/自适应从轴列顶部竖排卡片
// 移驻本行左簇（YLimitInputs 横排）——原卡片撑起 126px 图顶带却只占 63px 宽，
// 其余整条空白；移驻后图顶带只剩档位小标与顶格刻度，收到 16px。
// 2026-11-28（Eason）：①折线样式（阶梯 | 平滑）从齿轮弹层上移到工具行左簇、齿轮旁的主屏
// 位置；「自适应」档退役（不再按粒度 周=阶梯 / 月季=平滑），任何粒度缺省平滑。
// ②大促档期 / 促销权益作为次要信息收回 ⋯ 菜单（与 11-26 的对调再对调），组框只剩「量」。
// ③新增「缺周沿用」开关：中间只缺一周的缺口按上一周价格画平（2026-12-09 Eason：「缺周延用的功能放出来放到图例右边」，从 ⋯ 菜单外置到工具行图例右侧）。
// ============================================================
import { Checkbox, ConfigProvider, Popover, Segmented, Select, Slider, Tooltip } from 'antd';
import { MoreOutlined, SettingOutlined } from '@ant-design/icons';
import { forwardRef, useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { CurrencyMode } from '../../dataModel/types';
import { useAdminViews } from '../../access/role';
import { filterBarTheme } from '../../components/FilterBar';
import { useTopEscClose } from '../../components/ProductPicker/pickerBits';
import { useNarrowViewport } from '../../state/useNarrowViewport';
import { color, fontSize, radius, selectAccent, selectSoft, selectSoftInk, shadow } from '../../theme/tokens';
import type { LineShapeChoice } from './chartModel';
import { CarryGapToggle } from './ChartToolRow';
import ScaleSlider from './ScaleSlider';
import YLimitInputs, { type YLimitState } from './YLimitInputs';

/** 齿轮弹层功能开关键：scale = 每格高度滑杆；yTicks = Y 刻度线；tiers = 价格档位；
 *  lineShape = 折线样式（2026-11-28 起在工具行主屏，不在齿轮弹层）。 */
export type ChartToolbarFeature = 'scale' | 'yTicks' | 'tiers' | 'lineShape';

export interface ChartToolbarProps {
  /** 布局槽位：all = 单行全套（齿轮+插槽 左、大促/⋯ 右，量价/多平台图表内用）；
   *  actions = 只显示右侧功能；cluster = 只显示左簇（齿轮+阶梯平滑+插槽）；
   *  gear = 只显示设置齿轮；lineShape = 只显示「阶梯｜平滑」切换；
   *  unified = 方案 1 唯一「⚙ 设置」按钮 + 双栏合并弹层（合原 ⚙ + ⋮ + 阶梯平滑 + 缺周沿用）；
   *  pills = 药丸行（合并模式专用，仅居中图例）。 */
  mode?: 'all' | 'actions' | 'pills' | 'cluster' | 'gear' | 'lineShape' | 'unified';
  /** 左簇收进齿轮（2026-11-05 Eason：「这些功能就收到左边的设置图标里」）：true =
   *  「隐藏对比产品」插槽与 Y 轴范围（自适应/上限/下限）不再占工具行，改渲染在
   *  齿轮弹层顶部（分区 对比产品 / Y 轴范围）。仅价格走势主页传（量价页
   *  priceTypesAfter 槽 = 销毛成本开关，保持原位不受影响）。 */
  compactLeft?: boolean;
  /** 齿轮弹层功能可见性（2026-11-04 WP6：预测页等复用方按需收窄）；
   *  默认全 true = 不改既有行为。false 的功能整块不渲染（含相关说明与 dirty 判断）。 */
  featureVisibility?: Partial<Record<ChartToolbarFeature, boolean>>;
  /** 顶部居中的系列页签（由看板层注入，避免页签占用图表底部时间区域）。
   *  第一百七十八轮起 = 看板合并模式把产品药丸带注入工具行中区（行内居中、
   *  底部与折后价/RRP 对齐），不再是绝对定位浮层 */
  legend?: ReactNode;
  /** 以下齿轮弹层所需项仅在渲染齿轮的模式（all/cluster）必传；pills 纯药丸行可省 */
  currency?: CurrencyMode;
  sliderScale?: number;
  onSliderScale?: (v: number) => void;
  /** Y 刻度线（第九十一轮恢复）：开 = 刻度值+短横线；关 = 仅价格档位（居中整块） */
  showYTicks?: boolean;
  onShowYTicks?: (v: boolean) => void;
  /** 价格档位带开关（第一百九十三轮，Eason）：与 Y 刻度线独立，两个轴各自显隐 */
  showTiers?: boolean;
  onShowTiers?: (v: boolean) => void;
  /** 档位开关是否可用（2026-11-02）：量价成本柱模式档位无意义、强制不画，开关隐藏并改提示 */
  showTiersToggle?: boolean;
  /** 价格档位的「本页默认值」（第196轮整改2，Eason）：价格走势页默认翻转为关后传
   *  false——齿轮「已修改」蓝点按与默认值的偏离判断；缺省 true = 量价页等旧调用方不变 */
  tiersDefault?: boolean;
  /** 分图 Y 轴拉齐（2026-12-03 Eason：默认拉齐，可在设置齿轮取消勾选改为逐面板自适应）；
   *  仅分图模式传入 onYAlign，合并图不渲染 */
  yAlign?: boolean;
  onYAlign?: (v: boolean) => void;
  /** 折线样式（2026-11-28 Eason：从齿轮弹层上移到工具行左簇主屏；自适应档退役）。
   *  两档：阶梯 = 方形折角；平滑 = 圆滑曲线（任何粒度的默认）。传 onLineShape 才渲染 */
  lineShape?: LineShapeChoice;
  onLineShape?: (v: LineShapeChoice) => void;
  /** 折后价/RRP 显隐（收进 ⋯ 菜单，控件外形与原先工具行胶囊一致；默认只显示折后价） */
  priceTypes?: { discounted: boolean; rrp: boolean };
  onPriceTypeToggle?: (key: 'discounted' | 'rrp', next: boolean) => void;
  /** 齿轮之后的插槽：全局「隐藏对比产品」（cluster/all 模式下与齿轮同簇） */
  priceTypesAfter?: ReactNode;
  /** Y 轴范围控件（A1 收口，2026-11-02 Eason）：上限/下限/自适应横排进驻工具行，
   *  替代原轴列顶部竖排卡片——图顶带 126px 只剩档位小标与顶格刻度，收到 16px。
   *  onYLimit + yRangeScale 同时传入才渲染（量价页等无 Y 范围编辑的调用方不传 = 零影响） */
  yLimit?: YLimitState;
  /** 多图逐面板自定义 Y 轴范围时，只要任意面板存在有效限位即为 true（避免悬停不同面板导致 ⚙ 角标闪烁） */
  hasAnyYLimit?: boolean;
  /** 图表整体是否具备 Y 轴范围调节能力（独立于当前鼠标悬停面板的 yRangeScale，避免悬停折线全隐面板时 ⚙ 角标跳变） */
  yLimitCapable?: boolean;
  onYLimit?: (kind: 'min' | 'max', v: number | null) => void;
  /** 当前生效共享轴（合并图 yCfg 或分图 splitYCfg）：自动值与刻度缩写来源；空 = 不渲染 */
  yRangeScale?: { min: number; max: number; interval: number } | null;
  /** Y 轴范围编辑器作用的对象（第六轮待办②）：分图逐面板 Y 时 = 当前面板主品名，弹层标题写「Y 轴范围 · <主品名>」 */
  yLimitScopeLabel?: string;
  onlyMainActive?: boolean;
  panelOptions?: { key: string; label: string }[];
  activePanelKey?: string | null;
  onSelectPanel?: (key: string) => void;
  /** 齿轮弹层显隐回调：分图逐面板 Y 轴时用于冻结悬停面板切换，防止鼠标移出弹层时劫持提交目标 */
  onGearOpenChange?: (open: boolean) => void;
  /** 行尾次级入口插槽（第一百八十九轮定版）：多平台对比入口/返回钮——分隔线 +
      轻量文字钮，与大促/权益显示设置同排但不混入 ⋯ 菜单，保证可发现性 */
  compareEntry?: ReactNode;
  /** 多平台对比入口（2026-12-01 C1-2：从工具行尾收进 ⋯ 菜单「视图」组首位）；不传 = 菜单无此项 */
  onOpenPlatformCompare?: () => void;
  /** 悬停页签比率（收进 ⋯；默认周环比） */
  tipMode?: 'discount' | 'wow';
  onTipMode?: (v: 'discount' | 'wow') => void;
  /** 图上价格标签密度（收进 ⋯；默认精简）。labelModeLabel = 该行前缀文案
   *  （默认「价格显示」；预测页复用时传「周标签密度」等更贴切的口径） */
  labelMode?: 'detail' | 'compact' | 'mixed';
  labelModeLabel?: string;
  onLabelMode?: (v: 'detail' | 'compact') => void;
  /** 时点摘要（收进 ⋯；默认隐藏）。不传 onPointPanelToggle = 菜单里不出现 */
  pointPanelOpen?: boolean;
  onPointPanelToggle?: () => void;
  /** 大促档期 / 促销权益开关（2026-11-28 Eason：收回 ⋯ 菜单）：两个回调都传才渲染
   *  （下钻弹窗等不传 = 不渲染） */
  promoBandsOn?: boolean;
  onPromoBandsOn?: (v: boolean) => void;
  offersOn?: boolean;
  onOffersOn?: (v: boolean) => void;
  /** 促销权益在当前图上能否生效（2026-11-29 审计修复 P2-25）：促销徽章标在周级价格点上，
   *  月 / 季粒度不画。false = 菜单项禁用并注明「仅周粒度」、不显示为勾选、⋯ 不亮蓝点；
   *  开关状态原样保留，回到周粒度继续生效。缺省 = 可生效（既有调用方零变化） */
  offersAvailable?: boolean;
  changeThreshold?: number | null;
  onChangeThreshold?: (v: number | null) => void;
  // ---- 第196轮整改5（量层，Eason）：「量」开关 = 组框首位，默认关、视觉同组框
  //      Checkbox 语言。2026-11-17（Eason）：大促档期/促销权益两开关收进 ⋯ 菜单，
  //      组框只剩 量 + 销毛率；量层形态「柱|面积」切换已退役（恒柱）。
  //      2026-11-26：销毛率收进 ⋯、大促权益放回组框；2026-11-28（Eason）：大促档期 /
  //      促销权益再收回 ⋯（次要信息），组框只剩「量」。仅价格走势页（index 层 actions
  //      行）传入，其余调用方零变化 ----
  /** 量层开关（缺省不传 = 不渲染量控件） */
  volumeOn?: boolean;
  /** 量层开关提交 */
  onVolumeOn?: (v: boolean) => void;
  /** 量层形态（柱|面积；开启后才出现） */
  volumeMode?: 'bar' | 'area';
  /** 量层形态提交 */
  onVolumeMode?: (v: 'bar' | 'area') => void;
  /** 「缺周沿用」（2026-11-28 Eason）：中间只缺一周的缺口按上一周价格画平（沿用周空心点、
   *  悬停卡标「沿用」，不进任何派生计算）。缺省不传 = ⋯ 菜单里不出这一项 */
  carryGapOn?: boolean;
  /** 缺周沿用开关提交 */
  onCarryGapOn?: (v: boolean) => void;
  /** 缺周沿用在当前粒度/价格口径下是否可生效（仅周粒度且显示折后价时为 true） */
  carryGapAvailable?: boolean;
  /** 禁用原因悬停文案 */
  carryGapDisabledReason?: string;
  /** 摆位图「补全历史价」（2026-12-12 P-B 收进 ⚙ 设置左栏；开启时 ⚙ 亮蓝标并在工具行出轻量状态条） */
  placementHistoryOn?: boolean;
  placementHistoryCount?: number;
  onPlacementHistoryOn?: (v: boolean) => void;
  /** 2026-12-14 摆位图「仅补近 N 周」回溯窗口：null = 全部历史；正整数 N = 仅回溯最近 N 期 */
  placementHistoryWeeks?: number | null;
  placementHistoryUnit?: string;
  onPlacementHistoryWeeks?: (weeks: number | null) => void;
  /** 呈现方式切换（2026-11-02 Eason：经典/成本柱收进 ⋯ 菜单首行，不再占工具行）——
   *  传入即在 ⋯ 弹层最上方以「呈现 [控件]」一行渲染 */
  presentationSlot?: ReactNode;
  /** ⋯ 更多菜单只保留价格变化提醒开关。
   *  时点摘要（PointPanel）自第112轮起由标题行「时点摘要」按钮手动展开 */
}

/** 折后价/RRP 切换胶囊（第五十二轮）：图例页签同款外形，品牌色点的位置改「一条粗 /
 *  一条细」的线演示——粗线 = 折后价主价（图上 3px/2px）、细线 = RRP 参照（图上 1.5px/1px），
 *  与图上两级线宽一一对应；关闭态 = 虚线边 + 降透明（与图例隐藏态同语言） */
function PriceTypePill(props: { on: boolean; thick?: boolean; label: string; title: string; onToggle: (next: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={props.on}
      title={props.title}
      onClick={(e) => {
        e.stopPropagation();
        props.onToggle(!props.on);
      }}
      className="lpl-hit"
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        height: 20,
        padding: '0 8px',
        fontSize: 11,
        lineHeight: '18px',
        borderRadius: radius.pill,
        cursor: 'pointer',
        flexShrink: 0,
        background: color.canvas,
        border: `1px ${props.on ? 'solid' : 'dashed'} ${props.on ? color.hairline : color.hairlineStrong}`,
        opacity: props.on ? 1 : 0.45,
        transition: 'border-color 160ms ease, background-color 160ms ease, opacity 160ms ease, box-shadow 160ms ease',
      }}
    >
      <span
        aria-hidden
        style={{ width: 14, height: 0, borderTop: props.thick ? `3px solid ${color.ink}` : `1.5px solid ${color.mute}`, borderRadius: 2 }}
      />
      <span style={{ color: color.body }}>{props.label}</span>
    </button>
  );
}

/** ⋯ 菜单定宽（2026-12-02 第十轮 Eason「精简一点，稍微小一点」：296 → 224，去装饰图标，开关两列收紧） */
const MENU_W = 224;
const ITEM_TEXT = { fontSize: fontSize.caption, color: color.ink } as const;
const ITEM_NOTE = { fontSize: 11, color: color.mute } as const;
const ITEM_KV_ROW: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, minHeight: 24, padding: '1px 2px', borderRadius: radius.control };
const CHECK_GRID: CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 6, rowGap: 3 };

/** 菜单分组：组标题小号 mute，组间 hairline 分隔（单入口组可隐藏可见标题、保留语义 aria-label） */
function MenuGroup({ title, first, hideTitle, children }: { title: string; first?: boolean; hideTitle?: boolean; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} style={{ borderTop: first ? undefined : `1px solid ${color.hairline}`, paddingTop: first ? 0 : 6, marginTop: first ? 0 : 6 }}>
      {!hideTitle && <div style={{ fontSize: 11, color: color.mute, marginBottom: 4, lineHeight: '14px', letterSpacing: 0 }}>{title}</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>{children}</div>
    </div>
  );
}

/** 菜单项：去掉装饰图标，纯控件 + 整行悬停一句话说明作用 */
function MenuItem({ tip, style, children }: { tip: string; style?: CSSProperties; children: ReactNode }) {
  return (
    <Tooltip title={tip} placement="left" mouseEnterDelay={0.35}>
      <div className="lpl-more-item" style={{ display: 'flex', alignItems: 'center', minHeight: 22, padding: '1px 2px', borderRadius: radius.control, ...style }}>
        <div style={{ minWidth: 0, flex: 1, lineHeight: '18px' }}>{children}</div>
      </div>
    </Tooltip>
  );
}

/** 阈值数值占位宽：滑杆 0~15%、0.5 步进，最长文案「≥ 12.5%」；
 *  定宽后拖动滑杆组宽恒定（第五十四轮追补，用户反馈逐帧抖动） */
const THRESHOLD_TEXT_W = 48;

/** 与左区齿轮同款 20px 圆框图标按钮（第五十六轮「⋯ 更多」复用同一视觉语言）。
 *  必须转发 props.onClick——antd Popover 靠 cloneElement 往子元素注入 wrapper
 *  onClick 来开关弹层，组件内硬编码 onClick 会把 wrapper 丢弃 = 弹层点不开
 *  （wrapper 内部会链回本组件的 origin onClick，兜底 stopPropagation 仍生效）。
 *  同时必须 forwardRef——Popover 要挂 ref 定位锚点 */
const RoundIconButton = forwardRef<HTMLButtonElement, {
  title: string;
  'aria-label': string;
  active?: boolean; // true = 右上角蓝点（有收起的二级功能处于开启态）
  /** 外部注入的点击处理（Popover 的 wrapper）；缺省兜底阻断冒泡 */
  onClick?: (e: ReactMouseEvent) => void;
  children: ReactNode;
}>(function RoundIconButton(props, ref) {
  return (
    <button
      ref={ref}
      type="button"
      title={props.title}
      aria-label={props['aria-label']}
      onClick={props.onClick ?? ((e: ReactMouseEvent) => e.stopPropagation())}
      className="lpl-toolbar-icon"
      style={{
        width: 24,
        height: 24, // 本轮起与 small 按钮/Segmented 同高（原 20，与邻按钮不齐）
        display: 'grid',
        placeItems: 'center',
        padding: 0,
        border: `1px solid ${color.hairline}`,
        borderRadius: 4,
        background: color.canvas,
        color: color.mute,
        cursor: 'pointer',
        position: 'relative',
        flexShrink: 0,
        transition: 'border-color 160ms ease, background-color 160ms ease, color 160ms ease, box-shadow 160ms ease',
      }}
    >
      {props.children}
      {props.active && (
        <i
          aria-hidden
          style={{
            position: 'absolute',
            top: -2.5,
            right: -2.5,
            width: 6,
            height: 6,
            borderRadius: radius.pill,
            background: color.link,
            boxShadow: `0 0 0 1.5px ${color.canvas}`,
          }}
        />
      )}
    </button>
  );
});

export { CarryGapToggle };

export default function ChartToolbar(props: ChartToolbarProps) {
  const adminViews = useAdminViews();
  const mode = props.mode ?? 'all';
  const isUnified = mode === 'unified';
  const showGear = mode === 'all' || mode === 'cluster' || mode === 'gear';
  const showLineShape = mode === 'all' || mode === 'cluster' || mode === 'lineShape';
  const showLeftExtras = mode === 'all' || mode === 'cluster' || mode === 'gear';
  const showRight = mode === 'all' || mode === 'actions';
  // 齿轮功能可见性（featureVisibility）：默认全 true = 既有行为不变
  const featureOn = (feature: ChartToolbarFeature): boolean => props.featureVisibility?.[feature] !== false;
  const showScaleCtl = featureOn('scale');
  const showYTicksCtl = featureOn('yTicks');
  const showTiersCtl = featureOn('tiers') && props.currency === 'usd' && props.showTiersToggle !== false;
  const showShapeCtl = featureOn('lineShape');
  // 大促档期 / 促销权益（2026-11-26 Eason：销毛率收进去，大促权益放出来；2026-11-28 Eason：
  // 大促档期/促销权益作为次要信息收回 ⋯ 菜单，组框只剩「量」）。
  // 2026-12-02：两项各自独立成项——品牌分列视图只接大促档期（品牌图不画促销徽章），
  // 只传一个回调时菜单里只出那一项
  const showPromoBands = props.onPromoBandsOn != null;
  const showOffers = props.onOffersOn != null;
  // 促销权益的生效态 = 开着 且 当前图能画（月 / 季粒度画不了）：勾选显示与 ⋯ 蓝点都看它
  const offersAvailable = props.offersAvailable !== false;
  const offersEffective = props.offersOn === true && offersAvailable;
  const showMarks = props.onChangeThreshold != null;
  const showCarry = props.onCarryGapOn != null;
  const hasDisplay =
    props.onPriceTypeToggle != null ||
    props.onTipMode != null ||
    props.onLabelMode != null ||
    props.onPointPanelToggle != null;
  const hasLayerChecks = props.onVolumeOn != null || showPromoBands || showOffers;
  const hasLayer = hasLayerChecks || (props.onPriceTypeToggle != null && props.priceTypes != null);
  const hasMarkChecks = showMarks || props.onPointPanelToggle != null;
  const hasMark = props.onLabelMode != null || hasMarkChecks || props.onTipMode != null;
  const hasView = props.onOpenPlatformCompare != null || props.presentationSlot != null;
  const showMore = hasDisplay || showMarks || hasLayer || hasView;
  // ⋯ 按钮 title 随实际收进的项生成（预测页等复用方只收部分项时不再罗列无关词；缺周沿用已外置主屏自显状态）
  const moreItems = [
    props.onVolumeOn != null ? '量' : null,
    showPromoBands ? '大促档期' : null,
    showOffers ? '促销权益' : null,
    props.onPriceTypeToggle != null ? '折后价' : null,
    props.onTipMode != null ? '页签显示' : null,
    props.onLabelMode != null ? (props.labelModeLabel ?? '价格显示') : null,
    props.onPointPanelToggle != null ? '时点摘要' : null,
    showMarks ? '价格变化提醒' : null,
    props.onOpenPlatformCompare != null ? '多平台对比' : null,
    props.presentationSlot != null ? '呈现方式' : null,
  ].filter((item): item is string => item != null);
  // 收进 ⋯ 的项离开默认值，或标注开关打开 = 按钮右上角蓝点（缺周沿用外置在主屏自显状态，不计入 ⋯ 蓝点）
  const secondaryActive =
    props.volumeOn === true ||
    (showPromoBands && props.promoBandsOn === true) ||
    (showOffers && offersEffective) ||
    (props.onPriceTypeToggle != null && props.priceTypes != null && (!props.priceTypes.discounted || props.priceTypes.rrp)) ||
    (props.onTipMode != null && props.tipMode === 'discount') ||
    (props.onLabelMode != null && props.labelMode === 'detail') ||
    props.pointPanelOpen === true ||
    props.changeThreshold != null;
  const limitInputsOn = Boolean(props.compactLeft && props.onYLimit != null && props.yRangeScale != null);
  const limitFeatureCapable =
    props.yLimitCapable != null
      ? Boolean(props.compactLeft && props.onYLimit != null && props.yLimitCapable)
      : limitInputsOn;
  const hasLimitActive =
    props.hasAnyYLimit === true ||
    (props.yRangeScale != null && props.yLimit != null && (props.yLimit.min != null || props.yLimit.max != null));
  // 折线样式 2026-11-28 起在主屏自显状态，不计入齿轮「已修改」
  const gearDirty =
    (props.compactLeft === true && props.onlyMainActive === true) ||
    (limitFeatureCapable && hasLimitActive) ||
    (showScaleCtl && props.sliderScale != null && Math.abs(props.sliderScale - 1) > 0.001) ||
    (showYTicksCtl && props.showYTicks === false) ||
    // 第196轮整改2：档位「已修改」= 偏离本页默认值（价格页默认关 → 开 = 蓝点；
    // 缺省 true = 量价页等旧调用方语义不变）
    (showTiersCtl && props.currency === 'usd' && (props.showTiers ?? true) !== (props.tiersDefault ?? true)) ||
    (props.onYAlign != null && props.yAlign === false);
  // 变化提醒阈值滑杆：拖动中仅本地跟随显示（滑杆/数值），松手才提交持久配置
  // ——与每格高度滑杆「松手生效」同一语言，避免拖动全程逐帧触发提醒重算
  const [dragThreshold, setDragThreshold] = useState<number | null>(null);
  // 第一百九十轮（外部 UX 审计落地）：两处弹层改受控并接 Esc 分层关闭——
  // useTopEscClose 仅栈顶浮层响应 Esc（多浮层叠加时不连关），关闭时焦点
  // 归还触发按钮。状态提升到组件体顶层（gearCtl/moreCtl 只是内联 JSX 常量）
  const narrowViewport = useNarrowViewport();
  const [gearOpen, setGearOpen] = useState(false);
  const [v2Open, setV2Open] = useState(false);
  const [v2Pinned, setV2Pinned] = useState(false);
  const v2CloseTimerRef = useRef<number | null>(null);
  const clearV2Timer = (): void => {
    if (v2CloseTimerRef.current != null) {
      window.clearTimeout(v2CloseTimerRef.current);
      v2CloseTimerRef.current = null;
    }
  };
  useEffect(
    () => () => {
      clearV2Timer();
    },
    [],
  );
  const openV2Hover = (): void => {
    if (narrowViewport) return;
    clearV2Timer();
    setV2Open(true);
  };
  const scheduleV2Close = (): void => {
    if (narrowViewport || v2Pinned) return;
    clearV2Timer();
    v2CloseTimerRef.current = window.setTimeout(() => {
      v2CloseTimerRef.current = null;
      setV2Open(false);
    }, 180);
  };
  const toggleV2Click = (): void => {
    clearV2Timer();
    if (v2Pinned) {
      setV2Pinned(false);
      setV2Open(false);
    } else {
      setV2Pinned(true);
      setV2Open(true);
    }
  };
  const historyUnit = props.placementHistoryUnit ?? '周';
  const resolvedHistoryWeeks: number | null =
    props.placementHistoryWeeks === undefined
      ? 4
      : typeof props.placementHistoryWeeks === 'number' && props.placementHistoryWeeks >= 1
        ? props.placementHistoryWeeks
        : null;
  const historySelectVal = resolvedHistoryWeeks === null ? 'all' : String(resolvedHistoryWeeks);
  const presetHistoryWeeks =
    historyUnit === '月' ? [2, 3, 4, 6] : historyUnit === '季' ? [1, 2, 4] : [2, 4, 8, 12];
  const numericHistoryWeeks =
    resolvedHistoryWeeks != null && !presetHistoryWeeks.includes(resolvedHistoryWeeks)
      ? [...presetHistoryWeeks, resolvedHistoryWeeks].sort((a, b) => a - b)
      : presetHistoryWeeks;
  const historyScopeOptions = [
    ...numericHistoryWeeks.map((n) => ({ value: String(n), label: `近 ${n} ${historyUnit}` })),
    { value: 'all', label: '全部' },
  ];
  const [moreOpen, setMoreOpen] = useState(false);
  const updateGearOpen = (next: boolean): void => {
    if (!next) {
      clearV2Timer();
      setV2Open(false);
      setV2Pinned(false);
    }
    setGearOpen(next);
    props.onGearOpenChange?.(next);
  };
  useTopEscClose(gearOpen, () => updateGearOpen(false));
  useTopEscClose(moreOpen, () => setMoreOpen(false));
  // 左区齿轮弹层（对比产品 / Y 轴范围 / 每格高度 / 显示开关）；pills 模式下与「隐藏对比品」
  // 按钮同簇渲染（下方分支），其余模式原地渲染
  const gearCtl = (
    <Popover
      trigger="click"
      open={gearOpen}
      onOpenChange={updateGearOpen}
      placement="bottomLeft"
      content={
        // 2026-12-04（Eason「更合理的设计一下齿轮内内容，使其排列更整洁」）：三组内容统一节奏——
        // ① 对比产品 ② Y 轴范围 + 每格高度 ③ 显示开关两列对齐；说明文字不再平铺在弹层里，
        // 全部收进悬停提示（功能一项不减）
        <div style={{ width: props.compactLeft && props.onYLimit != null ? 288 : 236 }}>
          {(() => {
            const compareOn = props.compactLeft && props.priceTypesAfter != null;
            const hasPanelPicker = Boolean(props.compactLeft && props.panelOptions && props.panelOptions.length > 1 && props.onSelectPanel);
            const limitOn = Boolean(props.compactLeft && props.onYLimit != null && (props.yRangeScale != null || hasPanelPicker));
            const scaleOn = showScaleCtl;
            const ticksOn = showYTicksCtl;
            const tiersOn = showTiersCtl;
            const alignOn = props.onYAlign != null;
            const checksOn = ticksOn || tiersOn || alignOn;
            const divider = <div style={{ borderTop: `1px solid ${color.hairline}`, margin: '12px 0' }} />;
            const title = (text: string, hint?: string) => (
              <div title={hint} style={{ fontSize: 12, color: color.mute, marginBottom: 8 }}>{text}</div>
            );
            const check = (
              checked: boolean,
              text: string,
              hint: string | undefined,
              onChange: (next: boolean) => void,
            ) => (
              <Checkbox checked={checked} onChange={(e) => onChange(e.target.checked)}>
                <span style={{ fontSize: 12 }} title={hint}>{text}</span>
              </Checkbox>
            );
            return (
              <>
                {compareOn && (
                  <>
                    {title('对比产品')}
                    {props.priceTypesAfter}
                    {(limitOn || scaleOn || checksOn) && divider}
                  </>
                )}
                {limitOn && (
                  <>
                    {title(`Y 轴范围${props.yLimitScopeLabel ? ` · ${props.yLimitScopeLabel}` : ''}`)}
                    {hasPanelPicker && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
                        {props.panelOptions!.map((opt) => {
                          const on = opt.key === props.activePanelKey;
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              aria-pressed={on}
                              title={opt.label}
                              onClick={() => props.onSelectPanel!(opt.key)}
                              style={{
                                height: 20,
                                padding: '0 8px',
                                borderRadius: radius.pill,
                                border: `1px solid ${on ? selectAccent : color.hairline}`,
                                background: on ? selectSoft : color.canvas,
                                color: on ? selectSoftInk : color.body,
                                fontSize: 11,
                                fontWeight: on ? 600 : 400,
                                cursor: 'pointer',
                                maxWidth: 160,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {limitInputsOn ? (
                      <YLimitInputs scale={props.yRangeScale as NonNullable<ChartToolbarProps['yRangeScale']>} limit={props.yLimit ?? { min: null, max: null }} onLimit={props.onYLimit as NonNullable<ChartToolbarProps['onYLimit']>} />
                    ) : (
                      <div style={{ fontSize: 12, color: color.mute }}>当前面板暂无可见折线</div>
                    )}
                  </>
                )}
                {scaleOn && (
                  <div style={{ marginTop: limitOn ? 14 : 0 }}>
                    {title('每格高度', '拖动松手后生效，双击复位')}
                    <ScaleSlider scale={props.sliderScale ?? 1} onCommit={props.onSliderScale ?? (() => {})} />
                  </div>
                )}
                {checksOn && (
                  <>
                    {(compareOn || limitOn || scaleOn) && divider}
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 12, rowGap: 8 }}>
                      {ticksOn && check(
                        props.showYTicks ?? true,
                        'Y 刻度线',
                        props.currency === 'usd' ? '数值刻度与价格档位可分别显示' : '关闭后 Y 轴刻度与上下限一起收起',
                        (next) => props.onShowYTicks?.(next),
                      )}
                      {/* 价格档位只存在于 USD。本币没有这根轴，开关也不出现；成本柱模式强制不画档位，开关隐藏 */}
                      {tiersOn && check(
                        props.showTiers ?? true,
                        '价格档位',
                        props.showTiersToggle === false ? '成本柱模式只显示价格刻度，不显示价格档位' : undefined,
                        (next) => props.onShowTiers?.(next),
                      )}
                      {alignOn && check(
                        props.yAlign ?? true,
                        '分图 Y 轴拉齐',
                        '默认拉齐同一价格刻度；取消后每张分图按自身数据自适应',
                        (next) => props.onYAlign?.(next),
                      )}
                    </div>
                  </>
                )}
              </>
            );
          })()}
          {/* 折线样式 2026-11-28 起已上移工具行主屏（齿轮旁），不再占弹层 */}
        </div>
      }
    >
      <RoundIconButton
        title={gearDirty ? `${props.compactLeft ? '图表显示设置' : 'Y 轴显示设置'}（已修改）` : props.compactLeft ? '图表显示设置' : 'Y 轴显示设置'}
        aria-label={props.compactLeft ? '图表显示设置' : 'Y 轴显示设置'}
        active={gearDirty}
      >
        <SettingOutlined style={{ fontSize: 12 }} />
      </RoundIconButton>
    </Popover>
  );

  // 统一设置弹层（mode="unified"）已开启/偏离默认的项计数（1.0 主面板 + 2.0 二级菜单）
  const v1ActiveCount =
    (props.onLabelMode != null && (props.labelMode === 'detail' || props.labelMode === 'mixed') ? 1 : 0) +
    (props.onVolumeOn != null && props.volumeOn === true ? 1 : 0) +
    (showPromoBands && props.promoBandsOn === true ? 1 : 0) +
    (showOffers && offersEffective ? 1 : 0) +
    (props.onPriceTypeToggle != null && props.priceTypes != null && (!props.priceTypes.discounted || props.priceTypes.rrp) ? 1 : 0) +
    (showShapeCtl && props.onLineShape != null && props.lineShape === 'step' ? 1 : 0) +
    (showCarry && props.carryGapAvailable !== false && props.carryGapOn === false ? 1 : 0) +
    (props.onPlacementHistoryOn != null && props.placementHistoryOn === true ? 1 : 0) +
    (props.compactLeft === true && props.onlyMainActive === true ? 1 : 0);
  const v2ActiveCount =
    (props.onTipMode != null && props.tipMode === 'discount' ? 1 : 0) +
    (props.pointPanelOpen === true ? 1 : 0) +
    (showMarks && props.changeThreshold != null ? 1 : 0) +
    (limitFeatureCapable && hasLimitActive ? 1 : 0) +
    (showYTicksCtl && props.showYTicks === false ? 1 : 0) +
    (showTiersCtl && props.currency === 'usd' && (props.showTiers ?? true) !== (props.tiersDefault ?? true) ? 1 : 0);
  const unifiedActiveCount = v1ActiveCount + (adminViews ? v2ActiveCount : 0);

  if (isUnified) {
    const compareOn = Boolean(props.compactLeft && props.priceTypesAfter != null);
    const hasPanelPicker = Boolean(props.compactLeft && props.panelOptions && props.panelOptions.length > 1 && props.onSelectPanel);
    const limitOn = Boolean(props.compactLeft && props.onYLimit != null && (props.yRangeScale != null || hasPanelPicker));
    const hasPriceStyleSection =
      props.onLabelMode != null ||
      (props.onPriceTypeToggle != null && props.priceTypes != null) ||
      (showShapeCtl && props.onLineShape != null);
    const hasCompactLayerChecks = showOffers || showPromoBands || props.onVolumeOn != null || showCarry;
    const hasLayerDataSection = hasCompactLayerChecks || props.onPlacementHistoryOn != null;
    const hasV2MarkControls = props.onTipMode != null;
    const hasV2AxisChecks = showYTicksCtl || showTiersCtl || showMarks || props.onPointPanelToggle != null;
    const hasV2TopGroup = hasV2MarkControls || hasV2AxisChecks;
    const hasV2Controls = adminViews && (hasV2TopGroup || limitOn || props.onOpenPlatformCompare != null);
    const v2ShortAnchorBottom = !limitOn && !hasV2MarkControls;
    const divider = <div style={{ borderTop: `1px solid ${color.hairline}`, margin: '10px 0' }} />;
    const sectionHead = (leftText: string, rightText?: string) => (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, fontWeight: 600, color: color.mute, marginBottom: 8 }}>
        <span>{leftText}</span>
        {rightText && <span style={{ fontWeight: 400 }}>{rightText}</span>}
      </div>
    );
    const carryDisabled = props.carryGapAvailable === false;
    const carryTip =
      carryDisabled && props.carryGapDisabledReason
        ? `${props.carryGapDisabledReason}。开启后单周缺采临时沿用上一周价（空心点标示）`
        : '开启后，单周缺采将临时沿用上一有效周价格补点（空心圆点标示、不计入周环比）；连续多周缺采保持断开';

    const v2SubmenuContent = hasV2Controls && v2Open && (
      <div
        data-testid="chart-settings-v2-submenu"
        role="menu"
        aria-label="2.0 功能"
        onMouseEnter={openV2Hover}
        onMouseLeave={scheduleV2Close}
        onClick={(e) => e.stopPropagation()}
        style={
          narrowViewport
            ? {
                marginTop: 8,
                padding: '10px 10px',
                borderRadius: radius.control,
                background: color.canvasSoft,
                border: `1px solid ${color.hairline}`,
                boxSizing: 'border-box',
              }
            : {
                position: 'absolute',
                right: 'calc(100% + 22px)',
                ...(v2ShortAnchorBottom ? { bottom: -12 } : { top: -12 }),
                width: 284,
                maxWidth: 'calc(100vw - 48px)',
                padding: '12px 14px',
                background: color.canvas,
                borderRadius: radius.card,
                boxShadow: shadow.l5,
                boxSizing: 'border-box',
                zIndex: 10,
              }
        }
      >
        {/* 桌面端隐形悬停桥：覆盖主弹层左内边距 + 卡片间距，斜向移入不闪关 */}
        {!narrowViewport && (
          <div
            aria-hidden
            style={{
              position: 'absolute',
              top: -8,
              bottom: -8,
              right: -26,
              width: 28,
            }}
          />
        )}
        {sectionHead('2.0 功能')}
        {hasV2TopGroup && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {props.onTipMode != null && (
              <div style={ITEM_KV_ROW}>
                <span style={{ ...ITEM_TEXT, whiteSpace: 'nowrap' }}>悬停比率</span>
                <Segmented
                  size="small"
                  aria-label="悬停比率"
                  value={props.tipMode ?? 'wow'}
                  onChange={(v) => props.onTipMode!(v as 'discount' | 'wow')}
                  options={[
                    { label: '周环比', value: 'wow' },
                    { label: '折扣率', value: 'discount' },
                  ]}
                />
              </div>
            )}
            {hasV2AxisChecks && (
              <div style={{ ...CHECK_GRID, rowGap: 6, columnGap: 8, marginTop: hasV2MarkControls ? 2 : 0 }}>
                {showYTicksCtl && (
                  <Checkbox checked={props.showYTicks ?? true} onChange={(e) => props.onShowYTicks?.(e.target.checked)}>
                    <span style={ITEM_TEXT}>Y 刻度线</span>
                  </Checkbox>
                )}
                {showTiersCtl && (
                  <Checkbox checked={props.showTiers ?? true} onChange={(e) => props.onShowTiers?.(e.target.checked)}>
                    <span style={ITEM_TEXT}>价格档位</span>
                  </Checkbox>
                )}
                {showMarks && (
                  <Checkbox checked={props.changeThreshold != null} onChange={(e) => props.onChangeThreshold!(e.target.checked ? 0.05 : null)}>
                    <span style={ITEM_TEXT}>涨跌提醒</span>
                  </Checkbox>
                )}
                {props.onPointPanelToggle && (
                  <Checkbox checked={props.pointPanelOpen === true} onChange={() => props.onPointPanelToggle!()}>
                    <span style={ITEM_TEXT}>时点摘要</span>
                  </Checkbox>
                )}
              </div>
            )}
            {showMarks && props.changeThreshold != null && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 2px' }}>
                <Slider
                  style={{ flex: 1, margin: '0 2px' }}
                  min={0}
                  max={15}
                  step={0.5}
                  value={dragThreshold ?? +(props.changeThreshold * 100).toFixed(1)}
                  onChange={(v) => setDragThreshold(+(v as number))}
                  onAfterChange={(v) => {
                    setDragThreshold(null);
                    props.onChangeThreshold!(+(v as number) / 100);
                  }}
                  tooltip={{ formatter: (v) => `≥ ${v ?? 0}%` }}
                />
                <span className="tnum" style={{ ...ITEM_NOTE, whiteSpace: 'nowrap', display: 'inline-block', width: THRESHOLD_TEXT_W, textAlign: 'right' }}>
                  ≥ {dragThreshold ?? +(props.changeThreshold * 100).toFixed(1)}%
                </span>
              </div>
            )}
          </div>
        )}

        {limitOn && (
          <>
            {hasV2TopGroup && divider}
            <div>
              {sectionHead(`Y 轴范围${props.yLimitScopeLabel ? ` · ${props.yLimitScopeLabel}` : ''}`)}
              {hasPanelPicker && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
                  {props.panelOptions!.map((opt) => {
                    const on = opt.key === props.activePanelKey;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        aria-pressed={on}
                        title={opt.label}
                        onClick={() => props.onSelectPanel!(opt.key)}
                        style={{
                          height: 20,
                          padding: '0 8px',
                          borderRadius: radius.pill,
                          border: `1px solid ${on ? selectAccent : color.hairline}`,
                          background: on ? selectSoft : color.canvas,
                          color: on ? selectSoftInk : color.body,
                          fontSize: 11,
                          fontWeight: on ? 600 : 400,
                          cursor: 'pointer',
                          maxWidth: 160,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              )}
              {limitInputsOn ? (
                <YLimitInputs
                  scale={props.yRangeScale as NonNullable<ChartToolbarProps['yRangeScale']>}
                  limit={props.yLimit ?? { min: null, max: null }}
                  onLimit={props.onYLimit as NonNullable<ChartToolbarProps['onYLimit']>}
                />
              ) : (
                <div style={{ fontSize: 12, color: color.mute }}>当前面板暂无可见折线</div>
              )}
            </div>
          </>
        )}

        {props.onOpenPlatformCompare && (
          <>
            {(hasV2TopGroup || limitOn) && divider}
            <button
              type="button"
              className="lpl-text-entry"
              onClick={() => {
                updateGearOpen(false);
                props.onOpenPlatformCompare!();
              }}
              style={{
                width: '100%',
                textAlign: 'left',
                border: 'none',
                background: 'transparent',
                padding: '2px 0',
                font: 'inherit',
                ...ITEM_TEXT,
                fontWeight: 500,
                color: color.link,
                cursor: 'pointer',
              }}
            >
              多平台对比 →
            </button>
          </>
        )}
      </div>
    );

    return (
      <Popover
        trigger="click"
        open={gearOpen}
        onOpenChange={updateGearOpen}
        destroyOnHidden
        placement="bottomRight"
        styles={{ body: { padding: '12px 14px', overflow: 'visible' } }}
        content={
          <ConfigProvider theme={filterBarTheme}>
            <div
              data-testid="chart-unified-settings"
              style={{
                position: 'relative',
                width: 276,
                maxWidth: 'calc(100vw - 48px)',
                boxSizing: 'border-box',
              }}
            >
              {/* 1.0 主面板：价格与样式 */}
              {hasPriceStyleSection && (
                <div>
                  {sectionHead('价格与样式')}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {props.onPriceTypeToggle && props.priceTypes != null && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <PriceTypePill
                          on={props.priceTypes.discounted}
                          thick
                          label="折后价"
                          title="折后价 = 平台在架成交价（主线，粗）"
                          onToggle={(next) => props.onPriceTypeToggle!('discounted', next)}
                        />
                        <PriceTypePill
                          on={props.priceTypes.rrp}
                          label="RRP"
                          title="RRP = 官方建议零售价（参照线，细）"
                          onToggle={(next) => props.onPriceTypeToggle!('rrp', next)}
                        />
                      </div>
                    )}
                    {showShapeCtl && props.onLineShape != null && (
                      <div style={ITEM_KV_ROW}>
                        <span style={{ ...ITEM_TEXT, whiteSpace: 'nowrap' }}>折线样式</span>
                        <Segmented
                          size="small"
                          aria-label="折线样式"
                          value={props.lineShape ?? 'smooth'}
                          onChange={(v) => props.onLineShape!(v as LineShapeChoice)}
                          options={[
                            { label: '阶梯', value: 'step' },
                            { label: '平滑', value: 'smooth' },
                          ]}
                        />
                      </div>
                    )}
                    {props.onLabelMode != null && (
                      <Tooltip title={props.labelMode === 'mixed' ? '各图标价不同，选择后统一应用到全部图' : '统一设置全部图的标价，选择仅极值时只显示最高、最低点'} placement="left" mouseEnterDelay={0.3}>
                        <div style={ITEM_KV_ROW}>
                          <span style={{ ...ITEM_TEXT, whiteSpace: 'nowrap' }}>曲线标价{props.labelMode === 'mixed' && <span style={{ color: color.mute, fontSize: fontSize.caption }}> · 各图不同</span>}</span>
                          <Segmented
                            size="small"
                            aria-label="曲线标价"
                            value={props.labelMode ?? 'compact'}
                            onChange={(v) => props.onLabelMode!(v as 'detail' | 'compact')}
                            options={[
                              { label: '仅极值', value: 'compact' },
                              { label: '全点', value: 'detail' },
                            ]}
                          />
                        </div>
                      </Tooltip>
                    )}
                  </div>
                </div>
              )}

              {/* 1.0 主面板：图层与数据 */}
              {hasLayerDataSection && (
                <>
                  {hasPriceStyleSection && divider}
                  <div>
                    {sectionHead('图层与数据')}
                    {hasCompactLayerChecks && (
                      <div style={{ ...CHECK_GRID, rowGap: 6, columnGap: 8 }}>
                        {showOffers && (
                          <Tooltip title={offersAvailable ? '在价格点上标出赠品 / 分期 / 平台券等促销权益' : '仅周粒度支持促销权益'} placement="left" mouseEnterDelay={0.3}>
                            <div style={!offersAvailable ? { gridColumn: '1 / -1' } : undefined}>
                              <Checkbox checked={offersEffective} disabled={!offersAvailable} onChange={(e) => props.onOffersOn!(e.target.checked)}>
                                <span style={ITEM_TEXT}>促销权益</span>
                                {!offersAvailable && <span style={{ ...ITEM_NOTE, marginLeft: 4 }}>仅周粒度</span>}
                              </Checkbox>
                            </div>
                          </Tooltip>
                        )}
                        {showPromoBands && (
                          <Tooltip title="在图上用浅色背景带标出该国大促档期" placement="left" mouseEnterDelay={0.3}>
                            <div>
                              <Checkbox checked={props.promoBandsOn} onChange={(e) => props.onPromoBandsOn!(e.target.checked)}>
                                <span style={ITEM_TEXT}>大促档期</span>
                              </Checkbox>
                            </div>
                          </Tooltip>
                        )}
                        {props.onVolumeOn != null && (
                          <Tooltip title="在价格图下方叠加销量柱状图" placement="left" mouseEnterDelay={0.3}>
                            <div>
                              <Checkbox checked={props.volumeOn ?? false} onChange={(e) => props.onVolumeOn!(e.target.checked)}>
                                <span style={ITEM_TEXT}>销量</span>
                              </Checkbox>
                            </div>
                          </Tooltip>
                        )}
                        {showCarry && (
                          <Tooltip title={carryTip} placement="left" mouseEnterDelay={0.3}>
                            <div style={carryDisabled ? { gridColumn: '1 / -1' } : undefined}>
                              <Checkbox
                                checked={!carryDisabled && (props.carryGapOn ?? true)}
                                disabled={carryDisabled}
                                onChange={(e) => props.onCarryGapOn!(e.target.checked)}
                              >
                                <span style={ITEM_TEXT}>缺周沿用</span>
                                {carryDisabled && <span style={{ ...ITEM_NOTE, marginLeft: 4 }}>仅周折后价</span>}
                              </Checkbox>
                            </div>
                          </Tooltip>
                        )}
                      </div>
                    )}
                    {props.onPlacementHistoryOn != null && (
                      <div
                        data-testid="placement-history-scope-row"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          marginTop: hasCompactLayerChecks ? 8 : 0,
                        }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Tooltip
                          title={
                            props.placementHistoryOn
                              ? resolvedHistoryWeeks != null
                                ? `已开启：仅回溯近 ${resolvedHistoryWeeks} ${historyUnit}内有价记录补齐展示并标出周次${props.placementHistoryCount ? `（当前补齐 ${props.placementHistoryCount} 款）` : ''}`
                                : `已开启：当期无价机型按此前最近一次有价记录补齐展示并标出周次${props.placementHistoryCount ? `（当前补齐 ${props.placementHistoryCount} 款）` : ''}`
                              : props.placementHistoryCount
                                ? `默认仅显示当前时点有价机型；开启后将按${resolvedHistoryWeeks != null ? `近 ${resolvedHistoryWeeks} ${historyUnit}` : '全部历史'}补齐 ${props.placementHistoryCount} 款缺价机型并标出周次`
                                : `默认仅显示当前时点有价机型；开启后当期无价机型将按${resolvedHistoryWeeks != null ? `近 ${resolvedHistoryWeeks} ${historyUnit}` : '全部历史'}补齐并标出周次`
                          }
                          placement="left"
                          mouseEnterDelay={0.3}
                        >
                          <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                            <Checkbox
                              data-testid="placement-history-fallback-toggle"
                              checked={props.placementHistoryOn === true}
                              onChange={(e) => {
                                const next = e.target.checked;
                                if (next && props.placementHistoryWeeks === undefined) {
                                  props.onPlacementHistoryWeeks?.(4);
                                }
                                props.onPlacementHistoryOn!(next);
                              }}
                            >
                              <span style={{ ...ITEM_TEXT, whiteSpace: 'nowrap' }}>补全历史价</span>
                              {(props.placementHistoryCount ?? 0) > 0 && (
                                <span className="tnum" style={{ ...ITEM_NOTE, marginLeft: 4, whiteSpace: 'nowrap' }}>
                                  {props.placementHistoryOn ? `· ${props.placementHistoryCount} 款` : `· 可补 ${props.placementHistoryCount} 款`}
                                </span>
                              )}
                            </Checkbox>
                          </div>
                        </Tooltip>
                        {props.onPlacementHistoryWeeks != null && (
                          <Select<string>
                            size="small"
                            data-testid="placement-history-weeks-select"
                            aria-label="历史补全范围"
                            value={historySelectVal}
                            popupMatchSelectWidth={false}
                            getPopupContainer={(trigger) => trigger.parentElement ?? document.body}
                            style={{ width: 88, flexShrink: 0 }}
                            options={historyScopeOptions}
                            onChange={(val) => {
                              const nextWeeks = val === 'all' ? null : Number(val);
                              props.onPlacementHistoryWeeks!(nextWeeks);
                              if (!props.placementHistoryOn) props.onPlacementHistoryOn!(true);
                            }}
                          />
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}

              {compareOn && (
                <>
                  {(hasPriceStyleSection || hasLayerDataSection) && divider}
                  {sectionHead('对比产品')}
                  {props.priceTypesAfter}
                </>
              )}

              {/* 方案 C1：2.0 功能左侧二级浮层菜单（窄屏自动降级行内展开）；每格高度已迁至图卡底缘拖拉条 */}
              {hasV2Controls && (
                <>
                  {(hasPriceStyleSection || hasLayerDataSection || compareOn) && divider}
                  <button
                    type="button"
                    data-testid="chart-settings-v2-trigger"
                    aria-expanded={v2Open}
                    aria-haspopup="menu"
                    onMouseEnter={openV2Hover}
                    onMouseLeave={scheduleV2Close}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleV2Click();
                    }}
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      height: 30,
                      padding: '0 8px',
                      borderRadius: radius.control,
                      border: `1px solid ${v2Open ? selectAccent : color.hairline}`,
                      background: v2Open ? selectSoft : color.canvasSoft,
                      color: v2Open ? selectSoftInk : color.body,
                      font: 'inherit',
                      fontSize: fontSize.caption,
                      fontWeight: v2Open ? 600 : 500,
                      cursor: 'pointer',
                      boxSizing: 'border-box',
                      transition: 'border-color 140ms ease, background-color 140ms ease, color 140ms ease',
                    }}
                  >
                    <span>2.0 功能</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      {v2ActiveCount > 0 && (
                        <span
                          className="tnum"
                          data-testid="chart-settings-v2-badge"
                          style={{
                            minWidth: 15,
                            height: 15,
                            padding: '0 4px',
                            borderRadius: radius.pill,
                            background: selectAccent,
                            color: color.onPrimary,
                            fontSize: 10,
                            fontWeight: 600,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          {v2ActiveCount}
                        </span>
                      )}
                      <span
                        aria-hidden
                        style={{
                          fontSize: 14,
                          lineHeight: 1,
                          color: v2Open ? selectSoftInk : color.mute,
                          transform: narrowViewport && v2Open ? 'rotate(90deg)' : undefined,
                          transition: 'transform 140ms ease',
                        }}
                      >
                        ›
                      </span>
                    </span>
                  </button>
                  {v2SubmenuContent}
                </>
              )}
            </div>
          </ConfigProvider>
        }
      >
        <button
          type="button"
          data-testid="chart-settings-btn"
          aria-label={unifiedActiveCount > 0 ? `设置（${unifiedActiveCount} 项已调整）` : '设置'}
          aria-expanded={gearOpen}
          title={unifiedActiveCount > 0 ? `图表设置（当前 ${unifiedActiveCount} 项非默认）` : adminViews ? '图表设置（图层、折线样式、标价、Y 轴范围等）' : '图表设置（图层、折线样式等）'}
          className="lpl-only-main"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            height: 28,
            padding: '0 10px',
            borderRadius: radius.control,
            border: `1px solid ${gearOpen ? selectAccent : color.hairline}`,
            background: gearOpen ? selectSoft : color.canvas,
            color: gearOpen ? selectSoftInk : color.body,
            fontSize: fontSize.caption,
            fontWeight: gearOpen ? 600 : 500,
            lineHeight: '14px',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
            flexShrink: 0,
            transition: 'border-color 140ms ease, background-color 140ms ease, color 140ms ease',
          }}
        >
          <SettingOutlined aria-hidden style={{ fontSize: 11 }} />
          <span>设置</span>
          {unifiedActiveCount > 0 && (
            <span
              className="tnum"
              data-testid="chart-settings-badge"
              style={{
                minWidth: 15,
                height: 15,
                padding: '0 4px',
                borderRadius: radius.pill,
                background: selectAccent,
                color: color.onPrimary,
                fontSize: 10,
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {unifiedActiveCount}
            </span>
          )}
        </button>
      </Popover>
    );
  }

  return (
    <div
      className="lpl-toolbar"
      style={{
        position: 'relative',
        display: 'flex',
        columnGap: 8,
        alignItems: 'center',
        width: '100%',
        minHeight: props.legend ? 54 : 32,
        justifyContent: mode === 'actions' ? 'flex-end' : undefined,
      }}
    >
      {/* 币种符号随第一百七十八轮退役（Eason：金钱标志删除，齿轮左对齐 Y 轴） */}
      {showGear && gearCtl}
      {/* 折线样式（2026-11-28 Eason：上主屏）：阶梯 | 平滑 两档，缺省平滑；自适应档退役。
          与右侧「分图 | 合并」同一 filterBarTheme Segmented 语言；悬停出两档口径说明 */}
      {showLineShape && showShapeCtl && props.onLineShape != null && (
        <ConfigProvider theme={filterBarTheme}>
          <span title="折线样式：平滑 = 圆滑曲线（默认）；阶梯 = 方形折角，价格持有到下一周" style={{ display: 'inline-flex', flexShrink: 0 }}>
            <Segmented
              size="small"
              aria-label="折线样式"
              value={props.lineShape ?? 'smooth'}
              onChange={(v) => props.onLineShape?.(v as LineShapeChoice)}
              options={[
                { label: '阶梯', value: 'step' },
                { label: '平滑', value: 'smooth' },
              ]}
            />
          </span>
        </ConfigProvider>
      )}
      {/* 齿轮之后：隐藏对比产品（折后价/RRP 已收进 ⋯）。compactLeft 时两件
          改收齿轮弹层（2026-11-05 Eason），工具行只剩设置图标 */}
      {showLeftExtras && !props.compactLeft && props.priceTypesAfter}
      {/* Y 轴范围（A1 收口）：分隔线 + 横排控件，仅合并/分图主工具行传入时渲染 */}
      {showLeftExtras && !props.compactLeft && props.onYLimit && props.yRangeScale && (
        <>
          <span aria-hidden style={{ width: 1, height: 16, background: color.hairline, flexShrink: 0 }} />
          <YLimitInputs scale={props.yRangeScale} limit={props.yLimit ?? { min: null, max: null }} onLimit={props.onYLimit} />
        </>
      )}
      {props.legend && (
        // 中区：产品药丸带占余宽居中（左右各留边界）。pills 模式 = 合并模式的
        // 药丸行（本轮起不再带齿轮/按钮——已上移工具行左簇）
        <div
          style={{
            flex: '1 1 auto',
            minWidth: 0,
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            overflow: 'hidden',
            padding: '0 16px',
          }}
        >
          {props.legend}
        </div>
      )}
      {/* ⋯ 菜单（2026-12-02 第十轮 Eason「精简一点，稍微小一点」）：去装饰图标、定宽 224、
          开关两列栅格收紧、行高与边距压缩；保留全量功能与三组语义（图层 / 标注 / 视图）。
          2026-12-09 Eason：缺周沿用外置到工具行（图例右侧、⋮ 左侧），多平台对比等单行 toolbar 亦在 ⋮ 左侧原位渲染。
          离开默认值的规则不变：收进 ⋯ 的任一项偏离默认 → ⋯ 右上蓝点。 */}
      {showRight && (showCarry || showMore) && (
        <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
        {showCarry && (
          <CarryGapToggle
            active={props.carryGapAvailable !== false && (props.carryGapOn ?? false)}
            disabled={props.carryGapAvailable === false}
            disabledReason={props.carryGapDisabledReason}
            onToggle={(next) => props.onCarryGapOn!(next)}
          />
        )}
        {showMore && (
        <Popover
          trigger="click"
          open={moreOpen}
          onOpenChange={setMoreOpen}
          destroyOnHidden
          placement="bottomRight"
          styles={{ body: { padding: '8px 10px' } }}
          content={
            <ConfigProvider theme={filterBarTheme}>
              <div data-testid="chart-more-menu" style={{ width: MENU_W, display: 'flex', flexDirection: 'column' }}>
                {hasLayer && (
                  <MenuGroup title="图层" first>
                    {hasLayerChecks && (
                      <div style={CHECK_GRID}>
                        {props.onVolumeOn != null && (
                          <MenuItem tip="在价格图下方叠加销量柱状图（与价格线同色）">
                            <Checkbox checked={props.volumeOn ?? false} onChange={(e) => props.onVolumeOn!(e.target.checked)}>
                              <span style={ITEM_TEXT}>量</span>
                            </Checkbox>
                          </MenuItem>
                        )}
                        {showPromoBands && (
                          <MenuItem tip="在图上用浅色背景带标出该国大促档期（来自数据管理 → 大促档期）">
                            <Checkbox checked={props.promoBandsOn} onChange={(e) => props.onPromoBandsOn!(e.target.checked)}>
                              <span style={ITEM_TEXT}>大促档期</span>
                            </Checkbox>
                          </MenuItem>
                        )}
                        {showOffers && (
                          <MenuItem
                            tip={offersAvailable ? '在价格点上标出赠品 / 分期 / 平台券等促销权益（不改价格线）' : '仅周粒度：促销权益标在周级价格点上'}
                            style={!offersAvailable ? { gridColumn: '1 / -1' } : undefined}
                          >
                            {offersAvailable ? (
                              <Checkbox checked={offersEffective} onChange={(e) => props.onOffersOn!(e.target.checked)}>
                                <span style={ITEM_TEXT}>促销权益</span>
                              </Checkbox>
                            ) : (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <Checkbox checked={false} disabled>
                                  <span style={ITEM_TEXT}>促销权益</span>
                                </Checkbox>
                                <span style={ITEM_NOTE}>仅周粒度</span>
                              </span>
                            )}
                          </MenuItem>
                        )}
                      </div>
                    )}
                    {props.onPriceTypeToggle && props.priceTypes != null && (
                      <MenuItem tip="折后价 = 平台在架成交价（主线，粗）；RRP = 官方建议零售价（参照线，细）">
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <PriceTypePill
                            on={props.priceTypes.discounted}
                            thick
                            label="折后价"
                            title="折后价 = 可抓取平台最低在架价（主价线，粗）"
                            onToggle={(next) => props.onPriceTypeToggle!('discounted', next)}
                          />
                          <PriceTypePill
                            on={props.priceTypes.rrp}
                            label="RRP"
                            title="RRP = 官方建议零售价（参照线，细实线）"
                            onToggle={(next) => props.onPriceTypeToggle!('rrp', next)}
                          />
                        </span>
                      </MenuItem>
                    )}
                  </MenuGroup>
                )}
                {hasMark && (
                  <MenuGroup title="标注" first={!hasLayer}>
                    {props.onLabelMode && (
                      <Tooltip title="仅极值只标最高、最低点，全点显示全部价格" placement="left" mouseEnterDelay={0.35}>
                        <div className="lpl-more-item" style={ITEM_KV_ROW}>
                          <span style={ITEM_TEXT}>{props.labelModeLabel ?? '价格显示'}</span>
                          <Segmented
                            size="small"
                            value={props.labelMode ?? 'compact'}
                            onChange={(v) => props.onLabelMode!(v as 'detail' | 'compact')}
                            options={[
                              { label: '仅极值', value: 'compact' },
                              { label: '全点', value: 'detail' },
                            ]}
                          />
                        </div>
                      </Tooltip>
                    )}
                    {props.onTipMode && (
                      <Tooltip title="悬停卡里每个价格后面显示的比率：折扣率（相对 RRP）或周环比" placement="left" mouseEnterDelay={0.35}>
                        <div className="lpl-more-item" style={ITEM_KV_ROW}>
                          <span style={ITEM_TEXT}>悬停比率</span>
                          <Segmented
                            size="small"
                            value={props.tipMode ?? 'wow'}
                            onChange={(v) => props.onTipMode!(v as 'discount' | 'wow')}
                            options={[
                              { label: '折扣率', value: 'discount' },
                              { label: '周环比', value: 'wow' },
                            ]}
                          />
                        </div>
                      </Tooltip>
                    )}
                    {hasMarkChecks && (
                      <div style={CHECK_GRID}>
                        {showMarks && (
                          <MenuItem tip="相邻两期涨跌超过阈值时在点位标注 ↑ / ↓">
                            <Checkbox checked={props.changeThreshold != null} onChange={(e) => props.onChangeThreshold!(e.target.checked ? 0.05 : null)}>
                              <span style={ITEM_TEXT}>价格变化提醒</span>
                            </Checkbox>
                          </MenuItem>
                        )}
                        {props.onPointPanelToggle && (
                          <MenuItem tip="在图右侧展开各产品最新折扣、现价、RRP 与来源">
                            <Checkbox checked={props.pointPanelOpen === true} onChange={() => props.onPointPanelToggle!()}>
                              <span style={ITEM_TEXT}>时点摘要</span>
                            </Checkbox>
                          </MenuItem>
                        )}
                        {showMarks && props.changeThreshold != null && (
                          <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 6, padding: '0 2px' }}>
                            <Slider
                              style={{ flex: 1, margin: '0 2px' }}
                              min={0}
                              max={15}
                              step={0.5}
                              value={dragThreshold ?? +(props.changeThreshold * 100).toFixed(1)}
                              onChange={(v) => setDragThreshold(+(v as number))}
                              onAfterChange={(v) => {
                                setDragThreshold(null);
                                props.onChangeThreshold!(+(v as number) / 100);
                              }}
                              tooltip={{ formatter: (v) => `≥ ${v ?? 0}%` }}
                            />
                            <span className="tnum" style={{ ...ITEM_NOTE, whiteSpace: 'nowrap', display: 'inline-block', width: THRESHOLD_TEXT_W, textAlign: 'right' }}>
                              ≥ {dragThreshold ?? +(props.changeThreshold * 100).toFixed(1)}%
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                  </MenuGroup>
                )}
                {hasView && (
                  <MenuGroup title="视图" first={!hasLayer && !hasMark} hideTitle={!props.presentationSlot}>
                    {props.onOpenPlatformCompare && (
                      <MenuItem tip="切到多平台对比：一个产品在多个平台的价格并排看；进入后工具行有「← 返回多产品对比」">
                        <button
                          type="button"
                          className="lpl-text-entry"
                          onClick={() => {
                            setMoreOpen(false);
                            props.onOpenPlatformCompare!();
                          }}
                          style={{ width: '100%', textAlign: 'left', border: 'none', background: 'transparent', padding: 0, font: 'inherit', ...ITEM_TEXT, color: color.ink, cursor: 'pointer' }}
                        >
                          多平台对比 →
                        </button>
                      </MenuItem>
                    )}
                    {props.presentationSlot && (
                      <Tooltip title="切换图表的呈现方式" placement="left" mouseEnterDelay={0.35}>
                        <div className="lpl-more-item" style={ITEM_KV_ROW}>
                          <span style={ITEM_TEXT}>呈现方式</span>
                          {props.presentationSlot}
                        </div>
                      </Tooltip>
                    )}
                  </MenuGroup>
                )}
              </div>
            </ConfigProvider>
          }
        >
          <RoundIconButton
            title={moreItems.length ? moreItems.join(' / ') : '更多显示选项'}
            aria-label="更多显示选项"
            active={secondaryActive}
          >
            <MoreOutlined style={{ fontSize: 12 }} />
          </RoundIconButton>
        </Popover>
        )}
        </span>
      )}
      {showRight && props.compareEntry && (
        // 多平台对比视图的「← 返回多产品对比」仍可在工具行原位注入（入口本身已收进 ⋯）
        <>
          <span aria-hidden style={{ width: 1, height: 20, background: color.hairline, flexShrink: 0 }} />
          {props.compareEntry}
        </>
      )}
    </div>
  );
}
