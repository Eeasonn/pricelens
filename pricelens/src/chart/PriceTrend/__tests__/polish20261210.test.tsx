// ============================================================
// 2026-12-10 八项体验打磨回归（Eason 全量拍板）：
//  1) 次级配置（穿戴材质+网络制式 / 平板网络制式）扁平化拼入最后一层配置（romram），无独立次级药丸
//  2) 季度图不再渲染「生命周期 −X%」行
//  3) 多款我司产品对标同一竞品的不同规格时不再互斥，「全选对标」可一次全中并可取消
//  4) 按档位左侧档位列缩窄（62px）、去数量（X/Y）、档位文案按 ~ 折行；行尾 +对标 / ✓对标 悬停就地切换不挤产品名
//  5) 统一底部数值卡（tipBand="bottom"）紧跟时间轨下方（DOM 顺序：图 → 时间轨 → 底部卡），无滚动条、全量行展开
//  6) 区间框选生效时冻结图内单周悬停（不再弹出 tip-main 或把底部卡切回单周），并在工具行显性呈现「区间极差 / 区间涨跌」
//  7) Y 轴顶部外缘激进收紧，消除曲线上方大片空白
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { ReactElement } from 'react';
import { dimProduct } from '../../../data';
import { buildProductTree } from '../../../components/ProductCascader/tree';
import { productSelectionOfSeriesKey } from '../../../state/urlSync';
import { FiltersProvider } from '../../../state/FiltersContext';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import ProductPickerFlyout from '../../../components/ProductPicker/ProductPickerModal';
import Chart from '../Chart';
import ChartToolRow, { RangeSyncToggle } from '../ChartToolRow';
import { computeYAxis } from '../helpers';
import { waitForGeom } from './chartTestUtils';
import type { Series } from '../../../dataModel/types';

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
    setTimeout(() => this.cb([{ target: el, contentRect: { width: 900 } } as ResizeObserverEntry], this as unknown as ResizeObserver), 0);
  }
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ROStub;
}

const mkSeries = (key: string, brand: string, label: string, prices: number[], isOwn = false): Series => ({
  key,
  isOwn,
  brand,
  label,
  skuIds: [`${key}-sku`],
  color: isOwn ? '#c7000b' : '#2563eb',
  points: prices.map((price, i) => ({
    bucketId: `2026${String(40 + i).padStart(2, '0')}`,
    xLabel: `10-0${i + 1}`,
    anchorDate: `2026-10-0${i + 1}`,
    rrp: price + 50,
    price,
    missing: false,
    offer: null,
    url: '',
    shopName: null,
  })),
  platform: null,
  channelBadge: null,
});

const mkQuarterSeries = (key: string, brand: string, label: string, prices: number[]): Series => ({
  key,
  isOwn: true,
  brand,
  label,
  skuIds: [`${key}-sku`],
  color: '#c7000b',
  points: prices.map((price, i) => ({
    bucketId: `2026Q${i + 1}`,
    xLabel: `2026Q${i + 1}`,
    anchorDate: `2026-0${i * 3 + 1}-15`,
    rrp: price + 50,
    price,
    missing: false,
    offer: null,
    url: '',
    shopName: null,
  })),
  platform: null,
  channelBadge: null,
});

afterEach(() => {
  cleanup();
  window.localStorage?.clear?.();
  window.sessionStorage?.clear?.();
  window.history.replaceState(null, '', '/');
});

describe('2026-12-10 八项体验打磨回归', () => {
  it('1) 次级配置扁平化：穿戴材质/制式与平板制式并入最后一层 romram，无独立次级配置且未编码 + 链接可还原', () => {
    expect(dimProduct.every((p) => p.color === '—')).toBe(true);
    const wearableTree = buildProductTree('wearable', 'RU');
    const wearableConfigs = wearableTree.flatMap((b) => b.series.flatMap((s) => s.models.flatMap((m) => m.romrams)));
    expect(wearableConfigs.length).toBeGreaterThan(0);
    expect(wearableConfigs.every((r) => r.selectableColors.length === 0)).toBe(true);
    expect(wearableConfigs.some((r) => /\/.*(aluminium|titanium|stainless|蓝牙|LTE|eSIM|蜂窝)/i.test(r.romram))).toBe(true);

    const tabletTree = buildProductTree('tablet', 'RU');
    const tabletConfigs = tabletTree.flatMap((b) => b.series.flatMap((s) => s.models.flatMap((m) => m.romrams)));
    expect(tabletConfigs.every((r) => r.selectableColors.length === 0)).toBe(true);
    expect(tabletConfigs.some((r) => /\+\d+GB\s*\/\s*(WiFi|蜂窝|5G)/i.test(r.romram))).toBe(true);

    // 未编码 '+' 被解码成空格时，带「 / WiFi」后缀的平板配置也能精确命中
    const tabWithPlus = dimProduct.find((p) => p.industry === 'tablet' && /\d+\+\d+/.test(p.romram) && p.romram.includes('/'));
    expect(tabWithPlus).toBeDefined();
    const cc = tabWithPlus!.countries[0];
    const resolved = productSelectionOfSeriesKey(`${tabWithPlus!.model_id}__${tabWithPlus!.romram.replace(/\+/g, ' ')}`, cc);
    expect(resolved?.romram).toBe(tabWithPlus!.romram);
  });

  it('2) 季度图取消「生命周期 −X%」标注', async () => {
    const s = mkQuarterSeries('own-hua-watch__46mm', 'HUAWEI', 'Watch GT 7 Pro 46mm', [500, 460, 420, 390]);
    const { container } = render(
      <Chart
        series={[s]}
        granularity="quarter"
        currency="usd"
        priceTypes={{ discounted: true, rrp: false }}
        gridLeft={200}
        gridTop={24}
        showXLabels
        tipMode="wow"
        nameZoneWidth={188}
        lineShape="smooth"
      /> as ReactElement,
    );
    await waitForGeom(container);
    expect(container.textContent).not.toContain('生命周期');
  });

  it('3 & 4) 穿戴多品对标不再互斥（全选对标可一次全中）+ 档位列收窄无数量 + 行尾悬停换位容器', async () => {
    window.history.replaceState(null, '', '/?p=dashboard&c=RU&i=wearable');
    render(
      <AntdApp>
        <FiltersProvider>
          <SlotUiProvider>
            <ProductPickerFlyout open onOpenChange={() => undefined}>
              <button type="button">产业与产品</button>
            </ProductPickerFlyout>
          </SlotUiProvider>
        </FiltersProvider>
      </AntdApp>,
    );
    await screen.findByTestId('group-card-list');
    // 列表态：无「点这里继续按档位或按产品选品」冗余提示，最小宽度已放宽至 560px
    const dialog = screen.getByTestId('product-picker-dropdown');
    expect(dialog.style.minWidth).toContain('560px');
    expect(dialog.textContent ?? '').not.toContain('点这里继续按档位或按产品选品');
    // 点击第一张产品组顶栏「编辑」并切到按档位编辑态
    fireEvent.click(within(screen.getAllByTestId('group-card')[0]).getByTestId('group-edit'));
    fireEvent.click(screen.getByRole('radio', { name: '按档位' }));
    const board = await screen.findByTestId('tier-board');

    // 4a) 左侧档位轴列宽收窄至 62 + tierGap(8) = 70px（旧 98 + 8 = 106px），不显示 X/Y 计数
    const axisCol = within(board).getByTestId('tier-axis-col');
    expect(axisCol.style.width).toBe('70px');
    expect(axisCol.textContent ?? '').not.toMatch(/\d+\/\d+/);

    // 4b) 默认开启「自动带出对标」下全选 Huawei 整列，多款我司穿戴对标同一竞品不同规格互不覆盖，全部带齐
    expect(screen.queryByTestId('picker-rec-toggle')).toBeNull();
    expect(screen.getByTestId('ws-auto-bench').getAttribute('aria-checked')).toBe('true');
    const huaweiSelectAll = within(within(board).getAllByTestId('tier-col-head')[0]).getByTestId('tier-col-select-all');
    fireEvent.click(huaweiSelectAll);

    // 4c) 已全中对标的行拥有悬停切换结构，按钮为简洁「对标」（无 ✓ / +，且价格旁无勾号图标）
    const swapRows = board.querySelectorAll('.lpl-picker-row.has-bench-swap');
    expect(swapRows.length).toBeGreaterThan(0);
    const doneButtons = within(board).getAllByTestId('tier-row-bench-done');
    expect(doneButtons.length).toBeGreaterThan(0);
    expect(doneButtons.every((b) => b.textContent === '竞品')).toBe(true);
    expect(within(board).queryByTestId('tier-row-bench-indicator')).toBeNull();
  });

  it('5 & 6) 统一底部数值卡紧跟时间轨下方、无滚动条；区间模式下冻结图内悬停且工具行出显性切换', async () => {
    const own = mkSeries('own-watch-1__46mm', 'HUAWEI', 'Huawei Watch Ultimate 2', [700, 680, 640, 660, 620], true);
    const cmp = mkSeries('cmp-apple-1__46mm', 'APPLE', 'Apple Watch Ultra 4', [1200, 1180, 1150, 1170, 1120], false);
    const onRangeMode = vi.fn();
    const onBrushChange = vi.fn();
    const onRangeSync = vi.fn();

    const { container } = render(
      <div>
        <ChartToolRow
          settings={<span />}
          display={<span />}
          rangeSync={<RangeSyncToggle active onToggle={onRangeSync} />}
        />
        <Chart
          series={[own, cmp]}
          granularity="week"
          currency="usd"
          priceTypes={{ discounted: true, rrp: false }}
          gridLeft={200}
          gridTop={24}
          showXLabels
          tipMode="wow"
          tipBand="bottom"
          timeTrackSlot={<div data-testid="probe-time-track">TRACK</div>}
          nameZoneWidth={188}
          lineShape="smooth"
          brush={[1, 3]}
          rangeMode="extreme"
          onRangeMode={onRangeMode}
          onBrushChange={onBrushChange}
        />
      </div> as ReactElement,
    );
    await waitForGeom(container);

    // 6a) 工具行不再堆叠区间读数切换条，改在「阶梯｜平滑」右侧放独立的「框选同步」开关（方案 B：按需显露 + 简短白话名）
    expect(screen.queryByTestId('toolbar-range-control')).toBeNull();
    const syncBtn = screen.getByTestId('range-sync-toggle');
    expect(syncBtn.textContent).toContain('框选同步');
    expect(syncBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(syncBtn);
    expect(onRangeSync).toHaveBeenCalledTimes(1);

    // 5) DOM 顺序：时间轨在底部数值卡之前；无列顶带
    expect(screen.queryByTestId('tip-top-band')).toBeNull();
    const track = screen.getByTestId('probe-time-track');
    const bottomBand = screen.getByTestId('tip-bottom-band');
    expect(track.compareDocumentPosition(bottomBand) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 6b) 区间态下移动鼠标进入图区，底部卡片锁死在区间摘要（不跳单周数值、不弹浮卡），且底部卡片独立切换读数方式与清除选区
    const rangeCard = within(bottomBand).getByTestId('range-summary-card');
    expect(rangeCard).toBeTruthy();
    fireEvent.click(within(rangeCard).getByRole('button', { name: '区间涨跌' }));
    expect(onRangeMode).toHaveBeenCalledWith('trend');
    const clearBtn = within(rangeCard).getByRole('button', { name: '清除区间选择' });
    expect(clearBtn.classList.contains('lpl-hit')).toBe(true);
    fireEvent.click(clearBtn);
    expect(onBrushChange).toHaveBeenCalledWith(null, true);
    const chartHost = container.querySelector('[data-testid="smooth-price-lines"]')?.parentElement as HTMLElement;
    fireEvent.mouseMove(chartHost, { clientX: 450, clientY: 160 });
    expect(within(bottomBand).getByTestId('range-summary-card')).toBeTruthy();
    expect(within(bottomBand).queryByTestId('tip-row')).toBeNull();
    expect(document.querySelector('[data-testid="tip-main"]')).toBeNull();
  });

  it('7) Y 轴顶部外缘激进收紧：150..1027 曲线顶上留白压缩至 < 5%（旧版 1200 留白 14.4%）', () => {
    const s1 = mkSeries('a', 'HUAWEI', 'A', [150, 180, 220], true);
    const s2 = mkSeries('b', 'HUAWEI', 'B', [900, 1027, 980], true);
    const scale = computeYAxis({
      series: [s1, s2],
      priceTypes: { discounted: true, rrp: false },
      sliderScale: 1,
      perUsd: 1,
      allowBreak: false,
    });
    expect(scale.max).toBeLessThanOrEqual(1050);
    const topBlankRatio = (scale.max - 1027) / (scale.max - scale.min);
    expect(topBlankRatio).toBeLessThan(0.05);
  });
});
