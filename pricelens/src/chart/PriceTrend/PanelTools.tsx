import { Tooltip } from 'antd';
import { EyeInvisibleOutlined, EyeOutlined, SwapOutlined } from '@ant-design/icons';
import { color, fontSize, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';

export function CurveLabelToggle({ testid, chart, mode, onToggle }: {
  testid: string;
  chart: string;
  mode: 'detail' | 'compact';
  onToggle: () => void;
}) {
  const all = mode === 'detail';
  const Icon = all ? EyeOutlined : EyeInvisibleOutlined;
  const tip = all ? '只显示最高、最低点' : '显示全部数字';
  return (
    <Tooltip title={tip} mouseEnterDelay={0.3}>
      <button
        type="button"
        data-testid={testid}
        className="lpl-panel-tool-btn"
        aria-label={`${chart} · 曲线标价显示全部数字`}
        aria-pressed={all}
        onPointerDown={e => e.stopPropagation()}
        onClick={e => {
          e.stopPropagation();
          onToggle();
        }}
        style={{
          display: 'inline-grid',
          placeItems: 'center',
          width: space.lg,
          height: space.lg,
          padding: 0,
          borderRadius: radius.control,
          border: `1px solid ${all ? selectAccent : color.hairline}`,
          background: all ? selectSoft : color.canvas,
          color: all ? selectSoftInk : color.mute,
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        <Icon aria-hidden style={{ fontSize: fontSize.bodySm }} />
      </button>
    </Tooltip>
  );
}

/** 「时间轨同步」按钮的高（双行紧凑胶囊，34px 高；停靠位 AxisSyncDock 按它把按钮中线对到轨道线中线） */
export const AXIS_SYNC_TOGGLE_H = 34;
/** 「时间轨同步」按钮的标称宽（2026-12-11 Eason：双行堆叠「时间轨 / ⇄ 同步」，仅 48px 宽，
 *  与本币 Y 轴刻度列天然等宽，不挤占右侧整个图区的横向空间） */
export const AXIS_SYNC_TOGGLE_MIN_W = 48;

/** 「时间轨同步」开关（2026-12-02 归位时间轨左侧；2026-12-11 方案 B 改直白短名 + 双行紧凑胶囊 48×34）：
 *  分图（产品组）与分列（品牌）两种多图模式共用同一枚——同一个组件、同一尺寸字号，
 *  都停在各自时间轨的左侧（AxisSyncDock），明确指代右侧蓝色时间轨而非上方 Y 轴，且零额外横向占位。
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
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 1,
          height: AXIS_SYNC_TOGGLE_H,
          minWidth: AXIS_SYNC_TOGGLE_MIN_W,
          padding: '0 6px',
          boxSizing: 'border-box',
          borderRadius: radius.control,
          border: `1px solid ${synced ? selectAccent : color.hairlineStrong}`,
          background: synced ? selectSoft : color.canvas,
          color: synced ? selectSoftInk : color.body,
          font: 'inherit',
          fontSize: 11,
          fontWeight: 600,
          lineHeight: '13px',
          cursor: 'pointer',
          flexShrink: 0,
          whiteSpace: 'nowrap',
        }}
      >
        <span>时间轨</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
          <SwapOutlined aria-hidden style={{ fontSize: 10 }} />
          <span>同步</span>
        </span>
      </button>
    </Tooltip>
  );
}
