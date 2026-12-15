// ============================================================
// 量带归属接线（2026-11-05 复检五件套）：index → Chart 的 volumeOwner / margins。
// Chart 用桩捕获 props（ECharts 在 jsdom 无 canvas，渲染行为由 volumeLayer 覆盖）——
// ①合并图 = 第一张卡主品；②分图 = 每面板各自主品；③主品是竞品时不出销毛（口径 = 我司产品）。
// 2026-11-13 Eason 拍板「销量只认我司」：合并图竞品主品不再出任量带归属（无量带/
// 无「量」按钮）；分图面板仍如实显示各自主品。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import PriceTrend from '../index';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import type { MainProduct } from '../../../state/filtersTypes';

const harness = vi.hoisted(() => ({
  mains: [] as unknown[],
  ownModels: new Set<string>(),
  chartProps: [] as Record<string, unknown>[],
  noop: vi.fn(),
}));

vi.mock('../../../dataModel/aggregate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/aggregate')>();
  const stubBuildSeries = (q: { groups: { modelId: string; romram: string; platform?: unknown }[] }) =>
    q.groups.map((g) => {
      const own = harness.ownModels.has(g.modelId);
      return {
        key: `${g.modelId}__${g.romram.replace(/\s+/g, '')}`,
        isOwn: own,
        brand: own ? 'HUAWEI' : 'APPLE',
        label: `${own ? 'HUAWEI' : 'APPLE'} ${g.modelId} ${g.romram}`,
        skuIds: ['sku'],
        color: own ? '#c7000b' : '#1d1d1f',
        points: [{ bucketId: '202642', xLabel: '10-14', anchorDate: '2026-10-14', rrp: 1000, price: 900, missing: false, offer: null, url: '', shopName: null }],
        platform: null,
        channelBadge: null,
      };
    });
  return { ...actual, buildSeries: stubBuildSeries };
});

vi.mock('../../../state/FiltersContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../state/FiltersContext')>();
  const actions = new Proxy({}, { get: () => harness.noop });
  return {
    ...actual,
    useFilters: () => ({ state: { ...actual.defaultFilters, mains: harness.mains as MainProduct[] }, actions }),
  };
});

vi.mock('../Chart', () => ({
  // 2026-12-02：页面层从 Chart 导入列顶悬停带高度（桩里补上，保持真实公式）
  tipTopBandHeightOf: (rows: number) => 44 + 18 * Math.max(1, rows),
  default: (p: Record<string, unknown>) => {
    harness.chartProps.push(p);
    return null;
  },
}));

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;

const card = (id: string, modelId: string): MainProduct => ({
  id,
  main: { modelId, romram: '12GB+256GB', skuIds: ['sku'], platform: null },
  compares: [{ modelId: `${modelId}-CMP`, romram: '12GB+256GB', skuIds: ['sku'], platform: null }],
});

/** 每张图最新一轮 props（按 volumeOwner.key 归并） */
const latestByOwner = (): Map<string, Record<string, unknown>> => {
  const out = new Map<string, Record<string, unknown>>();
  for (const p of harness.chartProps) out.set((p.volumeOwner as { key: string } | null)?.key ?? '', p);
  return out;
};

beforeEach(() => {
  sessionStorage.clear();
  harness.chartProps = [];
  harness.ownModels = new Set(['HUA-A', 'HUA-B']);
});
afterEach(cleanup);

describe('量带归属接线', () => {
  it('合并图（单卡）：归属 = 主品（品牌 / 去品牌名）；销毛率已删除不传 margins', () => {
    harness.mains = [card('c1', 'HUA-A')];
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const last = harness.chartProps[harness.chartProps.length - 1];
    expect(last.volumeOwner).toEqual({ key: 'HUA-A__12GB+256GB', brand: 'HUAWEI', text: 'HUA-A 12GB+256', name: 'HUA-A 12GB+256', cfg: '' });
    expect(last.margins).toBeUndefined();
  });

  it('分图（两卡）：每面板各自主品，归属与本面板系列对得上', () => {
    harness.mains = [card('c1', 'HUA-A'), card('c2', 'HUA-B')];
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const owners = latestByOwner();
    expect(owners.has('HUA-A__12GB+256GB')).toBe(true);
    expect(owners.has('HUA-B__12GB+256GB')).toBe(true);
    const keysOfB = (owners.get('HUA-B__12GB+256GB')!.series as { key: string }[]).map((s) => s.key);
    expect(keysOfB).toContain('HUA-B__12GB+256GB');
    expect(keysOfB).not.toContain('HUA-A__12GB+256GB');
  });

  it('主品是竞品：销毛卡不出、合并图量带归属为空（2026-11-13 销量只认我司）；分图如实显示', () => {
    harness.ownModels = new Set();
    harness.mains = [card('c1', 'IPHONE')];
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const merged = harness.chartProps[harness.chartProps.length - 1];
    expect(merged.margins).toBeUndefined();
    expect(merged.volumeOwner).toBeNull();
    cleanup();
    harness.chartProps = [];
    harness.mains = [card('c1', 'IPHONE'), card('c2', 'GALAXY')];
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const panels = [...latestByOwner().values()];
    expect(panels.length).toBeGreaterThanOrEqual(2);
    for (const p of panels) expect(p.margins).toBeUndefined();
  });

  it('量带归属落会话态：带归属重挂载读得回（2026-12-04 审计 B-10）；旧版存成裸字符串的值读不回、不报错', () => {
    harness.mains = [card('c1', 'HUA-A'), card('c2', 'HUA-B')];
    sessionStorage.setItem('LPL3.view.dashboard.mergeView', 'true');
    sessionStorage.setItem('LPL3.view.dashboard.volumeOn', 'true');
    sessionStorage.setItem('LPL3.view.dashboard.volumeOwnerKey', JSON.stringify({ key: 'HUA-B__12GB+256GB' }));
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    expect(harness.chartProps[harness.chartProps.length - 1].volumeActiveKey).toBe('HUA-B__12GB+256GB');
    cleanup();
    harness.chartProps = [];
    sessionStorage.setItem('LPL3.view.dashboard.volumeOwnerKey', JSON.stringify('HUA-B__12GB+256GB')); // 旧版存储形状
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    // 裸字符串过不了形状校验 → 回落默认归属（最新价最低的我司候选 = 第一组），不会读成别的组
    expect(harness.chartProps[harness.chartProps.length - 1].volumeActiveKey).toBe('HUA-A__12GB+256GB');
  });

  it('我司主品 + 竞品主品混组：合并图量带只归我司主品（竞品主品不出「量」候选）', () => {
    harness.mains = [card('c1', 'IPHONE'), card('c2', 'HUA-A')];
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const merged = harness.chartProps[harness.chartProps.length - 1];
    expect((merged.volumeOwner as { key: string } | null)?.key).toBe('HUA-A__12GB+256GB');
    expect(merged.volumeCandidates).toBeUndefined(); // 我司主品仅 1 组 → 候选 null（单组路径）
  });
});
