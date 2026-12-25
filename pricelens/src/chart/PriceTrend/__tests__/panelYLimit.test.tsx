// @vitest-environment jsdom
// 第六轮待办②：分图逐面板 Y 轴上下限——工具行的「Y 轴范围」编辑器作用于「当前面板」（鼠标所在面板，默认第一张），
// 每张面板各记一组限位（会话态），互不影响；设了限位的面板不参与一排等高补格。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

afterEach(cleanup);
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import PriceTrend from '../index';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import type { MainProduct } from '../../../state/filtersTypes';

const harness = vi.hoisted(() => ({
  mains: [] as unknown as MainProduct[],
  chartProps: [] as Record<string, unknown>[],
  toolbarProps: [] as Record<string, unknown>[],
  noop: vi.fn(),
  /** 覆盖 useFilters 的 state 字段（换国家用例） */
  stateOver: {} as Record<string, unknown>,
}));

vi.mock('../../../dataModel/aggregate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/aggregate')>();
  const stubBuildSeries = (q: { groups: { modelId: string; romram: string }[] }) =>
    q.groups.map((g) => ({
      key: `${g.modelId}__${g.romram.replace(/\s+/g, '')}`,
      isOwn: true,
      brand: 'HUAWEI',
      label: `${g.modelId} ${g.romram}`,
      skuIds: ['sku'],
      color: '#c7000b',
      points: [
        { bucketId: '202641', xLabel: '10-07', anchorDate: '2026-10-07', rrp: 1100, price: 900, missing: false, offer: null, url: '', shopName: null },
        { bucketId: '202642', xLabel: '10-14', anchorDate: '2026-10-14', rrp: 1100, price: 1000, missing: false, offer: null, url: '', shopName: null },
      ],
      platform: null,
      channelBadge: null,
    }));
  return { ...actual, buildSeries: stubBuildSeries };
});

vi.mock('../../../state/FiltersContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../state/FiltersContext')>();
  const actions = new Proxy({}, { get: () => harness.noop });
  return {
    ...actual,
    useFilters: () => ({ state: { ...actual.defaultFilters, ...harness.stateOver, mains: harness.mains as MainProduct[] }, actions }),
  };
});

vi.mock('../Chart', async (importOriginal) => {
  const real = await importOriginal<typeof import('../Chart')>();
  return {
    ...real,
    tipTopBandHeightOf: (rows: number) => 44 + 18 * Math.max(1, rows),
    default: (p: Record<string, unknown>) => {
      harness.chartProps.push(p);
      return null;
    },
  };
});

// 工具行换成捕获桩：暴露按钮直接调 onYLimit，绕开齿轮弹层
vi.mock('../ChartToolbar', () => ({
  __esModule: true,
  default: (p: Record<string, unknown>) => {
    harness.toolbarProps.push(p);
    if (!p.onYLimit) return null;
    const onYLimit = p.onYLimit as (k: 'min' | 'max', v: number | null) => void;
    const onYAlign = p.onYAlign as ((v: boolean) => void) | undefined;
    return (
      <>
        <button type="button" data-testid="stub-set-max" onClick={() => onYLimit('max', Number((window as unknown as { __max?: string }).__max ?? 1500))}>
          set max
        </button>
        {/* 与 YLimitInputs「自适应」按钮同一次序：先交回上限、再交回下限 */}
        <button type="button" data-testid="stub-reset" onClick={() => { onYLimit('max', null); onYLimit('min', null); }}>
          reset
        </button>
        {onYAlign && (
          <button type="button" data-testid="stub-toggle-yalign" onClick={() => onYAlign(!(p.yAlign as boolean))}>
            toggle yAlign
          </button>
        )}
      </>
    );
  },
}));

const panelCard = (id: string, modelId: string): MainProduct => ({
  id,
  main: { modelId, romram: '12GB+256GB', skuIds: ['sku'], platform: null },
  compares: [],
});

/** 带 Y 轴范围编辑器的那条工具行（「轴同步」不在这条行里：它停在时间轨一侧的停靠位 AxisSyncDock） */
const mainToolbar = (): Record<string, unknown> => {
  for (let i = harness.toolbarProps.length - 1; i >= 0; i--) if (harness.toolbarProps[i].onYLimit) return harness.toolbarProps[i];
  throw new Error('no main toolbar');
};

const lastScaleOf = (panelId: string): { min: number; max: number } | null => {
  for (let i = harness.chartProps.length - 1; i >= 0; i--) {
    const p = harness.chartProps[i];
    if (typeof p.windowKey === 'string' && p.windowKey.endsWith(`:${panelId}`) && p.yScale) return p.yScale as { min: number; max: number };
  }
  return null;
};

describe('分图逐面板 Y 轴上下限（第六轮待办②）', () => {
  beforeEach(() => {
    sessionStorage.clear();
    harness.chartProps = [];
    harness.toolbarProps = [];
    harness.stateOver = {};
    harness.mains = [panelCard('c1', 'HUA-A'), panelCard('c2', 'HUA-B')];
  });

  it('默认拉齐分图 Y 轴（2026-12-03）：全部面板共享同一套刻度，上限同步生效', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const tb = mainToolbar();
    expect(screen.getByTestId('y-align-toggle').getAttribute('aria-pressed')).toBe('true');
    expect(tb.yLimitScopeLabel).toBeUndefined();
    expect(lastScaleOf('c1')).toBe(lastScaleOf('c2'));
    fireEvent.click(screen.getByTestId('stub-set-max'));
    expect(lastScaleOf('c1')!.max).toBe(1500);
    expect(lastScaleOf('c2')!.max).toBe(1500);
    expect(lastScaleOf('c1')).toBe(lastScaleOf('c2'));
  });

  it('在 Y 轴顶点击取消拉齐后：编辑器作用于第一张面板，改上限只影响它的轴，另一张不变', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.click(screen.getByTestId('y-align-toggle'));
    const tb = mainToolbar();
    expect(screen.queryByTestId('split-shared-y-axis')).toBeNull();
    expect(tb.yLimitScopeLabel).toBe('HUA-A'); // 当前面板 = 第一张
    const before1 = lastScaleOf('c1')!;
    const before2 = lastScaleOf('c2')!;
    fireEvent.click(screen.getByTestId('stub-set-max'));
    const after1 = lastScaleOf('c1')!;
    const after2 = lastScaleOf('c2')!;
    expect(after1.max).toBe(1500);
    expect(after1.max).toBeGreaterThan(before1.max);
    // 另一张不被裁到 1500：它只按一排等高的规则上下补整格（范围只会变大、不会变成别人的限位）
    expect(after2.max).toBeGreaterThanOrEqual(before2.max);
    expect(after2.max).not.toBe(1500);
    const stored = JSON.parse(sessionStorage.getItem('LPL3.view.dashboard.yLimitByPanel') ?? '{}');
    expect(stored.c1.max).toBe(1500);
    expect(stored.c2).toBeUndefined();
  });

  it('不拉齐模式下鼠标移到第二张面板后，编辑器作用于第二张（标题跟着换）', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.click(screen.getByTestId('y-align-toggle'));
    fireEvent.mouseOver(screen.getByTestId('panel-labels-c2'));
    const tb = mainToolbar();
    expect(tb.yLimitScopeLabel).toBe('HUA-B');
    const before1 = lastScaleOf('c1')!.max;
    fireEvent.click(screen.getByTestId('stub-set-max'));
    expect(lastScaleOf('c2')!.max).toBe(1500);
    expect(lastScaleOf('c1')!.max).not.toBe(1500);
    expect(lastScaleOf('c1')!.max).toBeGreaterThanOrEqual(before1);
  });

  it('不拉齐 + 量层开启：开「量」只压缩绘图区高度，该面板的上下限不丢（2026-12-04 审计 B-09）', () => {
    sessionStorage.setItem('LPL3.view.dashboard.volumeOn', JSON.stringify(true));
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.click(screen.getByTestId('y-align-toggle'));
    fireEvent.click(screen.getByTestId('stub-set-max'));
    expect(lastScaleOf('c1')!.max).toBe(1500);
  });

  it('换国家后旧限位不再生效：限位作用域签名含国家（2026-12-04 审计 B-20）', () => {
    const { rerender } = render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.click(screen.getByTestId('stub-set-max'));
    expect(lastScaleOf('c1')!.max).toBe(1500);
    harness.stateOver = { countryCode: 'ZZ' };
    rerender(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    expect(lastScaleOf('c1')!.max).not.toBe(1500);
    expect(JSON.parse(sessionStorage.getItem('LPL3.view.dashboard.yLimit') ?? '{}')).toEqual({ min: null, max: null });
  });

  it('不拉齐模式下「自适应」恢复（2026-12-02 修复）：同一次点击先后交回上限、下限 → 两侧都回自动，对侧不被旧值写回', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.click(screen.getByTestId('y-align-toggle'));
    const before1 = lastScaleOf('c1')!;
    fireEvent.click(screen.getByTestId('stub-set-max'));
    expect(lastScaleOf('c1')!.max).toBe(1500);
    fireEvent.click(screen.getByTestId('stub-reset'));
    const after = lastScaleOf('c1')!;
    expect(after.max).toBeLessThan(1500);
    expect(after.max).toBeCloseTo(before1.max, 6);
    expect(JSON.parse(sessionStorage.getItem('LPL3.view.dashboard.yLimitByPanel') ?? '{}').c1).toEqual({ min: null, max: null, sig: expect.any(String) });
  });

  it('卸载期间换币种后重挂：dashboard.yLimit 携带 sig，首帧即识别过期并自动恢复（不误裁新币种）', () => {
    const first = render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.click(screen.getByTestId('stub-set-max'));
    expect(lastScaleOf('c1')!.max).toBe(1500);
    const saved = JSON.parse(sessionStorage.getItem('LPL3.view.dashboard.yLimit') ?? '{}');
    expect(saved.max).toBe(1500);
    expect(typeof saved.sig).toBe('string');

    // 卸载后在另一视图切到本币，再重新挂载 PriceTrend
    first.unmount();
    harness.chartProps = [];
    harness.stateOver = { currency: 'local' };
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    expect(lastScaleOf('c1')!.max).not.toBe(1500);
    expect(JSON.parse(sessionStorage.getItem('LPL3.view.dashboard.yLimit') ?? '{}')).toEqual({ min: null, max: null });
  });

  it('[C-P1-2] 手动大跨度 Y 轴范围解冻 intervalUsd 重算大步长；不拉齐下邻卡不垫空白格且同行 plotHeight 严格等高对齐', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    fireEvent.click(screen.getByTestId('y-align-toggle'));
    const before2 = lastScaleOf('c2') as unknown as { min: number; max: number; interval: number; plotHeight: number };

    // 给第一张面板设很大上限 6000：第一张解冻步长（interval >= 500 而非冻结旧 50/100），第二张值域不塞空白格且 plotHeight 与同行对齐
    (window as unknown as { __max?: string }).__max = '6000';
    fireEvent.click(screen.getByTestId('stub-set-max'));
    delete (window as unknown as { __max?: string }).__max;

    const after1 = lastScaleOf('c1') as unknown as { min: number; max: number; interval: number; plotHeight: number };
    const after2 = lastScaleOf('c2') as unknown as { min: number; max: number; interval: number; plotHeight: number };
    expect(after1.max).toBe(6000);
    expect(after1.interval).toBeGreaterThanOrEqual(500);
    expect(after2.max).toBe(before2.max);
    expect(after2.min).toBe(before2.min);
    expect(after2.plotHeight).toBe(after1.plotHeight);

    // 恢复自适应后不残留手动 500+ 大步长
    fireEvent.click(screen.getByTestId('stub-reset'));
    const reset1 = lastScaleOf('c1') as unknown as { interval: number; max: number };
    expect(reset1.interval).toBeLessThan(500);
    expect(reset1.max).toBe(before2.max);
  });
});
