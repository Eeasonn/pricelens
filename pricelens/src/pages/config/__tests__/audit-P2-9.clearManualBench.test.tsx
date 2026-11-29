// ============================================================
// 2026-11-29 审计修复 P2-9：配置页「清除人工对标」按钮——
// ① 查阅者态没有置灰：点击时 saveBenchmark(null) 被角色守卫拦成 no-op，但随后
//    setManualCount(0) 让横幅消失——查阅者看到「已清除」，实际人工对标仍在生效；
// ② GTM 态一键整表清除，没有确认也没有撤销——误点一次就丢掉全部人工对标。
// 契约：查阅者态按钮禁用；GTM 清除前二次确认；清除后提供撤销（暂存旧快照）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import BenchmarkConfigBlock from '../BenchmarkConfigBlock';
import { dimBenchmark, dimProduct } from '../../../data';
import { LPL } from '../../../state/lplKeys';
import { saveBenchmark } from '../../../state/configStore';
import { setRole, useRole } from '../../../access/role';
import type { DimBenchmark } from '../../../dataModel/types';

/** 与配置页同一接法（Config.tsx：const role = useRole(); <BenchmarkConfigBlock canEdit={role === 'gtm'} />）：
 *  角色订阅在父组件，本块只认 canEdit prop */
function Harness() {
  const role = useRole();
  return <BenchmarkConfigBlock canEdit={role === 'gtm'} />;
}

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

const realSku = (i: number): string => dimProduct.filter((p) => !p.is_own).map((p) => p.sku_id)[i] ?? '';
const manualSnapshot = (): DimBenchmark[] =>
  dimBenchmark.slice(0, 4).map((r, i) => ({ ...r, competitor_sku_id: realSku(i), source: 'manual' as const }));

beforeEach(() => {
  window.localStorage.clear();
  setRole('gtm');
  saveBenchmark(manualSnapshot());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const clearButton = (): HTMLButtonElement | null => {
  const el = screen.queryAllByText(/清除人工对标/).find((n) => n.closest('button'));
  return el ? (el.closest('button') as HTMLButtonElement) : null;
};

describe('P2-9 · 清除人工对标', () => {
  it('横幅出现时按钮存在；GTM 态可点', () => {
    render(<Harness />);
    const btn = clearButton();
    expect(btn).not.toBeNull();
    expect(btn!.disabled).toBe(false);
  });

  it('查阅者态按钮禁用——不再出现「横幅消失但人工对标仍生效」的假反馈', async () => {
    render(<Harness />);
    expect(clearButton()).not.toBeNull();
    // 切到查阅者（与页头的角色切换同一入口：setRole 广播、useRole 重渲染）
    act(() => {
      setRole('viewer');
    });
    await waitFor(() => expect(clearButton()!.disabled).toBe(true));
    fireEvent.click(clearButton()!);
    // 人工快照原样还在
    expect(JSON.parse(window.localStorage.getItem(LPL.cfgBenchmark) ?? '[]')).toHaveLength(manualSnapshot().length);
    // 横幅仍在
    expect(screen.queryAllByText(/清除人工对标/).length).toBeGreaterThan(0);
  });

  it('GTM 点击先出确认，不直接清除；确认后才清除，并提供撤销', async () => {
    render(<Harness />);
    fireEvent.click(clearButton()!);
    // 还没清
    expect(window.localStorage.getItem(LPL.cfgBenchmark)).not.toBeNull();
    const ok = await screen.findByRole('button', { name: '确认清除' });
    fireEvent.click(ok);
    await waitFor(() => expect(window.localStorage.getItem(LPL.cfgBenchmark)).toBeNull());
    // 横幅消失，撤销入口出现
    await waitFor(() => expect(clearButton()).toBeNull());
    const undo = await screen.findByRole('button', { name: /撤销清除/ });
    fireEvent.click(undo);
    // 撤销：快照恢复、横幅回来
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(LPL.cfgBenchmark) ?? '[]')).toHaveLength(manualSnapshot().length));
    expect(clearButton()).not.toBeNull();
  });
});
