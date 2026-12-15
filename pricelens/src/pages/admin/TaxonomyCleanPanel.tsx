// ============================================================
// 数据管理台 · 产品树明细编辑与系列整理工作台（2026-12-14 树形统一版）：
//  · 将原割裂的「型号明细 / 系列整理」两页签统一为自然的三级交互树：
//    Level 0 品牌 → Level 1 系列（含未指定系列）→ Level 2 型号明细；
//  · 支持三态勾选联动（品牌 / 系列 / 型号），跨系列勾选自动提示一键「批量设 / 并系列」；
//  · 系列节点行内直接支持「编辑 / 合并」（重命名、选已有系列合并、跨品牌迁移、清空）与「清空」；
//  · 型号叶节点支持单行编辑（品牌 / 型号 / 系列 / 传播名 / 上一代 / 规格归并）、级联删除、批量合并；
//  · 所有写入前自动备份，顶部展示影响明细并支持一键「撤销上次操作」（restoreBackup）。
// ============================================================
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Alert,
  App,
  AutoComplete,
  Button,
  Checkbox,
  Collapse,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Spin,
  Tooltip,
} from 'antd';
import {
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  MergeCellsOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import {
  apiErrorText,
  applySpecGovernance,
  applyTaxonomyGovernance,
  fetchTaxonomySplitsScan,
  refreshNote,
  refreshPack,
  restoreBackup,
  type TaxonomyGovernanceApplyPayload,
  type TaxonomyGovernanceApplyResult,
  type TaxonomyModelCatalogItem,
  type TaxonomyModelTarget,
  type TaxonomyScanResult,
  type TaxonomySeriesItem,
} from '../../data/adminApi';
import { isServiceMode } from '../../data/serviceMode';
import BrandDot, { brandLabelOf } from '../../components/BrandMark';
import { color, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { ADMIN_INDUSTRIES } from './adminIndustries';
import { CanonicalSeriesSelect } from './CanonicalFieldControls';
import { StaticNotice, StatusTag, adminFont, formatInt, numStyle, weekLabel } from './adminUi';

export interface TaxonomyCleanPanelProps {
  canEdit: boolean;
  defaultIndustry?: string;
  reloadToken?: number;
  onMutated?: (opts?: { refreshed?: boolean }) => void | Promise<void>;
}

interface LastApplyBanner {
  backupId: string;
  message: string;
  updatedTables: Record<string, number>;
  totalChangedRows: number;
  published: boolean;
}

interface TreeSeriesNode {
  key: string;
  industry: string;
  brand: string;
  series: string;
  models: TaxonomyModelCatalogItem[];
  catalogEntry: TaxonomySeriesItem | null;
  displayModelCount: number;
}

interface TreeBrandNode {
  key: string;
  industry: string;
  brand: string;
  seriesNodes: TreeSeriesNode[];
  allModels: TaxonomyModelCatalogItem[];
  namedSeriesCount: number;
  unassignedModelCount: number;
  totalModelCount: number;
}

const UNASSIGNED_FILTER = '__UNASSIGNED__';
const AUTO_EXPAND_MODEL_LIMIT = 150;

const modelRowKey = (m: Pick<TaxonomyModelCatalogItem, 'industry' | 'brand' | 'model'>): string =>
  `${m.industry}\u001f${m.brand}\u001f${m.model}`;

const formatUsd = (v: number | null): string => (v == null ? '—' : `$${formatInt(Math.round(v))}`);

const weekRangeLabel = (wMin: string, wMax: string): string => {
  if (!wMin && !wMax) return '—';
  if (!wMin || wMin === wMax) return weekLabel(wMax || wMin);
  return `${weekLabel(wMin)}–${weekLabel(wMax)}`;
};

const cardStyle: CSSProperties = {
  background: color.canvas,
  border: `1px solid ${color.hairline}`,
  borderRadius: radius.card,
  padding: `${space.sm}px ${space.md}px`,
};

const tableHeaderCellStyle: CSSProperties = {
  textAlign: 'left',
  padding: '8px 10px',
  fontSize: adminFont.note,
  fontWeight: 600,
  color: color.mute,
  borderBottom: `1px solid ${color.hairline}`,
  background: color.canvasSoft,
  whiteSpace: 'nowrap',
};

const tableCellStyle: CSSProperties = {
  padding: '7px 10px',
  fontSize: adminFont.body,
  borderBottom: `1px solid ${color.hairline}`,
  verticalAlign: 'top',
};

const chevronBtnStyle: CSSProperties = {
  width: 18,
  height: 18,
  border: 'none',
  background: 'transparent',
  padding: 0,
  color: color.mute,
  cursor: 'pointer',
  display: 'inline-grid',
  placeItems: 'center',
  flexShrink: 0,
  borderRadius: radius.control,
};

const fieldLabelStyle: CSSProperties = {
  fontSize: adminFont.note,
  color: color.mute,
  marginBottom: 4,
};

function impactSummaryOf(models: readonly TaxonomyModelCatalogItem[]): {
  total: number;
  byTable: { name: string; count: number }[];
} {
  const sums: { name: string; count: number }[] = [
    { name: '产品树', count: models.reduce((s, m) => s + m.treeRows, 0) },
    { name: '看板价格表', count: models.reduce((s, m) => s + m.dashRows, 0) },
    { name: '价格主表', count: models.reduce((s, m) => s + m.rawRows, 0) },
    { name: '对标表', count: models.reduce((s, m) => s + m.benchRows, 0) },
    { name: '国家产业默认呈现', count: models.reduce((s, m) => s + m.defaultRows, 0) },
    { name: '链接运营表', count: models.reduce((s, m) => s + m.linkRows, 0) },
    { name: '销量表', count: models.reduce((s, m) => s + m.salesRows, 0) },
    { name: '补采任务', count: models.reduce((s, m) => s + m.taskRows, 0) },
  ];
  const nonZero = sums.filter((x) => x.count > 0);
  return {
    total: nonZero.reduce((s, x) => s + x.count, 0),
    byTable: nonZero,
  };
}

function seriesItemFromNode(node: TreeSeriesNode): TaxonomySeriesItem {
  if (node.catalogEntry) {
    const mergedModels = [...new Set([...node.models.map((m) => m.model), ...node.catalogEntry.models])];
    return {
      ...node.catalogEntry,
      modelCount: Math.max(node.displayModelCount, mergedModels.length),
      models: mergedModels,
    };
  }
  return {
    industry: node.industry,
    brand: node.brand,
    series: node.series,
    modelCount: node.displayModelCount,
    models: node.models.map((m) => m.model),
    rowCount: node.models.reduce((s, m) => s + m.treeRows, 0),
  };
}

export default function TaxonomyCleanPanel({
  canEdit,
  defaultIndustry = '',
  reloadToken = 0,
  onMutated,
}: TaxonomyCleanPanelProps): ReactNode {
  const { message } = App.useApp();
  const service = isServiceMode();

  const [industry, setIndustry] = useState<string>(defaultIndustry);
  const [brand, setBrand] = useState<string>('');
  const [seriesFilter, setSeriesFilter] = useState<string>('');
  const [searchInput, setSearchInput] = useState<string>('');
  const [query, setQuery] = useState<string>('');

  const [scan, setScan] = useState<TaxonomyScanResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [undoBusy, setUndoBusy] = useState(false);
  const mutationBusyRef = useRef(false);
  const [lastBanner, setLastBanner] = useState<LastApplyBanner | null>(null);

  // 树展开/收起手动覆盖表（key -> boolean；检索或切换筛选时自动清空覆盖以应用默认/自动展开）
  const [brandExpandMap, setBrandExpandMap] = useState<Record<string, boolean>>({});
  const [seriesExpandMap, setSeriesExpandMap] = useState<Record<string, boolean>>({});

  // 统一型号勾选态（品牌与系列三态勾选框直接联动其下全部型号）
  const [selectedModelKeys, setSelectedModelKeys] = useState<Set<string>>(() => new Set());

  // 弹窗：编辑型号
  const [editModal, setEditModal] = useState<{
    item: TaxonomyModelCatalogItem;
    targetBrand: string;
    targetModel: string;
    targetSeries: string;
    marketingName: string;
    prevGen: string;
    specFromIdx: number;
    specToIdx: number;
    specBusy: boolean;
  } | null>(null);

  // 弹窗：删除型号（单条或批量）
  const [deleteModal, setDeleteModal] = useState<TaxonomyModelCatalogItem[] | null>(null);

  // 弹窗：批量设 / 并系列
  const [batchSeriesModal, setBatchSeriesModal] = useState<{
    items: TaxonomyModelCatalogItem[];
    targetSeries: string;
  } | null>(null);

  // 弹窗：手动合并所选型号
  const [mergeModelsModal, setMergeModelsModal] = useState<{
    items: TaxonomyModelCatalogItem[];
    targetKey: string;
    customTargetModel: string;
    targetSeries: string;
  } | null>(null);

  // 弹窗：编辑 / 合并单个系列
  const [seriesEditModal, setSeriesEditModal] = useState<{
    item: TaxonomySeriesItem;
    targetBrand: string;
    targetSeries: string;
    clearSeries: boolean;
  } | null>(null);

  // 防抖搜索
  useEffect(() => {
    const t = setTimeout(() => setQuery(searchInput.trim()), 200);
    return () => clearTimeout(t);
  }, [searchInput]);

  // 切换产业 / 品牌 / 系列筛选 / 搜索词时复位手动折叠覆盖，确保搜索与筛选命中的分支自动展开
  useEffect(() => {
    setBrandExpandMap({});
    setSeriesExpandMap({});
  }, [industry, brand, seriesFilter, query]);

  const loadSeqRef = useRef(0);
  const loadScan = useCallback(async () => {
    if (!service) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchTaxonomySplitsScan({
        industry: industry || undefined,
        brand: brand || undefined,
        q: query || undefined,
      });
      if (seq !== loadSeqRef.current) return;
      setScan(res);
      setSelectedModelKeys((prev) => {
        if (!prev.size) return prev;
        const valid = new Set((res.modelCatalog ?? []).map(modelRowKey));
        const next = new Set([...prev].filter((k) => valid.has(k)));
        return next.size === prev.size ? prev : next;
      });
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setError(apiErrorText(e));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [service, industry, brand, query]);

  useEffect(() => {
    void loadScan();
    return () => {
      loadSeqRef.current += 1;
    };
  }, [loadScan, reloadToken]);

  const modelCatalog = useMemo(() => scan?.modelCatalog ?? [], [scan]);
  const seriesCatalog = useMemo(() => scan?.seriesCatalog ?? [], [scan]);

  const industryOptions = useMemo(() => {
    const fromScan = scan?.industries ?? [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const x of [...ADMIN_INDUSTRIES, ...fromScan]) {
      if (x && !seen.has(x)) {
        seen.add(x);
        out.push(x);
      }
    }
    return [{ value: '', label: '全部产业' }, ...out.map((x) => ({ value: x, label: x }))];
  }, [scan]);

  const brandOptions = useMemo(() => {
    const list = scan?.brands ?? [];
    return [
      { value: '', label: '全部品牌' },
      ...list.map((b) => ({ value: b, label: brandLabelOf(b) })),
    ];
  }, [scan]);

  const knownBrandAutoOptions = useMemo(() => {
    const set = new Set<string>(scan?.brands ?? []);
    for (const m of modelCatalog) if (m.brand) set.add(m.brand);
    for (const s of seriesCatalog) if (s.brand) set.add(s.brand);
    return [...set]
      .sort((a, b) => a.localeCompare(b, 'en'))
      .map((b) => {
        const lbl = brandLabelOf(b);
        return { value: b, label: lbl && lbl !== b ? `${lbl} (${b})` : b };
      });
  }, [scan, modelCatalog, seriesCatalog]);

  const seriesFilterOptions = useMemo(() => {
    const named = new Set<string>();
    let hasUnassigned = false;
    for (const m of modelCatalog) {
      if (m.series) named.add(m.series);
      else hasUnassigned = true;
    }
    for (const s of seriesCatalog) {
      if (s.series) named.add(s.series);
      else hasUnassigned = true;
    }
    const opts: { value: string; label: string }[] = [{ value: '', label: '全部系列' }];
    if (hasUnassigned) opts.push({ value: UNASSIGNED_FILTER, label: '未指定系列' });
    for (const s of [...named].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
      opts.push({ value: s, label: s });
    }
    return opts;
  }, [modelCatalog, seriesCatalog]);

  const filteredModels = useMemo(() => {
    if (!seriesFilter) return modelCatalog;
    if (seriesFilter === UNASSIGNED_FILTER) return modelCatalog.filter((m) => !m.series);
    return modelCatalog.filter((m) => m.series === seriesFilter);
  }, [modelCatalog, seriesFilter]);

  const filteredSeriesCatalog = useMemo(() => {
    if (!seriesFilter) return seriesCatalog;
    if (seriesFilter === UNASSIGNED_FILTER) return seriesCatalog.filter((s) => !s.series);
    return seriesCatalog.filter((s) => s.series === seriesFilter);
  }, [seriesCatalog, seriesFilter]);

  // 统一三级树：品牌 (Level 0) → 系列 [含未指定系列] (Level 1) → 型号明细 (Level 2)
  const treeBrands = useMemo<TreeBrandNode[]>(() => {
    const brandMap = new Map<
      string,
      {
        key: string;
        industry: string;
        brand: string;
        seriesMap: Map<
          string,
          {
            key: string;
            industry: string;
            brand: string;
            series: string;
            models: TaxonomyModelCatalogItem[];
            catalogEntry: TaxonomySeriesItem | null;
          }
        >;
      }
    >();

    const ensureBrand = (ind: string, br: string) => {
      const bk = `${ind}\u001f${br}`;
      let b = brandMap.get(bk);
      if (!b) {
        b = { key: bk, industry: ind, brand: br, seriesMap: new Map() };
        brandMap.set(bk, b);
      }
      return b;
    };

    const ensureSeries = (ind: string, br: string, ser: string) => {
      const b = ensureBrand(ind, br);
      const sk = `${ind}\u001f${br}\u001f${ser}`;
      let s = b.seriesMap.get(sk);
      if (!s) {
        s = { key: sk, industry: ind, brand: br, series: ser, models: [], catalogEntry: null };
        b.seriesMap.set(sk, s);
      }
      return s;
    };

    for (const m of filteredModels) {
      const s = ensureSeries(m.industry, m.brand, m.series ?? '');
      s.models.push(m);
    }

    for (const cat of filteredSeriesCatalog) {
      const s = ensureSeries(cat.industry, cat.brand, cat.series ?? '');
      s.catalogEntry = cat;
    }

    const industryRank = (ind: string): number => {
      const idx = ADMIN_INDUSTRIES.indexOf(ind as (typeof ADMIN_INDUSTRIES)[number]);
      return idx >= 0 ? idx : 999;
    };

    const out: TreeBrandNode[] = [];
    for (const b of brandMap.values()) {
      const seriesNodes: TreeSeriesNode[] = [...b.seriesMap.values()]
        .map((s) => {
          const sortedModels = [...s.models].sort((a, bItem) =>
            a.model.localeCompare(bItem.model, 'en', { numeric: true }),
          );
          const displayModelCount =
            sortedModels.length > 0 ? sortedModels.length : (s.catalogEntry?.modelCount ?? 0);
          return {
            key: s.key,
            industry: s.industry,
            brand: s.brand,
            series: s.series,
            models: sortedModels,
            catalogEntry: s.catalogEntry,
            displayModelCount,
          };
        })
        .sort((a, bSer) => {
          const aUn = a.series ? 0 : 1;
          const bUn = bSer.series ? 0 : 1;
          if (aUn !== bUn) return aUn - bUn;
          return a.series.localeCompare(bSer.series, 'en', { numeric: true });
        });

      const allModels = seriesNodes.flatMap((s) => s.models);
      const namedSeriesCount = seriesNodes.filter((s) => Boolean(s.series)).length;
      const unassignedModelCount = seriesNodes
        .filter((s) => !s.series)
        .reduce((sum, s) => sum + s.displayModelCount, 0);
      const totalModelCount = seriesNodes.reduce((sum, s) => sum + s.displayModelCount, 0);

      out.push({
        key: b.key,
        industry: b.industry,
        brand: b.brand,
        seriesNodes,
        allModels,
        namedSeriesCount,
        unassignedModelCount,
        totalModelCount,
      });
    }

    return out.sort(
      (a, b) =>
        industryRank(a.industry) - industryRank(b.industry) ||
        a.industry.localeCompare(b.industry) ||
        a.brand.localeCompare(b.brand, 'en'),
    );
  }, [filteredModels, filteredSeriesCatalog]);

  const uniqueIndustryCount = useMemo(
    () => new Set(treeBrands.map((b) => b.industry)).size,
    [treeBrands],
  );

  // 单产业、或型号总数 <= 150、或存在搜索/系列筛选时默认展开品牌层
  const defaultBrandExpanded = useMemo(
    () =>
      Boolean(industry) ||
      uniqueIndustryCount <= 1 ||
      filteredModels.length <= AUTO_EXPAND_MODEL_LIMIT ||
      Boolean(query) ||
      Boolean(seriesFilter),
    [industry, uniqueIndustryCount, filteredModels.length, query, seriesFilter],
  );

  const isBrandExpanded = useCallback(
    (brandKey: string): boolean => brandExpandMap[brandKey] ?? defaultBrandExpanded,
    [brandExpandMap, defaultBrandExpanded],
  );

  const isSeriesExpanded = useCallback(
    (seriesKey: string): boolean => seriesExpandMap[seriesKey] ?? true,
    [seriesExpandMap],
  );

  const toggleBrandExpand = useCallback(
    (brandKey: string): void => {
      setBrandExpandMap((prev) => ({
        ...prev,
        [brandKey]: !(prev[brandKey] ?? defaultBrandExpanded),
      }));
    },
    [defaultBrandExpanded],
  );

  const toggleSeriesExpand = useCallback((seriesKey: string): void => {
    setSeriesExpandMap((prev) => ({
      ...prev,
      [seriesKey]: !(prev[seriesKey] ?? true),
    }));
  }, []);

  const handleExpandAll = useCallback((): void => {
    const nextBrands: Record<string, boolean> = {};
    const nextSeries: Record<string, boolean> = {};
    for (const b of treeBrands) {
      nextBrands[b.key] = true;
      for (const s of b.seriesNodes) nextSeries[s.key] = true;
    }
    setBrandExpandMap(nextBrands);
    setSeriesExpandMap(nextSeries);
  }, [treeBrands]);

  const handleCollapseAll = useCallback((): void => {
    const nextBrands: Record<string, boolean> = {};
    for (const b of treeBrands) nextBrands[b.key] = false;
    setBrandExpandMap(nextBrands);
    setSeriesExpandMap({});
  }, [treeBrands]);

  const visibleSummary = useMemo(() => {
    let namedSeries = 0;
    let unassignedModels = 0;
    for (const b of treeBrands) {
      namedSeries += b.namedSeriesCount;
      unassignedModels += b.unassignedModelCount;
    }
    return {
      totalModels: filteredModels.length,
      namedSeries,
      unassignedModels,
    };
  }, [treeBrands, filteredModels.length]);

  const selectedModels = useMemo(
    () => filteredModels.filter((m) => selectedModelKeys.has(modelRowKey(m))),
    [filteredModels, selectedModelKeys],
  );

  // 若勾选的型号处于同一「产业 × 品牌」且横跨 >=2 个有名系列，提示可直接点「批量设 / 并系列」合并
  const selectedSeriesMergeHint = useMemo(() => {
    if (selectedModels.length < 2) return null;
    const scopes = new Set(selectedModels.map((m) => `${m.industry}\u001f${m.brand}`));
    if (scopes.size !== 1) return null;
    const namedSeries = new Set(selectedModels.map((m) => m.series).filter(Boolean));
    if (namedSeries.size < 2) return null;
    return {
      count: namedSeries.size,
      seriesList: [...namedSeries],
    };
  }, [selectedModels]);

  const canMergeSelectedModels = useMemo(() => {
    if (selectedModels.length < 2) return false;
    const inds = new Set(selectedModels.map((m) => m.industry));
    return inds.size === 1;
  }, [selectedModels]);

  const namedModelsInScope = useMemo(
    () => filteredModels.filter((m) => Boolean(m.series)),
    [filteredModels],
  );

  // 辅助：列出某产业 / 品牌下全部已知系列名（供 CanonicalSeriesSelect 候选）
  const knownSeriesFor = useCallback(
    (ind?: string, br?: string): string[] => {
      const set = new Set<string>();
      for (const s of seriesCatalog) {
        if (ind && s.industry !== ind) continue;
        if (br && s.brand !== br) continue;
        if (s.series) set.add(s.series);
      }
      for (const m of modelCatalog) {
        if (ind && m.industry !== ind) continue;
        if (br && m.brand !== br) continue;
        if (m.series) set.add(m.series);
      }
      return [...set].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    },
    [seriesCatalog, modelCatalog],
  );

  // 辅助：编辑型号弹窗内「上一代产品」候选（同产业 × 目标品牌下已有型号，排除自身）
  const prevGenOptions = useMemo(() => {
    if (!editModal) return [];
    const ind = editModal.item.industry;
    const br = editModal.targetBrand.trim() || editModal.item.brand;
    const selfModel = editModal.item.model;
    const dstModel = editModal.targetModel.trim();
    const map = new Map<string, string>();
    for (const m of modelCatalog) {
      if (m.industry === ind && m.brand === br && m.model !== selfModel && m.model !== dstModel) {
        map.set(m.model, m.marketingName);
      }
    }
    for (const s of seriesCatalog) {
      if (s.industry === ind && s.brand === br) {
        for (const mod of s.models) {
          if (mod && mod !== selfModel && mod !== dstModel && !map.has(mod)) {
            map.set(mod, '');
          }
        }
      }
    }
    return [...map.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true }))
      .map(([mod, mkt]) => ({
        value: mod,
        label: mkt && mkt !== mod ? `${mod}（${mkt}）` : mod,
      }));
  }, [editModal, modelCatalog, seriesCatalog]);

  const toggleModelsSelection = useCallback((models: readonly TaxonomyModelCatalogItem[], checked: boolean): void => {
    setSelectedModelKeys((prev) => {
      const next = new Set(prev);
      for (const m of models) {
        const k = modelRowKey(m);
        if (checked) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  }, []);

  // 统一执行治理接口 + 刷新数据包 + 写入撤销横幅
  const runApply = useCallback(
    async (payload: TaxonomyGovernanceApplyPayload): Promise<TaxonomyGovernanceApplyResult | null> => {
      if (mutationBusyRef.current) return null;
      mutationBusyRef.current = true;
      setBusy(true);
      try {
        const res = await applyTaxonomyGovernance({
          ...payload,
          ...(scan?.tablesVersion ? { expectedVersion: scan.tablesVersion } : {}),
        });
        if (res.totalChangedRows > 0 && res.backupId) {
          setLastBanner({
            backupId: res.backupId,
            message: res.message,
            updatedTables: res.updatedTables,
            totalChangedRows: res.totalChangedRows,
            published: res.published,
          });
        }
        const refreshed = await refreshPack();
        if (refreshed.ok) {
          message.success(res.message);
        } else {
          message.warning(`${res.message}${refreshNote(refreshed)}`);
        }
        await loadScan();
        await onMutated?.({ refreshed: refreshed.ok });
        return res;
      } catch (e) {
        message.error(apiErrorText(e));
        return null;
      } finally {
        mutationBusyRef.current = false;
        setBusy(false);
      }
    },
    [scan, loadScan, onMutated, message],
  );

  const handleUndo = useCallback(async () => {
    if (!lastBanner?.backupId || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    setUndoBusy(true);
    try {
      await restoreBackup(lastBanner.backupId);
      const refreshed = await refreshPack();
      if (refreshed.ok) {
        message.success('已撤销上次操作并恢复受影响的关联表');
      } else {
        message.warning(`已撤销上次操作${refreshNote(refreshed)}`);
      }
      setLastBanner(null);
      await loadScan();
      await onMutated?.({ refreshed: refreshed.ok });
    } catch (e) {
      message.error(`撤销失败：${apiErrorText(e)}`);
    } finally {
      mutationBusyRef.current = false;
      setUndoBusy(false);
    }
  }, [lastBanner, loadScan, onMutated, message]);

  const handleOpenEditModel = (item: TaxonomyModelCatalogItem): void => {
    setEditModal({
      item,
      targetBrand: item.brand,
      targetModel: item.model,
      targetSeries: item.series,
      marketingName: item.marketingName,
      prevGen: item.prevGen,
      specFromIdx: item.configs.length >= 2 ? 1 : 0,
      specToIdx: 0,
      specBusy: false,
    });
  };

  const handleSubmitEditModel = async (): Promise<void> => {
    if (!editModal) return;
    const dstBrand = editModal.targetBrand.trim();
    const dstModel = editModal.targetModel.trim();
    if (!dstBrand || !dstModel) {
      message.warning('目标品牌与目标型号不能为空');
      return;
    }
    const res = await runApply({
      action: 'edit_model',
      industry: editModal.item.industry,
      brand: editModal.item.brand,
      model: editModal.item.model,
      targetBrand: dstBrand,
      targetModel: dstModel,
      targetSeries: editModal.targetSeries.trim(),
      marketingName: editModal.marketingName.trim(),
      prevGen: editModal.prevGen.trim(),
    });
    if (res) setEditModal(null);
  };

  const handleMergeModelSpec = async (): Promise<void> => {
    if (!editModal || mutationBusyRef.current) return;
    const { item, specFromIdx, specToIdx } = editModal;
    const fromCfg = item.configs[specFromIdx];
    const toCfg = item.configs[specToIdx];
    if (!fromCfg || !toCfg || specFromIdx === specToIdx) {
      message.warning('请选择两个不同的规格');
      return;
    }
    mutationBusyRef.current = true;
    setEditModal((cur) => (cur ? { ...cur, specBusy: true } : cur));
    try {
      const res = await applySpecGovernance({
        action: 'merge_spec',
        industry: item.industry,
        brand: item.brand,
        model: item.model,
        fromSpec: fromCfg.spec,
        toSpec: toCfg.spec,
      });
      if (res.backupId) {
        setLastBanner({
          backupId: res.backupId,
          message: res.message,
          updatedTables: { 规格合并: res.updatedRows },
          totalChangedRows: res.updatedRows,
          published: true,
        });
      }
      const refreshed = await refreshPack();
      message.success(refreshed.ok ? res.message : `${res.message}${refreshNote(refreshed)}`);
      setEditModal(null);
      await loadScan();
      await onMutated?.({ refreshed: refreshed.ok });
    } catch (e) {
      message.error(apiErrorText(e));
      setEditModal((cur) => (cur ? { ...cur, specBusy: false } : cur));
    } finally {
      mutationBusyRef.current = false;
    }
  };

  const handleConfirmDeleteModels = async (): Promise<void> => {
    if (!deleteModal?.length) return;
    const targets: TaxonomyModelTarget[] = deleteModal.map((m) => ({
      industry: m.industry,
      brand: m.brand,
      model: m.model,
    }));
    const res = await runApply({ action: 'delete_models', models: targets });
    if (res) {
      setDeleteModal(null);
      setSelectedModelKeys(new Set());
    }
  };

  const handleOpenBatchSeries = (): void => {
    if (!selectedModels.length) return;
    const seriesCounts = new Map<string, number>();
    for (const m of selectedModels) {
      if (m.series) seriesCounts.set(m.series, (seriesCounts.get(m.series) ?? 0) + 1);
    }
    const topSeries =
      [...seriesCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'))[0]?.[0] ?? '';
    setBatchSeriesModal({
      items: selectedModels,
      targetSeries: topSeries,
    });
  };

  const handleConfirmBatchSeries = async (): Promise<void> => {
    if (!batchSeriesModal?.items.length) return;
    const targetSeries = batchSeriesModal.targetSeries.trim();
    if (!targetSeries) {
      message.warning('请选择或输入目标系列（若需清空，请点击「设为不指定系列」）');
      return;
    }
    const targets: TaxonomyModelTarget[] = batchSeriesModal.items.map((m) => ({
      industry: m.industry,
      brand: m.brand,
      model: m.model,
    }));
    const res = await runApply({ action: 'batch_set_series', targetSeries, models: targets });
    if (res) {
      setBatchSeriesModal(null);
      setSelectedModelKeys(new Set());
    }
  };

  const handleBatchClearSelectedSeries = async (items: readonly TaxonomyModelCatalogItem[]): Promise<void> => {
    if (!items.length) return;
    const targets: TaxonomyModelTarget[] = items.map((m) => ({
      industry: m.industry,
      brand: m.brand,
      model: m.model,
    }));
    const res = await runApply({ action: 'batch_set_series', targetSeries: '', models: targets });
    if (res) setSelectedModelKeys(new Set());
  };

  const handleOpenMergeModels = (): void => {
    if (!canMergeSelectedModels) return;
    const sorted = [...selectedModels].sort((a, b) => b.dashRows - a.dashRows || b.treeRows - a.treeRows);
    const preferred = sorted[0];
    setMergeModelsModal({
      items: sorted,
      targetKey: modelRowKey(preferred),
      customTargetModel: preferred.model,
      targetSeries: preferred.series,
    });
  };

  const handleConfirmMergeModels = async (): Promise<void> => {
    if (!mergeModelsModal) return;
    const targetItem =
      mergeModelsModal.items.find((x) => modelRowKey(x) === mergeModelsModal.targetKey) ?? mergeModelsModal.items[0];
    const finalModel = mergeModelsModal.customTargetModel.trim() || targetItem.model;
    const targetBrand = targetItem.brand;
    const targetSeries = mergeModelsModal.targetSeries.trim();
    const actions = mergeModelsModal.items
      .filter((x) => !(x.brand === targetBrand && x.model === finalModel))
      .map((x) => ({
        action: 'merge_models' as const,
        industry: x.industry,
        brand: x.brand,
        sourceModel: x.model,
        targetBrand,
        targetModel: finalModel,
        ...(targetSeries ? { targetSeries } : {}),
      }));
    if (!actions.length) {
      message.info('源型号与目标型号一致，无需合并');
      return;
    }
    const payload: TaxonomyGovernanceApplyPayload =
      actions.length === 1 ? actions[0] : { action: 'batch', actions };
    const res = await runApply(payload);
    if (res) {
      setMergeModelsModal(null);
      setSelectedModelKeys(new Set());
    }
  };

  const handleOpenEditSeries = (seriesNode: TreeSeriesNode): void => {
    const item = seriesItemFromNode(seriesNode);
    setSeriesEditModal({
      item,
      targetBrand: item.brand,
      targetSeries: item.series,
      clearSeries: false,
    });
  };

  const handleConfirmEditSeries = async (): Promise<void> => {
    if (!seriesEditModal) return;
    const { item, targetBrand, targetSeries, clearSeries } = seriesEditModal;
    const dstBrand = targetBrand.trim();
    if (!dstBrand) {
      message.warning('目标品牌不能为空');
      return;
    }
    if (clearSeries && !item.series) {
      message.warning('当前已为未指定系列，请取消勾选并选择或输入目标系列');
      return;
    }
    const dstSeries = clearSeries ? '' : targetSeries.trim();
    if (!clearSeries && !dstSeries) {
      message.warning('请选择或输入目标系列，或勾选「清空为不指定系列」');
      return;
    }
    const res = await runApply({
      action: 'merge_series',
      industry: item.industry,
      brand: item.brand,
      sourceSeries: [item.series],
      targetBrand: dstBrand,
      targetSeries: dstSeries,
      ...(clearSeries ? { clearSeries: true } : {}),
    });
    if (res) setSeriesEditModal(null);
  };

  const allVisibleChecked = filteredModels.length > 0 && selectedModels.length === filteredModels.length;
  const someVisibleChecked = selectedModels.length > 0 && selectedModels.length < filteredModels.length;

  if (!service) {
    return (
      <div className="lpl-admin-content-pad">
        <StaticNotice />
      </div>
    );
  }

  // 编辑弹窗内检查目标型号是否已存在（用于合并提示）
  const editWillRename =
    !!editModal &&
    (editModal.targetBrand.trim() !== editModal.item.brand || editModal.targetModel.trim() !== editModal.item.model);
  const editTargetExists =
    !!editModal &&
    editWillRename &&
    modelCatalog.some(
      (m) =>
        m.industry === editModal.item.industry &&
        m.brand === editModal.targetBrand.trim() &&
        m.model === editModal.targetModel.trim(),
    );

  // 编辑系列弹窗内检查目标系列是否已存在（用于合并提示）
  const seriesEditTargetExisting =
    !!seriesEditModal &&
    !seriesEditModal.clearSeries &&
    Boolean(seriesEditModal.targetSeries.trim()) &&
    (seriesEditModal.targetBrand.trim() !== seriesEditModal.item.brand ||
      seriesEditModal.targetSeries.trim() !== seriesEditModal.item.series) &&
    knownSeriesFor(seriesEditModal.item.industry, seriesEditModal.targetBrand.trim()).includes(
      seriesEditModal.targetSeries.trim(),
    );

  return (
    <div
      data-testid="taxonomy-clean-panel"
      className="lpl-admin-content-pad"
      style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}
    >
      {/* 顶部筛选与树操作栏 */}
      <div
        style={{
          ...cardStyle,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: space.sm,
        }}
      >
        <Space size={space.xs} wrap>
          <Select
            size="small"
            aria-label="筛选产业"
            data-testid="taxonomy-industry-filter"
            value={industry}
            onChange={(v) => {
              setIndustry(v);
              setBrand('');
              setSeriesFilter('');
              setSelectedModelKeys(new Set());
            }}
            options={industryOptions}
            style={{ width: 116 }}
          />
          <Select
            size="small"
            aria-label="筛选品牌"
            data-testid="taxonomy-brand-filter"
            value={brand}
            onChange={(v) => {
              setBrand(v);
              setSeriesFilter('');
              setSelectedModelKeys(new Set());
            }}
            options={brandOptions}
            showSearch
            optionFilterProp="label"
            style={{ width: 132 }}
          />
          <Select
            size="small"
            aria-label="筛选系列"
            data-testid="taxonomy-series-filter"
            value={seriesFilter}
            onChange={(v) => {
              setSeriesFilter(v);
              setSelectedModelKeys(new Set());
            }}
            options={seriesFilterOptions}
            showSearch
            optionFilterProp="label"
            style={{ width: 156 }}
          />
          <Input
            size="small"
            allowClear
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索品牌 / 系列 / 型号 / 传播名 / 规格"
            aria-label="搜索产品树明细"
            data-testid="taxonomy-search-input"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            style={{ width: 236 }}
          />
        </Space>

        <Space size={space.xs} wrap>
          {scan && (
            <span className="tnum" style={{ ...numStyle, fontSize: adminFont.note, color: color.mute }}>
              {formatInt(visibleSummary.namedSeries)} 个系列 · {formatInt(visibleSummary.totalModels)} 款型号
              {visibleSummary.unassignedModels > 0 ? ` · ${formatInt(visibleSummary.unassignedModels)} 款未指定` : ''}
            </span>
          )}
          <Button
            size="small"
            data-testid="taxonomy-expand-all-btn"
            disabled={treeBrands.length === 0}
            onClick={handleExpandAll}
          >
            展开全部
          </Button>
          <Button
            size="small"
            data-testid="taxonomy-collapse-all-btn"
            disabled={treeBrands.length === 0}
            onClick={handleCollapseAll}
          >
            收起全部
          </Button>
          {canEdit && industry && namedModelsInScope.length > 0 && (
            <Popconfirm
              title={`清空「${industry}」下 ${namedModelsInScope.length} 款型号的系列？`}
              description="清空后前端将自动折叠系列列（直接呈现 品牌 → 型号），可一键撤销。"
              okText="确认清空"
              cancelText="取消"
              onConfirm={() => void handleBatchClearSelectedSeries(namedModelsInScope)}
            >
              <Button
                size="small"
                data-testid="taxonomy-clear-industry-series-btn"
                disabled={busy}
              >
                清空「{industry}」全部系列
              </Button>
            </Popconfirm>
          )}
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void loadScan()}
          >
            刷新
          </Button>
        </Space>
      </div>

      {/* 一键撤销横幅 */}
      {lastBanner && (
        <Alert
          type="success"
          showIcon
          data-testid="taxonomy-undo-banner"
          message={lastBanner.message}
          description={
            <span className="tnum" style={{ ...numStyle, fontSize: adminFont.note, color: color.mute }}>
              影响范围：
              {Object.entries(lastBanner.updatedTables)
                .map(([t, n]) => `${t} ${formatInt(n)} 行`)
                .join(' · ')}
              （备份编号 {lastBanner.backupId}）
            </span>
          }
          action={
            <Space size={space.xs}>
              <Button
                size="small"
                icon={<UndoOutlined />}
                data-testid="taxonomy-undo-btn"
                loading={undoBusy}
                onClick={() => void handleUndo()}
              >
                撤销上次操作
              </Button>
              <Button size="small" type="text" onClick={() => setLastBanner(null)}>
                关闭
              </Button>
            </Space>
          }
        />
      )}

      {error && (
        <Alert
          type="error"
          showIcon
          message={`产品树明细加载失败：${error}`}
          action={
            <Button size="small" onClick={() => void loadScan()}>
              重试
            </Button>
          }
        />
      )}

      {!canEdit && (
        <Alert
          type="info"
          showIcon
          message="当前账号为只读权限，可浏览品牌、系列与型号树结构，修改与删除操作已锁定。"
        />
      )}

      {/* ==================== 统一三级树：品牌 → 系列 → 型号明细 ==================== */}
      <div style={{ ...cardStyle, padding: 0, overflow: 'hidden' }}>
        {/* 统一批量操作条 */}
        {selectedModels.length > 0 && (
          <div
            data-testid="model-batch-bar"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: space.sm,
              padding: `${space.xs}px ${space.md}px`,
              background: selectSoft,
              borderBottom: `1px solid ${color.hairline}`,
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
              <span className="tnum" style={{ ...numStyle, fontSize: adminFont.body, fontWeight: 600, color: selectSoftInk }}>
                已勾选 {formatInt(selectedModels.length)} 款型号
              </span>
              {selectedSeriesMergeHint && (
                <span
                  data-testid="model-batch-series-merge-hint"
                  className="tnum"
                  style={{ ...numStyle, fontSize: adminFont.note, color: selectSoftInk }}
                >
                  含 {formatInt(selectedSeriesMergeHint.count)} 个系列，点「批量设/并系列」可直接合并
                </span>
              )}
            </div>
            <Space size={space.xs} wrap>
              <Button
                size="small"
                type={selectedSeriesMergeHint ? 'primary' : 'default'}
                data-testid="model-batch-set-series-btn"
                disabled={!canEdit || busy}
                onClick={handleOpenBatchSeries}
              >
                批量设 / 并系列
              </Button>
              <Popconfirm
                title={`清空所选 ${selectedModels.length} 款型号的系列？`}
                description="将设为「不指定系列」（前端按产品筛选时自动折叠系列列）。"
                okText="清空系列"
                cancelText="取消"
                onConfirm={() => void handleBatchClearSelectedSeries(selectedModels)}
              >
                <Button
                  size="small"
                  data-testid="model-batch-clear-series-btn"
                  disabled={!canEdit || busy}
                >
                  设为不指定系列
                </Button>
              </Popconfirm>
              <Tooltip
                title={
                  !canMergeSelectedModels
                    ? '请勾选同产业下至少 2 款型号进行合并'
                    : '将所选型号手动合并为其中一款，8 张关联表同步去重'
                }
              >
                <Button
                  size="small"
                  icon={<MergeCellsOutlined />}
                  data-testid="model-batch-merge-btn"
                  disabled={!canEdit || busy || !canMergeSelectedModels}
                  onClick={handleOpenMergeModels}
                >
                  合并所选型号
                </Button>
              </Tooltip>
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                data-testid="model-batch-delete-btn"
                disabled={!canEdit || busy}
                onClick={() => setDeleteModal(selectedModels)}
              >
                批量删除
              </Button>
              <Button size="small" type="text" onClick={() => setSelectedModelKeys(new Set())}>
                清空勾选
              </Button>
            </Space>
          </div>
        )}

        <Spin spinning={loading}>
          {treeBrands.length === 0 ? (
            <div style={{ padding: space.xl }}>
              <Empty description="当前筛选下没有匹配的品牌、系列或型号" />
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table
                data-testid="taxonomy-tree-table"
                style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'auto' }}
              >
                <thead>
                  <tr>
                    <th style={{ ...tableHeaderCellStyle, minWidth: 280 }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <Checkbox
                          aria-label="全选当前筛选型号"
                          data-testid="taxonomy-select-all-check"
                          checked={allVisibleChecked}
                          indeterminate={someVisibleChecked}
                          disabled={!canEdit || filteredModels.length === 0}
                          onChange={(e) => toggleModelsSelection(filteredModels, e.target.checked)}
                        />
                        <span>品牌 / 系列 / 型号</span>
                      </div>
                    </th>
                    <th style={{ ...tableHeaderCellStyle, minWidth: 180 }}>规格（按行数）</th>
                    <th style={{ ...tableHeaderCellStyle, width: 196 }}>覆盖与中位价</th>
                    <th style={{ ...tableHeaderCellStyle, width: 88, textAlign: 'right' }}>关联行数</th>
                    <th style={{ ...tableHeaderCellStyle, width: 158, textAlign: 'right' }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {treeBrands.map((brandNode) => {
                    const brandOpen = isBrandExpanded(brandNode.key);
                    const brandSelectedCount = brandNode.allModels.reduce(
                      (acc, m) => acc + (selectedModelKeys.has(modelRowKey(m)) ? 1 : 0),
                      0,
                    );
                    const brandAllChecked =
                      brandNode.allModels.length > 0 && brandSelectedCount === brandNode.allModels.length;
                    const brandIndeterminate =
                      brandSelectedCount > 0 && brandSelectedCount < brandNode.allModels.length;
                    const brandDisplay = brandLabelOf(brandNode.brand);

                    return (
                      <Fragment key={brandNode.key}>
                        {/* Level 0 — 品牌节点 */}
                        <tr
                          data-testid={`tree-brand-row-${brandNode.industry}-${brandNode.brand}`}
                          style={{ background: color.canvasSoft }}
                        >
                          <td
                            colSpan={5}
                            style={{
                              padding: '7px 10px',
                              borderBottom: `1px solid ${color.hairline}`,
                              verticalAlign: 'middle',
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                style={chevronBtnStyle}
                                aria-label={brandOpen ? `收起品牌 ${brandDisplay}` : `展开品牌 ${brandDisplay}`}
                                aria-expanded={brandOpen}
                                data-testid={`tree-brand-toggle-${brandNode.industry}-${brandNode.brand}`}
                                onClick={() => toggleBrandExpand(brandNode.key)}
                              >
                                {brandOpen ? (
                                  <DownOutlined style={{ fontSize: 10 }} />
                                ) : (
                                  <RightOutlined style={{ fontSize: 10 }} />
                                )}
                              </button>
                              <Checkbox
                                aria-label={`勾选品牌 ${brandNode.industry} ${brandDisplay}`}
                                data-testid={`brand-check-${brandNode.industry}-${brandNode.brand}`}
                                checked={brandAllChecked}
                                indeterminate={brandIndeterminate}
                                disabled={!canEdit || brandNode.allModels.length === 0}
                                onChange={(e) => toggleModelsSelection(brandNode.allModels, e.target.checked)}
                              />
                              <span
                                onClick={() => toggleBrandExpand(brandNode.key)}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 8,
                                  cursor: 'pointer',
                                  flexWrap: 'wrap',
                                }}
                              >
                                <BrandDot brand={brandNode.brand} />
                                <span
                                  style={{
                                    fontWeight: 600,
                                    fontSize: adminFont.title,
                                    color: color.ink,
                                  }}
                                >
                                  {brandDisplay}
                                </span>
                                {!industry && <StatusTag tone="neutral">{brandNode.industry}</StatusTag>}
                                <span
                                  className="tnum"
                                  style={{ ...numStyle, textAlign: 'left', fontSize: adminFont.note, color: color.mute }}
                                >
                                  {formatInt(brandNode.namedSeriesCount)} 个系列 · {formatInt(brandNode.totalModelCount)} 款型号
                                  {brandNode.unassignedModelCount > 0
                                    ? ` · ${formatInt(brandNode.unassignedModelCount)} 款未指定`
                                    : ''}
                                </span>
                              </span>
                            </div>
                          </td>
                        </tr>

                        {/* Level 1 — 系列节点（含未指定系列） */}
                        {brandOpen &&
                          brandNode.seriesNodes.map((seriesNode) => {
                            const seriesOpen = isSeriesExpanded(seriesNode.key);
                            const seriesSelectedCount = seriesNode.models.reduce(
                              (acc, m) => acc + (selectedModelKeys.has(modelRowKey(m)) ? 1 : 0),
                              0,
                            );
                            const seriesAllChecked =
                              seriesNode.models.length > 0 && seriesSelectedCount === seriesNode.models.length;
                            const seriesIndeterminate =
                              seriesSelectedCount > 0 && seriesSelectedCount < seriesNode.models.length;
                            const seriesLabelText = seriesNode.series || '未指定系列';

                            return (
                              <Fragment key={seriesNode.key}>
                                <tr
                                  data-testid={`tree-series-row-${seriesNode.industry}-${seriesNode.brand}-${seriesNode.series}`}
                                  style={{ background: color.canvas }}
                                >
                                  <td
                                    colSpan={4}
                                    style={{
                                      position: 'relative',
                                      padding: '6px 10px 6px 30px',
                                      borderBottom: `1px solid ${color.hairline}`,
                                      verticalAlign: 'middle',
                                    }}
                                  >
                                    <span
                                      aria-hidden
                                      style={{
                                        position: 'absolute',
                                        left: 19,
                                        top: 0,
                                        bottom: 0,
                                        width: 1,
                                        background: color.hairline,
                                      }}
                                    />
                                    <span
                                      aria-hidden
                                      style={{
                                        position: 'absolute',
                                        left: 19,
                                        top: '50%',
                                        width: 8,
                                        height: 1,
                                        background: color.hairline,
                                      }}
                                    />
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                      <button
                                        type="button"
                                        style={chevronBtnStyle}
                                        aria-label={
                                          seriesOpen ? `收起系列 ${seriesLabelText}` : `展开系列 ${seriesLabelText}`
                                        }
                                        aria-expanded={seriesOpen}
                                        data-testid={`tree-series-toggle-${seriesNode.industry}-${seriesNode.brand}-${seriesNode.series}`}
                                        onClick={() => toggleSeriesExpand(seriesNode.key)}
                                      >
                                        {seriesOpen ? (
                                          <DownOutlined style={{ fontSize: 9 }} />
                                        ) : (
                                          <RightOutlined style={{ fontSize: 9 }} />
                                        )}
                                      </button>
                                      <Checkbox
                                        aria-label={`勾选系列 ${seriesNode.industry} ${brandDisplay} ${seriesLabelText}`}
                                        data-testid={`series-check-${seriesNode.industry}-${seriesNode.brand}-${seriesNode.series}`}
                                        checked={seriesAllChecked}
                                        indeterminate={seriesIndeterminate}
                                        disabled={!canEdit || seriesNode.models.length === 0}
                                        onChange={(e) => toggleModelsSelection(seriesNode.models, e.target.checked)}
                                      />
                                      <span
                                        onClick={() => toggleSeriesExpand(seriesNode.key)}
                                        style={{
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 8,
                                          cursor: 'pointer',
                                        }}
                                      >
                                        {seriesNode.series ? (
                                          <span
                                            style={{
                                              fontWeight: 600,
                                              fontSize: adminFont.body,
                                              color: color.ink,
                                            }}
                                          >
                                            {seriesNode.series}
                                          </span>
                                        ) : (
                                          <StatusTag tone="neutral">未指定系列</StatusTag>
                                        )}
                                        <span
                                          className="tnum"
                                          style={{
                                            ...numStyle,
                                            textAlign: 'left',
                                            fontSize: adminFont.note,
                                            color: color.mute,
                                          }}
                                        >
                                          {formatInt(seriesNode.displayModelCount)} 款
                                        </span>
                                      </span>
                                    </div>
                                  </td>
                                  <td
                                    style={{
                                      padding: '4px 10px',
                                      borderBottom: `1px solid ${color.hairline}`,
                                      textAlign: 'right',
                                      whiteSpace: 'nowrap',
                                      verticalAlign: 'middle',
                                    }}
                                  >
                                    <Space size={4}>
                                      <Button
                                        size="small"
                                        type="text"
                                        icon={<EditOutlined />}
                                        data-testid={`series-edit-btn-${seriesNode.industry}-${seriesNode.brand}-${seriesNode.series}`}
                                        disabled={!canEdit || busy}
                                        onClick={() => handleOpenEditSeries(seriesNode)}
                                      >
                                        编辑 / 合并
                                      </Button>
                                      {seriesNode.series && (
                                        <Popconfirm
                                          title={`清空「${seriesNode.series}」下 ${formatInt(seriesNode.displayModelCount)} 款型号的系列？`}
                                          description="清空后变为「未指定系列」，可一键撤销。"
                                          okText="确认清空"
                                          cancelText="取消"
                                          onConfirm={() =>
                                            void runApply({
                                              action: 'merge_series',
                                              industry: seriesNode.industry,
                                              brand: seriesNode.brand,
                                              sourceSeries: [seriesNode.series],
                                              targetSeries: '',
                                              clearSeries: true,
                                            })
                                          }
                                        >
                                          <Button
                                            size="small"
                                            type="text"
                                            data-testid={`series-clear-btn-${seriesNode.industry}-${seriesNode.brand}-${seriesNode.series}`}
                                            disabled={!canEdit || busy}
                                          >
                                            清空
                                          </Button>
                                        </Popconfirm>
                                      )}
                                    </Space>
                                  </td>
                                </tr>

                                {/* Level 2 — 型号明细叶节点 */}
                                {seriesOpen &&
                                  seriesNode.models.map((item) => {
                                    const rk = modelRowKey(item);
                                    const checked = selectedModelKeys.has(rk);
                                    const impact = impactSummaryOf([item]);
                                    const shownConfigs = item.configs.slice(0, 3);
                                    const extraConfigCount = Math.max(0, item.configs.length - shownConfigs.length);

                                    return (
                                      <tr
                                        key={rk}
                                        data-testid={`model-row-${item.industry}-${item.brand}-${item.model}`}
                                        style={{ background: checked ? selectSoft : color.canvas }}
                                      >
                                        <td
                                          style={{
                                            ...tableCellStyle,
                                            position: 'relative',
                                            paddingLeft: 52,
                                          }}
                                        >
                                          <span
                                            aria-hidden
                                            style={{
                                              position: 'absolute',
                                              left: 19,
                                              top: 0,
                                              bottom: 0,
                                              width: 1,
                                              background: color.hairline,
                                            }}
                                          />
                                          <span
                                            aria-hidden
                                            style={{
                                              position: 'absolute',
                                              left: 39,
                                              top: 0,
                                              bottom: 0,
                                              width: 1,
                                              background: color.hairline,
                                            }}
                                          />
                                          <span
                                            aria-hidden
                                            style={{
                                              position: 'absolute',
                                              left: 39,
                                              top: 16,
                                              width: 9,
                                              height: 1,
                                              background: color.hairline,
                                            }}
                                          />
                                          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                                            <Checkbox
                                              aria-label={`勾选型号 ${item.brand} ${item.model}`}
                                              data-testid={`model-check-${item.brand}-${item.model}`}
                                              checked={checked}
                                              disabled={!canEdit}
                                              style={{ marginTop: 1 }}
                                              onChange={(e) => toggleModelsSelection([item], e.target.checked)}
                                            />
                                            <div style={{ minWidth: 0 }}>
                                              <div style={{ fontWeight: 600, color: color.ink, lineHeight: '18px' }}>
                                                {item.model}
                                              </div>
                                              {(item.marketingName || item.prevGen) && (
                                                <div
                                                  style={{
                                                    fontSize: adminFont.note,
                                                    color: color.mute,
                                                    marginTop: 2,
                                                  }}
                                                >
                                                  {item.marketingName ? `传播名：${item.marketingName}` : ''}
                                                  {item.marketingName && item.prevGen ? ' · ' : ''}
                                                  {item.prevGen ? `上一代：${item.prevGen}` : ''}
                                                </div>
                                              )}
                                            </div>
                                          </div>
                                        </td>
                                        <td style={tableCellStyle}>
                                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                            {shownConfigs.length > 0 ? (
                                              shownConfigs.map((c) => (
                                                <span
                                                  key={c.label}
                                                  style={{
                                                    fontSize: adminFont.note,
                                                    padding: '1px 6px',
                                                    borderRadius: radius.control,
                                                    border: `1px solid ${color.hairline}`,
                                                    background: color.canvasSoft,
                                                    color: color.body,
                                                    whiteSpace: 'nowrap',
                                                  }}
                                                >
                                                  {c.label}
                                                </span>
                                              ))
                                            ) : (
                                              <span style={{ fontSize: adminFont.note, color: color.mute }}>无规格</span>
                                            )}
                                            {extraConfigCount > 0 && (
                                              <Tooltip
                                                title={item.configs
                                                  .map((c) => `${c.label}（${formatInt(c.dashRows)}条）`)
                                                  .join(' / ')}
                                              >
                                                <span
                                                  className="tnum"
                                                  style={{
                                                    ...numStyle,
                                                    fontSize: adminFont.note,
                                                    color: color.mute,
                                                    padding: '1px 4px',
                                                  }}
                                                >
                                                  +{extraConfigCount}
                                                </span>
                                              </Tooltip>
                                            )}
                                          </div>
                                        </td>
                                        <td style={tableCellStyle}>
                                          {item.dashRows > 0 ? (
                                            <div
                                              className="tnum"
                                              style={{
                                                ...numStyle,
                                                textAlign: 'left',
                                                fontSize: adminFont.note,
                                                color: color.body,
                                              }}
                                            >
                                              <div>
                                                {formatInt(item.countryCount)} 国 · 中位 {formatUsd(item.medianUsd)}
                                              </div>
                                              <div style={{ color: color.mute }}>
                                                {weekRangeLabel(item.weekMin, item.weekMax)} ·{' '}
                                                {formatInt(item.dashRows)} 条看板价
                                              </div>
                                            </div>
                                          ) : (
                                            <span style={{ fontSize: adminFont.note, color: color.mute }}>
                                              暂无看板报价
                                            </span>
                                          )}
                                        </td>
                                        <td style={{ ...tableCellStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>
                                          <Tooltip
                                            title={
                                              impact.byTable.length
                                                ? impact.byTable
                                                    .map((x) => `${x.name} ${formatInt(x.count)} 行`)
                                                    .join(' · ')
                                                : '无关联记录'
                                            }
                                          >
                                            <span
                                              className="tnum"
                                              style={{ ...numStyle, color: color.body, cursor: 'default' }}
                                            >
                                              {formatInt(impact.total)}
                                            </span>
                                          </Tooltip>
                                        </td>
                                        <td style={{ ...tableCellStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>
                                          <Space size={4}>
                                            <Button
                                              size="small"
                                              type="text"
                                              icon={<EditOutlined />}
                                              data-testid={`model-edit-btn-${item.brand}-${item.model}`}
                                              disabled={!canEdit || busy}
                                              onClick={() => handleOpenEditModel(item)}
                                            >
                                              编辑
                                            </Button>
                                            <Button
                                              size="small"
                                              type="text"
                                              danger
                                              icon={<DeleteOutlined />}
                                              data-testid={`model-delete-btn-${item.brand}-${item.model}`}
                                              disabled={!canEdit || busy}
                                              onClick={() => setDeleteModal([item])}
                                            >
                                              删除
                                            </Button>
                                          </Space>
                                        </td>
                                      </tr>
                                    );
                                  })}

                                {/* 兜底：若系列存在于 seriesCatalog 但无独立展开的 modelCatalog 叶节点，展示其登记型号清单 */}
                                {seriesOpen &&
                                  seriesNode.models.length === 0 &&
                                  seriesNode.catalogEntry &&
                                  seriesNode.catalogEntry.models.length > 0 && (
                                    <tr style={{ background: color.canvas }}>
                                      <td
                                        colSpan={5}
                                        style={{
                                          ...tableCellStyle,
                                          position: 'relative',
                                          paddingLeft: 52,
                                          color: color.mute,
                                          fontSize: adminFont.note,
                                        }}
                                      >
                                        <span
                                          aria-hidden
                                          style={{
                                            position: 'absolute',
                                            left: 19,
                                            top: 0,
                                            bottom: 0,
                                            width: 1,
                                            background: color.hairline,
                                          }}
                                        />
                                        <span
                                          aria-hidden
                                          style={{
                                            position: 'absolute',
                                            left: 39,
                                            top: 0,
                                            bottom: 0,
                                            width: 1,
                                            background: color.hairline,
                                          }}
                                        />
                                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                          <span>已登记型号：</span>
                                          {seriesNode.catalogEntry.models.slice(0, 12).map((m) => (
                                            <span
                                              key={m}
                                              style={{
                                                fontSize: adminFont.note,
                                                padding: '1px 6px',
                                                borderRadius: radius.control,
                                                border: `1px solid ${color.hairline}`,
                                                background: color.canvasSoft,
                                                color: color.body,
                                              }}
                                            >
                                              {m}
                                            </span>
                                          ))}
                                          {seriesNode.catalogEntry.models.length > 12 && (
                                            <span className="tnum" style={numStyle}>
                                              +{seriesNode.catalogEntry.models.length - 12}
                                            </span>
                                          )}
                                        </div>
                                      </td>
                                    </tr>
                                  )}
                              </Fragment>
                            );
                          })}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Spin>
      </div>

      {/* ==================== 弹窗 1：编辑型号明细 ==================== */}
      <Modal
        open={Boolean(editModal)}
        title={editModal ? `编辑型号 · ${brandLabelOf(editModal.item.brand)} ${editModal.item.model}` : '编辑型号'}
        okText={editTargetExists ? '确认合并并级联更新 8 表' : editWillRename ? '确认更名并级联更新 8 表' : '保存修改'}
        cancelText="取消"
        confirmLoading={busy}
        width={560}
        onCancel={() => setEditModal(null)}
        onOk={() => void handleSubmitEditModel()}
      >
        {editModal && (
          <div data-testid="model-edit-modal" style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
            <div className="tnum" style={{ ...numStyle, textAlign: 'left', fontSize: adminFont.note, color: color.mute }}>
              所属产业：{editModal.item.industry} · 看板价 {formatInt(editModal.item.dashRows)} 条 · 覆盖{' '}
              {formatInt(editModal.item.countryCount)} 国
            </div>

            {editWillRename && (
              <Alert
                type={editTargetExists ? 'warning' : 'info'}
                showIcon
                message={
                  editTargetExists
                    ? `目标「${brandLabelOf(editModal.targetBrand.trim())} ${editModal.targetModel.trim()}」已存在，保存后将合并两款型号并同步更新全部 8 张关联表`
                    : '修改品牌或型号将同步级联更新产品树、看板价格表、价格主表、对标表、默认呈现、链接运营表、销量表与补采任务'
                }
              />
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.sm }}>
              <div>
                <div style={fieldLabelStyle}>
                  目标品牌 <span style={{ color: color.error }}>*</span>
                </div>
                <AutoComplete
                  style={{ width: '100%' }}
                  value={editModal.targetBrand}
                  options={knownBrandAutoOptions}
                  filterOption={(input, opt) =>
                    String(opt?.value ?? '').toLowerCase().includes(input.toLowerCase()) ||
                    String(opt?.label ?? '').toLowerCase().includes(input.toLowerCase())
                  }
                  onChange={(v) => setEditModal((cur) => (cur ? { ...cur, targetBrand: v } : cur))}
                >
                  <Input
                    size="small"
                    aria-label="目标品牌"
                    data-testid="edit-model-brand-input"
                    placeholder="选择已有品牌或输入品牌代码"
                  />
                </AutoComplete>
              </div>
              <div>
                <div style={fieldLabelStyle}>
                  目标型号 <span style={{ color: color.error }}>*</span>
                </div>
                <Input
                  size="small"
                  aria-label="目标型号"
                  data-testid="edit-model-name-input"
                  value={editModal.targetModel}
                  placeholder="改为同品牌已有型号即合并"
                  onChange={(e) => setEditModal((cur) => (cur ? { ...cur, targetModel: e.target.value } : cur))}
                />
              </div>
            </div>

            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 4,
                }}
              >
                <span style={{ fontSize: adminFont.note, color: color.mute }}>所属系列（选填，留空 = 不指定系列）</span>
                {editModal.targetSeries && (
                  <Button
                    size="small"
                    type="link"
                    data-testid="edit-model-clear-series-btn"
                    style={{ padding: 0, height: 'auto', fontSize: adminFont.note }}
                    onClick={() => setEditModal((cur) => (cur ? { ...cur, targetSeries: '' } : cur))}
                  >
                    清空（不指定系列）
                  </Button>
                )}
              </div>
              <CanonicalSeriesSelect
                ariaLabel="所属系列"
                inputTestId="edit-model-series-input"
                industry={editModal.item.industry}
                brand={editModal.targetBrand}
                value={editModal.targetSeries}
                extraOptions={knownSeriesFor(editModal.item.industry, editModal.targetBrand)}
                placeholder="选择已有系列或输入新系列名（留空即不指定系列）"
                style={{ width: '100%' }}
                onChange={(next) => setEditModal((cur) => (cur ? { ...cur, targetSeries: next } : cur))}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.sm }}>
              <div>
                <div style={fieldLabelStyle}>传播名（选填）</div>
                <Input
                  size="small"
                  aria-label="传播名"
                  data-testid="edit-model-marketing-input"
                  value={editModal.marketingName}
                  placeholder="留空则前端直接显示型号"
                  onChange={(e) => setEditModal((cur) => (cur ? { ...cur, marketingName: e.target.value } : cur))}
                />
              </div>
              <div>
                <div style={fieldLabelStyle}>上一代产品（选填）</div>
                <AutoComplete
                  style={{ width: '100%' }}
                  value={editModal.prevGen}
                  options={prevGenOptions}
                  filterOption={(input, opt) =>
                    String(opt?.value ?? '').toLowerCase().includes(input.toLowerCase()) ||
                    String(opt?.label ?? '').toLowerCase().includes(input.toLowerCase())
                  }
                  onChange={(v) => setEditModal((cur) => (cur ? { ...cur, prevGen: v } : cur))}
                >
                  <Input
                    size="small"
                    aria-label="上一代产品"
                    data-testid="edit-model-prevgen-input"
                    placeholder="选择同品牌已有型号或输入"
                  />
                </AutoComplete>
              </div>
            </div>

            {editModal.item.configs.length >= 2 && (
              <Collapse
                size="small"
                items={[
                  {
                    key: 'manual-spec-merge',
                    label: `手动归并该型号下的规格（当前共 ${editModal.item.configs.length} 个规格）`,
                    children: (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: space.xs }}>
                        <div style={{ fontSize: adminFont.note, color: color.mute }}>
                          仅按您手工指定将某一规格并入目标规格，不做自动正则猜测。
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: space.xs, alignItems: 'center' }}>
                          <Select
                            size="small"
                            aria-label="源规格"
                            value={editModal.specFromIdx}
                            onChange={(v) => setEditModal((cur) => (cur ? { ...cur, specFromIdx: v } : cur))}
                            options={editModal.item.configs.map((c, idx) => ({
                              value: idx,
                              label: `源：${c.label}（${formatInt(c.dashRows)}条 / ${formatUsd(c.medianUsd)}）`,
                            }))}
                          />
                          <Select
                            size="small"
                            aria-label="目标规格"
                            value={editModal.specToIdx}
                            onChange={(v) => setEditModal((cur) => (cur ? { ...cur, specToIdx: v } : cur))}
                            options={editModal.item.configs.map((c, idx) => ({
                              value: idx,
                              label: `并入：${c.label}（${formatInt(c.dashRows)}条 / ${formatUsd(c.medianUsd)}）`,
                            }))}
                          />
                          <Button
                            size="small"
                            loading={editModal.specBusy}
                            disabled={editModal.specFromIdx === editModal.specToIdx}
                            onClick={() => void handleMergeModelSpec()}
                          >
                            合并规格
                          </Button>
                        </div>
                      </div>
                    ),
                  },
                ]}
              />
            )}
          </div>
        )}
      </Modal>

      {/* ==================== 弹窗 2：确认级联删除型号 ==================== */}
      <Modal
        open={Boolean(deleteModal)}
        title={`确认删除 ${deleteModal?.length ?? 0} 款型号`}
        okText="确认级联删除（可撤销）"
        okButtonProps={{ danger: true }}
        cancelText="取消"
        confirmLoading={busy}
        width={520}
        onCancel={() => setDeleteModal(null)}
        onOk={() => void handleConfirmDeleteModels()}
      >
        {deleteModal &&
          (() => {
            const impact = impactSummaryOf(deleteModal);
            return (
              <div data-testid="model-delete-modal" style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
                <Alert
                  type="warning"
                  showIcon
                  message="将同步从全部 8 张关联表中清除所选型号（产品树、看板价格表、价格主表、对标表、默认呈现、链接运营表、销量表、补采任务），并清理其他型号中指向它的「上一代产品」引用。写前自动备份，可一键撤销。"
                />
                <div>
                  <div style={fieldLabelStyle}>待删除型号：</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 120, overflowY: 'auto' }}>
                    {deleteModal.map((m) => (
                      <span
                        key={modelRowKey(m)}
                        style={{
                          fontSize: adminFont.note,
                          padding: '2px 8px',
                          borderRadius: radius.control,
                          border: `1px solid ${color.hairline}`,
                          background: color.canvasSoft,
                          color: color.ink,
                        }}
                      >
                        {brandLabelOf(m.brand)} {m.model}
                      </span>
                    ))}
                  </div>
                </div>
                <div
                  style={{
                    padding: `${space.xs}px ${space.sm}px`,
                    borderRadius: radius.control,
                    background: color.canvasSoft,
                    border: `1px solid ${color.hairline}`,
                    fontSize: adminFont.note,
                    color: color.body,
                  }}
                >
                  预计清理合计 <strong className="tnum" style={numStyle}>{formatInt(impact.total)}</strong> 行：
                  {impact.byTable.length
                    ? impact.byTable.map((x) => `${x.name} ${formatInt(x.count)}`).join(' · ')
                    : '无数据行'}
                </div>
              </div>
            );
          })()}
      </Modal>

      {/* ==================== 弹窗 3：批量设 / 并系列 ==================== */}
      <Modal
        open={Boolean(batchSeriesModal)}
        title={`批量设 / 并系列（${batchSeriesModal?.items.length ?? 0} 款型号）`}
        okText="确认应用"
        cancelText="取消"
        confirmLoading={busy}
        width={480}
        onCancel={() => setBatchSeriesModal(null)}
        onOk={() => void handleConfirmBatchSeries()}
      >
        {batchSeriesModal && (() => {
          const distinctInds = [...new Set(batchSeriesModal.items.map((x) => x.industry))];
          const distinctBrands = [...new Set(batchSeriesModal.items.map((x) => x.brand))];
          const distinctSeries = [...new Set(batchSeriesModal.items.map((x) => x.series).filter(Boolean))];
          const singleInd = distinctInds.length === 1 ? distinctInds[0] : undefined;
          const singleBrand = distinctBrands.length === 1 ? distinctBrands[0] : undefined;
          return (
            <div data-testid="batch-series-modal" style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
              <div className="tnum" style={{ ...numStyle, textAlign: 'left', fontSize: adminFont.note, color: color.mute }}>
                已选 {formatInt(batchSeriesModal.items.length)} 款型号
                {distinctSeries.length >= 2
                  ? `（当前归属：${distinctSeries.join('、')}，将统一归入目标系列）`
                  : distinctSeries.length === 1
                    ? `（当前归属：${distinctSeries[0]}）`
                    : '（当前均为未指定系列）'}
              </div>
              <div>
                <div style={fieldLabelStyle}>
                  目标系列 <span style={{ color: color.error }}>*</span>（可选已有系列合并或输入新名）
                </div>
                <CanonicalSeriesSelect
                  ariaLabel="目标系列"
                  inputTestId="batch-series-input"
                  industry={singleInd}
                  brand={singleBrand}
                  value={batchSeriesModal.targetSeries}
                  extraOptions={knownSeriesFor(singleInd, singleBrand)}
                  placeholder="选择已有系列合并，或输入新系列名"
                  style={{ width: '100%' }}
                  onChange={(next) => setBatchSeriesModal((cur) => (cur ? { ...cur, targetSeries: next } : cur))}
                />
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* ==================== 弹窗 4：手动合并所选型号 ==================== */}
      <Modal
        open={Boolean(mergeModelsModal)}
        title={`合并所选 ${mergeModelsModal?.items.length ?? 0} 款型号`}
        okText="确认合并（同步 8 表）"
        cancelText="取消"
        confirmLoading={busy}
        width={520}
        onCancel={() => setMergeModelsModal(null)}
        onOk={() => void handleConfirmMergeModels()}
      >
        {mergeModelsModal && (() => {
          const targetItem =
            mergeModelsModal.items.find((x) => modelRowKey(x) === mergeModelsModal.targetKey) ??
            mergeModelsModal.items[0];
          return (
            <div data-testid="merge-models-modal" style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
              <Alert
                type="info"
                showIcon
                message="所有被选中的源型号将合并至下方指定的目标型号，8 张关联表同步更名并自动去重（销量自动求和、人工链接优先）。写前自动备份，可一键撤销。"
              />
              <div>
                <div style={fieldLabelStyle}>
                  保留为目标型号 <span style={{ color: color.error }}>*</span>（决定目标品牌）
                </div>
                <Select
                  size="small"
                  style={{ width: '100%' }}
                  aria-label="合并目标型号"
                  value={mergeModelsModal.targetKey}
                  onChange={(k) => {
                    const hit = mergeModelsModal.items.find((x) => modelRowKey(x) === k);
                    setMergeModelsModal((cur) =>
                      cur
                        ? {
                            ...cur,
                            targetKey: k,
                            customTargetModel: hit?.model ?? cur.customTargetModel,
                            targetSeries: hit?.series ?? cur.targetSeries,
                          }
                        : cur,
                    );
                  }}
                  options={mergeModelsModal.items.map((m) => ({
                    value: modelRowKey(m),
                    label: `${brandLabelOf(m.brand)} ${m.model}（看板 ${formatInt(m.dashRows)} 条 · ${formatInt(m.countryCount)} 国 · 中位 ${formatUsd(m.medianUsd)}）`,
                  }))}
                />
              </div>
              <div>
                <div style={fieldLabelStyle}>
                  最终型号名 <span style={{ color: color.error }}>*</span>（可微调）
                </div>
                <Input
                  size="small"
                  aria-label="最终型号名"
                  value={mergeModelsModal.customTargetModel}
                  onChange={(e) =>
                    setMergeModelsModal((cur) => (cur ? { ...cur, customTargetModel: e.target.value } : cur))
                  }
                />
              </div>
              <div>
                <div style={fieldLabelStyle}>合并后归属系列（选填）</div>
                <CanonicalSeriesSelect
                  ariaLabel="合并后归属系列"
                  industry={targetItem?.industry}
                  brand={targetItem?.brand}
                  value={mergeModelsModal.targetSeries}
                  extraOptions={knownSeriesFor(targetItem?.industry, targetItem?.brand)}
                  placeholder="留空则继承目标型号原系列"
                  style={{ width: '100%' }}
                  onChange={(next) => setMergeModelsModal((cur) => (cur ? { ...cur, targetSeries: next } : cur))}
                />
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* ==================== 弹窗 5：编辑 / 合并单个系列 ==================== */}
      <Modal
        open={Boolean(seriesEditModal)}
        title={
          seriesEditModal
            ? `编辑 / 合并系列 · ${brandLabelOf(seriesEditModal.item.brand)} ${seriesEditModal.item.series || '未指定系列'}`
            : '编辑 / 合并系列'
        }
        okText="确认应用"
        cancelText="取消"
        confirmLoading={busy}
        width={480}
        onCancel={() => setSeriesEditModal(null)}
        onOk={() => void handleConfirmEditSeries()}
      >
        {seriesEditModal && (
          <div data-testid="series-edit-modal" style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
            <div className="tnum" style={{ ...numStyle, textAlign: 'left', fontSize: adminFont.note, color: color.mute }}>
              影响范围：{formatInt(seriesEditModal.item.modelCount)} 款型号（
              {seriesEditModal.item.models.slice(0, 6).join('、')}
              {seriesEditModal.item.models.length > 6 ? '…' : ''}）
            </div>
            <div>
              <div style={fieldLabelStyle}>
                目标品牌 <span style={{ color: color.error }}>*</span>
              </div>
              <AutoComplete
                style={{ width: '100%' }}
                value={seriesEditModal.targetBrand}
                options={knownBrandAutoOptions}
                filterOption={(input, opt) =>
                  String(opt?.value ?? '').toLowerCase().includes(input.toLowerCase()) ||
                  String(opt?.label ?? '').toLowerCase().includes(input.toLowerCase())
                }
                onChange={(v) => setSeriesEditModal((cur) => (cur ? { ...cur, targetBrand: v } : cur))}
              >
                <Input
                  size="small"
                  aria-label="目标品牌"
                  data-testid="series-edit-brand-input"
                  placeholder="修改品牌将同步级联更新 8 张关联表"
                />
              </AutoComplete>
            </div>
            {seriesEditModal.targetBrand.trim() !== seriesEditModal.item.brand && (
              <Alert
                type="info"
                showIcon
                message="修改目标品牌将把该系列下全部型号同步迁移至目标品牌并级联更新 8 张关联表。"
              />
            )}
            <Checkbox
              data-testid="series-edit-clear-checkbox"
              checked={seriesEditModal.clearSeries}
              disabled={!seriesEditModal.item.series}
              onChange={(e) =>
                setSeriesEditModal((cur) => (cur ? { ...cur, clearSeries: e.target.checked } : cur))
              }
            >
              清空为「不指定系列」{!seriesEditModal.item.series ? '（当前已未指定）' : ''}
            </Checkbox>
            {!seriesEditModal.clearSeries && (
              <div>
                <div style={fieldLabelStyle}>
                  目标系列 <span style={{ color: color.error }}>*</span>（可选已有系列合并或输入新名）
                </div>
                <CanonicalSeriesSelect
                  ariaLabel="目标系列"
                  inputTestId="series-edit-target-input"
                  industry={seriesEditModal.item.industry}
                  brand={seriesEditModal.targetBrand}
                  value={seriesEditModal.targetSeries}
                  extraOptions={knownSeriesFor(seriesEditModal.item.industry, seriesEditModal.targetBrand)}
                  placeholder="选择已有系列合并，或输入新系列名"
                  style={{ width: '100%' }}
                  onChange={(next) => setSeriesEditModal((cur) => (cur ? { ...cur, targetSeries: next } : cur))}
                />
              </div>
            )}
            {seriesEditTargetExisting && (
              <Alert
                type="info"
                showIcon
                message={`目标系列「${seriesEditModal.targetSeries.trim()}」已存在，保存后将合并至该系列。`}
              />
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
