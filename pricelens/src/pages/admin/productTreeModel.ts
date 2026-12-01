// ============================================================
// 数据管理台 · 产品树模型（B1，纯函数，可单测）。
// 层级：国家 → 产业 → 品牌 → 系列 → 型号 → 配置（型号无配置时型号即叶子）。
// 每个节点两项计数：
//  · 价格行数 = 价格主表行数（事实行与主表 1:1，取数据包事实行计数，按 SKU → 产品属性归位）；
//  · 监控链接数 = 链接运营表该节点下「链接1–链接12」非空单元格个数。
// 节点过滤条件（NodeFilter）对两张表用同一口径；单测保证「节点链接数 = 对链接运营表按同一过滤直接计数」。
// 通用规则：不按具体型号 / 品牌 / 国家分支；国家顺序 = 国家默认平台表行序（dimRegion.sort）。
// ============================================================
import type { DimChannel, DimProduct, DimRegion, FactPriceWeekly } from '../../dataModel/types';
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import type { TableRow } from '../../data/adminApi';

export const TREE_LEVELS = ['国家', '产业', '品牌', '系列', '型号', '配置'] as const;
export type TreeLevel = (typeof TREE_LEVELS)[number];

/** 节点过滤：从根到该节点的各层取值（缺省 = 不限） */
export type NodeFilter = Partial<Record<TreeLevel, string>>;

export const LINK_COLS = Array.from({ length: 12 }, (_, i) => `链接${i + 1}`);
const CONFIG_COLS = ['配置1', '配置2', '配置3', '配置4'];

/** 配置键 = 配置1–4 非空值以「 / 」连接（与打包 romram 同一规则）；全空 = ''（型号即叶子） */
export function configKeyOf(parts: (string | null | undefined)[]): string {
  return parts.map((x) => (x ?? '').trim()).filter(Boolean).join(' / ');
}

export interface LinkItem {
  rowId: string;
  /** 该链接在树上的 6 层路径（国家 / 产业 / 品牌 / 系列 / 型号 / 配置） */
  path: string[];
  country: string;
  platform: string;
  brand: string;
  model: string;
  config: string;
  url: string;
  rows: number;
}

/** 一条事实 / 链接行在树上的位置（6 层取值） */
type Path = [string, string, string, string, string, string];

export interface TreeNode {
  key: string;
  level: TreeLevel;
  name: string;
  /** 根到本节点的过滤条件 */
  filter: NodeFilter;
  priceRows: number;
  links: number;
  /** 采到价格的平台 */
  platforms: Set<string>;
  /** 最近有价周（YYYYWW） */
  latestWeek: string;
  children: Map<string, TreeNode>;
}

export interface ProductTree {
  roots: TreeNode[];
  byKey: Map<string, TreeNode>;
  linkItems: LinkItem[];
}

const SEP = '\u001f';

function newNode(level: TreeLevel, name: string, filter: NodeFilter, key: string): TreeNode {
  return { key, level, name, filter, priceRows: 0, links: 0, platforms: new Set(), latestWeek: '', children: new Map() };
}

/** 链接运营表行 → 路径；产业列是中文（手机 / 平板…），与事实行产业代码经 INDUSTRY_LABELS 对齐 */
export function linkPathOf(r: TableRow): Path {
  return [r['国家'] ?? '', r['产业'] ?? '', r['品牌'] ?? '', r['系列'] ?? '', r['型号'] ?? '', configKeyOf(CONFIG_COLS.map((c) => r[c]))];
}

export function linkCountOf(r: TableRow): number {
  return LINK_COLS.reduce((n, c) => n + ((r[c] ?? '').trim() ? 1 : 0), 0);
}

/** 行是否落在节点过滤内（链接运营表口径）——单测与右侧清单共用 */
export function linkRowMatches(r: TableRow, f: NodeFilter): boolean {
  const p = linkPathOf(r);
  return TREE_LEVELS.every((lv, i) => f[lv] == null || f[lv] === p[i]);
}

export function buildProductTree(input: {
  regions: DimRegion[];
  products: DimProduct[];
  channels: DimChannel[];
  facts: FactPriceWeekly[];
  linkRows: TableRow[];
}): ProductTree {
  const byKey = new Map<string, TreeNode>();
  const rootMap = new Map<string, TreeNode>();
  const touch = (path: Path): TreeNode[] => {
    const chain: TreeNode[] = [];
    let level = rootMap;
    const filter: NodeFilter = {};
    let key = '';
    for (let i = 0; i < TREE_LEVELS.length; i++) {
      const lv = TREE_LEVELS[i];
      const name = path[i];
      if (lv === '配置' && !name) break; // 无配置：型号即叶子
      filter[lv] = name;
      key = key ? `${key}${SEP}${name}` : name;
      let node = level.get(name);
      if (!node) {
        node = newNode(lv, name, { ...filter }, key);
        level.set(name, node);
        byKey.set(key, node);
      }
      chain.push(node);
      level = node.children;
    }
    return chain;
  };

  const productBy = new Map(input.products.map((p) => [p.sku_id, p]));
  const platformBy = new Map(input.channels.map((c) => [c.channel_id, c.platform]));
  for (const f of input.facts) {
    const p = productBy.get(f.sku_id);
    if (!p) continue;
    const path: Path = [
      f.country_code,
      INDUSTRY_LABELS[p.industry] ?? p.industry,
      p.brand,
      p.series,
      p.model_name,
      configKeyOf([p.cat1, p.cat2, p.cat3]),
    ];
    const platform = platformBy.get(f.channel_id) ?? '';
    for (const n of touch(path)) {
      n.priceRows += 1;
      if (platform) n.platforms.add(platform);
      if (f.price_local != null && f.week_id > n.latestWeek) n.latestWeek = f.week_id;
    }
  }

  const linkItems: LinkItem[] = [];
  for (const r of input.linkRows) {
    const count = linkCountOf(r);
    const path = linkPathOf(r);
    for (const n of touch(path)) n.links += count;
    for (const c of LINK_COLS) {
      const url = (r[c] ?? '').trim();
      if (!url) continue;
      linkItems.push({
        rowId: r['行ID'] ?? '',
        path,
        country: path[0],
        platform: r['平台'] ?? '',
        brand: path[2],
        model: path[4],
        config: path[5],
        url,
        rows: Number(r['采集行数']) || 0,
      });
    }
  }

  const countryOrder = new Map([...input.regions].sort((a, b) => a.sort - b.sort).map((r, i) => [r.country_code, i]));
  const roots = [...rootMap.values()].sort(
    (a, b) => (countryOrder.get(a.name) ?? 1e9) - (countryOrder.get(b.name) ?? 1e9) || a.name.localeCompare(b.name),
  );
  return { roots, byKey, linkItems };
}

/** 子节点排序：产业按产业固定顺序，其余按名称 */
const INDUSTRY_SEQ = ['手机', '平板', '穿戴', '音频', 'IoT', 'PC'];
export function sortedChildren(n: TreeNode): TreeNode[] {
  const kids = [...n.children.values()];
  if (n.level === '国家') return kids.sort((a, b) => (INDUSTRY_SEQ.indexOf(a.name) + 99) % 99 - (INDUSTRY_SEQ.indexOf(b.name) + 99) % 99 || a.name.localeCompare(b.name));
  return kids.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
}

/** 型号名规范化键（与服务端 nk 同口径：NFKC → 小写 → 去空白与标点，+ 号保留） */
export function nk(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/英寸/g, '')
    .replace(/[\s–—/\\()（）[\]【】"'“”‘’,，.。·:：;；|、\-_`]+/g, '');
}

/** 搜索：型号名 nk 包含查询 nk 的型号节点 key 列表（含其祖先，用于自动展开） */
export function searchModels(tree: ProductTree, query: string, limit = 200): { matches: string[]; expand: string[] } {
  const q = nk(query);
  if (!q) return { matches: [], expand: [] };
  const matches: string[] = [];
  const expand = new Set<string>();
  for (const [key, n] of tree.byKey) {
    if (n.level !== '型号' || !nk(n.name).includes(q)) continue;
    matches.push(key);
    const parts = key.split(SEP);
    for (let i = 1; i < parts.length; i++) expand.add(parts.slice(0, i).join(SEP));
    if (matches.length >= limit) break;
  }
  return { matches, expand: [...expand] };
}

export function nodeLinkItems(tree: ProductTree, f: NodeFilter): LinkItem[] {
  return tree.linkItems.filter((it) => TREE_LEVELS.every((lv, i) => f[lv] == null || f[lv] === it.path[i]));
}

export const TREE_KEY_SEP = SEP;
