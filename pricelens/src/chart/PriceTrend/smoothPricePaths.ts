export interface SmoothPricePathPoint {
  x: number;
  y: number | null;
  missing: boolean;
}

interface Point {
  x: number;
  y: number;
}

interface Anchor extends Point {
  sourceIndex: number;
  /** 「缺周沿用」锚点（2026-11-28 Eason）：该周缺采，按上一周价格画平——纯几何锚点，
   *  不是数据点（series.points 保持 price=null） */
  carried?: boolean;
}

export interface SmoothPricePathSegment {
  from: number;
  to: number;
  bridge: boolean;
  /** 段的一端落在沿用锚点上：缺口已被沿用值填平，按实线画，不再当缺采虚线桥 */
  carried: boolean;
  p0: Point;
  c1: Point;
  c2: Point;
  p1: Point;
  d: string;
}

export interface SmoothPricePathOptions {
  /** 「缺周沿用」：给出需要沿用上一周价格的桶下标集（口径见 helpers.carriedWeekIdxs） */
  carry?: ReadonlySet<number>;
}

const coordinate = (value: number): string => value.toFixed(3);

function chainSegments(anchors: Anchor[]): SmoothPricePathSegment[] {
  if (anchors.length < 2) return [];
  const dxs: number[] = [];
  const slopes: number[] = [];
  for (let i = 0; i < anchors.length - 1; i++) {
    const dx = anchors[i + 1].x - anchors[i].x;
    dxs.push(dx);
    const safeDx = Math.abs(dx) > 1e-6 ? dx : 1e-6;
    const slope = (anchors[i + 1].y - anchors[i].y) / safeDx;
    slopes.push(Number.isFinite(slope) ? slope : 0);
  }
  const tangents = new Array<number>(anchors.length);
  tangents[0] = Number.isFinite(slopes[0]) ? slopes[0] : 0;
  tangents[anchors.length - 1] = Number.isFinite(slopes[slopes.length - 1]) ? slopes[slopes.length - 1] : 0;
  for (let i = 1; i < anchors.length - 1; i++) {
    const before = slopes[i - 1];
    const after = slopes[i];
    if (!Number.isFinite(before) || !Number.isFinite(after) || before * after <= 0) {
      tangents[i] = 0;
    } else {
      const weight = dxs[i - 1] + dxs[i];
      const denom = (weight + dxs[i]) / before + (weight + dxs[i - 1]) / after;
      const t = denom !== 0 ? (3 * weight) / denom : 0;
      tangents[i] = Number.isFinite(t) ? t : 0;
    }
  }

  const segments: SmoothPricePathSegment[] = [];
  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    const dx = b.x - a.x;
    if (!(dx > 0)) continue;
    const t0 = Number.isFinite(tangents[i]) ? tangents[i] : 0;
    const t1 = Number.isFinite(tangents[i + 1]) ? tangents[i + 1] : 0;
    const c1 = { x: a.x + dx / 3, y: a.y + t0 * dx / 3 };
    const c2 = { x: b.x - dx / 3, y: b.y - t1 * dx / 3 };
    const d = `M ${coordinate(a.x)} ${coordinate(a.y)} C ${coordinate(c1.x)} ${coordinate(c1.y)} ${coordinate(c2.x)} ${coordinate(c2.y)} ${coordinate(b.x)} ${coordinate(b.y)}`;
    // 沿用段 = 紧邻两锚点之间、其中一端是沿用锚点。跨桶段（真正的缺采桥）永远按桥处理，
    // 即使它从沿用锚点出发——多点名的缺口不会被整段画成实线
    const adjacent = b.sourceIndex === a.sourceIndex + 1;
    const carried = adjacent && (a.carried === true || b.carried === true);
    segments.push({
      from: a.sourceIndex,
      to: b.sourceIndex,
      bridge: !adjacent,
      carried,
      p0: { x: a.x, y: a.y },
      c1,
      c2,
      p1: { x: b.x, y: b.y },
      d,
    });
  }
  return segments;
}

export function buildSmoothPriceSegments(
  points: readonly SmoothPricePathPoint[],
  options?: SmoothPricePathOptions,
): SmoothPricePathSegment[] {
  const carry = options?.carry;
  const chains: Anchor[][] = [];
  let anchors: Anchor[] = [];
  const flush = (): void => {
    if (anchors.length > 1) chains.push(anchors);
    anchors = [];
  };
  points.forEach((point, sourceIndex) => {
    if (point.y != null && Number.isFinite(point.y)) {
      anchors.push({ sourceIndex, x: point.x, y: point.y });
      return;
    }
    // 缺周沿用：只接在紧邻的上一「真实」有值点之后（沿用值 = 该点 y）；链已断开或上一点
    // 本身是沿用锚点（连续多周缺口）→ 不沿用
    const prev = anchors[anchors.length - 1];
    if (carry?.has(sourceIndex) && prev?.sourceIndex === sourceIndex - 1 && !prev.carried) {
      anchors.push({ sourceIndex, x: point.x, y: prev.y, carried: true });
      return;
    }
    if (!point.missing) flush();
  });
  flush();
  return chains.flatMap(chainSegments);
}
