import { createContext, useContext, useEffect, useLayoutEffect, useState } from 'react';
import { LoadingOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { dimTime } from '../../data';
import { getHistory, requestHistory, scheduleHistory, subscribeHistory } from '../../data/pagesHistory';
import type { DimTime, Granularity } from '../../dataModel/types';
import type { FiltersState } from '../../state/filtersTypes';
import { prefersReducedMotion } from '../../theme/motion';
import { color, fontSize, space } from '../../theme/tokens';
import { bucketDistance } from './columnsModel';
import type { DetailBucket, TableGroup } from './tableModel';

// An incomplete month/quarter is just as unavailable as a missing week.
export function lastIncompleteBucket(calendar: DimTime[], start: string, granularity: Granularity) {
  const field = granularity === 'week' ? 'week_id' : granularity === 'month' ? 'month_id' : 'quarter_id';
  let last = '';
  for (const row of calendar) {
    if (row.week_id < start && row[field] > last) last = row[field];
  }
  return last;
}

type Status = { last: string; failed: boolean } | null;
export const HistoryContext = createContext<Status>(null);

export function useHistoryStatus(
  state: FiltersState, view: { groups: TableGroup[]; buckets: DetailBucket[] }, placement: boolean,
): Status {
  // Batch with useConfigVersion, which the same install notifies. A synchronous
  // read here could reveal the previous (partial) table for one frame.
  const [history, setHistory] = useState(getHistory);
  useLayoutEffect(() => {
    const update = () => setHistory(getHistory());
    update();
    return subscribeHistory(update);
  }, []);
  const last = history ? lastIncompleteBucket(dimTime, history.start, state.granularity) : '';
  // The initial adaptive start is the beginning of the calendar until the
  // chart computes its actual tail. Use the rendered range in that case.
  const start = state.adaptive ? view.buckets[0]?.id : state.rangeStart;
  const beforeCutoff = (id?: string) => !!id && id <= last;
  const inView = view.groups.length
    ? view.groups.some(group => beforeCutoff(group.buckets?.[0]?.id ?? start))
    : beforeCutoff(start);
  const lookback = state.columns?.historyFallbackWeeks;
  const needsBackfill = placement && !!state.columns.historyFallback && !!last && (
    lookback === null || (bucketDistance(last, state.rangeEnd, state.granularity) ?? 0) <= (lookback ?? 4)
  );
  const pending = inView || needsBackfill;
  useEffect(() => {
    if (!history || history.failed) return;
    if (!pending) return scheduleHistory();
    if (!state.adaptive) {
      void requestHistory();
      return;
    }
    // An adaptive chart reports the full calendar once before applying its
    // default tail in a layout effect. Only promote a settled historical view.
    const timer = window.setTimeout(() => void requestHistory(), 0);
    return () => window.clearTimeout(timer);
  }, [history, pending, state.adaptive]);
  return pending && history ? { last, failed: history.failed } : null;
}

export function usePendingHistory(firstBucket?: string) {
  const status = useContext(HistoryContext);
  return status && firstBucket && firstBucket > status.last ? null : status;
}

// Keep the plot mounted at its measured size. The time track is a sibling,
// so a user can keep dragging, including back to the already loaded weeks.
export function HistoryPlaceholder({ height, failed, overPlot }: {
  height: number; failed: boolean; overPlot?: boolean;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        height, marginBottom: overPlot ? -height : undefined, flexShrink: 0,
        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: space.sm,
        background: color.canvas, color: color.body, fontSize: fontSize.bodySm,
      }}
    >
      {failed ? (
        <>
          历史价格加载失败
          <Button size="small" aria-label="重试加载历史价格" onClick={() => void requestHistory()}>重试</Button>
        </>
      ) : (
        <>
          {!prefersReducedMotion() && <LoadingOutlined aria-hidden="true" />}
          正在加载中…
        </>
      )}
    </div>
  );
}
