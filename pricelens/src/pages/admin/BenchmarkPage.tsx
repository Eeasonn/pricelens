// ============================================================
// 数据管理台 · 竞品对标（Direction B · 二维规格对标矩阵）：
//  · 顶部筛选条：地区部 → 国家（RegionCountrySelect）+ 产业 Segmented + 系列筛选 + 配对状态筛选 + 搜索
//    + 快捷批量动作（一键近价补齐空白格 / 按档位自动配 / 模板存取 / 快捷导入导出 TableQuickIO）。
//  · 主体二维矩阵：
//      行 = 我司主品（按系列分组，逐行一个「型号 × 规格」，含多选框、规格标、美元现价、已配数）
//      列 = 纯竞品品牌列（严格按后台 brandOrderFor(cc, industry) 排序，彻底排除我司品牌！）
//      格 = 该我司规格 × 该竞品品牌已配置的竞品芯片（传播名 + 规格 + 美元价 + 价差 + ×移除）。
//  · 点击任一矩阵单元格 → 右侧 440px Drawer，列出该竞品品牌在当前国家 × 产业下的全部规格
//    （含当前没有现价的，价格列显示「—」），按 |Δ$| 升序排，支持搜索与「只看同档位」过滤，勾选即实时写入草稿并亮起保存条。
//  · 保留全部已导出的纯函数与类型，按 (国家, 主品牌, 主型号, 主配置1, 主配置2) 粒度精准写回对标表。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, Drawer, Dropdown, Empty, Input, Modal, Segmented, Select, Space, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import { CloseOutlined, DownOutlined, PlusOutlined, SaveOutlined, SearchOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { dimProduct, dimRegion, factPriceWeekly } from '../../data';
import { useConfigVersion } from '../../state/benchmark';
import { AdminApiError, apiErrorText, fetchAllRows, refreshNote, refreshPack, rowsToCsv, trackAnalyticsEvent, writeRows, type RowResult, type TableRow } from '../../data/adminApi';
import { brandOrderFor, sortBrandsByOrder } from '../../dataModel/brandOrder';
import { currentPricesByGroup, groupKeyOf, priceBandOf, type GroupPriceEntry } from '../../dataModel/tierPrice';
import { productDisplayName } from '../../dataModel/displayName';
import { downloadXlsx } from '../../dataModel/xlsx';
import type { Industry } from '../../dataModel/types';
import type { ProductSelection } from '../../state/filtersTypes';
import { registerLeaveGuard } from '../../state/PageContext';
import { registerReloadDirtyCheck } from '../../data/serviceMode';
import { color, formatPrice, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import BrandDot, { brandLabelOf } from '../../components/BrandMark';
import { brandOfModel, compareRomram, configTextOf, modelNameOf, ownBrand } from '../../components/ProductCascader/tree';
import RegionCountrySelect from '../../components/FilterBar/RegionCountrySelect';
import { priceMatches } from '../../components/ProductPicker/recommend';
import { selKey } from '../../state/mainSelection';
import { AdminFilterBar, AdminPageHeader, AdminProvider, adminFont, countryNameOf, countryOptions, emitAdminBadges, formatInt, localStamp, saveBlob } from './adminUi';
import { extractZeroPriceTreeEntries, getCachedAdminTreeRows, nk } from './productTreeModel';
import TableQuickIO from './TableQuickIO';
// 管理台的产业名录与默认产业只有 adminIndustries 一份（审计 C-33）
import { ADMIN_INDUSTRY_ENTRIES, DEFAULT_ADMIN_INDUSTRY_CODE } from './adminIndustries';

/** 国家编码 → dimRegion 行（双层筛选器的路径用） */
const dimRegionOf = (cc: string): (typeof dimRegion)[number] | undefined => dimRegion.find((r) => r.country_code === cc);

// ---------------- 纯函数（单测覆盖，严格保留全部导出） ----------------

/** 一条竞品配置（写表 / 显示共用）：brand / model / cat1–2 定位一行；romram / usd 供显示 */
export interface BenchComp {
  brand: string;
  model: string;
  cat1: string;
  cat2: string;
  /** 主数据 romram 原值（查不到主数据 = 配置1 原文） */
  romram: string;
  usd: number | null;
}

export const compKeyOf = (c: Pick<BenchComp, 'brand' | 'model' | 'cat1' | 'cat2'>): string =>
  [c.brand, c.model, c.cat1, c.cat2].map((x) => (x ?? '').trim()).join('\u001f');

const norm = (s: string): string => (s ?? '').replace(/\s+/g, '');

/** 型号 × 配置 → 产品行索引（brand|型号|配置1|配置2 与 modelId|romram 两个键） */
export function productIndexes() {
  const byAttr = new Map<string, (typeof dimProduct)[number]>();
  const byRomram = new Map<string, (typeof dimProduct)[number]>();
  for (const p of dimProduct) {
    const attr = `${p.brand}|${p.model_name}|${(p.cat1 ?? '').trim()}|${(p.cat2 ?? '').trim()}`;
    if (!byAttr.has(attr)) byAttr.set(attr, p);
    const rr = `${p.model_id}|${norm(p.romram)}`;
    if (!byRomram.has(rr)) byRomram.set(rr, p);
  }
  return { byAttr, byRomram };
}

/** 竞品 → 勾选组；查不到主数据的竞品返回 null */
export function compToSel(c: BenchComp, idx: ReturnType<typeof productIndexes>): ProductSelection | null {
  const p = idx.byAttr.get(`${c.brand}|${c.model}|${(c.cat1 ?? '').trim()}|${(c.cat2 ?? '').trim()}`);
  if (!p) return null;
  const skuIds = dimProduct.filter((x) => x.model_id === p.model_id && x.romram === p.romram).map((x) => x.sku_id);
  return { modelId: p.model_id, romram: p.romram, skuIds: skuIds.length ? skuIds : [p.sku_id] };
}

/** 勾选组 → 竞品（写表用）；priceIndex = currentPricesByGroup（取美元现价） */
export function selToComp(sel: ProductSelection, idx: ReturnType<typeof productIndexes>, priceIndex?: ReadonlyMap<string, GroupPriceEntry>): BenchComp {
  const p = idx.byRomram.get(`${sel.modelId}|${norm(sel.romram)}`);
  const brand = p?.brand ?? brandOfModel(sel.modelId);
  const model = p?.model_name ?? modelNameOf(sel.modelId);
  return {
    brand,
    model,
    cat1: p?.cat1 ?? '',
    cat2: p?.cat2 ?? '',
    romram: p?.romram ?? sel.romram,
    usd: priceIndex?.get(groupKeyOf(sel.modelId, sel.romram))?.price.usd ?? null,
  };
}

/** 从对标表行还原竞品（按行ID 之外的列） */
export function compOfRow(r: TableRow, idx: ReturnType<typeof productIndexes>, priceIndex?: ReadonlyMap<string, GroupPriceEntry>): BenchComp {
  const cat1 = (r['竞品配置1'] ?? '').trim();
  const cat2 = (r['竞品配置2'] ?? '').trim();
  const brand = r['竞品品牌'] ?? '';
  const model = r['竞品型号'] ?? '';
  const p = idx.byAttr.get(`${brand}|${model}|${cat1}|${cat2}`);
  return {
    brand,
    model,
    cat1,
    cat2,
    romram: p?.romram ?? cat1,
    usd: p && priceIndex ? priceIndex.get(groupKeyOf(p.model_id, p.romram))?.price.usd ?? null : null,
  };
}

/** 某主品在表里的行（国家编码 × 主品四列 × 主配置） */
export function mainRowsOf(rows: readonly TableRow[], cc: string, brand: string, model: string, cat1: string, cat2: string): TableRow[] {
  return rows.filter(
    (r) => r['国家'] === cc && (r['主品牌'] ?? '') === brand && (r['主型号'] ?? '') === model && (r['主配置1'] ?? '').trim() === cat1 && (r['主配置2'] ?? '').trim() === cat2,
  );
}

/** 主品全部配置组的行（同型号可能有多个配置组） */
export function mainGroupsOf(rows: readonly TableRow[], cc: string, brand: string, model: string): { cat1: string; cat2: string; rows: TableRow[] }[] {
  const groups = new Map<string, TableRow[]>();
  for (const r of rows) {
    if (r['国家'] !== cc || (r['主品牌'] ?? '') !== brand || (r['主型号'] ?? '') !== model) continue;
    const key = `${(r['主配置1'] ?? '').trim()}\u001f${(r['主配置2'] ?? '').trim()}`;
    const arr = groups.get(key);
    if (arr) arr.push(r);
    else groups.set(key, [r]);
  }
  return [...groups.entries()]
    .map(([key, rs]) => {
      const [cat1 = '', cat2 = ''] = key.split('\u001f');
      return { cat1, cat2, rows: [...rs].sort((a, b) => (Number(a['对标次序']) || 0) - (Number(b['对标次序']) || 0)) };
    })
    .sort((a, b) => (Number(a.rows[0]?.['对标次序']) || 0) - (Number(b.rows[0]?.['对标次序']) || 0));
}

/** 行改动（保存时提交）：被改主品的旧行删除 + 新行新增，对标次序 = 数组序 1..n */
export function compsToRows(cc: string, brand: string, model: string, cat1: string, cat2: string, comps: readonly BenchComp[]): TableRow[] {
  return comps.map((c, i) => ({
    国家: cc,
    主品牌: brand,
    主型号: model,
    主配置1: cat1,
    主配置2: cat2,
    主配置3: '',
    主配置4: '',
    对标次序: String(i + 1),
    竞品品牌: c.brand,
    竞品型号: c.model,
    竞品配置1: c.cat1,
    竞品配置2: c.cat2,
    竞品配置3: '',
    竞品配置4: '',
  }));
}

/** 按档位自动配（通用规则）：主品所在档位里，其他品牌价格最近的各 1 款（并列 → 名称） */
export function tierNearestMatches(main: ProductSelection, byGroup: ReadonlyMap<string, GroupPriceEntry>): ProductSelection[] {
  const base = byGroup.get(groupKeyOf(main.modelId, main.romram));
  if (!base || base.price.usd == null || base.tier == null) return [];
  const baseUsd = base.price.usd;
  const mainBrand = brandOfModel(main.modelId);
  const byBrand = new Map<string, { sel: ProductSelection; gap: number; name: string }>();
  for (const entry of byGroup.values()) {
    const brand = brandOfModel(entry.sel.modelId);
    if (brand === mainBrand || entry.price.usd == null || entry.tier !== base.tier) continue;
    const cand = {
      sel: entry.sel,
      gap: Math.abs(entry.price.usd - baseUsd),
      name: modelNameOf(entry.sel.modelId),
    };
    const cur = byBrand.get(brand);
    if (!cur || cand.gap < cur.gap - 1e-9 || (Math.abs(cand.gap - cur.gap) <= 1e-9 && cand.name.localeCompare(cur.name, 'en', { numeric: true }) < 0)) byBrand.set(brand, cand);
  }
  return [...byBrand.values()].sort((a, b) => a.gap - b.gap || a.name.localeCompare(b.name, 'en', { numeric: true })).map((x) => x.sel);
}

/** 竞品显示名 = 传播名 ‖ 型号（查不到主数据回落型号原文） */
export function compDisplayOf(c: Pick<BenchComp, 'brand' | 'model' | 'cat1' | 'cat2'>, idx: ReturnType<typeof productIndexes>): string {
  const p = idx.byAttr.get(`${c.brand}|${c.model}|${(c.cat1 ?? '').trim()}|${(c.cat2 ?? '').trim()}`);
  return p ? productDisplayName(p) : c.model;
}

/** 对标表的列（「仅导出当前筛选」由前端生成文件时用；与服务端 tables.py 的列序一致） */
export const BENCH_TABLE_COLUMNS: string[] = [
  '行ID', '国家', '主品牌', '主型号', '主配置1', '主配置2', '主配置3', '主配置4', '对标次序',
  '竞品品牌', '竞品型号', '竞品配置1', '竞品配置2', '竞品配置3', '竞品配置4',
];

/** 保存被拒的行里，原因是「竞品侧在主表没有价格行」的竞品 → 对应到主品规格与竞品键
 *  （2026-12-04 审计 C-45）。服务端对「竞品侧」逐行要求在该国有价格行，配好的竞品一旦在主表里
 *  没了价格行，整批都会被拒；results 的 line = 本次提交批内序号（1 起）。主品侧被拒的不在此列。 */
export function staleCompsOf(
  results: readonly RowResult[],
  upserts: readonly TableRow[],
  units: readonly { unitKey: string; model: string; group: { cat1: string; cat2: string } }[],
): { unitKey: string; compKey: string }[] {
  const out: { unitKey: string; compKey: string }[] = [];
  for (const r of results) {
    if (r.status !== 'error' || !r.reasons.some((x) => x.startsWith('竞品侧') && (x.includes('没有匹配的价格行') || x.includes('没有价格行')))) continue;
    const row = upserts[(r.line ?? 0) - 1];
    if (!row) continue;
    const u = units.find((x) => x.model === (row['主型号'] ?? '').trim() && x.group.cat1 === (row['主配置1'] ?? '').trim() && x.group.cat2 === (row['主配置2'] ?? '').trim());
    if (!u) continue;
    out.push({ unitKey: u.unitKey, compKey: compKeyOf({ brand: row['竞品品牌'] ?? '', model: row['竞品型号'] ?? '', cat1: row['竞品配置1'] ?? '', cat2: row['竞品配置2'] ?? '' }) });
  }
  return out;
}

// ---------------- 模板（localStorage，按国家 × 产业分） ----------------

export interface BenchTemplate {
  name: string;
  comps: { brand: string; model: string; cat1: string; cat2: string }[];
}

export const BENCH_TPL_KEY = 'LPL3.admin.benchTemplates';
/** 每个范围（国家 × 产业）最多保留的模板数；超出时最旧的被挤出（存之前在弹窗里提示是哪一个） */
export const BENCH_TPL_MAX = 20;
export const benchTplScopeKey = (cc: string, industry: string): string => `${cc}|${industry}`;

const isText = (v: unknown): v is string => typeof v === 'string';

/** 单个模板的结构校验：name 非空字符串 + comps 里每款四个字段都是字符串；不合格返回 null */
function parseTemplate(raw: unknown): BenchTemplate | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  if (!isText(t.name) || !t.name.trim() || !Array.isArray(t.comps)) return null;
  const comps: BenchTemplate['comps'] = [];
  for (const c of t.comps as unknown[]) {
    if (!c || typeof c !== 'object') return null;
    const o = c as Record<string, unknown>;
    const { brand, model, cat1, cat2 } = o;
    if (!isText(brand) || !isText(model) || !isText(cat1) || !isText(cat2)) return null;
    comps.push({ brand, model, cat1, cat2 });
  }
  return { name: t.name, comps };
}

/** 读全部模板（2026-12-04 审计 C-45）：逐个做结构校验——此前只判 typeof raw === 'object'，
 *  旧结构 / 损坏数据会在渲染 t.comps.length 时抛错。坏的那一条跳过，不连累同范围的其它模板。 */
export function readBenchTemplates(): Record<string, BenchTemplate[]> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(BENCH_TPL_KEY) ?? '{}') as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, BenchTemplate[]> = {};
    for (const [scope, list] of Object.entries(raw as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const ok = list.map(parseTemplate).filter((t): t is BenchTemplate => t != null);
      if (ok.length) out[scope] = ok;
    }
    return out;
  } catch {
    return {};
  }
}

/** 写全部模板；返回是否真的写进去了（隐私模式 / 配额满时 localStorage 会抛错） */
export function writeBenchTemplates(all: Record<string, BenchTemplate[]>): boolean {
  try {
    window.localStorage.setItem(BENCH_TPL_KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

// ---------------- 多国统一：纯函数与冲突检测 ----------------

export type BenchScopeMode = 'single' | 'multi';

export interface CellConflictInfo {
  distinctCount: number;
  breakdown: string;
  byCountry: { cc: string; comps: BenchComp[] }[];
}

/** 数值集合的中位数（空集返回 null） */
export function medianOf(nums: readonly number[]): number | null {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function formatCompListLabel(comps: readonly BenchComp[], idx: ReturnType<typeof productIndexes>): string {
  if (!comps.length) return '未配';
  return comps
    .map((c) => {
      const disp = compDisplayOf(c, idx);
      const cfg = configTextOf(c.romram);
      return cfg ? `${disp} ${cfg}` : disp;
    })
    .join(' / ');
}

/** 检测某主品 × 某竞品品牌在有价覆盖国之间是否存在对标差异（或部分有配、部分未配） */
export function detectCrossCountryConflict(
  coveredCountries: readonly string[],
  brand: string,
  countryBaseComps: ReadonlyMap<string, readonly BenchComp[]>,
  idx: ReturnType<typeof productIndexes>,
): { conflict: CellConflictInfo | null; agreedComps: BenchComp[] } {
  if (!coveredCountries.length) return { conflict: null, agreedComps: [] };
  const groups = new Map<string, { countries: string[]; comps: BenchComp[] }>();
  const byCountry: { cc: string; comps: BenchComp[] }[] = [];
  for (const c of coveredCountries) {
    const comps = (countryBaseComps.get(c) ?? []).filter((x) => x.brand === brand);
    byCountry.push({ cc: c, comps });
    const sig = comps.map(compKeyOf).join('\u001e');
    const g = groups.get(sig);
    if (g) g.countries.push(c);
    else groups.set(sig, { countries: [c], comps });
  }
  if (groups.size <= 1) {
    const only = [...groups.values()][0];
    return { conflict: null, agreedComps: only ? only.comps : [] };
  }
  const breakdown = [...groups.values()]
    .map((g) => `${g.countries.map(countryNameOf).join('、')}: ${formatCompListLabel(g.comps, idx)}`)
    .join(' · ');
  return {
    conflict: {
      distinctCount: groups.size,
      breakdown,
      byCountry,
    },
    agreedComps: [],
  };
}

// ---------------- 产业与内部类型 ----------------

interface MainUnit {
  unitKey: string;
  modelId: string;
  brand: string;
  series: string;
  model: string;
  display: string;
  config: string;
  sel: ProductSelection;
  usd: number | null;
  tier: string | null;
  group: { cat1: string; cat2: string };
  baseComps: BenchComp[];
  /** 多国模式：在所选国家中有价覆盖的国家（覆盖 X/Y 国） */
  coveredCountries: string[];
  /** 多国模式：按竞品品牌索引的跨国冲突 */
  conflictsByBrand: Map<string, CellConflictInfo>;
  /** 多国模式：各国原有对标（仅修改部分品牌时保留未修改品牌的分国配置） */
  countryBaseComps: Map<string, BenchComp[]>;
}

interface MultiCompAgg {
  comp: BenchComp;
  sel: ProductSelection;
  display: string;
  config: string;
  tier: string | null;
  coveredCountries: string[];
}

interface DraftState {
  edits: Map<string, BenchComp[]>;
  brands: Map<string, ReadonlySet<string>>;
}

const EMPTY_DRAFT: DraftState = { edits: new Map(), brands: new Map() };

const sameCompList = (a: readonly BenchComp[], b: readonly BenchComp[]): boolean =>
  a.length === b.length && a.every((c, i) => compKeyOf(c) === compKeyOf(b[i]));

type PairStatus = 'all' | 'empty' | 'paired';

/** 初始范围：优先继承传入范围（仅当该国有自有产品），否则第一个启用国家 + 该国有我司产品的第一档产业 */
function initialScope(preferredCc?: string, preferredIndustry?: Industry): { cc: string; industry: Industry } {
  const enabled = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort);
  const hasOwn = (code: string): boolean => dimProduct.some((p) => p.is_own && p.countries.includes(code));
  const cc =
    preferredCc && enabled.some((r) => r.country_code === preferredCc) && hasOwn(preferredCc)
      ? preferredCc
      : enabled[0]?.country_code ?? '';
  const supported = ADMIN_INDUSTRY_ENTRIES.filter(([code]) =>
    dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(cc)),
  ).map(([code]) => code);
  const industry =
    preferredIndustry && supported.includes(preferredIndustry)
      ? preferredIndustry
      : supported[0] ?? DEFAULT_ADMIN_INDUSTRY_CODE;
  return { cc, industry };
}

/** 价差文案与语义色（对标矩阵：对手更贵用粗体墨黑，绝不用链接蓝以免误作超链接；对手更便宜/自有更贵用红） */
function formatDelta(compUsd: number | null, mainUsd: number | null): { text: string; fg: string; bold?: boolean } | null {
  if (compUsd == null || mainUsd == null) return null;
  const diff = Math.round(compUsd - mainUsd);
  if (diff === 0) return { text: '持平', fg: color.mute };
  if (diff > 0) return { text: `+$${diff.toLocaleString('en-US')}`, fg: color.ink, bold: true };
  return { text: `-$${Math.abs(diff).toLocaleString('en-US')}`, fg: color.error, bold: true };
}

export default function BenchmarkPage({
  canEdit,
  scopeCountry,
  scopeIndustry,
  onScopeChange,
}: {
  canEdit: boolean;
  scopeCountry?: string;
  scopeIndustry?: Industry;
  onScopeChange?: (patch: Partial<{ countryCode: string; industry: Industry }>) => void;
}) {
  const { message, modal } = App.useApp();
  const init = useMemo(() => initialScope(scopeCountry, scopeIndustry), [scopeCountry, scopeIndustry]);
  const [scopeMode, setScopeMode] = useState<BenchScopeMode>('single');
  const [cc, setCc] = useState<string>(init.cc);
  const [selectedCountries, setSelectedCountries] = useState<string[]>([]);
  const [industry, setIndustry] = useState<Industry>(init.industry);
  const [seriesFilter, setSeriesFilter] = useState<string>('');
  const [pairFilter, setPairFilter] = useState<PairStatus>('all');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [baseRows, setBaseRows] = useState<TableRow[]>([]);
  const [draftState, setDraftState] = useState<DraftState>(EMPTY_DRAFT);
  const edits = draftState.edits;
  const editedBrands = draftState.brands;
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);

  // 右侧选规格抽屉状态：(主品 unitKey × 竞品品牌)
  const [drawerCell, setDrawerCell] = useState<{ unitKey: string; brand: string } | null>(null);
  const [drawerSearch, setDrawerSearch] = useState('');
  const [drawerSameTier, setDrawerSameTier] = useState(false);

  // 存为模板弹窗
  const [tplTargetKey, setTplTargetKey] = useState<string | null>(null);
  const [tplName, setTplName] = useState('');
  const [tplEpoch, setTplEpoch] = useState(0);

  const draftRef = useRef(draftState);
  draftRef.current = draftState;

  useEffect(() => {
    if (editsRef.current.size > 0 || scopeMode !== 'single') return;
    const targetCc =
      scopeCountry && dimRegion.some((r) => r.enabled && r.country_code === scopeCountry) && dimProduct.some((p) => p.is_own && p.countries.includes(scopeCountry))
        ? scopeCountry
        : cc;
    const supported = ADMIN_INDUSTRY_ENTRIES.filter(([code]) => dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(targetCc))).map(([code]) => code);
    if (supported.length === 0) return;
    const targetInd = scopeIndustry && supported.includes(scopeIndustry) ? scopeIndustry : supported[0];
    if (targetCc !== cc) setCc(targetCc);
    if (targetInd !== industry) setIndustry(targetInd);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeCountry, scopeIndustry, scopeMode]);
  const editsRef = useRef(edits);
  editsRef.current = edits;

  const configVersion = useConfigVersion();
  const enabledCountryOptions = useMemo(() => countryOptions(), [configVersion]);
  const countryPath = useMemo(() => {
    const r = dimRegionOf(cc);
    return r ? [r.region_code, r.country_code] : undefined;
  }, [cc, configVersion]);
  const ob = ownBrand();
  const idx = useMemo(() => productIndexes(), [configVersion]);

  const reqIdRef = useRef(0);
  const conflictStaleRef = useRef(false);

  /** silent = 保存后原位重读（不出「正在读取」——那会让整个矩阵重挂、滚动位置回到顶部，审计 C-45） */
  const load = useCallback(async (silent = false): Promise<void> => {
    const seq = ++reqIdRef.current;
    if (!silent) setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('对标表');
      if (seq !== reqIdRef.current) return;
      conflictStaleRef.current = false;
      setBaseRows(r.rows);
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setLoadError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onTablesMutated = (): void => {
      if (editsRef.current.size === 0) {
        void load(true);
      }
    };
    window.addEventListener('lpl:admin-tables-mutated', onTablesMutated);
    return () => window.removeEventListener('lpl:admin-tables-mutated', onTablesMutated);
  }, [load]);

  useEffect(() => {
    const unregisterLeave = registerLeaveGuard(
      () => editsRef.current.size === 0 || window.confirm(`有 ${editsRef.current.size} 个主品规格的竞品配置未保存，离开后将丢失。确定离开？`),
    );
    const unregisterDirty = registerReloadDirtyCheck(() => editsRef.current.size > 0);
    const onUnload = (e: BeforeUnloadEvent): void => {
      if (editsRef.current.size > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      unregisterLeave();
      unregisterDirty();
      window.removeEventListener('beforeunload', onUnload);
      if (editsRef.current.size > 0) {
        emitAdminBadges({ refresh: true });
      }
    };
  }, []);

  const scopeCountries = useMemo(
    () => (scopeMode === 'multi' ? selectedCountries : cc ? [cc] : []),
    [scopeMode, selectedCountries, cc],
  );
  const byGroupByCountry = useMemo(() => {
    const map = new Map<string, ReadonlyMap<string, GroupPriceEntry>>();
    for (const c of scopeCountries) {
      map.set(c, currentPricesByGroup(industry, c));
    }
    return map;
  }, [scopeCountries, industry, configVersion]);
  const byGroup = useMemo(() => byGroupByCountry.get(cc) ?? new Map<string, GroupPriceEntry>(), [byGroupByCountry, cc]);

  const clearWorkingState = (): void => {
    setDraftState(EMPTY_DRAFT);
    setChecked(new Set());
    setSeriesFilter('');
    setDrawerCell(null);
    setSaveError(null);
    setStaleRejected([]);
  };

  const switchScope = (nextCc: string, nextIndustry: Industry): void => {
    if (scopeMode === 'multi') {
      const supported = ADMIN_INDUSTRY_ENTRIES.filter(([code]) =>
        selectedCountries.length === 0 || dimProduct.some((p) => p.is_own && p.industry === code && selectedCountries.some((c) => p.countries.includes(c))),
      ).map(([code]) => code);
      const ind = supported.includes(nextIndustry) ? nextIndustry : supported[0];
      if (ind == null) {
        message.warning('所选国家没有自有产品价格数据，未切换');
        return;
      }
      if (editsRef.current.size > 0 && !window.confirm(`有 ${editsRef.current.size} 个主品规格的竞品配置未保存，切换产业将丢弃。确定切换？`)) return;
      if (ind !== industry) setIndustry(ind);
      onScopeChange?.({ industry: ind });
      clearWorkingState();
      return;
    }
    const supported = ADMIN_INDUSTRY_ENTRIES.filter(([code]) => dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(nextCc))).map(([code]) => code);
    const ind = supported.includes(nextIndustry) ? nextIndustry : supported[0];
    // 目标国家没有任何自有产品时不切换——此前静默返回，国家选择框弹回原值、没有任何说明（审计 C-45）
    if (ind == null) {
      message.warning(`该国没有自有产品价格数据，未切换`);
      return;
    }
    if (editsRef.current.size > 0 && !window.confirm(`有 ${editsRef.current.size} 个主品规格的竞品配置未保存，切换国家 / 产业将丢弃。确定切换？`)) return;
    if (nextCc !== cc) setCc(nextCc);
    if (ind !== industry) setIndustry(ind);
    onScopeChange?.({ countryCode: nextCc, industry: ind });
    clearWorkingState();
  };

  const switchScopeMode = (nextMode: BenchScopeMode): void => {
    if (nextMode === scopeMode) return;
    if (editsRef.current.size > 0 && !window.confirm(`有 ${editsRef.current.size} 个主品规格的竞品配置未保存，切换模式将丢弃。确定切换？`)) return;
    if (nextMode === 'multi') {
      const allCodes = enabledCountryOptions.map((o) => o.value);
      setSelectedCountries(allCodes);
      const supported = ADMIN_INDUSTRY_ENTRIES.filter(([code]) =>
        dimProduct.some((p) => p.is_own && p.industry === code && allCodes.some((c) => p.countries.includes(c))),
      ).map(([code]) => code);
      if (supported.length > 0 && !supported.includes(industry)) setIndustry(supported[0]);
    } else {
      const supported = ADMIN_INDUSTRY_ENTRIES.filter(([code]) => dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(cc))).map(([code]) => code);
      if (supported.length > 0 && !supported.includes(industry)) setIndustry(supported[0]);
    }
    setScopeMode(nextMode);
    clearWorkingState();
  };

  const updateSelectedCountries = (nextCodes: string[]): void => {
    if (editsRef.current.size > 0 && !window.confirm(`有 ${editsRef.current.size} 个主品规格的竞品配置未保存，变更国家范围将丢弃。确定变更？`)) return;
    if (nextCodes.length > 0) {
      const supported = ADMIN_INDUSTRY_ENTRIES.filter(([code]) =>
        dimProduct.some((p) => p.is_own && p.industry === code && nextCodes.some((c) => p.countries.includes(c))),
      ).map(([code]) => code);
      if (supported.length > 0 && !supported.includes(industry)) setIndustry(supported[0]);
    }
    setSelectedCountries(nextCodes);
    clearWorkingState();
  };

  const industryLabel = useMemo(
    () => ADMIN_INDUSTRY_ENTRIES.find(([code]) => code === industry)?.[1] ?? industry,
    [industry],
  );

  const preLaunchEntries = useMemo(
    () =>
      extractZeroPriceTreeEntries({
        products: dimProduct,
        facts: factPriceWeekly,
        treeRows: getCachedAdminTreeRows(),
        industry: industryLabel,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [industryLabel, configVersion],
  );

  /** 多国模式聚合索引：我司覆盖/中位价 + 竞品跨国候选与中位价 */
  const multiData = useMemo(() => {
    if (scopeMode !== 'multi') return null;
    const ownAcc = new Map<
      string,
      {
        firstSel: ProductSelection;
        series: string;
        model: string;
        display: string;
        config: string;
        cat1: string;
        cat2: string;
        coveredCountries: string[];
        prices: number[];
      }
    >();
    const compAcc = new Map<
      string,
      {
        brand: string;
        model: string;
        cat1: string;
        cat2: string;
        romram: string;
        sel: ProductSelection;
        display: string;
        config: string;
        coveredCountries: string[];
        prices: number[];
      }
    >();

    for (const c of selectedCountries) {
      const cMap = byGroupByCountry.get(c);
      if (!cMap) continue;
      for (const entry of cMap.values()) {
        const brand = brandOfModel(entry.sel.modelId);
        const p = idx.byRomram.get(`${entry.sel.modelId}|${norm(entry.sel.romram)}`);
        if (brand === ob) {
          const uk = selKey(entry.sel);
          let cur = ownAcc.get(uk);
          if (!cur) {
            cur = {
              firstSel: { ...entry.sel, skuIds: [...entry.sel.skuIds] },
              series: p?.series ?? '',
              model: p?.model_name ?? modelNameOf(entry.sel.modelId),
              display: p ? productDisplayName(p) : modelNameOf(entry.sel.modelId),
              config: configTextOf(entry.sel.romram),
              cat1: (p?.cat1 ?? '').trim(),
              cat2: (p?.cat2 ?? '').trim(),
              coveredCountries: [],
              prices: [],
            };
            ownAcc.set(uk, cur);
          }
          if (entry.price.usd != null) {
            cur.coveredCountries.push(c);
            cur.prices.push(entry.price.usd);
          }
        } else if (brand) {
          const comp = selToComp(entry.sel, idx, cMap);
          const ck = compKeyOf(comp);
          let cur = compAcc.get(ck);
          if (!cur) {
            cur = {
              brand: comp.brand,
              model: comp.model,
              cat1: comp.cat1,
              cat2: comp.cat2,
              romram: comp.romram,
              sel: { ...entry.sel, skuIds: [...entry.sel.skuIds] },
              display: compDisplayOf(comp, idx),
              config: configTextOf(entry.sel.romram),
              coveredCountries: [],
              prices: [],
            };
            compAcc.set(ck, cur);
          }
          if (entry.price.usd != null) {
            cur.coveredCountries.push(c);
            cur.prices.push(entry.price.usd);
          }
        }
      }
    }

    const compByKey = new Map<string, MultiCompAgg>();
    const syntheticByGroup = new Map<string, GroupPriceEntry>();
    for (const [uk, o] of ownAcc) {
      const med = medianOf(o.prices);
      syntheticByGroup.set(uk, {
        tier: priceBandOf(industry, med),
        price: { usd: med, local: null, period: null, points: o.prices.length, dropped: [] },
        sel: o.firstSel,
      });
    }
    for (const [ck, c] of compAcc) {
      const med = medianOf(c.prices);
      const tier = priceBandOf(industry, med);
      compByKey.set(ck, {
        comp: {
          brand: c.brand,
          model: c.model,
          cat1: c.cat1,
          cat2: c.cat2,
          romram: c.romram,
          usd: med,
        },
        sel: c.sel,
        display: c.display,
        config: c.config,
        tier,
        coveredCountries: c.coveredCountries,
      });
      syntheticByGroup.set(groupKeyOf(c.sel.modelId, c.sel.romram), {
        tier,
        price: { usd: med, local: null, period: null, points: c.prices.length, dropped: [] },
        sel: c.sel,
      });
    }
    return { ownAcc, compByKey, syntheticByGroup };
  }, [scopeMode, selectedCountries, byGroupByCountry, idx, ob, industry]);

  /** 我司主品列表（按系列分组，同型号各规格相邻排） */
  const unitsBySeries = useMemo(() => {
    const seriesMap = new Map<string, MainUnit[]>();
    const modelMaxUsd = new Map<string, number>();

    if (scopeMode === 'multi' && multiData) {
      const globalOrder = brandOrderFor('', industry);
      for (const [unitKey, o] of multiData.ownAcc) {
        const medUsd = medianOf(o.prices);
        const tier = priceBandOf(industry, medUsd);
        const countryBaseComps = new Map<string, BenchComp[]>();
        const mappedBrands = new Set<string>();
        for (const c of o.coveredCountries) {
          const rows = mainRowsOf(baseRows, c, ob, o.model, o.cat1, o.cat2).sort((a, b) => (Number(a['对标次序']) || 0) - (Number(b['对标次序']) || 0));
          const comps = rows.map((r) => compOfRow(r, idx, byGroupByCountry.get(c)));
          countryBaseComps.set(c, comps);
          for (const comp of comps) {
            if (comp.brand && comp.brand !== ob) mappedBrands.add(comp.brand);
          }
        }
        const conflictsByBrand = new Map<string, CellConflictInfo>();
        const baseComps: BenchComp[] = [];
        const sortedMappedBrands = sortBrandsByOrder([...mappedBrands], (b) => b, globalOrder);
        for (const brand of sortedMappedBrands) {
          const { conflict, agreedComps } = detectCrossCountryConflict(o.coveredCountries, brand, countryBaseComps, idx);
          if (conflict) {
            conflictsByBrand.set(brand, conflict);
          } else {
            for (const ac of agreedComps) {
              const agg = multiData.compByKey.get(compKeyOf(ac));
              baseComps.push(agg ? { ...agg.comp } : ac);
            }
          }
        }
        const unit: MainUnit = {
          unitKey,
          modelId: o.firstSel.modelId,
          brand: ob,
          series: o.series,
          model: o.model,
          display: o.display,
          config: o.config,
          sel: o.firstSel,
          usd: medUsd,
          tier,
          group: { cat1: o.cat1, cat2: o.cat2 },
          baseComps,
          coveredCountries: o.coveredCountries,
          conflictsByBrand,
          countryBaseComps,
        };
        if (medUsd != null) modelMaxUsd.set(unit.modelId, Math.max(modelMaxUsd.get(unit.modelId) ?? -1, medUsd));
        const arr = seriesMap.get(o.series);
        if (arr) arr.push(unit);
        else seriesMap.set(o.series, [unit]);
      }
    } else {
      for (const entry of byGroup.values()) {
        const brand = brandOfModel(entry.sel.modelId);
        if (brand !== ob) continue;
        const modelId = entry.sel.modelId;
        const p = idx.byRomram.get(`${modelId}|${norm(entry.sel.romram)}`);
        const series = p?.series ?? '';
        const model = p?.model_name ?? modelNameOf(modelId);
        const display = p ? productDisplayName(p) : modelNameOf(modelId);
        const cat1 = (p?.cat1 ?? '').trim();
        const cat2 = (p?.cat2 ?? '').trim();
        const unitKey = selKey(entry.sel);
        const rows = mainRowsOf(baseRows, cc, ob, model, cat1, cat2).sort((a, b) => (Number(a['对标次序']) || 0) - (Number(b['对标次序']) || 0));
        const baseComps = rows.map((r) => compOfRow(r, idx, byGroup));
        const unit: MainUnit = {
          unitKey,
          modelId,
          brand: ob,
          series,
          model,
          display,
          config: configTextOf(entry.sel.romram),
          sel: { ...entry.sel, skuIds: [...entry.sel.skuIds] },
          usd: entry.price.usd,
          tier: entry.tier ?? null,
          group: { cat1, cat2 },
          baseComps,
          coveredCountries: entry.price.usd != null ? [cc] : [],
          conflictsByBrand: new Map(),
          countryBaseComps: new Map(cc ? [[cc, baseComps]] : []),
        };
        if (entry.price.usd != null) modelMaxUsd.set(modelId, Math.max(modelMaxUsd.get(modelId) ?? -1, entry.price.usd));
        const arr = seriesMap.get(series);
        if (arr) arr.push(unit);
        else seriesMap.set(series, [unit]);
      }

      // 并入产品树中 0 价格待上市的我司主品规格，允许上市前先行配置对标
      const existingOwnSpecs = new Set(
        [...seriesMap.values()].flatMap((arr) =>
          arr.map((u) => `${u.model}\u001f${u.group.cat1}\u001f${u.group.cat2}`),
        ),
      );
      for (const z of preLaunchEntries) {
        if (z.brand !== ob) continue;
        const specSig = `${z.model}\u001f${z.cfg1}\u001f${z.cfg2}`;
        if (existingOwnSpecs.has(specSig)) continue;
        existingOwnSpecs.add(specSig);
        const p = idx.byAttr.get(`${z.brand}|${z.model}|${z.cfg1}|${z.cfg2}`);
        const modelId = p?.model_id ?? `${z.brand}:${z.model}`;
        const romram = p?.romram ?? z.config;
        const sel: ProductSelection = { modelId, romram, skuIds: p ? [p.sku_id] : [`pre:${modelId}:${romram}`] };
        const unitKey = selKey(sel);
        const rows = mainRowsOf(baseRows, cc, ob, z.model, z.cfg1, z.cfg2).sort(
          (a, b) => (Number(a['对标次序']) || 0) - (Number(b['对标次序']) || 0),
        );
        const baseComps = rows.map((r) => compOfRow(r, idx, byGroup));
        const unit: MainUnit = {
          unitKey,
          modelId,
          brand: ob,
          series: z.series,
          model: z.model,
          display: z.marketingName || z.model,
          config: configTextOf(romram),
          sel,
          usd: null,
          tier: null,
          group: { cat1: z.cfg1, cat2: z.cfg2 },
          baseComps,
          coveredCountries: [],
          conflictsByBrand: new Map(),
          countryBaseComps: new Map(cc ? [[cc, baseComps]] : []),
        };
        const arr = seriesMap.get(z.series);
        if (arr) arr.push(unit);
        else seriesMap.set(z.series, [unit]);
      }
    }

    for (const arr of seriesMap.values()) {
      arr.sort((a, b) => {
        const ma = modelMaxUsd.get(a.modelId) ?? -1;
        const mb = modelMaxUsd.get(b.modelId) ?? -1;
        if (mb !== ma) return mb - ma;
        const mc = a.model.localeCompare(b.model, 'en', { numeric: true });
        if (mc !== 0) return mc;
        return compareRomram(a.sel.romram, b.sel.romram);
      });
    }
    const seriesKeys = [...seriesMap.keys()].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    return { seriesKeys, seriesMap };
  }, [scopeMode, multiData, byGroup, byGroupByCountry, baseRows, cc, industry, ob, idx, preLaunchEntries]);

  const allUnits = useMemo(() => unitsBySeries.seriesKeys.flatMap((s) => unitsBySeries.seriesMap.get(s) ?? []), [unitsBySeries]);
  const unitMap = useMemo(() => new Map(allUnits.map((u) => [u.unitKey, u])), [allUnits]);

  const compsOf = useCallback((u: MainUnit): BenchComp[] => edits.get(u.unitKey) ?? u.baseComps, [edits]);

  /** 单元格当前生效状态（单国：直接读取；多国：优先读用户覆盖，否则读跨国冲突或一致结果） */
  const effectiveBrandState = useCallback(
    (u: MainUnit, brand: string): { comps: BenchComp[]; conflict: CellConflictInfo | null; overridden: boolean } => {
      if (scopeMode === 'single') {
        return {
          comps: (edits.get(u.unitKey) ?? u.baseComps).filter((c) => c.brand === brand),
          conflict: null,
          overridden: false,
        };
      }
      const overridden = editedBrands.get(u.unitKey)?.has(brand) ?? false;
      const conflict = overridden ? null : (u.conflictsByBrand.get(brand) ?? null);
      const comps = conflict ? [] : (edits.get(u.unitKey) ?? u.baseComps).filter((c) => c.brand === brand);
      return { comps, conflict, overridden };
    },
    [scopeMode, edits, editedBrands],
  );

  const hasAnyMapping = useCallback(
    (u: MainUnit): boolean => {
      const comps = edits.get(u.unitKey) ?? u.baseComps;
      if (comps.length > 0) return true;
      if (scopeMode !== 'multi') return false;
      const overridden = editedBrands.get(u.unitKey);
      for (const brand of u.conflictsByBrand.keys()) {
        if (!overridden?.has(brand)) return true;
      }
      return false;
    },
    [edits, editedBrands, scopeMode],
  );

  /** 纯竞品品牌列：严格排除我司品牌 ob，按后台 brandOrderFor(cc / '' , industry) 排序 */
  const compBrands = useMemo(() => {
    const set = new Set<string>();
    if (scopeMode === 'multi' && multiData) {
      for (const agg of multiData.compByKey.values()) {
        if (agg.comp.brand && agg.comp.brand !== ob) set.add(agg.comp.brand);
      }
      for (const u of allUnits) {
        for (const c of compsOf(u)) {
          if (c.brand && c.brand !== ob) set.add(c.brand);
        }
        for (const b of u.conflictsByBrand.keys()) {
          if (b && b !== ob) set.add(b);
        }
      }
      return sortBrandsByOrder([...set], (b) => b, brandOrderFor('', industry));
    }
    for (const entry of byGroup.values()) {
      const b = brandOfModel(entry.sel.modelId);
      if (b && b !== ob) set.add(b);
    }
    for (const u of allUnits) {
      for (const c of compsOf(u)) {
        if (c.brand && c.brand !== ob) set.add(c.brand);
      }
    }
    for (const z of preLaunchEntries) {
      if (z.brand && z.brand !== ob) set.add(z.brand);
    }
    return sortBrandsByOrder([...set], (b) => b, brandOrderFor(cc, industry));
  }, [scopeMode, multiData, byGroup, ob, allUnits, compsOf, cc, industry, preLaunchEntries]);

  /** 筛选后的系列与主品行 */
  const visibleGroups = useMemo(() => {
    const k = query.trim() ? nk(query) : '';
    return unitsBySeries.seriesKeys
      .filter((s) => !seriesFilter || s === seriesFilter)
      .map((series) => {
        const units = (unitsBySeries.seriesMap.get(series) ?? []).filter((u) => {
          const paired = hasAnyMapping(u);
          if (pairFilter === 'empty' && paired) return false;
          if (pairFilter === 'paired' && !paired) return false;
          if (!k) return true;
          return nk(u.model).includes(k) || nk(u.display).includes(k);
        });
        return { series, units };
      })
      .filter((g) => g.units.length > 0);
  }, [unitsBySeries, seriesFilter, pairFilter, query, hasAnyMapping]);

  const visibleUnits = useMemo(() => visibleGroups.flatMap((g) => g.units), [visibleGroups]);

  // 切换系列 / 配对状态 / 搜索后自动剔除已不可见的勾选行，防止批量动作静默覆盖隐藏行
  useEffect(() => {
    if (loading) return;
    const visibleKeys = new Set(visibleUnits.map((u) => u.unitKey));
    setChecked((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const k of prev) {
        if (visibleKeys.has(k)) next.add(k);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [visibleUnits, loading]);

  const scopeUnits = useMemo(
    () => (seriesFilter ? unitsBySeries.seriesMap.get(seriesFilter) ?? [] : allUnits),
    [seriesFilter, unitsBySeries, allUnits],
  );
  const unpairedCount = useMemo(() => scopeUnits.filter((u) => !hasAnyMapping(u)).length, [scopeUnits, hasAnyMapping]);
  const pairedCount = scopeUnits.length - unpairedCount;

  // 实时回传侧栏「竞品对标」未配数徽章
  useEffect(() => {
    if (loading || loadError) return;
    const totalUnpaired = allUnits.filter((u) => !hasAnyMapping(u)).length;
    emitAdminBadges({ benchUnpaired: totalUnpaired });
  }, [loading, loadError, allUnits, hasAnyMapping]);

  // ---- 草稿写回（严格 1 品牌 1 型号 1 规格；多国模式按 (unitKey, brand) 记覆盖） ----
  const applyUnitDraft = useCallback(
    (prev: DraftState, u: MainUnit, rawComps: BenchComp[], touchedBrands: readonly string[]): DraftState => {
      const seen = new Set<string>();
      const clean = rawComps.filter((c) => {
        if (c.brand === ob) return false;
        const k = compKeyOf(c);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      const nextEdits = new Map(prev.edits);
      const nextBrands = new Map(prev.brands);
      if (scopeMode === 'multi') {
        const brandSet = new Set(prev.brands.get(u.unitKey) ?? []);
        for (const b of touchedBrands) {
          brandSet.add(b);
          if (!u.conflictsByBrand.has(b)) {
            const curB = clean.filter((c) => c.brand === b);
            const baseB = u.baseComps.filter((c) => c.brand === b);
            if (sameCompList(curB, baseB)) brandSet.delete(b);
          }
        }
        if (brandSet.size === 0) {
          nextEdits.delete(u.unitKey);
          nextBrands.delete(u.unitKey);
        } else {
          nextEdits.set(u.unitKey, clean);
          nextBrands.set(u.unitKey, brandSet);
        }
      } else {
        const sameAsBase = clean.length === u.baseComps.length && clean.every((c, i) => compKeyOf(c) === compKeyOf(u.baseComps[i]));
        if (sameAsBase) nextEdits.delete(u.unitKey);
        else nextEdits.set(u.unitKey, clean);
      }
      return { edits: nextEdits, brands: nextBrands };
    },
    [ob, scopeMode],
  );

  const toggleCompForUnit = useCallback(
    (unitKey: string, comp: BenchComp): void => {
      const u = unitMap.get(unitKey);
      if (!u) return;
      setDraftState((prev) => {
        const cur = prev.edits.get(unitKey) ?? u.baseComps;
        const inConflict = scopeMode === 'multi' && u.conflictsByBrand.has(comp.brand) && !prev.brands.get(unitKey)?.has(comp.brand);
        const k = compKeyOf(comp);
        const exists = !inConflict && cur.some((c) => compKeyOf(c) === k);
        let next: BenchComp[];
        if (exists) {
          // 再次点击已选规格：移除并清空该品牌对标
          next = cur.filter((c) => compKeyOf(c) !== k);
        } else {
          // 严格 1 品牌 1 款：替换该品牌下原有任一规格（并收口历史多配）
          const firstIdx = cur.findIndex((c) => c.brand === comp.brand);
          const withoutBrand = cur.filter((c) => c.brand !== comp.brand);
          const insertAt = firstIdx >= 0 ? firstIdx : withoutBrand.length;
          next = [...withoutBrand.slice(0, insertAt), comp, ...withoutBrand.slice(insertAt)];
        }
        return applyUnitDraft(prev, u, next, [comp.brand]);
      });
    },
    [unitMap, scopeMode, applyUnitDraft],
  );

  const removeCompFromUnit = (unitKey: string, comp: BenchComp): void => {
    const u = unitMap.get(unitKey);
    if (!u) return;
    setDraftState((prev) => {
      const cur = prev.edits.get(unitKey) ?? u.baseComps;
      const k = compKeyOf(comp);
      const next = cur.filter((c) => compKeyOf(c) !== k);
      return applyUnitDraft(prev, u, next, [comp.brand]);
    });
  };

  // ---- 批量操作（勾选优先，未勾选 = 当前筛选可见行） ----
  const batchTargets = useMemo(() => {
    if (checked.size > 0) return [...checked].map((k) => unitMap.get(k)).filter((u): u is MainUnit => u != null);
    return visibleUnits;
  }, [checked, unitMap, visibleUnits]);

  const fillBlankCellsByPrice = (): void => {
    if (!batchTargets.length) return;
    // 先在 updater 外面把结果算好，再一次性写入（2026-12-04 审计 C-45）：此前计数在 setEdits 的
    // updater 里累加——updater 必须是纯函数，开发模式（StrictMode 双调用）下提示数字翻倍。
    let nextDraft = { edits: new Map(draftRef.current.edits), brands: new Map(draftRef.current.brands) };
    let filledCells = 0;
    let touchedRows = 0;

    if (scopeMode === 'multi' && multiData) {
      const candsByBrand = new Map<string, MultiCompAgg[]>();
      for (const agg of multiData.compByKey.values()) {
        if (agg.comp.brand === ob || agg.comp.usd == null) continue;
        const arr = candsByBrand.get(agg.comp.brand) ?? [];
        arr.push(agg);
        candsByBrand.set(agg.comp.brand, arr);
      }
      for (const u of batchTargets) {
        if (u.usd == null || u.usd <= 0) continue;
        const cur = nextDraft.edits.get(u.unitKey) ?? u.baseComps;
        const coveredBrands = new Set<string>();
        for (const b of compBrands) {
          const overridden = nextDraft.brands.get(u.unitKey)?.has(b) ?? false;
          const hasConflict = !overridden && u.conflictsByBrand.has(b);
          if (hasConflict || cur.some((c) => c.brand === b)) coveredBrands.add(b);
        }
        const additions: BenchComp[] = [];
        for (const [brand, list] of candsByBrand) {
          if (coveredBrands.has(brand)) continue;
          let best: { agg: MultiCompAgg; gap: number } | null = null;
          for (const agg of list) {
            const usd = agg.comp.usd!;
            const deltaPct = Math.abs(usd - u.usd) / u.usd;
            if (deltaPct > 0.15 + 1e-9) continue;
            const gap = Math.abs(usd - u.usd);
            if (
              !best ||
              gap < best.gap - 1e-9 ||
              (Math.abs(gap - best.gap) <= 1e-9 && agg.coveredCountries.length > best.agg.coveredCountries.length) ||
              (Math.abs(gap - best.gap) <= 1e-9 &&
                agg.coveredCountries.length === best.agg.coveredCountries.length &&
                agg.display.localeCompare(best.agg.display, 'en', { numeric: true }) < 0)
            ) {
              best = { agg, gap };
            }
          }
          if (best) {
            coveredBrands.add(brand);
            additions.push({ ...best.agg.comp });
            filledCells += 1;
          }
        }
        if (additions.length) {
          touchedRows += 1;
          nextDraft = applyUnitDraft(nextDraft, u, [...cur, ...additions], additions.map((a) => a.brand));
        }
      }
    } else {
      for (const u of batchTargets) {
        const cur = nextDraft.edits.get(u.unitKey) ?? u.baseComps;
        const coveredBrands = new Set(cur.map((c) => c.brand));
        const matches = priceMatches(u.sel, 15, { industry, countryCode: cc, byGroup });
        const additions: BenchComp[] = [];
        for (const match of matches) {
          const c = selToComp(match.sel, idx, byGroup);
          if (c.brand === ob || coveredBrands.has(c.brand)) continue;
          coveredBrands.add(c.brand);
          additions.push(c);
          filledCells += 1;
        }
        if (additions.length) {
          touchedRows += 1;
          nextDraft = applyUnitDraft(nextDraft, u, [...cur, ...additions], additions.map((a) => a.brand));
        }
      }
    }
    setDraftState(nextDraft);
    if (filledCells > 0) {
      message.success(
        scopeMode === 'multi'
          ? `已按跨国中位近价（±15%）为 ${touchedRows} 个主品规格补齐 ${filledCells} 个空白品牌格`
          : `已按近价（±15%）为 ${touchedRows} 个主品规格补齐 ${filledCells} 个空白品牌格`,
      );
    } else {
      message.info('所选主品规格没有符合 ±15% 近价条件的空白品牌格');
    }
  };

  const applyTierMatches = (): void => {
    if (!batchTargets.length) return;
    // 无现价 / 无档位 / 同档无竞品的主品跳过，绝不清空其已有竞品配置（C-42）
    const activeByGroup = scopeMode === 'multi' && multiData ? multiData.syntheticByGroup : byGroup;
    const planned: { u: MainUnit; comps: BenchComp[]; hadExisting: boolean }[] = [];
    let skipped = 0;
    for (const u of batchTargets) {
      if (u.usd == null || u.tier == null) {
        skipped += 1;
        continue;
      }
      const comps = tierNearestMatches(u.sel, activeByGroup)
        .map((sel) => selToComp(sel, idx, activeByGroup))
        .filter((c) => c.brand !== ob);
      if (comps.length === 0) {
        skipped += 1;
        continue;
      }
      planned.push({ u, comps, hadExisting: hasAnyMapping(u) });
    }
    if (!planned.length) {
      message.info('所选主品规格暂无可按同档位近价自动匹配的竞品，已保持原配置');
      return;
    }
    const newCount = planned.filter((x) => !x.hadExisting).length;
    const overwriteCount = planned.filter((x) => x.hadExisting).length;
    const commitPlanned = (): void => {
      setDraftState((prev) => {
        let next = prev;
        for (const { u, comps } of planned) {
          const touched = [...new Set([...compBrands, ...u.baseComps.map((c) => c.brand), ...u.conflictsByBrand.keys(), ...comps.map((c) => c.brand)])];
          next = applyUnitDraft(next, u, comps, touched);
        }
        return next;
      });
      const parts: string[] = [];
      if (newCount > 0) parts.push(`新配 ${newCount} 个`);
      if (overwriteCount > 0) parts.push(`覆盖 ${overwriteCount} 个`);
      if (skipped > 0) parts.push(`跳过无可配 ${skipped} 个（保持原样）`);
      message.success(`已按同档位近价自动配竞品：${parts.join('，')}`);
    };
    if (overwriteCount > 0) {
      modal.confirm({
        title: '覆盖已有竞品配置？',
        content: `将覆盖 ${overwriteCount} 个已有配置的主品规格${newCount > 0 ? `，并新配 ${newCount} 个` : ''}${skipped > 0 ? `；另有 ${skipped} 个无现价/无同档竞品将保持原样` : ''}。`,
        okText: '确认覆盖',
        cancelText: '取消',
        onOk: commitPlanned,
      });
      return;
    }
    commitPlanned();
  };

  // ---- 模板 ----
  const tplScopeKey = useMemo(
    () => benchTplScopeKey(scopeMode === 'multi' ? '__MULTI__' : cc, industry),
    [scopeMode, cc, industry],
  );
  const templates = useMemo(() => {
    void tplEpoch;
    return readBenchTemplates()[tplScopeKey] ?? [];
  }, [tplScopeKey, tplEpoch]);

  const openSaveTemplate = (): void => {
    const sourceUnit = batchTargets.find((u) => compsOf(u).length > 0) ?? batchTargets[0];
    if (!sourceUnit) {
      message.warning('当前没有可存为模板的主品规格');
      return;
    }
    setTplTargetKey(sourceUnit.unitKey);
    setTplName(`模板 ${templates.length + 1}`);
  };

  /** 保存模板前给弹窗看的两句提示：同名会被覆盖 / 已满时最旧的会被挤出（此前都是静默发生，审计 C-45） */
  const tplSaveNote = (name: string): { overwrite: boolean; evicted: string | null } => {
    const rest = templates.filter((t) => t.name !== name);
    return { overwrite: templates.some((t) => t.name === name), evicted: rest.length >= BENCH_TPL_MAX ? (rest[rest.length - 1]?.name ?? null) : null };
  };

  const saveTemplate = (name: string): void => {
    const u = tplTargetKey ? unitMap.get(tplTargetKey) : null;
    if (!u) return;
    const comps = compsOf(u);
    const all = readBenchTemplates();
    const list = (all[tplScopeKey] ?? []).filter((t) => t.name !== name);
    all[tplScopeKey] = [{ name, comps: comps.map((c) => ({ brand: c.brand, model: c.model, cat1: c.cat1, cat2: c.cat2 })) }, ...list].slice(0, BENCH_TPL_MAX);
    // 没写进去（隐私模式 / 配额满）就不关弹窗、不报成功——此前写入失败被吞掉，界面仍提示「已存为模板」
    if (!writeBenchTemplates(all)) {
      message.error('模板没能写入本机浏览器存储（隐私模式或存储已满），未保存');
      return;
    }
    setTplTargetKey(null);
    setTplEpoch((n) => n + 1);
    message.success(`已存为模板「${name}」`);
  };

  const applyTemplate = (t: BenchTemplate): void => {
    if (!batchTargets.length) return;
    const activeByGroup = scopeMode === 'multi' && multiData ? multiData.syntheticByGroup : byGroup;
    const seenBrand = new Set<string>();
    const comps = t.comps
      .map((c) => compOfRow({ 竞品品牌: c.brand, 竞品型号: c.model, 竞品配置1: c.cat1, 竞品配置2: c.cat2 }, idx, activeByGroup))
      .filter((c) => {
        if (!c.brand || c.brand === ob || seenBrand.has(c.brand)) return false;
        seenBrand.add(c.brand);
        return true;
      });
    const commit = (): void => {
      setDraftState((prev) => {
        let next = prev;
        for (const u of batchTargets) {
          const touched = [...new Set([...compBrands, ...u.baseComps.map((c) => c.brand), ...u.conflictsByBrand.keys(), ...comps.map((c) => c.brand)])];
          next = applyUnitDraft(next, u, comps.map((c) => ({ ...c })), touched);
        }
        return next;
      });
      message.success(`已套用模板「${t.name}」到 ${batchTargets.length} 个主品规格`);
    };
    // 整行替换已有配置前先确认（与「按档位自动配」同一规则；此前直接覆盖，审计 C-45）
    const overwriteCount = batchTargets.filter((u) => hasAnyMapping(u)).length;
    if (overwriteCount > 0) {
      modal.confirm({
        title: '覆盖已有竞品配置？',
        content: `将把模板「${t.name}」套用到 ${batchTargets.length} 个主品规格，其中 ${overwriteCount} 个已有配置会被整行替换。`,
        okText: '确认套用',
        cancelText: '取消',
        onOk: commit,
      });
      return;
    }
    commit();
  };

  const templateMenuItems: MenuProps['items'] = [
    { key: '__save', icon: <SaveOutlined />, label: '将当前/所选首行存为模板', onClick: openSaveTemplate },
    ...(templates.length
      ? [
          { type: 'divider' as const },
          ...templates.map((t) => ({
            key: `tpl:${t.name}`,
            label: `套用「${t.name}」（${t.comps.length} 款）`,
            onClick: () => applyTemplate(t),
          })),
        ]
      : [{ key: '__empty', label: '暂无已存模板', disabled: true }]),
  ];

  // ---- 保存 ----
  const discard = (): void => {
    setDraftState(EMPTY_DRAFT);
    setSaveError(null);
    setStaleRejected([]);
    if (conflictStaleRef.current) {
      conflictStaleRef.current = false;
      void load(true);
    }
  };
  /** 保存被拒且原因是「竞品侧在主表没有价格行」的竞品：报错条上给一键移除重存 */
  const [staleRejected, setStaleRejected] = useState<{ unitKey: string; compKey: string }[]>([]);

  const executeWrite = async (
    savedSnapshot: Map<string, BenchComp[]>,
    upserts: TableRow[],
    deletes: string[],
    reason: string,
    savedUnitCount: number,
    writtenCountryCount?: number,
  ): Promise<void> => {
    setSaving(true);
    setSaveError(null);
    setStaleRejected([]);
    try {
      await writeRows('对标表', upserts, deletes, reason);
      const refreshed = await refreshPack();
      const scopeText = writtenCountryCount != null ? `（同步 ${formatInt(writtenCountryCount)} 国）` : '';
      const msg = refreshed.ok
        ? `已保存 ${savedUnitCount} 个主品规格的竞品配置${scopeText}；价格走势「按产品」的竞品已刷新`
        : `已保存 ${savedUnitCount} 个主品规格的竞品配置${scopeText}${refreshNote(refreshed)}`;
      if (refreshed.ok) message.success(msg);
      else message.warning(msg);
      // 只清掉仍等于本次已提交引用的规格——保存期间在同一或其它规格上新做的改动均保留（C-45 & AUD-D6）
      setDraftState((prev) => {
        const nextEdits = new Map(prev.edits);
        const nextBrands = new Map(prev.brands);
        for (const [k, savedComps] of savedSnapshot) {
          if (nextEdits.get(k) === savedComps) {
            nextEdits.delete(k);
            nextBrands.delete(k);
          }
        }
        return { edits: nextEdits, brands: nextBrands };
      });
      await load(true);
    } catch (e) {
      const errLike = e as { status?: number; code?: string } | null;
      if (errLike?.status === 409 || errLike?.code === 'version_conflict') {
        conflictStaleRef.current = true;
      }
      setSaveError(apiErrorText(e));
      setStaleRejected(e instanceof AdminApiError ? staleCompsOf(e.results, upserts, allUnits) : []);
    } finally {
      setSaving(false);
    }
  };

  const onSave = async (draft: Map<string, BenchComp[]> = edits, brandsMap: Map<string, ReadonlySet<string>> = editedBrands): Promise<void> => {
    if (!draft.size) return;
    const savedSnapshot = new Map(draft);
    const brandRank = new Map(compBrands.map((b, i) => [b, i]));

    if (scopeMode === 'multi') {
      const upserts: TableRow[] = [];
      const deletes: string[] = [];
      const applicableSet = new Set<string>();
      const skippedAnySet = new Set<string>();
      const overwrittenConflictSet = new Set<string>();

      const hasPriceInCountry = (modelId: string, romram: string, countryCode: string): boolean => {
        const e = byGroupByCountry.get(countryCode)?.get(groupKeyOf(modelId, romram));
        return e != null && e.price.usd != null;
      };
      const compHasPriceInCountry = (c: BenchComp, countryCode: string): boolean => {
        const p = idx.byAttr.get(`${c.brand}|${c.model}|${(c.cat1 ?? '').trim()}|${(c.cat2 ?? '').trim()}`);
        if (!p) return false;
        return hasPriceInCountry(p.model_id, p.romram, countryCode);
      };

      for (const [unitKey, draftComps] of draft) {
        const u = unitMap.get(unitKey);
        if (!u) continue;
        const overridden = brandsMap.get(unitKey);
        const brandList = overridden ? [...overridden] : [...new Set(draftComps.map((c) => c.brand))];

        for (const c of selectedCountries) {
          const unitOk = hasPriceInCountry(u.modelId, u.sel.romram, c);
          if (!unitOk) {
            skippedAnySet.add(c);
            continue;
          }

          const oldRows = mainRowsOf(baseRows, c, u.brand, u.model, u.group.cat1, u.group.cat2);
          const existingCompsInC = u.countryBaseComps.get(c) ?? oldRows.map((r) => compOfRow(r, idx, byGroupByCountry.get(c)));
          const applicableCompsForC: BenchComp[] = [];
          const appliedBrandsInC = new Set<string>();
          let anyBrandSkippedInC = false;

          for (const b of brandList) {
            const targetForB = draftComps.filter((x) => x.brand === b);
            if (targetForB.length === 0) {
              appliedBrandsInC.add(b);
              continue;
            }
            if (targetForB.every((comp) => compHasPriceInCountry(comp, c))) {
              applicableCompsForC.push(...targetForB);
              appliedBrandsInC.add(b);
            } else {
              anyBrandSkippedInC = true;
            }
          }

          if (appliedBrandsInC.size === 0) {
            skippedAnySet.add(c);
            continue;
          }
          if (anyBrandSkippedInC) skippedAnySet.add(c);
          applicableSet.add(c);

          if (overridden) {
            for (const b of appliedBrandsInC) {
              if (!u.conflictsByBrand.has(b)) continue;
              const prevSig = existingCompsInC.filter((x) => x.brand === b).map(compKeyOf).join('\u001e');
              const nextSig = applicableCompsForC.filter((x) => x.brand === b).map(compKeyOf).join('\u001e');
              if (prevSig !== nextSig) {
                overwrittenConflictSet.add(c);
                break;
              }
            }
          }

          const untouched = existingCompsInC.filter((comp) => comp.brand !== ob && !appliedBrandsInC.has(comp.brand));
          const seen = new Set<string>();
          const merged = [...untouched, ...applicableCompsForC].filter((comp) => {
            if (comp.brand === ob) return false;
            const k = compKeyOf(comp);
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          });
          const ordered = merged
            .map((comp, origIdx) => ({ comp, origIdx, rank: brandRank.get(comp.brand) ?? 1e6 }))
            .sort((a, b) => a.rank - b.rank || a.origIdx - b.origIdx)
            .map((x) => x.comp);

          for (const r of oldRows) {
            const id = r['行ID'] ?? '';
            if (id) deletes.push(id);
          }
          upserts.push(...compsToRows(c, u.brand, u.model, u.group.cat1, u.group.cat2, ordered));
        }
      }

      const applicableCountries = selectedCountries.filter((c) => applicableSet.has(c));
      const skippedCountries = selectedCountries.filter((c) => !applicableSet.has(c));
      const partialSkippedCountries = selectedCountries.filter((c) => applicableSet.has(c) && skippedAnySet.has(c));

      if (applicableCountries.length === 0) {
        modal.warning({
          title: '所选国家均无有效价格数据',
          content: `所选 ${formatInt(selectedCountries.length)} 个国家均缺少对应主品或所选竞品的价格数据，已自动跳过，未执行写入。`,
          okText: '知道了',
        });
        return;
      }

      const X = applicableCountries.length;
      const Y = overwrittenConflictSet.size;
      const Z = skippedCountries.length;
      modal.confirm({
        title: '确认多国统一保存？',
        content: (
          <div data-testid="bench-multi-save-confirm" style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: adminFont.body }}>
            <div>
              将同步写入 <strong className="tnum">{formatInt(X)}</strong> 个国家（其中 <strong className="tnum">{formatInt(Y)}</strong> 个存在原跨国差异将被覆盖），自动跳过 <strong className="tnum">{formatInt(Z)}</strong> 个无数据国家
            </div>
            <div style={{ fontSize: adminFont.note, color: color.mute }}>
              写入：{applicableCountries.map(countryNameOf).join('、')}
            </div>
            {Z > 0 && (
              <div style={{ fontSize: adminFont.note, color: color.mute }}>
                跳过：{skippedCountries.map(countryNameOf).join('、')}
              </div>
            )}
            {partialSkippedCountries.length > 0 && (
              <div style={{ fontSize: adminFont.note, color: color.mute }}>
                部分品牌/规格因无该国数据已自动跳过：{partialSkippedCountries.map(countryNameOf).join('、')}
              </div>
            )}
          </div>
        ),
        okText: '确认保存',
        cancelText: '取消',
        onOk: () =>
          executeWrite(
            savedSnapshot,
            upserts,
            deletes,
            `管理台-对标表多国统一（${draft.size} 个主品规格 · ${X} 国）`,
            draft.size,
            X,
          ),
      });
      return;
    }

    const upserts: TableRow[] = [];
    const deletes: string[] = [];
    for (const [unitKey, comps] of draft) {
      const u = unitMap.get(unitKey);
      if (!u) continue;
      for (const r of mainRowsOf(baseRows, cc, u.brand, u.model, u.group.cat1, u.group.cat2)) {
        const id = r['行ID'] ?? '';
        if (id) deletes.push(id);
      }
      // 按竞品品牌列序排好对标次序（同品牌保留原次序）
      const ordered = comps
        .map((c, origIdx) => ({ c, origIdx, rank: brandRank.get(c.brand) ?? 1e6 }))
        .sort((a, b) => a.rank - b.rank || a.origIdx - b.origIdx)
        .map((x) => x.c);
      upserts.push(...compsToRows(cc, u.brand, u.model, u.group.cat1, u.group.cat2, ordered));
    }
    await executeWrite(savedSnapshot, upserts, deletes, `管理台-对标表（${draft.size} 个主品规格）`, draft.size);
  };

  /** 把被拒的「已无价格行」竞品从草稿里拿掉，再保存一次 */
  const retryWithoutStale = (): void => {
    const drop = new Map<string, Set<string>>();
    for (const { unitKey, compKey } of staleRejected) {
      const s = drop.get(unitKey) ?? new Set<string>();
      s.add(compKey);
      drop.set(unitKey, s);
    }
    let nextDraft: DraftState = { edits: new Map(draftRef.current.edits), brands: new Map(draftRef.current.brands) };
    for (const [unitKey, keys] of drop) {
      const comps = nextDraft.edits.get(unitKey);
      const u = unitMap.get(unitKey);
      if (!comps || !u) continue;
      const droppedComps = comps.filter((c) => keys.has(compKeyOf(c)));
      const left = comps.filter((c) => !keys.has(compKeyOf(c)));
      nextDraft = applyUnitDraft(nextDraft, u, left, droppedComps.map((c) => c.brand));
    }
    setDraftState(nextDraft);
    setSaveError(null);
    setStaleRejected([]);
    void onSave(nextDraft.edits, nextDraft.brands);
  };

  /** 「仅导出当前筛选」：页面上的 系列 / 配对状态 / 搜索 是前端筛选，服务端导出不认识；
   *  有这类筛选时由前端按屏幕上可见的规格生成文件（与价格明细的 C-04 同一做法） */
  const exportFiltered = (format: 'xlsx' | 'csv'): void => {
    const keys = new Set(visibleUnits.map((u) => `${u.brand}\u001f${u.model}\u001f${u.group.cat1}\u001f${u.group.cat2}`));
    const activeCountrySet = new Set(scopeCountries);
    const rows = baseRows.filter(
      (r) =>
        activeCountrySet.has(r['国家'] ?? '') &&
        keys.has([r['主品牌'] ?? '', r['主型号'] ?? '', (r['主配置1'] ?? '').trim(), (r['主配置2'] ?? '').trim()].join('\u001f')),
    );
    const stamp = localStamp().slice(0, 10);
    const name = `对标表-当前筛选-${stamp}`;
    if (format === 'xlsx' && rows.length <= 15000) {
      downloadXlsx([{ name: '对标表', rows: [BENCH_TABLE_COLUMNS, ...rows.map((r) => BENCH_TABLE_COLUMNS.map((c) => r[c] ?? ''))] }], `${name}.xlsx`);
      trackAnalyticsEvent({ type: 'export', page: 'config', detail: '对标表:page-filtered-xlsx' });
    } else {
      if (format === 'xlsx') {
        message.info(`当前筛选超过 15,000 行（共 ${formatInt(rows.length)} 行），已自动改用 UTF-8 CSV 导出避免浏览器内存溢出`);
      }
      saveBlob(rowsToCsv(BENCH_TABLE_COLUMNS, rows, { excelSafe: true }), `${name}.csv`);
      trackAnalyticsEvent({ type: 'export', page: 'config', detail: '对标表:page-filtered-csv' });
    }
  };

  // ---- 抽屉候选列表：该竞品品牌在当前国家 / 多国范围 × 产业下的全部规格，按 |Δ$| 升序 ----
  const drawerUnit = drawerCell ? unitMap.get(drawerCell.unitKey) ?? null : null;
  const drawerBrand = drawerCell?.brand ?? null;
  const drawerBrandState = useMemo(
    () => (drawerUnit && drawerBrand ? effectiveBrandState(drawerUnit, drawerBrand) : null),
    [drawerUnit, drawerBrand, effectiveBrandState],
  );
  const drawerComps = useMemo(() => drawerBrandState?.comps ?? [], [drawerBrandState]);
  const drawerConflict = drawerBrandState?.conflict ?? null;
  const drawerOriginalConflict = useMemo(
    () => (scopeMode === 'multi' && drawerUnit && drawerBrand ? drawerUnit.conflictsByBrand.get(drawerBrand) ?? null : null),
    [scopeMode, drawerUnit, drawerBrand],
  );
  const drawerSelectedKeys = useMemo(() => new Set(drawerComps.map((c) => compKeyOf(c))), [drawerComps]);

  /** 该品牌在当前国家 / 多国范围 × 产业下的全部候选（不带搜索 / 同档过滤，供孤儿判定使用，C-43） */
  const drawerAllBrandCandidates = useMemo(() => {
    if (!drawerUnit || !drawerBrand) return [];
    const list: {
      entry: GroupPriceEntry;
      comp: BenchComp;
      display: string;
      config: string;
      gap: number;
      coveredCountries?: string[];
    }[] = [];
    if (scopeMode === 'multi' && multiData) {
      for (const agg of multiData.compByKey.values()) {
        if (agg.comp.brand !== drawerBrand) continue;
        const entry: GroupPriceEntry = {
          tier: agg.tier,
          price: { usd: agg.comp.usd, local: null, period: null, points: agg.coveredCountries.length, dropped: [] },
          sel: agg.sel,
        };
        const gap = agg.comp.usd != null && drawerUnit.usd != null ? Math.abs(agg.comp.usd - drawerUnit.usd) : Number.POSITIVE_INFINITY;
        list.push({
          entry,
          comp: agg.comp,
          display: agg.display,
          config: agg.config,
          gap,
          coveredCountries: agg.coveredCountries,
        });
      }
      list.sort(
        (a, b) =>
          a.gap - b.gap ||
          (b.coveredCountries?.length ?? 0) - (a.coveredCountries?.length ?? 0) ||
          a.display.localeCompare(b.display, 'en', { numeric: true }) ||
          compareRomram(a.entry.sel.romram, b.entry.sel.romram),
      );
      return list;
    }
    const seenCompKeys = new Set<string>();
    for (const entry of byGroup.values()) {
      if (brandOfModel(entry.sel.modelId) !== drawerBrand) continue;
      const comp = selToComp(entry.sel, idx, byGroup);
      seenCompKeys.add(compKeyOf(comp));
      const display = compDisplayOf(comp, idx);
      const config = configTextOf(entry.sel.romram);
      const gap = entry.price.usd != null && drawerUnit.usd != null ? Math.abs(entry.price.usd - drawerUnit.usd) : Number.POSITIVE_INFINITY;
      list.push({ entry, comp, display, config, gap });
    }
    for (const z of preLaunchEntries) {
      if (z.brand !== drawerBrand) continue;
      const comp: BenchComp = {
        brand: z.brand,
        model: z.model,
        cat1: z.cfg1,
        cat2: z.cfg2,
        romram: z.config,
        usd: null,
      };
      const ck = compKeyOf(comp);
      if (seenCompKeys.has(ck)) continue;
      seenCompKeys.add(ck);
      const p = idx.byAttr.get(`${z.brand}|${z.model}|${z.cfg1}|${z.cfg2}`);
      const sel: ProductSelection = {
        modelId: p?.model_id ?? `${z.brand}:${z.model}`,
        romram: p?.romram ?? z.config,
        skuIds: p ? [p.sku_id] : [`pre:${z.brand}:${z.model}:${z.config}`],
      };
      const entry: GroupPriceEntry = {
        tier: null,
        price: { usd: null, local: null, period: null, points: 0, dropped: [] },
        sel,
      };
      list.push({
        entry,
        comp,
        display: z.marketingName || z.model,
        config: configTextOf(sel.romram),
        gap: Number.POSITIVE_INFINITY,
      });
    }
    list.sort((a, b) => a.gap - b.gap || a.display.localeCompare(b.display, 'en', { numeric: true }) || compareRomram(a.entry.sel.romram, b.entry.sel.romram));
    return list;
  }, [drawerUnit, drawerBrand, scopeMode, multiData, byGroup, idx, preLaunchEntries]);

  const drawerCandidates = useMemo(() => {
    if (!drawerUnit || !drawerBrand) return [];
    const k = drawerSearch.trim() ? nk(drawerSearch) : '';
    return drawerAllBrandCandidates.filter(({ entry, comp, display }) => {
      if (drawerSameTier && drawerUnit.tier != null && entry.tier !== drawerUnit.tier) return false;
      if (k && !nk(comp.model).includes(k) && !nk(display).includes(k)) return false;
      return true;
    });
  }, [drawerUnit, drawerBrand, drawerAllBrandCandidates, drawerSearch, drawerSameTier]);

  /** 已配置但当前不在该品牌候选全集中的历史规格（不被搜索/同档过滤误判，C-43） */
  const drawerOrphanComps = useMemo(() => {
    if (!drawerComps.length) return [];
    const candKeys = new Set(drawerAllBrandCandidates.map((x) => compKeyOf(x.comp)));
    return drawerComps.filter((c) => !candKeys.has(compKeyOf(c)));
  }, [drawerComps, drawerAllBrandCandidates]);

  const allVisibleChecked = visibleUnits.length > 0 && visibleUnits.every((u) => checked.has(u.unitKey));
  const someVisibleChecked = visibleUnits.some((u) => checked.has(u.unitKey));

  const toggleAllVisible = (on: boolean): void => {
    setChecked((prev) => {
      const next = new Set(prev);
      for (const u of visibleUnits) {
        if (on) next.add(u.unitKey);
        else next.delete(u.unitKey);
      }
      return next;
    });
  };

  const openCellDrawer = (unitKey: string, brand: string): void => {
    setDrawerCell({ unitKey, brand });
    setDrawerSearch('');
    setDrawerSameTier(false);
  };

  const headerScopeMeta =
    scopeMode === 'multi'
      ? `多国统一（${formatInt(selectedCountries.length)} 国）`
      : countryNameOf(cc);

  return (
    <AdminProvider>
      <div className="lpl-admin-page">
        <AdminPageHeader
          title="竞品对标"
          meta={`${headerScopeMeta} · ${industryLabel} · ${formatInt(visibleUnits.length)} 个自有规格 × ${formatInt(compBrands.length)} 个竞品品牌${checked.size > 0 ? ` · 已勾 ${formatInt(checked.size)}` : ''}`}
          extra={
            <Space size={space.xs} wrap>
              {canEdit && (
                <>
                  <Button size="small" type="primary" icon={<ThunderboltOutlined />} onClick={fillBlankCellsByPrice} disabled={saving || !batchTargets.length} aria-label="一键近价补齐空白格">
                    一键近价补齐空白格
                  </Button>
                  <Button size="small" onClick={applyTierMatches} disabled={saving || !batchTargets.length} aria-label="按档位自动配">
                    按档位自动配
                  </Button>
                  <Dropdown menu={{ items: templateMenuItems }} trigger={['click']}>
                    <Button size="small" data-testid="bench-template-menu" aria-label="模板">
                      模板 <DownOutlined style={{ fontSize: 10, marginLeft: 2 }} />
                    </Button>
                  </Dropdown>
                </>
              )}
              <TableQuickIO
                table="对标表"
                canEdit={canEdit}
                filteredQuery={scopeMode === 'multi' ? (selectedCountries.length ? { filters: { 国家: selectedCountries[0] } } : undefined) : cc ? { filters: { 国家: cc } } : undefined}
                onExportFiltered={scopeCountries.length ? exportFiltered : undefined}
                unsavedCount={edits.size}
                onImported={async () => {
                  if (editsRef.current.size > 0 && !window.confirm(`有 ${editsRef.current.size} 个主品规格的竞品配置未保存，刷新将丢弃。确定刷新？`)) return;
                  setDraftState(EMPTY_DRAFT);
                  await load();
                }}
              />
            </Space>
          }
        />

        {/* 完整筛选条 */}
        <AdminFilterBar>
          <Segmented
            size="small"
            data-testid="bench-scope-mode"
            aria-label="对标范围模式"
            value={scopeMode}
            onChange={(v) => switchScopeMode(v as BenchScopeMode)}
            options={[
              { label: '单国', value: 'single' },
              { label: '多国统一', value: 'multi' },
            ]}
          />
          {scopeMode === 'single' ? (
            <span style={{ width: 134 }} data-testid="bench-country-box">
              <RegionCountrySelect
                size="small"
                ariaLabel="国家"
                value={countryPath}
                placeholder="选择国家"
                onChange={(path) => {
                  const code = path[path.length - 1];
                  if (typeof code === 'string') switchScope(code, industry);
                }}
              />
            </span>
          ) : (
            <Space size={space.xs} style={{ alignItems: 'center' }}>
              <Select
                mode="multiple"
                size="small"
                popupMatchSelectWidth={false}
                data-testid="bench-multi-countries"
                aria-label="多国选择"
                placeholder="选择国家"
                maxTagCount="responsive"
                optionFilterProp="label"
                value={selectedCountries}
                options={enabledCountryOptions}
                onChange={(vals) => updateSelectedCountries(vals)}
                style={{ minWidth: 200, maxWidth: 280 }}
              />
              <Button
                size="small"
                data-testid="bench-select-all-countries"
                disabled={selectedCountries.length === enabledCountryOptions.length}
                onClick={() => updateSelectedCountries(enabledCountryOptions.map((o) => o.value))}
              >
                全选国家
              </Button>
              <Button
                size="small"
                disabled={selectedCountries.length === 0}
                onClick={() => updateSelectedCountries([])}
              >
                清空
              </Button>
            </Space>
          )}
          <Segmented
            size="small"
            aria-label="产业"
            value={industry}
            onChange={(v) => switchScope(cc, v as Industry)}
            options={ADMIN_INDUSTRY_ENTRIES.map(([code, label]) => {
              const supported =
                scopeMode === 'multi'
                  ? selectedCountries.length === 0 || dimProduct.some((p) => p.is_own && p.industry === code && selectedCountries.some((c) => p.countries.includes(c)))
                  : dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(cc));
              return { label, value: code, disabled: !supported };
            })}
          />
          <Select
            size="small"
            popupMatchSelectWidth={false}
            value={seriesFilter}
            onChange={setSeriesFilter}
            aria-label="系列筛选"
            style={{ width: 104 }}
            options={[{ value: '', label: '全部系列' }, ...unitsBySeries.seriesKeys.map((s) => ({ value: s, label: s || '未分系列' }))]}
          />
          <Segmented
            size="small"
            aria-label="配对状态"
            value={pairFilter}
            onChange={(v) => setPairFilter(v as PairStatus)}
            options={[
              { label: `全部`, value: 'all' },
              { label: `未配 · ${formatInt(unpairedCount)}`, value: 'empty' },
              { label: `已配 · ${formatInt(pairedCount)}`, value: 'paired' },
            ]}
          />
          <Input
            allowClear
            size="small"
            aria-label="搜索型号"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索型号"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ width: 176 }}
          />
        </AdminFilterBar>

        <div className="lpl-admin-content-pad">
          {/* 未保存提示条 */}
          {canEdit && edits.size > 0 && (
            <div
              role="status"
              data-testid="admin-dirty-bar"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: space.md,
                padding: `${space.sm}px ${space.md}px`,
                marginBottom: space.md,
                background: selectSoft,
                borderLeft: `2px solid ${selectAccent}`,
                borderRadius: radius.control,
                fontSize: adminFont.body,
                color: selectSoftInk,
              }}
            >
              <span className="tnum" style={{ flex: 1 }}>
                {formatInt(edits.size)} 个主品规格的竞品配置未保存
              </span>
              <Button size="small" onClick={discard} disabled={saving}>
                放弃
              </Button>
              <Button size="small" type="primary" onClick={() => void onSave()} loading={saving}>
                保存
              </Button>
            </div>
          )}
          {saveError && (
            <Alert
              type="error"
              showIcon
              message={`保存失败：${saveError}`}
              description={
                staleRejected.length > 0 ? (
                  <Button size="small" danger disabled={saving} onClick={retryWithoutStale} data-testid="bench-retry-without-stale">
                    移除 {formatInt(staleRejected.length)} 个已无价格行的竞品并重新保存
                  </Button>
                ) : undefined
              }
              style={{ marginBottom: space.md }}
            />
          )}
          {loadError && <Alert type="error" showIcon message={`对标表读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

          {/* 二维规格对标矩阵 */}
          {loading ? (
            <p style={{ fontSize: adminFont.body, color: color.mute, margin: `${space.base}px 0` }}>正在读取对标表…</p>
          ) : visibleGroups.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={scopeMode === 'multi' && selectedCountries.length === 0 ? '请至少选择一个国家' : '当前筛选条件下没有自有产品价格数据'}
            />
          ) : (
            <div
              data-testid="bench-matrix-wrap"
              style={{
                overflowX: 'auto',
                maxHeight: 'calc(100vh - 208px)',
                minHeight: 360,
                overflowY: 'auto',
                border: `1px solid ${color.hairline}`,
                borderRadius: radius.control,
                background: color.canvas,
              }}
            >
              <table
                data-testid="bench-matrix"
                style={{
                  width: '100%',
                  borderCollapse: 'separate',
                  borderSpacing: 0,
                  fontSize: adminFont.body,
                  tableLayout: 'fixed',
                }}
              >
                <thead>
                  <tr>
                    <th
                      style={{
                        position: 'sticky',
                        top: 0,
                        left: 0,
                        zIndex: 3,
                        width: 268,
                        minWidth: 268,
                        background: color.canvasSoft,
                        borderBottom: `1px solid ${color.hairline}`,
                        borderRight: `1px solid ${color.hairline}`,
                        padding: `6px ${space.sm}px`,
                        textAlign: 'left',
                        fontWeight: 600,
                        color: color.body,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: space.sm }}>
                        {canEdit && (
                          <Checkbox
                            checked={allVisibleChecked}
                            indeterminate={!allVisibleChecked && someVisibleChecked}
                            aria-label="全选当前筛选主品"
                            onChange={(e) => toggleAllVisible(e.target.checked)}
                          />
                        )}
                        <BrandDot brand={ob} />
                        <span>{brandLabelOf(ob)}主品（规格）</span>
                      </div>
                    </th>
                    {compBrands.map((brand) => {
                      const pairedRows = visibleUnits.filter((u) => {
                        const st = effectiveBrandState(u, brand);
                        return st.comps.length > 0 || st.conflict != null;
                      }).length;
                      return (
                        <th
                          key={brand}
                          data-testid={`bench-col-${brand}`}
                          data-brand={brand}
                          style={{
                            position: 'sticky',
                            top: 0,
                            zIndex: 2,
                            width: 204,
                            minWidth: 196,
                            background: color.canvasSoft,
                            borderBottom: `1px solid ${color.hairline}`,
                            borderRight: `1px solid ${color.hairline}`,
                            padding: `6px ${space.sm}px`,
                            textAlign: 'left',
                            fontWeight: 600,
                            color: color.ink,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <BrandDot brand={brand} />
                            <span title={brand}>{brandLabelOf(brand)}</span>
                            <span
                              className="tnum"
                              title={`已配 ${brandLabelOf(brand)} 竞品的自有规格数 / 当前自有规格数`}
                              style={{ marginLeft: 'auto', fontSize: adminFont.note, fontWeight: 400, color: color.mute }}
                            >
                              {formatInt(pairedRows)}/{formatInt(visibleUnits.length)}
                            </span>
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {visibleGroups.map(({ series, units }) => (
                    <SeriesBlock
                      key={series || '__none'}
                      series={series}
                      units={units}
                      compBrands={compBrands}
                      canEdit={canEdit}
                      scopeMode={scopeMode}
                      selectedCountryCount={selectedCountries.length}
                      checked={checked}
                      edits={edits}
                      drawerCell={drawerCell}
                      effectiveBrandState={effectiveBrandState}
                      idx={idx}
                      onToggleCheck={(unitKey, on) =>
                        setChecked((s) => {
                          const next = new Set(s);
                          if (on) next.add(unitKey);
                          else next.delete(unitKey);
                          return next;
                        })
                      }
                      onOpenCell={openCellDrawer}
                      onRemoveComp={removeCompFromUnit}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* 右侧抽屉：(当前我司规格 × 该竞品品牌) 规格选择器 */}
      <Drawer
        open={drawerCell != null && drawerUnit != null && drawerBrand != null}
        onClose={() => setDrawerCell(null)}
        width={440}
        destroyOnHidden
        title={
          drawerUnit && drawerBrand ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <BrandDot brand={drawerBrand} />
              <span style={{ fontSize: adminFont.title, fontWeight: 600, color: color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {brandLabelOf(drawerBrand)} · 选配规格
              </span>
            </div>
          ) : null
        }
      >
        {drawerUnit && drawerBrand && (
          <div data-testid="bench-spec-drawer" style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
            {/* 当前我司主品锚点卡 */}
            <div
              style={{
                padding: `${space.sm}px ${space.md}px`,
                borderRadius: radius.control,
                border: `1px solid ${color.hairline}`,
                background: color.canvasSoft,
                display: 'flex',
                alignItems: 'center',
                gap: space.sm,
              }}
            >
              <BrandDot brand={ob} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: adminFont.body, fontWeight: 600, color: color.ink }}>
                  {drawerUnit.display}
                  {drawerUnit.config ? <span style={{ fontWeight: 400, color: color.body }}> · {drawerUnit.config}</span> : null}
                </div>
                <div className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
                  {scopeMode === 'multi' ? `覆盖 ${formatInt(drawerUnit.coveredCountries.length)}/${formatInt(selectedCountries.length)} 国 · ` : ''}
                  {drawerUnit.tier ? `${drawerUnit.tier} · ` : ''}
                  {drawerConflict
                    ? `存在跨国冲突（${formatInt(drawerConflict.distinctCount)} 种）`
                    : `已选 ${formatInt(drawerComps.length)} 款 ${brandLabelOf(drawerBrand)}`}
                </div>
              </div>
              <span className="tnum" style={{ fontSize: adminFont.title, fontWeight: 600, color: color.ink }}>
                {drawerUnit.usd == null
                  ? '—'
                  : scopeMode === 'multi'
                    ? `~${formatPrice(Math.round(drawerUnit.usd), 'usd')}`
                    : formatPrice(Math.round(drawerUnit.usd), 'usd')}
              </span>
            </div>

            {/* 多国模式：跨国冲突分布拆解 */}
            {drawerConflict ? (
              <div
                data-testid="bench-drawer-conflict"
                style={{
                  padding: `${space.sm}px ${space.md}px`,
                  borderRadius: radius.control,
                  border: `1px solid ${color.warning}`,
                  background: color.warningSoft,
                  color: color.warningInk,
                  fontSize: adminFont.note,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <div style={{ fontWeight: 600 }}>
                  跨国配置冲突（<span className="tnum">{formatInt(drawerConflict.distinctCount)}</span> 种）· 点选下方规格将统一覆盖
                </div>
                <div style={{ color: color.ink, lineHeight: '16px' }}>{drawerConflict.breakdown}</div>
              </div>
            ) : drawerOriginalConflict ? (
              <div
                data-testid="bench-drawer-conflict-resolved"
                style={{
                  padding: `5px ${space.sm}px`,
                  borderRadius: radius.control,
                  border: `1px solid ${color.hairline}`,
                  background: selectSoft,
                  color: selectSoftInk,
                  fontSize: adminFont.note,
                }}
              >
                已设为统一目标（保存后将覆盖原跨国差异：{drawerOriginalConflict.breakdown}）
              </div>
            ) : null}

            {/* 抽屉内筛选 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: space.sm }}>
              <Input
                allowClear
                size="small"
                prefix={<SearchOutlined style={{ color: color.mute }} />}
                placeholder="搜索型号"
                value={drawerSearch}
                onChange={(e) => setDrawerSearch(e.target.value)}
                aria-label="抽屉内搜索竞品"
                style={{ flex: 1 }}
              />
              {drawerUnit.tier && (
                <Checkbox checked={drawerSameTier} onChange={(e) => setDrawerSameTier(e.target.checked)}>
                  <span style={{ fontSize: adminFont.body }}>只看同档位</span>
                </Checkbox>
              )}
            </div>

            {/* 已配但当前无价的历史规格 */}
            {drawerOrphanComps.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: adminFont.note, color: color.mute }}>已配置（当前无最新价）</div>
                {drawerOrphanComps.map((c) => {
                  const k = compKeyOf(c);
                  return (
                    <label
                      key={k}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: space.sm,
                        padding: `5px ${space.sm}px`,
                        borderRadius: radius.control,
                        border: `1px solid ${color.hairline}`,
                        background: selectSoft,
                        fontSize: adminFont.body,
                        cursor: canEdit ? 'pointer' : 'default',
                      }}
                    >
                      {canEdit && <Checkbox checked onChange={() => toggleCompForUnit(drawerUnit.unitKey, c)} />}
                      <span style={{ flex: 1, color: color.ink }}>{compDisplayOf(c, idx)}</span>
                      {configTextOf(c.romram) && <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>{configTextOf(c.romram)}</span>}
                      <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>{c.usd == null ? '暂无价格' : formatPrice(Math.round(c.usd), 'usd')}</span>
                    </label>
                  );
                })}
              </div>
            )}

            {/* 该竞品品牌有价规格候选（按 |Δ$| 升序） */}
            {drawerCandidates.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`${brandLabelOf(drawerBrand)} 在当前条件下没有可选规格`} />
            ) : (
              // 可编辑时整行是 <label>：点行内任意位置 = 勾选 / 取消，Tab 只在多选框上停一次（审计 C-46）
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-testid="bench-drawer-list">
                {drawerCandidates.map(({ entry, comp, display, config, coveredCountries }) => {
                  const k = compKeyOf(comp);
                  const selected = drawerSelectedKeys.has(k);
                  const delta = formatDelta(entry.price.usd, drawerUnit.usd);
                  const sameTier = drawerUnit.tier != null && entry.tier === drawerUnit.tier;
                  const coveredNames = coveredCountries?.length ? coveredCountries.map(countryNameOf).join('、') : '';
                  const Row = canEdit ? 'label' : 'div';
                  return (
                    <Row
                      key={k}
                      data-testid="bench-drawer-candidate"
                      data-comp-key={k}
                      data-selected={selected || undefined}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: space.sm,
                        minHeight: 32,
                        padding: `4px ${space.sm}px`,
                        borderRadius: radius.control,
                        border: `1px solid ${selected ? selectAccent : color.hairline}`,
                        background: selected ? selectSoft : color.canvas,
                        cursor: canEdit ? 'pointer' : 'default',
                      }}
                    >
                      {canEdit && (
                        <Checkbox
                          checked={selected}
                          aria-label={`选择竞品 ${display}${config ? ` ${config}` : ''}`}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => toggleCompForUnit(drawerUnit.unitKey, comp)}
                        />
                      )}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <span style={{ fontSize: adminFont.body, fontWeight: selected ? 600 : 500, color: selected ? selectSoftInk : color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {display}
                          </span>
                          {config && (
                            <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute, flexShrink: 0 }}>
                              {config}
                            </span>
                          )}
                          {sameTier && (
                            <span style={{ fontSize: 10, padding: '0 4px', borderRadius: radius.pill, background: color.canvasSoft2, color: color.body, flexShrink: 0 }}>
                              同档
                            </span>
                          )}
                          {scopeMode === 'multi' && coveredCountries && (
                            <span
                              className="tnum"
                              title={coveredNames ? `有价国家：${coveredNames}` : '当前所选国家均无最新价'}
                              style={{ fontSize: 10, padding: '0 5px', borderRadius: radius.pill, background: color.canvasSoft2, color: color.mute, flexShrink: 0 }}
                            >
                              覆盖 {formatInt(coveredCountries.length)}/{formatInt(selectedCountries.length)} 国
                            </span>
                          )}
                        </div>
                        {scopeMode === 'multi' && coveredNames && (
                          <div
                            title={coveredNames}
                            style={{ fontSize: adminFont.note, color: color.mute, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 1 }}
                          >
                            {coveredNames}
                          </div>
                        )}
                      </div>
                      <span className="tnum" style={{ fontSize: adminFont.body, color: color.ink, flexShrink: 0 }}>
                        {entry.price.usd == null
                          ? '—'
                          : scopeMode === 'multi'
                            ? `~${formatPrice(Math.round(entry.price.usd), 'usd')}`
                            : formatPrice(Math.round(entry.price.usd), 'usd')}
                      </span>
                      {delta && (
                        <span className="tnum" style={{ width: 54, textAlign: 'right', fontSize: adminFont.note, color: delta.fg, fontWeight: delta.bold ? 600 : 400, flexShrink: 0 }}>
                          {delta.text}
                        </span>
                      )}
                    </Row>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </Drawer>

      {/* 存为模板名称 */}
      <Modal
        open={tplTargetKey != null}
        destroyOnHidden
        title="存为模板"
        okText="保存"
        cancelText="取消"
        zIndex={1600}
        width={420}
        okButtonProps={{ disabled: !tplName.trim() }}
        onOk={() => tplName.trim() && saveTemplate(tplName.trim())}
        onCancel={() => setTplTargetKey(null)}
      >
        {(() => {
          const u = tplTargetKey ? unitMap.get(tplTargetKey) : null;
          const cnt = u ? compsOf(u).length : 0;
          const note = tplName.trim() ? tplSaveNote(tplName.trim()) : null;
          return (
            <>
              <div style={{ fontSize: adminFont.body, color: color.mute, marginBottom: 10 }}>
                将保存主品（{u?.display}{u?.config ? ` · ${u?.config}` : ''}）的 <span className="tnum">{cnt}</span> 款竞品；模板按 {scopeMode === 'multi' ? '多国统一 × 产业' : '国家 × 产业'} 存储，可套用到所选主品规格。
              </div>
              {note?.overwrite && (
                <div role="alert" data-testid="bench-tpl-overwrite-note" style={{ fontSize: adminFont.note, color: color.error, marginBottom: 6 }}>
                  已有同名模板，保存将覆盖它。
                </div>
              )}
              {note?.evicted && (
                <div role="alert" data-testid="bench-tpl-evict-note" style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 6 }}>
                  模板已满（<span className="tnum">{BENCH_TPL_MAX}</span> 个），保存后将移除最旧的「{note?.evicted}」。
                </div>
              )}
            </>
          );
        })()}
        <Input
          value={tplName}
          placeholder="模板名称"
          maxLength={40}
          autoFocus
          onChange={(e) => setTplName(e.target.value)}
          onPressEnter={() => tplName.trim() && saveTemplate(tplName.trim())}
        />
      </Modal>
    </AdminProvider>
  );
}

/** 二维矩阵中的单个系列分组（系列标题行 + 旗下每个我司规格行） */
function SeriesBlock({
  series,
  units,
  compBrands,
  canEdit,
  scopeMode,
  selectedCountryCount,
  checked,
  edits,
  drawerCell,
  effectiveBrandState,
  idx,
  onToggleCheck,
  onOpenCell,
  onRemoveComp,
}: {
  series: string;
  units: MainUnit[];
  compBrands: string[];
  canEdit: boolean;
  scopeMode: BenchScopeMode;
  selectedCountryCount: number;
  checked: ReadonlySet<string>;
  edits: Map<string, BenchComp[]>;
  drawerCell: { unitKey: string; brand: string } | null;
  effectiveBrandState: (u: MainUnit, brand: string) => { comps: BenchComp[]; conflict: CellConflictInfo | null; overridden: boolean };
  idx: ReturnType<typeof productIndexes>;
  onToggleCheck: (unitKey: string, on: boolean) => void;
  onOpenCell: (unitKey: string, brand: string) => void;
  onRemoveComp: (unitKey: string, comp: BenchComp) => void;
}) {
  return (
    <>
      <tr>
        <td
          data-testid="bench-series-header"
          style={{
            position: 'sticky',
            left: 0,
            zIndex: 2,
            background: color.canvasSoft2,
            borderBottom: `1px solid ${color.hairline}`,
            padding: `3px ${space.sm}px`,
            fontSize: adminFont.note,
            fontWeight: 600,
            color: color.mute,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {series || '未分系列'}（<span className="tnum">{units.length}</span>）
        </td>
        {compBrands.length > 0 && (
          <td
            colSpan={compBrands.length}
            style={{
              background: color.canvasSoft2,
              borderBottom: `1px solid ${color.hairline}`,
              padding: 0,
            }}
          />
        )}
      </tr>
      {units.map((u) => {
        const dirty = edits.has(u.unitKey);
        const fullLabel = u.config ? `${u.display} ${u.config}` : u.display;
        let pairedCountForRow = 0;
        let conflictBrandCount = 0;
        const brandStates = compBrands.map((brand) => {
          const st = effectiveBrandState(u, brand);
          if (scopeMode === 'multi') {
            if (st.comps.length > 0 || st.conflict != null) pairedCountForRow += 1;
            if (st.conflict != null) conflictBrandCount += 1;
          } else {
            pairedCountForRow += st.comps.length;
          }
          return { brand, ...st };
        });
        return (
          <tr
            key={u.unitKey}
            data-testid="bench-main-row"
            data-unit-key={u.unitKey}
            data-model-id={u.modelId}
          >
            {/* 左侧固定列：我司主品规格 */}
            <td
              style={{
                position: 'sticky',
                left: 0,
                zIndex: 1,
                background: color.canvas,
                borderBottom: `1px solid ${color.hairline}`,
                borderRight: `1px solid ${color.hairline}`,
                borderLeft: dirty ? `2px solid ${selectAccent}` : undefined,
                padding: `5px ${space.sm}px`,
                verticalAlign: 'top',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                {canEdit && (
                  <Checkbox
                    checked={checked.has(u.unitKey)}
                    aria-label={`选择主品 ${fullLabel}`}
                    onChange={(e) => onToggleCheck(u.unitKey, e.target.checked)}
                    style={{ flexShrink: 0 }}
                  />
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <span
                      title={u.config ? `${u.model} · ${u.config}` : u.model}
                      style={{ fontWeight: 500, color: color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {u.display}
                    </span>
                    {u.config && (
                      <span
                        data-testid="bench-main-config"
                        className="tnum"
                        style={{
                          fontSize: adminFont.note,
                          color: color.body,
                          background: color.canvasSoft2,
                          padding: '0 5px',
                          borderRadius: radius.control,
                          flexShrink: 0,
                        }}
                      >
                        {u.config}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: space.sm, marginTop: 2, fontSize: adminFont.note, color: color.mute, flexWrap: 'wrap' }}>
                    <span className="tnum" style={{ color: color.ink, fontWeight: 500 }}>
                      {u.usd == null
                        ? '—'
                        : scopeMode === 'multi'
                          ? `~${formatPrice(Math.round(u.usd), 'usd')}`
                          : formatPrice(Math.round(u.usd), 'usd')}
                    </span>
                    {scopeMode === 'multi' && (
                      <span
                        data-testid="bench-unit-coverage"
                        className="tnum"
                        title={u.coveredCountries.length ? `有价国家：${u.coveredCountries.map(countryNameOf).join('、')}` : '所选国家均无价格数据'}
                        style={{
                          fontSize: adminFont.note,
                          color: u.coveredCountries.length > 0 ? color.body : color.mute,
                          background: color.canvasSoft2,
                          padding: '0 5px',
                          borderRadius: radius.pill,
                        }}
                      >
                        覆盖 {formatInt(u.coveredCountries.length)}/{formatInt(selectedCountryCount)} 国
                      </span>
                    )}
                    <span
                      className="tnum"
                      data-testid="bench-main-compcount"
                      title="该规格已配置的竞品款数"
                      style={pairedCountForRow === 0 ? { color: color.error, fontWeight: 600 } : undefined}
                    >
                      {pairedCountForRow === 0 ? '未配' : `已配 ${formatInt(pairedCountForRow)}`}
                    </span>
                    {conflictBrandCount > 0 && (
                      <span className="tnum" style={{ color: color.warningInk, fontWeight: 600 }}>
                        {formatInt(conflictBrandCount)} 冲突
                      </span>
                    )}
                    {dirty && (
                      <span data-testid="bench-main-dirty" style={{ color: selectSoftInk, fontWeight: 500 }}>
                        未保存
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </td>

            {/* 右侧各竞品品牌交叉格 */}
            {brandStates.map(({ brand, comps: cellComps, conflict }) => {
              const active = drawerCell?.unitKey === u.unitKey && drawerCell?.brand === brand;
              return (
                <td
                  key={brand}
                  data-testid="bench-matrix-cell"
                  data-unit-key={u.unitKey}
                  data-brand={brand}
                  style={{
                    borderBottom: `1px solid ${color.hairline}`,
                    borderRight: `1px solid ${color.hairline}`,
                    padding: 4,
                    verticalAlign: 'top',
                  }}
                >
                  <div
                    className="lpl-bench-cell"
                    data-active={active || undefined}
                    role="button"
                    tabIndex={0}
                    aria-label={`${fullLabel} 对比 ${brandLabelOf(brand)}`}
                    onClick={() => onOpenCell(u.unitKey, brand)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onOpenCell(u.unitKey, brand);
                      }
                    }}
                    style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
                  >
                    {conflict ? (
                      <Tooltip title={conflict.breakdown}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                          <span
                            data-testid="bench-conflict-badge"
                            className="tnum"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              alignSelf: 'flex-start',
                              padding: '1px 6px',
                              borderRadius: radius.pill,
                              background: color.warningSoft,
                              color: color.warningInk,
                              border: `1px solid ${color.warning}`,
                              fontSize: adminFont.note,
                              fontWeight: 600,
                              lineHeight: '16px',
                            }}
                          >
                            跨国冲突 ({formatInt(conflict.distinctCount)}种)
                          </span>
                          <span
                            style={{
                              fontSize: adminFont.note,
                              color: color.body,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {conflict.breakdown}
                          </span>
                        </div>
                      </Tooltip>
                    ) : (
                      <>
                        {cellComps.length > 1 && (
                          <span
                            data-testid="bench-legacy-multi"
                            className="tnum"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              alignSelf: 'flex-start',
                              padding: '0 5px',
                              borderRadius: radius.pill,
                              background: color.warningSoft,
                              color: color.warningInk,
                              fontSize: adminFont.note,
                              fontWeight: 600,
                            }}
                          >
                            历史多款（{formatInt(cellComps.length)}）· 点选收口
                          </span>
                        )}
                        {cellComps.map((c) => {
                          const disp = compDisplayOf(c, idx);
                          const cfg = configTextOf(c.romram);
                          const delta = formatDelta(c.usd, u.usd);
                          return (
                            <div
                              key={compKeyOf(c)}
                              data-testid="bench-comp-chip"
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 4,
                                padding: '2px 6px',
                                borderRadius: radius.control,
                                border: `1px solid ${color.hairline}`,
                                background: color.canvas,
                                minWidth: 0,
                              }}
                            >
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: adminFont.body, color: color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`${disp} ${cfg}`}>
                                  {disp}
                                </div>
                                <div className="tnum" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: adminFont.note, color: color.mute }}>
                                  {cfg && <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cfg}</span>}
                                  <span>
                                    {c.usd == null
                                      ? '暂无价'
                                      : scopeMode === 'multi'
                                        ? `~${formatPrice(Math.round(c.usd), 'usd')}`
                                        : formatPrice(Math.round(c.usd), 'usd')}
                                  </span>
                                  {delta && (
                                    <span style={{ color: delta.fg, fontWeight: delta.bold ? 600 : 400 }}>
                                      {delta.text}
                                    </span>
                                  )}
                                </div>
                              </div>
                              {canEdit && (
                                <Tooltip title={`移除 ${disp}`}>
                                  <button
                                    type="button"
                                    className="lpl-bench-chip-del"
                                    aria-label={`移除 ${disp}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onRemoveComp(u.unitKey, c);
                                    }}
                                    /* 键盘按在「移除」上回车 / 空格只做移除，不再冒泡到外层格子把抽屉也打开（审计 C-46） */
                                    onKeyDown={(e) => e.stopPropagation()}
                                    style={{
                                      width: 18,
                                      height: 18,
                                      border: 'none',
                                      background: 'transparent',
                                      color: color.mute,
                                      cursor: 'pointer',
                                      display: 'grid',
                                      placeItems: 'center',
                                      flexShrink: 0,
                                      padding: 0,
                                    }}
                                  >
                                    <CloseOutlined style={{ fontSize: 10 }} />
                                  </button>
                                </Tooltip>
                              )}
                            </div>
                          );
                        })}
                      </>
                    )}
                    {canEdit ? (
                      cellComps.length > 0 || conflict != null ? (
                        <span
                          className="lpl-bench-cell-add"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            fontSize: adminFont.note,
                            color: color.mute,
                            padding: '1px 2px',
                          }}
                        >
                          <PlusOutlined style={{ fontSize: 10 }} />
                          {conflict ? '统一规格' : '换规格'}
                        </span>
                      ) : (
                        <span
                          className="lpl-bench-empty-action"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 3,
                            width: '100%',
                            minHeight: 24,
                            borderRadius: radius.control,
                            border: `1px dashed ${color.hairlineStrong}`,
                            fontSize: adminFont.note,
                            color: color.mute,
                            padding: '1px 4px',
                          }}
                        >
                          <PlusOutlined style={{ fontSize: 10 }} />
                          选规格
                        </span>
                      )
                    ) : cellComps.length === 0 && conflict == null ? (
                      <span style={{ fontSize: adminFont.note, color: color.hairlineStrong }}>—</span>
                    ) : null}
                  </div>
                </td>
              );
            })}
          </tr>
        );
      })}
    </>
  );
}
