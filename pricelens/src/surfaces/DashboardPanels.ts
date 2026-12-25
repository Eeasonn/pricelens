// 服务器版与本机预览直接提供面板。Pages 构建通过 surfaceExclusionPlugin 使用 PagesPanels。
export { default as ColumnsView } from '../chart/PriceTrend/ColumnsView';
export { default as PlacementDetailTable } from '../chart/PriceTrend/PlacementDetailTable';
export { default as PlatformCompareView } from '../chart/PriceTrend/PlatformCompareView';
export { default as BriefingSidebar } from '../briefing/BriefingSidebar';
import * as capture from '../briefing/capture';

export const loadCapture = async () => capture;
export const prepareBriefing = () => {};
