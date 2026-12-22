// ============================================================
// 国家运营工作台主页面（产品与链接 + 采后确认）：
// - 采前「产品与链接」以 Excel 平台宽表 + 合并单元格呈现（各平台为独立列，支持 + 新增平台、直接导入导出编辑）；
// - 无审核流：新增产品优先从公共产品树选择，找不到可直接发起新增并直写产品树与本国清单；
// - 采后「采后确认」保持解耦，回填与操作分列，保存刷新成功才清草稿，详情分隔条支持指针与键盘。
// ============================================================
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { App, Dropdown, Input, Modal, Select, Spin, type MenuProps } from 'antd';
import { DownOutlined, MoreOutlined } from '@ant-design/icons';
import { downloadXlsx } from '../../dataModel/xlsx';
import PageHeader from '../../components/PageHeader';
import ExtLink from '../../components/ExtLink';
import { BRAND_NAME } from '../../components/PriceAgentMark';
import { canEditConfig, useRole } from '../../access/role';
import { AdminApiError, apiErrorText, downloadExport, syncLinksFromPrices, trackAnalyticsEvent } from '../../data/adminApi';
import { useFilters } from '../../state/FiltersContext';
import { writeUrlPatch } from '../../state/urlSync';
import {
  addOpsPlatform,
  exportPostReviewUrl,
  exportPreLinksUrl,
  fetchPostReview,
  fetchPreLinks,
  importPostReviewFile,
  importPreLinksFile,
  resolvePostReview,
  savePreLinks as commitPreLinks,
  type OpsPostReviewItem,
  type OpsPostReviewView,
  type OpsPreLinkRow,
  type OpsPreLinksView,
  type OpsPreLinkUpsert,
  type PostResolveAction,
} from './opsApi';
import {
  OPS_INDUSTRIES,
  emitOpsBadgeUpdate,
  formatOpsSpec,
  groupRowsByBrandModel,
  normalizeOpsIndustry,
  type ConfigSlotKey,
  type OpsIndustry,
} from './opsConfig';
import PreLinksTreeTable, { buildMatrixSkuRows, skuKeyOf, type OpsMatrixSkuRow } from './PreLinksTreeTable';
import { usePostDrafts } from './usePostDrafts';
import PostReviewTreeTable from './PostReviewTreeTable';
import WebSidePane, { type SidePaneTarget } from './WebSidePane';
import ProductTreeDrawer from './ProductTreeDrawer';
import PartnerSpecModal from './PartnerSpecModal';
import { OpsCountryFilter, OpsListFilter } from './OpsFilters';
import './opsWorkbench.css';

export type OpsTab = 'pre' | 'post';

export function refreshPreSidePaneTarget(
  current: SidePaneTarget | null,
  rows: readonly OpsPreLinkRow[],
  preserveSidePaneRowId?: string,
): SidePaneTarget | null {
  if (!current || current.source !== 'pre') return current;
  if (preserveSidePaneRowId === current.row.rowId) return current;
  const fresh = rows.find((row) => row.rowId === current.row.rowId);
  return fresh ? { source: 'pre', row: fresh } : null;
}

const SPLIT_MIN_WIDTH = 390;
const SPLIT_KEYBOARD_STEP = 16;

function splitWidthBounds(containerWidth?: number): { min: number; max: number } {
  const viewport = Math.max(640, containerWidth ?? window.innerWidth ?? 1440);
  return {
    min: SPLIT_MIN_WIDTH,
    max: Math.max(SPLIT_MIN_WIDTH, Math.min(viewport * 0.68, viewport - 445)),
  };
}

function clampSplitWidth(width: number, containerWidth?: number): number {
  const { min, max } = splitWidthBounds(containerWidth);
  return Math.round(Math.max(min, Math.min(max, width)));
}

function readInitialOpsUrl(fallbackCc: string, fallbackInd: OpsIndustry): { tab: OpsTab; cc: string; ind: OpsIndustry } {
  try {
    const sp = new URLSearchParams(window.location.search);
    const rawTab = (sp.get('tab') ?? '').trim().toLowerCase();
    const tab: OpsTab = rawTab === 'post' ? 'post' : 'pre';
    const cc = (sp.get('cc') ?? '').trim().toUpperCase() || fallbackCc;
    const ind = sp.get('ind') ? normalizeOpsIndustry(sp.get('ind')) : fallbackInd;
    return { tab, cc, ind };
  } catch {
    return { tab: 'pre', cc: fallbackCc, ind: fallbackInd };
  }
}

function OpsLoadState({ failed, retry }: { failed: boolean; retry: () => void }) {
  return (
    <div className="lpl-ops-load-state" role="status">
      {failed ? (
        <>
          <span>当前清单加载失败</span>
          <button type="button" className="lpl-ops-btn" onClick={retry}>重试</button>
        </>
      ) : <Spin />}
    </div>
  );
}

export default function OpsWorkbenchPage() {
  const { message, modal } = App.useApp();
  const role = useRole();
  const isAdmin = role === 'admin';
  const readOnly = !canEditConfig(role);
  const { state: dashFilters } = useFilters();

  const init = useMemo(
    () => readInitialOpsUrl(dashFilters.countryCode || 'MY', normalizeOpsIndustry(dashFilters.industry)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [tab, setTab] = useState<OpsTab>(init.tab);
  const [cc, setCc] = useState<string>(init.cc === 'ALL' ? dashFilters.countryCode || 'MY' : init.cc);
  const [industry, setIndustry] = useState<OpsIndustry>(init.ind);

  // 采前状态
  const [preSnapshot, setPreView] = useState<OpsPreLinksView | null>(null);
  const [preLoading, setPreLoading] = useState(false);
  const [preBrand, setPreBrand] = useState<string>('ALL');
  const [preFilter, setPreFilter] = useState<'links' | 'all'>('links');
  const [showAllSpecs, setShowAllSpecs] = useState(false);
  const [newSkus, setNewSkus] = useState<Set<string>>(() => new Set());
  const [preSearch, setPreSearch] = useState('');
  const [savingSkuKey, setSavingSkuKey] = useState<string | null>(null);

  // 导入表格弹窗（支持增量合并 / 整表替换）
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');

  // 采后状态
  const [postCc, setPostCc] = useState<string>(init.cc === 'ALL' && isAdmin ? 'ALL' : cc);
  const postDrafts = usePostDrafts();
  const [postWeek, setPostWeek] = useState<string>('');
  const [postStatus, setPostStatus] = useState<'待确认' | '已处理'>('待确认');
  const [postBrand, setPostBrand] = useState<string>('ALL');
  const [postType, setPostType] = useState<'all' | '需换链' | '缺货' | '异常价'>('all');
  const [postSearch, setPostSearch] = useState('');
  const [postSnapshot, setPostView] = useState<OpsPostReviewView | null>(null);
  const [postLoading, setPostLoading] = useState(false);
  const [highlightedPostId, setHighlightedPostId] = useState<string | null>(null);

  // 右侧网页侧边栏 + 拖拽分栏
  const [sidePane, setSidePane] = useState<SidePaneTarget | null>(null);
  const [rightWidth, setRightWidth] = useState<number | null>(null);
  const [splitMetrics, setSplitMetrics] = useState({ containerWidth: 0, actualRightWidth: 0 });
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [busy, setBusy] = useState(false);

  // 新增产品抽屉 & 外部采集合作方对接方案弹窗
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);
  const [initialProduct, setInitialProduct] = useState<OpsMatrixSkuRow>();
  const [partnerSpecOpen, setPartnerSpecOpen] = useState(false);

  const preUploadRef = useRef<HTMLInputElement | null>(null);
  const postUploadRef = useRef<HTMLInputElement | null>(null);
  const pendingJumpPostIdRef = useRef<string | null>(null);
  const preReqSeqRef = useRef(0);
  const postReqSeqRef = useRef(0);
  const skipNextPostWeekFetchRef = useRef<string | null>(null);
  const splitDragRef = useRef<{ pointerId: number; startWidth: number } | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const scopeRef = useRef({ cc, industry, tab, postCc, postWeek, postStatus });
  scopeRef.current = { cc, industry, tab, postCc, postWeek, postStatus };

  // 数据必须与当前条件相符。切换时不借用上一张表，同一范围刷新失败则保留正在编辑的草稿。
  const preView = preSnapshot?.cc === cc && preSnapshot.industry === industry ? preSnapshot : null;
  const postView = postSnapshot?.cc === postCc && postSnapshot.status === postStatus &&
    (postWeek ? postSnapshot.week === postWeek : postSnapshot.week === 'ALL') ? postSnapshot : null;
  const [preFailed, setPreFailed] = useState(false);
  const [postFailed, setPostFailed] = useState(false);

  useEffect(() => {
    writeUrlPatch({ p: 'ops', tab, cc: tab === 'pre' ? cc : postCc, ind: industry });
    window.dispatchEvent(new CustomEvent('lpl:ops-tab-changed', { detail: { tab } }));
  }, [tab, cc, postCc, industry]);

  useEffect(() => {
    const onSwitchTab = (ev: Event): void => {
      const nextTab = (ev as CustomEvent<{ tab?: OpsTab }>).detail?.tab;
      if (nextTab === 'pre' || nextTab === 'post') {
        setSidePane(null);
        setTab(nextTab);
      }
    };
    const onOpenSpec = (): void => setPartnerSpecOpen(true);
    window.addEventListener('lpl:ops-switch-tab', onSwitchTab);
    window.addEventListener('lpl:ops-open-partner-spec', onOpenSpec);
    return () => {
      window.removeEventListener('lpl:ops-switch-tab', onSwitchTab);
      window.removeEventListener('lpl:ops-open-partner-spec', onOpenSpec);
    };
  }, []);

  useEffect(() => {
    if (!sidePane) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      if (treeDrawerOpen || partnerSpecOpen || importModalOpen) return;
      const activeEl = document.activeElement;
      if (
        activeEl instanceof HTMLElement &&
        activeEl.closest('.lpl-ops-attr-cell, .lpl-ops-url-cell, .lpl-ops-post-inline')
      ) {
        return;
      }
      setSidePane(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sidePane, treeDrawerOpen, partnerSpecOpen, importModalOpen]);

  const sidePaneOpen = Boolean(sidePane);
  useEffect(() => {
    if (!sidePaneOpen) {
      setSplitMetrics({ containerWidth: 0, actualRightWidth: 0 });
      return;
    }
    const workspace = workspaceRef.current;
    const pane = workspace?.querySelector<HTMLElement>('.lpl-ops-right');
    if (!workspace || !pane) return;
    const measure = (): void => {
      const containerWidth = workspace.getBoundingClientRect().width;
      const actualRightWidth = pane.getBoundingClientRect().width;
      setSplitMetrics((prev) => {
        const next = {
          containerWidth: containerWidth > 0 ? Math.round(containerWidth * 100) / 100 : 0,
          actualRightWidth: actualRightWidth > 0 ? Math.round(actualRightWidth * 100) / 100 : 0,
        };
        return prev.containerWidth === next.containerWidth && prev.actualRightWidth === next.actualRightWidth ? prev : next;
      });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(workspace);
    observer?.observe(pane);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [sidePaneOpen, rightWidth]);

  const containerWidth = splitMetrics.containerWidth > 0 ? splitMetrics.containerWidth : undefined;
  const currentRightWidth = splitMetrics.actualRightWidth > 0
    ? splitMetrics.actualRightWidth
    : clampSplitWidth(rightWidth ?? window.innerWidth * 0.46, containerWidth);
  const currentSplitBounds = splitWidthBounds(containerWidth);

  const finishSplitDrag = (event: ReactPointerEvent<HTMLDivElement>, commit: boolean): void => {
    const drag = splitDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    splitDragRef.current = null;
    if (!commit) setRightWidth(drag.startWidth);
    setDraggingSplit(false);
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // 指针已结束时无需再释放。
    }
  };

  const handleSplitKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const { min, max } = currentSplitBounds;
    let next: number | null = null;
    if (event.key === 'ArrowLeft') next = currentRightWidth - SPLIT_KEYBOARD_STEP;
    else if (event.key === 'ArrowRight') next = currentRightWidth + SPLIT_KEYBOARD_STEP;
    else if (event.key === 'Home') next = min;
    else if (event.key === 'End') next = max;
    if (next == null) return;
    event.preventDefault();
    event.stopPropagation();
    setRightWidth(clampSplitWidth(next, containerWidth));
  };

  const loadPreLinks = useCallback(
    async (
      targetCc: string,
      targetInd: OpsIndustry,
      options?: { preserveSidePaneRowId?: string },
    ): Promise<boolean> => {
      const isCurrent = () => {
        const s = scopeRef.current;
        return s.tab === 'pre' && s.cc === targetCc && s.industry === targetInd;
      };
      if (!isCurrent()) return false;
      const seq = ++preReqSeqRef.current;
      setPreFailed(false);
      setPreLoading(true);
      try {
        const data = await fetchPreLinks(targetCc, targetInd);
        if (seq !== preReqSeqRef.current || !isCurrent()) return false;
        setPreView(data);
        if (data.cc && data.cc !== targetCc) setCc(data.cc);
        emitOpsBadgeUpdate(data.postOpenCount);
        setSidePane((cur) => refreshPreSidePaneTarget(cur, data.rows, options?.preserveSidePaneRowId));
        return true;
      } catch (e) {
        if (seq === preReqSeqRef.current && isCurrent()) {
          setPreFailed(true);
          message.error(apiErrorText(e));
        }
        return false;
      } finally {
        if (seq === preReqSeqRef.current) setPreLoading(false);
      }
    },
    [message],
  );

  const loadPostReview = useCallback(
    async (
      targetCc: string,
      targetWeek: string,
      targetStatus: '待确认' | '已处理',
      options?: { preserveSidePanePostId?: string },
    ): Promise<OpsPostReviewView | null> => {
      const isCurrent = () => {
        const s = scopeRef.current;
        return s.tab === 'post' && s.postCc === targetCc && s.postStatus === targetStatus && s.postWeek === targetWeek;
      };
      if (!isCurrent()) return null;
      const seq = ++postReqSeqRef.current;
      setPostFailed(false);
      setPostLoading(true);
      try {
        const data = await fetchPostReview({ cc: targetCc, week: targetWeek, status: targetStatus });
        if (seq !== postReqSeqRef.current || !isCurrent()) return null;
        setPostView(data);
        if (!targetWeek && data.week && data.week !== 'ALL') {
          skipNextPostWeekFetchRef.current = `${targetCc}|${data.week}|${targetStatus}`;
          setPostWeek(data.week);
        }
        emitOpsBadgeUpdate(data.badgeCount);
        const jumpId = pendingJumpPostIdRef.current;
        if (jumpId) {
          pendingJumpPostIdRef.current = null;
          const hit = data.items.find((x) => x.rowId === jumpId);
          if (hit) setHighlightedPostId(hit.rowId);
        } else {
          setSidePane((cur) => {
            if (!cur || cur.source !== 'post') return cur;
            if (options?.preserveSidePanePostId === cur.item.rowId) return cur;
            const fresh = data.items.find((x) => x.rowId === cur.item.rowId);
            return fresh ? { source: 'post', item: fresh } : null;
          });
        }
        return data;
      } catch (e) {
        if (seq === postReqSeqRef.current && isCurrent()) {
          setPostFailed(true);
          message.error(apiErrorText(e));
        }
        return null;
      } finally {
        if (seq === postReqSeqRef.current) setPostLoading(false);
      }
    },
    [message],
  );

  useEffect(() => {
    if (tab === 'pre') void loadPreLinks(cc, industry);
  }, [tab, cc, industry, loadPreLinks]);

  useEffect(() => {
    if (tab !== 'post') {
      skipNextPostWeekFetchRef.current = null;
      return;
    }
    const key = `${postCc}|${postWeek}|${postStatus}`;
    if (skipNextPostWeekFetchRef.current === key) {
      skipNextPostWeekFetchRef.current = null;
      return;
    }
    void loadPostReview(postCc, postWeek, postStatus);
  }, [tab, postCc, postWeek, postStatus, loadPostReview]);

  const handleWriteError = useCallback(
    (e: unknown, options?: { preserveSidePanePostId?: string; preserveSidePaneRowId?: string }) => {
      message.error(apiErrorText(e));
      if (e instanceof AdminApiError && e.status === 409) {
        if (scopeRef.current.tab === 'pre') {
          void loadPreLinks(scopeRef.current.cc, scopeRef.current.industry, {
            preserveSidePaneRowId: options?.preserveSidePaneRowId,
          });
        } else {
          void loadPostReview(postCc, postWeek, postStatus, options);
        }
      }
    },
    [message, loadPreLinks, loadPostReview, postCc, postWeek, postStatus],
  );

  const countries = preView?.countries ?? postView?.countries ?? preSnapshot?.countries ?? postSnapshot?.countries ?? [];
  const currentCountry = countries.find((c) => c.code === cc);
  const currentCountryName = currentCountry?.name || cc;
  const activeCc = tab === 'pre' ? cc : postCc;
  const activeCountry = activeCc === 'ALL' ? '全部国家' : countries.find((c) => c.code === activeCc)?.name || activeCc;
  const activeIndustry = tab === 'pre' ? industry : '';
  useEffect(() => {
    document.title = `${BRAND_NAME} · ${tab === 'pre' ? '产品与链接' : '采后确认'} · ${activeCountry}`;
  }, [tab, activeCountry]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      trackAnalyticsEvent({
        type: 'pageview', page: 'ops', section: tab, country: activeCc === 'ALL' ? '' : activeCc, industry: activeIndustry,
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [tab, activeCc, activeIndustry]);

  // 当前国家 × 产业展示的平台列列表（保持注册顺序 + 补齐行中出现的任何平台）
  const displayPlatforms = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const p of preView?.platforms ?? []) {
      const s = p.trim();
      if (s && !seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    }
    for (const r of preView?.rows ?? []) {
      const s = (r.platform ?? '').trim();
      if (s && !seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    }
    return out;
  }, [preView]);

  const allPreSkus = useMemo(() => buildMatrixSkuRows(preView?.rows ?? []), [preView]);

  const preBrands = useMemo(() => groupRowsByBrandModel(allPreSkus).map((b) => b.brand), [allPreSkus]);

  // 按 SKU 宽表维度过滤（保证同一 SKU 的所有平台列完整保留，不丢失对照）
  const matchingSkus = useMemo(() => {
    const q = preSearch.trim().toLowerCase();
    return allPreSkus.filter((sku) => {
      if (preBrand !== 'ALL' && sku.brand !== preBrand) return false;
      if (q) {
        const hay = [
          sku.brand,
          sku.model,
          sku.displayName,
          sku.c1,
          sku.c2,
          sku.c3,
          sku.c4,
          sku.c5,
          ...sku.allRows.map((r) => r.salesStatus === '该渠道不售' ? r.platform : [r.platform, r.url].join(' ')),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allPreSkus, preBrand, preSearch]);

  // An empty template cell is neither a sale nor a link maintenance task.
  // A newly added specification remains editable before the first paste.
  const filteredPreSkus = useMemo(() => {
    if (preFilter === 'all') return matchingSkus;
    return matchingSkus.filter((sku) =>
      newSkus.has([cc, industry, sku.skuKey].join('|')) ||
      sku.allRows.some((r) =>
        r.salesStatus === '该渠道不售' || r.url || r.weekPrice || r.weekIssues?.length,
      ),
    );
  }, [matchingSkus, preFilter, newSkus, cc, industry]);

  const showAddedSku = (payload: { brand: string; model: string; slots: Record<ConfigSlotKey, string> }): void => {
    const key = skuKeyOf({ brand: payload.brand, model: payload.model, ...payload.slots });
    setNewSkus((prev) => new Set(prev).add([cc, industry, key].join('|')));
    setPreSearch('');
    setPreBrand('ALL');
  };

  const postBrands = useMemo(
    () => groupRowsByBrandModel(postView?.items ?? []).map((b) => b.brand),
    [postView],
  );

  const filterPostList = useCallback(
    (items: readonly OpsPostReviewItem[], brandFlt: string, typeFlt: typeof postType, searchText: string) => {
      const q = searchText.trim().toLowerCase();
      return items.filter((it) => {
        if (brandFlt !== 'ALL' && it.brand !== brandFlt) return false;
        if (typeFlt !== 'all' && it.issueType !== typeFlt) return false;
        if (q) {
          const hay = [it.brand, it.model, it.displayName, it.specText, it.platform, it.summary, it.url]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    },
    [],
  );

  const filteredPostItems = useMemo(
    () => filterPostList(postView?.items ?? [], postBrand, postType, postSearch),
    [postView, postBrand, postType, postSearch, filterPostList],
  );

  // ==================== 采前宽表写操作 ====================

  // 当前工作表对应的版本才是写入依据，后台加载其他页签不应隐式接受新的清单。
  const savePreLinks = (payload: Parameters<typeof commitPreLinks>[0]) =>
    commitPreLinks({ expectedVersion: preView?.tablesVersion || undefined, ...payload });

  const openAddProductDrawer = (sku?: OpsMatrixSkuRow): void => {
    setInitialProduct(sku);
    setTreeDrawerOpen(true);
  };

  const handleAddPlatform = async (platformName: string): Promise<boolean> => {
    setBusy(true);
    try {
      await addOpsPlatform({ cc, industry, platform: platformName });
      message.success(`已新增平台列「${platformName}」`);
      return await loadPreLinks(cc, industry);
    } catch (e) {
      handleWriteError(e);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleEditSkuAttr = async (sku: OpsMatrixSkuRow, slot: ConfigSlotKey, val: string): Promise<boolean> => {
    const nextKey = skuKeyOf({ ...sku, [slot]: val });
    if (allPreSkus.some((row) => row.skuKey !== sku.skuKey && row.skuKey === nextKey)) {
      message.info(`${sku.model} 该规格已在当前清单中`);
      return false;
    }
    setSavingSkuKey(sku.skuKey);
    try {
      await savePreLinks({
        upserts: sku.allRows.map((r) => ({ ...r, [slot]: val })),
        reason: `调整 ${sku.model} 规格`,
      });
      return await loadPreLinks(cc, industry);
    } catch (e) {
      handleWriteError(e);
      return false;
    } finally {
      setSavingSkuKey(null);
    }
  };

  const confirmChangedLink = (
    platform: string, product: string, status: string | undefined, url: string | undefined,
    replacement: string | undefined, hasDraft: boolean,
  ) => modal.confirm({
    title: `${platform} 的采前记录已更新`,
    content: (
      <div style={{ overflowWrap: 'anywhere' }}>
        {product} {status}
        <div>当前链接 {url && status !== '该渠道不售' ? <ExtLink href={url}>{url}</ExtLink> : '无'}</div>
        {replacement !== undefined && <div>本次回填 {replacement || '清空链接'}</div>}
      </div>
    ),
    okText: replacement === undefined ? '仍标为无售' : replacement ? '替换当前链接' : '清空当前链接',
    cancelText: hasDraft ? '保留草稿' : '取消',
    autoFocusButton: 'cancel',
  });

  const handleEditCellUrl = async (
    sku: OpsMatrixSkuRow,
    platform: string,
    existingCell: OpsPreLinkRow | null,
    url: string,
    original: OpsPreLinkRow | null,
  ): Promise<boolean> => {
    setSavingSkuKey(sku.skuKey);
    try {
      if (original?.rowId !== existingCell?.rowId) {
        message.error('该链接位置已变更，请重新打开后修改。草稿已保留。');
        return false;
      }
      if (existingCell && (original?.url !== existingCell.url || original?.salesStatus !== existingCell.salesStatus)) {
        const confirmed = await confirmChangedLink(platform, `${sku.displayName} · ${formatOpsSpec(industry, sku)}`,
          existingCell.salesStatus, existingCell.url, url, true);
        if (!confirmed) return false;
      }
      const nextRow: OpsPreLinkUpsert = existingCell
        ? {
            ...existingCell,
            url,
            salesStatus: existingCell.salesStatus,
            linkIntent: 'edit',
          }
        : {
            rowId: '',
            cc,
            industry,
            brand: sku.brand,
            series: sku.series,
            model: sku.model,
            c1: sku.c1,
            c2: sku.c2,
            c3: sku.c3,
            c4: sku.c4,
            c5: sku.c5,
            platform,
            shop: '',
            url,
            linkIntent: 'edit',
            salesStatus: '在售',
          };
      await savePreLinks({
        upserts: [nextRow],
        reason: `更新 ${sku.model} (${platform}) 链接`,
      });
      const refreshed = await loadPreLinks(cc, industry);
      if (!refreshed) return false;
      message.success(url ? `已保存 ${platform} 链接` : `已清空 ${platform} 链接`);
      return true;
    } catch (e) {
      handleWriteError(e);
      return false;
    } finally {
      setSavingSkuKey(null);
    }
  };

  const handleToggleCellNa = async (
    sku: OpsMatrixSkuRow,
    platform: string,
    existingCell: OpsPreLinkRow | null,
  ): Promise<void> => {
    const nextNa = existingCell?.salesStatus !== '该渠道不售';
    setSavingSkuKey(sku.skuKey);
    try {
      const nextRow: OpsPreLinkUpsert = existingCell
        ? {
            ...existingCell,
            salesStatus: nextNa ? '该渠道不售' : '在售',
          }
        : {
            rowId: '',
            cc,
            industry,
            brand: sku.brand,
            series: sku.series,
            model: sku.model,
            c1: sku.c1,
            c2: sku.c2,
            c3: sku.c3,
            c4: sku.c4,
            c5: sku.c5,
            platform,
            shop: '',
            url: '',
            salesStatus: '该渠道不售',
          };
      await savePreLinks({
        upserts: [nextRow],
        reason: nextNa ? `标为该渠道无售：${sku.model} (${platform})` : `恢复在售：${sku.model} (${platform})`,
      });
      message.success(nextNa ? `已将 ${platform} 标为该渠道无售` : `已恢复 ${platform} 在售状态`);
      await loadPreLinks(cc, industry);
    } catch (e) {
      handleWriteError(e);
    } finally {
      setSavingSkuKey(null);
    }
  };

  const handleDeleteSku = async (sku: OpsMatrixSkuRow): Promise<void> => {
    const snapCc = cc;
    const snapInd = industry;
    const deletedRows = [...sku.allRows];
    setSavingSkuKey(sku.skuKey);
    try {
      const deletion = await savePreLinks({
        deletes: sku.allRowIds,
        reason: `删除 ${sku.model}`,
      });
      if (sidePane?.source === 'pre' && sku.allRowIds.includes(sidePane.row.rowId)) {
        setSidePane(null);
      }
      const undoKey = `undo-${sku.skuKey}`;
      message.open({
        key: undoKey,
        type: 'info',
        duration: 6,
        content: (
          <span>
            已删除 {sku.displayName || sku.model}
            {sku.c1 ? ` · ${sku.c1}` : ''}{' '}
            <button
              type="button"
              className="lpl-ops-btn-link"
              onClick={() => {
                message.destroy(undoKey);
                void commitPreLinks({
                  expectedVersion: deletion.tablesVersion,
                  upserts: deletedRows.map((r) => ({ ...r, rowId: '' })),
                  reason: `撤销删除 ${sku.model}`,
                })
                  .then(() => {
                    if (scopeRef.current.cc === snapCc && scopeRef.current.industry === snapInd) {
                      return loadPreLinks(snapCc, snapInd);
                    }
                    return undefined;
                  })
                  .catch((err) => handleWriteError(err));
              }}
            >
              撤销
            </button>
          </span>
        ),
      });
      await loadPreLinks(cc, industry);
    } catch (e) {
      handleWriteError(e);
    } finally {
      setSavingSkuKey(null);
    }
  };

  const handleSavePreFromSidePane = async (
    row: OpsPreLinkRow,
    patch: { url: string; shop: string; platform: string; salesStatus: string; note: string },
  ): Promise<boolean> => {
    setBusy(true);
    try {
      await savePreLinks({
        upserts: [
          {
            ...row,
            url: patch.url,
            shop: patch.shop,
            platform: patch.platform,
            salesStatus: patch.salesStatus,
            note: patch.note,
            linkIntent: 'edit',
          },
        ],
        reason: patch.salesStatus === '该渠道不售' ? `标为无售：${row.model}` : `更新链接：${row.model}`,
      });
      const refreshed = await loadPreLinks(cc, industry);
      if (!refreshed) return false;
      message.success(patch.salesStatus === '该渠道不售' ? '已标为该渠道无售' : '已保存链接');
      return true;
    } catch (e) {
      handleWriteError(e, { preserveSidePaneRowId: row.rowId });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const anchorPlatformForNewSku = (): string =>
    displayPlatforms[0] || currentCountry?.defaultPlatform || '官网';

  const handleAddFromTree = async (payload: {
    brand: string;
    series: string;
    model: string;
    slots: Record<ConfigSlotKey, string>;
    addToTreeIfNewGranularity: boolean;
  }): Promise<void> => {
    setBusy(true);
    try {
      const anchorPlat = anchorPlatformForNewSku();
      const res = await savePreLinks({
        upserts: [
          {
            rowId: '',
            cc,
            industry,
            brand: payload.brand,
            series: payload.series,
            model: payload.model,
            ...payload.slots,
            platform: anchorPlat,
            shop: '',
            url: '',
            salesStatus: '在售',
          },
        ],
        skipExisting: true,
        addToProductTree: payload.addToTreeIfNewGranularity
          ? {
              industry,
              brand: payload.brand,
              series: payload.series,
              model: payload.model,
              ...payload.slots,
            }
          : undefined,
        reason: `从产品树加入 ${payload.brand} ${payload.model}`,
      });
      showAddedSku(payload);
      if (res.savedLinks === 0 && (res.skippedExisting ?? 0) > 0) {
        message.info(`${payload.model} 该规格已在当前清单中，未覆盖已有链接`);
      } else {
        if (payload.addToTreeIfNewGranularity) setTreeDrawerOpen(false);
        message.success(
          res.addedToTree
            ? `已加入 ${payload.model}（新规格已同步至公共产品树）`
            : `已加入 ${payload.model} 至当前清单`,
        );
      }
      await loadPreLinks(cc, industry);
    } catch (e) {
      handleWriteError(e);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateProduct = async (payload: {
    brand: string;
    model: string;
    slots: Record<ConfigSlotKey, string>;
  }): Promise<void> => {
    setBusy(true);
    try {
      const anchorPlat = anchorPlatformForNewSku();
      await savePreLinks({
        upserts: [
          {
            rowId: '',
            cc,
            industry,
            brand: payload.brand,
            series: '',
            model: payload.model,
            ...payload.slots,
            platform: anchorPlat,
            shop: '',
            url: '',
            salesStatus: '在售',
          },
        ],
        skipExisting: true,
        addToProductTree: {
          industry,
          brand: payload.brand,
          series: '',
          model: payload.model,
          ...payload.slots,
        },
        reason: `新增产品 ${payload.brand} ${payload.model}`,
      });
      showAddedSku(payload);
      setTreeDrawerOpen(false);
      message.success(`已新增 ${payload.brand} ${payload.model} 并加入当前清单`);
      await loadPreLinks(cc, industry);
    } catch (e) {
      handleWriteError(e);
    } finally {
      setBusy(false);
    }
  };

  const handleJumpToPostHint = (postId: string, hintWeek?: string): void => {
    skipNextPostWeekFetchRef.current = null;
    pendingJumpPostIdRef.current = postId;
    setSidePane(null);
    setHighlightedPostId(null);
    setPostCc(cc);
    setPostStatus('待确认');
    setPostBrand('ALL');
    setPostType('all');
    setPostSearch('');
    setPostWeek(hintWeek || 'ALL');
    setTab('post');
  };

  // ==================== 采后确认操作 ====================

  const handleResolvePost = async (
    item: OpsPostReviewItem,
    action: PostResolveAction,
    extra?: { newUrl?: string; shop?: string; note?: string },
  ): Promise<boolean> => {
    const prevIdx = filteredPostItems.findIndex((x) => x.rowId === item.rowId);
    setBusy(true);
    try {
      const draft = postDrafts.get(item);
      const original = draft?.original ?? item;
      const current = postView?.items.find((row) => row.rowId === item.rowId) ?? item;
      if (action === 'backfill_url' || action === 'mark_na') {
        if (current.preLinkId !== original.preLinkId) {
          message.error('这条任务对应的产品已变更，请重新打开核对。草稿已保留。');
          return false;
        }
        const linkChanged = original.preLinkUrl !== current.preLinkUrl && current.preLinkUrl !== extra?.newUrl;
        if (linkChanged || original.preSalesStatus !== current.preSalesStatus) {
          const confirmed = await confirmChangedLink(item.platform, `${item.model} · ${item.specText || '默认规格'}`,
            current.preSalesStatus, current.preLinkUrl, action === 'mark_na' ? undefined : extra?.newUrl, !!draft);
          if (!confirmed) return false;
        }
      }
      const res = await resolvePostReview({
        rowId: item.rowId,
        action,
        expectedVersion: postView?.tablesVersion || undefined,
        newUrl: extra?.newUrl,
        shop: extra?.shop !== item.preLinkShop ? extra?.shop : undefined,
        note: draft?.note ?? (extra?.note !== item.note ? extra?.note : undefined),
      });
      const refreshed = await loadPostReview(postCc, postWeek, postStatus);
      if (!refreshed) return false;
      postDrafts.clear(item);
      message.success(
        action === 'backfill_url'
          ? `已回填 ${item.platform} 新链接并同步采前清单`
          : action === 'mark_na'
            ? '已标为该渠道无售并同步采前清单'
            : action === 'reopen'
              ? '已重新打开为待确认'
              : res.resolution || '已处理',
      );
      if (sidePane && action !== 'reopen') {
        const nextList = filterPostList(refreshed.items, postBrand, postType, postSearch);
        if (nextList.length > 0) {
          const nextIdx = prevIdx >= 0 ? Math.min(prevIdx, nextList.length - 1) : 0;
          setSidePane({ source: 'post', item: nextList[nextIdx] });
        } else {
          setSidePane(null);
        }
      } else {
        setSidePane(null);
      }
      if (highlightedPostId === item.rowId) setHighlightedPostId(null);
      return true;
    } catch (e) {
      handleWriteError(e, action === 'backfill_url' ? { preserveSidePanePostId: item.rowId } : undefined);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleExportFile = async (url: string, fallbackName: string): Promise<void> => {
    try {
      await downloadExport(url, fallbackName);
    } catch (e) {
      message.error(apiErrorText(e));
    }
  };

  const handlePreImportFile = async (file: File, mode: 'merge' | 'replace'): Promise<void> => {
    setBusy(true);
    try {
      const res = await importPreLinksFile(file, cc, industry, mode, preView?.tablesVersion || undefined);
      setImportModalOpen(false);
      const result = res.linksOnly
        ? (res.imported ? `已更新 ${res.imported} 个链接` : '没有需要写入的链接变更')
        : [
          `写入 ${res.imported} 条`,
          res.refined && `其中补齐旧规格 ${res.refined} 条`,
          res.unchanged && `保留 ${res.unchanged} 条未变记录`,
          res.deleted && `移除 ${res.deleted} 条`,
          res.duplicates && `合并 ${res.duplicates} 条重复记录`,
          res.skippedBlank && `跳过 ${res.skippedBlank} 行空白`,
          res.skippedHistorical && `跳过 ${res.skippedHistorical} 行旧项目数据`,
          res.skippedFocus && `跳过 ${res.skippedFocus} 行未确认关注的产品`,
      ].filter(Boolean).join('，');
      const issues = res.issues ?? [];
      if (issues.length) {
        const cols = ['页签', '行号', '产品编号', '产业', '品牌', '型号', '规格', '平台', '原因', '原值', '跳转地址', '原行ID', '原有链接'];
        modal.confirm({
          title: `${issues.length} 处变更未写入`,
          content: `${result}。其余记录保留原值，明细中列有位置和原因。`,
          okText: '下载明细',
          cancelText: '关闭',
          onOk: () => downloadXlsx([{
            name: '导入待核对',
            rows: [cols, ...issues.map((row) => cols.map((col) => row[col] ?? ''))],
            widths: [16, 8, 12, 10, 16, 26, 30, 16, 54, 50, 50, 18, 50],
          }], `${cc}-导入待核对.xlsx`),
        });
      } else {
        message.success(result);
      }
      await loadPreLinks(cc, industry);
    } catch (e) {
      handleWriteError(e);
    } finally {
      setBusy(false);
    }
  };

  const handlePostImportFile = async (file: File): Promise<void> => {
    setBusy(true);
    try {
      const res = await importPostReviewFile(file, postCc, postWeek, postView?.tablesVersion || undefined);
      const counts = res.summary;
      const imported = counts
        ? `新增 ${counts.new} 条，更新 ${counts.update} 条，未变 ${counts.unchanged} 条`
        : `已导入 ${res.imported} 条采后记录`;
      const summary = [
        res.imported ? imported : '没有新增采后记录',
        res.mergedLegacy && `合并重复任务 ${res.mergedLegacy} 条`,
        res.skippedPlaceholders && `跳过空链接占位 ${res.skippedPlaceholders} 行`,
        res.skippedTechnical && `过滤技术重试 ${res.skippedTechnical} 行`,
        res.skippedSuperseded && `${res.skippedSuperseded} 行已有后续报价`,
        res.skippedIncomplete && `${res.skippedIncomplete} 行信息不全未导入`,
      ].filter(Boolean).join('，');
      if (res.skippedIncomplete) message.warning(summary);
      else message.success(summary);
      const current = scopeRef.current;
      if (current.tab !== 'post' || current.postCc !== postCc || current.postWeek !== postWeek || current.postStatus !== postStatus) return;
      // 文件明确属于其他周或国家时直接展示该批记录，避免成功后仍停留在空列表。
      const nextCc = res.countries?.length && postCc !== 'ALL' && !res.countries.includes(postCc)
        ? (res.countries.length > 1 && isAdmin ? 'ALL' : res.countries[0]) : postCc;
      const nextWeek = res.weeks?.length && postWeek !== 'ALL' && !res.weeks.includes(postWeek)
        ? (res.weeks.length > 1 ? 'ALL' : res.weeks[0]) : postWeek;
      if (postCc !== nextCc || postWeek !== nextWeek) {
        setPostCc(nextCc);
        setPostWeek(nextWeek);
        setPostBrand('ALL');
        setPostType('all');
        setPostSearch('');
        setSidePane(null);
      } else {
        await loadPostReview(postCc, postWeek, postStatus);
      }
    } catch (e) {
      handleWriteError(e);
    } finally {
      setBusy(false);
    }
  };

  const handleSyncFromPrices = async (): Promise<void> => {
    setBusy(true);
    try {
      const res = await syncLinksFromPrices({ forceResetManual: false });
      message.success(`已从价格表同步：新增 ${res.created} / 更新 ${res.updated} / 保留人工 ${res.preservedManual} 条`);
      await loadPreLinks(cc, industry);
    } catch (e) {
      handleWriteError(e);
    } finally {
      setBusy(false);
    }
  };

  const preExportMenu: MenuProps['items'] = [
    {
      key: 'maintenance',
      label: `链接维护表 · ${industry}`,
      onClick: () => void handleExportFile(
        exportPreLinksUrl(cc, industry, 'maintenance'),
        `${currentCountryName}-${industry}-链接清单.xlsx`,
      ),
    },
    ...(isAdmin ? [{
      key: 'catalog',
      label: '链接全集 · 全部国家',
      title: '手机、平板、穿戴、音频',
      onClick: () => void handleExportFile(
        exportPreLinksUrl(cc, industry, 'catalog'), '国家产品清单-链接全集.xlsx',
      ),
    }] : []),
    { type: 'divider' },
    {
      key: 'single',
      label: `采集表 · ${industry}`,
      onClick: () =>
        void handleExportFile(
          exportPreLinksUrl(cc, industry, 'single'),
          `${currentCountryName}-${industry}-产品与链接.xlsx`,
        ),
    },
    {
      key: 'all',
      label: '采集表 · 全部品类',
      onClick: () =>
        void handleExportFile(
          exportPreLinksUrl(cc, industry, 'all'),
          `${currentCountryName}-全产业产品与链接.xlsx`,
        ),
    },
  ];

  const preMoreMenu: MenuProps['items'] = [
    {
      key: 'specs',
      label: showAllSpecs ? '收起空白规格列' : '显示全部规格列',
      onClick: () => setShowAllSpecs((value) => !value),
    },
    {
      key: 'partner',
      label: '采集对接方案',
      onClick: () => setPartnerSpecOpen(true),
    },
    {
      key: 'sync',
      label: '从价格表补齐最新链接（保留人工）',
      disabled: readOnly,
      onClick: () => void handleSyncFromPrices(),
    },
  ];

  const activePostId = sidePane?.source === 'post' ? sidePane.item.rowId : highlightedPostId;

  return (
    <div className="lpl-ops-shell" data-testid="ops-workbench-page">
      <PageHeader feedbackContext={{
        page: 'ops', section: tab,
        filters: tab === 'pre' ? {
          country: cc, industry,
          brands: preBrand === 'ALL' ? undefined : [preBrand],
          linkStatus: preFilter === 'links' ? '链接清单' : '全部产品',
        } : {
          country: postCc === 'ALL' ? undefined : postCc,
          brands: postBrand === 'ALL' ? undefined : [postBrand],
          issueType: postType === 'all' ? undefined : postType,
          reviewStatus: postStatus,
          start: postWeek && postWeek !== 'ALL' ? postWeek.replace('W', '') : undefined,
          end: postWeek && postWeek !== 'ALL' ? postWeek.replace('W', '') : undefined,
        },
      }} onPricesImported={() => {
        if (tab === 'pre') {
          void loadPreLinks(cc, industry, { preserveSidePaneRowId: sidePane?.source === 'pre' ? sidePane.row.rowId : undefined });
        } else {
          void loadPostReview(postCc, postWeek, postStatus, { preserveSidePanePostId: sidePane?.source === 'post' ? sidePane.item.rowId : undefined });
        }
      }} />

      {/* 隐藏文件上传控件 */}
      <input
        ref={preUploadRef}
        data-testid="ops-import-file-input"
        type="file"
        accept=".xlsx,.csv"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void handlePreImportFile(f, importMode);
        }}
      />
      <input
        ref={postUploadRef}
        type="file"
        accept=".xlsx,.csv"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void handlePostImportFile(f);
        }}
      />

      <div
        ref={workspaceRef}
        className={`lpl-ops-workspace ${sidePane ? 'pane-open' : ''} ${draggingSplit ? 'dragging-active' : ''}`}
      >
        <section className="lpl-ops-left">
          {tab === 'pre' ? (
            <>
              {/* 采前工具栏 */}
              <div className="lpl-ops-toolbar" data-testid="ops-pre-toolbar">
                <div className="lpl-ops-toolbar-group">
                  <OpsCountryFilter
                    testId="ops-country-select"
                    label="国家"
                    countries={countries}
                    value={cc}
                    onChange={(next) => {
                      setCc(next);
                      setPostCc(next);
                      setPreBrand('ALL');
                      setPostBrand('ALL');
                      setPostWeek('');
                      setSidePane(null);
                    }}
                  />

                  <div className="lpl-ops-seg" data-testid="ops-industry-seg">
                    {OPS_INDUSTRIES.map((ind) => (
                      <button
                        key={ind}
                        type="button"
                        data-testid={`ops-ind-${ind}`}
                        className={`lpl-ops-seg-btn ${industry === ind ? 'active' : ''}`}
                        aria-pressed={industry === ind}
                        onClick={() => {
                          setIndustry(ind);
                          setPreBrand('ALL');
                          setSidePane(null);
                        }}
                      >
                        {ind}
                      </button>
                    ))}
                  </div>

                  <OpsListFilter
                    testId="ops-pre-brand-filter"
                    label="品牌筛选"
                    allLabel="全部品牌"
                    items={preBrands}
                    value={preBrand}
                    onChange={setPreBrand}
                  />

                  <div className="lpl-ops-seg">
                    {(
                      [
                        ['links', '链接清单'],
                        ['all', '全部产品'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        className={`lpl-ops-seg-btn ${preFilter === k ? 'active' : ''}`}
                        aria-pressed={preFilter === k}
                        onClick={() => setPreFilter(k)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  <input
                    data-testid="ops-pre-search"
                    className="lpl-ops-input lpl-ops-search"
                    type="search"
                    aria-label="搜索品牌、产品或链接"
                    placeholder="搜索产品或链接"
                    value={preSearch}
                    onChange={(e) => setPreSearch(e.target.value)}
                  />
                </div>

                <div className="lpl-ops-toolbar-group">
                  {!readOnly && (
                    <button
                      type="button"
                      className="lpl-ops-btn"
                      data-testid="ops-pre-import-btn"
                      disabled={busy}
                      onClick={() => {
                        setImportMode('merge');
                        setImportModalOpen(true);
                      }}
                    >
                      导入表格
                    </button>
                  )}

                  <Dropdown menu={{ items: preExportMenu }} trigger={['click']} placement="bottomRight">
                    <button
                      type="button"
                      className="lpl-ops-btn"
                      data-testid="ops-pre-export-btn"
                    >
                      <span>导出表格</span>
                      <DownOutlined style={{ fontSize: 10 }} />
                    </button>
                  </Dropdown>

                  {!readOnly && (
                    <button
                      type="button"
                      className="lpl-ops-btn lpl-ops-btn-primary"
                      data-testid="ops-open-tree-drawer"
                      disabled={busy || !preView}
                      onClick={() => openAddProductDrawer()}
                    >
                      + 新增产品
                    </button>
                  )}

                  {!readOnly && (
                    <Dropdown menu={{ items: preMoreMenu }} trigger={['click']} placement="bottomRight">
                      <button
                        type="button"
                        className="lpl-ops-btn"
                        style={{ padding: '0 8px' }}
                        aria-label="更多操作"
                      >
                        <MoreOutlined />
                      </button>
                    </Dropdown>
                  )}
                </div>
              </div>

              {!preView ? (
                <OpsLoadState failed={preFailed && !preLoading} retry={() => void loadPreLinks(cc, industry)} />
              ) : (
                <PreLinksTreeTable
                  key={`${cc}|${industry}`}
                  industry={industry}
                  skus={filteredPreSkus}
                  collectionWeek={preView?.collectionWeek}
                  showAllSpecs={showAllSpecs}
                  platforms={displayPlatforms}
                  savingKey={savingSkuKey}
                  readOnly={readOnly}
                  onJumpToPostHint={(postId, week) => handleJumpToPostHint(postId, week)}
                  onEditSkuAttr={handleEditSkuAttr}
                  onEditCellUrl={handleEditCellUrl}
                  onToggleCellNa={(sku, plat, cell) => void handleToggleCellNa(sku, plat, cell)}
                  onDeleteSku={(sku) => void handleDeleteSku(sku)}
                  onAddPlatform={handleAddPlatform}
                  onOpenAddProduct={openAddProductDrawer}
                />
              )}
            </>
          ) : (
            <>
              {/* 采后确认工具栏 */}
              <div className="lpl-ops-toolbar" data-testid="ops-post-toolbar">
                <div className="lpl-ops-toolbar-group">
                  <OpsCountryFilter
                    testId="ops-post-country-select"
                    label="采后国家筛选"
                    countries={countries}
                    allowAll={isAdmin}
                    value={postCc}
                    onChange={(next) => {
                      setPostCc(next);
                      setPostWeek('');
                      setPostBrand('ALL');
                      setSidePane(null);
                    }}
                  />

                  <OpsListFilter
                    testId="ops-post-week-select"
                    label="采集周期"
                    allLabel="全部周期"
                    items={postSnapshot?.cc === postCc ? postSnapshot.weeks : []}
                    value={postWeek || 'ALL'}
                    onChange={(next) => {
                      setPostWeek(next);
                      setPostBrand('ALL');
                      setSidePane(null);
                    }}
                  />

                  <div className="lpl-ops-seg" data-testid="ops-post-type-seg">
                    {(
                      [
                        ['all', '全部', postView?.counts.all ?? 0],
                        ['需换链', '需换链', postView?.counts['需换链'] ?? 0],
                        ['缺货', '缺货', postView?.counts['缺货'] ?? 0],
                        ['异常价', '异常价', postView?.counts['异常价'] ?? 0],
                      ] as const
                    ).map(([k, lbl, cnt]) => (
                      <button
                        key={k}
                        type="button"
                        className={`lpl-ops-seg-btn ${postType === k ? 'active' : ''}`}
                        aria-pressed={postType === k}
                        onClick={() => setPostType(k)}
                      >
                        {lbl} {cnt}
                      </button>
                    ))}
                  </div>

                  <div className="lpl-ops-seg">
                    <button
                      type="button"
                      data-testid="ops-post-status-todo"
                      className={`lpl-ops-seg-btn ${postStatus === '待确认' ? 'active' : ''}`}
                      aria-pressed={postStatus === '待确认'}
                      onClick={() => {
                        setPostStatus('待确认');
                        setSidePane(null);
                      }}
                    >
                      待确认
                    </button>
                    <button
                      type="button"
                      data-testid="ops-post-status-done"
                      className={`lpl-ops-seg-btn ${postStatus === '已处理' ? 'active' : ''}`}
                      aria-pressed={postStatus === '已处理'}
                      onClick={() => {
                        setPostStatus('已处理');
                        setSidePane(null);
                      }}
                    >
                      已处理
                    </button>
                  </div>

                  <OpsListFilter
                    testId="ops-post-brand-filter"
                    label="采后品牌筛选"
                    allLabel="全部品牌"
                    items={postBrands}
                    value={postBrand}
                    onChange={setPostBrand}
                  />

                  <input
                    data-testid="ops-post-search"
                    className="lpl-ops-input lpl-ops-search"
                    type="search"
                    aria-label="搜索品牌、产品或链接"
                    placeholder="搜索产品或链接"
                    value={postSearch}
                    onChange={(e) => setPostSearch(e.target.value)}
                  />
                </div>

                <div className="lpl-ops-toolbar-group">
                  {!readOnly && (
                    <button
                      type="button"
                      className="lpl-ops-btn"
                      data-testid="ops-post-import-btn"
                      disabled={busy}
                      onClick={() => postUploadRef.current?.click()}
                    >
                      导入采后清单
                    </button>
                  )}

                  <button
                    type="button"
                    className="lpl-ops-btn"
                    onClick={() =>
                      void handleExportFile(
                        exportPostReviewUrl(postCc, postWeek || 'ALL', postStatus),
                        `采后确认清单-${postCc}.xlsx`,
                      )
                    }
                  >
                    导出
                  </button>
                </div>
              </div>

              {!postView ? (
                <OpsLoadState failed={postFailed && !postLoading} retry={() => void loadPostReview(postCc, postWeek, postStatus)} />
              ) : (
                <PostReviewTreeTable
                  drafts={postDrafts}
                  items={filteredPostItems}
                  countries={countries}
                  showCountryCol={postCc === 'ALL'}
                  showWeekCol={postWeek === 'ALL'}
                  showDoneCol={postStatus === '已处理'}
                  activePostId={activePostId}
                  busy={busy}
                  readOnly={readOnly}
                  onOpenSidePane={(item) => {
                    setHighlightedPostId(item.rowId);
                    setSidePane({ source: 'post', item });
                  }}
                  onResolveInline={handleResolvePost}
                />
              )}
            </>
          )}
        </section>

        <div
          className={`lpl-ops-splitter ${draggingSplit ? 'dragging' : ''}`}
          role="slider"
          tabIndex={0}
          aria-label="采集详情栏宽度"
          aria-orientation="horizontal"
          aria-valuemin={currentSplitBounds.min}
          aria-valuemax={currentSplitBounds.max}
          aria-valuenow={currentRightWidth}
          aria-valuetext={`详情栏宽度 ${currentRightWidth} 像素，占工作区 ${Math.round((currentRightWidth / Math.max(1, containerWidth ?? window.innerWidth)) * 100)}%`}
          title="拖动调整左右宽度；方向键步进，Home/End 到边界"
          onKeyDown={handleSplitKeyDown}
          onPointerDown={(event) => {
            if (event.button !== 0 && event.pointerType === 'mouse') return;
            event.preventDefault();
            splitDragRef.current = { pointerId: event.pointerId, startWidth: currentRightWidth };
            setDraggingSplit(true);
            try {
              event.currentTarget.setPointerCapture?.(event.pointerId);
            } catch {
              // 测试环境或已结束指针无需捕获。
            }
          }}
          onPointerMove={(event) => {
            const drag = splitDragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            if (event.pointerType === 'mouse' && event.buttons === 0) {
              finishSplitDrag(event, true);
              return;
            }
            const workspaceRect = workspaceRef.current?.getBoundingClientRect();
            const rightEdge = workspaceRect && workspaceRect.width > 0 ? workspaceRect.right : window.innerWidth;
            setRightWidth(clampSplitWidth(rightEdge - event.clientX, containerWidth));
          }}
          onPointerUp={(event) => finishSplitDrag(event, true)}
          onPointerCancel={(event) => finishSplitDrag(event, false)}
          onLostPointerCapture={(event) => finishSplitDrag(event, false)}
        />

        {sidePane && (
          <WebSidePane
            postDrafts={postDrafts}
            target={sidePane}
            platforms={displayPlatforms}
            busy={busy}
            readOnly={readOnly}
            width={rightWidth == null ? null : clampSplitWidth(rightWidth, containerWidth)}
            onClose={() => setSidePane(null)}
            onSavePre={handleSavePreFromSidePane}
            onResolvePost={handleResolvePost}
            onJumpToPostFromPre={(postId, week) => handleJumpToPostHint(postId, week)}
          />
        )}
      </div>

      {/* 新增产品抽屉（优先从公共产品树选择，找不到可直接发起新增，无审核流） */}
      {(() => {
        const preScopeReady = Boolean(preView && preView.cc === cc && preView.industry === industry);
        return (
          <ProductTreeDrawer
            open={treeDrawerOpen}
            dataReady={preScopeReady}
            initialProduct={initialProduct}
            existingSkus={allPreSkus}
            cc={cc}
            countryName={currentCountryName}
            industry={industry}
            publicTree={preScopeReady && preView ? preView.publicTree : []}
            busy={busy}
            onClose={() => setTreeDrawerOpen(false)}
            onAddFromTree={handleAddFromTree}
            onCreateProduct={handleCreateProduct}
          />
        );
      })()}

      {/* 导入表格编辑弹窗（支持增量合并 / 整表替换） */}
      <Modal
        open={importModalOpen}
        onCancel={() => setImportModalOpen(false)}
        width={500}
        destroyOnHidden
        title={`更新链接 · ${currentCountryName}`}
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <button
              type="button"
              className="lpl-ops-btn-link"
              onClick={() =>
                void handleExportFile(
                  exportPreLinksUrl(cc, industry, 'maintenance'),
                  `${currentCountryName}-${industry}-链接清单.xlsx`,
                )
              }
            >
              下载{industry}链接维护表
            </button>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="lpl-ops-btn" onClick={() => setImportModalOpen(false)}>
                取消
              </button>
              <button
                type="button"
                data-testid="ops-import-pick-file-btn"
                className="lpl-ops-btn lpl-ops-btn-primary"
                disabled={busy}
                onClick={() => preUploadRef.current?.click()}
              >
                {importMode === 'replace' ? '选择文件并覆盖' : '选择 Excel 更新'}
              </button>
            </div>
          </div>
        }
      >
        <div className="lpl-ops-import-modal" data-testid="ops-import-modal">
          <div style={{ fontSize: 12, color: 'var(--pl-body)', lineHeight: '19px' }}>
            每个渠道只填一个链接。导入时只更新本国改过的网址，留空保留原值，填“清空”移除链接。
          </div>

          <details
            className="lpl-ops-import-options"
            onToggle={(event) => { if (!event.currentTarget.open) setImportMode('merge'); }}
          >
            <summary>其他表格的导入方式</summary>
            <label
              className={`lpl-ops-mode-card ${importMode === 'merge' ? 'active' : ''}`}
              data-testid="ops-import-mode-merge"
            >
              <input
                type="radio"
                name="ops-import-mode"
                checked={importMode === 'merge'}
                onChange={() => setImportMode('merge')}
              />
              <div>
                <div className="lpl-ops-mode-title">增量更新与补充</div>
                <div className="lpl-ops-mode-desc">
                  原采集表支持更新网址和明确标为无售的渠道。
                </div>
              </div>
            </label>

            <label
              className={`lpl-ops-mode-card ${importMode === 'replace' ? 'active' : ''}`}
              data-testid="ops-import-mode-replace"
            >
              <input
                type="radio"
                name="ops-import-mode"
                checked={importMode === 'replace'}
                onChange={() => setImportMode('replace')}
              />
              <div>
                <div className="lpl-ops-mode-title">按表格覆盖替换对应产业清单</div>
                <div className="lpl-ops-mode-desc">
                  只适用于本国完整采集表。文件里缺少的型号和渠道将被删除。
                </div>
              </div>
            </label>
          </details>
        </div>
      </Modal>

      {/* 外部采集合作方对接方案弹窗 */}
      <PartnerSpecModal
        open={partnerSpecOpen}
        countryLabel={currentCountryName}
        industry={industry}
        onClose={() => setPartnerSpecOpen(false)}
        onExportSamplePre={() =>
          void handleExportFile(
            exportPreLinksUrl(cc, industry, 'all'),
            `${currentCountryName}-全产业产品与链接.xlsx`,
          )
        }
      />
    </div>
  );
}
