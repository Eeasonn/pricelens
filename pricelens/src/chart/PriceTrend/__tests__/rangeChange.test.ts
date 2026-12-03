// 其它线在选区内的变化（2026-12-03 Eason：区间模式要把竞品自身的价格变化体现出来，呈现务必简洁）
import { describe, expect, it } from 'vitest';
import { RANGE_CHANGE_MIN_PCT, rangeChangeOf, rangeChangeText, rulerLayerOf, type RulerEndSource } from '../rangeRuler';

const isNum = ((v): v is number => v != null && v > 0) as (v: number | null | undefined, index: number) => v is number;

describe('rangeChangeOf：一条线在选区内的变化', () => {
  it('涨跌：期末相对期初，带方向；变价点 = 较上一有效点变动 ≥ 1%', () => {
    const c = rangeChangeOf([1000, 1020, 980, 1100], 0, 3, 'trend', isNum);
    expect(c.state).toBe('ok');
    expect(c.rate).toBeCloseTo(10, 6);
    expect(c.dir).toBe(1);
    expect(c.lastIndex).toBe(3);
    expect(c.changes).toEqual([1, 2, 3]);
    expect(rangeChangeText(c, 'trend')).toBe('+10.0%');
  });
  it('下跌带负方向；没变价的线照样出读数（flat），文案 ±0.0%、不画变价点', () => {
    expect(rangeChangeOf([1100, 1000], 0, 1, 'trend', isNum).dir).toBe(-1);
    const flat = rangeChangeOf([1000, 1000, 1000], 0, 2, 'trend', isNum);
    expect(flat).toMatchObject({ state: 'ok', flat: true, rate: 0, dir: 0, changes: [] });
    expect(rangeChangeText(flat, 'trend')).toBe('±0.0%');
    expect(rangeChangeText(flat, 'extreme')).toBe('0.0%');
  });
  it(`幅度不足 ${RANGE_CHANGE_MIN_PCT}%：读数写实际数字（灰字），不画变价点；刚好到线不算没变价`, () => {
    const small = rangeChangeOf([1000, 1005, 1009], 0, 2, 'trend', isNum);
    expect(small).toMatchObject({ state: 'ok', flat: true, changes: [] });
    expect(rangeChangeText(small, 'trend')).toBe('+0.9%');
    expect(rangeChangeText(small, 'extreme')).toBe('0.9%');
    expect(rangeChangeOf([1000, 1010], 0, 1, 'trend', isNum).flat).toBe(false);
  });
  it('极差：最高减最低相对最低，恒 ≥ 0、无方向；读数不带符号', () => {
    const c = rangeChangeOf([1000, 1200, 900], 0, 2, 'extreme', isNum);
    expect(c.rate).toBeCloseTo((1200 - 900) / 9, 6);
    expect(c.dir).toBe(0);
    expect(rangeChangeText(c, 'extreme')).toBe('33.3%');
  });
  it('只看选区内的有效点：缺采周跳过，选区外不参与', () => {
    const values = [500, 1000, null, 1010, 1030.5, 900];
    const c = rangeChangeOf(values, 1, 4, 'trend', isNum);
    expect(c.lastIndex).toBe(4);
    expect(c.changes).toEqual([3, 4]); // 1000 → 1010 = +1.0%（刚好到线）、1010 → 1030.5 = +2.0%
    expect(c.rate).toBeCloseTo(3.05, 6);
  });
  it('选区内不足两个有效点 = none', () => {
    expect(rangeChangeOf([1000, null, null], 0, 2, 'trend', isNum)).toMatchObject({ state: 'none', flat: true, lastIndex: 0, changes: [] });
    expect(rangeChangeOf([1000, 1100], 2, 5, 'trend', isNum).lastIndex).toBe(-1);
  });
});

const src = (key: string, values: (number | null)[], yOf: (v: number) => number): RulerEndSource => ({ key, values, color: '#123456', valid: isNum, yOf, top: 40, bottom: 440 });
const yLin = (v: number): number => 440 - v / 10;

describe('rulerLayerOf · 其它线的变化（读数进名称药丸 + 图上变价点）', () => {
  const base = { mode: 'trend' as const, unitNoun: '周', plotLeft: 100, plotRight: 1100, colW: 100, formatPrice: (v: number) => String(v), measure: (t: string) => t.length * 7 };
  it('量尺之外的线各一条：读数（涨跌带符号；没变价 = 灰色 ±0.0%）+ 变价点落在该线变价的桶上', () => {
    const m = rulerLayerOf({ ...base, start: 0, end: 3, sides: [], others: [src('a', [1000, 1020, 980, 1100], yLin), src('b', [1000, 1000, 1000, 1000], yLin)] });
    expect(m.lineChanges.map((x) => x.key)).toEqual(['a', 'b']); // b 没变价也出读数
    const a = m.lineChanges[0];
    expect(a).toMatchObject({ key: 'a', flat: false, text: '+10.0%', dir: 1, color: '#123456' });
    expect(m.lineChanges[1]).toMatchObject({ key: 'b', flat: true, text: '±0.0%', dir: 0, changes: [] });
    expect(a.changes).toEqual([
      { x: 100 + 1.5 * 100, y: yLin(1020) },
      { x: 100 + 2.5 * 100, y: yLin(980) },
      { x: 100 + 3.5 * 100, y: yLin(1100) },
    ]);
  });
  it('线挤在一起不再需要避让：两条线末端同高，各出自己的读数，互不影响', () => {
    const m = rulerLayerOf({ ...base, start: 0, end: 1, sides: [], others: [src('a', [1000, 1200], yLin), src('b', [1000, 1190], yLin)] });
    expect(m.lineChanges.map((x) => x.text)).toEqual(['+20.0%', '+19.0%']);
  });
  it('极差模式读数不带符号；只选一个桶不出', () => {
    const m = rulerLayerOf({ ...base, mode: 'extreme', start: 0, end: 2, sides: [], others: [src('a', [1000, 1200, 900], yLin)] });
    expect(m.lineChanges[0].text).toBe('33.3%');
    const narrow = rulerLayerOf({ ...base, start: 1, end: 1, sides: [], others: [src('a', [1000, 1200, 1000], yLin)] });
    expect(narrow.lineChanges).toEqual([]);
  });
  it('选区几乎占满绘图区（幅度框落进选区内部）照样出读数——数字在药丸里，不受幅度框位置影响', () => {
    const inside = rulerLayerOf({ ...base, plotLeft: 0, plotRight: 200, start: 0, end: 1, sides: [], others: [src('a', [1000, 1200], yLin), src('b', [1000, 1000], yLin)] });
    expect(inside.side).toBe('inside');
    expect(inside.columnX).toBe(190); // 选区右缘内收 10（无幅度框时 chipW = 0）
    expect(inside.lineChanges.map((x) => x.text)).toEqual(['+20.0%', '±0.0%']);
  });
  it('选区内不足两个有效点的线不出读数', () => {
    const m = rulerLayerOf({ ...base, start: 0, end: 3, sides: [], others: [src('a', [1000, null, null, null], yLin), src('b', [1000, null, 1100, 1100], yLin)] });
    expect(m.lineChanges.map((x) => x.key)).toEqual(['b']); // b 的有效点 0 和 2 → +10.0%
    expect(m.lineChanges[0].text).toBe('+10.0%');
  });
  it('不传 others（量价面板 / 只要量尺）= 不出读数', () => {
    expect(rulerLayerOf({ ...base, start: 0, end: 3, sides: [] }).lineChanges).toEqual([]);
  });
});
