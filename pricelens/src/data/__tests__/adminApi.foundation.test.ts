// @vitest-environment jsdom
// 2026-12-04 审计修复 · 管理台取数层公共件（C-05 / C-17 / C-18）：
// · apiErrorText：写入被拒时把服务端逐行原因带出来；
// · downloadExport：导出走 fetch（带登录态），失败提示且页面不离开，成功才触发下载；
// · refreshPack：返回 { ok, reason }，401 清会话——调用方据此决定提示「已刷新」还是「刷新失败」。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ clear: vi.fn(), baseline: vi.fn(), server: true, apply: vi.fn() }));
vi.mock('../../auth/session', () => ({ clearAuthSession: h.clear }));
// 超时与请求件（fetchWithTimeout / isAbortError，E-34）用真实现，只换掉模式开关与基线同步
vi.mock('../serviceMode', async (orig) => ({
  ...(await orig<typeof import('../serviceMode')>()),
  isServiceMode: () => h.server,
  setWatchedPackBaseline: h.baseline,
}));
vi.mock('../index', async (orig) => ({ ...(await orig<typeof import('../index')>()), applyDataPack: h.apply }));

import { AdminApiError, apiErrorText, downloadExport, refreshPack, refreshNote, type RowResult } from '../adminApi';

const rr = (line: number | null, rowId: string, reasons: string[], status: RowResult['status'] = 'error'): RowResult => ({
  line, rowId, status, reasons, suggestions: [],
});
const jsonRes = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

let clicked: { href: string; download: string }[];
let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;

beforeEach(() => {
  h.clear.mockReset();
  h.baseline.mockReset();
  h.server = true;
  clicked = [];
  // jsdom 没有 Object URL：手工桩（可写、可配置，afterEach 里恢复）
  createObjectURL = vi.fn(() => 'blob:mock');
  revokeObjectURL = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true, writable: true });
  Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true, writable: true });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ href: this.href, download: this.download });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('apiErrorText · 写入被拒带出逐行原因（C-05）', () => {
  it('有逐行结果：句子后面列出「行ID（第 N 行）：原因」', () => {
    const e = new AdminApiError(400, '有不通过的行，整批未入库', [
      rr(12, 'P0001234', ['行键与表内 P0000999 重复']),
      rr(null, 'P0001235', ['必填列「平台」为空', '价格不是数字']),
      rr(3, 'P0000001', [], 'update'),
    ]);
    expect(apiErrorText(e)).toBe('有不通过的行，整批未入库：P0001234（第 12 行）：行键与表内 P0000999 重复；P0001235（第 ? 行）：必填列「平台」为空；价格不是数字');
  });

  it('超过上限只列前几条并写明还有多少行；没有逐行结果 / 普通错误原样返回', () => {
    const e = new AdminApiError(400, '有不通过的行，整批未入库', [rr(1, 'A', ['x']), rr(2, 'B', ['y']), rr(3, 'C', ['z'])]);
    expect(apiErrorText(e, 2)).toBe('有不通过的行，整批未入库：A（第 1 行）：x；B（第 2 行）：y；另有 1 行未通过');
    expect(apiErrorText(new AdminApiError(403, '仅系统管理员可访问该功能'))).toBe('仅系统管理员可访问该功能');
    expect(apiErrorText(new Error('网络断了'))).toBe('网络断了');
    expect(apiErrorText('字符串错误')).toBe('字符串错误');
  });
});

describe('downloadExport · 导出不再直接跳接口地址（C-17）', () => {
  it('成功：用 blob 触发下载，文件名取响应头（RFC 5987 的 UTF-8 文件名）', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response('a,b\r\n1,2', { status: 200, headers: { 'Content-Type': 'text/csv', 'Content-Disposition': "attachment; filename=\"table.csv\"; filename*=UTF-8''%E4%BB%B7%E6%A0%BC.csv" } }),
    ));
    vi.useFakeTimers();
    const name = await downloadExport('/api/tables/价格主表/export?format=csv', '兜底.csv');
    expect(name).toBe('价格.csv');
    expect(fetch).toHaveBeenCalledWith('/api/tables/价格主表/export?format=csv', expect.objectContaining({ credentials: 'same-origin' }));
    expect(clicked).toEqual([{ href: 'blob:mock', download: '价格.csv' }]);
    vi.advanceTimersByTime(1000); // Object URL 在下载触发 1 秒后释放
    vi.useRealTimers();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock');
  });

  it('响应头只有占位文件名 → 用调用方给的文件名', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response('x', { status: 200, headers: { 'Content-Disposition': 'attachment; filename="table.xlsx"' } }),
    ));
    expect(await downloadExport('/api/x', '价差.xlsx')).toBe('价差.xlsx');
    expect(clicked[0].download).toBe('价差.xlsx');
  });

  it('会话失效（401）：清会话、抛「登录已失效」，不下载、页面不离开', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonRes(401, { error: '未登录或会话已失效' })));
    await expect(downloadExport('/api/x')).rejects.toMatchObject({ status: 401, message: '未登录或会话已失效' });
    expect(h.clear).toHaveBeenCalledTimes(1);
    expect(clicked).toEqual([]);
  });

  it('服务端 5xx / 断网：抛带原因的错误，不产生下载', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonRes(500, { error: '导出时数据库忙' })));
    await expect(downloadExport('/api/x')).rejects.toThrow('导出时数据库忙');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(downloadExport('/api/x')).rejects.toThrow('无法连接服务器');
    expect(clicked).toEqual([]);
  });
});

describe('refreshPack · 结果可判定（C-18）', () => {
  it('成功：应用数据包 + 同步看门狗基线', async () => {
    h.apply.mockReturnValue({ ok: true });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonRes(200, { generatedAt: '2026-12-04T00:00:00.000Z' })));
    expect(await refreshPack()).toEqual({ ok: true, reason: null });
    expect(h.baseline).toHaveBeenCalledWith('2026-12-04T00:00:00.000Z');
  });

  it('失败：返回原因而不是假装成功；401 清会话；数据包校验不过也算失败', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonRes(500, { error: 'boom' })));
    expect(await refreshPack()).toEqual({ ok: false, reason: '数据包接口返回 500' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonRes(401, { error: 'x' })));
    expect(await refreshPack()).toEqual({ ok: false, reason: '登录已失效，请重新登录' });
    expect(h.clear).toHaveBeenCalledTimes(1);
    h.apply.mockReturnValue({ ok: false });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonRes(200, { generatedAt: 'x' })));
    expect(await refreshPack()).toEqual({ ok: false, reason: '数据包校验未通过' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(await refreshPack()).toEqual({ ok: false, reason: '无法连接服务器' });
    h.server = false;
    expect((await refreshPack()).ok).toBe(false);
  });

  it('refreshNote：提示尾句随结果变化', () => {
    expect(refreshNote({ ok: true, reason: null })).toBe('；价格走势已刷新');
    expect(refreshNote({ ok: false, reason: 'x' })).toBe('；但图表数据刷新失败，请稍后刷新页面');
  });
});
