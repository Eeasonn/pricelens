// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import PlacementPanel, { placementAriaOf } from '../PlacementPanel';
import { PLACEMENT_COLUMNS_GRID, placementGridOf } from '../ColumnsView';
import {
  PLACEMENT_EXACT_BOX_H,
  PLACEMENT_EXACT_GAP,
  layoutPlacementExact,
  placementExactPlotHeightOf,
  placementModelOf,
  type PlacementPanelInput,
} from '../columnsModel';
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

describe('摆位图增强（最多 5 列网格 / 只读禁对标 / 纯折后价定位）', () => {
  it('5 列紧凑网格上限与响应式列数推导', () => {
    expect(PLACEMENT_COLUMNS_GRID).toBe(5);
    expect(placementGridOf(1)).toBe(1);
    expect(placementGridOf(5)).toBe(5);
    expect(placementGridOf(6)).toBe(5);
    expect(placementGridOf(9)).toBe(5);
  });

  it('placementModelOf：恒取折后价定位且轴域不受更高 RRP 扩撑；保留 rrp / altRrp 供明细与参考使用，不输出 rrpY', () => {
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
    const m = placementModelOf(panels, '202648', 'usd', {
      plotHeight: 300,
    });
    expect(m.domain).not.toBeNull();
    expect(m.domain!.min).toBeLessThanOrEqual(1000);
    expect(m.domain!.max).toBeGreaterThanOrEqual(1020);
    expect(m.domain!.max).toBeLessThan(1200);
    const hwItem = m.panels[0].items[0];
    expect(hwItem.price).toBe(1000);
    expect(hwItem.rrp).toBe(1300);
    expect(hwItem.altRrp).toBe(1300 * 90);
    expect('rrpY' in hwItem).toBe(false);
  });

  it('PlacementPanel：不渲染 RRP 参照哑铃线；取消基准对标、单击仅锁定比价线', () => {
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
      { plotHeight: 320 },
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
        hiddenKeys={new Set()}
        hoverKey={null}
        onNeedHeight={() => {}}
        domain={model.domain}
        industry="phone"
        showTiers
        compact
      />,
    );

    expect(screen.queryByTestId('placement-rrp-dumbbell')).toBeNull();
    expect(screen.queryByTestId('placement-ref-line')).toBeNull();
    expect(screen.queryByTestId('placement-peer-delta')).toBeNull();
    expect(screen.queryByTestId('placement-ghost-shift')).toBeNull();
    expect(screen.queryByTestId('placement-shift-badge')).toBeNull();
    expect(screen.queryByTestId('split-axis-ref-pill')).toBeNull();

    const boxes = screen.getAllByTestId('placement-box');
    expect(boxes).toHaveLength(2);
    expect(boxes[0].tagName).not.toBe('BUTTON');
    expect(boxes[0].style.cursor).toBe('pointer');
    expect(boxes[0].getAttribute('title')).toBeNull();

    // H3：悬停不弹遮挡邻列的浮窗，也不降暗同伴；点击仅锁定聚焦（零「已锁定」字样），不隐藏/不设基准
    fireEvent.mouseEnter(boxes[0]);
    expect(screen.queryByTestId('placement-tip')).toBeNull();
    expect(screen.queryByTestId('placement-hide-btn')).toBeNull();
    expect(screen.queryByTestId('placement-focus-trend')).toBeNull();
    expect(boxes[1].style.opacity).toBe('1');

    fireEvent.click(boxes[0]);
    expect(screen.getAllByTestId('placement-box')).toHaveLength(2);
    expect(boxes[0].getAttribute('data-locked')).toBe('true');
    expect(screen.getByTestId('placement-panel').textContent).not.toContain('已锁定');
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
    expect(priceLine.textContent).toBe('$641 / 56 990 ₽');
    // 2026-12-14 列表双币同行 xx / xx（字号差距 ≤ 1px），主价与副币处于同一行内 flex 容器
    expect(priceLine.style.fontWeight).toBe('600');
    const priceRow = screen.getByTestId('placement-price-row');
    expect(priceRow.style.display).toBe('inline-flex');
    const primarySpan = screen.getByTestId('placement-primary-price');
    const altSpan = screen.getByTestId('placement-alt-price');
    expect(primarySpan.parentElement).toBe(priceRow);
    expect(altSpan.parentElement).toBe(priceRow);
    expect(primarySpan.textContent).toBe('$641');
    expect(altSpan.textContent).toBe('56 990 ₽');
    const primaryFontSize = parseFloat(priceLine.style.fontSize);
    const altFontSize = parseFloat(altSpan.style.fontSize);
    expect(Math.abs(primaryFontSize - altFontSize)).toBeLessThanOrEqual(1);

    // 2026-12-12：摆位卡悬停不再弹遮挡邻列的浮窗
    fireEvent.mouseEnter(screen.getByTestId('placement-box'));
    expect(screen.queryByTestId('placement-tip')).toBeNull();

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
    // URL hf=1 无 hfw 时默认 4 周；hfw=4 还原 4；hfw=all 还原 null（全部）；plm=exact 还原 columns.placementMode='exact'
    window.history.replaceState(null, '', '/?c=RU&i=wearable&view=columns&lay=placement&hf=1');
    const hfDefaultOverrides = readUrlOverrides();
    expect(hfDefaultOverrides.filters.columns?.historyFallback).toBe(true);
    expect(hfDefaultOverrides.filters.columns?.historyFallbackWeeks).toBe(4);

    window.history.replaceState(null, '', '/?c=RU&i=wearable&view=columns&lay=placement&hf=1&hfw=all');
    const hfAllOverrides = readUrlOverrides();
    expect(hfAllOverrides.filters.columns?.historyFallback).toBe(true);
    expect(hfAllOverrides.filters.columns?.historyFallbackWeeks).toBeNull();

    window.history.replaceState(null, '', '/?c=RU&i=wearable&view=columns&lay=placement&hf=1&hfw=4&plm=exact');
    const hfOverrides = readUrlOverrides();
    expect(hfOverrides.filters.columns?.layout).toBe('placement');
    expect(hfOverrides.filters.columns?.historyFallback).toBe(true);
    expect(hfOverrides.filters.columns?.historyFallbackWeeks).toBe(4);
    expect(hfOverrides.filters.columns?.placementMode).toBe('exact');
    window.history.replaceState(null, '', '/');
  });

  it('A4-2 精确位置双轨求解器（layoutPlacementExact）：24 款密集机型左右交错零重叠且贴合纵轴', () => {
    // 模拟沙特 Samsung 24 款极端密集分布（$2,133 ~ $160）
    const prices = [
      2133, 1920, 1760, 1306, 1240, 1173, 1173, 960, 906, 800, 693, 613,
      533, 533, 453, 426, 413, 373, 373, 346, 253, 210, 173, 160,
    ];
    const plotH = placementExactPlotHeightOf(prices.length);
    expect(plotH).toBeGreaterThanOrEqual(1000);
    const items = prices.map((p) => ({ y: 24 + ((3000 - p) / 3000) * (plotH - 48) }));
    const nodes = layoutPlacementExact(items, plotH, PLACEMENT_EXACT_BOX_H, PLACEMENT_EXACT_GAP);
    expect(nodes).toHaveLength(prices.length);

    // 左右双轨均应有分配且同轨任意两卡中心距严格 ≥ boxH + gap - 0.01（零重叠）
    const lane0 = nodes.filter((n) => n.lane === 0).sort((a, b) => a.cy - b.cy);
    const lane1 = nodes.filter((n) => n.lane === 1).sort((a, b) => a.cy - b.cy);
    expect(lane0.length).toBeGreaterThanOrEqual(10);
    expect(lane1.length).toBeGreaterThanOrEqual(10);
    for (const lane of [lane0, lane1]) {
      for (let i = 1; i < lane.length; i++) {
        expect(lane[i].cy - lane[i - 1].cy).toBeGreaterThanOrEqual(PLACEMENT_EXACT_BOX_H + PLACEMENT_EXACT_GAP - 0.01);
      }
      expect(lane[0].cy).toBeGreaterThanOrEqual(PLACEMENT_EXACT_BOX_H / 2);
      expect(lane[lane.length - 1].cy).toBeLessThanOrEqual(plotH - PLACEMENT_EXACT_BOX_H / 2 + 1);
    }
    // 顶部孤立高价项（$2,133）几乎零漂移
    expect(Math.abs(nodes[0].cy - items[0].y)).toBeLessThan(1);
  });
});
