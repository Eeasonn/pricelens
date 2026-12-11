// ============================================================
// 2026-12-04 审计修复 D-37 · 推荐竞品浮框在本币模式下把 USD 数值当本币显示（直测 RecommendPopover + 真实数据）。
// 2026-12-11：选品工作区底栏移除冗余「对标已齐」入口后，继续直测 RecommendPopover 组件币种切换契约不退化。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { currentPricesByGroup, type GroupPriceEntry } from '../../../dataModel/tierPrice';
import { groupsFromBenchmark } from '../../../state/benchmark';
import { modelNameOf } from '../../ProductCascader/tree';
import { formatPrice } from '../../../theme/tokens';
import RecommendPopover from '../RecommendPopover';
import { recsFor, TIER_PRICE_TOLERANCE, type Draft } from '../recommend';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
});
afterEach(cleanup);

const priceCell = (row: HTMLElement): HTMLElement => within(row).getByTestId('recommend-price');
const parseUsd = (text: string): number => Number(text.replace(/[^0-9]/g, ''));
type PricedEntry = GroupPriceEntry & { price: { local: number; usd: number } };

describe('D-37 · 推荐竞品浮框的价格随显示币种', () => {
  it('本币模式：价格都是本币金额；USD 模式不变', async () => {
    const countryCode = 'RU';
    const industry = 'phone' as const;
    const byGroup = currentPricesByGroup(industry, countryCode);
    const sourceEntry = [...byGroup.values()].find((e) => groupsFromBenchmark([e.sel], countryCode).length > 0)!;
    expect(sourceEntry).toBeTruthy();
    const draft: Draft = { main: sourceEntry.sel, comps: [], src: {} };
    const recs = recsFor(draft, TIER_PRICE_TOLERANCE, { industry, countryCode, byGroup });
    expect(recs.matrix.length).toBeGreaterThan(0);

    const { rerender } = render(
      <RecommendPopover
        mode="hover"
        draft={draft}
        recs={recs}
        currency="usd"
        industry={industry}
        countryCode={countryCode}
        onApply={() => undefined}
        onClose={() => undefined}
      />,
    );

    const pop = await screen.findByTestId('recommend-popover');
    const rows = (): HTMLElement[] => within(pop).getAllByTestId('recommend-row');
    expect(rows().length).toBeGreaterThan(0);

    const locate = (row: HTMLElement): PricedEntry | null => {
      const name = within(row).getByTestId('recommend-name').getAttribute('data-full-name') ?? '';
      const usdShown = parseUsd(priceCell(row).textContent ?? '');
      const hits = [...byGroup.values()].filter(
        (e): e is PricedEntry => modelNameOf(e.sel.modelId) === name && e.price.usd != null && e.price.local != null && Math.round(e.price.usd) === usdShown && Math.round(e.price.local) !== Math.round(e.price.usd),
      );
      return hits.length === 1 ? hits[0] : null;
    };
    const seen = rows().map((row) => ({ row, entry: locate(row) })).filter((x): x is { row: HTMLElement; entry: PricedEntry } => x.entry != null);
    expect(seen.length).toBeGreaterThan(0);

    rerender(
      <RecommendPopover
        mode="hover"
        draft={draft}
        recs={recs}
        currency="local"
        industry={industry}
        countryCode={countryCode}
        onApply={() => undefined}
        onClose={() => undefined}
      />,
    );
    await waitFor(() => {
      for (const { row, entry } of seen) {
        if (priceCell(row).textContent !== formatPrice(Math.round(entry.price.local), 'local')) throw new Error('价格未按本币显示');
      }
    });
    expect(within(seen[0].row).queryByTestId('recommend-delta')).toBeNull();

    rerender(
      <RecommendPopover
        mode="hover"
        draft={draft}
        recs={recs}
        currency="usd"
        industry={industry}
        countryCode={countryCode}
        onApply={() => undefined}
        onClose={() => undefined}
      />,
    );
    await waitFor(() => {
      for (const { row, entry } of seen) {
        if (priceCell(row).textContent !== formatPrice(Math.round(entry.price.usd), 'usd')) throw new Error('USD 模式价格变了');
      }
    });
  });
});
