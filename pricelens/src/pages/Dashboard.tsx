import { useEffect, useMemo, useState } from 'react';
import { useFilters } from '../state/FiltersContext';
import usePageViewState from '../state/usePageViewState';
import { useConfigVersion } from '../state/benchmark';
import ChartContentBar from '../components/ChartContentBar';
import PriceTrend from '../chart/PriceTrend';
import ColumnsView from '../chart/PriceTrend/ColumnsView';
import { columnsOf } from '../chart/PriceTrend/columnsModel';
import { buildProductTree } from '../components/ProductCascader/tree';
import TrendTables, { type DetailBucket, type TableGroup } from '../chart/PriceTrend/TrendTables';
import { color, radius, shadow, space } from '../theme/tokens';
import { useSlotUi } from '../components/ProductPicker/slotUi';
import { useChartContent } from '../state/chartContent';
import FloatingQuickMenu from '../components/FloatingQuickMenu';
import { effectiveColumnsLayout } from '../chart/PriceTrend/columnsModel';

/** 价格走势页主体。产品组与分列共享 state.mains；图位切换只改变展示投影。
 *  横向分图按真实宽度自适应 1–3 列，其余图表保留既有局部横向滚动。
 *  图下明细与主图共用可见时间窗口和产品系列。 */
export default function Dashboard() {
  const { state, actions } = useFilters();
  const configVersion = useConfigVersion();
  const { mergeView } = useSlotUi();
  const { priceSubview } = useChartContent();
  // 分列视图（显示 = 品牌）：合并开着时图是一张合并图，走 PriceTrend（旧会话可能存着 columns + 合并）
  const columnsMode = state.viewMode === 'columns' && !mergeView;
  const horizontalSlots = !mergeView && ((state.viewMode === 'compare' && state.mains.length >= 2) || columnsMode);
  // 分列视图的列组（columnsOf：选择 = mains 在册选择全集，按品牌分组；品牌序 = 产品树序）
  const brandOrder = useMemo(
    () => buildProductTree(state.industry, state.countryCode).map((b) => b.key),
    [state.industry, state.countryCode, configVersion],
  );
  const columnGroups = useMemo(
    () => (columnsMode ? columnsOf(state.mains, { countryCode: state.countryCode, brandOrder }) : []),
    [columnsMode, state.mains, state.countryCode, brandOrder],
  );
  // 图上可见窗口的同源快照（图下宽表据此取数，带模式来源标签防止切列瞬间错配）
  const [trendWindow, setTrendWindow] = useState<{
    mode: 'columns' | 'compare';
    groups: TableGroup[];
    buckets: DetailBucket[];
    highlightBucketIds?: string[];
  }>({ mode: 'compare', groups: [], buckets: [] });
  // 纠错模式（2026-12-03：由右侧液态融合悬浮球控制，跨产品组 / 品牌分列共享；摆位模式自动退出）
  const [fixMode, setFixMode] = useState(false);
  const [carryGapOn] = usePageViewState<boolean>('dashboard.carryGap', () => false);
  const placementActive = (state.viewMode === 'columns' && state.columns.layout === 'placement')
    || (columnsMode && effectiveColumnsLayout(state.columns) === 'placement');
  useEffect(() => {
    if (placementActive && fixMode) setFixMode(false);
  }, [placementActive, fixMode]);

  return (
    <>
      {/* 第二十八轮：1440 → 1280 单行；第一百八十二轮：整页 minWidth 撤除——
          筛选条/页头允许换行，图表卡内横向滚动（内层 minWidth 880 保图可用下限），
          窄视口不再把整页撑出横向裁切 */}
      <div data-lpl-trend>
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
          <ChartContentBar />
          {/* 图表全家桶（§6：标题+价格类型/汇总 + 图主体 + 刷选 + 下钻）；
              内层 minWidth 保住图表可读下限，窄视口卡内横向拖动
              （lpl-card-scroll = 189 轮：恒显横向滚动条，窄屏不误以为内容被裁） */}
          <div className="lpl-card-scroll lpl-card-body-pad" style={{ overflowX: 'auto' }}>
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
        {!(!columnsMode && priceSubview === 'platforms') &&
          trendWindow.mode === (columnsMode ? 'columns' : 'compare') &&
          trendWindow.groups.some((g) => g.series.length > 0) && (
          <section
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
              // 分列视图：图下是「分列价格明细」——按列组分组；价差区只在用户显式选了
              // 临时基准后出现，基准列头如实写「价差基准」（无默认主品）
              {...(columnsMode
                ? {
                    title: '分列价格明细', detailCaption: '核心信息明细', baseCaption: '价差基准',
                    // 2026-12-02 Eason：每个页签都能切自己的价差基准（写进 columns.baselineByGroup，图上价差列 / 量尺同步跟）
                    baselineEditable: true,
                    onBaselineChange: (gid: string, seriesKey: string | null) =>
                      // 明细组的 id = `columns-<列组 key>`（ColumnsView.tableGroups），逐列基准按列组 key 记
                      actions.setColumns({ baselineByGroup: { ...(state.columns.baselineByGroup ?? {}), [gid.replace(/^columns-/, '')]: seriesKey } }),
                  }
                : {})}
            />
          </section>
        )}
      </div>
      <FloatingQuickMenu
        fixMode={fixMode} // 传真实状态：纠错开着时任何视图都能退出，球的标签与实际一致（审计 D-07）
        fixAvailable={!placementActive}
        onToggleFixMode={() => setFixMode((v) => !v)}
      />
    </>
  );
}
