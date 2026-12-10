// ============================================================
// 2026-12-08：去掉独立促销点击弹窗（OfferPopover 退化为纯展示点标），
// 促销折扣 / 分期 / 组合权益全文直接随产品悬停浮窗（tip-main）完整换行展示，不再单行省略号截断。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import OfferPopover from '../OfferPopover';
import Chart from '../Chart';
import { waitForGeom } from './chartTestUtils';
import type { OfferInfo, Series } from '../../../dataModel/types';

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

const LONG_DISCOUNT = '另有89413卢布起共22个报价 / 另计约42985卢布关税';
const LONG_INSTALLMENT = '分期付款，每月12868卢布（最低月付，支持24期免息）';
const OFFER: OfferInfo = {
  discount: { kind: 'discount', promoName: '平台促销', headline: '另有89413卢布起共22个报价', detail: LONG_DISCOUNT, endDate: '2026-12-31', remainingDays: 20 },
  installment: { kind: 'installment', promoName: '平台促销', headline: '分期付款，每月12868卢布（低…', detail: LONG_INSTALLMENT, endDate: '2026-12-31', remainingDays: 20 },
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('OfferPopover 退场 + 权益直接完整呈现于产品小浮窗', () => {
  it('OfferPopover 仅渲染 pointer-events: none 纯展示圆标，悬停/点击均不打开独立促销弹窗', () => {
    render(<OfferPopover x={120} y={100} offer={OFFER} />);
    const badge = screen.getByTestId('offer-badge');
    expect(badge.style.pointerEvents).toBe('none');
    fireEvent.mouseEnter(badge);
    fireEvent.click(badge);
    expect(screen.queryByTestId('offer-popover')).toBeNull();
    expect(screen.queryByTestId('offer-hover-bubble')).toBeNull();
  });

  it('产品悬停浮窗展示权益全文并允许换行，不触发 nowrap/ellipsis 截断', async () => {
    const series: Series[] = [
      {
        key: 'CMP_HONOR__16+512',
        isOwn: false,
        brand: 'HONOR',
        label: 'Honor Magic V5 16+512GB',
        skuIds: ['sku-magic-v5'],
        color: '#0070f3',
        points: [
          {
            bucketId: '202632',
            xLabel: '08-05',
            anchorDate: '2026-08-05',
            rrp: 1800,
            price: 1600,
            missing: false,
            offer: OFFER,
            url: '',
            shopName: null,
          },
          {
            bucketId: '202633',
            xLabel: '08-12',
            anchorDate: '2026-08-12',
            rrp: 1800,
            price: 1610,
            missing: false,
            offer: null,
            url: '',
            shopName: null,
          },
        ],
        platform: null,
        channelBadge: null,
      },
    ];
    const { container } = render(
      <Chart
        series={series}
        granularity="week"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        gridLeft={60}
        gridTop={36}
        showXLabels
        tipMode="wow"
        nameZoneWidth={120}
        enableOffer
        offersOn
        crosshairIdx={0}
        crosshairY={120}
      /> as ReactElement,
    );
    await waitForGeom(container);
    const offerTexts = screen.getAllByTestId('tip-offer-text');
    expect(offerTexts.map((el) => el.textContent)).toEqual([LONG_INSTALLMENT, LONG_DISCOUNT]);
    for (const el of offerTexts) {
      expect(el.style.whiteSpace).toBe('normal');
      expect(el.style.textOverflow).not.toBe('ellipsis');
      expect(el.style.overflow).not.toBe('hidden');
    }
  });

  it('底部小卡（tipBand="bottom"）开启促销权益后在对应产品下方以淡底色单行流式展示，关键字加粗且不截断', async () => {
    const series: Series[] = [
      {
        key: 'own-mate-x6__12+512',
        label: 'Mate X6 12+512',
        brand: 'HUAWEI',
        color: '#c7000b',
        isOwn: true,
        skuIds: ['S1'],
        points: [
          {
            bucketId: '202632',
            xLabel: '08-05',
            anchorDate: '2026-08-05',
            rrp: 1800,
            price: 1620,
            missing: false,
            offer: {
              ...OFFER,
              gift: {
                kind: 'gift',
                promoName: '组合销售',
                headline: '组合销售',
                detail: '该上架为组合/套装销售，页面价为套装价',
                endDate: '2026-08-12',
                remainingDays: 7,
              },
            },
            url: '',
            shopName: null,
          },
          {
            bucketId: '202633',
            xLabel: '08-12',
            anchorDate: '2026-08-12',
            rrp: 1800,
            price: 1610,
            missing: false,
            offer: null,
            url: '',
            shopName: null,
          },
        ],
        platform: null,
        channelBadge: null,
      },
    ];
    // 1) 开启 enableOffer → 不分栏，直接在对应产品下方以淡底色单行流式呈现，关键字加粗
    const { container, rerender } = render(
      <Chart
        series={series}
        granularity="week"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        gridLeft={60}
        gridTop={36}
        showXLabels
        tipMode="wow"
        tipBand="bottom"
        nameZoneWidth={120}
        enableOffer
        offersOn
        crosshairIdx={0}
      /> as ReactElement,
    );
    await waitForGeom(container);
    expect(screen.queryByTestId('tip-offer-section')).toBeNull();
    const offerBlock = screen.getByTestId('tip-offer-block');
    expect(offerBlock.style.background).toBeTruthy();
    const rowEls = screen.getAllByTestId('tip-offer-row');
    expect(rowEls.map((el) => el.tagName)).toEqual(['SPAN', 'SPAN', 'SPAN']);
    expect(rowEls.map((el) => el.textContent)).toEqual([
      '是否绑赠：是',
      `分期：${LONG_INSTALLMENT}`,
      `促销权益：${LONG_DISCOUNT}`,
    ]);
    for (const el of rowEls) {
      expect(el.querySelector('strong')?.style.fontWeight).toBe('600');
    }

    // 2) 关闭 enableOffer → 底部小卡不渲染促销权益块
    rerender(
      <Chart
        series={series}
        granularity="week"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        gridLeft={60}
        gridTop={36}
        showXLabels
        tipMode="wow"
        tipBand="bottom"
        nameZoneWidth={120}
        enableOffer={false}
        offersOn={false}
        crosshairIdx={0}
      /> as ReactElement,
    );
    expect(screen.queryByTestId('tip-offer-block')).toBeNull();
  });
});
