// @vitest-environment jsdom
// ============================================================================
// 2026-12-13 Track 4 架构与体验一致性专项回归测试：
// · P0-4：SlotUiProvider 监听 popstate 双向同步 mergeView 与 liveMergeView（不反向抢写 URL）
// · UX-5：「按对标拆组」后的「重新合并」（autoSplitUndo）跨浮窗关闭/重开保留，任意后续手动改动或切国/切产业自动清空
// · P1-15：TierBoardView / RecommendPopover 内置 Tooltip 显式挂载 zIndex=POPOVER_Z (1600 > 1500)
// · P1-16：工作区两步 Escape（先清搜索/档位筛选再退回列表）、公共模板跨国「按档位 → 按产品（含他国）」保词跳转与面板算宽、
//         多图底卡模式隐藏死开关「销毛率」且不污染设置角标、悬停全隐面板时「⚙ 设置」角标不闪烁、
//         「价格摆位」支持直入「多平台对比 →」且「多平台对比」保留顶部 4 视图切换一键直出
// · P1-18：FilterBar 统一 32px 高度基线、「图例」触发钮 28px 与「⚙ 设置」齐平、ProductPicker 全面清除 #8c8c96 低对比色
// ============================================================================
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersActions, FiltersState, MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { ChartContentProvider, useChartContent } from '../../../state/chartContent';
import { getLiveMergeView } from '../../../state/urlSync';
import { dimProduct } from '../../../data';
import { buildIndustryProductTree, buildProductTree, modelNameOf, ownBrand } from '../../ProductCascader/tree';
import { color } from '../../../theme/tokens';
import FilterBar, { FILTER_BAR_CONTROL_H } from '../../FilterBar';
import ProductPickerFlyout from '../ProductPickerModal';
import RecommendPopover from '../RecommendPopover';
import { POPOVER_Z } from '../pickerBits';
import { G } from '../pickerGeometry';
import { cascadeFrameOf } from '../ProductCascade';
import { saveScopedCombo } from '../combos';
import { SlotUiProvider, useSlotUi } from '../slotUi';
import PriceTrend from '../../../chart/PriceTrend';
import ColumnsView from '../../../chart/PriceTrend/ColumnsView';
import LegendTools from '../../../chart/PriceTrend/LegendTools';
import { columnsOf } from '../../../chart/PriceTrend/columnsModel';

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

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

const installStorage = (): void => {
  const w = window as unknown as { localStorage?: Storage };
  if (
    w.localStorage &&
    typeof w.localStorage.setItem === 'function' &&
    (() => {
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

const PICKER_SOURCES = import.meta.glob<string>(['../*.tsx', '../*.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
});
const PLACEMENT_PANEL_RAW = import.meta.glob<string>('../../../chart/PriceTrend/PlacementPanel.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
});

function buildTwoPhoneGroups(cc = 'RU'): MainProduct[] {
  const tree = buildProductTree('phone', cc);
  const ownModels = tree
    .find((b) => b.key === ownBrand())!
    .series.flatMap((s) => s.models)
    .filter((m) => m.romrams.length > 0);
  const compModels = tree
    .filter((b) => b.key !== ownBrand())
    .flatMap((b) => b.series)
    .flatMap((s) => s.models)
    .filter((m) => m.romrams.length > 0);
  const selOf = (m: (typeof ownModels)[number]): ProductSelection => ({
    modelId: m.modelId,
    romram: m.romrams[0].romram,
    skuIds: m.romrams[0].colors[0] ? [m.romrams[0].colors[0].skuId] : [],
  });
  return [
    { id: 'g-1', main: selOf(ownModels[0]), compares: [selOf(compModels[0])], auto: false },
    { id: 'g-2', main: selOf(ownModels[1]), compares: [selOf(compModels[1])], auto: false },
  ];
}

function findForeignOnlyPhoneModel(cc: string): { modelId: string; sel: ProductSelection } {
  const byModel = new Map<string, { inCc: boolean; hasForeign: boolean; sel: ProductSelection | null }>();
  for (const p of dimProduct) {
    if (p.industry !== 'phone') continue;
    const entry = byModel.get(p.model_id) ?? { inCc: false, hasForeign: false, sel: null };
    if (p.countries.includes(cc)) entry.inCc = true;
    if (p.countries.some((c) => c !== cc)) entry.hasForeign = true;
    if (!entry.sel) entry.sel = { modelId: p.model_id, romram: p.romram, skuIds: [p.sku_id] };
    byModel.set(p.model_id, entry);
  }
  for (const [modelId, v] of byModel.entries()) {
    if (!v.inCc && v.hasForeign && v.sel) return { modelId, sel: v.sel };
  }
  throw new Error(`No foreign-only phone model for ${cc}`);
}

beforeEach(() => {
  installStorage();
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
  try {
    sessionStorage.clear();
  } catch {
    /* ignore */
  }
  window.history.replaceState(null, '', '/?p=dashboard&c=RU&i=phone');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('P0-4 & UX-5 · SlotUi popstate 同步与「按对标拆组 → 重新合并」跨开关持久化', () => {
  it('P0-4：浏览器前进/后退触发 popstate 时，SlotUiProvider 从 URL 同步 mergeView 与 liveMergeView 且不反向覆写 URL', async () => {
    const twoGroups = buildTwoPhoneGroups('RU');
    let latestMerge = false;
    let filtersActions: FiltersActions | null = null;
    function Probe() {
      const { actions } = useFilters();
      const { mergeView } = useSlotUi();
      filtersActions = actions;
      latestMerge = mergeView;
      return <span data-testid="merge-probe">{String(mergeView)}</span>;
    }

    render(
      <AntdApp>
        <FiltersProvider>
          <SlotUiProvider>
            <Probe />
          </SlotUiProvider>
        </FiltersProvider>
      </AntdApp>,
    );

    act(() => {
      filtersActions!.setMains(twoGroups);
    });
    expect(latestMerge).toBe(false);

    // 模拟浏览器前进到合并单图 URL
    act(() => {
      window.history.pushState(null, '', '/?p=dashboard&c=RU&i=phone&view=merged');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(latestMerge).toBe(true));
    expect(getLiveMergeView()).toBe(true);
    expect(new URLSearchParams(window.location.search).get('view')).toBe('merged');

    // 模拟浏览器后退回普通产品组 URL（无 view=merged）
    act(() => {
      window.history.pushState(null, '', '/?p=dashboard&c=RU&i=phone');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(latestMerge).toBe(false));
    expect(getLiveMergeView()).toBe(false);

    // 切到 ?p=config 时 popstate 不误改看板 mergeView
    act(() => {
      window.history.pushState(null, '', '/?p=dashboard&c=RU&i=phone&view=merged');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(latestMerge).toBe(true));
    act(() => {
      window.history.pushState(null, '', '/?p=config');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(latestMerge).toBe(true);
  });

  it('UX-5：点击「按对标拆组」并点「应用」关闭浮窗查看图表后，再次打开浮窗仍保留「重新合并」；后续任意手动编辑或切国家/产业自动清除', async () => {
    let latestState: FiltersState | null = null;
    let latestActions: FiltersActions | null = null;
    let latestAutoUndo: unknown = null;
    function Spy() {
      const { state, actions } = useFilters();
      const { autoSplitUndo } = useSlotUi();
      latestState = state;
      latestActions = actions;
      latestAutoUndo = autoSplitUndo;
      return null;
    }

    render(
      <AntdApp>
        <FiltersProvider>
          <ChartContentProvider>
            <SlotUiProvider>
              <Spy />
              <FilterBar />
            </SlotUiProvider>
          </ChartContentProvider>
        </FiltersProvider>
      </AntdApp>,
    );

    // 1. 打开选品器，新建含多款华为的大组并对该组执行「按对标拆组」
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    let dialog = await screen.findByTestId('product-picker-dropdown');
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    fireEvent.click(within(dialog).getByRole('radio', { name: '按档位' }));
    const board = await within(dialog).findByTestId('tier-board');
    fireEvent.click(within(board).getByTestId('tier-select-all'));
    fireEvent.click(within(dialog).getByTestId('picker-apply'));
    await within(dialog).findByTestId('group-card-list');

    const preSplitCount = within(dialog).getAllByTestId('group-card').length;
    const bigCard = within(dialog).getAllByTestId('group-card')[preSplitCount - 1];
    fireEvent.click(within(bigCard).getByTestId('group-split-benchmark'));
    const confirmPop = await screen.findByTestId('group-split-confirm-popover');
    fireEvent.click(within(confirmPop).getByTestId('group-split-confirm'));

    const postSplitCount = within(dialog).getAllByTestId('group-card').length;
    expect(postSplitCount).toBeGreaterThan(preSplitCount);
    expect(within(dialog).getByTestId('group-split-merge-btn')).toBeTruthy();

    // 2. 点击「应用」提交到看板并关闭选品浮窗
    fireEvent.click(within(dialog).getByTestId('picker-list-apply'));
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
    expect(latestState!.mains.length).toBe(postSplitCount);
    expect(latestAutoUndo).not.toBeNull();

    // 3. 重新打开选品浮窗：「重新合并」依然存在且可一键合并回拆组前状态
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    dialog = await screen.findByTestId('product-picker-dropdown');
    const mergeBtn = await within(dialog).findByTestId('group-split-merge-btn');
    expect(mergeBtn.textContent).toContain('重新合并');
    fireEvent.click(mergeBtn);
    expect(within(dialog).getAllByTestId('group-card').length).toBe(preSplitCount);
    expect(latestAutoUndo).toBeNull();

    // 4. 再次拆组并提交关闭 → 重开后做一次手动修改（如删除一个产品组）→「重新合并」立即清除，绝不覆盖新修改
    const targetCard = within(dialog).getAllByTestId('group-card')[preSplitCount - 1];
    fireEvent.click(within(targetCard).getByTestId('group-split-benchmark'));
    const confirmPop2 = await screen.findByTestId('group-split-confirm-popover');
    fireEvent.click(within(confirmPop2).getByTestId('group-split-confirm'));
    fireEvent.click(within(dialog).getByTestId('picker-list-apply'));
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
    expect(latestAutoUndo).not.toBeNull();

    fireEvent.click(screen.getByTestId('product-picker-entry'));
    dialog = await screen.findByTestId('product-picker-dropdown');
    expect(await within(dialog).findByTestId('group-split-merge-btn')).toBeTruthy();

    // 手动删除第 1 组 → autoSplitUndo 立即置空
    fireEvent.click(within(within(dialog).getAllByTestId('group-card')[0]).getByTestId('group-delete'));
    await waitFor(() => expect(within(dialog).queryByTestId('group-split-merge-btn')).toBeNull());
    expect(latestAutoUndo).toBeNull();

    // 5. 切换国家/产业也会自动清空 autoSplitUndo
    fireEvent.click(within(dialog).getByTestId('picker-list-apply'));
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
    act(() => {
      latestActions!.set({ countryCode: 'SA' });
    });
    expect(latestAutoUndo).toBeNull();
  }, 90_000);
});

describe('P1-15 & P1-16 · 选品浮窗 Tooltip 层级、工作区两步 Escape 与公共模板跨国引导', () => {
  it('P1-15：TierBoardView 与 RecommendPopover 内的型号 Tooltip 显式设置 zIndex=1600（高于 zIndex=1500 的选品浮窗）', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const groups = buildTwoPhoneGroups('RU');
      const mainSel = groups[0].main!;
      const compSel = groups[0].compares[0]!;

      render(
        <AntdApp>
          <FiltersProvider>
            <SlotUiProvider>
              <ProductPickerFlyout open onOpenChange={() => undefined}>
                <button type="button">产业与产品</button>
              </ProductPickerFlyout>
              <RecommendPopover
                mode="auto"
                draft={{ main: mainSel, comps: [], src: {} }}
                recs={{ matrix: [compSel], price: [], pending: [compSel], preset: [] }}
                currency="usd"
                industry="phone"
                countryCode="RU"
                onApply={() => undefined}
                onClose={() => undefined}
              />
            </SlotUiProvider>
          </FiltersProvider>
        </AntdApp>,
      );

      // 先测 RecommendPopover 行名 Tooltip z-index
      const recName = screen.getByTestId('recommend-name');
      fireEvent.mouseEnter(recName);
      await act(async () => {
        vi.advanceTimersByTime(600);
      });
      const recTooltips = Array.from(document.querySelectorAll<HTMLElement>('.ant-tooltip'));
      expect(recTooltips.length).toBeGreaterThan(0);
      expect(Number(recTooltips[recTooltips.length - 1].style.zIndex)).toBe(POPOVER_Z);
      fireEvent.mouseLeave(recName);

      // 进入按档位工作区，测 TierBoardView 行名 Tooltip z-index
      fireEvent.click(screen.getAllByTestId('group-edit')[0]);
      fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
      const board = await screen.findByTestId('tier-board');
      const tierRowName = within(board).getAllByTestId('tier-row-name')[0];
      fireEvent.mouseEnter(tierRowName);
      await act(async () => {
        vi.advanceTimersByTime(600);
      });
      const tierTooltips = Array.from(document.querySelectorAll<HTMLElement>('.ant-tooltip'));
      expect(tierTooltips.some((el) => Number(el.style.zIndex) === POPOVER_Z)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('P1-16 (1)：工作区两步 Escape——有搜索词时首次按 Esc 仅清空搜索并保留已选草稿，二次按 Esc 才退回产品组列表', async () => {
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

    const dialog = await screen.findByTestId('product-picker-dropdown');
    fireEvent.click(within(dialog).getByRole('button', { name: '添加产品组' }));
    fireEvent.click(within(dialog).getByRole('radio', { name: '按档位' }));
    const board = await within(dialog).findByTestId('tier-board');

    // 先勾选一款产品进入草稿
    const firstCheckbox = within(board).getAllByRole('checkbox')[1];
    fireEvent.click(firstCheckbox);
    const countAfterPick = within(dialog).getByTestId('picker-count').textContent;
    expect(countAfterPick).not.toContain('已选 0 款');

    // 输入搜索词后按第 1 次 Escape：只清空搜索词，不退出工作区、不丢弃草稿
    const searchInput = within(dialog).getByLabelText('搜索型号') as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'Pura' } });
    expect(searchInput.value).toBe('Pura');

    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(searchInput.value).toBe('');
    expect(within(dialog).queryByTestId('tier-board')).not.toBeNull();
    expect(within(dialog).getByTestId('picker-count').textContent).toBe(countAfterPick);

    // 搜索已为空时按第 2 次 Escape：正常退出工作区回到产品组列表，且浮窗本身不关闭
    fireEvent.keyDown(searchInput, { key: 'Escape' });
    await waitFor(() => expect(within(dialog).queryByTestId('tier-board')).toBeNull());
    expect(within(dialog).getByTestId('group-card-list')).toBeTruthy();
  });

  it('P1-16 (2)：编辑公共模板时面板按跨国 industryTree 算宽，按档位搜不到他国机型时提供一键保词切「按产品（含他国）」按钮', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&c=SA&i=phone');
    const localGroups = buildTwoPhoneGroups('SA');
    const foreign = findForeignOnlyPhoneModel('SA');
    const foreignName = modelNameOf(foreign.modelId);

    saveScopedCombo({
      industry: 'phone',
      countryCode: 'RU',
      scope: 'public',
      label: '跨国模板检索引导测试',
      cards: [{ id: 'pub-1', main: localGroups[0].main, compares: [], auto: false }],
    });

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

    const dialog = await screen.findByTestId('product-picker-dropdown');
    const pubRow = await within(dialog).findByTestId('template-row-public');
    fireEvent.click(within(pubRow).getByTestId('template-chip-edit'));
    await within(dialog).findByTestId('template-edit-banner');

    // 进入工作区：面板宽度按全产业跨国树（默认 currency = usd）计算，严格宽于单国树
    fireEvent.click(within(dialog).getByTestId('group-edit'));
    fireEvent.click(within(dialog).getByRole('radio', { name: '按档位' }));
    await within(dialog).findByTestId('tier-board');
    const localOnlyW = Math.max(G.panelW, cascadeFrameOf(buildProductTree('phone', 'SA', null), 'usd').total + 2 * G.panelPadX);
    const fullIndustryTree = buildIndustryProductTree('phone', 'SA', null);
    const expectedW = Math.max(G.panelW, cascadeFrameOf(fullIndustryTree, 'usd').total + 2 * G.panelPadX);
    expect(expectedW).toBeGreaterThan(localOnlyW);
    expect(dialog.style.width).toContain(`min(${expectedW}px,`);

    // 在按档位搜索本国不存在的他国独有机型 → 0 命中空态渲染一键跳转提示
    const searchInput = within(dialog).getByLabelText('搜索型号') as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: foreignName } });

    const switchHint = await within(dialog).findByTestId('tier-cross-country-switch-hint');
    expect(switchHint.textContent).toContain('当前国家无此机型？切到「按产品（含他国）」查找 →');
    fireEvent.click(switchHint);

    // 切到「按产品（含他国）」且保留原搜索词 foreignName，能够直接找到该他国机型
    const cascade = await within(dialog).findByTestId('product-cascade');
    expect((within(dialog).getByLabelText('搜索型号') as HTMLInputElement).value).toBe(foreignName);
    expect((within(dialog).getByTestId('cascade-include-cross-country') as HTMLInputElement).checked).toBe(true);
    await waitFor(() => {
      expect(within(cascade).getAllByTestId('cascade-cross-country-tag').length).toBeGreaterThan(0);
    });
  });
});

describe('P1-16 (3) & P1-18 · 图表工具行/设置抽屉一致性、多平台对比视图切换与高度/对比度基线', () => {
  it('P1-16 (3a/3b)：多组分图（splitActive）隐藏死开关「销毛率」且不亮幽灵角标；悬停折线全隐面板时「⚙ 设置」角标不闪烁', async () => {
    const twoGroups = buildTwoPhoneGroups('RU');
    // 预置会话里曾开启过销毛率 + 独立 Y 轴（yAlign=false）
    sessionStorage.setItem('LPL3.view.dashboard.marginOn', 'true');
    sessionStorage.setItem('LPL3.view.dashboard.yAlign', 'false');

    function SeedTwoGroups() {
      const { actions } = useFilters();
      useStateInit(() => {
        actions.setMains(twoGroups);
      });
      return null;
    }

    render(
      <AntdApp>
        <FiltersProvider>
          <ChartContentProvider>
            <SlotUiProvider>
              <SeedTwoGroups />
              <PriceTrend />
            </SlotUiProvider>
          </ChartContentProvider>
        </FiltersProvider>
      </AntdApp>,
    );

    const notchTitles = await screen.findAllByTestId('panel-notch-title');
    const panels = notchTitles.map((el) => el.parentElement as HTMLElement);
    expect(panels.length).toBe(2);

    // 1) splitActive=true 时，即使 sessionStorage 中残留旧 marginOn=true，设置角标也不亮（无幽灵 1），抽屉内也不渲染「销毛率」
    expect(screen.queryByTestId('chart-settings-badge')).toBeNull();
    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    const settingsPanel = await screen.findByTestId('chart-unified-settings');
    expect(within(settingsPanel).queryByText('销毛率')).toBeNull();

    // 2) 打开 2.0 功能二级菜单，给面板 1 设置手动 Y 轴上限 → 角标稳定显示 1
    fireEvent.click(within(settingsPanel).getByTestId('chart-settings-v2-trigger'));
    const v2Submenu = await screen.findByTestId('chart-settings-v2-submenu');
    expect(within(v2Submenu).queryByText('销毛率')).toBeNull();
    const raiseMaxBtn = within(v2Submenu).getByRole('button', { name: /^上限增加 \d+$/ });
    fireEvent.click(raiseMaxBtn);
    await waitFor(() => expect(screen.getByTestId('chart-settings-badge').textContent).toBe('1'));
    // 关闭设置弹层
    fireEvent.click(screen.getByTestId('chart-settings-btn'));

    // 3) 在图例里隐藏第 2 个产品组的全部折线，使面板 2 无可见折线（yRangeScale=null）
    fireEvent.click(screen.getByTestId('legend-tools-trigger'));
    const legendSections = await screen.findAllByTestId('legend-section');
    const sec2Rows = within(legendSections[1]).getAllByTestId('legend-row');
    for (const r of sec2Rows) {
      const hideBtn = within(r).getByRole('button', { name: /^隐藏 / });
      fireEvent.click(hideBtn);
    }
    fireEvent.click(screen.getByTestId('legend-tools-trigger'));

    // 鼠标在面板 2（无可见折线）与面板 1 之间来回悬停：「设置 1」角标始终稳定为 1，不闪烁跳回 0
    fireEvent.mouseEnter(panels[1]);
    expect(screen.getByTestId('chart-settings-badge').textContent).toBe('1');
    fireEvent.mouseEnter(panels[0]);
    expect(screen.getByTestId('chart-settings-badge').textContent).toBe('1');
    fireEvent.mouseEnter(panels[1]);
    expect(screen.getByTestId('chart-settings-badge').textContent).toBe('1');
  });

  it('P1-16 (3c/3d)：「价格摆位」设置抽屉支持直达「多平台对比 →」；多平台对比保留顶部 4 视图切换一键退出且保留「← 返回多产品对比」', async () => {
    const twoGroups = buildTwoPhoneGroups('RU');
    const brandTree = buildProductTree('phone', 'RU');
    const colGroups = columnsOf(twoGroups, { countryCode: 'RU', brandOrder: brandTree.map((b) => b.key) });

    let latestSubview = 'products';
    let latestViewMode = 'columns';
    function Shell() {
      const { state, actions } = useFilters();
      const { priceSubview } = useChartContent();
      latestSubview = priceSubview;
      latestViewMode = state.viewMode;
      useStateInit(() => {
        actions.setMains(twoGroups);
        actions.setViewMode('columns');
        actions.setColumns({ groupBy: 'brand', layout: 'placement' });
      });
      return state.viewMode === 'columns' && priceSubview !== 'platforms' ? (
        <ColumnsView groups={colGroups} />
      ) : (
        <PriceTrend />
      );
    }

    render(
      <AntdApp>
        <FiltersProvider>
          <ChartContentProvider>
            <SlotUiProvider>
              <Shell />
            </SlotUiProvider>
          </ChartContentProvider>
        </FiltersProvider>
      </AntdApp>,
    );

    await waitFor(() => expect(screen.getAllByTestId('placement-panel').length).toBeGreaterThan(0));

    // 在「价格摆位」打开 ⚙ 设置 → 2.0 功能 → 可见「多平台对比 →」无需先切视图
    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    fireEvent.click(await screen.findByTestId('chart-settings-v2-trigger'));
    const entry = await screen.findByText('多平台对比 →');
    fireEvent.click(entry);

    // 已进入多平台对比：顶部 DisplayBasisSwitch 依然常驻可达，4 档均未选中，且「← 返回多产品对比」正常工作
    await waitFor(() => expect(latestSubview).toBe('platforms'));
    expect(screen.getByTestId('platform-compare-header')).toBeTruthy();
    expect(screen.getByText('← 返回多产品对比')).toBeTruthy();
    expect(screen.getByTestId('chart-platform-subview-tag').textContent).toBe('多平台对比');

    const basisSwitch = screen.getByTestId('chart-display-basis');
    expect(within(basisSwitch).queryByRole('radio', { checked: true })).toBeNull();

    // 直接点击顶部「产品组」即可一键退出多平台对比并落入「产品组」视图，同时清理 URL pcp 参数
    const compareRadio = within(
      within(basisSwitch).getByText('产品组').closest('.ant-segmented-item') as HTMLElement,
    ).getByRole('radio');
    fireEvent.click(compareRadio);

    await waitFor(() => expect(latestSubview).toBe('products'));
    expect(latestViewMode).toBe('compare');
    expect(window.location.search).not.toContain('pcp=');
  });

  it('P1-18：FilterBar 右簇控件统一 32px 高度、「图例」触发钮提升至 28px 与「⚙ 设置」齐平、ProductPicker 消除 #8c8c96 且 PlacementPanel 无刻度线', () => {
    render(
      <AntdApp>
        <FiltersProvider>
          <ChartContentProvider>
            <SlotUiProvider>
              <FilterBar showTime />
              <LegendTools
                series={[]}
                hiddenKeys={new Set()}
                onSetHidden={() => undefined}
                onHover={() => undefined}
              />
            </SlotUiProvider>
          </ChartContentProvider>
        </FiltersProvider>
      </AntdApp>,
    );

    // 1) FilterBar 高度统一 32px
    expect(FILTER_BAR_CONTROL_H).toBe(32);
    const pickerEntry = screen.getByTestId('product-picker-entry');
    const currencySeg = screen.getByLabelText('币种');
    const granSeg = screen.getByLabelText('时间粒度');
    const timePicker = document.querySelector<HTMLElement>('.xbrush-range-picker')!;
    expect(pickerEntry.style.height).toBe('32px');
    expect(currencySeg.style.height).toBe('32px');
    expect(granSeg.style.height).toBe('32px');
    expect(granSeg.className).not.toContain('ant-segmented-sm');
    expect(timePicker.style.height).toBe('32px');

    // 2) 图例触发按钮高度 28px
    const legendBtn = screen.getByTestId('legend-tools-trigger');
    expect(legendBtn.style.height).toBe('28px');

    // 3) ProductPicker 全目录已彻底清除 #8c8c96 低对比硬编码，统一使用 color.mute (#737373)
    expect(color.mute).toBe('#737373');
    const pickerEntries = Object.entries(PICKER_SOURCES);
    expect(pickerEntries.length).toBeGreaterThan(10);
    for (const [, src] of pickerEntries) {
      expect(src.toLowerCase()).not.toContain('#8c8c96');
    }

    // 4) PlacementPanel 已清理冗余 tickYs prop 且未绘制任何横向刻度线（严守「摆位图中不要有刻度线」）
    const placementPanelSrc = Object.values(PLACEMENT_PANEL_RAW)[0] ?? '';
    expect(placementPanelSrc.length).toBeGreaterThan(100);
    expect(placementPanelSrc).not.toContain('tickYs');
  });
});

function useStateInit(fn: () => void): void {
  useEffect(() => {
    fn();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
