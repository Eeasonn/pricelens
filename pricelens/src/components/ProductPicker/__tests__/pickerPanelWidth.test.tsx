// ============================================================
// 选品浮窗两态定宽 + 列表态横向落位（2026-12-04 Eason：「整个产品筛选器宽度可以收缩，使其能刚好能容纳
// 顶部筛选空间即可」）：
// · 列表态面板 width = max-content（顶栏内容宽）；编辑态 = min(max(744, 四列内容宽 + 32), 100vw − 48)，
//   两态来回切面板的 style.width 随之切换；
// · 列表态的真实宽落位那一刻量不到 → 布局后按实测宽再钳一次横向位置：贴近视口右缘的触发器，面板不被
//   「按编辑态宽 744 估计」多推出去，右缘仍守 24px 安全边距。
// jsdom 没有布局：面板实测宽用 offsetWidth 取值器模拟（列表态 561 / 编辑态 796），触发器位置用 getBoundingClientRect 模拟。
// 两态宽度必须不同、且要补派发尺寸通知：2026-12-04 真机踩坑——「再钳」写成函数式 setPos 且 effect 依赖 pos 时，
// 进编辑态后与 ResizeObserver 通知带来的更新混在一个队列里，React 在不同基态上重放更新、每次产出新对象，
// 「更新 → 提交 → 再钳」成环（React #185 更新深度超限、整页崩）；只测列表态 / 不派发通知的用例测不出来。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FiltersProvider } from '../../../state/FiltersContext';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';

const REAL_W = 561; // 列表态面板实测宽（顶栏内容宽）
const WS_W = 796; // 编辑态面板实测宽（max(744, 四列内容宽 + 32)）——与列表态不同，切换两态才会触发真实的「再钳」更新
const VW = 1024; // jsdom 默认视口宽
const ANCHOR_LEFT = 900; // 触发器贴近视口右缘
const EDGE = 24; // 浮窗安全边距（pickerBits PICKER_EDGE）

const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
const onError = (e: ErrorEvent): void => {
  caught.push(e.message);
};

/** 假 ResizeObserver：jsdom 没有。记下每个实例观察的目标，测试里手动派发通知——真浏览器在布局之后、
 *  任何 DOM 事件之外派发，React 给这种更新的优先级与布局后的同步更新不同，两者混在一个队列里才会
 *  触发「更新重放」（成环的条件之一），所以必须手动补上这一步才测得出 */
const observers: FakeObserver[] = [];
class FakeObserver {
  readonly targets = new Set<Element>();
  readonly cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
    observers.push(this);
  }
  observe(target: Element): void {
    this.targets.add(target);
  }
  unobserve(target: Element): void {
    this.targets.delete(target);
  }
  disconnect(): void {
    this.targets.clear();
    const i = observers.indexOf(this);
    if (i >= 0) observers.splice(i, 1);
  }
}
/** 派发全部尺寸通知——不包 act：真浏览器的通知在任何 DOM 事件之外、异步到达，React 给它的更新优先级
 *  与布局后的同步更新不同；包进 act 会改成同步刷新，复现不出下面的更新重放 */
const fireResizeObservers = (): void => {
  for (const inst of [...observers]) for (const target of [...inst.targets]) inst.cb([{ target } as ResizeObserverEntry], inst as unknown as ResizeObserver);
};
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
/** 只有尺寸通知（列表态开着不动时就是这样：首帧必发一次，之后内容微调再来几次） */
const notifyOnly = async (rounds: number): Promise<void> => {
  for (let i = 0; i < rounds; i++) {
    await tick();
    fireResizeObservers();
    await tick();
  }
};
/** 尺寸通知 → 窗口 resize（面板重新落位）→ 再来一次尺寸通知 */
const interleave = async (rounds: number): Promise<void> => {
  for (let i = 0; i < rounds; i++) {
    await tick();
    fireResizeObservers();
    await tick();
    window.dispatchEvent(new Event('resize'));
    await tick();
    fireResizeObservers();
    await tick();
  }
};
const caught: string[] = [];

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
  observers.length = 0;
  caught.length = 0;
  vi.stubGlobal('ResizeObserver', FakeObserver);
  window.addEventListener('error', onError);
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement) {
      if (!this.hasAttribute('data-lpl-picker-panel')) return 0;
      return document.querySelector('[data-testid="tier-board"], [data-testid="product-cascade"]') ? WS_W : REAL_W; // 编辑态面板更宽
    },
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const isAnchor = this.tagName === 'SPAN' && this.firstElementChild?.hasAttribute('data-anchor-child');
    const left = isAnchor ? ANCHOR_LEFT : 0;
    const top = isAnchor ? 20 : 0;
    const width = isAnchor ? 120 : 0;
    const height = isAnchor ? 36 : 0;
    return { left, top, right: left + width, bottom: top + height, x: left, y: top, width, height, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => {
  cleanup();
  window.removeEventListener('error', onError);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (originalOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
});

const mountFlyout = () =>
  render(
    <AntdApp>
      <FiltersProvider>
        <SlotUiProvider>
          <ProductPickerFlyout open onOpenChange={() => undefined}>
            <button type="button" data-anchor-child>
              产业与产品
            </button>
          </ProductPickerFlyout>
        </SlotUiProvider>
      </FiltersProvider>
    </AntdApp>,
  );

describe('选品浮窗 · 两态定宽', () => {
  it('列表 ⇄ 编辑来回切、尺寸通知与窗口 resize 交错到达：不成环（React #185「更新深度超限」会整页崩）', async () => {
    mountFlyout();
    const panel = await screen.findByTestId('product-picker-dropdown');
    await screen.findByTestId('group-card-list');
    await act(async () => {});
    await notifyOnly(4); // 列表态开着不动：只收尺寸通知

    await act(async () => {
      fireEvent.click(within(screen.getAllByTestId('group-card')[0]).getByTestId('group-edit'));
    });
    await screen.findByTestId('product-cascade');
    await interleave(6); // 编辑态：面板变宽 → 尺寸通知，与窗口 resize 交错
    expect(panel.style.width).toMatch(/^min\(\d+px, /);

    await act(async () => {
      fireEvent.click(screen.getByTestId('picker-back'));
    });
    await screen.findByTestId('view-switch-row');
    await interleave(6);
    expect(panel.style.width).toBe('max-content');
    expect(panel.style.left).toBe(`${VW - EDGE - REAL_W}px`); // 回列表态后落位仍按列表态的实测宽
    expect(caught).toEqual([]); // 成环时 React 抛「Maximum update depth exceeded」
  });

  it('列表态 width = max-content（顶栏内容宽）；编辑态回到 min(max(744, 四列内容宽 + 32), 100vw − 48)', async () => {
    mountFlyout();
    const panel = await screen.findByTestId('product-picker-dropdown');
    await screen.findByTestId('group-card-list');
    expect(panel.style.width).toBe('max-content');

    // 进编辑态：面板变宽（561 → 796）→ 按实测宽再钳一次；写成函数式更新 + effect 依赖 pos 时这一步成环（React #185）
    // 进编辑态：面板变宽（561 → 796）→ 按实测宽再钳一次
    await act(async () => {
      fireEvent.click(within(screen.getAllByTestId('group-card')[0]).getByTestId('group-edit'));
    });
    await screen.findByTestId('product-cascade');
    await act(async () => {}); // 让布局后的自校与它引发的同步重渲染跑完
    expect(panel.style.width).toMatch(/^min\(\d+px, /);

    await act(async () => {
      fireEvent.click(screen.getByTestId('picker-back'));
    });
    await screen.findByTestId('view-switch-row');
    await act(async () => {});
    expect(panel.style.width).toBe('max-content');
  });

  it('列表态落位：按实测宽再钳一次——贴右缘的触发器不被「按 744 估计」多推出去，右缘守 24px 边距', async () => {
    mountFlyout();
    const panel = await screen.findByTestId('product-picker-dropdown');
    await screen.findByTestId('group-card-list');
    // 落位先按编辑态宽 744 估计：left 被钳到 1024 − 24 − 744 = 256；量到实测宽 561 后放开到 1024 − 24 − 561 = 439
    await waitFor(() => expect(panel.style.left).toBe(`${VW - EDGE - REAL_W}px`));
    expect(panel.style.left).not.toBe(`${VW - EDGE - 744}px`);
  });
});
