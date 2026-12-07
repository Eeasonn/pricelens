// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App as AntdApp } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FiltersProvider } from '../../../state/FiltersContext';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';
import { promoteDraftMain, type Draft } from '../recommend';
import { selKey } from '../../../state/mainSelection';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
});
afterEach(cleanup);

const mountFlyout = () =>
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

describe('选品浮窗 2026-12-07 改造：零撕裂滚动 / 对标直出浮窗 / 档位原位高亮 / 主品统一心智', () => {
  it('promoteDraftMain：对比项升为主品，保留多款同品牌选品不丢失', () => {
    const mateX7 = { modelId: 'own-huawei-mate-x7', romram: '16+512GB', skuIds: ['own-huawei-mate-x7__16+512GB'] };
    const pura80 = { modelId: 'own-huawei-pura-80-ultra', romram: '16+512GB', skuIds: ['own-huawei-pura-80-ultra__16+512GB'] };
    const s26 = { modelId: 'cmp-samsung-galaxy-s26', romram: '12+512GB', skuIds: ['cmp-samsung-galaxy-s26__12+512GB'] };
    const d: Draft = { main: mateX7, comps: [pura80, s26], src: { [selKey(s26)]: 'tier' } };

    const promoted = promoteDraftMain(d, pura80);
    expect(selKey(promoted.main!)).toBe(selKey(pura80));
    expect(promoted.comps.map(selKey)).toEqual([selKey(mateX7), selKey(s26)]);
    expect(promoted.src[selKey(s26)]).toBe('tier');
  });

  it('按档位：单一二维滚动容器消除快速滑屏撕裂；栏头与列体同列；右侧自动原位高亮同价/对标竞品', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getAllByTestId('group-card')[0]);
    const board = await screen.findByTestId('tier-board');

    // 单一二维滚动容器，不再拆上下双轨同步
    expect(board.style.overflowX).toBe('auto');
    expect(board.style.overflowY).toBe('auto');
    const heads = within(board).getAllByTestId('tier-col-head');
    const cols = within(board).getAllByTestId('tier-col');
    expect(heads[1].parentElement?.parentElement).toBe(cols[1].parentElement);
    expect(heads[0].textContent).toContain('主品');

    // 无右下角「推荐」大按钮
    expect(screen.queryByTestId('recommend-entry')).toBeNull();

    // 默认选中主品后，竞品列自动带出同价/对标高亮徽标（不需点右下角按钮）
    const badges = within(board).queryAllByTestId('tier-price-match-badge');
    expect(badges.length).toBeGreaterThan(0);
    expect(badges.some((b) => /^(对标|近 [+\-−±]\d+(?:\.\d+)?%)$/.test(b.textContent ?? ''))).toBe(true);
  });

  it('按产品支持多选华为 → 顶栏清晰标「主 vs」与互换 → 切回按档位后同品牌第二款保留为「对比」不混淆', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    await screen.findByTestId('tier-board');

    // 切「按产品」，自由多选 2 款华为
    const radios = screen.getByRole('radiogroup', { name: '筛选方式' });
    fireEvent.click(within(radios).getByText('按产品'));
    const cascade = await screen.findByTestId('product-cascade');
    const tree = within(cascade).getByRole('tree');
    const cols = [...tree.querySelectorAll(':scope > [role=group]')];
    const modelRows = [...cols[2].querySelectorAll('[role=treeitem]')];
    expect(modelRows.length).toBeGreaterThanOrEqual(2);

    // 点第 1 个华为型号下的首个配置 → 自动成为「主」；如该华为型号有对标配置，立即弹窗确认（关闭收起）
    fireEvent.click(modelRows[0]);
    const cfgRows1 = [...cols[3].querySelectorAll('[role=treeitem]')];
    fireEvent.click(within(cfgRows1[0] as HTMLElement).getByRole('checkbox'));
    await waitFor(() => expect(screen.getByTestId('draft-chip-main-tag').textContent).toBe('主'));
    const closeBtn = screen.queryByRole('button', { name: '关闭推荐' });
    if (closeBtn) fireEvent.click(closeBtn);

    // 点第 2 个华为型号下的首个配置 → 按产品允许再选更多华为产品进入对比区（vs）
    fireEvent.click(modelRows[1]);
    const cfgRows2 = [...(tree.querySelectorAll(':scope > [role=group]')[3]).querySelectorAll('[role=treeitem]')];
    fireEvent.click(within(cfgRows2[0] as HTMLElement).getByRole('checkbox'));
    await waitFor(() => expect(screen.getAllByTestId('draft-chip')).toHaveLength(2));
    expect(screen.getByTestId('cascade-main-badge')).toBeTruthy();

    // 点顶部对比胶囊文字可直接设为主品
    fireEvent.click(screen.getByTestId('draft-chip-promote'));
    const secondName = (modelRows[1].textContent ?? '').trim();
    await waitFor(() => expect(screen.getAllByTestId('draft-chip')[0].textContent).toContain(secondName.slice(0, 6)));

    // 切回「按档位」：第 1 个主品用 Radio 选中，另一款华为标「对比」（明确严格单主品 vs 自由多选边界）
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '筛选方式' })).getByText('按档位'));
    const board = await screen.findByTestId('tier-board');
    expect(within(board).getByTestId('tier-same-brand-comp').textContent).toBe('对比');
  });
});
