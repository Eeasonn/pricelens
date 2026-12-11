// ============================================================
// 「轴同步」停靠位 AxisSyncDock（2026-12-02 Eason：「轴同步还是放在轴旁边比较合理」）：
// 开关不在工具行，停在时间轨那一行的左侧。两种多图模式共用同一个停靠位——
// · 停靠位 = 时间轨行（高 SPLIT_TRACK_H）；按钮垂直居中于轨道线（轨顶 SPLIT_TRACK_RAIL_H 高的那条轨），
//   即按钮上缘 = 轨中线 − 按钮半高；
// · 水平：center = 停靠位内居中（品牌：共享 Y 轴列）；right = 贴右缘（轴列比按钮窄时）；left = 贴左缘
//   （产品组分图：最左一张卡片 Y 轴左缘）。调用方给 style 覆盖定位（分图 = 绝对定位到轨道左下角）。
// ============================================================
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AxisSyncDock from '../AxisSyncDock';
import { AXIS_SYNC_TOGGLE_H, AXIS_SYNC_TOGGLE_MIN_W } from '../PanelTools';
import { SPLIT_TRACK_H, SPLIT_TRACK_RAIL_H, SPLIT_TRACK_RAIL_TOP } from '../SplitTimeTrack';

afterEach(cleanup);

describe('AxisSyncDock：按钮中线 = 轨道线中线', () => {
  it('停靠位高 = 时间轨行高；按钮上缘 = 轨中线 − 按钮半高（与轨道 24px 高对齐）', () => {
    render(<AxisSyncDock synced onClick={() => {}} titleOn="on" titleOff="off" />);
    const dock = screen.getByTestId('axis-sync-dock');
    expect(dock.style.position).toBe('relative');
    expect(dock.style.height).toBe(`${SPLIT_TRACK_H}px`);
    const inner = dock.firstElementChild as HTMLElement;
    expect(inner.style.position).toBe('absolute');
    expect(inner.style.top).toBe(`${SPLIT_TRACK_RAIL_TOP + SPLIT_TRACK_RAIL_H / 2 - AXIS_SYNC_TOGGLE_H / 2}px`);
    // 时间轨的轨道 = 行顶 4..28（中线 16px）；双行紧凑按钮高 34px、宽 48px，中线同在 16px（top = -1px），不挤占 Y 轴横向空间
    expect(SPLIT_TRACK_RAIL_H).toBe(24); // 2026-12-03「同族细条」：20 → 24
    expect(SPLIT_TRACK_RAIL_TOP).toBe(4);
    expect(AXIS_SYNC_TOGGLE_H).toBe(34);
    expect(inner.style.top).toBe('-1px'); // 轨中线 = 4 + 24/2 = 16，16 - 34/2 = -1px
    const btn = screen.getByRole('button', { name: '时间轨同步' });
    expect(btn).toBe(inner.firstElementChild);
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(AXIS_SYNC_TOGGLE_MIN_W).toBeLessThanOrEqual(52);
  });

  it('水平停靠：默认贴左缘（分图）；center 居中（品牌共享轴列）；right 贴右缘（轴列比按钮窄时）', () => {
    const { rerender } = render(<AxisSyncDock synced onClick={() => {}} titleOn="on" titleOff="off" />);
    const justify = (): string => (screen.getByTestId('axis-sync-dock').firstElementChild as HTMLElement).style.justifyContent;
    expect(justify()).toBe('flex-start');
    rerender(<AxisSyncDock synced onClick={() => {}} titleOn="on" titleOff="off" align="center" />);
    expect(justify()).toBe('center');
    rerender(<AxisSyncDock synced={false} onClick={() => {}} titleOn="on" titleOff="off" align="right" />);
    expect(justify()).toBe('flex-end');
  });

  it('调用方的定位覆盖在外壳上（分图：绝对定位到轨道左下角 + 滚动途中淡出），行高不被覆盖掉；点击 = 开关', () => {
    const onClick = vi.fn();
    const { rerender } = render(<AxisSyncDock synced onClick={onClick} titleOn="同步说明" titleOff="独立说明" style={{ position: 'absolute', left: 9, bottom: 13, opacity: 0, pointerEvents: 'none' }} />);
    const dock = screen.getByTestId('axis-sync-dock');
    expect(dock.style.position).toBe('absolute');
    expect(dock.style.left).toBe('9px');
    expect(dock.style.bottom).toBe('13px');
    expect(dock.style.opacity).toBe('0');
    expect(dock.style.height).toBe(`${SPLIT_TRACK_H}px`);
    // 关着 = 未按下、说明文字换成「独立」
    rerender(<AxisSyncDock synced={false} onClick={onClick} titleOn="同步说明" titleOff="独立说明" style={{ position: 'absolute' }} />);
    const btn = screen.getByRole('button', { name: '时间轨同步' });
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(btn.getAttribute('title')).toBe('独立说明');
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
