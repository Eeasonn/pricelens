// ============================================================
// 2026-12-04 审计修复 D-38 · 按档位看板：已选行的配置 chip 无法用键盘打开（真实选品浮窗 + 真实数据）。
// 修复前：焦点在已选竞品行的配置 chip 按钮上按 Enter / 空格 → 浮层不打开，这一行反而被取消勾选（chip 随之消失）。
// 根因：行的 onKeyDown 只判断 e.key、不判断事件目标，按钮的 keydown 冒泡到行就被当成「行的 Enter / 空格」。
// 期望：行内嵌套控件各自响应自己的按键；行自己的 Enter / 空格、勾选框上的回车仍然切换这一行（不回退）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersState } from '../../../state/filtersTypes';
import { currentPricesByGroup } from '../../../dataModel/tierPrice';
import { ownBrand } from '../../ProductCascader/tree';
import ProductPickerFlyout from '../ProductPickerModal';
import { boardModelsOf } from '../TierBoardView';
import { SlotUiProvider } from '../slotUi';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
});
afterEach(cleanup);

let latest: FiltersState | null = null;
function Probe(): null {
  latest = useFilters().state;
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

const openTierBoard = async (): Promise<HTMLElement> => {
  await screen.findByTestId('group-card-list');
  fireEvent.click(within(screen.getAllByTestId('group-card')[0]).getByTestId('group-edit'));
  fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
  return screen.findByTestId('tier-board');
};
/** 竞品列里一个已勾选、且型号有多个配置（已选行出现配置 chip）的行：从现价表里找一个多配置的竞品型号，没勾就勾上 */
const findSelectedMultiConfigRow = (board: HTMLElement): { row: HTMLElement; chip: HTMLElement; box: HTMLInputElement } => {
  const { industry, countryCode } = latest!;
  const multiNames = new Set(
    boardModelsOf(currentPricesByGroup(industry, countryCode), countryCode, industry)
      .filter((m) => m.configs.length > 1 && m.brand !== ownBrand())
      .map((m) => m.name),
  );
  expect(multiNames.size).toBeGreaterThan(0); // 前置：有多个配置的竞品型号
  for (const col of within(board).getAllByTestId('tier-col').slice(1)) {
    for (const name of multiNames) {
      const box = within(col).queryByRole('checkbox', { name: `选择 ${name}` });
      if (!box) continue;
      if (!(box as HTMLInputElement).checked) fireEvent.click(box);
      const row = box.closest<HTMLElement>('[data-testid="tier-row"]')!;
      const chip = within(row).queryByTestId('tier-board-config-chip');
      if (chip) return { row, chip, box: box as HTMLInputElement };
      fireEvent.click(box); // 勾上了却没出 chip：还原，换下一个
    }
  }
  throw new Error('前置不成立：竞品列里找不到多配置的型号');
};

describe('D-38 · 按档位看板行的键盘', () => {
  it('已选竞品行里的配置 chip：按 Enter 打开配置浮层，这一行不会被取消勾选', async () => {
    mountFlyout();
    const board = await openTierBoard();
    const { row, chip, box } = findSelectedMultiConfigRow(board);
    expect(box.checked).toBe(true);

    // 浏览器里按钮上的回车 = 一次 click；jsdom 不模拟这个默认行为，所以 keyDown 之后补一次 click
    chip.focus();
    fireEvent.keyDown(chip, { key: 'Enter' });
    fireEvent.click(chip);
    expect((await screen.findAllByTestId('tier-board-config-option')).length).toBeGreaterThan(1);
    // 修复前：keyDown 冒泡到行，行被取消勾选，chip 随之卸载，浮层自然也没开
    expect(within(row).getByRole('checkbox')).toHaveProperty('checked', true);
    expect(within(row).getByTestId('tier-board-config-chip')).toBeTruthy();
  });

  it('行自己的 Enter / 空格仍然切换勾选；勾选框上的回车也仍然切换（不回退）', async () => {
    mountFlyout();
    const board = await openTierBoard();
    const row = within(within(board).getAllByTestId('tier-col')[1]).getAllByTestId('tier-row')[0];
    const box = () => within(row).getByRole('checkbox') as HTMLInputElement;
    const wasChecked = box().checked;

    row.focus();
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(box().checked).toBe(!wasChecked);

    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box().checked).toBe(wasChecked);
  });
});
