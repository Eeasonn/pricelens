// ============================================================
// 数据管理台 · 备份恢复：列出备份（时间、原因、操作者、涉及表、行数），「恢复到此」二次确认。
// 恢复前服务器会再备份一次当前表（恢复本身也可撤销）；恢复后重取数据包，图表立即反映。
// 风格同 2026-12-02 管理台整改：备份编号不作为列内容（放时间悬停），AdminProvider、小字号。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, App, Button, Checkbox, Input, Modal, Select, Table, Tooltip } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { apiErrorText, listBackups, listTableCounts, refreshNote, refreshPack, restoreBackup, type BackupInfo } from '../../data/adminApi';
import { dataMeta, type DataPackMeta } from '../../data';
import { noteUnpublishedChanges } from '../../data/packScope';
import { isServiceMode } from '../../data/serviceMode';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import { color, space } from '../../theme/tokens';
import { AdminFilterBar, AdminPageHeader, AdminProvider, StatusTag, adminFont, emitAdminBadges, formatInt, numStyle } from './adminUi';

const pad2 = (n: number): string => String(n).padStart(2, '0');
/** ISO 时间 → 本地「2026-12-04 14:52」 */
const fmtMinute = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

/** 「数据状态」（2026-12-04 审计修复 E-21）：当前装载的是哪份数据、销量表有多少行没进图。
 *  此前这些只在内存里（回落原因只进控制台），管理员无从发现「某型号没有销量」其实是销量表的配置列没对上。 */
function DataStatusCard(): ReactNode {
  const [meta, setMeta] = useState<DataPackMeta>(dataMeta);
  const serverOn = isServiceMode();
  useEffect(() => {
    const sync = (): void => setMeta(dataMeta());
    window.addEventListener(CONFIG_CHANGED_EVENT, sync);
    return () => window.removeEventListener(CONFIG_CHANGED_EVENT, sync);
  }, []);
  const issues = meta.salesUnmatched + meta.salesSkipped + meta.salesConfigUnmatched;
  const item = (label: string, value: ReactNode, title?: string): ReactNode => (
    <div key={label} title={title} style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <span style={{ fontSize: adminFont.note, color: color.mute }}>{label}</span>
      <span className="tnum" style={{ fontSize: adminFont.body, color: color.ink }}>{value}</span>
    </div>
  );
  return (
    <section className="lpl-admin-section" data-testid="admin-data-status">
      <div className="lpl-admin-section-title">
        <span>数据状态</span>
        {issues > 0 && (
          <Tooltip title="这部分销量记录因型号/国家/配置未匹配或期间格式异常未计入看板图表，详见下方三项拆分计数">
            <span>
              <StatusTag tone="warn">销量表有 {formatInt(issues)} 行未进图</StatusTag>
            </span>
          </Tooltip>
        )}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: space.lg }}>
        {serverOn && item('数据来源', meta.source === 'server' ? '服务器数据' : '内置数据')}
        {item('数据版本', meta.tablesVersion ? meta.tablesVersion.slice(0, 8) : '—', meta.tablesVersion ?? undefined)}
        {item('生成时间', meta.generatedAt ? fmtMinute(meta.generatedAt) : '—')}
        {item('销量表 · 型号或国家对不上', formatInt(meta.salesUnmatched))}
        {item('销量表 · 配置对不上', formatInt(meta.salesConfigUnmatched))}
        {item('销量表 · 期间非法', formatInt(meta.salesSkipped))}
      </div>
    </section>
  );
}

export default function BackupsPage({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [rows, setRows] = useState<BackupInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tableFilter, setTableFilter] = useState<string | undefined>(undefined);
  const [opFilter, setOpFilter] = useState<string | undefined>(undefined);
  const [q, setQ] = useState('');
  /** 各表当前行数（恢复确认框里与快照行数对照）；读不到 = null */
  const [currentCounts, setCurrentCounts] = useState<Record<string, number> | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<BackupInfo | null>(null);
  const [alsoPublish, setAlsoPublish] = useState(true);
  const [restoring, setRestoring] = useState(false);
  const restoringRef = useRef(false);
  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const [list, counts] = await Promise.all([listBackups(), listTableCounts()]);
      if (seq !== reqIdRef.current) return;
      setRows(list);
      setCurrentCounts(counts);
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
    return () => {
      reqIdRef.current += 1;
    };
  }, [load]);

  const tableOptions = useMemo(() => {
    const s = new Set<string>();
    for (const r of rows) for (const t of Object.keys(r.tables ?? {})) s.add(t);
    return [...s].sort().map((t) => ({ value: t, label: t }));
  }, [rows]);

  const operatorOptions = useMemo(() => {
    const s = new Set<string>();
    for (const r of rows) if (r.operator) s.add(r.operator);
    return [...s].sort().map((o) => ({ value: o, label: o }));
  }, [rows]);

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (tableFilter && !(tableFilter in (r.tables ?? {}))) return false;
      if (opFilter && r.operator !== opFilter) return false;
      if (kw) {
        const hay = `${r.time} ${r.reason} ${r.operator} ${Object.keys(r.tables ?? {}).join(' ')} ${r.id}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [rows, tableFilter, opFilter, q]);

  const restore = (b: BackupInfo): void => {
    setAlsoPublish(true);
    setRestoreTarget(b);
  };

  const confirmRestore = async (): Promise<void> => {
    const b = restoreTarget;
    if (!b || restoring || restoringRef.current) return;
    restoringRef.current = true;
    setRestoring(true);
    try {
      const r = await restoreBackup(b.id, { alsoPublish });
      const refreshed = await refreshPack('draft');
      if (r.alsoPublished) {
        noteUnpublishedChanges(false);
      } else if (r.hasUnpublishedChanges) {
        noteUnpublishedChanges(true);
      }
      emitAdminBadges({ refresh: true });
      const names = r.restored.join('、');
      const text = r.alsoPublished
        ? `已恢复 ${names}，并同步重新发布到正式看板；恢复前备份 ${r.preRestoreBackupId}${refreshNote(refreshed)}`
        : `已恢复工作表 ${names}（正式看板需点击「发布到看板」后更新）；恢复前备份 ${r.preRestoreBackupId}${refreshNote(refreshed)}`;
      if (refreshed.ok) message.success(text);
      else message.warning(text);
      setRestoreTarget(null);
      await load();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      restoringRef.current = false;
      setRestoring(false);
    }
  };

  return (
    <AdminProvider>
      <div className="lpl-admin-page">
        <AdminPageHeader
          title="备份恢复"
          meta="每次保存 / 导入 / 清洁处理 / 恢复前都会自动备份"
          extra={<Button size="small" onClick={() => void load()}>刷新</Button>}
        />
        <DataStatusCard />
        <AdminFilterBar>
          <Select
            allowClear
            size="small"
            popupMatchSelectWidth={false}
            placeholder="涉及表"
            aria-label="按涉及表筛选"
            style={{ width: 118 }}
            value={tableFilter}
            onChange={setTableFilter}
            options={tableOptions}
          />
          <Select
            allowClear
            size="small"
            popupMatchSelectWidth={false}
            placeholder="操作者"
            aria-label="按操作者筛选"
            style={{ width: 96 }}
            value={opFilter}
            onChange={setOpFilter}
            options={operatorOptions}
          />
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜操作 / 时间 / 操作者"
            aria-label="搜索备份"
            style={{ width: 196 }}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <span className="tnum" style={{ marginLeft: 'auto', fontSize: adminFont.note, color: color.mute }}>
            共 {formatInt(filtered.length)} 条备份
          </span>
        </AdminFilterBar>
        <div className="lpl-admin-content-pad">
          {error && (
            <Alert
              type="error"
              showIcon
              message={error}
              action={<Button size="small" onClick={() => void load()}>重试</Button>}
              style={{ marginBottom: space.md }}
            />
          )}
          <Table<BackupInfo>
            className="lpl-admin-table"
            size="small"
            rowKey="id"
            loading={loading}
            dataSource={filtered}
            pagination={filtered.length > 30 ? { pageSize: 30, showSizeChanger: false } : false}
            locale={{ emptyText: error ? '读取失败，请点击重试' : canEdit ? '还没有备份' : '静态只读版没有备份' }}
            columns={[
              {
                title: '时间',
                dataIndex: 'time',
                width: 168,
                render: (v: string, b) => (
                  <Tooltip title={`备份编号 ${b.id}`}>
                    <span className="tnum" data-testid="backup-time">{(v ?? '').replace('T', ' ')}</span>
                  </Tooltip>
                ),
              },
              // 列值是触发那次备份的操作；备份本身是那次操作之前的状态（审计 C-67）
              { title: '触发操作', dataIndex: 'reason' },
              { title: '操作者', dataIndex: 'operator', width: 96 },
              { title: '涉及表', dataIndex: 'tables', width: 220, render: (v: Record<string, number> | undefined) => Object.keys(v ?? {}).join('、') },
              {
                title: '行数',
                dataIndex: 'tables',
                key: 'rows',
                width: 100,
                align: 'right',
                render: (v: Record<string, number> | undefined) => <span className="tnum" style={numStyle}>{formatInt(Object.values(v ?? {}).reduce((a, b) => a + b, 0))}</span>,
              },
              ...(canEdit ? [{ title: '操作', key: 'op', width: 96, render: (_: unknown, b: BackupInfo) => <Button size="small" onClick={() => restore(b)}>恢复到此</Button> }] : []),
            ]}
          />
          <Modal
            open={restoreTarget != null}
            title="恢复到这个备份？"
            okText="恢复到此"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            confirmLoading={restoring}
            onCancel={() => {
              if (!restoring) setRestoreTarget(null);
            }}
            onOk={() => void confirmRestore()}
            destroyOnHidden
          >
            {restoreTarget && (
              <div style={{ fontSize: adminFont.body }}>
                <p style={{ margin: 0 }}>
                  这是「{restoreTarget.reason}」操作之前的内容（<span className="tnum">{(restoreTarget.time ?? '').replace('T', ' ')}</span>），将整表替换当前的 {Object.keys(restoreTarget.tables ?? {}).join('、')}。
                </p>
                <div className="tnum" data-testid="backup-restore-rowcounts" style={{ margin: `${space.xs}px 0 0` }}>
                  {Object.keys(restoreTarget.tables ?? {}).map((t) => (
                    <div key={t}>
                      {t}：{currentCounts ? `${formatInt(currentCounts[t] ?? 0)} 行 → ` : ''}恢复后 {formatInt((restoreTarget.tables ?? {})[t] ?? 0)} 行
                    </div>
                  ))}
                </div>
                <p style={{ margin: `${space.xs}px 0 0`, color: color.error }}>
                  这之后在表上的所有改动都会丢失（包括别人做的）。恢复前会自动备份当前表，恢复本身也可以再恢复回来。
                </p>
                <div style={{ marginTop: space.sm }}>
                  <Checkbox
                    data-testid="backup-restore-also-publish"
                    checked={alsoPublish}
                    disabled={restoring}
                    onChange={(e) => setAlsoPublish(e.target.checked)}
                  >
                    恢复后同步重新发布到正式看板（推荐，避免正式看板仍停留在旧发布快照）
                  </Checkbox>
                </div>
              </div>
            )}
          </Modal>
        </div>
      </div>
    </AdminProvider>
  );
}
