// ============================================================
// 跨面板水平联动参考线订阅总线（2026-12-12 性能优化）：
// 替代原 PriceTrend.splitHoverY / ColumnsView.crossY 的 React 根状态——
// 鼠标纵向移动 1px 不再触发父容器与全部兄弟 Chart 的 React 重渲染，
// 仅直接更新各 Chart 内 1px 水平参考线的 DOM 位置与可见性。
// ============================================================
export interface CrosshairYBus {
  get: () => number | null;
  emit: (y: number | null) => void;
  subscribe: (fn: (y: number | null) => void) => () => void;
}

export function createCrosshairYBus(): CrosshairYBus {
  let current: number | null = null;
  const listeners = new Set<(y: number | null) => void>();
  return {
    get: () => current,
    emit: (y: number | null) => {
      if (current === y) return;
      current = y;
      for (const fn of listeners) fn(y);
    },
    subscribe: (fn: (y: number | null) => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
