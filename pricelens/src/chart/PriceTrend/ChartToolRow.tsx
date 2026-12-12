// ============================================================
// 主图工具行（2026-12-02 Eason：「现在不同显示模式下这一栏的功能完全不一样，位置也
// 不一样；这是不合理的」）：产品组（合并图 / 分图）与品牌分列两种显示模式共用同一条
// 工具行的同一套槽位，从左到右——
//   齿轮 → 显示 → 形态控件（品牌：展示 趋势｜摆位、时点、按最近有价显示）→ 折线样式（阶梯｜平滑）→ 时间段分析同步
//   ‖ 右簇（靠右）：显示全部 → 翻页 → 图例 → 缺周沿用 → ⋮
// 2026-12-02 第十轮（Eason）：「设置齿轮放到显示的左侧去放置」——齿轮固定在工具行最左，
// 所有显示模式下横坐标完全一致。
// 2026-12-10（Eason）：新增「时间段分析同步」按钮紧挨「阶梯｜平滑」右侧，专门控制多图区间框选是否联动，
// 与左轴下的「轴同步」（仅控制查看时间窗口同步）彻底解耦；工具行不再重复挂区间读数切换条，由各图底部卡片各自控制。
// ============================================================
import type { ReactNode } from 'react';
import { Tooltip } from 'antd';
import { ColumnWidthOutlined, QuestionCircleOutlined } from '@ant-design/icons';
import { color, font, fontSize, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';

/** 框选同步开关（2026-12-10 解耦；2026-12-11 方案 B 改直白短名「框选同步」并改为有区间框选或独立态时渐进显露）：
 *  紧挨「阶梯｜平滑」右侧，与「缺周沿用」「美金/本币」同款克制风格，
 *  专门控制多图模式下框选时间段是否跨图联动，与左下角「时间轨同步」完全解耦。 */
export function RangeSyncToggle(props: {
  active: boolean;
  onToggle: () => void;
}) {
  const { active, onToggle } = props;
  const tip = active
    ? '框选同步（开）：在任一图内拖选区间时，其余图同步框选同一时间段；各图底部卡片的「区间极差 / 区间涨跌」仍可分别切换'
    : '框选同步（关）：各图在图内独立框选和清除区间，互不影响';
  return (
    <Tooltip title={tip} mouseEnterDelay={0.25}>
      <button
        type="button"
        data-testid="range-sync-toggle"
        aria-pressed={active}
        aria-label="框选同步"
        title={tip}
        onClick={onToggle}
        className="lpl-only-main"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          height: 24,
          padding: '0 9px',
          borderRadius: radius.control,
          border: `1px solid ${active ? selectAccent : color.hairline}`,
          background: active ? selectSoft : color.canvas,
          color: active ? selectSoftInk : color.body,
          fontFamily: font.family,
          fontSize: fontSize.caption,
          fontWeight: active ? 600 : 500,
          lineHeight: '13px',
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          flexShrink: 0,
          transition: 'border-color 160ms ease, background-color 160ms ease, color 160ms ease, box-shadow 160ms ease',
        }}
      >
        <ColumnWidthOutlined aria-hidden style={{ fontSize: 11 }} />
        <span>框选同步</span>
      </button>
    </Tooltip>
  );
}

/** 缺周沿用外置开关（2026-12-09 Eason「缺周延用的功能放出来放到图例右边」；2026-12-10 带悬停口径解释、默认开启） */
export function CarryGapToggle(props: {
  active: boolean;
  disabled?: boolean;
  disabledReason?: string;
  onToggle: (next: boolean) => void;
}) {
  const { active, disabled, disabledReason, onToggle } = props;
  const isDisabled = Boolean(disabled);
  const explanation =
    '开启后，某产品若仅缺采单周，将临时沿用上一有效周价格补点（图表上以空心圆点标示，卡片标注「沿用」、不计入周环比）；连续多周缺采仍保持断开。';
  const tip = isDisabled && disabledReason ? `${disabledReason}。${explanation}` : explanation;
  return (
    <Tooltip title={tip} mouseEnterDelay={0.25}>
      <button
        type="button"
        data-testid="carry-gap-toggle"
        disabled={isDisabled}
        aria-pressed={active && !isDisabled}
        aria-disabled={isDisabled}
        aria-label="缺周沿用"
        title={tip}
        onClick={() => {
          if (isDisabled) return;
          onToggle(!active);
        }}
        className={isDisabled ? undefined : 'lpl-only-main'}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          height: 24,
          padding: '0 10px',
          borderRadius: radius.control,
          border: `1px solid ${isDisabled ? color.hairline : active ? selectAccent : color.hairline}`,
          background: isDisabled ? color.canvasSoft : active ? selectSoft : color.canvas,
          color: isDisabled ? color.mute : active ? selectSoftInk : color.body,
          fontFamily: font.family,
          fontSize: fontSize.caption,
          fontWeight: 600,
          lineHeight: '13px',
          cursor: isDisabled ? 'not-allowed' : 'pointer',
          opacity: isDisabled ? 0.55 : undefined,
          whiteSpace: 'nowrap',
          flexShrink: 0,
          transition: 'border-color 160ms ease, background-color 160ms ease, color 160ms ease, box-shadow 160ms ease',
        }}
      >
        <span>缺周沿用</span>
        <QuestionCircleOutlined aria-hidden style={{ fontSize: 11, opacity: 0.72 }} />
      </button>
    </Tooltip>
  );
}

export default function ChartToolRow(props: {
  /** ChartToolbar mode="gear"：设置齿轮，固定在「显示」左侧 */
  gear?: ReactNode;
  /** 「显示 产品组｜品牌｜合并」（DisplayBasisSwitch） */
  display: ReactNode;
  /** 当前形态自己的控件（品牌：展示 趋势｜摆位） */
  form?: ReactNode;
  /** ChartToolbar mode="lineShape"：阶梯｜平滑 */
  settings?: ReactNode;
  /** 时间段分析同步开关（RangeSyncToggle）：紧挨阶梯｜平滑右侧，专门控制多图区间框选同步与否 */
  rangeSync?: ReactNode;
  /** 「显示全部（N 已隐藏）」：有隐藏的图时才传（右簇第一位） */
  showAll?: ReactNode;
  /** 图位翻页（SlotNavButtons）：多图横向轨道时才传（右簇：显示全部之后、图例之前） */
  pager?: ReactNode;
  /** 图例（LegendTools） */
  legend?: ReactNode;
  /** 缺周沿用外置开关（2026-12-09 Eason：「缺周延用的功能放出来放到图例右边」）：紧挨图例右侧、⋮ 左侧 */
  carryGap?: ReactNode;
  /** ChartToolbar mode="actions"：⋮ 更多 */
  more?: ReactNode;
}) {
  const right = props.showAll != null || props.pager != null || props.legend != null || props.carryGap != null || props.more != null;
  return (
    <div
      data-testid="chart-tool-row"
      data-export-hide="true"
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        columnGap: space.md,
        rowGap: 6,
        minHeight: 32,
        marginBottom: space.sm,
        padding: '0 6px',
      }}
    >
      {props.gear != null && (
        <div data-testid="chart-tool-gear" style={{ flexShrink: 0, display: 'flex', alignItems: 'center' }}>
          {props.gear}
        </div>
      )}
      {props.display}
      {props.form}
      {props.settings != null && (
        <div data-testid="chart-tool-settings" style={{ flexShrink: 0, display: 'flex', alignItems: 'center' }}>
          {props.settings}
        </div>
      )}
      {props.rangeSync != null && (
        <div data-testid="chart-tool-range-sync" style={{ flexShrink: 0, display: 'flex', alignItems: 'center' }}>
          {props.rangeSync}
        </div>
      )}
      {right && (
        <div data-testid="chart-tool-right" style={{ marginLeft: 'auto', flexShrink: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
          {props.showAll}
          {props.pager}
          {props.legend}
          {props.carryGap}
          {props.more}
        </div>
      )}
    </div>
  );
}
