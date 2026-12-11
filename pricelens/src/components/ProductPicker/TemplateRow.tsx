// ============================================================
// 模板行（选品浮窗列表态最上方一行）：
// · 最多默认显示一行，基于真实槽宽与芯片宽度在「看似要超过一行」前即折叠并出现「展开 +N / 收起」；
// · 仅支持点击加入当前选择、点击删除（Popconfirm）、以及点击右侧「存为模板」保存当前产品组（含多组大模板）；
// · 不提供模板编辑入口（要调整时删除重存即可）。
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { App, Popconfirm, Popover, Tooltip } from 'antd';
import { DeleteOutlined, DownOutlined, SaveOutlined, UpOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import { color, font, radius, selectSoft, selectSoftInk } from '../../theme/tokens';
import BrandDot from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf } from '../ProductCascader/tree';
import { comboCountryAvailability, contentSignature, planAppend, readCombosOf, readCombosSnapshot, subscribeCombos, writeCombosOf, type StoredCombo } from './combos';
import { recordMainsChange } from './mainsUndo';
import { selectionValidFor, withCompares } from '../../state/mainSelection';
import { G } from './pickerGeometry';
import { POPOVER_Z, useTopEscClose } from './pickerBits';

export const TEMPLATE_CHIP_GAP = 6;
export const TEMPLATE_TOGGLE_RESERVE = 80;
export const TEMPLATE_ROW_SAFETY_PX = 8;
export const DEFAULT_TEMPLATE_TRACK_W = 340;
const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
const MAX_CHIP_W = 260;

/** 无真实 DOM 布局（如 jsdom）时按标签与徽标估算单个模板芯片宽度（px） */
export function estimateTemplateChipWidth(c: StoredCombo): number {
  let textW = 0;
  for (const ch of c.label) {
    textW += /[^\u0000-\u00ff]/.test(ch) ? 12 : 7;
  }
  const dotW = c.cards[0]?.main ? 11 : 0;
  const badgeW = c.cards.length > 1 ? 30 : 0;
  return Math.min(MAX_CHIP_W, Math.round(textW + dotW + badgeW + 38));
}

/** 计算单行折叠态下最多展示几个模板芯片（留出 safetyPx 缓冲与「展开 +N」空间） */
export function singleRowVisibleCount(
  chipWidths: readonly number[],
  trackW: number,
  gap: number = TEMPLATE_CHIP_GAP,
  toggleReserve: number = TEMPLATE_TOGGLE_RESERVE,
  safetyPx: number = TEMPLATE_ROW_SAFETY_PX,
): number {
  const n = chipWidths.length;
  if (n <= 1 || trackW <= 0) return n;
  const usable = Math.max(0, trackW - safetyPx);
  const totalW = chipWidths.reduce((sum, w) => sum + w, 0) + gap * (n - 1);
  if (totalW <= usable) return n;
  const budget = Math.max(0, usable - toggleReserve);
  let used = 0;
  let count = 0;
  for (const w of chipWidths) {
    const nextUsed = count === 0 ? w : used + gap + w;
    if (nextUsed > budget) break;
    used = nextUsed;
    count += 1;
  }
  return Math.max(1, Math.min(n - 1, count));
}

/** 在最新模板列表里找到目标模板：先按引用；列表被别处重写过再按「名字 + 完整内容」 */
function locate(list: StoredCombo[], target: StoredCombo): number {
  const byRef = list.findIndex((c) => c === target);
  if (byRef >= 0) return byRef;
  const sig = contentSignature(target.cards);
  return list.findIndex((c) => c.label === target.label && contentSignature(c.cards) === sig);
}

export default function TemplateRow({
  onSaveCurrent,
  mains,
  onChangeMains,
}: {
  onSaveCurrent?: () => void;
  mains?: MainProduct[];
  onChangeMains?: (next: MainProduct[]) => void;
} = {}) {
  const { state, actions } = useFilters();
  const { message } = App.useApp();
  const industry = state.industry;
  const currentMains = mains ?? state.mains;
  const applyMains = onChangeMains ?? actions.setMains;
  const rawCombos = useSyncExternalStore(subscribeCombos, () => readCombosSnapshot(industry));
  // 2026-12-10 方案 C：模板归属产业跨国共享，按当前国家可用度自动排序（有命中前置，0 命中沉底弱化）
  const comboEntries = useMemo(() => {
    const withAvail = rawCombos.map((c, idx) => ({
      combo: c,
      idx,
      avail: comboCountryAvailability(c, state.countryCode, industry),
    }));
    withAvail.sort((a, b) => {
      const aOk = a.avail.available > 0 ? 0 : 1;
      const bOk = b.avail.available > 0 ? 0 : 1;
      return aOk - bOk || a.idx - b.idx;
    });
    return withAvail;
  }, [rawCombos, state.countryCode, industry]);
  const combos = useMemo(() => comboEntries.map((e) => e.combo), [comboEntries]);
  const availByCombo = useMemo(() => new Map(comboEntries.map((e) => [e.combo, e.avail])), [comboEntries]);
  const [expanded, setExpanded] = useState(false);
  const [deleteTargetKey, setDeleteTargetKey] = useState<string | null>(null);
  const [rowWidth, setRowWidth] = useState<number>(0);
  const [visibleCount, setVisibleCount] = useState<number>(() =>
    singleRowVisibleCount(combos.map(estimateTemplateChipWidth), DEFAULT_TEMPLATE_TRACK_W),
  );
  const visibleCountRef = useRef(visibleCount);
  visibleCountRef.current = visibleCount;
  const rowWidthRef = useRef(rowWidth);
  rowWidthRef.current = rowWidth;

  const rowRef = useRef<HTMLDivElement | null>(null);
  const labelRef = useRef<HTMLSpanElement | null>(null);
  const saveBtnRef = useRef<HTMLButtonElement | null>(null);
  const probeRef = useRef<HTMLDivElement | null>(null);
  const toggleBtnRef = useRef<HTMLButtonElement | null>(null);
  const dropdownContentRef = useRef<HTMLDivElement | null>(null);

  useTopEscClose(expanded, () => setExpanded(false));
  useTopEscClose(deleteTargetKey != null, () => setDeleteTargetKey(null));

  const measure = useCallback(() => {
    const rowEl = rowRef.current;
    if (rowEl && rowEl.offsetWidth > 0 && rowEl.offsetWidth !== rowWidthRef.current) {
      rowWidthRef.current = rowEl.offsetWidth;
      setRowWidth(rowEl.offsetWidth);
    }
    if (combos.length === 0) {
      if (visibleCountRef.current !== 0) {
        visibleCountRef.current = 0;
        setVisibleCount(0);
      }
      return;
    }
    const probeEl = probeRef.current;
    const probeNodes = probeEl ? Array.from(probeEl.querySelectorAll<HTMLElement>('[data-probe-chip]')) : [];
    const probeWidths = probeNodes.map((node) => node.getBoundingClientRect().width);
    const hasDomLayout =
      !!rowEl
      && rowEl.clientWidth > 0
      && probeWidths.length === combos.length
      && probeWidths.every((w) => w > 0);

    const chipWidths = hasDomLayout ? probeWidths : combos.map(estimateTemplateChipWidth);
    const trackW = hasDomLayout
      ? Math.max(
          0,
          rowEl.clientWidth
            - 24
            - (labelRef.current?.offsetWidth ?? 24)
            - TEMPLATE_CHIP_GAP
            - (saveBtnRef.current ? saveBtnRef.current.offsetWidth + TEMPLATE_CHIP_GAP : 0),
        )
      : DEFAULT_TEMPLATE_TRACK_W;
    const next = singleRowVisibleCount(chipWidths, trackW);
    if (next !== visibleCountRef.current) {
      visibleCountRef.current = next;
      setVisibleCount(next);
    }
  }, [combos]);

  const hasSaveBtn = onSaveCurrent != null;
  useLayoutEffect(() => {
    measure();
  }, [measure, hasSaveBtn]);

  useEffect(() => {
    const rowEl = rowRef.current;
    const ro = typeof ResizeObserver === 'undefined' || !rowEl ? null : new ResizeObserver(() => measure());
    if (rowEl && ro) ro.observe(rowEl);
    let alive = true;
    document.fonts?.ready?.then(() => {
      if (alive) measure();
    }).catch(() => {});
    return () => {
      alive = false;
      ro?.disconnect();
    };
  }, [measure]);

  useEffect(() => {
    if (visibleCount >= combos.length && expanded) setExpanded(false);
  }, [visibleCount, combos.length, expanded]);

  /** chip 本体：按当前国家先适配规格与剔除缺席型号，再整卡追加 + 缺失对比合并进现有卡。 */
  const appendCombo = (c: StoredCombo): void => {
    const avail = availByCombo.get(c) ?? comboCountryAvailability(c, state.countryCode, state.industry);
    if (avail.available === 0 || avail.remappedCards.length === 0) {
      message.info('当前国家暂无该模板产品数据');
      return;
    }
    const adaptedCombo: StoredCombo = { ...c, cards: avail.remappedCards };
    const valid = (s: ProductSelection): boolean => selectionValidFor(s, state.countryCode, state.industry);
    const plan = planAppend(currentMains, adaptedCombo);
    let next = [...currentMains];
    let wrote = false;
    for (const card of plan.fresh) {
      if (card.main == null || !valid(card.main)) continue;
      next.push({ ...card, compares: card.compares.filter(valid) });
      wrote = true;
    }
    for (const m of plan.merges) {
      const existing = next.find((x) => x.id === m.cardId);
      if (!existing) continue;
      const adds = m.compares.filter(valid);
      if (!adds.length) continue;
      next = next.map((card) => (card.id === m.cardId ? withCompares(card, [...existing.compares, ...adds], state.countryCode) : card));
      wrote = true;
    }
    if (!wrote) {
      if (avail.available < avail.total) message.info('模板内有产品在当前国家没有数据，未加入');
      else message.info('模板内可用产品均已在当前选择中');
      return;
    }
    const skipped = Math.max(0, avail.total - avail.available);
    const tip = skipped > 0 ? `已加入模板「${c.label}」（跳过 ${skipped} 款当前国家无数据产品）` : `已加入模板「${c.label}」`;
    recordMainsChange(tip, currentMains, next, { countryCode: state.countryCode, industry: state.industry });
    if (skipped > 0) message.info(`已套用模板「${c.label}」，跳过 ${skipped} 款当前国家无数据产品`);
    applyMains(next);
  };

  const removeCombo = (target: StoredCombo, showFeedback = false): void => {
    const list = readCombosOf(industry);
    const idx = locate(list, target);
    if (idx >= 0) writeCombosOf(industry, list.filter((_, i) => i !== idx));
    setDeleteTargetKey(null);
    if (showFeedback) message.success(`已删除模板「${target.label}」`);
  };

  /** chip key：容器前缀 + 名字 + 完整内容（避免顶部行与展开浮窗冲突） */
  const keyBaseCounts = new Map<string, number>();
  const keyOf = (c: StoredCombo, prefix: 'bar' | 'dd'): string => {
    const base = `${prefix}:${c.label}#${contentSignature(c.cards)}`;
    const n = keyBaseCounts.get(base) ?? 0;
    keyBaseCounts.set(base, n + 1);
    return n ? `${base}#${n}` : base;
  };

  const shownCount = Math.min(combos.length, Math.max(0, visibleCount));
  const hasOverflow = combos.length > shownCount;
  const visibleCombos = hasOverflow ? combos.slice(0, shownCount) : combos;

  useEffect(() => {
    if (!hasOverflow && expanded) setExpanded(false);
  }, [hasOverflow, expanded]);

  // 外点收起下拉浮窗（触发按钮、浮窗本体及确认删框内点击不关）
  useEffect(() => {
    if (!expanded) return;
    const onDocMouseDown = (e: MouseEvent): void => {
      if (deleteTargetKey != null) return;
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      if (toggleBtnRef.current?.contains(t)) return;
      const popoverRoot = dropdownContentRef.current?.closest('.ant-popover');
      if (popoverRoot?.contains(t) || dropdownContentRef.current?.contains(t)) return;
      if (t.closest('.ant-popconfirm')) return;
      setExpanded(false);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [expanded, deleteTargetKey]);

  const chip = (c: StoredCombo, keyPrefix: 'bar' | 'dd' = 'bar', onAfterApply?: () => void): ReactNode => {
    const k = keyOf(c, keyPrefix);
    const layerZ = keyPrefix === 'dd' ? POPOVER_Z + 10 : POPOVER_Z;
    const avail = availByCombo.get(c) ?? comboCountryAvailability(c, state.countryCode, industry);
    const unavailable = avail.available === 0;
    const partial = avail.available > 0 && avail.available < avail.total;
    const summary = c.cards.map((x) => (x.main ? [modelNameOf(x.main.modelId), configTextOf(x.main.romram)].filter(Boolean).join(' ') : '对比产品')).join('、');
    const tipText = unavailable
      ? `「${c.label}」· 当前国家暂无该模板产品数据`
      : partial
        ? `「${c.label}」· 当前国家可用 ${avail.available}/${avail.total} 款（缺席款将自动跳过）：${summary}`
        : `「${c.label}」· 加入当前选择（${c.cards.length} 组）：${summary}`;
    return (
      <span
        key={k}
        data-testid="template-chip"
        data-unavailable={unavailable ? '1' : undefined}
        style={{ boxSizing: 'border-box', height: 24, display: 'inline-flex', alignItems: 'center', gap: 2, padding: '0 4px 0 2px', borderRadius: radius.pill, border: `1px solid ${color.hairline}`, background: unavailable ? color.canvasSoft : color.canvas, fontSize: 12, color: unavailable ? color.mute : color.body, opacity: unavailable ? 0.55 : 1, whiteSpace: 'nowrap', maxWidth: MAX_CHIP_W, flexShrink: 0 }}
      >
        <Tooltip title={tipText} mouseEnterDelay={0.5} zIndex={layerZ}>
          <button
            type="button"
            disabled={unavailable}
            aria-label={`加入模板 ${c.label}`}
            className={unavailable ? undefined : 'lpl-pk-ghost'}
            onClick={() => { if (unavailable) return; appendCombo(c); onAfterApply?.(); }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: '100%', padding: '0 4px 0 7px', border: 'none', borderRadius: radius.pill, background: 'transparent', font: 'inherit', fontSize: 12, color: unavailable ? color.mute : color.body, cursor: unavailable ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap', minWidth: 0, maxWidth: 216 }}
          >
            {c.cards[0]?.main && <BrandDot brand={brandOfModel(c.cards[0].main.modelId)} />}
            <span className="lpl-ellipsis" style={{ minWidth: 0 }}>{c.label}</span>
            {c.cards.length > 1 && (
              <span
                data-testid="template-chip-count"
                className="tnum"
                style={{ ...NUM, fontSize: 10, lineHeight: '14px', fontWeight: 600, padding: '0 4px', borderRadius: 4, background: selectSoft, color: selectSoftInk, flexShrink: 0 }}
              >
                {c.cards.length}组
              </span>
            )}
          </button>
        </Tooltip>
        <Popconfirm
          zIndex={layerZ}
          open={deleteTargetKey === k}
          onOpenChange={(open) => setDeleteTargetKey(open ? k : null)}
          title={`删除模板「${c.label}」？`}
          okText="删除"
          cancelText="取消"
          okButtonProps={{ danger: true, size: 'small' }}
          cancelButtonProps={{ size: 'small' }}
          onConfirm={() => removeCombo(c, true)}
        >
          <button
            type="button"
            data-testid="template-chip-delete"
            aria-label={`删除模板 ${c.label}`}
            title="删除模板"
            className="lpl-pk-ghost lpl-pk-del"
            onClick={(e) => e.stopPropagation()}
            style={{ display: 'inline-flex', alignItems: 'center', padding: 3, border: 'none', borderLeft: `1px solid ${color.hairline}`, background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0 }}
          >
            <DeleteOutlined aria-hidden style={{ fontSize: 10 }} />
          </button>
        </Popconfirm>
      </span>
    );
  };

  return (
    <Popover
      trigger={[]}
      open={hasOverflow && expanded}
      placement="bottomLeft"
      zIndex={POPOVER_Z}
      arrow={false}
      getPopupContainer={() => document.body}
      styles={{ body: { padding: 10, width: rowWidth > 0 ? rowWidth : 520, maxWidth: 'calc(100vw - 48px)', boxSizing: 'border-box' } }}
      content={(
        <div ref={dropdownContentRef} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: color.mute }}>
            <span>全部模板（<span className="tnum" style={NUM}>{combos.length}</span>）</span>
            <span>点击加入 · 点图标删除</span>
          </div>
          <div
            data-testid="template-dropdown"
            className="lpl-tier-scroll"
            style={{ maxHeight: 220, overflowY: 'auto', display: 'flex', flexWrap: 'wrap', gap: TEMPLATE_CHIP_GAP, alignItems: 'center' }}
          >
            {combos.map((c) => chip(c, 'dd', () => setExpanded(false)))}
          </div>
        </div>
      )}
    >
      <div
        ref={rowRef}
        data-testid="template-row"
        style={{ position: 'relative', boxSizing: 'border-box', height: combos.length === 0 ? 34 : 38, display: 'flex', alignItems: 'center', gap: TEMPLATE_CHIP_GAP, padding: combos.length === 0 ? '4px 10px 4px 14px' : '0 10px 0 14px', border: `1px solid ${color.hairline}`, borderRadius: G.cardRadius, background: color.canvas }}
      >
        {/* 离屏镜像量测全部芯片单行宽（无交互角色 / 无 data-testid），不随展开收起产生尺寸回环 */}
        {combos.length > 0 && (
          <div aria-hidden="true" style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', visibility: 'hidden' }}>
            <div ref={probeRef} style={{ display: 'inline-flex', alignItems: 'center', gap: TEMPLATE_CHIP_GAP, whiteSpace: 'nowrap' }}>
              {combos.map((c, idx) => (
                <span
                  key={idx}
                  data-probe-chip
                  style={{ boxSizing: 'border-box', height: 24, display: 'inline-flex', alignItems: 'center', gap: 2, padding: '0 4px 0 2px', borderRadius: radius.pill, border: '1px solid transparent', fontSize: 12, whiteSpace: 'nowrap', maxWidth: MAX_CHIP_W }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: '100%', padding: '0 4px 0 7px', minWidth: 0, maxWidth: 216 }}>
                    {c.cards[0]?.main && <span style={{ width: 6, height: 6, flexShrink: 0 }} />}
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.label}</span>
                    {c.cards.length > 1 && (
                      <span className="tnum" style={{ ...NUM, fontSize: 10, lineHeight: '14px', fontWeight: 600, padding: '0 4px', flexShrink: 0 }}>
                        {c.cards.length}组
                      </span>
                    )}
                  </span>
                  <span style={{ width: 17, padding: 3, borderLeft: '1px solid transparent', boxSizing: 'border-box', flexShrink: 0 }} />
                </span>
              ))}
            </div>
          </div>
        )}

        <span ref={labelRef} style={{ fontSize: 12, lineHeight: '24px', color: color.mute, flexShrink: 0 }}>模板</span>
        <div
          style={{
            flex: '1 1 0',
            minWidth: 0,
            height: 24,
            display: 'flex',
            alignItems: 'center',
            gap: TEMPLATE_CHIP_GAP,
            flexWrap: 'nowrap',
            overflow: 'hidden',
          }}
        >
          {combos.length === 0 && <span style={{ fontSize: 12, lineHeight: '24px', color: color.mute }}>暂无</span>}
          {visibleCombos.map((c) => chip(c, 'bar'))}
        </div>
        {(hasOverflow || onSaveCurrent) && (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: TEMPLATE_CHIP_GAP, flexShrink: 0 }}>
            {hasOverflow && (
              <button
                ref={toggleBtnRef}
                type="button"
                data-testid="template-row-toggle"
                aria-expanded={expanded}
                className="lpl-pk-ghost"
                onClick={() => setExpanded((v) => !v)}
                style={{ height: 24, display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0 8px', borderRadius: radius.pill, border: `1px solid ${expanded ? selectSoftInk : color.hairline}`, background: expanded ? selectSoft : color.canvasSoft, font: 'inherit', fontSize: 11, fontWeight: 500, color: expanded ? selectSoftInk : color.body, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                {expanded ? (
                  <>收起 <UpOutlined aria-hidden style={{ fontSize: 9 }} /></>
                ) : (
                  <>展开 <span className="tnum" style={NUM}>+{combos.length - shownCount}</span> <DownOutlined aria-hidden style={{ fontSize: 9 }} /></>
                )}
              </button>
            )}
            {onSaveCurrent && (
              <button
                ref={saveBtnRef}
                type="button"
                data-testid="template-save-current"
                aria-label="将当前全部产品组存为模板"
                title="将当前全部产品组存为模板（弹窗内可按需勾选）"
                className="lpl-pk-ghost lpl-pk-add"
                onClick={() => { setExpanded(false); onSaveCurrent(); }}
                style={{ height: 24, display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0 9px', borderRadius: radius.pill, border: '1px solid rgba(0, 112, 243, 0.25)', background: '#f3f8ff', font: 'inherit', fontSize: 11, fontWeight: 600, color: selectSoftInk, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                <SaveOutlined aria-hidden style={{ fontSize: 11 }} /> 全部存为模板
              </button>
            )}
          </div>
        )}
      </div>
    </Popover>
  );
}
