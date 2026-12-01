// ============================================================
// 数据管理台 · 大促档期（B2）：大促表可编辑。国家（中文名）、促销名、开始、结束（DatePicker）、
// 关联平台（多选，选项 = 该国平台）。保存同对标表：批量提交 → 重取数据包 → 价格走势档期带立即反映。
// 风格同 2026-12-02 管理台整改：AdminProvider（filterBarTheme）、size="small"、国家中文名、
// 行ID 不作为列内容（12-02 Eason）。
// ============================================================
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, DatePicker, Input, Select, Space, Table, Tooltip } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { dimChannel } from '../../data';
import { fetchAllRows, type TableRow } from '../../data/adminApi';
import { color, space } from '../../theme/tokens';
import { AdminCard, AdminProvider, DirtyBar, StatusTag, adminFont, countryNameOf, countryOptions, dirtyRowClass, errorRowClass } from './adminUi';
import { platformsOf } from './productOptions';
import { rowKeyOf, useDraftRows } from './useDraftRows';

const PLAT_SEP = '、';

export default function PromoPage({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [country, setCountry] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const draft = useDraftRows('大促表');
  const co = useMemo(() => new Map(countryOptions().map((o, i) => [o.value, i])), []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('大促表');
      draft.setBase([...r.rows].sort((a, b) => (co.get(a['国家']) ?? 1e9) - (co.get(b['国家']) ?? 1e9) || (a['开始'] < b['开始'] ? -1 : a['开始'] > b['开始'] ? 1 : 0)));
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const countries = useMemo(() => countryOptions(), []);
  const shown = useMemo(() => (country ? draft.rows.filter((r) => r['国家'] === country) : draft.rows), [draft.rows, country]);

  const onSave = async (): Promise<void> => {
    const r = await draft.save(`管理台-大促表（${draft.count} 处）`);
    if (r.ok) {
      message.success(`已保存，备份编号 ${r.backupId ?? '—'}；价格走势的档期带已刷新`);
      await load();
    }
  };
  const addRow = (): void => {
    const cc = country || countries[0]?.value || '';
    draft.add({ 国家: cc, 促销名: '', 开始: '', 结束: '', 关联平台: '' });
  };

  const statusOf = (r: TableRow) => {
    const k = rowKeyOf(r);
    const res = draft.results.get(k);
    if (res?.status === 'error') return <Tooltip title={res.reasons.join('；')}><StatusTag tone="error">错误</StatusTag></Tooltip>;
    if (k.startsWith('__new_')) return <StatusTag tone="new">新增</StatusTag>;
    if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">未保存</StatusTag>;
    return null;
  };

  const dateCell = (r: TableRow, col: '开始' | '结束') =>
    canEdit ? (
      <DatePicker
        size="small"
        value={r[col] ? dayjs(r[col]) : null}
        onChange={(d) => draft.edit(rowKeyOf(r), { [col]: d ? d.format('YYYY-MM-DD') : '' })}
        aria-label={col}
        style={{ width: 128 }}
        allowClear={false}
      />
    ) : (
      <span className="tnum">{r[col]}</span>
    );

  return (
    <AdminProvider>
      <AdminCard
        title="大促档期"
        extra={
          <Space size={space.sm}>
            <Select
              size="small"
              value={country}
              onChange={setCountry}
              style={{ width: 160 }}
              aria-label="国家筛选"
              options={[{ value: '', label: '全部国家' }, ...countries]}
              showSearch
              optionFilterProp="label"
            />
            {canEdit && (
              <Button size="small" icon={<PlusOutlined />} onClick={addRow}>
                新增档期
              </Button>
            )}
          </Space>
        }
      >
        {canEdit && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
        {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
        {loadError && <Alert type="error" showIcon message={`大促表读取失败：${loadError}`} style={{ marginBottom: space.md }} />}
        <Table<TableRow>
          className="lpl-admin-table"
          size="small"
          loading={loading}
          rowKey={rowKeyOf}
          dataSource={shown}
          pagination={{ defaultPageSize: 100, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {t} 行</span> }}
          rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
          locale={{ emptyText: country ? '该国没有大促档期' : '大促表为空' }}
          columns={[
            {
              title: '国家',
              dataIndex: '国家',
              width: 120,
              render: (v: string, r) =>
                canEdit ? (
                  <Select
                    size="small"
                    value={v}
                    options={countries}
                    onChange={(cc) => draft.edit(rowKeyOf(r), { 国家: cc, 关联平台: '' })}
                    style={{ width: 120 }}
                    aria-label="国家"
                    showSearch
                    optionFilterProp="label"
                  />
                ) : (
                  countryNameOf(v)
                ),
            },
            {
              title: '促销名',
              dataIndex: '促销名',
              width: 200,
              render: (v: string, r) => (canEdit ? <Input size="small" value={v} onChange={(e) => draft.edit(rowKeyOf(r), { 促销名: e.target.value })} aria-label="促销名" /> : v),
            },
            { title: '开始', dataIndex: '开始', width: 144, render: (_: string, r) => dateCell(r, '开始') },
            { title: '结束', dataIndex: '结束', width: 144, render: (_: string, r) => dateCell(r, '结束') },
            {
              title: '关联平台',
              dataIndex: '关联平台',
              render: (v: string, r) => {
                const list = (v || '').split(PLAT_SEP).map((x) => x.trim()).filter(Boolean);
                if (!canEdit) return list.join('、') || '全部平台';
                const opts = [...new Set([...platformsOf(r['国家'], dimChannel), ...list])].map((p) => ({ value: p, label: p }));
                return (
                  <Select
                    size="small"
                    mode="multiple"
                    value={list}
                    options={opts}
                    placeholder="不选 = 全部平台"
                    onChange={(vals: string[]) => draft.edit(rowKeyOf(r), { 关联平台: vals.join(PLAT_SEP) })}
                    style={{ width: '100%', minWidth: 200 }}
                    aria-label="关联平台"
                  />
                );
              },
            },
            { title: '状态', key: 'st', width: 76, render: (_: unknown, r) => statusOf(r) },
            ...(canEdit
              ? [
                  {
                    title: '操作',
                    key: 'op',
                    width: 60,
                    render: (_: unknown, r: TableRow) => <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="删除" onClick={() => draft.remove(rowKeyOf(r))} />,
                  },
                ]
              : []),
          ]}
        />
        <p style={{ margin: `${space.sm}px 0 0`, fontSize: adminFont.note, color: color.mute }}>
          价格走势的档期带读这张表；保存后立即刷新。
        </p>
      </AdminCard>
    </AdminProvider>
  );
}
