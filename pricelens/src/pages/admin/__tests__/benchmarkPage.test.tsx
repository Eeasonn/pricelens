// 竞品对标页组件回归（2026-12-02 重做）：真实产品主数据 + 合成对标行（mock adminApi）。
// 验证：主品列表与当前主品、竞品次序（上移 / 下移）、批量套用、模板（存 / 套）、
// 保存时写入的行（旧行删除 + 新行新增、对标次序 1..n）、只读模式。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp, ConfigProvider } from 'antd';

const h = vi.hoisted(() => ({
  rows: [] as Record<string, string>[],
  main: null as null | { brand: string; model: string; cat1: string; cat2: string },
  comps: [] as { brand: string; model: string; cat1: string; cat2: string }[],
  calls: [] as { upserts: Record<string, string>[]; deletes: string[]; reason: string }[],
}));

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  const { dimProduct, factPriceWeekly } = await import('../../../data');
  const cc = 'AE';
  const priced = (sku: string): boolean => factPriceWeekly.some((f) => f.sku_id === sku && f.country_code === cc && f.price_usd != null);
  const mainP = dimProduct.find((p) => p.is_own && p.industry === 'phone' && p.countries.includes(cc) && priced(p.sku_id));
  const comps = ['APPLE', 'SAMSUNG', 'XIAOMI']
    .map((b) => dimProduct.find((p) => !p.is_own && p.industry === 'phone' && p.brand === b && p.countries.includes(cc) && priced(p.sku_id)))
    .filter((p): p is (typeof dimProduct)[number] => p != null)
    .slice(0, 2);
  if (mainP && comps.length >= 2) {
    h.main = { brand: mainP.brand, model: mainP.model_name, cat1: mainP.cat1 ?? '', cat2: mainP.cat2 ?? '' };
    h.comps = comps.map((c) => ({ brand: c.brand, model: c.model_name, cat1: c.cat1 ?? '', cat2: c.cat2 ?? '' }));
    h.rows = h.comps.map((c, i) => ({
      行ID: `B900000${i + 1}`,
      国家: cc,
      主品牌: h.main!.brand,
      主型号: h.main!.model,
      主配置1: h.main!.cat1,
      主配置2: h.main!.cat2,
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
  return {
    ...actual,
    fetchAllRows: vi.fn(async () => ({ total: h.rows.length, rows: [...h.rows], columns: [] })),
    writeRows: vi.fn(async (_t: unknown, upserts: Record<string, string>[], deletes: string[], reason: string) => {
      h.calls.push({ upserts: JSON.parse(JSON.stringify(upserts)) as Record<string, string>[], deletes: [...deletes], reason });
      return { results: [], summary: { update: 0, new: upserts.length, unchanged: 0, error: 0 }, backupId: 'BK9000001', deleted: deletes.length };
    }),
    refreshPack: vi.fn(async () => true),
  };
});

import BenchmarkPage, { compsToRows, readBenchTemplates, tierNearestMatches, writeBenchTemplates, benchTplScopeKey, type BenchComp } from '../BenchmarkPage';
import { currentPricesByGroup, groupKeyOf } from '../../../dataModel/tierPrice';
import { brandOfModel, modelNameOf } from '../../../components/ProductCascader/tree';

const itPage = (name: string, fn: () => void | Promise<void>): void => it(name, fn, 30000);

// jsdom 不带 matchMedia：antd 响应式观察需要（loginGate.test.tsx 同款 mock）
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

/** 本项目 jsdom 环境不带可用 localStorage；模板要读写，装内存实现（industryProductEntry 同款） */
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

const renderPage = async (canEdit = true): Promise<void> => {
  render(
    <AntdApp>
      {/* Config.tsx 同款：两字按钮不插空格（放弃 / 保存 的可访问名保持两字） */}
      <ConfigProvider button={{ autoInsertSpace: false }}>
        <BenchmarkPage canEdit={canEdit} />
      </ConfigProvider>
    </AntdApp>,
  );
  await waitFor(() => {
    expect(document.querySelector('[data-testid="bench-main-row"]')).not.toBeNull();
  }, { timeout: 8000 });
};

/** 点主品行使其成为当前主品 */
const selectMain = async (model: string): Promise<HTMLElement> => {
  const row = await waitFor(() => {
    const el = screen
      .getAllByTestId('bench-main-row')
      .find((r) => r.textContent?.includes(model));
    expect(el, `左列表应有主品行 ${model}`).toBeTruthy();
    return el!;
  });
  fireEvent.click(row);
  await waitFor(() => {
    expect(row.getAttribute('aria-current')).toBe('true');
  });
  return row;
};

const compModels = (): string[] => screen.getAllByTestId('bench-comp-row').map((r) => (r.textContent ?? '').trim());

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { configurable: true, value: makeStorage() });
  h.calls.length = 0;
});

afterEach(() => {
  cleanup();
});

describe('竞品对标页', () => {
  itPage('主品列表与当前主品：勾选 / 已配竞品数 / 价格', async () => {
    expect(h.main).toBeTruthy();
    await renderPage();
    const row = await selectMain(h.main!.model);
    expect(within(row).getByTestId('bench-main-compcount').textContent).toContain('已配 2');
    // 已配竞品按次序列出（1..2）
    const list = screen.getByTestId('bench-comp-list');
    const rows = within(list).getAllByTestId('bench-comp-row');
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain(h.comps[0].model);
    expect(rows[1].textContent).toContain(h.comps[1].model);
  });

  itPage('次序调整：下移交换 1/2 并标未保存；放弃还原', async () => {
    await renderPage();
    await selectMain(h.main!.model);
    fireEvent.click(screen.getByRole('button', { name: `下移 ${h.comps[0].model}` }));
    await waitFor(() => {
      const models = compModels();
      expect(models[0]).toContain(h.comps[1].model);
      expect(models[1]).toContain(h.comps[0].model);
    });
    expect(screen.getByTestId('admin-dirty-bar').textContent).toContain('1 个主品');
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: '放弃' }));
    await waitFor(() => {
      expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
    });
    expect(compModels()[0]).toContain(h.comps[0].model);
  });

  itPage('批量套用：勾选另一主品 → 套用当前主品的竞品', async () => {
    await renderPage();
    await selectMain(h.main!.model);
    // 勾一个别的主品（没有配置过的：已配 0）
    const other = screen
      .getAllByTestId('bench-main-row')
      .find((r) => !r.textContent?.includes(h.main!.model) && within(r).getByTestId('bench-main-compcount').textContent?.includes('已配 0'));
    expect(other).toBeTruthy();
    fireEvent.click(within(other!).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '套用当前主品的竞品' }));
    await waitFor(() => {
      expect(within(other!).getByTestId('bench-main-compcount').textContent).toContain('已配 2');
      expect(within(other!).getByTestId('bench-main-dirty').textContent).toContain('未保存');
    });
    // 当前主品与基线相同 → 不记改动；未保存 = 1 个主品
    expect(screen.getByTestId('admin-dirty-bar').textContent).toContain('1 个主品');
  });

  itPage('模板：存为模板 → 套用模板到当前主品', async () => {
    await renderPage();
    await selectMain(h.main!.model);
    // 存为模板（当前主品的 2 款竞品）
    fireEvent.click(screen.getByRole('button', { name: '存为模板' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByPlaceholderText('模板名称');
    fireEvent.change(input, { target: { value: 'ET1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));
    await waitFor(() => {
      const all = readBenchTemplates();
      expect(all[benchTplScopeKey('AE', 'phone')]?.[0]?.name).toBe('ET1');
    });
    // 套用模板到另一个空主品
    const other = screen
      .getAllByTestId('bench-main-row')
      .find((r) => !r.textContent?.includes(h.main!.model) && within(r).getByTestId('bench-main-compcount').textContent?.includes('已配 0'));
    expect(other).toBeTruthy();
    fireEvent.click(within(other!).getByRole('checkbox'));
    const selector = screen.getByTestId('bench-template-select').querySelector('.ant-select-selector');
    expect(selector).not.toBeNull();
    fireEvent.mouseDown(selector!);
    // 「ET1」同时存在于已关闭（未销毁）的存模板弹窗输入框里：挑下拉选项那个
    const opts = await screen.findAllByText('ET1', {}, { timeout: 4000 });
    const optEl = opts.find((el) => el.closest('.ant-select-item-option'));
    expect(optEl, '模板下拉应出现 ET1').toBeTruthy();
    fireEvent.click(optEl!.closest('.ant-select-item-option')!);
    await waitFor(() => {
      expect(within(other!).getByTestId('bench-main-compcount').textContent).toContain('已配 2');
    });
  });

  itPage('保存：旧行删除 + 新行新增（对标次序 1..n），refreshPack 后清改动', async () => {
    await renderPage();
    await selectMain(h.main!.model);
    fireEvent.click(screen.getByRole('button', { name: `下移 ${h.comps[0].model}` }));
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(h.calls.length).toBe(1);
    });
    const call = h.calls[0];
    expect(call.reason).toContain('对标表');
    expect(call.deletes.sort()).toEqual(['B9000001', 'B9000002']);
    expect(call.upserts.length).toBe(2);
    expect(call.upserts[0]['国家']).toBe('AE');
    expect(call.upserts[0]['对标次序']).toBe('1');
    expect(call.upserts[0]['竞品品牌']).toBe(h.comps[1].brand);
    expect(call.upserts[1]['对标次序']).toBe('2');
    expect(call.upserts[1]['竞品品牌']).toBe(h.comps[0].brand);
    // 行不含行ID（服务器分配）与临时键
    for (const r of call.upserts) expect(r['行ID']).toBeUndefined();
    // 保存后 dirty 条消失、表格回读（mock 同一组行）
    await waitFor(() => {
      expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
    });
  });

  itPage('只读模式：无勾选 / 无批量 / 无保存', async () => {
    await renderPage(false);
    await selectMain(h.main!.model);
    expect(screen.queryByRole('checkbox', { name: `选择主品 ${h.main!.model}` })).toBeNull();
    expect(screen.queryByRole('button', { name: '套用当前主品的竞品' })).toBeNull();
    expect(screen.queryByRole('button', { name: '按价格相近自动配' })).toBeNull();
    expect(screen.queryByRole('button', { name: '存为模板' })).toBeNull();
    expect(screen.getAllByTestId('bench-comp-row').length).toBe(2);
    expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
  });

  itPage('纯函数：compsToRows 写行与 tierNearestMatches 同档最近', () => {
    const rows = compsToRows('AE', 'HUAWEI', 'Mate 80 Pro', '16+512GB', '', [
      { brand: 'APPLE', model: 'iPhone 17 Pro', cat1: '12+256GB', cat2: '', romram: '12+256GB', usd: 999 },
      { brand: 'SAMSUNG', model: 'Galaxy S26', cat1: '12+512GB', cat2: '', romram: '12+512GB', usd: 899 },
    ]);
    expect(rows.map((r) => r['对标次序'])).toEqual(['1', '2']);
    expect(rows[0]['主配置1']).toBe('16+512GB');
    expect(rows[1]['竞品配置1']).toBe('12+512GB');

    const byGroup = currentPricesByGroup('phone', 'AE');
    const ownEntry = [...byGroup.values()].find((e) => brandOfModel(e.sel.modelId) === 'HUAWEI' && e.price.usd != null && e.tier != null);
    if (!ownEntry) return;
    const matches = tierNearestMatches(ownEntry.sel, byGroup);
    expect(matches.length).toBeGreaterThan(0);
    const seenBrands = new Set<string>();
    for (const sel of matches) {
      const brand = brandOfModel(sel.modelId);
      expect(brand).not.toBe('HUAWEI');
      expect(seenBrands.has(brand)).toBe(false);
      seenBrands.add(brand);
      const e = byGroup.get(groupKeyOf(sel.modelId, sel.romram));
      expect(e?.tier).toBe(ownEntry.tier);
      expect(e?.price.usd).not.toBeNull();
    }
    // 每个品牌只 1 款、价格都是该品牌同档最近的
    for (const sel of matches) {
      const brand = brandOfModel(sel.modelId);
      const e = byGroup.get(groupKeyOf(sel.modelId, sel.romram))!;
      const nearest = [...byGroup.values()]
        .filter((x) => brandOfModel(x.sel.modelId) === brand && x.tier === ownEntry.tier && x.price.usd != null)
        .sort((a, b) => Math.abs(a.price.usd! - ownEntry.price.usd!) - Math.abs(b.price.usd! - ownEntry.price.usd!))[0];
      expect(modelNameOf(nearest.sel.modelId)).toBe(modelNameOf(sel.modelId));
      expect(Math.abs(e.price.usd! - ownEntry.price.usd!)).toBeCloseTo(Math.abs(nearest.price.usd! - ownEntry.price.usd!), 6);
    }
  });

  itPage('模板存取：writeBenchTemplates / readBenchTemplates 往返', () => {
    const tpl: BenchComp[] = [{ brand: 'A', model: 'M1', cat1: '8+256GB', cat2: '', romram: '8+256GB', usd: 100 }];
    writeBenchTemplates({ [benchTplScopeKey('RU', ' wearable')]: [{ name: 'T', comps: tpl.map((c) => ({ brand: c.brand, model: c.model, cat1: c.cat1, cat2: c.cat2 })) }] });
    expect(readBenchTemplates()['RU| wearable']?.[0]?.comps[0]?.model).toBe('M1');
  });
});
