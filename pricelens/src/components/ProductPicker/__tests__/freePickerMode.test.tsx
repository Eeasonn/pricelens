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

describe('ProductPicker 双模式 UI：默认对标组 + 自由选品一屏多选与摆位直达', () => {
  it('默认进入「对标组」，切到「自由选品」隐藏竞品对标矩阵开关，支持全选我司/竞品、直选摆位并应用零自动匹配', async () => {
    renderPickerHarness();
    expect(latestState?.pickerMode ?? 'group').toBe('group');
    const origGroupCount = latestState!.mains.length;
    const origHasCompares = latestState!.mains.some((m) => m.compares.length > 0);
    expect(origGroupCount).toBeGreaterThan(0);

    // 1. 打开选品浮窗：默认处于「对标组」，保留竞品对标矩阵自动开关
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');
    expect(within(dialog).getByTestId('picker-mode-switch')).toBeTruthy();
    expect(within(dialog).getByTestId('auto-bring')).toBeTruthy();
    expect(within(dialog).queryByTestId('free-picker-panel')).toBeNull();

    // 2. 切到「自由选品」：竞品对标矩阵开关消失，直接展示一屏三栏多选面板
    fireEvent.click(within(dialog).getByText('自由选品'));
    const freePanel = await within(dialog).findByTestId('free-picker-panel');
    expect(within(dialog).queryByTestId('auto-bring')).toBeNull();

    // 3. 清空后点「全选我司」，再切底栏形态为「摆位」，点「应用」
    const clearBtn = within(freePanel).queryByTestId('free-clear-all');
    if (clearBtn) fireEvent.click(clearBtn);
    const tree = buildProductTree('phone', 'RU');
    const expectedOwnPrimary = picksForOwn(tree, 'primary', 'RU', 'phone').length;

    fireEvent.click(within(freePanel).getByTestId('free-pick-own'));
    await waitFor(() => {
      expect(within(freePanel).getAllByTestId('free-selected-row')).toHaveLength(expectedOwnPrimary);
    });

    // 点选「摆位」并应用
    fireEvent.click(within(within(freePanel).getByTestId('free-layout-switch')).getByText('摆位'));
    fireEvent.click(within(freePanel).getByTestId('free-picker-apply'));

    await waitFor(() => {
      expect(latestState?.pickerMode).toBe('free');
      expect(latestState?.viewMode).toBe('columns');
      expect(latestState?.columns.layout).toBe('placement');
      expect(latestState?.mains).toHaveLength(expectedOwnPrimary);
    });
    // 严格验证：零自动带出竞品
    for (const card of latestState!.mains) {
      expect(card.compares).toEqual([]);
      expect(card.auto).toBe(false);
    }
    // 顶部入口展示「自由 · N 款」而非「共 N 组」
    expect(screen.getByTestId('entry-free-count').textContent).toContain(`自由 · ${expectedOwnPrimary} 款`);

    // 4. 再打开选品器：自动落回「自由选品」；切回「对标组」完整还原原对标组（含竞品）
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog2 = await screen.findByTestId('product-picker-dropdown');
    expect(within(dialog2).getByTestId('free-picker-panel')).toBeTruthy();

    fireEvent.click(within(dialog2).getByText('对标组'));
    await within(dialog2).findByTestId('group-card-list');
    // 点应用还原对标组模式
    fireEvent.click(within(dialog2).getByTestId('picker-switch-to-group-edit'));
    fireEvent.click(within(dialog2).getByTestId('picker-list-apply'));
    await waitFor(() => {
      expect(latestState?.pickerMode).toBe('group');
      expect(latestState?.mains).toHaveLength(origGroupCount);
      expect(latestState?.mains.some((m) => m.compares.length > 0)).toBe(origHasCompares);
    });
  });

  it('在「对标组」品牌只读视图下提供一键「切到自由选品」逃生口', async () => {
    window.history.replaceState(null, '', '/?c=RU&i=phone&view=columns');
    renderPickerHarness();
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');
    const btn = await within(dialog).findByTestId('picker-switch-to-free');
    fireEvent.click(btn);
    expect(await within(dialog).findByTestId('free-picker-panel')).toBeTruthy();
  });

  it('穿戴产业下自由选品直接展示末层「尺寸 / 网络制式」配置胶囊并可单点勾选', async () => {
    window.history.replaceState(null, '', '/?c=RU&i=wearable');
    renderPickerHarness();
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');
    fireEvent.click(within(dialog).getByText('自由选品'));
    const freePanel = await within(dialog).findByTestId('free-picker-panel');
    const clearBtn = within(freePanel).queryByTestId('free-clear-all');
    if (clearBtn) fireEvent.click(clearBtn);

    fireEvent.click(within(freePanel).getByTestId('free-pick-comp'));
    await waitFor(() => {
      expect(within(freePanel).getAllByTestId('free-selected-row').length).toBeGreaterThan(0);
    });
    // 确认穿戴中栏包含带网络制式的末层配置胶囊（如 40mm / 蓝牙 或 44mm / LTE）
    const panelText = freePanel.textContent ?? '';
    expect(/mm\s*\/\s*(蓝牙|LTE)/.test(panelText)).toBe(true);
  });
});
