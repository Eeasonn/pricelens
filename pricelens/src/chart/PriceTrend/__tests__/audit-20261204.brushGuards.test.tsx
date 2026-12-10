// ============================================================
// 2026-12-04 审计修复 A-02 / A-03：区间模式下「选区自己消失」的两条误触路径。
// A-02：有选区时右键 / 中键、或左键按在图内交互控件上（档期 / 权益图标、菜单项等），
//       松开后不再把已提交的选区清掉——只有左键点图面空白才清。
// A-03：一次 Esc 只关最上层——图内还有弹层开着（或图内菜单自己处理了这次 Esc）时，选区不动。
// Chart 用 echarts 桩；容器宽度 900（ResizeObserver 桩），绘图区 x ∈ [60, 876]。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { waitForGeom } from './chartTestUtils';
import Chart from '../Chart';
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

const series: Series[] = [
  {
    key: 'OWN__12GB', isOwn: true, brand: 'HUAWEI', label: 'HUAWEI Mate 70 12GB', skuIds: ['sku-1'], color: '#c7000b',
    points: [1000, 990, 980, 970, 960].map((p, i) => ({
      bucketId: `2026${20 + i}`, xLabel: '05-06', anchorDate: '2026-05-06', rrp: p + 100, price: p, missing: false, url: '', shopName: null,
      offer: i === 2 ? ({ kind: 'discount', promoName: '黑五', headline: '券 −10%', detail: '黑五券后 −10%', endDate: '2026-11-30', remainingDays: 5 } as unknown as Series['points'][number]['offer']) : null,
    })),
    platform: null, channelBadge: null,
  },
];
const baseProps = {
  series, granularity: 'week' as const, currency: 'usd' as const, priceTypes: { discounted: true, rrp: false },
  gridLeft: 60, gridTop: 36, showXLabels: true, tipMode: 'wow' as const, nameZoneWidth: 120, paneLabels: true, rangeMode: 'extreme' as const,
};
const IN_PLOT = { clientX: 400, clientY: 150 };

const mount = async (extra: Record<string, unknown> = {}) => {
  const onBrushChange = vi.fn();
  const { container } = render(<Chart {...baseProps} {...extra} brush={[1, 3]} onBrushChange={onBrushChange} /> as ReactElement);
  await waitForGeom(container);
  return { container, wrap: container.firstElementChild as HTMLElement, onBrushChange };
};
/** 按下 → window 松开（onUp 挂在 window mouseup） */
const press = (target: Element, button: number): void => {
  fireEvent.mouseDown(target, { ...IN_PLOT, button });
  fireEvent.mouseUp(document.body, { ...IN_PLOT, button });
};
const cleared = (fn: ReturnType<typeof vi.fn>): boolean => fn.mock.calls.some((c) => c[0] === null);

afterEach(() => cleanup());

describe('A-02 · 只有左键按在图面空白处才清选区', () => {
  it('右键 / 中键按下松开：选区保留；左键点图面空白：清除', async () => {
    const { wrap, onBrushChange } = await mount();
    press(wrap, 2);
    press(wrap, 1);
    expect(cleared(onBrushChange)).toBe(false);
    press(wrap, 0);
    expect(cleared(onBrushChange)).toBe(true);
  });

  it('左键按在图内交互控件上（工具条更多按钮）：控件照常可点，选区保留', async () => {
    const { wrap, onBrushChange } = await mount({ enableOffer: true, onOffersOn: vi.fn() });
    const moreBtn = screen.getByRole('button', { name: '更多显示选项' });
    expect(wrap.contains(moreBtn)).toBe(true);
    press(moreBtn, 0);
    expect(cleared(onBrushChange)).toBe(false);
  });

  it('按在绘图区外（名称带）与图顶区：不起拖选也不清选区', async () => {
    const { wrap, onBrushChange } = await mount();
    fireEvent.mouseDown(wrap, { clientX: 20, clientY: 150, button: 0 });
    fireEvent.mouseUp(document.body, { clientX: 20, clientY: 150, button: 0 });
    fireEvent.mouseDown(wrap, { clientX: 400, clientY: 10, button: 0 });
    fireEvent.mouseUp(document.body, { clientX: 400, clientY: 10, button: 0 });
    expect(cleared(onBrushChange)).toBe(false);
  });
});

describe('A-03 · 一次 Esc 只关最上层', () => {
  it('没有任何弹层：Esc 清选区', async () => {
    const { onBrushChange } = await mount();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(cleared(onBrushChange)).toBe(true);
  });

  it('图内 / 页内有弹层开着（antd 弹层 / 下拉 / 模态框）：这次 Esc 归弹层，选区保留', async () => {
    const { onBrushChange } = await mount();
    for (const cls of ['ant-popover', 'ant-dropdown ant-select-dropdown', 'ant-picker-dropdown', 'ant-modal-wrap']) {
      const layer = document.createElement('div');
      layer.className = cls;
      document.body.appendChild(layer);
      fireEvent.keyDown(document.body, { key: 'Escape' });
      layer.remove();
    }
    expect(cleared(onBrushChange)).toBe(false);
    // 关掉之后（只留隐藏态的弹层节点）：Esc 恢复清选区
    const hidden = document.createElement('div');
    hidden.className = 'ant-popover ant-popover-hidden';
    document.body.appendChild(hidden);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(cleared(onBrushChange)).toBe(true);
  });

  it('2026-12-04 审计 D-18：关闭后的模态框只留下隐藏节点，不再挡住 Esc（开关过口径说明等弹窗后选区照样能清）', async () => {
    const { onBrushChange } = await mount();
    const root = document.createElement('div');
    root.className = 'ant-modal-root';
    const wrap = document.createElement('div');
    wrap.className = 'ant-modal-wrap';
    wrap.style.display = '';
    root.appendChild(wrap);
    document.body.appendChild(root);
    // 开着的时候：这次 Esc 归模态框
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(cleared(onBrushChange)).toBe(false);
    // antd 关闭 Modal 后只是把 wrap 置 display: none，节点不销毁
    wrap.style.display = 'none';
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(cleared(onBrushChange)).toBe(true);
    root.remove();
  });

  it('图内菜单自己处理了这次 Esc（已 preventDefault）：选区保留', async () => {
    const { onBrushChange } = await mount();
    const swallow = (e: Event): void => e.preventDefault();
    document.addEventListener('keydown', swallow, true);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    document.removeEventListener('keydown', swallow, true);
    expect(cleared(onBrushChange)).toBe(false);
  });
});
