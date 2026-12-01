// ============================================================
// 数据管理台 · 产品树（B1）：左树（国家 → 产业 → 品牌 → 系列 → 型号 → 配置，逐层懒展开、
// 虚拟滚动）+ 右侧节点面板（汇总 + 链接清单）。决策见 .impeccable/surfaces/admin-product-tree.md。
// 数据：价格行数取数据包事实行（与主表 1:1）；链接数取链接运营表（服务器 / 内置表）。
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Empty, Input, Spin, Table } from 'antd';
import { RightOutlined, DownOutlined, SearchOutlined } from '@ant-design/icons';
import { dimChannel, dimProduct, dimRegion, factPriceWeekly } from '../../data';
import { fetchAllRows, type TableRow } from '../../data/adminApi';
import { color, fontSize, radius, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { AdminCard, ExtLink, formatInt, monoStyle, numStyle, weekLabel } from './adminUi';
import {
  buildProductTree,
  nodeLinkItems,
  searchModels,
  sortedChildren,
  TREE_KEY_SEP,
  type LinkItem,
  type ProductTree,
  type TreeNode,
} from './productTreeModel';

const ROW_H = 28;
const VIEW_H = 640;

interface FlatRow {
  node: TreeNode;
  depth: number;
  hasKids: boolean;
}

function flatten(tree: ProductTree, expanded: Set<string>, only: Set<string> | null): FlatRow[] {
  const out: FlatRow[] = [];
  const walk = (nodes: TreeNode[], depth: number): void => {
    for (const n of nodes) {
      if (only && !only.has(n.key)) continue;
      const hasKids = n.children.size > 0;
      out.push({ node: n, depth, hasKids });
      if (hasKids && expanded.has(n.key)) walk(sortedChildren(n), depth + 1);
    }
  };
  walk(tree.roots, 0);
  return out;
}

export default function ProductTreePage() {
  const [linkRows, setLinkRows] = useState<TableRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let alive = true;
    fetchAllRows('链接运营表')
      .then((r) => alive && setLinkRows(r.rows))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, []);

  const tree = useMemo(
    () => (linkRows ? buildProductTree({ regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows }) : null),
    [linkRows],
  );

  const search = useMemo(() => (tree && query.trim() ? searchModels(tree, query) : null), [tree, query]);
  // 搜索时：只显示命中型号及其祖先（祖先自动展开）
  const only = useMemo(() => {
    if (!search) return null;
    const s = new Set<string>(search.expand);
    for (const k of search.matches) s.add(k);
    return s;
  }, [search]);
  const effectiveExpanded = useMemo(() => (search ? new Set([...expanded, ...search.expand]) : expanded), [expanded, search]);
  const rows = useMemo(() => (tree ? flatten(tree, effectiveExpanded, only) : []), [tree, effectiveExpanded, only]);

  const toggle = (key: string): void =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - 5);
  const last = Math.min(rows.length, first + Math.ceil(VIEW_H / ROW_H) + 10);
  const selectedIdx = selected ? rows.findIndex((r) => r.node.key === selected) : -1;

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (!rows.length) return;
    const i = selectedIdx < 0 ? 0 : selectedIdx;
    const go = (j: number): void => {
      const k = Math.max(0, Math.min(rows.length - 1, j));
      setSelected(rows[k].node.key);
      const el = scrollRef.current;
      if (el) {
        const top = k * ROW_H;
        if (top < el.scrollTop) el.scrollTop = top;
        else if (top + ROW_H > el.scrollTop + VIEW_H) el.scrollTop = top + ROW_H - VIEW_H;
      }
      e.preventDefault();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'ArrowRight' && rows[i]?.hasKids && !effectiveExpanded.has(rows[i].node.key)) {
      toggle(rows[i].node.key);
      e.preventDefault();
    } else if (e.key === 'ArrowLeft' && rows[i] && effectiveExpanded.has(rows[i].node.key)) {
      toggle(rows[i].node.key);
      e.preventDefault();
    } else if (e.key === 'Enter' && rows[i]?.hasKids) {
      toggle(rows[i].node.key);
      e.preventDefault();
    }
  };

  const node = selected && tree ? tree.byKey.get(selected) ?? null : null;

  if (error) return <Alert type="error" showIcon message={`链接运营表读取失败：${error}`} />;
  if (!tree) return <Spin style={{ display: 'block', margin: `${space.xl}px auto` }} tip="正在读取链接运营表…"><div style={{ height: 80 }} /></Spin>;

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(420px, 520px) 1fr', gap: space.base, alignItems: 'start' }}>
      <AdminCard
        title="产品树"
        extra={<span style={{ fontSize: fontSize.caption, color: color.mute }}>国家按默认平台表顺序</span>}
      >
        <Input
          allowClear
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索型号（忽略大小写、空格与标点）"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="搜索型号"
          style={{ marginBottom: space.sm }}
        />
        <div
          role="tree"
          aria-label="产品树"
          tabIndex={0}
          onKeyDown={onKeyDown}
          style={{ border: `1px solid ${color.hairline}`, borderRadius: radius.control, outlineOffset: 2 }}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 64px 64px',
              gap: space.sm,
              padding: `0 ${space.sm}px`,
              height: ROW_H,
              alignItems: 'center',
              borderBottom: `1px solid ${color.hairline}`,
              fontSize: fontSize.caption,
              color: color.mute,
              background: color.canvasSoft,
            }}
          >
            <span>节点</span>
            <span style={{ textAlign: 'right' }}>价格行数</span>
            <span style={{ textAlign: 'right' }}>链接数</span>
          </div>
          <div ref={scrollRef} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} style={{ height: VIEW_H, overflowY: 'auto', position: 'relative' }}>
            {rows.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={query ? '没有匹配的型号' : '没有数据'} />}
            <div style={{ height: rows.length * ROW_H, position: 'relative' }}>
              {rows.slice(first, last).map((r, i) => {
                const idx = first + i;
                const on = r.node.key === selected;
                const open = effectiveExpanded.has(r.node.key);
                const hit = search?.matches.includes(r.node.key);
                return (
                  <div
                    key={r.node.key}
                    role="treeitem"
                    aria-level={r.depth + 1}
                    aria-selected={on}
                    aria-expanded={r.hasKids ? open : undefined}
                    data-node-key={r.node.key}
                    onClick={() => setSelected(r.node.key)}
                    onDoubleClick={() => r.hasKids && toggle(r.node.key)}
                    style={{
                      position: 'absolute',
                      top: idx * ROW_H,
                      left: 0,
                      right: 0,
                      height: ROW_H,
                      display: 'grid',
                      gridTemplateColumns: '1fr 64px 64px',
                      gap: space.sm,
                      alignItems: 'center',
                      padding: `0 ${space.sm}px`,
                      background: on ? selectSoft : idx % 2 ? color.canvasSoft : color.canvas,
                      color: on ? selectSoftInk : color.ink,
                      fontSize: 13,
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 4, paddingLeft: r.depth * 14, minWidth: 0 }}>
                      {r.hasKids ? (
                        <button
                          type="button"
                          aria-label={open ? `收起 ${r.node.name}` : `展开 ${r.node.name}`}
                          tabIndex={-1}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggle(r.node.key);
                          }}
                          style={{ width: 16, height: 16, border: 'none', background: 'transparent', padding: 0, color: color.mute, cursor: 'pointer', display: 'grid', placeItems: 'center' }}
                        >
                          {open ? <DownOutlined style={{ fontSize: 9 }} /> : <RightOutlined style={{ fontSize: 9 }} />}
                        </button>
                      ) : (
                        <span style={{ width: 16 }} />
                      )}
                      <span style={{ fontSize: fontSize.caption, color: color.mute, flexShrink: 0 }}>{r.node.level}</span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: hit ? 600 : 400 }}>{r.node.name || '（空）'}</span>
                    </span>
                    <span className="tnum" style={numStyle}>{formatInt(r.node.priceRows)}</span>
                    <span className="tnum" style={numStyle}>{formatInt(r.node.links)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        <p style={{ margin: `${space.sm}px 0 0`, fontSize: fontSize.caption, color: color.mute }}>
          ↑↓ 选择 · → 展开 · ← 收起 · 双击展开
        </p>
      </AdminCard>
      <NodePanel tree={tree} node={node} />
    </div>
  );
}

function NodePanel({ tree, node }: { tree: ProductTree; node: TreeNode | null }) {
  const items = useMemo(() => (node ? nodeLinkItems(tree, node.filter) : []), [tree, node]);
  if (!node) {
    return (
      <AdminCard title="节点详情">
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="在左侧选择一个节点，查看价格行数、在采平台与监控链接" />
      </AdminCard>
    );
  }
  const crumbs = node.key.split(TREE_KEY_SEP);
  const stat = (label: string, value: React.ReactNode, num = true) => (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: fontSize.caption, color: color.mute }}>{label}</div>
      <div className={num ? 'tnum' : undefined} style={{ fontSize: 16, fontWeight: 600, color: color.ink, marginTop: 2 }}>{value}</div>
    </div>
  );
  return (
    <AdminCard title={<span>{crumbs.join(' / ')}</span>}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: space.base, paddingBottom: space.md, borderBottom: `1px solid ${color.hairline}`, marginBottom: space.md }}>
        {stat('价格行数', formatInt(node.priceRows))}
        {stat('监控链接数', formatInt(node.links))}
        {stat('在采平台', <span style={{ fontSize: 13, fontWeight: 500 }}>{[...node.platforms].sort().join('、') || '—'}</span>, false)}
        {stat('最近有价周', <span style={monoStyle}>{weekLabel(node.latestWeek)}</span>, false)}
      </div>
      <Table<LinkItem>
        size="small"
        rowKey={(r) => `${r.rowId}|${r.url}`}
        dataSource={items}
        pagination={items.length > 50 ? { pageSize: 50, showSizeChanger: false } : false}
        locale={{ emptyText: '该节点下没有监控链接' }}
        columns={[
          { title: '国家', dataIndex: 'country', width: 64 },
          { title: '平台', dataIndex: 'platform', width: 110 },
          { title: '型号', dataIndex: 'model', width: 180, ellipsis: true },
          { title: '配置', dataIndex: 'config', width: 110, render: (v: string) => v || '—' },
          { title: '链接', dataIndex: 'url', render: (v: string) => <ExtLink href={v} /> },
          {
            title: '采集行数',
            dataIndex: 'rows',
            width: 84,
            align: 'right',
            render: (v: number) => <span className="tnum" style={numStyle}>{formatInt(v)}</span>,
          },
        ]}
      />
    </AdminCard>
  );
}
