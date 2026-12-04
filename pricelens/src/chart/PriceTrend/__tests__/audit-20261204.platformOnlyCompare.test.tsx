// ============================================================
// 2026-12-04 审计修复 D-12 · 多平台对比只剩平台一层（真实 PriceTrend + Chart 桩，接法同
// platformCompareSession.test）：
// 修复前「＋ 添加店铺」是「平台 → 店铺 → 卖家」三级级联（店铺列与平台同名、卖家列只有一行
// 「— · N 周」，行尾「· N 店铺」恒为 1），chip 行尾筛选图标弹的也是三级级联；口径注写
// 「平台 chip = 该平台内每周最低价店铺」。数据重构后一平台一渠道、事实行没有店铺 / 卖家，
// 这些线取到的是同一份数据。
// 用例约定：pcSession 是模块级快照，前一个用例的增删会被下一个用例的挂载恢复——每个用例按
// 「进入时的平台线」相对断言；一个用例里只开一个浮层（jsdom 不会自己结束 antd Popover 的
// 退场动画，先后开两个浮层时前一个的行还留在 DOM 里）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import PriceTrend from '../index';
import { SlotUiProvider } from '../../../components/ProductPicker/slotUi';
import { ChartContentProvider } from '../../../state/chartContent';

const harness = vi.hoisted(() => ({
  mains: [] as unknown[],
  chartProps: [] as Record<string, unknown>[],
  set: vi.fn(),
  noop: vi.fn(),
}));

vi.mock('../../../dataModel/aggregate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../dataModel/aggregate')>();
  const stubBuildSeries = (q: { groups: { modelId: string; platform: unknown }[] }) =>
    q.groups.map((g, i) => ({
      key: `${g.modelId}__12GB+256GB`,
      isOwn: i === 0,
      brand: 'X',
      label: `${g.modelId} 12GB+256GB`,
      skuIds: ['sku'],
      color: '#4C6EF5',
      points: Array.from({ length: 60 }, (_, k) => ({
        bucketId: `2026${String(k + 1).padStart(2, '0')}`,
        xLabel: '12-31',
        anchorDate: '2026-12-30',
        rrp: 1000 + k,
        price: 900 + k,
        missing: false,
        offer: null,
        url: '',
        shopName: null,
      })),
      platform: g.platform as never,
      channelBadge: { label: 'OZON', auto: true, platforms: ['OZON'] },
    }));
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
  } as unknown as import('../../../state/filtersTypes').FiltersActions;
  return {
    ...actual,
    useFilters: () => ({ state: { ...actual.defaultFilters, mains: harness.mains as never }, actions }),
  };
});

vi.mock('../Chart', () => ({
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
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

function Shell(): ReactElement {
  return (
    <SlotUiProvider>
      <ChartContentProvider>
        <PriceTrend />
      </ChartContentProvider>
    </SlotUiProvider>
  );
}

/** 真实存在的我司型号（多平台视图要按型号取到代表色 SKU 才会画线） */
const NOVA = 'own-huawei-nova-15';
/** 默认国家（RU）的平台，维表首次出现序 */
const PLATFORMS = ['DNS', 'M.Video', 'OZON'];

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  harness.mains = [{ id: 'card-a', main: { modelId: NOVA, romram: '12+256 GB', skuIds: [`${NOVA}__12-256gb__black`], platform: null }, compares: [] }];
  harness.chartProps = [];
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

const enterPlatformView = (): void => {
  fireEvent.click(screen.getByRole('button', { name: '更多显示选项' }));
  fireEvent.click(screen.getByText('多平台对比 →'));
};
/** 平台 chip 的外壳（无障碍名「取数平台：<平台>，点击隐藏/恢复折线」保持不变） */
const chips = (): HTMLElement[] => screen.getAllByRole('button', { name: /^取数平台：/ });
const chipPlatforms = (): string[] => chips().map((c) => (c.getAttribute('aria-label') ?? '').replace(/^取数平台：/, '').replace(/，.*$/, ''));
const rowLabels = (): (string | null)[] => screen.getAllByRole('treeitem').map((r) => r.getAttribute('aria-label'));
/** 当前打开的浮层（antd Popover 根节点）里的可见文字；页面别处本来就有「周 / 月 / 季」等字，全文断言会误伤 */
const popoverText = (): string => document.querySelector('.ant-popover:not(.ant-popover-hidden)')?.textContent ?? '';
const removeChip = (platform: string): void => {
  const chip = chips().find((c) => (c.getAttribute('aria-label') ?? '').startsWith(`取数平台：${platform}，`));
  if (!chip) throw new Error(`没有 ${platform} 的 chip`);
  fireEvent.click(within(chip).getByRole('button', { name: /^移除 / }));
};

describe('D-12 · 多平台对比「添加平台」是平台单层', () => {
  it('面板只有平台一列：没有渠道 / 卖家列，没有「—」卖家行与「· N 店铺 / · N 周」小注', () => {
    render(<Shell />);
    enterPlatformView();
    expect(chipPlatforms()).toEqual(PLATFORMS); // 首个用例：模块级快照为空，默认 = 该国全部平台

    fireEvent.click(screen.getByRole('button', { name: '添加平台' }));
    expect(rowLabels()).toEqual(PLATFORMS);
    // 修复前：三列「平台 ｜ 渠道 ｜ 卖家」，可见文字含「渠道」「卖家」「— · 27 周」「· 1 店铺」
    expect(popoverText()).not.toMatch(/渠道|卖家|店铺|周|—/);
  });

  it('移除一个平台 chip 后在面板里点该平台行加回来（浮层不关）；再点一次移除', () => {
    render(<Shell />);
    enterPlatformView();
    const before = chipPlatforms();
    expect(before).toEqual(PLATFORMS);
    const target = before[1];
    removeChip(target);
    const rest = before.filter((p) => p !== target);
    expect(chipPlatforms()).toEqual(rest);

    fireEvent.click(screen.getByRole('button', { name: '添加平台' }));
    const row = screen.getByRole('treeitem', { name: target });
    fireEvent.click(within(row).getByRole('button', { name: `添加平台 ${target}` }));
    expect(chipPlatforms()).toEqual([...rest, target]); // 加回 = 追加在末尾

    // 即加即撤、连点不关：同一位的胶囊变成 ✓，点行本体即移除
    const again = screen.getByRole('treeitem', { name: target });
    expect(within(again).getByRole('button', { name: `移除平台 ${target}` })).toBeTruthy();
    fireEvent.click(again);
    expect(chipPlatforms()).toEqual(rest);
  });

  it('搜索：按平台名过滤；无命中给「没有匹配的平台」与「清除搜索」', async () => {
    render(<Shell />);
    enterPlatformView();
    fireEvent.click(screen.getByRole('button', { name: '添加平台' }));
    const input = screen.getByRole('textbox', { name: '搜索平台' }) as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'ozo' } });
    expect(rowLabels()).toEqual(['OZON']);
    // 修复前搜索结果带「· OZON · 1 店铺」这类小注，卖家行「· OZON · N 周」
    expect(popoverText()).not.toMatch(/店铺|周/);

    fireEvent.change(input, { target: { value: 'zzzz' } });
    expect(await screen.findByText('没有匹配的平台')).toBeTruthy();
    expect(screen.queryByText('暂无数据')).toBeNull();
    expect(screen.queryByText(/个匹配/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(input.value).toBe('');
    expect(rowLabels()).toEqual(PLATFORMS);
  });

  it('「恢复默认」：移除过平台后可点，点了回到该国全部平台；已是默认时禁用', () => {
    render(<Shell />);
    enterPlatformView();
    if (chipPlatforms().join('|') === PLATFORMS.join('|')) removeChip(PLATFORMS[2]);
    expect(chipPlatforms()).not.toEqual(PLATFORMS);

    fireEvent.click(screen.getByRole('button', { name: '添加平台' }));
    const restore = screen.getByRole('button', { name: '恢复默认' }) as HTMLButtonElement;
    expect(restore.disabled).toBe(false);
    fireEvent.click(restore);
    expect(chipPlatforms()).toEqual(PLATFORMS);
    expect((screen.getByRole('button', { name: '恢复默认' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('D-12 · chip 行尾筛选图标 = 改选该线的平台', () => {
  it('弹层是平台单层、没有「自动」胶囊；点另一平台 = 原地替换该 chip', () => {
    render(<Shell />);
    enterPlatformView();
    // 需要一个当前不在 chip 里的平台来改选；没有（已是全部平台）就先移掉最后一个
    let target = PLATFORMS.find((p) => !chipPlatforms().includes(p));
    if (!target) {
      const last = chipPlatforms()[chipPlatforms().length - 1];
      removeChip(last);
      target = last;
    }
    const current = chipPlatforms();
    const edited = current[0];

    fireEvent.click(within(chips()[0]).getByRole('button', { name: /^改选平台：/ }));
    expect(rowLabels()).toEqual(PLATFORMS);
    expect(screen.queryByRole('button', { name: /自动/ })).toBeNull();
    expect(screen.queryByText('默认')).toBeNull();
    expect(screen.getByRole('treeitem', { name: edited }).getAttribute('aria-selected')).toBe('true');

    fireEvent.click(screen.getByRole('treeitem', { name: target }));
    expect(chipPlatforms()).toEqual([target, ...current.slice(1)]); // 原位替换，不追加
  });

  it('改选成已有 chip 的平台：去重，只留一条', () => {
    render(<Shell />);
    enterPlatformView();
    const before = chipPlatforms();
    expect(before.length).toBeGreaterThan(1);

    fireEvent.click(within(chips()[0]).getByRole('button', { name: /^改选平台：/ }));
    fireEvent.click(screen.getByRole('treeitem', { name: before[1] }));
    expect(chipPlatforms()).toEqual(before.slice(1));
  });
});

describe('D-12 · 口径注与可见文案', () => {
  it('口径注写「该平台的最低在架价」，不再提「每周最低价店铺」；入口叫「添加平台」', () => {
    render(<Shell />);
    enterPlatformView();
    const note = screen.getByText(/平台 chip = 该平台的最低在架价/).textContent ?? '';
    expect(note).toContain('行尾筛选图标改选该线的平台');
    expect(note).toContain('「＋ 添加平台」增减对比线');
    expect(note).not.toMatch(/店铺|卖家|渠道/);
    expect(screen.getByRole('button', { name: '添加平台' }).textContent?.trim()).toBe('添加平台');
    expect(screen.queryByRole('button', { name: '添加店铺' })).toBeNull();
  });
});
