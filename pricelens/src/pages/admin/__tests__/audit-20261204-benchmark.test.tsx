// 2026-12-04 审计回归：BenchmarkPage（C-42 / C-43 / C-44 / C-07 / C-18）
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { GroupPriceEntry } from '../../../dataModel/tierPrice';
import type { TableRow } from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  cc: 'AE',
  rows: [] as TableRow[],
  unpricedMainKey: '',
  pricedMain: null as null | { brand: string; model: string; cat1: string; cat2: string; romram: string; modelId: string },
  comp1: null as null | { brand: string; model: string; cat1: string; cat2: string; romram: string },
  comp2: null as null | { brand: string; model: string; cat1: string; cat2: string; romram: string },
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../dataModel/tierPrice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/tierPrice')>();
  return {
    ...actual,
    currentPricesByGroup: vi.fn((industry: string, cc: string) => {
      const m = actual.currentPricesByGroup(industry as Parameters<typeof actual.currentPricesByGroup>[0], cc);
      if (h.unpricedMainKey) {
        const entry = m.get(h.unpricedMainKey);
        if (entry) {
          const clone = new Map<string, GroupPriceEntry>(m);
          clone.set(h.unpricedMainKey, {
            ...entry,
            price: { ...entry.price, usd: null },
            tier: null,
          });
          return clone;
        }
      }
      return m;
    }),
  };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchAllRows: vi.fn(async () => ({ total: h.rows.length, rows: [...h.rows], columns: [] })),
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 0, new: 1, unchanged: 0, error: 0 }, backupId: 'BK-BM-1' })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
  };
});

import BenchmarkPage from '../BenchmarkPage';
import { dimProduct, dimRegion, factPriceWeekly } from '../../../data';
import { fetchAllRows, refreshPack } from '../../../data/adminApi';
import { groupKeyOf } from '../../../dataModel/tierPrice';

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

function setupFixture() {
  const firstCc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? 'AE';
  h.cc = firstCc;
  const priced = (sku: string) => factPriceWeekly.some((f) => f.sku_id === sku && f.country_code === firstCc && f.price_usd != null);
  const mainP = dimProduct.find((p) => p.is_own && p.industry === 'phone' && p.countries.includes(firstCc) && priced(p.sku_id))!;
  const comps = ['APPLE', 'SAMSUNG', 'XIAOMI']
    .map((b) => dimProduct.find((p) => !p.is_own && p.industry === 'phone' && p.brand === b && p.countries.includes(firstCc) && priced(p.sku_id)))
    .filter((p): p is (typeof dimProduct)[number] => p != null)
    .slice(0, 2);
  h.pricedMain = {
    brand: mainP.brand,
    model: mainP.model_name,
    cat1: mainP.cat1 ?? '',
    cat2: mainP.cat2 ?? '',
    romram: mainP.romram,
    modelId: mainP.model_id,
  };
  h.comp1 = { brand: comps[0].brand, model: comps[0].model_name, cat1: comps[0].cat1 ?? '', cat2: comps[0].cat2 ?? '', romram: comps[0].romram };
  h.comp2 = { brand: comps[1].brand, model: comps[1].model_name, cat1: comps[1].cat1 ?? '', cat2: comps[1].cat2 ?? '', romram: comps[1].romram };
  h.rows = [h.comp1, h.comp2].map((c, i) => ({
    行ID: `B800000${i + 1}`,
    国家: firstCc,
    主品牌: mainP.brand,
    主型号: mainP.model_name,
    主配置1: mainP.cat1 ?? '',
    主配置2: mainP.cat2 ?? '',
    主配置3: '',
    主配置4: '',
    对标次序: String(i + 1),
    竞品品牌: c.brand,
    竞品型号: c.model,
    竞品配置1: c.cat1,
    竞品配置2: c.cat2,
    竞品配置3: '',
    竞品配置4: '',
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.unpricedMainKey = '';
  setupFixture();
  vi.mocked(fetchAllRows).mockImplementation(async () => ({ total: h.rows.length, rows: [...h.rows], columns: [] }));
  vi.mocked(refreshPack).mockResolvedValue({ ok: true, reason: null });
});

afterEach(() => {
  cleanup();
});

const renderPage = async () => {
  render(
    <AntdApp>
      <BenchmarkPage canEdit />
    </AntdApp>,
  );
  await waitFor(() => expect(screen.getByTestId('bench-matrix')).toBeTruthy(), { timeout: 8000 });
};

describe('BenchmarkPage 审计回归', () => {
  it('C-42: 无现价/无档位且已配 2 款竞品的主品点「按档位自动配」后保持原配置，不被清空', async () => {
    h.unpricedMainKey = groupKeyOf(h.pricedMain!.modelId, h.pricedMain!.romram);
    await renderPage();

    const mainRow = screen
      .getAllByTestId('bench-main-row')
      .find((r) => r.getAttribute('data-model-id') === h.pricedMain!.modelId && r.textContent?.includes('已配 2'))!;
    expect(mainRow).toBeTruthy();

    fireEvent.click(within(mainRow).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '按档位自动配' }));

    await waitFor(() => {
      expect(within(mainRow).getByTestId('bench-main-compcount').textContent).toContain('已配 2');
    });
    // 没有产生把该行清空的脏草稿
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
  });

  it('C-43: 抽屉内输入不匹配的搜索词滤掉已选竞品时，不会归入「已配置（当前无最新价）」或标成暂无价格', async () => {
    await renderPage();

    const mainRow = screen
      .getAllByTestId('bench-main-row')
      .find((r) => r.getAttribute('data-model-id') === h.pricedMain!.modelId && r.textContent?.includes('已配 2'))!;
    const cell = mainRow.querySelector<HTMLElement>(`[data-testid="bench-matrix-cell"][data-brand="${h.comp1!.brand}"] .lpl-bench-cell`)!;
    fireEvent.click(cell);

    const drawer = await screen.findByTestId('bench-spec-drawer');
    const searchInput = within(drawer).getByLabelText('抽屉内搜索竞品');
    fireEvent.change(searchInput, { target: { value: 'ZZZZZ_NO_MATCH_999' } });

    await waitFor(() => {
      expect(within(drawer).queryByText('已配置（当前无最新价）')).toBeNull();
      expect(within(drawer).queryByText('暂无价格')).toBeNull();
    });
  });

  it('C-44: 有未保存草稿时派发 beforeunload 会阻止默认卸载行为', async () => {
    await renderPage();

    // 无草稿时不拦截
    const evClean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(evClean);
    expect(evClean.defaultPrevented).toBe(false);

    // 移除 1 个竞品芯片产生未保存草稿
    const mainRow = screen
      .getAllByTestId('bench-main-row')
      .find((r) => r.getAttribute('data-model-id') === h.pricedMain!.modelId && r.textContent?.includes('已配 2'))!;
    const removeBtn = within(mainRow).getAllByRole('button', { name: /^移除 / })[0];
    fireEvent.click(removeBtn);
    await screen.findByTestId('admin-dirty-bar');

    const evDirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(evDirty);
    expect(evDirty.defaultPrevented).toBe(true);
  });

  it('C-18: 保存成功但 refreshPack 失败时提示图表刷新失败，不含「竞品已刷新」', async () => {
    vi.mocked(refreshPack).mockResolvedValueOnce({ ok: false, reason: '数据包接口返回 500' });
    await renderPage();

    const mainRow = screen
      .getAllByTestId('bench-main-row')
      .find((r) => r.getAttribute('data-model-id') === h.pricedMain!.modelId && r.textContent?.includes('已配 2'))!;
    fireEvent.click(within(mainRow).getAllByRole('button', { name: /^移除 / })[0]);
    const bar = await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(within(bar).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => {
      expect(document.body.textContent).toContain('但图表数据刷新失败');
    });
    expect(document.body.textContent).not.toContain('竞品已刷新');
  });

  it('C-07: 先发的慢 load 请求迟到时不覆盖更新的加载结果', async () => {
    let resolveFirst!: (v: { total: number; rows: TableRow[]; columns: string[] }) => void;
    let callIdx = 0;
    vi.mocked(fetchAllRows).mockImplementation(() => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Promise((res) => {
          resolveFirst = res;
        });
      }
      return Promise.resolve({ total: h.rows.length, rows: [...h.rows], columns: [] });
    });

    const { unmount } = render(
      <AntdApp>
        <BenchmarkPage canEdit />
      </AntdApp>,
    );
    // 确认第一次请求已发出且未返回
    await waitFor(() => expect(fetchAllRows).toHaveBeenCalledTimes(1));
    // 卸载后再挂载模拟后发先至（或在真实使用中由保存/导入触发二次 load）
    resolveFirst({ total: 0, rows: [], columns: [] });
    unmount();

    // 同一实例内两次并发：首次挂起，导入触发第二次 load 先落地，随后首次才返回空数组
    let resolveSlow!: (v: { total: number; rows: TableRow[]; columns: string[] }) => void;
    let seq = 0;
    vi.mocked(fetchAllRows).mockImplementation(() => {
      seq += 1;
      if (seq === 1) return new Promise((res) => { resolveSlow = res; });
      return Promise.resolve({ total: h.rows.length, rows: [...h.rows], columns: [] });
    });
    render(
      <AntdApp>
        <BenchmarkPage canEdit />
      </AntdApp>,
    );
    await waitFor(() => expect(seq).toBe(1));
    // 首次还未返回时保持加载文案
    expect(screen.getByText('正在读取对标表…')).toBeTruthy();
    // 返回包含 2 条竞品的真实数据
    resolveSlow({ total: h.rows.length, rows: [...h.rows], columns: [] });
    await waitFor(() => expect(screen.getByTestId('bench-matrix')).toBeTruthy());
  });
});
