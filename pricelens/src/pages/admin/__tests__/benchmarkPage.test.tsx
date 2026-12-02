// 竞品对标页组件回归（2026-12-02 重做）：真实产品主数据 + 合成对标行（mock adminApi）。
// 验证：主品列表与当前主品、竞品次序（上移 / 下移）、批量套用、模板（存 / 套）、
// 保存时写入的行（旧行删除 + 新行新增、对标次序 1..n）、只读模式。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp, ConfigProvider } from 'antd';

const h = vi.hoisted(() => ({
  rows: [] as Record<string, string>[],
  main: null as null | { brand: string; model: string; cat1: string; cat2: string; romram: string },
  /** 同型号 ≥2 个有价规格的主品（测按规格粒度独立配置与保存） */
  multiMain: null as null | {
    brand: string;
    model: string;
    specs: { cat1: string; cat2: string; romram: string }[];
  },
  /** 同型号 ≥2 个有价规格的竞品（测行内规格下拉切换竞品规格） */
  multiComp: null as null | {
    brand: string;
    model: string;
    specs: { cat1: string; cat2: string; romram: string }[];
  },
  comps: [] as { brand: string; model: string; cat1: string; cat2: string; romram: string }[],
  calls: [] as { upserts: Record<string, string>[]; deletes: string[]; reason: string }[],
}));

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  const { dimProduct, factPriceWeekly } = await import('../../../data');
  const cc = 'AE';
  const priced = (sku: string): boolean => factPriceWeekly.some((f) => f.sku_id === sku && f.country_code === cc && f.price_usd != null);
  const byModelSpecs = (industry: string, own: boolean) => {
    const map = new Map<string, (typeof dimProduct)[number][]>();
    for (const p of dimProduct) {
      if (p.is_own !== own || p.industry !== industry || !p.countries.includes(cc) || !priced(p.sku_id)) continue;
      const arr = map.get(p.model_id) ?? [];
      if (!arr.some((x) => x.romram === p.romram)) arr.push(p);
      map.set(p.model_id, arr);
    }
    return map;
  };
  // AE 平板有多个双规格我司型号与双规格竞品型号（用于测按规格粒度独立配置与保存）
  const ownMap = byModelSpecs('tablet', true);
  const compMap = byModelSpecs('tablet', false);
  const multiOwnEntry = [...ownMap.values()].find((arr) => arr.length >= 2) ?? null;
  const multiCompEntry = [...compMap.values()].find((arr) => arr.length >= 2) ?? null;
  const mainP = dimProduct.find((p) => p.is_own && p.industry === 'phone' && p.countries.includes(cc) && priced(p.sku_id));
  const comps = ['APPLE', 'SAMSUNG', 'XIAOMI']
    .map((b) => dimProduct.find((p) => !p.is_own && p.industry === 'phone' && p.brand === b && p.countries.includes(cc) && priced(p.sku_id)))
    .filter((p): p is (typeof dimProduct)[number] => p != null)
    .slice(0, 2);
  if (mainP && comps.length >= 2) {
    h.main = { brand: mainP.brand, model: mainP.model_name, cat1: mainP.cat1 ?? '', cat2: mainP.cat2 ?? '', romram: mainP.romram };
    h.comps = comps.map((c) => ({ brand: c.brand, model: c.model_name, cat1: c.cat1 ?? '', cat2: c.cat2 ?? '', romram: c.romram }));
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
  if (multiOwnEntry && multiCompEntry) {
    h.multiMain = {
      brand: multiOwnEntry[0].brand,
      model: multiOwnEntry[0].model_name,
      specs: multiOwnEntry.slice(0, 2).map((p) => ({ cat1: p.cat1 ?? '', cat2: p.cat2 ?? '', romram: p.romram })),
    };
    h.multiComp = {
      brand: multiCompEntry[0].brand,
      model: multiCompEntry[0].model_name,
      specs: multiCompEntry.slice(0, 2).map((p) => ({ cat1: p.cat1 ?? '', cat2: p.cat2 ?? '', romram: p.romram })),
    };
    // 给多规格主品的第 1、第 2 规格分别配不同的竞品规格（若与 h.main 同型号同规格则避免重复）
    const sameAsMain = (s: { cat1: string; cat2: string }) =>
      h.main && h.main.model === h.multiMain!.model && h.main.cat1 === s.cat1 && h.main.cat2 === s.cat2;
    h.multiMain.specs.forEach((sp, idx) => {
      if (sameAsMain(sp)) return;
      const cmp = h.multiComp!.specs[idx % h.multiComp!.specs.length];
      h.rows.push({
        行ID: `B900010${idx + 1}`,
        国家: cc,
        主品牌: h.multiMain!.brand,
        主型号: h.multiMain!.model,
        主配置1: sp.cat1,
        主配置2: sp.cat2,
        主配置3: '',
        主配置4: '',
        对标次序: '1',
        竞品品牌: h.multiComp!.brand,
        竞品型号: h.multiComp!.model,
        竞品配置1: cmp.cat1,
        竞品配置2: cmp.cat2,
        竞品配置3: '',
        竞品配置4: '',
      });
    });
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

/** 点主品行使其成为当前主品（可指定规格 cat1 精确选中） */
const selectMain = async (model: string, spec?: string): Promise<HTMLElement> => {
  const row = await waitFor(() => {
    const el = screen
      .getAllByTestId('bench-main-row')
      .find((r) => r.textContent?.includes(model) && (!spec || r.textContent?.includes(spec)));
    expect(el, `左列表应有主品行 ${model}${spec ? ` ${spec}` : ''}`).toBeTruthy();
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
    const row = await selectMain(h.main!.model, h.main!.cat1);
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
    await selectMain(h.main!.model, h.main!.cat1);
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
    await selectMain(h.main!.model, h.main!.cat1);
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
    await selectMain(h.main!.model, h.main!.cat1);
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
    await selectMain(h.main!.model, h.main!.cat1);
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

  itPage('按规格粒度配置（2026-12-02 第十轮）：同型号多规格逐行独立展示、右侧可切规格、行内可换竞品规格且保存不波及同型号其他规格', async () => {
    expect(h.multiMain, 'AE 平板应有 ≥2 个有价规格的我司型号').toBeTruthy();
    expect(h.multiComp, 'AE 平板应有 ≥2 个有价规格的竞品型号').toBeTruthy();
    await renderPage();
    // 切到「平板」产业（AE 平板有多规格我司主品与多规格竞品）
    const tabRadio = within(screen.getByText('平板').closest('.ant-segmented-item') as HTMLElement).getByRole('radio');
    fireEvent.click(tabRadio);
    const [sp0, sp1] = h.multiMain!.specs;
    await waitFor(() => {
      const sameRows = screen.getAllByTestId('bench-main-row').filter((r) => r.textContent?.includes(h.multiMain!.model));
      expect(sameRows.length).toBeGreaterThanOrEqual(2);
      expect(sameRows.some((r) => r.textContent?.includes(sp0.cat1))).toBe(true);
      expect(sameRows.some((r) => r.textContent?.includes(sp1.cat1))).toBe(true);
    });

    // 选中第 1 规格 → 右侧标题栏出现同型号规格切换药丸，点第 2 规格切换
    await selectMain(h.multiMain!.model, sp0.cat1);
    const pills = within(screen.getByTestId('bench-main-spec-switch')).getAllByTestId('bench-main-spec-pill');
    expect(pills.length).toBeGreaterThanOrEqual(2);
    const pill2 = pills.find((p) => p.textContent?.includes(sp1.cat1));
    expect(pill2).toBeTruthy();
    fireEvent.click(pill2!);
    await waitFor(() => expect(pill2!.getAttribute('aria-pressed')).toBe('true'));

    // 在「已配竞品」里用行内规格下拉把竞品换到另一规格，再保存
    const selBox = screen.getByTestId('bench-comp-config-select').querySelector('.ant-select-selector');
    expect(selBox).not.toBeNull();
    fireEvent.mouseDown(selBox!);
    const targetSpec = h.multiComp!.specs[0].cat1;
    const optNodes = await screen.findAllByText((t) => t.includes(targetSpec));
    const targetOpt = optNodes.find((el) => el.closest('.ant-select-item-option'));
    expect(targetOpt).toBeTruthy();
    fireEvent.click(targetOpt!.closest('.ant-select-item-option')!);
    await waitFor(() => expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy());

    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(h.calls.length).toBe(1));
    const call = h.calls[0];
    // 只删第 2 规格的旧行 B9000102，不动第 1 规格的旧行
    expect(call.deletes).toEqual(['B9000102']);
    expect(call.upserts).toHaveLength(1);
    expect(call.upserts[0]['主型号']).toBe(h.multiMain!.model);
    expect(call.upserts[0]['主配置1']).toBe(sp1.cat1);
    expect(call.upserts[0]['竞品配置1']).toBe(targetSpec);
  });

  itPage('只读模式：无勾选 / 无批量 / 无保存', async () => {
    await renderPage(false);
    await selectMain(h.main!.model, h.main!.cat1);
    expect(screen.queryByRole('checkbox', { name: new RegExp(`选择主品 ${h.main!.model}`) })).toBeNull();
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
