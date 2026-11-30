// ============================================================
// 独立评审 m9 / m10 / m16（2026-11-30）：对标配置弹窗 save 的真实路径。
// - m9：矩阵里国家码为空（通配所有国家）的行在弹窗里可编辑，保存时却被按「本国|型号|配置」
//   过滤掉——改动不落盘、提示仍是「已保存」；该组只有通配行时还会给本国写一条「人工清空」占位。
//   现网矩阵通配行为 0，今天不触发；P2-15 ① 这次把「国家码留空 = 通配」正式放行了。
// - m10（审计 P1-9 的第三点）：落盘的人工快照行沿用矩阵的 source='matrix'，界面上看不出哪些组
//   是人工钉住的。契约：存进快照的行一律 source='manual'。
// - m16：P1-9 的新测试此前只直接调 store 函数，没走弹窗的 save——这里渲染真实弹窗 → 操作 →
//   断言落盘。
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

function openModal(): void {
  mem.set(LPL.cfgBenchmarkMatrix, JSON.stringify([...MATRIX, OTHER_GROUP]));
  render(
    <FiltersProvider>
      <BenchConfigModal open model={OWN} bands={BANDS} onClose={() => {}} />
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
