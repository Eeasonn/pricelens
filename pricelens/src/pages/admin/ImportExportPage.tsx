// ============================================================
// 数据管理台 · 导入导出（2026-12-10 收窄重构）：
//  · 价格导入（ImportPanel）只接收两类系统标准表，拒绝原始「全量表」（全量表清洗已独立到 tools/raw-cleaner/ + Agent）：
//    1) 前端展示标准表（28 列 看板价格表，无店铺/颜色/版本/采信）→ 维表影响核对 → 直接写入「展示明细」并即时刷新看板；
//    2) Raw 标准价格表（含店铺/颜色/采集日期等候选字段，价格主表）→ 维表影响核对 → 进入「Raw 清洗确认」由人裁决后写入展示明细。
//  · 无论「按行更新」还是「整表替换」，均完整支持在维表影响核对卡原地处理：
//    相似型号归一 / 全新产品补系列 / 已有型号新配置补入产品树或纠偏 / 国家映射与新增 / 新平台确认 / 新周次提示。
//  · OtherTablesIO：其他 11 张系统表的模板导出与导入。
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, Modal, Radio, Select, Space, Table, Upload } from 'antd';
import { DownloadOutlined, InboxOutlined, UndoOutlined } from '@ant-design/icons';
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
import { EntityReconciliationCard, type ResolvedCountryMeta } from './EntityReconciliationCard';
import BorderBeamBox from '../../components/leibox/BorderBeamBox';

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

/** 「其他表」= 除价格两张表（看板价格表 / 价格主表）外的全部系统表 */
export const OTHER_TABLES: AdminTable[] = ADMIN_TABLES.filter((t) => t !== '价格主表' && t !== DISPLAY_PRICE_TABLE);

const isPriceTableName = (t: AdminTable): boolean => t === '价格主表' || t === DISPLAY_PRICE_TABLE;

export interface ImportPanelProps {
  /** 提供的表（多于一张非价格表时出表选择框；仅传价格表时启用 Raw/展示双标准自动识别） */
  tables: AdminTable[];
  canEdit: boolean;
  /** 默认选中的表 */
  defaultTable?: AdminTable;
  /** 任一次入库 / 撤销完成后回调（合并页用它刷新表格 / Raw 待确认计数） */
  onDone?: (info?: { targetTable: AdminTable; sideEffects?: WriteSideEffects }) => void | Promise<void>;
  /** 导入 Raw 标准表成功后引导前往「Raw 清洗确认」 */
  onGoRawClean?: () => void;
  /** 存在 6 维规格变动预警时引导前往「规格碎片体检」 */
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
    setReplaceConfirmed(false);
    parsed.current = null;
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
                '主系统数据管理台不再内嵌原始「全量表」清洗。请先使用独立清洗工具（tools/raw-cleaner/clean_cli.py）或交由内部 Agent 清洗为「Raw 标准价格表（含店铺/颜色）」或「28 列前端展示表」后再导入。',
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
      setResult({ ...r, results: localizeReasons(r.results, mapOverride) });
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
    if (!file) return;
    if ((mode === 'replace' || mode === 'replace_scope') && partial) return;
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
      await onDone?.({ targetTable: table, sideEffects: r.sideEffects });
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
      setCommitting(false);
    }
  };

  const undo = (): void => {
    if (!done?.backupId) return;
    modal.confirm({
      title: '撤销这次导入？',
      content: `将把表恢复到导入前（备份 ${done.backupId}）。恢复前会再备份一次当前表，可再次恢复。`,
      okText: '撤销导入',
      cancelText: '取消',
      onOk: async () => {
        setRestoring(true);
        try {
          await restoreBackup(done.backupId!);
          const refreshed = await refreshPack(done.targetTable === '价格主表' ? 'draft' : undefined);
          setDone({ ...done, restored: true });
          const msg = refreshed.ok ? '已撤销这次导入，表与图表已恢复' : `已撤销这次导入${refreshNote(refreshed)}`;
          if (refreshed.ok) message.success(msg);
          else message.warning(msg);
          await onDone?.({ targetTable: done.targetTable });
        } catch (e) {
          message.error(apiErrorText(e));
        } finally {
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
      const cleanBase = fileName.replace(/（(?:已统一标准品名|已替换建议值|已映射国家|已补充系列|已声明平台|已处理配置)）$/, '');
      setFileName(`${cleanBase}（${labelSuffix}）`);
      parsed.current =
        r.columns && r.parsedRows
          ? { columns: r.columns, rows: r.parsedRows.map((x) => ({ ...x, origLine: nextMap.get(x.line) ?? x.line })) }
          : null;
      setResult({ ...r, results: localizeReasons(r.results, nextMap) });
    } catch (e) {
      if (seq !== drySeqRef.current) return;
      setError(apiErrorText(e));
    } finally {
      if (seq === drySeqRef.current) setDryBusy(false);
    }
  };

  const adoptSimilarEntity = async (sp: EntityCheckSimilarProduct, cand: EntityCheckSimilarCandidate): Promise<void> => {
    const p = parsed.current;
    if (!p) return;
    const rows = p.rows.map((x) => {
      if (table === '对标表') {
        const mb = (x.row['主品牌'] ?? '').trim();
        const mm = (x.row['主型号'] ?? '').trim();
        const cb = (x.row['竞品品牌'] ?? '').trim();
        const cm = (x.row['竞品型号'] ?? '').trim();
        const hitMain = (!sp.brand || mb === sp.brand) && mm === sp.rawModel;
        const hitComp = (!sp.brand || cb === sp.brand) && cm === sp.rawModel;
        if (!hitMain && !hitComp) return x.row;
        return {
          ...x.row,
          ...(hitMain ? { ...(cand.brand ? { 主品牌: cand.brand } : {}), 主型号: cand.model } : {}),
          ...(hitComp ? { ...(cand.brand ? { 竞品品牌: cand.brand } : {}), 竞品型号: cand.model } : {}),
        };
      }
      const matchInd = !sp.industry || (x.row['产业'] ?? '').trim() === sp.industry;
      const matchBrand = !sp.brand || (x.row['品牌'] ?? '').trim() === sp.brand;
      const matchModel = (x.row['型号'] ?? '').trim() === sp.rawModel;
      if (!matchInd || !matchBrand || !matchModel) return x.row;
      return {
        ...x.row,
        ...(cand.brand ? { 品牌: cand.brand } : {}),
        型号: cand.model,
      };
    });
    await reDryRunParsed(p.columns, rows, '已统一标准品名');
  };

  const resolveCountryEntity = async (rawName: string, code: string, meta?: ResolvedCountryMeta): Promise<void> => {
    const p = parsed.current;
    if (!p) return;
    const nextCountryMap = { ...(stdCountryMap ?? {}) };
    const nextNewCountries = { ...(stdNewCountries ?? {}) };
    if (meta?.isNew) {
      nextNewCountries[rawName] = { code: meta.code, name: meta.name, region: meta.region, currency: meta.currency };
      delete nextCountryMap[rawName];
    } else if (code) {
      nextCountryMap[rawName] = { code };
      delete nextNewCountries[rawName];
    } else {
      delete nextCountryMap[rawName];
      delete nextNewCountries[rawName];
    }
    setStdCountryMap(nextCountryMap);
    setStdNewCountries(nextNewCountries);
    if (!code) return;

    const canonOpt = meta?.isNew ? undefined : canonicalCountryOptions().find((o) => o.value === code);
    const cols = [...p.columns];
    if (isPriceTableName(table) && meta?.isNew) {
      for (const extra of ['国家名', '区域', '币种', '新增国家']) {
        if (!cols.includes(extra)) cols.push(extra);
      }
    }
    const rows = p.rows.map((x) => {
      if ('国家编码' in x.row || isPriceTableName(table) || table === '对比品牌配置' || table === '补采任务') {
        const hit = (x.row['国家编码'] ?? '').trim() === rawName || (x.row['国家名'] ?? '').trim() === rawName;
        if (!hit) return x.row;
        const patch: TableRow = { 国家编码: code };
        if (meta?.isNew) {
          patch['国家名'] = meta.name;
          if (meta.region) patch['区域'] = meta.region;
          patch['币种'] = meta.currency;
          if (isPriceTableName(table)) patch['新增国家'] = '是';
        } else {
          if (canonOpt) {
            patch['国家名'] = canonOpt.name;
            patch['区域'] = canonOpt.region;
            patch['币种'] = canonOpt.currency;
          }
          if (isPriceTableName(table) && '新增国家' in x.row) patch['新增国家'] = '';
        }
        return { ...x.row, ...patch };
      }
      if ('国家' in x.row && (x.row['国家'] ?? '').trim() === rawName) {
        return { ...x.row, 国家: code };
      }
      return x.row;
    });
    await reDryRunParsed(cols, rows, '已映射国家');
  };

  const applyModelSeriesUpdate = async (ind: string, brand: string, model: string, series: string): Promise<void> => {
    const p = parsed.current;
    if (!p || !isPriceTableName(table)) return;
    const key = `${ind}|${brand}|${model}`;
    const trimmed = series.trim();
    const nextSeriesMap = { ...(stdSeriesMap ?? {}) };
    if (trimmed) nextSeriesMap[key] = trimmed;
    else delete nextSeriesMap[key];
    setStdSeriesMap(nextSeriesMap);

    const cols = [...p.columns];
    for (const extra of ['新增型号', '系列']) {
      if (!cols.includes(extra)) cols.push(extra);
    }
    const rows = p.rows.map((x) => {
      const matchInd = !ind || (x.row['产业'] ?? '').trim() === ind;
      const matchBrand = !brand || (x.row['品牌'] ?? '').trim() === brand;
      const matchModel = (x.row['型号'] ?? '').trim() === model;
      if (!matchInd || !matchBrand || !matchModel) return x.row;
      return {
        ...x.row,
        新增型号: '是',
        系列: trimmed || model,
      };
    });
    await reDryRunParsed(cols, rows, '已补充系列');
  };

  const confirmNewProductEntity = async (sp: EntityCheckSimilarProduct, series: string): Promise<void> => {
    await applyModelSeriesUpdate(sp.industry, sp.brand, sp.rawModel, series);
  };

  const setSeriesEntity = async (np: EntityCheckNewProduct, series: string): Promise<void> => {
    await applyModelSeriesUpdate(np.industry, np.brand, np.model, series);
  };

  const confirmNewConfigEntity = async (nc: EntityCheckNewConfig): Promise<void> => {
    const p = parsed.current;
    if (!p || !isPriceTableName(table)) return;
    const cKey = `${nc.industry}|${nc.brand}|${nc.model}|${nc.cfg1}|${nc.cfg2}|${nc.cfg3}|${nc.cfg4}`;
    setStdConfirmedConfigs((prev) => Array.from(new Set([...prev, cKey])));
    const cols = [...p.columns];
    if (!cols.includes('新增配置')) cols.push('新增配置');
    const rows = p.rows.map((x) => {
      const hit =
        (x.row['产业'] ?? '').trim() === nc.industry &&
        (x.row['品牌'] ?? '').trim() === nc.brand &&
        (x.row['型号'] ?? '').trim() === nc.model &&
        (x.row['配置1'] ?? '').trim() === nc.cfg1 &&
        (x.row['配置2'] ?? '').trim() === nc.cfg2 &&
        (x.row['配置3'] ?? '').trim() === nc.cfg3 &&
        (x.row['配置4'] ?? '').trim() === nc.cfg4;
      return hit ? { ...x.row, 新增配置: '是' } : x.row;
    });
    await reDryRunParsed(cols, rows, '已处理配置');
  };

  const replaceNewConfigEntity = async (nc: EntityCheckNewConfig, target: EntityCheckNewConfigOption): Promise<void> => {
    const p = parsed.current;
    if (!p || !isPriceTableName(table)) return;
    const cols = [...p.columns];
    const rows = p.rows.map((x) => {
      const hit =
        (x.row['产业'] ?? '').trim() === nc.industry &&
        (x.row['品牌'] ?? '').trim() === nc.brand &&
        (x.row['型号'] ?? '').trim() === nc.model &&
        (x.row['配置1'] ?? '').trim() === nc.cfg1 &&
        (x.row['配置2'] ?? '').trim() === nc.cfg2 &&
        (x.row['配置3'] ?? '').trim() === nc.cfg3 &&
        (x.row['配置4'] ?? '').trim() === nc.cfg4;
      return hit
        ? { ...x.row, 配置1: target.cfg1, 配置2: target.cfg2, 配置3: target.cfg3, 配置4: target.cfg4 }
        : x.row;
    });
    await reDryRunParsed(cols, rows, '已处理配置');
  };

  const confirmNewPlatformEntity = async (pf: EntityCheckNewPlatform): Promise<void> => {
    const p = parsed.current;
    if (!p || !isPriceTableName(table)) return;
    const pk = `${pf.country}|${pf.platform}`;
    setStdConfirmedPlatforms((prev) => Array.from(new Set([...prev, pk])));
    const cols = [...p.columns];
    if (!cols.includes('新增平台')) cols.push('新增平台');
    const rows = p.rows.map((x) => {
      if ((x.row['国家编码'] ?? '').trim() === pf.country && (x.row['平台'] ?? '').trim() === pf.platform) {
        return { ...x.row, 新增平台: '是' };
      }
      return x.row;
    });
    await reDryRunParsed(cols, rows, '已声明平台');
  };

  const applySuggestion = async (res: RowResult, idx: number): Promise<void> => {
    const p = parsed.current;
    if (!p || res.line == null) return;
    const field = res.suggestFields?.[idx];
    if (!field) return;
    const rows = p.rows.map((x) => (x.line === res.line ? { ...x.row, [field]: res.suggestions[idx] } : x.row));
    await reDryRunParsed(p.columns, rows, '已替换建议值');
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
          <Radio.Group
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
                void runDry(orig, table, nextMode, null, false);
              }
            }}
            optionType="button"
            options={[
              { value: 'upsert', label: '按行更新（默认）' },
              ...(supportsScopedReplace
                ? [{ value: 'replace_scope', label: '按文件内国家×产业范围替换（推荐）' }]
                : []),
              { value: 'replace', label: '整表替换' },
            ]}
          />
        </Space>
        {priceMode && (
          <Space size={space.xs} wrap>
            <Button size="small" icon={<DownloadOutlined />} onClick={() => downloadTemplate(DISPLAY_PRICE_TABLE)}>
              28 列展示模板
            </Button>
            <Button size="small" icon={<DownloadOutlined />} onClick={() => downloadTemplate('价格主表')}>
              Raw 模板（含店铺/颜色）
            </Button>
          </Space>
        )}
      </Space>

      {priceMode && (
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
          自动识别导入格式：<strong>28 列前端展示表</strong>（无店铺/颜色/版本/采信）校验后直接写入「展示明细」并即时刷新看板；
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
            {fileName || (priceMode ? '拖入 Raw 标准价格表（含店铺/颜色）或 28 列前端展示表（xlsx / csv）' : '把导出的模板改好后拖到这里，或点击选择 xlsx / csv')}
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
            {detectedFormat.kind === 'display' ? '28 列前端展示标准表' : 'Raw 标准价格表'}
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
                {' '}· 备份编号 <span className="tnum">{done.backupId ?? '—'}</span>
                {done.autoPublished ? ' · 已即时刷新前端看板' : ''}
              </span>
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
                        <b className="tnum">{formatInt(done.specDriftSummary.driftCount)}</b> 项 6 维规格变动预警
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
          message={`有 ${formatInt(reviewBatches.length)} 批历史待复核入库记录`}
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
                        data-testid={`dismiss-batch-${b.batchId}`}
                        style={{ padding: 0, height: 'auto', fontSize: adminFont.note }}
                        onClick={() => {
                          void dismissImportReviewBatch(b.batchId).then(setReviewBatches).catch((e) => message.error(apiErrorText(e)));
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
          <div style={{ display: 'flex', gap: space.lg, alignItems: 'baseline', padding: `${space.sm}px 0`, borderBottom: `1px solid ${color.hairline}`, marginBottom: space.md }}>
            <span style={{ fontSize: adminFont.body, fontWeight: 600, color: color.ink }}>校验结果</span>
            <span className="tnum" style={{ fontSize: adminFont.body }}>更新 {formatInt(summary.update)}</span>
            <span className="tnum" style={{ fontSize: adminFont.body }}>新增 {formatInt(summary.new)}</span>
            <span className="tnum" style={{ fontSize: adminFont.body }}>未变 {formatInt(summary.unchanged)}</span>
            <span className="tnum" style={{ fontSize: adminFont.body, color: errors ? errorSoftInk : color.body, fontWeight: errors ? 600 : 400 }}>错误 {formatInt(errors)}</span>
          </div>
          <EntityReconciliationCard
            entityCheck={result.entityCheck}
            busy={busy}
            countryMap={stdCountryMap}
            newCountries={stdNewCountries}
            seriesMap={stdSeriesMap}
            confirmedNewPlatforms={stdConfirmedPlatforms}
            confirmedNewConfigs={stdConfirmedConfigs}
            onAdoptSimilar={(sp, cand) => void adoptSimilarEntity(sp, cand)}
            onResolveCountry={(rawName, code, meta) => void resolveCountryEntity(rawName, code, meta)}
            onConfirmNewProduct={isPriceTableName(table) ? (sp, series) => void confirmNewProductEntity(sp, series) : undefined}
            onSetSeries={isPriceTableName(table) ? (np, series) => void setSeriesEntity(np, series) : undefined}
            onConfirmNewConfig={isPriceTableName(table) ? (nc) => void confirmNewConfigEntity(nc) : undefined}
            onReplaceNewConfig={isPriceTableName(table) ? (nc, opt) => void replaceNewConfigEntity(nc, opt) : undefined}
            onConfirmNewPlatform={isPriceTableName(table) ? (pf) => void confirmNewPlatformEntity(pf) : undefined}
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
          {mode === 'upsert' && scopeDiagnosis?.isPartialScope && (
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
                按文件内国家×产业范围替换（推荐）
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
                  按范围替换模式不支持只导入通过的行：当前存在 <b className="tnum">{formatInt(errors)}</b> 行校验失败，请修正后再提交。
                </span>
              ) : (
                <span className="tnum">
                  <strong>按文件内国家×产业范围替换（推荐）</strong>：仅替换本文件所含
                  {scopeDiagnosis?.fileCountries.length
                    ? ` ${scopeDiagnosis.fileCountries.length} 个国家（${scopeDiagnosis.fileCountries.slice(0, 5).map(countryNameOf).join('、')}${scopeDiagnosis.fileCountries.length > 5 ? ' 等' : ''}）`
                    : ''}
                  {scopeDiagnosis?.fileIndustries.length ? ` × ${scopeDiagnosis.fileIndustries.join('、')}` : ''}
                  {' '}范围内的现有记录；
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
                    改用「按文件内国家×产业范围替换（推荐）」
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
          <div style={{ minWidth: 0, width: '100%', maxWidth: '100%', overflowX: 'auto' }}>
            <Table<RowResult>
              className="lpl-admin-table"
              size="small"
              rowKey={(r, i) => `${r.line ?? 'x'}-${r.rowId}-${i}`}
              dataSource={visibleResults}
              scroll={{ x: 640 }}
              pagination={visibleResults.length > 50 ? { pageSize: 50, showSizeChanger: false } : false}
              locale={{ emptyText: '文件里的行与表内完全一致，没有要入库的改动' }}
              columns={[
                {
                  title: '行号',
                  dataIndex: 'line',
                  width: 64,
                  align: 'right',
                  render: (v: number | null) => <span className="tnum">{v == null ? '—' : lineMap?.get(v) ?? v}</span>,
                },
                { title: '行ID', dataIndex: 'rowId', width: 100, render: (v: string) => <span className="tnum">{v || '（新）'}</span> },
                { title: '状态', dataIndex: 'status', width: 72, render: (v: RowResult['status']) => <StatusTag tone={STATUS[v].tone}>{STATUS[v].label}</StatusTag> },
                {
                  title: '原因',
                  dataIndex: 'reasons',
                  render: (v: string[]) => (
                    v.length ? (
                      <ul style={{ margin: 0, paddingLeft: 16, fontSize: adminFont.note, color: color.body }}>
                        {v.map((x) => <li key={x}>{x}</li>)}
                      </ul>
                    ) : (
                      <span style={{ color: color.mute }}>—</span>
                    )
                  ),
                },
                {
                  title: '建议',
                  key: 'sg',
                  width: 220,
                  render: (_: unknown, r) =>
                    r.suggestions.length ? (
                      <Space direction="vertical" size={2}>
                        {r.suggestions.map((s, i) => (
                          <Button key={s} size="small" disabled={busy || !r.suggestFields?.[i] || !parsed.current} onClick={() => void applySuggestion(r, i)}>
                            替换为「{s}」并重新校验
                          </Button>
                        ))}
                      </Space>
                    ) : null,
                },
              ]}
            />
          </div>
          <Space style={{ marginTop: space.md }}>
            <Button
              size="small"
              type="primary"
              disabled={
                busy ||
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
export default function OtherTablesIO({ open, onClose, canEdit, onDone }: { open: boolean; onClose: () => void; canEdit: boolean; onDone?: () => void | Promise<void> }) {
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
