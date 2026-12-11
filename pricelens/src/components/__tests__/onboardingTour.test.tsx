// ============================================================
// 首次登录交互引导（OnboardingTour）+ 右上角「使用引导」重触发按钮回归测试（2026-12-11）
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: vi.fn(() => ({ setOption: vi.fn(), resize: vi.fn(), clear: vi.fn(), dispose: vi.fn() })),
}));
vi.mock('echarts/charts', () => ({ BarChart: {}, LineChart: {}, ScatterChart: {} }));
vi.mock('echarts/components', () => ({
  GridComponent: {},
  TooltipComponent: {},
  LegendComponent: {},
  MarkAreaComponent: {},
  MarkLineComponent: {},
  MarkPointComponent: {},
  DataZoomComponent: {},
  BrushComponent: {},
  VisualMapComponent: {},
}));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }));

if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverStub;

const makeStorage = (): Storage => {
  const mem = new Map<string, string>();
  return {
    get length(): number {
      return mem.size;
    },
    clear: () => mem.clear(),
    getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
    key: (i: number) => [...mem.keys()][i] ?? null,
    removeItem: (k: string) => {
      mem.delete(k);
    },
    setItem: (k: string, v: string) => {
      mem.set(k, String(v));
    },
  };
};
Object.defineProperty(window, 'localStorage', { configurable: true, value: makeStorage() });
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: window.localStorage });

import App from '../../App';
import { startAuthSession } from '../../auth/session';
import { isOnboardingSeen, ONBOARDING_AUTO_DELAY_MS, resetOnboardingSeen } from '../OnboardingTour';

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
  resetOnboardingSeen();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('首次登录交互引导与页头「使用引导」按钮', () => {
  it('访客首次进入看板自动弹出 4 步引导，完成后写入已读不再复弹，点击右上角「使用引导」可随时重开', async () => {
    vi.useFakeTimers();
    startAuthSession(Date.now(), { user: '访客', role: 'viewer', mode: 'static', guest: true });
    render(<App /> as ReactElement);

    expect(screen.getByTestId('header-onboarding-btn').textContent).toContain('使用引导');
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();

    // 首次登录延迟到达后自动弹出 4 步导览
    act(() => {
      vi.advanceTimersByTime(ONBOARDING_AUTO_DELAY_MS + 50);
    });
    expect(screen.getByTestId('onboarding-tour')).toBeTruthy();
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('1 / 4');
    expect(screen.getByTestId('onboarding-title').textContent).toContain('先选国家与产品组');

    // 逐步前进到第 4 步并完成
    fireEvent.click(screen.getByTestId('onboarding-next'));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('2 / 4');
    fireEvent.click(screen.getByTestId('onboarding-prev'));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('1 / 4');
    fireEvent.click(screen.getByTestId('onboarding-next'));
    fireEvent.click(screen.getByTestId('onboarding-next'));
    fireEvent.click(screen.getByTestId('onboarding-next'));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('4 / 4');
    expect(screen.getByTestId('onboarding-next').textContent).toContain('开始使用');
    fireEvent.click(screen.getByTestId('onboarding-next'));

    expect(screen.queryByTestId('onboarding-tour')).toBeNull();
    expect(isOnboardingSeen('viewer')).toBe(true);

    // 重新挂载后不会再次自动弹出
    cleanup();
    render(<App /> as ReactElement);
    act(() => {
      vi.advanceTimersByTime(ONBOARDING_AUTO_DELAY_MS + 200);
    });
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();

    // 点击右上角「使用引导」随时重新触发，并支持 Esc 关闭
    fireEvent.click(screen.getByTestId('header-onboarding-btn'));
    expect(screen.getByTestId('onboarding-tour')).toBeTruthy();
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('1 / 4');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();
  });

  it('管理员首次进入展示 5 步导览（含数据管理发布隔离）；跳过后记录已读；切进数据管理页隐藏「使用引导」按钮', async () => {
    vi.useFakeTimers();
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
    render(<App /> as ReactElement);

    act(() => {
      vi.advanceTimersByTime(ONBOARDING_AUTO_DELAY_MS + 50);
    });
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('1 / 5');
    fireEvent.click(screen.getByTestId('onboarding-skip'));
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();
    expect(isOnboardingSeen('admin')).toBe(true);

    // 键盘切步测试（手动重开后用 ArrowRight / ArrowLeft）
    fireEvent.click(screen.getByTestId('header-onboarding-btn'));
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('2 / 5');
    fireEvent.keyDown(document, { key: 'ArrowLeft' });
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('1 / 5');
    fireEvent.click(screen.getByTestId('onboarding-close'));
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();

    vi.useRealTimers();
    // 切进数据管理台后，页头不再显示看板的「使用引导」按钮
    fireEvent.click(screen.getByTestId('header-admin'));
    await waitFor(() => expect(screen.queryByTestId('header-onboarding-btn')).toBeNull());
  });

  it('用户已先打开选品浮窗时，首次自动引导不抢占不打断', async () => {
    vi.useFakeTimers();
    startAuthSession(Date.now(), { user: '访客', role: 'viewer', mode: 'static', guest: true });
    render(<App /> as ReactElement);

    fireEvent.click(screen.getByTestId('product-picker-entry'));
    expect(screen.getByTestId('product-picker-dropdown')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(ONBOARDING_AUTO_DELAY_MS + 200);
    });
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();
  });
});
