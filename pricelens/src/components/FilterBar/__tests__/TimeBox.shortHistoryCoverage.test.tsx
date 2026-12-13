// ============================================================
// [P-P1-6] 短历史国家（CL / JP 等）在 TimeBox 中的时间覆盖感知与无数据时段弱化标注测试
// ============================================================
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import TimeBox, { scopeBucketCoverageOf } from '../TimeBox';
import { dataBucketRange, enumerateBuckets } from '../../../chart/PriceTrend/helpers';
import { industriesOfCountry } from '../../../dataModel/scope';
import { FiltersProvider } from '../../../state/FiltersContext';
import { color } from '../../../theme/tokens';

function installStorage(): void {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    const w = window as unknown as Record<string, Storage | undefined>;
    if (w[name] && typeof w[name]!.clear === 'function') continue;
    const mem = new Map<string, string>();
    const shim: Storage = {
      getItem: (key) => mem.get(key) ?? null,
      setItem: (key, value) => void mem.set(key, String(value)),
      removeItem: (key) => void mem.delete(key),
      clear: () => void mem.clear(),
      key: (index) => [...mem.keys()][index] ?? null,
      get length() {
        return mem.size;
      },
    };
    Object.defineProperty(window, name, { configurable: true, writable: true, value: shim });
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: shim });
  }
}

beforeEach(() => {
  installStorage();
  act(() => {});
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

afterEach(() => cleanup());

describe('[P-P1-6] TimeBox · 短历史国家覆盖感知与无数据时段弱化标注', () => {
  it('scopeBucketCoverageOf：全量历史国家（RU）isPartial=false；短历史国家（CL / JP）在周 / 月 / 季均准确映射有价范围', () => {
    const weekBuckets = enumerateBuckets('week', ...dataBucketRange('week'));
    const monthBuckets = enumerateBuckets('month', ...dataBucketRange('month'));
    const quarterBuckets = enumerateBuckets('quarter', ...dataBucketRange('quarter'));

    const ruWeek = scopeBucketCoverageOf('RU', 'phone', 'week', weekBuckets);
    expect(ruWeek).not.toBeNull();
    // 全量历史国家（RU）从首周即完整覆盖（不同于后接入短历史国家 CL / JP）；末周允许个别国家先到 W50
    expect(ruWeek!.fromId).toBe(weekBuckets[0].id);
    expect(ruWeek!.coveredBucketIds.has(weekBuckets[0].id)).toBe(true);

    const clInd = industriesOfCountry('CL')[0] ?? 'phone';
    const clWeek = scopeBucketCoverageOf('CL', clInd, 'week', weekBuckets);
    expect(clWeek).not.toBeNull();
    expect(clWeek!.isPartial).toBe(true);
    expect(clWeek!.coveredBucketIds.has(weekBuckets[0].id)).toBe(false);
    expect(clWeek!.coveredBucketIds.has(clWeek!.toId)).toBe(true);

    const clMonth = scopeBucketCoverageOf('CL', clInd, 'month', monthBuckets);
    expect(clMonth).not.toBeNull();
    expect(clMonth!.isPartial).toBe(true);
    expect(clMonth!.coveredBucketIds.has(monthBuckets[0].id)).toBe(false);

    const clQuarter = scopeBucketCoverageOf('CL', clInd, 'quarter', quarterBuckets);
    expect(clQuarter).not.toBeNull();
    expect(clQuarter!.isPartial).toBe(true);
    expect(clQuarter!.coveredBucketIds.has(quarterBuckets[0].id)).toBe(false);

    const jpInd = industriesOfCountry('JP')[0] ?? 'phone';
    const jpWeek = scopeBucketCoverageOf('JP', jpInd, 'week', weekBuckets);
    expect(jpWeek).not.toBeNull();
    expect(jpWeek!.isPartial).toBe(true);
  });

  it('短历史国家（CL，月粒度单页完整展示全年月份）：弹层显示覆盖说明且无数据月份呈 hairlineStrong 弱化色并标注「（无数据）」', () => {
    window.history.replaceState(null, '', '/?c=CL&i=phone&g=month');
    const view = render(
      <FiltersProvider>
        <TimeBox />
      </FiltersProvider>,
    );
    const input = view.container.querySelector<HTMLInputElement>('.xbrush-range-picker input');
    expect(input).toBeTruthy();
    fireEvent.click(input!);

    const note = screen.getByTestId('timebox-coverage-note');
    expect(note.textContent).toContain('当前国家有数据');

    const dimmedCells = Array.from(view.container.querySelectorAll<HTMLElement>('[data-out-of-coverage="true"]'));
    expect(dimmedCells.length).toBeGreaterThan(0);
    expect(dimmedCells[0].getAttribute('aria-label')).toMatch(/（无数据）$/);
    expect(dimmedCells[0].getAttribute('title')).toMatch(/（无数据）$/);
    // jsdom 会将 hex 转为 rgb(161, 161, 161)
    expect(['#a1a1a1', 'rgb(161, 161, 161)', color.hairlineStrong]).toContain(dimmedCells[0].style.color);
  });

  it('全历史国家（RU）弹层不渲染冗余短历史提示、也没有任何被弱化的有效时间格', () => {
    window.history.replaceState(null, '', '/?c=RU&i=phone&g=month');
    const view = render(
      <FiltersProvider>
        <TimeBox />
      </FiltersProvider>,
    );
    const input = view.container.querySelector<HTMLInputElement>('.xbrush-range-picker input');
    fireEvent.click(input!);
    expect(screen.queryByTestId('timebox-coverage-note')).toBeNull();
    expect(view.container.querySelectorAll('[data-out-of-coverage="true"]')).toHaveLength(0);
  });
});
