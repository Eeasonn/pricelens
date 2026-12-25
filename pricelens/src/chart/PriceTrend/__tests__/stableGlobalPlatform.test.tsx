// ============================================================
// 第196轮复检整改3（2026-11-05，Eason）：价格走势页全局平台化（2026-11-27 演进版
// 退场后是唯一口径；原 iterate 回归文件 iterateGlobalPlatformRegression 随通道删除）——
// ①每线渠道选择 chip（取价平台小药丸弹层）不渲染；
// ②店铺同步按钮不渲染；每线渠道小药丸（平台名）不渲染；
// ③「多平台对比」入口渲染（2026-11-12 Eason：功能进稳定版；第196轮曾隐藏）；
// ④价格页全部 series group 的 platform = 全局 state.platform（店铺级降级为
//   平台级），每线 sel.platform 覆写失效——改全局平台 → 取数口径真实变化；
// ⑤URL：shop=/seller= 在 stable 忽略（readUrlOverrides 不再吃进 state.platform），
//   plat= 继续驱动；platformLevelForChannel 把店铺级降级为平台级
//   （platformUrlParamsOf 产出的 shop=/seller= 为空 → 写侧剥键）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MainProduct, PlatformSelection } from '../../../state/filtersTypes';
import PriceTrend from '../index';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';

// ---- 受控桩（hoisted：mock 工厂与用例共享） ----
const harness = vi.hoisted(() => ({
  mains: [] as unknown[],
  /** 全局平台（state.platform）；null = 默认电渠 */
  platform: null as unknown,
  queries: [] as { groups: { modelId: string; platform: unknown }[] }[],
  /** Chart 桩捕获的 props（图层标题 head 版式接线断言用） */
  chartProps: [] as Record<string, unknown>[],
  set: vi.fn(),
  noop: vi.fn(),
}));

vi.mock('../../../dataModel/aggregate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/aggregate')>();
  const stubBuildSeries = (q: { groups: { modelId: string; platform: unknown }[] }) => {
    harness.queries.push(q);
    return q.groups.map((g, i) => ({
      key: `${g.modelId}__12GB+256GB`,
      isOwn: i === 0,
      brand: 'X',
      label: `${g.modelId} 12GB+256GB`,
      skuIds: ['sku'],
      color: '#4C6EF5',
      points: [{
        bucketId: '202642',
        xLabel: '12-31',
        anchorDate: '2026-12-30',
        rrp: 1000,
        price: 900,
        missing: false,
        offer: null,
        url: '',
        shopName: null,
      }],
      platform: g.platform as never,
      channelBadge: { label: 'OZON', auto: true, platforms: ['OZON'] },
    }));
  };
  return { ...actual, buildSeries: stubBuildSeries };
});

vi.mock('../../../state/FiltersContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../state/FiltersContext')>();
  const actions = {
    set: harness.set,
    reset: harness.noop,
    setMains: harness.noop,
    setCardCompares: harness.noop,
    autoMatchCard: harness.noop,
    autoMatchAll: harness.noop,
    setSelectionPlatform: harness.noop,
    setGranularity: harness.noop,
    toggleAlertSub: harness.noop,
    setAlertSubs: harness.noop,
    setAlertTypes: harness.noop,
    setAlertThresholds: harness.noop,
    setAlertProductRule: harness.noop,
  } as unknown as import('../../../state/filtersTypes').FiltersActions;
  return {
    ...actual,
    useFilters: () => ({
      state: { ...actual.defaultFilters, mains: harness.mains as MainProduct[], platform: harness.platform as never },
      actions,
    }),
  };
});

// 图主体桩（ECharts 在 jsdom 无 canvas）：本测试只关心平台化接线与图例带 DOM；
// 捕获 props 供图层标题 head 版式接线断言
// 2026-12-04 稳定版测试桩：捕获 Chart props 并透出 timeTrackSlot，便于验证首卡滑轨左空槽里的「时间联动」
vi.mock('../Chart', () => ({
  tipTopBandHeightOf: (rows: number) => 44 + 18 * Math.max(1, rows),
  default: (p: Record<string, unknown>) => {
    harness.chartProps.push(p);
    return (p.timeTrackSlot as import('react').ReactElement | null | undefined) ?? null;
  },
}));

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

const cardOf = (): MainProduct => ({
  id: 'card-stable-platform',
  main: { modelId: 'HUA-Main', romram: '12GB+256GB', skuIds: ['sku-main'], platform: null },
  compares: [{ modelId: 'COMP-A', romram: '12GB+256GB', skuIds: ['sku-a'], platform: null }],
});

const OZON_SHOP: PlatformSelection = { platforms: [], shopIds: ['RU:ozon'] };
const DNS_PLATFORM: PlatformSelection = { platforms: ['DNS'], shopIds: [] };

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  harness.mains = [cardOf()];
  harness.platform = null;
  harness.queries = [];
  harness.chartProps = [];
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('稳定版价格页：每线渠道/店铺 UI 不渲染', () => {
  it('渠道选择 chip（取价平台小药丸）不存在', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    // 触发器的无障碍名 2026-12-04 随取价平台浮层收敛（审计 D-12）改为「…点击改选平台」；
    // 这里锁的是「不渲染」，正则跟随现文案，避免因为文案改了而永远空通过
    expect(screen.queryByLabelText(/点击改选平台/)).toBeNull();
    expect(screen.queryByLabelText(/点击筛选平台-店铺/)).toBeNull();
  });

  it('店铺同步按钮不存在（每线店铺同步仅迭代版有，已随 2026-11-27 演进版退场删除）', async () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    expect(screen.queryByRole('button', { name: /^(取消)?店铺同步$/ })).toBeNull();
  });

  it('「多平台对比」入口在统一「⚙ 设置」的「2.0 功能」二级菜单内（方案 C1 收敛）', async () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    expect(screen.queryByText('多平台对比 →')).toBeNull();
    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    fireEvent.click(screen.getByTestId('chart-settings-v2-trigger'));
    expect(screen.getByTestId('chart-settings-v2-submenu').textContent).toContain('多平台对比 →');
  });

  it('每线渠道小药丸（平台名 badge）不渲染——药丸上不再挂平台/店铺概念', async () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    expect(screen.queryByText('OZON')).toBeNull();
  });
});

describe('稳定版价格页：顶排药丸带整体移除（2026-11-07 Eason 采纳 A）', () => {
  it('顶部产品药丸带不渲染（品牌由名称带悬停展开 + 悬停卡前缀承接）', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    // 药丸带唯一交互痕迹 = 「点击隐藏该产品」药丸按钮（迭代版才有，已随通道删除）
    expect(screen.queryByTitle('点击隐藏该产品')).toBeNull();
  });

});

// 2026-11-07 稳定版三轮（Eason「标题还是不好」）：图层标题 head 版式——价格标题独占图顶行，
// gridTop = 刻度顶带 16 + 标题行 PANE_HEAD_H 20；分离共享轴列与面板头行同源（此前面板头
// 收到 30 而轴列仍按 54 垫，刻度整列低 24px）
describe('稳定版价格页：图层标题 head 版式接线', () => {
  it('合并图：paneLabelLayout = head，gridTop 计入标题行（16 + 20）', () => {
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const last = harness.chartProps[harness.chartProps.length - 1];
    expect(last.paneLabels).toBe(true);
    expect(last.paneLabelLayout).toBe('head');
    expect(last.gridTop).toBe(32);
  });

  it('分图默认拉齐：最左侧唯一共享 Y 轴（与品牌分列同版式，卡片 axisChrome=false）；「轴同步」停在左轴列底部（不在工具行）', () => {
    const second: MainProduct = {
      id: 'card-stable-second',
      main: { modelId: 'HUA-Second', romram: '12GB+256GB', skuIds: ['sku-second'], platform: null },
      compares: [],
    };
    harness.mains = [cardOf(), second];
    const { container } = render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    // 拉齐模式下，卡片不自画 Y 轴（axisChrome === false），唯一 Y 轴在左侧 split-shared-y-axis
    const allPanels = harness.chartProps.filter((p) => p.axisChrome === false && p.chrome === false && p.paneLabelLayout === 'head');
    const byWin = new Map<string, Record<string, unknown>>();
    for (const p of allPanels) byWin.set(String(p.windowKey), p);
    const panels = [...byWin.values()];
    expect(panels.length).toBe(2);
    for (const p of panels) {
      expect(p.paneLabelLayout).toBe('head');
      expect(p.gridTop).toBe(32);
      expect(p.yScale).toBeTruthy();
    }
    expect(panels[0].yScale).toBe(panels[1].yScale);
    expect(screen.getByTestId('split-shared-y-axis')).toBeTruthy();
    const divs = Array.from(container.querySelectorAll('div')) as HTMLDivElement[];
    // 2026-12-11 左上角圆角缺角压边标题（13px 加粗）+ 26px 紧凑右置工具行
    const notchTitles = screen.getAllByTestId('panel-notch-title');
    expect(notchTitles).toHaveLength(2);
    expect(notchTitles[0].style.position).toBe('absolute');
    expect(notchTitles[0].style.top).toBe('-1px');
    expect(notchTitles[0].style.left).toBe('10px');
    const headRows = divs.filter((d) => d.style.height === '26px' && d.querySelector('[data-testid^="panel-labels-"]'));
    expect(headRows.length).toBe(2);
    for (const row of headRows) expect(row.querySelectorAll('button')).toHaveLength(1);
    // 2026-12-14 Eason：「Y 轴同步」收进主图工具行紧贴 4 视图分段器右侧；「时间同步」停在首张卡时间轨正左空槽
    const yAlignAnchor = screen.getByTestId('y-align-anchor');
    const yAlignBtn = screen.getByTestId('y-align-toggle');
    expect(yAlignAnchor.contains(yAlignBtn)).toBe(true);
    expect(yAlignBtn.textContent).toBe('Y 轴同步');
    expect(screen.getByTestId('chart-tool-row').contains(yAlignBtn)).toBe(true);
    const sync = screen.getByTestId('time-sync-toggle');
    expect(sync.textContent).toBe('时间同步');
    expect(screen.getByTestId('chart-tool-row').contains(sync)).toBe(false);
    expect(screen.getByTestId('split-shared-y-axis').contains(sync)).toBe(false);
  });
});

describe('稳定版价格页：取数口径 = 全局平台（每线覆写失效）', () => {
  it('全部 series group 的 platform = 全局平台（店铺级降级为平台级）；每线覆写不生效', async () => {
    // 每线选择钉在 OZON 具体店铺（旧模型残留），全局 = DNS 平台级
    const card = cardOf();
    card.main = { ...card.main!, platform: OZON_SHOP };
    card.compares = [{ ...card.compares[0]!, platform: OZON_SHOP }];
    harness.mains = [card];
    harness.platform = DNS_PLATFORM;
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);

    expect(harness.queries.length).toBeGreaterThan(0);
    for (const q of harness.queries) {
      for (const g of q.groups) {
        // 覆写失效：既不是每线的 OZON 店铺，也绝不是店铺级形态
        expect(g.platform).toEqual(DNS_PLATFORM);
        expect((g.platform as PlatformSelection).shopIds).toEqual([]);
      }
    }
  });

  it('改全局平台 → 取数口径真实变化（groups.platform 跟随新平台）', async () => {
    harness.platform = { platforms: ['OZON'], shopIds: [] };
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const before = harness.queries[harness.queries.length - 1];
    expect(before.groups.every((g) => (g.platform as PlatformSelection)?.platforms[0] === 'OZON')).toBe(true);

    cleanup();
    harness.queries = [];
    harness.platform = DNS_PLATFORM;
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const after = harness.queries[harness.queries.length - 1];
    expect(after.groups.every((g) => (g.platform as PlatformSelection)?.platforms[0] === 'DNS')).toBe(true);
  });

  it('全局平台为默认（null）→ stable 每线覆写同样失效（恒 default 口径，不回落每线）', async () => {
    const card = cardOf();
    card.main = { ...card.main!, platform: OZON_SHOP };
    harness.mains = [card];
    harness.platform = null; // 默认电渠
    render(<SlotUiProvider><PriceTrend /></SlotUiProvider>);
    const last = harness.queries[harness.queries.length - 1];
    expect(last.groups.every((g) => g.platform === null)).toBe(true);
  });
});

describe('稳定版 URL：店铺级恢复（2026-11-14 Eason「平台还是能选到店铺」），shop= 驱动店铺级', () => {
  it('readUrlOverrides 吃进 shop=/seller=：店铺级单选 + seller 随行', async () => {
    const { readUrlOverrides } = await import('../../../state/urlSync');
    window.history.replaceState(null, '', '/?shop=RU:ozon&seller=X&c=RU');
    expect(readUrlOverrides().filters.platform).toEqual({ platforms: [], shopIds: ['RU:ozon'], seller: 'X' });
  });

  it('plat= 平台级继续驱动 state.platform', async () => {
    const { readUrlOverrides } = await import('../../../state/urlSync');
    window.history.replaceState(null, '', '/?plat=DNS');
    expect(readUrlOverrides().filters.platform).toEqual(DNS_PLATFORM);
  });

  it('platformLevelForChannel：退役为透传（店铺级原样保留，2026-11-14）', async () => {
    const { platformLevelForChannel } = await import('../../../state/urlSync');
    expect(platformLevelForChannel(OZON_SHOP)).toBe(OZON_SHOP);
    expect(platformLevelForChannel(DNS_PLATFORM)).toBe(DNS_PLATFORM);
    expect(platformLevelForChannel(null)).toBeNull();
  });

  it('写侧：店铺级写 plat+shop 双键（seller 随行）；平台级只产 plat=', async () => {
    const { platformUrlParamsOf, platformLevelForChannel } = await import('../../../state/urlSync');
    expect(platformUrlParamsOf(platformLevelForChannel(OZON_SHOP))).toEqual({ plat: 'OZON', shop: 'RU:ozon', seller: null, ctype: null });
    expect(platformUrlParamsOf(platformLevelForChannel({ ...OZON_SHOP, seller: 'X' }))).toEqual({ plat: 'OZON', shop: 'RU:ozon', seller: 'X', ctype: null });
    expect(platformUrlParamsOf(platformLevelForChannel(DNS_PLATFORM))).toEqual({ plat: 'DNS', shop: null, seller: null, ctype: null });
  });
});
