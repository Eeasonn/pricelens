// @vitest-environment jsdom
// 2026-12-15 访客普通版 vs 访客 Pro 版功能收敛与全量能力对照回归测试
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { clearAuthSession, startAuthSession } from '../../auth/session';
import { FiltersProvider, useFilters } from '../../state/FiltersContext';
import type { FiltersState } from '../../state/filtersTypes';
import { ChartContentProvider } from '../../state/chartContent';
import { PageProvider } from '../../state/PageContext';
import { SlotUiProvider } from '../../components/ProductPicker/slotUi';
import FilterBar from '../../components/FilterBar';
import Dashboard from '../Dashboard';
import { buildProductTree, ownBrand } from '../../components/ProductCascader/tree';

let latestFilters: FiltersState | null = null;
function FiltersProbe() {
  const { state } = useFilters();
  latestFilters = state;
  return null;
}

function renderDashboardShell() {
  return render(
    <AntdApp>
      <PageProvider>
        <FiltersProvider>
          <ChartContentProvider>
            <SlotUiProvider>
              <FiltersProbe />
              <FilterBar />
              <Dashboard />
            </SlotUiProvider>
          </ChartContentProvider>
        </FiltersProvider>
      </PageProvider>
    </AntdApp>,
  );
}

beforeEach(() => {
  latestFilters = null;
  try {
    localStorage.clear();
  } catch { /* ignore */ }
  try {
    sessionStorage.clear();
  } catch { /* ignore */ }
  window.history.replaceState(null, '', '/?c=RU&i=phone&tour=0');
});

afterEach(() => {
  cleanup();
  clearAuthSession();
});

describe('访客普通版 vs 访客 Pro 版（2026-12-15）', () => {
  it('访客普通版：隐藏图表四视图切换条与明细「分页签 | 合并视图」切换条，且自动将品牌组/摆位/合并 URL 归一回产品组', async () => {
    const tree = buildProductTree('phone', 'RU');
    const huaweiModels = tree
      .find((b) => b.key === ownBrand())!
      .series.flatMap((s) => s.models)
      .filter((m) => m.romrams.length > 0);
    expect(huaweiModels.length).toBeGreaterThanOrEqual(2);
    const m0 = `${huaweiModels[0].modelId}__${huaweiModels[0].romrams[0].romram}`;
    const m1 = `${huaweiModels[1].modelId}__${huaweiModels[1].romrams[0].romram}`;
    window.history.replaceState(
      null,
      '',
      `/?c=RU&i=phone&main=${encodeURIComponent(`${m0},${m1}`)}&view=columns&lay=placement&dc=1&tour=0`,
    );
    startAuthSession(Date.now(), { user: '访客', role: 'viewer', mode: 'static', guest: true, guestTier: 'normal' });

    renderDashboardShell();

    await waitFor(() => expect(latestFilters?.viewMode).toBe('compare'));
    expect(screen.queryByTestId('chart-display-basis')).toBeNull();
    expect(window.location.search).not.toContain('view=columns');
    expect(window.location.search).not.toContain('lay=placement');

    // 多产品组下，普通版明细区锁定分页签，不提供「分页签 | 合并视图」切换条
    await waitFor(() => expect(screen.getByTestId('detail-table-section')).toBeTruthy());
    expect(screen.queryByTestId('detail-layout-toggle')).toBeNull();
  });

  it('访客标准版选品浮窗：同时支持「按产品」与「按档位」筛选，自动带出竞品默认不勾选，多我司产品不出现任何拆组按钮且整组合并入单组', async () => {
    startAuthSession(Date.now(), { user: '访客', role: 'viewer', mode: 'static', guest: true, guestTier: 'normal' });
    renderDashboardShell();

    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');
    const initialGroupCount = within(dialog).getAllByTestId('group-card').length;

    // 进入「+ 添加产品组」工作区
    fireEvent.click(within(dialog).getByLabelText('添加产品组'));
    await waitFor(() => expect(within(dialog).getByTestId('selector-toolbar')).toBeTruthy());

    // 1) 标准版同样保留「按产品 | 按档位」切换条，并可切到按档位矩阵（含按型号/按配置）后再切回按产品
    const modeCtrl = within(dialog).getByTestId('picker-mode-control');
    expect(modeCtrl).toBeTruthy();
    fireEvent.click(within(modeCtrl).getByRole('radio', { name: '按档位' }));
    expect(await within(dialog).findByTestId('tier-granularity-switch')).toBeTruthy();
    fireEvent.click(within(modeCtrl).getByRole('radio', { name: '按产品' }));
    const cascade = await within(dialog).findByTestId('product-cascade');

    // 2) 「自动带出竞品」保留但默认未勾选
    const autoBenchSwitch = within(dialog).getByTestId('ws-auto-bench');
    expect(autoBenchSwitch.getAttribute('aria-checked')).toBe('false');

    // 3) 勾选首列「Huawei」整品牌（一次性勾选各系列代表我司机型 ≥2 款）：
    //    因自动带出竞品默认未勾选，草稿仅含我司产品，且底栏不出现「按我司对标拆为 K 组」
    const treeEl = within(cascade).getByRole('tree');
    const brandCol = treeEl.querySelectorAll(':scope > [role=group]')[0] as HTMLElement;
    const huaweiBrandCb = within(brandCol).getAllByRole('checkbox')[0];
    fireEvent.click(huaweiBrandCb);

    const pickedCount = Number(within(dialog).getByTestId('picker-count').textContent?.replace(/\D/g, '') ?? 0);
    expect(pickedCount).toBeGreaterThanOrEqual(2);
    expect(within(dialog).queryByTestId('picker-apply-split')).toBeNull();
    expect(within(dialog).queryByTestId('ws-split-guide')).toBeNull();

    // 4) 点击「添加产品组」回到列表：作为单个产品组整体加入，且全部组卡均无「按对标拆组」按钮
    fireEvent.click(within(dialog).getByTestId('picker-apply'));
    await waitFor(() => expect(within(dialog).getAllByTestId('group-card')).toHaveLength(initialGroupCount + 1));
    expect(within(dialog).queryByTestId('group-split-benchmark')).toBeNull();
  });

  it('访客 Pro 版：完整保留四视图切换条、按产品|按档位切换器、自动带出竞品默认开启、按对标拆组及明细合并视图切换', async () => {
    const tree = buildProductTree('phone', 'RU');
    const huaweiModels = tree
      .find((b) => b.key === ownBrand())!
      .series.flatMap((s) => s.models)
      .filter((m) => m.romrams.length > 0);
    const m0 = `${huaweiModels[0].modelId}__${huaweiModels[0].romrams[0].romram}`;
    const m1 = `${huaweiModels[1].modelId}__${huaweiModels[1].romrams[0].romram}`;
    window.history.replaceState(
      null,
      '',
      `/?c=RU&i=phone&main=${encodeURIComponent(`${m0},${m1}`)}&tour=0`,
    );
    startAuthSession(Date.now(), { user: '访客 Pro', role: 'viewer', mode: 'static', guest: true, guestTier: 'pro' });

    renderDashboardShell();

    // 1) 主图四视图切换条与多组明细切换条均可见
    expect(await screen.findByTestId('chart-display-basis')).toBeTruthy();
    expect(await screen.findByTestId('detail-layout-toggle')).toBeTruthy();

    // 2) 选品浮窗工作区保留「按产品 | 按档位」且「自动带出竞品」默认勾选；勾选多款我司产品出现「按我司对标拆为 K 组」
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');
    fireEvent.click(within(dialog).getByLabelText('添加产品组'));
    expect(await within(dialog).findByTestId('picker-mode-control')).toBeTruthy();
    expect(within(dialog).getByTestId('ws-auto-bench').getAttribute('aria-checked')).toBe('true');

    const cascade = await within(dialog).findByTestId('product-cascade');
    const treeEl = within(cascade).getByRole('tree');
    const brandCol = treeEl.querySelectorAll(':scope > [role=group]')[0] as HTMLElement;
    fireEvent.click(within(brandCol).getAllByRole('checkbox')[0]);
    expect(await within(dialog).findByTestId('picker-apply-split')).toBeTruthy();
  });
});
