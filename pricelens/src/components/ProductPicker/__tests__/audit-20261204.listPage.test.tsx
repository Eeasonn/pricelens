// ============================================================
// 2026-12-04 审计修复 D-22 · 列表态翻页越界（真实选品浮窗 + 真实数据）。
// 修复前：4 组时翻到第 2 页（只显示第 4 组），删掉它 → 列表显示虚线框「该显示依据下没有可列的产品」，
// 翻页器也不见了（只剩一页时不渲染）——实际还有 3 组，只是页码停在第 2 页。
// 同日 Eason 删掉顶行翻页器：「删除这个位置，直接在筛选器中上下滑动即可查看更多产品」——列表不再分页
// （原每页 3 组），D-22 的「页码越界 → 空态文案」随之失去成因。这里改锁新契约：
// · 4 组全部渲染在同一张列表里，没有「产品组上一页 / 下一页」，也没有「1–3 / 4 组」；
// · 删组、撤销：卡片数随 mains 增减，只要还有产品组就不出现空态文案。
// 纵向滑动块本身的交互锁测见 __tests__/pickerListScroll.test.tsx。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersActions, FiltersState } from '../../../state/filtersTypes';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
});
afterEach(cleanup);

let latest: FiltersState | null = null;
let actions: FiltersActions | null = null;
function Probe(): null {
  const ctx = useFilters();
  latest = ctx.state;
  actions = ctx.actions;
  return null;
}
const mountFlyout = () =>
  render(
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

/** 把默认的第一组复制成 4 组（内容相同、id 不同）——原设计里是「列表 2 页」的量 */
const seedFourGroups = async (): Promise<void> => {
  await screen.findByTestId('group-card-list');
  const first = latest!.mains[0];
  actions!.setMains([0, 1, 2, 3].map((i) => ({ ...first, id: `${first.id}#copy-${i}` })));
  await waitFor(() => {
    if (screen.getAllByTestId('group-card').length !== 4) throw new Error('还没渲染成 4 组');
  });
};

describe('列表态不分页（原 D-22 · 翻页越界）', () => {
  it('4 组全部在列表里：没有翻页器，也没有「1–3 / 4 组」', async () => {
    mountFlyout();
    await seedFourGroups();
    expect(screen.getAllByTestId('group-card')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: '产品组下一页' })).toBeNull();
    expect(screen.queryByRole('button', { name: '产品组上一页' })).toBeNull();
    expect(screen.queryByText(/–\d+ \/ \d+ 组$/)).toBeNull();
    // 列表全量渲染在一块上下滚动的区域里（原生滚动条隐藏，溢出时右侧是同款纵向滑动块）
    const list = document.querySelector('.lpl-picker-list') as HTMLElement;
    expect(list.style.overflowY).toBe('auto');
    expect(list.parentElement!.className).toBe('lpl-vbar-row'); // 溢出时右侧是同款纵向滑动块的那一栏
  });

  it('删掉一组再撤销：暂存卡片数随之减、增，点「应用」才写入；只要还有产品组就不出现空态文案', async () => {
    mountFlyout();
    await seedFourGroups();
    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await waitFor(() => {
      if (screen.getAllByTestId('group-card').length !== 3) throw new Error(`列表上有 ${screen.getAllByTestId('group-card').length} 张卡（应为 3）`);
    });
    expect(latest!.mains.length).toBe(4); // 未点应用前不写回全局状态
    expect(screen.queryByText('该显示依据下没有可列的产品')).toBeNull();

    fireEvent.click(within(screen.getByTestId('mains-undo')).getByRole('button', { name: '撤销' }));
    await waitFor(() => {
      if (screen.getAllByTestId('group-card').length !== 4) throw new Error(`撤销后列表应恢复为 4 张卡`);
    });
    expect(screen.queryByText('该显示依据下没有可列的产品')).toBeNull();

    // 再删 1 组并点击「应用」：真正写入全局选品
    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(3));
    fireEvent.click(screen.getByTestId('picker-list-apply'));
    await waitFor(() => expect(latest!.mains.length).toBe(3));
  });
});
