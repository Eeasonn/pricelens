// ============================================================
// 图表卡片顶行右侧「+ 收藏到简报 ▾」分裂按钮：
// · 主按钮一键收藏当前纯净图（去交互按钮与滚动条）；
// · 下拉支持选择「仅收藏当前图 / 收藏图 + 价格明细表 / 仅收藏价格明细表」。
// ============================================================
import { Dropdown, Tooltip, type MenuProps } from 'antd';
import { DownOutlined, FilePptOutlined, LoadingOutlined, PlusOutlined, TableOutlined } from '@ant-design/icons';
import { color, font, radius, selectAccent, selectSoft, selectSoftInk } from '../theme/tokens';
import type { BriefingCaptureKind } from './types';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;

export default function BriefingCollectButton({
  busy,
  hasTable,
  slideCount,
  editingIndex,
  onCollect,
}: {
  busy: boolean;
  hasTable: boolean;
  slideCount: number;
  /** 若当前正在「调出修改」第 N 页（1-based），按钮给予轻量提示 */
  editingIndex?: number | null;
  onCollect: (kind: BriefingCaptureKind) => void;
}) {
  const menuItems: MenuProps['items'] = [
    {
      key: 'chart',
      icon: <FilePptOutlined style={{ fontSize: 12 }} />,
      label: (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <span style={{ fontSize: 12, fontWeight: 500 }}>仅收藏当前图</span>
          <span style={{ fontSize: 11, color: color.mute }}>自动去除工具栏与滚动条，保留完整图表</span>
        </div>
      ),
      onClick: () => onCollect('chart'),
    },
    {
      key: 'chart_table',
      disabled: !hasTable,
      icon: <TableOutlined style={{ fontSize: 12 }} />,
      label: (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <span style={{ fontSize: 12, fontWeight: 500 }}>收藏「图 + 价格明细表」</span>
          <span style={{ fontSize: 11, color: color.mute }}>
            {hasTable ? '导出时紧随图表附原生可编辑 PPT 表格页' : '当前视图暂无可附带的价格明细表'}
          </span>
        </div>
      ),
      onClick: () => onCollect('chart_table'),
    },
    {
      key: 'table',
      disabled: !hasTable,
      icon: <TableOutlined style={{ fontSize: 12 }} />,
      label: (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <span style={{ fontSize: 12, fontWeight: 500 }}>仅收藏价格明细表</span>
          <span style={{ fontSize: 11, color: color.mute }}>
            {hasTable ? '直接生成可编辑 PowerPoint 原生表格页' : '当前视图暂无价格明细表'}
          </span>
        </div>
      ),
      onClick: () => onCollect('table'),
    },
  ];

  const isEditing = editingIndex != null && editingIndex > 0;

  return (
    <div
      data-testid="briefing-collect-group"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        marginBottom: 4,
        borderRadius: radius.control,
        border: `1px solid ${isEditing ? selectAccent : color.hairlineStrong}`,
        background: isEditing ? selectSoft : color.canvas,
        overflow: 'hidden',
        flexShrink: 0,
      }}
    >
      <Tooltip
        title={isEditing ? `另存当前画布为新页（上方蓝条可覆盖更新第 ${editingIndex} 页）` : '将当前视图纯净截图收藏到右侧简报篮，用于编排并导出 W49 同款 PPTX'}
        mouseEnterDelay={0.45}
      >
        <button
          type="button"
          data-testid="briefing-collect-btn"
          disabled={busy}
          onClick={() => onCollect('chart')}
          style={{
            height: 26,
            padding: '0 9px',
            border: 'none',
            background: 'transparent',
            color: isEditing ? selectSoftInk : color.ink,
            font: 'inherit',
            fontSize: 12,
            fontWeight: 500,
            cursor: busy ? 'wait' : 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            whiteSpace: 'nowrap',
          }}
        >
          {busy ? <LoadingOutlined style={{ fontSize: 11 }} /> : <PlusOutlined style={{ fontSize: 11 }} />}
          <span>{busy ? '采集中…' : '收藏到简报'}</span>
          {slideCount > 0 && !busy && (
            <span
              className="tnum"
              style={{
                ...NUM,
                fontSize: 10.5,
                lineHeight: '15px',
                padding: '0 5px',
                borderRadius: radius.pill,
                background: selectSoft,
                color: selectSoftInk,
                fontWeight: 600,
              }}
            >
              {slideCount}
            </span>
          )}
        </button>
      </Tooltip>
      <Dropdown trigger={['click']} placement="bottomRight" menu={{ items: menuItems }} disabled={busy}>
        <button
          type="button"
          data-testid="briefing-collect-more"
          aria-label="选择收藏形态"
          disabled={busy}
          style={{
            width: 22,
            height: 26,
            padding: 0,
            border: 'none',
            borderLeft: `1px solid ${isEditing ? 'rgba(0, 112, 243, 0.25)' : color.hairline}`,
            background: 'transparent',
            color: isEditing ? selectSoftInk : color.mute,
            cursor: busy ? 'wait' : 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <DownOutlined style={{ fontSize: 9 }} />
        </button>
      </Dropdown>
    </div>
  );
}
