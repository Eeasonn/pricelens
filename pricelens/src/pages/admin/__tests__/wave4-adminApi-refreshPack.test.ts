// Wave 4 回归：adminApi.refreshPack ETag 隔离 / 503 弹性重试 / applyDataPack 清理 defaultPresentation
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  clear: vi.fn(),
  server: true,
  baseline: vi.fn(),
  fetchWhenReady: vi.fn(),
  consumeEtag: vi.fn<() => string | null>(() => null),
}));

vi.mock('../../../auth/session', () => ({ clearAuthSession: h.clear }));
vi.mock('../../../data/serviceMode', async (orig) => ({
  ...(await orig<typeof import('../../../data/serviceMode')>()),
  isServiceMode: () => h.server,
  setWatchedPackBaseline: h.baseline,
  fetchServerPackWhenReady: h.fetchWhenReady,
  consumeServerPackEtag: h.consumeEtag,
}));

import { gzipSync, strToU8 } from 'fflate';
import {
  applyDataPack,
  dimBenchmark,
  dimChannel,
  dimDefaultPresentation,
  dimFx,
  dimProduct,
  dimPromo,
  dimRegion,
  dimTier,
  dimTime,
  type PricelensDataPack,
} from '../../../data';
import { noteTablesVersion, queryTable, refreshPack, writeRows } from '../../../data/adminApi';
import { fetchDashboardPublishStatus, publishDashboardData } from '../../../data/publishApi';
import { getUnpublishedChanges, noteUnpublishedChanges, resetUnpublishedChangesForTest } from '../../../data/packScope';

const WEEKLY_CHANNEL = dimChannel.find((c) => c.channel_id.startsWith('RU:')) ?? dimChannel[0];

const minimalPack = (generatedAt: string, withDefaultPresentation = true): PricelensDataPack => {
  const fact = {
    v: 1,
    weeks: [dimTime[0].week_id, dimTime[1].week_id],
    skus: [dimProduct[0].sku_id, dimProduct[1].sku_id],
    channels: [WEEKLY_CHANNEL.channel_id],
    dict: { url: ['https://example.test/a'], shot: [''], inst: [null], promo: [null], seller: ['—'] },
    cols: {
      w: [0, 1, 0],
      s: [0, 0, 1],
      h: [0, 0, 0],
      rrp: [100, 100, 100],
      p: [90, 80, 70],
      fx: [1, 1, 1],
      dd: [null, null, null],
      da: [null, null, null],
      b: [0, 0, 0],
      inst: [0, 0, 0],
      promo: [0, 0, 0],
      url: [0, 0, 0],
      shot: [0, 0, 0],
      seller: [0, 0, 0],
      t: ['2026-10-07 10:00', '2026-10-14 10:00', '2026-10-07 10:00'],
    },
  };
  return {
    kind: 'pricelens-data-pack',
    v: 2,
    generatedAt,
    dims: {
      region: dimRegion,
      product: dimProduct,
      channel: dimChannel,
      time: dimTime,
      tier: dimTier,
      fx: dimFx,
      benchmark: dimBenchmark,
      promo: dimPromo,
      ...(withDefaultPresentation
        ? {
            defaultPresentation: [
              {
                country_code: 'AE',
                industry: 'phone',
                sort: 1,
                own_model_id: dimProduct[0].model_id,
                own_romram: dimProduct[0].romram,
                own_sku_ids: [dimProduct[0].sku_id],
                competitor_sku_ids: [],
              },
            ],
          }
        : {}),
    },
    factPackB64: btoa(String.fromCharCode(...gzipSync(strToU8(JSON.stringify(fact))))),
    sales: [],
  };
};

beforeEach(() => {
  h.clear.mockReset();
  h.baseline.mockReset();
  h.fetchWhenReady.mockReset();
  h.consumeEtag.mockReset().mockReturnValue(null);
  h.server = true;
  resetUnpublishedChangesForTest();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetUnpublishedChangesForTest();
});

describe('Wave 4 · refreshPack ETag 隔离与 503 弹性', () => {
  it('P0-1: refreshPack("published") 不污染 knownTablesVersion，连续两次 writeRows 携带正确工作表 If-Match 不触发 409', async () => {
    const sentIfMatch: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const u = decodeURIComponent(String(url));
        if (u.startsWith('/api/tables/') && u.endsWith('/rows')) {
          const hdrs = (init?.headers ?? {}) as Record<string, string>;
          sentIfMatch.push(hdrs['If-Match'] ?? '');
          const nextVer = sentIfMatch.length === 1 ? 'work-v2' : 'work-v3';
          return new Response(
            JSON.stringify({ results: [], summary: { update: 1, new: 0, unchanged: 0, error: 0 }, tablesVersion: nextVer }),
            { status: 200, headers: { 'Content-Type': 'application/json', ETag: `"${nextVer}"` } },
          );
        }
        if (u.startsWith('/api/tables/')) {
          return new Response(JSON.stringify({ total: 1, rows: [{ 行ID: 'T1', 促销名: 'A' }], columns: ['行ID', '促销名'] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', ETag: '"work-v1"' },
          });
        }
        if (u.startsWith('/api/pack')) {
          const scope = new URL(u, 'http://x').searchParams.get('scope');
          if (scope === 'draft') {
            return new Response(JSON.stringify(minimalPack('2026-12-12T01:00:00+08:00')), {
              status: 200,
              headers: { 'Content-Type': 'application/json', ETag: '"work-draft-v2b"' },
            });
          }
          return new Response(JSON.stringify(minimalPack('2026-12-12T01:05:00+08:00')), {
            status: 200,
            headers: { 'Content-Type': 'application/json', ETag: '"published-pack-hash-999"' },
          });
        }
        return new Response('{}', { status: 200 });
      }),
    );

    noteUnpublishedChanges(true);
    await queryTable('大促表');
    await writeRows('大促表', [{ 行ID: 'T1', 促销名: 'A1' }], [], '首次写入');

    // 刷新 published 包：不应覆盖 knownTablesVersion，也不应把未发布状态强改为 false
    const pubRes = await refreshPack('published');
    expect(pubRes).toEqual({ ok: true, reason: null });
    expect(h.baseline).toHaveBeenCalledWith('2026-12-12T01:05:00+08:00');
    expect(getUnpublishedChanges()).toBe(true);

    // 二次写入仍携带首次写入后的 "work-v2"，绝不是 "published-pack-hash-999"
    await writeRows('大促表', [{ 行ID: 'T1', 促销名: 'A2' }], [], '二次写入');
    expect(sentIfMatch).toEqual(['"work-v1"', '"work-v2"']);

    // 刷新 draft 包：更新 knownTablesVersion，但不覆盖 published 看门狗基线
    h.baseline.mockClear();
    const draftRes = await refreshPack('draft');
    expect(draftRes).toEqual({ ok: true, reason: null });
    expect(h.baseline).not.toHaveBeenCalled();

    await writeRows('大促表', [{ 行ID: 'T1', 促销名: 'A3' }], [], '三次写入');
    expect(sentIfMatch[2]).toBe('"work-draft-v2b"');
  });

  it('P0-1: refreshPack 遇到 HTTP 503（rebuilding）自动委托 fetchServerPackWhenReady 等待重取', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'rebuilding' }), { status: 503, headers: { 'Content-Type': 'application/json' } })),
    );
    h.fetchWhenReady.mockResolvedValueOnce({
      ok: true,
      pack: minimalPack('2026-12-12T02:00:00+08:00'),
    });
    h.consumeEtag.mockReturnValueOnce('"draft-after-503"');

    const res = await refreshPack('draft');
    expect(res).toEqual({ ok: true, reason: null });
    expect(h.fetchWhenReady).toHaveBeenCalledWith({ ok: false, reason: 'rebuilding' }, { scope: 'draft' });
  });

  it('P0-1: applyDataPack 在 dims.defaultPresentation 缺省时清空旧 dimDefaultPresentation（不残留脏项）', () => {
    const r1 = applyDataPack(minimalPack('2026-12-12T03:00:00+08:00', true));
    expect(r1.ok).toBe(true);
    expect(dimDefaultPresentation.length).toBe(1);

    const r2 = applyDataPack(minimalPack('2026-12-12T03:05:00+08:00', false));
    expect(r2.ok).toBe(true);
    expect(dimDefaultPresentation.length).toBe(0);
  });

  it('P1/P2-4: publishDashboardData 同步 tablesVersion 后下一次 writeRows 携带新 If-Match，且 401 上报 session_expired', async () => {
    const sentIfMatch: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const u = decodeURIComponent(String(url));
        if (u === '/api/publish/dashboard') {
          return new Response(
            JSON.stringify({
              ok: true,
              targetKind: 'csv',
              targetLabel: '/tmp/dashboard',
              tablesVersion: 'work-after-publish-v9',
              manifest: {
                schemaMode: 'clean',
                publishVersion: 'p9',
                publishedAt: '2026-12-12T04:00:00+08:00',
                operator: 'admin',
                workTablesVersion: 'w9',
                dashboardTablesVersion: 'd9',
                workPriceRows: 10,
                dashboardPriceRows: 8,
                collapsedVersions: 2,
                invalidSkipped: 0,
                trustedUsedCount: 8,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"work-after-publish-v9"' } },
          );
        }
        if (u === '/api/publish/status') {
          return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
        }
        if (u.startsWith('/api/tables/') && u.endsWith('/rows')) {
          const hdrs = (init?.headers ?? {}) as Record<string, string>;
          sentIfMatch.push(hdrs['If-Match'] ?? '');
          return new Response(
            JSON.stringify({ results: [], summary: { update: 1, new: 0, unchanged: 0, error: 0 }, tablesVersion: 'work-v10' }),
            { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"work-v10"' } },
          );
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const pub = await publishDashboardData('auto');
    noteTablesVersion(pub.tablesVersion);
    await writeRows('大促表', [{ 行ID: 'T1', 促销名: '发布后写入' }], [], '验证发布后版本同步');
    expect(sentIfMatch).toEqual(['"work-after-publish-v9"']);

    await expect(fetchDashboardPublishStatus()).rejects.toThrow('登录已失效');
    expect(h.clear).toHaveBeenCalledWith('session_expired');
  });
});
