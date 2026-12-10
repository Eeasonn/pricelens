// ============================================================
// 2026-12-04 审计修复 D-40（成本低的几项）：
// ① 面板落位：极矮视口下浮窗伸出视口下缘（top 上限 vh − 120、maxH 下限 160 → 面板底边 = vh + 40），
//    面板自身滚动区最下面一截永远看不到。期望：底边不出视口（离下缘 24）。
// ② 面板内部任何滚动（列表、级联列、面板自身）都重跑定位并让整棵面板重渲染；面板是 fixed 定位，
//    内部滚动不改变触发器位置，不需要重定位。期望：只有页面滚动 / 视口变化才重定位。
// ③ 「图位翻页」的 aria-label 写在无角色的 span 上，读屏不朗读 → 加 role="group"。
// ④ 推荐浮框里已在组内的行，点勾选框 = 移除，无障碍名却固定写「推荐加入 …」。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider } from '../../../state/FiltersContext';
import ProductPickerFlyout from '../ProductPickerModal';
import SlotNavButtons from '../SlotNavButtons';
import { PICKER_EDGE, panelBoxOf } from '../pickerBits';
import { SlotUiProvider } from '../slotUi';
import type { SlotNavigation } from '../useSlotNavigation';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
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

describe('D-40 · 选品浮窗杂项', () => {
  it('① 面板落位：任何视口高、触发器任何位置，面板都在视口内（上 ≥ 24、底 ≤ 视口高 − 24）', () => {
    for (const vh of [180, 320, 400, 720, 900]) {
      for (const anchorBottom of [60, 200, vh - 100, vh - 20, vh + 30]) {
        const box = panelBoxOf(100, anchorBottom, 1440, vh, 744);
        expect(box.top, `vh=${vh} anchorBottom=${anchorBottom}`).toBeGreaterThanOrEqual(PICKER_EDGE);
        expect(box.maxH, `vh=${vh} anchorBottom=${anchorBottom}`).toBeGreaterThan(0);
        expect(box.top + box.maxH, `vh=${vh} anchorBottom=${anchorBottom} 底边出视口`).toBeLessThanOrEqual(vh - PICKER_EDGE);
      }
    }
    // 常规桌面：锚在触发器下方 +4，高度吃满到视口下缘上方 24
    expect(panelBoxOf(100, 60, 1440, 900, 744)).toEqual({ left: 100, top: 64, maxH: 900 - 64 - PICKER_EDGE });
    // 触发器贴近视口底部：面板上移到离下缘 120 处，高度随之变小（不再硬撑 160 伸出视口）
    const low = panelBoxOf(100, 700, 1440, 720, 744);
    expect(low.top).toBe(600);
    expect(low.maxH).toBe(720 - 600 - PICKER_EDGE);
    // 左缘钳制：不越过 24
    expect(panelBoxOf(0, 60, 1440, 900, 744).left).toBe(PICKER_EDGE);
  });

  it('② 面板内部的滚动不重定位；页面滚动才重定位', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    const panel = screen.getByTestId('product-picker-dropdown');
    const inner = panel.querySelector('.lpl-tier-scroll');
    expect(inner).toBeTruthy(); // 前置：列表区有自己的滚动容器
    // 定位函数每次都量一次触发器的位置：拿它当「有没有重定位」的探针
    const probe = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');

    fireEvent.scroll(inner as Element);
    expect(probe, '面板内部滚动不该重定位').not.toHaveBeenCalled();

    fireEvent.scroll(document);
    expect(probe, '页面滚动应该重定位').toHaveBeenCalled();
    probe.mockRestore();
  });

  it('③ 「图位翻页」是一个有名字的 group（读屏能朗读）', () => {
    render(
      <SlotNavButtons
        navigation={{ rangeText: '1–3 / 6', canPrevious: true, canNext: false, offset: 0, go: () => undefined } as unknown as SlotNavigation}
      />,
    );
    const group = screen.getByRole('group', { name: '图位翻页' });
    expect(within(group).getByText('1–3 / 6')).toBeTruthy();
    expect(within(group).getByRole('button', { name: '向左浏览图位' })).toBeTruthy();
  });

  it('④ 对标浮窗：勾选中我司产品不自动打断弹窗，悬停底栏「加入对标」仅展示只读对标行（无复选框与已选回显）', async () => {
    mountFlyout();
    await screen.findByTestId('group-card-list');
    fireEvent.click(screen.getAllByTestId('group-card')[0]);
    const board = await screen.findByTestId('tier-board');
    const mainCol = within(board).getAllByTestId('tier-col')[0];
    let recBtn: HTMLElement | null = null;
    for (const row of within(mainCol).getAllByTestId('tier-row')) {
      if (row.getAttribute('aria-selected') === 'true') continue;
      if (!within(row).queryByTestId('tier-row-bring-bench')) continue;
      fireEvent.click(within(row).getByRole('checkbox'));
      expect(screen.queryByTestId('recommend-popover')).toBeNull();
      recBtn = screen.queryByTestId('picker-rec-toggle');
      if (recBtn) break;
    }
    expect(recBtn).not.toBeNull();
    fireEvent.mouseEnter(recBtn!);
    const pop = await screen.findByTestId('recommend-popover');
    expect(pop.getAttribute('data-mode')).toBe('hover');
    const rows = within(pop).getAllByTestId('recommend-row');
    expect(rows.length).toBeGreaterThan(0);
    expect(within(pop).queryByRole('checkbox')).toBeNull();
    expect(within(pop).queryByTestId('recommend-row-status')).toBeNull();
    for (const row of rows) {
      expect(row.getAttribute('data-in-draft')).toBeNull();
    }
  });
});
