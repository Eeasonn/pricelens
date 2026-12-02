// ============================================================
// 管理台单页快捷导入 / 导出控件（Direction B 矩阵全景台）：
// 每个数据维护页工具栏直接挂「导出（下拉）+ 导入（弹窗）」，不必再跳转去价格明细找「其他表导入导出」。
// 导出走 /api/tables/<表>/export（xlsx 模板 / csv / 仅导出当前筛选）；
// 导入弹窗复用 ImportExportPage 的 ImportPanel（试运行校验 → 建议值替换 → 入库 → 撤销）。
// 静态模式隐藏导入，导出置灰提示。
// ============================================================
import { useState } from 'react';
import { Button, Dropdown, Modal, Space, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import { DownloadOutlined, DownOutlined, UploadOutlined } from '@ant-design/icons';
import { exportUrl, trackAnalyticsEvent, type AdminTable, type QueryParams } from '../../data/adminApi';
import { isServiceMode } from '../../data/serviceMode';
import { space } from '../../theme/tokens';
import { ImportPanel } from './ImportExportPage';

export interface TableQuickIOProps {
  table: AdminTable;
  extraTables?: AdminTable[];
  canEdit: boolean;
  filteredQuery?: QueryParams;
  onImported?: () => void | Promise<void>;
}

function triggerDownload(url: string, detail: string): void {
  trackAnalyticsEvent({ type: 'export', page: 'config', detail });
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export default function TableQuickIO({ table, extraTables, canEdit, filteredQuery, onImported }: TableQuickIOProps) {
  const [importOpen, setImportOpen] = useState(false);
  const service = isServiceMode();

  const tables: AdminTable[] = [table, ...(extraTables ?? []).filter((t) => t !== table)];

  const menuItems: MenuProps['items'] = [
    {
      key: 'xlsx',
      label: '导出 xlsx 模板',
      onClick: () => triggerDownload(exportUrl(table, 'xlsx'), `${table}:xlsx`),
    },
    {
      key: 'csv',
      label: '导出 csv',
      onClick: () => triggerDownload(exportUrl(table, 'csv'), `${table}:csv`),
    },
    ...(filteredQuery
      ? [
          { type: 'divider' as const },
          {
            key: 'filtered-xlsx',
            label: '仅导出当前筛选（xlsx）',
            onClick: () => triggerDownload(exportUrl(table, 'xlsx', filteredQuery), `${table}:filtered-xlsx`),
          },
          {
            key: 'filtered-csv',
            label: '仅导出当前筛选（csv）',
            onClick: () => triggerDownload(exportUrl(table, 'csv', filteredQuery), `${table}:filtered-csv`),
          },
        ]
      : []),
  ];

  return (
    <>
      <Space size={space.xs} data-testid={`quick-io-${table}`}>
        {service ? (
          <Dropdown menu={{ items: menuItems }} trigger={['click']} placement="bottomRight">
            <Button size="small" icon={<DownloadOutlined />} aria-label={`导出 ${table}`}>
              导出 <DownOutlined style={{ fontSize: 10, marginLeft: 2 }} />
            </Button>
          </Dropdown>
        ) : (
          <Tooltip title="静态只读版不支持导出；请使用服务器版">
            <span>
              <Button size="small" icon={<DownloadOutlined />} disabled aria-label={`导出 ${table}`}>
                导出
              </Button>
            </span>
          </Tooltip>
        )}
        {canEdit && service && (
          <Button size="small" icon={<UploadOutlined />} onClick={() => setImportOpen(true)} aria-label={`导入 ${table}`}>
            导入
          </Button>
        )}
      </Space>

      {canEdit && service && (
        <Modal
          title={`${table} · 导入`}
          open={importOpen}
          onCancel={() => setImportOpen(false)}
          footer={null}
          width={920}
          destroyOnHidden
        >
          <div style={{ maxHeight: '72vh', overflowY: 'auto' }}>
            <ImportPanel
              tables={tables}
              defaultTable={table}
              canEdit={canEdit}
              onDone={async () => {
                await onImported?.();
              }}
              bare
            />
          </div>
        </Modal>
      )}
    </>
  );
}
