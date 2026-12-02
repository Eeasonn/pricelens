// ============================================================
// 图卡小工具按钮（2026-12-02 第六轮 E6）：分离面板 / 分列视图每张图卡共用的
// 「一键显隐（眼睛）」与「‹ › 换位」小方钮。常显、18×16 hairline，按压浅蓝；
// 禁用（如最后一张不可隐藏、已在边缘）= 半透明灰。index 与 ColumnsView 共用，
// 保证两处交互语言一致。
// ============================================================
import type { ReactNode } from 'react';
import { color, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';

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
