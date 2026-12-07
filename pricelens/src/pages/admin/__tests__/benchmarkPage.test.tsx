// 竞品对标页组件回归（Direction B · 二维规格对标矩阵）：真实产品主数据 + 合成对标行（mock adminApi）。
// 验证：二维矩阵行（我司按系列分组规格）与纯竞品品牌列（彻底排除华为）、点击交叉格弹右侧规格抽屉、
// 勾选即改草稿、芯片 × 移除、按规格粒度独立保存不波及同型号其他规格、一键近价补齐空白格、只读模式、全部纯函数。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp, ConfigProvider } from 'antd';

const h = vi.hoisted(() => ({
  rows: [] as Record<string, string>[],
  main: null as null | { brand: string; model: string; cat1: string; cat2: string; romram: string },
  multiMain: null as null | {
    brand: string;
    model: string;
    specs: { cat1: string; cat2: string; romram: string }[];
  },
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

import BenchmarkPage, {
  compsToRows,
  readBenchTemplates,
  tierNearestMatches,
  writeBenchTemplates,
  benchTplScopeKey,
  type BenchComp,
} from '../BenchmarkPage';
import { currentPricesByGroup, groupKeyOf } from '../../../dataModel/tierPrice';
import { brandOfModel, modelNameOf } from '../../../components/ProductCascader/tree';

const itPage = (name: string, fn: () => void | Promise<void>): void => it(name, fn, 30000);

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
      <ConfigProvider button={{ autoInsertSpace: false }}>
        <BenchmarkPage canEdit={canEdit} />
      </ConfigProvider>
    </AntdApp>,
  );
  await waitFor(() => {
    expect(document.querySelector('[data-testid="bench-main-row"]')).not.toBeNull();
  }, { timeout: 8000 });
};

const findMainRow = async (model: string, spec?: string): Promise<HTMLElement> =>
  waitFor(() => {
    const el = screen
      .getAllByTestId('bench-main-row')
      .find((r) => r.textContent?.includes(model) && (!spec || r.textContent?.includes(spec)));
    expect(el, `矩阵应有主品行 ${model}${spec ? ` ${spec}` : ''}`).toBeTruthy();
    return el!;
  });

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { configurable: true, value: makeStorage() });
  h.calls.length = 0;
});

afterEach(() => {
  cleanup();
});

describe('竞品对标页（Direction B 二维矩阵）', () => {
  itPage('矩阵渲染：纯竞品品牌列彻底排除华为，交叉格展示已配竞品芯片与数量', async () => {
    expect(h.main).toBeTruthy();
    await renderPage();
    // 竞品列头中绝对不能出现 HUAWEI
    expect(document.querySelector('[data-testid="bench-col-HUAWEI"]')).toBeNull();
    expect(document.querySelector(`[data-testid="bench-col-${h.comps[0].brand}"]`)).not.toBeNull();
    expect(document.querySelector(`[data-testid="bench-col-${h.comps[1].brand}"]`)).not.toBeNull();

    const row = await findMainRow(h.main!.model, h.main!.cat1);
    expect(within(row).getByTestId('bench-main-compcount').textContent).toContain('已配 2');
    const chips = within(row).getAllByTestId('bench-comp-chip');
    expect(chips.length).toBe(2);
    expect(row.textContent).toContain(h.comps[0].model);
    expect(row.textContent).toContain(h.comps[1].model);
  });

  itPage('点击交叉格弹出右侧抽屉：勾选/取消立即更新草稿并支持放弃与保存', async () => {
    await renderPage();
    const row = await findMainRow(h.main!.model, h.main!.cat1);
    const cell = row.querySelector<HTMLElement>(`[data-testid="bench-matrix-cell"][data-brand="${h.comps[0].brand}"] .lpl-bench-cell`);
    expect(cell).not.toBeNull();
    fireEvent.click(cell!);

    const drawer = await screen.findByTestId('bench-spec-drawer');
    const candidates = within(drawer).getAllByTestId('bench-drawer-candidate');
    expect(candidates.length).toBeGreaterThan(0);

    // 取消勾选已配的第一个竞品，或勾选一个未选候选（严格 1 品牌 1 款：选未选候选时替换同品牌原配）
    const unselected = candidates.find((el) => !within(el).getByRole('checkbox').hasAttribute('checked') && !(within(el).getByRole('checkbox') as HTMLInputElement).checked);
    const target = unselected ?? candidates[0];
    const targetCompKey = target.getAttribute('data-comp-key');
    fireEvent.click(within(target).getByRole('checkbox'));

    await waitFor(() => {
      expect(screen.getByTestId('admin-dirty-bar').textContent).toContain('1 个主品规格');
    });

    // 保存提交 writeRows
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(h.calls.length).toBe(1));
    const call = h.calls[0];
    expect(call.reason).toContain('对标表');
    expect(call.deletes.sort()).toEqual(['B9000001', 'B9000002']);
    expect(call.upserts.length).toBe(unselected ? 2 : 1);
    if (unselected) {
      const brandRows = call.upserts.filter((r) => r['竞品品牌'] === h.comps[0].brand);
      expect(brandRows).toHaveLength(1);
      expect([brandRows[0]['竞品品牌'], brandRows[0]['竞品型号'], brandRows[0]['竞品配置1'], brandRows[0]['竞品配置2']].join('\u001f')).toBe(targetCompKey);
    }
    for (const r of call.upserts) expect(r['行ID']).toBeUndefined();
    await waitFor(() => expect(screen.queryByTestId('admin-dirty-bar')).toBeNull());
  });

  itPage('芯片行内 × 移除并放弃还原', async () => {
    await renderPage();
    const row = await findMainRow(h.main!.model, h.main!.cat1);
    const removeBtns = within(row).getAllByRole('button', { name: /^移除 / });
    fireEvent.click(removeBtns[0]);
    await waitFor(() => {
      expect(within(row).getByTestId('bench-main-compcount').textContent).toContain('已配 1');
      expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    });
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: '放弃' }));
    await waitFor(() => {
      expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
      expect(within(row).getByTestId('bench-main-compcount').textContent).toContain('已配 2');
    });
  });

  itPage('批量操作：勾选空主品行 → 一键近价补齐空白格', async () => {
    await renderPage();
    const emptyRow = screen
      .getAllByTestId('bench-main-row')
      .find((r) => within(r).getByTestId('bench-main-compcount').textContent?.includes('已配 0'));
    if (!emptyRow) return;
    fireEvent.click(within(emptyRow).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '按档位自动配' }));
    await waitFor(() => {
      const text = within(emptyRow).getByTestId('bench-main-compcount').textContent ?? '';
      expect(text).not.toContain('已配 0');
    });
  });

  itPage('按规格粒度独立保存：改第 2 规格不波及同型号第 1 规格', async () => {
    expect(h.multiMain).toBeTruthy();
    expect(h.multiComp).toBeTruthy();
    await renderPage();
    const tabRadio = within(screen.getByText('平板').closest('.ant-segmented-item') as HTMLElement).getByRole('radio');
    fireEvent.click(tabRadio);
    const [sp0, sp1] = h.multiMain!.specs;
    await waitFor(() => {
      const sameRows = screen.getAllByTestId('bench-main-row').filter((r) => r.textContent?.includes(h.multiMain!.model));
      expect(sameRows.length).toBeGreaterThanOrEqual(2);
      expect(sameRows.some((r) => r.textContent?.includes(sp0.cat1))).toBe(true);
      expect(sameRows.some((r) => r.textContent?.includes(sp1.cat1))).toBe(true);
    });

    const row2 = await findMainRow(h.multiMain!.model, sp1.cat1);
    const cell2 = row2.querySelector<HTMLElement>(`[data-testid="bench-matrix-cell"][data-brand="${h.multiComp!.brand}"] .lpl-bench-cell`);
    expect(cell2).not.toBeNull();
    fireEvent.click(cell2!);

    const drawer = await screen.findByTestId('bench-spec-drawer');
    const cands = within(drawer).getAllByTestId('bench-drawer-candidate');
    const targetSpec = h.multiComp!.specs[0].cat1;
    const cand = cands.find((c) => c.textContent?.includes(h.multiComp!.model) && c.textContent?.includes(targetSpec));
    expect(cand).toBeTruthy();
    fireEvent.click(within(cand!).getByRole('checkbox'));

    await waitFor(() => expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy());
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(h.calls.length).toBe(1));
    const call = h.calls[0];
    // 只删第 2 规格旧行 B9000102，不动第 1 规格 B9000101
    expect(call.deletes).toEqual(['B9000102']);
    expect(call.upserts.every((r) => r['主型号'] === h.multiMain!.model && r['主配置1'] === sp1.cat1)).toBe(true);
  });

  itPage('只读模式：无勾选框 / 无批量按钮 / 无移除与保存条', async () => {
    await renderPage(false);
    const row = await findMainRow(h.main!.model, h.main!.cat1);
    expect(screen.queryByRole('checkbox', { name: new RegExp(`选择主品 ${h.main!.model}`) })).toBeNull();
    expect(screen.queryByRole('button', { name: '一键近价补齐空白格' })).toBeNull();
    expect(screen.queryByRole('button', { name: '按档位自动配' })).toBeNull();
    expect(within(row).queryAllByRole('button', { name: /^移除 / })).toHaveLength(0);
    expect(within(row).getAllByTestId('bench-comp-chip')).toHaveLength(2);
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

  itPage('系列分组头拆分双格：首列 sticky left:0 不随横向滚动消失，其余列由空白 td 补齐', async () => {
    await renderPage();
    const headers = screen.getAllByTestId('bench-series-header');
    expect(headers.length).toBeGreaterThan(0);
    for (const td of headers) {
      expect(td.style.position).toBe('sticky');
      expect(td.style.left).toBe('0px');
      expect(td.getAttribute('colspan')).toBeNull();
      const tr = td.closest('tr')!;
      const tds = tr.querySelectorAll('td');
      expect(tds.length).toBe(2);
      expect(Number(tds[1].getAttribute('colspan'))).toBeGreaterThan(0);
    }
  });

  itPage('严格 1 品牌 1 款：同品牌换选替代旧配、再点清空，并支持收口历史多款旧数据', async () => {
    const { dimProduct, factPriceWeekly } = await import('../../../data');
    const cc = 'AE';
    const priced = (sku: string): boolean => factPriceWeekly.some((f) => f.sku_id === sku && f.country_code === cc && f.price_usd != null);
    const brandSpecs = dimProduct.filter((p) => !p.is_own && p.industry === 'phone' && p.brand === h.comps[0].brand && p.countries.includes(cc) && priced(p.sku_id));
    const uniqueSpecs = brandSpecs.filter((p, i, arr) => arr.findIndex((x) => x.model_name === p.model_name && (x.cat1 ?? '') === (p.cat1 ?? '') && (x.cat2 ?? '') === (p.cat2 ?? '')) === i);
    if (uniqueSpecs.length < 2) return;

    const savedRows = [...h.rows];
    try {
      // 注入同品牌第 2 款历史行，模拟历史多配
      h.rows = [
        ...savedRows,
        {
          行ID: 'B9000999',
          国家: cc,
          主品牌: h.main!.brand,
          主型号: h.main!.model,
          主配置1: h.main!.cat1,
          主配置2: h.main!.cat2,
          主配置3: '',
          主配置4: '',
          对标次序: '9',
          竞品品牌: uniqueSpecs[1].brand,
          竞品型号: uniqueSpecs[1].model_name,
          竞品配置1: uniqueSpecs[1].cat1 ?? '',
          竞品配置2: uniqueSpecs[1].cat2 ?? '',
          竞品配置3: '',
          竞品配置4: '',
        },
      ];
      await renderPage();
      const row = await findMainRow(h.main!.model, h.main!.cat1);
      const cellTd = row.querySelector<HTMLElement>(`[data-testid="bench-matrix-cell"][data-brand="${h.comps[0].brand}"]`)!;
      expect(within(cellTd).getByTestId('bench-legacy-multi').textContent).toContain('历史多款');
      expect(within(cellTd).getAllByTestId('bench-comp-chip')).toHaveLength(2);

      // 点进抽屉任选一款替代 → 立即收口为 1 款
      fireEvent.click(cellTd.querySelector('.lpl-bench-cell')!);
      const drawer = await screen.findByTestId('bench-spec-drawer');
      const candidates = within(drawer).getAllByTestId('bench-drawer-candidate');
      const third = candidates.find((el) => !(within(el).getByRole('checkbox') as HTMLInputElement).checked) ?? candidates[0];
      fireEvent.click(within(third).getByRole('checkbox'));
      await waitFor(() => {
        expect(within(cellTd).queryByTestId('bench-legacy-multi')).toBeNull();
        expect(within(cellTd).getAllByTestId('bench-comp-chip')).toHaveLength(1);
      });

      // 再次点击同一已选规格 → 清空该品牌对标
      const selectedNow = within(drawer).getAllByTestId('bench-drawer-candidate').find((el) => (within(el).getByRole('checkbox') as HTMLInputElement).checked)!;
      fireEvent.click(within(selectedNow).getByRole('checkbox'));
      await waitFor(() => {
        expect(within(cellTd).queryAllByTestId('bench-comp-chip')).toHaveLength(0);
      });
    } finally {
      h.rows = savedRows;
    }
  });
});
