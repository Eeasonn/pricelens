// ============================================================
// 2026-12-08 全站「显示不下 / 裁剪」系统性治理回归测试：
// ① 产品组列表 ConfigChip 去 104px 截断上限、列表容器不锁 contain: inline-size；
// ② 趋势图悬停浮卡（tip-main）：配置拆为次行 [data-testid="tip-row-config"]、
//    offer 占全卡宽（tip-offer-block）、border-box + 视口最大宽兜底、未悬停滚动同步刷新 rect 缓存；
// ③ 价差与明细宽表：产品列 2 行折行、配置列随内容动态算宽 + 两行分列、基准下拉放宽至 480px；
// ④ 品牌摆位悬停卡：10 位本币价动态列宽 + 2 行配置展示；
// ⑤ 按产品四列 cascadeFrameOf 为长版本标签（如 titanium）自动加宽。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import Chart from '../Chart';
import PlacementPanel from '../PlacementPanel';
import TrendTables from '../TrendTables';
import type { PlacementPanelModel } from '../columnsModel';
import type { DetailBucket, TableGroup } from '../tableModel';
import { waitForGeom } from './chartTestUtils';
import type { OfferInfo, Series, SeriesPoint } from '../../../dataModel/types';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersActions } from '../../../state/filtersTypes';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import ProductPickerFlyout from '../../../components/ProductPicker/ProductPickerModal';
import { buildProductTree, type BrandNode } from '../../../components/ProductCascader/tree';
import { cascadeFrameOf } from '../../../components/ProductPicker/ProductCascade';
import { dimProduct } from '../../../data';
import type { PlacementItem } from '../columnsModel';

vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));

class ResizeObserverStub {
  cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(el: Element): void {
    setTimeout(() => this.cb([{ target: el, contentRect: { width: 900 } } as ResizeObserverEntry], this as unknown as ResizeObserver), 0);
  }
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/?p=dashboard');
});

const OFFER: OfferInfo = {
  discount: { kind: 'discount', promoName: '平台促销', headline: '3家门店有货 / 2小时送达', detail: '3家门店有货 / 2小时送达', endDate: '2026-12-31', remainingDays: 20 },
  installment: { kind: 'installment', promoName: '分期', headline: '每月9748卢布起', detail: '每月9748卢布起', endDate: '2026-12-31', remainingDays: 20 },
};

const mkPoint = (idx: number, price: number | null, rrp: number | null, offer: OfferInfo | null = null): SeriesPoint => ({
  bucketId: `20263${idx}`,
  xLabel: `07-${15 + idx}`,
  anchorDate: `2026-07-${15 + idx}`,
  rrp,
  price,
  missing: price == null,
  offer,
  url: 'https://shop.example/item',
  shopName: 'DNS',
  channelName: 'DNS',
});

describe('2026-12-08 显示不下治理回归', () => {
  it('Chart 悬停浮卡：配置拆到次行、offer 全卡宽、border-box 防溢出，且未悬停先滚动也刷新 rect 缓存', async () => {
    const tabletRow = dimProduct.find((p) => p.industry === 'tablet' && p.romram.includes('柔光屏'))!;
    const series: Series[] = [
      {
        key: `${tabletRow.model_id}__${tabletRow.romram.replace(/\s+/g, '')}`,
        isOwn: tabletRow.brand === 'HUAWEI',
        brand: tabletRow.brand,
        label: `${tabletRow.brand} ${tabletRow.model_name} ${tabletRow.romram}`,
        skuIds: [tabletRow.sku_id],
        color: '#c7000b',
        points: [mkPoint(1, 1271, 1271, OFFER), mkPoint(2, 1252, 1271, OFFER)],
        platform: null,
        channelBadge: null,
      },
    ];
    let rectCalls = 0;
    const origRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const r = origRect.call(this);
      if (this.getAttribute('style')?.includes('width: 100%')) {
        rectCalls += 1;
        return { ...r, left: rectCalls > 2 ? 420 : 120, top: 80, width: 395, height: 320, right: (rectCalls > 2 ? 420 : 120) + 395, bottom: 400 } as DOMRect;
      }
      return r;
    });

    const { container } = render(
      <Chart
        series={series}
        granularity="week"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        gridLeft={120}
        gridTop={36}
        showXLabels
        tipMode="wow"
        nameZoneWidth={110}
        enableOffer
        offersOn
        crosshairIdx={1}
        crosshairY={140}
      /> as ReactElement,
    );
    await waitForGeom(container);

    // 浮卡配置拆到次行、主行不再重复配置 + tip-main border-box + 视口最大宽兜底
    const cfgLine = screen.getByTestId('tip-row-config');
    expect(cfgLine.textContent?.trim()).toBe(tabletRow.romram);
    const titleSpan = cfgLine.previousElementSibling as HTMLElement;
    expect(titleSpan.textContent).not.toContain(tabletRow.romram);
    const tipMain = screen.getByTestId('tip-main');
    expect(tipMain.style.boxSizing).toBe('border-box');
    expect(tipMain.style.maxWidth).toBe('calc(100vw - 16px)');

    // offer 附行放全卡宽（paddingRight: 2px）且外包不透竖线块
    const offerBlock = screen.getByTestId('tip-offer-block');
    expect(offerBlock.style.zIndex).toBe('1');
    const offerRows = screen.getAllByTestId('tip-offer-row');
    expect(offerRows[0].style.paddingRight).toBe('2px');

    // 未悬停状态下先触发 scroll：也应刷新 rectCacheRef（via requestAnimationFrame）
    const beforeCalls = rectCalls;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    fireEvent.scroll(window);
    expect(rectCalls).toBeGreaterThan(beforeCalls);
  });

  it('PlacementPanel 摆位悬停卡：10 位千万本币价（如 VND 15,490,000）动态扩宽且配置换行呈现', () => {
    const item: PlacementItem = {
      selKey: 'k-tablet',
      seriesKey: 'own-tablet__12+512',
      brand: 'HUAWEI',
      isOwn: true,
      label: { brand: 'Huawei', model: 'MatePad Pro 2025 13.2\'', config: '12+512GB / 柔光屏' },
      price: 15490000,
      rrp: 16990000,
      change: -0.025,
      missing: false,
      lastPriced: null,
      y: 80,
      yLabel: 'VND 15,490,000',
    };
    const model: PlacementPanelModel = { key: 'brand|HUAWEI', items: [item], missing: [] };
    render(
      <PlacementPanel
        label="Huawei"
        panel={model}
        plotHeight={320}
        plotTop={36}
        endBucket="202648"
        granularity="week"
        currency="local"
        hiddenKeys={new Set()}
      />,
    );
    const box = screen.getByTestId('placement-box');
    fireEvent.mouseEnter(box);
    const tip = screen.getByTestId('placement-tip');
    expect(tip.style.width).toBe('max-content');
    expect(tip.style.maxWidth).toContain('440px');
    expect(tip.style.maxWidth).toContain('100vw');
    // 10 位数字（15,490,000）触发动态算宽 > 旧定宽 56px / 64px
    const numCells = Array.from(tip.querySelectorAll('.tnum'));
    const rrpHeader = numCells.find((el) => el.textContent === 'RRP') as HTMLElement;
    expect(parseInt(rrpHeader.style.width, 10)).toBeGreaterThan(64);
    expect(tip.textContent).toContain('12+512GB / 柔光屏');
  });

  it('TrendTables 宽表：产品名允许 2 行折行、配置列随长配置动态拓宽 >84px、基准下拉支持 480px', () => {
    const tablet: Series = {
      key: 'own-huawei-matepad-pro-max-13-2__12+512gb',
      isOwn: true,
      brand: 'HUAWEI',
      label: 'Huawei MatePad Pro Max 13.2\' 12+512GB / 柔光屏',
      skuIds: ['s-tab'],
      color: '#c7000b',
      points: [mkPoint(1, 1200, 1400), mkPoint(2, 1180, 1400)],
    };
    const cmp: Series = {
      key: 'cmp-samsung-galaxy-tab-s11-ultra-14-6__12+256gb',
      isOwn: false,
      brand: 'SAMSUNG',
      label: 'Samsung Galaxy Tab S11 Ultra 14.6\' 12+256GB',
      skuIds: ['s-sam'],
      color: '#0000cc',
      points: [mkPoint(1, 1300, 1500), mkPoint(2, 1290, 1500)],
    };
    const buckets: DetailBucket[] = tablet.points.map((p) => ({ id: p.bucketId, xLabel: p.xLabel, anchorDate: p.anchorDate }));
    const groups: TableGroup[] = [{ id: 'g1', mainKey: tablet.key, series: [tablet, cmp] }];
    render(<TrendTables groups={groups} buckets={buckets} currency="usd" granularity="week" baselineEditable onBaselineChange={() => {}} />);

    const prodNames = screen.getAllByTestId('detail-prod-name');
    expect(prodNames[0].style.whiteSpace).toBe('normal');
    expect(prodNames[0].style.webkitLineClamp).toBe('2');

    const confCells = screen.getAllByTestId('detail-conf-cell');
    expect(confCells[0].style.flexDirection).toBe('column');
    const gridWrap = screen.getByRole('table');
    const colWidths = gridWrap.style.gridTemplateColumns.split(' ').map((s) => parseInt(s, 10));
    expect(colWidths[1]).toBeGreaterThan(84);

    const selectEl = screen.getByTestId('detail-baseline').querySelector('.ant-select') as HTMLElement;
    expect(selectEl.style.maxWidth).toBe('min(480px, 100%)');
  });

  it('ProductCascade cascadeFrameOf 与 GroupCardList ConfigChip：去 104px/36px 死锁，平板与穿戴不截断', () => {
    const wearableTree = buildProductTree('wearable', 'RU');
    const tabletTree = buildProductTree('tablet', 'RU');
    const shortTree: BrandNode[] = wearableTree.map((b) => ({
      ...b,
      series: b.series.map((s) => ({
        ...s,
        models: s.models.map((m) => ({
          ...m,
          romrams: m.romrams.map((r) => ({
            ...r,
            romram: '42mm',
            colors: r.colors.map((c) => ({ ...c, color: '—' })),
            selectableColors: [],
          })),
        })),
      })),
    }));
    // 2026-12-10 扁平化后材质与网络制式拼入最后一层配置（无独立次级配置），第 4 列宽应随完整配置名自适应拉宽
    expect(cascadeFrameOf(wearableTree, 'usd').romram).toBeGreaterThan(cascadeFrameOf(shortTree, 'usd').romram);

    // 列表模式下不锁 contain: inline-size，ConfigChip 按钮不再限制 104px / flexShrink 1000
    window.history.replaceState(null, '', '/?p=dashboard&c=RU&i=tablet');
    let actions: FiltersActions | null = null;
    function Probe(): null {
      actions = useFilters().actions;
      return null;
    }
    render(
      <FiltersProvider>
        <SlotUiProvider>
          <Probe />
          <ProductPickerFlyout open onOpenChange={() => {}}>
            <button type="button">trigger</button>
          </ProductPickerFlyout>
        </SlotUiProvider>
      </FiltersProvider>,
    );
    const pickTab = tabletTree.flatMap((b) => b.series).flatMap((s) => s.models).find((m) => m.romrams.some((r) => r.romram.includes('柔光屏')));
    if (pickTab && actions) {
      const rom = pickTab.romrams.find((r) => r.romram.includes('柔光屏'))!;
      (actions as FiltersActions).setMains([{ id: 't1', main: { modelId: pickTab.modelId, romram: rom.romram, skuIds: [rom.colors[0].skuId] }, compares: [], auto: false }]);
    }
    const listRoot = screen.getByTestId('group-card-list');
    expect(listRoot.style.contain).not.toBe('inline-size');
    const flyout = screen.getByTestId('product-picker-dropdown');
    // 2026-12-10 Eason：放宽列表态最小宽（560px）与上限（760px / 100vw − 48），不再过度收窄
    expect(flyout.style.maxWidth).toContain('760px');
    expect(flyout.style.maxWidth).toContain('100vw');
    const cfgBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-label^="更换配置："]'));
    for (const btn of cfgBtns) {
      expect(btn.style.maxWidth).not.toBe('104px');
      expect(btn.style.flexShrink).toBe('0');
    }
  });
});
