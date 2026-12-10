// @vitest-environment jsdom
// 2026-12-10 策略 1 回归测试：选品器双模式（对标组 | 自由选品）
// 覆盖：默认对标组、自由选品一屏纯手动零自动匹配、主力配置 vs 全部配置防炸图、
// 全选我司/全选竞品、多档位过滤、摆位图直达应用、双模式快照互不覆盖、URL pm=free 往返、只读栏一键切自由选品。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import { SlotUiProvider } from '../slotUi';
import { ChartContentProvider } from '../../../state/chartContent';
import FilterBar from '../../FilterBar';
import { buildProductTree, ownBrand } from '../../ProductCascader/tree';
import { readUrlOverrides, serializeGroupConfigParam } from '../../../state/urlSync';
import {
  clearPickerModeSnapshots,
  filterTreeByTiers,
  mainsFromFreeSelections,
  picksForBrand,
  picksForCompetitors,
  picksForOwn,
  primaryRomramOf,
  usableRomramsOf,
} from '../freeSelection';
import type { FiltersState } from '../../../state/filtersTypes';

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

function renderPickerHarness() {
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
  } catch { /* ignore in Node 25 jsdom */ }
  try {
    sessionStorage.clear();
  } catch { /* ignore */ }
  clearPickerModeSnapshots();
  window.history.replaceState(null, '', '/?c=RU&i=phone');
});

afterEach(() => {
  cleanup();
});

describe('freeSelection 纯逻辑：主力配置防炸图与零自动匹配', () => {
  it('主力配置粒度下每型号仅选 1 个核心配置，全部配置粒度覆盖全部可用配置', () => {
    const tree = buildProductTree('phone', 'RU');
    const huawei = tree.find((b) => b.key === ownBrand())!;
    expect(huawei).toBeTruthy();

    const primaryPicks = picksForBrand(huawei, 'primary', 'RU', 'phone');
    const allPicks = picksForBrand(huawei, 'all', 'RU', 'phone');
    expect(primaryPicks.length).toBe(huawei.modelCount);
    expect(allPicks.length).toBeGreaterThanOrEqual(primaryPicks.length);

    // 至少有一个多配置型号验证 primaryRomramOf 返回唯一主力配置
    const multiCfgModel = huawei.series.flatMap((s) => s.models).find((m) => usableRomramsOf(m.romrams).length > 1);
    if (multiCfgModel) {
      const p = primaryRomramOf(multiCfgModel, 'RU', 'phone');
      expect(p).not.toBeNull();
      expect(usableRomramsOf(multiCfgModel.romrams).some((r) => r.key === p!.key)).toBe(true);
    }
  });

  it('mainsFromFreeSelections 产出扁平单品（compares=[]、auto=false），URL pm=free 往返不自动带出竞品', () => {
    const tree = buildProductTree('phone', 'RU');
    const ownTwo = picksForOwn(tree, 'primary', 'RU', 'phone').slice(0, 2);
    const compOne = picksForCompetitors(tree, 'primary', 'RU', 'phone').slice(0, 1);
    const flat = mainsFromFreeSelections([...ownTwo, ...compOne]);

    expect(flat).toHaveLength(ownTwo.length + compOne.length);
    for (const card of flat) {
      expect(card.compares).toEqual([]);
      expect(card.auto).toBe(false);
    }

    // 纯自由选品无自定义次级 SKU 时不写冗余 gcfg
    expect(serializeGroupConfigParam(flat, 'RU', 'free')).toBeNull();

    // URL 携带 pm=free&main=... 解码时不调用对标矩阵自动补竞品
    const mainParam = flat.map((c) => `${c.main!.modelId}__${c.main!.romram.replace(/\s+/g, '')}`).join(',');
    window.history.replaceState(null, '', `/?c=RU&i=phone&pm=free&main=${encodeURIComponent(mainParam)}&view=columns&lay=placement`);
    const decoded = readUrlOverrides();
    expect(decoded.filters.pickerMode).toBe('free');
    expect(decoded.filters.mains).toHaveLength(flat.length);
    for (const card of decoded.filters.mains ?? []) {
      expect(card.compares).toEqual([]);
      expect(card.auto).toBe(false);
    }
    expect(decoded.filters.viewMode).toBe('columns');
    expect(decoded.filters.columns?.layout).toBe('placement');
  });

  it('filterTreeByTiers 支持多档位并集过滤', () => {
    const tree = buildProductTree('phone', 'RU');
    const allCount = tree.reduce((n, b) => n + b.modelCount, 0);
    const noneFiltered = filterTreeByTiers(tree, new Set(), 'RU');
    expect(noneFiltered.reduce((n, b) => n + b.modelCount, 0)).toBe(allCount);
    const highOnly = filterTreeByTiers(tree, new Set(['800+']), 'RU');
    expect(highOnly.reduce((n, b) => n + b.modelCount, 0)).toBeLessThanOrEqual(allCount);
  });
});

describe('ProductPicker 收敛设计：手动优先平权多选 + 每品一键带对标 + 顶栏去视图耦合', () => {
  it('顶栏仅保留产业切换与关闭；即使底层图表处于品牌/摆位视图，选品器也始终展示可编辑产品组', async () => {
    window.history.replaceState(null, '', '/?c=RU&i=phone&view=columns&lay=placement');
    renderPickerHarness();
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');

    // 顶栏已删除「对标组|自由选品」「显示：产品组|品牌|合并」「竞品对标矩阵·自动」
    expect(within(dialog).queryByTestId('picker-mode-switch')).toBeNull();
    expect(within(dialog).queryByTestId('slot-basis-switch')).toBeNull();
    expect(within(dialog).queryByTestId('auto-bring')).toBeNull();
    expect(within(dialog).queryByTestId('picker-readonly-bar')).toBeNull();
    // 列表始终可编辑产品组
    expect(within(dialog).getByTestId('picker-add-group')).toBeTruthy();
    expect(within(dialog).getAllByTestId('group-card').every((c) => c.getAttribute('data-basis') === 'compare')).toBe(true);
  });

  it('二维按档位矩阵支持「全部 / 整档 / 整品牌 / 品牌×档位」全选，工具行提供「自动选中对标」开关，且零自动弹窗', async () => {
    renderPickerHarness();
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    const board = await within(dialog).findByTestId('tier-board');

    // 工具行不再出现「全选我司 / 全选竞品」，改为「自动选中对标」开关（默认关闭）
    expect(within(dialog).queryByTestId('ws-pick-own')).toBeNull();
    expect(within(dialog).queryByTestId('ws-pick-comp')).toBeNull();
    const autoBench = within(dialog).getByTestId('ws-auto-bench') as HTMLInputElement;
    expect(autoBench.checked).toBe(false);

    // 1) 左上角「全部」总控 → 一次性勾中全部品牌×档位；再点一次全取消
    const allCheckbox = within(board).getByTestId('tier-select-all');
    fireEvent.click(allCheckbox);
    const allPicked = Number(within(dialog).getByTestId('picker-count').textContent?.replace(/\D/g, '') ?? 0);
    expect(allPicked).toBeGreaterThan(5);
    expect(within(dialog).queryByTestId('recommend-popover')).toBeNull();
    fireEvent.click(allCheckbox);
    expect(within(dialog).getByTestId('picker-count').textContent).toContain('已选 0 款');

    // 2) 最左档位轴列「整档全选」→ 跨所有品牌勾中该档位
    const axisCol = within(board).getByTestId('tier-axis-col');
    const bandBox = within(axisCol).getAllByTestId('tier-band-select-all')[0];
    fireEvent.click(bandBox);
    const bandPicked = Number(within(dialog).getByTestId('picker-count').textContent?.replace(/\D/g, '') ?? 0);
    expect(bandPicked).toBeGreaterThan(0);

    // 3) 清空 → 开启「自动选中对标」→ 勾选单品牌×单档位（格内全选）→ 自动静默并入对应对标竞品，零弹窗
    fireEvent.click(within(dialog).getByTestId('picker-clear'));
    fireEvent.click(autoBench);
    expect(autoBench.checked).toBe(true);
    const col0 = within(board).getAllByTestId('tier-col')[0];
    const cellBox = within(col0).getAllByTestId('tier-cell-select-all')[0];
    const cellModelsCount = Number(cellBox.closest('label')?.textContent?.replace(/\D/g, '') ?? 0);
    fireEvent.click(cellBox);
    const autoPicked = Number(within(dialog).getByTestId('picker-count').textContent?.replace(/\D/g, '') ?? 0);
    expect(autoPicked).toBeGreaterThanOrEqual(cellModelsCount);
    expect(within(dialog).queryByTestId('recommend-popover')).toBeNull();

    // 关闭「自动选中对标」→ 清空 → 按品牌全选第 2 列（纯竞品一组，无需我司主品）→ 应用回列表再应用到看板
    fireEvent.click(autoBench);
    fireEvent.click(within(dialog).getByTestId('picker-clear'));
    const compColSelectAll = within(within(board).getAllByTestId('tier-col-head')[1]).getByTestId('tier-col-select-all');
    fireEvent.click(compColSelectAll);
    const compPicked = Number(within(dialog).getByTestId('picker-count').textContent?.replace(/\D/g, '') ?? 0);
    expect(compPicked).toBeGreaterThan(0);

    const beforeGroups = latestState!.mains.length;
    fireEvent.click(within(dialog).getByTestId('picker-apply'));
    await within(dialog).findByTestId('group-card-list');
    fireEvent.click(within(dialog).getByTestId('picker-list-apply'));
    await waitFor(() => expect(latestState?.mains.length).toBe(beforeGroups + 1));
    const added = latestState!.mains[latestState!.mains.length - 1];
    expect(added.auto).toBe(false);
    expect(1 + added.compares.length).toBe(compPicked);
  });

  it('每个有对标的产品在「按档位 / 按产品 / 产品组列表」三处均具备一键「+对标」权利，且手动删除后不复活', async () => {
    renderPickerHarness();
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');

    // ① 产品组列表：直接删除第 1 组里的 1 款对标竞品 → 主品行内立刻出现「+对标1」，点一下即可手动补回
    const firstCard = within(dialog).getAllByTestId('group-card')[0];
    const firstCardRows = within(firstCard).getAllByTestId('product-group-row');
    expect(firstCardRows.length).toBeGreaterThan(1);
    const delBtn = firstCardRows[1].querySelector<HTMLButtonElement>('.lpl-row-delete')!;
    fireEvent.click(delBtn);
    const listBringBtn = await within(firstCard).findByTestId('group-row-bring-bench');
    const rowsAfterDel = within(firstCard).getAllByTestId('product-group-row').length;
    fireEvent.click(listBringBtn);
    await waitFor(() => expect(within(firstCard).getAllByTestId('product-group-row').length).toBeGreaterThan(rowsAfterDel));

    // ② 新建组：按档位挑一个尚未在默认组里的有对标型号，点行内「+对标N」→ 同时勾选该产品与全部对标竞品
    const existingMainIds = new Set(latestState!.mains.map((c) => c.main?.modelId).filter(Boolean));
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    const board = await within(dialog).findByTestId('tier-board');
    const col0Rows = within(within(board).getAllByTestId('tier-col')[0]).getAllByTestId('tier-row');
    const targetRow = col0Rows.find((r) => {
      if (!within(r).queryByTestId('tier-row-bring-bench')) return false;
      const lbl = (r.getAttribute('aria-label') ?? '').toLowerCase();
      return ![...existingMainIds].some((id) => lbl.includes(id!.replace('own-huawei-', '').replace(/-/g, ' ')));
    }) ?? col0Rows.find((r) => within(r).queryByTestId('tier-row-bring-bench') != null)!;
    const bringBtn = within(targetRow).getByTestId('tier-row-bring-bench');
    const addN = Number(bringBtn.textContent?.replace(/\D/g, '') ?? 0);
    expect(addN).toBeGreaterThan(0);
    fireEvent.click(bringBtn);
    expect(within(dialog).getByTestId('picker-count').textContent).toContain(`已选 ${1 + addN} 款`);
    expect(within(dialog).queryByTestId('recommend-popover')).toBeNull();

    // 手动取消其中 1 款竞品并应用，确认该新建组不会自动复活被删的竞品
    const removeBtns = within(dialog).getAllByRole('button', { name: /^从草稿移除 / });
    fireEvent.click(removeBtns[removeBtns.length - 1]);
    expect(within(dialog).getByTestId('picker-count').textContent).toContain(`已选 ${addN} 款`);
    fireEvent.click(within(dialog).getByTestId('picker-apply'));
    await within(dialog).findByTestId('group-card-list');
    // 新建卡里删掉的竞品没有被自动复活，因此列表该卡上应能看到「+对标」补齐入口
    expect(within(dialog).getAllByTestId('group-row-bring-bench').length).toBeGreaterThan(0);

    // ③ 按产品（级联）模式：新建组切「按产品」，同样具备行内「+对标N」与「✓对标」双向切换
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    await within(dialog).findByTestId('tier-board');
    fireEvent.click(within(within(dialog).getByRole('radiogroup', { name: '筛选方式' })).getByText('按产品'));
    const cascade = await within(dialog).findByTestId('product-cascade');
    const cascadeBring = within(cascade).getAllByTestId('cascade-row-bring-bench')[0];
    fireEvent.click(cascadeBring);
    const afterCascadeBring = Number(within(dialog).getByTestId('picker-count').textContent?.replace(/\D/g, '') ?? 0);
    expect(afterCascadeBring).toBeGreaterThan(1);
    // 点行内「✓对标」取消该产品对标，源产品保留
    const cascadeDone = within(cascade).getAllByTestId('cascade-row-bench-done')[0];
    fireEvent.click(cascadeDone);
    expect(Number(within(dialog).getByTestId('picker-count').textContent?.replace(/\D/g, '') ?? 0)).toBe(1);
  });

  it('穿戴产业按产品级联展示末层「尺寸 / 网络制式」并支持自由勾选', async () => {
    window.history.replaceState(null, '', '/?c=RU&i=wearable');
    renderPickerHarness();
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    await within(dialog).findByTestId('tier-board');
    fireEvent.click(within(within(dialog).getByRole('radiogroup', { name: '筛选方式' })).getByText('按产品'));
    const cascade = await within(dialog).findByTestId('product-cascade');
    const tree = within(cascade).getByRole('tree');
    // 选一个含「尺寸 / 网络制式」末层配置的穿戴品牌（如 Apple Watch）展开第 4 列配置
    const brandCols = [...tree.querySelectorAll(':scope > [role=group]')];
    const appleItem = [...brandCols[0].querySelectorAll('[role=treeitem]')].find((el) => /Apple/i.test(el.textContent ?? ''));
    expect(appleItem).toBeTruthy();
    fireEvent.click(appleItem!);
    await waitFor(() => {
      const cols = [...tree.querySelectorAll(':scope > [role=group]')];
      expect(cols.length).toBe(4);
    });
    const cols = [...tree.querySelectorAll(':scope > [role=group]')];
    const cfgRows = [...cols[3].querySelectorAll('[role=treeitem]')];
    expect(cfgRows.length).toBeGreaterThan(0);
    expect(cfgRows.some((el) => /mm\s*\/\s*(蓝牙|LTE|eSIM|蜂窝)/i.test(el.textContent ?? ''))).toBe(true);
    fireEvent.click(within(cfgRows[0] as HTMLElement).getByRole('checkbox'));
    expect(within(dialog).getByTestId('picker-count').textContent).toContain('已选 1 款');
  });
});
