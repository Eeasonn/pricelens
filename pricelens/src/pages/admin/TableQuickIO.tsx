// ============================================================
// 管理台单页快捷导入 / 导出控件（Direction B 矩阵全景台）：
// 每个数据维护页工具栏直接挂「导出（下拉）+ 导入（弹窗）」，不必再跳转去价格明细找「其他表导入导出」。
// 导出走 /api/tables/<表>/export（xlsx 模板 / csv / 仅导出当前筛选）；
// 导入弹窗复用 ImportExportPage 的 ImportPanel（试运行校验 → 建议值替换 → 入库 → 撤销）。
// 静态模式隐藏导入，导出置灰提示。
// ============================================================
import { useState } from 'react';
import { Alert, App, Button, Dropdown, Modal, Space, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import { DownloadOutlined, DownOutlined, UploadOutlined } from '@ant-design/icons';
import { apiErrorText, downloadExport, exportUrl, type AdminTable, type QueryParams } from '../../data/adminApi';
import { isServiceMode } from '../../data/serviceMode';
import { space } from '../../theme/tokens';
import { ImportPanel } from './ImportExportPage';

export interface TableQuickIOProps {
  table: AdminTable;
  extraTables?: AdminTable[];
  canEdit: boolean;
  filteredQuery?: QueryParams;
  /** 当前页面未保存草稿数（>0 时在导入弹窗内提前提示） */
  unsavedCount?: number;
  onImported?: () => void | Promise<void>;
  /** 页面上有服务端导出不认识的前端筛选时，由页面自己按屏幕上的结果生成「仅导出当前筛选」的文件
   *  （2026-12-04 审计 C-45：此前对标页的 系列 / 配对状态 / 搜索 不在导出里）。不传 = 走服务端 filteredQuery */
  onExportFiltered?: (format: 'xlsx' | 'csv') => void;
}

export default function TableQuickIO({ table, extraTables, canEdit, filteredQuery, unsavedCount = 0, onImported, onExportFiltered }: TableQuickIOProps) {
  const { message } = App.useApp();
  const [importOpen, setImportOpen] = useState(false);
  const service = isServiceMode();

  const tables: AdminTable[] = [table, ...(extraTables ?? []).filter((t) => t !== table)];

  const triggerDownload = (url: string, fallbackName: string): void => {
    void downloadExport(url, fallbackName).catch((e) => {
      message.error(apiErrorText(e));
    });
  };

  const confirmExportIfUnsaved = (): boolean => {
    if ((unsavedCount ?? 0) <= 0) return true;
    return window.confirm(`当前有 ${unsavedCount} 处未保存的修改，导出的文件仅包含已保存的服务端数据。确定继续导出已保存版本？`);
  };

  const menuItems: MenuProps['items'] = [
    {
      key: 'xlsx',
      label: '导出 xlsx 模板',
      onClick: () => {
        if (!confirmExportIfUnsaved()) return;
        triggerDownload(exportUrl(table, 'xlsx'), `${table}.xlsx`);
      },
    },
    {
      key: 'csv',
      label: '导出 csv',
      onClick: () => {
        if (!confirmExportIfUnsaved()) return;
        triggerDownload(exportUrl(table, 'csv'), `${table}.csv`);
      },
    },
    ...(filteredQuery
      ? [
          { type: 'divider' as const },
          {
            key: 'filtered-xlsx',
            label: '仅导出当前筛选（xlsx）',
            onClick: () => {
              if (!confirmExportIfUnsaved()) return;
              if (onExportFiltered) onExportFiltered('xlsx');
              else triggerDownload(exportUrl(table, 'xlsx', filteredQuery), `${table}-筛选.xlsx`);
            },
          },
          {
            key: 'filtered-csv',
            label: '仅导出当前筛选（csv）',
            onClick: () => {
              if (!confirmExportIfUnsaved()) return;
              if (onExportFiltered) onExportFiltered('csv');
              else triggerDownload(exportUrl(table, 'csv', filteredQuery), `${table}-筛选.csv`);
            },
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

      {canEdit && service && importOpen && (
        <Modal
          title={`${table} · 导入`}
          open={importOpen}
          onCancel={() => setImportOpen(false)}
          footer={null}
          width={920}
          style={{ top: 24, maxWidth: 'calc(100vw - 32px)' }}
          destroyOnHidden
        >
          <div style={{ maxHeight: '72vh', overflowY: 'auto', overflowX: 'hidden' }}>
            {unsavedCount > 0 && (
              <Alert
                type="warning"
                showIcon
                message={`当前页面有 ${unsavedCount} 处未保存修改，导入完成刷新列表前将再次确认是否丢弃草稿`}
                style={{ marginBottom: space.md }}
              />
            )}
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
