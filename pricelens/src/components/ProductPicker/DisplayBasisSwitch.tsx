// ============================================================
// 「显示：产品组｜品牌｜合并」——同一份状态（viewMode + columns.groupBy + 会话态 mergeView）
// 两处渲染：选品浮窗顶行、主图工具行左上角（Eason 2026-12-01 深夜 57④：分图按钮同时放在
// 主图左上角和筛选器、两处实时同步）。
//  · 产品组 = 对标视图分图（每张产品组卡一张图）；
//  · 品牌   = 分列视图（特殊编辑状态，选品浮窗列表随之按品牌重排）；
//  · 合并   = 全部产品合成一张图（2026-12-02 Eason：合并展示在上面筛选器和下面主图
//             都要有、放进「显示」里；原选品浮窗顶行的独立「合并展示 / 恢复分图」按钮由
//             这一档取代）。
// 系列 / 档位两档 2026-12-02 Eason 要求在整个系统中删除。
// ============================================================
import { ConfigProvider, Segmented } from 'antd';
import { useFilters } from '../../state/FiltersContext';
import type { FiltersState } from '../../state/filtersTypes';
import { color } from '../../theme/tokens';
import { brandOfModel } from '../ProductCascader/tree';
import { filterBarTheme } from '../FilterBar';
import { useSlotUi } from './slotUi';
import { useChartContent } from '../../state/chartContent';

export type DisplayBasis = 'compare' | 'brand' | 'merge';

export const DISPLAY_BASIS_OPTIONS: { label: string; value: DisplayBasis }[] = [
  { label: '产品组', value: 'compare' },
  { label: '品牌', value: 'brand' },
  { label: '合并', value: 'merge' },
];

/** 当前显示档：合并（会话态）优先——合并开着时无论视图字段是什么，图都是一张合并图 */
export function displayBasisOf(state: Pick<FiltersState, 'viewMode' | 'columns'>, mergeView: boolean): DisplayBasis {
  if (mergeView) return 'merge';
  return state.viewMode === 'columns' ? 'brand' : 'compare';
}

export default function DisplayBasisSwitch({ testId = 'display-basis-switch', mainsCount }: { testId?: string; mainsCount?: number }) {
  const { state, actions } = useFilters();
  const { activeId, targetGroupId, setActiveId, mergeView, setMergeView } = useSlotUi();
  const { priceSubview, setPriceSubview } = useChartContent();
  const mains = state.mains;
  // 多平台对比不属于这三档：此时不高亮任何档（点任一档都会触发 onChange——已选中的档再点不发事件）
  const value: DisplayBasis | 'platforms' = priceSubview === 'platforms' ? 'platforms' : displayBasisOf(state, mergeView);
  const mergeDisabled = (mainsCount ?? mains.length) <= 1 && value !== 'merge';
  const options = DISPLAY_BASIS_OPTIONS.map((opt) =>
    opt.value === 'merge' && mergeDisabled
      ? {
          ...opt,
          disabled: true,
          title: '选择 2 组以上产品组可用',
          label: <span title="选择 2 组以上产品组可用">{opt.label}</span>,
        }
      : opt,
  );
  const selectView = (next: DisplayBasis): void => {
    // 在多平台对比里点任一档 = 退出多平台对比、落到所选的图（2026-12-04 审计 B-02）。此前只写
    // viewMode / mergeView、不碰子视图：「产品组」与当前值相同直接 return，主图区仍是多平台对比；
    // 经「品牌」切出去、再切回「产品组 / 合并」还会重新落回多平台对比
    if (next === value) return;
    if (next === 'merge' && mergeDisabled) return;
    if (priceSubview === 'platforms') setPriceSubview('products');
    if (next === 'merge') {
      // 合并 = 对标视图 + 合并开关：视图字段归到对标，选品浮窗列表回到产品组卡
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
    actions.setColumns({ groupBy: 'brand' });
    const source = mains.find((g) => g.id === targetGroupId) ?? mains[0];
    if (source?.main) setActiveId(`brand|${brandOfModel(source.main.modelId)}`);
  };
  return (
    <ConfigProvider theme={filterBarTheme}>
      <span data-testid={testId} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
        <span style={{ fontSize: 12, color: color.mute }}>显示</span>
        <Segmented size="small" aria-label="显示" value={value} onChange={(v) => selectView(v as DisplayBasis)} options={options} />
      </span>
    </ConfigProvider>
  );
}
