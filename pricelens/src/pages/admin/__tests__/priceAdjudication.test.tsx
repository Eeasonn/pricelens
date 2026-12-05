// @vitest-environment jsdom
// 2026-12-05 管理台改版回归：价格裁决工作台（分栏队列 + 多周轨迹图 + J/K/1-N/A 快捷键 + 同价候选折叠 + 采信自动推进与即时撤销）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { AdjudicationDetailResult, AdjudicationQueueItem, AdjudicationQueueResult, TableRow } from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  queue: null as AdjudicationQueueResult | null,
  samePriceQueue: null as AdjudicationQueueResult | null,
  details: new Map<string, AdjudicationDetailResult>(),
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchAdjudicationQueue: vi.fn(async (params?: { queue?: string }) =>
      params?.queue === 'same_price' ? h.samePriceQueue! : h.queue!,
    ),
    fetchAdjudicationDetail: vi.fn(async (id: string) => h.details.get(id)!),
    queryTable: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    fetchCleanCheck: vi.fn(async () => ({
      total: 0,
      counts: {},
      issues: [],
      config: { ...actual.DEFAULT_CLEAN_CONFIG },
      defaults: { ...actual.DEFAULT_CLEAN_CONFIG },
    })),
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 1, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-ADJ-1' })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
  };
});

import PriceDetailPage from '../PriceDetailPage';
import { fetchAdjudicationQueue, refreshPack, writeRows } from '../../../data/adminApi';

if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

const makeRow = (id: string, over: Partial<TableRow> = {}): TableRow => ({
  行ID: id,
  周: '2026W48',
  版本: '1',
  版本说明: '',
  采信: '',
  采集日期: '2026-11-25',
  国家编码: 'AE',
  国家名: '阿联酋',
  区域: '中东非',
  币种: 'AED',
  '汇率(本币/美元)': '3.6725',
  产业: '手机',
  品牌: 'HUAWEI',
  型号: 'Mate 80 Pro',
  配置1: '12+512GB',
  配置2: '',
  配置3: '',
  配置4: '',
  网络制式: '',
  材质: '',
  颜色: 'Black',
  平台: 'Amazon AE',
  店铺: 'Amazon Official',
  平台成交价: '3699.0',
  平台划线价: '3999.0',
  折扣率: '',
  '平台成交价(美元)': '1007.2',
  '平台划线价(美元)': '1088.9',
  是否套装: '否',
  分期: '',
  促销权益: '',
  链接: 'https://example.test/mate80',
  截图: '',
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/?p=config&s=price');

  const g1Row1 = makeRow('P1001', { 店铺: 'Amazon Official', 颜色: 'Black', 平台成交价: '3699.0', 采集日期: '2026-11-25' });
  const g1Row2 = makeRow('P1002', { 店铺: 'ThirdParty', 颜色: 'Silver', 平台成交价: '4399.0', '平台成交价(美元)': '1197.8', 采集日期: '2026-11-26' });
  const g2Row1 = makeRow('P2001', { 型号: 'Pura 80 Ultra', 平台成交价: '4299.0', 店铺: 'Noon Official', 平台: 'Noon' });
  const g2Row2 = makeRow('P2002', { 型号: 'Pura 80 Ultra', 平台成交价: '4799.0', 店铺: 'Noon 3P', 平台: 'Noon' });

  const stats = {
    totalRows: 115005,
    totalGroups: 97735,
    multiGroups: 13385,
    spreadGroups: 4993,
    samePriceGroups: 8392,
    adoptedGroups: 0,
    gapIssues: 120,
  };
  const queueCounts = {
    spread: 2,
    same_price: 1,
    mom: 1,
    cross_platform: 0,
    outlier: 1,
    rrp_ratio: 0,
    single_week: 0,
    version_diff: 2,
    gap: 0,
  };

  const g1: AdjudicationQueueItem = {
    id: 'G1',
    week: '2026W48',
    cc: 'AE',
    countryName: '阿联酋',
    industry: '手机',
    brand: 'HUAWEI',
    model: 'Mate 80 Pro',
    displayName: 'Mate 80 Pro',
    config: '12+512GB',
    platform: 'Amazon AE',
    currency: 'AED',
    candidateCount: 2,
    pricedCount: 2,
    minPrice: 3699,
    maxPrice: 4399,
    spreadPct: 18.9,
    isMulti: true,
    isSamePrice: false,
    hasSpread: true,
    hasAdopted: false,
    adoptedRowId: '',
    pickedRowId: 'P1001',
    rulePickedRowId: 'P1001',
    anomalyKinds: ['version_diff'],
    anomalyLabels: ['候选价差'],
    groupFilters: { 国家编码: 'AE', 平台: 'Amazon AE', 型号: 'Mate 80 Pro', 周: '2026W48' },
  };

  const g2: AdjudicationQueueItem = {
    id: 'G2',
    week: '2026W48',
    cc: 'AE',
    countryName: '阿联酋',
    industry: '手机',
    brand: 'HUAWEI',
    model: 'Pura 80 Ultra',
    displayName: 'Pura 80 Ultra',
    config: '12+512GB',
    platform: 'Noon',
    currency: 'AED',
    candidateCount: 2,
    pricedCount: 2,
    minPrice: 4299,
    maxPrice: 4799,
    spreadPct: 11.6,
    isMulti: true,
    isSamePrice: false,
    hasSpread: true,
    hasAdopted: false,
    adoptedRowId: '',
    pickedRowId: 'P2001',
    rulePickedRowId: 'P2001',
    anomalyKinds: [],
    anomalyLabels: [],
    groupFilters: { 国家编码: 'AE', 平台: 'Noon', 型号: 'Pura 80 Ultra', 周: '2026W48' },
  };

  const gs1: AdjudicationQueueItem = {
    ...g1,
    id: 'GS1',
    model: 'Nova 14',
    displayName: 'Nova 14',
    minPrice: 1299,
    maxPrice: 1299,
    spreadPct: 0,
    isSamePrice: true,
    hasSpread: false,
    anomalyKinds: [],
    anomalyLabels: [],
    pickedRowId: 'PS1',
    rulePickedRowId: 'PS1',
  };

  h.queue = {
    queue: 'spread',
    total: 2,
    stats,
    queueCounts,
    items: [g1, g2],
  };

  h.samePriceQueue = {
    ...h.queue,
    queue: 'same_price',
    total: 1,
    items: [gs1],
  };

  h.details = new Map([
    [
      'G1',
      {
        group: g1,
        candidates: [
          {
            ordinal: 1,
            rowId: 'P1001',
            color: 'Black',
            store: 'Amazon Official',
            crawledAt: '2026-11-25',
            version: '1',
            note: '',
            price: 3699,
            rrp: 3999,
            priceUsd: 1007.2,
            currency: 'AED',
            bundle: false,
            trusted: false,
            isPicked: true,
            isRulePicked: true,
            diffFromMinPct: 0,
            url: 'https://example.test/mate80',
            screenshot: '',
            seriesKey: 'Amazon Official · Black',
            row: g1Row1,
          },
          {
            ordinal: 2,
            rowId: 'P1002',
            color: 'Silver',
            store: 'ThirdParty',
            crawledAt: '2026-11-26',
            version: '2',
            note: '',
            price: 4399,
            rrp: 4399,
            priceUsd: 1197.8,
            currency: 'AED',
            bundle: false,
            trusted: false,
            isPicked: false,
            isRulePicked: false,
            diffFromMinPct: 18.9,
            url: 'https://example.test/mate80-3p',
            screenshot: '',
            seriesKey: 'ThirdParty · Silver',
            row: g1Row2,
          },
        ],
        history: {
          weeks: ['2026W46', '2026W47', '2026W48'],
          currentWeek: '2026W48',
          series: [
            {
              key: 'Amazon Official · Black',
              label: 'Amazon Official · Black',
              points: [
                { week: '2026W46', price: 3799, rowId: 'P1000' },
                { week: '2026W47', price: 3699, rowId: 'P1000b' },
                { week: '2026W48', price: 3699, rowId: 'P1001' },
              ],
            },
            {
              key: 'ThirdParty · Silver',
              label: 'ThirdParty · Silver',
              points: [
                { week: '2026W48', price: 4399, rowId: 'P1002' },
              ],
            },
          ],
          otherPlatforms: [{ platform: 'Noon', price: 3749 }],
        },
        issues: [],
      },
    ],
    [
      'G2',
      {
        group: g2,
        candidates: [
          {
            ordinal: 1,
            rowId: 'P2001',
            color: 'Black',
            store: 'Noon Official',
            crawledAt: '2026-11-25',
            version: '1',
            note: '',
            price: 4299,
            rrp: 4599,
            priceUsd: 1170.6,
            currency: 'AED',
            bundle: false,
            trusted: false,
            isPicked: true,
            isRulePicked: true,
            diffFromMinPct: 0,
            url: '',
            screenshot: '',
            seriesKey: 'Noon Official · Black',
            row: g2Row1,
          },
          {
            ordinal: 2,
            rowId: 'P2002',
            color: 'White',
            store: 'Noon 3P',
            crawledAt: '2026-11-26',
            version: '2',
            note: '',
            price: 4799,
            rrp: 4799,
            priceUsd: 1306.7,
            currency: 'AED',
            bundle: false,
            trusted: false,
            isPicked: false,
            isRulePicked: false,
            diffFromMinPct: 11.6,
            url: '',
            screenshot: '',
            seriesKey: 'Noon 3P · White',
            row: g2Row2,
          },
        ],
        history: {
          weeks: ['2026W48'],
          currentWeek: '2026W48',
          series: [
            {
              key: 'Noon Official · Black',
              label: 'Noon Official · Black',
              points: [{ week: '2026W48', price: 4299, rowId: 'P2001' }],
            },
          ],
          otherPlatforms: [],
        },
        issues: [],
      },
    ],
    [
      'GS1',
      {
        group: gs1,
        candidates: [
          {
            ordinal: 1,
            rowId: 'PS1',
            color: 'Blue',
            store: 'Amazon Official',
            crawledAt: '2026-11-25',
            version: '1',
            note: '',
            price: 1299,
            rrp: 1399,
            priceUsd: 353.7,
            currency: 'AED',
            bundle: false,
            trusted: false,
            isPicked: true,
            isRulePicked: true,
            diffFromMinPct: 0,
            url: '',
            screenshot: '',
            seriesKey: 'Amazon Official · Blue',
            row: makeRow('PS1', { 型号: 'Nova 14', 平台成交价: '1299' }),
          },
        ],
        history: { weeks: [], currentWeek: '2026W48', series: [], otherPlatforms: [] },
        issues: [],
      },
    ],
  ]);
});

afterEach(() => {
  cleanup();
});

const renderPage = () =>
  render(
    <AntdApp>
      <PriceDetailPage canEdit filters={{}} onFiltersChange={() => {}} />
    </AntdApp>,
  );

describe('价格裁决工作台（分栏队列 + 多周轨迹 + 快捷键 + 即时撤销）', () => {
  it('服务器模式默认进入裁决台：展示候选有价差队列、折叠同价候选、多周 SVG 轨迹与价格千分位无 .0', async () => {
    renderPage();
    await screen.findByTestId('adj-cand-0');
    expect(screen.getByTestId('adj-queue-spread').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('adj-queue-same_price').textContent).toContain('同价候选');
    expect(screen.getByTestId('adj-queue-same_price').textContent).toContain('已收起');

    // 右侧展示详情、多周轨迹图与无 .0 逗号格式化价格
    const detail = await screen.findByTestId('adj-judge-pane');
    expect(detail.querySelector('svg')).not.toBeNull();
    expect(detail.textContent).toContain('3,699');
    expect(detail.textContent).toContain('4,399');
    expect(detail.textContent).not.toContain('3699.0');
    expect(detail.textContent).toContain('2026-11-25');
    expect(within(detail).getByText('规则取价')).toBeTruthy();
  });

  it('快捷键 2 切候选 + A 采信自动跳下一组 + 底部撤销条一步还原', async () => {
    renderPage();
    await screen.findByTestId('adj-cand-1');

    // 按数字键 2 选中第 2 个候选，按 A 采信
    fireEvent.keyDown(window, { key: '2' });
    await waitFor(() => {
      expect(screen.getByTestId('adj-cand-1').getAttribute('aria-checked')).toBe('true');
      expect(screen.getByTestId('adj-adopt-btn').textContent).toContain('采信此候选');
    });

    fireEvent.keyDown(window, { key: 'a' });
    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(1));
    expect(vi.mocked(writeRows).mock.calls[0][1][0]).toMatchObject({ 行ID: 'P1002', 采信: '是' });
    expect(refreshPack).toHaveBeenCalledTimes(1);

    // 自动推进到下一待处理组 G2，同时弹出可撤销暗色 toast
    await waitFor(() => expect(screen.getByTestId('adj-item-G2').getAttribute('data-active')).toBe('true'));
    const undoBtn = await screen.findByTestId('adj-undo-btn');
    expect(screen.getByTestId('adj-undo-toast').textContent).toContain('已采信');

    // 点撤销：原子写回原采信状态并重刷数据包
    fireEvent.click(undoBtn);
    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(2));
    expect(vi.mocked(writeRows).mock.calls[1][1][0]).toMatchObject({ 行ID: 'P1002', 采信: '' });
    await waitFor(() => expect(screen.queryByTestId('adj-undo-btn')).toBeNull());
  });

  it('J/K 上下切组、展开同价候选队列、切换表格视图无缝衔接', async () => {
    renderPage();
    await screen.findByTestId('adj-item-G1');
    fireEvent.keyDown(window, { key: 'j' });
    await waitFor(() => expect(screen.getByTestId('adj-item-G2').getAttribute('data-active')).toBe('true'));
    fireEvent.keyDown(window, { key: 'k' });
    await waitFor(() => expect(screen.getByTestId('adj-item-G1').getAttribute('data-active')).toBe('true'));

    // 点击虚线「同价候选」展开同价队列
    fireEvent.click(screen.getByTestId('adj-queue-same_price'));
    await waitFor(() => expect(fetchAdjudicationQueue).toHaveBeenCalledWith(expect.objectContaining({ queue: 'same_price' })));
    await screen.findByTestId('adj-item-GS1');

    // 顶栏切换到「表格」视图
    fireEvent.click(within(screen.getByLabelText('视图切换')).getByText('表格', { selector: '.ant-segmented-item-label' }));
    await screen.findByTestId('only-issues');
  });
});
