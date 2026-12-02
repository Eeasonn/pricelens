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
// 决策见 .impeccable/surfaces/admin-product-tree.md。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, Empty, Input, Modal, Segmented, Select, Space, Spin, Switch, Table, Tooltip } from 'antd';
import { DownOutlined, EditOutlined, PlusOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { currencyOfCountry, dimChannel, dimProduct, dimRegion, factPriceWeekly } from '../../data';
import { fetchAllRows, refreshPack, writeRows, type TableRow } from '../../data/adminApi';
import { brandLabelOf } from '../../components/BrandMark';
import RegionCountrySelect from '../../components/FilterBar/RegionCountrySelect';
import { color, currencySymbol, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { AdminCard, AdminProvider, ExtLink, adminFont, countryNameOf, countryOptions, formatInt, numStyle, weekLabel } from './adminUi';
import { canEditConfig, useRole } from '../../access/role';
import { isServiceMode } from '../../data/serviceMode';
import {
  COVERAGE_INDUSTRIES,
  buildCoverageMatrix,
  buildCountryTree,
  coverageDetail,
  nk,
  searchCoverage,
  type CountryNode,
  type CountryUnit,
  type CoverageMatrix,
  type CoverageRow,
  type CoverageUnit,
} from './productTreeModel';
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
        <span style={{ flexShrink: 0, fontSize: adminFont.note, lineHeight: '14px', color: selectSoftInk, background: selectSoft, borderRadius: radius.pill, padding: '0 6px' }}>我司</span>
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
  /** 配置行（型号展开后的叶子） */
  unit?: CountryUnit;
}

function flattenCountry(brands: readonly CountryNode[], expanded: ReadonlySet<string>, out: CountryFlatRow[], depth = 0): void {
  for (const node of brands) {
    out.push({ node, depth });
    if (!expanded.has(node.key)) continue;
    if (node.level === '型号') {
      for (const unit of node.units) out.push({ node, depth: depth + 1, unit });
    } else if (node.children.length) {
      flattenCountry(node.children, expanded, out, depth + 1);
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
  linkFilter: 'all' | 'nolink';
  searchQuery: string;
  /** 产品树表行（服务器模式才取；传播名写回要提交整行） */
  treeRows: TableRow[] | null;
  onSaved: () => void;
  onBrandsReady: (brands: string[]) => void;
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
  linkFilter,
  searchQuery,
  linkRows,
  treeRows,
  onSaved,
  onBrandsReady,
}: CountryProps & { linkRows: TableRow[] }): React.ReactNode {
  const { message } = App.useApp();
  const [epoch, setEpoch] = useState(0); // 传播名保存后 refreshPack 原位置换 dimProduct，靠 epoch 重建树
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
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
  }, [tree, onBrandsReady]);

  /** 按品牌 / 缺链接 / 搜索词过滤后的品牌树 */
  const filteredBrands = useMemo(() => {
    const q = searchQuery.trim() ? nk(searchQuery) : '';
    const onlyMissing = linkFilter === 'nolink';
    if (!brandFilter && !q && !onlyMissing) return tree.brands;
    const out: CountryNode[] = [];
    for (const b of tree.brands) {
      if (brandFilter && b.name !== brandFilter) continue;
      const brandHit = !!q && (nk(b.name).includes(q) || nk(brandLabelOf(b.name)).includes(q));
      const nextSeries: CountryNode[] = [];
      for (const s of b.children) {
        const seriesHit = brandHit || (!!q && nk(s.name).includes(q));
        const nextModels: CountryNode[] = [];
        for (const m of s.children) {
          const modelHit = seriesHit || (!!q && (nk(m.name).includes(q) || nk(m.display).includes(q)));
          const units = m.units.filter((u) => {
            if (onlyMissing && u.links.length > 0) return false;
            if (!q || modelHit) return true;
            return nk(u.config).includes(q) || u.platforms.some((pl) => nk(pl).includes(q));
          });
          if (!units.length && (onlyMissing || (q && !modelHit))) continue;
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
  }, [tree, brandFilter, linkFilter, searchQuery]);

  // 换国家 / 产业：展开状态回到默认（展开到系列层）
  useEffect(() => {
    const s = new Set<string>();
    defaultExpand(tree.brands, s);
    setExpanded(s);
    setEditing(null);
  }, [tree]);

  // 筛选缺链接或搜索时自动展开命中型号以便直接查看配置与链接
  const effectiveExpanded = useMemo(() => {
    if (!searchQuery.trim() && linkFilter === 'all') return expanded;
    const next = new Set(expanded);
    for (const b of filteredBrands) {
      next.add(b.key);
      for (const s of b.children) {
        next.add(s.key);
        for (const m of s.children) next.add(m.key);
      }
    }
    return next;
  }, [expanded, filteredBrands, searchQuery, linkFilter]);

  const toggle = (key: string): void =>
    setExpanded((prev) => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key);
      else n.add(key);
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
      await refreshPack();
      message.success(`已保存传播名「${value || '（空）'}」，前台产品名已刷新`);
      setEditing(null);
      setEpoch((n) => n + 1);
      onSaved();
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const onEditDone = (edit: NonNullable<typeof editing>, save: boolean): void => {
    // 回车后再失焦会连发两次 done：同一次编辑只处理一次
    if (handledRef.current) return;
    handledRef.current = true;
    setEditing(null);
    if (!save || edit.value.trim() === edit.orig.trim()) return;
    void commit(edit).finally(() => {
      handledRef.current = false;
    });
  };

  const currency = currencyOfCountry(country);

  const flat = useMemo(() => {
    const out: CountryFlatRow[] = [];
    flattenCountry(filteredBrands, effectiveExpanded, out);
    return out;
  }, [filteredBrands, effectiveExpanded]);

  const columns: ColumnsType<CountryFlatRow> = [
    {
      title: '品牌 / 系列 / 型号',
      key: 'node',
      fixed: 'left',
      width: 300,
      onCell: (r) => ({
        'data-testid': 'country-node',
        'data-node-key': r.node.key,
        'data-level': r.node.level,
        onClick: r.unit ? undefined : () => toggle(r.node.key),
        style: { cursor: r.unit ? 'default' : 'pointer' },
      } as React.HTMLAttributes<HTMLElement>),
      render: (_: unknown, r) => {
        const { node, depth, unit } = r;
        if (unit) {
          return (
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, paddingLeft: depth * 16 + 22, color: color.mute }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{unit.config || '（无配置）'}</span>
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
              <span style={{ flexShrink: 0, fontSize: adminFont.note, lineHeight: '14px', color: selectSoftInk, background: selectSoft, borderRadius: radius.pill, padding: '0 6px' }}>我司</span>
            )}
          </span>
        );
      },
    },
    { title: '配置', key: 'cfg', width: 150, ellipsis: true, render: (_: unknown, r) => (r.unit ? <span title={r.unit.config}>{r.unit.config || '—'}</span> : null) },
    { title: '在采平台', key: 'plat', width: 130, ellipsis: true, render: (_: unknown, r) => (r.unit?.platforms.length ? <span title={r.unit.platforms.join('、')}>{r.unit.platforms.join('、')}</span> : null) },
    {
      title: '监控链接',
      key: 'links',
      render: (_: unknown, r) =>
        r.unit ? (
          r.unit.links.length ? (
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              {r.unit.links.map((l) => (
                <ExtLink key={l.url} href={l.url} title={`${l.platform ? `${l.platform} · ` : ''}${l.url}`}>
                  {l.platform || '链接'}
                </ExtLink>
              ))}
            </span>
          ) : (
            <span style={{ color: color.mute }}>没有链接</span>
          )
        ) : null,
    },
    {
      title: '价格行数',
      key: 'priceRows',
      width: 92,
      align: 'right',
      render: (_: unknown, r) => <span className="tnum" style={numStyle}>{r.unit ? formatInt(r.unit.priceRows) : r.node.priceRows ? formatInt(r.node.priceRows) : null}</span>,
    },
    {
      title: '最新价',
      key: 'latest',
      width: 128,
      align: 'right',
      render: (_: unknown, r) => {
        if (r.unit) {
          if (r.unit.latestPrice == null) return <span className="tnum" style={{ ...numStyle, color: color.mute }}>{weekLabel(r.unit.latestWeek)}</span>;
          return (
            <Tooltip title={`最新有价周 ${weekLabel(r.unit.latestWeek)}（本币，周内最低）`}>
              <span className="tnum" style={{ ...numStyle, textAlign: 'right' }} data-testid="country-latest-price">
                {currencySymbol(currency)}
                {Math.round(r.unit.latestPrice).toLocaleString('en-US')}
                <span style={{ color: color.mute, marginLeft: 6, fontVariantNumeric: 'tabular-nums' }}>{weekLabel(r.unit.latestWeek)}</span>
              </span>
            </Tooltip>
          );
        }
        return r.node.latestWeek ? <span className="tnum" style={{ ...numStyle, textAlign: 'right', color: color.mute }}>{weekLabel(r.node.latestWeek)}</span> : null;
      },
    },
  ];

  const modelCount = useMemo(() => filteredBrands.reduce((sum, b) => sum + b.children.reduce((s2, ser) => s2 + ser.children.reduce((s3, m) => s3 + m.units.length, 0), 0), 0), [filteredBrands]);
  return (
    <AdminCard
      title={`品牌产品树 · ${tree.countryName}`}
      extra={
        <span className="tnum" style={{ fontSize: adminFont.body, color: color.mute }} data-testid="country-tree-count">
          {formatInt(filteredBrands.length)} 个品牌 · {formatInt(modelCount)} 个配置单元
        </span>
      }
    >
      <Table<CountryFlatRow>
        className="lpl-admin-table"
        size="small"
        rowKey={(r) => (r.unit ? `${r.node.key}\u001f${r.unit.config}` : r.node.key)}
        dataSource={flat}
        scroll={{ y: 560 }}
        pagination={false}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该国没有价格或链接数据" /> }}
        columns={columns}
      />
      <p style={{ margin: `${space.sm}px 0 0`, fontSize: adminFont.note, color: color.mute }}>
        型号灰字 = 传播名未维护（脱离品牌看不懂时可就地补：铅笔 / 双击编辑，保存后前台产品名一起更新）；配置行 = 该国的采集链接与最新价。
      </p>
    </AdminCard>
  );
}

/** 初始国家 = 第一个启用国家（默认平台表序，与竞品对标同口径） */
const firstCountry = (): string => [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? '';

const PRODUCT_INDUSTRIES = COVERAGE_INDUSTRIES.filter(Boolean);

export default function ProductTreePage() {
  const { message } = App.useApp();
  const role = useRole();
  const canEdit = canEditConfig(role);
  const [linkRows, setLinkRows] = useState<TableRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'country' | 'product'>('country'); // 第六轮②：默认按国家
  const [country, setCountry] = useState<string>(firstCountry);
  const [industry, setIndustry] = useState<string>('');
  const [query, setQuery] = useState('');
  const [countryBrandFilter, setCountryBrandFilter] = useState<string>('');
  const [countryLinkFilter, setCountryLinkFilter] = useState<'all' | 'nolink'>('all');
  const [countryBrands, setCountryBrands] = useState<string[]>([]);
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
    产业: '手机',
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
    try {
      const l = await fetchAllRows('链接运营表');
      setLinkRows(l.rows);
      if (isServiceMode() && canEdit) {
        const t = await fetchAllRows('产品树');
        setTreeRows(t.rows);
      }
      setEpoch((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [canEdit]);

  useEffect(() => {
    let alive = true;
    fetchAllRows('链接运营表')
      .then((r) => alive && setLinkRows(r.rows))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!isServiceMode() || !canEdit) return;
    let alive = true;
    fetchAllRows('产品树')
      .then((r) => alive && setTreeRows(r.rows))
      .catch(() => alive && setTreeRows([]));
    return () => {
      alive = false;
    };
  }, [canEdit]);

  const knownBrands = useMemo(
    () => [...new Set(dimProduct.map((p) => p.brand))].sort((a, b) => a.localeCompare(b, 'en')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [epoch],
  );

  const openAddModal = (): void => {
    setAddForm({
      产业: industry || PRODUCT_INDUSTRIES[0] || '手机',
      品牌: countryBrandFilter || '',
      系列: '',
      型号: '',
      传播名: '',
      配置1: '',
      配置2: '',
      是否我司: false,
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
      await refreshPack();
      message.success(`已新增产品「${brandLabelOf(brand)} ${model}」，数据包已刷新`);
      setAddOpen(false);
      await reloadAll();
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      setAddBusy(false);
    }
  };

  const matrix: CoverageMatrix = useMemo(
    () => buildCoverageMatrix({ regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows: linkRows ?? [], industry }),
    // dimProduct / factPriceWeekly 保存传播名后被原位置换，epoch 兜底重算
    [linkRows, industry, epoch],
  );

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
        return {
          'data-testid': 'coverage-cell',
          'data-node-key': r.row.key,
          'data-country': code,
          'data-count': n,
          onClick: n > 0 ? () => setCell({ rowKey: r.row.key, country: code }) : undefined,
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

  if (error) return <Alert type="error" showIcon message={`链接运营表读取失败：${error}`} />;
  if (linkRows == null) return <Spin style={{ display: 'block', margin: `${space.xl}px auto` }} tip="正在读取链接运营表…"><div style={{ height: 80 }} /></Spin>;

  const current = dimRegion.find((r) => r.country_code === country);
  const countryValue = current ? [current.region_code, current.country_code] : undefined;

  return (
    <AdminProvider>
      <AdminCard
        title="产品覆盖"
        extra={
          <Space size={space.xs} wrap>
            <Segmented
              size="small"
              aria-label="查看视角"
              data-testid="coverage-view"
              value={view}
              onChange={(v) => setView(v as 'country' | 'product')}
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
      >
        {/* 统一筛选条（按国家与按产品两视角均配完整筛选器） */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: space.sm,
            flexWrap: 'wrap',
            paddingBottom: space.md,
            marginBottom: space.md,
            borderBottom: `1px solid ${color.hairline}`,
          }}
        >
          {view === 'country' && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: space.xs }}>
              <span style={{ fontSize: adminFont.body, color: color.mute }}>国家</span>
              <span style={{ width: 168 }} data-testid="coverage-country-box">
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
              }}
              options={COVERAGE_INDUSTRIES.map((x) => ({ label: x || '全部', value: x }))}
            />
          </span>
          {view === 'country' && (
            <>
              <Select
                size="small"
                aria-label="品牌筛选"
                value={countryBrandFilter}
                onChange={setCountryBrandFilter}
                style={{ width: 132 }}
                options={[{ value: '', label: '全部品牌' }, ...countryBrands.map((b) => ({ value: b, label: brandLabelOf(b) }))]}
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
            </>
          )}
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder={view === 'country' ? '搜索品牌 / 系列 / 型号 / 配置' : '搜索型号（忽略大小写、空格与标点）'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="搜索型号"
            style={{ width: 220 }}
          />
        </div>

        {view === 'country' ? (
          <CountryTreeView
            country={country}
            industry={industry}
            brandFilter={countryBrandFilter}
            linkFilter={countryLinkFilter}
            searchQuery={query}
            linkRows={linkRows}
            treeRows={treeRows}
            onSaved={() => setEpoch((n) => n + 1)}
            onBrandsReady={setCountryBrands}
          />
        ) : (
          <>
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
            <p style={{ margin: `${space.sm}px 0 0`, fontSize: adminFont.note, color: color.mute }}>
              格子 = 该品牌 / 系列 / 型号在该国有价格数据的型号数（型号行 = 配置数）；点格子查看产品明细。国家按默认平台表顺序，空白 = 没有价格数据。
            </p>
          </>
        )}
      </AdminCard>
      {view === 'product' && (
        <>
          <div style={{ height: space.base }} />
          <DetailPanel cell={cell} title={cellTitle} units={detail} onlyNoLink={onlyNoLink} onOnlyNoLink={setOnlyNoLink} noLinkCount={noLinkCount} />
        </>
      )}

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
              style={{ width: '100%' }}
              value={addForm.产业}
              onChange={(v) => setAddForm((f) => ({ ...f, 产业: v }))}
              options={PRODUCT_INDUSTRIES.map((x) => ({ value: x, label: x }))}
            />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>品牌 *（可选择或直接输入新品牌）</div>
            <Input
              size="small"
              value={addForm.品牌}
              onChange={(e) => setAddForm((f) => ({ ...f, 品牌: e.target.value }))}
              placeholder="如 HUAWEI / APPLE / 新品牌"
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
            <Input size="small" value={addForm.系列} onChange={(e) => setAddForm((f) => ({ ...f, 系列: e.target.value }))} placeholder="如 Mate / iPhone / Galaxy S" />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>型号 *</div>
            <Input size="small" value={addForm.型号} onChange={(e) => setAddForm((f) => ({ ...f, 型号: e.target.value }))} placeholder="如 Mate 80 Pro" />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>传播名（可选）</div>
            <Input size="small" value={addForm.传播名} onChange={(e) => setAddForm((f) => ({ ...f, 传播名: e.target.value }))} placeholder="脱离品牌易混淆时填写" />
          </div>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>在采国家（逗号分隔编码）</div>
            <Select
              size="small"
              mode="multiple"
              style={{ width: '100%' }}
              value={addForm.在采国家 ? addForm.在采国家.split(/[,、\s]+/).filter(Boolean) : []}
              onChange={(vals: string[]) => setAddForm((f) => ({ ...f, 在采国家: vals.join(',') }))}
              options={countryOptions()}
              placeholder="选择国家"
              optionFilterProp="label"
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
            <Switch size="small" checked={addForm.是否我司} onChange={(v) => setAddForm((f) => ({ ...f, 是否我司: v }))} />
            <span style={{ fontSize: adminFont.body, color: color.body }}>是否我司产品</span>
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
  const rows = units.map((u) => {
    const c = cell ? u.cells.get(cell.country) : undefined;
    return { u, c };
  });
  return (
    <AdminCard
      title={cell ? `产品明细 · ${title}` : '产品明细'}
      extra={
        cell && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: space.md }}>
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
        )
      }
    >
      {!cell ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="点击上方矩阵的格子，查看该范围的产品明细与监控链接" />
      ) : (
        <Table<{ u: CoverageUnit; c?: { priceRows: number; platforms: string[]; latestWeek: string; links: { platform: string; url: string }[] } }>
          className="lpl-admin-table"
          size="small"
          rowKey={(r) => `${r.u.brand}|${r.u.series}|${r.u.model}|${r.u.config}`}
          dataSource={rows}
          pagination={rows.length > 50 ? { pageSize: 50, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {t} 行</span> } : false}
          locale={{ emptyText: onlyNoLink ? '该范围的产品都有监控链接' : '该范围内没有产品' }}
          columns={[
            { title: '品牌', key: 'brand', width: 110, ellipsis: true, render: (_: unknown, r) => <span title={r.u.brand}>{brandLabelOf(r.u.brand)}</span> },
            // 第六轮⑥：型号显示名 = 传播名 ‖ 型号；未维护（display = 型号原文）灰字
            {
              title: '型号',
              key: 'model',
              width: 200,
              ellipsis: true,
              render: (_: unknown, r) => (
                <span style={{ fontWeight: 500, color: r.u.modelDisplay !== r.u.model ? color.ink : color.mute }} title={r.u.modelDisplay !== r.u.model ? `${r.u.modelDisplay}（传播名）· ${r.u.model}` : r.u.model}>
                  {r.u.modelDisplay || '（空）'}
                </span>
              ),
            },
            { title: '配置', key: 'config', width: 140, ellipsis: true, render: (_: unknown, r) => r.u.config || '—' },
            { title: '在采平台', key: 'platforms', width: 160, render: (_: unknown, r) => (r.c?.platforms.length ? r.c.platforms.join('、') : '—') },
            {
              title: '监控链接',
              key: 'links',
              render: (_: unknown, r) =>
                r.c?.links.length ? (
                  <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    {r.c.links.map((l) => (
                      <ExtLink key={l.url} href={l.url} title={`${l.platform ? `${l.platform} · ` : ''}${l.url}`}>
                        {l.platform || '链接'}
                      </ExtLink>
                    ))}
                  </span>
                ) : (
                  <span style={{ color: color.mute }}>没有链接</span>
                ),
            },
            { title: '价格行数', key: 'priceRows', width: 92, align: 'right', render: (_: unknown, r) => <span className="tnum" style={numStyle}>{formatInt(r.c?.priceRows ?? 0)}</span> },
            { title: '最近有价周', key: 'week', width: 104, align: 'right', render: (_: unknown, r) => <span className="tnum" style={{ ...numStyle, textAlign: 'right' }}>{weekLabel(r.c?.latestWeek ?? '')}</span> },
          ]}
        />
      )}
    </AdminCard>
  );
}
