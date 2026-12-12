// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import PlacementPanel, { placementAriaOf } from '../PlacementPanel';
import { PLACEMENT_COLUMNS_GRID, placementGridOf } from '../ColumnsView';
import { placementModelOf, type PlacementPanelInput } from '../columnsModel';
import * as fx from '../../../state/fx';
import { readUrlOverrides } from '../../../state/urlSync';
import type { Series } from '../../../dataModel/types';
import type { ProductSelection } from '../../../state/filtersTypes';

const mkSeries = (
  key: string,
  isOwn: boolean,
  brand: string,
  label: string,
  color: string,
  vals: Array<{ b: string; p: number; rrp?: number; pLocal?: number; rrpLocal?: number }>,
): Series => ({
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
    priceUsd: v.p,
    priceLocal: v.pLocal ?? v.p * 90,
    rrpUsd: v.rrp ?? v.p + 150,
    rrpLocal: v.rrpLocal ?? (v.rrp ?? v.p + 150) * 90,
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

  it('摆位图双币模式（xx / xx）：摆位卡与悬停卡同时展示美金与本币，本币即为 USD 时不重复，URL dc=1 可还原', () => {
    fx.setLocalCurrencyByCountry('RU');
    const hwSel = mkSel('hw-mate-80', '16+512GB');
    const model = placementModelOf(
      [
        {
          key: 'group',
          sels: [hwSel],
          series: [
            mkSeries('hw-mate-80__16+512GB', true, 'HUAWEI', 'Mate 80 16+512GB', '#c7000b', [
              { b: '202648', p: 641, rrp: 720, pLocal: 56990, rrpLocal: 64990 },
            ]),
          ],
        },
      ],
      '202648',
      'usd',
      { plotHeight: 300 },
    );
    const pm = model.panels[0];
    expect(pm.items[0].altPrice).toBe(56990);
    expect(pm.items[0].altYLabel).toBe('56 990 ₽');
    expect(placementAriaOf('Huawei', '2026W48', pm, undefined, true)).toContain('$641 / 56 990 ₽');

    const { rerender } = render(
      <PlacementPanel
        label="Huawei"
        panel={pm}
        plotHeight={model.plotHeight}
        plotTop={24}
        endBucket="202648"
        granularity="week"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        hiddenKeys={new Set()}
        hoverKey={null}
        onNeedHeight={() => {}}
        domain={model.domain}
        industry="phone"
        dualCurrency
      />,
    );
    const priceLine = screen.getByTestId('placement-line2');
    expect(priceLine.textContent).toContain('$641 / 56 990 ₽');
    // 美金与本币字号、字重与颜色完全统一（同一 span 继承 placement-line2 的 fontWeight: 600 与 ink 色，不再区分主弱色阶）
    expect(priceLine.style.fontWeight).toBe('600');
    const priceSpan = priceLine.firstElementChild as HTMLElement;
    expect(priceSpan.textContent).toBe('$641 / 56 990 ₽');
    expect(priceSpan.children).toHaveLength(0);

    fireEvent.mouseEnter(screen.getByTestId('placement-box'));
    const tip = screen.getByTestId('placement-tip');
    expect(tip.textContent).toContain('USD / RUB');
    expect(tip.textContent).toContain('641 / 56 990');
    expect(tip.textContent).toContain('720 / 64 990');

    // 本币本身为 USD 时不重复拼成 `$641 / $641`
    const ccySpy = vi.spyOn(fx, 'getLocalCurrency').mockReturnValue('USD');
    rerender(
      <PlacementPanel
        label="Huawei"
        panel={pm}
        plotHeight={model.plotHeight}
        plotTop={24}
        endBucket="202648"
        granularity="week"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        hiddenKeys={new Set()}
        hoverKey={null}
        onNeedHeight={() => {}}
        domain={model.domain}
        industry="phone"
        dualCurrency
      />,
    );
    expect(screen.getByTestId('placement-line2').textContent).toBe('$641');
    ccySpy.mockRestore();

    // URL dc=1 还原 columns.dualCurrency；默认不含 hf 时 historyFallback 为 undefined
    window.history.replaceState(null, '', '/?c=RU&i=wearable&view=columns&lay=placement&dc=1');
    const overrides = readUrlOverrides();
    expect(overrides.filters.columns?.layout).toBe('placement');
    expect(overrides.filters.columns?.dualCurrency).toBe(true);
    expect(overrides.filters.columns?.historyFallback).toBeUndefined();
    // URL hf=1 还原 columns.historyFallback
    window.history.replaceState(null, '', '/?c=RU&i=wearable&view=columns&lay=placement&hf=1');
    const hfOverrides = readUrlOverrides();
    expect(hfOverrides.filters.columns?.layout).toBe('placement');
    expect(hfOverrides.filters.columns?.historyFallback).toBe(true);
    window.history.replaceState(null, '', '/');
  });
});
