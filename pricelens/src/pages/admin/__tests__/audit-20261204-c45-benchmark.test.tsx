// @vitest-environment jsdom
// 2026-12-04 审计回归：BenchmarkPage 的 C-45 / C-46（主控接手 C 批余项后补）
//  · C-45：近价补齐的计数不在 setEdits 的 updater 里累加（StrictMode 下数字翻倍）；
//          保存只清掉这次保存过的规格、保存后的重读不出「正在读取」；
//          保存被拒且原因是竞品侧没有价格行 → 报错条上一键移除重存；
//          模板：同名覆盖 / 满员挤出提前提示、写不进存储不报成功、读取时做结构校验；
//          「仅导出当前筛选」带上页面的 系列 / 配对状态 / 搜索。
//  · C-46：抽屉候选行整行是 label、芯片上的「移除」不再触发外层格子。
import { StrictMode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { ProductSelection } from '../../../state/filtersTypes';
import type { TableRow } from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  rows: [] as TableRow[],
  enabledCcs: [] as string[],
  mainCcs: [] as string[],
  mainSel: null as null | ProductSelection,
  compSels: [] as ProductSelection[],
  compInfo: [] as { brand: string; model: string; cat1: string; cat2: string }[],
  xlsxCalls: [] as unknown[][],
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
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

vi.mock('../../../dataModel/xlsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/xlsx')>();
  return { ...actual, downloadXlsx: vi.fn((...args: unknown[]) => void h.xlsxCalls.push(args)) };
});

import BenchmarkPage, { BENCH_TPL_KEY, BENCH_TPL_MAX, benchTplScopeKey, compKeyOf, medianOf, readBenchTemplates, staleCompsOf, writeBenchTemplates } from '../BenchmarkPage';
import { dimProduct, dimRegion, factPriceWeekly } from '../../../data';
import { AdminApiError, writeRows } from '../../../data/adminApi';
import { currentPricesByGroup, groupKeyOf } from '../../../dataModel/tierPrice';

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

// 本机 Node 26 起 window.localStorage 是 Node 自带的实验性访问器（没配 --localstorage-file 时取出来是 undefined），
// jsdom 的那份没有挂到全局——测试里要用存储的套件自己装一份内存实现（见记忆「CI Node22 下 jsdom storage」）。
const memStore = new Map<string, string>();
const memStorage = {
  get length(): number {
    return memStore.size;
  },
  clear: (): void => {
    memStore.clear();
  },
  getItem: (k: string): string | null => memStore.get(String(k)) ?? null,
  key: (i: number): string | null => [...memStore.keys()][i] ?? null,
  removeItem: (k: string): void => {
    memStore.delete(String(k));
  },
  setItem: (k: string, v: string): void => {
    memStore.set(String(k), String(v));
  },
};
let origStorageDesc: PropertyDescriptor | undefined;
beforeAll(() => {
  origStorageDesc = Object.getOwnPropertyDescriptor(window, 'localStorage');
  Object.defineProperty(window, 'localStorage', { configurable: true, enumerable: true, get: () => memStorage });
});
afterAll(() => {
  if (origStorageDesc) Object.defineProperty(window, 'localStorage', origStorageDesc);
  else delete (window as { localStorage?: unknown }).localStorage;
});

function setupFixture(): void {
  const enabledCcs = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort).map((r) => r.country_code);
  h.enabledCcs = enabledCcs;
  const firstCc = enabledCcs[0] ?? 'AE';
  const byCc = new Map(enabledCcs.map((c) => [c, currentPricesByGroup('phone', c)]));
  const priced = (sku: string): boolean => factPriceWeekly.some((f) => f.sku_id === sku && f.country_code === firstCc && f.price_usd != null);
  const mainP = dimProduct.find((p) => p.is_own && p.industry === 'phone' && p.countries.includes(firstCc) && priced(p.sku_id))!;
  h.mainSel = { modelId: mainP.model_id, romram: mainP.romram, skuIds: [mainP.sku_id] };
  const mainGk = groupKeyOf(mainP.model_id, mainP.romram);
  h.mainCcs = enabledCcs.filter((c) => byCc.get(c)?.get(mainGk)?.price.usd != null);
  const comps = ['APPLE', 'SAMSUNG', 'XIAOMI']
    .map((b) => dimProduct.find((p) => !p.is_own && p.industry === 'phone' && p.brand === b && p.countries.includes(firstCc) && priced(p.sku_id)))
    .filter((p): p is (typeof dimProduct)[number] => p != null)
    .slice(0, 2);
  h.compSels = comps.map((p) => ({ modelId: p.model_id, romram: p.romram, skuIds: [p.sku_id] }));
  h.compInfo = comps.map((p) => ({ brand: p.brand, model: p.model_name, cat1: p.cat1 ?? '', cat2: p.cat2 ?? '' }));
  h.rows = h.mainCcs.flatMap((c) =>
    h.compInfo.map((comp, i) => ({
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

const mainRowOf = (): HTMLElement =>
  screen.getAllByTestId('bench-main-row').find((r) => r.getAttribute('data-model-id') === h.mainSel!.modelId && r.textContent?.includes('已配 2'))!;

const renderPage = async (): Promise<void> => {
  render(
    <StrictMode>
      <AntdApp>
        <BenchmarkPage canEdit />
      </AntdApp>
    </StrictMode>,
  );
  await waitFor(() => expect(screen.getByTestId('bench-matrix')).toBeTruthy(), { timeout: 8000 });
};

beforeEach(() => {
  vi.clearAllMocks();
  h.xlsxCalls = [];
  memStore.clear();
  setupFixture();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('C-45 · 纯函数', () => {
  it('readBenchTemplates 逐个做结构校验：坏的那一条跳过，不连累其它', () => {
    const good = { name: 'A', comps: [{ brand: 'APPLE', model: 'iPhone 17', cat1: '黑色', cat2: '256GB' }] };
    window.localStorage.setItem(
      BENCH_TPL_KEY,
      JSON.stringify({
        'AE|phone': [good, { name: '', comps: [] }, { name: 'B' }, { name: 'C', comps: [{ brand: 1, model: 'x', cat1: '', cat2: '' }] }, 'junk', null],
        'RU|phone': good,
        'TR|phone': 'not-a-list',
      }),
    );
    expect(readBenchTemplates()).toEqual({ 'AE|phone': [good] });
    window.localStorage.setItem(BENCH_TPL_KEY, '[1,2,3]');
    expect(readBenchTemplates()).toEqual({});
    window.localStorage.setItem(BENCH_TPL_KEY, '{broken');
    expect(readBenchTemplates()).toEqual({});
  });

  it('writeBenchTemplates 写不进去时返回 false（隐私模式 / 配额满）', () => {
    expect(writeBenchTemplates({ 'AE|phone': [] })).toBe(true);
    const spy = vi.spyOn(memStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(writeBenchTemplates({ 'AE|phone': [] })).toBe(false);
    spy.mockRestore();
  });

  it('staleCompsOf：只认「竞品侧…没有价格行」的行，按批内序号对回主品规格与竞品键', () => {
    const units = [{ unitKey: 'u1', model: 'Mate 80 Pro', group: { cat1: '黑', cat2: '12+256' } }];
    const upserts: TableRow[] = [
      { 主型号: 'Mate 80 Pro', 主配置1: '黑', 主配置2: '12+256', 竞品品牌: 'APPLE', 竞品型号: 'iPhone 17', 竞品配置1: '黑', 竞品配置2: '256GB' },
      { 主型号: 'Mate 80 Pro', 主配置1: '黑', 主配置2: '12+256', 竞品品牌: 'SAMSUNG', 竞品型号: 'S25', 竞品配置1: '', 竞品配置2: '' },
    ];
    const out = staleCompsOf(
      [
        { line: 1, rowId: '', status: 'error', reasons: ['竞品侧（国家+品牌+型号+配置1+配置2）在主表没有价格行'], suggestions: [] },
        { line: 2, rowId: '', status: 'error', reasons: ['主品侧（国家+品牌+型号+配置1+配置2）在主表没有价格行'], suggestions: [] },
        { line: 5, rowId: '', status: 'error', reasons: ['竞品侧（国家+品牌+型号+配置1+配置2）在主表没有价格行'], suggestions: [] },
      ],
      upserts,
      units,
    );
    expect(out).toEqual([{ unitKey: 'u1', compKey: ['APPLE', 'iPhone 17', '黑', '256GB'].join('\u001f') }]);
  });
});

describe('C-45 · 竞品对标页', () => {
  it('一键近价补齐：提示里的数字是真实补齐数（StrictMode 下 updater 双调用不再翻倍）', async () => {
    // 按跨国中位价口计算：找一个在 ±15% 内恰好有可补齐竞品品牌的自有主品规格，清空其初始配置后在 StrictMode 下测精确补齐格数
    const byCc = new Map(h.enabledCcs.map((c) => [c, currentPricesByGroup('phone', c)]));
    const compMedByKey = new Map<string, { brand: string; usd: number }>();
    for (const p of dimProduct) {
      if (p.is_own || p.industry !== 'phone') continue;
      const gk = groupKeyOf(p.model_id, p.romram);
      const ck = compKeyOf({ brand: p.brand, model: p.model_name, cat1: (p.cat1 ?? '').trim(), cat2: (p.cat2 ?? '').trim() });
      if (compMedByKey.has(ck)) continue;
      const prices = h.enabledCcs.map((c) => byCc.get(c)?.get(gk)?.price.usd).filter((v): v is number => v != null);
      const medUsd = medianOf(prices);
      if (medUsd != null) compMedByKey.set(ck, { brand: p.brand, usd: medUsd });
    }
    let pickedOwn: { modelId: string; cat1: string; expectedBrands: number } | null = null;
    for (const p of dimProduct) {
      if (!p.is_own || p.industry !== 'phone') continue;
      const gk = groupKeyOf(p.model_id, p.romram);
      const prices = h.enabledCcs.map((c) => byCc.get(c)?.get(gk)?.price.usd).filter((v): v is number => v != null);
      const ownMed = medianOf(prices);
      if (ownMed == null || ownMed <= 0) continue;
      const matchedBrands = new Set<string>();
      for (const comp of compMedByKey.values()) {
        if (Math.abs(comp.usd - ownMed) / ownMed <= 0.15 + 1e-9) matchedBrands.add(comp.brand);
      }
      if (matchedBrands.size > 0) {
        pickedOwn = { modelId: p.model_id, cat1: (p.cat1 ?? '').trim(), expectedBrands: matchedBrands.size };
        break;
      }
    }
    expect(pickedOwn).toBeTruthy();
    h.rows = [];
    await renderPage();
    const row = screen
      .getAllByTestId('bench-main-row')
      .find((r) => r.getAttribute('data-model-id') === pickedOwn!.modelId && (!pickedOwn!.cat1 || r.textContent?.includes(pickedOwn!.cat1)))!;
    expect(row).toBeTruthy();
    fireEvent.click(within(row).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '一键近价补齐空白格' }));
    expect(
      await screen.findByText(`已按跨国中位近价（±15%）为 1 个主品规格补齐 ${pickedOwn!.expectedBrands} 个空白品牌格`),
    ).toBeTruthy();
    expect(screen.getByTestId('admin-dirty-bar').textContent).toContain('待保存 1 个主品规格的竞品配置');
  });

  it('保存只清掉这次保存过的规格：保存期间在别的规格上新做的改动留着；重读不出「正在读取」', async () => {
    let resolveWrite!: (v: unknown) => void;
    vi.mocked(writeRows).mockImplementationOnce(() => new Promise((res) => {
      resolveWrite = res;
    }) as never);
    await renderPage();
    const mainRow = mainRowOf();
    const firstBrandCell = mainRow.querySelector<HTMLElement>(`[data-testid="bench-matrix-cell"][data-brand="${h.compInfo[0].brand}"]`)!;
    fireEvent.click(within(firstBrandCell).getByRole('button', { name: /^移除 / }));
    await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(screen.getByRole('button', { name: '保 存' }));
    await screen.findByTestId('bench-multi-save-confirm');
    fireEvent.click(screen.getByRole('button', { name: '确认保存' }));
    await waitFor(() => expect(vi.mocked(writeRows)).toHaveBeenCalledTimes(1));

    // 保存进行中：在另一个规格的抽屉里勾一款竞品
    const otherRow = screen.getAllByTestId('bench-main-row').find((r) => r.getAttribute('data-unit-key') !== mainRow.getAttribute('data-unit-key'))!;
    const otherKey = otherRow.getAttribute('data-unit-key');
    const cell = within(otherRow).getAllByTestId('bench-matrix-cell')[0].querySelector<HTMLElement>('.lpl-bench-cell')!;
    fireEvent.click(cell);
    const drawer = await screen.findByTestId('bench-spec-drawer');
    fireEvent.click(within(drawer).getAllByTestId('bench-drawer-candidate')[0]);

    resolveWrite({ results: [], summary: { update: 0, new: 1, unchanged: 0, error: 0 }, backupId: 'BK-BM-1' });
    await waitFor(() => {
      // 第一个规格已保存（无未保存标记），第二个规格仍是草稿
      const rows = screen.getAllByTestId('bench-main-row');
      const first = rows.find((r) => r.getAttribute('data-unit-key') === mainRow.getAttribute('data-unit-key'))!;
      expect(first.querySelector('[data-testid="bench-main-dirty"]')).toBeNull();
      expect(screen.getByTestId('admin-dirty-bar').textContent).toContain('待保存 1 个主品规格的竞品配置');
    });
    expect(screen.queryByText('正在读取对标表…')).toBeNull();
    expect(screen.getAllByTestId('bench-main-row').some((r) => r.getAttribute('data-unit-key') === otherKey)).toBe(true);
  });

  it('保存被拒且原因是竞品侧没有价格行：报错条给一键移除重存，重存不再带那个竞品', async () => {
    vi.mocked(writeRows).mockRejectedValueOnce(
      new AdminApiError(400, '有不通过的行，整批未入库（1 行未通过校验）', [
        { line: 1, rowId: '', status: 'error', reasons: ['竞品侧（国家+品牌+型号+配置1+配置2）在主表没有价格行'], suggestions: [] },
      ]),
    );
    await renderPage();
    const mainRow = mainRowOf();
    const firstBrandCell = mainRow.querySelector<HTMLElement>(`[data-testid="bench-matrix-cell"][data-brand="${h.compInfo[0].brand}"]`)!;
    fireEvent.click(within(firstBrandCell).getByRole('button', { name: /^移除 / }));
    await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(screen.getByRole('button', { name: '保 存' }));
    await screen.findByTestId('bench-multi-save-confirm');
    fireEvent.click(screen.getByRole('button', { name: '确认保存' }));

    const retry = await screen.findByTestId('bench-retry-without-stale');
    expect(retry.textContent).toContain('移除 1 个已无价格行的竞品并重新保存');
    expect(screen.getByText(/保存失败：有不通过的行，整批未入库（1 行未通过校验）：第 1 行：竞品侧/)).toBeTruthy();
    // 第一次提交带的是 comp2（comp1 已被移除）
    expect(vi.mocked(writeRows).mock.calls[0][1].length).toBeGreaterThan(0);
    expect(vi.mocked(writeRows).mock.calls[0][1].every((r) => r['竞品型号'] === h.compInfo[1].model)).toBe(true);

    fireEvent.click(retry);
    await waitFor(() => expect(vi.mocked(writeRows)).toHaveBeenCalledTimes(2));
    expect(vi.mocked(writeRows).mock.calls[1][1]).toEqual([]);
    expect(screen.queryByTestId('bench-retry-without-stale')).toBeNull();
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());
  });

  it('存为模板：必填标记清晰，同名覆盖、满员挤出最旧的都在保存前提示', async () => {
    const key = benchTplScopeKey('__MULTI__', 'phone');
    window.localStorage.setItem(BENCH_TPL_KEY, JSON.stringify({ [key]: Array.from({ length: BENCH_TPL_MAX }, (_, i) => ({ name: `T${i + 1}`, comps: [] })) }));
    await renderPage();
    fireEvent.click(screen.getByTestId('bench-template-menu'));
    fireEvent.click(await screen.findByText('将当前/所选首行存为模板'));
    const input = await screen.findByPlaceholderText('模板名称');
    expect(input.getAttribute('aria-required')).toBe('true');
    const label = document.querySelector('label[for="bench-tpl-name-input"]');
    expect(label?.textContent).toContain('模板名称');
    expect(label?.textContent).toContain('*');
    fireEvent.change(input, { target: { value: 'T3' } });
    expect((await screen.findByTestId('bench-tpl-overwrite-note')).textContent).toContain('已有同名模板，保存将覆盖它');
    expect(screen.queryByTestId('bench-tpl-evict-note')).toBeNull();
    fireEvent.change(input, { target: { value: '全新模板' } });
    expect(screen.queryByTestId('bench-tpl-overwrite-note')).toBeNull();
    expect((await screen.findByTestId('bench-tpl-evict-note')).textContent).toContain(`保存后将移除最旧的「T${BENCH_TPL_MAX}」`);
  });

  it('套用模板会整行替换已有配置时先确认；确认后才写入草稿', async () => {
    const key = benchTplScopeKey('__MULTI__', 'phone');
    window.localStorage.setItem(BENCH_TPL_KEY, JSON.stringify({ [key]: [{ name: '只留一款', comps: [h.compInfo[0]] }] }));
    await renderPage();
    const unitKey = mainRowOf().getAttribute('data-unit-key');
    fireEvent.click(within(mainRowOf()).getByRole('checkbox'));
    fireEvent.click(screen.getByTestId('bench-template-menu'));
    fireEvent.click(await screen.findByText('套用「只留一款」（1 款）'));
    expect((await screen.findAllByText('覆盖已有竞品配置？')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/其中 1 个已有配置会被整行替换/).length).toBeGreaterThan(0);
    // 确认前草稿未变，既有 modal.confirm 同样默认聚焦取消
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
    const cancel = screen.getByRole('button', { name: /取\s*消/ });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    fireEvent.click(screen.getByRole('button', { name: '确认套用' }));
    await screen.findByTestId('admin-dirty-bar');
    const after = screen.getAllByTestId('bench-main-row').find((r) => r.getAttribute('data-unit-key') === unitKey)!;
    await waitFor(() => expect(within(after).getByTestId('bench-main-compcount').textContent).toContain('已配 1'));
  });

  it('存为模板：浏览器存储写不进去时不报成功、弹窗不关', async () => {
    await renderPage();
    fireEvent.click(screen.getByTestId('bench-template-menu'));
    fireEvent.click(await screen.findByText('将当前/所选首行存为模板'));
    const input = await screen.findByPlaceholderText('模板名称');
    const spy = vi.spyOn(memStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    fireEvent.change(input, { target: { value: '写不进去' } });
    fireEvent.click(screen.getByRole('button', { name: '保 存' }));
    expect(await screen.findByText(/模板没能写入本机浏览器存储/)).toBeTruthy();
    expect(screen.queryByPlaceholderText('模板名称')).toBeTruthy();
    expect(screen.queryByText(/已存为模板/)).toBeNull();
    spy.mockRestore();
  });

  it('仅导出当前筛选：有搜索词时按屏幕上可见的规格生成文件（导出全部所选国家匹配行）', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('搜索型号'), { target: { value: h.rows[0]['主型号'] } });
    fireEvent.click(screen.getByRole('button', { name: '导出 对标表' }));
    fireEvent.click(await screen.findByText('仅导出当前筛选（xlsx）'));
    await waitFor(() => expect(h.xlsxCalls.length).toBe(1));
    const [sheets, fileName] = h.xlsxCalls[0] as [{ name: string; rows: string[][] }[], string];
    expect(sheets[0].name).toBe('对标表');
    expect(fileName).toMatch(/^对标表-当前筛选-\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(sheets[0].rows[0].slice(0, 5)).toEqual(['行ID', '国家', '主品牌', '主型号', '主配置1']);
    const data = sheets[0].rows.slice(1);
    expect(data.length).toBe(h.rows.length);
    expect(data.every((r) => r[3] === h.rows[0]['主型号'])).toBe(true);
  });
});

describe('C-46 · 对标页无障碍', () => {
  it('抽屉候选行整行是 label：点行内任意位置切换勾选', async () => {
    await renderPage();
    const mainRow = mainRowOf();
    const cell = mainRow.querySelector<HTMLElement>('[data-testid="bench-matrix-cell"] .lpl-bench-cell')!;
    fireEvent.click(cell);
    const drawer = await screen.findByTestId('bench-spec-drawer');
    const row = within(drawer).getAllByTestId('bench-drawer-candidate')[0];
    expect(row.tagName).toBe('LABEL');
    const before = (within(row).getByRole('checkbox') as HTMLInputElement).checked;
    fireEvent.click(row); // 点在行本身（label 的默认行为 = 切换它包住的多选框）
    expect((within(row).getByRole('checkbox') as HTMLInputElement).checked).toBe(!before);
  });

  it('芯片上的「移除」按回车只做移除，不会把抽屉也打开', async () => {
    await renderPage();
    const removeBtn = within(mainRowOf()).getAllByRole('button', { name: /^移除 / })[0];
    fireEvent.keyDown(removeBtn, { key: 'Enter' });
    fireEvent.keyDown(removeBtn, { key: ' ' });
    expect(screen.queryByTestId('bench-spec-drawer')).toBeNull();
  });
});

describe('纯多国配置模式 · 默认全选国家与安全跳过无数据国家保存', () => {
  it('默认全选所有启用国家，无单国入口，支持清空/全选国家、显示覆盖数与中位价，保存前确认并自动跳过无数据国家', async () => {
    const enabledCcs = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort).map((r) => r.country_code);
    const byCc = new Map(enabledCcs.map((c) => [c, currentPricesByGroup('phone', c)]));

    // 找一个在至少 2 个国家有价、同时在另一些国家无价的我司主品，以及一个只在其中部分主品覆盖国有价的竞品规格
    let pair: {
      own: (typeof dimProduct)[number];
      ownCcs: string[];
      comp: (typeof dimProduct)[number];
      applicableCcs: string[];
      skippedOwnCcs: string[];
      otherCompInSkippedOwn: (typeof dimProduct)[number] | null;
    } | null = null;

    const ownCandidates = dimProduct.filter((p) => p.is_own && p.industry === 'phone');
    const compCandidates = dimProduct.filter((p) => !p.is_own && p.industry === 'phone');
    outer: for (const own of ownCandidates) {
      const ownGk = groupKeyOf(own.model_id, own.romram);
      const ownCcs = enabledCcs.filter((c) => byCc.get(c)?.get(ownGk)?.price.usd != null);
      if (ownCcs.length < 2 || ownCcs.length >= enabledCcs.length) continue;
      for (const comp of compCandidates) {
        const compGk = groupKeyOf(comp.model_id, comp.romram);
        const applicableCcs = ownCcs.filter((c) => byCc.get(c)?.get(compGk)?.price.usd != null);
        const skippedOwnCcs = ownCcs.filter((c) => !applicableCcs.includes(c));
        if (applicableCcs.length >= 1 && skippedOwnCcs.length >= 1) {
          const skipCc = skippedOwnCcs[0];
          const otherCompInSkippedOwn =
            compCandidates.find(
              (x) => x.brand === comp.brand && byCc.get(skipCc)?.get(groupKeyOf(x.model_id, x.romram))?.price.usd != null,
            ) ?? null;
          pair = { own, ownCcs, comp, applicableCcs, skippedOwnCcs, otherCompInSkippedOwn };
          break outer;
        }
      }
    }
    expect(pair).toBeTruthy();

    const { own, ownCcs, comp, applicableCcs, skippedOwnCcs, otherCompInSkippedOwn } = pair!;
    // 给第 1 个可写入国家注入一条与目标不同的旧配置（形成原跨国差异将被覆盖），并给 1 个无竞品价格的跳过国注入旧行（保存时必须保持不动、不得误删）
    const conflictCc = applicableCcs[0];
    const diffCompInConflictCc = compCandidates.find(
      (x) =>
        x.brand === comp.brand &&
        (x.model_name !== comp.model_name || (x.cat1 ?? '') !== (comp.cat1 ?? '')) &&
        byCc.get(conflictCc)?.get(groupKeyOf(x.model_id, x.romram))?.price.usd != null,
    );
    const seedRows: TableRow[] = [];
    if (diffCompInConflictCc) {
      seedRows.push({
        行ID: 'B8900001',
        国家: conflictCc,
        主品牌: own.brand,
        主型号: own.model_name,
        主配置1: own.cat1 ?? '',
        主配置2: own.cat2 ?? '',
        主配置3: '',
        主配置4: '',
        对标次序: '1',
        竞品品牌: diffCompInConflictCc.brand,
        竞品型号: diffCompInConflictCc.model_name,
        竞品配置1: diffCompInConflictCc.cat1 ?? '',
        竞品配置2: diffCompInConflictCc.cat2 ?? '',
        竞品配置3: '',
        竞品配置4: '',
      });
    }
    if (otherCompInSkippedOwn) {
      seedRows.push({
        行ID: 'B8900002',
        国家: skippedOwnCcs[0],
        主品牌: own.brand,
        主型号: own.model_name,
        主配置1: own.cat1 ?? '',
        主配置2: own.cat2 ?? '',
        主配置3: '',
        主配置4: '',
        对标次序: '1',
        竞品品牌: otherCompInSkippedOwn.brand,
        竞品型号: otherCompInSkippedOwn.model_name,
        竞品配置1: otherCompInSkippedOwn.cat1 ?? '',
        竞品配置2: otherCompInSkippedOwn.cat2 ?? '',
        竞品配置3: '',
        竞品配置4: '',
      });
    }
    h.rows = seedRows;

    await renderPage();

    // 默认即纯多国配置：无单国入口，自动全选所有启用国家
    expect(screen.queryByTestId('bench-scope-mode')).toBeNull();
    expect(screen.queryByTestId('bench-country-box')).toBeNull();
    await waitFor(() => {
      expect(screen.getByTestId('bench-multi-countries')).toBeTruthy();
      expect((screen.getByTestId('bench-select-all-countries') as HTMLButtonElement).disabled).toBe(true);
    });

    // 清空 → 显示空态提示并启用全选按钮；再点全选国家恢复
    fireEvent.click(screen.getByRole('button', { name: /清\s*空/ }));
    expect(await screen.findByText('请至少选择一个国家')).toBeTruthy();
    expect((screen.getByTestId('bench-select-all-countries') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('bench-select-all-countries'));

    const targetRow = await waitFor(() => {
      const r = screen
        .getAllByTestId('bench-main-row')
        .find((el) => el.getAttribute('data-model-id') === own.model_id && el.textContent?.includes(own.cat1 ?? ''));
      expect(r).toBeTruthy();
      return r!;
    });

    // 检查「覆盖 X/Y 国」与跨国中位价 ~$XXX
    expect(within(targetRow).getByTestId('bench-unit-coverage').textContent).toBe(`覆盖 ${ownCcs.length}/${enabledCcs.length} 国`);
    expect(targetRow.textContent).toMatch(/~\$\d/);

    // 打开该竞品品牌抽屉并选中部分覆盖的 comp
    const cell = targetRow.querySelector<HTMLElement>(`[data-testid="bench-matrix-cell"][data-brand="${comp.brand}"] .lpl-bench-cell`)!;
    fireEvent.click(cell);
    const drawer = await screen.findByTestId('bench-spec-drawer');
    const targetCompKey = compKeyOf({
      brand: comp.brand,
      model: comp.model_name,
      cat1: (comp.cat1 ?? '').trim(),
      cat2: (comp.cat2 ?? '').trim(),
    });
    const cand = within(drawer).getAllByTestId('bench-drawer-candidate').find((el) => el.getAttribute('data-comp-key') === targetCompKey)!;
    expect(cand).toBeTruthy();
    expect(cand.textContent).toContain(`覆盖 ${applicableCcs.length}/${enabledCcs.length} 国`);
    fireEvent.click(within(cand).getByRole('checkbox'));

    // 点击保存 → 弹出多国确认框，总结同步国数、覆盖差异国数与跳过国数
    const dirtyBar = await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(within(dirtyBar).getByRole('button', { name: /保\s*存/ }));
    const confirmBox = await screen.findByTestId('bench-multi-save-confirm');
    const skippedTotal = enabledCcs.length - applicableCcs.length;
    expect(confirmBox.textContent).toContain(`将同步写入 ${applicableCcs.length} 个国家`);
    expect(confirmBox.textContent).toContain(`自动跳过 ${skippedTotal} 个无数据国家`);
    if (diffCompInConflictCc) {
      expect(confirmBox.textContent).toContain('其中 1 个存在原跨国差异将被覆盖');
    }

    fireEvent.click(screen.getByRole('button', { name: '确认保存' }));
    await waitFor(() => expect(vi.mocked(writeRows)).toHaveBeenCalledTimes(1));
    const [, upserts, deletes] = vi.mocked(writeRows).mock.calls[0];
    // 只写入 applicableCcs，不写入 skippedOwnCcs[0] 或其他无数据国家；且不会误删 B8900002（skippedOwnCcs[0] 的旧行）
    expect(upserts.map((r) => r['国家']).sort()).toEqual([...applicableCcs].sort());
    if (diffCompInConflictCc) expect(deletes).toContain('B8900001');
    expect(deletes).not.toContain('B8900002');
  });

  it('多国配置模式下支持「一键近价补齐空白格」且对未修改的冲突品牌保留分国原配', async () => {
    const enabledCcs = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort).map((r) => r.country_code);
    const byCc = new Map(enabledCcs.map((c) => [c, currentPricesByGroup('phone', c)]));
    const med = (vals: number[]): number | null => {
      if (!vals.length) return null;
      const s = [...vals].sort((a, b) => a - b);
      const m = Math.floor(s.length / 2);
      return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
    };

    // 预聚合各竞品规格的跨国中位价，按页面同一口径找出真正会落到某品牌「最近中位价」的候选，并在其有价国 c1 上保留另一冲突品牌原配
    const ownList = dimProduct.filter((p) => p.is_own && p.industry === 'phone');
    const compList = dimProduct.filter((p) => !p.is_own && p.industry === 'phone');
    const compAggs = compList
      .map((cp) => {
        const gk = groupKeyOf(cp.model_id, cp.romram);
        const ccs = enabledCcs.filter((c) => byCc.get(c)?.get(gk)?.price.usd != null);
        const usd = med(ccs.map((c) => byCc.get(c)!.get(gk)!.price.usd!));
        return { cp, gk, ccs, usd };
      })
      .filter((x) => x.usd != null && x.ccs.length > 0);

    let found: {
      own: (typeof dimProduct)[number];
      c1: string;
      conflictBrand: string;
      conflictComp1: (typeof dimProduct)[number];
      bestComp: (typeof dimProduct)[number];
    } | null = null;

    outer: for (const own of ownList) {
      const ownGk = groupKeyOf(own.model_id, own.romram);
      const pricedCcs = enabledCcs.filter((c) => byCc.get(c)?.get(ownGk)?.price.usd != null);
      if (pricedCcs.length < 2) continue;
      const ownMed = med(pricedCcs.map((c) => byCc.get(c)!.get(ownGk)!.price.usd!));
      if (ownMed == null) continue;
      // 找该品牌下按跨国中位价绝对差最小的候选
      const brands = [...new Set(compAggs.map((x) => x.cp.brand))];
      for (const b of brands) {
        const best = compAggs
          .filter((x) => x.cp.brand === b && Math.abs(x.usd! - ownMed) / ownMed <= 0.15)
          .sort((a, b2) => Math.abs(a.usd! - ownMed) - Math.abs(b2.usd! - ownMed) || b2.ccs.length - a.ccs.length)[0];
        if (!best) continue;
        const c1 = pricedCcs.find((c) => best.ccs.includes(c));
        if (!c1) continue;
        const conflictComp1 = compList.find(
          (x) => x.brand !== b && byCc.get(c1)?.get(groupKeyOf(x.model_id, x.romram))?.price.usd != null,
        );
        if (!conflictComp1) continue;
        found = { own, c1, conflictBrand: conflictComp1.brand, conflictComp1, bestComp: best.cp };
        break outer;
      }
    }
    expect(found).toBeTruthy();

    h.rows = [
      {
        行ID: 'B8910001',
        国家: found!.c1,
        主品牌: found!.own.brand,
        主型号: found!.own.model_name,
        主配置1: found!.own.cat1 ?? '',
        主配置2: found!.own.cat2 ?? '',
        主配置3: '',
        主配置4: '',
        对标次序: '1',
        竞品品牌: found!.conflictComp1.brand,
        竞品型号: found!.conflictComp1.model_name,
        竞品配置1: found!.conflictComp1.cat1 ?? '',
        竞品配置2: found!.conflictComp1.cat2 ?? '',
        竞品配置3: '',
        竞品配置4: '',
      },
    ];
    await renderPage();

    const targetRow = await waitFor(() => {
      const r = screen
        .getAllByTestId('bench-main-row')
        .find((el) => el.getAttribute('data-model-id') === found!.own.model_id && el.textContent?.includes(found!.own.cat1 ?? ''));
      expect(r).toBeTruthy();
      return r!;
    });
    // 勾选该行并点「一键近价补齐空白格」
    fireEvent.click(within(targetRow).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '一键近价补齐空白格' }));

    await waitFor(() => {
      expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    });
    // 未修改的冲突品牌单元格仍保留跨国冲突徽标（不被近价补齐覆盖）
    const conflictCell = targetRow.querySelector<HTMLElement>(`[data-testid="bench-matrix-cell"][data-brand="${found!.conflictBrand}"]`)!;
    expect(within(conflictCell).getByTestId('bench-conflict-badge')).toBeTruthy();

    // 保存后确认写入时：c1 既写入新补齐的近价品牌，又完整保留原有的 conflictComp1
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: /保\s*存/ }));
    await screen.findByTestId('bench-multi-save-confirm');
    fireEvent.click(screen.getByRole('button', { name: '确认保存' }));
    await waitFor(() => expect(vi.mocked(writeRows)).toHaveBeenCalledTimes(1));
    const c1Upserts = vi.mocked(writeRows).mock.calls[0][1].filter((r) => r['国家'] === found!.c1);
    expect(c1Upserts.length).toBeGreaterThanOrEqual(2);
    expect(c1Upserts.some((r) => r['竞品品牌'] === found!.conflictBrand && r['竞品型号'] === found!.conflictComp1.model_name)).toBe(true);
    expect(c1Upserts.some((r) => r['竞品品牌'] === found!.bestComp.brand)).toBe(true);
  });
});
