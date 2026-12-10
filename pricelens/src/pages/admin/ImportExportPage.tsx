// ============================================================
// 数据管理台 · 导入导出（2026-12-02 合并页重构）：
// 价格主表的导入 / 导出已并入「价格明细」合并页（PriceDetailPage）；本文件保留两块共用件——
//  · ImportPanel：通用导入流水线（上传 xlsx / csv → dryRun 试运行 → 逐行校验结果
//    （汇总 + 行号 / 行ID / 状态 / 原因 / 「是不是指 ××」一键替换后重新校验）→ 全部入库 /
//    只导入通过的行；整表替换红色警示 + 勾选确认；完成提示带备份编号与「撤销这次导入」）。
//    价格主表导入（合并页弹层）与其他表导入（本弹层）走同一份流水线。
//  · 默认导出 OtherTablesIO：「其他表导入导出」弹层——销量表 / 对标表 / 大促表 / 档位阶梯 /
//    时间匹配 / 产品树 / 链接运营表 / 国家默认平台 / 对比品牌配置 / 补采任务 的模板导出与导入。
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, Modal, Radio, Segmented, Select, Space, Table, Upload } from 'antd';
import { DownloadOutlined, InboxOutlined, UndoOutlined } from '@ant-design/icons';
import {
  ADMIN_TABLES,
  AdminApiError,
  apiErrorText,
  applyRawPriceClean,
  dismissImportReviewBatch,
  downloadExport,
  downloadRawCleanXlsx,
  exportUrl,
  fetchImportReviewBatches,
  importFile,
  previewRawPriceFile,
  queryTable,
  refreshNote,
  refreshPack,
  restoreBackup,
  rowsToCsv,
  type AdminTable,
  type EntityCheckNewPlatform,
  type EntityCheckNewProduct,
  type EntityCheckSimilarCandidate,
  type EntityCheckSimilarProduct,
  type ImportResult,
  type ImportReviewBatch,
  type RawCleanDecisions,
  type RawCleanJobStatus,
  type RawCleanPreview,
  type RawIncrementalSummary,
  type RawUpdateMode,
  type RowResult,
  type TableRow,
} from '../../data/adminApi';
import { canRestoreBackups, useRole } from '../../access/role';
import { color, errorSoftInk, radius, space } from '../../theme/tokens';
import { AdminCard, StatusTag, adminFont, formatInt, weekLabel, type TagTone } from './adminUi';
import { isServiceMode } from '../../data/serviceMode';
import { estimateImportSideEffects, hasImportSideEffects, loadSideEffectTables, type SideEffectTables } from './importSideEffects';
import { localizeReason } from './useDraftRows';
import { canonicalCountryOptions } from './CanonicalFieldControls';
import { EntityReconciliationCard, type ResolvedCountryMeta } from './EntityReconciliationCard';
import { RawJobProgressBanner, RawPriceCleanerPanel } from './RawCleanerPanel';
import { cloneRawDecisions, countPendingDecisionChanges } from './rawCleanStaging';
import BorderBeamBox from '../../components/leibox/BorderBeamBox';

const STATUS: Record<RowResult['status'], { label: string; tone: TagTone }> = {
  update: { label: '更新', tone: 'ok' },
  new: { label: '新增', tone: 'new' },
  unchanged: { label: '未变', tone: 'neutral' },
  error: { label: '错误', tone: 'error' },
};

/** 校验原因里的「第 N 行」→ 用户原文件里的行号（2026-12-04 审计 C-27）：服务端的 N 是当前提交文件的行号，
 *  点过「替换建议值」后那份 csv 只含改动行，行号与原文件对不上。map 为空或行号没变时保持原文。 */
const origLineNote = (n: number, map: Map<number, number> | null): string | null => {
  const m = map?.get(n);
  return m != null && m !== n ? `原文件第 ${m} 行` : null;
};
const localizeReasons = (results: RowResult[], map: Map<number, number> | null): RowResult[] =>
  results.map((r) => ({ ...r, reasons: r.reasons.map((t) => localizeReason(t, (n) => origLineNote(n, map))) }));

/** 「其他表」= 除价格主表外的全部系统表（价格主表的导入导出在价格明细合并页里） */
export const OTHER_TABLES: AdminTable[] = ADMIN_TABLES.filter((t) => t !== '价格主表');

interface ImportPanelProps {
  /** 提供的表（多于一张时出表选择框） */
  tables: AdminTable[];
  canEdit: boolean;
  /** 默认选中的表 */
  defaultTable?: AdminTable;
  /** 任一次入库 / 撤销完成后回调（合并页用它刷新异常标记与补采任务计数） */
  onDone?: () => void | Promise<void>;
  /** 弹层里不重复包卡片标题 */
  bare?: boolean;
}

const emptyRawDecisions = (): RawCleanDecisions => ({
  modelMap: {},
  countryMap: {},
  newCountries: {},
  seriesMap: {},
  confirmedNewProducts: [],
  confirmedNewPlatforms: [],
  skipLines: [],
  autoDeclareNew: false,
  updateMode: 'incremental',
});

/** 通用导入流水线（价格主表 / 其他表共用）；canEdit=false 或静态模式不渲染 */
export function ImportPanel({ tables, canEdit, defaultTable, onDone, bare }: ImportPanelProps) {
  const { message, modal } = App.useApp();
  const role = useRole();
  const canUndo = canRestoreBackups(role);
  const [table, setTable] = useState<AdminTable>(defaultTable ?? tables[0]);
  const [mode, setMode] = useState<'upsert' | 'replace'>('upsert');
  const [cleanFlow, setCleanFlow] = useState<'standard' | 'raw'>('standard');
  const [rawHandoff, setRawHandoff] = useState<{ sheet?: string; matchedColumns?: string[]; message: string } | null>(null);
  const [rawPreview, setRawPreview] = useState<RawCleanPreview | null>(null);
  const [rawJobProgress, setRawJobProgress] = useState<RawCleanJobStatus | null>(null);
  const [reviewBatches, setReviewBatches] = useState<ImportReviewBatch[]>([]);
  const [rawDecisions, setRawDecisions] = useState<RawCleanDecisions>(emptyRawDecisions);
  const [rawAppliedDecisions, setRawAppliedDecisions] = useState<RawCleanDecisions | null>(null);
  const rawPendingCount = rawPreview ? countPendingDecisionChanges(rawDecisions, rawAppliedDecisions) : 0;
  const [stdCountryMap, setStdCountryMap] = useState<RawCleanDecisions['countryMap']>({});
  const [stdNewCountries, setStdNewCountries] = useState<RawCleanDecisions['newCountries']>({});
  const [stdSeriesMap, setStdSeriesMap] = useState<RawCleanDecisions['seriesMap']>({});
  const [stdConfirmedPlatforms, setStdConfirmedPlatforms] = useState<string[]>([]);
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);
  const [file, setFile] = useState<Blob | null>(null);
  const [fileName, setFileName] = useState('');
  const rawFileRef = useRef<Blob | null>(null);
  const rawFileNameRef = useRef('');
  const [dryBusy, setDryBusy] = useState(false);
  const [committing, setCommitting] = useState(false);
  const busy = dryBusy || committing;
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{
    backupId: string | null;
    summary: ImportResult['summary'];
    incrementalSummary?: RawIncrementalSummary;
    skippedCount?: number;
    droppedReview?: number;
    reusedPreview?: boolean;
    restored?: boolean;
  } | null>(null);
  const [tableRows, setTableRows] = useState<number | null>(null);
  /** 价格主表专用的比对表（产品树 / 国家默认平台 / 时间匹配 / 待补采任务）：估「连带新增」用（审计 C-26）；null = 没读或读失败 */
  const [sideTables, setSideTables] = useState<SideEffectTables | null>(null);
  /** dryRun 回传的非「未变」行（line = 当前提交文件的行号）；origLine = 用户原文件里的行号 */
  const parsed = useRef<{ columns: string[]; rows: { line: number; origLine: number; row: TableRow }[] } | null>(null);
  /** 当前提交文件行号 → 用户原文件行号（替换建议值后重交的是「只含改动行」的 csv，行号要映射回原文件） */
  const [lineMap, setLineMap] = useState<Map<number, number> | null>(null);
  /** 在途校验序号：切表 / 重置 / 重新上传时递增，旧校验结果一律丢弃（C-19） */
  const drySeqRef = useRef(0);

  useEffect(() => {
    if (table !== '价格主表' || !isServiceMode() || typeof fetchImportReviewBatches !== 'function') return;
    let alive = true;
    void fetchImportReviewBatches()
      .then((list) => {
        if (alive) setReviewBatches(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [table]);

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
    setRawHandoff(null);
    setRawPreview(null);
    setRawAppliedDecisions(null);
    setRawJobProgress(null);
    setRawDecisions(emptyRawDecisions());
    setStdCountryMap({});
    setStdNewCountries({});
    setStdSeriesMap({});
    setStdConfirmedPlatforms([]);
    setReplaceConfirmed(false);
    parsed.current = null;
  };

  const runRawPreview = async (body: Blob, decisions: RawCleanDecisions): Promise<void> => {
    const seq = ++drySeqRef.current;
    setDryBusy(true);
    setError(null);
    setRawHandoff(null);
    setDone(null);
    setRawJobProgress(null);
    try {
      const prev = await previewRawPriceFile(body, decisions, {
        onProgress: (job) => {
          if (seq === drySeqRef.current) setRawJobProgress(job);
        },
      });
      if (seq !== drySeqRef.current) return;
      setRawPreview(prev);
      const nextApplied = cloneRawDecisions({
        ...decisions,
        ...(prev.uploadKey ? { uploadKey: prev.uploadKey } : {}),
      });
      setRawAppliedDecisions(nextApplied);
      if (prev.uploadKey) {
        setRawDecisions((cur) => (cur.uploadKey === prev.uploadKey ? cur : { ...cur, uploadKey: prev.uploadKey }));
      }
    } catch (e) {
      if (seq !== drySeqRef.current) return;
      setRawPreview(null);
      setError(apiErrorText(e));
    } finally {
      if (seq === drySeqRef.current) {
        setDryBusy(false);
        setRawJobProgress(null);
      }
    }
  };

  const runDry = async (
    body: Blob,
    t: AdminTable = table,
    m: 'upsert' | 'replace' = mode,
    mapOverride: Map<number, number> | null = lineMap,
  ): Promise<void> => {
    const seq = ++drySeqRef.current;
    setDryBusy(true);
    setError(null);
    setRawHandoff(null);
    setRawPreview(null);
    setDone(null);
    try {
      const r = await importFile(t, body, { mode: m, dryRun: true, echo: true });
      if (seq !== drySeqRef.current) return;
      parsed.current =
        r.columns && r.parsedRows
          ? { columns: r.columns, rows: r.parsedRows.map((x) => ({ ...x, origLine: mapOverride?.get(x.line) ?? x.line })) }
          : null;
      // 原因里的「第 N 行」换成用户原文件的行号（审计 C-27）：只在数据入口做一次，渲染处不再重复处理
      setResult({ ...r, results: localizeReasons(r.results, mapOverride) });
      // 价格主表：顺手读出比对用的各表，估这次导入会连带往别的表写什么（审计 C-26）；读不到就不显示
      const sideP = t === '价格主表' ? loadSideEffectTables().catch(() => null) : Promise.resolve(null);
      const total = await queryTable(t, { limit: 1 });
      if (seq !== drySeqRef.current) return;
      setTableRows(total.total);
      setSideTables(await sideP);
    } catch (e) {
      if (seq !== drySeqRef.current) return;
      setResult(null);
      if (e instanceof AdminApiError && e.code === 'raw_full_table_detected') {
        const sheet = typeof e.meta?.sheet === 'string' ? e.meta.sheet : undefined;
        const matched = Array.isArray(e.meta?.matchedColumns) ? e.meta.matchedColumns.map(String) : undefined;
        setRawHandoff({ sheet, matchedColumns: matched, message: e.message });
        return;
      }
      setError(apiErrorText(e));
    } finally {
      if (seq === drySeqRef.current) setDryBusy(false);
    }
  };

  const commit = async (partial: boolean): Promise<void> => {
    if (!file) return;
    if (mode === 'replace' && partial) return;
    setCommitting(true);
    setError(null);
    try {
      const r = await importFile(table, file, { mode, dryRun: false, partial });
      const refreshed = await refreshPack();
      setDone({ backupId: r.backupId, summary: r.summary });
      setResult(null);
      const msg = `导入完成，备份编号 ${r.backupId ?? '—'}${refreshNote(refreshed)}`;
      if (refreshed.ok) message.success(msg);
      else message.warning(msg);
      await onDone?.();
    } catch (e) {
      if (e instanceof AdminApiError && e.results.length) {
        // 入库被拒：逐行原因同样把「第 N 行」换成原文件行号（审计 C-27）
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
        try {
          await restoreBackup(done.backupId!);
          const refreshed = await refreshPack();
          setDone({ ...done, restored: true });
          const msg = refreshed.ok ? '已撤销这次导入，表与图表已恢复' : `已撤销这次导入${refreshNote(refreshed)}`;
          if (refreshed.ok) message.success(msg);
          else message.warning(msg);
          await onDone?.();
        } catch (e) {
          message.error(apiErrorText(e));
        }
      },
    });
  };

  const commitRaw = async (opts?: { partial?: boolean }): Promise<void> => {
    const srcFile = rawFileRef.current ?? file;
    if (!srcFile) return;
    const updateMode = rawDecisions.updateMode ?? rawPreview?.updateMode ?? 'incremental';
    const apiMode = updateMode === 'replace' ? 'replace' : 'upsert';
    setCommitting(true);
    setError(null);
    setRawJobProgress(null);
    try {
      const decisionsToSend: RawCleanDecisions = {
        ...rawDecisions,
        updateMode,
        ...(rawPreview?.uploadKey ? { uploadKey: rawPreview.uploadKey } : {}),
        ...(rawPendingCount === 0 && rawPreview?.cacheKey ? { cacheKey: rawPreview.cacheKey } : {}),
      };
      const r = await applyRawPriceClean(srcFile, decisionsToSend, {
        mode: apiMode,
        updateMode,
        partial: updateMode === 'replace' ? Boolean(rawDecisions.allowPartialReplace || opts?.partial) : Boolean(opts?.partial),
        onProgress: (job) => setRawJobProgress(job),
      });
      const refreshed = await refreshPack();
      setDone({
        backupId: r.backupId,
        summary: r.summary,
        incrementalSummary: r.incrementalSummary,
        skippedCount: r.skippedRows?.total,
        droppedReview: r.droppedReview,
        reusedPreview: r.reusedPreview,
      });
      setRawPreview(null);
      if (isServiceMode() && typeof fetchImportReviewBatches === 'function') {
        void fetchImportReviewBatches().then(setReviewBatches).catch(() => undefined);
      }
      const msg = `清洗入库完成，备份编号 ${r.backupId ?? '—'}${refreshNote(refreshed)}`;
      if (refreshed.ok) message.success(msg);
      else message.warning(msg);
      await onDone?.();
    } catch (e) {
      setError(apiErrorText(e));
    } finally {
      setCommitting(false);
      setRawJobProgress(null);
    }
  };

  const reDryRunParsed = async (cols: string[], rows: TableRow[], labelSuffix: string): Promise<void> => {
    const p = parsed.current;
    if (!p || mode === 'replace') return;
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
      const cleanBase = fileName.replace(/（(?:已统一标准品名|已替换建议值|已映射国家|已补充系列|已声明平台)）$/, '');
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
    if (!p || mode === 'replace') return;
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
    if (!p || mode === 'replace') return;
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
    if (table === '价格主表' && meta?.isNew) {
      for (const extra of ['国家名', '区域', '币种', '新增国家']) {
        if (!cols.includes(extra)) cols.push(extra);
      }
    }
    const rows = p.rows.map((x) => {
      if ('国家编码' in x.row || table === '价格主表' || table === '对比品牌配置' || table === '补采任务') {
        const hit = (x.row['国家编码'] ?? '').trim() === rawName || (x.row['国家名'] ?? '').trim() === rawName;
        if (!hit) return x.row;
        const patch: TableRow = { 国家编码: code };
        if (meta?.isNew) {
          patch['国家名'] = meta.name;
          if (meta.region) patch['区域'] = meta.region;
          patch['币种'] = meta.currency;
          if (table === '价格主表') patch['新增国家'] = '是';
        } else {
          if (canonOpt) {
            patch['国家名'] = canonOpt.name;
            patch['区域'] = canonOpt.region;
            patch['币种'] = canonOpt.currency;
          }
          if (table === '价格主表' && '新增国家' in x.row) patch['新增国家'] = '';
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

  const applyModelSeriesUpdate = async (
    ind: string,
    brand: string,
    model: string,
    series: string,
  ): Promise<void> => {
    const p = parsed.current;
    if (!p || mode === 'replace' || table !== '价格主表') return;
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

  const confirmNewPlatformEntity = async (pf: EntityCheckNewPlatform): Promise<void> => {
    const p = parsed.current;
    if (!p || mode === 'replace' || table !== '价格主表') return;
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

  /** 一键替换建议值：把该行该列换成建议值，把文件里「有改动 / 有错」的行重新组成 csv 再校验
   *  （原样导回的未变行按行更新本来就不入库，不必重交）；之后入库也用这份 csv。
   *  整表替换模式下不可用——重交的 csv 只含改动行，会把其余行当成「文件里没有」而删除。 */
  const applySuggestion = async (res: RowResult, idx: number): Promise<void> => {
    const p = parsed.current;
    if (!p || res.line == null || mode === 'replace') return;
    const field = res.suggestFields?.[idx];
    if (!field) return;
    const rows = p.rows.map((x) => (x.line === res.line ? { ...x.row, [field]: res.suggestions[idx] } : x.row));
    const nextMap = new Map(p.rows.map((x, i) => [i + 2, x.origLine]));
    const blob = rowsToCsv(p.columns, rows);
    const seq = ++drySeqRef.current;
    // 先校验再替换当前文件与映射：校验失败时保留上一次已成功的校验状态（Batch 3）
    setDryBusy(true);
    setError(null);
    try {
      const r = await importFile(table, blob, { mode, dryRun: true, echo: true });
      if (seq !== drySeqRef.current) return;
      setFile(blob);
      setLineMap(nextMap);
      setFileName(`${fileName.replace(/（已替换建议值）$/, '')}（已替换建议值）`);
      parsed.current = r.columns && r.parsedRows ? { columns: r.columns, rows: r.parsedRows.map((x) => ({ ...x, origLine: nextMap.get(x.line) ?? x.line })) } : null;
      setResult({ ...r, results: localizeReasons(r.results, nextMap) });
    } catch (e) {
      if (seq !== drySeqRef.current) return;
      setError(apiErrorText(e));
    } finally {
      if (seq === drySeqRef.current) setDryBusy(false);
    }
  };

  const summary = result?.summary;
  const errors = summary?.error ?? 0;
  const passing = (summary?.update ?? 0) + (summary?.new ?? 0);
  const presentIds = useMemo(() => new Set((result?.results ?? []).filter((r) => r.status !== 'error' && r.rowId).map((r) => r.rowId)), [result]);
  const errorExistingIds = useMemo(() => new Set((result?.results ?? []).filter((r) => r.status === 'error' && r.rowId).map((r) => r.rowId)), [result]);
  const missingFromFile = mode === 'replace' && tableRows != null ? Math.max(0, tableRows - presentIds.size - errorExistingIds.size) : 0;
  const willDelete = mode === 'replace' && tableRows != null ? Math.max(0, tableRows - presentIds.size - errorExistingIds.size) : 0;

  const visibleResults = useMemo(() => {
    const rs = result?.results ?? [];
    // 未变行不铺满表：只列 错误 / 更新 / 新增；未变只计数
    return rs.filter((r) => r.status !== 'unchanged');
  }, [result]);
  /** 价格主表的连带新增预估（审计 C-26）：只算会入库的行（更新 / 新增），按文件里的先后 */
  const sideEffects = useMemo(() => {
    if (table !== '价格主表' || !result || !sideTables || !parsed.current) return null;
    const statusOf = new Map(result.results.map((r) => [r.line, r.status]));
    const passingRows: { row: TableRow; isNew: boolean }[] = [];
    for (const x of parsed.current.rows) {
      const st = statusOf.get(x.line);
      if (st !== 'update' && st !== 'new') continue;
      passingRows.push({ row: x.row, isNew: st === 'new' });
    }
    return estimateImportSideEffects(passingRows, sideTables);
    // parsed 是 ref：它总与 result 同时更新，依赖 result 即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, sideTables, table]);
  /** 原因里的「第 N 行」→ 用户原文件里的行号（审计 C-27） */
  const reasonNote = (n: number): string | null => origLineNote(n, lineMap);

  if (!canEdit || !isServiceMode()) {
    return <p style={{ margin: 0, fontSize: adminFont.body, color: color.body }}>静态只读版不能导入；请使用服务器版。</p>;
  }

  const body = (
    <div style={{ minWidth: 0, maxWidth: '100%' }}>
      <Space wrap size={space.base} align="center" style={{ marginBottom: space.md }}>
        {tables.length > 1 && (
          <Space size={space.sm}>
            <span style={{ fontSize: adminFont.body, color: color.body }}>表</span>
            <Select
              size="small"
              popupMatchSelectWidth={false}
              value={table}
              disabled={committing}
              onChange={(v) => {
                setTable(v);
                if (v !== '价格主表') setCleanFlow('standard');
                reset();
              }}
              options={tables.map((t) => ({ value: t, label: t }))}
              style={{ width: 160 }}
              aria-label="导入表"
            />
          </Space>
        )}
        {table === '价格主表' && (
          <Segmented
            size="small"
            aria-label="导入方式"
            data-testid="import-flow-switch"
            value={cleanFlow}
            disabled={busy}
            onChange={(v) => {
              const nextFlow = v as 'standard' | 'raw';
              setCleanFlow(nextFlow);
              let nextDecisions = rawDecisions;
              if (nextFlow === 'raw') {
                if (mode === 'replace') {
                  nextDecisions = { ...rawDecisions, updateMode: 'replace' };
                  setRawDecisions(nextDecisions);
                }
                setMode('upsert');
                setReplaceConfirmed(false);
              }
              setError(null);
              setRawHandoff(null);
              const srcFile = rawFileRef.current ?? file;
              if (nextFlow === 'raw' && srcFile) {
                void runRawPreview(srcFile, nextDecisions);
              } else if (nextFlow === 'standard' && srcFile) {
                setRawPreview(null);
                void runDry(srcFile, table, mode, null);
              }
            }}
            options={[
              { label: '标准模板导入', value: 'standard' },
              { label: '原始全量表智能清洗', value: 'raw' },
            ]}
          />
        )}
        {cleanFlow === 'raw' ? (
          <span data-testid="raw-update-mode" style={{ display: 'inline-flex' }}>
            <Radio.Group
              name="raw-update-mode"
              size="small"
              optionType="button"
              value={rawDecisions.updateMode ?? rawPreview?.updateMode ?? 'incremental'}
              disabled={busy}
              onChange={(e) => {
                const nextMode = e.target.value as RawUpdateMode;
                const nextDecisions: RawCleanDecisions = { ...rawDecisions, updateMode: nextMode };
                setRawDecisions(nextDecisions);
                const srcFile = rawFileRef.current ?? file;
                if (srcFile && !done) void runRawPreview(srcFile, nextDecisions);
              }}
              options={[
                { value: 'incremental', label: '增量更新（推荐）' },
                { value: 'append_only', label: '仅追加新行' },
                { value: 'replace', label: '整表替换' },
              ]}
            />
          </span>
        ) : (
          <Radio.Group
            name="standard-import-mode"
            size="small"
            value={mode}
            disabled={committing}
            onChange={(e) => {
              const nextMode = e.target.value as 'upsert' | 'replace';
              setMode(nextMode);
              setReplaceConfirmed(false);
              if (nextMode === 'replace' && rawFileRef.current && rawFileRef.current !== file) {
                const orig = rawFileRef.current;
                setFile(orig);
                setFileName(rawFileNameRef.current);
                setLineMap(null);
                void runDry(orig, table, nextMode, null);
              } else if (file) {
                void runDry(file, table, nextMode, lineMap);
              }
            }}
            optionType="button"
            options={[
              { value: 'upsert', label: '按行更新（默认）' },
              { value: 'replace', label: '整表替换' },
            ]}
          />
        )}
      </Space>
      <BorderBeamBox active={busy} testId="import-upload-beam" style={{ display: 'flow-root', height: 142 }}>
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
            rawFileRef.current = f;
            rawFileNameRef.current = f.name;
            setFile(f);
            setFileName(f.name);
            if (table === '价格主表' && cleanFlow === 'raw') {
              void runRawPreview(f, rawDecisions);
            } else {
              void runDry(f, table, mode, null);
            }
            return false;
          }}
          disabled={busy}
          style={{ background: color.canvasSoft, borderRadius: radius.card, border: 'none' }}
        >
          <p style={{ margin: 0, color: color.mute }}>
            <InboxOutlined style={{ fontSize: 24 }} />
          </p>
          <p style={{ margin: `${space.xs}px 0 0`, fontSize: adminFont.body, color: color.ink }}>
            {fileName || (cleanFlow === 'raw' ? '把公司原始「全量表」xlsx / csv 拖到这里，或点击选择' : '把导出的模板改好后拖到这里，或点击选择 xlsx / csv')}
          </p>
          <p style={{ margin: `${space.xs}px 0 0`, fontSize: adminFont.note, color: color.mute }}>
            {busy ? '正在校验与处理数据…' : cleanFlow === 'raw' ? '自动识别双语表头与型号规格、拆出标准价格表与待人工确认清单' : '先校验、不入库；看完校验结果再决定入库'}
          </p>
        </Upload.Dragger>
      </BorderBeamBox>

      {cleanFlow === 'raw' && !rawPreview && rawJobProgress && rawJobProgress.status === 'running' && (
        <div style={{ marginTop: space.md }}>
          <RawJobProgressBanner jobProgress={rawJobProgress} />
        </div>
      )}

      {rawHandoff && (
        <Alert
          type="info"
          showIcon
          style={{ marginTop: space.md }}
          data-testid="raw-handoff-alert"
          message={rawHandoff.sheet ? `检测到原始「全量表」（页签：${rawHandoff.sheet}）` : '检测到原始「全量表」格式'}
          description={rawHandoff.message}
          action={
            <Button
              size="small"
              type="primary"
              data-testid="switch-to-raw-cleaner"
              onClick={() => {
                const srcFile = rawFileRef.current ?? file;
                const nextDecisions: RawCleanDecisions =
                  mode === 'replace' ? { ...rawDecisions, updateMode: 'replace' } : rawDecisions;
                if (mode === 'replace') setRawDecisions(nextDecisions);
                setCleanFlow('raw');
                setMode('upsert');
                setReplaceConfirmed(false);
                setRawHandoff(null);
                if (srcFile) void runRawPreview(srcFile, nextDecisions);
              }}
            >
              切换至智能清洗并预览
            </Button>
          }
        />
      )}

      {error && <Alert type="error" showIcon message={error} style={{ marginTop: space.md }} />}

      {done && (
        <Alert
          style={{ marginTop: space.md }}
          type={done.restored ? 'info' : 'success'}
          showIcon
          message={done.restored ? '这次导入已撤销' : '导入完成'}
          description={
            <span>
              <span className="tnum">更新 {done.summary.update} · 新增 {done.summary.new}</span>
              {done.incrementalSummary && (
                <span className="tnum">
                  {' '}· 未变跳过 {formatInt(done.incrementalSummary.unchangedExisting)} · 重复剔除 {formatInt(done.incrementalSummary.duplicateInFile)}
                </span>
              )}
              {(done.skippedCount ?? 0) > 0 && (
                <span className="tnum"> · 跳过校验失败 {formatInt(done.skippedCount ?? 0)} 行</span>
              )}
              {(done.droppedReview ?? 0) > 0 && (
                <span className="tnum"> · 未入库待复核 {formatInt(done.droppedReview ?? 0)} 行</span>
              )}
              {' '}· 备份编号 <span className="tnum">{done.backupId ?? '—'}</span>
            </span>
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

      {table === '价格主表' && reviewBatches.length > 0 && (
        <Alert
          type="info"
          showIcon
          style={{ marginTop: space.md }}
          data-testid="import-review-batches-card"
          message={`有 ${formatInt(reviewBatches.length)} 批近期的自动新增 / 清洗入库记录待复核`}
          description={
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: adminFont.note }}>
              {reviewBatches.slice(0, 5).map((b) => {
                const np = b.entityCheck?.summary?.newProductCount ?? 0;
                const nc = b.entityCheck?.summary?.newCountryCount ?? 0;
                const sp = b.entityCheck?.summary?.similarProductCount ?? 0;
                return (
                  <div key={b.batchId} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span className="tnum">
                      {b.createdAt} · {b.operator} · {b.updateMode ?? 'incremental'}
                      {np > 0 ? ` · 新产品 ${np}` : ''}
                      {nc > 0 ? ` · 新国家 ${nc}` : ''}
                      {sp > 0 ? ` · 相似型号 ${sp}` : ''}
                      {(b.skippedCount ?? 0) > 0 ? ` · 跳过 ${b.skippedCount} 行` : ''}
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

      {cleanFlow === 'raw' && rawPreview && (
        <RawPriceCleanerPanel
          preview={rawPreview}
          decisions={rawDecisions}
          busy={busy}
          jobProgress={rawJobProgress}
          canEdit={canEdit}
          hideUpdateModeSwitch
          pendingCount={rawPendingCount}
          onUpdateDecisions={(next) => {
            setRawDecisions(next);
          }}
          onApplyPending={() => {
            const srcFile = rawFileRef.current ?? file;
            if (srcFile) void runRawPreview(srcFile, rawDecisions);
          }}
          onDiscardPending={() => {
            if (rawAppliedDecisions) setRawDecisions(cloneRawDecisions(rawAppliedDecisions));
          }}
          onExport={(kind) => {
            const srcFile = rawFileRef.current ?? file;
            if (!srcFile) return;
            void downloadRawCleanXlsx(
              srcFile,
              {
                ...rawDecisions,
                cacheKey: rawPendingCount > 0 ? undefined : rawPreview.cacheKey,
                uploadKey: rawPreview.uploadKey ?? rawDecisions.uploadKey,
              },
              kind,
            ).catch((e) => {
              message.error(apiErrorText(e));
            });
          }}
          onCommit={(opts) => void commitRaw(opts)}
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
            onAdoptSimilar={mode === 'upsert' ? (sp, cand) => void adoptSimilarEntity(sp, cand) : undefined}
            onResolveCountry={mode === 'upsert' ? (rawName, code, meta) => void resolveCountryEntity(rawName, code, meta) : undefined}
            onConfirmNewProduct={mode === 'upsert' && table === '价格主表' ? (sp, series) => void confirmNewProductEntity(sp, series) : undefined}
            onSetSeries={mode === 'upsert' && table === '价格主表' ? (np, series) => void setSeriesEntity(np, series) : undefined}
            onConfirmNewPlatform={mode === 'upsert' && table === '价格主表' ? (pf) => void confirmNewPlatformEntity(pf) : undefined}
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
          {mode === 'replace' && (
            <div role="alert" style={{ padding: `${space.sm}px ${space.md}px`, marginBottom: space.md, border: `1px solid ${color.error}`, borderRadius: radius.control, color: color.error, fontSize: adminFont.body }}>
              {errors > 0 ? (
                <>
                  整表替换：存在 <b className="tnum">{formatInt(errors)}</b> 行校验失败（另有未出现在文件中的 <b className="tnum">{formatInt(missingFromFile)}</b> 行）。为避免误删失败行的原数据，整表替换模式不支持只导入通过的行，请修正文件后重新上传。
                </>
              ) : (
                <>
                  整表替换：表里没在文件中出现的 <b className="tnum">{formatInt(willDelete)}</b> 行会被删除。
                  <div style={{ marginTop: space.xs }}>
                    <Checkbox checked={replaceConfirmed} onChange={(e) => setReplaceConfirmed(e.target.checked)}>
                      <span style={{ color: color.error }}>我已确认要删除这些行</span>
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
                          <Button key={s} size="small" disabled={busy || !r.suggestFields?.[i] || !parsed.current || mode === 'replace'} title={mode === 'replace' ? '整表替换模式下请改好文件后重新上传' : undefined} onClick={() => void applySuggestion(r, i)}>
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
              disabled={busy || errors > 0 || passing === 0 || (mode === 'replace' && !replaceConfirmed)}
              loading={committing}
              onClick={() => void commit(false)}
            >
              全部入库（<span className="tnum">{passing}</span> 行）
            </Button>
            {errors > 0 && (
              <Button
                size="small"
                disabled={busy || passing === 0 || mode === 'replace'}
                title={mode === 'replace' ? '整表替换模式不支持只导入通过的行，请改好文件后整表导入' : undefined}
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

/** 其他表的模板导出（价格主表的导出在合并页工具行） */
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
        价格主表的模板导出在工具行「导出」里。模板单元格全部是文本（12+512GB、2026-11-25 不会被 Excel 改格式）。
      </p>
    </div>
  );
}

/** 「其他表导入导出」弹层（价格明细合并页的次级入口）：其他 10 张系统表的模板导出 + 导入 */
export default function OtherTablesIO({ open, onClose, canEdit, onDone }: { open: boolean; onClose: () => void; canEdit: boolean; onDone?: () => void | Promise<void> }) {
  return (
    <Modal
      title="其他表导入导出"
      open={open}
      onCancel={onClose}
      footer={null}
      width={920}
      style={{ top: 24, maxWidth: 'calc(100vw - 32px)' }}
      destroyOnHidden
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: space.base, minWidth: 0, maxHeight: '72vh', overflowY: 'auto', overflowX: 'hidden' }}>
        <OtherTablesExport tables={OTHER_TABLES} />
        <ImportPanel tables={OTHER_TABLES} canEdit={canEdit} onDone={onDone} />
      </div>
    </Modal>
  );
}
