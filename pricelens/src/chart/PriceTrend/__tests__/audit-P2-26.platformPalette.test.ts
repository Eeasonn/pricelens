// ============================================================
// 2026-11-29 审计修复 P2-26：多平台对比的店铺线色板只有 6 色，超出循环取色——TR 有
// 7 个平台（内置包里 PL 也是 7 个），第 7 条线与第 1 条同色，图上分不出谁是谁。
// 契约：色板 ≥ 8 色、互不相同；前 6 色逐位不变（既有截图 / 测试不漂移）；新增色与原有
// 色的区分度不低于原六色彼此之间的最小色差（OKLab）。
// ============================================================
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { PLATFORM_PALETTE, platformColorOf } from '../PlatformCompareView';

const ORIGINAL_SIX = ['#4c78a8', '#c78a4b', '#6f9e6a', '#a878a8', '#9d755d', '#4fa3a5'];

const lin = (c: number): number => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const oklab = (hex: string): [number, number, number] => {
  const rgb = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16)));
  const l = 0.4122214708 * rgb[0]! + 0.5363325363 * rgb[1]! + 0.0514459929 * rgb[2]!;
  const m = 0.2119034982 * rgb[0]! + 0.6806995451 * rgb[1]! + 0.1073969566 * rgb[2]!;
  const s = 0.0883024619 * rgb[0]! + 0.2817188376 * rgb[1]! + 0.6299787005 * rgb[2]!;
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);
  return [
    0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  ];
};
const dist = (a: string, b: string): number => {
  const pa = oklab(a);
  const pb = oklab(b);
  return Math.sqrt(pa.reduce((acc, v, i) => acc + (v - pb[i]!) ** 2, 0));
};
const minPairDist = (colors: string[]): number =>
  Math.min(...colors.flatMap((a, i) => colors.slice(i + 1).map((b) => dist(a, b))));

describe('P2-26 · 多平台对比色板', () => {
  it('前 6 色逐位不变', () => {
    expect(PLATFORM_PALETTE.slice(0, 6)).toEqual(ORIGINAL_SIX);
  });

  it('至少 8 色且互不相同', () => {
    expect(PLATFORM_PALETTE.length).toBeGreaterThanOrEqual(8);
    expect(new Set(PLATFORM_PALETTE.map((c) => c.toLowerCase())).size).toBe(PLATFORM_PALETTE.length);
  });

  it('7 条 / 8 条店铺线的颜色互不相同（修复前第 7 条与第 1 条同色）；第 9 条起才循环', () => {
    const seven = Array.from({ length: 7 }, (_, i) => platformColorOf(i));
    expect(new Set(seven).size).toBe(7);
    const eight = Array.from({ length: 8 }, (_, i) => platformColorOf(i));
    expect(new Set(eight).size).toBe(8);
    expect(platformColorOf(8)).toBe(platformColorOf(0));
  });

  it('线色与 chip 色条同源：第 i 条都取 platformColorOf(i)', () => {
    expect(platformColorOf(3)).toBe(PLATFORM_PALETTE[3]);
    expect(platformColorOf(6)).not.toBe(PLATFORM_PALETTE[0]);
  });

  it('新增色的区分度不低于原六色彼此之间的最小色差', () => {
    const originalMin = minPairDist(ORIGINAL_SIX);
    expect(originalMin).toBeGreaterThan(0.08); // 基准本身合理（≈0.081）
    expect(minPairDist(PLATFORM_PALETTE)).toBeGreaterThanOrEqual(originalMin - 1e-9);
  });
});
