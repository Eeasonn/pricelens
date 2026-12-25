// ============================================================
// 2026-12-13 公共模板跨国缺席产品编辑专项回归测试（方案 B）：
// · 列表态组卡：非本国在售型号显式展示「本国无数据」标签，且规格胶囊自动回退读取全产业规格树支持切换；
// · 工作区选品：「按档位」保持本国干净并展示「含 K 款他国产品 · 去按产品管理」一键跳级联；
//   「按产品」默认开启「含他国型号」，非本国型号显示「他国(N国)」标签，支持搜索、取消勾选后再找回与新增他国型号；
// · 按对标拆组防丢：编辑公共模板时点击拆组（列表组头 & 工作区底栏）绝不因 remapMainsForScope 剔除他国产品；
// · 公共 → 本国自洁：含部分非本国产品时内联提示并保存自动剔除；全部无本国数据时阻断存为本国空模板。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App as AntdApp } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FiltersProvider } from '../../../state/FiltersContext';
import type { MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { dimProduct } from '../../../data';
import { modelNameOf } from '../../ProductCascader/tree';
import { modelNameWithoutBrand } from '../../BrandMark';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';
import { readCombosByScope, saveScopedCombo } from '../combos';
import { selKey } from '../../../state/mainSelection';

const installStorage = (): void => {
  const w = window as unknown as { localStorage?: Storage };
  if (
    w.localStorage
    && typeof w.localStorage.setItem === 'function'
    && (() => {
      try {
        w.localStorage.setItem('__probe', '1');
        w.localStorage.removeItem('__probe');
        return true;
      } catch {
        return false;
      }
    })()
  ) {
    return;
  }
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
};

const mountFlyout = () =>
  render(
    <AntdApp>
      <FiltersProvider>
        <SlotUiProvider>
          <ProductPickerFlyout open onOpenChange={() => undefined}>
            <button type="button">产业与产品</button>
          </ProductPickerFlyout>
        </SlotUiProvider>
      </FiltersProvider>
    </AntdApp>,
  );

/** 在当前国（如 SA）查找有数据的型号配置 */
function findLocalPhoneSelections(cc: string, ownOnly?: boolean): ProductSelection[] {
  const rows = dimProduct.filter(
    (p) =>
      p.industry === 'phone'
      && p.countries.includes(cc)
      && p.romram !== '—'
      && (ownOnly == null || p.is_own === ownOnly),
  );
  const seen = new Set<string>();
  const out: ProductSelection[] = [];
  for (const r of rows) {
    const k = `${r.model_id}|${r.romram}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ modelId: r.model_id, romram: r.romram, skuIds: [r.sku_id] });
  }
  return out;
}

/** 查找在 cc 完全无数据、但在其他国家有数据的手机型号（优先找在全产业有 ≥2 个配置规格的型号） */
function findForeignOnlyModel(cc: string, ownOnly?: boolean): {
  modelId: string;
  specs: ProductSelection[];
} {
  const byModel = new Map<string, { inCc: boolean; isOwn: boolean; specs: Map<string, ProductSelection>; hasForeign: boolean }>();
  for (const p of dimProduct) {
    if (p.industry !== 'phone') continue;
    let entry = byModel.get(p.model_id);
    if (!entry) {
      entry = { inCc: false, isOwn: p.is_own, specs: new Map(), hasForeign: false };
      byModel.set(p.model_id, entry);
    }
    if (p.countries.includes(cc)) entry.inCc = true;
    if (p.countries.some((c) => c !== cc)) entry.hasForeign = true;
    const normRom = p.romram.replace(/\s+/g, '');
    if (!entry.specs.has(normRom)) {
      entry.specs.set(normRom, { modelId: p.model_id, romram: p.romram, skuIds: [p.sku_id] });
    }
  }
  const candidates = [...byModel.entries()]
    .filter(([, v]) => !v.inCc && v.hasForeign && (ownOnly == null || v.isOwn === ownOnly) && v.specs.size > 0)
    .map(([modelId, v]) => ({ modelId, specs: [...v.specs.values()] }))
    .sort((a, b) => b.specs.length - a.specs.length);
  if (!candidates.length) throw new Error(`未找到在 ${cc} 缺席的跨国手机型号`);
  return candidates[0];
}

beforeEach(() => {
  installStorage();
  window.history.replaceState(null, '', '/?p=dashboard&c=SA&i=phone');
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('公共模板跨国缺席产品编辑（方案 B）', () => {
  it('1) 列表态组卡：非本国型号显式展示「本国无数据」，且全产业多规格型号支持在组卡内直接切换规格写回公共模板', async () => {
    const localOwn = findLocalPhoneSelections('SA', true)[0];
    const foreignMulti = findForeignOnlyModel('SA');
    const card: MainProduct = {
      id: 'pub-card-1',
      main: localOwn,
      compares: [foreignMulti.specs[0]],
      auto: false,
    };
    saveScopedCombo({
      industry: 'phone',
      countryCode: 'RU',
      scope: 'public',
      label: '跨国旗舰公共模板',
      cards: [card],
    });

    mountFlyout();
    fireEvent.click(screen.getByTestId('picker-template-toggle'));
    const pubRow = await screen.findByTestId('template-row-public');
    fireEvent.click(within(pubRow).getByTestId('template-chip-edit'));

    await screen.findByTestId('template-edit-banner');
    const crossTags = screen.getAllByTestId('product-group-cross-country-tag');
    expect(crossTags.length).toBe(1);
    expect(crossTags[0].textContent).toBe('本国无数据');

    // 若该跨国型号在全产业有 ≥2 个配置规格，组卡内直接点击规格胶囊可切换到另一未选规格并保存
    let switchedRomram = foreignMulti.specs[0].romram;
    if (foreignMulti.specs.length >= 2) {
      const targetModelLabel = modelNameOf(foreignMulti.modelId);
      const cfgBtn = screen.getByRole('button', { name: new RegExp(`更换配置：${targetModelLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) });
      fireEvent.click(cfgBtn);
      const listbox = await screen.findByRole('listbox', { name: `配置 ${targetModelLabel}` });
      const options = within(listbox).getAllByRole('option');
      expect(options.length).toBeGreaterThanOrEqual(2);
      const otherOpt = options.find((o) => o.getAttribute('aria-selected') === 'false')!;
      expect(otherOpt).toBeTruthy();
      switchedRomram = otherOpt.textContent?.trim() ?? switchedRomram;
      fireEvent.click(otherOpt);
    }

    fireEvent.click(screen.getByTestId('template-edit-save'));
    await waitFor(() => expect(screen.queryByTestId('template-edit-banner')).toBeNull());

    const saved = readCombosByScope('phone', 'public')[0];
    expect(saved).toBeTruthy();
    const savedKeys = [saved.cards[0].main, ...saved.cards[0].compares]
      .filter((s): s is ProductSelection => s != null)
      .map(selKey);
    expect(savedKeys).toContain(selKey(localOwn));
    expect(savedKeys).toContain(selKey({ modelId: foreignMulti.modelId, romram: switchedRomram, skuIds: [] }));
  });

  it('2) 工作区编辑：「按档位」底栏一键跳转「按产品」，级联树默认含他国型号、显示「他国(N国)」并支持取消后再选回', async () => {
    const localOwn = findLocalPhoneSelections('SA', true)[0];
    const foreignComp = findForeignOnlyModel('SA', false);
    const foreignSel = foreignComp.specs[0];
    saveScopedCombo({
      industry: 'phone',
      countryCode: 'RU',
      scope: 'public',
      label: '跨国工作区测试',
      cards: [{ id: 'ws-card', main: localOwn, compares: [foreignSel], auto: false }],
    });

    mountFlyout();
    fireEvent.click(screen.getByTestId('picker-template-toggle'));
    const pubRow = await screen.findByTestId('template-row-public');
    fireEvent.click(within(pubRow).getByTestId('template-chip-edit'));
    await screen.findByTestId('template-edit-banner');

    // 点组卡「编辑产品」进入工作区，再切「按档位」验证他国产品底栏提示与一键跳转
    fireEvent.click(screen.getByTestId('group-edit'));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    await screen.findByTestId('tier-board');

    // 底栏提供「含 1 款他国产品 · 去按产品管理」
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 2 款');
    const jumpBtn = screen.getByTestId('ws-cross-country-switch-cascade');
    expect(jumpBtn.textContent).toContain('含 1 款他国产品');
    fireEvent.click(jumpBtn);

    // 自动切至「按产品」且「含他国型号」复选框默认开启
    const cascade = await screen.findByTestId('product-cascade');
    const includeCb = screen.getByTestId('cascade-include-cross-country') as HTMLInputElement;
    expect(includeCb.checked).toBe(true);

    // 搜索该他国型号：在级联树中可见、带「他国(N国)」标签，可取消勾选后再重新勾回
    const rawName = modelNameOf(foreignSel.modelId);
    const shortQuery = modelNameWithoutBrand('SAMSUNG', modelNameWithoutBrand('APPLE', rawName)).slice(0, 10).trim() || rawName;
    const searchInput = screen.getByLabelText('搜索型号');
    fireEvent.change(searchInput, { target: { value: shortQuery } });

    await waitFor(() => {
      expect(within(cascade).getAllByTestId('cascade-cross-country-tag').length).toBeGreaterThan(0);
    });
    expect(within(cascade).getAllByTestId('cascade-cross-country-tag')[0].textContent).toMatch(/^他国\(\d+国\)$/);

    // 在级联树末列取消勾选该他国产品，底栏计数降为 1，再重新勾选找回恢复为 2
    const tree = within(cascade).getByRole('tree');
    const leafCol = [...tree.querySelectorAll(':scope > [role=group]')].pop() as HTMLElement;
    const checkedLeafBox = within(leafCol)
      .getAllByRole('checkbox')
      .find((el) => (el as HTMLInputElement).checked || el.getAttribute('aria-checked') === 'true');
    expect(checkedLeafBox).toBeTruthy();
    fireEvent.click(checkedLeafBox!);
    await waitFor(() => expect(screen.getByTestId('picker-count').textContent).toContain('已选 1 款'));

    // 重新勾选找回该他国产品
    const uncheckedLeafBox = within(leafCol)
      .getAllByRole('checkbox')
      .find((el) => !(el as HTMLInputElement).checked && el.getAttribute('aria-checked') !== 'true');
    expect(uncheckedLeafBox).toBeTruthy();
    fireEvent.click(uncheckedLeafBox!);
    await waitFor(() => expect(screen.getByTestId('picker-count').textContent).toContain('已选 2 款'));

    fireEvent.click(screen.getByTestId('picker-apply'));
    await screen.findByTestId('template-edit-banner');
    fireEvent.click(screen.getByTestId('template-edit-save'));
    await waitFor(() => expect(screen.queryByTestId('template-edit-banner')).toBeNull());

    const saved = readCombosByScope('phone', 'public')[0];
    const allSavedModels = [saved.cards[0].main, ...saved.cards[0].compares]
      .filter((s): s is ProductSelection => s != null)
      .map((s) => s.modelId);
    expect(allSavedModels).toContain(foreignSel.modelId);
  });

  it('3) 按对标拆组防丢：编辑公共模板时点「按对标拆组」绝不因本国过滤丢失他国独有产品', async () => {
    const localOwns = findLocalPhoneSelections('SA', true);
    const foreignComp = findForeignOnlyModel('SA', false).specs[0];
    // 同一组放 2 款我司产品 + 1 款本国不存在的他国竞品，触发「按对标拆组」
    const mixedCard: MainProduct = {
      id: 'split-pub-card',
      main: localOwns[0],
      compares: [localOwns[1], foreignComp],
      auto: false,
    };
    saveScopedCombo({
      industry: 'phone',
      countryCode: 'RU',
      scope: 'public',
      label: '拆组防丢公共模板',
      cards: [mixedCard],
    });

    mountFlyout();
    fireEvent.click(screen.getByTestId('picker-template-toggle'));
    const pubRow = await screen.findByTestId('template-row-public');
    fireEvent.click(within(pubRow).getByTestId('template-chip-edit'));
    await screen.findByTestId('template-edit-banner');

    fireEvent.click(screen.getByTestId('group-split-benchmark'));

    // 拆组后非本国产品仍须完好保留在拆出的卡片中（未被 remapMainsForScope 静默剔除）
    expect(screen.getAllByTestId('product-group-cross-country-tag').length).toBe(1);

    fireEvent.click(screen.getByTestId('template-edit-save'));
    await waitFor(() => expect(screen.queryByTestId('template-edit-banner')).toBeNull());

    const saved = readCombosByScope('phone', 'public')[0];
    expect(saved.cards.length).toBeGreaterThanOrEqual(2);
    const allSavedKeys = saved.cards.flatMap((c) => [c.main, ...c.compares].filter((s): s is ProductSelection => s != null).map(selKey));
    expect(allSavedKeys).toContain(selKey(foreignComp));
  });

  it('4) 公共 → 本国自洁与全空阻断：部分无数据提示并保存自动剔除；全部无数据时禁止存为本国空模板', async () => {
    const localOwn = findLocalPhoneSelections('SA', true)[0];
    const foreign1 = findForeignOnlyModel('SA', false).specs[0];
    saveScopedCombo({
      industry: 'phone',
      countryCode: 'RU',
      scope: 'public',
      label: '半跨国模板',
      cards: [{ id: 'half-1', main: localOwn, compares: [foreign1], auto: false }],
    });
    saveScopedCombo({
      industry: 'phone',
      countryCode: 'RU',
      scope: 'public',
      label: '纯他国模板',
      cards: [{ id: 'only-foreign', main: foreign1, compares: [], auto: false }],
    });

    mountFlyout();
    fireEvent.click(screen.getByTestId('picker-template-toggle'));
    const pubRow = await screen.findByTestId('template-row-public');
    const editBtns = within(pubRow).getAllByTestId('template-chip-edit');

    // A. 先点「纯他国模板」（沉底在后）切到「本国」：应提示均无数据并禁用「保存覆盖」
    const pureForeignEditBtn = editBtns.find((b) => b.getAttribute('aria-label')?.includes('纯他国模板'))!;
    fireEvent.click(pureForeignEditBtn);
    const bannerA = await screen.findByTestId('template-edit-banner');
    fireEvent.click(within(bannerA).getByTestId('template-edit-scope-country'));
    expect(within(bannerA).getByTestId('template-edit-error').textContent).toContain('均无数据，无法存为本国模板');
    expect((within(bannerA).getByTestId('template-edit-save') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(bannerA).getByTestId('template-edit-cancel'));

    // B. 再点「半跨国模板」切到「本国」：出现琥珀提示「将自动剔除 1 款本国无数据产品（保留 1 款）」，切回公共无损，切本国保存自动剔除
    const halfEditBtn = within(await screen.findByTestId('template-row-public'))
      .getAllByTestId('template-chip-edit')
      .find((b) => b.getAttribute('aria-label')?.includes('半跨国模板'))!;
    fireEvent.click(halfEditBtn);
    const bannerB = await screen.findByTestId('template-edit-banner');
    fireEvent.click(within(bannerB).getByTestId('template-edit-scope-country'));
    const pruneHint = within(bannerB).getByTestId('template-edit-country-prune-hint');
    expect(pruneHint.textContent).toContain('自动剔除');
    expect(pruneHint.textContent).toContain('1');

    // 切回公共再看：原 2 款毫发无损
    fireEvent.click(within(bannerB).getByTestId('template-edit-scope-public'));
    expect(within(bannerB).queryByTestId('template-edit-country-prune-hint')).toBeNull();
    expect(screen.getAllByTestId('product-group-row').length).toBe(2);

    // 确认切为本国并保存：仅保留 SA 在售的 localOwn，剔除 foreign1
    fireEvent.click(within(bannerB).getByTestId('template-edit-scope-country'));
    fireEvent.click(within(bannerB).getByTestId('template-edit-save'));
    await waitFor(() => expect(screen.queryByTestId('template-edit-banner')).toBeNull());

    const saCountryCombos = readCombosByScope('phone', 'country', 'SA');
    expect(saCountryCombos.length).toBe(1);
    const keptKeys = saCountryCombos[0].cards.flatMap((c) => [c.main, ...c.compares].filter((s): s is ProductSelection => s != null).map(selKey));
    expect(keptKeys).toEqual([selKey(localOwn)]);
  });
});
