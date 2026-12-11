// ============================================================
// 对标推荐卡多选 + 「同步同组规格」UI 集成测试（2026-12-07）：
// 1. MultiTrail（多选添加推荐卡）：支持逐卡勾选/取消任意推荐竞品，应用后只带入勾选项且进 excluded；
// 2. RecommendPopover（按档位对标确认卡）：仅支持全选一键加入，不展示单行复选框、「取消全选/全选」或「已选」状态回显；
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
  it('按档位行内 ✓对标 支持双向取消对标，底栏「全选对标 (X/Y)」支持全选与全取消', async () => {
    mountPicker();
    await screen.findByTestId('group-card-list');
    expect(screen.queryByTestId('picker-add-group-multi')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    const board = await screen.findByTestId('tier-board');
    // 关闭自动带出对标以验证纯手动勾选 + 底栏悬停预览 + 一键补齐对标
    fireEvent.click(screen.getByTestId('ws-auto-bench'));
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    // 选当前默认平台（DNS）上有 ≥2 款真实有价对标竞品的我司型号（Pura 90s Pro Max 对标 S26 Ultra + iPhone 17 Pro）
    const targetRow = within(mainCol).getAllByTestId('tier-row').find((r) => (r.getAttribute('aria-label') ?? '').includes('Pura 90s Pro Max'))!;
    expect(targetRow).toBeTruthy();

    // 1) 点行内简洁「对标」→ 选上产品与全部当前平台有价对标，按钮变为激活态「对标」（无 + / ✓）
    const bringBtn = within(targetRow).getByTestId('tier-row-bring-bench');
    expect(bringBtn.textContent).toBe('对标');
    const benchN = Number(bringBtn.getAttribute('aria-label')?.match(/带入 (\d+) 款/)?.[1] ?? 0);
    expect(benchN).toBeGreaterThanOrEqual(2);
    fireEvent.click(bringBtn);
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(1 + benchN);
    const doneBtn = within(targetRow).getByTestId('tier-row-bench-done');
    expect(doneBtn.tagName).toBe('BUTTON');
    expect(doneBtn.textContent).toBe('对标');

    // 2) 点击行内已选「对标」→ 取消该产品的全部对标（源产品保留选中），按钮切回未选「对标」
    fireEvent.click(doneBtn);
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(1);
    expect(within(targetRow).getByTestId('tier-row-bring-bench').textContent).toBe('对标');

    // 3) 重新开启底栏「自动带出对标」→ 立即回溯补齐全部对标
    fireEvent.click(screen.getByTestId('ws-auto-bench'));
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(1 + benchN);
    expect(within(targetRow).getByTestId('tier-row-bench-done')).toBeTruthy();
  });

  it('默认开启「自动带出对标」：勾选华为型号自动静默带出官方对标，无打断弹窗', async () => {
    mountPicker();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    const board = await screen.findByTestId('tier-board');
    expect(screen.queryByTestId('picker-rec-toggle')).toBeNull();
    expect(screen.getByTestId('ws-auto-bench').getAttribute('aria-checked')).toBe('true');
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    const puraRow = within(mainCol).getAllByTestId('tier-row').find((r) => (r.getAttribute('aria-label') ?? '').includes('Pura 90s Pro Max'))!;
    const expectedBench = Number(within(puraRow).getByTestId('tier-row-bring-bench').getAttribute('aria-label')?.match(/带入 (\d+) 款/)?.[1] ?? 0);
    expect(expectedBench).toBeGreaterThanOrEqual(2);
    fireEvent.click(within(puraRow).getByRole('checkbox'));
    expect(screen.queryByTestId('recommend-popover')).toBeNull();
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(1 + expectedBench);
    expect(within(puraRow).getByTestId('tier-row-bench-done').textContent).toBe('对标');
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
    // 先暂存：列表卡片已同步为 nextMainSpec，全局 state 仍保持 initialMainSpec
    await waitFor(() => {
      const updatedMainRow = screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
      expect(updatedMainRow.textContent).toContain(nextMainSpec);
    });
    expect(latestState!.mains[0].main?.romram).toBe(initialMainSpec);
    for (const row of Array.from(screen.getAllByTestId('group-card')[0].querySelectorAll('[data-testid="product-group-row"]'))) {
      expect(row.textContent).toContain(nextMainSpec);
    }

    // 撤销恢复到修改前（主品与同组竞品全部退回），再切换并点「应用」正式提交
    const undoBtn = await screen.findByRole('button', { name: /撤销/ });
    fireEvent.click(undoBtn);
    await waitFor(() => {
      const restoredMainRow = screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
      expect(restoredMainRow.textContent).toContain(initialMainSpec);
    });

    fireEvent.click(within(screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement).getByRole('button', { name: /更换配置：/ }));
    fireEvent.click(await screen.findByRole('option', { name: nextMainSpec }));
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(latestState!.mains[0].main?.romram).toBe(nextMainSpec));
    // 同组的 iPhone 17 Pro / Galaxy S26 Ultra 都有 12+256GB 与 12+512GB，应一起切到 nextMainSpec
    for (const c of latestState!.mains[0].compares) {
      expect(c.romram).toBe(nextMainSpec);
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

  it('ES 穿戴 Watch GT 6：从 41mm 切到 46mm 不弹窗打断，行内与底栏点「+对标 / 加入对标」原地替换旧规格', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&c=ES&i=wearable&main=own-huawei-watch-gt-6__41mm');
    mountPicker();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getAllByTestId('group-card')[0]);
    const board = await screen.findByTestId('tier-board');

    // 41mm 在 ES 默认平台 Amazon 上有价的对标竞品（Galaxy Watch 8 40mm）已在组内（零数据的 Watch S4 已剪枝）
    fireEvent.click(screen.getByTestId('ws-auto-bench'));
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    const gt6Row = within(mainCol).getAllByTestId('tier-row').find((r) => r.getAttribute('aria-selected') === 'true')!;
    expect(within(gt6Row).getByTestId('tier-row-bench-done').textContent).toBe('对标');
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(2);

    // 2026-12-10 多规格多选（已关闭自动带出对标，测试手动换规格后点击行内「对标」原地替换旧规格）
    fireEvent.click(within(gt6Row).getByTestId('tier-board-config-chip'));
    const allOpts = await screen.findAllByTestId('tier-board-config-option');
    const opt46 = allOpts.find((o) => o.textContent?.includes('46mm'))!;
    const opt41 = allOpts.find((o) => o.textContent?.includes('41mm'))!;
    fireEvent.click(opt46);
    expect(screen.queryByTestId('recommend-popover')).toBeNull();
    expect(within(gt6Row).getByTestId('tier-board-config-multi-count').textContent).toBe('2');
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(3);
    fireEvent.click(opt41);
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(2);

    // 点击行内简洁「对标」→ 组内 Galaxy Watch 8 从 40mm 原地替换为 44mm，顶栏仍是 2 枚芯片（不重加同型号）
    const bringBtn = within(gt6Row).getByTestId('tier-row-bring-bench');
    expect(bringBtn.textContent).toBe('对标');
    fireEvent.click(bringBtn);
    await waitFor(() => expect(within(gt6Row).getByTestId('tier-row-bench-done').textContent).toBe('对标'));
    const chipConfigs = screen.getAllByTestId('draft-chip-config').map((el) => el.textContent);
    expect([...chipConfigs].sort()).toEqual(['44mm', '46mm']);
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(2);
  });
});
