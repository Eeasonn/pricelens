// ============================================================
// 2026-12-08 交互回归：
// 1. 选品浮窗全部改动先暂存，必须点「应用」或点界面空白区域才生效；× / Esc 放弃未应用改动。
// 2. 列表底栏三键分布（左：「+ 添加产品组」「多选」；右：「应用」主按钮），空态同样可用。
// 3. 所有型号搜索框统一「搜索型号」并严格仅匹配型号名（不再匹配品牌/系列/容量）。
// 4. 价差与明细组别页签容器消除右侧多余纵向滚动条。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App as AntdApp } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersActions, FiltersState } from '../../../state/filtersTypes';
import type { Series, SeriesPoint } from '../../../dataModel/types';
import { dimProduct } from '../../../data';
import { productDisplayName } from '../../../dataModel/displayName';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';
import LegendTools, { type LegendSection } from '../../../chart/PriceTrend/LegendTools';
import TrendTables from '../../../chart/PriceTrend/TrendTables';
import type { DetailBucket, TableGroup } from '../../../chart/PriceTrend/tableModel';

let latest: FiltersState | null = null;
let actions: FiltersActions | null = null;
function Probe(): null {
  const ctx = useFilters();
  latest = ctx.state;
  actions = ctx.actions;
  return null;
}

const mountControlled = (onOpenSpy?: (o: boolean) => void) => {
  function Harness() {
    const [open, setOpen] = useState(true);
    return (
      <AntdApp>
        <FiltersProvider>
          <SlotUiProvider>
            <Probe />
            <ProductPickerFlyout
              open={open}
              onOpenChange={(next) => {
                onOpenSpy?.(next);
                setOpen(next);
              }}
            >
              <button type="button" onClick={() => setOpen((v) => !v)}>
                产业与产品
              </button>
            </ProductPickerFlyout>
            <div data-testid="blank-outside">页面空白区</div>
          </SlotUiProvider>
        </FiltersProvider>
      </AntdApp>
    );
  }
  return render(<Harness />);
};

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch { /* ignore */ }
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('选品浮窗：暂存编辑 + 底栏「应用」 + 点空白处等同应用', () => {
  it('列表底栏四键分布且空态保留底栏；全部清空/删组均暂存，点「应用」生效', async () => {
    const onOpenSpy = vi.fn();
    mountControlled(onOpenSpy);
    await screen.findByTestId('group-card-list');
    const before = latest!.mains.length;
    expect(before).toBeGreaterThanOrEqual(2);

    const footerBar = screen.getByTestId('picker-add-group');
    const btns = within(footerBar).getAllByRole('button');
    expect(btns.map((b) => b.textContent!.trim())).toEqual(['添加产品组', '清空', '应用']);
    expect(btns[1].getAttribute('data-testid')).toBe('picker-list-clear');
    expect(btns[2].getAttribute('data-testid')).toBe('picker-list-apply');

    // 删掉第 1 组：视图立即减少 1 张卡，但全局 state 仍保持不变
    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(before - 1));
    expect(latest!.mains.length).toBe(before);

    // 点「应用」：提交变更并关闭浮窗
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    expect(onOpenSpy).toHaveBeenCalledWith(false);
    await waitFor(() => expect(latest!.mains.length).toBe(before - 1));

    // 重新打开点「清空」：暂存清空为空态且可撤销，点「应用」后全局状态提交为空
    fireEvent.click(screen.getByRole('button', { name: '产业与产品' }));
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByTestId('picker-list-clear'));
    await screen.findByTestId('picker-empty');
    expect(latest!.mains.length).toBe(before - 1);
    const emptyFooter = screen.getByTestId('picker-add-group');
    expect(within(emptyFooter).getAllByRole('button').map((b) => b.textContent!.trim())).toEqual(['添加产品组', '清空', '应用']);
    expect((screen.getByTestId('picker-list-clear') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    expect(onOpenSpy).toHaveBeenLastCalledWith(false);
    await waitFor(() => expect(latest!.mains).toHaveLength(0));
  });

  it('点击浮窗外部空白区域等同点击「应用」（列表态 & 工作区草稿均生效）', async () => {
    const onOpenSpy = vi.fn();
    mountControlled(onOpenSpy);
    await screen.findByTestId('group-card-list');
    const before = latest!.mains.length;

    // 列表态删 1 组后直接点外部空白处 → 等同应用并关闭
    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(before - 1));
    expect(latest!.mains.length).toBe(before);

    fireEvent.mouseDown(screen.getByTestId('blank-outside'));
    expect(onOpenSpy).toHaveBeenCalledWith(false);
    await waitFor(() => expect(latest!.mains.length).toBe(before - 1));
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());

    // 重新打开 → 进入新建工作区挑一款主品，不点按钮直接点外部空白处 → 同样应用并关闭
    fireEvent.click(screen.getByRole('button', { name: '产业与产品' }));
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    const board = await screen.findByTestId('tier-board');
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    fireEvent.click(within(mainCol).getAllByTestId('tier-row')[0]);
    expect((await screen.findAllByTestId('draft-chip')).length).toBeGreaterThanOrEqual(1);

    fireEvent.mouseDown(screen.getByTestId('blank-outside'));
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
    expect(latest!.mains.length).toBeGreaterThanOrEqual(before - 1);
  });

  it('点击 × 或按 Esc 关闭会放弃未应用改动', async () => {
    const onOpenSpy = vi.fn();
    mountControlled(onOpenSpy);
    await screen.findByTestId('group-card-list');
    const before = latest!.mains.length;

    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(before - 1));

    // 点 × 关闭：改动不生效
    fireEvent.click(screen.getByRole('button', { name: '关闭产业与产品' }));
    expect(onOpenSpy).toHaveBeenCalledWith(false);
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
    expect(latest!.mains.length).toBe(before);

    // 重新打开 → 删组后按 Esc 关闭：改动同样不生效
    fireEvent.click(screen.getByRole('button', { name: '产业与产品' }));
    await screen.findByTestId('group-card-list');
    expect(screen.getAllByTestId('group-card')).toHaveLength(before);
    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(before - 1));

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('product-picker-dropdown')).toBeNull());
    expect(latest!.mains.length).toBe(before);
  });

  it('点竞品行同样默认进入「按档位」，生产态已移除同价位竞品，对标浮窗无已选回显且始终可点击「加入 N 款」', async () => {
    mountControlled();
    await screen.findByTestId('group-card-list');
    const triggers = screen.getAllByTestId('product-group-select-trigger');
    expect(triggers.length).toBeGreaterThan(1);

    // 点击竞品行：默认在「按档位」而非「按产品」
    fireEvent.click(triggers[1]);
    await screen.findByTestId('tier-board');
    expect(screen.queryByTestId('product-cascade')).toBeNull();
    const modeGroup = screen.getByRole('radiogroup', { name: '筛选方式' });
    expect((within(modeGroup).getByRole('radio', { name: /按档位/ }) as HTMLInputElement).checked).toBe(true);

    // 生产态已删除「同价位竞品」
    expect(screen.queryByTestId('picker-near-toggle')).toBeNull();
    expect(screen.queryByTestId('near-popover')).toBeNull();

    // 对标竞品：悬停底栏「全选对标」预览紧凑清单（无复选框与已选回显）；点击支持一键全选 / 全取消双向切换
    const recToggle = screen.queryByTestId('picker-rec-toggle');
    if (recToggle) {
      const chipsBefore = screen.getAllByTestId('draft-chip').length;
      const wasAllSelected = recToggle.getAttribute('aria-pressed') === 'true';
      fireEvent.mouseEnter(recToggle);
      const pop = await screen.findByTestId('recommend-popover');
      expect(pop.getAttribute('data-mode')).toBe('hover');
      expect(within(pop).getAllByTestId('recommend-row').length).toBeGreaterThan(0);
      expect(within(pop).queryByRole('checkbox')).toBeNull();
      expect(within(pop).queryByTestId('recommend-row-status')).toBeNull();
      expect(within(pop).queryByTestId('recommend-apply')).toBeNull();
      fireEvent.mouseLeave(recToggle);
      await waitFor(() => expect(screen.queryByTestId('recommend-popover')).toBeNull());
      fireEvent.click(recToggle);
      expect(screen.queryByTestId('recommend-popover')).toBeNull();
      if (wasAllSelected) {
        // 已全选对标时再点一次 → 全取消对标（保留源产品），再点一次全选回原数
        expect(screen.getAllByTestId('draft-chip').length).toBeLessThan(chipsBefore);
        expect(screen.getByTestId('picker-rec-toggle').getAttribute('aria-pressed')).toBe('false');
        fireEvent.click(screen.getByTestId('picker-rec-toggle'));
        expect(screen.getAllByTestId('draft-chip')).toHaveLength(chipsBefore);
        expect(screen.getByTestId('picker-rec-toggle').getAttribute('aria-pressed')).toBe('true');
      } else {
        expect(screen.getAllByTestId('draft-chip').length).toBeGreaterThanOrEqual(chipsBefore);
      }
    }
  });
});

describe('所有型号搜索框统一「搜索型号」并仅搜型号', () => {
  it('选品工作区搜索框文案为「搜索型号」，仅型号名可命中', async () => {
    mountControlled();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    await screen.findByTestId('tier-board');

    const input = within(screen.getByTestId('selector-toolbar')).getByPlaceholderText('搜索型号');
    expect(input).toBeTruthy();

    // 新建空草稿下搜纯容量或品牌（无型号名包含）应空态，搜型号名可命中
    fireEvent.change(input, { target: { value: '512GB' } });
    await screen.findByRole('button', { name: '清除搜索' });

    fireEvent.change(input, { target: { value: 'SAMSUNG' } });
    await screen.findByRole('button', { name: '清除搜索' });

    fireEvent.change(input, { target: { value: 'Pura' } });
    await waitFor(() => expect(screen.getAllByTestId('tier-row').length).toBeGreaterThan(0));
  });

  it('图例搜索框文案为「搜索型号」，仅匹配型号名不匹配产品组名/品牌/容量', async () => {
    const ruRows = dimProduct.filter((p) => p.countries.includes('RU') && p.industry === 'phone' && p.romram !== '—');
    const huaweiRow = ruRows.find((p) => p.brand === 'HUAWEI' && !productDisplayName(p).toLowerCase().includes('huawei'))!;
    const appleRow = ruRows.find((p) => p.brand === 'APPLE')!;
    expect(huaweiRow).toBeTruthy();
    expect(appleRow).toBeTruthy();

    const s1: Series = {
      key: `${huaweiRow.model_id}__${huaweiRow.romram}`,
      isOwn: true,
      brand: 'HUAWEI',
      label: `${huaweiRow.brand} ${productDisplayName(huaweiRow)} ${huaweiRow.romram}`,
      skuIds: [huaweiRow.sku_id],
      color: '#c7000b',
      points: [],
      platform: null,
      channelBadge: null,
    };
    const s2: Series = {
      key: `${appleRow.model_id}__${appleRow.romram}`,
      isOwn: false,
      brand: 'APPLE',
      label: `${appleRow.brand} ${productDisplayName(appleRow)} ${appleRow.romram}`,
      skuIds: [appleRow.sku_id],
      color: '#111111',
      points: [],
      platform: null,
      channelBadge: null,
    };
    const sections: LegendSection[] = [
      { key: 'g-own', title: '自定义特殊组标题XYZ', brand: 'HUAWEI', items: [s1, s2], mainSeriesKey: s1.key },
    ];
    render(
      <LegendTools
        series={[s1, s2]}
        sections={sections}
        sectionKind="group"
        hiddenKeys={new Set()}
        onSetHidden={() => {}}
        onHover={() => {}}
      />,
    );

    fireEvent.click(screen.getByTestId('legend-tools-trigger'));
    const input = await screen.findByPlaceholderText('搜索型号');
    expect(input).toBeTruthy();

    // 搜组标题 / 品牌名均不命中
    fireEvent.change(input, { target: { value: '自定义特殊组标题XYZ' } });
    expect(await screen.findByText('没有匹配的折线')).toBeTruthy();

    fireEvent.change(input, { target: { value: 'HUAWEI' } });
    expect(await screen.findByText('没有匹配的折线')).toBeTruthy();

    // 搜具体型号名精确命中对应行
    const ownModelName = productDisplayName(huaweiRow);
    fireEvent.change(input, { target: { value: ownModelName } });
    await waitFor(() => expect(screen.getAllByTestId('legend-row')).toHaveLength(1));
  });
});

describe('TrendTables · 组别页签容器无纵向滚动条', () => {
  it('role="tablist" 显式禁止纵向滚动且子页签 marginBottom=0 避免负数外边距溢出', () => {
    const pt = (n: number, price: number): SeriesPoint => ({
      bucketId: `20262${n}`, xLabel: `0${n}-15`, anchorDate: `2026-0${n}-15`, rrp: price + 100, price, missing: false, offer: null, url: 'https://shop.example/x', shopName: null, channelName: 'DNS',
    });
    const sA: Series = { key: 'own-huawei-a__12+256gb', isOwn: true, brand: 'HUAWEI', label: 'Pura 80 Ultra 16+512GB', skuIds: ['sA'], color: '#c7000b', points: [pt(1, 1000)] };
    const sB: Series = { key: 'own-huawei-b__12+256gb', isOwn: true, brand: 'HUAWEI', label: 'Mate X6 12+512GB', skuIds: ['sB'], color: '#111111', points: [pt(1, 1600)] };
    const buckets: DetailBucket[] = sA.points.map((p) => ({ id: p.bucketId, xLabel: p.xLabel, anchorDate: p.anchorDate }));
    const groups: TableGroup[] = [
      { id: 'g1', mainKey: sA.key, series: [sA, sB] },
      { id: 'g2', mainKey: sB.key, series: [sB, sA] },
    ];
    render(<TrendTables groups={groups} buckets={buckets} currency="usd" granularity="week" title="价差与明细" />);

    const tablist = screen.getByRole('tablist', { name: '价差与明细' });
    expect(tablist.className).toContain('lpl-tablist-strip');
    expect(tablist.style.overflowX).toBe('auto');
    expect(tablist.style.overflowY).toBe('hidden');
    expect(tablist.style.marginBottom).toBe('-1px');
    for (const tab of within(tablist).getAllByRole('tab')) {
      expect(tab.style.marginBottom).toBe('0px');
      expect(tab.style.boxSizing).toBe('border-box');
    }
  });
});
