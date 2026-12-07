// ============================================================
// 数据管理台 · 国家产业默认呈现（2026-12-07 新增）：
//  · 按「地区部 → 国家」+「产业」维护前台默认呈现的多系列产品组顺序、主品型号与配置、默认竞品（前二品牌）。
//  · 支持「按规则一键初始化本国本产业」：各华为系列旗舰最高价型号的最低价配置 + 对标矩阵/对比品牌顺序前二品牌。
//  · 保存经 useDraftRows + DirtyBar 原子写回「国家产业默认呈现」并刷新前端数据包（CONFIG_CHANGED_EVENT）。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Empty, Input, Segmented, Select, Space, Table, Tooltip } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, SearchOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { dimProduct, dimRegion } from '../../data';
import { apiErrorText, fetchAllRows, refreshNote, type TableRow } from '../../data/adminApi';
import { isServiceMode } from '../../data/serviceMode';
import { mostDataColorSku } from '../../dataModel/aggregate';
import { brandOrderFor, brandRankOf } from '../../dataModel/brandOrder';
import { productDisplayName } from '../../dataModel/displayName';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import { currentPricesByGroup, groupKeyOf } from '../../dataModel/tierPrice';
import type { DimProduct, Industry } from '../../dataModel/types';
import { groupsFromBenchmark, useConfigVersion } from '../../state/benchmark';
import { brandLabelOf } from '../../components/BrandMark';
import RegionCountrySelect from '../../components/FilterBar/RegionCountrySelect';
import { compareRomram, configTextOf, modelIdOf, ownBrand } from '../../components/ProductCascader/tree';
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
} from './adminUi';
import TableQuickIO from './TableQuickIO';
import { rowKeyOf, useDraftRows } from './useDraftRows';

const dimRegionOf = (cc: string): (typeof dimRegion)[number] | undefined =>
  dimRegion.find((r) => r.country_code === cc);

/** 型号 × 配置的四段配置元组（与系统表 主配置1..4 一致） */
type CfgTuple = [string, string, string, string];

const cfgTupleOfProduct = (p: DimProduct): CfgTuple => [
  (p.cat1 ?? '').trim(),
  (p.cat2 ?? '').trim(),
  (p.cat3 ?? '').trim(),
  '',
];

const cfgTupleOfRow = (r: TableRow, prefix: '主' | '' = '主'): CfgTuple => [
  (r[`${prefix}配置1`] ?? '').trim(),
  (r[`${prefix}配置2`] ?? '').trim(),
  (r[`${prefix}配置3`] ?? '').trim(),
  (r[`${prefix}配置4`] ?? '').trim(),
];

export const cfgSlashText = (cfgs: readonly string[]): string =>
  cfgs.map((x) => x.trim()).filter(Boolean).join(' / ');

/** 我司规格选项编码：BRAND\u001fMODEL\u001fCFG1\u001fCFG2\u001fCFG3\u001fCFG4 */
export const ownSpecKeyOf = (brand: string, model: string, cfgs: readonly string[]): string =>
  [brand.trim(), model.trim(), (cfgs[0] ?? '').trim(), (cfgs[1] ?? '').trim(), (cfgs[2] ?? '').trim(), (cfgs[3] ?? '').trim()].join('\u001f');

export const ownSpecKeyOfRow = (r: TableRow): string =>
  ownSpecKeyOf(r['主品牌'] ?? '', r['主型号'] ?? '', cfgTupleOfRow(r, '主'));

/** 默认竞品单项编码：BRAND|MODEL|CFG（与服务端 validate.py 一致） */
export const encodeCompItem = (brand: string, model: string, cfgs: readonly string[]): string =>
  `${brand.trim()}|${model.trim()}|${cfgSlashText(cfgs)}`;

/** 解析「默认竞品」列为标准项数组（忽略空项，保留顺序去重） */
export const decodeCompItems = (raw: string | undefined): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const seg of (raw ?? '').split(';')) {
    const item = seg.trim();
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
};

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

interface CompSpecOption {
  value: string;
  brand: string;
  modelId: string;
  modelName: string;
  displayName: string;
  romram: string;
  cfgs: CfgTuple;
  usd: number | null;
  label: string;
}

function buildScopeCatalog(cc: string, industry: Industry): {
  ownSpecs: OwnSpecOption[];
  ownByKey: Map<string, OwnSpecOption>;
  compSpecs: CompSpecOption[];
  compByValue: Map<string, CompSpecOption>;
} {
  const priceIndex = currentPricesByGroup(industry, cc);
  const ownMap = new Map<string, OwnSpecOption>();
  const compMap = new Map<string, CompSpecOption>();

  for (const p of dimProduct) {
    if (p.industry !== industry || !p.countries.includes(cc)) continue;
    const cfgs = cfgTupleOfProduct(p);
    const priceEntry = priceIndex.get(groupKeyOf(p.model_id, p.romram));
    const usd = priceEntry?.price.usd ?? null;
    if (usd == null || usd <= 0) continue;

    const disp = productDisplayName(p);
    const cfgLabel = configTextOf(p.romram);
    const priceTag = ` (${formatPrice(Math.round(usd), 'usd')})`;

    if (p.is_own) {
      const k = ownSpecKeyOf(p.brand, p.model_name, cfgs);
      if (ownMap.has(k)) continue;
      const defaultSku = mostDataColorSku(p.model_id, p.romram, cc);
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
        usd,
        hasDefaultPrice: defaultSku != null,
        label: `${disp}${cfgLabel ? ` · ${cfgLabel}` : ''}${priceTag}`,
      });
    } else {
      const val = encodeCompItem(p.brand, p.model_name, cfgs);
      if (compMap.has(val)) continue;
      compMap.set(val, {
        value: val,
        brand: p.brand,
        modelId: p.model_id,
        modelName: p.model_name,
        displayName: disp,
        romram: p.romram,
        cfgs,
        usd,
        label: `${brandLabelOf(p.brand)} ${disp}${cfgLabel ? ` · ${cfgLabel}` : ''}${priceTag}`,
      });
    }
  }

  const order = brandOrderFor(cc, industry);
  const rank = brandRankOf(order);
  const ownSpecs = [...ownMap.values()].sort(
    (a, b) => (b.usd ?? 0) - (a.usd ?? 0) || a.modelName.localeCompare(b.modelName, 'en') || compareRomram(a.romram, b.romram),
  );
  const compSpecs = [...compMap.values()].sort(
    (a, b) =>
      rank(a.brand) - rank(b.brand) ||
      a.brand.localeCompare(b.brand, 'en') ||
      (b.usd ?? 0) - (a.usd ?? 0) ||
      a.modelName.localeCompare(b.modelName, 'en') ||
      compareRomram(a.romram, b.romram),
  );

  return { ownSpecs, ownByKey: ownMap, compSpecs, compByValue: compMap };
}

/** 为某我司规格挑选默认竞品（最多 2 个，按对比品牌顺序优先、每品牌至多 1 款）：
 *  1) 优先从对标矩阵（dimBenchmark）匹配；2) 矩阵空时按前二品牌最接近价格兜底 */
function defaultCompetitorsForOwn(
  own: OwnSpecOption,
  cc: string,
  industry: Industry,
  compSpecs: readonly CompSpecOption[],
): string[] {
  const order = brandOrderFor(cc, industry);
  const rank = brandRankOf(order);
  const compByModelCfg = new Map<string, CompSpecOption>();
  for (const c of compSpecs) {
    compByModelCfg.set(`${c.modelId}|${c.romram.replace(/\s+/g, '')}`, c);
  }

  const bmSels = groupsFromBenchmark([{ modelId: own.modelId, romram: own.romram, skuIds: [own.skuId] }], cc);
  const bmCands = bmSels
    .map((s) => compByModelCfg.get(`${s.modelId}|${s.romram.replace(/\s+/g, '')}`))
    .filter((c): c is CompSpecOption => c != null);

  if (bmCands.length > 0) {
    const sorted = [...bmCands].sort(
      (a, b) => rank(a.brand) - rank(b.brand) || a.brand.localeCompare(b.brand, 'en'),
    );
    const out: string[] = [];
    const seenBrand = new Set<string>();
    for (const c of sorted) {
      if (seenBrand.has(c.brand)) continue;
      seenBrand.add(c.brand);
      out.push(c.value);
      if (out.length >= 2) break;
    }
    return out;
  }

  if (own.usd == null || compSpecs.length === 0) return [];
  const targetBrands = order.length > 0 ? order : [...new Set(compSpecs.map((c) => c.brand))].sort((a, b) => a.localeCompare(b, 'en'));
  const out: string[] = [];
  for (const b of targetBrands) {
    const pool = compSpecs.filter((c) => c.brand === b && c.usd != null);
    if (!pool.length) continue;
    const closest = [...pool].sort(
      (a, c) => Math.abs((a.usd ?? 0) - own.usd!) - Math.abs((c.usd ?? 0) - own.usd!) || a.modelName.localeCompare(c.modelName, 'en'),
    )[0];
    out.push(closest.value);
    if (out.length >= 2) break;
  }
  return out;
}

/**
 * 按规则计算某国某产业的一键初始化默认呈现行：
 *  · 按华为「系列」聚合，取旗舰（最高价）型号的最低价配置；
 *  · 按旗舰价降序排列（组序 1..N）；
 *  · 竞品取对标矩阵（或同品牌序最接近价）前 2 品牌。
 */
export function computeAutoInitPresentation(cc: string, industry: Industry): TableRow[] {
  const { ownSpecs, compSpecs } = buildScopeCatalog(cc, industry);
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
    const modelEntries = [...byModel.values()].map((cfgs) => ({
      flagshipUsd: Math.max(...cfgs.map((c) => c.usd ?? 0)),
      cfgs,
    }));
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
  return pickedGroups.map(({ spec }, idx) => {
    const comps = defaultCompetitorsForOwn(spec, cc, industry, compSpecs);
    return {
      国家编码: cc,
      产业: industryZh,
      组序: String(idx + 1),
      主品牌: spec.brand,
      主型号: spec.modelName,
      主配置1: spec.cfgs[0],
      主配置2: spec.cfgs[1],
      主配置3: spec.cfgs[2],
      主配置4: spec.cfgs[3],
      默认竞品: comps.join(';'),
      备注: spec.series,
    };
  });
}

function statusTagOf(draft: ReturnType<typeof useDraftRows>, r: TableRow) {
  const k = rowKeyOf(r);
  const res = draft.results.get(k);
  if (res?.status === 'error') return <Tooltip title={res.reasons.join('；')}><StatusTag tone="error">错误</StatusTag></Tooltip>;
  if (k.startsWith('__new_')) return <StatusTag tone="new">新增</StatusTag>;
  if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">未保存</StatusTag>;
  return null;
}

export default function DefaultPresentationPage({ canEdit = false }: { canEdit?: boolean }) {
  const { message } = App.useApp();
  const configVersion = useConfigVersion();
  const service = isServiceMode();
  const editable = canEdit && service;

  const [cc, setCc] = useState<string>(() => countryOptions()[0]?.value ?? 'AE');
  const [industry, setIndustry] = useState<Industry>(() => {
    const firstCc = countryOptions()[0]?.value ?? 'AE';
    return (
      ADMIN_INDUSTRY_ENTRIES.find(([code]) => dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(firstCc)))?.[0] ??
      DEFAULT_ADMIN_INDUSTRY_CODE
    );
  });
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const draft = useDraftRows('国家产业默认呈现', {
    rowLabelOf: (r) => `${countryNameOf(r['国家编码'] ?? '')} · ${r['产业'] ?? ''} · ${r['主型号'] ?? ''}`,
  });
  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('国家产业默认呈现');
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

  const industryZh = INDUSTRY_LABELS[industry] ?? DEFAULT_ADMIN_INDUSTRY;
  const region = dimRegionOf(cc);
  const countryPath = useMemo(() => (region ? [region.region_code, cc] : [cc]), [region, cc]);

  const { ownSpecs, ownByKey, compSpecs, compByValue } = useMemo(
    () => buildScopeCatalog(cc, industry),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cc, industry, configVersion],
  );

  // 当前国家 × 产业按「组序」升序排列的默认呈现行
  const scopeRows = useMemo(
    () =>
      draft.rows
        .filter((r) => (r['国家编码'] ?? '').trim() === cc && (r['产业'] ?? '').trim() === industryZh)
        .sort((a, b) => (Number(a['组序']) || 9999) - (Number(b['组序']) || 9999) || rowKeyOf(a).localeCompare(rowKeyOf(b))),
    [draft.rows, cc, industryZh],
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return scopeRows;
    return scopeRows.filter((r) => {
      const spec = ownByKey.get(ownSpecKeyOfRow(r));
      return (
        (r['主型号'] ?? '').toLowerCase().includes(q) ||
        (spec?.displayName ?? '').toLowerCase().includes(q) ||
        (spec?.series ?? '').toLowerCase().includes(q) ||
        (r['默认竞品'] ?? '').toLowerCase().includes(q) ||
        (r['备注'] ?? '').toLowerCase().includes(q)
      );
    });
  }, [scopeRows, query, ownByKey]);

  const handleCountryChange = (nextCc: string): void => {
    setCc(nextCc);
    const curSupported = dimProduct.some((p) => p.is_own && p.industry === industry && p.countries.includes(nextCc));
    if (!curSupported) {
      const firstSupported = ADMIN_INDUSTRY_ENTRIES.find(([code]) =>
        dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(nextCc)),
      )?.[0];
      if (firstSupported) setIndustry(firstSupported);
    }
  };

  const handleMove = (indexInScope: number, delta: -1 | 1): void => {
    const targetIdx = indexInScope + delta;
    if (targetIdx < 0 || targetIdx >= scopeRows.length) return;
    const reorderedScope = [...scopeRows];
    const [picked] = reorderedScope.splice(indexInScope, 1);
    reorderedScope.splice(targetIdx, 0, picked);

    const updatedByKey = new Map<string, TableRow>();
    const changedKeys: string[] = [];
    reorderedScope.forEach((r, idx) => {
      const nextSort = String(idx + 1);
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

  const handleAddRow = (): void => {
    const nextSort = scopeRows.reduce((mx, r) => Math.max(mx, Number(r['组序']) || 0), 0) + 1;
    const usedKeys = new Set(scopeRows.map(ownSpecKeyOfRow));
    const candidate = ownSpecs.find((o) => !usedKeys.has(o.key)) ?? ownSpecs[0];
    if (candidate) {
      const comps = defaultCompetitorsForOwn(candidate, cc, industry, compSpecs);
      draft.add({
        国家编码: cc,
        产业: industryZh,
        组序: String(nextSort),
        主品牌: candidate.brand,
        主型号: candidate.modelName,
        主配置1: candidate.cfgs[0],
        主配置2: candidate.cfgs[1],
        主配置3: candidate.cfgs[2],
        主配置4: candidate.cfgs[3],
        默认竞品: comps.join(';'),
        备注: candidate.series,
      });
    } else {
      draft.add({
        国家编码: cc,
        产业: industryZh,
        组序: String(nextSort),
        主品牌: ownBrand(),
        主型号: '',
        主配置1: '',
        主配置2: '',
        主配置3: '',
        主配置4: '',
        默认竞品: '',
        备注: '',
      });
    }
    if (query.trim()) setQuery('');
  };

  const handleAutoInit = (): void => {
    const generated = computeAutoInitPresentation(cc, industry);
    if (!generated.length) {
      message.info(`${countryNameOf(cc)} · ${industryZh} 下暂无有价的我司型号`);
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
          默认竞品: g['默认竞品'],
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
      ...(shouldSyncNote ? { 备注: spec.series } : {}),
    });
  };

  const handleChangeComps = (r: TableRow, vals: string[]): void => {
    draft.edit(rowKeyOf(r), { 默认竞品: vals.slice(0, 2).join(';') });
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
    if (draft.count > 0 && !window.confirm(`有 ${draft.count} 处未保存的修改，导入刷新后将丢失。确定刷新？`)) return;
    await load();
  };

  const ownSelectOptions = useMemo(
    () => ownSpecs.map((o) => ({ value: o.key, label: o.label })),
    [ownSpecs],
  );
  const compSelectOptions = useMemo(
    () => compSpecs.map((c) => ({ value: c.value, label: c.label })),
    [compSpecs],
  );

  const showStatusCol = draft.count > 0 || draft.results.size > 0;
  const sortEditable = editable && !query.trim();

  return (
    <AdminProvider>
      <div className="lpl-admin-page" data-testid="default-presentation-page">
        <AdminPageHeader
          title="国家产业默认呈现"
          meta={`${countryNameOf(cc)} · ${industryZh} · 共 ${formatInt(scopeRows.length)} 组`}
          extra={
            <Space size={space.xs} wrap>
              {editable && (
                <>
                  <Button
                    size="small"
                    icon={<ThunderboltOutlined />}
                    data-testid="defaults-auto-init-btn"
                    onClick={handleAutoInit}
                  >
                    按规则一键初始化本国本产业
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
                filteredQuery={{ filters: { 国家编码: cc, 产业: industryZh } }}
                onImported={onImported}
              />
            </Space>
          }
        />

        <AdminFilterBar>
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
          <Segmented
            size="small"
            aria-label="产业"
            data-testid="defaults-industry-switch"
            value={industry}
            onChange={(v) => setIndustry(v as Industry)}
            options={ADMIN_INDUSTRY_ENTRIES.map(([code, label]) => ({
              label,
              value: code,
              disabled: !dimProduct.some((p) => p.is_own && p.industry === code && p.countries.includes(cc)),
            }))}
          />
          <Input
            allowClear
            size="small"
            aria-label="搜索默认组"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索系列 / 型号 / 竞品 / 备注"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ width: 200 }}
          />
          <span style={{ flex: 1 }} />
          {!editable && <StatusTag tone="neutral">只读查看</StatusTag>}
        </AdminFilterBar>

        <div className="lpl-admin-content-pad">
          {editable && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
          {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
          {loadError && <Alert type="error" showIcon message={`国家产业默认呈现读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

          <Table<TableRow>
            className="lpl-admin-table"
            size="small"
            loading={loading}
            rowKey={rowKeyOf}
            dataSource={shown}
            pagination={false}
            scroll={{ x: showStatusCol ? 1020 : 948 }}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`${countryNameOf(cc)} · ${industryZh} 暂无默认呈现配置`} /> }}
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
                title: '默认竞品（前二品牌）',
                dataIndex: '默认竞品',
                width: 340,
                render: (v: string, r: TableRow) => {
                  const items = decodeCompItems(v);
                  if (!editable) {
                    if (!items.length) return <span style={{ color: color.mute }}>—</span>;
                    return (
                      <span style={{ color: color.body }}>
                        {items.map((it) => compByValue.get(it)?.label ?? it).join('、')}
                      </span>
                    );
                  }
                  const missingOpts = items
                    .filter((it) => !compByValue.has(it))
                    .map((it) => ({ value: it, label: `${it}（暂无现价）` }));
                  return (
                    <Select
                      mode="multiple"
                      size="small"
                      popupMatchSelectWidth={false}
                      showSearch
                      optionFilterProp="label"
                      maxCount={2}
                      aria-label="默认竞品"
                      placeholder="选择默认竞品（最多 2 个）"
                      value={items}
                      options={[...missingOpts, ...compSelectOptions]}
                      style={{ width: '100%' }}
                      onChange={(vals) => handleChangeComps(r, vals)}
                    />
                  );
                },
              },
              {
                title: '备注',
                dataIndex: '备注',
                width: 150,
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
