// ============================================================
// 主图工具行（2026-12-02 Eason：「现在不同显示模式下这一栏的功能完全不一样，位置也
// 不一样；这是不合理的」）：产品组（合并图 / 分图）与品牌分列两种显示模式共用同一条
// 工具行的同一套槽位，从左到右——
//   齿轮 → 显示 → 形态控件（品牌：展示 趋势｜摆位、时点、按最近有价显示）→ 折线样式（阶梯｜平滑）
//   ‖ 右簇（靠右）：显示全部 → 翻页 → 图例 → 缺周沿用 → ⋮
// 2026-12-02 第十轮（Eason）：「设置齿轮放到显示的左侧去放置」——齿轮固定在工具行最左，
// 所有显示模式下横坐标完全一致。
// 右簇里的顺序固定：翻页紧挨着图例左边（2026-12-02 Eason：「这个居右，放在图例左边」）；
// 缺周沿用外置紧挨图例右边（2026-12-09 Eason：「缺周延用的功能放出来放到图例右边」）。
// 槽位没内容就不占位（合并图没有翻页、摆位没有折线样式与缺周沿用），其余槽位的相对顺序与间距在两种模式下完全一致。
// 「轴同步」不在工具行（2026-12-02 Eason：「轴同步还是放在轴旁边比较合理」）→ AxisSyncDock。
// 本组件只管排布，槽位内容由调用方给。
// ============================================================
import type { ReactNode } from 'react';
import { Tooltip } from 'antd';
import { CloseOutlined, QuestionCircleOutlined } from '@ant-design/icons';
import { color, font, fontSize, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { RANGE_MODE_HINT, RANGE_MODE_LABEL, type RangeMode } from './rangeRuler';

/** 区间模式显性切换条（2026-12-10 Eason 方案 7A）：框选区间后在主图工具行动态亮起，
 *  一眼可见当前区间范围、在「区间极差 / 区间涨跌」间一键切换全部列，并支持一键清除区间。 */
export function RangeModeBar(props: {
  rangeText: string;
  mode: RangeMode;
  onMode: (next: RangeMode) => void;
  onClear: () => void;
}) {
  return (
    <div
      data-testid="toolbar-range-control"
      role="group"
      aria-label="区间读数切换"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        height: 24,
        padding: '0 4px 0 8px',
        borderRadius: radius.control,
        border: `1px solid ${selectAccent}`,
        background: selectSoft,
        flexShrink: 0,
      }}
    >
      <span
        className="tnum"
        data-testid="toolbar-range-label"
        style={{
          fontFamily: font.family,
          fontSize: fontSize.caption,
          fontWeight: 600,
          color: selectSoftInk,
          whiteSpace: 'nowrap',
        }}
      >
        {props.rangeText}
      </span>
      <span
        role="group"
        aria-label="区间读数方式"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 2,
          padding: 1,
          borderRadius: radius.control,
          background: color.canvas,
          border: `1px solid ${selectAccent}`,
        }}
      >
        {(['extreme', 'trend'] as const).map((k) => {
          const on = props.mode === k;
          return (
            <button
              key={k}
              type="button"
              data-testid={`toolbar-range-mode-${k}`}
              aria-pressed={on}
              title={RANGE_MODE_HINT[k]}
              onClick={() => props.onMode(k)}
              style={{
                height: 18,
                padding: '0 8px',
                border: 'none',
                borderRadius: 4,
                fontFamily: font.family,
                fontSize: 11,
                lineHeight: '18px',
                fontWeight: 600,
                color: on ? color.onPrimary : selectSoftInk,
                background: on ? selectAccent : 'transparent',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {RANGE_MODE_LABEL[k]}
            </button>
          );
        })}
      </span>
      <Tooltip title="清除区间选择（Esc）" mouseEnterDelay={0.2}>
        <button
          type="button"
          data-testid="toolbar-range-clear"
          aria-label="清除区间选择"
          onClick={props.onClear}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 18,
            height: 18,
            padding: 0,
            border: 'none',
            borderRadius: '50%',
            background: 'transparent',
            color: selectSoftInk,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <CloseOutlined style={{ fontSize: 10 }} />
        </button>
      </Tooltip>
    </div>
  );
}

/** 缺周沿用外置开关（2026-12-09 Eason：「缺周延用的功能放出来放到图例右边」）：
 *  与相邻 LegendTools 触发按钮同高（24px）、同圆角（radius.control）、同激活态语义令牌。 */
export function CarryGapToggle(props: {
  active: boolean;
  onToggle: (next: boolean) => void;
  disabled?: boolean;
  disabledReason?: string;
}) {
  const isDisabled = props.disabled === true;
  const isActive = !isDisabled && props.active;
  const tipText = isDisabled
    ? (props.disabledReason ?? '仅周粒度支持缺周沿用')
    : '某周缺失采集价格时，自动沿用上一有效周价格并以虚线和空心点衔接（沿用点不参与极值与涨跌计算）；关闭后缺周留空断开';
  return (
    <Tooltip title={tipText} mouseEnterDelay={0.15} styles={{ body: { maxWidth: 280, fontSize: 12, lineHeight: '18px' } }}>
      <button
        type="button"
        data-testid="carry-gap-toggle"
        aria-label="缺周沿用"
        disabled={isDisabled}
        aria-disabled={isDisabled ? 'true' : undefined}
        aria-pressed={isActive}
        title={tipText}
        className={isDisabled ? undefined : 'lpl-only-main'}
        onClick={() => {
          if (isDisabled) return;
          props.onToggle(!props.active);
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          height: 24,
          padding: '0 9px',
          borderRadius: radius.control,
          border: `1px solid ${isDisabled ? color.hairline : isActive ? selectAccent : color.hairline}`,
          background: isDisabled ? color.canvasSoft : isActive ? selectSoft : color.canvas,
          color: isDisabled ? color.mute : isActive ? selectSoftInk : color.body,
          font: 'inherit',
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
  /** 区间模式显性切换条（RangeModeBar）：框选有效区间时动态出现 */
  rangeControl?: ReactNode;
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
      {props.rangeControl != null && (
        <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center' }}>
          {props.rangeControl}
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
