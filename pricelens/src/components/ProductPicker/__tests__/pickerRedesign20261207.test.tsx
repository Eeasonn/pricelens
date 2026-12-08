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

    // 默认选中主品后，竞品列自动标出「对标」徽标或以 data-price-match 浅黄原位高亮同价位竞品（单行去冗余文字）
    const badges = within(board).queryAllByTestId('tier-price-match-badge');
    const nearRows = board.querySelectorAll('[data-testid="tier-row"][data-price-match="true"]');
    expect(badges.length + nearRows.length).toBeGreaterThan(0);
    expect(badges.every((b) => b.textContent === '对标')).toBe(true);
  });

  it('按档位底栏对称双浮窗：取消旧「快选近价」文字按钮组，改为「同价位竞品 (N)」浮窗（含前2品牌与全选）；两浮窗互斥且可重开', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    const board = await screen.findByTestId('tier-board');

    // 返回按钮显眼（带边框 + 返回产品组文案）
    const backBtn = screen.getByTestId('picker-back');
    expect(backBtn.textContent).toContain('返回产品组');
    expect(backBtn.className).toContain('lpl-pk-back');
    expect(backBtn.style.border).not.toBe('none');

    // 旧快选文字与按钮已移除，底栏改为与「对标竞品」对称的「同价位竞品」开关
    expect(screen.queryByTestId('tier-nearest-quick')).toBeNull();
    expect(screen.queryByTestId('tier-nearest-top2')).toBeNull();
    expect(screen.queryByTestId('tier-nearest-all')).toBeNull();
    const nearToggle = screen.getByTestId('picker-near-toggle') as HTMLButtonElement;
    expect(nearToggle.textContent).toContain('同价位竞品');
    expect(nearToggle.disabled).toBe(true);

    // 选第 1 个既有矩阵对标、又存在 >2 个 ±15% 同价位竞品的华为产品
    const cols = within(board).getAllByTestId('tier-col');
    const mainRows = within(cols[0]).getAllByTestId('tier-row');
    let nearCount = 0;
    let verifiedRecReopen = false;
    for (const row of mainRows) {
      fireEvent.click(row);
      const pop = screen.queryByTestId('recommend-popover');
      if (pop && !verifiedRecReopen) {
        expect(pop.getAttribute('data-placement')).toBe('footer');
        const recToggle = screen.getByTestId('picker-rec-toggle');
        expect(recToggle.textContent).toContain('对标竞品');
        expect(recToggle.getAttribute('aria-expanded')).toBe('true');
        // 点击同价位竞品会关闭对标浮窗（两浮窗互斥）
        if (!nearToggle.disabled) {
          fireEvent.click(nearToggle);
          expect(screen.queryByTestId('recommend-popover')).toBeNull();
          expect(screen.getByTestId('near-popover').getAttribute('data-placement')).toBe('footer');
          fireEvent.click(nearToggle);
          expect(screen.queryByTestId('near-popover')).toBeNull();
        }
        // 可重新从底栏开关对标浮窗
        fireEvent.click(recToggle);
        expect(screen.getByTestId('recommend-popover').getAttribute('data-placement')).toBe('footer');
        fireEvent.click(screen.getByRole('button', { name: '关闭推荐' }));
        expect(screen.queryByTestId('recommend-popover')).toBeNull();
        verifiedRecReopen = true;
      } else {
        const closeBtn = screen.queryByRole('button', { name: '关闭推荐' });
        if (closeBtn) fireEvent.click(closeBtn);
      }
      nearCount = Number(nearToggle.textContent?.match(/\((\d+)\)/)?.[1] ?? 0);
      if (nearCount > 2 && verifiedRecReopen) break;
    }
    expect(verifiedRecReopen).toBe(true);
    expect(nearCount).toBeGreaterThan(2);

    // 打开「同价位竞品」浮窗：展示 ±15% 列表 + 前2品牌 + 全选/取消全选 + 加入 N 款
    fireEvent.click(nearToggle);
    const nearPop = await screen.findByTestId('near-popover');
    expect(nearPop.textContent).toContain('同价位竞品');
    expect(nearPop.textContent).toContain('±15%');
    expect(within(nearPop).queryByTestId('recommend-delta')).toBeNull();
    const top2Quick = within(nearPop).getByTestId('near-select-top2');
    fireEvent.click(top2Quick);
    await waitFor(() => expect(top2Quick.getAttribute('aria-pressed')).toBe('true'));
    const applyNear = within(nearPop).getByTestId('near-apply');
    expect(applyNear.textContent).toBe('加入 2 款');
    fireEvent.click(applyNear);
    await waitFor(() => expect(screen.queryByTestId('near-popover')).toBeNull());
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 3 款');

    // 再打开：点全选勾选其余同价位品牌并加入 → 已选数量变为 1 + nearCount
    fireEvent.click(nearToggle);
    const nearPop2 = await screen.findByTestId('near-popover');
    fireEvent.click(within(nearPop2).getByRole('button', { name: '全选同价位竞品' }));
    const applyAllNear = within(nearPop2).getByTestId('near-apply');
    expect(applyAllNear.textContent).toBe(`加入 ${nearCount - 2} 款`);
    fireEvent.click(applyAllNear);
    await waitFor(() => expect(screen.queryByTestId('near-popover')).toBeNull());
    expect(screen.getByTestId('picker-count').textContent).toContain(`已选 ${1 + nearCount} 款`);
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
