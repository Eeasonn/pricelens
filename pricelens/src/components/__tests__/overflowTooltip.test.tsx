// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import OverflowTooltip, { findTruncatedElement } from '../OverflowTooltip';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mockBox(el: HTMLElement, opts: { clientWidth?: number; scrollWidth?: number; clientHeight?: number; scrollHeight?: number; rect?: Partial<DOMRect> }) {
  if (opts.clientWidth != null) Object.defineProperty(el, 'clientWidth', { configurable: true, value: opts.clientWidth });
  if (opts.scrollWidth != null) Object.defineProperty(el, 'scrollWidth', { configurable: true, value: opts.scrollWidth });
  if (opts.clientHeight != null) Object.defineProperty(el, 'clientHeight', { configurable: true, value: opts.clientHeight });
  if (opts.scrollHeight != null) Object.defineProperty(el, 'scrollHeight', { configurable: true, value: opts.scrollHeight });
  if (opts.rect) {
    el.getBoundingClientRect = () => ({
      x: 100,
      y: 200,
      left: 100,
      top: 200,
      right: 220,
      bottom: 220,
      width: 120,
      height: 20,
      toJSON: () => ({}),
      ...opts.rect,
    }) as DOMRect;
  } else {
    el.getBoundingClientRect = () => ({
      x: 100,
      y: 200,
      left: 100,
      top: 200,
      right: 220,
      bottom: 220,
      width: 120,
      height: 20,
      toJSON: () => ({}),
    }) as DOMRect;
  }
}

describe('OverflowTooltip 全局截断悬停提示', () => {
  it('单行横向溢出文本驻留 160ms 后浮现全文，并暂存/恢复原生 title，离开或 Escape 时关闭', () => {
    vi.useFakeTimers();
    render(
      <div>
        <OverflowTooltip />
        <span
          data-testid="clipped"
          title="Huawei Mate XT Ultimate Design 16+1TB"
          style={{ display: 'inline-block', width: 100, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        >
          Huawei Mate XT Ultimate Design 16+1TB
        </span>
      </div>,
    );
    const el = screen.getByTestId('clipped');
    mockBox(el, { clientWidth: 100, scrollWidth: 260, clientHeight: 20, scrollHeight: 20 });
    expect(findTruncatedElement(el)).toEqual({ el, text: 'Huawei Mate XT Ultimate Design 16+1TB' });

    fireEvent.pointerOver(el);
    expect(screen.queryByTestId('overflow-tooltip')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(170);
    });
    const tip = screen.getByTestId('overflow-tooltip');
    expect(tip.textContent).toBe('Huawei Mate XT Ultimate Design 16+1TB');
    expect(el.getAttribute('title')).toBeNull();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('overflow-tooltip')).toBeNull();
    expect(el.getAttribute('title')).toBe('Huawei Mate XT Ultimate Design 16+1TB');
  });

  it('未截断或可滚动容器（overflow-x: auto）不弹出浮窗', () => {
    vi.useFakeTimers();
    render(
      <div>
        <OverflowTooltip />
        <span
          data-testid="fit"
          style={{ display: 'inline-block', width: 200, overflow: 'hidden', whiteSpace: 'nowrap' }}
        >
          短名称
        </span>
        <div
          data-testid="scroller"
          style={{ width: 100, height: 40, overflowX: 'auto' }}
        >
          可横向滚动区域内部长文本内容
        </div>
      </div>,
    );
    const fit = screen.getByTestId('fit');
    mockBox(fit, { clientWidth: 200, scrollWidth: 200, clientHeight: 20, scrollHeight: 20 });
    fireEvent.pointerOver(fit);
    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(screen.queryByTestId('overflow-tooltip')).toBeNull();

    const scroller = screen.getByTestId('scroller');
    mockBox(scroller, { clientWidth: 100, scrollWidth: 300, clientHeight: 40, scrollHeight: 40 });
    fireEvent.pointerOver(scroller);
    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(screen.queryByTestId('overflow-tooltip')).toBeNull();
  });

  it('多行 line-clamp 纵向截断（scrollHeight > clientHeight + 2）时显示全文', () => {
    vi.useFakeTimers();
    render(
      <div>
        <OverflowTooltip />
        <span
          data-testid="clamped"
          style={{
            display: '-webkit-box',
            overflow: 'hidden',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
          }}
        >
          FreeBuds Pro 4 + 两年延保 + 24期免息分期直降权益大礼包超长文案测试
        </span>
      </div>,
    );
    const el = screen.getByTestId('clamped');
    mockBox(el, { clientWidth: 100, scrollWidth: 100, clientHeight: 26, scrollHeight: 54 });
    fireEvent.mouseOver(el);
    act(() => {
      vi.advanceTimersByTime(170);
    });
    expect(screen.getByTestId('overflow-tooltip').textContent).toBe(
      'FreeBuds Pro 4 + 两年延保 + 24期免息分期直降权益大礼包超长文案测试',
    );
  });

  it('跳过 ant-tooltip-open 与 placement-box，避免和已有悬停卡重叠', () => {
    vi.useFakeTimers();
    render(
      <div>
        <OverflowTooltip />
        <span
          data-testid="antd-target"
          className="ant-tooltip-open"
          style={{ display: 'inline-block', width: 80, overflow: 'hidden', whiteSpace: 'nowrap' }}
        >
          Antd Tooltip 已接管的长文案
        </span>
        <button
          type="button"
          data-testid="placement-box"
          style={{ display: 'inline-block', width: 80, overflow: 'hidden', whiteSpace: 'nowrap' }}
        >
          <span>Pura 90s Pro Max 12+256GB</span>
        </button>
      </div>,
    );
    const antdEl = screen.getByTestId('antd-target');
    mockBox(antdEl, { clientWidth: 80, scrollWidth: 200, clientHeight: 20, scrollHeight: 20 });
    fireEvent.pointerOver(antdEl);
    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(screen.queryByTestId('overflow-tooltip')).toBeNull();

    const pBox = screen.getByTestId('placement-box');
    const inner = pBox.querySelector('span')!;
    mockBox(inner, { clientWidth: 80, scrollWidth: 200, clientHeight: 20, scrollHeight: 20 });
    fireEvent.pointerOver(inner);
    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(screen.queryByTestId('overflow-tooltip')).toBeNull();
  });

  it('截断内层 span 包在带 title 的祖先 <a> 中时，暂存并恢复祖先 title', () => {
    vi.useFakeTimers();
    render(
      <div>
        <OverflowTooltip />
        <a
          href="https://example.com/item"
          data-testid="ancestor-link"
          title="Huawei Mate XT Ultimate · 打开商城现页"
          style={{ display: 'inline-flex', width: 100 }}
        >
          <span
            data-testid="inner-span"
            style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}
          >
            Huawei Mate XT Ultimate Design 16+1TB
          </span>
        </a>
      </div>,
    );
    const link = screen.getByTestId('ancestor-link');
    const inner = screen.getByTestId('inner-span');
    mockBox(inner, { clientWidth: 80, scrollWidth: 220, clientHeight: 20, scrollHeight: 20 });
    fireEvent.pointerOver(inner);
    act(() => {
      vi.advanceTimersByTime(170);
    });
    expect(screen.getByTestId('overflow-tooltip').textContent).toBe('Huawei Mate XT Ultimate Design 16+1TB');
    expect(link.getAttribute('title')).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(link.getAttribute('title')).toBe('Huawei Mate XT Ultimate · 打开商城现页');
  });
});
