// ============================================================
// 数据管理台 · 竞品对标（2026-12-02 重做，参考选品器交互，Eason）：
// 顶部：国家下拉（中文名）+ 产业 Segmented + 搜索 + 筛选方式（按档位 / 按产品）。
// 左：我司主品列表（按系列分组，每个型号一个圆角框行，勾选可多选做批量；当前主品高亮；
//     行尾 = 已配竞品数 + 价格）。右：当前主品的竞品配置——选品器同款看板 / 四列勾竞品，
//     下方「已配竞品」按对标次序列出（上移 / 下移 / 删除）。
// 批量（作用于勾选的主品，没勾 = 当前主品）：套用当前主品的竞品 / 按价格相近自动配
//     （recommend.priceMatches：每品牌 |Δ$| 最小 1 款、容差 15%）/ 按档位自动配（同档位里
//     其他品牌价格最近的各 1 款）/ 存为模板 · 套用模板（localStorage LPL3.admin.benchTemplates，
//     按国家 × 产业分）。
// 保存：一次性写对标表——被改主品的旧行删除 + 新行新增（对标次序 1..n），走
//     writeRows('/api/tables/对标表/rows') → refreshPack。canEdit=false 全部只读。
// 口径：主品候选 = 产品树「是否我司 = 是」品牌下该国有价的型号（起售价最低配置为主配置）；
//     竞品候选 = 该国有价的全部产品。对标表国家列写国家编码，显示翻中文名。
// 决策见 .impeccable/surfaces/admin-benchmark-promo.md。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, Input, Modal, Segmented, Select, Space } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, CloseOutlined, SaveOutlined } from '@ant-design/icons';
import { dimProduct, dimRegion } from '../../data';

/** 国家编码 → dimRegion 行（双层筛选器的路径用） */
const dimRegionOf = (cc: string): (typeof dimRegion)[number] | undefined => dimRegion.find((r) => r.country_code === cc);
import { AdminApiError, fetchAllRows, refreshPack, writeRows, type TableRow } from '../../data/adminApi';
import { currentPricesByGroup, groupKeyOf, type GroupPriceEntry } from '../../dataModel/tierPrice';
import { productDisplayName } from '../../dataModel/displayName';
import type { Industry } from '../../dataModel/types';
import type { ProductSelection } from '../../state/filtersTypes';
import { setLeaveGuard } from '../../state/PageContext';
import { color, formatPrice, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import BrandDot, { brandLabelOf } from '../../components/BrandMark';
import { buildProductTree, brandOfModel, configTextOf, modelNameOf, ownBrand } from '../../components/ProductCascader/tree';
import RegionCountrySelect from '../../components/FilterBar/RegionCountrySelect';
import TierBoardView from '../../components/ProductPicker/TierBoardView';
import ProductCascade, { cascadeFrameOf } from '../../components/ProductPicker/ProductCascade';
import { priceMatches, type Draft } from '../../components/ProductPicker/recommend';
import { selKey } from '../../state/mainSelection';
import { AdminCard, AdminProvider, adminFont, formatInt } from './adminUi';
import { nk } from './productTreeModel';

// ---------------- 纯函数（单测覆盖） ----------------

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

/** 竞品 → 勾选组（选品器看板 / 四列用）；查不到主数据的竞品返回 null */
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

/** 主品全部配置组的行（同型号可能有多个配置组；编辑只动「主配置组」） */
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

// ---------------- 模板（localStorage，按国家 × 产业分） ----------------

export interface BenchTemplate {
  name: string;
  comps: { brand: string; model: string; cat1: string; cat2: string }[];
}

export const BENCH_TPL_KEY = 'LPL3.admin.benchTemplates';
export const benchTplScopeKey = (cc: string, industry: string): string => `${cc}|${industry}`;

export function readBenchTemplates(): Record<string, BenchTemplate[]> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(BENCH_TPL_KEY) ?? '{}') as Record<string, BenchTemplate[]>;
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

export function writeBenchTemplates(all: Record<string, BenchTemplate[]>): void {
  try {
    window.localStorage.setItem(BENCH_TPL_KEY, JSON.stringify(all));
  } catch {
    /* 隐私模式等：记忆失败不影响使用 */
  }
}

// ---------------- 产业（全部 6 个，含 IoT / PC；与覆盖页同序） ----------------

const INDUSTRIES: [Industry, string][] = [
  ['phone', '手机'],
  ['tablet', '平板'],
  ['wearable', '穿戴'],
  ['audio', '音频'],
  ['iot', 'IoT'],
  ['pc', 'PC'],
];

interface MainUnit {
  modelId: string;
  brand: string;
  series: string;
  model: string;
  /** 显示名 = 传播名 ‖ 型号（第六轮⑥；model 仍是表键，匹配 / 写表不变） */
  display: string;
  sel: ProductSelection;
  usd: number | null;
  /** 主配置组（主配置1 / 主配置2 原值，保存时写回同一组） */
  group: { cat1: string; cat2: string };
  baseComps: BenchComp[];
}

/** 竞品显示名 = 传播名 ‖ 型号（查不到主数据回落型号原文，第六轮⑥） */
export function compDisplayOf(c: Pick<BenchComp, 'brand' | 'model' | 'cat1' | 'cat2'>, idx: ReturnType<typeof productIndexes>): string {
  const p = idx.byAttr.get(`${c.brand}|${c.model}|${(c.cat1 ?? '').trim()}|${(c.cat2 ?? '').trim()}`);
  return p ? productDisplayName(p) : c.model;
}

const CONTENT_H = 396; // 看板 / 四列内容区高（含品牌栏头 32）

/** 初始范围：第一个启用国家 + 该国有我司产品的第一档产业 */
function initialScope(): { cc: string; industry: Industry } {
  const cc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? '';
  const industry = INDUSTRIES.find(([code]) => dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(cc)))?.[0] ?? 'phone';
  return { cc, industry };
}

export default function BenchmarkPage({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [cc, setCc] = useState<string>(initialScope().cc);
  const [industry, setIndustry] = useState<Industry>(initialScope().industry);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'tier' | 'product'>('tier');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [baseRows, setBaseRows] = useState<TableRow[]>([]);
  /** 未保存的改动：modelId → 新竞品列表（与 base 不同的主品） */
  const [edits, setEdits] = useState<Map<string, BenchComp[]>>(new Map());
  const [currentKey, setCurrentKey] = useState<string | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  // 看板状态
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'price' | 'name'>('price');
  const [tier, setTier] = useState('');
  const [compPage, setCompPage] = useState(0);
  const [colBrands, setColBrands] = useState<string[]>([]);
  const [tplName, setTplName] = useState<string | null>(null);
  const editsRef = useRef(edits);
  editsRef.current = edits;

  /** 国家双层筛选器（第六轮③①）：与主图同款的「地区部 → 国家」级联，值 = 完整路径 */
  const countryPath = useMemo(() => {
    const r = dimRegionOf(cc);
    return r ? [r.region_code, r.country_code] : undefined;
  }, [cc]);
  const ob = ownBrand();
  const idx = useMemo(() => productIndexes(), []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('对标表');
      setBaseRows(r.rows);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // 未保存改动：离开页面前确认（与 useDraftRows 同一守卫）
  useEffect(() => {
    setLeaveGuard(() => editsRef.current.size === 0 || window.confirm(`有 ${editsRef.current.size} 个主品的竞品配置未保存，离开后将丢失。确定离开？`));
    return () => setLeaveGuard(null);
  }, []);

  const byGroup = useMemo(() => currentPricesByGroup(industry, cc), [industry, cc]);
  const fullTree = useMemo(() => buildProductTree(industry, cc), [industry, cc]);
  const cascadeFrame = useMemo(() => cascadeFrameOf(fullTree), [fullTree]);

  // 换国家：产业落回该国有我司产品的第一档；换范围清空当前选择与改动（先确认）
  const switchScope = (nextCc: string, nextIndustry: Industry): void => {
    const supported = INDUSTRIES.filter(([code]) => dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(nextCc))).map(([code]) => code);
    const ind = supported.includes(nextIndustry) ? nextIndustry : supported[0];
    if (ind == null) return;
    if (editsRef.current.size > 0 && !window.confirm(`有 ${editsRef.current.size} 个主品的竞品配置未保存，切换国家 / 产业将丢弃。确定切换？`)) return;
    if (nextCc !== cc) setCc(nextCc);
    if (ind !== industry) setIndustry(ind);
    setEdits(new Map());
    setChecked(new Set());
    setCurrentKey(null);
    setTier('');
    setCompPage(0);
    setColBrands([]);
  };

  /** 我司主品候选：该国有价的我司型号（按系列分组，型号 = 起售价最低配置） */
  const unitsBySeries = useMemo(() => {
    const byModel = new Map<string, { series: string; model: string; display: string; entries: GroupPriceEntry[] }>();
    for (const entry of byGroup.values()) {
      const brand = brandOfModel(entry.sel.modelId);
      if (brand !== ob) continue;
      const p = idx.byRomram.get(`${entry.sel.modelId}|${norm(entry.sel.romram)}`);
      const modelId = entry.sel.modelId;
      const hit = byModel.get(modelId);
      if (hit) {
        hit.entries.push(entry);
        continue;
      }
      byModel.set(modelId, {
        series: p?.series ?? '',
        model: p?.model_name ?? modelNameOf(modelId),
        display: p ? productDisplayName(p) : modelNameOf(modelId),
        entries: [entry],
      });
    }
    const seriesMap = new Map<string, MainUnit[]>();
    for (const [modelId, info] of byModel) {
      const priced = [...info.entries].sort((a, b) => (a.price.usd ?? 1e15) - (b.price.usd ?? 1e15));
      const start = priced[0];
      if (!start) continue;
      const groups = mainGroupsOf(baseRows, cc, ob, info.model);
      const primary = groups[0];
      // 主配置组：优先用表里已有组的 配置1–2；新主品回落到起售价配置的产品属性
      // （服务器校验「配置1 + 配置2 在主表有价格行」，空配置写不进去）
      const startP = idx.byRomram.get(`${modelId}|${norm(start.sel.romram)}`);
      const group = primary ? { cat1: primary.cat1, cat2: primary.cat2 } : { cat1: startP?.cat1 ?? '', cat2: startP?.cat2 ?? '' };
      const unit: MainUnit = {
        modelId,
        brand: ob,
        series: info.series,
        model: info.model,
        display: info.display,
        sel: { ...start.sel, skuIds: [...start.sel.skuIds] },
        usd: start.price.usd,
        group,
        baseComps: primary ? primary.rows.map((r) => compOfRow(r, idx, byGroup)) : [],
      };
      const arr = seriesMap.get(unit.series);
      if (arr) arr.push(unit);
      else seriesMap.set(unit.series, [unit]);
    }
    for (const arr of seriesMap.values()) arr.sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1) || a.model.localeCompare(b.model, 'en', { numeric: true }));
    const seriesKeys = [...seriesMap.keys()].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    return { seriesKeys, seriesMap };
  }, [byGroup, baseRows, cc, ob, idx]);

  const unitOf = useCallback(
    (modelId: string | null | undefined): MainUnit | null => {
      if (!modelId) return null;
      for (const arr of unitsBySeries.seriesMap.values()) {
        const hit = arr.find((u) => u.modelId === modelId);
        if (hit) return hit;
      }
      return null;
    },
    [unitsBySeries],
  );

  // 当前主品默认第一个
  useEffect(() => {
    if (currentKey && unitOf(currentKey)) return;
    const first = unitsBySeries.seriesKeys[0] ? unitsBySeries.seriesMap.get(unitsBySeries.seriesKeys[0])?.[0] : null;
    setCurrentKey(first?.modelId ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unitsBySeries]);

  // 列品牌：我司置顶，其余按树序
  useEffect(() => {
    if (colBrands.length) return;
    const head = ob || fullTree[0]?.key || '';
    setColBrands([head, ...fullTree.map((b) => b.key).filter((b) => b !== head)]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullTree, ob]);

  const current = unitOf(currentKey);
  /** 当前主品的竞品（未保存改动优先） */
  const currentComps: BenchComp[] = current ? edits.get(current.modelId) ?? current.baseComps : [];
  const draft: Draft = useMemo(() => {
    if (!current) return { main: null, comps: [], src: {} };
    const comps = currentComps.map((c) => compToSel(c, idx)).filter((s): s is ProductSelection => s != null);
    return { main: { ...current.sel, skuIds: [...current.sel.skuIds] }, comps, src: {} };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, currentComps, idx]);

  const compCountOf = (u: MainUnit): number => (edits.get(u.modelId) ?? u.baseComps).length;

  // ---- 当前主品编辑 ----
  const setComps = (modelId: string, comps: BenchComp[]): void => {
    const u = unitOf(modelId);
    if (!u) return;
    setEdits((m) => {
      const n = new Map(m);
      const sameAsBase = comps.length === u.baseComps.length && comps.every((c, i) => compKeyOf(c) === compKeyOf(u.baseComps[i]));
      if (sameAsBase) n.delete(modelId);
      else n.set(modelId, comps);
      return n;
    });
  };
  const toggleCompSel = (sel: ProductSelection): void => {
    if (!current) return;
    const comp = selToComp(sel, idx, byGroup);
    const key = compKeyOf(comp);
    const next = currentComps.some((c) => compKeyOf(c) === key) ? currentComps.filter((c) => compKeyOf(c) !== key) : [...currentComps, comp];
    setComps(current.modelId, next);
  };
  const swapCompSel = (from: ProductSelection, to: ProductSelection): void => {
    if (!current) return;
    const fromKey = selKey(from);
    setComps(
      current.modelId,
      currentComps.map((c) => {
        const sel = compToSel(c, idx);
        return sel && selKey(sel) === fromKey ? selToComp(to, idx, byGroup) : c;
      }),
    );
  };
  const moveComp = (i: number, dir: -1 | 1): void => {
    if (!current) return;
    const j = i + dir;
    if (j < 0 || j >= currentComps.length) return;
    const next = [...currentComps];
    [next[i], next[j]] = [next[j], next[i]];
    setComps(current.modelId, next);
  };
  const removeCompAt = (i: number): void => {
    if (!current) return;
    setComps(current.modelId, currentComps.filter((_, k) => k !== i));
  };
  const pickMain = (sel: ProductSelection): void => {
    if (brandOfModel(sel.modelId) !== ob) return; // 主品只在我司品牌里选
    if (current && selKey(current.sel) === selKey(sel)) return;
    const u = [...unitsBySeries.seriesMap.values()].flatMap((x) => x).find((x) => x.modelId === sel.modelId);
    if (u) setCurrentKey(u.modelId);
  };

  // ---- 批量 ----
  const batchTargets = useMemo(() => {
    if (checked.size) return [...checked].filter((k) => !!unitOf(k));
    return current ? [current.modelId] : [];
  }, [checked, current, unitOf]);

  const applyToTargets = (fn: (u: MainUnit) => BenchComp[]): void => {
    setEdits((m) => {
      const n = new Map(m);
      for (const key of batchTargets) {
        const u = unitOf(key);
        if (!u) continue;
        const comps = fn(u);
        const sameAsBase = comps.length === u.baseComps.length && comps.every((c, i) => compKeyOf(c) === compKeyOf(u.baseComps[i]));
        if (sameAsBase) n.delete(key);
        else n.set(key, comps);
      }
      return n;
    });
  };
  const applyCurrentComps = (): void => {
    if (!current) return;
    applyToTargets(() => currentComps.map((c) => ({ ...c })));
    message.success(`已把当前主品的竞品套用到 ${batchTargets.filter((k) => k !== current.modelId).length} 个所选主品`);
  };
  const applyPriceMatches = (): void => {
    applyToTargets((u) => priceMatches(u.sel, 15, { industry, countryCode: cc, byGroup }).map((c) => selToComp(c.sel, idx, byGroup)));
    message.success(`已按价格相近（容差 15%）给 ${batchTargets.length} 个主品配竞品`);
  };
  const applyTierMatches = (): void => {
    applyToTargets((u) => tierNearestMatches(u.sel, byGroup).map((sel) => selToComp(sel, idx, byGroup)));
    message.success(`已按档位给 ${batchTargets.length} 个主品配竞品（同档位其他品牌价格最近的各 1 款）`);
  };
  const templates = useMemo(() => readBenchTemplates()[benchTplScopeKey(cc, industry)] ?? [], [cc, industry, edits]);
  const applyTemplate = (t: BenchTemplate): void => {
    applyToTargets(() => t.comps.map((c) => compOfRow({ 竞品品牌: c.brand, 竞品型号: c.model, 竞品配置1: c.cat1, 竞品配置2: c.cat2 }, idx, byGroup)));
    message.success(`已套用模板「${t.name}」到 ${batchTargets.length} 个主品`);
  };
  const saveTemplate = (name: string): void => {
    if (!current) return;
    const all = readBenchTemplates();
    const key = benchTplScopeKey(cc, industry);
    const list = (all[key] ?? []).filter((t) => t.name !== name);
    all[key] = [{ name, comps: currentComps.map((c) => ({ brand: c.brand, model: c.model, cat1: c.cat1, cat2: c.cat2 })) }, ...list].slice(0, 20);
    writeBenchTemplates(all);
    setTplName(null);
    setEdits((m) => new Map(m)); // 触发 templates memo 刷新
    message.success(`已存为模板「${name}」`);
  };

  // ---- 保存 ----
  const discard = (): void => setEdits(new Map());
  const onSave = async (): Promise<void> => {
    if (!edits.size) return;
    setSaving(true);
    setSaveError(null);
    const upserts: TableRow[] = [];
    const deletes: string[] = [];
    for (const [modelId, comps] of edits) {
      const u = unitOf(modelId);
      if (!u) continue;
      for (const r of mainRowsOf(baseRows, cc, u.brand, u.model, u.group.cat1, u.group.cat2)) {
        const id = r['行ID'] ?? '';
        if (id) deletes.push(id);
      }
      upserts.push(...compsToRows(cc, u.brand, u.model, u.group.cat1, u.group.cat2, comps));
    }
    try {
      await writeRows('对标表', upserts, deletes, `管理台-对标表（${edits.size} 个主品）`);
      await refreshPack();
      message.success(`已保存 ${edits.size} 个主品的竞品配置；价格走势「按产品」的竞品已刷新`);
      setEdits(new Map());
      await load();
    } catch (e) {
      setSaveError(e instanceof AdminApiError && e.results.length ? `${e.message}（${e.results.filter((r) => r.status === 'error').length} 行未通过校验）` : e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  // ---- 左列表（搜索过滤） ----
  const visibleSeries = useMemo(() => {
    const k = query.trim() ? nk(query) : '';
    return unitsBySeries.seriesKeys
      .map((s) => ({ series: s, units: seriesMapFilter(unitsBySeries.seriesMap.get(s) ?? [], k) }))
      .filter((x) => x.units.length);
  }, [unitsBySeries, query]);

  const boardProps = {
    byGroup,
    fullTree,
    draft,
    countryCode: cc,
    industry,
    currency: 'usd' as const,
    query: q,
    sort,
    height: CONTENT_H,
    onPickMain: pickMain,
    onToggleComp: toggleCompSel,
    onSwapConfig: swapCompSel,
    onAssignBrand: (i: number, brand: string) =>
      setColBrands((cols) => {
        const from = cols.indexOf(brand);
        if (from < 0) return cols.map((b, k) => (k === i ? brand : b));
        return cols.map((b, k) => (k === i ? brand : k === from ? cols[i] : b));
      }),
    onCompPageChange: setCompPage,
    onClearSearch: () => setQ(''),
  };

  return (
    <AdminProvider>
      <AdminCard
        title="竞品对标"
        extra={
          <Space size={space.sm} wrap>
            {/* 第六轮③①：国家选择与主图同款——「地区部 → 国家」双层筛选器（RegionCountrySelect） */}
            <span style={{ width: 168 }} data-testid="bench-country-box">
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
            <Segmented
              size="small"
              aria-label="产业"
              value={industry}
              onChange={(v) => switchScope(cc, v as Industry)}
              options={INDUSTRIES.map(([code, label]) => {
                const supported = dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(cc));
                return { label, value: code, disabled: !supported };
              })}
            />
            <Input
              allowClear
              size="small"
              aria-label="搜索型号"
              prefix={<span style={{ color: color.mute }}>搜索</span>}
              placeholder="型号"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{ width: 160 }}
            />
            <Segmented size="small" aria-label="筛选方式" value={mode} onChange={(v) => setMode(v as 'tier' | 'product')} options={[{ label: '按档位', value: 'tier' }, { label: '按产品', value: 'product' }]} />
          </Space>
        }
      >
        {canEdit && edits.size > 0 && (
          <div
            role="status"
            data-testid="admin-dirty-bar"
            style={{ display: 'flex', alignItems: 'center', gap: space.md, padding: `${space.sm}px ${space.md}px`, marginBottom: space.md, background: selectSoft, borderLeft: `2px solid ${color.link}`, borderRadius: radius.control, fontSize: adminFont.body, color: selectSoftInk }}
          >
            <span className="tnum" style={{ flex: 1 }}>
              <span className="tnum">{edits.size}</span> 个主品的竞品配置未保存
            </span>
            <Button size="small" onClick={discard} disabled={saving}>
              放弃
            </Button>
            <Button size="small" type="primary" onClick={() => void onSave()} loading={saving}>
              保存
            </Button>
          </div>
        )}
        {saveError && <Alert type="error" showIcon message={`保存失败：${saveError}`} style={{ marginBottom: space.md }} />}
        {loadError && <Alert type="error" showIcon message={`对标表读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(300px, 360px) 1fr', gap: space.base, alignItems: 'start' }}>
          {/* 左：我司主品列表 */}
          <section aria-label="我司主品列表" data-testid="bench-main-list" style={{ minWidth: 0 }}>
            {loading ? (
              <p style={{ fontSize: adminFont.body, color: color.mute }}>正在读取对标表…</p>
            ) : visibleSeries.length === 0 ? (
              <p style={{ fontSize: adminFont.body, color: color.mute }}>该国 / 该产业没有我司产品价格数据</p>
            ) : (
              visibleSeries.map(({ series, units }) => (
                <div key={series} style={{ marginBottom: space.md }}>
                  <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>{series || '（未分系列）'}</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {units.map((u) => {
                      const on = u.modelId === currentKey;
                      const n = compCountOf(u);
                      const dirty = edits.has(u.modelId);
                      return (
                        <div
                          key={u.modelId}
                          data-testid="bench-main-row"
                          data-model-id={u.modelId}
                          aria-current={on || undefined}
                          onClick={() => setCurrentKey(u.modelId)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: space.sm,
                            height: 32,
                            padding: `0 ${space.sm}px`,
                            borderRadius: radius.control,
                            border: `1px solid ${on ? color.link : color.hairline}`,
                            background: on ? selectSoft : color.canvas,
                            color: on ? selectSoftInk : color.ink,
                            cursor: 'pointer',
                            minWidth: 0,
                          }}
                        >
                          {canEdit && (
                            <Checkbox
                              checked={checked.has(u.modelId)}
                              aria-label={`选择主品 ${u.display}`}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) =>
                                setChecked((s) => {
                                  const next = new Set(s);
                                  if (e.target.checked) next.add(u.modelId);
                                  else next.delete(u.modelId);
                                  return next;
                                })
                              }
                              style={{ flexShrink: 0, marginRight: 0 }}
                            />
                          )}
                          {/* 第六轮⑥：显示名 = 传播名 ‖ 型号（title 保留表键） */}
                          <span title={u.model} style={{ fontSize: adminFont.body, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 auto', minWidth: 0 }}>
                            {u.display}
                          </span>
                          {dirty && (
                            <span style={{ flexShrink: 0, fontSize: adminFont.note, color: selectSoftInk }} data-testid="bench-main-dirty">
                              未保存
                            </span>
                          )}
                          <span className="tnum" style={{ flexShrink: 0, fontSize: adminFont.note, color: on ? selectSoftInk : color.mute }} data-testid="bench-main-compcount">
                            已配 {formatInt(n)}
                          </span>
                          <span className="tnum" style={{ flexShrink: 0, fontSize: adminFont.note, color: on ? selectSoftInk : color.mute, width: 72, textAlign: 'right' }}>
                            {u.usd == null ? '—' : formatPrice(Math.round(u.usd), 'usd')}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </section>

          {/* 右：竞品配置 */}
          <section aria-label="竞品配置" style={{ minWidth: 0 }}>
            {!current ? (
              <p style={{ fontSize: adminFont.body, color: color.mute }}>左侧选择一个主品，配置它的竞品</p>
            ) : (
              <>
                <header style={{ display: 'flex', alignItems: 'center', gap: space.sm, marginBottom: space.sm, flexWrap: 'wrap' }}>
                  <BrandDot brand={ob} />
                  <strong style={{ fontSize: adminFont.title, fontWeight: 600, color: color.ink }}>
                    {current.display}
                    {configTextOf(current.sel.romram) ? <span style={{ fontWeight: 400, color: color.body }}> · {configTextOf(current.sel.romram)}</span> : null}
                  </strong>
                  <span style={{ flex: 1 }} />
                  {canEdit && (
                    <Space size={space.xs} wrap data-testid="bench-batch-bar">
                      <Button size="small" disabled={!checked.size} onClick={applyCurrentComps} aria-label="套用当前主品的竞品">
                        套用当前主品的竞品
                      </Button>
                      <Button size="small" onClick={applyPriceMatches} aria-label="按价格相近自动配">
                        按价格相近自动配
                      </Button>
                      <Button size="small" onClick={applyTierMatches} aria-label="按档位自动配">
                        按档位自动配
                      </Button>
                      <Button size="small" icon={<SaveOutlined />} onClick={() => setTplName(`模板 ${templates.length + 1}`)} aria-label="存为模板">
                        存为模板
                      </Button>
                      <Select
                        size="small"
                        value={null}
                        placeholder="套用模板"
                        aria-label="套用模板"
                        style={{ width: 104 }}
                        disabled={!templates.length}
                        options={templates.map((t) => ({ value: t.name, label: t.name }))}
                        onChange={(name: string) => {
                          const t = templates.find((x) => x.name === name);
                          if (t) applyTemplate(t);
                        }}
                        popupMatchSelectWidth={160}
                        data-testid="bench-template-select"
                      />
                    </Space>
                  )}
                </header>

                {canEdit ? (
                  mode === 'tier' ? (
                    <TierBoardView {...boardProps} colBrands={colBrands} compPage={compPage} />
                  ) : (
                    <ProductCascade {...boardProps} tier={tier} onToggle={(sel) => (brandOfModel(sel.modelId) === ob ? pickMain(sel) : toggleCompSel(sel))} onToggleMany={(sels, add) => {
                      for (const sel of sels) {
                        const own = brandOfModel(sel.modelId) === ob;
                        if (own) {
                          if (add) pickMain(sel);
                          continue;
                        }
                        const has = currentComps.some((c) => {
                          const s = compToSel(c, idx);
                          return s && selKey(s) === selKey(sel);
                        });
                        if (add && !has) toggleCompSel(sel);
                        else if (!add && has) toggleCompSel(sel);
                      }
                    }} frame={cascadeFrame} />
                  )
                ) : null}

                {/* 已配竞品（对标次序） */}
                <div style={{ marginTop: space.md }}>
                  <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>
                    已配竞品（按次序）
                  </div>
                  {currentComps.length === 0 ? (
                    <p style={{ fontSize: adminFont.body, color: color.mute }}>
                      {canEdit ? '还没有竞品：在看板 / 四列里勾选，或用批量自动配。' : '该主品还没有配置竞品。'}
                    </p>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-testid="bench-comp-list">
                      {currentComps.map((c, i) => {
                        const cDisplay = compDisplayOf(c, idx);
                        return (
                          <div
                            key={compKeyOf(c)}
                            data-testid="bench-comp-row"
                            style={{ display: 'flex', alignItems: 'center', gap: space.sm, height: 28, padding: `0 ${space.sm}px`, borderRadius: radius.control, border: `1px solid ${color.hairline}`, background: color.canvas, minWidth: 0 }}
                          >
                            <span className="tnum" style={{ flexShrink: 0, width: 20, textAlign: 'right', fontSize: adminFont.note, color: color.mute }}>
                              {i + 1}
                            </span>
                            <BrandDot brand={c.brand} />
                            <span style={{ flexShrink: 0, fontSize: adminFont.note, color: color.mute }}>{brandLabelOf(c.brand)}</span>
                            <span title={`${c.model} ${configTextOf(c.romram)}`} style={{ fontSize: adminFont.body, color: color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                              {cDisplay}
                            </span>
                            {configTextOf(c.romram) && <span style={{ flexShrink: 0, fontSize: adminFont.note, color: color.mute }}>{configTextOf(c.romram)}</span>}
                            <span className="tnum" style={{ marginLeft: 'auto', flexShrink: 0, fontSize: adminFont.note, color: color.mute }}>
                              {c.usd == null ? '暂无价格' : formatPrice(Math.round(c.usd), 'usd')}
                            </span>
                            {canEdit && (
                              <span style={{ flexShrink: 0, display: 'inline-flex', gap: 2 }}>
                                <Button size="small" type="text" icon={<ArrowUpOutlined />} aria-label={`上移 ${cDisplay}`} disabled={i === 0} onClick={() => moveComp(i, -1)} style={{ minWidth: 0, width: 20, height: 20 }} />
                                <Button size="small" type="text" icon={<ArrowDownOutlined />} aria-label={`下移 ${cDisplay}`} disabled={i === currentComps.length - 1} onClick={() => moveComp(i, 1)} style={{ minWidth: 0, width: 20, height: 20 }} />
                                <Button size="small" type="text" danger icon={<CloseOutlined />} aria-label={`删除 ${cDisplay}`} onClick={() => removeCompAt(i)} style={{ minWidth: 0, width: 20, height: 20 }} />
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
        
      </AdminCard>

      {/* 存为模板名称 */}
      <Modal
        open={tplName != null}
        title="存为模板"
        okText="保存"
        cancelText="取消"
        zIndex={1600}
        width={420}
        okButtonProps={{ disabled: !tplName?.trim() }}
        onOk={() => tplName && saveTemplate(tplName.trim())}
        onCancel={() => setTplName(null)}
      >
        <div style={{ fontSize: adminFont.body, color: color.mute, marginBottom: 10 }}>
          将保存当前主品（{current?.display}）的 {currentComps.length} 款竞品；模板按 国家 × 产业 存，可套用到所选主品。
        </div>
        <Input value={tplName ?? ''} placeholder="模板名称" maxLength={40} autoFocus onChange={(e) => setTplName(e.target.value)} onPressEnter={() => tplName && saveTemplate(tplName.trim())} />
      </Modal>
    </AdminProvider>
  );
}

/** 左列表搜索：型号 nk 包含查询（空 = 全部） */
function seriesMapFilter(units: MainUnit[], q: string): MainUnit[] {
  if (!q) return units;
  return units.filter((u) => nk(u.model).includes(q));
}
