// ============================================================
// SplitTimeTrack 组件级测试。2026-11-02 全量审计起：单桶窗口（s===e）渲染无异常、
// 无 React duplicate key 警告。
// 2026-12-03 Eason 选定「同族细条」后改口径：轨下不再标周次（周次走 aria-valuetext /
// 原生 title）；两端 = 图钉把手（role=slider）；窗口外三个四等分小圆点，离窗口不足 7px 不画。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import SplitTimeTrack, { SPLIT_TRACK_H, SPLIT_TRACK_RAIL_H, SPLIT_TRACK_RAIL_TOP } from '../SplitTimeTrack';
import { MIN_WINDOW } from '../helpers';

// jsdom 无 ResizeObserver(轨道宽度观测)——stub 成空观测,首帧 trackW=0 分支已可渲染
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const IDS = ['202601', '202602', '202603', '202604', '202605', '202606', '202607', '202608'];
/** 30 周（W19…W48）= 数据全集；轨道实宽 189px（对齐绘图区后） */
const WEEKS30 = Array.from({ length: 30 }, (_, k) => `2026${String(k + 19).padStart(2, '0')}`);
const TRACK_W = 189;

const leftOf = (el: HTMLElement): number => parseFloat(el.style.left);
const opacityOf = (f: number): string => screen.getByTestId(`track-dot-${f}`).style.opacity;

/** 轨道实宽已知（clientWidth 桩 → 首帧 effect 读到 trackW）下渲染 */
const renderMeasured = (s: number, e: number): void => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(TRACK_W);
  render(<SplitTimeTrack ids={WEEKS30} lo={0} hi={29} s={s} e={e} granularity="week" onChange={vi.fn()} />);
};

describe('SplitTimeTrack · 渲染', () => {
  it('s===e（单桶查看窗口）与多桶窗口都渲染无异常，无 duplicate key 警告', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = render(<SplitTimeTrack ids={IDS} lo={0} hi={7} s={2} e={2} granularity="month" onChange={vi.fn()} />);
    const b = render(<SplitTimeTrack ids={IDS} lo={0} hi={7} s={1} e={5} granularity="month" onChange={vi.fn()} />);
    expect(a.container.firstChild).not.toBeNull();
    expect(b.container.firstChild).not.toBeNull();
    expect(spy.mock.calls.filter((c) => String(c[0]).includes('same key'))).toHaveLength(0);
    expect(SPLIT_TRACK_H).toBe(SPLIT_TRACK_RAIL_TOP + SPLIT_TRACK_RAIL_H + 4);
  });
});

describe('SplitTimeTrack · 同族细条：轨下不标周次，周次走无障碍文案', () => {
  it('默认近 8 周窗口（W41–W48）：轨道里没有任何 Wxx 文本', () => {
    renderMeasured(22, 29);
    const root = screen.getByLabelText('平移本图时间段').parentElement!;
    expect(root?.textContent ?? '').not.toMatch(/W\d\d/);
  });

  it('两端图钉 = role=slider：位置在窗口两缘，aria-valuetext 与 title 带周次', () => {
    renderMeasured(22, 29);
    const start = screen.getByRole('slider', { name: '本图时间起点' });
    const end = screen.getByRole('slider', { name: '本图时间终点' });
    expect(leftOf(start)).toBeCloseTo((22 / 30) * 100, 6);
    expect(leftOf(end)).toBeCloseTo(100, 6);
    expect(start.getAttribute('aria-valuetext')).toBe('W41');
    expect(end.getAttribute('aria-valuetext')).toBe('W48');
    expect(start.getAttribute('title')).toBe('起点 W41');
    expect(end.getAttribute('title')).toBe('终点 W48');
    // 拖柄语义不变：起点最小值 = 全域最早桶，终点最大值 = 全域最晚桶
    expect(start.getAttribute('aria-valuemin')).toBe('0');
    expect(end.getAttribute('aria-valuemax')).toBe('29');
    expect(start.className).toContain('lpl-split-track-handle');
    expect(end.className).not.toContain('is-active');
  });

  it('平移段：宽度 = 窗口占比，图内提示文案保留', () => {
    renderMeasured(22, 29);
    const pan = screen.getByLabelText('平移本图时间段');
    expect(parseFloat(pan.style.width)).toBeCloseTo((8 / 30) * 100, 9);
    expect(pan.getAttribute('title')).toBe('拖动调整显示时段，不改变筛选范围');
  });
});

describe('SplitTimeTrack · 窗口外四等分小圆点', () => {
  it('轨道实宽未知（首帧）：三个都先画', () => {
    render(<SplitTimeTrack ids={WEEKS30} lo={0} hi={29} s={22} e={29} granularity="week" onChange={vi.fn()} />);
    expect(opacityOf(0.25)).toBe('1');
    expect(opacityOf(0.5)).toBe('1');
    expect(opacityOf(0.75)).toBe('1');
  });

  it('默认近 8 周窗口靠右：25% / 50% 在窗口外显示，75% 离窗口左缘不足 7px → 不画', () => {
    renderMeasured(22, 29);
    expect(opacityOf(0.25)).toBe('1');
    expect(opacityOf(0.5)).toBe('1');
    // 75% 点 = 141.75px；窗口左缘 = 189 × 22/30 = 138.6px → 距离 3.15px < 7
    expect(opacityOf(0.75)).toBe('0');
  });

  it('窗口在全域中段：两侧的四等分点都显示', () => {
    renderMeasured(9, 20); // 窗口 56.7–131.9px
    expect(opacityOf(0.25)).toBe('1');
    expect(opacityOf(0.5)).toBe('0'); // 94.5px 在窗口里
    expect(opacityOf(0.75)).toBe('1');
  });

  it('整条轨道都是窗口：三个都不画', () => {
    renderMeasured(0, 29);
    expect(opacityOf(0.25)).toBe('0');
    expect(opacityOf(0.5)).toBe('0');
    expect(opacityOf(0.75)).toBe('0');
  });
});

describe('SplitTimeTrack · 拖动收尾与键盘（2026-12-04 审计 A-18 / A-24）', () => {
  /** 轨道实宽 300px → 每格 10px；jsdom 的 getBoundingClientRect 全 0，拖动会被直接忽略，这里给真实矩形 */
  const renderDraggable = (s: number, e: number) => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 300, bottom: 28, width: 300, height: 28, x: 0, y: 0, toJSON: () => ({}) });
    const onChange = vi.fn();
    const onAdjusting = vi.fn();
    const view = render(<SplitTimeTrack ids={WEEKS30} lo={0} hi={29} s={s} e={e} granularity="week" onChange={onChange} onAdjusting={onAdjusting} />);
    return { ...view, onChange, onAdjusting };
  };

  it('A-24 拖柄：指针没挪出当前格不回调（同步态下每次回调都会写一次全局筛选状态）', () => {
    const { onChange } = renderDraggable(22, 29);
    const start = screen.getByRole('slider', { name: '本图时间起点' });
    fireEvent.pointerDown(start, { pointerId: 7, clientX: 225, button: 0 });
    fireEvent.pointerMove(start, { pointerId: 7, clientX: 226 });
    fireEvent.pointerMove(start, { pointerId: 7, clientX: 229 });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerMove(start, { pointerId: 7, clientX: 236 }); // 第 23 格
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(23, 29);
  });

  it('A-24 平移块是滑块：方向键整体挪一格，挪到头不再回调', () => {
    const { onChange } = renderDraggable(22, 29);
    const pan = screen.getByRole('slider', { name: '平移本图时间段' });
    expect(pan.tabIndex).toBe(0);
    expect(pan.getAttribute('aria-valuetext')).toBe('W41–W48');
    fireEvent.keyDown(pan, { key: 'ArrowRight' }); // 窗口已贴最右
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(pan, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(21, 28);
    expect(MIN_WINDOW).toBeGreaterThan(1);
  });

  it('A-18 拖动中卸载也要收尾「调整中」，否则页面 Y 轴停在拖动前的模型', () => {
    const { onAdjusting, unmount } = renderDraggable(22, 29);
    const start = screen.getByRole('slider', { name: '本图时间起点' });
    fireEvent.pointerDown(start, { pointerId: 7, clientX: 225, button: 0 });
    expect(onAdjusting).toHaveBeenCalledTimes(1);
    expect(onAdjusting).toHaveBeenLastCalledWith(true);
    unmount();
    expect(onAdjusting).toHaveBeenCalledTimes(2);
    expect(onAdjusting).toHaveBeenLastCalledWith(false);
  });

  it('没在拖动时卸载不多调一次（避免把别处正在进行的调整关掉）', () => {
    const { onAdjusting, unmount } = renderDraggable(22, 29);
    unmount();
    expect(onAdjusting).not.toHaveBeenCalled();
  });
});
