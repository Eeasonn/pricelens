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
import { useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, Modal, Radio, Select, Space, Table, Upload } from 'antd';
import { DownloadOutlined, InboxOutlined, UndoOutlined } from '@ant-design/icons';
import {
  ADMIN_TABLES,
  AdminApiError,
  exportUrl,
  importFile,
  queryTable,
  refreshPack,
  restoreBackup,
  rowsToCsv,
  type AdminTable,
  type ImportResult,
  type RowResult,
  type TableRow,
} from '../../data/adminApi';
import { color, radius, space } from '../../theme/tokens';
import { AdminCard, StatusTag, adminFont, formatInt, type TagTone } from './adminUi';
import { isServiceMode } from '../../data/serviceMode';
import BorderBeamBox from '../../components/leibox/BorderBeamBox';

const STATUS: Record<RowResult['status'], { label: string; tone: TagTone }> = {
  update: { label: '更新', tone: 'ok' },
  new: { label: '新增', tone: 'new' },
  unchanged: { label: '未变', tone: 'neutral' },
  error: { label: '错误', tone: 'error' },
};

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

/** 通用导入流水线（价格主表 / 其他表共用）；canEdit=false 或静态模式不渲染 */
export function ImportPanel({ tables, canEdit, defaultTable, onDone, bare }: ImportPanelProps) {
  const { message, modal } = App.useApp();
  const [table, setTable] = useState<AdminTable>(defaultTable ?? tables[0]);
  const [mode, setMode] = useState<'upsert' | 'replace'>('upsert');
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);
  const [file, setFile] = useState<Blob | null>(null);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ backupId: string | null; summary: ImportResult['summary']; restored?: boolean } | null>(null);
  const [tableRows, setTableRows] = useState<number | null>(null);
  /** dryRun 回传的非「未变」行（line = 当前提交文件的行号）；origLine = 用户原文件里的行号 */
  const parsed = useRef<{ columns: string[]; rows: { line: number; origLine: number; row: TableRow }[] } | null>(null);
  /** 当前提交文件行号 → 用户原文件行号（替换建议值后重交的是「只含改动行」的 csv，行号要映射回原文件） */
  const [lineMap, setLineMap] = useState<Map<number, number> | null>(null);

  const reset = (): void => {
    setResult(null);
    setFile(null);
    setFileName('');
    setDone(null);
    setLineMap(null);
  };

  const runDry = async (body: Blob, t: AdminTable = table): Promise<void> => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await importFile(t, body, { mode, dryRun: true, echo: true });
      parsed.current =
        r.columns && r.parsedRows
          ? { columns: r.columns, rows: r.parsedRows.map((x) => ({ ...x, origLine: x.line })) }
          : null;
      setResult(r);
      const total = await queryTable(t, { limit: 1 });
      setTableRows(total.total);
    } catch (e) {
      setResult(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const commit = async (partial: boolean): Promise<void> => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const r = await importFile(table, file, { mode, dryRun: false, partial });
      await refreshPack();
      setDone({ backupId: r.backupId, summary: r.summary });
      setResult(null);
      message.success(`导入完成，备份编号 ${r.backupId ?? '—'}；价格走势已刷新`);
      await onDone?.();
    } catch (e) {
      if (e instanceof AdminApiError && e.results.length) setResult({ results: e.results, summary: e.summary ?? { update: 0, new: 0, unchanged: 0, error: 0 }, backupId: null });
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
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
        await restoreBackup(done.backupId!);
        await refreshPack();
        setDone({ ...done, restored: true });
        message.success('已撤销这次导入，表与图表已恢复');
        await onDone?.();
      },
    });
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
    setFile(blob);
    setLineMap(nextMap);
    setFileName(`${fileName.replace(/（已替换建议值）$/, '')}（已替换建议值）`);
    // runDry 读 lineMap 状态：本轮直接用新映射
    setBusy(true);
    setError(null);
    try {
      const r = await importFile(table, blob, { mode, dryRun: true, echo: true });
      parsed.current = r.columns && r.parsedRows ? { columns: r.columns, rows: r.parsedRows.map((x) => ({ ...x, origLine: nextMap.get(x.line) ?? x.line })) } : null;
      setResult(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const summary = result?.summary;
  const errors = summary?.error ?? 0;
  const passing = (summary?.update ?? 0) + (summary?.new ?? 0);
  const presentIds = useMemo(() => new Set((result?.results ?? []).filter((r) => r.status !== 'error' && r.rowId).map((r) => r.rowId)), [result]);
  const willDelete = mode === 'replace' && tableRows != null ? Math.max(0, tableRows - presentIds.size) : 0;

  const visibleResults = useMemo(() => {
    const rs = result?.results ?? [];
    // 未变行不铺满表：只列 错误 / 更新 / 新增；未变只计数
    return rs.filter((r) => r.status !== 'unchanged');
  }, [result]);

  if (!canEdit || !isServiceMode()) {
    return <p style={{ margin: 0, fontSize: adminFont.body, color: color.body }}>静态只读版不能导入；请使用服务器版。</p>;
  }

  const body = (
    <div>
      <Space wrap size={space.base} align="center" style={{ marginBottom: space.md }}>
        {tables.length > 1 && (
          <Space size={space.sm}>
            <span style={{ fontSize: adminFont.body, color: color.body }}>表</span>
            <Select
              value={table}
              onChange={(v) => {
                setTable(v);
                reset();
              }}
              options={tables.map((t) => ({ value: t, label: t }))}
              style={{ width: 160 }}
              aria-label="导入表"
            />
          </Space>
        )}
        <Radio.Group
          value={mode}
          onChange={(e) => {
            setMode(e.target.value);
            setReplaceConfirmed(false);
          }}
          optionType="button"
          options={[
            { value: 'upsert', label: '按行更新（默认）' },
            { value: 'replace', label: '整表替换' },
          ]}
        />
      </Space>
      <BorderBeamBox active={busy} testId="import-upload-beam" style={{ display: 'flow-root', height: 142 }}>
        <Upload.Dragger
          accept=".xlsx,.csv"
          multiple={false}
          showUploadList={false}
          beforeUpload={(f) => {
            setLineMap(null);
            setFile(f);
            setFileName(f.name);
            void runDry(f);
            return false;
          }}
          disabled={busy}
          style={{ background: color.canvasSoft, borderRadius: radius.card, border: 'none' }}
        >
          <p style={{ margin: 0, color: color.mute }}>
            <InboxOutlined style={{ fontSize: 24 }} />
          </p>
          <p style={{ margin: `${space.xs}px 0 0`, fontSize: adminFont.body, color: color.ink }}>{fileName || '把导出的模板改好后拖到这里，或点击选择 xlsx / csv'}</p>
          <p style={{ margin: `${space.xs}px 0 0`, fontSize: adminFont.note, color: color.mute }}>{busy ? '正在校验与处理数据…' : '先校验、不入库；看完校验结果再决定入库'}</p>
        </Upload.Dragger>
      </BorderBeamBox>

      {error && <Alert type="error" showIcon message={error} style={{ marginTop: space.md }} />}

      {done && (
        <Alert
          style={{ marginTop: space.md }}
          type={done.restored ? 'info' : 'success'}
          showIcon
          message={done.restored ? '这次导入已撤销' : '导入完成'}
          description={
            <span>
              <span className="tnum">更新 {done.summary.update} · 新增 {done.summary.new}</span> · 备份编号 <span className="tnum">{done.backupId ?? '—'}</span>
            </span>
          }
          action={!done.restored && done.backupId ? <Button size="small" icon={<UndoOutlined />} onClick={undo}>撤销这次导入</Button> : undefined}
        />
      )}

      {result && summary && (
        <div data-testid="import-result" className="lpl-admin-fade-in" style={{ marginTop: space.md }}>
          <div style={{ display: 'flex', gap: space.lg, alignItems: 'baseline', padding: `${space.sm}px 0`, borderBottom: `1px solid ${color.hairline}`, marginBottom: space.md }}>
            <span style={{ fontSize: adminFont.body, fontWeight: 600, color: color.ink }}>校验结果</span>
            <span className="tnum" style={{ fontSize: adminFont.body }}>更新 {formatInt(summary.update)}</span>
            <span className="tnum" style={{ fontSize: adminFont.body }}>新增 {formatInt(summary.new)}</span>
            <span className="tnum" style={{ fontSize: adminFont.body }}>未变 {formatInt(summary.unchanged)}</span>
            <span className="tnum" style={{ fontSize: adminFont.body, color: errors ? color.error : color.body, fontWeight: errors ? 600 : 400 }}>错误 {formatInt(errors)}</span>
          </div>
          {mode === 'replace' && (
            <div role="alert" style={{ padding: `${space.sm}px ${space.md}px`, marginBottom: space.md, border: `1px solid ${color.error}`, borderRadius: radius.control, color: color.error, fontSize: adminFont.body }}>
              整表替换：表里没在文件中出现的 <b className="tnum">{formatInt(willDelete)}</b> 行会被删除。
              <div style={{ marginTop: space.xs }}>
                <Checkbox checked={replaceConfirmed} onChange={(e) => setReplaceConfirmed(e.target.checked)}>
                  <span style={{ color: color.error }}>我已确认要删除这些行</span>
                </Checkbox>
              </div>
            </div>
          )}
          <Table<RowResult>
            className="lpl-admin-table"
            size="small"
            rowKey={(r, i) => `${r.line ?? 'x'}-${r.rowId}-${i}`}
            dataSource={visibleResults}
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
                render: (v: string[]) => (v.length ? <ul style={{ margin: 0, paddingLeft: 16, fontSize: adminFont.note, color: color.body }}>{v.map((x) => <li key={x}>{x}</li>)}</ul> : <span style={{ color: color.mute }}>—</span>),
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
          <Space style={{ marginTop: space.md }}>
            <Button
              type="primary"
              disabled={busy || errors > 0 || passing === 0 || (mode === 'replace' && !replaceConfirmed)}
              loading={busy}
              onClick={() => void commit(false)}
            >
              全部入库（<span className="tnum">{passing}</span> 行）
            </Button>
            {errors > 0 && (
              <Button disabled={busy || passing === 0 || (mode === 'replace' && !replaceConfirmed)} onClick={() => void commit(true)}>
                只导入通过的 <span className="tnum">{passing}</span> 行
              </Button>
            )}
            <Button onClick={reset} disabled={busy}>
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
  const [table, setTable] = useState<AdminTable>(tables[0]);
  if (!isServiceMode()) {
    return <p style={{ margin: 0, fontSize: adminFont.body, color: color.body }}>静态只读版没有服务器，不提供模板导出；请使用服务器版。</p>;
  }
  return (
    <div>
      <Space wrap size={space.sm} align="center">
        <span style={{ fontSize: adminFont.body, color: color.body }}>表</span>
        <Select value={table} onChange={setTable} options={tables.map((t) => ({ value: t, label: t }))} style={{ width: 160 }} aria-label="导出表" />
        <Button type="primary" icon={<DownloadOutlined />} href={exportUrl(table, 'xlsx')} data-testid="export-other-tables">
          下载 xlsx 模板
        </Button>
        <Button icon={<DownloadOutlined />} href={exportUrl(table, 'csv')}>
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
export default function OtherTablesIO({ open, onClose, canEdit }: { open: boolean; onClose: () => void; canEdit: boolean }) {
  return (
    <Modal
      title="其他表导入导出"
      open={open}
      onCancel={onClose}
      footer={null}
      width={920}
      destroyOnHidden
    >
      <div style={{ display: 'grid', gap: space.base, maxHeight: '68vh', overflowY: 'auto' }}>
        <OtherTablesExport tables={OTHER_TABLES} />
        <ImportPanel tables={OTHER_TABLES} canEdit={canEdit} />
      </div>
    </Modal>
  );
}
