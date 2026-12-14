// ============================================================
// 2026-12-14 多配置选品（首屏 1B 单行多药丸 + 按档位 2A 按型号/按配置双粒度）回归测试：
// 1. 首屏 1B：单配置显示「[规格 | +]」暗示；纯复选框多选 + 顶部左对齐「全选」（无「仅主力」）；
//    多配置归并为单块多药丸 + 价格区间 + 独立 × 移除 + 顶部配置计数；
// 2. 按档位 2A：工具行「按型号 | 按配置」双粒度切换；按型号下显示规格短标、≥2 档子胶囊、
//    点行身展开不误清空、浮层含左对齐「全选」与跨档角标；按配置下跨档高配落入真实档位并支持整档精准全选；
// 3. 按对标拆组：同华为型号多配置聚入同一组，不拆出重名组。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersState, MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { writeSpecSync } from '../../../state/specSync';
import { currentPricesByGroup } from '../../../dataModel/tierPrice';
import { buildProductTree, ownBrand } from '../../ProductCascader/tree';
import { groupsFromBenchmark } from '../../../state/benchmark';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';
import { boardModelsOf, buildTierBoardByConfig } from '../TierBoardView';
import { emptyDraft } from '../recommend';
import { splitCardByBenchmark } from '../groupSplit';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard&c=MY&i=phone');
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch { /* ignore */ }
  writeSpecSync(false);
});

afterEach(() => {
  cleanup();
  writeSpecSync(false);
});

let latestState: FiltersState | null = null;
function Probe(): null {
  latestState = useFilters().state;
  return null;
}

const mountPicker = (): ReturnType<typeof render> => render(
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

describe('首屏 1B 多配置交互：+ 号暗示、顶部全选、多药丸归并（无仅主力）', () => {
  it('单配置多规格行显示「[规格 | +]」，纯复选框多选后归并为 1B 多药丸，支持顶部全选与单药丸 × 删除', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&c=MY&i=phone&main=own-huawei-pura-90s-pro__12%2B256GB');
    mountPicker();
    const list = await screen.findByTestId('group-card-list');
    const card = within(list).getAllByTestId('group-card')[0];
    const mainRow = card.querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
    expect(mainRow).toBeTruthy();

    // 1) 单配置态：触发器内自带 + 号暗示，明确提示可加选更多配置
    const trigger = within(mainRow).getByTestId('group-config-trigger');
    expect(within(trigger).getByTestId('group-config-plus-hint')).toBeTruthy();

    // 2) 点开浮层：顶部首行左对齐「全选」复选框，无「仅主力」按钮
    fireEvent.click(trigger);
    const selectAllBtn = await screen.findByTestId('group-config-select-all');
    expect(selectAllBtn.textContent).toContain('全选');
    expect(screen.queryByText('仅主力')).toBeNull();

    const opts = screen.getAllByTestId('group-config-option');
    expect(opts.length).toBeGreaterThanOrEqual(2);
    const secondOpt = opts.find((o) => o.getAttribute('aria-selected') !== 'true')!;
    fireEvent.click(secondOpt);

    // 3) 多选后原地归并为 1B 多药丸（同一型号不重复成两行），且配置浮层保持展开便于连选
    await waitFor(() => {
      const updatedMain = screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
      expect(updatedMain.getAttribute('data-multi-config')).toBe('true');
      expect(within(updatedMain).getAllByTestId('product-group-config-pill').length).toBe(2);
    });
    expect(screen.getByTestId('picker-list-config-count').textContent).toContain('个配置');
    expect(screen.getByTestId('group-config-select-all')).toBeTruthy();

    // 4) 点「全选」再点一次回到 1 个配置（绝不把行删空），且按 Escape 只关闭浮层不关闭整个选品窗
    const sa2 = screen.getByTestId('group-config-select-all');
    if (sa2.getAttribute('aria-pressed') !== 'true') {
      fireEvent.click(sa2);
      await waitFor(() => expect(screen.getByTestId('group-config-select-all').getAttribute('aria-pressed')).toBe('true'));
    }
    fireEvent.click(screen.getByTestId('group-config-select-all'));
    await waitFor(() => {
      const collapsed = screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
      expect(collapsed.getAttribute('data-multi-config')).toBeNull();
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      const collapsedTrigger = within(
        screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement,
      ).getByTestId('group-config-trigger');
      expect(collapsedTrigger.getAttribute('aria-expanded')).toBe('false');
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('.ant-popover'))) {
        if (/-leave/.test(el.className)) fireEvent.transitionEnd(el);
      }
      expect(screen.queryByTestId('group-config-select-all')).toBeNull();
    });
    expect(screen.getByTestId('group-card-list')).toBeTruthy();

    // 5) 重新打开点全选并验证应用提交到全局 state
    fireEvent.click(within(screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement).getByTestId('group-config-trigger'));
    fireEvent.click(await screen.findByTestId('group-config-select-all'));
    await waitFor(() => {
      const expanded = screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
      expect(within(expanded).getAllByTestId('product-group-config-pill').length).toBeGreaterThanOrEqual(2);
    });
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => {
      const card0 = latestState!.mains[0];
      const allSels = [card0.main, ...card0.compares].filter((s): s is ProductSelection => s != null);
      expect(allSels.filter((s) => s.modelId === card0.main!.modelId).length).toBeGreaterThanOrEqual(2);
    });
  });
});

describe('按档位 2A 双粒度切换：按型号（默认）| 按配置（精准跨档落位）', () => {
  it('buildTierBoardByConfig 将跨档高配落入真实价格档位', () => {
    const byGroup = currentPricesByGroup('phone', 'MY');
    const models = boardModelsOf(byGroup, 'MY', 'phone');
    const crossModel = models.find((m) => {
      const bands = new Set(m.configs.filter((c) => c.usd != null && c.band != null).map((c) => c.band));
      return bands.size >= 2;
    })!;
    expect(crossModel).toBeTruthy();

    const cols = buildTierBoardByConfig(models, [crossModel.brand], emptyDraft(), 'phone', 'price', null);
    const placedBands = new Set<string>();
    for (const sec of cols[0].sections) {
      for (const r of sec.rows) {
        if (r.model.modelId === crossModel.modelId && sec.band) placedBands.add(sec.band);
      }
    }
    expect(placedBands.size).toBeGreaterThanOrEqual(2);
  });

  it('工作区默认「按产品 + 名称排序 + 无顶部已选胶囊」；切「按档位」展开内嵌「按型号 | 按配置」；按型号紧凑圆箭头与子胶囊；按配置默认隐藏价格并可勾选显示', async () => {
    mountPicker();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));

    // (a) 进入工作区默认「按产品」+「名称」排序 + 无顶部 draft-chip + 按档位内嵌粒度未挂载
    const modeControl = screen.getByTestId('picker-mode-control');
    const modeRadios = within(modeControl).getAllByRole('radio');
    expect(modeRadios.map((r) => r.textContent?.trim())).toEqual(['按产品', '按档位']);
    expect(within(modeControl).getByRole('radio', { name: '按产品' }).getAttribute('aria-checked')).toBe('true');
    expect(within(modeControl).getByRole('radio', { name: '按档位' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('product-cascade')).toBeTruthy();
    expect(screen.queryByTestId('tier-board')).toBeNull();
    expect(screen.queryByTestId('tier-granularity-switch')).toBeNull();
    expect(screen.queryByTestId('draft-chip')).toBeNull();
    const sortGroup = screen.getByRole('radiogroup', { name: '排序方式' });
    expect(within(sortGroup).getByText('名称').closest('.ant-segmented-item')!.className).toContain('ant-segmented-item-selected');
    expect((screen.getByTestId('picker-show-price-toggle') as HTMLInputElement).checked).toBe(true);

    // (b) 切到「按档位」：按档位内嵌展开「按型号 | 按配置」（无独立「粒度」标签），排序切回「价格」，默认显示价格
    fireEvent.click(within(modeControl).getByRole('radio', { name: '按档位' }));
    const board = await screen.findByTestId('tier-board');
    expect(board.getAttribute('data-granularity')).toBe('model');
    expect(within(sortGroup).getByText('价格').closest('.ant-segmented-item')!.className).toContain('ant-segmented-item-selected');
    expect(within(screen.getByTestId('selector-toolbar')).queryByText('粒度')).toBeNull();

    // 关闭自动带出竞品以精确测多配置交互
    fireEvent.click(screen.getByTestId('ws-auto-bench'));
    const granSwitch = within(modeControl).getByTestId('tier-granularity-switch');
    expect(within(granSwitch).getByRole('button', { name: '按型号' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(granSwitch).getByRole('button', { name: '按配置' }).getAttribute('aria-pressed')).toBe('false');
    expect((screen.getByTestId('picker-show-price-toggle') as HTMLInputElement).checked).toBe(true);
    expect(within(board).getAllByTestId('tier-row-price').length).toBeGreaterThan(0);

    // (d) 按型号模式：配置触发器为紧凑圆形箭头（非宽规格胶囊），点开顶部「全选」出现子胶囊且无「仅主力」、无 draft-chip
    const multiRow = within(board).getAllByTestId('tier-row').find((r) => within(r).queryByTestId('tier-board-config-trigger') != null)!;
    expect(multiRow).toBeTruthy();
    const compactTrigger = within(multiRow).getByTestId('tier-board-config-trigger');
    expect(compactTrigger.textContent?.trim()).toBe('');
    expect(compactTrigger.style.borderRadius).toBe('999px');
    expect(compactTrigger.querySelector('.anticon-down')).not.toBeNull();
    fireEvent.click(compactTrigger);
    const selectAllOpt = await screen.findByTestId('tier-board-config-select-all');
    expect(screen.queryByText('仅主力')).toBeNull();
    fireEvent.click(selectAllOpt);

    const rowWrap = multiRow.closest('[data-testid="tier-row-wrap"]') as HTMLElement;
    await waitFor(() => {
      expect(within(rowWrap).getAllByTestId('tier-row-subchip').length).toBeGreaterThanOrEqual(2);
    });
    expect(screen.queryByTestId('draft-chip')).toBeNull();
    const activeChip = within(multiRow).getByTestId('tier-board-config-chip');
    expect(activeChip.style.borderRadius).toBe('999px');
    expect(within(activeChip).getByTestId('tier-board-config-multi-count').textContent?.trim()).toMatch(/^\d+$/);
    const beforeBodyClickCount = within(rowWrap).getAllByTestId('tier-row-subchip').length;

    // 点行身（非复选框）：不清空已选的多个配置！
    fireEvent.click(multiRow);
    expect(within(rowWrap).getAllByTestId('tier-row-subchip').length).toBe(beforeBodyClickCount);

    // 点最左复选框：才整型号取消全部已选配置
    fireEvent.click(within(multiRow).getByRole('checkbox'));
    await waitFor(() => {
      expect(within(rowWrap).queryByTestId('tier-row-subchips')).toBeNull();
    });

    // (c) 切换到「按配置」：默认关闭「显示价格」并隐藏 tier-row-price；勾选「显示价格」后恢复显示 tier-row-price
    fireEvent.click(within(granSwitch).getByRole('button', { name: '按配置' }));
    await waitFor(() => expect(screen.getByTestId('tier-board').getAttribute('data-granularity')).toBe('config'));
    const cfgRows = within(screen.getByTestId('tier-board')).getAllByTestId('tier-row');
    expect(cfgRows.length).toBeGreaterThan(0);
    expect(cfgRows.every((r) => r.getAttribute('data-granularity') === 'config')).toBe(true);
    expect(within(screen.getByTestId('tier-board')).getAllByTestId('tier-config-row-spec').length).toBe(cfgRows.length);

    const showPriceToggle = screen.getByTestId('picker-show-price-toggle') as HTMLInputElement;
    expect(showPriceToggle.checked).toBe(false);
    expect(within(screen.getByTestId('tier-board')).queryByTestId('tier-row-price')).toBeNull();

    fireEvent.click(showPriceToggle);
    await waitFor(() => expect((screen.getByTestId('picker-show-price-toggle') as HTMLInputElement).checked).toBe(true));
    expect(within(screen.getByTestId('tier-board')).getAllByTestId('tier-row-price').length).toBe(cfgRows.length);
  });
});

describe('按对标拆组多配置口径：同华为型号多配置聚入同一组', () => {
  it('单华为型号选 2 个配置 + 命中竞品时不拆出重名组；双华为型号各多配置拆为 2 组且保留各自全部配置', () => {
    const tree = buildProductTree('phone', 'MY');
    const ownModels = tree.find((b) => b.key === ownBrand())!.series.flatMap((s) => s.models);
    const multiOwn = ownModels.find((m) => m.romrams.length >= 2 && groupsFromBenchmark([{ modelId: m.modelId, romram: m.romrams[0].romram, skuIds: [] }], 'MY').length > 0);
    const otherOwn = ownModels.find((m) => m.modelId !== multiOwn?.modelId && m.romrams.length >= 1);
    expect(multiOwn).toBeTruthy();
    expect(otherOwn).toBeTruthy();

    const s1: ProductSelection = { modelId: multiOwn!.modelId, romram: multiOwn!.romrams[0].romram, skuIds: [] };
    const s2: ProductSelection = { modelId: multiOwn!.modelId, romram: multiOwn!.romrams[1].romram, skuIds: [] };
    const bench = groupsFromBenchmark([s1, s2], 'MY');

    // 单华为型号双配置 + 对应竞品：无需拆成两个重名组
    const cleanMultiCard: MainProduct = { id: 'm1', main: s1, compares: [s2, ...bench], auto: false };
    expect(splitCardByBenchmark(cleanMultiCard, 'MY')).toBeNull();

    // 加入第二个华为型号：拆成 2 组，第 1 组完整保留 multiOwn 的 2 个配置
    const sOther: ProductSelection = { modelId: otherOwn!.modelId, romram: otherOwn!.romrams[0].romram, skuIds: [] };
    const mixedCard: MainProduct = { id: 'm2', main: s1, compares: [s2, sOther, ...bench], auto: false };
    const split = splitCardByBenchmark(mixedCard, 'MY');
    expect(split).not.toBeNull();
    expect(split!.length).toBe(2);
    const g0Sels = [split![0].main, ...split![0].compares].filter((x): x is ProductSelection => x != null);
    expect(g0Sels.filter((x) => x.modelId === multiOwn!.modelId).length).toBe(2);
  });
});
