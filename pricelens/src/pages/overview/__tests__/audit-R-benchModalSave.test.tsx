// ============================================================
// 独立评审 m9 / m10 / m16（2026-11-30）：对标配置弹窗 save 的真实路径。
// - m9：矩阵里国家码为空（通配所有国家）的行在弹窗里可编辑，保存时却被按「本国|型号|配置」
//   过滤掉——改动不落盘、提示仍是「已保存」；该组只有通配行时还会给本国写一条「人工清空」占位。
//   现网矩阵通配行为 0，今天不触发；P2-15 ① 这次把「国家码留空 = 通配」正式放行了。
// - m10（审计 P1-9 的第三点）：落盘的人工快照行沿用矩阵的 source='matrix'，界面上看不出哪些组
//   是人工钉住的。契约：存进快照的行一律 source='manual'。
// - m16：P1-9 的新测试此前只直接调 store 函数，没走弹窗的 save——这里渲染真实弹窗 → 操作 →
//   断言落盘。
// - 复审 R2（2026-11-30，m9 的残留）：同一「型号 × 配置」同时有通配行和本国行时，只删掉其中
//   一类后保存——保存键只取「草稿里仍有行的键」，被删空的那一类不落盘，矩阵行原样回来，删除
//   丢失而提示仍是「已保存」。契约：保存键 = 草稿里仍有行的键 ∪ 打开时该组的键；删空的那一类
//   落「人工清空」占位（键是它自己的，不串到别的国家）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import BenchConfigModal from '../BenchConfigModal';
import { FiltersProvider } from '../../../state/FiltersContext';
import { BENCHMARK_EMPTY_SLOT, getEffectiveBenchmark } from '../../../state/configStore';
import { setCurrentCountry } from '../../../state/currentScope';
import { LPL } from '../../../state/lplKeys';
import type { DimBenchmark } from '../../../dataModel/types';
import type { OverviewModel, OverviewTierBand } from '../../../dataModel/aggregate';

const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      get length(): number {
        return mem.size;
      },
      key: (i: number): string | null => [...mem.keys()][i] ?? null,
      getItem: (k: string): string | null => mem.get(k) ?? null,
      setItem: (k: string, v: string): void => void mem.set(k, String(v)),
      removeItem: (k: string): void => void mem.delete(k),
      clear: (): void => mem.clear(),
    },
  });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  setCurrentCountry('RU');
});
afterEach(() => {
  cleanup();
});

const CC = 'RU';
const MID = 'own-huawei-mate-x7';
const ROM = '12+256 GB';
/** 型号 own-m：两条通配行（cmp-a 主竞品、cmp-b）+ 一条 DE 专属行 */
const MATRIX: DimBenchmark[] = [
  { country_code: null, own_model_id: MID, own_romram: ROM, competitor_sku_id: 'cmp-a', sort: 1, source: 'matrix' },
  { country_code: null, own_model_id: MID, own_romram: ROM, competitor_sku_id: 'cmp-b', sort: 2, source: 'matrix' },
  { country_code: 'DE', own_model_id: MID, own_romram: ROM, competitor_sku_id: 'cmp-de', sort: 1, source: 'matrix' },
];
const OTHER_GROUP: DimBenchmark = { country_code: CC, own_model_id: 'own-huawei-other', own_romram: ROM, competitor_sku_id: 'cmp-z', sort: 1, source: 'matrix' };

const row = (skuId: string, modelName: string, romram: string, brand: string, isOwn: boolean): OverviewModel['rows'][number] =>
  ({ skuId, brand, modelName, romram, isOwn, lineColor: '#000', price: 1000, rrp: 1099, discountPct: null, asOfWeek: '2026W48',
     colors: [], points: [], maxV: null, maxIdx: 0, minV: null, minIdx: 0 }) as unknown as OverviewModel['rows'][number];
const model = (modelId: string, modelName: string, brand: string, isOwn: boolean): OverviewModel =>
  ({ modelId, modelName, brand, isOwn, tierCode: 't1', launchPriceUsd: 1000, lifecyclePct: null,
     rows: [row(`${modelId}__x`, modelName, ROM, brand, isOwn)], comps: [] }) as unknown as OverviewModel;

const OWN = model(MID, 'Mate X7', 'HUAWEI', true);
const BANDS: OverviewTierBand[] = [{ tierCode: 't1', models: [OWN, model('cmp-a', 'Z Fold7', 'SAMSUNG', false), model('cmp-b', 'Magic V5', 'HONOR', false)] }];

const snapshot = (): DimBenchmark[] | null => {
  const raw = mem.get(LPL.cfgBenchmark);
  return raw == null ? null : (JSON.parse(raw) as DimBenchmark[]);
};

/** R2：同一「型号 × 配置」通配行 + 本国（RU）专属行并存；DE 专属行用来验证别国不受影响 */
const RU_ROW: DimBenchmark = { country_code: CC, own_model_id: MID, own_romram: ROM, competitor_sku_id: 'cmp-ru', sort: 1, source: 'matrix' };
const MATRIX_MIXED: DimBenchmark[] = [...MATRIX, RU_ROW];
const BANDS_MIXED: OverviewTierBand[] = [
  { tierCode: 't1', models: [OWN, model('cmp-a', 'Z Fold7', 'SAMSUNG', false), model('cmp-b', 'Magic V5', 'HONOR', false), model('cmp-ru', 'RU 专属款', 'XIAOMI', false)] },
];

function openModal(matrix: DimBenchmark[] = MATRIX, bands: OverviewTierBand[] = BANDS): void {
  mem.set(LPL.cfgBenchmarkMatrix, JSON.stringify([...matrix, OTHER_GROUP]));
  render(
    <FiltersProvider>
      <BenchConfigModal open model={OWN} bands={bands} onClose={() => {}} />
    </FiltersProvider>,
  );
}

const save = async (): Promise<void> => {
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
  await waitFor(() => expect(snapshot()).not.toBeNull());
};

describe('对标配置弹窗 · 走真实 save 落盘', () => {
  it('弹窗里能看到通配行；换次序后保存 → 通配行的改动落盘（保留通配身份），行标 manual，不给本国写「人工清空」占位', async () => {
    openModal();
    // 通配行在弹窗里可编辑
    expect(screen.getByRole('button', { name: '上移 Magic V5' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '上移 Magic V5' }));
    await save();

    const rows = snapshot()!;
    expect(rows.map((r) => `${r.country_code ?? '∅'}|${r.competitor_sku_id}|${r.sort}`)).toEqual(['∅|cmp-b|1', '∅|cmp-a|2']);
    expect(rows.every((r) => r.source === 'manual')).toBe(true);
    expect(rows.some((r) => r.competitor_sku_id === BENCHMARK_EMPTY_SLOT)).toBe(false);
    // 生效读取：通配组按新次序（人工行遮蔽矩阵通配行），DE 专属行与别的组不受影响
    const wildcard = getEffectiveBenchmark().filter((r) => r.own_model_id === MID && r.country_code == null).sort((a, b) => a.sort - b.sort);
    expect(wildcard.map((r) => r.competitor_sku_id)).toEqual(['cmp-b', 'cmp-a']);
    expect(getEffectiveBenchmark().filter((r) => r.own_model_id === MID && r.country_code === 'DE').map((r) => r.competitor_sku_id)).toEqual(['cmp-de']);
    expect(getEffectiveBenchmark().some((r) => r.competitor_sku_id === 'cmp-z')).toBe(true);
  });

  it('全删通配行后保存 → 通配组落「人工清空」占位（键是通配组，不是本国），别国专属行不受影响', async () => {
    openModal();
    fireEvent.click(screen.getByRole('button', { name: '移除 Z Fold7 的对标' }));
    fireEvent.click(screen.getByRole('button', { name: '移除 Magic V5 的对标' }));
    await save();
    const rows = snapshot()!;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ country_code: null, own_model_id: MID, competitor_sku_id: BENCHMARK_EMPTY_SLOT });
    expect(getEffectiveBenchmark().filter((r) => r.own_model_id === MID).map((r) => r.competitor_sku_id)).toEqual(['cmp-de']);
  });

  it('恢复默认 → 通配组与本国组的人工快照都移除，回到矩阵', async () => {
    mem.set(LPL.cfgBenchmark, JSON.stringify([
      { country_code: null, own_model_id: MID, own_romram: ROM, competitor_sku_id: 'cmp-b', sort: 1, source: 'manual' },
      { country_code: null, own_model_id: MID, own_romram: ROM, competitor_sku_id: 'cmp-a', sort: 2, source: 'manual' },
      OTHER_GROUP,
    ]));
    openModal();
    fireEvent.click(screen.getByRole('button', { name: /恢复默认/ }));
    // 二次确认（Popconfirm）
    const ok = await screen.findByRole('button', { name: /^恢\s*复$/ });
    fireEvent.click(ok);
    await waitFor(() => expect(JSON.parse(mem.get(LPL.cfgBenchmark) ?? '[]')).toEqual([OTHER_GROUP]));
    const eff = getEffectiveBenchmark().filter((r) => r.own_model_id === MID && r.country_code == null);
    expect(eff.map((r) => r.competitor_sku_id)).toEqual(['cmp-a', 'cmp-b']);
  });
});

describe('复审 R2 · 通配行与本国行并存，只删其中一类', () => {
  const effOf = (cc: string | null): string[] =>
    getEffectiveBenchmark().filter((r) => r.own_model_id === MID && r.country_code === cc).sort((a, b) => a.sort - b.sort).map((r) => r.competitor_sku_id);

  it('删光通配行、留下本国行 → 通配组落占位（被删的竞品不回来），本国行照旧', async () => {
    openModal(MATRIX_MIXED, BANDS_MIXED);
    expect(screen.getByRole('button', { name: '移除 RU 专属款 的对标' })).toBeTruthy(); // 三类行都在弹窗里
    fireEvent.click(screen.getByRole('button', { name: '移除 Z Fold7 的对标' }));
    fireEvent.click(screen.getByRole('button', { name: '移除 Magic V5 的对标' }));
    await save();
    // 修前：只落本国键，通配键没落盘 → 矩阵通配行原样回来（删除丢失）
    expect(effOf(null)).toEqual([]);
    expect(effOf(CC)).toEqual(['cmp-ru']);
    expect(effOf('DE')).toEqual(['cmp-de']);
    expect(snapshot()!.filter((r) => r.competitor_sku_id === BENCHMARK_EMPTY_SLOT).map((r) => [r.country_code, r.competitor_sku_id])).toEqual([[null, BENCHMARK_EMPTY_SLOT]]);
    expect(getEffectiveBenchmark().some((r) => r.competitor_sku_id === 'cmp-z')).toBe(true); // 别的组不受影响
  });

  it('删掉本国专属行、留下通配行 → 本国键落占位（只遮本国专属行），通配行按草稿落盘', async () => {
    openModal(MATRIX_MIXED, BANDS_MIXED);
    // 通配行确有改动（Magic V5 升到首位：上移两次，不依赖它在列表里的起始位置）
    fireEvent.click(screen.getByRole('button', { name: '上移 Magic V5' }));
    fireEvent.click(screen.getByRole('button', { name: '上移 Magic V5' }));
    fireEvent.click(screen.getByRole('button', { name: '移除 RU 专属款 的对标' }));
    expect(screen.queryByRole('button', { name: '移除 RU 专属款 的对标' })).toBeNull(); // 草稿里已删
    await save();
    // 修前：只落通配键，本国键没落盘 → 被删的 RU 专属行从矩阵回来
    expect(effOf(CC)).toEqual([]);
    expect(effOf(null)).toEqual(['cmp-b', 'cmp-a']);
    expect(effOf('DE')).toEqual(['cmp-de']);
    const placeholders = snapshot()!.filter((r) => r.competitor_sku_id === BENCHMARK_EMPTY_SLOT);
    expect(placeholders.map((r) => r.country_code)).toEqual([CC]);
  });
});

describe('复审 R2 连带 · 恢复默认漏掉「只剩占位」的键（真机坐实）', () => {
  const restore = async (): Promise<void> => {
    fireEvent.click(screen.getByRole('button', { name: /恢复默认/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^恢\s*复$/ }));
  };
  const placeholder = (cc: string | null): DimBenchmark =>
    ({ country_code: cc, own_model_id: MID, own_romram: ROM, competitor_sku_id: BENCHMARK_EMPTY_SLOT, sort: 0, source: 'manual' });

  it('通配组被占位遮住（弹窗里一行都没有）→ 恢复默认把占位一并移除，通配行回来', async () => {
    mem.set(LPL.cfgBenchmark, JSON.stringify([placeholder(null)]));
    openModal();
    expect(screen.queryByRole('button', { name: /移除 .* 的对标/ })).toBeNull(); // 弹窗里看不到被遮住的通配行
    await restore();
    // 修前：只清「打开时有行的键」，占位键不在其中 → 占位留在快照里，通配行仍被遮着
    await waitFor(() => expect(snapshot()).toBeNull());
    const eff = getEffectiveBenchmark().filter((r) => r.own_model_id === MID && r.country_code == null).sort((a, b) => a.sort - b.sort);
    expect(eff.map((r) => r.competitor_sku_id)).toEqual(['cmp-a', 'cmp-b']);
  });

  it('本国组被占位遮住、通配行可见 → 恢复默认移除本国占位；别的型号的占位不动', async () => {
    mem.set(LPL.cfgBenchmark, JSON.stringify([placeholder(CC), { ...placeholder(CC), own_model_id: 'own-huawei-other' }]));
    openModal(MATRIX_MIXED, BANDS_MIXED);
    // 弹窗里只有通配行（R国专属行 cmp-ru 被占位遮住）
    expect(screen.getByRole('button', { name: '上移 Magic V5' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /移除 RU 专属款 的对标/ })).toBeNull();
    await restore();
    await waitFor(() => expect(snapshot()).toEqual([{ ...placeholder(CC), own_model_id: 'own-huawei-other' }]));
    const ru = getEffectiveBenchmark().filter((r) => r.own_model_id === MID && r.country_code === CC);
    expect(ru.map((r) => r.competitor_sku_id)).toEqual(['cmp-ru']);
    // 别的型号 / 别的国家的设置不动：另一型号的占位还在（它仍遮着自己的 cmp-z），DE 专属行照旧
    expect(getEffectiveBenchmark().some((r) => r.competitor_sku_id === 'cmp-z')).toBe(false);
    expect(getEffectiveBenchmark().filter((r) => r.own_model_id === MID && r.country_code === 'DE').map((r) => r.competitor_sku_id)).toEqual(['cmp-de']);
  });
});
