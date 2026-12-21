// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchPagesSnapshot } from '../pagesSnapshot';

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
    visibilityState: 'visible', activeElement: null, querySelector: () => null, baseURI: 'https://example.org/pricelens/',
  }));
  vi.stubGlobal('fetch', read);
  read.mockReset();
  mocks.install.mockClear();
  mocks.blocked.mockReturnValue(false);
});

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
