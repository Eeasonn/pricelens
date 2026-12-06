// ============================================================
// 模板行（2026-12-01 深夜 Eason：「现在没有位置在显示模板，这是不对的，应该显示在最上方占一行」）：
// 选品浮窗列表态最上方一行——「模板」+ 该产业的模板 chip（点 chip / 尾段 ＋ = 加入当前选择，✎ = 编辑）。
// 模板跟着产业走（combos.ts：LPL3.ui.mainCombos）；编辑走 TemplateEditorFlyout（改动即存）。
// 2026-12-04 审计修复：
//  · D-28：模板列表改订阅 combos 的外部 store——同一屏「存为模板」成功、编辑浮窗改动即存、
//    别的标签页改了模板，这里都立即重读（此前是本地 state、只在换产业时重读）；
//  · D-27：chip key = 名字 + 完整内容（存量数据里的同名模板不再撞 key）；同一产业内模板名唯一；
//  · D-25：提示改走 App.useApp() 的 message（静态 message 不读 ConfigProvider，全站禁用）；
//  · D-31：没写入时按真实原因提示（已在选择中 / 当前国家没有数据），确有写入才记撤销。
// ============================================================
import { useSyncExternalStore, useState, type ReactNode } from 'react';
import { App, Tooltip } from 'antd';
import { EditOutlined, PlusOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import { color, radius } from '../../theme/tokens';
import BrandDot, { brandLabelOf } from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf } from '../ProductCascader/tree';
import { contentSignature, planAppend, readCombosOf, readCombosSnapshot, subscribeCombos, writeCombosOf, type StoredCombo } from './combos';
import TemplateEditorFlyout from './TemplateEditorFlyout';
import { recordMainsChange } from './mainsUndo';
import { selectionValidFor, withCompares } from '../../state/mainSelection';
import { G } from './pickerGeometry';

/** 在最新模板列表里找到编辑中的那条：先按引用；列表被别处重写过（引用变了）再按「名字 + 完整内容」 */
function locate(list: StoredCombo[], target: StoredCombo): number {
  const byRef = list.findIndex((c) => c === target);
  if (byRef >= 0) return byRef;
  const sig = contentSignature(target.cards);
  return list.findIndex((c) => c.label === target.label && contentSignature(c.cards) === sig);
}

export default function TemplateRow() {
  const { state, actions } = useFilters();
  const { message } = App.useApp();
  const industry = state.industry;
  const mains = state.mains;
  const combos = useSyncExternalStore(subscribeCombos, () => readCombosSnapshot(industry));
  const [editing, setEditing] = useState<StoredCombo | null>(null);

  /** chip 本体 / 尾段 ＋：整卡追加 + 缺失对比合并进现有卡（计划见 combos.planAppend）。
   *  当前国家没有数据的产品：主品不可用 = 整卡不进，对比不可用 = 只丢那一条。 */
  const appendCombo = (c: StoredCombo): void => {
    const valid = (s: ProductSelection): boolean => selectionValidFor(s, state.countryCode, state.industry);
    const plan = planAppend(mains, c);
    // 计划里涉及的全部选品（判断「没写入」是不是因为当前国家没有数据）
    const wanted = [...plan.fresh.flatMap((card) => [card.main, ...card.compares]), ...plan.merges.flatMap((m) => m.compares)]
      .filter((s): s is ProductSelection => s != null);
    let next = [...mains];
    let wrote = false;
    // ①模板卡主品不在当前选择 → 整卡追加（内容含对比区 / auto 原样带入，新 id）
    for (const card of plan.fresh) {
      if (card.main == null || !valid(card.main)) continue;
      next.push({ ...card, compares: card.compares.filter(valid) });
      wrote = true;
    }
    // ②模板卡主品已在当前选择 → 缺失的对比合并进现有卡（与 setCardCompares 同一收口：withCompares）
    for (const m of plan.merges) {
      const existing = next.find((x) => x.id === m.cardId);
      if (!existing) continue;
      const adds = m.compares.filter(valid);
      if (!adds.length) continue;
      next = next.map((card) => (card.id === m.cardId ? withCompares(card, [...existing.compares, ...adds], state.countryCode) : card));
      wrote = true;
    }
    if (!wrote) {
      // 提示说真实原因：有产品在当前国家不可用 ≠ 产品已在选择中
      if (wanted.some((s) => !valid(s))) message.info('模板内有产品在当前国家没有数据，未加入');
      else message.info('模板内产品均已在当前选择中');
      return;
    }
    // 一次写入、一步撤销（此前先记撤销再逐项落地，合并项全无效时也会留下一条「已加入模板」）
    recordMainsChange(`已加入模板「${c.label}」`, mains, next, { countryCode: state.countryCode, industry: state.industry });
    actions.setMains(next);
  };

  /** 模板编辑浮窗「改动即存」：写回原位置。读最新列表（不用渲染闭包里的），列表被别处重写过也定位得到 */
  const patchCombo = (prev: StoredCombo, next: StoredCombo): void => {
    const list = readCombosOf(industry);
    const idx = locate(list, prev);
    if (idx < 0) return;
    writeCombosOf(industry, list.map((c, i) => (i === idx ? next : c)));
    setEditing((e) => (e === prev ? next : e));
  };

  const removeCombo = (target: StoredCombo): void => {
    const list = readCombosOf(industry);
    const idx = locate(list, target);
    if (idx >= 0) writeCombosOf(industry, list.filter((_, i) => i !== idx));
    setEditing((e) => (e === target ? null : e));
  };

  /** 编辑中的模板改成别的模板的名字 → 不写入（D-27：同一产业内模板名唯一） */
  const isDupName = (label: string): boolean => combos.some((x) => x !== editing && x.label === label);

  /** chip key：名字 + 完整内容。存量数据里可能有同名模板（此前按内容去重、不按名字），只按名字做 key 会重复；
   *  同名又同内容的重复条目按出现次序区分 */
  const keyBaseCounts = new Map<string, number>();
  const keyOf = (c: StoredCombo): string => {
    const base = `${c.label}#${contentSignature(c.cards)}`;
    const n = keyBaseCounts.get(base) ?? 0;
    keyBaseCounts.set(base, n + 1);
    return n ? `${base}#${n}` : base;
  };

  const chip = (c: StoredCombo): ReactNode => {
    const summary = c.cards.map((x) => (x.main ? [modelNameOf(x.main.modelId), configTextOf(x.main.romram)].filter(Boolean).join(' ') : '对比产品')).join('、');
    return (
      <span
        key={keyOf(c)}
        style={{ height: 24, display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0 6px 0 2px', borderRadius: radius.pill, border: `1px solid ${color.hairline}`, background: color.canvas, fontSize: 12, color: color.body, whiteSpace: 'nowrap' }}
      >
        <button
          type="button"
          aria-label={`加入模板 ${c.label}`}
          title={`把模板加入当前选择（新增不替换）：${summary}`}
          className="lpl-pk-ghost"
          onClick={() => appendCombo(c)}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: '100%', padding: '0 2px 0 8px', border: 'none', borderRadius: radius.pill, background: 'transparent', font: 'inherit', fontSize: 12, color: color.body, cursor: 'pointer', whiteSpace: 'nowrap' }}
        >
          {c.cards[0]?.main && <BrandDot brand={brandOfModel(c.cards[0].main.modelId)} />}
          {c.label}
        </button>
        <button
          type="button"
          aria-label={`编辑模板 ${c.label}`}
          title="编辑"
          className="lpl-pk-ghost"
          onClick={() => setEditing(c)}
          style={{ display: 'inline-flex', alignItems: 'center', padding: 2, border: 'none', background: 'transparent', color: color.mute, cursor: 'pointer' }}
        >
          <EditOutlined aria-hidden style={{ fontSize: 10 }} />
        </button>
        <button
          type="button"
          aria-label={`把模板 ${c.label} 加入当前选择`}
          title="加入当前选择"
          className="lpl-pk-ghost"
          onClick={() => appendCombo(c)}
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
          isDupName={isDupName}
          onPatch={(next) => patchCombo(editing, next)}
          onDelete={() => removeCombo(editing)}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
