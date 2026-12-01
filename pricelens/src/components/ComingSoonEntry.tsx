// ============================================================
// 「2.0 功能」置灰入口（2026-12-01 C1-4）：问 PriceAgent（页头）、预警（页头）、量价走势
// （图表页签）三个入口保留位置，但实现代码已移除——入口置灰不可点（aria-disabled，不响应点击
// 与键盘），右上覆一枚中性小 pill「2.0 功能」，悬停 Tooltip「将在 2.0 版本开放」。
// 2026-12-01（Eason）：「定价推演」属于 3.0——同一组件，version 可配（pill / Tooltip / aria-label 跟着变）。
// 视觉：文字 hairlineStrong（禁用字色）、pill = canvasSoft2 底 + hairline 边 + mute 字（token 色）。
// ============================================================
import type { CSSProperties, ReactNode } from 'react';
import { Tooltip } from 'antd';
import { color, radius } from '../theme/tokens';

export const COMING_SOON_LABEL = '2.0 功能';
export const COMING_SOON_TIP = '将在 2.0 版本开放';

const labelOf = (version: string): string => `${version} 功能`;
const tipOf = (version: string): string => `将在 ${version} 版本开放`;

export function ComingSoonPill({ version = '2.0' }: { version?: string } = {}) {
  return (
    <span
      aria-hidden
      data-testid="coming-soon-pill"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        height: 16,
        padding: '0 5px',
        borderRadius: radius.pill,
        border: `1px solid ${color.hairline}`,
        background: color.canvasSoft2,
        color: color.mute,
        fontSize: 10,
        fontWeight: 400,
        lineHeight: '14px',
        whiteSpace: 'nowrap',
      }}
    >
      {labelOf(version)}
    </span>
  );
}

/** 置灰入口：label 为原入口文字；icon 可选。不可点、不可聚焦触发（tabIndex 保留以便读屏发现，但 Enter / Space 无动作）。 */
export default function ComingSoonEntry({ label, icon, style, height = 30, version = '2.0' }: { label: string; icon?: ReactNode; style?: CSSProperties; height?: number; version?: string }) {
  return (
    <Tooltip title={tipOf(version)}>
      <span
        role="button"
        tabIndex={0}
        aria-disabled="true"
        aria-label={`${label}（${labelOf(version)}，${tipOf(version)}）`}
        data-coming-soon={label}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          height,
          padding: '0 2px',
          fontSize: 13,
          color: color.hairlineStrong,
          cursor: 'not-allowed',
          whiteSpace: 'nowrap',
          userSelect: 'none',
          ...style,
        }}
      >
        {icon}
        <span>{label}</span>
        <ComingSoonPill version={version} />
      </span>
    </Tooltip>
  );
}
