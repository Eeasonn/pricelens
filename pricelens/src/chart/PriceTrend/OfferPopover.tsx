// ============================================================
// offer 徽章（仅折线上定位标记，纯展示无点击弹窗）：
// 促销/分期/组合权益详情直接随产品悬停浮窗（tip-main）一并呈现，不再单独弹出促销卡。
// 同一系列「同档期+同权益组合」仅在首周画一枚白底琥珀描边圆点徽标，pointer-events: none 不遮挡十字线移动。
// ============================================================
import { GiftOutlined } from '@ant-design/icons';
import type { OfferInfo } from '../../dataModel/types';
import { color } from '../../theme/tokens';

export default function OfferPopover({ x, y }: { x: number; y: number; offer?: OfferInfo }) {
  return (
    <span
      data-testid="offer-badge"
      aria-hidden="true"
      style={{
        position: 'absolute',
        left: x,
        // 上移到点上方 13px，避免遮挡折线实心数据点
        top: y - 13,
        width: 14,
        height: 14,
        background: color.canvas,
        border: `1.5px solid ${color.warning}`,
        borderRadius: '50%',
        display: 'grid',
        placeItems: 'center',
        pointerEvents: 'none',
        padding: 0,
        zIndex: 7,
        transform: 'translate(-50%, -50%)',
        boxShadow: '0 1px 2px rgba(0,0,0,0.10)',
      }}
    >
      <span style={{ fontSize: 8, lineHeight: 1, color: color.warning, display: 'inline-flex' }}>
        <GiftOutlined />
      </span>
    </span>
  );
}
