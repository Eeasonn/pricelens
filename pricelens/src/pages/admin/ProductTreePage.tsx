// ============================================================
// 数据管理台 · 产品覆盖（2026-12-02 重做，替代旧「产品树」逐层树）：
// 顶部产业 Segmented（全部 / 手机 / 平板 / 穿戴 / 音频 / IoT / PC）+ 搜索型号；
// 主体 = 覆盖矩阵：行 = 品牌（可展开 系列 → 型号），列 = 国家（中文名，按默认平台表顺序），
// 格子 = 该行在该国有价格数据的型号数 / 配置数（tnum，没有就留空）。点格子 → 下方直接列出
// 该范围内的产品明细（型号 × 配置：在采平台、监控链接（带平台名、可点）、价格行数、最近有价周），
// 支持只看没有链接的产品；明细分页。决策见 .impeccable/surfaces/admin-product-tree.md。
// 数据：价格行数取数据包事实行（与主表 1:1）；链接取链接运营表（服务器 / 内置表）。
// ============================================================
import { useEffect, useMemo, useState } from 'react';
import { Alert, Checkbox, ConfigProvider, Empty, Input, Segmented, Spin, Table } from 'antd';
import { DownOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { dimChannel, dimProduct, dimRegion, factPriceWeekly } from '../../data';
import { fetchAllRows, type TableRow } from '../../data/adminApi';
import { filterBarTheme } from '../../components/FilterBar';
import { brandLabelOf } from '../../components/BrandMark';
import { color, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { AdminCard, ExtLink, adminFont, countryNameOf, formatInt, numStyle, weekLabel } from './adminUi';
import {
  COVERAGE_INDUSTRIES,
  buildCoverageMatrix,
  coverageDetail,
  searchCoverage,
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

/** 展示名：品牌行用品牌显示名（Huawei 而不是 HUAWEI——Eason 2026-12-02：不要 IT 键值），其余层原样 */
const displayName = (u: { level: string; name: string }): string => (u.level === '品牌' ? brandLabelOf(u.name) : u.name);

export default function ProductTreePage() {
  const [linkRows, setLinkRows] = useState<TableRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [industry, setIndustry] = useState<string>('');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [cell, setCell] = useState<CellRef | null>(null);
  const [onlyNoLink, setOnlyNoLink] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchAllRows('链接运营表')
      .then((r) => alive && setLinkRows(r.rows))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, []);

  const matrix: CoverageMatrix = useMemo(
    () => buildCoverageMatrix({ regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows: linkRows ?? [], industry }),
    [linkRows, industry],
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

  return (
    <ConfigProvider theme={filterBarTheme}>
      <AdminCard
        title="产品覆盖"
        extra={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: space.md, flexWrap: 'wrap' }}>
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
          </span>
        }
      >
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
      </AdminCard>
      <div style={{ height: space.base }} />
      <DetailPanel cell={cell} title={cellTitle} units={detail} onlyNoLink={onlyNoLink} onOnlyNoLink={setOnlyNoLink} noLinkCount={noLinkCount} />
    </ConfigProvider>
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
            { title: '型号', key: 'model', width: 200, ellipsis: true, render: (_: unknown, r) => <span style={{ fontWeight: 500 }}>{r.u.model || '（空）'}</span> },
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
