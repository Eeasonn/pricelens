// ============================================================
// 对标推荐卡多选 + 「同步同组规格」UI 集成测试（2026-12-07）：
// 配置清单中的添加和移除在确认后生效，自动带出保留独立开关。
// GroupCardList ConfigChip 与主图 Category1QuickSwitch 共用「同步同组规格」开关，改一款自动同步同组，支持撤销。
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
  window.history.replaceState(null, '', '/?p=dashboard&i=phone');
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
  it('配置清单勾选后确认加入，可单独取消已加入项，自动带出可补齐', async () => {
    mountPicker();
    await screen.findByTestId('group-card-list');
    expect(screen.queryByTestId('picker-add-group-multi')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    const board = await screen.findByTestId('tier-board');
    fireEvent.click(screen.getByRole('button', { name: '按配置' }));
    fireEvent.click(screen.getByTestId('ws-auto-bench'));
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    // 选当前默认平台（DNS）上有 ≥2 款真实有价对标竞品的我司型号（Pura 90s Pro Max 对标 S26 Ultra + iPhone 17 Pro）
    const targetRow = within(mainCol).getAllByTestId('tier-row').find((r) => (r.getAttribute('aria-label') ?? '').includes('Pura 90s Pro Max'))!;
    expect(targetRow).toBeTruthy();

    const bringBtn = within(targetRow).getByTestId('tier-row-bring-bench');
    fireEvent.click(bringBtn);
    const picker = await screen.findByRole('dialog', { name: /Pura 90s Pro Max.*的竞品/ });
    const choices = within(picker).getAllByRole('checkbox');
    const benchN = choices.length;
    expect(benchN).toBeGreaterThanOrEqual(2);
    expect(within(picker).getAllByRole('checkbox', { checked: true })).toHaveLength(benchN);
    for (const choice of choices.slice(1)) fireEvent.click(choice);
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 0 款');
    expect(bringBtn.textContent).toBe('加入 1 款');
    fireEvent.click(bringBtn);
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 2 款');

    fireEvent.click(bringBtn);
    const reopened = await screen.findByRole('dialog', { name: /Pura 90s Pro Max.*的竞品/ });
    expect(within(reopened).getAllByText('已选')).toHaveLength(1);
    expect(bringBtn.textContent).toBe(`加入 ${benchN - 1} 款`);
    for (const choice of within(reopened).getAllByRole('checkbox', { checked: true })) fireEvent.click(choice);
    expect(bringBtn.textContent).toBe('确认更改');
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 2 款');
    fireEvent.click(bringBtn);
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 1 款');

    // 3) 重新开启底栏「自动带出对标」→ 立即回溯补齐全部对标
    fireEvent.click(screen.getByTestId('ws-auto-bench'));
    expect(screen.getByTestId('picker-count').textContent).toContain(`已选 ${1 + benchN} 款`);
    expect(screen.queryByTestId('recommend-popover')).toBeNull();
  });

  it('默认开启「自动带出对标」：勾选华为型号自动静默带出官方对标，无打断弹窗', async () => {
    mountPicker();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    const board = await screen.findByTestId('tier-board');
    expect(screen.queryByTestId('picker-rec-toggle')).toBeNull();
    expect(screen.getByTestId('ws-auto-bench').getAttribute('aria-checked')).toBe('true');
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    const puraRow = within(mainCol).getAllByTestId('tier-row').find((r) => (r.getAttribute('aria-label') ?? '').includes('Pura 90s Pro Max'))!;
    fireEvent.click(within(puraRow).getByRole('checkbox'));
    expect(screen.queryByTestId('recommend-popover')).toBeNull();
    expect(Number(screen.getByTestId('picker-count').textContent?.match(/已选 (\d+)/)?.[1])).toBeGreaterThanOrEqual(3);
    expect(within(puraRow).getByTestId('tier-row-bring-bench').getAttribute('aria-expanded')).toBe('false');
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

    const nextSpecRe = new RegExp(nextMainSpec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    fireEvent.click(await screen.findByRole('option', { name: nextSpecRe }));
    // 先暂存：列表卡片已同步为 nextMainSpec，全局 state 仍保持 initialMainSpec
    await waitFor(() => {
      const updatedMainRow = screen.getAllByTestId('group-card')[0].querySelector('[data-testid="product-group-row"][data-main="true"]') as HTMLElement;
      expect(updatedMainRow.textContent).toContain(nextMainSpec);
    });
    expect(latestState!.mains[0].main?.romram).toBe(initialMainSpec);
    for (const row of Array.from(screen.getAllByTestId('group-card')[0].querySelectorAll('[data-testid="product-group-row"]'))) {
      expect(row.textContent).toContain(nextMainSpec);
    }

    // 不再弹底栏通用撤销条，点击「应用」正式提交同步后的规格
    expect(screen.queryByTestId('mains-undo')).toBeNull();
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(latestState!.mains[0].main?.romram).toBe(nextMainSpec));
    // 同组的 iPhone 17 Pro / Galaxy S26 Ultra 都有 12+256GB 与 12+512GB，应一起切到 nextMainSpec
    for (const c of latestState!.mains[0].compares) {
      expect(c.romram).toBe(nextMainSpec);
    }
  });

  it('主图 Category1QuickSwitch 不展示「同步同组规格」、选项采用方框样式（无打勾）且仅切单品规格', async () => {
    writeSpecSync(true);
    window.history.replaceState(null, '', '/?p=dashboard&main=own-huawei-pura-90s-pro-max__12%2B256GB');
    const tree = buildProductTree('phone', 'RU');
    const nodes = new Map<string, RomramNode>(
      tree.flatMap((b) => b.series).flatMap((s) => s.models).flatMap((m) => m.romrams).map((r) => [r.key, r]),
    );
    const apple = tree.find((b) => b.key === 'APPLE')!.series.flatMap((s) => s.models).find((m) => m.label === 'iPhone 17 Pro')!;
    const a256 = apple.romrams.find((r) => r.romram === '12+256GB')!;
    const compSel = { modelId: apple.modelId, romram: a256.romram, skuIds: [a256.colors[0].skuId] };
    const series = { key: seriesKeyOf(compSel), isOwn: false, brand: 'APPLE', label: 'Apple iPhone 17 Pro', skuIds: compSel.skuIds, color: '#1d1d1f', points: [] };

    render(
      <AntdApp>
        <FiltersProvider>
          <Probe />
          <Category1QuickSwitch series={series} nodes={nodes} />
        </FiltersProvider>
      </AntdApp>,
    );
    fireEvent.click(screen.getByRole('button', { name: /切换 iPhone 17 Pro 的 category1/ }));
    expect(screen.queryByTestId('spec-sync-switch')).toBeNull();
    const menu = await screen.findByRole('menu');
    expect(menu.querySelector('.anticon-check')).toBeNull();
    const curOpt = within(menu).getByRole('menuitemradio', { name: /12\+256GB/ });
    expect(curOpt.style.borderStyle).toBe('solid');
    expect(curOpt.style.borderColor).toBe('rgb(0, 112, 243)');

    fireEvent.click(within(menu).getByRole('menuitemradio', { name: /12\+512GB/ }));
    await waitFor(() => {
      const updatedApple = latestState!.mains[0].compares.find((c) => c.modelId === apple.modelId);
      expect(updatedApple?.romram).toBe('12+512GB');
    });
    // 即使浮窗内曾开启 specSync，外部主图切换也不联动同组主品与其他竞品
    expect(latestState!.mains[0].main?.romram).toBe('12+256GB');
  });

  it('ES 穿戴 Watch GT 6：从 41mm 切到 46mm 不弹窗打断，重新开启自动带出后原地替换旧规格', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&c=ES&i=wearable&main=own-huawei-watch-gt-6__41mm');
    mountPicker();
    await screen.findByTestId('group-card-list');
    fireEvent.click(within(screen.getAllByTestId('group-card')[0]).getByTestId('group-edit'));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    const board = await screen.findByTestId('tier-board');

    // 41mm 在 ES 默认平台 Amazon 上有价的对标竞品（Galaxy Watch 8 40mm）已在组内（零数据的 Watch S4 已剪枝）
    fireEvent.click(screen.getByTestId('ws-auto-bench'));
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    const gt6Row = within(mainCol).getAllByTestId('tier-row').find((r) => r.getAttribute('aria-selected') === 'true')!;
    expect(within(gt6Row).getByTestId('tier-row-bring-bench').getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 2 款');

    // 2026-12-10 多规格多选（已关闭自动带出对标，测试手动换规格后开启自动带出原地替换旧规格）
    fireEvent.click(within(gt6Row).getByTestId('tier-board-config-chip'));
    const allOpts = await screen.findAllByTestId('tier-board-config-option');
    const opt46 = allOpts.find((o) => o.textContent?.includes('46mm'))!;
    const opt41 = allOpts.find((o) => o.textContent?.includes('41mm'))!;
    fireEvent.click(opt46);
    expect(screen.queryByTestId('recommend-popover')).toBeNull();
    expect(within(gt6Row).getByTestId('tier-board-config-multi-count').textContent).toBe('2');
    expect(screen.getByTestId('picker-count').textContent).toContain('3 个配置');
    fireEvent.click(opt41);
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 2 款');
    expect(screen.getByTestId('picker-count').textContent).not.toContain('个配置');

    // 重新开启自动带出后，Galaxy Watch 8 从 40mm 换为 44mm。
    fireEvent.click(screen.getByTestId('ws-auto-bench'));
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 2 款');
    expect(screen.getByTestId('picker-count').textContent).not.toContain('个配置');

    // 应用回组卡核对：组内 2 款配置分别为 44mm 与 46mm
    fireEvent.click(screen.getByTestId('picker-apply'));
    await screen.findByTestId('group-card-list');
    const rowsAfterApply = within(screen.getAllByTestId('group-card')[0]).getAllByTestId('product-group-row');
    expect(rowsAfterApply).toHaveLength(2);
    const rowTexts = rowsAfterApply.map((r) => r.textContent ?? '').join(' ');
    expect(rowTexts).toContain('44mm');
    expect(rowTexts).toContain('46mm');
    expect(rowTexts).not.toContain('40mm');
    expect(rowTexts).not.toContain('41mm');
  });
});
