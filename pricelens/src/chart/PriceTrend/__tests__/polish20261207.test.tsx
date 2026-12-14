// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import TrendTables from '../TrendTables';
import SplitTimeTrack from '../SplitTimeTrack';
import { useCardDragReorder } from '../useCardDragReorder';
import { useTopEscClose } from '../../../components/ProductPicker/pickerBits';
import { selectedProductsOf } from '../selectedProducts';
import PlatformCompareView from '../PlatformCompareView';
import { ChartContentProvider } from '../../../state/chartContent';
import { dimProduct } from '../../../data';
import type { DetailBucket, TableGroup } from '../tableModel';
import type { CurrencyMode, Granularity, Series, SeriesPoint } from '../../../dataModel/types';
import type { FiltersActions, MainProduct } from '../../../state/filtersTypes';
import type { Bucket } from '../helpers';
import type { XlsxSheet } from '../../../dataModel/xlsx';

const harness = vi.hoisted(() => ({
  mains: [] as MainProduct[],
  countryCode: 'AE',
  xlsxCalls: [] as { sheets: XlsxSheet[]; file: string }[],
}));

vi.mock('../../../dataModel/xlsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/xlsx')>();
  return {
    ...actual,
    downloadXlsx: (sheets: XlsxSheet[], file: string) => {
      harness.xlsxCalls.push({ sheets, file });
    },
  };
});

vi.mock('../../../dataModel/aggregate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/aggregate')>();
  return {
    ...actual,
    buildSeries: (q: { groups: { modelId: string; romram: string; skuIds: string[] }[] }) =>
      q.groups.map((g, i) => ({
        key: `${g.modelId}__${g.romram}`,
        isOwn: i === 0,
        brand: 'HUAWEI',
        label: `${g.modelId} ${g.romram}`,
        skuIds: g.skuIds,
        color: '#4c78a8',
        points: [
          { bucketId: '202646', xLabel: '11-11', anchorDate: '2026-11-11', rrp: 1200, price: 999, missing: false, offer: null, url: '', shopName: null, channelName: 'DNS' },
          { bucketId: '202647', xLabel: '11-18', anchorDate: '2026-11-18', rrp: 1200, price: 950, missing: false, offer: null, url: '', shopName: null, channelName: 'DNS' },
        ],
        platform: null,
        channelBadge: null,
      })),
  };
});

vi.mock('../../../state/FiltersContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../state/FiltersContext')>();
  const noop = () => undefined;
  const actions = new Proxy({}, { get: () => noop }) as FiltersActions;
  return {
    ...actual,
    useFilters: () => ({
      state: {
        ...actual.defaultFilters,
        countryCode: harness.countryCode,
        mains: harness.mains,
      },
      actions,
    }),
  };
});

vi.mock('../Chart', () => ({
  tipTopBandHeightOf: (rows: number) => 44 + 18 * Math.max(1, rows),
  default: () => <div data-testid="chart-stub" />,
}));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
  harness.xlsxCalls.length = 0;
  harness.mains = [];
  document.querySelectorAll('.ant-modal-root').forEach((n) => n.remove());
});

const mkPt = (bucketId: string, xLabel: string, price: number | null, rrp: number | null, url = ''): SeriesPoint => ({
  bucketId,
  xLabel,
  anchorDate: `2026-${xLabel}`,
  rrp,
  price,
  missing: price == null && rrp == null,
  offer: null,
  url,
  shopName: 'Shop',
  channelName: 'DNS',
});

describe('useCardDragReorder · 指针拖拽与 Escape 恢复', () => {
  function DragHarness({
    onReorder,
    onRestore,
  }: {
    onReorder: (from: string, to: string) => void;
    onRestore: (orig: string[]) => void;
  }) {
    const [order, setOrder] = useState(['c1', 'c2', 'c3']);
    const drag = useCardDragReorder({
      keys: order,
      onReorder: (from, to) => {
        onReorder(from, to);
        setOrder((prev) => {
          const next = [...prev];
          const fi = next.indexOf(from);
          const ti = next.indexOf(to);
          if (fi >= 0 && ti >= 0) next.splice(ti, 0, next.splice(fi, 1)[0]);
          return next;
        });
      },
      onRestoreOrder: (orig) => {
        onRestore(orig);
        setOrder(orig);
      },
    });
    return (
      <div data-testid="drag-list">
        {order.map((k) => (
          <div key={k} data-testid={`card-${k}`} ref={drag.setCardRef(k)}>
            <div data-testid={`handle-${k}`} {...drag.dragHandleProps(k)}>
              {k}
            </div>
          </div>
        ))}
      </div>
    );
  }

  it('越过邻卡中线触发重排；拖动中按 Escape 回退初始顺序', () => {
    const onReorder = vi.fn();
    const onRestore = vi.fn();
    render(<DragHarness onReorder={onReorder} onRestore={onRestore} />);
    const mockRect = (el: HTMLElement, left: number): void => {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        left,
        right: left + 100,
        top: 0,
        bottom: 40,
        width: 100,
        height: 40,
        x: left,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect);
    };
    mockRect(screen.getByTestId('card-c1'), 0);
    mockRect(screen.getByTestId('card-c2'), 110);
    mockRect(screen.getByTestId('card-c3'), 220);

    const handle = screen.getByTestId('handle-c1');
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 50 });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 170 }));
    });
    expect(onReorder).toHaveBeenCalledWith('c1', 'c2');

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onRestore).toHaveBeenCalledWith(['c1', 'c2', 'c3']);
  });
});

describe('SplitTimeTrack · 窄窗手把外移与对称 delta 拖动', () => {
  const WEEKS = Array.from({ length: 30 }, (_, i) => `2026${String(i + 1).padStart(2, '0')}`);

  it('窄窗 (<28px) 添加 is-narrow-start / is-narrow-end，左右手柄均为对称增量换算', () => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(300);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 300,
      bottom: 28,
      width: 300,
      height: 28,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const onChange = vi.fn();
    const { container } = render(
      <SplitTimeTrack ids={WEEKS} lo={0} hi={29} s={20} e={21} granularity="week" onChange={onChange} />,
    );
    // width=300, (2/30)*300 = 20px < 28px -> narrowWindow
    const startHandle = container.querySelector('.lpl-split-track-handle.is-narrow-start') as HTMLElement;
    const endHandle = container.querySelector('.lpl-split-track-handle.is-narrow-end') as HTMLElement;
    expect(startHandle).toBeTruthy();
    expect(endHandle).toBeTruthy();

    onChange.mockClear();
    fireEvent.pointerDown(startHandle, { pointerId: 2, button: 0, clientX: 200 });
    fireEvent.pointerMove(startHandle, { pointerId: 2, clientX: 180 }); // -20px -> -2 格 -> 18
    expect(onChange).toHaveBeenLastCalledWith(18, 21);
    fireEvent.pointerUp(startHandle, { pointerId: 2, clientX: 180 });

    onChange.mockClear();
    fireEvent.pointerDown(endHandle, { pointerId: 3, button: 0, clientX: 220 });
    fireEvent.pointerMove(endHandle, { pointerId: 3, clientX: 240 }); // +20px -> +2 格 -> 23
    expect(onChange).toHaveBeenLastCalledWith(20, 23);
  });
});

describe('useTopEscClose · 模态框内浮层分层关闭', () => {
  function PopChild({ open, onClose }: { open: boolean; onClose: () => void }) {
    useTopEscClose(open, onClose);
    return null;
  }

  it('在已打开的可见 ant-modal 内打开 Popover，Esc 优先关闭内层 Popover；叠第二个 Modal 时阻塞', () => {
    const addModal = () => {
      const root = document.createElement('div');
      root.className = 'ant-modal-root';
      const wrap = document.createElement('div');
      wrap.className = 'ant-modal-wrap';
      root.appendChild(wrap);
      document.body.appendChild(root);
      return root;
    };
    addModal(); // 1 visible modal open BEFORE Popover opens (e.g. DrillModal)
    const onClose = vi.fn();
    render(<PopChild open onClose={onClose} />);

    // Add second modal AFTER Popover opens -> blocks Esc
    const upper = addModal();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    // Remove second modal -> back inside the 1st modal -> Esc closes Popover
    upper.remove();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('TrendTables · 回归验证（RRP/排序/独立窗/跨年/外链兜底/单产品隐藏基准）', () => {
  const own: Series = {
    key: 'own__12+256',
    isOwn: true,
    brand: 'HUAWEI',
    label: 'Main Model 12+256',
    skuIds: ['s0'],
    color: '#c7000b',
    points: [mkPt('202552', '12-24', 1000, 1200, 'https://fallback.example/main'), mkPt('202601', '01-01', 1000, 1200, '')],
  };
  const cmpA: Series = {
    key: 'cmpA__12+256',
    isOwn: false,
    brand: 'APPLE',
    label: 'Cmp A 12+256',
    skuIds: ['s1'],
    color: '#111',
    points: [mkPt('202552', '12-24', 1100, 1500), mkPt('202601', '01-01', 1100, 1500)], // price 1100, diff +10%, disc -26.7%
  };
  const cmpB: Series = {
    key: 'cmpB__12+256',
    isOwn: false,
    brand: 'SAMSUNG',
    label: 'Cmp B 12+256',
    skuIds: ['s2'],
    color: '#222',
    points: [mkPt('202552', '12-24', 1300, 1320), mkPt('202601', '01-01', 1300, 1320)], // price 1300, diff +30%, disc -1.5%
  };
  const buckets: DetailBucket[] = [
    { id: '202552', xLabel: '12-24', anchorDate: '2025-12-24' },
    { id: '202601', xLabel: '01-01', anchorDate: '2026-01-01' },
  ];

  it('跨年/W01 表头带年份，prodUrl 无最新链接时回退较早有效链接', () => {
    render(<TrendTables groups={[{ id: 'g1', mainKey: own.key, series: [own, cmpA] }]} buckets={buckets} currency={'usd' as CurrencyMode} granularity={'week' as Granularity} />);
    expect(document.querySelector('[data-bucket-col="202552"]')?.textContent).toBe('2025W5212-24');
    expect(document.querySelector('[data-bucket-col="202601"]')?.textContent).toBe('2026W101-01');
    const prodLink = document.querySelector('a.tt-prod-link');
    expect(prodLink?.getAttribute('href')).toBe('https://fallback.example/main');
  });

  it('仅选中 RRP 时价差按 RRP 计算，精简模式显 RRP 且隐折后价', () => {
    const groups: TableGroup[] = [{ id: 'g1', mainKey: own.key, series: [own, cmpB] }];
    const { container } = render(
      <TrendTables
        groups={groups}
        buckets={buckets}
        currency={'usd' as CurrencyMode}
        granularity={'week' as Granularity}
        priceTypes={{ discounted: false, rrp: true }}
      />,
    );
    const basePrices = screen.getAllByTestId('diff-base-price');
    expect(basePrices.length).toBeGreaterThan(0);
    expect(basePrices[0].textContent).toBe('1,200');
    // (1320 - 1200) / 1200 = +10.0%
    expect(within(container).getAllByText('+10.0%').length).toBeGreaterThan(0);
    expect(within(container).queryByText('折后价')).toBeNull();
    expect(within(container).getAllByText('RRP').length).toBeGreaterThan(0);

    fireEvent.click(within(screen.getByTestId('detail-density-toggle')).getByText('精简'));
    expect(within(container).getAllByText('RRP').length).toBeGreaterThan(0);
    expect(within(container).queryByText('折后价')).toBeNull();
    expect(within(container).queryByText('平台')).toBeNull();
  });

  it('明细工具条不再展示「默认序」排序下拉，保持主品置顶的原序呈现', async () => {
    render(
      <TrendTables
        groups={[{ id: 'g1', mainKey: own.key, series: [own, cmpA, cmpB] }]}
        buckets={buckets}
        currency={'usd' as CurrencyMode}
        granularity={'week' as Granularity}
      />,
    );
    expect(screen.queryByTestId('detail-sort-select')).toBeNull();
    const links = Array.from(document.querySelectorAll('[role="table"] [role="rowheader"]')).map((el) => el.textContent ?? '');
    const ownIdx = links.findIndex((t) => t.includes('Main Model'));
    const cmpAIdx = links.findIndex((t) => t.includes('Cmp A'));
    const cmpBIdx = links.findIndex((t) => t.includes('Cmp B'));
    expect(ownIdx).toBeGreaterThanOrEqual(0);
    expect(ownIdx).toBeLessThan(cmpAIdx);
    expect(cmpAIdx).toBeLessThan(cmpBIdx);
  });

  it('独立时间窗 group.buckets 出标并切换列；单系列组隐藏基准切换', () => {
    const indBuckets: DetailBucket[] = [{ id: '202601', xLabel: '01-01', anchorDate: '2026-01-01' }];
    const ownSingle: Series = { ...own, points: [mkPt('202601', '01-01', 1000, 1200)] };
    render(
      <TrendTables
        groups={[{ id: 'g1', mainKey: own.key, series: [ownSingle], buckets: indBuckets }]}
        buckets={buckets}
        currency={'usd' as CurrencyMode}
        granularity={'week' as Granularity}
        baselineEditable
        onBaselineChange={() => {}}
      />,
    );
    expect(screen.getByTestId('detail-independent-win')).toBeTruthy();
    expect(document.querySelector('[data-bucket-col="202552"]')).toBeNull();
    expect(document.querySelector('[data-bucket-col="202601"]')).toBeTruthy();
    expect(screen.queryByTestId('detail-baseline')).toBeNull();
  });
});

describe('selectedProductsOf & PlatformCompareView 表格导出', () => {
  it('selectedProductsOf 保留 skuIds；PlatformCompareView 渲染紧凑价格表与导出 Excel', () => {
    const sample = dimProduct[0];
    harness.countryCode = sample.countries[0] ?? 'AE';
    const card: MainProduct = {
      id: 'c1',
      main: { modelId: sample.model_id, romram: sample.romram, skuIds: [sample.sku_id], platform: null },
      compares: [],
    };
    const picked = selectedProductsOf([card]);
    expect(picked[0].skuIds).toEqual([sample.sku_id]);

    harness.mains = [card];
    const bks: Bucket[] = [
      { id: '202646', xLabel: '11-11' },
      { id: '202647', xLabel: '11-18' },
    ];
    render(
      <ChartContentProvider>
        <PlatformCompareView
          preset={null}
          buckets={bks}
          win={{ s: 0, e: 1 }}
          filterBounds={[0, 1]}
          adjusting={false}
          onWindowChange={() => {}}
          onAdjusting={() => {}}
          sliderScale={1}
          onSliderScale={() => {}}
          showYTicks
          onShowYTicks={() => {}}
          showTiers={false}
          onShowTiers={() => {}}
          lineShape="smooth"
          onLineShape={() => {}}
          carrySingleGap={false}
          onCarryGapOn={() => {}}
          labelMode="compact"
          onLabelMode={() => {}}
          tipMode="wow"
          onTipMode={() => {}}
          priceTypes={{ discounted: true, rrp: false }}
          onPriceTypeToggle={() => {}}
          promoBandsOn={false}
          onPromoBandsOn={() => {}}
          offersOn={false}
          onOffersOn={() => {}}
          changeThreshold={null}
          onChangeThreshold={() => {}}
        />
      </ChartContentProvider>,
    );
    expect(screen.getByTestId('platform-compare-table')).toBeTruthy();
    fireEvent.click(screen.getByTestId('export-platform-xlsx'));
    expect(harness.xlsxCalls).toHaveLength(1);
    const sheet = harness.xlsxCalls[0].sheets[0];
    expect(sheet.name).toBe('平台价格对比');
    expect(sheet.headerRows).toBe(2);
    expect(sheet.merges).toEqual([
      { s: { r: 0, c: 0 }, e: { r: 1, c: 0 } },
      { s: { r: 0, c: 1 }, e: { r: 1, c: 1 } },
    ]);
    expect(sheet.rows[0]).toEqual(['平台', '价格类型', '2026W46', '2026W47']);
    expect(sheet.rows[1]).toEqual(['', '', '11-11', '11-18']);
  });
});
