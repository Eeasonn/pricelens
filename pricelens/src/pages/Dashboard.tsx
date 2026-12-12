import { useEffect, useMemo, useRef, useState } from 'react';
import { App } from 'antd';
import { useFilters } from '../state/FiltersContext';
import usePageViewState from '../state/usePageViewState';
import { useConfigVersion } from '../state/benchmark';
import ChartContentBar from '../components/ChartContentBar';
import PriceTrend from '../chart/PriceTrend';
import ColumnsView from '../chart/PriceTrend/ColumnsView';
import { columnsOf, effectiveColumnsLayout } from '../chart/PriceTrend/columnsModel';
import { buildProductTree } from '../components/ProductCascader/tree';
import TrendTables, { type DetailBucket, type TableGroup } from '../chart/PriceTrend/TrendTables';
import { color, radius, shadow, space } from '../theme/tokens';
import { useSlotUi } from '../components/ProductPicker/slotUi';
import { useChartContent } from '../state/chartContent';
import FloatingQuickMenu from '../components/FloatingQuickMenu';
import BriefingCollectButton from '../briefing/BriefingCollectButton';
import BriefingEditBanner from '../briefing/BriefingEditBanner';
import BriefingSidebar from '../briefing/BriefingSidebar';
import {
  buildFilterRecipe,
  captureElementToPng,
  deriveBriefingMeta,
  extractBriefingTableSnapshot,
} from '../briefing/capture';
import {
  addBriefingSlide,
  startEditingBriefingSlide,
  stopEditingBriefingSlide,
  updateBriefingSlide,
  useBriefingStore,
} from '../briefing/store';
import type { BriefingCaptureKind, BriefingFilterRecipe, BriefingSlide } from '../briefing/types';

/** 价格走势页主体。产品组与分列共享 state.mains；图位切换只改变展示投影。
 *  横向分图按真实宽度自适应 1–3 列，其余图表保留既有局部横向滚动。
 *  图下明细与主图共用可见时间窗口和产品系列；右侧可展开 S1 简报篮侧边栏编排并导出 W49 PPTX。 */
export default function Dashboard() {
  const { state, actions } = useFilters();
  const { message } = App.useApp();
  const configVersion = useConfigVersion();
  const { mergeView, setMergeView } = useSlotUi();
  const { priceSubview, setPriceSubview } = useChartContent();
  const briefing = useBriefingStore();
  const chartCaptureRef = useRef<HTMLDivElement | null>(null);
  const [capturing, setCapturing] = useState(false);

  // 分列视图（显示 = 品牌）：合并开着时图是一张合并图，走 PriceTrend（旧会话可能存着 columns + 合并）
  const columnsMode = state.viewMode === 'columns' && !mergeView;
  const horizontalSlots = !mergeView && ((state.viewMode === 'compare' && state.mains.length >= 2) || columnsMode);
  // 分列视图的列组（columnsOf：选择 = mains 在册选择全集，按品牌分组；品牌序 = 产品树序）
  const brandOrder = useMemo(
    () => buildProductTree(state.industry, state.countryCode, state.platform).map((b) => b.key),
    [state.industry, state.countryCode, state.platform, configVersion],
  );
  const columnGroups = useMemo(
    () => (columnsMode ? columnsOf(state.mains, { countryCode: state.countryCode, brandOrder }) : []),
    [columnsMode, state.mains, state.countryCode, brandOrder],
  );
  // 图上可见窗口的同源快照（图下宽表与简报表格导出据此取数，带模式来源标签防止切列瞬间错配）
  const [trendWindow, setTrendWindow] = useState<{
    mode: 'columns' | 'compare';
    groups: TableGroup[];
    buckets: DetailBucket[];
    highlightBucketIds?: string[];
  }>({ mode: 'compare', groups: [], buckets: [] });
  // 纠错模式（2026-12-03：由右侧液态融合悬浮球控制，跨产品组 / 品牌分列共享；摆位模式自动退出）
  const [fixMode, setFixMode] = useState(false);
  const [carryGapOn] = usePageViewState<boolean>('dashboard.carryGap', () => true);
  const placementActive = (state.viewMode === 'columns' && state.columns.layout === 'placement')
    || (columnsMode && effectiveColumnsLayout(state.columns) === 'placement');
  useEffect(() => {
    if (placementActive && fixMode) setFixMode(false);
  }, [placementActive, fixMode]);

  const hasDetailTable = !(!columnsMode && priceSubview === 'platforms')
    && trendWindow.mode === (columnsMode ? 'columns' : 'compare')
    && trendWindow.groups.some((g) => g.series.length > 0);

  const editingIndex = briefing.editingSlideId
    ? briefing.slides.findIndex((s) => s.id === briefing.editingSlideId)
    : -1;
  const editingSlide = editingIndex >= 0 ? briefing.slides[editingIndex] : null;

  const applyRecipe = (recipe: BriefingFilterRecipe): void => {
    actions.set({
      countryCode: recipe.countryCode,
      industry: recipe.industry,
      mains: recipe.mains,
      pickerMode: recipe.pickerMode,
      viewMode: recipe.viewMode,
      columns: recipe.columns,
      platform: recipe.platform,
      granularity: recipe.granularity,
      adaptive: recipe.adaptive,
      rangeStart: recipe.rangeStart,
      rangeEnd: recipe.rangeEnd,
      currency: recipe.currency,
      priceTypes: recipe.priceTypes,
      agg: recipe.agg,
    });
    setMergeView(recipe.mergeView);
    setPriceSubview(recipe.priceSubview);
  };

  const captureCurrentSlideData = async (kind: BriefingCaptureKind) => {
    const meta = deriveBriefingMeta({
      state,
      mergeView,
      priceSubview,
      buckets: trendWindow.buckets,
      captureKind: kind,
    });
    const recipe = buildFilterRecipe(state, mergeView, priceSubview);
    const table = (kind === 'table' || kind === 'chart_table') && hasDetailTable
      ? extractBriefingTableSnapshot({
          groups: trendWindow.groups,
          buckets: trendWindow.buckets,
          currency: state.currency,
          granularity: state.granularity,
          priceTypes: state.priceTypes,
          carrySingleGap: state.granularity === 'week' && state.priceTypes.discounted && carryGapOn,
        })
      : undefined;
    const png = kind === 'table'
      ? undefined
      : await captureElementToPng(chartCaptureRef.current, meta.title);
    return {
      ...meta,
      captureKind: kind,
      imageDataUrl: png?.dataUrl,
      imageWidth: png?.width,
      imageHeight: png?.height,
      table,
      recipe,
    };
  };

  const handleCollect = async (kind: BriefingCaptureKind): Promise<void> => {
    if (capturing) return;
    setCapturing(true);
    try {
      const payload = await captureCurrentSlideData(kind);
      if (kind === 'table' && !payload.table) {
        message.warning('当前视图暂无可收藏的价格明细表');
        return;
      }
      addBriefingSlide(payload);
      message.success(`已收藏「${payload.title}」到简报篮`);
    } finally {
      setCapturing(false);
    }
  };

  const handleReEditSlide = (slide: BriefingSlide): void => {
    const curRecipe = buildFilterRecipe(state, mergeView, priceSubview);
    startEditingBriefingSlide(slide.id, curRecipe);
    applyRecipe(slide.recipe);
    message.info(`已载入简报页「${slide.title}」，调整后点击上方蓝条保存更新`);
  };

  const handleSaveEditOverwrite = async (): Promise<void> => {
    if (!editingSlide || capturing) return;
    setCapturing(true);
    try {
      const payload = await captureCurrentSlideData(editingSlide.captureKind);
      // 保留用户手工改过的标题（除非跨国或跨产业重新换了主题）
      const keepTitle =
        editingSlide.countryCode === payload.countryCode
        && editingSlide.industryLabel === payload.industryLabel
        ? editingSlide.title
        : payload.title;
      updateBriefingSlide(editingSlide.id, { ...payload, title: keepTitle });
      stopEditingBriefingSlide();
      message.success(`已更新简报第 ${editingIndex + 1} 页「${keepTitle}」`);
    } finally {
      setCapturing(false);
    }
  };

  const handleSaveEditAsNew = async (): Promise<void> => {
    if (!editingSlide || capturing) return;
    setCapturing(true);
    try {
      const payload = await captureCurrentSlideData(editingSlide.captureKind);
      addBriefingSlide(payload);
      stopEditingBriefingSlide();
      message.success(`已另存为新页「${payload.title}」`);
    } finally {
      setCapturing(false);
    }
  };

  const handleCancelEdit = (): void => {
    const prev = stopEditingBriefingSlide();
    if (prev) applyRecipe(prev);
  };

  return (
    <>
      {/* S1 贴靠式两栏布局：主分析画布弹性铺满，右侧简报篮可展开(312px)/折叠(36px)/空态零占位 */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14, minWidth: 0 }}>
        <div data-lpl-trend style={{ flex: '1 1 0', minWidth: 0 }}>
          {editingSlide && (
            <BriefingEditBanner
              slide={editingSlide}
              slideIndex={editingIndex + 1}
              busy={capturing}
              onSaveOverwrite={() => void handleSaveEditOverwrite()}
              onSaveAsNew={() => void handleSaveEditAsNew()}
              onCancel={handleCancelEdit}
            />
          )}
          <section
            style={{
              background: color.canvas,
              boxShadow: shadow.l1,
              borderRadius: radius.card,
              padding: 0,
              scrollMarginTop: 12,
              overflow: 'hidden',
            }}
          >
            <ChartContentBar
              extra={
                <BriefingCollectButton
                  busy={capturing}
                  hasTable={hasDetailTable}
                  slideCount={briefing.slides.length}
                  editingIndex={editingIndex >= 0 ? editingIndex + 1 : null}
                  onCollect={(kind) => void handleCollect(kind)}
                />
              }
            />
            {/* 图表全家桶（§6：标题+价格类型/汇总 + 图主体 + 刷选 + 下钻）；
                内层 minWidth 保住图表可读下限，窄视口卡内横向拖动
                （lpl-card-scroll = 189 轮：恒显横向滚动条，窄屏不误以为内容被裁） */}
            <div ref={chartCaptureRef} className="lpl-card-scroll lpl-card-body-pad" style={{ overflowX: 'auto' }}>
              <div className={horizontalSlots ? undefined : 'lpl-chart-inner'}>
                {columnsMode ? (
                  <ColumnsView
                    groups={columnGroups}
                    onSeriesWindow={(groups, buckets, highlightBucketIds) =>
                      setTrendWindow({ mode: 'columns', groups, buckets, highlightBucketIds })
                    }
                    fixMode={fixMode}
                    onExitFixMode={() => setFixMode(false)}
                  />
                ) : (
                  <PriceTrend
                    onSeriesWindow={(groups, buckets, highlightBucketIds) =>
                      setTrendWindow({ mode: 'compare', groups, buckets, highlightBucketIds })
                    }
                    fixMode={fixMode}
                    onExitFixMode={() => setFixMode(false)}
                  />
                )}
              </div>
            </div>
          </section>
          {/* 价差与明细（第118轮合并宽表；第一百二十三轮按主分析组分块）：
              与图上同一可见时间段同源取数 */}
          {hasDetailTable && (
            <section
              data-testid="detail-table-section"
              className="lpl-card-body-pad"
              style={{
                marginTop: space.md,
                background: color.canvas,
                boxShadow: shadow.l1,
                borderRadius: radius.card,
              }}
            >
              <TrendTables
                groups={trendWindow.groups}
                buckets={trendWindow.buckets}
                currency={state.currency}
                granularity={state.granularity}
                priceTypes={state.priceTypes}
                carrySingleGap={state.granularity === 'week' && state.priceTypes.discounted && carryGapOn}
                highlightBucketIds={trendWindow.highlightBucketIds}
                title="价格明细"
              />
            </section>
          )}
        </div>

        <BriefingSidebar onReEditSlide={handleReEditSlide} />
      </div>

      <FloatingQuickMenu
        fixMode={fixMode} // 传真实状态：纠错开着时任何视图都能退出，球的标签与实际一致（审计 D-07）
        fixAvailable={!placementActive}
        onToggleFixMode={() => setFixMode((v) => !v)}
      />
    </>
  );
}
