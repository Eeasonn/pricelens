// 同一份动态导入同时用于意图预取和真正切换。保留正在使用的看板，数据不在这里求值。
export const loadColumns = () => import('../chart/PriceTrend/ColumnsView');
export const loadPlacement = () => import('../chart/PriceTrend/PlacementDetailTable');

export function prepareColumns(view: string): void {
  if (import.meta.env.VITE_PAGES_RUNTIME !== '1' || (view !== 'brand' && view !== 'placement')) return;
  void loadColumns().catch(() => undefined);
  if (view === 'placement') void loadPlacement().catch(() => undefined);
}
