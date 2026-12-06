// ============================================================
// 页面跳转携带的一次性上下文：消费方读后清空对应字段，保证只生效一次；
// 看板已挂载期间再次写入 dashboardFocusWeekId 时通过订阅立即触发聚焦。
// ============================================================
let _dashboardFocusWeekId: string | null = null;
const listeners = new Set<() => void>();

export function subscribeNavBus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const navBus: {
  dashboardFocusWeekId: string | null;
} = {
  get dashboardFocusWeekId(): string | null {
    return _dashboardFocusWeekId;
  },
  set dashboardFocusWeekId(v: string | null) {
    _dashboardFocusWeekId = v;
    if (v != null) listeners.forEach((fn) => fn());
  },
};
