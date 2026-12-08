// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import PlacementPanel from '../PlacementPanel';
import { PLACEMENT_COLUMNS_GRID, placementGridOf } from '../ColumnsView';
import { placementModelOf, type PlacementPanelInput } from '../columnsModel';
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

describe('摆位图增强（最多 5 列网格 / 只读禁对标 / RRP 哑铃）', () => {
  it('5 列紧凑网格上限与响应式列数推导', () => {
    expect(PLACEMENT_COLUMNS_GRID).toBe(5);
    expect(placementGridOf(1)).toBe(1);
    expect(placementGridOf(5)).toBe(5);
    expect(placementGridOf(6)).toBe(5);
    expect(placementGridOf(9)).toBe(5);
  });

  it('placementModelOf：includeRrp 扩大共享域并输出 rrpY（已移除双时点对比字段）', () => {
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
      includeRrp: false,
    });
    const m = placementModelOf(panels, '202648', 'usd', {
      plotHeight: 300,
      includeRrp: true,
    });
    expect(m.domain).not.toBeNull();
    expect(m.domain!.min).toBeLessThanOrEqual(1000);
    expect(m.domain!.max).toBeGreaterThanOrEqual(1300);
    expect(m.domain!.max).toBeGreaterThan(mNoRrp.domain!.max);
    const hwItem = m.panels[0].items[0];
    expect(hwItem.price).toBe(1000);
    expect(hwItem.rrpY).not.toBeNull();
  });

  it('PlacementPanel：保留 RRP 哑铃与悬停详情卡；取消基准对标、禁止点击', () => {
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
      { plotHeight: 320, includeRrp: true },
    );

    const pm = model.panels[0];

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
        onNeedHeight={() => {}}
        domain={model.domain}
        industry="phone"
        showTiers
        showRrpDumbbell
        compact
      />,
    );

    expect(screen.getAllByTestId('placement-rrp-dumbbell').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByTestId('placement-ref-line')).toBeNull();
    expect(screen.queryByTestId('placement-peer-delta')).toBeNull();
    expect(screen.queryByTestId('placement-ghost-shift')).toBeNull();
    expect(screen.queryByTestId('placement-shift-badge')).toBeNull();
    expect(screen.queryByTestId('split-axis-ref-pill')).toBeNull();

    const boxes = screen.getAllByTestId('placement-box');
    expect(boxes).toHaveLength(2);
    expect(boxes[0].tagName).not.toBe('BUTTON');
    expect(boxes[0].style.cursor).toBe('default');
    expect(boxes[0].getAttribute('title')).toBeNull();

    // 悬停仍正常显示价格详情浮卡，不出右上角操作浮囊，点击无任何隐藏/基准副作用
    fireEvent.mouseEnter(boxes[0]);
    expect(screen.getByTestId('placement-tip').textContent).toContain('2026W48');
    expect(screen.queryByTestId('placement-hide-btn')).toBeNull();
    expect(screen.queryByTestId('placement-focus-trend')).toBeNull();

    fireEvent.click(boxes[0]);
    expect(screen.getAllByTestId('placement-box')).toHaveLength(2);
    expect(screen.queryByTestId('placement-ref-line')).toBeNull();
    expect(screen.queryByTestId('placement-pin-bar')).toBeNull();
  });
});
