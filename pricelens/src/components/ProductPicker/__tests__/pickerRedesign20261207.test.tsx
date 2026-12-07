// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  try {
    (window as { localStorage?: Storage }).localStorage?.clear();
  } catch { /* Node 26 无 localStorage 时等同已清 */ }
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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

  it('按档位：单一二维滚动容器消除快速滑屏撕裂 + 同款 3 点自定义纵向滚动条；右侧自动原位高亮同价/对标竞品', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => 240);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('lpl-picker-list') ? 680 : 240;
    });
    mountFlyout();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getAllByTestId('group-card')[0]);
    const board = await screen.findByTestId('tier-board');

    // 外层 .lpl-vbar-row 包住单一二维滚动区 + 同款 3 点纵向滚动条
    expect(board.className).toContain('lpl-vbar-row');
    const scroller = board.querySelector<HTMLElement>('.lpl-tier-scroll-h.lpl-picker-list')!;
    expect(scroller).toBeTruthy();
    expect(scroller.style.overflowX).toBe('auto');
    expect(scroller.style.overflowY).toBe('auto');
    const vbar = within(board).getByRole('scrollbar', { name: '按档位列表纵向滑动块' });
    expect(vbar.querySelectorAll('.lpl-vbar-grip i')).toHaveLength(3);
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

  it('按档位底栏快选与对标开关：返回按钮显眼、≤15% 改名「快选近价 / 选前2品牌 / 选全部品牌」，叉掉对标弹窗可从底栏重开', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    const board = await screen.findByTestId('tier-board');

    // 返回按钮更显眼（带边框 + 返回产品组文案）
    const backBtn = screen.getByTestId('picker-back');
    expect(backBtn.textContent).toContain('返回产品组');
    expect(backBtn.className).toContain('lpl-pk-back');
    expect(backBtn.style.border).not.toBe('none');

    // 底栏文案语义清晰
    const quickBar = screen.getByTestId('tier-nearest-quick');
    expect(quickBar.textContent).toContain('快选近价(≤15%)');
    const top2Btn = screen.getByTestId('tier-nearest-top2') as HTMLButtonElement;
    const allBtn = screen.getByTestId('tier-nearest-all') as HTMLButtonElement;
    expect(top2Btn.textContent).toContain('选前2品牌');
    expect(allBtn.textContent).toContain('选全部品牌');
    expect(top2Btn.disabled).toBe(true);
    expect(allBtn.disabled).toBe(true);

    // 选第 1 个存在 >2 个 15% 竞品的华为产品（如无 >2 则退化验证 <=2），验证底栏对标开关（叉掉后可重开、底部锚定）与快选按钮
    const cols = within(board).getAllByTestId('tier-col');
    const mainRows = within(cols[0]).getAllByTestId('tier-row');
    let top2Count = 0;
    let allCount = 0;
    let verifiedRecReopen = false;
    for (const row of mainRows) {
      fireEvent.click(row);
      const pop = screen.queryByTestId('recommend-popover');
      if (pop && !verifiedRecReopen) {
        expect(pop.getAttribute('data-placement')).toBe('footer');
        const recToggle = screen.getByTestId('picker-rec-toggle');
        expect(recToggle.textContent).toContain('对标竞品');
        expect(recToggle.getAttribute('aria-expanded')).toBe('true');
        fireEvent.click(screen.getByRole('button', { name: '关闭推荐' }));
        expect(screen.queryByTestId('recommend-popover')).toBeNull();
        expect(recToggle.getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(recToggle);
        expect(screen.getByTestId('recommend-popover').getAttribute('data-placement')).toBe('footer');
        expect(recToggle.getAttribute('aria-expanded')).toBe('true');
        fireEvent.click(recToggle);
        expect(screen.queryByTestId('recommend-popover')).toBeNull();
        verifiedRecReopen = true;
      } else {
        const closeBtn = screen.queryByRole('button', { name: '关闭推荐' });
        if (closeBtn) fireEvent.click(closeBtn);
      }
      top2Count = Number(top2Btn.textContent?.match(/\((\d+)\)/)?.[1] ?? 0);
      allCount = Number(allBtn.textContent?.match(/\((\d+)\)/)?.[1] ?? 0);
      if (allCount > 2 && verifiedRecReopen) break;
    }
    expect(verifiedRecReopen).toBe(true);
    expect(allCount).toBeGreaterThanOrEqual(top2Count);
    expect(top2Count).toBeGreaterThan(0);
    expect(top2Count).toBeLessThanOrEqual(2);
    fireEvent.click(top2Btn);
    await waitFor(() => expect(top2Btn.getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByTestId('picker-count').textContent).toContain(`已选 ${1 + top2Count} 款`);
    if (allCount > top2Count) {
      expect(allBtn.getAttribute('aria-pressed')).toBe('false');
      fireEvent.click(allBtn);
      await waitFor(() => expect(allBtn.getAttribute('aria-pressed')).toBe('true'));
      expect(screen.getByTestId('picker-count').textContent).toContain(`已选 ${1 + allCount} 款`);
      fireEvent.click(top2Btn);
      await waitFor(() => expect(top2Btn.getAttribute('aria-pressed')).toBe('true'));
      expect(allBtn.getAttribute('aria-pressed')).toBe('false');
      fireEvent.click(top2Btn);
      await waitFor(() => expect(top2Btn.getAttribute('aria-pressed')).toBe('false'));
      expect(screen.getByTestId('picker-count').textContent).toContain('已选 1 款');
    } else {
      fireEvent.click(top2Btn);
      await waitFor(() => expect(top2Btn.getAttribute('aria-pressed')).toBe('false'));
      expect(screen.getByTestId('picker-count').textContent).toContain('已选 1 款');
    }
  });

  it('列表态切「品牌 / 合并」只读展示（不可点改、无删行/耳/下拉边框），点击「去产品组编辑」切回可编辑产品组', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&view=columns&lay=placement');
    mountFlyout();
    const list = await screen.findByTestId('group-card-list');
    // 切换显示到「品牌」
    const basisSwitch = screen.getByTestId('slot-basis-switch');
    fireEvent.click(within(basisSwitch).getByText('品牌'));
    await screen.findByTestId('grouped-card-list');
    expect(within(list).queryByTestId('template-row')).toBeNull();
    expect(within(list).queryByTestId('picker-add-group')).toBeNull();
    expect(within(list).queryByTestId('product-group-select-trigger')).toBeNull();
    expect(within(list).queryByTestId('group-delete')).toBeNull();
    expect(within(list).getByTestId('picker-readonly-bar').textContent).toContain('品牌视图仅预览，请在「产品组」编辑');

    // 点「去产品组编辑」一键回到可编辑的产品组模式
    fireEvent.click(within(list).getByTestId('picker-switch-to-group-edit'));
    await screen.findByTestId('picker-add-group');
    expect(within(list).queryByTestId('picker-readonly-bar')).toBeNull();
    expect(within(list).getAllByTestId('product-group-select-trigger').length).toBeGreaterThan(0);
    expect(within(list).getAllByTestId('group-save-template').length).toBeGreaterThan(0);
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
