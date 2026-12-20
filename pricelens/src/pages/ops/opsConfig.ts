// ============================================================
// 国家运营工作台 · 业务自然列配置与通用纯函数
// 原则：运营界面严禁出现「配置1~配置5」字样，按产业自动映射为自然业务列名；
//       底层落盘严格复用 Schema V2 五槽配置（c1..c5 ↔ 配置1..配置5）。
// ============================================================

import { safeHttpUrl } from '../../dataModel/safeUrl';

export type OpsIndustry = '手机' | '平板' | '穿戴' | '音频' | 'PC' | 'IoT';
export type ConfigSlotKey = 'c1' | 'c2' | 'c3' | 'c4' | 'c5';

export interface OpsIndustryColumn {
  slot: '配置1' | '配置2' | '配置3' | '配置4' | '配置5';
  key: ConfigSlotKey;
  label: string;
  required: boolean;
  freeText: boolean;
  presets: readonly string[];
}

export const OPS_INDUSTRIES: readonly OpsIndustry[] = ['手机', '平板', '穿戴', '音频', 'PC', 'IoT'];

export const OPS_INDUSTRY_COLUMNS: Record<OpsIndustry, readonly OpsIndustryColumn[]> = {
  手机: [
    {
      slot: '配置1',
      key: 'c1',
      label: 'ROM+RAM',
      required: true,
      freeText: false,
      presets: ['4+64GB', '4+128GB', '6+128GB', '8+128GB', '8+256GB', '8+512GB', '12+256GB', '12+512GB', '16+512GB', '16+1TB'],
    },
    { slot: '配置2', key: 'c2', label: '网络制式', required: false, freeText: false, presets: ['4G', '5G'] },
    { slot: '配置5', key: 'c5', label: '颜色', required: false, freeText: true, presets: [] },
  ],
  平板: [
    {
      slot: '配置1',
      key: 'c1',
      label: 'ROM+RAM',
      required: true,
      freeText: false,
      presets: ['4+64GB', '4+128GB', '6+128GB', '8+128GB', '8+256GB', '12+256GB', '12+512GB', '16+512GB', '16+1TB'],
    },
    { slot: '配置2', key: 'c2', label: '网络制式', required: false, freeText: false, presets: ['WiFi', '蜂窝'] },
    { slot: '配置3', key: 'c3', label: '屏幕工艺', required: false, freeText: false, presets: ['柔光屏', '纳米玻璃'] },
    { slot: '配置5', key: 'c5', label: '颜色', required: false, freeText: true, presets: [] },
  ],
  穿戴: [
    {
      slot: '配置1',
      key: 'c1',
      label: '表盘大小',
      required: false,
      freeText: false,
      presets: ['38mm', '40mm', '41mm', '42mm', '43mm', '44mm', '45mm', '46mm', '47mm', '48mm', '49mm'],
    },
    { slot: '配置2', key: 'c2', label: '网络制式', required: false, freeText: false, presets: ['蓝牙', 'LTE'] },
    {
      slot: '配置3',
      key: 'c3',
      label: '材质',
      required: false,
      freeText: false,
      presets: ['aluminium', 'titanium', 'stainless steel', 'ceramic', 'polymer', 'silicone', '氟橡胶'],
    },
    { slot: '配置5', key: 'c5', label: '颜色', required: false, freeText: true, presets: [] },
  ],
  音频: [{ slot: '配置5', key: 'c5', label: '颜色', required: false, freeText: true, presets: [] }],
  PC: [
    {
      slot: '配置1',
      key: 'c1',
      label: 'ROM+RAM',
      required: true,
      freeText: false,
      presets: ['8+256GB', '8+512GB', '16+256GB', '16+512GB', '16+1TB', '24+1TB', '32+1TB', '32+2TB'],
    },
    { slot: '配置2', key: 'c2', label: 'CPU/GPU', required: true, freeText: true, presets: [] },
    { slot: '配置5', key: 'c5', label: '颜色', required: false, freeText: true, presets: [] },
  ],
  IoT: [{ slot: '配置5', key: 'c5', label: '颜色', required: false, freeText: true, presets: [] }],
};

export const SHOP_TYPE_OPTIONS = [
  { value: '', label: '—' },
  { value: '1P', label: '1P' },
  { value: '3P', label: '3P' },
  { value: '独立站', label: '独立站' },
] as const;

export const OPS_BADGE_EVENT = 'lpl:ops-badge-changed';

export function emitOpsBadgeUpdate(count: number): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPS_BADGE_EVENT, { detail: { postOpenCount: count } }));
  }
}

export function normalizeOpsIndustry(raw: string | null | undefined): OpsIndustry {
  const s = (raw ?? '').trim();
  if ((OPS_INDUSTRIES as readonly string[]).includes(s)) return s as OpsIndustry;
  const codeMap: Record<string, OpsIndustry> = {
    phone: '手机',
    tablet: '平板',
    wearable: '穿戴',
    audio: '音频',
    pc: 'PC',
    iot: 'IoT',
  };
  return codeMap[s.toLowerCase()] ?? '手机';
}

export function shortUrl(url: string): string {
  const raw = (url ?? '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    const path = u.pathname.replace(/\/$/, '');
    const host = u.hostname.replace(/^www\./, '');
    // Show identifiers users can compare. The actual link and editor always keep the full URL.
    const item =
      (/(^|\.)liverpool\.com\.mx$/i.test(host) && u.searchParams.get('skuid')?.match(/^\d{6,}$/)?.[0]) ||
      (/(^|\.)dns-shop\.ru$/i.test(host) && path.match(/^\/product\/([a-f\d]{12,20})(?:\/|$)/i)?.[1]) ||
      (/(^|\.)(?:mvideo|ozon)\.ru$/i.test(host) && path.match(/(?:-|\/)(\d{6,})$/)?.[1]) ||
      (/(^|\.)mediamarkt\./i.test(host) && path.match(/-(\d{6,})\.html$/i)?.[1]) ||
      (/(^|\.)elcorteingles\.es$/i.test(host) && path.match(/\/(A\d{6,})(?:-|\/|$)/i)?.[1]) ||
      (/(^|\.)takealot\.com$/i.test(host) && path.match(/\/(PLID\d+)$/i)?.[1]) ||
      (/(^|\.)emag\.ro$/i.test(host) && path.match(/\/pd\/([A-Z0-9]+)$/i)?.[1]) ||
      (/(^|\.)(?:hepsiburada|trendyol|teknosa)\.com$/i.test(host) && path.match(/-p-([A-Z0-9]+)$/i)?.[1]) ||
      (/(^|\.)(?:yodobashi|liverpool|boulanger|carrefouruae|extra|falabella)\./i.test(host) && path.match(/\/(\d{6,})(?:\.html)?$/i)?.[1]) ||
      (/(^|\.)amazon\./i.test(host) && path.match(/\/(?:dp|gp\/product)\/([a-z0-9]{10})(?:\/|$)/i)?.[1]) ||
      (/(^|\.)shopee\./i.test(host) && path.match(/(?:-i\.\d+\.|\/product\/\d+\/)(\d+)$/i)?.[1]) ||
      (/(^|\.)mercadoli(?:br|vr)e\./i.test(host) && path.match(/(?:^|\/)(ML[A-Z]-?\d+)(?:[-/]|$)/i)?.[1]) ||
      (/(^|\.)noon\.com$/i.test(host) && path.match(/\/([A-Z0-9-]{6,})\/p$/i)?.[1]);
    if (item) return `${host} · ${item}`;
    const tail = path.length > 26 ? `…${path.slice(-19)}` : path;
    return host + tail;
  } catch {
    return raw.length > 34 ? `${raw.slice(0, 32)}…` : raw;
  }
}

/** 只有更改采前资料的操作要求唯一目标，确认采集结果和申请补采互不影响。 */
export function preLinkBlockReason(item: { preLinkId: string; matchStatus?: string; matchReason?: string }): string {
  if (item.preLinkId && (!item.matchStatus || item.matchStatus === 'matched')) return '';
  switch (item.matchReason) {
    case 'target_not_found':
    case 'target_deleted':
      return '采前清单中没有对应的商品和渠道';
    case 'source_url_other_target':
      return '采集网址当前对应其他商品、规格或渠道';
    case 'multiple_source_urls':
      return '多条采集网址都无法对应当前链接';
    case 'spec_conflict':
    case 'insufficient_spec_evidence':
      return '采集规格与清单无法一一对应';
    default:
      return item.matchStatus === 'ambiguous' ? '采前清单中有多个可能的目标' : '无法确定对应的采前链接';
  }
}

export function isValidHttpUrl(url: string): boolean {
  return Boolean(safeHttpUrl(url));
}

export function safeExternalUrl(url: string | null | undefined): string {
  return safeHttpUrl(url);
}

/** 阻止同源 URL 嵌入带 allow-same-origin 的 iframe，防范沙箱逃逸（P0-3） */
export function isSameOriginUrl(url: string): boolean {
  if (typeof window === 'undefined' || !url) return false;
  try {
    return new URL(url).origin === window.location.origin;
  } catch {
    return false;
  }
}

const KNOWN_FRAME_BLOCKED_PATTERNS = [
  /(^|\.)shopee\.[a-z.]+$/i,
  /(^|\.)lazada\.[a-z.]+$/i,
  /(^|\.)amazon\.[a-z.]+$/i,
  /(^|\.)noon\.com$/i,
  /(^|\.)mercadolibr[ea]\.[a-z.]+$/i,
  /(^|\.)ozon\.ru$/i,
  /(^|\.)wildberries\.ru$/i,
  /(^|\.)tiktok\.com$/i,
  /(^|\.)apple\.com$/i,
  /(^|\.)samsung\.com$/i,
];

/** 识别明确通过 X-Frame-Options / CSP frame-ancestors 拒绝内嵌的主流电商域名，避免内嵌产生黑框与控制台报错 */
export function isKnownFrameBlockedHost(url: string): boolean {
  const safe = safeExternalUrl(url);
  if (!safe) return false;
  try {
    const host = new URL(safe).hostname.toLowerCase();
    return KNOWN_FRAME_BLOCKED_PATTERNS.some((re) => re.test(host));
  } catch {
    return false;
  }
}

export function formatOpsSpec(
  industry: string,
  slots: Partial<Record<ConfigSlotKey, string>> & { option?: string },
): string {
  const cols = OPS_INDUSTRY_COLUMNS[normalizeOpsIndustry(industry)] ?? [];
  const parts: string[] = [];
  for (const col of cols) {
    const v = (slots[col.key] ?? '').trim();
    if (v) parts.push(v);
  }
  if (!parts.length) {
    for (const k of ['c1', 'c2', 'c3', 'c4', 'c5'] as const) {
      const v = (slots[k] ?? '').trim();
      if (v) parts.push(v);
    }
  }
  if (slots.option?.trim()) parts.push(slots.option.trim());
  return parts.length ? parts.join(' / ') : '默认规格';
}

const COUNTRY_TLD: Record<string, { shopee?: string; lazada?: string; amazon?: string; ml?: string }> = {
  MY: { shopee: 'shopee.com.my', lazada: 'www.lazada.com.my' },
  ID: { shopee: 'shopee.co.id', lazada: 'www.lazada.co.id' },
  TH: { shopee: 'shopee.co.th', lazada: 'www.lazada.co.th' },
  PH: { shopee: 'shopee.ph', lazada: 'www.lazada.com.ph' },
  VN: { shopee: 'shopee.vn', lazada: 'www.lazada.vn' },
  SG: { shopee: 'shopee.sg', lazada: 'www.lazada.sg' },
  SA: { amazon: 'www.amazon.sa' },
  AE: { amazon: 'www.amazon.ae' },
  DE: { amazon: 'www.amazon.de' },
  FR: { amazon: 'www.amazon.fr' },
  ES: { amazon: 'www.amazon.es' },
  IT: { amazon: 'www.amazon.it' },
  GB: { amazon: 'www.amazon.co.uk' },
  JP: { amazon: 'www.amazon.co.jp' },
  TR: { amazon: 'www.amazon.com.tr' },
  EG: { amazon: 'www.amazon.eg' },
  BR: { ml: 'lista.mercadolivre.com.br', amazon: 'www.amazon.com.br' },
  MX: { ml: 'listado.mercadolibre.com.mx', amazon: 'www.amazon.com.mx' },
  AR: { ml: 'listado.mercadolibre.com.ar' },
  CL: { ml: 'listado.mercadolibre.cl' },
  CO: { ml: 'listado.mercadolibre.com.co' },
  PE: { ml: 'listado.mercadolibre.com.pe' },
};

/** 构造各国家电商平台的站内搜索链接（供右侧栏「站内搜同款」一键直达） */
export function buildPlatformSearchUrl(platform: string, cc: string, query: string): string {
  const p = (platform ?? '').trim().toLowerCase();
  const c = (cc ?? '').trim().toUpperCase();
  const q = encodeURIComponent(query.trim());
  const tld = COUNTRY_TLD[c] ?? {};
  if (p.includes('shopee')) return `https://${tld.shopee ?? 'shopee.com.my'}/search?keyword=${q}`;
  if (p.includes('lazada')) return `https://${tld.lazada ?? 'www.lazada.com.my'}/catalog/?q=${q}`;
  if (p.includes('amazon')) return `https://${tld.amazon ?? 'www.amazon.com'}/s?k=${q}`;
  if (p.includes('mercado')) return `https://${tld.ml ?? 'listado.mercadolibre.com'}/${q}`;
  if (p.includes('m.video') || p.includes('mvideo')) return `https://www.mvideo.ru/product-list-page?q=${q}`;
  if (p.includes('dns')) return `https://www.dns-shop.ru/search/?q=${q}`;
  if (p.includes('ozon')) return `https://www.ozon.ru/search/?text=${q}`;
  if (p.includes('jarir')) return `https://www.jarir.com/sa-en/catalogsearch/result/?q=${q}`;
  if (p.includes('extra')) return `https://www.extra.com/en-sa/search/?text=${q}`;
  if (p.includes('noon')) return `https://www.noon.com/uae-en/search/?q=${q}`;
  if (p.includes('sharaf')) return `https://uae.sharafdg.com/?q=${q}`;
  if (p.includes('carrefour')) return `https://www.carrefouruae.com/mafuae/en/v4/search?keyword=${q}`;
  if (p.includes('takealot')) return `https://www.takealot.com/all?qsearch=${q}`;
  if (p.includes('mediaexpert')) return `https://www.mediaexpert.pl/search?query[querystring]=${q}`;
  if (p.includes('mediamarkt')) return `https://www.mediamarkt.de/de/search.html?query=${q}`;
  if (p.includes('jd') || p.includes('京东')) return `https://search.jd.com/Search?keyword=${q}`;
  if (p.includes('tmall') || p.includes('天猫')) return `https://list.tmall.com/search_product.htm?q=${q}`;
  return `https://www.google.com/search?q=${encodeURIComponent(`${platform} ${query.trim()}`)}`;
}

// ==================== 通用 品牌 → 系列 → 型号 树分组器 ====================

const BRAND_PRIORITY: Record<string, number> = {
  HUAWEI: 0,
  APPLE: 1,
  SAMSUNG: 2,
  HONOR: 3,
  XIAOMI: 4,
  OPPO: 5,
  VIVO: 6,
};

export interface TreeModelNode<T> {
  model: string;
  displayName: string;
  items: T[];
}

export interface TreeSeriesNode<T> {
  series: string;
  models: TreeModelNode<T>[];
  count: number;
}

export interface TreeBrandNode<T> {
  brand: string;
  seriesList: TreeSeriesNode<T>[];
  count: number;
}

export interface TreeBrandModelNode<T> {
  brand: string;
  models: TreeModelNode<T>[];
  count: number;
}

/** 面向国家运营的精简两级树分组器：品牌 → 型号（不展示系列层级，降低运营认知负担） */
export function groupRowsByBrandModel<T extends { brand: string; model: string; displayName?: string }>(
  items: readonly T[],
): TreeBrandModelNode<T>[] {
  const brandMap = new Map<
    string,
    { label: string; models: Map<string, { label: string; displayName: string; items: T[] }> }
  >();
  for (const it of items) {
    const brand = (it.brand ?? '').trim() || '未知品牌';
    const model = (it.model ?? '').trim() || '未知型号';
    const bk = brand.toLowerCase();
    const mk = model.toLowerCase();
    let bNode = brandMap.get(bk);
    if (!bNode) {
      bNode = { label: brand, models: new Map() };
      brandMap.set(bk, bNode);
    }
    let mNode = bNode.models.get(mk);
    if (!mNode) {
      mNode = { label: model, displayName: (it.displayName ?? '').trim(), items: [] };
      bNode.models.set(mk, mNode);
    } else if (!mNode.displayName && it.displayName) {
      mNode.displayName = it.displayName.trim();
    }
    mNode.items.push(it);
  }

  const brands = Array.from(brandMap.values()).sort((a, b) => {
    const pa = BRAND_PRIORITY[a.label.toUpperCase()] ?? 99;
    const pb = BRAND_PRIORITY[b.label.toUpperCase()] ?? 99;
    return pa !== pb ? pa - pb : a.label.localeCompare(b.label);
  });

  return brands.map((bNode) => {
    const models: TreeModelNode<T>[] = Array.from(bNode.models.values())
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((m) => ({
        model: m.label,
        displayName: m.displayName || m.label,
        items: m.items,
      }));
    const count = models.reduce((acc, m) => acc + m.items.length, 0);
    return { brand: bNode.label, models, count };
  });
}

export function groupRowsToTree<T extends { brand: string; series?: string; model: string; displayName?: string }>(
  items: readonly T[],
): TreeBrandNode<T>[] {
  // P2-3：大小写不敏感分组（保留首次出现的大小写展示名），防止如 OPPO A6T / A6t 分裂成重复节点
  const brandMap = new Map<
    string,
    {
      label: string;
      series: Map<string, { label: string; models: Map<string, { label: string; displayName: string; items: T[] }> }>;
    }
  >();
  for (const it of items) {
    const brand = (it.brand ?? '').trim() || '未知品牌';
    const series = (it.series ?? '').trim() || '未归属系列';
    const model = (it.model ?? '').trim() || '未知型号';
    const bk = brand.toLowerCase();
    const sk = series.toLowerCase();
    const mk = model.toLowerCase();

    let bNode = brandMap.get(bk);
    if (!bNode) {
      bNode = { label: brand, series: new Map() };
      brandMap.set(bk, bNode);
    }
    let sNode = bNode.series.get(sk);
    if (!sNode) {
      sNode = { label: series, models: new Map() };
      bNode.series.set(sk, sNode);
    }
    let mNode = sNode.models.get(mk);
    if (!mNode) {
      mNode = { label: model, displayName: (it.displayName ?? '').trim(), items: [] };
      sNode.models.set(mk, mNode);
    } else if (!mNode.displayName && it.displayName) {
      mNode.displayName = it.displayName.trim();
    }
    mNode.items.push(it);
  }

  const brands = Array.from(brandMap.values()).sort((a, b) => {
    const pa = BRAND_PRIORITY[a.label.toUpperCase()] ?? 99;
    const pb = BRAND_PRIORITY[b.label.toUpperCase()] ?? 99;
    return pa !== pb ? pa - pb : a.label.localeCompare(b.label);
  });

  return brands.map((bNode) => {
    const seriesNodes = Array.from(bNode.series.values()).sort((a, b) => {
      if (a.label === '未归属系列') return 1;
      if (b.label === '未归属系列') return -1;
      return a.label.localeCompare(b.label);
    });
    const seriesList: TreeSeriesNode<T>[] = seriesNodes.map((sNode) => {
      const models: TreeModelNode<T>[] = Array.from(sNode.models.values())
        .sort((a, b) => a.label.localeCompare(b.label))
        .map((m) => ({
          model: m.label,
          displayName: m.displayName,
          items: m.items,
        }));
      return {
        series: sNode.label,
        models,
        count: models.reduce((sum, m) => sum + m.items.length, 0),
      };
    });
    return {
      brand: bNode.label,
      seriesList,
      count: seriesList.reduce((sum, s) => sum + s.count, 0),
    };
  });
}

/** 新增与表内编辑共用同一格式，保留容量对的两部分。 */
export function readOpsSpecInput(col: OpsIndustryColumn, raw: string) {
  const text = raw.trim();
  const field = (value: string, hint: string, valid = true) => ({
    value,
    hint,
    error: !text ? (col.required ? `请填写${col.label}` : '') : valid ? '' : `请按此格式填写${col.label}（${hint}）`,
  });
  if (col.label === 'ROM+RAM') {
    const token = text.normalize('NFKC').toUpperCase();
    const pair = /^(\d+)\s*(?:GB?)?\s*\+\s*(\d+)\s*([GT]B?)?$/.exec(token);
    const single = /^(\d+)\s*([GT]B?)$/.exec(token);
    const hint = '如 8+256GB 或 256GB';
    if (/^[45]\s*G\s*\+/.test(token)) return field(text, '内存请写 GB，网络制式请单独填写', false);
    if (pair) {
      const [, ram, storage, unit] = pair;
      if (unit || Number(storage) >= 32) return field(`${ram}+${storage}${unit?.[0] ?? 'G'}B`, hint);
    }
    if (single && (single[2][0] === 'T' || Number(single[1]) >= 32)) return field(`${single[1]}${single[2][0]}B`, hint);
    return field(text, hint, false);
  }
  if (col.label === '表盘大小') {
    const size = /^(\d+(?:\.\d+)?)\s*(?:mm)?$/i.exec(text);
    return field(size ? `${size[1]}mm` : text, '如 46mm', !!size);
  }
  if (col.label === '网络制式' || col.label === '屏幕工艺') {
    const token = text.replace(/[\s-]/g, '').toLowerCase();
    const match = col.presets.find((v) => v.toLowerCase() === token);
    return field(match ?? text, col.presets.join(' 或 '), !!match);
  }
  return field(text, col.label === '颜色' ? '如 黑色' : col.label === '材质' ? '如 钛金属' : '如 Core Ultra 7');
}
