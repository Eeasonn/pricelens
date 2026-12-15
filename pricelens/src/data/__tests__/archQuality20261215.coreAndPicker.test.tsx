// ============================================================
// 2026-12-15 架构质量加固回归测试（Track A：核心数据通道、视图状态、规格同步与 URL 缓存）
//  1. cancelServerPackScopeSwitch 中止在途跨视角请求并阻止过期包污染全局维表/事实表
//  2. refreshPack 乱序返回守卫：较慢的早期刷新不得覆盖较新的数据包或回退 ETag（以及 downloadExport 403 会话复核）
//  3. usePageViewState / readPageViewState：validate 允许 null 时，写入 null 后重挂载精确读回 null
//  4. specSync：writeSpecSync 每次写入仅同步触发订阅者 1 次（消除 listeners + CustomEvent 双重触发）
//  5. urlSync：applyDataPack 原地修改 dimProduct 中间行（首尾与长度不变）时通过 getDataPackEpoch 立即失效 SKU 缓存
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { gzipSync, strToU8 } from 'fflate';
import * as serviceMode from '../serviceMode';
import * as authSession from '../../auth/session';
import {
  applyDataPack,
  dataMeta,
  dimBenchmark,
  dimBrandOrder,
  dimChannel,
  dimDefaultPresentation,
  dimFx,
  dimProduct,
  dimPromo,
  dimRegion,
  dimTier,
  dimTime,
  factPriceWeekly,
  factSalesWeekly,
  getDataPackEpoch,
  type PricelensDataPack,
} from '../index';
import {
  currentPackScopeEpoch,
  getLoadedPackScope,
  setLoadedPackScope,
} from '../packScope';
import {
  cancelServerPackScopeSwitch,
  switchServerPackScope,
} from '../switchPackScope';
import {
  AdminApiError,
  downloadExport,
  noteTablesVersion,
  refreshPack,
  writeRows,
} from '../adminApi';
import usePageViewState, {
  VIEW_STATE_PREFIX,
  readPageViewState,
} from '../../state/usePageViewState';
import {
  readSpecSync,
  subscribeSpecSync,
  writeSpecSync,
} from '../../state/specSync';
import {
  decodeGroupConfigParam,
} from '../../state/urlSync';
import { CONFIG_CHANGED_EVENT } from '../../state/lplKeys';

const makeStorage = (): Storage => {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
};

/** 构造最小合法 v2 数据包（可自定义 generatedAt 与 product 维表副本） */
function buildValidPack(opts?: {
  generatedAt?: string;
  tablesVersion?: string;
  products?: typeof dimProduct;
}): PricelensDataPack {
  const products = opts?.products ?? [...dimProduct];
  const channel = dimChannel.find((c) => c.channel_id.startsWith('RU:')) ?? dimChannel[0];
  const fact = {
    v: 1,
    weeks: [dimTime[0].week_id],
    skus: [products[0].sku_id],
    channels: [channel.channel_id],
    dict: { url: ['https://example.test/p'], shot: [''], inst: [null], promo: [null], seller: ['—'] },
    cols: {
      w: [0],
      s: [0],
      h: [0],
      rrp: [100],
      p: [90],
      fx: [1],
      dd: [null],
      da: [null],
      b: [0],
      inst: [0],
      promo: [0],
      url: [0],
      shot: [0],
      seller: [0],
      t: ['2026-12-14 10:00'],
    },
  };
  return {
    kind: 'pricelens-data-pack',
    v: 2,
    generatedAt: opts?.generatedAt ?? '2026-12-15T00:00:00.000Z',
    tablesVersion: opts?.tablesVersion ?? 'ver-test',
    dims: {
      region: [...dimRegion],
      product: products,
      channel: [...dimChannel],
      time: [...dimTime],
      fx: [...dimFx],
      promo: [...dimPromo],
      benchmark: [...dimBenchmark],
      brandOrder: [...dimBrandOrder],
      defaultPresentation: [...dimDefaultPresentation],
      tier: JSON.parse(JSON.stringify(dimTier)) as typeof dimTier,
    },
    factPackB64: btoa(String.fromCharCode(...gzipSync(strToU8(JSON.stringify(fact))))),
    sales: [],
  };
}

/** 备份并在测试后完整还原内置内存表，避免跨用例污染 */
const INITIAL_SNAPSHOT = {
  region: [...dimRegion],
  product: [...dimProduct],
  channel: [...dimChannel],
  time: [...dimTime],
  fx: [...dimFx],
  promo: [...dimPromo],
  benchmark: [...dimBenchmark],
  brandOrder: [...dimBrandOrder],
  defaultPresentation: [...dimDefaultPresentation],
  tier: JSON.parse(JSON.stringify(dimTier)) as typeof dimTier,
  weekly: [...factPriceWeekly],
  sales: [...factSalesWeekly],
};

function restoreInitialTables(): void {
  dimRegion.splice(0, dimRegion.length, ...INITIAL_SNAPSHOT.region);
  dimProduct.splice(0, dimProduct.length, ...INITIAL_SNAPSHOT.product);
  dimChannel.splice(0, dimChannel.length, ...INITIAL_SNAPSHOT.channel);
  dimTime.splice(0, dimTime.length, ...INITIAL_SNAPSHOT.time);
  dimFx.splice(0, dimFx.length, ...INITIAL_SNAPSHOT.fx);
  dimPromo.splice(0, dimPromo.length, ...INITIAL_SNAPSHOT.promo);
  dimBenchmark.splice(0, dimBenchmark.length, ...INITIAL_SNAPSHOT.benchmark);
  dimBrandOrder.splice(0, dimBrandOrder.length, ...INITIAL_SNAPSHOT.brandOrder);
  dimDefaultPresentation.splice(0, dimDefaultPresentation.length, ...INITIAL_SNAPSHOT.defaultPresentation);
  for (const k of Object.keys(dimTier) as (keyof typeof dimTier)[]) delete dimTier[k];
  Object.assign(dimTier, JSON.parse(JSON.stringify(INITIAL_SNAPSHOT.tier)));
  factPriceWeekly.splice(0, factPriceWeekly.length, ...INITIAL_SNAPSHOT.weekly);
  factSalesWeekly.splice(0, factSalesWeekly.length, ...INITIAL_SNAPSHOT.sales);
}

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { value: makeStorage(), configurable: true, writable: true });
  Object.defineProperty(window, 'sessionStorage', { value: makeStorage(), configurable: true, writable: true });
  setLoadedPackScope('published');
  writeSpecSync(false);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  restoreInitialTables();
  setLoadedPackScope('published');
  writeSpecSync(false);
});

describe('1. cancelServerPackScopeSwitch（中止在途跨视角切换）', () => {
  it('取消在途 draft 切换后中止底层 AbortSignal，且迟到响应绝不覆盖当前 published 数据包', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolveDraftFetch!: (res: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        resolveDraftFetch = resolve;
      });
    });

    const baselineGen = dataMeta().generatedAt;
    const p = switchServerPackScope('draft');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(false);

    const epochBeforeCancel = currentPackScopeEpoch();
    cancelServerPackScopeSwitch();
    expect(capturedSignal?.aborted).toBe(true);
    expect(currentPackScopeEpoch()).toBeGreaterThan(epochBeforeCancel);

    // 即使迟到的 draft 响应仍返回了合法数据包，也不得被应用
    const staleDraftPack = buildValidPack({ generatedAt: '2026-12-15T09:59:59.000Z' });
    resolveDraftFetch(
      new Response(JSON.stringify(staleDraftPack), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: '"stale-draft-etag"' },
      }),
    );

    const ok = await p;
    expect(ok).toBe(false);
    expect(getLoadedPackScope()).toBe('published');
    expect(dataMeta().generatedAt).toBe(baselineGen);
  });
});

describe('2. refreshPack 乱序返回守卫 & downloadExport 403 复核', () => {
  it('较慢的早期 refreshPack 晚于较新的 refreshPack 返回时，保留新数据包与新 ETag', async () => {
    vi.spyOn(serviceMode, 'isServiceMode').mockReturnValue(true);
    setLoadedPackScope('draft');
    noteTablesVersion('etag-init');

    let resolveSlowFirst!: (res: Response) => void;
    let resolveFastSecond!: (res: Response) => void;
    let packCallCount = 0;
    let capturedIfMatch: string | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('/api/pack')) {
        packCallCount += 1;
        if (packCallCount === 1) {
          return new Promise<Response>((resolve) => {
            resolveSlowFirst = resolve;
          });
        }
        return new Promise<Response>((resolve) => {
          resolveFastSecond = resolve;
        });
      }
      const headers = new Headers(init?.headers);
      capturedIfMatch = headers.get('If-Match');
      return Promise.resolve(
        new Response(
          JSON.stringify({
            results: [],
            summary: { update: 0, new: 0, unchanged: 0, error: 0 },
            backupId: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    });

    const slowPromise = refreshPack('draft');
    const fastPromise = refreshPack('draft');
    expect(packCallCount).toBe(2);

    const newerPack = buildValidPack({ generatedAt: '2026-12-15T02:00:00.000Z', tablesVersion: 'etag-newer' });
    resolveFastSecond(
      new Response(JSON.stringify(newerPack), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: '"etag-newer"' },
      }),
    );
    const fastRes = await fastPromise;
    expect(fastRes.ok).toBe(true);
    expect(dataMeta().generatedAt).toBe('2026-12-15T02:00:00.000Z');

    const olderPack = buildValidPack({ generatedAt: '2026-12-15T01:00:00.000Z', tablesVersion: 'etag-older' });
    resolveSlowFirst(
      new Response(JSON.stringify(olderPack), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: '"etag-older"' },
      }),
    );
    const slowRes = await slowPromise;
    expect(slowRes.ok).toBe(true);

    // 较慢旧包不得回滚 generatedAt，也不得把已知 ETag 退回 etag-older
    expect(dataMeta().generatedAt).toBe('2026-12-15T02:00:00.000Z');
    await writeRows('大促表', [], [], '验证 ETag');
    expect(capturedIfMatch).toBe('"etag-newer"');
  });

  it('downloadExport 收到 403 时触发 recheckServerSession 同步权限降级', async () => {
    const recheckSpy = vi.spyOn(authSession, 'recheckServerSession').mockResolvedValue(true);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: '无导出权限' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(downloadExport('/api/tables/export')).rejects.toBeInstanceOf(AdminApiError);
    expect(recheckSpy).toHaveBeenCalledTimes(1);
  });
});

describe('3. usePageViewState 支持存储并精确读回 null', () => {
  const allowNullString = (v: unknown): v is string | null => v === null || typeof v === 'string';
  const nonNullStringOnly = (v: unknown): v is string => typeof v === 'string';

  it('validate 允许 null 时，写入 null 落盘后重挂载仍读回 null 而非回退默认值', () => {
    const { result, unmount } = renderHook(() =>
      usePageViewState<string | null>('arch.nullableBaseline', () => 'default-series', allowNullString),
    );
    expect(result.current[0]).toBe('default-series');

    act(() => {
      result.current[1](null);
    });
    expect(result.current[0]).toBeNull();
    expect(window.sessionStorage.getItem(VIEW_STATE_PREFIX + 'arch.nullableBaseline')).toBe('null');
    unmount();

    expect(readPageViewState('arch.nullableBaseline', () => 'default-series', allowNullString)).toBeNull();
    const remounted = renderHook(() =>
      usePageViewState<string | null>('arch.nullableBaseline', () => 'default-series', allowNullString),
    );
    expect(remounted.result.current[0]).toBeNull();
    remounted.unmount();
  });

  it('validate 不允许 null 时，存储中的 null 安全回退到 initializer 默认值', () => {
    window.sessionStorage.setItem(VIEW_STATE_PREFIX + 'arch.nonNullKey', 'null');
    expect(readPageViewState('arch.nonNullKey', () => 'safe-fallback', nonNullStringOnly)).toBe('safe-fallback');
  });
});

describe('4. specSync 订阅单次触发纪律', () => {
  it('writeSpecSync 每次调用只触发 subscribeSpecSync 订阅者 1 次（不因 CustomEvent 回声双重触发）', () => {
    const listener = vi.fn();
    const unsub = subscribeSpecSync(listener);
    try {
      writeSpecSync(true);
      expect(readSpecSync()).toBe(true);
      expect(listener).toHaveBeenCalledTimes(1);

      writeSpecSync(false);
      expect(readSpecSync()).toBe(false);
      expect(listener).toHaveBeenCalledTimes(2);
    } finally {
      unsub();
    }
  });
});

describe('5. urlSync 在 applyDataPack 原地修改中间 dimProduct 行时立即失效 SKU 缓存', () => {
  it('首尾 SKU 与总长度不变、仅替换中间行 SKU 时，getDataPackEpoch 立即驱动 urlSync 感知新 SKU', () => {
    expect(dimProduct.length).toBeGreaterThan(4);
    const midIdx = dimProduct.findIndex(
      (p, idx) => idx > 0 && idx < dimProduct.length - 1 && p.countries.length > 0 && p.sku_id.includes('__'),
    );
    expect(midIdx).toBeGreaterThan(0);
    const targetRow = dimProduct[midIdx];
    const cc = targetRow.countries[0];
    const modelPrefix = `${targetRow.model_id}__`;
    const oldSuffix = targetRow.sku_id.slice(modelPrefix.length);
    const freshSuffix = 'arch20261215_mid_sku';
    const freshSkuId = `${modelPrefix}${freshSuffix}`;
    const seriesTok = `${targetRow.model_id}__${targetRow.romram.replace(/\s+/g, '')}`;

    // 先预热 urlSync 内部的 cachedSkuById：旧中间行 SKU 命中，新 SKU 尚未命中
    const oldToken = `0:${seriesTok}@${oldSuffix}:`;
    const freshToken = `0:${seriesTok}@${freshSuffix}:`;
    expect(decodeGroupConfigParam(oldToken, cc)?.[0]?.main?.skuIds).toEqual([targetRow.sku_id]);
    expect(decodeGroupConfigParam(freshToken, cc)?.[0]?.main?.skuIds).not.toContain(freshSkuId);

    // 拦截 CONFIG_CHANGED_EVENT 后续冒泡，专门验证不依赖事件监听顺序、仅凭 getDataPackEpoch() 即刻失效
    const swallowConfigEvent = (ev: Event): void => {
      ev.stopImmediatePropagation();
    };
    window.addEventListener(CONFIG_CHANGED_EVENT, swallowConfigEvent, true);
    try {
      const epochBefore = getDataPackEpoch();
      const nextProducts = [...dimProduct];
      nextProducts[midIdx] = {
        ...targetRow,
        sku_id: freshSkuId,
        color: '架构回归测试专色',
      };
      // 确保数组长度、首行 sku_id、末行 sku_id 与原表 100% 相同
      expect(nextProducts.length).toBe(dimProduct.length);
      expect(nextProducts[0].sku_id).toBe(dimProduct[0].sku_id);
      expect(nextProducts[nextProducts.length - 1].sku_id).toBe(dimProduct[dimProduct.length - 1].sku_id);

      const applied = applyDataPack(buildValidPack({ products: nextProducts }));
      expect(applied.ok).toBe(true);
      expect(getDataPackEpoch()).toBe(epochBefore + 1);

      // 替换后的新中间行 SKU 立即被 urlSync 的 SKU 索引识别，旧中间行 SKU 立即从索引消失
      expect(decodeGroupConfigParam(freshToken, cc)?.[0]?.main?.skuIds).toEqual([freshSkuId]);
      expect(decodeGroupConfigParam(oldToken, cc)?.[0]?.main?.skuIds).not.toContain(targetRow.sku_id);
    } finally {
      window.removeEventListener(CONFIG_CHANGED_EVENT, swallowConfigEvent, true);
    }
  });
});
