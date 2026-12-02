// ============================================================
// 2026-11-29 审计待核 10：名称带在分图 / 分列视图不封顶（只有代际封顶 120）。
// 带宽取「全部面板最长名」、上限 360，直接当面板左缘；三面板下面板宽度有限，buildGeom 的
// 「左缘 + 右缘 > 宽 − 48」守卫触发 → geom = null，整面板落「绘图区空间不足」空态。
// 契约：只在 buildGeom 因名称带过宽放不下时，按步长收窄本面板的名称带（最小保留绘图区
// NAME_ZONE_FIT_MIN_PLOT）重算，不再落空态；能正常渲染的场景带宽与几何逐位不变；
// 容器过窄 / 无数据 / 高度不足照旧空态（那不是名称带的锅）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));

let chartWidth = 900;
class ResizeObserverStub {
  cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(el: Element): void {
    setTimeout(() => this.cb([{ target: el, contentRect: { width: chartWidth } } as ResizeObserverEntry], this as unknown as ResizeObserver), 0);
  }
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

import Chart from '../Chart';
import { buildGeom, fitNameZoneGeom, NAME_ZONE_FIT_MIN_PLOT, NAME_ZONE_FIT_STEP } from '../chartModel';
import { GRID } from '../helpers';
import { waitForGeom } from './chartTestUtils';
import type { YScale } from '../helpers';
import type { Series } from '../../../dataModel/types';

const LONG_NAME = 'HUAWEI Watch 5 Pro 46mm Titanium Edition Black LTE 全球通 eSIM 版';
const seriesOf = (name: string): Series[] => [
  {
    key: 'OWN__12GB',
    isOwn: true,
    brand: 'HUAWEI',
    label: name,
    skuIds: ['sku-1'],
    color: '#c7000b',
    points: [1000, 990, 980, 970, 960].map((p, i) => ({
      bucketId: `2026${20 + i}`,
      xLabel: '05-06',
      anchorDate: '2026-05-06',
      rrp: p + 100,
      price: p,
      missing: false,
      offer: null,
      url: '',
      shopName: null,
    })),
    platform: null,
    channelBadge: null,
  },
];
const scale: YScale = { min: 0, max: 2000, interval: 500, plotHeight: 300 } as unknown as YScale;
const base = {
  totalH: 420,
  gridTop: 36,
  series: seriesOf(LONG_NAME),
  scale,
  currency: 'usd' as const,
};
const ZONE = 360; // 名称带上限（最长名顶格）

afterEach(() => {
  cleanup();
  chartWidth = 900;
});

describe('待核 10 · fitNameZoneGeom（纯函数）', () => {
  it('正常场景逐位不变：带宽与几何都等于 buildGeom 的直接结果', () => {
    for (const [width, zone, axis] of [[900, 200, 60], [1600, ZONE, 60], [700, ZONE, 0]] as const) {
      const direct = buildGeom({ ...base, width, gridLeft: axis + zone, gridRight: GRID.right });
      const fitted = fitNameZoneGeom({ ...base, width, gridLeft: axis + zone, gridRight: GRID.right, nameZoneWidth: zone });
      expect(direct, `w=${width}`).not.toBeNull();
      expect(fitted.geom).toEqual(direct);
      expect(fitted.nameZoneWidth).toBe(zone);
    }
  });

  it('机制坐实：面板宽 420、名称带 360（三面板 + 最长名）→ buildGeom 为 null（整面板空态）', () => {
    expect(buildGeom({ ...base, width: 420, gridLeft: ZONE, gridRight: GRID.right })).toBeNull();
  });

  it('放不下时按步长收窄名称带、保留 ≥ 96px 绘图区：420 → 带 296 / 绘图区 100', () => {
    const fitted = fitNameZoneGeom({ ...base, width: 420, gridLeft: ZONE, gridRight: GRID.right, nameZoneWidth: ZONE });
    expect(fitted.geom).not.toBeNull();
    const feasible = 420 - GRID.right - NAME_ZONE_FIT_MIN_PLOT;
    expect(fitted.nameZoneWidth).toBe(Math.floor(feasible / NAME_ZONE_FIT_STEP) * NAME_ZONE_FIT_STEP);
    expect(fitted.nameZoneWidth).toBe(296);
    expect(fitted.geom!.plotWidth).toBeGreaterThanOrEqual(NAME_ZONE_FIT_MIN_PLOT);
    expect(fitted.geom!.plotLeft).toBe(fitted.nameZoneWidth); // 左缘跟着收窄
  });

  it('1280 三面板（面板宽 ~370）同样可渲染；带更窄', () => {
    const fitted = fitNameZoneGeom({ ...base, width: 370, gridLeft: ZONE, gridRight: GRID.right, nameZoneWidth: ZONE });
    expect(fitted.geom).not.toBeNull();
    expect(fitted.geom!.plotWidth).toBeGreaterThanOrEqual(NAME_ZONE_FIT_MIN_PLOT);
    expect(fitted.nameZoneWidth).toBeLessThan(296);
  });

  it('带独立 Y 轴的面板（轴列 + 名称带）：只收名称带，轴列宽不动', () => {
    const axis = 64;
    const width = 420;
    // 轴 64 + 带 360 + 右缘 24 = 448 > 420 − 48：放不下
    expect(buildGeom({ ...base, width, gridLeft: axis + ZONE, gridRight: GRID.right })).toBeNull();
    const fitted = fitNameZoneGeom({ ...base, width, gridLeft: axis + ZONE, gridRight: GRID.right, nameZoneWidth: ZONE });
    expect(fitted.geom).not.toBeNull();
    expect(fitted.geom!.plotLeft - fitted.nameZoneWidth!).toBe(axis);
    expect(fitted.geom!.plotWidth).toBeGreaterThanOrEqual(NAME_ZONE_FIT_MIN_PLOT);
  });

  it('不是名称带的锅时不让位：容器过窄 / 无数据 / 高度不足 → 仍为 null，带宽原样', () => {
    const tooNarrow = fitNameZoneGeom({ ...base, width: 150, gridLeft: ZONE, gridRight: GRID.right, nameZoneWidth: ZONE });
    expect(tooNarrow).toEqual({ geom: null, nameZoneWidth: ZONE });
    const noData = fitNameZoneGeom({ ...base, width: 900, series: [{ ...seriesOf(LONG_NAME)[0]!, points: [] }], gridLeft: ZONE, gridRight: GRID.right, nameZoneWidth: ZONE });
    expect(noData.geom).toBeNull();
    expect(noData.nameZoneWidth).toBe(ZONE);
    const tooShort = fitNameZoneGeom({ ...base, width: 900, totalH: 100, gridLeft: ZONE, gridRight: GRID.right, nameZoneWidth: ZONE });
    expect(tooShort).toEqual({ geom: null, nameZoneWidth: ZONE });
  });

  it('收窄到 0 也留不出 96px 绘图区（面板宽 130 + 右缘）：仍为空态', () => {
    const fitted = fitNameZoneGeom({ ...base, width: 160, gridLeft: ZONE, gridRight: GRID.right, nameZoneWidth: ZONE });
    expect(fitted).toEqual({ geom: null, nameZoneWidth: ZONE });
  });

  it('没传名称带（nameZoneWidth 为空）：与 buildGeom 完全一致', () => {
    const direct = buildGeom({ ...base, width: 420, gridLeft: ZONE, gridRight: GRID.right });
    expect(fitNameZoneGeom({ ...base, width: 420, gridLeft: ZONE, gridRight: GRID.right })).toEqual({ geom: direct, nameZoneWidth: null });
  });
});

describe('待核 10 · Chart：三面板宽度下不再落「绘图区空间不足」空态', () => {
  const props = (zone: number) => ({
    series: seriesOf(LONG_NAME),
    granularity: 'week' as const,
    currency: 'usd' as const,
    priceTypes: { discounted: true, rrp: false },
    gridLeft: zone,
    gridTop: 36,
    showXLabels: true,
    tipMode: 'wow' as const,
    nameZoneWidth: zone,
    paneLabels: true,
    paneLabelLayout: 'head' as const,
  });

  it('面板宽 420 + 名称带 360：图正常渲染（名称药丸在、无空态文案）', async () => {
    chartWidth = 420;
    const { container } = render(<Chart {...props(ZONE)} /> as ReactElement);
    await waitForGeom(container);
    expect(screen.queryByText(/绘图区空间不足/)).toBeNull();
    // 名称药丸按收窄后的带宽折行显示全名（文字仍在、不截断）：首尾都在
    expect(container.textContent).toContain('Watch 5 Pro');
    expect(container.textContent).toContain('eSIM');
    // 绘图区 ≥ 96px：图上有价格线 svg
    expect(container.querySelector('svg')).toBeTruthy();
  });

  it('面板宽 160（收窄到 0 也放不下）：仍是空态文案', async () => {
    chartWidth = 160;
    const { container } = render(<Chart {...props(ZONE)} /> as ReactElement);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByText(/窗口较窄/)).toBeTruthy(); // 第六轮待办⑤：空态文案换成可行的两条路（全屏 / 看下表）
  });
});
