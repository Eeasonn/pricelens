// ============================================================
// 管理台可编辑表的草稿状态（B2 / B3 共用）：原始行 + 改动行 + 新增行 + 删除行ID。
// 待保存计数 = 改动 + 新增 + 删除；离开页面（页内跳转 / 关闭页签）前确认。
// 保存 = writeRows(upserts, deletes, reason) → 成功后 refreshPack()（图表立即反映）。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AdminApiError,
  apiErrorText,
  fetchAllRows,
  refreshPack,
  writeRows,
  type AdminTable,
  type RefreshPackResult,
  type RowResult,
  type TableRow,
} from '../../data/adminApi';
import { registerLeaveGuard } from '../../state/PageContext';
import { registerReloadDirtyCheck } from '../../data/serviceMode';
import { pendingActionText } from '../../components/dirtyCopy';

let tmpSeq = 0;
/** 新增行的临时键（不进表；保存时行ID 留空由服务器分配） */
export const newTmpKey = (): string => `__new_${++tmpSeq}`;
export const TMP_KEY = '__tmp';

export const rowKeyOf = (r: TableRow): string => r['行ID'] || r[TMP_KEY] || '';

/** 行的可读摘要（给「第 N 行」的括注用）：默认取行里前 2 个非空列的值；页面可传入更贴切的写法（如 品牌 型号 · 平台 · 周） */
const defaultRowLabel = (row: TableRow): string =>
  Object.entries(row)
    .filter(([k, v]) => k !== '行ID' && k !== TMP_KEY && (v ?? '').trim() !== '')
    .slice(0, 2)
    .map(([, v]) => v)
    .join(' · ');

const LINE_REF = /第\s*(\d+)\s*行/g;
/** 括注片段（全角括号，内部不再套括号）：切出来是为了不改写括注里的文字 */
const PAREN = /(（[^（）]*）)/;

/** 把校验原因里的「第 N 行」补上用户能定位的说明（2026-12-04 审计 C-27 前端半）。
 *  服务端文案里的 N 是「提交给它的第几个」：行内保存 = 第几处改动，导入 = 当前提交文件的行号——
 *  界面上都没有这个行号（表格没有行号列；点过「替换建议值」后文件也换了）。noteOf 返回 null 时保持原文。
 *  可重复调用：已带括注的「第 N 行」与括注里的文字都不会再改写。 */
export function localizeReason(text: string, noteOf: (n: number) => string | null | undefined): string {
  const parts = text.split(PAREN);
  let out = '';
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    if (i % 2 === 1) {
      out += seg; // 括注内部原样
      continue;
    }
    const followedByParen = i + 1 < parts.length;
    out += seg.replace(LINE_REF, (raw: string, n: string, offset: number) => {
      if (followedByParen && offset + raw.length === seg.length) return raw; // 这一处已经带括注
      const note = noteOf(Number(n));
      return note ? `${raw}（${note}）` : raw;
    });
  }
  return out;
}

function rowsEqual(a: TableRow, b: TableRow): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (k === TMP_KEY) continue;
    if ((a[k] ?? '') !== (b[k] ?? '')) return false;
  }
  return true;
}

interface CoreDraft {
  base: TableRow[];
  baseVersion?: string;
  baseMap: Map<string, TableRow>;
  rows: TableRow[];
  dirtyKeys: Set<string>;
  deleted: Set<string>;
}

const EMPTY_CORE: CoreDraft = {
  base: [],
  baseMap: new Map(),
  rows: [],
  dirtyKeys: new Set(),
  deleted: new Set(),
};

export interface DraftState {
  rows: TableRow[];
  dirtyKeys: Set<string>;
  deleted: Set<string>;
  count: number;
  results: Map<string, RowResult>;
  saving: boolean;
  error: string | null;
  baseVersion?: string;
  setBase: (rows: TableRow[], version?: string | null) => void;
  edit: (key: string, patch: TableRow) => void;
  add: (row: TableRow, afterKey?: string) => string;
  remove: (key: string) => void;
  removeMany: (keys: readonly string[]) => void;
  reorder: (rows: TableRow[], changedKeys: string[]) => void;
  discard: () => void;
  save: (
    reason: string,
    saveOpts?: { extraUpserts?: TableRow[]; rowOverrides?: Record<string, TableRow> },
  ) => Promise<{ ok: boolean; backupId?: string | null; refreshed?: RefreshPackResult; errorResults?: Map<string, RowResult> }>;
}

export function useDraftRows(
  table: AdminTable,
  opts: { onSaved?: () => void; onReload?: () => void | Promise<void>; rowLabelOf?: (row: TableRow) => string } = {},
): DraftState {
  const [core, setCore] = useState<CoreDraft>(EMPTY_CORE);
  const [results, setResults] = useState<Map<string, RowResult>>(new Map());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSavedRef = useRef(opts.onSaved);
  onSavedRef.current = opts.onSaved;
  const onReloadRef = useRef(opts.onReload);
  onReloadRef.current = opts.onReload;
  const rowLabelOfRef = useRef(opts.rowLabelOf);
  rowLabelOfRef.current = opts.rowLabelOf;
  const conflictStaleRef = useRef(false);
  const savingRef = useRef(false);
  const baseEpochRef = useRef(0);
  const discardSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      discardSeqRef.current += 1;
    };
  }, []);

  const { rows, dirtyKeys, deleted, baseVersion } = core;
  const count = dirtyKeys.size + deleted.size;
  const countRef = useRef(count);
  countRef.current = count;
  const hasDirty = count > 0;

  useEffect(() => {
    if (!hasDirty) return;
    const unregisterLeave = registerLeaveGuard(
      () => countRef.current === 0 || window.confirm(pendingActionText(countRef.current, '离开')),
    );
    const unregisterDirty = registerReloadDirtyCheck(() => countRef.current > 0);
    const onUnload = (e: BeforeUnloadEvent): void => {
      if (countRef.current > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      unregisterLeave();
      unregisterDirty();
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [hasDirty]);

  const setBase = useCallback((next: TableRow[], version?: string | null) => {
    baseEpochRef.current += 1;
    conflictStaleRef.current = false;
    const baseMap = new Map<string, TableRow>();
    for (const r of next) baseMap.set(rowKeyOf(r), r);
    setCore({
      base: next,
      baseVersion: version || undefined,
      baseMap,
      rows: next,
      dirtyKeys: new Set(),
      deleted: new Set(),
    });
    setResults(new Map());
    setError(null);
  }, []);

  const edit = useCallback((key: string, patch: TableRow) => {
    setCore((prev) => {
      let updated: TableRow | null = null;
      const nextRows = prev.rows.map((r) => {
        if (rowKeyOf(r) !== key) return r;
        updated = { ...r, ...patch };
        return updated;
      });
      if (!updated) return prev;
      const nextDirty = new Set(prev.dirtyKeys);
      const orig = prev.baseMap.get(key);
      if (orig && rowsEqual(updated, orig)) nextDirty.delete(key);
      else nextDirty.add(key);
      return { ...prev, rows: nextRows, dirtyKeys: nextDirty };
    });
  }, []);

  const add = useCallback((row: TableRow, afterKey?: string) => {
    const k = newTmpKey();
    const fresh = { ...row, 行ID: '', [TMP_KEY]: k };
    setCore((prev) => {
      const i = afterKey ? prev.rows.findIndex((r) => rowKeyOf(r) === afterKey) : -1;
      const nextRows = i < 0 ? [fresh, ...prev.rows] : [...prev.rows.slice(0, i + 1), fresh, ...prev.rows.slice(i + 1)];
      const nextDirty = new Set(prev.dirtyKeys);
      nextDirty.add(k);
      return { ...prev, rows: nextRows, dirtyKeys: nextDirty };
    });
    return k;
  }, []);

  const removeMany = useCallback((keys: readonly string[]) => {
    const targetSet = new Set(keys);
    if (targetSet.size === 0) return;
    setCore((prev) => {
      const nextRows = prev.rows.filter((r) => !targetSet.has(rowKeyOf(r)));
      const nextDirty = new Set(prev.dirtyKeys);
      const nextDeleted = new Set(prev.deleted);
      for (const k of targetSet) {
        nextDirty.delete(k);
        if (!k.startsWith('__new_')) nextDeleted.add(k);
      }
      return { ...prev, rows: nextRows, dirtyKeys: nextDirty, deleted: nextDeleted };
    });
  }, []);

  const remove = useCallback((key: string) => removeMany([key]), [removeMany]);

  const reorder = useCallback((next: TableRow[], changedKeys: string[]) => {
    setCore((prev) => {
      const byKey = new Map(next.map((r) => [rowKeyOf(r), r]));
      const nextDirty = new Set(prev.dirtyKeys);
      for (const k of changedKeys) {
        const cur = byKey.get(k);
        const orig = prev.baseMap.get(k);
        if (cur && orig && rowsEqual(cur, orig)) nextDirty.delete(k);
        else nextDirty.add(k);
      }
      return { ...prev, rows: next, dirtyKeys: nextDirty };
    });
  }, []);

  const discard = useCallback(() => {
    baseEpochRef.current += 1;
    const dSeq = ++discardSeqRef.current;
    const epochAtDiscard = baseEpochRef.current;
    setCore((prev) => ({
      ...prev,
      rows: prev.base,
      dirtyKeys: new Set(),
      deleted: new Set(),
    }));
    setResults(new Map());
    setError(null);
    if (conflictStaleRef.current) {
      conflictStaleRef.current = false;
      if (onReloadRef.current) {
        void onReloadRef.current();
      } else {
        void fetchAllRows(table)
          .then((r) => {
            if (!mountedRef.current || dSeq !== discardSeqRef.current || baseEpochRef.current !== epochAtDiscard) return;
            setBase(r.rows, r.tablesVersion);
          })
          .catch(() => {});
      }
    }
  }, [table, setBase]);

  const save = useCallback(
    async (reason: string, saveOpts?: { extraUpserts?: TableRow[]; rowOverrides?: Record<string, TableRow> }) => {
      if (savingRef.current) return { ok: false, backupId: null };
      savingRef.current = true;
      const epochAtStart = baseEpochRef.current;
      const TRANSIENT_DECL_COLS = new Set(['新增型号', '系列', '新增平台', '新增国家', '新增配置']);
      const submittedPairs = rows
        .filter((r) => dirtyKeys.has(rowKeyOf(r)))
        .map((r) => {
          const k = rowKeyOf(r);
          const { [TMP_KEY]: _tmp, ...clean } = r;
          const override = saveOpts?.rowOverrides?.[k];
          const toSend = override ? { ...clean, ...override } : clean;
          return { key: k, row: clean, toSend };
        });
      const keysInOrder = submittedPairs.map((x) => x.key);
      const submittedByKey = new Map(submittedPairs.map((x) => [x.key, x.row]));
      const submittedDeleted = new Set(deleted);
      const upserts = [...submittedPairs.map((x) => x.toSend), ...(saveOpts?.extraUpserts ?? [])];
      setSaving(true);
      setError(null);
      try {
        // 草稿的版本与首次读取的行绑定，后台统计、全选和其他请求都不能替换它。
        const out = baseVersion
          ? await writeRows(table, upserts, [...submittedDeleted], reason, { expectedVersion: baseVersion })
          : await writeRows(table, upserts, [...submittedDeleted], reason);
        const allocByKey = new Map<string, string>();
        for (const res of out.results ?? []) {
          if (res.line != null && res.rowId && res.line <= keysInOrder.length) {
            const origKey = keysInOrder[res.line - 1];
            if (origKey && origKey.startsWith('__new_')) allocByKey.set(origKey, res.rowId);
          }
        }
        if (mountedRef.current && baseEpochRef.current === epochAtStart) {
          // 只清除本次实际提交且期间未被二次修改的草稿，并把服务端新分配的行ID 回填到表行上
          setCore((prev) => {
            const nextBaseMap = new Map(prev.baseMap);
            const nextDirtyKeys = new Set(prev.dirtyKeys);
            const nextDeleted = new Set(prev.deleted);
            for (const delKey of submittedDeleted) nextDeleted.delete(delKey);

            const stripTmp = (r: TableRow): TableRow => {
              const { [TMP_KEY]: _t, ...rest } = r;
              return rest;
            };
            const nextRows = prev.rows.map((r) => {
              const k = rowKeyOf(r);
              const submitted = submittedByKey.get(k);
              if (!submitted) return r;
              const override = saveOpts?.rowOverrides?.[k];
              const cleanOverride: TableRow = {};
              if (override) {
                for (const [okCol, okVal] of Object.entries(override)) {
                  if (!TRANSIENT_DECL_COLS.has(okCol)) cleanOverride[okCol] = okVal;
                }
              }
              const newId = allocByKey.get(k);
              const committed: TableRow = newId
                ? { ...submitted, ...cleanOverride, 行ID: newId }
                : { ...submitted, ...cleanOverride };
              const commKey = newId || k;
              const currentClean = stripTmp(r);
              nextBaseMap.delete(k);
              nextBaseMap.set(commKey, committed);
              if (rowsEqual(currentClean, submitted)) {
                nextDirtyKeys.delete(k);
                return committed;
              }
              // 提交期间又被改过：保留当前修改，但把基线 / 行ID 同步到最新已提交版本
              if (newId) {
                nextDirtyKeys.delete(k);
                nextDirtyKeys.add(commKey);
                return { ...currentClean, 行ID: newId };
              }
              return r;
            });
            return {
              base: nextRows.filter((r) => !rowKeyOf(r).startsWith('__new_')),
              baseMap: nextBaseMap,
              baseVersion: out.tablesVersion || prev.baseVersion,
              rows: nextRows,
              dirtyKeys: nextDirtyKeys,
              deleted: nextDeleted,
            };
          });
          conflictStaleRef.current = false;
          setResults(new Map());
        }
        const refreshed = await refreshPack();
        if (mountedRef.current) onSavedRef.current?.();
        return { ok: true, backupId: out.backupId, refreshed };
      } catch (e) {
        const errLike = e as { status?: number; code?: string } | null;
        const canApplyError = mountedRef.current && baseEpochRef.current === epochAtStart;
        if (canApplyError && (errLike?.status === 409 || errLike?.code === 'version_conflict')) {
          conflictStaleRef.current = true;
        }
        // 原因里的「第 N 行」：N 是本次提交的第 N 处改动（表格没有行号列），换成那一行的可读摘要（审计 C-27）
        const describeLine = (n: number): string | null => {
          const k = keysInOrder[n - 1];
          if (!k) return null;
          const target = rows.find((r) => rowKeyOf(r) === k);
          if (!target) return null;
          const label = rowLabelOfRef.current ? rowLabelOfRef.current(target) : defaultRowLabel(target);
          return k.startsWith('__new_') ? `新增行${label ? ` ${label}` : ''}` : label || `本次第 ${n} 处改动`;
        };
        let errMap: Map<string, RowResult> | undefined;
        if (e instanceof AdminApiError && e.results.length) {
          // 逐行校验结果回显：results 与 upserts 同序（line = 序号 1 起）；删除行的错误 line = null
          const m = new Map<string, RowResult>();
          for (const r of e.results) {
            const localized: RowResult = { ...r, reasons: r.reasons.map((t) => localizeReason(t, describeLine)) };
            if (r.line != null && keysInOrder[r.line - 1]) m.set(keysInOrder[r.line - 1], localized);
            else if (r.rowId) m.set(r.rowId, localized);
          }
          errMap = m;
          if (canApplyError) setResults(m);
        }
        if (canApplyError) setError(localizeReason(apiErrorText(e), describeLine));
        return { ok: false, errorResults: errMap };
      } finally {
        savingRef.current = false;
        if (mountedRef.current) setSaving(false);
      }
    },
    [rows, dirtyKeys, deleted, table, baseVersion],
  );

  return useMemo(
    () => ({ rows, dirtyKeys, deleted, count, results, saving, error, baseVersion, setBase, edit, add, remove, removeMany, reorder, discard, save }),
    [rows, dirtyKeys, deleted, count, results, saving, error, baseVersion, setBase, edit, add, remove, removeMany, reorder, discard, save],
  );
}
