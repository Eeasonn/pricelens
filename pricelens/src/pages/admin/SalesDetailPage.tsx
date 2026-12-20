// ============================================================
// 数据管理台 · 销量明细（独立分页维护页）：
//  · 分页读取 销量表（queryTable('销量表', ...)，默认按 周 倒序，每页 50 行），避免全表拉取 9 万+ 行卡顿；
//  · 顶部汇总徽标（总记录数 / 覆盖国家 / 覆盖周数 / 合计销量 tnum）；
//  · 筛选：国家 / 产业 / 品牌 / 周次（支持多选） / 关键词搜索；
//  · 完整 CRUD（canEdit && isServiceMode()）：useDraftRows + DirtyBar + 行内编辑（周 / 配置1..5 / 销量 / 来源）
//    + 新增销量弹窗 + 删除行 + TableQuickIO 导入导出，保存写回 销量表 → refreshPack()。
//  · 静态预览包不含销量原表：展示 sales-static-readonly-notice 提示，只读降级不报错。
// ============================================================
import { CONFIG_SLOTS } from '../../dataModel/productConfig';
import ProductConfigFields, { clearConfig, fieldsForIndustry } from './ProductConfigFields';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, AutoComplete, Button, Empty, Input, InputNumber, Modal, Select, Space, Table, Tooltip } from 'antd';
import { DeleteOutlined, EditOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { dimProduct, dimRegion, dimTime, factSalesWeekly } from '../../data';
import { apiErrorText, fetchAllRows, queryTable, refreshNote, refreshPack, rowsToCsv, writeRows, type QueryParams, type TableRow } from '../../data/adminApi';
import { useConfigVersion } from '../../state/benchmark';
import { brandLabelOf } from '../../components/BrandMark';
import { canEditConfig, isStaticReadOnly, useRole } from '../../access/role';
import { isServiceMode } from '../../data/serviceMode';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import { productDisplayName } from '../../dataModel/displayName';
import RegionCountrySelect, { buildRegionOptions } from '../../components/FilterBar/RegionCountrySelect';
import { useInlineEditGuard } from '../../components/editGuard';
import { pendingActionText } from '../../components/dirtyCopy';
import type { Industry } from '../../dataModel/types';
import { downloadXlsx } from '../../dataModel/xlsx';
import { color, radius, space } from '../../theme/tokens';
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
  localStamp,
  numStyle,
  saveBlob,
  weekLabel,
} from './adminUi';
import { ADMIN_INDUSTRIES, ADMIN_INDUSTRY_ENTRIES, DEFAULT_ADMIN_INDUSTRY } from './adminIndustries';
import { CanonicalModelSelect, normalizeBrandAlias, normalizeEntityKey } from './CanonicalFieldControls';
import TableQuickIO from './TableQuickIO';
import { rowKeyOf, useDraftRows } from './useDraftRows';

const PAGE_SIZE = 50;
const WEEK_RE = /^\d{4}W(0[1-9]|[1-4]\d|5[0-3])$/;

const ReqStar = () => (
  <span aria-hidden style={{ color: color.error, marginLeft: 2 }}>
    *
  </span>
);

/** 规范化周次输入：支持 202648 / 2026w48 / 2026-W48 → 2026W48 */
export function normalizeSalesWeekInput(raw: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  const m = /^(\d{4})[-\s/]*[wW]?(\d{2})$/.exec(trimmed);
  if (m) {
    const candidate = `${m[1]}W${m[2]}`;
    if (WEEK_RE.test(candidate)) return candidate;
  }
  return trimmed;
}

const normWeek = (w: string): string => {
  const normalized = normalizeSalesWeekInput(w);
  return normalized ? weekLabel(normalized) : '';
};
export const SALES_TABLE_COLUMNS: string[] = ['行ID', '周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '销量', '来源'];
const SOURCE_OPTIONS = [
  { value: 'PSI', label: 'PSI' },
  { value: '模拟', label: '模拟' },
  { value: '', label: '未标注' },
];

/** 校验「销量表」单行（与 server/validate.py 同口径）：必填列、周格式、正数销量、来源取值 */
export function validateSalesRow(r: TableRow): string | null {
  const rawWeek = (r['周'] ?? '').trim();
  if (!rawWeek) return '周次不能为空';
  const week = normalizeSalesWeekInput(rawWeek);
  if (!WEEK_RE.test(week)) return `周次「${rawWeek}」格式须为 YYYYWW（如 2026W48）`;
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
  const activeEditRef = useRef(false);
  const editGuard = useInlineEditGuard();

  const start = (): void => {
    if (!canEdit) return;
    editGuard.start();
    activeEditRef.current = true;
    setDraftVal(value);
    setEditing(true);
  };

  const cancel = (): void => {
    editGuard.cancel();
    activeEditRef.current = false;
    setDraftVal(value);
    setEditing(false);
  };

  const commit = (): void => {
    if (!activeEditRef.current) return;
    activeEditRef.current = false;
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
        onBlur={() => editGuard.handleBlur(commit)}
        onKeyDown={(e) => editGuard.handleKeyDown(e, { submit: commit, cancel })}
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

/** 配置1..5 单元格：编辑中本地暂存，Enter 或组合区域离开时合并写入一次，Esc 恢复原值 */
function SalesConfigCell({
  row,
  canEdit,
  onEdit,
}: {
  row: TableRow;
  canEdit: boolean;
  onEdit: (patch: Record<string, string>) => void;
}) {
  const fields = fieldsForIndustry(row['产业']);
  const columns = CONFIG_SLOTS;
  const originalCfg = (): Record<string, string> => Object.fromEntries(columns.map((col) => [col, row[col] ?? '']));
  const [editing, setEditing] = useState(false);
  const [draftCfg, setDraftCfg] = useState<Record<string, string>>(originalCfg);
  const activeEditRef = useRef(false);
  const editGuard = useInlineEditGuard();
  const summary = columns.map((col) => (row[col] ?? '').trim()).filter(Boolean).join(' · ');

  const start = (): void => {
    if (!canEdit) return;
    editGuard.start();
    activeEditRef.current = true;
    setDraftCfg(originalCfg());
    setEditing(true);
  };
  const cancel = (): void => {
    editGuard.cancel();
    activeEditRef.current = false;
    setDraftCfg(originalCfg());
    setEditing(false);
  };
  const commit = (): void => {
    if (!activeEditRef.current) return;
    activeEditRef.current = false;
    setEditing(false);
    if (columns.some((col) => (draftCfg[col] ?? '') !== (row[col] ?? ''))) {
      onEdit(Object.fromEntries(columns.map((col) => [col, draftCfg[col] ?? ''])));
    }
  };

  if (canEdit && editing) {
    return (
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 4 }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) editGuard.handleBlur(commit);
        }}
      >
        {fields.map(({ slot: col, label }, i) => (
          <Input
            key={col}
            size="small"
            autoFocus={i === 0}
            aria-label={col}
            placeholder={col === '配置5' ? '特殊颜色' : label}
            value={draftCfg[col] ?? ''}
            onChange={(e) => setDraftCfg((prev) => ({ ...prev, [col]: e.target.value }))}
            onKeyDown={(e) => editGuard.handleKeyDown(e, { submit: commit, cancel })}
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
    <div className="lpl-ro-cell" title={summary || '未设置，双击编辑'} onDoubleClick={start}>
      <span className="lpl-ro-cell-text" style={{ color: summary ? color.ink : color.mute }}>
        {summary || '—'}
      </span>
      <button
        type="button"
        className="lpl-ro-cell-edit"
        aria-label="编辑配置"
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

export interface SalesDetailPageProps {
  canEdit?: boolean;
  scopeCountry?: string;
  scopeIndustry?: Industry | string;
  onScopeChange?: (patch: { countryCode?: string; industry?: Industry }) => void;
}

function resolveSalesIndustry(raw?: Industry | string): string {
  if (!raw) return DEFAULT_ADMIN_INDUSTRY;
  const zh = INDUSTRY_LABELS[raw as Industry] ?? String(raw);
  return ADMIN_INDUSTRIES.includes(zh) ? zh : DEFAULT_ADMIN_INDUSTRY;
}

export default function SalesDetailPage({ canEdit, scopeCountry, scopeIndustry, onScopeChange }: SalesDetailPageProps) {
  const { message } = App.useApp();
  const role = useRole();
  const effectiveCanEdit = canEdit ?? canEditConfig(role);
  const editable = effectiveCanEdit && isServiceMode();

  const [country, setCountry] = useState(() => scopeCountry ?? '');
  const [industry, setIndustry] = useState<string>(() => resolveSalesIndustry(scopeIndustry));
  const [brand, setBrand] = useState('');
  const [weeks, setWeeks] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [serverTotal, setServerTotal] = useState(0);
  const [savedRows, setSavedRows] = useState<TableRow[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [selectAllBusy, setSelectAllBusy] = useState(false);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchDeleteBusy, setBatchDeleteBusy] = useState(false);
  const selectAllSeqRef = useRef(0);
  const selectAllBusyRef = useRef(false);
  const batchDeleteBusyRef = useRef(false);
  const mountedRef = useRef(true);
  const discardFallbackRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      selectAllSeqRef.current += 1;
    };
  }, []);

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
    配置5: '',
    销量: '',
    来源: 'PSI',
  });

  const reloadSalesRef = useRef<() => Promise<void>>(async () => {});
  const draft = useDraftRows('销量表', {
    rowLabelOf: (r) => [countryNameOf(r['国家'] ?? ''), r['品牌'] ? brandLabelOf(r['品牌']) : '', r['型号'], weekLabel(r['周'] ?? '')].filter(Boolean).join(' · '),
    onReload: () => reloadSalesRef.current(),
  });
  const setDraftBase = draft.setBase;

  const configVersion = useConfigVersion();
  const countries = useMemo(() => countryOptions(), [configVersion]);

  useEffect(() => {
    if (scopeCountry === undefined || draft.count > 0) return;
    setCountry((prev) => (prev === scopeCountry ? prev : scopeCountry));
  }, [scopeCountry, draft.count]);

  useEffect(() => {
    if (scopeIndustry === undefined || draft.count > 0) return;
    const nextInd = resolveSalesIndustry(scopeIndustry);
    setIndustry((prev) => (prev === nextInd ? prev : nextInd));
  }, [scopeIndustry, draft.count]);

  const allWeeksAsc = useMemo(() => {
    const s = new Set<string>();
    for (const t of dimTime) {
      const w = normWeek(t.week_id);
      if (w) s.add(w);
    }
    for (const r of draft.rows) {
      const w = normWeek(r['周'] ?? '');
      if (w) s.add(w);
    }
    return [...s].sort();
  }, [configVersion, draft.rows]);

  const weekOptions = useMemo(() => [...allWeeksAsc].reverse(), [allWeeksAsc]);

  const brandsForIndustry = useCallback(
    (ind: string): string[] => {
      void configVersion;
      const s = new Set<string>();
      for (const p of dimProduct) {
        const pInd = INDUSTRY_LABELS[p.industry] ?? p.industry;
        if (!ind || pInd === ind) s.add(p.brand);
      }
      for (const r of draft.rows) {
        if (!ind || (r['产业'] ?? '').trim() === ind) {
          const b = (r['品牌'] ?? '').trim();
          if (b) s.add(b);
        }
      }
      if (s.size === 0 && ind) {
        for (const p of dimProduct) s.add(p.brand);
      }
      return [...s].sort((a, b) => a.localeCompare(b, 'en'));
    },
    [configVersion, draft.rows],
  );

  const brandOptions = useMemo(() => brandsForIndustry(industry), [brandsForIndustry, industry]);

  const addModelSpec1Options = useMemo(() => {
    void configVersion;
    const targetModelNk = normalizeEntityKey(addForm.型号);
    if (!targetModelNk) return [];
    const targetBrandCanon = normalizeBrandAlias(addForm.品牌).toLowerCase();
    const targetInd = addForm.产业.trim();
    const specs = new Set<string>();
    for (const p of dimProduct) {
      if (targetInd && (INDUSTRY_LABELS[p.industry] ?? p.industry) !== targetInd) continue;
      if (targetBrandCanon && normalizeBrandAlias(p.brand).toLowerCase() !== targetBrandCanon) continue;
      if (normalizeEntityKey(p.model_name) !== targetModelNk) continue;
      const c1 = (p.cat1 ?? '').trim();
      if (c1) specs.add(c1);
    }
    return [...specs].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  }, [configVersion, addForm.产业, addForm.品牌, addForm.型号]);

  const countryPickerOptions = useMemo(() => buildRegionOptions(dimRegion.filter((r) => r.enabled)), [configVersion]);
  const countrySelectOptions = useMemo(() => [
    { value: 'ALL', label: '全部国家' },
    ...countryPickerOptions,
  ], [countryPickerOptions]);
  const countrySelectPath = useMemo(() => {
    if (!country) return ['ALL'];
    const selected = dimRegion.find((r) => r.country_code === country);
    return selected ? [selected.region_code, selected.country_code] : [country];
  }, [country, configVersion]);

  const knownMarketingByModel = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of dimProduct) {
      const ind = INDUSTRY_LABELS[p.industry] ?? p.industry;
      const k = `${ind}\u001f${p.brand}\u001f${p.model_name}`;
      if (!m.has(k)) m.set(k, productDisplayName(p));
    }
    return m;
  }, [configVersion]);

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
      ...(isMultiGapWeeks ? {} : { offset: (page - 1) * PAGE_SIZE, limit: PAGE_SIZE }),
    };
  }, [country, industry, brand, weeks, q, page, isMultiGapWeeks]);

  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      let r: { total: number; rows: TableRow[]; tablesVersion?: string | null };
      if (isMultiGapWeeks) {
        const PAGE_CHUNK = 2000;
        const rows: TableRow[] = [];
        let total = 0;
        let tablesVersion: string | null | undefined;
        let offset = 0;
        while (true) {
          const chunk = await queryTable('销量表', {
            filters: queryParams.filters,
            weekFrom: queryParams.weekFrom,
            weekTo: queryParams.weekTo,
            q: queryParams.q,
            sort: queryParams.sort,
            desc: queryParams.desc,
            offset,
            limit: PAGE_CHUNK,
          });
          if (seq !== reqIdRef.current) return;
          if (tablesVersion && chunk.tablesVersion !== tablesVersion) throw new Error('读取期间销量有改动，请重试');
          tablesVersion = chunk.tablesVersion;
          total = chunk.total;
          for (const row of chunk.rows) rows.push(row);
          if (chunk.rows.length === 0 || rows.length >= total || chunk.rows.length < PAGE_CHUNK) break;
          offset += chunk.rows.length;
        }
        r = { total, rows, tablesVersion };
      } else {
        r = await queryTable('销量表', queryParams);
      }
      if (seq !== reqIdRef.current) return;
      setServerTotal(r.total);
      setSavedRows(r.rows);
      setDraftBase(r.rows, r.tablesVersion);
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
  }, [isMultiGapWeeks, queryParams, setDraftBase]);
  reloadSalesRef.current = load;

  useEffect(() => {
    void load();
    return () => {
      reqIdRef.current += 1;
    };
  }, [load]);

  const displayedRows = useMemo(() => {
    if (!isMultiGapWeeks) return draft.rows;
    const weekSet = new Set(weeks);
    return draft.rows.filter((r) => rowKeyOf(r).startsWith('__new_') || weekSet.has(normWeek(r['周'] ?? '')));
  }, [draft.rows, isMultiGapWeeks, weeks]);

  /** 跳周多选时的已保存全量匹配行（导出仅含勾选的离散周，不混入中间未选周及待保存草稿） */
  const allFilteredRows = useMemo(() => {
    if (!isMultiGapWeeks) return savedRows;
    const weekSet = new Set(weeks);
    return savedRows.filter((r) => weekSet.has(normWeek(r['周'] ?? '')));
  }, [savedRows, isMultiGapWeeks, weeks]);

  const exportMultiGapFiltered = useCallback(
    (format: 'xlsx' | 'csv'): void => {
      const stamp = localStamp().slice(0, 10);
      const baseName = `销量表-筛选-${stamp}`;
      if (format === 'xlsx' && allFilteredRows.length <= 15000) {
        downloadXlsx(
          [{ name: '销量表', rows: [SALES_TABLE_COLUMNS, ...allFilteredRows.map((r) => SALES_TABLE_COLUMNS.map((c) => r[c] ?? ''))] }],
          `${baseName}.xlsx`,
        );
      } else {
        if (format === 'xlsx') {
          message.info(`当前筛选超过 15,000 行（共 ${formatInt(allFilteredRows.length)} 行），已自动改用 UTF-8 CSV 导出`);
        }
        saveBlob(rowsToCsv(SALES_TABLE_COLUMNS, allFilteredRows, { excelSafe: true }), `${baseName}.csv`);
      }
    },
    [allFilteredRows, message],
  );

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
      const wkFilter = weeks.length ? new Set(weeks.map((w) => w.replace('W', ''))) : null;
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
  }, [configVersion, isMultiGapWeeks, displayedRows, serverTotal, addedCount, draft.deleted.size, q, weeks, country, industry, brand]);

  const invalidateSelectAll = useCallback(() => {
    selectAllSeqRef.current += 1;
    selectAllBusyRef.current = false;
    setSelectAllBusy(false);
  }, []);

  const confirmDiscardIfDirty = (): boolean => {
    if (draft.count === 0) return true;
    if (!window.confirm(pendingActionText(draft.count, '切换筛选或翻页'))) return false;
    invalidateSelectAll();
    draft.discard();
    return true;
  };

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
      配置5: '',
      销量: '',
      来源: 'PSI',
    });
    setAddOpen(true);
  };

  const submitAddModal = (): void => {
    const newRow: TableRow = {
      周: normalizeSalesWeekInput(addForm.周),
      国家: addForm.国家.trim(),
      产业: addForm.产业.trim(),
      品牌: addForm.品牌.trim(),
      型号: addForm.型号.trim(),
      配置1: addForm.配置1.trim(),
      配置2: addForm.配置2.trim(),
      配置3: addForm.配置3.trim(),
      配置4: addForm.配置4.trim(),
      配置5: addForm.配置5.trim(),
      销量: addForm.销量.trim(),
      来源: addForm.来源.trim(),
    };
    const err = validateSalesRow(newRow);
    if (err) {
      message.warning(err);
      return;
    }
    draft.add(newRow);
    // 非跳周分页时停留在当前页，避免 setPage(1) 触发 load() -> setDraftBase() 清空待保存草稿
    if (isMultiGapWeeks) setPage(1);
    setAddOpen(false);
  };

  const onDiscard = (): void => {
    invalidateSelectAll();
    draft.discard();
    setSelectedKeys((prev) => prev.filter((k) => !k.startsWith('__new_')));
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
      invalidateSelectAll();
      setSelectedKeys([]);
      await load();
    }
  };

  const showStatusCol = draft.count > 0 || draft.results.size > 0;
  const effectivePageSize = isMultiGapWeeks ? PAGE_SIZE : Math.max(PAGE_SIZE, displayedRows.length);
  const paginationTotal = isMultiGapWeeks ? displayedRows.length : summaryStats.totalCount;

  const filterSig = useMemo(() => JSON.stringify({ country, industry, brand, weeks, q }), [country, industry, brand, weeks, q]);
  useEffect(() => {
    invalidateSelectAll();
    setSelectedKeys([]);
  }, [filterSig, invalidateSelectAll]);

  useEffect(() => {
    if (draft.deleted.size === 0) return;
    setSelectedKeys((prev) => {
      const next = prev.filter((k) => !draft.deleted.has(k));
      return next.length === prev.length ? prev : next;
    });
  }, [draft.deleted]);

  const pageRows = useMemo(
    () => (isMultiGapWeeks ? displayedRows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : displayedRows),
    [displayedRows, isMultiGapWeeks, page],
  );
  const draftRowKeySet = useMemo(() => new Set(draft.rows.map(rowKeyOf)), [draft.rows]);
  const hasOffPageSelection = useMemo(() => selectedKeys.some((k) => !draftRowKeySet.has(k)), [selectedKeys, draftRowKeySet]);

  const selectCurrentPage = (): void => {
    const next = new Set(selectedKeys);
    for (const r of pageRows) next.add(rowKeyOf(r));
    setSelectedKeys([...next]);
  };

  const displayedRowsRef = useRef(displayedRows);
  displayedRowsRef.current = displayedRows;
  const deletedRef = useRef(draft.deleted);
  deletedRef.current = draft.deleted;

  const selectAllFiltered = async (): Promise<void> => {
    if (selectAllBusyRef.current) return;
    if (isMultiGapWeeks || (page === 1 && serverTotal <= PAGE_SIZE)) {
      selectAllSeqRef.current += 1;
      setSelectedKeys(displayedRows.map(rowKeyOf));
      return;
    }
    selectAllBusyRef.current = true;
    const seq = ++selectAllSeqRef.current;
    setSelectAllBusy(true);
    try {
      const all = await fetchAllRows('销量表', {
        filters: queryParams.filters,
        weekFrom: queryParams.weekFrom,
        weekTo: queryParams.weekTo,
        q: queryParams.q,
        sort: queryParams.sort,
        desc: queryParams.desc,
      });
      if (!mountedRef.current || seq !== selectAllSeqRef.current) return;
      const merged: string[] = [];
      const seen = new Set<string>();
      for (const r of displayedRowsRef.current) {
        const k = rowKeyOf(r);
        if (k.startsWith('__new_') && !seen.has(k)) {
          seen.add(k);
          merged.push(k);
        }
      }
      for (const r of all.rows) {
        const k = rowKeyOf(r);
        if (k && !deletedRef.current.has(k) && !seen.has(k)) {
          seen.add(k);
          merged.push(k);
        }
      }
      setSelectedKeys(merged);
    } catch (e) {
      if (!mountedRef.current || seq !== selectAllSeqRef.current) return;
      message.error(apiErrorText(e));
    } finally {
      if (seq === selectAllSeqRef.current) {
        selectAllBusyRef.current = false;
        if (mountedRef.current) setSelectAllBusy(false);
      }
    }
  };

  const openBatchDeleteModal = (): void => {
    if (selectedKeys.length === 0) return;
    if (hasOffPageSelection && !confirmDiscardIfDirty()) return;
    setBatchDeleteOpen(true);
  };

  const confirmBatchDelete = async (): Promise<void> => {
    if (batchDeleteBusyRef.current) return;
    const keys = [...selectedKeys];
    if (!keys.length) {
      setBatchDeleteOpen(false);
      return;
    }
    if (!hasOffPageSelection) {
      const remaining = Math.max(0, paginationTotal - keys.length);
      invalidateSelectAll();
      draft.removeMany(keys);
      setSelectedKeys([]);
      setBatchDeleteOpen(false);
      // 仅本地客户端分页（跳周多选）切页，服务端分页下避免 setPage 触发 load() 清空待保存删除草稿
      if (isMultiGapWeeks && page > 1 && remaining <= (page - 1) * PAGE_SIZE) {
        setPage(Math.max(1, Math.ceil(remaining / PAGE_SIZE)));
      }
      return;
    }
    const unsavedKeys = keys.filter((k) => k.startsWith('__new_'));
    const savedIds = keys.filter((k) => !k.startsWith('__new_'));
    batchDeleteBusyRef.current = true;
    setBatchDeleteBusy(true);
    try {
      if (unsavedKeys.length > 0) draft.removeMany(unsavedKeys);
      if (savedIds.length > 0) {
        const reason = `批量删除销量-${savedIds.length}行`;
        if (draft.baseVersion) await writeRows('销量表', [], savedIds, reason, { expectedVersion: draft.baseVersion });
        else await writeRows('销量表', [], savedIds, reason);
        const ref = await refreshPack();
        const msg = `已批量删除 ${savedIds.length} 条销量记录${refreshNote(ref)}`;
        if (!ref.ok) message.warning(msg);
        else message.success(msg);
      } else if (unsavedKeys.length > 0) {
        message.success(`已移除 ${unsavedKeys.length} 条新增草稿行`);
      }
      invalidateSelectAll();
      setSelectedKeys([]);
      setBatchDeleteOpen(false);
      const remaining = Math.max(0, serverTotal - savedIds.length);
      if (page > 1 && remaining <= (page - 1) * PAGE_SIZE) {
        setPage(Math.max(1, Math.ceil(remaining / PAGE_SIZE)));
      } else {
        await load();
      }
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      batchDeleteBusyRef.current = false;
      if (mountedRef.current) setBatchDeleteBusy(false);
    }
  };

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
              if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">待保存</StatusTag>;
              return null;
            },
          },
        ]
      : []),
    {
      title: (
        <>
          周<ReqStar />
        </>
      ),
      dataIndex: '周',
      key: 'week',
      width: 116,
      render: (v: string, r) => (
        <ReadOnlyEditCell
          value={v ?? ''}
          canEdit={editable}
          ariaLabel="周"
          placeholder="YYYYWww"
          emptyText="—"
          tnum
          onChange={(next) => draft.edit(rowKeyOf(r), { 周: normalizeSalesWeekInput(next) })}
          renderEditor={({ value, setValue, commitNow, cancel, autoFocus, ariaLabel, placeholder }) => (
            <AutoComplete
              size="small"
              popupMatchSelectWidth={false}
              style={{ width: '100%' }}
              value={value}
              options={weekOptions.map((w) => ({ value: w, label: weekLabel(w) }))}
              filterOption={(input, opt) =>
                !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
              }
              onChange={(next) => setValue(String(next ?? ''))}
              onSelect={(val) => commitNow(String(val ?? ''))}
            >
              <Input
                size="small"
                autoFocus={autoFocus}
                aria-label={ariaLabel}
                placeholder={placeholder}
                onBlur={(e) => commitNow(e.currentTarget.value)}
                onPressEnter={(e) => commitNow(e.currentTarget.value, e)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    cancel();
                  }
                }}
              />
            </AutoComplete>
          )}
        />
      ),
    },
    {
      title: (
        <>
          国家<ReqStar />
        </>
      ),
      dataIndex: '国家',
      key: 'country',
      width: 104,
      render: (v: string, r) => {
        const k = rowKeyOf(r);
        if (editable && k.startsWith('__new_')) {
          const selected = dimRegion.find((item) => item.country_code === v);
          return (
            <RegionCountrySelect
              size="small"
              ariaLabel="国家"
              placeholder="国家"
              options={countryPickerOptions}
              value={v ? (selected ? [selected.region_code, selected.country_code] : [v]) : undefined}
              onChange={(path) => draft.edit(k, { 国家: path[path.length - 1] })}
            />
          );
        }
        return <span title={v}>{countryNameOf(v) || '—'}</span>;
      },
    },
    {
      title: (
        <>
          产业<ReqStar />
        </>
      ),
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
      title: (
        <>
          品牌<ReqStar />
        </>
      ),
      dataIndex: '品牌',
      key: 'brand',
      width: 112,
      render: (v: string, r) => {
        const k = rowKeyOf(r);
        if (editable && k.startsWith('__new_')) {
          const rowInd = (r['产业'] ?? '').trim() || industry;
          const isEmpty = !(v ?? '').trim();
          return (
            <ReadOnlyEditCell
              value={v ?? ''}
              canEdit
              ariaLabel="品牌"
              placeholder="品牌"
              emptyText="—"
              initialEditing={isEmpty}
              onChange={(next) => draft.edit(k, { 品牌: next.trim() })}
              renderEditor={({ value, setValue, commitNow, cancel, autoFocus, ariaLabel, placeholder }) => (
                <AutoComplete
                  size="small"
                  popupMatchSelectWidth={false}
                  style={{ width: '100%' }}
                  value={value}
                  options={brandsForIndustry(rowInd).map((b) => ({
                    value: b,
                    label: brandLabelOf(b),
                    searchText: `${brandLabelOf(b)} ${b}`.toLowerCase(),
                  }))}
                  filterOption={(input, opt) => {
                    const qLow = input.trim().toLowerCase();
                    if (!qLow) return true;
                    return String((opt as { searchText?: string } | undefined)?.searchText ?? opt?.value ?? '').includes(qLow);
                  }}
                  onChange={(next) => setValue(String(next ?? ''))}
                  onSelect={(val) => {
                    const chosen = String(val ?? '');
                    if (isEmpty) setValue(chosen);
                    else commitNow(chosen);
                  }}
                >
                  <Input
                    size="small"
                    autoFocus={autoFocus}
                    aria-label={ariaLabel}
                    placeholder={placeholder}
                    onBlur={isEmpty ? undefined : (e) => commitNow(e.currentTarget.value)}
                    onPressEnter={isEmpty ? undefined : (e) => commitNow(e.currentTarget.value, e)}
                    onKeyDown={
                      isEmpty
                        ? undefined
                        : (e) => {
                            if (e.key === 'Escape') {
                              e.stopPropagation();
                              cancel();
                            }
                          }
                    }
                  />
                </AutoComplete>
              )}
            />
          );
        }
        return <span title={v}>{brandLabelOf(v) || '—'}</span>;
      },
    },
    {
      title: (
        <>
          型号<ReqStar />
        </>
      ),
      dataIndex: '型号',
      key: 'model',
      width: 190,
      ellipsis: true,
      render: (v: string, r) => {
        const k = rowKeyOf(r);
        const ind = (r['产业'] ?? '').trim() || industry;
        if (editable && k.startsWith('__new_')) {
          const isEmpty = !(v ?? '').trim();
          return (
            <ReadOnlyEditCell
              value={v ?? ''}
              canEdit
              ariaLabel="型号"
              placeholder="型号"
              emptyText="—"
              initialEditing={isEmpty}
              onChange={(next) => draft.edit(k, { 型号: next.trim() })}
              renderEditor={({ value, setValue, commitNow, cancel, autoFocus, ariaLabel, placeholder }) => (
                <CanonicalModelSelect
                  value={value}
                  industry={ind}
                  brand={r['品牌'] ?? ''}
                  placeholder={placeholder}
                  ariaLabel={ariaLabel}
                  autoFocus={autoFocus}
                  inlineHint={false}
                  onChange={(next) => setValue(next)}
                  onAdopt={(opt) => {
                    if (!(r['品牌'] ?? '').trim()) draft.edit(k, { 品牌: opt.brand, 型号: opt.model });
                    commitNow(opt.model);
                  }}
                  onBlur={isEmpty ? undefined : () => commitNow()}
                  onKeyDown={
                    isEmpty
                      ? undefined
                      : (e) => {
                          if (e.key === 'Enter') commitNow(undefined, e);
                          if (e.key === 'Escape') {
                            e.stopPropagation();
                            cancel();
                          }
                        }
                  }
                />
              )}
            />
          );
        }
        const mkt = knownMarketingByModel.get(`${ind}\u001f${r['品牌'] ?? ''}\u001f${v ?? ''}`);
        return (
          <span style={{ fontWeight: 500, color: color.ink }} title={mkt ? `${mkt}（传播名）· ${v}` : v}>
            {mkt || v || '—'}
          </span>
        );
      },
    },
    {
      title: '配置（选填）',
      key: 'cfg',
      width: 236,
      render: (_: unknown, r) => (
        <SalesConfigCell row={r} canEdit={editable} onEdit={(patch) => draft.edit(rowKeyOf(r), patch)} />
      ),
    },
    {
      title: (
        <>
          销量<ReqStar />
        </>
      ),
      dataIndex: '销量',
      key: 'qty',
      width: 116,
      align: 'right',
      render: (v: string, r) => (
        <SalesQtyCell value={v ?? ''} canEdit={editable} onChange={(next) => draft.edit(rowKeyOf(r), { 销量: next })} />
      ),
    },
    {
      title: '来源（选填）',
      dataIndex: '来源',
      key: 'source',
      width: 112,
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
            width: 64,
            fixed: 'right' as const,
            align: 'center' as const,
            render: (_: unknown, r: TableRow) => (
              <Button
                size="small"
                type="text"
                className="lpl-admin-quiet-danger"
                icon={<DeleteOutlined />}
                aria-label="删除销量行"
                onClick={() => {
                  const k = rowKeyOf(r);
                  draft.remove(k);
                  setSelectedKeys((prev) => prev.filter((x) => x !== k));
                }}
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
                <Button ref={discardFallbackRef} size="small" type="primary" icon={<PlusOutlined />} onClick={openAddModal} data-testid="add-sales-btn">
                  新增销量
                </Button>
              )}
              <TableQuickIO
                table="销量表"
                canEdit={effectiveCanEdit}
                filteredQuery={queryParams}
                onExportFiltered={isMultiGapWeeks ? exportMultiGapFiltered : undefined}
                unsavedCount={draft.count}
                onImported={async () => {
                  await load();
                }}
              />
            </Space>
          }
        />

        <AdminFilterBar>
          <span style={{ width: 134 }}>
            <RegionCountrySelect
              size="small"
              ariaLabel="国家筛选"
              options={countrySelectOptions}
              value={countrySelectPath}
              onChange={(path) => {
                if (!confirmDiscardIfDirty()) return;
                const code = path[path.length - 1];
                const next = code === 'ALL' ? '' : code;
                setCountry(next || '');
                setPage(1);
                if (next && next !== 'ALL') onScopeChange?.({ countryCode: next });
              }}
            />
          </span>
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
              const entry = ADMIN_INDUSTRY_ENTRIES.find(([, label]) => label === v);
              if (entry) onScopeChange?.({ industry: entry[0] });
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
            placeholder="搜索型号"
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
          {editable && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={onDiscard} fallbackFocus={discardFallbackRef} />}
          {editable && (
            <div
              data-testid="sales-batch-bar"
              style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: space.sm, marginBottom: space.sm }}
            >
              <Button
                size="small"
                data-testid="sales-select-page"
                disabled={pageRows.length === 0 || loading || draft.saving || batchDeleteBusy}
                onClick={selectCurrentPage}
              >
                全选当前页
              </Button>
              <Button
                size="small"
                data-testid="sales-select-all"
                loading={selectAllBusy}
                disabled={paginationTotal === 0 || loading || draft.saving || batchDeleteBusy}
                onClick={() => void selectAllFiltered()}
              >
                全选全部筛选（{formatInt(paginationTotal)}）
              </Button>
              {selectedKeys.length > 0 && (
                <Button
                  size="small"
                  type="text"
                  data-testid="sales-clear-selection"
                  disabled={draft.saving || batchDeleteBusy}
                  onClick={() => {
                    invalidateSelectAll();
                    setSelectedKeys([]);
                  }}
                >
                  清空选择
                </Button>
              )}
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                data-testid="sales-batch-delete"
                disabled={selectedKeys.length === 0 || draft.saving || batchDeleteBusy}
                onClick={openBatchDeleteModal}
              >
                批量删除{selectedKeys.length > 0 ? `（${selectedKeys.length}）` : ''}
              </Button>
            </div>
          )}

          <Table<TableRow>
            data-testid="sales-detail-table"
            className="lpl-admin-table"
            size="small"
            loading={loading}
            rowKey={rowKeyOf}
            dataSource={displayedRows}
            scroll={{ x: 1340 }}
            rowSelection={
              editable
                ? {
                    columnWidth: 36,
                    selectedRowKeys: selectedKeys,
                    onChange: (keys) => {
                      const pageKeys = pageRows.map(rowKeyOf);
                      const pageSet = new Set(pageKeys);
                      const nextOnPage = new Set(keys.map(String));
                      setSelectedKeys((prev) => [
                        ...prev.filter((k) => !pageSet.has(k)),
                        ...pageKeys.filter((k) => nextOnPage.has(k)),
                      ]);
                    },
                  }
                : undefined
            }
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
            <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: adminFont.note, fontWeight: 600, color: color.ink }}>
              <span>必填信息</span>
              <span style={{ fontWeight: 400, color: color.mute }}>带 * 为必填项</span>
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.body, marginBottom: 4 }}>
                周次<ReqStar />
              </div>
              <AutoComplete
                size="small"
                popupMatchSelectWidth={false}
                style={{ width: '100%' }}
                value={addForm.周}
                options={weekOptions.map((w) => ({ value: w, label: weekLabel(w) }))}
                filterOption={(input, opt) =>
                  !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                }
                onChange={(next) => setAddForm((f) => ({ ...f, 周: String(next ?? '') }))}
              >
                <Input size="small" aria-label="新增周次" placeholder="选择或输入，如 2026W48" />
              </AutoComplete>
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.body, marginBottom: 4 }}>
                国家<ReqStar />
              </div>
              <RegionCountrySelect
                size="small"
                ariaLabel="新增国家"
                options={countryPickerOptions}
                value={addForm.国家 ? (() => {
                  const selected = dimRegion.find((item) => item.country_code === addForm.国家);
                  return selected ? [selected.region_code, selected.country_code] : [addForm.国家];
                })() : undefined}
                placeholder="选择国家"
                onChange={(path) => setAddForm((f) => ({ ...f, 国家: path[path.length - 1] }))}
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.body, marginBottom: 4 }}>
                产业<ReqStar />
              </div>
              <Select
                size="small"
                popupMatchSelectWidth={false}
                aria-label="新增产业"
                style={{ width: '100%' }}
                value={addForm.产业}
                onChange={(v) => setAddForm((f) => ({ ...f, ...clearConfig, 产业: v }))}
                options={ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }))}
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.body, marginBottom: 4 }}>
                品牌<ReqStar />
              </div>
              <AutoComplete
                size="small"
                popupMatchSelectWidth={false}
                style={{ width: '100%' }}
                value={addForm.品牌}
                options={brandsForIndustry(addForm.产业).map((b) => ({
                  value: b,
                  label: brandLabelOf(b),
                  searchText: `${brandLabelOf(b)} ${b}`.toLowerCase(),
                }))}
                filterOption={(input, opt) => {
                  const qLow = input.trim().toLowerCase();
                  if (!qLow) return true;
                  return String((opt as { searchText?: string } | undefined)?.searchText ?? opt?.value ?? '').includes(qLow);
                }}
                onChange={(next) => setAddForm((f) => ({ ...f, 品牌: String(next ?? '') }))}
              >
                <Input size="small" aria-label="新增品牌" placeholder="选择或输入品牌" />
              </AutoComplete>
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.body, marginBottom: 4 }}>
                型号<ReqStar />
              </div>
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
              <div style={{ fontSize: adminFont.note, color: color.body, marginBottom: 4 }}>
                销量<ReqStar />
              </div>
              <InputNumber
                size="small"
                min={1}
                precision={0}
                className="tnum"
                aria-label="新增销量"
                placeholder="正整数"
                style={{ width: '100%' }}
                value={addForm.销量.trim() !== '' && Number.isFinite(Number(addForm.销量)) ? Number(addForm.销量) : null}
                onChange={(v) => setAddForm((f) => ({ ...f, 销量: v == null ? '' : String(v) }))}
              />
            </div>
            <div style={{ gridColumn: '1 / -1', borderTop: `1px solid ${color.hairline}`, paddingTop: space.sm, fontSize: adminFont.note, fontWeight: 600, color: color.body }}>
              选填信息
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>来源（选填）</div>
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
            <ProductConfigFields
              industry={addForm.产业}
              prefix="新增"
              values={addForm}
              suggestions={addModelSpec1Options}
              onChange={(field, v) => setAddForm((f) => ({ ...f, [field]: v }))}
            />
          </div>
        </Modal>

        <Modal
          data-testid="sales-batch-delete-modal"
          title={`批量删除销量记录（${selectedKeys.length} 行）`}
          open={batchDeleteOpen}
          destroyOnHidden
          onCancel={() => !batchDeleteBusy && setBatchDeleteOpen(false)}
          footer={[
            <Button key="cancel" disabled={batchDeleteBusy} onClick={() => setBatchDeleteOpen(false)}>取消</Button>,
            <Button
              key="confirm"
              type="primary"
              danger
              loading={batchDeleteBusy}
              data-testid="sales-batch-delete-confirm"
              onClick={() => void confirmBatchDelete()}
            >
              {hasOffPageSelection ? '立即删除' : '移入待删除'}
            </Button>,
          ]}
        >
          <p style={{ margin: 0, fontSize: 12, color: color.body }}>
            {hasOffPageSelection ? (
              <>
                当前勾选包含跨页记录，确认后将立即从销量表删除共 <b>{selectedKeys.length}</b> 条记录（写入前服务器会自动备份）。
              </>
            ) : (
              <>
                将把当前勾选的 <b>{selectedKeys.length}</b> 条销量记录标记为删除；点击上方「保存修改」后生效，保存前可随时「放弃修改」撤销。
              </>
            )}
          </p>
        </Modal>
      </div>
    </AdminProvider>
  );
}
