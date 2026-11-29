// ============================================================
// 2026-11-29 审计修复 P2-24：一次 Esc 不该产生两次副作用。
// ① 齿轮弹层里改 Y 轴上限后按 Esc → 草稿被提交（onYLimit 收到 3K）。
//    机理：useTopEscClose 在 document 捕获阶段拦下 Esc 并 stopPropagation，输入框自己的
//    Esc 分支（还原草稿）不执行；随后 restore() 把焦点还给触发按钮 → 输入框失焦 →
//    commit()，此时脏标记仍为 true。
// ② 量带归属菜单开着时按 Esc → 菜单关了，图内已提交的区间选区也被一并清掉
//    （onBrushChange(null, true)）。机理：菜单的 document 监听只关菜单、不拦截事件，
//    同一个 Esc 冒泡到 window 上的量尺监听。
// 契约：① 输入框里的 Esc 只还原草稿、不提交、弹层不关；之后在非输入处再按 Esc 才关弹层。
//       ② 归属菜单开着时 Esc 只关菜单；菜单关掉后 Esc 才清选区（既有行为保留）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import ChartToolbar from '../ChartToolbar';
import Chart from '../Chart';
import { waitForGeom } from './chartTestUtils';
import type { Series } from '../../../dataModel/types';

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

const HIDDEN_CTL = <button type="button" data-testid="hidden-compare-ctl">隐藏对比产品</button>;
const SCALE = { min: 1000, max: 2000, interval: 100 };

function Toolbar(props: { onYLimit: (kind: 'min' | 'max', v: number | null) => void }): ReactElement {
  return (
    <ChartToolbar
      mode="all"
      currency="usd"
      priceTypesAfter={HIDDEN_CTL}
      compactLeft
      yLimit={{ min: null, max: null }}
      onYLimit={props.onYLimit}
      yRangeScale={SCALE}
      promoBandsOn={false}
      onPromoBandsOn={() => {}}
      onOffersOn={() => {}}
    />
  );
}

/** 聚焦输入框：jsdom 的原生 focus() 只改 activeElement、不派发 focusin（React 的 onFocus
 *  监听 focusin）——两步都做，等价于真实浏览器里点进输入框 */
const focusIn = (el: HTMLElement): void => {
  el.focus();
  fireEvent.focus(el);
};

/** 弹层是否还开着：分区标题所在的 Popover 没有进入关闭动效（jsdom 里 antd Popover
 *  关闭后 DOM 不卸载，只挂 ant-zoom-big-leave 类） */
const gearLayerOpen = (): boolean => {
  const pop = screen.queryByText('Y 轴范围')?.closest('.ant-popover');
  return pop != null && !/\bant-zoom-big-leave\b/.test(pop.className);
};

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe('P2-24 · 齿轮弹层里的 Y 轴输入框：Esc 只还原草稿', () => {
  it('改上限为 3K 后按 Esc：不触发 onYLimit、草稿还原为当前生效值、弹层不关', () => {
    const onYLimit = vi.fn();
    render(<Toolbar onYLimit={onYLimit} />);
    const trigger = screen.getByRole('button', { name: '图表显示设置' });
    trigger.focus();
    fireEvent.click(trigger);
    const max = screen.getByLabelText('Y 轴上限') as HTMLInputElement;
    focusIn(max);
    fireEvent.change(max, { target: { value: '3K' } });
    expect(max.value).toBe('3K');

    fireEvent.keyDown(max, { key: 'Escape' });

    expect(onYLimit).not.toHaveBeenCalled();
    // 还原后已失焦：草稿按失焦形态显示（K/M 缩写，既有约定）；重新聚焦显示原值
    expect(max.value).toBe('2K');
    expect(document.activeElement).not.toBe(max); // 输入框自己的 Esc 分支：还原后失焦
    expect(gearLayerOpen()).toBe(true);
    focusIn(max);
    expect(max.value).toBe('2000');
  });

  it('下限同理；清空下限（草稿为空）后按 Esc 也不提交', () => {
    const onYLimit = vi.fn();
    render(<Toolbar onYLimit={onYLimit} />);
    const trigger = screen.getByRole('button', { name: '图表显示设置' });
    trigger.focus();
    fireEvent.click(trigger);
    const min = screen.getByLabelText('Y 轴下限') as HTMLInputElement;
    focusIn(min);
    fireEvent.change(min, { target: { value: '' } });
    fireEvent.keyDown(min, { key: 'Escape' });
    expect(onYLimit).not.toHaveBeenCalled();
    expect(min.value).toBe('1K');
    expect(gearLayerOpen()).toBe(true);
  });

  it('草稿还原后，在非输入处再按一次 Esc：弹层关闭、焦点回到触发按钮，仍不触发 onYLimit', async () => {
    const onYLimit = vi.fn();
    render(<Toolbar onYLimit={onYLimit} />);
    const trigger = screen.getByRole('button', { name: '图表显示设置' });
    trigger.focus();
    fireEvent.click(trigger);
    const max = screen.getByLabelText('Y 轴上限') as HTMLInputElement;
    focusIn(max);
    fireEvent.change(max, { target: { value: '3K' } });
    fireEvent.keyDown(max, { key: 'Escape' });
    expect(gearLayerOpen()).toBe(true);

    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(gearLayerOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(onYLimit).not.toHaveBeenCalled();
  });

  it('不改草稿直接在输入框里按 Esc：同样只退出输入框，弹层不关', () => {
    const onYLimit = vi.fn();
    render(<Toolbar onYLimit={onYLimit} />);
    const trigger = screen.getByRole('button', { name: '图表显示设置' });
    trigger.focus();
    fireEvent.click(trigger);
    const max = screen.getByLabelText('Y 轴上限') as HTMLInputElement;
    focusIn(max);
    fireEvent.keyDown(max, { key: 'Escape' });
    expect(onYLimit).not.toHaveBeenCalled();
    expect(gearLayerOpen()).toBe(true);
  });

  it('Enter / 失焦提交的既有行为不变：改上限后按 Enter 提交 3K', () => {
    const onYLimit = vi.fn();
    render(<Toolbar onYLimit={onYLimit} />);
    fireEvent.click(screen.getByRole('button', { name: '图表显示设置' }));
    const max = screen.getByLabelText('Y 轴上限') as HTMLInputElement;
    focusIn(max);
    fireEvent.change(max, { target: { value: '3K' } });
    fireEvent.keyDown(max, { key: 'Enter' });
    expect(onYLimit).toHaveBeenCalledWith('max', 3000);
  });
});

// ---------------- 量带归属菜单 ----------------
const OWN_A = 'OWN_A__12GB';
const OWN_B = 'OWN_B__256GB';
const mkSeries = (key: string, label: string, color: string): Series => ({
  key,
  isOwn: true,
  brand: 'HUAWEI',
  label,
  skuIds: ['sku'],
  color,
  points: [1000, 990, 980, 970, 960].map((p, i) => ({
    bucketId: `2026${20 + i}`,
    xLabel: '05-06',
    anchorDate: '2026-05-06',
    rrp: p + 100,
    price: p,
    missing: false,
    offer: null,
    url: '',
    shopName: null,
  })),
  platform: null,
  channelBadge: null,
});
const volumesA = [1000, 1100, null, 1300, 900];
const volumesB = [4000, 4200, null, 5000, 3800];
const ownerProps = {
  series: [mkSeries(OWN_A, 'HUAWEI Pura 80 12GB', '#c7000b'), mkSeries(OWN_B, 'HUAWEI nova 14 256GB', '#8a0a10')],
  granularity: 'week' as const,
  currency: 'usd' as const,
  priceTypes: { discounted: true, rrp: false },
  gridLeft: 60,
  gridTop: 36,
  showXLabels: true,
  tipMode: 'wow' as const,
  volumeOn: true,
  volumes: volumesA,
  volumeMode: 'bar' as const,
  volumeColor: '#c7000b',
  volumeHeight: 120,
  volumeOwner: { key: OWN_A, brand: 'HUAWEI', text: 'Pura 80 12GB' },
  nameZoneWidth: 120,
  paneLabels: true,
  onVolumeActiveKey: vi.fn(),
  volumeCandidates: [
    { key: OWN_A, brand: 'HUAWEI', text: 'Pura 80 12GB', color: '#c7000b', volumes: volumesA },
    { key: OWN_B, brand: 'HUAWEI', text: 'nova 14 256GB', color: '#8a0a10', volumes: volumesB },
  ],
};

describe('P2-24 · 量带归属菜单：Esc 只关菜单，不清区间选区', () => {
  it('选区 [1,3] + 归属菜单开着 → Esc：菜单关闭、onBrushChange 不被调用', async () => {
    const onBrushChange = vi.fn();
    const { container } = render(<Chart {...ownerProps} rangeMode="extreme" brush={[1, 3]} onBrushChange={onBrushChange} /> as ReactElement);
    await waitForGeom(container);
    const pill = screen.getByTestId('volume-owner-pill');
    await act(async () => {
      fireEvent.click(pill);
    });
    expect(screen.getByTestId('volume-owner-menu')).toBeTruthy();

    fireEvent.keyDown(pill, { key: 'Escape' });

    expect(screen.queryByTestId('volume-owner-menu')).toBeNull();
    expect(onBrushChange).not.toHaveBeenCalled();
  });

  it('菜单关掉后再按 Esc：才清选区（既有行为：onBrushChange(null, true)）', async () => {
    const onBrushChange = vi.fn();
    const { container } = render(<Chart {...ownerProps} rangeMode="extreme" brush={[1, 3]} onBrushChange={onBrushChange} /> as ReactElement);
    await waitForGeom(container);
    await act(async () => {
      fireEvent.click(screen.getByTestId('volume-owner-pill'));
    });
    fireEvent.keyDown(screen.getByTestId('volume-owner-pill'), { key: 'Escape' });
    expect(onBrushChange).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(onBrushChange).toHaveBeenCalledTimes(1);
    expect(onBrushChange).toHaveBeenCalledWith(null, true);
  });

  it('没开菜单时 Esc 直接清选区（既有行为不变）', async () => {
    const onBrushChange = vi.fn();
    const { container } = render(<Chart {...ownerProps} rangeMode="extreme" brush={[1, 3]} onBrushChange={onBrushChange} /> as ReactElement);
    await waitForGeom(container);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onBrushChange).toHaveBeenCalledTimes(1);
    expect(onBrushChange).toHaveBeenCalledWith(null, true);
  });
});
