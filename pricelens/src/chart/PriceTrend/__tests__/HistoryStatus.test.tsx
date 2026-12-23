// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dimTime } from '../../../data';
import { getHistory, setPagesHistory } from '../../../data/pagesHistory';
import type { FiltersState } from '../../../state/filtersTypes';
import { HistoryPlaceholder, lastIncompleteBucket, useHistoryStatus } from '../HistoryStatus';
import SplitTimeTrack, { TRACK_LABELS } from '../SplitTimeTrack';
import type { DetailBucket } from '../tableModel';

const weeks = dimTime.slice(0, 12).map(r => r.week_id);
const start = weeks[4];

function Track() {
  const [range, setRange] = useState([4, 11]);
  const status = useHistoryStatus(
    { granularity: 'week', rangeStart: weeks[range[0]], adaptive: false } as FiltersState,
    { groups: [], buckets: [] }, false,
  );
  return <>
    {status ? <HistoryPlaceholder height={150} failed={status.failed} /> : <div>价格明细</div>}
    <SplitTimeTrack ids={weeks} lo={0} hi={11} s={range[0]} e={range[1]} granularity="week" labels={TRACK_LABELS.filter}
      onChange={(s, e) => setRange([s, e])} />
  </>;
}

afterEach(() => {
  cleanup();
  setPagesHistory();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('历史价格可用区间', () => {
  it('分界周所在的月和季度有前半段未下载时也需等待', () => {
    const calendar = [
      { ...dimTime[0], week_id: '202653', month_id: '202612', quarter_id: '2026Q4' },
      { ...dimTime[1], week_id: '202701', month_id: '202701', quarter_id: '2027Q1' },
      { ...dimTime[2], week_id: '202702', month_id: '202701', quarter_id: '2027Q1' },
    ];
    expect(lastIncompleteBucket(calendar, '202702', 'week')).toBe('202701');
    expect(lastIncompleteBucket(calendar, '202702', 'month')).toBe('202701');
    expect(lastIncompleteBucket(calendar, '202702', 'quarter')).toBe('2027Q1');
    expect(lastIncompleteBucket(calendar, '202701', 'quarter')).toBe('2026Q4');
  });

  it('左右连续拖动始终可用，回到近八周立即恢复，早段只读取一次', async () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 30));
    let resolve!: (install: () => void) => void;
    const load = vi.fn(() => new Promise<() => void>(done => { resolve = done; }));
    setPagesHistory({ start, load });
    render(<Track />);
    const slider = screen.getByRole('slider', { name: '最早时间' });
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.pointerDown(slider, { pointerId: 1, clientX: 80 });
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 60 });
    expect(screen.getByRole('status').textContent).toContain('正在加载中');
    expect(screen.queryByText('价格明细')).toBeNull();
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 80 });
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 0 });
    fireEvent.pointerUp(slider, { pointerId: 1, clientX: 0 });
    expect(slider.getAttribute('aria-valuenow')).toBe('0');
    await act(async () => resolve(vi.fn()));
    expect(screen.getByText('价格明细')).toBeTruthy();
    expect(slider.getAttribute('aria-valuenow')).toBe('0');
    expect(load).toHaveBeenCalledOnce();
  });

  it('首次布局暂时报告完整周历时，不提前发起前台历史请求', async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => () => {});
    setPagesHistory({ start, load });
    function Adaptive({ first }: { first: string }) {
      useHistoryStatus({ granularity: 'week', adaptive: true } as FiltersState,
        { groups: [], buckets: [{ id: first } as DetailBucket] }, false);
      return null;
    }
    const view = render(<Adaptive first={weeks[0]} />);
    view.rerender(<Adaptive first={start} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(load).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(load).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledWith(expect.anything(), false, true);
  });

  it('后台成功预读时无提示，之后平移到更早的价格直接显示', async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => () => {});
    setPagesHistory({ start, load });
    render(<Track />);
    expect(load).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(load).toHaveBeenCalledWith(expect.anything(), false, true);
    expect(getHistory()).toBeNull();
    fireEvent.keyDown(screen.getByRole('slider', { name: '平移时间范围' }), { key: 'ArrowLeft' });
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('价格明细')).toBeTruthy();
    expect(load).toHaveBeenCalledOnce();
  });
});
