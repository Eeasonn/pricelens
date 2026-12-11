// ============================================================
// 分图时间轨落位评审模式（2026-12-12 Eason 要求同时实现 P1 与 P4 实机审核）：
// · p1（默认）：滑轨左空槽——每张卡片保留卡内时间轨，最左可见卡滑轨正左空槽放「⇆ 时间联动」；
// · p4（?tm=p4）：联动态合并为下方全宽共享时间轨，独立态拆回各卡各自时间轨。
// 纯 URL 查询参数驱动，不给正式界面增加任何临时调试 chrome；writeUrlPatch 自动保留该键。
// ============================================================
export type TrackLayoutMode = 'p1' | 'p4';

export function readTrackLayoutMode(): TrackLayoutMode {
  try {
    const v = new URLSearchParams(window.location.search).get('tm');
    if (v === 'p4') return 'p4';
  } catch {
    /* SSG / 测试环境无 window 忽略 */
  }
  return 'p1';
}
