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
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Checkbox, Empty, Input, Segmented, Spin, Table, Tooltip } from 'antd';
import { DownOutlined, EditOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { currencyOfCountry, dimChannel, dimProduct, dimRegion, factPriceWeekly } from '../../data';
import { fetchAllRows, refreshPack, writeRows, type TableRow } from '../../data/adminApi';
import { brandLabelOf } from '../../components/BrandMark';
import RegionCountrySelect from '../../components/FilterBar/RegionCountrySelect';
import { color, currencySymbol, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { AdminCard, AdminProvider, ExtLink, adminFont, countryNameOf, formatInt, numStyle, weekLabel } from './adminUi';
import { canEditConfig, useRole } from '../../access/role';
import { isServiceMode } from '../../data/serviceMode';
import {
  COVERAGE_INDUSTRIES,
  buildCoverageMatrix,
  buildCountryTree,
  coverageDetail,
  searchCoverage,
  type CountryNode,
  type CountryUnit,
  type CoverageMatrix,
  type CoverageRow,
  type CoverageUnit,
} from './productTreeModel';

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
  /** 产品树表行（服务器模式才取；传播名写回要提交整行） */
  treeRows: TableRow[] | null;
  onSaved: () => void;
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

function CountryTreeView({ country, industry, linkRows, treeRows, onSaved }: CountryProps & { linkRows: TableRow[] }): React.ReactNode {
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

  // 换国家 / 产业：展开状态回到默认（展开到系列层）
  useEffect(() => {
    const s = new Set<string>();
    defaultExpand(tree.brands, s);
    setExpanded(s);
    setEditing(null);
  }, [tree]);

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
    flattenCountry(tree.brands, expanded, out);
    return out;
  }, [tree, expanded]);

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
                aria-label={expanded.has(node.key) ? `收起 ${displayName({ level: node.level, name: node.name, display: node.display })}` : `展开 ${displayName({ level: node.level, name: node.name, display: node.display })}`}
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(node.key);
                }}
                style={{ width: 16, height: 16, border: 'none', background: 'transparent', padding: 0, color: color.mute, cursor: 'pointer', display: 'grid', placeItems: 'center', flexShrink: 0 }}
              >
                {expanded.has(node.key) ? <DownOutlined style={{ fontSize: 9 }} /> : <RightOutlined style={{ fontSize: 9 }} />}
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

  const modelCount = tree.units.length;
  return (
    <AdminCard
      title={`品牌产品树 · ${tree.countryName}`}
      extra={
        <span className="tnum" style={{ fontSize: adminFont.body, color: color.mute }} data-testid="country-tree-count">
          {formatInt(tree.brands.length)} 个品牌 · {formatInt(modelCount)} 个配置单元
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

export default function ProductTreePage() {
  const role = useRole();
  const [linkRows, setLinkRows] = useState<TableRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'country' | 'product'>('country'); // 第六轮②：默认按国家
  const [country, setCountry] = useState<string>(firstCountry);
  const [industry, setIndustry] = useState<string>('');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [cell, setCell] = useState<CellRef | null>(null);
  const [onlyNoLink, setOnlyNoLink] = useState(false);
  /** 产品树表行（传播名就地编辑要提交整行；只有服务器模式有写入口，静态模式不取） */
  const [treeRows, setTreeRows] = useState<TableRow[] | null>(null);
  /** 传播名保存 refreshPack 后 dimProduct 原位置换（引用不变），epoch 触发矩阵重算 */
  const [epoch, setEpoch] = useState(0);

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
    if (!isServiceMode() || !canEditConfig(role)) return;
    let alive = true;
    fetchAllRows('产品树')
      .then((r) => alive && setTreeRows(r.rows))
      .catch(() => alive && setTreeRows([]));
    return () => {
      alive = false;
    };
  }, [role]);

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
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: space.md, flexWrap: 'wrap' }}>
            {/* 第六轮②：视角切换——按国家（默认，与主图同一查看视角）| 按产品（覆盖矩阵） */}
            <Segmented
              size="small"
              aria-label="查看视角"
              data-testid="coverage-view"
              value={view}
              onChange={(v) => setView(v as 'country' | 'product')}
              options={[{ label: '按国家', value: 'country' }, { label: '按产品', value: 'product' }]}
            />
            {view === 'country' && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: space.sm }}>
                <span style={{ fontSize: adminFont.body, color: color.mute }}>国家</span>
                <span style={{ width: 168 }} data-testid="coverage-country-box">
                  <RegionCountrySelect
                    size="small"
                    ariaLabel="国家"
                    value={countryValue}
                    placeholder="选择国家"
                    onChange={(path) => {
                      const code = path[path.length - 1];
                      if (typeof code === 'string') setCountry(code);
                    }}
                  />
                </span>
              </span>
            )}
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: space.sm }}>
              <span style={{ fontSize: adminFont.body, color: color.mute }}>产业</span>
              <Segmented
                size="small"
                aria-label="产业"
                value={industry}
                onChange={(v) => {
                  setIndustry(String(v));
                  setCell(null);
                }}
                options={COVERAGE_INDUSTRIES.map((x) => ({ label: x || '全部', value: x }))}
              />
            </span>
            {view === 'product' && (
              <Input
                allowClear
                size="small"
                prefix={<SearchOutlined style={{ color: color.mute }} />}
                placeholder="搜索型号（忽略大小写、空格与标点）"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="搜索型号"
                style={{ width: 220 }}
              />
            )}
          </span>
        }
      >
        {view === 'country' ? (
          <CountryTreeView country={country} industry={industry} linkRows={linkRows} treeRows={treeRows} onSaved={() => setEpoch((n) => n + 1)} />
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
