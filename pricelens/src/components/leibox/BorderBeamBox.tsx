// ============================================================
// BorderBeamBox（借鉴 LeiBox border-beam）
// 静态时完全静默（1px #ebebeb）；仅在异步重算/导入 active=true 时
// 沿边框亮起克制单色浅蓝（#0070f3）细流光，完成后立即熄灭。
// ============================================================
import type { CSSProperties, ReactNode } from 'react';
import './leibox.css';

export default function BorderBeamBox({
  active,
  children,
  style,
  testId,
}: {
  active: boolean;
  children: ReactNode;
  style?: CSSProperties;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      data-active={active ? 'true' : 'false'}
      className="lpl-beam-box"
      style={style}
    >
      {children}
    </div>
  );
}
