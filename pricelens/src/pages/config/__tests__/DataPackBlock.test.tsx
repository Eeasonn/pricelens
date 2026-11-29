// ============================================================
// 配置页 · 数据包区块组件级测试（2026-11-29 审计修复）：
// - P1-10：服务模式「还原内置数据」的确认框如实列出将移走的服务器文件与备份目录，
//   成功提示带备份目录（此前两种模式共用「清除本机持久化的导入数据包」，而服务模式下
//   动的是服务器源数据与权威配置表的唯一副本）。
// - P2-35：服务器最近一次重建失败时显示一行如实提示，不吞。
// - P1-4：「当前数据来源」按真实原因区分——服务器数据包 / 等待重新派生超时 / 服务器尚无
//   数据包 / 请求失败 / 数据包无效 / 内置数据（此前一律写「服务器尚无数据包」）。
// localStorage 桩同 BenchmarkConfigBlock.test；服务模式经 serviceMode 模块桩、回落原因经
// serverPackState 叶子模块桩给出（与组件的 import 一致）；antd message 打桩以便断言文案；
// 服务器一律只经 fetch 桩。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const env = { service: false, fallbackReason: null as string | null };
vi.mock('../../../data/serviceMode', () => ({ isServiceMode: () => env.service }));
vi.mock('../../../data/serverPackState', () => ({
  serverPackFallbackReason: () => env.fallbackReason,
  noteServerPackFallback: vi.fn(),
}));

// vi.mock 工厂会被提升到文件顶部，桩要建在工厂内部、再从 'antd' 导入使用
vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  return { ...actual, message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn(() => vi.fn()) } };
});

import { message } from 'antd';
import DataPackBlock from '../DataPackBlock';

const successToasts = (): string[] =>
  (vi.mocked(message.success).mock.calls as unknown as Array<[unknown]>).map(([content]) => String(content));

// 本仓库 vitest jsdom 不带 localStorage：装内存桩（Map 实现）
beforeEach(() => {
  const w = window as unknown as { localStorage?: Storage };
  if (w.localStorage) return;
  const mem = new Map<string, string>();
  const shim: Storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, String(v)),
    removeItem: (k) => void mem.delete(k),
    clear: () => void mem.clear(),
    key: (i) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  };
  Object.defineProperty(w, 'localStorage', { configurable: true, value: shim });
});

const pingOk = (over: Record<string, unknown>): (() => Promise<unknown>) =>
  async () => ({ ok: true, status: 200, json: async () => ({ ok: true, hasPack: true, rebuilding: false, lastRebuildError: null, ...over }) });

const flush = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
};

const sourceLine = (): string => screen.getByText(/当前数据来源/).textContent ?? '';

beforeEach(() => {
  env.service = false;
  env.fallbackReason = null;
  vi.clearAllMocks();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** 确认键：antd Button 会把两个汉字的文案渲染成「还 原」（中间插空格），按正则找；
 *  触发按钮的名字是「还原内置数据」，不会被这个正则命中 */
const confirmReset = (): HTMLButtonElement => screen.getByRole('button', { name: /^还\s*原$/ }) as HTMLButtonElement;

/** 点「还原内置数据」打开确认框 */
const openResetConfirm = async (): Promise<void> => {
  fireEvent.click(screen.getByRole('button', { name: '还原内置数据' }));
  await screen.findByText('还原内置数据？');
};

describe('P1-10：「还原内置数据」确认框与成功提示', () => {
  it('服务模式：确认框如实列出将移走的服务器文件与备份目录，不再只说「本机持久化的导入数据包」', async () => {
    env.service = true;
    render(<DataPackBlock canEdit />);

    await openResetConfirm();
    const text = document.body.textContent ?? '';
    for (const file of ['offers.csv', 'sales.csv', 'config_tables.xlsx', 'last-import.json', 'latest-pack.json']) {
      expect(text, `确认框应列出 ${file}`).toContain(file);
    }
    expect(text).toContain('backup-reset-');
    expect(text).toContain('移'); // 是移进备份目录（可找回），不是直接清除
    expect(text).not.toContain('清除本机持久化的导入数据包');
  });

  it('非服务模式：确认框文案不变（只关浏览器本机数据）', async () => {
    render(<DataPackBlock canEdit />);

    await openResetConfirm();

    expect(document.body.textContent).toContain('将清除本机持久化的导入数据包，刷新后回到出厂内置数据。');
    expect(document.body.textContent).not.toContain('backup-reset-');
  });

  it('服务模式：还原成功提示带服务器返回的备份目录与移走的文件', async () => {
    env.service = true;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => ({
      ok: true, status: 200,
      json: async () => ({ ok: true, backupDir: '/deploy/data/backup-reset-20261129-220000', removed: ['offers.csv', 'config_tables.xlsx'] }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    render(<DataPackBlock canEdit />);
    await openResetConfirm();

    fireEvent.click(screen.getByRole('button', { name: /^还\s*原$/ }));
    await waitFor(() => expect(message.success).toHaveBeenCalled());

    const toast = successToasts()[0]!;
    expect(toast).toContain('/deploy/data/backup-reset-20261129-220000');
    expect(toast).not.toContain('服务器数据已清空');
    // 进入区块会探一拍 /api/ping（P2-35）；按路径只数还原请求
    const resetCalls = fetchMock.mock.calls.filter(([input]) => String(input) === '/api/datapack/reset');
    expect(resetCalls).toHaveLength(1);
    expect(resetCalls[0]![1]?.method).toBe('POST');
  });

  it('服务模式：服务器上没有可移走的文件（backupDir 为空）→ 提示如实，不显示备份目录', async () => {
    env.service = true;
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, backupDir: null, removed: [] }) })));
    render(<DataPackBlock canEdit />);
    await openResetConfirm();

    fireEvent.click(screen.getByRole('button', { name: /^还\s*原$/ }));
    await waitFor(() => expect(message.success).toHaveBeenCalled());

    const toast = successToasts()[0]!;
    expect(toast).toContain('没有可还原');
    expect(toast).not.toContain('null');
  });
});

describe('P1-4：「当前数据来源」按真实原因区分', () => {
  it.each([
    ['rebuilding', '等待服务器数据重新派生超时'],
    ['error', '未能取到服务器数据包'],
    ['invalid', '服务器数据包无效'],
  ])('服务模式回落（%s）：写明真实原因，不再一律写「服务器尚无数据包」', (reason, expected) => {
    env.service = true;
    env.fallbackReason = reason;
    render(<DataPackBlock canEdit />);

    expect(sourceLine()).toContain(expected);
    expect(sourceLine()).not.toContain('服务器尚无数据包');
  });

  it('服务模式、服务器尚无数据包：写「服务器尚无数据包」', () => {
    env.service = true;
    env.fallbackReason = 'none';
    render(<DataPackBlock canEdit />);

    expect(sourceLine()).toContain('服务器尚无数据包');
    expect(sourceLine()).not.toContain('重新派生');
    expect(sourceLine()).not.toContain('服务器数据包（'); // 不是「已装载服务器包」
  });

  it('服务模式、已装载服务器包：写服务器数据包（既有行为，守住）', async () => {
    env.service = true;
    env.fallbackReason = null;
    const { applyDataPack, buildDataPack } = await import('../../../data');
    expect(applyDataPack(buildDataPack()).ok).toBe(true); // 装载服务器包后的真实形态：source = imported
    render(<DataPackBlock canEdit />);

    expect(sourceLine()).toContain('服务器数据包');
    expect(sourceLine()).not.toContain('内置数据');
  });

  it('非服务模式：不出现任何服务器字样（数据来源只写内置 / 本机导入）', () => {
    render(<DataPackBlock canEdit />);

    expect(sourceLine()).toMatch(/内置数据|导入数据包/);
    expect(sourceLine()).not.toContain('服务器');
  });
});

describe('P2-35：服务器重建失败可见', () => {
  it('服务模式、服务器最近一次重建失败 → 显示一行如实提示，带服务器给出的原因', async () => {
    env.service = true;
    vi.stubGlobal('fetch', vi.fn(pingOk({ lastRebuildError: 'ValueError: 原表模式数据包 offers 段为空（至少需要 1 行采集明细）', lastRebuildErrorAt: '2026-11-29T21:54:03.123' })));
    render(<DataPackBlock canEdit />);

    const alert = await screen.findByRole('alert');

    expect(alert.textContent).toContain('数据重建失败');
    expect(alert.textContent).toContain('原表模式数据包 offers 段为空');
  });

  it('服务模式、没有失败的重建 → 不显示错误行', async () => {
    env.service = true;
    vi.stubGlobal('fetch', vi.fn(pingOk({})));
    render(<DataPackBlock canEdit />);
    await flush();

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('非服务模式：不探测服务器、不显示错误行', async () => {
    const fetchMock = vi.fn(pingOk({ lastRebuildError: '不该出现' }));
    vi.stubGlobal('fetch', fetchMock);
    render(<DataPackBlock canEdit />);
    await flush();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
