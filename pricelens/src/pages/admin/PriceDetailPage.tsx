// ============================================================
// 数据管理台 · 价格明细（B3）：价格主表浏览与编辑。
// 筛选（国家、产业、品牌、型号（随品牌联动）、周区间、平台）+ 全文搜索 + 列排序 + 服务端分页（每页 100）。
// 单元格双击编辑 → 行进入「待保存」；保存走 /api/tables/价格主表/rows，逐行校验结果回显在行上。
// 删除二次确认；「+ 新增一行」可从当前选中行复制。筛选条件透传给「导入导出」页的筛选导出；
// 2026-12-01（Eason：价格明细要支持直接导出）：服务器模式下页内直接「导出当前筛选」（Excel，走同一导出接口）。
// ============================================================
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Input, InputNumber, Popconfirm, Select, Space, Table, Tooltip } from 'antd';
import { CopyOutlined, DeleteOutlined, DownloadOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import type { SorterResult } from 'antd/es/table/interface';
import { dimChannel, dimRegion, dimTime } from '../../data';
import { exportUrl, queryTable, type QueryParams, type TableRow } from '../../data/adminApi';
import { isStaticReadOnly } from '../../access/role';
import { color, font, fontSize, space } from '../../theme/tokens';
import { AdminCard, DirtyBar, StatusTag, dirtyRowClass, errorRowClass, monoStyle, numStyle } from './adminUi';
import { productOptionsFor } from './productOptions';
import { rowKeyOf, useDraftRows } from './useDraftRows';

const PAGE = 100;
const INDUSTRIES = ['手机', '平板', '穿戴', '音频', 'IoT', 'PC'];
const NUM_COLS = new Set(['平台成交价', '平台划线价', '平台成交价(美元)', '平台划线价(美元)', '汇率(本币/美元)']);
const EDITABLE = ['周', '采集日期', '国家编码', '产业', '品牌', '型号', '配置1', '配置2', '网络制式', '材质', '平台', '平台成交价', '平台划线价', '汇率(本币/美元)', '是否套装', '促销权益', '链接'];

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

/** 筛选条件 → 查询参数（导出页「只导出当前筛选结果」透传同一份） */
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

function EditableCell({ value, col, onCommit }: { value: string; col: string; onCommit: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const isNum = NUM_COLS.has(col);
  if (!editing) {
    return (
      <div
        onDoubleClick={() => setEditing(true)}
        onKeyDown={(e) => e.key === 'Enter' && setEditing(true)}
        tabIndex={0}
        role="button"
        aria-label={`${col}：${value || '空'}，回车或双击编辑`}
        className={isNum ? 'tnum' : undefined}
        style={{ ...(isNum ? numStyle : {}), minHeight: 20, cursor: 'text', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        title={value}
      >
        {value || <span style={{ color: color.hairlineStrong }}>—</span>}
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

export default function PriceDetailPage({ canEdit, filters, onFiltersChange }: { canEdit: boolean; filters: PriceFilters; onFiltersChange: (f: PriceFilters) => void }) {
  const { message } = App.useApp();
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [sort, setSort] = useState<{ col?: string; desc?: boolean }>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [qInput, setQInput] = useState(filters.q ?? '');
  const draft = useDraftRows('价格主表');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await queryTable('价格主表', { ...priceQueryOf(filters), sort: sort.col, desc: sort.desc, offset: (page - 1) * PAGE, limit: PAGE });
      setTotal(r.total);
      draft.setBase(r.rows);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, sort, page]);
  useEffect(() => {
    void load();
  }, [load]);

  const set = (patch: Partial<PriceFilters>): void => {
    if (draft.count > 0 && !window.confirm(`有 ${draft.count} 处未保存的修改，换筛选后将丢失。确定继续？`)) return;
    setPage(1);
    onFiltersChange({ ...filters, ...patch });
  };

  const countries = useMemo(() => [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort).map((r) => ({ value: r.country_code, label: `${r.country_code} · ${r.country_name}` })), []);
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
      await load();
    }
  };

  const addRow = (): void => {
    const src = selectedKey ? draft.rows.find((r) => rowKeyOf(r) === selectedKey) : null;
    const blank: TableRow = Object.fromEntries(Object.keys(draft.rows[0] ?? { 行ID: '' }).map((k) => [k, '']));
    const k = draft.add(src ? { ...src, 平台成交价: '', '平台成交价(美元)': '', '平台划线价(美元)': '' } : { ...blank, 采集批次: '1', 是否套装: '否' }, src ? rowKeyOf(src) : undefined);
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

  const col = (name: string, width: number, opts: { num?: boolean; mono?: boolean } = {}) => ({
    title: name,
    dataIndex: name,
    key: name,
    width,
    sorter: true,
    sortOrder: sort.col === name ? (sort.desc ? ('descend' as const) : ('ascend' as const)) : null,
    align: opts.num ? ('right' as const) : undefined,
    ellipsis: !canEdit,
    render: (v: string, r: TableRow) =>
      canEdit && EDITABLE.includes(name) ? (
        <EditableCell value={v ?? ''} col={name} onCommit={(nv) => draft.edit(rowKeyOf(r), { [name]: nv })} />
      ) : opts.num ? (
        <span className="tnum" style={numStyle}>{v}</span>
      ) : opts.mono ? (
        <span style={monoStyle}>{v}</span>
      ) : (
        <span title={v}>{v}</span>
      ),
  });

  const errorsShown = [...draft.results.values()].filter((r) => r.status === 'error');

  return (
    <AdminCard title="价格明细">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: space.sm, marginBottom: space.md, alignItems: 'center' }}>
        <Select allowClear placeholder="国家" value={filters.国家编码} onChange={(v) => set({ 国家编码: v, 平台: undefined, 品牌: undefined, 型号: undefined })} options={countries} style={{ width: 150 }} showSearch optionFilterProp="label" aria-label="国家" />
        <Select allowClear placeholder="产业" value={filters.产业} onChange={(v) => set({ 产业: v })} options={INDUSTRIES.map((x) => ({ value: x, label: x }))} style={{ width: 96 }} aria-label="产业" />
        <Select allowClear placeholder="品牌" value={filters.品牌} onChange={(v) => set({ 品牌: v, 型号: undefined })} options={brandOpts.map((b) => ({ value: b.value, label: b.label }))} style={{ width: 140 }} showSearch aria-label="品牌" />
        <Select allowClear placeholder={filters.品牌 ? '型号' : '型号（先选品牌）'} disabled={!filters.品牌} value={filters.型号} onChange={(v) => set({ 型号: v })} options={modelOpts.map((m) => ({ value: m.value, label: m.label }))} style={{ width: 200 }} showSearch aria-label="型号" />
        <Select allowClear placeholder="起始周" value={filters.weekFrom} onChange={(v) => set({ weekFrom: v })} options={weeks} style={{ width: 112 }} aria-label="起始周" />
        <span style={{ color: color.mute }}>–</span>
        <Select allowClear placeholder="结束周" value={filters.weekTo} onChange={(v) => set({ weekTo: v })} options={weeks} style={{ width: 112 }} aria-label="结束周" />
        <Select allowClear placeholder="平台" value={filters.平台} onChange={(v) => set({ 平台: v })} options={platformOpts} style={{ width: 140 }} showSearch aria-label="平台" />
        <Input
          allowClear
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="全文搜索（任一列包含）"
          value={qInput}
          onChange={(e) => {
            setQInput(e.target.value);
            if (!e.target.value) set({ q: undefined });
          }}
          onPressEnter={() => set({ q: qInput || undefined })}
          style={{ width: 220 }}
          aria-label="全文搜索"
        />
        <span style={{ flex: 1 }} />
        {!isStaticReadOnly() && (
          <Tooltip title="按当前筛选条件导出价格主表（Excel）；不带筛选 = 整表">
            <Button icon={<DownloadOutlined />} href={exportUrl('价格主表', 'xlsx', priceQueryOf(filters))} data-testid="export-price-filtered">
              导出当前筛选
            </Button>
          </Tooltip>
        )}
        {canEdit && (
          <Space size={space.xs}>
            <Button icon={selectedKey ? <CopyOutlined /> : <PlusOutlined />} onClick={addRow}>
              {selectedKey ? '+ 新增一行（复制选中行）' : '+ 新增一行'}
            </Button>
          </Space>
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
      <Table<TableRow>
        className="lpl-admin-table"
        size="small"
        loading={loading}
        rowKey={rowKeyOf}
        dataSource={draft.rows}
        scroll={{ x: 2100, y: 560 }}
        rowSelection={canEdit ? { type: 'radio', selectedRowKeys: selectedKey ? [selectedKey] : [], onChange: (keys) => setSelectedKey((keys[0] as string) ?? null), columnWidth: 32 } : undefined}
        rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
        onChange={(pg, _f, sorter) => {
          const s = sorter as SorterResult<TableRow>;
          const nextSort = s.order ? { col: String(s.columnKey ?? s.field), desc: s.order === 'descend' } : {};
          if ((nextSort.col !== sort.col || nextSort.desc !== sort.desc || pg.current !== page) && draft.count > 0 && !window.confirm(`有 ${draft.count} 处未保存的修改，翻页 / 排序后将丢失。确定继续？`)) return;
          setSort(nextSort);
          setPage(pg.current ?? 1);
        }}
        pagination={{ current: page, pageSize: PAGE, total, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {t.toLocaleString('en-US')} 行 · 每页 {PAGE}</span> }}
        locale={{ emptyText: '没有符合筛选条件的价格行' }}
        columns={[
          { title: '行ID', dataIndex: '行ID', key: '行ID', width: 96, fixed: 'left', sorter: true, sortOrder: sort.col === '行ID' ? (sort.desc ? 'descend' : 'ascend') : null, render: (v: string) => <span style={monoStyle}>{v || '（新）'}</span> },
          { title: '状态', key: 'st', width: 76, fixed: 'left', render: (_: unknown, r) => statusOf(r) },
          col('周', 88), // 周次是可见内容：界面字体（行ID 才用等宽）
          col('采集日期', 104),
          col('国家编码', 72),
          col('产业', 64),
          col('品牌', 100),
          col('型号', 180),
          col('配置1', 100),
          col('配置2', 80),
          col('网络制式', 80),
          col('材质', 88),
          col('平台', 110),
          col('平台成交价', 104, { num: true }),
          col('平台划线价', 104, { num: true }),
          col('币种', 56),
          col('汇率(本币/美元)', 112, { num: true }),
          col('平台成交价(美元)', 120, { num: true }),
          col('是否套装', 72),
          col('促销权益', 200),
          col('链接', 200),
          ...(canEdit
            ? [
                {
                  title: '操作',
                  key: 'op',
                  width: 56,
                  fixed: 'right' as const,
                  render: (_: unknown, r: TableRow) => (
                    <Popconfirm title="删除这一行？" description="保存后才会真正删除；保存前可「放弃」恢复。" okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => draft.remove(rowKeyOf(r))}>
                      <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="删除" />
                    </Popconfirm>
                  ),
                },
              ]
            : []),
        ]}
      />
      <p style={{ margin: `${space.sm}px 0 0`, fontSize: fontSize.caption, color: color.mute }}>
        双击单元格编辑（回车确认、Esc 取消）。改本币价或汇率不改美元价时，保存时美元价按「价格 ÷ 汇率」自动重算。
      </p>
    </AdminCard>
  );
}
