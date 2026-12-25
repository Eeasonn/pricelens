import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App } from 'antd';
import { canUseAdminViews } from '../access/role';
import { isNormalGuestSession, useAuthSession } from '../auth/session';
import { useFilters } from '../state/FiltersContext';
import { withPagesMarket } from '../data/pagesNavigation';
import usePageViewState, { VIEW_STATE_PREFIX, writePageViewState } from '../state/usePageViewState';
import { writeUrlPatch } from '../state/urlPatch';
import { readViewToggleFromUrl } from '../state/urlSync';
import { useConfigVersion } from '../state/benchmark';
import ChartContentBar from '../components/ChartContentBar';
import PriceTrend from '../chart/PriceTrend';
import { HistoryContext, useHistoryStatus } from '../chart/PriceTrend/HistoryStatus';
import { BriefingSidebar, ColumnsView, PlacementDetailTable, loadCapture } from '../surfaces/DashboardPanels';
import { columnsOf, effectiveColumnsLayout } from '../chart/PriceTrend/columnsModel';
import { buildProductTree } from '../components/ProductCascader/tree';
import { groupDisplayName } from '../components/ProductPicker/groupSplit';
import ChartHeightResizeBar from '../chart/PriceTrend/ChartHeightResizeBar';
import { seriesKeyMatches } from '../chart/PriceTrend/tableModel';
import TrendTables, { type DetailBucket, type TableGroup } from '../chart/PriceTrend/TrendTables';
import { color, radius, shadow, space } from '../theme/tokens';
import { useSlotUi } from '../components/ProductPicker/slotUi';
import { useChartContent } from '../state/chartContent';
import FloatingQuickMenu from '../components/FloatingQuickMenu';
import BriefingEditBanner from '../briefing/BriefingEditBanner';
import { buildFilterRecipe } from '../briefing/recipe';
import {
  addBriefingSlide,
  getBriefingSnapshot,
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
  const session = useAuthSession();
  const adminViews = canUseAdminViews(session);
  const tabsOnly = isNormalGuestSession(session);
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

  // 仅在完整看板退回访客时退出高级面板。初次进入的历史链接和简报仍可恢复。
  const hadAdminViews = useRef(adminViews);
  useLayoutEffect(() => {
    const leftAdminViews = hadAdminViews.current && !adminViews;
    hadAdminViews.current = adminViews;
    if (import.meta.env.VITE_PAGES_RUNTIME !== '1' || !leftAdminViews || priceSubview !== 'platforms') return;
    writeUrlPatch({ sub: null, pcp: null, pcs: null, pch: null });
    setPriceSubview('products');
  }, [adminViews, priceSubview, setPriceSubview]);

  // 切往「数据管理」卸载看板时标记卸载并自动收起报告浮板，防止异步多屏采集中途越界更新或悬停门户跨页残留
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      setBriefingOpen(false);
    };
  }, []);

  // 品牌组与价格摆位共用分列视图。多平台对比激活时仍由 PriceTrend 承载。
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
  // 2026-12-14 规划 D（D5 显性底缘拖拉条）：与 PriceTrend / ColumnsView 共用 dashboard.sliderScale
  const [sliderScale, setSliderScale] = usePageViewState<number>(
    'dashboard.sliderScale',
    () => 1,
    (v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0.5 && v <= 3,
  );
  // 2026-12-14 产品组页签级价差基准覆盖（会话态，不改动 state.mains）
  const [compareBaselineByGroup, setCompareBaselineByGroup] = usePageViewState<Record<string, string | null>>(
    'dashboard.compareBaselineByGroup',
    () => ({}),
    (v): v is Record<string, string | null> =>
      typeof v === 'object'
      && v !== null
      && !Array.isArray(v)
      && Object.values(v).every((x) => x === null || typeof x === 'string'),
  );
  const placementActive = !mergeView && priceSubview !== 'platforms' && state.viewMode === 'columns' && effectiveColumnsLayout(state.columns) === 'placement';
  useEffect(() => {
    if ((placementActive || populatedMainsCount === 0) && fixMode) setFixMode(false);
  }, [placementActive, populatedMainsCount, fixMode]);

  // 产品组明细组转换：补全组展示名并应用会话内逐组价差基准覆盖（命中基准置顶，null = 无基准）
  const compareDetailGroups = useMemo<TableGroup[]>(() => {
    if (columnsMode || mergeView) return trendWindow.groups;
    const cardById = new Map(state.mains.map((c) => [c.id, c]));
    return trendWindow.groups.map((g) => {
      const card = cardById.get(g.id);
      const resolvedLabel = g.label?.trim() || (card ? groupDisplayName(card) : undefined);
      const baseGroup: TableGroup =
        resolvedLabel && resolvedLabel !== g.label ? { ...g, label: resolvedLabel } : g;
      if (!Object.prototype.hasOwnProperty.call(compareBaselineByGroup, g.id)) {
        return baseGroup;
      }
      const override = compareBaselineByGroup[g.id];
      if (override === null) {
        return { ...baseGroup, mainKey: null };
      }
      const matchedIdx = baseGroup.series.findIndex((s) => seriesKeyMatches(s.key, override));
      if (matchedIdx < 0) {
        return baseGroup;
      }
      const chosen = baseGroup.series[matchedIdx];
      const sortedSeries =
        matchedIdx === 0
          ? baseGroup.series
          : [chosen, ...baseGroup.series.filter((_, idx) => idx !== matchedIdx)];
      return { ...baseGroup, mainKey: chosen.key, series: sortedSeries };
    });
  }, [columnsMode, mergeView, trendWindow.groups, state.mains, compareBaselineByGroup]);

  // 子图表 useLayoutEffect（如 tailBounds / selSig 复位）执行完毕后，按显式序号二次回填配方中的窗口/面板视图态，确保 100% 无损还原且不在常规渲染空跑
  useEffect(() => {
    const pending = pendingViewRestoreRef.current;
    if (!pending) return;
    pendingViewRestoreRef.current = null;
    restoreSessionViewState(pending);
  }, [restoreSeq]);

  const activeWindowMode = columnsMode ? 'columns' : 'compare';
  const hasVisibleSeries = trendWindow.mode === activeWindowMode && trendWindow.groups.some((g) => g.series.length > 0);
  const pendingHistory = useHistoryStatus(state, trendWindow, placementActive);
  const hasDetailTable = hasVisibleSeries && !pendingHistory;

  const editingIndex = briefing.editingSlideId
    ? briefing.slides.findIndex((s) => s.id === briefing.editingSlideId)
    : -1;
  const editingSlide = editingIndex >= 0 ? briefing.slides[editingIndex] : null;

  const applyRecipe = (recipe: BriefingFilterRecipe) => withPagesMarket(recipe.countryCode, () => {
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
    const nextViewState = { ...(recipe.viewState ?? {}) };
    if (!adminViews) delete nextViewState['dashboard.mergeView'];
    if (tabsOnly) delete nextViewState['dashboard.detailLayout'];
    restoreSessionViewState(nextViewState);
    setMergeView(adminViews && recipe.mergeView);
    setPriceSubview(recipe.priceSubview);
    pendingViewRestoreRef.current = nextViewState;
    setRestoreSeq((n) => n + 1);
  });

  // 供分屏轮播采集与「一键刷新全部报告截图」异步循环读取每一步切配方/滚动后的最新状态，避免闭包陈旧
  const latestCaptureCtxRef = useRef({
    state,
    pendingHistory,
    mergeView,
    priceSubview,
    trendWindow,
    activeWindowMode,
    hasDetailTable,
    carryGapOn,
    placementActive,
  });
  latestCaptureCtxRef.current = {
    state,
    pendingHistory,
    mergeView,
    priceSubview,
    trendWindow,
    activeWindowMode,
    hasDetailTable,
    carryGapOn,
    placementActive,
  };

  const captureCurrentSlideData = async (kind: BriefingCaptureKind, tools: Awaited<ReturnType<typeof loadCapture>>) => {
    const { captureElementToPng, deriveBriefingMeta, extractBriefingTableSnapshot } = tools;
    const ctx = latestCaptureCtxRef.current;
    if (ctx.pendingHistory) throw new Error('请等待历史价格加载完成');
    const modeBuckets = ctx.trendWindow.mode === ctx.activeWindowMode ? ctx.trendWindow.buckets : [];
    const modeGroups = ctx.trendWindow.mode === ctx.activeWindowMode ? ctx.trendWindow.groups : [];
    const modeHighlightIds = ctx.trendWindow.mode === ctx.activeWindowMode ? ctx.trendWindow.highlightBucketIds : undefined;
    const meta = deriveBriefingMeta({
      state: ctx.state,
      mergeView: ctx.mergeView,
      priceSubview: ctx.priceSubview,
      buckets: modeBuckets,
      groups: modeGroups,
      captureKind: kind,
    });
    const recipe = buildFilterRecipe(ctx.state, ctx.mergeView, ctx.priceSubview);
    const table = (kind === 'table' || kind === 'chart_table') && ctx.hasDetailTable
      ? extractBriefingTableSnapshot({
          groups: modeGroups,
          buckets: modeBuckets,
          currency: ctx.state.currency,
          countryCode: ctx.state.countryCode,
          granularity: ctx.state.granularity,
          priceTypes: ctx.state.priceTypes,
          carrySingleGap: ctx.state.granularity === 'week' && ctx.state.priceTypes.discounted && ctx.carryGapOn,
          placementSnapshot: ctx.placementActive,
          highlightBucketIds: modeHighlightIds,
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
    // Load once before moving the carousel or changing its snap behavior.
    const tools = await loadCapture().catch(() => null);
    if (!tools || !mountedRef.current) {
      if (mountedRef.current) message.error('报告工具暂时无法载入，请重试');
      return { aborted: true, payloads: [] };
    }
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
          const payload = await captureCurrentSlideData(pageKind, tools);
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
      const payload = await captureCurrentSlideData(kind, tools);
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

  const handleReEditSlide = async (slide: BriefingSlide): Promise<void> => {
    if (capturing) return;
    const curRecipe = buildFilterRecipe(state, mergeView, priceSubview);
    const switched = applyRecipe(slide.recipe);
    if ((switched && !(await switched)) || !mountedRef.current) return;
    startEditingBriefingSlide(slide.id, curRecipe);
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
    if (capturing) return;
    const prev = stopEditingBriefingSlide();
    if (prev) void applyRecipe(prev);
  };

  const handleRefreshAllBriefingSlides = async (): Promise<void> => {
    if (capturing) return;
    const snap = getBriefingSnapshot();
    const targets = snap.slides.filter((s) => s.recipe != null);
    if (targets.length === 0) return;
    const savedBefore = buildFilterRecipe(state, mergeView, priceSubview);
    const wasOpen = snap.open;
    setCapturing(true);
    setBriefingOpen(false);
    try {
      const { captureElementToPng, extractBriefingTableSnapshot } = await loadCapture();
      for (let i = 0; i < targets.length; i += 1) {
        if (!mountedRef.current) return;
        const slide = targets[i];
        message.loading({
          content: `正在刷新报告截图 ${i + 1} / ${targets.length}…`,
          key: 'briefing-refresh-all',
          duration: 0,
        });
        if (await applyRecipe(slide.recipe) === false) throw new Error('报告国家数据未就绪');
        await new Promise((r) => window.setTimeout(r, 420));
        await waitNextPaint();
        if (document.fonts?.ready) {
          try {
            await document.fonts.ready;
          } catch {
            /* ignore */
          }
        }
        await waitNextPaint();
        if (!mountedRef.current) return;

        // 若该页是分屏采集的子屏（标题含（k/n）），同步滚至对应分屏位置
        const screenMatch = /（(\d+)\/(\d+)）\s*$/.exec(slide.title);
        const screenIdx = screenMatch ? Math.max(0, Number(screenMatch[1]) - 1) : 0;
        const scroller = slide.captureKind !== 'table'
          ? chartCaptureRef.current?.querySelector<HTMLElement>('.price-trend-split-scroll') ?? null
          : null;
        if (scroller && screenIdx > 0) {
          const offsets = computeCarouselOffsets(scroller);
          const targetOffset = offsets[Math.min(screenIdx, offsets.length - 1)] ?? 0;
          scroller.scrollLeft = targetOffset;
          await waitNextPaint();
        }

        const ctx = latestCaptureCtxRef.current;
        if (ctx.pendingHistory) throw new Error('请等待历史价格加载完成');
        if (ctx.state.countryCode !== slide.recipe.countryCode) throw new Error('报告国家已切换');
        const modeBuckets = ctx.trendWindow.mode === ctx.activeWindowMode ? ctx.trendWindow.buckets : [];
        const modeGroups = ctx.trendWindow.mode === ctx.activeWindowMode ? ctx.trendWindow.groups : [];
        const modeHighlightIds = ctx.trendWindow.mode === ctx.activeWindowMode ? ctx.trendWindow.highlightBucketIds : undefined;
        const table = (slide.captureKind === 'table' || slide.captureKind === 'chart_table') && ctx.hasDetailTable
          ? extractBriefingTableSnapshot({
              groups: modeGroups,
              buckets: modeBuckets,
              currency: ctx.state.currency,
              countryCode: ctx.state.countryCode,
              granularity: ctx.state.granularity,
              priceTypes: ctx.state.priceTypes,
              carrySingleGap: ctx.state.granularity === 'week' && ctx.state.priceTypes.discounted && ctx.carryGapOn,
              placementSnapshot: ctx.placementActive,
              highlightBucketIds: modeHighlightIds,
            })
          : undefined;
        const png = slide.captureKind === 'table'
          ? undefined
          : await captureElementToPng(chartCaptureRef.current, slide.title);
        if (!mountedRef.current) return;
        if (latestCaptureCtxRef.current.state.countryCode !== slide.recipe.countryCode) throw new Error('截图时国家已切换');
        updateBriefingSlide(slide.id, {
          ...(png ? { imageDataUrl: png.dataUrl, imageWidth: png.width, imageHeight: png.height } : {}),
          ...(table ? { table } : {}),
        });
      }
      if (mountedRef.current) {
        await applyRecipe(savedBefore);
        await new Promise((r) => window.setTimeout(r, 120));
        if (!mountedRef.current) return;
        message.destroy('briefing-refresh-all');
        message.success(`已重新采集全部 ${targets.length} 页高清截图`);
        if (wasOpen) setBriefingOpen(true);
      }
    } catch {
      message.destroy('briefing-refresh-all');
      if (mountedRef.current) await applyRecipe(savedBefore);
      message.error('刷新截图时发生异常，请重试');
      if (mountedRef.current && wasOpen) setBriefingOpen(true);
    } finally {
      if (!mountedRef.current) message.destroy('briefing-refresh-all');
      if (mountedRef.current) setCapturing(false);
    }
  };

  return (
    <HistoryContext.Provider value={pendingHistory}>
      <div data-lpl-trend>
        {editingSlide && (
          <BriefingEditBanner
            slide={editingSlide}
            slideIndex={editingIndex + 1}
            busy={capturing || !!pendingHistory}
            onSaveOverwrite={() => void handleSaveEditOverwrite()}
            onSaveAsNew={() => void handleSaveEditAsNew()}
            onCancel={handleCancelEdit}
          />
        )}
        <section
          style={{
            position: 'relative',
            background: color.canvas,
            boxShadow: shadow.l1,
            borderRadius: radius.card,
            padding: 0,
            scrollMarginTop: 12,
            overflow: 'hidden',
          }}
        >
          <ChartContentBar />
          {/* 图表全家桶（§6：标题+价格类型/汇总 + 图主体 + 刷选）；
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
          {/* 规划 D · D5 底缘显性拖拉条：非价格摆位且有可见趋势图/多平台图时呈现，不入截图与 PPT */}
          {!placementActive && (hasVisibleSeries || priceSubview === 'platforms') && (
            <ChartHeightResizeBar
              scale={sliderScale}
              onCommit={setSliderScale}
              measureRef={chartCaptureRef}
            />
          )}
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
            {columnsMode && placementActive ? (
              <PlacementDetailTable
                groups={trendWindow.groups}
                buckets={trendWindow.buckets}
                currency={state.currency}
                granularity={state.granularity}
                highlightBucketIds={trendWindow.highlightBucketIds}
                priceTypes={state.priceTypes}
              />
            ) : (
              <TrendTables
                groups={!columnsMode && !mergeView ? compareDetailGroups : trendWindow.groups}
                buckets={trendWindow.buckets}
                currency={state.currency}
                granularity={state.granularity}
                priceTypes={state.priceTypes}
                carrySingleGap={state.granularity === 'week' && state.priceTypes.discounted && carryGapOn}
                highlightBucketIds={trendWindow.highlightBucketIds}
                fixMode={fixMode}
                tabsOnly={tabsOnly}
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
                  : mergeView
                    ? {
                        mergedOnly: true,
                        title: '价格明细',
                        baselineEditable: false,
                      }
                    : {
                        baseCaption: '价差基准',
                        baselineEditable: true,
                        onBaselineChange: (gid: string, seriesKey: string | null) =>
                          setCompareBaselineByGroup((prev) => ({
                            ...prev,
                            [gid]: seriesKey,
                          })),
                      })}
              />
            )}
          </section>
        )}
      </div>

      <BriefingSidebar
        onReEditSlide={handleReEditSlide}
        onCancelReEdit={handleCancelEdit}
        onRefreshAllSlides={() => void handleRefreshAllBriefingSlides()}
        refreshBusy={capturing || !!pendingHistory}
      />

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
        reportBusy={capturing || !!pendingHistory}
        hasDetailTable={hasDetailTable}
        editingSlideIndex={editingIndex >= 0 ? editingIndex + 1 : null}
      />
    </HistoryContext.Provider>
  );
}
