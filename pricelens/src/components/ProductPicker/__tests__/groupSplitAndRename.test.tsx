// @vitest-environment jsdom
// 2026-12-10 组名编辑 + 按对标拆组（取代独立多选）纯函数与交互回归测试
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersState, MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { groupsFromBenchmark } from '../../../state/benchmark';
import { selKey } from '../../../state/mainSelection';
import { buildProductTree, modelNameOf, ownBrand } from '../../ProductCascader/tree';
import {
  defaultGroupName,
  groupDisplayName,
  normalizeGroupAnchor,
  splitCardByBenchmark,
} from '../groupSplit';
import { SlotUiProvider } from '../slotUi';
import { ChartContentProvider } from '../../../state/chartContent';
import FilterBar from '../../FilterBar';
import { DashboardSplitUndoBar } from '../mainsUndo';
import { clearDashboardSplitNotice } from '../mainsUndoStore';

if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

let latestState: FiltersState | null = null;
function StateSpy() {
  const { state } = useFilters();
  latestState = state;
  return null;
}

function renderHarness() {
  return render(
    <AntdApp>
      <FiltersProvider>
        <ChartContentProvider>
          <SlotUiProvider>
            <StateSpy />
            <FilterBar />
            <DashboardSplitUndoBar />
          </SlotUiProvider>
        </ChartContentProvider>
      </FiltersProvider>
    </AntdApp>,
  );
}

beforeEach(() => {
  latestState = null;
  clearDashboardSplitNotice();
  try {
    localStorage.clear();
  } catch { /* ignore */ }
  try {
    sessionStorage.clear();
  } catch { /* ignore */ }
  window.history.replaceState(null, '', '/?c=RU&i=phone');
});

afterEach(() => {
  cleanup();
});

describe('groupSplit 纯函数：组名派生、默认基准归一化与按对标拆组', () => {
  const tree = buildProductTree('phone', 'RU');
  const ownModels = tree.find((b) => b.key === ownBrand())!.series.flatMap((s) => s.models).filter((m) => m.romrams.length > 0);
  const compModels = tree.filter((b) => b.key !== ownBrand()).flatMap((b) => b.series).flatMap((s) => s.models).filter((m) => m.romrams.length > 0);
  const selOf = (m: (typeof ownModels)[number]): ProductSelection => ({
    modelId: m.modelId,
    romram: m.romrams[0].romram,
    skuIds: m.romrams[0].colors[0] ? [m.romrams[0].colors[0].skuId] : [],
  });

  it('groupDisplayName 优先返回自定义 label；空/空白回落自动派生组名', () => {
    const hw1 = selOf(ownModels[0]);
    const hw2 = selOf(ownModels[1]);
    const comp1 = selOf(compModels[0]);

    const singleOwn: MainProduct = { id: 'c1', main: hw1, compares: [comp1], auto: false };
    expect(defaultGroupName(singleOwn)).toBe(modelNameOf(hw1.modelId));
    expect(groupDisplayName({ ...singleOwn, label: '  高端折叠对比  ' })).toBe('高端折叠对比');
    expect(groupDisplayName({ ...singleOwn, label: '   ' })).toBe(modelNameOf(hw1.modelId));

    const multiOwn: MainProduct = { id: 'c2', main: hw1, compares: [hw2, comp1], auto: false };
    expect(defaultGroupName(multiOwn)).toBe(`${modelNameOf(hw1.modelId)} 等 3 款`);
  });

  it('normalizeGroupAnchor 将首个我司产品自动前移为默认价差基准，纯竞品组保持原序', () => {
    const hw1 = selOf(ownModels[0]);
    const comp1 = selOf(compModels[0]);
    const comp2 = selOf(compModels[1]);

    const normalized = normalizeGroupAnchor([comp1, hw1, comp2]);
    expect(normalized.main?.modelId).toBe(hw1.modelId);
    expect(normalized.compares.map((c) => c.modelId)).toEqual([comp1.modelId, comp2.modelId]);

    const pureComp = normalizeGroupAnchor([comp1, comp2]);
    expect(pureComp.main?.modelId).toBe(comp1.modelId);
    expect(pureComp.compares.map((c) => c.modelId)).toEqual([comp2.modelId]);
  });

  it('splitCardByBenchmark：多款我司产品各拆成 1 组并带走对应对标竞品，无归属竞品统一进「未分组」', () => {
    const ownWithBench = ownModels.filter((m) => groupsFromBenchmark([selOf(m)], 'RU').length > 0);
    expect(ownWithBench.length).toBeGreaterThanOrEqual(2);
    const hwA = selOf(ownWithBench[0]);
    const hwB = selOf(ownWithBench[1]);
    const benchA = groupsFromBenchmark([hwA], 'RU');
    const benchB = groupsFromBenchmark([hwB], 'RU');
    const matchedModelIds = new Set([...benchA, ...benchB].map((x) => x.modelId));
    const orphanComp = compModels.map(selOf).find((c) => !matchedModelIds.has(c.modelId))!;
    expect(orphanComp).toBeTruthy();

    const mergedCard: MainProduct = {
      id: 'big',
      main: hwA,
      compares: [hwB, benchA[0], benchB[0], orphanComp],
      auto: false,
    };
    const groups = splitCardByBenchmark(mergedCard, 'RU');
    expect(groups).not.toBeNull();
    expect(groups!.length).toBe(3); // hwA 组 + hwB 组 + 未分组

    // 第 1 组 = hwA + benchA[0]
    expect(groups![0].main?.modelId).toBe(hwA.modelId);
    expect(groups![0].compares.some((c) => c.modelId === benchA[0].modelId)).toBe(true);
    expect(groups![0].compares.some((c) => c.modelId === orphanComp.modelId)).toBe(false);

    // 第 2 组 = hwB + benchB[0]
    expect(groups![1].main?.modelId).toBe(hwB.modelId);
    expect(groups![1].compares.some((c) => c.modelId === benchB[0].modelId)).toBe(true);
    expect(groups![1].compares.some((c) => c.modelId === orphanComp.modelId)).toBe(false);

    // 末组 = 「未分组」承载无明确对标关系的 orphanComp
    expect(groups![2].label).toBe('未分组');
    expect(groups![2].main?.modelId).toBe(orphanComp.modelId);
    expect(groups![2].compares).toEqual([]);
  });

  it('splitCardByBenchmark：单我司全命中对标或纯竞品卡拆不出 ≥2 组时返回 null', () => {
    const hwA = selOf(ownModels.find((m) => groupsFromBenchmark([selOf(m)], 'RU').length > 0)!);
    const benchA = groupsFromBenchmark([hwA], 'RU');
    const alreadyClean: MainProduct = { id: 'clean', main: hwA, compares: benchA, auto: false };
    expect(splitCardByBenchmark(alreadyClean, 'RU')).toBeNull();

    const pureComp: MainProduct = { id: 'comp', main: selOf(compModels[0]), compares: [selOf(compModels[1])], auto: false };
    expect(splitCardByBenchmark(pureComp, 'RU')).toBeNull();
    void selKey;
  });
});

describe('产品组耳左侧顶栏：原地改名、按对标拆组、Escape 取消与一键撤销', () => {
  it('点击组名原地改名（Enter 提交 / Escape 取消 / 清空恢复默认名），应用后同步到顶部入口摘要', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');

    // Escape 取消改名
    const firstCard = within(dialog).getAllByTestId('group-card')[0];
    const autoName = within(firstCard).getByTestId('group-name').textContent!.trim();
    fireEvent.click(within(firstCard).getByTestId('group-name'));
    const inputEsc = await within(firstCard).findByTestId('group-rename-input');
    fireEvent.change(inputEsc, { target: { value: '临时取消名' } });
    fireEvent.keyDown(inputEsc, { key: 'Escape' });
    expect(within(firstCard).getByTestId('group-name').textContent!.trim()).toBe(autoName);

    // Enter 提交改名 + 撤销恢复 + 再次改名并应用
    fireEvent.click(within(firstCard).getByTestId('group-name'));
    const input = await within(firstCard).findByTestId('group-rename-input');
    fireEvent.change(input, { target: { value: '核心旗舰组' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(within(firstCard).getByTestId('group-name').textContent!.trim()).toBe('核心旗舰组');

    fireEvent.click(await screen.findByRole('button', { name: /撤销/ }));
    expect(within(within(dialog).getAllByTestId('group-card')[0]).getByTestId('group-name').textContent!.trim()).toBe(autoName);

    fireEvent.click(within(within(dialog).getAllByTestId('group-card')[0]).getByTestId('group-name'));
    const input2 = await within(within(dialog).getAllByTestId('group-card')[0]).findByTestId('group-rename-input');
    fireEvent.change(input2, { target: { value: '高端对标组' } });
    fireEvent.keyDown(input2, { key: 'Enter' });
    fireEvent.click(within(dialog).getByTestId('picker-list-apply'));
    await waitFor(() => expect(latestState?.mains[0].label).toBe('高端对标组'));
    expect(screen.getByTestId('product-picker-entry').textContent).toContain('高端对标组');
  });

  it('单我司已对标卡不显示「按对标拆组」；合并多产品组显示「按对标拆组」且拆分后带「未分组」并可撤销', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');

    // 默认单我司对标卡不显示拆组按钮
    const initialCards = within(dialog).getAllByTestId('group-card');
    expect(within(initialCards[0]).queryByTestId('group-split-benchmark')).toBeNull();

    // 新建一组勾选「全部」→ 回到列表 → 出现「按对标拆组」
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    const board = await within(dialog).findByTestId('tier-board');
    fireEvent.click(within(board).getByTestId('tier-select-all'));
    fireEvent.click(within(dialog).getByTestId('picker-apply'));
    await within(dialog).findByTestId('group-card-list');

    const cards = within(dialog).getAllByTestId('group-card');
    const bigCard = cards[cards.length - 1];
    const splitBtn = within(bigCard).getByTestId('group-split-benchmark');
    expect(splitBtn.textContent).toContain('按对标拆组');

    fireEvent.click(splitBtn);
    const confirmPopover = await screen.findByTestId('group-split-confirm-popover');
    expect(confirmPopover.textContent).toContain('确认按官方对标关系拆组');
    fireEvent.click(within(confirmPopover).getByTestId('group-split-confirm'));

    const afterSplit = within(dialog).getAllByTestId('group-card');
    expect(afterSplit.length).toBeGreaterThan(cards.length);
    const undoBar = await screen.findByTestId('group-split-undo-bar');
    expect(undoBar.textContent).toContain('已按对标拆分为');
    // 点击常驻「撤回拆组」按钮恢复为拆前数量
    fireEvent.click(within(undoBar).getByTestId('group-split-undo-btn'));
    expect(within(dialog).getAllByTestId('group-card')).toHaveLength(cards.length);
  });

  it('2026-12-11：工具行「自动带出对标」默认开启且由关切开瞬间回溯补齐；多我司时底栏主推「按我司对标拆为 K 组」一步直出图并可在看板撤回', async () => {
    window.history.replaceState(null, '', '/?c=RU&i=phone&view=columns');
    renderHarness();
    const initialMainsLen = latestState!.mains.length;
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    const board = await within(dialog).findByTestId('tier-board');

    // 1) 默认开启「自动带出对标」，关闭后手动勾 1 款我司 → 仅 1 款；重新开启瞬间立即回溯补齐其官方对标竞品
    const autoSwitch = within(dialog).getByTestId('ws-auto-bench');
    expect(autoSwitch.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(autoSwitch);
    expect(autoSwitch.getAttribute('aria-checked')).toBe('false');

    const col0 = within(board).getAllByTestId('tier-col')[0];
    const existingNames = new Set(latestState!.mains.map((c) => (c.main ? modelNameOf(c.main.modelId) : '')));
    const allBenchRows = within(col0).getAllByTestId('tier-row').filter((r) => within(r).queryByTestId('tier-row-bring-bench') != null);
    const freshBenchRows = allBenchRows.filter((r) => ![...existingNames].some((name) => name && (r.getAttribute('aria-label') ?? '').includes(name)));
    const benchRows = freshBenchRows.length >= 2 ? freshBenchRows : allBenchRows;
    expect(benchRows.length).toBeGreaterThanOrEqual(2);

    fireEvent.click(within(benchRows[0]).getByRole('checkbox'));
    expect(within(dialog).getByTestId('picker-count').textContent).toContain('已选 1 款');
    // 仅 1 款我司时底栏不出现「按我司对标拆为 K 组」
    expect(within(dialog).queryByTestId('picker-apply-split')).toBeNull();

    // 重新开启「自动带出对标」→ 立即回溯补齐第 1 款我司的官方对标竞品
    fireEvent.click(autoSwitch);
    expect(autoSwitch.getAttribute('aria-checked')).toBe('true');
    const afterBackfill = Number(within(dialog).getByTestId('picker-count').textContent?.replace(/\D/g, '') ?? 0);
    expect(afterBackfill).toBeGreaterThan(1);
    expect(within(dialog).getByTestId('picker-rec-toggle').getAttribute('aria-pressed')).toBe('true');

    // 2) 再勾第 2 款我司（自动同步带出其对标）→ 底栏同时出现「合并为 1 组」与主按钮「按我司对标拆为 2 组」
    fireEvent.click(within(benchRows[1]).getByRole('checkbox'));
    const splitApplyBtn = await within(dialog).findByTestId('picker-apply-split');
    expect(splitApplyBtn.textContent).toContain('按我司对标拆为 2 组');
    expect(within(dialog).getByTestId('picker-apply').textContent).toContain('合并为 1 组');

    // 悬停预览即将生成的独立组清单
    fireEvent.mouseEnter(splitApplyBtn);
    const preview = await screen.findByTestId('picker-split-preview');
    expect(preview.textContent).toContain('将生成 2 个独立产品组并直接出图');

    // 3) 点击「按我司对标拆为 2 组」→ 立即写入 2 组、自动切回「产品组」视图、关闭浮窗直出图，并在看板显示撤回条
    fireEvent.click(splitApplyBtn);
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
    expect(latestState!.mains.length).toBe(initialMainsLen + 2);
    expect(latestState!.viewMode).toBe('compare');

    const dashUndo = await screen.findByTestId('dashboard-split-undo-bar');
    expect(dashUndo.textContent).toContain('已按我司对标拆为 2 组');

    // 4) 点击看板「撤回拆组」→ 立刻恢复为拆前选品并收起撤回条
    fireEvent.click(within(dashUndo).getByTestId('dashboard-split-undo-btn'));
    await waitFor(() => expect(latestState!.mains.length).toBe(initialMainsLen));
    expect(screen.queryByTestId('dashboard-split-undo-bar')).toBeNull();
  });
});
