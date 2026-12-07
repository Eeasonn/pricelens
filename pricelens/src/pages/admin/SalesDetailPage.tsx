// ============================================================
// 数据管理台 · 销量明细（独立分页维护页）：
//  · 分页读取 销量表（queryTable('销量表', ...)，默认按 周 倒序，每页 50 行），避免全表拉取 9 万+ 行卡顿；
//  · 顶部汇总徽标（总记录数 / 覆盖国家 / 覆盖周数 / 合计销量 tnum）；
//  · 筛选：国家 / 产业 / 品牌 / 周次（支持多选） / 关键词搜索；
//  · 完整 CRUD（canEdit && isServiceMode()）：useDraftRows + DirtyBar + 行内编辑（周 / 配置1..4 / 销量 / 来源）
//    + 新增销量弹窗 + 删除行 + TableQuickIO 导入导出，保存写回 销量表 → refreshPack()。
//  · 静态预览包不含销量原表：展示 sales-static-readonly-notice 提示，只读降级不报错。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Empty, Input, Modal, Select, Space, Table, Tooltip } from 'antd';
import { DeleteOutlined, EditOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { dimProduct, dimTime, factSalesWeekly } from '../../data';
import { apiErrorText, queryTable, refreshNote, type QueryParams, type TableRow } from '../../data/adminApi';
import { brandLabelOf } from '../../components/BrandMark';
import { canEditConfig, isStaticReadOnly, useRole } from '../../access/role';
import { isServiceMode } from '../../data/serviceMode';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import { color, font, radius, space } from '../../theme/tokens';
import {
  AdminFilterBar,
  AdminPageHeader,
  AdminProvider,
  DirtyBar,
  ReadOnlyEditCell,
  StatusTag,
  adminFont,
  countryNameOf,
  countryOptions,
  dirtyRowClass,
  errorRowClass,
  formatInt,
  numStyle,
  weekLabel,
} from './adminUi';
import { ADMIN_INDUSTRIES, DEFAULT_ADMIN_INDUSTRY } from './adminIndustries';
import { CanonicalModelSelect } from './CanonicalFieldControls';
import TableQuickIO from './TableQuickIO';
import { rowKeyOf, useDraftRows } from './useDraftRows';

const PAGE_SIZE = 50;
const WEEK_RE = /^\d{4}W(0[1-9]|[1-4]\d|5[0-3])$/;
const SOURCE_OPTIONS = [
  { value: 'PSI', label: 'PSI' },
  { value: '模拟', label: '模拟' },
  { value: '', label: '未标注' },
];

/** 校验「销量表」单行（与 server/validate.py 同口径）：必填列、周格式、正数销量、来源取值 */
export function validateSalesRow(r: TableRow): string | null {
  const week = (r['周'] ?? '').trim();
  if (!week) return '周次不能为空';
  if (!WEEK_RE.test(week)) return `周次「${week}」格式须为 YYYYWW（如 2026W48）`;
  if (!(r['国家'] ?? '').trim()) return '国家不能为空';
  const ind = (r['产业'] ?? '').trim();
  if (!ind) return '产业不能为空';
  if (!ADMIN_INDUSTRIES.includes(ind)) return `产业「${ind}」不在名录`;
  if (!(r['品牌'] ?? '').trim()) return '品牌不能为空';
  if (!(r['型号'] ?? '').trim()) return '型号不能为空';
  const rawQty = (r['销量'] ?? '').trim();
  if (!rawQty) return '销量不能为空';
  const qty = Number(rawQty);
  if (!Number.isFinite(qty) || qty <= 0 || /_/.test(rawQty)) return `销量「${rawQty}」应为正数`;
  const src = (r['来源'] ?? '').trim();
  if (src && src !== 'PSI' && src !== '模拟') return `来源「${src}」应为 PSI 或 模拟`;
  return null;
}

/** 销量数值单元格：展示千分位整数（tnum），编辑时用原始数值字符串 */
function SalesQtyCell({
  value,
  canEdit,
  onChange,
}: {
  value: string;
  canEdit: boolean;
  onChange: (next: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draftVal, setDraftVal] = useState(value);

  const start = (): void => {
    if (!canEdit) return;
    setDraftVal(value);
    setEditing(true);
  };

  const commit = (): void => {
    setEditing(false);
    const trimmed = draftVal.trim();
    if (trimmed !== value) onChange(trimmed);
  };

  if (canEdit && editing) {
    return (
      <Input
        size="small"
        autoFocus
        aria-label="销量"
        value={draftVal}
        placeholder="正数"
        style={{ textAlign: 'right' }}
        onChange={(e) => setDraftVal(e.target.value)}
        onBlur={commit}
        onPressEnter={commit}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            setDraftVal(value);
            setEditing(false);
          }
        }}
      />
    );
  }

  const trimmed = (value ?? '').trim();
  const n = Number(trimmed);
  const display = trimmed && Number.isFinite(n) ? formatInt(n) : trimmed || '—';

  if (!canEdit) {
    return (
      <span className="tnum" style={numStyle}>
        {display}
      </span>
    );
  }

  return (
    <div className="lpl-ro-cell" style={{ justifyContent: 'flex-end' }} title="双击或点编辑修改销量" onDoubleClick={start}>
      <span className="lpl-ro-cell-text tnum" style={{ ...numStyle, color: trimmed ? color.ink : color.mute, paddingRight: 18 }}>
        {display}
      </span>
      <button
        type="button"
        className="lpl-ro-cell-edit"
        aria-label="编辑销量"
        onClick={(e) => {
          e.stopPropagation();
          start();
        }}
      >
        <EditOutlined />
      </button>
    </div>
  );
}

/** 配置1..4 单元格：常态拼为「 · 」展示，双击或点编辑展开 4 格行内输入 */
function SalesConfigCell({
  row,
  canEdit,
  onEdit,
}: {
  row: TableRow;
  canEdit: boolean;
  onEdit: (patch: Record<string, string>) => void;
}) {
  const [editing, setEditing] = useState(false);
  const summary = [row['配置1'], row['配置2'], row['配置3'], row['配置4']].map((x) => (x ?? '').trim()).filter(Boolean).join(' · ');

  if (canEdit && editing) {
    return (
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 4 }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setEditing(false);
        }}
      >
        {(['配置1', '配置2', '配置3', '配置4'] as const).map((col) => (
          <Input
            key={col}
            size="small"
            autoFocus={col === '配置1'}
            aria-label={col}
            placeholder={col}
            value={row[col] ?? ''}
            onChange={(e) => onEdit({ [col]: e.target.value })}
            onPressEnter={() => setEditing(false)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setEditing(false);
              }
            }}
            style={{ flex: 1, minWidth: 44 }}
          />
        ))}
      </div>
    );
  }

  if (!canEdit) {
    return (
      <span style={{ color: summary ? color.ink : color.mute }} title={summary || undefined}>
        {summary || '—'}
      </span>
    );
  }

  return (
    <div className="lpl-ro-cell" title={summary || '未设置，双击编辑'} onDoubleClick={() => setEditing(true)}>
      <span className="lpl-ro-cell-text" style={{ color: summary ? color.ink : color.mute }}>
        {summary || '—'}
      </span>
      <button
        type="button"
        className="lpl-ro-cell-edit"
        aria-label="编辑配置"
        onClick={(e) => {
          e.stopPropagation();
          setEditing(true);
        }}
      >
        <EditOutlined />
      </button>
    </div>
  );
}

function SummaryBadge({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <span
      data-testid={testId}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        height: 22,
        padding: '0 8px',
        borderRadius: radius.pill,
        border: `1px solid ${color.hairline}`,
        background: color.canvasSoft,
        fontSize: adminFont.note,
        color: color.mute,
        whiteSpace: 'nowrap',
      }}
    >
      <span>{label}</span>
      <span className="tnum" style={{ color: color.ink, fontWeight: 600 }}>
        {value}
      </span>
    </span>
  );
}

export default function SalesDetailPage({ canEdit }: { canEdit?: boolean }) {
  const { message } = App.useApp();
  const role = useRole();
  const effectiveCanEdit = canEdit ?? canEditConfig(role);
  const editable = effectiveCanEdit && isServiceMode();

  const [country, setCountry] = useState('');
  const [industry, setIndustry] = useState<string>(DEFAULT_ADMIN_INDUSTRY);
  const [brand, setBrand] = useState('');
  const [weeks, setWeeks] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [serverTotal, setServerTotal] = useState(0);

  const [addOpen, setAddOpen] = useState(false);
  const [addForm, setAddForm] = useState({
    周: '',
    国家: '',
    产业: DEFAULT_ADMIN_INDUSTRY,
    品牌: '',
    型号: '',
    配置1: '',
    配置2: '',
    配置3: '',
    配置4: '',
    销量: '',
    来源: 'PSI',
  });

  const draft = useDraftRows('销量表', {
    rowLabelOf: (r) => [countryNameOf(r['国家'] ?? ''), r['品牌'] ? brandLabelOf(r['品牌']) : '', r['型号'], weekLabel(r['周'] ?? '')].filter(Boolean).join(' · '),
  });
  const setDraftBase = draft.setBase;

  const countries = useMemo(() => countryOptions(), []);

  const allWeeksAsc = useMemo(() => {
    const s = new Set(dimTime.map((t) => t.week_id));
    for (const r of draft.rows) {
      const w = (r['周'] ?? '').trim();
      if (w) s.add(w);
    }
    return [...s].sort();
  }, [draft.rows]);

  const weekOptions = useMemo(() => [...allWeeksAsc].reverse(), [allWeeksAsc]);

  const brandOptions = useMemo(() => {
    const s = new Set<string>();
    for (const p of dimProduct) {
      const ind = INDUSTRY_LABELS[p.industry] ?? p.industry;
      if (!industry || ind === industry) s.add(p.brand);
    }
    for (const r of draft.rows) {
      const b = (r['品牌'] ?? '').trim();
      if (b) s.add(b);
    }
    return [...s].sort((a, b) => a.localeCompare(b, 'en'));
  }, [industry, draft.rows]);

  const knownMarketingByModel = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of dimProduct) {
      const mkt = (p.marketing_name ?? '').trim();
      if (!mkt) continue;
      const ind = INDUSTRY_LABELS[p.industry] ?? p.industry;
      const k = `${ind}\u001f${p.brand}\u001f${p.model_name}`;
      if (!m.has(k)) m.set(k, mkt);
    }
    return m;
  }, []);

  /** 多选周次存在间隔时，服务端 weekFrom..weekTo 会带出中间未勾选的周，需按所选周集合精确过滤 */
  const isMultiGapWeeks = useMemo(() => {
    if (weeks.length <= 1) return false;
    const sorted = [...weeks].sort();
    const minW = sorted[0];
    const maxW = sorted[sorted.length - 1];
    const selected = new Set(sorted);
    const inRange = allWeeksAsc.filter((w) => w >= minW && w <= maxW);
    return inRange.some((w) => !selected.has(w));
  }, [weeks, allWeeksAsc]);

  const queryParams: QueryParams = useMemo(() => {
    const filters: Record<string, string> = {};
    if (country) filters['国家'] = country;
    if (industry) filters['产业'] = industry;
    if (brand) filters['品牌'] = brand;
    if (weeks.length === 1) filters['周'] = weeks[0];
    const sorted = [...weeks].sort();
    return {
      filters,
      ...(weeks.length > 1 ? { weekFrom: sorted[0], weekTo: sorted[sorted.length - 1] } : {}),
      q: q.trim() || undefined,
      sort: '周',
      desc: true,
      offset: isMultiGapWeeks ? 0 : (page - 1) * PAGE_SIZE,
      limit: isMultiGapWeeks ? 5000 : PAGE_SIZE,
    };
  }, [country, industry, brand, weeks, q, page, isMultiGapWeeks]);

  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const r = await queryTable('销量表', queryParams);
      if (seq !== reqIdRef.current) return;
      setServerTotal(r.total);
      setDraftBase(r.rows);
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
  }, [queryParams, setDraftBase]);

  useEffect(() => {
    void load();
  }, [load]);

  const displayedRows = useMemo(() => {
    if (!isMultiGapWeeks) return draft.rows;
    const weekSet = new Set(weeks);
    return draft.rows.filter((r) => rowKeyOf(r).startsWith('__new_') || weekSet.has((r['周'] ?? '').trim()));
  }, [draft.rows, isMultiGapWeeks, weeks]);

  const addedCount = useMemo(() => draft.rows.filter((r) => rowKeyOf(r).startsWith('__new_')).length, [draft.rows]);

  const summaryStats = useMemo(() => {
    const totalCount = isMultiGapWeeks
      ? displayedRows.length
      : Math.max(0, serverTotal + addedCount - draft.deleted.size);

    const useLocalRows = isMultiGapWeeks || serverTotal <= PAGE_SIZE || displayedRows.length < PAGE_SIZE;
    if (useLocalRows) {
      const ccSet = new Set<string>();
      const wkSet = new Set<string>();
      let qtySum = 0;
      for (const r of displayedRows) {
        const cc = (r['国家'] ?? '').trim();
        const wk = (r['周'] ?? '').trim();
        const qty = Number((r['销量'] ?? '').trim());
        if (cc) ccSet.add(cc);
        if (wk) wkSet.add(wk);
        if (Number.isFinite(qty) && qty > 0) qtySum += qty;
      }
      return { totalCount, countryCount: ccSet.size, weekCount: wkSet.size, totalQty: Math.round(qtySum) };
    }

    // 多页场景：若未输入关键词搜索，用数据包 factSalesWeekly 统计全范围国家/周次/合计销量
    if (!q.trim() && factSalesWeekly.length > 0) {
      const modelMeta = new Map<string, { brand: string; industry: string }>();
      for (const p of dimProduct) {
        if (!modelMeta.has(p.model_id)) {
          modelMeta.set(p.model_id, { brand: p.brand, industry: INDUSTRY_LABELS[p.industry] ?? p.industry });
        }
      }
      const wkFilter = weeks.length ? new Set(weeks) : null;
      const ccSet = new Set<string>();
      const wkSet = new Set<string>();
      let qtySum = 0;
      for (const f of factSalesWeekly) {
        if (country && f.country_code !== country) continue;
        if (wkFilter && !wkFilter.has(f.week_id)) continue;
        const meta = modelMeta.get(f.model_id);
        if (industry && meta?.industry !== industry) continue;
        if (brand && meta?.brand !== brand) continue;
        ccSet.add(f.country_code);
        wkSet.add(f.week_id);
        qtySum += f.qty;
      }
      if (ccSet.size > 0) {
        return { totalCount, countryCount: ccSet.size, weekCount: wkSet.size, totalQty: Math.round(qtySum) };
      }
    }

    const ccSet = new Set<string>();
    const wkSet = new Set<string>();
    let qtySum = 0;
    for (const r of displayedRows) {
      const cc = (r['国家'] ?? '').trim();
      const wk = (r['周'] ?? '').trim();
      const qty = Number((r['销量'] ?? '').trim());
      if (cc) ccSet.add(cc);
      if (wk) wkSet.add(wk);
      if (Number.isFinite(qty) && qty > 0) qtySum += qty;
    }
    return { totalCount, countryCount: ccSet.size, weekCount: wkSet.size, totalQty: Math.round(qtySum) };
  }, [isMultiGapWeeks, displayedRows, serverTotal, addedCount, draft.deleted.size, q, weeks, country, industry, brand]);

  const confirmDiscardIfDirty = (): boolean =>
    draft.count === 0 || window.confirm(`有 ${draft.count} 处未保存的修改，切换筛选或翻页后未保存内容将丢失。确定继续？`);

  const openAddModal = (): void => {
    setAddForm({
      周: weeks.length === 1 ? weeks[0] : (weekOptions[0] ?? ''),
      国家: country || (countries[0]?.value ?? ''),
      产业: industry || DEFAULT_ADMIN_INDUSTRY,
      品牌: brand || '',
      型号: '',
      配置1: '',
      配置2: '',
      配置3: '',
      配置4: '',
      销量: '',
      来源: 'PSI',
    });
    setAddOpen(true);
  };

  const submitAddModal = (): void => {
    const newRow: TableRow = {
      周: addForm.周.trim(),
      国家: addForm.国家.trim(),
      产业: addForm.产业.trim(),
      品牌: addForm.品牌.trim(),
      型号: addForm.型号.trim(),
      配置1: addForm.配置1.trim(),
      配置2: addForm.配置2.trim(),
      配置3: addForm.配置3.trim(),
      配置4: addForm.配置4.trim(),
      销量: addForm.销量.trim(),
      来源: addForm.来源.trim(),
    };
    const err = validateSalesRow(newRow);
    if (err) {
      message.warning(err);
      return;
    }
    draft.add(newRow);
    setPage(1);
    setAddOpen(false);
  };

  const onSave = async (): Promise<void> => {
    for (const r of draft.rows) {
      if (!draft.dirtyKeys.has(rowKeyOf(r))) continue;
      const err = validateSalesRow(r);
      if (err) {
        message.error(err);
        return;
      }
    }
    const r = await draft.save(`管理台-销量表（${draft.count} 处）`);
    if (r.ok) {
      const tail = r.refreshed ? refreshNote(r.refreshed) : '';
      const msg = `已保存销量表${r.backupId ? `，备份编号 ${r.backupId}` : ''}${tail}`;
      if (r.refreshed && !r.refreshed.ok) message.warning(msg);
      else message.success(msg);
      await load();
    }
  };

  const showStatusCol = draft.count > 0 || draft.results.size > 0;
  const effectivePageSize = isMultiGapWeeks ? PAGE_SIZE : Math.max(PAGE_SIZE, page === 1 ? displayedRows.length : PAGE_SIZE);
  const paginationTotal = isMultiGapWeeks ? displayedRows.length : summaryStats.totalCount;

  const columns: ColumnsType<TableRow> = [
    ...(showStatusCol
      ? [
          {
            title: '状态',
            key: 'status',
            width: 72,
            fixed: 'left' as const,
            render: (_: unknown, r: TableRow) => {
              const k = rowKeyOf(r);
              const res = draft.results.get(k);
              if (res?.status === 'error') {
                return (
                  <Tooltip title={res.reasons.join('；')}>
                    <StatusTag tone="error">错误</StatusTag>
                  </Tooltip>
                );
              }
              if (k.startsWith('__new_')) return <StatusTag tone="new">新增</StatusTag>;
              if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">未保存</StatusTag>;
              return null;
            },
          },
        ]
      : []),
    {
      title: '行ID',
      dataIndex: '行ID',
      key: 'rowId',
      width: 96,
      fixed: 'left',
      render: (v: string) => (
        <span style={{ fontFamily: font.mono, fontSize: adminFont.note, color: color.mute }}>
          {v || '（新增）'}
        </span>
      ),
    },
    {
      title: '周',
      dataIndex: '周',
      key: 'week',
      width: 108,
      render: (v: string, r) => (
        <ReadOnlyEditCell
          value={v ?? ''}
          canEdit={editable}
          ariaLabel="周"
          placeholder="YYYYWW"
          emptyText="—"
          tnum
          onChange={(next) => draft.edit(rowKeyOf(r), { 周: next.trim() })}
        />
      ),
    },
    {
      title: '国家',
      dataIndex: '国家',
      key: 'country',
      width: 104,
      render: (v: string, r) => {
        const k = rowKeyOf(r);
        if (editable && k.startsWith('__new_')) {
          return (
            <Select
              size="small"
              popupMatchSelectWidth={false}
              aria-label="国家"
              value={v || undefined}
              placeholder="国家"
              style={{ width: '100%' }}
              showSearch
              optionFilterProp="label"
              onChange={(next) => draft.edit(k, { 国家: next })}
              options={countries}
            />
          );
        }
        return <span title={v}>{countryNameOf(v) || '—'}</span>;
      },
    },
    {
      title: '产业',
      dataIndex: '产业',
      key: 'industry',
      width: 74,
      render: (v: string, r) => {
        const k = rowKeyOf(r);
        if (editable && k.startsWith('__new_')) {
          return (
            <Select
              size="small"
              popupMatchSelectWidth={false}
              aria-label="产业"
              value={v || industry}
              style={{ width: '100%' }}
              onChange={(next) => draft.edit(k, { 产业: next })}
              options={ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }))}
            />
          );
        }
        return v || '—';
      },
    },
    {
      title: '品牌',
      dataIndex: '品牌',
      key: 'brand',
      width: 104,
      render: (v: string, r) => {
        const k = rowKeyOf(r);
        if (editable && k.startsWith('__new_')) {
          return (
            <ReadOnlyEditCell
              value={v ?? ''}
              canEdit
              ariaLabel="品牌"
              placeholder="品牌"
              emptyText="—"
              onChange={(next) => draft.edit(k, { 品牌: next.trim() })}
            />
          );
        }
        return <span title={v}>{brandLabelOf(v) || '—'}</span>;
      },
    },
    {
      title: '型号',
      dataIndex: '型号',
      key: 'model',
      width: 190,
      ellipsis: true,
      render: (v: string, r) => {
        const k = rowKeyOf(r);
        const ind = (r['产业'] ?? '').trim() || industry;
        if (editable && k.startsWith('__new_')) {
          return (
            <ReadOnlyEditCell
              value={v ?? ''}
              canEdit
              ariaLabel="型号"
              placeholder="型号"
              emptyText="—"
              onChange={(next) => draft.edit(k, { 型号: next.trim() })}
            />
          );
        }
        const mkt = knownMarketingByModel.get(`${ind}\u001f${r['品牌'] ?? ''}\u001f${v ?? ''}`);
        return (
          <span style={{ fontWeight: 500, color: color.ink }} title={mkt ? `${mkt}（传播名）· ${v}` : v}>
            {v || '—'}
          </span>
        );
      },
    },
    {
      title: '配置',
      key: 'cfg',
      width: 236,
      render: (_: unknown, r) => (
        <SalesConfigCell row={r} canEdit={editable} onEdit={(patch) => draft.edit(rowKeyOf(r), patch)} />
      ),
    },
    {
      title: '销量',
      dataIndex: '销量',
      key: 'qty',
      width: 112,
      align: 'right',
      render: (v: string, r) => (
        <SalesQtyCell value={v ?? ''} canEdit={editable} onChange={(next) => draft.edit(rowKeyOf(r), { 销量: next })} />
      ),
    },
    {
      title: '来源',
      dataIndex: '来源',
      key: 'source',
      width: 108,
      render: (v: string, r) => (
        <ReadOnlyEditCell
          value={v ?? ''}
          canEdit={editable}
          ariaLabel="来源"
          placeholder="来源"
          emptyText="—"
          onChange={(next) => draft.edit(rowKeyOf(r), { 来源: next })}
          renderEditor={({ value, commitNow, cancel, autoFocus, ariaLabel }) => (
            <Select
              size="small"
              autoFocus={autoFocus}
              defaultOpen
              popupMatchSelectWidth={false}
              aria-label={ariaLabel}
              value={value}
              style={{ width: '100%' }}
              options={SOURCE_OPTIONS}
              onChange={(next) => commitNow(next)}
              onBlur={() => commitNow()}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  cancel();
                }
              }}
            />
          )}
        />
      ),
    },
    ...(editable
      ? [
          {
            title: '操作',
            key: 'op',
            width: 60,
            fixed: 'right' as const,
            align: 'center' as const,
            render: (_: unknown, r: TableRow) => (
              <Button
                size="small"
                type="text"
                className="lpl-admin-quiet-danger"
                icon={<DeleteOutlined />}
                aria-label="删除销量行"
                onClick={() => draft.remove(rowKeyOf(r))}
              />
            ),
          },
        ]
      : []),
  ];

  return (
    <AdminProvider>
      <div className="lpl-admin-page" data-testid="sales-detail-page">
        <AdminPageHeader
          title="销量明细"
          meta={
            <Space size={6} wrap data-testid="sales-summary-badges">
              <SummaryBadge label="总记录数" value={formatInt(summaryStats.totalCount)} testId="sales-stat-count" />
              <SummaryBadge label="覆盖国家" value={formatInt(summaryStats.countryCount)} testId="sales-stat-countries" />
              <SummaryBadge label="覆盖周数" value={formatInt(summaryStats.weekCount)} testId="sales-stat-weeks" />
              <SummaryBadge label="合计销量" value={formatInt(summaryStats.totalQty)} testId="sales-stat-qty" />
            </Space>
          }
          extra={
            <Space size={space.xs} wrap>
              {editable && (
                <Button size="small" type="primary" icon={<PlusOutlined />} onClick={openAddModal} data-testid="add-sales-btn">
                  新增销量
                </Button>
              )}
              <TableQuickIO
                table="销量表"
                canEdit={effectiveCanEdit}
                filteredQuery={queryParams}
                unsavedCount={draft.count}
                onImported={async () => {
                  if (draft.count > 0 && !window.confirm(`有 ${draft.count} 处未保存的修改，导入刷新后将丢失。确定刷新？`)) return;
                  await load();
                }}
              />
            </Space>
          }
        />

        <AdminFilterBar>
          <Select
            size="small"
            popupMatchSelectWidth={false}
            aria-label="国家筛选"
            value={country}
            onChange={(v) => {
              if (!confirmDiscardIfDirty()) return;
              setCountry(v);
              setPage(1);
            }}
            style={{ width: 112 }}
            showSearch
            optionFilterProp="label"
            options={[{ value: '', label: '全部国家' }, ...countries]}
          />
          <Select
            size="small"
            popupMatchSelectWidth={false}
            aria-label="产业筛选"
            value={industry}
            onChange={(v) => {
              if (!confirmDiscardIfDirty()) return;
              setIndustry(v);
              setBrand('');
              setPage(1);
            }}
            style={{ width: 88 }}
            options={ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }))}
          />
          <Select
            size="small"
            popupMatchSelectWidth={false}
            aria-label="品牌筛选"
            value={brand}
            onChange={(v) => {
              if (!confirmDiscardIfDirty()) return;
              setBrand(v);
              setPage(1);
            }}
            style={{ width: 116 }}
            showSearch
            optionFilterProp="label"
            options={[{ value: '', label: '全部品牌' }, ...brandOptions.map((b) => ({ value: b, label: brandLabelOf(b) }))]}
          />
          <Select
            size="small"
            mode="multiple"
            allowClear
            maxTagCount="responsive"
            popupMatchSelectWidth={false}
            aria-label="周次筛选"
            placeholder="全部周次"
            value={weeks}
            onChange={(vals) => {
              if (!confirmDiscardIfDirty()) return;
              setWeeks(vals);
              setPage(1);
            }}
            style={{ minWidth: 148, maxWidth: 260 }}
            optionFilterProp="label"
            options={weekOptions.map((w) => ({ value: w, label: weekLabel(w) }))}
          />
          <Input
            allowClear
            size="small"
            aria-label="搜索销量表"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索型号 / 品牌 / 来源 / 行ID"
            value={q}
            onChange={(e) => {
              if (!confirmDiscardIfDirty()) return;
              setQ(e.target.value);
              setPage(1);
            }}
            style={{ width: 220 }}
          />
        </AdminFilterBar>

        <div className="lpl-admin-content-pad">
          {isStaticReadOnly() && (
            <Alert
              type="info"
              showIcon
              data-testid="sales-static-readonly-notice"
              message="静态预览包仅包含基础配置与价格快照，不含销量原表；完整销量表与编辑功能请在服务器模式使用。"
              style={{ marginBottom: space.md }}
            />
          )}
          {error && (
            <Alert
              type="error"
              showIcon
              message={`销量表读取失败：${error}`}
              action={
                <Button size="small" onClick={() => void load()}>
                  重试
                </Button>
              }
              style={{ marginBottom: space.md }}
            />
          )}
          {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
          {editable && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}

          <Table<TableRow>
            data-testid="sales-detail-table"
            className="lpl-admin-table"
            size="small"
            loading={loading}
            rowKey={rowKeyOf}
            dataSource={displayedRows}
            scroll={{ x: 1180 }}
            rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前筛选条件下没有销量数据" /> }}
            pagination={{
              current: page,
              pageSize: effectivePageSize,
              total: paginationTotal,
              showSizeChanger: false,
              onChange: (next) => {
                if (next === page) return;
                if (!isMultiGapWeeks && !confirmDiscardIfDirty()) return;
                setPage(next);
              },
              showTotal: (t) => <span className="tnum">共 {formatInt(t)} 行</span>,
            }}
            columns={columns}
          />
        </div>

        <Modal
          title="新增销量"
          open={addOpen}
          onCancel={() => setAddOpen(false)}
          onOk={submitAddModal}
          okText="添加到草稿"
          cancelText="取消"
          width={560}
          destroyOnHidden
        >
          <div data-testid="add-sales-modal" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.md, fontSize: adminFont.body }}>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>周次 *</div>
              <Input
                size="small"
                aria-label="新增周次"
                placeholder="如 2026W48"
                value={addForm.周}
                list="lpl-sales-weeks"
                onChange={(e) => setAddForm((f) => ({ ...f, 周: e.target.value }))}
              />
              <datalist id="lpl-sales-weeks">
                {weekOptions.map((w) => (
                  <option key={w} value={w} />
                ))}
              </datalist>
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>国家 *</div>
              <Select
                size="small"
                popupMatchSelectWidth={false}
                aria-label="新增国家"
                showSearch
                optionFilterProp="label"
                style={{ width: '100%' }}
                value={addForm.国家 || undefined}
                placeholder="选择国家"
                onChange={(v) => setAddForm((f) => ({ ...f, 国家: v }))}
                options={countries}
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>产业 *</div>
              <Select
                size="small"
                popupMatchSelectWidth={false}
                aria-label="新增产业"
                style={{ width: '100%' }}
                value={addForm.产业}
                onChange={(v) => setAddForm((f) => ({ ...f, 产业: v }))}
                options={ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }))}
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>品牌 *</div>
              <Input
                size="small"
                aria-label="新增品牌"
                placeholder="品牌"
                value={addForm.品牌}
                list="lpl-sales-brands"
                onChange={(e) => setAddForm((f) => ({ ...f, 品牌: e.target.value }))}
              />
              <datalist id="lpl-sales-brands">
                {brandOptions.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>型号 *</div>
              <CanonicalModelSelect
                value={addForm.型号}
                industry={addForm.产业}
                brand={addForm.品牌}
                placeholder="型号"
                ariaLabel="新增型号"
                onChange={(next) => setAddForm((f) => ({ ...f, 型号: next }))}
                onAdopt={(opt) =>
                  setAddForm((f) => ({
                    ...f,
                    品牌: f.品牌 || opt.brand,
                    型号: opt.model,
                  }))
                }
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>销量 *</div>
              <Input
                size="small"
                aria-label="新增销量"
                placeholder="正整数"
                value={addForm.销量}
                onChange={(e) => setAddForm((f) => ({ ...f, 销量: e.target.value }))}
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>来源</div>
              <Select
                size="small"
                popupMatchSelectWidth={false}
                aria-label="新增来源"
                style={{ width: '100%' }}
                value={addForm.来源}
                onChange={(v) => setAddForm((f) => ({ ...f, 来源: v }))}
                options={SOURCE_OPTIONS}
              />
            </div>
            <div />
            {(['配置1', '配置2', '配置3', '配置4'] as const).map((col) => (
              <div key={col}>
                <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>{col}</div>
                <Input
                  size="small"
                  aria-label={`新增${col}`}
                  placeholder={col}
                  value={addForm[col]}
                  onChange={(e) => setAddForm((f) => ({ ...f, [col]: e.target.value }))}
                />
              </div>
            ))}
          </div>
        </Modal>
      </div>
    </AdminProvider>
  );
}
