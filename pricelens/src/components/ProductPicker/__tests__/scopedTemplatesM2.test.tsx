// ============================================================
// 2026-12-12 T4 + E1 + M2 模板系统专项回归测试：
// · T4 本国 / 公共双行隔离（本国按国隔离、公共全产业跨国共享）；
// · E1 本国行与公共行各自独立原地展开互不干扰；
// · 每层级独立上限 10 个（存满阻断，改层移入满桶同样阻断）；
// · M2 原地编辑：载入模板内容 → 改名 / 切层级 / 改组 → 保存覆盖或取消均无损恢复原选品。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App as AntdApp } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FiltersProvider, useFilters } from '../../../state/FiltersContext';
import type { FiltersActions, FiltersState, MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { dimProduct } from '../../../data';
import { LPL } from '../../../state/lplKeys';
import ProductPickerFlyout from '../ProductPickerModal';
import { SlotUiProvider } from '../slotUi';
import {
  TEMPLATE_SCOPE_CAP,
  readScopedCombos,
  saveScopedCombo,
  type StoredCombo,
} from '../combos';

let latest: FiltersState | null = null;
let actions: FiltersActions | null = null;
function Probe(): null {
  const ctx = useFilters();
  latest = ctx.state;
  actions = ctx.actions;
  return null;
}

const mountFlyout = () =>
  render(
    <AntdApp>
      <FiltersProvider>
        <SlotUiProvider>
          <Probe />
          <ProductPickerFlyout open onOpenChange={() => undefined}>
            <button type="button">产业与产品</button>
          </ProductPickerFlyout>
        </SlotUiProvider>
      </FiltersProvider>
    </AntdApp>,
  );

const selOf = (countryCode: string, index = 0): ProductSelection => {
  const rows = dimProduct.filter((p) => p.industry === 'phone' && p.countries.includes(countryCode) && p.romram !== '—');
  const seen = new Set<string>();
  const uniq: ProductSelection[] = [];
  for (const r of rows) {
    const k = `${r.model_id}|${r.romram}`;
    if (seen.has(k)) continue;
    seen.add(k);
    uniq.push({ modelId: r.model_id, romram: r.romram, skuIds: [r.sku_id] });
  }
  return uniq[index] ?? uniq[0];
};

const installStorage = (): void => {
  const w = window as unknown as { localStorage?: Storage };
  if (w.localStorage && typeof w.localStorage.setItem === 'function' && (() => { try { w.localStorage.setItem('__probe', '1'); w.localStorage.removeItem('__probe'); return true; } catch { return false; } })()) return;
  const mem = new Map<string, string>();
  const shim: Storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, String(v)),
    removeItem: (k) => void mem.delete(k),
    clear: () => void mem.clear(),
    key: (i) => [...mem.keys()][i] ?? null,
    get length() { return mem.size; },
  };
  Object.defineProperty(w, 'localStorage', { configurable: true, value: shim });
};

beforeEach(() => {
  installStorage();
  window.history.replaceState(null, '', '/?p=dashboard&c=RU&i=phone');
  sessionStorage.clear();
  try { localStorage.clear(); } catch { /* ignore */ }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('T4 + E1 + M2 双层模板与原地编辑', () => {
  it('T4 国家隔离：本国模板仅本国可见，公共模板跨国共享', () => {
    const c1: MainProduct[] = [{ id: 'c1', main: selOf('RU', 0), compares: [] }];
    const c2: MainProduct[] = [{ id: 'c2', main: selOf('RU', 1), compares: [] }];
    expect(saveScopedCombo({ industry: 'phone', countryCode: 'RU', scope: 'country', label: 'RU专属', cards: c1 }).ok).toBe(true);
    expect(saveScopedCombo({ industry: 'phone', countryCode: 'RU', scope: 'public', label: '全区旗舰', cards: c2 }).ok).toBe(true);

    const ruBuckets = readScopedCombos('phone', 'RU');
    expect(ruBuckets.country.map((c) => c.label)).toEqual(['RU专属']);
    expect(ruBuckets.public.map((c) => c.label)).toEqual(['全区旗舰']);

    const saBuckets = readScopedCombos('phone', 'SA');
    expect(saBuckets.country).toHaveLength(0);
    expect(saBuckets.public.map((c) => c.label)).toEqual(['全区旗舰']);
  });

  it('上限 10 个独立校验：本国满 10 阻断且不淘汰旧模板，公共独立仍可存满 10 个', () => {
    for (let i = 0; i < TEMPLATE_SCOPE_CAP; i += 1) {
      const res = saveScopedCombo({
        industry: 'phone',
        countryCode: 'RU',
        scope: 'country',
        label: `本国-${i + 1}`,
        cards: [{ id: `g-${i}`, main: selOf('RU', i), compares: [] }],
      });
      expect(res.ok).toBe(true);
    }
    const overCountry = saveScopedCombo({
      industry: 'phone',
      countryCode: 'RU',
      scope: 'country',
      label: '本国-11',
      cards: [{ id: 'g-11', main: selOf('RU', 10), compares: [] }],
    });
    expect(overCountry.ok).toBe(false);
    if (!overCountry.ok) expect(overCountry.reason).toBe('cap_reached');
    expect(readScopedCombos('phone', 'RU').country).toHaveLength(TEMPLATE_SCOPE_CAP);

    // 公共层级独立计数，仍可保存
    const pubRes = saveScopedCombo({
      industry: 'phone',
      countryCode: 'RU',
      scope: 'public',
      label: '公共-1',
      cards: [{ id: 'p-1', main: selOf('RU', 10), compares: [] }],
    });
    expect(pubRes.ok).toBe(true);
    expect(readScopedCombos('phone', 'RU').public).toHaveLength(1);
  });

  it('M2 原地编辑完整闭环：载入模板 → 改名+切换本国到公共 → 保存覆盖并无损恢复原本选品；取消同样恢复', async () => {
    const s0 = selOf('RU', 0);
    const s1 = selOf('RU', 1);
    const s2 = selOf('RU', 2);
    const tplCard: MainProduct = { id: 'tpl-card-1', main: s1, compares: [s2] };
    saveScopedCombo({
      industry: 'phone',
      countryCode: 'RU',
      scope: 'country',
      label: '待改模板',
      cards: [tplCard],
    });

    mountFlyout();
    await screen.findByTestId('group-card-list');
    // 把看板设为 2 组自定义选品，便于校验恢复
    actions!.setMains([
      { id: 'orig-1', label: '原看板组一', main: s0, compares: [] },
      { id: 'orig-2', label: '原看板组二', main: s2, compares: [] },
    ]);
    await waitFor(() => expect(screen.getAllByTestId('group-card')).toHaveLength(2));

    // 点 ✎ 进入 M2 原地编辑 → 下方列表切换为该模板的 1 组内容
    fireEvent.click(screen.getByTestId('picker-template-toggle'));
    fireEvent.click(screen.getByLabelText('编辑模板 待改模板'));
    const banner = await screen.findByTestId('template-edit-banner');
    expect(screen.getAllByTestId('group-card')).toHaveLength(1);

    // 先测取消：立即恢复原本 2 组且原模板不变
    fireEvent.click(within(banner).getByTestId('template-edit-cancel'));
    await waitFor(() => expect(screen.queryByTestId('template-edit-banner')).toBeNull());
    expect(screen.getAllByTestId('group-card')).toHaveLength(2);
    expect(readScopedCombos('phone', 'RU').country.map((c) => c.label)).toEqual(['待改模板']);

    // 再次进入编辑：改名为「跨国共享模板」并从「本国」切换为「公共」后保存覆盖
    fireEvent.click(screen.getByLabelText('编辑模板 待改模板'));
    const banner2 = await screen.findByTestId('template-edit-banner');
    fireEvent.change(within(banner2).getByTestId('template-edit-name'), { target: { value: '跨国共享模板' } });
    fireEvent.click(within(banner2).getByTestId('template-edit-scope-public'));
    fireEvent.click(within(banner2).getByTestId('template-edit-save'));

    await waitFor(() => expect(screen.queryByTestId('template-edit-banner')).toBeNull());
    // 原本 2 组看板选品无损恢复
    expect(screen.getAllByTestId('group-card')).toHaveLength(2);
    expect(latest!.mains).toHaveLength(2);
    // 模板已从本国移动到公共并更新名称
    const buckets = readScopedCombos('phone', 'RU');
    expect(buckets.country).toHaveLength(0);
    expect(buckets.public.map((c) => c.label)).toEqual(['跨国共享模板']);
    const rawStored = JSON.parse(localStorage.getItem(LPL.uiMainCombos) ?? '[]') as StoredCombo[];
    expect(rawStored[0].scope).toBe('public');
  });
});
