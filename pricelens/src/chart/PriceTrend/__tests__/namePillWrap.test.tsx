// ============================================================
// 名称药丸显示全名（2026-11-28 Eason「图表左侧小药丸要显示全名，不行的话可以考虑换行」）：
// Chart 名称带药丸（zone 模式）的渲染契约——
// · 行1 文本不再省略号截断：可折行（white-space: normal + overflow-wrap: anywhere）；
// · 名称带里品牌词并入文字流（文字段里的第一个 token，其后 4px 间距），折行时不再固定占在行1
//   把名称挤成窄条；锚定模式（非名称带）保持原样：文本 nowrap、不折行；
// · 色点钉在行1（顶对齐 + 3.5px 上沿 = 15px 行高内居中 8px 点）。
// jsdom 不做布局，这里只断言样式契约；折行行数与避让盒高见 nameZonePlan.test.ts。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { waitForGeom } from './chartTestUtils';
import Chart from '../Chart';
import { seriesPillMetaOf } from '../chartModel';
import type { Series, SeriesPoint } from '../../../dataModel/types';

vi.mock('echarts/core', async () => await import('./echartsStub'));
vi.mock('echarts/charts', () => ({ LineChart: class {}, ScatterChart: class {} }));
vi.mock('echarts/components', () => ({ GridComponent: class {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: class {} }));

class ResizeObserverStub {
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
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

/** 真实 SKU（清洗层 brand_inline = true）：药丸行1 = 内联品牌词「Honor」+ 产品名 */
const INLINE_BRAND_SKU = 'cmp-honor-earbuds-x10-lite__std__white';

const pts = (prices: number[]): SeriesPoint[] =>
  prices.map((p, i) => ({
    bucketId: `2026${20 + i}`,
    xLabel: '05-06',
    anchorDate: '2026-05-06',
    rrp: p + 100,
    price: p,
    missing: false,
    offer: null,
    url: '',
    shopName: null,
  }));

const mk = (key: string, brand: string, label: string, skuId: string): Series => ({
  key,
  isOwn: key.startsWith('OWN'),
  brand,
  label,
  skuIds: [skuId],
  color: '#1d1d1f',
  points: pts([1000, 990, 980, 970, 960]),
  platform: null,
  channelBadge: null,
});

const HONOR = () => mk('CMP__X10', 'HONOR', 'HONOR Earbuds X10 Lite', INLINE_BRAND_SKU);
const PLAIN = () => mk('OWN__1', 'HUAWEI', 'HUAWEI Mate 70 12GB', 'sku-1');
const baseProps = {
  granularity: 'week' as const,
  currency: 'usd' as const,
  priceTypes: { discounted: true, rrp: false },
  gridLeft: 60,
  gridTop: 36,
  tipMode: 'wow' as const,
};

afterEach(cleanup);

const pillText = (container: HTMLElement): HTMLElement =>
  container.querySelector('[data-testid="name-pill-text"]') as HTMLElement;
const ownText = (el: HTMLElement): string =>
  Array.from(el.childNodes)
    .filter((n) => n.nodeType === Node.TEXT_NODE)
    .map((n) => n.textContent)
    .join('');

describe('名称带药丸（zone）：显示全名、折行不截断', () => {
  it('行1 文本可折行：white-space normal + overflow-wrap anywhere，没有省略号', async () => {
    const { container } = render(<Chart {...baseProps} series={[PLAIN()]} nameZoneWidth={188} /> as ReactElement);
    await waitForGeom(container);
    const text = pillText(container);
    expect(text).toBeTruthy();
    expect(text.style.whiteSpace).toBe('normal');
    expect(text.style.overflowWrap).toBe('anywhere');
    expect(text.style.wordBreak).toBe('break-word');
    expect(text.style.textOverflow).toBe('');
    expect(text.style.overflow).toBe('');
    // 药丸盒宽 = 带宽 − 8（带内左右各留 4）
    const btn = text.closest('button')!;
    expect(btn.style.maxWidth).toBe('180px');
    expect(text.getAttribute('title')).toBe('Mate 70 12'); // 悬停全名照旧（名称 + 配置）
  });

  it('内联品牌词并入文字段（第一个 token），不再是药丸的独立一段；文字段自身文本 = 产品名', async () => {
    const series = HONOR();
    expect(seriesPillMetaOf(series)).toMatchObject({ name: 'Earbuds X10 Lite', brandWord: 'Honor', cfg: '' });
    const { container } = render(<Chart {...baseProps} series={[series]} nameZoneWidth={188} /> as ReactElement);
    await waitForGeom(container);
    const text = pillText(container);
    const btn = text.closest('button')!;
    const brand = text.querySelector('[data-testid="name-pill-brand"]') as HTMLElement | null;
    expect(brand).toBeTruthy();
    expect(brand!.textContent).toBe('Honor');
    expect(btn.querySelector(':scope > [data-testid="name-pill-brand"]')).toBeNull(); // 不在药丸直系子级
    expect(ownText(text)).toBe('Earbuds X10 Lite');
    // 品牌词自身不折、其后 4px 间距（与量宽口径 nameZonePillRows 一致）
    expect(brand!.style.whiteSpace).toBe('nowrap');
    expect(brand!.style.marginRight).toBe('4px');
    expect(brand!.style.fontSize).toBe('10px');
    expect(text.getAttribute('title')).toBe('Earbuds X10 Lite');
  });

  it('色点钉在行1：名称带药丸顶对齐，色点上沿 3.5px（15px 行高内居中 8px 点）', async () => {
    const { container } = render(<Chart {...baseProps} series={[PLAIN()]} nameZoneWidth={188} /> as ReactElement);
    await waitForGeom(container);
    const btn = pillText(container).closest('button')!;
    expect(btn.style.alignItems).toBe('flex-start');
    const dot = btn.querySelector(':scope > span[aria-hidden]') as HTMLElement;
    expect(dot.style.marginTop).toBe('3.5px');
    expect(dot.style.width).toBe('8px');
  });
});

describe('锚定模式（非名称带）：药丸行为不变', () => {
  it('文本 nowrap、不折行；锚定项本就不带品牌词 / 两行字段（全名一段显示）', async () => {
    const { container } = render(<Chart {...baseProps} series={[HONOR()]} /> as ReactElement);
    await waitForGeom(container);
    const text = pillText(container);
    expect(text.style.whiteSpace).toBe('nowrap');
    expect(text.style.overflowWrap).toBe('');
    expect(text.textContent).toBe('Earbuds X10 Lite'); // 全名（锚定模式没有品牌词段，旧版即如此）
    const btn = text.closest('button')!;
    expect(btn.querySelector('[data-testid="name-pill-brand"]')).toBeNull();
    expect(Array.from(btn.querySelectorAll(':scope > span')).some((s) => s.textContent === 'Honor')).toBe(false);
    expect(btn.style.alignItems).toBe('center'); // 锚定模式整体居中（旧契约）
    expect(btn.style.maxWidth).toBe('200px'); // 锚定模式兜底上限，与名称带无关
  });
});
