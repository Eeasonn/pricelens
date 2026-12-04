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
  mainSel: null as null | ProductSelection,
  compSels: [] as ProductSelection[],
  compInfo: [] as { brand: string; model: string; cat1: string; cat2: string }[],
  thirdSel: null as null | ProductSelection,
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

vi.mock('../../../components/ProductPicker/recommend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../components/ProductPicker/recommend')>();
  return { ...actual, priceMatches: vi.fn(() => []) };
});

vi.mock('../../../dataModel/xlsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/xlsx')>();
  return { ...actual, downloadXlsx: vi.fn((...args: unknown[]) => void h.xlsxCalls.push(args)) };
});

import BenchmarkPage, { BENCH_TPL_KEY, BENCH_TPL_MAX, benchTplScopeKey, readBenchTemplates, staleCompsOf, writeBenchTemplates } from '../BenchmarkPage';
import { dimProduct, dimRegion, factPriceWeekly } from '../../../data';
import { AdminApiError, writeRows } from '../../../data/adminApi';
import { priceMatches } from '../../../components/ProductPicker/recommend';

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
  const firstCc = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]?.country_code ?? 'AE';
  const priced = (sku: string): boolean => factPriceWeekly.some((f) => f.sku_id === sku && f.country_code === firstCc && f.price_usd != null);
  const mainP = dimProduct.find((p) => p.is_own && p.industry === 'phone' && p.countries.includes(firstCc) && priced(p.sku_id))!;
  h.mainSel = { modelId: mainP.model_id, romram: mainP.romram, skuIds: [mainP.sku_id] };
  const comps = ['APPLE', 'SAMSUNG', 'XIAOMI']
    .map((b) => dimProduct.find((p) => !p.is_own && p.industry === 'phone' && p.brand === b && p.countries.includes(firstCc) && priced(p.sku_id)))
    .filter((p): p is (typeof dimProduct)[number] => p != null)
    .slice(0, 2);
  h.compSels = comps.map((p) => ({ modelId: p.model_id, romram: p.romram, skuIds: [p.sku_id] }));
  h.compInfo = comps.map((p) => ({ brand: p.brand, model: p.model_name, cat1: p.cat1 ?? '', cat2: p.cat2 ?? '' }));
  // 第三个品牌的任一有价规格（近价补齐用：主品在这格是空白格）
  const third = dimProduct.find((p) => !p.is_own && p.industry === 'phone' && p.countries.includes(firstCc) && priced(p.sku_id) && !comps.some((c) => c.brand === p.brand));
  h.thirdSel = third ? { modelId: third.model_id, romram: third.romram, skuIds: [third.sku_id] } : null;
  h.rows = h.compInfo.map((c, i) => ({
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
  vi.mocked(priceMatches).mockReturnValue([]);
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
    await renderPage();
    if (!h.thirdSel) return; // 当前内置数据里没有第三个品牌的竞品：无从构造空白格
    // 只勾主品规格 → 批量操作只作用于它（未勾选时 = 当前筛选可见的全部规格）
    fireEvent.click(within(mainRowOf()).getByRole('checkbox'));
    // 近价匹配返回第三个品牌 → 补 1 格、涉及 1 个规格
    vi.mocked(priceMatches).mockReturnValue([{ sel: h.thirdSel }] as unknown as ReturnType<typeof priceMatches>);
    fireEvent.click(screen.getByRole('button', { name: '一键近价补齐空白格' }));
    expect(await screen.findByText('已按近价（±15%）为 1 个主品规格补齐 1 个空白品牌格')).toBeTruthy();
    expect(screen.getByTestId('admin-dirty-bar').textContent).toContain('1 个主品规格的竞品配置未保存');
  });

  it('保存只清掉这次保存过的规格：保存期间在别的规格上新做的改动留着；重读不出「正在读取」', async () => {
    let resolveWrite!: (v: unknown) => void;
    vi.mocked(writeRows).mockImplementationOnce(() => new Promise((res) => {
      resolveWrite = res;
    }) as never);
    await renderPage();
    const mainRow = mainRowOf();
    fireEvent.click(within(mainRow).getAllByRole('button', { name: /^移除 / })[0]);
    await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(screen.getByRole('button', { name: '保 存' }));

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
      expect(screen.getByTestId('admin-dirty-bar').textContent).toContain('1 个主品规格的竞品配置未保存');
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
    fireEvent.click(within(mainRow).getAllByRole('button', { name: /^移除 / })[0]);
    await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(screen.getByRole('button', { name: '保 存' }));
    const retry = await screen.findByTestId('bench-retry-without-stale');
    expect(retry.textContent).toContain('移除 1 个已无价格行的竞品并重新保存');
    expect(screen.getByText(/保存失败：有不通过的行，整批未入库（1 行未通过校验）：第 1 行：竞品侧/)).toBeTruthy();
    // 第一次提交带的是 comp2（comp1 已被移除）
    expect(vi.mocked(writeRows).mock.calls[0][1].map((r) => r['竞品型号'])).toEqual([h.compInfo[1].model]);

    fireEvent.click(retry);
    await waitFor(() => expect(vi.mocked(writeRows)).toHaveBeenCalledTimes(2));
    expect(vi.mocked(writeRows).mock.calls[1][1]).toEqual([]);
    expect(screen.queryByTestId('bench-retry-without-stale')).toBeNull();
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());
  });

  it('存为模板：同名覆盖、满员挤出最旧的，都在保存前提示', async () => {
    const key = benchTplScopeKey([...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]!.country_code, 'phone');
    window.localStorage.setItem(BENCH_TPL_KEY, JSON.stringify({ [key]: Array.from({ length: BENCH_TPL_MAX }, (_, i) => ({ name: `T${i + 1}`, comps: [] })) }));
    await renderPage();
    fireEvent.click(screen.getByTestId('bench-template-menu'));
    fireEvent.click(await screen.findByText('将当前/所选首行存为模板'));
    const input = await screen.findByPlaceholderText('模板名称');
    fireEvent.change(input, { target: { value: 'T3' } });
    expect((await screen.findByTestId('bench-tpl-overwrite-note')).textContent).toContain('已有同名模板，保存将覆盖它');
    expect(screen.queryByTestId('bench-tpl-evict-note')).toBeNull();
    fireEvent.change(input, { target: { value: '全新模板' } });
    expect(screen.queryByTestId('bench-tpl-overwrite-note')).toBeNull();
    expect((await screen.findByTestId('bench-tpl-evict-note')).textContent).toContain(`保存后将移除最旧的「T${BENCH_TPL_MAX}」`);
  });

  it('套用模板会整行替换已有配置时先确认；确认后才写入草稿', async () => {
    const key = benchTplScopeKey([...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort)[0]!.country_code, 'phone');
    window.localStorage.setItem(BENCH_TPL_KEY, JSON.stringify({ [key]: [{ name: '只留一款', comps: [h.compInfo[0]] }] }));
    await renderPage();
    const unitKey = mainRowOf().getAttribute('data-unit-key');
    fireEvent.click(within(mainRowOf()).getByRole('checkbox'));
    fireEvent.click(screen.getByTestId('bench-template-menu'));
    fireEvent.click(await screen.findByText('套用「只留一款」（1 款）'));
    expect((await screen.findAllByText('覆盖已有竞品配置？')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/其中 1 个已有配置会被整行替换/).length).toBeGreaterThan(0);
    // 确认前草稿未变
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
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

  it('仅导出当前筛选：有搜索词时按屏幕上可见的规格生成文件（服务端导出不认识搜索）', async () => {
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
    expect(data.length).toBe(2);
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
