// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchPagesSnapshot } from '../pagesSnapshot';
import { fetchChecked, initialCountry } from '../pagesAssets';
import { installingMarket, withPagesMarket } from '../pagesNavigation';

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
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('已打开的 Pages 看板', () => {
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
