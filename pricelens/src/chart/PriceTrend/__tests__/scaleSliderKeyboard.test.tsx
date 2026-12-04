// @vitest-environment jsdom
// 2026-12-04 审计 B-19：齿轮弹层「每格高度」滑杆的键盘入口（WAI-ARIA slider 惯例）+ 指针捕获守卫。
// 此前握把只能鼠标拖 / 双击，键盘用户完全调不了。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ScaleSlider from '../ScaleSlider';

afterEach(cleanup);

const setup = (scale = 1): { commits: number[]; grip: HTMLElement } => {
  const commits: number[] = [];
  render(<ScaleSlider scale={scale} onCommit={(v) => commits.push(v)} />);
  return { commits, grip: screen.getByRole('slider', { name: '每格高度倍率' }) };
};

describe('ScaleSlider · 键盘可达', () => {
  it('握把可聚焦，带最小 / 最大 / 当前值与读数文案', () => {
    const { grip } = setup(1.25);
    expect(grip.getAttribute('tabindex')).toBe('0');
    expect(grip.getAttribute('aria-valuemin')).toBe('0.5');
    expect(grip.getAttribute('aria-valuemax')).toBe('3');
    expect(grip.getAttribute('aria-valuenow')).toBe('1.25');
    expect(grip.getAttribute('aria-valuetext')).toBe('每格高度 ×1.25');
  });

  it('← ↓ 一步 −0.05、→ ↑ 一步 +0.05、PageUp / PageDown ±0.25、Home / End 到两端、Enter 复位 ×1', () => {
    const { commits, grip } = setup(1);
    fireEvent.keyDown(grip, { key: 'ArrowRight' });
    fireEvent.keyDown(grip, { key: 'ArrowUp' });
    fireEvent.keyDown(grip, { key: 'ArrowLeft' });
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    fireEvent.keyDown(grip, { key: 'PageUp' });
    fireEvent.keyDown(grip, { key: 'PageDown' });
    fireEvent.keyDown(grip, { key: 'Home' });
    fireEvent.keyDown(grip, { key: 'End' });
    fireEvent.keyDown(grip, { key: 'Enter' });
    // 连按从上一次提交值起算（不依赖父级在两次按键之间完成重渲染）
    expect(commits).toEqual([1.05, 1.1, 1.05, 1, 1.25, 1, 0.5, 3, 1]);
  });

  it('钳在 0.5×–3× 内（浮点误差不外泄：0.5 + 0.05 = 0.55 而不是 0.55000000000000004）', () => {
    const { commits, grip } = setup(0.5);
    fireEvent.keyDown(grip, { key: 'ArrowLeft' });
    fireEvent.keyDown(grip, { key: 'ArrowRight' });
    fireEvent.keyDown(grip, { key: 'ArrowRight' });
    expect(commits).toEqual([0.5, 0.55, 0.6]);
    expect(String(commits[1])).toBe('0.55');
  });

  it('与滑杆无关的键不提交、不拦截；方向键 / 回车不冒泡到外层', () => {
    const commits: number[] = [];
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <ScaleSlider scale={1} onCommit={(v) => commits.push(v)} />
      </div>,
    );
    const grip = screen.getByRole('slider', { name: '每格高度倍率' });
    fireEvent.keyDown(grip, { key: 'Tab' });
    fireEvent.keyDown(grip, { key: 'a' });
    expect(commits).toEqual([]);
    expect(outer).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(grip, { key: 'ArrowRight' });
    fireEvent.keyDown(grip, { key: 'Enter' });
    expect(commits).toEqual([1.05, 1]);
    expect(outer).toHaveBeenCalledTimes(2);
  });

  it('pointercancel：拖动作废、不提交，握把回到 scale 对应位置；环境没有指针捕获 API 也不报错', () => {
    const { commits, grip } = setup(1.5);
    for (const k of ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture'] as const) {
      Object.defineProperty(grip, k, { value: undefined, configurable: true, writable: true });
    }
    expect(() => {
      fireEvent.pointerDown(grip, { pointerId: 7, clientX: 0 });
      fireEvent.pointerMove(grip, { pointerId: 7, clientX: 200 });
      fireEvent.pointerCancel(grip, { pointerId: 7 });
    }).not.toThrow();
    expect(commits).toEqual([]);
    expect(grip.style.left).toBe(((1.5 - 0.5) / 2.5) * (180 - 14) + 'px');
    // 作废后再松手不提交
    fireEvent.pointerUp(grip, { pointerId: 7, clientX: 200 });
    expect(commits).toEqual([]);
  });
});
