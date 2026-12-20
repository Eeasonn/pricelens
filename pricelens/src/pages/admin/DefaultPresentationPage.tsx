// ============================================================
// 数据管理台 · 国家产业默认呈现（2026-12-07 需求第 6 条重构）：
//  · 表字段精简为 12 列（行ID, 国家编码[可空=产业默认], 产业, 组序, 主品牌, 主型号, 主配置1..5, 备注）：
//    不再人工维护「默认竞品」，由前端依据对比品牌顺位前二 + 对标表动态带出；
//  · 支持「按国家」与「产业默认（不带国家）」两级作用域（某国未配时自动沿用产业默认）；
//  · 支持「按规则一键初始化本国本产业」：各华为系列旗舰最高价型号的最低价配置。
// ============================================================
import { productConfig as cfgTupleOfProduct, type ConfigTuple as CfgTuple } from '../../dataModel/productConfig';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Empty, Input, Segmented, Select, Space, Table, Tooltip } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, SearchOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { dimProduct, dimRegion, factPriceWeekly } from '../../data';
import { apiErrorText, fetchAllRows, refreshNote, rowsToCsv, type TableRow } from '../../data/adminApi';
import { isServiceMode } from '../../data/serviceMode';
import { mostDataColorSku } from '../../dataModel/aggregate';
import { brandOrderFor, brandRankOf } from '../../dataModel/brandOrder';
import { productDisplayName } from '../../dataModel/displayName';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import { currentPricesByGroup, groupKeyOf } from '../../dataModel/tierPrice';
import type { DimProduct, Industry } from '../../dataModel/types';
import { downloadXlsx } from '../../dataModel/xlsx';
import { defaultAutoComparesFor, useConfigVersion } from '../../state/benchmark';
import { brandLabelOf } from '../../components/BrandMark';
import { pendingActionText } from '../../components/dirtyCopy';
import RegionCountrySelect from '../../components/FilterBar/RegionCountrySelect';
import { compareRomram, configTextOf, modelNameOf, ownBrand } from '../../components/ProductCascader/tree';
import { color, formatPrice, space } from '../../theme/tokens';
import { ADMIN_INDUSTRY_ENTRIES, DEFAULT_ADMIN_INDUSTRY, DEFAULT_ADMIN_INDUSTRY_CODE } from './adminIndustries';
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
  saveBlob,
} from './adminUi';
import TableQuickIO from './TableQuickIO';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';
import { ensureAdminTreeRowsLoaded, extractZeroPriceTreeEntries, getCachedAdminTreeRows } from './productTreeModel';
import { rowKeyOf, useDraftRows } from './useDraftRows';

const dimRegionOf = (cc: string): (typeof dimRegion)[number] | undefined =>
  dimRegion.find((r) => r.country_code === cc);

const maxOfNumbers = (nums: readonly number[]): number => {
  let max = nums[0];
  for (let i = 1; i < nums.length; i += 1) {
    if (nums[i] > max) max = nums[i];
  }
  return max;
};

const cfgTupleOfRow = (r: TableRow, prefix: '主' | '' = '主'): CfgTuple => [
  (r[`${prefix}配置1`] ?? '').trim(),
  (r[`${prefix}配置2`] ?? '').trim(),
  (r[`${prefix}配置3`] ?? '').trim(),
  (r[`${prefix}配置4`] ?? '').trim(),
  (r[`${prefix}配置5`] ?? '').trim(),
];

export const cfgSlashText = (cfgs: readonly string[]): string =>
  cfgs.map((x) => x.trim()).filter(Boolean).join(' / ');

/** 我司规格选项编码：BRAND\u001fMODEL\u001fCFG1\u001fCFG2\u001fCFG3\u001fCFG4\u001fCFG5 */
export const ownSpecKeyOf = (brand: string, model: string, cfgs: readonly string[]): string =>
  [brand.trim(), model.trim(), (cfgs[0] ?? '').trim(), (cfgs[1] ?? '').trim(), (cfgs[2] ?? '').trim(), (cfgs[3] ?? '').trim(), (cfgs[4] ?? '').trim()].join('\u001f');

export const ownSpecKeyOfRow = (r: TableRow): string =>
  ownSpecKeyOf(r['主品牌'] ?? '', r['主型号'] ?? '', cfgTupleOfRow(r, '主'));

interface OwnSpecOption {
  key: string;
  brand: string;
  modelId: string;
  modelName: string;
  displayName: string;
  series: string;
  romram: string;
  cfgs: CfgTuple;
  skuId: string;
  usd: number | null;
  hasDefaultPrice: boolean;
  label: string;
}

function buildScopeCatalog(cc: string, industry: Industry): {
  ownSpecs: OwnSpecOption[];
  ownByKey: Map<string, OwnSpecOption>;
} {
  const isIndustryDefault = !cc;
  const enabledCountries = dimRegion.filter((r) => r.enabled).map((r) => r.country_code);
  const sampleCountries = isIndustryDefault ? (enabledCountries.length ? enabledCountries : [dimRegion[0]?.country_code ?? 'SA']) : [cc];
  const priceIndexes = sampleCountries.map((code) => ({ cc: code, idx: currentPricesByGroup(industry, code) }));
  const ownMap = new Map<string, OwnSpecOption>();

  for (const p of dimProduct) {
    if (!p.is_own || p.industry !== industry) continue;
    if (!isIndustryDefault && !p.countries.includes(cc)) continue;
    const cfgs = cfgTupleOfProduct(p);
    let bestUsd: number | null = null;
    let defaultSku: string | null = null;
    if (!isIndustryDefault) {
      const priceEntry = priceIndexes[0]?.idx.get(groupKeyOf(p.model_id, p.romram));
      bestUsd = priceEntry?.price.usd ?? null;
      if (bestUsd == null || bestUsd <= 0) continue;
      defaultSku = mostDataColorSku(p.model_id, p.romram, cc);
    } else {
      const usds: number[] = [];
      for (const { cc: code, idx } of priceIndexes) {
        const u = idx.get(groupKeyOf(p.model_id, p.romram))?.price.usd;
        if (u != null && u > 0) {
          usds.push(u);
          if (!defaultSku) defaultSku = mostDataColorSku(p.model_id, p.romram, code);
        }
      }
      bestUsd = usds.length ? maxOfNumbers(usds) : p.ref_price_usd;
      if (bestUsd == null || bestUsd <= 0) continue;
    }

    const k = ownSpecKeyOf(p.brand, p.model_name, cfgs);
    if (ownMap.has(k)) continue;
    const disp = productDisplayName(p);
    const cfgLabel = configTextOf(p.romram);
    const priceTag = ` (${formatPrice(Math.round(bestUsd), 'usd')})`;
    ownMap.set(k, {
      key: k,
      brand: p.brand,
      modelId: p.model_id,
      modelName: p.model_name,
      displayName: disp,
      series: (p.series ?? '').trim() || disp,
      romram: p.romram,
      cfgs,
      skuId: defaultSku ?? p.sku_id,
      usd: bestUsd,
      hasDefaultPrice: defaultSku != null,
      label: `${disp}${cfgLabel ? ` · ${cfgLabel}` : ''}${priceTag}`,
    });
  }

  // 并入产品树中 0 价格待上市的我司新品规格，供上市前预配默认呈现
  const industryZh = INDUSTRY_LABELS[industry] ?? DEFAULT_ADMIN_INDUSTRY;
  const zeroEntries = extractZeroPriceTreeEntries({
    products: dimProduct,
    facts: factPriceWeekly,
    treeRows: getCachedAdminTreeRows(),
    industry: industryZh,
  });
  for (const z of zeroEntries) {
    if (!z.own) continue;
    const cfgs: CfgTuple = [z.cfg1, z.cfg2, z.cfg3, z.cfg4, z.cfg5];
    const k = ownSpecKeyOf(z.brand, z.model, cfgs);
    if (ownMap.has(k)) continue;
    const disp = z.marketingName || z.model;
    const cfgLabel = configTextOf(z.config);
    ownMap.set(k, {
      key: k,
      brand: z.brand,
      modelId: `${z.brand}:${z.model}`,
      modelName: z.model,
      displayName: disp,
      series: z.series || disp,
      romram: z.config,
      cfgs,
      skuId: `pre:${z.brand}:${z.model}:${z.config}`,
      usd: null,
      hasDefaultPrice: false,
      label: `${disp}${cfgLabel ? ` · ${cfgLabel}` : ''}（待导入价格）`,
    });
  }

  const ownSpecs = [...ownMap.values()].sort(
    (a, b) =>
      Number(b.usd != null) - Number(a.usd != null) ||
      (b.usd ?? 0) - (a.usd ?? 0) ||
      a.modelName.localeCompare(b.modelName, 'en') ||
      compareRomram(a.romram, b.romram),
  );
  return { ownSpecs, ownByKey: ownMap };
}

/**
 * 按规则计算某国（或 '' 产业默认）某产业的一键初始化默认呈现行（11 列，不含「默认竞品」）：
 *  · 按华为「系列」聚合，取旗舰（最高价）型号的最低价配置；
 *  · 按旗舰价降序排列（组序 1..N）。
 */
export function computeAutoInitPresentation(cc: string, industry: Industry): TableRow[] {
  const { ownSpecs: rawSpecs } = buildScopeCatalog(cc, industry);
  const pricedSpecs = rawSpecs.filter((o) => o.usd != null && o.usd > 0);
  const ownSpecs = pricedSpecs.length > 0 ? pricedSpecs : rawSpecs;
  if (!ownSpecs.length) return [];

  const anyDefaultPriced = ownSpecs.some((o) => o.hasDefaultPrice);
  const candidates = anyDefaultPriced ? ownSpecs.filter((o) => o.hasDefaultPrice) : ownSpecs;

  const bySeries = new Map<string, Map<string, OwnSpecOption[]>>();
  for (const spec of candidates) {
    let byModel = bySeries.get(spec.series);
    if (!byModel) bySeries.set(spec.series, (byModel = new Map()));
    const list = byModel.get(spec.modelId);
    if (list) list.push(spec);
    else byModel.set(spec.modelId, [spec]);
  }

  const pickedGroups: { flagshipUsd: number; spec: OwnSpecOption }[] = [];
  for (const [, byModel] of bySeries) {
    const modelEntries = [...byModel.values()].map((cfgs) => {
      let flagshipUsd = 0;
      for (let i = 0; i < cfgs.length; i += 1) {
        const u = cfgs[i].usd ?? 0;
        if (i === 0 || u > flagshipUsd) flagshipUsd = u;
      }
      return { flagshipUsd, cfgs };
    });
    modelEntries.sort(
      (a, b) => b.flagshipUsd - a.flagshipUsd || a.cfgs[0].modelName.localeCompare(b.cfgs[0].modelName, 'en'),
    );
    const flagship = modelEntries[0];
    const lowestCfg = [...flagship.cfgs].sort(
      (a, b) => (a.usd ?? 0) - (b.usd ?? 0) || compareRomram(a.romram, b.romram),
    )[0];
    pickedGroups.push({ flagshipUsd: flagship.flagshipUsd, spec: lowestCfg });
  }

  pickedGroups.sort(
    (a, b) =>
      b.flagshipUsd - a.flagshipUsd ||
      a.spec.series.localeCompare(b.spec.series, 'en') ||
      a.spec.modelName.localeCompare(b.spec.modelName, 'en'),
  );

  const industryZh = INDUSTRY_LABELS[industry] ?? DEFAULT_ADMIN_INDUSTRY;
  return pickedGroups.map(({ spec }, idx) => ({
    国家编码: cc,
    产业: industryZh,
    组序: String(idx + 1),
    主品牌: spec.brand,
    主型号: spec.modelName,
    主配置1: spec.cfgs[0],
    主配置2: spec.cfgs[1],
    主配置3: spec.cfgs[2],
    主配置4: spec.cfgs[3],
    主配置5: spec.cfgs[4],
    备注: spec.series,
  }));
}

export const DEFAULT_PRES_COLUMNS: string[] = [
  '行ID',
  '国家编码',
  '产业',
  '组序',
  '主品牌',
  '主型号',
  '主配置1',
  '主配置2',
  '主配置3',
  '主配置4',
  '主配置5',
  '备注',
];

function statusTagOf(draft: ReturnType<typeof useDraftRows>, r: TableRow) {
  const k = rowKeyOf(r);
  const res = draft.results.get(k);
  if (res?.status === 'error') return <Tooltip title={res.reasons.join('；')}><StatusTag tone="error">错误</StatusTag></Tooltip>;
  if (k.startsWith('__new_')) return <StatusTag tone="new">新增</StatusTag>;
  if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">待保存</StatusTag>;
  return null;
}

export default function DefaultPresentationPage({
  canEdit = false,
  scopeCountry,
  scopeIndustry,
  onScopeChange,
}: {
  canEdit?: boolean;
  scopeCountry?: string;
  scopeIndustry?: Industry;
  onScopeChange?: (patch: Partial<{ countryCode: string; industry: Industry }>) => void;
}) {
  const { message } = App.useApp();
  const configVersion = useConfigVersion();
  const service = isServiceMode();
  const editable = canEdit && service;

  const [scopeMode, setScopeMode] = useState<'country' | 'industry'>('country');
  const [cc, setCc] = useState<string>(() => {
    const opts = countryOptions();
    if (scopeCountry && opts.some((o) => o.value === scopeCountry)) return scopeCountry;
    return opts[0]?.value ?? 'AE';
  });
  const [industry, setIndustry] = useState<Industry>(() => {
    const opts = countryOptions();
    const firstCc = scopeCountry && opts.some((o) => o.value === scopeCountry) ? scopeCountry : opts[0]?.value ?? 'AE';
    if (scopeIndustry && dimProduct.some((p) => p.is_own && p.industry === scopeIndustry && p.countries.includes(firstCc))) {
      return scopeIndustry;
    }
    return (
      ADMIN_INDUSTRY_ENTRIES.find(([code]) => dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(firstCc)))?.[0] ??
      DEFAULT_ADMIN_INDUSTRY_CODE
    );
  });
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savedRows, setSavedRows] = useState<TableRow[]>([]);

  const reloadDefaultPresRef = useRef<() => Promise<void>>(async () => {});
  const draft = useDraftRows('国家产业默认呈现', {
    rowLabelOf: (r) => `${(r['国家编码'] ?? '').trim() ? countryNameOf(r['国家编码'] ?? '') : '产业默认'} · ${r['产业'] ?? ''} · ${r['主型号'] ?? ''}`,
    onReload: () => reloadDefaultPresRef.current(),
  });
  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('国家产业默认呈现');
      if (seq !== reqIdRef.current) return;
      setSavedRows(r.rows);
      draft.setBase(r.rows, r.tablesVersion);
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setLoadError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  reloadDefaultPresRef.current = load;

  const draftCountRef = useRef(draft.count);
  draftCountRef.current = draft.count;

  useEffect(() => {
    void load();
    return () => {
      reqIdRef.current += 1;
    };
  }, [load]);

  useEffect(() => {
    const onTablesMutated = (): void => {
      if (draftCountRef.current === 0) {
        void load();
      }
    };
    window.addEventListener('lpl:admin-tables-mutated', onTablesMutated);
    return () => window.removeEventListener('lpl:admin-tables-mutated', onTablesMutated);
  }, [load]);

  const targetCc = scopeMode === 'industry' ? '' : cc;
  const scopeLabel = targetCc ? countryNameOf(targetCc) : '产业默认（不带国家）';
  const industryZh = INDUSTRY_LABELS[industry] ?? DEFAULT_ADMIN_INDUSTRY;
  const region = dimRegionOf(cc);
  const countryPath = useMemo(() => (region ? [region.region_code, cc] : [cc]), [region, cc]);

  const [treeRowsEpoch, setTreeRowsEpoch] = useState(0);
  useEffect(() => {
    let alive = true;
    const syncTreeRows = (): void => {
      void ensureAdminTreeRowsLoaded().then(() => {
        if (alive) setTreeRowsEpoch((n) => n + 1);
      });
    };
    syncTreeRows();
    window.addEventListener(CONFIG_CHANGED_EVENT, syncTreeRows);
    window.addEventListener('lpl:admin-tables-mutated', syncTreeRows);
    return () => {
      alive = false;
      window.removeEventListener(CONFIG_CHANGED_EVENT, syncTreeRows);
      window.removeEventListener('lpl:admin-tables-mutated', syncTreeRows);
    };
  }, []);

  const { ownSpecs, ownByKey } = useMemo(
    () => buildScopeCatalog(targetCc, industry),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [targetCc, industry, configVersion, treeRowsEpoch],
  );

  const scopeRows = useMemo(
    () =>
      draft.rows
        .filter((r) => (r['国家编码'] ?? '').trim() === targetCc && (r['产业'] ?? '').trim() === industryZh)
        .sort((a, b) => (Number(a['组序']) || 9999) - (Number(b['组序']) || 9999) || rowKeyOf(a).localeCompare(rowKeyOf(b))),
    [draft.rows, targetCc, industryZh],
  );

  const industryDefaultCount = useMemo(
    () => draft.rows.filter((r) => (r['国家编码'] ?? '').trim() === '' && (r['产业'] ?? '').trim() === industryZh).length,
    [draft.rows, industryZh],
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return scopeRows;
    return scopeRows.filter((r) => {
      const k = rowKeyOf(r);
      if (k.startsWith('__new_') || draft.dirtyKeys.has(k) || draft.results.has(k)) return true;
      const spec = ownByKey.get(ownSpecKeyOfRow(r));
      return (
        (r['主型号'] ?? '').toLowerCase().includes(q) ||
        (spec?.displayName ?? '').toLowerCase().includes(q)
      );
    });
  }, [scopeRows, query, ownByKey, draft.dirtyKeys, draft.results]);

  const confirmDiscardScopeSwitch = (): boolean => {
    if (draft.count <= 0) return true;
    if (!window.confirm(pendingActionText(draft.count, '切换'))) return false;
    draft.discard();
    return true;
  };

  const handleCountryChange = (nextCc: string): void => {
    if (nextCc === cc) return;
    if (!confirmDiscardScopeSwitch()) return;
    setCc(nextCc);
    let nextInd = industry;
    const curSupported = dimProduct.some((p) => p.is_own && p.industry === industry && p.countries.includes(nextCc));
    if (!curSupported) {
      const firstSupported = ADMIN_INDUSTRY_ENTRIES.find(([code]) =>
        dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(nextCc)),
      )?.[0];
      if (firstSupported) {
        nextInd = firstSupported;
        setIndustry(firstSupported);
      }
    }
    onScopeChange?.({ countryCode: nextCc, industry: nextInd });
  };

  useEffect(() => {
    if (scopeMode !== 'country') return;
    const targetCc = scopeCountry && countryOptions().some((o) => o.value === scopeCountry) ? scopeCountry : cc;
    if (targetCc !== cc) setCc(targetCc);
    if (scopeIndustry) {
      const supported = dimProduct.some((p) => p.is_own && p.industry === scopeIndustry && p.countries.includes(targetCc));
      if (supported) {
        setIndustry((prev) => (prev === scopeIndustry ? prev : scopeIndustry));
      } else {
        const fallback = ADMIN_INDUSTRY_ENTRIES.find(([code]) =>
          dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(targetCc)),
        )?.[0];
        if (fallback) setIndustry((prev) => (prev === fallback ? prev : fallback));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeCountry, scopeIndustry, scopeMode]);

  const handleMove = (indexInScope: number, delta: -1 | 1): void => {
    const targetIdx = indexInScope + delta;
    if (targetIdx < 0 || targetIdx >= scopeRows.length) return;
    const pickedRow = scopeRows[indexInScope];
    const isPinnedUnmatched = (r: TableRow): boolean => {
      const k = rowKeyOf(r);
      return !k.startsWith('__new_') && !draft.dirtyKeys.has(k) && !ownByKey.has(ownSpecKeyOfRow(r));
    };
    if (isPinnedUnmatched(pickedRow)) {
      message.warning('该行主品当前暂无现价，直接调序会导致保存校验被拒；请先更换为有价规格或删除该行');
      return;
    }

    const reorderedScope = [...scopeRows];
    const [picked] = reorderedScope.splice(indexInScope, 1);
    reorderedScope.splice(targetIdx, 0, picked);

    const pinnedIndices: { idx: number; sortVal: number }[] = [];
    reorderedScope.forEach((r, idx) => {
      if (isPinnedUnmatched(r)) {
        const sv = Number(r['组序']);
        pinnedIndices.push({ idx, sortVal: Number.isInteger(sv) && sv > 0 ? sv : idx + 1 });
      }
    });
    for (const p of pinnedIndices) {
      const prevPinned = [...pinnedIndices].reverse().find((x) => x.idx < p.idx);
      const minStart = prevPinned ? prevPinned.sortVal + 1 : 1;
      let movableBetween = 0;
      for (let i = prevPinned ? prevPinned.idx + 1 : 0; i < p.idx; i += 1) {
        if (!isPinnedUnmatched(reorderedScope[i])) movableBetween += 1;
      }
      if (movableBetween > 0 && minStart + movableBetween - 1 >= p.sortVal) {
        message.warning('相邻历史行主品当前暂无现价且占据前序组序，请先将该无价行更换为有价规格或删除后再上移');
        return;
      }
    }

    const assignedSort = new Array<number>(reorderedScope.length);
    let cursor = 1;
    for (let i = 0; i < reorderedScope.length; i += 1) {
      const r = reorderedScope[i];
      if (isPinnedUnmatched(r)) {
        const sv = Number(r['组序']);
        const fixed = Number.isInteger(sv) && sv > 0 ? sv : cursor;
        assignedSort[i] = fixed;
        cursor = Math.max(cursor, fixed + 1);
      } else {
        assignedSort[i] = cursor;
        cursor += 1;
      }
    }

    const updatedByKey = new Map<string, TableRow>();
    const changedKeys: string[] = [];
    reorderedScope.forEach((r, idx) => {
      if (isPinnedUnmatched(r)) return;
      const nextSort = String(assignedSort[idx]);
      const k = rowKeyOf(r);
      if ((r['组序'] ?? '') !== nextSort) {
        updatedByKey.set(k, { ...r, 组序: nextSort });
        changedKeys.push(k);
      }
    });
    if (!changedKeys.length) return;
    const nextAll = draft.rows.map((r) => updatedByKey.get(rowKeyOf(r)) ?? r);
    draft.reorder(nextAll, changedKeys);
  };

  const exportFiltered = useCallback(
    (format: 'xlsx' | 'csv'): void => {
      const q = query.trim().toLowerCase();
      const rows = savedRows
        .filter((r) => (r['国家编码'] ?? '').trim() === targetCc && (r['产业'] ?? '').trim() === industryZh)
        .filter((r) => {
          if (!q) return true;
          const spec = ownByKey.get(ownSpecKeyOfRow(r));
          return (r['主型号'] ?? '').toLowerCase().includes(q) || (spec?.displayName ?? '').toLowerCase().includes(q);
        })
        .sort((a, b) => (Number(a['组序']) || 9999) - (Number(b['组序']) || 9999) || rowKeyOf(a).localeCompare(rowKeyOf(b)));
      const stamp = localStamp().slice(0, 10);
      const scopeTag = targetCc || '产业默认';
      const fileBase = `国家产业默认呈现-${scopeTag}-${industryZh}-${stamp}`;
      if (format === 'xlsx') {
        downloadXlsx(
          [{ name: '国家产业默认呈现', rows: [DEFAULT_PRES_COLUMNS, ...rows.map((r) => DEFAULT_PRES_COLUMNS.map((c) => r[c] ?? ''))] }],
          `${fileBase}.xlsx`,
        );
      } else {
        saveBlob(rowsToCsv(DEFAULT_PRES_COLUMNS, rows, { excelSafe: true }), `${fileBase}.csv`);
      }
    },
    [savedRows, targetCc, industryZh, query, ownByKey],
  );

  const handleAddRow = (): void => {
    const nextSort = scopeRows.reduce((mx, r) => Math.max(mx, Number(r['组序']) || 0), 0) + 1;
    const usedKeys = new Set(scopeRows.map(ownSpecKeyOfRow));
    const candidate = ownSpecs.find((o) => !usedKeys.has(o.key)) ?? ownSpecs[0];
    if (candidate) {
      draft.add({
        国家编码: targetCc,
        产业: industryZh,
        组序: String(nextSort),
        主品牌: candidate.brand,
        主型号: candidate.modelName,
        主配置1: candidate.cfgs[0],
        主配置2: candidate.cfgs[1],
        主配置3: candidate.cfgs[2],
        主配置4: candidate.cfgs[3],
        主配置5: candidate.cfgs[4],
        备注: candidate.series,
      });
    } else {
      draft.add({
        国家编码: targetCc,
        产业: industryZh,
        组序: String(nextSort),
        主品牌: ownBrand(),
        主型号: '',
        主配置1: '',
        主配置2: '',
        主配置3: '',
        主配置4: '',
        主配置5: '',
        备注: '',
      });
    }
    if (query.trim()) setQuery('');
  };

  const handleAutoInit = (): void => {
    const generated = computeAutoInitPresentation(targetCc, industry);
    if (!generated.length) {
      message.info(`${scopeLabel} · ${industryZh} 下暂无有价的我司型号`);
      return;
    }
    const existingBySpec = new Map<string, TableRow>();
    for (const r of scopeRows) {
      const k = ownSpecKeyOfRow(r);
      if (!existingBySpec.has(k)) existingBySpec.set(k, r);
    }
    const keptExistingKeys = new Set<string>();
    for (const g of generated) {
      const k = ownSpecKeyOfRow(g);
      const hit = existingBySpec.get(k);
      if (hit) {
        const rk = rowKeyOf(hit);
        keptExistingKeys.add(rk);
        draft.edit(rk, {
          组序: g['组序'],
          备注: g['备注'],
        });
      } else {
        draft.add(g);
      }
    }
    for (const r of scopeRows) {
      const rk = rowKeyOf(r);
      if (!keptExistingKeys.has(rk)) draft.remove(rk);
    }
    if (query.trim()) setQuery('');
    message.success(`已按规则生成 ${generated.length} 组默认呈现，确认后点击保存生效`);
  };

  const handleChangeOwn = (r: TableRow, nextKey: string): void => {
    const spec = ownByKey.get(nextKey);
    if (!spec) return;
    const oldSpec = ownByKey.get(ownSpecKeyOfRow(r));
    const curNote = (r['备注'] ?? '').trim();
    const shouldSyncNote = !curNote || (oldSpec != null && curNote === oldSpec.series);
    draft.edit(rowKeyOf(r), {
      主品牌: spec.brand,
      主型号: spec.modelName,
      主配置1: spec.cfgs[0],
      主配置2: spec.cfgs[1],
      主配置3: spec.cfgs[2],
      主配置4: spec.cfgs[3],
      主配置5: spec.cfgs[4],
      ...(shouldSyncNote ? { 备注: spec.series } : {}),
    });
  };

  const onSave = async (): Promise<void> => {
    const res = await draft.save(`管理台-国家产业默认呈现（${draft.count} 处）`);
    if (res.ok) {
      const refreshed = res.refreshed;
      const tail = refreshed ? (refreshed.ok ? '；看板默认呈现已实时刷新' : refreshNote(refreshed)) : '';
      const text = `已保存，备份编号 ${res.backupId ?? '—'}${tail}`;
      if (refreshed && !refreshed.ok) message.warning(text);
      else message.success(text);
      await load();
    }
  };

  const onImported = async (): Promise<void> => {
    await load();
  };

  const ownSelectOptions = useMemo(
    () => ownSpecs.map((o) => ({ value: o.key, label: o.label })),
    [ownSpecs],
  );

  const previewAutoCompetitors = useCallback(
    (r: TableRow): string => {
      const spec = ownByKey.get(ownSpecKeyOfRow(r));
      if (!spec) return targetCc ? '主品暂无现价' : '按目标国家对比品牌顺位前二自动带出';
      if (!targetCc) {
        const order = brandOrderFor(null, industry);
        return order.length
          ? `随国家对标自动带出（产业顺位：${order.slice(0, 2).map((b) => brandLabelOf(b)).join('、')}）`
          : '随目标国家对标矩阵前二品牌自动带出';
      }
      const order = brandOrderFor(targetCc, industry);
      const rank = brandRankOf(order);
      const autos = defaultAutoComparesFor({ modelId: spec.modelId, romram: spec.romram, skuIds: [spec.skuId] }, targetCc, industry);
      if (autos.length > 0) {
        const skuById = new Map(dimProduct.map((p) => [p.sku_id, p]));
        return [...autos]
          .sort((a, b) => {
            const ba = skuById.get(a.skuIds[0])?.brand ?? '';
            const bb = skuById.get(b.skuIds[0])?.brand ?? '';
            return rank(ba) - rank(bb);
          })
          .map((a) => {
            const p = skuById.get(a.skuIds[0]);
            const brand = p ? brandLabelOf(p.brand) : '';
            const cfg = configTextOf(a.romram);
            return `${brand ? `${brand} ` : ''}${modelNameOf(a.modelId)}${cfg ? ` · ${cfg}` : ''}`;
          })
          .join('、');
      }
      return '对标表暂无匹配（前台不预填竞品）';
    },
    [ownByKey, targetCc, industry],
  );

  const showStatusCol = draft.count > 0 || draft.results.size > 0;
  const sortEditable = editable && !query.trim();
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);

  useEffect(() => {
    const valid = new Set(shown.map(rowKeyOf));
    setSelectedRowKeys((prev) => prev.filter((k) => valid.has(k)));
  }, [shown]);

  const handleBatchDelete = (): void => {
    if (!selectedRowKeys.length) return;
    const delSet = new Set(selectedRowKeys);
    for (const k of delSet) draft.remove(k);
    const remaining = scopeRows.filter((r) => !delSet.has(rowKeyOf(r)));
    remaining.forEach((r, idx) => {
      const targetOrder = String(idx + 1);
      if ((r['组序'] ?? '').trim() !== targetOrder) {
        draft.edit(rowKeyOf(r), { 组序: targetOrder });
      }
    });
    message.success(`已暂存删除 ${delSet.size} 组默认呈现，点击上方「保存」统一生效`);
    setSelectedRowKeys([]);
  };

  return (
    <AdminProvider>
      <div className="lpl-admin-page" data-testid="default-presentation-page">
        <AdminPageHeader
          title="国家产业默认呈现"
          meta={`${scopeLabel} · ${industryZh} · 共 ${formatInt(scopeRows.length)} 组`}
          extra={
            <Space size={space.xs} wrap>
              {editable && selectedRowKeys.length > 0 && (
                <Button
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  data-testid="defaults-batch-delete-btn"
                  onClick={handleBatchDelete}
                >
                  批量删除（{formatInt(selectedRowKeys.length)}）
                </Button>
              )}
              {editable && (
                <>
                  <Button
                    size="small"
                    icon={<ThunderboltOutlined />}
                    data-testid="defaults-auto-init-btn"
                    onClick={handleAutoInit}
                  >
                    {targetCc ? '按规则一键初始化本国本产业' : '按规则一键初始化产业默认'}
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    data-testid="defaults-add-group-btn"
                    onClick={handleAddRow}
                  >
                    + 添加默认组
                  </Button>
                </>
              )}
              <TableQuickIO
                table="国家产业默认呈现"
                canEdit={editable}
                unsavedCount={draft.count}
                filteredQuery={{ filters: { 国家编码: targetCc, 产业: industryZh } }}
                onExportFiltered={exportFiltered}
                onImported={onImported}
              />
            </Space>
          }
        />

        <AdminFilterBar>
          <Segmented
            size="small"
            aria-label="配置级别"
            data-testid="defaults-scope-mode"
            value={scopeMode}
            onChange={(v) => {
              const nextMode = v as 'country' | 'industry';
              if (nextMode === scopeMode) return;
              if (!confirmDiscardScopeSwitch()) return;
              setScopeMode(nextMode);
            }}
            options={[
              { label: '按国家配置', value: 'country' },
              { label: '产业默认（不带国家）', value: 'industry' },
            ]}
          />
          {scopeMode === 'country' && (
            <span style={{ width: 134 }} data-testid="defaults-country-box">
              <RegionCountrySelect
                size="small"
                ariaLabel="国家"
                value={countryPath}
                placeholder="选择国家"
                onChange={(path) => {
                  const code = path[path.length - 1];
                  if (typeof code === 'string') handleCountryChange(code);
                }}
              />
            </span>
          )}
          <Segmented
            size="small"
            aria-label="产业"
            data-testid="defaults-industry-switch"
            value={industry}
            onChange={(v) => {
              const nextInd = v as Industry;
              if (nextInd === industry) return;
              if (!confirmDiscardScopeSwitch()) return;
              setIndustry(nextInd);
              onScopeChange?.({ industry: nextInd });
            }}
            options={ADMIN_INDUSTRY_ENTRIES.map(([code, label]) => ({
              label,
              value: code,
              disabled: scopeMode === 'country' && !dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(cc)),
            }))}
          />
          <Input
            allowClear
            size="small"
            aria-label="搜索默认组"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索型号"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ width: 196 }}
          />
          <span style={{ flex: 1 }} />
          {!editable && <StatusTag tone="neutral">只读查看</StatusTag>}
        </AdminFilterBar>

        <div className="lpl-admin-content-pad">
          {editable && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
          {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
          {loadError && <Alert type="error" showIcon message={`国家产业默认呈现读取失败：${loadError}`} style={{ marginBottom: space.md }} />}
          {scopeMode === 'country' && scopeRows.length === 0 && industryDefaultCount > 0 && (
            <Alert
              type="info"
              showIcon
              data-testid="defaults-industry-fallback-notice"
              message={`${countryNameOf(cc)} · ${industryZh} 暂无国家专属配置，前台将自动沿用「产业默认（不带国家）」的 ${formatInt(industryDefaultCount)} 组默认呈现`}
              style={{ marginBottom: space.md }}
            />
          )}

          <Table<TableRow>
            className="lpl-admin-table"
            size="small"
            loading={loading}
            rowKey={rowKeyOf}
            dataSource={shown}
            rowSelection={
              editable
                ? {
                    selectedRowKeys,
                    onChange: (keys) => setSelectedRowKeys(keys.map(String)),
                  }
                : undefined
            }
            pagination={false}
            scroll={{ x: showStatusCol ? 980 : 908 }}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`${scopeLabel} · ${industryZh} 暂无默认呈现配置`} /> }}
            rowClassName={(r) =>
              draft.results.get(rowKeyOf(r))?.status === 'error'
                ? errorRowClass
                : draft.dirtyKeys.has(rowKeyOf(r))
                  ? dirtyRowClass
                  : ''
            }
            columns={[
              {
                title: '组序',
                dataIndex: '组序',
                width: 96,
                render: (v: string, r: TableRow) => {
                  const scopeIdx = scopeRows.findIndex((x) => rowKeyOf(x) === rowKeyOf(r));
                  return (
                    <Space size={4} align="center">
                      <span className="tnum" style={{ minWidth: 18, display: 'inline-block', fontWeight: 600, color: color.ink }}>
                        {v || '—'}
                      </span>
                      {editable && (
                        <>
                          <Button
                            size="small"
                            type="text"
                            icon={<ArrowUpOutlined />}
                            aria-label="上移"
                            disabled={!sortEditable || scopeIdx <= 0}
                            onClick={() => handleMove(scopeIdx, -1)}
                          />
                          <Button
                            size="small"
                            type="text"
                            icon={<ArrowDownOutlined />}
                            aria-label="下移"
                            disabled={!sortEditable || scopeIdx < 0 || scopeIdx >= scopeRows.length - 1}
                            onClick={() => handleMove(scopeIdx, 1)}
                          />
                        </>
                      )}
                    </Space>
                  );
                },
              },
              {
                title: '系列',
                key: 'series',
                width: 140,
                ellipsis: true,
                render: (_: unknown, r: TableRow) => {
                  const spec = ownByKey.get(ownSpecKeyOfRow(r));
                  const text = spec?.series || (r['备注'] ?? '').trim() || '—';
                  return <span style={{ color: text === '—' ? color.mute : color.body }}>{text}</span>;
                },
              },
              {
                title: '主品型号与配置',
                key: 'own',
                width: 280,
                render: (_: unknown, r: TableRow) => {
                  const curKey = ownSpecKeyOfRow(r);
                  const matched = ownByKey.get(curKey);
                  const fallbackLabel = (() => {
                    const m = (r['主型号'] ?? '').trim();
                    const cfg = cfgSlashText(cfgTupleOfRow(r, '主'));
                    return m ? `${m}${cfg ? ` · ${cfg}` : ''}` : '未选主品';
                  })();
                  if (!editable) {
                    return <span style={{ fontWeight: 500, color: matched ? color.ink : color.mute }}>{matched?.label ?? fallbackLabel}</span>;
                  }
                  const opts =
                    curKey && !matched && (r['主型号'] ?? '').trim()
                      ? [{ value: curKey, label: `${fallbackLabel}（暂无现价）` }, ...ownSelectOptions]
                      : ownSelectOptions;
                  return (
                    <Select
                      size="small"
                      popupMatchSelectWidth={false}
                      showSearch
                      optionFilterProp="label"
                      aria-label="主品型号与配置"
                      placeholder="选择主品型号与配置"
                      value={(r['主型号'] ?? '').trim() ? curKey : undefined}
                      options={opts}
                      style={{ width: '100%' }}
                      onChange={(val) => handleChangeOwn(r, val)}
                    />
                  );
                },
              },
              {
                title: '自动带出竞品（前二品牌）',
                key: 'autoCompetitors',
                width: 280,
                ellipsis: true,
                render: (_: unknown, r: TableRow) => {
                  const txt = previewAutoCompetitors(r);
                  return (
                    <span style={{ fontSize: adminFont.note, color: color.body }} title={txt} data-testid="defaults-auto-competitors">
                      {txt}
                    </span>
                  );
                },
              },
              {
                title: '备注',
                dataIndex: '备注',
                width: 140,
                render: (v: string, r: TableRow) => (
                  <ReadOnlyEditCell
                    value={v ?? ''}
                    canEdit={editable}
                    ariaLabel="备注"
                    placeholder="备注"
                    emptyText="—"
                    initialEditing={rowKeyOf(r).startsWith('__new_')}
                    onChange={(next) => draft.edit(rowKeyOf(r), { 备注: next })}
                  />
                ),
              },
              ...(showStatusCol ? [{ title: '状态', key: 'st', width: 72, render: (_: unknown, r: TableRow) => statusTagOf(draft, r) }] : []),
              ...(editable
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
                          onClick={() => draft.remove(rowKeyOf(r))}
                        />
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </div>
      </div>
    </AdminProvider>
  );
}
