// ============================================================
// 「轴同步」停靠位（2026-12-02 Eason：「轴同步还是放在轴旁边比较合理」）：开关不放
// 工具行，放在时间轨那一行的左侧——按钮垂直居中于轨道线（时间轨顶部那条可拖动轨；
// 2026-12-03「同族细条」起轨顶另有 SPLIT_TRACK_RAIL_TOP 留白）。
// 两种多图模式同一条对齐规则，「轴旁边」在本布局里落在哪由调用方给：
// · 品牌分列：共享 Y 轴列正下方——轴列内水平居中；轴列比按钮窄（只开刻度时约 40px）
//   改贴右缘，只向页面左边的空白出血，不压第一张卡片；
// · 产品组分图：没有共享轴列（每张面板自带 Y 轴，第六轮 E8②）→ 停在横向轨道的左下角，
//   即最左一张卡片自己的 Y 轴下方、时间轨同一行（调用方给定位；滚动途中由调用方淡出）。
// 摆位没有时间轨，不出。本组件只管「轨道行 + 垂直居中」这一段几何。
// ============================================================
import type { CSSProperties } from 'react';
import { AXIS_SYNC_TOGGLE_H, AxisSyncToggle } from './PanelTools';
import { SPLIT_TRACK_H, SPLIT_TRACK_RAIL_H, SPLIT_TRACK_RAIL_TOP } from './SplitTimeTrack';

export default function AxisSyncDock(props: {
  synced: boolean;
  onClick: () => void;
  titleOn: string;
  titleOff: string;
  /** center = 停靠位宽度内水平居中（品牌：共享轴列）；right = 贴右缘；left = 贴左缘（分图：卡片 Y 轴左缘） */
  align?: 'center' | 'right' | 'left';
  /** 覆盖停靠位外壳的定位（分图：position absolute / left / bottom / opacity …） */
  style?: CSSProperties;
}) {
  const justify = props.align === 'center' ? 'center' : props.align === 'right' ? 'flex-end' : 'flex-start';
  return (
    <div data-testid="axis-sync-dock" style={{ position: 'relative', height: SPLIT_TRACK_H, flexShrink: 0, ...props.style }}>
      <div style={{ position: 'absolute', left: 0, right: 0, top: SPLIT_TRACK_RAIL_TOP + SPLIT_TRACK_RAIL_H / 2 - AXIS_SYNC_TOGGLE_H / 2, display: 'flex', justifyContent: justify }}>
        <AxisSyncToggle synced={props.synced} onClick={props.onClick} titleOn={props.titleOn} titleOff={props.titleOff} />
      </div>
    </div>
  );
}
