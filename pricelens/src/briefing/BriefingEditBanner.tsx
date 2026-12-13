// ============================================================
// 「调出修改」看板顶部状态条：
// 当用户在简报侧边栏点击某页的「调出修改」时，把该页筛选配方还原至看板并在图卡顶部显示此浅蓝条，
// 支持「保存更新回简报 / 另存为新页 / 退出修改」。
// ============================================================
import { CheckOutlined, CloseOutlined, CopyOutlined, EditOutlined, LoadingOutlined } from '@ant-design/icons';
import { color, font, radius, selectAccent, selectAccentFaint, selectSoft, selectSoftFaint, selectSoftInk } from '../theme/tokens';
import type { BriefingCaptureKind, BriefingSlide } from './types';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;

export default function BriefingEditBanner({
  slide,
  slideIndex,
  busy,
  onSaveOverwrite,
  onSaveAsNew,
  onCancel,
}: {
  slide: BriefingSlide;
  slideIndex: number;
  busy: boolean;
  onSaveOverwrite: (kind?: BriefingCaptureKind) => void;
  onSaveAsNew: (kind?: BriefingCaptureKind) => void;
  onCancel: () => void;
}) {
  return (
    <div
      data-testid="briefing-edit-banner"
      role="status"
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8,
        padding: '8px 14px',
        marginBottom: 10,
        borderRadius: radius.card,
        border: `1px solid ${selectAccentFaint}`,
        background: selectSoftFaint,
        boxSizing: 'border-box',
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          padding: '2px 8px',
          borderRadius: 5,
          background: selectSoft,
          color: selectSoftInk,
          fontSize: 11.5,
          fontWeight: 600,
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        <EditOutlined aria-hidden style={{ fontSize: 11 }} />
        正在修改报告第 <span className="tnum" style={NUM}>{slideIndex}</span> 页
      </span>
      <span
        className="lpl-ellipsis"
        title={slide.title}
        style={{
          flex: '1 1 200px',
          minWidth: 0,
          fontSize: 12.5,
          color: color.ink,
          fontWeight: 500,
        }}
      >
        「{slide.title}」
        <span style={{ marginLeft: 8, fontSize: 11.5, fontWeight: 400, color: color.body }}>
          调整上方筛选器或图表样式后，点右侧保存更新该页
        </span>
      </span>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        <button
          type="button"
          data-testid="briefing-edit-save"
          disabled={busy}
          onClick={() => onSaveOverwrite()}
          style={{
            height: 26,
            padding: '0 10px',
            border: `1px solid ${selectAccent}`,
            borderRadius: radius.control,
            background: selectAccent,
            color: color.onPrimary,
            font: 'inherit',
            fontSize: 12,
            fontWeight: 600,
            cursor: busy ? 'wait' : 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            whiteSpace: 'nowrap',
          }}
        >
          {busy ? <LoadingOutlined style={{ fontSize: 11 }} /> : <CheckOutlined style={{ fontSize: 11 }} />}
          <span>保存更新回报告</span>
        </button>
        <button
          type="button"
          data-testid="briefing-edit-save-as"
          disabled={busy}
          onClick={() => onSaveAsNew()}
          style={{
            height: 26,
            padding: '0 9px',
            border: `1px solid ${selectAccentFaint}`,
            borderRadius: radius.control,
            background: color.canvas,
            color: selectSoftInk,
            font: 'inherit',
            fontSize: 12,
            fontWeight: 500,
            cursor: busy ? 'wait' : 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            whiteSpace: 'nowrap',
          }}
        >
          <CopyOutlined style={{ fontSize: 11 }} />
          <span>另存为新页</span>
        </button>
        <button
          type="button"
          data-testid="briefing-edit-cancel"
          disabled={busy}
          onClick={onCancel}
          style={{
            height: 26,
            padding: '0 9px',
            border: `1px solid ${color.hairlineStrong}`,
            borderRadius: radius.control,
            background: color.canvas,
            color: color.body,
            font: 'inherit',
            fontSize: 12,
            fontWeight: 500,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            whiteSpace: 'nowrap',
          }}
        >
          <CloseOutlined style={{ fontSize: 10 }} />
          <span>退出修改</span>
        </button>
      </div>
    </div>
  );
}
