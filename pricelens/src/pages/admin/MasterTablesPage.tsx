// ============================================================
// 数据管理台 · 国家与基础表（Direction B · 补齐全部 11 张系统表的界面配置）：
//  · 国家默认平台（默认）：新增国家（如 CN / 中国 / 中国区 / CNY / 京东）、行内编辑默认平台与
//    各产业默认主品、区域与关键词筛选，保存即时刷新前端数据包。
//  · 档位阶梯：产业筛选 + 行内编辑档位与美元分界点 + 新增。
//  · 时间匹配：年份筛选 + 搜索 + 行内编辑周/起止日/月/季 + 新增。
//  · 链接运营表：国家 / 产业 / 平台 / 搜索筛选 + 分页浏览 + 可点外链。
//  · 销量表：国家 / 产业 / 周 / 搜索筛选 + 分页浏览。
// 全部子页挂载 TableQuickIO，严格遵循 DESIGN.md（12/13/11 字号、tnum 非等宽、中文国家名、无行ID列）。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Input, Segmented, Select, Space, Table, Tooltip } from 'antd';
import { DeleteOutlined, EditOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { apiErrorText, fetchAllRows, queryTable, refreshNote, type QueryParams, type TableRow } from '../../data/adminApi';
import { isStaticReadOnly } from '../../access/role';
import { dimProduct } from '../../data';
import { brandLabelOf } from '../../components/BrandMark';
import { confirmLeave } from '../../state/PageContext';
import { useConfigVersion } from '../../state/benchmark';
import { color, space } from '../../theme/tokens';
import {
  AdminFilterBar,
  AdminPageHeader,
  AdminProvider,
  DirtyBar,
  ExtLink,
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
import { rowKeyOf, useDraftRows } from './useDraftRows';
import { CanonicalModelSelect } from './CanonicalFieldControls';
import TableQuickIO from './TableQuickIO';
// 管理台的产业名录与默认产业只有 adminIndustries 一份（审计 C-33）
import { ADMIN_INDUSTRIES, DEFAULT_ADMIN_INDUSTRY } from './adminIndustries';

type MasterTab = '国家默认平台' | '档位阶梯' | '时间匹配' | '链接运营表' | '销量表';

const MASTER_TABS: MasterTab[] = ['国家默认平台', '档位阶梯', '时间匹配', '链接运营表', '销量表'];
/** 「国家默认平台」表的「默认主品·<产业>」列：跟着管理台产业名录走（新增产业不用再抄一遍） */
const MAIN_MODEL_COLS: readonly string[] = ADMIN_INDUSTRIES.map((x) => `默认主品·${x}`);
const MAIN_MODEL_WIDTHS: Record<string, number> = {
  '默认主品·手机': 124,
  '默认主品·平板': 124,
  '默认主品·穿戴': 120,
  '默认主品·音频': 96,
  '默认主品·IoT': 76,
  '默认主品·PC': 76,
};

/** 校验「档位阶梯」单行：档位标签数 = 分界点数 + 1，分界点均为正数且严格递增（C-55） */
export function validateTierLadderRow(r: TableRow): string | null {
  const ind = (r['产业'] ?? '').trim();
  if (!ind) return '产业不能为空';
  const rawLabels = (r['档位'] ?? '').split('/').map((s) => s.trim());
  const rawBounds = (r['分界点(美元)'] ?? '').split('/').map((s) => s.trim());
  if (!rawLabels.length || rawLabels.some((s) => !s)) return `${ind}：档位不能含空项（请用「 / 」分隔）`;
  if (!rawBounds.length || rawBounds.some((s) => !s)) return `${ind}：分界点(美元)不能含空项（请用「 / 」分隔）`;
  if (rawLabels.length !== rawBounds.length + 1) {
    return `${ind}：档位数量（${rawLabels.length}）必须等于分界点数量 + 1（${rawBounds.length + 1}）`;
  }
  const nums: number[] = [];
  for (const s of rawBounds) {
    const n = Number(s);
    if (!Number.isFinite(n) || n <= 0) return `${ind}：分界点「${s}」必须是大于 0 的数字`;
    nums.push(n);
  }
  for (let i = 1; i < nums.length; i += 1) {
    if (nums[i] <= nums[i - 1]) return `${ind}：分界点必须严格递增（${nums[i - 1]} ≥ ${nums[i]}）`;
  }
  return null;
}

/** 往指定产业的档位阶梯行尾部追加一档（保持 标签数 = 分界点数 + 1 且严格递增，C-54） */
export function appendTierToRow(r: TableRow): { 档位: string; '分界点(美元)': string } {
  const labels = (r['档位'] ?? '').split('/').map((s) => s.trim()).filter(Boolean);
  const rawBounds = (r['分界点(美元)'] ?? '').split('/').map((s) => s.trim()).filter(Boolean);
  const bounds = rawBounds.map(Number);
  if (!bounds.length || bounds.some((n) => !Number.isFinite(n) || n <= 0)) {
    return { 档位: '<200 / 200+', '分界点(美元)': '200' };
  }
  const last = bounds[bounds.length - 1];
  const step = bounds.length >= 2 && last > bounds[bounds.length - 2] ? last - bounds[bounds.length - 2] : last;
  const nextBound = Math.round(last + step);
  const nextBounds = [...bounds, nextBound];
  let nextLabels: string[];
  if (labels.length === bounds.length + 1) {
    nextLabels = [...labels.slice(0, -1), `${last}-${nextBound}`, `${nextBound}+`];
  } else {
    nextLabels = [
      `<${nextBounds[0]}`,
      ...nextBounds.slice(1).map((b, i) => `${nextBounds[i]}-${b}`),
      `${nextBound}+`,
    ];
  }
  return {
    档位: nextLabels.join(' / '),
    '分界点(美元)': nextBounds.join(' / '),
  };
}

function parseIsoDateUtc(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt;
}

/** 校验「时间匹配」单行：周格式 YYYYWW、起始日周一、结束日周日且相差 6 天、月/季格式合法（C-55） */
export function validateTimeMappingRow(r: TableRow): string | null {
  const week = (r['周'] ?? '').trim();
  if (!/^\d{4}W(0[1-9]|[1-4]\d|5[0-3])$/.test(week)) {
    return `周次「${week || '空'}」格式须为 YYYYWW（如 2026W48）`;
  }
  const startStr = (r['起始日(周一)'] ?? '').trim();
  const endStr = (r['结束日(周日)'] ?? '').trim();
  const startDt = parseIsoDateUtc(startStr);
  if (!startDt) return `${week}：起始日「${startStr || '空'}」须为有效 YYYY-MM-DD 日期`;
  if (startDt.getUTCDay() !== 1) return `${week}：起始日「${startStr}」不是周一`;
  const endDt = parseIsoDateUtc(endStr);
  if (!endDt) return `${week}：结束日「${endStr || '空'}」须为有效 YYYY-MM-DD 日期`;
  if (endDt.getUTCDay() !== 0) return `${week}：结束日「${endStr}」不是周日`;
  if (endDt.getTime() - startDt.getTime() !== 6 * 86400_000) {
    return `${week}：起始日与结束日须相差 6 天（周一至周日）`;
  }
  const month = (r['月'] ?? '').trim();
  if (month && !/^\d{4}-?(0[1-9]|1[0-2])$/.test(month)) {
    return `${week}：月「${month}」格式须为 YYYYMM 或 YYYY-MM`;
  }
  const quarter = (r['季'] ?? '').trim();
  if (quarter && !/^\d{4}Q[1-4]$/.test(quarter)) {
    return `${week}：季「${quarter}」格式须为 YYYYQ1–Q4`;
  }
  return null;
}

function statusTagOf(draft: ReturnType<typeof useDraftRows>, r: TableRow) {
  const k = rowKeyOf(r);
  const res = draft.results.get(k);
  if (res?.status === 'error') return <Tooltip title={res.reasons.join('；')}><StatusTag tone="error">错误</StatusTag></Tooltip>;
  if (k.startsWith('__new_')) return <StatusTag tone="new">新增</StatusTag>;
  if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">未保存</StatusTag>;
  return null;
}

/** 监控链接：默认显示前 3 个，多了给「展开」——此前其余链接在界面上没有任何入口，只能靠导出看（审计 C-59） */
const LINK_PREVIEW = 3;
function LinkList({ urls }: { urls: string[] }) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? urls : urls.slice(0, LINK_PREVIEW);
  return (
    <Space size={6} wrap>
      {shown.map((u, idx) => (
        <ExtLink key={u} href={u} title={u}>
          链接{idx + 1}
        </ExtLink>
      ))}
      {urls.length > LINK_PREVIEW && (
        <button
          type="button"
          className="tnum"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          style={{ border: 'none', background: 'transparent', padding: 0, fontSize: adminFont.note, color: color.link, cursor: 'pointer' }}
        >
          {expanded ? '收起' : `展开其余 ${urls.length - LINK_PREVIEW} 个`}
        </button>
      )}
    </Space>
  );
}

/** 国家主列：常态显示中文国名（ISO 编码放悬停），双击或点悬停 ✎ 进入国家名与编码就地编辑；新增行直接处于编辑态 */
function CountryIdentityCell({
  row,
  canEdit,
  isNew,
  onEdit,
}: {
  row: TableRow;
  canEdit: boolean;
  isNew: boolean;
  onEdit: (patch: Record<string, string>) => void;
}) {
  const [editing, setEditing] = useState(isNew);
  const code = (row['国家编码'] ?? '').trim();
  const name = (row['国家名'] ?? '').trim() || (code ? countryNameOf(code) : '');

  if (canEdit && (editing || isNew)) {
    return (
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 4 }}
        onBlur={(e) => {
          if (isNew) return;
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setEditing(false);
        }}
      >
        <Input
          size="small"
          autoFocus={editing && !isNew}
          value={row['国家名']}
          placeholder="国家名"
          aria-label="国家名"
          style={{ width: 58 }}
          onChange={(e) => onEdit({ 国家名: e.target.value })}
          onPressEnter={() => !isNew && setEditing(false)}
          onKeyDown={(e) => !isNew && e.key === 'Escape' && setEditing(false)}
        />
        <Input
          size="small"
          value={row['国家编码']}
          placeholder="编码"
          aria-label="国家编码"
          style={{ width: 36 }}
          onChange={(e) => onEdit({ 国家编码: e.target.value })}
          onPressEnter={() => !isNew && setEditing(false)}
          onKeyDown={(e) => !isNew && e.key === 'Escape' && setEditing(false)}
        />
      </div>
    );
  }

  const tip = code ? `国家编码：${code}` : '国家编码未设置';
  if (!canEdit) {
    return (
      <span title={tip} style={{ fontWeight: 600, color: name ? color.ink : color.mute }}>
        {name || '—'}
      </span>
    );
  }

  return (
    <div className="lpl-ro-cell" title={tip} onDoubleClick={() => setEditing(true)}>
      <span className="lpl-ro-cell-text" style={{ fontWeight: 600, color: name ? color.ink : color.mute }}>
        {name || '未设置'}
      </span>
      <button
        type="button"
        className="lpl-ro-cell-edit"
        aria-label={`编辑国家 ${name || code}`}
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

/** 1. 国家默认平台（可新增国家与双击/✎ 行内编辑，保存即刷新前端） */
function CountryPlatformTab({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [regionFilter, setRegionFilter] = useState<string>('');
  const [query, setQuery] = useState('');
  const draft = useDraftRows('国家默认平台');
  const reqIdRef = useRef(0);
  /** 最近一次读到的表（保存前比对「哪个国家的编码被改了」） */
  const baseRef = useRef<TableRow[]>([]);

  /** 某国家在价格主表里的行数（删除国家 / 改编码前提示用）；读不到 = null（不做提示，按原流程走） */
  const priceRowsOf = async (cc: string): Promise<number | null> => {
    try {
      return (await queryTable('价格主表', { filters: { 国家编码: cc }, limit: 1 })).total;
    } catch {
      return null;
    }
  };

  /** 删除国家：全站的地区 / 国家维表只由这张表生成——删掉后这个国家的价格数据还在，但筛选器里再也选不到它（审计 C-56） */
  const removeCountry = async (r: TableRow): Promise<void> => {
    const cc = (r['国家编码'] ?? '').trim();
    if (!rowKeyOf(r).startsWith('__new_') && cc) {
      const n = await priceRowsOf(cc);
      if (n != null && n > 0 && !window.confirm(`删除国家「${countryNameOf(cc) || cc}」？该国在价格主表里有 ${formatInt(n)} 行数据，保存后全站筛选器里再也选不到它（价格数据本身不会被删）。确定移除？`)) return;
    }
    draft.remove(rowKeyOf(r));
  };

  /** 保存前的两道检查（审计 C-56）：已有国家的编码被改；默认主品不是产品树里的型号（写错会静默回落） */
  const preSaveCheck = async (): Promise<boolean> => {
    const baseById = new Map(baseRef.current.filter((b) => b['行ID']).map((b) => [b['行ID'] as string, b]));
    for (const r of draft.rows) {
      const b = r['行ID'] ? baseById.get(r['行ID']) : undefined;
      if (!b) continue;
      const oldCc = (b['国家编码'] ?? '').trim();
      const newCc = (r['国家编码'] ?? '').trim();
      if (oldCc && oldCc !== newCc) {
        const n = await priceRowsOf(oldCc);
        if (n != null && n > 0 && !window.confirm(`国家编码「${oldCc}」被改成「${newCc || '（空）'}」：价格主表里有 ${formatInt(n)} 行仍属于 ${oldCc}，保存后这些行在筛选器里选不到。仍要保存？`)) return false;
      }
    }
    const modelNames = new Set(dimProduct.map((p) => p.model_name));
    const unknown: string[] = [];
    for (const r of draft.rows) {
      for (const c of MAIN_MODEL_COLS) {
        const v = (r[c] ?? '').trim();
        if (v && !modelNames.has(v)) unknown.push(`${c.replace('默认主品·', '')}「${v}」`);
      }
    }
    if (unknown.length) {
      const shown = unknown.slice(0, 3).join('、');
      if (!window.confirm(`有 ${unknown.length} 个默认主品不是产品树里的型号（${shown}${unknown.length > 3 ? '…' : ''}），保存后会回落到该产业价格中位最高的品牌型号。仍要保存？`)) return false;
    }
    return true;
  };

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('国家默认平台');
      if (seq !== reqIdRef.current) return;
      baseRef.current = r.rows;
      draft.setBase(r.rows);
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setLoadError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const regions = useMemo(() => [...new Set(draft.rows.map((r) => (r['区域'] ?? '').trim()).filter(Boolean))], [draft.rows]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return draft.rows.filter((r) => {
      if (regionFilter && (r['区域'] ?? '').trim() !== regionFilter) return false;
      if (!q) return true;
      return Object.entries(r).some(([k, v]) => k !== '行ID' && (v ?? '').toLowerCase().includes(q));
    });
  }, [draft.rows, regionFilter, query]);

  const onSave = async (): Promise<void> => {
    if (!(await preSaveCheck())) return;
    const r = await draft.save(`管理台-国家默认平台（${draft.count} 处）`);
    if (r.ok) {
      const refreshed = r.refreshed;
      const tail = refreshed ? (refreshed.ok ? '；国家与默认平台已实时生效' : refreshNote(refreshed)) : '';
      const text = `已保存，备份编号 ${r.backupId ?? '—'}${tail}`;
      if (refreshed && !refreshed.ok) message.warning(text);
      else message.success(text);
      await load();
    }
  };

  const onImported = async (): Promise<void> => {
    if (draft.count > 0 && !window.confirm(`有 ${draft.count} 处未保存的修改，导入刷新后将丢失。确定刷新？`)) return;
    await load();
  };

  const addCountry = (): void => {
    draft.add({
      国家编码: '',
      国家名: '',
      区域: regionFilter || '',
      币种: '',
      默认平台: '',
      ...Object.fromEntries(MAIN_MODEL_COLS.map((c) => [c, ''])),
    });
  };

  const textCol = (title: string, col: string, width: number, placeholder = '', opts?: { tnum?: boolean; emptyText?: string }) => ({
    title,
    dataIndex: col,
    width,
    render: (v: string, r: TableRow) => (
      <ReadOnlyEditCell
        value={v ?? ''}
        canEdit={canEdit}
        ariaLabel={title}
        placeholder={placeholder}
        emptyText={opts?.emptyText ?? '—'}
        tnum={opts?.tnum}
        initialEditing={rowKeyOf(r).startsWith('__new_')}
        onChange={(next) => draft.edit(rowKeyOf(r), { [col]: next })}
      />
    ),
  });

  const modelCol = (title: string, col: string, width: number) => ({
    title,
    dataIndex: col,
    width,
    render: (v: string, r: TableRow) => (
      <ReadOnlyEditCell
        value={v ?? ''}
        canEdit={canEdit}
        ariaLabel={title}
        placeholder="输入或选取产品型号"
        emptyText="—"
        initialEditing={rowKeyOf(r).startsWith('__new_')}
        onChange={(next) => draft.edit(rowKeyOf(r), { [col]: next })}
        renderEditor={({ value, setValue, commitNow, cancel, autoFocus, ariaLabel, placeholder }) => (
          <CanonicalModelSelect
            value={value}
            onChange={setValue}
            onAdopt={(opt) => commitNow(opt.model)}
            industry={col.replace('默认主品·', '')}
            placeholder={placeholder}
            ariaLabel={ariaLabel}
            autoFocus={autoFocus}
            inlineHint={false}
            onBlur={() => commitNow()}
            onPressEnter={() => commitNow()}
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
  });

  const showStatusCol = draft.count > 0 || draft.results.size > 0;

  return (
    <>
      <AdminFilterBar>
        <Select
          size="small"
          popupMatchSelectWidth={false}
          aria-label="区域筛选"
          value={regionFilter}
          onChange={setRegionFilter}
          style={{ width: 98 }}
          options={[{ value: '', label: '全部区域' }, ...regions.map((x) => ({ value: x, label: x }))]}
        />
        <Input
          allowClear
          size="small"
          aria-label="搜索国家配置"
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索国家编码 / 国家名 / 平台 / 默认主品"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: 220 }}
        />
        <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
          共 {formatInt(shown.length)} / {formatInt(draft.rows.length)} 国
        </span>
        <span style={{ flex: 1 }} />
        <Space size={space.xs}>
          {canEdit && (
            <Button size="small" type="primary" icon={<PlusOutlined />} onClick={addCountry}>
              新增国家
            </Button>
          )}
          <TableQuickIO table="国家默认平台" canEdit={canEdit} unsavedCount={draft.count} onImported={onImported} />
        </Space>
      </AdminFilterBar>

      <div className="lpl-admin-content-pad">
        {canEdit && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
        {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
        {loadError && <Alert type="error" showIcon message={`国家默认平台读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

        <Table<TableRow>
          className="lpl-admin-table"
          size="small"
          loading={loading}
          rowKey={rowKeyOf}
          dataSource={shown}
          scroll={{ x: showStatusCol ? 1068 : 996 }}
          pagination={false}
          rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
          columns={[
            {
              title: '国家',
              dataIndex: '国家名',
              width: 92,
              fixed: 'left' as const,
              render: (_: string, r: TableRow) => (
                <CountryIdentityCell
                  row={r}
                  canEdit={canEdit}
                  isNew={rowKeyOf(r).startsWith('__new_')}
                  onEdit={(patch) => draft.edit(rowKeyOf(r), patch)}
                />
              ),
            },
            textCol('区域', '区域', 62, '区域'),
            textCol('币种', '币种', 54, '币种', { tnum: true }),
            textCol('默认平台', '默认平台', 124, '平台名'),
            ...MAIN_MODEL_COLS.map((c) => modelCol(c.replace('默认主品·', '主品·'), c, MAIN_MODEL_WIDTHS[c] ?? 96)),
            ...(showStatusCol ? [{ title: '状态', key: 'st', width: 72, render: (_: unknown, r: TableRow) => statusTagOf(draft, r) }] : []),
            ...(canEdit
              ? [
                  {
                    title: '操作',
                    key: 'op',
                    width: 48,
                    fixed: 'right' as const,
                    render: (_: unknown, r: TableRow) => (
                      <Button
                        size="small"
                        type="text"
                        className="lpl-admin-quiet-danger lpl-row-quiet-action"
                        icon={<DeleteOutlined />}
                        aria-label="删除"
                        onClick={() => void removeCountry(r)}
                      />
                    ),
                  },
                ]
              : []),
          ]}
        />
      </div>
    </>
  );
}

/** 2. 档位阶梯（按产业维护美元分界点） */
function TierLadderTab({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [industryFilter, setIndustryFilter] = useState<string>('');
  const draft = useDraftRows('档位阶梯');
  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setLoadError(null);
    setValidationError(null);
    try {
      const r = await fetchAllRows('档位阶梯');
      if (seq !== reqIdRef.current) return;
      draft.setBase(r.rows);
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setLoadError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(
    () => (industryFilter ? draft.rows.filter((r) => (r['产业'] ?? '') === industryFilter) : draft.rows),
    [draft.rows, industryFilter],
  );

  const usedIndustries = useMemo(() => new Set(draft.rows.map((r) => (r['产业'] ?? '').trim()).filter(Boolean)), [draft.rows]);

  const addTier = (): void => {
    setValidationError(null);
    const targetInd = industryFilter || shown[0]?.['产业'] || DEFAULT_ADMIN_INDUSTRY;
    const existing = draft.rows.find((r) => (r['产业'] ?? '') === targetInd);
    if (existing) {
      draft.edit(rowKeyOf(existing), appendTierToRow(existing));
      message.info(`已为「${targetInd}」追加一档，保存前可继续调整`);
      return;
    }
    draft.add({ 产业: targetInd, 档位: '<200 / 200+', '分界点(美元)': '200' });
  };

  const onSave = async (): Promise<void> => {
    // 保存前逐行校验：防止写错的档位被数据包构建静默丢弃（C-55）
    const errs: string[] = [];
    const seenInd = new Set<string>();
    for (const r of draft.rows) {
      const ind = (r['产业'] ?? '').trim();
      if (ind) {
        if (seenInd.has(ind)) errs.push(`产业「${ind}」重复（每个产业仅保留一行）`);
        seenInd.add(ind);
      }
      if (!draft.dirtyKeys.has(rowKeyOf(r))) continue;
      const err = validateTierLadderRow(r);
      if (err) errs.push(err);
    }
    if (errs.length) {
      // 只出页面顶部的常驻提示，不再同时弹 toast（同一段文字不在一屏里出现两遍）
      setValidationError(errs.join('；'));
      return;
    }
    setValidationError(null);
    const r = await draft.save(`管理台-档位阶梯（${draft.count} 处）`);
    if (r.ok) {
      const refreshed = r.refreshed;
      const tail = refreshed ? (refreshed.ok ? '；价格档位阶梯已刷新' : refreshNote(refreshed)) : '';
      const text = `已保存，备份编号 ${r.backupId ?? '—'}${tail}`;
      if (refreshed && !refreshed.ok) message.warning(text);
      else message.success(text);
      await load();
    }
  };

  const onImported = async (): Promise<void> => {
    if (draft.count > 0 && !window.confirm(`有 ${draft.count} 处未保存的修改，导入刷新后将丢失。确定刷新？`)) return;
    await load();
  };

  const modelCol = (title: string, col: string, width: number) => ({
    title,
    dataIndex: col,
    width,
    render: (v: string, r: TableRow) => (
      <ReadOnlyEditCell
        value={v ?? ''}
        canEdit={canEdit}
        ariaLabel={title}
        placeholder="输入或选取产品型号"
        emptyText="—"
        initialEditing={rowKeyOf(r).startsWith('__new_')}
        onChange={(next) => draft.edit(rowKeyOf(r), { [col]: next })}
        renderEditor={({ value, setValue, commitNow, cancel, autoFocus, ariaLabel, placeholder }) => (
          <CanonicalModelSelect
            value={value}
            onChange={setValue}
            onAdopt={(opt) => commitNow(opt.model)}
            industry={col.replace('默认主品·', '')}
            placeholder={placeholder}
            ariaLabel={ariaLabel}
            autoFocus={autoFocus}
            inlineHint={false}
            onBlur={() => commitNow()}
            onPressEnter={() => commitNow()}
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
  });

  const showStatusCol = draft.count > 0 || draft.results.size > 0;

  return (
    <>
      <AdminFilterBar>
        <Segmented
          size="small"
          aria-label="产业筛选"
          value={industryFilter}
          onChange={(v) => setIndustryFilter(String(v))}
          options={[{ label: '全部', value: '' }, ...ADMIN_INDUSTRIES.map((x) => ({ label: x, value: x }))]}
        />
        <span style={{ flex: 1 }} />
        <Space size={space.xs}>
          {canEdit && (
            <Button size="small" type="primary" icon={<PlusOutlined />} onClick={addTier}>
              新增档位
            </Button>
          )}
          <TableQuickIO table="档位阶梯" canEdit={canEdit} unsavedCount={draft.count} onImported={onImported} />
        </Space>
      </AdminFilterBar>

      <div className="lpl-admin-content-pad">
        {canEdit && (
          <DirtyBar
            count={draft.count}
            saving={draft.saving}
            onSave={() => void onSave()}
            onDiscard={() => {
              setValidationError(null);
              draft.discard();
            }}
          />
        )}
        {validationError && <Alert type="error" showIcon message={validationError} style={{ marginBottom: space.md }} />}
        {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
        {loadError && <Alert type="error" showIcon message={`档位阶梯读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

        <Table<TableRow>
          className="lpl-admin-table"
          size="small"
          loading={loading}
          rowKey={rowKeyOf}
          dataSource={shown}
          pagination={false}
          rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
          columns={[
            {
              title: '产业',
              dataIndex: '产业',
              width: 120,
              render: (v: string, r) =>
                canEdit && rowKeyOf(r).startsWith('__new_') ? (
                  <Select
                    size="small"
                    popupMatchSelectWidth={false}
                    value={v}
                    options={ADMIN_INDUSTRIES.filter((x) => x === v || !usedIndustries.has(x)).map((x) => ({ value: x, label: x }))}
                    onChange={(val) => {
                      setValidationError(null);
                      draft.edit(rowKeyOf(r), { 产业: val });
                    }}
                    style={{ width: 100 }}
                    aria-label="产业"
                  />
                ) : (
                  <span style={{ fontWeight: 500, color: color.ink }}>{v}</span>
                ),
            },
            {
              title: '档位',
              dataIndex: '档位',
              width: 280,
              render: (v: string, r) => (
                <ReadOnlyEditCell
                  value={v ?? ''}
                  canEdit={canEdit}
                  ariaLabel="档位"
                  tnum
                  initialEditing={rowKeyOf(r).startsWith('__new_')}
                  onChange={(next) => {
                    setValidationError(null);
                    draft.edit(rowKeyOf(r), { 档位: next });
                  }}
                />
              ),
            },
            {
              title: '分界点（美元）',
              dataIndex: '分界点(美元)',
              render: (v: string, r) => (
                <ReadOnlyEditCell
                  value={v ?? ''}
                  canEdit={canEdit}
                  ariaLabel="分界点(美元)"
                  tnum
                  initialEditing={rowKeyOf(r).startsWith('__new_')}
                  onChange={(next) => {
                    setValidationError(null);
                    draft.edit(rowKeyOf(r), { '分界点(美元)': next });
                  }}
                />
              ),
            },
            ...(showStatusCol ? [{ title: '状态', key: 'st', width: 72, render: (_: unknown, r: TableRow) => statusTagOf(draft, r) }] : []),
            ...(canEdit
              ? [
                  {
                    title: '操作',
                    key: 'op',
                    width: 112,
                    render: (_: unknown, r: TableRow) => (
                      <Space size={4}>
                        <Button
                          size="small"
                          type="link"
                          style={{ padding: '0 4px' }}
                          onClick={() => {
                            setValidationError(null);
                            draft.edit(rowKeyOf(r), appendTierToRow(r));
                          }}
                        >
                          + 加一档
                        </Button>
                        <Button
                          size="small"
                          type="text"
                          className="lpl-admin-quiet-danger lpl-row-hover-reveal"
                          icon={<DeleteOutlined />}
                          aria-label="删除"
                          onClick={() => draft.remove(rowKeyOf(r))}
                        />
                      </Space>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </div>
    </>
  );
}

/** 3. 时间匹配（周 / 起止日 / 月 / 季） */
function TimeMappingTab({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [yearFilter, setYearFilter] = useState<string>('');
  const [query, setQuery] = useState('');
  const draft = useDraftRows('时间匹配');
  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setLoadError(null);
    setValidationError(null);
    try {
      const r = await fetchAllRows('时间匹配');
      if (seq !== reqIdRef.current) return;
      draft.setBase([...r.rows].sort((a, b) => (b['周'] ?? '').localeCompare(a['周'] ?? '')));
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setLoadError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const years = useMemo(
    () => [...new Set(draft.rows.map((r) => (r['周'] ?? '').slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))].sort((a, b) => b.localeCompare(a)),
    [draft.rows],
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return draft.rows.filter((r) => {
      if (yearFilter && !(r['周'] ?? '').startsWith(yearFilter)) return false;
      if (!q) return true;
      return (
        (r['周'] ?? '').toLowerCase().includes(q) ||
        (r['月'] ?? '').toLowerCase().includes(q) ||
        (r['季'] ?? '').toLowerCase().includes(q) ||
        (r['起始日(周一)'] ?? '').toLowerCase().includes(q) ||
        (r['结束日(周日)'] ?? '').toLowerCase().includes(q)
      );
    });
  }, [draft.rows, yearFilter, query]);

  const onSave = async (): Promise<void> => {
    const errs: string[] = [];
    for (const r of draft.rows) {
      if (!draft.dirtyKeys.has(rowKeyOf(r))) continue;
      const err = validateTimeMappingRow(r);
      if (err) errs.push(err);
    }
    if (errs.length) {
      // 只出页面顶部的常驻提示，不再同时弹 toast（同一段文字不在一屏里出现两遍）
      setValidationError(errs.join('；'));
      return;
    }
    setValidationError(null);
    const r = await draft.save(`管理台-时间匹配（${draft.count} 处）`);
    if (r.ok) {
      const refreshed = r.refreshed;
      const tail = refreshed ? (refreshed.ok ? '；周/月/季时间轴已刷新' : refreshNote(refreshed)) : '';
      const text = `已保存，备份编号 ${r.backupId ?? '—'}${tail}`;
      if (refreshed && !refreshed.ok) message.warning(text);
      else message.success(text);
      await load();
    }
  };

  const onImported = async (): Promise<void> => {
    if (draft.count > 0 && !window.confirm(`有 ${draft.count} 处未保存的修改，导入刷新后将丢失。确定刷新？`)) return;
    await load();
  };

  const editCell = (col: string, width: number, placeholder = '') => ({
    title: col,
    dataIndex: col,
    width,
    render: (v: string, r: TableRow) => (
      <ReadOnlyEditCell
        value={v ?? ''}
        canEdit={canEdit}
        ariaLabel={col}
        placeholder={placeholder}
        tnum
        initialEditing={rowKeyOf(r).startsWith('__new_')}
        onChange={(next) => {
          setValidationError(null);
          const norm = col === '月' ? next.trim().replace(/^(\d{4})-(\d{2})$/, '$1$2') : next;
          draft.edit(rowKeyOf(r), { [col]: norm });
        }}
      />
    ),
  });

  const modelCol = (title: string, col: string, width: number) => ({
    title,
    dataIndex: col,
    width,
    render: (v: string, r: TableRow) => (
      <ReadOnlyEditCell
        value={v ?? ''}
        canEdit={canEdit}
        ariaLabel={title}
        placeholder="输入或选取产品型号"
        emptyText="—"
        initialEditing={rowKeyOf(r).startsWith('__new_')}
        onChange={(next) => draft.edit(rowKeyOf(r), { [col]: next })}
        renderEditor={({ value, setValue, commitNow, cancel, autoFocus, ariaLabel, placeholder }) => (
          <CanonicalModelSelect
            value={value}
            onChange={setValue}
            onAdopt={(opt) => commitNow(opt.model)}
            industry={col.replace('默认主品·', '')}
            placeholder={placeholder}
            ariaLabel={ariaLabel}
            autoFocus={autoFocus}
            inlineHint={false}
            onBlur={() => commitNow()}
            onPressEnter={() => commitNow()}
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
  });

  const showStatusCol = draft.count > 0 || draft.results.size > 0;

  return (
    <>
      <AdminFilterBar>
        <Select
          size="small"
          popupMatchSelectWidth={false}
          aria-label="年份筛选"
          value={yearFilter}
          onChange={setYearFilter}
          style={{ width: 92 }}
          options={[{ value: '', label: '全部年份' }, ...years.map((y) => ({ value: y, label: `${y} 年` }))]}
        />
        <Input
          allowClear
          size="small"
          aria-label="搜索周次"
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索周次（如 YYYYWW）/ 月 / 季 / 日期"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: 220 }}
        />
        <span style={{ flex: 1 }} />
        <Space size={space.xs}>
          {canEdit && (
            <Button
              size="small"
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => {
                setValidationError(null);
                draft.add({ 周: '', '起始日(周一)': '', '结束日(周日)': '', 月: '', 季: '' });
              }}
            >
              新增周次
            </Button>
          )}
          <TableQuickIO table="时间匹配" canEdit={canEdit} unsavedCount={draft.count} onImported={onImported} />
        </Space>
      </AdminFilterBar>

      <div className="lpl-admin-content-pad">
        {canEdit && (
          <DirtyBar
            count={draft.count}
            saving={draft.saving}
            onSave={() => void onSave()}
            onDiscard={() => {
              setValidationError(null);
              draft.discard();
            }}
          />
        )}
        {validationError && <Alert type="error" showIcon message={validationError} style={{ marginBottom: space.md }} />}
        {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
        {loadError && <Alert type="error" showIcon message={`时间匹配读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

        <Table<TableRow>
          className="lpl-admin-table"
          size="small"
          loading={loading}
          rowKey={rowKeyOf}
          dataSource={shown}
          pagination={{ defaultPageSize: 50, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {formatInt(t)} 周</span> }}
          rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
          columns={[
            // 占位符只写格式，不写具体某一年（审计 C-59）
            editCell('周', 120, 'YYYYWW'),
            editCell('起始日(周一)', 140, 'YYYY-MM-DD'),
            editCell('结束日(周日)', 140, 'YYYY-MM-DD'),
            editCell('月', 110, 'YYYYMM'),
            editCell('季', 110, 'YYYYQn'),
            ...(showStatusCol ? [{ title: '状态', key: 'st', width: 72, render: (_: unknown, r: TableRow) => statusTagOf(draft, r) }] : []),
            ...(canEdit
              ? [
                  {
                    title: '操作',
                    key: 'op',
                    width: 56,
                    render: (_: unknown, r: TableRow) => (
                      <Button
                        size="small"
                        type="text"
                        className="lpl-admin-quiet-danger lpl-row-hover-reveal"
                        icon={<DeleteOutlined />}
                        aria-label="删除"
                        onClick={() => draft.remove(rowKeyOf(r))}
                      />
                    ),
                  },
                ]
              : []),
          ]}
        />
      </div>
    </>
  );
}

/** 4. 链接运营表（分页筛选浏览 + 快捷导入导出） */
function LinkOpsTab({ canEdit }: { canEdit: boolean }) {
  const [country, setCountry] = useState('');
  const [industry, setIndustry] = useState<string>(DEFAULT_ADMIN_INDUSTRY);
  const [platform, setPlatform] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<TableRow[]>([]);
  const [total, setTotal] = useState(0);

  const configVersion = useConfigVersion();
  const countries = useMemo(() => countryOptions(), [configVersion]);
  const pageSize = 50;

  const queryParams: QueryParams = useMemo(() => {
    const filters: Record<string, string> = {};
    if (country) filters['国家'] = country;
    if (industry) filters['产业'] = industry;
    if (platform.trim()) filters['平台'] = platform.trim();
    return {
      filters,
      q: q.trim() || undefined,
      offset: (page - 1) * pageSize,
      limit: pageSize,
    };
  }, [country, industry, platform, q, page]);

  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const r = await queryTable('链接运营表', queryParams);
      if (seq !== reqIdRef.current) return;
      setRows(r.rows);
      setTotal(r.total);
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
  }, [queryParams]);

  useEffect(() => {
    void load();
  }, [load]);

  const linkCols = ['链接1', '链接2', '链接3', '链接4', '链接5', '链接6', '链接7', '链接8', '链接9', '链接10', '链接11', '链接12'];

  return (
    <>
      <AdminFilterBar>
        <Select
          size="small"
          popupMatchSelectWidth={false}
          aria-label="国家筛选"
          value={country}
          onChange={(v) => {
            setCountry(v);
            setPage(1);
          }}
          style={{ width: 104 }}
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
            setIndustry(v);
            setPage(1);
          }}
          style={{ width: 86 }}
          options={ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }))}
        />
        <Input
          allowClear
          size="small"
          aria-label="平台精确筛选"
          placeholder="平台精确名"
          value={platform}
          onChange={(e) => {
            setPlatform(e.target.value);
            setPage(1);
          }}
          style={{ width: 112 }}
        />
        <Input
          allowClear
          size="small"
          aria-label="搜索链接运营表"
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索品牌 / 型号 / 链接"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          style={{ width: 186 }}
        />
        <span style={{ flex: 1 }} />
        <TableQuickIO table="链接运营表" canEdit={canEdit} filteredQuery={queryParams} onImported={load} />
      </AdminFilterBar>

      <div className="lpl-admin-content-pad">
        {error && <Alert type="error" showIcon message={`链接运营表读取失败：${error}`} style={{ marginBottom: space.md }} />}

        <Table<TableRow>
          className="lpl-admin-table"
          size="small"
          loading={loading}
          rowKey={(r, i) => r['行ID'] || `${r['国家']}-${r['平台']}-${r['型号']}-${i}`}
          dataSource={rows}
          scroll={{ x: 1080 }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: false,
            onChange: setPage,
            showTotal: (t) => <span className="tnum">共 {formatInt(t)} 行</span>,
          }}
          columns={[
            { title: '国家', dataIndex: '国家', width: 96, render: (v: string) => countryNameOf(v) },
            { title: '产业', dataIndex: '产业', width: 72 },
            { title: '平台', dataIndex: '平台', width: 120, ellipsis: true },
            { title: '品牌', dataIndex: '品牌', width: 96, render: (v: string) => brandLabelOf(v) },
            { title: '型号', dataIndex: '型号', width: 180, ellipsis: true },
            {
              title: '配置',
              key: 'cfg',
              width: 140,
              ellipsis: true,
              render: (_: unknown, r) => [r['配置1'], r['配置2'], r['次要配置·网络制式'], r['次要配置·材质']].filter(Boolean).join(' · ') || '—',
            },
            {
              title: '监控链接',
              key: 'links',
              render: (_: unknown, r) => {
                const urls = linkCols.map((c) => (r[c] ?? '').trim()).filter(Boolean);
                if (!urls.length) return <span style={{ color: color.mute }}>无链接</span>;
                return (
                  <LinkList urls={urls} />
                );
              },
            },
            {
              title: '采集行数',
              dataIndex: '采集行数',
              width: 84,
              align: 'right',
              render: (v: string) => <span className="tnum" style={numStyle}>{v ? formatInt(Number(v) || 0) : '0'}</span>,
            },
          ]}
        />
      </div>
    </>
  );
}

/** 5. 销量表（分页筛选浏览 + 快捷导入导出） */
function SalesTab({ canEdit }: { canEdit: boolean }) {
  const [country, setCountry] = useState('');
  const [industry, setIndustry] = useState<string>(DEFAULT_ADMIN_INDUSTRY);
  const [week, setWeek] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<TableRow[]>([]);
  const [total, setTotal] = useState(0);

  const configVersion = useConfigVersion();
  const countries = useMemo(() => countryOptions(), [configVersion]);
  const pageSize = 50;

  const queryParams: QueryParams = useMemo(() => {
    const filters: Record<string, string> = {};
    if (country) filters['国家'] = country;
    if (industry) filters['产业'] = industry;
    if (week.trim()) filters['周'] = week.trim();
    return {
      filters,
      q: q.trim() || undefined,
      sort: '周',
      desc: true,
      offset: (page - 1) * pageSize,
      limit: pageSize,
    };
  }, [country, industry, week, q, page]);

  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const r = await queryTable('销量表', queryParams);
      if (seq !== reqIdRef.current) return;
      setRows(r.rows);
      setTotal(r.total);
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
  }, [queryParams]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <AdminFilterBar>
        <Select
          size="small"
          popupMatchSelectWidth={false}
          aria-label="国家筛选"
          value={country}
          onChange={(v) => {
            setCountry(v);
            setPage(1);
          }}
          style={{ width: 104 }}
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
            setIndustry(v);
            setPage(1);
          }}
          style={{ width: 86 }}
          options={ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }))}
        />
        <Input
          allowClear
          size="small"
          aria-label="周筛选"
          placeholder="YYYYWW"
          value={week}
          onChange={(e) => {
            setWeek(e.target.value);
            setPage(1);
          }}
          style={{ width: 132 }}
        />
        <Input
          allowClear
          size="small"
          aria-label="搜索销量表"
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索品牌 / 型号 / 来源"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          style={{ width: 208 }}
        />
        <span style={{ flex: 1 }} />
        <TableQuickIO table="销量表" canEdit={canEdit} filteredQuery={queryParams} onImported={load} />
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
        {error && <Alert type="error" showIcon message={`销量表读取失败：${error}`} style={{ marginBottom: space.md }} />}

        <Table<TableRow>
          className="lpl-admin-table"
          size="small"
          loading={loading}
          rowKey={(r, i) => r['行ID'] || `${r['周']}-${r['国家']}-${r['型号']}-${i}`}
          dataSource={rows}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: false,
            onChange: setPage,
            showTotal: (t) => <span className="tnum">共 {formatInt(t)} 行</span>,
          }}
          columns={[
            { title: '周', dataIndex: '周', width: 96, render: (v: string) => <span className="tnum">{weekLabel(v)}</span> },
            { title: '国家', dataIndex: '国家', width: 100, render: (v: string) => countryNameOf(v) },
            { title: '产业', dataIndex: '产业', width: 72 },
            { title: '品牌', dataIndex: '品牌', width: 100, render: (v: string) => brandLabelOf(v) },
            { title: '型号', dataIndex: '型号', width: 200, ellipsis: true },
            {
              title: '配置',
              key: 'cfg',
              width: 148,
              ellipsis: true,
              render: (_: unknown, r) => [r['配置1'], r['配置2'], r['配置3'], r['配置4']].filter(Boolean).join(' · ') || '—',
            },
            {
              title: '销量',
              dataIndex: '销量',
              width: 100,
              align: 'right',
              render: (v: string) => <span className="tnum" style={numStyle}>{v ? formatInt(Number(v) || 0) : '0'}</span>,
            },
            { title: '来源', dataIndex: '来源', width: 140, ellipsis: true },
          ]}
        />
      </div>
    </>
  );
}

/** 上次停留的子页（本机标签页级）：刷新后回到原来那个子页，而不是每次回到第一个（审计 C-59） */
const MASTER_TAB_KEY = 'LPL3.admin.masterTab';
const readStoredTab = (): MasterTab => {
  try {
    const v = window.sessionStorage.getItem(MASTER_TAB_KEY);
    return MASTER_TABS.includes(v as MasterTab) ? (v as MasterTab) : MASTER_TABS[0];
  } catch {
    return MASTER_TABS[0];
  }
};

export default function MasterTablesPage({ canEdit }: { canEdit: boolean }) {
  const [tab, setTab] = useState<MasterTab>(readStoredTab);

  const switchTab = (next: MasterTab): void => {
    if (next === tab) return;
    if (!confirmLeave()) return;
    setTab(next);
    try {
      window.sessionStorage.setItem(MASTER_TAB_KEY, next);
    } catch {
      /* 存储不可用：只影响刷新后回到哪个子页 */
    }
  };

  return (
    <AdminProvider>
      <div className="lpl-admin-page">
        <AdminPageHeader
          title="国家与基础表"
          extra={
            <Segmented
              size="small"
              aria-label="基础表切换"
              value={tab}
              onChange={(v) => switchTab(v as MasterTab)}
              options={MASTER_TABS.map((t) => ({ label: t, value: t }))}
            />
          }
        />
        {tab === '国家默认平台' && <CountryPlatformTab canEdit={canEdit} />}
        {tab === '档位阶梯' && <TierLadderTab canEdit={canEdit} />}
        {tab === '时间匹配' && <TimeMappingTab canEdit={canEdit} />}
        {tab === '链接运营表' && <LinkOpsTab canEdit={canEdit} />}
        {tab === '销量表' && <SalesTab canEdit={canEdit} />}
      </div>
    </AdminProvider>
  );
}
