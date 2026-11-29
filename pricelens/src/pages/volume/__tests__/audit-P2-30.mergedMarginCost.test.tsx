// ============================================================
// 2026-11-29 审计修复 P2-30：合并单图下我司明细卡的「当月成本 / 单台销毛 / 销毛率」恒为 —。
// 机理：marginCostOf 按月出成本点，返回数组与「该面板独立窗口的桶 id」逐位对齐，但条目
// 自己的 bucketId 被写成月 id（如 202611）。明细卡把条目的 bucketId 当键建 Map，再用共享
// 窗口的桶 id 去查——周粒度下是周 id，永远查不到（月粒度碰巧能查到，季粒度同样查不到）。
// 契约：按「条目所在的桶 id」（= 传给 marginCostOf 的那一组 id）建键，重排到共享窗口；
// 周 / 月 / 季三种粒度下合并态我司明细卡都出成本值，且与分离面板悬停卡是同一个成本点。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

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
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));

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

import App from '../../../App';
import { alignMarginCostsToWindow, type MarginCostPoint } from '../marginCost';

// ---------------- 纯函数层 ----------------
const pt = (monthId: string, cost: number): MarginCostPoint => ({
  bucketId: monthId, // marginCostOf 的既定形态：条目 bucketId = 月 id
  monthId,
  unitRevenue: cost * 1.5,
  unitCost: cost,
  unitMargin: cost * 0.5,
  marginRate: 0.5 / 1.5,
  simulated: true,
});
const WEEK_IDS = ['202640', '202641', '202642', '202643', '202644'];
const MONTH_OF = ['202609', '202610', '202610', '202610', '202611'];
/** 与 WEEK_IDS 逐位对齐的面板成本序列（中间一桶缺成本） */
const PANEL_POINTS: (MarginCostPoint | null)[] = MONTH_OF.map((m, i) => (i === 2 ? null : pt(m, 100 + i)));

describe('P2-30 · alignMarginCostsToWindow：面板成本序列重排到共享窗口', () => {
  it('周粒度、共享窗 = 面板窗：逐位一致', () => {
    expect(alignMarginCostsToWindow(PANEL_POINTS, WEEK_IDS, WEEK_IDS)).toEqual(PANEL_POINTS);
  });

  it('周粒度、面板独立窗 [0..2] / 共享窗 [2..4]：按桶 id 重排（修复前按月 id 建键，周 id 全查不到 → 全 null）', () => {
    const panelIds = WEEK_IDS.slice(0, 3);
    const panelPoints = PANEL_POINTS.slice(0, 3);
    const out = alignMarginCostsToWindow(panelPoints, panelIds, WEEK_IDS.slice(2));
    expect(out).toHaveLength(3);
    expect(out[0]).toBeNull(); // 202642：面板窗里这一桶本就缺成本
    expect(out.slice(1)).toEqual([null, null]); // 202643 / 202644 不在面板窗内 → 无成本
  });

  it('反方向：面板独立窗 [2..4] / 共享窗 [0..4]：落在面板窗内的桶取到同一个成本点', () => {
    const panelIds = WEEK_IDS.slice(2);
    const panelPoints = PANEL_POINTS.slice(2); // [null, pt(202610,103), pt(202611,104)]
    const out = alignMarginCostsToWindow(panelPoints, panelIds, WEEK_IDS);
    expect(out).toEqual([null, null, null, panelPoints[1], panelPoints[2]]);
    expect(out[3]).toBe(panelPoints[1]); // 同一个对象：与分离面板悬停卡同值
  });

  it('月 / 季粒度同样按桶 id 对齐', () => {
    const monthIds = ['202608', '202609', '202610'];
    const points: (MarginCostPoint | null)[] = [pt('202608', 90), null, pt('202610', 95)];
    expect(alignMarginCostsToWindow(points, monthIds, ['202609', '202610'])).toEqual([null, points[2]]);
    const quarterIds = ['2026Q2', '2026Q3', '2026Q4'];
    const qPoints: (MarginCostPoint | null)[] = [pt('202605', 80), pt('202608', 82), pt('202611', 84)];
    expect(alignMarginCostsToWindow(qPoints, quarterIds, ['2026Q3', '2026Q4'])).toEqual([qPoints[1], qPoints[2]]);
  });
});

// ---------------- 页面层：合并态我司明细卡 ----------------
const goGroupView = (): void => {
  fireEvent.click(screen.getByRole('button', { name: /^查看 .+ 所在组的 \d+ 款对比产品$/ }));
};
const openMore = (): void => {
  fireEvent.click(screen.getByRole('button', { name: '更多显示选项' }));
};
/** 明细卡里「当月成本」一格的文本（— 或 金额/台） */
const costCells = (): string[] =>
  Array.from(document.querySelectorAll('article.lpl-volume-detail')).map((card) => {
    const text = card.textContent ?? '';
    const at = text.indexOf('当月成本');
    return at < 0 ? '' : text.slice(at + 4).replace(/\/台.*$/, '').trim();
  });

beforeEach(() => {
  sessionStorage.clear();
  try {
    localStorage.clear();
  } catch {
    /* 受限环境 localStorage 不可用（FiltersProvider 自带 try/catch 兜底） */
  }
});
afterEach(cleanup);

describe('P2-30 · 页面层：合并单图下我司明细卡出成本值', () => {
  for (const granularity of ['week', 'month', 'quarter'] as const) {
    it(`${granularity} 粒度：至少一张明细卡的当月成本是金额而不是 —`, () => {
      window.history.replaceState(null, '', `/?p=volume&g=${granularity}`);
      render(<App />);
      goGroupView();
      openMore();
      fireEvent.click(screen.getByText('合并单图'));
      expect(screen.getByRole('img', { name: /合并量价对比图/ })).toBeTruthy();
      const cells = costCells();
      expect(cells.length).toBeGreaterThan(0);
      expect(cells.some((cell) => /^\d/.test(cell.replace(/^[^\d]+/, '')))).toBe(true);
    });
  }
});
