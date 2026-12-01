// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersState } from '../../../state/filtersTypes';
import { currentPricesByGroup, type GroupPriceEntry } from '../../../dataModel/tierPrice';
import { formatPrice } from '../../../theme/tokens';
import { selKey } from '../../../state/mainSelection';
import { dimProduct } from '../../../data';
import { brandOfModel, modelNameOf, productHasDataInCountry } from '../../ProductCascader/tree';
import { PickerPanel } from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';

beforeEach(() => {
  const w = window as unknown as { localStorage?: Storage };
  if (!w.localStorage) {
    const mem = new Map<string, string>();
    const shim: Storage = {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => void mem.set(k, String(v)),
      removeItem: (k) => void mem.delete(k),
      clear: () => void mem.clear(),
      key: (i) => [...mem.keys()][i] ?? null,
      get length() { return mem.size; },
    };
    Object.defineProperty(w, 'localStorage', { configurable: true, value: shim });
  }
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
  try { localStorage.clear(); } catch { /* ignore */ }
});

afterEach(cleanup);

let currentState: FiltersState | null = null;

function Probe(): ReactNode {
  const { state, actions } = useFilters();
  currentState = state;
  return null;
}

function renderPanel(): void {
  currentState = null;
  render(<FiltersProvider><SlotUiProvider><Probe /><div data-lpl-picker-panel><PickerPanel /></div></SlotUiProvider></FiltersProvider>);
}

function renderBoard(): void {
  renderPanel();
  const list = screen.getByTestId('compare-card-list');
  fireEvent.click(list.firstElementChild as HTMLElement);
}

function boardEntries(): GroupPriceEntry[] {
  const state = currentState!;
  const dataKeys = new Set<string>();
  for (const product of dimProduct) {
    if (product.industry !== state.industry) continue;
    if (productHasDataInCountry(product, state.countryCode)) {
      dataKeys.add(selKey({ modelId: product.model_id, romram: product.romram, skuIds: [] }));
    }
  }
  return [...currentPricesByGroup(state.industry, state.countryCode).values()].filter((entry) => dataKeys.has(selKey(entry.sel)));
}

const rowsOf = (element: HTMLElement): HTMLElement[] => within(element).queryAllByTestId('tier-board-row');
const clickSegmented = (root: HTMLElement, text: string): void => {
  const item = within(root).getByText(text).closest('.ant-segmented-item');
  if (!item) throw new Error(`segmented item not found: ${text}`);
  fireEvent.click(within(item as HTMLElement).getByRole('radio'));
};

describe('推荐与单组建组', () => {
  it('按档位收缩为约三分之一高，品牌区独立纵滚且底部确认栏固定可见', () => {
    renderBoard();
    const overlay = screen.getByTestId('selector-overlay') as HTMLElement;
    const board = screen.getByTestId('tier-board') as HTMLElement;
    const track = within(board).getByRole('region', { name: '推荐品牌列表，可使用左右方向键' }) as HTMLElement;
    const footer = within(board).getByTestId('tier-board-footer') as HTMLElement;
    expect(overlay.style.position).toBe('absolute');
    expect(overlay.style.maxHeight).toBe('calc(100% - 52px)');
    expect(overlay.style.height).toBe('calc(33.333% - 18px)');
    expect(overlay.style.overflowY).toBe('hidden');
    expect(board.style.height).toBe('100%');
    expect(track.style.overflowY).toBe('auto');
    expect(track.style.flex).toBe('1 1 0px');
    expect(footer.style.flexShrink).toBe('0');
    for (const column of within(board).getAllByTestId('tier-board-column')) {
      const body = column.querySelector('.lpl-card-scroll') as HTMLElement;
      expect(body.style.overflowY).toBe('visible');
    }
  });


  it('编辑现有组的按档位模式保留最左主关注品列，切换主品后整组写回', async () => {
    renderPanel();
    const before = currentState!.mains[0];
    fireEvent.click(screen.getAllByTestId('product-group-select-trigger')[0]);
    clickSegmented(await screen.findByRole('radiogroup', { name: '筛选方式' }), '按档位');
    const board = await screen.findByTestId('tier-board');
    const first = within(board).getAllByTestId('tier-board-column')[0];
    expect(first.getAttribute('data-anchor')).toBe('true');
    expect(first.textContent).toContain(modelNameOf(before.main!.modelId));
    const select = within(first).getByRole('combobox', { name: '主关注品品牌' });
    fireEvent.mouseDown(select.closest('.ant-select-selector') ?? select);
    fireEvent.click(await screen.findByRole('option', { name: 'Samsung' }));
    const anchor = within(board).getAllByTestId('tier-board-column')[0];
    expect(anchor.getAttribute('data-brand')).toBe('SAMSUNG');
    expect(anchor.getAttribute('data-anchor')).toBe('true');
    fireEvent.click(within(rowsOf(anchor)[0]).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '应用产品组' }));
    const after = currentState!.mains[0];
    expect(after.id).toBe(before.id);
    expect(brandOfModel(after.main!.modelId)).toBe('SAMSUNG');
    expect([after.main, ...after.compares].some((sel) => sel?.modelId === before.main!.modelId)).toBe(true);
  });


  it('主关注品固定最左，竞品只显示匹配项与已选项', () => {
    renderBoard();
    const board = screen.getByTestId('tier-board');
    const columns = within(board).getAllByTestId('tier-board-column');
    expect(columns[0].getAttribute('data-anchor')).toBe('true');
    expect(within(columns[0]).getByRole('combobox', { name: '主关注品品牌' })).toBeTruthy();
    expect(within(board).queryByText('暂无数据')).toBeNull();
    const rows = columns.slice(1).flatMap((column) => rowsOf(column));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const checkbox = within(row).queryByRole('checkbox') as HTMLInputElement | null;
      expect(row.getAttribute('data-recommendation') === 'nearest' || Boolean(checkbox?.checked)).toBe(true);
    }
    const more = within(board).queryAllByRole('button', { name: /^展开其他候选/ });
    expect(more.length).toBeGreaterThan(0);
    fireEvent.click(more[0]);
    expect(columns.slice(1).flatMap((column) => rowsOf(column)).some((row) => ['same', 'adjacent'].includes(row.getAttribute('data-recommendation') ?? ''))).toBe(true);
  });

  it('当前配置的实际价格位于产品名左侧，切换配置后同步更新', async () => {
    renderBoard();
    const board = screen.getByTestId('tier-board');
    const byModel = new Map<string, GroupPriceEntry[]>();
    for (const entry of boardEntries()) byModel.set(entry.sel.modelId, [...(byModel.get(entry.sel.modelId) ?? []), entry]);
    const row = within(board).getAllByTestId('tier-board-row').find((item) => {
      const modelId = item.getAttribute('data-model')!;
      return (byModel.get(modelId)?.length ?? 0) > 1 && within(item).queryByTestId('tier-board-config-chip');
    })!;
    const modelId = row.getAttribute('data-model')!;
    const chip = within(row).getByTestId('tier-board-config-chip');
    const before = chip.getAttribute('aria-label');
    const priceOfRow = (): GroupPriceEntry => boardEntries().find((entry) => selKey(entry.sel) === row.getAttribute('data-config'))!;
    const expectedBefore = formatPrice(Math.round(priceOfRow().price.usd!), 'usd');
    const beforePrice = within(row).getByTestId('tier-board-price') as HTMLElement;
    expect(beforePrice.textContent).toBe(expectedBefore);
    expect(beforePrice.style.textAlign).toBe('left');
    expect(beforePrice.compareDocumentPosition(within(row).getByText(modelNameOf(modelId))) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(chip);
    const options = await waitFor(() => {
      const found = screen.getAllByTestId('tier-board-config-option');
      expect(found).toHaveLength(byModel.get(modelId)!.length);
      return found;
    });
    const target = options.find((option) => option.getAttribute('aria-selected') === 'false' && !(option as HTMLButtonElement).disabled)!;
    fireEvent.click(target);
    expect(within(row).getByTestId('tier-board-config-chip').getAttribute('aria-label')).not.toBe(before);
    expect(within(row).getByTestId('tier-board-price').textContent).toBe(formatPrice(Math.round(priceOfRow().price.usd!), 'usd'));
    for (const band of within(board).getAllByTestId('tier-board-band')) expect(band.textContent).toBe('');
  });

  it('快捷选择默认只追加两个竞品品牌，每品牌一款；应用记一步可撤销', async () => {
    renderBoard();
    const before = currentState!.mains;
    const board = screen.getByTestId('tier-board');
    const checkedBefore = new Set(within(board).getAllByTestId('tier-board-row').filter((row) => (within(row).getByRole('checkbox') as HTMLInputElement).checked).map((row) => row.getAttribute('data-model')));
    fireEvent.click(screen.getByRole('button', { name: '选最近 2 个品牌' }));
    const added = within(board).getAllByTestId('tier-board-row').filter((row) => {
      const box = within(row).getByRole('checkbox') as HTMLInputElement;
      return box.checked && !checkedBefore.has(row.getAttribute('data-model'));
    });
    expect(added).toHaveLength(2);
    expect(new Set(added.map((row) => brandOfModel(row.getAttribute('data-model')!))).size).toBe(2);
    fireEvent.click(await screen.findByRole('button', { name: '应用产品组' }));
    expect(screen.getByTestId('mains-undo').textContent).toContain('已更新产品组');
    expect(currentState!.mains).toHaveLength(before.length);
    expect(currentState!.mains[0].main).toEqual(before[0].main);
    expect(currentState!.mains[0].auto).toBe(before[0].auto);
    expect(currentState!.mains[0].compares.length).toBe(before[0].compares.length + 2);
    for (const previous of before[0].compares) {
      expect(currentState!.mains[0].compares.some((item) => selKey(item) === selKey(previous))).toBe(true);
    }
    // Kimi #2：应用可撤销
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(currentState!.mains).toEqual(before));
  });

  it('需要全量时可从次级菜单明确选择全部品牌', async () => {
    renderBoard();
    const board = screen.getByTestId('tier-board');
    const selectedBrands = (): Set<string | null> => new Set(within(board).getAllByTestId('tier-board-row').filter((row) => {
      const column = row.closest('[data-anchor="false"]');
      return column && (within(row).getByRole('checkbox') as HTMLInputElement).checked;
    }).map((row) => row.closest('[data-brand]')!.getAttribute('data-brand')));
    const before = selectedBrands().size;
    fireEvent.click(screen.getByRole('button', { name: '更多价格相近选择' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '全部品牌各选 1 款' }));
    const after = selectedBrands().size;
    expect(after).toBeGreaterThan(before);
    expect(after).toBeGreaterThan(2);
  });

  it('关闭再打开保留未应用的两品牌草稿', async () => {
    renderBoard();
    const count = (): number => Number(screen.getByText(/已选 \d+ 款；/).textContent!.match(/\d+/)![0]);
    const before = count();
    fireEvent.click(screen.getByRole('button', { name: '选最近 2 个品牌' }));
    const selected = count();
    expect(selected).toBe(before + 2);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('tier-board')).toBeNull();
    fireEvent.click(screen.getByTestId('compare-card-list').firstElementChild as HTMLElement);
    expect(await screen.findByTestId('tier-board')).toBeTruthy();
    expect(count()).toBe(selected);
  });

  it('推荐结果保留价格排序与名称自然倒序', () => {
    renderBoard();
    const board = screen.getByTestId('tier-board');
    const column = within(board).getAllByTestId('tier-board-column')[0];
    const priceOf = (row: HTMLElement): number | null => boardEntries().find((entry) => selKey(entry.sel) === row.getAttribute('data-config'))?.price.usd ?? null;
    for (const section of within(column).getAllByTestId('tier-board-band')) {
      const prices = rowsOf(section.parentElement!).map(priceOf).filter((value): value is number => value != null);
      expect(prices).toEqual([...prices].sort((a, b) => b - a));
    }
    fireEvent.click(screen.getByText('名称'));
    for (const section of within(column).getAllByTestId('tier-board-band')) {
      const names = rowsOf(section.parentElement!).map((row) => row.querySelector('[title]')?.textContent ?? '');
      expect(names).toEqual([...names].sort((a, b) => b.localeCompare(a, undefined, { numeric: true })));
    }
  });

  it('看板从精确左边界开始，每种推荐框跨档位最多一个且不再嵌套', () => {
    renderBoard();
    const board = screen.getByTestId('tier-board');
    const track = within(board).getByRole('region', { name: '推荐品牌列表，可使用左右方向键' });
    expect(track.style.height).toBe('');
    expect(track.style.maxHeight).toBe('none');
    expect(track.style.paddingLeft).toBe('0px');
    expect(track.style.paddingRight).toBe('0px');
    for (const button of within(board).queryAllByRole('button', { name: /^展开其他候选/ })) fireEvent.click(button);
    for (const column of within(board).getAllByTestId('tier-board-column')) {
      for (const level of ['nearest', 'same', 'adjacent']) {
        expect(within(column).queryAllByTestId(`tier-outline-${level}`).length).toBeLessThanOrEqual(1);
      }
    }
    const nearest = within(board).getAllByTestId('tier-outline-nearest')[0] as HTMLElement;
    const same = within(board).getAllByTestId('tier-outline-same')[0] as HTMLElement;
    const adjacent = within(board).getAllByTestId('tier-outline-adjacent')[0] as HTMLElement;
    expect(nearest.querySelector('[data-testid="tier-outline-same"], [data-testid="tier-outline-adjacent"]')).toBeNull();
    expect(same.querySelector('[data-testid="tier-outline-nearest"]')).toBeNull();
    for (const frame of [nearest, same, adjacent]) {
      expect(frame.style.padding).toBe(nearest.style.padding);
      expect(frame.style.margin).toBe(nearest.style.margin);
      expect(frame.style.width).toBe('100%');
    }
  });

  it('添加产品组的按档位模式直接并列展示全部品牌', async () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    const board = await screen.findByTestId('tier-board');
    const expected = [...new Set(boardEntries().map((entry) => brandOfModel(entry.sel.modelId)))];
    const columns = within(board).getAllByTestId('tier-board-column');
    const actual = columns.map((column) => column.getAttribute('data-brand'));
    expect(new Set(actual)).toEqual(new Set(expected));
    expect(actual).toHaveLength(expected.length);
    expect(columns.filter((column) => column.getAttribute('data-anchor') === 'true')).toHaveLength(1);
  });

  it('新建再次选择主品会替换前一个，只确认一组且没有多组预览；新建可撤销（Kimi #2）', async () => {
    renderPanel();
    const before = currentState!.mains;
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    const board = await screen.findByTestId('tier-board');
    const anchor = within(board).getAllByTestId('tier-board-column').find((column) => column.getAttribute('data-anchor') === 'true')!;
    const currentKey = before[0].main ? selKey(before[0].main) : '';
    const candidates = rowsOf(anchor).filter((row) => row.getAttribute('data-config') !== currentKey);
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(within(candidates[0]).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '选最近 2 个品牌' }));
    fireEvent.click(within(candidates[1]).getByRole('checkbox'));
    expect((within(candidates[0]).getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    expect((within(candidates[1]).getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByTestId('create-group-preview')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '确认添加 1 个产品组' }));
    expect(currentState!.mains).toHaveLength(before.length + 1);
    expect(currentState!.mains[currentState!.mains.length - 1].main?.modelId).toBe(candidates[1].getAttribute('data-model'));
    expect(currentState!.mains[currentState!.mains.length - 1].compares).toHaveLength(2);
    expect(screen.getByTestId('mains-undo').textContent).toContain('已添加 1 个产品组');
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    expect(currentState!.mains).toHaveLength(before.length);
  });

  it('批量建组可切换任意品牌，展示全量产品并以非华为产品成组', async () => {
    renderPanel();
    const before = currentState!.mains;
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    const board = await screen.findByTestId('tier-board');
    const brandSelect = within(board).getByRole('combobox', { name: '主关注品品牌' });
    fireEvent.mouseDown(brandSelect.closest('.ant-select-selector') ?? brandSelect);
    fireEvent.click(await screen.findByRole('option', { name: 'Samsung' }));
    const anchor = await waitFor(() => {
      const column = within(board).getAllByTestId('tier-board-column').find((item) => item.getAttribute('data-anchor') === 'true')!;
      expect(column.getAttribute('data-brand')).toBe('SAMSUNG');
      return column;
    });
    const expectedModels = new Set(boardEntries().filter((entry) => brandOfModel(entry.sel.modelId) === 'SAMSUNG').map((entry) => entry.sel.modelId));
    expect(rowsOf(anchor)).toHaveLength(expectedModels.size);
    const existingKeys = new Set(before.flatMap((card) => card.main ? [selKey(card.main)] : []));
    const candidate = rowsOf(anchor).find((row) => !existingKeys.has(row.getAttribute('data-config')!))!;
    fireEvent.click(within(candidate).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '选最近 2 个品牌' }));
    fireEvent.click(screen.getByRole('button', { name: '确认添加 1 个产品组' }));
    expect(currentState!.mains).toHaveLength(before.length + 1);
    expect(brandOfModel(currentState!.mains[currentState!.mains.length - 1].main!.modelId)).toBe('SAMSUNG');
    expect(screen.getByTestId('mains-undo')).toBeTruthy();
  });

});
