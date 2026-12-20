// C3 批（2026-12-04 审计余项）管理台取数层回归：
//  · C-31 整表读取的一致性（翻页前后比对快照标识、不一致整体重读、按行ID 去重兜底）；
//  · C-70 静态只读读表路径（loadStaticTables / applyQuery / 经 queryTable 的 queryStatic）。
// 只桩 fetch 与内置静态表的懒加载 chunk。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ clear: vi.fn(), server: true, apply: vi.fn(), baseline: vi.fn() }));
vi.mock('../../../auth/session', () => ({ clearAuthSession: h.clear }));
vi.mock('../../../data/serviceMode', async (orig) => ({
  ...(await orig<typeof import('../../../data/serviceMode')>()),
  isServiceMode: () => h.server,
  setWatchedPackBaseline: h.baseline,
}));

// C-70 refreshPack：数据包应用结果桩成可控的（真包太大，这里只验 refreshPack 自己的分枝）
vi.mock('../../../data', async (orig) => ({
  ...(await orig<typeof import('../../../data')>()),
  applyDataPack: h.apply,
}));

// 内置静态表（gzip + base64 的懒加载 chunk）桩成一份 7000 行的「时间匹配」：用 fflate 真实压缩，走和线上一样的解码路径
vi.mock('../../../data/tables_static_gzip.b64.txt?raw', async () => {
  const fflate = await import('fflate');
  const rows = Array.from({ length: STATIC_ROWS }, (_, i) => [`T${String(i).padStart(7, '0')}`, '2026W48', '']);
  const json = JSON.stringify({ tablesVersion: 'static-test', counts: { 时间匹配: rows.length }, tables: { 时间匹配: { columns: ['行ID', '周', '备注'], rows } } });
  const gz = fflate.gzipSync(new TextEncoder().encode(json));
  let bin = '';
  for (const byte of gz) bin += String.fromCharCode(byte);
  return { default: btoa(bin) };
});

import { AdminApiError, applyQuery, fetchAllRows, loadStaticTables, queryTable, refreshPack, refreshNote, writeRows, type TableRow } from '../../../data/adminApi';

const STATIC_ROWS = 7000;
const jsonRes = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const stamp = (version: string | null, rowsOf: Record<string, number>): Response =>
  jsonRes(200, { tables: Object.entries(rowsOf).map(([name, rows]) => ({ name, rows })), meta: { tablesVersion: version } });

const page = (rows: TableRow[], total: number): Response => jsonRes(200, { total, rows, columns: ['行ID', '名称'] });

const row = (i: number): TableRow => ({ 行ID: `T${String(i).padStart(7, '0')}`, 名称: `行 ${i}` });

const fetchCalls = (): string[] => (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => decodeURIComponent(String(c[0])));
const offsetOf = (url: string): number => Number(new URL(url, 'http://x').searchParams.get('offset') ?? 0);

beforeEach(() => {
  h.clear.mockReset();
  h.apply.mockReset().mockReturnValue({ ok: true, counts: {} });
  h.baseline.mockReset();
  h.server = true;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('C-31 fetchAllRows：整表读取是一次一致的快照', () => {
  it('翻页前后快照一致：返回全部行；请求序列 = 快照 → 各页 → 快照；不替调用方加排序', async () => {
    const all = Array.from({ length: 5002 }, (_, i) => row(i));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = decodeURIComponent(url);
      if (u === '/api/tables') return stamp('abc123', { 时间匹配: 5002 });
      const offset = offsetOf(u);
      return page(all.slice(offset, offset + 5000), all.length);
    }));
    const out = await fetchAllRows('时间匹配');
    expect(out.total).toBe(5002);
    expect(out.rows).toHaveLength(5002);
    expect(out.rows[0]?.['行ID']).toBe('T0000000');
    expect(out.rows[5001]?.['行ID']).toBe('T0005001');
    // 查询串里没有 sort：顺序仍由调用方（或表本身）决定
    expect(fetchCalls()).toEqual([
      '/api/tables',
      '/api/tables/时间匹配?limit=5000',
      '/api/tables/时间匹配?offset=5000&limit=5000',
      '/api/tables',
    ]);
  });

  it('总量未变但分页返回了不同版本时，整批重新读取并保留版本', async () => {
    let round = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = decodeURIComponent(url);
      if (u === '/api/tables') return stamp('stable', { 大促表: 2 });
      const offset = offsetOf(u);
      if (!offset) round += 1;
      const tablesVersion = round === 1 && !offset ? 'old' : 'current';
      return jsonRes(200, { rows: [row(offset)], total: 2, columns: ['行ID'], tablesVersion });
    }));
    const out = await fetchAllRows('大促表');
    expect(round).toBe(2);
    expect(out.rows).toHaveLength(2);
    expect(out.tablesVersion).toBe('current');
  });

  it('调用方指定的排序 / 筛选原样带上', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = decodeURIComponent(url);
      if (u === '/api/tables') return stamp('abc123', { 补采任务: 1 });
      return page([row(1)], 1);
    }));
    await fetchAllRows('补采任务', { filters: { 状态: '待补采' }, sort: '创建时间', desc: true });
    // fetchCalls 已解码：筛选 → 排序 → 降序 → 每页条数
    expect(fetchCalls()[1]).toBe('/api/tables/补采任务?状态=待补采&sort=创建时间&desc=1&limit=5000');
  });

  it('翻页期间数据包版本变了：丢弃这一轮、整体重读，返回重读后的结果', async () => {
    let version = 'v1';
    let extra = 0; // 写入后追加的行数
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = decodeURIComponent(url);
      if (u === '/api/tables') return stamp(version, { 对标表: 5002 + extra });
      const offset = offsetOf(u);
      const all = [...Array.from({ length: 5002 }, (_, i) => row(i)), ...Array.from({ length: extra }, (_, i) => row(5002 + i))];
      const res = page(all.slice(offset, offset + 5000), all.length);
      if (version === 'v1' && offset === 5000) {
        // 第一轮的末页刚交出去，此刻有人写入
        version = 'v2';
        extra = 1;
      }
      return res;
    }));
    const out = await fetchAllRows('对标表');
    expect(out.rows, '返回的是重读那一轮的结果').toHaveLength(5003);
    expect(out.rows[5002]?.['行ID']).toBe('T0005002');
    // 第一轮读到一半版本变了 → 第二轮从第一页重新开始
    expect(fetchCalls()).toEqual([
      '/api/tables', '/api/tables/对标表?limit=5000', '/api/tables/对标表?offset=5000&limit=5000', '/api/tables',
      '/api/tables', '/api/tables/对标表?limit=5000', '/api/tables/对标表?offset=5000&limit=5000', '/api/tables',
    ]);
  });

  it('补采任务不参与数据包版本：行数变了同样触发重读', async () => {
    let count = 3;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (decodeURIComponent(url) === '/api/tables') {
        const r = stamp('same', { 补采任务: count });
        count = 5; // 第一次快照读完就发生写入
        return r;
      }
      return page(Array.from({ length: count }, (_, i) => row(i)), count);
    }));
    const out = await fetchAllRows('补采任务', { filters: { 状态: '待补采' } });
    expect(out.rows).toHaveLength(5);
    // 第一轮：before(3) → 页(5) → after(5) 不一致；第二轮：before(5) → 页(5) → after(5) 一致
    expect(fetchCalls().filter((x) => x === '/api/tables')).toHaveLength(4);
  });

  it('连续三轮都对不上：报错让用户重试，不把撕裂的结果交出去', async () => {
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (decodeURIComponent(url) === '/api/tables') return stamp(`v${n++}`, { 大促表: 1 });
      return page([row(1)], 1);
    }));
    await expect(fetchAllRows('大促表')).rejects.toMatchObject({ message: '读取期间数据有改动，请重试' });
    expect(fetchCalls().filter((x) => x === '/api/tables'), '每轮前后各一次，共三轮').toHaveLength(6);
  });

  it('快照接口读不到（旧服务端 / 5xx）：不做比对，退回普通分页，行照常返回', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (decodeURIComponent(url) === '/api/tables') return jsonRes(500, { error: '开小差' });
      return page([row(1), row(2)], 2);
    }));
    const out = await fetchAllRows('产品树');
    expect(out.rows).toHaveLength(2);
  });

  it('快照接口 401：清会话并抛出，不继续读表', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (decodeURIComponent(url) === '/api/tables' ? jsonRes(401, { error: '未登录' }) : page([row(1)], 1))));
    await expect(fetchAllRows('产品树')).rejects.toMatchObject({ status: 401, message: '登录已失效，请重新登录' });
    expect(h.clear).toHaveBeenCalled();
    expect(fetchCalls()).toHaveLength(1);
  });

  it('分页期间有删除、后面的行前移：同一行在两页里各出现一次时按行ID 去重', async () => {
    const all = Array.from({ length: 5002 }, (_, i) => row(i));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = decodeURIComponent(url);
      if (u === '/api/tables') return stamp('same', { 链接运营表: 5002 });
      const offset = offsetOf(u);
      if (offset === 0) return page(all.slice(0, 5000), all.length);
      // 第二页之前表头少了一行：原第 5000 行前移到第 4999 位，从 offset 5000 起又会被带出来
      const shifted = all.slice(1);
      return page(shifted.slice(offset, offset + 5000), shifted.length);
    }));
    const out = await fetchAllRows('链接运营表');
    const ids = out.rows.map((r) => r['行ID']);
    expect(new Set(ids).size, '不应有重复行').toBe(ids.length);
    expect(ids).toContain('T0005001');
  });
});

describe('C-70 静态只读读表路径（applyQuery / queryStatic / loadStaticTables）', () => {
  const base = { total: 5, columns: ['行ID', '周', '国家编码', '平台', '平台成交价'], rows: [
    { 行ID: 'P1', 周: '2026W47', 国家编码: 'RU', 平台: 'OZON', 平台成交价: '100' },
    { 行ID: 'P2', 周: '2026W48', 国家编码: 'RU', 平台: 'DNS', 平台成交价: '300' },
    { 行ID: 'P3', 周: '2026W48', 国家编码: 'SA', 平台: 'OZON', 平台成交价: '' },
    { 行ID: 'P4', 周: '2026W49', 国家编码: 'SA', 平台: 'NOON', 平台成交价: '50' },
    { 行ID: 'P5', 周: '2026W50', 国家编码: 'RU', 平台: 'OZON', 平台成交价: '200' },
  ] };

  it('applyQuery：空值筛选不生效、不在表里的列不参与过滤（与真实链路同口径）', () => {
    expect(applyQuery(base, { filters: { 国家编码: 'RU', 平台: '' } }).rows.map((r) => r['行ID'])).toEqual(['P1', 'P2', 'P5']);
    expect(applyQuery(base, { filters: { 不存在的列: 'x' } }).total, '不在表里的筛选键被忽略').toBe(5);
    expect(applyQuery(base, { filters: { 国家编码: 'RU', 平台: 'OZON' } }).rows.map((r) => r['行ID'])).toEqual(['P1', 'P5']);
  });

  it('applyQuery：周区间含两端；全文大小写不敏感；排序数字优先、可降序；分页不改 total', () => {
    expect(applyQuery(base, { weekFrom: '2026W48', weekTo: '2026W49' }).rows.map((r) => r['行ID'])).toEqual(['P2', 'P3', 'P4']);
    expect(applyQuery(base, { q: 'noon' }).rows.map((r) => r['行ID'])).toEqual(['P4']);
    expect(applyQuery(base, { sort: '平台成交价' }).rows.map((r) => r['行ID']), '数字在前按数值排，空值在后').toEqual(['P4', 'P1', 'P5', 'P2', 'P3']);
    expect(applyQuery(base, { sort: '平台成交价', desc: true }).rows.map((r) => r['行ID'])).toEqual(['P3', 'P2', 'P5', 'P1', 'P4']);
    expect(applyQuery(base, { sort: '不存在的列' }).total).toBe(5);
    const paged = applyQuery(base, { offset: 1, limit: 2 });
    expect(paged.rows.map((r) => r['行ID'])).toEqual(['P2', 'P3']);
    expect(paged.total, 'total 是筛选后的总数，不受分页影响').toBe(5);
  });

  it('静态模式下：queryTable 默认每页 100 行、空值筛选不生效；fetchAllRows 一次拿全（此前只拿到前 5000 行）；不发网络请求', async () => {
    h.server = false;
    const noFetch = vi.fn(() => Promise.reject(new Error('静态只读版不应发请求')));
    vi.stubGlobal('fetch', noFetch);
    const first = await queryTable('时间匹配');
    expect(first.total).toBe(STATIC_ROWS);
    expect(first.rows).toHaveLength(100);
    expect(first.columns).toEqual(['行ID', '周', '备注']);
    expect((await queryTable('时间匹配', { filters: { 周: '' } })).total, '空值筛选不参与过滤').toBe(STATIC_ROWS);
    expect((await queryTable('时间匹配', { filters: { 周: '2026W49' } })).total).toBe(0);

    const all = await fetchAllRows('时间匹配');
    expect(all.rows, '整表读取不被默认分页截断').toHaveLength(STATIC_ROWS);
    expect(all.rows[STATIC_ROWS - 1]?.['行ID']).toBe(`T${String(STATIC_ROWS - 1).padStart(7, '0')}`);
    // 排序 / 周区间同样作用于全集
    expect((await fetchAllRows('时间匹配', { sort: '行ID', desc: true })).rows[0]?.['行ID']).toBe(`T${String(STATIC_ROWS - 1).padStart(7, '0')}`);
    expect((await fetchAllRows('时间匹配', { weekFrom: '2026W49' })).rows).toHaveLength(0);
    expect(noFetch, '静态只读版不发请求').not.toHaveBeenCalled();
  });

  it('loadStaticTables：解出内置表并缓存（两次调用拿到同一份）', async () => {
    const a = await loadStaticTables();
    const b = await loadStaticTables();
    expect(a).toBe(b);
    expect(a.tablesVersion).toBe('static-test');
    expect(a.tables['时间匹配']?.rows).toHaveLength(STATIC_ROWS);
  });

  it('静态模式下内置包里没有的表：返回空结果而不是报错', async () => {
    h.server = false;
    expect(await queryTable('大促表')).toEqual({ total: 0, rows: [], columns: [] });
  });
});

describe('C-70 refreshPack：真实实现的各条分枝（此前所有页面用例都把它桩成恒成功）', () => {
  const stubPack = (fn: () => Promise<Response>): void => {
    vi.stubGlobal('fetch', vi.fn(fn));
  };

  it('401：清会话并如实返回「登录已失效」', async () => {
    stubPack(async () => jsonRes(401, { error: '未登录' }));
    expect(await refreshPack()).toEqual({ ok: false, reason: '登录已失效，请重新登录' });
    expect(h.clear).toHaveBeenCalledTimes(1);
  });

  it('接口 5xx：带出状态码，不清会话', async () => {
    stubPack(async () => jsonRes(500, { error: 'x' }));
    expect(await refreshPack()).toEqual({ ok: false, reason: '数据包接口返回 500' });
    expect(h.clear).not.toHaveBeenCalled();
  });

  it('取回的包校验没过：不当作刷新成功', async () => {
    h.apply.mockReturnValue({ ok: false, error: 'dims 不全' });
    stubPack(async () => jsonRes(200, { generatedAt: '2026-12-04T01:00:00+08:00' }));
    expect(await refreshPack()).toEqual({ ok: false, reason: '数据包校验未通过' });
    expect(h.baseline).not.toHaveBeenCalled();
  });

  it('成功：应用数据包并同步看门狗基线；提示尾句写「已刷新」', async () => {
    stubPack(async () => jsonRes(200, { generatedAt: '2026-12-04T01:00:00+08:00' }));
    const r = await refreshPack();
    expect(r).toEqual({ ok: true, reason: null });
    expect(h.apply).toHaveBeenCalledTimes(1);
    expect(h.baseline).toHaveBeenCalledWith('2026-12-04T01:00:00+08:00');
    expect(refreshNote(r)).toBe('；价格走势已刷新');
  });

  it('网络不通 / 静态只读版：如实返回失败原因，提示尾句写「刷新失败」', async () => {
    stubPack(async () => {
      throw new TypeError('Failed to fetch');
    });
    const r = await refreshPack();
    expect(r).toEqual({ ok: false, reason: '无法连接服务器' });
    expect(refreshNote(r)).toBe('；但图表数据刷新失败，请稍后刷新页面');
    h.server = false;
    expect(await refreshPack()).toEqual({ ok: false, reason: '静态只读版没有实时数据包' });
  });
});

describe('Batch 3 · HTTP 409 版本冲突不覆盖本地已知版本', () => {
  it('收到 409 version_conflict（带 ETag 与 currentVersion）后，再次 writeRows 仍沿用原已知版本而不自动越权覆盖', async () => {
    const sentIfMatch: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const u = decodeURIComponent(String(url));
        if (u.startsWith('/api/tables/')) {
          const hdrs = (init?.headers ?? {}) as Record<string, string>;
          if (u.endsWith('/rows')) {
            sentIfMatch.push(hdrs['If-Match'] ?? '');
            return new Response(JSON.stringify({ error: 'conflict', code: 'version_conflict', currentVersion: 'ver-new-99' }), {
              status: 409,
              headers: { 'Content-Type': 'application/json', ETag: '"ver-new-99"' },
            });
          }
          return new Response(JSON.stringify({ total: 1, rows: [row(1)], columns: ['行ID', '名称'] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', ETag: '"ver-old-1"' },
          });
        }
        return stamp('ver-old-1', { 大促表: 1 });
      }),
    );

    await queryTable('大促表');
    await expect(writeRows('大促表', [{ 行ID: 'T1', 促销名: 'A' }], [], '首次提交')).rejects.toMatchObject({ status: 409, code: 'version_conflict' });
    await expect(writeRows('大促表', [{ 行ID: 'T1', 促销名: 'A' }], [], '盲目重试')).rejects.toMatchObject({ status: 409 });
    expect(sentIfMatch).toEqual(['"ver-old-1"', '"ver-old-1"']);
  });

  it('P0-1: meta.tablesVersion 与 packVersion（9表包哈希）不再覆盖 ETag（11表哈希）', async () => {
    const sentIfMatch: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const u = decodeURIComponent(String(url));
        if (u === '/api/tables') {
          return new Response(
            JSON.stringify({ tables: [{ name: '大促表', rows: 1 }], meta: { tablesVersion: 'pack9-hash' }, tablesVersion: 'tables11-hash' }),
            { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"tables11-hash"' } },
          );
        }
        if (u.endsWith('/rows')) {
          const hdrs = (init?.headers ?? {}) as Record<string, string>;
          sentIfMatch.push(hdrs['If-Match'] ?? '');
          return new Response(
            JSON.stringify({ results: [], summary: { update: 1, new: 0, unchanged: 0, error: 0 }, packVersion: 'pack9-hash', tablesVersion: 'tables11-next' }),
            { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"tables11-next"' } },
          );
        }
        return page([row(1)], 1);
      }),
    );

    await fetchAllRows('大促表');
    await writeRows('大促表', [{ 行ID: 'T1', 促销名: 'A' }], [], '首次提交');
    await writeRows('大促表', [{ 行ID: 'T1', 促销名: 'B' }], [], '二次提交');
    expect(sentIfMatch).toEqual(['"tables11-hash"', '"tables11-next"']);
  });
});
