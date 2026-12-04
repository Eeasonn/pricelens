import { bucketIdOfDate } from '../components/FilterBar/timeUtils';
import type { SeriesPoint } from './types';
import { hash01 } from './volume';

export interface MarginCostPoint {
  bucketId: string;
  monthId: string;
  unitRevenue: number;
  unitCost: number;
  unitMargin: number;
  marginRate: number;
  simulated: true;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function monthOf(point: SeriesPoint): string | null {
  if (!point.anchorDate) return null;
  // 'YYYY-MM-DD' 按本地日期构造（2026-12-04 审计 E-04）：new Date('YYYY-MM-DD') 按 UTC 零点解析，
  // UTC 以西的时区（拉美各国）落到前一天——周三 7 月 1 号被算进 6 月，销毛的月份归属随浏览器时区变
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(point.anchorDate);
  const date = ymd ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])) : new Date(point.anchorDate);
  if (Number.isNaN(date.getTime())) return null;
  return bucketIdOfDate(date, 'month');
}

export function marginCostOf(input: {
  modelId: string;
  romram: string;
  countryCode: string;
  points: readonly SeriesPoint[];
  bucketIds: readonly string[];
}): (MarginCostPoint | null)[] {
  const pricesByMonth = new Map<string, number[]>();
  const monthByBucket = new Map<string, string>();
  for (const point of input.points) {
    const monthId = monthOf(point);
    if (!monthId) continue;
    if (!monthByBucket.has(point.bucketId)) monthByBucket.set(point.bucketId, monthId);
    if (point.price != null && Number.isFinite(point.price) && point.price > 0) {
      const list = pricesByMonth.get(monthId) ?? [];
      list.push(point.price);
      pricesByMonth.set(monthId, list);
    }
  }

  const revenueByMonth = new Map<string, number>();
  for (const [monthId, prices] of pricesByMonth) {
    if (prices.length === 0) continue;
    const unitRevenue = prices.reduce((sum, price) => sum + price, 0) / prices.length;
    if (unitRevenue > 0) revenueByMonth.set(monthId, unitRevenue);
  }
  if (revenueByMonth.size === 0) return input.bucketIds.map(() => null);

  const reference = median([...revenueByMonth.values()]);
  const ratio = 0.68 + 0.08 * hash01(`${input.countryCode}|${input.modelId}|${input.romram}`);
  const baseCost = reference * ratio;
  const pointByMonth = new Map<string, MarginCostPoint>();
  [...revenueByMonth.keys()].sort().forEach((monthId, index) => {
    const unitRevenue = revenueByMonth.get(monthId) ?? 0;
    const unitCost = baseCost
      * (1 - Math.min(0.12, index * 0.006))
      * (0.98 + 0.04 * hash01(`${input.countryCode}|${input.modelId}|${input.romram}|${monthId}`));
    const unitMargin = unitRevenue - unitCost;
    pointByMonth.set(monthId, {
      bucketId: monthId,
      monthId,
      unitRevenue,
      unitCost,
      unitMargin,
      marginRate: unitMargin / unitRevenue,
      simulated: true,
    });
  });

  return input.bucketIds.map((bucketId) => {
    const monthId = monthByBucket.get(bucketId);
    if (!monthId) return null;
    return pointByMonth.get(monthId) ?? null;
  });
}

/** 把某面板的成本序列重排到另一组桶 id 上（2026-11-29 审计修复 P2-30）。
 *  marginCostOf 的返回值与传入的 bucketIds 逐位对齐，但条目自己的 bucketId 是月 id
 *  （如 202611）——不能拿它当键去和周 / 季桶 id 对账。这里按「条目所在的桶 id」
 *  （= 当时传给 marginCostOf 的那一组 id）建键，再按 targetIds 取值：
 *  返回与 targetIds 逐位对齐的数组，没有成本的桶 = null。 */
export function alignMarginCostsToWindow(
  points: readonly (MarginCostPoint | null)[],
  pointBucketIds: readonly string[],
  targetBucketIds: readonly string[],
): (MarginCostPoint | null)[] {
  const byBucket = new Map<string, MarginCostPoint>();
  points.forEach((point, i) => {
    const id = pointBucketIds[i];
    if (point != null && id != null) byBucket.set(id, point);
  });
  return targetBucketIds.map((id) => byBucket.get(id) ?? null);
}

export function marginCostAvailabilityOf(
  isOwn: boolean,
  points: readonly (MarginCostPoint | null)[],
): 'ready' | 'empty' {
  return isOwn && points.some((point) => point != null) ? 'ready' : 'empty';
}
