// ============================================================
// 2026-12-04 审计修复 E-34 回归：请求超时与失败后的重试
//  · 管理台读写 / 导出 / 重取数据包 / 登录 / 会话复核此前没有超时——服务器半死（连得上但不回包）
//    时页面一直停在加载态、登录按钮一直转；
//  · 内置表首次加载失败后失败的 Promise 留在缓存里，这次会话再也不会重试；
//  · 离线模式下服务器中途出现时，看门狗直接整页刷新，不看「浮层打开中不强制 reload」。
// 手法同 bootstrap.test.ts：假时钟 + 每例 resetModules + 按路由脚本化 fetch。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** 路由回执：'throw' = 网络错误；'hang' = 直到被中止 */
type Reply = { status: number; body?: unknown } | 'throw' | 'hang';
type Routes = (method: string, url: string) => Reply | undefined;

let reload: ReturnType<typeof vi.fn>;

const makeStorage = (): Storage => {
  const mem = new Map<string, string>();
  return {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, String(v)),
    removeItem: (k) => void mem.delete(k),
    clear: () => void mem.clear(),
    key: (i) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  };
};

/** 按路由脚本化的 fetch；没编排的请求直接抛错（暴露意外请求） */
const installFetch = (routes: Routes): void => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    const url = String(input);
    const reply = routes(method, url);
    if (reply == null) throw new TypeError(`测试没有编排这个请求：${method} ${url}`);
    if (reply === 'throw') throw new TypeError('Failed to fetch');
    if (reply === 'hang') {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    }
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body } as unknown as Response;
  }));
};

const pingOk = (): Reply => ({ status: 200, body: { ok: true, hasPack: true, rebuilding: false, meta: { generatedAt: 'g1' } } });
const tick = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

/** promise 是否已落定（未落定回 false，不挂住测试） */
const settled = async (p: Promise<unknown>): Promise<boolean> =>
  Promise.race([p.then(() => true, () => true), Promise.resolve().then(() => false)]);

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  const store = makeStorage();
  Object.defineProperty(window, 'localStorage', { configurable: true, value: store });
  Object.defineProperty(window, 'sessionStorage', { configurable: true, value: makeStorage() });
  vi.stubGlobal('localStorage', store);
  vi.stubGlobal('sessionStorage', (window as unknown as { sessionStorage: Storage }).sessionStorage);
  reload = vi.fn();
  Object.defineProperty(window, 'location', { configurable: true, writable: true, value: { ...window.location, reload } });
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('E-34 管理台请求超时', () => {
  it('服务器连得上但 30 秒不回包 → 报「服务器响应超时」，不再一直停在加载态', async () => {
    installFetch((method, url) => (url === '/api/ping' ? pingOk() : 'hang'));
    const { detectServiceMode } = await import('../serviceMode');
    expect(await detectServiceMode()).toBe(true);
    const api = await import('../adminApi');

    const pending = api.queryTable('价格主表', { limit: 1 });
    expect(await settled(pending.catch(() => null))).toBe(false);
    await tick(29_000);
    expect(await settled(pending.catch(() => null))).toBe(false);
    await tick(1_500);
    await expect(pending).rejects.toMatchObject({ status: 0, message: '服务器响应超时，请稍后重试' });
  });

  it('连不上仍然是「无法连接服务器」（两种失败分开提示）', async () => {
    installFetch((method, url) => (url === '/api/ping' ? pingOk() : 'throw'));
    const { detectServiceMode } = await import('../serviceMode');
    await detectServiceMode();
    const api = await import('../adminApi');
    await expect(api.listBackups()).rejects.toMatchObject({ status: 0, message: '无法连接服务器' });
  });

  it('整表导入放宽到 3 分钟：31 秒时还在等，超过 3 分钟才报超时', async () => {
    installFetch((method, url) => (url === '/api/ping' ? pingOk() : 'hang'));
    const { detectServiceMode } = await import('../serviceMode');
    await detectServiceMode();
    const api = await import('../adminApi');

    const pending = api.importFile('对比品牌配置', new Blob(['a']), { mode: 'replace', dryRun: true, partial: false });
    const guarded = pending.catch((e: unknown) => e);
    await tick(31_000);
    expect(await settled(guarded)).toBe(false);
    await tick(150_000);
    expect(await guarded).toMatchObject({ status: 0, message: '服务器响应超时，请稍后重试' });
  });

  it('重取数据包超时 → 返回带原因的失败（提示里不再一律写「无法连接」）', async () => {
    installFetch((method, url) => (url === '/api/ping' ? pingOk() : 'hang'));
    const { detectServiceMode } = await import('../serviceMode');
    await detectServiceMode();
    const api = await import('../adminApi');
    const pending = api.refreshPack();
    await tick(180_500);
    expect(await pending).toEqual({ ok: false, reason: '服务器响应超时，请稍后重试' });
  });
});

describe('E-34 内置表加载失败后可重试', () => {
  it('第一次解压失败 → 第二次调用重新加载（此前失败的 Promise 一直留在缓存里）', async () => {
    // 只让「下一次」解压失败：内置表与内置数据包都经 fflate 解压，数据包在模块加载时解完，
    // 这里置位后紧接着的解压只会来自 loadStaticTables
    let armed = false;
    vi.doMock('fflate', async (importOriginal) => {
      const actual = await importOriginal<typeof import('fflate')>();
      const real = actual.gunzipSync.bind(actual);
      return {
        ...actual,
        gunzipSync: (buf: Parameters<typeof real>[0], opts?: Parameters<typeof real>[1]) => {
          if (armed) {
            armed = false;
            throw new Error('chunk 坏了');
          }
          return real(buf, opts);
        },
      };
    });
    const api = await import('../adminApi');
    armed = true;
    await expect(api.loadStaticTables()).rejects.toThrow('chunk 坏了');
    const tables = await api.loadStaticTables();
    expect(tables.tablesVersion).toBeTruthy();
    expect(Object.keys(tables.tables).length).toBeGreaterThan(0);
  });
});

describe('E-34 登录请求超时', () => {
  it('登录接口 15 秒不回包 → 回到「服务器响应超时」，登录按钮不再一直转', async () => {
    installFetch((method, url) => (url === '/api/ping' ? pingOk() : 'hang'));
    const { detectServiceMode } = await import('../serviceMode');
    await detectServiceMode();
    const session = await import('../../auth/session');
    const pending = session.login('admin', '123');
    await tick(15_500);
    expect(await pending).toEqual({ ok: false, error: '服务器响应超时，请稍后重试' });
  });

  it('会话复核超时不把人踢出去（仍视为有效，下一拍再核）', async () => {
    installFetch((method, url) => (url === '/api/ping' ? pingOk() : 'hang'));
    const { detectServiceMode } = await import('../serviceMode');
    await detectServiceMode();
    const session = await import('../../auth/session');
    session.startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server' });
    const pending = session.recheckServerSession();
    await tick(10_500);
    expect(await pending).toBe(true);
  });
});

describe('E-34 离线模式下服务器中途出现', () => {
  /** 启动时服务器不在（离线模式）；返回把服务器「打开」的开关 */
  const bootOffline = async (): Promise<() => void> => {
    let online = false;
    installFetch((method, url) => {
      if (url !== '/api/ping') return 'throw';
      return online ? pingOk() : 'throw';
    });
    const mode = await import('../serviceMode');
    expect(await mode.detectServiceMode()).toBe(false);
    mode.watchServerPack(null);
    return () => {
      online = true;
    };
  };

  it('没有浮层 → 整页刷新切入服务模式', async () => {
    const goOnline = await bootOffline();
    goOnline();
    await tick(15_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('有浮层打开 → 不强制刷新，顶栏横幅协商（与其它刷新走同一条约定）', async () => {
    const goOnline = await bootOffline();
    const modal = document.createElement('div');
    modal.className = 'ant-modal-wrap';
    document.body.append(modal);
    goOnline();
    await tick(15_000);
    expect(reload).not.toHaveBeenCalled();
    expect(document.getElementById('lpl-server-refresh-banner')?.textContent).toContain('服务器已启动');
  });
});
