// @vitest-environment jsdom
// 2026-12-05 全系统审计回归（AUD-C4 / D1 / D2 / D3 / D6）：
// · 穿戴裁决单前缀去重、隐藏态 Modal 不锁死 J/K 快捷键、只读隐藏 A 提示、加载更多后重刷保持队列长度
// · 价格明细 RRP 折扣率正负号、复制选中行清空采信
// · PromoPage 严格日期校验 parsePromoDate('2026-02-30')
// · BenchmarkPage 保存期间继续改同一规格不被保存完成误清
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import type { AdjudicationDetailResult, AdjudicationQueueItem, AdjudicationQueueResult, CleanIssue, QueryParams, TableRow } from '../../../data/adminApi';

const h = vi.hoisted(() => ({
  queuePages: [] as AdjudicationQueueItem[],
  details: new Map<string, AdjudicationDetailResult>(),
  priceRows: [] as TableRow[],
  benchRows: [] as TableRow[],
  issues: [] as CleanIssue[],
  writeCalls: [] as { table: string; upserts: TableRow[]; deletes: string[]; reason: string }[],
}));

vi.mock('../../../data/serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/serviceMode')>();
  return { ...actual, isServiceMode: vi.fn(() => true) };
});

vi.mock('../../../data/adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/adminApi')>();
  return {
    ...actual,
    fetchAdjudicationQueue: vi.fn(async (params: { offset?: number; limit?: number } = {}) => {
      const offset = params.offset ?? 0;
      const limit = params.limit ?? 60;
      const slice = h.queuePages.slice(offset, offset + limit);
      const stats = {
        totalRows: h.queuePages.length * 2,
        totalGroups: h.queuePages.length,
        multiGroups: h.queuePages.length,
        spreadGroups: h.queuePages.length,
        samePriceGroups: 0,
        adoptedGroups: 0,
        gapIssues: 0,
      };
      const queueCounts = {
        spread: h.queuePages.length,
        same_price: 0,
        mom: 0,
        cross_platform: 0,
        outlier: 0,
        rrp_ratio: 1,
        single_week: 0,
        version_diff: h.queuePages.length,
        gap: 0,
      };
      return {
        queue: 'spread',
        total: h.queuePages.length,
        stats,
        queueCounts,
        items: slice,
      } satisfies AdjudicationQueueResult;
    }),
    fetchAdjudicationDetail: vi.fn(async (id: string) => h.details.get(id)!),
    fetchRawCommitStatus: vi.fn(async () => ({
      rawRows: 10,
      displayRows: 8,
      hasPendingRawCommit: false,
      preview: {
        workRows: 10,
        dashboardRows: 8,
        collapsedVersions: 2,
        invalidSkipped: 0,
        trustedUsedCount: 0,
        displayRowsBefore: 8,
        willInsert: 0,
        willUpdate: 0,
        unchanged: 8,
        willKeepUntouched: 0,
        willRemoveOnReplace: 0,
      },
      tablesVersion: 'v1',
    })),
    queryTable: vi.fn(async (table: string, params: QueryParams = {}) => {
      if (table === '补采任务') return { total: 0, rows: [], columns: [] };
      const filters = params.filters ?? {};
      const matched = h.priceRows.filter((r) => Object.entries(filters).every(([k, v]) => !v || (r[k] ?? '') === v));
      return { total: matched.length, rows: matched, columns: actual.PRICE_COLUMNS };
    }),
    fetchAllRows: vi.fn(async (table: string) => {
      if (table === '对标表') return { total: h.benchRows.length, rows: [...h.benchRows], columns: [] };
      return { total: h.priceRows.length, rows: [...h.priceRows], columns: actual.PRICE_COLUMNS };
    }),
    fetchCleanCheck: vi.fn(async () => ({
      total: h.issues.length,
      counts: { rrp_ratio: h.issues.length },
      issues: h.issues,
      config: { ...actual.DEFAULT_CLEAN_CONFIG },
      defaults: { ...actual.DEFAULT_CLEAN_CONFIG },
    })),
    writeRows: vi.fn(async (table: string, upserts: TableRow[], deletes: string[], reason: string) => {
      h.writeCalls.push({ table, upserts, deletes, reason });
      return { results: [], summary: { update: upserts.length, new: 0, unchanged: 0, error: 0 }, backupId: 'BK-20261205' };
    }),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
  };
});

import PriceDetailPage from '../PriceDetailPage';
import { parsePromoDate } from '../PromoPage';
import BenchmarkPage from '../BenchmarkPage';
import { dimProduct, dimRegion, factPriceWeekly } from '../../../data';
import { currentPricesByGroup, groupKeyOf } from '../../../dataModel/tierPrice';
import { fetchAdjudicationQueue, writeRows } from '../../../data/adminApi';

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

const memStore = new Map<string, string>();
const memStorage = {
  get length() {
    return memStore.size;
  },
  clear: () => memStore.clear(),
  getItem: (k: string) => memStore.get(String(k)) ?? null,
  key: (i: number) => [...memStore.keys()][i] ?? null,
  removeItem: (k: string) => {
    memStore.delete(String(k));
  },
  setItem: (k: string, v: string) => {
    memStore.set(String(k), String(v));
  },
};
let origStorageDesc: PropertyDescriptor | undefined;
beforeAll(() => {
  origStorageDesc = Object.getOwnPropertyDescriptor(window, 'localStorage');
  Object.defineProperty(window, 'localStorage', { configurable: true, enumerable: true, get: () => memStorage });
});
afterAll(() => {
  if (origStorageDesc) Object.defineProperty(window, 'localStorage', origStorageDesc);
  else delete (window as { localStorage?: unknown }).localStorage;
});

const mkRow = (id: string, over: Partial<TableRow> = {}): TableRow => ({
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
  产业: '穿戴',
  品牌: 'HUAWEI',
  型号: 'Watch Ultimate 2',
  配置1: '48mm',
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
  链接: 'https://example.test/watch',
  截图: '',
  ...over,
});

function setupQueue(count: number): void {
  h.queuePages = Array.from({ length: count }, (_, idx) => {
    const id = `G${idx + 1}`;
    const displayName = idx === 0 ? 'Huawei Watch Ultimate 2' : `Watch Model ${idx + 1}`;
    const item: AdjudicationQueueItem = {
      id,
      week: '2026W48',
      cc: 'AE',
      countryName: '阿联酋',
      industry: '穿戴',
      brand: 'HUAWEI',
      model: idx === 0 ? 'Watch Ultimate 2' : `Watch Model ${idx + 1}`,
      displayName,
      config: '48mm',
      platform: 'Amazon AE',
      currency: 'AED',
      candidateCount: 2,
      pricedCount: 2,
      minPrice: 3699,
      maxPrice: 4199,
      spreadPct: 13.5,
      isMulti: true,
      isSamePrice: false,
      hasSpread: true,
      hasAdopted: false,
      adoptedRowId: '',
      pickedRowId: `P${idx + 1}-1`,
      rulePickedRowId: `P${idx + 1}-1`,
      anomalyKinds: ['version_diff'],
      anomalyLabels: ['候选价差'],
      groupFilters: { 国家编码: 'AE', 平台: 'Amazon AE', 型号: displayName, 周: '2026W48' },
    };
    const r1 = mkRow(`P${idx + 1}-1`, { 型号: item.model, 平台成交价: '3699.0' });
    const r2 = mkRow(`P${idx + 1}-2`, { 型号: item.model, 颜色: 'Blue', 平台成交价: '4199.0' });
    h.details.set(id, {
      group: item,
      candidates: [
        {
          ordinal: 1,
          rowId: r1['行ID'],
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
          url: r1['链接'],
          screenshot: '',
          seriesKey: 'Amazon Official · Black',
          row: r1,
        },
        {
          ordinal: 2,
          rowId: r2['行ID'],
          color: 'Blue',
          store: 'ThirdParty',
          crawledAt: '2026-11-26',
          version: '2',
          note: '',
          price: 4199,
          rrp: 4199,
          priceUsd: 1143.3,
          currency: 'AED',
          bundle: false,
          trusted: false,
          isPicked: false,
          isRulePicked: false,
          diffFromMinPct: 13.5,
          url: r2['链接'],
          screenshot: '',
          seriesKey: 'ThirdParty · Blue',
          row: r2,
        },
      ],
      history: { weeks: ['2026W48'], currentWeek: '2026W48', series: [{ key: 'k', label: 'k', points: [{ week: '2026W48', price: 3699, rowId: r1['行ID'] }] }], otherPlatforms: [] },
      issues: [],
    });
    return item;
  });
}

afterEach(() => {
  cleanup();
  memStore.clear();
  h.writeCalls.length = 0;
  h.priceRows = [];
  h.benchRows = [];
  h.issues = [];
  vi.clearAllMocks();
  for (const el of document.querySelectorAll('.test-fake-modal-wrap')) el.remove();
  window.history.replaceState(null, '', '/');
});

describe('AUD-D1 / D2 / D3: PriceAdjudicationView 前缀去重、可见弹窗快捷键守卫与队列窗口保持', () => {
  it('穿戴队列项与右详情只展示单一品牌前缀；隐藏态 .ant-modal-wrap 不锁死 J/K，可见 Modal 拦截', async () => {
    window.history.replaceState(null, '', '/?p=config&s=price&view=judge&sub=week');
    setupQueue(2);
    render(
      <AntdApp>
        <PriceDetailPage canEdit filters={{}} onFiltersChange={() => {}} />
      </AntdApp>,
    );
    await screen.findByTestId('adj-cand-0');
    const itemText = screen.getByTestId('adj-item-G1').textContent ?? '';
    expect(itemText).toContain('Huawei Watch Ultimate 2');
    expect(itemText).not.toMatch(/(?:华为|Huawei)\s+Huawei\s+Watch Ultimate 2/i);

    const headerText = screen.getByTestId('adj-judge-pane').textContent ?? '';
    expect(headerText).toContain('Huawei Watch Ultimate 2');
    expect(headerText).not.toMatch(/(?:华为|Huawei)\s+Huawei\s+Watch Ultimate 2/i);

    // 模拟已关闭但保留在 DOM 中的 DataHelpModal（display: none）
    const hiddenWrap = document.createElement('div');
    hiddenWrap.className = 'ant-modal-wrap test-fake-modal-wrap';
    hiddenWrap.style.display = 'none';
    document.body.appendChild(hiddenWrap);

    fireEvent.keyDown(window, { key: 'j' });
    await waitFor(() => expect(screen.getByTestId('adj-item-G2').getAttribute('data-active')).toBe('true'));

    // 打开真实可见弹窗时应阻止 K 快捷键
    hiddenWrap.style.display = 'block';
    fireEvent.keyDown(window, { key: 'k' });
    expect(screen.getByTestId('adj-item-G2').getAttribute('data-active')).toBe('true');
  });

  it('只读角色隐藏 A 采信快捷键提示', async () => {
    window.history.replaceState(null, '', '/?p=config&s=price&view=judge&sub=week');
    setupQueue(1);
    render(
      <AntdApp>
        <PriceDetailPage canEdit={false} filters={{}} onFiltersChange={() => {}} />
      </AntdApp>,
    );
    await screen.findByText(/（只读）/);
    const pane = screen.getByTestId('adj-judge-pane');
    expect(pane.textContent).toContain('（只读）');
    expect(pane.textContent).not.toContain('A 采信');
  });

  it('加载更多超过 60 条后执行采信刷新，重拉队列保持 >= 已加载条数', async () => {
    window.history.replaceState(null, '', '/?p=config&s=price&view=judge&sub=week');
    setupQueue(65);
    render(
      <AntdApp>
        <PriceDetailPage canEdit filters={{}} onFiltersChange={() => {}} />
      </AntdApp>,
    );
    const moreBtn = await screen.findByText(/加载更多/);
    fireEvent.click(moreBtn);
    await screen.findByTestId('adj-item-G65');

    vi.mocked(fetchAdjudicationQueue).mockClear();
    fireEvent.click(screen.getByTestId('adj-adopt-btn'));
    await waitFor(() => expect(vi.mocked(fetchAdjudicationQueue).mock.calls.length).toBeGreaterThan(0));
    const reloadCall = vi.mocked(fetchAdjudicationQueue).mock.calls.find((c) => (c[0]?.offset ?? 0) === 0);
    expect(reloadCall?.[0]?.limit).toBeGreaterThanOrEqual(65);
  });
});

describe('AUD-C4 / D3: 展示明细 28 列纯净表头与新增行清空 Raw 字段', () => {
  it('展示明细（28 列）不渲染 Raw 专属列与异常固定列，直接呈现纯净前端展示数据', async () => {
    window.history.replaceState(null, '', '/?p=config&s=price');
    const rLow = mkRow('D1', { 产业: '手机', 周: '2026W47', 平台成交价: '80', 平台划线价: '100' });
    const rHigh = mkRow('D2', { 产业: '手机', 周: '2026W48', 平台成交价: '120', 平台划线价: '100' });
    h.priceRows = [rLow, rHigh];
    render(
      <AntdApp>
        <PriceDetailPage canEdit filters={{}} onFiltersChange={() => {}} />
      </AntdApp>,
    );
    await screen.findAllByText('Watch Ultimate 2');
    const headers = [...document.querySelectorAll('.ant-table-thead th')].map((th) => th.textContent ?? '');
    expect(headers).toContain('系列');
    expect(headers).toContain('店铺');
    for (const forbidden of ['异常', '行ID', '颜色', '版本', '版本说明', '采信']) {
      expect(headers).not.toContain(forbidden);
    }
    expect(document.querySelector('tr[data-row-key="D2"] .ant-table-row-expand-icon')).toBeNull();
  });

  it('展示明细（28 列）复制选中行保存时写入看板价格表，不夹带采信/店铺/颜色字段', async () => {
    window.history.replaceState(null, '', '/?p=config&s=price&view=table');
    h.priceRows = [mkRow('PT1', { 采信: '是', 产业: '手机', 品牌: 'HUAWEI', 型号: 'Mate 80 Pro', 配置1: '12+512GB' })];
    render(
      <AntdApp>
        <PriceDetailPage canEdit filters={{}} onFiltersChange={() => {}} />
      </AntdApp>,
    );
    await screen.findByText('Mate 80 Pro');
    const rowEl = document.querySelector('tr[data-row-key="PT1"]')!;
    fireEvent.click(rowEl);
    fireEvent.click(await screen.findByRole('button', { name: /复制选中行/ }));

    // 引导弹窗预填了复制行的国家/产品/平台，输入成交价后点「保存并入库」触发 writeRows，校验提交至 看板价格表 且新增行不带 采信
    await screen.findByTestId('price-add-modal');
    const priceInput = screen.getByTestId('price-add-price');
    fireEvent.change(priceInput, { target: { value: '5999' } });
    fireEvent.click(screen.getByTestId('price-add-save-btn'));
    await waitFor(() => expect(vi.mocked(writeRows)).toHaveBeenCalled());
    expect(h.writeCalls[0]?.table).toBe('看板价格表');
    const upsertRow = h.writeCalls[0]?.upserts[0];
    expect(upsertRow?.['采信'] ?? '').toBe('');
  });
});

describe('AUD-D6: PromoPage 日历严格解析与 BenchmarkPage 同规格保存竞态保护', () => {
  it('parsePromoDate 拒绝 2026-02-30 这类非法日历日期', () => {
    expect(parsePromoDate('2026-02-30')).toBeNull();
    expect(parsePromoDate('2026-02-28')?.format('YYYY-MM-DD')).toBe('2026-02-28');
  });

  it('BenchmarkPage 保存进行中继续编辑「同一规格」，保存完成后保留新改动而非误删', async () => {
    const enabledCcs = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort).map((r) => r.country_code);
    const firstCc = enabledCcs[0] ?? 'AE';
    const byCc = new Map(enabledCcs.map((c) => [c, currentPricesByGroup('phone', c)]));
    const priced = (sku: string) => factPriceWeekly.some((f) => f.sku_id === sku && f.country_code === firstCc && f.price_usd != null);
    const mainP = dimProduct.find((p) => p.is_own && p.industry === 'phone' && p.countries.includes(firstCc) && priced(p.sku_id))!;
    const mainGk = groupKeyOf(mainP.model_id, mainP.romram);
    const mainCcs = enabledCcs.filter((c) => byCc.get(c)?.get(mainGk)?.price.usd != null);
    const comp = dimProduct.find((p) => !p.is_own && p.industry === 'phone' && p.countries.includes(firstCc) && priced(p.sku_id))!;
    h.benchRows = mainCcs.map((c) => ({
      行ID: `B90001_${c}`,
      国家: c,
      主品牌: mainP.brand,
      主型号: mainP.model_name,
      主配置1: mainP.cat1 ?? '',
      主配置2: mainP.cat2 ?? '',
      主配置3: '',
      主配置4: '',
      对标次序: '1',
      竞品品牌: comp.brand,
      竞品型号: comp.model_name,
      竞品配置1: comp.cat1 ?? '',
      竞品配置2: comp.cat2 ?? '',
      竞品配置3: '',
      竞品配置4: '',
    }));

    let resolveWrite!: (v: unknown) => void;
    vi.mocked(writeRows).mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolveWrite = res;
        }) as never,
    );

    render(
      <AntdApp>
        <BenchmarkPage canEdit />
      </AntdApp>,
    );
    const row = (await screen.findAllByTestId('bench-main-row')).find((r) => r.getAttribute('data-model-id') === mainP.model_id && r.textContent?.includes('已配 1'))!;
    const unitKey = row.getAttribute('data-unit-key')!;

    // 先移除现有竞品触发保存，并通过多国确认框启动写入
    fireEvent.click(within(row).getAllByRole('button', { name: /^移除 / })[0]);
    await screen.findByTestId('admin-dirty-bar');
    fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }));
    await screen.findByTestId('bench-multi-save-confirm');
    fireEvent.click(screen.getByRole('button', { name: '确认保存' }));
    await waitFor(() => expect(vi.mocked(writeRows)).toHaveBeenCalledTimes(1));

    // 保存尚未返回：在同一个规格 row 的竞品格点开抽屉并勾选一项竞品
    const cell = within(row).getAllByTestId('bench-matrix-cell')[0].querySelector<HTMLElement>('.lpl-bench-cell')!;
    fireEvent.click(cell);
    const drawer = await screen.findByTestId('bench-spec-drawer');
    fireEvent.click(within(drawer).getAllByTestId('bench-drawer-candidate')[0]);

    resolveWrite({ results: [], summary: { update: 0, new: 1, unchanged: 0, error: 0 }, backupId: 'BK-RACE' });
    await waitFor(() => expect(vi.mocked(writeRows)).toHaveBeenCalledTimes(1));

    // 同一个规格因为在保存过程中又被改过，其未保存标记应继续保留
    await waitFor(() => {
      const targetRow = screen.getAllByTestId('bench-main-row').find((r) => r.getAttribute('data-unit-key') === unitKey)!;
      expect(targetRow.querySelector('[data-testid="bench-main-dirty"]')).not.toBeNull();
    });
  });
});
