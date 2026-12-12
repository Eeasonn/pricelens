// ============================================================
// S1 双同步控件（2026-12-12 Eason 终版拍板：方案 1 固定命名 + P1 落位）：
// 全部同步开关均采用「确定性固定名称 + 方框选中/取消选中」模式（名字恒定不变，
// 浅蓝选中 = 开，白底灰框 = 关，彻底消除动态变字与告警色歧义）：
// ① 纵轴「Y 轴同步」：固定锚在 Y 轴顶部同一坐标（left=9, top=21, width=74），按与不按零位移；
// ② 横轴「时间同步」：P1 落位于首张可见卡时间轨正左空槽，合并时间轨拖动、悬停与框选同步；
//    非首卡左空槽配同款轻量化「时间同步」次级入口；
// ③ 区间摘要卡头「区间同步」：时间同步开启且框选区间时呈现，支持临时取消仅本图框选。
// 全部色值严格引用 src/theme/tokens.ts，零裸色值。
// ============================================================
import { Tooltip } from 'antd';
import { LockOutlined, UnlockOutlined } from '@ant-design/icons';
import {
  color,
  font,
  radius,
  selectAccent,
  selectAccentFaint,
  selectSoft,
  selectSoftFaint,
  selectSoftInk,
} from '../../theme/tokens';

/** Y 轴同步按钮固定锚点几何（2026-12-12 Eason：与产品/品牌卡上边缘对齐，且按与不按零位移）：
 *  left = 首卡边框 1px + 内边距 8px = 9px；
 *  top = 1px（高 20px → 中心 11px 精确对齐卡上边线 SPLIT_SCROLL_PAD_TOP=11 与压边缺角标题中心 11px）；
 *  width = 74px（9 + 74 = 83px，共享轴最小列宽 83px；未选中态首可见卡标题右移至 Y_ALIGN_NOTCH_SHIFT_LEFT=89px 零重叠）。 */
export const Y_ALIGN_ANCHOR_LEFT = 9;
export const Y_ALIGN_ANCHOR_TOP = 1;
export const Y_ALIGN_PILL_WIDTH = 74;
export const Y_ALIGN_NOTCH_SHIFT_LEFT = Y_ALIGN_ANCHOR_LEFT + Y_ALIGN_PILL_WIDTH + 6;
export const Y_ALIGN_AXIS_MIN_WIDTH = Y_ALIGN_ANCHOR_LEFT + Y_ALIGN_PILL_WIDTH;
export const Y_ALIGN_PRICE_HEADER_TOP = 5;

/** 统一方框勾选标记（选中 = 品牌蓝实心方框+白对勾；未选中 = 白底灰描边空方框） */
function SyncCheck({ checked, subtle = false }: { checked: boolean; subtle?: boolean }) {
  const fill = checked ? (subtle ? selectSoftInk : selectAccent) : color.canvas;
  const stroke = checked ? (subtle ? selectSoftInk : selectAccent) : color.hairlineStrong;
  return (
    <span
      aria-hidden
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 11,
        height: 11,
        borderRadius: 3,
        boxSizing: 'border-box',
        border: `1px solid ${stroke}`,
        background: fill,
        opacity: subtle && checked ? 0.72 : 1,
        flexShrink: 0,
        transition: 'background-color 140ms ease, border-color 140ms ease',
      }}
    >
      {checked && (
        <svg width="8" height="8" viewBox="0 0 8 8" fill="none" style={{ display: 'block' }}>
          <path
            d="M1.4 4.1L3.2 5.9L6.6 2.1"
            stroke={color.canvas}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </span>
  );
}

/** 纵轴「Y 轴同步」固定位开关：名称恒定，同坐标同宽，点按选中 / 取消选中零位移 */
export function YAlignPill(props: {
  aligned: boolean;
  onToggle: () => void;
}) {
  const { aligned, onToggle } = props;
  const tip = aligned
    ? 'Y 轴同步（已选中）：多图共用左侧同一价格刻度，直接比较高低；取消选中后各图使用独立 Y 轴'
    : 'Y 轴同步（未选中）：当前各图各自缩放 Y 轴；点击选中恢复左侧共享 Y 轴';
  return (
    <Tooltip title={tip} mouseEnterDelay={0.25}>
      <button
        type="button"
        data-testid="y-align-toggle"
        aria-pressed={aligned}
        aria-label="Y 轴同步"
        title={tip}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 4,
          width: Y_ALIGN_PILL_WIDTH,
          height: 20,
          padding: '0 5px',
          boxSizing: 'border-box',
          borderRadius: radius.control - 1,
          border: `1px solid ${aligned ? selectAccentFaint : color.hairlineStrong}`,
          background: aligned ? selectSoft : color.canvas,
          color: aligned ? selectSoftInk : color.body,
          fontFamily: font.family,
          fontSize: 11,
          fontWeight: aligned ? 600 : 500,
          lineHeight: '18px',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
          pointerEvents: 'auto',
          flexShrink: 0,
          transition: 'background-color 140ms ease, border-color 140ms ease, color 140ms ease',
        }}
      >
        <SyncCheck checked={aligned} />
        <span>Y 轴同步</span>
      </button>
    </Tooltip>
  );
}

/** 横轴「时间同步」主按钮（P1 落位于首卡滑轨左空槽，合并时间轨拖动 + 悬停 + 框选同步） */
export function TimeSyncPill(props: {
  synced: boolean;
  onClick: () => void;
}) {
  const { synced, onClick } = props;
  const tip = synced
    ? '时间同步（已选中）：拖动时间轨、悬停看数与框选区间在全部图表间同步；取消选中后各图独立查看不同时段'
    : '时间同步（未选中）：每张图独立拖动时间轨与框选区间；点击选中恢复全图时间同步';
  return (
    <Tooltip title={tip} mouseEnterDelay={0.25}>
      <button
        type="button"
        data-testid="time-sync-toggle"
        className="lpl-axis-sync-btn"
        aria-pressed={synced}
        aria-label="时间同步"
        title={tip}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 4,
          height: 22,
          padding: '0 7px',
          boxSizing: 'border-box',
          borderRadius: radius.control - 1,
          border: `1px solid ${synced ? selectAccentFaint : color.hairlineStrong}`,
          background: synced ? selectSoft : color.canvas,
          color: synced ? selectSoftInk : color.body,
          fontFamily: font.family,
          fontSize: 11,
          fontWeight: synced ? 600 : 500,
          lineHeight: '20px',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
          flexShrink: 0,
          transition: 'background-color 140ms ease, border-color 140ms ease, color 140ms ease',
        }}
      >
        <SyncCheck checked={synced} />
        <span>时间同步</span>
      </button>
    </Tooltip>
  );
}

/** 非首卡滑轨左侧的「时间同步」锁定态锚点：
 *  首卡选中「时间同步」后，右侧分图此处自动上锁（🔒 浅蓝锁定态）；取消选中则解锁（🔓 灰态），
 *  仍支持就手点击直接切换同步状态。 */
export function TimeSyncMini(props: {
  synced: boolean;
  onClick: () => void;
}) {
  const { synced, onClick } = props;
  const tip = synced
    ? '已上锁同步：当前与全部图表同步时间轨与区间；点击解锁切为各图独立时段'
    : '未锁定：当前可独立拖动本图时间轨；点击锁定并恢复全图时间同步';
  return (
    <Tooltip title={tip} mouseEnterDelay={0.3}>
      <button
        type="button"
        data-testid="time-sync-mini"
        data-locked={synced ? 'true' : 'false'}
        aria-pressed={synced}
        aria-label={synced ? '时间同步（已上锁）' : '时间同步（未锁定）'}
        title={tip}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          height: 20,
          padding: '0 6px',
          borderRadius: radius.control - 1,
          border: `1px solid ${synced ? selectAccentFaint : 'transparent'}`,
          background: synced ? selectSoftFaint : 'transparent',
          color: synced ? selectSoftInk : color.mute,
          fontFamily: font.family,
          fontSize: 11,
          fontWeight: 500,
          lineHeight: '18px',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
          flexShrink: 0,
          transition: 'background-color 140ms ease, border-color 140ms ease, color 140ms ease',
        }}
      >
        {synced ? <LockOutlined aria-hidden style={{ fontSize: 10 }} /> : <UnlockOutlined aria-hidden style={{ fontSize: 10 }} />}
        <span>时间同步</span>
      </button>
    </Tooltip>
  );
}

/** 区间摘要卡头右侧的「区间同步」临时开关（时间同步开启且存在区间框选时呈现） */
export function RangeDetachPill(props: {
  rangeSynced: boolean;
  onToggle: () => void;
}) {
  const { rangeSynced, onToggle } = props;
  const tip = rangeSynced
    ? '区间同步（已选中）：区间框选跨图同步；取消选中可临时改为仅本图框选（不影响时间窗口同步）'
    : '区间同步（未选中）：当前仅本图独立框选；点击选中恢复全图区间同步';
  return (
    <Tooltip title={tip} mouseEnterDelay={0.25}>
      <button
        type="button"
        data-testid="range-card-sync-toggle"
        aria-pressed={rangeSynced}
        aria-label="区间同步"
        title={tip}
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          height: 20,
          padding: '0 6px',
          borderRadius: radius.control - 1,
          border: `1px solid ${rangeSynced ? selectAccentFaint : color.hairlineStrong}`,
          background: rangeSynced ? selectSoft : color.canvas,
          color: rangeSynced ? selectSoftInk : color.body,
          fontFamily: font.family,
          fontSize: 11,
          fontWeight: rangeSynced ? 600 : 500,
          lineHeight: '18px',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
          flexShrink: 0,
          transition: 'background-color 140ms ease, border-color 140ms ease, color 140ms ease',
        }}
      >
        <SyncCheck checked={rangeSynced} />
        <span>区间同步</span>
      </button>
    </Tooltip>
  );
}
