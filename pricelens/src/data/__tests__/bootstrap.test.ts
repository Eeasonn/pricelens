// ============================================================
// 两段式启动的数据前置段（src/data/bootstrap.ts + serviceMode.ts），只 mock fetch：
// - P1-4（2026-11-29 审计修复）：服务器重建期间（/api/pack 503）打开 / 刷新页面，不得静默
//   回落内置旧数据——应轮询 /api/ping 等重建完成再取包；仍取不到才回落，且回落时把配置
//   恢复到回滚快照（不把服务器新配置镜像到旧数据上）；启动未取到服务器包的会话，服务器包
//   就绪后看门狗刷新一次。
// - P2-3（2026-11-29 审计修复）：启动重发待发配置带 30s 超时——超时视为服务器已接收并在
//   派生，清掉待发键继续启动；只有网络错误才保留待发键。
// 假时钟驱动轮询与超时；每例 resetModules + 内存存储桩 + location.reload 桩。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SYNC_PENDING_KEY = 'LPL3.config.syncPending';
const SERIES_RULES_KEY = 'LPL3.config.seriesRules';
const SERVER_RULES = [{ brand: 'HUAWEI', pattern: 'Mate', series: 'Mate 服务器' }];
const LOCAL_RULES = [{ brand: 'HUAWEI', pattern: 'Local', series: '本机旧配置' }];
const SERVER_GENERATED_AT = '2026-11-29T12:00:00.000';

/** 路由回执：{ status, body, delayMs } = 延时后回应该状态；'throw' = 网络错误；'hang' = 直到被中止 */
type Reply = { status: number; body?: unknown; delayMs?: number } | 'throw' | 'hang';
type Routes = Record<string, () => Reply | Promise<Reply>>;

/** 内存存储桩（本仓库 vitest jsdom 不带 localStorage；sessionStorage 一并打桩求稳） */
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

let reload: ReturnType<typeof vi.fn>;
let serverPackJson: string | null = null;

/** 按路由脚本化的 fetch——除它之外全走生产代码。返回已发出的请求清单 */
const installFetch = (routes: Routes): string[] => {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`;
    calls.push(key);
    const route = routes[key];
    if (!route) throw new TypeError(`测试没有编排这个请求：${key}`);
    const reply = await route();
    if (reply === 'throw') throw new TypeError('Failed to fetch');
    if (reply === 'hang') {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    }
    if (reply.delayMs) await new Promise<void>((resolve) => setTimeout(resolve, reply.delayMs));
    const { status, body } = reply;
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
  }));
  return calls;
};

const serverInfo = (over: Record<string, unknown>): Reply => ({ status: 200, body: { ok: true, hasPack: true, rebuilding: false, meta: { generatedAt: SERVER_GENERATED_AT }, ...over } });
const serverPack = (): Reply => ({ status: 200, body: JSON.parse(serverPackJson ?? 'null') });

type Boot = typeof import('../bootstrap').applyPersistedDataPack;
/** 取一份全新的 bootstrap 模块（每例 resetModules 后各拿各的模块级状态） */
const bootFn = async (): Promise<Boot> => (await import('../bootstrap')).applyPersistedDataPack;
const appliedSource = async (): Promise<string> => (await import('../index')).dataMeta().source;
const appliedGeneratedAt = async (): Promise<string | null> => (await import('../index')).dataMeta().generatedAt;

/** 启动 promise 是否已经落定（不挂住：未落定直接回 false） */
const settled = async (p: Promise<unknown>): Promise<boolean> =>
  Promise.race([p.then(() => true, () => false), Promise.resolve().then(() => false)]);
const tick = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const store = makeStorage();
  Object.defineProperty(window, 'localStorage', { configurable: true, value: store });
  Object.defineProperty(window, 'sessionStorage', { configurable: true, value: makeStorage() });
  vi.stubGlobal('localStorage', store);
  vi.stubGlobal('sessionStorage', (window as unknown as { sessionStorage: Storage }).sessionStorage);
  // jsdom 的 location.reload 是不可重定义的自有属性，location 本身可配置——整体换成带桩的对象
  reload = vi.fn();
  Object.defineProperty(window, 'location', { configurable: true, writable: true, value: { ...window.location, reload } });
  // index.html 的首屏静态占位
  document.body.innerHTML = '<div class="boot" role="status"><div class="boot-text">正在载入价格数据…</div></div>';
  if (serverPackJson == null) {
    // 「服务器包」= 内置数据打包（与既有 dataPack 测试同一手法），只建一次
    serverPackJson = JSON.stringify({ ...(await import('../index')).buildDataPack(), generatedAt: SERVER_GENERATED_AT });
    vi.resetModules();
  }
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const seriesRulesNow = (): unknown => JSON.parse(localStorage.getItem(SERIES_RULES_KEY) ?? 'null');

describe('P1-4：服务器重建期间打开 / 刷新页面', () => {
  it('/api/pack 503 → 轮询 ping 到不再 rebuilding 后取到包：页面载入的是服务器包（不是内置旧数据）', async () => {
    let pings = 0;
    let packFetches = 0;
    const calls = installFetch({
      'GET /api/ping': () => { pings += 1; return serverInfo({ rebuilding: pings < 4 }); }, // 探测 + 重建中的 3 拍
      'GET /api/config': () => ({ status: 200, body: { seriesRules: SERVER_RULES } }),
      'GET /api/pack': () => { packFetches += 1; return packFetches === 1 ? { status: 503, body: { error: '数据文件重建中' } } : serverPack(); },
    });

    const pending = (await bootFn())();
    await tick(1500);
    const bootTextWhileWaiting = document.querySelector('.boot-text')?.textContent ?? '';
    await tick(5000);
    await pending;

    // 失败点（310ea44）：503 被当成「服务器没包」，静默回落内置旧数据（销量 0 行、SKU 集不同）
    expect(await appliedSource(), '重建完成后应载入服务器包，而不是回落内置数据').toBe('imported');
    expect(await appliedGeneratedAt()).toBe(SERVER_GENERATED_AT);
    expect(packFetches).toBe(2); // 503 那次 + 重建完成后重取
    expect(pings).toBeGreaterThanOrEqual(4);
    expect(calls).toContain('GET /api/pack');
    expect(reload).not.toHaveBeenCalled();
    // 服务器包已装：配置就是服务器的那份（服务器权威，与服务器包口径一致）
    expect(seriesRulesNow()).toEqual(SERVER_RULES);
    // 等待期间不白屏：index.html 的静态占位如实说明在等服务器
    expect(bootTextWhileWaiting).toContain('服务器');
  });

  it.each([
    ['404（服务器尚无数据包）', (): Reply => ({ status: 404, body: { error: '尚无数据包' } })],
    ['请求抛错（网络错误）', (): Reply => 'throw'],
    ['响应不是 JSON', (): Reply => ({ status: 200, body: undefined })],
  ])('/api/pack %s → 回落本机数据，且本地配置键保持原值（不把服务器新配置镜像到旧数据上）', async (_, reply) => {
    localStorage.setItem(SERIES_RULES_KEY, JSON.stringify(LOCAL_RULES));
    installFetch({
      'GET /api/ping': () => serverInfo({ hasPack: false }),
      'GET /api/config': () => ({ status: 200, body: { seriesRules: SERVER_RULES } }),
      'GET /api/pack': reply,
    });

    const pending = (await bootFn())();
    await tick(3000);
    await pending;

    expect(await appliedSource()).toBe('builtin');
    expect(seriesRulesNow(), '回落时配置必须恢复到回滚快照').toEqual(LOCAL_RULES);
  });

  it('/api/pack 一直 503（超过等待上限）→ 等待上限内不回落；超过后回落本机数据 + 配置恢复原值', async () => {
    localStorage.setItem(SERIES_RULES_KEY, JSON.stringify(LOCAL_RULES));
    installFetch({
      'GET /api/ping': () => serverInfo({ rebuilding: true }),
      'GET /api/config': () => ({ status: 200, body: { seriesRules: SERVER_RULES } }),
      'GET /api/pack': () => ({ status: 503, body: {} }),
    });

    const pending = (await bootFn())();
    await tick(60_000);
    expect(await settled(pending), '上限 90 s 内不回落').toBe(false);
    expect(await appliedSource()).toBe('builtin'); // 尚未置换：内存里还是启动前的数据
    await tick(40_000);
    expect(await settled(pending), '超过上限后回落').toBe(true);
    await pending;

    expect(await appliedSource()).toBe('builtin');
    expect(seriesRulesNow()).toEqual(LOCAL_RULES);
  });

  it('等待中服务器不可达（ping 连续失败）→ 不干等 90 s，很快回落 + 配置恢复原值', async () => {
    localStorage.setItem(SERIES_RULES_KEY, JSON.stringify(LOCAL_RULES));
    let pings = 0;
    installFetch({
      'GET /api/ping': () => { pings += 1; return pings === 1 ? serverInfo({ rebuilding: true }) : 'throw'; }, // 探测成功后服务器挂了
      'GET /api/config': () => ({ status: 200, body: { seriesRules: SERVER_RULES } }),
      'GET /api/pack': () => ({ status: 503, body: {} }),
    });

    const pending = (await bootFn())();
    await tick(10_000);
    expect(await settled(pending), '服务器挂了不该干等 90 s').toBe(true);
    await pending;

    expect(seriesRulesNow()).toEqual(LOCAL_RULES);
  });

  it('取到包但包无效 → 回落 + 配置恢复原值；服务器包「就绪」也不触发刷新循环', async () => {
    localStorage.setItem(SERIES_RULES_KEY, JSON.stringify(LOCAL_RULES));
    installFetch({
      'GET /api/ping': () => serverInfo({ meta: { generatedAt: 'g-const' } }),
      'GET /api/config': () => ({ status: 200, body: { seriesRules: SERVER_RULES } }),
      'GET /api/pack': () => ({ status: 200, body: { kind: 'pricelens-data-pack', v: 2 } }), // 缺维表 / 事实包
    });

    const pending = (await bootFn())();
    await tick(1000);
    await pending;
    expect(await appliedSource()).toBe('builtin');
    expect(seriesRulesNow()).toEqual(LOCAL_RULES);
    expect((await import('../serviceMode')).serverPackFallbackReason()).toBe('invalid'); // 配置页据实说明

    // 包无效刷新多少次都还是无效：hasPack 为真也不能触发「就绪后刷新」
    await tick(120_000);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('P1-4：看门狗——启动未取到服务器包的会话', () => {
  /** 启动时服务器无包；之后由用例改 pingInfo 模拟服务器状态变化 */
  const bootWithoutPack = async (): Promise<{ setInfo: (info: Record<string, unknown>) => void }> => {
    let info: Record<string, unknown> = { hasPack: false, meta: null };
    installFetch({
      'GET /api/ping': () => serverInfo(info),
      'GET /api/config': () => ({ status: 200, body: {} }),
      'GET /api/pack': () => ({ status: 404, body: {} }),
    });
    const pending = (await bootFn())();
    await tick(1000);
    await pending;
    expect(await appliedSource()).toBe('builtin');
    return { setInfo: (next) => { info = next; } };
  };

  it('服务器包就绪（hasPack 且非重建中）→ 刷新一次；之后 generatedAt 不变不再刷；包再更新照常刷新', async () => {
    const { setInfo } = await bootWithoutPack();
    await tick(30_000);
    expect(reload).not.toHaveBeenCalled(); // 服务器仍无包：不刷

    setInfo({ hasPack: true, meta: { generatedAt: 'g1' } }); // 服务器包就绪了
    await tick(15_000);
    expect(reload).toHaveBeenCalledTimes(1); // 刷新一次载入服务器包——而不是把 g1 记成基线

    await tick(60_000);
    expect(reload).toHaveBeenCalledTimes(1); // 就绪后只刷一次
    setInfo({ hasPack: true, meta: { generatedAt: 'g2' } }); // 既有逻辑：包更新 → 刷新
    await tick(15_000);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('服务器仍在重建中 → 不刷新；重建结束但没有包 → 仍不刷新', async () => {
    const { setInfo } = await bootWithoutPack();
    setInfo({ hasPack: true, rebuilding: true, meta: null });
    await tick(30_000);
    expect(reload).not.toHaveBeenCalled();
    setInfo({ hasPack: false, rebuilding: false, meta: null }); // 重建失败、没有包
    await tick(30_000);
    expect(reload).not.toHaveBeenCalled();
  });

  it('就绪时有打开的浮层 → 不强制刷新，顶栏横幅协商', async () => {
    const { setInfo } = await bootWithoutPack();
    const modal = document.createElement('div');
    modal.className = 'ant-modal-wrap';
    document.body.append(modal);

    setInfo({ hasPack: true, meta: { generatedAt: 'g1' } });
    await tick(15_000);

    expect(reload).not.toHaveBeenCalled();
    expect(document.getElementById('lpl-server-refresh-banner')?.textContent).toContain('立即刷新');
  });

  it('刷新循环护栏：刷新后仍取不到包，连续两轮后不再自动刷新（改横幅），避免页面反复重载', async () => {
    // 每一轮 = 一次「刷新后的新会话」：模块状态重置，sessionStorage 里的计数跨会话保留
    for (let round = 1; round <= 3; round += 1) {
      if (round > 1) {
        vi.clearAllTimers(); // 上一轮会话的看门狗不再计时
        vi.resetModules();
        reload.mockClear();
      }
      const { setInfo } = await bootWithoutPack();
      setInfo({ hasPack: true, meta: { generatedAt: 'g1' } });
      await tick(15_000);
      if (round < 3) expect(reload, `第 ${round} 轮：自动刷新`).toHaveBeenCalledTimes(1);
      else expect(reload, `第 ${round} 轮：不再自动刷新`).not.toHaveBeenCalled();
    }
    expect(document.getElementById('lpl-server-refresh-banner')?.textContent).toContain('立即刷新');
  });
});

describe('P2-3：启动重发待发配置', () => {
  const baseRoutes = (): Routes => ({
    'GET /api/ping': () => serverInfo({}),
    'GET /api/config': () => ({ status: 200, body: {} }),
    'GET /api/pack': () => serverPack(),
  });

  it('服务器 30 s 内没回（仍在派生）→ 视为已接收并在派生：清掉待发键继续启动', async () => {
    localStorage.setItem(SYNC_PENDING_KEY, JSON.stringify({ seriesRules: null }));
    const routes = baseRoutes();
    routes['POST /api/config'] = () => 'hang';
    const calls = installFetch(routes);

    const pending = (await bootFn())();
    await tick(29_000);
    expect(await settled(pending), '29 s 时还在等服务器回执').toBe(false);
    expect(localStorage.getItem(SYNC_PENDING_KEY)).not.toBeNull();
    await tick(2_000);
    expect(await settled(pending), '30 s 超时后不得卡住启动').toBe(true);
    await pending;

    expect(localStorage.getItem(SYNC_PENDING_KEY)).toBeNull(); // 清掉待发键
    expect(calls.filter((c) => c === 'POST /api/config')).toHaveLength(1);
    expect(await appliedGeneratedAt()).toBe(SERVER_GENERATED_AT); // 启动照常走完、装的是服务器包
  });

  it('服务器正常回执（15 s，现网实测的派生耗时）→ 清掉待发键', async () => {
    localStorage.setItem(SYNC_PENDING_KEY, JSON.stringify({ seriesRules: null }));
    const routes = baseRoutes();
    routes['POST /api/config'] = () => ({ status: 200, body: { ok: true, rederived: true }, delayMs: 15000 });
    installFetch(routes);

    const pending = (await bootFn())();
    await tick(10_000);
    expect(localStorage.getItem(SYNC_PENDING_KEY)).not.toBeNull(); // 回执前保留
    await tick(10_000);
    await pending;

    expect(localStorage.getItem(SYNC_PENDING_KEY)).toBeNull();
  });

  it('服务器回了错误状态 → 保留待发键（下次启动再试）', async () => {
    localStorage.setItem(SYNC_PENDING_KEY, JSON.stringify({ seriesRules: null }));
    const routes = baseRoutes();
    routes['POST /api/config'] = () => ({ status: 500, body: { error: '处理失败' } });
    installFetch(routes);

    const pending = (await bootFn())();
    await tick(1000);
    await pending;

    expect(localStorage.getItem(SYNC_PENDING_KEY)).toBe(JSON.stringify({ seriesRules: null }));
  });

  it('网络错误（服务器不可达）→ 保留待发键，下次启动再试', async () => {
    localStorage.setItem(SYNC_PENDING_KEY, JSON.stringify({ seriesRules: null }));
    const routes = baseRoutes();
    routes['POST /api/config'] = () => 'throw';
    installFetch(routes);

    const pending = (await bootFn())();
    await tick(1000);
    await pending;

    expect(localStorage.getItem(SYNC_PENDING_KEY)).toBe(JSON.stringify({ seriesRules: null }));
  });
});
