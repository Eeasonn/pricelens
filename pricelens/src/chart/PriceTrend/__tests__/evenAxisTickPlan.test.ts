// 图内横轴刻度等距（2026-12-03 Eason：「底部这个时间轴刻度必须要时刻保持等分」）
import { describe, expect, it } from 'vitest';
import { AXIS_TICK_MIN_PITCH, evenAxisTickPlan, evenAxisTickStep } from '../helpers';

const W49 = Array.from({ length: 30 }, (_, i) => `2026${String(i + 19).padStart(2, '0')}`); // W19…W48
const win = (s: number, e: number): string[] => W49.slice(s - 19, e - 19 + 1);

describe('evenAxisTickPlan：自末周等距往前排', () => {
  it('末周恒标；相邻刻度下标差恒等于步长（W38–W48，步长 4 → W40 W44 W48）', () => {
    const plan = evenAxisTickPlan('week', win(38, 48), 4);
    expect(plan.indexes).toEqual([2, 6, 10]);
    expect(plan.indexes.map(plan.dateText)).toEqual(['W40', 'W44', 'W48']);
  });
  it('默认近 8 周窗口不再出现 2-2-3：步长 2 → 等距，且末周在', () => {
    const plan = evenAxisTickPlan('week', win(41, 48), 2);
    expect(plan.indexes.map(plan.dateText)).toEqual(['W42', 'W44', 'W46', 'W48']);
  });
  it('整除时首周也轮到（W36–W48，步长 4）', () => {
    expect(evenAxisTickPlan('week', win(36, 48), 4).indexes.map((i) => i)).toEqual([0, 4, 8, 12]);
  });
  it('没有边界刻度（isEdge 恒 false）', () => {
    const plan = evenAxisTickPlan('week', win(41, 48), 2);
    expect(plan.indexes.some(plan.isEdge)).toBe(false);
  });
  it('单桶 / 步长 ≥ 桶数都只出末桶', () => {
    expect(evenAxisTickPlan('week', win(48, 48), 1).indexes).toEqual([0]);
    expect(evenAxisTickPlan('week', win(41, 48), 9).indexes).toEqual([7]);
  });
  it('跨年：换年刻度带年份副行（周粒度最左不带）', () => {
    const ids = ['202552', '202601', '202602', '202603', '202604', '202605'];
    const plan = evenAxisTickPlan('week', ids, 1);
    expect(plan.indexes.map(plan.yearText)).toEqual([null, '2026', null, null, null, null]);
  });
});

describe('evenAxisTickStep：目标约 9 个刻度，且不小于像素间距下限', () => {
  it('宽图（合并主图约 960px，30 周）→ 步长 4', () => {
    expect(evenAxisTickStep(30, 960)).toBe(4);
  });
  it('窄图（分图面板约 180px）：8 周 → 2；11 周 → 3；30 周 → 6', () => {
    expect(evenAxisTickStep(8, 180)).toBe(2);
    expect(evenAxisTickStep(11, 180)).toBe(3);
    expect(evenAxisTickStep(30, 180)).toBe(6);
  });
  it('任何窗口下相邻刻度的像素间距都 ≥ 下限（否则 hideOverlap 会把序列藏成不等距）', () => {
    for (const w of [170, 180, 189, 400, 960]) {
      for (let n = 2; n <= 30; n++) {
        const step = evenAxisTickStep(n, w);
        expect((step * w) / n).toBeGreaterThanOrEqual(AXIS_TICK_MIN_PITCH - 1e-9);
      }
    }
  });
});
