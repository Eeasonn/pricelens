// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import usePageViewState, { writePageViewState } from '../usePageViewState';
import {
  decodeGroupConfigParam,
  readUrlMergeView,
  readUrlOverrides,
  readViewToggleFromUrl,
  serializeGroupConfigParam,
} from '../urlSync';
import { applyDataPack, dimChannel, dimDefaultPresentation, dimProduct, dimRegion, dimTime, factPriceWeekly } from '../../data';
import { defaultAutoComparesFor } from '../benchmark';
import { autoComparesFor, selKey, tidyMains } from '../mainSelection';
import { LPL } from '../lplKeys';
import { PageProvider } from '../PageContext';
import { defaultFilters, FiltersProvider, useFilters } from '../FiltersContext';
import type { MainProduct, ProductSelection } from '../filtersTypes';

const firstPhoneSel = (isOwn: boolean, offset = 0): ProductSelection => {
  const matches = dimProduct.filter((p) => p.industry === 'phone' && p.countries.includes('RU') && p.is_own === isOwn);
  const seen = new Set<string>();
  const uniq: typeof matches = [];
  for (const p of matches) {
    const modelId = p.sku_id.split('__')[0];
    const key = `${modelId}|${p.romram.replace(/\s+/g, '')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(p);
  }
  const hit = uniq[offset] ?? uniq[0];
  return { modelId: hit.sku_id.split('__')[0], romram: hit.romram, skuIds: [hit.sku_id] };
};

function ensureStorage(name: 'localStorage' | 'sessionStorage'): Storage {
  const g = globalThis as unknown as Record<string, Storage | undefined>;
  const w = window as unknown as Record<string, Storage | undefined>;
  if (w[name] && typeof w[name]!.clear === 'function') return w[name]!;
  const mem = new Map<string, string>();
  const shim: Storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, String(v)),
    removeItem: (k) => void mem.delete(k),
    clear: () => void mem.clear(),
    key: (i) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  };
  Object.defineProperty(window, name, { value: shim, configurable: true, writable: true });
  Object.defineProperty(globalThis, name, { value: shim, configurable: true, writable: true });
  return g[name]!;
}

beforeEach(() => {
  ensureStorage('localStorage').clear();
  ensureStorage('sessionStorage').clear();
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
});

describe('2026-12-12 全量整改回归：状态同步 / URL / 组名持久化 / 跨页隔离', () => {
  it('usePageViewState 同页跨组件实时发布订阅：切换缺周沿用后兄弟组件立即响应', () => {
    function Writer() {
      const [on, setOn] = usePageViewState<boolean>('dashboard.carryGap', () => true);
      return (
        <button type="button" data-testid="toggle-carry" onClick={() => setOn((v) => !v)}>
          {on ? 'ON' : 'OFF'}
        </button>
      );
    }
    function Reader() {
      const [on] = usePageViewState<boolean>('dashboard.carryGap', () => true);
      return <span data-testid="reader-carry">{on ? 'ON' : 'OFF'}</span>;
    }

    render(
      <>
        <Writer />
        <Reader />
      </>,
    );
    expect(screen.getByTestId('reader-carry').textContent).toBe('ON');
    fireEvent.click(screen.getByTestId('toggle-carry'));
    expect(screen.getByTestId('toggle-carry').textContent).toBe('OFF');
    expect(screen.getByTestId('reader-carry').textContent).toBe('OFF');

    // 外部直接 writePageViewState 同样广播到活跃组件
    act(() => {
      writePageViewState('dashboard.carryGap', true);
    });
    expect(screen.getByTestId('reader-carry').textContent).toBe('ON');
  });

  it('gcfg= 保留自定义组名（含「未分组」与特殊字符）且不因默认对比而省略序列化', () => {
    const own = firstPhoneSel(true, 0);
    const cmp = firstPhoneSel(false, 0);
    const cards: MainProduct[] = [
      { id: 'c1', main: own, compares: [cmp], auto: false, label: '高端旗舰:对比组' },
      { id: 'c2', main: cmp, compares: [], auto: false, label: '未分组' },
    ];
    const serialized = serializeGroupConfigParam(cards, 'RU', 'group');
    expect(serialized).toBeTruthy();

    const decoded = decodeGroupConfigParam(serialized!, 'RU');
    expect(decoded).not.toBeNull();
    expect(decoded).toHaveLength(2);
    expect(decoded![0].label).toBe('高端旗舰:对比组');
    expect(decoded![1].label).toBe('未分组');

    // 即使在自由选品模式下，带自定义组名也不应被 isPlainFreeMains 省略
    const freeCard: MainProduct[] = [{ id: 'f1', main: own, compares: [], auto: false, label: '自定义自由组' }];
    const freeSerialized = serializeGroupConfigParam(freeCard, 'RU', 'free');
    expect(freeSerialized).toBeTruthy();
    const freeDecoded = decodeGroupConfigParam(freeSerialized!, 'RU');
    expect(freeDecoded?.[0].label).toBe('自定义自由组');
  });

  it('分享看板链接不带 view=merged 时覆盖残留 sessionStorage 的合并视图，且 ?view=columns 不泄漏历史摆位/双币', () => {
    window.history.replaceState(null, '', '/?c=RU&i=phone&main=own-huawei-mate-x7__16%2B512GB');
    expect(readUrlMergeView()).toBe(false);

    window.history.replaceState(null, '', '/?c=RU&i=phone&view=merged');
    expect(readUrlMergeView()).toBe(true);

    // 预写入脏 localStorage（曾停留摆位 + 双币，完整 v12 持久化载荷）
    const own = firstPhoneSel(true, 0);
    localStorage.setItem(
      LPL.filters,
      JSON.stringify({
        v: 12,
        ...defaultFilters,
        countryCode: 'RU',
        industry: 'phone',
        mains: [{ id: 'c-placement', main: own, compares: [], auto: false }],
        viewMode: 'columns',
        columns: { groupBy: 'brand', layout: 'placement', dualCurrency: true },
      }),
    );
    window.history.replaceState(null, '', '/?c=RU&i=phone&view=columns');
    const urlOvr = readUrlOverrides();
    expect(urlOvr.filters.viewMode).toBe('columns');
    expect(urlOvr.filters.columns).toEqual({ groupBy: 'brand' });

    function Probe() {
      const { state } = useFilters();
      return (
        <span data-testid="probe">
          {state.viewMode}|{state.columns?.layout ?? 'trend'}|{String(Boolean(state.columns?.dualCurrency))}
        </span>
      );
    }
    render(
      <PageProvider>
        <FiltersProvider>
          <Probe />
        </FiltersProvider>
      </PageProvider>,
    );
    expect(screen.getByTestId('probe').textContent).toBe('columns|trend|false');
  });

  it('同主品双产品组重载恢复时分配唯一 card.id，不发生 React key 撞车', () => {
    const own = firstPhoneSel(true, 0);
    const cmpA = firstPhoneSel(false, 0);
    const cmpB = firstPhoneSel(false, 1);
    const cards: MainProduct[] = [
      { id: 'card-dup-1', main: own, compares: [cmpA], auto: false, label: '组A' },
      { id: 'card-dup-2', main: own, compares: [cmpB], auto: false, label: '组B' },
    ];
    const gcfg = serializeGroupConfigParam(cards, 'RU', 'group')!;
    localStorage.setItem(
      LPL.filters,
      JSON.stringify({
        v: 12,
        ...defaultFilters,
        countryCode: 'RU',
        industry: 'phone',
        mains: [{ ...cards[0], id: 'same-persisted-id' }],
      }),
    );
    window.history.replaceState(null, '', `/?c=RU&i=phone&gcfg=${encodeURIComponent(gcfg)}`);

    function Probe() {
      const { state } = useFilters();
      return <span data-testid="ids">{state.mains.map((c) => `${c.id}:${c.label ?? ''}`).join(',')}</span>;
    }
    render(
      <PageProvider>
        <FiltersProvider>
          <Probe />
        </FiltersProvider>
      </PageProvider>,
    );
    const parts = (screen.getByTestId('ids').textContent ?? '').split(',').filter(Boolean);
    expect(parts).toHaveLength(2);
    const [idA, labelA] = parts[0].split(':');
    const [idB, labelB] = parts[1].split(':');
    expect(idA).not.toBe(idB);
    expect(labelA).toBe('组A');
    expect(labelB).toBe('组B');
  });

  it('管理台页（?p=config&s=price&view=judge）挂载时 FiltersProvider 不覆写地址栏 view=judge 且不抹除持久化 viewMode/pickerMode', () => {
    const own = firstPhoneSel(true, 0);
    localStorage.setItem(
      LPL.filters,
      JSON.stringify({
        v: 12,
        ...defaultFilters,
        countryCode: 'RU',
        industry: 'phone',
        mains: [{ id: 'c-keep', main: own, compares: [], auto: false }],
        viewMode: 'columns',
        pickerMode: 'free',
        columns: { groupBy: 'brand' },
      }),
    );
    window.history.replaceState(null, '', '/?p=config&s=price&view=judge');
    function Probe() {
      const { state } = useFilters();
      return <div data-testid="cfg-probe">{state.viewMode}|{state.pickerMode}</div>;
    }
    render(
      <PageProvider>
        <FiltersProvider>
          <Probe />
        </FiltersProvider>
      </PageProvider>,
    );
    const q = new URLSearchParams(window.location.search);
    expect(q.get('p')).toBe('config');
    expect(q.get('s')).toBe('price');
    expect(q.get('view')).toBe('judge');
    expect(screen.getByTestId('cfg-probe').textContent).toBe('columns|free');
    const saved = JSON.parse(localStorage.getItem(LPL.filters) ?? '{}');
    expect(saved.viewMode).toBe('columns');
    expect(saved.pickerMode).toBe('free');
  });

  it('分享对标组链接（无 pm=free）覆盖本地残留的 pickerMode=free，避免 free 模式与 auto=true 卡矛盾', () => {
    const own = firstPhoneSel(true, 0);
    localStorage.setItem(
      LPL.filters,
      JSON.stringify({
        v: 12,
        ...defaultFilters,
        countryCode: 'RU',
        industry: 'phone',
        mains: [{ id: 'c-free', main: own, compares: [], auto: false }],
        pickerMode: 'free',
      }),
    );
    const mainKey = `${own.modelId}__${own.romram.replace(/\s+/g, '')}`;
    window.history.replaceState(null, '', `/?c=RU&i=phone&main=${encodeURIComponent(mainKey)}`);

    function Probe() {
      const { state } = useFilters();
      return <span data-testid="pm-probe">{state.pickerMode}|{String(state.mains[0]?.auto ?? false)}</span>;
    }
    render(
      <PageProvider>
        <FiltersProvider>
          <Probe />
        </FiltersProvider>
      </PageProvider>,
    );
    expect(screen.getByTestId('pm-probe').textContent).toBe('group|true');
  });

  it('[P-P1-1] computeDataDefaults 与 F5 重载幂等：保持前二顺位默认竞品与干净 URL，不凭空长出第 3 矩阵竞品，也不抹掉非矩阵展示竞品', () => {
    // 找一个在某国有 >=3 款对标矩阵竞品、但 defaultAutoComparesFor 只取前 2 款的我司产品
    let candidate: { cc: string; sel: ProductSelection; fullLen: number; defLen: number } | null = null;
    for (const p of dimProduct) {
      if (!p.is_own || p.industry !== 'phone') continue;
      for (const cc of p.countries) {
        const sel: ProductSelection = { modelId: p.model_id, romram: p.romram, skuIds: [p.sku_id] };
        const full = autoComparesFor({ id: 't', main: sel, compares: [], auto: true }, cc, null);
        const def = defaultAutoComparesFor(sel, cc, 'phone', null);
        if (full.length >= 3 && def.length === 2) {
          candidate = { cc, sel, fullLen: full.length, defLen: def.length };
          break;
        }
      }
      if (candidate) break;
    }

    const savedPres = dimDefaultPresentation.map((r) => ({ ...r, competitor_sku_ids: [...(r.competitor_sku_ids ?? [])] }));
    try {
      if (candidate) {
        dimDefaultPresentation.splice(0, dimDefaultPresentation.length, {
          country_code: candidate.cc,
          industry: 'phone',
          own_model_id: candidate.sel.modelId,
          own_romram: candidate.sel.romram,
          own_sku_ids: [...candidate.sel.skuIds],
          competitor_sku_ids: [],
          sort: 1,
        });
        window.history.replaceState(null, '', `/?c=${candidate.cc}&i=phone`);

        let firstCompKeys: string[] = [];
        function Probe1() {
          const { state } = useFilters();
          firstCompKeys = state.mains[0]?.compares.map(selKey) ?? [];
          return null;
        }
        const r1 = render(
          <PageProvider>
            <FiltersProvider>
              <Probe1 />
            </FiltersProvider>
          </PageProvider>,
        );
        expect(firstCompKeys).toHaveLength(2);
        // 默认未改动视图保持干净 URL，不污染 gcfg=
        expect(new URLSearchParams(window.location.search).get('gcfg')).toBeNull();
        r1.unmount();

        // 模拟 F5 刷新（携带已落盘 localStorage 与当前地址栏）：竞品列表仍为 2 款，不冒出第 3 款
        let reloadCompKeys: string[] = [];
        function Probe2() {
          const { state } = useFilters();
          reloadCompKeys = state.mains[0]?.compares.map(selKey) ?? [];
          return null;
        }
        const r2 = render(
          <PageProvider>
            <FiltersProvider>
              <Probe2 />
            </FiltersProvider>
          </PageProvider>,
        );
        expect(reloadCompKeys).toEqual(firstCompKeys);
        r2.unmount();
      }

      // 显式配置的非矩阵竞品 SKU 在 F5 重载后同样不被 withAutoOn 抹除
      const own = firstPhoneSel(true, 0);
      const matrixSet = new Set(autoComparesFor({ id: 'm', main: own, compares: [], auto: true }, 'RU', null).map(selKey));
      const nonMatrixRow = dimProduct.find(
        (p) =>
          !p.is_own
          && p.industry === 'phone'
          && p.countries.includes('RU')
          && !matrixSet.has(`${p.model_id}|${p.romram.replace(/\s+/g, '')}`)
          && factPriceWeekly.some((f) => f.country_code === 'RU' && f.sku_id === p.sku_id && f.price_local != null),
      );
      if (nonMatrixRow) {
        localStorage.clear();
        sessionStorage.clear();
        dimDefaultPresentation.splice(0, dimDefaultPresentation.length, {
          country_code: 'RU',
          industry: 'phone',
          own_model_id: own.modelId,
          own_romram: own.romram,
          own_sku_ids: [...own.skuIds],
          competitor_sku_ids: [nonMatrixRow.sku_id],
          sort: 1,
        });
        window.history.replaceState(null, '', '/?c=RU&i=phone');
        let initialKeys: string[] = [];
        function ProbeA() {
          initialKeys = useFilters().state.mains[0]?.compares.map(selKey) ?? [];
          return null;
        }
        const m1 = render(
          <PageProvider>
            <FiltersProvider>
              <ProbeA />
            </FiltersProvider>
          </PageProvider>,
        );
        const targetKey = `${nonMatrixRow.model_id}|${nonMatrixRow.romram.replace(/\s+/g, '')}`;
        expect(initialKeys).toContain(targetKey);
        m1.unmount();

        let reloadedKeys: string[] = [];
        function ProbeB() {
          reloadedKeys = useFilters().state.mains[0]?.compares.map(selKey) ?? [];
          return null;
        }
        const m2 = render(
          <PageProvider>
            <FiltersProvider>
              <ProbeB />
            </FiltersProvider>
          </PageProvider>,
        );
        expect(reloadedKeys).toContain(targetKey);
        m2.unmount();
      }
    } finally {
      dimDefaultPresentation.splice(0, dimDefaultPresentation.length, ...savedPres);
      void applyDataPack;
      void dimChannel;
      void dimRegion;
      void dimTime;
    }
  });

  it('[P-P1-2] decodeGroupConfigParam 对 gcfg 中无自定义组名的同主品多卡自动补 #2/#3 防塌缩，且不改变裸 tidyMains 单测契约', () => {
    const own = firstPhoneSel(true, 0);
    const cmpA = firstPhoneSel(false, 0);
    const cmpB = firstPhoneSel(false, 1);
    // 裸 tidyMains 契约保持不变：无 label 同主品卡合并
    const collapsed = tidyMains([
      { id: 'a', main: own, compares: [cmpA], auto: false },
      { id: 'b', main: own, compares: [cmpB], auto: false },
    ]);
    expect(collapsed).toHaveLength(1);

    // gcfg 显式编码 2 张无 label 同主品卡时自动赋予 #2 组名保留双卡
    const mainTok = `${own.modelId}__${own.romram.replace(/\s+/g, '')}`;
    const tokA = `m.${cmpA.modelId}__${cmpA.romram.replace(/\s+/g, '')}`;
    const tokB = `m.${cmpB.modelId}__${cmpB.romram.replace(/\s+/g, '')}`;
    const rawGcfg = `0:${mainTok}:${tokA};0:${mainTok}:${tokB}`;
    const decoded = decodeGroupConfigParam(rawGcfg, 'RU');
    expect(decoded).toHaveLength(2);
    expect(decoded![0].label).toBeUndefined();
    expect(decoded![1].label).toMatch(/#2$/);
  });

  it('[P-P1-3] 跨国切产业时无目标(国家,产业)快照优先读取 masterMains，且 autoMatchCard 同步写入 masterMains', () => {
    let actionsRef: ReturnType<typeof useFilters>['actions'] | null = null;
    let stateRef: ReturnType<typeof useFilters>['state'] | null = null;
    function Probe() {
      const ctx = useFilters();
      stateRef = ctx.state;
      actionsRef = ctx.actions;
      return null;
    }
    render(
      <PageProvider>
        <FiltersProvider>
          <Probe />
        </FiltersProvider>
      </PageProvider>,
    );

    // 在 RU 切到 tablet 并显式清空选品（写入 masterMains.tablet = emptied）
    act(() => actionsRef!.set({ industry: 'tablet' }));
    expect(stateRef!.industry).toBe('tablet');
    act(() => actionsRef!.setMains([]));
    expect(stateRef!.mains).toEqual([]);

    // 切回 phone → 换国家到 SA → 在 SA 首次切入 tablet（无 SA.tablet 快照，应继承 masterMains.tablet 的显式空态）
    act(() => actionsRef!.set({ industry: 'phone' }));
    act(() => actionsRef!.set({ countryCode: 'SA' }));
    expect(stateRef!.countryCode).toBe('SA');
    act(() => actionsRef!.set({ industry: 'tablet' }));
    expect(stateRef!.industry).toBe('tablet');
    expect(stateRef!.mains).toEqual([]);

    // autoMatchCard 更新亦同步刷新 masterMains
    act(() => actionsRef!.set({ industry: 'phone' }));
    if (stateRef!.mains[0]) {
      const id0 = stateRef!.mains[0].id;
      act(() => actionsRef!.autoMatchCard(id0));
      const masterRaw = sessionStorage.getItem(`${LPL.filters}.masterMains.phone`);
      expect(masterRaw).toBeTruthy();
      const parsedMaster = JSON.parse(masterRaw!) as { mains: MainProduct[] };
      expect(parsedMaster.mains[0]?.auto).toBe(false);
    }
  });

  it('[P-P1-4] 非默认视图开关 cf=0 / ts=0 / ys=0 双向同步且默认 true 时保持干净 URL', () => {
    expect(readViewToggleFromUrl('cf', '?c=RU')).toBeNull();
    expect(readViewToggleFromUrl('cf', '?c=RU&cf=0')).toBe(false);
    expect(readViewToggleFromUrl('ts', '?c=RU&ts=1')).toBe(true);
    expect(readViewToggleFromUrl('ys', '?p=config&ys=0')).toBeNull();

    // 默认挂载时 URL 不含 cf / ts / ys
    const first = render(
      <PageProvider>
        <FiltersProvider>
          <span />
        </FiltersProvider>
      </PageProvider>,
    );
    const q1 = new URLSearchParams(window.location.search);
    expect(q1.get('cf')).toBeNull();
    expect(q1.get('ts')).toBeNull();
    expect(q1.get('ys')).toBeNull();

    // 切换为 false 时自动写入 cf=0 / ts=0 / ys=0；恢复 true 时立即从 URL 移除
    act(() => {
      writePageViewState('dashboard.carryGap', false);
      writePageViewState('dashboard.synced', false);
      writePageViewState('dashboard.yAlign', false);
    });
    const q2 = new URLSearchParams(window.location.search);
    expect(q2.get('cf')).toBe('0');
    expect(q2.get('ts')).toBe('0');
    expect(q2.get('ys')).toBe('0');

    act(() => {
      writePageViewState('dashboard.carryGap', true);
      writePageViewState('dashboard.synced', true);
      writePageViewState('dashboard.yAlign', true);
    });
    const q3 = new URLSearchParams(window.location.search);
    expect(q3.get('cf')).toBeNull();
    expect(q3.get('ts')).toBeNull();
    expect(q3.get('ys')).toBeNull();
    first.unmount();

    // 带 ?cf=0&ts=0&ys=0 直达链接打开时自动水合进 sessionStorage 视图态
    sessionStorage.clear();
    window.history.replaceState(null, '', '/?c=RU&i=phone&cf=0&ts=0&ys=0');
    let hydrated = '';
    function ToggleReader() {
      const [cf] = usePageViewState<boolean>('dashboard.carryGap', () => true);
      const [ts] = usePageViewState<boolean>('dashboard.synced', () => true);
      const [ys] = usePageViewState<boolean>('dashboard.yAlign', () => true);
      hydrated = `${cf}|${ts}|${ys}`;
      return null;
    }
    render(
      <PageProvider>
        <FiltersProvider>
          <ToggleReader />
        </FiltersProvider>
      </PageProvider>,
    );
    expect(hydrated).toBe('false|false|false');
  });
});
