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

describe('ProductPicker 收敛设计：手动优先平权多选 + 配置级竞品清单 + 顶栏去视图耦合', () => {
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
    fireEvent.click(within(dialog).getByRole('radio', { name: '按档位' }));
    const board = await within(dialog).findByTestId('tier-board');

    // 工具行不再出现「全选我司 / 全选竞品」，改为「自动带出对标」开关（2026-12-11 默认开启，开启即回溯补齐）
    expect(within(dialog).queryByTestId('ws-pick-own')).toBeNull();
    expect(within(dialog).queryByTestId('ws-pick-comp')).toBeNull();
    const autoBench = within(dialog).getByTestId('ws-auto-bench');
    expect(autoBench.getAttribute('aria-checked')).toBe('true');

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

    // 3) 清空（需二次确认）→ 默认开启「自动带出对标」下勾选单品牌×单档位（格内全选）→ 自动静默并入对应对标竞品，零弹窗
    fireEvent.click(within(dialog).getByTestId('picker-clear'));
    fireEvent.click(await screen.findByRole('button', { name: /确认清空/ }));
    const col0 = within(board).getAllByTestId('tier-col')[0];
    const cellBox = within(col0).getAllByTestId('tier-cell-select-all')[0];
    const cellModelsCount = Number(cellBox.closest('label')?.textContent?.replace(/\D/g, '') ?? 0);
    fireEvent.click(cellBox);
    const autoPicked = Number(within(dialog).getByTestId('picker-count').textContent?.replace(/\D/g, '') ?? 0);
    expect(autoPicked).toBeGreaterThanOrEqual(cellModelsCount);
    expect(within(dialog).queryByTestId('recommend-popover')).toBeNull();

    // 关闭「自动带出对标」→ 保留已选项不动；清空（需二次确认）→ 按品牌全选第 2 列（纯竞品一组，无需我司主品）→ 应用回列表再应用到看板
    fireEvent.click(autoBench);
    expect(autoBench.getAttribute('aria-checked')).toBe('false');
    expect(Number(within(dialog).getByTestId('picker-count').textContent?.replace(/\D/g, '') ?? 0)).toBe(autoPicked);
    fireEvent.click(within(dialog).getByTestId('picker-clear'));
    fireEvent.click(await screen.findByRole('button', { name: /确认清空/ }));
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

  it('外层产品组列表不暴露对标编辑按钮；进入「按档位 / 按产品」后支持配置级竞品清单与同型号多规格多选', async () => {
    renderPickerHarness();
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');

    // ① 外层产品组列表已移除行内 +对标 / ✓对标（对标编辑统一收口到编辑工作区）
    expect(within(dialog).queryByTestId('group-row-bring-bench')).toBeNull();
    expect(within(dialog).queryByTestId('group-row-bench-done')).toBeNull();

    // 按档位可以在型号行或配置行手动选竞品。
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    fireEvent.click(within(dialog).getByRole('radio', { name: '按档位' }));
    const board = await within(dialog).findByTestId('tier-board');
    expect(within(board).getAllByTestId('tier-row-bring-bench').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: '按配置' }));
    const bringBtn = within(board).getAllByRole('button', { name: /Pura 90s Pro Max.*的竞品/ })[0];
    fireEvent.click(bringBtn);
    const options = await screen.findByRole('dialog', { name: /的竞品/ });
    const choices = within(options).getAllByRole('checkbox');
    expect(within(options).getAllByRole('checkbox', { checked: true })).toHaveLength(choices.length);
    expect(bringBtn.textContent).toBe(`加入 ${choices.length} 款`);
    expect(within(dialog).getByTestId('picker-count').textContent).toContain('已选 0 款');
    fireEvent.click(bringBtn);
    expect(within(dialog).getByTestId('picker-count').textContent).toContain(`已选 ${1 + choices.length} 款`);
    fireEvent.click(screen.getByRole('button', { name: '按型号' }));

    // 多规格型号的弹层支持连续多选两个不同规格（共存、不自动关弹层、行内仅标计数；关闭自动对标验证纯手动规格计数）
    fireEvent.click(within(dialog).getByTestId('ws-auto-bench'));
    const multiSpecRow = within(board).getAllByTestId('tier-row').find((r) => within(r).queryByTestId('tier-board-config-trigger') != null);
    if (multiSpecRow) {
      const beforeMulti = Number(within(dialog).getByTestId('picker-count').textContent?.match(/已选\s*(\d+)\s*款/)?.[1] ?? 0);
      fireEvent.click(within(multiSpecRow).getByTestId('tier-board-config-trigger'));
      const opts = (await screen.findAllByTestId('tier-board-config-option')).filter((o) => !(o as HTMLButtonElement).disabled);
      if (opts.length >= 2) {
        fireEvent.click(opts[0]);
        fireEvent.click(opts[1]);
        const countText = within(dialog).getByTestId('picker-count').textContent ?? '';
        const modelCount = Number(countText.match(/已选\s*(\d+)\s*款/)?.[1] ?? 0);
        const configCount = Number(countText.match(/(\d+)\s*个配置/)?.[1] ?? 0);
        expect(modelCount).toBe(beforeMulti + 1);
        expect(configCount).toBe(beforeMulti + 2);
        expect(within(multiSpecRow).getByTestId('tier-board-config-multi-count').textContent).toBe('2');
      }
    }

    // ③ 按产品（级联）模式：新建组切「按产品」，从配置清单加入及取消竞品
    fireEvent.click(within(dialog).getByTestId('picker-clear'));
    fireEvent.click(await screen.findByRole('button', { name: /确认清空/ }));
    fireEvent.click(within(within(dialog).getByRole('radiogroup', { name: '筛选方式' })).getByText('按产品'));
    const cascade = await within(dialog).findByTestId('product-cascade');
    fireEvent.change(screen.getByLabelText('搜索型号'), { target: { value: 'Pura 90s Pro Max' } });
    const cascadeBring = (await within(cascade).findAllByTestId('cascade-row-bring-bench'))[0];
    fireEvent.click(cascadeBring);
    const list = await screen.findByRole('dialog', { name: /的竞品/ });
    const candidates = within(list).getAllByRole('checkbox', { checked: true });
    expect(candidates.length).toBeGreaterThan(1);
    for (const choice of candidates.slice(1)) fireEvent.click(choice);
    expect(cascadeBring.textContent).toBe('加入 1 款');
    expect(within(dialog).getByTestId('picker-count').textContent).toContain('已选 0 款');
    fireEvent.click(cascadeBring);
    expect(within(dialog).getByTestId('picker-count').textContent).toContain('已选 2 款');
    fireEvent.click(cascadeBring);
    const nextList = await screen.findByRole('dialog', { name: /的竞品/ });
    expect(within(nextList).getAllByText('已选')).toHaveLength(1);
    for (const choice of within(nextList).getAllByRole('checkbox', { checked: true })) fireEvent.click(choice);
    expect(cascadeBring.textContent).toBe('确认更改');
    fireEvent.click(cascadeBring);
    expect(Number(within(dialog).getByTestId('picker-count').textContent?.replace(/\D/g, '') ?? 0)).toBe(1);
  });

  it('穿戴产业按产品级联展示末层「尺寸 / 网络制式」并支持自由勾选', async () => {
    window.history.replaceState(null, '', '/?c=RU&i=wearable');
    renderPickerHarness();
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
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
