// ============================================================
// 首次登录交互式使用引导（OnboardingTour）+ 页头「使用引导」按钮回归测试（2026-12-11）
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=dashboard');
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('首次登录交互式使用引导与页头「使用引导」按钮', () => {
  it('访客首次进入不自动弹出，手动开启 4 步交互引导：第 1 步建立「1 产品组 = 1 张走势图」，用户亲自点击选品并应用自动推进到第 4 步', async () => {
    vi.useFakeTimers();
    startAuthSession(Date.now(), { user: '访客', role: 'viewer', mode: 'static', guest: true });
    render(<App /> as ReactElement);

    expect(screen.getByTestId('header-onboarding-btn').getAttribute('aria-label')).toContain('使用引导');
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();

    // Step 1：主动打开 4 步引导，直观示意图建立「1 个产品组 = 1 张走势图」
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();
    expect(screen.queryByRole('dialog', { name: '问题反馈' })).toBeNull();
    fireEvent.click(screen.getByTestId('header-onboarding-btn'));
    expect(screen.getByTestId('onboarding-tour')).toBeTruthy();
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('1 / 4');
    expect(screen.getByTestId('onboarding-title').textContent).toContain('1 个产品组 = 1 张走势图');
    const diagram = screen.getByTestId('onboarding-group-chart-diagram');
    expect(within(diagram).getAllByTestId('onboarding-mini-chart')).toHaveLength(2);

    // 用户亲自点击高亮的产品入口 → 选品浮窗打开且自动推进至 Step 2（展示实时 N 个产品组 ↔ N 张走势图）
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('2 / 4');
    expect(screen.getByTestId('product-picker-dropdown')).toBeTruthy();
    expect(screen.getByTestId('onboarding-live-correspondence').textContent).toMatch(/当前 \d+ 个产品组.*底下 \d+ 张走势图/);

    // 用户亲自点击「+ 添加产品组」→ 进入工作区且自动推进至 Step 3（导览期间独立对标气泡主动避让不叠弹）
    fireEvent.click(screen.getByRole('button', { name: '添加产品组' }));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('3 / 4');
    const cascade = screen.getByTestId('product-cascade');
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.queryByTestId('ws-auto-bench-guide')).toBeNull();

    // 用户在工作区勾选 1 款产品 → 实时进度切到②添加产品组 → 点击「添加产品组」回列表切到③应用生效
    const cascadeCheckboxes = within(cascade).getAllByRole('checkbox');
    fireEvent.click(cascadeCheckboxes[cascadeCheckboxes.length - 1]);
    expect(screen.getByTestId('onboarding-desc').textContent).toContain('已选中');
    fireEvent.click(screen.getByTestId('picker-apply'));
    expect(screen.getByTestId('onboarding-title').textContent).toContain('应用');

    // 点击「应用」→ 浮窗关闭、下方图表生效，自动推进至 Step 4 并提示「已生效」
    fireEvent.click(screen.getByRole('button', { name: '应用' }));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('4 / 4');
    expect(screen.getByTestId('onboarding-action-cue').textContent).toContain('已生效');
    expect(screen.getByTestId('onboarding-next').textContent).toContain('开始使用');

    // 点击「开始使用」完成
    fireEvent.click(screen.getByTestId('onboarding-next'));
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();

    // 重新挂载后不再自动弹出
    cleanup();
    render(<App /> as ReactElement);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();

    // 右上角「使用引导」随时重开，通过「下一步」代开浮窗后按 Esc 同步关闭导览与浮窗
    fireEvent.click(screen.getByTestId('header-onboarding-btn'));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('1 / 4');
    fireEvent.click(screen.getByTestId('onboarding-next'));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('2 / 4');
    expect(screen.getByTestId('product-picker-dropdown')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByTestId('product-picker-dropdown')).toBeNull();
  });

  it('管理员首次进入不打扰，手动开启 5 步导览（含数据管理发布隔离）；跳过后能够重开；切进数据管理页隐藏「使用引导」按钮', async () => {
    vi.useFakeTimers();
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'static' });
    render(<App /> as ReactElement);

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();
    expect(screen.queryByRole('dialog', { name: '问题反馈' })).toBeNull();
    fireEvent.click(screen.getByTestId('header-onboarding-btn'));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('1 / 5');
    fireEvent.click(screen.getByTestId('onboarding-skip'));
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();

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
      vi.advanceTimersByTime(3000);
    });
    expect(screen.queryByTestId('onboarding-tour')).toBeNull();

    // 用户此时手动点右上角「使用引导」：先自动收起已开的选品浮窗，确保第 1 步点击产品入口不会反向关掉浮窗
    fireEvent.click(screen.getByTestId('header-onboarding-btn'));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('1 / 4');
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByTestId('product-picker-dropdown')).toBeNull();
    fireEvent.click(screen.getByTestId('product-picker-entry'));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('2 / 4');
    expect(screen.getByTestId('product-picker-dropdown')).toBeTruthy();
  });

  it('普通看板引导跟随品牌与摆位，不向旧访客或多平台用户介绍合并单图', async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, '', '/?p=dashboard&view=columns&lay=placement');
    startAuthSession(Date.now(), { user: '访客 Pro', role: 'viewer', mode: 'static', guest: true, guestTier: 'pro' });
    render(<App /> as ReactElement);

    fireEvent.click(screen.getByTestId('header-onboarding-btn'));
    fireEvent.click(screen.getByTestId('onboarding-next'));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('2 / 4');
    expect(screen.getByTestId('onboarding-live-correspondence').textContent).toContain('底下按品牌生成价格摆位图');
    fireEvent.click(screen.getByTestId('onboarding-close'));

    cleanup();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/?p=dashboard&sub=platforms&view=merged');
    startAuthSession(Date.now(), { user: '访客 Pro', role: 'viewer', mode: 'static', guest: true, guestTier: 'pro' });
    render(<App /> as ReactElement);

    fireEvent.click(screen.getByTestId('header-onboarding-btn'));
    fireEvent.click(screen.getByTestId('onboarding-next'));
    expect(screen.getByTestId('onboarding-live-correspondence').textContent).not.toContain('合并走势图');

    // 推进到第 4 步（多平台对比子视图下兜底命中 [data-lpl-trend]）
    fireEvent.click(screen.getByTestId('onboarding-next'));
    fireEvent.click(screen.getByTestId('onboarding-next'));
    expect(screen.getByTestId('onboarding-step-count').textContent?.trim()).toBe('4 / 4');
    expect(document.querySelector('[data-lpl-trend]')).not.toBeNull();
    expect(screen.getByTestId('onboarding-desc').textContent).toContain('多平台对比');
    expect(screen.getByTestId('onboarding-desc').textContent).not.toContain('合并单图');
    fireEvent.click(screen.getByTestId('onboarding-close'));

    // 从摆位 URL 进入时，引导直接介绍当前所见视图。
    cleanup();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/?p=dashboard&view=columns&lay=placement');
    startAuthSession(Date.now(), { user: '访客', role: 'viewer', mode: 'static', guest: true, guestTier: 'normal' });
    render(<App /> as ReactElement);

    fireEvent.click(screen.getByTestId('header-onboarding-btn'));
    fireEvent.click(screen.getByTestId('onboarding-next'));
    expect(screen.getByTestId('onboarding-live-correspondence').textContent).toContain('底下按品牌生成价格摆位图');
    expect(screen.getByTestId('onboarding-desc').textContent).not.toContain('拆组');
    fireEvent.click(screen.getByTestId('onboarding-next'));
    fireEvent.click(screen.getByTestId('onboarding-next'));
    expect(screen.getByTestId('onboarding-desc').textContent).toContain('产品组 / 品牌组 / 价格摆位');
    expect(screen.getByTestId('onboarding-desc').textContent).not.toContain('合并单图');
  });
});
