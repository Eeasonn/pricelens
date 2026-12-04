// ============================================================
// 选品浮窗列表的纵向滑动块（2026-12-04 Eason：「纵向上要出现和主图横向滚动条风格一致的滚动条」）
// 交互锁测：样式数值与 tokens 的对应关系在 theme/__tests__/scrollbarTokens.test.ts，这里锁行为——
// · 放得下就不出现；溢出才出现，滑块长 = 可见占比 × 轨高，内容很长时不短于 minThumb；
// · 滚动的是列表本身：拖滑块 / 点轨 / 滚轮 / 键盘（方向键、PageUp·Down、Home·End）都写列表的 scrollTop；
// · aria：role = scrollbar、纵向、valuenow 跟随滚动进度；拖动中带 is-dragging。
// jsdom 没有布局：列表与滑动块的尺寸用原型上的取值器模拟（列表可见 200 / 内容 600）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import PickerListScrollBar from '../PickerListScrollBar';
import { scrollbar } from '../../../theme/tokens';

const CLIENT_H = 200;
const SCROLL_H = 600;
let scrollH = SCROLL_H;
const tops = new WeakMap<HTMLElement, number>();
const maxScroll = (): number => Math.max(0, scrollH - CLIENT_H);

function Harness() {
  const listRef = useRef<HTMLDivElement | null>(null);
  return (
    <>
      <div ref={listRef} data-testid="list" />
      <PickerListScrollBar listRef={listRef} />
    </>
  );
}

beforeEach(() => {
  scrollH = SCROLL_H;
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return CLIENT_H; // 列表与滑动块同一高（滑动块在 flex 行里拉伸到列表的高）
  });
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('lpl-vbar') ? CLIENT_H : scrollH;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollTop', 'get').mockImplementation(function (this: HTMLElement) {
    return tops.get(this) ?? 0;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollTop', 'set').mockImplementation(function (this: HTMLElement, v: number) {
    tops.set(this, Math.max(0, Math.min(maxScroll(), v)));
  });
  // 滑动块在页面上的位置（点轨跳转要算点击处占比）
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 1000, bottom: 1000 + CLIENT_H, height: CLIENT_H, left: 0, right: 16, width: 16, x: 0, y: 1000, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const list = (): HTMLElement => screen.getByTestId('list');
const bar = (): HTMLElement => screen.getByRole('scrollbar');
const thumb = (): HTMLElement => document.querySelector('.lpl-vbar-thumb') as HTMLElement;

describe('PickerListScrollBar · 何时出现、滑块多长', () => {
  it('放得下（内容不高于可见区）就不出现', () => {
    scrollH = CLIENT_H;
    render(<Harness />);
    expect(screen.queryByRole('scrollbar')).toBeNull();
  });

  it('溢出才出现：滑块长 = 可见占比 × 轨高；内容很长时不短于 minThumb', () => {
    render(<Harness />);
    const el = bar();
    expect(el.getAttribute('aria-orientation')).toBe('vertical');
    expect(parseFloat(thumb().style.height)).toBeCloseTo((CLIENT_H / SCROLL_H) * CLIENT_H, 1);
    scrollH = 100000;
    fireEvent.scroll(list()); // 重新量一次（卡片增减后列表每渲染自校；这里用 scroll 事件触发）
    expect(parseFloat(thumb().style.height)).toBe(scrollbar.minThumb);
  });

  it('滚动进度进 aria-valuenow 与滑块位置', () => {
    render(<Harness />);
    list().scrollTop = maxScroll() / 2;
    fireEvent.scroll(list());
    expect(bar().getAttribute('aria-valuenow')).toBe('50');
    const half = (CLIENT_H - (CLIENT_H / SCROLL_H) * CLIENT_H) / 2;
    expect(parseFloat(thumb().style.top)).toBeCloseTo(half, 1);
  });
});

describe('PickerListScrollBar · 滚动的是列表本身', () => {
  it('拖滑块：滑块跟着指针走（指针走过的距离占滑块可行程的比例 = 列表滚过的比例），拖动中带 is-dragging', () => {
    render(<Harness />);
    const t = thumb();
    fireEvent.pointerDown(t, { pointerId: 7, clientY: 1100 });
    expect(t.classList.contains('is-dragging')).toBe(true);
    const thumbH = (CLIENT_H / SCROLL_H) * CLIENT_H;
    const travel = CLIENT_H - thumbH;
    fireEvent.pointerMove(t, { pointerId: 7, clientY: 1100 + travel / 2 });
    expect(list().scrollTop).toBeCloseTo(maxScroll() / 2, 1);
    fireEvent.pointerUp(t, { pointerId: 7, clientY: 1100 + travel / 2 });
    expect(t.classList.contains('is-dragging')).toBe(false);
    // 松手后指针再动，列表不再跟着走
    fireEvent.pointerMove(t, { pointerId: 7, clientY: 1400 });
    expect(list().scrollTop).toBeCloseTo(maxScroll() / 2, 1);
  });

  it('点轨的空白：滑块中心跳到点击处', () => {
    render(<Harness />);
    fireEvent.pointerDown(bar(), { pointerId: 1, clientY: 1000 + CLIENT_H / 2 });
    expect(list().scrollTop).toBeCloseTo((0.5 - (CLIENT_H / SCROLL_H) / 2) * maxScroll(), 1);
  });

  it('滚轮与键盘（方向键 / PageUp·Down / Home·End）都在滚列表，且不越界', () => {
    render(<Harness />);
    fireEvent.wheel(bar(), { deltaY: 120 });
    expect(list().scrollTop).toBe(120);
    fireEvent.keyDown(bar(), { key: 'ArrowDown' });
    expect(list().scrollTop).toBe(160);
    fireEvent.keyDown(bar(), { key: 'ArrowUp' });
    expect(list().scrollTop).toBe(120);
    fireEvent.keyDown(bar(), { key: 'End' });
    expect(list().scrollTop).toBe(maxScroll());
    fireEvent.keyDown(bar(), { key: 'PageDown' });
    expect(list().scrollTop).toBe(maxScroll()); // 到底就不动
    fireEvent.keyDown(bar(), { key: 'Home' });
    expect(list().scrollTop).toBe(0);
    fireEvent.keyDown(bar(), { key: 'PageUp' });
    expect(list().scrollTop).toBe(0); // 到顶就不动
    fireEvent.keyDown(bar(), { key: 'PageDown' });
    expect(list().scrollTop).toBeCloseTo(CLIENT_H * 0.9, 1);
  });
});
