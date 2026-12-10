// ============================================================
// 独立「全量表清洗工具」工作台（?p=config&s=cleaner）：
// - 保留「价格明细 → 导入」中的原始全量表智能清洗入口；在此提供面向数据清洗与人工快速核验的独立工作台。
// - 支持四阶段实时进度条、清洗前↔清洗后同屏对照、命中变换标签筛选、逐字段 Diff 展开、快速核验/跳过、
//   未登记国家/相似型号就地修正、多维度导出与写入价格主表（含整表替换护栏与一键撤销）。
// - 严格遵循 DESIGN.md 与 tokens.ts（全令牌，零裸色值，可见日期/周次/数字用界面字体 + tnum）。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, Empty, Input, Radio, Select, Tooltip, Upload } from 'antd';
import {
  CheckCircleOutlined,
  ClearOutlined,
  DownOutlined,
  DownloadOutlined,
  FileZipOutlined,
  InboxOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
  StopOutlined,
  SwapOutlined,
  UndoOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { canRestoreBackups, useRole } from '../../access/role';
import BorderBeamBox from '../../components/leibox/BorderBeamBox';
import {
  AdminApiError,
  type EntityCheckNewPlatform,
  type EntityCheckNewProduct,
  type EntityCheckSimilarCandidate,
  type EntityCheckSimilarProduct,
  type ImportResult,
  type RawCleanCompareRow,
  type RawCleanCompareSummary,
  type RawCleanDecisions,
  type RawCleanJobStatus,
  type RawCleanPreview,
  type RawDuplicatePolicy,
  type RawUpdateMode,
  type RawWeekBasis,
  apiErrorText,
  applyRawPriceClean,
  clearRawCleanAliases,
  downloadRawCleanAgentPack,
  downloadRawCleanXlsx,
  parseRawCleanMappingFile,
  previewRawPriceFile,
  queryRawCleanCompare,
  refreshPack,
  restoreBackup,
} from '../../data/adminApi';
import { isServiceMode, setReloadDirtyCheck } from '../../data/serviceMode';
import { setLeaveGuard } from '../../state/PageContext';
import {
  color,
  errorSoft,
  errorSoftInk,
  font,
  radius,
  selectAccent,
  selectSoft,
  selectSoftFaint,
  selectSoftInk,
  shadow,
  space,
} from '../../theme/tokens';
import { CanonicalCountrySelect, canonicalCountryOptions } from './CanonicalFieldControls';
import {
  EntityReconciliationCard,
  NewCountryInlineForm,
  type ResolvedCountryMeta,
} from './EntityReconciliationCard';
import { RawJobProgressBanner } from './RawCleanerPanel';
import { cloneRawDecisions, countPendingDecisionChanges } from './rawCleanStaging';
import {
  AdminPageHeader,
  AdminProvider,
  StaticNotice,
  StatusTag,
  type TagTone,
  adminFont,
  emitAdminBadges,
  formatInt,
  formatTablePrice,
  weekLabel,
} from './adminUi';

type OutcomeFilter =
  | 'all'
  | 'transformed'
  | 'clean'
  | 'error'
  | 'review'
  | 'duplicate_dropped'
  | 'verified'
  | 'skipped';

interface FieldDiffPair {
  key: string;
  label: string;
  before: string;
  after: string;
  changed: boolean;
}

const COMPARE_PAGE_SIZE = 50;
const EMPTY_NUMS: number[] = [];

const UPDATE_MODE_OPTIONS: { value: RawUpdateMode; label: string }[] = [
  { value: 'incremental', label: '增量更新（推荐）' },
  { value: 'append_only', label: '仅追加新行' },
  { value: 'replace', label: '整表替换' },
];

const OUTCOME_LABELS: Record<RawCleanCompareRow['outcome'], { label: string; tone: TagTone }> = {
  clean: { label: '清洗通过', tone: 'ok' },
  review: { label: '待确认', tone: 'warn' },
  error: { label: '校验错误', tone: 'error' },
  duplicate_dropped: { label: '重复剔除', tone: 'neutral' },
};

const ACTION_LABELS: Record<RawCleanCompareRow['action'], { label: string; tone: TagTone }> = {
  new: { label: '新增入库', tone: 'new' },
  update: { label: '覆盖更新', tone: 'dirty' },
  unchanged: { label: '与库一致', tone: 'neutral' },
  skip: { label: '仅追加跳过', tone: 'neutral' },
  review: { label: '暂不入库', tone: 'warn' },
  error: { label: '阻断入库', tone: 'error' },
  dedup: { label: '已去重', tone: 'neutral' },
};

const COMPARE_PRIORITY: Record<RawCleanCompareRow['outcome'], number> = {
  error: 0,
  review: 1,
  duplicate_dropped: 2,
  clean: 3,
};

function compareSortKey(a: RawCleanCompareRow, b: RawCleanCompareRow): number {
  const pa = COMPARE_PRIORITY[a.outcome] ?? 9;
  const pb = COMPARE_PRIORITY[b.outcome] ?? 9;
  if (pa !== pb) return pa - pb;
  const ta = a.transforms.length > 0 ? 0 : 1;
  const tb = b.transforms.length > 0 ? 0 : 1;
  if (ta !== tb) return ta - tb;
  return a.line - b.line;
}

function normalizeCmpVal(v: string | undefined): string {
  return String(v ?? '').trim();
}

function buildFieldDiffPairs(row: RawCleanCompareRow): FieldDiffPair[] {
  const b = row.before ?? {};
  const a = row.after ?? {};
  const afterCountryName = normalizeCmpVal(a['国家名']);
  const afterCountryCode = normalizeCmpVal(a['国家编码']);
  const afterCountryText = afterCountryName && afterCountryCode
    ? `${afterCountryName}（${afterCountryCode}）`
    : afterCountryName || afterCountryCode;
  const beforeCountry = normalizeCmpVal(b['国家/地区']);
  const countryChanged = Boolean(afterCountryText) && beforeCountry !== afterCountryName && beforeCountry !== afterCountryCode;

  const afterSpecText = ['配置1', '配置2', '网络制式', '材质', '颜色']
    .map((k) => normalizeCmpVal(a[k]))
    .filter(Boolean)
    .join(' / ');
  const beforeSpecText = normalizeCmpVal(b['型号规格']);
  const specChanged = beforeSpecText !== afterSpecText || (
    Boolean(beforeSpecText)
    && ['配置1', '配置2', '网络制式', '材质', '颜色'].filter((k) => Boolean(normalizeCmpVal(a[k]))).length > 1
  );

  const defs: { key: string; label: string; before: string; after: string; changed?: boolean }[] = [
    {
      key: 'week',
      label: '周次',
      before: normalizeCmpVal(b['时间周期']),
      after: a['周'] ? weekLabel(a['周']) : '',
      changed: normalizeCmpVal(b['时间周期']).toUpperCase() !== normalizeCmpVal(a['周']).toUpperCase(),
    },
    { key: 'date', label: '采集日期', before: normalizeCmpVal(b['采集日期']), after: normalizeCmpVal(a['采集日期']) },
    { key: 'country', label: '国家/地区', before: beforeCountry, after: afterCountryText, changed: countryChanged },
    { key: 'currency', label: '币种', before: normalizeCmpVal(b['货币']), after: normalizeCmpVal(a['币种']) },
    { key: 'fx', label: '汇率', before: normalizeCmpVal(b['汇率']), after: normalizeCmpVal(a['汇率(本币/美元)']) },
    { key: 'industry', label: '产业', before: normalizeCmpVal(b['品类']), after: normalizeCmpVal(a['产业']) },
    { key: 'brand', label: '品牌', before: normalizeCmpVal(b['品牌']), after: normalizeCmpVal(a['品牌']) },
    { key: 'model', label: '型号', before: normalizeCmpVal(b['型号']), after: normalizeCmpVal(a['型号']) },
    { key: 'spec', label: '型号规格拆分', before: beforeSpecText, after: afterSpecText, changed: specChanged },
    { key: 'platform', label: '平台', before: normalizeCmpVal(b['平台']), after: normalizeCmpVal(a['平台']) },
    {
      key: 'store',
      label: '店铺',
      before: normalizeCmpVal(b['显示店铺']) || normalizeCmpVal(b['店铺']),
      after: normalizeCmpVal(a['店铺']),
    },
    { key: 'price', label: '平台成交价(本币)', before: normalizeCmpVal(b['平台成交价']), after: normalizeCmpVal(a['平台成交价']) },
    { key: 'rrp', label: '平台划线价(本币)', before: normalizeCmpVal(b['平台划线价']), after: normalizeCmpVal(a['平台划线价']) },
    { key: 'discount', label: '折扣率', before: normalizeCmpVal(b['折扣率']), after: normalizeCmpVal(a['折扣率']) },
    {
      key: 'priceUsd',
      label: '平台成交价(美元)',
      before: '',
      after: normalizeCmpVal(a['平台成交价(美元)']),
    },
    { key: 'installment', label: '分期', before: normalizeCmpVal(b['分期']), after: normalizeCmpVal(a['分期']) },
    { key: 'promo', label: '促销权益', before: normalizeCmpVal(b['促销']), after: normalizeCmpVal(a['促销权益']) },
    { key: 'url', label: '链接', before: normalizeCmpVal(b['链接']), after: normalizeCmpVal(a['链接']) },
  ];

  return defs.map((d) => ({
    key: d.key,
    label: d.label,
    before: d.before,
    after: d.after,
    changed: d.changed !== undefined ? d.changed : d.before !== d.after,
  }));
}

function summarizeCompareRowsFallback(preview: RawCleanPreview): RawCleanCompareSummary {
  if (preview.comparisonSummary) return preview.comparisonSummary;
  const rows = preview.comparisonSample ?? [];
  if (rows.length > 0) {
    return {
      totalRows: preview.totalRawRows || rows.length,
      cleanCount: rows.filter((r) => r.outcome === 'clean').length,
      errorCount: rows.filter((r) => r.outcome === 'error').length,
      reviewCount: rows.filter((r) => r.outcome === 'review').length,
      duplicateDroppedCount: rows.filter((r) => r.outcome === 'duplicate_dropped').length,
      transformedCount: rows.filter((r) => r.transforms.length > 0).length,
    };
  }
  const errCount = preview.validationSummary?.error ?? preview.validationErrors.length ?? 0;
  return {
    totalRows: preview.totalRawRows,
    cleanCount: Math.max(0, preview.cleanedCount - errCount),
    errorCount: errCount,
    reviewCount: preview.reviewCount,
    duplicateDroppedCount: preview.incrementalSummary?.duplicateInFile ?? 0,
    transformedCount: 0,
  };
}

function filterSampleRowsLocally(
  rows: RawCleanCompareRow[],
  outcome: OutcomeFilter,
  transform: string,
  q: string,
  verifiedSet: Set<number>,
  skipSet: Set<number>,
): RawCleanCompareRow[] {
  const needle = q.trim().toLowerCase();
  const out = rows.filter((row) => {
    if (outcome === 'verified') {
      if (!verifiedSet.has(row.line)) return false;
    } else if (outcome === 'skipped') {
      if (!skipSet.has(row.line)) return false;
    } else if (outcome === 'transformed') {
      if (row.transforms.length === 0) return false;
    } else if (outcome !== 'all') {
      if (row.outcome !== outcome) return false;
    }
    if (transform && !row.transforms.includes(transform)) return false;
    if (needle) {
      const hay = [
        String(row.line),
        ...row.issues,
        ...row.transforms,
        ...Object.values(row.before ?? {}),
        ...Object.values(row.after ?? {}),
      ];
      if (!hay.some((v) => v && v.toLowerCase().includes(needle))) return false;
    }
    return true;
  });
  return [...out].sort(compareSortKey);
}

function isServerCompareFilter(outcome: OutcomeFilter): boolean {
  return outcome !== 'verified' && outcome !== 'skipped';
}

export default function RawCleanerWorkbenchPage({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const role = useRole();
  const serverMode = isServiceMode();

  const [file, setFile] = useState<File | null>(null);
  const [decisions, setDecisions] = useState<RawCleanDecisions>({
    updateMode: 'incremental',
    weekBasis: 'crawl',
    duplicatePolicy: 'last',
    autoFixVariants: false,
  });
  const [appliedDecisions, setAppliedDecisions] = useState<RawCleanDecisions | null>(null);
  const [preview, setPreview] = useState<RawCleanPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [applyBusy, setApplyBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [undoBusy, setUndoBusy] = useState(false);
  const [jobProgress, setJobProgress] = useState<RawCleanJobStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applyDone, setApplyDone] = useState<ImportResult | null>(null);
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);
  const [allowPartialUpsert, setAllowPartialUpsert] = useState(false);

  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('all');
  const [transformFilter, setTransformFilter] = useState<string>('');
  const [searchText, setSearchText] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [offset, setOffset] = useState<number>(0);

  const [serverCompare, setServerCompare] = useState<{
    items: RawCleanCompareRow[];
    total: number;
    fallback: boolean;
  }>({ items: [], total: 0, fallback: false });
  const [compareBusy, setCompareBusy] = useState<boolean>(false);

  const [verifiedLines, setVerifiedLines] = useState<number[]>([]);
  const [taggedRows, setTaggedRows] = useState<Map<number, RawCleanCompareRow>>(() => new Map());
  const [expandedLines, setExpandedLines] = useState<number[]>([]);
  const [diffOnlyChanged, setDiffOnlyChanged] = useState<boolean>(true);
  const [mappingOpen, setMappingOpen] = useState<boolean>(false);
  const [dimAuditOpen, setDimAuditOpen] = useState<boolean>(false);
  const [mappingBusy, setMappingBusy] = useState<boolean>(false);
  const [openUnresolvedDecl, setOpenUnresolvedDecl] = useState<string | null>(null);

  const previewSeqRef = useRef(0);
  const compareSeqRef = useRef(0);
  const skipPreviewTimerRef = useRef<number>(0);
  const skipDirtyRef = useRef(false);
  const fileRef = useRef<File | null>(file);
  fileRef.current = file;
  const decisionsRef = useRef<RawCleanDecisions>(decisions);
  decisionsRef.current = decisions;
  const hasActiveSessionRef = useRef(false);
  hasActiveSessionRef.current = Boolean(file && !applyDone);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mappingInputRef = useRef<HTMLInputElement | null>(null);

  // 未入库的清洗核验会话离开守卫（侧栏切换、返回看板、页面关闭/重载均需二次确认）
  useEffect(() => {
    setLeaveGuard(
      () =>
        !hasActiveSessionRef.current ||
        window.confirm('当前全量表清洗与核验尚未写入价格主表，离开后本次上传与核验进度将丢失。确定离开？'),
    );
    setReloadDirtyCheck(() => hasActiveSessionRef.current);
    const onUnload = (e: BeforeUnloadEvent): void => {
      if (hasActiveSessionRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.clearTimeout(skipPreviewTimerRef.current);
      setLeaveGuard(null);
      setReloadDirtyCheck(null);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  const updateMode: RawUpdateMode = decisions.updateMode ?? preview?.updateMode ?? 'incremental';
  const weekBasis: RawWeekBasis = decisions.weekBasis ?? preview?.weekBasis ?? 'crawl';
  const dupPolicy: RawDuplicatePolicy = decisions.duplicatePolicy ?? preview?.duplicatePolicy ?? 'last';
  const skipLines = decisions.skipLines ?? EMPTY_NUMS;
  const skipSet = useMemo(() => new Set(skipLines), [skipLines]);
  const verifiedSet = useMemo(() => new Set(verifiedLines), [verifiedLines]);
  const pendingDecisionCount = useMemo(
    () => (preview ? countPendingDecisionChanges(decisions, appliedDecisions) : 0),
    [preview, decisions, appliedDecisions],
  );

  const summary = useMemo<RawCleanCompareSummary>(
    () => (preview ? summarizeCompareRowsFallback(preview) : {
      totalRows: 0,
      cleanCount: 0,
      errorCount: 0,
      reviewCount: 0,
      duplicateDroppedCount: 0,
      transformedCount: 0,
    }),
    [preview],
  );

  const transformStats = useMemo<Record<string, number>>(
    () => preview?.transformStats ?? {},
    [preview],
  );
  const transformEntries = useMemo(
    () => Object.entries(transformStats).sort((a, b) => b[1] - a[1]),
    [transformStats],
  );

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(searchText), 280);
    return () => window.clearTimeout(t);
  }, [searchText]);

  const runPreview = useCallback(
    async (targetFile: File, nextDecisions: RawCleanDecisions, resetVerify = false, preserveOffset = false) => {
      window.clearTimeout(skipPreviewTimerRef.current);
      const seq = ++previewSeqRef.current;
      setPreviewBusy(true);
      setError(null);
      setApplyDone(null);
      setJobProgress({
        jobId: 'pending',
        kind: 'preview',
        status: 'running',
        stage: 'parse',
        progress: 0.08,
        message: '正在解析原始全量表与自动清洗…',
      });
      try {
        const res = await previewRawPriceFile(targetFile, nextDecisions, {
          updateMode: nextDecisions.updateMode ?? 'incremental',
          onProgress: (st) => {
            if (seq === previewSeqRef.current) setJobProgress(st);
          },
        });
        if (seq !== previewSeqRef.current) return;
        skipDirtyRef.current = false;
        setPreview(res);
        const appliedSnap = cloneRawDecisions({
          ...nextDecisions,
          ...(res.uploadKey ? { uploadKey: res.uploadKey } : {}),
        });
        setAppliedDecisions(appliedSnap);
        if (res.uploadKey) {
          setDecisions((prev) => {
            if (prev.uploadKey === res.uploadKey) return prev;
            const merged = { ...prev, uploadKey: res.uploadKey };
            decisionsRef.current = merged;
            return merged;
          });
        }
        if (!preserveOffset) setOffset(0);
        if (resetVerify) {
          setVerifiedLines([]);
          setTaggedRows(new Map());
          setExpandedLines([]);
        } else if (res.comparisonSample?.length) {
          setTaggedRows((prev) => {
            if (prev.size === 0) return prev;
            const nextMap = new Map(prev);
            for (const row of res.comparisonSample ?? []) {
              if (nextMap.has(row.line)) nextMap.set(row.line, row);
            }
            return nextMap;
          });
        }
        const seeded = res.comparisonSample ?? [];
        setServerCompare({
          items: seeded.slice(0, COMPARE_PAGE_SIZE),
          total: res.comparisonSummary?.totalRows ?? seeded.length,
          fallback: !res.cacheKey,
        });
      } catch (e) {
        if (seq !== previewSeqRef.current) return;
        setError(apiErrorText(e));
        if (resetVerify) {
          setPreview(null);
        } else if (preview?.updateMode && nextDecisions.updateMode && nextDecisions.updateMode !== preview.updateMode) {
          setDecisions((prev) => {
            const rolled = { ...prev, updateMode: preview.updateMode };
            decisionsRef.current = rolled;
            return rolled;
          });
        }
      } finally {
        if (seq === previewSeqRef.current) {
          setPreviewBusy(false);
          setJobProgress(null);
        }
      }
    },
    [preview?.updateMode],
  );

  const handleSelectFile = (f: File): boolean => {
    window.clearTimeout(skipPreviewTimerRef.current);
    skipDirtyRef.current = false;
    const nextDecisions: RawCleanDecisions = {
      updateMode: decisions.updateMode ?? 'incremental',
      weekBasis: decisions.weekBasis ?? 'crawl',
      duplicatePolicy: decisions.duplicatePolicy ?? 'last',
      autoFixVariants: Boolean(decisions.autoFixVariants),
      autoDeclareNew: Boolean(decisions.autoDeclareNew),
      modelMap: decisions.modelMap,
      specMap: decisions.specMap,
      seriesMap: decisions.seriesMap,
      confirmedNewProducts: decisions.confirmedNewProducts,
      countryMap: decisions.countryMap,
      newCountries: decisions.newCountries,
      confirmedNewPlatforms: decisions.confirmedNewPlatforms,
    };
    fileRef.current = f;
    decisionsRef.current = nextDecisions;
    setFile(f);
    setPreview(null);
    setAppliedDecisions(null);
    setApplyDone(null);
    setTaggedRows(new Map());
    setDecisions(nextDecisions);
    setReplaceConfirmed(false);
    setAllowPartialUpsert(false);
    setOutcomeFilter('all');
    setTransformFilter('');
    setSearchText('');
    setDebouncedSearch('');
    void runPreview(f, nextDecisions, true);
    return false;
  };

  const applyDecisionPatch = (patch: Partial<RawCleanDecisions>, rerunNow = false): void => {
    const next: RawCleanDecisions = { ...decisionsRef.current, ...patch };
    decisionsRef.current = next;
    setDecisions(next);
    setApplyDone(null);
    if (patch.updateMode !== undefined && patch.updateMode !== 'replace') {
      setReplaceConfirmed(false);
    }
    if (rerunNow && fileRef.current) {
      void runPreview(fileRef.current, next, false);
    }
  };

  const handleApplyPendingDecisions = (): void => {
    const curFile = fileRef.current;
    if (!curFile) return;
    void runPreview(curFile, decisionsRef.current, false, true);
  };

  const handleDiscardPendingDecisions = (): void => {
    if (!appliedDecisions) return;
    const restored = cloneRawDecisions(appliedDecisions);
    decisionsRef.current = restored;
    skipDirtyRef.current = false;
    setDecisions(restored);
    setApplyDone(null);
    setOpenUnresolvedDecl(null);
  };

  useEffect(() => {
    if (!preview?.cacheKey || !isServerCompareFilter(outcomeFilter)) {
      setCompareBusy(false);
      return;
    }
    const seeded = preview.comparisonSample ?? [];
    const totalRows = preview.comparisonSummary?.totalRows ?? seeded.length;
    if (offset === 0 && outcomeFilter === 'all' && !transformFilter && !debouncedSearch.trim() && seeded.length > 0 && (totalRows <= seeded.length || seeded.length >= COMPARE_PAGE_SIZE)) {
      setServerCompare({ items: seeded.slice(0, COMPARE_PAGE_SIZE), total: totalRows, fallback: false });
      setCompareBusy(false);
      return;
    }
    const seq = ++compareSeqRef.current;
    setCompareBusy(true);
    void queryRawCleanCompare({
      cacheKey: preview.cacheKey,
      outcome: outcomeFilter,
      transform: transformFilter,
      q: debouncedSearch.trim(),
      offset,
      limit: COMPARE_PAGE_SIZE,
    })
      .then((res) => {
        if (seq !== compareSeqRef.current) return;
        setServerCompare({ items: res.items, total: res.total, fallback: false });
      })
      .catch(() => {
        if (seq !== compareSeqRef.current) return;
        setServerCompare((prev) => ({ ...prev, fallback: true }));
      })
      .finally(() => {
        if (seq === compareSeqRef.current) setCompareBusy(false);
      });
  }, [preview, outcomeFilter, transformFilter, debouncedSearch, offset]);

  // 已核验 / 已标跳过 筛选下，若有行不在前 100 行 comparisonSample 与本地快照中，按行号从服务端补齐快照
  useEffect(() => {
    if (!preview?.cacheKey || isServerCompareFilter(outcomeFilter)) return;
    const targetLines = outcomeFilter === 'verified' ? verifiedLines : skipLines;
    if (targetLines.length === 0) return;
    const known = new Set<number>([
      ...taggedRows.keys(),
      ...serverCompare.items.map((r) => r.line),
      ...(preview.comparisonSample ?? []).map((r) => r.line),
    ]);
    const missingLines = targetLines.filter((ln) => !known.has(ln));
    if (missingLines.length === 0) return;
    let cancelled = false;
    setCompareBusy(true);
    void queryRawCleanCompare({
      cacheKey: preview.cacheKey,
      lines: missingLines,
      limit: missingLines.length,
    })
      .then((res) => {
        if (cancelled || !res?.items?.length) return;
        setTaggedRows((prev) => {
          const next = new Map(prev);
          for (const item of res.items) next.set(item.line, item);
          return next;
        });
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setCompareBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [preview, outcomeFilter, verifiedLines, skipLines, taggedRows, serverCompare.items]);

  const { compareItems, compareTotal } = useMemo(() => {
    if (!preview) return { compareItems: [] as RawCleanCompareRow[], compareTotal: 0 };
    if (preview.cacheKey && isServerCompareFilter(outcomeFilter) && !serverCompare.fallback) {
      return { compareItems: serverCompare.items, compareTotal: serverCompare.total };
    }
    const mergedByLine = new Map<number, RawCleanCompareRow>();
    for (const [ln, r] of taggedRows.entries()) mergedByLine.set(ln, r);
    for (const r of serverCompare.items) mergedByLine.set(r.line, r);
    for (const r of preview.comparisonSample ?? []) mergedByLine.set(r.line, r);
    const filtered = filterSampleRowsLocally(
      [...mergedByLine.values()],
      outcomeFilter,
      transformFilter,
      searchText,
      verifiedSet,
      skipSet,
    );
    return {
      compareItems: filtered.slice(offset, offset + COMPARE_PAGE_SIZE),
      compareTotal: filtered.length,
    };
  }, [preview, outcomeFilter, transformFilter, searchText, offset, verifiedSet, skipSet, serverCompare, taggedRows]);

  if (!serverMode) {
    return (
      <AdminProvider>
        <AdminPageHeader title="全量表清洗工具" meta="独立清洗、前后对比与快速核验" />
        <StaticNotice />
      </AdminProvider>
    );
  }

  if (!canEdit) {
    return (
      <AdminProvider>
        <AdminPageHeader title="全量表清洗工具" meta="独立清洗、前后对比与快速核验" />
        <Alert
          type="info"
          showIcon
          message="当前账号为只读权限：全量表清洗、文件上传与写入价格主表仅对管理员及数据维护人员开放。"
        />
      </AdminProvider>
    );
  }

  const busy = previewBusy || applyBusy || exportBusy || undoBusy || mappingBusy;
  const unskippedErrorCount = preview
    ? Array.isArray(preview.errorLines)
      ? preview.errorLines.reduce((acc, ln) => (skipSet.has(ln) ? acc : acc + 1), 0)
      : Math.max(
          0,
          (preview.validationSummary?.error ?? preview.validationErrors.length) -
            (preview.validationErrors ?? []).filter((e) => e.line != null && skipSet.has(e.line)).length,
        )
    : 0;
  const passingCount = (preview?.validationSummary?.update ?? 0) + (preview?.validationSummary?.new ?? 0);
  const commitBlockedByReplace = updateMode === 'replace' && !replaceConfirmed;
  const replaceBlockingError = updateMode === 'replace' && unskippedErrorCount > 0 && !(decisions.allowPartialReplace && passingCount > 0);
  const upsertBlockingError = updateMode !== 'replace' && unskippedErrorCount > 0 && !(allowPartialUpsert && passingCount > 0);
  const canCommit = Boolean(file && preview && !applyDone && !busy && !commitBlockedByReplace && !replaceBlockingError && !upsertBlockingError);

  const captureTaggedSnapshot = (line: number, rowSnap?: RawCleanCompareRow): void => {
    const hit =
      rowSnap ??
      compareItems.find((r) => r.line === line) ??
      serverCompare.items.find((r) => r.line === line) ??
      (preview?.comparisonSample ?? []).find((r) => r.line === line);
    if (!hit) return;
    setTaggedRows((prev) => {
      const next = new Map(prev);
      next.set(line, hit);
      return next;
    });
  };

  const toggleVerifyLine = (line: number, rowSnap?: RawCleanCompareRow): void => {
    const adding = !verifiedSet.has(line);
    if (adding) captureTaggedSnapshot(line, rowSnap);
    setVerifiedLines((prev) => (prev.includes(line) ? prev.filter((x) => x !== line) : [...prev, line]));
  };

  const toggleSkipLine = (line: number, rowSnap?: RawCleanCompareRow): void => {
    const adding = !skipSet.has(line);
    if (adding) captureTaggedSnapshot(line, rowSnap);
    const nextSkip = skipSet.has(line) ? skipLines.filter((x) => x !== line) : [...skipLines, line];
    const nextDecisions: RawCleanDecisions = { ...decisionsRef.current, skipLines: nextSkip };
    decisionsRef.current = nextDecisions;
    skipDirtyRef.current = true;
    setDecisions(nextDecisions);
    setApplyDone(null);
  };

  const toggleExpandLine = (line: number): void => {
    setExpandedLines((prev) => (prev.includes(line) ? prev.filter((x) => x !== line) : [...prev, line]));
  };

  const handleJumpNextIssue = (): void => {
    const nextLocal = compareItems.find(
      (r) => (r.outcome === 'error' || r.outcome === 'review') && !verifiedSet.has(r.line) && !skipSet.has(r.line),
    );
    if (nextLocal) {
      setExpandedLines((prev) => (prev.includes(nextLocal.line) ? prev : [...prev, nextLocal.line]));
      return;
    }
    if (summary.errorCount > 0 && outcomeFilter !== 'error') {
      setOutcomeFilter('error');
      setOffset(0);
    } else if (summary.reviewCount > 0 && outcomeFilter !== 'review') {
      setOutcomeFilter('review');
      setOffset(0);
    } else {
      message.info('当前筛选范围内已无未核验异常行');
    }
  };

  const handleExport = async (kind: 'cleaned' | 'review' | 'errors'): Promise<void> => {
    if (!file) return;
    setExportBusy(true);
    setError(null);
    try {
      const latestDec = decisionsRef.current;
      const effCacheKey = skipDirtyRef.current || pendingDecisionCount > 0 ? undefined : preview?.cacheKey;
      const outName = await downloadRawCleanXlsx(
        file,
        { ...latestDec, cacheKey: effCacheKey, uploadKey: preview?.uploadKey ?? latestDec.uploadKey },
        kind,
        'xlsx',
      );
      message.success(`已导出 ${outName}`);
    } catch (e) {
      setError(apiErrorText(e));
    } finally {
      setExportBusy(false);
    }
  };

  const handleExportAgentPack = async (): Promise<void> => {
    if (!file && !preview?.cacheKey) return;
    setExportBusy(true);
    setError(null);
    try {
      const latestDec = decisionsRef.current;
      const effCacheKey = skipDirtyRef.current || pendingDecisionCount > 0 ? undefined : preview?.cacheKey;
      const outName = await downloadRawCleanAgentPack(
        file,
        { ...latestDec, uploadKey: preview?.uploadKey ?? latestDec.uploadKey },
        effCacheKey,
      );
      message.success(`已导出 Agent 清洗包：${outName}`);
    } catch (e) {
      setError(apiErrorText(e));
    } finally {
      setExportBusy(false);
    }
  };

  const handleImportMappingFile = async (mf: File): Promise<void> => {
    setMappingBusy(true);
    setError(null);
    try {
      const parsed = await parseRawCleanMappingFile(mf);
      const nextPatch: Partial<RawCleanDecisions> = {
        modelMap: { ...(decisions.modelMap ?? {}), ...(parsed.modelMap ?? {}) },
        specMap: { ...(decisions.specMap ?? {}), ...(parsed.specMap ?? {}) },
        seriesMap: { ...(decisions.seriesMap ?? {}), ...(parsed.seriesMap ?? {}) },
        confirmedNewProducts: Array.from(
          new Set([...(decisions.confirmedNewProducts ?? []), ...(parsed.confirmedNewProducts ?? [])]),
        ),
      };
      applyDecisionPatch(nextPatch, Boolean(file));
      message.success(`已导入确认映射 ${formatInt(parsed.appliedRows)} 条，正重新清洗预览`);
    } catch (e) {
      setError(apiErrorText(e));
    } finally {
      setMappingBusy(false);
    }
  };

  const handleApply = async (): Promise<void> => {
    if (!file || !preview || !canCommit) return;
    window.clearTimeout(skipPreviewTimerRef.current);
    setApplyBusy(true);
    setError(null);
    setApplyDone(null);
    setJobProgress({
      jobId: 'pending-apply',
      kind: 'apply',
      status: 'running',
      stage: 'commit',
      progress: 0.25,
      message: '正在按当前核验与跳过结果写入价格主表…',
    });
    try {
      const latestDec = decisionsRef.current;
      const isDirty = skipDirtyRef.current || pendingDecisionCount > 0;
      const effDecisions: RawCleanDecisions = {
        ...latestDec,
        cacheKey: isDirty ? undefined : preview.cacheKey,
        uploadKey: preview.uploadKey ?? latestDec.uploadKey,
        updateMode: latestDec.updateMode ?? updateMode,
        weekBasis: latestDec.weekBasis ?? weekBasis,
        duplicatePolicy: latestDec.duplicatePolicy ?? dupPolicy,
      };
      const res = await applyRawPriceClean(file, effDecisions, {
        updateMode: effDecisions.updateMode ?? updateMode,
        mode: (effDecisions.updateMode ?? updateMode) === 'replace' ? 'replace' : 'upsert',
        partial: unskippedErrorCount > 0 && ((effDecisions.updateMode ?? updateMode) === 'replace' ? Boolean(latestDec.allowPartialReplace) : allowPartialUpsert),
        onProgress: (st) => setJobProgress(st),
      });
      setApplyDone(res);
      await refreshPack();
      emitAdminBadges({ refresh: true });
      message.success('清洗结果已写入价格主表');
    } catch (e) {
      if (e instanceof AdminApiError && e.results.length > 0) {
        setError(`${apiErrorText(e)}（共 ${e.results.length} 条阻断行，可标为「跳过此行」后重试）`);
      } else {
        setError(apiErrorText(e));
      }
    } finally {
      setApplyBusy(false);
      setJobProgress(null);
    }
  };

  const handleUndoApply = async (): Promise<void> => {
    if (!applyDone?.backupId) return;
    setUndoBusy(true);
    setError(null);
    try {
      await restoreBackup(applyDone.backupId);
      await refreshPack();
      emitAdminBadges({ refresh: true });
      setApplyDone(null);
      message.success('已撤销本次写入并恢复价格主表');
    } catch (e) {
      setError(apiErrorText(e));
    } finally {
      setUndoBusy(false);
    }
  };

  const resolveCountryDecision = (rawName: string, code: string, meta?: ResolvedCountryMeta): void => {
    const nextMap = { ...(decisions.countryMap ?? {}) };
    const nextNew = { ...(decisions.newCountries ?? {}) };
    if (meta?.isNew) {
      nextNew[rawName] = { code: meta.code, name: meta.name, region: meta.region, currency: meta.currency };
      delete nextMap[rawName];
    } else if (code) {
      nextMap[rawName] = { code };
      delete nextNew[rawName];
    } else {
      delete nextMap[rawName];
      delete nextNew[rawName];
    }
    setOpenUnresolvedDecl(null);
    applyDecisionPatch({ countryMap: nextMap, newCountries: nextNew }, false);
  };

  const headerMeta = preview
    ? `${file?.name ?? ''} · 原始 ${formatInt(summary.totalRows)} 行 · 清洗通过 ${formatInt(summary.cleanCount)} · 变换命中 ${formatInt(summary.transformedCount)}`
    : '清洗写入「价格主表」（保留颜色/店铺/采集日期作多候选；材质限穿戴、网络制式限穿戴/平板），完成后经「发布到看板」同步洁净看板';

  const stageItems = [
    { key: 'upload', label: '1. 选择上传', state: file ? 'done' : 'active' },
    { key: 'clean', label: '2. 规则清洗', state: previewBusy ? 'active' : preview ? 'done' : 'idle' },
    { key: 'verify', label: '3. 人工核验', state: applyDone ? 'done' : preview ? 'active' : 'idle' },
    { key: 'apply', label: '4. 导出 / 入库', state: applyBusy ? 'active' : applyDone ? 'done' : 'idle' },
  ] as const;

  const pageFrom = compareTotal === 0 ? 0 : offset + 1;
  const pageTo = Math.min(compareTotal, offset + compareItems.length);
  const issueTotal = summary.errorCount + summary.reviewCount;
  const dimAudit = preview?.dimensionAudit;
  const specAnomalies = preview?.specAnomalies ?? [];
  const agentPackIssueCount = (dimAudit?.summary?.totalIssues ?? 0) + specAnomalies.length;
  const dimCategories = dimAudit
    ? [
        { key: 'missingModels', label: '产品树缺失型号', count: dimAudit.summary.missingModelsInTree, rows: dimAudit.missingModelsInTree.slice(0, 6).map((x) => `${x.brand} ${x.model} (${formatInt(x.rowCount)}行)`) },
        { key: 'missingConfigs', label: '产品树缺失配置', count: dimAudit.summary.missingConfigsInTree, rows: dimAudit.missingConfigsInTree.slice(0, 6).map((x) => `${x.brand} ${x.model} ${x.config1}${x.config2 ? `/${x.config2}` : ''}`) },
        { key: 'orphanModels', label: '产品树多余型号', count: dimAudit.summary.orphanModelsInTree, rows: dimAudit.orphanModelsInTree.slice(0, 6).map((x) => `${x.brand} ${x.model}`) },
        { key: 'brokenBenchmarks', label: '对标表断链', count: dimAudit.summary.brokenBenchmarks, rows: dimAudit.brokenBenchmarks.slice(0, 6).map((x) => `${x.country}: ${x.mainModel} vs ${x.compModel} (${x.reason})`) },
        { key: 'brokenPres', label: '默认呈现断链', count: dimAudit.summary.brokenDefaultPresentations, rows: dimAudit.brokenDefaultPresentations.slice(0, 6).map((x) => `${x.country || '默认'} ${x.industry} ${x.model}${x.config ? ` ${x.config}` : ''}`) },
        { key: 'brokenPlats', label: '国家/平台缺口', count: dimAudit.summary.brokenDefaultPlatforms, rows: dimAudit.brokenDefaultPlatforms.slice(0, 6).map((x) => `${x.country}: ${x.reason}`) },
        { key: 'missingWeeks', label: '时间匹配缺周', count: dimAudit.summary.missingWeeksInTime, rows: dimAudit.missingWeeksInTime.slice(0, 6) },
        { key: 'unmatchedSales', label: '销量未匹配主表', count: dimAudit.summary.unmatchedSalesModels, rows: dimAudit.unmatchedSalesModels.slice(0, 6).map((x) => `${x.country} ${x.brand} ${x.model}`) },
        { key: 'unconfiguredBrands', label: '对比品牌未收录', count: dimAudit.summary.unconfiguredBrands, rows: dimAudit.unconfiguredBrands.slice(0, 6).map((x) => `${x.country} ${x.industry} ${x.brand}`) },
      ].filter((c) => c.count > 0)
    : [];

  return (
    <AdminProvider>
      <AdminPageHeader
        title="全量表清洗工具"
        meta={headerMeta}
        extra={(
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
            <Radio.Group
              size="small"
              optionType="button"
              name="cleaner-wb-update-mode"
              value={updateMode}
              disabled={busy}
              options={UPDATE_MODE_OPTIONS}
              onChange={(e) => applyDecisionPatch({ updateMode: e.target.value as RawUpdateMode }, false)}
            />
            {file && preview && (
              <>
                <Button
                  size="small"
                  icon={<DownloadOutlined />}
                  disabled={busy}
                  data-testid="cleaner-wb-export-cleaned"
                  onClick={() => void handleExport('cleaned')}
                >
                  导出标准价格表
                </Button>
                <Button
                  size="small"
                  disabled={busy}
                  data-testid="cleaner-wb-export-review"
                  onClick={() => void handleExport('review')}
                >
                  待确认清单
                </Button>
                <Button
                  size="small"
                  disabled={busy}
                  data-testid="cleaner-wb-export-errors"
                  onClick={() => void handleExport('errors')}
                >
                  错误明细
                </Button>
                <Button
                  size="small"
                  icon={<FileZipOutlined />}
                  disabled={busy}
                  data-testid="cleaner-wb-export-agent"
                  onClick={() => void handleExportAgentPack()}
                >
                  {agentPackIssueCount > 0 ? `导出 Agent 清洗包 (${formatInt(agentPackIssueCount)})` : '导出 Agent 清洗包'}
                </Button>
                <Button
                  size="small"
                  icon={<UploadOutlined />}
                  disabled={busy}
                  loading={mappingBusy}
                  data-testid="cleaner-wb-import-mapping"
                  onClick={() => mappingInputRef.current?.click()}
                >
                  导入确认映射表
                </Button>
                <input
                  ref={mappingInputRef}
                  type="file"
                  accept=".csv,.xlsx"
                  style={{ display: 'none' }}
                  data-testid="cleaner-wb-mapping-input"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void handleImportMappingFile(f);
                  }}
                />
                <Button
                  size="small"
                  type="primary"
                  disabled={!canCommit}
                  loading={applyBusy}
                  data-testid="cleaner-wb-apply"
                  onClick={() => void handleApply()}
                >
                  {applyDone ? '已写入价格主表' : '写入价格主表'}
                </Button>
              </>
            )}
          </div>
        )}
      />

      <div style={{ display: 'flex', flexDirection: 'column', gap: space.md, minWidth: 0 }}>
        {/* 四阶段清洗工作流与耗时条 */}
        <section
          data-testid="cleaner-wb-stages"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: space.sm,
            padding: `${space.sm}px ${space.md}px`,
            background: color.canvas,
            border: `1px solid ${color.hairline}`,
            borderRadius: radius.card,
            boxShadow: shadow.l1,
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
            {stageItems.map((st, idx) => {
              const isDone = st.state === 'done';
              const isActive = st.state === 'active';
              return (
                <div key={st.key} style={{ display: 'inline-flex', alignItems: 'center', gap: space.sm }}>
                  <span
                    className="tnum"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      height: 22,
                      padding: `0 ${space.sm}px`,
                      borderRadius: radius.pill,
                      fontSize: adminFont.body,
                      fontWeight: isActive ? 600 : 500,
                      background: isActive || isDone ? selectSoft : color.canvasSoft2,
                      color: isActive || isDone ? selectSoftInk : color.mute,
                      border: `1px solid ${isActive ? selectAccent : color.hairline}`,
                    }}
                  >
                    {st.label}
                  </span>
                  {idx < stageItems.length - 1 && (
                    <span aria-hidden style={{ color: color.mute, fontSize: adminFont.note }}>→</span>
                  )}
                </div>
              );
            })}
          </div>
          {preview?.timing && (
            <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
              解析 {preview.timing.parseSec ?? 0}s · 清洗 {preview.timing.cleanSec ?? 0}s · 校验 {preview.timing.validateSec ?? 0}s · 合计 {preview.timing.totalSec ?? 0}s
            </span>
          )}
        </section>

        {/* 实时进度条（解析 / 清洗 / 写入期间亮起） */}
        {(jobProgress || previewBusy || applyBusy) && jobProgress && (
          <BorderBeamBox active={previewBusy || applyBusy} testId="cleaner-wb-progress-box">
            <RawJobProgressBanner jobProgress={jobProgress} />
          </BorderBeamBox>
        )}

        {error && (
          <Alert
            type="error"
            showIcon
            closable
            message={error}
            onClose={() => setError(null)}
            data-testid="cleaner-wb-error"
          />
        )}

        {/* 写入成功回执与一键撤销 */}
        {applyDone && (
          <div
            role="status"
            data-testid="cleaner-wb-apply-done"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: space.sm,
              padding: `${space.sm}px ${space.md}px`,
              background: selectSoft,
              border: `1px solid ${selectAccent}`,
              borderRadius: radius.control,
              fontSize: adminFont.body,
              color: selectSoftInk,
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
              <CheckCircleOutlined />
              <span className="tnum" style={{ fontWeight: 600 }}>
                已写入价格主表：新增 {formatInt(applyDone.summary.new)} 条 · 更新 {formatInt(applyDone.summary.update)} 条 · 未变 {formatInt(applyDone.summary.unchanged)} 条
              </span>
              {applyDone.droppedReview != null && applyDone.droppedReview > 0 && (
                <span className="tnum">· 待人工确认另行保留 {formatInt(applyDone.droppedReview)} 条</span>
              )}
              {applyDone.backupId && (
                <span style={{ fontSize: adminFont.note, color: color.mute }} title={`写前备份 ${applyDone.backupId}`}>
                  （已留写前快照）
                </span>
              )}
            </div>
            {canRestoreBackups(role) && applyDone.backupId && (
              <Button
                size="small"
                icon={<UndoOutlined />}
                loading={undoBusy}
                data-testid="cleaner-wb-undo"
                onClick={() => void handleUndoApply()}
              >
                撤销本次写入
              </Button>
            )}
          </div>
        )}

        {/* 上传与清洗规则条 */}
        <section
          data-testid="cleaner-wb-upload"
          style={{
            background: color.canvas,
            borderRadius: radius.card,
            boxShadow: shadow.l1,
            padding: space.md,
            display: 'flex',
            flexDirection: 'column',
            gap: space.sm,
          }}
        >
          {!file ? (
            <Upload.Dragger
              accept=".xlsx,.csv"
              multiple={false}
              showUploadList={false}
              beforeUpload={handleSelectFile}
            >
              <p className="ant-upload-drag-icon" style={{ marginBottom: space.xs }}>
                <InboxOutlined style={{ color: selectAccent }} />
              </p>
              <p style={{ margin: 0, fontSize: adminFont.title, fontWeight: 600, color: color.ink }}>
                把原始「全量表」xlsx / csv 拖到这里，或点击选择文件
              </p>
              <p style={{ margin: `${space.xs}px 0 0`, fontSize: adminFont.body, color: color.mute }}>
                仅在工作台预清洗与逐行对照核验；确认无误后再按需导出或写入价格主表
              </p>
            </Upload.Dragger>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm, minWidth: 0 }}>
                <StatusTag tone="new">已载入</StatusTag>
                <span style={{ fontSize: adminFont.title, fontWeight: 600, color: color.ink }}>{file.name}</span>
                {preview?.sheet && (
                  <span style={{ fontSize: adminFont.note, color: color.mute }}>工作表：{preview.sheet}</span>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.csv"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const nextF = e.target.files?.[0];
                    if (nextF) handleSelectFile(nextF);
                    e.target.value = '';
                  }}
                />
                <Button size="small" disabled={busy} onClick={() => fileInputRef.current?.click()}>
                  更换全量表
                </Button>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
                <span style={{ fontSize: adminFont.note, color: color.mute }}>周次口径：</span>
                <Radio.Group
                  size="small"
                  optionType="button"
                  name="cleaner-wb-week-basis"
                  value={weekBasis}
                  disabled={busy}
                  options={[
                    { value: 'crawl', label: '按采集日期推周' },
                    { value: 'explicit', label: '按原表周列' },
                  ]}
                  onChange={(e) => applyDecisionPatch({ weekBasis: e.target.value as RawWeekBasis }, false)}
                />
                <span style={{ fontSize: adminFont.note, color: color.mute }}>同键去重：</span>
                <Select
                  size="small"
                  value={dupPolicy}
                  disabled={busy}
                  style={{ width: 132 }}
                  options={[
                    { value: 'last', label: '保留最后一条' },
                    { value: 'first', label: '保留第一条' },
                    { value: 'review', label: '价异转待确认' },
                  ]}
                  onChange={(v) => applyDecisionPatch({ duplicatePolicy: v as RawDuplicatePolicy }, false)}
                />
                <Checkbox
                  checked={Boolean(decisions.autoFixVariants)}
                  disabled={busy}
                  onChange={(e) => applyDecisionPatch({ autoFixVariants: e.target.checked }, false)}
                >
                  <span style={{ fontSize: adminFont.body }}>自动统一型号小变体</span>
                </Checkbox>
                <Checkbox
                  checked={Boolean(decisions.autoDeclareNew)}
                  disabled={busy}
                  onChange={(e) => applyDecisionPatch({ autoDeclareNew: e.target.checked }, false)}
                >
                  <Tooltip title="勾选后，导入时将自动登记新国家（如 CN/中国区）、新平台（如京东）与新型号到对应基础表，无需逐条点确认">
                    <span style={{ fontSize: adminFont.body }}>自动登记新国家/平台/型号</span>
                  </Tooltip>
                </Checkbox>
                {(preview?.savedAliasesApplied ?? 0) > 0 && (
                  <Button
                    size="small"
                    type="link"
                    disabled={busy}
                    onClick={() => {
                      void clearRawCleanAliases()
                        .then(() => {
                          message.success('已清空历史记忆映射');
                          if (file) void runPreview(file, decisions, false);
                        })
                        .catch((err) => setError(apiErrorText(err)));
                    }}
                  >
                    清空历史映射 ({formatInt(preview?.savedAliasesApplied ?? 0)})
                  </Button>
                )}
                <Button
                  size="small"
                  type={pendingDecisionCount > 0 ? 'primary' : 'default'}
                  icon={<ReloadOutlined />}
                  disabled={busy}
                  data-testid="cleaner-wb-reclean"
                  onClick={handleApplyPendingDecisions}
                >
                  {pendingDecisionCount > 0
                    ? `统一生效并重新清洗（${formatInt(pendingDecisionCount)}）`
                    : '重新清洗校验'}
                </Button>
              </div>
            </div>
          )}

          {file && updateMode === 'replace' && (
            <div
              data-testid="cleaner-wb-replace-guard"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: space.sm,
                padding: `${space.sm}px ${space.md}px`,
                background: errorSoft,
                border: `1px solid ${color.error}`,
                borderRadius: radius.control,
                fontSize: adminFont.body,
                color: errorSoftInk,
              }}
            >
              <Checkbox
                checked={replaceConfirmed}
                disabled={busy}
                onChange={(e) => setReplaceConfirmed(e.target.checked)}
              >
                <span style={{ color: errorSoftInk, fontWeight: 500 }}>
                  我已核对「整表替换」：将用本文件全量替换现有价格主表（写前自动生成备份）
                </span>
              </Checkbox>
              {unskippedErrorCount > 0 && (
                <Checkbox
                  checked={Boolean(decisions.allowPartialReplace)}
                  disabled={busy}
                  onChange={(e) => applyDecisionPatch({ allowPartialReplace: e.target.checked }, false)}
                >
                  <span style={{ color: errorSoftInk }}>
                    允许跳过剩余校验失败的 {formatInt(unskippedErrorCount)} 行并仅写入通过行
                  </span>
                </Checkbox>
              )}
            </div>
          )}
          {file && updateMode !== 'replace' && unskippedErrorCount > 0 && (
            <div
              data-testid="cleaner-wb-partial-upsert-guard"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: space.sm,
                padding: `${space.sm}px ${space.md}px`,
                background: color.warningSoft,
                border: `1px solid ${color.warning}`,
                borderRadius: radius.control,
                fontSize: adminFont.body,
                color: color.warningInk,
              }}
            >
              <Checkbox
                checked={allowPartialUpsert}
                disabled={busy}
                onChange={(e) => setAllowPartialUpsert(e.target.checked)}
              >
                <span style={{ color: color.warningInk }}>
                  仍有 {formatInt(unskippedErrorCount)} 行校验未通过：允许自动跳过失败行，仅写入通过的 {formatInt(passingCount)} 行
                </span>
              </Checkbox>
            </div>
          )}
        </section>

        {preview && (
          <>
            {pendingDecisionCount > 0 && (
              <div
                role="status"
                data-testid="cleaner-wb-pending-bar"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: space.sm,
                  padding: `${space.sm}px ${space.md}px`,
                  background: selectSoft,
                  border: `1px solid ${selectAccent}`,
                  borderRadius: radius.control,
                  fontSize: adminFont.body,
                  color: selectSoftInk,
                }}
              >
                <span className="tnum" style={{ fontWeight: 500 }}>
                  已暂存 {formatInt(pendingDecisionCount)} 项清洗/差异处理（尚未重新解析，可全部处理完后一键生效）
                </span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: space.xs }}>
                  <Button
                    size="small"
                    disabled={busy}
                    data-testid="cleaner-wb-discard-pending"
                    onClick={handleDiscardPendingDecisions}
                  >
                    撤销暂存
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    icon={<ReloadOutlined />}
                    disabled={busy}
                    data-testid="cleaner-wb-apply-pending"
                    onClick={handleApplyPendingDecisions}
                  >
                    统一生效并重新清洗（{formatInt(pendingDecisionCount)}）
                  </Button>
                </div>
              </div>
            )}
            {preview.sheetFallback && (
              <Alert
                type="info"
                showIcon
                message={`未找到固定命名工作表，已自动回落读取「${preview.sheet}」`}
              />
            )}

            {/* 4 格可点击质检概览卡 + 命中变换标签 */}
            <section
              data-testid="cleaner-wb-summary"
              style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                  gap: space.sm,
                }}
              >
                {[
                  {
                    key: 'clean' as OutcomeFilter,
                    testId: 'cleaner-wb-card-clean',
                    title: '清洗通过',
                    count: summary.cleanCount,
                    note: preview.incrementalSummary
                      ? `新增 ${formatInt(preview.incrementalSummary.insertedNew)} · 更新 ${formatInt(preview.incrementalSummary.updatedExisting)}`
                      : '可直接进入标准价格主表',
                    toneBg: color.canvas,
                    toneInk: color.ink,
                  },
                  {
                    key: 'transformed' as OutcomeFilter,
                    testId: 'cleaner-wb-card-transformed',
                    title: '自动变换命中',
                    count: summary.transformedCount,
                    note: transformEntries.length > 0 ? `覆盖 ${transformEntries.length} 类字段清洗规则` : '未触发自动变换',
                    toneBg: color.canvas,
                    toneInk: selectSoftInk,
                  },
                  {
                    key: 'review' as OutcomeFilter,
                    testId: 'cleaner-wb-card-review',
                    title: '待人工确认',
                    count: summary.reviewCount,
                    note: summary.reviewCount > 0 ? '缺关键字段 / 未知国家等' : '无待人工确认项',
                    toneBg: summary.reviewCount > 0 ? color.warningSoft : color.canvas,
                    toneInk: summary.reviewCount > 0 ? color.warningInk : color.mute,
                  },
                  {
                    key: 'error' as OutcomeFilter,
                    testId: 'cleaner-wb-card-error',
                    title: '校验未通过',
                    count: summary.errorCount,
                    note: summary.errorCount > 0 ? '名录/汇率/价格区间等规则阻断' : '全部满足价格主表规则',
                    toneBg: summary.errorCount > 0 ? errorSoft : color.canvas,
                    toneInk: summary.errorCount > 0 ? errorSoftInk : color.mute,
                  },
                ].map((card) => {
                  const active = outcomeFilter === card.key;
                  return (
                    <button
                      key={card.key}
                      type="button"
                      data-testid={card.testId}
                      aria-pressed={active}
                      onClick={() => {
                        setOutcomeFilter((prev) => (prev === card.key ? 'all' : card.key));
                        setOffset(0);
                      }}
                      style={{
                        textAlign: 'left',
                        cursor: 'pointer',
                        padding: `${space.sm}px ${space.md}px`,
                        borderRadius: radius.card,
                        background: active ? selectSoft : card.toneBg,
                        border: `1px solid ${active ? selectAccent : color.hairline}`,
                        boxShadow: shadow.l1,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                      }}
                    >
                      <span style={{ fontSize: adminFont.body, color: active ? selectSoftInk : color.body, fontWeight: 500 }}>
                        {card.title}
                      </span>
                      <span
                        className="tnum"
                        style={{
                          fontFamily: font.family,
                          fontSize: adminFont.title,
                          fontWeight: 600,
                          color: active ? selectSoftInk : card.toneInk,
                        }}
                      >
                        {formatInt(card.count)} 行
                      </span>
                      <span style={{ fontSize: adminFont.note, color: color.mute }}>{card.note}</span>
                    </button>
                  );
                })}
              </div>

              {transformEntries.length > 0 && (
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 6,
                    padding: `${space.xs}px ${space.sm}px`,
                    background: color.canvas,
                    border: `1px solid ${color.hairline}`,
                    borderRadius: radius.control,
                  }}
                >
                  <span style={{ fontSize: adminFont.note, color: color.mute }}>按命中清洗规则筛选：</span>
                  {transformEntries.map(([tag, cnt]) => {
                    const active = transformFilter === tag;
                    return (
                      <button
                        key={tag}
                        type="button"
                        data-testid={`cleaner-wb-transform-${tag}`}
                        aria-pressed={active}
                        onClick={() => {
                          setTransformFilter((prev) => (prev === tag ? '' : tag));
                          setOffset(0);
                        }}
                        className="tnum"
                        style={{
                          cursor: 'pointer',
                          height: 22,
                          padding: `0 ${space.sm}px`,
                          borderRadius: radius.pill,
                          fontSize: adminFont.note,
                          border: `1px solid ${active ? selectAccent : color.hairline}`,
                          background: active ? selectSoft : color.canvasSoft2,
                          color: active ? selectSoftInk : color.body,
                          fontWeight: active ? 600 : 400,
                        }}
                      >
                        {tag} · {formatInt(cnt)}
                      </button>
                    );
                  })}
                  {transformFilter && (
                    <Button
                      size="small"
                      type="link"
                      icon={<ClearOutlined />}
                      onClick={() => {
                        setTransformFilter('');
                        setOffset(0);
                      }}
                    >
                      清空规则筛选
                    </Button>
                  )}
                </div>
              )}
            </section>

            {/* 跨表维表体检（保留维表兼容性 + 疑难样本归类 + Agent 闭环入口） */}
            {(dimAudit || specAnomalies.length > 0) && (
              <section
                data-testid="cleaner-wb-dim-audit"
                style={{
                  background: color.canvas,
                  borderRadius: radius.card,
                  border: `1px solid ${color.hairline}`,
                  padding: `${space.sm}px ${space.md}px`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: space.sm,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
                  <button
                    type="button"
                    data-testid="cleaner-wb-dim-audit-toggle"
                    onClick={() => setDimAuditOpen((v) => !v)}
                    style={{
                      cursor: 'pointer',
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: adminFont.body,
                      fontWeight: 600,
                      color: color.ink,
                    }}
                  >
                    {dimAuditOpen ? <DownOutlined style={{ fontSize: 10 }} /> : <RightOutlined style={{ fontSize: 10 }} />}
                    <span>跨表维表体检（保留维表兼容性）</span>
                  </button>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.xs }}>
                    {(dimAudit?.summary.totalIssues ?? 0) === 0 && specAnomalies.length === 0 ? (
                      <StatusTag tone="ok">全部保留维表与主数据兼容</StatusTag>
                    ) : (
                      <>
                        {(dimAudit?.summary.totalIssues ?? 0) > 0 && (
                          <StatusTag tone="warn">
                            <span className="tnum">维表差异 {formatInt(dimAudit?.summary.totalIssues ?? 0)} 项</span>
                          </StatusTag>
                        )}
                        {specAnomalies.length > 0 && (
                          <StatusTag tone="warn">
                            <span className="tnum">规格疑难残余 {formatInt(specAnomalies.length)} 组</span>
                          </StatusTag>
                        )}
                        <Button size="small" icon={<FileZipOutlined />} disabled={busy} onClick={() => void handleExportAgentPack()}>
                          导出给 Agent 出确认清单
                        </Button>
                      </>
                    )}
                  </div>
                </div>

                {(dimAuditOpen || dimCategories.length > 0 || specAnomalies.length > 0) && (dimCategories.length > 0 || specAnomalies.length > 0) && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: space.xs }}>
                    {dimCategories.length > 0 && (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: space.xs }}>
                        {dimCategories.map((cat) => (
                          <div
                            key={cat.key}
                            style={{
                              padding: `${space.xs}px ${space.sm}px`,
                              borderRadius: radius.control,
                              background: color.canvasSoft2,
                              border: `1px solid ${color.hairline}`,
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 2,
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: adminFont.body, fontWeight: 600, color: color.ink }}>
                              <span>{cat.label}</span>
                              <span className="tnum" style={{ color: color.warningInk }}>{formatInt(cat.count)} 项</span>
                            </div>
                            <div style={{ fontSize: adminFont.note, color: color.body }}>
                              {cat.rows.join('；')}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    {specAnomalies.length > 0 && (
                      <div
                        style={{
                          padding: `${space.xs}px ${space.sm}px`,
                          borderRadius: radius.control,
                          background: color.warningSoft,
                          border: `1px solid ${color.warning}`,
                          fontSize: adminFont.note,
                          color: color.warningInk,
                        }}
                      >
                        <span style={{ fontWeight: 600 }}>去重疑难规格样本（前 6 组，共 {formatInt(specAnomalies.length)} 组）：</span>
                        {specAnomalies
                          .slice(0, 6)
                          .map((a) => `${a.brand} ${a.rawModel}「${a.rawSpec || '空'}」(${formatInt(a.rowCount)}行:${a.reasons.join('/')})`)
                          .join('；')}
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}

            {/* 可折叠表头映射 + 国家与实体对齐 */}
            <section
              style={{
                background: color.canvas,
                borderRadius: radius.card,
                border: `1px solid ${color.hairline}`,
                padding: `${space.sm}px ${space.md}px`,
                display: 'flex',
                flexDirection: 'column',
                gap: space.sm,
              }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
                <button
                  type="button"
                  data-testid="cleaner-wb-mapping-toggle"
                  onClick={() => setMappingOpen((v) => !v)}
                  style={{
                    cursor: 'pointer',
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: adminFont.body,
                    fontWeight: 600,
                    color: color.ink,
                  }}
                >
                  {mappingOpen ? <DownOutlined style={{ fontSize: 10 }} /> : <RightOutlined style={{ fontSize: 10 }} />}
                  <span className="tnum">
                    双语表头自动识别（已匹配 {formatInt(preview.columnMapping.length)} 列）
                  </span>
                </button>
                {(preview.unresolvedCountries?.length ?? 0) > 0 && (
                  <StatusTag tone="warn">
                    待确认国家 {(preview.unresolvedCountries ?? []).length} 项
                  </StatusTag>
                )}
              </div>

              {mappingOpen && (
                <div
                  data-testid="cleaner-wb-mapping-list"
                  style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}
                >
                  {preview.columnMapping.map((m, i) => (
                    <span
                      key={`${m.source}-${m.target}-${i}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: `2px ${space.sm}px`,
                        borderRadius: radius.control,
                        background: color.canvasSoft2,
                        border: `1px solid ${color.hairline}`,
                        fontSize: adminFont.note,
                        color: color.body,
                      }}
                    >
                      <span>{m.source}</span>
                      <span aria-hidden style={{ color: color.mute }}>→</span>
                      <span style={{ color: selectSoftInk, fontWeight: 500 }}>{m.target}</span>
                    </span>
                  ))}
                </div>
              )}

              {(preview.unresolvedCountries?.length ?? 0) > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontSize: adminFont.note, color: errorSoftInk }}>
                    未识别国家映射（可逐项选定已有国家或声明为新国家，全部处理完后统一点击「统一生效并重新清洗」）：
                  </div>
                  {(preview.unresolvedCountries ?? []).map((rawC) => {
                    const mappedCode = decisions.countryMap?.[rawC]?.code;
                    const newDecl = decisions.newCountries?.[rawC];
                    const isOpenDecl = openUnresolvedDecl === rawC;
                    const matchedOpt = mappedCode ? canonicalCountryOptions().find((o) => o.value === mappedCode) : undefined;
                    return (
                      <div
                        key={rawC}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          padding: `${space.xs}px ${space.sm}px`,
                          background: color.canvasSoft2,
                          borderRadius: radius.control,
                        }}
                      >
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
                          <span style={{ fontSize: adminFont.body, fontWeight: 500, color: color.ink }}>{rawC}</span>
                          <CanonicalCountrySelect
                            value={mappedCode}
                            placeholder={newDecl ? `已声明新国家：${newDecl.name} (${newDecl.code})` : '映射为已有国家'}
                            ariaLabel={`映射国家 ${rawC}`}
                            style={{ width: 220 }}
                            onChange={(val) => {
                              const code = typeof val === 'string' ? val : val[0] ?? '';
                              const opt = canonicalCountryOptions().find((o) => o.value === code);
                              resolveCountryDecision(rawC, code, opt ? { code, name: opt.name, region: opt.region, currency: opt.currency } : undefined);
                            }}
                          />
                          {matchedOpt && <StatusTag tone="new">已映射 {matchedOpt.name}</StatusTag>}
                          <Button size="small" onClick={() => setOpenUnresolvedDecl(isOpenDecl ? null : rawC)}>
                            {isOpenDecl ? '收起新国家' : '+ 声明新国家'}
                          </Button>
                        </div>
                        {isOpenDecl && (
                          <NewCountryInlineForm
                            initialName={rawC}
                            disabled={busy}
                            onSubmit={(decl) => resolveCountryDecision(rawC, decl.code, { ...decl, isNew: true })}
                            onCancel={() => setOpenUnresolvedDecl(null)}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <EntityReconciliationCard
                entityCheck={preview.entityCheck}
                modelMap={decisions.modelMap}
                confirmedNewProducts={decisions.confirmedNewProducts}
                countryMap={decisions.countryMap}
                newCountries={decisions.newCountries}
                seriesMap={decisions.seriesMap}
                confirmedNewPlatforms={decisions.confirmedNewPlatforms}
                pendingCount={pendingDecisionCount}
                onApplyPending={handleApplyPendingDecisions}
                onDiscardPending={handleDiscardPendingDecisions}
                busy={busy}
                onAdoptSimilar={(sp: EntityCheckSimilarProduct, cand: EntityCheckSimilarCandidate) => {
                  const mKey = `${sp.industry}|${sp.brand}|${sp.rawModel}`;
                  const curDec = decisionsRef.current;
                  const nextMap = { ...(curDec.modelMap ?? {}), [mKey]: { brand: cand.brand, model: cand.model } };
                  const nextConfirmed = (curDec.confirmedNewProducts ?? []).filter((k) => k !== mKey);
                  applyDecisionPatch({ modelMap: nextMap, confirmedNewProducts: nextConfirmed }, false);
                }}
                onConfirmNewProduct={(sp: EntityCheckSimilarProduct, series: string) => {
                  const mKey = `${sp.industry}|${sp.brand}|${sp.rawModel}`;
                  const curDec = decisionsRef.current;
                  const nextConfirmed = Array.from(new Set([...(curDec.confirmedNewProducts ?? []), mKey]));
                  const nextSeries = { ...(curDec.seriesMap ?? {}), [mKey]: series };
                  const nextMap = { ...(curDec.modelMap ?? {}) };
                  delete nextMap[mKey];
                  applyDecisionPatch({ modelMap: nextMap, confirmedNewProducts: nextConfirmed, seriesMap: nextSeries }, false);
                }}
                onUndoSimilarDecision={(sp: EntityCheckSimilarProduct) => {
                  const mKey = `${sp.industry}|${sp.brand}|${sp.rawModel}`;
                  const curDec = decisionsRef.current;
                  const nextMap = { ...(curDec.modelMap ?? {}) };
                  delete nextMap[mKey];
                  const nextSeries = { ...(curDec.seriesMap ?? {}) };
                  delete nextSeries[mKey];
                  const nextConfirmed = (curDec.confirmedNewProducts ?? []).filter((k) => k !== mKey);
                  applyDecisionPatch({ modelMap: nextMap, confirmedNewProducts: nextConfirmed, seriesMap: nextSeries }, false);
                }}
                onSetSeries={(np: EntityCheckNewProduct, series: string) => {
                  const mKey = `${np.industry}|${np.brand}|${np.model}`;
                  const curDec = decisionsRef.current;
                  const nextConfirmed = Array.from(new Set([...(curDec.confirmedNewProducts ?? []), mKey]));
                  const nextSeries = { ...(curDec.seriesMap ?? {}) };
                  if (series) nextSeries[mKey] = series;
                  else delete nextSeries[mKey];
                  const nextMap = { ...(curDec.modelMap ?? {}) };
                  delete nextMap[mKey];
                  skipDirtyRef.current = true;
                  applyDecisionPatch({ modelMap: nextMap, confirmedNewProducts: nextConfirmed, seriesMap: nextSeries }, false);
                }}
                onResolveCountry={(rawName, code, meta) => resolveCountryDecision(rawName, code, meta)}
                onConfirmNewPlatform={(pf: EntityCheckNewPlatform) => {
                  const pk = `${pf.country}|${pf.platform}`;
                  const curDec = decisionsRef.current;
                  const nextPlats = Array.from(new Set([...(curDec.confirmedNewPlatforms ?? []), pk]));
                  applyDecisionPatch({ confirmedNewPlatforms: nextPlats }, false);
                }}
                onUndoNewPlatform={(pf: EntityCheckNewPlatform) => {
                  const pk = `${pf.country}|${pf.platform}`;
                  const curDec = decisionsRef.current;
                  const nextPlats = (curDec.confirmedNewPlatforms ?? []).filter((x) => x !== pk && x !== pf.platform);
                  applyDecisionPatch({ confirmedNewPlatforms: nextPlats }, false);
                }}
              />
            </section>

            {/* 核心：清洗前 ↔ 清洗后对照与快速人工核验区 */}
            <section
              data-testid="cleaner-wb-compare"
              style={{
                background: color.canvas,
                borderRadius: radius.card,
                boxShadow: shadow.l1,
                border: `1px solid ${color.hairline}`,
                padding: space.md,
                display: 'flex',
                flexDirection: 'column',
                gap: space.sm,
                minWidth: 0,
              }}
            >
              {/* 筛选与快速核验栏 */}
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  {(
                    [
                      { key: 'all', label: '全部' },
                      { key: 'transformed', label: '有字段变换' },
                      { key: 'error', label: '校验未通过' },
                      { key: 'review', label: '待人工确认' },
                      { key: 'duplicate_dropped', label: '重复剔除' },
                      { key: 'verified', label: `已核验 (${formatInt(verifiedLines.length)})` },
                      { key: 'skipped', label: `已标跳过 (${formatInt(skipLines.length)})` },
                    ] as { key: OutcomeFilter; label: string }[]
                  ).map((opt) => {
                    const active = outcomeFilter === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        data-testid={`cleaner-wb-filter-${opt.key}`}
                        aria-pressed={active}
                        onClick={() => {
                          setOutcomeFilter(opt.key);
                          setOffset(0);
                        }}
                        className="tnum"
                        style={{
                          cursor: 'pointer',
                          height: 24,
                          padding: `0 ${space.sm}px`,
                          borderRadius: radius.pill,
                          fontSize: adminFont.body,
                          fontWeight: active ? 600 : 400,
                          border: `1px solid ${active ? selectAccent : color.hairline}`,
                          background: active ? selectSoft : color.canvas,
                          color: active ? selectSoftInk : color.body,
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
                  <Input
                    size="small"
                    allowClear
                    value={searchText}
                    prefix={<SearchOutlined style={{ color: color.mute }} />}
                    placeholder="搜索行号 / 型号 / 国家 / 问题…"
                    aria-label="搜索清洗前后记录"
                    data-testid="cleaner-wb-search"
                    style={{ width: 220 }}
                    onChange={(e) => {
                      setSearchText(e.target.value);
                      setOffset(0);
                    }}
                  />
                  <span className="tnum" data-testid="cleaner-wb-verify-counter" style={{ fontSize: adminFont.note, color: color.mute }}>
                    已核验 {formatInt(verifiedLines.length)} / 待重点核验 {formatInt(issueTotal || summary.totalRows)}
                  </span>
                  <Button
                    size="small"
                    icon={<SwapOutlined />}
                    data-testid="cleaner-wb-next-issue"
                    onClick={handleJumpNextIssue}
                  >
                    定位下一条异常
                  </Button>
                </div>
              </div>

              {compareItems.length === 0 ? (
                <div style={{ padding: `${space.lg}px 0` }}>
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={compareBusy ? '正在加载清洗前后对照明细…' : '当前筛选条件下暂无记录'}
                  />
                </div>
              ) : (
                <div style={{ overflowX: 'auto', minWidth: 0 }}>
                  <table
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      fontSize: adminFont.body,
                      color: color.body,
                    }}
                  >
                    <thead>
                      <tr style={{ borderBottom: `1px solid ${color.hairline}`, textAlign: 'left', color: color.mute }}>
                        <th style={{ padding: `${space.xs}px ${space.sm}px`, fontWeight: 500, whiteSpace: 'nowrap' }}>行号</th>
                        <th style={{ padding: `${space.xs}px ${space.sm}px`, fontWeight: 500, whiteSpace: 'nowrap' }}>状态</th>
                        <th style={{ padding: `${space.xs}px ${space.sm}px`, fontWeight: 500 }}>清洗前（原始字段）</th>
                        <th style={{ padding: `${space.xs}px ${space.sm}px`, fontWeight: 500 }}>命中清洗规则</th>
                        <th style={{ padding: `${space.xs}px ${space.sm}px`, fontWeight: 500 }}>清洗后（标准主表口径）</th>
                        <th style={{ padding: `${space.xs}px ${space.sm}px`, fontWeight: 500, textAlign: 'right', whiteSpace: 'nowrap' }}>快速核验</th>
                      </tr>
                    </thead>
                    <tbody>
                      {compareItems.map((row) => {
                        const outMeta = OUTCOME_LABELS[row.outcome];
                        const actMeta = ACTION_LABELS[row.action];
                        const isVerified = verifiedSet.has(row.line);
                        const isSkipped = skipSet.has(row.line);
                        const isExpanded = expandedLines.includes(row.line);
                        const b = row.before ?? {};
                        const a = row.after ?? {};
                        const afterSpec = ['配置1', '配置2', '网络制式', '材质', '颜色']
                          .map((k) => normalizeCmpVal(a[k]))
                          .filter(Boolean)
                          .join(' / ');
                        const diffPairs = isExpanded ? buildFieldDiffPairs(row) : [];
                        const visibleDiffs = diffOnlyChanged ? diffPairs.filter((p) => p.changed) : diffPairs;

                        return (
                          <FragmentedCompareRows
                            key={row.line}
                            row={row}
                            outMeta={outMeta}
                            actMeta={actMeta}
                            isVerified={isVerified}
                            isSkipped={isSkipped}
                            isExpanded={isExpanded}
                            beforeCountry={b['国家/地区'] ?? ''}
                            beforeBrandModel={[b['品牌'], b['型号']].filter(Boolean).join(' ')}
                            beforeSpec={b['型号规格'] ?? ''}
                            beforePrice={b['平台成交价'] ?? ''}
                            beforeWeek={b['时间周期'] || b['采集日期'] || ''}
                            afterCountry={[a['国家名'], a['国家编码']].filter(Boolean).join(' · ')}
                            afterBrandModel={[a['品牌'], a['型号']].filter(Boolean).join(' ')}
                            afterSpec={afterSpec}
                            afterPriceLocal={a['平台成交价'] ? formatTablePrice(a['平台成交价']) : ''}
                            afterPriceUsd={a['平台成交价(美元)'] ? formatTablePrice(a['平台成交价(美元)']) : ''}
                            afterWeek={a['周'] ? weekLabel(a['周']) : a['采集日期'] ?? ''}
                            diffOnlyChanged={diffOnlyChanged}
                            diffPairsCount={diffPairs.length}
                            visibleDiffs={visibleDiffs}
                            onToggleVerify={() => toggleVerifyLine(row.line, row)}
                            onToggleSkip={() => toggleSkipLine(row.line, row)}
                            onToggleExpand={() => toggleExpandLine(row.line)}
                            onToggleDiffMode={() => setDiffOnlyChanged((v) => !v)}
                          />
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* 分页栏 */}
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
                <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
                  共 {formatInt(compareTotal)} 条（当前第 {formatInt(pageFrom)}–{formatInt(pageTo)} 条）
                  {skipLines.length > 0 ? ` · 已标记跳过 ${formatInt(skipLines.length)} 行（导出/写入时生效）` : ''}
                </span>
                {compareTotal > COMPARE_PAGE_SIZE && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: space.xs }}>
                    <Button
                      size="small"
                      disabled={offset <= 0 || compareBusy}
                      onClick={() => setOffset((o) => Math.max(0, o - COMPARE_PAGE_SIZE))}
                    >
                      上一页
                    </Button>
                    <Button
                      size="small"
                      disabled={offset + COMPARE_PAGE_SIZE >= compareTotal || compareBusy}
                      onClick={() => setOffset((o) => o + COMPARE_PAGE_SIZE)}
                    >
                      下一页
                    </Button>
                  </div>
                )}
              </div>
            </section>
          </>
        )}
      </div>
    </AdminProvider>
  );
}

function FragmentedCompareRows({
  row,
  outMeta,
  actMeta,
  isVerified,
  isSkipped,
  isExpanded,
  beforeCountry,
  beforeBrandModel,
  beforeSpec,
  beforePrice,
  beforeWeek,
  afterCountry,
  afterBrandModel,
  afterSpec,
  afterPriceLocal,
  afterPriceUsd,
  afterWeek,
  diffOnlyChanged,
  diffPairsCount,
  visibleDiffs,
  onToggleVerify,
  onToggleSkip,
  onToggleExpand,
  onToggleDiffMode,
}: {
  row: RawCleanCompareRow;
  outMeta: { label: string; tone: TagTone };
  actMeta: { label: string; tone: TagTone };
  isVerified: boolean;
  isSkipped: boolean;
  isExpanded: boolean;
  beforeCountry: string;
  beforeBrandModel: string;
  beforeSpec: string;
  beforePrice: string;
  beforeWeek: string;
  afterCountry: string;
  afterBrandModel: string;
  afterSpec: string;
  afterPriceLocal: string;
  afterPriceUsd: string;
  afterWeek: string;
  diffOnlyChanged: boolean;
  diffPairsCount: number;
  visibleDiffs: FieldDiffPair[];
  onToggleVerify: () => void;
  onToggleSkip: () => void;
  onToggleExpand: () => void;
  onToggleDiffMode: () => void;
}) {
  return (
    <>
      <tr
        data-testid={`cleaner-wb-row-${row.line}`}
        style={{
          borderBottom: isExpanded ? 'none' : `1px solid ${color.hairline}`,
          background: isVerified ? selectSoftFaint : isSkipped ? color.canvasSoft2 : color.canvas,
          opacity: isSkipped ? 0.72 : 1,
          verticalAlign: 'top',
        }}
      >
        <td className="tnum" style={{ padding: `${space.sm}px`, whiteSpace: 'nowrap', color: color.ink, fontWeight: 600 }}>
          第 {formatInt(row.line)} 行
        </td>
        <td style={{ padding: `${space.sm}px`, whiteSpace: 'nowrap' }}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
            <StatusTag tone={outMeta.tone}>{outMeta.label}</StatusTag>
            {isVerified && <StatusTag tone="new">已核验</StatusTag>}
            {isSkipped && <StatusTag tone="neutral">已跳过</StatusTag>}
          </div>
        </td>
        <td style={{ padding: `${space.sm}px`, minWidth: 180 }}>
          <div style={{ color: color.ink, fontWeight: 500 }}>
            {[beforeCountry, beforeBrandModel].filter(Boolean).join(' · ') || '—'}
          </div>
          <div className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
            {[beforeSpec, beforePrice ? `价 ${beforePrice}` : '', beforeWeek].filter(Boolean).join(' | ') || '无额外原字段'}
          </div>
        </td>
        <td style={{ padding: `${space.sm}px`, minWidth: 140 }}>
          {row.transforms.length > 0 ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {row.transforms.slice(0, 4).map((tf) => (
                <span
                  key={tf}
                  style={{
                    display: 'inline-block',
                    padding: '1px 6px',
                    borderRadius: radius.pill,
                    background: selectSoft,
                    color: selectSoftInk,
                    fontSize: adminFont.note,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {tf}
                </span>
              ))}
              {row.transforms.length > 4 && (
                <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
                  +{row.transforms.length - 4}
                </span>
              )}
            </div>
          ) : (
            <span style={{ fontSize: adminFont.note, color: color.mute }}>无字段变换</span>
          )}
        </td>
        <td style={{ padding: `${space.sm}px`, minWidth: 210 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <span style={{ color: color.ink, fontWeight: 500 }}>
              {[afterCountry, afterBrandModel].filter(Boolean).join(' · ') || '—'}
            </span>
            <StatusTag tone={actMeta.tone}>{actMeta.label}</StatusTag>
          </div>
          <div className="tnum" style={{ fontSize: adminFont.note, color: color.body }}>
            {[afterSpec, afterPriceLocal ? `本币 ${afterPriceLocal}` : '', afterPriceUsd ? `$${afterPriceUsd}` : '', afterWeek]
              .filter(Boolean)
              .join(' | ') || '—'}
          </div>
          {row.issues.length > 0 && (
            <div style={{ fontSize: adminFont.note, color: row.outcome === 'error' ? errorSoftInk : color.warningInk, marginTop: 2 }}>
              {row.issues[0]}
            </div>
          )}
        </td>
        <td style={{ padding: `${space.sm}px`, textAlign: 'right', whiteSpace: 'nowrap' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Button
              size="small"
              type={isVerified ? 'primary' : 'default'}
              icon={<CheckCircleOutlined />}
              data-testid={`cleaner-wb-verify-${row.line}`}
              onClick={onToggleVerify}
            >
              {isVerified ? '已核验' : '核验通过'}
            </Button>
            <Button
              size="small"
              icon={<StopOutlined />}
              data-testid={`cleaner-wb-skip-${row.line}`}
              onClick={onToggleSkip}
            >
              {isSkipped ? '取消跳过' : '跳过此行'}
            </Button>
            <Button
              size="small"
              data-testid={`cleaner-wb-expand-${row.line}`}
              onClick={onToggleExpand}
            >
              {isExpanded ? '收起对比' : '逐字段对比'}
            </Button>
          </div>
        </td>
      </tr>

      {isExpanded && (
        <tr data-testid="cleaner-wb-diff-panel" style={{ borderBottom: `1px solid ${color.hairline}`, background: color.canvasSoft2 }}>
          <td colSpan={6} style={{ padding: `${space.sm}px ${space.md}px` }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: space.xs }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
                <span className="tnum" style={{ fontSize: adminFont.note, fontWeight: 600, color: color.ink }}>
                  第 {formatInt(row.line)} 行 · 清洗前后逐字段对照（共 {formatInt(diffPairsCount)} 项标准字段）
                </span>
                <Button
                  size="small"
                  data-testid="cleaner-wb-diff-mode"
                  onClick={onToggleDiffMode}
                >
                  {diffOnlyChanged ? '显示全部字段' : '仅看变化字段'}
                </Button>
              </div>

              {row.issues.length > 0 && (
                <div
                  style={{
                    padding: `${space.xs}px ${space.sm}px`,
                    borderRadius: radius.control,
                    background: row.outcome === 'error' ? errorSoft : color.warningSoft,
                    color: row.outcome === 'error' ? errorSoftInk : color.warningInk,
                    fontSize: adminFont.note,
                  }}
                >
                  异常原因：{row.issues.join('；')}
                  {row.suggestions && row.suggestions.length > 0 ? ` · 建议：${row.suggestions.join('；')}` : ''}
                </div>
              )}

              {visibleDiffs.length === 0 ? (
                <div style={{ fontSize: adminFont.note, color: color.mute }}>
                  该行清洗前后字段值无变化（可点击右上「显示全部字段」查看完整字段）。
                </div>
              ) : (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '140px minmax(0, 1fr) 24px minmax(0, 1fr) 72px',
                    gap: '4px 8px',
                    alignItems: 'center',
                    fontSize: adminFont.note,
                  }}
                >
                  <span style={{ color: color.mute, fontWeight: 500 }}>字段</span>
                  <span style={{ color: color.mute, fontWeight: 500 }}>清洗前（原表）</span>
                  <span aria-hidden />
                  <span style={{ color: color.mute, fontWeight: 500 }}>清洗后（标准表）</span>
                  <span style={{ color: color.mute, fontWeight: 500 }}>变更</span>

                  {visibleDiffs.map((pair) => (
                    <DiffGridRow key={pair.key} pair={pair} />
                  ))}
                </div>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function DiffGridRow({ pair }: { pair: FieldDiffPair }) {
  return (
    <>
      <span style={{ color: color.ink, fontWeight: 500 }}>{pair.label}</span>
      <span
        className="tnum"
        style={{
          color: pair.changed ? color.mute : color.body,
          textDecoration: pair.changed && pair.before ? 'line-through' : 'none',
          wordBreak: 'break-all',
        }}
      >
        {pair.before || '（空）'}
      </span>
      <span aria-hidden style={{ color: color.mute, textAlign: 'center' }}>→</span>
      <span
        className="tnum"
        style={{
          padding: pair.changed ? '1px 6px' : undefined,
          borderRadius: radius.control,
          background: pair.changed ? selectSoft : 'transparent',
          color: pair.changed ? selectSoftInk : color.body,
          fontWeight: pair.changed ? 600 : 400,
          wordBreak: 'break-all',
        }}
      >
        {pair.after || '（空）'}
      </span>
      <span>
        {pair.changed ? <StatusTag tone="new">已清洗</StatusTag> : <StatusTag tone="neutral">一致</StatusTag>}
      </span>
    </>
  );
}
