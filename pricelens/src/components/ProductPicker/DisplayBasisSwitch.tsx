// ============================================================
// 主图 4 视图平铺分段器（2026-12-11 Eason 拍板方案 1）：
// 原「显示：产品组｜品牌｜合并」+ 品牌内二次切换「展示：趋势｜摆位」合二为一，
// 一步直达 4 种业务视图（去掉冗余「显示」前缀字，每项带微图标与悬停白话释义）：
//   · 按组对比（compare）  = 每组产品独立成图，方便组间并排对比；
//   · 按品牌（brand）      = 按品牌归类分列，看各品牌产品线趋势；
//   · 价格摆位（placement）= 单时点各品牌全线产品价格档位一览（1 键直达，不再先切品牌再切摆位）；
//   · 合并单图（merge）    = 所有产品叠画到一张大图，直接看相对价差。
// ============================================================
import { ConfigProvider, Segmented, Tooltip } from 'antd';
import {
  AppstoreOutlined,
  BarsOutlined,
  BorderOutlined,
  LayoutOutlined,
} from '@ant-design/icons';
import type { ReactNode } from 'react';
import { useFilters } from '../../state/FiltersContext';
import type { FiltersState } from '../../state/filtersTypes';
import { brandOfModel } from '../ProductCascader/tree';
import { filterBarTheme } from '../FilterBar';
import { useSlotUi } from './slotUi';
import { useChartContent } from '../../state/chartContent';

export type DisplayBasis = 'compare' | 'brand' | 'placement' | 'merge';

export const DISPLAY_BASIS_OPTIONS: {
  label: string;
  value: DisplayBasis;
  tip: string;
  icon: ReactNode;
}[] = [
  {
    label: '按组对比',
    value: 'compare',
    tip: '每组产品独立成图，方便组间并排对比',
    icon: <LayoutOutlined aria-hidden style={{ fontSize: 11 }} />,
  },
  {
    label: '按品牌',
    value: 'brand',
    tip: '按品牌归类分列，看各品牌产品线价格趋势',
    icon: <BarsOutlined aria-hidden style={{ fontSize: 11 }} />,
  },
  {
    label: '价格摆位',
    value: 'placement',
    tip: '单时点各品牌全线产品价格档位一览',
    icon: <AppstoreOutlined aria-hidden style={{ fontSize: 11 }} />,
  },
  {
    label: '合并单图',
    value: 'merge',
    tip: '所有已选产品叠画到一张大图，直接看相对价差',
    icon: <BorderOutlined aria-hidden style={{ fontSize: 11 }} />,
  },
];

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
  const { targetGroupId, setActiveId, mergeView, setMergeView } = useSlotUi();
  const { priceSubview, setPriceSubview } = useChartContent();
  const mains = state.mains;
  // 多平台对比不属于这四档：此时不高亮任何档
  const value: DisplayBasis | 'platforms' = priceSubview === 'platforms' ? 'platforms' : displayBasisOf(state, mergeView);
  const mergeDisabled = (mainsCount ?? mains.length) <= 1 && value !== 'merge';
  const options = DISPLAY_BASIS_OPTIONS.map((opt) => {
    const disabled = opt.value === 'merge' && mergeDisabled;
    const tip = disabled ? '选择 2 组以上产品组可用' : opt.tip;
    return {
      value: opt.value,
      disabled,
      label: (
        <Tooltip title={tip} mouseEnterDelay={0.35}>
          <span
            title={tip}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}
          >
            {opt.icon}
            <span>{opt.label}</span>
          </span>
        </Tooltip>
      ),
    };
  });

  const selectView = (next: DisplayBasis): void => {
    if (next === value) return;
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

  return (
    <ConfigProvider theme={filterBarTheme}>
      <span data-testid={testId} style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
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
