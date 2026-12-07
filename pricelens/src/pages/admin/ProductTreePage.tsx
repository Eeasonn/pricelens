// ============================================================
// 数据管理台 · 产品覆盖（2026-12-02 重做；第六轮②再加「按国家」视角，Eason）：
// 顶部 = 视角 Segmented「按国家 | 按产品」+ 产业 +（按国家）国家双层筛选器 /（按产品）搜索型号。
//  · 按国家（默认，与主图同一查看视角）：先选国家再看产品——主体 = 该国（该产业）的品牌产品树：
//    品牌（显示名 + 我司标，我司置顶）→ 系列 → 型号（显示名 = 传播名 ‖ 型号，未维护 = 型号灰字，
//    传播名可就地编辑：铅笔 / 双击 → 小输入框 → 保存 = upsert 产品树整行 → refreshPack）
//    → 配置（该国采集链接 + 价格行数 / 最新价〔本币，最新有价周最低一条〕）。默认展开到系列层。
//  · 按产品：覆盖矩阵保留——行 = 品牌（可展开 系列 → 型号），列 = 国家（中文名，默认平台表序），
//    格子 = 有价型号数 / 配置数（tnum，空 = 留空）；点格子出明细（只看没有链接的产品筛选 + 分页）。
// 数据：价格行数取数据包事实行（与主表 1:1）；链接取链接运营表（服务器 / 内置表）；
// 传播名写回走 POST /api/tables/产品树/rows（upsert 整行，键 = 产业 / 品牌 / 型号 / 配置1–4），
// 保存后 refreshPack()（dimProduct 原位置换）+ 提示，与 BenchmarkPage 同一刷新机制。
// 顶部平台小卡片（2026-12-03 Eason）：按国家视角只显示当前选中这一国有价格的平台（默认主力平台
// 带「默认」标），点卡片 = 下方树只看该平台（与筛选条「平台筛选」同一状态）；不出各国家矩阵。
// 决策见 .impeccable/surfaces/admin-product-tree.md。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, Empty, Input, Modal, Segmented, Select, Space, Spin, Switch, Table, Tooltip } from 'antd';
import { DownOutlined, EditOutlined, PlusOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { currencyOfCountry, dimChannel, dimProduct, dimRegion, factPriceWeekly } from '../../data';
import { apiErrorText, fetchAllRows, refreshNote, refreshPack, writeRows, type TableRow } from '../../data/adminApi';
import { brandLabelOf } from '../../components/BrandMark';
import RegionCountrySelect from '../../components/FilterBar/RegionCountrySelect';
import { color, currencySymbol, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { AdminFilterBar, AdminPageHeader, AdminProvider, ExtLink, adminFont, countryNameOf, countryOptions, formatInt, numStyle, weekLabel } from './adminUi';
import { canEditConfig, useRole } from '../../access/role';
import { isServiceMode } from '../../data/serviceMode';
import {
  buildCoverageMatrix,
  buildCountryTree,
  coverageDetail,
  nk,
  searchCoverage,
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
import { ADMIN_INDUSTRIES, DEFAULT_ADMIN_INDUSTRY } from './adminIndustries';
import { CanonicalCountrySelect, CanonicalModelSelect } from './CanonicalFieldControls';
import TableQuickIO from './TableQuickIO';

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

/** 行名（品牌 / 系列 / 型号），带缩进与展开箭头 */
function RowName({ flat, expanded, onToggle, hit }: { flat: FlatRow; expanded: boolean; onToggle: (key: string) => void; hit: boolean }): React.ReactNode {
  const { row, depth, hasKids } = flat;
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, paddingLeft: depth * 16 }}>
      {hasKids ? (
        <button
          type="button"
          aria-label={expanded ? `收起 ${displayName(row)}` : `展开 ${displayName(row)}`}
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
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: row.level === '品牌' ? 600 : hit ? 600 : 400 }}>{displayName(row) || '（空）'}</span>
      {row.own && row.level === '品牌' && (
        <span style={{ flexShrink: 0, fontSize: adminFont.note, lineHeight: '14px', color: selectSoftInk, background: selectSoft, borderRadius: radius.pill, padding: '0 6px' }}>主品牌</span>
      )}
    </span>
  );
}

/** 展示名：品牌行用品牌显示名（Huawei 而不是 HUAWEI——Eason 2026-12-02：不要 IT 键值），
 *  型号行 = 传播名 ‖ 型号（第六轮⑥），系列原样 */
const displayName = (u: { level: string; name: string; display: string }): string =>
  u.level === '品牌' ? brandLabelOf(u.name) : u.display;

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

/** 默认展开到系列层（品牌、系列展开，型号收起） */
function defaultExpand(brands: readonly CountryNode[], into: Set<string>): void {
  for (const b of brands) {
    into.add(b.key);
    for (const s of b.children) into.add(s.key);
  }
}

/** 是否维护了传播名：display 回落成型号原文 = 未维护（灰字） */
const marketingMaintained = (n: CountryNode): boolean => n.display !== n.name;

interface CountryProps {
  country: string;
  industry: string;
  brandFilter: string;
  platformFilter: string;
  linkFilter: 'all' | 'nolink';
  unmaintainedOnly: boolean;
  searchQuery: string;
  /** 产品树表行（服务器模式才取；传播名写回要提交整行） */
  treeRows: TableRow[] | null;
  onSaved: () => void;
  onBrandsReady: (brands: string[]) => void;
  onPlatformsReady: (platforms: string[]) => void;
}

/** 型号行名称 + 传播名就地编辑（铅笔 / 双击 → 小输入框 → 保存 = upsert 产品树整行） */
function CountryModelName({
  node,
  editable,
  editing,
  saving,
  onStart,
  onChange,
  onDone,
}: {
  node: CountryNode;
  editable: boolean;
  editing: { value: string } | null;
  saving: boolean;
  onStart: () => void;
  onChange: (v: string) => void;
  onDone: (save: boolean) => void;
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
        onChange={(e) => onChange(e.target.value)}
        onPressEnter={() => onDone(true)}
        onKeyDown={(e) => e.key === 'Escape' && onDone(false)}
        onBlur={() => onDone(true)}
        style={{ maxWidth: 220 }}
        data-testid="marketing-input"
      />
    );
  }
  const maintained = marketingMaintained(node);
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
      <span
        onDoubleClick={editable ? onStart : undefined}
        style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500, color: maintained ? color.ink : color.mute, cursor: editable ? 'text' : 'default' }}
        title={maintained ? `${node.display}（传播名）· ${node.name}` : node.name}
      >
        {node.display}
      </span>
      {editable && (
        <button
          type="button"
          className="lpl-row-hover-reveal"
          aria-label={`编辑传播名 ${node.name}`}
          data-testid="marketing-edit"
          onClick={onStart}
          style={{ width: 18, height: 18, border: 'none', background: 'transparent', padding: 0, color: color.mute, cursor: 'pointer', display: 'grid', placeItems: 'center', flexShrink: 0 }}
        >
          <EditOutlined style={{ fontSize: 11 }} />
        </button>
      )}
    </span>
  );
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
  onSaved,
  onBrandsReady,
  onPlatformsReady,
}: CountryProps & { linkRows: TableRow[] }): React.ReactNode {
  const { message } = App.useApp();
  const [epoch, setEpoch] = useState(0); // 传播名保存后 refreshPack 原位置换 dimProduct，靠 epoch 重建树
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [collapsedUnits, setCollapsedUnits] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<{ key: string; brand: string; model: string; industry: string; value: string; orig: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const handledRef = useRef(false); // 回车 + 失焦连发去重
  const editable = isServiceMode() && treeRows != null;

  const tree = useMemo(
    () => buildCountryTree({ country, industry, regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows }),
    // dimProduct / factPriceWeekly 在 refreshPack 后原位置换（引用不变），epoch 兜底触发重算
    [country, industry, linkRows, epoch],
  );

  useEffect(() => {
    onBrandsReady(tree.brands.map((b) => b.name));
    const platSet = new Set<string>();
    for (const u of tree.units) {
      for (const pe of u.platformEntries) platSet.add(pe.platform);
    }
    onPlatformsReady([...platSet].sort((a, b) => a.localeCompare(b, 'en')));
  }, [tree, onBrandsReady, onPlatformsReady]);

  /** 按品牌 / 平台 / 缺链接 / 未维护传播名 / 搜索词过滤后的品牌树（平台级精确过滤） */
  const filteredBrands = useMemo(() => {
    const q = searchQuery.trim() ? nk(searchQuery) : '';
    const onlyMissing = linkFilter === 'nolink';
    if (!brandFilter && !platformFilter && !q && !onlyMissing && !unmaintainedOnly) return tree.brands;
    const out: CountryNode[] = [];
    for (const b of tree.brands) {
      if (brandFilter && b.name !== brandFilter) continue;
      const brandHit = !!q && (nk(b.name).includes(q) || nk(brandLabelOf(b.name)).includes(q));
      const nextSeries: CountryNode[] = [];
      for (const s of b.children) {
        const seriesHit = brandHit || (!!q && nk(s.name).includes(q));
        const nextModels: CountryNode[] = [];
        for (const m of s.children) {
          if (unmaintainedOnly && marketingMaintained(m)) continue;
          const modelHit = seriesHit || (!!q && (nk(m.name).includes(q) || nk(m.display).includes(q)));
          const units: CountryUnit[] = [];
          for (const u of m.units) {
            const cfgHit = modelHit || (!!q && nk(u.config).includes(q));
            const nextPlats = u.platformEntries.filter((pe) => {
              if (platformFilter && pe.platform !== platformFilter) return false;
              if (onlyMissing && pe.links.length > 0) return false;
              if (!q || cfgHit) return true;
              return nk(pe.platform).includes(q);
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
          if (!units.length) continue;
          nextModels.push({
            ...m,
            units,
            priceRows: units.reduce((acc, u) => acc + u.priceRows, 0),
          });
        }
        if (!nextModels.length) continue;
        nextSeries.push({
          ...s,
          children: nextModels,
          priceRows: nextModels.reduce((acc, m) => acc + m.priceRows, 0),
        });
      }
      if (!nextSeries.length) continue;
      out.push({
        ...b,
        children: nextSeries,
        priceRows: nextSeries.reduce((acc, s) => acc + s.priceRows, 0),
      });
    }
    return out;
  }, [tree, brandFilter, platformFilter, linkFilter, unmaintainedOnly, searchQuery]);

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
      setEditing(null);
    }
  }, [tree, country, industry]);

  // 筛选平台 / 缺链接 / 未维护传播名 / 搜索时自动展开命中型号以便直接查看
  const effectiveExpanded = useMemo(() => {
    if (!searchQuery.trim() && !platformFilter && linkFilter === 'all' && !unmaintainedOnly) return expanded;
    const next = new Set(expanded);
    for (const b of filteredBrands) {
      next.add(b.key);
      for (const s of b.children) {
        next.add(s.key);
        if (searchQuery.trim() || platformFilter || linkFilter === 'nolink') {
          for (const m of s.children) next.add(m.key);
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

  /** 保存传播名：产品树表同 产业 × 品牌 × 型号 的全部行整行 upsert（传播名是型号级列） */
  const commit = async (edit: NonNullable<typeof editing>): Promise<void> => {
    const targets = (treeRows ?? []).filter((r) => (r['品牌'] ?? '') === edit.brand && (r['型号'] ?? '') === edit.model && (edit.industry === '' || (r['产业'] ?? '') === edit.industry));
    if (!targets.length) {
      message.error('产品树表里没有这个型号的行，保存不了传播名');
      return;
    }
    setSaving(true);
    try {
      const value = edit.value.trim();
      await writeRows('产品树', targets.map((r) => ({ ...r, 传播名: value })), [], `管理台-传播名（${brandLabelOf(edit.brand)} ${edit.model}）`);
      const refreshed = await refreshPack();
      const msg = refreshed.ok
        ? `已保存传播名「${value || '（空）'}」，前台产品名已刷新`
        : `已保存传播名「${value || '（空）'}」${refreshNote(refreshed)}`;
      if (refreshed.ok) message.success(msg);
      else message.warning(msg);
      setEditing(null);
      setEpoch((n) => n + 1);
      onSaved();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      setSaving(false);
    }
  };

  const onEditDone = (edit: NonNullable<typeof editing>, save: boolean): void => {
    // 回车后再失焦会连发两次 done：同一次编辑只处理一次
    if (handledRef.current) return;
    if (!save || edit.value.trim() === edit.orig.trim()) {
      setEditing(null);
      return;
    }
    handledRef.current = true;
    void commit(edit).finally(() => {
      handledRef.current = false;
    });
  };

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
      width: 340,
      onCell: (r) => {
        const uk = r.unit ? unitRowKey(r.node.key, r.unit.config) : '';
        return {
          'data-testid': r.plat ? 'country-platform-row' : 'country-node',
          'data-node-key': r.node.key,
          'data-level': r.plat ? '平台' : r.unit ? '配置' : r.node.level,
          onClick: r.plat ? undefined : r.unit ? () => toggleUnit(uk) : () => toggle(r.node.key),
          style: { cursor: r.plat ? 'default' : 'pointer' },
        } as React.HTMLAttributes<HTMLElement>;
      },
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
              <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute, flexShrink: 0 }}>
                {unit.platformEntries.length} 平台
              </span>
            </span>
          );
        }
        const editingHere = editing?.key === node.key ? { value: editing.value } : null;
        return (
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, paddingLeft: depth * 16 }}>
            {node.children.length || node.level === '型号' ? (
              <button
                type="button"
                aria-label={effectiveExpanded.has(node.key) ? `收起 ${displayName({ level: node.level, name: node.name, display: node.display })}` : `展开 ${displayName({ level: node.level, name: node.name, display: node.display })}`}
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
            {node.level === '型号' ? (
              <CountryModelName
                node={node}
                editable={editable}
                editing={editingHere}
                saving={saving}
                onStart={() => {
                  handledRef.current = false;
                  setEditing({ key: node.key, brand: node.key.split('\u001f')[0], model: node.name, industry: node.industry, value: marketingMaintained(node) ? node.display : '', orig: marketingMaintained(node) ? node.display : '' });
                }}
                onChange={(v) => setEditing((prev) => (prev && prev.key === node.key ? { ...prev, value: v } : prev))}
                onDone={(save) => editing && onEditDone(editing, save)}
              />
            ) : (
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: node.level === '品牌' ? 600 : 400 }}>
                {displayName({ level: node.level, name: node.name, display: node.display })}
              </span>
            )}
            {node.own && node.level === '品牌' && (
              <span style={{ flexShrink: 0, fontSize: adminFont.note, lineHeight: '14px', color: selectSoftInk, background: selectSoft, borderRadius: radius.pill, padding: '0 6px' }}>主品牌</span>
            )}
          </span>
        );
      },
    },
    {
      title: '监控链接',
      key: 'links',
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
            <span style={{ color: color.mute }}>没有链接</span>
          );
        }
        if (r.unit) {
          return (
            <span className="tnum" style={{ fontSize: adminFont.note, color: r.unit.links.length ? color.mute : color.warningInk }}>
              {r.unit.links.length ? `${r.unit.links.length} 条链接` : '缺链接'}
            </span>
          );
        }
        return null;
      },
    },
    {
      title: '价格行数',
      key: 'priceRows',
      width: 96,
      align: 'right',
      render: (_: unknown, r) => {
        const n = r.plat ? r.plat.priceRows : r.unit ? r.unit.priceRows : r.node.priceRows;
        return <span className="tnum" style={numStyle}>{n ? formatInt(n) : r.plat || r.unit ? '0' : null}</span>;
      },
    },
    {
      title: '最新价',
      key: 'latest',
      // 2026-12-03：平台行「AED3,699 2026W48」在 144 下周次被折成两行——加宽并禁止折行
      width: 172,
      align: 'right',
      render: (_: unknown, r) => {
        const lp = r.plat ? r.plat.latestPrice : r.unit ? r.unit.latestPrice : null;
        const lw = r.plat ? r.plat.latestWeek : r.unit ? r.unit.latestWeek : r.node.latestWeek;
        if (r.plat || r.unit) {
          if (lp == null) return <span className="tnum" style={{ ...numStyle, color: color.mute }}>{weekLabel(lw)}</span>;
          return (
            <Tooltip title={r.plat ? `${r.plat.platform} · 最新有价周 ${weekLabel(lw)}` : `最新有价周 ${weekLabel(lw)}（全平台最低）`}>
              <span className="tnum" style={{ ...numStyle, textAlign: 'right', whiteSpace: 'nowrap' }} data-testid="country-latest-price">
                {currencySymbol(currency)}
                {Math.round(lp).toLocaleString('en-US')}
                <span style={{ color: color.mute, marginLeft: 6, fontVariantNumeric: 'tabular-nums' }}>{weekLabel(lw)}</span>
              </span>
            </Tooltip>
          );
        }
        return lw ? <span className="tnum" style={{ ...numStyle, textAlign: 'right', color: color.mute }}>{weekLabel(lw)}</span> : null;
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
        scroll={{ y: 560 }}
        pagination={false}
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

export default function ProductTreePage() {
  const { message } = App.useApp();
  const role = useRole();
  const canEdit = canEditConfig(role);
  const [linkRows, setLinkRows] = useState<TableRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [view, setView] = useState<'country' | 'product'>('country'); // 第六轮②：默认按国家
  const [country, setCountry] = useState<string>(firstCountry);
  const [industry, setIndustry] = useState<string>(DEFAULT_ADMIN_INDUSTRY);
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
  /** 传播名保存 refreshPack 后 dimProduct 原位置换（引用不变），epoch 触发矩阵重算 */
  const [epoch, setEpoch] = useState(0);

  // 新增产品弹窗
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
    是否我司: false,
    在采国家: '' as string,
  });

  const reloadAll = useCallback(async () => {
    setError(null);
    setTreeError(null);
    try {
      const l = await fetchAllRows('链接运营表');
      setLinkRows(l.rows);
    } catch (e) {
      setError(apiErrorText(e));
      return;
    }
    if (isServiceMode() && canEdit) {
      try {
        const t = await fetchAllRows('产品树');
        setTreeRows(t.rows);
      } catch (e) {
        setTreeRows(null);
        setTreeError(apiErrorText(e));
      }
    }
    setEpoch((n) => n + 1);
  }, [canEdit]);

  useEffect(() => {
    let alive = true;
    setError(null);
    fetchAllRows('链接运营表')
      .then((r) => {
        if (!alive) return;
        setError(null);
        setLinkRows(r.rows);
      })
      .catch((e: unknown) => {
        if (alive) setError(apiErrorText(e));
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!isServiceMode() || !canEdit) return;
    let alive = true;
    setTreeError(null);
    fetchAllRows('产品树')
      .then((r) => {
        if (!alive) return;
        setTreeError(null);
        setTreeRows(r.rows);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setTreeRows(null);
        setTreeError(apiErrorText(e));
      });
    return () => {
      alive = false;
    };
  }, [canEdit]);

  const knownBrands = useMemo(
    () => [...new Set(dimProduct.map((p) => p.brand))].sort((a, b) => a.localeCompare(b, 'en')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [epoch],
  );

  /** 品牌在产品树里是不是我司（同品牌取已有型号的判定；新品牌 = undefined） */
  const brandIsOwn = (brand: string): boolean | undefined => {
    const b = brand.trim().toLowerCase();
    if (!b) return undefined;
    return dimProduct.find((p) => p.brand.toLowerCase() === b)?.is_own;
  };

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
      // 「是否我司」按品牌带出默认值——全站判定我司是按产品树行读、服务端导入补树时按品牌沿用（审计 C-39）
      是否我司: brandIsOwn(brand) ?? false,
      在采国家: country,
    });
    setAddOpen(true);
  };

  const submitAddProduct = async (): Promise<void> => {
    const brand = addForm.品牌.trim();
    const model = addForm.型号.trim();
    if (!addForm.产业 || !brand || !model) {
      message.warning('请填写产业、品牌与型号');
      return;
    }
    // 同 产业 × 品牌 × 型号 × 配置 的变体（只差大小写 / 空格 / 标点）也拦住——此前只有服务端那句笼统的行键重复报错（审计 C-39）
    const cat1 = addForm.配置1.trim();
    const cat2 = addForm.配置2.trim();
    const dup = dimProduct.find(
      (p) =>
        (INDUSTRY_LABELS[p.industry] ?? p.industry) === addForm.产业 &&
        p.brand.toLowerCase() === brand.toLowerCase() &&
        nk(p.model_name) === nk(model) &&
        (p.cat1 ?? '').trim() === cat1 &&
        (p.cat2 ?? '').trim() === cat2,
    );
    if (dup) {
      message.warning(`产品树里已有「${brandLabelOf(dup.brand)} ${dup.model_name}」${[dup.cat1, dup.cat2].filter(Boolean).join(' · ') ? `（${[dup.cat1, dup.cat2].filter(Boolean).join(' · ')}）` : ''}，型号写法只差大小写 / 空格 / 标点`);
      return;
    }
    const rowDup = (treeRows ?? []).find(
      (r) =>
        (r['产业'] ?? '').trim() === addForm.产业 &&
        (r['品牌'] ?? '').trim().toLowerCase() === brand.toLowerCase() &&
        nk(r['型号'] ?? '') === nk(model) &&
        (r['配置1'] ?? '').trim() === cat1 &&
        (r['配置2'] ?? '').trim() === cat2,
    );
    if (rowDup) {
      message.warning(`产品树里已有「${brandLabelOf(rowDup['品牌'] ?? brand)} ${rowDup['型号'] ?? model}」${[rowDup['配置1'], rowDup['配置2']].filter(Boolean).join(' · ') ? `（${[rowDup['配置1'], rowDup['配置2']].filter(Boolean).join(' · ')}）` : ''}`);
      return;
    }
    setAddBusy(true);
    try {
      const row: TableRow = {
        产业: addForm.产业,
        品牌: brand,
        型号: model,
        系列: addForm.系列.trim(),
        传播名: addForm.传播名.trim(),
        配置1: addForm.配置1.trim(),
        配置2: addForm.配置2.trim(),
        配置3: '',
        配置4: '',
        上一代产品: '',
        是否我司: addForm.是否我司 ? '是' : '否',
        在采国家: addForm.在采国家.trim(),
        价格行数: '0',
      };
      await writeRows('产品树', [row], [], `管理台-新增产品（${brand} ${model}）`);
      const refreshed = await refreshPack();
      const msg = refreshed.ok
        ? `已新增产品「${brandLabelOf(brand)} ${model}」，数据包已刷新`
        : `已新增产品「${brandLabelOf(brand)} ${model}」${refreshNote(refreshed)}`;
      if (refreshed.ok) message.success(msg);
      else message.warning(msg);
      setAddOpen(false);
      await reloadAll();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      setAddBusy(false);
    }
  };

  const matrix: CoverageMatrix = useMemo(
    () => buildCoverageMatrix({ regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows: linkRows ?? [], industry }),
    // dimProduct / factPriceWeekly 保存传播名后被原位置换，epoch 兜底重算
    [linkRows, industry, epoch],
  );

  // 当前产业下各国的「平台覆盖」；顶部只用当前选中的这一国（2026-12-03 Eason：上面已经选了国家，
  // 下面只显示单国家的内容，不出各国家 / 地区部矩阵——暂时没有「全选一个地区部」的选项）
  const industryCountryPlatforms = useMemo(() => {
    void epoch;
    return buildIndustryCountryPlatforms(industry);
  }, [industry, epoch]);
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
      width: 260,
      onCell: (r) => ({
        'data-testid': 'coverage-node',
        'data-node-key': r.row.key,
        onClick: r.hasKids ? () => toggle(r.row.key) : undefined,
        style: { cursor: r.hasKids ? 'pointer' : 'default' },
      } as React.HTMLAttributes<HTMLElement>),
      render: (_: unknown, r) => <RowName flat={r} expanded={effectiveExpanded.has(r.row.key)} onToggle={toggle} hit={!!hits?.has(r.row.key)} />,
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

  if (error && linkRows == null) {
    return (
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
    );
  }
  if (linkRows == null) return <Spin style={{ display: 'block', margin: `${space.xl}px auto` }} tip="正在读取链接运营表…"><div style={{ height: 80 }} /></Spin>;

  const current = dimRegion.find((r) => r.country_code === country);
  const countryValue = current ? [current.region_code, current.country_code] : undefined;

  return (
    <AdminProvider>
      <div className="lpl-admin-page">
        <AdminPageHeader
          title="产品覆盖"
          meta={view === 'country' ? `${countryNameOf(country)} · ${industry}` : `${industry} · ${formatInt(matrix.countries.length)} 国`}
          extra={
            <Space size={space.xs} wrap>
              <Segmented
                size="small"
                aria-label="查看视角"
                data-testid="coverage-view"
                value={view}
                // 两个视角的搜索口径不同（按国家能搜平台，按产品只搜型号）：切视角时清空搜索词，避免带着旧词看到「没有匹配」（审计 C-40）
                onChange={(v) => {
                  setView(v as 'country' | 'product');
                  setQuery('');
                }}
                options={[{ label: '按国家', value: 'country' }, { label: '按产品', value: 'product' }]}
              />
              {canEdit && isServiceMode() && (
                <Button size="small" type="primary" icon={<PlusOutlined />} onClick={openAddModal}>
                  新增产品
                </Button>
              )}
              <TableQuickIO table="产品树" extraTables={['链接运营表']} canEdit={canEdit} onImported={reloadAll} />
            </Space>
          }
        />

        {/* 统一筛选条（按国家与按产品两视角均配完整筛选器） */}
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
                      setCountryBrandFilter('');
                      setCountryPlatformFilter('');
                    }
                  }}
                />
              </span>
            </span>
          )}
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: space.xs }}>
            <span style={{ fontSize: adminFont.body, color: color.mute }}>产业</span>
            <Segmented
              size="small"
              aria-label="产业"
              value={industry}
              onChange={(v) => {
                setIndustry(String(v));
                setCell(null);
                setCountryBrandFilter('');
                setCountryPlatformFilter('');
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
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder={view === 'country' ? '搜索品牌 / 型号 / 平台' : '搜索型号'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="搜索型号"
            style={{ width: 190 }}
          />
        </AdminFilterBar>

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
                linkRows={linkRows}
                treeRows={treeRows}
                onSaved={() => setEpoch((n) => n + 1)}
                onBrandsReady={setCountryBrands}
                onPlatformsReady={setCountryPlatforms}
              />
            </>
          ) : (
            <Table<FlatRow>
              className="lpl-admin-table"
              size="small"
              rowKey={(r) => r.row.key}
              dataSource={flat}
              scroll={{ x: 260 + matrix.countries.length * 76, y: 432 }}
              pagination={false}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={query ? '没有匹配的型号' : '没有数据'} /> }}
              columns={columns}
            />
          )}
        </div>

        {view === 'product' && (
          <DetailPanel cell={cell} title={cellTitle} units={detail} onlyNoLink={onlyNoLink} onOnlyNoLink={setOnlyNoLink} noLinkCount={noLinkCount} />
        )}
      </div>

      {/* 新增产品弹窗（直接写入产品树表） */}
      <Modal
        title="新增产品"
        open={addOpen}
        onCancel={() => setAddOpen(false)}
        onOk={() => void submitAddProduct()}
        okText="保存并刷新"
        cancelText="取消"
        confirmLoading={addBusy}
        width={520}
        destroyOnHidden
      >
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.md, fontSize: adminFont.body }}>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>产业 *</div>
            <Select
              size="small"
              popupMatchSelectWidth={false}
              style={{ width: '100%' }}
              value={addForm.产业}
              onChange={(v) => setAddForm((f) => ({ ...f, 产业: v }))}
              options={ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }))}
            />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>品牌 *（可选择或直接输入新品牌）</div>
            <Input
              size="small"
              value={addForm.品牌}
              onChange={(e) => {
                const nextBrand = e.target.value;
                // 已有品牌：跟着品牌的既有判定走
                const own = brandIsOwn(nextBrand);
                setAddForm((f) => ({ ...f, 品牌: nextBrand, 是否我司: own ?? f.是否我司 }));
              }}
              placeholder="品牌"
              list="lpl-known-brands"
            />
            <datalist id="lpl-known-brands">
              {knownBrands.map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>系列</div>
            <Input size="small" value={addForm.系列} onChange={(e) => setAddForm((f) => ({ ...f, 系列: e.target.value }))} placeholder="系列" />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>型号 *（优先从已有标准名选取）</div>
            <CanonicalModelSelect
              value={addForm.型号}
              onChange={(next) => setAddForm((f) => ({ ...f, 型号: next }))}
              onAdopt={(opt) =>
                setAddForm((f) => ({
                  ...f,
                  品牌: f.品牌 || opt.brand,
                  型号: opt.model,
                  传播名: opt.marketingName || f.传播名,
                  系列: opt.series || f.系列,
                  是否我司: opt.brand ? (brandIsOwn(opt.brand) ?? opt.isOwn) : f.是否我司,
                }))
              }
              industry={addForm.产业}
              brand={addForm.品牌}
              treeRows={treeRows ?? undefined}
              placeholder="型号"
              ariaLabel="型号"
            />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>传播名（可选）</div>
            <Input size="small" value={addForm.传播名} onChange={(e) => setAddForm((f) => ({ ...f, 传播名: e.target.value }))} placeholder="脱离品牌易混淆时填写" />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>在采国家（可多选 / 搜索）</div>
            <CanonicalCountrySelect
              mode="multiple"
              value={addForm.在采国家 ? addForm.在采国家.split(/[,、\s]+/).filter(Boolean) : []}
              onChange={(vals) => setAddForm((f) => ({ ...f, 在采国家: Array.isArray(vals) ? vals.join(',') : vals }))}
              placeholder="选择国家"
              ariaLabel="在采国家"
            />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>配置1（如内存容量）</div>
            <Input size="small" value={addForm.配置1} onChange={(e) => setAddForm((f) => ({ ...f, 配置1: e.target.value }))} placeholder="如 12+512GB" />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>配置2（可选）</div>
            <Input size="small" value={addForm.配置2} onChange={(e) => setAddForm((f) => ({ ...f, 配置2: e.target.value }))} placeholder="如 46mm / Pro" />
          </div>
          <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: space.sm }}>
            <Switch size="small" checked={addForm.是否我司} onChange={(v) => setAddForm((f) => ({ ...f, 是否我司: v }))} aria-label="是否自有主品牌" />
            <span style={{ fontSize: adminFont.body, color: color.body }}>是否自有主品牌</span>
            {brandIsOwn(addForm.品牌) != null && brandIsOwn(addForm.品牌) !== addForm.是否我司 && (
              <span role="alert" data-testid="add-product-own-mismatch" style={{ fontSize: adminFont.note, color: color.warningInk }}>
                该品牌的其它型号都标为「{brandIsOwn(addForm.品牌) ? '主品牌' : '竞品'}」，这里不一致会让前台把这个型号当竞品
              </span>
            )}
          </div>
        </div>
      </Modal>
    </AdminProvider>
  );
}

function DetailPanel({
  cell,
  title,
  units,
  onlyNoLink,
  onOnlyNoLink,
  noLinkCount,
}: {
  cell: CellRef | null;
  title: string;
  units: CoverageUnit[];
  onlyNoLink: boolean;
  onOnlyNoLink: (v: boolean) => void;
  noLinkCount: number;
}): React.ReactNode {
  const rows = units.flatMap((u) => {
    const c = cell ? u.cells.get(cell.country) : undefined;
    const platNames = new Set<string>([
      ...(c?.platforms ?? []),
      ...(c ? [...c.platformStats.keys()] : []),
      ...(c?.links ?? []).map((l) => l.platform.trim() || '未标注平台'),
    ]);
    if (platNames.size === 0) {
      return [{ key: `${u.brand}|${u.series}|${u.model}|${u.config}|_`, u, platform: '', links: [] as string[], priceRows: c?.priceRows ?? 0, latestWeek: c?.latestWeek ?? '' }];
    }
    return [...platNames].sort((a, b) => a.localeCompare(b, 'en')).map((plat) => {
      const ps = c?.platformStats.get(plat);
      return {
        key: `${u.brand}|${u.series}|${u.model}|${u.config}|${plat}`,
        u,
        platform: plat,
        links: (c?.links ?? []).filter((l) => (l.platform.trim() || '未标注平台') === plat).map((l) => l.url),
        priceRows: ps?.priceRows ?? 0,
        latestWeek: ps?.latestWeek ?? '',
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
        <Table<{ key: string; u: CoverageUnit; platform: string; links: string[]; priceRows: number; latestWeek: string }>
          className="lpl-admin-table"
          size="small"
          rowKey="key"
          dataSource={rows}
          pagination={rows.length > 50 ? { pageSize: 50, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {t} 行</span> } : false}
          locale={{ emptyText: onlyNoLink ? '该范围的产品都有监控链接' : '该范围内没有产品' }}
          columns={[
            { title: '品牌', key: 'brand', width: 104, ellipsis: true, render: (_: unknown, r) => <span title={r.u.brand}>{brandLabelOf(r.u.brand)}</span> },
            // 第六轮⑥：型号显示名 = 传播名 ‖ 型号；未维护（display = 型号原文）灰字
            {
              title: '型号',
              key: 'model',
              width: 196,
              ellipsis: true,
              render: (_: unknown, r) => (
                <span style={{ fontWeight: 500, color: r.u.modelDisplay !== r.u.model ? color.ink : color.mute }} title={r.u.modelDisplay !== r.u.model ? `${r.u.modelDisplay}（传播名）· ${r.u.model}` : r.u.model}>
                  {r.u.modelDisplay || '（空）'}
                </span>
              ),
            },
            { title: '配置', key: 'config', width: 132, ellipsis: true, render: (_: unknown, r) => r.u.config || '—' },
            {
              title: '平台',
              key: 'platform',
              width: 124,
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
                ) : (
                  <span style={{ color: color.mute }}>没有链接</span>
                ),
            },
            { title: '价格行数', key: 'priceRows', width: 88, align: 'right', render: (_: unknown, r) => <span className="tnum" style={numStyle}>{formatInt(r.priceRows)}</span> },
            { title: '最近有价周', key: 'week', width: 100, align: 'right', render: (_: unknown, r) => <span className="tnum" style={{ ...numStyle, textAlign: 'right' }}>{weekLabel(r.latestWeek)}</span> },
          ]}
        />
      )}
    </section>
  );
}
