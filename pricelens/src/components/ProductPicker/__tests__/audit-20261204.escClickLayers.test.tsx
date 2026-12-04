// ============================================================
// 2026-12-04 审计修复 D-26 · 选品浮窗内三类点击型浮层不响应 Esc（真实组件 + 真实数据，jsdom 复现）。
// ① 产品组列表里的配置 chip 下拉；② 模板编辑浮窗里的选品树；③ 「删除该组 / 删除模板」的确认气泡。
// 三处都是受控 / 非受控的点击型 Popover / Popconfirm，没接 useTopEscClose：antd 只在「焦点落在触发元素上」
// 时处理 Esc；焦点不在触发元素上（Safari 鼠标点击不聚焦、键盘用户把焦点移进了浮层）时，外层浮窗因为
// 「有内层弹层在场」让位，内层又不接 → 谁都不关，只能点外面。
// 期望：Esc 关最上层，与焦点在哪无关；外层浮窗不连带关闭。
// jsdom 不自己结束 CSS 过渡：判断浮层是否关掉时对退场中的浮层手动派发 transitionend。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersState } from '../../../state/filtersTypes';
import { modelNameOf } from '../../ProductCascader/tree';
import ProductPickerFlyout from '../ProductPickerModal';
import TemplateEditorFlyout from '../TemplateEditorFlyout';
import { SlotUiProvider } from '../slotUi';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  document.body.focus();
});

let latest: FiltersState | null = null;
function Probe(): null {
  latest = useFilters().state;
  return null;
}

/** 当前可见的 antd 浮层数（退场动画里的先手动收尾——jsdom 不自己结束 CSS 过渡） */
const visiblePopovers = (): number => {
  let n = 0;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('.ant-popover'))) {
    if (/-leave/.test(el.className)) fireEvent.transitionEnd(el);
    else if (!el.className.includes('ant-popover-hidden')) n += 1;
  }
  return n;
};
const pressEscape = (target?: Element): void => {
  fireEvent.keyDown(target ?? (document.activeElement as Element | null) ?? document.body, { key: 'Escape', code: 'Escape', keyCode: 27 });
};
const expectNoPopover = async (why: string): Promise<void> => {
  await waitFor(() => {
    if (visiblePopovers() !== 0) throw new Error(why);
  });
};

describe('D-26 · 点击型浮层与焦点无关地响应 Esc', () => {
  it('① 列表态配置 chip：焦点在下拉里的选项上按 Esc → 下拉关、选品浮窗不关', async () => {
    const onOpenChange = vi.fn();
    render(
      <AntdApp>
        <FiltersProvider>
          <SlotUiProvider>
            <Probe />
            <ProductPickerFlyout open onOpenChange={onOpenChange}>
              <button type="button">产业与产品</button>
            </ProductPickerFlyout>
          </SlotUiProvider>
        </FiltersProvider>
      </AntdApp>,
    );
    await screen.findByTestId('group-card-list');
    const chips = screen.getAllByRole('button', { name: /^更换配置：/ });
    expect(chips.length).toBeGreaterThan(0); // 前置：列表里有带配置 chip 的行

    fireEvent.click(chips[0]);
    const listbox = await screen.findByRole('listbox', { name: /^配置 / });
    expect(chips[0].getAttribute('aria-expanded')).toBe('true');
    // 键盘用户把焦点移进了下拉里的选项（焦点不在 chip 按钮上）
    const option = within(listbox).getAllByRole('option')[0];
    option.focus();
    expect(document.activeElement).toBe(option);

    pressEscape();

    // 修复前：下拉不关（外层让位、antd 的 Esc 处理挂在触发元素上、事件没经过它）
    await waitFor(() => {
      if (chips[0].getAttribute('aria-expanded') !== 'false') throw new Error('配置下拉没有关掉');
    });
    await expectNoPopover('配置下拉的浮层还留在页面上');
    expect(screen.getByTestId('product-picker-dropdown')).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('② 模板编辑浮窗的选品树：焦点在树的行上按 Esc → 选品树关、编辑浮窗不关', async () => {
    const probe = render(
      <FiltersProvider>
        <Probe />
      </FiltersProvider>,
    );
    const st = latest!;
    probe.unmount();
    const main = st.mains[0].main!;
    const combo = { label: '测试模板', industry: st.industry, cards: [st.mains[0]] };
    const onPatch = vi.fn();
    const onDelete = vi.fn();
    const onClose = vi.fn();
    render(
      <FiltersProvider>
        <TemplateEditorFlyout combo={combo} isDupName={() => false} onPatch={onPatch} onDelete={onDelete} onClose={onClose} />
      </FiltersProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: `更换主分析产品 ${modelNameOf(main.modelId)}` }));
    const row = (await screen.findAllByRole('treeitem'))[0] as HTMLElement;
    expect(visiblePopovers()).toBeGreaterThan(0); // 前置：选品树浮层开着
    // 在树里用键盘移动过（焦点在树的行上，不在触发按钮上）
    row.focus();
    expect(document.activeElement).toBe(row);

    pressEscape();

    await expectNoPopover('选品树浮层没有关掉');
    expect(onPatch).not.toHaveBeenCalled(); // Esc 不选任何东西
    expect(onClose).not.toHaveBeenCalled(); // 编辑浮窗不连带关闭
  });

  it('③ 删除确认气泡：焦点不在 ✕ 按钮上按 Esc → 气泡关、不删除、编辑浮窗不关', async () => {
    const probe = render(
      <FiltersProvider>
        <Probe />
      </FiltersProvider>,
    );
    const st = latest!;
    probe.unmount();
    const first = st.mains[0];
    const combo = { label: '测试模板', industry: st.industry, cards: [first, { ...first, id: `${first.id}#2` }] };
    const onPatch = vi.fn();
    const onDelete = vi.fn();
    const onClose = vi.fn();
    render(
      <FiltersProvider>
        <TemplateEditorFlyout combo={combo} isDupName={() => false} onPatch={onPatch} onDelete={onDelete} onClose={onClose} />
      </FiltersProvider>,
    );

    // 组头的「删除该组」确认气泡（两张卡 → 文案是「删除该组」）
    fireEvent.click(screen.getAllByRole('button', { name: /^删除该组 / })[0]);
    await screen.findByText('删除该组？');
    expect(document.activeElement).not.toBe(screen.getAllByRole('button', { name: /^删除该组 / })[0]); // 前置：焦点不在 ✕ 上
    pressEscape(document.body);
    await expectNoPopover('「删除该组」确认气泡没有关掉');

    // 顶栏「删除模板」确认气泡
    fireEvent.click(screen.getByRole('button', { name: '删除模板' }));
    await screen.findByText('删除后不可恢复');
    pressEscape(document.body);
    await expectNoPopover('「删除模板」确认气泡没有关掉');

    expect(onDelete).not.toHaveBeenCalled(); // Esc 不等于确认删除
    expect(onPatch).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled(); // 编辑浮窗不连带关闭
    // 气泡关掉之后编辑浮窗还在：还能再点开
    fireEvent.click(screen.getByRole('button', { name: '删除模板' }));
    await screen.findByText('删除后不可恢复');
  });
});
