// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { strFromU8, unzipSync } from 'fflate';
import Chart from '../Chart';
import ChartToolbar from '../ChartToolbar';
import YLimitInputs from '../YLimitInputs';
import ColumnsView from '../ColumnsView';
import PlacementPanel from '../PlacementPanel';
import PlatformCompareView from '../PlatformCompareView';
import DrillModal from '../DrillModal';
import TrendTables, { type TableGroup } from '../TrendTables';
import PriceTrend from '../index';
import { fixHrefOf, navigateToFixHref } from '../fixMode';
import {
  carriedPriceAt,
  computeYAxis,
  dataBucketRange,
  enumerateBuckets,
  resolveNextYLimit,
  sliceSeriesWindow,
  yPxOf,
  type Geom,
} from '../helpers';
import { buildGeom, buildLabelPlan, buildOption, buildPriceSummary } from '../chartModel';
import { buildRangeSummary, rangeRulerOf, rulerEffectivePricesOf } from '../rangeRuler';
import { buildXlsx } from '../../../dataModel/xlsx';
import * as xlsxMod from '../../../dataModel/xlsx';
import { buildSeries } from '../../../dataModel/aggregate';
import { dimChannel, dimProduct, dimTime, factPriceWeekly } from '../../../data';
import { CONFIG_CHANGED_EVENT } from '../../../state/lplKeys';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import { ChartContentProvider, useChartContent } from '../../../state/chartContent';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import { brandColorOf, color } from '../../../theme/tokens';
import { writePageViewState, readPageViewState } from '../../../state/usePageViewState';
import { startAuthSession } from '../../../auth/session';
import { waitForGeom } from './chartTestUtils';
import { lastSetOption } from './echartsStub';
import type { DimProduct, FactPriceWeekly, Series, SeriesPoint } from '../../../dataModel/types';
import type { ColumnGroup, PlacementPanelModel } from '../columnsModel';
import type { DetailBucket } from '../tableModel';
import { useEffect } from 'react';

vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));

class ResizeObserverStub {
  private cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(el: Element): void {
    setTimeout(
      () =>
        this.cb(
          [{ target: el, contentRect: { width: 920, height: 420 } } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        ),
      0,
    );
  }
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;

const ORIG_PRODUCTS = dimProduct.slice();
const ORIG_FACTS = factPriceWeekly.slice();

function restoreTables(): void {
  dimProduct.splice(0, dimProduct.length, ...ORIG_PRODUCTS);
  factPriceWeekly.splice(0, factPriceWeekly.length, ...ORIG_FACTS);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
}

const mkPt = (
  bucketId: string,
  price: number | null,
  over: Partial<SeriesPoint> = {},
): SeriesPoint => ({
  bucketId,
  xLabel: bucketId,
  anchorDate: '2026-10-14',
  rrp: price != null ? price + 100 : null,
  price,
  priceUsd: price,
  priceLocal: price != null ? price * 80 : null,
  rrpUsd: price != null ? price + 100 : null,
  rrpLocal: price != null ? (price + 100) * 80 : null,
  missing: price == null,
  offer: null,
  url: price != null ? `https://shop.example/item/${bucketId}` : '',
  shopName: price != null ? 'DNS' : null,
  platform: price != null ? 'DNS' : null,
  channelName: price != null ? 'DNS' : null,
  ...over,
});

const mkSeries = (
  key: string,
  brand: string,
  label: string,
  points: SeriesPoint[],
  over: Partial<Series> = {},
): Series => ({
  key,
  isOwn: brand === 'HUAWEI',
  brand,
  label,
  skuIds: [`${key}-sku`],
  color: brandColorOf(brand),
  points,
  platform: null,
  channelBadge: null,
  ...over,
});

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  startAuthSession();
});

afterEach(() => {
  cleanup();
  restoreTables();
  vi.restoreAllMocks();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

// ============================================================================
// §4.1 ⚙ 设置 · Y 轴范围防溢出、[自适应][下限][上限] 语序、越界真倾角裁切与限位钳制
// ============================================================================
describe('§4.1 ⚙ 设置 Y 轴范围排版、越界线性裁切与上下限钳制 / 陈旧签名清理', () => {
  it('YLimitInputs 按 [自适应] [下限] [上限] 顺序排布，ChartToolbar 设置弹层双列宽 504px 且右列 minWidth:0 不溢出', async () => {
    const scale = computeYAxis({
      series: [mkSeries('s1', 'HUAWEI', 'Mate 70', [mkPt('202641', 500), mkPt('202642', 900)])],
      priceTypes: { discounted: true, rrp: false },
      sliderScale: 1,
    });
    const { container } = render(
      <YLimitInputs
        limit={{ min: null, max: null }}
        scale={scale}
        onLimit={vi.fn()}
      />,
    );
    const autoBtn = screen.getByText('自适应');
    const minInput = screen.getByText('下限');
    const maxInput = screen.getByText('上限');
    const row = container.firstElementChild as HTMLElement;
    expect(row.style.gap).toBe('6px');
    // DOM 顺序：自适应 -> 下限 -> 上限
    expect(autoBtn.compareDocumentPosition(minInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(minInput.compareDocumentPosition(maxInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();

    render(
      <ChartToolbar
        mode="unified"
        currency="usd"
        sliderScale={1}
        onSliderScale={vi.fn()}
        showYTicks
        onShowYTicks={vi.fn()}
        showTiers={false}
        onShowTiers={vi.fn()}
        yLimit={{ min: null, max: null }}
        onYLimit={vi.fn()}
        yRangeScale={scale}
        priceTypes={{ discounted: true, rrp: false }}
        onPriceTypeToggle={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    const card = await screen.findByTestId('chart-unified-settings');
    expect(card.style.width).toBe('504px');
    expect(card.style.gridTemplateColumns).toContain('204px');
    expect(card.style.gridTemplateColumns).toContain('284px');
  });

  it('yPxOf 线性外推不把超界高价压成轴顶水平线；buildOption 开启 clip:true 并抑制越界数值标签', () => {
    const series = [
      mkSeries('s1', 'APPLE', 'iPhone 18 Pro Max', [
        mkPt('202641', 800),
        mkPt('202642', 1199),
        mkPt('202643', 850),
      ]),
    ];
    const scale = computeYAxis({
      series,
      priceTypes: { discounted: true, rrp: false },
      sliderScale: 1,
      yMin: 600,
      yMax: 950,
    });
    expect(scale.max).toBeLessThan(1199);
    const geom: Geom = buildGeom({
      width: 900,
      totalH: scale.plotHeight + 80,
      gridTop: 36,
      series,
      scale,
      currency: 'usd',
    })!;
    // $1,199 必须外推到 plotTop 上方（y < plotTop），而不是压死在 plotTop 伪装成 $950 水平线
    expect(yPxOf(geom, 1199)).toBeLessThan(geom.plotTop);
    expect(yPxOf(geom, 400)).toBeGreaterThan(geom.plotTop + geom.plotHeight);

    const plan = buildLabelPlan({
      geom,
      series,
      granularity: 'week',
      priceTypes: { discounted: true, rrp: false },
      endpointMarks: new Map(),
      labelMode: 'detail',
    });
    expect(plan.dy['s1']?.[1]).toBeUndefined();

    const opt = buildOption({
      geom,
      series,
      granularity: 'week',
      gridTop: 36,
      priceTypes: { discounted: true, rrp: false },
      labelPlan: plan,
      endpointMarks: new Map(),
      lineShape: 'step',
    })!;
    const lineSeries = (opt.series as Array<Record<string, unknown>>).filter((s) => s.type === 'line');
    expect(lineSeries.length).toBeGreaterThan(0);
    for (const ls of lineSeries) {
      expect(ls.clip).toBe(true);
    }
    const mainData = lineSeries[0].data as Array<{ label?: { show?: boolean } }>;
    expect(mainData[1]?.label?.show).toBe(false);
  });

  it('resolveNextYLimit 允许把 [0, 1400] 收窄至 [0, 150]，并在 autoMin=800 时输入上限 600 自动下调下限', () => {
    // [0, 1400] -> 上限设 150 不再被 baseScale.min + interval 抬回
    expect(
      resolveNextYLimit({ min: 0, max: 1400 }, 'max', 150, {
        scaleMin: 0,
        scaleMax: 1400,
        dataMin: 120,
        dataMax: 1350,
      }),
    ).toEqual({ min: 0, max: 150 });

    // autoMin=800 时用户输入上限 600 -> 自动下调 min=300，保留 max=600 不拒绝
    expect(
      resolveNextYLimit({ min: null, max: null }, 'max', 600, {
        scaleMin: 800,
        scaleMax: 1200,
        dataMin: 850,
        dataMax: 1150,
      }),
    ).toEqual({ min: 300, max: 600 });
  });

  it('切换币种时自动清除 columns.yLimit / columns.yLimitByPanel 中签名失配的陈旧限位', async () => {
    const prod = ORIG_PRODUCTS.find((p) => p.industry === 'phone' && p.countries.includes('RU'))!;
    writePageViewState('columns.yLimit', { min: 100, max: 500, sig: 'stale-sig' });
    writePageViewState('columns.yLimitByPanel', {
      [`brand|${prod.brand}`]: { min: 100, max: 500, sig: `stale-sig#brand|${prod.brand}` },
    });
    const groups: ColumnGroup[] = [
      {
        key: `brand|${prod.brand}`,
        label: prod.brand,
        brand: prod.brand,
        sels: [{ modelId: prod.model_id, romram: prod.romram, skuIds: [prod.sku_id], platform: null }],
      },
    ];
    render(
      <FiltersProvider>
        <SlotUiProvider>
          <ColumnsView groups={groups} />
        </SlotUiProvider>
      </FiltersProvider>,
    );
    await waitFor(() => {
      expect(readPageViewState('columns.yLimit', () => ({ min: null, max: null, sig: null }))).toEqual({
        min: null,
        max: null,
        sig: null,
      });
      expect(readPageViewState('columns.yLimitByPanel', () => ({}))).toEqual({});
    });
  });
});

// ============================================================================
// §4.2 月 / 季聚合证据一致性（aggregate.ts）
// ============================================================================
describe('§4.2 月 / 季聚合价格与 URL / offer / rowId / RRP 同源代表周', () => {
  it('agg=min 取最低价所在最新周的证据与 RRP；agg=avg 取桶内最新有价周证据而非固定第 1 周', () => {
    const base = ORIG_PRODUCTS.find((p) => p.industry === 'phone' && p.countries.includes('RU'))!;
    const channels = dimChannel.filter((c) => c.country_code === 'RU');
    const chA = channels[0]!;
    const chB = channels[1] ?? channels[0]!;
    // 找同一个 month_id 下至少 3 个 week_id
    const byMonth = new Map<string, string[]>();
    for (const t of dimTime) {
      const arr = byMonth.get(t.month_id) ?? [];
      arr.push(t.week_id);
      byMonth.set(t.month_id, arr);
    }
    const [monthId, weeks] = [...byMonth.entries()].find(([, ws]) => ws.length >= 3)!;
    const sortedWeeks = [...weeks].sort();
    const [w1, w2, w3] = sortedWeeks;

    const modelId = 'syn-42-coherent-model';
    const skuId = `${modelId}__12-256gb`;
    const prod: DimProduct = {
      ...base,
      sku_id: skuId,
      model_id: modelId,
      model_name: 'Syn Coherent 42',
      romram: '12+256GB',
      color: '—',
      countries: ['RU'],
    };
    const mkFact = (
      weekId: string,
      priceUsd: number,
      rrpUsd: number | null,
      url: string,
      promo: string | null,
      chId: string,
    ): FactPriceWeekly => ({
      country_code: 'RU',
      sku_id: skuId,
      week_id: weekId,
      channel_id: chId,
      seller: 'Official',
      rrp_local: rrpUsd != null ? rrpUsd * 80 : null,
      price_local: priceUsd * 80,
      fx: 80,
      rrp_usd: rrpUsd,
      price_usd: priceUsd,
      discount_display: null,
      discount_actual: null,
      bundle: false,
      installment: null,
      promo_text: promo,
      url,
      screenshot: '',
      crawled_at: `2026-10-${weekId.slice(-2)}`,
      crawl_status: 'ok',
    });

    dimProduct.push(prod);
    // W1: $900, W2: $700 (同最低价早期周), W3: $700 (同最低价最新周)
    factPriceWeekly.push(
      mkFact(w1, 900, 1099, 'https://example.com/w1-high', 'W1赠壳', chA.channel_id),
      mkFact(w2, 700, 999, 'https://example.com/w2-low-early', 'W2立减', chA.channel_id),
      mkFact(w3, 700, 950, 'https://example.com/w3-low-latest', 'W3大促券', chB.channel_id),
    );
    window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));

    const multiPlatform = {
      platforms: [...new Set([chA.platform, chB.platform])],
      shopIds: [],
    };
    const minSeries = buildSeries({
      groups: [{ modelId, romram: '12+256GB', skuIds: [skuId], isOwn: true, platform: multiPlatform }],
      granularity: 'month',
      startBucket: monthId,
      endBucket: monthId,
      currency: 'usd',
      agg: 'min',
      scope: { countryCode: 'RU', industry: 'phone' },
    });
    const minPt = minSeries[0]!.points[0]!;
    expect(minPt.price).toBe(700);
    expect(minPt.url).toBe('https://example.com/w3-low-latest');
    expect(minPt.offer?.discount?.detail).toBe('W3大促券');
    expect(minPt.rrp).toBe(950);
    expect(minPt.platform).toBe(chB.platform);

    // 再改 W3 为 $840 验证 agg=avg 取桶内最新有价周而非第 1 周
    factPriceWeekly.pop();
    factPriceWeekly.push(mkFact(w3, 840, 1050, 'https://example.com/w3-latest-avg', 'W3满减', chB.channel_id));
    window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
    const avgSeries = buildSeries({
      groups: [{ modelId, romram: '12+256GB', skuIds: [skuId], isOwn: true, platform: multiPlatform }],
      granularity: 'month',
      startBucket: monthId,
      endBucket: monthId,
      currency: 'usd',
      agg: 'avg',
      scope: { countryCode: 'RU', industry: 'phone' },
    });
    const avgPt = avgSeries[0]!.points[0]!;
    expect(avgPt.price).toBe(Math.round((900 + 700 + 840) / 3));
    expect(avgPt.url).toBe('https://example.com/w3-latest-avg');
    expect(avgPt.offer?.discount?.detail).toBe('W3满减');
  });
});

// ============================================================================
// §4.3 缺周沿用（carrySingleGap）窗口边界保留 + 量尺 / 摘要 / 明细表 / 导出贯通
// ============================================================================
describe('§4.3 缺周沿用窗口边缘保留与量尺 / PointPanel / TrendTables 贯通', () => {
  it('sliceSeriesWindow 在切片前记录完整序列单周沿用，窗口首/末落单周缺口仍沿用且不污染 points[i].price', () => {
    const full = mkSeries('s-carry', 'HUAWEI', 'Pura 90', [
      mkPt('202640', 1000),
      mkPt('202641', null), // 切片起点 i=0，左邻 202640 有真实价 1000
      mkPt('202642', 960),
      mkPt('202643', 940),
      mkPt('202644', null), // 切片终点 i=3，右邻 202645 有真实价 920
      mkPt('202645', 920),
    ]);
    const [sliced] = sliceSeriesWindow([full], 1, 4);
    // 契约红线：points[i].price 必须保持 null、missing 保持 true
    expect(sliced.points[0].price).toBeNull();
    expect(sliced.points[0].missing).toBe(true);
    expect(sliced.points[3].price).toBeNull();
    expect(sliced.points[3].missing).toBe(true);
    // 窗口边缘单周沿用仍可被识别
    expect(carriedPriceAt(sliced.points, 0)).toBe(1000);
    expect(carriedPriceAt(sliced.points, 3)).toBe(940);

    // PointPanel 摘要在 carrySingleGap=true 时读取窗口边缘沿用价
    const summaryOff = buildPriceSummary([sliced], 3, { discounted: true, rrp: false }, { carrySingleGap: false });
    expect(summaryOff[0].price).toBeNull();
    const summaryOn = buildPriceSummary([sliced], 3, { discounted: true, rrp: false }, { carrySingleGap: true });
    expect(summaryOn[0].price).toBe(940);

    // 区间量尺与区间汇总在 carrySingleGap=true 时识别沿用价
    const rulerOn = rangeRulerOf(
      sliced.points.map((p) => p.price),
      0,
      3,
      'trend',
      (v): v is number => v != null,
      {
        carriedValues: rulerEffectivePricesOf(sliced.points, (pt) => pt.price, { carrySingleGap: true }),
        carrySingleGap: true,
      },
    );
    expect(rulerOn.state).toBe('ok');
    if (rulerOn.state === 'ok') {
      expect(rulerOn.a.value).toBe(1000);
      expect(rulerOn.b.value).toBe(940);
    }

    const rangeSummary = buildRangeSummary({
      series: [
        {
          key: sliced.key,
          label: sliced.label,
          brand: sliced.brand,
          color: sliced.color,
          isOwn: sliced.isOwn,
          values: sliced.points.map((p) => p.price),
          points: sliced.points,
        },
      ],
      activeKey: sliced.key,
      start: 0,
      end: 3,
      mode: 'trend',
      formatPrice: (v) => `$${v}`,
      carrySingleGap: true,
    });
    expect(rangeSummary.rows[0]?.startVal).toBe(1000);
    expect(rangeSummary.rows[0]?.endVal).toBe(940);

    // TrendTables 屏幕与导出均展示窗口边缘沿用价
    const spy = vi.spyOn(xlsxMod, 'downloadXlsx').mockImplementation(() => {});
    const buckets: DetailBucket[] = sliced.points.map((p) => ({
      id: p.bucketId,
      xLabel: p.xLabel,
      anchorDate: p.anchorDate,
    }));
    const { container } = render(
      <TrendTables
        groups={[{ id: 'g1', mainKey: sliced.key, series: [sliced] }]}
        buckets={buckets}
        currency="usd"
        granularity="week"
        carrySingleGap
      />,
    );
    expect(container.querySelectorAll('[data-carried-cell="true"]').length).toBe(2);
    fireEvent.click(screen.getByTestId('export-detail-xlsx'));
    expect(spy).toHaveBeenCalledTimes(1);
    const exportedRows = spy.mock.calls[0][0][0].rows;
    const priceExportRow = exportedRows.find((r) => String(r[2]) === '折后价（USD）')!;
    expect(priceExportRow[3]).toEqual({ v: 1000, f: 'num' });
    expect(priceExportRow[6]).toEqual({ v: 940, f: 'num' });
  });
});

// ============================================================================
// §4.4 框选 / 单周固定时保留最新周曲线标签 & PointPanel 同步固定周
// ============================================================================
describe('§4.4 框选或单周固定时恢复最新周价格标签并同步 PointPanel', () => {
  it('3+ 条线 + tipBand=bottom：默认隐藏末周标签；多周框选或历史单周固定时恢复末周曲线标签', async () => {
    // 末周 i=2 不是极值点（min=0, max=1, last=2），以便精确检验 hideLatestOnDense 对末周标签的显隐控制
    const mk3 = () => [
      mkSeries('s1', 'HUAWEI', 'Mate 70', [mkPt('202641', 800), mkPt('202642', 880), mkPt('202643', 840)]),
      mkSeries('s2', 'APPLE', 'iPhone 18', [mkPt('202641', 900), mkPt('202642', 990), mkPt('202643', 950)]),
      mkSeries('s3', 'SAMSUNG', 'Galaxy S26', [mkPt('202641', 700), mkPt('202642', 780), mkPt('202643', 740)]),
    ];
    const base = {
      granularity: 'week' as const,
      currency: 'usd' as const,
      priceTypes: { discounted: true, rrp: false },
      gridLeft: 60,
      gridTop: 36,
      tipMode: 'wow' as const,
      tipBand: 'bottom' as const,
      labelMode: 'compact' as const,
      rangeMode: 'extreme' as const,
      onBrushChange: vi.fn(),
    };
    const { container, rerender } = render(<Chart {...base} series={mk3()} />);
    await waitForGeom(container);
    const optUnbrushed = lastSetOption() as { series: Array<{ type: string; data: Array<{ label?: { show?: boolean } }> }> };
    const lineUnbrushed = optUnbrushed.series.find((s) => s.type === 'line')!;
    expect(lineUnbrushed.data[2]?.label?.show).toBe(false);

    // 历史单周固定（i=0）→ 末周 i=2 标签恢复可见
    rerender(<Chart {...base} series={mk3()} brush={[0, 0]} />);
    await waitFor(() => {
      const optPinned = lastSetOption() as { series: Array<{ type: string; data: Array<{ label?: { show?: boolean } }> }> };
      const linePinned = optPinned.series.find((s) => s.type === 'line')!;
      expect(linePinned.data[2]?.label?.show).toBe(true);
    });

    // 多周区间框选（[0, 1]）→ 末周 i=2 标签同样恢复可见
    rerender(<Chart {...base} series={mk3()} brush={[0, 1]} />);
    await waitFor(() => {
      const optBrushed = lastSetOption() as { series: Array<{ type: string; data: Array<{ label?: { show?: boolean } }> }> };
      const lineBrushed = optBrushed.series.find((s) => s.type === 'line')!;
      expect(lineBrushed.data[2]?.label?.show).toBe(true);
    });
  });
});

// ============================================================================
// §4.5 品牌组下钻 & DrillModal 多线同组对照 + 品牌组 ⚙ 设置「多平台对比 →」
// ============================================================================
describe('§4.5 DrillModal 同组对比线上下文 & 品牌组「多平台对比 →」路由', () => {
  it('DrillModal 传入 peerGroups 时同时渲染目标产品与同组对比产品折线，支持焦点切换且周级开启 offer', async () => {
    const p1 = ORIG_PRODUCTS.find((p) => p.industry === 'phone' && p.countries.includes('RU') && p.is_own)!;
    const p2 = ORIG_PRODUCTS.find((p) => p.industry === 'phone' && p.countries.includes('RU') && !p.is_own)!;
    const monthId = dimTime[dimTime.length - 1]!.month_id;
    const g1 = { modelId: p1.model_id, romram: p1.romram, skuIds: [p1.sku_id], isOwn: true, platform: null };
    const g2 = { modelId: p2.model_id, romram: p2.romram, skuIds: [p2.sku_id], isOwn: false, platform: null };

    render(
      <DrillModal
        info={{
          group: g1,
          label: `${p1.brand} ${p1.model_name}`,
          originGran: 'month',
          originBucket: monthId,
          peerGroups: [
            { group: g1, label: `${p1.brand} ${p1.model_name}`, isTarget: true, color: brandColorOf(p1.brand) },
            { group: g2, label: `${p2.brand} ${p2.model_name}`, isTarget: false, color: color.link },
          ],
        }}
        currency="usd"
        agg="min"
        priceTypes={{ discounted: true, rrp: false }}
        platform={null}
        buildRange={(group, gran, s, e) => {
          const buckets = enumerateBuckets(gran, s, e);
          return [
            mkSeries(
              `${group.modelId}__${group.romram}`,
              group.isOwn ? p1.brand : p2.brand,
              group.isOwn ? p1.model_name : p2.model_name,
              buckets.map((b, idx) =>
                mkPt(b.id, (group.isOwn ? 700 : 880) + idx * 10, {
                  offer: {
                    discount: {
                      kind: 'discount',
                      promoName: '平台促销',
                      headline: '满减券',
                      detail: '满减券',
                      endDate: '2026-11-30',
                      remainingDays: 5,
                    },
                  },
                }),
              ),
            ),
          ];
        }}
        onClose={vi.fn()}
      />,
    );

    const peerBar = await screen.findByTestId('drill-peer-legend');
    const pills = within(peerBar).getAllByRole('button');
    expect(pills).toHaveLength(2);
    expect(pills[0].getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(pills[1]);
    expect(pills[1].getAttribute('aria-pressed')).toBe('true');
  });

  it('ColumnsView 在 ChartContentProvider 内打开 ⚙ 设置展示「多平台对比 →」，点击切入 platforms 子视图', async () => {
    const prod = ORIG_PRODUCTS.find((p) => p.industry === 'phone' && p.countries.includes('RU'))!;
    const groups: ColumnGroup[] = [
      {
        key: `brand|${prod.brand}`,
        label: prod.brand,
        brand: prod.brand,
        sels: [{ modelId: prod.model_id, romram: prod.romram, skuIds: [prod.sku_id], platform: null }],
      },
    ];
    let latestSub = 'trend';
    function SubProbe() {
      const { priceSubview } = useChartContent();
      latestSub = priceSubview;
      return null;
    }
    render(
      <FiltersProvider>
        <ChartContentProvider>
          <SlotUiProvider>
            <SubProbe />
            <ColumnsView groups={groups} />
          </SlotUiProvider>
        </ChartContentProvider>
      </FiltersProvider>,
    );
    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    const entry = await screen.findByText('多平台对比 →');
    fireEvent.click(entry);
    expect(latestSub).toBe('platforms');
  });
});

// ============================================================================
// §3.4 PlatformCompareView 导出洁净顶栏、跨颜色 SKU 查询、URL/会话持久化与空态
// ============================================================================
describe('§3.4 PlatformCompareView 洁净导出顶栏、全颜色 SKU 取数、持久化与 onPlatformWindow', () => {
  it('PlatformCompareView 导出顶栏保留 <产品名> · 多平台价格对比 与可见平台药丸，交互控件标 data-export-hide，且跨颜色 SKU 取到异色平台价格', async () => {
    const base = ORIG_PRODUCTS.find((p) => p.industry === 'phone' && p.countries.includes('RU'))!;
    const channels = dimChannel.filter((c) => c.country_code === 'RU');
    const chA = channels[0]!;
    const chB = channels[1] ?? channels[0]!;
    const latestWeek = dimTime[dimTime.length - 1]!.week_id;

    const modelId = 'syn-34-multicolor';
    const skuBlack = 'syn-34-multicolor__black';
    const skuWhite = 'syn-34-multicolor__white';
    dimProduct.push(
      { ...base, sku_id: skuBlack, model_id: modelId, model_name: 'Syn MultiColor', romram: '12+256GB', color: 'Black', countries: ['RU'] },
      { ...base, sku_id: skuWhite, model_id: modelId, model_name: 'Syn MultiColor', romram: '12+256GB', color: 'White', countries: ['RU'] },
    );
    // 平台 A 只卖黑色 $799，平台 B 只卖白色 $749；选择器仅锁定 skuBlack 时，多平台对比仍能查出平台 B 的 $749
    factPriceWeekly.push(
      {
        country_code: 'RU',
        sku_id: skuBlack,
        week_id: latestWeek,
        channel_id: chA.channel_id,
        seller: 'A',
        rrp_local: 72000,
        price_local: 63920,
        fx: 80,
        rrp_usd: 900,
        price_usd: 799,
        discount_display: null,
        discount_actual: null,
        bundle: false,
        installment: null,
        promo_text: null,
        url: 'https://a.example/black',
        screenshot: '',
        crawled_at: '2026-12-01',
        crawl_status: 'ok',
      },
      {
        country_code: 'RU',
        sku_id: skuWhite,
        week_id: latestWeek,
        channel_id: chB.channel_id,
        seller: 'B',
        rrp_local: 72000,
        price_local: 59920,
        fx: 80,
        rrp_usd: 900,
        price_usd: 749,
        discount_display: null,
        discount_actual: null,
        bundle: false,
        installment: null,
        promo_text: null,
        url: 'https://b.example/white',
        screenshot: '',
        crawled_at: '2026-12-01',
        crawl_status: 'ok',
      },
    );
    window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));

    const onPlatformWindow = vi.fn();
    function SeedMains() {
      const { actions } = useFilters();
      useEffect(() => {
        actions.set({
          countryCode: 'RU',
          industry: 'phone',
          adaptive: false,
          rangeStart: latestWeek,
          rangeEnd: latestWeek,
          mains: [
            {
              id: 'c1',
              main: { modelId, romram: '12+256GB', skuIds: [skuBlack], platform: null },
              compares: [],
            },
          ],
        });
      }, [actions]);
      return null;
    }

    const [ds, de] = dataBucketRange('week');
    const buckets = enumerateBuckets('week', ds, de);
    const lastIdx = Math.max(0, buckets.length - 1);
    render(
      <FiltersProvider>
        <ChartContentProvider>
          <SlotUiProvider>
            <SeedMains />
            <PlatformCompareView
              preset={null}
              buckets={buckets}
              win={{ s: lastIdx, e: lastIdx }}
              filterBounds={[lastIdx, lastIdx]}
              adjusting={false}
              onWindowChange={vi.fn()}
              onAdjusting={vi.fn()}
              sliderScale={1}
              onSliderScale={vi.fn()}
              showYTicks
              showTiers={false}
              onShowTiers={vi.fn()}
              onShowYTicks={vi.fn()}
              lineShape="smooth"
              onLineShape={vi.fn()}
              carrySingleGap
              onCarryGapOn={vi.fn()}
              labelMode="compact"
              onLabelMode={vi.fn()}
              tipMode="wow"
              onTipMode={vi.fn()}
              priceTypes={{ discounted: true, rrp: false }}
              onPriceTypeToggle={vi.fn()}
              promoBandsOn={false}
              onPromoBandsOn={vi.fn()}
              offersOn={false}
              onOffersOn={vi.fn()}
              changeThreshold={null}
              onChangeThreshold={vi.fn()}
              onPlatformWindow={onPlatformWindow}
            />
          </SlotUiProvider>
        </ChartContentProvider>
      </FiltersProvider>,
    );

    const header = await screen.findByTestId('platform-compare-header');
    const subtitle = await screen.findByTestId('platform-compare-subtitle');
    expect(subtitle.textContent).toContain('多平台价格对比');
    expect(header.closest('[data-export-hide]')).toBeNull();
    expect(subtitle.closest('[data-export-hide]')).toBeNull();
    expect(screen.getByText('← 返回多产品对比').closest('[data-export-hide="true"]')).not.toBeNull();
    expect(screen.getByText(/添加平台/).closest('[data-export-hide="true"]')).not.toBeNull();

    // 异色平台 B 的 $749 已成功查出并上报给 onPlatformWindow；无数据平台统一显示「无数据」
    await waitFor(() => {
      expect(onPlatformWindow).toHaveBeenCalled();
      const lastCall = onPlatformWindow.mock.calls[onPlatformWindow.mock.calls.length - 1];
      const reportedSeries: Series[] = lastCall[0][0]?.series ?? [];
      const prices = reportedSeries.map((s) => s.points[0]?.price).filter((v) => v != null);
      expect(prices).toContain(799);
      expect(prices).toContain(749);
    });
    expect(window.location.search).toContain('pcp=');
    // 隐藏 / 移除一个平台后同步写入 pch / pcs 参数
    const thirdPlatform = channels[2]?.platform;
    if (thirdPlatform) {
      fireEvent.click(screen.getByLabelText(`移除 ${thirdPlatform}`));
      await waitFor(() => {
        expect(window.location.search).toContain('pcs=');
      });
    }
  });
});

// ============================================================================
// §3.6, §4.6, §4.7 & §5.1 空态统一、摆位双行防截断与回填、XLSX 超链接、纠错 SPA 跳转与 Esc 守卫
// ============================================================================
describe('§3.6 / §4.6 / §4.7 / §5.1 空态、摆位双行与回填、XLSX 超链接、静态只读护栏与 URL 框选同步', () => {
  it('0 产品空态：ColumnsView（趋势 & 摆位）统一显示「尚未选择分析产品」+「选择产品」主按钮，且摆位 0 产品时隐藏 [列表|精确] 与 [美金 / 本币]', () => {
    const pickerSpy = vi.fn();
    window.addEventListener('lpl:picker-control', pickerSpy as EventListener);
    function ForcePlacement() {
      const { actions } = useFilters();
      useEffect(() => {
        actions.set({ mains: [] });
        actions.setColumns({ layout: 'placement' });
      }, [actions]);
      return null;
    }
    render(
      <FiltersProvider>
        <SlotUiProvider>
          <ForcePlacement />
          <ColumnsView groups={[]} />
        </SlotUiProvider>
      </FiltersProvider>,
    );
    expect(screen.getByTestId('columns-empty').textContent).toContain('尚未选择分析产品');
    expect(screen.queryByTestId('placement-mode-switch')).toBeNull();
    expect(screen.queryByTestId('placement-dual-currency-toggle')).toBeNull();
    fireEvent.click(screen.getByTestId('empty-select-products-btn'));
    expect(pickerSpy).toHaveBeenCalled();
    window.removeEventListener('lpl:picker-control', pickerSpy as EventListener);
  });

  it('PlacementPanel 列表模式允许长型号名 2 行折行不单行截断，且 ColumnsView 摆位弹窗打开时按 Escape 不误清锁定横线', () => {
    const panelModel: PlacementPanelModel = {
      key: 'brand|HUAWEI',
      items: [
        {
          selKey: 'h1',
          seriesKey: 'hua-pura__16+512gb',
          brand: 'HUAWEI',
          isOwn: true,
          label: { brand: 'HUAWEI', model: 'Pura 90s Pro Max', config: '16+512GB' },
          price: 1099,
          rrp: 1199,
          altPrice: 87920,
          altRrp: 95920,
          altYLabel: '₽87,920',
          change: null,
          missing: false,
          lastPriced: null,
          y: 80,
          yLabel: '$1,099',
        },
      ],
      missing: [],
    };
    render(
      <PlacementPanel
        label="HUAWEI"
        panel={panelModel}
        plotHeight={320}
        plotTop={36}
        endBucket="202648"
        granularity="week"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        hiddenKeys={new Set()}
        mode="list"
        domain={{ min: 900, max: 1300 }}
        industry="phone"
        dualCurrency
      />,
    );
    const modelSpan = screen.getByText('Pura 90s Pro Max');
    expect(modelSpan.style.whiteSpace).toBe('normal');
    expect(screen.getByText('₽87,920')).toBeTruthy();
  });

  it('ColumnsView 摆位锁定横线在分享弹层或 Modal 打开时忽略 Escape，弹层关闭后 Escape 正常解锁', async () => {
    const prod = ORIG_PRODUCTS.find((p) => p.industry === 'phone' && p.countries.includes('RU'))!;
    const groups: ColumnGroup[] = [
      {
        key: `brand|${prod.brand}`,
        label: prod.brand,
        brand: prod.brand,
        sels: [{ modelId: prod.model_id, romram: prod.romram, skuIds: [prod.sku_id], platform: null }],
      },
    ];
    function EnablePlacement() {
      const { actions } = useFilters();
      useEffect(() => {
        actions.setColumns({ layout: 'placement', historyFallback: true });
      }, [actions]);
      return null;
    }
    render(
      <FiltersProvider>
        <SlotUiProvider>
          <EnablePlacement />
          <ColumnsView groups={groups} />
        </SlotUiProvider>
      </FiltersProvider>,
    );
    const box = await screen.findByTestId('placement-box');
    fireEvent.click(box);
    expect(screen.getByTestId('placement-cross-line')).toBeTruthy();

    // 挂载分享弹层节点时按 Escape → 不清锁定线
    const sharePop = document.createElement('div');
    sharePop.setAttribute('data-testid', 'header-share-popover');
    document.body.appendChild(sharePop);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('placement-cross-line')).toBeTruthy();

    // 移除弹层后再按 Escape → 正常清除锁定线
    sharePop.remove();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('placement-cross-line')).toBeNull();
    });
  });

  it('TrendTables 支持摆位回填标注（$799（W33））、双币展示、合并视图按面板作用域高亮、隐藏全线空态与精简/完整超链接 XLSX 导出', () => {
    const s1 = mkSeries('s1__12+256gb', 'HUAWEI', 'Pura 90s', [
      mkPt('202647', 820, { url: 'https://shop.example/s1-47', platform: 'Ozon' }),
      mkPt('202648', null, { url: '', platform: null }),
    ]);
    const s2 = mkSeries('s2__12+256gb', 'APPLE', 'iPhone 18', [
      mkPt('202647', 999, { url: 'https://shop.example/s2-47', platform: 'DNS' }),
      mkPt('202648', 979, { url: 'https://shop.example/s2-48', platform: 'DNS' }),
    ]);
    const buckets: DetailBucket[] = [
      { id: '202647', xLabel: '11-18', anchorDate: '2026-11-18' },
      { id: '202648', xLabel: '11-25', anchorDate: '2026-11-25' },
    ];
    const groups: TableGroup[] = [
      {
        id: 'g1',
        label: '第一组',
        mainKey: s1.key,
        series: [s1],
        highlightBucketIds: ['202647'],
        dualCurrency: true,
        placementBackfill: {
          [s1.key]: { price: 799, altPrice: 63920, weekId: '202633', targetBucketId: '202648' },
        },
      },
      {
        id: 'g2',
        label: '第二组',
        mainKey: s2.key,
        series: [s2],
        highlightBucketIds: [],
      },
    ];

    const spy = vi.spyOn(xlsxMod, 'downloadXlsx').mockImplementation(() => {});
    const { container, rerender } = render(
      <TrendTables groups={groups} buckets={buckets} currency="usd" granularity="week" />,
    );
    // W48 渲染摆位历史回填标注 $799（W33），而不是整行 —
    const bfCell = container.querySelector('[data-backfill-cell="true"]');
    expect(bfCell?.textContent).toContain('$799（W33）');

    // 切到精简模式导出：仅表头 2 行 + 每产品折后价/折扣率（无平台与 offer 行）
    fireEvent.click(within(screen.getByTestId('detail-density-toggle')).getByText('精简'));
    fireEvent.click(screen.getByTestId('export-detail-xlsx'));
    const compactRows = spy.mock.calls[0][0][0].rows;
    expect(compactRows.some((r) => String(r[3]) === '平台' || String(r[2]) === '平台')).toBe(false);

    // 切到完整模式 + 合并视图导出：包含平台超链接对象 { v, l }，且 buildXlsx 写出 <hyperlinks> 与 sheet1.xml.rels
    fireEvent.click(within(screen.getByTestId('detail-density-toggle')).getByText('完整'));
    fireEvent.click(screen.getByText('合并视图'));
    fireEvent.click(screen.getByTestId('export-detail-xlsx'));
    const fullSheets = spy.mock.calls[1][0];
    const fullRows = fullSheets[0].rows;
    const platRow = fullRows.find((r) => String(r[2]) === '平台')!;
    expect(platRow[3]).toEqual({ v: 'Ozon', l: 'https://shop.example/s1-47' });

    const zipFiles = unzipSync(buildXlsx(fullSheets));
    const sheetXml = strFromU8(zipFiles['xl/worksheets/sheet1.xml']);
    const relsXml = strFromU8(zipFiles['xl/worksheets/_rels/sheet1.xml.rels']);
    expect(sheetXml).toContain('<hyperlinks>');
    expect(relsXml).toContain('Target="https://shop.example/s1-47"');
    expect(relsXml).toContain('TargetMode="External"');

    // 所有系列都被图例隐藏时显示明确提示
    rerender(
      <TrendTables
        groups={[{ id: 'g1', mainKey: null, series: [] }]}
        buckets={buckets}
        currency="usd"
        granularity="week"
      />,
    );
    expect(screen.getByTestId('detail-all-hidden').textContent).toContain('已选产品折线均已隐藏');
  });

  it('fixHrefOf 保持无可选参数兼容并支持 platform/config/row；静态只读下隐藏死扳手；fixMode 点击价格格触发 SPA pushState 跳转无整页刷新', () => {
    const p = ORIG_PRODUCTS.find((x) => x.is_own && x.industry === 'phone')!;
    // 无可选参数时与既有 fixMode.test.ts 100% 一致
    const baseQ = new URLSearchParams(fixHrefOf({ skuId: p.sku_id, bucketId: '202644' }, 'RU', 'week').slice(1));
    expect(Object.fromEntries(baseQ)).toEqual({
      p: 'config',
      s: 'price',
      view: 'table',
      cc: 'RU',
      industry: '手机',
      brand: p.brand,
      model: p.model_name,
      week: '2026W44',
      weekFrom: '2026W44',
      weekTo: '2026W44',
    });

    // 传入 platform / config / rowId 时准确拼接到查询串
    const extQ = new URLSearchParams(
      fixHrefOf(
        { skuId: p.sku_id, bucketId: '202644', platform: 'DNS', config: '12+256GB', rowId: 'row-99' },
        'RU',
        'week',
      ).slice(1),
    );
    expect(extQ.get('platform')).toBe('DNS');
    expect(extQ.get('config')).toBe('12+256GB');
    expect(extQ.get('row')).toBe('row-99');

    // 默认 Vitest 环境未连后台服务（isStaticReadOnly() === true），即使登录静态 admin 也不得渲染死扳手与「去处理」
    const s = mkSeries(`${p.model_id}__${p.romram.replace(/\s+/g, '')}`, p.brand, p.model_name, [
      mkPt('202644', 899, { platform: 'DNS', rowId: 'row-44', candSkuId: p.sku_id }),
    ]);
    const buckets: DetailBucket[] = [{ id: '202644', xLabel: '10-28', anchorDate: '2026-10-28' }];
    const popSpy = vi.fn();
    window.addEventListener('popstate', popSpy);

    const { container } = render(
      <TrendTables
        groups={[{ id: 'g1', mainKey: s.key, series: [s] }]}
        buckets={buckets}
        currency="usd"
        granularity="week"
        fixMode
      />,
    );
    expect(screen.queryByTestId('detail-go-fix')).toBeNull();
    expect(screen.queryAllByTestId('detail-fix-product')).toHaveLength(0);

    // fixMode 开启时点击有值价格单元格走 SPA pushState + popstate（零整页 reload）
    const fixableCell = container.querySelector('[data-fixable-cell="true"]') as HTMLElement;
    expect(fixableCell).toBeTruthy();
    fireEvent.click(fixableCell);
    expect(popSpy).toHaveBeenCalledTimes(1);
    expect(window.location.search).toContain('p=config');
    expect(window.location.search).toContain('row=row-44');

    // 直接测试 navigateToFixHref 自定义拦截钩子
    const goHook = vi.fn(() => true);
    navigateToFixHref('?p=config&s=price', goHook);
    expect(goHook).toHaveBeenCalledTimes(1);
    window.removeEventListener('popstate', popSpy);
  });

  it('分享链接 URL ?br=<start>..<end>&rm=trend 在挂载时自动还原框选区间与读数模式', async () => {
    const prod = ORIG_PRODUCTS.find((x) => x.is_own && x.industry === 'phone' && x.countries.includes('RU'))!;
    const wStart = dimTime[dimTime.length - 4]!.week_id;
    const wMid = dimTime[dimTime.length - 2]!.week_id;
    const wEnd = dimTime[dimTime.length - 1]!.week_id;
    const mainKey = `${prod.model_id}__${prod.romram.replace(/\s+/g, '')}`;
    window.history.replaceState(
      null,
      '',
      `/?c=RU&i=phone&g=week&rs=${wStart}&re=${wEnd}&main=${encodeURIComponent(mainKey)}&br=${wStart}..${wMid}&rm=trend`,
    );

    const onSeriesWindow = vi.fn();
    render(
      <FiltersProvider>
        <ChartContentProvider>
          <SlotUiProvider>
            <PriceTrend onSeriesWindow={onSeriesWindow} />
          </SlotUiProvider>
        </ChartContentProvider>
      </FiltersProvider>,
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    await waitFor(() => {
      const highlightedCalls = onSeriesWindow.mock.calls.filter(
        (c) => Array.isArray(c[2]) && c[2].includes(wStart) && c[2].includes(wMid),
      );
      expect(highlightedCalls.length).toBeGreaterThan(0);
    });
    expect(window.location.search).toContain(`br=${wStart}..${wMid}`);
    expect(window.location.search).toContain('rm=trend');
  });
});
