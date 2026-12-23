// @vitest-environment jsdom
// 看板图表按角色展示，兼容旧访客会话、历史链接及选品偏好。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { clearAuthSession, startAuthSession } from '../../auth/session';
import { FiltersProvider, useFilters } from '../../state/FiltersContext';
import type { FiltersState } from '../../state/filtersTypes';
import { ChartContentProvider } from '../../state/chartContent';
import { PageProvider } from '../../state/PageContext';
import { SlotUiProvider, useSlotUi } from '../../components/ProductPicker/slotUi';
import FilterBar from '../../components/FilterBar';
import Dashboard from '../Dashboard';
import { buildProductTree, ownBrand } from '../../components/ProductCascader/tree';

let latestFilters: FiltersState | null = null;
function FiltersProbe() {
  const { state } = useFilters();
  latestFilters = state;
  const { mergeView } = useSlotUi();
  return <output data-testid="active-view">{mergeView ? 'merged' : state.viewMode}</output>;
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

describe('看板视图权限与选品', () => {
  it('访客可从双币摆位分享链接进入，在三种视图间切换并保留选品', async () => {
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

    await waitFor(() => expect(latestFilters?.viewMode).toBe('columns'));
    expect(latestFilters?.columns).toMatchObject({ layout: 'placement', dualCurrency: true });
    const selection = latestFilters?.mains;
    const switcher = () => within(screen.getByTestId('chart-display-basis'));
    expect(switcher().queryByText('合并单图')).toBeNull();
    expect(window.location.search).toContain('view=columns');
    expect(window.location.search).toContain('lay=placement');
    expect(window.location.search).toContain('dc=1');
    fireEvent.click(switcher().getByText('品牌组'));
    await waitFor(() => expect(latestFilters?.columns.layout).toBe('trend'));
    expect(latestFilters?.viewMode).toBe('columns');
    expect(window.location.search).not.toContain('lay=placement');
    fireEvent.click(switcher().getByText('产品组'));
    await waitFor(() => expect(latestFilters?.viewMode).toBe('compare'));
    expect(switcher().queryByText('合并单图')).toBeNull();
    expect(await screen.findByTestId('detail-table-section')).toBeTruthy();
    expect(screen.queryByTestId('detail-layout-toggle')).toBeNull();
    fireEvent.click(switcher().getByText('价格摆位'));
    await waitFor(() => expect(latestFilters?.columns.layout).toBe('placement'));
    expect(latestFilters?.mains).toEqual(selection);
  });

  it.each([
    { user: '访客', guest: true, guestTier: 'normal' as const },
    { user: '旧访客', guest: true, guestTier: 'pro' as const },
    { user: '只读账号', guest: false, guestTier: undefined },
  ])('$user 不从缓存、旧链接或浏览器历史恢复合并单图和 2.0 功能', async (who) => {
    startAuthSession(Date.now(), { ...who, role: 'viewer', mode: 'static' });
    sessionStorage.setItem('LPL3.view.dashboard.mergeView', 'true');
    window.history.replaceState(null, '', '/?c=RU&i=phone&view=merged&merge=1&tour=0');
    renderDashboardShell();
    expect(screen.getByTestId('active-view').textContent).toBe('compare');
    expect(screen.getByTestId('chart-display-basis').textContent).toBe('产品组品牌组价格摆位');
    expect(window.location.search).not.toContain('merge');
    expect(sessionStorage.getItem('LPL3.view.dashboard.mergeView')).not.toBe('true');
    const pop = (view: string) => act(() => {
      window.history.pushState(null, '', '/?c=RU&i=phone&tour=0&view=' + view);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    pop('columns&lay=placement');
    expect(screen.getByTestId('active-view').textContent).toBe('columns');
    pop('merged');
    expect(screen.getByTestId('active-view').textContent).toBe('compare');
    expect(window.location.search).not.toContain('merged');
    expect(document.querySelector('[data-coming-soon]')).toBeNull();
    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    expect(screen.queryByTestId('chart-settings-v2-trigger')).toBeNull();
    expect(screen.queryByText('2.0 功能')).toBeNull();
  });

  it.each(['admin', 'operator'] as const)('%s 可用合并单图与 2.0 入口，切成只读角色立即收起', async (role) => {
    startAuthSession(Date.now(), { user: role, role, mode: 'static' });
    renderDashboardShell();
    const toggle = await screen.findByTestId('chart-display-basis');
    fireEvent.click(within(toggle).getByText('合并单图'));
    expect(screen.getByTestId('active-view').textContent).toBe('merged');
    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    expect(await screen.findByTestId('chart-settings-v2-trigger')).toBeTruthy();
    act(() => { startAuthSession(Date.now(), { user: '只读', role: 'viewer', mode: 'static' }); });
    expect(screen.getByTestId('active-view').textContent).toBe('compare');
    expect(screen.getByTestId('chart-display-basis').textContent).not.toContain('合并单图');
    expect(screen.queryByTestId('chart-settings-v2-trigger')).toBeNull();
    expect(window.location.search).not.toContain('merged');
  });

  it('Pages 从完整看板退出多平台对比时保留选品与筛选，刷新不恢复对比，既有直达链接可用', async () => {
    vi.stubEnv('VITE_PAGES_RUNTIME', '1');
    try {
      window.history.replaceState(null, '', '/?c=RU&i=phone&tour=0&sub=platforms&pcp=old&pcs=DNS&pch=DNS');
      startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
      const first = renderDashboardShell();
      expect(await screen.findByText('← 返回多产品对比')).toBeTruthy();
      const before = new URLSearchParams(window.location.search);
      const selection = latestFilters?.mains;
      expect(before.get('sub')).toBe('platforms');
      expect(before.has('pcp')).toBe(true);
      act(() => { startAuthSession(Date.now(), { user: '访客', role: 'viewer', mode: 'static', guest: true, guestTier: 'normal' }); });
      expect(screen.queryByText('← 返回多产品对比')).toBeNull();
      const after = new URLSearchParams(window.location.search);
      for (const key of ['sub', 'pcp', 'pcs', 'pch']) expect(after.has(key)).toBe(false);
      for (const key of ['c', 'i', 'main', 'g', 'rs', 're', 'cur']) expect(after.get(key)).toEqual(before.get(key));
      expect(latestFilters?.mains).toEqual(selection);
      expect(sessionStorage.getItem('LPL3.view.dashboard.priceSubview')).toBe('"multi"');
      first.unmount();
      const refreshed = renderDashboardShell();
      expect(screen.queryByText('← 返回多产品对比')).toBeNull();
      refreshed.unmount();
      window.history.replaceState(null, '', '/?c=RU&i=phone&tour=0&sub=platforms');
      renderDashboardShell();
      expect(await screen.findByText('← 返回多产品对比')).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('访客选品浮窗：同时支持「按产品」与「按档位」筛选，自动带出竞品默认不勾选，多我司产品不出现任何拆组按钮且整组合并入单组', async () => {
    startAuthSession(Date.now(), { user: '访客', role: 'viewer', mode: 'static', guest: true, guestTier: 'normal' });
    renderDashboardShell();

    fireEvent.click(screen.getByTestId('product-picker-entry'));
    const dialog = await screen.findByTestId('product-picker-dropdown');
    const initialGroupCount = within(dialog).getAllByTestId('group-card').length;

    // 进入「+ 添加产品组」工作区
    fireEvent.click(within(dialog).getByLabelText('添加产品组'));
    await waitFor(() => expect(within(dialog).getByTestId('selector-toolbar')).toBeTruthy());

    // 1) 保留「按产品 | 按档位」切换条，并可切到按档位矩阵（含按型号/按配置）后再切回按产品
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

  it('管理员保留四视图切换条、按产品|按档位切换器、自动带出竞品默认开启、按对标拆组及明细合并视图切换', async () => {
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
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });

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
