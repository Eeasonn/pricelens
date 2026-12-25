import { LPL } from '../state/lplKeys';

const MAX_SIZE = 48 * 1024 * 1024;
const DIRECTORY_SIZE = 64 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const CC = /^[A-Z]{2}$/;
const CACHE = 'priceagent-public-markets-v1';
const MAX_CACHED_FILES = 21; // A shared catalog and ten pairs of market files.
const VERSION_SIZE = 32768;

declare global {
  interface Window {
    __priceAgentFirstVersion?: Promise<ArrayBuffer | null>;
  }
}

interface AssetRef {
  sha256: string;
  size: number;
}

interface FileRef extends AssetRef {
  rows: number;
}

export interface PublishedVersion extends FileRef {
  v: number;
  publishedAt: string;
  marketIndex?: string;
}

type MarketRef = FileRef & { start?: string; recent?: FileRef & { compact?: AssetRef }; history?: FileRef };
type MarketDirectory = { snapshot: string; catalog?: AssetRef; columnCatalog?: AssetRef; markets: Record<string, MarketRef> };
let directory: { hash: string; rows: number; value: MarketDirectory } | undefined;

export function initialCountry(): string {
  const explicit = new URLSearchParams(window.location.search).get('c');
  if (explicit) return explicit;
  try {
    const saved = JSON.parse(localStorage.getItem(LPL.filters) || 'null');
    if ([10, 11, 12].includes(saved?.v) && typeof saved.countryCode === 'string') return saved.countryCode;
  } catch { /* Private windows may disable storage. */ }
  return 'RU';
}

async function readFile(name: string, bytesLimit: number, fresh: boolean, signal?: AbortSignal, background = false): Promise<ArrayBuffer> {
  const address = new URL('published/' + name, document.baseURI);
  if (fresh) address.searchParams.set('v', String(Date.now()));
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = window.setTimeout(abort, bytesLimit <= DIRECTORY_SIZE ? 10_000 : bytesLimit < 2_000_000 ? 25_000 : 60_000);
  try {
    const response = await fetch(address, {
      cache: fresh ? 'no-store' : 'default',
      credentials: 'omit',
      mode: 'same-origin',
      redirect: 'error',
      ...(background ? { priority: 'low' as const } : {}),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('看板文件还未同步');
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > bytesLimit) throw new Error('看板文件大小异常');
    return bytes;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function validAsset(ref: AssetRef | undefined): boolean {
  return !!ref && typeof ref.sha256 === 'string' && HASH.test(ref.sha256)
    && Number.isSafeInteger(ref.size) && ref.size > 0 && ref.size <= MAX_SIZE;
}

function validFile(ref: FileRef | undefined, allowEmpty = false): ref is FileRef {
  return !!ref && validAsset(ref) && Number.isSafeInteger(ref.rows) && ref.rows >= (allowEmpty ? 0 : 1);
}

export async function readVersion(early?: Promise<ArrayBuffer | null>): Promise<PublishedVersion> {
  const bytes = (early && await early) ?? await readFile('current.json', VERSION_SIZE, true);
  if (bytes.byteLength > VERSION_SIZE) throw new Error('看板版本大小异常');
  const version = JSON.parse(new TextDecoder().decode(bytes)) as PublishedVersion;
  if (version?.v !== 1 || !validFile(version)
    || (version.marketIndex !== undefined && (typeof version.marketIndex !== 'string' || !HASH.test(version.marketIndex)))
    || typeof version.publishedAt !== 'string' || !Number.isFinite(Date.parse(version.publishedAt))) {
    throw new Error('看板版本无效');
  }
  return version;
}

async function digest(bytes: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyPagesSnapshot(bytes: ArrayBuffer, version: AssetRef): Promise<void> {
  if (bytes.byteLength !== version.size) throw new Error('数据未下载完整');
  if (await digest(bytes) !== version.sha256) throw new Error('线上看板数据校验失败');
}

export async function readMarkets(version: PublishedVersion, hash: string, fresh: boolean, signal?: AbortSignal) {
  if (directory?.hash === hash && directory.value.snapshot === version.sha256) {
    if (directory.rows !== version.rows) throw new Error('价格目录条数不符');
    return directory.value;
  }
  // The document can be one deployment behind current.json. Trust only the exact directory it pins.
  const inline = document.getElementById('priceagent-markets')?.textContent;
  let raw = inline && inline.length <= DIRECTORY_SIZE ? new TextEncoder().encode(inline).buffer : null;
  if (!raw || await digest(raw) !== hash) {
    raw = await readFile('markets/' + hash + '.json', DIRECTORY_SIZE, fresh, signal);
    if (await digest(raw) !== hash) throw new Error('价格目录校验失败');
  }
  const index = JSON.parse(new TextDecoder().decode(raw)) as MarketDirectory;
  if (index?.snapshot !== version.sha256 || !index.markets || typeof index.markets !== 'object'
      || Array.isArray(index.markets)) throw new Error('价格目录版本不符');
  if (index.columnCatalog !== undefined && !validAsset(index.columnCatalog)) throw new Error('商品目录无效');
  let total = 0;
  for (const [country, ref] of Object.entries(index.markets)) {
    if (!CC.test(country) || !validFile(ref)) throw new Error('价格目录无效');
    if (ref.recent?.compact !== undefined && !validAsset(ref.recent.compact)) throw new Error('紧凑价格目录无效');
    if (ref.start !== undefined || ref.recent !== undefined || ref.history !== undefined) {
      if (!validAsset(index.catalog) || typeof ref.start !== 'string' || !/^\d{6}$/.test(ref.start)
        || !validFile(ref.recent, true) || !validFile(ref.history, true) || ref.recent.rows + ref.history.rows !== ref.rows) {
        throw new Error('分段目录无效');
      }
    }
    total += ref.rows;
  }
  if (total !== version.rows) throw new Error('价格目录条数不符');
  directory = { hash, rows: total, value: index };
  return index;
}

// Cache only immutable, already public files. current.json is always read online.
// Recheck the length and digest on every hit. No service worker or offline week.
async function readCached(key: string, ref: AssetRef): Promise<ArrayBuffer | undefined> {
  try {
    const cache = await globalThis.caches.open(CACHE);
    const hit = await cache.match(key);
    if (!hit) return;
    const bytes = await hit.arrayBuffer();
    try {
      await verifyPagesSnapshot(bytes, ref);
      return bytes;
    } catch { await cache.delete(key); }
  } catch { /* Optional storage may be blocked, slow or full. */ }
}

async function remember(key: string, bytes: ArrayBuffer): Promise<void> {
  try {
    const cache = await globalThis.caches.open(CACHE);
    await cache.put(key, new Response(bytes, { headers: { 'Content-Type': 'application/json' } }));
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, -MAX_CACHED_FILES).map((old) => cache.delete(old)));
  } catch { /* The verified network response is sufficient. */ }
}

export async function marketFile(ref: AssetRef, fresh: boolean, signal?: AbortSignal, background = false): Promise<ArrayBuffer> {
  const name = 'markets/' + ref.sha256 + '.json';
  const key = new URL('published/' + name, document.baseURI).href;
  if (!fresh && 'caches' in globalThis) {
    let timer: number | undefined;
    const timeout = new Promise<undefined>((resolve) => { timer = window.setTimeout(resolve, 120); });
    const cached = await Promise.race([readCached(key, ref), timeout]);
    window.clearTimeout(timer);
    if (cached) return cached;
  }
  const bytes = await readFile(name, ref.size, fresh, signal, background);
  await verifyPagesSnapshot(bytes, ref);
  if ('caches' in globalThis) void remember(key, bytes);
  return bytes;
}

/** Transpose only uniform tables. Keep absent optional fields, empty tables and their original order. */
function readCatalog(bytes: ArrayBuffer, byColumn: boolean) {
  const catalog = JSON.parse(new TextDecoder().decode(bytes));
  if (!byColumn) return catalog;
  const { columns, ...rest } = catalog;
  if (!columns || !rest.dims || typeof columns !== 'object' || Array.isArray(columns)) throw new Error('商品目录格式无效');
  const entries = Object.entries(columns as Record<string, Record<string, unknown[]>>).map(([name, table]) => {
    const fields = Object.entries(table);
    const count = fields[0]?.[1]?.length;
    if (!count || name in rest.dims || fields.some(([, values]) => !Array.isArray(values) || values.length !== count)) {
      throw new Error('商品目录列长不一致');
    }
    return [name, Array.from({ length: count }, (_, i) => Object.fromEntries(fields.map(([key, values]) => [key, values[i]])))];
  });
  return { ...rest, dims: { ...rest.dims, ...Object.fromEntries(entries) } };
}

// A cached HTML page may point at an older publication. Start only the two
// content-addressed reads and never use its row counts, dates or data directly.
function prefetchFirstFiles(country: string) {
  const inline = document.getElementById('priceagent-markets')?.textContent;
  if (!inline || inline.length > DIRECTORY_SIZE || !CC.test(country)) return;
  try {
    const index = JSON.parse(inline) as MarketDirectory;
    const recent = index?.markets?.[country]?.recent;
    const catalog = index?.columnCatalog ?? index?.catalog;
    if (!recent || !catalog) return;
    const prices = recent.compact ?? recent;
    if (!validAsset(catalog) || !validAsset(prices)) return;
    const shared = marketFile(catalog, false).then(bytes => readCatalog(bytes, !!index.columnCatalog));
    const first = marketFile(prices, false).then(bytes => JSON.parse(new TextDecoder().decode(bytes)));
    // A stale hint may never be consumed. Parsing a verified cache hit can
    // overlap the version request, but must not mutate any application state.
    void shared.catch(() => undefined);
    void first.catch(() => undefined);
    return { catalog, prices, columns: !!index.columnCatalog, shared, first };
  } catch { /* Missing or malformed hints are optional. */ }
}

function sameFile(a: AssetRef, b: AssetRef) {
  return a.sha256 === b.sha256 && a.size === b.size;
}

export async function readMarket(
  version: PublishedVersion, country: string, fresh: boolean,
  { signal, progressive = true, hints }: {
    signal?: AbortSignal; progressive?: boolean; hints?: ReturnType<typeof prefetchFirstFiles>;
  } = {},
) {
  const index = version.marketIndex ? await readMarkets(version, version.marketIndex, fresh, signal) : undefined;
  const ref = CC.test(country) ? index?.markets[country] : undefined;
  if (progressive && index?.catalog && ref?.start && ref.recent && ref.history) {
    const { start, recent, history } = ref;
    // Both encodings are pinned by the same verified directory. On a retry use the
    // compatible files for this exact market and week range, never a stale dataset.
    const columns = fresh ? undefined : index.columnCatalog;
    const compact = fresh ? undefined : recent.compact;
    // Only the verified directory chooses the files. Reuse a verified hint
    // independently for each match (e.g. unchanged catalog, corrected prices).
    const shared = columns ?? index.catalog;
    const first = compact ?? recent;
    const [catalog, rows] = await Promise.all([
      hints && hints.columns === !!columns && sameFile(hints.catalog, shared) ? hints.shared
        : marketFile(shared, fresh, signal).then(bytes => readCatalog(bytes, !!columns)),
      hints && sameFile(hints.prices, first) ? hints.first
        : marketFile(first, fresh, signal).then(bytes => JSON.parse(new TextDecoder().decode(bytes))),
    ]);
    if (rows?.country !== country || rows.start !== start || !rows.basis) throw new Error('近期价格范围不符');
    const payload = { ...catalog, factPackB64: rows.factPackB64, salesPackB64: rows.salesPackB64,
      generatedAt: version.publishedAt, tablesVersion: version.sha256 };
    return { country, marketHash: ref.sha256, payload, rows: ref.rows, window: { start, recent, history, basis: rows.basis, compact: !!compact } };
  }
  let bytes: ArrayBuffer;
  if (ref) {
    bytes = await marketFile(ref, fresh, signal);
  } else {
    // Legacy v1 deployment or unknown / retired country. Let normal app rules
    // resolve its fallback against the complete verified dataset.
    bytes = await readFile(version.sha256 + '.json', version.size, fresh, signal);
    await verifyPagesSnapshot(bytes, version);
  }
  const pack = JSON.parse(new TextDecoder().decode(bytes));
  if (!pack || typeof pack !== 'object') throw new Error('看板数据格式异常');
  const payload = { ...pack, generatedAt: version.publishedAt, tablesVersion: version.sha256 };
  return { country: ref ? country : null, marketHash: ref?.sha256, payload, rows: ref?.rows ?? version.rows };
}

// Pages 的异步模块入口。和大图表包并行，仅取经 current.json 核验的目录与本国首屏。
// 不依赖 React、数据层或图表，绝不提前安装数据。静态文件以外的构建没有此副作用。
async function prepareFirstMarket(country: string) {
  const early = window.__priceAgentFirstVersion;
  delete window.__priceAgentFirstVersion;
  const latest = readVersion(early);
  const hints = prefetchFirstFiles(country);
  const version = await latest;
  const market = await readMarket(version, country, false, { hints });
  return { version, market };
}

const requested = import.meta.env.VITE_PAGES_RUNTIME === '1' ? initialCountry() : null;
let pending = requested === null ? undefined : prepareFirstMarket(requested);
// 主入口尚未加载时网络就可能失败。交接时仍会抛出原始错误，沿用原来的重试逻辑。
void pending?.catch(() => undefined);

export function takeFirstMarket(country: string) {
  const first = pending;
  pending = undefined;
  return first && requested === country ? first : prepareFirstMarket(country);
}
