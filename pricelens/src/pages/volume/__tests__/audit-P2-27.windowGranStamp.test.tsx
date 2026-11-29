// ============================================================
// 2026-11-29 审计修复 P2-27：量价页的共享查看窗口（volume.windowIds）没有粒度戳。
// 它存的是桶 id，只在写入时的粒度下有意义。价格页有 dashboard.windowIdsGran 自愈，量价页
// 没有——在价格页把粒度从周换成月、再回到量价页：存着的周 id 被月粒度按字符串序兜底
// 错读，量价页静默显示错误时间段。
// 契约：写入窗口时盖当前粒度戳（volume.windowIdsGran）；挂载时戳 ≠ 当前粒度（含「有窗口
// 却没有戳」的旧会话）→ 窗口复位为整个范围；戳一致则会话里的窗口保留；页内切粒度时窗口
// 按时间跨度换算成新桶并盖新戳（保持跨度，不被复位）。
// 组装照 volumeTimeSync.test.tsx（整 App + 会话视图态落 sessionStorage）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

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

class ResizeObserverStub {
  cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(el: Element): void {
    Object.defineProperty(el, 'clientWidth', { value: 1200, configurable: true });
    this.cb([{ contentRect: { width: 1200 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverStub;

// 本仓库 vitest jsdom 不带 localStorage：装内存桩，让「挂载前就已持久化的筛选状态」可测
// （FiltersProvider 把状态落在 localStorage 的 LPL3.filters；同 loginGate.test 手法）
if (!window.localStorage) {
  const mem = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      get length(): number {
        return mem.size;
      },
      key: (i: number): string | null => [...mem.keys()][i] ?? null,
      getItem: (k: string): string | null => mem.get(k) ?? null,
      setItem: (k: string, v: string): void => void mem.set(k, String(v)),
      removeItem: (k: string): void => void mem.delete(k),
      clear: (): void => mem.clear(),
    },
  });
}

import App from '../../../App';
import { convertWindowIds } from '../../../chart/PriceTrend/helpers';

afterEach(cleanup);

const viewStateRaw = (key: string): string | null => {
  try {
    return sessionStorage.getItem(`LPL3.view.${key}`) ?? null;
  } catch {
    return null;
  }
};
const preset = (key: string, value: unknown): void => {
  sessionStorage.setItem(`LPL3.view.${key}`, JSON.stringify(value));
};

/** 让「月粒度 + 固定范围」在挂载前就已经是持久化的筛选状态：先以 URL 覆写进一次应用
 *  （FiltersProvider 把任何状态变更落到 localStorage），再卸载。这样量价页挂载时粒度
 *  不发生页内切换——否则自适应尾窗重套会顺手复位窗口，测不到「过时窗口被错读」本身。 */
const persistMonthGranularity = (): void => {
  window.history.replaceState(null, '', '/?p=dashboard&g=month&rs=202605&re=202611');
  render(<App />);
  cleanup();
  const persisted = JSON.parse(localStorage.getItem('LPL3.filters') ?? '{}') as { granularity?: string; adaptive?: boolean };
  expect(persisted.granularity).toBe('month');
  expect(persisted.adaptive).toBe(false);
};

beforeEach(() => {
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch {
    /* 受限环境 localStorage 不可用（FiltersProvider 自带 try/catch 兜底） */
  }
});

describe('P2-27 · 量价页查看窗口的粒度戳', () => {
  it('会话里是周 id（202636–202643）、以月粒度挂载、没有戳（修复前写入的会话）→ 窗口复位为整个范围并盖戳', () => {
    persistMonthGranularity();
    preset('volume.windowIds', ['202636', '202643']);
    window.history.replaceState(null, '', '/?p=volume');
    render(<App />);
    expect(viewStateRaw('volume.windowIds')).toBe('null');
    expect(viewStateRaw('volume.windowIdsGran')).toBe('"month"');
  });

  it('戳 = 周、挂载粒度 = 月 → 同样复位', () => {
    persistMonthGranularity();
    preset('volume.windowIds', ['202636', '202643']);
    preset('volume.windowIdsGran', 'week');
    window.history.replaceState(null, '', '/?p=volume');
    render(<App />);
    expect(viewStateRaw('volume.windowIds')).toBe('null');
    expect(viewStateRaw('volume.windowIdsGran')).toBe('"month"');
  });

  it('戳与粒度一致（月 id + 月粒度 + 戳 month）→ 会话里的查看窗口保留', () => {
    persistMonthGranularity();
    preset('volume.windowIds', ['202608', '202610']);
    preset('volume.windowIdsGran', 'month');
    window.history.replaceState(null, '', '/?p=volume');
    render(<App />);
    expect(viewStateRaw('volume.windowIds')).toBe('["202608","202610"]');
    expect(viewStateRaw('volume.windowIdsGran')).toBe('"month"');
  });

  it('页内切粒度（周 → 月，固定范围）：窗口按时间跨度换算成月桶并盖新戳，不被复位', () => {
    preset('volume.windowIds', ['202640', '202643']);
    preset('volume.windowIdsGran', 'week');
    window.history.replaceState(null, '', '/?p=volume&g=week&rs=202636&re=202643');
    render(<App />);
    expect(viewStateRaw('volume.windowIds')).toBe('["202640","202643"]'); // 戳一致，挂载不动窗口

    const gran = screen.getByLabelText('时间粒度');
    fireEvent.click(within(gran).getByText('月'));

    expect(JSON.parse(viewStateRaw('volume.windowIds') ?? 'null')).toEqual(convertWindowIds(['202640', '202643'], 'week', 'month'));
    expect(viewStateRaw('volume.windowIdsGran')).toBe('"month"');
  });
});
