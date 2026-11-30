import { useMemo, useState } from 'react';
import { useFilters } from '../state/FiltersContext';
import ChartContentBar from '../components/ChartContentBar';
import PriceTrend from '../chart/PriceTrend';
import ColumnsView from '../chart/PriceTrend/ColumnsView';
import { columnsOf } from '../chart/PriceTrend/columnsModel';
import { buildProductTree } from '../components/ProductCascader/tree';
import TrendTables, { type DetailBucket, type TableGroup } from '../chart/PriceTrend/TrendTables';
import { color, radius, shadow, space } from '../theme/tokens';
import { useSlotUi } from '../components/ProductPicker/slotUi';

/** 价格走势页主体。产品组与分列共享 state.mains；图位切换只改变展示投影。
 *  横向分图按真实宽度自适应 1–3 列，其余图表保留既有局部横向滚动。
 *  图下明细与主图共用可见时间窗口和产品系列。 */
export default function Dashboard() {
  const { state } = useFilters();
  const { mergeView } = useSlotUi();
  const columnsMode = state.viewMode === 'columns' && !mergeView;
  const horizontalSlots = !mergeView && ((state.viewMode === 'compare' && state.mains.length >= 2) || (columnsMode && state.columns.groupBy === 'brand'));
  // 分列视图的列组（columnsOf：选择 = mains 在册选择全集，分组 = 品牌/系列/档位；
  // 品牌序 = 产品树序）
  const brandOrder = useMemo(
    () => buildProductTree(state.industry, state.countryCode, state.financingType, state.financingTerms).map((b) => b.key),
    [state.industry, state.countryCode, state.financingType, state.financingTerms],
  );
  const columnGroups = useMemo(
    () => (columnsMode ? columnsOf(state.mains, state.columns.groupBy, { industry: state.industry, countryCode: state.countryCode, brandOrder }) : []),
    [columnsMode, state.mains, state.columns.groupBy, state.industry, state.countryCode, brandOrder],
  );
  // 图上可见窗口的同源快照 + 独立于展示粒度的近 4 周价格变化
  const [trendWindow, setTrendWindow] = useState<{
    groups: TableGroup[];
    buckets: DetailBucket[];
    fourWeekChanges: ReadonlyMap<string, number | null>;
  }>({ groups: [], buckets: [], fourWeekChanges: new Map() });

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
          <div className="lpl-card-scroll" style={{ padding: space.lg, overflowX: 'auto' }}>
            <div style={{ minWidth: horizontalSlots ? 0 : 880 }}>
              {columnsMode ? (
                <ColumnsView
                  groups={columnGroups}
                  groupBy={state.columns.groupBy}
                  onSeriesWindow={(groups, buckets, fourWeekChanges) => setTrendWindow({ groups, buckets, fourWeekChanges })}
                />
              ) : (
                <PriceTrend
                  onSeriesWindow={(groups, buckets, fourWeekChanges) => setTrendWindow({ groups, buckets, fourWeekChanges })}
                />
              )}
            </div>
          </div>
        </section>
        {/* 价差与明细（第118轮合并宽表；第一百二十三轮按主分析组分块）：
            与图上同一可见时间段同源取数 */}
        {trendWindow.groups.some((g) => g.series.length > 0) && (
          <section
            style={{
              marginTop: space.md,
              background: color.canvas,
              boxShadow: shadow.l1,
              borderRadius: radius.card,
              padding: space.lg,
            }}
          >
            <TrendTables
              groups={trendWindow.groups}
              buckets={trendWindow.buckets}
              fourWeekChanges={trendWindow.fourWeekChanges}
              currency={state.currency}
              granularity={state.granularity}
              // 分列视图：图下是「分列价格明细」——按列组分组；价差区只在用户显式选了
              // 临时基准后出现，基准列头如实写「价差基准」（无默认主品）
              {...(columnsMode ? { title: '分列价格明细', detailCaption: '分列价格明细', baseCaption: '价差基准' } : {})}
            />
          </section>
        )}
      </div>
    </>
  );
}
