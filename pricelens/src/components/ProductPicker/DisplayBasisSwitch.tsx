// ============================================================
// 各工具栏共享普通三视图，管理账号另有合并单图。悬停展示对应示意图。
//   · 产品组（compare）    = 按上方选好的产品组展示走势，每组独立一张对比图；
//   · 品牌组（brand）      = 按品牌归类分列，看各品牌产品线趋势；
//   · 价格摆位（placement）= 单时点各品牌全线产品价格档位一览（1 键直达）；
//   · 合并单图（merge）    = 所有产品叠画到一张大图，直接看相对价差。
// ============================================================
import { useState, type ReactNode } from 'react';
import { ConfigProvider, Popover, Segmented } from 'antd';
import {
  AppstoreOutlined,
  BarsOutlined,
  BorderOutlined,
  LayoutOutlined,
} from '@ant-design/icons';
import { prefersReducedMotion } from '../../theme/motion';
import { prepareColumns } from '../../surfaces/pagesViews';
import { useAdminViews } from '../../access/role';
import { useFilters } from '../../state/FiltersContext';
import type { FiltersState } from '../../state/filtersTypes';
import { brandColor, color, fontSize, radius, selectAccentFaint, selectSoft, selectSoftInk } from '../../theme/tokens';
import { brandOfModel } from '../ProductCascader/tree';
import { filterBarTheme } from '../FilterBar';
import { useSlotUi } from './slotUi';
import { useChartContent } from '../../state/chartContent';

// 减少动态效果时没有 transitionend，须让 Segmented 本身也跳过滑块过渡才能落定选中态。
const instantTheme = { ...filterBarTheme, token: { ...filterBarTheme.token, motion: false } };

export type DisplayBasis = 'compare' | 'brand' | 'placement' | 'merge';

export const DISPLAY_BASIS_OPTIONS: {
  label: string;
  value: DisplayBasis;
  shortTag: string;
  tip: string;
  icon: ReactNode;
}[] = [
  {
    label: '产品组',
    value: 'compare',
    shortTag: '按产品组出图',
    tip: '按上方所选产品组展示价格走势，多组并排横向对比',
    icon: <LayoutOutlined aria-hidden style={{ fontSize: 11 }} />,
  },
  {
    label: '品牌组',
    value: 'brand',
    shortTag: '每品牌 1 列趋势',
    tip: '按品牌重新归类全部已选机型，纵览各品牌产品线价格走势',
    icon: <BarsOutlined aria-hidden style={{ fontSize: 11 }} />,
  },
  {
    label: '价格摆位',
    value: 'placement',
    shortTag: '单时点价位梯队',
    tip: '一眼看清最新一期各品牌在不同价位段的布局与空档',
    icon: <AppstoreOutlined aria-hidden style={{ fontSize: 11 }} />,
  },
  {
    label: '合并单图',
    value: 'merge',
    shortTag: '全选叠画同图',
    tip: '把所有已选产品汇入一张大图，直接看跨组绝对价差',
    icon: <BorderOutlined aria-hidden style={{ fontSize: 11 }} />,
  },
];

/** 4 种视图悬停微型示意图（纯 SVG，严格使用 tokens.ts 令牌色） */
function ViewMiniDiagram({ basis }: { basis: DisplayBasis }) {
  const hw = brandColor.HUAWEI;
  const honor = brandColor.HONOR;
  const apple = brandColor.APPLE;
  const samsung = brandColor.SAMSUNG;
  const xiaomi = brandColor.XIAOMI;

  if (basis === 'compare') {
    return (
      <svg width="196" height="68" viewBox="0 0 196 68" aria-hidden style={{ display: 'block' }}>
        <rect x="0.5" y="0.5" width="195" height="67" rx="6" fill={color.canvasSoft} stroke={color.hairline} />
        {/* 左卡：产品组 1 */}
        <rect x="8" y="8" width="86" height="52" rx="5" fill={color.canvas} stroke={selectAccentFaint} />
        <text x="14" y="19" fontSize="8" fontWeight="600" fill={color.body}>组 1</text>
        <line x1="14" y1="30" x2="88" y2="30" stroke={color.hairline} strokeWidth="0.7" />
        <line x1="14" y1="45" x2="88" y2="45" stroke={color.hairline} strokeWidth="0.7" />
        <path d="M16 34 C34 32, 52 26, 86 29" fill="none" stroke={honor} strokeWidth="1.6" strokeLinecap="round" />
        <path d="M16 44 C36 46, 54 34, 86 36" fill="none" stroke={hw} strokeWidth="2" strokeLinecap="round" />
        {/* 右卡：产品组 2 */}
        <rect x="102" y="8" width="86" height="52" rx="5" fill={color.canvas} stroke={selectAccentFaint} />
        <text x="108" y="19" fontSize="8" fontWeight="600" fill={color.body}>组 2</text>
        <line x1="108" y1="30" x2="182" y2="30" stroke={color.hairline} strokeWidth="0.7" />
        <line x1="108" y1="45" x2="182" y2="45" stroke={color.hairline} strokeWidth="0.7" />
        <path d="M110 28 C128 31, 150 34, 180 32" fill="none" stroke={samsung} strokeWidth="1.6" strokeLinecap="round" />
        <path d="M110 42 C130 39, 152 46, 180 43" fill="none" stroke={hw} strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }

  if (basis === 'brand') {
    return (
      <svg width="196" height="68" viewBox="0 0 196 68" aria-hidden style={{ display: 'block' }}>
        <rect x="0.5" y="0.5" width="195" height="67" rx="6" fill={color.canvasSoft} stroke={color.hairline} />
        {/* 共享左 Y 轴线 */}
        <line x1="10" y1="14" x2="10" y2="54" stroke={color.hairlineStrong} strokeWidth="1" />
        {/* Huawei 列 */}
        <rect x="16" y="8" width="54" height="52" rx="5" fill={color.canvas} stroke={color.hairline} />
        <circle cx="23" cy="16" r="2.4" fill={hw} />
        <text x="28" y="19" fontSize="7.5" fontWeight="600" fill={color.ink}>Huawei</text>
        <path d="M21 28 C34 26, 48 31, 64 29" fill="none" stroke={hw} strokeWidth="1.8" strokeLinecap="round" />
        <path d="M21 43 C35 45, 50 40, 64 42" fill="none" stroke={hw} strokeWidth="1.5" strokeLinecap="round" opacity="0.7" />
        {/* Apple 列 */}
        <rect x="75" y="8" width="54" height="52" rx="5" fill={color.canvas} stroke={color.hairline} />
        <circle cx="82" cy="16" r="2.4" fill={apple} />
        <text x="87" y="19" fontSize="7.5" fontWeight="600" fill={color.ink}>Apple</text>
        <path d="M80 25 C94 26, 108 24, 123 26" fill="none" stroke={apple} strokeWidth="1.7" strokeLinecap="round" />
        <path d="M80 39 C96 38, 108 42, 123 40" fill="none" stroke={apple} strokeWidth="1.4" strokeLinecap="round" opacity="0.65" />
        {/* Samsung 列 */}
        <rect x="134" y="8" width="54" height="52" rx="5" fill={color.canvas} stroke={color.hairline} />
        <circle cx="141" cy="16" r="2.4" fill={samsung} />
        <text x="146" y="19" fontSize="7.5" fontWeight="600" fill={color.ink}>Samsung</text>
        <path d="M139 30 C152 33, 166 29, 182 32" fill="none" stroke={samsung} strokeWidth="1.7" strokeLinecap="round" />
        <path d="M139 46 C152 44, 168 48, 182 47" fill="none" stroke={samsung} strokeWidth="1.4" strokeLinecap="round" opacity="0.65" />
      </svg>
    );
  }

  if (basis === 'placement') {
    return (
      <svg width="196" height="68" viewBox="0 0 196 68" aria-hidden style={{ display: 'block' }}>
        <rect x="0.5" y="0.5" width="195" height="67" rx="6" fill={color.canvasSoft} stroke={color.hairline} />
        {/* 横向价格档位参考线 */}
        <line x1="10" y1="24" x2="188" y2="24" stroke={color.hairline} strokeWidth="0.8" strokeDasharray="2 2" />
        <line x1="10" y1="40" x2="188" y2="40" stroke={color.hairline} strokeWidth="0.8" strokeDasharray="2 2" />
        <line x1="10" y1="54" x2="188" y2="54" stroke={color.hairline} strokeWidth="0.8" strokeDasharray="2 2" />
        {/* 3 列品牌摆位卡 */}
        <rect x="14" y="8" width="54" height="52" rx="5" fill={color.canvas} stroke={color.hairline} />
        <rect x="19" y="15" width="44" height="9" rx="3" fill={selectSoft} stroke={hw} strokeWidth="1" />
        <rect x="19" y="30" width="44" height="9" rx="3" fill={color.canvas} stroke={hw} strokeWidth="0.9" />
        <rect x="19" y="46" width="44" height="9" rx="3" fill={color.canvas} stroke={hw} strokeWidth="0.9" />

        <rect x="73" y="8" width="54" height="52" rx="5" fill={color.canvas} stroke={color.hairline} />
        <rect x="78" y="13" width="44" height="9" rx="3" fill={color.canvas} stroke={apple} strokeWidth="0.9" />
        <rect x="78" y="27" width="44" height="9" rx="3" fill={color.canvas} stroke={apple} strokeWidth="0.9" />

        <rect x="132" y="8" width="54" height="52" rx="5" fill={color.canvas} stroke={color.hairline} />
        <rect x="137" y="19" width="44" height="9" rx="3" fill={color.canvas} stroke={samsung} strokeWidth="0.9" />
        <rect x="137" y="34" width="44" height="9" rx="3" fill={color.canvas} stroke={samsung} strokeWidth="0.9" />
        <rect x="137" y="48" width="44" height="8" rx="3" fill={color.canvas} stroke={xiaomi} strokeWidth="0.9" />
      </svg>
    );
  }

  // merge
  return (
    <svg width="196" height="68" viewBox="0 0 196 68" aria-hidden style={{ display: 'block' }}>
      <rect x="0.5" y="0.5" width="195" height="67" rx="6" fill={color.canvasSoft} stroke={color.hairline} />
      <rect x="8" y="8" width="180" height="52" rx="5" fill={color.canvas} stroke={selectAccentFaint} />
      <line x1="16" y1="22" x2="180" y2="22" stroke={color.hairline} strokeWidth="0.7" />
      <line x1="16" y1="36" x2="180" y2="36" stroke={color.hairline} strokeWidth="0.7" />
      <line x1="16" y1="50" x2="180" y2="50" stroke={color.hairline} strokeWidth="0.7" />
      <path d="M18 18 C62 16, 120 22, 178 19" fill="none" stroke={apple} strokeWidth="1.6" strokeLinecap="round" />
      <path d="M18 30 C64 34, 118 24, 178 28" fill="none" stroke={hw} strokeWidth="2.1" strokeLinecap="round" />
      <path d="M18 39 C68 37, 122 43, 178 36" fill="none" stroke={honor} strokeWidth="1.6" strokeLinecap="round" />
      <path d="M18 50 C68 52, 122 48, 178 49" fill="none" stroke={xiaomi} strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** 当前视图档：合并优先 → 品牌摆位 / 品牌趋势 → 按组对比 */
export function displayBasisOf(state: Pick<FiltersState, 'viewMode' | 'columns'>, mergeView: boolean): DisplayBasis {
  if (mergeView) return 'merge';
  if (state.viewMode === 'columns') {
    return state.columns.layout === 'placement' ? 'placement' : 'brand';
  }
  return 'compare';
}

export default function DisplayBasisSwitch({ testId = 'display-basis-switch', mainsCount }: { testId?: string; mainsCount?: number }) {
  const { state, actions } = useFilters();
  const allowMerge = useAdminViews();
  const { targetGroupId, setActiveId, mergeView, setMergeView } = useSlotUi();
  const { priceSubview, setPriceSubview } = useChartContent();
  const [hovered, setHovered] = useState<DisplayBasis | null>(null);

  const mains = state.mains;
  const currentBasis = displayBasisOf(state, allowMerge && mergeView);
  // 多平台对比不属于这四档：此时不高亮任何档，点击任意一档均立即退出多平台对比并落入所选视图
  const value: DisplayBasis | 'platforms' = priceSubview === 'platforms' ? 'platforms' : currentBasis;
  const mergeDisabled = !allowMerge || ((mainsCount ?? mains.length) <= 1 && currentBasis !== 'merge');

  const selectView = (next: DisplayBasis): void => {
    setHovered(null);
    if (next === value && priceSubview !== 'platforms') return;
    if (next === 'merge' && mergeDisabled) return;
    if (priceSubview === 'platforms') setPriceSubview('products');
    if (next === 'merge') {
      actions.setViewMode('compare');
      setMergeView(true);
      setActiveId(targetGroupId ?? mains[0]?.id ?? null);
      return;
    }
    setMergeView(false);
    if (next === 'compare') {
      actions.setViewMode('compare');
      setActiveId(targetGroupId ?? mains[0]?.id ?? null);
      return;
    }
    actions.setViewMode('columns');
    actions.setColumns({ groupBy: 'brand', layout: next === 'placement' ? 'placement' : 'trend' });
    const source = mains.find((g) => g.id === targetGroupId) ?? mains[0];
    if (source?.main) setActiveId(`brand|${brandOfModel(source.main.modelId)}`);
  };

  const visibleOptions = DISPLAY_BASIS_OPTIONS.filter((opt) => allowMerge || opt.value !== 'merge');
  const options = visibleOptions.map((opt) => {
    const disabled = opt.value === 'merge' && mergeDisabled;
    const tip = disabled ? '选择 2 组以上产品组可用' : opt.tip;
    const isCurrent = opt.value === value;
    return {
      value: opt.value,
      disabled,
      label: (
        <Popover
          trigger="hover"
          open={hovered === opt.value}
          onOpenChange={(next) => setHovered(next ? opt.value : null)}
          mouseEnterDelay={0.14}
          mouseLeaveDelay={0.04}
          placement="bottomLeft"
          arrow={false}
          destroyOnHidden
          styles={{ body: { padding: '10px 11px' } }}
          content={
            <div
              data-testid={`view-preview-${opt.value}`}
              style={{ width: 196, display: 'flex', flexDirection: 'column', gap: 7, pointerEvents: 'none' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ fontSize: fontSize.caption, fontWeight: 600, color: color.ink }}>{opt.label}</span>
                <span
                  style={{
                    fontSize: 10,
                    lineHeight: '16px',
                    padding: '0 6px',
                    borderRadius: radius.pill,
                    background: isCurrent ? selectSoft : color.canvasSoft2,
                    color: isCurrent ? selectSoftInk : color.mute,
                    fontWeight: isCurrent ? 600 : 500,
                  }}
                >
                  {isCurrent ? '当前视图' : opt.shortTag}
                </span>
              </div>
              <ViewMiniDiagram basis={opt.value} />
              <div style={{ fontSize: 11, lineHeight: '16px', color: disabled ? color.mute : color.body }}>
                {tip}
              </div>
            </div>
          }
        >
          <span
            title={disabled ? tip : undefined}
            onPointerEnter={() => prepareColumns(opt.value)}
            onPointerDown={() => prepareColumns(opt.value)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}
          >
            {opt.icon}
            <span>{opt.label}</span>
          </span>
        </Popover>
      ),
    };
  });

  return (
    <ConfigProvider theme={prefersReducedMotion() ? instantTheme : filterBarTheme}>
      <span data-testid={testId} onFocus={() => prepareColumns('brand')} data-preview-open={hovered ?? ''} style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
        <Segmented
          size="small"
          aria-label="视图切换"
          value={value}
          onChange={(v) => selectView(v as DisplayBasis)}
          options={options}
        />
      </span>
    </ConfigProvider>
  );
}
