// ============================================================
// 摆位小图渲染（2026-12-01）：框内两行文字（品牌 + 型号 + 配置 / 价格）、我司框描边
// 加粗一档、缺采单列、点击 = 隐藏该产品、aria-label 按价格降序。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import PlacementPanel, { placementAriaOf } from '../PlacementPanel';
import type { PlacementItem, PlacementPanelModel } from '../columnsModel';

afterEach(cleanup);

const item = (over: Partial<PlacementItem>): PlacementItem => ({
  selKey: 'k', seriesKey: 'k__s', brand: 'BRANDX', isOwn: false,
  label: { brand: 'BrandX', model: 'Model', config: '8+256GB' },
  price: 100, rrp: null, change: null, missing: false, lastPriced: null, y: 100, yLabel: '$100',
  ...over,
});

const panel: PlacementPanelModel = {
  key: 'brand|X',
  items: [
    item({ selKey: 'a', seriesKey: 'a__s', label: { brand: 'BrandX', model: 'Alpha', config: '12+512GB' }, price: 1500, y: 40, yLabel: '$1,500' }),
    item({ selKey: 'b', seriesKey: 'b__s', isOwn: true, label: { brand: 'BrandX', model: 'Beta', config: '' }, price: 900, y: 260, yLabel: '$900' }),
  ],
  missing: [
    item({ selKey: 'c', seriesKey: 'c__s', label: { brand: 'BrandX', model: 'Gamma', config: '8+256GB' }, price: null, missing: true, y: null, yLabel: '—', lastPriced: { bucketId: '202646', price: 1100 } }),
  ],
};

function renderPanel(onToggle = vi.fn(), over: { lastPricedOn?: boolean } = {}) {
  render(
    <PlacementPanel
      label="BrandX"
      panel={panel}
      plotHeight={320}
      plotTop={36}
      endBucket="202648"
      granularity="week"
      currency="usd"
      hiddenKeys={new Set()}
      onToggleHidden={onToggle}
      {...over}
    />,
  );
  return onToggle;
}

describe('PlacementPanel', () => {
  it('每框两行：行1 型号 + 配置（第六轮 E11：摆位行不显示品牌词，品牌由色点 / 块标题承担），行2 价格（tnum）', () => {
    renderPanel();
    const boxes = screen.getAllByTestId('placement-box');
    expect(boxes).toHaveLength(2);
    const l1 = screen.getAllByTestId('placement-line1').map((e) => e.textContent);
    const l2 = screen.getAllByTestId('placement-line2');
    expect(l1).toEqual(['Alpha 12+512GB', 'Beta']);
    expect(l1.every((t) => !t.includes('BrandX'))).toBe(true);
    expect(l2.map((e) => e.textContent)).toEqual(['$1,500', '$900']);
    expect(l2.every((e) => e.classList.contains('tnum'))).toBe(true);
  });

  it('我司框使用浅蓝衬底 + 1px 浅蓝边，竞品白底 1px 灰边；左边条均为 3px', () => {
    renderPanel();
    const [comp, own] = screen.getAllByTestId('placement-box');
    expect(own.getAttribute('data-own')).toBe('true');
    expect(own.style.borderTopWidth).toBe('1px');
    expect(own.style.backgroundColor).toBe('rgb(243, 248, 255)');
    expect(comp.style.borderTopWidth).toBe('1px');
    expect(comp.style.backgroundColor).toBe('rgb(255, 255, 255)');
    expect(own.style.borderLeftWidth).toBe('3px');
  });

  it('无数据时点不展示底部「该时点无价 / 所有时点无数据」说明区块（直接隐去）', () => {
    renderPanel();
    expect(screen.queryByTestId('placement-missing')).toBeNull();
    expect(screen.queryByTestId('placement-missing-title')).toBeNull();
    expect(screen.getByTestId('placement-panel').textContent).not.toContain('所有时点无数据');
    expect(screen.getByTestId('placement-panel').textContent).not.toContain('该时点无价');
  });

  it('点击框 = 隐藏该产品（与趋势图药丸同一行为）；悬停出悬停卡', () => {
    const onToggle = renderPanel();
    const [first] = screen.getAllByTestId('placement-box');
    fireEvent.mouseEnter(first);
    expect(screen.getByTestId('placement-tip').textContent).toContain('2026W48');
    fireEvent.click(first);
    expect(onToggle).toHaveBeenCalledWith('a__s');
  });

  it('每张摆位卡不再重复渲染「价格 USD」层标题（统一由共享轴列渲染一次）', () => {
    renderPanel();
    const root = screen.getByTestId('placement-panel');
    expect(root.textContent).not.toContain('价格USD');
    expect(root.textContent).not.toContain('价格 USD');
  });

  it('aria-label 按价格降序列出「品牌：型号 配置 价格」（省略无数据项）', () => {
    const shuffled: PlacementPanelModel = { ...panel, items: [...panel.items].reverse() };
    const text = placementAriaOf('BrandX', '2026W48', shuffled);
    expect(text).toBe('BrandX 摆位，时点 2026W48；BrandX：Alpha 12+512GB $1,500；BrandX：Beta $900');
  });
});
