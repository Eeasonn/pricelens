// ============================================================
// 2026-11-29 审计修复 P2-10：规则与字典区块 DictTable 的 rowKey 取不到值——
// keyed = rows.map((r, i) => ({ ...r, __k: i })) 算完后没用上，dataSource={rows} 配
// rowKey="__k"，数据源上没有这个键：每行 data-row-key 都是 null，控制台报 React key 告警
// （与项目「控制台双 0」口径不符），行复用存在错位风险。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RulesDictBlock from '../RulesDictBlock';
import { LPL } from '../../../state/lplKeys';

// jsdom 无 matchMedia；antd Tabs / Table 的响应式栅格订阅会调它（同 loginGate / BenchmarkConfigBlock 测试手法）
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: false, media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  window.localStorage.clear();
  cleanup();
  vi.restoreAllMocks();
});

describe('P2-10 · DictTable 行键', () => {
  it('字典页签每行都有 data-row-key，且无 React key 告警', async () => {
    const mem = new Map<string, string>([[LPL.cfgCountryAliases, JSON.stringify({ 德国: 'DE', 法国: 'FR' })]]);
    Object.defineProperty(window, 'localStorage', { configurable: true, value: {
      getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k), clear: () => mem.clear(), key: () => null, length: mem.size } });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<RulesDictBlock />);
    fireEvent.click(await screen.findByRole('tab', { name: /国家别名/ }));
    // 等待页签面板渲染出行
    await waitFor(() => expect(document.querySelectorAll('.ant-table-row').length).toBeGreaterThan(0));
    const rows = [...document.querySelectorAll('.ant-table-tbody tr.ant-table-row')];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => (r.getAttribute('data-row-key') ?? '') !== '')).toBe(true);
    const keyWarnings = consoleError.mock.calls.filter((c) => /unique "key"/.test(String(c[0])));
    expect(keyWarnings).toEqual([]);
  });
});
