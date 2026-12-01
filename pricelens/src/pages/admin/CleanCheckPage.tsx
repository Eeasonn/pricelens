// ============================================================
// 数据管理台 · 数据清洁（B5）：GET /api/clean-check 列表（按类型分 tab），只提示、不自动改。
// 每条：键、说明、涉及行（展开看行明细 + 迷你走势）；操作：改值（弹该行编辑）/ 删除 / 忽略（必填备注）。
// 下方「处理记录」= /api/clean-check/log。
// ============================================================
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Empty, Form, Input, InputNumber, Modal, Popconfirm, Space, Table, Tabs } from 'antd';
import { fetchCleanCheck, fetchCleanLog, queryTable, refreshPack, resolveIssue, type CleanIssue, type CleanKind, type CleanLogEntry, type TableRow } from '../../data/adminApi';
import { color, font, fontSize, selectAccent, space } from '../../theme/tokens';
import { AdminCard, StatusTag, formatInt, monoStyle, numStyle } from './adminUi';

const KINDS: { key: CleanKind; label: string }[] = [
  { key: 'outlier', label: '极值' },
  { key: 'mom', label: '环比异常' },
  { key: 'gap', label: '缺周' },
  { key: 'rrp_ratio', label: '划线价比例' },
  { key: 'single_week', label: '单周' },
];
const PAGE = 50;

/** 迷你走势：同 国家 × 平台 × 品牌 × 型号 × 配置 的周成交价(美元)，涉及行的点标出 */
function MiniTrend({ rows, mark }: { rows: TableRow[]; mark: Set<string> }) {
  const pts = rows
    .map((r) => ({ w: r['周'], v: Number(r['平台成交价(美元)']), id: r['行ID'] }))
    .filter((p) => Number.isFinite(p.v) && p.v > 0)
    .sort((a, b) => (a.w < b.w ? -1 : a.w > b.w ? 1 : 0));
  if (pts.length < 2) return <span style={{ fontSize: fontSize.caption, color: color.mute }}>同键有价周不足 2 周，无走势</span>;
  const W = 260;
  const H = 56;
  const lo = Math.min(...pts.map((p) => p.v));
  const hi = Math.max(...pts.map((p) => p.v));
  const x = (i: number): number => 6 + (i * (W - 12)) / (pts.length - 1);
  const y = (v: number): number => (hi === lo ? H / 2 : 6 + ((hi - v) * (H - 12)) / (hi - lo));
  return (
    <svg width={W} height={H} role="img" aria-label={`走势 ${pts[0].w}–${pts[pts.length - 1].w}，$${lo}–$${hi}`}>
      <polyline fill="none" stroke={color.body} strokeWidth={1.25} points={pts.map((p, i) => `${x(i)},${y(p.v)}`).join(' ')} />
      {pts.map((p, i) => (mark.has(p.id) ? <circle key={p.id} cx={x(i)} cy={y(p.v)} r={3.5} fill={color.canvas} stroke={selectAccent} strokeWidth={1.5} /> : null))}
    </svg>
  );
}

function IssueDetail({ issue }: { issue: CleanIssue }) {
  const [rows, setRows] = useState<TableRow[] | null>(null);
  const [series, setSeries] = useState<TableRow[]>([]);
  useEffect(() => {
    let alive = true;
    (async () => {
      const got: TableRow[] = [];
      for (const id of issue.rowIds) {
        const r = await queryTable('价格主表', { filters: { 行ID: id }, limit: 1 });
        if (r.rows[0]) got.push(r.rows[0]);
      }
      if (!alive) return;
      setRows(got);
      const base = got[0];
      if (base) {
        const s = await queryTable('价格主表', {
          filters: { 国家编码: base['国家编码'], 平台: base['平台'], 品牌: base['品牌'], 型号: base['型号'], 配置1: base['配置1'], 配置2: base['配置2'] },
          limit: 200,
        });
        if (alive) setSeries(s.rows);
      }
    })().catch(() => alive && setRows([]));
    return () => {
      alive = false;
    };
  }, [issue]);
  if (!issue.rowIds.length) return <span style={{ fontSize: fontSize.caption, color: color.mute }}>这类问题没有具体行（缺周 = 区间内没有价格行）</span>;
  if (!rows) return <span style={{ fontSize: fontSize.caption, color: color.mute }}>读取涉及行…</span>;
  return (
    <div style={{ display: 'flex', gap: space.lg, alignItems: 'flex-start' }}>
      <table style={{ borderCollapse: 'collapse', fontSize: fontSize.caption }}>
        <thead>
          <tr style={{ color: color.mute }}>
            {['行ID', '周', '平台', '平台成交价', '平台划线价', '币种', '平台成交价(美元)'].map((h) => (
              <th key={h} style={{ textAlign: 'left', fontWeight: 400, padding: '2px 10px 2px 0' }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r['行ID']}>
              <td style={{ ...monoStyle, padding: '2px 10px 2px 0' }}>{r['行ID']}</td>
              <td style={{ ...monoStyle, padding: '2px 10px 2px 0' }}>{r['周']}</td>
              <td style={{ padding: '2px 10px 2px 0' }}>{r['平台']}</td>
              <td className="tnum" style={{ ...numStyle, padding: '2px 10px 2px 0' }}>{r['平台成交价']}</td>
              <td className="tnum" style={{ ...numStyle, padding: '2px 10px 2px 0' }}>{r['平台划线价'] || '—'}</td>
              <td style={{ padding: '2px 10px 2px 0' }}>{r['币种']}</td>
              <td className="tnum" style={{ ...numStyle, padding: '2px 10px 2px 0' }}>{r['平台成交价(美元)']}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <MiniTrend rows={series} mark={new Set(issue.rowIds)} />
    </div>
  );
}

export default function CleanCheckPage({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [kind, setKind] = useState<CleanKind>('outlier');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ total: number; counts: Partial<Record<CleanKind, number>>; issues: CleanIssue[] } | null>(null);
  const [log, setLog] = useState<CleanLogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ issue: CleanIssue; row: TableRow } | null>(null);
  const [ignoring, setIgnoring] = useState<CleanIssue | null>(null);
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm();
  const [ignoreForm] = Form.useForm();

  const load = useCallback(async () => {
    setError(null);
    try {
      const [d, l] = await Promise.all([fetchCleanCheck(kind, (page - 1) * PAGE, PAGE), fetchCleanLog()]);
      setData(d);
      setLog([...l].reverse());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [kind, page]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (issue: CleanIssue, body: Parameters<typeof resolveIssue>[1], done: string): Promise<void> => {
    setBusy(true);
    try {
      const r = await resolveIssue(issue.id, body);
      if (body.action !== 'ignore') await refreshPack();
      message.success(`${done}${r.backupId ? `，备份编号 ${r.backupId}` : ''}`);
      setEditing(null);
      setIgnoring(null);
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const openEdit = async (issue: CleanIssue): Promise<void> => {
    const id = issue.rowIds[issue.rowIds.length - 1];
    const r = await queryTable('价格主表', { filters: { 行ID: id }, limit: 1 });
    if (!r.rows[0]) {
      message.error(`没有找到行 ${id}`);
      return;
    }
    form.setFieldsValue({ rowId: id, 平台成交价: Number(r.rows[0]['平台成交价']) || null, 平台划线价: r.rows[0]['平台划线价'] ? Number(r.rows[0]['平台划线价']) : null, note: '' });
    setEditing({ issue, row: r.rows[0] });
  };

  const tabs = useMemo(
    () =>
      KINDS.map((k) => ({
        key: k.key,
        label: (
          <span>
            {k.label} <span className="tnum" style={{ color: color.mute }}>{formatInt(data?.counts[k.key] ?? 0)}</span>
          </span>
        ),
      })),
    [data],
  );

  return (
    <div style={{ display: 'grid', gap: space.base }}>
      <AdminCard title="数据清洁" extra={<span style={{ fontSize: fontSize.caption, color: color.mute }}>只提示，不自动改；每次处理都写备份与处理记录</span>}>
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: space.md }} />}
        <Tabs
          activeKey={kind}
          onChange={(k) => {
            setKind(k as CleanKind);
            setPage(1);
          }}
          items={tabs}
          size="small"
        />
        <Table<CleanIssue>
          className="lpl-admin-table"
          size="small"
          rowKey="id"
          loading={!data}
          dataSource={data?.issues ?? []}
          expandable={{ expandedRowRender: (r) => <IssueDetail issue={r} />, rowExpandable: () => true }}
          pagination={{ current: page, pageSize: PAGE, total: data?.total ?? 0, onChange: setPage, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {formatInt(t)} 条</span> }}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这一类没有待核查的问题" /> }}
          columns={[
            { title: '类型', dataIndex: 'kindLabel', width: 96, render: (v: string) => <StatusTag tone="warn">{v}</StatusTag> },
            { title: '键', dataIndex: 'key', width: 360, render: (v: string[]) => <span style={{ fontSize: fontSize.caption }}>{v.join(' · ')}</span> },
            { title: '说明', dataIndex: 'detail', render: (v: string) => <span className="tnum" style={{ fontFamily: font.family }}>{v}</span> },
            { title: '涉及行', dataIndex: 'rowIds', width: 180, render: (v: string[]) => <span style={monoStyle}>{v.join('、') || '—'}</span> },
            ...(canEdit
              ? [
                  {
                    title: '操作',
                    key: 'op',
                    width: 176,
                    render: (_: unknown, r: CleanIssue) => (
                      <Space size={4}>
                        <Button size="small" disabled={!r.rowIds.length || busy} onClick={() => void openEdit(r)}>改值</Button>
                        <Popconfirm
                          title="删除涉及行？"
                          description={`删除 ${r.rowIds[r.rowIds.length - 1] ?? ''}（写备份，可在「备份恢复」恢复）`}
                          okText="删除"
                          cancelText="取消"
                          okButtonProps={{ danger: true }}
                          disabled={!r.rowIds.length}
                          onConfirm={() => void act(r, { action: 'delete', rowId: r.rowIds[r.rowIds.length - 1] }, '已删除')}
                        >
                          <Button size="small" danger disabled={!r.rowIds.length || busy}>删除</Button>
                        </Popconfirm>
                        <Button
                          size="small"
                          disabled={busy}
                          onClick={() => {
                            ignoreForm.resetFields();
                            setIgnoring(r);
                          }}
                        >
                          忽略
                        </Button>
                      </Space>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </AdminCard>

      <AdminCard title="处理记录">
        <Table<CleanLogEntry>
          className="lpl-admin-table"
          size="small"
          rowKey={(r, i) => `${r.问题ID}-${r.时间}-${i}`}
          dataSource={log}
          pagination={log.length > 20 ? { pageSize: 20, showSizeChanger: false } : false}
          locale={{ emptyText: '还没有处理记录' }}
          columns={[
            { title: '时间', dataIndex: '时间', width: 168, render: (v: string) => <span className="tnum">{v.replace('T', ' ')}</span> },
            { title: '操作者', dataIndex: '操作者', width: 88 },
            { title: '类型', dataIndex: '类型', width: 110 },
            { title: '动作', dataIndex: '动作', width: 64, render: (v: string) => <StatusTag>{v}</StatusTag> },
            { title: '行ID', dataIndex: '行ID', width: 100, render: (v: string) => <span style={monoStyle}>{v || '—'}</span> },
            { title: '改动', dataIndex: '改动', render: (v: string) => <span className="tnum" style={{ fontSize: fontSize.caption }}>{v || '—'}</span> },
            { title: '备注', dataIndex: '备注', width: 200 },
          ]}
        />
      </AdminCard>

      <Modal
        title="改值"
        open={!!editing}
        onCancel={() => setEditing(null)}
        okText="保存"
        cancelText="取消"
        confirmLoading={busy}
        onOk={() => {
          void form.validateFields().then((v: { rowId: string; 平台成交价: number; 平台划线价: number | null; note: string }) => {
            if (!editing) return;
            // 按数值比较（表里是「6999.0」、输入框是 6999）：没动的列不提交，处理记录只写真正的改动
            const changes: TableRow = {};
            const same = (a: number | null, raw: string | undefined): boolean => (a == null ? !(raw ?? '').trim() : Number(raw) === a);
            if (!same(v.平台成交价, editing.row['平台成交价'])) changes['平台成交价'] = String(v.平台成交价);
            if (!same(v.平台划线价, editing.row['平台划线价'])) changes['平台划线价'] = v.平台划线价 == null ? '' : String(v.平台划线价);
            if (!Object.keys(changes).length) {
              message.info('没有改动');
              return;
            }
            void act(editing.issue, { action: 'edit', rowId: v.rowId, changes, note: v.note }, '已改值');
          });
        }}
      >
        {editing && (
          <Form form={form} layout="vertical" requiredMark={false}>
            <p style={{ margin: `0 0 ${space.md}px`, fontSize: fontSize.caption, color: color.mute }}>
              {editing.row['国家编码']} · {editing.row['平台']} · {editing.row['品牌']} {editing.row['型号']} {editing.row['配置1']} · <span style={monoStyle}>{editing.row['周']}</span> · 币种 {editing.row['币种']}（美元价按汇率自动重算）
            </p>
            <Form.Item label="行" name="rowId">
              <Input disabled style={monoStyle} />
            </Form.Item>
            <Form.Item label={`平台成交价（${editing.row['币种']}）`} name="平台成交价" rules={[{ required: true, message: '请输入成交价' }]}>
              <InputNumber min={0} style={{ width: '100%', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }} aria-label="平台成交价" />
            </Form.Item>
            <Form.Item label={`平台划线价（${editing.row['币种']}，可空）`} name="平台划线价">
              <InputNumber min={0} style={{ width: '100%', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }} aria-label="平台划线价" />
            </Form.Item>
            <Form.Item label="备注（可选）" name="note">
              <Input placeholder="例如：核对页面后确认是录入多一个 0" />
            </Form.Item>
          </Form>
        )}
      </Modal>

      <Modal
        title="忽略这条问题"
        open={!!ignoring}
        onCancel={() => setIgnoring(null)}
        okText="忽略"
        cancelText="取消"
        confirmLoading={busy}
        onOk={() => {
          void ignoreForm.validateFields().then((v: { note: string }) => {
            if (ignoring) void act(ignoring, { action: 'ignore', rowId: ignoring.rowIds[0], note: v.note }, '已忽略');
          });
        }}
      >
        {ignoring && (
          <Form form={ignoreForm} layout="vertical" requiredMark={false}>
            <p style={{ margin: `0 0 ${space.md}px`, fontSize: fontSize.bodySm, color: color.body }}>{ignoring.kindLabel} · {ignoring.key.join(' · ')}</p>
            <Form.Item label="备注（必填）" name="note" rules={[{ required: true, whitespace: true, message: '忽略必须写明原因' }]}>
              <Input.TextArea rows={3} placeholder="例如：页面确认是真实大促价" />
            </Form.Item>
          </Form>
        )}
      </Modal>
    </div>
  );
}
