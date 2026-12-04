// ============================================================
// 2026-12-04 审计修复 A-01 / A-10：
// A-01 价格口径只勾 RRP 时，悬停卡每个数字与所在列、所贴的线同一口径——
//   · 「折后价」列不出（它与 RRP 列是同一个数，同一组数字出现两遍）；
//   · 周环比、价差按主价（此时 = RRP）算；图上 ↓/↑ 变化徽标的变化率也按主价算。
// A-10 价格变化阈值拉到 0：不足 0.5% 的变化不再显示成「↑0%」——保留一位小数，< 0.05% 不出徽标。
// Chart 用 echarts 桩；悬停卡 portal 到 body（通过「周环比」表头定位）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { waitForGeom } from './chartTestUtils';
import Chart from '../Chart';
import { buildChangeMarks, changePctText, tipBandPlanOf } from '../chartModel';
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

const OWN = 'own-huawei-pura-90s-pro-max__12+256gb';
const CMP = 'cmp-apple-iphone-17-pro__12+256gb';
const mk = (key: string, isOwn: boolean, brand: string, label: string, prices: number[], rrps: number[]): Series => ({
  key, isOwn, brand, label, skuIds: [`${key}-sku`], color: isOwn ? '#c7000b' : '#1d1d1f',
  points: prices.map((p, i) => ({ bucketId: `2026${40 + i}`, xLabel: '10-01', anchorDate: '2026-10-01', rrp: rrps[i], price: p, missing: false, offer: null, url: '', shopName: null })),
  platform: null, channelBadge: null,
});
// 主品折后价逐周上涨（+1%）、RRP 恒定；对比品折后价 = 主品 +10%、RRP = 主品 RRP +8.3%
const own = mk(OWN, true, 'HUAWEI', 'HUAWEI Pura 90s Pro Max 12+256GB', [1000, 1010, 1020.1, 1030.3, 1040.6], [1200, 1200, 1200, 1200, 1200]);
const cmp = mk(CMP, false, 'APPLE', 'APPLE iPhone 17 Pro 12+256GB', [1100, 1111, 1122.1, 1133.3, 1144.7], [1300, 1300, 1300, 1300, 1300]);
const props = {
  series: [own, cmp], granularity: 'week' as const, currency: 'usd' as const, gridLeft: 200, gridTop: 36, showXLabels: true,
  tipMode: 'wow' as const, nameZoneWidth: 188, lineShape: 'step' as const, tipDiffBaseKey: OWN,
};
const colX = (i: number): number => 200 + ((900 - 24 - 200) / 5) * (i + 0.5);
const hoverCard = async (priceTypes: { discounted: boolean; rrp: boolean }): Promise<{ headers: string[]; rows: string[][] }> => {
  const { container } = render(<Chart {...props} priceTypes={priceTypes} /> as ReactElement);
  await waitForGeom(container);
  fireEvent.mouseMove(container.firstElementChild as Element, { clientX: colX(2), clientY: 150 });
  const table = screen.getByText('周环比').closest('[data-testid="tip-table"]') as HTMLElement;
  // tip-table 的子节点 = 贯通竖线（span，absolute）+ 表头行 + 数据行
  const headerRow = Array.from(table.children).find((c) => c.tagName === 'DIV' && !c.hasAttribute('data-testid')) as HTMLElement;
  const headers = Array.from(headerRow.children).map((c) => c.textContent ?? '').filter(Boolean);
  const rows = Array.from(table.querySelectorAll('[data-testid="tip-row"]')).map((r) => Array.from(r.children).map((c) => c.textContent ?? '').filter(Boolean));
  cleanup();
  return { headers, rows };
};

afterEach(cleanup);

describe('A-01 · 只勾 RRP 时悬停卡口径一致', () => {
  it('折后价 + RRP 都看（默认）：出「折后价」列，环比 / 价差按折后价', async () => {
    const { headers, rows } = await hoverCard({ discounted: true, rrp: false });
    expect(headers).toEqual(['产品', 'RRP', '折后价', '周环比', '价差']);
    // 第 3 桶：主品 1020.1（环比 +1.0%）；对比品 1122.1（价差 +10.0%）
    // 主品是价差基准：价差格留空（空文本不采集）
    expect(rows[0]).toEqual(['Huawei Pura 90s Pro Max 12+256', '1,200', '1,020', '+1.0%']);
    expect(rows[1]).toEqual(['Apple iPhone 17 Pro 12+256', '1,300', '1,122', '+1.0%', '+10.0%']);
  });

  it('只勾 RRP：「折后价」列不出（与 RRP 同数）；环比按 RRP（持平）、价差按 RRP（+8.3%）', async () => {
    const { headers, rows } = await hoverCard({ discounted: false, rrp: true });
    expect(headers).toEqual(['产品', 'RRP', '周环比', '价差']);
    // RRP 恒定 → 环比持平；折后价逐周上涨（+1%）不再出现在卡面
    expect(rows[0]).toEqual(['Huawei Pura 90s Pro Max 12+256', '1,200', '±0.0%']);
    expect(rows[1]).toEqual(['Apple iPhone 17 Pro 12+256', '1,300', '±0.0%', '+8.3%']);
  });

  it('变化徽标的变化率跟随主价口径：只勾 RRP 时 RRP 没动 → 没有变化点', () => {
    expect(buildChangeMarks([own, cmp], 0, { discounted: true, rrp: false }).size).toBe(8);
    expect(buildChangeMarks([own, cmp], 0, { discounted: false, rrp: true }).size).toBe(0);
  });

  it('列顶悬停带的列宽计划：只勾 RRP 时折后价列宽 0、名称列相应变宽', () => {
    const both = tipBandPlanOf([own, cmp], 360, { currency: 'usd', tipMode: 'wow', priceTypes: { discounted: true, rrp: false } });
    const rrpOnly = tipBandPlanOf([own, cmp], 360, { currency: 'usd', tipMode: 'wow', priceTypes: { discounted: false, rrp: true } });
    expect(both.priceW).toBeGreaterThan(0);
    expect(rrpOnly.priceW).toBe(0);
    expect(rrpOnly.nameW).toBe(both.nameW + both.priceW + 12 + 1);
  });
});

describe('A-10 · 价格变化徽标的百分比读数', () => {
  it('≥ 0.5% 取整；< 0.5% 保留一位小数；< 0.05% 不出', () => {
    expect(changePctText(0.234)).toBe('23');
    expect(changePctText(-0.234)).toBe('23');
    expect(changePctText(0.003)).toBe('0.3');
    expect(changePctText(-0.0049)).toBe('0.5');
    expect(changePctText(-0.003)).toBe('0.3');
    expect(changePctText(0.0003)).toBe('');
    expect(changePctText(-0.00004)).toBe('');
  });

  it('阈值 0 时微变点出的徽标不再写「↑0%」', async () => {
    const micro = mk('own-micro__12+256gb', true, 'HUAWEI', 'HUAWEI Micro 12+256GB', [1000, 1003, 1003, 1003.02, 1003.02], [1200, 1200, 1200, 1200, 1200]);
    const { container } = render(<Chart {...props} series={[micro]} priceTypes={{ discounted: true, rrp: false }} tipDiffBaseKey={undefined} changeThreshold={0} /> as ReactElement);
    await waitForGeom(container);
    const badges = Array.from(container.querySelectorAll('span[title^="较前一有值点"]')).map((el) => el.textContent);
    expect(badges).toEqual(['↑0.3%']);
  });
});
