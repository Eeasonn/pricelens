// ============================================================
// 2026-12-04 审计修复 D-12 / D-13 · 国家总览页（?p=overview）的平台筛选与价格页同款纯下拉。
// 修复前总览页用的是 PlatformBox：「平台 → 渠道 → 卖家」三级级联浮层 +「全部店铺 · 最低价」
// +「回到自动」，筛选格标签「平台 / 店铺」——数据重构后一平台一渠道、没有店铺 / 卖家，
// 与 12-01「平台选择器 = 与国家同款的纯下拉，不要自动取价选项、什么都不写」的决定不一致。
// 挂载手法同 industryProductEntry.test（真实 <App /> + 真实数据，仅 mock echarts）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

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

import App from '../../App';
import { defaultPlatformOf } from '../../dataModel/aggregate';

const makeStorage = (): Storage => {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
};

const RU_PLATFORMS = ['DNS', 'M.Video', 'OZON'];
/** 真实 <App /> + 真实数据：单测 2~3s，整文件按 30s 上限计时 */
const itApp = (name: string, fn: () => void | Promise<void>): void => it(name, fn, 30000);
const persistedPlatform = (): unknown => (JSON.parse(window.localStorage.getItem('LPL3.filters') ?? '{}') as { platform?: unknown }).platform;
const openPlatformOptions = async (trigger: HTMLElement): Promise<HTMLElement[]> => {
  fireEvent.mouseDown(trigger.querySelector('.ant-select-selector') ?? trigger);
  return await screen.findAllByRole('option');
};

beforeEach(() => {
  window.history.replaceState(null, '', '/?p=overview');
  Object.defineProperty(window, 'localStorage', { value: makeStorage(), configurable: true, writable: true });
  Object.defineProperty(window, 'sessionStorage', { value: makeStorage(), configurable: true, writable: true });
});
afterEach(cleanup);

describe('D-12 / D-13 · 国家总览页的平台筛选', () => {
  itApp('是与价格页同款的纯下拉：筛选格叫「平台」，默认显示国家默认平台，选项只有平台名', async () => {
    render(<App />);
    const trigger = await screen.findByTestId('channel-scope-trigger');
    expect(trigger.textContent).toContain(defaultPlatformOf('RU'));
    // 修复前：标签「平台 / 店铺」，点开是三级级联
    expect(document.body.textContent).not.toMatch(/平台 \/ 店铺|渠道|卖家/);

    const options = await openPlatformOptions(trigger);
    expect(options.map((o) => o.textContent ?? '').sort()).toEqual([...RU_PLATFORMS].sort());
    // 纯下拉里没有「自动取价」「回到自动」「全部店铺 · 最低价」这些已退役的口径
    expect(screen.queryByRole('button', { name: '回到自动' })).toBeNull();
    expect(screen.queryByText(/全部店铺|自动取价|默认店铺/)).toBeNull();
    expect(screen.queryAllByRole('treeitem')).toHaveLength(0);
  });

  itApp('在总览页选平台 = 写全局口径（与价格页同一份 state.platform），选中项即时显示', async () => {
    render(<App />);
    const trigger = await screen.findByTestId('channel-scope-trigger');
    expect(persistedPlatform() ?? null).toBeNull(); // 默认不写 platform，引擎按国家默认平台取数

    const target = RU_PLATFORMS.find((p) => p !== defaultPlatformOf('RU'))!;
    fireEvent.click((await openPlatformOptions(trigger)).find((o) => o.textContent === target)!);
    await waitFor(() => expect(screen.getByTestId('channel-scope-trigger').textContent).toContain(target));
    expect(JSON.stringify(persistedPlatform())).toContain(target);
    expect(JSON.stringify(persistedPlatform())).not.toContain('shopIds\":[\"'); // 店铺级口径不再出现
  });
});
