// ============================================================
// 图卡小工具按钮（2026-12-02 第六轮 E6）：分离面板 / 分列视图每张图卡共用的
// 「一键显隐（眼睛）」与「‹ › 换位」小方钮。常显、18×16 hairline，按压浅蓝；
// 禁用（如最后一张不可隐藏、已在边缘）= 半透明灰。index 与 ColumnsView 共用，
// 保证两处交互语言一致。
// ============================================================
import type { ReactNode } from 'react';
import { Tooltip } from 'antd';
import { SwapOutlined } from '@ant-design/icons';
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

/** 「时间轨同步」按钮的高（停靠位 AxisSyncDock 按它把按钮中线对到轨道线中线） */
export const AXIS_SYNC_TOGGLE_H = 24;
/** 「时间轨同步」按钮的标称宽（5 个汉字 × 12 + 图标 11 + gap 4 + 左右内边距 16 + 边框 2 ≈ 93，取 94）：
 *  停靠位比它窄时外包列扩至不低于此宽且按钮贴右缘，不压第一张卡片也不向左侧裁切 */
export const AXIS_SYNC_TOGGLE_MIN_W = 94;

/** 「时间轨同步」开关（2026-12-02 归位时间轨左侧；2026-12-11 方案 B 改直白短名 + 水平双箭头 + 即时白话 Tooltip）：
 *  分图（产品组）与分列（品牌）两种多图模式共用同一枚——同一个组件、同一尺寸字号，
 *  都停在各自时间轨的左侧（AxisSyncDock），明确指代右侧蓝色时间轨而非上方 Y 轴。
 *  开 = 各图共用一段查看时间（拖任一时间轨全部联动）；关 = 各图分别调整。 */
export function AxisSyncToggle({ synced, onClick, titleOn, titleOff }: { synced: boolean; onClick: () => void; titleOn: string; titleOff: string }) {
  const tip = synced ? titleOn : titleOff;
  return (
    <Tooltip title={tip} mouseEnterDelay={0.25}>
      <button
        type="button"
        className="lpl-axis-sync-btn"
        aria-label="时间轨同步"
        aria-pressed={synced}
        title={tip}
        onClick={onClick}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          height: AXIS_SYNC_TOGGLE_H,
          padding: '0 8px',
          borderRadius: radius.control,
          border: `1px solid ${synced ? selectAccent : color.hairlineStrong}`,
          background: synced ? selectSoft : color.canvas,
          color: synced ? selectSoftInk : color.body,
          font: 'inherit',
          fontSize: fontSize.caption,
          fontWeight: 600,
          lineHeight: '13px',
          cursor: 'pointer',
          flexShrink: 0,
          whiteSpace: 'nowrap',
        }}
      >
        <SwapOutlined aria-hidden style={{ fontSize: 11 }} />
        <span>时间轨同步</span>
      </button>
    </Tooltip>
  );
}
