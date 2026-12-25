// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchPagesSnapshot } from '../pagesSnapshot';
import { initialCountry, readVersion, takeFirstMarket } from '../pagesAssets';
import { fetchChecked } from '../pagesMarket';
import { installingMarket, withPagesMarket } from '../pagesNavigation';
import { getHistory, requestHistory, scheduleHistory, setPagesHistory } from '../pagesHistory';
import { restoreOffsets } from '../priceWindows';

const mocks = vi.hoisted(() => ({ install: vi.fn(() => ({ ok: true })), blocked: vi.fn(() => false) }));
vi.mock('../index', () => ({ applyDataPack: mocks.install }));
vi.mock('../serviceMode', () => ({ hasBlockingOverlay: mocks.blocked }));

const contents = '{"kind":"pricelens-data-pack","v":2}';
const current = {
  sha256: 'ee8ff0937700dcfb799a8cd849b313dda9fee2d87f6bb282dc10d72f8578d18c', size: contents.length, rows: 17,
  publishedAt: '2026-12-21T14:00:00Z', v: 1,
};
const older = { ...current, publishedAt: '2026-12-10T14:00:00Z', sha256: '1'.repeat(64) };
const manifest = (value = current) => new Response(JSON.stringify(value));
let stop = () => {};
const read = vi.fn<typeof fetch>();
const wake = () => window.dispatchEvent(new Event('online'));

beforeEach(() => {
  vi.stubGlobal('window', Object.defineProperties(new EventTarget(), {
    setInterval: { get: () => globalThis.setInterval }, clearInterval: { get: () => globalThis.clearInterval },
    setTimeout: { get: () => globalThis.setTimeout }, clearTimeout: { get: () => globalThis.clearTimeout },
  }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    visibilityState: 'visible', activeElement: null, querySelector: () => null, getElementById: () => null,
    baseURI: 'https://example.org/pricelens/',
  }));
  vi.stubGlobal('fetch', read);
  read.mockReset();
  mocks.install.mockClear();
  mocks.blocked.mockReturnValue(false);
});

async function hash(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, '0')).join('');
}
async function fixture(label: string) {
  const files = new Map<string, string>();
  const markets: Record<string, { sha256: string; size: number; rows: number }> = {};
  for (const cc of ['RU', 'MY', 'DE']) {
    const body = JSON.stringify({ ...JSON.parse(contents), cc, label });
    markets[cc] = { sha256: await hash(body), size: body.length, rows: 3 };
    files.set(markets[cc].sha256, body);
  }
  const snapshot = await hash(label);
  const index = JSON.stringify({ snapshot, markets });
  const marketIndex = await hash(index);
  files.set(marketIndex, index);
  const version = { ...current, sha256: snapshot, rows: 9, marketIndex };
  const inline = () => Object.assign(document, { getElementById: () => ({ textContent: index }) });
  const serve = (url: unknown) => {
    const name = new URL(String(url)).pathname.split('/').pop()!;
    if (name === 'current.json') return manifest(version);
    const data = files.get(name.split('.')[0]);
    if (!data) throw new Error('非预期文件 ' + name);
    return new Response(data);
  };
  return { version, markets, inline, serve };
}

afterEach(() => {
  stop();
  setPagesHistory();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Pages 历史价格分段', () => {
  const start = '202644';
  async function splitFixture(oldCount = 9, compact = false) {
    const files = new Map<string, string>();
    async function store(value: object) {
      const text = JSON.stringify(value);
      const sha256 = await hash(text);
      files.set(sha256, text);
      return { sha256, size: text.length };
    }
    const catalog = await store({ kind: 'pricelens-data-pack', v: 2, dims: { time: [] } });
    const country = 'RU';
    const recent = { ...await store({ country, start, basis: {}, factPackB64: 'recent' }), rows: 8 };
    const history = { ...await store({ country, start, factPackB64: 'past' }), rows: oldCount };
    const full = { ...await store({ factPackB64: 'full' }), rows: 17 };
    const fast = compact ? await store({ country, start, basis: {}, factPackB64: 'compact' }) : undefined;
    const columnCatalog = compact ? await store({
      kind: 'pricelens-data-pack', v: 2, dims: { time: [] }, columns: { product: { sku: ['A', 'B'], value: [null, 0] } },
    }) : undefined;
    const markets = { RU: { ...full, recent: { ...recent, compact: fast }, history, start } };
    const index = await store({ catalog, columnCatalog, markets, snapshot: current.sha256 });
    const version = { ...current, marketIndex: index.sha256 };
    Object.assign(document, { getElementById: () => ({ textContent: files.get(index.sha256) }) });
    read.mockImplementation(async url => {
      const name = new URL(String(url)).pathname.split('/').pop()!.split('.')[0];
      if (name === 'current') return manifest(version);
      if (!files.has(name)) throw new Error('意外请求 ' + name);
      return new Response(files.get(name)!);
    });
    return { version, catalog, columnCatalog, recent, fast, history, full, files };
  }

  it('首屏不等待在线版本就开始读取本国文件，版本只交接一次，校验前绝不安装', async () => {
    const f = await splitFixture(9, true);
    let release!: (bytes: ArrayBuffer) => void;
    window.__priceAgentFirstVersion = new Promise(resolve => { release = resolve; });
    const first = takeFirstMarket('RU');
    expect(read.mock.calls.map(([url]) => String(url))).toEqual([f.columnCatalog!, f.fast!].map(
      ref => expect.stringContaining(ref.sha256)));
    expect(mocks.install).not.toHaveBeenCalled();
    release(await manifest(f.version).arrayBuffer());
    expect((await first).market.marketHash).toBe(f.full.sha256);
    expect(window.__priceAgentFirstVersion).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(2);
    await readVersion();
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[2][1]).toMatchObject({ cache: 'no-store' });
  });

  it('旧 HTML 预读与新清单不一致时只取替换的近期文件，损坏的预读不影响新版本', async () => {
    const f = await splitFixture(9, true);
    const stale = JSON.parse(f.files.get(f.version.marketIndex)!);
    stale.markets.RU.recent.compact.sha256 = '0'.repeat(64);
    Object.assign(document, { getElementById: () => ({ textContent: JSON.stringify(stale) }) });
    window.__priceAgentFirstVersion = Promise.resolve(null);
    const { market } = await takeFirstMarket('RU');
    expect(market.payload.factPackB64).toBe('compact');
    expect(read.mock.calls.filter(([url]) => String(url).includes(f.columnCatalog!.sha256))).toHaveLength(1);
    expect(read.mock.calls.filter(([url]) => String(url).includes(f.fast!.sha256))).toHaveLength(1);
    expect(read.mock.calls.filter(([url]) => String(url).includes('current.json'))).toHaveLength(1);
    expect(mocks.install).not.toHaveBeenCalled();
  });

  it('提前发出的版本请求与常规请求遵循同一大小和格式校验', async () => {
    await expect(readVersion(Promise.resolve(new ArrayBuffer(32769)))).rejects.toThrow('大小异常');
    await expect(readVersion(manifest({ ...current, rows: 0 }).arrayBuffer())).rejects.toThrow('版本无效');
    expect(read).not.toHaveBeenCalled();
  });

  it('新发布只影响其他国家时保留本国画面与历史加载任务', async () => {
    const f = await splitFixture(9, true);
    const load = vi.fn(async () => vi.fn());
    stop = watchPagesSnapshot(older, 'RU', { start, load }, f.full.sha256);
    wake();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(read.mock.calls.every(([url]) => String(url).includes('current.json'))).toBe(true);
    expect(mocks.install).not.toHaveBeenCalled();
    expect(getHistory()).toEqual({ start, failed: false });
    await requestHistory();
    expect(load).toHaveBeenCalledOnce();
  });

  it('补数更新复用目录与历史缓存，只下载变化的近期文件，一次提交全部周', async () => {
    const f = await splitFixture(9, true);
    const cache = {
      match: async (key: string) => {
        const hit = [f.columnCatalog!, f.history].find(ref => key.includes(ref.sha256));
        return hit && new Response(f.files.get(hit.sha256)!);
      },
      put: vi.fn(), keys: async () => [],
    };
    vi.stubGlobal('caches', { open: async () => cache });
    stop = watchPagesSnapshot(older, 'RU', undefined, '2'.repeat(64));
    wake();
    await vi.waitFor(() => expect(mocks.install).toHaveBeenCalledOnce());
    expect(read.mock.calls.map(([url]) => String(url))).toEqual(['current.json', f.fast!.sha256, 'current.json'].map(
      name => expect.stringContaining(name)));
    expect(mocks.install).toHaveBeenCalledWith(expect.objectContaining({ factPackB64: 'compact' }), 17, 'RU',
      expect.objectContaining({ compact: true, history: expect.objectContaining({ factPackB64: 'past' }) }));
    expect(getHistory()).toBeNull();
  });

  it('并行入口只读一次在线版本和两份紧凑文件，安装前不触碰业务数据，重试走同版本原文件', async () => {
    const f = await splitFixture(9, true);
    vi.stubEnv('VITE_PAGES_RUNTIME', '1');
    Object.assign(window, { location: { search: '?c=RU' } });
    vi.resetModules();
    try {
      const { takeFirstMarket } = await import('../pagesAssets');
      expect(read.mock.calls[0][0].toString()).toContain('/published/current.json?v=');
      const { market, version } = await takeFirstMarket('RU');
      expect(read.mock.calls.slice(1).map(([url]) => String(url))).toEqual([f.columnCatalog!, f.fast!].map(
        ref => expect.stringContaining(ref.sha256)));
      expect(mocks.install).not.toHaveBeenCalled();
      const { bindMarket } = await import('../pagesMarket');
      const result = bindMarket(market);
      result.install();
      expect(mocks.install).toHaveBeenLastCalledWith(expect.objectContaining({
        factPackB64: 'compact', dims: { time: [], product: [{ sku: 'A', value: null }, { sku: 'B', value: 0 }] },
      }), 8, 'RU', { start, basis: {}, compact: true });
      (await result.history!.load(new AbortController().signal, false, false))();
      expect(mocks.install).toHaveBeenLastCalledWith(expect.objectContaining({ factPackB64: 'compact' }),
        17, 'RU', expect.objectContaining({ start, compact: true, history: expect.objectContaining({ factPackB64: 'past' }) }));
      (await fetchChecked(version, 'RU', true)).install();
      expect(mocks.install).toHaveBeenLastCalledWith(expect.objectContaining({ factPackB64: 'recent' }),
        8, 'RU', { start, basis: {} });
      expect(read.mock.calls.filter(([url]) => String(url).includes('current.json'))).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('索引允许倒序、重复和空行，拒绝错位、越界、冲突或非整数', () => {
    const pack = { cols: { w: [0, 1, 2] }, offsets: { url: [3, -1, 2], shot: [1, 0, -1], rid: [5, -4, 1] } };
    const valid = structuredClone(pack);
    restoreOffsets(valid);
    expect(valid.cols).toEqual({ w: [0, 1, 2], url: [3, 2, 4], shot: [1, 1, 0], rid: [5, 1, 2] });
    expect(() => restoreOffsets(valid)).toThrow('索引');
    expect(() => restoreOffsets({ cols: { w: [] }, offsets: { url: [], shot: [] } })).not.toThrow();
    for (const url of [[1, 0], [1, 2, -4], [1, 0, 0.2], [Number.MAX_SAFE_INTEGER, 1, 0]]) {
      expect(() => restoreOffsets({ cols: { w: [0, 1, 2] }, offsets: { ...pack.offsets, url } })).toThrow('索引');
    }
  });

  it('首屏只取目录和近段，主动回看抢先触发且连续拖动合并为一次请求', async () => {
    const f = await splitFixture();
    const pack = await fetchChecked(f.version, 'RU', false);
    pack.install();
    stop = watchPagesSnapshot(f.version, pack.country, pack.history);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls.map(([url]) => String(url))).toEqual([f.catalog, f.recent].map(
      ref => expect.stringContaining(ref.sha256)));
    expect(mocks.install).toHaveBeenLastCalledWith(expect.objectContaining({ factPackB64: 'recent' }), 8, 'RU',
      { start, basis: {} });
    scheduleHistory();
    await Promise.all([requestHistory(), requestHistory(), requestHistory()]);
    expect(getHistory()).toBeNull();
    expect(read).toHaveBeenCalledTimes(3);
    expect(String(read.mock.calls[2][0])).toContain(f.history.sha256);
    expect(mocks.install).toHaveBeenLastCalledWith(expect.objectContaining({ factPackB64: 'recent' }), 17, 'RU',
      { start, history: { country: 'RU', start, factPackB64: 'past' } });
    await requestHistory();
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('空闲预读低优先级，文件损坏保留首屏，手动重试绕过缓存', async () => {
    const f = await splitFixture();
    const pack = await fetchChecked(f.version, 'RU', false);
    pack.install();
    stop = watchPagesSnapshot(f.version, pack.country, pack.history);
    const original = f.files.get(f.history.sha256)!;
    f.files.set(f.history.sha256, original.replace('past', 'oops'));
    scheduleHistory();
    scheduleHistory();
    await vi.waitFor(() => expect(getHistory()).toEqual({ start, failed: true }));
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[2][1]).toMatchObject({ priority: 'low', credentials: 'omit', mode: 'same-origin' });
    expect(mocks.install).toHaveBeenCalledOnce();
    f.files.set(f.history.sha256, original);
    await requestHistory();
    expect(read.mock.calls[3][1]).toMatchObject({ cache: 'no-store' });
    expect(getHistory()).toBeNull();
    expect(mocks.install).toHaveBeenCalledTimes(2);
  });

  it('旧国家的迟到响应即使无法取消也不覆盖新国家，同周界也要隔离', async () => {
    let release!: (install: () => void) => void;
    const previous = vi.fn();
    const latest = vi.fn(() => expect(installingMarket()).toBe(true));
    const load = vi.fn((_signal: AbortSignal) => new Promise<() => void>(resolve => { release = resolve; }));
    setPagesHistory({ start, load });
    const stale = requestHistory();
    setPagesHistory({ start, load: async () => latest });
    expect(load.mock.calls[0][0].aborted).toBe(true);
    release(previous);
    await stale;
    expect(previous).not.toHaveBeenCalled();
    expect(getHistory()).toEqual({ start, failed: false });
    await requestHistory();
    expect(latest).toHaveBeenCalledOnce();
    expect(installingMarket()).toBe(false);
  });

  it('不接受拼不回总条数的目录，版本热更新一次性换入完整市场', async () => {
    const invalid = await splitFixture(8);
    await expect(fetchChecked(invalid.version, 'RU', false)).rejects.toThrow('分段目录无效');
    expect(read).not.toHaveBeenCalled();
    const f = await splitFixture();
    stop = watchPagesSnapshot(older, 'RU', { start, load: vi.fn() });
    wake();
    await vi.waitFor(() => expect(mocks.install).toHaveBeenCalledOnce());
    expect(mocks.install).toHaveBeenLastCalledWith(expect.objectContaining({ factPackB64: 'full' }), 17, 'RU');
    expect(getHistory()).toBeNull();
    expect(String(read.mock.calls[1][0])).toContain(f.full.sha256);
  });
});

describe('已打开的 Pages 看板', () => {
  it('首次 pageshow 不重复检查版本，浏览器前进后退恢复页面时仍在线核对', async () => {
    read.mockResolvedValueOnce(manifest());
    stop = watchPagesSnapshot(current);
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    expect(read).not.toHaveBeenCalled();
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.calls[0][1]).toMatchObject({ cache: 'no-store' });
  });

  it('每 15 秒只检查版本，同版本、旧缓存和后台标签均不重复下载', async () => {
    vi.useFakeTimers();
    read.mockResolvedValueOnce(manifest()).mockResolvedValueOnce(manifest(older));
    stop = watchPagesSnapshot(current);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15_001);
    expect(read).toHaveBeenCalledTimes(2);
    Object.assign(document, { visibilityState: 'hidden' });
    wake();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(mocks.install).not.toHaveBeenCalled();
  });

  it('恢复网络时只触发一次，在版本、条数及文件均一致后原位更新', async () => {
    read.mockResolvedValueOnce(manifest()).mockResolvedValueOnce(new Response(contents))
      .mockResolvedValueOnce(manifest()).mockResolvedValueOnce(manifest());
    stop = watchPagesSnapshot(older);
    wake();
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(mocks.install).toHaveBeenCalledTimes(1));
    expect(mocks.install).toHaveBeenCalledWith(expect.objectContaining({
      generatedAt: current.publishedAt, tablesVersion: current.sha256,
    }), current.rows);
    expect(read).toHaveBeenCalledTimes(3);
    for (const [url, init] of read.mock.calls) {
      expect(String(url)).toContain('/published/');
      expect(init).toMatchObject({ mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store' });
    }
    wake();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4));
    expect(mocks.install).toHaveBeenCalledTimes(1);
    stop();
    wake();
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('只读视图提示允许自动更新，交互弹窗仍受保护', async () => {
    const { hasBlockingOverlay } = await vi.importActual<typeof import('../serviceMode')>('../serviceMode');
    const popup = { querySelector: vi.fn().mockReturnValue(null) };
    vi.stubGlobal('getComputedStyle', () => ({ display: 'block', visibility: 'visible' }));
    Object.assign(document, { querySelectorAll: (s: string) => s.startsWith('.ant-popover') ? [popup] : [] });
    expect(hasBlockingOverlay()).toBe(true);
    expect(hasBlockingOverlay({ ignorePassivePopovers: true })).toBe(false);
    popup.querySelector.mockReturnValue({});
    expect(hasBlockingOverlay({ ignorePassivePopovers: true })).toBe(true);
  });

  it('浮层、暂时断网、文件损坏和部署过程中版本变化均保留旧数据并可重试', async () => {
    read.mockResolvedValueOnce(manifest()).mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(manifest()).mockResolvedValueOnce(new Response(contents.replace('2', '7')))
      .mockResolvedValueOnce(manifest()).mockResolvedValueOnce(new Response(contents))
      .mockResolvedValueOnce(manifest({ ...current, rows: 18 }))
      .mockResolvedValueOnce(manifest()).mockResolvedValueOnce(new Response(contents)).mockResolvedValueOnce(manifest());
    mocks.blocked.mockReturnValueOnce(true);
    stop = watchPagesSnapshot(older);
    for (const count of [1, 2, 4, 7]) {
      wake();
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(count));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(mocks.install).not.toHaveBeenCalled();
    }
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(mocks.install).toHaveBeenCalledTimes(1));
  });
});

describe('分国价格读取与切换', () => {
  it('直链国家优先，裸链接恢复上次国家，禁用存储时仍可打开', () => {
    Object.assign(window, { location: { search: '?c=DE&i=phone' } });
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ countryCode: 'MY', v: 12 }) });
    expect(initialCountry()).toBe('DE');
    window.location.search = '';
    expect(initialCountry()).toBe('MY');
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); } });
    expect(initialCountry()).toBe('RU');
  });

  it('内嵌目录命中只取一个文件，摘要与行数独立校验，保留整表版本号', async () => {
    const f = await fixture('inline');
    f.inline();
    read.mockImplementation(async (url) => f.serve(url));
    (await fetchChecked(f.version, 'MY', false)).install();
    expect(read).toHaveBeenCalledTimes(1);
    expect(String(read.mock.calls[0][0])).toContain('/published/markets/' + f.markets.MY.sha256);
    expect(mocks.install).toHaveBeenCalledWith(expect.objectContaining({ cc: 'MY', tablesVersion: f.version.sha256 }), 3, 'MY');
    await expect(fetchChecked({ ...f.version, rows: 8 }, 'MY', false)).rejects.toThrow('条数');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('旧 HTML 按新目录摘要补取，目录损坏拒绝安装，分国缓存损坏则重取', async () => {
    (await fixture('old-html')).inline();
    const f = await fixture('new-release');
    const cache = {
      match: vi.fn(async () => new Response('damaged')),
      delete: vi.fn(), put: vi.fn(), keys: vi.fn(async () => []),
    };
    vi.stubGlobal('caches', { open: async () => cache });
    read.mockResolvedValueOnce(new Response('{}')).mockImplementation(async (url) => f.serve(url));
    await expect(fetchChecked(f.version, 'DE', false)).rejects.toThrow('校验失败');
    expect(mocks.install).not.toHaveBeenCalled();
    (await fetchChecked(f.version, 'DE', false)).install();
    expect(cache.delete).toHaveBeenCalledOnce();
    expect(cache.put).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledTimes(3);
    const key = f.markets.DE.sha256;
    cache.match.mockResolvedValueOnce(f.serve('https://example.org/' + key + '.json'));
    await fetchChecked(f.version, 'DE', false);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('断网时保留原国家，连续切换只应用最后一次，过期响应无法反向覆盖', async () => {
    const f = await fixture('fast-navigation');
    f.inline();
    const commits: string[] = [];
    const move = (cc: string) => withPagesMarket(cc, () => commits.push(cc));
    let release!: (response: Response) => void;
    read.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }))
      .mockImplementation(async (url) => f.serve(url));
    stop = watchPagesSnapshot(f.version, 'RU');
    expect(await move('MY')).toBe(false);
    expect(commits).toEqual([]);
    const first = move('MY');
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    wake();
    mocks.install.mockImplementationOnce(() => {
      expect(installingMarket()).toBe(true);
      return { ok: true };
    });
    expect(await move('DE')).toBe(true);
    release(f.serve(read.mock.calls[1][0]));
    expect(await first).toBe(false);
    expect(installingMarket()).toBe(false);
    expect(commits).toEqual(['DE']);
    expect(read).toHaveBeenCalledTimes(3);
    expect(mocks.install).toHaveBeenCalledTimes(1);
    expect(mocks.install).toHaveBeenCalledWith(expect.objectContaining({ cc: 'DE' }), 3, 'DE');
  });

  it('切国打断旧国家自动同步，下一轮只刷新新国家，最新版本再次核对', async () => {
    const old = await fixture('before');
    const next = await fixture('after');
    old.inline();
    let release!: (response: Response) => void;
    read.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }))
      .mockImplementation(async (url) => String(url).includes(old.markets.MY.sha256) ? old.serve(url) : next.serve(url));
    stop = watchPagesSnapshot({ ...old.version, publishedAt: older.publishedAt }, 'RU');
    wake();
    expect(await withPagesMarket('MY', () => {})).toBe(true);
    release(manifest(next.version));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(mocks.install).toHaveBeenCalledOnce();
    wake();
    await vi.waitFor(() => expect(mocks.install).toHaveBeenCalledTimes(2));
    expect(mocks.install).toHaveBeenLastCalledWith(expect.objectContaining({ cc: 'MY', tablesVersion: next.version.sha256 }), 3, 'MY');
    expect(read.mock.calls.some(([url]) => String(url).includes(next.markets.RU.sha256))).toBe(false);
    expect(read.mock.calls.filter(([url]) => String(url).includes('current.json'))).toHaveLength(3);
  });
});
