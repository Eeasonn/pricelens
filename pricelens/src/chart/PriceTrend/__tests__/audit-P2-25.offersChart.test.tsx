// ============================================================
// 2026-11-29 审计修复 P2-25（图 / 工具行层）：⋯ 菜单「促销权益」在月 / 季粒度下空转——
// 主图只在周粒度画促销徽章（促销权益标在周级价格点上），菜单项却照常可勾，勾上后
// ⋯ 还亮蓝点。
// 契约：不可生效时（offersAvailable=false）菜单项禁用并注明「仅周粒度」、不显示为
// 勾选、⋯ 不亮蓝点；开关状态保留，回到周粒度继续生效。Chart 的工具行按自己的粒度
// 给出 offersAvailable；周粒度 + enableOffer 时徽章照常画。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import ChartToolbar from '../ChartToolbar';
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

const OFFER: OfferInfo = {
  discount: { kind: 'discount', promoName: '黑五', headline: '券 −10%', detail: '黑五券后 −10%', endDate: '2026-11-30', remainingDays: 5 },
};
const OFFER_BADGE = '[data-testid="offer-badge"]';

const OWN = 'OWN__12GB';
const seriesOf = (granularity: 'week' | 'month' | 'quarter'): Series[] => {
  const ids = granularity === 'week' ? ['202620', '202621', '202622'] : granularity === 'month' ? ['202605', '202606', '202607'] : ['2026Q2', '2026Q3', '2026Q4'];
  const label = granularity === 'week' ? '05-13' : granularity === 'month' ? '2026-05' : '2026Q2';
  const anchor = granularity === 'week' ? '2026-05-13' : '2026-06-24';
  return [
    {
      key: OWN,
      isOwn: true,
      brand: 'HUAWEI',
      label: 'HUAWEI Mate 70 12GB',
      skuIds: ['sku-1'],
      color: '#c7000b',
      points: [1000, 990, 980].map((p, i) => ({
        bucketId: ids[i]!,
        xLabel: label,
        anchorDate: anchor,
        rrp: p + 100,
        price: p,
        missing: false,
        offer: i === 0 ? OFFER : null, // 首桶带权益
        url: '',
        shopName: null,
      })),
      platform: null,
      channelBadge: null,
    },
  ];
};
const chartBase = (granularity: 'week' | 'month' | 'quarter') => ({
  series: seriesOf(granularity),
  granularity,
  currency: 'usd' as const,
  priceTypes: { discounted: true, rrp: false },
  gridLeft: 60,
  gridTop: 36,
  showXLabels: true,
  tipMode: 'wow' as const,
  nameZoneWidth: 120,
  promoBandsOn: false,
  onPromoBandsOn: vi.fn(),
  offersOn: true,
  onOffersOn: vi.fn(),
});

const toolbarBase = { mode: 'actions' as const, currency: 'usd' as const, onPromoBandsOn: vi.fn(), onOffersOn: vi.fn() };
const moreButton = (): HTMLElement => screen.getByRole('button', { name: '更多显示选项' });
const offersCheckbox = (): HTMLInputElement => screen.getByRole('checkbox', { name: '促销权益' }) as HTMLInputElement;
const blueDot = (): Element | null => moreButton().querySelector('i[aria-hidden]');

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe('P2-25 · ChartToolbar：促销权益不可生效时（offersAvailable=false）', () => {
  it('菜单项禁用、不显示为勾选，带「仅周粒度」说明；点击不触发 onOffersOn', () => {
    render(<ChartToolbar {...toolbarBase} offersOn offersAvailable={false} />);
    fireEvent.click(moreButton());
    const cb = offersCheckbox();
    expect(cb.disabled).toBe(true);
    expect(cb.checked).toBe(false);
    expect(screen.getByText(/仅周粒度/)).toBeTruthy();
    fireEvent.click(cb);
    expect(toolbarBase.onOffersOn).not.toHaveBeenCalled();
  });

  it('勾选态开着但不可生效 → ⋯ 按钮不亮蓝点；大促档期开着仍亮', () => {
    render(<ChartToolbar {...toolbarBase} offersOn offersAvailable={false} />);
    expect(blueDot()).toBeNull();
    cleanup();
    render(<ChartToolbar {...toolbarBase} offersOn offersAvailable={false} promoBandsOn />);
    expect(blueDot()).toBeTruthy();
  });

  it('缺省（未传 offersAvailable）：既有行为不变——可勾、勾上亮蓝点、无说明行', () => {
    render(<ChartToolbar {...toolbarBase} offersOn />);
    expect(blueDot()).toBeTruthy();
    fireEvent.click(moreButton());
    expect(offersCheckbox().disabled).toBe(false);
    expect(offersCheckbox().checked).toBe(true);
    expect(screen.queryByText(/仅周粒度/)).toBeNull();
  });
});

describe('P2-25 · Chart 层：工具行随粒度禁用；徽章只在周粒度画', () => {
  it('周粒度 + enableOffer：图上仅绘制纯展示权益徽标，点击或悬停不再弹出独立促销卡', async () => {
    const { container } = render(<Chart {...chartBase('week')} enableOffer /> as ReactElement);
    await waitForGeom(container);
    const badges = document.querySelectorAll(OFFER_BADGE);
    expect(badges.length).toBeGreaterThan(0);
    fireEvent.mouseEnter(badges[0]!);
    fireEvent.click(badges[0]!);
    expect(document.querySelector('[data-testid="offer-popover"]')).toBeNull();
    expect(document.querySelector('[data-testid="offer-hover-bubble"]')).toBeNull();
    fireEvent.click(moreButton());
    expect(offersCheckbox().disabled).toBe(false);
    expect(offersCheckbox().checked).toBe(true);
  });

  it('月粒度（主图不画徽章）：图上无徽章，工具行里的促销权益禁用并注明「仅周粒度」、⋯ 不亮蓝点', async () => {
    const { container } = render(<Chart {...chartBase('month')} enableOffer={false} /> as ReactElement);
    await waitForGeom(container);
    expect(document.querySelectorAll(OFFER_BADGE)).toHaveLength(0);
    expect(blueDot()).toBeNull();
    fireEvent.click(moreButton());
    expect(offersCheckbox().disabled).toBe(true);
    expect(screen.getByText(/仅周粒度/)).toBeTruthy();
  });

  it('季粒度同月粒度', async () => {
    const { container } = render(<Chart {...chartBase('quarter')} enableOffer={false} /> as ReactElement);
    await waitForGeom(container);
    fireEvent.click(moreButton());
    expect(offersCheckbox().disabled).toBe(true);
  });
});
