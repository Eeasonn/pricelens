// ============================================================
// 独立评审 m10 / n8（2026-11-30）：审计 P1-9 的第三点「徽章和横幅按行来源区分人工与矩阵」。
// 此前配置页每个竞品 chip 旁边只有一枚静态「矩阵」标签——人工快照只含改过的组之后，横幅条数
// 是对的，但界面上看不出哪些组是人工钉住的（落盘的行还沿用矩阵的 source='matrix'）。
// 契约：人工快照里的行 chip 标「人工」（带说明），矩阵行仍标「矩阵」；块头的图例两种来源都在场
// 时都出；横幅条数不含「人工清空」占位行。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import BenchmarkConfigBlock from '../BenchmarkConfigBlock';
import { dimBenchmark, dimProduct } from '../../../data';
import { setCurrentCountry } from '../../../state/currentScope';
import { BENCHMARK_EMPTY_SLOT, manualBenchmarkCount, saveBenchmark } from '../../../state/configStore';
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
});
