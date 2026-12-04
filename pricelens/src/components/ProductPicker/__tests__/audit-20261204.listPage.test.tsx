// ============================================================
// 2026-12-04 审计修复 D-22 · 列表态翻页越界（真实选品浮窗 + 真实数据）。
// 修复前：4 组时翻到第 2 页（只显示第 4 组），删掉它 → 列表显示虚线框「该显示依据下没有可列的产品」，
// 翻页器也不见了（只剩一页时不渲染）——实际还有 3 组，只是页码停在第 2 页。
// 根因：页码只在「显示」档切换与新建后写入；卡片数变少（删除 / 行首 × / 撤销 / 模板追加）时不校正。
// 期望：页码回落到最后一页；空态文案只在真的没有产品时出现。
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

/** 把默认的第一组复制成 4 组（内容相同、id 不同）→ 列表 2 页 */
const seedFourGroups = async (): Promise<void> => {
  await screen.findByTestId('group-card-list');
  const first = latest!.mains[0];
  actions!.setMains([0, 1, 2, 3].map((i) => ({ ...first, id: `${first.id}#copy-${i}` })));
  await waitFor(() => {
    if (screen.getAllByTestId('group-card').length !== 3) throw new Error('还没渲染成第一页的 3 组');
  });
};

describe('D-22 · 列表态翻页越界', () => {
  it('末页唯一的一组被删掉后，页码回落到最后一页：不再显示空态文案，卡片还在', async () => {
    mountFlyout();
    await seedFourGroups();
    expect(screen.getByText('1–3 / 4 组')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '产品组下一页' }));
    expect(screen.getByText('4–4 / 4 组')).toBeTruthy();
    expect(screen.getAllByTestId('group-card')).toHaveLength(1);

    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await waitFor(() => {
      if (latest!.mains.length !== 3) throw new Error('没有删掉');
    });
    // 修复前：列表是空的，显示「该显示依据下没有可列的产品」
    await waitFor(() => {
      if (screen.queryAllByTestId('group-card').length !== 3) throw new Error(`页码没有回落：列表上有 ${screen.queryAllByTestId('group-card').length} 张卡（应为 3）`);
    });
    expect(screen.queryByText('该显示依据下没有可列的产品')).toBeNull();
    expect(screen.queryByText('4–4 / 4 组')).toBeNull();
    // 只剩一页：不出翻页器（与一贯的行为一致）
    expect(screen.queryByRole('button', { name: '产品组下一页' })).toBeNull();
    expect(screen.queryByRole('button', { name: '产品组上一页' })).toBeNull();
  });

  it('删掉末页唯一的一组后点撤销：回到那一页，被恢复的组就在眼前', async () => {
    mountFlyout();
    await seedFourGroups();
    fireEvent.click(screen.getByRole('button', { name: '产品组下一页' }));
    fireEvent.click(screen.getAllByTestId('group-delete')[0]);
    await waitFor(() => {
      if (screen.queryAllByTestId('group-card').length !== 3) throw new Error(`页码没有回落：列表上有 ${screen.queryAllByTestId('group-card').length} 张卡（应为 3）`);
    });

    fireEvent.click(within(screen.getByTestId('mains-undo')).getByRole('button', { name: '撤销' }));
    await waitFor(() => {
      if (latest!.mains.length !== 4) throw new Error('没有撤销');
    });
    expect(screen.getByText('4–4 / 4 组')).toBeTruthy();
    expect(screen.getAllByTestId('group-card')).toHaveLength(1);
  });
});
