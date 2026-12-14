import { useEffect, useMemo, useRef, useState } from 'react';
import { App } from 'antd';
import { useFilters } from '../state/FiltersContext';
import usePageViewState, { VIEW_STATE_PREFIX, writePageViewState } from '../state/usePageViewState';
import { writeUrlPatch } from '../state/urlPatch';
import { readViewToggleFromUrl } from '../state/urlSync';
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
  setBriefingOpen,
  startEditingBriefingSlide,
  stopEditingBriefingSlide,
  updateBriefingSlide,
  useBriefingStore,
} from '../briefing/store';
import type { BriefingCaptureKind, BriefingFilterRecipe, BriefingSlide } from '../briefing/types';

function syncViewToggleUrlParams(target: Record<string, unknown>): void {
  const cf = typeof target['dashboard.carryGap'] === 'boolean' ? target['dashboard.carryGap'] : true;
  const ts = typeof target['dashboard.synced'] === 'boolean' ? target['dashboard.synced'] : true;
  const ys = typeof target['dashboard.yAlign'] === 'boolean' ? target['dashboard.yAlign'] : true;
  writeUrlPatch({
    cf: cf ? null : '0',
    ts: ts ? null : '0',
    ys: ys ? null : '0',
  });
}

function restoreSessionViewState(viewState: Record<string, unknown> | undefined): void {
  const target = viewState ?? {};
  const staleKeys: string[] = [];
  try {
    if (typeof sessionStorage !== 'undefined') {
      for (let i = 0; i < sessionStorage.length; i += 1) {
        const fullKey = sessionStorage.key(i);
        if (!fullKey || !fullKey.startsWith(VIEW_STATE_PREFIX)) continue;
        const shortKey = fullKey.slice(VIEW_STATE_PREFIX.length);
        if (
          !shortKey
          || shortKey.startsWith('admin.')
          || shortKey === 'dashboard.mergeView'
          || shortKey === 'dashboard.priceSubview'
        ) {
          continue;
        }
        if (!Object.prototype.hasOwnProperty.call(target, shortKey)) {
          staleKeys.push(shortKey);
        }
      }
      // 先原子化落盘全部移除与写入、并对齐 URL cf/ts/ys，随后再逐键广播通知——
      // 防止首个键广播时 FiltersContext.syncViewToggles 读到尚未移除的兄弟旧键并把 ts=0/ys=0 反写回 URL
      for (const k of staleKeys) {
        sessionStorage.removeItem(VIEW_STATE_PREFIX + k);
      }
      for (const [k, v] of Object.entries(target)) {
        if (k.startsWith('admin.') || v === undefined) continue;
        sessionStorage.setItem(VIEW_STATE_PREFIX + k, JSON.stringify(v));
      }
    }
  } catch {
    /* ignore sessionStorage enumeration errors */
  }
  syncViewToggleUrlParams(target);
  for (const k of staleKeys) {
    writePageViewState(k, undefined);
  }
  for (const [k, v] of Object.entries(target)) {
    if (k.startsWith('admin.')) continue;
    writePageViewState(k, v);
  }
}

/** 价格走势页主体。产品组与分列共享 state.mains；图位切换只改变展示投影。
 *  横向分图按真实宽度自适应 1–3 列，其余图表保留既有局部横向滚动。
 *  图下明细与主图共用可见时间窗口和产品系列；右侧 F2 水银柱（0px 挤压）支持「加入报告」与导出 W49 PPTX。 */
export default function Dashboard() {
  const { state, actions } = useFilters();
  const { message } = App.useApp();
  const configVersion = useConfigVersion();
  const { mergeView, setMergeView } = useSlotUi();
  const { priceSubview, setPriceSubview } = useChartContent();
  const briefing = useBriefingStore();
  const chartCaptureRef = useRef<HTMLDivElement | null>(null);
  const pendingViewRestoreRef = useRef<Record<string, unknown> | null>(null);
  const mountedRef = useRef(true);
  const [restoreSeq, setRestoreSeq] = useState(0);
  const [capturing, setCapturing] = useState(false);

  // 切往「数据管理」卸载看板时标记卸载并自动收起报告浮板，防止异步多屏采集中途越界更新或悬停门户跨页残留
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      setBriefingOpen(false);
    };
  }, []);

  // 分列视图（显示 = 品牌）：合并开着或多平台对比激活时走 PriceTrend，避免 ?view=columns&sub=platforms 死锁
  const columnsMode = state.viewMode === 'columns' && !mergeView && priceSubview !== 'platforms';
  const populatedMainsCount = state.mains.filter((c) => c.main || c.compares.length > 0).length;
  const horizontalSlots = !mergeView && priceSubview !== 'platforms' && ((state.viewMode === 'compare' && populatedMainsCount >= 2) || columnsMode);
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
  const [carryGapOn] = usePageViewState<boolean>('dashboard.carryGap', () => readViewToggleFromUrl('cf') ?? true);
  const placementActive = !mergeView && priceSubview !== 'platforms' && state.viewMode === 'columns' && effectiveColumnsLayout(state.columns) === 'placement';
  useEffect(() => {
    if ((placementActive || populatedMainsCount === 0) && fixMode) setFixMode(false);
  }, [placementActive, populatedMainsCount, fixMode]);

  // 子图表 useLayoutEffect（如 tailBounds / selSig 复位）执行完毕后，按显式序号二次回填配方中的窗口/面板视图态，确保 100% 无损还原且不在常规渲染空跑
  useEffect(() => {
    const pending = pendingViewRestoreRef.current;
    if (!pending) return;
    pendingViewRestoreRef.current = null;
    restoreSessionViewState(pending);
  }, [restoreSeq]);

  const activeWindowMode = columnsMode ? 'columns' : 'compare';
  const hasVisibleSeries = trendWindow.mode === activeWindowMode && trendWindow.groups.some((g) => g.series.length > 0);
  const hasDetailTable = hasVisibleSeries;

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
    restoreSessionViewState(recipe.viewState);
    setMergeView(recipe.mergeView);
    setPriceSubview(recipe.priceSubview);
    pendingViewRestoreRef.current = { ...(recipe.viewState ?? {}) };
    setRestoreSeq((n) => n + 1);
  };

  const captureCurrentSlideData = async (kind: BriefingCaptureKind) => {
    const modeBuckets = trendWindow.mode === activeWindowMode ? trendWindow.buckets : [];
    const modeGroups = trendWindow.mode === activeWindowMode ? trendWindow.groups : [];
    const meta = deriveBriefingMeta({
      state,
      mergeView,
      priceSubview,
      buckets: modeBuckets,
      groups: modeGroups,
      captureKind: kind,
    });
    const recipe = buildFilterRecipe(state, mergeView, priceSubview);
    const table = (kind === 'table' || kind === 'chart_table') && hasDetailTable
      ? extractBriefingTableSnapshot({
          groups: modeGroups,
          buckets: modeBuckets,
          currency: state.currency,
          countryCode: state.countryCode,
          granularity: state.granularity,
          priceTypes: state.priceTypes,
          carrySingleGap: state.granularity === 'week' && state.priceTypes.discounted && carryGapOn,
        })
      : undefined;
    const png = kind === 'table'
      ? undefined
      : await captureElementToPng(chartCaptureRef.current, meta.title);
    const finalPeriodLabel = kind === 'table' && table?.periodLabel ? table.periodLabel : meta.periodLabel;
    const finalFootnote =
      kind === 'table'
      && table?.periodLabel
      && meta.periodLabel
      && table.periodLabel !== meta.periodLabel
      && meta.footnote.includes(meta.periodLabel)
        ? meta.footnote.replace(meta.periodLabel, table.periodLabel)
        : meta.footnote;
    return {
      ...meta,
      periodLabel: finalPeriodLabel,
      footnote: finalFootnote,
      captureKind: kind,
      imageDataUrl: png?.dataUrl,
      imageWidth: png?.width,
      imageHeight: png?.height,
      table,
      recipe,
    };
  };

  const waitNextPaint = (): Promise<void> =>
    new Promise((resolve) => {
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        resolve();
        return;
      }
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
    });

  const computeCarouselOffsets = (scroller: HTMLElement): number[] => {
    const viewW = scroller.clientWidth;
    const maxScroll = Math.max(0, scroller.scrollWidth - viewW);
    if (viewW <= 0 || maxScroll <= 32) return [scroller.scrollLeft];

    const panelEls = Array.from(scroller.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el.getAttribute('data-export-hide') !== 'true',
    );
    const hasChildLayout = panelEls.length > 1 && panelEls.some((el) => el.offsetLeft > 0 || el.offsetWidth > 0);
    const offsets: number[] = [0];

    if (hasChildLayout) {
      let curLeft = 0;
      let guard = 0;
      while (curLeft < maxScroll - 2 && guard < panelEls.length + 2) {
        guard += 1;
        const nextPanel = panelEls.find(
          (el) => el.offsetLeft > curLeft + 2 && el.offsetLeft + el.offsetWidth > curLeft + viewW + 2,
        );
        const nextLeft = nextPanel ? Math.min(maxScroll, nextPanel.offsetLeft) : maxScroll;
        if (Math.abs(nextLeft - offsets[offsets.length - 1]) > 2) {
          offsets.push(nextLeft);
        }
        if (nextLeft <= curLeft + 1 || nextLeft >= maxScroll - 2) break;
        curLeft = nextLeft;
      }
      return offsets;
    }

    const cs = typeof window !== 'undefined' ? window.getComputedStyle(scroller) : null;
    const rawGap = cs ? parseFloat(cs.columnGap || cs.gap || '') : Number.NaN;
    const gap = Number.isFinite(rawGap) && rawGap >= 0 ? rawGap : Number(space.md);
    const stride = viewW + gap;
    for (let pos = stride; pos < maxScroll - 16; pos += stride) {
      const clamped = Math.min(maxScroll, pos);
      if (Math.abs(clamped - offsets[offsets.length - 1]) > 2) {
        offsets.push(clamped);
      }
    }
    if (Math.abs(maxScroll - offsets[offsets.length - 1]) > 2) {
      offsets.push(maxScroll);
    }
    return offsets;
  };

  type SlideCapturePayload = Awaited<ReturnType<typeof captureCurrentSlideData>>;

  const captureBriefingPages = async (
    kind: BriefingCaptureKind,
    opts?: { multiScreen?: boolean },
  ): Promise<{ aborted: boolean; payloads: SlideCapturePayload[] }> => {
    const scroller = kind !== 'table'
      ? chartCaptureRef.current?.querySelector<HTMLElement>('.price-trend-split-scroll') ?? null
      : null;
    const offsets = scroller && opts?.multiScreen !== false ? computeCarouselOffsets(scroller) : [];
    if (scroller && offsets.length > 1) {
      const origLeft = scroller.scrollLeft;
      const origSnap = scroller.style.scrollSnapType;
      const seenActualLefts: number[] = [];
      const payloads: SlideCapturePayload[] = [];
      scroller.style.scrollSnapType = 'none';
      try {
        for (let i = 0; i < offsets.length; i += 1) {
          if (!mountedRef.current) return { aborted: true, payloads: [] };
          message.loading({
            content: `正在采集分屏 ${i + 1} / ${offsets.length}…`,
            key: 'briefing-capture',
            duration: 0,
          });
          scroller.scrollLeft = offsets[i];
          const actualLeft = scroller.scrollLeft;
          if (i > 0 && seenActualLefts.some((prev) => Math.abs(prev - actualLeft) <= 1)) {
            continue;
          }
          seenActualLefts.push(actualLeft);
          scroller.dispatchEvent(new Event('scroll'));
          await waitNextPaint();
          if (!mountedRef.current) return { aborted: true, payloads: [] };
          const pageKind: BriefingCaptureKind = i === offsets.length - 1 ? kind : 'chart';
          const payload = await captureCurrentSlideData(pageKind);
          if (!mountedRef.current) return { aborted: true, payloads: [] };
          payloads.push(payload);
        }
      } finally {
        scroller.style.scrollSnapType = origSnap;
        scroller.scrollLeft = origLeft;
        scroller.dispatchEvent(new Event('scroll'));
        message.destroy('briefing-capture');
      }
      return { aborted: !mountedRef.current, payloads };
    }

    const origSnap = scroller ? scroller.style.scrollSnapType : '';
    if (scroller) scroller.style.scrollSnapType = 'none';
    try {
      const payload = await captureCurrentSlideData(kind);
      if (!mountedRef.current) return { aborted: true, payloads: [] };
      return { aborted: false, payloads: [payload] };
    } finally {
      if (scroller) scroller.style.scrollSnapType = origSnap;
    }
  };

  const handleCollect = async (kind: BriefingCaptureKind): Promise<void> => {
    if (capturing) return;
    if (populatedMainsCount === 0 || (!hasVisibleSeries && priceSubview !== 'platforms')) {
      message.warning('请先选择产品后再加入报告');
      return;
    }
    if (editingSlide) {
      await handleSaveEditOverwrite(kind);
      return;
    }
    setCapturing(true);
    try {
      const { aborted, payloads } = await captureBriefingPages(kind, { multiScreen: true });
      if (aborted || payloads.length === 0) return;
      if (payloads.length > 1) {
        const baseTitle = payloads[0].title;
        for (let i = 0; i < payloads.length; i += 1) {
          addBriefingSlide({
            ...payloads[i],
            title: `${payloads[i].title}（${i + 1}/${payloads.length}）`,
          });
        }
        message.success(`已按分屏完整加入报告（共 ${payloads.length} 页）：「${baseTitle}」`);
        return;
      }
      const payload = payloads[0];
      if (kind === 'table' && !payload.table) {
        message.warning('当前视图暂无可加入报告的价格明细表');
        return;
      }
      addBriefingSlide(payload);
      message.success(`已加入报告：「${payload.title}」`);
    } finally {
      if (mountedRef.current) setCapturing(false);
    }
  };

  const handleReEditSlide = (slide: BriefingSlide): void => {
    const curRecipe = buildFilterRecipe(state, mergeView, priceSubview);
    startEditingBriefingSlide(slide.id, curRecipe);
    applyRecipe(slide.recipe);
    message.info(`已载入报告页「${slide.title}」，调整后点击上方蓝条或右侧蓝色「✓」保存更新`);
  };

  const handleSaveEditOverwrite = async (overrideKind?: BriefingCaptureKind): Promise<void> => {
    if (!editingSlide || capturing) return;
    const targetKind = overrideKind ?? editingSlide.captureKind;
    setCapturing(true);
    try {
      const { aborted, payloads } = await captureBriefingPages(targetKind, { multiScreen: false });
      if (aborted || payloads.length === 0) return;
      const payload = payloads[0];
      if (targetKind === 'table' && !payload.table) {
        message.warning('当前视图暂无可导出的价格明细表');
        return;
      }
      // 仅当用户手工定制过标题且仍在同一国家与产业时保留定制标题，否则刷新为最新自动标题
      const keepCustomTitle =
        editingSlide.customTitle === true
        && editingSlide.countryCode === payload.countryCode
        && editingSlide.industryLabel === payload.industryLabel;
      const keepTitle = keepCustomTitle ? editingSlide.title : payload.title;
      updateBriefingSlide(editingSlide.id, {
        ...payload,
        title: keepTitle,
        customTitle: keepCustomTitle,
      });
      stopEditingBriefingSlide();
      message.success(`已更新报告第 ${editingIndex + 1} 页「${keepTitle}」`);
    } finally {
      if (mountedRef.current) setCapturing(false);
    }
  };

  const handleSaveEditAsNew = async (overrideKind?: BriefingCaptureKind): Promise<void> => {
    if (!editingSlide || capturing) return;
    const targetKind = overrideKind ?? editingSlide.captureKind;
    setCapturing(true);
    try {
      const { aborted, payloads } = await captureBriefingPages(targetKind, { multiScreen: true });
      if (aborted || payloads.length === 0) return;
      if (payloads.length > 1) {
        const baseTitle = payloads[0].title;
        for (let i = 0; i < payloads.length; i += 1) {
          addBriefingSlide({
            ...payloads[i],
            title: `${payloads[i].title}（${i + 1}/${payloads.length}）`,
          });
        }
        stopEditingBriefingSlide();
        message.success(`已按分屏另存为报告新页（共 ${payloads.length} 页）：「${baseTitle}」`);
        return;
      }
      const payload = payloads[0];
      if (targetKind === 'table' && !payload.table) {
        message.warning('当前视图暂无可导出的价格明细表');
        return;
      }
      addBriefingSlide(payload);
      stopEditingBriefingSlide();
      message.success(`已另存为报告新页「${payload.title}」`);
    } finally {
      if (mountedRef.current) setCapturing(false);
    }
  };

  const handleCancelEdit = (): void => {
    const prev = stopEditingBriefingSlide();
    if (prev) applyRecipe(prev);
  };

  return (
    <>
      <div data-lpl-trend>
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
          <ChartContentBar />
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
            与图上同一可见时间段同源取数；多平台对比自带内嵌平台明细表故此处不重复渲染 */}
        {hasDetailTable && priceSubview !== 'platforms' && (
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
              fixMode={fixMode}
              // 分列视图（品牌组 / 价格摆位）：分页签模式下每列页签可独立切价差基准（合并视图自动隐藏价差与基准选择）
              {...(columnsMode
                ? {
                    title: '分列价格明细',
                    detailCaption: '核心信息明细',
                    baseCaption: '价差基准',
                    baselineEditable: true,
                    onBaselineChange: (gid: string, seriesKey: string | null) =>
                      actions.setColumns({
                        baselineByGroup: {
                          ...(state.columns.baselineByGroup ?? {}),
                          [gid.replace(/^columns-/, '')]: seriesKey,
                        },
                      }),
                  }
                : {})}
            />
          </section>
        )}
      </div>

      <BriefingSidebar onReEditSlide={handleReEditSlide} onCancelReEdit={handleCancelEdit} />

      <FloatingQuickMenu
        fixMode={fixMode} // 传真实状态：纠错开着时任何视图都能退出，球的标签与实际一致（审计 D-07）
        fixAvailable={!placementActive}
        onToggleFixMode={() => {
          if (!fixMode && populatedMainsCount === 0) {
            message.info('请先选择产品后再开启纠错模式');
            return;
          }
          setFixMode((v) => !v);
        }}
        onAddReport={(kind) => void handleCollect(kind)}
        onUpdateEditingSlide={(kind) => void handleSaveEditOverwrite(kind)}
        onSaveEditingAsNew={(kind) =>
          void handleSaveEditAsNew(
            kind ?? (!hasDetailTable && editingSlide?.captureKind === 'table' ? 'chart' : undefined),
          )
        }
        reportBusy={capturing}
        hasDetailTable={hasDetailTable}
        editingSlideIndex={editingIndex >= 0 ? editingIndex + 1 : null}
      />
    </>
  );
}
