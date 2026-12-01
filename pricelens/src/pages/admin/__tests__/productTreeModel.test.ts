// ============================================================
// 数据管理台 · 产品树模型（B1）：
//  · 每个节点的链接数 = 对链接运营表按同一过滤条件直接计数（链接1–12 非空单元格数）；
//  · 价格行数 = 事实行按同一路径直接计数；层级 = 国家 → 产业 → 品牌 → 系列 → 型号 → 配置；
//  · 国家顺序 = 默认平台表顺序（dimRegion.sort）；搜索按 nk（忽略大小写 / 空格 / 标点）。
// 用内置数据（真实 9 张表打出的包 + 内置链接运营表）跑，不造假数据。
// ============================================================
import { describe, expect, it } from 'vitest';
import { gunzipSync, strFromU8 } from 'fflate';
import tablesB64 from '../../../data/tables_static_gzip.b64.txt?raw';
import { dimChannel, dimProduct, dimRegion, factPriceWeekly } from '../../../data';
import { INDUSTRY_LABELS } from '../../../dataModel/scope';
import {
  LINK_COLS,
  TREE_LEVELS,
  buildProductTree,
  configKeyOf,
  linkRowMatches,
  nk,
  nodeLinkItems,
  searchModels,
  type TreeNode,
} from '../productTreeModel';

const unb64 = (b64: string): Uint8Array => Uint8Array.from(atob(b64.trim()), (ch) => ch.charCodeAt(0));
const staticTables = JSON.parse(strFromU8(gunzipSync(unb64(tablesB64)))) as { tables: Record<string, { columns: string[]; rows: string[][] }> };
const lt = staticTables.tables['链接运营表'];
const linkRows = lt.rows.map((line) => Object.fromEntries(lt.columns.map((c, i) => [c, line[i] ?? ''])));

const tree = buildProductTree({ regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows });

/** 直接计数：链接运营表按节点过滤后，数链接1–12 非空单元格 */
const directLinks = (n: TreeNode): number =>
  linkRows.filter((r) => linkRowMatches(r, n.filter)).reduce((s, r) => s + LINK_COLS.filter((c) => (r[c] ?? '').trim()).length, 0);

/** 直接计数：事实行按节点过滤 */
const productBy = new Map(dimProduct.map((p) => [p.sku_id, p]));
const directPrice = (n: TreeNode): number =>
  factPriceWeekly.filter((f) => {
    const p = productBy.get(f.sku_id);
    if (!p) return false;
    const path = [f.country_code, INDUSTRY_LABELS[p.industry], p.brand, p.series, p.model_name, configKeyOf([p.cat1, p.cat2, p.cat3])];
    return TREE_LEVELS.every((lv, i) => n.filter[lv] == null || n.filter[lv] === path[i]);
  }).length;

describe('产品树：链接数与链接运营表一致', () => {
  it('根节点（国家）链接数之和 = 链接运营表全部链接单元格数', () => {
    const total = linkRows.reduce((s, r) => s + LINK_COLS.filter((c) => (r[c] ?? '').trim()).length, 0);
    expect(total).toBeGreaterThan(1000);
    expect(tree.roots.reduce((s, n) => s + n.links, 0)).toBe(total);
    expect(tree.linkItems.length).toBe(total);
  });

  it('抽样各层节点：节点链接数 = 按同一过滤直接计数；右侧清单条数 = 节点链接数', () => {
    const byLevel = new Map<string, TreeNode[]>();
    for (const n of tree.byKey.values()) {
      const arr = byLevel.get(n.level) ?? [];
      arr.push(n);
      byLevel.set(n.level, arr);
    }
    for (const lv of TREE_LEVELS) {
      const nodes = (byLevel.get(lv) ?? []).filter((n) => n.links > 0);
      if (lv !== '配置') expect(nodes.length, lv).toBeGreaterThan(0);
      // 每层取首、中、尾 3 个
      for (const n of [nodes[0], nodes[Math.floor(nodes.length / 2)], nodes[nodes.length - 1]].filter(Boolean)) {
        expect(n.links, `${lv} ${n.key}`).toBe(directLinks(n));
        expect(nodeLinkItems(tree, n.filter).length).toBe(n.links);
      }
    }
  });

  it('价格行数 = 事实行按同一路径直接计数；国家价格行数之和 = 全部事实行', () => {
    expect(tree.roots.reduce((s, n) => s + n.priceRows, 0)).toBe(factPriceWeekly.filter((f) => productBy.has(f.sku_id)).length);
    const sample = [...tree.byKey.values()].filter((n) => n.level === '型号').slice(0, 5);
    for (const n of sample) expect(n.priceRows).toBe(directPrice(n));
  });
});

describe('产品树：结构与顺序', () => {
  it('国家按默认平台表顺序（dimRegion.sort）', () => {
    const order = [...dimRegion].sort((a, b) => a.sort - b.sort).map((r) => r.country_code);
    const roots = tree.roots.map((n) => n.name);
    expect(roots).toEqual(order.filter((c) => roots.includes(c)));
  });

  it('层级依次为 国家 → 产业 → 品牌 → 系列 → 型号（→ 配置）', () => {
    const root = tree.roots[0];
    const ind = [...root.children.values()][0];
    const brand = [...ind.children.values()][0];
    const series = [...brand.children.values()][0];
    const model = [...series.children.values()][0];
    expect([root.level, ind.level, brand.level, series.level, model.level]).toEqual(['国家', '产业', '品牌', '系列', '型号']);
  });

  it('搜索按 nk 模糊：大小写 / 空格 / 标点不同也能命中，并带出祖先以便展开', () => {
    const anyModel = [...tree.byKey.values()].find((n) => n.level === '型号' && /\s/.test(n.name))!;
    const q = anyModel.name.toUpperCase().replace(/\s+/g, '');
    const { matches, expand } = searchModels(tree, q);
    expect(matches).toContain(anyModel.key);
    expect(expand.length).toBeGreaterThanOrEqual(4);
    expect(nk('Galaxy  S25+')).toBe('galaxys25+');
  });
});
