import { describe, expect, it } from 'vitest';
import { buildSmoothPriceSegments, type SmoothPricePathPoint } from '../smoothPricePaths';

const point = (x: number, y: number | null, missing = false): SmoothPricePathPoint => ({ x, y, missing });

const startSlope = (segment: ReturnType<typeof buildSmoothPriceSegments>[number]): number =>
  (segment.c1.y - segment.p0.y) / (segment.c1.x - segment.p0.x);
const endSlope = (segment: ReturnType<typeof buildSmoothPriceSegments>[number]): number =>
  (segment.p1.y - segment.c2.y) / (segment.p1.x - segment.c2.x);

describe('buildSmoothPriceSegments（共享控制点的完整价格轨迹）', () => {
  it('缺采段是一条完整曲线，不按缺采周增加水平锚点', () => {
    const segments = buildSmoothPriceSegments([
      point(0, 100),
      point(10, null, true),
      point(20, null, true),
      point(30, null, true),
      point(40, 120),
    ]);
    expect(segments).toHaveLength(1);
    expect(segments[0].from).toBe(0);
    expect(segments[0].to).toBe(4);
    expect(segments[0].bridge).toBe(true);
    expect(segments[0].d.match(/C /g)).toHaveLength(1);
  });

  it('实线到虚线再到实线：每个接头共享同一切线', () => {
    const segments = buildSmoothPriceSegments([
      point(0, 100),
      point(10, 110),
      point(20, null, true),
      point(30, null, true),
      point(40, 115),
      point(50, 120),
    ]);
    expect(segments.map((s) => [s.from, s.to, s.bridge])).toEqual([
      [0, 1, false],
      [1, 4, true],
      [4, 5, false],
    ]);
    expect(endSlope(segments[0])).toBeCloseTo(startSlope(segments[1]), 10);
    expect(endSlope(segments[1])).toBeCloseTo(startSlope(segments[2]), 10);
  });

  it('局部极值两侧共享零切线，不形成尖角', () => {
    const segments = buildSmoothPriceSegments([
      point(0, 100),
      point(10, 110),
      point(20, null, true),
      point(30, 105),
      point(40, 115),
    ]);
    expect(endSlope(segments[0])).toBeCloseTo(0, 10);
    expect(startSlope(segments[1])).toBeCloseTo(0, 10);
    expect(endSlope(segments[1])).toBeCloseTo(0, 10);
    expect(startSlope(segments[2])).toBeCloseTo(0, 10);
  });

  it('非缺采的空值或隔离点仍切断轨迹，不用虚线跨过', () => {
    const segments = buildSmoothPriceSegments([
      point(0, 100),
      point(10, null, false),
      point(20, 120),
    ]);
    expect(segments).toEqual([]);
  });
});

// ---------------- 缺周沿用（2026-11-28 Eason）：只缺一周的中间缺口按上一周价格画平 ----------------
describe('buildSmoothPriceSegments · 缺周沿用（carry）', () => {
  const ys = (s: ReturnType<typeof buildSmoothPriceSegments>[number]): number[] => [s.p0.y, s.c1.y, s.c2.y, s.p1.y];

  it('单周缺口被沿用锚点填平：两段都实线（不是桥），前一段是严格水平直线', () => {
    const segments = buildSmoothPriceSegments(
      [point(0, 100), point(10, 90), point(20, null, true), point(30, 120), point(40, 130)],
      { carry: new Set([2]) },
    );
    expect(segments.map((s) => [s.from, s.to, s.bridge, s.carried])).toEqual([
      [0, 1, false, false],
      [1, 2, false, true],
      [2, 3, false, true],
      [3, 4, false, false],
    ]);
    // 沿用周 (i=2) 的锚点 y = 上一周真实价 90；i1→i2 段四个点同高 = 水平直线
    expect(segments[1].p1.y).toBe(90);
    expect(ys(segments[1])).toEqual([90, 90, 90, 90]);
    // 起点切线归零：到上一周真实点的进段在末端走平（不是斜插进沿用段）
    expect(endSlope(segments[0])).toBeCloseTo(0, 10);
  });

  it('不开沿用（空集 / 不传）：同一缺口仍是一条虚线桥，不产生沿用段', () => {
    const pts = [point(0, 100), point(10, 90), point(20, null, true), point(30, 120), point(40, 130)];
    for (const segments of [buildSmoothPriceSegments(pts), buildSmoothPriceSegments(pts, { carry: new Set() })]) {
      expect(segments.map((s) => [s.from, s.to, s.bridge, s.carried])).toEqual([
        [0, 1, false, false],
        [1, 3, true, false],
        [3, 4, false, false],
      ]);
    }
  });

  it('沿用下标不在紧邻的有值点之后（前一周也缺 / 链已断）→ 不插锚点，照旧虚线桥或断开', () => {
    // i=2 被要求沿用，但 i=1 也缺采 → i2 之前没有可沿用的锚点
    const bridged = buildSmoothPriceSegments(
      [point(0, 100), point(10, null, true), point(20, null, true), point(30, 120)],
      { carry: new Set([2]) },
    );
    expect(bridged.map((s) => [s.from, s.to, s.bridge])).toEqual([[0, 3, true]]);
    // 非缺采空值切断链：切断之后的沿用要求无效
    expect(buildSmoothPriceSegments([point(0, 100), point(10, null, false), point(20, null, true), point(30, 120)], { carry: new Set([2]) })).toEqual([]);
  });

  it('连续两周缺口即使都点名也不沿用（口径层只点名单周缺口；路径层前一周无锚点可用）', () => {
    const segments = buildSmoothPriceSegments(
      [point(0, 100), point(10, null, true), point(20, null, true), point(30, 120)],
      { carry: new Set([1, 2]) },
    );
    // i1 紧跟真实点 i0 → 沿用；i2 紧跟的是沿用锚点而非真实点 → 不沿用，i1→i3 仍是虚线桥
    expect(segments.map((s) => [s.from, s.to, s.bridge, s.carried])).toEqual([
      [0, 1, false, true],
      [1, 3, true, false],
    ]);
  });
});
