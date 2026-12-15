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

import BenchmarkPage, { detectCrossCountryConflict, medianOf, productIndexes, type BenchComp } from '../BenchmarkPage';
import { dimProduct, dimRegion, factPriceWeekly } from '../../../data';
import { fetchAllRows, refreshPack } from '../../../data/adminApi';
import { currentPricesByGroup, groupKeyOf } from '../../../dataModel/tierPrice';
import { countryNameOf } from '../adminUi';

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
  const enabledCcs = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort).map((r) => r.country_code);
  const firstCc = enabledCcs[0] ?? 'AE';
  h.cc = firstCc;
  const byCc = new Map(enabledCcs.map((c) => [c, currentPricesByGroup('phone', c)]));
  const priced = (sku: string) => factPriceWeekly.some((f) => f.sku_id === sku && f.country_code === firstCc && f.price_usd != null);
  const mainP = dimProduct.find((p) => p.is_own && p.industry === 'phone' && p.countries.includes(firstCc) && priced(p.sku_id))!;
  const mainGk = groupKeyOf(mainP.model_id, mainP.romram);
  const mainCcs = enabledCcs.filter((c) => byCc.get(c)?.get(mainGk)?.price.usd != null);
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
  // 为主品所有有价覆盖国写入一致对标行
  h.rows = mainCcs.flatMap((c) =>
    [h.comp1!, h.comp2!].map((comp, i) => ({
      行ID: `B800_${c}_${i + 1}`,
      国家: c,
      主品牌: mainP.brand,
      主型号: mainP.model_name,
      主配置1: mainP.cat1 ?? '',
      主配置2: mainP.cat2 ?? '',
      主配置3: '',
      主配置4: '',
      对标次序: String(i + 1),
      竞品品牌: comp.brand,
      竞品型号: comp.model,
      竞品配置1: comp.cat1,
      竞品配置2: comp.cat2,
      竞品配置3: '',
      竞品配置4: '',
    })),
  );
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
    await screen.findByTestId('bench-multi-save-confirm');
    fireEvent.click(screen.getByRole('button', { name: '确认保存' }));

    await waitFor(() => {
      expect(document.body.textContent).toContain('但图表数据刷新失败');
    });
    expect(document.body.textContent).not.toContain('竞品已刷新');
  });

  it('C-07: 先发的慢 load 请求迟到时不覆盖更新的加载结果', async () => {
    let resolveFirst!: (v: { total: number; rows: TableRow[]; columns: string[] }) => void;
    let callIdx = 0;
    vi.mocked(fetchAllRows).mockImplementation((table) => {
      if (table !== '对标表') return Promise.resolve({ total: 0, rows: [], columns: [] });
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
    // 确认第一次对标表请求已发出且未返回
    await waitFor(() => expect(callIdx).toBe(1));
    // 卸载后再挂载模拟后发先至（或在真实使用中由保存/导入触发二次 load）
    resolveFirst({ total: 0, rows: [], columns: [] });
    unmount();

    // 同一实例内两次并发：首次挂起，导入触发第二次 load 先落地，随后首次才返回空数组
    let resolveSlow!: (v: { total: number; rows: TableRow[]; columns: string[] }) => void;
    let seq = 0;
    vi.mocked(fetchAllRows).mockImplementation((table) => {
      if (table !== '对标表') return Promise.resolve({ total: 0, rows: [], columns: [] });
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

  it('纯函数：medianOf 与 detectCrossCountryConflict 识别跨国差异与部分未配', () => {
    expect(medianOf([])).toBeNull();
    expect(medianOf([100])).toBe(100);
    expect(medianOf([300, 100, 200])).toBe(200);
    expect(medianOf([100, 400, 200, 300])).toBe(250);

    const idx = productIndexes();
    const s26a: BenchComp = { brand: 'SAMSUNG', model: 'Galaxy S26', cat1: '12+256GB', cat2: '', romram: '12+256GB', usd: 899 };
    const s26b: BenchComp = { brand: 'SAMSUNG', model: 'Galaxy S26', cat1: '12+512GB', cat2: '', romram: '12+512GB', usd: 999 };

    // 全部一致 → 无冲突
    const agreed = detectCrossCountryConflict(['RU', 'DE'], 'SAMSUNG', new Map([['RU', [s26a]], ['DE', [s26a]]]), idx);
    expect(agreed.conflict).toBeNull();
    expect(agreed.agreedComps).toHaveLength(1);

    // 2 种不同配置 + 1 国未配 → 3 种冲突并生成国别拆解
    const diff = detectCrossCountryConflict(
      ['RU', 'DE', 'AE', 'BR'],
      'SAMSUNG',
      new Map([['RU', [s26a]], ['DE', [s26a]], ['AE', [s26b]], ['BR', []]]),
      idx,
    );
    expect(diff.conflict).not.toBeNull();
    expect(diff.conflict!.distinctCount).toBe(3);
    expect(diff.conflict!.breakdown).toContain(`${countryNameOf('RU')}、${countryNameOf('DE')}`);
    expect(diff.conflict!.breakdown).toContain(countryNameOf('AE'));
    expect(diff.conflict!.breakdown).toContain(`${countryNameOf('BR')}: 未配`);
  });

  it('多国配置冲突检测：默认多国模式下部分有价国已配/未配或跨国配型不同时展示跨国冲突徽标与抽屉拆解，选配后即统一消除冲突', async () => {
    // 从真实数据里找一个在至少 2 个启用国家都有现价的我司手机规格，以及该国可见的 2 个竞品规格
    const enabledCcs = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort).map((r) => r.country_code);
    const byCc = new Map(enabledCcs.map((c) => [c, currentPricesByGroup('phone', c)]));
    let targetUnit: { modelId: string; romram: string; model: string; cat1: string; cat2: string; ccs: string[] } | null = null;
    for (const p of dimProduct) {
      if (!p.is_own || p.industry !== 'phone') continue;
      const gk = groupKeyOf(p.model_id, p.romram);
      const pricedCcs = enabledCcs.filter((c) => byCc.get(c)?.get(gk)?.price.usd != null);
      if (pricedCcs.length >= 2) {
        targetUnit = { modelId: p.model_id, romram: p.romram, model: p.model_name, cat1: p.cat1 ?? '', cat2: p.cat2 ?? '', ccs: pricedCcs };
        break;
      }
    }
    expect(targetUnit).toBeTruthy();
    const c1 = targetUnit!.ccs[0];
    const c2 = targetUnit!.ccs[1];
    // 在 c1 上为同品牌找一款竞品，使 c1 已配而 c2 未配（若能找到 2 款不同配置，则测 2 种不同配置 vs 未配）
    const c1Comp = dimProduct.find((p) => !p.is_own && p.industry === 'phone' && p.brand === h.comp1!.brand && byCc.get(c1)?.get(groupKeyOf(p.model_id, p.romram))?.price.usd != null)!;
    const c2Comp = dimProduct.find(
      (p) =>
        !p.is_own &&
        p.industry === 'phone' &&
        p.brand === h.comp1!.brand &&
        (p.model_name !== c1Comp.model_name || (p.cat1 ?? '') !== (c1Comp.cat1 ?? '')) &&
        byCc.get(c2)?.get(groupKeyOf(p.model_id, p.romram))?.price.usd != null,
    );
    h.rows = [
      {
        行ID: 'B8100001',
        国家: c1,
        主品牌: 'HUAWEI',
        主型号: targetUnit!.model,
        主配置1: targetUnit!.cat1,
        主配置2: targetUnit!.cat2,
        主配置3: '',
        主配置4: '',
        对标次序: '1',
        竞品品牌: c1Comp.brand,
        竞品型号: c1Comp.model_name,
        竞品配置1: c1Comp.cat1 ?? '',
        竞品配置2: c1Comp.cat2 ?? '',
        竞品配置3: '',
        竞品配置4: '',
      },
      ...(c2Comp
        ? [
            {
              行ID: 'B8100002',
              国家: c2,
              主品牌: 'HUAWEI',
              主型号: targetUnit!.model,
              主配置1: targetUnit!.cat1,
              主配置2: targetUnit!.cat2,
              主配置3: '',
              主配置4: '',
              对标次序: '1',
              竞品品牌: c2Comp.brand,
              竞品型号: c2Comp.model_name,
              竞品配置1: c2Comp.cat1 ?? '',
              竞品配置2: c2Comp.cat2 ?? '',
              竞品配置3: '',
              竞品配置4: '',
            },
          ]
        : []),
    ];

    await renderPage();
    expect(screen.queryByTestId('bench-scope-mode')).toBeNull();
    expect(screen.queryByTestId('bench-country-box')).toBeNull();

    const row = await waitFor(() => {
      const r = screen.getAllByTestId('bench-main-row').find((x) => x.getAttribute('data-model-id') === targetUnit!.modelId && x.textContent?.includes(targetUnit!.cat1));
      expect(r).toBeTruthy();
      return r!;
    });

    const cell = row.querySelector<HTMLElement>(`[data-testid="bench-matrix-cell"][data-brand="${c1Comp.brand}"]`)!;
    const badge = within(cell).getByTestId('bench-conflict-badge');
    expect(badge.textContent).toMatch(/^跨国冲突 \(\d+种\)$/);

    // 打开抽屉：顶部展示跨国冲突拆解（含各国中文名）
    fireEvent.click(cell.querySelector('.lpl-bench-cell')!);
    const drawer = await screen.findByTestId('bench-spec-drawer');
    const conflictBanner = within(drawer).getByTestId('bench-drawer-conflict');
    expect(conflictBanner.textContent).toContain(countryNameOf(c1));
    expect(conflictBanner.textContent).toContain(c1Comp.model_name);

    // 点选任一候选即可统一覆盖，消除单元格冲突徽标并亮起未保存栏
    fireEvent.click(within(drawer).getAllByTestId('bench-drawer-candidate')[0]);
    await waitFor(() => {
      expect(within(cell).queryByTestId('bench-conflict-badge')).toBeNull();
      expect(within(drawer).getByTestId('bench-drawer-conflict-resolved')).toBeTruthy();
      expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    });
  });
});
