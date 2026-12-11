// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createCrosshairYBus } from '../crosshairYBus';
import { buildLabelPlan, buildGeom, offerLineItems } from '../chartModel';
import { computeYAxis, GRID, sliceSeriesWindow } from '../helpers';
import TrendTables from '../TrendTables';
import type { DetailBucket, TableGroup } from '../tableModel';
import type { Series, SeriesPoint } from '../../../dataModel/types';

vi.mock('../../../access/role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../access/role')>();
  return { ...actual, canAccessAdmin: () => false };
});

const mkPt = (id: string, price: number | null, rrp: number | null = price != null ? price + 100 : null): SeriesPoint => ({
  bucketId: id,
  xLabel: id.slice(-2),
  anchorDate: '2026-10-14',
  price,
  rrp,
  missing: price == null,
  offer: null,
  url: '',
  shopName: null,
  channelName: 'DNS',
});

const mkSeries = (key: string, prices: (number | null)[], ids = ['202641', '202642', '202643', '202644', '202645', '202646']): Series => ({
  key,
  isOwn: key.startsWith('own-'),
  brand: key.startsWith('own-') ? 'HUAWEI' : 'APPLE',
  label: key,
  skuIds: [`${key}__black`],
  color: key.startsWith('own-') ? '#c7000b' : '#1d1d1f',
  points: ids.map((id, i) => mkPt(id, prices[i] ?? null)),
});

function ensureStorage(name: 'localStorage' | 'sessionStorage'): Storage {
  const w = window as unknown as Record<string, Storage | undefined>;
  if (w[name] && typeof w[name]!.clear === 'function') return w[name]!;
  const mem = new Map<string, string>();
  const shim: Storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, String(v)),
    removeItem: (k) => void mem.delete(k),
    clear: () => void mem.clear(),
    key: (i) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  };
  Object.defineProperty(window, name, { value: shim, configurable: true, writable: true });
  Object.defineProperty(globalThis, name, { value: shim, configurable: true, writable: true });
  return shim;
}

beforeEach(() => {
  ensureStorage('localStorage').clear();
  ensureStorage('sessionStorage').clear();
});

afterEach(() => {
  cleanup();
});

describe('2026-12-12 全量整改回归：主图 / 同步 / 标价 / 明细表', () => {
  it('crosshairYBus 轻量发布订阅：零 React 重渲染，多订阅方同步并可注销', () => {
    const bus = createCrosshairYBus();
    const a = vi.fn();
    const b = vi.fn();
    const unA = bus.subscribe(a);
    const unB = bus.subscribe(b);

    bus.emit(128);
    expect(a).toHaveBeenLastCalledWith(128);
    expect(b).toHaveBeenLastCalledWith(128);

    // 相同像素不重复触发
    bus.emit(128);
    expect(a).toHaveBeenCalledTimes(1);

    unA();
    bus.emit(null);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenLastCalledWith(null);
    unB();
  });

  it('buildLabelPlan hideLatestOnDense 显式控制：多平台 3 线（false）保留末周标价，底部卡片密集 3 线（true）只留极值', () => {
    const series = [
      mkSeries('own-a__1', [800, 780, 760, 790, 810, 795]),
      mkSeries('cmp-b__1', [900, 920, 880, 910, 905, 895]),
      mkSeries('cmp-c__1', [700, 710, 690, 720, 715, 705]),
    ];
    const priceTypes = { discounted: true, rrp: false };
    const scale = computeYAxis({ series, priceTypes, sliderScale: 1 });
    const geom = buildGeom({ width: 520, totalH: 60 + scale.plotHeight + GRID.bottom, gridTop: 60, series, scale, currency: 'usd' })!;

    const withLatest = buildLabelPlan({
      geom,
      series,
      granularity: 'week',
      priceTypes,
      endpointMarks: new Map(),
      labelMode: 'compact',
      hideLatestOnDense: false,
    });
    const lastIdx = series[0].points.length - 1;
    const anyHasLast = (plan: typeof withLatest): boolean =>
      series.some((s) => plan.dy[s.key]?.[lastIdx] !== undefined);
    const totalShown = (plan: typeof withLatest): number =>
      series.reduce((acc, s) => acc + Object.keys(plan.dy[s.key] ?? {}).length, 0);
    expect(anyHasLast(withLatest)).toBe(true);

    const extremesOnly = buildLabelPlan({
      geom,
      series,
      granularity: 'week',
      priceTypes,
      endpointMarks: new Map(),
      labelMode: 'compact',
      hideLatestOnDense: true,
    });
    expect(anyHasLast(extremesOnly)).toBe(false);
    expect(totalShown(extremesOnly)).toBeGreaterThan(0);
  });

  it('sliceSeriesWindow 正确切片并计算窗口外 1–2 桶续接标记 edgeStart / edgeEnd', () => {
    const s = mkSeries('own-x__1', [100, 110, 120, 130, 140, 150]);
    const mid = sliceSeriesWindow([s], 2, 4);
    expect(mid).toHaveLength(1);
    expect(mid[0].points.map((p) => p.bucketId)).toEqual(['202643', '202644', '202645']);
    expect(mid[0].edgeStart).toBe(true);
    expect(mid[0].edgeEnd).toBe(true);

    const head = sliceSeriesWindow([s], 0, 2);
    expect(head[0].edgeStart).toBe(false);
    expect(head[0].edgeEnd).toBe(true);
  });

  it('offerLineItems 过滤空分期与空促销权益，仅输出真实文案行', () => {
    const items = offerLineItems({
      gift: { kind: 'gift', promoName: 'p', headline: '赠品', detail: '送保护壳', endDate: '2026-10-20', remainingDays: 3 },
      installment: { kind: 'installment', promoName: 'p', headline: '   ', detail: '   ', endDate: '2026-10-20', remainingDays: 3 },
      discount: { kind: 'discount', promoName: 'p', headline: '', detail: '', endDate: '2026-10-20', remainingDays: 3 },
    });
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('gift');
    expect(items[0].label).toBe('是否绑赠');
  });

  it('TrendTables 合并视图跨不同面板时间窗按 bucketId 合并同一产品的各周价格不丢数', () => {
    const sharedWinA = mkSeries('cmp-shared__1', [500, 510], ['202641', '202642']);
    const sharedWinB = mkSeries('cmp-shared__1', [520, 530], ['202643', '202644']);
    const ownOnly = mkSeries('own-only__1', [480, 490], ['202641', '202642']);

    const bA: DetailBucket[] = [
      { id: '202641', xLabel: '10-07', anchorDate: '2026-10-07' },
      { id: '202642', xLabel: '10-14', anchorDate: '2026-10-14' },
    ];
    const bB: DetailBucket[] = [
      { id: '202643', xLabel: '10-21', anchorDate: '2026-10-21' },
      { id: '202644', xLabel: '10-28', anchorDate: '2026-10-28' },
    ];
    const groups: TableGroup[] = [
      { id: 'g1', label: '组1', mainKey: ownOnly.key, series: [ownOnly, sharedWinA], buckets: bA },
      { id: 'g2', label: '组2', mainKey: sharedWinB.key, series: [sharedWinB], buckets: bB },
    ];

    render(
      <TrendTables
        groups={groups}
        buckets={[...bA, ...bB]}
        currency="usd"
        granularity="week"
        title="价格明细"
      />,
    );

    const toggle = screen.getByTestId('detail-layout-toggle');
    fireEvent.click(within(toggle).getByText('合并视图'));

    const table = screen.getByRole('table');
    const text = table.textContent ?? '';
    expect(text).toContain('500');
    expect(text).toContain('510');
    expect(text).toContain('520');
    expect(text).toContain('530');
  });

  it('TrendTables 合并视图同桶合并保留已有非空折后价与新增非空 RRP（互不覆盖）', () => {
    const sWithPriceOnly: Series = {
      ...mkSeries('cmp-mix__1', [500], ['202641']),
      points: [mkPt('202641', 500, null)],
    };
    const sWithRrpOnly: Series = {
      ...mkSeries('cmp-mix__1', [null], ['202641']),
      points: [mkPt('202641', null, 650)],
    };
    const b1: DetailBucket[] = [{ id: '202641', xLabel: '10-07', anchorDate: '2026-10-07' }];
    render(
      <TrendTables
        groups={[
          { id: 'g1', label: '组1', mainKey: sWithPriceOnly.key, series: [sWithPriceOnly], buckets: b1 },
          { id: 'g2', label: '组2', mainKey: sWithRrpOnly.key, series: [sWithRrpOnly], buckets: b1 },
        ]}
        buckets={b1}
        currency="usd"
        granularity="week"
        title="价格明细"
      />,
    );
    const toggle = screen.getByTestId('detail-layout-toggle');
    fireEvent.click(within(toggle).getByText('合并视图'));
    const text = screen.getByRole('table').textContent ?? '';
    expect(text).toContain('500');
    expect(text).toContain('650');
  });
});
