// ============================================================
// 数据管理台 · 备份恢复：列出备份（时间、原因、操作者、涉及表、行数），「恢复到此」二次确认。
// 恢复前服务器会再备份一次当前表（恢复本身也可撤销）；恢复后重取数据包，图表立即反映。
// 风格同 2026-12-02 管理台整改：备份编号不作为列内容（放时间悬停），AdminProvider、小字号。
// ============================================================
import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Table, Tooltip } from 'antd';
import { listBackups, refreshPack, restoreBackup, type BackupInfo } from '../../data/adminApi';
import { color, space } from '../../theme/tokens';
import { AdminCard, AdminProvider, adminFont, formatInt, numStyle } from './adminUi';

export default function BackupsPage({ canEdit }: { canEdit: boolean }) {
  const { message, modal } = App.useApp();
  const [rows, setRows] = useState<BackupInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows(await listBackups());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const restore = (b: BackupInfo): void => {
    modal.confirm({
      title: '恢复到这个备份？',
      content: (
        <div style={{ fontSize: adminFont.body }}>
          <p style={{ margin: 0 }}>
            将把 <b>{Object.keys(b.tables).join('、')}</b> 恢复到 <span className="tnum">{b.time.replace('T', ' ')}</span>（{b.reason}）时的内容。
          </p>
          <p style={{ margin: `${space.xs}px 0 0`, color: color.mute }}>备份编号 {b.id}。恢复前会自动备份当前表，恢复本身也可以再恢复回来。</p>
        </div>
      ),
      okText: '恢复到此',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const r = await restoreBackup(b.id);
          await refreshPack();
          message.success(`已恢复 ${r.restored.join('、')}；恢复前备份 ${r.preRestoreBackupId}`);
          await load();
        } catch (e) {
          message.error(e instanceof Error ? e.message : String(e));
        }
      },
    });
  };

  return (
    <AdminProvider>
      <AdminCard title="备份恢复" extra={<span style={{ fontSize: adminFont.note, color: color.mute }}>每次保存 / 导入 / 清洁处理 / 恢复前都会自动备份</span>}>
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: space.md }} />}
        <Table<BackupInfo>
          className="lpl-admin-table"
          size="small"
          rowKey="id"
          loading={rows == null}
          dataSource={rows ?? []}
          pagination={(rows?.length ?? 0) > 30 ? { pageSize: 30, showSizeChanger: false } : false}
          locale={{ emptyText: canEdit ? '还没有备份' : '静态只读版没有备份' }}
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
            { title: '原因', dataIndex: 'reason' },
            { title: '操作者', dataIndex: 'operator', width: 96 },
            { title: '涉及表', dataIndex: 'tables', width: 220, render: (v: Record<string, number>) => Object.keys(v).join('、') },
            {
              title: '行数',
              dataIndex: 'tables',
              key: 'rows',
              width: 100,
              align: 'right',
              render: (v: Record<string, number>) => <span className="tnum" style={numStyle}>{formatInt(Object.values(v).reduce((a, b) => a + b, 0))}</span>,
            },
            ...(canEdit ? [{ title: '操作', key: 'op', width: 96, render: (_: unknown, b: BackupInfo) => <Button size="small" onClick={() => restore(b)}>恢复到此</Button> }] : []),
          ]}
        />
      </AdminCard>
    </AdminProvider>
  );
}
