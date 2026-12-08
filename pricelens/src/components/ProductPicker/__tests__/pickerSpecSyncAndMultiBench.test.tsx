// ============================================================
// 对标推荐卡多选 + 「同步同组规格」UI 集成测试（2026-12-07）：
// 1. MultiTrail（多选添加推荐卡）：支持逐卡勾选/取消任意推荐竞品，应用后只带入勾选项且进 excluded；
// 2. RecommendPopover（按档位对标确认卡）：2 款对标时也显示全选/取消全选，并支持部分勾选应用；
// 3. GroupCardList ConfigChip 与主图 Category1QuickSwitch 共用「同步同组规格」开关，改一款自动同步同组，支持撤销。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersState } from '../../../state/filtersTypes';
import { writeSpecSync } from '../../../state/specSync';
import { buildProductTree, ownBrand, type RomramNode } from '../../ProductCascader/tree';
import Category1QuickSwitch from '../../../chart/PriceTrend/Category1QuickSwitch';
import { seriesKeyOf } from '../../../chart/PriceTrend/tableModel';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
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

describe('对标推荐卡多选 + 同步同组规格', () => {
  it('MultiTrail 对标卡片支持多选勾选/取消单个推荐竞品，添加后仅包含勾选项', async () => {
    mountPicker();
    await screen.findByTestId('group-card-list');
    const beforeCards = latestState!.mains.length;
    fireEvent.click(screen.getByTestId('picker-add-group-multi'));
    const board = await screen.findByTestId('tier-board');
    const mainCol = within(board).getAllByTestId('tier-col')[0];

    // 勾选尚未在看板中且有对标竞品的华为产品，确保新增卡片不被 tidyMains 去重合并
    const existingIds = new Set(latestState!.mains.map((c) => c.main?.modelId).filter(Boolean));
    const boxes = within(mainCol).getAllByRole('checkbox', { name: /^主品 / });
    let pickedBox: HTMLElement | null = null;
    for (const box of boxes) {
      const lbl = box.getAttribute('aria-label') ?? '';
      if ([...existingIds].some((id) => lbl.toLowerCase().includes(id!.replace('own-huawei-', '').replace(/-/g, ' ')))) {
        continue;
      }
      fireEvent.click(box);
      const comps = screen.queryAllByTestId('multi-trail-comp');
      if (comps.length >= 2) {
        pickedBox = box;
        break;
      }
      fireEvent.click(box);
    }
    expect(pickedBox).toBeTruthy();

    const trailBox = screen.getByTestId('multi-trail-box');
    const compRows = within(trailBox).getAllByTestId('multi-trail-comp');
    expect(compRows.length).toBeGreaterThanOrEqual(2);
    expect(compRows[0].getAttribute('data-checked')).toBe('true');

    // 取消勾选第 1 条推荐竞品
    fireEvent.click(compRows[0]);
    expect(compRows[0].getAttribute('data-checked')).toBe('false');
    expect(compRows[1].getAttribute('data-checked')).toBe('true');

    // 点「添加产品组」：新产品组不包含已取消的那 1 款，包含仍勾选的那几款
    fireEvent.click(screen.getByTestId('picker-apply'));
    await waitFor(() => expect(latestState!.mains.length).toBe(beforeCards + 1));
    const addedCard = latestState!.mains[latestState!.mains.length - 1];
    expect(addedCard.compares.length).toBe(compRows.length - 1);
  });

  it('RecommendPopover 2 款及以上对标时均显示「取消全选 / 全选」，可自由多选应用', async () => {
    mountPicker();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    const board = await screen.findByTestId('tier-board');
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    // 挑有对标矩阵的华为型号（如 Mate X7 有 2 款对标）
    const mateX7 = within(mainCol).getByRole('radio', { name: /Mate X7/ });
    fireEvent.click(mateX7);
    const pop = await screen.findByTestId('recommend-popover');
    // 顶栏与竞品行直接展示完整规格（无需悬停）
    expect(within(pop).getByTestId('recommend-main-config').textContent).toBeTruthy();
    expect(within(pop).getAllByTestId('recommend-config').length).toBeGreaterThanOrEqual(2);
    const toggleAll = within(pop).getByRole('button', { name: '全选对标矩阵' });
    expect(toggleAll.textContent).toBe('取消全选');

    // 点取消全选 → 待加入清零
    fireEvent.click(toggleAll);
    expect(within(pop).getByTestId('recommend-apply').textContent).toBe('加入 0 款');
    expect((within(pop).getByTestId('recommend-apply') as HTMLButtonElement).disabled).toBe(true);
    expect(toggleAll.textContent).toBe('全选');

    // 单勾第一行 → 仅加入 1 款
    fireEvent.click(within(pop).getAllByTestId('recommend-row')[0]);
    expect(within(pop).getByTestId('recommend-apply').textContent).toBe('加入 1 款');
    fireEvent.click(within(pop).getByTestId('recommend-apply'));
    await waitFor(() => expect(screen.queryByTestId('recommend-popover')).toBeNull());
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(2);
  });

  it('ConfigChip 开启「同步同组规格」后切换主品规格 → 同组竞品同步切换且可撤销', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&main=own-huawei-pura-90s-pro-max__12%2B256GB');
    mountPicker();
    await screen.findByTestId('group-card-list');
    const tree = buildProductTree('phone', 'RU');
    const pura = tree.find((b) => b.key === ownBrand())!.series.flatMap((s) => s.models).find((m) => m.label === 'Pura 90s Pro Max')!;
    expect(latestState!.mains[0].main?.modelId).toBe(pura.modelId);
    const initialMainSpec = latestState!.mains[0].main!.romram;
    const nextMainSpec = initialMainSpec === '12+256GB' ? '12+512GB' : '12+256GB';

    // 打开首卡主品的配置下拉，开启「同步同组规格」后切换主品配置
    const card = screen.getAllByTestId('group-card')[0];
    const mainRow = card.querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
    fireEvent.click(within(mainRow).getByRole('button', { name: /更换配置：/ }));

    const syncSwitch = await screen.findByTestId('spec-sync-switch');
    expect(syncSwitch.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(syncSwitch);
    expect(syncSwitch.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(await screen.findByRole('option', { name: nextMainSpec }));
    await waitFor(() => expect(latestState!.mains[0].main?.romram).toBe(nextMainSpec));
    // 同组的 iPhone 17 Pro / Galaxy S26 Ultra 都有 12+256GB 与 12+512GB，应一起切到 nextMainSpec
    for (const c of latestState!.mains[0].compares) {
      expect(c.romram).toBe(nextMainSpec);
    }

    // 撤销恢复到修改前（主品与同组竞品全部退回）
    const undoBtn = await screen.findByRole('button', { name: /撤销/ });
    fireEvent.click(undoBtn);
    await waitFor(() => expect(latestState!.mains[0].main?.romram).toBe(initialMainSpec));
    for (const c of latestState!.mains[0].compares) {
      expect(c.romram).toBe(initialMainSpec);
    }
  });

  it('主图 Category1QuickSwitch 与选品浮窗共用「同步同组规格」状态并支持同组同步', async () => {
    writeSpecSync(true);
    window.history.replaceState(null, '', '/?p=dashboard&main=own-huawei-pura-90s-pro-max__12%2B256GB');
    const tree = buildProductTree('phone', 'RU');
    const nodes = new Map<string, RomramNode>(
      tree.flatMap((b) => b.series).flatMap((s) => s.models).flatMap((m) => m.romrams).map((r) => [r.key, r]),
    );
    const pura = tree.find((b) => b.key === ownBrand())!.series.flatMap((s) => s.models).find((m) => m.label === 'Pura 90s Pro Max')!;
    const r256 = pura.romrams.find((r) => r.romram === '12+256GB')!;
    const mainSel = { modelId: pura.modelId, romram: r256.romram, skuIds: [r256.colors[0].skuId] };
    const series = { key: seriesKeyOf(mainSel), isOwn: true, brand: 'HUAWEI', label: 'HUAWEI Pura 90s Pro Max', skuIds: mainSel.skuIds, color: '#c7000b', points: [] };

    render(
      <AntdApp>
        <FiltersProvider>
          <Probe />
          <Category1QuickSwitch series={series} nodes={nodes} />
        </FiltersProvider>
      </AntdApp>,
    );
    fireEvent.click(screen.getByRole('button', { name: /切换 Pura 90s Pro Max 的 category1/ }));
    const syncSwitch = await screen.findByTestId('spec-sync-switch');
    expect(syncSwitch.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(await screen.findByRole('menuitemradio', { name: /12\+512GB/ }));
    await waitFor(() => expect(latestState!.mains[0].main?.romram).toBe('12+512GB'));
    for (const c of latestState!.mains[0].compares) {
      expect(c.romram).toBe('12+512GB');
    }
  });

  it('ES 穿戴 Watch GT 6：从 41mm 切到 46mm 时 RecommendPopover 自动弹出标「换规格」，加入后原地替换旧规格不重加同型号', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&c=ES&i=wearable&main=own-huawei-watch-gt-6__41mm');
    mountPicker();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getAllByTestId('group-card')[0]);
    const board = await screen.findByTestId('tier-board');

    // 打开对标浮窗 → 41mm 对标均已在组内，状态标「已选」、按钮显示「已全部在组内」
    fireEvent.click(screen.getByTestId('picker-rec-toggle'));
    const pop41 = await screen.findByTestId('recommend-popover');
    expect(within(pop41).getByTestId('recommend-main-config').textContent).toBe('41mm');
    expect(within(pop41).getByTestId('recommend-apply').textContent).toBe('已全部在组内');
    expect(within(pop41).getAllByTestId('recommend-row-status').map((el) => el.textContent)).toEqual(['已选', '已选']);
    const specs41 = within(pop41).getAllByTestId('recommend-config').map((el) => el.textContent);
    expect(specs41).toContain('40mm');
    expect(specs41).toContain('41mm');
    fireEvent.click(within(pop41).getByRole('button', { name: '关闭推荐' }));

    // 切 Watch GT 6 到 46mm（未开「自动」时）→ 对标浮窗自动弹出提示，Galaxy Watch 8 44mm 标「换规格」
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    const gt6Row = within(mainCol).getAllByTestId('tier-row').find((r) => r.getAttribute('aria-selected') === 'true')!;
    fireEvent.click(within(gt6Row).getByTestId('tier-board-config-chip'));
    const opt46 = (await screen.findAllByTestId('tier-board-config-option')).find((o) => o.textContent?.includes('46mm'))!;
    fireEvent.click(opt46);

    const pop46 = await screen.findByTestId('recommend-popover');
    expect(within(pop46).getByTestId('recommend-main-config').textContent).toBe('46mm');
    const specs46 = within(pop46).getAllByTestId('recommend-config').map((el) => el.textContent);
    expect(specs46).toContain('44mm');
    expect(within(pop46).getAllByTestId('recommend-row-status').map((el) => el.textContent)).toContain('换规格');
    expect(within(pop46).getByTestId('recommend-apply').textContent).toBe('加入 1 款');

    // 点击「加入 1 款」→ 组内 Galaxy Watch 8 从 40mm 原地替换为 44mm，顶栏仍是 3 枚芯片（不重加同型号）
    fireEvent.click(within(pop46).getByTestId('recommend-apply'));
    await waitFor(() => expect(screen.queryByTestId('recommend-popover')).toBeNull());
    const chipConfigs = screen.getAllByTestId('draft-chip-config').map((el) => el.textContent);
    expect(chipConfigs).toEqual(['46mm', '41mm', '44mm']);
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(3);
  });
});
