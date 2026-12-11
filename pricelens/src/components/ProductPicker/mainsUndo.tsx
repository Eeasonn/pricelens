// ============================================================
// 选品撤销（2026-12-01 C0 · Kimi 第 2 条「添加 / 删除都能撤销」）：产品组的新增、删除、组内产品移除、
// 应用整组改动、套用模板——每次写入前记下写入前的 mains，选品面板底栏中间槽出现「已 × · 撤销」，
// 8 秒后自动消失；点撤销 = 原样写回写入前的 mains。只保留最近一步（不是撤销栈），不跨刷新存活。
// 2026-12-04 审计修复 D-19：8 秒计时与「是否还能撤销」的判定都在 mainsUndoStore——撤销条只是展示；
// 期间别处改过选品 / 口径变了，条目作废、本条不显示。
// 2026-12-11（Eason）：撤销条移入列表底栏中间空位（inline），消除顶出卡片导致的连续删除误触。
// ============================================================
import { UndoOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct } from '../../state/filtersTypes';
import { color, fontSize, radius, space } from '../../theme/tokens';

import { isMainsUndoValid, undoMains, useMainsUndoEntry } from './mainsUndoStore';

export { UNDO_TTL_MS, clearMainsUndo, isMainsUndoValid, recordMainsChange, undoMains, useMainsUndoEntry } from './mainsUndoStore';

/** 撤销条：支持底栏中间内联（inline，32px 零位移）与独立条两种形态；8 秒后自动消失 */
export function MainsUndoBar({
  mains,
  onChangeMains,
  inline = false,
}: {
  mains?: MainProduct[];
  onChangeMains?: (next: MainProduct[]) => void;
  /** 置于列表底栏「+ 添加产品组」与「清空 / 应用」之间：32px 固定高度、零垂直位移 */
  inline?: boolean;
} = {}) {
  const entry = useMainsUndoEntry();
  const { state, actions } = useFilters();
  if (!entry) return null;
  const currentMains = mains ?? state.mains;
  const applyMains = onChangeMains ?? actions.setMains;
  const scope = { countryCode: state.countryCode, industry: state.industry };
  // 期间被别的入口改过选品、或已换了国家 / 产业：这一步不能再撤销，不显示
  if (!isMainsUndoValid(entry, currentMains, scope)) return null;
  return (
    <div
      role="status"
      data-testid="mains-undo"
      title={entry.label}
      style={inline ? {
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        flex: '1 1 0',
        minWidth: 0,
        maxWidth: '100%',
        height: 32,
        boxSizing: 'border-box',
        padding: '0 6px 0 10px',
        border: `1px solid ${color.hairline}`,
        borderRadius: radius.control,
        background: color.canvasSoft2,
        fontSize: fontSize.caption,
        color: color.body,
      } : {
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
      <span style={{ flex: '1 1 0', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.label}</span>
      <button
        type="button"
        aria-label="撤销"
        onClick={() => {
          const previous = undoMains(currentMains, scope);
          if (previous) applyMains(previous);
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
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        <UndoOutlined aria-hidden style={{ fontSize: 11 }} />
        撤销
      </button>
    </div>
  );
}
