import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import { color, radius } from '../../theme/tokens';
import type { SlotNavigation } from './useSlotNavigation';

export default function SlotNavButtons({ navigation }: { navigation: SlotNavigation }) {
  // aria-label 要挂在有角色的元素上读屏才朗读（2026-12-04 审计修复 D-40）
  return (
    <span role="group" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} aria-label="图位翻页">
      <span className="tnum" style={{ minWidth: 52, color: color.body, fontSize: 11, textAlign: 'right' }}>{navigation.rangeText}</span>
      {([
        ['previous', '向左浏览图位', navigation.canPrevious, navigation.offset - 1, <LeftOutlined key="previous" />],
        ['next', '向右浏览图位', navigation.canNext, navigation.offset + 1, <RightOutlined key="next" />],
      ] as const).map(([kind, label, enabled, target, icon]) => (
        <button
          key={kind}
          type="button"
          className="lpl-slot-nav-btn"
          data-testid={`slot-${kind}`}
          aria-label={label}
          disabled={!enabled}
          onClick={() => navigation.go(target)}
          style={{
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 24,
            padding: 0, border: `1px solid ${color.hairline}`, borderRadius: radius.control,
            background: enabled ? color.canvas : color.canvasSoft2, color: enabled ? color.ink : color.hairlineStrong,
            cursor: enabled ? 'pointer' : 'not-allowed',
          }}
        >
          {icon}
        </button>
      ))}
    </span>
  );
}
