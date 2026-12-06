// @vitest-environment jsdom
// Batch 3 管理台缺陷修复回归测试（useDraftRows / ProductTreePage / PromoPage / AnalyticsPage / UsersPage）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { AnalyticsSummary, WriteResult } from '../../../data/adminApi';
import { startAuthSession } from '../../../auth/session';

const h = vi.hoisted(() => ({
  writeImpl: vi.fn(),
}));

vi.mock('../../../data/serviceMode', async (orig) => ({
  ...(await orig<typeof import('../../../data/serviceMode')>()),
  isServiceMode: () => true,
}));

vi.mock('../../../data/adminApi', async (orig) => {
  const actual = await orig<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    writeRows: (...args: unknown[]) => h.writeImpl(...args),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    fetchAllRows: vi.fn(async (table: string) => {
      if (table === '链接运营表' || table === '产品树' || table === '大促表') {
        return { total: 0, rows: [], columns: [] };
      }
      return { total: 0, rows: [], columns: [] };
    }),
    fetchAnalyticsSummary: vi.fn(async (): Promise<AnalyticsSummary> => ({
      days: 7,
      totals: {
        totalViews: 5,
        uniqueUsers: 2,
        uniqueIps: 1,
        todayViews: 2,
        todayUsers: 1,
        activeUsers7d: 2,
        totalLogins: 2,
        failedLogins: 0,
        totalExports: 1,
      },
      daily: [{ date: '2026-12-06', views: 5, uniqueUsers: 2, logins: 2, exports: 1 }],
      byUser: [],
      byPage: [],
      byCountry: [],
      recent: [
        {
          ts: '2026-12-06T12:00:00',
          type: 'import',
          user: 'admin',
          role: 'admin',
          ip: '127.0.0.1',
          page: 'config',
          country: 'AE',
          detail: '导入 价格主表（upsert，12 行）',
        },
      ],
    })),
    fetchServerInfo: vi.fn(async () => null),
    listUsers: vi.fn(async () => [
      { username: 'admin', displayName: '管理员', role: 'admin', disabled: false, createdAt: '2026-12-01', lastLoginAt: null },
      { username: 'op1', displayName: '运营1', role: 'operator', disabled: false, createdAt: '2026-12-01', lastLoginAt: null },
    ]),
  };
});

import { rowsToCsv, type TableRow } from '../../../data/adminApi';
import { staleCompsOf } from '../BenchmarkPage';
import { useDraftRows } from '../useDraftRows';
import ProductTreePage from '../ProductTreePage';
import PromoPage from '../PromoPage';
import AnalyticsPage from '../AnalyticsPage';
import UsersPage from '../UsersPage';
import { dimProduct, dimRegion } from '../../../data';

Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  writable: true,
  value: vi.fn((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

beforeEach(() => {
  vi.clearAllMocks();
  startAuthSession(Date.now(), { user: 'admin', role: 'admin' });
});

afterEach(() => cleanup());

describe('Batch 3 · 管理台综合回归', () => {
  it('useDraftRows: 在途写入期间保留未提交的并行编辑，并为新增行回填服务端分配的 行ID', async () => {
    let resolveWrite!: (v: WriteResult) => void;
    h.writeImpl.mockImplementationOnce(
      () =>
        new Promise<WriteResult>((res) => {
          resolveWrite = res;
        }),
    );

    const { result } = renderHook(() => useDraftRows('大促表'));
    act(() => {
      result.current.setBase([{ 行ID: 'H0000001', 促销名: '旧名' }]);
      result.current.add({ 促销名: '新档期' });
    });
    const newTmpKey = result.current.rows.find((r) => (r['促销名'] ?? '') === '新档期')!;
    expect(newTmpKey['行ID']).toBe('');

    let savePromise!: Promise<{ ok: boolean }>;
    act(() => {
      savePromise = result.current.save('保存并发测试');
    });

    // 写入仍在途时，用户又改了一行原有记录
    act(() => {
      result.current.edit('H0000001', { 促销名: '在途新编辑' });
    });

    await act(async () => {
      resolveWrite({
        results: [{ line: 1, rowId: 'H0009999', status: 'new', reasons: [], suggestions: [] }],
        summary: { update: 0, new: 1, unchanged: 0, error: 0 },
        backupId: 'BK-99',
      });
      await savePromise;
    });

    // 新增行回填 H0009999 且不再脏；在途新编辑仍保留在 dirtyKeys 里！
    expect(result.current.dirtyKeys.has('H0000001')).toBe(true);
    expect(result.current.count).toBe(1);
    const created = result.current.rows.find((r) => r['行ID'] === 'H0009999');
    expect(created?.['促销名']).toBe('新档期');
  });

  it('ProductTreePage: 新增产品弹窗的查重用中文产业名比对 dimProduct，且同配置不同写法会拦截', async () => {
    const sample = dimProduct.find((p) => p.industry === 'phone' && p.model_name);
    expect(sample).toBeTruthy();
    render(
      <AntdApp>
        <ProductTreePage />
      </AntdApp>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /新增产品/ }));
    const dialog = await screen.findByRole('dialog');
    const inputs = dialog.querySelectorAll('input');
    // 品牌 & 型号输入（保留相同 cat1/cat2）
    fireEvent.change(within(dialog).getByPlaceholderText('品牌'), { target: { value: sample!.brand.toLowerCase() } });
    fireEvent.change(within(dialog).getByPlaceholderText('型号'), { target: { value: `${sample!.model_name} ` } });
    if (sample!.cat1) {
      fireEvent.change(within(dialog).getByPlaceholderText('如 12+512GB'), { target: { value: sample!.cat1 } });
    }
    if (sample!.cat2) {
      fireEvent.change(within(dialog).getByPlaceholderText('如 46mm / Pro'), { target: { value: sample!.cat2 } });
    }
    expect(inputs.length).toBeGreaterThan(0);
    fireEvent.click(within(dialog).getByRole('button', { name: '保存并刷新' }));
    await waitFor(() => expect(document.body.textContent).toContain('产品树里已有'));
    expect(h.writeImpl).not.toHaveBeenCalled();
  });

  it('PromoPage: 按地区部批量全选只勾选启用国家，不勾选已停用国家', async () => {
    const disabledReg = dimRegion.find((r) => !r.enabled);
    if (disabledReg) {
      render(
        <AntdApp>
          <PromoPage canEdit />
        </AntdApp>,
      );
      fireEvent.click(await screen.findByRole('button', { name: /按节日批量配/ }));
      const drawer = await screen.findByRole('dialog');
      const regionBtn = within(drawer).getAllByRole('button', { name: '+ 选中整地区部' });
      for (const b of regionBtn) fireEvent.click(b);
      const disabledBtn = within(drawer).getByText(disabledReg.country_name).closest('button')!;
      expect(disabledBtn.getAttribute('aria-pressed')).toBe('false');
    } else {
      expect(true).toBe(true);
    }
  });

  it('AnalyticsPage: 支持显示与筛选「数据导入」事件类型', async () => {
    render(
      <AntdApp>
        <AnalyticsPage />
      </AntdApp>,
    );
    expect(await screen.findByText('导入 价格主表（upsert，12 行）')).toBeTruthy();
    const tags = screen.getAllByText('数据导入');
    expect(tags.length).toBeGreaterThanOrEqual(2);
  });

  it('UsersPage: 当前登录账号的「重置密码」按钮处于禁用态防止误踢自己下线', async () => {
    render(
      <AntdApp>
        <UsersPage />
      </AntdApp>,
    );
    await screen.findByText('运营1');
    const resetBtns = screen.getAllByRole('button', { name: /重置密码/ }) as HTMLButtonElement[];
    expect(resetBtns[0].disabled).toBe(true);
    expect(resetBtns[1].disabled).toBe(false);
  });

  it('rowsToCsv excelSafe 选项中和公式前缀并保留有效负数', async () => {
    const blob = rowsToCsv(['型号', '折扣率'], [{ 型号: '=CMD|x', 折扣率: '-0.15' }], { excelSafe: true });
    const txt = await blob.text();
    expect(txt).toContain("'=CMD|x");
    expect(txt).toContain('-0.15');
    expect(txt).not.toContain("'-0.15");
  });

  it('BenchmarkPage.staleCompsOf 识别服务端「没有匹配的价格行」提示并解锁一键清理', () => {
    const out = staleCompsOf(
      [{ line: 1, rowId: '', status: 'error', reasons: ['竞品侧（SA+APPLE+iPhone 9+128GB）在主表没有匹配的价格行'], suggestions: [] }],
      [{ 主品牌: 'HUAWEI', 主型号: 'Pura 80', 主配置1: '12+512GB', 主配置2: '', 竞品品牌: 'APPLE', 竞品型号: 'iPhone 9', 竞品配置1: '128GB', 竞品配置2: '' } as TableRow],
      [{ unitKey: 'u1', model: 'Pura 80', group: { cat1: '12+512GB', cat2: '' } }],
    );
    expect(out).toHaveLength(1);
    expect(out[0].unitKey).toBe('u1');
  });
});
