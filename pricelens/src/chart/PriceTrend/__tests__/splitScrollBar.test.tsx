// ============================================================
// 分图横向滑动块（SplitScrollBar）组件测试（2026-12-03 滚动条重设计随补）：
// 放得下不渲染；溢出时滑块长度 = 可视占比、位置随滚动同步；点轨道（整条或轨道条）跳转；
// 拖动滑块按比例滚动，拖动中带 is-dragging、松手撤销。
// 视觉样式在 index.css（数值与 tokens 的锁测见 theme/__tests__/scrollbarTokens.test.ts）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import SplitScrollBar from '../SplitScrollBar';

afterEach(cleanup);

/** 轨道桩：jsdom 没有布局，scrollWidth / clientWidth 用固定值顶上（ref 回调先于 effect 执行，
 *  首次 sync 就能读到）。 */
function Harness({ scrollWidth = 2000, clientWidth = 1000 }: { scrollWidth?: number; clientWidth?: number }) {
  const ref = useRef<HTMLDivElement | null>(null);
  return (
    <>
      <div
        data-testid="track"
        ref={(el) => {
          ref.current = el;
          if (!el) return;
          Object.defineProperty(el, 'scrollWidth', { value: scrollWidth, configurable: true });
          Object.defineProperty(el, 'clientWidth', { value: clientWidth, configurable: true });
        }}
      />
      <SplitScrollBar trackRef={ref} />
    </>
  );
}

const rectOf = (left: number, width: number): DOMRect => ({ left, width, right: left + width, top: 0, bottom: 0, height: 0, x: left, y: 0, toJSON: () => ({}) }) as DOMRect;

/** 整条实宽（拖动换算用 clientWidth；jsdom 无布局，顶上与 getBoundingClientRect 相同的值） */
const barWidth = (bar: HTMLElement, width: number): void => {
  vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue(rectOf(0, width));
  Object.defineProperty(bar, 'clientWidth', { value: width, configurable: true });
};

describe('SplitScrollBar · 渲染与同步', () => {
  it('放得下（不溢出）不渲染', () => {
    render(<Harness scrollWidth={1000} clientWidth={1000} />);
    expect(screen.queryByRole('scrollbar')).toBeNull();
  });

  it('溢出：滑块长度 = 可视占比，aria 值随滚动位置同步', () => {
    render(<Harness scrollWidth={2000} clientWidth={1000} />);
    const bar = screen.getByRole('scrollbar', { name: '面板轨道横向滑动块' });
    const thumb = bar.querySelector<HTMLElement>('.lpl-split-bar-thumb')!;
    expect(thumb.style.width).toBe('50%');
    expect(thumb.style.left).toBe('0%');
    expect(bar.getAttribute('aria-orientation')).toBe('horizontal');
    expect(bar.getAttribute('aria-valuenow')).toBe('0');
    const track = screen.getByTestId('track');
    act(() => {
      track.scrollLeft = 500;
      fireEvent.scroll(track);
    });
    expect(thumb.style.left).toBe('25%'); // frac × (100% − 滑块长 50%)
    expect(bar.getAttribute('aria-valuenow')).toBe('50'); // aria 报的是滚动进度，不是滑块位置
    // 轨道条 + 三点握柄在位（握柄不吃事件）
    expect(bar.querySelector('.lpl-split-bar-rail')).not.toBeNull();
    expect(bar.querySelectorAll('.lpl-split-bar-grip i')).toHaveLength(3);
  });
});

describe('SplitScrollBar · 点轨道跳转', () => {
  it('点整条空白：滑块中心跳到点击处并按可移动行程比例滚动', () => {
    render(<Harness />);
    const bar = screen.getByRole('scrollbar');
    const track = screen.getByTestId('track');
    barWidth(bar, 1000);
    fireEvent.pointerDown(bar, { clientX: 500, pointerId: 1 });
    // (0.5 − 可视占比 0.5 / 2) / (1 − 0.5) × 可滚距离 1000 = 500
    expect(track.scrollLeft).toBe(500);
    fireEvent.pointerDown(bar, { clientX: 750, pointerId: 1 });
    // (0.75 − 0.25) / 0.5 × 1000 = 1000
    expect(track.scrollLeft).toBe(1000);
  });

  it('点轨道条（rail）同样跳转——轨道条是整条的子元素，不能被当成滑块吞掉', () => {
    render(<Harness />);
    const bar = screen.getByRole('scrollbar');
    const rail = bar.querySelector<HTMLElement>('.lpl-split-bar-rail')!;
    const track = screen.getByTestId('track');
    barWidth(bar, 1000);
    fireEvent.pointerDown(rail, { clientX: 250, pointerId: 1 });
    expect(track.scrollLeft).toBe(0); // (0.25 − 0.25) / 0.5 × 1000
  });
});

describe('SplitScrollBar · 拖动滑块', () => {
  it('按下 → 移动按比例滚动（拖动中 is-dragging）→ 松手撤销拖动态、之后的移动不再滚动', () => {
    render(<Harness />);
    const bar = screen.getByRole('scrollbar');
    const thumb = bar.querySelector<HTMLElement>('.lpl-split-bar-thumb')!;
    const track = screen.getByTestId('track');
    barWidth(bar, 1000);
    // 按在滑块上不触发轨道跳转
    fireEvent.pointerDown(thumb, { clientX: 500, pointerId: 7 });
    expect(track.scrollLeft).toBe(0);
    expect(thumb.classList.contains('is-dragging')).toBe(true);
    fireEvent.pointerMove(thumb, { clientX: 700, pointerId: 7 });
    // 滑块占 50%，可拖行程 = 500px；位移 200px → 40% × 可滚距离 1000 = 400
    expect(track.scrollLeft).toBe(400);
    fireEvent.pointerUp(thumb, { clientX: 700, pointerId: 7 });
    expect(thumb.classList.contains('is-dragging')).toBe(false);
    fireEvent.pointerMove(thumb, { clientX: 900, pointerId: 7 });
    expect(track.scrollLeft).toBe(400);
  });

  it('超长内容触发 10% 最小滑块宽度时按真实可移动行程换算，且支持方向键/Home/End', () => {
    render(<Harness scrollWidth={20000} clientWidth={1000} />);
    const bar = screen.getByRole('scrollbar');
    const thumb = bar.querySelector<HTMLElement>('.lpl-split-bar-thumb')!;
    const track = screen.getByTestId('track');
    barWidth(bar, 1000);
    expect(thumb.style.width).toBe('10%');

    // 可移动行程 = 1000 × (1 − 0.1) = 900px；拖动 450px = 50% × 可滚距离 19000 = 9500
    fireEvent.pointerDown(thumb, { clientX: 100, pointerId: 8 });
    fireEvent.pointerMove(thumb, { clientX: 550, pointerId: 8 });
    expect(track.scrollLeft).toBe(9500);
    fireEvent.pointerUp(thumb, { clientX: 550, pointerId: 8 });

    fireEvent.keyDown(bar, { key: 'End' });
    expect(track.scrollLeft).toBe(19000);
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    expect(track.scrollLeft).toBe(18750);
    fireEvent.keyDown(bar, { key: 'ArrowRight' });
    expect(track.scrollLeft).toBe(19000);
    fireEvent.keyDown(bar, { key: 'Home' });
    expect(track.scrollLeft).toBe(0);
  });
});
