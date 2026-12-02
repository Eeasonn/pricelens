// ============================================================
// 模板行（2026-12-01 深夜 Eason：「现在没有位置在显示模板，这是不对的，应该显示在最上方占一行」）：
// 选品浮窗列表态最上方一行——「模板」+ 该产业的模板 chip（点 chip / 尾段 ＋ = 加入当前选择，✎ = 编辑）。
// 模板跟着产业走（combos.ts：LPL3.ui.mainCombos）；编辑走 TemplateEditorFlyout（改动即存）。
// ============================================================
import { useEffect, useState, type ReactNode } from 'react';
import { Tooltip, message } from 'antd';
import { EditOutlined, PlusOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct } from '../../state/filtersTypes';
import { color, radius } from '../../theme/tokens';
import BrandDot, { brandLabelOf } from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf } from '../ProductCascader/tree';
import { planAppend, readCombosOf, writeCombosOf, type StoredCombo } from './combos';
import TemplateEditorFlyout from './TemplateEditorFlyout';
import { recordMainsChange } from './mainsUndo';
import { selectionValidFor } from '../../state/mainSelection';
import { G } from './pickerGeometry';

export default function TemplateRow() {
  const { state, actions } = useFilters();
  const industry = state.industry;
  const mains = state.mains;
  const [combos, setCombos] = useState<StoredCombo[]>(() => readCombosOf(industry));
  useEffect(() => {
    setCombos(readCombosOf(industry));
  }, [industry]);
  const [editing, setEditing] = useState<StoredCombo | null>(null);

  const sanitizeFresh = (cards: MainProduct[]): MainProduct[] =>
    cards
      .filter((c) => c.main != null && selectionValidFor(c.main, state.countryCode, state.industry))
      .map((c) => ({ ...c, compares: c.compares.filter((s) => selectionValidFor(s, state.countryCode, state.industry)) }));

  /** chip 本体 / 尾段 ＋：整卡追加 + 缺失对比合并进现有卡（计划见 combos.planAppend） */
  const appendCombo = (c: StoredCombo): void => {
    const { fresh, merges } = planAppend(mains, c);
    const usable = sanitizeFresh(fresh);
    if (!usable.length && !merges.length) {
      message.info('模板内产品均已在当前选择中');
      return;
    }
    if (usable.length || merges.length) recordMainsChange(`已加入模板「${c.label}」`, mains);
    if (usable.length) actions.setMains([...mains, ...usable]);
    for (const m of merges) {
      const existing = mains.find((x) => x.id === m.cardId);
      if (!existing) continue;
      const adds = m.compares.filter((s) => selectionValidFor(s, state.countryCode, state.industry));
      if (adds.length) actions.setCardCompares(m.cardId, [...existing.compares, ...adds]);
    }
  };

  /** 模板编辑浮窗「改动即存」：写回原位置（函数式更新，避免闭包里的 combos 过期） */
  const patchCombo = (prev: StoredCombo, next: StoredCombo): void => {
    setCombos((list) => {
      const idx = list.findIndex((c) => c === prev);
      if (idx < 0) return list;
      const nextList = list.map((c, i) => (i === idx ? next : c));
      writeCombosOf(industry, nextList);
      return nextList;
    });
    setEditing((e) => (e === prev ? next : e));
  };

  const removeCombo = (target: StoredCombo): void => {
    setCombos((list) => {
      const nextList = list.filter((c) => c !== target);
      writeCombosOf(industry, nextList);
      return nextList;
    });
    setEditing((e) => (e === target ? null : e));
  };

  const chip = (c: StoredCombo): ReactNode => {
    const summary = c.cards.map((x) => (x.main ? [modelNameOf(x.main.modelId), configTextOf(x.main.romram)].filter(Boolean).join(' ') : '对比产品')).join('、');
    return (
      <span
        key={c.label}
        role="button"
        tabIndex={0}
        aria-label={`加入模板 ${c.label}`}
        title={`把模板加入当前选择（新增不替换）：${summary}`}
        className="lpl-pk-ghost"
        onClick={() => appendCombo(c)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); appendCombo(c); }
        }}
        style={{ height: 24, display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0 6px 0 10px', borderRadius: radius.pill, border: `1px solid ${color.hairline}`, background: color.canvas, fontSize: 12, color: color.body, cursor: 'pointer', whiteSpace: 'nowrap' }}
      >
        {c.cards[0]?.main && <BrandDot brand={brandOfModel(c.cards[0].main.modelId)} />}
        {c.label}
        <button
          type="button"
          aria-label={`编辑模板 ${c.label}`}
          title="编辑"
          className="lpl-pk-ghost"
          onClick={(e) => { e.stopPropagation(); setEditing(c); }}
          style={{ display: 'inline-flex', alignItems: 'center', padding: 2, border: 'none', background: 'transparent', color: color.mute, cursor: 'pointer' }}
        >
          <EditOutlined aria-hidden style={{ fontSize: 10 }} />
        </button>
        <button
          type="button"
          aria-label={`把模板 ${c.label} 加入当前选择`}
          title="加入当前选择"
          className="lpl-pk-ghost"
          onClick={(e) => { e.stopPropagation(); appendCombo(c); }}
          style={{ display: 'inline-flex', alignItems: 'center', padding: 2, border: 'none', borderLeft: `1px solid ${color.hairline}`, background: 'transparent', color: color.mute, cursor: 'pointer' }}
        >
          <PlusOutlined aria-hidden style={{ fontSize: 10 }} />
        </button>
      </span>
    );
  };

  return (
    // 模板区单独框出来一个区域（Eason 2026-12-01 深夜第四轮：只写字有点奇怪）
    <div
      data-testid="template-row"
      style={{ boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', padding: combos.length === 0 ? '4px 10px 4px 14px' : '7px 10px 7px 14px', border: `1px solid ${color.hairline}`, borderRadius: G.cardRadius, background: color.canvas }}
    >
      <span style={{ fontSize: 12, color: color.mute, flexShrink: 0 }}>模板</span>
      {combos.length === 0 && <span style={{ fontSize: 12, color: color.mute }}>暂无</span>}
      {combos.map(chip)}
      {editing && (
        <TemplateEditorFlyout
          combo={editing}
          onPatch={(next) => patchCombo(editing, next)}
          onDelete={() => removeCombo(editing)}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
