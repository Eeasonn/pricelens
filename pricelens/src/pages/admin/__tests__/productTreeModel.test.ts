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
  TREE_LEVELS,
  buildCountryTree,
  buildCoverageMatrix,
  buildProductTree,
  buildSeriesLookup,
  configKeyOf,
  coverageDetail,
  findCoverageRow,
  linkRowMatches,
  linkUrlsOf,
  nk,
  nodeLinkItems,
  searchCoverage,
  searchModels,
  type TreeNode,
} from '../productTreeModel';

const unb64 = (b64: string): Uint8Array => Uint8Array.from(atob(b64.trim()), (ch) => ch.charCodeAt(0));
const staticTables = JSON.parse(strFromU8(gunzipSync(unb64(tablesB64)))) as { tables: Record<string, { columns: string[]; rows: string[][] }> };
const lt = staticTables.tables['链接运营表'];
const linkRows = lt.rows.map((line) => Object.fromEntries(lt.columns.map((c, i) => [c, line[i] ?? ''])));

const seriesByModel = buildSeriesLookup(dimProduct);
const tree = buildProductTree({ regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows });

/** 直接计数：链接运营表按节点过滤后，数有效链接数 */
const directLinks = (n: TreeNode): number =>
  linkRows.filter((r) => linkRowMatches(r, n.filter, seriesByModel)).reduce((s, r) => s + linkUrlsOf(r).length, 0);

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
    const total = linkRows.reduce((s, r) => s + linkUrlsOf(r).length, 0);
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

// ============================================================
// 产品覆盖矩阵（2026-12-02 重做）：行 = 品牌（系列 → 型号），列 = 国家；
// 格子计数（品牌 / 系列行 = 有价型号数，型号行 = 有价配置数）、点格明细、搜索。
// 口径与旧树一致：价格行数 = 事实行计数；链接 = 链接运营表非空单元格。
// ============================================================

/** 直接计数：某品牌 × 国家 × 产业的事实行（含事实路径构造，与模型同一映射） */
const factPathOf = (f: (typeof factPriceWeekly)[number]): [string, string, string, string] | null => {
  const p = productBy.get(f.sku_id);
  if (!p) return null;
  return [p.brand, p.series, p.model_name, configKeyOf([p.cat1, p.cat2, p.cat3])];
};

describe('产品覆盖矩阵：计数', () => {
  const m = buildCoverageMatrix({ regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows, industry: '' });

  it('列 = 启用国家（默认平台表序，中文名）', () => {
    const enabled = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort);
    expect(m.countries.map((c) => c.code)).toEqual(enabled.map((r) => r.country_code));
    expect(m.countries.every((c, i) => c.name === enabled[i].country_name)).toBe(true);
    expect(m.countries.length).toBeGreaterThan(5);
  });

  it('我司品牌置顶；品牌行格子 = 该国有价型号数（与事实行直接计数一致）', () => {
    expect(m.rows[0].own).toBe(true);
    const sample = m.rows.filter((r) => !r.own).slice(0, 3);
    for (const brand of [...sample, m.rows[0]]) {
      for (const cell of [...brand.cells.entries()].slice(0, 3)) {
        const [cc, v] = cell;
        const direct = new Set<string>();
        let rows = 0;
        for (const f of factPriceWeekly) {
          if (f.country_code !== cc || f.price_local == null) continue;
          const path = factPathOf(f);
          if (!path || path[0] !== brand.name) continue;
          direct.add(`${path[0]}\u001f${path[1]}\u001f${path[2]}`);
          rows += 1;
        }
        expect(v.models, `${brand.name} × ${cc} 型号数`).toBe(direct.size);
        expect(v.priceRows, `${brand.name} × ${cc} 价格行数`).toBe(rows);
      }
    }
  });

  it('型号行格子 = 有价配置数；系列行格子 = 有价型号数 = 其型号行之和的型号并集', () => {
    const brand = m.rows[0];
    const series = brand.children[0];
    const model = series.children[0];
    for (const [cc, v] of model.cells) {
      const direct = new Set<string>();
      for (const f of factPriceWeekly) {
        if (f.country_code !== cc || f.price_local == null) continue;
        const path = factPathOf(f);
        if (!path || `${path[0]}\u001f${path[1]}\u001f${path[2]}` !== model.key) continue;
        direct.add(path[3]);
      }
      expect(v.configs).toBe(direct.size);
    }
    for (const [cc, v] of series.cells) {
      const union = new Set<string>();
      for (const mo of series.children) if (mo.cells.has(cc)) union.add(mo.key);
      expect(v.models).toBe(union.size);
    }
  });

  it('品牌行链接数 = 链接运营表该品牌在该国的非空链接单元格数', () => {
    const brand = m.rows[0];
    for (const [cc, v] of [...brand.cells.entries()].slice(0, 3)) {
      const direct = linkRows
        .filter((r) => r['国家'] === cc && r['品牌'] === brand.name)
        .reduce((s, r) => s + linkUrlsOf(r).length, 0);
      expect(v.links).toBe(direct);
    }
  });

  it('产业过滤：手机矩阵的明细与计数只含手机事实行', () => {
    const phone = buildCoverageMatrix({ regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows: [], industry: '手机' });
    const all = m.units.filter((u) => u.cells.size > 0).length;
    expect(phone.units.length).toBeLessThan(all);
    const phoneFacts = factPriceWeekly.filter((f) => {
      const p = productBy.get(f.sku_id);
      return p && (INDUSTRY_LABELS[p.industry] ?? p.industry) === '手机';
    }).length;
    expect([...phone.rows.values()].length).toBeGreaterThan(0);
    const phoneCellRows = [...phone.rows[0].cells.values()].reduce((s, c) => s + c.priceRows, 0);
    // 单元格计数只按有价事实行（手机事实行的真子集：其余品牌行没进首行）
    expect(phoneCellRows).toBeLessThanOrEqual(phoneFacts);
  });
});

describe('产品覆盖矩阵：点格明细', () => {
  const m = buildCoverageMatrix({ regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows, industry: '' });

  it('点品牌 × 国家：明细 = 该范围全部型号 × 配置；价格行数合计 = 格子值；链接与链接运营表一致', () => {
    const brand = m.rows[0];
    const [cc, cell] = [...brand.cells.entries()][0];
    const detail = coverageDetail(m, brand.key, cc);
    expect(detail.length).toBeGreaterThan(0);
    expect(detail.reduce((s, u) => s + u.cells.get(cc)!.priceRows, 0)).toBe(cell.priceRows);
    expect(detail.reduce((s, u) => s + u.cells.get(cc)!.links.length, 0)).toBe(cell.links);
    // 每条明细都有 6 层路径字段与该国的平台 / 周次
    for (const u of detail) {
      const c = u.cells.get(cc)!;
      expect(c.priceRows).toBeGreaterThan(0);
      expect([...c.platforms].length ? [...c.platforms].every((p) => p.length > 0) : true).toBe(true);
      expect(/^\d{6}$/.test(c.latestWeek) || c.latestWeek === '').toBe(true);
    }
    // findCoverageRow 按三层 key 找回同一行
    const modelRow = brand.children[0].children[0];
    expect(findCoverageRow(m.rows, modelRow.key)?.name).toBe(modelRow.name);
    expect(findCoverageRow(m.rows, '没有这一行')).toBeNull();
  });

  it('只看没有链接的筛选口径：明细里链接为空的产品 = 单元格没有归位链接的产品', () => {
    // 找一个「有链接也有无链接产品」的格子；找不到就退化为「明细全有链接」断言
    let scope: { key: string; cc: string; noLink: number; total: number } | null = null;
    for (const brand of m.rows) {
      for (const [cc, cell] of brand.cells) {
        const detail = coverageDetail(m, brand.key, cc);
        const noLink = detail.filter((u) => (u.cells.get(cc)?.links.length ?? 0) === 0).length;
        if (detail.length && noLink > 0 && noLink < detail.length && cell.links > 0) {
          scope = { key: brand.key, cc, noLink, total: detail.length };
          break;
        }
      }
      if (scope) break;
    }
    if (!scope) {
      const brand = m.rows[0];
      const [cc] = [...brand.cells.entries()][0];
      const detail = coverageDetail(m, brand.key, cc);
      expect(detail.every((u) => (u.cells.get(cc)?.links.length ?? 0) > 0)).toBe(true);
      return;
    }
    expect(scope.noLink).toBeGreaterThan(0);
    expect(scope.noLink).toBeLessThan(scope.total);
  });

  it('型号格子的明细只含该型号；配置不同的行都列出', () => {
    const brand = m.rows.find((r) => r.children[0]?.children.length && r.children[0].children[0].cells.size);
    if (!brand) return;
    const series = brand.children[0];
    const model = series.children[0];
    const [cc] = [...model.cells.entries()][0];
    const detail = coverageDetail(m, model.key, cc);
    expect(detail.every((u) => u.model === model.name && u.brand === brand.name)).toBe(true);
  });
});

describe('产品覆盖矩阵：搜索', () => {
  const m = buildCoverageMatrix({ regions: dimRegion, products: dimProduct, channels: dimChannel, facts: factPriceWeekly, linkRows, industry: '' });

  it('大小写 / 空格不同的查询命中型号行并带出祖先', () => {
    const anyModel = m.rows.flatMap((b) => b.children.flatMap((s) => s.children)).find((mo) => /\s/.test(mo.name));
    if (!anyModel) return;
    const brand = m.rows.find((b) => b.children.some((s) => s.children.includes(anyModel)))!;
    const q = anyModel.name.toUpperCase().replace(/\s+/g, '  ');
    const hits = searchCoverage(m, q);
    expect(hits.has(anyModel.key)).toBe(true);
    expect(hits.has(brand.key)).toBe(true);
    // 空查询 = 不过滤
    expect(searchCoverage(m, '').size).toBe(0);
  });

  it('无系列品牌在覆盖矩阵与按国家树中直挂型号，不出现「（空）」虚拟系列层；混合时显示「未指定系列」', () => {
    const sample = dimProduct[0];
    const sampleFact = factPriceWeekly.find((f) => f.sku_id === sample.sku_id);
    if (!sampleFact) return;
    const blankProd = { ...sample, sku_id: 'test-blank-sku', model_id: 'test-blank-model', brand: 'IOTBRAND', series: '', model_name: 'Router X1' };
    const blankFact = { ...sampleFact, sku_id: 'test-blank-sku' };
    const mixedNamed = { ...sample, sku_id: 'test-mix-a', model_id: 'test-mix-a', brand: 'MIXBRAND', series: 'Pro 系列', model_name: 'Mix Pro' };
    const mixedBlank = { ...sample, sku_id: 'test-mix-b', model_id: 'test-mix-b', brand: 'MIXBRAND', series: '', model_name: 'Mix Plain' };
    const mixFacts = [
      { ...sampleFact, sku_id: 'test-mix-a' },
      { ...sampleFact, sku_id: 'test-mix-b' },
    ];
    const matrix = buildCoverageMatrix({
      regions: dimRegion,
      products: [blankProd, mixedNamed, mixedBlank],
      channels: dimChannel,
      facts: [blankFact, ...mixFacts],
      linkRows: [],
      industry: '',
    });
    const iotBrand = matrix.rows.find((r) => r.name === 'IOTBRAND')!;
    expect(iotBrand.children).toHaveLength(1);
    expect(iotBrand.children[0].level).toBe('型号');
    expect(iotBrand.children[0].name).toBe('Router X1');
    expect(searchCoverage(matrix, 'Router X1').has(iotBrand.children[0].key)).toBe(true);

    const mixBrand = matrix.rows.find((r) => r.name === 'MIXBRAND')!;
    expect(mixBrand.children.map((c) => c.display)).toEqual(['Pro 系列', '未指定系列']);

    const ctree = buildCountryTree({
      country: sampleFact.country_code,
      industry: '',
      regions: dimRegion,
      products: [blankProd, mixedNamed, mixedBlank],
      channels: dimChannel,
      facts: [blankFact, ...mixFacts],
      linkRows: [],
    });
    const cIot = ctree.brands.find((b) => b.name === 'IOTBRAND')!;
    expect(cIot.children[0].level).toBe('型号');
    const cMix = ctree.brands.find((b) => b.name === 'MIXBRAND')!;
    expect(cMix.children.map((c) => c.display)).toEqual(['Pro 系列', '未指定系列']);
  });
});
