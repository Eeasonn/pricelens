// ============================================================
// 选品撤销（2026-12-01 C0 · Kimi 第 2 条「添加 / 删除都能撤销」）：产品组的新增、删除、组内产品移除、
// 应用整组改动、清空全部——每次写入前记下写入前的 mains，选品面板上出现一条「已 × · 撤销」，
// 8 秒后自动消失；点撤销 = 原样写回写入前的 mains。只保留最近一步（不是撤销栈），不跨刷新存活。
// 此前（2026-11-28 定版）「应用、新建与组级删除均无撤销」——按 Kimi 最新反馈改为可撤销。
// ============================================================
import { useEffect, useState } from 'react';
import { UndoOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import { color, fontSize, radius, space } from '../../theme/tokens';

import { UNDO_TTL_MS, clearMainsUndo, getMainsUndo, recordMainsChange, useMainsUndoEntry } from './mainsUndoStore';

export { UNDO_TTL_MS, clearMainsUndo, recordMainsChange, useMainsUndoEntry };

/** 撤销条：选品面板内一行，文字说明做了什么 + 「撤销」；8 秒后自动消失 */
export function MainsUndoBar() {
  const entry = useMainsUndoEntry();
  const { actions } = useFilters();
  const [, tick] = useState(0);
  useEffect(() => {
    if (!entry) return undefined;
    const t = window.setTimeout(() => {
      if (getMainsUndo()?.id === entry.id) clearMainsUndo();
      tick((n) => n + 1);
    }, UNDO_TTL_MS);
    return () => window.clearTimeout(t);
  }, [entry]);
  if (!entry) return null;
  return (
    <div
      role="status"
      data-testid="mains-undo"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: space.sm,
        margin: `${space.xs}px ${space.md}px`,
        padding: `${space.xs}px ${space.sm}px ${space.xs}px ${space.md}px`,
        border: `1px solid ${color.hairline}`,
        borderRadius: radius.control,
        background: color.canvasSoft2,
        fontSize: fontSize.caption,
        color: color.body,
      }}
    >
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.label}</span>
      <button
        type="button"
        aria-label="撤销"
        onClick={() => {
          actions.setMains(entry.previous);
          clearMainsUndo();
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          height: 22,
          padding: `0 ${space.sm}px`,
          border: `1px solid ${color.hairline}`,
          borderRadius: radius.control,
          background: color.canvas,
          color: color.ink,
          fontSize: fontSize.caption,
          cursor: 'pointer',
        }}
      >
        <UndoOutlined aria-hidden style={{ fontSize: 11 }} />
        撤销
      </button>
    </div>
  );
}
