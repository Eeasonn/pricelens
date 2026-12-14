// ============================================================
// S1 双同步控件（2026-12-12 Eason 终版拍板：方案 1 固定命名 + P1 落位）：
// 全部同步开关均采用「确定性固定名称 + 方框选中/取消选中」模式（名字恒定不变，
// 浅蓝选中 = 开，白底灰框 = 关，彻底消除动态变字与告警色歧义）：
// ① 纵轴「Y 轴同步」：2026-12-14 Eason 拍板收进主图工具行（紧贴 4 视图分段器右侧，与摆位「美金 / 本币」同款 28px 轻量勾选），
//    共享左轴恢复纯刻度自然宽度、零占用画布左侧空间、卡片缺口标题无需避让；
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
  fontSize,
  radius,
  selectAccent,
  selectAccentFaint,
  selectSoft,
  selectSoftFaint,
  selectSoftInk,
} from '../../theme/tokens';

/** 独立 Y 轴态卡内币种标题纵向偏移（与共享左轴 SplitAxisColumn 的 USD 基线对齐，切换 ON/OFF 时 USD 零上下跳动） */
export const Y_ALIGN_PRICE_HEADER_TOP = 5;

/** 统一方框勾选标记（选中 = 品牌蓝实心方框+白对勾；未选中 = 白底灰描边空方框） */
function SyncCheck({ checked, subtle = false, size = 11 }: { checked: boolean; subtle?: boolean; size?: number }) {
  const fill = checked ? (subtle ? selectSoftInk : selectAccent) : color.canvas;
  const stroke = checked ? (subtle ? selectSoftInk : selectAccent) : color.hairlineStrong;
  const svgSize = size <= 10 ? 7 : 8;
  return (
    <span
      aria-hidden
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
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
        <svg width={svgSize} height={svgSize} viewBox="0 0 8 8" fill="none" style={{ display: 'block' }}>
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

/** 纵轴「Y 轴同步」工具行轻量勾选按钮（2026-12-14 Eason：紧贴主图 4 视图分段器右侧，与摆位/明细「美金 / 本币」同款 28px 样式，零挤占左侧轴宽） */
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
        className="lpl-only-main"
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
          gap: 6,
          height: 28,
          padding: '0 8px',
          boxSizing: 'border-box',
          borderRadius: radius.control,
          border: 'none',
          background: 'transparent',
          color: aligned ? color.ink : color.body,
          fontFamily: font.family,
          fontSize: fontSize.caption,
          fontWeight: 500,
          lineHeight: '14px',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
          flexShrink: 0,
          transition: 'background-color 140ms ease, color 140ms ease',
        }}
      >
        <span
          aria-hidden
          style={{
            width: 14,
            height: 14,
            borderRadius: 4,
            border: `1.5px solid ${aligned ? selectAccent : color.hairlineStrong}`,
            background: aligned ? selectAccent : color.canvas,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxSizing: 'border-box',
            flexShrink: 0,
            transition: 'border-color 140ms ease, background-color 140ms ease',
          }}
        >
          {aligned && (
            <svg width="9" height="9" viewBox="0 0 10 10" fill="none" aria-hidden>
              <path d="M2 5.2L4.2 7.4L8.2 2.8" stroke={color.onPrimary} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </span>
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
