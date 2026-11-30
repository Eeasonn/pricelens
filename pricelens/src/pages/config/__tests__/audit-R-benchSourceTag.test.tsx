// ============================================================
// 独立评审 m10 / n8（2026-11-30）：审计 P1-9 的第三点「徽章和横幅按行来源区分人工与矩阵」。
// 此前配置页每个竞品 chip 旁边只有一枚静态「矩阵」标签——人工快照只含改过的组之后，横幅条数
// 是对的，但界面上看不出哪些组是人工钉住的（落盘的行还沿用矩阵的 source='matrix'）。
// 契约：人工快照里的行 chip 标「人工」（带说明），矩阵行仍标「矩阵」；块头的图例两种来源都在场
// 时都出；横幅条数不含「人工清空」占位行。
// 复审 R1（2026-11-30，n8 的改动带出来的）：快照里只剩「人工清空」占位行时条数为 0，横幅和
// 「清除人工对标」入口跟着消失——这些配置还在遮蔽矩阵，用户却既看不到也清不掉。
// 契约：横幅与清除入口按「人工快照非空」判断；条数仍只数竞品行，另报「已人工清空的配置数」。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import BenchmarkConfigBlock from '../BenchmarkConfigBlock';
import { dimBenchmark, dimProduct } from '../../../data';
import { setCurrentCountry } from '../../../state/currentScope';
import { BENCHMARK_EMPTY_SLOT, manualBenchmarkCount, manualBenchmarkSummary, saveBenchmark, saveBenchmarkGroup } from '../../../state/configStore';
import { CONFIG_CHANGED_EVENT, LPL } from '../../../state/lplKeys';
import { setRole } from '../../../access/role';
import type { DimBenchmark } from '../../../dataModel/types';

beforeAll(() => {
  const w = window as unknown as { localStorage?: Storage };
  if (w.localStorage) return;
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
  Object.defineProperty(w, 'localStorage', { configurable: true, value: shim });
});

beforeEach(() => {
  window.localStorage.clear();
  setRole('gtm');
});
afterEach(() => {
  cleanup();
});

const industryOf = (mid: string): string => dimProduct.find((p) => p.model_id === mid)?.industry ?? '';

describe('m10 · 配置页竞品 chip 区分人工与矩阵', () => {
  it('人工快照里的那一组 chip 标「人工」，同页矩阵行仍标「矩阵」；块头两种图例都在', () => {
    const squash = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, '');
    // 候选组 = 手机、国家码非空、矩阵的配置写法与产品表某一行对得上的组（本块按产品行的配置列竞品）
    const candidates = dimBenchmark.filter((r) => r.country_code && industryOf(r.own_model_id) === 'phone'
      && dimProduct.some((p) => p.model_id === r.own_model_id && (p.countries ?? []).includes(r.country_code!) && squash(p.romram) === squash(r.own_romram)));
    let verified = false;
    for (const row of candidates) {
      cleanup();
      window.localStorage.clear();
      setCurrentCountry(row.country_code!);
      const group = dimBenchmark.filter((r) => r.country_code === row.country_code && r.own_model_id === row.own_model_id && r.own_romram === row.own_romram);
      saveBenchmark(group.map((r) => ({ ...r, source: 'manual' as const })));

      render(<BenchmarkConfigBlock canEdit />);
      // 行级「人工」徽章带说明 title；块头图例那枚包在 Tooltip 里、没有 title —— 据此只取行级
      const bodyTags = screen.getAllByText('人工', { exact: true }).filter((tag) => tag.getAttribute('title')?.includes('人工编辑'));
      if (bodyTags.length === 0) continue; // 这个组在本块里没列出（该国无价等），换下一组
      for (const tag of bodyTags) {
        const chipText = tag.parentElement!.textContent ?? '';
        expect(group.some((g) => chipText.includes(dimProduct.find((p) => p.sku_id === g.competitor_sku_id)?.model_name ?? '∅'))).toBe(true);
      }
      expect(screen.getAllByText('矩阵', { exact: true }).length).toBeGreaterThan(1); // 块头图例 + 同页矩阵行
      verified = true;
      break;
    }
    expect(verified).toBe(true);
  }, 30000);

  it('没有人工快照时不出现「人工」图例', () => {
    render(<BenchmarkConfigBlock canEdit />);
    expect(screen.queryByText('人工', { exact: true })).toBeNull();
  });
});

describe('n8 · 横幅条数不含「人工清空」占位行', () => {
  it('快照 = 2 条人工竞品 + 1 条占位 → 横幅写 2 条', () => {
    const row = dimBenchmark.find((r) => r.country_code && industryOf(r.own_model_id) === 'phone')!;
    const live: DimBenchmark[] = [
      { ...row, competitor_sku_id: 'cmp-x', source: 'manual' },
      { ...row, competitor_sku_id: 'cmp-y', sort: 2, source: 'manual' },
    ];
    saveBenchmark([...live, { country_code: row.country_code, own_model_id: 'own-ghost', own_romram: '1+1 GB', competitor_sku_id: BENCHMARK_EMPTY_SLOT, sort: 0, source: 'manual' }]);
    expect(manualBenchmarkCount()).toBe(2);
    render(<BenchmarkConfigBlock canEdit />);
    const clearBtn = screen.getByRole('button', { name: '清除人工对标（2 条）' });
    expect(clearBtn.closest('div')?.textContent).toContain('人工维护对标'); // 横幅在
    fireEvent.click(clearBtn);
    expect(within(document.body).getByText(/将删除这 2 条人工维护的对标/)).toBeTruthy();
  });

  it('规模统计：2 条竞品 + 1 个配置的占位 → 条数 2、人工组 2、已清空的配置 1', () => {
    const row = dimBenchmark.find((r) => r.country_code && industryOf(r.own_model_id) === 'phone')!;
    const placeholder = (modelId: string): DimBenchmark =>
      ({ country_code: row.country_code, own_model_id: modelId, own_romram: '1+1 GB', competitor_sku_id: BENCHMARK_EMPTY_SLOT, sort: 0, source: 'manual' });
    saveBenchmark([
      { ...row, competitor_sku_id: 'cmp-x', source: 'manual' },
      { ...row, competitor_sku_id: 'cmp-y', sort: 2, source: 'manual' },
      placeholder('own-ghost-a'),
    ]);
    expect(manualBenchmarkSummary()).toEqual({ rows: 2, groups: 2, clearedGroups: 1 });
    // 快照不存在 / 不是数组 → 全 0
    saveBenchmark(null);
    expect(manualBenchmarkSummary()).toEqual({ rows: 0, groups: 0, clearedGroups: 0 });
  });
});

describe('复审 R1 · 快照里只剩「人工清空」占位行', () => {
  const placeholder = (cc: string, modelId: string): DimBenchmark =>
    ({ country_code: cc, own_model_id: modelId, own_romram: '1+1 GB', competitor_sku_id: BENCHMARK_EMPTY_SLOT, sort: 0, source: 'manual' });

  it('横幅与「清除人工对标」仍在，写明几个配置已人工清空；清除后可撤销', async () => {
    const row = dimBenchmark.find((r) => r.country_code && industryOf(r.own_model_id) === 'phone')!;
    saveBenchmark([placeholder(row.country_code!, 'own-ghost-a'), placeholder(row.country_code!, 'own-ghost-b')]);
    expect(manualBenchmarkCount()).toBe(0); // 竞品行数确实是 0（n8 的口径不变）

    render(<BenchmarkConfigBlock canEdit />);
    // 修前：条数 0 → 横幅与清除入口一起消失（占位行仍遮蔽矩阵，用户看不到也清不掉）
    const clearBtn = screen.getByRole('button', { name: '清除人工对标（2 个配置）' });
    expect(clearBtn.closest('div')?.textContent).toContain('2 个配置已人工清空');
    fireEvent.click(clearBtn);
    fireEvent.click(await screen.findByRole('button', { name: '确认清除' }));
    await waitFor(() => expect(window.localStorage.getItem(LPL.cfgBenchmark)).toBeNull());
    // 撤销：占位行回来，横幅回来
    fireEvent.click(await screen.findByRole('button', { name: /撤销清除/ }));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(LPL.cfgBenchmark) ?? '[]')).toHaveLength(2));
    expect(screen.getByRole('button', { name: '清除人工对标（2 个配置）' })).toBeTruthy();
  });

  it('竞品行与占位行并存：横幅条数只数竞品行，并点出另有几个配置已人工清空', () => {
    const row = dimBenchmark.find((r) => r.country_code && industryOf(r.own_model_id) === 'phone')!;
    saveBenchmark([
      { ...row, competitor_sku_id: 'cmp-x', source: 'manual' },
      placeholder(row.country_code!, 'own-ghost-a'),
    ]);
    render(<BenchmarkConfigBlock canEdit />);
    const clearBtn = screen.getByRole('button', { name: '清除人工对标（1 条）' });
    expect(clearBtn.closest('div')?.textContent).toContain('1 个配置已人工清空');
    fireEvent.click(clearBtn);
    expect(within(document.body).getByText(/将删除这 1 条人工维护的对标、解除 1 个配置的人工清空/)).toBeTruthy();
  });
});

describe('R1 连带 · 对标弹窗保存后，横幅即时出现（基线既有，真机坐实）', () => {
  it('挂载时没有人工快照 → 保存一组人工对标并广播配置变更 → 横幅与清除入口不用刷新就出现', async () => {
    render(<BenchmarkConfigBlock canEdit />);
    expect(screen.queryByText(/人工维护对标/)).toBeNull();
    const row = dimBenchmark.find((r) => r.country_code && industryOf(r.own_model_id) === 'phone')!;
    act(() => {
      saveBenchmarkGroup([{ ...row, competitor_sku_id: 'cmp-x', sort: 9, source: 'manual' }]);
      window.dispatchEvent(new Event(CONFIG_CHANGED_EVENT));
    });
    // 修前：横幅计数只在挂载 / 清除 / 撤销时刷新——弹窗保存写出了人工快照，横幅要刷新页面才出现
    expect(await screen.findByRole('button', { name: '清除人工对标（1 条）' })).toBeTruthy();
  });
});
