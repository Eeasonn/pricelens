// ============================================================
// 数据管理台 · 国家与基础表（2026-12-07 精简为 3 个基础配置页签）：
//  · 国家默认平台（默认）：新增国家、行内编辑国家编码/国家名/默认平台（不再存区域/币种），保存即时刷新前端数据包。
//  · 档位阶梯：产业筛选 + 行内编辑档位与美元分界点 + 新增。
//  · 时间匹配：年份筛选 + 搜索 + 只读查看（时间由价格主表自动推导）。
// 严格遵循 DESIGN.md（12/13/11 字号、tnum 非等宽、中文国家名、无行ID列）。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Input, Segmented, Select, Space, Table, Tooltip } from 'antd';
import { DeleteOutlined, DownloadOutlined, EditOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { dimChannel } from '../../data';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import type { Industry } from '../../dataModel/types';
import { downloadXlsx } from '../../dataModel/xlsx';
import { apiErrorText, downloadExport, exportUrl, fetchAllRows, queryTable, refreshNote, rowsToCsv, type QueryTableName, type TableRow } from '../../data/adminApi';
import { isServiceMode } from '../../data/serviceMode';
import { confirmLeave } from '../../state/PageContext';
import { useConfigVersion } from '../../state/benchmark';
import { consumeImeKeyboardEvent } from '../../components/editGuard';
import { confirmAction } from '../../components/confirmAction';
import { color, space } from '../../theme/tokens';
import {
  AdminFilterBar,
  AdminPageHeader,
  AdminProvider,
  DirtyBar,
  ReadOnlyEditCell,
  StatusTag,
  adminFont,
  countryNameOf,
  dirtyRowClass,
  errorRowClass,
  formatInt,
  localStamp,
  saveBlob,
  weekLabel,
} from './adminUi';
import { platformsOf } from './productOptions';
import { rowKeyOf, useDraftRows } from './useDraftRows';
import TableQuickIO from './TableQuickIO';
// 管理台的产业名录与默认产业只有 adminIndustries 一份（审计 C-33）
import { ADMIN_INDUSTRIES, ADMIN_INDUSTRY_ENTRIES, DEFAULT_ADMIN_INDUSTRY } from './adminIndustries';

type MasterTab = '国家默认平台' | '档位阶梯' | '时间匹配';

const MASTER_TABS: MasterTab[] = ['国家默认平台', '档位阶梯', '时间匹配'];
const COUNTRY_PLATFORM_COLUMNS = ['行ID', '国家编码', '国家名', '默认平台'];
const TIER_LADDER_COLUMNS = ['行ID', '产业', '档位', '分界点(美元)'];

const ReqStar = () => (
  <span aria-hidden style={{ color: color.error, marginLeft: 2 }}>
    *
  </span>
);

/** 根据分界点(美元)生成标准区间档位文案（如 250 / 450 → <250 / 250-450 / 450+）；分界点非法时回 null */
export function buildNumericTierLabels(rawBoundsStr: string): string | null {
  const parts = (rawBoundsStr ?? '').split('/').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const nums: number[] = [];
  for (const s of parts) {
    const n = Number(s);
    if (!Number.isFinite(n) || n <= 0) return null;
    nums.push(n);
  }
  for (let i = 1; i < nums.length; i += 1) {
    if (nums[i] <= nums[i - 1]) return null;
  }
  return [`<${parts[0]}`, ...parts.slice(1).map((b, i) => `${parts[i]}-${b}`), `${parts[parts.length - 1]}+`].join(' / ');
}

function isNumericTierLabels(rawLabelsStr: string): boolean {
  const parts = (rawLabelsStr ?? '').split('/').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return true;
  return parts.every((p) => /^(<\s*\d+(\.\d+)?|\d+(\.\d+)?\s*-\s*\d+(\.\d+)?|\d+(\.\d+)?\s*\+)$/.test(p));
}

function alignPlatformCase(raw: string, knownPlatforms: readonly string[]): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const hit = knownPlatforms.find((p) => p.toLowerCase() === trimmed.toLowerCase());
  return hit ?? trimmed;
}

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
  if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">待保存</StatusTag>;
  return null;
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
          title="必填：中文国家名（如 沙特）"
          aria-label="国家名"
          style={{ width: 96 }}
          onChange={(e) => onEdit({ 国家名: e.target.value })}
          onPressEnter={() => !isNew && setEditing(false)}
          onKeyDown={(e) => !isNew && e.key === 'Escape' && setEditing(false)}
        />
        <Input
          size="small"
          value={row['国家编码']}
          placeholder="2-4位大写码如SA"
          title="必填：2-4位大写国家编码（如 SA）"
          aria-label="国家编码"
          style={{ width: 112 }}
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
  const { message, modal } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refBlockNotice, setRefBlockNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [batchRemoving, setBatchRemoving] = useState(false);
  const [preChecking, setPreChecking] = useState(false);
  const configVersion = useConfigVersion();
  const reloadCountryRef = useRef<() => Promise<void>>(async () => {});
  const draft = useDraftRows('国家默认平台', { onReload: () => reloadCountryRef.current() });
  const reqIdRef = useRef(0);
  const platformTypedRef = useRef<Map<string, string>>(new Map());
  const preCheckingRef = useRef(false);
  const removeBusyRef = useRef(false);
  const addCountryButtonRef = useRef<HTMLButtonElement | null>(null);
  /** 最近一次读到的表（保存前比对「哪个国家的编码被改了」） */
  const baseRef = useRef<TableRow[]>([]);

  // 先改码再删除时仍需核对库内原编码的关联记录。
  const originalCountryCode = (row: TableRow) =>
    (baseRef.current.find((item) => item['行ID'] === row['行ID'])?.['国家编码'] ?? row['国家编码'] ?? '').trim();
  const COUNTRY_REF_TABLES: readonly { table: QueryTableName; col: string }[] = [
    { table: '看板价格表', col: '国家编码' },
    { table: '价格主表', col: '国家编码' },
    { table: '对标表', col: '国家' },
    { table: '销量表', col: '国家' },
    { table: '大促表', col: '国家' },
    { table: '链接运营表', col: '国家' },
    { table: '采后确认表', col: '国家' },
    { table: '产品提议表', col: '国家' },
    { table: '补采任务', col: '国家编码' },
    { table: '国家产业默认呈现', col: '国家编码' },
    { table: '对比品牌配置', col: '国家编码' },
  ];

  const countryReferencesOf = async (cc: string): Promise<{ table: QueryTableName; count: number }[]> => {
    const hits = await Promise.all(
      COUNTRY_REF_TABLES.map(async ({ table, col }) => {
        try {
          const total = (await queryTable(table, { filters: { [col]: cc }, limit: 1 })).total;
          return total > 0 ? { table, count: total } : null;
        } catch {
          throw new Error(`未能核对 ${cc} 在「${table}」中的引用，已保留原记录，请重试。`);
        }
      }),
    );
    return hits.filter((x): x is { table: QueryTableName; count: number } => x != null);
  };

  const formatCountryRefSummary = (refs: readonly { table: QueryTableName; count: number }[]): string =>
    refs
      .map((x) => (x.table === '价格主表' ? `价格主表里有 ${formatInt(x.count)} 行数据` : `${x.table} ${formatInt(x.count)} 行`))
      .join('、');

  /** 删除国家：若仍被价格主表或展示明细引用，前端直接前置拦截并说明原因（服务端同样拒绝删除）；非价格配置表引用则二次确认 */
  const removeCountry = async (r: TableRow): Promise<void> => {
    if (removeBusyRef.current) return;
    removeBusyRef.current = true;
    try {
      const cc = originalCountryCode(r);
      if (!rowKeyOf(r).startsWith('__new_') && cc) {
        const refs = await countryReferencesOf(cc);
        const priceRefs = refs.filter((x) => x.table === '价格主表' || x.table === '看板价格表');
        if (priceRefs.length > 0) {
          const msg = `无法删除国家「${countryNameOf(cc) || cc}」（${cc}）：该国在${formatCountryRefSummary(refs)}仍在引用该国家编码，系统已阻止删除。请先在「价格明细与候选」迁移或清理该国价格记录后再移除。`;
          setRefBlockNotice(msg);
          modal.warning({
            title: `无法删除国家「${countryNameOf(cc) || cc}」`,
            content: msg,
            okText: '知道了',
          });
          return;
        }
        if (refs.length > 0) {
          const confirmed = await confirmAction(modal, {
            title: `删除国家「${countryNameOf(cc) || cc}」？`,
            object: `国家「${countryNameOf(cc) || cc}」（${cc}）`,
            impact: `该国在${formatCountryRefSummary(refs)}，移除国家配置后请同步清理关联配置行。`,
            okText: '确认移除',
            fallbackFocus: addCountryButtonRef.current,
          });
          if (!confirmed) return;
        }
      }
      setRefBlockNotice(null);
      draft.remove(rowKeyOf(r));
      window.setTimeout(() => addCountryButtonRef.current?.focus(), 0);
    } catch (error) {
      setRefBlockNotice(apiErrorText(error));
    } finally {
      removeBusyRef.current = false;
    }
  };

  const removeSelectedCountries = async (): Promise<void> => {
    if (!selectedKeys.length || batchRemoving || removeBusyRef.current) return;
    const keySet = new Set(selectedKeys);
    const targets = draft.rows.filter((r) => keySet.has(rowKeyOf(r)));
    if (!targets.length) {
      setSelectedKeys([]);
      return;
    }
    removeBusyRef.current = true;
    setBatchRemoving(true);
    try {
      const checks = await Promise.all(
        targets.map(async (r) => {
          const rk = rowKeyOf(r);
          const cc = originalCountryCode(r);
          if (rk.startsWith('__new_') || !cc) return { r, rk, cc, refs: [] as { table: QueryTableName; count: number }[] };
          const refs = await countryReferencesOf(cc);
          return { r, rk, cc, refs };
        }),
      );
      const blocked = checks.filter((c) => c.refs.some((x) => x.table === '价格主表' || x.table === '看板价格表'));
      const removable = checks.filter((c) => !c.refs.some((x) => x.table === '价格主表' || x.table === '看板价格表'));
      if (removable.length === 0) {
        const msg = `所选 ${blocked.length} 个国家（${blocked.map((b) => countryNameOf(b.cc) || b.cc).join('、')}）均仍被价格数据引用，无法删除。`;
        setRefBlockNotice(msg);
        modal.warning({ title: '无法批量删除所选国家', content: msg, okText: '知道了' });
        return;
      }
      const withConfigRefs = removable.filter((c) => c.refs.length > 0);
      if (withConfigRefs.length > 0) {
        const refTotals = new Map<QueryTableName, number>();
        for (const item of withConfigRefs) {
          for (const ref of item.refs) refTotals.set(ref.table, (refTotals.get(ref.table) ?? 0) + ref.count);
        }
        const refSummary = formatCountryRefSummary([...refTotals].map(([table, count]) => ({ table, count })));
        const confirmed = await confirmAction(modal, {
          title: `批量移除 ${removable.length} 个国家？`,
          object: '国家配置',
          count: removable.length,
          unit: '个国家',
          impact: `其中 ${withConfigRefs.map((x) => countryNameOf(x.cc) || x.cc).join('、')} 仍有关联配置行：${refSummary}，移除国家配置后请同步清理关联配置行。`,
          okText: '确认移除',
          fallbackFocus: addCountryButtonRef.current,
        });
        if (!confirmed) return;
      }
      for (const item of removable) draft.remove(item.rk);
      setSelectedKeys([]);
      window.setTimeout(() => addCountryButtonRef.current?.focus(), 0);
      if (blocked.length > 0) {
        const msg = `已暂存删除 ${removable.length} 个国家；另有 ${blocked.length} 个（${blocked.map((b) => countryNameOf(b.cc) || b.cc).join('、')}）仍被价格数据引用已跳过。`;
        setRefBlockNotice(msg);
        message.warning(msg);
      } else {
        setRefBlockNotice(null);
        message.success(`已暂存删除 ${removable.length} 个国家，点击上方「保存」统一生效`);
      }
    } catch (error) {
      setRefBlockNotice(apiErrorText(error));
    } finally {
      removeBusyRef.current = false;
      setBatchRemoving(false);
    }
  };

  /** 保存前检查：已有国家的编码被改且仍被价格行引用时前置拦截，避免保存后才收到 400 引用完整性拒绝 */
  const preSaveCheck = async (): Promise<boolean> => {
    const baseById = new Map(baseRef.current.filter((b) => b['行ID']).map((b) => [b['行ID'] as string, b]));
    for (const r of draft.rows) {
      const b = r['行ID'] ? baseById.get(r['行ID']) : undefined;
      if (!b) continue;
      const oldCc = (b['国家编码'] ?? '').trim();
      const newCc = (r['国家编码'] ?? '').trim();
      if (oldCc && oldCc !== newCc) {
        const refs = await countryReferencesOf(oldCc);
        const priceRefs = refs.filter((x) => x.table === '价格主表' || x.table === '看板价格表');
        if (priceRefs.length > 0) {
          const msg = `国家编码「${oldCc}」被改成「${newCc || '（空）'}」：${formatCountryRefSummary(refs)}仍在引用「${oldCc}」，系统已阻止修改国家编码。请先迁移或清理关联价格记录，或使用「放弃修改」恢复原编码。`;
          setRefBlockNotice(msg);
          modal.warning({
            title: '国家编码仍被价格数据引用，无法直接修改',
            content: msg,
            okText: '知道了',
          });
          return false;
        }
        if (refs.length > 0) {
          const confirmed = await confirmAction(modal, {
            title: '保存国家编码变更？',
            object: `国家编码「${oldCc}」→「${newCc || '（空）'}」`,
            impact: `${formatCountryRefSummary(refs)}仍使用原编码 ${oldCc}，保存后请同步更新关联表。`,
            okText: '确认保存',
          });
          if (!confirmed) return false;
        }
      }
    }
    setRefBlockNotice(null);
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
      draft.setBase(r.rows, r.tablesVersion);
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setLoadError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  reloadCountryRef.current = load;

  useEffect(() => {
    void load();
    return () => {
      reqIdRef.current += 1;
    };
  }, [load]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return draft.rows.filter((r) => {
      const k = rowKeyOf(r);
      if (draft.dirtyKeys.has(k) || draft.results.has(k)) return true;
      if (!q) return true;
      return Object.entries(r).some(([col, v]) => col !== '行ID' && (v ?? '').toLowerCase().includes(q));
    });
  }, [draft.rows, draft.dirtyKeys, draft.results, query]);

  const allKnownPlatforms = useMemo(() => {
    void configVersion;
    const set = new Set<string>();
    for (const ch of dimChannel) {
      const p = (ch.platform ?? '').trim();
      if (p) set.add(p);
    }
    for (const r of draft.rows) {
      const p = (r['默认平台'] ?? '').trim();
      if (p) set.add(p);
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'en'));
  }, [configVersion, draft.rows]);

  const exportFilteredCountries = useCallback(
    (format: 'xlsx' | 'csv'): void => {
      const rows = shown.filter((r) => !rowKeyOf(r).startsWith('__new_'));
      const stamp = localStamp().slice(0, 10);
      const baseName = `国家默认平台-筛选-${stamp}`;
      if (format === 'xlsx') {
        downloadXlsx(
          [{ name: '国家默认平台', rows: [COUNTRY_PLATFORM_COLUMNS, ...rows.map((r) => COUNTRY_PLATFORM_COLUMNS.map((c) => r[c] ?? ''))] }],
          `${baseName}.xlsx`,
        );
      } else {
        saveBlob(rowsToCsv(COUNTRY_PLATFORM_COLUMNS, rows, { excelSafe: true }), `${baseName}.csv`);
      }
    },
    [shown],
  );

  const onSave = async (): Promise<void> => {
    if (preCheckingRef.current || draft.saving) return;
    preCheckingRef.current = true;
    setPreChecking(true);
    let ok = false;
    try {
      ok = await preSaveCheck();
    } catch (error) {
      setRefBlockNotice(apiErrorText(error));
    } finally {
      preCheckingRef.current = false;
      setPreChecking(false);
    }
    if (!ok) return;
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
    await load();
  };

  const addCountry = (): void => {
    if (query.trim()) setQuery('');
    draft.add({
      国家编码: '',
      国家名: '',
      默认平台: '',
    });
  };

  const defaultPlatformCol = {
    title: (
      <>
        默认平台<ReqStar />
      </>
    ),
    dataIndex: '默认平台',
    width: 200,
    render: (v: string, r: TableRow) => {
      const cc = (r['国家编码'] ?? '').trim();
      const countryPlats = cc ? platformsOf(cc, dimChannel) : [];
      const basePool = countryPlats.length > 0 ? countryPlats : allKnownPlatforms;
      const cur = (v ?? '').trim();
      const knownList = cur && !basePool.some((p) => p.toLowerCase() === cur.toLowerCase()) ? [cur, ...basePool] : basePool;
      return (
        <ReadOnlyEditCell
          value={v ?? ''}
          canEdit={canEdit}
          ariaLabel="默认平台"
          placeholder="选择默认平台"
          emptyText="—"
          initialEditing={rowKeyOf(r).startsWith('__new_')}
          onChange={(next) => draft.edit(rowKeyOf(r), { 默认平台: alignPlatformCase(next, knownList) })}
          renderEditor={({ value, setValue, commitNow, cancel, autoFocus, ariaLabel }) => {
            const opts = knownList.map((p) => ({ value: p, label: p }));
            const curTrim = (value ?? '').trim();
            if (curTrim && !knownList.some((p) => p.toLowerCase() === curTrim.toLowerCase())) {
              opts.unshift({ value: curTrim, label: `${curTrim}（自定义平台）` });
            }
            const rk = rowKeyOf(r);
            const cellKey = `${rk}:默认平台`;
            const inputId = `lpl-default-plat-${rk}`;
            return (
              <div
                style={{ width: '100%' }}
                onKeyDownCapture={(event) => {
                  if (event.key === 'Enter') consumeImeKeyboardEvent(event);
                }}
              >
                <label
                  htmlFor={inputId}
                  style={{ position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0, 0, 0, 0)', border: 0 }}
                >
                  {ariaLabel}
                </label>
                <Select
                  id={inputId}
                  size="small"
                  showSearch
                  autoFocus={autoFocus}
                  defaultOpen={!rk.startsWith('__new_')}
                  popupMatchSelectWidth={false}
                  placeholder="选择或输入平台"
                  value={value || undefined}
                  style={{ width: '100%' }}
                  options={opts}
                  onSearch={(txt) => {
                    platformTypedRef.current.set(cellKey, txt);
                    setValue(txt);
                  }}
                  onChange={(next) => {
                    platformTypedRef.current.delete(cellKey);
                    commitNow(alignPlatformCase(String(next ?? ''), knownList));
                  }}
                  onBlur={() => {
                    const typed = (platformTypedRef.current.get(cellKey) ?? '').trim();
                    platformTypedRef.current.delete(cellKey);
                    if (typed) commitNow(alignPlatformCase(typed, knownList));
                    else commitNow(alignPlatformCase(value ?? '', knownList));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      platformTypedRef.current.delete(cellKey);
                      cancel();
                    } else if (e.key === 'Enter' && (platformTypedRef.current.get(cellKey) ?? '').trim()) {
                      e.preventDefault();
                      const typed = (platformTypedRef.current.get(cellKey) ?? '').trim();
                      platformTypedRef.current.delete(cellKey);
                      commitNow(alignPlatformCase(typed, knownList), e);
                    }
                  }}
                />
              </div>
            );
          }}
        />
      );
    },
  };

  const showStatusCol = draft.count > 0 || draft.results.size > 0;

  return (
    <>
      <AdminFilterBar>
        <Input
          allowClear
          size="small"
          aria-label="搜索国家配置"
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索国家 / 默认平台"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: 220 }}
        />
        <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
          共 {formatInt(shown.length)} / {formatInt(draft.rows.length)} 国
        </span>
        <span style={{ flex: 1 }} />
        <Space size={space.xs}>
          {canEdit && selectedKeys.length > 0 && (
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              loading={batchRemoving}
              data-testid="master-country-batch-del"
              onClick={() => void removeSelectedCountries()}
            >
              批量删除（{formatInt(selectedKeys.length)}）
            </Button>
          )}
          {canEdit && (
            <Button
              ref={addCountryButtonRef}
              size="small"
              type="primary"
              icon={<PlusOutlined />}
              onClick={addCountry}
            >
              新增国家
            </Button>
          )}
          <TableQuickIO
            table="国家默认平台"
            canEdit={canEdit}
            filteredQuery={{ q: query.trim() || undefined }}
            onExportFiltered={exportFilteredCountries}
            unsavedCount={draft.count}
            onImported={onImported}
          />
        </Space>
      </AdminFilterBar>

      <div className="lpl-admin-content-pad">
        {canEdit && (
          <DirtyBar
            count={draft.count}
            saving={preChecking || draft.saving}
            onSave={() => void onSave()}
            onDiscard={() => {
              setRefBlockNotice(null);
              draft.discard();
            }}
          />
        )}
        {refBlockNotice && (
          <Alert
            type="warning"
            showIcon
            closable
            data-testid="country-ref-blocked-alert"
            message={refBlockNotice}
            onClose={() => setRefBlockNotice(null)}
            style={{ marginBottom: space.md }}
          />
        )}
        {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
        {loadError && <Alert type="error" showIcon message={`国家默认平台读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

        <Table<TableRow>
          className="lpl-admin-table"
          size="small"
          loading={loading}
          rowKey={rowKeyOf}
          dataSource={shown}
          rowSelection={
            canEdit
              ? {
                  selectedRowKeys: selectedKeys,
                  onChange: (keys) => setSelectedKeys(keys.map(String)),
                }
              : undefined
          }
          scroll={{ x: showStatusCol ? 640 : 560 }}
          pagination={false}
          rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
          columns={[
            {
              title: (
                <Tooltip title="必填：中文国家名 + 2-4位大写编码（如 SA）">
                  <span>
                    国家<ReqStar />
                  </span>
                </Tooltip>
              ),
              dataIndex: '国家名',
              width: 228,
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
            defaultPlatformCol,
            ...(showStatusCol ? [{ title: '状态', key: 'st', width: 72, render: (_: unknown, r: TableRow) => statusTagOf(draft, r) }] : []),
            ...(canEdit
              ? [
                  {
                    title: '操作',
                    key: 'op',
                    width: 56,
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
function TierLadderTab({
  canEdit,
  scopeIndustry,
  onScopeChange,
}: {
  canEdit: boolean;
  scopeIndustry?: Industry | string;
  onScopeChange?: (patch: { countryCode?: string; industry?: Industry }) => void;
}) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const resolveScopeInd = (raw?: Industry | string): string => {
    if (!raw) return '';
    const zh = INDUSTRY_LABELS[raw as Industry] ?? String(raw);
    return ADMIN_INDUSTRIES.includes(zh) ? zh : '';
  };
  const [industryFilter, setIndustryFilter] = useState<string>(() => resolveScopeInd(scopeIndustry));
  const [selectedTierKeys, setSelectedTierKeys] = useState<string[]>([]);
  const reloadTierRef = useRef<() => Promise<void>>(async () => {});
  const draft = useDraftRows('档位阶梯', { onReload: () => reloadTierRef.current() });
  const reqIdRef = useRef(0);

  useEffect(() => {
    if (scopeIndustry === undefined || draft.count > 0) return;
    const zh = resolveScopeInd(scopeIndustry);
    if (zh) setIndustryFilter(zh);
  }, [scopeIndustry, draft.count]);

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setLoadError(null);
    setValidationError(null);
    try {
      const r = await fetchAllRows('档位阶梯');
      if (seq !== reqIdRef.current) return;
      draft.setBase(r.rows, r.tablesVersion);
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setLoadError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  reloadTierRef.current = load;

  useEffect(() => {
    void load();
    return () => {
      reqIdRef.current += 1;
    };
  }, [load]);

  const shown = useMemo(
    () =>
      industryFilter
        ? draft.rows.filter((r) => {
            const k = rowKeyOf(r);
            return (r['产业'] ?? '') === industryFilter || draft.dirtyKeys.has(k) || draft.results.has(k);
          })
        : draft.rows,
    [draft.rows, draft.dirtyKeys, draft.results, industryFilter],
  );

  const exportFilteredTiers = useCallback(
    (format: 'xlsx' | 'csv'): void => {
      const rows = shown.filter((r) => !rowKeyOf(r).startsWith('__new_'));
      const stamp = localStamp().slice(0, 10);
      const baseName = `档位阶梯-筛选-${stamp}`;
      if (format === 'xlsx') {
        downloadXlsx(
          [{ name: '档位阶梯', rows: [TIER_LADDER_COLUMNS, ...rows.map((r) => TIER_LADDER_COLUMNS.map((c) => r[c] ?? ''))] }],
          `${baseName}.xlsx`,
        );
      } else {
        saveBlob(rowsToCsv(TIER_LADDER_COLUMNS, rows, { excelSafe: true }), `${baseName}.csv`);
      }
    },
    [shown],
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
    await load();
  };

  const showStatusCol = draft.count > 0 || draft.results.size > 0;
  const unsyncedTierRows = useMemo(
    () =>
      shown
        .map((r) => ({ r, auto: buildNumericTierLabels(r['分界点(美元)'] ?? '') }))
        .filter((x): x is { r: TableRow; auto: string } => x.auto != null && (x.r['档位'] ?? '').trim() !== x.auto),
    [shown],
  );

  const syncAllTierLabels = (): void => {
    if (!unsyncedTierRows.length) return;
    setValidationError(null);
    for (const { r, auto } of unsyncedTierRows) {
      draft.edit(rowKeyOf(r), { 档位: auto });
    }
    message.success(`已批量同步 ${unsyncedTierRows.length} 个产业的档位标签，点击上方「保存」生效`);
  };

  const removeSelectedTiers = (): void => {
    if (!selectedTierKeys.length) return;
    setValidationError(null);
    for (const k of selectedTierKeys) draft.remove(k);
    message.success(`已暂存删除 ${selectedTierKeys.length} 行档位配置，点击上方「保存」生效`);
    setSelectedTierKeys([]);
  };

  return (
    <>
      <AdminFilterBar>
        <Segmented
          size="small"
          aria-label="产业筛选"
          value={industryFilter}
          onChange={(v) => {
            const next = String(v);
            setIndustryFilter(next);
            const entry = ADMIN_INDUSTRY_ENTRIES.find(([, label]) => label === next);
            if (entry) onScopeChange?.({ industry: entry[0] });
          }}
          options={[{ label: '全部', value: '' }, ...ADMIN_INDUSTRIES.map((x) => ({ label: x, value: x }))]}
        />
        <span style={{ flex: 1 }} />
        <Space size={space.xs}>
          {canEdit && selectedTierKeys.length > 0 && (
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              data-testid="master-tier-batch-del"
              onClick={removeSelectedTiers}
            >
              批量删除（{formatInt(selectedTierKeys.length)}）
            </Button>
          )}
          {canEdit && unsyncedTierRows.length > 1 && (
            <Button size="small" data-testid="master-tier-batch-sync" onClick={syncAllTierLabels}>
              全部按分界点同步（{formatInt(unsyncedTierRows.length)}）
            </Button>
          )}
          {canEdit && (
            <Button size="small" type="primary" icon={<PlusOutlined />} onClick={addTier}>
              新增档位
            </Button>
          )}
          <TableQuickIO
            table="档位阶梯"
            canEdit={canEdit}
            filteredQuery={{ filters: industryFilter ? { 产业: industryFilter } : {} }}
            onExportFiltered={exportFilteredTiers}
            unsavedCount={draft.count}
            onImported={onImported}
          />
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
          rowSelection={
            canEdit
              ? {
                  selectedRowKeys: selectedTierKeys,
                  onChange: (keys) => setSelectedTierKeys(keys.map(String)),
                }
              : undefined
          }
          pagination={false}
          rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
          columns={[
            {
              title: (
                <>
                  产业<ReqStar />
                </>
              ),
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
              title: (
                <>
                  档位<ReqStar />
                </>
              ),
              dataIndex: '档位',
              width: 300,
              render: (v: string, r) => {
                const autoLabels = buildNumericTierLabels(r['分界点(美元)'] ?? '');
                const canSyncLabels = canEdit && autoLabels != null && (v ?? '').trim() !== autoLabels;
                return (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <div style={{ flex: 1, minWidth: 160 }}>
                      <ReadOnlyEditCell
                        value={v ?? ''}
                        canEdit={canEdit}
                        ariaLabel="档位"
                        placeholder="用 / 分隔，如 <200 / 200-400 / 400+"
                        tnum
                        initialEditing={rowKeyOf(r).startsWith('__new_')}
                        onChange={(next) => {
                          setValidationError(null);
                          draft.edit(rowKeyOf(r), { 档位: next });
                        }}
                      />
                    </div>
                    {canSyncLabels && (
                      <Button
                        size="small"
                        type="link"
                        data-testid={`tier-sync-labels-${rowKeyOf(r)}`}
                        style={{ padding: '0 4px', height: 20, fontSize: adminFont.note }}
                        onClick={() => {
                          setValidationError(null);
                          draft.edit(rowKeyOf(r), { 档位: autoLabels });
                        }}
                      >
                        按分界点同步
                      </Button>
                    )}
                  </div>
                );
              },
            },
            {
              title: (
                <>
                  分界点(美元)<ReqStar />
                </>
              ),
              dataIndex: '分界点(美元)',
              render: (v: string, r) => (
                <ReadOnlyEditCell
                  value={v ?? ''}
                  canEdit={canEdit}
                  ariaLabel="分界点(美元)"
                  placeholder="用 / 分隔，如 200 / 400"
                  tnum
                  initialEditing={rowKeyOf(r).startsWith('__new_')}
                  onChange={(next) => {
                    setValidationError(null);
                    const autoLabels = buildNumericTierLabels(next);
                    const curLabels = (r['档位'] ?? '').split('/').map((s) => s.trim()).filter(Boolean);
                    const nextBounds = next.split('/').map((s) => s.trim()).filter(Boolean);
                    const shouldAutoSync =
                      autoLabels != null &&
                      ((r['档位'] ?? '').trim() === '' ||
                        (isNumericTierLabels(r['档位'] ?? '') && curLabels.length === nextBounds.length + 1));
                    draft.edit(
                      rowKeyOf(r),
                      shouldAutoSync ? { '分界点(美元)': next, 档位: autoLabels } : { '分界点(美元)': next },
                    );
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

/** 3. 时间匹配（周 / 起止日 / 月 / 季 —— 只读查看） */
function TimeMappingTab() {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rows, setRows] = useState<TableRow[]>([]);
  const [yearFilter, setYearFilter] = useState<string>('');
  const [query, setQuery] = useState('');
  const reqIdRef = useRef(0);
  const service = isServiceMode();

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('时间匹配');
      if (seq !== reqIdRef.current) return;
      setRows([...r.rows].sort((a, b) => (b['周'] ?? '').localeCompare(a['周'] ?? '')));
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setLoadError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      reqIdRef.current += 1;
    };
  }, [load]);

  const years = useMemo(
    () => [...new Set(rows.map((r) => (r['周'] ?? '').slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))].sort((a, b) => b.localeCompare(a)),
    [rows],
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => {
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
  }, [rows, yearFilter, query]);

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
          placeholder="搜索周次 / 月 / 季"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: 220 }}
        />
        <StatusTag tone="neutral">只读查看</StatusTag>
        <span style={{ flex: 1 }} />
        {service && (
          <Button
            size="small"
            icon={<DownloadOutlined />}
            aria-label="导出 时间匹配"
            onClick={() => {
              void downloadExport(exportUrl('时间匹配', 'xlsx'), '时间匹配.xlsx').catch((e) => {
                message.error(apiErrorText(e));
              });
            }}
          >
            导出
          </Button>
        )}
      </AdminFilterBar>

      <div className="lpl-admin-content-pad">
        <Alert
          type="info"
          showIcon
          data-testid="time-mapping-readonly-banner"
          message="时间由价格主表自动推导 · 只读查看"
          style={{ marginBottom: space.md }}
        />
        {loadError && <Alert type="error" showIcon message={`时间匹配读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

        <Table<TableRow>
          className="lpl-admin-table"
          size="small"
          loading={loading}
          rowKey={(r, i) => r['行ID'] || r['周'] || String(i)}
          dataSource={shown}
          pagination={{ defaultPageSize: 50, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {formatInt(t)} 周</span> }}
          columns={[
            { title: '周', dataIndex: '周', width: 120, render: (v: string) => <span className="tnum">{v ? weekLabel(v) : '—'}</span> },
            { title: '起始日(周一)', dataIndex: '起始日(周一)', width: 140, render: (v: string) => <span className="tnum">{v || '—'}</span> },
            { title: '结束日(周日)', dataIndex: '结束日(周日)', width: 140, render: (v: string) => <span className="tnum">{v || '—'}</span> },
            { title: '月', dataIndex: '月', width: 110, render: (v: string) => <span className="tnum">{v || '—'}</span> },
            { title: '季', dataIndex: '季', width: 110, render: (v: string) => <span className="tnum">{v || '—'}</span> },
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

export interface MasterTablesPageProps {
  canEdit: boolean;
  scopeCountry?: string;
  scopeIndustry?: Industry | string;
  onScopeChange?: (patch: { countryCode?: string; industry?: Industry }) => void;
}

export default function MasterTablesPage({ canEdit, scopeCountry, scopeIndustry, onScopeChange }: MasterTablesPageProps) {
  void scopeCountry;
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
        {tab === '档位阶梯' && <TierLadderTab canEdit={canEdit} scopeIndustry={scopeIndustry} onScopeChange={onScopeChange} />}
        {tab === '时间匹配' && <TimeMappingTab />}
      </div>
    </AdminProvider>
  );
}
