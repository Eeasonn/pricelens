// ============================================================
// 数据管理台 · 产品覆盖（2026-12-02 重做；第六轮②再加「按国家」视角；合并「明细表格」）：
// 顶部 = 视角 Segmented「按国家 | 按产品 | 明细表格」+ 产业 + 各视角筛选器。
//  · 按国家（默认）：先选国家再看产品——品牌（主品牌置顶）→ 系列 → 型号（原名）+ 独立「传播名」列
//    （可就地编辑，写回 产品树 → refreshPack）→ 配置 → 平台；拆分「最新价」与「最新时间」两列。
//  · 按产品：覆盖矩阵保留（左表型号 + 独立「传播名」列）；点格子出明细（含「传播名」就地编辑与「最新价」）。
//  · 明细表格：合入链接运营表完整 CRUD（useDraftRows + DirtyBar + 新增链接行 + 单链接行内编辑 +
//    自动同步最新链接 + 产品树 传播名/上一代产品 内存关联 + 最新价/最新时间 + TableQuickIO）。
// 决策见 .impeccable/surfaces/admin-product-tree.md。
// ============================================================
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, AutoComplete, Button, Checkbox, Empty, Input, Modal, Segmented, Select, Space, Spin, Table, Tooltip } from 'antd';
import { DeleteOutlined, DownOutlined, EditOutlined, PlusOutlined, RightOutlined, SearchOutlined, SyncOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { currencyOfCountry, dimChannel, dimProduct, dimRegion, factPriceWeekly } from '../../data';
import { useConfigVersion } from '../../state/benchmark';
import type { Industry } from '../../dataModel/types';
import { apiErrorText, fetchAllRows, refreshNote, refreshPack, rowsToCsv, syncLinksFromPrices, writeRows, type QueryParams, type TableRow } from '../../data/adminApi';
import { downloadXlsx } from '../../dataModel/xlsx';
import { minPriceOfRows } from '../../dataModel/aggregate';
import { brandLabelOf } from '../../components/BrandMark';
import RegionCountrySelect from '../../components/FilterBar/RegionCountrySelect';
import { color, currencySymbol, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';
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
  saveBlob,
  weekLabel,
} from './adminUi';
import { canEditConfig, useRole } from '../../access/role';
import { isServiceMode } from '../../data/serviceMode';
import {
  buildCoverageMatrix,
  buildCountryTree,
  buildSeriesLookup,
  configKeyOf,
  coverageDetail,
  extractZeroPriceTreeEntries,
  linkCountOf,
  linkUrlsOf,
  nk,
  searchCoverage,
  setCachedAdminTreeRows,
  type CountryNode,
  type CountryPlatformEntry,
  type CountryUnit,
  type CoverageMatrix,
  type CoverageRow,
  type CoverageUnit,
} from './productTreeModel';
import { buildIndustryCountryPlatforms } from '../../dataModel/coverageOverview';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
// 管理台的产业名录与默认产业只有 adminIndustries 一份（审计 C-33；原来的 COVERAGE_INDUSTRIES 带一个 '' = 全部产业，已删）
import { ADMIN_INDUSTRIES, ADMIN_INDUSTRY_ENTRIES, DEFAULT_ADMIN_INDUSTRY } from './adminIndustries';
import { CanonicalModelSelect, CanonicalSeriesSelect, inferSeriesSuggestion, normalizeBrandAlias } from './CanonicalFieldControls';
import { platformsOf } from './productOptions';
import TableQuickIO from './TableQuickIO';
const TaxonomyCleanPanel = lazy(() => import('./TaxonomyCleanPanel'));
import { rowKeyOf, useDraftRows } from './useDraftRows';

interface FlatRow {
  row: CoverageRow;
  depth: number;
  hasKids: boolean;
}

function flatten(rows: readonly CoverageRow[], expanded: ReadonlySet<string>, hits: ReadonlySet<string> | null, out: FlatRow[], depth = 0): void {
  for (const row of rows) {
    if (hits && !hits.has(row.key)) continue;
    const hasKids = row.children.length > 0;
    out.push({ row, depth, hasKids });
    if (hasKids && (expanded.has(row.key) || (!!hits && hits.has(row.key)))) flatten(row.children, expanded, hits, out, depth + 1);
  }
}

interface CellRef {
  rowKey: string;
  country: string;
}

export interface JumpToLinkTarget {
  country: string;
  brand: string;
  model: string;
  config?: string;
  platform?: string;
}

export interface EditTreeTarget {
  industry: string;
  brand: string;
  model: string;
  config?: string;
}

const ReqStar = () => (
  <span aria-hidden style={{ color: color.error, marginLeft: 2 }}>
    *
  </span>
);

const formSectionHeaderStyle: React.CSSProperties = {
  gridColumn: '1 / -1',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  fontSize: adminFont.note,
  fontWeight: 600,
  color: color.ink,
};

const withCurrentOption = (preset: readonly string[], current: string): { value: string; label: string }[] => {
  const cur = current.trim();
  const list = cur && !preset.includes(cur) ? [cur, ...preset] : [...preset];
  return list.map((v) => ({ value: v, label: v }));
};

const missingLinkBtnStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  padding: 0,
  font: 'inherit',
  fontSize: adminFont.note,
  color: color.link,
  textDecoration: 'underline',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

/** 行名（品牌 / 系列 / 型号），带缩进与展开箭头；型号列只展示型号原文 */
function RowName({
  flat,
  expanded,
  onToggle,
  hit,
  canEditTree,
  defaultCountry,
  industry,
  onEditTree,
  onJumpToAddLink,
}: {
  flat: FlatRow;
  expanded: boolean;
  onToggle: (key: string) => void;
  hit: boolean;
  canEditTree?: boolean;
  defaultCountry?: string;
  industry?: string;
  onEditTree?: (t: EditTreeTarget) => void;
  onJumpToAddLink?: (t: JumpToLinkTarget) => void;
}): React.ReactNode {
  const { row, depth, hasKids } = flat;
  const label = row.level === '品牌' ? brandLabelOf(row.name) : row.level === '系列' && !row.name ? '未指定系列' : row.name;
  const brandFromKey = row.key.split('\u001f')[0] ?? '';
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, paddingLeft: depth * 16 }}>
      {hasKids ? (
        <button
          type="button"
          aria-label={expanded ? `收起 ${label}` : `展开 ${label}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggle(row.key);
          }}
          style={{ width: 16, height: 16, border: 'none', background: 'transparent', padding: 0, color: color.mute, cursor: 'pointer', display: 'grid', placeItems: 'center', flexShrink: 0 }}
        >
          {expanded ? <DownOutlined style={{ fontSize: 9 }} /> : <RightOutlined style={{ fontSize: 9 }} />}
        </button>
      ) : (
        <span style={{ width: 16, flexShrink: 0 }} />
      )}
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: row.level === '品牌' ? 600 : hit ? 600 : 400 }} title={label}>{label || '（空）'}</span>
      {row.own && row.level === '品牌' && (
        <span style={{ flexShrink: 0, fontSize: adminFont.note, lineHeight: '14px', color: selectSoftInk, background: selectSoft, borderRadius: radius.pill, padding: '0 6px' }}>主品牌</span>
      )}
      {row.level === '型号' && row.preLaunch && (
        <>
          <StatusTag tone="neutral">待导入价格</StatusTag>
          {onJumpToAddLink && (
            <button
              type="button"
              data-testid="matrix-missing-link-btn"
              title="点击前往明细表格补录监控链接"
              onClick={(e) => {
                e.stopPropagation();
                onJumpToAddLink({
                  country: defaultCountry ?? '',
                  brand: brandFromKey,
                  model: row.name,
                });
              }}
              style={missingLinkBtnStyle}
            >
              缺链接
            </button>
          )}
        </>
      )}
      {canEditTree && row.level === '型号' && onEditTree && (
        <button
          type="button"
          className="lpl-row-hover-reveal"
          aria-label={`编辑型号 / 规格 ${row.name}`}
          title="编辑型号 / 规格"
          data-testid="edit-tree-product-btn"
          onClick={(e) => {
            e.stopPropagation();
            onEditTree({
              industry: industry ?? DEFAULT_ADMIN_INDUSTRY,
              brand: brandFromKey,
              model: row.name,
            });
          }}
          style={{ width: 18, height: 18, border: 'none', background: 'transparent', padding: 0, color: color.mute, cursor: 'pointer', display: 'grid', placeItems: 'center', flexShrink: 0 }}
        >
          <EditOutlined style={{ fontSize: 11 }} />
        </button>
      )}
    </span>
  );
}

/** 展示名：品牌行用品牌显示名（Huawei 而不是 HUAWEI），其余按原名 */
const displayName = (u: { level: string; name: string; display: string }): string =>
  u.level === '品牌' ? brandLabelOf(u.name) : u.display;

interface MarketingEditingState {
  key: string;
  brand: string;
  model: string;
  industry: string;
  value: string;
  orig: string;
}

interface MarketingController {
  editable: boolean;
  editing: MarketingEditingState | null;
  saving: boolean;
  resolve: (industry: string, brand: string, model: string, fallback: string) => string;
  start: (key: string, industry: string, brand: string, model: string, currentValue: string) => void;
  change: (key: string, value: string) => void;
  done: (key: string, save: boolean) => void;
}

/** 独立「传播名」列单元格（按国家 / 按产品 / 明细表格共用）：点击文字或铅笔即就地编辑并写回 产品树 */
function MarketingNameCell({
  cellKey,
  model,
  value,
  editable,
  editing,
  saving,
  onStart,
  onChange,
  onDone,
  emptyLabel,
}: {
  cellKey: string;
  model: string;
  value: string;
  editable: boolean;
  editing: { value: string } | null;
  saving: boolean;
  onStart: () => void;
  onChange: (v: string) => void;
  onDone: (save: boolean) => void;
  emptyLabel?: string;
}): React.ReactNode {
  if (editing) {
    return (
      <Input
        size="small"
        autoFocus
        aria-label="传播名"
        placeholder="留空 = 清除传播名"
        value={editing.value}
        disabled={saving}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => onChange(e.target.value)}
        onPressEnter={() => onDone(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onDone(false);
          }
        }}
        onBlur={() => onDone(true)}
        style={{ maxWidth: 174 }}
        data-testid="marketing-input"
      />
    );
  }
  const maintained = value.trim() !== '';
  const placeholderText = emptyLabel ?? (editable ? '未维护（点击填写）' : '未维护');
  return (
    <span
      data-testid="marketing-cell"
      data-cell-key={cellKey}
      onClick={(e) => {
        if (!editable) return;
        e.stopPropagation();
        onStart();
      }}
      onDoubleClick={(e) => {
        if (!editable) return;
        e.stopPropagation();
        onStart();
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        minWidth: 0,
        maxWidth: '100%',
        cursor: editable ? 'pointer' : 'default',
      }}
    >
      <span
        style={{
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontWeight: maintained ? 500 : 400,
          color: maintained ? color.ink : color.mute,
        }}
        title={maintained ? `${value}（传播名）· ${model}` : `${model} · ${placeholderText}`}
      >
        {maintained ? value : placeholderText}
      </span>
      {editable && (
        <button
          type="button"
          className="lpl-row-hover-reveal"
          aria-label={`编辑传播名 ${model}`}
          data-testid="marketing-edit"
          onClick={(e) => {
            e.stopPropagation();
            onStart();
          }}
          style={{ width: 18, height: 18, border: 'none', background: 'transparent', padding: 0, color: color.mute, cursor: 'pointer', display: 'grid', placeItems: 'center', flexShrink: 0 }}
        >
          <EditOutlined style={{ fontSize: 11 }} />
        </button>
      )}
    </span>
  );
}

const MARKETING_SEP = '\u001f';
const marketingKeyOf = (ind: string, brand: string, model: string): string => `${ind}${MARKETING_SEP}${brand}${MARKETING_SEP}${model}`;

interface LatestPriceEntry {
  price: number | null;
  week: string;
}

/** 按 (国家, 产业, 品牌, 型号, 配置, 平台) 计算最新有价周与最低成交价（与 CountryTreeView / 主图同口径） */
function buildPriceLookup(countryFilter?: string, industryFilter?: string): Map<string, LatestPriceEntry> {
  const productBy = new Map(dimProduct.map((p) => [p.sku_id, p]));
  const platformBy = new Map(dimChannel.map((c) => [c.channel_id, c.platform]));
  const latestWeekByKey = new Map<string, string>();
  const latestFactsByKey = new Map<string, typeof factPriceWeekly>();

  const pushFact = (k: string, f: (typeof factPriceWeekly)[number]): void => {
    const prevW = latestWeekByKey.get(k) ?? '';
    if (f.week_id > prevW) {
      latestWeekByKey.set(k, f.week_id);
      latestFactsByKey.set(k, [f]);
    } else if (f.week_id === prevW) {
      latestFactsByKey.get(k)?.push(f);
    }
  };

  for (const f of factPriceWeekly) {
    if (f.price_local == null) continue;
    if (countryFilter && f.country_code !== countryFilter) continue;
    const p = productBy.get(f.sku_id);
    if (!p) continue;
    const ind = INDUSTRY_LABELS[p.industry] ?? p.industry;
    if (industryFilter && ind !== industryFilter) continue;
    const plat = (platformBy.get(f.channel_id) ?? '').trim() || '未标注平台';
    const cfg = configKeyOf([p.cat1, p.cat2, p.cat3]);
    pushFact([f.country_code, ind, p.brand, p.model_name, cfg, plat].join(MARKETING_SEP), f);
    pushFact([f.country_code, '', p.brand, p.model_name, cfg, plat].join(MARKETING_SEP), f);
    pushFact([f.country_code, ind, p.brand, p.model_name, cfg, ''].join(MARKETING_SEP), f);
    if (p.color && p.color !== '—') {
      pushFact([f.country_code, ind, p.brand, p.model_name, cfg, p.color, plat].join(MARKETING_SEP), f);
      pushFact([f.country_code, '', p.brand, p.model_name, cfg, p.color, plat].join(MARKETING_SEP), f);
      pushFact([f.country_code, ind, p.brand, p.model_name, cfg, p.color, ''].join(MARKETING_SEP), f);
    }
  }

  const out = new Map<string, LatestPriceEntry>();
  for (const [k, facts] of latestFactsByKey) {
    const week = latestWeekByKey.get(k) ?? '';
    const price = minPriceOfRows(facts, (x) => x.price_local)?.price ?? null;
    out.set(k, { price, week });
  }
  return out;
}

// ============================================================
// 按国家视角（第六轮②）：该国（该产业）的品牌产品树。
// ============================================================

interface CountryFlatRow {
  node: CountryNode;
  depth: number;
  /** 配置行（型号展开后的配置节点） */
  unit?: CountryUnit;
  /** 平台行（Eason 2026-12-03：平台作为独立重要字段，直接拆行显示在产品/配置下方） */
  plat?: CountryPlatformEntry;
}

const unitRowKey = (nodeKey: string, config: string): string => `${nodeKey}\u001f${config}`;

function flattenCountry(
  brands: readonly CountryNode[],
  expanded: ReadonlySet<string>,
  collapsedUnits: ReadonlySet<string>,
  out: CountryFlatRow[],
  depth = 0,
): void {
  for (const node of brands) {
    out.push({ node, depth });
    if (!expanded.has(node.key)) continue;
    if (node.level === '型号') {
      for (const unit of node.units) {
        out.push({ node, depth: depth + 1, unit });
        const uk = unitRowKey(node.key, unit.config);
        if (!collapsedUnits.has(uk)) {
          for (const plat of unit.platformEntries) {
            out.push({ node, depth: depth + 2, unit, plat });
          }
        }
      }
    } else if (node.children.length) {
      flattenCountry(node.children, expanded, collapsedUnits, out, depth + 1);
    }
  }
}

/** 默认展开到系列层（品牌、系列展开，型号收起；无系列品牌仅展开品牌直接露出型号） */
function defaultExpand(brands: readonly CountryNode[], into: Set<string>): void {
  for (const b of brands) {
    into.add(b.key);
    for (const child of b.children) {
      if (child.level === '系列') into.add(child.key);
    }
  }
}

interface CountryProps {
  country: string;
  industry: string;
  brandFilter: string;
  platformFilter: string;
  linkFilter: 'all' | 'nolink';
  unmaintainedOnly: boolean;
  searchQuery: string;
  epoch: number;
  marketing: MarketingController;
  canEditTree: boolean;
  onEditTree: (t: EditTreeTarget) => void;
  onJumpToAddLink: (t: JumpToLinkTarget) => void;
  onBrandsReady: (brands: string[]) => void;
  onPlatformsReady: (platforms: string[]) => void;
}

function CountryTreeView({
  country,
  industry,
  brandFilter,
  platformFilter,
  linkFilter,
  unmaintainedOnly,
  searchQuery,
  linkRows,
  treeRows,
  epoch,
  marketing,
  canEditTree,
  onEditTree,
  onJumpToAddLink,
  onBrandsReady,
  onPlatformsReady,
}: CountryProps & { linkRows: TableRow[]; treeRows?: readonly TableRow[] }): React.ReactNode {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [collapsedUnits, setCollapsedUnits] = useState<ReadonlySet<string>>(new Set());

  const tree = useMemo(
    () => buildCountryTree({ country, industry, regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows, treeRows }),
    // dimProduct / factPriceWeekly 在 refreshPack 后原位置换（引用不变），epoch 兜底触发重算
    [country, industry, linkRows, treeRows, epoch],
  );

  useEffect(() => {
    onBrandsReady(tree.brands.map((b) => b.name));
    const platSet = new Set<string>();
    for (const u of tree.units) {
      for (const pe of u.platformEntries) platSet.add(pe.platform);
    }
    onPlatformsReady([...platSet].sort((a, b) => a.localeCompare(b, 'en')));
  }, [tree, onBrandsReady, onPlatformsReady]);

  const modelMarketingOf = useCallback(
    (m: CountryNode): string => {
      const brand = m.key.split('\u001f')[0] ?? '';
      return marketing.resolve(m.industry || industry, brand, m.name, m.display !== m.name ? m.display : '');
    },
    [marketing, industry],
  );

  /** 按品牌 / 平台 / 缺链接 / 未维护传播名 / 搜索词过滤后的品牌树（平台级精确过滤） */
  const filteredBrands = useMemo(() => {
    const q = searchQuery.trim() ? nk(searchQuery) : '';
    const onlyMissing = linkFilter === 'nolink';
    if (!brandFilter && !platformFilter && !q && !onlyMissing && !unmaintainedOnly) return tree.brands;
    const filterModel = (m: CountryNode): CountryNode | null => {
      const mkt = modelMarketingOf(m);
      if (unmaintainedOnly && mkt.trim() !== '') return null;
      if (q && !nk(m.name).includes(q) && !nk(mkt).includes(q)) return null;
      const units: CountryUnit[] = [];
      for (const u of m.units) {
        if (u.platformEntries.length === 0) {
          if (platformFilter) continue;
          if (onlyMissing && u.links.length > 0) continue;
          units.push(u);
          continue;
        }
        const nextPlats = u.platformEntries.filter((pe) => {
          if (platformFilter && pe.platform !== platformFilter) return false;
          if (onlyMissing && pe.links.length > 0) return false;
          return true;
        });
        if (!nextPlats.length) continue;
        const latestWeek = nextPlats.reduce((w, pe) => (pe.latestWeek > w ? pe.latestWeek : w), '');
        const latestPrice = nextPlats.reduce<number | null>((best, pe) => {
          if (pe.latestWeek !== latestWeek || pe.latestPrice == null) return best;
          return best == null || pe.latestPrice < best ? pe.latestPrice : best;
        }, null);
        units.push({
          ...u,
          platformEntries: nextPlats,
          platforms: nextPlats.map((pe) => pe.platform),
          priceRows: nextPlats.reduce((acc, pe) => acc + pe.priceRows, 0),
          latestWeek,
          latestPrice,
          links: nextPlats.flatMap((pe) => pe.links.map((url) => ({ platform: pe.platform, url }))),
        });
      }
      if (!units.length) return null;
      return {
        ...m,
        units,
        priceRows: units.reduce((acc, u) => acc + u.priceRows, 0),
      };
    };
    const out: CountryNode[] = [];
    for (const b of tree.brands) {
      if (brandFilter && b.name !== brandFilter) continue;
      const nextChildren: CountryNode[] = [];
      for (const child of b.children) {
        if (child.level === '型号') {
          const filtered = filterModel(child);
          if (filtered) nextChildren.push(filtered);
        } else {
          const nextModels: CountryNode[] = [];
          for (const m of child.children) {
            const filtered = filterModel(m);
            if (filtered) nextModels.push(filtered);
          }
          if (!nextModels.length) continue;
          nextChildren.push({
            ...child,
            children: nextModels,
            priceRows: nextModels.reduce((acc, m) => acc + m.priceRows, 0),
          });
        }
      }
      if (!nextChildren.length) continue;
      out.push({
        ...b,
        children: nextChildren,
        priceRows: nextChildren.reduce((acc, c) => acc + c.priceRows, 0),
      });
    }
    return out;
  }, [tree, brandFilter, platformFilter, linkFilter, unmaintainedOnly, searchQuery, modelMarketingOf]);

  // 仅在国家 / 产业切换时重置展开态；同 scope 下刷新（如保存传播名）保留用户已展开节点（AUD-D6）
  const treeScopeRef = useRef('');
  useEffect(() => {
    const scopeKey = `${country}|${industry}`;
    if (treeScopeRef.current !== scopeKey) {
      treeScopeRef.current = scopeKey;
      const s = new Set<string>();
      defaultExpand(tree.brands, s);
      setExpanded(s);
      setCollapsedUnits(new Set());
    }
  }, [tree, country, industry]);

  // 筛选平台 / 缺链接 / 未维护传播名 / 搜索时自动展开命中型号以便直接查看
  const effectiveExpanded = useMemo(() => {
    if (!searchQuery.trim() && !platformFilter && linkFilter === 'all' && !unmaintainedOnly) return expanded;
    const next = new Set(expanded);
    for (const b of filteredBrands) {
      next.add(b.key);
      for (const child of b.children) {
        if (child.level === '型号') {
          if (searchQuery.trim() || platformFilter || linkFilter === 'nolink') next.add(child.key);
        } else {
          next.add(child.key);
          if (searchQuery.trim() || platformFilter || linkFilter === 'nolink') {
            for (const m of child.children) next.add(m.key);
          }
        }
      }
    }
    return next;
  }, [expanded, filteredBrands, searchQuery, platformFilter, linkFilter, unmaintainedOnly]);

  const toggle = (key: string): void =>
    setExpanded((prev) => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const toggleUnit = (uk: string): void =>
    setCollapsedUnits((prev) => {
      const n = new Set(prev);
      if (n.has(uk)) n.delete(uk);
      else n.add(uk);
      return n;
    });

  const currency = currencyOfCountry(country);

  const flat = useMemo(() => {
    const out: CountryFlatRow[] = [];
    flattenCountry(filteredBrands, effectiveExpanded, collapsedUnits, out);
    return out;
  }, [filteredBrands, effectiveExpanded, collapsedUnits]);

  const columns: ColumnsType<CountryFlatRow> = [
    {
      title: '品牌 / 系列 / 型号 / 平台',
      key: 'node',
      fixed: 'left',
      width: 280,
      onCell: (r) =>
        r.plat
          ? ({
              'data-testid': 'country-platform-row',
              'data-node-key': r.node.key,
              'data-level': '平台',
            } as React.HTMLAttributes<HTMLElement>)
          : ({} as React.HTMLAttributes<HTMLElement>),
      render: (_: unknown, r) => {
        const { node, depth, unit, plat } = r;
        if (plat && unit) {
          return (
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, paddingLeft: depth * 16 + 18 }}>
              <span
                style={{
                  fontSize: adminFont.note,
                  lineHeight: '16px',
                  padding: '0 6px',
                  borderRadius: radius.control,
                  background: color.canvasSoft2,
                  border: `1px solid ${color.hairline}`,
                  color: color.ink,
                  fontWeight: 500,
                  whiteSpace: 'nowrap',
                }}
              >
                {plat.platform}
              </span>
            </span>
          );
        }
        if (unit) {
          const uk = unitRowKey(node.key, unit.config);
          const isOpen = !collapsedUnits.has(uk);
          return (
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, paddingLeft: depth * 16 }}>
              {unit.platformEntries.length > 0 ? (
                <button
                  type="button"
                  aria-label={isOpen ? `收起 ${unit.config || '配置'} 平台` : `展开 ${unit.config || '配置'} 平台`}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleUnit(uk);
                  }}
                  style={{ width: 16, height: 16, border: 'none', background: 'transparent', padding: 0, color: color.mute, cursor: 'pointer', display: 'grid', placeItems: 'center', flexShrink: 0 }}
                >
                  {isOpen ? <DownOutlined style={{ fontSize: 9 }} /> : <RightOutlined style={{ fontSize: 9 }} />}
                </button>
              ) : (
                <span style={{ width: 16, flexShrink: 0 }} />
              )}
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: color.body, fontWeight: 500 }}>
                {unit.config || '（无配置）'}
              </span>
              {unit.preLaunch && unit.priceRows === 0 ? (
                <StatusTag tone="neutral">待导入价格</StatusTag>
              ) : (
                <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute, flexShrink: 0 }}>
                  {unit.platformEntries.length} 平台
                </span>
              )}
              {canEditTree && (
                <button
                  type="button"
                  className="lpl-row-hover-reveal"
                  aria-label={`编辑型号 / 规格 ${node.name} ${unit.config}`}
                  title="编辑型号 / 规格"
                  data-testid="edit-tree-product-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onEditTree({
                      industry: unit.industry || industry,
                      brand: unit.brand,
                      model: unit.model,
                      config: unit.config,
                    });
                  }}
                  style={{ width: 18, height: 18, border: 'none', background: 'transparent', padding: 0, color: color.mute, cursor: 'pointer', display: 'grid', placeItems: 'center', flexShrink: 0 }}
                >
                  <EditOutlined style={{ fontSize: 11 }} />
                </button>
              )}
            </span>
          );
        }
        const label = node.level === '品牌' ? brandLabelOf(node.name) : node.level === '系列' && !node.name ? '未指定系列' : node.name;
        const brandKey = node.key.split('\u001f')[0] ?? '';
        return (
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, paddingLeft: depth * 16 }}>
            {node.children.length || node.level === '型号' ? (
              <button
                type="button"
                aria-label={effectiveExpanded.has(node.key) ? `收起 ${label}` : `展开 ${label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(node.key);
                }}
                style={{ width: 16, height: 16, border: 'none', background: 'transparent', padding: 0, color: color.mute, cursor: 'pointer', display: 'grid', placeItems: 'center', flexShrink: 0 }}
              >
                {effectiveExpanded.has(node.key) ? <DownOutlined style={{ fontSize: 9 }} /> : <RightOutlined style={{ fontSize: 9 }} />}
              </button>
            ) : (
              <span style={{ width: 16, flexShrink: 0 }} />
            )}
            <span
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                fontWeight: node.level === '品牌' ? 600 : node.level === '型号' ? 500 : 400,
                color: color.ink,
              }}
              title={label}
            >
              {label || '（空）'}
            </span>
            {node.own && node.level === '品牌' && (
              <span style={{ flexShrink: 0, fontSize: adminFont.note, lineHeight: '14px', color: selectSoftInk, background: selectSoft, borderRadius: radius.pill, padding: '0 6px' }}>主品牌</span>
            )}
            {node.level === '型号' && node.preLaunch && (
              <StatusTag tone="neutral">待导入价格</StatusTag>
            )}
            {canEditTree && node.level === '型号' && (
              <button
                type="button"
                className="lpl-row-hover-reveal"
                aria-label={`编辑型号 / 规格 ${node.name}`}
                title="编辑型号 / 规格"
                data-testid="edit-tree-product-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onEditTree({
                    industry: node.industry || industry,
                    brand: brandKey,
                    model: node.name,
                  });
                }}
                style={{ width: 18, height: 18, border: 'none', background: 'transparent', padding: 0, color: color.mute, cursor: 'pointer', display: 'grid', placeItems: 'center', flexShrink: 0 }}
              >
                <EditOutlined style={{ fontSize: 11 }} />
              </button>
            )}
          </span>
        );
      },
    },
    {
      title: '传播名',
      key: 'marketingName',
      width: 190,
      render: (_: unknown, r) => {
        if (r.plat || r.unit || r.node.level !== '型号') return null;
        const { node } = r;
        const brand = node.key.split('\u001f')[0] ?? '';
        const val = modelMarketingOf(node);
        const editKey = `country:${node.key}`;
        return (
          <MarketingNameCell
            cellKey={editKey}
            model={node.name}
            value={val}
            editable={marketing.editable}
            editing={marketing.editing?.key === editKey ? { value: marketing.editing.value } : null}
            saving={marketing.saving}
            onStart={() => marketing.start(editKey, node.industry || industry, brand, node.name, val)}
            onChange={(v) => marketing.change(editKey, v)}
            onDone={(save) => marketing.done(editKey, save)}
          />
        );
      },
    },
    {
      title: '监控链接',
      key: 'links',
      width: 220,
      render: (_: unknown, r) => {
        if (r.plat) {
          return r.plat.links.length ? (
            <span style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 10px', minWidth: 0 }}>
              {r.plat.links.map((url, idx) => (
                <ExtLink key={`${url}-${idx}`} href={url} title={`${r.plat!.platform} · ${url}`}>
                  {r.plat!.links.length > 1 ? `监控链接 ${idx + 1}` : '商品链接'}
                </ExtLink>
              ))}
            </span>
          ) : (
            <button
              type="button"
              data-testid="country-plat-missing-link-btn"
              title="点击前往明细表格补录监控链接"
              onClick={(e) => {
                e.stopPropagation();
                onJumpToAddLink({
                  country,
                  brand: r.unit?.brand ?? r.node.key.split('\u001f')[0] ?? '',
                  model: r.unit?.model ?? r.node.name,
                  config: r.unit?.config ?? '',
                  platform: r.plat!.platform,
                });
              }}
              style={missingLinkBtnStyle}
            >
              没有链接
            </button>
          );
        }
        if (r.unit) {
          return r.unit.links.length ? (
            <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
              {r.unit.links.length} 条链接
            </span>
          ) : (
            <button
              type="button"
              data-testid="country-unit-missing-link-btn"
              title="点击前往明细表格补录监控链接"
              onClick={(e) => {
                e.stopPropagation();
                onJumpToAddLink({
                  country,
                  brand: r.unit!.brand,
                  model: r.unit!.model,
                  config: r.unit!.config,
                });
              }}
              style={missingLinkBtnStyle}
            >
              缺链接
            </button>
          );
        }
        if (r.node.level === '型号') {
          const totalLinks = r.node.units.reduce((acc, u) => acc + u.links.length, 0);
          const hasMissing =
            r.node.units.length === 0 ||
            r.node.units.some((u) => u.links.length === 0 || u.platformEntries.some((p) => p.links.length === 0));
          if (hasMissing) {
            return (
              <button
                type="button"
                data-testid="country-model-missing-link-btn"
                title="点击前往明细表格补录监控链接"
                onClick={(e) => {
                  e.stopPropagation();
                  const brand = r.node.key.split('\u001f')[0] ?? '';
                  onJumpToAddLink({
                    country,
                    brand,
                    model: r.node.name,
                  });
                }}
                style={missingLinkBtnStyle}
              >
                缺链接
              </button>
            );
          }
          if (totalLinks > 0) {
            return (
              <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
                {totalLinks} 条链接
              </span>
            );
          }
        }
        return null;
      },
    },
    {
      title: '价格行数',
      key: 'priceRows',
      width: 90,
      align: 'right',
      render: (_: unknown, r) => {
        const n = r.plat ? r.plat.priceRows : r.unit ? r.unit.priceRows : r.node.priceRows;
        return <span className="tnum" style={numStyle}>{n ? formatInt(n) : r.plat || r.unit ? '0' : null}</span>;
      },
    },
    {
      title: '最新价',
      key: 'latestPrice',
      width: 108,
      align: 'right',
      render: (_: unknown, r) => {
        if (!r.plat && !r.unit) return null;
        const lp = r.plat ? r.plat.latestPrice : r.unit!.latestPrice;
        if (lp == null) {
          return <span className="tnum" style={{ ...numStyle, textAlign: 'right', color: color.mute }}>—</span>;
        }
        return (
          <Tooltip title={r.plat ? `${r.plat.platform} · 最新价` : '最新有价周最低价（全平台最低）'}>
            <span className="tnum" style={{ ...numStyle, textAlign: 'right', whiteSpace: 'nowrap' }} data-testid="country-latest-price">
              {currencySymbol(currency)}
              {Math.round(lp).toLocaleString('en-US')}
            </span>
          </Tooltip>
        );
      },
    },
    {
      title: '最新时间',
      key: 'latestWeek',
      width: 96,
      align: 'right',
      render: (_: unknown, r) => {
        const lw = r.plat ? r.plat.latestWeek : r.unit ? r.unit.latestWeek : r.node.latestWeek;
        if (!lw && !r.plat && !r.unit) return null;
        return (
          <span
            className="tnum"
            data-testid="country-latest-week"
            style={{
              ...numStyle,
              textAlign: 'right',
              whiteSpace: 'nowrap',
              color: r.plat || r.unit ? color.body : color.mute,
            }}
          >
            {weekLabel(lw)}
          </span>
        );
      },
    },
  ];

  const modelCount = useMemo(() => filteredBrands.reduce((sum, b) => sum + b.children.reduce((s2, ser) => s2 + ser.children.reduce((s3, m) => s3 + m.units.length, 0), 0), 0), [filteredBrands]);
  return (
    <div style={{ border: `1px solid ${color.hairline}`, borderRadius: radius.control, overflow: 'hidden', background: color.canvas }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: space.sm,
          padding: `7px ${space.md}px`,
          borderBottom: `1px solid ${color.hairline}`,
          background: color.canvasSoft,
        }}
      >
        <span style={{ fontSize: adminFont.body, fontWeight: 600, color: color.ink }}>品牌产品树 · {tree.countryName}</span>
        <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }} data-testid="country-tree-count">
          {formatInt(filteredBrands.length)} 个品牌 · {formatInt(modelCount)} 个配置单元
        </span>
      </div>
      <Table<CountryFlatRow>
        className="lpl-admin-table"
        size="small"
        rowKey={(r) => (r.plat && r.unit ? `${r.node.key}\u001f${r.unit.config}\u001f${r.plat.platform}` : r.unit ? `${r.node.key}\u001f${r.unit.config}` : r.node.key)}
        dataSource={flat}
        scroll={{ x: 984, y: 560 }}
        pagination={false}
        onRow={(r) => {
          if (r.plat) return {};
          const uk = r.unit ? unitRowKey(r.node.key, r.unit.config) : '';
          return {
            'data-testid': 'country-node',
            'data-node-key': r.node.key,
            'data-level': r.unit ? '配置' : r.node.level,
            onClick: r.unit ? () => toggleUnit(uk) : () => toggle(r.node.key),
            style: { cursor: 'pointer' },
          } as React.HTMLAttributes<HTMLElement>;
        }}
        locale={{
          emptyText: (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={brandFilter || platformFilter || linkFilter === 'nolink' || unmaintainedOnly || searchQuery.trim() ? '当前筛选条件下没有数据' : '该国没有价格或链接数据'} />
          ),
        }}
        columns={columns}
      />
    </div>
  );
}

/** 初始国家 = 第一个启用国家（默认平台表序，与竞品对标同口径） */
const firstCountry = (): string => [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? '';

/** 平台小卡片（产品覆盖顶部）：第一行 = 平台名（+「默认」标），第二行 = 型号数 / 价格行数（tnum）。
 *  选中态 = 浅蓝底 + link 描边（与筛选条同一套选中语言）；未选中悬停只动描边与底色（index.css .lpl-pf-card）。 */
function PlatformCard({
  testId,
  name,
  tag,
  active,
  sub,
  title,
  onClick,
}: {
  testId: string;
  name: string;
  tag?: string;
  active: boolean;
  sub: string;
  title: string;
  onClick: () => void;
}): React.ReactNode {
  return (
    <Tooltip title={title}>
      <button
        type="button"
        data-testid={testId}
        aria-pressed={active}
        className="lpl-pf-card"
        onClick={onClick}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: 2,
          minWidth: 156,
          padding: '8px 12px 9px',
          textAlign: 'left',
          font: 'inherit',
          borderRadius: radius.card,
          border: `1px solid ${active ? color.link : color.hairline}`,
          background: active ? selectSoft : color.canvas,
          boxShadow: active ? '0 0 0 1px rgba(0, 112, 243, 0.14)' : undefined,
          cursor: 'pointer',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: adminFont.title, fontWeight: 600, color: active ? selectSoftInk : color.ink, whiteSpace: 'nowrap' }}>
          {name}
          {tag && (
            <span style={{ fontSize: adminFont.note, fontWeight: 400, lineHeight: '14px', color: color.body, background: active ? 'rgba(255, 255, 255, 0.72)' : color.canvasSoft2, borderRadius: radius.pill, padding: '0 6px' }}>
              {tag}
            </span>
          )}
        </span>
        <span className="tnum" style={{ fontSize: adminFont.body, color: active ? selectSoftInk : color.mute, whiteSpace: 'nowrap' }}>
          {sub}
        </span>
      </button>
    </Tooltip>
  );
}

export interface ProductTreePageProps {
  scopeCountry?: string;
  scopeIndustry?: Industry;
  onScopeChange?: (patch: Partial<{ countryCode: string; industry: Industry }>) => void;
}

export default function ProductTreePage({ scopeCountry, scopeIndustry, onScopeChange }: ProductTreePageProps = {}) {
  const { message } = App.useApp();
  const role = useRole();
  const canEdit = canEditConfig(role);
  const [linkRows, setLinkRows] = useState<TableRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [view, setView] = useState<'country' | 'product' | 'detail' | 'clean'>('country'); // 第六轮②：默认按国家
  const [country, setCountry] = useState<string>(() =>
    scopeCountry && dimRegion.some((r) => r.enabled && r.country_code === scopeCountry)
      ? scopeCountry
      : firstCountry(),
  );
  const [industry, setIndustry] = useState<string>(() =>
    scopeIndustry ? INDUSTRY_LABELS[scopeIndustry] ?? DEFAULT_ADMIN_INDUSTRY : DEFAULT_ADMIN_INDUSTRY,
  );
  const configVersion = useConfigVersion();
  useEffect(() => {
    if (scopeCountry && dimRegion.some((r) => r.enabled && r.country_code === scopeCountry)) {
      setCountry((prev) => (prev === scopeCountry ? prev : scopeCountry));
    }
  }, [scopeCountry, configVersion]);
  useEffect(() => {
    if (!scopeIndustry) return;
    const nextZh = INDUSTRY_LABELS[scopeIndustry] ?? DEFAULT_ADMIN_INDUSTRY;
    setIndustry((prev) => (prev === nextZh ? prev : nextZh));
  }, [scopeIndustry]);
  const [query, setQuery] = useState('');
  const [countryBrandFilter, setCountryBrandFilter] = useState<string>('');
  const [countryPlatformFilter, setCountryPlatformFilter] = useState<string>('');
  const [countryLinkFilter, setCountryLinkFilter] = useState<'all' | 'nolink'>('all');
  const [countryUnmaintainedOnly, setCountryUnmaintainedOnly] = useState(false);
  const [countryBrands, setCountryBrands] = useState<string[]>([]);
  const [countryPlatforms, setCountryPlatforms] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [cell, setCell] = useState<CellRef | null>(null);
  const [onlyNoLink, setOnlyNoLink] = useState(false);
  /** 产品树表行（传播名就地编辑要提交整行；只有服务器模式有写入口，静态模式不取） */
  const [treeRows, setTreeRows] = useState<TableRow[] | null>(null);
  /** 传播名保存 refreshPack 后 dimProduct 原位置换（引用不变），epoch + configVersion 触发矩阵重算 */
  const [epoch, setEpoch] = useState(0);
  const dataEpoch = epoch + configVersion;
  const reloadSeqRef = useRef(0);
  useEffect(
    () => () => {
      reloadSeqRef.current += 1;
    },
    [],
  );

  // 共享传播名编辑状态（按国家 / 按产品 / 明细表格共用）
  const [mktEditing, setMktEditing] = useState<MarketingEditingState | null>(null);
  const mktEditingRef = useRef<MarketingEditingState | null>(null);
  mktEditingRef.current = mktEditing;
  const [mktSaving, setMktSaving] = useState(false);
  const [mktOverrides, setMktOverrides] = useState<Map<string, string>>(new Map());
  const mktHandledRef = useRef(false);

  // 明细表格（链接运营表合入）筛选与草稿状态
  const [detailCountry, setDetailCountry] = useState<string>('');
  const [detailBrand, setDetailBrand] = useState<string>('');
  const [detailPlatform, setDetailPlatform] = useState<string>('');
  const [detailMissingLinkOnly, setDetailMissingLinkOnly] = useState(false);
  const [detailUnmaintainedOnly, setDetailUnmaintainedOnly] = useState(false);
  const [detailPage, setDetailPage] = useState(1);
  const [syncingLinks, setSyncingLinks] = useState(false);
  const reloadAllRef = useRef<() => Promise<void>>(async () => {});
  const linkDraft = useDraftRows('链接运营表', {
    rowLabelOf: (r) => [countryNameOf(r['国家'] ?? ''), r['品牌'] ? brandLabelOf(r['品牌']) : '', r['型号'], r['平台']].filter(Boolean).join(' · '),
    onReload: () => reloadAllRef.current(),
  });
  const setLinkBase = linkDraft.setBase;

  // 新增产品弹窗（11 列精简产品树，不含派生字段）
  const [addOpen, setAddOpen] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [addForm, setAddForm] = useState({
    产业: DEFAULT_ADMIN_INDUSTRY,
    品牌: '',
    系列: '',
    型号: '',
    传播名: '',
    配置1: '',
    配置2: '',
    配置3: '',
    配置4: '',
    上一代产品: '',
  });

  // 编辑型号 / 规格弹窗（支持系列、配置1..4、上一代产品、传播名与删除未被引用的产品树规格行）
  const [editTreeOpen, setEditTreeOpen] = useState<{
    rows: TableRow[];
    selectedRowId: string;
    industry: string;
    brand: string;
    model: string;
    系列: string;
    传播名: string;
    配置1: string;
    配置2: string;
    配置3: string;
    配置4: string;
    上一代产品: string;
  } | null>(null);
  const [editTreeBusy, setEditTreeBusy] = useState(false);
  const [focusEditLinkKey, setFocusEditLinkKey] = useState<string | null>(null);
  const mktSavingRef = useRef(false);
  const addBusyRef = useRef(false);
  const editTreeBusyRef = useRef(false);
  const linkMutationBusyRef = useRef(false);

  useEffect(
    () => () => {
      reloadSeqRef.current += 1;
    },
    [],
  );

  const reloadAll = useCallback(async () => {
    const seq = ++reloadSeqRef.current;
    setError(null);
    setTreeError(null);
    try {
      const l = await fetchAllRows('链接运营表');
      if (seq !== reloadSeqRef.current) return;
      setLinkRows(l.rows);
      setLinkBase(l.rows);
    } catch (e) {
      if (seq !== reloadSeqRef.current) return;
      setError(apiErrorText(e));
      return;
    }
    try {
      const t = await fetchAllRows('产品树');
      if (seq !== reloadSeqRef.current) return;
      setTreeRows(t.rows);
      setCachedAdminTreeRows(t.rows);
      setMktOverrides(new Map());
    } catch (e) {
      if (seq !== reloadSeqRef.current) return;
      setTreeRows(null);
      if (isServiceMode() && canEdit) {
        setTreeError(apiErrorText(e));
      }
    }
    if (seq !== reloadSeqRef.current) return;
    setEpoch((n) => n + 1);
  }, [canEdit, setLinkBase]);
  reloadAllRef.current = reloadAll;

  useEffect(() => {
    let alive = true;
    setError(null);
    fetchAllRows('链接运营表')
      .then((r) => {
        if (!alive) return;
        setError(null);
        setLinkRows(r.rows);
        setLinkBase(r.rows);
      })
      .catch((e: unknown) => {
        if (alive) setError(apiErrorText(e));
      });
    return () => {
      alive = false;
    };
  }, [setLinkBase]);

  useEffect(() => {
    let alive = true;
    setTreeError(null);
    fetchAllRows('产品树')
      .then((r) => {
        if (!alive) return;
        setTreeError(null);
        setTreeRows(r.rows);
        setCachedAdminTreeRows(r.rows);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setTreeRows(null);
        if (isServiceMode() && canEdit) {
          setTreeError(apiErrorText(e));
        }
      });
    return () => {
      alive = false;
    };
  }, [canEdit]);

  const treeMktByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of treeRows ?? []) {
      const ind = (r['产业'] ?? '').trim();
      const brand = (r['品牌'] ?? '').trim();
      const model = (r['型号'] ?? '').trim();
      const mkt = (r['传播名'] ?? '').trim();
      if (!brand || !model || !mkt) continue;
      const k = marketingKeyOf(ind, brand, model);
      if (!map.has(k)) map.set(k, mkt);
      const anyInd = marketingKeyOf('', brand, model);
      if (!map.has(anyInd)) map.set(anyInd, mkt);
    }
    return map;
  }, [treeRows]);

  const dimMktByKey = useMemo(() => {
    void dataEpoch;
    const map = new Map<string, string>();
    for (const p of dimProduct) {
      const ind = INDUSTRY_LABELS[p.industry] ?? p.industry;
      const mkt = (p.marketing_name ?? '').trim();
      if (!mkt) continue;
      const k = marketingKeyOf(ind, p.brand, p.model_name);
      if (!map.has(k)) map.set(k, mkt);
      const anyInd = marketingKeyOf('', p.brand, p.model_name);
      if (!map.has(anyInd)) map.set(anyInd, mkt);
    }
    return map;
  }, [dataEpoch]);

  const treePrevGenByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of treeRows ?? []) {
      const ind = (r['产业'] ?? '').trim();
      const brand = (r['品牌'] ?? '').trim();
      const model = (r['型号'] ?? '').trim();
      const prev = (r['上一代产品'] ?? '').trim();
      if (!brand || !model || !prev) continue;
      const k = marketingKeyOf(ind, brand, model);
      if (!map.has(k)) map.set(k, prev);
    }
    return map;
  }, [treeRows]);

  const commitMarketing = useCallback(
    async (edit: MarketingEditingState): Promise<void> => {
      if (mktSavingRef.current) return;
      const targets = (treeRows ?? []).filter(
        (r) =>
          (r['品牌'] ?? '') === edit.brand &&
          (r['型号'] ?? '') === edit.model &&
          (edit.industry === '' || (r['产业'] ?? '') === edit.industry),
      );
      if (!targets.length) {
        message.error('产品树表里没有这个型号的行，保存不了传播名');
        return;
      }
      mktSavingRef.current = true;
      setMktSaving(true);
      try {
        const value = edit.value.trim();
        await writeRows('产品树', targets.map((r) => ({ ...r, 传播名: value })), [], `管理台-传播名（${brandLabelOf(edit.brand)} ${edit.model}）`);
        const refreshed = await refreshPack();
        const msg = refreshed.ok
          ? `已保存传播名「${value || '（空）'}」，前台产品名已刷新`
          : `已保存传播名「${value || '（空）'}」${refreshNote(refreshed)}`;
        if (refreshed.ok) message.success(msg);
        else message.warning(msg);
        const targetSet = new Set(targets);
        setTreeRows((prev) => {
          const next = prev ? prev.map((r) => (targetSet.has(r) ? { ...r, 传播名: value } : r)) : prev;
          if (next) setCachedAdminTreeRows(next);
          return next;
        });
        setMktOverrides((prev) => {
          const next = new Map(prev);
          next.set(marketingKeyOf(edit.industry, edit.brand, edit.model), value);
          return next;
        });
        setMktEditing(null);
        setEpoch((n) => n + 1);
      } catch (e) {
        message.error(apiErrorText(e));
      } finally {
        mktSavingRef.current = false;
        setMktSaving(false);
      }
    },
    [treeRows, message],
  );

  const marketing: MarketingController = useMemo(
    () => ({
      editable: isServiceMode() && canEdit && treeRows != null,
      editing: mktEditing,
      saving: mktSaving,
      resolve: (ind: string, brand: string, model: string, fallback: string): string => {
        const k = marketingKeyOf(ind, brand, model);
        if (mktOverrides.has(k)) return mktOverrides.get(k)!;
        const anyK = marketingKeyOf('', brand, model);
        if (mktOverrides.has(anyK)) return mktOverrides.get(anyK)!;
        return treeMktByKey.get(k) || fallback || dimMktByKey.get(k) || dimMktByKey.get(anyK) || '';
      },
      start: (key: string, ind: string, brand: string, model: string, currentValue: string) => {
        mktHandledRef.current = false;
        setMktEditing({ key, industry: ind, brand, model, value: currentValue, orig: currentValue });
      },
      change: (key: string, value: string) => {
        setMktEditing((prev) => (prev && prev.key === key ? { ...prev, value } : prev));
      },
      done: (key: string, save: boolean) => {
        if (mktHandledRef.current) return;
        const cur = mktEditingRef.current;
        if (!cur || cur.key !== key) return;
        if (!save || cur.value.trim() === cur.orig.trim()) {
          setMktEditing(null);
          return;
        }
        mktHandledRef.current = true;
        void commitMarketing(cur).finally(() => {
          mktHandledRef.current = false;
        });
      },
    }),
    [canEdit, treeRows, mktEditing, mktSaving, mktOverrides, treeMktByKey, dimMktByKey, commitMarketing],
  );

  const effectiveLinkRows = useMemo(
    () => (linkRows != null ? linkDraft.rows : []),
    [linkDraft.rows, linkRows],
  );

  const knownBrands = useMemo(() => {
    void dataEpoch;
    const s = new Set(dimProduct.map((p) => p.brand));
    for (const r of treeRows ?? []) {
      const b = (r['品牌'] ?? '').trim();
      if (b) s.add(b);
    }
    return [...s].sort((a, b) => a.localeCompare(b, 'en'));
  }, [dataEpoch, treeRows]);

  const brandsForIndustry = useCallback(
    (ind: string): string[] => {
      void dataEpoch;
      const s = new Set<string>();
      if (ind) {
        for (const p of dimProduct) {
          if ((INDUSTRY_LABELS[p.industry] ?? p.industry) === ind && p.brand.trim()) s.add(p.brand.trim());
        }
        for (const r of treeRows ?? []) {
          if ((r['产业'] ?? '').trim() === ind) {
            const b = (r['品牌'] ?? '').trim();
            if (b) s.add(b);
          }
        }
      }
      return s.size > 0 ? [...s].sort((a, b) => a.localeCompare(b, 'en')) : knownBrands;
    },
    [dataEpoch, treeRows, knownBrands],
  );

  const spec1SuggestionsFor = useCallback(
    (ind: string): string[] => {
      void dataEpoch;
      const counts = new Map<string, number>();
      const bump = (v: string) => {
        const t = v.trim();
        if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
      };
      for (const p of dimProduct) {
        if (!ind || (INDUSTRY_LABELS[p.industry] ?? p.industry) === ind) bump(p.cat1 ?? '');
      }
      for (const r of treeRows ?? []) {
        if (!ind || (r['产业'] ?? '').trim() === ind) bump(r['配置1'] ?? '');
      }
      return [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en', { numeric: true }))
        .map(([v]) => v);
    },
    [dataEpoch, treeRows],
  );

  const prevGenOptionsFor = useCallback(
    (ind: string, brand: string, excludeModel?: string): { value: string; label: string; searchText: string }[] => {
      void dataEpoch;
      const brandCanon = normalizeBrandAlias(brand).toLowerCase();
      const excludeLow = (excludeModel ?? '').trim().toLowerCase();
      const map = new Map<string, { model: string; mkt: string }>();
      const push = (m: string, mkt: string) => {
        const model = m.trim();
        if (!model || (excludeLow && model.toLowerCase() === excludeLow)) return;
        const k = model.toLowerCase();
        const existing = map.get(k);
        if (!existing) map.set(k, { model, mkt: mkt.trim() });
        else if (!existing.mkt && mkt.trim()) existing.mkt = mkt.trim();
      };
      for (const p of dimProduct) {
        if (ind && (INDUSTRY_LABELS[p.industry] ?? p.industry) !== ind) continue;
        if (brandCanon && normalizeBrandAlias(p.brand).toLowerCase() !== brandCanon) continue;
        push(p.model_name, p.marketing_name ?? '');
      }
      for (const r of treeRows ?? []) {
        if (ind && (r['产业'] ?? '').trim() !== ind) continue;
        if (brandCanon && normalizeBrandAlias(r['品牌'] ?? '').toLowerCase() !== brandCanon) continue;
        push(r['型号'] ?? '', r['传播名'] ?? '');
      }
      return [...map.values()]
        .sort((a, b) => a.model.localeCompare(b.model, 'en', { numeric: true }))
        .map(({ model, mkt }) => ({
          value: model,
          label: mkt && mkt !== model ? `${mkt}（${model}）` : model,
          searchText: `${model} ${mkt}`.toLowerCase(),
        }));
    },
    [dataEpoch, treeRows],
  );

  const openAddModal = (): void => {
    const brand = countryBrandFilter || '';
    setAddForm({
      产业: industry || DEFAULT_ADMIN_INDUSTRY,
      品牌: brand,
      系列: '',
      型号: '',
      传播名: '',
      配置1: '',
      配置2: '',
      配置3: '',
      配置4: '',
      上一代产品: '',
    });
    setAddOpen(true);
  };

  const submitAddProduct = async (): Promise<void> => {
    if (addBusyRef.current) return;
    const brand = addForm.品牌.trim();
    const model = addForm.型号.trim();
    if (!addForm.产业 || !brand || !model) {
      message.warning('请填写产业、品牌与型号');
      return;
    }
    // 同 产业 × 品牌 × 型号 × 配置 的变体（只差大小写 / 空格 / 标点）也拦住——此前只有服务端那句笼统的行键重复报错（审计 C-39）
    const cat1 = addForm.配置1.trim();
    const cat2 = addForm.配置2.trim();
    const cat3 = addForm.配置3.trim();
    const cat4 = addForm.配置4.trim();
    const dup = !cat4 && dimProduct.find(
      (p) =>
        (INDUSTRY_LABELS[p.industry] ?? p.industry) === addForm.产业 &&
        p.brand.toLowerCase() === brand.toLowerCase() &&
        nk(p.model_name) === nk(model) &&
        (p.cat1 ?? '').trim() === cat1 &&
        (p.cat2 ?? '').trim() === cat2 &&
        (p.cat3 ?? '').trim() === cat3,
    );
    if (dup) {
      message.warning(`产品树里已有「${brandLabelOf(dup.brand)} ${dup.model_name}」${[dup.cat1, dup.cat2, dup.cat3].filter(Boolean).join(' · ') ? `（${[dup.cat1, dup.cat2, dup.cat3].filter(Boolean).join(' · ')}）` : ''}，型号写法只差大小写 / 空格 / 标点`);
      return;
    }
    const rowDup = (treeRows ?? []).find(
      (r) =>
        (r['产业'] ?? '').trim() === addForm.产业 &&
        (r['品牌'] ?? '').trim().toLowerCase() === brand.toLowerCase() &&
        nk(r['型号'] ?? '') === nk(model) &&
        (r['配置1'] ?? '').trim() === cat1 &&
        (r['配置2'] ?? '').trim() === cat2 &&
        (r['配置3'] ?? '').trim() === cat3 &&
        (r['配置4'] ?? '').trim() === cat4,
    );
    if (rowDup) {
      message.warning(`产品树里已有「${brandLabelOf(rowDup['品牌'] ?? brand)} ${rowDup['型号'] ?? model}」${[rowDup['配置1'], rowDup['配置2'], rowDup['配置3'], rowDup['配置4']].filter(Boolean).join(' · ') ? `（${[rowDup['配置1'], rowDup['配置2'], rowDup['配置3'], rowDup['配置4']].filter(Boolean).join(' · ')}）` : ''}`);
      return;
    }
    addBusyRef.current = true;
    setAddBusy(true);
    try {
      const row: TableRow = {
        产业: addForm.产业,
        品牌: brand,
        型号: model,
        系列: addForm.系列.trim(),
        传播名: addForm.传播名.trim(),
        配置1: cat1,
        配置2: cat2,
        配置3: cat3,
        配置4: cat4,
        上一代产品: addForm.上一代产品.trim(),
      };
      await writeRows('产品树', [row], [], `管理台-新增产品（${brand} ${model}）`);
      const refreshed = await refreshPack();
      const msg = refreshed.ok
        ? `已新增产品「${brandLabelOf(brand)} ${model}」，数据包已刷新`
        : `已新增产品「${brandLabelOf(brand)} ${model}」${refreshNote(refreshed)}`;
      if (refreshed.ok) message.success(msg);
      else message.warning(msg);
      setAddOpen(false);
      if (linkDraft.count > 0) {
        try {
          const t = await fetchAllRows('产品树');
          setTreeRows(t.rows);
          setCachedAdminTreeRows(t.rows);
          setMktOverrides(new Map());
        } catch (e) {
          setTreeRows(null);
          if (isServiceMode() && canEdit) setTreeError(apiErrorText(e));
        }
        setEpoch((n) => n + 1);
      } else {
        await reloadAll();
      }
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      addBusyRef.current = false;
      setAddBusy(false);
    }
  };

  const isTreeRowReferencedByPrices = useCallback(
    (r: TableRow): boolean => {
      void dataEpoch;
      const ind = (r['产业'] ?? '').trim();
      const brand = (r['品牌'] ?? '').trim().toUpperCase();
      const modelNk = nk(r['型号'] ?? '');
      const cfg = configKeyOf([r['配置1'], r['配置2'], r['配置3'], r['配置4']]);
      const pricedSkus = new Set(factPriceWeekly.filter((f) => f.price_local != null).map((f) => f.sku_id));
      return dimProduct.some((p) => {
        if (!pricedSkus.has(p.sku_id)) return false;
        const pInd = INDUSTRY_LABELS[p.industry] ?? p.industry;
        if (ind && pInd !== ind) return false;
        if (p.brand.toUpperCase() !== brand || nk(p.model_name) !== modelNk) return false;
        if (!cfg) return true;
        return configKeyOf([p.cat1, p.cat2, p.cat3]) === cfg;
      });
    },
    [dataEpoch],
  );

  const openEditTreeModal = useCallback(
    (target: EditTreeTarget): void => {
      const matched = (treeRows ?? []).filter(
        (r) =>
          (r['品牌'] ?? '').trim().toLowerCase() === target.brand.toLowerCase() &&
          (r['型号'] ?? '').trim() === target.model &&
          (!target.industry || (r['产业'] ?? '').trim() === target.industry),
      );
      if (!matched.length) {
        message.warning('产品树表中暂未找到该型号记录');
        return;
      }
      const exactCfg =
        target.config != null
          ? matched.find((r) => configKeyOf([r['配置1'], r['配置2'], r['配置3'], r['配置4']]) === target.config)
          : undefined;
      const picked = exactCfg ?? matched[0];
      setEditTreeOpen({
        rows: matched,
        selectedRowId: picked['行ID'] ?? '',
        industry: (picked['产业'] ?? '').trim() || target.industry || industry,
        brand: (picked['品牌'] ?? '').trim() || target.brand,
        model: (picked['型号'] ?? '').trim() || target.model,
        系列: picked['系列'] ?? '',
        传播名: picked['传播名'] ?? '',
        配置1: picked['配置1'] ?? '',
        配置2: picked['配置2'] ?? '',
        配置3: picked['配置3'] ?? '',
        配置4: picked['配置4'] ?? '',
        上一代产品: picked['上一代产品'] ?? '',
      });
    },
    [treeRows, industry, message],
  );

  const submitEditTreeModal = async (): Promise<void> => {
    if (!editTreeOpen || editTreeBusy || editTreeBusyRef.current) return;
    const picked =
      editTreeOpen.rows.find((r) => (r['行ID'] ?? '') === editTreeOpen.selectedRowId) ?? editTreeOpen.rows[0];
    if (!picked) return;
    editTreeBusyRef.current = true;
    setEditTreeBusy(true);
    try {
      const nextSeries = editTreeOpen.系列.trim();
      const nextMkt = editTreeOpen.传播名.trim();
      const nextPrev = editTreeOpen.上一代产品.trim();
      const upserts = editTreeOpen.rows.map((r) => {
        const isCurrent = (r['行ID'] ?? '') === (picked['行ID'] ?? '');
        return {
          ...r,
          系列: nextSeries,
          传播名: nextMkt,
          上一代产品: nextPrev,
          ...(isCurrent
            ? {
                配置1: editTreeOpen.配置1.trim(),
                配置2: editTreeOpen.配置2.trim(),
                配置3: editTreeOpen.配置3.trim(),
                配置4: editTreeOpen.配置4.trim(),
              }
            : {}),
        };
      });
      await writeRows('产品树', upserts, [], `管理台-编辑产品树（${editTreeOpen.brand} ${editTreeOpen.model}）`);
      const refreshed = await refreshPack();
      message.success(`已更新产品树规格信息${refreshNote(refreshed)}`);
      setEditTreeOpen(null);
      if (linkDraft.count > 0) {
        const t = await fetchAllRows('产品树').catch(() => null);
        if (t) {
          setTreeRows(t.rows);
          setCachedAdminTreeRows(t.rows);
          setMktOverrides(new Map());
        }
        setEpoch((n) => n + 1);
      } else {
        await reloadAll();
      }
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      editTreeBusyRef.current = false;
      setEditTreeBusy(false);
    }
  };

  const deleteEditTreeRow = async (): Promise<void> => {
    if (!editTreeOpen || editTreeBusy || editTreeBusyRef.current) return;
    const picked =
      editTreeOpen.rows.find((r) => (r['行ID'] ?? '') === editTreeOpen.selectedRowId) ?? editTreeOpen.rows[0];
    if (!picked || !(picked['行ID'] ?? '').trim()) return;
    if (isTreeRowReferencedByPrices(picked)) {
      message.warning('该产品规格已有价格数据引用，不可直接从产品树删除');
      return;
    }
    editTreeBusyRef.current = true;
    setEditTreeBusy(true);
    try {
      const rowId = (picked['行ID'] ?? '').trim();
      await writeRows('产品树', [], [rowId], `管理台-删除未引用产品树规格（${editTreeOpen.brand} ${editTreeOpen.model}）`);
      const refreshed = await refreshPack();
      message.success(`已删除未引用规格「${brandLabelOf(editTreeOpen.brand)} ${editTreeOpen.model}」${refreshNote(refreshed)}`);
      setEditTreeOpen(null);
      if (linkDraft.count > 0) {
        const t = await fetchAllRows('产品树').catch(() => null);
        if (t) {
          setTreeRows(t.rows);
          setCachedAdminTreeRows(t.rows);
        }
        setEpoch((n) => n + 1);
      } else {
        await reloadAll();
      }
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      editTreeBusyRef.current = false;
      setEditTreeBusy(false);
    }
  };

  const jumpToAddLink = useCallback(
    (target: JumpToLinkTarget): void => {
      const targetCc = target.country || country || firstCountry();
      const targetPlat = (target.platform ?? '').trim();
      const cfgParts = (target.config ?? '').split(' / ').map((s) => s.trim());
      setDetailCountry(targetCc);
      setDetailBrand(target.brand);
      setDetailPlatform(targetPlat);
      setDetailMissingLinkOnly(false);
      setDetailUnmaintainedOnly(false);
      setQuery(target.model);
      setDetailPage(1);
      setView('detail');

      const existing = linkDraft.rows.find((r) => {
        if ((r['国家'] ?? '') !== targetCc) return false;
        if ((r['产业'] ?? '') !== industry) return false;
        if ((r['品牌'] ?? '') !== target.brand || (r['型号'] ?? '') !== target.model) return false;
        if (targetPlat && (r['平台'] ?? '') !== targetPlat) return false;
        if (target.config != null && configKeyOf([r['配置1'], r['配置2'], r['配置3'], r['配置4']]) !== target.config) {
          return false;
        }
        return true;
      });
      if (existing) {
        setFocusEditLinkKey(rowKeyOf(existing));
      } else if (canEdit && isServiceMode()) {
        const defaultPlat =
          targetPlat ||
          dimRegion.find((r) => r.country_code === targetCc)?.default_platform ||
          '';
        const newKey = linkDraft.add({
          国家: targetCc,
          产业: industry || DEFAULT_ADMIN_INDUSTRY,
          平台: defaultPlat,
          品牌: target.brand,
          型号: target.model,
          配置1: cfgParts[0] ?? '',
          配置2: cfgParts[1] ?? '',
          配置3: cfgParts[2] ?? '',
          配置4: cfgParts[3] ?? '',
          网络制式: '',
          材质: '',
          链接: '',
          链接来源: '人工',
          备注: '',
        });
        setFocusEditLinkKey(newKey);
      }
    },
    [country, industry, linkDraft, canEdit],
  );

  const matrix: CoverageMatrix = useMemo(() => {
    void dataEpoch;
    return buildCoverageMatrix({
      regions: dimRegion,
      products: dimProduct,
      channels: dimChannel,
      facts: factPriceWeekly,
      linkRows: effectiveLinkRows,
      industry,
      treeRows: treeRows ?? undefined,
    });
  }, [effectiveLinkRows, industry, treeRows, dataEpoch]);

  // 当前产业下各国的「平台覆盖」；顶部只用当前选中的这一国（2026-12-03 Eason：上面已经选了国家，
  // 下面只显示单国家的内容，不出各国家 / 地区部矩阵——暂时没有「全选一个地区部」的选项）
  const industryCountryPlatforms = useMemo(() => {
    void dataEpoch;
    return buildIndustryCountryPlatforms(industry);
  }, [industry, dataEpoch]);
  const activeCountryOverview = useMemo(
    () => industryCountryPlatforms.find((c) => c.countryCode === country) ?? null,
    [industryCountryPlatforms, country],
  );
  const activePlatforms = activeCountryOverview?.platforms ?? [];

  const hits = useMemo(() => (query.trim() ? searchCoverage(matrix, query) : null), [matrix, query]);
  const effectiveExpanded = useMemo(() => (hits ? new Set([...expanded, ...hits]) : expanded), [expanded, hits]);
  const flat = useMemo(() => {
    const out: FlatRow[] = [];
    flatten(matrix.rows, effectiveExpanded, hits, out);
    return out;
  }, [matrix, effectiveExpanded, hits]);

  const toggle = (key: string): void =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const cellCount = (row: CoverageRow, cc: string): number => {
    const c = row.cells.get(cc);
    if (!c) return 0;
    return row.level === '型号' ? c.configs : c.models;
  };

  const columns: ColumnsType<FlatRow> = [
    {
      title: '品牌 / 系列 / 型号',
      dataIndex: 'name',
      key: 'node',
      fixed: 'left',
      width: 220,
      onCell: (r) => ({
        'data-testid': 'coverage-node',
        'data-node-key': r.row.key,
        onClick: r.hasKids ? () => toggle(r.row.key) : undefined,
        style: { cursor: r.hasKids ? 'pointer' : 'default' },
      } as React.HTMLAttributes<HTMLElement>),
      render: (_: unknown, r) => (
        <RowName
          flat={r}
          expanded={effectiveExpanded.has(r.row.key)}
          onToggle={toggle}
          hit={!!hits?.has(r.row.key)}
          canEditTree={canEdit && isServiceMode() && treeRows != null}
          defaultCountry={country}
          industry={industry}
          onEditTree={openEditTreeModal}
          onJumpToAddLink={jumpToAddLink}
        />
      ),
    },
    {
      title: '传播名',
      key: 'marketingName',
      fixed: 'left',
      width: 170,
      render: (_: unknown, r) => {
        if (r.row.level !== '型号') return null;
        const [brand = '', , model = r.row.name] = r.row.key.split('\u001f');
        const val = marketing.resolve(industry, brand, model, r.row.display !== r.row.name ? r.row.display : '');
        const editKey = `matrix:${r.row.key}`;
        return (
          <MarketingNameCell
            cellKey={editKey}
            model={model}
            value={val}
            editable={marketing.editable}
            editing={marketing.editing?.key === editKey ? { value: marketing.editing.value } : null}
            saving={marketing.saving}
            onStart={() => marketing.start(editKey, industry, brand, model, val)}
            onChange={(v) => marketing.change(editKey, v)}
            onDone={(save) => marketing.done(editKey, save)}
          />
        );
      },
    },
    ...matrix.countries.map(({ code, name }) => ({
      title: <span title={name}>{name}</span>,
      key: code,
      width: 76,
      align: 'right' as const,
      onHeaderCell: () => ({ 'data-testid': `coverage-head-${code}` } as React.HTMLAttributes<HTMLElement>),
      onCell: (r: FlatRow): React.HTMLAttributes<HTMLElement> => {
        const n = cellCount(r.row, code);
        const on = !!cell && cell.rowKey === r.row.key && cell.country === code;
        // 有数的格子是键盘可达的按钮：Tab 到格子上回车 / 空格选中看明细（审计 C-40）
        return {
          'data-testid': 'coverage-cell',
          'data-node-key': r.row.key,
          'data-country': code,
          'data-count': n,
          role: n > 0 ? 'button' : undefined,
          tabIndex: n > 0 ? 0 : undefined,
          'aria-pressed': n > 0 ? on : undefined,
          'aria-label': n > 0 ? `${displayName(r.row)} · ${name}，${n} 个，查看明细` : undefined,
          onClick: n > 0 ? () => setCell({ rowKey: r.row.key, country: code }) : undefined,
          onKeyDown: n > 0
            ? (e: React.KeyboardEvent<HTMLElement>) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setCell({ rowKey: r.row.key, country: code });
                }
              }
            : undefined,
          style: { cursor: n > 0 ? 'pointer' : 'default', background: on ? selectSoft : undefined, color: on ? selectSoftInk : undefined },
        } as React.HTMLAttributes<HTMLElement>;
      },
      render: (_: unknown, r: FlatRow) => {
        const n = cellCount(r.row, code);
        if (!n) return null;
        return (
          <span className="tnum" style={numStyle} data-testid="coverage-count">
            {formatInt(n)}
          </span>
        );
      },
    })),
  ];

  const cellRow = cell ? flat.find((f) => f.row.key === cell.rowKey)?.row ?? null : null;
  const detailUnits = useMemo(() => (cell ? coverageDetail(matrix, cell.rowKey, cell.country) : []), [matrix, cell]);
  const detail = useMemo(
    () => (onlyNoLink ? detailUnits.filter((u) => (u.cells.get(cell?.country ?? '')?.links.length ?? 0) === 0) : detailUnits),
    [detailUnits, onlyNoLink, cell],
  );
  const noLinkCount = detailUnits.filter((u) => (u.cells.get(cell?.country ?? '')?.links.length ?? 0) === 0).length;
  const cellTitle = cell
    ? `${cellRow ? `${cellRow.level}「${displayName(cellRow)}」` : ''} · ${countryNameOf(cell.country)}`
    : '';

  // 明细表格模式（链接运营表合入 + 0 价预录入产品树规格虚拟行）筛选集合与选项
  const zeroPriceVirtualLinkRows = useMemo<TableRow[]>(() => {
    void dataEpoch;
    if (!treeRows?.length) return [];
    const zeroEntries = extractZeroPriceTreeEntries({
      products: dimProduct,
      facts: factPriceWeekly,
      treeRows,
      industry,
    });
    if (!zeroEntries.length) return [];
    const targetCc = detailCountry || country || firstCountry();
    const defaultPlat = dimRegion.find((r) => r.country_code === targetCc)?.default_platform ?? '';
    const existingSpecs = new Set(
      linkDraft.rows.map((r) =>
        [
          (r['产业'] ?? '').trim(),
          (r['品牌'] ?? '').trim().toUpperCase(),
          nk(r['型号'] ?? ''),
          configKeyOf([r['配置1'], r['配置2'], r['配置3'], r['配置4']]),
        ].join('\u001f'),
      ),
    );
    const out: TableRow[] = [];
    for (const z of zeroEntries) {
      const sig = [z.industry, z.brand.toUpperCase(), nk(z.model), z.config].join('\u001f');
      if (existingSpecs.has(sig)) continue;
      out.push({
        行ID: `__tree_virtual_${z.rowId || `${z.brand}_${z.model}_${z.config}`}`,
        __virtualTreeRow: '1',
        国家: targetCc,
        产业: z.industry,
        平台: defaultPlat,
        品牌: z.brand,
        型号: z.model,
        系列: z.series,
        配置1: z.cfg1,
        配置2: z.cfg2,
        配置3: z.cfg3,
        配置4: z.cfg4,
        网络制式: '',
        材质: '',
        链接: '',
        链接来源: '',
        备注: '',
      });
    }
    return out;
  }, [treeRows, industry, detailCountry, country, linkDraft.rows, dataEpoch]);

  const detailIndustryRows = useMemo(
    () => [
      ...linkDraft.rows.filter((r) => {
        const k = rowKeyOf(r);
        return (
          k.startsWith('__new_') ||
          linkDraft.dirtyKeys.has(k) ||
          linkDraft.results.has(k) ||
          !industry ||
          (r['产业'] ?? '') === industry
        );
      }),
      ...zeroPriceVirtualLinkRows,
    ],
    [linkDraft.rows, linkDraft.dirtyKeys, linkDraft.results, industry, zeroPriceVirtualLinkRows],
  );
  const detailBrands = useMemo(
    () => [...new Set(detailIndustryRows.map((r) => (r['品牌'] ?? '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'en')),
    [detailIndustryRows],
  );
  const detailPlatforms = useMemo(
    () =>
      [
        ...new Set(
          detailIndustryRows
            .filter((r) => !detailCountry || (r['国家'] ?? '') === detailCountry)
            .map((r) => (r['平台'] ?? '').trim())
            .filter(Boolean),
        ),
      ].sort((a, b) => a.localeCompare(b, 'en')),
    [detailIndustryRows, detailCountry],
  );
  const seriesByModel = useMemo(() => {
    void dataEpoch;
    return buildSeriesLookup(dimProduct);
  }, [dataEpoch]);
  const filterDetailRowsSource = useCallback(
    (source: TableRow[], excludeNew = false): TableRow[] => {
      const qLower = query.trim().toLowerCase();
      return source.filter((r) => {
        const k = rowKeyOf(r);
        const isVirtual = r['__virtualTreeRow'] === '1' || k.startsWith('__tree_virtual_');
        if (excludeNew && isVirtual) return false;
        const isNew = k.startsWith('__new_');
        if (isNew) return !excludeNew;
        if (!excludeNew && (linkDraft.dirtyKeys.has(k) || linkDraft.results.has(k))) return true;
        if (industry && (r['产业'] ?? '') !== industry) return false;
        if (detailCountry && (r['国家'] ?? '') !== detailCountry) return false;
        if (detailBrand && (r['品牌'] ?? '') !== detailBrand) return false;
        if (detailPlatform && (r['平台'] ?? '') !== detailPlatform) return false;
        if (detailMissingLinkOnly && linkCountOf(r) > 0) return false;
        const mkt = marketing.resolve((r['产业'] ?? '').trim() || industry, r['品牌'] ?? '', r['型号'] ?? '', '');
        if (detailUnmaintainedOnly && mkt.trim() !== '') return false;
        if (!qLower) return true;
        const series =
          (r['系列'] ?? '').trim() ||
          seriesByModel.get([(r['产业'] ?? '').trim() || industry, r['品牌'] ?? '', r['型号'] ?? ''].join('\u001f')) ||
          seriesByModel.get(['', r['品牌'] ?? '', r['型号'] ?? ''].join('\u001f')) ||
          '';
        return (
          (r['行ID'] ?? '').toLowerCase().includes(qLower) ||
          (r['品牌'] ?? '').toLowerCase().includes(qLower) ||
          brandLabelOf(r['品牌'] ?? '').toLowerCase().includes(qLower) ||
          (r['型号'] ?? '').toLowerCase().includes(qLower) ||
          mkt.toLowerCase().includes(qLower) ||
          series.toLowerCase().includes(qLower) ||
          (r['平台'] ?? '').toLowerCase().includes(qLower) ||
          (r['备注'] ?? '').toLowerCase().includes(qLower) ||
          linkUrlsOf(r).some((u) => u.toLowerCase().includes(qLower))
        );
      });
    },
    [industry, detailCountry, detailBrand, detailPlatform, detailMissingLinkOnly, detailUnmaintainedOnly, query, marketing, seriesByModel, linkDraft.dirtyKeys, linkDraft.results],
  );
  const detailFilteredRows = useMemo(
    () => filterDetailRowsSource(detailIndustryRows, false),
    [filterDetailRowsSource, detailIndustryRows],
  );

  const detailPriceLookup = useMemo(() => {
    void dataEpoch;
    if (view !== 'detail') return new Map<string, LatestPriceEntry>();
    return buildPriceLookup(detailCountry || undefined, industry || undefined);
  }, [view, detailCountry, industry, dataEpoch]);

  const addLinkRow = (): void => {
    linkDraft.add({
      国家: detailCountry || country || firstCountry(),
      产业: industry || DEFAULT_ADMIN_INDUSTRY,
      平台: detailPlatform || '',
      品牌: detailBrand || '',
      型号: '',
      配置1: '',
      配置2: '',
      配置3: '',
      配置4: '',
      网络制式: '',
      材质: '',
      链接: '',
      链接来源: '人工',
      备注: '',
    });
    setDetailPage(1);
  };

  const handleSyncLinks = async (): Promise<void> => {
    if (linkMutationBusyRef.current) return;
    if (linkDraft.count > 0 && !window.confirm(`当前有 ${linkDraft.count} 处未保存修改，同步将重新拉取最新链接并丢弃草稿。继续？`)) return;
    if (linkMutationBusyRef.current) return;
    linkMutationBusyRef.current = true;
    setSyncingLinks(true);
    try {
      const res = await syncLinksFromPrices();
      const refreshed = await refreshPack();
      await reloadAll();
      const msg = `已同步最新链接：新增 ${res.created} 条，更新 ${res.updated} 条，保留人工 ${res.preservedManual} 条${refreshNote(refreshed)}`;
      if (refreshed.ok) message.success(msg);
      else message.warning(msg);
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      linkMutationBusyRef.current = false;
      setSyncingLinks(false);
    }
  };

  const saveLinkDraft = async (): Promise<void> => {
    if (linkMutationBusyRef.current) return;
    linkMutationBusyRef.current = true;
    try {
      const r = await linkDraft.save(`管理台-链接运营表（${linkDraft.count} 处）`);
      if (r.ok) {
        const tail = r.refreshed ? refreshNote(r.refreshed) : '';
        const msg = `已保存链接运营表${r.backupId ? `，备份编号 ${r.backupId}` : ''}${tail}`;
        if (r.refreshed && !r.refreshed.ok) message.warning(msg);
        else message.success(msg);
        const l = await fetchAllRows('链接运营表').catch(() => null);
        if (l) {
          setLinkRows(l.rows);
          setLinkBase(l.rows);
        }
        setEpoch((n) => n + 1);
      }
    } finally {
      linkMutationBusyRef.current = false;
    }
  };

  const detailExportQuery: QueryParams = useMemo(() => {
    const filters: Record<string, string> = {};
    if (detailCountry) filters['国家'] = detailCountry;
    if (industry) filters['产业'] = industry;
    if (detailBrand) filters['品牌'] = detailBrand;
    if (detailPlatform) filters['平台'] = detailPlatform;
    return { filters, q: query.trim() || undefined };
  }, [detailCountry, industry, detailBrand, detailPlatform, query]);

  const detailHasClientFilter = detailMissingLinkOnly || detailUnmaintainedOnly;
  const exportDetailFiltered = (format: 'xlsx' | 'csv'): void => {
    const savedFilteredRows = filterDetailRowsSource(linkRows ?? [], true);
    const cols = ['行ID', '国家', '产业', '平台', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '网络制式', '材质', '链接', '链接来源', '备注'];
    if (format === 'xlsx') {
      downloadXlsx(
        [{ name: '链接运营表', rows: [cols, ...savedFilteredRows.map((r) => cols.map((c) => r[c] ?? ''))], headerRows: 1 }],
        '链接运营表-筛选.xlsx',
      );
      return;
    }
    saveBlob(rowsToCsv(cols, savedFilteredRows, { excelSafe: true }), '链接运营表-筛选.csv');
  };

  const treeExportQuery: QueryParams = useMemo(() => {
    const filters: Record<string, string> = {};
    if (industry) filters['产业'] = industry;
    if (view === 'country' && countryBrandFilter) filters['品牌'] = countryBrandFilter;
    return { filters, q: query.trim() || undefined };
  }, [industry, view, countryBrandFilter, query]);

  const exportTreeFiltered = useCallback(
    (format: 'xlsx' | 'csv'): void => {
      const cols = ['行ID', '产业', '品牌', '型号', '系列', '传播名', '配置1', '配置2', '配置3', '配置4', '上一代产品'];
      const qNk = query.trim() ? nk(query) : '';
      const countryTreeForExport =
        view === 'country'
          ? buildCountryTree({
              country,
              industry,
              regions: dimRegion,
              products: dimProduct,
              channels: dimChannel,
              facts: factPriceWeekly,
              linkRows: effectiveLinkRows,
              treeRows: treeRows ?? undefined,
            })
          : null;
      const allowedModelsInCountry = countryTreeForExport
        ? new Set(
            countryTreeForExport.units
              .filter((u) => {
                if (countryBrandFilter && u.brand !== countryBrandFilter) return false;
                if (countryPlatformFilter && !u.platforms.includes(countryPlatformFilter)) return false;
                if (countryLinkFilter === 'nolink' && u.links.length > 0) return false;
                return true;
              })
              .map((u) => `${u.brand.toUpperCase()}\u001f${nk(u.model)}`),
          )
        : null;

      const sourceRows = treeRows ?? [];
      const filtered = sourceRows.filter((r) => {
        if (industry && (r['产业'] ?? '') !== industry) return false;
        if (view === 'country') {
          if (countryBrandFilter && (r['品牌'] ?? '') !== countryBrandFilter) return false;
          if (countryUnmaintainedOnly && (r['传播名'] ?? '').trim() !== '') return false;
          if (allowedModelsInCountry && !allowedModelsInCountry.has(`${(r['品牌'] ?? '').toUpperCase()}\u001f${nk(r['型号'] ?? '')}`)) {
            return false;
          }
        }
        if (qNk && !nk(r['型号'] ?? '').includes(qNk) && !nk(r['传播名'] ?? '').includes(qNk)) return false;
        return true;
      });
      const fileBase = view === 'country' ? `产品树-${country}-${industry}-筛选` : `产品树-${industry}-筛选`;
      if (format === 'xlsx') {
        downloadXlsx(
          [{ name: '产品树', rows: [cols, ...filtered.map((r) => cols.map((c) => r[c] ?? ''))], headerRows: 1 }],
          `${fileBase}.xlsx`,
        );
      } else {
        saveBlob(rowsToCsv(cols, filtered, { excelSafe: true }), `${fileBase}.csv`);
      }
    },
    [query, view, country, industry, effectiveLinkRows, treeRows, countryBrandFilter, countryPlatformFilter, countryLinkFilter, countryUnmaintainedOnly],
  );

  if (error && linkRows == null) {
    return (
      <AdminProvider>
        <Alert
          type="error"
          showIcon
          message={`链接运营表读取失败：${error}`}
          action={
            <Button size="small" onClick={() => void reloadAll()}>
              重试
            </Button>
          }
        />
      </AdminProvider>
    );
  }
  if (linkRows == null) {
    return (
      <AdminProvider>
        <Spin style={{ display: 'block', margin: `${space.xl}px auto` }} tip="正在读取链接运营表…">
          <div style={{ height: 80 }} />
        </Spin>
      </AdminProvider>
    );
  }

  const current = dimRegion.find((r) => r.country_code === country);
  const countryValue = current ? [current.region_code, current.country_code] : undefined;
  const detailCountries = countryOptions();

  return (
    <AdminProvider>
      <div className="lpl-admin-page">
        <AdminPageHeader
          title="产品覆盖"
          meta={
            view === 'country'
              ? `${countryNameOf(country)} · ${industry}`
              : view === 'product'
                ? `${industry} · ${formatInt(matrix.countries.length)} 国`
                : view === 'clean'
                  ? '型号明细编辑 · 系列整理 · 8 表级联更新'
                  : `${detailCountry ? countryNameOf(detailCountry) : '全部国家'} · ${industry} · ${formatInt(detailFilteredRows.length)} 行`
          }
          extra={
            <Space size={space.xs} wrap>
              <Segmented
                size="small"
                aria-label="查看视角"
                data-testid="coverage-view-mode"
                value={view}
                onChange={(v) => {
                  const nextView = v as 'country' | 'product' | 'detail' | 'clean';
                  if (nextView === 'detail') {
                    const targetCc = view === 'product' && cell?.country ? cell.country : country;
                    if (targetCc) setDetailCountry(targetCc);
                    if (view === 'country') {
                      if (countryBrandFilter) setDetailBrand(countryBrandFilter);
                      if (countryPlatformFilter) setDetailPlatform(countryPlatformFilter);
                      if (countryLinkFilter === 'nolink') setDetailMissingLinkOnly(true);
                      if (countryUnmaintainedOnly) setDetailUnmaintainedOnly(true);
                    }
                    setDetailPage(1);
                  } else if (nextView === 'country' && detailCountry) {
                    setCountry(detailCountry);
                  }
                  setView(nextView);
                }}
                options={[
                  { label: '按国家', value: 'country' },
                  { label: '按产品', value: 'product' },
                  { label: '明细表格', value: 'detail' },
                  { label: '产品树清洗', value: 'clean' },
                ]}
              />
              {canEdit && isServiceMode() && view === 'detail' && (
                <>
                  <Button
                    size="small"
                    icon={<SyncOutlined />}
                    loading={syncingLinks}
                    onClick={() => void handleSyncLinks()}
                    data-testid="sync-links-btn"
                  >
                    同步最新链接
                  </Button>
                  <Button size="small" type="primary" icon={<PlusOutlined />} onClick={addLinkRow} data-testid="add-link-row-btn">
                    新增链接行
                  </Button>
                </>
              )}
              {canEdit && isServiceMode() && (view === 'country' || view === 'product') && (
                <Button size="small" type="primary" icon={<PlusOutlined />} onClick={openAddModal}>
                  新增产品
                </Button>
              )}
              {view === 'detail' ? (
                <TableQuickIO
                  table="链接运营表"
                  extraTables={['产品树']}
                  canEdit={canEdit}
                  filteredQuery={detailExportQuery}
                  onExportFiltered={detailHasClientFilter ? exportDetailFiltered : undefined}
                  unsavedCount={linkDraft.count}
                  onImported={async () => {
                    if (linkDraft.count > 0 && !window.confirm(`有 ${linkDraft.count} 处未保存修改，导入刷新后将丢失。确定刷新？`)) return;
                    await reloadAll();
                  }}
                />
              ) : view !== 'clean' ? (
                <TableQuickIO
                  table="产品树"
                  extraTables={['链接运营表']}
                  canEdit={canEdit}
                  filteredQuery={treeExportQuery}
                  onExportFiltered={treeRows != null ? exportTreeFiltered : undefined}
                  unsavedCount={linkDraft.count}
                  onImported={async () => {
                    if (linkDraft.count > 0 && !window.confirm(`有 ${linkDraft.count} 处未保存修改，导入刷新后将丢失。确定刷新？`)) return;
                    await reloadAll();
                  }}
                />
              ) : null}
            </Space>
          }
        />

        {/* 统一筛选条（按国家 / 按产品 / 明细表格三视角均配完整筛选器；产品树清洗自带独立筛选条） */}
        {view !== 'clean' && (
        <AdminFilterBar>
          {view === 'country' && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: space.xs }}>
              <span style={{ fontSize: adminFont.body, color: color.mute }}>国家</span>
              <span style={{ width: 134 }} data-testid="coverage-country-box">
                <RegionCountrySelect
                  size="small"
                  ariaLabel="国家"
                  value={countryValue}
                  placeholder="选择国家"
                  onChange={(path) => {
                    const code = path[path.length - 1];
                    if (typeof code === 'string') {
                      setCountry(code);
                      onScopeChange?.({ countryCode: code });
                      setCountryBrandFilter('');
                      setCountryPlatformFilter('');
                    }
                  }}
                />
              </span>
            </span>
          )}
          {view === 'detail' && (
            <Select
              size="small"
              popupMatchSelectWidth={false}
              aria-label="国家筛选"
              value={detailCountry}
              onChange={(v) => {
                setDetailCountry(v);
                if (v) {
                  setCountry(v);
                  onScopeChange?.({ countryCode: v });
                }
                setDetailPlatform('');
                setDetailPage(1);
              }}
              style={{ width: 112 }}
              showSearch
              optionFilterProp="label"
              options={[{ value: '', label: '全部国家' }, ...detailCountries]}
            />
          )}
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: space.xs }}>
            <span style={{ fontSize: adminFont.body, color: color.mute }}>产业</span>
            <Segmented
              size="small"
              aria-label="产业"
              value={industry}
              onChange={(v) => {
                const next = String(v);
                setIndustry(next);
                const entry = ADMIN_INDUSTRY_ENTRIES.find(([, label]) => label === next);
                if (entry) onScopeChange?.({ industry: entry[0] });
                setCell(null);
                setCountryBrandFilter('');
                setCountryPlatformFilter('');
                setDetailBrand('');
                setDetailPlatform('');
                setDetailPage(1);
              }}
              options={ADMIN_INDUSTRIES.map((x) => ({ label: x, value: x }))}
            />
          </span>
          {view === 'country' && (
            <>
              <Select
                size="small"
                aria-label="品牌筛选"
                popupMatchSelectWidth={false}
                value={countryBrandFilter}
                onChange={setCountryBrandFilter}
                style={{ width: 104 }}
                options={[{ value: '', label: '全部品牌' }, ...countryBrands.map((b) => ({ value: b, label: brandLabelOf(b) }))]}
                showSearch
                optionFilterProp="label"
              />
              <Select
                size="small"
                aria-label="平台筛选"
                popupMatchSelectWidth={false}
                value={countryPlatformFilter}
                onChange={setCountryPlatformFilter}
                style={{ width: 108 }}
                options={[{ value: '', label: '全部平台' }, ...countryPlatforms.map((p) => ({ value: p, label: p }))]}
                showSearch
                optionFilterProp="label"
              />
              <Segmented
                size="small"
                aria-label="链接状态"
                value={countryLinkFilter}
                onChange={(v) => setCountryLinkFilter(v as 'all' | 'nolink')}
                options={[
                  { label: '全部', value: 'all' },
                  { label: '缺链接', value: 'nolink' },
                ]}
              />
              <Checkbox
                checked={countryUnmaintainedOnly}
                onChange={(e) => setCountryUnmaintainedOnly(e.target.checked)}
                data-testid="coverage-unmaintained-toggle"
              >
                <span style={{ fontSize: adminFont.body }}>只看未维护传播名</span>
              </Checkbox>
            </>
          )}
          {view === 'detail' && (
            <>
              <Select
                size="small"
                aria-label="品牌筛选"
                popupMatchSelectWidth={false}
                value={detailBrand}
                onChange={(v) => {
                  setDetailBrand(v);
                  setDetailPage(1);
                }}
                style={{ width: 108 }}
                options={[{ value: '', label: '全部品牌' }, ...detailBrands.map((b) => ({ value: b, label: brandLabelOf(b) }))]}
                showSearch
                optionFilterProp="label"
              />
              <Select
                size="small"
                aria-label="平台筛选"
                popupMatchSelectWidth={false}
                value={detailPlatform}
                onChange={(v) => {
                  setDetailPlatform(v);
                  setDetailPage(1);
                }}
                style={{ width: 112 }}
                options={[{ value: '', label: '全部平台' }, ...detailPlatforms.map((p) => ({ value: p, label: p }))]}
                showSearch
                optionFilterProp="label"
              />
              <Checkbox
                checked={detailMissingLinkOnly}
                onChange={(e) => {
                  setDetailMissingLinkOnly(e.target.checked);
                  setDetailPage(1);
                }}
                data-testid="detail-missing-link-toggle"
              >
                <span style={{ fontSize: adminFont.body }}>只看缺链接</span>
              </Checkbox>
              <Checkbox
                checked={detailUnmaintainedOnly}
                onChange={(e) => {
                  setDetailUnmaintainedOnly(e.target.checked);
                  setDetailPage(1);
                }}
                data-testid="detail-unmaintained-toggle"
              >
                <span style={{ fontSize: adminFont.body }}>只看未维护传播名</span>
              </Checkbox>
            </>
          )}
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索型号"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (view === 'detail') setDetailPage(1);
            }}
            aria-label="搜索型号"
            style={{ width: 190 }}
          />
        </AdminFilterBar>
        )}

        {view === 'clean' ? (
          <Suspense fallback={<div style={{ padding: space.lg, textAlign: 'center' }}><Spin /></div>}>
            <TaxonomyCleanPanel
              canEdit={canEdit}
              reloadToken={dataEpoch}
              onMutated={async (info) => {
                if (!info?.refreshed) await refreshPack();
                await reloadAll();
              }}
            />
          </Suspense>
        ) : (
        <div className="lpl-admin-content-pad">
          {error && (
            <Alert
              type="error"
              showIcon
              message={`链接运营表读取失败：${error}`}
              action={
                <Button size="small" onClick={() => void reloadAll()}>
                  重试
                </Button>
              }
              style={{ marginBottom: space.md }}
            />
          )}
          {treeError && (
            <Alert
              type="warning"
              showIcon
              message={`产品树读取失败（暂不可编辑传播名）：${treeError}`}
              action={
                <Button size="small" onClick={() => void reloadAll()}>
                  重试
                </Button>
              }
              style={{ marginBottom: space.md }}
            />
          )}
          {canEdit && isServiceMode() && (
            <DirtyBar count={linkDraft.count} saving={linkDraft.saving} onSave={() => void saveLinkDraft()} onDiscard={linkDraft.discard} />
          )}
          {linkDraft.error && <Alert type="error" showIcon message={linkDraft.error} style={{ marginBottom: space.md }} />}

          {view === 'country' ? (
            <>
              {/* 当前国家的平台小卡片 */}
              {activePlatforms.length > 0 && (
                <div data-testid="country-platform-overview" style={{ marginBottom: space.md }}>
                  <div data-testid="active-country-platforms" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    <PlatformCard
                      testId="country-platform-card-all"
                      name="全部平台"
                      active={!countryPlatformFilter}
                      sub={`${activePlatforms.length} 个平台 · ${formatInt(activeCountryOverview?.modelCount ?? 0)} 款型号`}
                      title={`${activeCountryOverview?.countryName ?? country} · ${industry}：共 ${activePlatforms.length} 个平台`}
                      onClick={() => setCountryPlatformFilter('')}
                    />
                    {activePlatforms.map((pf) => {
                      const active = countryPlatformFilter === pf.name;
                      return (
                        <PlatformCard
                          key={pf.name}
                          testId={`country-platform-card-${pf.name}`}
                          name={pf.name}
                          tag={pf.isDefault ? '默认' : ''}
                          active={active}
                          sub={`${formatInt(pf.modelCount)} 款型号 · ${formatInt(pf.rowCount)} 条价格行`}
                          title={`${activeCountryOverview?.countryName ?? country} · ${pf.name}${pf.isDefault ? '（默认主力平台）' : ''} · ${formatInt(pf.modelCount)} 款型号${pf.latestWeek ? ` · 最新 ${weekLabel(pf.latestWeek)}` : ''}`}
                          onClick={() => setCountryPlatformFilter(active ? '' : pf.name)}
                        />
                      );
                    })}
                  </div>
                </div>
              )}

              <CountryTreeView
                country={country}
                industry={industry}
                brandFilter={countryBrandFilter}
                platformFilter={countryPlatformFilter}
                linkFilter={countryLinkFilter}
                unmaintainedOnly={countryUnmaintainedOnly}
                searchQuery={query}
                linkRows={effectiveLinkRows}
                treeRows={treeRows ?? undefined}
                epoch={dataEpoch}
                marketing={marketing}
                canEditTree={canEdit && isServiceMode() && treeRows != null}
                onEditTree={openEditTreeModal}
                onJumpToAddLink={jumpToAddLink}
                onBrandsReady={setCountryBrands}
                onPlatformsReady={setCountryPlatforms}
              />
            </>
          ) : view === 'product' ? (
            <Table<FlatRow>
              className="lpl-admin-table"
              size="small"
              rowKey={(r) => r.row.key}
              dataSource={flat}
              scroll={{ x: 220 + 170 + matrix.countries.length * 76, y: 432 }}
              pagination={false}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={query ? '没有匹配的型号' : '没有数据'} /> }}
              columns={columns}
            />
          ) : (
            <LinkDetailView
              rows={detailFilteredRows}
              draft={linkDraft}
              canEdit={canEdit && isServiceMode()}
              canEditTree={canEdit && isServiceMode() && treeRows != null}
              onEditTree={openEditTreeModal}
              focusEditLinkKey={focusEditLinkKey}
              onConsumeFocusEditLinkKey={() => setFocusEditLinkKey(null)}
              page={detailPage}
              onPageChange={setDetailPage}
              countries={detailCountries}
              brandsForIndustry={brandsForIndustry}
              spec1SuggestionsFor={spec1SuggestionsFor}
              industry={industry}
              marketing={marketing}
              seriesByModel={seriesByModel}
              prevGenMap={treePrevGenByKey}
              priceLookup={detailPriceLookup}
            />
          )}
        </div>
        )}

        {view === 'product' && (
          <DetailPanel
            cell={cell}
            title={cellTitle}
            industry={industry}
            units={detail}
            onlyNoLink={onlyNoLink}
            onOnlyNoLink={setOnlyNoLink}
            noLinkCount={noLinkCount}
            marketing={marketing}
            canEditTree={canEdit && isServiceMode() && treeRows != null}
            onEditTree={openEditTreeModal}
            onJumpToAddLink={jumpToAddLink}
            epoch={dataEpoch}
          />
        )}
      </div>

      {/* 新增产品弹窗（直接写入产品树表） */}
      <Modal
        title="新增产品"
        open={addOpen}
        onCancel={() => {
          if (!addBusy) setAddOpen(false);
        }}
        onOk={() => void submitAddProduct()}
        okText="保存并刷新"
        cancelText="取消"
        cancelButtonProps={{ disabled: addBusy }}
        closable={!addBusy}
        maskClosable={!addBusy}
        keyboard={!addBusy}
        confirmLoading={addBusy}
        width={520}
        destroyOnHidden
      >
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.md, fontSize: adminFont.body }}>
          <div style={formSectionHeaderStyle}>
            <span>必填信息</span>
            <span style={{ fontWeight: 400, color: color.mute }}>带 * 为必填项</span>
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.body, marginBottom: 4 }}>
              产业<ReqStar />
            </div>
            <Select
              size="small"
              popupMatchSelectWidth={false}
              aria-label="产业"
              style={{ width: '100%' }}
              value={addForm.产业}
              onChange={(v) => setAddForm((f) => ({ ...f, 产业: v }))}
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
              <Input size="small" aria-label="品牌" placeholder="品牌" />
            </AutoComplete>
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <div style={{ fontSize: adminFont.note, color: color.body, marginBottom: 4 }}>
              型号<ReqStar />
              <span style={{ color: color.mute, marginLeft: 4 }}>（优先从已有标准名选取）</span>
            </div>
            <CanonicalModelSelect
              value={addForm.型号}
              onChange={(next) =>
                setAddForm((f) => {
                  const guessed = !f.系列.trim()
                    ? inferSeriesSuggestion({ industry: f.产业, brand: f.品牌, model: next })
                    : '';
                  return { ...f, 型号: next, ...(guessed ? { 系列: guessed } : {}) };
                })
              }
              onAdopt={(opt) =>
                setAddForm((f) => ({
                  ...f,
                  品牌: f.品牌 || opt.brand,
                  型号: opt.model,
                  传播名: opt.marketingName || f.传播名,
                  系列: opt.series || f.系列,
                }))
              }
              industry={addForm.产业}
              brand={addForm.品牌}
              treeRows={treeRows ?? undefined}
              placeholder="型号"
              ariaLabel="型号"
            />
          </div>
          <div style={{ ...formSectionHeaderStyle, borderTop: `1px solid ${color.hairline}`, paddingTop: space.sm, color: color.body }}>
            <span>选填信息</span>
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>所属系列（选填，留空 = 不指定系列）</div>
            <CanonicalSeriesSelect
              value={addForm.系列}
              industry={addForm.产业}
              brand={addForm.品牌}
              extraOptions={(treeRows ?? [])
                .filter(
                  (r) =>
                    (!addForm.产业 || (r['产业'] ?? '').trim() === addForm.产业) &&
                    (!addForm.品牌 || (r['品牌'] ?? '').trim().toUpperCase() === addForm.品牌.trim().toUpperCase()),
                )
                .map((r) => (r['系列'] ?? '').trim())
                .filter(Boolean)}
              placeholder="选择或输入系列（留空 = 不指定系列）"
              ariaLabel="系列"
              style={{ width: '100%' }}
              onChange={(next) => setAddForm((f) => ({ ...f, 系列: next }))}
            />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>传播名（选填）</div>
            <Input size="small" aria-label="传播名" value={addForm.传播名} onChange={(e) => setAddForm((f) => ({ ...f, 传播名: e.target.value }))} placeholder="脱离品牌易混淆时填写" />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>配置1（选填，PC 录入价格时必填）</div>
            <AutoComplete
              size="small"
              popupMatchSelectWidth={false}
              style={{ width: '100%' }}
              value={addForm.配置1}
              options={spec1SuggestionsFor(addForm.产业).map((s) => ({ value: s, label: s }))}
              filterOption={(input, opt) =>
                !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
              }
              onChange={(next) => setAddForm((f) => ({ ...f, 配置1: String(next ?? '') }))}
            >
              <Input size="small" aria-label="配置1" placeholder="如 12+512GB" />
            </AutoComplete>
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>配置2（选填）</div>
            <Input size="small" aria-label="配置2" value={addForm.配置2} onChange={(e) => setAddForm((f) => ({ ...f, 配置2: e.target.value }))} placeholder="如 46mm / Pro" />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>配置3（选填）</div>
            <Input size="small" aria-label="配置3" value={addForm.配置3} onChange={(e) => setAddForm((f) => ({ ...f, 配置3: e.target.value }))} placeholder="配置3" />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>配置4（选填）</div>
            <Input size="small" aria-label="配置4" value={addForm.配置4} onChange={(e) => setAddForm((f) => ({ ...f, 配置4: e.target.value }))} placeholder="配置4" />
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>上一代产品（选填）</div>
            <AutoComplete
              size="small"
              popupMatchSelectWidth={false}
              style={{ width: '100%' }}
              value={addForm.上一代产品}
              options={prevGenOptionsFor(addForm.产业, addForm.品牌, addForm.型号)}
              filterOption={(input, opt) => {
                const qLow = input.trim().toLowerCase();
                if (!qLow) return true;
                return String((opt as { searchText?: string } | undefined)?.searchText ?? opt?.value ?? '').includes(qLow);
              }}
              onChange={(next) => setAddForm((f) => ({ ...f, 上一代产品: String(next ?? '') }))}
            >
              <Input size="small" aria-label="上一代产品" placeholder="选择或输入同品牌上一代型号，如 Mate 70 Pro" />
            </AutoComplete>
          </div>
        </div>
      </Modal>

      {/* 编辑型号 / 规格弹窗（支持系列、配置1..4、上一代产品、传播名与删除未引用规格） */}
      <Modal
        title={editTreeOpen ? `编辑型号 / 规格 · ${brandLabelOf(editTreeOpen.brand)} ${editTreeOpen.model}` : '编辑型号 / 规格'}
        open={!!editTreeOpen}
        onCancel={() => {
          if (!editTreeBusy) setEditTreeOpen(null);
        }}
        closable={!editTreeBusy}
        maskClosable={!editTreeBusy}
        keyboard={!editTreeBusy}
        width={540}
        destroyOnHidden
        footer={
          editTreeOpen
            ? (() => {
                const picked =
                  editTreeOpen.rows.find((r) => (r['行ID'] ?? '') === editTreeOpen.selectedRowId) ??
                  editTreeOpen.rows[0];
                const referenced = picked ? isTreeRowReferencedByPrices(picked) : true;
                return (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: space.sm }}>
                    <Tooltip title={referenced ? '已有价格数据引用，不可直接从产品树删除' : '删除此条尚未关联价格的产品树规格'}>
                      <span>
                        <Button
                          size="small"
                          danger
                          icon={<DeleteOutlined />}
                          data-testid="delete-tree-product-btn"
                          disabled={referenced || editTreeBusy || !(picked?.['行ID'] ?? '').trim()}
                          onClick={() => void deleteEditTreeRow()}
                        >
                          删除此规格
                        </Button>
                      </span>
                    </Tooltip>
                    <Space size={space.xs}>
                      <Button size="small" disabled={editTreeBusy} onClick={() => setEditTreeOpen(null)}>
                        取消
                      </Button>
                      <Button
                        size="small"
                        type="primary"
                        data-testid="save-tree-product-btn"
                        loading={editTreeBusy}
                        onClick={() => void submitEditTreeModal()}
                      >
                        保存修改
                      </Button>
                    </Space>
                  </div>
                );
              })()
            : null
        }
      >
        {editTreeOpen && (
          <div data-testid="edit-tree-product-modal" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.md, fontSize: adminFont.body }}>
            {editTreeOpen.rows.length > 1 && (
              <div style={{ gridColumn: '1 / -1' }}>
                <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>选择要编辑的具体规格行</div>
                <Select
                  size="small"
                  style={{ width: '100%' }}
                  value={editTreeOpen.selectedRowId}
                  onChange={(rid) => {
                    const targetRow = editTreeOpen.rows.find((r) => (r['行ID'] ?? '') === rid);
                    if (!targetRow) return;
                    setEditTreeOpen((prev) =>
                      prev
                        ? {
                            ...prev,
                            selectedRowId: rid,
                            配置1: targetRow['配置1'] ?? '',
                            配置2: targetRow['配置2'] ?? '',
                            配置3: targetRow['配置3'] ?? '',
                            配置4: targetRow['配置4'] ?? '',
                          }
                        : prev,
                    );
                  }}
                  options={editTreeOpen.rows.map((r) => ({
                    value: r['行ID'] ?? '',
                    label: configKeyOf([r['配置1'], r['配置2'], r['配置3'], r['配置4']]) || '标准版（无配置）',
                  }))}
                />
              </div>
            )}
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>所属系列（选填，留空 = 不指定系列）</div>
              <CanonicalSeriesSelect
                ariaLabel="编辑系列"
                industry={editTreeOpen.industry}
                brand={editTreeOpen.brand}
                extraOptions={(treeRows ?? [])
                  .filter(
                    (r) =>
                      (r['产业'] ?? '').trim() === editTreeOpen.industry &&
                      (r['品牌'] ?? '').trim().toUpperCase() === editTreeOpen.brand.trim().toUpperCase(),
                  )
                  .map((r) => (r['系列'] ?? '').trim())
                  .filter(Boolean)}
                value={editTreeOpen.系列}
                placeholder="选择或输入系列（留空 = 不指定系列）"
                style={{ width: '100%' }}
                onChange={(next) => setEditTreeOpen((m) => (m ? { ...m, 系列: next } : m))}
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>传播名（选填）</div>
              <Input
                size="small"
                aria-label="编辑传播名"
                placeholder="脱离品牌易混淆时填写"
                value={editTreeOpen.传播名}
                onChange={(e) => setEditTreeOpen((m) => (m ? { ...m, 传播名: e.target.value } : m))}
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>配置1（选填，PC 录入价格时必填）</div>
              <AutoComplete
                size="small"
                popupMatchSelectWidth={false}
                style={{ width: '100%' }}
                value={editTreeOpen.配置1}
                options={spec1SuggestionsFor(editTreeOpen.industry).map((s) => ({ value: s, label: s }))}
                filterOption={(input, opt) =>
                  !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                }
                onChange={(next) => setEditTreeOpen((m) => (m ? { ...m, 配置1: String(next ?? '') } : m))}
              >
                <Input size="small" aria-label="编辑配置1" placeholder="如 12+512GB" />
              </AutoComplete>
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>配置2（选填）</div>
              <Input
                size="small"
                aria-label="编辑配置2"
                placeholder="如 46mm / Pro"
                value={editTreeOpen.配置2}
                onChange={(e) => setEditTreeOpen((m) => (m ? { ...m, 配置2: e.target.value } : m))}
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>配置3（选填）</div>
              <Input
                size="small"
                aria-label="编辑配置3"
                placeholder="配置3"
                value={editTreeOpen.配置3}
                onChange={(e) => setEditTreeOpen((m) => (m ? { ...m, 配置3: e.target.value } : m))}
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>配置4（选填）</div>
              <Input
                size="small"
                aria-label="编辑配置4"
                placeholder="配置4"
                value={editTreeOpen.配置4}
                onChange={(e) => setEditTreeOpen((m) => (m ? { ...m, 配置4: e.target.value } : m))}
              />
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>上一代产品（选填）</div>
              <AutoComplete
                size="small"
                popupMatchSelectWidth={false}
                style={{ width: '100%' }}
                value={editTreeOpen.上一代产品}
                options={prevGenOptionsFor(editTreeOpen.industry, editTreeOpen.brand, editTreeOpen.model)}
                filterOption={(input, opt) => {
                  const qLow = input.trim().toLowerCase();
                  if (!qLow) return true;
                  return String((opt as { searchText?: string } | undefined)?.searchText ?? opt?.value ?? '').includes(qLow);
                }}
                onChange={(next) => setEditTreeOpen((m) => (m ? { ...m, 上一代产品: String(next ?? '') } : m))}
              >
                <Input size="small" aria-label="编辑上一代产品" placeholder="选择或输入同品牌上一代型号" />
              </AutoComplete>
            </div>
          </div>
        )}
      </Modal>
    </AdminProvider>
  );
}

function DetailPanel({
  cell,
  title,
  industry,
  units,
  onlyNoLink,
  onOnlyNoLink,
  noLinkCount,
  marketing,
  canEditTree,
  onEditTree,
  onJumpToAddLink,
  epoch,
}: {
  cell: CellRef | null;
  title: string;
  industry: string;
  units: CoverageUnit[];
  onlyNoLink: boolean;
  onOnlyNoLink: (v: boolean) => void;
  noLinkCount: number;
  marketing: MarketingController;
  canEditTree?: boolean;
  onEditTree?: (t: EditTreeTarget) => void;
  onJumpToAddLink?: (t: JumpToLinkTarget) => void;
  epoch: number;
}): React.ReactNode {
  const cc = cell?.country ?? '';
  const currency = cc ? currencyOfCountry(cc) : 'USD';
  const priceLookup = useMemo(() => {
    void epoch;
    if (!cc) return new Map<string, LatestPriceEntry>();
    return buildPriceLookup(cc, industry);
  }, [cc, industry, epoch]);

  const rows = units.flatMap((u) => {
    const c = cell ? u.cells.get(cell.country) : undefined;
    const platNames = new Set<string>([
      ...(c?.platforms ?? []),
      ...(c ? [...c.platformStats.keys()] : []),
      ...(c?.links ?? []).map((l) => l.platform.trim() || '未标注平台'),
    ]);
    if (platNames.size === 0) {
      const pEntry = priceLookup.get([cc, industry, u.brand, u.model, u.config, ''].join(MARKETING_SEP));
      return [{ key: `${u.brand}|${u.series}|${u.model}|${u.config}|_`, u, platform: '', links: [] as string[], priceRows: c?.priceRows ?? 0, latestWeek: c?.latestWeek ?? pEntry?.week ?? '', latestPrice: pEntry?.price ?? null }];
    }
    return [...platNames].sort((a, b) => a.localeCompare(b, 'en')).map((plat) => {
      const ps = c?.platformStats.get(plat);
      const pEntry = priceLookup.get([cc, industry, u.brand, u.model, u.config, plat].join(MARKETING_SEP));
      return {
        key: `${u.brand}|${u.series}|${u.model}|${u.config}|${plat}`,
        u,
        platform: plat,
        links: (c?.links ?? []).filter((l) => (l.platform.trim() || '未标注平台') === plat).map((l) => l.url),
        priceRows: ps?.priceRows ?? 0,
        latestWeek: ps?.latestWeek || pEntry?.week || '',
        latestPrice: pEntry?.price ?? null,
      };
    });
  });
  return (
    <section className="lpl-admin-section" style={{ borderTop: `1px solid ${color.hairline}`, borderBottom: 'none' }}>
      <div className="lpl-admin-section-title">
        <h2 style={{ margin: 0, fontSize: adminFont.body, fontWeight: 600, color: color.ink }}>{cell ? `产品明细 · ${title}` : '产品明细'}</h2>
        {cell && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: space.md, fontWeight: 400 }}>
            <Checkbox
              checked={onlyNoLink}
              onChange={(e) => onOnlyNoLink(e.target.checked)}
              aria-label="只看没有链接的产品"
            >
              <span style={{ fontSize: adminFont.body }}>只看没有链接的产品</span>
            </Checkbox>
            <span className="tnum" style={{ ...numStyle, textAlign: 'left', fontSize: adminFont.body, color: color.mute }} data-testid="detail-count">
              {formatInt(units.length)} 个产品 · {noLinkCount} 个没有链接
            </span>
          </span>
        )}
      </div>
      {!cell ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="点击上方矩阵的格子，查看该范围的产品明细与监控链接" />
      ) : (
        <Table<{ key: string; u: CoverageUnit; platform: string; links: string[]; priceRows: number; latestWeek: string; latestPrice: number | null }>
          className="lpl-admin-table"
          size="small"
          rowKey="key"
          dataSource={rows}
          scroll={{ x: 1120 }}
          pagination={rows.length > 50 ? { pageSize: 50, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {t} 行</span> } : false}
          locale={{ emptyText: onlyNoLink ? '该范围的产品都有监控链接' : '该范围内没有产品' }}
          columns={[
            { title: '品牌', key: 'brand', width: 100, ellipsis: true, render: (_: unknown, r) => <span title={r.u.brand}>{brandLabelOf(r.u.brand)}</span> },
            {
              title: '型号',
              key: 'model',
              width: 164,
              ellipsis: true,
              render: (_: unknown, r) => (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%' }}>
                  <span style={{ fontWeight: 500, color: color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.u.model}>
                    {r.u.model || '（空）'}
                  </span>
                  {canEditTree && onEditTree && (
                    <button
                      type="button"
                      className="lpl-row-hover-reveal"
                      aria-label={`编辑型号 / 规格 ${r.u.model}`}
                      title="编辑型号 / 规格"
                      data-testid="edit-tree-product-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditTree({ industry, brand: r.u.brand, model: r.u.model, config: r.u.config });
                      }}
                      style={{ width: 18, height: 18, border: 'none', background: 'transparent', padding: 0, color: color.mute, cursor: 'pointer', display: 'grid', placeItems: 'center', flexShrink: 0 }}
                    >
                      <EditOutlined style={{ fontSize: 11 }} />
                    </button>
                  )}
                </span>
              ),
            },
            {
              title: '传播名',
              key: 'marketingName',
              width: 168,
              render: (_: unknown, r) => {
                const val = marketing.resolve(industry, r.u.brand, r.u.model, r.u.modelDisplay !== r.u.model ? r.u.modelDisplay : '');
                const editKey = `detail-panel:${r.key}`;
                return (
                  <MarketingNameCell
                    cellKey={editKey}
                    model={r.u.model}
                    value={val}
                    editable={marketing.editable}
                    editing={marketing.editing?.key === editKey ? { value: marketing.editing.value } : null}
                    saving={marketing.saving}
                    onStart={() => marketing.start(editKey, industry, r.u.brand, r.u.model, val)}
                    onChange={(v) => marketing.change(editKey, v)}
                    onDone={(save) => marketing.done(editKey, save)}
                  />
                );
              },
            },
            { title: '配置', key: 'config', width: 128, ellipsis: true, render: (_: unknown, r) => r.u.config || '—' },
            {
              title: '平台',
              key: 'platform',
              width: 118,
              render: (_: unknown, r) =>
                r.platform ? (
                  <span style={{ fontSize: adminFont.note, padding: '0 6px', borderRadius: radius.control, background: color.canvasSoft2, border: `1px solid ${color.hairline}`, color: color.ink }}>
                    {r.platform}
                  </span>
                ) : (
                  '—'
                ),
            },
            {
              title: '监控链接',
              key: 'links',
              render: (_: unknown, r) =>
                r.links.length ? (
                  <span style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 10px', minWidth: 0 }}>
                    {r.links.map((url, idx) => (
                      <ExtLink key={`${url}-${idx}`} href={url} title={`${r.platform ? `${r.platform} · ` : ''}${url}`}>
                        {r.links.length > 1 ? `监控链接 ${idx + 1}` : '商品链接'}
                      </ExtLink>
                    ))}
                  </span>
                ) : onJumpToAddLink ? (
                  <button
                    type="button"
                    data-testid="detail-panel-missing-link-btn"
                    title="点击前往明细表格补录监控链接"
                    onClick={() =>
                      onJumpToAddLink({
                        country: cc,
                        brand: r.u.brand,
                        model: r.u.model,
                        config: r.u.config,
                        platform: r.platform,
                      })
                    }
                    style={missingLinkBtnStyle}
                  >
                    没有链接
                  </button>
                ) : (
                  <span style={{ color: color.mute }}>没有链接</span>
                ),
            },
            { title: '价格行数', key: 'priceRows', width: 84, align: 'right', render: (_: unknown, r) => <span className="tnum" style={numStyle}>{formatInt(r.priceRows)}</span> },
            {
              title: '最新价',
              key: 'latestPrice',
              width: 104,
              align: 'right',
              render: (_: unknown, r) =>
                r.latestPrice != null ? (
                  <span className="tnum" style={numStyle} data-testid="product-detail-latest-price">
                    {currencySymbol(currency)}
                    {Math.round(r.latestPrice).toLocaleString('en-US')}
                  </span>
                ) : (
                  <span className="tnum" style={{ ...numStyle, color: color.mute }}>—</span>
                ),
            },
            { title: '最近有价周', key: 'week', width: 100, align: 'right', render: (_: unknown, r) => <span className="tnum" style={{ ...numStyle, textAlign: 'right' }}>{weekLabel(r.latestWeek)}</span> },
          ]}
        />
      )}
    </section>
  );
}

/** 明细表格视角（链接运营表合入）：联合 产品树（传播名/上一代产品）与价格快照，支持行内 CRUD */
function LinkDetailView({
  rows,
  draft,
  canEdit,
  canEditTree,
  onEditTree,
  focusEditLinkKey,
  onConsumeFocusEditLinkKey,
  page,
  onPageChange,
  countries,
  brandsForIndustry,
  spec1SuggestionsFor,
  industry,
  marketing,
  seriesByModel,
  prevGenMap,
  priceLookup,
}: {
  rows: TableRow[];
  draft: ReturnType<typeof useDraftRows>;
  canEdit: boolean;
  canEditTree?: boolean;
  onEditTree?: (t: EditTreeTarget) => void;
  focusEditLinkKey?: string | null;
  onConsumeFocusEditLinkKey?: () => void;
  page: number;
  onPageChange: (p: number) => void;
  countries: { value: string; label: string }[];
  brandsForIndustry: (ind: string) => string[];
  spec1SuggestionsFor: (ind: string) => string[];
  industry: string;
  marketing: MarketingController;
  seriesByModel: Map<string, string>;
  prevGenMap: Map<string, string>;
  priceLookup: Map<string, LatestPriceEntry>;
}): React.ReactNode {
  const [editingLink, setEditingLink] = useState<{ key: string; value: string } | null>(null);
  const skipBlurCommitRef = useRef(false);
  const [cfgModal, setCfgModal] = useState<{ key: string; industry: string; virtualRow?: TableRow; title: string; values: Record<string, string> } | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);

  const configVersion = useConfigVersion();
  const allChannelPlatforms = useMemo(() => {
    void configVersion;
    return platformsOf('', dimChannel);
  }, [configVersion]);
  const platformOptionsForCountry = useCallback(
    (cc: string): string[] => {
      const countryPlats = cc ? platformsOf(cc, dimChannel) : [];
      const seen = new Set(countryPlats.map((p) => p.toLowerCase()));
      const rest = allChannelPlatforms.filter((p) => !seen.has(p.toLowerCase()));
      return [...countryPlats, ...rest];
    },
    [allChannelPlatforms],
  );

  useEffect(() => {
    if (!focusEditLinkKey) return;
    const hit = rows.find((r) => rowKeyOf(r) === focusEditLinkKey);
    if (hit) {
      skipBlurCommitRef.current = false;
      setEditingLink({ key: focusEditLinkKey, value: linkUrlsOf(hit)[0] ?? '' });
      onConsumeFocusEditLinkKey?.();
    }
  }, [focusEditLinkKey, rows, onConsumeFocusEditLinkKey]);

  const isVirtualRow = (r: TableRow): boolean =>
    r['__virtualTreeRow'] === '1' || rowKeyOf(r).startsWith('__tree_virtual_');

  const materializeVirtualRow = (r: TableRow, patch: TableRow): string => {
    const clean: TableRow = {
      国家: r['国家'] ?? '',
      产业: r['产业'] ?? industry,
      平台: r['平台'] ?? '',
      品牌: r['品牌'] ?? '',
      型号: r['型号'] ?? '',
      配置1: r['配置1'] ?? '',
      配置2: r['配置2'] ?? '',
      配置3: r['配置3'] ?? '',
      配置4: r['配置4'] ?? '',
      网络制式: r['网络制式'] ?? '',
      材质: r['材质'] ?? '',
      链接: r['链接'] ?? '',
      链接来源: r['链接来源'] ?? '人工',
      备注: r['备注'] ?? '',
      ...patch,
    };
    return draft.add(clean);
  };

  const showStatusCol = draft.count > 0 || draft.results.size > 0;
  const pageSize = 50;

  const rowKeySet = useMemo(() => new Set(rows.map(rowKeyOf)), [rows]);
  useEffect(() => {
    setSelectedKeys((prev) => {
      const next = prev.filter((k) => rowKeySet.has(k));
      return next.length === prev.length ? prev : next;
    });
  }, [rowKeySet]);

  const pageRows = useMemo(() => rows.slice((page - 1) * pageSize, page * pageSize), [rows, page, pageSize]);
  const selectedCount = selectedKeys.length;

  const lookupPrice = (r: TableRow): LatestPriceEntry | undefined => {
    const cc = (r['国家'] ?? '').trim();
    const ind = (r['产业'] ?? '').trim() || industry;
    const brand = (r['品牌'] ?? '').trim();
    const model = (r['型号'] ?? '').trim();
    const cfg = configKeyOf([r['配置1'], r['配置2'], r['配置3'], r['配置4']]);
    const plat = (r['平台'] ?? '').trim();
    const net = (r['网络制式'] ?? r['次要配置·网络制式'] ?? '').trim();
    const mat = (r['材质'] ?? r['次要配置·材质'] ?? '').trim();
    const minor = (ind === '穿戴' ? [net, mat] : ind === '平板' ? [net] : []).filter(Boolean).join(' · ');
    if (minor) {
      const exactMinor =
        priceLookup.get([cc, ind, brand, model, cfg, minor, plat].join(MARKETING_SEP)) ??
        priceLookup.get([cc, '', brand, model, cfg, minor, plat].join(MARKETING_SEP));
      if (exactMinor) return exactMinor;
    }
    return (
      priceLookup.get([cc, ind, brand, model, cfg, plat].join(MARKETING_SEP)) ??
      priceLookup.get([cc, '', brand, model, cfg, plat].join(MARKETING_SEP))
    );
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
              if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">未保存</StatusTag>;
              return null;
            },
          },
        ]
      : []),
    {
      title: (
        <>
          国家<ReqStar />
        </>
      ),
      dataIndex: '国家',
      key: 'country',
      width: 100,
      render: (v: string, r) => {
        const k = rowKeyOf(r);
        if (canEdit && k.startsWith('__new_')) {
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
        if (canEdit && k.startsWith('__new_')) {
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
        if (canEdit && k.startsWith('__new_')) {
          const rowInd = (r['产业'] ?? '').trim() || industry;
          return (
            <AutoComplete
              size="small"
              popupMatchSelectWidth={false}
              style={{ width: '100%' }}
              value={v ?? ''}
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
              onChange={(next) => draft.edit(k, { 品牌: String(next ?? '') })}
            >
              <Input size="small" aria-label="品牌" placeholder="品牌" />
            </AutoComplete>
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
      width: 170,
      ellipsis: true,
      render: (v: string, r) => {
        const k = rowKeyOf(r);
        const ind = (r['产业'] ?? '').trim() || industry;
        const prev = prevGenMap.get(marketingKeyOf(ind, r['品牌'] ?? '', v ?? ''));
        if (canEdit && k.startsWith('__new_')) {
          return (
            <CanonicalModelSelect
              value={v ?? ''}
              industry={ind}
              brand={r['品牌'] ?? ''}
              placeholder="型号"
              ariaLabel="型号"
              inlineHint={false}
              onChange={(next) => draft.edit(k, { 型号: next })}
              onAdopt={(opt) =>
                draft.edit(k, {
                  品牌: (r['品牌'] ?? '').trim() || opt.brand,
                  型号: opt.model,
                })
              }
            />
          );
        }
        return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%' }}>
            <span style={{ fontWeight: 500, color: color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={prev ? `${v} · 上一代：${prev}` : v}>
              {v || '—'}
            </span>
            {isVirtualRow(r) && <StatusTag tone="neutral">待导入价格</StatusTag>}
            {canEditTree && onEditTree && v && (
              <button
                type="button"
                className="lpl-row-hover-reveal"
                aria-label={`编辑型号 / 规格 ${v}`}
                title="编辑型号 / 规格"
                data-testid="edit-tree-product-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onEditTree({
                    industry: ind,
                    brand: r['品牌'] ?? '',
                    model: v,
                    config: configKeyOf([r['配置1'], r['配置2'], r['配置3'], r['配置4']]),
                  });
                }}
                style={{ width: 18, height: 18, border: 'none', background: 'transparent', padding: 0, color: color.mute, cursor: 'pointer', display: 'grid', placeItems: 'center', flexShrink: 0 }}
              >
                <EditOutlined style={{ fontSize: 11 }} />
              </button>
            )}
          </span>
        );
      },
    },
    {
      title: '传播名',
      key: 'marketingName',
      width: 176,
      render: (_: unknown, r) => {
        const k = rowKeyOf(r);
        const ind = (r['产业'] ?? '').trim() || industry;
        const brand = (r['品牌'] ?? '').trim();
        const model = (r['型号'] ?? '').trim();
        if (!model) return <span style={{ color: color.mute }}>—</span>;
        const val = marketing.resolve(ind, brand, model, '');
        const editKey = `link-detail:${k}`;
        return (
          <MarketingNameCell
            cellKey={editKey}
            model={model}
            value={val}
            editable={marketing.editable}
            editing={marketing.editing?.key === editKey ? { value: marketing.editing.value } : null}
            saving={marketing.saving}
            onStart={() => marketing.start(editKey, ind, brand, model, val)}
            onChange={(next) => marketing.change(editKey, next)}
            onDone={(save) => marketing.done(editKey, save)}
          />
        );
      },
    },
    {
      title: '系列',
      key: 'series',
      width: 112,
      render: (_: unknown, r) => {
        const ind = (r['产业'] ?? '').trim() || industry;
        const val =
          (r['系列'] ?? '').trim() ||
          seriesByModel.get([ind, r['品牌'] ?? '', r['型号'] ?? ''].join('\u001f')) ||
          seriesByModel.get(['', r['品牌'] ?? '', r['型号'] ?? ''].join('\u001f')) ||
          '';
        return <span style={{ color: val ? color.body : color.mute }}>{val || '—'}</span>;
      },
    },
    {
      title: (
        <>
          平台<ReqStar />
        </>
      ),
      dataIndex: '平台',
      key: 'platform',
      width: 132,
      render: (v: string, r) => {
        const isNewRow = rowKeyOf(r).startsWith('__new_');
        const platOpts = platformOptionsForCountry((r['国家'] ?? '').trim()).map((p) => ({ value: p, label: p }));
        return (
          <ReadOnlyEditCell
            value={v ?? ''}
            canEdit={canEdit}
            ariaLabel="平台"
            placeholder="选择或输入平台"
            emptyText="—"
            initialEditing={isNewRow}
            onChange={(next) => {
              if (isVirtualRow(r)) {
                materializeVirtualRow(r, { 平台: next });
              } else {
                draft.edit(rowKeyOf(r), { 平台: next });
              }
            }}
            renderEditor={({ value, setValue, commitNow, cancel, autoFocus, ariaLabel, placeholder }) => (
              <AutoComplete
                size="small"
                popupMatchSelectWidth={false}
                style={{ width: '100%' }}
                value={value}
                options={platOpts}
                filterOption={(input, opt) =>
                  !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                }
                onChange={(next) => setValue(String(next ?? ''))}
                onSelect={(val) => {
                  const chosen = String(val ?? '');
                  if (isNewRow) setValue(chosen);
                  else commitNow(chosen);
                }}
              >
                <Input
                  size="small"
                  autoFocus={autoFocus}
                  aria-label={ariaLabel}
                  placeholder={placeholder}
                  onBlur={isNewRow ? undefined : (e) => commitNow(e.currentTarget.value)}
                  onPressEnter={isNewRow ? undefined : (e) => commitNow(e.currentTarget.value)}
                  onKeyDown={
                    isNewRow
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
      },
    },
    {
      title: <Tooltip title="选填：配置1–4 / 网络制式 / 材质"><span>配置</span></Tooltip>,
      key: 'cfg',
      width: 168,
      render: (_: unknown, r) => {
        const net = (r['网络制式'] ?? r['次要配置·网络制式'] ?? '').trim();
        const mat = (r['材质'] ?? r['次要配置·材质'] ?? '').trim();
        const txt = [r['配置1'], r['配置2'], r['配置3'], r['配置4'], net, mat].filter(Boolean).join(' · ') || '—';
        if (!canEdit) return <span>{txt}</span>;
        const k = rowKeyOf(r);
        return (
          <div className="lpl-ro-cell" title={txt}>
            <span className="lpl-ro-cell-text" style={{ color: txt === '—' ? color.mute : color.ink }}>
              {txt}
            </span>
            <button
              type="button"
              className="lpl-ro-cell-edit"
              aria-label="编辑配置"
              onClick={(e) => {
                e.stopPropagation();
                setCfgModal({
                  key: k,
                  industry: (r['产业'] ?? '').trim() || industry,
                  virtualRow: isVirtualRow(r) ? r : undefined,
                  title: `${brandLabelOf(r['品牌'] ?? '')} ${r['型号'] ?? ''}`.trim() || '编辑配置',
                  values: {
                    配置1: r['配置1'] ?? '',
                    配置2: r['配置2'] ?? '',
                    配置3: r['配置3'] ?? '',
                    配置4: r['配置4'] ?? '',
                    网络制式: net,
                    材质: mat,
                  },
                });
              }}
            >
              <EditOutlined />
            </button>
          </div>
        );
      },
    },
    {
      title: '最新价',
      key: 'latestPrice',
      width: 100,
      align: 'right',
      render: (_: unknown, r) => {
        const entry = lookupPrice(r);
        if (!entry || entry.price == null) {
          return <span className="tnum" style={{ ...numStyle, color: color.mute }}>—</span>;
        }
        const ccy = currencyOfCountry((r['国家'] ?? '').trim());
        return (
          <span className="tnum" style={numStyle} data-testid="detail-latest-price">
            {currencySymbol(ccy)}
            {Math.round(entry.price).toLocaleString('en-US')}
          </span>
        );
      },
    },
    {
      title: '最新时间',
      key: 'latestWeek',
      width: 92,
      align: 'right',
      render: (_: unknown, r) => {
        const entry = lookupPrice(r);
        return (
          <span className="tnum" style={{ ...numStyle, color: entry?.week ? color.body : color.mute }} data-testid="detail-latest-week">
            {weekLabel(entry?.week ?? '')}
          </span>
        );
      },
    },
    {
      title: <Tooltip title="选填：商品详情页监控链接"><span>监控链接</span></Tooltip>,
      key: 'links',
      width: 248,
      render: (_: unknown, r) => {
        const k = rowKeyOf(r);
        const url = linkUrlsOf(r)[0] ?? '';
        const commitUrl = (rawVal: string): void => {
          const next = rawVal.trim();
          const cur = (r['链接'] ?? '').trim();
          setEditingLink(null);
          if (next === cur) return;
          if (isVirtualRow(r)) {
            if (next) materializeVirtualRow(r, { 链接: next, 链接来源: '人工' });
            return;
          }
          draft.edit(k, next ? { 链接: next, 链接来源: '人工' } : { 链接: '', 链接来源: '' });
        };
        if (canEdit && (editingLink?.key === k || (k.startsWith('__new_') && !url))) {
          const val = editingLink?.key === k ? editingLink.value : url;
          return (
            <Input
              size="small"
              autoFocus={editingLink?.key === k}
              aria-label="监控链接"
              placeholder="选填：https://..."
              value={val}
              onFocus={() => {
                skipBlurCommitRef.current = false;
              }}
              onChange={(e) => {
                skipBlurCommitRef.current = false;
                setEditingLink({ key: k, value: e.target.value });
              }}
              onPressEnter={(e) => {
                skipBlurCommitRef.current = true;
                commitUrl((e.target as HTMLInputElement).value);
              }}
              onBlur={(e) => {
                if (skipBlurCommitRef.current) {
                  skipBlurCommitRef.current = false;
                  return;
                }
                commitUrl(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  skipBlurCommitRef.current = true;
                  setEditingLink(null);
                }
              }}
            />
          );
        }
        return (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, minWidth: 0 }}>
            <div style={{ minWidth: 0, flex: '1 1 auto' }}>
              {url ? (
                <ExtLink href={url} title={url}>
                  商品链接
                </ExtLink>
              ) : (
                <span style={{ color: color.mute }}>无链接</span>
              )}
            </div>
            {canEdit && (
              <button
                type="button"
                className="lpl-row-quiet-action"
                aria-label="编辑监控链接"
                data-testid="edit-links-btn"
                onClick={() => {
                  skipBlurCommitRef.current = false;
                  setEditingLink({ key: k, value: url });
                }}
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: '2px 4px',
                  color: color.mute,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  flexShrink: 0,
                }}
              >
                <EditOutlined style={{ fontSize: 12 }} />
              </button>
            )}
          </div>
        );
      },
    },
    {
      title: '链接来源',
      dataIndex: '链接来源',
      key: 'linkSource',
      width: 82,
      render: (v: string) => {
        const s = (v ?? '').trim();
        if (s === '人工') return <StatusTag tone="new">人工</StatusTag>;
        if (s === '自动') return <StatusTag tone="neutral">自动</StatusTag>;
        return <span style={{ color: color.mute }}>—</span>;
      },
    },
    {
      title: <Tooltip title="选填备注"><span>备注</span></Tooltip>,
      dataIndex: '备注',
      key: 'note',
      width: 140,
      ellipsis: true,
      render: (v: string, r) => (
        <ReadOnlyEditCell
          value={v ?? ''}
          canEdit={canEdit}
          ariaLabel="备注"
          placeholder="选填备注"
          emptyText="—"
          onChange={(next) => {
            if (isVirtualRow(r)) {
              materializeVirtualRow(r, { 备注: next });
            } else {
              draft.edit(rowKeyOf(r), { 备注: next });
            }
          }}
        />
      ),
    },
    ...(canEdit
      ? [
          {
            title: '操作',
            key: 'op',
            width: 60,
            fixed: 'right' as const,
            align: 'center' as const,
            render: (_: unknown, r: TableRow) =>
              isVirtualRow(r) ? null : (
                <Button
                  size="small"
                  type="text"
                  className="lpl-admin-quiet-danger"
                  icon={<DeleteOutlined />}
                  aria-label="删除链接行"
                  onClick={() => draft.remove(rowKeyOf(r))}
                />
              ),
          },
        ]
      : []),
  ];

  return (
    <>
      {canEdit && (
        <div
          data-testid="link-detail-batch-bar"
          style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: space.sm, marginBottom: space.sm }}
        >
          <Button
            size="small"
            data-testid="link-detail-select-page"
            disabled={pageRows.filter((r) => !isVirtualRow(r)).length === 0 || draft.saving}
            onClick={() => {
              const next = new Set(selectedKeys);
              for (const r of pageRows) {
                if (!isVirtualRow(r)) next.add(rowKeyOf(r));
              }
              setSelectedKeys([...next]);
            }}
          >
            全选当前页
          </Button>
          <Button
            size="small"
            data-testid="link-detail-select-all"
            disabled={rows.filter((r) => !isVirtualRow(r)).length === 0 || draft.saving}
            onClick={() => setSelectedKeys(rows.filter((r) => !isVirtualRow(r)).map(rowKeyOf))}
          >
            全选全部筛选（{formatInt(rows.filter((r) => !isVirtualRow(r)).length)}）
          </Button>
          {selectedCount > 0 && (
            <Button
              size="small"
              type="text"
              data-testid="link-detail-clear-selection"
              disabled={draft.saving}
              onClick={() => setSelectedKeys([])}
            >
              清空选择
            </Button>
          )}
          <Button
            size="small"
            danger
            icon={<DeleteOutlined />}
            data-testid="link-detail-batch-delete"
            disabled={selectedCount === 0 || draft.saving}
            onClick={() => setBatchDeleteOpen(true)}
          >
            批量删除{selectedCount > 0 ? `（${selectedCount}）` : ''}
          </Button>
        </div>
      )}
      <Table<TableRow>
        data-testid="coverage-link-detail-table"
        className="lpl-admin-table"
        size="small"
        rowKey={rowKeyOf}
        dataSource={rows}
        scroll={{ x: 1620 }}
        rowSelection={
          canEdit
            ? {
                columnWidth: 32,
                selectedRowKeys: selectedKeys,
                getCheckboxProps: (r) => ({ disabled: isVirtualRow(r) }),
                onChange: (keys) => {
                  const pageKeys = pageRows.filter((r) => !isVirtualRow(r)).map(rowKeyOf);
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
        pagination={{
          current: page,
          pageSize,
          showSizeChanger: false,
          onChange: onPageChange,
          showTotal: (t) => <span className="tnum">共 {formatInt(t)} 行</span>,
        }}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前筛选条件下没有链接运营记录" /> }}
        columns={columns}
      />

      <Modal
        title={cfgModal ? `编辑配置 · ${cfgModal.title}` : '编辑配置'}
        open={!!cfgModal}
        onCancel={() => setCfgModal(null)}
        onOk={() => {
          if (!cfgModal) return;
          if (cfgModal.virtualRow) {
            materializeVirtualRow(cfgModal.virtualRow, cfgModal.values);
          } else {
            draft.edit(cfgModal.key, cfgModal.values);
          }
          setCfgModal(null);
        }}
        okText="确定"
        cancelText="取消"
        width={480}
        destroyOnHidden
      >
        {cfgModal && (
          <div data-testid="link-ops-cfg-modal" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.md }}>
            <div style={{ gridColumn: '1 / -1', fontSize: adminFont.note, color: color.mute }}>
              以下配置字段均为选填（留空不填即可）
            </div>
            {(['配置1', '配置2', '配置3', '配置4', '网络制式', '材质'] as const).map((field) => {
              const val = cfgModal.values[field] ?? '';
              const setField = (next: string) =>
                setCfgModal((m) => (m ? { ...m, values: { ...m.values, [field]: next } } : m));
              const netPresets =
                cfgModal.industry === '平板'
                  ? (['WiFi', '蜂窝'] as const)
                  : cfgModal.industry === '穿戴'
                    ? (['蓝牙', 'LTE'] as const)
                    : null;
              const isTabletCfg2 = field === '配置2' && cfgModal.industry === '平板';
              return (
                <div key={field}>
                  <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>{field}（选填）</div>
                  {field === '配置1' ? (
                    <AutoComplete
                      size="small"
                      popupMatchSelectWidth={false}
                      style={{ width: '100%' }}
                      value={val}
                      options={spec1SuggestionsFor(cfgModal.industry).map((s) => ({ value: s, label: s }))}
                      filterOption={(input, opt) =>
                        !input.trim() || String(opt?.value ?? '').toLowerCase().includes(input.trim().toLowerCase())
                      }
                      onChange={(next) => setField(String(next ?? ''))}
                    >
                      <Input size="small" aria-label={field} placeholder="选填，如 12+512GB" />
                    </AutoComplete>
                  ) : isTabletCfg2 ? (
                    <Select
                      size="small"
                      allowClear
                      popupMatchSelectWidth={false}
                      aria-label={field}
                      placeholder="选填：柔光屏 / 纳米玻璃"
                      style={{ width: '100%' }}
                      value={val || undefined}
                      options={withCurrentOption(['柔光屏', '纳米玻璃'], val)}
                      onChange={(next) => setField(next ?? '')}
                    />
                  ) : field === '网络制式' && netPresets ? (
                    <Select
                      size="small"
                      allowClear
                      popupMatchSelectWidth={false}
                      aria-label={field}
                      placeholder={`选填：${netPresets.join(' / ')}`}
                      style={{ width: '100%' }}
                      value={val || undefined}
                      options={withCurrentOption(netPresets, val)}
                      onChange={(next) => setField(next ?? '')}
                    />
                  ) : (
                    <Input
                      size="small"
                      aria-label={field}
                      placeholder={`选填${field}`}
                      value={val}
                      onChange={(e) => setField(e.target.value)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Modal>
      <Modal
        data-testid="link-detail-batch-delete-modal"
        title={`批量删除所选记录（${selectedCount} 行）`}
        open={batchDeleteOpen}
        destroyOnHidden
        onCancel={() => setBatchDeleteOpen(false)}
        footer={[
          <Button key="cancel" onClick={() => setBatchDeleteOpen(false)}>取消</Button>,
          <Button
            key="confirm"
            type="primary"
            danger
            data-testid="link-detail-batch-delete-confirm"
            onClick={() => {
              const keys = [...selectedKeys];
              const remaining = Math.max(0, rows.length - keys.length);
              draft.removeMany(keys);
              setSelectedKeys([]);
              setBatchDeleteOpen(false);
              if (page > 1 && remaining <= (page - 1) * pageSize) {
                onPageChange(Math.max(1, Math.ceil(remaining / pageSize)));
              }
            }}
          >
            移入待删除
          </Button>,
        ]}
      >
        <p style={{ margin: 0, fontSize: 12, color: color.body }}>
          将把当前勾选的 <b>{selectedCount}</b> 条链接运营记录标记为删除；点击上方「保存修改」后生效，保存前可随时「放弃修改」撤销。
        </p>
      </Modal>
    </>
  );
}
