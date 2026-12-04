// ============================================================
// 2026-12-04 审计修复 A-08：下钻弹窗（antd Modal，层级 1000）里的迷你走势图，悬停卡 portal 到
// document.body、此前固定 z-index 46 → 被弹窗盖住永远看不见（头注释承诺的「悬停附框」失效）。
// 现在图可由调用方指定浮卡层级，下钻弹窗传 1010。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DrillModal from '../DrillModal';
import type { DrillInfo } from '../DrillModal';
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
    setTimeout(() => this.cb([{ target: el, contentRect: { width: 760 } } as ResizeObserverEntry], this as unknown as ResizeObserver), 0);
  }
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ROStub;
}

const series: Series = {
  key: 'own-huawei-pura-90s-pro-max__12+256gb', isOwn: true, brand: 'HUAWEI', label: 'HUAWEI Pura 90s Pro Max 12+256GB', skuIds: ['s-own'], color: '#c7000b',
  points: [1000, 990, 980, 970].map((p, i) => ({ bucketId: `2026${String(9 + i).padStart(2, '0')}`, xLabel: `2026-${String(9 + i).padStart(2, '0')}`, anchorDate: `2026-${String(9 + i).padStart(2, '0')}-01`, rrp: p + 100, price: p, missing: false, offer: null, url: '', shopName: null })),
  platform: null, channelBadge: null,
};
const info: DrillInfo = {
  group: { modelId: 'own-huawei-pura-90s-pro-max', romram: '12+256GB', skuIds: ['s-own'], isOwn: true, platform: null },
  label: 'HUAWEI Pura 90s Pro Max 12+256GB', originGran: 'quarter', originBucket: '2026Q3',
};
const buildRange = vi.fn(() => [series]);

afterEach(cleanup);

describe('A-08 · 下钻弹窗里的悬停卡浮在弹窗之上', () => {
  it('迷你图上悬停：body 内出现浮卡，层级高于弹窗（1000）', async () => {
    render(
      <DrillModal info={info} currency="usd" agg="avg" priceTypes={{ discounted: true, rrp: false }} platform={null} buildRange={buildRange} onClose={() => {}} />,
    );
    await waitFor(() => expect(buildRange).toHaveBeenCalled());
    const body = document.querySelector('.ant-modal-body') as HTMLElement;
    expect(body).toBeTruthy();
    const wrap = document.querySelector('.ant-modal-wrap') as HTMLElement;
    const modalZ = Number(wrap.style.zIndex || '1000');
    // 逐个元素派发 mousemove，命中图容器的那个会起悬停
    await waitFor(() => {
      for (const el of Array.from(body.querySelectorAll('div'))) fireEvent.mouseMove(el, { clientX: 400, clientY: 150 });
      const card = screen.queryByText('周环比');
      if (!card) throw new Error('hover card not shown yet');
    });
    const stack = screen.getByText('周环比').closest('div[style*="z-index"]') as HTMLElement;
    expect(Number(stack.style.zIndex)).toBeGreaterThan(modalZ);
    expect(document.body.contains(stack)).toBe(true);
  });
});
