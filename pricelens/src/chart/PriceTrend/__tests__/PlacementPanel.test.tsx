// ============================================================
// 摆位小图渲染（2026-12-12 拍板：P2 静默标尺 + 偏紧 C1 + H3 单击锁定 + A4-2 精确位置）：
// · 列表排布（list）：左侧静默标尺 + 1px 纯白微卡（零左侧彩条与卡内圆点）
// · 精确位置（exact，A4-2）：50% 中置标尺 + 左右对称羽翼双轨严格纵轴定位
// · H3 交互：悬停仅预览单线绝不降暗其余卡；单击锁定聚焦蓝框（无「已锁定」字样），再点解锁
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import PlacementPanel, { placementAriaOf } from '../PlacementPanel';
import { findTruncatedElement } from '../../../components/OverflowTooltip';
import * as fx from '../../../state/fx';
import type { PlacementItem, PlacementPanelModel } from '../columnsModel';
import type { PlacementMode } from '../../../state/filtersTypes';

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
    item({
      selKey: 'a', seriesKey: 'a__s',
      label: { brand: 'BrandX', model: 'Alpha', config: '12+512GB' },
      price: 1500, y: 40, yLabel: '$1,500', altPrice: 5625, altYLabel: 'SAR 5,625',
    }),
    item({
      selKey: 'b', seriesKey: 'b__s', isOwn: true,
      label: { brand: 'BrandX', model: 'Beta', config: '' },
      price: 900, y: 260, yLabel: '$900', altPrice: 3375, altYLabel: 'SAR 3,375',
    }),
  ],
  missing: [
    item({
      selKey: 'c', seriesKey: 'c__s',
      label: { brand: 'BrandX', model: 'Gamma', config: '8+256GB' },
      price: null, missing: true, y: null, yLabel: '—', lastPriced: { bucketId: '202646', price: 1100 },
    }),
  ],
};

function renderPanel(over: { mode?: PlacementMode; dualCurrency?: boolean } = {}) {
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
  it('每框两行：行1 型号 + 配置（摆位行不显示品牌词），行2 价格（tnum）', () => {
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

  it('H3 + 偏紧 C1：常态 0 乱线、悬停不画线、不降暗同伴；单击锁定蓝框且零「已锁定」字样，再点解锁', () => {
    renderPanel();
    const [comp, own] = screen.getAllByTestId('placement-box');
    expect(own.getAttribute('data-own')).toBe('true');
    expect(own.style.borderTopWidth).toBe('1px');
    expect(own.style.borderLeftWidth).toBe('1px');
    expect(own.style.backgroundColor).toBe('rgb(255, 255, 255)');
    expect(comp.style.cursor).toBe('pointer');
    expect(screen.getByTestId('placement-ruler-track').getAttribute('data-mode')).toBe('list');
    expect(screen.getAllByTestId('placement-dot')).toHaveLength(2);
    expect(screen.queryByTestId('placement-hover-ray')).toBeNull();

    // H3 悬停：仅强调卡片与圆点，其余卡不降透明（opacity 保持 1）
    fireEvent.mouseEnter(comp);
    expect(screen.queryByTestId('placement-hover-ray')).toBeNull();
    expect(comp.getAttribute('data-active')).toBe('true');
    expect(comp.getAttribute('data-locked')).toBeNull();
    expect(own.style.opacity).toBe('1');
    fireEvent.mouseLeave(comp);
    expect(screen.queryByTestId('placement-hover-ray')).toBeNull();

    // H3 单击锁定：干净蓝框聚焦 + 同伴轻度降透明 + 绝无「已锁定」文字
    fireEvent.click(comp);
    expect(comp.getAttribute('data-locked')).toBe('true');
    expect(comp.getAttribute('aria-pressed')).toBe('true');
    expect(Number(own.style.opacity)).toBeLessThan(0.5);
    expect(screen.getAllByTestId('placement-hover-ray')).toHaveLength(1);
    expect(screen.getByTestId('placement-panel').textContent).not.toContain('已锁定');

    // 再点同一张卡解除锁定
    fireEvent.click(comp);
    expect(comp.getAttribute('data-locked')).toBeNull();
    expect(own.style.opacity).toBe('1');
    expect(screen.queryByTestId('placement-hover-ray')).toBeNull();
  });

  it('A4-2 精确位置模式：50% 中置标尺 + 左右对称羽翼双轨 + 紧凑双币 + 点击圆点锁定且零「已锁定」字样', () => {
    renderPanel({ mode: 'exact', dualCurrency: true });
    expect(screen.getByTestId('placement-panel').getAttribute('data-placement-mode')).toBe('exact');
    const track = screen.getByTestId('placement-ruler-track');
    expect(track.getAttribute('data-mode')).toBe('exact');
    expect(track.getAttribute('x1')).toBe('50%');

    const [leftCard, rightCard] = screen.getAllByTestId('placement-box');
    expect(leftCard.getAttribute('data-lane')).toBe('0');
    expect(rightCard.getAttribute('data-lane')).toBe('1');
    expect(leftCard.style.textAlign).toBe('right');
    expect(rightCard.style.textAlign).toBe('left');
    // A4-2 双行排版：品名独占上行，双币同字体并列下行
    expect(screen.getAllByTestId('placement-line1').map((e) => e.textContent)).toEqual(['Alpha', 'Beta']);
    expect(screen.getAllByTestId('placement-line2').map((e) => e.textContent)).toEqual(['$1,500 / 5,625', '$900 / 3,375']);

    // 点击中置标尺圆点热区切换锁定，零「已锁定」字样
    const [dot0] = screen.getAllByTestId('placement-dot-hit');
    fireEvent.mouseEnter(dot0);
    expect(screen.queryByTestId('placement-hover-ray')).toBeNull();
    expect(screen.queryByTestId('placement-exact-stem')).toBeNull();
    fireEvent.click(dot0);
    expect(screen.getAllByTestId('placement-hover-ray')).toHaveLength(1);
    expect(leftCard.getAttribute('data-locked')).toBe('true');
    expect(Number(rightCard.style.opacity)).toBeLessThan(0.5);
    expect(screen.getByTestId('placement-panel').textContent).not.toContain('已锁定');

    // 键盘 Enter 同样可解锁
    fireEvent.keyDown(leftCard, { key: 'Enter' });
    expect(leftCard.getAttribute('data-locked')).toBeNull();
    expect(rightCard.style.opacity).toBe('1');
  });

  it('无数据时点不展示底部「该时点无价 / 所有时点无数据」说明区块（直接隐去）', () => {
    renderPanel();
    expect(screen.queryByTestId('placement-missing')).toBeNull();
    expect(screen.queryByTestId('placement-missing-title')).toBeNull();
    expect(screen.getByTestId('placement-panel').textContent).not.toContain('所有时点无数据');
    expect(screen.getByTestId('placement-panel').textContent).not.toContain('该时点无价');
  });

  it('悬停不弹遮挡浮窗，点击仅锁定比价线、不隐藏也不触发对标基准', () => {
    renderPanel();
    const [first] = screen.getAllByTestId('placement-box');
    expect(first.tagName).not.toBe('BUTTON');
    expect(first.getAttribute('title')).toBeNull();
    fireEvent.mouseEnter(first);
    expect(screen.queryByTestId('placement-tip')).toBeNull();
    fireEvent.click(first);
    expect(screen.getAllByTestId('placement-box')).toHaveLength(2);
    expect(screen.queryByTestId('placement-ref-line')).toBeNull();
  });

  it('每张摆位卡不再重复渲染「价格 USD」层标题，且卡内不含横向刻度网格线', () => {
    renderPanel();
    const root = screen.getByTestId('placement-panel');
    expect(root.textContent).not.toContain('价格USD');
    expect(root.textContent).not.toContain('价格 USD');
    // 2026-12-12 拍板：摆位卡内不画横向刻度线（左侧共享轴列仍保留数字刻度）
    const svgLines = [...root.querySelectorAll('svg line')];
    const horizontalGridLines = svgLines.filter(
      (ln) => ln.getAttribute('x1') === '0' && ln.getAttribute('x2') === '100%' && ln.getAttribute('data-testid') !== 'placement-hover-ray',
    );
    expect(horizontalGridLines).toHaveLength(0);
  });

  it('aria-label 按价格降序列出「品牌：型号 配置 价格」（省略无数据项）', () => {
    const shuffled: PlacementPanelModel = { ...panel, items: [...panel.items].reverse() };
    const text = placementAriaOf('BrandX', '2026W48', shuffled);
    expect(text).toBe('BrandX 摆位，时点 2026W48；BrandX：Alpha 12+512GB $1,500；BrandX：Beta $900');
  });

  it('[C-P1-1] 精确位置 + 本币双币显示：剥离主价 3 字母 ISO 前缀；无配置左翼卡价格贴中轴；真实截断子文本可触发 OverflowTooltip', () => {
    fx.setLocalCurrencyByCountry('SA');
    const localPanel: PlacementPanelModel = {
      key: 'brand|X',
      items: [
        item({
          selKey: 'no-cfg-left',
          seriesKey: 'no-cfg-left__s',
          label: { brand: 'BrandX', model: 'Mate XT Ultimate Design Extra Long Name', config: '' },
          price: 4999,
          y: 48,
          yLabel: 'SAR 4,999',
          altPrice: 1333,
          altYLabel: '$1,333',
        }),
        item({
          selKey: 'cfg-right',
          seriesKey: 'cfg-right__s',
          label: { brand: 'BrandX', model: 'Nova 14', config: '12+512GB' },
          price: 2999,
          y: 220,
          yLabel: 'SAR 2,999',
          altPrice: 800,
          altYLabel: '$800',
        }),
      ],
      missing: [],
    };
    render(
      <PlacementPanel
        label="BrandX"
        panel={localPanel}
        plotHeight={320}
        plotTop={36}
        endBucket="202648"
        granularity="week"
        currency="local"
        hiddenKeys={new Set()}
        mode="exact"
        dualCurrency
      />,
    );

    const [leftBox] = screen.getAllByTestId('placement-box');
    expect(leftBox.getAttribute('data-lane')).toBe('0');
    expect(leftBox.style.overflow).toBe('hidden');
    // 本币为主币时双币文案紧凑去 SAR 前缀：4,999 / $1,333
    expect(screen.getAllByTestId('placement-line2').map((e) => e.textContent)).toEqual([
      '4,999 / $1,333',
      '2,999 / $800',
    ]);
    // 无配置（exactMetaText === ''）左翼 row-reverse 下 justifyContent 为 flex-start，价格紧贴 50% 中置标尺
    const leftPriceWrap = screen.getAllByTestId('placement-line2')[0].parentElement as HTMLElement;
    expect(leftPriceWrap.style.flexDirection).toBe('row-reverse');
    expect(leftPriceWrap.style.justifyContent).toBe('flex-start');

    // 精确半翼窄卡内真实截断的品名 span 不再被 placement-box 黑名单拦截
    const line1 = screen.getAllByTestId('placement-line1')[0];
    Object.defineProperty(line1, 'clientWidth', { configurable: true, value: 92 });
    Object.defineProperty(line1, 'scrollWidth', { configurable: true, value: 240 });
    Object.defineProperty(line1, 'clientHeight', { configurable: true, value: 16 });
    Object.defineProperty(line1, 'scrollHeight', { configurable: true, value: 16 });
    expect(findTruncatedElement(line1)).toEqual({
      el: line1,
      text: 'Mate XT Ultimate Design Extra Long Name',
    });
  });
});
