// ============================================================
// 2026-12-04 审计修复 D-37 · 推荐竞品浮框在本币模式下把 USD 数值当本币显示（真实选品浮窗 + 真实数据）。
// 修复前浮框两段的价格、悬停提示里的「Δ$ … · 基准 …」都是 USD 金额套本币代码（699 USD 显示成
// 「RUB 699」）。期望与同一浮窗其它位置一致：本币模式取 local、USD 模式取 usd。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersActions, FiltersState } from '../../../state/filtersTypes';
import { currentPricesByGroup, groupKeyOf, type GroupPriceEntry } from '../../../dataModel/tierPrice';
import { modelNameOf } from '../../ProductCascader/tree';
import { formatPrice } from '../../../theme/tokens';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
});
afterEach(cleanup);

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
    <FiltersProvider>
      <SlotUiProvider>
        <Probe />
        <ProductPickerFlyout open onOpenChange={() => undefined}>
          <button type="button">产业与产品</button>
        </ProductPickerFlyout>
      </SlotUiProvider>
    </FiltersProvider>,
  );

/** 推荐行里显示价格的格子 */
const priceCell = (row: HTMLElement): HTMLElement => within(row).getByTestId('recommend-price');
const parseUsd = (text: string): number => Number(text.replace(/[^0-9]/g, ''));
/** 美元价与本币价都有的勾选组（本币价与美元价数值相同时这条用例分不出对错，定位时直接排除） */
type PricedEntry = GroupPriceEntry & { price: { local: number; usd: number } };

describe('D-37 · 推荐竞品浮框的价格随显示币种', () => {
  it('本币模式：两段的价格与悬停提示都是本币金额；USD 模式不变', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    const { industry, countryCode, mains } = latest!;
    const main = mains[0].main!;
    const byGroup = currentPricesByGroup(industry, countryCode);

    fireEvent.click(screen.getAllByTestId('group-card')[0]);
    const board = await screen.findByTestId('tier-board');
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    let pop: HTMLElement | null = null;
    for (const r of within(mainCol).getAllByTestId('tier-row')) {
      if (r.getAttribute('aria-selected') === 'true') continue;
      fireEvent.click(within(r).getByRole('radio'));
      pop = screen.queryByTestId('recommend-popover');
      if (pop) break;
    }
    expect(pop).not.toBeNull();
    const rows = (): HTMLElement[] => within(pop!).getAllByTestId('recommend-row');
    expect(rows().length).toBeGreaterThan(0);
    const activeMainName = screen.getAllByTestId('draft-chip')[0].querySelector('span[title]')?.getAttribute('title') ?? '';
    const mainEntry = [...byGroup.values()].find((e) => activeMainName.includes(modelNameOf(e.sel.modelId))) ?? byGroup.get(groupKeyOf(main.modelId, main.romram))!;

    // USD 模式：记下每行对应的勾选组（按型号名 + 显示的美元价在现价表里唯一定位），只留两种价都有且数值不同的
    const locate = (row: HTMLElement): PricedEntry | null => {
      const name = within(row).getByTestId('recommend-name').getAttribute('data-full-name') ?? '';
      const usdShown = parseUsd(priceCell(row).textContent ?? '');
      const hits = [...byGroup.values()].filter(
        (e): e is PricedEntry => modelNameOf(e.sel.modelId) === name && e.price.usd != null && e.price.local != null && Math.round(e.price.usd) === usdShown && Math.round(e.price.local) !== Math.round(e.price.usd),
      );
      return hits.length === 1 ? hits[0] : null;
    };
    const seen = rows().map((row) => ({ row, entry: locate(row) })).filter((x): x is { row: HTMLElement; entry: PricedEntry } => x.entry != null);
    expect(seen.length).toBeGreaterThan(0); // 前置：至少有一行能在现价表里唯一定位，且本币价与美元价数值不同

    actions!.set({ currency: 'local' });
    await waitFor(() => {
      // 修复前：本币模式下价格格显示的是美元数值套本币代码（如「RUB 699」）
      for (const { row, entry } of seen) {
        if (priceCell(row).textContent !== formatPrice(Math.round(entry.price.local), 'local')) throw new Error('价格未按本币显示');
      }
    });

    // 悬停提示：Δ 与基准都用本币金额，单位由 formatPrice 写在数字里
    const { row, entry } = seen[0];
    const mainLocal = mainEntry.price.local!;
    fireEvent.mouseEnter(within(row).getByTestId('recommend-delta'));
    const tip = (await screen.findByRole('tooltip')).textContent ?? '';
    expect(tip).toContain(`基准 ${formatPrice(Math.round(mainLocal), 'local')}`);
    expect(tip).toContain(`Δ ${formatPrice(Math.round(Math.abs(entry.price.local - mainLocal)), 'local')}`);
    expect(tip).not.toContain('$');

    actions!.set({ currency: 'usd' });
    await waitFor(() => {
      for (const { row, entry } of seen) {
        if (priceCell(row).textContent !== formatPrice(Math.round(entry.price.usd), 'usd')) throw new Error('USD 模式价格变了');
      }
    });
  });
});
