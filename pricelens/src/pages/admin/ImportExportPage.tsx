// ============================================================
// 数据管理台 · 导入导出（2026-12-10 收窄重构）：
//  · 价格导入（ImportPanel）只接收两类系统标准表，拒绝原始「全量表」（全量表清洗已独立到 tools/raw-cleaner/ + Agent）：
//    1) 前端展示标准表（30 列 看板价格表，含店铺，不含颜色/版本/版本说明/采信）→ 维表影响核对 → 直接写入「展示明细」并即时刷新看板；
//    2) Raw 标准价格表（含店铺/颜色/采集日期等候选字段，价格主表）→ 维表影响核对 → 进入「Raw 清洗确认」由人裁决后写入展示明细。
//  · 无论「按行更新」还是「整表替换」，均完整支持在维表影响核对卡原地处理：
//    相似型号归一 / 全新产品补系列 / 已有型号新配置补入产品树或纠偏 / 国家映射与新增 / 新平台确认 / 新周次提示。
//  · OtherTablesIO：其他 11 张系统表的模板导出与导入。
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, Input, Modal, Radio, Select, Space, Table, Upload } from 'antd';
import { DownloadOutlined, EditOutlined, InboxOutlined, UndoOutlined } from '@ant-design/icons';
import {
  ADMIN_TABLES,
  AdminApiError,
  DISPLAY_PRICE_TABLE,
  apiErrorText,
  detectPriceUploadFormat,
  dismissImportReviewBatch,
  downloadExport,
  exportUrl,
  fetchImportReviewBatches,
  importFile,
  queryTable,
  refreshNote,
  refreshPack,
  restoreBackup,
  rowsToCsv,
  type AdminTable,
  type EntityCheckNewBrand,
  type EntityCheckNewConfig,
  type EntityCheckNewConfigOption,
  type EntityCheckNewPlatform,
  type EntityCheckNewProduct,
  type EntityCheckSimilarCandidate,
  type EntityCheckSimilarProduct,
  type ImportOptions,
  type ImportResult,
  type ImportReviewBatch,
  type PriceUploadFormatKind,
  type RawCleanDecisions,
  type RowResult,
  type TableRow,
  type WriteSideEffects,
} from '../../data/adminApi';
import { dimRegion } from '../../data';
import { brandLabelOf } from '../../dataModel/displayName';
import { canRestoreBackups, useRole } from '../../access/role';
import { color, errorSoft, errorSoftInk, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { AdminCard, StatusTag, adminFont, countryNameOf, formatInt, weekLabel, type TagTone } from './adminUi';
import { ADMIN_INDUSTRIES } from './adminIndustries';
import { isServiceMode, registerReloadDirtyCheck } from '../../data/serviceMode';
import { registerLeaveGuard } from '../../state/PageContext';
import { writeUrlPatch } from '../../state/urlSync';
import { estimateImportSideEffects, hasImportSideEffects, loadSideEffectTables, type SideEffectTables } from './importSideEffects';
import { localizeReason } from './useDraftRows';
import { canonicalCountryOptions } from './CanonicalFieldControls';
import {
  EntityReconciliationCard,
  type ResolvedCountryMeta,
  type StagedConfigDecision,
  type StagedSimilarDecision,
} from './EntityReconciliationCard';
import BorderBeamBox from '../../components/leibox/BorderBeamBox';
import { confirmCancelDefaults } from '../../components/confirmAction';

const STATUS: Record<RowResult['status'], { label: string; tone: TagTone }> = {
  update: { label: '更新', tone: 'ok' },
  new: { label: '新增', tone: 'new' },
  unchanged: { label: '未变', tone: 'neutral' },
  error: { label: '错误', tone: 'error' },
};

const origLineNote = (n: number, map: Map<number, number> | null): string | null => {
  const m = map?.get(n);
  return m != null && m !== n ? `原文件第 ${m} 行` : null;
};
const localizeReasons = (results: RowResult[], map: Map<number, number> | null): RowResult[] =>
  results.map((r) => ({ ...r, reasons: r.reasons.map((t) => localizeReason(t, (n) => origLineNote(n, map))) }));

/** 「其他表」= 除价格两张表与已停用配置入口的「国家产业默认呈现」外的系统表 */
export const OTHER_TABLES: AdminTable[] = ADMIN_TABLES.filter(
  (t) => t !== '价格主表' && t !== DISPLAY_PRICE_TABLE && t !== '国家产业默认呈现',
);

const isPriceTableName = (t: AdminTable): boolean => t === '价格主表' || t === DISPLAY_PRICE_TABLE;

export interface ImportDoneInfo {
  targetTable: AdminTable;
  sideEffects?: WriteSideEffects;
  action?: 'import' | 'undo';
}

export interface ImportPanelProps {
  /** 提供的表（多于一张非价格表时出表选择框；仅传价格表时启用 Raw/展示双标准自动识别） */
  tables: AdminTable[];
  canEdit: boolean;
  /** 默认选中的表 */
  defaultTable?: AdminTable;
  /** 任一次入库 / 撤销完成后回调（合并页用它刷新表格 / Raw 待确认计数） */
  onDone?: (info?: ImportDoneInfo) => void | Promise<void>;
  /** 导入 Raw 标准表成功后引导前往「Raw 清洗确认」 */
  onGoRawClean?: () => void;
  /** 运营台快捷导入仅增量更新，展示表入库后可单独触发线上发布。 */
  onPublishOnline?: () => void;
  /** 存在 规格变动预警时引导前往「规格碎片体检」 */
  onOpenSpecGovernance?: () => void;
  /** 新增产品入产品树后，引导前往「产品覆盖 / 竞品对标」补齐传播名或对标 */
  onNavigateSection?: (section: 'tree' | 'benchmark' | 'defaults') => void;
  /** 试运行校验 / 提交入库 / 撤销恢复进行中状态变更通知（供宿主弹窗在写入期间锁定关闭） */
  onBusyChange?: (busy: boolean) => void;
  /** 弹层里不重复包卡片标题 */
  bare?: boolean;
}

const TABLE_HAS_COUNTRY: ReadonlySet<AdminTable> = new Set([
  '看板价格表',
  '价格主表',
  '销量表',
  '对标表',
  '大促表',
  '链接运营表',
  '国家默认平台',
  '国家产业默认呈现',
  '对比品牌配置',
  '补采任务',
]);

const TABLE_HAS_INDUSTRY: ReadonlySet<AdminTable> = new Set([
  '看板价格表',
  '价格主表',
  '销量表',
  '档位阶梯',
  '产品树',
  '链接运营表',
  '国家产业默认呈现',
  '对比品牌配置',
  '补采任务',
]);

/** 通用导入流水线（价格双标准表 / 其他表共用）；canEdit=false 或静态模式不渲染 */
export function ImportPanel({
  tables,
  canEdit,
  defaultTable,
  onDone,
  onGoRawClean,
  onPublishOnline,
  onOpenSpecGovernance,
  onNavigateSection,
  onBusyChange,
  bare,
}: ImportPanelProps) {
  const { message, modal } = App.useApp();
  const role = useRole();
  const canUndo = canRestoreBackups(role);
  const priceMode = tables.every(isPriceTableName);
  const [table, setTable] = useState<AdminTable>(defaultTable ?? tables[0]);
  const [detectedFormat, setDetectedFormat] = useState<{
    kind: PriceUploadFormatKind;
    matchedColumns: string[];
  } | null>(null);
  const [rawFullRejected, setRawFullRejected] = useState<{
    sheet?: string;
    matchedColumns?: string[];
    message: string;
  } | null>(null);
  const [mode, setMode] = useState<ImportOptions['mode']>('upsert');
  const [reviewBatches, setReviewBatches] = useState<ImportReviewBatch[]>([]);
  const [stdCountryMap, setStdCountryMap] = useState<RawCleanDecisions['countryMap']>({});
  const [stdNewCountries, setStdNewCountries] = useState<RawCleanDecisions['newCountries']>({});
  const [stdSeriesMap, setStdSeriesMap] = useState<RawCleanDecisions['seriesMap']>({});
  const [stdConfirmedPlatforms, setStdConfirmedPlatforms] = useState<string[]>([]);
  const [stdConfirmedConfigs, setStdConfirmedConfigs] = useState<string[]>([]);
  // 2026-12-14：实体核对与建议替换全部改为本地批量暂存，选完多项后一次性提交重跑 dryRun，避免逐点击耗时
  const [stagedSimilar, setStagedSimilar] = useState<
    Record<string, { item: EntityCheckSimilarProduct; decision: StagedSimilarDecision }>
  >({});
  const [stagedSeries, setStagedSeries] = useState<Record<string, { item: EntityCheckNewProduct; series: string }>>({});
  const [stagedConfigs, setStagedConfigs] = useState<
    Record<string, { item: EntityCheckNewConfig; decision: StagedConfigDecision }>
  >({});
  const [stagedPlatforms, setStagedPlatforms] = useState<Record<string, EntityCheckNewPlatform>>({});
  const [stagedCountries, setStagedCountries] = useState<
    Record<string, { rawName: string; code: string; meta?: ResolvedCountryMeta }>
  >({});
  const [stagedSuggestions, setStagedSuggestions] = useState<
    Record<string, { line: number; field: string; value: string }>
  >({});
  const [stagedBrands, setStagedBrands] = useState<
    Record<string, { item: EntityCheckNewBrand; defaultSeries: string }>
  >({});
  const [stagedRowEdits, setStagedRowEdits] = useState<Record<number, Record<string, string>>>({});
  const [onlyErrorRows, setOnlyErrorRows] = useState(false);
  const [editingRowModal, setEditingRowModal] = useState<{
    line: number;
    origLine: number;
    reasons: string[];
    draft: Record<string, string>;
  } | null>(null);
  const [dismissingAllBatches, setDismissingAllBatches] = useState(false);
  const [dismissingBatchId, setDismissingBatchId] = useState<string | null>(null);
  const importActionBusyRef = useRef(false);
  const dismissBatchBusyRef = useRef(false);
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);
  const [file, setFile] = useState<Blob | null>(null);
  const [fileName, setFileName] = useState('');
  const rawFileRef = useRef<Blob | null>(null);
  const rawFileNameRef = useRef('');
  const [dryBusy, setDryBusy] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const busy = dryBusy || committing || restoring;
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  useEffect(() => {
    onBusyChangeRef.current?.(busy);
    return () => {
      if (busy) onBusyChangeRef.current?.(false);
    };
  }, [busy]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{
    targetTable: AdminTable;
    backupId: string | null;
    summary: ImportResult['summary'];
    sideEffects?: WriteSideEffects;
    specDriftSummary?: {
      driftCount: number;
      missingActiveCount: number;
      sampleModels: string[];
    };
    autoPublished?: boolean;
    restored?: boolean;
  } | null>(null);
  const [tableRows, setTableRows] = useState<number | null>(null);
  const [sideTables, setSideTables] = useState<SideEffectTables | null>(null);
  const parsed = useRef<{ columns: string[]; rows: { line: number; origLine: number; row: TableRow }[] } | null>(null);
  const [lineMap, setLineMap] = useState<Map<number, number> | null>(null);
  const drySeqRef = useRef(0);

  useEffect(
    () => () => {
      drySeqRef.current += 1;
    },
    [],
  );

  const hasStagedImport = Boolean(file && !done);
  const hasStagedImportRef = useRef(false);
  hasStagedImportRef.current = hasStagedImport;

  useEffect(() => {
    if (!hasStagedImport) return;
    const unregisterDirty = registerReloadDirtyCheck(() => hasStagedImportRef.current);
    const unregisterLeave = !bare
      ? registerLeaveGuard(
          () =>
            !hasStagedImportRef.current ||
            window.confirm('当前有尚未确认入库的导入校验与维表核对结果，离开后将丢失。确定离开？'),
        )
      : null;
    const onUnload = (e: BeforeUnloadEvent): void => {
      if (hasStagedImportRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      unregisterDirty();
      unregisterLeave?.();
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [hasStagedImport, bare]);

  useEffect(() => {
    if (!priceMode || !isServiceMode() || typeof fetchImportReviewBatches !== 'function') return;
    let alive = true;
    void fetchImportReviewBatches()
      .then((list) => {
        if (alive) setReviewBatches(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [priceMode]);

  const reset = (): void => {
    drySeqRef.current += 1;
    setDryBusy(false);
    setResult(null);
    setError(null);
    setFile(null);
    setFileName('');
    rawFileRef.current = null;
    rawFileNameRef.current = '';
    setDone(null);
    setLineMap(null);
    setTableRows(null);
    setSideTables(null);
    setDetectedFormat(null);
    setRawFullRejected(null);
    setStdCountryMap({});
    setStdNewCountries({});
    setStdSeriesMap({});
    setStdConfirmedPlatforms([]);
    setStdConfirmedConfigs([]);
    setStagedSimilar({});
    setStagedSeries({});
    setStagedConfigs({});
    setStagedPlatforms({});
    setStagedCountries({});
    setStagedSuggestions({});
    setStagedBrands({});
    setStagedRowEdits({});
    setOnlyErrorRows(false);
    setEditingRowModal(null);
    setReplaceConfirmed(false);
    parsed.current = null;
  };

  const clearAllStaged = (): void => {
    setStagedSimilar({});
    setStagedSeries({});
    setStagedConfigs({});
    setStagedPlatforms({});
    setStagedCountries({});
    setStagedSuggestions({});
    setStagedBrands({});
    setStagedRowEdits({});
  };

  const runDry = async (
    body: Blob,
    t: AdminTable = table,
    m: ImportOptions['mode'] = mode,
    mapOverride: Map<number, number> | null = lineMap,
    autoDetect = false,
  ): Promise<void> => {
    const seq = ++drySeqRef.current;
    setDryBusy(true);
    setError(null);
    setRawFullRejected(null);
    setDone(null);
    let effTable: AdminTable = t;
    try {
      if (autoDetect && priceMode && typeof detectPriceUploadFormat === 'function') {
        try {
          const fmt = await detectPriceUploadFormat(body);
          if (seq !== drySeqRef.current) return;
          if (fmt.kind === 'raw_full_table') {
            setDetectedFormat({ kind: 'raw_full_table', matchedColumns: fmt.matchedColumns ?? [] });
            setResult(null);
            setFile(null);
            rawFileRef.current = null;
            setRawFullRejected({
              sheet: fmt.sheet ?? undefined,
              matchedColumns: fmt.matchedColumns,
              message:
                '主系统数据管理台不再内嵌原始「全量表」清洗。请先使用独立清洗工具（tools/raw-cleaner/clean_cli.py）或交由内部 Agent 清洗为「Raw 标准价格表（含颜色/版本）」或「30 列前端展示表」后再导入。',
            });
            return;
          }
          if (fmt.kind === 'display' && fmt.targetTable === DISPLAY_PRICE_TABLE) {
            effTable = DISPLAY_PRICE_TABLE;
            setTable(DISPLAY_PRICE_TABLE);
            setDetectedFormat({ kind: 'display', matchedColumns: [] });
          } else if (fmt.kind === 'raw_standard' && fmt.targetTable === '价格主表') {
            effTable = '价格主表';
            setTable('价格主表');
            setDetectedFormat({ kind: 'raw_standard', matchedColumns: fmt.matchedColumns ?? [] });
          } else {
            setDetectedFormat(null);
          }
        } catch (detErr) {
          if (seq !== drySeqRef.current) return;
          // 兼容单测或老后端未挂载 /api/price/detect-format：回落到原表直调 dryRun
          if (!(detErr instanceof AdminApiError && (detErr.status === 404 || detErr.status === 0))) {
            setError(apiErrorText(detErr));
            return;
          }
        }
      }

      const r = await importFile(effTable, body, { mode: m, dryRun: true, echo: true });
      if (seq !== drySeqRef.current) return;
      parsed.current =
        r.columns && r.parsedRows
          ? { columns: r.columns, rows: r.parsedRows.map((x) => ({ ...x, origLine: mapOverride?.get(x.line) ?? x.line })) }
          : null;
      let entityCheck = r.entityCheck;
      if (onPublishOnline && m === 'upsert' && entityCheck?.missingActiveSpecs?.length) {
        // 补采表不承诺覆盖整个型号。只保留本批有新规格替代证据的提示。
        const missingActiveSpecs = entityCheck.missingActiveSpecs.filter(item => item.hasDriftReplacement);
        entityCheck = {
          ...entityCheck, missingActiveSpecs,
          summary: { ...entityCheck.summary, missingActiveSpecCount: missingActiveSpecs.length },
        };
      }
      setResult({ ...r, entityCheck, results: localizeReasons(r.results, mapOverride) });
      const sideP = isPriceTableName(effTable) ? loadSideEffectTables().catch(() => null) : Promise.resolve(null);
      const total = await queryTable(effTable, { limit: 1 });
      if (seq !== drySeqRef.current) return;
      setTableRows(total.total);
      const resolvedSide = await sideP;
      if (seq !== drySeqRef.current) return;
      setSideTables(resolvedSide);
    } catch (e) {
      if (seq !== drySeqRef.current) return;
      setResult(null);
      if (e instanceof AdminApiError && e.code === 'raw_full_table_detected') {
        const sheet = typeof e.meta?.sheet === 'string' ? e.meta.sheet : undefined;
        const matched = Array.isArray(e.meta?.matchedColumns) ? e.meta.matchedColumns.map(String) : undefined;
        setDetectedFormat({ kind: 'raw_full_table', matchedColumns: matched ?? [] });
        setRawFullRejected({ sheet, matchedColumns: matched, message: e.message });
        return;
      }
      setError(apiErrorText(e));
    } finally {
      if (seq === drySeqRef.current) setDryBusy(false);
    }
  };

  const commit = async (partial: boolean): Promise<void> => {
    if (!file || importActionBusyRef.current) return;
    if ((mode === 'replace' || mode === 'replace_scope') && partial) return;
    importActionBusyRef.current = true;
    setCommitting(true);
    setError(null);
    const ec = result?.entityCheck;
    const driftList = (ec?.newFullSpecs ?? []).filter((x) => x.isSuspectedDrift);
    const allNewFullSpecs = ec?.newFullSpecs ?? [];
    const missingList = ec?.missingActiveSpecs ?? [];
    const driftCount = driftList.length || allNewFullSpecs.length;
    const missingActiveCount = missingList.length;
    const sampleModels = Array.from(
      new Set([
        ...driftList.map((x) => `${x.brand} ${x.model}`.trim()),
        ...allNewFullSpecs.map((x) => `${x.brand} ${x.model}`.trim()),
        ...missingList.map((x) => `${x.brand} ${x.model}`.trim()),
      ].filter(Boolean)),
    );
    const specDriftSummary =
      driftCount > 0 || missingActiveCount > 0
        ? { driftCount, missingActiveCount, sampleModels }
        : undefined;
    try {
      const r = await importFile(table, file, { mode, dryRun: false, partial });
      const refreshed = await refreshPack(table === '价格主表' ? 'draft' : undefined);
      setDone({
        targetTable: table,
        backupId: r.backupId,
        summary: r.summary,
        sideEffects: r.sideEffects,
        specDriftSummary,
        autoPublished: r.autoPublished,
      });
      setResult(null);
      const msg =
        table === '价格主表'
          ? `Raw 标准表已入库待确认，备份编号 ${r.backupId ?? '—'}`
          : table === DISPLAY_PRICE_TABLE
            ? `展示明细导入完成，备份编号 ${r.backupId ?? '—'}${refreshNote(refreshed)}`
            : `数据导入完成，备份编号 ${r.backupId ?? '—'}${refreshNote(refreshed)}`;
      if (refreshed.ok || table === '价格主表') message.success(msg);
      else message.warning(msg);
      await onDone?.({ targetTable: table, sideEffects: r.sideEffects, action: 'import' });
    } catch (e) {
      if (e instanceof AdminApiError && e.results.length) {
        setResult({
          results: localizeReasons(e.results, lineMap),
          summary: e.summary ?? { update: 0, new: 0, unchanged: 0, error: 0 },
          backupId: null,
        });
      }
      setError(localizeReason(apiErrorText(e), reasonNote));
    } finally {
      importActionBusyRef.current = false;
      setCommitting(false);
    }
  };

  const undo = (): void => {
    if (!done?.backupId || importActionBusyRef.current) return;
    modal.confirm({
      ...confirmCancelDefaults,
      title: '撤销这次导入？',
      content: `将把表恢复到导入前（备份 ${done.backupId}）。恢复前会再备份一次当前表，可再次恢复。`,
      okText: '撤销导入',
      cancelText: '取消',
      onOk: async () => {
        if (importActionBusyRef.current) return;
        importActionBusyRef.current = true;
        setRestoring(true);
        try {
          await restoreBackup(done.backupId!);
          const refreshed = await refreshPack(done.targetTable === '价格主表' ? 'draft' : undefined);
          setDone({ ...done, restored: true });
          const msg = refreshed.ok ? '已撤销这次导入，表与图表已恢复' : `已撤销这次导入${refreshNote(refreshed)}`;
          if (refreshed.ok) message.success(msg);
          else message.warning(msg);
          await onDone?.({ targetTable: done.targetTable, action: 'undo' });
        } catch (e) {
          message.error(apiErrorText(e));
        } finally {
          importActionBusyRef.current = false;
          setRestoring(false);
        }
      },
    });
  };

  const reDryRunParsed = async (cols: string[], rows: TableRow[], labelSuffix: string): Promise<void> => {
    const p = parsed.current;
    if (!p) return;
    const nextMap = new Map(p.rows.map((x, i) => [i + 2, x.origLine]));
    const blob = rowsToCsv(cols, rows);
    const seq = ++drySeqRef.current;
    setDryBusy(true);
    setError(null);
    try {
      const r = await importFile(table, blob, { mode, dryRun: true, echo: true });
      if (seq !== drySeqRef.current) return;
      setFile(blob);
      setLineMap(nextMap);
      const cleanBase = fileName.replace(/（(?:已统一标准品名|已替换建议值|已映射国家|已补充系列|已声明平台|已处理配置|已批量应用核对变更)）$/, '');
      setFileName(`${cleanBase}（${labelSuffix}）`);
      parsed.current =
        r.columns && r.parsedRows
          ? { columns: r.columns, rows: r.parsedRows.map((x) => ({ ...x, origLine: nextMap.get(x.line) ?? x.line })) }
          : null;
      setResult({ ...r, results: localizeReasons(r.results, nextMap) });
      clearAllStaged();
    } catch (e) {
      if (seq !== drySeqRef.current) return;
      setError(apiErrorText(e));
    } finally {
      if (seq === drySeqRef.current) setDryBusy(false);
    }
  };

  const stageAdoptSimilar = (sp: EntityCheckSimilarProduct, cand: EntityCheckSimilarCandidate): void => {
    const key = `${sp.industry}|${sp.brand}|${sp.rawModel}`;
    setStagedSimilar((prev) => ({ ...prev, [key]: { item: sp, decision: { type: 'adopt', cand } } }));
  };

  const stageConfirmNewProduct = (sp: EntityCheckSimilarProduct, series: string): void => {
    const key = `${sp.industry}|${sp.brand}|${sp.rawModel}`;
    const trimmed = series.trim() || sp.candidates[0]?.series || sp.rawModel;
    setStagedSimilar((prev) => ({ ...prev, [key]: { item: sp, decision: { type: 'new_product', series: trimmed } } }));
  };

  const clearSimilarStage = (sp: EntityCheckSimilarProduct): void => {
    const key = `${sp.industry}|${sp.brand}|${sp.rawModel}`;
    setStagedSimilar((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const stageBatchAdoptSimilar = (items: { item: EntityCheckSimilarProduct; cand: EntityCheckSimilarCandidate }[]): void => {
    if (!items.length) return;
    setStagedSimilar((prev) => {
      const next = { ...prev };
      for (const { item, cand } of items) {
        const key = `${item.industry}|${item.brand}|${item.rawModel}`;
        next[key] = { item, decision: { type: 'adopt', cand } };
      }
      return next;
    });
  };

  const stageBatchConfirmNewProducts = (items: { item: EntityCheckSimilarProduct; series: string }[]): void => {
    if (!items.length) return;
    setStagedSimilar((prev) => {
      const next = { ...prev };
      for (const { item, series } of items) {
        const key = `${item.industry}|${item.brand}|${item.rawModel}`;
        if (!next[key]) {
          next[key] = { item, decision: { type: 'new_product', series: series.trim() || item.rawModel } };
        }
      }
      return next;
    });
  };

  const stageResolveCountry = (rawName: string, code: string, meta?: ResolvedCountryMeta): void => {
    setStagedCountries((prev) => {
      const next = { ...prev };
      if (!code && !meta?.isNew) delete next[rawName];
      else next[rawName] = { rawName, code, meta };
      return next;
    });
  };

  const stageSeriesEntity = (np: EntityCheckNewProduct, series: string): void => {
    if (!isPriceTableName(table)) return;
    const key = `${np.industry}|${np.brand}|${np.model}`;
    const trimmed = series.trim() || np.model;
    setStagedSeries((prev) => ({ ...prev, [key]: { item: np, series: trimmed } }));
  };

  const stageBatchApplySeries = (items: { item: EntityCheckNewProduct; series: string }[]): void => {
    if (!isPriceTableName(table) || !items.length) return;
    setStagedSeries((prev) => {
      const next = { ...prev };
      for (const { item, series } of items) {
        const key = `${item.industry}|${item.brand}|${item.model}`;
        next[key] = { item, series: series.trim() || item.model };
      }
      return next;
    });
  };

  const stageConfirmNewConfig = (nc: EntityCheckNewConfig): void => {
    if (!isPriceTableName(table)) return;
    const cKey = `${nc.industry}|${nc.brand}|${nc.model}|${nc.cfg1}|${nc.cfg2}|${nc.cfg3}|${nc.cfg4}`;
    setStagedConfigs((prev) => ({ ...prev, [cKey]: { item: nc, decision: { type: 'confirm' } } }));
  };

  const stageReplaceNewConfig = (nc: EntityCheckNewConfig, target: EntityCheckNewConfigOption): void => {
    if (!isPriceTableName(table)) return;
    const cKey = `${nc.industry}|${nc.brand}|${nc.model}|${nc.cfg1}|${nc.cfg2}|${nc.cfg3}|${nc.cfg4}`;
    setStagedConfigs((prev) => ({ ...prev, [cKey]: { item: nc, decision: { type: 'replace', target } } }));
  };

  const clearConfigStage = (nc: EntityCheckNewConfig): void => {
    const cKey = `${nc.industry}|${nc.brand}|${nc.model}|${nc.cfg1}|${nc.cfg2}|${nc.cfg3}|${nc.cfg4}`;
    setStagedConfigs((prev) => {
      if (!(cKey in prev)) return prev;
      const next = { ...prev };
      delete next[cKey];
      return next;
    });
  };

  const stageBatchConfirmConfigs = (items: EntityCheckNewConfig[]): void => {
    if (!isPriceTableName(table) || !items.length) return;
    setStagedConfigs((prev) => {
      const next = { ...prev };
      for (const nc of items) {
        const cKey = `${nc.industry}|${nc.brand}|${nc.model}|${nc.cfg1}|${nc.cfg2}|${nc.cfg3}|${nc.cfg4}`;
        if (!next[cKey]) next[cKey] = { item: nc, decision: { type: 'confirm' } };
      }
      return next;
    });
  };

  const stageConfirmNewPlatform = (pf: EntityCheckNewPlatform): void => {
    if (!isPriceTableName(table)) return;
    const pk = `${pf.country}|${pf.platform}`;
    setStagedPlatforms((prev) => {
      const next = { ...prev };
      if (pk in next) delete next[pk];
      else next[pk] = pf;
      return next;
    });
  };

  const stageBatchConfirmPlatforms = (items: EntityCheckNewPlatform[]): void => {
    if (!isPriceTableName(table) || !items.length) return;
    setStagedPlatforms((prev) => {
      const next = { ...prev };
      for (const pf of items) {
        next[`${pf.country}|${pf.platform}`] = pf;
      }
      return next;
    });
  };

  const stageSuggestion = (res: RowResult, idx: number): void => {
    if (res.line == null) return;
    const field = res.suggestFields?.[idx];
    const value = res.suggestions[idx];
    if (!field || value == null) return;
    const sk = `${res.line}|${field}`;
    setStagedSuggestions((prev) => {
      const next = { ...prev };
      if (next[sk]?.value === value) delete next[sk];
      else next[sk] = { line: res.line!, field, value };
      return next;
    });
  };

  const stageAllSuggestions = (): void => {
    const rs = result?.results ?? [];
    setStagedSuggestions((prev) => {
      const next = { ...prev };
      for (const r of rs) {
        if (r.line == null || !r.suggestions.length) continue;
        r.suggestions.forEach((val, idx) => {
          const field = r.suggestFields?.[idx];
          if (field && val != null) {
            const sk = `${r.line}|${field}`;
            if (!next[sk]) next[sk] = { line: r.line!, field, value: val };
          }
        });
      }
      return next;
    });
  };

  const stageConfirmNewBrand = (nb: EntityCheckNewBrand, defaultSeries: string): void => {
    if (!isPriceTableName(table)) return;
    const bk = `${nb.industry}|${nb.brand}`;
    setStagedBrands((prev) => {
      const next = { ...prev };
      if (bk in next && next[bk].defaultSeries === defaultSeries) delete next[bk];
      else next[bk] = { item: nb, defaultSeries };
      return next;
    });
  };

  const totalStagedCount =
    Object.keys(stagedSimilar).length +
    Object.keys(stagedSeries).length +
    Object.keys(stagedBrands).length +
    Object.keys(stagedConfigs).length +
    Object.keys(stagedPlatforms).length +
    Object.keys(stagedCountries).length +
    Object.keys(stagedSuggestions).length +
    Object.keys(stagedRowEdits).length;

  const stagedSummaryText = useMemo(() => {
    const parts: string[] = [];
    const brandN = Object.keys(stagedBrands).length;
    const adoptN = Object.values(stagedSimilar).filter((x) => x.decision.type === 'adopt').length;
    const newProdN = Object.values(stagedSimilar).filter((x) => x.decision.type === 'new_product').length;
    const seriesN = Object.keys(stagedSeries).length;
    const cfgN = Object.keys(stagedConfigs).length;
    const platN = Object.keys(stagedPlatforms).length;
    const ccN = Object.keys(stagedCountries).length;
    const sugN = Object.keys(stagedSuggestions).length;
    const editN = Object.keys(stagedRowEdits).length;
    if (brandN > 0) parts.push(`新品牌 ${brandN}`);
    if (adoptN > 0) parts.push(`标准名 ${adoptN}`);
    if (newProdN > 0) parts.push(`全新产品 ${newProdN}`);
    if (seriesN > 0) parts.push(`系列 ${seriesN}`);
    if (cfgN > 0) parts.push(`配置 ${cfgN}`);
    if (platN > 0) parts.push(`平台 ${platN}`);
    if (ccN > 0) parts.push(`国家 ${ccN}`);
    if (sugN > 0) parts.push(`建议替换 ${sugN}`);
    if (editN > 0) parts.push(`行内修改 ${editN}`);
    return parts.join(' · ');
  }, [stagedBrands, stagedSimilar, stagedSeries, stagedConfigs, stagedPlatforms, stagedCountries, stagedSuggestions, stagedRowEdits]);

  const stagedSimilarDecisionMap = useMemo(() => {
    const out: Record<string, StagedSimilarDecision> = {};
    for (const [k, v] of Object.entries(stagedSimilar)) out[k] = v.decision;
    return out;
  }, [stagedSimilar]);

  const stagedConfigDecisionMap = useMemo(() => {
    const out: Record<string, StagedConfigDecision> = {};
    for (const [k, v] of Object.entries(stagedConfigs)) out[k] = v.decision;
    return out;
  }, [stagedConfigs]);

  const stagedSeriesKeySet = useMemo(() => new Set(Object.keys(stagedSeries)), [stagedSeries]);
  const stagedBrandKeySet = useMemo(() => new Set(Object.keys(stagedBrands)), [stagedBrands]);
  const stagedPlatformKeySet = useMemo(() => new Set(Object.keys(stagedPlatforms)), [stagedPlatforms]);

  const effectiveCountryMap = useMemo(() => {
    const out: Record<string, { code: string }> = { ...(stdCountryMap ?? {}) };
    for (const ce of Object.values(stagedCountries)) {
      if (ce.meta?.isNew) delete out[ce.rawName];
      else if (ce.code) out[ce.rawName] = { code: ce.code };
    }
    return out;
  }, [stdCountryMap, stagedCountries]);

  const effectiveNewCountries = useMemo(() => {
    const out: NonNullable<RawCleanDecisions['newCountries']> = { ...(stdNewCountries ?? {}) };
    for (const ce of Object.values(stagedCountries)) {
      if (ce.meta?.isNew) {
        out[ce.rawName] = {
          code: ce.meta.code,
          name: ce.meta.name,
          region: ce.meta.region,
          currency: ce.meta.currency,
        };
      } else {
        delete out[ce.rawName];
      }
    }
    return out;
  }, [stdNewCountries, stagedCountries]);

  const effectiveSeriesMap = useMemo(() => {
    const out: Record<string, string> = { ...(stdSeriesMap ?? {}) };
    for (const [k, v] of Object.entries(stagedSimilar)) {
      if (v.decision.type === 'new_product') out[k] = v.decision.series;
    }
    for (const [k, v] of Object.entries(stagedSeries)) {
      out[k] = v.series;
    }
    return out;
  }, [stdSeriesMap, stagedSimilar, stagedSeries]);

  const applyStagedBatch = async (): Promise<void> => {
    const p = parsed.current;
    if (!p || totalStagedCount === 0 || importActionBusyRef.current) return;
    importActionBusyRef.current = true;
    try {
      const cols = [...p.columns];
      const colSet = new Set(cols);
      const ensureCol = (c: string) => {
        if (!colSet.has(c)) {
          colSet.add(c);
          cols.push(c);
        }
      };

      const countryEntries = Object.values(stagedCountries);
      const brandEntries = Object.values(stagedBrands);
      const similarEntries = Object.values(stagedSimilar);
      const seriesEntries = Object.values(stagedSeries);
      const configEntries = Object.values(stagedConfigs);
      const platformEntries = Object.values(stagedPlatforms);
      const suggestionByLine = new Map<number, { field: string; value: string }[]>();
      for (const s of Object.values(stagedSuggestions)) {
        const list = suggestionByLine.get(s.line) ?? [];
        list.push({ field: s.field, value: s.value });
        suggestionByLine.set(s.line, list);
      }

      if (isPriceTableName(table)) {
        if (countryEntries.some((c) => c.meta?.isNew)) {
          for (const extra of ['国家名', '区域', '币种', '新增国家']) ensureCol(extra);
        }
        if (brandEntries.length > 0 || similarEntries.some((s) => s.decision.type === 'new_product') || seriesEntries.length > 0) {
          ensureCol('新增型号');
          ensureCol('系列');
        }
        if (configEntries.some((c) => c.decision.type === 'confirm')) {
          ensureCol('新增配置');
        }
        if (platformEntries.length > 0) {
          ensureCol('新增平台');
        }
      }

      const canonCountryByCode = new Map(canonicalCountryOptions().map((o) => [o.value, o]));
      if (countryEntries.length) {
        setStdCountryMap(effectiveCountryMap);
        setStdNewCountries(effectiveNewCountries);
      }
      if (similarEntries.some((s) => s.decision.type === 'new_product') || seriesEntries.length > 0) {
        setStdSeriesMap(effectiveSeriesMap);
      }
      const newlyConfirmedConfigs: string[] = [];
      for (const [ck, ce] of Object.entries(stagedConfigs)) {
        if (ce.decision.type === 'confirm') newlyConfirmedConfigs.push(ck);
      }
      const newlyConfirmedPlatforms = Object.keys(stagedPlatforms);
      if (newlyConfirmedConfigs.length) {
        setStdConfirmedConfigs((prev) => Array.from(new Set([...prev, ...newlyConfirmedConfigs])));
      }
      if (newlyConfirmedPlatforms.length) {
        setStdConfirmedPlatforms((prev) => Array.from(new Set([...prev, ...newlyConfirmedPlatforms])));
      }

      const rows = p.rows.map((x) => {
        let cur: TableRow = { ...x.row };

        // 1) 国家映射 / 新国家声明
        for (const ce of countryEntries) {
          const { rawName, code, meta } = ce;
          if ('国家编码' in cur || isPriceTableName(table) || table === '对比品牌配置' || table === '补采任务') {
            const hit = (cur['国家编码'] ?? '').trim() === rawName || (cur['国家名'] ?? '').trim() === rawName;
            if (hit) {
              cur['国家编码'] = code;
              if (meta?.isNew) {
                cur['国家名'] = meta.name;
                if (meta.region) cur['区域'] = meta.region;
                cur['币种'] = meta.currency;
                if (isPriceTableName(table)) cur['新增国家'] = '是';
              } else {
                const canonOpt = canonCountryByCode.get(code);
                if (canonOpt) {
                  cur['国家名'] = canonOpt.name;
                  cur['区域'] = canonOpt.region;
                  cur['币种'] = canonOpt.currency;
                }
                if (isPriceTableName(table) && '新增国家' in cur) cur['新增国家'] = '';
              }
            }
          } else if ('国家' in cur && (cur['国家'] ?? '').trim() === rawName) {
            cur['国家'] = code;
          }
        }

        // 1b) 新增品牌确认（自动标「新增型号=是」并按默认系列或型号填系列）
        if (isPriceTableName(table) && brandEntries.length > 0) {
          for (const { item: nb, defaultSeries } of brandEntries) {
            const matchInd = !nb.industry || (cur['产业'] ?? '').trim() === nb.industry;
            const matchBrand = (cur['品牌'] ?? '').trim() === nb.brand;
            if (matchInd && matchBrand) {
              cur['新增型号'] = '是';
              if (!(cur['系列'] ?? '').trim()) {
                cur['系列'] = defaultSeries || (cur['型号'] ?? '').trim() || nb.brand;
              }
            }
          }
        }

        // 2) 疑似同款：采用标准名 / 确认为全新产品
        for (const { item: sp, decision } of similarEntries) {
          if (decision.type === 'adopt') {
            const { cand } = decision;
            if (table === '对标表') {
              const mb = (cur['主品牌'] ?? '').trim();
              const mm = (cur['主型号'] ?? '').trim();
              const cb = (cur['竞品品牌'] ?? '').trim();
              const cm = (cur['竞品型号'] ?? '').trim();
              const hitMain = (!sp.brand || mb === sp.brand) && mm === sp.rawModel;
              const hitComp = (!sp.brand || cb === sp.brand) && cm === sp.rawModel;
              if (hitMain) {
                if (cand.brand) cur['主品牌'] = cand.brand;
                cur['主型号'] = cand.model;
              }
              if (hitComp) {
                if (cand.brand) cur['竞品品牌'] = cand.brand;
                cur['竞品型号'] = cand.model;
              }
            } else {
              const matchInd = !sp.industry || (cur['产业'] ?? '').trim() === sp.industry;
              const matchBrand = !sp.brand || (cur['品牌'] ?? '').trim() === sp.brand;
              const matchModel = (cur['型号'] ?? '').trim() === sp.rawModel;
              if (matchInd && matchBrand && matchModel) {
                if (cand.brand) cur['品牌'] = cand.brand;
                cur['型号'] = cand.model;
              }
            }
          } else if (isPriceTableName(table)) {
            const matchInd = !sp.industry || (cur['产业'] ?? '').trim() === sp.industry;
            const matchBrand = !sp.brand || (cur['品牌'] ?? '').trim() === sp.brand;
            const matchModel = (cur['型号'] ?? '').trim() === sp.rawModel;
            if (matchInd && matchBrand && matchModel) {
              cur['新增型号'] = '是';
              cur['系列'] = decision.series || sp.rawModel;
            }
          }
        }

        // 3) 全新产品系列维护
        if (isPriceTableName(table)) {
          for (const { item: np, series } of seriesEntries) {
            const matchInd = !np.industry || (cur['产业'] ?? '').trim() === np.industry;
            const matchBrand = !np.brand || (cur['品牌'] ?? '').trim() === np.brand;
            const matchModel = (cur['型号'] ?? '').trim() === np.model;
            if (matchInd && matchBrand && matchModel) {
              cur['新增型号'] = '是';
              cur['系列'] = series || np.model;
            }
          }
        }

        // 4) 已有型号新配置：补入产品树 / 改为已有配置
        if (isPriceTableName(table)) {
          for (const { item: nc, decision } of configEntries) {
            const hit =
              (cur['产业'] ?? '').trim() === nc.industry &&
              (cur['品牌'] ?? '').trim() === nc.brand &&
              (cur['型号'] ?? '').trim() === nc.model &&
              (cur['配置1'] ?? '').trim() === nc.cfg1 &&
              (cur['配置2'] ?? '').trim() === nc.cfg2 &&
              (cur['配置3'] ?? '').trim() === nc.cfg3 &&
              (cur['配置4'] ?? '').trim() === nc.cfg4 &&
              (cur['配置5'] ?? '').trim() === (nc.cfg5 ?? '');
            if (hit) {
              if (decision.type === 'confirm') {
                cur['新增配置'] = '是';
              } else {
                cur['配置1'] = decision.target.cfg1;
                cur['配置2'] = decision.target.cfg2;
                cur['配置3'] = decision.target.cfg3;
                cur['配置4'] = decision.target.cfg4;
                cur['配置5'] = decision.target.cfg5 ?? '';
              }
            }
          }
        }

        // 5) 新平台确认
        if (isPriceTableName(table)) {
          for (const pf of platformEntries) {
            if ((cur['国家编码'] ?? '').trim() === pf.country && (cur['平台'] ?? '').trim() === pf.platform) {
              cur['新增平台'] = '是';
            }
          }
        }

        // 6) 校验错误表格行内建议替换
        const rowSugs = suggestionByLine.get(x.line);
        if (rowSugs) {
          for (const { field, value } of rowSugs) {
            cur[field] = value;
          }
        }

        // 7) 校验明细行「原地修改」弹窗暂存的字段修正
        const manualPatch = stagedRowEdits[x.line];
        if (manualPatch) {
          for (const [colName, colVal] of Object.entries(manualPatch)) {
            ensureCol(colName);
            cur[colName] = colVal;
          }
        }

        return cur;
      });

      await reDryRunParsed(cols, rows, '已批量应用核对变更');
    } finally {
      importActionBusyRef.current = false;
    }
  };

  const dismissSingleReviewBatch = async (batchId: string): Promise<void> => {
    if (dismissBatchBusyRef.current || typeof dismissImportReviewBatch !== 'function') return;
    dismissBatchBusyRef.current = true;
    setDismissingBatchId(batchId);
    try {
      const latest = await dismissImportReviewBatch(batchId);
      setReviewBatches(latest);
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      dismissBatchBusyRef.current = false;
      setDismissingBatchId(null);
    }
  };

  const dismissAllReviewBatches = async (): Promise<void> => {
    if (!reviewBatches.length || dismissingAllBatches || dismissBatchBusyRef.current || typeof dismissImportReviewBatch !== 'function') return;
    dismissBatchBusyRef.current = true;
    setDismissingAllBatches(true);
    try {
      let latest = reviewBatches;
      for (const b of reviewBatches) {
        latest = await dismissImportReviewBatch(b.batchId);
      }
      setReviewBatches(latest);
      message.success(`已批量归档 ${reviewBatches.length} 批待复核记录`);
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      dismissBatchBusyRef.current = false;
      setDismissingAllBatches(false);
    }
  };

  const summary = result?.summary;
  const errors = summary?.error ?? 0;
  const passing = (summary?.update ?? 0) + (summary?.new ?? 0);
  const totalValidatedRows = (result?.results ?? []).length;
  const presentIds = useMemo(() => new Set((result?.results ?? []).filter((r) => r.status !== 'error' && r.rowId).map((r) => r.rowId)), [result]);
  const errorExistingIds = useMemo(() => new Set((result?.results ?? []).filter((r) => r.status === 'error' && r.rowId).map((r) => r.rowId)), [result]);
  const missingFromFile = mode === 'replace' && tableRows != null ? Math.max(0, tableRows - presentIds.size - errorExistingIds.size) : 0;
  const willDelete = mode === 'replace' && tableRows != null ? Math.max(0, tableRows - presentIds.size - errorExistingIds.size) : 0;

  const supportsScopedReplace = TABLE_HAS_COUNTRY.has(table) || TABLE_HAS_INDUSTRY.has(table);

  const scopeDiagnosis = useMemo(() => {
    if (!result || !supportsScopedReplace) return null;
    if (result.scopeCoverage) {
      const fc = result.scopeCoverage.fileCountries ?? [];
      const uc = result.scopeCoverage.untouchedCountries ?? [];
      const fi = result.scopeCoverage.fileIndustries ?? [];
      const ui = result.scopeCoverage.untouchedIndustries ?? [];
      const partial = Boolean(
        result.scopeCoverage.isPartialScope ?? (uc.length > 0 || ui.length > 0),
      );
      return {
        fileCountries: fc,
        untouchedCountries: uc,
        fileIndustries: fi,
        untouchedIndustries: ui,
        isPartialScope: partial,
      };
    }

    const rows = parsed.current?.rows ?? result.parsedRows ?? [];
    if (!rows.length) return null;
    const nameToCode = new Map<string, string>();
    for (const r of dimRegion) {
      nameToCode.set(r.country_code.toUpperCase(), r.country_code);
      nameToCode.set(r.country_name, r.country_code);
    }
    const fileCountrySet = new Set<string>();
    const fileIndustrySet = new Set<string>();
    for (const item of rows) {
      const row = item.row ?? {};
      const rawCc = (row['国家编码'] || row['国家'] || row['国家名'] || '').trim();
      if (rawCc) {
        const resolved = nameToCode.get(rawCc.toUpperCase()) ?? nameToCode.get(rawCc) ?? rawCc;
        fileCountrySet.add(resolved);
      }
      const rawInd = (row['产业'] || '').trim();
      if (rawInd) fileIndustrySet.add(rawInd);
    }

    const enabledCountries = dimRegion.filter((r) => r.enabled).map((r) => r.country_code);
    const hasCc = TABLE_HAS_COUNTRY.has(table) && fileCountrySet.size > 0;
    const untouchedCountries = hasCc
      ? enabledCountries.filter((c) => !fileCountrySet.has(c))
      : [];
    const hasInd = TABLE_HAS_INDUSTRY.has(table) && fileIndustrySet.size > 0;
    const untouchedIndustries = hasInd
      ? ADMIN_INDUSTRIES.filter((ind) => !fileIndustrySet.has(ind))
      : [];
    const isPartialScope = untouchedCountries.length > 0 || ( !hasCc && untouchedIndustries.length > 0 );
    return {
      fileCountries: [...fileCountrySet],
      untouchedCountries,
      fileIndustries: [...fileIndustrySet],
      untouchedIndustries,
      isPartialScope,
    };
  }, [result, supportsScopedReplace, table]);

  const switchModeAndReDry = (nextMode: ImportOptions['mode']): void => {
    setMode(nextMode);
    setReplaceConfirmed(false);
    const orig = rawFileRef.current ?? file;
    if (orig) {
      void runDry(orig, table, nextMode, lineMap, false);
    }
  };

  const navigateToSpecGovernance = (): void => {
    writeUrlPatch({ p: 'config', s: 'price', view: 'judge', sub: 'spec' }, { push: true });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new PopStateEvent('popstate'));
      window.dispatchEvent(new CustomEvent('lpl:admin-open-spec-governance'));
    }
    onOpenSpecGovernance?.();
  };

  const visibleResults = useMemo(() => {
    const rs = result?.results ?? [];
    return rs.filter((r) => r.status !== 'unchanged');
  }, [result]);

  const sideEffects = useMemo(() => {
    if (!isPriceTableName(table) || !result || !sideTables || !parsed.current) return null;
    const statusOf = new Map(result.results.map((r) => [r.line, r.status]));
    const passingRows: { row: TableRow; isNew: boolean }[] = [];
    for (const x of parsed.current.rows) {
      const st = statusOf.get(x.line);
      if (st !== 'update' && st !== 'new') continue;
      passingRows.push({ row: x.row, isNew: st === 'new' });
    }
    return estimateImportSideEffects(passingRows, sideTables);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, sideTables, table]);

  const reasonNote = (n: number): string | null => origLineNote(n, lineMap);

  if (!canEdit || !isServiceMode()) {
    return <p style={{ margin: 0, fontSize: adminFont.body, color: color.body }}>静态只读版不能导入；请使用服务器版。</p>;
  }

  const downloadTemplate = (target: AdminTable): void => {
    void downloadExport(exportUrl(target, 'xlsx'), `${target}-模板.xlsx`).catch((e) => {
      message.error(apiErrorText(e));
    });
  };

  const body = (
    <div style={{ minWidth: 0, maxWidth: '100%' }}>
      <Space wrap size={space.base} align="center" style={{ marginBottom: space.sm, justifyContent: 'space-between', width: '100%' }}>
        <Space wrap size={space.sm} align="center">
          {!priceMode && tables.length > 1 && (
            <Space size={space.sm}>
              <span style={{ fontSize: adminFont.body, color: color.body }}>表</span>
              <Select
                size="small"
                popupMatchSelectWidth={false}
                value={table}
                disabled={committing}
                onChange={(v) => {
                  setTable(v);
                  if (!TABLE_HAS_COUNTRY.has(v) && !TABLE_HAS_INDUSTRY.has(v) && mode === 'replace_scope') {
                    setMode('replace');
                  }
                  reset();
                }}
                options={tables.map((t) => ({ value: t, label: t }))}
                style={{ width: 160 }}
                aria-label="导入表"
              />
            </Space>
          )}
          {onPublishOnline ? (
            <strong style={{ fontSize: adminFont.body }}>增量更新</strong>
          ) : <Radio.Group
            name="standard-import-mode"
            size="small"
            value={mode}
            disabled={busy}
            onChange={(e) => {
              const nextMode = e.target.value as ImportOptions['mode'];
              setMode(nextMode);
              setReplaceConfirmed(false);
              const orig = rawFileRef.current ?? file;
              if (orig) {
                setFile(orig);
                setFileName(rawFileNameRef.current || fileName);
                setLineMap(null);
                setStdCountryMap({});
                setStdNewCountries({});
                setStdSeriesMap({});
                setStdConfirmedPlatforms([]);
                setStdConfirmedConfigs([]);
                clearAllStaged();
                void runDry(orig, table, nextMode, null, false);
              }
            }}
            optionType="button"
            options={[
              { value: 'upsert', label: '增量更新（推荐）' },
              ...(supportsScopedReplace
                ? [{ value: 'replace_scope', label: '覆盖文件涉及的国家/产业' }]
                : []),
              { value: 'replace', label: '整表替换' },
            ]}
          />}
        </Space>
        {priceMode && (
          <Space size={space.xs} wrap>
            <Button size="small" icon={<DownloadOutlined />} onClick={() => downloadTemplate(DISPLAY_PRICE_TABLE)}>
              30 列展示模板
            </Button>
            <Button size="small" icon={<DownloadOutlined />} onClick={() => downloadTemplate('价格主表')}>
              Raw 模板（含店铺/颜色）
            </Button>
          </Space>
        )}
      </Space>

      <div
        data-testid="import-mode-desc"
        style={{
          marginBottom: space.sm,
          fontSize: adminFont.note,
          color: color.mute,
          lineHeight: 1.5,
        }}
      >
        {onPublishOnline
          ? '先校验再入库。未列出的价格保持不变，点击发布后才会更新线上看板。'
          : mode === 'upsert'
          ? '增量更新：表里原有数据全部保留，只更新文件里出现的行、追加新行（日常周更与新增数据首选）。'
          : mode === 'replace_scope'
            ? '覆盖文件涉及的国家/产业：仅清空并重写本次上传文件里出现的「国家 × 产业」历史数据，其余国家与其他产业数据原样保留。'
            : '整表清空重写：清空当前整张表全部历史数据并完全按本文件重写（高危操作，入库前需二次确认）。'}
      </div>

      {priceMode && !onPublishOnline && (
        <div
          style={{
            marginBottom: space.sm,
            padding: `${space.xs}px ${space.sm}px`,
            borderRadius: radius.control,
            background: color.canvasSoft2,
            border: `1px solid ${color.hairline}`,
            fontSize: adminFont.note,
            color: color.body,
            lineHeight: 1.55,
          }}
        >
          自动识别导入格式：<strong>30 列前端展示表</strong>（无颜色/版本/采信，含系列/配置1~5/SKU/店铺预留）校验后直接写入「展示明细」并即时刷新看板；
          <strong>Raw 标准表</strong>（含店铺/颜色/采集日期）入库后进入「Raw 清洗确认」由业务确认采信。
          原始全量表（含 <code style={{ fontSize: 11 }}>color_size</code>）请使用独立工具 <code style={{ fontSize: 11 }}>tools/raw-cleaner/</code> 配合 Agent 离线清洗。
        </div>
      )}

      <BorderBeamBox active={busy} testId="import-upload-beam" style={{ display: 'flow-root', height: 136 }}>
        <Upload.Dragger
          accept=".xlsx,.csv"
          multiple={false}
          showUploadList={false}
          beforeUpload={(f) => {
            setLineMap(null);
            setStdCountryMap({});
            setStdNewCountries({});
            setStdSeriesMap({});
            setStdConfirmedPlatforms([]);
            setStdConfirmedConfigs([]);
            clearAllStaged();
            rawFileRef.current = f;
            rawFileNameRef.current = f.name;
            setFile(f);
            setFileName(f.name);
            void runDry(f, table, mode, null, priceMode);
            return false;
          }}
          disabled={busy}
          style={{ background: color.canvasSoft, borderRadius: radius.card, border: 'none' }}
        >
          <p style={{ margin: 0, color: color.mute }}>
            <InboxOutlined style={{ fontSize: 24 }} />
          </p>
          <p style={{ margin: `${space.xs}px 0 0`, fontSize: adminFont.body, color: color.ink }}>
            {fileName || (priceMode ? '拖入 Raw 标准价格表（含颜色/版本）或 30 列前端展示表（xlsx / csv）' : '把导出的模板改好后拖到这里，或点击选择 xlsx / csv')}
          </p>
          <p style={{ margin: `${space.xs}px 0 0`, fontSize: adminFont.note, color: color.mute }}>
            {busy ? '正在识别格式并校验维表影响…' : '先试运行校验与核对产品树/国家/平台影响，确认无误后再入库'}
          </p>
        </Upload.Dragger>
      </BorderBeamBox>

      {detectedFormat && detectedFormat.kind !== 'raw_full_table' && !done && (
        <div
          data-testid="import-detected-format"
          style={{
            marginTop: space.sm,
            padding: `${space.xs}px ${space.sm}px`,
            borderRadius: radius.control,
            background: selectSoft,
            borderLeft: `2px solid ${selectAccent}`,
            fontSize: adminFont.note,
            color: selectSoftInk,
            display: 'flex',
            alignItems: 'center',
            gap: space.sm,
            flexWrap: 'wrap',
          }}
        >
          <StatusTag tone={detectedFormat.kind === 'display' ? 'ok' : 'new'}>
            {detectedFormat.kind === 'display' ? '30 列前端展示标准表' : 'Raw 标准价格表'}
          </StatusTag>
          <span>
            {detectedFormat.kind === 'display'
              ? '确认后将直接写入「展示明细（看板价格表）」并即时刷新前端看板。'
              : `检测到候选字段（${detectedFormat.matchedColumns.join(' / ')}）：确认后将写入「Raw 清洗确认」区，由你确认采信后再写入展示明细。`}
          </span>
        </div>
      )}

      {rawFullRejected && (
        <Alert
          type="warning"
          showIcon
          style={{ marginTop: space.md }}
          data-testid="raw-full-table-rejected-alert"
          message={rawFullRejected.sheet ? `已拦截：检测到原始「全量表」（页签：${rawFullRejected.sheet}）` : '已拦截：检测到原始「全量表」格式'}
          description={
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: adminFont.note }}>
              <div>{rawFullRejected.message}</div>
              {rawFullRejected.matchedColumns && rawFullRejected.matchedColumns.length > 0 && (
                <div style={{ color: color.mute }}>
                  命中的原始全量表列：{rawFullRejected.matchedColumns.slice(0, 8).join('、')}
                </div>
              )}
              <div style={{ color: color.body }}>
                离线清洗命令示例：
                <code style={{ marginLeft: 4 }}>
                  python3 -X utf8 tools/raw-cleaner/clean_cli.py clean 原始全量表.xlsx --tables-dir pricelens/server/data/tables --format raw --out 标准Raw价格表.xlsx
                </code>
              </div>
            </div>
          }
        />
      )}

      {error && <Alert type="error" showIcon message={error} style={{ marginTop: space.md }} />}

      {done && (
        <Alert
          style={{ marginTop: space.md }}
          type={done.restored ? 'info' : 'success'}
          showIcon
          data-testid="import-done-alert"
          message={
            done.restored
              ? '这次导入已撤销'
              : done.targetTable === '价格主表'
                ? 'Raw 标准表已入库，请前往「Raw 清洗确认」完成采信'
                : '导入完成'
          }
          description={
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span>
                <span className="tnum">更新 {done.summary.update} · 新增 {done.summary.new}</span>
                {!onPublishOnline && <> · 备份编号 <span className="tnum">{done.backupId ?? '—'}</span></>}
                {done.autoPublished ? onPublishOnline ? ' · 已刷新本机看板' : ' · 已即时刷新前端看板' : ''}
              </span>
              {!done.restored && done.targetTable === DISPLAY_PRICE_TABLE && onPublishOnline && (
                <div>
                  <Button type="primary" data-testid="ops-import-publish" disabled={busy} onClick={onPublishOnline}>
                    发布到 GitHub.io
                  </Button>
                </div>
              )}
              {!done.restored && done.sideEffects && done.sideEffects.addedTreeRows > 0 && (
                <div
                  data-testid="import-post-tree-guidance"
                  style={{
                    padding: '6px 10px',
                    borderRadius: radius.control,
                    background: color.canvasSoft,
                    border: `1px solid ${color.hairline}`,
                    fontSize: adminFont.note,
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <span>
                    已同步补入产品树 <b className="tnum">{formatInt(done.sideEffects.addedTreeRows)}</b> 条
                    {done.sideEffects.addedModels.length > 0 ? `（${done.sideEffects.addedModels.slice(0, 5).join('、')}${done.sideEffects.addedModels.length > 5 ? ' 等' : ''}）` : ''}
                    ，建议顺手补充传播名、上一代或竞品对标：
                  </span>
                  {onNavigateSection && (
                    <Space size={6}>
                      <Button size="small" onClick={() => onNavigateSection('tree')}>
                        去「产品覆盖」补全信息
                      </Button>
                      <Button size="small" onClick={() => onNavigateSection('benchmark')}>
                        去「竞品对标」配置对标
                      </Button>
                    </Space>
                  )}
                </div>
              )}
              {!done.restored && done.specDriftSummary && (done.specDriftSummary.driftCount > 0 || done.specDriftSummary.missingActiveCount > 0) && (
                <div
                  data-testid="import-post-spec-drift-guidance"
                  style={{
                    padding: '6px 10px',
                    borderRadius: radius.control,
                    background: color.warningSoft,
                    border: `1px solid ${color.warning}`,
                    color: color.warningInk,
                    fontSize: adminFont.note,
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <span>
                    本批导入保留了{' '}
                    {done.specDriftSummary.driftCount > 0 && (
                      <>
                        <b className="tnum">{formatInt(done.specDriftSummary.driftCount)}</b> 项 规格变动预警
                      </>
                    )}
                    {done.specDriftSummary.driftCount > 0 && done.specDriftSummary.missingActiveCount > 0 ? '、' : ''}
                    {done.specDriftSummary.missingActiveCount > 0 && (
                      <>
                        <b className="tnum">{formatInt(done.specDriftSummary.missingActiveCount)}</b> 款在售旧规格消失预警
                      </>
                    )}
                    {done.specDriftSummary.sampleModels.length > 0
                      ? `（${done.specDriftSummary.sampleModels.slice(0, 4).join('、')}${done.specDriftSummary.sampleModels.length > 4 ? ' 等' : ''}）`
                      : ''}
                    ，建议立即检查并无损归并历史规格碎片：
                  </span>
                  <Button
                    size="small"
                    data-testid="import-go-spec-governance"
                    onClick={navigateToSpecGovernance}
                  >
                    去「规格碎片体检」收敛
                  </Button>
                </div>
              )}
              {!done.restored && done.targetTable === '价格主表' && onGoRawClean && (
                <div>
                  <Button size="small" type="primary" data-testid="import-go-raw-clean" onClick={onGoRawClean}>
                    前往「Raw 清洗确认」核对并写入展示明细
                  </Button>
                </div>
              )}
            </div>
          }
          action={
            !done.restored && done.backupId ? (
              canUndo ? (
                <Button size="small" icon={<UndoOutlined />} onClick={undo}>
                  撤销这次导入
                </Button>
              ) : (
                <span style={{ fontSize: adminFont.note, color: color.mute }}>撤销需管理员在「备份恢复」操作</span>
              )
            ) : undefined
          }
        />
      )}

      {priceMode && reviewBatches.length > 0 && (
        <Alert
          type="info"
          showIcon
          style={{ marginTop: space.md }}
          data-testid="import-review-batches-card"
          message={
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span>有 {formatInt(reviewBatches.length)} 批历史待复核入库记录</span>
              {canEdit && reviewBatches.length > 1 && typeof dismissImportReviewBatch === 'function' && (
                <Button
                  size="small"
                  loading={dismissingAllBatches}
                  disabled={dismissingBatchId !== null}
                  data-testid="dismiss-all-batches-btn"
                  onClick={() => void dismissAllReviewBatches()}
                >
                  全部已核对归档（{formatInt(reviewBatches.length)} 批）
                </Button>
              )}
            </div>
          }
          description={
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: adminFont.note }}>
              {reviewBatches.slice(0, 5).map((b) => {
                const np = b.entityCheck?.summary?.newProductCount ?? 0;
                const nc = b.entityCheck?.summary?.newCountryCount ?? 0;
                const sp = b.entityCheck?.summary?.similarProductCount ?? 0;
                return (
                  <div key={b.batchId} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span className="tnum">
                      {b.createdAt} · {b.operator}
                      {np > 0 ? ` · 新产品 ${np}` : ''}
                      {nc > 0 ? ` · 新国家 ${nc}` : ''}
                      {sp > 0 ? ` · 相似型号 ${sp}` : ''}
                    </span>
                    {canEdit && typeof dismissImportReviewBatch === 'function' && (
                      <Button
                        size="small"
                        type="link"
                        loading={dismissingBatchId === b.batchId}
                        disabled={dismissingAllBatches || (dismissingBatchId !== null && dismissingBatchId !== b.batchId)}
                        data-testid={`dismiss-batch-${b.batchId}`}
                        style={{ padding: 0, height: 'auto', fontSize: adminFont.note }}
                        onClick={() => {
                          void dismissSingleReviewBatch(b.batchId);
                        }}
                      >
                        已核对归档
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          }
        />
      )}

      {result && summary && (
        <div data-testid="import-result" className="lpl-admin-fade-in" style={{ marginTop: space.md }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: space.lg, alignItems: 'center', justifyContent: 'space-between', padding: `${space.sm}px 0`, borderBottom: `1px solid ${color.hairline}`, marginBottom: space.md }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: space.lg, alignItems: 'baseline' }}>
              <span style={{ fontSize: adminFont.body, fontWeight: 600, color: color.ink }}>校验结果</span>
              <span className="tnum" style={{ fontSize: adminFont.body }}>更新 {formatInt(summary.update)}</span>
              <span className="tnum" style={{ fontSize: adminFont.body }}>新增 {formatInt(summary.new)}</span>
              <span className="tnum" style={{ fontSize: adminFont.body }}>未变 {formatInt(summary.unchanged)}</span>
              <span className="tnum" style={{ fontSize: adminFont.body, color: errors ? errorSoftInk : color.body, fontWeight: errors ? 600 : 400 }}>错误 {formatInt(errors)}</span>
            </div>
            {errors > 0 && visibleResults.length > errors && (
              <Checkbox
                checked={onlyErrorRows}
                onChange={(e) => setOnlyErrorRows(e.target.checked)}
                data-testid="import-only-errors-toggle"
              >
                <span className="tnum" style={{ fontSize: adminFont.note }}>只看错误行（{formatInt(errors)}）</span>
              </Checkbox>
            )}
          </div>
          <EntityReconciliationCard
            entityCheck={result.entityCheck}
            busy={busy}
            countryMap={effectiveCountryMap}
            newCountries={effectiveNewCountries}
            seriesMap={effectiveSeriesMap}
            confirmedNewPlatforms={stdConfirmedPlatforms}
            confirmedNewConfigs={stdConfirmedConfigs}
            stagedSimilarMap={stagedSimilarDecisionMap}
            stagedSeriesKeys={stagedSeriesKeySet}
            stagedBrandKeys={stagedBrandKeySet}
            stagedConfigMap={stagedConfigDecisionMap}
            stagedPlatformSet={stagedPlatformKeySet}
            stagedCount={totalStagedCount}
            stagedSummaryText={stagedSummaryText}
            onApplyStagedBatch={() => void applyStagedBatch()}
            onClearStagedBatch={clearAllStaged}
            onAdoptSimilar={stageAdoptSimilar}
            onClearSimilarStage={clearSimilarStage}
            onBatchAdoptSimilar={stageBatchAdoptSimilar}
            onResolveCountry={stageResolveCountry}
            onConfirmNewBrand={isPriceTableName(table) ? stageConfirmNewBrand : undefined}
            onConfirmNewProduct={isPriceTableName(table) ? stageConfirmNewProduct : undefined}
            onBatchConfirmNewProducts={isPriceTableName(table) ? stageBatchConfirmNewProducts : undefined}
            onSetSeries={isPriceTableName(table) ? stageSeriesEntity : undefined}
            onBatchApplySeries={isPriceTableName(table) ? stageBatchApplySeries : undefined}
            onConfirmNewConfig={isPriceTableName(table) ? stageConfirmNewConfig : undefined}
            onReplaceNewConfig={isPriceTableName(table) ? stageReplaceNewConfig : undefined}
            onClearConfigStage={isPriceTableName(table) ? clearConfigStage : undefined}
            onBatchConfirmConfigs={isPriceTableName(table) ? stageBatchConfirmConfigs : undefined}
            onConfirmNewPlatform={isPriceTableName(table) ? stageConfirmNewPlatform : undefined}
            onBatchConfirmPlatforms={isPriceTableName(table) ? stageBatchConfirmPlatforms : undefined}
          />
          {hasImportSideEffects(sideEffects) && (
            <div
              data-testid="import-side-effects"
              style={{ padding: `${space.xs}px ${space.md}px`, marginBottom: space.md, background: color.canvasSoft, borderRadius: radius.control, fontSize: adminFont.body, color: color.body }}
            >
              <span style={{ fontWeight: 500, color: color.ink }}>入库时连带新增</span>
              {sideEffects.tree.length > 0 && <span className="tnum"> · 产品树 {formatInt(sideEffects.tree.length)} 行</span>}
              {sideEffects.countries.length > 0 && (
                <span className="tnum"> · 国家 {sideEffects.countries.length}（{sideEffects.countries.map((c) => c.name || c.code).join('、')}）</span>
              )}
              {sideEffects.weeks.length > 0 && <span className="tnum"> · 周 {sideEffects.weeks.length}（{sideEffects.weeks.map(weekLabel).join('、')}）</span>}
              {sideEffects.platforms.length > 0 && <span className="tnum"> · 新平台 {sideEffects.platforms.length}（{sideEffects.platforms.join('、')}，仅声明）</span>}
              {sideEffects.tasks > 0 && <span className="tnum"> · 自动了结补采任务 {formatInt(sideEffects.tasks)} 条</span>}
            </div>
          )}
          {!onPublishOnline && mode === 'upsert' && scopeDiagnosis?.isPartialScope && (
            <div
              data-testid="import-partial-scope-tip"
              style={{
                padding: `${space.xs + 2}px ${space.md}px`,
                marginBottom: space.md,
                background: color.canvasSoft,
                border: `1px solid ${color.hairline}`,
                borderRadius: radius.control,
                fontSize: adminFont.note,
                color: color.body,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: space.sm,
              }}
            >
              <span className="tnum">
                检测到本文件仅包含局部范围（
                {scopeDiagnosis.fileCountries.length > 0 &&
                  `国家：${scopeDiagnosis.fileCountries.slice(0, 4).map(countryNameOf).join('、')}${scopeDiagnosis.fileCountries.length > 4 ? ` 等 ${scopeDiagnosis.fileCountries.length} 国` : ''}`}
                {scopeDiagnosis.fileCountries.length > 0 && scopeDiagnosis.fileIndustries.length > 0 ? ' · ' : ''}
                {scopeDiagnosis.fileIndustries.length > 0 && `产业：${scopeDiagnosis.fileIndustries.join('、')}`}
                ）。如需整批替换该范围内旧数据且保留其余 {scopeDiagnosis.untouchedCountries.length || scopeDiagnosis.untouchedIndustries.length}{' '}
                {scopeDiagnosis.untouchedCountries.length > 0 ? '个国家' : '个产业'}，可切至按范围替换：
              </span>
              <Button
                size="small"
                data-testid="offer-replace-scope-btn"
                disabled={busy}
                onClick={() => switchModeAndReDry('replace_scope')}
              >
                改用「覆盖文件涉及的国家/产业」
              </Button>
            </div>
          )}
          {mode === 'replace_scope' && (
            <div
              role="status"
              data-testid="import-replace-scope-banner"
              style={{
                padding: `${space.sm}px ${space.md}px`,
                marginBottom: space.md,
                background: selectSoft,
                border: `1px solid ${selectAccent}`,
                borderRadius: radius.control,
                color: selectSoftInk,
                fontSize: adminFont.body,
              }}
            >
              {errors > 0 ? (
                <span style={{ color: errorSoftInk }}>
                  覆盖替换模式不支持只导入通过的行：当前存在 <b className="tnum">{formatInt(errors)}</b> 行校验失败，请修正后再提交。
                </span>
              ) : (
                <span className="tnum">
                  <strong>覆盖文件涉及的国家/产业</strong>：本次仅覆盖重写文件内所含
                  {scopeDiagnosis?.fileCountries.length
                    ? ` ${scopeDiagnosis.fileCountries.length} 个国家（${scopeDiagnosis.fileCountries.slice(0, 5).map(countryNameOf).join('、')}${scopeDiagnosis.fileCountries.length > 5 ? ' 等' : ''}）`
                    : ''}
                  {scopeDiagnosis?.fileIndustries.length ? ` × ${scopeDiagnosis.fileIndustries.join('、')}` : ''}
                  {' '}的历史记录；
                  {scopeDiagnosis?.untouchedCountries.length
                    ? `其余未包含的 ${formatInt(scopeDiagnosis.untouchedCountries.length)} 个国家数据将完整保留，不会被清空。`
                    : '未在文件中出现的其他国家/产业数据将完整保留。'}
                </span>
              )}
            </div>
          )}
          {mode === 'replace' && (
            <div
              role="alert"
              data-testid="import-full-replace-alert"
              style={{
                padding: `${space.sm}px ${space.md}px`,
                marginBottom: space.md,
                background: errorSoft,
                border: `1px solid ${color.error}`,
                borderRadius: radius.control,
                color: errorSoftInk,
                fontSize: adminFont.body,
              }}
            >
              {scopeDiagnosis?.isPartialScope && (
                <div
                  data-testid="import-partial-wipe-warning"
                  style={{
                    marginBottom: space.xs + 2,
                    paddingBottom: space.xs + 2,
                    borderBottom: `1px solid ${color.hairline}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: space.sm,
                  }}
                >
                  <span className="tnum">
                    <strong>整表替换（清空未包含国家）高危提示：</strong>
                    当前上传文件仅覆盖{' '}
                    {scopeDiagnosis.fileCountries.length > 0
                      ? `${formatInt(scopeDiagnosis.fileCountries.length)} 个国家`
                      : `${formatInt(scopeDiagnosis.fileIndustries.length)} 个产业`}
                    ，继续整表替换将清空未包含的{' '}
                    {scopeDiagnosis.untouchedCountries.length > 0 && (
                      <>
                        <b>{formatInt(scopeDiagnosis.untouchedCountries.length)} 个国家</b>
                      </>
                    )}
                    {scopeDiagnosis.untouchedCountries.length > 0 && scopeDiagnosis.untouchedIndustries.length > 0 ? '及 ' : ''}
                    {scopeDiagnosis.untouchedIndustries.length > 0 && (
                      <>
                        <b>{formatInt(scopeDiagnosis.untouchedIndustries.length)} 个产业</b>
                      </>
                    )}
                    的全部历史数据！
                  </span>
                  <Button
                    size="small"
                    type="primary"
                    data-testid="switch-to-replace-scope-btn"
                    disabled={busy}
                    onClick={() => switchModeAndReDry('replace_scope')}
                  >
                    改用「覆盖文件涉及的国家/产业」（保护其余数据）
                  </Button>
                </div>
              )}
              {errors > 0 ? (
                <>
                  整表替换模式不支持只导入通过的行：当前存在 <b className="tnum">{formatInt(errors)}</b> 行校验失败（另有未出现在文件中的 <b className="tnum">{formatInt(missingFromFile)}</b> 行）。请先在上方维表核对卡处理或修正文件后再整表导入。
                </>
              ) : (
                <>
                  整表替换：表里没在文件中出现的 <b className="tnum">{formatInt(willDelete)}</b> 行会被删除。
                  <div style={{ marginTop: space.xs }}>
                    <Checkbox data-testid="std-replace-confirm" checked={replaceConfirmed} onChange={(e) => setReplaceConfirmed(e.target.checked)}>
                      <span style={{ color: errorSoftInk }}>我已确认要删除这些行</span>
                    </Checkbox>
                  </div>
                </>
              )}
            </div>
          )}
          {(() => {
            const totalSuggSlots = visibleResults.reduce(
              (acc, r) => acc + r.suggestions.filter((_, idx) => Boolean(r.suggestFields?.[idx])).length,
              0,
            );
            const hasEntityCard = Boolean(
              result.entityCheck &&
                ((result.entityCheck.newBrands?.length ?? 0) > 0 ||
                  result.entityCheck.similarProducts.length > 0 ||
                  result.entityCheck.newProducts.length > 0 ||
                  (result.entityCheck.newConfigs?.length ?? 0) > 0 ||
                  (result.entityCheck.newFullSpecs?.length ?? 0) > 0 ||
                  (result.entityCheck.missingActiveSpecs?.length ?? 0) > 0 ||
                  result.entityCheck.newCountries.length > 0 ||
                  result.entityCheck.newPlatforms.length > 0 ||
                  (result.entityCheck.newWeeks?.length ?? 0) > 0),
            );
            if (totalSuggSlots === 0 && (hasEntityCard || totalStagedCount === 0)) return null;
            return (
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: space.sm,
                  marginBottom: space.xs,
                  padding: `${space.xs}px ${space.sm}px`,
                  borderRadius: radius.control,
                  background: totalStagedCount > 0 && !hasEntityCard ? selectSoft : color.canvasSoft,
                  border: `1px solid ${totalStagedCount > 0 && !hasEntityCard ? selectAccent : color.hairline}`,
                }}
              >
                <span className="tnum" style={{ fontSize: adminFont.note, color: color.body }}>
                  {totalSuggSlots > 0
                    ? `共 ${formatInt(totalSuggSlots)} 处错误行含一键建议值，可先批量暂存后一次性重新校验`
                    : `已暂存 ${formatInt(totalStagedCount)} 项建议替换`}
                </span>
                <Space size={space.xs} wrap>
                  {totalSuggSlots > 0 && (
                    <Button
                      size="small"
                      disabled={busy || !parsed.current}
                      data-testid="import-batch-stage-suggestions"
                      onClick={stageAllSuggestions}
                    >
                      一键暂存全部建议值（{formatInt(totalSuggSlots)}）
                    </Button>
                  )}
                  {totalStagedCount > 0 && !hasEntityCard && (
                    <>
                      <Button
                        size="small"
                        type="primary"
                        loading={busy}
                        data-testid="entity-apply-staged-batch"
                        onClick={() => void applyStagedBatch()}
                      >
                        应用已暂存的 {formatInt(totalStagedCount)} 项并重新校验
                      </Button>
                      <Button size="small" disabled={busy} data-testid="entity-clear-staged-batch" onClick={clearAllStaged}>
                        清空暂存
                      </Button>
                    </>
                  )}
                </Space>
              </div>
            );
          })()}
          {(() => {
            const rowByLine = new Map<number, TableRow>();
            for (const pr of parsed.current?.rows ?? []) rowByLine.set(pr.line, pr.row);
            const tableData = onlyErrorRows ? visibleResults.filter((r) => r.status === 'error') : visibleResults;
            const showPricePreview = isPriceTableName(table) && rowByLine.size > 0;
            const showGenericPreview = !showPricePreview && rowByLine.size > 0;
            const openRowFixModal = (r: RowResult) => {
              if (r.line == null) return;
              const baseRow = rowByLine.get(r.line);
              if (!baseRow) return;
              const curPatch = stagedRowEdits[r.line] ?? {};
              const fields = isPriceTableName(table)
                ? ['国家编码', '产业', '品牌', '型号', '系列', '配置1', '配置2', '配置3', '配置4', '配置5', '平台', '周', '平台成交价', '币种', '汇率(本币/美元)']
                : (parsed.current?.columns ?? Object.keys(baseRow)).filter((c) => c !== '行ID').slice(0, 10);
              const draft: Record<string, string> = {};
              for (const f of fields) {
                draft[f] = curPatch[f] ?? baseRow[f] ?? '';
              }
              setEditingRowModal({
                line: r.line,
                origLine: lineMap?.get(r.line) ?? r.line,
                reasons: r.reasons,
                draft,
              });
            };
            return (
              <div style={{ minWidth: 0, width: '100%', maxWidth: '100%', overflowX: 'auto' }}>
                <Table<RowResult>
                  className="lpl-admin-table"
                  size="small"
                  rowKey={(r, i) => `${r.line ?? 'x'}-${r.rowId}-${i}`}
                  dataSource={tableData}
                  scroll={{ x: showPricePreview ? 960 : 720 }}
                  pagination={tableData.length > 50 ? { pageSize: 50, showSizeChanger: false } : false}
                  locale={{ emptyText: onlyErrorRows ? '当前没有错误行' : '文件里的行与表内完全一致，没有要入库的改动' }}
                  columns={[
                    {
                      title: '行号',
                      dataIndex: 'line',
                      width: 60,
                      align: 'right',
                      render: (v: number | null, r: RowResult) => (
                        <span className="tnum" title={r.rowId ? `行ID：${r.rowId}` : '新增行'}>
                          {v == null ? '—' : lineMap?.get(v) ?? v}
                        </span>
                      ),
                    },
                    {
                      title: '状态',
                      dataIndex: 'status',
                      width: 72,
                      render: (v: RowResult['status'], r: RowResult) => (
                        <Space size={4} direction="vertical">
                          <StatusTag tone={STATUS[v].tone}>{STATUS[v].label}</StatusTag>
                          {r.line != null && stagedRowEdits[r.line] && <StatusTag tone="ok">已改</StatusTag>}
                        </Space>
                      ),
                    },
                    ...(showPricePreview
                      ? [
                          {
                            title: '明细内容（国家 / 产品 / 价格）',
                            key: 'preview',
                            width: 320,
                            render: (_: unknown, r: RowResult) => {
                              const raw = r.line != null ? rowByLine.get(r.line) : undefined;
                              if (!raw) return <span style={{ color: color.mute }}>—</span>;
                              const row = r.line != null && stagedRowEdits[r.line] ? { ...raw, ...stagedRowEdits[r.line] } : raw;
                              const cc = (row['国家编码'] ?? '').trim();
                              const ccLabel = cc ? countryNameOf(cc) || cc : (row['国家名'] ?? '').trim() || '—';
                              const ind = (row['产业'] ?? '').trim();
                              const brand = (row['品牌'] ?? '').trim();
                              const model = (row['型号'] ?? '').trim();
                              const cfg = [row['配置1'], row['配置2'], row['配置3'], row['配置4'], row['配置5']].filter(Boolean).join(' / ');
                              const pf = (row['平台'] ?? '').trim();
                              const wk = (row['周'] ?? '').trim();
                              const px = (row['平台成交价'] ?? '').trim();
                              const ccy = (row['币种'] ?? '').trim();
                              return (
                                <div data-testid="import-row-preview" style={{ display: 'flex', flexDirection: 'column', gap: 1, fontSize: adminFont.note, lineHeight: 1.4 }}>
                                  <span style={{ color: color.ink, fontWeight: 500 }}>
                                    {brand ? `${brandLabelOf(brand)} ` : ''}{model || '（未填型号）'}
                                    {cfg ? <span style={{ color: color.body, fontWeight: 400 }}> · {cfg}</span> : null}
                                  </span>
                                  <span className="tnum" style={{ color: color.mute }}>
                                    {ccLabel}{ind ? ` · ${ind}` : ''}{pf ? ` · ${pf}` : ''}{wk ? ` · ${wk}` : ''}{px ? ` · ${ccy ? `${ccy} ` : ''}${px}` : ''}
                                    {r.rowId ? <> · <span>{r.rowId}</span></> : null}
                                  </span>
                                </div>
                              );
                            },
                          },
                        ]
                      : showGenericPreview
                        ? [
                            {
                              title: '明细内容',
                              key: 'preview',
                              width: 240,
                              render: (_: unknown, r: RowResult) => {
                                const raw = r.line != null ? rowByLine.get(r.line) : undefined;
                                if (!raw) return <span style={{ color: color.mute }}>—</span>;
                                const row = r.line != null && stagedRowEdits[r.line] ? { ...raw, ...stagedRowEdits[r.line] } : raw;
                                const summaryPairs = Object.entries(row)
                                  .filter(([k, val]) => k !== '行ID' && Boolean((val ?? '').trim()))
                                  .slice(0, 4)
                                  .map(([, val]) => val.trim());
                                return (
                                  <span data-testid="import-row-preview" style={{ fontSize: adminFont.note, color: color.body }}>
                                    {summaryPairs.join(' · ') || '—'}
                                  </span>
                                );
                              },
                            },
                          ]
                        : [
                            {
                              title: '行ID',
                              dataIndex: 'rowId',
                              width: 100,
                              render: (v: string) => <span className="tnum">{v || '（新）'}</span>,
                            },
                          ]),
                    {
                      title: '校验说明',
                      dataIndex: 'reasons',
                      render: (v: string[]) => (
                        v.length ? (
                          <ul style={{ margin: 0, paddingLeft: 16, fontSize: adminFont.note, color: color.body }}>
                            {v.map((x) => <li key={x}>{x}</li>)}
                          </ul>
                        ) : (
                          <span style={{ color: color.mute }}>通过</span>
                        )
                      ),
                    },
                    {
                      title: '快捷处理',
                      key: 'sg',
                      width: 220,
                      render: (_: unknown, r) => (
                        <Space direction="vertical" size={4}>
                          {r.suggestions.map((s, i) => {
                            const field = r.suggestFields?.[i];
                            const sk = r.line != null && field ? `${r.line}|${field}` : '';
                            const isStaged = Boolean(sk && stagedSuggestions[sk]?.value === s);
                            return (
                              <Button
                                key={s}
                                size="small"
                                type={isStaged ? 'primary' : 'default'}
                                disabled={busy || !field || !parsed.current}
                                onClick={() => stageSuggestion(r, i)}
                              >
                                {isStaged ? `已暂存「${s}」（点撤销）` : `暂存替换为「${s}」`}
                              </Button>
                            );
                          })}
                          {r.status === 'error' && r.line != null && rowByLine.has(r.line) && (
                            <Button
                              size="small"
                              icon={<EditOutlined />}
                              disabled={busy}
                              data-testid="import-inline-edit-row"
                              onClick={() => openRowFixModal(r)}
                            >
                              {stagedRowEdits[r.line] ? '继续修改本行' : '原地修改'}
                            </Button>
                          )}
                        </Space>
                      ),
                    },
                  ]}
                />
              </div>
            );
          })()}
          <Modal
            open={Boolean(editingRowModal)}
            title={editingRowModal ? `原地修改第 ${editingRowModal.origLine} 行` : ''}
            okText="暂存修改"
            cancelText="取消"
            destroyOnHidden
            onCancel={() => setEditingRowModal(null)}
            onOk={() => {
              if (!editingRowModal) return;
              setStagedRowEdits((prev) => ({ ...prev, [editingRowModal.line]: { ...editingRowModal.draft } }));
              setEditingRowModal(null);
            }}
          >
            {editingRowModal && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
                {editingRowModal.reasons.length > 0 && (
                  <Alert
                    type="warning"
                    showIcon
                    message="本行当前报错"
                    description={
                      <ul style={{ margin: 0, paddingLeft: 16, fontSize: adminFont.note }}>
                        {editingRowModal.reasons.map((x) => <li key={x}>{x}</li>)}
                      </ul>
                    }
                  />
                )}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: space.sm }}>
                  {Object.entries(editingRowModal.draft).map(([k, val]) => (
                    <label key={k} style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: adminFont.note, color: color.body }}>
                      <span>{k}</span>
                      <Input
                        size="small"
                        value={val}
                        aria-label={`修改 ${k}`}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          setEditingRowModal((prev) => (prev ? { ...prev, draft: { ...prev.draft, [k]: nextVal } } : null));
                        }}
                      />
                    </label>
                  ))}
                </div>
                <div style={{ fontSize: adminFont.note, color: color.mute }}>
                  点击「暂存修改」后可继续修改其他行，最后点击「应用已暂存的变更并重新校验」一次性提交。
                </div>
              </div>
            )}
          </Modal>
          <Space wrap style={{ marginTop: space.md }}>
            {totalStagedCount > 0 && (
              <Button
                size="small"
                type="primary"
                loading={dryBusy}
                disabled={committing || restoring}
                data-testid="import-footer-apply-staged"
                onClick={() => void applyStagedBatch()}
              >
                应用已暂存的 {formatInt(totalStagedCount)} 项并重新校验
              </Button>
            )}
            <Button
              size="small"
              type={totalStagedCount > 0 ? 'default' : 'primary'}
              disabled={
                busy ||
                totalStagedCount > 0 ||
                errors > 0 ||
                (passing === 0 &&
                  !(mode === 'replace' && willDelete > 0) &&
                  !(mode === 'replace_scope' && totalValidatedRows > 0)) ||
                (mode === 'replace' && !replaceConfirmed)
              }
              loading={committing}
              onClick={() => void commit(false)}
            >
              {passing === 0 && mode === 'replace' && willDelete > 0 ? (
                <>全部入库（删 <span className="tnum">{willDelete}</span> 行）</>
              ) : mode === 'replace_scope' ? (
                <>按范围替换入库（<span className="tnum">{passing || totalValidatedRows}</span> 行）</>
              ) : table === '价格主表' ? (
                <>全部入库到 Raw 清洗区（<span className="tnum">{passing}</span> 行）</>
              ) : table === DISPLAY_PRICE_TABLE ? (
                <>全部入库到展示明细（<span className="tnum">{passing}</span> 行）</>
              ) : (
                <>全部入库（<span className="tnum">{passing}</span> 行）</>
              )}
            </Button>
            {errors > 0 && (
              <Button
                size="small"
                disabled={busy || passing === 0 || mode === 'replace' || mode === 'replace_scope'}
                title={
                  mode === 'replace' || mode === 'replace_scope'
                    ? '替换模式不支持只导入通过的行，请改好文件后再提交'
                    : undefined
                }
                onClick={() => void commit(true)}
              >
                只导入通过的 <span className="tnum">{passing}</span> 行
              </Button>
            )}
            <Button size="small" onClick={reset} disabled={committing}>
              取消
            </Button>
          </Space>
        </div>
      )}
    </div>
  );
  if (bare) return body;
  return (
    <AdminCard title="导入">
      {body}
    </AdminCard>
  );
}

/** 其他表的模板导出（价格表的导出在价格明细合并页工具行） */
function OtherTablesExport({ tables }: { tables: AdminTable[] }) {
  const { message } = App.useApp();
  const [table, setTable] = useState<AdminTable>(tables[0]);
  if (!isServiceMode()) {
    return <p style={{ margin: 0, fontSize: adminFont.body, color: color.body }}>静态只读版没有服务器，不提供模板导出；请使用服务器版。</p>;
  }
  const doExport = (fmt: 'xlsx' | 'csv'): void => {
    void downloadExport(exportUrl(table, fmt), `${table}.${fmt}`).catch((e) => {
      message.error(apiErrorText(e));
    });
  };
  return (
    <div>
      <Space wrap size={space.sm} align="center">
        <span style={{ fontSize: adminFont.body, color: color.body }}>表</span>
        <Select size="small" popupMatchSelectWidth={false} value={table} onChange={setTable} options={tables.map((t) => ({ value: t, label: t }))} style={{ width: 160 }} aria-label="导出表" />
        <Button size="small" type="primary" icon={<DownloadOutlined />} onClick={() => doExport('xlsx')} data-testid="export-other-tables">
          下载 xlsx 模板
        </Button>
        <Button size="small" icon={<DownloadOutlined />} onClick={() => doExport('csv')}>
          csv
        </Button>
      </Space>
      <p style={{ margin: `${space.sm}px 0 0`, fontSize: adminFont.note, color: color.mute }}>
        价格表的模板导出在价格明细页工具行「导出」或导入弹层中。模板单元格全部是文本（12+512GB、2026-11-25 不会被 Excel 改格式）。
      </p>
    </div>
  );
}

/** 「其他表导入导出」弹层（价格明细合并页的次级入口）：其他 11 张系统表的模板导出 + 导入 */
export default function OtherTablesIO({ open, onClose, canEdit, onDone }: { open: boolean; onClose: () => void; canEdit: boolean; onDone?: (info?: ImportDoneInfo) => void | Promise<void> }) {
  const [importBusy, setImportBusy] = useState(false);
  useEffect(() => {
    if (!open) setImportBusy(false);
  }, [open]);
  if (!open) return null;
  return (
    <Modal
      title="其他表导入导出"
      open={open}
      onCancel={() => {
        if (!importBusy) onClose();
      }}
      closable={!importBusy}
      maskClosable={!importBusy}
      keyboard={!importBusy}
      footer={null}
      width={920}
      style={{ top: 24, maxWidth: 'calc(100vw - 32px)' }}
      destroyOnHidden
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: space.base, minWidth: 0, maxHeight: '72vh', overflowY: 'auto', overflowX: 'hidden' }}>
        <OtherTablesExport tables={OTHER_TABLES} />
        <ImportPanel tables={OTHER_TABLES} canEdit={canEdit} onDone={onDone} onBusyChange={setImportBusy} bare />
      </div>
    </Modal>
  );
}
