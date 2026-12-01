// ============================================================
// 产品组竞品来源（2026-12-01 C2「筛选器两种叙事」）：
//  · 对标 = 竞品来自人工对标表（自动匹配开着，或组内有按对标带出的竞品）；
//  · 自动 = 竞品来自按档位自动匹配（同档位 + 价格最近，compareSources 标 tier）；
//  · 手动 = 只有用户手动添加的竞品（或还没有竞品）。
// 通用规则：只看组的来源登记，不按具体型号 / 品牌 / 国家分支。
// ============================================================
import { Tooltip } from 'antd';
import type { MainProduct } from '../../state/filtersTypes';
import { color, radius } from '../../theme/tokens';

export type GroupSource = 'benchmark' | 'auto' | 'manual';

export function groupSourceOf(card: Pick<MainProduct, 'auto' | 'compares' | 'compareSources'>): GroupSource {
  const sources = Object.values(card.compareSources ?? {});
  if (card.compares.length && sources.length && sources.every((s) => s === 'tier')) return 'auto';
  if (card.auto) return 'benchmark';
  if (card.compares.length && sources.includes('tier')) return 'auto';
  return 'manual';
}

export const GROUP_SOURCE_LABEL: Record<GroupSource, string> = { benchmark: '对标', auto: '自动', manual: '手动' };
export const GROUP_SOURCE_TIP: Record<GroupSource, string> = {
  benchmark: '竞品来自人工对标表（数据管理 → 竞品对标）；在选品器里可切到「按档位」自动匹配',
  auto: '竞品按价格自动匹配：同档位 + 价格最近；在选品器里可切到「按产品」用对标表',
  manual: '竞品为手动添加',
};

/** 组标题处的小来源 tag（中性 pill；文字承载语义） */
export function GroupSourceTag({ card, style }: { card: Pick<MainProduct, 'auto' | 'compares' | 'compareSources'>; style?: React.CSSProperties }) {
  const src = groupSourceOf(card);
  return (
    <Tooltip title={GROUP_SOURCE_TIP[src]}>
      <span
        data-testid="group-source-tag"
        data-source={src}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          height: 16,
          padding: '0 5px',
          borderRadius: radius.pill,
          border: `1px solid ${color.hairline}`,
          background: color.canvas,
          color: color.mute,
          fontSize: 10,
          lineHeight: '14px',
          whiteSpace: 'nowrap',
          flexShrink: 0,
          ...style,
        }}
      >
        {GROUP_SOURCE_LABEL[src]}
      </span>
    </Tooltip>
  );
}
