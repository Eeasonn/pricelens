// @vitest-environment jsdom
/**
 * 2026-12-06 第 II 批前端回归测试：
 * 1) LoginGate：已去掉首次进入强制改密拦截，直接进入主界面
 * 2) CandidateModal：清空成交价保存时弹警告且不调用 writeRows
 * 3) MasterTablesPage：静态只读模式下销量表展示 sales-static-readonly-notice
 * 4) PlatformCompareView：多平台对比透传 fixMode 并渲染 fix-mode-bar，fixHrefOf 带平台参数
 * 5) applyDataPack：解码列式 gzip salesPackB64（wire payload sales 为 []）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { gzipSync, strToU8 } from 'fflate';
import type { ReactElement } from 'react';
import type { TableRow } from '../adminApi';

const harness = vi.hoisted(() => ({
  serviceMode: true,
  priceRows: [] as TableRow[],
  mains: [] as unknown[],
  set: vi.fn(),
  noop: vi.fn(),
}));

vi.mock('../serviceMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../serviceMode')>();
  return {
    ...actual,
    isServiceMode: () => harness.serviceMode,
  };
});

vi.mock('../adminApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../adminApi')>();
  return {
    ...actual,
    fetchAllRows: vi.fn(async () => ({ total: 0, rows: [], columns: [] })),
    queryTable: vi.fn(async (table: string) =>
      table === '价格主表'
        ? { total: harness.priceRows.length, rows: harness.priceRows, columns: actual.PRICE_COLUMNS }
        : { total: 0, rows: [], columns: [] },
    ),
    writeRows: vi.fn(async () => ({
      results: [],
      summary: { update: 1, new: 0, unchanged: 0, error: 0 },
      backupId: 'BK-BATCH2',
      packVersion: 'v-batch2',
    })),
    refreshPack: vi.fn(async () => ({ ok: true, reason: null })),
    importFile: vi.fn(),
  };
});

vi.mock('echarts/core', async () => await import('../../chart/PriceTrend/__tests__/echartsStub'));
vi.mock('echarts/charts', () => ({ BarChart: {}, LineChart: {}, ScatterChart: {} }));
vi.mock('echarts/components', () => ({
  GridComponent: {},
  TooltipComponent: {},
  LegendComponent: {},
  MarkAreaComponent: {},
  MarkLineComponent: {},
  MarkPointComponent: {},
  DataZoomComponent: {},
  BrushComponent: {},
  VisualMapComponent: {},
}));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }));

vi.mock('../../dataModel/aggregate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../dataModel/aggregate')>();
  const stubBuildSeries = (q: { groups: { modelId: string; platform: unknown }[] }) =>
    q.groups.map((g, i) => ({
      key: `${g.modelId}__12GB+256GB`,
      isOwn: i === 0,
      brand: 'HUAWEI',
      label: `${g.modelId} 12GB+256GB`,
      skuIds: ['own-huawei-nova-15__12-256gb__black'],
      color: '#4C6EF5',
      points: Array.from({ length: 12 }, (_, k) => ({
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

vi.mock('../../state/FiltersContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../state/FiltersContext')>();
  const actions = {
    set: harness.set,
    reset: harness.noop,
    setMains: harness.noop,
    setCardCompares: harness.noop,
    autoMatchCard: harness.noop,
    autoMatchAll: harness.noop,
    setSelectionPlatform: harness.noop,
    setGranularity: harness.noop,
  } as unknown as import('../../state/filtersTypes').FiltersActions;
  return {
    ...actual,
    useFilters: () => ({ state: { ...actual.defaultFilters, mains: harness.mains as never }, actions }),
  };
});

import LoginGate from '../../auth/LoginGate';
import { AUTH_SESSION_KEY, clearAuthSession, currentSession, readAuthSession, startAuthSession } from '../../auth/session';
import { normalizeSalesRows } from '../../dataModel/salesIngest';
import CandidateModal from '../../pages/admin/CandidateModal';
import MasterTablesPage from '../../pages/admin/MasterTablesPage';
import SalesDetailPage from '../../pages/admin/SalesDetailPage';
import { writeRows } from '../adminApi';
import PriceTrend from '../../chart/PriceTrend/index';
import { fixHrefOf } from '../../chart/PriceTrend/fixMode';
import { SlotUiProvider } from '../../components/ProductPicker/slotUi';
import { ChartContentProvider } from '../../state/chartContent';
import {
  applyDataPack,
  dimBenchmark,
  dimChannel,
  dimFx,
  dimProduct,
  dimPromo,
  dimRegion,
  dimTier,
  dimTime,
  factSalesWeekly,
  type PricelensDataPack,
} from '../index';

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

if (typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

const sessionStore = new Map<string, string>();
if (!window.sessionStorage || typeof window.sessionStorage.getItem !== 'function') {
  Object.defineProperty(window, 'sessionStorage', {
    configurable: true,
    writable: true,
    value: {
      get length(): number {
        return sessionStore.size;
      },
      getItem: (k: string): string | null => sessionStore.get(k) ?? null,
      setItem: (k: string, v: string): void => {
        sessionStore.set(k, String(v));
      },
      removeItem: (k: string): void => {
        sessionStore.delete(k);
      },
      clear: (): void => {
        sessionStore.clear();
      },
      key: (i: number): string | null => [...sessionStore.keys()][i] ?? null,
    },
  });
}

function renderWithAntd(ui: ReactElement) {
  return render(<AntdApp>{ui}</AntdApp>);
}

describe('batch2 2026-12-06 frontend regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    harness.serviceMode = true;
    harness.priceRows = [];
    harness.mains = [
      {
        id: 'card-a',
        main: { modelId: 'own-huawei-nova-15', romram: '12+256 GB', skuIds: ['own-huawei-nova-15__12-256gb__black'], platform: null },
        compares: [],
      },
    ];
    sessionStore.clear();
    window.sessionStorage.clear?.();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('LoginGate 即使历史会话带 mustChangePassword 也不再展示强制改密页，直接放行进入主界面', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.includes('/api/auth/me')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ authenticated: true, user: 'admin', role: 'admin', mustChangePassword: true }),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }),
    );
    clearAuthSession();
    startAuthSession(Date.now(), { user: 'admin', role: 'admin', mode: 'server', mustChangePassword: true });
    render(
      <LoginGate>
        <div data-testid="protected-app">PROTECTED</div>
      </LoginGate>,
    );
    expect(await screen.findByTestId('protected-app')).toBeTruthy();
    expect(screen.queryByTestId('force-password-card')).toBeNull();
  });

  it('CandidateModal 清空平台成交价保存时弹出警告且不提交空价覆写', async () => {
    const baseRow: TableRow = {
      行ID: 'P-BATCH2-1',
      周: '2026W48',
      采集日期: '2026-11-25',
      国家编码: 'SA',
      产业: '手机',
      品牌: 'HUAWEI',
      型号: 'Pura 80',
      配置1: '12+256GB',
      配置2: '',
      配置3: '',
      配置4: '',
      网络制式: '',
      材质: '',
      平台: 'Amazon.sa',
      渠道: 'Amazon.sa',
      颜色: 'Black',
      店铺: 'Amazon.sa',
      平台成交价: '3299',
      平台划线价: '3599',
      是否套装: '否',
      版本: '1',
      版本说明: '',
      采信: '',
    };
    harness.priceRows = [baseRow];

    renderWithAntd(<CandidateModal base={baseRow} canEdit onClose={vi.fn()} onDone={vi.fn()} />);

    const editBtn = await screen.findByRole('button', { name: '编辑候选 #1' });
    fireEvent.click(editBtn);
    await screen.findByTestId('candidate-edit-panel');

    const priceInput = screen.getByLabelText('候选成交价');
    fireEvent.change(priceInput, { target: { value: '' } });
    fireEvent.click(screen.getByTestId('save-candidate-edit'));

    expect(await screen.findByText(/平台成交价不能为空/)).toBeTruthy();
    expect(writeRows).not.toHaveBeenCalled();
  });

  it('SalesDetailPage 在静态只读模式下展示只读提示', async () => {
    harness.serviceMode = false;
    renderWithAntd(<SalesDetailPage canEdit={false} />);
    expect(await screen.findByTestId('sales-static-readonly-notice')).toBeTruthy();
  });

  it('PlatformCompareView 在多平台对比下渲染 fix-mode-bar 且 fixHrefOf 携带平台参数', async () => {
    const href = fixHrefOf(
      {
        seriesKey: 'shop-1',
        skuId: dimProduct[0]?.sku_id ?? null,
        brand: 'HUAWEI',
        platform: 'Amazon.sa',
        bucketId: '202648',
      },
      'SA',
      'week',
    );
    expect(href).toContain('platform=Amazon.sa');

    render(
      <SlotUiProvider>
        <ChartContentProvider>
          <PriceTrend fixMode onExitFixMode={vi.fn()} />
        </ChartContentProvider>
      </SlotUiProvider>,
    );

    fireEvent.click(screen.getByTestId('chart-settings-btn'));
    fireEvent.click(screen.getByTestId('chart-settings-v2-trigger'));
    fireEvent.click(screen.getByText('多平台对比 →'));

    await waitFor(() => {
      expect(screen.getByTestId('fix-mode-bar')).toBeTruthy();
    });
  });

  it('applyDataPack 在 sales 为空数组时解包列式 gzip salesPackB64', () => {
    const b64 = (obj: unknown): string => {
      const gz = gzipSync(strToU8(JSON.stringify(obj)));
      let bin = '';
      for (let i = 0; i < gz.length; i += 1) bin += String.fromCharCode(gz[i]);
      return btoa(bin);
    };
    const weeklyCh = dimChannel.find((c) => c.channel_id.startsWith('RU:')) ?? dimChannel[0];
    const fact = {
      v: 1,
      weeks: [dimTime[0].week_id],
      skus: [dimProduct[0].sku_id],
      channels: [weeklyCh.channel_id],
      dict: { url: ['https://example.test/a'], shot: [''], inst: [null], promo: [null], seller: ['—'] },
      cols: {
        w: [0],
        s: [0],
        h: [0],
        rrp: [100],
        p: [90],
        fx: [1],
        dd: [null],
        da: [null],
        b: [0],
        inst: [0],
        promo: [0],
        url: [0],
        shot: [0],
        seller: [0],
        t: ['2026-10-07 10:00'],
      },
    };
    const salesCol = {
      dict: {
        cc: ['SA'],
        model: [dimProduct[0].model_id],
        cat: ['all'],
        period: [dimTime[0].week_id],
        type: ['Sell-Out'],
      },
      rows: [[0, 0, 0, 0, 0, 0, 4321, 0]],
    };
    const pack: PricelensDataPack = {
      kind: 'pricelens-data-pack',
      v: 2,
      generatedAt: '2026-12-06T00:00:00.000Z',
      dims: {
        region: dimRegion,
        product: dimProduct,
        channel: dimChannel,
        time: dimTime,
        fx: dimFx,
        promo: dimPromo,
        benchmark: dimBenchmark,
        tier: dimTier,
      },
      factPackB64: b64(fact),
      salesPackB64: b64(salesCol),
      sales: [],
    };
    const res = applyDataPack(pack);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.counts.factSales).toBe(1);
    }
    expect(factSalesWeekly.some((r) => r.qty === 4321)).toBe(true);
  });

  it('session.ts：storage 事件清空 AUTH_SESSION_KEY 时跨标签页同步清掉 memorySession', () => {
    const s = startAuthSession(Date.now(), { user: 'alice', role: 'operator', mode: 'static' });
    expect(readAuthSession()?.user).toBe('alice');
    expect(currentSession()?.user).toBe('alice');

    window.localStorage?.removeItem?.(AUTH_SESSION_KEY);
    window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_KEY, newValue: null, oldValue: JSON.stringify(s) }));
    expect(readAuthSession()).toBeNull();
    expect(currentSession()).toBeNull();
  });

  it('salesIngest.ts：真实行与模拟行混入同一键时均标记为 mixed（两种先后顺序对称）', () => {
    const prod = dimProduct[0];
    const reg = dimRegion.find((r) => r.enabled)!;
    const wk = dimTime[dimTime.length - 1]!.week_id;
    expect(prod).toBeDefined();
    expect(reg).toBeDefined();

    const realRow = {
      country: reg.country_code,
      product: prod.model_name,
      modelId: prod.model_id,
      periodId: wk,
      qty: 100,
      category1: prod.cat1 ?? '',
      category2: prod.cat2 ?? '',
      category3: prod.cat3 ?? '',
    };
    const simRow = { ...realRow, qty: 50, psiType: 'simulated' };

    const a = normalizeSalesRows([realRow, simRow], { regions: dimRegion, products: dimProduct });
    expect(a.facts).toHaveLength(1);
    expect(a.facts[0].qty).toBe(150);
    expect(a.facts[0].psiType).toBe('mixed');

    const b = normalizeSalesRows([simRow, realRow], { regions: dimRegion, products: dimProduct });
    expect(b.facts).toHaveLength(1);
    expect(b.facts[0].qty).toBe(150);
    expect(b.facts[0].psiType).toBe('mixed');
  });
});
