// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { consumeUrlViewFlagOverrides, dismissLegendToast, flyToLegend, readUrlViewFlagDefault } from '../flyToLegend';

function mockRect(el: Element, rect: Partial<DOMRect>): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
      ...rect,
    }),
  });
}

afterEach(() => {
  dismissLegendToast();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('flyToLegend (M1 缩影胶囊弧线飞入)', () => {
  it('正常环境下生成缩影胶囊飞入图例触发器，落地后脉冲并弹出 2.2s 轻确认气泡', () => {
    vi.useFakeTimers();
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);

    const root = document.createElement('div');
    root.setAttribute('data-testid', 'columns-view');
    const source = document.createElement('button');
    const target = document.createElement('button');
    target.setAttribute('data-testid', 'legend-tools-trigger');
    mockRect(source, { left: 100, top: 320, right: 200, bottom: 350, width: 100, height: 30 });
    mockRect(target, { left: 1200, top: 80, right: 1280, bottom: 104, width: 80, height: 24 });
    root.appendChild(source);
    root.appendChild(target);
    document.body.appendChild(root);

    flyToLegend({ sourceEl: source, label: 'Huawei', dotColor: '#c7000b' });

    const ghost = document.querySelector('[data-testid="fly-to-legend-ghost"]') as HTMLElement | null;
    expect(ghost).not.toBeNull();
    expect(ghost?.textContent).toBe('Huawei');

    // 中途帧仍在飞行
    now = 1150;
    rafQueue.shift()?.(now);
    expect(document.querySelector('[data-testid="fly-to-legend-ghost"]')).not.toBeNull();

    // 300ms 抵达图例：胶囊销毁，图例脉冲 + 轻提示出现
    now = 1320;
    rafQueue.shift()?.(now);
    expect(document.querySelector('[data-testid="fly-to-legend-ghost"]')).toBeNull();
    expect(target.classList.contains('lpl-legend-catching')).toBe(true);
    const toast = document.querySelector('[data-testid="fly-to-legend-toast"]');
    expect(toast?.textContent).toContain('已收入图例：Huawei');

    // 点开图例时可立即清掉气泡
    dismissLegendToast();
    expect(document.querySelector('[data-testid="fly-to-legend-toast"]')).toBeNull();

    vi.advanceTimersByTime(500);
    expect(target.classList.contains('lpl-legend-catching')).toBe(false);
  });

  it('prefers-reduced-motion 开启时跳过飞行胶囊，直接触发图例反馈并遵循 showToast=false', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(() => ({
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));

    const source = document.createElement('button');
    const target = document.createElement('button');
    target.setAttribute('data-testid', 'legend-tools-trigger');
    mockRect(source, { left: 80, top: 200, width: 60, height: 24 });
    mockRect(target, { left: 1100, top: 80, right: 1180, bottom: 104, width: 80, height: 24 });
    document.body.append(source, target);

    flyToLegend({ sourceEl: source, label: 'Mate XT', showToast: false });
    expect(document.querySelector('[data-testid="fly-to-legend-ghost"]')).toBeNull();
    expect(target.classList.contains('lpl-legend-catching')).toBe(true);
    expect(document.querySelector('[data-testid="fly-to-legend-toast"]')).toBeNull();
  });

  it('无布局环境（零宽高）下安全空操作，不残留任何 DOM 节点', () => {
    const source = document.createElement('button');
    const target = document.createElement('button');
    target.setAttribute('data-testid', 'legend-tools-trigger');
    document.body.append(source, target);

    flyToLegend({ sourceEl: source, label: 'Pura 90' });
    expect(document.querySelector('[data-testid="fly-to-legend-ghost"]')).toBeNull();
    expect(document.querySelector('[data-testid="fly-to-legend-toast"]')).toBeNull();
  });

  it('[C-P2-4] dismissLegendToast 立即取消在途飞行 rAF 并销毁缩影 DOM；URL 视图标志读取支持 cf=0 / ts=0 / ys=0', () => {
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame');
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 77);

    const source = document.createElement('button');
    const target = document.createElement('button');
    target.setAttribute('data-testid', 'legend-tools-trigger');
    mockRect(source, { left: 100, top: 300, right: 180, bottom: 324, width: 80, height: 24 });
    mockRect(target, { left: 1100, top: 80, right: 1180, bottom: 104, width: 80, height: 24 });
    document.body.append(source, target);

    flyToLegend({ sourceEl: source, label: 'Mate 80' });
    expect(document.querySelector('[data-testid="fly-to-legend-ghost"]')).not.toBeNull();

    dismissLegendToast();
    expect(cancelSpy).toHaveBeenCalledWith(77);
    expect(document.querySelector('[data-testid="fly-to-legend-ghost"]')).toBeNull();

    window.history.replaceState(null, '', '/?cf=0&ys=0');
    expect(readUrlViewFlagDefault('cf')).toBe(false);
    expect(readUrlViewFlagDefault('ts')).toBe(true);
    expect(readUrlViewFlagDefault('ys')).toBe(false);
    expect(consumeUrlViewFlagOverrides()).toEqual({ cfFalse: true, tsFalse: false, ysFalse: true });
    // 同一 URL 不重复消费，重置回 / 后恢复
    expect(consumeUrlViewFlagOverrides()).toBeNull();
    window.history.replaceState(null, '', '/');
    expect(consumeUrlViewFlagOverrides()).toBeNull();
  });
});
