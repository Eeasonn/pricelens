// ============================================================
// 折扣徽章：预警色按取整后的读数判（2026-12-04 审计 B-14 / B-25）
// 文案是整数百分比，阈值此前却按原值判——14.9% 与 15.0% 都显示「−15%」却一蓝一琥珀，
// 溢价 0.5% 显示「+1%」却是蓝的；明细表折扣率又只认深折扣、不认溢价。
// 契约：时点卡 DiscountBadge / 悬停卡 MiniDiscountBadge / 明细表折扣率共用 discountBadgeOf——
// 深折扣读数 ≥ 15% 或高于 RRP（读数 > 0）= 需要留意（琥珀）；读数为 0 = 中性。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { discountBadgeOf } from '../helpers';
import { DiscountBadge } from '../PriceSummary';

const AMBER = 'rgb(180, 83, 9)'; // color.attentionInk（jsdom 把 #b45309 归一成 rgb）

afterEach(cleanup);

describe('discountBadgeOf：读数与预警同一口径', () => {
  it('深折扣：读数 ≥ 15% 才需要留意；14.4% 读 −14% 不留意、14.9% 读 −15% 留意', () => {
    expect(discountBadgeOf(-0.144)).toEqual({ pct: 14, label: '−14%', warn: false, premium: false });
    expect(discountBadgeOf(-0.149)).toEqual({ pct: 15, label: '−15%', warn: true, premium: false });
    expect(discountBadgeOf(-0.15)).toEqual({ pct: 15, label: '−15%', warn: true, premium: false });
    expect(discountBadgeOf(-0.4)).toEqual({ pct: 40, label: '−40%', warn: true, premium: false });
  });

  it('溢价：读数 > 0 即需要留意（+1% 不再是蓝的）；|读数| < 0.5% 一律写 0%、中性', () => {
    expect(discountBadgeOf(0.005)).toEqual({ pct: 1, label: '+1%', warn: true, premium: true });
    expect(discountBadgeOf(0.006)).toEqual({ pct: 1, label: '+1%', warn: true, premium: true });
    expect(discountBadgeOf(0.004)).toEqual({ pct: 0, label: '0%', warn: false, premium: false });
    expect(discountBadgeOf(-0.004)).toEqual({ pct: 0, label: '0%', warn: false, premium: false });
  });
});

describe('DiscountBadge：同一个读数同一种颜色', () => {
  it('−14.9% 与 −15.0% 都读 −15%、都是琥珀；−14.4% 读 −14% 为中性蓝', () => {
    const a = render(<DiscountBadge discount={-0.149} />).container.firstElementChild as HTMLElement;
    const b = render(<DiscountBadge discount={-0.15} />).container.firstElementChild as HTMLElement;
    const c = render(<DiscountBadge discount={-0.144} />).container.firstElementChild as HTMLElement;
    expect([a.textContent, b.textContent, c.textContent]).toEqual(['−15%', '−15%', '−14%']);
    expect(a.style.color).toBe(AMBER);
    expect(b.style.color).toBe(AMBER);
    expect(c.style.color).not.toBe(AMBER);
  });

  it('溢价 0.5% 读 +1%：琥珀；0.4% 读 0%：中性', () => {
    const prem = render(<DiscountBadge discount={0.005} />).container.firstElementChild as HTMLElement;
    expect(prem.textContent).toBe('+1%');
    expect(prem.style.color).toBe(AMBER);
    const zero = render(<DiscountBadge discount={0.004} />).container.firstElementChild as HTMLElement;
    expect(zero.textContent).toBe('0%');
    expect(zero.style.color).not.toBe(AMBER);
  });
});
