// ============================================================
// 图例工具入口（LegendTools）：2026-12-02 Eason「删除这个提示」——入口旁不再出
// 「折线较多（N 条）」。折线再多也只给入口本身；搜索 / 隔离 / 隐藏功能照旧。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Series } from '../../../dataModel/types';
import LegendTools, { type LegendSection } from '../LegendTools';

afterEach(cleanup);

const makeSeries = (key: string, brand: string, label: string): Series => ({
  key,
  isOwn: brand === 'HUAWEI',
  brand,
  label,
  skuIds: ['sku'],
  color: '#1677ff',
  points: [],
  platform: null,
  channelBadge: null,
});

const seriesOf = (n: number): Series[] =>
  Array.from({ length: n }, (_, i) => makeSeries(`s-${i}`, ['HUAWEI', 'APPLE', 'SAMSUNG', 'XIAOMI'][i % 4], `产品 ${i} 12+256GB`));

describe('LegendTools：入口旁不挂提示', () => {
  it('折线 14 条（超过原提示阈值 12）：入口旁没有「折线较多」、没有说明文字，入口自己还在', () => {
    render(<LegendTools series={seriesOf(14)} hiddenKeys={new Set()} onSetHidden={() => {}} onHover={() => {}} />);
    const root = screen.getByTestId('legend-tools');
    expect(screen.queryByText(/折线较多/)).toBeNull();
    expect(root.querySelector('[role="note"]')).toBeNull();
    const entry = screen.getByRole('button', { name: '图例' });
    expect(root.contains(entry)).toBe(true);
    expect(root.children.length).toBe(1);
  });

  it('提示删了功能不减：打开后清单仍列全部 14 条，可搜索', async () => {
    render(<LegendTools series={seriesOf(14)} hiddenKeys={new Set()} onSetHidden={() => {}} onHover={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: '图例' }));
    await waitFor(() => expect(screen.getAllByTestId('legend-row').length).toBe(14));
    expect(screen.queryByText(/折线较多/)).toBeNull();
  });

  it('产品组模式：按产品组分类并标「主」；支持单图隐藏、已隐藏图表按张恢复、只看本组与全部显示', async () => {
    const sMain1 = makeSeries('own-huawei-pura-80__12+256GB', 'HUAWEI', 'Huawei Pura 80 12+256GB');
    const sCompShared = makeSeries('cmp-apple-iphone-17__256GB', 'APPLE', 'Apple iPhone 17 256GB');
    const sMain2 = makeSeries('own-huawei-mate-80__16+512GB', 'HUAWEI', 'Huawei Mate 80 16+512GB');
    const sections: LegendSection[] = [
      { key: 'g1', title: 'Pura 80', brand: 'HUAWEI', items: [sMain1, sCompShared], mainSeriesKey: sMain1.key, chartHidden: true },
      { key: 'g2', title: 'Mate 80', brand: 'HUAWEI', items: [sMain2, sCompShared], mainSeriesKey: sMain2.key, chartHidden: true },
      { key: 'g3', title: 'Pura 80 Ultra', brand: 'HUAWEI', items: [sCompShared], mainSeriesKey: null, chartHidden: false, chartHideDisabled: true },
    ];
    const onSetHidden = vi.fn();
    const onToggleChartHidden = vi.fn();
    const onIsolateChart = vi.fn();
    const onShowAllCharts = vi.fn();

    render(
      <LegendTools
        series={[sMain1, sCompShared, sMain2]}
        sections={sections}
        sectionKind="group"
        hiddenKeys={new Set([sMain1.key])}
        onSetHidden={onSetHidden}
        onToggleChartHidden={onToggleChartHidden}
        onIsolateChart={onIsolateChart}
        onShowAllCharts={onShowAllCharts}
        onHover={() => {}}
      />,
    );

    const trigger = screen.getByTestId('legend-tools-trigger');
    expect(trigger.textContent).toContain('隐藏 2 图');
    fireEvent.click(trigger);

    const hiddenStrip = await screen.findByTestId('legend-hidden-charts');
    expect(within(hiddenStrip).getByTestId('legend-restore-chart-g1')).toBeTruthy();
    expect(within(hiddenStrip).getByTestId('legend-restore-chart-g2')).toBeTruthy();
    expect(within(hiddenStrip).queryByTestId('legend-restore-chart-g3')).toBeNull();

    // 按产品组分类展示（3 个截面），不再按「Apple / Huawei」品牌拆组
    const renderedSections = screen.getAllByTestId('legend-section');
    expect(renderedSections).toHaveLength(3);
    expect(screen.queryByRole('button', { name: /只看 Apple/ })).toBeNull();
    expect(screen.getByText(/3 组 · 共 3 条/)).toBeTruthy();
    expect(within(renderedSections[2]).getByTestId('legend-chart-toggle-g3')).toHaveProperty('disabled', true);

    // 逐张恢复 g1
    fireEvent.click(within(hiddenStrip).getByTestId('legend-restore-chart-g1'));
    expect(onToggleChartHidden).toHaveBeenCalledWith('g1');

    // 只看本组 g2
    fireEvent.click(screen.getByTestId('legend-chart-isolate-g2'));
    expect(onIsolateChart).toHaveBeenCalledWith('g2');

    // 全部显示同时清折线与恢复图表
    fireEvent.click(screen.getByTestId('legend-show-all'));
    expect(onSetHidden).toHaveBeenCalledWith(new Set());
    expect(onShowAllCharts).toHaveBeenCalledTimes(1);
  });

  it('图例顶部快捷小按钮「隐藏对比产品」：传入 onToggleOnlyMain 时呈现在操作行并随 onlyMainActive 切换按压态，未传时不渲染', async () => {
    const onToggleOnlyMain = vi.fn();
    const { rerender } = render(
      <LegendTools
        series={seriesOf(4)}
        hiddenKeys={new Set()}
        onSetHidden={() => {}}
        onHover={() => {}}
        onlyMainActive={false}
        onToggleOnlyMain={onToggleOnlyMain}
      />,
    );
    fireEvent.click(screen.getByTestId('legend-tools-trigger'));
    const btn = await screen.findByTestId('legend-only-main-toggle');
    expect(btn.textContent).toBe('隐藏对比产品');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(btn);
    expect(onToggleOnlyMain).toHaveBeenCalledTimes(1);

    rerender(
      <LegendTools
        series={seriesOf(4)}
        hiddenKeys={new Set(['s-1', 's-2', 's-3'])}
        onSetHidden={() => {}}
        onHover={() => {}}
        onlyMainActive
        onToggleOnlyMain={onToggleOnlyMain}
      />,
    );
    expect(screen.getByTestId('legend-only-main-toggle').getAttribute('aria-pressed')).toBe('true');

    rerender(
      <LegendTools
        series={seriesOf(4)}
        hiddenKeys={new Set()}
        onSetHidden={() => {}}
        onHover={() => {}}
      />,
    );
    expect(screen.queryByTestId('legend-only-main-toggle')).toBeNull();
  });
});
