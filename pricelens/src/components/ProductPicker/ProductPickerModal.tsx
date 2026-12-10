// ============================================================
// 「产业与产品」选品浮窗（2026-12-01 按 Figma 方案 A v3 重做，设计交付包
// ~/lpl-sandbox/figma-return-20261201/handoff/）：
// · 浮窗宽：列表态 = 顶栏内容的宽（2026-12-04 Eason：「整个产品筛选器宽度可以收缩，使其能刚好能容纳顶部
//   筛选空间即可」——面板 width: max-content，列表区不参与撑宽，布局后按实测宽再钳一次横向落位）；
//   编辑态 = max(744, 四列内容宽 + 32)（pickerGeometry G.panelW；2026-12-01 晚由 800 收窄）。
//   锚在触发器下方 +4、无遮罩、点外面关闭；圆角 12、L5 阴影、左右内边距 16
// · 两态：列表态（产品组卡全宽、全量纵向滚动——2026-12-04 Eason 删掉顶行翻页器与「每页 3 组」，
//   列表上下滑动，右侧是与分图横向滑动块同款的纵向滑动块）⇄ 编辑态（五条定高横带：
//   顶行 48 / 编辑对象 40 / 工具行 44 / 内容区 H / 间距 8 / 底栏 52；来源说明行 2026-12-01 晚按 Eason 删除）
// · 按档位（TierBoard）与按产品（ProductCascade）渲染在同一个内容区容器里，内容区顶边恒为
//   面板顶 + 84（编辑对象 40 + 工具行 44；pickerGeometry CONTENT_TOP），切模式、搜索、勾选都不移动任何横带；
//   推荐浮框（RecommendPopover）是面板级浮层
// · 编辑草稿 = { main, comps, src }（recommend.ts）；应用时经 cardFromDraft 写回产品卡
//   （换主品走 withMain、对比区走 withCompares、价格项登记 tier——被移除的矩阵项自动进 excluded）
// · 撤销：MainsUndoBar（8 秒 / ⌘Z，一级）；删除组 / 删除行不再二次确认
// 已删（按设计）：按档位推荐框与跟随动效（useTierFrames / gsapChunk / tierMotion）、底栏分裂按钮
//   「选最近 N 个品牌」、44px 竖排「添加产品组」轨道、组级来源标签
//   （模板 chip 行 2026-12-01 深夜第四轮回到列表态面板顶部，见 GroupCardList 的 <TemplateRow />；「存为模板」在组卡「耳」上）
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { App, Checkbox, ConfigProvider, Input, Modal, Segmented, Select, Tooltip } from 'antd';
import { CloseOutlined, LeftOutlined, PlusOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import { useConfigVersion } from '../../state/benchmark';
import { INDUSTRY_LABELS, INDUSTRY_ORDER, industriesOfCountry } from '../../dataModel/scope';
import { currentPricesByGroup } from '../../dataModel/tierPrice';
import type { Industry } from '../../dataModel/types';
import type { ColumnsLayout, MainProduct, PickerMode, ProductSelection } from '../../state/filtersTypes';
import BrandDot, { brandLabelOf, modelNameWithoutBrand } from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf, ownBrand } from '../ProductCascader/tree';
import { filterBarTheme } from '../FilterBar';
import { PANEL_Z, captureFocusRestore, innerLayerOpen, panelBoxOf, useTreeData } from './pickerBits';
import { PANEL_EXIT_MS, prefersReducedMotion } from '../../theme/motion';
import { color, font, radius, selectAccent, selectSoft, selectSoftInk, shadow } from '../../theme/tokens';
import { TEMPLATE_CAP, comboSignature, defaultTemplateName, readCombosOf, readCombosSnapshot, writeCombosOf, type StoredCombo } from './combos';
import MultiTrail, { type MultiComps } from './MultiTrail';
import { canEditConfig } from '../../access/role';
import { groupsFromBenchmark } from '../../state/benchmark';
import { columnsOf } from '../../chart/PriceTrend/columnsModel';
import { selKey, selectionValidFor, tidyMains } from '../../state/mainSelection';
import { useSlotUi } from './slotUi';
import usePageViewState from '../../state/usePageViewState';
import { clearMainsUndo, recordMainsChange } from './mainsUndo';
import { getMainsUndo, mainsSignatureOf, undoMains } from './mainsUndoStore';
import GroupCardList, { listCardsOf } from './GroupCardList';
import FreePickerPanel, { type FreeTargetDisplay } from './FreePickerPanel';
import {
  freeSelectionsFromMains,
  mainsFromFreeSelections,
  readFreeModeSnapshot,
  readGroupModeSnapshot,
  saveFreeModeSnapshot,
  saveGroupModeSnapshot,
} from './freeSelection';
import DisplayBasisSwitch, { displayBasisOf, type DisplayBasis } from './DisplayBasisSwitch';
import { cascadeFrameOf } from './ProductCascade';
import TierBoardView, { COMP_PAGE_SIZE } from './TierBoardView';
import { tierColumnBrands } from './tierBoard';
import ProductCascade, { tierFilterOptions } from './ProductCascade';
import RecommendPopover from './RecommendPopover';
import { G, contentHeightOf } from './pickerGeometry';
import {
  PRICE_REC_N,
  TIER_PRICE_TOLERANCE,
  applyRecsToDraft,
  cardFromDraft,
  draftCount,
  draftOfCard,
  emptyDraft,
  matrixKeysOf,
  priceMatches,
  promoteDraftMain,
  recsFor,
  swapDraftConfig,
  toggleDraftComp,
  toggleDraftProduct,
  withDraftMain,
  type Draft,
  type Recs,
} from './recommend';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
type Mode = 'tier' | 'product';
/** 列表态面板最小宽：顶栏放不下（极窄视口）时的兜底——中段裁切、关闭按钮始终可见 */
const LIST_MIN_W = 320;

/** 事件目标是否落在文本输入控件里（⌘Z / Ctrl+Z 在这些控件里是「撤销打字」，不归选品撤销） */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  // 浏览器里 contenteditable 子树内的元素 isContentEditable 均为 true；closest 一句兜住不支持的宿主（jsdom）
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return target.closest('input, textarea, select, [contenteditable="true"]') != null;
}

// ---------------- 外壳：定位 / 关闭 / 焦点 ----------------

export default function ProductPickerFlyout({
  open,
  onOpenChange,
  children,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  children: ReactNode;
}) {
  const { fullTree: flyTree } = useTreeData();
  const { state: filterState } = useFilters();
  const { mergeView } = useSlotUi();
  /** 特殊编辑状态（Eason 2026-12-01 深夜 57④）：按品牌分列时，整块浮窗带一圈淡蓝描边（合并开着时图是一张合并图，不算） */
  const splitBasis = filterState.viewMode === 'columns' && !mergeView ? filterState.columns.groupBy : undefined;
  /** 编辑态面板宽 = 最小宽 744 vs 四列内容宽（2026-12-01 深夜 Eason：下拉窗口各栏宽度自适应，不要显示不下） */
  const panelW = useMemo(() => Math.max(G.panelW, cascadeFrameOf(flyTree, filterState.currency).total + 2 * G.panelPadX), [flyTree, filterState.currency]);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  /** 面板当前是列表态还是编辑态放在外壳：两态定宽规则不同（列表态随顶栏内容收缩，自由选品/编辑态用宽栏），落位要知道现在是哪一态 */
  const [view, setView] = useState<'list' | 'ws'>('list');
  const [pickerMode, setPickerMode] = useState<PickerMode>(() => filterState.pickerMode ?? 'group');
  const [pos, setPos] = useState<{ left: number; top: number; maxH: number; contentH: number; width?: number } | null>(null);
  const didFocusRef = useRef(false);
  // 退场动画：open 变假先挂 .lpl-fade-out 播 140ms 淡出再卸载；减少动态效果时瞬时
  const [renderState, setRenderState] = useState<'closed' | 'open' | 'closing'>('closed');
  useEffect(() => {
    if (open) {
      setPickerMode(filterState.pickerMode ?? 'group');
      setRenderState('open');
      return;
    }
    setRenderState((s) => (s === 'open' ? 'closing' : s));
  }, [open, filterState.pickerMode]);
  useEffect(() => {
    if (renderState !== 'closing') return;
    const t = window.setTimeout(() => setRenderState('closed'), prefersReducedMotion() ? 0 : PANEL_EXIT_MS);
    return () => window.clearTimeout(t);
  }, [renderState]);
  useEffect(() => {
    if (renderState !== 'closed') return;
    setHost(null);
    setPos(null);
    setView('list');
    didFocusRef.current = false;
  }, [renderState]);

  // 列表态面板宽 = 顶栏内容的 max-content 宽，落位（panelBoxOf）那一刻还量不到——布局完成后按实测宽
  // 再钳一次横向位置（layout effect 里完成，绘制前生效，不闪）；列表 ⇄ 编辑切换、顶栏内容变化带来的
  // 宽度变化由 ResizeObserver 再触发同一件事。jsdom 量不到宽（offsetWidth = 0）时跳过。
  // 写法上两条纪律（2026-12-04 真机踩坑：进编辑态整页崩 React #185「更新深度超限」，jsdom 量不到宽测不出）：
  //  ① 不在这里用函数式 setPos——React 重放队列里的更新时，函数式更新每次产出新对象，「更新 → 提交 →
  //     再钳 → 更新」成环；② 自校 effect 不把 pos 放进依赖、每次提交后跑，拿 ref 里的最新位置比对，
  //     只有真的变了才派发一次。
  const posRef = useRef(pos);
  posRef.current = pos;
  const reclamp = useCallback((): void => {
    const el = panelRef.current;
    const rect = anchorRef.current?.getBoundingClientRect();
    const p = posRef.current;
    if (!el || !rect || !p) return;
    const width = el.offsetWidth;
    if (!width) return;
    const box = panelBoxOf(rect.left, rect.bottom, window.innerWidth, window.innerHeight, width);
    if (p.width === width && p.left === box.left) return;
    setPos({ ...p, left: box.left, width });
  }, []);
  useLayoutEffect(() => {
    if (renderState === 'open') reclamp();
  });
  useEffect(() => {
    if (renderState !== 'open' || typeof ResizeObserver === 'undefined') return;
    const el = panelRef.current;
    if (!el) return;
    const ro = new ResizeObserver(reclamp);
    ro.observe(el);
    return () => ro.disconnect();
  }, [renderState, reclamp]);

  // 落位：触发器左下 + 4，不纵向翻转；只横向钳制在视口 24 内。内容区高按视口算一次（打开 / resize）
  useEffect(() => {
    if (!open) return;
    const measure = (ev?: Event): void => {
      // 面板是 fixed 定位：面板内部的滚动（列表、级联列、面板自身）不改变触发器位置，不必重定位——
      // 否则滚一帧就重算一次落位、整棵面板跟着重渲染（2026-12-04 审计修复 D-40）
      const target = ev?.target;
      if (target instanceof Node && panelRef.current?.contains(target)) return;
      setHost(document.body);
      const rect = anchorRef.current?.getBoundingClientRect();
      if (!rect) return;
      const box = panelBoxOf(rect.left, rect.bottom, window.innerWidth, window.innerHeight, panelW);
      setPos({ ...box, contentH: contentHeightOf(box.top, window.innerHeight) });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { capture: true, passive: true });
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, { capture: true });
    };
  }, [open, panelW]);

  // 焦点归还：关闭时把焦点还回触发器
  useEffect(() => {
    if (!open) return;
    const restore = captureFocusRestore();
    return () => restore();
  }, [open]);
  useEffect(() => {
    if (!open || !pos || didFocusRef.current) return;
    didFocusRef.current = true;
    panelRef.current?.focus();
  }, [open, pos]);

  // 外点应用并关闭：锚点、本浮层、嵌套弹层内的点击不关；点外部空白区等同点击「应用」
  const commitAndCloseRef = useRef<(() => void) | null>(null);
  const discardAndCloseRef = useRef<(() => void) | null>(null);
  const commitOnlyRef = useRef<(() => void) | null>(null);
  const closeReasonRef = useRef<'commit' | 'discard' | null>(null);
  const prevOpenRef = useRef(open);
  useEffect(() => {
    if (open) {
      closeReasonRef.current = null;
    } else if (prevOpenRef.current && closeReasonRef.current == null) {
      commitOnlyRef.current?.();
    }
    prevOpenRef.current = open;
  }, [open]);

  const handleCommitClose = useCallback((): void => {
    closeReasonRef.current = 'commit';
    onOpenChange(false);
  }, [onOpenChange]);
  const handleDiscardClose = useCallback((): void => {
    closeReasonRef.current = 'discard';
    onOpenChange(false);
  }, [onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent): void => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      if (anchorRef.current?.contains(t)) return;
      if (t.closest('[data-lpl-picker-panel]')) return;
      if (t.closest('.ant-popover, .ant-select-dropdown, .ant-dropdown, .ant-modal, .ant-modal-mask, .ant-message')) return;
      if (commitAndCloseRef.current) commitAndCloseRef.current();
      else handleCommitClose();
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open, handleCommitClose]);

  // Esc 关闭（内层弹层 / 编辑态先处理，列表态 Esc 放弃未应用改动并关闭）；⌘Z / Ctrl+Z 撤销上一步选品写入
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        if (innerLayerOpen()) return;
        if (discardAndCloseRef.current) discardAndCloseRef.current();
        else handleDiscardClose();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
        // 焦点在搜索框 / 模板名这类文本输入控件里：⌘Z 是撤销打字，归输入框，不抢（2026-12-04 审计 D-30）
        if (isTextEntryTarget(e.target)) return;
        if (!getMainsUndo()) return;
        e.preventDefault();
        // 撤销条自带写回；这里只触发一次点击语义（MainsUndoBar 监听同一入口）。
        // 条目是否仍有效（8 秒内、期间没被别处改过）由 undoMains 判定，见 PickerPanel
        undoRef.current?.();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, handleDiscardClose]);
  const undoRef = useRef<(() => void) | null>(null);

  return (
    <>
      <span ref={anchorRef} style={{ display: 'inline-flex', flex: 1, minWidth: 0 }}>
        {children}
      </span>
      {renderState !== 'closed' && host && createPortal(
        <div
          ref={panelRef}
          data-lpl-picker-panel
          className={renderState === 'closing' ? 'lpl-fade-out' : 'lpl-fade-in'}
          id="product-picker-dropdown"
          role="dialog"
          aria-label="产业与产品"
          data-testid="product-picker-dropdown"
          data-split-basis={splitBasis}
          tabIndex={-1}
          style={{
            position: 'fixed',
            left: pos?.left,
            top: pos?.top,
            // 列表态（对标组）：宽 = 内容自适应（max-content），上限 760px / 100vw − 48；编辑态 / 自由选品：max(panelW, 四列内容宽 + 32)
            width: view === 'list' && pickerMode !== 'free' ? 'max-content' : `min(${panelW}px, calc(100vw - 48px))`,
            maxWidth: view === 'list' && pickerMode !== 'free' ? 'min(760px, calc(100vw - 48px))' : 'calc(100vw - 48px)',
            minWidth: view === 'list' && pickerMode !== 'free' ? `min(${LIST_MIN_W}px, calc(100vw - 48px))` : undefined,
            maxHeight: pos?.maxH,
            overflowY: 'auto',
            overflowX: 'hidden',
            zIndex: PANEL_Z,
            background: color.canvas,
            borderRadius: radius.modal,
            border: splitBasis ? '1px solid rgba(0, 112, 243, 0.45)' : `1px solid ${color.hairline}`,
            boxShadow: splitBasis ? `0 0 0 3px rgba(0, 112, 243, 0.14), ${shadow.l5}` : shadow.l5,
            boxSizing: 'border-box',
            transformOrigin: 'top left',
          }}
        >
          <PickerPanel
            open={open}
            contentH={pos?.contentH ?? G.contentH}
            onClose={handleDiscardClose}
            onCommitClose={handleCommitClose}
            undoRef={undoRef}
            commitAndCloseRef={commitAndCloseRef}
            discardAndCloseRef={discardAndCloseRef}
            commitOnlyRef={commitOnlyRef}
            view={view}
            onViewChange={setView}
            pickerMode={pickerMode}
            onPickerModeChange={setPickerMode}
          />
        </div>,
        host,
      )}
    </>
  );
}

// ---------------- 「存为模板」名称与多组勾选弹窗（卸载式） ----------------

interface SaveDialogState {
  value: string;
  allCards: MainProduct[];
  selectedIds: string[];
  nameDirty: boolean;
  pickerMode?: PickerMode;
}

function SaveTemplateDialog({
  dialog,
  combos,
  currency,
  onChangeValue,
  onToggleGroup,
  onSelectAllGroups,
  onOnlyFirstGroup,
  onOk,
  onCancel,
}: {
  dialog: SaveDialogState | null;
  combos: StoredCombo[];
  currency: 'usd' | 'local';
  onChangeValue: (v: string) => void;
  onToggleGroup: (id: string, checked: boolean) => void;
  onSelectAllGroups: () => void;
  onOnlyFirstGroup: () => void;
  onOk: () => void;
  onCancel: () => void;
}) {
  if (dialog == null) return null;
  const selectedIdSet = new Set(dialog.selectedIds);
  const selectedCards = dialog.allCards.filter((c) => selectedIdSet.has(c.id));
  const name = dialog.value.trim();
  const sig = selectedCards.length ? comboSignature(selectedCards) : '';
  const existing = sig ? combos.find((x) => comboSignature(x.cards) === sig) : undefined;
  const updating = existing != null;
  // 新存且已存满：保存会替换最旧的一条（列表最后一条，新模板排在前）——打开弹窗时说明白（D-29）
  const evictLabel = !existing && combos.length >= TEMPLATE_CAP ? combos[combos.length - 1].label : undefined;
  // 同一产业内模板名唯一（D-27）：名字已被「别的模板」占用才算重名——更新已有模板时原名不算
  const dup = name !== '' && combos.some((c) => c.label === name && (!sig || comboSignature(c.cards) !== sig));
  const canSubmit = name !== '' && !dup && selectedCards.length > 0;
  return (
    <Modal
      open
      title={updating ? '更新模板' : '存为模板'}
      okText="保存"
      cancelText="取消"
      zIndex={1600}
      width={460}
      okButtonProps={{ disabled: !canSubmit }}
      onOk={canSubmit ? onOk : undefined}
      onCancel={onCancel}
    >
      {evictLabel != null && (
        <div
          role="alert"
          style={{ fontSize: 12, color: color.warningInk, background: color.warningSoft, borderRadius: radius.control, padding: '4px 8px', marginBottom: 10 }}
        >
          模板已满，保存将替换最旧的「{evictLabel}」
        </div>
      )}
      <div style={{ fontSize: 12, color: color.mute, marginBottom: 8 }}>
        {dialog.pickerMode === 'free'
          ? selectedCards.length === 0
            ? '请至少勾选 1 款产品'
            : `将保存所选 ${selectedCards.length} 款产品为自由选品模板`
          : selectedCards.length === 0
            ? '请至少勾选 1 个产品组'
            : selectedCards.length > 1
              ? `将保存所选 ${selectedCards.length} 组产品对为大模板`
              : selectedCards[0]?.main
                ? `将保存该组：${[modelNameOf(selectedCards[0].main.modelId), configTextOf(selectedCards[0].main.romram)].filter(Boolean).join(' ')}`
                : '将保存该组'}
      </div>
      <Input
        value={dialog.value}
        placeholder="模板名称"
        maxLength={40}
        autoFocus
        status={dup ? 'error' : undefined}
        onChange={(e) => onChangeValue(e.target.value)}
        onPressEnter={() => { if (canSubmit) onOk(); }}
      />
      {dup && (
        <div role="alert" style={{ fontSize: 12, color: color.error, marginTop: 6 }}>
          已有同名模板「{name}」，请换个名称
        </div>
      )}
      {dialog.allCards.length > 1 && (
        <div data-testid="save-template-group-list" style={{ marginTop: 12, border: `1px solid ${color.hairline}`, borderRadius: radius.card, background: color.canvasSoft, padding: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, padding: '0 2px' }}>
            <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute }}>
              {dialog.pickerMode === 'free'
                ? `包含产品（已选 ${selectedCards.length} / ${dialog.allCards.length} 款）`
                : `包含产品组（已选 ${selectedCards.length} / ${dialog.allCards.length} 组）`}
            </span>
            <span style={{ display: 'inline-flex', gap: 8 }}>
              {selectedCards.length < dialog.allCards.length && (
                <button
                  type="button"
                  data-testid="save-template-select-all"
                  onClick={onSelectAllGroups}
                  style={{ border: 'none', background: 'transparent', padding: 0, font: 'inherit', fontSize: 11, color: selectSoftInk, cursor: 'pointer' }}
                >
                  全选
                </button>
              )}
              {selectedCards.length > 1 && (
                <button
                  type="button"
                  data-testid="save-template-only-first"
                  onClick={onOnlyFirstGroup}
                  style={{ border: 'none', background: 'transparent', padding: 0, font: 'inherit', fontSize: 11, color: color.mute, cursor: 'pointer' }}
                >
                  仅留首组
                </button>
              )}
            </span>
          </div>
          <div className="lpl-card-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 200, overflowY: 'auto' }}>
            {dialog.allCards.map((card, i) => {
              const checked = selectedIdSet.has(card.id);
              const mainBrand = card.main ? brandOfModel(card.main.modelId) : null;
              const title = card.main ? modelNameWithoutBrand(mainBrand!, modelNameOf(card.main.modelId)) : `产品组 ${i + 1}`;
              const cfg = card.main ? configTextOf(card.main.romram) : '';
              return (
                <label
                  key={card.id}
                  data-testid="save-template-group-item"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '5px 8px',
                    borderRadius: radius.control,
                    border: `1px solid ${checked ? 'rgba(0, 112, 243, 0.25)' : color.hairline}`,
                    background: checked ? '#f3f8ff' : color.canvas,
                    cursor: 'pointer',
                    fontSize: 12,
                  }}
                >
                  <Checkbox
                    checked={checked}
                    aria-label={`选择产品组 ${card.main ? modelNameOf(card.main.modelId) : i + 1}`}
                    onChange={(e) => onToggleGroup(card.id, e.target.checked)}
                  />
                  {mainBrand && <BrandDot brand={mainBrand} />}
                  <span style={{ fontWeight: 600, color: color.ink, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {mainBrand ? `${brandLabelOf(mainBrand)} ` : ''}{title}
                  </span>
                  {cfg && <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.body, flexShrink: 0 }}>{cfg}</span>}
                  <span className="tnum" style={{ ...NUM, marginLeft: 'auto', fontSize: 11, color: color.mute, flexShrink: 0 }}>
                    {card.compares.length > 0 ? `+${card.compares.length} 竞品` : '无对比'}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      )}
      <span style={{ display: 'none' }}>{currency}</span>
    </Modal>
  );
}

// ---------------- 面板 ----------------

/** 翻页器（工具行右槽：竞品品牌翻页；含跨页价格相近提示圆点） */
function Pager({ label, onPrev, onNext, prevDot, nextDot, ariaPrefix }: { label: string; onPrev?: () => void; onNext?: () => void; prevDot?: boolean; nextDot?: boolean; ariaPrefix: string }) {
  const btn = (dir: 'prev' | 'next', handler?: () => void, hasDot?: boolean): ReactNode => (
    <button
      type="button"
      aria-label={`${ariaPrefix}${dir === 'prev' ? '上一页' : '下一页'}`}
      title={hasDot ? '该侧还有价格相近竞品品牌' : undefined}
      disabled={!handler}
      onClick={handler}
      className="lpl-pk-ghost"
      style={{ position: 'relative', width: 28, height: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvas, color: handler ? color.body : color.hairlineStrong, cursor: handler ? 'pointer' : 'not-allowed', padding: 0 }}
    >
      {dir === 'prev' ? <LeftOutlined aria-hidden style={{ fontSize: 11 }} /> : <RightOutlined aria-hidden style={{ fontSize: 11 }} />}
      {hasDot && handler && (
        <span aria-hidden style={{ position: 'absolute', top: 3, right: 3, width: 5, height: 5, borderRadius: 999, background: color.warning }} />
      )}
    </button>
  );
  return (
    <span data-testid="pager" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <span className="tnum" style={{ ...NUM, fontSize: 12, color: color.body, marginRight: 4, whiteSpace: 'nowrap' }}>{label}</span>
      {btn('prev', onPrev, prevDot)}
      {btn('next', onNext, nextDot)}
    </span>
  );
}

/** 编辑对象行的草稿 chip：显式标「主」+ vs + 对比项（点对比项可切为主品） */
function DraftChips({ draft, onRemove, onPromote }: { draft: Draft; onRemove: (sel: ProductSelection) => void; onPromote?: (sel: ProductSelection) => void }) {
  const main = draft.main;
  const comps = draft.comps;
  if (!main && comps.length === 0) return <span style={{ fontSize: 12, color: color.mute }}>尚未选择 · 先选 1 个主关注品</span>;
  const MAX_COMPS = 2;
  const chipNode = (s: ProductSelection, isMainChip: boolean) => {
    const brand = brandOfModel(s.modelId);
    const spec = configTextOf(s.romram);
    const fullTitle = `${brandLabelOf(brand)} ${modelNameWithoutBrand(brand, modelNameOf(s.modelId))} ${spec}`;
    return (
      <span
        key={selKey(s)}
        data-testid="draft-chip"
        data-main={isMainChip ? 'true' : undefined}
        style={{
          height: 22,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          padding: '0 2px 0 6px',
          borderRadius: 999,
          background: isMainChip ? '#f3f8ff' : color.canvasSoft2,
          boxShadow: isMainChip ? 'inset 0 0 0 1px rgba(0,112,243,.35)' : 'none',
          minWidth: 0,
          flex: '0 1 auto',
          maxWidth: isMainChip ? 360 : 280,
        }}
      >
        {isMainChip && (
          <span
            data-testid="draft-chip-main-tag"
            style={{ fontSize: 10, fontWeight: 700, lineHeight: '15px', padding: '0 4px', borderRadius: 4, background: selectSoftInk, color: color.onPrimary, flexShrink: 0 }}
          >
            主
          </span>
        )}
        <BrandDot brand={brand} size={6} />
        {!isMainChip && onPromote ? (
          <button
            type="button"
            data-testid="draft-chip-promote"
            title={`${fullTitle} · 点击设为主关注品`}
            onClick={() => onPromote(s)}
            className="lpl-ellipsis"
            style={{ font: 'inherit', fontSize: 11, color: color.ink, border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', minWidth: 0, textAlign: 'left' }}
          >
            {modelNameWithoutBrand(brand, modelNameOf(s.modelId))}
          </button>
        ) : (
          <span title={fullTitle} className="lpl-ellipsis" style={{ fontSize: 11, color: color.ink }}>
            {modelNameWithoutBrand(brand, modelNameOf(s.modelId))}
          </span>
        )}
        {spec && (
          <span
            data-testid="draft-chip-config"
            className="tnum"
            style={{ ...NUM, fontSize: 10.5, color: isMainChip ? selectSoftInk : color.mute, flexShrink: 0, whiteSpace: 'nowrap' }}
          >
            {spec}
          </span>
        )}
        <button
          type="button"
          aria-label={`从草稿移除 ${modelNameOf(s.modelId)}`}
          className="lpl-pk-ghost"
          onClick={(e) => {
            e.stopPropagation();
            onRemove(s);
          }}
          style={{ width: 16, height: 16, flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: 999, color: color.mute, cursor: 'pointer', border: 'none', background: 'transparent', padding: 0 }}
        >
          <CloseOutlined aria-hidden style={{ fontSize: 9 }} />
        </button>
      </span>
    );
  };
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, flex: 1, overflow: 'hidden' }}>
      {main && chipNode(main, true)}
      {main && comps.length > 0 && (
        <span style={{ fontSize: 11, color: color.mute, padding: '0 2px', flexShrink: 0 }}>vs</span>
      )}
      {comps.slice(0, MAX_COMPS).map((s) => chipNode(s, false))}
      {comps.length > MAX_COMPS && <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute, flex: 'none' }}>+{comps.length - MAX_COMPS}</span>}
    </span>
  );
}

const FOOTER_BTN: React.CSSProperties = { height: 28, padding: '0 12px', border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvas, color: color.ink, font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap' };
const FOOTER_PRIMARY: React.CSSProperties = { ...FOOTER_BTN, border: `1px solid ${color.ink}`, background: color.ink, color: color.onPrimary, fontWeight: 600 };

export function PickerPanel({
  open = true,
  contentH,
  onClose,
  onCommitClose,
  undoRef,
  commitAndCloseRef,
  discardAndCloseRef,
  commitOnlyRef,
  view,
  onViewChange,
  pickerMode: pickerModeProp,
  onPickerModeChange,
}: {
  open?: boolean;
  contentH: number;
  onClose: () => void;
  onCommitClose?: () => void;
  undoRef: React.MutableRefObject<(() => void) | null>;
  commitAndCloseRef?: React.MutableRefObject<(() => void) | null>;
  discardAndCloseRef?: React.MutableRefObject<(() => void) | null>;
  commitOnlyRef?: React.MutableRefObject<(() => void) | null>;
  /** 列表 / 编辑态（状态在外壳 ProductPickerFlyout：两态定宽规则不同） */
  view: 'list' | 'ws';
  onViewChange: (v: 'list' | 'ws') => void;
  pickerMode?: PickerMode;
  onPickerModeChange?: (m: PickerMode) => void;
}) {
  const { state, actions } = useFilters();
  const [localPickerMode, setLocalPickerMode] = useState<PickerMode>(() => state.pickerMode ?? 'group');
  const pickerMode: PickerMode = pickerModeProp ?? localPickerMode;
  const setPickerMode = onPickerModeChange ?? setLocalPickerMode;
  const configVersion = useConfigVersion();
  const { fullTree, romramByKey } = useTreeData();
  const { activeId, targetGroupId, setActiveId, setTargetGroupId, mergeView, setMergeView } = useSlotUi();
  const initialDisplayRef = useRef({ viewMode: state.viewMode, mergeView, columnsLayout: state.columns.layout });
  const prevOpenRef = useRef(open);
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      initialDisplayRef.current = { viewMode: state.viewMode, mergeView, columnsLayout: state.columns.layout };
    }
    prevOpenRef.current = open;
  }, [open, state.viewMode, mergeView, state.columns.layout]);
  const industry = state.industry;
  const countryCode = state.countryCode;
  const isAdmin = canEditConfig();
  const byGroup = useMemo(() => currentPricesByGroup(industry, countryCode), [industry, countryCode, configVersion]);
  const liveMains = state.mains;
  const liveMainsSig = useMemo(() => mainsSignatureOf(liveMains), [liveMains]);
  /** 浮窗内所有修改先暂存，点「应用」或点空白处才写回 FiltersContext */
  const [stagedMains, setStagedMains] = useState<MainProduct[]>(() => liveMains);
  const prevLiveMainsSigRef = useRef(liveMainsSig);
  useEffect(() => {
    if (prevLiveMainsSigRef.current === liveMainsSig) return;
    prevLiveMainsSigRef.current = liveMainsSig;
    setStagedMains(liveMains);
  }, [liveMainsSig, liveMains]);
  const stagedMainsSig = useMemo(() => mainsSignatureOf(stagedMains), [stagedMains]);
  const hasPendingChanges = stagedMainsSig !== liveMainsSig;
  const mains = stagedMains;

  // ---- 自由选品暂存态（纯手动平权多选，与对标组互不干扰）----
  const [freeSelected, setFreeSelected] = useState<ProductSelection[]>(() =>
    (state.pickerMode ?? 'group') === 'free'
      ? freeSelectionsFromMains(liveMains)
      : (readFreeModeSnapshot(countryCode, industry) ?? freeSelectionsFromMains(liveMains)),
  );
  const [freeDisplay, setFreeDisplay] = useState<FreeTargetDisplay>(() => (mergeView ? 'merge' : 'brand'));
  const [freeLayout, setFreeLayout] = useState<ColumnsLayout>(() =>
    state.columns.layout === 'placement' ? 'placement' : 'trend',
  );

  const handleSwitchPickerMode = (nextMode: PickerMode): void => {
    if (nextMode === pickerMode) return;
    if (nextMode === 'free') {
      saveGroupModeSnapshot(countryCode, industry, stagedMains);
      const savedFree = readFreeModeSnapshot(countryCode, industry);
      setFreeSelected(savedFree ?? freeSelectionsFromMains(stagedMains));
      setFreeDisplay(mergeView ? 'merge' : 'brand');
      setFreeLayout(state.columns.layout === 'placement' ? 'placement' : 'trend');
      setView('list');
      setRecMode(null);
      setPickerMode('free');
    } else {
      saveFreeModeSnapshot(countryCode, industry, freeSelected);
      const savedGroup = readGroupModeSnapshot(countryCode, industry);
      if (savedGroup) setStagedMains(savedGroup);
      setView('list');
      setRecMode(null);
      setPickerMode('group');
    }
  };

  // ---- 视图状态（列表 / 编辑在外壳；setView 只是传入函数的别名）----
  const setView = onViewChange;
  const [target, setTarget] = useState<string | 'new' | null>(null);
  /** 添加产品组的方式：单选（一个主品 + 手挑竞品）/ 多选（单品牌多主品，自动带出）——Eason 2026-12-01 深夜 */
  const [addKind, setAddKind] = useState<'single' | 'multi'>('single');
  const addKindRef = useRef<'single' | 'multi'>('single');
  const [mode, setMode] = useState<Mode>('tier');
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'price' | 'name'>('price');
  const [tier, setTier] = useState('');
  const tol = TIER_PRICE_TOLERANCE;
  /** 每一列的品牌（第 1 列 = 主关注品列；非华为时华为自动置于第 2 列） */
  const [colBrands, setColBrands] = useState<string[]>(() => tierColumnBrands(fullTree.map((b) => b.key), ownBrand(), ownBrand()));
  const [compPage, setCompPage] = useState(0);
  const [compPageSeq, setCompPageSeq] = useState(0);
  /** 顶栏「竞品对标矩阵 · 自动」：默认关闭 = 每次点选我司主品时动画弹出对标浮窗确认；勾选 = 自动带出不弹浮窗 */
  const [autoBring, setAutoBring] = usePageViewState<boolean>('picker.autoBring', () => false);
  /** 新建产品组时多选的主品（每个各成一组）；草稿里的主品 = 当前编辑竞品的那一个 */
  const [pendingMains, setPendingMains] = useState<ProductSelection[]>([]);
  /** 多选添加：「暂无竞品配置」的主品点了「按价格相近」→ 该主品的竞品改用价格相近的前几个品牌（Eason 12-01 深夜第四轮） */
  const [priceFallback, setPriceFallback] = useState<ReadonlySet<string>>(() => new Set());
  /** 多选添加：每张对标推荐卡内被用户取消勾选的竞品键集（mainKey → excluded compKeys[]） */
  const [multiExcluded, setMultiExcluded] = useState<Record<string, string[]>>({});
  const [recMode, setRecMode] = useState<'auto' | 'hover' | null>(null);
  const recOpen = recMode !== null;
  const suppressRecHoverRef = useRef(false);
  const panelBodyRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const recTriggerRef = useRef<HTMLButtonElement>(null);
  const [recAnchor, setRecAnchor] = useState<{ left: number; caretLeft: number; bottomOffset: number }>({
    left: G.panelPadX,
    caretLeft: 64,
    bottomOffset: G.footerH + 8,
  });
  /** 新建产品组后 +1：列表滚到底，让加在末尾的新组入眼（顶行翻页器 2026-12-04 退役后的替代） */
  const [revealSeq, setRevealSeq] = useState(0);
  const [saveDialog, setSaveDialog] = useState<SaveDialogState | null>(null);
  const targetCard = target != null && target !== 'new' ? mains.find((c) => c.id === target) ?? null : null;
  const count = draftCount(draft);

  // 换产业 / 换国 → 回列表（草稿随旧范围失效），旧口径的撤销条目作废。
  // 只在口径真的变了时执行（本面板随浮窗每次打开重新挂载：挂载时不清——8 秒内关掉再打开浮窗仍可撤销）
  const scopeSeenRef = useRef(`${countryCode}|${industry}`);
  useEffect(() => {
    const key = `${countryCode}|${industry}`;
    if (scopeSeenRef.current === key) return;
    scopeSeenRef.current = key;
    setView('list');
    setRecMode(null);
    setStagedMains(liveMains);
    setFreeSelected(
      (state.pickerMode ?? 'group') === 'free'
        ? freeSelectionsFromMains(liveMains)
        : (readFreeModeSnapshot(countryCode, industry) ?? freeSelectionsFromMains(liveMains)),
    );
    clearMainsUndo();
  }, [industry, countryCode, liveMains, state.pickerMode]);

  const multiMain = target === 'new' && addKind === 'multi';
  const effectiveMode: Mode = multiMain ? 'tier' : mode;
  const recCtx = useMemo(() => ({ industry, countryCode, byGroup }), [industry, countryCode, byGroup]);
  const recs = useMemo<Recs>(() => recsFor(draft, tol, recCtx), [draft, tol, recCtx]);
  useEffect(() => {
    if (recOpen && recs.matrix.length === 0) setRecMode(null);
  }, [recOpen, recs.matrix.length]);
  const measurePopoverAnchor = (
    btn: HTMLButtonElement | null,
    setAnchor: React.Dispatch<React.SetStateAction<{ left: number; caretLeft: number; bottomOffset: number }>>,
  ): void => {
    const panel = panelBodyRef.current;
    if (!panel || !btn) return;
    const pr = panel.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    if (pr.width <= 0 || br.width <= 0) return;
    const btnLeft = br.left - pr.left;
    const btnCenterX = btnLeft + br.width / 2;
    const maxLeft = Math.max(G.panelPadX, pr.width - G.recCardW - G.panelPadX);
    const left = Math.max(G.panelPadX, Math.min(maxLeft, btnLeft));
    const caretLeft = btnCenterX - left;
    const fh = footerRef.current?.getBoundingClientRect().height ?? 0;
    const bottomOffset = (fh > 0 ? Math.round(fh) : G.footerH) + 8;
    setAnchor((prev) =>
      Math.abs(prev.left - left) < 1 && Math.abs(prev.caretLeft - caretLeft) < 1 && prev.bottomOffset === bottomOffset
        ? prev
        : { left: Math.round(left), caretLeft: Math.round(caretLeft), bottomOffset },
    );
  };
  useLayoutEffect(() => {
    if (!recOpen || view !== 'ws' || multiMain || !draft.main || recs.matrix.length === 0) return;
    const measure = () => measurePopoverAnchor(recTriggerRef.current, setRecAnchor);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [recOpen, recMode, view, multiMain, effectiveMode, draft.main, recs.matrix.length]);
  const matrixModelIds = useMemo(() => new Set(recs.matrix.map((sel) => sel.modelId)), [recs.matrix]);
  const matrixByModelId = useMemo(() => {
    const map = new Map<string, ProductSelection>();
    for (const sel of recs.matrix) if (!map.has(sel.modelId)) map.set(sel.modelId, sel);
    return map;
  }, [recs.matrix]);
  const matrixSelKeys = useMemo(() => new Set(recs.matrix.map(selKey)), [recs.matrix]);
  const compBrandsOrder = colBrands.slice(1);
  const pagerHintPrev = !!(draft.main && !(target === 'new' && addKind === 'multi')) && compBrandsOrder.slice(0, compPage * COMP_PAGE_SIZE).some((b) => recs.matrix.some((s) => brandOfModel(s.modelId) === b));
  const pagerHintNext = !!(draft.main && !(target === 'new' && addKind === 'multi')) && compBrandsOrder.slice((compPage + 1) * COMP_PAGE_SIZE).some((b) => recs.matrix.some((s) => brandOfModel(s.modelId) === b));

  // 点击面板内其它空白区域 / 列表行外收起自动弹出的对标浮窗（切规格胶囊、浮窗自身与底栏按钮除外）
  useEffect(() => {
    if (recMode !== 'auto') return;
    const onDocMouseDown = (e: MouseEvent): void => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      if (t.closest('[data-testid="recommend-popover"]')) return;
      if (recTriggerRef.current?.contains(t)) return;
      if (t.closest('[data-testid="tier-board-config-chip"], [data-testid="tier-board-config-trigger"], .ant-popover')) return;
      setRecMode(null);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [recMode]);

  // ⌘Z：撤销上一步选品写入（与撤销条同一入口）。读最新的暂存选品与口径来判定条目是否仍有效
  //（8 秒内、期间没被别处改过）——失效则什么都不写，不拿旧快照覆盖（审计 D-19）
  const liveRef = useRef({ mains, countryCode, industry });
  liveRef.current = { mains, countryCode, industry };
  useEffect(() => {
    undoRef.current = () => {
      const live = liveRef.current;
      const previous = undoMains(live.mains, { countryCode: live.countryCode, industry: live.industry });
      if (previous) setStagedMains(previous);
    };
  }, [undoRef]);

  const compsBrandsCount = colBrands.filter((b) => b !== colBrands[0]).length;
  // 列宽按当前币种的价格串留足（审计 D-23）：本币价更长时型号 / 配置两列随之放宽
  const cascadeFrame = useMemo(() => cascadeFrameOf(fullTree, state.currency), [fullTree, state.currency]);
  const combos = useMemo(() => readCombosOf(industry), [industry, target, view]);
  /** 存过的模板里有同主品的组 → 该卡的对比区（多选添加时按模板带出） */
  const templateCardOf = (sel: ProductSelection): { compares: ProductSelection[] } | null => {
    const key = selKey(sel);
    for (const c of combos) {
      const card = c.cards.find((x) => x.main && selKey(x.main) === key);
      if (card) return card;
    }
    return null;
  };
  /** 某个主品自动带出的竞品（多选添加；2026-12-04 审计修复 D-20 / D-21 抽出来，预览小框与草稿共用同一份）：
   *  点了「按价格相近」的主品走价格相近；否则存过的模板里有同主品的组 → 按模板（与矩阵冲突以模板为主）；
   *  否则按对标矩阵（矩阵没有就空）——Eason 2026-12-01 深夜规则 3 */
  const multiCompsOf = (sel: ProductSelection, fallbackSet: ReadonlySet<string>): MultiComps => {
    if (fallbackSet.has(selKey(sel))) {
      return { comps: priceMatches(sel, tol, recCtx).slice(0, PRICE_REC_N).map((c) => ({ ...c.sel })), viaPrice: true };
    }
    const card = templateCardOf(sel);
    if (card) return { comps: card.compares.filter((x) => selectionValidFor(x, countryCode, industry)).map((x) => ({ ...x })), viaPrice: false };
    return { comps: groupsFromBenchmark([sel], countryCode).map((x) => ({ ...x })), viaPrice: false };
  };
  const compsForMulti = (sel: ProductSelection): MultiComps => multiCompsOf(sel, priceFallback);
  const filterMultiComps = (
    mainKey: string,
    comps: ProductSelection[],
    exclMap: Readonly<Record<string, readonly string[]>> = multiExcluded,
  ): ProductSelection[] => {
    const excl = exclMap[mainKey];
    if (!excl?.length) return comps;
    const set = new Set(excl);
    return comps.filter((c) => !set.has(selKey(c)));
  };
  /** 多选添加时当前主品的整份草稿 = 它自己的带出（并剔除该张对标卡里已取消勾选的竞品）。 */
  const multiDraftOf = (
    sel: ProductSelection,
    fallbackSet: ReadonlySet<string>,
    exclMap: Readonly<Record<string, readonly string[]>> = multiExcluded,
  ): Draft => {
    const { comps: rawComps, viaPrice } = multiCompsOf(sel, fallbackSet);
    const comps = filterMultiComps(selKey(sel), rawComps, exclMap);
    const fromBenchmark = !viaPrice && templateCardOf(sel) == null && rawComps.length > 0;
    return {
      main: { ...sel },
      comps,
      src: viaPrice ? Object.fromEntries(comps.map((c) => [selKey(c), 'tier' as const])) : {},
      ...(fromBenchmark ? { matrixKeys: comps.map(selKey), acceptedMatrix: true } : {}),
    };
  };
  const toggleMultiComp = (mainSel: ProductSelection, compSel: ProductSelection, checked: boolean): void => {
    const mainKey = selKey(mainSel);
    const compKey = selKey(compSel);
    const cur = multiExcluded[mainKey] ?? [];
    const nextList = checked ? cur.filter((k) => k !== compKey) : (cur.includes(compKey) ? cur : [...cur, compKey]);
    const nextMap: Record<string, string[]> = nextList.length
      ? { ...multiExcluded, [mainKey]: nextList }
      : Object.fromEntries(Object.entries(multiExcluded).filter(([k]) => k !== mainKey));
    setMultiExcluded(nextMap);
    if (draft.main && selKey(draft.main) === mainKey) setDraft(multiDraftOf(mainSel, priceFallback, nextMap));
  };
  const pendingMainsSet = useMemo(() => new Set(pendingMains.map(selKey)), [pendingMains]);
  // ---- 列表态：卡片随「显示」档重排（产品组 / 合并 = 每组一卡；品牌 = 分列图同一依据的小卡片）----
  const basisValue: DisplayBasis = displayBasisOf(state, mergeView);
  const brandOrder = useMemo(() => fullTree.map((b) => b.key), [fullTree]);
  const cards = useMemo(() => listCardsOf(mains, basisValue, { industry, countryCode, brandOrder }), [mains, basisValue, industry, countryCode, brandOrder]);
  // 2026-12-04 Eason：列表不再分页（原每页 3 组 + 顶行翻页器，含审计修复 D-22 的页码回落）——
  // 全部卡片渲染在同一张列表里，上下滑动查看更多

  // Esc 分层：弹窗 → 对标浮框 → 编辑态返回列表 → 关浮窗（外壳处理）
  useEffect(() => {
    if (view !== 'ws' && !recOpen) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || innerLayerOpen()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (recOpen) {
        setRecMode(null);
      } else if (view === 'ws') {
        setView('list');
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [view, recOpen]);

  // activeId 同步（原 GroupSlotStrip 职责）：图位 = 已生效的产品组 / 品牌投影，失效时回落到目标组或首组
  //（合并开着时图是一张合并图、列表是产品组卡，按已生效产品组投影）
  useEffect(() => {
    const brandOrder = fullTree.map((b) => b.key);
    const slotIds = state.viewMode === 'columns' && !mergeView
      ? columnsOf(liveMains, { countryCode, brandOrder }).map((g) => g.key)
      : liveMains.map((g) => g.id);
    if (!slotIds.length) {
      if (activeId != null) setActiveId(null);
      return;
    }
    if (activeId && slotIds.includes(activeId)) return;
    const source = liveMains.find((g) => g.id === targetGroupId) ?? liveMains[0];
    const sourceBrand = source?.main ? brandOfModel(source.main.modelId) : null;
    const next = slotIds.find((id) => id === targetGroupId) ?? slotIds.find((id) => id === `brand|${sourceBrand}`) ?? slotIds[0];
    setActiveId(next);
  }, [liveMains, state.viewMode, state.columns.groupBy, mergeView, activeId, targetGroupId, setActiveId, countryCode, fullTree]);

  const available = useMemo(() => new Set<Industry>(industriesOfCountry(countryCode)), [countryCode, configVersion]);
  const industryOptions = INDUSTRY_ORDER.map((ind) => ({ label: INDUSTRY_LABELS[ind], value: ind, disabled: !available.has(ind) }));

  // ---- 列表态动作 ----
  const openWorkspace = (cardId: string | 'new', m: Mode = 'tier'): void => {
    setTarget(cardId);
    setMode(m);
    const card = cardId === 'new' ? null : mains.find((c) => c.id === cardId) ?? null;
    setDraft(draftOfCard(card));
    setQ('');
    setTier('');
    setCompPage(0);
    setCompPageSeq(0);
    setRecMode(null);
    setPriceFallback(new Set());
    setMultiExcluded({});
    if (card) {
      setActiveId(card.id);
      setTargetGroupId(card.id);
    }
    const head = card?.main ? brandOfModel(card.main.modelId) : ownBrand();
    // 多选添加只允许单个品牌（默认我司）：只有一列，右侧是「将带出」预览
    const multi = cardId === 'new' && addKindRef.current === 'multi';
    setAddKind(multi ? 'multi' : 'single');
    setColBrands(multi ? [head] : tierColumnBrands(fullTree.map((b) => b.key), head, ownBrand()));
    setPendingMains(card?.main && !multi ? [{ ...card.main }] : []);
    setView('ws');
  };
  const openCreate = (kind: 'single' | 'multi'): void => {
    addKindRef.current = kind;
    openWorkspace('new', 'tier');
  };
  /** 主列切换品牌：非华为品牌时华为默认置于后续第 1 列，并将竞品视口重置到首屏 */
  const assignBrand = (_colIndex: number, brand: string): void => {
    setColBrands(tierColumnBrands(fullTree.map((b) => b.key), brand, ownBrand()));
    setCompPage(0);
    setCompPageSeq((n) => n + 1);
  };
  const switchMode = (nextMode: Mode): void => {
    if (multiMain && nextMode !== 'tier') return;
    setMode(nextMode);
    if (nextMode === 'tier' && !multiMain && draft.main) {
      const mainBrand = brandOfModel(draft.main.modelId);
      setColBrands(tierColumnBrands(fullTree.map((b) => b.key), mainBrand, ownBrand()));
      setCompPage(0);
      setCompPageSeq((n) => n + 1);
    }
  };
  /** 统一的主品变更对标矩阵联动：autoBring 开启时直接带入并标记采纳；否则仅在存在未在草稿中的对标款时弹出确认浮窗 */
  const maybeTriggerBenchmarkRecommend = (nextDraft: Draft): Draft => {
    if (!nextDraft.main) {
      setRecMode(null);
      return nextDraft;
    }
    const newMatrix = groupsFromBenchmark([nextDraft.main], countryCode);
    if (newMatrix.length === 0) {
      setRecMode(null);
      return nextDraft;
    }
    if (autoBring) {
      setRecMode(null);
      return applyRecsToDraft(nextDraft, newMatrix, new Set());
    }
    const hadAllNew = newMatrix.every((m) => nextDraft.comps.some((c) => selKey(c) === selKey(m)));
    setRecMode(hadAllNew ? null : 'auto');
    return nextDraft;
  };

  const promoteMainInDraft = (sel: ProductSelection): void => {
    const next = maybeTriggerBenchmarkRecommend(promoteDraftMain(draft, sel));
    setDraft(next);
    const mainBrand = brandOfModel(sel.modelId);
    if (effectiveMode === 'tier' && !multiMain) {
      setColBrands(tierColumnBrands(fullTree.map((b) => b.key), mainBrand, ownBrand()));
      setCompPage(0);
      setCompPageSeq((n) => n + 1);
    }
  };
  /** 多选模式换品牌 = 整个列换成该品牌（只允许单品牌） */
  const assignBrandMulti = (brand: string): void => {
    setColBrands([brand]);
    setCompPage(0);
  };

  // ---- 编辑态动作 ----
  const pickMain = (sel: ProductSelection): void => {
    if (draft.main && selKey(draft.main) === selKey(sel)) return;
    if (multiMain) {
      // 多选：当前主品的草稿整份换成它自己的带出，不从上一个主品的草稿演变（2026-12-04 审计修复 D-20）
      setDraft(multiDraftOf(sel, priceFallback));
      setPendingMains((list) => (list.some((m) => selKey(m) === selKey(sel)) ? list : [...list, { ...sel }]));
      return;
    }
    const r = withDraftMain(draft, sel, countryCode);
    setDraft(maybeTriggerBenchmarkRecommend(r.draft));
  };
  /** 多选主品模式下勾 / 取消一个主品 */
  const toggleMain = (sel: ProductSelection): void => {
    const has = pendingMains.some((m) => selKey(m) === selKey(sel));
    if (has) {
      const rest = pendingMains.filter((m) => selKey(m) !== selKey(sel));
      setPendingMains(rest);
      if (draft.main && selKey(draft.main) === selKey(sel)) {
        // 取消的是当前主品：退到最近勾选的另一个，没有就清空。递补的主品同样只带自己的竞品（D-20）
        setDraft(rest.length ? multiDraftOf(rest[rest.length - 1], priceFallback) : emptyDraft());
        setRecMode(null);
      }
      return;
    }
    pickMain(sel);
  };
  /** 层级多选（品牌 / 系列 / 型号勾选框）：编辑 = 进当前组的对比区；新建 = 每个配置各成一组主品 */
  const toggleMany = (sels: ProductSelection[], add: boolean): void => {
    const keys = new Set(sels.map(selKey));
    if (!add) {
      if (multiMain) {
        const rest = pendingMains.filter((m) => !keys.has(selKey(m)));
        setPendingMains(rest);
        if (draft.main && keys.has(selKey(draft.main))) {
          setDraft(rest.length ? multiDraftOf(rest[rest.length - 1], priceFallback) : emptyDraft());
          setRecMode(null);
        }
      } else {
        const nextComps = draft.comps.filter((c) => !keys.has(selKey(c)));
        if (draft.main && keys.has(selKey(draft.main))) {
          const nextMain = nextComps[0] ?? null;
          if (!nextMain) {
            setDraft(emptyDraft());
            setRecMode(null);
          } else {
            const r = withDraftMain({ ...draft, comps: nextComps }, nextMain, countryCode);
            setDraft(maybeTriggerBenchmarkRecommend(r.draft));
          }
        } else {
          setDraft((d) => {
            const comps = d.comps.filter((c) => !keys.has(selKey(c)));
            return { ...d, comps };
          });
        }
      }
      return;
    }
    if (multiMain) {
      // 只允许当前列的单个品牌（Eason：单品类单品牌多选）
      const allowed = sels.filter((sel) => brandOfModel(sel.modelId) === colBrands[0]);
      if (!allowed.length) return;
      const added = allowed.filter((sel) => !pendingMains.some((m) => selKey(m) === selKey(sel)));
      setPendingMains((list) => [...list, ...added.map((sel) => ({ ...sel }))]);
      // 当前主品 = 最后一个勾选的；草稿 = 它自己的带出（各组带各自的：价格相近 > 模板 > 对标矩阵）
      setDraft(multiDraftOf(allowed[allowed.length - 1], priceFallback));
      setRecMode(null);
      return;
    }
    const dedup = (items: readonly ProductSelection[], init: readonly (ProductSelection | null)[]): ProductSelection[] => {
      const seen = new Set(init.filter((x): x is ProductSelection => x != null).map(selKey));
      const out: ProductSelection[] = [];
      for (const item of items) {
        const k = selKey(item);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(item);
      }
      return out;
    };
    if (!draft.main) {
      if (!sels.length) return;
      pickMain(sels[0]);
      if (sels.length > 1) {
        setDraft((d) => ({ ...d, comps: [...d.comps, ...dedup(sels.slice(1), [d.main, sels[0], ...d.comps])] }));
      }
      return;
    }
    setDraft((d) => ({ ...d, comps: [...d.comps, ...dedup(sels, [d.main, ...d.comps])] }));
  };
  const toggleComp = (sel: ProductSelection): void => {
    const removingMain = !!draft.main && selKey(draft.main) === selKey(sel);
    const next = toggleDraftComp(draft, sel, countryCode);
    if (removingMain) {
      setDraft(maybeTriggerBenchmarkRecommend(next));
      if (next.main && effectiveMode === 'tier' && !multiMain) {
        const mainBrand = brandOfModel(next.main.modelId);
        setColBrands(tierColumnBrands(fullTree.map((b) => b.key), mainBrand, ownBrand()));
        setCompPage(0);
        setCompPageSeq((n) => n + 1);
      }
      return;
    }
    setDraft(next);
  };
  const toggleProduct = (sel: ProductSelection): void => {
    if (!draft.main) {
      pickMain(sel);
      return;
    }
    toggleComp(sel);
  };
  /** 已选行换配置。多选模式下勾选清单才是写入依据，要连清单一起换（2026-12-04 审计修复：此前只改草稿，
   *  清单里还是旧配置，添加出来的组仍是旧配置）；当前主品的草稿随之按新配置重算，「按价格相近」跟着主品走 */
  const swapConfig = (from: ProductSelection, to: ProductSelection): void => {
    if (!multiMain) {
      const isMain = !!draft.main && selKey(draft.main) === selKey(from);
      const swapped = swapDraftConfig(draft, from, to, countryCode);
      if (isMain && selKey(from) !== selKey(swapped.main ?? to)) {
        setDraft(maybeTriggerBenchmarkRecommend(swapped));
      } else {
        setDraft(swapped);
      }
      return;
    }
    const fromKey = selKey(from);
    const toKey = selKey(to);
    setPendingMains((list) => list.filter((m) => selKey(m) !== toKey).map((m) => (selKey(m) === fromKey ? { ...to } : m)));
    let fallback: ReadonlySet<string> = priceFallback;
    if (priceFallback.has(fromKey)) {
      const next = new Set(priceFallback);
      next.delete(fromKey);
      next.add(toKey);
      fallback = next;
      setPriceFallback(next);
    }
    const nextExcl = Object.fromEntries(Object.entries(multiExcluded).filter(([k]) => k !== fromKey));
    if (multiExcluded[fromKey]) setMultiExcluded(nextExcl);
    if (draft.main && selKey(draft.main) === fromKey) setDraft(multiDraftOf(to, fallback, nextExcl));
  };
  const applyRecs = (items: ProductSelection[]): void => {
    setDraft((d) => applyRecsToDraft(d, items, new Set()));
    setRecMode(null);
  };
  const buildWorkspaceAppliedMains = (baseMains: MainProduct[]): { nextMains: MainProduct[]; undoLabel: string; revealed: boolean; nextTargetId?: string } | null => {
    const currentMain = draft.main;
    if (!currentMain) return null;
    const card = target === 'new' ? null : (baseMains.find((c) => c.id === target) ?? targetCard);
    if (target === 'new') {
      // 多选主品：每个各成一组；当前主品用草稿（含手动挑的竞品），其余各组只带各自的对标矩阵 / 模板 / 价格相近（扣除卡内取消勾选的）
      const mainsToCreate = pendingMains.length ? pendingMains : [currentMain];
      const groups = mainsToCreate.map((sel): MainProduct | null => {
        if (selKey(sel) === selKey(currentMain)) return cardFromDraft(null, draft, countryCode, { autoBring });
        const { comps: rawComps, viaPrice } = compsForMulti(sel);
        const comps = filterMultiComps(selKey(sel), rawComps);
        const fromBenchmark = !viaPrice && templateCardOf(sel) == null && rawComps.length > 0;
        const d: Draft = {
          main: { ...sel },
          comps,
          src: viaPrice ? Object.fromEntries(comps.map((c) => [selKey(c), 'tier' as const])) : {},
          ...(fromBenchmark ? { matrixKeys: comps.map(selKey), acceptedMatrix: true } : {}),
        };
        return cardFromDraft(null, d, countryCode, { autoBring: autoBring || fromBenchmark });
      }).filter((g): g is MainProduct => g != null);
      if (!groups.length) return null;
      const nextMains = tidyMains([...baseMains, ...groups]);
      const undoLabel = groups.length > 1 ? `已添加 ${groups.length} 个产品组` : `已添加 ${modelNameOf(currentMain.modelId)}`;
      return { nextMains, undoLabel, revealed: true };
    }
    if (card) {
      const updated = cardFromDraft(card, draft, countryCode, { autoBring });
      if (!updated) return null;
      const nextMains = baseMains.map((c) => (c.id === card.id ? updated : c));
      return { nextMains, undoLabel: `已更新 ${modelNameOf(currentMain.modelId)}`, revealed: false, nextTargetId: updated.id };
    }
    return null;
  };
  const apply = (): void => {
    const res = buildWorkspaceAppliedMains(stagedMains);
    if (!res) return;
    const scope = { countryCode, industry };
    recordMainsChange(res.undoLabel, stagedMains, res.nextMains, scope);
    setStagedMains(res.nextMains);
    if (res.revealed) setRevealSeq((n) => n + 1);
    if (res.nextTargetId) setTargetGroupId(res.nextTargetId);
    setView('list');
    setRecMode(null);
  };
  const finishCommitClose = onCommitClose ?? onClose;
  const commitFreeSelection = (): void => {
    const nextMains = mainsFromFreeSelections(freeSelected);
    saveFreeModeSnapshot(countryCode, industry, freeSelected);
    const nextSig = mainsSignatureOf(nextMains);
    const needModeUpdate = (state.pickerMode ?? 'group') !== 'free';
    const nextViewMode = freeDisplay === 'merge' ? 'compare' : 'columns';
    const nextColumns = freeDisplay === 'merge' ? state.columns : { ...state.columns, groupBy: 'brand' as const, layout: freeLayout };
    const viewChanged = state.viewMode !== nextViewMode || state.columns.layout !== nextColumns.layout;
    if (nextSig !== liveMainsSig || needModeUpdate || viewChanged) {
      prevLiveMainsSigRef.current = nextSig;
      setStagedMains(nextMains);
      actions.set({
        mains: nextMains,
        pickerMode: 'free',
        viewMode: nextViewMode,
        columns: nextColumns,
      });
    }
    setMergeView(freeDisplay === 'merge');
  };
  const commitMains = (includeWorkspaceDraft: boolean): void => {
    if (pickerMode === 'free') {
      commitFreeSelection();
      return;
    }
    let finalMains = stagedMains;
    const scope = { countryCode, industry };
    if (includeWorkspaceDraft && view === 'ws') {
      const res = buildWorkspaceAppliedMains(stagedMains);
      if (res && mainsSignatureOf(res.nextMains) !== mainsSignatureOf(stagedMains)) {
        recordMainsChange(res.undoLabel, stagedMains, res.nextMains, scope);
        finalMains = res.nextMains;
        if (res.nextTargetId) setTargetGroupId(res.nextTargetId);
      }
    }
    saveGroupModeSnapshot(countryCode, industry, finalMains);
    const finalSig = mainsSignatureOf(finalMains);
    const modeChanged = (state.pickerMode ?? 'group') !== 'group';
    if (finalSig !== liveMainsSig || modeChanged) {
      prevLiveMainsSigRef.current = finalSig;
      setStagedMains(finalMains);
      if (modeChanged) {
        actions.set({ mains: finalMains, pickerMode: 'group' });
      } else {
        actions.setMains(finalMains);
      }
    }
  };
  const handleListApply = (): void => {
    commitMains(false);
    finishCommitClose();
  };
  const handleFreeApply = (): void => {
    commitFreeSelection();
    finishCommitClose();
  };
  const handleDiscardClose = (): void => {
    if (hasPendingChanges) {
      setStagedMains(liveMains);
      clearMainsUndo();
    }
    setFreeSelected(freeSelectionsFromMains(liveMains));
    setPickerMode(state.pickerMode ?? 'group');
    if (state.viewMode !== initialDisplayRef.current.viewMode) {
      actions.setViewMode(initialDisplayRef.current.viewMode);
    }
    if (mergeView !== initialDisplayRef.current.mergeView) {
      setMergeView(initialDisplayRef.current.mergeView);
    }
    onClose();
  };
  const lifecycleRef = useRef({
    commitAndClose: () => { commitMains(true); finishCommitClose(); },
    discardAndClose: handleDiscardClose,
    commitOnly: () => { commitMains(true); },
  });
  lifecycleRef.current = {
    commitAndClose: () => { commitMains(true); finishCommitClose(); },
    discardAndClose: handleDiscardClose,
    commitOnly: () => { commitMains(true); },
  };
  useEffect(() => {
    if (commitAndCloseRef) commitAndCloseRef.current = () => lifecycleRef.current.commitAndClose();
    if (discardAndCloseRef) discardAndCloseRef.current = () => lifecycleRef.current.discardAndClose();
    if (commitOnlyRef) commitOnlyRef.current = () => lifecycleRef.current.commitOnly();
  }, [commitAndCloseRef, discardAndCloseRef, commitOnlyRef]);
  const clearDraft = (): void => {
    setDraft(emptyDraft());
    // 多选添加态的勾选在 pendingMains（Eason 2026-12-02 第六轮：「清空」点了没反应——此前只清单组草稿）
    setPendingMains([]);
    setPriceFallback(new Set());
    setMultiExcluded({});
    setRecMode(null);
  };

  // 分图依据：切换逻辑在 DisplayBasisSwitch（选品浮窗顶行 / 主图左上角 / 分列视图左上角三处同一份状态）

  // 存为模板（支持单组或勾选多组存成大模板）
  const saveCombos = readCombosSnapshot(industry);
  const openSaveDialog = (initialCards: MainProduct[], dialogMode: PickerMode = 'group'): void => {
    if (!initialCards.length) return;
    const allCards = dialogMode === 'free' ? initialCards : mains;
    const selectedIds = initialCards.map((c) => c.id);
    const sig = comboSignature(initialCards);
    const existing = readCombosOf(industry).find((x) => comboSignature(x.cards) === sig);
    setSaveDialog({
      value: existing ? existing.label : defaultTemplateName(initialCards),
      allCards,
      selectedIds,
      nameDirty: false,
      pickerMode: dialogMode,
    });
  };
  const { message } = App.useApp();
  const autoNameForIds = (allCards: MainProduct[], nextIds: string[]): string => {
    const idSet = new Set(nextIds);
    const picked = allCards.filter((c) => idSet.has(c.id));
    if (!picked.length) return '';
    const sig = comboSignature(picked);
    const existing = readCombosOf(industry).find((x) => comboSignature(x.cards) === sig);
    return existing ? existing.label : defaultTemplateName(picked);
  };
  const updateDialogSelection = (nextIds: string[]): void => {
    setSaveDialog((d) => {
      if (!d) return d;
      return {
        ...d,
        selectedIds: nextIds,
        value: d.nameDirty ? d.value : autoNameForIds(d.allCards, nextIds),
      };
    });
  };
  const confirmSave = (): void => {
    if (!saveDialog) return;
    const selectedSet = new Set(saveDialog.selectedIds);
    const selectedCards = saveDialog.allCards.filter((c) => selectedSet.has(c.id));
    const name = saveDialog.value.trim();
    if (!name || !selectedCards.length) return;
    const curCombos = readCombosOf(industry);
    const sig = comboSignature(selectedCards);
    const idx = curCombos.findIndex((c) => comboSignature(c.cards) === sig);
    // 保存按钮在重名时已禁用；回车仍可触发 onOk，这里再拦一次（提示已在输入框下方）
    if (curCombos.some((c, i) => i !== idx && c.label === name)) return;
    const entry: StoredCombo = {
      label: name,
      cards: selectedCards.map((c) => ({ ...c, compares: c.compares.map((x) => ({ ...x })) })),
      ...(saveDialog.pickerMode === 'free' ? { pickerMode: 'free' as const } : {}),
    };
    writeCombosOf(industry, (idx >= 0 ? curCombos.map((c, i) => (i === idx ? entry : c)) : [entry, ...curCombos]).slice(0, TEMPLATE_CAP));
    message.success(`${idx >= 0 ? '已更新模板' : '已存为模板'}「${name}」`);
    setSaveDialog(null);
  };

  // 2026-12-01 深夜 Eason：编辑产品组时顶栏不显示——此时切换没有意义；
  // 2026-12-10 策略 1：列表态与自由选品共用顶栏（产业 + 对标组|自由选品；竞品对标矩阵开关与显示仅在对标组显示）
  const header = (view === 'list' || pickerMode === 'free') && (
    <div data-testid="view-switch-row" style={{ boxSizing: 'border-box', height: G.headerH, display: 'flex', alignItems: 'center', gap: 12, padding: `0 12px 0 ${G.panelPadX}px`, borderBottom: `1px solid ${color.hairline}`, position: 'relative', flexShrink: 0 }}>
      <ConfigProvider theme={filterBarTheme}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, overflowX: 'auto', scrollbarWidth: 'none' }}>
          <Segmented
            aria-label="产业"
            value={industry}
            onChange={(v) => {
              const nextInd = v as Industry;
              if (nextInd === industry) return;
              if (pickerMode === 'free') {
                saveFreeModeSnapshot(countryCode, industry, freeSelected);
              } else if (hasPendingChanges) {
                prevLiveMainsSigRef.current = stagedMainsSig;
                actions.setMains(stagedMains);
              }
              actions.set({ industry: nextInd });
            }}
            options={industryOptions}
            size="small"
          />
          <span aria-hidden style={{ width: 1, height: 14, background: color.hairline, flexShrink: 0 }} />
          <Segmented
            aria-label="选品模式"
            data-testid="picker-mode-switch"
            value={pickerMode}
            onChange={(v) => handleSwitchPickerMode(v as PickerMode)}
            options={[
              { value: 'group', label: '对标组' },
              { value: 'free', label: '自由选品' },
            ]}
            size="small"
          />
          {pickerMode === 'group' && (
            <>
              <span aria-hidden style={{ width: 1, height: 14, background: color.hairline, flexShrink: 0 }} />
              <DisplayBasisSwitch testId="slot-basis-switch" mainsCount={stagedMains.length} />
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <span style={{ fontSize: 12, color: color.mute }}>竞品对标矩阵</span>
                <Checkbox checked={autoBring} onChange={(e) => setAutoBring(e.target.checked)} data-testid="auto-bring">
                  <span style={{ fontSize: 12, color: color.body }}>自动</span>
                </Checkbox>
              </span>
            </>
          )}
        </div>
        <span style={{ flex: 1 }} />
        <button type="button" aria-label="关闭产业与产品" title="关闭（Esc）" className="lpl-pk-ghost" onClick={handleDiscardClose} style={{ width: 28, height: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: radius.control, background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0, padding: 0 }}>
          <CloseOutlined aria-hidden style={{ fontSize: 13 }} />
        </button>
      </ConfigProvider>
    </div>
  );

  const switchToGroupEdit = (): void => {
    setMergeView(false);
    actions.setViewMode('compare');
    setActiveId(targetGroupId ?? liveMains[0]?.id ?? null);
  };

  const body = pickerMode === 'free' ? (
    <FreePickerPanel
      fullTree={fullTree}
      romramByKey={romramByKey}
      countryCode={countryCode}
      industry={industry}
      currency={state.currency}
      contentH={contentH}
      selected={freeSelected}
      onChangeSelected={setFreeSelected}
      targetDisplay={freeDisplay}
      onChangeTargetDisplay={setFreeDisplay}
      targetLayout={freeLayout}
      onChangeTargetLayout={setFreeLayout}
      onApply={handleFreeApply}
      onCancel={handleDiscardClose}
      onSaveTemplate={() => openSaveDialog(mainsFromFreeSelections(freeSelected), 'free')}
    />
  ) : view === 'list' ? (
    <GroupCardList
      cards={cards}
      basis={basisValue}
      mains={stagedMains}
      onChangeMains={setStagedMains}
      onApply={handleListApply}
      hasPendingChanges={hasPendingChanges}
      scrollToEndKey={revealSeq}
      onOpenGroup={openWorkspace}
      onCreateGroup={openCreate}
      onSaveTemplate={(card) => openSaveDialog([card])}
      onSaveAllTemplate={() => openSaveDialog(stagedMains)}
      onSwitchToGroup={switchToGroupEdit}
      onSwitchToFree={() => handleSwitchPickerMode('free')}
    />
  ) : (
    <>
      {/* 编辑对象行 */}
      <div style={{ boxSizing: 'border-box', height: G.contextH, display: 'flex', alignItems: 'center', gap: 8, padding: `0 ${G.panelPadX}px`, borderBottom: `1px solid ${color.hairline}`, minWidth: 0, position: 'relative', flexShrink: 0 }}>
        <button
          type="button"
          onClick={() => setView('list')}
          className="lpl-pk-back"
          data-testid="picker-back"
          style={{
            height: 28,
            padding: '0 10px 0 8px',
            border: `1px solid ${color.hairlineStrong}`,
            borderRadius: radius.control,
            background: color.canvasSoft,
            color: color.ink,
            font: 'inherit',
            fontSize: 12,
            fontWeight: 500,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
            whiteSpace: 'nowrap',
          }}
        >
          <LeftOutlined aria-hidden style={{ fontSize: 11 }} /> 返回产品组
        </button>
        <span aria-hidden style={{ width: 1, height: 16, background: color.hairline, flexShrink: 0 }} />
        <strong data-testid="picker-title" style={{ fontSize: 12, fontWeight: 600, color: color.ink, flexShrink: 0 }}>{multiMain ? '添加产品组 · 多选' : target === 'new' ? '新建产品组' : '编辑产品组'}</strong>
        {!multiMain && (
          <DraftChips draft={draft} onPromote={promoteMainInDraft} onRemove={(sel) => { if (draft.main && selKey(draft.main) === selKey(sel)) toggleProduct(sel); else toggleComp(sel); }} />
        )}
        <button type="button" aria-label="关闭产业与产品" title="关闭（Esc）" className="lpl-pk-ghost" onClick={handleDiscardClose} style={{ width: 28, height: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: radius.control, background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0, padding: 0, marginLeft: 'auto' }}>
          <CloseOutlined aria-hidden style={{ fontSize: 13 }} />
        </button>
      </div>
      {/* 工具行 */}
      <div data-testid="selector-toolbar" style={{ height: G.toolbarH, display: 'flex', alignItems: 'center', gap: 12, padding: `0 ${G.panelPadX}px`, position: 'relative', flexShrink: 0, overflowX: 'auto', scrollbarWidth: 'none', boxSizing: 'border-box' }}>
        {!multiMain && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <span style={{ fontSize: 12, color: color.mute }}>筛选方式</span>
            <Segmented
              size="small"
              aria-label="筛选方式"
              value={effectiveMode}
              onChange={(v) => switchMode(v as Mode)}
              options={[
                { label: <span title="按档位浏览并快速勾选型号对比">按档位</span>, value: 'tier' },
                { label: <span title="自由多选（支持选多款同品牌产品），首项为主品，可在上方切换">按产品</span>, value: 'product' },
              ]}
            />
          </span>
        )}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <span style={{ fontSize: 12, color: color.mute }}>排序方式</span>
          <Segmented size="small" aria-label="排序方式" value={sort} onChange={(v) => setSort(v as 'price' | 'name')} options={[{ label: '价格', value: 'price' }, { label: '名称', value: 'name' }]} />
        </span>
        <Input
          allowClear
          size="small"
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索型号"
          aria-label="搜索型号"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={multiMain ? { flex: '1 1 200px', minWidth: 0, maxWidth: 360 } : { flex: '1 1 150px', minWidth: 0 }}
        />
        {!multiMain && (
          <div style={{ width: G.rightSlotW, flexShrink: 0, display: 'flex', justifyContent: 'flex-end' }}>
            {effectiveMode === 'tier' ? (
              <Pager
                label={`竞品 ${compsBrandsCount ? compPage * COMP_PAGE_SIZE + 1 : 0}–${Math.min(compsBrandsCount, compPage * COMP_PAGE_SIZE + COMP_PAGE_SIZE)} / ${compsBrandsCount}`}
                onPrev={compPage > 0 ? () => { setCompPage(compPage - 1); setCompPageSeq((n) => n + 1); } : undefined}
                onNext={compPage < Math.ceil(compsBrandsCount / COMP_PAGE_SIZE) - 1 ? () => { setCompPage(compPage + 1); setCompPageSeq((n) => n + 1); } : undefined}
                prevDot={pagerHintPrev}
                nextDot={pagerHintNext}
                ariaPrefix="竞品"
              />
            ) : (
              <Select size="small" aria-label="价格档位" value={tier} onChange={setTier} style={{ width: G.rightSlotW }} popupMatchSelectWidth={false} getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body} options={tierFilterOptions(industry, countryCode)} />
            )}
          </div>
        )}
      </div>
      {/* 内容区：两种模式同高、同一容器 */}
      <div style={{ padding: `0 ${G.panelPadX}px`, marginBottom: G.contentGapB, position: 'relative', flexShrink: 0, maxWidth: '100%', overflowX: 'auto', boxSizing: 'border-box' }}>
        {effectiveMode === 'tier' ? (
          <TierBoardView
            byGroup={byGroup}
            fullTree={fullTree}
            draft={draft}
            countryCode={countryCode}
            industry={industry}
            currency={state.currency}
            colBrands={colBrands}
            compPage={compPage}
            compPageSeq={compPageSeq}
            matrixModelIds={matrixModelIds}
            matrixByModelId={matrixByModelId}
            matrixSelKeys={matrixSelKeys}
            multiMain={multiMain}
            selectedMains={pendingMainsSet}
            query={q}
            sort={sort}
            height={contentH}
            onPickMain={pickMain}
            onToggleMain={toggleMain}
            onToggleComp={toggleComp}
            onSwapConfig={swapConfig}
            onAssignBrand={multiMain ? (_i, brand) => assignBrandMulti(brand) : assignBrand}
            onCompPageChange={setCompPage}
            onClearSearch={() => setQ('')}
            trail={multiMain ? (
              <MultiTrail
                pendingMains={pendingMains}
                compsOf={compsForMulti}
                currency={state.currency}
                excludedKeysOf={(sel) => new Set(multiExcluded[selKey(sel)] ?? [])}
                onToggleComp={toggleMultiComp}
                onPriceFallback={(sel) => {
                  // 可再点一次取消（Eason 2026-12-02 第六轮：按价格相近选了还应能取消）。
                  // 命中当前主品时草稿同步重算——此前只改了预览用的集合，草稿没变，
                  // 小框里有竞品、添加出来的这一组却是空的（2026-12-04 审计修复 D-21）
                  const mk = selKey(sel);
                  const next = new Set(priceFallback);
                  if (!next.delete(mk)) next.add(mk);
                  setPriceFallback(next);
                  const nextExcl = Object.fromEntries(Object.entries(multiExcluded).filter(([k]) => k !== mk));
                  if (multiExcluded[mk]) setMultiExcluded(nextExcl);
                  if (draft.main && selKey(draft.main) === mk) setDraft(multiDraftOf(sel, next, nextExcl));
                }}
                canEditBenchmark={isAdmin}
              />
            ) : undefined}
          />
        ) : (
          <ProductCascade
            fullTree={fullTree}
            draft={draft}
            countryCode={countryCode}
            industry={industry}
            currency={state.currency}
            query={q}
            sort={sort}
            tier={tier}
            height={contentH}
            matrixModelIds={matrixModelIds}
            onToggle={toggleProduct}
            onToggleMany={toggleMany}
            onClearSearch={() => { setQ(''); setTier(''); }}
            frame={cascadeFrame}
          />
        )}
      </div>
      {/* 底栏：一个容器、一条中线（控件统一 28 高） */}
      <div ref={footerRef} data-testid="picker-footer" style={{ boxSizing: 'border-box', minHeight: G.footerH, borderTop: `1px solid ${color.hairline}`, padding: `8px ${G.panelPadX}px`, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, position: 'relative', flexShrink: 0 }}>
        <span className="tnum" data-testid="picker-count" style={{ ...NUM, fontSize: 12, color: color.body, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, overflow: 'hidden' }}>
          {multiMain ? (
            <span>已勾 <b style={{ color: color.ink, fontWeight: 600 }}>{pendingMains.length}</b> 个主品</span>
          ) : (
            <span>已选 <b style={{ color: color.ink, fontWeight: 600 }}>{count}</b> 款</span>
          )}
        </span>
        {!multiMain && draft.main && recs.matrix.length > 0 && (() => {
          const toggleBtnStyle = (active: boolean): React.CSSProperties => ({
            ...FOOTER_BTN,
            padding: '0 10px',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            border: `1px solid ${active ? selectAccent : color.hairline}`,
            background: active ? selectSoft : color.canvas,
            color: active ? selectSoftInk : color.body,
            fontWeight: active ? 600 : 500,
            cursor: 'pointer',
          });
          return (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              <span aria-hidden style={{ width: 1, height: 14, background: color.hairline }} />
              <button
                ref={recTriggerRef}
                type="button"
                data-testid="picker-rec-toggle"
                aria-expanded={recOpen}
                aria-haspopup="dialog"
                aria-label={`一键加入 ${recs.matrix.length} 款对标竞品`}
                className={recOpen ? undefined : 'lpl-pk-ghost'}
                onClick={() => {
                  suppressRecHoverRef.current = true;
                  applyRecs([...recs.matrix]);
                }}
                onMouseEnter={() => {
                  if (suppressRecHoverRef.current) return;
                  setRecMode((cur) => (cur === 'auto' ? cur : 'hover'));
                }}
                onMouseLeave={() => {
                  suppressRecHoverRef.current = false;
                  setRecMode((cur) => (cur === 'hover' ? null : cur));
                }}
                style={toggleBtnStyle(recOpen)}
              >
                <PlusOutlined aria-hidden style={{ fontSize: 10 }} />
                <span>加入对标<span className="tnum" style={{ ...NUM, marginLeft: 3 }}>({recs.matrix.length})</span></span>
              </button>
            </span>
          );
        })()}
        <span style={{ flex: '1 1 8px' }} />
        <button type="button" data-testid="picker-clear" onClick={clearDraft} disabled={multiMain ? pendingMains.length === 0 : !count} className="lpl-pk-ghost" style={{ ...FOOTER_BTN, opacity: multiMain ? (pendingMains.length ? 1 : 0.5) : count ? 1 : 0.5, cursor: multiMain ? (pendingMains.length ? 'pointer' : 'not-allowed') : count ? 'pointer' : 'not-allowed' }}>清空</button>
        <button type="button" data-testid="picker-apply" onClick={apply} disabled={!draft.main} title={draft.main ? undefined : '先选 1 个主关注品'} className={draft.main ? 'lpl-pk-primary' : undefined} style={{ ...FOOTER_PRIMARY, opacity: draft.main ? 1 : 0.5, cursor: draft.main ? 'pointer' : 'not-allowed' }}>
          {target === 'new' ? (pendingMains.length > 1 ? `添加 ${pendingMains.length} 个产品组` : '添加产品组') : '应用产品组'}
        </button>
      </div>
      {recMode && draft.main && !multiMain && recs.matrix.length > 0 && (
        <RecommendPopover
          key={selKey(draft.main)}
          mode={recMode}
          draft={draft}
          recs={recs}
          currency={state.currency}
          industry={industry}
          countryCode={countryCode}
          placement="footer"
          anchorLeft={recAnchor.left}
          caretLeft={recAnchor.caretLeft}
          bottomOffset={recAnchor.bottomOffset}
          onApply={applyRecs}
          onClose={() => { setRecMode(null); }}
        />
      )}
    </>
  );

  return (
    <div ref={panelBodyRef} style={{ position: 'relative', minWidth: 0 }}>
      {header}
      {body}
      <SaveTemplateDialog
        dialog={saveDialog}
        combos={saveCombos}
        currency={state.currency}
        onChangeValue={(v) => setSaveDialog((d) => (d ? { ...d, value: v, nameDirty: true } : d))}
        onToggleGroup={(id, checked) => {
          if (!saveDialog) return;
          const cur = new Set(saveDialog.selectedIds);
          if (checked) cur.add(id);
          else cur.delete(id);
          updateDialogSelection(saveDialog.allCards.filter((c) => cur.has(c.id)).map((c) => c.id));
        }}
        onSelectAllGroups={() => saveDialog && updateDialogSelection(saveDialog.allCards.map((c) => c.id))}
        onOnlyFirstGroup={() => saveDialog && saveDialog.allCards[0] && updateDialogSelection([saveDialog.allCards[0].id])}
        onOk={confirmSave}
        onCancel={() => setSaveDialog(null)}
      />
    </div>
  );
}

