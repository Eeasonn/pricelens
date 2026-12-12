// ============================================================
// 摆位小图渲染（2026-12-01）：框内两行文字（型号 + 配置 / 价格）、我司框描边
// 加粗一档、缺采单列、框只读悬停出详情卡（不可点击）、aria-label 按价格降序。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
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

function renderPanel(over: { lastPricedOn?: boolean } = {}) {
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
      {...over}
    />,
  );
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

  it('P2 + 偏紧 C1：统一 1px 细灰纯白卡（零左侧彩条、零卡内色点），常态 0 乱线、悬停仅亮专属引线并降透明其余卡', () => {
    renderPanel();
    const [comp, own] = screen.getAllByTestId('placement-box');
    expect(own.getAttribute('data-own')).toBe('true');
    expect(own.style.borderTopWidth).toBe('1px');
    expect(own.style.borderLeftWidth).toBe('1px');
    expect(own.style.backgroundColor).toBe('rgb(255, 255, 255)');
    expect(comp.style.borderTopWidth).toBe('1px');
    expect(comp.style.borderLeftWidth).toBe('1px');
    expect(comp.style.backgroundColor).toBe('rgb(255, 255, 255)');
    // 左侧静默标尺竖轨与色点存在；常态不画任何乱线
    expect(screen.getByTestId('placement-ruler-track')).toBeTruthy();
    expect(screen.getAllByTestId('placement-dot')).toHaveLength(2);
    expect(screen.queryByTestId('placement-hover-ray')).toBeNull();
    // 悬停单卡：仅该卡亮出专属引线，其余卡轻度降透明
    fireEvent.mouseEnter(comp);
    expect(screen.getAllByTestId('placement-hover-ray')).toHaveLength(1);
    expect(comp.getAttribute('data-active')).toBe('true');
    expect(Number(own.style.opacity)).toBeLessThan(0.5);
    fireEvent.mouseLeave(comp);
    expect(screen.queryByTestId('placement-hover-ray')).toBeNull();
  });

  it('无数据时点不展示底部「该时点无价 / 所有时点无数据」说明区块（直接隐去）', () => {
    renderPanel();
    expect(screen.queryByTestId('placement-missing')).toBeNull();
    expect(screen.queryByTestId('placement-missing-title')).toBeNull();
    expect(screen.getByTestId('placement-panel').textContent).not.toContain('所有时点无数据');
    expect(screen.getByTestId('placement-panel').textContent).not.toContain('该时点无价');
  });

  it('摆位框只读不可点击（悬停不弹遮挡浮窗，点击不隐藏也不触发对标基准）', () => {
    renderPanel();
    const [first] = screen.getAllByTestId('placement-box');
    expect(first.tagName).not.toBe('BUTTON');
    expect(first.style.cursor).toBe('default');
    expect(first.getAttribute('title')).toBeNull();
    fireEvent.mouseEnter(first);
    expect(screen.queryByTestId('placement-tip')).toBeNull();
    fireEvent.click(first);
    expect(screen.getAllByTestId('placement-box')).toHaveLength(2);
    expect(screen.queryByTestId('placement-ref-line')).toBeNull();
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
