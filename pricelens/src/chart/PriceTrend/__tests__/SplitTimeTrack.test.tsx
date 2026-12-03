// ============================================================
// SplitTimeTrack 组件级测试（2026-11-02 全量审计）：单桶窗口（s===e）下
// 两端 edge-tick 去重——此前 markS===markE 会渲染两个同 key 兄弟节点
// （React duplicate key 警告 + reconciliation 错位隐患）。
// 2026-12-03 追加：轨道全域 = 数据全集（Eason「条的左边界应该是最早周」）后，默认近 8 周
// 的窗口只占轨道一小段——两端拖柄标签会叠成一团；相撞时起点标签挪到窗口左缘外，
// 贴着轨道最左放不下则改终点标签挪到右缘外（且不出轨道）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import SplitTimeTrack from '../SplitTimeTrack';

// jsdom 无 ResizeObserver(轨道宽度观测)——stub 成空观测,首帧 trackW=0 分支已可渲染
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const IDS = ['202601', '202602', '202603', '202604', '202605', '202606', '202607', '202608'];

describe('SplitTimeTrack · 单桶窗口', () => {
  it('s===e（单桶查看窗口）渲染无异常，edge-tick 不重复', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(
      <SplitTimeTrack ids={IDS} lo={0} hi={IDS.length - 1} s={2} e={2} granularity="month" onChange={vi.fn()} />,
    );
    // 渲染成功（轨道结构在）
    expect(container.firstChild).not.toBeNull();
    // 无 React duplicate key 警告
    const keyWarnings = spy.mock.calls.filter((c) => String(c[0]).includes('same key'));
    expect(keyWarnings).toHaveLength(0);
    spy.mockRestore();
  });

  it('常规多桶窗口（s<e）仍渲染两端 edge-tick 各一', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(
      <SplitTimeTrack ids={IDS} lo={0} hi={IDS.length - 1} s={1} e={5} granularity="month" onChange={vi.fn()} />,
    );
    expect(container.firstChild).not.toBeNull();
    const keyWarnings = spy.mock.calls.filter((c) => String(c[0]).includes('same key'));
    expect(keyWarnings).toHaveLength(0);
    spy.mockRestore();
  });
});

// ---- 两端标签防叠（2026-12-03）----
/** 30 周（W19…W48）：数据全集；轨道实宽 164px 时默认近 8 周窗口约占 1/4 */
const WEEKS30 = Array.from({ length: 30 }, (_, k) => `2026${String(k + 19).padStart(2, '0')}`);
const TRACK_W = 164;
/** jsdom 无 canvas：标签宽走回退公式 0.6×字号/字符（Wxx = 3 字 @12px）；标签盒 = 文字 + 左右各 3px 白底 */
const TEXT_W = 3 * 12 * 0.6;
const BOX = TEXT_W + 6;
const GAP = 4;

const leftOf = (el: HTMLElement): number => parseFloat(el.style.left);

/** 轨道实宽已知（clientWidth 桩 → 首帧 effect 读到 trackW）下渲染 */
const renderMeasured = (s: number, e: number): { start: HTMLElement; end: HTMLElement } => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(TRACK_W);
  render(<SplitTimeTrack ids={WEEKS30} lo={0} hi={WEEKS30.length - 1} s={s} e={e} granularity="week" onChange={vi.fn()} />);
  return { start: screen.getByTestId('track-edge-start'), end: screen.getByTestId('track-edge-end') };
};

describe('SplitTimeTrack · 两端标签防叠（轨道全域 = 数据全集）', () => {
  beforeEach(() => {
    // jsdom 无 canvas：getContext 桩成 null，标签宽走回退公式（免掉「Not implemented」噪声）
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  it('轨道实宽未知（首帧）：仍按百分比定位，不做像素挪动', () => {
    render(<SplitTimeTrack ids={WEEKS30} lo={0} hi={29} s={22} e={29} granularity="week" onChange={vi.fn()} />);
    const start = screen.getByTestId('track-edge-start');
    expect(leftOf(start)).toBeCloseTo((22 / 30) * 100, 6);
    expect(start.style.transform).toBe('translateX(-12%)');
    expect(leftOf(screen.getByTestId('track-edge-end'))).toBeCloseTo(100, 6);
  });

  it('窗口窄且靠右（默认近 8 周）：起点标签挪到窗口左缘外，终点标签不动，两盒不相撞', () => {
    const { start, end } = renderMeasured(22, 29);
    // 窗口左缘 = 164 × 22/30 ≈ 120.27；起点盒左缘 = 窗口左缘 − 间距 − 盒宽
    expect(leftOf(start)).toBeCloseTo((TRACK_W * 22) / 30 - GAP - BOX, 2);
    expect(leftOf(start)).toBeCloseTo(88.67, 2);
    expect(leftOf(end)).toBeCloseTo(TRACK_W + 0.12 * BOX - BOX, 2); // 原默认位：终点盒右缘探出窗口 12%
    expect(leftOf(start) + BOX).toBeLessThanOrEqual((TRACK_W * 22) / 30); // 整个起点盒在窗口左缘之外
    expect(leftOf(start) + BOX + GAP).toBeLessThanOrEqual(leftOf(end));
  });

  it('窗口贴着轨道最左（左缘外放不下）：起点标签留在原位，终点标签挪到窗口右缘外且不出轨道', () => {
    const { start, end } = renderMeasured(0, 7);
    expect(leftOf(start)).toBeCloseTo(-0.12 * BOX, 2);
    const winR = (TRACK_W * 8) / 30;
    expect(leftOf(end)).toBeCloseTo(winR + GAP, 2); // ≈ 47.73
    expect(leftOf(end) + BOX).toBeLessThanOrEqual(TRACK_W);
    expect(leftOf(start) + BOX + GAP).toBeLessThanOrEqual(leftOf(end));
  });

  it('窗口够宽（两盒原本不相撞）：维持原默认位，不挪', () => {
    const { start, end } = renderMeasured(0, 14);
    expect(leftOf(start)).toBeCloseTo(-0.12 * BOX, 2);
    expect(leftOf(end)).toBeCloseTo((TRACK_W * 15) / 30 + 0.12 * BOX - BOX, 2);
  });

  it('整条轨道都是窗口：两端标签各据一侧', () => {
    const { start, end } = renderMeasured(0, 29);
    expect(leftOf(start)).toBeCloseTo(-3.31, 2);
    expect(leftOf(end)).toBeCloseTo(139.71, 2);
    expect(leftOf(start) + BOX + GAP).toBeLessThanOrEqual(leftOf(end));
  });
});
