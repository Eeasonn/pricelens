// ============================================================
// 管理台单页快捷导入 / 导出控件（Direction B 矩阵全景台）：
// 每个数据维护页工具栏直接挂「导出（下拉）+ 导入（弹窗）」，不必再跳转去价格明细找「其他表导入导出」。
// 导出走 /api/tables/<表>/export（xlsx 模板 / csv / 仅导出当前筛选）；
// 导入弹窗复用 ImportExportPage 的 ImportPanel（试运行校验 → 建议值替换 → 入库 → 撤销）。
// 静态模式隐藏导入，导出置灰提示。
// ============================================================
import { useRef, useState } from 'react';
import { Alert, App, Button, Dropdown, Modal, Space, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import { DownloadOutlined, DownOutlined, UploadOutlined } from '@ant-design/icons';
import {
  apiErrorText,
  downloadExport,
  exportUrl,
  queryTable,
  type AdminTable,
  type QueryParams,
} from '../../data/adminApi';
import { downloadXlsx } from '../../dataModel/xlsx';
import { isServiceMode } from '../../data/serviceMode';
import { savedOnlyExportText } from '../../components/dirtyCopy';
import { confirmAction } from '../../components/confirmAction';
import { space } from '../../theme/tokens';
import { ImportPanel } from './ImportExportPage';

const FALLBACK_TABLE_COLUMNS: Record<AdminTable, string[]> = {
  看板价格表: [
    '行ID', '周', '采集日期', '国家编码', '国家名', '区域', '币种', '汇率(本币/美元)',
    '产业', '品牌', '型号', '系列', '配置1', '配置2', '配置3', '配置4', '配置5', 'SKU',
    '平台', '店铺', '平台成交价', '平台划线价', '折扣率', '平台成交价(美元)', '平台划线价(美元)',
    '是否套装', '分期', '促销权益', '链接', '截图',
  ],
  价格主表: [
    '行ID', '周', '版本', '版本说明', '采信', '采集日期', '国家编码', '国家名', '区域', '币种', '汇率(本币/美元)',
    '产业', '品牌', '型号', '系列', '配置1', '配置2', '配置3', '配置4', '配置5', '颜色', 'SKU',
    '平台', '店铺', '平台成交价', '平台划线价', '折扣率', '平台成交价(美元)', '平台划线价(美元)',
    '是否套装', '分期', '促销权益', '链接', '截图',
  ],
  销量表: ['行ID', '周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '销量', '来源'],
  对标表: ['行ID', '国家', '主品牌', '主型号', '主配置1', '主配置2', '主配置3', '主配置4', '主配置5', '对标次序', '竞品品牌', '竞品型号', '竞品配置1', '竞品配置2', '竞品配置3', '竞品配置4', '竞品配置5'],
  大促表: ['行ID', '国家', '促销名', '开始', '结束', '关联平台'],
  档位阶梯: ['行ID', '产业', '档位', '分界点(美元)'],
  时间匹配: ['行ID', '周', '起始日(周一)', '结束日(周日)', '月', '季'],
  产品树: ['行ID', '产业', '品牌', '型号', '系列', '传播名', '配置1', '配置2', '配置3', '配置4', '配置5', '上一代产品', '产品名称'],
  链接运营表: ['行ID', '国家', '产业', '平台', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '店铺', '链接', '销售状态', '链接来源', '备注'],
  国家默认平台: ['行ID', '国家编码', '国家名', '默认平台'],
  国家产业默认呈现: ['行ID', '国家编码', '产业', '组序', '主品牌', '主型号', '主配置1', '主配置2', '主配置3', '主配置4', '主配置5', '备注'],
  对比品牌配置: ['行ID', '国家编码', '产业', '排序', '品牌', '备注'],
  补采任务: ['行ID', '创建时间', '国家编码', '国家名', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '平台', '周', '原因', '状态', '关联行ID', '备注', '选款', '链接序号'],
};

export interface TableQuickIOProps {
  table: AdminTable;
  extraTables?: AdminTable[];
  canEdit: boolean;
  filteredQuery?: QueryParams;
  /** 当前页面待保存草稿数（>0 时在导入弹窗内提前提示） */
  unsavedCount?: number;
  onImported?: () => void | Promise<void>;
  /** 页面上有服务端导出不认识的前端筛选时，由页面自己按屏幕上的结果生成「仅导出当前筛选」的文件
   *  （2026-12-04 审计 C-45：此前对标页的 系列 / 配对状态 / 搜索 不在导出里）。不传 = 走服务端 filteredQuery */
  onExportFiltered?: (format: 'xlsx' | 'csv') => void;
}

export default function TableQuickIO({ table, extraTables, canEdit, filteredQuery, unsavedCount = 0, onImported, onExportFiltered }: TableQuickIOProps) {
  const { message, modal } = App.useApp();
  const [importOpen, setImportOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const importTriggerRef = useRef<HTMLElement | null>(null);
  const service = isServiceMode();

  const tables: AdminTable[] = [table, ...(extraTables ?? []).filter((t) => t !== table)];

  const triggerDownload = (url: string, fallbackName: string): void => {
    void downloadExport(url, fallbackName).catch((e) => {
      message.error(apiErrorText(e));
    });
  };

  const confirmExportIfUnsaved = (): boolean => {
    if ((unsavedCount ?? 0) <= 0) return true;
    return window.confirm(savedOnlyExportText(unsavedCount));
  };

  const downloadBlankTemplate = async (): Promise<void> => {
    let cols = FALLBACK_TABLE_COLUMNS[table] ?? [];
    try {
      const r = await queryTable(table, { limit: 1 });
      if (r?.columns?.length) cols = r.columns;
    } catch {
      /* 使用内置标准列头兜底 */
    }
    if (table === '链接运营表') cols = cols.filter((col) => col !== '选款' && col !== '链接序号');
    if (!cols.length) {
      message.warning('未获取到表结构列头');
      return;
    }
    downloadXlsx([{ name: table, rows: [cols], headerRows: 1 }], `${table}-空白模板.xlsx`);
  };

  const hasFilteredExport = Boolean(filteredQuery || onExportFiltered);

  const menuItems: MenuProps['items'] = [
    {
      key: 'xlsx',
      label: '导出全表数据（xlsx）',
      onClick: () => {
        if (!confirmExportIfUnsaved()) return;
        triggerDownload(exportUrl(table, 'xlsx'), `${table}.xlsx`);
      },
    },
    {
      key: 'csv',
      label: '导出全表数据（csv）',
      onClick: () => {
        if (!confirmExportIfUnsaved()) return;
        triggerDownload(exportUrl(table, 'csv'), `${table}.csv`);
      },
    },
    {
      key: 'blank-xlsx',
      label: '下载空白模板（xlsx）',
      onClick: () => {
        void downloadBlankTemplate();
      },
    },
    ...(hasFilteredExport
      ? [
          { type: 'divider' as const },
          {
            key: 'filtered-xlsx',
            label: '仅导出当前筛选（xlsx）',
            onClick: () => {
              if (!confirmExportIfUnsaved()) return;
              if (onExportFiltered) onExportFiltered('xlsx');
              else if (filteredQuery) triggerDownload(exportUrl(table, 'xlsx', filteredQuery), `${table}-筛选.xlsx`);
            },
          },
          {
            key: 'filtered-csv',
            label: '仅导出当前筛选（csv）',
            onClick: () => {
              if (!confirmExportIfUnsaved()) return;
              if (onExportFiltered) onExportFiltered('csv');
              else if (filteredQuery) triggerDownload(exportUrl(table, 'csv', filteredQuery), `${table}-筛选.csv`);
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
          <Button
            size="small"
            icon={<UploadOutlined />}
            onClick={(event) => {
              importTriggerRef.current = event.currentTarget;
              setImportOpen(true);
            }}
            aria-label={`导入 ${table}`}
          >
            导入
          </Button>
        )}
      </Space>

      {canEdit && service && importOpen && (
        <Modal
          title={`${table} · 导入`}
          open={importOpen}
          onCancel={() => {
            if (!importBusy) {
              setImportBusy(false);
              setImportOpen(false);
            }
          }}
          closable={!importBusy}
          maskClosable={!importBusy}
          keyboard={!importBusy}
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
                message={`当前页面有 ${unsavedCount} 处待保存修改，导入完成刷新列表前将再次确认是否丢弃草稿`}
                style={{ marginBottom: space.md }}
              />
            )}
            <ImportPanel
              tables={tables}
              defaultTable={table}
              canEdit={canEdit}
              onBusyChange={setImportBusy}
              onDone={async (info) => {
                const targetTable = info?.targetTable ?? table;
                const isUndo = info?.action === 'undo';
                if (unsavedCount > 0) {
                  const confirmed = await confirmAction(modal, {
                    title: `${isUndo ? '撤销导入后' : '导入后'}刷新${targetTable}？`,
                    object: targetTable,
                    count: unsavedCount,
                    unit: '处待保存修改',
                    impact: isUndo
                      ? '本次撤销导入已恢复数据，刷新列表将放弃当前页面的待保存修改。'
                      : '刷新列表将放弃当前页面的待保存修改；已完成的导入不会撤销。',
                    okText: '确认刷新',
                    restoreFocus: importTriggerRef.current,
                  });
                  if (!confirmed) return;
                }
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
