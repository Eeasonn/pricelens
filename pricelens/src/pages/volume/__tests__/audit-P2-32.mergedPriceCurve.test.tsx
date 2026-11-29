// ============================================================
// 2026-11-29 审计修复 P2-32：合并单图的价格平滑线有两处与分离面板主图不一致。
// ① 过冲：用的是 Catmull-Rom → 贝塞尔，急涨急跌处曲线会超出数据值域（1000…1800 后急跌
//    回 1000：线上冲到 1800 以上、下探到 1000 以下），读数被夸大。主图用的是单调三次平滑
//    （smoothPricePaths：局部极值处切线归零，曲线不超出相邻数据点的值域）。
// ② 缺采：跳过缺采点连成一条实线，缺口被实线连过；主图是分段 + 虚线桥。
// 契约：价格线 = 与主图同款的单调三次平滑，采样值域不超出数据值域；缺采两侧分段，缺口
// 用虚线（stroke-dasharray）；连续数据仍是每个产品恰好一条实线（既有契约不变）。
// ============================================================
// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import MergedCompareChart, { type MergedCompareProduct } from '../MergedCompareChart';
import type { SeriesPoint } from '../../../dataModel/types';

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 800 });
});
afterAll(() => {
  delete (HTMLElement.prototype as { clientWidth?: unknown }).clientWidth;
});

const IDS = Array.from({ length: 6 }, (_, i) => `2026${31 + i}`);
const pointsOf = (prices: Array<number | null>): SeriesPoint[] =>
  prices.map((price, i) => ({
    bucketId: IDS[i]!,
    xLabel: `W${31 + i}`,
    anchorDate: `2026-08-0${i + 1}`,
    rrp: null,
    price,
    missing: price == null,
    offer: null,
    url: '',
    shopName: null,
  })) as unknown as SeriesPoint[];
const product = (key: string, name: string, color: string, points: SeriesPoint[]): MergedCompareProduct => ({
  key,
  name,
  brand: 'HUAWEI',
  color,
  points,
  volumes: points.map(() => 100),
});
const renderChart = (products: MergedCompareProduct[]) =>
  render(
    <MergedCompareChart
      products={products}
      bucketIds={IDS}
      granularity="week"
      currency="usd"
      volumeAxisMax={200}
      formatVolume={(v) => v.toLocaleString('en-US')}
    />,
  );
const pricePaths = (container: HTMLElement, color: string): SVGPathElement[] =>
  Array.from(container.querySelectorAll(`path[stroke="${color}"][fill="none"]`)) as SVGPathElement[];

/** 把 path 的 d（M + 若干 C）解析成三次贝塞尔段，返回每段的四个控制点 */
const cubicSegmentsOf = (d: string): Array<[number, number, number, number, number, number, number, number]> => {
  const toks = d.match(/[MC]|-?\d+(?:\.\d+)?/g) ?? [];
  const segs: Array<[number, number, number, number, number, number, number, number]> = [];
  let cur: [number, number] | null = null;
  for (let i = 0; i < toks.length; ) {
    if (toks[i] === 'M') {
      cur = [Number(toks[i + 1]), Number(toks[i + 2])];
      i += 3;
    } else if (toks[i] === 'C' && cur) {
      segs.push([cur[0], cur[1], Number(toks[i + 1]), Number(toks[i + 2]), Number(toks[i + 3]), Number(toks[i + 4]), Number(toks[i + 5]), Number(toks[i + 6])]);
      cur = [Number(toks[i + 5]), Number(toks[i + 6])];
      i += 7;
    } else {
      throw new Error(`unexpected token ${toks[i]} in ${d}`);
    }
  }
  return segs;
};
/** 采样一条 path 的全部曲线点（像素 y）：每个 C 段取 41 个 t */
const sampledYs = (path: SVGPathElement): number[] => {
  const ys: number[] = [];
  for (const [x0, y0, x1, y1, x2, y2, x3, y3] of cubicSegmentsOf(path.getAttribute('d') ?? '')) {
    for (let k = 0; k <= 40; k += 1) {
      const t = k / 40;
      const u = 1 - t;
      ys.push(u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3);
      void x0; void x1; void x2; void x3;
    }
  }
  return ys;
};
/** 数据点在像素上的 y 范围（取 path 各段端点） */
const dataYRangeOf = (paths: SVGPathElement[]): [number, number] => {
  const endpointYs: number[] = [];
  for (const p of paths) {
    for (const [, y0, , , , , , y3] of cubicSegmentsOf(p.getAttribute('d') ?? '')) endpointYs.push(y0, y3);
  }
  return [Math.min(...endpointYs), Math.max(...endpointYs)];
};

afterEach(cleanup);

describe('P2-32 · 合并单图价格线：单调平滑，不超出数据值域', () => {
  it('合成形态 [1000, 1200, 1500, 1800, 1000]（急涨后急跌）：曲线采样 y 全部落在数据点 y 范围内', () => {
    const prices = [1000, 1200, 1500, 1800, 1000];
    const { container } = renderChart([product('p1', 'Mate 80', '#c7000b', pointsOf(prices))]);
    const paths = pricePaths(container, '#c7000b');
    expect(paths.length).toBe(1); // 连续数据：一个产品恰好一条实线（既有契约）
    const [yLo, yHi] = dataYRangeOf(paths);
    for (const y of sampledYs(paths[0]!)) {
      expect(y).toBeGreaterThanOrEqual(yLo - 0.5); // y 越小价格越高：不得高于数据最高价
      expect(y).toBeLessThanOrEqual(yHi + 0.5); // 不得低于数据最低价
    }
  });

  it('先跌后涨 [-] 同样不超出；端点处不过冲', () => {
    const prices = [1800, 1500, 1200, 1000, 1700, 1800];
    const { container } = renderChart([product('p1', 'Mate 80', '#c7000b', pointsOf(prices))]);
    const paths = pricePaths(container, '#c7000b');
    const [yLo, yHi] = dataYRangeOf(paths);
    for (const y of sampledYs(paths[0]!)) {
      expect(y).toBeGreaterThanOrEqual(yLo - 0.5);
      expect(y).toBeLessThanOrEqual(yHi + 0.5);
    }
  });
});

describe('P2-32 · 合并单图价格线：缺采两侧分段，缺口用虚线', () => {
  it('[700, 720, null, 710, 730, 700]：一条实线（缺口前 + 缺口后）+ 一条带 stroke-dasharray 的虚线桥', () => {
    const prices: Array<number | null> = [700, 720, null, 710, 730, 700];
    const { container } = renderChart([product('p1', 'Mate 80', '#c7000b', pointsOf(prices))]);
    const paths = pricePaths(container, '#c7000b');
    const dashed = paths.filter((p) => (p.getAttribute('stroke-dasharray') ?? '').trim() !== '');
    const solid = paths.filter((p) => (p.getAttribute('stroke-dasharray') ?? '').trim() === '');
    expect(dashed.length).toBe(1); // 虚线桥
    expect(solid.length).toBe(1); // 实线（缺口两侧合为一条，中间断开）
    // 虚线桥连接的是缺采两侧的数据点：只有 1 段
    expect(cubicSegmentsOf(dashed[0]!.getAttribute('d') ?? '').length).toBe(1);
    // 实线不含跨缺采的段：两段连续（0→1）与（3→4）、（4→5）共 3 段
    expect(cubicSegmentsOf(solid[0]!.getAttribute('d') ?? '').length).toBe(3);
  });

  it('连续数据不带虚线（既有契约不变）', () => {
    const { container } = renderChart([product('p1', 'Mate 80', '#c7000b', pointsOf([700, 720, 690, 710, 730, 700]))]);
    const paths = pricePaths(container, '#c7000b');
    expect(paths.length).toBe(1);
    expect(paths[0]!.getAttribute('stroke-dasharray')).toBeFalsy();
    expect((paths[0]!.getAttribute('d') ?? '').includes('C')).toBe(true);
  });
});
