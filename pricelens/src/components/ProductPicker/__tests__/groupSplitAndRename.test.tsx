// @vitest-environment jsdom
// 2026-12-10 组名编辑 + 按对标拆组（取代独立多选）纯函数与交互回归测试
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersState, MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { groupsFromBenchmark } from '../../../state/benchmark';
import { remapSelectionForCountry, selKey } from '../../../state/mainSelection';
import { currentPricesByGroup } from '../../../dataModel/tierPrice';
import { buildProductTree, modelNameOf, ownBrand } from '../../ProductCascader/tree';
import {
  defaultGroupName,
  groupDisplayName,
  normalizeGroupAnchor,
  splitCardByBenchmark,
} from '../groupSplit';
import { SlotUiProvider } from '../slotUi';
import { resetPickerTipMutes } from '../pickerTipMute';
import { startAuthSession } from '../../../auth/session';
import { ChartContentProvider } from '../../../state/chartContent';
import FilterBar from '../../FilterBar';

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
          </SlotUiProvider>
        </ChartContentProvider>
      </FiltersProvider>
    </AntdApp>,
  );
}

beforeEach(() => {
  latestState = null;
  try {
    localStorage.clear();
  } catch { /* ignore */ }
  try {
    sessionStorage.clear();
  } catch { /* ignore */ }
  startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
  resetPickerTipMutes();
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
    expect(defaultGroupName(multiOwn)).toBe(modelNameOf(hw1.modelId));
    expect(defaultGroupName(multiOwn)).not.toContain('等');

    // 带品牌前缀的穿戴/苹果机型默认组名自动去掉品牌（如 Huawei Watch GT 6 Pro → Watch GT 6 Pro）
    const wearTree = buildProductTree('wearable', 'AE');
    const wearOwn = wearTree.find((b) => b.key === ownBrand())!.series.flatMap((s) => s.models).find((m) => /^huawei\s+/i.test(modelNameOf(m.modelId)));
    if (wearOwn && wearOwn.romrams.length > 0) {
      const wearCard: MainProduct = {
        id: 'wear-1',
        main: { modelId: wearOwn.modelId, romram: wearOwn.romrams[0].romram, skuIds: [] },
        compares: [],
        auto: false,
      };
      expect(defaultGroupName(wearCard)).not.toMatch(/^huawei\s+/i);
    }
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

describe('产品组完整圆角顶栏：原地改名、按对标拆组与组内重新合并闭环', () => {
  it('点击组名原地改名（Enter 提交 / Escape 取消 / 清空恢复默认名），无底栏通用撤销条，应用后同步到顶部入口摘要', async () => {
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

    // Enter 提交改名（不再弹出底栏通用撤销条）
    fireEvent.click(within(firstCard).getByTestId('group-name'));
    const input = await within(firstCard).findByTestId('group-rename-input');
    fireEvent.change(input, { target: { value: '核心旗舰组' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(within(firstCard).getByTestId('group-name').textContent!.trim()).toBe('核心旗舰组');
    expect(within(dialog).queryByTestId('mains-undo')).toBeNull();

    // 清空组名恢复自动默认名，再改为「高端对标组」并应用
    fireEvent.click(within(within(dialog).getAllByTestId('group-card')[0]).getByTestId('group-name'));
    const inputClear = await within(within(dialog).getAllByTestId('group-card')[0]).findByTestId('group-rename-input');
    fireEvent.change(inputClear, { target: { value: '   ' } });
    fireEvent.keyDown(inputClear, { key: 'Enter' });
    expect(within(within(dialog).getAllByTestId('group-card')[0]).getByTestId('group-name').textContent!.trim()).toBe(autoName);

    fireEvent.click(within(within(dialog).getAllByTestId('group-card')[0]).getByTestId('group-name'));
    const input2 = await within(within(dialog).getAllByTestId('group-card')[0]).findByTestId('group-rename-input');
    fireEvent.change(input2, { target: { value: '高端对标组' } });
    fireEvent.keyDown(input2, { key: 'Enter' });
    fireEvent.click(within(dialog).getByTestId('picker-list-apply'));
    await waitFor(() => expect(latestState?.mains[0].label).toBe('高端对标组'));
    expect(screen.getByTestId('product-picker-entry').textContent).toContain('高端对标组');
  });

  it('单我司已对标卡不显示「按对标拆组」；合并多产品组在顶部栏显示「按对标拆组」，拆后在组内闭环提供「重新合并」（不占底栏空间）', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');

    // 默认单我司对标卡不显示拆组按钮
    const initialCards = within(dialog).getAllByTestId('group-card');
    expect(within(initialCards[0]).queryByTestId('group-split-benchmark')).toBeNull();

    // 新建一组勾选「全部」→ 回到列表 → 顶部 header 内出现「按对标拆组」（无底部蓝条）
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    fireEvent.click(within(dialog).getByRole('radio', { name: '按档位' }));
    const board = await within(dialog).findByTestId('tier-board');
    fireEvent.click(within(board).getByTestId('tier-select-all'));
    fireEvent.click(within(dialog).getByTestId('picker-apply'));
    await within(dialog).findByTestId('group-card-list');

    const cards = within(dialog).getAllByTestId('group-card');
    const bigCard = cards[cards.length - 1];
    expect(within(bigCard).queryByTestId('group-split-strip')).toBeNull();
    const headerBar = within(bigCard).getByTestId('group-header-bar');
    const splitBtn = within(headerBar).getByTestId('group-split-benchmark');
    expect(splitBtn.textContent).toContain('按对标拆组');

    // 2026-12-15：主按钮直接触发拆组，浮窗不再承载确认/取消功能按钮
    fireEvent.click(splitBtn);

    const afterSplit = within(dialog).getAllByTestId('group-card');
    expect(afterSplit.length).toBeGreaterThan(cards.length);
    // 拆组后「重新合并」在组列表内原地包框闭环，完全不占底栏空间
    const listFooter = within(dialog).getByTestId('picker-add-group');
    expect(within(listFooter).queryByTestId('group-split-merge-bar')).toBeNull();
    expect(within(listFooter).queryByTestId('group-split-undo-bar')).toBeNull();
    const splitCluster = await within(dialog).findByTestId('group-split-cluster');
    const mergeBar = within(splitCluster).getByTestId('group-split-merge-bar');
    expect(mergeBar.textContent).toContain('已按官方对标拆为');
    const mergeBtn = within(mergeBar).getByTestId('group-split-merge-btn');
    expect(mergeBtn.textContent).toContain('重新合并');

    // 点击「重新合并」后合并回单个产品组，顶栏立刻恢复「按对标拆组」闭环
    fireEvent.click(mergeBtn);
    expect(within(dialog).getAllByTestId('group-card')).toHaveLength(cards.length);
    const reMergedCard = within(dialog).getAllByTestId('group-card')[cards.length - 1];
    expect(within(within(reMergedCard).getByTestId('group-header-bar')).getByTestId('group-split-benchmark')).toBeTruthy();
  });

  it('2026-12-11：已删「对标已齐」，「自动带出对标」落位底栏左位默认开且悬停才说明；多我司拆组回写筛选器列表，点「应用」才生效到看板', async () => {
    window.history.replaceState(null, '', '/?c=RU&i=phone');
    renderHarness();
    const initialMainsLen = latestState!.mains.length;
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    fireEvent.click(within(dialog).getByRole('radio', { name: '按档位' }));
    const board = await within(dialog).findByTestId('tier-board');

    // 1) 顶部工具行不再有自动带出对标，底栏左位删除「对标已齐」并承接「自动带出对标」（默认开）
    expect(within(dialog).queryByTestId('picker-rec-toggle')).toBeNull();
    expect(within(within(dialog).getByTestId('selector-toolbar')).queryByTestId('ws-auto-bench')).toBeNull();
    const footer = within(dialog).getByTestId('picker-footer');
    const autoSwitch = within(footer).getByTestId('ws-auto-bench');
    expect(autoSwitch.getAttribute('aria-checked')).toBe('true');

    // 初次进入也不自动弹出。悬停仍能看说明。
    await new Promise((resolve) => window.setTimeout(resolve, 220));
    expect(screen.queryByTestId('ws-auto-bench-hover')).toBeNull();
    expect(screen.queryByTestId('ws-auto-bench-guide')).toBeNull();
    fireEvent.mouseEnter(autoSwitch);
    const benchGuide = await screen.findByTestId('ws-auto-bench-hover');
    expect(within(benchGuide).getByTestId('ws-auto-bench-schematic')).toBeTruthy();
    expect(benchGuide.textContent).toContain('自动带出竞品');
    expect(benchGuide.textContent).toContain('已开启');
    expect(benchGuide.textContent).not.toContain('多选我司自动带竞品');
    expect(benchGuide.textContent).not.toContain('悬停行尾');
    expect(within(benchGuide).getByTestId('ws-auto-bench-guide-close')).toBeTruthy();
    expect(within(benchGuide).getByTestId('ws-auto-bench-guide-mute').textContent).toBe('不再显示');
    expect(within(benchGuide).queryByTestId('ws-auto-bench-guide-turn-off')).toBeNull();
    expect(within(benchGuide).queryByTestId('ws-auto-bench-guide-turn-on')).toBeNull();
    expect(within(benchGuide).queryByTestId('ws-auto-bench-guide-ok')).toBeNull();

    // 2) 直接点底栏主按钮「自动带出竞品」关闭开关，并自动收起浮窗
    fireEvent.click(autoSwitch);
    await waitFor(() => expect(screen.queryByTestId('ws-auto-bench-hover')).toBeNull());
    expect(autoSwitch.getAttribute('aria-checked')).toBe('false');

    const col0 = within(board).getAllByTestId('tier-col')[0];
    const existingNames = new Set(latestState!.mains.map((c) => (c.main ? modelNameOf(c.main.modelId) : '')));
    const allBenchRows = within(col0).getAllByTestId('tier-row').filter((r) => within(r).queryByTestId('tier-row-bring-bench') != null);
    const freshBenchRows = allBenchRows.filter((r) => ![...existingNames].some((name) => name && (r.getAttribute('aria-label') ?? '').includes(name)));
    const benchRows = freshBenchRows.length >= 2 ? freshBenchRows : allBenchRows;
    expect(benchRows.length).toBeGreaterThanOrEqual(2);
    expect(within(benchRows[0]).getByTestId('tier-row-bring-bench').textContent).toBe('竞品');

    fireEvent.click(within(benchRows[0]).getByRole('checkbox'));
    expect(within(dialog).getByTestId('picker-count').textContent).toContain('已选 1 款');
    expect(within(dialog).queryByTestId('picker-apply-split')).toBeNull();
    // 2026-12-12 降噪：不再渲染常驻圆形分组编号，改为悬停主品 ↔ 竞品双向轻高亮
    expect(within(board).queryByTestId('tier-group-index-badge')).toBeNull();
    expect(within(board).queryByTestId('tier-price-match-badge')).toBeNull();

    // 重新开启「自动带出竞品」→ 立即回溯补齐第 1 款我司的对应竞品，行尾按钮切为蓝底「竞品」（无 ✓）
    fireEvent.click(autoSwitch);
    expect(autoSwitch.getAttribute('aria-checked')).toBe('true');
    const afterBackfill = Number(within(dialog).getByTestId('picker-count').textContent?.replace(/\D/g, '') ?? 0);
    expect(afterBackfill).toBeGreaterThan(1);
    expect(within(benchRows[0]).getByTestId('tier-row-bench-done').textContent).toBe('竞品');

    // 悬停我司主品行 → 对应竞品行触发 data-bench-highlight="true"；悬停竞品行不反向高亮主品；移出复原
    fireEvent.mouseEnter(benchRows[0]);
    const hlComps = within(board).getAllByTestId('tier-row').filter((r) => r.getAttribute('data-bench-highlight') === 'true' && r !== benchRows[0]);
    expect(hlComps.length).toBeGreaterThan(0);
    fireEvent.mouseLeave(benchRows[0]);
    expect(within(board).getAllByTestId('tier-row').filter((r) => r.getAttribute('data-bench-highlight') === 'true')).toHaveLength(0);
    fireEvent.mouseEnter(hlComps[0]);
    expect(benchRows[0].getAttribute('data-bench-highlight')).toBeNull();
    expect(within(board).getAllByTestId('tier-row').filter((r) => r.getAttribute('data-bench-highlight') === 'true')).toHaveLength(0);
    fireEvent.mouseLeave(hlComps[0]);

    // 3) 再勾第 2 款我司 → 右下角永远常驻「添加产品组」，「按我司对标拆为 2 组」左移一格，悬停才给多图说明
    fireEvent.click(within(benchRows[1]).getByRole('checkbox'));
    expect(within(board).queryByTestId('tier-group-index-badge')).toBeNull();
    const splitApplyBtn = await within(dialog).findByTestId('picker-apply-split');
    expect(splitApplyBtn.textContent).toContain('按我司对标拆为 2 组');
    const addGroupBtn = within(dialog).getByTestId('picker-apply');
    expect(addGroupBtn.textContent).toBe('添加产品组');
    expect(splitApplyBtn.compareDocumentPosition(addGroupBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await new Promise((resolve) => window.setTimeout(resolve, 220));
    expect(within(dialog).queryByTestId('ws-split-guide')).toBeNull();
    expect(within(dialog).queryByTestId('picker-split-preview')).toBeNull();
    fireEvent.mouseEnter(splitApplyBtn);
    const splitGuide = await within(dialog).findByTestId('picker-split-preview');
    expect(splitGuide.textContent).toContain('拆出 2 张小图');
    expect(splitGuide.textContent).not.toContain('回列表可核对');
    expect(splitGuide.textContent).not.toContain('或撤回');
    expect(within(splitGuide).getAllByTestId('ws-split-mini-chart')).toHaveLength(2);
    const productLists = within(splitGuide).getAllByTestId('ws-split-mini-products');
    expect(productLists).toHaveLength(2);
    for (const pl of productLists) expect(pl.textContent!.trim().length).toBeGreaterThan(0);
    // 2026-12-15：拆组浮窗无操作按钮，仅留「不再显示」与 ×
    expect(within(splitGuide).getByTestId('ws-split-guide-mute').textContent).toBe('不再显示');
    expect(within(splitGuide).queryByTestId('ws-split-guide-ok')).toBeNull();
    expect(within(splitGuide).queryByTestId('ws-split-guide-apply')).toBeNull();
    // 点击右上角 × 仅关闭本次拆组说明浮窗
    fireEvent.click(within(splitGuide).getByTestId('ws-split-guide-close'));
    await waitFor(() => expect(within(dialog).queryByTestId('picker-split-preview')).toBeNull());

    // 返回列表再重新进工作区：悬停时仍可看说明；点击「不再显示」后本次登录内不再出现
    fireEvent.click(within(dialog).getByTestId('picker-back'));
    await within(dialog).findByTestId('group-card-list');
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    fireEvent.mouseEnter(within(dialog).getByTestId('ws-auto-bench'));
    const benchGuideAgain = await screen.findByTestId('ws-auto-bench-hover');
    fireEvent.click(within(benchGuideAgain).getByTestId('ws-auto-bench-guide-mute'));
    await waitFor(() => expect(screen.queryByTestId('ws-auto-bench-hover')).toBeNull());

    // 退回列表再进工作区：本次登录内悬停也不再显示竞品说明
    fireEvent.click(within(dialog).getByTestId('picker-back'));
    await within(dialog).findByTestId('group-card-list');
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    fireEvent.mouseEnter(within(dialog).getByTestId('ws-auto-bench'));
    await new Promise((r) => window.setTimeout(r, 220));
    expect(screen.queryByTestId('ws-auto-bench-hover')).toBeNull();

    // 再次勾 2 款未在现有列表里的我司验证拆组说明仍弹出，点「不再显示」后收起并由主按钮直接拆组
    fireEvent.click(within(dialog).getByRole('radio', { name: '按档位' }));
    const board2 = await within(dialog).findByTestId('tier-board');
    const col0Again = within(board2).getAllByTestId('tier-col')[0];
    const allBenchAgain = within(col0Again).getAllByTestId('tier-row').filter((r) => within(r).queryByTestId('tier-row-bring-bench') != null);
    const freshAgain = allBenchAgain.filter((r) => ![...existingNames].some((name) => name && (r.getAttribute('aria-label') ?? '').includes(name)));
    const rowsAgain = freshAgain.length >= 2 ? freshAgain : allBenchAgain;
    fireEvent.click(within(rowsAgain[0]).getByRole('checkbox'));
    fireEvent.click(within(rowsAgain[1]).getByRole('checkbox'));
    fireEvent.mouseEnter(within(dialog).getByTestId('picker-apply-split'));
    const splitGuideAgain = await within(dialog).findByTestId('picker-split-preview');
    expect(splitGuideAgain).toBeTruthy();
    fireEvent.click(within(splitGuideAgain).getByTestId('ws-split-guide-mute'));
    await waitFor(() => expect(within(dialog).queryByTestId('picker-split-preview')).toBeNull());
    fireEvent.click(within(dialog).getByTestId('picker-apply-split'));
    await within(dialog).findByTestId('group-card-list');
    expect(within(dialog).getAllByTestId('group-card')).toHaveLength(initialMainsLen + 2);
    expect(latestState!.mains.length).toBe(initialMainsLen); // 未点「应用」不写入看板

    const listFooter = within(dialog).getByTestId('picker-add-group');
    expect(within(listFooter).queryByTestId('group-split-merge-bar')).toBeNull();
    const splitCluster = within(dialog).getByTestId('group-split-cluster');
    const mergeBar = within(splitCluster).getByTestId('group-split-merge-bar');
    expect(mergeBar.textContent).toContain('已按官方对标拆为 2 组');

    // 验证「重新合并」把拆出的 2 组合并回 1 个新组（不丢失新建选品），且顶栏点「按对标拆组」直接再拆回 2 组
    fireEvent.click(within(mergeBar).getByTestId('group-split-merge-btn'));
    expect(within(dialog).getAllByTestId('group-card')).toHaveLength(initialMainsLen + 1);
    const mergedCard = within(dialog).getAllByTestId('group-card')[initialMainsLen];
    const reSplitBtn = within(within(mergedCard).getByTestId('group-header-bar')).getByTestId('group-split-benchmark');
    fireEvent.click(reSplitBtn);
    expect(within(dialog).getAllByTestId('group-card')).toHaveLength(initialMainsLen + 2);

    // 模拟退出并开始新一次登录会话：此前点击「不再显示」自动重置，新登录后悬停可再次查看说明
    startAuthSession(Date.now() + 10_000, { user: 'admin', role: 'admin', mode: 'static' });
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    fireEvent.mouseEnter(within(dialog).getByTestId('ws-auto-bench'));
    expect(await screen.findByTestId('ws-auto-bench-hover')).toBeTruthy();
    fireEvent.click(within(dialog).getByTestId('picker-back'));
    await within(dialog).findByTestId('group-card-list');

    // 点列表底栏「应用」才正式写入看板并关闭浮窗
    fireEvent.click(within(dialog).getByTestId('picker-list-apply'));
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
    expect(latestState!.mains.length).toBe(initialMainsLen + 2);
    expect(screen.queryByTestId('dashboard-split-undo-bar')).toBeNull();
  });

  it('2026-12-11 按平台剪枝零数据产品/配置：AE 默认平台 SHARAFDG 不加载无数据的 Watch 5 42mm / Apple Watch SERIES 10，切 NOON 后出现', () => {
    const sharafTree = buildProductTree('wearable', 'AE', null);
    const sharafModels = sharafTree.flatMap((b) => b.series).flatMap((s) => s.models);
    const sharafWatch5 = sharafModels.find((m) => m.modelId === 'own-huawei-watch-5');
    expect(sharafWatch5).toBeTruthy();
    expect(sharafWatch5!.romrams.map((r) => r.romram)).toEqual(['46mm']);
    expect(sharafModels.some((m) => m.modelId === 'cmp-apple-watch-series-10')).toBe(false);

    const sharafPrices = currentPricesByGroup('wearable', 'AE', null);
    expect(sharafPrices.has('own-huawei-watch-5|42mm')).toBe(false);
    expect(sharafPrices.has('own-huawei-watch-5|46mm')).toBe(true);
    expect([...sharafPrices.values()].every((entry) => entry.price.usd != null)).toBe(true);

    // 跨平台/历史残留的 42mm 落到 AE SHARAFDG 时自动自愈到有数据的 46mm
    const healed = remapSelectionForCountry(
      { modelId: 'own-huawei-watch-5', romram: '42mm', skuIds: [] },
      'AE',
      'wearable',
      null,
    );
    expect(healed?.romram).toBe('46mm');

    // 切到 NOON 后，仅在 NOON 有数据的 Watch 5 42mm 与 Apple Watch SERIES 10 正常出现
    const noonQuery = { platforms: ['NOON'], shopIds: [], seller: null };
    const noonTree = buildProductTree('wearable', 'AE', noonQuery);
    const noonModels = noonTree.flatMap((b) => b.series).flatMap((s) => s.models);
    const noonWatch5 = noonModels.find((m) => m.modelId === 'own-huawei-watch-5');
    expect(noonWatch5!.romrams.map((r) => r.romram)).toEqual(['42mm', '46mm']);
    expect(noonModels.some((m) => m.modelId === 'cmp-apple-watch-series-10')).toBe(true);
    const noonPrices = currentPricesByGroup('wearable', 'AE', noonQuery);
    expect(noonPrices.has('own-huawei-watch-5|42mm')).toBe(true);
  });
});
