// @vitest-environment jsdom
// ============================================================
// 2026-11-29 审计修复 P2-15：配置表「竞品对标」页签（benchmark）的三处校验漏洞。
// ① 国家码留空：xlsx 解析成空串，校验只查 typeof === 'string' 放行；读取侧
//    r.country_code == null || r.country_code === cc 永不命中 → 配了竞品完全无效果且无提示。
//    矩阵页签（benchmarkMatrix）2026-11-18 起已对空串报错，对标页签没跟上——两条页签口径不一。
// ② own_romram 原值精确比较：分组键做了去空格归一，这里没有——写法少一个空格（12+512GB）
//    配置级匹配就失效、回退型号级，自动匹配挂上别的配置的竞品。
// ③ 大促「深浅」：解析时把任何非「浅 / 中」的值写成「深」，导入校验永远拦不住（填「轻」也过）。
// ============================================================
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setRole } from '../../access/role';
import { benchmarkSkuIdsFor, getEffectiveBenchmark } from '../configStore';
import { dimBenchmark, dimProduct } from '../../data';
import { LPL } from '../lplKeys';
import { validateImportPayload } from '../configImportExport';

// 本仓库 vitest jsdom 不带 localStorage：装内存桩（Map 实现）
beforeAll(() => {
  const w = window as unknown as { localStorage?: Storage };
  if (w.localStorage) return;
  const mem = new Map<string, string>();
  Object.defineProperty(w, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  } });
});
beforeEach(() => {
  window.localStorage.clear();
  setRole('gtm');
});
afterEach(() => {
  window.localStorage.clear();
});

const base = () => ({
  schemaVersion: 1,
  exportedAt: '2026-11-29T10:00:00.000Z',
  appChannel: 'stable',
  keys: { benchmark: null, defaultShop: null, fx: null },
});
const benchRow = (extra: Record<string, unknown> = {}) => ({
  country_code: 'SA', own_model_id: 'own-huawei-pura-90s-pro-max', own_romram: '12+512 GB',
  competitor_sku_id: 'cmp-x', sort: 1, source: 'manual', ...extra,
});

describe('P2-15 ① · 对标页签国家码留空', () => {
  it('空串国家码 → 拒绝，文案与矩阵页签一致', () => {
    const res = validateImportPayload({ ...base(), keys: { ...base().keys, benchmark: [benchRow({ country_code: '' })] } });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('国家码留空');
  });

  it('null（通配所有国家）照常合法；正常两位码照常合法', () => {
    expect(validateImportPayload({ ...base(), keys: { ...base().keys, benchmark: [benchRow({ country_code: null })] } }).ok).toBe(true);
    expect(validateImportPayload({ ...base(), keys: { ...base().keys, benchmark: [benchRow()] } }).ok).toBe(true);
  });
});

describe('P2-15 ② · own_romram 去空格归一比较', () => {
  it('矩阵写 12+512 GB、查询写 12+512GB：仍命中同一配置组，不回退型号级', () => {
    const group = dimBenchmark.filter((r) => r.country_code === 'SA' && r.own_model_id === 'own-huawei-pura-90s-pro-max' && r.own_romram === '12+512 GB');
    if (group.length === 0) return; // 内置矩阵里没有这一组时无从验证（不伪造）
    const romrams = new Set(group.map((r) => r.own_romram));
    expect(romrams.size).toBe(1);
    const tight = benchmarkSkuIdsFor('own-huawei-pura-90s-pro-max', '12+512 GB', 'SA');
    const loose = benchmarkSkuIdsFor('own-huawei-pura-90s-pro-max', '12+512GB', 'SA');
    expect(loose).toEqual(tight);   // 修前：loose 回退成该型号全部行的前 3，与 tight 不同
  });

  it('生效对标读取：空格差异的配置写法命中同一组', () => {
    const anyGroup = dimBenchmark[0];
    const a = benchmarkSkuIdsFor(anyGroup.own_model_id, anyGroup.own_romram ?? '', anyGroup.country_code ?? '');
    const spaced = (anyGroup.own_romram ?? '').replace(/(\d+)\+/g, '$1 + ').replace(/GB/g, ' GB').replace(/\s+/g, ' ').trim();
    if (spaced === anyGroup.own_romram) return;
    const b = benchmarkSkuIdsFor(anyGroup.own_model_id, spaced, anyGroup.country_code ?? '');
    expect(b).toEqual(a);
  });
});

describe('P2-15 ③ · 大促深浅非法值（JSON 直导路径；xlsx 解析路径见 configTemplate.test.ts）', () => {
  it('JSON 直导：非法深浅被拒（既有行为，作对照——修前只有 xlsx 路径漏）', () => {
    const res = validateImportPayload({
      ...base(),
      keys: { ...base().keys, promoRows: [{ country_code: 'SA', promo_name: '黑五', start_date: '2026-11-20', end_date: '2026-11-30', depth_hint: '轻' as never, platforms: null }] },
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('深浅');
  });
});
