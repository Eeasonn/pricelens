// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import usePageViewState, { writePageViewState } from '../usePageViewState';
import {
  decodeGroupConfigParam,
  readUrlMergeView,
  readUrlOverrides,
  serializeGroupConfigParam,
} from '../urlSync';
import { dimProduct } from '../../data';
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
});
