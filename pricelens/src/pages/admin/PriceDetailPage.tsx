// ============================================================
// 数据管理台 · 价格明细（合并页，2026-12-02）：价格主表浏览 / 编辑 / 导入导出 / 智能异常处理合一。
//  · 顶部筛选行：国家（中文名）/ 产业 / 品牌 / 型号（随品牌联动）/ 周区间 / 平台 / 搜索
//    +「只看异常」开关与异常类型筛选（极值 / 环比异常 / 缺周 / 划线价比例 / 单周——复用
//    服务器 clean_issues 的类型，不另造一套）。
//  · 工具行：导入（试运行 → 逐行校验 → 全部入库 / 只导入通过的行；整表替换红色警示 +
//    勾选确认；完成提示带「撤销这次导入」）、导出（当前筛选 / 全表，xlsx / csv）、新增一行、
//    保存 n 处；补采任务面板（待补采 N 条，可导出清单、可取消）；其他表导入导出（弹层）。
//  · 表格：行内编辑（双击 → 待保存 → 保存逐行回显），每页 100；国家列显示中文名（编码放悬停）；
//    数字一律界面字体 + tabular-nums，不用等宽字体；行ID 不作列（悬停可查）；行高 28。
//  · 异常行：⚠ 小标记（悬停看类型与说明）；行尾「处理」菜单：改版本（当周各版本 + 采信）/
//    删除该周数据 / 重新采集并补录（生成补采任务）/ 忽略此异常（写处理记录）。
//  · 深链：?p=config&s=price&cc=&industry=&brand=&model=&week=&row= 预设筛选并高亮目标行
//    （前台图「去处理」链接落点）。
// 采信机制（待办 61）：价格主表「采信」= 是 的行，前台取价只在采信行里取最低（规则在
// dataModel/aggregate.minPriceOfRows）；本页提供「采信此版本」入口。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert, App, Button, Dropdown, Form, Input, InputNumber, Modal, Popconfirm, Select, Space,
  Segmented, Spin, Switch, Table, Tooltip } from 'antd';
import { DeleteOutlined, DownloadOutlined, DownOutlined, PlusOutlined, SearchOutlined, SettingOutlined } from '@ant-design/icons';
import type { SorterResult } from 'antd/es/table/interface';
import { dimChannel, dimRegion, dimTime } from '../../data';
import {
  DEFAULT_CLEAN_CONFIG, exportUrl, fetchAllRows, fetchCleanCheck, ignoreIssuesBatch, queryTable, refreshPack, resolveIssue,
  updateCleanConfig, writeRows,
  type CleanConfig, type CleanIssue, type CleanKind, type QueryParams, type TableRow } from '../../data/adminApi';
import { isServiceMode } from '../../data/serviceMode';
import { color, font, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import BorderBeamBox from '../../components/leibox/BorderBeamBox';
import { brandLabelOf } from '../../components/BrandMark';
import { AdminCard, AdminProvider, DirtyBar, StatusTag, adminFont, countryNameOf, dirtyRowClass, errorRowClass, numStyle, weekLabel } from './adminUi';
import { productOptionsFor } from './productOptions';
import OtherTablesIO, { ImportPanel } from './ImportExportPage';
import { rowKeyOf, useDraftRows } from './useDraftRows';
import {
  allPlatformsAtWeek, gapCalendarOf, momSeriesOf, otherPlatformsAtWeek, percentileRank, priceStatsOf, pricedWeeksOf,
  rrpSeriesOf, versionsAtWeek, weeklySeriesOf,
} from './priceReference';
import './adminPrice.css';

const PAGE = 100;
const INDUSTRIES = ['手机', '平板', '穿戴', '音频', 'IoT', 'PC'];
/** 本地时间戳 YYYY-MM-DD HH:MM:SS（此前用 toISOString 写的是 UTC，补采任务的创建时间比本机慢 8 小时——第六轮复核） */
const localStamp = (): string => {
  const d = new Date();
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const NUM_COLS = new Set(['平台成交价', '平台划线价', '平台成交价(美元)', '平台划线价(美元)', '汇率(本币/美元)']);
const EDITABLE = ['周', '版本', '版本说明', '采集日期', '国家编码', '产业', '品牌', '型号', '配置1', '配置2', '网络制式', '材质', '平台', '平台成交价', '平台划线价', '汇率(本币/美元)', '是否套装', '促销权益', '链接'];
/** 异常类型（复用服务器 clean_issues 的 kind，不另造一套） */
const CLEAN_TYPES: { key: CleanKind; label: string }[] = [
  { key: 'outlier', label: '极值' },
  { key: 'mom', label: '环比异常' },
  { key: 'cross_platform', label: '跨平台偏离' },
  { key: 'version_diff', label: '版本价差' },
  { key: 'gap', label: '缺周' },
  { key: 'rrp_ratio', label: '划线价比例' },
  { key: 'single_week', label: '单周' },
];
/** 补采任务从价格行带出的列 */
const RECRAWL_COPY_COLS = ['国家编码', '国家名', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '网络制式', '材质', '平台', '周'] as const;

/** 参考数据的产品键筛选（同 国家 × 产业 × 品牌 × 型号 × 配置 × 次要配置，跨周跨平台） */
export const productFiltersOf = (r: TableRow): Record<string, string> => {
  const f: Record<string, string> = { 国家编码: r['国家编码'], 产业: r['产业'], 品牌: r['品牌'], 型号: r['型号'] };
  for (const c of ['配置1', '配置2', '配置3', '配置4', '网络制式', '材质'] as const) f[c] = r[c] ?? '';
  return f;
};

export interface PriceFilters {
  国家编码?: string;
  产业?: string;
  品牌?: string;
  型号?: string;
  平台?: string;
  weekFrom?: string;
  weekTo?: string;
  q?: string;
}

/** 筛选条件 → 查询参数（导出「只导出当前筛选结果」透传同一份） */
export function priceQueryOf(f: PriceFilters): QueryParams {
  const filters: Record<string, string> = {};
  for (const k of ['国家编码', '产业', '品牌', '型号', '平台'] as const) if (f[k]) filters[k] = f[k]!;
  return { filters, q: f.q || undefined, weekFrom: f.weekFrom || undefined, weekTo: f.weekTo || undefined };
}

const weekOptions = (): { value: string; label: string }[] =>
  dimTime.map((t) => {
    const w = `${t.week_id.slice(0, 4)}W${t.week_id.slice(4)}`;
    return { value: w, label: w };
  });

/** 深链参数（前台「去处理」链接落点；参数名固定）→ 预设筛选 + 目标行 */
export function readDeepLink(search: string = window.location.search): { filters: PriceFilters; row: string | null } {
  try {
    const q = new URLSearchParams(search);
    const get = (k: string): string | undefined => {
      const v = (q.get(k) ?? '').trim();
      return v || undefined;
    };
    // week = 单周（周粒度价格点）；weekFrom / weekTo = 周区间（纠错模式在月 / 季粒度点的是一桶，按时间表换成覆盖的周）
    const week = get('week');
    const filters: PriceFilters = {
      国家编码: get('cc'),
      产业: get('industry'),
      品牌: get('brand'),
      型号: get('model'),
      weekFrom: get('weekFrom') ?? week,
      weekTo: get('weekTo') ?? week,
    };
    return { filters, row: get('row') ?? null };
  } catch {
    return { filters: {}, row: null };
  }
}

function EditableCell({ value, col, onCommit, display }: { value: string; col: string; onCommit: (v: string) => void; display?: string }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const isNum = NUM_COLS.has(col);
  const tnum = isNum || col === '周' || col === '采集日期';
  if (!editing) {
    return (
      <div
        onDoubleClick={() => setEditing(true)}
        onKeyDown={(e) => e.key === 'Enter' && setEditing(true)}
        tabIndex={0}
        role="button"
        aria-label={`${col}：${value || '空'}，回车或双击编辑`}
        className={tnum ? 'tnum' : undefined}
        style={{ ...(isNum ? numStyle : { fontVariantNumeric: 'tabular-nums' }), minHeight: 20, cursor: 'text', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        title={value}
      >
        {display || value || <span style={{ color: color.hairlineStrong }}>—</span>}
      </div>
    );
  }
  const commit = (next: string): void => {
    setEditing(false);
    if (next !== value) onCommit(next);
  };
  if (isNum) {
    return (
      <InputNumber
        autoFocus
        size="small"
        value={v === '' ? null : Number(v)}
        onChange={(n) => setV(n == null ? '' : String(n))}
        onBlur={() => commit(v)}
        onPressEnter={() => commit(v)}
        onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
        aria-label={col}
        style={{ width: '100%', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
      />
    );
  }
  return (
    <Input
      autoFocus
      size="small"
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => commit(v)}
      onPressEnter={() => commit(v)}
      onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
      aria-label={col}
    />
  );
}

/** 版本组（同 周 × 国家 × 平台 × 品牌 × 型号 × 配置 × 次要配置）的行筛选 */
const groupFiltersOf = (r: TableRow): Record<string, string> => {
  const f: Record<string, string> = { 周: r['周'], 国家编码: r['国家编码'], 品牌: r['品牌'], 型号: r['型号'], 平台: r['平台'] };
  for (const c of ['配置1', '配置2', '配置3', '配置4', '网络制式', '材质']) f[c] = r[c] ?? '';
  return f;
};

/** 改版本弹层：该 周 × 产品 × 平台 × 配置 下全部版本的行；可改本行版本号 / 版本说明 / 价格，
 *  可对任一行「采信此版本」（同组其它行的采信自动清掉）。 */
function VersionModal({ base, onClose, onDone }: { base: TableRow; onClose: () => void; onDone: () => void }) {
  const { message } = App.useApp();
  const [rows, setRows] = useState<TableRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [ver, setVer] = useState(base['版本'] || '1');
  const [note, setNote] = useState(base['版本说明'] ?? '');
  const [price, setPrice] = useState<string>(base['平台成交价'] ?? '');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await queryTable('价格主表', { filters: groupFiltersOf(base), sort: '版本', desc: false, limit: 200 });
        if (alive) setRows(r.rows);
      } catch {
        if (alive) setRows([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [base]);

  const finish = (text: string): void => {
    message.success(`${text}；价格走势已刷新`);
    onDone();
    onClose();
  };

  /** 采信此版本：本行 采信=是；同组其它已采信行自动清掉（同组只采信一个版本） */
  const trust = async (row: TableRow): Promise<void> => {
    if (!rows) return;
    const others = rows.filter((r) => rowKeyOf(r) !== rowKeyOf(row) && (r['采信'] || '').trim() === '是').map((r) => ({ ...r, 采信: '' }));
    setBusy(true);
    try {
      await writeRows('价格主表', [{ ...row, 采信: '是' }, ...others], [], `采信版本-${row['行ID']}`);
      await refreshPack();
      finish(`已采信版本 ${row['版本'] || '1'}（前台取价只在这条采信行里取最低）`);
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** 保存本行：版本号 / 版本说明 / 价格（美元价没动时由服务器按汇率重算） */
  const saveRow = async (): Promise<void> => {
    const changes: TableRow = {};
    if ((ver || '1') !== (base['版本'] || '1')) changes['版本'] = ver || '1';
    if (note !== (base['版本说明'] ?? '')) changes['版本说明'] = note;
    if (price.trim() && price !== (base['平台成交价'] ?? '')) changes['平台成交价'] = price;
    if (!Object.keys(changes).length) {
      message.info('没有改动');
      return;
    }
    setBusy(true);
    try {
      await writeRows('价格主表', [{ ...base, ...changes }], [], `改版本-${base['行ID']}`);
      await refreshPack();
      finish('已保存本行');
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="改版本（当周全部版本）" open onCancel={onClose} footer={null} width={720} destroyOnHidden>
      <p style={{ margin: `0 0 ${space.sm}px`, fontSize: 11, color: color.mute }}>
        {[countryNameOf(base['国家编码']), base['平台'], brandLabelOf(base['品牌']), base['型号'], [base['配置1'], base['配置2'], base['网络制式'], base['材质']].filter(Boolean).join(' · ')].filter(Boolean).join(' · ')} · 周 <span className="tnum">{base['周']}</span>
        ——采信的版本优先于「取最低」（没有采信行时仍取最低价）。
      </p>
      <Table<TableRow>
        className="lpl-admin-table lpl-admin-price-table"
        size="small"
        rowKey={rowKeyOf}
        loading={!rows}
        dataSource={rows ?? []}
        pagination={false}
        locale={{ emptyText: '读取同组版本…' }}
        columns={[
          { title: '版本', dataIndex: '版本', width: 64, render: (v: string) => <span className="tnum">{v || '1'}</span> },
          { title: '版本说明', dataIndex: '版本说明', ellipsis: true, render: (v: string) => <span title={v}>{v || '—'}</span> },
          { title: '平台成交价', dataIndex: '平台成交价', width: 96, align: 'right', render: (v: string) => <span className="tnum" style={numStyle}>{v}</span> },
          { title: '采集日期', dataIndex: '采集日期', width: 96, render: (v: string) => <span className="tnum">{v}</span> },
          { title: '采信', dataIndex: '采信', width: 64, render: (v: string) => ((v || '').trim() === '是' ? <StatusTag tone="new">采信</StatusTag> : <span style={{ color: color.hairlineStrong }}>—</span>) },
          {
            title: '操作',
            key: 'op',
            width: 104,
            render: (_: unknown, r: TableRow) => (
              <Button size="small" type={(r['采信'] || '').trim() === '是' ? 'default' : 'primary'} disabled={busy || (r['采信'] || '').trim() === '是'} onClick={() => void trust(r)} data-testid="trust-version">
                采信此版本
              </Button>
            ),
          },
        ]}
      />
      <div style={{ marginTop: space.md, paddingTop: space.sm, borderTop: `1px solid ${color.hairline}` }}>
        <p style={{ margin: `0 0 ${space.sm}px`, fontSize: 11, color: color.mute }}>改本行（<span className="tnum">{base['行ID']}</span>）：版本号 / 版本说明 / 价格；保存后立即生效并写备份。</p>
        <Space wrap size={space.sm} align="end">
          <label style={{ fontSize: 11, color: color.body }}>
            版本
            <InputNumber size="small" min={1} precision={0} value={Number(ver) || 1} onChange={(n) => setVer(n == null ? '1' : String(n))} style={{ width: 80, display: 'block', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }} aria-label="版本号" />
          </label>
          <label style={{ fontSize: 11, color: color.body }}>
            版本说明
            <Input size="small" value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：补采 / 不同来源" style={{ width: 220 }} aria-label="版本说明" />
          </label>
          <label style={{ fontSize: 11, color: color.body }}>
            平台成交价（{base['币种'] || '本币'}）
            <InputNumber size="small" min={0} value={price === '' ? null : Number(price)} onChange={(n) => setPrice(n == null ? '' : String(n))} style={{ width: 120, display: 'block', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }} aria-label="平台成交价" />
          </label>
          <Button size="small" type="primary" loading={busy} onClick={() => void saveRow()}>
            保存本行
          </Button>
        </Space>
      </div>
    </Modal>
  );
}

/** 重新采集并补录：生成一条「补采任务」（对应 周 × 产品 × 平台 出现新的价格行时自动置为已补录） */
function RecrawlModal({ row, defaultReason, onClose, onDone }: { row: TableRow; defaultReason: string; onClose: () => void; onDone: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [busy, setBusy] = useState(false);
  const create = async (): Promise<void> => {
    const v = await form.validateFields() as { reason: string };
    const task: TableRow = { 备注: '' };
    for (const c of RECRAWL_COPY_COLS) task[c] = row[c] ?? '';
    task['创建时间'] = localStamp();
    task['状态'] = '待补采';
    task['原因'] = v.reason.trim();
    task['关联行ID'] = row['行ID'] ?? '';
    setBusy(true);
    try {
      await writeRows('补采任务', [task], [], `补采任务-${row['行ID']}`);
      message.success('已生成补采任务；可在「补采任务」面板导出清单');
      onDone();
      onClose();
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="重新采集并补录"
      open
      onCancel={onClose}
      okText="生成补采任务"
      cancelText="取消"
      confirmLoading={busy}
      onOk={() => void create()}
    >
      <p style={{ margin: `0 0 ${space.md}px`, fontSize: 12, color: color.body }}>
        {[brandLabelOf(row['品牌']), row['型号'], [row['配置1'], row['配置2'], row['网络制式'], row['材质']].filter(Boolean).join(' · ')].filter(Boolean).join(' ')} · {row['平台']} · 周 <span className="tnum">{row['周']}</span>
      </p>
      <Form form={form} layout="vertical" requiredMark={false} initialValues={{ reason: defaultReason }}>
        <Form.Item label="原因（采集同学能看到）" name="reason" rules={[{ required: true, whitespace: true, message: '请写明补采原因' }]}>
          <Input.TextArea rows={3} placeholder="例如：该周价格缺失 / 异常行已删除，请重新采集" aria-label="补采原因" />
        </Form.Item>
        <p style={{ margin: 0, fontSize: 11, color: color.mute }}>同一 周 × 产品 × 平台 出现新的价格行时，任务自动置为「已补录」。</p>
      </Form>
    </Modal>
  );
}

/** 补采任务面板：待补采 N 条，可导出清单 xlsx 给采集同学，可取消任务 */
function TaskPanel({ open, onClose, canEdit, onChanged }: { open: boolean; onClose: () => void; canEdit: boolean; onChanged: () => void }) {
  const { message, modal } = App.useApp();
  const [rows, setRows] = useState<TableRow[] | null>(null);
  const load = useCallback(async (): Promise<void> => {
    try {
      setRows((await fetchAllRows('补采任务', { sort: '创建时间', desc: true })).rows);
    } catch {
      setRows([]);
    }
  }, []);
  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const cancel = (r: TableRow): void => {
    modal.confirm({
      title: '取消这条补采任务？',
      content: `${r['国家名'] || r['国家编码']} · ${brandLabelOf(r['品牌'])} ${r['型号']} · ${r['平台']} · 周 ${r['周']}`,
      okText: '取消任务',
      cancelText: '返回',
      onOk: async () => {
        try {
          await writeRows('补采任务', [{ ...r, 状态: '已取消' }], [], `取消补采-${r['行ID']}`);
          message.success('已取消这条补采任务');
          await load();
          onChanged();
        } catch (e) {
          message.error(e instanceof Error ? e.message : String(e));
        }
      },
    });
  };

  const toneOf = (s: string): 'warn' | 'ok' | 'neutral' => (s === '待补采' ? 'warn' : s === '已补录' ? 'ok' : 'neutral');
  return (
    <Modal title="补采任务" open={open} onCancel={onClose} footer={null} width={1080} destroyOnHidden>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: space.sm, marginBottom: space.md }}>
        <span style={{ fontSize: 11, color: color.mute }}>同一 周 × 产品 × 平台 出现新的价格行时自动置为「已补录」。</span>
        {isServiceMode() && (
          <Button size="small" icon={<DownloadOutlined />} href={exportUrl('补采任务', 'xlsx', { filters: { 状态: '待补采' } })} data-testid="export-recrawl">
            导出待补采清单（xlsx）
          </Button>
        )}
      </div>
      <Table<TableRow>
        className="lpl-admin-table lpl-admin-price-table"
        size="small"
        rowKey={rowKeyOf}
        loading={!rows}
        dataSource={rows ?? []}
        pagination={false}
        scroll={{ y: 420 }}
        locale={{ emptyText: '没有补采任务' }}
        columns={[
          { title: '创建时间', dataIndex: '创建时间', width: 132, render: (v: string) => <span className="tnum">{(v || '').replace('T', ' ')}</span> },
          { title: '国家', dataIndex: '国家名', width: 80, render: (v: string, r) => <span title={r['国家编码']}>{v || r['国家编码']}</span> },
          { title: '产业', dataIndex: '产业', width: 60 },
          { title: '品牌', dataIndex: '品牌', width: 90 },
          { title: '型号', dataIndex: '型号', width: 150, ellipsis: true },
          {
            title: '配置',
            key: 'cfg',
            width: 170,
            ellipsis: true,
            render: (_: unknown, r) => <span title={[r['配置1'], r['配置2'], r['网络制式'], r['材质']].filter(Boolean).join(' · ')}>{[r['配置1'], r['配置2'], r['网络制式'], r['材质']].filter(Boolean).join(' · ') || '—'}</span>,
          },
          { title: '平台', dataIndex: '平台', width: 100 },
          { title: '周', dataIndex: '周', width: 80, render: (v: string) => <span className="tnum">{v}</span> },
          { title: '原因', dataIndex: '原因', ellipsis: true },
          { title: '状态', dataIndex: '状态', width: 84, render: (v: string) => <StatusTag tone={toneOf(v)}>{v || '待补采'}</StatusTag> },
          { title: '关联行ID', dataIndex: '关联行ID', width: 92, render: (v: string) => <span className="tnum">{v || '—'}</span> },
          ...(canEdit
            ? [
                {
                  title: '操作',
                  key: 'op',
                  width: 88,
                  render: (_: unknown, r: TableRow) =>
                    (r['状态'] || '待补采') === '待补采' ? (
                      <Button size="small" onClick={() => cancel(r)}>取消任务</Button>
                    ) : null,
                },
              ]
            : []),
        ]}
      />
    </Modal>
  );
}

// ============================================================
// 异常行参考（第六轮⑤④）：按异常类型给决策参考——展开行时拉一次该产品键
// （国家 × 产业 × 品牌 × 型号 × 配置 × 次要配置）在价格主表的全部价格行，
// 客户端切各视图：环比（最近 8 周 + 环比%）、极值（窗口价格分布 + 本行位置 + 同周其它平台）、
// 缺周（缺口前后日历周）、划线价比例（近 8 周 RRP / 折后价 / 折扣率）、单周（全部有价周）。
// ============================================================
const fmtPct = (v: number | null): string => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`);
const fmtMoney = (v: number | null): string => (v == null ? '—' : Math.round(v).toLocaleString('en-US'));

function MiniTable({ head, children }: { head: string[]; children: ReactNode }): ReactNode {
  return (
    <table style={{ borderCollapse: 'collapse', fontSize: 12, fontVariantNumeric: 'tabular-nums', maxWidth: '100%' }}>
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={h} style={{ textAlign: i === 0 ? 'left' : 'right', fontWeight: 400, color: color.mute, padding: '2px 12px 2px 0', borderBottom: `1px solid ${color.hairline}`, whiteSpace: 'nowrap' }}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

const miniTd = (opts: { first?: boolean; highlight?: boolean } = {}): React.CSSProperties => ({
  textAlign: opts.first ? 'left' : 'right',
  padding: '2px 12px 2px 0',
  borderBottom: `1px solid ${color.hairline}`,
  background: opts.highlight ? color.warningSoft : undefined,
  whiteSpace: 'nowrap',
});

function SectionTitle({ children }: { children: ReactNode }): ReactNode {
  return <div style={{ fontSize: 11, fontWeight: 600, color: color.mute, margin: `${space.xs}px 0 2px` }}>{children}</div>;
}

/** 当周该产品其它平台价（环比 / 极值参考共用） */
function OtherPlatforms({ rows, week, platform }: { rows: TableRow[]; week: string; platform: string }): ReactNode {
  const others = otherPlatformsAtWeek(rows, week, platform);
  if (!others.length) return <span style={{ fontSize: 11, color: color.mute }}>当周没有其它平台价格</span>;
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 8, fontSize: 12 }}>
      <span style={{ fontSize: 11, color: color.mute }}>当周其它平台价：</span>
      {others.map((o) => (
        <span key={o.platform} className="tnum" data-testid="ref-other-platform">
          {o.platform} <b style={{ fontWeight: 500 }}>{fmtMoney(o.price)}</b>
        </span>
      ))}
    </span>
  );
}

function ReferencePanel({ row, issues }: { row: TableRow; issues: CleanIssue[] }): ReactNode {
  const [rows, setRows] = useState<TableRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetchAllRows('价格主表', { filters: productFiltersOf(row), sort: '周', desc: false });
        if (alive) setRows(r.rows);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [row]);

  const platform = row['平台'] ?? '';
  const week = row['周'] ?? '';
  const dimWeeks = useMemo(() => dimTime.map((t) => `${t.week_id.slice(0, 4)}W${t.week_id.slice(4)}`).sort(), []);
  const kinds = useMemo(() => [...new Set(issues.map((i) => i.kind))], [issues]);

  const head = (
    <span style={{ fontSize: 11, color: color.mute }}>
      参考 · {brandLabelOf(row['品牌'])} {row['型号']} · {platform} · 周 <span className="tnum">{weekLabel(week)}</span>（同产品键的全部价格行，跨周跨平台）
    </span>
  );
  if (error) return <div style={{ padding: space.sm }}><Alert type="error" showIcon message={`参考数据读取失败：${error}`} /></div>;
  if (!rows) return <div style={{ padding: space.sm }}><Spin size="small" /> <span style={{ fontSize: 11, color: color.mute }}>正在读取参考数据…</span></div>;

  const sections: ReactNode[] = [];

  if (kinds.includes('mom')) {
    const mom = momSeriesOf(rows, platform, week);
    sections.push(
      <div key="mom" data-testid="ref-mom">
        <SectionTitle>最近 8 周价格（本平台）与环比</SectionTitle>
        <MiniTable head={['周', '价格', '环比']}>
          {mom.map((x) => (
            <tr key={x.week}>
              <td style={miniTd({ first: true, highlight: x.week === week })}>{weekLabel(x.week)}{x.week === week ? ' ⚠' : ''}</td>
              <td style={miniTd({ highlight: x.week === week })}>{fmtMoney(x.price)}</td>
              <td style={{ ...miniTd({ highlight: x.week === week }), color: x.mom == null ? color.mute : color.body }}>{fmtPct(x.mom)}</td>
            </tr>
          ))}
        </MiniTable>
        <div style={{ marginTop: 4 }}>
          <OtherPlatforms rows={rows} week={week} platform={platform} />
        </div>
      </div>,
    );
  }

  if (kinds.includes('outlier')) {
    const series = weeklySeriesOf(rows, platform).map((x) => x.price).filter((p): p is number => p != null);
    const stats = priceStatsOf(series);
    const own = Number(row['平台成交价']);
    const rank = Number.isFinite(own) ? percentileRank(series, own) : null;
    sections.push(
      <div key="outlier" data-testid="ref-outlier">
        <SectionTitle>价格分布（本平台全部有价周）与本行位置</SectionTitle>
        {stats ? (
          <div className="tnum" style={{ fontSize: 12, display: 'flex', flexWrap: 'wrap', gap: space.md }}>
            <span>最低 <b style={{ fontWeight: 500 }}>{fmtMoney(stats.min)}</b></span>
            <span>25% <b style={{ fontWeight: 500 }}>{fmtMoney(stats.p25)}</b></span>
            <span>中位 <b style={{ fontWeight: 500 }}>{fmtMoney(stats.median)}</b></span>
            <span>75% <b style={{ fontWeight: 500 }}>{fmtMoney(stats.p75)}</b></span>
            <span>最高 <b style={{ fontWeight: 500 }}>{fmtMoney(stats.max)}</b></span>
            {rank != null && (
              <span style={{ color: color.warningInk }}>
                本行 {fmtMoney(own)}（第 {rank} 百分位）
              </span>
            )}
          </div>
        ) : (
          <span style={{ fontSize: 11, color: color.mute }}>本平台没有可比价格</span>
        )}
        <div style={{ marginTop: 4 }}>
          <OtherPlatforms rows={rows} week={week} platform={platform} />
        </div>
      </div>,
    );
  }

  if (kinds.includes('cross_platform')) {
    const pfs = allPlatformsAtWeek(rows, week);
    const med = pfs[0]?.median ?? null;
    sections.push(
      <div key="cross_platform" data-testid="ref-cross-platform">
        <SectionTitle>当周各平台本币价对比（{weekLabel(week)}{med != null ? ` · 中位 ${fmtMoney(med)}` : ''}）</SectionTitle>
        <MiniTable head={['平台', '本币成交价', '偏离中位']}>
          {pfs.map((x) => {
            const hl = x.platform === platform;
            return (
              <tr key={x.platform}>
                <td style={miniTd({ first: true, highlight: hl })}>{x.platform}</td>
                <td style={miniTd({ highlight: hl })}>{fmtMoney(x.price)}</td>
                <td style={{ ...miniTd({ highlight: hl }), color: x.diffPct != null && Math.abs(x.diffPct) >= 25 ? color.warningInk : color.body }}>{fmtPct(x.diffPct)}</td>
              </tr>
            );
          })}
        </MiniTable>
      </div>,
    );
  }

  if (kinds.includes('version_diff')) {
    const vers = versionsAtWeek(rows, platform, week);
    sections.push(
      <div key="version_diff" data-testid="ref-version-diff">
        <SectionTitle>当周同平台各版本（{platform} · {weekLabel(week)}）</SectionTitle>
        <MiniTable head={['版本', '本币成交价', '较最低版本', '采信', '说明']}>
          {vers.map((x) => {
            const hl = x.rowId === row['行ID'];
            return (
              <tr key={x.rowId || `${x.version}-${x.price}`}>
                <td style={miniTd({ first: true, highlight: hl })}>v{x.version}</td>
                <td style={miniTd({ highlight: hl })}>{fmtMoney(x.price)}</td>
                <td style={{ ...miniTd({ highlight: hl }), color: x.diffFromMinPct != null && x.diffFromMinPct >= 25 ? color.warningInk : color.body }}>
                  {x.diffFromMinPct === 0 ? '最低' : fmtPct(x.diffFromMinPct)}
                </td>
                <td style={miniTd({ highlight: hl })}>{x.trusted ? '已采信' : '—'}</td>
                <td style={{ ...miniTd({ highlight: hl }), textAlign: 'left', color: color.mute }}>{x.note || '—'}</td>
              </tr>
            );
          })}
        </MiniTable>
      </div>,
    );
  }

  if (kinds.includes('gap')) {
    const cal = gapCalendarOf(rows, platform, week, dimWeeks);
    sections.push(
      <div key="gap" data-testid="ref-gap">
        <SectionTitle>缺口前后的周（日历周 · 本平台）</SectionTitle>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 12 }}>
          {cal.map((x) => (
            <span
              key={x.week}
              className="tnum"
              style={{
                padding: '1px 8px',
                borderRadius: 999,
                border: `1px solid ${x.priced ? color.hairline : color.warning}`,
                color: x.priced ? color.body : color.warningInk,
                background: x.priced ? color.canvas : color.warningSoft,
                whiteSpace: 'nowrap',
              }}
            >
              {weekLabel(x.week)} {x.priced ? fmtMoney(x.price) : '缺周'}
            </span>
          ))}
        </div>
      </div>,
    );
  }

  if (kinds.includes('rrp_ratio')) {
    const rrp = rrpSeriesOf(rows, platform, week);
    sections.push(
      <div key="rrp" data-testid="ref-rrp">
        <SectionTitle>近 8 周 RRP / 折后价 / 折扣率（本平台）</SectionTitle>
        <MiniTable head={['周', '折后价', '划线价', '折扣率']}>
          {rrp.map((x) => (
            <tr key={x.week}>
              <td style={miniTd({ first: true, highlight: x.week === week })}>{weekLabel(x.week)}</td>
              <td style={miniTd({ highlight: x.week === week })}>{fmtMoney(x.price)}</td>
              <td style={miniTd({ highlight: x.week === week })}>{fmtMoney(x.rrp)}</td>
              <td style={{ ...miniTd({ highlight: x.week === week }), color: x.discount == null ? color.mute : color.body }}>{fmtPct(x.discount == null ? null : 100 - x.discount)}</td>
            </tr>
          ))}
        </MiniTable>
      </div>,
    );
  }

  if (kinds.includes('single_week')) {
    const weeks = pricedWeeksOf(rows, platform);
    sections.push(
      <div key="single" data-testid="ref-single">
        <SectionTitle>该产品全部有价周（本平台，共 {weeks.length} 周）</SectionTitle>
        <div style={{ maxHeight: 132, overflowY: 'auto' }}>
          <MiniTable head={['周', '价格']}>
            {weeks.map((x) => (
              <tr key={x.week}>
                <td style={miniTd({ first: true, highlight: x.week === week })}>{weekLabel(x.week)}</td>
                <td style={miniTd({ highlight: x.week === week })}>{fmtMoney(x.price)}</td>
              </tr>
            ))}
          </MiniTable>
        </div>
      </div>,
    );
  }

  if (!sections.length) {
    return (
      <div style={{ padding: space.sm }}>
        {head}
        <div style={{ marginTop: 4, fontSize: 11, color: color.mute }}>这一行没有标记异常类型。</div>
      </div>
    );
  }
  return (
    <div style={{ padding: `${space.xs}px ${space.sm}px ${space.sm}px`, display: 'flex', flexDirection: 'column', gap: space.sm }}>
      {head}
      {sections}
    </div>
  );
}

export default function PriceDetailPage({ canEdit, filters, onFiltersChange }: { canEdit: boolean; filters: PriceFilters; onFiltersChange: (f: PriceFilters) => void }) {
  const { message, modal } = App.useApp();
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [sort, setSort] = useState<{ col?: string; desc?: boolean }>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [qInput, setQInput] = useState(filters.q ?? '');
  const draft = useDraftRows('价格主表');

  // ---- 异常清单（clean_issues；⚠ 标记 + 只看异常 + 类型筛选 + 阈值设置共用） ----
  const [issues, setIssues] = useState<CleanIssue[]>([]);
  const [serverCounts, setServerCounts] = useState<Partial<Record<CleanKind, number>> | null>(null);
  const [cleanConfig, setCleanConfig] = useState<CleanConfig>({ ...DEFAULT_CLEAN_CONFIG });
  const [cleanDefaults, setCleanDefaults] = useState<CleanConfig>({ ...DEFAULT_CLEAN_CONFIG });
  const [thresholdOpen, setThresholdOpen] = useState(false);
  const [thresholdDraft, setThresholdDraft] = useState<CleanConfig>({ ...DEFAULT_CLEAN_CONFIG });
  const [thresholdBusy, setThresholdBusy] = useState(false);
  const [issuesEpoch, setIssuesEpoch] = useState(0);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [kinds, setKinds] = useState<CleanKind[]>([]);
  const loadIssues = useCallback(async (): Promise<void> => {
    try {
      // 全量翻页拉齐全部挂行异常（hasRows=true 跳过无行ID的缺周载荷，服务端 counts 仍返回全 7 类精确计数）
      const pageSize = 5000;
      const all: CleanIssue[] = [];
      let offset = 0;
      let countsFromServer: Partial<Record<CleanKind, number>> | null = null;
      for (let guard = 0; guard < 50; guard += 1) {
        const d = await fetchCleanCheck('', offset, pageSize, { hasRows: true });
        if (offset === 0) {
          if (d.counts && Object.keys(d.counts).length > 0) countsFromServer = d.counts;
          if (d.config) setCleanConfig(d.config);
          if (d.defaults) setCleanDefaults(d.defaults);
        }
        all.push(...d.issues);
        offset += d.issues.length;
        if (!d.issues.length || offset >= d.total) break;
      }
      setIssues(all);
      setServerCounts(countsFromServer);
    } catch {
      setIssues([]);
      setServerCounts(null);
    }
    setIssuesEpoch((n) => n + 1);
  }, []);
  useEffect(() => {
    void loadIssues();
  }, [loadIssues]);
  const issueMap = useMemo(() => {
    const m = new Map<string, CleanIssue[]>();
    for (const i of issues) {
      for (const id of i.rowIds) m.set(id, [...(m.get(id) ?? []), i]);
    }
    return m;
  }, [issues]);
  const issueMapRef = useRef(issueMap);
  issueMapRef.current = issueMap;
  const kindsRef = useRef(kinds);
  kindsRef.current = kinds;
  const kindCounts = useMemo(() => {
    const c = new Map<CleanKind, number>();
    if (serverCounts) {
      for (const [k, v] of Object.entries(serverCounts)) {
        if (typeof v === 'number') c.set(k as CleanKind, v);
      }
      return c;
    }
    for (const i of issues) c.set(i.kind, (c.get(i.kind) ?? 0) + 1);
    return c;
  }, [issues, serverCounts]);

  const openThresholdModal = (): void => {
    setThresholdDraft({ ...cleanConfig });
    setThresholdOpen(true);
  };

  const saveThresholds = async (reset = false): Promise<void> => {
    setThresholdBusy(true);
    try {
      const res = await updateCleanConfig(reset ? { reset: true } : { config: thresholdDraft });
      setCleanConfig(res.config);
      setCleanDefaults(res.defaults);
      setThresholdDraft(res.config);
      setThresholdOpen(false);
      await loadIssues();
      message.success(reset ? '已恢复默认异常阈值并重算' : '异常阈值已保存并重算');
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存阈值失败');
    } finally {
      setThresholdBusy(false);
    }
  };

  // ---- 批量处理（异常模式，第六轮⑤③）：勾选行（默认全选当前筛选结果）→ 批量忽略 / 补采 / 删该周 ----
  const [checkedRows, setCheckedRows] = useState<string[] | null>(null); // null = 全选当前筛选结果
  const [batchBusy, setBatchBusy] = useState<{ label: string; done: number; total: number } | null>(null);
  const [batchFails, setBatchFails] = useState<{ label: string; reason: string }[]>([]);
  /** 选择范围（第六轮待办④）：全部筛选结果（跨页，默认）｜ 当前页；手动勾选后以勾选为准 */
  const [batchScope, setBatchScope] = useState<'all' | 'page'>('all');
  /** 上一轮批量结果（完成后留在状态条上，直到下一次批量开始） */
  const [batchDone, setBatchDone] = useState<{ label: string; ok: number; fail: number } | null>(null);
  const [batchIgnoreOpen, setBatchIgnoreOpen] = useState(false);
  const [batchIgnoreNote, setBatchIgnoreNote] = useState('');
  const [batchRecrawlOpen, setBatchRecrawlOpen] = useState(false);
  const [batchRecrawlReason, setBatchRecrawlReason] = useState('');
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchDeleteConfirm, setBatchDeleteConfirm] = useState('');
  /** 「只看异常 / 异常类型」客户端过滤的全量行（跨页；批量默认目标） */
  const filteredRowsRef = useRef<TableRow[]>([]);

  // ---- 补采任务计数 ----
  const [taskCount, setTaskCount] = useState<number | null>(null);
  const [tasksOpen, setTasksOpen] = useState(false);
  const loadTaskCount = useCallback(async (): Promise<void> => {
    try {
      const r = await queryTable('补采任务', { filters: { 状态: '待补采' }, limit: 1 });
      setTaskCount(r.total);
    } catch {
      setTaskCount(null);
    }
  }, []);
  useEffect(() => {
    void loadTaskCount();
  }, [loadTaskCount]);

  // ---- 弹层 ----
  const [importOpen, setImportOpen] = useState(false);
  const [otherIOOpen, setOtherIOOpen] = useState(false);
  const [versionBase, setVersionBase] = useState<TableRow | null>(null);
  const [recrawlRow, setRecrawlRow] = useState<TableRow | null>(null);
  const [ignoring, setIgnoring] = useState<CleanIssue | null>(null);
  const [ignoreNote, setIgnoreNote] = useState('');
  const [ignoreBusy, setIgnoreBusy] = useState(false);

  // ---- 深链（只应用一次）：预设筛选 + 高亮目标行 ----
  const [targetRow, setTargetRow] = useState<string | null>(null);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const deepApplied = useRef(false);
  useEffect(() => {
    if (deepApplied.current) return;
    deepApplied.current = true;
    const dl = readDeepLink();
    const patch = Object.fromEntries(Object.entries(dl.filters).filter(([, v]) => v != null && v !== '')) as PriceFilters;
    if (Object.keys(patch).length) onFiltersChange({ ...filtersRef.current, ...patch });
    if (dl.row) setTargetRow(dl.row);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- 读表：「只看异常」或选了异常类型 = 拉全量 + 按异常行客户端过滤分页；否则服务端分页 ----
  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setLoadError(null);
    try {
      const qp = priceQueryOf(filters);
      const ks = kindsRef.current;
      const clientMode = onlyIssues || ks.length > 0;
      if (clientMode) {
        const all = await fetchAllRows('价格主表', { ...qp, sort: sort.col, desc: sort.desc });
        const m = issueMapRef.current;
        const rows = all.rows.filter((r) => {
          const list = m.get(rowKeyOf(r)) ?? [];
          if (onlyIssues && !list.length) return false;
          if (ks.length && !list.some((i) => ks.includes(i.kind))) return false;
          return true;
        });
        filteredRowsRef.current = rows;
        setCheckedRows(null); // 默认全选当前筛选结果
        setTotal(rows.length);
        draft.setBase(rows.slice((page - 1) * PAGE, page * PAGE));
      } else {
        filteredRowsRef.current = [];
        setCheckedRows(null);
        const r = await queryTable('价格主表', { ...qp, sort: sort.col, desc: sort.desc, offset: (page - 1) * PAGE, limit: PAGE });
        setTotal(r.total);
        draft.setBase(r.rows);
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, sort, page, onlyIssues, kinds]);
  useEffect(() => {
    void load();
  }, [load]);
  // 异常清单就绪 / 刷新后，客户端过滤模式重算（缺周问题没有具体行，不参与行标记）
  useEffect(() => {
    if ((onlyIssues || kinds.length > 0) && issuesEpoch > 0) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issuesEpoch, kinds]);

  /** 任何写操作之后：刷新表、异常清单与补采任务计数 */
  const afterMutation = useCallback(async (): Promise<void> => {
    await Promise.all([loadIssues(), loadTaskCount()]);
    await load();
  }, [load, loadIssues, loadTaskCount]);

  const set = (patch: Partial<PriceFilters>): void => {
    if (draft.count > 0 && !window.confirm(`有 ${draft.count} 处未保存的修改，换筛选后将丢失。确定继续？`)) return;
    setPage(1);
    onFiltersChange({ ...filters, ...patch });
  };

  const countries = useMemo(
    () =>
      [...dimRegion]
        .filter((r) => r.enabled)
        .sort((a, b) => a.sort - b.sort)
        .map((r) => ({ value: r.country_code, label: r.country_name, title: `${r.country_name}（${r.country_code}）` })),
    [],
  );
  const countryNameMap = useMemo(() => new Map(dimRegion.map((r) => [r.country_code, r.country_name])), []);
  const brandOpts = useMemo(() => productOptionsFor(filters.国家编码 ?? ''), [filters.国家编码]);
  const modelOpts = useMemo(() => brandOpts.find((b) => b.value === filters.品牌)?.children ?? [], [brandOpts, filters.品牌]);
  const platformOpts = useMemo(
    () => [...new Set(dimChannel.filter((c) => !filters.国家编码 || c.country_code === filters.国家编码).map((c) => c.platform))].sort().map((p) => ({ value: p, label: p })),
    [filters.国家编码],
  );
  const weeks = useMemo(weekOptions, []);

  const onSave = async (): Promise<void> => {
    const r = await draft.save(`管理台-价格明细（${draft.count} 处）`);
    if (r.ok) {
      message.success(`已保存，备份编号 ${r.backupId ?? '—'}；价格走势已刷新`);
      await afterMutation();
    }
  };

  const addRow = (): void => {
    const src = selectedKey ? draft.rows.find((r) => rowKeyOf(r) === selectedKey) : null;
    const blank: TableRow = Object.fromEntries(Object.keys(draft.rows[0] ?? { 行ID: '' }).map((k) => [k, '']));
    const k = draft.add(src ? { ...src, 平台成交价: '', '平台成交价(美元)': '', '平台划线价(美元)': '' } : { ...blank, 版本: '1', 是否套装: '否' }, src ? rowKeyOf(src) : undefined);
    setSelectedKey(k);
  };

  const statusOf = (r: TableRow) => {
    const k = rowKeyOf(r);
    const res = draft.results.get(k);
    if (res?.status === 'error') return <Tooltip title={res.reasons.join('；')}><StatusTag tone="error">错误</StatusTag></Tooltip>;
    if (k.startsWith('__new_')) return <StatusTag tone="new">新增</StatusTag>;
    if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">待保存</StatusTag>;
    return null;
  };

  // ---- 处理菜单的三个动作 + 忽略 ----

  /** b) 删除该周数据：删除该 周 × 产品（同国家同平台同配置）的全部版本行，二次确认 */
  const deleteWeek = async (r: TableRow): Promise<void> => {
    let group: TableRow[];
    try {
      group = (await queryTable('价格主表', { filters: groupFiltersOf(r), limit: 200 })).rows;
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
      return;
    }
    modal.confirm({
      title: '删除该周数据？',
      content: (
        <span style={{ fontSize: 12 }}>
          将删除 {brandLabelOf(r['品牌'])} {r['型号']} · {r['平台']} · 周 <span className="tnum">{r['周']}</span> 的全部 <b className="tnum">{group.length}</b> 行（含所有版本）。
          写备份，可在「备份恢复」恢复。
        </span>
      ),
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const out = await writeRows('价格主表', [], group.map((g) => g['行ID']).filter(Boolean), `删除该周-${r['行ID']}`);
          message.success(`已删除 ${out.deleted ?? group.length} 行，备份编号 ${out.backupId ?? '—'}`);
          await afterMutation();
        } catch (e) {
          message.error(e instanceof Error ? e.message : String(e));
        }
      },
    });
  };

  /** 忽略此异常（写处理记录，问题从清单消失；可写备注） */
  const ignoreIssue = async (): Promise<void> => {
    if (!ignoring || !ignoreNote.trim()) return;
    setIgnoreBusy(true);
    try {
      const r = await resolveIssue(ignoring.id, { action: 'ignore', rowId: ignoring.rowIds[0], note: ignoreNote.trim() });
      message.success(`已忽略，备份编号 ${r.backupId ?? '—'}`);
      setIgnoring(null);
      await loadIssues();
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      setIgnoreBusy(false);
    }
  };

  const onRowMenu = (key: string, r: TableRow): void => {
    if (key === 'version') setVersionBase(r);
    else if (key === 'deleteweek') void deleteWeek(r);
    else if (key === 'recrawl') setRecrawlRow(r);
    else if (key === 'ignore') {
      const list = issueMap.get(rowKeyOf(r)) ?? [];
      if (list.length) {
        setIgnoreNote(list[0].detail);
        setIgnoring(list[0]);
      }
    }
  };

  // ---- 批量处理（第六轮⑤③）：逐条调现有接口，显示进度与结果汇总，失败项列出 ----

  const rowLabelOf = (r: TableRow): string => `${brandLabelOf(r['品牌'])} ${r['型号']} · ${r['平台']} · ${weekLabel(r['周'])}`;

  /** 批量目标：手动勾选行（跨页）；没勾 = 按选择范围（全部筛选结果 ｜ 当前页 draft.rows） */
  const batchTargets = useMemo(() => {
    if (!onlyIssues) return [];
    const all = filteredRowsRef.current;
    if (!checkedRows) return batchScope === 'page' ? draft.rows : all;
    const set = new Set(checkedRows);
    return all.filter((r) => set.has(rowKeyOf(r)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onlyIssues, checkedRows, issues, draft.rows, batchScope]);

  /** 执行任务并记进度 / 失败清单；最多 4 个并发（第六轮待办④：此前逐条串行，千条级要跑很久）。
   *  单次大请求（批量忽略 / 补采 / 删除各合并成一次写入）走 runOne。 */
  const runJobs = async (label: string, jobs: { label: string; run: () => Promise<void> }[], concurrency = 4): Promise<void> => {
    setBatchFails([]);
    setBatchDone(null);
    setBatchBusy({ label, done: 0, total: jobs.length });
    const fails: { label: string; reason: string }[] = [];
    let done = 0;
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < jobs.length) {
        const job = jobs[next++];
        try {
          await job.run();
        } catch (e) {
          fails.push({ label: job.label, reason: e instanceof Error ? e.message : String(e) });
        }
        done += 1;
        setBatchBusy({ label, done, total: jobs.length });
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
    setBatchBusy(null);
    setBatchFails(fails);
    setBatchDone({ label, ok: jobs.length - fails.length, fail: fails.length });
    if (fails.length) message.warning(`${label}完成 ${jobs.length - fails.length}/${jobs.length}，失败项见下方清单`);
    else message.success(`${label}完成 ${jobs.length} 项`);
    await afterMutation();
  };

  /** 一次请求完成整批：进度条显示「处理中…」，完成后留结果汇总 */
  const runOne = async (label: string, count: number, run: () => Promise<void>): Promise<void> => {
    setBatchFails([]);
    setBatchDone(null);
    setBatchBusy({ label, done: 0, total: count });
    const fails: { label: string; reason: string }[] = [];
    try {
      await run();
    } catch (e) {
      fails.push({ label: `${count} 项`, reason: e instanceof Error ? e.message : String(e) });
    }
    setBatchBusy(null);
    setBatchFails(fails);
    setBatchDone({ label, ok: fails.length ? 0 : count, fail: fails.length ? count : 0 });
    if (fails.length) message.warning(`${label}未完成，失败原因见下方清单`);
    else message.success(`${label}完成 ${count} 项`);
    await afterMutation();
  };

  /** 批量忽略：同一问题覆盖多行只处理一次（resolveIssue 按 问题ID 处理） */
  const runBatchIgnore = async (): Promise<void> => {
    const note = batchIgnoreNote.trim();
    if (!note) {
      message.error('忽略必须写备注');
      return;
    }
    setBatchIgnoreOpen(false);
    // 一次请求忽略全部（服务器只算一遍全表异常；此前逐条调 resolve_issue，每条都重算一遍）
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const r of batchTargets) {
      for (const issue of issueMap.get(rowKeyOf(r)) ?? []) {
        if (seen.has(issue.id)) continue;
        seen.add(issue.id);
        ids.push(issue.id);
      }
    }
    if (!ids.length) return;
    await runOne('批量忽略', ids.length, async () => {
      const out = await ignoreIssuesBatch(ids, note);
      if (out.missing.length) throw new Error(`${out.missing.length} 条问题已不存在（可能已被处理）`);
    });
  };

  /** 批量重新采集并补录：每行生成一条补采任务（同一原因） */
  const runBatchRecrawl = async (): Promise<void> => {
    const reason = batchRecrawlReason.trim();
    if (!reason) {
      message.error('请写补采原因');
      return;
    }
    setBatchRecrawlOpen(false);
    // 一次写入全部任务（每行一条；同一原因）——此前逐行写入，每行都要走一遍写入口
    const tasks: TableRow[] = batchTargets.map((r) => {
      const task: TableRow = { 备注: '' };
      for (const c of RECRAWL_COPY_COLS) task[c] = r[c] ?? '';
      task['创建时间'] = localStamp();
      task['状态'] = '待补采';
      task['原因'] = reason;
      task['关联行ID'] = r['行ID'] ?? '';
      return task;
    });
    if (!tasks.length) return;
    await runOne('批量重新采集并补录', tasks.length, async () => { await writeRows('补采任务', tasks, [], `批量补采-${tasks.length}行`); });
  };

  /** 批量删除该周数据：按 周 × 产品 × 平台 × 配置 分组，逐组删除全部版本行 */
  const runBatchDelete = async (): Promise<void> => {
    if (batchDeleteConfirm.trim() !== '删除') {
      message.error('请输入「删除」确认');
      return;
    }
    setBatchDeleteOpen(false);
    const groups = new Map<string, TableRow>();
    for (const r of batchTargets) {
      const k = JSON.stringify(groupFiltersOf(r));
      if (!groups.has(k)) groups.set(k, r);
    }
    const list = [...groups.values()];
    if (!list.length) return;
    // 先并发查每组在库的全部版本行（只读），再一次性删除——此前逐组删除，每组都要备份整张价格主表 + 重打包
    const allIds = new Set<string>();
    await runJobs('批量删除该周数据', list.map((r) => ({
      label: rowLabelOf(r),
      run: async (): Promise<void> => {
        const group = (await queryTable('价格主表', { filters: groupFiltersOf(r), limit: 200 })).rows;
        for (const g of group) if (g['行ID']) allIds.add(g['行ID']);
      },
    })));
    if (!allIds.size) return;
    await runOne('批量删除该周数据', allIds.size, async () => { await writeRows('价格主表', [], [...allIds], `批量删除该周-${allIds.size}行`); });
  };

  const batchMenu = (key: string): void => {
    if (key === 'ignore') {
      setBatchIgnoreNote('');
      setBatchIgnoreOpen(true);
    } else if (key === 'recrawl') {
      setBatchRecrawlReason('');
      setBatchRecrawlOpen(true);
    } else if (key === 'delete') {
      setBatchDeleteConfirm('');
      setBatchDeleteOpen(true);
    }
  };

  // ---- 深链目标行高亮 + 滚动 ----
  useEffect(() => {
    if (loading || !targetRow) return;
    const el = document.querySelector(`tr[data-row-key="${targetRow}"]`);
    if (el) el.scrollIntoView({ block: 'center' });
  }, [loading, targetRow, draft.rows]);

  const col = (name: string, width: number, opts: { num?: boolean; text?: boolean } = {}) => ({
    title: name,
    dataIndex: name,
    key: name,
    width,
    sorter: true,
    sortOrder: sort.col === name ? (sort.desc ? ('descend' as const) : ('ascend' as const)) : null,
    align: opts.num ? ('right' as const) : undefined,
    ellipsis: true,
    render: (v: string, r: TableRow) =>
      canEdit && EDITABLE.includes(name) ? (
        // 品牌列可编辑态也要显示品牌显示名（表里是键 HUAWEI）——第六轮复核发现只有只读态走了 brandLabelOf
        <EditableCell value={v ?? ''} col={name} display={name === '品牌' && v ? brandLabelOf(v) : undefined} onCommit={(nv) => draft.edit(rowKeyOf(r), { [name]: nv })} />
      ) : name === '品牌' && v ? (
        // 品牌显示名（Huawei），不是表里的键（HUAWEI）——Eason 2026-12-02：不要 IT 键值
        <span title={v}>{brandLabelOf(v)}</span>
      ) : opts.num ? (
        <span className="tnum" style={numStyle}>{v}</span>
      ) : opts.text ? (
        <span className="tnum" title={v}>{v}</span>
      ) : (
        <span title={v}>{v}</span>
      ),
  });

  const serverOn = isServiceMode();
  const errorsShown = [...draft.results.values()].filter((r) => r.status === 'error');

  return (
    <AdminProvider>
      <AdminCard
        title={<span style={{ fontSize: adminFont.title }}>价格明细</span>}
        extra={<span style={{ fontSize: adminFont.note, color: color.mute }}>价格 / 导入导出 / 异常处理合一；改动写备份，前台取价立即刷新</span>}
      >
        {/* 顶部筛选与异常检测栏（阈值重算 / 批量处理中亮起单色浅蓝流光，平时静默） */}
        <BorderBeamBox
          active={thresholdBusy || batchBusy != null}
          testId="price-clean-beam"
          style={{ padding: `${space.sm}px ${space.md}px`, marginBottom: space.sm }}
        >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: space.sm, alignItems: 'center' }}>
          <Select allowClear size="small" popupMatchSelectWidth={false} placeholder="国家" value={filters.国家编码} onChange={(v) => set({ 国家编码: v, 平台: undefined, 品牌: undefined, 型号: undefined })} options={countries} style={{ width: 98 }} showSearch optionFilterProp="label" aria-label="国家" />
          <Select allowClear size="small" popupMatchSelectWidth={false} placeholder="产业" value={filters.产业} onChange={(v) => set({ 产业: v })} options={INDUSTRIES.map((x) => ({ value: x, label: x }))} style={{ width: 78 }} aria-label="产业" />
          <Select allowClear size="small" popupMatchSelectWidth={false} placeholder="品牌" value={filters.品牌} onChange={(v) => set({ 品牌: v, 型号: undefined })} options={brandOpts.map((b) => ({ value: b.value, label: brandLabelOf(b.value), title: b.value }))} style={{ width: 106 }} showSearch aria-label="品牌" />
          <Select allowClear size="small" popupMatchSelectWidth={false} placeholder={filters.品牌 ? '型号' : '型号（先选品牌）'} disabled={!filters.品牌} value={filters.型号} onChange={(v) => set({ 型号: v })} options={modelOpts.map((m) => ({ value: m.value, label: m.label }))} style={{ width: 156 }} showSearch aria-label="型号" />
          <Select allowClear size="small" popupMatchSelectWidth={false} placeholder="起始周" value={filters.weekFrom} onChange={(v) => set({ weekFrom: v })} options={weeks} style={{ width: 96 }} aria-label="起始周" />
          <span style={{ color: color.mute }}>–</span>
          <Select allowClear size="small" popupMatchSelectWidth={false} placeholder="结束周" value={filters.weekTo} onChange={(v) => set({ weekTo: v })} options={weeks} style={{ width: 96 }} aria-label="结束周" />
          <Select allowClear size="small" popupMatchSelectWidth={false} placeholder="平台" value={filters.平台} onChange={(v) => set({ 平台: v })} options={platformOpts} style={{ width: 108 }} showSearch aria-label="平台" />
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="全文搜索（任一列包含）"
            value={qInput}
            onChange={(e) => {
              setQInput(e.target.value);
              if (!e.target.value) set({ q: undefined });
            }}
            onPressEnter={() => set({ q: qInput || undefined })}
            style={{ width: 176 }}
            aria-label="全文搜索"
          />
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Switch size="small" checked={onlyIssues} onChange={(on) => {
              setOnlyIssues(on);
              setCheckedRows(null);
              setBatchFails([]);
              setPage(1);
            }} data-testid="only-issues" />
            <span style={{ fontSize: 12, color: color.body }}>只看异常</span>
          </span>
          {/* 第六轮⑤②：异常原因 chip 筛选（带计数，点 chip = 只看该类；多选可叠加） */}
          <span role="group" aria-label="异常类型" data-testid="kind-chips" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            {CLEAN_TYPES.map((t) => {
              const on = kinds.includes(t.key);
              const c = kindCounts.get(t.key) ?? 0;
              return (
                <button
                  key={t.key}
                  type="button"
                  aria-pressed={on}
                  data-testid={`kind-chip-${t.key}`}
                  onClick={() => {
                    setKinds(on ? kinds.filter((k) => k !== t.key) : [...kinds, t.key]);
                    setPage(1);
                  }}
                  style={{
                    height: 22,
                    padding: '0 8px',
                    borderRadius: 999,
                    border: `1px solid ${on ? color.link : color.hairline}`,
                    background: on ? selectSoft : color.canvas,
                    color: on ? selectSoftInk : c === 0 ? color.hairlineStrong : color.body,
                    font: 'inherit',
                    fontSize: 12,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {t.label} <span className="tnum" style={{ color: on ? selectSoftInk : color.mute }}>{c}</span>
                </button>
              );
            })}
          </span>
          {canEdit && isServiceMode() && (
            <Button
              size="small"
              icon={<SettingOutlined />}
              data-testid="clean-threshold-btn"
              onClick={openThresholdModal}
            >
              阈值设置
            </Button>
          )}
        </div>
        </BorderBeamBox>

        {/* 工具行 */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: space.sm, marginBottom: space.md, alignItems: 'center' }}>
          {canEdit && serverOn && (
            <>
              <Button size="small" icon={<PlusOutlined />} onClick={addRow} data-testid="add-row">
                {selectedKey ? '新增一行（复制选中行）' : '新增一行'}
              </Button>
              <Button size="small" onClick={() => setImportOpen(true)} data-testid="open-import">导入</Button>
            </>
          )}
          {serverOn && (
            <Dropdown
              menu={{
                items: [
                  { key: 'fx', label: <a href={exportUrl('价格主表', 'xlsx', priceQueryOf(filters))} data-testid="export-price-filtered">当前筛选 · Excel</a> },
                  { key: 'fc', label: <a href={exportUrl('价格主表', 'csv', priceQueryOf(filters))}>当前筛选 · csv</a> },
                  { type: 'divider' },
                  { key: 'ax', label: <a href={exportUrl('价格主表', 'xlsx')}>全表 · Excel</a> },
                  { key: 'ac', label: <a href={exportUrl('价格主表', 'csv')}>全表 · csv</a> },
                ],
              }}
            >
              <Button size="small" icon={<DownloadOutlined />} data-testid="open-export">
                导出 <DownOutlined />
              </Button>
            </Dropdown>
          )}
          {serverOn && (
            <Button size="small" onClick={() => setTasksOpen(true)} data-testid="open-tasks">
              补采任务{taskCount != null && taskCount > 0 ? `（${taskCount}）` : ''}
            </Button>
          )}
          {/* 第六轮⑤③：异常模式批量处理（勾选行 / 默认全选当前筛选结果） */}
          {canEdit && serverOn && onlyIssues && (
            <Segmented
              size="small"
              aria-label="选择范围"
              value={batchScope}
              onChange={(v: 'all' | 'page') => { setBatchScope(v); setCheckedRows(null); }}
              options={[
                { value: 'all', label: `全部 ${filteredRowsRef.current.length}`, title: '当前筛选条件下的全部异常行（跨页）' },
                { value: 'page', label: '当前页', title: '只选本页显示的行' },
              ]}
              data-testid="batch-scope"
            />
          )}
          {canEdit && serverOn && onlyIssues && (
            <Dropdown
              menu={{
                items: [
                  { key: 'ignore', label: '批量忽略（必填备注）' },
                  { key: 'recrawl', label: '批量重新采集并补录' },
                  { key: 'delete', label: '批量删除该周数据', danger: true },
                ],
                onClick: ({ key }) => batchMenu(String(key)),
              }}
              disabled={batchTargets.length === 0 || !!batchBusy}
              trigger={['click']}
            >
              <Button size="small" data-testid="batch-menu">
                批量处理（{batchTargets.length}） <DownOutlined />
              </Button>
            </Dropdown>
          )}
          <span style={{ flex: 1 }} />
          {serverOn && (
            <Button size="small" type="text" onClick={() => setOtherIOOpen(true)} data-testid="open-other-io">
              其他表导入导出
            </Button>
          )}
        </div>

        {canEdit && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
        {draft.error && (
          <Alert
            type="error"
            showIcon
            message={draft.error}
            description={errorsShown.length ? `${errorsShown.length} 行没通过校验，原因见行上的「错误」标记（悬停查看）` : undefined}
            style={{ marginBottom: space.md }}
          />
        )}
        {loadError && <Alert type="error" showIcon message={`价格主表读取失败：${loadError}`} style={{ marginBottom: space.md }} />}
        {/* 批量进度 / 结果汇总（第六轮⑤③） */}
        {(batchBusy || batchFails.length > 0 || batchDone) && (
          <div
            role="status"
            data-testid="batch-progress"
            style={{ display: 'flex', alignItems: 'baseline', gap: space.sm, flexWrap: 'wrap', padding: `${space.sm}px ${space.md}px`, marginBottom: space.md, background: color.canvasSoft2, border: `1px solid ${color.hairline}`, borderRadius: 6, fontSize: 12 }}
          >
            <span className="tnum" style={{ fontWeight: 600 }}>
              {batchBusy
                ? `${batchBusy.label}… ${batchBusy.done}/${batchBusy.total}`
                : batchDone && batchFails.length === 0
                  ? `${batchDone.label}完成：${batchDone.ok} 项`
                  : `批量完成，${batchFails.length} 项失败`}
            </span>
            {batchBusy && <Spin size="small" />}
            {batchFails.length > 0 && (
              <ul style={{ margin: 0, paddingLeft: 16, fontSize: 11, color: color.error }}>
                {batchFails.map((f) => (
                  <li key={f.label}>{f.label}：{f.reason}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        <Table<TableRow>
          className="lpl-admin-table lpl-admin-price-table"
          size="small"
          loading={loading}
          rowKey={rowKeyOf}
          dataSource={draft.rows}
          scroll={{ x: 2400, y: 560 }}
          rowSelection={
            canEdit
              ? onlyIssues
                ? {
                    // 第六轮⑤③：异常模式 = 多选（默认全选当前筛选结果），供批量处理
                    type: 'checkbox',
                    columnWidth: 32,
                    selectedRowKeys: checkedRows ?? draft.rows.map(rowKeyOf),
                    onChange: (keys) => setCheckedRows(keys.map(String)),
                  }
                : { type: 'radio', selectedRowKeys: selectedKey ? [selectedKey] : [], onChange: (keys) => setSelectedKey((keys[0] as string) ?? null), columnWidth: 32 }
              : undefined
          }
          expandable={{
            // 第六轮⑤④：异常行的「参考」展开（按异常类型给决策参考）
            rowExpandable: (r) => (issueMap.get(rowKeyOf(r))?.length ?? 0) > 0,
            expandedRowRender: (r) => <ReferencePanel row={r} issues={issueMap.get(rowKeyOf(r)) ?? []} />,
            columnWidth: 32,
          }}
          rowClassName={(r) => {
            const k = rowKeyOf(r);
            if (draft.results.get(k)?.status === 'error') return errorRowClass;
            if (draft.dirtyKeys.has(k)) return dirtyRowClass;
            if (k === targetRow) return 'lpl-admin-price-target';
            return '';
          }}
          onChange={(pg, _f, sorter) => {
            const s = sorter as SorterResult<TableRow>;
            const nextSort = s.order ? { col: String(s.columnKey ?? s.field), desc: s.order === 'descend' } : {};
            if ((nextSort.col !== sort.col || nextSort.desc !== sort.desc || pg.current !== page) && draft.count > 0 && !window.confirm(`有 ${draft.count} 处未保存的修改，翻页 / 排序后将丢失。确定继续？`)) return;
            setSort(nextSort);
            setPage(pg.current ?? 1);
          }}
          pagination={{ current: page, pageSize: PAGE, total, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {t.toLocaleString('en-US')} 行 · 每页 {PAGE}</span> }}
          locale={{ emptyText: onlyIssues ? '这一类异常没有涉及的价格行（缺周类问题没有具体行）' : '没有符合筛选条件的价格行' }}
          columns={[
            { title: '状态', key: 'st', width: 72, fixed: 'left', render: (_: unknown, r) => statusOf(r) },
            {
              // 第六轮⑤①：固定「异常」列——⚠ + 类型短名，悬停出说明；非「只看异常」模式同样显示
              title: '异常',
              key: 'warn',
              width: 110,
              fixed: 'left',
              render: (_: unknown, r: TableRow) => {
                const list = issueMap.get(rowKeyOf(r)) ?? [];
                if (!list.length) return null;
                // 列里的类型短名与筛选 chips 同一套文案（CLEAN_TYPES）；悬停说明仍用服务器的完整 kindLabel
                const labels = [...new Set(list.map((i) => CLEAN_TYPES.find((t) => t.key === i.kind)?.label ?? i.kindLabel))];
                return (
                  <Tooltip title={<div>{list.map((i) => <div key={i.id} style={{ maxWidth: 320 }}>{i.kindLabel}：{i.detail}</div>)}</div>}>
                    <span data-testid="anomaly-mark" style={{ color: color.warning, cursor: 'default', whiteSpace: 'nowrap' }} aria-label={`该行有异常：${labels.join('、')}`}>
                      ⚠ <span style={{ color: color.warningInk }}>{labels.join('、')}</span>
                    </span>
                  </Tooltip>
                );
              },
            },
            col('周', 88, { text: true }), // 周次是可见内容：界面字体 + tabular-nums（不用等宽）
            col('采集日期', 96, { text: true }),
            {
              title: '国家',
              dataIndex: '国家编码',
              key: '国家',
              width: 88,
              sorter: true,
              sortOrder: sort.col === '国家编码' ? (sort.desc ? ('descend' as const) : ('ascend' as const)) : null,
              ellipsis: true,
              render: (v: string) => <span title={`${countryNameMap.get(v) ?? v}（${v}）`}>{countryNameMap.get(v) ?? v}</span>,
            },
            col('产业', 60),
            col('品牌', 96),
            col('型号', 170),
            col('配置1', 96),
            col('配置2', 72),
            col('网络制式', 76),
            col('材质', 80),
            col('平台', 104),
            col('版本', 56, { text: true }),
            col('版本说明', 120),
            {
              title: '采信',
              dataIndex: '采信',
              key: '采信',
              width: 64,
              sorter: true,
              sortOrder: sort.col === '采信' ? (sort.desc ? ('descend' as const) : ('ascend' as const)) : null,
              render: (v: string, r: TableRow) => {
                const on = (v || '').trim() === '是';
                if (!canEdit) return on ? <StatusTag tone="new">采信</StatusTag> : null;
                return (
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label={on ? '已采信，双击取消采信' : '未采信，双击采信此版本'}
                    title="双击切换「采信」；同组只应采信一个版本（前台取价优先采信行）"
                    onClick={() => draft.edit(rowKeyOf(r), { 采信: on ? '' : '是' })}
                    style={{ cursor: 'pointer' }}
                  >
                    {on ? <StatusTag tone="new">采信</StatusTag> : <span style={{ color: color.hairlineStrong }}>—</span>}
                  </span>
                );
              },
            },
            col('平台成交价', 100, { num: true }),
            col('平台划线价', 100, { num: true }),
            col('币种', 52),
            col('汇率(本币/美元)', 108, { num: true }),
            col('平台成交价(美元)', 116, { num: true }),
            col('是否套装', 68),
            col('促销权益', 180),
            col('链接', 180),
            ...(canEdit
              ? [
                  {
                    title: '操作',
                    key: 'op',
                    width: 128,
                    fixed: 'right' as const,
                    render: (_: unknown, r: TableRow) => {
                      const hasIssue = (issueMap.get(rowKeyOf(r)) ?? []).length > 0;
                      return (
                        <Space size={4}>
                          <Dropdown
                            menu={{
                              items: [
                                { key: 'version', label: '改版本（当周各版本 / 采信）' },
                                { key: 'deleteweek', label: '删除该周数据', danger: true },
                                { key: 'recrawl', label: '重新采集并补录' },
                                { type: 'divider' },
                                { key: 'ignore', label: '忽略此异常', disabled: !hasIssue },
                              ],
                              onClick: ({ key }) => onRowMenu(String(key), r),
                            }}
                            trigger={['click']}
                          >
                            <Button size="small" data-testid="row-actions">处理</Button>
                          </Dropdown>
                          <Popconfirm title="删除这一行？" description="保存后才会真正删除；保存前可「放弃」恢复。" okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => draft.remove(rowKeyOf(r))}>
                            <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="删除" />
                          </Popconfirm>
                        </Space>
                      );
                    },
                  },
                ]
              : []),
          ]}
        />
        <p style={{ margin: `${space.sm}px 0 0`, fontSize: 11, color: color.mute }}>
          双击单元格编辑（回车确认、Esc 取消）；⚠ = 异常行（悬停看说明，点行首箭头看参考），行尾「处理」可改版本 / 删该周 / 补采；异常模式可勾选行批量处理。保存时美元价按「价格 ÷ 汇率」自动重算。
        </p>
      </AdminCard>

      {/* 导入弹层（价格主表） */}
      <Modal title="导入价格主表" open={importOpen} onCancel={() => setImportOpen(false)} footer={null} width={920} destroyOnHidden>
        <p style={{ margin: `0 0 ${space.md}px`, fontSize: 11, color: color.mute }}>
          模板从「导出」下载；列含 版本 / 版本说明 / 采信。「整表替换」会用文件内容替换整张表（红色警示需勾选确认）；导入完成可「撤销这次导入」。
        </p>
        <ImportPanel tables={['价格主表']} canEdit={canEdit} defaultTable="价格主表" bare onDone={afterMutation} />
      </Modal>

      {/* 其他表导入导出 */}
      <OtherTablesIO open={otherIOOpen} onClose={() => setOtherIOOpen(false)} canEdit={canEdit} />

      {/* 补采任务面板 */}
      <TaskPanel open={tasksOpen} onClose={() => setTasksOpen(false)} canEdit={canEdit} onChanged={afterMutation} />

      {/* 改版本弹层 */}
      {versionBase && <VersionModal base={versionBase} onClose={() => setVersionBase(null)} onDone={afterMutation} />}

      {/* 重新采集并补录 */}
      {recrawlRow && (
        <RecrawlModal
          row={recrawlRow}
          defaultReason={(issueMap.get(rowKeyOf(recrawlRow)) ?? []).map((i) => `${i.kindLabel}：${i.detail}`)[0] ?? '价格异常，请重新采集并补录'}
          onClose={() => setRecrawlRow(null)}
          onDone={afterMutation}
        />
      )}

      {/* 忽略此异常 */}
      <Modal
        title="忽略此异常"
        open={!!ignoring}
        onCancel={() => setIgnoring(null)}
        okText="忽略"
        cancelText="取消"
        confirmLoading={ignoreBusy}
        onOk={() => void ignoreIssue()}
      >
        {ignoring && (
          <div>
            <p style={{ margin: `0 0 ${space.md}px`, fontSize: 12, color: color.body }}>{ignoring.kindLabel} · {ignoring.key.join(' · ')}</p>
            <Input.TextArea rows={3} value={ignoreNote} onChange={(e) => setIgnoreNote(e.target.value)} placeholder="备注（必填）：例如页面确认是真实大促价" aria-label="忽略备注" />
          </div>
        )}
      </Modal>

      {/* 批量忽略（第六轮⑤③：必填备注） */}
      <Modal
        title={`批量忽略（${batchTargets.length} 行涉及的异常）`}
        open={batchIgnoreOpen}
        onCancel={() => setBatchIgnoreOpen(false)}
        okText="批量忽略"
        cancelText="取消"
        okButtonProps={{ disabled: !batchIgnoreNote.trim() }}
        onOk={() => void runBatchIgnore()}
      >
        <p style={{ margin: `0 0 ${space.md}px`, fontSize: 12, color: color.body }}>同一问题覆盖多行只处理一次；被忽略的异常从异常清单消失。</p>
        <Input.TextArea rows={3} value={batchIgnoreNote} onChange={(e) => setBatchIgnoreNote(e.target.value)} placeholder="备注（必填）：例如页面确认为真实价格" aria-label="批量忽略备注" />
      </Modal>

      {/* 批量重新采集并补录 */}
      <Modal
        title={`批量重新采集并补录（${batchTargets.length} 行）`}
        open={batchRecrawlOpen}
        onCancel={() => setBatchRecrawlOpen(false)}
        okText="生成补采任务"
        cancelText="取消"
        okButtonProps={{ disabled: !batchRecrawlReason.trim() }}
        onOk={() => void runBatchRecrawl()}
      >
        <p style={{ margin: `0 0 ${space.md}px`, fontSize: 12, color: color.body }}>每行生成一条补采任务（同一原因）；同一 周 × 产品 × 平台 出现新的价格行时任务自动置「已补录」。</p>
        <Input.TextArea rows={3} value={batchRecrawlReason} onChange={(e) => setBatchRecrawlReason(e.target.value)} placeholder="原因（必填，采集同学能看到）" aria-label="批量补采原因" />
      </Modal>

      {/* 批量删除该周数据（二次确认 + 输入确认） */}
      <Modal
        title={`批量删除该周数据（${batchTargets.length} 行）`}
        open={batchDeleteOpen}
        onCancel={() => setBatchDeleteOpen(false)}
        okText="删除"
        cancelText="取消"
        okButtonProps={{ danger: true, disabled: batchDeleteConfirm.trim() !== '删除' }}
        onOk={() => void runBatchDelete()}
      >
        <p style={{ margin: `0 0 ${space.md}px`, fontSize: 12, color: color.body }}>
          将按 周 × 产品 × 平台 × 配置 分组，删除每组在价格主表的<b>全部版本行</b>。删除写备份，可在「备份恢复」恢复。
        </p>
        <Input value={batchDeleteConfirm} onChange={(e) => setBatchDeleteConfirm(e.target.value)} placeholder='输入「删除」确认' aria-label="删除确认输入" />
      </Modal>

      {/* 异常检测阈值设置（持久化至服务器 clean-config.json，保存后立即全表重算） */}
      <Modal
        title="异常检测阈值设置"
        open={thresholdOpen}
        width={480}
        onCancel={() => !thresholdBusy && setThresholdOpen(false)}
        destroyOnHidden
        footer={(
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Button
              size="small"
              data-testid="clean-threshold-reset"
              disabled={thresholdBusy}
              onClick={() => void saveThresholds(true)}
            >
              恢复默认
            </Button>
            <Space>
              <Button size="small" disabled={thresholdBusy} onClick={() => setThresholdOpen(false)}>取消</Button>
              <Button
                size="small"
                type="primary"
                loading={thresholdBusy}
                data-testid="clean-threshold-save"
                onClick={() => void saveThresholds(false)}
              >
                保存并重算
              </Button>
            </Space>
          </div>
        )}
      >
        <div data-testid="clean-threshold-modal" style={{ display: 'flex', flexDirection: 'column', gap: space.md, paddingTop: space.xs }}>
          <div style={{ fontSize: 12, color: color.mute }}>
            极值、环比、跨平台与同周版本价差均按本币成交价判定，保存后立即重算全表异常。
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', rowGap: 12, columnGap: 12, alignItems: 'center', fontSize: 12 }}>
            <div>
              <div style={{ fontWeight: 500, color: color.ink }}>极值倍率</div>
              <div style={{ fontSize: 11, color: color.mute }}>偏离同国同配置历史中位超过此倍率或低于其倒数（默认 {cleanDefaults.outlier_factor} 倍）</div>
            </div>
            <InputNumber
              size="small"
              aria-label="极值倍率"
              data-testid="threshold-outlier"
              min={1.05}
              max={20}
              step={0.1}
              precision={2}
              addonAfter="倍"
              style={{ width: '100%' }}
              value={thresholdDraft.outlier_factor}
              onChange={(v) => typeof v === 'number' && setThresholdDraft((d) => ({ ...d, outlier_factor: v }))}
            />

            <div>
              <div style={{ fontWeight: 500, color: color.ink }}>环比波动</div>
              <div style={{ fontSize: 11, color: color.mute }}>同平台相邻有价周本币涨跌幅超过此比例（默认 {Math.round(cleanDefaults.mom_ratio * 100)}%）</div>
            </div>
            <InputNumber
              size="small"
              aria-label="环比波动"
              data-testid="threshold-mom"
              min={1}
              max={500}
              step={1}
              precision={0}
              addonAfter="%"
              style={{ width: '100%' }}
              value={Math.round(thresholdDraft.mom_ratio * 100)}
              onChange={(v) => typeof v === 'number' && setThresholdDraft((d) => ({ ...d, mom_ratio: Math.round(v) / 100 }))}
            />

            <div>
              <div style={{ fontWeight: 500, color: color.ink }}>跨平台偏离</div>
              <div style={{ fontSize: 11, color: color.mute }}>同周多平台本币价偏离当周中位超过此比例（默认 {Math.round(cleanDefaults.cross_platform_ratio * 100)}%）</div>
            </div>
            <InputNumber
              size="small"
              aria-label="跨平台偏离"
              data-testid="threshold-cross-platform"
              min={1}
              max={500}
              step={1}
              precision={0}
              addonAfter="%"
              style={{ width: '100%' }}
              value={Math.round(thresholdDraft.cross_platform_ratio * 100)}
              onChange={(v) => typeof v === 'number' && setThresholdDraft((d) => ({ ...d, cross_platform_ratio: Math.round(v) / 100 }))}
            />

            <div>
              <div style={{ fontWeight: 500, color: color.ink }}>同周版本价差</div>
              <div style={{ fontSize: 11, color: color.mute }}>同周同平台多版本最高较最低高出此比例（默认 {Math.round(cleanDefaults.version_diff_ratio * 100)}%）</div>
            </div>
            <InputNumber
              size="small"
              aria-label="同周版本价差"
              data-testid="threshold-version-diff"
              min={1}
              max={500}
              step={1}
              precision={0}
              addonAfter="%"
              style={{ width: '100%' }}
              value={Math.round(thresholdDraft.version_diff_ratio * 100)}
              onChange={(v) => typeof v === 'number' && setThresholdDraft((d) => ({ ...d, version_diff_ratio: Math.round(v) / 100 }))}
            />

            <div>
              <div style={{ fontWeight: 500, color: color.ink }}>划线价比例下限</div>
              <div style={{ fontSize: 11, color: color.mute }}>划线价 ÷ 成交价低于此值（默认 {cleanDefaults.rrp_ratio_low} 倍）</div>
            </div>
            <InputNumber
              size="small"
              aria-label="划线价比例下限"
              data-testid="threshold-rrp-low"
              min={0.1}
              max={5}
              step={0.1}
              precision={2}
              addonAfter="倍"
              style={{ width: '100%' }}
              value={thresholdDraft.rrp_ratio_low}
              onChange={(v) => typeof v === 'number' && setThresholdDraft((d) => ({ ...d, rrp_ratio_low: v }))}
            />

            <div>
              <div style={{ fontWeight: 500, color: color.ink }}>划线价比例上限</div>
              <div style={{ fontSize: 11, color: color.mute }}>划线价 ÷ 成交价高于此值（默认 {cleanDefaults.rrp_ratio_high} 倍）</div>
            </div>
            <InputNumber
              size="small"
              aria-label="划线价比例上限"
              data-testid="threshold-rrp-high"
              min={1}
              max={20}
              step={0.1}
              precision={2}
              addonAfter="倍"
              style={{ width: '100%' }}
              value={thresholdDraft.rrp_ratio_high}
              onChange={(v) => typeof v === 'number' && setThresholdDraft((d) => ({ ...d, rrp_ratio_high: v }))}
            />
          </div>
        </div>
      </Modal>
    </AdminProvider>
  );
}
