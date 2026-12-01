// ============================================================
// 管理台可编辑表的草稿状态（B2 / B3 共用）：原始行 + 改动行 + 新增行 + 删除行ID。
// 未保存计数 = 改动 + 新增 + 删除；离开页面（页内跳转 / 关闭页签）前确认。
// 保存 = writeRows(upserts, deletes, reason) → 成功后 refreshPack()（图表立即反映）。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { refreshPack, writeRows, AdminApiError, type AdminTable, type RowResult, type TableRow } from '../../data/adminApi';
import { setLeaveGuard } from '../../state/PageContext';

let tmpSeq = 0;
/** 新增行的临时键（不进表；保存时行ID 留空由服务器分配） */
export const newTmpKey = (): string => `__new_${++tmpSeq}`;
export const TMP_KEY = '__tmp';

export const rowKeyOf = (r: TableRow): string => r['行ID'] || r[TMP_KEY] || '';

export interface DraftState {
  rows: TableRow[];
  dirtyKeys: Set<string>;
  deleted: Set<string>;
  count: number;
  results: Map<string, RowResult>;
  saving: boolean;
  error: string | null;
  setBase: (rows: TableRow[]) => void;
  edit: (key: string, patch: TableRow) => void;
  add: (row: TableRow, afterKey?: string) => string;
  remove: (key: string) => void;
  reorder: (rows: TableRow[], changedKeys: string[]) => void;
  discard: () => void;
  save: (reason: string) => Promise<{ ok: boolean; backupId?: string | null }>;
}

export function useDraftRows(table: AdminTable, opts: { onSaved?: () => void } = {}): DraftState {
  const [base, setBaseRows] = useState<TableRow[]>([]);
  const [rows, setRows] = useState<TableRow[]>([]);
  const [dirtyKeys, setDirty] = useState<Set<string>>(new Set());
  const [deleted, setDeleted] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<Map<string, RowResult>>(new Map());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const count = dirtyKeys.size + deleted.size;
  const countRef = useRef(count);
  countRef.current = count;

  useEffect(() => {
    setLeaveGuard(() => countRef.current === 0 || window.confirm(`有 ${countRef.current} 处未保存的修改，离开后将丢失。确定离开？`));
    const onUnload = (e: BeforeUnloadEvent): void => {
      if (countRef.current > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      setLeaveGuard(null);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  const setBase = useCallback((next: TableRow[]) => {
    setBaseRows(next);
    setRows(next);
    setDirty(new Set());
    setDeleted(new Set());
    setResults(new Map());
    setError(null);
  }, []);

  const edit = useCallback((key: string, patch: TableRow) => {
    setRows((rs) => rs.map((r) => (rowKeyOf(r) === key ? { ...r, ...patch } : r)));
    setDirty((d) => new Set(d).add(key));
  }, []);

  const add = useCallback((row: TableRow, afterKey?: string) => {
    const k = newTmpKey();
    const fresh = { ...row, 行ID: '', [TMP_KEY]: k };
    setRows((rs) => {
      const i = afterKey ? rs.findIndex((r) => rowKeyOf(r) === afterKey) : -1;
      if (i < 0) return [fresh, ...rs];
      return [...rs.slice(0, i + 1), fresh, ...rs.slice(i + 1)];
    });
    setDirty((d) => new Set(d).add(k));
    return k;
  }, []);

  const remove = useCallback((key: string) => {
    setRows((rs) => rs.filter((r) => rowKeyOf(r) !== key));
    setDirty((d) => {
      const n = new Set(d);
      n.delete(key);
      return n;
    });
    if (!key.startsWith('__new_')) setDeleted((d) => new Set(d).add(key));
  }, []);

  const reorder = useCallback((next: TableRow[], changedKeys: string[]) => {
    setRows(next);
    setDirty((d) => {
      const n = new Set(d);
      for (const k of changedKeys) n.add(k);
      return n;
    });
  }, []);

  const discard = useCallback(() => setBase(base), [base, setBase]);

  const save = useCallback(
    async (reason: string) => {
      const upserts = rows
        .filter((r) => dirtyKeys.has(rowKeyOf(r)))
        .map((r) => {
          const { [TMP_KEY]: _tmp, ...clean } = r;
          return clean;
        });
      const keysInOrder = rows.filter((r) => dirtyKeys.has(rowKeyOf(r))).map(rowKeyOf);
      setSaving(true);
      setError(null);
      try {
        const out = await writeRows(table, upserts, [...deleted], reason);
        await refreshPack();
        opts.onSaved?.();
        return { ok: true, backupId: out.backupId };
      } catch (e) {
        if (e instanceof AdminApiError && e.results.length) {
          // 逐行校验结果回显：results 与 upserts 同序（line = 序号 1 起）；删除行的错误 line = null
          const m = new Map<string, RowResult>();
          for (const r of e.results) {
            if (r.line != null && keysInOrder[r.line - 1]) m.set(keysInOrder[r.line - 1], r);
            else if (r.rowId) m.set(r.rowId, r);
          }
          setResults(m);
        }
        setError(e instanceof Error ? e.message : String(e));
        return { ok: false };
      } finally {
        setSaving(false);
      }
    },
    [rows, dirtyKeys, deleted, table, opts],
  );

  return useMemo(
    () => ({ rows, dirtyKeys, deleted, count, results, saving, error, setBase, edit, add, remove, reorder, discard, save }),
    [rows, dirtyKeys, deleted, count, results, saving, error, setBase, edit, add, remove, reorder, discard, save],
  );
}
