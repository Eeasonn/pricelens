// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App as AntdApp } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as benchmark from '../../../state/benchmark';
import { FiltersProvider } from '../../../state/FiltersContext';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';
import { promoteDraftMain, type Draft } from '../recommend';
import { selKey } from '../../../state/mainSelection';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard&i=phone');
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

describe('选品浮窗 2026-12-07 改造：滚动、档位与配置竞品清单', () => {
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

  it('按档位：单一二维滚动容器消除快速滑屏撕裂 + 同款 3 点自定义纵向滚动条；悬停不联动高亮竞品', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => 240);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('lpl-picker-list') ? 680 : 240;
    });
    mountFlyout();
    await screen.findByTestId('group-card-list');
    fireEvent.click(within(screen.getAllByTestId('group-card')[0]).getByTestId('group-edit'));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    const board = await screen.findByTestId('tier-board');

    // 外层 .lpl-tier-board-wrap 纵向排列「.lpl-vbar-row（单一二维滚动区 + 纵向 3 点滑动块）+ 底部横向滑动块」
    expect(board.querySelector('.lpl-vbar-row')).toBeTruthy();
    const scroller = board.querySelector<HTMLElement>('.lpl-tier-scroll-h.lpl-picker-list')!;
    expect(scroller).toBeTruthy();
    expect(scroller.style.overflowX).toBe('auto');
    expect(scroller.style.overflowY).toBe('auto');
    const vbar = within(board).getByRole('scrollbar', { name: '按档位列表纵向滑动块' });
    expect(vbar.querySelectorAll('.lpl-vbar-grip i')).toHaveLength(3);
    const heads = within(board).getAllByTestId('tier-col-head');
    const cols = within(board).getAllByTestId('tier-col');
    expect(heads[1].parentElement?.parentElement).toBe(cols[1].parentElement);
    // 全列平权多选：栏头提供品牌全选复选框（无「主品」单选锁标签）
    expect(within(heads[0]).getByTestId('tier-col-select-all')).toBeTruthy();

    // 无右下角「推荐」大按钮
    expect(screen.queryByTestId('recommend-entry')).toBeNull();

    // 2026-12-12 降噪：移除常驻数字圆标与同价高亮，悬停不再预览竞品
    expect(board.querySelectorAll('[data-testid="tier-row"][data-price-match="true"]')).toHaveLength(0);
    expect(within(board).queryAllByTestId('tier-price-match-badge')).toHaveLength(0);
    expect(within(board).queryAllByTestId('tier-group-index-badge')).toHaveLength(0);
    const ownRow = within(cols[0]).getAllByTestId('tier-row')[0];
    expect(within(cols[1]).queryByTestId('tier-row-bring-bench')).toBeNull();
    fireEvent.mouseEnter(ownRow);
    expect(board.querySelector('[data-bench-highlight="true"]')).toBeNull();
    expect(within(ownRow).getByTestId('tier-row-bring-bench').getAttribute('aria-expanded')).toBe('false');
    fireEvent.mouseLeave(ownRow);
    expect(board.querySelectorAll('[data-testid="tier-row"][data-bench-highlight="true"]')).toHaveLength(0);
  });

  it('进入选品器和切换筛选方式不预查全部竞品，点击只查对应配置，勾选不重复查', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    const lookup = vi.spyOn(benchmark, 'groupsFromBenchmark');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    fireEvent.change(screen.getByLabelText('搜索型号'), { target: { value: 'Pura 90s Pro Max' } });
    const cascade = await screen.findByTestId('product-cascade');
    const actions = within(cascade).getAllByTestId('cascade-row-bring-bench');
    const configRow = actions[0].closest('[role="treeitem"]')!;
    expect(within(cascade).getByRole('treeitem', { name: /Pura 90s Pro Max/ }).textContent).not.toContain('竞品');
    const spec = configRow.getAttribute('aria-label');
    fireEvent.mouseEnter(actions[0]);
    fireEvent.focus(actions[0]);
    expect(lookup).not.toHaveBeenCalled();
    fireEvent.click(actions[0]);
    const list = await screen.findByTestId('benchmark-picker');
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls[0][0]).toHaveLength(1);
    expect(lookup.mock.calls[0][0][0].romram).toBe(spec);
    fireEvent.click(within(list).getAllByRole('checkbox')[0]);
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(actions[0].getAttribute('aria-expanded')).toBe('false'));
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 0 款');
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    const modelTrigger = screen.getByRole('button', { name: /Pura 90s Pro Max.*的竞品/ });
    fireEvent.mouseEnter(modelTrigger);
    fireEvent.focus(modelTrigger);
    expect(modelTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(lookup).toHaveBeenCalledTimes(1);
    fireEvent.click(modelTrigger);
    const modelList = await screen.findByRole('dialog', { name: /Pura 90s Pro Max.*的竞品/ });
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(lookup.mock.calls[1][0]).toEqual([expect.objectContaining({ modelId: 'own-huawei-pura-90s-pro-max' })]);
    expect(modelList.closest('.lpl-picker-row')).toBeNull();
    expect(within(modelList).getAllByRole('checkbox', { checked: true })).toHaveLength(2);
    expect(modelTrigger.textContent).toBe('加入 2 款');
    expect(modelTrigger.getAttribute('aria-controls')).toBe(modelList.id);
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 0 款');
    fireEvent.click(modelTrigger);
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 3 款');
    expect(modelTrigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: '按配置' }));
    const trigger = screen.getAllByTestId('tier-row-bring-bench')[0];
    fireEvent.mouseEnter(trigger);
    expect(lookup).toHaveBeenCalledTimes(2);
    fireEvent.click(trigger);
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(lookup.mock.calls[2][0]).toHaveLength(1);
  });

  it('档位型号行多选后，点击竞品一次只查该型号已选配置，清单去重', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&c=ES&i=wearable&main=own-huawei-watch-gt-6__41mm');
    mountFlyout();
    await screen.findByTestId('group-card-list');
    fireEvent.click(within(screen.getAllByTestId('group-card')[0]).getByTestId('group-edit'));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    fireEvent.click(screen.getByTestId('ws-auto-bench'));
    const board = await screen.findByTestId('tier-board');
    const row = within(board).getByRole('option', { name: /Watch GT 6 41mm/ });
    fireEvent.click(within(row).getByTestId('tier-board-config-chip'));
    const opts = await screen.findAllByTestId('tier-board-config-option');
    fireEvent.click(opts.find((o) => o.textContent?.includes('46mm'))!);
    fireEvent.mouseDown(document.body);
    const lookup = vi.spyOn(benchmark, 'groupsFromBenchmark');
    const trigger = within(row).getByRole('button', { name: /已选 2 个配置 的竞品/ });
    fireEvent.mouseEnter(trigger);
    expect(lookup).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    const list = await screen.findByTestId('benchmark-picker');
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls[0][0].map(selKey).sort()).toEqual([
      selKey({ modelId: 'own-huawei-watch-gt-6', romram: '41mm', skuIds: [] }),
      selKey({ modelId: 'own-huawei-watch-gt-6', romram: '46mm', skuIds: [] }),
    ]);
    const checks = within(list).getAllByRole('checkbox');
    expect(checks).toHaveLength(2);
    expect(list.textContent).toContain('40mm');
    expect(list.textContent).toContain('44mm');
  });

  it('按档位手动勾选不打断，配置行点击后才查竞品，Esc 放弃勾选', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    const board = await screen.findByTestId('tier-board');

    // 返回按钮显眼（带边框 + 返回产品组文案）
    const backBtn = screen.getByTestId('picker-back');
    expect(backBtn.textContent).toContain('返回产品组');
    expect(backBtn.className).toContain('lpl-pk-back');
    expect(backBtn.style.border).not.toBe('none');

    // 同价位竞品按钮与旧快选按钮均不再出现
    expect(screen.queryByTestId('tier-nearest-quick')).toBeNull();
    expect(screen.queryByTestId('tier-nearest-top2')).toBeNull();
    expect(screen.queryByTestId('tier-nearest-all')).toBeNull();
    expect(screen.queryByTestId('picker-near-toggle')).toBeNull();
    expect(screen.queryByTestId('near-popover')).toBeNull();

    // 关闭自动带出，确认手动查看不改草稿。
    expect(screen.queryByTestId('picker-rec-toggle')).toBeNull();
    const autoBench = within(screen.getByTestId('picker-footer')).getByTestId('ws-auto-bench');
    expect(autoBench.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(autoBench);
    const cols = within(board).getAllByTestId('tier-col');
    const row = within(cols[0]).getAllByTestId('tier-row').find((r) => r.getAttribute('aria-label')?.includes('Pura 90s Pro Max'))!;
    fireEvent.click(within(row).getByRole('checkbox'));
    expect(screen.queryByTestId('recommend-popover')).toBeNull();
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 1 款');
    fireEvent.click(screen.getByRole('button', { name: '按配置' }));
    const empty = screen.getAllByRole('button', { name: /Mate XT .*的竞品/ })[0];
    fireEvent.click(empty);
    expect(await screen.findByText('该配置暂无匹配竞品')).toBeTruthy();
    expect(empty.textContent).toBe('收起');
    fireEvent.click(empty);
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 1 款');
    const trigger = screen.getAllByRole('button', { name: /Pura 90s Pro Max.*的竞品/ })[0];
    fireEvent.mouseEnter(trigger);
    expect(screen.queryByRole('dialog', { name: /Pura 90s Pro Max.*的竞品/ })).toBeNull();
    trigger.focus();
    fireEvent.click(trigger);
    const picker = await screen.findByRole('dialog', { name: /Pura 90s Pro Max.*的竞品/ });
    const firstOption = within(picker).getAllByRole('checkbox')[0];
    expect(document.activeElement === trigger).toBe(true);
    const dismiss = within(picker).getByRole('button', { name: '取消预览' });
    fireEvent.keyDown(trigger, { key: 'Tab' });
    expect(document.activeElement === dismiss).toBe(true);
    fireEvent.keyDown(dismiss, { key: 'Tab', shiftKey: true });
    expect(document.activeElement === trigger).toBe(true);
    expect(trigger.textContent).toBe('加入 2 款');
    fireEvent.click(firstOption);
    expect(trigger.textContent).toBe('加入 1 款');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement === trigger).toBe(true);
    expect(screen.getByTestId('picker-count').textContent).toContain('已选 1 款');
    fireEvent.click(autoBench);
    expect(screen.getByTestId('picker-count').textContent).not.toContain('已选 1 款');
  });

  it('底部图表处于「品牌 / 摆位」时，选品浮窗仍保持可编辑产品组（不出现只读锁与顶栏视图切换）', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&view=columns&lay=placement');
    mountFlyout();
    const list = await screen.findByTestId('group-card-list');
    expect(screen.queryByTestId('slot-basis-switch')).toBeNull();
    expect(within(list).queryByTestId('picker-readonly-bar')).toBeNull();
    expect(within(list).getByTestId('picker-add-group')).toBeTruthy();
    expect(within(list).getAllByTestId('group-edit').length).toBeGreaterThan(0);
    expect(within(list).getAllByTestId('group-save-template').length).toBeGreaterThan(0);
  });

  it('按产品支持多选华为 → 顶栏已移除旧草稿胶囊且底栏精准计数 → 切回按档位后两款华为均平权勾选', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    const cascade = await screen.findByTestId('product-cascade');

    // 默认「按产品」，关闭「自动带出对标」验证纯手动自由多选 2 款华为
    fireEvent.click(screen.getByTestId('ws-auto-bench'));
    const tree = within(cascade).getByRole('tree');
    const cols = [...tree.querySelectorAll(':scope > [role=group]')];
    const modelRows = [...cols[2].querySelectorAll('[role=treeitem]')];
    expect(modelRows.length).toBeGreaterThanOrEqual(2);

    // 点第 1 个华为型号下的首个配置 → 顶栏不再渲染 draft-chip、不弹自动推荐浮窗
    fireEvent.click(modelRows[0]);
    const cfgRows1 = [...cols[3].querySelectorAll('[role=treeitem]')];
    fireEvent.click(within(cfgRows1[0] as HTMLElement).getByRole('checkbox'));
    await waitFor(() => expect(screen.getByTestId('picker-count').textContent).toContain('已选 1 款'));
    expect(screen.queryByTestId('draft-chip')).toBeNull();
    expect(screen.queryByTestId('draft-chip-main-tag')).toBeNull();
    expect(screen.queryByTestId('draft-chip-promote')).toBeNull();
    expect(screen.queryByTestId('recommend-popover')).toBeNull();

    // 点第 2 个华为型号下的首个配置 → 底栏计数为 2，顶栏无草稿胶囊
    fireEvent.click(modelRows[1]);
    const cfgRows2 = [...(tree.querySelectorAll(':scope > [role=group]')[3]).querySelectorAll('[role=treeitem]')];
    fireEvent.click(within(cfgRows2[0] as HTMLElement).getByRole('checkbox'));
    await waitFor(() => expect(screen.getByTestId('picker-count').textContent).toContain('已选 2 款'));
    expect(screen.queryByTestId('draft-chip')).toBeNull();
    expect(screen.queryByTestId('draft-chip-main-tag')).toBeNull();
    expect(screen.queryByTestId('draft-chip-promote')).toBeNull();

    // 切回「按档位」：第 1 列两款华为均为平权 Checkbox 选中状态（无 Radio 锁）
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    const board = await screen.findByTestId('tier-board');
    const col0 = within(board).getAllByTestId('tier-col')[0];
    expect(within(col0).queryByRole('radio')).toBeNull();
    const checkedInCol0 = within(col0).getAllByTestId('tier-row').filter((r) => r.getAttribute('aria-selected') === 'true');
    expect(checkedInCol0).toHaveLength(2);
  });
});
