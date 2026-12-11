// ============================================================
// S1 双同步控件（2026-12-12 Eason 拍板）：
// ① 纵轴「⇳ 已拉齐 / ⇳ 独立轴」紧贴 Y 轴顶部（开 = 共享左轴顶；关 = 首张可见卡自有 Y 轴顶）；
// ② 横轴「⇆ 时间联动 / 🔓 独立时段」（合并原时间轨同步 + 框选同步），支持 P1（首卡滑轨左空槽）
//    与 P4（?tm=p4，联动态下方合一共享轨 / 独立态拆回卡内多轨）；
// ③ 区间摘要卡头轻量化临时脱离按钮「⇆ 区间已联动 / 仅本图 · 恢复联动」。
// 全部色值严格引用 src/theme/tokens.ts，零裸色值。
// ============================================================
import { Tooltip } from 'antd';
import {
  ColumnHeightOutlined,
  LinkOutlined,
  SwapOutlined,
  UnlockOutlined,
} from '@ant-design/icons';
import type { Granularity } from '../../dataModel/types';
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
import SplitTimeTrack, { TRACK_LABELS } from './SplitTimeTrack';

/** Y 轴拉齐按钮固定锚点几何（2026-12-12 Eason：按与不按零位移）：
 *  left = 首卡边框 1px + 内边距 8px = 9px；
 *  top = 21px（压边缺角标题底 19px 下留 2px，高 20px → 底 41px，在 USD 行 43px 之上留 2px）；
 *  width = 66px（9 + 66 = 75px，共享轴最小列宽 75px：拉齐态右缘齐轴刻度，独立态左缘齐首卡内缘）。 */
export const Y_ALIGN_ANCHOR_LEFT = 9;
export const Y_ALIGN_ANCHOR_TOP = 21;
export const Y_ALIGN_PILL_WIDTH = 66;
export const Y_ALIGN_AXIS_MIN_WIDTH = Y_ALIGN_ANCHOR_LEFT + Y_ALIGN_PILL_WIDTH;
export const Y_ALIGN_PRICE_HEADER_TOP = 5;

/** Y 轴顶部「已拉齐 / 独立轴」固定位开关：同坐标同宽，点按切换零位移 */
export function YAlignPill(props: {
  aligned: boolean;
  onToggle: () => void;
}) {
  const { aligned, onToggle } = props;
  const tip = aligned
    ? 'Y 轴已拉齐：多图共用左侧同一价格标尺，直接比较高低；点此切为各图独立 Y 轴（放大跨价位曲线）'
    : '当前各图独立 Y 轴（各自按价格范围放大）；点此重新拉齐为左侧共享 Y 轴';
  return (
    <Tooltip title={tip} mouseEnterDelay={0.25}>
      <button
        type="button"
        data-testid="y-align-toggle"
        aria-pressed={aligned}
        aria-label={aligned ? 'Y 轴已拉齐，点击切为各图独立' : 'Y 轴独立中，点击拉齐 Y 轴'}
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
          gap: 3,
          width: Y_ALIGN_PILL_WIDTH,
          height: 20,
          padding: '0 6px',
          boxSizing: 'border-box',
          borderRadius: radius.control - 1,
          border: `1px solid ${aligned ? selectAccentFaint : color.warning}`,
          background: aligned ? selectSoft : color.warningSoft,
          color: aligned ? selectSoftInk : color.warningInk,
          fontFamily: font.family,
          fontSize: 11,
          fontWeight: 600,
          lineHeight: '18px',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
          pointerEvents: 'auto',
          flexShrink: 0,
          transition: 'background-color 140ms ease, border-color 140ms ease, color 140ms ease',
        }}
      >
        <ColumnHeightOutlined aria-hidden style={{ fontSize: 10 }} />
        <span>{aligned ? '已拉齐' : '独立轴'}</span>
      </button>
    </Tooltip>
  );
}

/** 横轴「时间联动」主按钮（合并时间轨同步 + 区间框选同步） */
export function TimeSyncPill(props: {
  synced: boolean;
  variant?: 'p1' | 'p4-unified' | 'p4-split';
  onClick: () => void;
}) {
  const { synced, variant = 'p1', onClick } = props;
  const label =
    variant === 'p4-unified'
      ? '时间已联动 · 拆为独立轨'
      : variant === 'p4-split'
        ? '恢复合轨'
        : synced
          ? '时间联动'
          : '独立时段';
  const tip = synced
    ? '时间联动（开）：拖动时间轨、悬停看数与框选区间在全部图表间同步；点击切为各图独立查看不同时段'
    : '独立时段（关）：每张图可独立拖动时间轨、查看不同时段及各自框选区间；点击恢复全图时间联动';
  return (
    <Tooltip title={tip} mouseEnterDelay={0.25}>
      <button
        type="button"
        data-testid="time-sync-toggle"
        className="lpl-axis-sync-btn"
        aria-pressed={synced}
        aria-label={synced ? '时间联动（开）' : '独立时段（关）'}
        title={tip}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          height: 22,
          padding: '0 8px',
          borderRadius: radius.pill,
          border: `1px solid ${synced ? selectAccentFaint : color.warning}`,
          background: synced ? selectSoft : color.warningSoft,
          color: synced ? selectSoftInk : color.warningInk,
          fontFamily: font.family,
          fontSize: 11,
          fontWeight: 600,
          lineHeight: '20px',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
          flexShrink: 0,
          transition: 'background-color 140ms ease, border-color 140ms ease, color 140ms ease',
        }}
      >
        {synced ? <SwapOutlined aria-hidden style={{ fontSize: 10 }} /> : <UnlockOutlined aria-hidden style={{ fontSize: 10 }} />}
        <span>{label}</span>
      </button>
    </Tooltip>
  );
}

/** 非首卡滑轨左侧的轻量化联动状态锚点（不重复堆重按钮，但就手点一下也能直接切换） */
export function TimeSyncMini(props: {
  synced: boolean;
  onClick: () => void;
}) {
  const { synced, onClick } = props;
  const tip = synced
    ? '已与全图时间联动（点此切为各图独立时段）'
    : '各图独立时段中（点此恢复全图时间联动）';
  return (
    <Tooltip title={tip} mouseEnterDelay={0.3}>
      <button
        type="button"
        data-testid="time-sync-mini"
        aria-pressed={synced}
        aria-label={synced ? '已与全图时间联动' : '独立时段中'}
        title={tip}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 3,
          height: 20,
          padding: '0 6px',
          borderRadius: radius.pill,
          border: `1px solid ${synced ? 'transparent' : color.warning}`,
          background: synced ? 'transparent' : color.warningSoft,
          color: synced ? color.mute : color.warningInk,
          fontFamily: font.family,
          fontSize: 11,
          fontWeight: synced ? 500 : 600,
          lineHeight: '18px',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
          flexShrink: 0,
          transition: 'background-color 140ms ease, border-color 140ms ease, color 140ms ease',
        }}
      >
        {synced ? <LinkOutlined aria-hidden style={{ fontSize: 10 }} /> : <UnlockOutlined aria-hidden style={{ fontSize: 10 }} />}
        <span>{synced ? '联动中' : '独立中'}</span>
      </button>
    </Tooltip>
  );
}

/** 区间摘要卡头右侧的轻量临时解绑开关（时间联动开着且存在区间框选时呈现） */
export function RangeDetachPill(props: {
  rangeSynced: boolean;
  onToggle: () => void;
}) {
  const { rangeSynced, onToggle } = props;
  const tip = rangeSynced
    ? '区间框选已跨图联动；点此切为仅本图独立框选（不影响时间窗口联动）'
    : '当前仅本图独立框选；点此恢复全图区间框选联动';
  return (
    <Tooltip title={tip} mouseEnterDelay={0.25}>
      <button
        type="button"
        data-testid="range-card-sync-toggle"
        aria-pressed={rangeSynced}
        aria-label={rangeSynced ? '区间已联动，点击切为仅本图框选' : '仅本图框选，点击恢复联动'}
        title={tip}
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 3,
          height: 20,
          padding: '0 7px',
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
        }}
      >
        <SwapOutlined aria-hidden style={{ fontSize: 10 }} />
        <span>{rangeSynced ? '区间已联动' : '仅本图 · 恢复联动'}</span>
      </button>
    </Tooltip>
  );
}

/** P4 联动态：下方合一全宽共享时间轨（点击左端按钮立即物理拆回每张卡片各自底部独立拖动） */
export function UnifiedTimeTrackBar(props: {
  ids: string[];
  lo: number;
  hi: number;
  s: number;
  e: number;
  granularity: Granularity;
  onChange: (s: number, e: number) => void;
  onAdjusting?: (v: boolean) => void;
  onSplit: () => void;
}) {
  return (
    <div
      data-testid="unified-time-track-bar"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        marginTop: 8,
        padding: '4px 12px',
        borderRadius: radius.card,
        border: `1px solid ${selectAccentFaint}`,
        background: selectSoftFaint,
      }}
    >
      <TimeSyncPill synced variant="p4-unified" onClick={props.onSplit} />
      <div style={{ flex: '1 1 0', minWidth: 0 }}>
        <SplitTimeTrack
          ids={props.ids}
          lo={props.lo}
          hi={props.hi}
          s={props.s}
          e={props.e}
          granularity={props.granularity}
          onChange={props.onChange}
          onAdjusting={props.onAdjusting}
          labels={TRACK_LABELS.filter}
        />
      </div>
    </div>
  );
}

export const UNIFIED_SYNC_FONT_SIZE = fontSize.caption;
export const UNIFIED_SYNC_ACCENT = selectAccent;
