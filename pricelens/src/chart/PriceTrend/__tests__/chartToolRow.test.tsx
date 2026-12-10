// ============================================================
// 工具行归一（2026-12-02 Eason：「现在不同显示模式下这一栏的功能完全不一样，位置也不一样；
// 这是不合理的」；第九轮：「这个居右，放在图例左边」「轴同步还是放在轴旁边比较合理」；
// 第十轮：「设置齿轮放到显示的左侧去放置」）：
// · ChartToolRow：产品组（合并图 / 分图）与品牌分列共用同一条工具行，槽位顺序固定、空槽不占位；
//   齿轮在最左（显示左侧）；翻页在右簇（靠右）、紧挨图例左边；没有「轴同步」槽；
// · ChartToolbar ⋮：大促档期与促销权益各自独立成项（品牌图只接大促档期）。
// 两种视图各自的接线断言在 round6.agentA.test.tsx「工具行归一」段。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ChartToolRow from '../ChartToolRow';
import ChartToolbar from '../ChartToolbar';

afterEach(cleanup);

const markers = (container: HTMLElement): (string | null)[] =>
  Array.from(container.querySelectorAll('[data-testid^="s-"]')).map((el) => el.getAttribute('data-testid'));

describe('ChartToolRow：两种显示模式共用同一条工具行', () => {
  it('槽位顺序固定：齿轮 → 显示 → 形态 → 折线样式 ‖ 右簇（靠右）显示全部 → 翻页 → 图例 → 缺周沿用 → ⋮', () => {
    render(
      <ChartToolRow
        gear={<span data-testid="s-gear" />}
        display={<span data-testid="s-display" />}
        form={<span data-testid="s-form" />}
        settings={<span data-testid="s-settings" />}
        showAll={<span data-testid="s-show-all" />}
        pager={<span data-testid="s-pager" />}
        legend={<span data-testid="s-legend" />}
        carryGap={<span data-testid="s-carry-gap" />}
        more={<span data-testid="s-more" />}
      />,
    );
    expect(markers(screen.getByTestId('chart-tool-row'))).toEqual([
      's-gear', 's-display', 's-form', 's-settings', 's-show-all', 's-pager', 's-legend', 's-carry-gap', 's-more',
    ]);
    // 齿轮槽在最左（显示之前），右五项同在右簇（靠右一簇）：翻页紧挨图例左边，缺周沿用紧挨图例右边
    const right = screen.getByTestId('chart-tool-right');
    expect(Array.from(right.children).map((el) => el.getAttribute('data-testid'))).toEqual(['s-show-all', 's-pager', 's-legend', 's-carry-gap', 's-more']);
    expect(right.style.marginLeft).toBe('auto');
    expect(screen.getByTestId('chart-tool-gear').firstElementChild).toBe(screen.getByTestId('s-gear'));
    expect(screen.getByTestId('chart-tool-settings').firstElementChild).toBe(screen.getByTestId('s-settings'));
    expect(right.contains(screen.getByTestId('chart-tool-gear'))).toBe(false);
    expect(right.contains(screen.getByTestId('chart-tool-settings'))).toBe(false);
  });

  it('没有「显示全部」时翻页是右簇第一项：翻页 → 图例 → 缺周沿用 → ⋮', () => {
    render(
      <ChartToolRow
        display={<span data-testid="s-display" />}
        pager={<span data-testid="s-pager" />}
        legend={<span data-testid="s-legend" />}
        carryGap={<span data-testid="s-carry-gap" />}
        more={<span data-testid="s-more" />}
      />,
    );
    expect(Array.from(screen.getByTestId('chart-tool-right').children).map((el) => el.getAttribute('data-testid'))).toEqual(['s-pager', 's-legend', 's-carry-gap', 's-more']);
  });

  it('空槽不占位：合并图（无翻页 / 显示全部）只剩 显示 与 右簇里的 图例、⋮', () => {
    render(<ChartToolRow display={<span data-testid="s-display" />} legend={<span data-testid="s-legend" />} more={<span data-testid="s-more" />} />);
    expect(markers(screen.getByTestId('chart-tool-row'))).toEqual(['s-display', 's-legend', 's-more']);
    expect(screen.queryByTestId('chart-tool-gear')).toBeNull();
    expect(screen.queryByTestId('chart-tool-settings')).toBeNull();
    expect(Array.from(screen.getByTestId('chart-tool-right').children).map((el) => el.getAttribute('data-testid'))).toEqual(['s-legend', 's-more']);
    cleanup();
    // 右簇四项都没有时整簇不出
    render(<ChartToolRow display={<span data-testid="s-display" />} />);
    expect(screen.getByTestId('chart-tool-row').children.length).toBe(1);
    expect(screen.queryByTestId('chart-tool-right')).toBeNull();
  });

  it('行内样式是组件给的定值（两种模式不会各写一套）：内边距 0 6、列距 12、最小高 32、下距 8', () => {
    render(<ChartToolRow display={<span />} />);
    const row = screen.getByTestId('chart-tool-row');
    expect(row.style.padding).toBe('0px 6px');
    expect(row.style.columnGap).toBe('12px');
    expect(row.style.minHeight).toBe('32px');
    expect(row.style.marginBottom).toBe('8px');
    expect(row.style.alignItems).toBe('center');
    expect(row.style.flexWrap).toBe('wrap');
  });
});

describe('ChartToolbar ⋮：大促档期与促销权益各自独立成项', () => {
  it('只传大促档期回调 → 菜单只有「大促档期」、没有「促销权益」；开着亮蓝点、关着不亮', () => {
    const { rerender } = render(<ChartToolbar mode="actions" currency="usd" promoBandsOn={false} onPromoBandsOn={() => {}} />);
    const more = (): HTMLElement => screen.getByRole('button', { name: '更多显示选项' });
    expect(more().getAttribute('title')).toBe('大促档期');
    expect(more().querySelector('i[aria-hidden]')).toBeNull();
    fireEvent.click(more());
    const layer = screen.getByRole('group', { name: '图层' });
    expect(layer.textContent).toContain('大促档期');
    expect(screen.queryByText('促销权益')).toBeNull();
    rerender(<ChartToolbar mode="actions" currency="usd" promoBandsOn onPromoBandsOn={() => {}} />);
    expect(more().querySelector('i[aria-hidden]')).toBeTruthy();
  });

  it('两项都传 → 与原来一致：图层前两项 = 大促档期、促销权益', () => {
    render(<ChartToolbar mode="actions" currency="usd" promoBandsOn={false} onPromoBandsOn={() => {}} offersOn={false} onOffersOn={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: '更多显示选项' }));
    const labels = Array.from(screen.getByRole('group', { name: '图层' }).querySelectorAll('label')).map((el) => el.textContent);
    expect(labels.slice(0, 2)).toEqual(['大促档期', '促销权益']);
  });
});
