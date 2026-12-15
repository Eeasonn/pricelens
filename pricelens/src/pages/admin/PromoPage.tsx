// ============================================================
// 数据管理台 · 大促档期（Direction B · 25 国 × 12 月跨国全景甘特 + 按节日批量下发）：
//  · 顶部筛选条：动态地区部 Segmented（全部 + dimRegion 去重 region_name）+ 配置状态（全部/已配/未配）
//    + 年份 + 搜索（国家中文名 / 促销名 / 平台）+ 视图切换（全景甘特 | 明细列表）
//    + 「+ 按节日批量配多国」+ TableQuickIO('大促表')。
//  · 全景甘特视图（默认）：按地区部分组列出 dimRegion 全部国家（含 0 档未配国家），列 = 1月–12月，
//    每个国家的大促按非重叠子轨排布；左侧复选框支持多选国家批量下发或复制档期；
//    点任一国家行弹右侧 460px Drawer（内无国家列，直接维护该国促销名/起止日/平台/复制/新增）。
//  · 按节日批量下发 Drawer：常见节日一键填名与默认起止日 + 动态按地区部分组的国家多选网格
//    （支持整地区部一键勾选 / 只选未配国家）→ 一次写入草稿，统一保存刷新。
//  · 明细列表视图：传统全表筛选编辑，与甘特共用同一份 useDraftRows('大促表') 草稿。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, AutoComplete, Button, Checkbox, DatePicker, Drawer, Empty, Input, Segmented, Select, Space, Table, Tooltip } from 'antd';
import { CalendarOutlined, CopyOutlined, DeleteOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { dimChannel, dimRegion } from '../../data';
import { useConfigVersion } from '../../state/benchmark';
import type { Industry } from '../../dataModel/types';
import { downloadXlsx } from '../../dataModel/xlsx';
import { apiErrorText, fetchAllRows, refreshNote, rowsToCsv, type TableRow } from '../../data/adminApi';
import { color, radius, scrollbar, selectAccent, selectSoft, selectSoftInk, space, trackColors } from '../../theme/tokens';
import { AdminFilterBar, AdminPageHeader, AdminProvider, DirtyBar, StatusTag, adminFont, countryNameOf, countryOptions, dirtyRowClass, errorRowClass, formatInt, localStamp, saveBlob } from './adminUi';
import { platformsOf } from './productOptions';
import { rowKeyOf, useDraftRows } from './useDraftRows';
import TableQuickIO from './TableQuickIO';

const PLAT_SEP = '、';
const PROMO_ALL_TOKENS = new Set(['ALL', '全部', '全平台', '*']);
const PROMO_INVALID_PLACEHOLDERS = new Set(['线下', '门店', '线下门店', '全渠道']);

const ReqStar = () => (
  <span aria-hidden style={{ color: color.error, marginLeft: 2 }}>
    *
  </span>
);

export function parsePromoPlatforms(raw: string | undefined): string[] {
  const s = (raw ?? '').trim();
  if (!s || PROMO_ALL_TOKENS.has(s.toUpperCase()) || PROMO_ALL_TOKENS.has(s)) return [];
  return s
    .split(/[、,，;；/|]+/)
    .map((x) => x.trim())
    .filter((x) => x && !PROMO_ALL_TOKENS.has(x.toUpperCase()) && !PROMO_ALL_TOKENS.has(x));
}

export function serializePromoPlatforms(vals: readonly string[]): string {
  const clean = vals
    .map((x) => x.trim())
    .filter((x) => x && !PROMO_ALL_TOKENS.has(x.toUpperCase()) && !PROMO_ALL_TOKENS.has(x) && !PROMO_INVALID_PLACEHOLDERS.has(x));
  return [...new Set(clean)].join(PLAT_SEP);
}
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const PROMO_EXPORT_COLUMNS = ['行ID', '国家', '促销名', '开始', '结束', '关联平台'];

export interface PromoPageProps {
  canEdit: boolean;
  scopeCountry?: string;
  scopeIndustry?: Industry | string;
  onScopeChange?: (patch: { countryCode?: string; industry?: Industry }) => void;
}

interface FestivalPreset {
  label: string;
  name: string;
  /** 仅公历固定日期的档期预填月日；伊斯兰历 / 跨年浮动节日留空由用户按当年日历填写（C-50） */
  startMD?: string;
  endMD?: string;
}

const FESTIVAL_PRESETS: FestivalPreset[] = [
  { label: '黑五 Black Friday', name: 'Black Friday' },
  { label: '圣诞季', name: '圣诞季', startMD: '12-15', endMD: '12-26' },
  { label: '返校季', name: '返校季', startMD: '08-15', endMD: '09-10' },
  { label: '斋月 Ramadan', name: '斋月 Ramadan' },
  { label: '开斋节', name: '开斋节' },
  { label: '亚马逊 Prime Day', name: 'Prime Day' },
  { label: '双十一 11.11', name: '11.11 大促', startMD: '11-01', endMD: '11-12' },
];

export type PromoCategory = 'ec' | 'holiday' | 'season';

/** 大促语义分类（仅 3 套克制配色，不用彩虹色） */
export function classifyPromoType(name: string | undefined): PromoCategory {
  const s = (name ?? '').trim().toLowerCase();
  if (!s) return 'holiday';
  if (/(prime|11\.11|双十|双11|618|black\s*friday|黑五|cyber\s*monday|网一|white\s*friday|yellow\s*friday|single|mega\s*sale|super\s*sale|flash|电商|big\s*billion|payday|9\.9|10\.10|12\.12|lazada|shopee|noon|amazon)/i.test(s)) {
    return 'ec';
  }
  if (/(返校|开学|back\s*to\s*school|bts|春|夏|秋|冬|spring|summer|autumn|fall|winter|季|mid[\s-]*year|年中|end\s*of\s*year|年终|clearance|清仓|summer\s*sale)/i.test(s)) {
    return 'season';
  }
  return 'holiday';
}

const PROMO_STYLE: Record<PromoCategory, { bg: string; border: string; fg: string; label: string }> = {
  ec: { bg: selectSoft, border: trackColors.handleSoft, fg: selectSoftInk, label: '电商大促' },
  holiday: { bg: trackColors.rail, border: scrollbar.thumb, fg: color.ink, label: '节日' },
  season: { bg: color.canvas, border: scrollbar.thumb, fg: color.body, label: '季节' },
};

/** 估算大促名称在 12 月甘特时间轨上的视觉占位宽度（百分比）：确保名称完整可见不截成 A… / Bl… */
function estimateLabelWidthPct(name: string | undefined): number {
  const raw = (name ?? '').trim();
  if (!raw) return 0;
  let units = 0;
  for (const ch of raw) {
    units += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1.18 : 0.62;
  }
  return Math.min(26, Math.max(4.4, units + 1.4));
}

interface GanttBar {
  row: TableRow;
  key: string;
  leftPct: number;
  widthPct: number;
  track: number;
  dirty: boolean;
  category: PromoCategory;
}

/** 档期日期（YYYY-MM-DD，兼容 2026/9/1 这种斜杠写法）→ dayjs。日历上不存在的日期（2026-02-30）回 null——
 *  dayjs 自己会把它顺延成 3 月 2 日而不报错 */
export function parsePromoDate(raw: string | undefined): dayjs.Dayjs | null {
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec((raw ?? '').trim());
  if (!m) return null;
  const d = dayjs(`${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`);
  return d.isValid() && d.year() === Number(m[1]) && d.month() + 1 === Number(m[2]) && d.date() === Number(m[3]) ? d : null;
}

/** 这条档期是否落在某一年内（跨年档期两年都算）——甘特的档数、已配 / 未配筛选、批量下发的「未配」都按它算 */
export function promoTouchesYear(r: TableRow, year: number): boolean {
  const s = parsePromoDate(r['开始']);
  const e = parsePromoDate(r['结束'] || r['开始']);
  if (!s || !e) return false;
  const y0 = dayjs(`${year}-01-01`).valueOf();
  const y1 = dayjs(`${year}-12-31`).endOf('day').valueOf();
  return e.endOf('day').valueOf() >= y0 && s.startOf('day').valueOf() <= y1;
}

/** 把某国在指定年份内的促销行排成不重叠的横向子轨 */
export function layoutGanttBars(rows: TableRow[], year: number, dirtyKeys: ReadonlySet<string>): { bars: GanttBar[]; tracks: number } {
  const yearStart = dayjs(`${year}-01-01`).valueOf();
  const yearEnd = dayjs(`${year}-12-31`).endOf('day').valueOf();
  const span = Math.max(1, yearEnd - yearStart);

  const items: { row: TableRow; key: string; startMs: number; endMs: number; leftPct: number; widthPct: number; category: PromoCategory }[] = [];
  for (const r of rows) {
    const s = parsePromoDate(r['开始']);
    const e = parsePromoDate(r['结束'] || r['开始']);
    if (!s || !e) continue;
    const sMs = s.startOf('day').valueOf();
    const eMs = e.endOf('day').valueOf();
    if (eMs < yearStart || sMs > yearEnd) continue;
    const clampedS = Math.max(yearStart, sMs);
    const clampedE = Math.min(yearEnd, Math.max(clampedS, eMs));
    const rawLeftPct = ((clampedS - yearStart) / span) * 100;
    const timeWidthPct = Math.max(1.8, ((clampedE - clampedS) / span) * 100);
    const labelWidthPct = estimateLabelWidthPct(r['促销名']);
    const widthPct = Math.min(100, Math.max(timeWidthPct, labelWidthPct));
    const leftPct = Math.max(0, Math.min(rawLeftPct, 100 - widthPct));
    items.push({ row: r, key: rowKeyOf(r), startMs: clampedS, endMs: clampedE, leftPct, widthPct, category: classifyPromoType(r['促销名']) });
  }
  items.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  const trackEnds: number[] = [];
  const bars: GanttBar[] = [];
  for (const it of items) {
    let track = trackEnds.findIndex((endPct) => endPct + 0.5 <= it.leftPct);
    if (track < 0) {
      track = trackEnds.length;
      trackEnds.push(it.leftPct + it.widthPct);
    } else {
      trackEnds[track] = it.leftPct + it.widthPct;
    }
    bars.push({
      row: it.row,
      key: it.key,
      leftPct: it.leftPct,
      widthPct: Math.min(100 - it.leftPct, it.widthPct),
      track,
      dirty: dirtyKeys.has(it.key),
      category: it.category,
    });
  }
  return { bars, tracks: Math.max(1, trackEnds.length) };
}

export default function PromoPage({ canEdit, scopeCountry, onScopeChange }: PromoPageProps) {
  const { message } = App.useApp();
  const [regionFilter, setRegionFilter] = useState<string>(() => {
    if (!scopeCountry) return '全部';
    const hit = dimRegion.find((r) => r.enabled && r.country_code === scopeCountry);
    return hit?.region_name?.trim() || '全部';
  });
  useEffect(() => {
    if (!scopeCountry || draft.count > 0) return;
    const hit = dimRegion.find((r) => r.enabled && r.country_code === scopeCountry);
    const nextRegion = hit?.region_name?.trim();
    if (nextRegion) setRegionFilter(nextRegion);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeCountry]);
  const [configFilter, setConfigFilter] = useState<'all' | 'configured' | 'empty'>('all');
  const [query, setQuery] = useState('');
  const [view, setView] = useState<'gantt' | 'list'>('gantt');
  const [year, setYear] = useState<number>(() => new Date().getFullYear());
  /** 仅首次加载按数据初始化年份，避免每次保存/导入重置用户选中的年份（C-49） */
  const yearInitedRef = useRef(false);
  const reqIdRef = useRef(0);

  const [selectedCountries, setSelectedCountries] = useState<ReadonlySet<string>>(new Set());
  const [drawerCountry, setDrawerCountry] = useState<string | null>(null);
  const [copyFromCountry, setCopyFromCountry] = useState<string | null>(null);

  // 按节日批量下发 Drawer
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchName, setBatchName] = useState('');
  const [batchStart, setBatchStart] = useState<string>('');
  const [batchEnd, setBatchEnd] = useState<string>('');
  const [batchCountries, setBatchCountries] = useState<ReadonlySet<string>>(new Set());

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const reloadPromoRef = useRef<() => Promise<void>>(async () => {});
  const draft = useDraftRows('大促表', { onReload: () => reloadPromoRef.current() });
  const configVersion = useConfigVersion();
  const co = useMemo(() => new Map(countryOptions().map((o, i) => [o.value, i])), [configVersion]);
  const coRef = useRef(co);
  coRef.current = co;

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('大促表');
      if (seq !== reqIdRef.current) return;
      const orderMap = coRef.current;
      const sorted = [...r.rows].sort(
        (a, b) => (orderMap.get(a['国家']) ?? 1e9) - (orderMap.get(b['国家']) ?? 1e9) || (a['开始'] < b['开始'] ? -1 : a['开始'] > b['开始'] ? 1 : 0),
      );
      draft.setBase(sorted);
      if (!yearInitedRef.current && sorted.length) {
        const yearCounts = new Map<number, number>();
        for (const row of sorted) {
          const y = Number((row['开始'] ?? '').slice(0, 4));
          if (y >= 2020 && y <= 2035) yearCounts.set(y, (yearCounts.get(y) ?? 0) + 1);
        }
        const topYear = [...yearCounts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
        if (topYear) setYear(topYear);
        yearInitedRef.current = true;
      }
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setLoadError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  reloadPromoRef.current = load;

  useEffect(() => {
    void load();
    return () => {
      reqIdRef.current += 1;
    };
  }, [load]);

  /** 动态地区部与国家分组（完全由 dimRegion 驱动，绝不硬编码地区部或国家名） */
  const regionGroups = useMemo(() => {
    const map = new Map<string, { name: string; minSort: number; countries: (typeof dimRegion)[number][] }>();
    for (const r of [...dimRegion].sort((a, b) => a.sort - b.sort)) {
      const key = r.region_name || '其他地区';
      const entry = map.get(key) ?? { name: key, minSort: r.sort, countries: [] };
      entry.countries.push(r);
      entry.minSort = Math.min(entry.minSort, r.sort);
      map.set(key, entry);
    }
    return [...map.values()].sort((a, b) => a.minSort - b.minSort);
  }, [configVersion]);

  const regionNames = useMemo(() => ['全部', ...regionGroups.map((g) => g.name)], [regionGroups]);
  const countries = useMemo(() => countryOptions(), [configVersion]);
  /** 启用国家（批量下发的「全选 / 只选未配国家」只取这些；停用国家在前台筛选器里选不到，给它配档期没有意义） */
  const enabledCountries = useMemo(() => [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort), [configVersion]);

  /** 按国家代码聚合的促销行 */
  const rowsByCountry = useMemo(() => {
    const m = new Map<string, TableRow[]>();
    for (const r of draft.rows) {
      const cc = r['国家'] ?? '';
      const arr = m.get(cc);
      if (arr) arr.push(r);
      else m.set(cc, [r]);
    }
    return m;
  }, [draft.rows]);

  const yearOptions = useMemo(() => {
    const set = new Set<number>([year, new Date().getFullYear()]);
    for (const r of draft.rows) {
      const y = Number((r['开始'] ?? '').slice(0, 4));
      if (y >= 2020 && y <= 2035) set.add(y);
    }
    return [...set].sort((a, b) => a - b).map((y) => ({ value: y, label: `${y} 年` }));
  }, [draft.rows, year]);

  /** 按国家统计存在错误或未填完起止日期的草稿行，避免关闭抽屉后保存报错却在甘特上看不到定位入口 */
  const countryIssueSummary = useMemo(() => {
    const map = new Map<string, { hasError: boolean; incompleteCount: number; hasDirty: boolean }>();
    for (const r of draft.rows) {
      const cc = r['国家'] ?? '';
      if (!cc) continue;
      const k = rowKeyOf(r);
      const isErr = draft.results.get(k)?.status === 'error';
      const isDirty = draft.dirtyKeys.has(k);
      const hasAnyField = Boolean((r['促销名'] ?? '').trim() || (r['开始'] ?? '').trim() || (r['结束'] ?? '').trim());
      const validDates = parsePromoDate(r['开始']) != null && parsePromoDate(r['结束'] || r['开始']) != null;
      const isIncomplete = (k.startsWith('__new_') || isDirty) && hasAnyField && (!validDates || !(r['促销名'] ?? '').trim());
      if (!isErr && !isIncomplete && !isDirty) continue;
      const cur = map.get(cc) ?? { hasError: false, incompleteCount: 0, hasDirty: false };
      if (isErr) cur.hasError = true;
      if (isIncomplete) cur.incompleteCount += 1;
      if (isDirty) cur.hasDirty = true;
      map.set(cc, cur);
    }
    return map;
  }, [draft.rows, draft.results, draft.dirtyKeys]);

  const confirmDiscardIfDirty = useCallback((): boolean => {
    if (draft.count === 0) return true;
    if (!window.confirm(`有 ${draft.count} 处未保存修改，切换将放弃未保存内容，确定切换？`)) return false;
    draft.discard();
    return true;
  }, [draft]);

  /** 过滤后的地区部 × 国家（用于全景甘特）。已配 / 未配按当前年份算——此前按全部年份：
   *  只有 2026 年档期的国家在 2027 年甘特里仍显示「N 档」、筛「未配」找不到明年还没排的国家（审计 C-52） */
  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return regionGroups
      .filter((g) => {
        if (regionFilter === '全部' || g.name === regionFilter) return true;
        return g.countries.some((c) => {
          const iss = countryIssueSummary.get(c.country_code);
          return Boolean(iss?.hasError || (iss?.incompleteCount ?? 0) > 0);
        });
      })
      .map((g) => {
        const list = g.countries.filter((c) => {
          const iss = countryIssueSummary.get(c.country_code);
          if (iss?.hasError || (iss?.incompleteCount ?? 0) > 0) return true;
          const promos = rowsByCountry.get(c.country_code) ?? [];
          const n = view === 'gantt' ? promos.filter((p) => promoTouchesYear(p, year)).length : promos.length;
          if (configFilter === 'configured' && n === 0) return false;
          if (configFilter === 'empty' && n > 0) return false;
          if (!q) return true;
          if (c.country_name.toLowerCase().includes(q) || c.country_code.toLowerCase().includes(q)) return true;
          return promos.some(
            (p) => (p['促销名'] ?? '').toLowerCase().includes(q) || (p['关联平台'] ?? '').toLowerCase().includes(q),
          );
        });
        return { ...g, countries: list };
      })
      .filter((g) => g.countries.length > 0);
  }, [regionGroups, regionFilter, configFilter, query, rowsByCountry, view, year, countryIssueSummary]);

  const visibleCountryCodes = useMemo(() => filteredGroups.flatMap((g) => g.countries.map((c) => c.country_code)), [filteredGroups]);

  // 切换年份 / 地区部 / 配置状态 / 搜索后自动剔除已隐藏的国家勾选，防止批量下发或复制误改屏外国家
  useEffect(() => {
    if (loading) return;
    const visibleSet = new Set(visibleCountryCodes);
    setSelectedCountries((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const c of prev) {
        if (visibleSet.has(c)) next.add(c);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [visibleCountryCodes, loading]);
  /** 顶部「已配 N 国」：甘特视图按当前年份算（与下面的行、筛选同一口径），明细列表按全部年份 */
  const configuredCountryCount = useMemo(() => {
    void configVersion;
    return dimRegion.filter((c) => (rowsByCountry.get(c.country_code) ?? []).some((r) => (view === 'gantt' ? promoTouchesYear(r, year) : true))).length;
  }, [rowsByCountry, view, year, configVersion]);

  /** 明细列表视图过滤后的行（未保存/报错行始终保持可见，防止隐藏在筛选外导致无法定位） */
  const filteredListRows = useMemo(() => {
    const allowedCc = new Set(visibleCountryCodes);
    const q = query.trim().toLowerCase();
    return draft.rows.filter((r) => {
      const k = rowKeyOf(r);
      if (draft.dirtyKeys.has(k) || draft.results.has(k)) return true;
      if (!allowedCc.has(r['国家'] ?? '')) return false;
      if (!q) return true;
      return (
        countryNameOf(r['国家'] ?? '').toLowerCase().includes(q) ||
        (r['促销名'] ?? '').toLowerCase().includes(q) ||
        (r['关联平台'] ?? '').toLowerCase().includes(q)
      );
    });
  }, [draft.rows, draft.dirtyKeys, draft.results, visibleCountryCodes, query]);

  const exportFilteredPromos = useCallback(
    (format: 'xlsx' | 'csv'): void => {
      const allowedCc = new Set(visibleCountryCodes);
      const sourceRows =
        view === 'list'
          ? filteredListRows.filter((r) => !rowKeyOf(r).startsWith('__new_'))
          : draft.rows.filter(
              (r) =>
                !rowKeyOf(r).startsWith('__new_') &&
                allowedCc.has(r['国家'] ?? '') &&
                promoTouchesYear(r, year),
            );
      const stamp = localStamp().slice(0, 10);
      const baseName = `大促表-筛选-${stamp}`;
      if (format === 'xlsx') {
        downloadXlsx(
          [{ name: '大促表', rows: [PROMO_EXPORT_COLUMNS, ...sourceRows.map((r) => PROMO_EXPORT_COLUMNS.map((c) => r[c] ?? ''))] }],
          `${baseName}.xlsx`,
        );
      } else {
        saveBlob(rowsToCsv(PROMO_EXPORT_COLUMNS, sourceRows, { excelSafe: true }), `${baseName}.csv`);
      }
    },
    [view, filteredListRows, draft.rows, visibleCountryCodes, year],
  );

  const openCountryDrawer = useCallback(
    (cc: string): void => {
      setDrawerCountry(cc);
      onScopeChange?.({ countryCode: cc });
    },
    [onScopeChange],
  );

  /** 关闭单国抽屉时自动丢弃促销名/开始/结束全空的临时新增行，避免幽灵空行阻塞保存 */
  const closeCountryDrawer = useCallback((): void => {
    if (drawerCountry) {
      const promos = rowsByCountry.get(drawerCountry) ?? [];
      const emptyNewKeys: string[] = [];
      for (const r of promos) {
        const k = rowKeyOf(r);
        if (!k.startsWith('__new_')) continue;
        if (!(r['促销名'] ?? '').trim() && !(r['开始'] ?? '').trim() && !(r['结束'] ?? '').trim()) {
          emptyNewKeys.push(k);
        }
      }
      if (emptyNewKeys.length > 0) {
        draft.removeMany(emptyNewKeys);
      }
    }
    setDrawerCountry(null);
    setCopyFromCountry(null);
  }, [drawerCountry, rowsByCountry, draft]);

  const showListStatusCol = draft.count > 0 || draft.results.size > 0;

  const onSave = async (): Promise<void> => {
    const r = await draft.save(`管理台-大促表（${draft.count} 处）`);
    if (r.ok) {
      const refreshed = r.refreshed;
      const tail = refreshed ? (refreshed.ok ? '；价格走势的档期带已刷新' : refreshNote(refreshed)) : '';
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

  /** 明细列表新增一行：优先取当前可见国家并消除会隐藏新行的筛选（C-51），日期留空由用户填（C-50） */
  const addListRow = (): void => {
    const regionFallback = regionGroups.find((g) => regionFilter === '全部' || g.name === regionFilter)?.countries[0]?.country_code;
    const targetCc = visibleCountryCodes[0] ?? regionFallback ?? countries[0]?.value ?? '';
    if (configFilter === 'empty') setConfigFilter('all');
    const q = query.trim().toLowerCase();
    if (q && !countryNameOf(targetCc).toLowerCase().includes(q)) setQuery('');
    draft.add({ 国家: targetCc, 促销名: '', 开始: '', 结束: '', 关联平台: '' });
  };

  /** 复制某国档期到目标国家列表（跳过同促销名+同开始日期的已有行，清空跨国不通用平台）。
   *  源国家里还没填完的新行（促销名 / 开始日期为空或日期不合法）不复制——此前只按「促销名 + 开始」去重，
   *  会把校验不过的空白行一起带到别的国家（审计 C-52） */
  const copyPromosToCountries = (fromCc: string, targets: string[]): void => {
    const sourceRows = rowsByCountry.get(fromCc) ?? [];
    if (!sourceRows.length) {
      message.info(`${countryNameOf(fromCc)} 暂无档期可复制`);
      return;
    }
    const copyable = sourceRows.filter((r) => (r['促销名'] ?? '').trim() && parsePromoDate(r['开始']) != null && parsePromoDate(r['结束'] || r['开始']) != null);
    const skippedBlank = sourceRows.length - copyable.length;
    let added = 0;
    for (const targetCc of targets) {
      if (targetCc === fromCc) continue;
      const existing = new Set((rowsByCountry.get(targetCc) ?? []).map((r) => `${r['促销名']}\u001f${r['开始']}`));
      for (const s of copyable) {
        const k = `${s['促销名']}\u001f${s['开始']}`;
        if (existing.has(k)) continue;
        existing.add(k);
        draft.add({ 国家: targetCc, 促销名: s['促销名'], 开始: s['开始'], 结束: s['结束'], 关联平台: '' });
        added += 1;
      }
    }
    const tail = skippedBlank > 0 ? `（源国家有 ${skippedBlank} 条未填完的新行未复制）` : '';
    if (added > 0) message.success(`已从 ${countryNameOf(fromCc)} 复制 ${added} 条档期到草稿${tail}`);
    else message.info(copyable.length ? `目标国家均已包含相同档期，未新增${tail}` : `源国家的档期都还没填完，无可复制${tail}`);
  };

  /** 打开「按节日批量配多国」Drawer */
  const openBatchDrawer = (presetCountries?: ReadonlySet<string>): void => {
    setBatchCountries(presetCountries && presetCountries.size ? new Set(presetCountries) : new Set());
    setBatchOpen(true);
  };

  /** 批量下发：所选国家里已有相同档期（促销名 + 开始日期）的会被跳过——页脚按实际会写入的数量显示（审计 C-52） */
  const batchDup = (cc: string): boolean => {
    const name = batchName.trim();
    return !!name && !!batchStart && (rowsByCountry.get(cc) ?? []).some((r) => (r['促销名'] ?? '').trim() === name && (r['开始'] ?? '') === batchStart);
  };
  const batchWriteCount = useMemo(() => {
    const name = batchName.trim();
    const hasDup = (cc: string): boolean => (rowsByCountry.get(cc) ?? []).some((r) => (r['促销名'] ?? '').trim() === name && (r['开始'] ?? '') === batchStart);
    return [...batchCountries].filter((cc) => !(name && batchStart && hasDup(cc))).length;
  }, [batchCountries, batchName, batchStart, rowsByCountry]);
  const batchSkipCount = batchCountries.size - batchWriteCount;
  const batchDateOrderBad = !!batchStart && !!batchEnd && batchStart > batchEnd;
  const batchReady = !!batchName.trim() && !!batchStart && !!batchEnd && !batchDateOrderBad && batchWriteCount > 0;
  const batchMissingReasons = useMemo(() => {
    const missing: string[] = [];
    if (!batchName.trim()) missing.push('促销名');
    if (!batchStart) missing.push('开始日期');
    if (!batchEnd) missing.push('结束日期');
    if (batchDateOrderBad) missing.push('开始日期须早于或等于结束日期');
    if (batchCountries.size === 0) missing.push('至少 1 个国家');
    else if (batchWriteCount === 0) missing.push('所选国家均已存在同档期');
    return missing;
  }, [batchName, batchStart, batchEnd, batchDateOrderBad, batchCountries.size, batchWriteCount]);

  const promoNameOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: { value: string; label: string; searchText: string }[] = [];
    for (const p of FESTIVAL_PRESETS) {
      const k = p.name.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({
        value: p.name,
        label: p.label !== p.name ? `${p.name}（${p.label}）` : p.name,
        searchText: `${p.name} ${p.label}`.toLowerCase(),
      });
    }
    const existing = new Set<string>();
    for (const r of draft.rows) {
      const nm = (r['促销名'] ?? '').trim();
      if (nm && !seen.has(nm.toLowerCase())) existing.add(nm);
    }
    for (const nm of [...existing].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))) {
      seen.add(nm.toLowerCase());
      out.push({ value: nm, label: nm, searchText: nm.toLowerCase() });
    }
    return out;
  }, [draft.rows]);

  const applyBatchFestival = (): void => {
    const name = batchName.trim();
    if (!name || !batchStart || !batchEnd) {
      message.warning('请填写促销名与起止日期');
      return;
    }
    if (batchStart > batchEnd) {
      message.warning('开始日期不能晚于结束日期');
      return;
    }
    if (batchCountries.size === 0) {
      message.warning('请至少勾选一个国家');
      return;
    }
    if (batchWriteCount === 0) {
      message.info('所选国家均已存在该档期，未新增');
      return;
    }
    let added = 0;
    let skipped = 0;
    for (const cc of batchCountries) {
      if (batchDup(cc)) {
        skipped += 1;
        continue;
      }
      draft.add({ 国家: cc, 促销名: name, 开始: batchStart, 结束: batchEnd, 关联平台: '' });
      added += 1;
    }
    setBatchOpen(false);
    setSelectedCountries(new Set());
    if (added > 0) message.success(`已向 ${added} 个国家下发「${name}」到草稿${skipped ? `（跳过 ${skipped} 个已有相同档期国家）` : ''}`);
    else message.info('所选国家均已存在该档期，未新增');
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
        value={parsePromoDate(r[col])}
        onChange={(d) => draft.edit(rowKeyOf(r), { [col]: d ? d.format('YYYY-MM-DD') : '' })}
        aria-label={col}
        style={{ width: 124 }}
        allowClear={false}
      />
    ) : (
      <span className="tnum">{r[col]}</span>
    );

  const drawerRows = useMemo(
    // 比较函数相等时回 0（此前回 1，同一天开始的多条档期顺序不稳定——审计 C-52）
    () =>
      drawerCountry
        ? [...(rowsByCountry.get(drawerCountry) ?? [])].sort((a, b) => (a['开始'] < b['开始'] ? -1 : a['开始'] > b['开始'] ? 1 : (a['促销名'] ?? '') < (b['促销名'] ?? '') ? -1 : (a['促销名'] ?? '') > (b['促销名'] ?? '') ? 1 : 0))
        : [],
    [drawerCountry, rowsByCountry],
  );

  const countriesWithPromos = useMemo(() => {
    void configVersion;
    return dimRegion
      .filter((r) => (rowsByCountry.get(r.country_code)?.length ?? 0) > 0)
      .sort((a, b) => a.sort - b.sort)
      .map((r) => ({ value: r.country_code, label: `${r.country_name}（${rowsByCountry.get(r.country_code)?.length ?? 0} 档）` }));
  }, [rowsByCountry, configVersion]);

  const yearPromoCount = useMemo(
    () => (view === 'gantt' ? draft.rows.filter((r) => promoTouchesYear(r, year)).length : draft.rows.length),
    [draft.rows, view, year],
  );

  /** 当年墨黑「今日线」横向位置百分比；非当年返回 null */
  const todayPct = useMemo(() => {
    const now = dayjs();
    if (now.year() !== year) return null;
    const y0 = dayjs(`${year}-01-01`).valueOf();
    const y1 = dayjs(`${year}-12-31`).endOf('day').valueOf();
    return Math.max(0, Math.min(100, ((now.valueOf() - y0) / Math.max(1, y1 - y0)) * 100));
  }, [year]);

  return (
    <AdminProvider>
      <div className="lpl-admin-page">
        <AdminPageHeader
          title="大促档期"
          meta={`${view === 'gantt' ? `${year} 年 · ` : ''}已配 ${formatInt(configuredCountryCount)}/${formatInt(dimRegion.length)} 国 · 共 ${formatInt(yearPromoCount)} 条档期`}
          extra={
            <Space size={space.xs} wrap>
              <Segmented
                size="small"
                aria-label="视图切换"
                value={view}
                onChange={(v) => setView(v as 'gantt' | 'list')}
                options={[
                  { label: '全景甘特', value: 'gantt' },
                  { label: '明细列表', value: 'list' },
                ]}
              />
              {canEdit && (
                <Button size="small" type="primary" icon={<CalendarOutlined />} onClick={() => openBatchDrawer(selectedCountries)}>
                  按节日批量配多国
                </Button>
              )}
              <TableQuickIO
                table="大促表"
                canEdit={canEdit}
                filteredQuery={{ q: query.trim() || undefined }}
                onExportFiltered={exportFilteredPromos}
                unsavedCount={draft.count}
                onImported={onImported}
              />
            </Space>
          }
        />

        {/* 完整筛选条 + 3 套克制分类图例 */}
        <AdminFilterBar>
          <Segmented
            size="small"
            aria-label="地区部筛选"
            value={regionFilter}
            onChange={(v) => {
              const next = String(v);
              if (next === regionFilter) return;
              if (!confirmDiscardIfDirty()) return;
              setRegionFilter(next);
            }}
            options={regionNames.map((n) => ({ label: n, value: n }))}
          />
          <Segmented
            size="small"
            aria-label="配置状态"
            value={configFilter}
            onChange={(v) => setConfigFilter(v as 'all' | 'configured' | 'empty')}
            options={[
              { label: '全部', value: 'all' },
              { label: '已配', value: 'configured' },
              { label: '未配', value: 'empty' },
            ]}
          />
          {view === 'gantt' && (
            <Select
              size="small"
              popupMatchSelectWidth={false}
              aria-label="年份"
              value={year}
              onChange={(nextYear) => {
                if (nextYear === year) return;
                if (!confirmDiscardIfDirty()) return;
                setYear(nextYear);
              }}
              options={yearOptions}
              style={{ width: 96 }}
            />
          )}
          <Input
            allowClear
            size="small"
            aria-label="搜索大促"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索国家 / 促销名 / 平台"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ width: 224 }}
          />
          {view === 'gantt' && (
            <div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: adminFont.note, color: color.mute }}>
              {(['ec', 'holiday', 'season'] as const).map((cat) => {
                const st = PROMO_STYLE[cat];
                return (
                  <span key={cat} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <span style={{ width: 10, height: 10, borderRadius: 2, background: st.bg, border: `1px solid ${st.border}`, display: 'inline-block' }} />
                    <span>{st.label}</span>
                  </span>
                );
              })}
              {todayPct != null && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ width: 2, height: 10, background: color.ink, opacity: 0.65, display: 'inline-block' }} />
                  <span>今日</span>
                </span>
              )}
            </div>
          )}
        </AdminFilterBar>

        <div className="lpl-admin-content-pad">
          {/* 多选国家批量操作栏 */}
          {canEdit && view === 'gantt' && selectedCountries.size > 0 && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: space.sm,
                flexWrap: 'wrap',
                padding: `6px ${space.md}px`,
                marginBottom: space.md,
                borderRadius: radius.control,
                background: color.canvasSoft2,
                border: `1px solid ${color.hairline}`,
                fontSize: adminFont.body,
              }}
            >
              <span className="tnum" style={{ color: color.ink, fontWeight: 500 }}>
                已选 {formatInt(selectedCountries.size)} 国
              </span>
              <Button size="small" type="primary" onClick={() => openBatchDrawer(selectedCountries)}>
                向已选 {selectedCountries.size} 国批量下发节日
              </Button>
              <Select
                size="small"
                popupMatchSelectWidth={false}
                value={null}
                placeholder="从某国复制档期…"
                style={{ width: 140 }}
                options={countriesWithPromos}
                onChange={(fromCc: string) => {
                  copyPromosToCountries(fromCc, [...selectedCountries]);
                  setSelectedCountries(new Set());
                }}
              />
              <Button size="small" type="text" onClick={() => setSelectedCountries(new Set())}>
                取消选择
              </Button>
            </div>
          )}

          {canEdit && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
          {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
          {loadError && <Alert type="error" showIcon message={`大促表读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

          {/* 全景甘特视图（默认） */}
          {view === 'gantt' ? (
            loading ? (
              <p style={{ fontSize: adminFont.body, color: color.mute }}>正在读取大促表…</p>
            ) : filteredGroups.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前筛选条件下没有匹配的国家" />
            ) : (
              <div
                data-testid="promo-gantt"
                style={{
                  border: `1px solid ${color.hairline}`,
                  borderRadius: radius.control,
                  overflowX: 'auto',
                  background: color.canvas,
                }}
              >
                <div style={{ minWidth: 960 }}>
                  {/* 表头：国家 + 1月..12月 */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '204px 1fr',
                      borderBottom: `1px solid ${color.hairline}`,
                      background: color.canvasSoft,
                      fontSize: adminFont.note,
                      fontWeight: 600,
                      color: color.body,
                    }}
                  >
                    <div style={{ position: 'sticky', left: 0, zIndex: 4, background: color.canvasSoft, padding: `6px ${space.sm}px`, borderRight: `1px solid ${color.hairline}`, display: 'flex', alignItems: 'center', gap: 6 }}>
                      {canEdit && (
                        <Checkbox
                          checked={visibleCountryCodes.length > 0 && visibleCountryCodes.every((c) => selectedCountries.has(c))}
                          indeterminate={
                            visibleCountryCodes.some((c) => selectedCountries.has(c)) &&
                            !visibleCountryCodes.every((c) => selectedCountries.has(c))
                          }
                          aria-label="全选当前筛选国家"
                          onChange={(e) => {
                            setSelectedCountries((prev) => {
                              const next = new Set(prev);
                              for (const c of visibleCountryCodes) {
                                if (e.target.checked) next.add(c);
                                else next.delete(c);
                              }
                              return next;
                            });
                          }}
                        />
                      )}
                      <span>国家（{year} 年）</span>
                    </div>
                    <div style={{ paddingRight: 12, boxSizing: 'border-box' }}>
                      <div style={{ position: 'relative', display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)' }}>
                        {MONTHS.map((m) => (
                          <div
                            key={m}
                            className="tnum"
                            style={{
                              textAlign: 'center',
                              padding: '6px 0',
                              borderRight: m < 12 ? `1px solid ${color.hairline}` : undefined,
                            }}
                          >
                            {m}月
                          </div>
                        ))}
                        {todayPct != null && (
                          <div
                            data-testid="promo-today-line"
                            title={`今日（${dayjs().format('YYYY-MM-DD')}）`}
                            style={{
                              position: 'absolute',
                              left: `${todayPct}%`,
                              top: 0,
                              bottom: 0,
                              width: 1.5,
                              background: color.ink,
                              opacity: 0.55,
                              pointerEvents: 'none',
                              zIndex: 2,
                            }}
                          />
                        )}
                      </div>
                    </div>
                  </div>

                  {/* 按地区部分组渲染每个国家 */}
                  {filteredGroups.map((group) => (
                    <div key={group.name}>
                      <div
                        style={{
                          padding: `3px ${space.sm}px`,
                          background: color.canvasSoft2,
                          borderBottom: `1px solid ${color.hairline}`,
                          fontSize: adminFont.note,
                          fontWeight: 600,
                          color: color.mute,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <span>
                          {group.name}（<span className="tnum">{group.countries.length}</span> 国）
                        </span>
                      </div>
                      {group.countries.map((c) => {
                        const promos = rowsByCountry.get(c.country_code) ?? [];
                        const { bars, tracks } = layoutGanttBars(promos, year, draft.dirtyKeys);
                        const trackHeight = 23;
                        const rowHeight = Math.max(32, tracks * trackHeight + 8);
                        const checked = selectedCountries.has(c.country_code);
                        const issueInfo = countryIssueSummary.get(c.country_code);
                        const rowLabel = `${c.country_name}${c.enabled ? '' : '（停用）'}，${year} 年 ${bars.length} 档，打开档期维护`;
                        return (
                          // 国家行是键盘可达的按钮：回车 / 空格打开单国维护抽屉（审计 C-52）
                          <div
                            key={c.country_code}
                            className="lpl-gantt-row"
                            data-testid={`promo-country-row-${c.country_code}`}
                            role="button"
                            tabIndex={0}
                            aria-label={rowLabel}
                            onClick={() => openCountryDrawer(c.country_code)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                openCountryDrawer(c.country_code);
                              }
                            }}
                            style={{
                              display: 'grid',
                              gridTemplateColumns: '204px 1fr',
                              borderBottom: `1px solid ${color.hairline}`,
                              cursor: 'pointer',
                              minHeight: rowHeight,
                            }}
                          >
                            {/* 左列：复选框 + 中文国家名 + 档期数（横向滚到 12 月时固定可见） */}
                            <div
                              style={{
                                position: 'sticky',
                                left: 0,
                                zIndex: 3,
                                background: color.canvas,
                                padding: `4px ${space.sm}px`,
                                borderRight: `1px solid ${color.hairline}`,
                                display: 'flex',
                                alignItems: 'center',
                                gap: 6,
                                minWidth: 0,
                              }}
                            >
                              {canEdit && (
                                <Checkbox
                                  checked={checked}
                                  aria-label={`选择国家 ${c.country_name}`}
                                  onClick={(e) => e.stopPropagation()}
                                  onKeyDown={(e) => e.stopPropagation()}
                                  onChange={(e) => {
                                    setSelectedCountries((prev) => {
                                      const next = new Set(prev);
                                      if (e.target.checked) next.add(c.country_code);
                                      else next.delete(c.country_code);
                                      return next;
                                    });
                                  }}
                                />
                              )}
                              <span style={{ fontSize: adminFont.body, fontWeight: 500, color: color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                                {c.country_name}
                              </span>
                              {/* 档数按当前年份算（此前按全部年份，审计 C-52）；停用国家带标记 */}
                              {!c.enabled && <span style={{ fontSize: adminFont.note, color: color.mute, flexShrink: 0 }}>停用</span>}
                              {issueInfo?.hasError ? (
                                <span data-testid={`promo-country-issue-${c.country_code}`} style={{ flexShrink: 0 }}>
                                  <StatusTag tone="error">有错误</StatusTag>
                                </span>
                              ) : (issueInfo?.incompleteCount ?? 0) > 0 ? (
                                <span data-testid={`promo-country-issue-${c.country_code}`} style={{ flexShrink: 0 }}>
                                  <StatusTag tone="warn">待补全</StatusTag>
                                </span>
                              ) : null}
                              {bars.length > 0 ? (
                                <span className="tnum" data-testid="promo-year-count" style={{ fontSize: adminFont.note, color: color.body, background: color.canvasSoft2, borderRadius: radius.pill, padding: '0 6px', lineHeight: '18px', flexShrink: 0 }}>
                                  {bars.length} 档
                                </span>
                              ) : (
                                <span style={{ fontSize: adminFont.note, color: color.mute, flexShrink: 0 }}>未配</span>
                              )}
                            </div>

                            {/* 右侧 12 月时间轨（右侧预留 12px 内边距，防止 12 月下旬档期贴右边框被裁切） */}
                            <div data-testid={`promo-track-${c.country_code}`} style={{ paddingRight: 12, boxSizing: 'border-box', minHeight: rowHeight }}>
                              <div style={{ position: 'relative', minHeight: rowHeight }}>
                              {/* 月份网格底线 */}
                              <div
                                aria-hidden
                                style={{
                                  position: 'absolute',
                                  inset: 0,
                                  display: 'grid',
                                  gridTemplateColumns: 'repeat(12, 1fr)',
                                  pointerEvents: 'none',
                                }}
                              >
                                {MONTHS.map((m) => (
                                  <div key={m} style={{ borderRight: m < 12 ? `1px solid ${color.hairline}` : undefined }} />
                                ))}
                              </div>

                              {/* 今日纵线 */}
                              {todayPct != null && (
                                <div
                                  aria-hidden
                                  style={{
                                    position: 'absolute',
                                    left: `${todayPct}%`,
                                    top: 0,
                                    bottom: 0,
                                    width: 1.5,
                                    background: color.ink,
                                    opacity: 0.35,
                                    pointerEvents: 'none',
                                    zIndex: 2,
                                  }}
                                />
                              )}

                              {/* 大促色条（按类型 3 套克制配色，自动扩宽排子轨，不截成 A… / Bl…；贴右缘钳回 100% 不外溢） */}
                              {bars.map((b) => {
                                const st = b.dirty
                                  ? { bg: color.warningSoft, border: color.warning, fg: color.warningInk }
                                  : PROMO_STYLE[b.category];
                                const clampedWidthPct = Math.min(b.widthPct, Math.max(0, 100 - b.leftPct));
                                return (
                                  <Tooltip
                                    key={b.key}
                                    title={
                                      <div style={{ fontSize: adminFont.note }}>
                                        <div style={{ fontWeight: 600 }}>{b.row['促销名'] || '（未命名）'}</div>
                                        <div className="tnum">
                                          {/* 单日档期 / 还没填结束日：只写一个日期，不留「~ 」空尾（审计 C-52） */}
                                          {b.row['结束'] && b.row['结束'] !== b.row['开始'] ? `${b.row['开始']} ~ ${b.row['结束']}` : b.row['开始']}
                                        </div>
                                        <div>
                                          类型：{PROMO_STYLE[b.category].label} · 平台：{b.row['关联平台'] || '全部平台'}
                                        </div>
                                      </div>
                                    }
                                  >
                                    <div
                                      data-promo-cat={b.category}
                                      style={{
                                        position: 'absolute',
                                        left: `${b.leftPct}%`,
                                        width: `${clampedWidthPct}%`,
                                        top: 4 + b.track * trackHeight,
                                        height: 19,
                                        borderRadius: 4,
                                        background: st.bg,
                                        border: `1px solid ${st.border}`,
                                        color: st.fg,
                                        fontSize: adminFont.note,
                                        fontWeight: b.category === 'ec' ? 500 : 400,
                                        lineHeight: '17px',
                                        padding: '0 6px',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                        zIndex: 1,
                                      }}
                                    >
                                      {b.row['促销名'] || '未命名'}
                                    </div>
                                  </Tooltip>
                                );
                              })}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            )
          ) : (
            /* 明细列表视图 */
            <>
              {canEdit && (
                <div style={{ marginBottom: space.sm, display: 'flex', justifyContent: 'flex-end' }}>
                  <Button size="small" icon={<PlusOutlined />} onClick={addListRow}>
                    新增一条档期
                  </Button>
                </div>
              )}
              <Table<TableRow>
                className="lpl-admin-table"
                size="small"
                loading={loading}
                rowKey={rowKeyOf}
                dataSource={filteredListRows}
                pagination={{ defaultPageSize: 100, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {t} 行</span> }}
                rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
                locale={{ emptyText: '当前筛选条件下没有大促档期' }}
                columns={[
                  {
                    title: (
                      <>
                        国家<ReqStar />
                      </>
                    ),
                    dataIndex: '国家',
                    width: 120,
                    render: (v: string, r) =>
                      canEdit ? (
                        <Select
                          size="small"
                          popupMatchSelectWidth={false}
                          value={v}
                          options={countries}
                          onChange={(cc) => draft.edit(rowKeyOf(r), { 国家: cc, 关联平台: '' })}
                          style={{ width: 112 }}
                          aria-label="国家"
                          showSearch
                          optionFilterProp="label"
                        />
                      ) : (
                        countryNameOf(v)
                      ),
                  },
                  {
                    title: (
                      <>
                        促销名<ReqStar />
                      </>
                    ),
                    dataIndex: '促销名',
                    width: 204,
                    render: (v: string, r) =>
                      canEdit ? (
                        <AutoComplete
                          size="small"
                          popupMatchSelectWidth={false}
                          style={{ width: '100%' }}
                          value={v ?? ''}
                          options={promoNameOptions}
                          filterOption={(input, opt) => {
                            const qLow = input.trim().toLowerCase();
                            if (!qLow) return true;
                            return String((opt as { searchText?: string } | undefined)?.searchText ?? opt?.value ?? '').includes(qLow);
                          }}
                          onChange={(next) => draft.edit(rowKeyOf(r), { 促销名: String(next ?? '') })}
                        >
                          <Input size="small" aria-label="促销名" placeholder="选择或输入促销名" />
                        </AutoComplete>
                      ) : (
                        v
                      ),
                  },
                  {
                    title: (
                      <>
                        开始<ReqStar />
                      </>
                    ),
                    dataIndex: '开始',
                    width: 138,
                    render: (_: string, r) => dateCell(r, '开始'),
                  },
                  {
                    title: (
                      <>
                        结束<ReqStar />
                      </>
                    ),
                    dataIndex: '结束',
                    width: 138,
                    render: (_: string, r) => dateCell(r, '结束'),
                  },
                  {
                    title: '关联平台（选填）',
                    dataIndex: '关联平台',
                    render: (v: string, r) => {
                      const list = parsePromoPlatforms(v);
                      if (!canEdit) return list.join(PLAT_SEP) || '全部平台';
                      const opts = [...new Set([...platformsOf(r['国家'], dimChannel), ...list.filter((p) => !PROMO_INVALID_PLACEHOLDERS.has(p))])].map((p) => ({ value: p, label: p }));
                      return (
                        <Select
                          size="small"
                          popupMatchSelectWidth={false}
                          mode="tags"
                          value={list}
                          options={opts}
                          placeholder="留空 = 全部平台"
                          onChange={(vals: string[]) => draft.edit(rowKeyOf(r), { 关联平台: serializePromoPlatforms(vals) })}
                          style={{ width: '100%', minWidth: 180 }}
                          aria-label="关联平台"
                        />
                      );
                    },
                  },
                  ...(showListStatusCol ? [{ title: '状态', key: 'st', width: 72, render: (_: unknown, r: TableRow) => statusOf(r) }] : []),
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
                              className="lpl-admin-quiet-danger"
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
            </>
          )}
        </div>
      </div>

      {/* 单国编辑抽屉（不含国家列，专注该国档期） */}
      <Drawer
        open={drawerCountry != null}
        onClose={closeCountryDrawer}
        width={460}
        destroyOnHidden
        title={drawerCountry ? `${countryNameOf(drawerCountry)} · 大促档期（${drawerRows.length} 档）` : ''}
        extra={
          canEdit && drawerCountry ? (
            <Button
              size="small"
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => draft.add({ 国家: drawerCountry, 促销名: '', 开始: '', 结束: '', 关联平台: '' })}
            >
              新增一条档期
            </Button>
          ) : null
        }
      >
        {drawerCountry && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
            {canEdit && countriesWithPromos.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: space.sm,
                  padding: `${space.sm}px ${space.md}px`,
                  borderRadius: radius.control,
                  background: color.canvasSoft,
                  border: `1px solid ${color.hairline}`,
                }}
              >
                <CopyOutlined style={{ color: color.mute }} />
                <Select
                  size="small"
                  popupMatchSelectWidth={false}
                  value={copyFromCountry}
                  onChange={setCopyFromCountry}
                  placeholder="从其他国家复制档期…"
                  options={countriesWithPromos.filter((o) => o.value !== drawerCountry)}
                  style={{ flex: 1 }}
                  showSearch
                  optionFilterProp="label"
                />
                <Button
                  size="small"
                  disabled={!copyFromCountry}
                  onClick={() => {
                    if (copyFromCountry) {
                      copyPromosToCountries(copyFromCountry, [drawerCountry]);
                      setCopyFromCountry(null);
                    }
                  }}
                >
                  复制
                </Button>
              </div>
            )}

            {drawerRows.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`${countryNameOf(drawerCountry)} 尚未配置大促档期`} />
            ) : (
              drawerRows.map((r) => {
                const k = rowKeyOf(r);
                const list = parsePromoPlatforms(r['关联平台']);
                const platOpts = [...new Set([...platformsOf(drawerCountry, dimChannel), ...list.filter((p) => !PROMO_INVALID_PLACEHOLDERS.has(p))])].map((p) => ({ value: p, label: p }));
                const startDt = parsePromoDate(r['开始']);
                const endDt = parsePromoDate(r['结束']);
                const dateOrderBad = startDt != null && endDt != null && startDt.isAfter(endDt, 'day');
                return (
                  <div
                    key={k}
                    style={{
                      padding: space.md,
                      borderRadius: radius.control,
                      border: `1px solid ${dateOrderBad ? color.error : draft.dirtyKeys.has(k) ? selectAccent : color.hairline}`,
                      background: color.canvas,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: space.sm,
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 2 }}>
                        <span style={{ fontSize: adminFont.note, color: color.body }}>
                          促销名<ReqStar />
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          {statusOf(r)}
                          {canEdit && (
                            <Button size="small" type="text" className="lpl-admin-quiet-danger" icon={<DeleteOutlined />} aria-label="删除档期" onClick={() => draft.remove(k)} />
                          )}
                        </span>
                      </div>
                      {canEdit ? (
                        <AutoComplete
                          size="small"
                          popupMatchSelectWidth={false}
                          style={{ width: '100%' }}
                          value={r['促销名'] ?? ''}
                          options={promoNameOptions}
                          filterOption={(input, opt) => {
                            const qLow = input.trim().toLowerCase();
                            if (!qLow) return true;
                            return String((opt as { searchText?: string } | undefined)?.searchText ?? opt?.value ?? '').includes(qLow);
                          }}
                          onChange={(next) => draft.edit(k, { 促销名: String(next ?? '') })}
                        >
                          <Input size="small" aria-label="促销名" placeholder="输入促销名称（如 Black Friday）" />
                        </AutoComplete>
                      ) : (
                        <span style={{ fontWeight: 500, color: color.ink }}>{r['促销名']}</span>
                      )}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.sm }}>
                      <div>
                        <div style={{ fontSize: adminFont.note, color: color.body, marginBottom: 2 }}>
                          开始日期<ReqStar />
                        </div>
                        {dateCell(r, '开始')}
                      </div>
                      <div>
                        <div style={{ fontSize: adminFont.note, color: color.body, marginBottom: 2 }}>
                          结束日期<ReqStar />
                        </div>
                        {dateCell(r, '结束')}
                      </div>
                    </div>
                    {dateOrderBad && (
                      <div role="alert" data-testid="promo-drawer-order-error" style={{ fontSize: adminFont.note, color: color.error }}>
                        开始日期不能晚于结束日期
                      </div>
                    )}
                    <div>
                      <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 2 }}>关联平台（选填，留空 = 该国全部平台）</div>
                      {canEdit ? (
                        <Select
                          size="small"
                          popupMatchSelectWidth={false}
                          mode="tags"
                          value={list}
                          options={platOpts}
                          placeholder="留空 = 全部平台，可选或输入新平台"
                          onChange={(vals: string[]) => draft.edit(k, { 关联平台: serializePromoPlatforms(vals) })}
                          style={{ width: '100%' }}
                          aria-label="关联平台"
                        />
                      ) : (
                        <span style={{ fontSize: adminFont.body, color: color.body }}>{list.join(PLAT_SEP) || '全部平台'}</span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </Drawer>

      {/* 按节日批量下发 Drawer */}
      <Drawer
        open={batchOpen}
        onClose={() => setBatchOpen(false)}
        width={480}
        destroyOnHidden
        title="按节日批量配多国"
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: space.sm }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span className="tnum" data-testid="promo-batch-count" style={{ fontSize: adminFont.body, color: color.mute }}>
                {batchSkipCount > 0
                  ? `将写入 ${formatInt(batchWriteCount)} 个国家到草稿（跳过 ${formatInt(batchSkipCount)} 个已有相同档期）`
                  : `将写入 ${formatInt(batchCountries.size)} 个国家到草稿`}
              </span>
              {!batchReady && batchMissingReasons.length > 0 && (
                <span data-testid="promo-batch-missing-hint" style={{ fontSize: adminFont.note, color: color.mute }}>
                  还需完善：{batchMissingReasons.join('、')}
                </span>
              )}
            </div>
            <Space size={space.sm}>
              <Button size="small" onClick={() => setBatchOpen(false)}>
                取消
              </Button>
              <Button size="small" type="primary" onClick={applyBatchFestival} disabled={!batchReady} data-testid="promo-batch-apply">
                写入草稿
              </Button>
            </Space>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 6 }}>常用节日模板（公历固定档期自动填日期，浮动节日请按当年日历确认日期）</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {FESTIVAL_PRESETS.map((p) => {
                const active = batchName === p.name;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setBatchName(p.name);
                      setBatchStart(p.startMD ? `${year}-${p.startMD}` : '');
                      setBatchEnd(p.endMD ? `${year}-${p.endMD}` : '');
                    }}
                    style={{
                      height: 24,
                      padding: '0 8px',
                      borderRadius: radius.control,
                      border: `1px solid ${active ? selectAccent : color.hairline}`,
                      background: active ? selectSoft : color.canvas,
                      color: active ? selectSoftInk : color.body,
                      fontSize: adminFont.note,
                      cursor: 'pointer',
                    }}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div style={{ fontSize: adminFont.note, color: color.body, marginBottom: 4 }}>
              促销名<ReqStar />
            </div>
            <AutoComplete
              size="small"
              popupMatchSelectWidth={false}
              style={{ width: '100%' }}
              value={batchName}
              options={promoNameOptions}
              filterOption={(input, opt) => {
                const qLow = input.trim().toLowerCase();
                if (!qLow) return true;
                return String((opt as { searchText?: string } | undefined)?.searchText ?? opt?.value ?? '').includes(qLow);
              }}
              onChange={(next) => setBatchName(String(next ?? ''))}
            >
              <Input size="small" aria-label="促销名" placeholder="如 Black Friday / 斋月大促" />
            </AutoComplete>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.sm }}>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.body, marginBottom: 4 }}>
                开始日期<ReqStar />
              </div>
              <DatePicker
                size="small"
                style={{ width: '100%' }}
                aria-label="开始日期"
                value={batchStart ? dayjs(batchStart) : null}
                onChange={(d) => setBatchStart(d ? d.format('YYYY-MM-DD') : '')}
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.body, marginBottom: 4 }}>
                结束日期<ReqStar />
              </div>
              <DatePicker
                size="small"
                style={{ width: '100%' }}
                aria-label="结束日期"
                value={batchEnd ? dayjs(batchEnd) : null}
                onChange={(d) => setBatchEnd(d ? d.format('YYYY-MM-DD') : '')}
              />
            </div>
          </div>
          {/* 起止顺序在填的时候就指出来，不等写入被服务器打回（审计 C-52） */}
          {batchDateOrderBad && (
            <div role="alert" data-testid="promo-batch-order-error" style={{ fontSize: adminFont.note, color: color.error }}>
              开始日期不能晚于结束日期
            </div>
          )}

          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <span style={{ fontSize: adminFont.note, color: color.body }}>
                选择下发国家<ReqStar />
                <span style={{ color: color.mute }}>（按地区部分组）</span>
              </span>
              <Space size={4}>
                <Button size="small" type="link" style={{ padding: '0 4px', fontSize: adminFont.note }} onClick={() => setBatchCountries(new Set(enabledCountries.map((c) => c.country_code)))}>
                  全选
                </Button>
                <Button
                  size="small"
                  type="link"
                  style={{ padding: '0 4px', fontSize: adminFont.note }}
                  onClick={() =>
                    setBatchCountries(
                      new Set(enabledCountries.filter((c) => !(rowsByCountry.get(c.country_code) ?? []).some((r) => promoTouchesYear(r, year))).map((c) => c.country_code)),
                    )
                  }
                >
                  只选未配国家
                </Button>
                <Button size="small" type="link" style={{ padding: '0 4px', fontSize: adminFont.note }} onClick={() => setBatchCountries(new Set())}>
                  清空
                </Button>
              </Space>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
              {regionGroups.map((g) => {
                const codes = g.countries.filter((c) => c.enabled).map((c) => c.country_code);
                const allIn = codes.length > 0 && codes.every((c) => batchCountries.has(c));
                return (
                  <div
                    key={g.name}
                    style={{
                      padding: space.sm,
                      borderRadius: radius.control,
                      border: `1px solid ${color.hairline}`,
                      background: color.canvasSoft,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                      <span style={{ fontSize: adminFont.note, fontWeight: 600, color: color.body }}>{g.name}</span>
                      <Button
                        size="small"
                        type="text"
                        disabled={codes.length === 0}
                        style={{ fontSize: adminFont.note, height: 20, padding: '0 6px' }}
                        onClick={() => {
                          setBatchCountries((prev) => {
                            const next = new Set(prev);
                            for (const c of codes) {
                              if (allIn) next.delete(c);
                              else next.add(c);
                            }
                            return next;
                          });
                        }}
                      >
                        {allIn ? '取消整地区部' : '+ 选中整地区部'}
                      </Button>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {g.countries.map((c) => {
                        const on = batchCountries.has(c.country_code);
                        // 「未配」按当前年份算；停用国家不能下发（前台筛选器里选不到它）
                        const empty = !(rowsByCountry.get(c.country_code) ?? []).some((r) => promoTouchesYear(r, year));
                        const off = !c.enabled;
                        return (
                          <button
                            key={c.country_code}
                            type="button"
                            disabled={off}
                            aria-pressed={on}
                            onClick={() => {
                              setBatchCountries((prev) => {
                                const next = new Set(prev);
                                if (next.has(c.country_code)) next.delete(c.country_code);
                                else next.add(c.country_code);
                                return next;
                              });
                            }}
                            style={{
                              height: 24,
                              padding: '0 8px',
                              borderRadius: radius.control,
                              border: `1px solid ${on ? selectAccent : color.hairline}`,
                              background: on ? selectSoft : color.canvas,
                              color: on ? selectSoftInk : off ? color.mute : color.ink,
                              fontSize: adminFont.note,
                              cursor: off ? 'default' : 'pointer',
                              opacity: off ? 0.7 : 1,
                            }}
                          >
                            {c.country_name}
                            {off ? <span style={{ color: color.mute, marginLeft: 3 }}>停用</span> : empty ? <span style={{ color: color.mute, marginLeft: 3 }}>未配</span> : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </Drawer>
    </AdminProvider>
  );
}
