// ============================================================
// 当周候选对比与采信弹层（REQ-13 / REQ-03 / REQ-08 / REQ-10）：
// 展示同一 周 × 国家 × 平台 × 型号 × 配置 × 网络制式 × 材质 下全部候选行，
// 按 (采集日期, 颜色, 店铺, 版本说明, 行ID) 排号对比（不依赖「版本」列），
// 支持原子采信/取消采信、单候选编辑（颜色/店铺/价格/划线价/版本说明/兜底版本序号）、
// 删除单候选与删除整组。所有视觉取自 tokens.ts 与 adminUi.tsx。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Dropdown, Input, InputNumber, Modal, Popconfirm, Space, Table, Tooltip } from 'antd';
import { DeleteOutlined, DownOutlined, EditOutlined, PictureOutlined } from '@ant-design/icons';
import {
  apiErrorText,
  queryTable,
  refreshNote,
  refreshPack,
  writeRows,
  type TableRow,
} from '../../data/adminApi';
import { safeHttpUrl } from '../../dataModel/safeUrl';
import { brandLabelOf } from '../../components/BrandMark';
import { confirmCancelDefaults } from '../../components/confirmAction';
import { color, font, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { canRestoreBackups } from '../../access/role';
import { ExtLink, StatusTag, adminFont, countryNameOf, numStyle, weekLabel } from './adminUi';
import { candidatesAtWeek, refPriceUsdForRow, type CandidateComparisonItem } from './priceReference';
import { rowKeyOf } from './useDraftRows';

const fmtMoney = (v: number | null): string => (v == null ? '—' : Math.round(v).toLocaleString('en-US'));
const fmtPct = (v: number | null): string => {
  if (v == null) return '—';
  if (Math.abs(v) < 0.05) return '0%';
  return `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;
};

/** 候选组（周 × 国家 × 平台 × 品牌 × 型号 × 配置1-5）精确筛选 */
export const candidateGroupFiltersOf = (r: TableRow): Record<string, string> => {
  const f: Record<string, string> = {
    周: r['周'] ?? '',
    国家编码: r['国家编码'] ?? '',
    产业: r['产业'] ?? '',
    品牌: r['品牌'] ?? '',
    型号: r['型号'] ?? '',
    平台: r['平台'] ?? '',
  };
  for (const c of ['配置1', '配置2', '配置3', '配置4', '配置5']) f[c] = r[c] ?? '';
  return f;
};

const exactMatch = (rows: TableRow[], filters: Record<string, string>): TableRow[] =>
  rows.filter((r) => Object.entries(filters).every(([k, v]) => (r[k] ?? '') === v));

const parseOptionalNum = (raw: string): number | null => {
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

export interface CandidateModalProps {
  base: TableRow;
  canEdit: boolean;
  onClose: () => void;
  onDone: () => void;
}

export default function CandidateModal({ base, canEdit, onClose, onDone }: CandidateModalProps) {
  const { message, modal } = App.useApp();
  const [rows, setRows] = useState<TableRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  // 当前正在编辑的候选行
  const [editingRow, setEditingRow] = useState<TableRow | null>(null);
  const [editColor, setEditColor] = useState('');
  const [editStore, setEditStore] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editRrp, setEditRrp] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editVer, setEditVer] = useState('1');

  const groupFilters = useMemo(() => candidateGroupFiltersOf(base), [base]);

  const reload = useCallback(() => setReloadSeq((n) => n + 1), []);

  useEffect(() => {
    let alive = true;
    setError(null);
    (async () => {
      try {
        const res = await queryTable('价格主表', { filters: groupFilters, limit: 5000 });
        if (alive) setRows(exactMatch(res.rows, groupFilters));
      } catch (e) {
        if (alive) {
          setRows(null);
          setError(apiErrorText(e));
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [groupFilters, reloadSeq]);

  const items: CandidateComparisonItem[] = useMemo(() => {
    if (!rows) return [];
    return candidatesAtWeek(rows, base['平台'] ?? '', base['周'] ?? '', { refPriceUsd: refPriceUsdForRow(base) });
  }, [rows, base]);

  const pickedItem = useMemo(() => items.find((x) => x.isPicked) ?? null, [items]);
  const allBundles = useMemo(() => items.length > 0 && items.every((x) => x.bundle), [items]);
  const ccy = base['币种'] || '本币';

  const startEdit = (row: TableRow): void => {
    setEditingRow(row);
    setEditColor(row['颜色'] ?? '');
    setEditStore(row['店铺'] ?? '');
    setEditPrice(row['平台成交价'] ?? '');
    setEditRrp(row['平台划线价'] ?? '');
    setEditNote(row['版本说明'] ?? '');
    setEditVer((row['版本'] ?? '').trim() || '1');
  };

  const afterWrite = async (text: string, closeAfter = false): Promise<void> => {
    const r = await refreshPack();
    message.success(`${text}${refreshNote(r)}`);
    onDone();
    if (closeAfter) {
      onClose();
    } else {
      reload();
    }
  };

  /** 原子采信 / 取消采信：采信时同批清掉同组其它已采信行（REQ-08 / REQ-10） */
  const toggleTrust = async (item: CandidateComparisonItem): Promise<void> => {
    if (!rows || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      if (item.trusted) {
        await writeRows('价格主表', [{ ...item.row, 采信: '' }], [], `取消采信-${item.rowId}`);
        await afterWrite(`已取消采信候选 #${item.ordinal}`);
      } else {
        const cleared = rows
          .filter((r) => rowKeyOf(r) !== rowKeyOf(item.row) && (r['采信'] || '').trim() === '是')
          .map((r) => ({ ...r, 采信: '' }));
        await writeRows('价格主表', [{ ...item.row, 采信: '是' }, ...cleared], [], `采信-${item.rowId}`);
        await afterWrite(`已采信候选 #${item.ordinal}（前台将以此候选作为该周取价）`);
      }
    } catch (e) {
      message.error(apiErrorText(e));
      reload();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const saveEdit = async (): Promise<void> => {
    if (!editingRow || busyRef.current) return;
    if (!editPrice.trim()) {
      message.warning('平台成交价不能为空（如需移除该候选，请使用删除候选）');
      return;
    }
    const changes: TableRow = {};
    if (editColor.trim() !== (editingRow['颜色'] ?? '').trim()) changes['颜色'] = editColor.trim();
    if (editStore.trim() !== (editingRow['店铺'] ?? '').trim()) changes['店铺'] = editStore.trim();
    if (editPrice.trim() !== (editingRow['平台成交价'] ?? '').trim()) changes['平台成交价'] = editPrice.trim();
    if (editRrp.trim() !== (editingRow['平台划线价'] ?? '').trim()) changes['平台划线价'] = editRrp.trim();
    if (editNote !== (editingRow['版本说明'] ?? '')) changes['版本说明'] = editNote;
    if ((editVer.trim() || '1') !== ((editingRow['版本'] ?? '').trim() || '1')) changes['版本'] = editVer.trim() || '1';
    if (!Object.keys(changes).length) {
      message.info('没有改动');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      await writeRows('价格主表', [{ ...editingRow, ...changes }], [], `编辑候选-${editingRow['行ID']}`);
      setEditingRow(null);
      await afterWrite('已保存候选修改');
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const deleteSingle = async (item: CandidateComparisonItem): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await writeRows('价格主表', [], [item.rowId], `删除候选-${item.rowId}`);
      if (editingRow && rowKeyOf(editingRow) === rowKeyOf(item.row)) setEditingRow(null);
      const isLast = (rows?.length ?? 0) <= 1;
      await afterWrite(`已删除候选 #${item.ordinal}`, isLast);
    } catch (e) {
      message.error(apiErrorText(e));
      reload();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const restoreNote = canRestoreBackups() ? '写前自动备份，可从「备份恢复」找回。' : '写前服务器会自动备份。';

  const deleteGroup = (): void => {
    if (!rows?.length || busyRef.current) return;
    const ids = rows.map((r) => r['行ID']).filter(Boolean);
    modal.confirm({
      ...confirmCancelDefaults,
      title: '删除整组候选？',
      content: (
        <span style={{ fontSize: adminFont.body }}>
          将删除 {brandLabelOf(base['品牌'])} {base['型号']} · {base['平台']} · 周 <span className="tnum">{weekLabel(base['周'])}</span> 的全部{' '}
          <b className="tnum">{ids.length}</b> 条候选行。{restoreNote}
        </span>
      ),
      okText: '删除整组',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
          await writeRows('价格主表', [], ids, `删除整组候选-${base['行ID']}`);
          await afterWrite(`已删除整组 ${ids.length} 条候选`, true);
        } catch (e) {
          message.error(apiErrorText(e));
        } finally {
          busyRef.current = false;
          setBusy(false);
        }
      },
    });
  };

  const contextSummary = [
    countryNameOf(base['国家编码']),
    base['平台'],
    `${brandLabelOf(base['品牌'])} ${base['型号']}`.trim(),
    [base['配置1'], base['配置2'], base['配置3'], base['配置4'], base['配置5']].filter(Boolean).join(' · '),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Modal
      title="当周候选对比与采信"
      open
      zIndex={1060}
      closable={!busy}
      maskClosable={!busy}
      keyboard={!busy}
      onCancel={() => {
        if (!busy && !busyRef.current) onClose();
      }}
      width={1120}
      destroyOnHidden
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            {canEdit && rows && rows.length > 0 && (
              <Dropdown
                trigger={['click']}
                menu={{
                  items: [
                    {
                      key: 'delete-group',
                      label: <span data-testid="delete-candidate-group">删除整组（{rows.length} 条）</span>,
                      danger: true,
                      onClick: deleteGroup,
                    },
                  ],
                }}
              >
                <Button size="small" type="text" disabled={busy} data-testid="candidate-modal-more">
                  更多 <DownOutlined style={{ fontSize: 10 }} />
                </Button>
              </Dropdown>
            )}
          </div>
          <Button
            size="small"
            disabled={busy}
            onClick={() => {
              if (!busy && !busyRef.current) onClose();
            }}
          >
            关闭
          </Button>
        </div>
      }
    >
      <p style={{ margin: `0 0 ${space.sm}px`, fontSize: adminFont.note, color: color.mute }}>
        {contextSummary} · 周 <span className="tnum">{weekLabel(base['周'])}</span>
      </p>

      {/* 当前取价候选摘要条 */}
      {!error && rows && (
        <div
          data-testid="candidate-picked-summary"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: space.sm,
            padding: `${space.xs + 2}px ${space.md}px`,
            marginBottom: space.sm,
            background: pickedItem ? selectSoft : color.canvasSoft2,
            border: `1px solid ${color.hairline}`,
            borderRadius: radius.control,
            fontSize: adminFont.body,
            color: pickedItem ? selectSoftInk : color.body,
          }}
        >
          {pickedItem ? (
            <>
              <span style={{ fontWeight: 600 }}>当前取价：</span>
              <span className="tnum" style={{ fontWeight: 600 }}>
                #{pickedItem.ordinal} · {fmtMoney(pickedItem.price)} {ccy}
              </span>
              <span style={{ color: color.body }}>
                {[pickedItem.color, pickedItem.store, pickedItem.crawledAt].filter(Boolean).join(' · ') || '无颜色/店铺标注'}
              </span>
              <StatusTag tone={pickedItem.trusted ? 'ok' : 'neutral'}>
                {pickedItem.trusted ? '人工采信' : '规则自动最低价'}
              </StatusTag>
              {allBundles && <span style={{ fontSize: adminFont.note, color: color.warningInk }}>当周均为套装，按最低套装价取价</span>}
              {items.length === 1 && <span style={{ fontSize: adminFont.note, color: color.mute }}>当周该平台仅此 1 条候选</span>}
            </>
          ) : (
            <span>当周无有效取价候选（均缺价或被超低价守卫过滤）</span>
          )}
        </div>
      )}

      {error && (
        <Alert
          type="error"
          showIcon
          message={`同组候选读取失败：${error}`}
          action={
            <Button size="small" onClick={reload}>
              重试
            </Button>
          }
          style={{ marginBottom: space.sm }}
        />
      )}

      <Table<CandidateComparisonItem>
        className="lpl-admin-table lpl-admin-price-table"
        size="small"
        rowKey={(x) => x.rowId || String(x.ordinal)}
        loading={!rows && !error}
        dataSource={items}
        pagination={false}
        scroll={{ x: 1068, y: 360 }}
        locale={{ emptyText: error ? '同组候选没有读出来' : '当周暂无候选行' }}
        onRow={(x) => ({
          style: x.isPicked ? { background: selectSoft } : undefined,
        })}
        columns={[
          {
            title: '#',
            dataIndex: 'ordinal',
            width: 38,
            render: (v: number, x) => (
              <span className="tnum" title={x.rowId ? `行ID：${x.rowId} · 序号：${x.version}` : undefined} style={{ color: x.isPicked ? color.body : color.mute }}>
                #{v}
              </span>
            ),
          },
          {
            title: '颜色',
            dataIndex: 'color',
            width: 98,
            ellipsis: true,
            render: (v: string) => <span title={v}>{v || <span style={{ color: color.hairlineStrong }}>—</span>}</span>,
          },
          {
            title: '店铺',
            dataIndex: 'store',
            width: 156,
            ellipsis: true,
            render: (v: string) => <span title={v}>{v || <span style={{ color: color.hairlineStrong }}>—</span>}</span>,
          },
          {
            title: '采集日期',
            dataIndex: 'crawledAt',
            width: 108,
            render: (v: string) => <span className="tnum" style={{ whiteSpace: 'nowrap' }}>{v || '—'}</span>,
          },
          {
            title: `成交价（${ccy}）`,
            dataIndex: 'price',
            width: 108,
            align: 'right',
            render: (v: number | null, x) => (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', lineHeight: 1.25 }}>
                <span className="tnum" style={{ ...numStyle, fontWeight: x.isPicked ? 600 : 400, color: color.ink }}>
                  {fmtMoney(v)}
                </span>
                {!x.isPicked && x.diffFromPickedPct != null && (
                  <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute, whiteSpace: 'nowrap' }}>
                    较取价 {fmtPct(x.diffFromPickedPct)}
                  </span>
                )}
              </div>
            ),
          },
          {
            title: '划线价',
            dataIndex: 'rrp',
            width: 76,
            align: 'right',
            render: (v: number | null) => <span className="tnum" style={numStyle}>{fmtMoney(v)}</span>,
          },
          {
            title: '类型',
            dataIndex: 'bundle',
            width: 54,
            render: (b: boolean) => (b ? <StatusTag tone="warn">套装</StatusTag> : <span style={{ color: color.body }}>裸机</span>),
          },
          {
            title: '说明',
            dataIndex: 'note',
            width: 86,
            ellipsis: true,
            render: (v: string) => <span title={v}>{v || <span style={{ color: color.hairlineStrong }}>—</span>}</span>,
          },
          {
            title: '证据',
            key: 'evidence',
            width: 94,
            render: (_: unknown, x) => {
              const hasUrl = Boolean(safeHttpUrl(x.url));
              const hasShot = Boolean(x.screenshot);
              if (!hasUrl && !hasShot) return <span style={{ color: color.hairlineStrong }}>—</span>;
              return (
                <Space size={6} style={{ whiteSpace: 'nowrap' }}>
                  {hasUrl && <ExtLink href={x.url} style={x.isPicked ? { color: selectSoftInk } : undefined}>链接</ExtLink>}
                  {hasShot && (
                    <Tooltip title={`截图：${x.screenshot}`}>
                      <span style={{ color: x.isPicked ? color.body : color.mute, fontSize: adminFont.note, display: 'inline-flex', alignItems: 'center', gap: 2, whiteSpace: 'nowrap' }}>
                        <PictureOutlined aria-hidden />
                        截图
                      </span>
                    </Tooltip>
                  )}
                </Space>
              );
            },
          },
          {
            title: '状态',
            key: 'status',
            width: 128,
            render: (_: unknown, x) => (
              <Space size={4} wrap>
                {x.isPicked && <StatusTag tone="new">取价中</StatusTag>}
                {x.trusted && <StatusTag tone="ok">已采信</StatusTag>}
                {x.isImplausiblyLow && <StatusTag tone="warn">超低脏价已排除</StatusTag>}
                {!x.isPicked && !x.trusted && !x.isImplausiblyLow && <span style={{ color: color.hairlineStrong }}>—</span>}
              </Space>
            ),
          },
          ...(canEdit
            ? [
                {
                  title: '操作',
                  key: 'op',
                  width: 158,
                  fixed: 'right' as const,
                  render: (_: unknown, x: CandidateComparisonItem) => (
                    <Space size={4}>
                      <Button
                        size="small"
                        type={x.trusted ? 'default' : 'primary'}
                        disabled={busy}
                        aria-label={x.trusted ? '取消采信此候选' : '采信此候选'}
                        data-testid="trust-candidate"
                        onClick={() => void toggleTrust(x)}
                      >
                        {x.trusted ? '取消采信' : '采信此候选'}
                      </Button>
                      <Tooltip title="编辑此候选">
                        <Button
                          size="small"
                          type="text"
                          icon={<EditOutlined />}
                          aria-label={`编辑候选 #${x.ordinal}`}
                          disabled={busy}
                          onClick={() => startEdit(x.row)}
                        />
                      </Tooltip>
                      <Popconfirm
                        title={x.trusted ? '删除已采信的候选？' : '删除此候选？'}
                        description={
                          x.trusted
                            ? `删除后该周前台取价将回退为剩余候选的规则最低价；${restoreNote}`
                            : restoreNote
                        }
                        okText="删除"
                        cancelText="取消"
                        okButtonProps={{ danger: true }}
                        onConfirm={() => void deleteSingle(x)}
                      >
                        <Button
                          size="small"
                          type="text"
                          className="lpl-admin-quiet-danger"
                          icon={<DeleteOutlined />}
                          aria-label={`删除候选 #${x.ordinal}`}
                          disabled={busy}
                        />
                      </Popconfirm>
                    </Space>
                  ),
                },
              ]
            : []),
        ]}
      />

      {/* 单候选就地编辑条（点击某行「编辑」后展开） */}
      {canEdit && editingRow && (
        <div
          data-testid="candidate-edit-panel"
          style={{
            marginTop: space.md,
            padding: space.md,
            background: color.canvasSoft2,
            border: `1px solid ${color.hairline}`,
            borderRadius: radius.control,
          }}
        >
          <p style={{ margin: `0 0 ${space.sm}px`, fontSize: adminFont.note, color: color.body }}>
            编辑所选候选（{editingRow['采集日期'] || '无日期'} · {[editingRow['颜色'], editingRow['店铺']].filter(Boolean).join(' / ') || '无颜色店铺'}）；保存后立即生效并写备份。
          </p>
          <Space wrap size={space.sm} align="end">
            <label style={{ fontSize: adminFont.note, color: color.body }}>
              颜色
              <Input size="small" value={editColor} onChange={(e) => setEditColor(e.target.value)} placeholder="如 Obsidian Black" style={{ width: 136, display: 'block' }} aria-label="候选颜色" />
            </label>
            <label style={{ fontSize: adminFont.note, color: color.body }}>
              店铺
              <Input size="small" value={editStore} onChange={(e) => setEditStore(e.target.value)} placeholder="如 Amazon.sa" style={{ width: 148, display: 'block' }} aria-label="候选店铺" />
            </label>
            <label style={{ fontSize: adminFont.note, color: color.body }}>
              成交价（{ccy}）
              <InputNumber
                size="small"
                min={0}
                value={parseOptionalNum(editPrice)}
                onChange={(n) => setEditPrice(n == null ? '' : String(n))}
                style={{ width: 108, display: 'block', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
                aria-label="候选成交价"
              />
            </label>
            <label style={{ fontSize: adminFont.note, color: color.body }}>
              划线价（{ccy}）
              <InputNumber
                size="small"
                min={0}
                value={parseOptionalNum(editRrp)}
                onChange={(n) => setEditRrp(n == null ? '' : String(n))}
                style={{ width: 108, display: 'block', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
                aria-label="候选划线价"
              />
            </label>
            <label style={{ fontSize: adminFont.note, color: color.body }}>
              说明
              <Input size="small" value={editNote} onChange={(e) => setEditNote(e.target.value)} placeholder="备注来源或原因（纯注释）" style={{ width: 168, display: 'block' }} aria-label="候选说明" />
            </label>
            <Tooltip title="兜底序号（版本列）：仅在同一周、同一采集日期、同一店铺、同一颜色下需要保留多条观测时才需修改">
              <label style={{ fontSize: adminFont.note, color: color.body }}>
                兜底序号
                <InputNumber
                  size="small"
                  min={1}
                  precision={0}
                  value={Number(editVer) || 1}
                  onChange={(n) => setEditVer(n == null ? '1' : String(n))}
                  style={{ width: 72, display: 'block', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
                  aria-label="兜底序号"
                />
              </label>
            </Tooltip>
            <Button size="small" type="primary" loading={busy} onClick={() => void saveEdit()} data-testid="save-candidate-edit">
              保存修改
            </Button>
            <Button size="small" disabled={busy} onClick={() => setEditingRow(null)}>
              取消
            </Button>
          </Space>
        </div>
      )}
    </Modal>
  );
}
