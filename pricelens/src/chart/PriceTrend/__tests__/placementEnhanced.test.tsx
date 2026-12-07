// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import PlacementPanel from '../PlacementPanel';
import SplitAxisColumn from '../SplitAxisColumn';
import { PLACEMENT_COLUMNS_GRID, placementGridOf } from '../ColumnsView';
import { placementModelOf, type PlacementPanelInput } from '../columnsModel';
import { computeYAxis } from '../helpers';
import type { Series } from '../../../dataModel/types';
import type { ProductSelection } from '../../../state/filtersTypes';

const mkSeries = (key: string, isOwn: boolean, brand: string, label: string, color: string, vals: Array<{ b: string; p: number; rrp?: number }>): Series => ({
  key,
  isOwn,
  brand,
  label,
  skuIds: [`${key}-sku`],
  color,
  platform: null,
  channelBadge: null,
  points: vals.map((v) => ({
    bucketId: v.b,
    xLabel: v.b,
    anchorDate: '2026-11-24',
    rrp: v.rrp ?? v.p + 150,
    price: v.p,
    missing: false,
    offer: null,
    url: '',
    shopName: null,
  })),
});

const mkSel = (modelId: string, config: string): ProductSelection => ({
  modelId,
  romram: config,
  skuIds: [`${modelId}__${config}`],
});

afterEach(() => {
  cleanup();
});

describe('摆位图增强（多列网格 / 锚定对标 / 双时点变化 / RRP 哑铃）', () => {
  it('6 列紧凑网格上限与响应式列数推导', () => {
    expect(PLACEMENT_COLUMNS_GRID).toBe(6);
    expect(placementGridOf(1)).toBe(1);
    expect(placementGridOf(5)).toBe(5);
    expect(placementGridOf(6)).toBe(6);
    expect(placementGridOf(9)).toBe(6);
  });

  it('placementModelOf：双时点 compareBucket + includeRrp 扩大共享域并输出 compareY / rrpY', () => {
    const hwSel = mkSel('hw-mate-80', '16+512GB');
    const apSel = mkSel('ap-ip-17', '12+256GB');
    const panels: PlacementPanelInput[] = [
      {
        key: 'hw',
        sels: [hwSel],
        series: [
          mkSeries('hw-mate-80__16+512GB', true, 'HUAWEI', 'Mate 80 16+512GB', '#c7000b', [
            { b: '202644', p: 1100, rrp: 1300 },
            { b: '202648', p: 1000, rrp: 1300 },
          ]),
        ],
      },
      {
        key: 'ap',
        sels: [apSel],
        series: [
          mkSeries('ap-ip-17__12+256GB', false, 'APPLE', 'iPhone 17 12+256GB', '#1d1d1f', [
            { b: '202644', p: 1050, rrp: 1200 },
            { b: '202648', p: 1020, rrp: 1200 },
          ]),
        ],
      },
    ];
    const mNoRrp = placementModelOf(panels, '202648', 'usd', {
      plotHeight: 300,
      compareBucket: '202644',
      includeRrp: false,
    });
    const m = placementModelOf(panels, '202648', 'usd', {
      plotHeight: 300,
      compareBucket: '202644',
      includeRrp: true,
    });
    expect(m.domain).not.toBeNull();
    expect(m.domain!.min).toBeLessThanOrEqual(1000);
    expect(m.domain!.max).toBeGreaterThanOrEqual(1300);
    expect(m.domain!.max).toBeGreaterThan(mNoRrp.domain!.max);
    const hwItem = m.panels[0].items[0];
    expect(hwItem.comparePrice).toBe(1100);
    expect(hwItem.compareY).not.toBeNull();
    expect(hwItem.compareDeltaPct).toBeCloseTo((1000 - 1100) / 1100, 6);
    expect(hwItem.rrpY).not.toBeNull();
  });

  it('PlacementPanel：点击锚定对标线 + 同档差值徽标 + 双时点位移 + 悬停显隐/切趋势 + 轴基准价签', () => {
    const hwSel = mkSel('hw-mate-80', '16+512GB');
    const apSel = mkSel('ap-ip-17', '12+256GB');
    const model = placementModelOf(
      [
        {
          key: 'group',
          sels: [hwSel, apSel],
          series: [
            mkSeries('hw-mate-80__16+512GB', true, 'HUAWEI', 'Mate 80 16+512GB', '#c7000b', [
              { b: '202644', p: 1100, rrp: 1300 },
              { b: '202648', p: 1000, rrp: 1300 },
            ]),
            mkSeries('ap-ip-17__12+256GB', false, 'APPLE', 'iPhone 17 12+256GB', '#1d1d1f', [
              { b: '202644', p: 1030, rrp: 1180 },
              { b: '202648', p: 1030, rrp: 1180 },
            ]),
          ],
        },
      ],
      '202648',
      'usd',
      { plotHeight: 320, compareBucket: '202644', includeRrp: true },
    );

    const onPin = vi.fn();
    const onToggleHidden = vi.fn();
    const onFocusTrend = vi.fn();
    const pm = model.panels[0];
    const hw = pm.items.find((it) => it.isOwn)!;

    render(
      <PlacementPanel
        label="Huawei + Apple"
        panel={pm}
        plotHeight={model.plotHeight}
        plotTop={24}
        endBucket="202648"
        granularity="week"
        currency="usd"
        priceTypes={{ discounted: true, rrp: true }}
        hiddenKeys={new Set()}
        hoverKey={null}
        onToggleHidden={onToggleHidden}
        onNeedHeight={() => {}}
        domain={model.domain}
        industry="phone"
        showTiers
        showRrpDumbbell
        perUsd={1}
        refBenchmark={{
          price: hw.price!,
          seriesKey: hw.seriesKey!,
          label: 'Mate 80',
          pinned: true,
          y: hw.y!,
        }}
        onPinBenchmark={onPin}
        onFocusTrend={onFocusTrend}
        compact
      />,
    );

    expect(screen.getByTestId('placement-ref-line')).toBeTruthy();
    expect(screen.getAllByTestId('placement-rrp-dumbbell').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByTestId('placement-ghost-shift').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('placement-shift-badge').textContent).toContain('9.1%');
    // iPhone 17 ($1,030) is within ±5% / ±$50 of pinned Huawei ($1,000) -> same-band delta pill appears
    expect(screen.getByTestId('placement-peer-delta').textContent).toBe('+3%');

    // Clicking box triggers pin instead of hiding
    const boxes = screen.getAllByTestId('placement-box');
    fireEvent.click(boxes[0]);
    expect(onPin).toHaveBeenCalledTimes(1);
    expect(onToggleHidden).not.toHaveBeenCalled();

    // Hover reveal action buttons still allow explicit hide / focus-trend without paddingRight reflow
    fireEvent.mouseEnter(boxes[0]);
    expect(screen.getAllByTestId('placement-line1')[0].style.paddingRight).toBe('');
    fireEvent.click(screen.getAllByTestId('placement-hide-btn')[0]);
    expect(onToggleHidden).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByTestId('placement-focus-trend')[0]);
    expect(onFocusTrend).toHaveBeenCalledTimes(1);

    // SplitAxisColumn renders live benchmark ref pill on Y axis
    const yScale = computeYAxis({
      series: [
        mkSeries('axis', true, 'HUAWEI', 'Mate 80', '#c7000b', [
          { b: '202648', p: 1000, rrp: 1300 },
        ]),
      ],
      priceTypes: { discounted: true, rrp: true },
      sliderScale: 1,
      allowBreak: false,
    });
    render(
      <SplitAxisColumn
        yScale={yScale}
        currency="usd"
        industry="phone"
        gridLeft={80}
        panelGridTop={24}
        tierValues={[1000, 1300]}
        refPriceMark={{ y: 120, text: '$1,000', pinned: true }}
      />,
    );
    expect(screen.getByTestId('split-axis-ref-pill').textContent).toContain('$1,000');
  });
});
