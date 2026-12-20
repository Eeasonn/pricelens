// 竞品对标页组件回归（Direction B · 纯多国配置二维规格对标矩阵）：真实产品主数据 + 合成对标行（mock adminApi）。
// 验证：删除单国入口（无 bench-scope-mode / bench-country-box）、默认全选启用国家（bench-multi-countries）、
// 二维矩阵行（我司按系列分组规格）与纯竞品品牌列（彻底排除华为）、点击交叉格弹右侧规格抽屉、
// 勾选即改草稿、芯片 × 移除、按规格粒度独立保存不波及同型号其他规格、一键近价补齐空白格、只读模式、全部纯函数。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp, ConfigProvider } from 'antd';
import { dimRegion } from '../../../data';

const h = vi.hoisted(() => ({
  rows: [] as Record<string, string>[],
  enabledCcs: [] as string[],
  mainCcs: [] as string[],
  main: null as null | { brand: string; model: string; cat1: string; cat2: string; romram: string; modelId: string },
  multiMain: null as null | {
    brand: string;
    model: string;
    modelId: string;
    specs: { cat1: string; cat2: string; romram: string; ccs: string[] }[];
  },
  multiComp: null as null | {
    brand: string;
    model: string;
    specs: { cat1: string; cat2: string; romram: string }[];
  },
  comps: [] as { brand: string; model: string; cat1: string; cat2: string; romram: string; modelId: string }[],
  calls: [] as { upserts: Record<string, string>[]; deletes: string[]; reason: string }[],
}));

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  const { dimProduct, dimRegion } = await import('../../../data');
  const { currentPricesByGroup, groupKeyOf } = await import('../../../dataModel/tierPrice');
  const enabledCcs = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort).map((r) => r.country_code);
  h.enabledCcs = enabledCcs;
  const phoneByCc = new Map(enabledCcs.map((c) => [c, currentPricesByGroup('phone', c)]));
  const tabletByCc = new Map(enabledCcs.map((c) => [c, currentPricesByGroup('tablet', c)]));
  const pricedCcsOf = (byCc: Map<string, ReadonlyMap<string, { price: { usd: number | null } }>>, modelId: string, romram: string) =>
    enabledCcs.filter((c) => byCc.get(c)?.get(groupKeyOf(modelId, romram))?.price.usd != null);

  // 选一个在启用国家中有价的我司手机规格，以及 2 个在其覆盖国中至少有价交集的竞品品牌
  let mainP: (typeof dimProduct)[number] | null = null;
  let mainCcs: string[] = [];
  let pickedComps: (typeof dimProduct)[number][] = [];
  for (const p of dimProduct) {
    if (!p.is_own || p.industry !== 'phone') continue;
    const ccs = pricedCcsOf(phoneByCc, p.model_id, p.romram);
    if (!ccs.length) continue;
    const comps = ['APPLE', 'SAMSUNG', 'XIAOMI']
      .map((b) =>
        dimProduct.find(
          (cp) =>
            !cp.is_own &&
            cp.industry === 'phone' &&
            cp.brand === b &&
            ccs.some((c) => phoneByCc.get(c)?.get(groupKeyOf(cp.model_id, cp.romram))?.price.usd != null),
        ),
      )
      .filter((cp): cp is (typeof dimProduct)[number] => cp != null)
      .slice(0, 2);
    if (comps.length >= 2) {
      mainP = p;
      mainCcs = ccs;
      pickedComps = comps;
      break;
    }
  }
  if (mainP && pickedComps.length >= 2) {
    h.mainCcs = mainCcs;
    h.main = {
      brand: mainP.brand,
      model: mainP.model_name,
      cat1: mainP.cat1 ?? '',
      cat2: mainP.cat2 ?? '',
      romram: mainP.romram,
      modelId: mainP.model_id,
    };
    h.comps = pickedComps.map((c) => ({
      brand: c.brand,
      model: c.model_name,
      cat1: c.cat1 ?? '',
      cat2: c.cat2 ?? '',
      romram: c.romram,
      modelId: c.model_id,
    }));
    // 为主品所有有价覆盖国写入一致对标行（模拟跨国一致状态，展示清晰芯片）
    h.rows = mainCcs.flatMap((c) =>
      h.comps.map((comp, i) => ({
        行ID: `B9000_${c}_${i + 1}`,
        国家: c,
        主品牌: h.main!.brand,
        主型号: h.main!.model,
        主配置1: h.main!.cat1,
        主配置2: h.main!.cat2,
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

  // 平板双规格主品 + 双规格竞品（验证按规格粒度独立保存，按 cat1|cat2 去重确保对标表维度可区分）
  const tabletOwnMap = new Map<string, (typeof dimProduct)[number][]>();
  for (const p of dimProduct) {
    if (!p.is_own || p.industry !== 'tablet') continue;
    if (pricedCcsOf(tabletByCc, p.model_id, p.romram).length === 0) continue;
    const arr = tabletOwnMap.get(p.model_id) ?? [];
    const attrKey = `${(p.cat1 ?? '').trim()}|${(p.cat2 ?? '').trim()}`;
    if (!arr.some((x) => `${(x.cat1 ?? '').trim()}|${(x.cat2 ?? '').trim()}` === attrKey)) arr.push(p);
    tabletOwnMap.set(p.model_id, arr);
  }
  const tabletCompMap = new Map<string, (typeof dimProduct)[number][]>();
  for (const p of dimProduct) {
    if (p.is_own || p.industry !== 'tablet') continue;
    if (pricedCcsOf(tabletByCc, p.model_id, p.romram).length === 0) continue;
    const arr = tabletCompMap.get(p.model_id) ?? [];
    const attrKey = `${(p.cat1 ?? '').trim()}|${(p.cat2 ?? '').trim()}`;
    if (!arr.some((x) => `${(x.cat1 ?? '').trim()}|${(x.cat2 ?? '').trim()}` === attrKey)) arr.push(p);
    tabletCompMap.set(p.model_id, arr);
  }
  outerTablet: for (const ownArr of tabletOwnMap.values()) {
    if (ownArr.length < 2) continue;
    const sp0Ccs = pricedCcsOf(tabletByCc, ownArr[0].model_id, ownArr[0].romram);
    const sp1Ccs = pricedCcsOf(tabletByCc, ownArr[1].model_id, ownArr[1].romram);
    for (const compArr of tabletCompMap.values()) {
      if (compArr.length < 2) continue;
      // 确保 compArr[0] 在 sp1Ccs 中至少有 1 国有价，这样把 sp1 改配为 compArr[0] 时能落盘写入
      const comp0OverlapSp1 = sp1Ccs.some((c) => tabletByCc.get(c)?.get(groupKeyOf(compArr[0].model_id, compArr[0].romram))?.price.usd != null);
      if (!comp0OverlapSp1) continue;
      h.multiMain = {
        brand: ownArr[0].brand,
        model: ownArr[0].model_name,
        modelId: ownArr[0].model_id,
        specs: [
          { cat1: (ownArr[0].cat1 ?? '').trim(), cat2: (ownArr[0].cat2 ?? '').trim(), romram: ownArr[0].romram, ccs: sp0Ccs },
          { cat1: (ownArr[1].cat1 ?? '').trim(), cat2: (ownArr[1].cat2 ?? '').trim(), romram: ownArr[1].romram, ccs: sp1Ccs },
        ],
      };
      h.multiComp = {
        brand: compArr[0].brand,
        model: compArr[0].model_name,
        specs: compArr.slice(0, 2).map((p) => ({ cat1: (p.cat1 ?? '').trim(), cat2: (p.cat2 ?? '').trim(), romram: p.romram })),
      };
      h.multiMain.specs.forEach((sp, idx) => {
        const cmp = h.multiComp!.specs[idx % h.multiComp!.specs.length];
        for (const c of sp.ccs) {
          h.rows.push({
            行ID: `B9001_${idx + 1}_${c}`,
            国家: c,
            主品牌: h.multiMain!.brand,
            主型号: h.multiMain!.model,
            主配置1: sp.cat1,
            主配置2: sp.cat2,
            主配置3: ownArr[idx].cat3 ?? '',
            主配置4: ownArr[idx].cat4 ?? '',
            主配置5: ownArr[idx].cat5 ?? '',
            对标次序: '1',
            竞品品牌: h.multiComp!.brand,
            竞品型号: h.multiComp!.model,
            竞品配置1: cmp.cat1,
            竞品配置2: cmp.cat2,
            竞品配置3: compArr[idx].cat3 ?? '',
            竞品配置4: compArr[idx].cat4 ?? '',
            竞品配置5: compArr[idx].cat5 ?? '',
          });
        }
      });
      break outerTablet;
    }
  }

  return {
    ...actual,
    fetchAllRows: vi.fn(async () => ({ total: h.rows.length, rows: [...h.rows], columns: [] })),
    writeRows: vi.fn(async (_t: unknown, upserts: Record<string, string>[], deletes: string[], reason: string) => {
      h.calls.push({ upserts: JSON.parse(JSON.stringify(upserts)) as Record<string, string>[], deletes: [...deletes], reason });
      return { results: [], summary: { update: 0, new: upserts.length, unchanged: 0, error: 0 }, backupId: 'BK9000001', deleted: deletes.length };
    }),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
  };
});

import BenchmarkPage, {
  compKeyOf,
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

const renderPage = async (canEdit = true, scopeCountry?: string): Promise<void> => {
  render(
    <AntdApp>
      <ConfigProvider button={{ autoInsertSpace: false }}>
        <BenchmarkPage canEdit={canEdit} scopeCountry={scopeCountry} />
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

describe('竞品对标页（Direction B 纯多国二维矩阵）', () => {
  itPage('纯多国模式：删除单国切换与单国选择器，即使传入 scopeCountry 仍默认全选所有启用国家', async () => {
    await renderPage(true, h.enabledCcs[0]);
    expect(screen.queryByTestId('bench-scope-mode')).toBeNull();
    expect(screen.queryByTestId('bench-country-box')).toBeNull();
    expect(screen.getByTestId('bench-multi-countries')).toBeTruthy();
    expect((screen.getByTestId('bench-select-all-countries') as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.textContent).toContain(`多国配置（${h.enabledCcs.length} 国）`);
  });

  itPage('多国选择支持完整国家代码搜索，保留多选模型', async () => {
    await renderPage();
    fireEvent.mouseDown(within(screen.getByTestId('bench-multi-countries')).getByRole('combobox'));
    fireEvent.change(screen.getByRole('combobox', { name: '多国选择' }), { target: { value: 'my' } });
    const otherName = dimRegion.find((r) => r.country_code === 'SA')?.country_name ?? '沙特';
    expect(screen.queryByRole('option', { name: otherName })).toBeNull();
    fireEvent.click(await screen.findByRole('option', { name: '马来西亚' }));
    await waitFor(() => expect(document.body.textContent).toContain(`多国配置（${h.enabledCcs.length - 1} 国）`));
  });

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

  itPage('点击交叉格弹出右侧抽屉：勾选/取消立即更新草稿并支持多国确认保存，抽屉空态支持一键清空筛选', async () => {
    await renderPage();
    const row = await findMainRow(h.main!.model, h.main!.cat1);
    const cell = row.querySelector<HTMLElement>(`[data-testid="bench-matrix-cell"][data-brand="${h.comps[0].brand}"] .lpl-bench-cell`);
    expect(cell).not.toBeNull();
    fireEvent.click(cell!);

    const drawer = await screen.findByTestId('bench-spec-drawer');
    const candidates = within(drawer).getAllByTestId('bench-drawer-candidate');
    expect(candidates.length).toBeGreaterThan(0);

    // 验证抽屉搜索空态与「清空筛选」复位按钮
    const drawerSearch = within(drawer).getByLabelText('抽屉内搜索竞品');
    fireEvent.change(drawerSearch, { target: { value: '__NO_SUCH_COMP__' } });
    expect(await within(drawer).findByText(/当前筛选下无匹配的/)).toBeTruthy();
    fireEvent.click(within(drawer).getByRole('button', { name: '清空筛选' }));
    await waitFor(() => expect(within(drawer).getAllByTestId('bench-drawer-candidate').length).toBe(candidates.length));

    // 取消勾选已配的第一个竞品（所有主品有价国均适用清空该品牌）
    const selectedCand = within(drawer)
      .getAllByTestId('bench-drawer-candidate')
      .find((el) => (within(el).getByRole('checkbox') as HTMLInputElement).checked)!;
    expect(selectedCand).toBeTruthy();
    fireEvent.click(within(selectedCand).getByRole('checkbox'));

    await waitFor(() => {
      expect(screen.getByTestId('admin-dirty-bar').textContent).toContain('1 个主品规格');
    });

    // 保存弹出多国确认框 → 点「确认保存」提交 writeRows
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: '保存' }));
    const confirmBox = await screen.findByTestId('bench-multi-save-confirm');
    expect(confirmBox.textContent).toContain(`将同步写入 ${h.mainCcs.length} 个国家`);
    fireEvent.click(screen.getByRole('button', { name: '确认保存' }));

    await waitFor(() => expect(h.calls.length).toBe(1));
    const call = h.calls[0];
    expect(call.reason).toContain('对标表');
    const expectedDeletes = h.mainCcs.flatMap((c) => [`B9000_${c}_1`, `B9000_${c}_2`]).sort();
    expect(call.deletes.sort()).toEqual(expectedDeletes);
    // 保留未改动的第 2 品牌，移除已取消的第 1 品牌
    expect(call.upserts.length).toBe(h.mainCcs.length);
    expect(call.upserts.every((r) => r['竞品品牌'] === h.comps[1].brand)).toBe(true);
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
    expect(await screen.findByText('放弃 1 个主品规格的竞品配置待保存修改？')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
    expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy();
    expect(within(row).getByTestId('bench-main-compcount').textContent).toContain('已配 1');

    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: '放弃' }));
    fireEvent.click(await screen.findByRole('button', { name: '放弃修改' }));
    await waitFor(() => {
      expect(screen.queryByTestId('admin-dirty-bar')).toBeNull();
      expect(within(row).getByTestId('bench-main-compcount').textContent).toContain('已配 2');
    });
  });

  itPage('批量操作：勾选空主品行 → 按档位自动配', async () => {
    await renderPage();
    const emptyRow = screen
      .getAllByTestId('bench-main-row')
      .find((r) => within(r).getByTestId('bench-main-compcount').textContent?.includes('未配'));
    if (!emptyRow) return;
    fireEvent.click(within(emptyRow).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '按档位自动配' }));
    await waitFor(() => {
      const text = within(emptyRow).getByTestId('bench-main-compcount').textContent ?? '';
      expect(text).not.toContain('未配');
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

    const expectedRow2Key = `${h.multiMain!.modelId}|${sp1.romram.replace(/\s+/g, '')}`;
    const row2 = await waitFor(() => {
      const r = screen.getAllByTestId('bench-main-row').find((el) => el.getAttribute('data-unit-key') === expectedRow2Key);
      expect(r).toBeTruthy();
      return r!;
    });
    const cell2 = row2.querySelector<HTMLElement>(`[data-testid="bench-matrix-cell"][data-brand="${h.multiComp!.brand}"] .lpl-bench-cell`);
    expect(cell2).not.toBeNull();
    fireEvent.click(cell2!);

    const drawer = await screen.findByTestId('bench-spec-drawer');
    const cands = within(drawer).getAllByTestId('bench-drawer-candidate');
    const targetCompKey = compKeyOf({
      brand: h.multiComp!.brand,
      model: h.multiComp!.model,
      cat1: h.multiComp!.specs[0].cat1,
      cat2: h.multiComp!.specs[0].cat2,
    });
    const cand = cands.find((c) => c.getAttribute('data-comp-key') === targetCompKey);
    expect(cand).toBeTruthy();
    fireEvent.click(within(cand!).getByRole('checkbox'));

    await waitFor(() => expect(screen.getByTestId('admin-dirty-bar')).toBeTruthy());
    fireEvent.click(within(screen.getByTestId('admin-dirty-bar')).getByRole('button', { name: '保存' }));
    await screen.findByTestId('bench-multi-save-confirm');
    fireEvent.click(screen.getByRole('button', { name: '确认保存' }));
    await waitFor(() => expect(h.calls.length).toBe(1));
    const call = h.calls[0];
    // 只删第 2 规格旧行 B9001_2_*，不动第 1 规格 B9001_1_*
    expect(call.deletes.length).toBeGreaterThan(0);
    expect(call.deletes.every((id) => id.startsWith('B9001_2_'))).toBe(true);
    expect(call.upserts.every((r) => r['主型号'] === h.multiMain!.model && r['主配置1'] === sp1.cat1)).toBe(true);
    const previous = h.rows.find((r) => r['行ID'].startsWith('B9001_2_'))!;
    expect(call.upserts.every((r) => r['主配置3'] === previous['主配置3'] && r['主配置5'] === previous['主配置5'])).toBe(true);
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
    const { dimProduct } = await import('../../../data');
    const byCc = new Map(h.enabledCcs.map((c) => [c, currentPricesByGroup('phone', c)]));
    const brandSpecs = dimProduct.filter(
      (p) =>
        !p.is_own &&
        p.industry === 'phone' &&
        p.brand === h.comps[0].brand &&
        (p.model_name !== h.comps[0].model || (p.cat1 ?? '') !== h.comps[0].cat1) &&
        h.enabledCcs.some((c) => byCc.get(c)?.get(groupKeyOf(p.model_id, p.romram))?.price.usd != null),
    );
    if (brandSpecs.length < 1) return;
    const secondSpec = brandSpecs[0];

    const savedRows = [...h.rows];
    try {
      // 为主品所有有价覆盖国注入同品牌第 2 款历史行，模拟跨国一致的历史多配
      h.rows = [
        ...savedRows,
        ...h.mainCcs.map((c) => ({
          行ID: `B9000999_${c}`,
          国家: c,
          主品牌: h.main!.brand,
          主型号: h.main!.model,
          主配置1: h.main!.cat1,
          主配置2: h.main!.cat2,
          主配置3: '',
          主配置4: '',
          对标次序: '9',
          竞品品牌: secondSpec.brand,
          竞品型号: secondSpec.model_name,
          竞品配置1: secondSpec.cat1 ?? '',
          竞品配置2: secondSpec.cat2 ?? '',
          竞品配置3: '',
          竞品配置4: '',
        })),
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
