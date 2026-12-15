// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ChartHeightResizeBar from '../ChartHeightResizeBar';

afterEach(cleanup);

describe('ChartHeightResizeBar（M1 全宽 R5 点阵 × 正中同族横 6 点药丸）', () => {
  it('常态渲染全宽 R5 微点阵与正中 44×14px 横 6 点药丸；向下拖动显示延展预览并松手提交新倍率，向上拖动显示蓝色压缩标线', () => {
    const onCommit = vi.fn();
    render(<ChartHeightResizeBar scale={1} onCommit={onCommit} />);

    const bar = screen.getByTestId('chart-height-resize-bar');
    const dotField = screen.getByTestId('chart-height-dot-field');
    const grip = screen.getByTestId('chart-height-resize-grip');
    expect(dotField).toBeTruthy();
    expect(grip.style.width).toBe('44px');
    expect(grip.style.height).toBe('14px');
    expect(grip.querySelectorAll('circle').length).toBe(6);
    expect(screen.queryByTestId('chart-height-reset-btn')).toBeNull();

    // 向下拖动 +150px（默认基准高 300px → 1.50×）
    fireEvent.pointerDown(bar, { pointerId: 1, button: 0, pointerType: 'mouse', clientY: 100 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientY: 250 });
    expect(screen.getByTestId('chart-height-expand-preview')).toBeTruthy();
    expect(bar.textContent).toContain('1.50×');
    fireEvent.pointerUp(bar, { pointerId: 1, clientY: 250 });
    expect(onCommit).toHaveBeenLastCalledWith(1.5);

    // 向上拖动 -75px（基准 300px → 0.75×）
    onCommit.mockClear();
    fireEvent.pointerDown(bar, { pointerId: 2, button: 0, pointerType: 'mouse', clientY: 200 });
    fireEvent.pointerMove(bar, { pointerId: 2, clientY: 125 });
    expect(screen.getByTestId('chart-height-shrink-guide')).toBeTruthy();
    fireEvent.pointerUp(bar, { pointerId: 2, clientY: 125 });
    expect(onCommit).toHaveBeenLastCalledWith(0.75);
  });

  it('拖动中按 Esc 取消不提交；非 1.00× 态固定居右显倍率与「复位」钮；双击底条或双击中央药丸均可直接复位 1.00×', () => {
    const onCommit = vi.fn();
    render(<ChartHeightResizeBar scale={1.45} onCommit={onCommit} />);

    const bar = screen.getByTestId('chart-height-resize-bar');
    const grip = screen.getByTestId('chart-height-resize-grip');
    expect(bar.textContent).toContain('1.45×');
    expect(screen.getByTestId('chart-height-reset-btn')).toBeTruthy();

    // Esc 取消拖拽
    fireEvent.pointerDown(bar, { pointerId: 3, button: 0, pointerType: 'mouse', clientY: 100 });
    fireEvent.pointerMove(bar, { pointerId: 3, clientY: 220 });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerUp(bar, { pointerId: 3, clientY: 220 });
    expect(onCommit).not.toHaveBeenCalled();

    // 点最右侧静止「复位」按钮
    fireEvent.click(screen.getByTestId('chart-height-reset-btn'));
    expect(onCommit).toHaveBeenCalledWith(1);

    // 双击拖拉条复位（含真实浏览器双击前的 pointerDown detail=2）
    onCommit.mockClear();
    fireEvent.pointerDown(bar, { pointerId: 4, button: 0, pointerType: 'mouse', clientY: 100, detail: 1 });
    fireEvent.pointerUp(bar, { pointerId: 4, clientY: 100 });
    fireEvent.pointerDown(bar, { pointerId: 5, button: 0, pointerType: 'mouse', clientY: 100, detail: 2 });
    fireEvent.pointerUp(bar, { pointerId: 5, clientY: 100 });
    fireEvent.doubleClick(bar);
    expect(onCommit).toHaveBeenCalledWith(1);

    // 双击正中横 6 点药丸同样复位
    onCommit.mockClear();
    fireEvent.doubleClick(grip);
    expect(onCommit).toHaveBeenCalledWith(1);
  });

  it('支持键盘无障碍调节（ArrowDown/ArrowUp/PageDown/Home/End/Enter 复位）且聚焦态仅顶边浅蓝横线、无四面包框', () => {
    const onCommit = vi.fn();
    render(<ChartHeightResizeBar scale={1} onCommit={onCommit} />);
    const bar = screen.getByTestId('chart-height-resize-bar');

    fireEvent.focus(bar);
    expect(bar.className).toContain('lpl-height-resize-bar');
    expect(bar.style.outline).toBe('none');
    expect(bar.style.borderTop).toContain('rgba(0, 112, 243, 0.32)');
    expect(bar.style.borderBottom).toBe('');

    fireEvent.keyDown(bar, { key: 'ArrowDown' });
    expect(onCommit).toHaveBeenLastCalledWith(1.05);
    fireEvent.keyDown(bar, { key: 'PageDown' });
    expect(onCommit).toHaveBeenLastCalledWith(1.3);
    fireEvent.keyDown(bar, { key: 'Home' });
    expect(onCommit).toHaveBeenLastCalledWith(0.5);
    fireEvent.keyDown(bar, { key: 'End' });
    expect(onCommit).toHaveBeenLastCalledWith(3);
    fireEvent.keyDown(bar, { key: 'Enter' });
    expect(onCommit).toHaveBeenLastCalledWith(1);
  });
});
