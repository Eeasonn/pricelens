// ============================================================
// 图卡小工具按钮（2026-12-02 第六轮 E6）：分离面板 / 分列视图每张图卡共用的
// 「一键显隐（眼睛）」与「‹ › 换位」小方钮。常显、18×16 hairline，按压浅蓝；
// 禁用（如最后一张不可隐藏、已在边缘）= 半透明灰。index 与 ColumnsView 共用，
// 保证两处交互语言一致。
// ============================================================
import type { ReactNode } from 'react';
import { color, fontSize, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';

export function PanelToolBtn(props: {
  testid: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={props.testid}
      className="lpl-panel-tool-btn"
      aria-label={props.label}
      title={props.label}
      aria-pressed={props.active}
      disabled={props.disabled}
      onClick={(e) => {
        e.stopPropagation();
        props.onClick();
      }}
      style={{
        display: 'inline-grid',
        placeItems: 'center',
        width: 18,
        height: 16,
        padding: 0,
        borderRadius: radius.control,
        border: `1px solid ${props.active ? selectAccent : color.hairline}`,
        background: props.active ? selectSoft : color.canvas,
        color: props.active ? selectSoftInk : color.mute,
        cursor: props.disabled ? 'default' : 'pointer',
        opacity: props.disabled ? 0.4 : 1,
        flexShrink: 0,
      }}
    >
      {props.children}
    </button>
  );
}

/** 「轴同步」按钮的高（停靠位 AxisSyncDock 按它把按钮中线对到轨道线中线） */
export const AXIS_SYNC_TOGGLE_H = 24;
/** 「轴同步」按钮的标称宽（3 个汉字 × 12 + 左右内边距 20 + 边框 2）：停靠位比它窄时按钮贴右缘 */
export const AXIS_SYNC_TOGGLE_MIN_W = 36 + 20 + 2;

/** 「轴同步」开关（2026-12-02 Eason：「现在在产品组和品牌的位置不一样，需要归位」）：
 *  分图（产品组）与分列（品牌）两种多图模式共用同一枚——同一个组件、同一尺寸字号，
 *  都停在各自时间轨的左侧（AxisSyncDock：「轴同步还是放在轴旁边比较合理」）。
 *  开 = 各图共用一段查看时间（拖任一时间轨全部联动）；关 = 各图分别调整。 */
export function AxisSyncToggle({ synced, onClick, titleOn, titleOff }: { synced: boolean; onClick: () => void; titleOn: string; titleOff: string }) {
  return (
    <button
      type="button"
      className="lpl-axis-sync-btn"
      aria-label="轴同步"
      aria-pressed={synced}
      title={synced ? titleOn : titleOff}
      onClick={onClick}
      style={{
        height: AXIS_SYNC_TOGGLE_H, padding: '0 10px', borderRadius: radius.control,
        border: `1px solid ${synced ? selectAccent : color.hairlineStrong}`,
        background: synced ? selectSoft : color.canvas,
        color: synced ? selectSoftInk : color.body,
        font: 'inherit', fontSize: fontSize.caption, fontWeight: 600, lineHeight: '13px', cursor: 'pointer', flexShrink: 0,
        whiteSpace: 'nowrap',
      }}
    >
      轴同步
    </button>
  );
}
