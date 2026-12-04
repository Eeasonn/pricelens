// ============================================================
// 2026-12-04 审计修复 A-21：促销权益徽章的悬停气泡钳入图容器。
// 此前气泡以锚点居中（translateX(-50%)）、不量宽也不看容器——绘图区左右缘的权益点，气泡伸出图外。
// jsdom 没有布局：气泡实宽与容器宽度用属性桩给出，只验证钳制算式与调用时机。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import OfferPopover from '../OfferPopover';
import type { OfferInfo } from '../../../dataModel/types';

const OFFER: OfferInfo = {
  gift: { kind: 'gift', promoName: '平台促销', headline: '赠保护壳', detail: '购机赠保护壳', endDate: '2026-12-31', remainingDays: 20 },
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const stubLayout = (bubbleW: number, hostW: number): void => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(bubbleW);
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue({ clientWidth: hostW } as unknown as Element);
};

const bubbleLeft = (): string => {
  const bubble = document.querySelector('[data-testid="offer-hover-bubble"]') as HTMLElement;
  return bubble.style.left;
};

describe('A-21 权益悬停气泡横向钳入图容器', () => {
  it('贴左缘的锚点：气泡左缘不小于 4px（按气泡实宽挪）', () => {
    stubLayout(200, 300);
    render(
      <div>
        <OfferPopover x={20} y={100} offer={OFFER} />
      </div>,
    );
    fireEvent.mouseEnter(document.querySelector('button[title="查看促销权益"]')!);
    // 半宽 100 + 边距 4 = 104：锚点 20 → 挪到 104
    expect(bubbleLeft()).toBe('104px');
  });

  it('贴右缘的锚点：气泡右缘不超出容器；图中间的锚点不动', () => {
    stubLayout(200, 300);
    const view = render(
      <div>
        <OfferPopover x={290} y={100} offer={OFFER} />
      </div>,
    );
    fireEvent.mouseEnter(document.querySelector('button[title="查看促销权益"]')!);
    expect(bubbleLeft()).toBe('196px');
    view.unmount();

    render(
      <div>
        <OfferPopover x={150} y={100} offer={OFFER} />
      </div>,
    );
    fireEvent.mouseEnter(document.querySelector('button[title="查看促销权益"]')!);
    expect(bubbleLeft()).toBe('150px');
  });
});
