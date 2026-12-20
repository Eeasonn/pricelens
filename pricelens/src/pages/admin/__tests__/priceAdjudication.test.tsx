// @vitest-environment jsdom
// 2026-12-05 管理台改版回归：价格裁决工作台（分栏队列 + 多周轨迹图 + J/K/1-N/A 快捷键 + 同价候选折叠 + 采信自动推进与即时撤销）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { AdjudicationDetailResult, AdjudicationQueueItem, AdjudicationQueueResult, TableRow } from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  queueOutlier: null as AdjudicationQueueResult | null,
  queueMom: null as AdjudicationQueueResult | null,
  details: new Map<string, AdjudicationDetailResult>(),
  gapIssues: [] as import('../../../data/adminApi').CleanIssue[],
  priceRows: [] as TableRow[],
  tasks: [] as TableRow[],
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
      params?.queue === 'mom' ? h.queueMom! : h.queueOutlier!,
    ),
    fetchAdjudicationDetail: vi.fn(async (id: string) => h.details.get(id)!),
    fetchSmoothAdoptPreview: vi.fn(async () => ({
      totalMultiGroups: 12,
      willChangeCount: 1,
      alreadySmoothCount: 11,
      colorDivergentCount: 2,
      colorDivergentChangeCount: 1,
      suppressedHistoricalSingle: 42,
      groupIds: ['G2'],
      previewItems: [
        {
          groupId: 'G2',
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
          currentRowId: 'P2002',
          currentPrice: 4799,
          currentColor: 'Black',
          smoothRowId: 'P2001',
          smoothPrice: 4299,
          smoothColor: 'Dawn Gold',
          baselinePrice: 4250,
          deltaPct: -10.4,
          reason: '颜色连贯优先（避免同款异色交替）',
          colorDivergent: true,
          anomalyLabels: ['极值'],
        },
      ],
      tablesVersion: 'v1',
    })),
    fetchRawCommitStatus: vi.fn(async () => ({
      rawRows: 100,
      displayRows: 60,
      hasPendingRawCommit: true,
      preview: {
        workRows: 100,
        dashboardRows: 60,
        collapsedVersions: 40,
        invalidSkipped: 0,
        trustedUsedCount: 5,
        displayRowsBefore: 60,
        willInsert: 2,
        willUpdate: 3,
        unchanged: 55,
        willKeepUntouched: 0,
        willRemoveOnReplace: 0,
      },
      tablesVersion: 'v1',
    })),
    commitRawToDisplay: vi.fn(async () => ({
      ok: true,
      mode: 'upsert',
      changed: true,
      backupId: 'BK-COMMIT-RAW-1',
      inserted: 2,
      updated: 3,
      unchanged: 55,
      removed: 0,
      displayRows: 62,
      tablesVersion: 'v2',
    })),
    queryTable: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    fetchAllRows: vi.fn(async (table: string, params?: { filters?: Record<string, string> }) => {
      if (table === '补采任务') return { total: h.tasks.length, rows: h.tasks, columns: [] };
      const filters = params?.filters ?? {};
      const matched = h.priceRows.filter((r) =>
        Object.entries(filters).every(([k, v]) => !v || (r[k] ?? '') === v),
      );
      return { total: matched.length, rows: matched, columns: actual.PRICE_COLUMNS };
    }),
    fetchCleanCheck: vi.fn(async (kind?: string) => {
      const issues = kind === 'gap' ? h.gapIssues : [];
      return {
        total: issues.length,
        counts: h.gapIssues.length ? { gap: h.gapIssues.length } : {},
        issues,
        config: { ...actual.DEFAULT_CLEAN_CONFIG },
        defaults: { ...actual.DEFAULT_CLEAN_CONFIG },
      };
    }),
    ignoreIssuesBatch: vi.fn(async (ids: string[]) => ({ ok: true, ignored: ids.length, missing: [] })),
    batchSwitchNormalCandidates: vi.fn(async (ids: string[]) => ({
      ok: true,
      switched: ids.includes('G2') ? 1 : 0,
      alreadyNormal: 0,
      noNormalCandidate: ids.includes('G1') ? 1 : 0,
      switchedGroupIds: ids.includes('G2') ? ['G2'] : [],
      restoreRows: ids.includes('G2') ? [{ 行ID: 'P2001', 采信: '' }, { 行ID: 'P2002', 采信: '是' }] : [],
      backupId: 'BK-BATCH-NORM',
    })),
    batchAdoptCandidates: vi.fn(async (ids: string[], strategy: string) => ({
      ok: true,
      adopted: ids.length,
      switchedNormal: strategy === 'normal_first' && ids.includes('G2') ? 1 : 0,
      alreadyAdopted: 0,
      skipped: 0,
      adoptedGroupIds: ids,
      restoreRows: [{ 行ID: 'P1001', 采信: '' }],
      backupId: 'BK-BATCH-ADOPT',
    })),
    writeRows: vi.fn(async () => ({ results: [], summary: { update: 1, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-ADJ-1', deleted: 4 })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
  };
});

import PriceDetailPage from '../PriceDetailPage';
import { ADMIN_BADGE_EVENT } from '../adminUi';
import { batchAdoptCandidates, batchSwitchNormalCandidates, fetchAdjudicationDetail, fetchAdjudicationQueue, fetchSmoothAdoptPreview, ignoreIssuesBatch, refreshPack, writeRows } from '../../../data/adminApi';
import { INDUSTRY_ORDER } from '../../../dataModel/scope';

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
  window.history.replaceState(null, '', '/?p=config&s=price&view=judge&sub=week');
  h.gapIssues = [];
  h.priceRows = [];
  h.tasks = [];

  const g1Row1 = makeRow('P1001', { 店铺: 'Amazon Official', 颜色: 'Black', 平台成交价: '3699.0', 采集日期: '2026-11-25' });
  const g1Row2 = makeRow('P1002', { 店铺: 'ThirdParty', 颜色: 'Silver', 平台成交价: '4399.0', '平台成交价(美元)': '1197.8', 采集日期: '2026-11-26' });
  const g2Row1 = makeRow('P2001', { 型号: 'Pura 80 Ultra', 平台成交价: '4299.0', 店铺: 'Noon Official', 平台: 'Noon' });
  const g2Row2 = makeRow('P2002', { 型号: 'Pura 80 Ultra', 平台成交价: '4799.0', 店铺: 'Noon 3P', 平台: 'Noon', 采信: '是' });

  const stats = {
    totalRows: 115005,
    totalGroups: 97735,
    multiGroups: 13385,
    spreadGroups: 4993,
    samePriceGroups: 8392,
    adoptedGroups: 0,
    gapIssues: 2,
  };
  const queueCounts = {
    spread: 2,
    same_price: 1,
    mom: 1,
    cross_platform: 0,
    outlier: 2,
    rrp_ratio: 0,
    single_week: 0,
    version_diff: 2,
    gap: 2,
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
    anomalyKinds: ['outlier'],
    anomalyLabels: ['极值'],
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
    pickedRowId: 'P2002',
    rulePickedRowId: 'P2001',
    normalCandidateRowId: 'P2001',
    normalCandidatePrice: 4299,
    normalCandidateLabel: 'Black',
    baselinePrice: 4250,
    anomalyKinds: ['outlier'],
    anomalyLabels: ['极值'],
    groupFilters: { 国家编码: 'AE', 平台: 'Noon', 型号: 'Pura 80 Ultra', 周: '2026W48' },
  };

  const gm1: AdjudicationQueueItem = {
    ...g1,
    id: 'GM1',
    model: 'Nova 14',
    displayName: 'Nova 14',
    minPrice: 1299,
    maxPrice: 1599,
    spreadPct: 23.1,
    momDeltaPct: -46.7,
    obviousMomOutlier: true,
    anomalyKinds: ['mom'],
    anomalyLabels: ['环比异常'],
    pickedRowId: 'PM1',
    rulePickedRowId: 'PM1',
  };

  h.queueOutlier = {
    queue: 'outlier',
    total: 2,
    switchableTotal: 1,
    switchableGroupIds: ['G2'],
    obviousMomTotal: 0,
    stats,
    queueCounts,
    items: [g1, g2],
  };

  h.queueMom = {
    ...h.queueOutlier,
    queue: 'mom',
    total: 1,
    switchableTotal: 0,
    switchableGroupIds: [],
    obviousMomTotal: 1,
    items: [gm1],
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
        issues: [{ id: 'iss-g1', kind: 'outlier', kindLabel: '极值', key: ['AE', 'HUAWEI', 'Mate 80 Pro'], rowIds: ['P1001'], detail: '离均值偏大' }],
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
            isPicked: false,
            isRulePicked: true,
            isNormalRecommended: true,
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
            trusted: true,
            isPicked: true,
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
        issues: [{ id: 'iss-g2', kind: 'outlier', kindLabel: '极值', key: ['AE', 'HUAWEI', 'Pura 80 Ultra'], rowIds: ['P2002'], detail: '离均值偏大' }],
      },
    ],
    [
      'GM1',
      {
        group: gm1,
        candidates: [
          {
            ordinal: 1,
            rowId: 'PM1',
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
            row: makeRow('PM1', { 型号: 'Nova 14', 平台成交价: '1299' }),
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

describe('价格裁决工作台（3 类核心异常 + 快选批量裁决 + 多周轨迹 + 快捷键 + 缺数补采）', () => {
  it('裁决国家筛选支持完整国家代码并清理关联条件', async () => {
    renderPage();
    await screen.findByTestId('adj-cand-0');
    const select = screen.getByRole('combobox', { name: '裁决国家筛选' });
    fireEvent.mouseDown(select);
    fireEvent.change(select, { target: { value: 'my' } });
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /马来西亚/ }));
    await waitFor(() => {
      expect(vi.mocked(fetchAdjudicationQueue).mock.calls.some(([params]) =>
        params?.cc === 'MY' && params.brand === undefined && params.model === undefined && params.platform === undefined,
      )).toBe(true);
    });
  });
  it('服务器模式默认进入「离均值差过大」队列：只暴露 3 类核心异常、保留品牌/平台筛选、多周 SVG 轨迹与无 .0 价格', async () => {
    renderPage();
    await screen.findByTestId('adj-cand-0');
    expect(screen.getByTestId('adj-queue-outlier').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('adj-queue-outlier').textContent).toContain('离均值差过大');
    expect(screen.getByTestId('adj-queue-mom').textContent).toContain('环比异常');
    expect(screen.getByTestId('adj-queue-spread').textContent).toContain('多候选价差');
    expect(screen.getByTestId('adj-queue-gap').textContent).toContain('缺数');
    expect(screen.queryByTestId('adj-queue-same_price')).toBeNull();
    expect(screen.queryByTestId('adj-queue-cross_platform')).toBeNull();
    expect(screen.queryByTestId('adj-queue-rrp_ratio')).toBeNull();
    expect(screen.queryByTestId('adj-queue-single_week')).toBeNull();
    expect(document.querySelector('.ant-select[aria-label="裁决品牌筛选"]')).not.toBeNull();
    expect(document.querySelector('.ant-select[aria-label="裁决平台筛选"]')).not.toBeNull();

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

  it('J/K 上下切组、切换「环比异常」队列、切换表格视图无缝衔接', async () => {
    renderPage();
    await screen.findByTestId('adj-item-G1');
    fireEvent.keyDown(window, { key: 'j' });
    await waitFor(() => expect(screen.getByTestId('adj-item-G2').getAttribute('data-active')).toBe('true'));
    fireEvent.keyDown(window, { key: 'k' });
    await waitFor(() => expect(screen.getByTestId('adj-item-G1').getAttribute('data-active')).toBe('true'));

    // 点击「环比异常」切换到环比异常队列
    fireEvent.click(screen.getByTestId('adj-queue-mom'));
    await waitFor(() => expect(fetchAdjudicationQueue).toHaveBeenCalledWith(expect.objectContaining({ queue: 'mom' })));
    await screen.findByTestId('adj-item-GM1');

    // 顶栏切换到「展示明细」视图
    fireEvent.click(within(screen.getByLabelText('视图切换')).getByText('展示明细', { selector: '.ant-segmented-item-label' }));
    await screen.findByTestId('table-select-all');
  });

  it('全选当前已加载 + 批量采信规则价（自动补拉未加载组详情并清空兄弟采信）', async () => {
    renderPage();
    await screen.findByTestId('adj-cand-0');
    expect(screen.getByLabelText('选择 Mate 80 Pro')).toBeTruthy();

    fireEvent.click(screen.getByTestId('adj-select-all'));
    const batchBar = await screen.findByTestId('adj-batch-bar');
    expect(batchBar.textContent).toContain('已选 2 组');

    // 点批量采信规则价：G2 尚未在右侧打开过，自动调 fetchAdjudicationDetail('G2') 后单次 patch 写入
    fireEvent.click(screen.getByTestId('adj-batch-adopt-btn'));
    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(1));
    expect(fetchAdjudicationDetail).toHaveBeenCalledWith('G2');
    const [table, upserts, deletes, , opts] = vi.mocked(writeRows).mock.calls[0];
    expect(table).toBe('价格主表');
    expect(deletes).toEqual([]);
    expect(opts).toEqual({ patch: true });
    expect(upserts).toEqual(
      expect.arrayContaining([
        { 行ID: 'P1001', 采信: '是' },
        { 行ID: 'P2002', 采信: '' },
        { 行ID: 'P2001', 采信: '是' },
      ]),
    );
    expect(refreshPack).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId('adj-batch-bar')).toBeNull());
  });

  it('批量改价弹窗支持固定值与百分比调价，按 patch 模式原子写入', async () => {
    renderPage();
    await screen.findByTestId('adj-cand-0');
    fireEvent.click(screen.getByLabelText('选择 Mate 80 Pro'));
    fireEvent.click(screen.getByTestId('adj-batch-edit-btn'));

    const modal = await screen.findByTestId('adj-batch-edit-modal');
    const dialog = modal.closest('.ant-modal') as HTMLElement;
    expect(within(dialog).getByTestId('adj-batch-edit-preview').textContent).toContain('Mate 80 Pro');

    // 先验证固定值模式预览
    fireEvent.change(within(dialog).getByTestId('adj-batch-price-input'), { target: { value: '3500' } });
    expect(within(dialog).getByTestId('adj-batch-edit-preview').textContent).toContain('3,500');

    // 再切到按比例调价 -10% 并提交
    fireEvent.click(within(dialog).getByText('按比例调价 (%)', { selector: '.ant-segmented-item-label' }));
    fireEvent.change(within(dialog).getByTestId('adj-batch-price-pct-input'), { target: { value: '-10' } });
    fireEvent.click(within(dialog).getByTestId('adj-batch-edit-submit'));

    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(1));
    expect(vi.mocked(writeRows).mock.calls[0]).toEqual([
      '价格主表',
      [{ 行ID: 'P1001', 平台成交价: '3329.1' }],
      [],
      expect.stringContaining('批量改价'),
      { patch: true },
    ]);
    expect(refreshPack).toHaveBeenCalledTimes(1);
  });

  it('批量忽略（默认备注可编辑）、批量补采（去重）、批量删异常周（确认框原子删除）', async () => {
    h.tasks = [makeRow('T1', { 周: '2026W48', 型号: 'Pura 80 Ultra', 平台: 'Noon', 状态: '待补采' })];
    renderPage();
    await screen.findByTestId('adj-cand-0');
    fireEvent.click(screen.getByTestId('adj-select-all'));
    await screen.findByTestId('adj-batch-bar');

    // 1. 批量忽略（默认「批量人工确认忽略」）
    fireEvent.click(screen.getByTestId('adj-batch-ignore-btn'));
    const noteInput = (await screen.findByTestId('adj-batch-ignore-note')) as HTMLInputElement;
    expect(noteInput.value).toBe('批量人工确认忽略');
    fireEvent.change(noteInput, { target: { value: '核实为官网促销价' } });
    fireEvent.click(screen.getByRole('button', { name: '确认忽略' }));
    await waitFor(() => expect(ignoreIssuesBatch).toHaveBeenCalledWith(['iss-g1', 'iss-g2'], '核实为官网促销价'));

    // 2. 批量补采（G2 已有待补采任务被跳过，仅生成 G1）
    fireEvent.click(screen.getByTestId('adj-select-all'));
    fireEvent.click(await screen.findByTestId('adj-batch-recrawl-btn'));
    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(1));
    expect(vi.mocked(writeRows).mock.calls[0][0]).toBe('补采任务');
    expect(vi.mocked(writeRows).mock.calls[0][1]).toHaveLength(1);
    expect(vi.mocked(writeRows).mock.calls[0][1][0]).toMatchObject({ 型号: 'Mate 80 Pro', 状态: '待补采' });

    // 3. 批量删异常周（确认框）
    fireEvent.click(screen.getByTestId('adj-select-all'));
    fireEvent.click(await screen.findByTestId('adj-batch-delete-btn'));
    const delModal = await screen.findByTestId('adj-batch-delete-modal');
    expect(delModal.textContent).toContain('2');
    expect(delModal.textContent).toContain('4');
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(2));
    const [delTable, delUpserts, delIds] = vi.mocked(writeRows).mock.calls[1];
    expect(delTable).toBe('价格主表');
    expect(delUpserts).toEqual([]);
    expect([...delIds].sort()).toEqual(['P1001', 'P1002', 'P2001', 'P2002']);
    expect(refreshPack).toHaveBeenCalledTimes(1);
  });

  it('点击「缺数」打开缺数清单：支持全选 + 一键批量生成补采任务', async () => {
    h.priceRows = [
      makeRow('PG1', { 周: '2026W45', 型号: 'Mate 80 Pro', 平台: 'Amazon AE', 平台成交价: '3699' }),
      makeRow('PG2', { 周: '2026W48', 型号: 'Mate 80 Pro', 平台: 'Amazon AE', 平台成交价: '3799' }),
      makeRow('PG3', { 周: '2026W46', 型号: 'Pura 80 Ultra', 平台: 'Noon', 平台成交价: '4299' }),
      makeRow('PG4', { 周: '2026W48', 型号: 'Pura 80 Ultra', 平台: 'Noon', 平台成交价: '4399' }),
    ];
    h.gapIssues = [
      { id: 'gap-1', kind: 'gap', kindLabel: '缺周', key: ['AE', 'Amazon AE', 'HUAWEI', 'Mate 80 Pro', '12+512GB'], rowIds: [], detail: '2026W45–2026W48 缺 2 周' },
      { id: 'gap-2', kind: 'gap', kindLabel: '缺周', key: ['AE', 'Noon', 'HUAWEI', 'Pura 80 Ultra', '12+512GB'], rowIds: [], detail: '2026W46–2026W48 缺 1 周' },
    ];
    renderPage();
    await screen.findByTestId('adj-cand-0');
    fireEvent.click(screen.getByTestId('adj-queue-gap'));

    const gapModal = await screen.findByTestId('gap-list-modal');
    fireEvent.click(await within(gapModal).findByTestId('gap-select-all'));
    fireEvent.click(within(gapModal).getByTestId('gap-batch-make-tasks'));

    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(1));
    const [tbl, tasks] = vi.mocked(writeRows).mock.calls[0];
    expect(tbl).toBe('补采任务');
    expect(tasks.length).toBe(3); // 2026W46, 2026W47 for Mate 80 Pro + 2026W47 for Pura 80 Ultra
    expect(tasks.map((t) => `${t['型号']}:${t['周']}`).sort()).toEqual([
      'Mate 80 Pro:2026W46',
      'Mate 80 Pro:2026W47',
      'Pura 80 Ultra:2026W47',
    ]);
  });

  it('全选可切正常项 + 批量切至正常候选：调用专用后端接口、支持一键撤销并在候选卡标出「推荐正常候选」', async () => {
    renderPage();
    await screen.findByTestId('adj-cand-0');

    // G2 为唯一有 normalCandidateRowId 的组，点「全选可切正常项（1）」只选中 G2
    const pickSwitchable = screen.getByTestId('adj-select-switchable');
    expect(pickSwitchable.textContent).toContain('1');
    fireEvent.click(pickSwitchable);

    const batchBtn = await screen.findByTestId('adj-batch-normal-btn');
    expect(batchBtn.textContent).toContain('批量切至正常候选（1）');
    fireEvent.click(batchBtn);

    await waitFor(() => expect(batchSwitchNormalCandidates).toHaveBeenCalledWith(['G2']));
    expect(refreshPack).toHaveBeenCalledTimes(1);

    // 验证撤销条可还原 restoreRows
    const undoBtn = await screen.findByTestId('adj-undo-btn');
    fireEvent.click(undoBtn);
    await waitFor(() => expect(writeRows).toHaveBeenCalledTimes(1));
    expect(vi.mocked(writeRows).mock.calls[0][1]).toEqual([
      { 行ID: 'P2001', 采信: '' },
      { 行ID: 'P2002', 采信: '是' },
    ]);

    // 切到 G2 查看候选卡上的「推荐正常候选」标签
    fireEvent.click(screen.getByTestId('adj-item-G2'));
    const judge = await screen.findByTestId('adj-judge-pane');
    await waitFor(() => expect(within(judge).getByText('推荐正常候选')).toBeTruthy());
  });

  it('首屏加载中队列计数显示 — 不闪烁 0；未筛选态按 gap+mom+outlier 同步侧栏角标，筛选后不覆写全局角标', async () => {
    const badges: Array<number | null | undefined> = [];
    const onBadge = (e: Event) => {
      const detail = (e as CustomEvent<{ priceSpread?: number | null }>).detail;
      if (detail && 'priceSpread' in detail) badges.push(detail.priceSpread);
    };
    window.addEventListener(ADMIN_BADGE_EVENT, onBadge);

    let resolveFirst!: (val: AdjudicationQueueResult) => void;
    const deferred = new Promise<AdjudicationQueueResult>((r) => {
      resolveFirst = r;
    });
    vi.mocked(fetchAdjudicationQueue).mockImplementationOnce(() => deferred);

    try {
      renderPage();

      // 加载中：三类核心异常 pill 与「待裁决」计数均显示 —，不闪烁 0
      expect(screen.getByTestId('adj-queue-outlier').textContent).toContain('—');
      expect(screen.getByTestId('adj-queue-mom').textContent).toContain('—');
      expect(screen.getByTestId('adj-queue-gap').textContent).toContain('—');
      expect(screen.getByTestId('adj-queue-list').textContent).toContain('— 组');

      resolveFirst(h.queueOutlier!);
      await screen.findByTestId('adj-cand-0');

      // 徽标口径 = gap(2) + mom(1) + outlier(2) = 5（而非 stats.spreadGroups = 4993）
      expect(badges).toEqual([5]);

      // 搜索框占位为「搜索型号 / 品牌 / 店铺 / 规格」，输入筛选触发二次查询时不覆写全局红点角标
      const searchInput = screen.getByPlaceholderText('搜索型号 / 品牌 / 店铺 / 规格');
      vi.mocked(fetchAdjudicationQueue).mockImplementationOnce(async () => ({
        ...h.queueOutlier!,
        queueCounts: { ...h.queueOutlier!.queueCounts, outlier: 1, mom: 0, gap: 0 },
      }));
      fireEvent.change(searchInput, { target: { value: 'Mate' } });
      fireEvent.keyDown(searchInput, { key: 'Enter', code: 'Enter' });
      await waitFor(() => expect(screen.getByTestId('adj-queue-outlier').textContent).toContain('1'));
      expect(badges).toEqual([5]);
    } finally {
      window.removeEventListener(ADMIN_BADGE_EVENT, onBadge);
    }
  });

  it('按策略批量采信 + 明显环比异常筛选与徽标 + 一键修复全队列正常项', async () => {
    renderPage();
    await screen.findByTestId('adj-cand-0');

    // 1. 全选后打开「按策略批量采信」菜单并选择「按最新采集日期批量采信」
    fireEvent.click(screen.getByTestId('adj-select-all'));
    const stratBtn = await screen.findByTestId('adj-batch-strategy-btn');
    fireEvent.click(stratBtn);
    fireEvent.click(await screen.findByText('按最新采集日期批量采信'));
    await waitFor(() => expect(batchAdoptCandidates).toHaveBeenCalledWith(['G1', 'G2'], 'latest_date'));
    expect(refreshPack).toHaveBeenCalled();

    // 2. 切到「环比异常」队列：显示明显环比徽标与「仅看明显环比异常」复选框
    fireEvent.click(screen.getByTestId('adj-queue-mom'));
    const badge = await screen.findByTestId('adj-obvious-mom-badge');
    expect(badge.textContent).toContain('-46.7%');
    const onlyCb = screen.getByTestId('adj-only-obvious-mom');
    fireEvent.click(onlyCb);
    await waitFor(() =>
      expect(fetchAdjudicationQueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ queue: 'mom', onlyObvious: true }),
      ),
    );
  });

  it('2026-12-11：放开 IoT/PC 6 产业 + 一键最平滑颜色连贯预览采信 + 历史单候选静默提示', async () => {
    expect(INDUSTRY_ORDER).toEqual(['phone', 'tablet', 'wearable', 'audio', 'iot', 'pc']);
    h.queueOutlier!.stats = { ...h.queueOutlier!.stats, suppressedHistoricalSingle: 42 };
    renderPage();
    await screen.findByTestId('adj-cand-0');

    expect(screen.getByTestId('adj-queue-list').textContent).toContain('已静默 42 条历史单候选');

    fireEvent.click(screen.getByTestId('adj-smooth-auto-btn'));
    const modal = await screen.findByTestId('adj-smooth-preview-modal');
    expect(fetchSmoothAdoptPreview).toHaveBeenCalled();
    await waitFor(() => expect(modal.textContent).toContain('颜色连贯优先'));
    expect(modal.textContent).toContain('颜色分化');

    fireEvent.click(screen.getByRole('button', { name: /确认采信全部 1 组/ }));
    await waitFor(() => expect(batchAdoptCandidates).toHaveBeenCalledWith(['G2'], 'smooth_coherent'));
    expect(refreshPack).toHaveBeenCalled();
  });
});
