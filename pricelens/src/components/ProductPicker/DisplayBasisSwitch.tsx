// ============================================================
// 「显示：产品组｜品牌｜系列｜档位」——同一份状态（viewMode + columns.groupBy）三处渲染：
// 选品浮窗顶行、主图工具行左上角、分列视图工具行左上角（Eason 2026-12-01 深夜 57④：
// 分图按钮同时放在主图左上角和筛选器、两处实时同步）。默认 = 产品组（对标视图）；
// 品牌 / 系列 / 档位 = 分列视图（特殊编辑状态，选品浮窗列表随之按同一依据重排）。
// ============================================================
import { ConfigProvider, Segmented } from 'antd';
import { useFilters } from '../../state/FiltersContext';
import type { ColumnsGroupBy } from '../../state/filtersTypes';
import { color } from '../../theme/tokens';
import { brandOfModel } from '../ProductCascader/tree';
import { filterBarTheme } from '../FilterBar';
import { useSlotUi } from './slotUi';

export type DisplayBasis = ColumnsGroupBy | 'compare';

export const DISPLAY_BASIS_OPTIONS: { label: string; value: DisplayBasis }[] = [
  { label: '产品组', value: 'compare' },
  { label: '品牌', value: 'brand' },
  { label: '系列', value: 'series' },
  { label: '档位', value: 'tier' },
];

export default function DisplayBasisSwitch({ testId = 'display-basis-switch' }: { testId?: string }) {
  const { state, actions } = useFilters();
  const { targetGroupId, setActiveId } = useSlotUi();
  const mains = state.mains;
  const value: DisplayBasis = state.viewMode === 'columns' ? state.columns.groupBy : 'compare';
  const selectView = (next: DisplayBasis): void => {
    if (next === value) return;
    if (next === 'compare') {
      actions.setViewMode('compare');
      setActiveId(targetGroupId ?? mains[0]?.id ?? null);
      return;
    }
    actions.setViewMode('columns');
    actions.setColumns({ groupBy: next });
    const source = mains.find((g) => g.id === targetGroupId) ?? mains[0];
    if (next === 'brand' && source?.main) setActiveId(`brand|${brandOfModel(source.main.modelId)}`);
  };
  return (
    <ConfigProvider theme={filterBarTheme}>
      <span data-testid={testId} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
        <span style={{ fontSize: 12, color: color.mute }}>显示</span>
        <Segmented size="small" aria-label="显示" value={value} onChange={(v) => selectView(v as DisplayBasis)} options={DISPLAY_BASIS_OPTIONS} />
      </span>
    </ConfigProvider>
  );
}
