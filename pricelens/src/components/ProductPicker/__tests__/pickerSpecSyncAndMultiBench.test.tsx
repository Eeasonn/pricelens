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
    const mateX7Row = within(mainCol).getAllByTestId('tier-row').find((r) => (r.getAttribute('aria-label') ?? '').includes('Mate X7'))!;
    expect(mateX7Row).toBeTruthy();

    // 1) 点行内「+对标N」→ 选上产品与全部对标，按钮变为可点击的「✓对标」
    const bringBtn = within(mateX7Row).getByTestId('tier-row-bring-bench');
    const benchN = Number(bringBtn.textContent?.replace(/\D/g, '') ?? 0);
    expect(benchN).toBeGreaterThanOrEqual(2);
    fireEvent.click(bringBtn);
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(1 + benchN);
    const doneBtn = within(mateX7Row).getByTestId('tier-row-bench-done');
    expect(doneBtn.tagName).toBe('BUTTON');
    expect(screen.getByTestId('picker-rec-toggle').getAttribute('aria-pressed')).toBe('true');

    // 2) 点击行内「✓对标」→ 取消该产品的全部对标（源产品保留选中），按钮切回「+对标N」
    fireEvent.click(doneBtn);
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(1);
    expect(within(mateX7Row).getByTestId('tier-row-bring-bench')).toBeTruthy();
    expect(screen.getByTestId('picker-rec-toggle').getAttribute('aria-pressed')).toBe('false');

    // 3) 点底栏「全选对标」全选回全部对标，再点一次全取消
    fireEvent.click(screen.getByTestId('picker-rec-toggle'));
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(1 + benchN);
    expect(screen.getByTestId('picker-rec-toggle').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('picker-rec-toggle'));
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(1);
    expect(screen.getByTestId('picker-rec-toggle').getAttribute('aria-pressed')).toBe('false');
  });

  it('按档位行内 +对标 与底栏悬停预览：无复选框、无已选回显、一键全加入', async () => {
    mountPicker();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    const board = await screen.findByTestId('tier-board');
    // 关闭自动带出对标以验证纯手动勾选 + 底栏悬停预览 + 一键补齐对标
    fireEvent.click(screen.getByTestId('ws-auto-bench'));
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    // 勾选有对标矩阵的华为型号（Mate X7 有 2 款对标），不自动弹窗
    const mateX7 = within(mainCol).getByRole('checkbox', { name: /Mate X7/ });
    fireEvent.click(mateX7);
    expect(screen.queryByTestId('recommend-popover')).toBeNull();
    // 悬停底栏「加入对标」预览对标行（无复选框、无已选回显、直接展示完整规格）
    const recBtn = screen.getByTestId('picker-rec-toggle');
    fireEvent.mouseEnter(recBtn);
    const pop = await screen.findByTestId('recommend-popover');
    expect(within(pop).getByTestId('recommend-main-config').textContent).toBeTruthy();
    const rowCount = within(pop).getAllByTestId('recommend-row').length;
    expect(rowCount).toBeGreaterThanOrEqual(2);
    expect(within(pop).getAllByTestId('recommend-config').length).toBeGreaterThanOrEqual(2);
    expect(within(pop).queryByRole('checkbox')).toBeNull();
    expect(within(pop).queryByRole('button', { name: '全选对标矩阵' })).toBeNull();
    expect(within(pop).queryByTestId('recommend-row-status')).toBeNull();

    // 点击底栏「加入对标」一键带入全部对标
    fireEvent.click(recBtn);
    await waitFor(() => expect(screen.queryByTestId('recommend-popover')).toBeNull());
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(1 + rowCount);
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

    // 41mm 的全部对标已在组内：行内显示可点击的 ✓对标，底栏「全选对标 (2/2)」处于已全选态（aria-pressed=true）
    // 关闭自动带出对标以验证纯手动勾选 + 底栏悬停预览 + 一键补齐对标
    fireEvent.click(screen.getByTestId('ws-auto-bench'));
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    const gt6Row = within(mainCol).getAllByTestId('tier-row').find((r) => r.getAttribute('aria-selected') === 'true')!;
    expect(within(gt6Row).getByTestId('tier-row-bench-done').textContent).toBe('✓对标');
    expect(screen.getByTestId('picker-rec-toggle').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(3);

    // 2026-12-10 多规格多选（已关闭自动带出对标，测试手动换规格后点击「+对标」原地替换旧规格）
    fireEvent.click(within(gt6Row).getByTestId('tier-board-config-chip'));
    const allOpts = await screen.findAllByTestId('tier-board-config-option');
    const opt46 = allOpts.find((o) => o.textContent?.includes('46mm'))!;
    const opt41 = allOpts.find((o) => o.textContent?.includes('41mm'))!;
    fireEvent.click(opt46);
    expect(screen.queryByTestId('recommend-popover')).toBeNull();
    expect(within(gt6Row).getByTestId('tier-board-config-multi-count').textContent).toBe('2');
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(4);
    fireEvent.click(opt41);
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(3);

    // 悬停底栏「全选对标」预览 46mm 新对标（44mm Galaxy Watch 8）
    const recBtn = await screen.findByTestId('picker-rec-toggle');
    expect(recBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.mouseEnter(recBtn);
    const pop46 = await screen.findByTestId('recommend-popover');
    expect(pop46.getAttribute('data-mode')).toBe('hover');
    expect(within(pop46).getByTestId('recommend-main-config').textContent).toBe('46mm');
    const specs46 = within(pop46).getAllByTestId('recommend-config').map((el) => el.textContent);
    expect(specs46).toContain('44mm');
    fireEvent.mouseLeave(recBtn);

    // 点击行内「+对标」→ 组内 Galaxy Watch 8 从 40mm 原地替换为 44mm，底栏切回已全选态，顶栏仍是 3 枚芯片（不重加同型号）
    const bringBtn = within(gt6Row).getByTestId('tier-row-bring-bench');
    fireEvent.click(bringBtn);
    await waitFor(() => expect(screen.getByTestId('picker-rec-toggle').getAttribute('aria-pressed')).toBe('true'));
    const chipConfigs = screen.getAllByTestId('draft-chip-config').map((el) => el.textContent);
    expect([...chipConfigs].sort()).toEqual(['41mm', '44mm', '46mm']);
    expect(screen.getAllByTestId('draft-chip')).toHaveLength(3);
  });
});
