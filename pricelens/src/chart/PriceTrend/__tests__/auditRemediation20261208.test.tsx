// ============================================================
// 2026-12-08 全量体检整改前端回归测试：
// ① aggregate.cleanOfferText & buildSeries 过滤 无 / NOT_DISPLAYED / False 等占位词；
// ② Chart 列顶固定带（tip-top-card）：有价行降序 + 当周缺采系列保留在末尾标灰「—」，全空列仍出空态卡；
// ③ marginOn 1.0 默认关闭 + ChartToolbar 默认无蓝点、开启后亮蓝点；
// ④ DataHelpModal 文案口径对齐（全局平台 / 销毛率默认关 / 折扣权益 / salesSource 包装 Li）；
// ⑤ ProductPickerModal「按档位」tooltip 去除已下线同价位竞品表述。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { waitForGeom } from './chartTestUtils';
import Chart from '../Chart';
import ChartToolbar from '../ChartToolbar';
import DataHelpModal from '../../../components/DataHelpModal';
import ProductPickerFlyout from '../../../components/ProductPicker/ProductPickerModal';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import { FiltersProvider } from '../../../state/FiltersContext';
import { buildSeries, cleanOfferText } from '../../../dataModel/aggregate';
import type { FactPriceWeekly, Series, SeriesPoint } from '../../../dataModel/types';
import { dimProduct, factPriceWeekly } from '../../../data';
import { CONFIG_CHANGED_EVENT } from '../../../state/lplKeys';

vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));

class ROStub {
  cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(el: Element): void {
    setTimeout(() => this.cb([{ target: el, contentRect: { width: 420 } } as ResizeObserverEntry], this as unknown as ResizeObserver), 0);
  }
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ROStub;
}

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/?p=dashboard');
});

const mkPt = (bucketId: string, price: number | null, rrp: number | null = price): SeriesPoint => ({
  bucketId,
  xLabel: '11-25',
  anchorDate: '2026-11-25',
  rrp,
  price,
  missing: price == null,
  offer: null,
  url: '',
  shopName: null,
});

describe('2026-12-08 全量体检整改回归', () => {
  it('cleanOfferText 与 buildSeries 过滤 无 / NOT_DISPLAYED / False 等无效占位符，保留真实权益', () => {
    for (const bad of [undefined, null, '', '  ', '无', '没有', '暂无', '不适用', 'NOT_DISPLAYED', 'not_displayed', 'False', 'false', 'None', 'NULL', 'N/A', 'na', '-', '--', '---', '—', '–', '/']) {
      expect(cleanOfferText(bad), `bad=${String(bad)}`).toBe('');
    }
    expect(cleanOfferText('  15个月免息分期  ')).toBe('15个月免息分期');

    const phoneSku = dimProduct.find((p) => p.industry === 'phone' && p.countries.includes('RU'))!;
    const orig = factPriceWeekly.slice();
    const baseRow = orig.find((r) => r.country_code === 'RU' && r.sku_id === phoneSku.sku_id) ?? orig[0];
    const weekId = baseRow.week_id;
    const mkFact = (over: Partial<FactPriceWeekly>): FactPriceWeekly => ({ ...baseRow, bundle: false, ...over });
    try {
      factPriceWeekly.length = 0;
      factPriceWeekly.push(
        mkFact({ sku_id: phoneSku.sku_id, week_id: weekId, price_local: 1000, price_usd: 100, promo_text: 'NOT_DISPLAYED', installment: '无' }),
      );
      window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
      const [sBad] = buildSeries({
        groups: [{ modelId: phoneSku.model_id, romram: phoneSku.romram, skuIds: [phoneSku.sku_id], isOwn: true, platform: null }],
        granularity: 'week',
        startBucket: weekId,
        endBucket: weekId,
        currency: 'usd',
        agg: 'avg',
        scope: { countryCode: baseRow.country_code, industry: phoneSku.industry },
      });
      expect(sBad.points[0].offer).toBeNull();

      factPriceWeekly.length = 0;
      factPriceWeekly.push(
        mkFact({ sku_id: phoneSku.sku_id, week_id: weekId, price_local: 1000, price_usd: 100, promo_text: 'False', installment: '12期免息' }),
      );
      window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
      const [sMix] = buildSeries({
        groups: [{ modelId: phoneSku.model_id, romram: phoneSku.romram, skuIds: [phoneSku.sku_id], isOwn: true, platform: null }],
        granularity: 'week',
        startBucket: weekId,
        endBucket: weekId,
        currency: 'usd',
        agg: 'avg',
        scope: { countryCode: baseRow.country_code, industry: phoneSku.industry },
      });
      expect(sMix.points[0].offer?.discount).toBeUndefined();
      expect(sMix.points[0].offer?.installment?.headline).toBe('12期免息');
    } finally {
      factPriceWeekly.length = 0;
      for (const r of orig) factPriceWeekly.push(r);
      window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
    }
  });

  it('品牌列顶带（tip-top-card）：当周缺采款附在末尾并显示 —，全空周仍显示空态提示', async () => {
    const partialSeries: Series[] = [
      {
        key: 'huawei_mate_xt',
        isOwn: true,
        brand: 'HUAWEI',
        label: 'HUAWEI Mate XT',
        skuIds: [],
        color: '#c7000b',
        points: [mkPt('202647', 2400), mkPt('202648', 2441)],
        platform: null,
        channelBadge: null,
      },
      {
        key: 'huawei_nova_16s_pro',
        isOwn: true,
        brand: 'HUAWEI',
        label: 'HUAWEI nova 16s Pro',
        skuIds: [],
        color: '#c7000b',
        points: [mkPt('202647', 740), mkPt('202648', null)],
        platform: null,
        channelBadge: null,
      },
      {
        key: 'huawei_pura_80_ultra',
        isOwn: true,
        brand: 'HUAWEI',
        label: 'HUAWEI Pura 80 Ultra',
        skuIds: [],
        color: '#c7000b',
        points: [mkPt('202647', 1200), mkPt('202648', 1154)],
        platform: null,
        channelBadge: null,
      },
    ];

    const { container, rerender } = render(
      <Chart
        series={partialSeries}
        granularity="week"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        gridLeft={120}
        gridTop={36}
        showXLabels
        tipMode="wow"
        nameZoneWidth={110}
        tipBand="top"
      /> as ReactElement,
    );
    await waitForGeom(container);

    const card = screen.getByTestId('tip-top-card');
    const rows = within(card).getAllByTestId('tip-row');
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('Mate XT');
    expect(rows[1].textContent).toContain('Pura 80 Ultra');
    expect(rows[2].textContent).toContain('nova 16s Pro');
    expect(rows[2].getAttribute('data-absent')).toBe('true');
    expect(rows[2].getAttribute('data-price')).toBeNull();
    expect(rows[2].textContent).toContain('—');

    // 悬停到全都无价的一周（保留前一周有价，使图表几何成立且最新一桶无价格）：仍渲染「该时间无采集价格」
    const lastEmptySeries = partialSeries.map((s) => ({ ...s, points: [s.points[0], mkPt('202648', null)] }));
    rerender(
      <Chart
        series={lastEmptySeries}
        granularity="week"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        gridLeft={120}
        gridTop={36}
        showXLabels
        tipMode="wow"
        nameZoneWidth={110}
        tipBand="top"
      /> as ReactElement,
    );
    await waitForGeom(container);
    expect(screen.getByTestId('tip-top-card').textContent).toContain('该时间无采集价格');
  });

  it('ChartToolbar：销量默认关（volumeOn=false）不亮角标，开启后亮角标，且不含已移除的「销毛率」', () => {
    const base = {
      mode: 'unified' as const,
      currency: 'usd' as const,
      onPromoBandsOn: vi.fn(),
      onOffersOn: vi.fn(),
      onVolumeOn: vi.fn(),
    };
    const { rerender } = render(<ChartToolbar {...base} volumeOn={false} />);
    expect(screen.queryByTestId('chart-settings-badge')).toBeNull();
    rerender(<ChartToolbar {...base} volumeOn />);
    expect(screen.getByTestId('chart-settings-badge').textContent).toBe('1');
    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    const panel = screen.getByTestId('chart-unified-settings');
    expect(panel.textContent).toContain('销量');
    expect(panel.textContent).not.toContain('销量带');
    expect(panel.textContent).not.toContain('销毛率');
  });

  it('DataHelpModal 与 ProductPickerModal 文案与 1.0 实际口径一致', async () => {
    render(<DataHelpModal open onClose={() => undefined} />);
    const text = document.body.textContent ?? '';
    expect(text).toContain('全局选择取价平台');
    expect(text).not.toContain('销毛率');
    expect(text).toContain('折扣（促销权益）/ 分期 / 组合销售（赠品标注）');
    expect(text).not.toContain('平台小药丸');
    expect(text).not.toContain('单台成本与毛利');
    expect(text).not.toContain('幅度卡在主图下方');
    cleanup();

    render(
      <FiltersProvider>
        <SlotUiProvider>
          <ProductPickerFlyout open onOpenChange={() => {}}>
            <button type="button">trigger</button>
          </ProductPickerFlyout>
        </SlotUiProvider>
      </FiltersProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: '添加产品组' }));
    expect((await screen.findByText('按档位')).getAttribute('title')).toBe('二维矩阵按档位与品牌平权多选，支持整档 / 整品牌 / 品牌×档位全选，任意产品可一键切换对标');
  });
});
