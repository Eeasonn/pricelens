// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App as AntdApp } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersActions, FiltersState, MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { dimProduct } from '../../../data';
import { selKey } from '../../../state/mainSelection';
import { LPL } from '../../../state/lplKeys';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';
import { G } from '../pickerGeometry';
import { type StoredCombo } from '../combos';
import { COLLAPSED_TEMPLATE_COUNT } from '../TemplateRow';

let latest: FiltersState | null = null;
let actions: FiltersActions | null = null;
function Probe(): null {
  const ctx = useFilters();
  latest = ctx.state;
  actions = ctx.actions;
  return null;
}

const mountFlyout = () =>
  render(
    <AntdApp>
      <FiltersProvider>
        <SlotUiProvider>
          <Probe />
          <ProductPickerFlyout open onOpenChange={() => undefined}>
            <button type="button">产业与产品</button>
          </ProductPickerFlyout>
        </SlotUiProvider>
      </FiltersProvider>
    </AntdApp>,
  );

const installStorage = (): void => {
  const w = window as unknown as { localStorage?: Storage };
  if (w.localStorage && typeof w.localStorage.setItem === 'function' && (() => { try { w.localStorage.setItem('__probe', '1'); w.localStorage.removeItem('__probe'); return true; } catch { return false; } })()) return;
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

const storedCombos = (): StoredCombo[] => JSON.parse(window.localStorage.getItem(LPL.uiMainCombos) ?? '[]') as StoredCombo[];

beforeEach(() => {
  installStorage();
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
  try {
    window.localStorage.clear();
  } catch { /* ignore */ }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('2026-12-07 选品器与模板升级回归', () => {
  it('按档位主列切到非华为品牌（如 Apple / Samsung）时，华为自动置于后续第 1 列；竞品列无切换按钮', async () => {
    expect(G.panelW).toBe(888);
    expect(G.contentH).toBe(452);
    mountFlyout();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getAllByTestId('group-card')[0]);
    const board = await screen.findByTestId('tier-board');

    // 仅主列可切品牌；竞品列只展示品牌文本
    expect(within(board).getAllByTestId('tier-main-brand')).toHaveLength(1);
    expect(within(board).getAllByTestId('tier-comp-brand').length).toBeGreaterThanOrEqual(2);

    // 切换主列品牌到非华为（Apple / Samsung）
    fireEvent.click(within(board).getByTestId('tier-main-brand'));
    const listBox = await screen.findByTestId('tier-main-brand-list');
    const nonOwnOption = within(listBox).getAllByRole('option').find((el) => {
      const txt = el.textContent ?? '';
      return txt.includes('Apple') || txt.includes('Samsung');
    })!;
    fireEvent.click(nonOwnOption);

    await waitFor(() => {
      const heads = within(board).getAllByTestId('tier-col-head');
      expect(within(heads[0]).getByTestId('tier-main-brand').textContent).not.toContain('Huawei');
      expect(within(heads[1]).getByTestId('tier-comp-brand').textContent).toContain('Huawei');
    });
  });

  it('模板栏：支持多组大模板保存、过多模板折叠/展开、芯片直接删除与新版模板编辑器删除', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');

    // 构造 2 个产品组
    const inRu = dimProduct.filter((p) => p.countries.includes(latest!.countryCode) && p.industry === latest!.industry && p.romram !== '—');
    const models = [...new Set(inRu.map((p) => p.model_id))];
    const pick = (modelId: string): ProductSelection => {
      const row = inRu.find((p) => p.model_id === modelId)!;
      return { modelId, romram: row.romram, skuIds: [row.sku_id] };
    };
    const cardA: MainProduct = { id: 'card-a', main: pick(models[0]), compares: [pick(models[1])] };
    const cardB: MainProduct = { id: 'card-b', main: pick(models[2]), compares: [] };
    actions!.setMains([cardA, cardB]);
    await waitFor(() => expect(latest!.mains).toHaveLength(2));

    // 点模板栏「存为模板」→ 默认全选 2 组存成一个大模板
    fireEvent.click(await screen.findByTestId('template-save-current'));
    const groupList = await screen.findByTestId('save-template-group-list');
    expect(within(groupList).getAllByTestId('save-template-group-item')).toHaveLength(2);
    fireEvent.change(screen.getByPlaceholderText('模板名称'), { target: { value: '双组大模板' } });
    fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }));

    expect(await screen.findByText('已存为模板「双组大模板」')).toBeTruthy();
    expect(storedCombos()[0].cards).toHaveLength(2);
    expect(within(screen.getByTestId('template-row')).getByTestId('template-chip-count').textContent).toBe('2组');

    // 清空产品组 → 点击大模板一次性加入两组
    actions!.setMains([]);
    await waitFor(() => expect(latest!.mains).toHaveLength(0));
    fireEvent.click(screen.getByLabelText('加入模板 双组大模板'));
    await waitFor(() => expect(latest!.mains).toHaveLength(2));

    // 再写入 4 个单组模板（总计 5 > COLLAPSED_TEMPLATE_COUNT=3）→ 默认折叠显示 3 个，可展开/收起
    const baseKeySet = new Set<string>();
    const extras: StoredCombo[] = [];
    for (const p of inRu) {
      const k = `${p.model_id}|${p.romram.replace(/\s+/g, '')}`;
      if (baseKeySet.has(k)) continue;
      baseKeySet.add(k);
      extras.push({ label: `模板-${extras.length + 1}`, industry: latest!.industry, cards: [{ id: `t-${extras.length}`, main: selKey({ modelId: p.model_id, romram: p.romram, skuIds: [] }) ? { modelId: p.model_id, romram: p.romram, skuIds: [p.sku_id] } : null, compares: [] }] });
      if (extras.length === 4) break;
    }
    window.localStorage.setItem(LPL.uiMainCombos, JSON.stringify([...storedCombos(), ...extras]));
    cleanup();
    mountFlyout();
    await screen.findByTestId('group-card-list');

    expect(within(screen.getByTestId('template-row')).getAllByTestId('template-chip')).toHaveLength(COLLAPSED_TEMPLATE_COUNT);
    const toggle = screen.getByTestId('template-row-toggle');
    expect(toggle.textContent).toContain('展开');
    expect(toggle.textContent).toContain('+2');
    fireEvent.click(toggle);
    expect(within(screen.getByTestId('template-row')).getAllByTestId('template-chip')).toHaveLength(5);
    expect(toggle.textContent).toContain('收起');

    // 在新版编辑器里确认卡片结构与删除模板
    fireEvent.click(screen.getByLabelText('编辑模板 双组大模板'));
    const editor = await screen.findByRole('dialog', { name: '编辑模板' });
    expect(within(editor).getAllByTestId('template-editor-group-card')).toHaveLength(2);
    expect(within(editor).getAllByTestId('template-editor-main-row')).toHaveLength(2);
    expect(within(editor).getAllByTestId('template-editor-comp-row')).toHaveLength(1);
    fireEvent.click(within(editor).getByTestId('template-editor-delete'));
    fireEvent.click(await screen.findByRole('button', { name: /^删\s*除$/ }));
    await waitFor(() => expect(storedCombos().some((c) => c.label === '双组大模板')).toBe(false));

    // 在模板行直接用芯片删除按钮删掉一个剩余模板
    const firstDeleteBtn = within(screen.getByTestId('template-row')).getAllByTestId('template-chip-delete')[0];
    const remainingBefore = storedCombos().length;
    fireEvent.click(firstDeleteBtn);
    fireEvent.click(await screen.findByRole('button', { name: /^删\s*除$/ }));
    await waitFor(() => expect(storedCombos().length).toBe(remainingBefore - 1));
  });
});
