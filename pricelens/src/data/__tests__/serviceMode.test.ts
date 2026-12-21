// ============================================================
// 服务模式探测单测（2026-11-18 前后端分离）：ping 命中/HTTP 错误/fetch 抛错
// （file:// 单文件直开形态）三态 + 缓存语义 + 服务器包拉取。
// ============================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectServiceMode, fetchServerPack, isServiceMode } from '../serviceMode';

const stubFetch = (impl: (input: string | URL | Request, init?: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) => {
  const fn = vi.fn(impl);
  vi.stubGlobal('fetch', fn);
  return fn;
};

describe('服务模式探测（detectServiceMode / isServiceMode）', () => {
  beforeEach(() => {
    // 模块级缓存按探测结果固化——重置模块每例独立
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ping 返回 {ok:true} → 服务模式；isServiceMode 同步读缓存一致', async () => {
    stubFetch(async (input) => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, service: 'pricelens-server' }),
    }));
    const { detectServiceMode: detect, isServiceMode: is } = await import('../serviceMode');
    expect(await detect()).toBe(true);
    expect(is()).toBe(true);
  });

  it('ping HTTP 404（服务器在但非 PriceLens 服务）→ 离线模式', async () => {
    stubFetch(async () => ({ ok: false, status: 404, json: async () => ({}) }));
    const { detectServiceMode: detect, isServiceMode: is } = await import('../serviceMode');
    expect(await detect()).toBe(false);
    expect(is()).toBe(false);
  });

  it('fetch 抛错（file:// 单文件直开：相对路径拒载）→ 离线模式，静默不抛', async () => {
    stubFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    const { detectServiceMode: detect } = await import('../serviceMode');
    await expect(detect()).resolves.toBe(false);
  });

  it('GitHub Pages 直接只读，不探测或轮询不存在的根路径接口', async () => {
    const fn = stubFetch(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }));
    const { detectServiceMode: detect, watchServerPack, isServiceMode: serving } = await import('../serviceMode');
    vi.stubGlobal('location', new URL('https://example.github.io/pricelens/'));
    vi.useFakeTimers();
    try {
      expect(await detect()).toBe(false);
      expect(serving()).toBe(false);
      watchServerPack(null);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(fn).not.toHaveBeenCalled();
      vi.stubGlobal('location', new URL('https://host.github.io.example.org/'));
      expect(await detect()).toBe(true);
      expect(fn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('探测结果缓存：第二次调用不再发 ping', async () => {
    const fn = stubFetch(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }));
    const { detectServiceMode: detect } = await import('../serviceMode');
    await detect();
    await detect();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('服务器包拉取（fetchServerPack）——三态', () => {
  // 2026-11-29 审计修复 P1-4：此前非 2xx 与异常一律折叠成 null，「重建中」「无包」
  // 「请求失败」不分——契约改为带原因的判别联合，三种结果各自钉住。
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('200 → { ok: true, pack }', async () => {
    const pack = { kind: 'pricelens-data-pack', v: 2 };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => pack })));
    expect(await fetchServerPack()).toEqual({ ok: true, pack });
  });

  it('401（未登录或会话失效）→ { ok: false, reason: "unauthorized" }', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, json: async () => ({ error: '未登录' }) })));
    expect(await fetchServerPack()).toEqual({ ok: false, reason: 'unauthorized' });
  });

  it('404（服务器尚无数据包）→ { ok: false, reason: "none" }', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ error: 'no pack' }) })));
    expect(await fetchServerPack()).toEqual({ ok: false, reason: 'none' });
  });

  it('503（服务器重建中）→ { ok: false, reason: "rebuilding" }——不得与「无包」混淆', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({ error: '数据文件重建中' }) })));
    expect(await fetchServerPack()).toEqual({ ok: false, reason: 'rebuilding' });
  });

  it('fetch 抛错 / 其它状态码 / 响应不是 JSON → { ok: false, reason: "error" }', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('network down');
    }));
    expect(await fetchServerPack()).toEqual({ ok: false, reason: 'error' });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })));
    expect(await fetchServerPack()).toEqual({ ok: false, reason: 'error' });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } })));
    expect(await fetchServerPack()).toEqual({ ok: false, reason: 'error' });
  });
});
