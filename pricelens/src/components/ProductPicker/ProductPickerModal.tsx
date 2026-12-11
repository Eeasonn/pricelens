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
import { App, Checkbox, ConfigProvider, Input, Modal, Segmented, Select } from 'antd';
import { CloseOutlined, LeftOutlined, PartitionOutlined, QuestionCircleOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import { useConfigVersion } from '../../state/benchmark';
import { INDUSTRY_LABELS, INDUSTRY_ORDER, industriesOfCountry } from '../../dataModel/scope';
import { currentPricesByGroup } from '../../dataModel/tierPrice';
import type { Industry } from '../../dataModel/types';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import BrandDot, { brandLabelOf, modelNameWithoutBrand } from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf, ownBrand } from '../ProductCascader/tree';
import { filterBarTheme } from '../FilterBar';
import { PANEL_Z, POPOVER_Z, captureFocusRestore, innerLayerOpen, panelBoxOf, useTopEscClose, useTreeData } from './pickerBits';
import { PANEL_EXIT_MS, prefersReducedMotion } from '../../theme/motion';
import { brandColor, color, font, radius, selectAccent, selectSoft, selectSoftInk, shadow } from '../../theme/tokens';
import { TEMPLATE_CAP, comboSignature, defaultTemplateName, readCombosOf, readCombosSnapshot, writeCombosOf, type StoredCombo } from './combos';
import { groupsFromBenchmark } from '../../state/benchmark';
import { columnsOf } from '../../chart/PriceTrend/columnsModel';
import { isHuaweiModel, remapMainsForScope, selKey } from '../../state/mainSelection';
import { useSlotUi } from './slotUi';
import usePageViewState from '../../state/usePageViewState';
import { clearMainsUndo, recordMainsChange } from './mainsUndo';
import { getMainsUndo, mainsSignatureOf, undoMains } from './mainsUndoStore';
import GroupCardList, { listCardsOf, mainsListSig, type SplitBannerState } from './GroupCardList';
import { groupDisplayName, groupItemsOf, normalizeGroupAnchor, splitSelectionsByBenchmark } from './groupSplit';
import { cascadeFrameOf } from './ProductCascade';
import TierBoardView, { COMP_PAGE_SIZE } from './TierBoardView';
import { tierColumnBrands } from './tierBoard';
import ProductCascade, { tierFilterOptions } from './ProductCascade';
import { G, contentHeightOf } from './pickerGeometry';
import {
  cardFromDraft,
  draftCount,
  draftOfCard,
  emptyDraft,
  swapDraftConfig,
  type Draft,
} from './recommend';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
type Mode = 'tier' | 'product';
/** 列表态面板最小宽（2026-12-10 Eason：不要自适应过窄，最小宽度放宽至 560px，窄视口兜底 100vw - 48） */
const LIST_MIN_W = 560;
/** 首次进入选品工作区时的「自动带出对标」图文轻提示已读键 */
export const WS_AUTO_BENCH_TIP_KEY = 'LPL3.ui.wsAutoBenchTipV4';
/** 首次触发「按我司对标拆为 K 组」时的迷你多图图文轻提示已读键 */
export const WS_SPLIT_TIP_KEY = 'LPL3.ui.wsSplitTipV1';
/** 精细化使用引导控制选品浮窗开关与子态的自定义事件 */
export const PICKER_TOUR_CONTROL_EVENT = 'lpl:picker-tour-control';
/** 选品浮窗向交互式使用引导同步实时状态（用于用户真点击后自动推进引导） */
export const PICKER_TOUR_STATE_EVENT = 'lpl:picker-tour-state';

export interface PickerTourControlDetail {
  open: boolean;
  view?: 'list' | 'ws';
}

export interface PickerTourStateDetail {
  open: boolean;
  view: 'list' | 'ws';
  groupCount: number;
  draftCount: number;
  hasPendingChanges: boolean;
  justApplied?: boolean;
}

function emitPickerTourState(detail: PickerTourStateDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<PickerTourStateDetail>(PICKER_TOUR_STATE_EVENT, { detail }));
}

function isWsBenchTipSeen(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(WS_AUTO_BENCH_TIP_KEY) === '1';
  } catch {
    return false;
  }
}

function markWsBenchTipSeen(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(WS_AUTO_BENCH_TIP_KEY, '1');
  } catch {
    /* 静默兜底 */
  }
}

function isWsSplitTipSeen(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(WS_SPLIT_TIP_KEY) === '1';
  } catch {
    return false;
  }
}

function markWsSplitTipSeen(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(WS_SPLIT_TIP_KEY, '1');
  } catch {
    /* 静默兜底 */
  }
}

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
  /** 编辑态面板宽 = 最小宽 980 vs 四列内容宽（2026-12-01 深夜 Eason：下拉窗口各栏宽度自适应，不要显示不下） */
  const panelW = useMemo(() => Math.max(G.panelW, cascadeFrameOf(flyTree, filterState.currency).total + 2 * G.panelPadX), [flyTree, filterState.currency]);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  /** 面板当前是列表态还是编辑态放在外壳：两态定宽规则不同（列表态随内容收缩，编辑态用宽栏），落位要知道现在是哪一态 */
  const [view, setView] = useState<'list' | 'ws'>('list');
  const [pos, setPos] = useState<{ left: number; top: number; maxH: number; contentH: number; width?: number } | null>(null);
  const didFocusRef = useRef(false);
  // 退场动画：open 变假先挂 .lpl-fade-out 播 140ms 淡出再卸载；减少动态效果时瞬时
  const [renderState, setRenderState] = useState<'closed' | 'open' | 'closing'>('closed');
  useEffect(() => {
    if (open) {
      setRenderState('open');
      return;
    }
    setRenderState((s) => (s === 'open' ? 'closing' : s));
  }, [open]);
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
    emitPickerTourState({ open: false, view: 'list', groupCount: 0, draftCount: 0, hasPendingChanges: false, justApplied: true });
  }, [onOpenChange]);
  const handleDiscardClose = useCallback((): void => {
    closeReasonRef.current = 'discard';
    onOpenChange(false);
    emitPickerTourState({ open: false, view: 'list', groupCount: 0, draftCount: 0, hasPendingChanges: false, justApplied: false });
  }, [onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent): void => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      if (anchorRef.current?.contains(t)) return;
      if (t.closest('[data-lpl-picker-panel]')) return;
      if (t.closest('[data-testid="onboarding-tour"], .ant-popover, .ant-select-dropdown, .ant-dropdown, .ant-modal, .ant-modal-mask, .ant-message')) return;
      if (commitAndCloseRef.current) commitAndCloseRef.current();
      else handleCommitClose();
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open, handleCommitClose]);

  // 精细化使用引导联动：按需展开选品浮窗（列表态 / 工作区）或在结束时无损收起
  const tourRequestedViewRef = useRef<'list' | 'ws' | null>(null);
  useEffect(() => {
    const onTourControl = (ev: Event): void => {
      const detail = (ev as CustomEvent<PickerTourControlDetail>).detail;
      if (!detail) return;
      if (!detail.open) {
        tourRequestedViewRef.current = null;
        if (discardAndCloseRef.current) discardAndCloseRef.current();
        else handleDiscardClose();
        return;
      }
      if (!open) {
        tourRequestedViewRef.current = detail.view ?? 'list';
        onOpenChange(true);
      }
    };
    window.addEventListener(PICKER_TOUR_CONTROL_EVENT, onTourControl);
    return () => window.removeEventListener(PICKER_TOUR_CONTROL_EVENT, onTourControl);
  }, [open, onOpenChange, handleDiscardClose]);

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
          tabIndex={-1}
          style={{
            position: 'fixed',
            left: pos?.left,
            top: pos?.top,
            // 列表态：宽 = 内容自适应（max-content），最小 560px、上限 760px / 100vw − 48；编辑态：max(panelW, 四列内容宽 + 32)
            width: view === 'list' ? 'max-content' : `min(${panelW}px, calc(100vw - 48px))`,
            maxWidth: view === 'list' ? 'min(760px, calc(100vw - 48px))' : 'calc(100vw - 48px)',
            minWidth: view === 'list' ? `min(${LIST_MIN_W}px, calc(100vw - 48px))` : undefined,
            maxHeight: pos?.maxH,
            overflowY: 'auto',
            overflowX: 'hidden',
            zIndex: PANEL_Z,
            background: color.canvas,
            borderRadius: radius.modal,
            border: `1px solid ${color.hairline}`,
            boxShadow: shadow.l5,
            boxSizing: 'border-box',
            transformOrigin: 'top left',
          }}
        >
          <PickerPanel
            contentH={pos?.contentH ?? G.contentH}
            onClose={handleDiscardClose}
            onCommitClose={handleCommitClose}
            undoRef={undoRef}
            commitAndCloseRef={commitAndCloseRef}
            discardAndCloseRef={discardAndCloseRef}
            commitOnlyRef={commitOnlyRef}
            view={view}
            onViewChange={setView}
            tourRequestedViewRef={tourRequestedViewRef}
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
        {selectedCards.length === 0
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
              包含产品组（已选 {selectedCards.length} / {dialog.allCards.length} 组）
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
              const customName = card.label?.trim();
              const title = customName || (card.main ? modelNameWithoutBrand(mainBrand!, modelNameOf(card.main.modelId)) : `产品组 ${i + 1}`);
              const cfg = !customName && card.main ? configTextOf(card.main.romram) : '';
              const totalItems = (card.main ? 1 : 0) + card.compares.length;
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
                    aria-label={`选择产品组 ${groupDisplayName(card)}`}
                    onChange={(e) => onToggleGroup(card.id, e.target.checked)}
                  />
                  {!customName && mainBrand && <BrandDot brand={mainBrand} />}
                  <span style={{ fontWeight: 600, color: color.ink, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {!customName && mainBrand ? `${brandLabelOf(mainBrand)} ` : ''}{title}
                  </span>
                  {cfg && <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.body, flexShrink: 0 }}>{cfg}</span>}
                  <span className="tnum" style={{ ...NUM, marginLeft: 'auto', fontSize: 11, color: color.mute, flexShrink: 0 }}>
                    共 {totalItems} 款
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

/** 编辑对象行的草稿 chip：彻底去「主 / vs」层级，全部已选产品平权呈现 */
function DraftChips({ draft, onRemove }: { draft: Draft; onRemove: (sel: ProductSelection) => void }) {
  const all = [draft.main, ...draft.comps].filter((s): s is ProductSelection => s != null);
  if (all.length === 0) return <span style={{ fontSize: 12, color: color.mute }}>尚未选择 · 勾选任意产品或点左侧档位 / 品牌全选</span>;
  const MAX_SHOWN = 4;
  const chipNode = (s: ProductSelection) => {
    const brand = brandOfModel(s.modelId);
    const spec = configTextOf(s.romram);
    const fullTitle = `${brandLabelOf(brand)} ${modelNameWithoutBrand(brand, modelNameOf(s.modelId))} ${spec}`.trim();
    return (
      <span
        key={selKey(s)}
        data-testid="draft-chip"
        style={{
          height: 22,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          padding: '0 2px 0 6px',
          borderRadius: 999,
          background: color.canvasSoft2,
          minWidth: 0,
          flex: '0 1 auto',
          maxWidth: 260,
        }}
      >
        <BrandDot brand={brand} size={6} />
        <span title={fullTitle} className="lpl-ellipsis" style={{ fontSize: 11, color: color.ink }}>
          {modelNameWithoutBrand(brand, modelNameOf(s.modelId))}
        </span>
        {spec && (
          <span
            data-testid="draft-chip-config"
            className="tnum"
            style={{ ...NUM, fontSize: 10.5, color: color.mute, flexShrink: 0, whiteSpace: 'nowrap' }}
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
      {all.slice(0, MAX_SHOWN).map(chipNode)}
      {all.length > MAX_SHOWN && <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute, flex: 'none' }}>+{all.length - MAX_SHOWN}</span>}
    </span>
  );
}

/** 底栏「自动带出对标」的简洁图文提示体（首次进入筛选工作区自动浮现；日常悬停复现同一图示） */
function AutoBenchTipBody({
  autoBench,
  firstTime = false,
  onDismiss,
  onTurnOff,
}: {
  autoBench: boolean;
  firstTime?: boolean;
  onDismiss?: () => void;
  onTurnOff?: () => void;
}) {
  const statusLabel = firstTime ? '已默认开启' : autoBench ? '已开启' : '已关闭';
  const checkIcon = (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden style={{ flexShrink: 0, display: 'block' }}>
      <rect width="12" height="12" rx="3" fill={selectAccent} />
      <path d="M3.2 6.1L5.1 8L8.8 4.2" fill="none" stroke={color.onPrimary} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span
          aria-hidden
          style={{
            width: 6,
            height: 6,
            borderRadius: 999,
            background: autoBench ? selectAccent : color.hairlineStrong,
            flexShrink: 0,
          }}
        />
        <span style={{ fontSize: 12, fontWeight: 600, color: color.ink }}>自动带出对标</span>
        <span
          style={{
            fontSize: 11,
            lineHeight: '16px',
            padding: '0 6px',
            borderRadius: 999,
            background: autoBench ? selectSoft : color.canvasSoft2,
            color: autoBench ? selectSoftInk : color.mute,
            fontWeight: 500,
          }}
        >
          {statusLabel}
        </span>
        {firstTime && onDismiss && (
          <button
            type="button"
            aria-label="关闭说明"
            onClick={onDismiss}
            className="lpl-pk-ghost"
            style={{
              marginLeft: 'auto',
              width: 20,
              height: 20,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: 'none',
              borderRadius: radius.control,
              background: 'transparent',
              color: color.mute,
              cursor: 'pointer',
              padding: 0,
            }}
          >
            <CloseOutlined aria-hidden style={{ fontSize: 10 }} />
          </button>
        )}
      </div>
      {/* 图示：勾选我司型号 → 自动带出官方对标竞品 */}
      <div
        aria-hidden
        data-testid="ws-auto-bench-schematic"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '7px 8px',
          borderRadius: radius.control,
          border: `1px solid ${color.hairline}`,
          background: color.canvasSoft,
        }}
      >
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '2px 7px',
            borderRadius: radius.control,
            border: `1px solid ${color.hairline}`,
            background: color.canvas,
            fontSize: 11,
            fontWeight: 500,
            color: color.ink,
            whiteSpace: 'nowrap',
          }}
        >
          {checkIcon}
          <span style={{ width: 6, height: 6, borderRadius: 999, background: brandColor.HUAWEI }} />
          我司产品
        </span>
        <svg width="24" height="12" viewBox="0 0 24 12" style={{ flexShrink: 0, display: 'block' }}>
          <path d="M1 6H21M17 2.5L21 6L17 9.5" fill="none" stroke={selectAccent} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '2px 7px',
            borderRadius: radius.control,
            border: `1px solid ${selectAccent}`,
            background: selectSoft,
            fontSize: 11,
            fontWeight: 500,
            color: selectSoftInk,
            whiteSpace: 'nowrap',
          }}
        >
          {checkIcon}
          <span style={{ display: 'inline-flex', alignItems: 'center' }}>
            <span style={{ width: 6, height: 6, borderRadius: 999, background: brandColor.APPLE }} />
            <span style={{ width: 6, height: 6, borderRadius: 999, background: brandColor.SAMSUNG, marginLeft: -2, boxShadow: `0 0 0 1px ${selectSoft}` }} />
          </span>
          对标竞品
        </span>
      </div>
      <div style={{ fontSize: 11.5, lineHeight: '17px', color: color.body }}>
        多选我司自动带竞品，点此可切手动
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, lineHeight: '17px', color: color.body }}>
        <span
          aria-hidden
          style={{
            height: 18,
            padding: '0 6px',
            borderRadius: radius.control,
            border: `1px solid ${selectAccent}`,
            background: selectSoft,
            color: selectSoftInk,
            fontSize: 10.5,
            fontWeight: 500,
            display: 'inline-flex',
            alignItems: 'center',
            flexShrink: 0,
            whiteSpace: 'nowrap',
          }}
        >
          对标
        </span>
        <span>悬停行尾，单品微调带入或取消</span>
      </div>
      {firstTime && onDismiss && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, marginTop: 2 }}>
          {onTurnOff && (
            <button
              type="button"
              data-testid="ws-auto-bench-guide-turn-off"
              onClick={onTurnOff}
              className="lpl-pk-ghost"
              style={{
                height: 24,
                padding: '0 9px',
                borderRadius: radius.control,
                border: `1px solid ${color.hairline}`,
                background: color.canvas,
                color: color.body,
                font: 'inherit',
                fontSize: 12,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              关闭自动对标
            </button>
          )}
          <button
            type="button"
            data-testid="ws-auto-bench-guide-ok"
            onClick={onDismiss}
            style={{
              height: 24,
              padding: '0 10px',
              borderRadius: radius.control,
              border: `1px solid ${color.ink}`,
              background: color.ink,
              color: color.onPrimary,
              font: 'inherit',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            保持开启
          </button>
        </div>
      )}
    </div>
  );
}

const MINI_CURVE_OWN = [
  'M3 16 L22 14 L44 10 L66 12 L84 7',
  'M3 12 L24 15 L45 11 L65 8 L84 10',
  'M3 17 L24 12 L46 14 L67 9 L84 6',
] as const;
const MINI_CURVE_CMP = [
  'M3 9 L22 11 L44 15 L66 16 L84 14',
  'M3 18 L24 17 L45 14 L65 15 L84 13',
  'M3 10 L24 8 L46 11 L67 14 L84 13',
] as const;

/** 底栏「按我司对标拆为 K 组」图文轻提示体：以 2–3 张真实命名迷你小图直观展示拆出的图表数量 */
function SplitTipBody({
  groups,
  ownCount,
  firstTime = false,
  onDismiss,
  onApplySplit,
}: {
  groups: readonly MainProduct[];
  ownCount: number;
  firstTime?: boolean;
  onDismiss?: () => void;
  onApplySplit?: () => void;
}) {
  const visible = groups.slice(0, 3);
  const extraCount = groups.length - visible.length;
  const cols = visible.length >= 3 ? 3 : 2;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span
          aria-hidden
          style={{
            width: 6,
            height: 6,
            borderRadius: 999,
            background: selectAccent,
            flexShrink: 0,
          }}
        />
        <span style={{ fontSize: 12, fontWeight: 600, color: color.ink }}>按我司对标拆组</span>
        <span
          className="tnum"
          style={{
            ...NUM,
            fontSize: 11,
            lineHeight: '16px',
            padding: '0 6px',
            borderRadius: 999,
            background: selectSoft,
            color: selectSoftInk,
            fontWeight: 600,
            whiteSpace: 'nowrap',
          }}
        >
          拆出 {groups.length} 张小图
        </span>
        {firstTime && onDismiss && (
          <button
            type="button"
            aria-label="关闭拆组说明"
            onClick={onDismiss}
            className="lpl-pk-ghost"
            style={{
              marginLeft: 'auto',
              width: 20,
              height: 20,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: 'none',
              borderRadius: radius.control,
              background: 'transparent',
              color: color.mute,
              cursor: 'pointer',
              padding: 0,
            }}
          >
            <CloseOutlined aria-hidden style={{ fontSize: 10 }} />
          </button>
        )}
      </div>
      {/* 图文示意：2 或 3 张并排迷你走势小图，直接标出即将拆出的组名与竞品数 */}
      <div
        data-testid="ws-split-schematic"
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          gap: 6,
        }}
      >
        {visible.map((g, idx) => {
          const isUngrouped = g.label === '未分组';
          const items = groupItemsOf(g);
          const title = groupDisplayName(g);
          const shortTitle = isUngrouped ? title : title.replace(/^huawei\s+/i, '');
          const sub = isUngrouped
            ? `散选 ${items.length} 款`
            : g.compares.length > 0
              ? `含 ${g.compares.length} 竞品`
              : '单品走势';
          return (
            <div
              key={g.id || idx}
              data-testid="ws-split-mini-chart"
              style={{
                padding: '6px 7px',
                borderRadius: radius.control,
                border: `1px solid ${isUngrouped ? color.hairline : 'rgba(0, 112, 243, 0.28)'}`,
                background: isUngrouped ? color.canvasSoft : color.canvas,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                minWidth: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                <span
                  aria-hidden
                  style={{
                    width: 5,
                    height: 5,
                    borderRadius: 999,
                    background: isUngrouped ? color.mute : brandColor.HUAWEI,
                    flexShrink: 0,
                  }}
                />
                <span className="lpl-ellipsis" title={title} style={{ fontSize: 10.5, fontWeight: 600, color: color.ink }}>
                  {shortTitle}
                </span>
              </div>
              <svg
                width="100%"
                height="24"
                viewBox="0 0 88 24"
                aria-hidden
                style={{ display: 'block', background: color.canvasSoft, borderRadius: 4 }}
              >
                <line x1="2" y1="8" x2="86" y2="8" stroke={color.hairline} strokeWidth="0.7" strokeDasharray="2 2" />
                <line x1="2" y1="16" x2="86" y2="16" stroke={color.hairline} strokeWidth="0.7" strokeDasharray="2 2" />
                {!isUngrouped && (
                  <path
                    d={MINI_CURVE_OWN[idx % MINI_CURVE_OWN.length]}
                    fill="none"
                    stroke={brandColor.HUAWEI}
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
                {(g.compares.length > 0 || isUngrouped) && (
                  <path
                    d={MINI_CURVE_CMP[idx % MINI_CURVE_CMP.length]}
                    fill="none"
                    stroke={selectAccent}
                    strokeWidth="1.35"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
              </svg>
              <span className="tnum lpl-ellipsis" style={{ ...NUM, fontSize: 10, color: color.mute }}>
                {sub}
              </span>
            </div>
          );
        })}
      </div>
      {extraCount > 0 && (
        <div className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute }}>
          另有 {extraCount} 张小图（{groups.slice(3).map((g) => (g.label === '未分组' ? '未分组' : groupDisplayName(g).replace(/^huawei\s+/i, ''))).join('、')}）
        </div>
      )}
      <div style={{ fontSize: 11.5, lineHeight: '17px', color: color.body }}>
        已选 <strong className="tnum" style={{ ...NUM, color: color.ink }}>{ownCount}</strong> 款我司，一键拆为{' '}
        <strong className="tnum" style={{ ...NUM, color: selectSoftInk }}>{groups.length}</strong> 张独立对比图（回列表可核对或撤回，点「应用」生效）
      </div>
      {firstTime && onDismiss && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, marginTop: 2 }}>
          <button
            type="button"
            data-testid="ws-split-guide-ok"
            onClick={onDismiss}
            className="lpl-pk-ghost"
            style={{
              height: 24,
              padding: '0 9px',
              borderRadius: radius.control,
              border: `1px solid ${color.hairline}`,
              background: color.canvas,
              color: color.body,
              font: 'inherit',
              fontSize: 12,
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            知道了
          </button>
          {onApplySplit && (
            <button
              type="button"
              data-testid="ws-split-guide-apply"
              onClick={onApplySplit}
              style={{
                height: 24,
                padding: '0 10px',
                borderRadius: radius.control,
                border: `1px solid ${color.ink}`,
                background: color.ink,
                color: color.onPrimary,
                font: 'inherit',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              立即拆为 {groups.length} 组
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const FOOTER_BTN: React.CSSProperties = { height: 28, padding: '0 12px', border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvas, color: color.ink, font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap' };
const FOOTER_PRIMARY: React.CSSProperties = { ...FOOTER_BTN, border: `1px solid ${color.ink}`, background: color.ink, color: color.onPrimary, fontWeight: 600 };

export function PickerPanel({
  contentH,
  onClose,
  onCommitClose,
  undoRef,
  commitAndCloseRef,
  discardAndCloseRef,
  commitOnlyRef,
  view,
  onViewChange,
  tourRequestedViewRef,
}: {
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
  tourRequestedViewRef?: React.MutableRefObject<'list' | 'ws' | null>;
}) {
  const { state, actions } = useFilters();
  const configVersion = useConfigVersion();
  const { fullTree } = useTreeData();
  const { activeId, targetGroupId, setActiveId, setTargetGroupId, mergeView } = useSlotUi();
  const industry = state.industry;
  const countryCode = state.countryCode;
  const platform = state.platform;
  const byGroup = useMemo(() => currentPricesByGroup(industry, countryCode, platform), [industry, countryCode, platform, configVersion]);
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

  // ---- 视图状态（列表 / 编辑在外壳；setView 只是传入函数的别名）----
  const setView = onViewChange;
  const [target, setTarget] = useState<string | 'new' | null>(null);
  const [mode, setMode] = useState<Mode>('tier');
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'price' | 'name'>('price');
  const [tier, setTier] = useState('');
  /** 每一列的品牌（第 1 列默认我司；非华为时华为自动置于第 2 列） */
  const [colBrands, setColBrands] = useState<string[]>(() => tierColumnBrands(fullTree.map((b) => b.key), ownBrand(), ownBrand()));
  const [compPage, setCompPage] = useState(0);
  const [compPageSeq, setCompPageSeq] = useState(0);
  /** 底栏「自动带出对标」开关（2026-12-11 默认开启，记住本会话偏好；开启瞬间回溯补齐当前已选品对标，勾选期间实时联动） */
  const [autoBench, setAutoBench] = usePageViewState<boolean>('picker.autoBench', () => true);
  /** 首次进入工作区时的「自动带出对标」轻量说明气泡 */
  const [benchTipOpen, setBenchTipOpen] = useState(false);
  /** 非首次时的悬停图文说明（与首次说明共用同一张纯白高不透明浮卡） */
  const [benchHoverOpen, setBenchHoverOpen] = useState(false);
  const benchHoverTimerRef = useRef<number | null>(null);
  const scheduleBenchHover = useCallback((next: boolean): void => {
    if (benchHoverTimerRef.current != null) {
      window.clearTimeout(benchHoverTimerRef.current);
      benchHoverTimerRef.current = null;
    }
    benchHoverTimerRef.current = window.setTimeout(() => {
      benchHoverTimerRef.current = null;
      setBenchHoverOpen(next);
    }, next ? 160 : 100);
  }, []);
  useEffect(() => () => {
    if (benchHoverTimerRef.current != null) window.clearTimeout(benchHoverTimerRef.current);
  }, []);
  /** 首次选出 ≥2 款我司触发「按我司对标拆为 K 组」时的迷你多图自动说明气泡 */
  const [splitTipOpen, setSplitTipOpen] = useState(false);
  /** 非首次悬停「按我司对标拆为 K 组」时的纯白高不透明多图预览 */
  const [splitHoverOpen, setSplitHoverOpen] = useState(false);
  const splitHoverTimerRef = useRef<number | null>(null);
  const scheduleSplitHover = useCallback((next: boolean): void => {
    if (splitHoverTimerRef.current != null) {
      window.clearTimeout(splitHoverTimerRef.current);
      splitHoverTimerRef.current = null;
    }
    splitHoverTimerRef.current = window.setTimeout(() => {
      splitHoverTimerRef.current = null;
      setSplitHoverOpen(next);
    }, next ? 150 : 100);
  }, []);
  useEffect(() => () => {
    if (splitHoverTimerRef.current != null) window.clearTimeout(splitHoverTimerRef.current);
  }, []);
  /** 工作区「按我司对标拆为 K 组」回写列表后的底栏撤回条状态 */
  const [wsSplitBanner, setWsSplitBanner] = useState<SplitBannerState | null>(null);
  const panelBodyRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  /** 新建产品组后 +1：列表滚到底，让加在末尾的新组入眼 */
  const [revealSeq, setRevealSeq] = useState(0);
  const [saveDialog, setSaveDialog] = useState<SaveDialogState | null>(null);
  const targetCard = target != null && target !== 'new' ? mains.find((c) => c.id === target) ?? null : null;
  const count = draftCount(draft);

  // 换产业 / 换国 → 回列表（草稿随旧范围失效），旧口径的撤销条目作废。
  const scopeSeenRef = useRef(`${countryCode}|${industry}`);
  useEffect(() => {
    const key = `${countryCode}|${industry}`;
    if (scopeSeenRef.current === key) return;
    scopeSeenRef.current = key;
    setView('list');
    setBenchTipOpen(false);
    setWsSplitBanner(null);
    setStagedMains(liveMains);
    clearMainsUndo();
  }, [industry, countryCode, liveMains]);

  const dismissBenchTip = useCallback((): void => {
    markWsBenchTipSeen();
    setBenchTipOpen(false);
  }, []);
  const turnOffAndDismissBenchTip = useCallback((): void => {
    setAutoBench(false);
    markWsBenchTipSeen();
    setBenchTipOpen(false);
  }, [setAutoBench]);
  const dismissSplitTip = useCallback((): void => {
    markWsSplitTipSeen();
    setSplitTipOpen(false);
  }, []);
  useTopEscClose(benchTipOpen, dismissBenchTip);
  useTopEscClose(splitTipOpen, dismissSplitTip);

  // 向交互式使用引导同步当前浮窗视图、组数与勾选数（用户真实点击时实时推进引导）
  useEffect(() => {
    emitPickerTourState({
      open: true,
      view,
      groupCount: stagedMains.length,
      draftCount: count,
      hasPendingChanges,
    });
  }, [view, stagedMains.length, count, hasPendingChanges]);

  // 首次进入工作区时自动展开一次「自动带出对标」轻量说明（若全局新手引导正打开则避让）
  useEffect(() => {
    if (view !== 'ws') {
      setBenchTipOpen(false);
      setBenchHoverOpen(false);
      return;
    }
    if (isWsBenchTipSeen()) return;
    if (typeof document !== 'undefined' && document.querySelector('[data-testid="onboarding-tour"]')) return;
    const t = window.setTimeout(() => {
      if (isWsBenchTipSeen()) return;
      if (typeof document !== 'undefined' && document.querySelector('[data-testid="onboarding-tour"]')) return;
      setBenchTipOpen(true);
    }, 180);
    return () => window.clearTimeout(t);
  }, [view]);

  const allDraftSels = useMemo(
    () => [draft.main, ...draft.comps].filter((s): s is ProductSelection => s != null),
    [draft.main, draft.comps],
  );
  const draftKeySet = useMemo(() => new Set(allDraftSels.map(selKey)), [allDraftSels]);
  /** 草稿内已选我司产品数与可按官方对标拆出的独立组（≥2 款我司时底栏主推「按我司对标拆为 K 组」回写列表） */
  const wsOwnCount = useMemo(
    () => allDraftSels.filter((s) => isHuaweiModel(s.modelId)).length,
    [allDraftSels],
  );
  const wsSplitGroups = useMemo(
    () => (wsOwnCount >= 2 ? splitSelectionsByBenchmark(allDraftSels, countryCode, platform) : null),
    [wsOwnCount, allDraftSels, countryCode, platform],
  );
  // 首次勾选 ≥2 款我司产品出现拆组按钮时，自动浮现一次带 2–3 张小图示意的图文说明（导览期间避让）
  const hasWsSplit = Boolean(wsSplitGroups && wsSplitGroups.length >= 2);
  useEffect(() => {
    if (view !== 'ws' || !hasWsSplit) {
      setSplitTipOpen(false);
      setSplitHoverOpen(false);
      return;
    }
    if (isWsSplitTipSeen()) return;
    if (typeof document !== 'undefined' && document.querySelector('[data-testid="onboarding-tour"]')) return;
    const t = window.setTimeout(() => {
      if (isWsSplitTipSeen()) return;
      if (typeof document !== 'undefined' && document.querySelector('[data-testid="onboarding-tour"]')) return;
      setBenchTipOpen(false);
      setSplitTipOpen(true);
    }, 160);
    return () => window.clearTimeout(t);
  }, [view, hasWsSplit]);
  /** 汇总当前草稿内「全部已选产品」的对标竞品全集（供矩阵高亮与跨页小蓝点提示使用） */
  const draftBench = useMemo(() => {
    const seen = new Set<string>();
    const allMatrix: ProductSelection[] = [];
    for (const sel of allDraftSels) {
      const bench = groupsFromBenchmark([sel], countryCode, platform);
      for (const b of bench) {
        const bk = selKey(b);
        if (seen.has(bk)) continue;
        seen.add(bk);
        allMatrix.push(b);
      }
    }
    const missing = allMatrix.filter((b) => !draftKeySet.has(selKey(b)));
    return { allMatrix, missing };
  }, [allDraftSels, draftKeySet, countryCode, platform]);
  const matrixModelIds = useMemo(() => new Set(draftBench.allMatrix.map((sel) => sel.modelId)), [draftBench.allMatrix]);
  const matrixByModelId = useMemo(() => {
    const map = new Map<string, ProductSelection>();
    for (const sel of draftBench.allMatrix) if (!map.has(sel.modelId)) map.set(sel.modelId, sel);
    return map;
  }, [draftBench.allMatrix]);
  const matrixSelKeys = useMemo(() => new Set(draftBench.allMatrix.map(selKey)), [draftBench.allMatrix]);
  const compBrandsOrder = colBrands.slice(1);
  const pagerHintPrev = allDraftSels.length > 0 && compBrandsOrder.slice(0, compPage * COMP_PAGE_SIZE).some((b) => draftBench.missing.some((s) => brandOfModel(s.modelId) === b));
  const pagerHintNext = allDraftSels.length > 0 && compBrandsOrder.slice((compPage + 1) * COMP_PAGE_SIZE).some((b) => draftBench.missing.some((s) => brandOfModel(s.modelId) === b));

  // ⌘Z：撤销上一步选品写入（与撤销条同一入口）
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
  // 列宽按当前币种的价格串留足（审计 D-23）
  const cascadeFrame = useMemo(() => cascadeFrameOf(fullTree, state.currency), [fullTree, state.currency]);
  // ---- 列表态：始终展示可编辑的产品组卡，与看板默认「产品组」呈现拉齐（底部「品牌 / 合并」只作数据归类视图切换）----
  const brandOrder = useMemo(() => fullTree.map((b) => b.key), [fullTree]);
  const cards = useMemo(() => listCardsOf(mains, 'compare', { industry, countryCode, brandOrder }), [mains, industry, countryCode, brandOrder]);

  // Esc 分层：弹窗 → 拆组/对标首次引导气泡 → 编辑态返回列表 → 关浮窗（外壳处理）
  useEffect(() => {
    if (view !== 'ws' && !benchTipOpen && !splitTipOpen) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || innerLayerOpen()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (splitTipOpen) {
        dismissSplitTip();
      } else if (benchTipOpen) {
        dismissBenchTip();
      } else if (view === 'ws') {
        setView('list');
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [view, benchTipOpen, splitTipOpen, dismissBenchTip, dismissSplitTip]);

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
    if (card) {
      setActiveId(card.id);
      setTargetGroupId(card.id);
    }
    const head = card?.main ? brandOfModel(card.main.modelId) : ownBrand();
    setColBrands(tierColumnBrands(fullTree.map((b) => b.key), head, ownBrand()));
    setView('ws');
  };
  // 精细化使用引导切换列表 / 工作区子态
  const openWorkspaceRef = useRef(openWorkspace);
  openWorkspaceRef.current = openWorkspace;
  useEffect(() => {
    const syncTourView = (desired: 'list' | 'ws' | null | undefined): void => {
      if (!desired) return;
      if (desired === 'ws' && view !== 'ws') {
        openWorkspaceRef.current('new', 'tier');
      } else if (desired === 'list' && view !== 'list') {
        setView('list');
      }
    };
    if (tourRequestedViewRef?.current) {
      const targetView = tourRequestedViewRef.current;
      tourRequestedViewRef.current = null;
      syncTourView(targetView);
    }
    const onTourControl = (ev: Event): void => {
      if (tourRequestedViewRef) tourRequestedViewRef.current = null;
      const detail = (ev as CustomEvent<PickerTourControlDetail>).detail;
      if (detail?.open && detail.view) syncTourView(detail.view);
    };
    window.addEventListener(PICKER_TOUR_CONTROL_EVENT, onTourControl);
    return () => window.removeEventListener(PICKER_TOUR_CONTROL_EVENT, onTourControl);
  }, [view, setView, tourRequestedViewRef]);
  const openCreate = (): void => {
    openWorkspace('new', 'tier');
  };
  /** 首列切换品牌：非华为品牌时华为默认置于后续第 1 列，并将竞品视口重置到首屏 */
  const assignBrand = (_colIndex: number, brand: string): void => {
    setColBrands(tierColumnBrands(fullTree.map((b) => b.key), brand, ownBrand()));
    setCompPage(0);
    setCompPageSeq((n) => n + 1);
  };
  const switchMode = (nextMode: Mode): void => {
    setMode(nextMode);
    if (nextMode === 'tier' && draft.main) {
      const mainBrand = brandOfModel(draft.main.modelId);
      setColBrands(tierColumnBrands(fullTree.map((b) => b.key), mainBrand, ownBrand()));
      setCompPage(0);
      setCompPageSeq((n) => n + 1);
    }
  };

  // ---- 编辑态动作（主视觉牵引到纯手动平权勾选；支持工具行「自动选中对标」与每品行内双向 +对标/✓对标） ----
  /** 把对标竞品作为普通手动选品并入草稿：
   *  2026-12-10 修复对标互斥 Bug：多款我司产品对标同一竞品的不同规格时（如 Watch GT 7 Pro 对标
   *  Galaxy Watch 9 44mm/蓝牙、Watch GT 7 对标 40mm/LTE），按「型号+规格」追加去重、绝不覆盖
   *  仍被其他已选产品引用的对标规格；仅当同型号在组内有且仅有一条「已不再被任何已选产品对标」的
   *  旧规格（例如单品从 41mm 切到 46mm 后遗留的旧对标）时，才原地替换为新对标规格。 */
  const mergeBenchmarksIntoDraft = (d: Draft, benchSels: readonly ProductSelection[], sourceSel?: ProductSelection): Draft => {
    let main = d.main;
    const comps = [...d.comps];
    const src: Draft['src'] = { ...d.src };
    if (sourceSel) {
      const sk = selKey(sourceSel);
      if (!main) {
        main = { ...sourceSel };
      } else if (selKey(main) !== sk && !comps.some((c) => selKey(c) === sk)) {
        comps.push({ ...sourceSel });
        src[sk] = 'manual';
      }
    }
    const allSources = [main, ...comps].filter((s): s is ProductSelection => s != null);
    const neededBenchKeys = new Set<string>();
    for (const s of allSources) {
      for (const b of groupsFromBenchmark([s], countryCode, platform)) neededBenchKeys.add(selKey(b));
    }
    const sourceKey = sourceSel ? selKey(sourceSel) : null;
    for (const b of benchSels) {
      const bk = selKey(b);
      const mainKey = main ? selKey(main) : null;
      if ((mainKey && bk === mainKey) || comps.some((c) => selKey(c) === bk)) continue;
      const sameIndices = comps.reduce<number[]>((acc, c, idx) => (c.modelId === b.modelId ? [...acc, idx] : acc), []);
      const orphanIndices = sameIndices.filter((idx) => !neededBenchKeys.has(selKey(comps[idx])));
      if (sameIndices.length === 1 && orphanIndices.length === 1 && !(main && main.modelId === b.modelId)) {
        const sameIdx = orphanIndices[0];
        const oldKey = selKey(comps[sameIdx]);
        delete src[oldKey];
        comps[sameIdx] = { ...b };
        src[bk] = 'manual';
      } else if (
        main
        && main.modelId === b.modelId
        && sameIndices.length === 0
        && mainKey !== sourceKey
        && !neededBenchKeys.has(mainKey!)
      ) {
        // 旧对标竞品在源主品取消勾选后被提拔到 draft.main 槽位时，同样原地替换为新对标规格
        main = { ...b };
      } else {
        comps.push({ ...b });
        src[bk] = 'manual';
      }
    }
    return { ...d, main, comps, src };
  };
  /** 从草稿移除指定的一批产品（protectKeys 中的产品永不被移除） */
  const removeKeysFromDraft = (d: Draft, removeKeys: ReadonlySet<string>, protectKeys?: ReadonlySet<string>): Draft => {
    const shouldDrop = (k: string): boolean => removeKeys.has(k) && !protectKeys?.has(k);
    const remainComps = d.comps.filter((c) => !shouldDrop(selKey(c)));
    if (d.main && shouldDrop(selKey(d.main))) {
      const [nextMain, ...rest] = remainComps;
      if (!nextMain) return emptyDraft();
      const nextSrc: Draft['src'] = {};
      for (const c of rest) nextSrc[selKey(c)] = d.src[selKey(c)] ?? 'manual';
      return { main: nextMain, comps: rest, src: nextSrc };
    }
    const nextSrc: Draft['src'] = {};
    for (const c of remainComps) nextSrc[selKey(c)] = d.src[selKey(c)] ?? 'manual';
    return { ...d, comps: remainComps, src: nextSrc };
  };
  /** 纯手动批量勾选 / 取消（全部 / 档位横行 / 品牌纵列 / 品牌×档位 / 级联品牌·系列·型号勾选） */
  const toggleMany = (sels: ProductSelection[], add: boolean): void => {
    if (benchTipOpen) dismissBenchTip();
    const keys = new Set(sels.map(selKey));
    if (!add) {
      setDraft((d) => removeKeysFromDraft(d, keys));
      return;
    }
    setDraft((d) => {
      const seen = new Set([d.main, ...d.comps].filter((x): x is ProductSelection => x != null).map(selKey));
      const fresh: ProductSelection[] = [];
      for (const item of sels) {
        const k = selKey(item);
        if (seen.has(k)) continue;
        seen.add(k);
        fresh.push({ ...item });
      }
      if (!fresh.length) return d;
      const main = d.main ?? fresh[0];
      const addedComps = d.main ? fresh : fresh.slice(1);
      const nextComps = [...d.comps, ...addedComps];
      const nextSrc: Draft['src'] = { ...d.src };
      for (const c of addedComps) nextSrc[selKey(c)] = 'manual';
      let next: Draft = { ...d, main, comps: nextComps, src: nextSrc };
      if (autoBench) {
        const autoBenches = fresh.flatMap((item) => groupsFromBenchmark([item], countryCode, platform));
        if (autoBenches.length > 0) next = mergeBenchmarksIntoDraft(next, autoBenches);
      }
      return next;
    });
  };
  /** 纯手动平权勾选 / 取消单个产品（开启「自动选中对标」时，勾选带对标的产品自动同步带出其对标竞品） */
  const toggleProduct = (sel: ProductSelection): void => {
    if (benchTipOpen) dismissBenchTip();
    const k = selKey(sel);
    setDraft((d) => {
      if (d.main && selKey(d.main) === k) {
        return removeKeysFromDraft(d, new Set([k]));
      }
      if (d.comps.some((c) => selKey(c) === k)) {
        return removeKeysFromDraft(d, new Set([k]));
      }
      let next: Draft = !d.main
        ? { main: { ...sel }, comps: [], src: {} }
        : { ...d, comps: [...d.comps, { ...sel }], src: { ...d.src, [k]: 'manual' } };
      if (autoBench) {
        const benches = groupsFromBenchmark([sel], countryCode, platform);
        if (benches.length > 0) next = mergeBenchmarksIntoDraft(next, benches);
      }
      return next;
    });
  };
  const bringBenchmarksFor = (sourceSel: ProductSelection, benchSels: ProductSelection[]): void => {
    if (benchTipOpen) dismissBenchTip();
    setDraft((d) => mergeBenchmarksIntoDraft(d, benchSels, sourceSel));
  };
  const removeBenchmarksFor = (sourceSel: ProductSelection, benchSels: ProductSelection[]): void => {
    if (benchTipOpen) dismissBenchTip();
    const dropKeys = new Set(benchSels.map(selKey));
    const protect = new Set([selKey(sourceSel)]);
    setDraft((d) => removeKeysFromDraft(d, dropKeys, protect));
  };
  /** 切换「自动带出对标」：由关 → 开瞬间立即回溯补齐当前草稿缺失的官方对标竞品；由开 → 关保留已选项不动 */
  const handleToggleAutoBench = (): void => {
    if (benchTipOpen) dismissBenchTip();
    if (!autoBench) {
      setAutoBench(true);
      setDraft((d) => {
        const currentItems = [d.main, ...d.comps].filter((s): s is ProductSelection => s != null);
        if (!currentItems.length) return d;
        const benches = currentItems.flatMap((item) => groupsFromBenchmark([item], countryCode, platform));
        return benches.length > 0 ? mergeBenchmarksIntoDraft(d, benches) : d;
      });
    } else {
      setAutoBench(false);
    }
  };
  /** 已选行换配置（保留次要属性；纯手动模型下换配置只就地更新该产品规格，不误删同组其余已选产品） */
  const swapConfig = (from: ProductSelection, to: ProductSelection): void => {
    setDraft((d) => {
      const manualSrc: Draft['src'] = { ...d.src };
      for (const c of d.comps) {
        const ck = selKey(c);
        if (!manualSrc[ck]) manualSrc[ck] = 'manual';
      }
      return swapDraftConfig({ ...d, src: manualSrc, matrixKeys: [] }, from, to, countryCode);
    });
  };
  const buildWorkspaceAppliedMains = (baseMains: MainProduct[]): { nextMains: MainProduct[]; undoLabel: string; revealed: boolean; nextTargetId?: string } | null => {
    const rawItems = [draft.main, ...draft.comps].filter((s): s is ProductSelection => s != null);
    if (!rawItems.length) return null;
    // 底层锚点优先放首款我司产品（供明细表默认价差基准）；无我司产品则取首款
    const anchored = normalizeGroupAnchor(rawItems);
    if (!anchored.main) return null;
    const anchoredDraft: Draft = {
      main: anchored.main,
      comps: anchored.compares,
      src: Object.fromEntries(anchored.compares.map((c) => [selKey(c), draft.src[selKey(c)] ?? 'manual'])),
      acceptedMatrix: false,
      matrixKeys: [],
    };
    const card = target === 'new' ? null : (baseMains.find((c) => c.id === target) ?? targetCard);
    if (target === 'new') {
      const created = cardFromDraft(null, anchoredDraft, countryCode, { autoBring: false });
      if (!created) return null;
      const nextMains = [...baseMains, created];
      return { nextMains, undoLabel: `已添加 ${groupDisplayName(created)}`, revealed: true };
    }
    if (card) {
      const updated = cardFromDraft(card, anchoredDraft, countryCode, { autoBring: false });
      if (!updated) return null;
      const finalCard: MainProduct = card.label?.trim() ? { ...updated, label: card.label.trim() } : updated;
      const nextMains = baseMains.map((c) => (c.id === card.id ? finalCard : c));
      return { nextMains, undoLabel: `已更新 ${groupDisplayName(finalCard)}`, revealed: false, nextTargetId: finalCard.id };
    }
    return null;
  };
  const apply = (): void => {
    if (splitTipOpen) dismissSplitTip();
    const res = buildWorkspaceAppliedMains(stagedMains);
    if (!res) return;
    const scope = { countryCode, industry };
    recordMainsChange(res.undoLabel, stagedMains, res.nextMains, scope);
    setWsSplitBanner(null);
    setStagedMains(res.nextMains);
    if (res.revealed) setRevealSeq((n) => n + 1);
    if (res.nextTargetId) setTargetGroupId(res.nextTargetId);
    setView('list');
  };
  const finishCommitClose = onCommitClose ?? onClose;
  /** 工作区「按我司对标拆为 K 组」（2026-12-11 Eason）：将多我司草稿拆为 K 个独立组写回产品组列表暂存态，
   *  回到列表态供预览改名或底栏一键撤回，最终由用户点击「应用」统一生效到看板。 */
  const applySplitToList = (): void => {
    if (!wsSplitGroups || wsSplitGroups.length < 2) return;
    if (splitTipOpen) dismissSplitTip();
    else markWsSplitTipSeen();
    setSplitHoverOpen(false);
    const scope = { countryCode, industry };
    const prevSnapshot = stagedMains;
    const rawNextMains = target === 'new'
      ? [...stagedMains, ...wsSplitGroups]
      : stagedMains.flatMap((c) => (c.id === target ? wsSplitGroups : [c]));
    const nextMains = remapMainsForScope(rawNextMains, countryCode, industry, platform) ?? rawNextMains;
    const ungrouped = wsSplitGroups.find((g) => g.label === '未分组');
    const ungroupedItems = ungrouped ? (ungrouped.main ? 1 : 0) + ungrouped.compares.length : 0;
    const benchGroups = ungrouped ? wsSplitGroups.length - 1 : wsSplitGroups.length;
    const label = ungrouped
      ? `已按对标拆分为 ${wsSplitGroups.length} 组（${benchGroups} 个对标组 + 未分组 ${ungroupedItems} 款）`
      : `已按对标拆分为 ${wsSplitGroups.length} 组`;
    recordMainsChange(label, prevSnapshot, nextMains, scope);
    setWsSplitBanner({
      totalGroups: wsSplitGroups.length,
      benchGroups,
      ungroupedItems,
      prevMains: prevSnapshot,
      afterSig: mainsListSig(nextMains),
    });
    setStagedMains(nextMains);
    if (target === 'new') setRevealSeq((n) => n + 1);
    else if (wsSplitGroups[0]) setTargetGroupId(wsSplitGroups[0].id);
    setView('list');
  };
  const commitMains = (includeWorkspaceDraft: boolean): void => {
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
    const finalSig = mainsSignatureOf(finalMains);
    const modeReset = (state.pickerMode ?? 'group') !== 'group';
    if (finalSig !== liveMainsSig || modeReset) {
      prevLiveMainsSigRef.current = finalSig;
      setStagedMains(finalMains);
      if (modeReset) {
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
  const handleDiscardClose = (): void => {
    if (hasPendingChanges) {
      setStagedMains(liveMains);
      clearMainsUndo();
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
  };

  // 存为模板（支持单组或勾选多组存成大模板）
  const saveCombos = readCombosSnapshot(industry);
  const openSaveDialog = (initialCards: MainProduct[]): void => {
    if (!initialCards.length) return;
    const selectedIds = initialCards.map((c) => c.id);
    const sig = comboSignature(initialCards);
    const existing = readCombosOf(industry).find((x) => comboSignature(x.cards) === sig);
    setSaveDialog({
      value: existing ? existing.label : defaultTemplateName(initialCards),
      allCards: mains,
      selectedIds,
      nameDirty: false,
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
    };
    writeCombosOf(industry, (idx >= 0 ? curCombos.map((c, i) => (i === idx ? entry : c)) : [entry, ...curCombos]).slice(0, TEMPLATE_CAP));
    message.success(`${idx >= 0 ? '已更新模板' : '已存为模板'}「${name}」`);
    setSaveDialog(null);
  };

  // 列表态顶栏精简为「产业切换 + 关闭」（显示视图「产品组 | 品牌 | 合并」只在图表工具栏保留；编辑态不显示顶栏）
  const header = view === 'list' && (
    <div data-testid="view-switch-row" style={{ boxSizing: 'border-box', height: G.headerH, display: 'flex', alignItems: 'center', gap: 12, padding: `0 12px 0 ${G.panelPadX}px`, borderBottom: `1px solid ${color.hairline}`, position: 'relative', flexShrink: 0 }}>
      <ConfigProvider theme={filterBarTheme}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, overflowX: 'auto', scrollbarWidth: 'none' }}>
          <Segmented
            aria-label="产业"
            value={industry}
            onChange={(v) => {
              const nextInd = v as Industry;
              if (nextInd === industry) return;
              if (hasPendingChanges) {
                prevLiveMainsSigRef.current = stagedMainsSig;
                actions.setMains(stagedMains);
              }
              actions.set({ industry: nextInd });
            }}
            options={industryOptions}
            size="small"
          />
        </div>
        <span style={{ flex: 1 }} />
        <button type="button" aria-label="关闭产业与产品" title="关闭（Esc）" className="lpl-pk-ghost" onClick={handleDiscardClose} style={{ width: 28, height: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: radius.control, background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0, padding: 0 }}>
          <CloseOutlined aria-hidden style={{ fontSize: 13 }} />
        </button>
      </ConfigProvider>
    </div>
  );

  const body = view === 'list' ? (
    <GroupCardList
      cards={cards}
      basis="compare"
      mains={stagedMains}
      onChangeMains={setStagedMains}
      onApply={handleListApply}
      hasPendingChanges={hasPendingChanges}
      scrollToEndKey={revealSeq}
      onOpenGroup={openWorkspace}
      onCreateGroup={openCreate}
      onSaveTemplate={(card) => openSaveDialog([card])}
      onSaveAllTemplate={() => openSaveDialog(stagedMains)}
      externalSplitBanner={wsSplitBanner}
      onDismissExternalSplitBanner={() => setWsSplitBanner(null)}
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
        <strong data-testid="picker-title" style={{ fontSize: 12, fontWeight: 600, color: color.ink, flexShrink: 0 }}>
          {target === 'new' ? '新建产品组' : (targetCard?.label?.trim() ? `编辑 · ${targetCard.label.trim()}` : '编辑产品组')}
        </strong>
        <DraftChips draft={draft} onRemove={toggleProduct} />
        <button type="button" aria-label="关闭产业与产品" title="关闭（Esc）" className="lpl-pk-ghost" onClick={handleDiscardClose} style={{ width: 28, height: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: radius.control, background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0, padding: 0, marginLeft: 'auto' }}>
          <CloseOutlined aria-hidden style={{ fontSize: 13 }} />
        </button>
      </div>
      {/* 工具行 */}
      <div data-testid="selector-toolbar" style={{ height: G.toolbarH, display: 'flex', alignItems: 'center', gap: 10, padding: `0 ${G.panelPadX}px`, position: 'relative', flexShrink: 0, overflowX: 'auto', scrollbarWidth: 'none', boxSizing: 'border-box' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span style={{ fontSize: 12, color: color.mute }}>筛选方式</span>
          <Segmented
            size="small"
            aria-label="筛选方式"
            value={mode}
            onChange={(v) => switchMode(v as Mode)}
            options={[
              { label: <span title="二维矩阵按档位与品牌平权多选，支持整档 / 整品牌 / 品牌×档位全选，任意产品可一键切换对标">按档位</span>, value: 'tier' },
              { label: <span title="按品牌 → 系列 → 型号 → 配置级联自由多选，任意产品可一键切换对标">按产品</span>, value: 'product' },
            ]}
          />
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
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
          style={{ flex: '1 1 120px', minWidth: 96 }}
        />
        <div style={{ width: G.rightSlotW, flexShrink: 0, display: 'flex', justifyContent: 'flex-end' }}>
          {mode === 'tier' ? (
            <Pager
              label={`竞品 ${compsBrandsCount ? compPage * COMP_PAGE_SIZE + 1 : 0}–${Math.min(compsBrandsCount, compPage * COMP_PAGE_SIZE + COMP_PAGE_SIZE)} / ${compsBrandsCount}`}
              onPrev={compPage > 0 ? () => { setCompPage(compPage - 1); setCompPageSeq((n) => n + 1); } : undefined}
              onNext={compPage < Math.ceil(compsBrandsCount / COMP_PAGE_SIZE) - 1 ? () => { setCompPage(compPage + 1); setCompPageSeq((n) => n + 1); } : undefined}
              prevDot={pagerHintPrev}
              nextDot={pagerHintNext}
              ariaPrefix="竞品"
            />
          ) : (
            <Select size="small" aria-label="价格档位" value={tier} onChange={setTier} style={{ width: G.rightSlotW }} popupMatchSelectWidth={false} getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body} options={tierFilterOptions(industry, countryCode, platform)} />
          )}
        </div>
      </div>
      {/* 内容区：两种模式同高、同一容器 */}
      <div style={{ padding: `0 ${G.panelPadX}px`, marginBottom: G.contentGapB, position: 'relative', flexShrink: 0, maxWidth: '100%', overflowX: 'auto', boxSizing: 'border-box' }}>
        {mode === 'tier' ? (
          <TierBoardView
            byGroup={byGroup}
            fullTree={fullTree}
            draft={draft}
            countryCode={countryCode}
            industry={industry}
            platform={platform}
            currency={state.currency}
            colBrands={colBrands}
            compPage={compPage}
            compPageSeq={compPageSeq}
            matrixModelIds={matrixModelIds}
            matrixByModelId={matrixByModelId}
            matrixSelKeys={matrixSelKeys}
            query={q}
            sort={sort}
            height={contentH}
            onToggleComp={toggleProduct}
            onToggleMany={toggleMany}
            onBringBenchmarks={bringBenchmarksFor}
            onRemoveBenchmarks={removeBenchmarksFor}
            onSwapConfig={swapConfig}
            onAssignBrand={assignBrand}
            onCompPageChange={setCompPage}
            onClearSearch={() => setQ('')}
          />
        ) : (
          <ProductCascade
            fullTree={fullTree}
            draft={draft}
            countryCode={countryCode}
            industry={industry}
            platform={platform}
            currency={state.currency}
            query={q}
            sort={sort}
            tier={tier}
            height={contentH}
            matrixModelIds={matrixModelIds}
            onToggle={toggleProduct}
            onToggleMany={toggleMany}
            onBringBenchmarks={bringBenchmarksFor}
            onRemoveBenchmarks={removeBenchmarksFor}
            onClearSearch={() => { setQ(''); setTier(''); }}
            frame={cascadeFrame}
          />
        )}
      </div>
      {/* 底栏：一个容器、一条中线（控件统一 28 高；2026-12-11 移除冗余「对标已齐」，将「自动带出对标」落位底栏左位并配首次功能说明） */}
      <div ref={footerRef} data-testid="picker-footer" style={{ boxSizing: 'border-box', minHeight: G.footerH, borderTop: `1px solid ${color.hairline}`, padding: `8px ${G.panelPadX}px`, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, position: 'relative', flexShrink: 0 }}>
        <span className="tnum" data-testid="picker-count" style={{ ...NUM, fontSize: 12, color: color.body, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, overflow: 'hidden' }}>
          <span>已选 <b style={{ color: color.ink, fontWeight: 600 }}>{count}</b> 款</span>
        </span>
        <span aria-hidden style={{ width: 1, height: 14, background: color.hairline, flexShrink: 0 }} />
        <span
          style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}
          onMouseEnter={() => { if (!benchTipOpen) scheduleBenchHover(true); }}
          onMouseLeave={() => scheduleBenchHover(false)}
        >
          {(benchTipOpen || benchHoverOpen) && (
            <div
              role={benchTipOpen ? 'dialog' : 'tooltip'}
              aria-label="自动带出对标功能说明"
              data-testid={benchTipOpen ? 'ws-auto-bench-guide' : 'ws-auto-bench-hover'}
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'absolute',
                left: 0,
                bottom: 'calc(100% + 10px)',
                width: 288,
                maxWidth: 'calc(100vw - 80px)',
                zIndex: POPOVER_Z + 12,
                padding: '10px 12px',
                borderRadius: radius.modal,
                border: `1px solid ${benchTipOpen ? selectAccent : color.hairline}`,
                background: color.canvas,
                boxShadow: shadow.l5,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                boxSizing: 'border-box',
              }}
            >
              <AutoBenchTipBody
                autoBench={autoBench}
                firstTime={benchTipOpen}
                onDismiss={benchTipOpen ? dismissBenchTip : undefined}
                onTurnOff={benchTipOpen && autoBench ? turnOffAndDismissBenchTip : undefined}
              />
              <span
                aria-hidden
                style={{
                  position: 'absolute',
                  left: 42,
                  bottom: -6,
                  width: 10,
                  height: 10,
                  background: color.canvas,
                  borderRight: `1px solid ${benchTipOpen ? selectAccent : color.hairline}`,
                  borderBottom: `1px solid ${benchTipOpen ? selectAccent : color.hairline}`,
                  transform: 'rotate(45deg)',
                }}
              />
            </div>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={autoBench}
            aria-pressed={autoBench}
            aria-label="自动带出对标"
            data-testid="ws-auto-bench"
            onClick={handleToggleAutoBench}
            className={autoBench ? undefined : 'lpl-pk-ghost'}
            style={{
              ...FOOTER_BTN,
              padding: '0 10px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              border: `1px solid ${autoBench ? selectAccent : color.hairline}`,
              background: autoBench ? selectSoft : color.canvas,
              color: autoBench ? selectSoftInk : color.body,
              fontWeight: autoBench ? 600 : 500,
              boxShadow: benchTipOpen ? '0 0 0 3px rgba(0, 112, 243, 0.16)' : undefined,
              cursor: 'pointer',
              transition: 'border-color 160ms ease, background-color 160ms ease, color 160ms ease, box-shadow 160ms ease',
            }}
          >
            <span>自动带出对标</span>
            <QuestionCircleOutlined aria-hidden style={{ fontSize: 11, opacity: 0.72 }} />
          </button>
        </span>
        <span style={{ flex: '1 1 8px' }} />
        <button type="button" data-testid="picker-clear" onClick={clearDraft} disabled={!count} className="lpl-pk-ghost" style={{ ...FOOTER_BTN, opacity: count ? 1 : 0.5, cursor: count ? 'pointer' : 'not-allowed' }}>清空</button>
        {wsSplitGroups && (
          <span
            style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}
            onMouseEnter={() => { if (!splitTipOpen) scheduleSplitHover(true); }}
            onMouseLeave={() => scheduleSplitHover(false)}
          >
            {(splitTipOpen || splitHoverOpen) && (
              <div
                role={splitTipOpen ? 'dialog' : 'tooltip'}
                aria-label="按我司对标拆组说明"
                data-testid={splitTipOpen ? 'ws-split-guide' : 'picker-split-preview'}
                onClick={(e) => e.stopPropagation()}
                style={{
                  position: 'absolute',
                  right: 0,
                  bottom: 'calc(100% + 10px)',
                  width: 380,
                  maxWidth: 'calc(100vw - 80px)',
                  zIndex: POPOVER_Z + 12,
                  padding: '10px 12px',
                  borderRadius: radius.modal,
                  border: `1px solid ${splitTipOpen ? selectAccent : color.hairline}`,
                  background: color.canvas,
                  boxShadow: shadow.l5,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  boxSizing: 'border-box',
                }}
              >
                <SplitTipBody
                  groups={wsSplitGroups}
                  ownCount={wsOwnCount}
                  firstTime={splitTipOpen}
                  onDismiss={splitTipOpen ? dismissSplitTip : undefined}
                  onApplySplit={splitTipOpen ? applySplitToList : undefined}
                />
                <span
                  aria-hidden
                  style={{
                    position: 'absolute',
                    right: 48,
                    bottom: -6,
                    width: 10,
                    height: 10,
                    background: color.canvas,
                    borderRight: `1px solid ${splitTipOpen ? selectAccent : color.hairline}`,
                    borderBottom: `1px solid ${splitTipOpen ? selectAccent : color.hairline}`,
                    transform: 'rotate(45deg)',
                  }}
                />
              </div>
            )}
            <button
              type="button"
              data-testid="picker-apply-split"
              onClick={applySplitToList}
              style={{
                ...FOOTER_BTN,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                border: `1px solid ${selectAccent}`,
                background: selectSoft,
                color: selectSoftInk,
                fontWeight: 600,
                boxShadow: splitTipOpen ? '0 0 0 3px rgba(0, 112, 243, 0.16)' : undefined,
                cursor: 'pointer',
                transition: 'box-shadow 160ms ease',
              }}
            >
              <PartitionOutlined aria-hidden style={{ fontSize: 11 }} />
              <span>按我司对标拆为 {wsSplitGroups.length} 组</span>
            </button>
          </span>
        )}
        <button
          type="button"
          data-testid="picker-apply"
          onClick={apply}
          disabled={!draft.main}
          title={draft.main ? undefined : '先勾选至少 1 款产品'}
          className={draft.main ? 'lpl-pk-primary' : undefined}
          style={{ ...FOOTER_PRIMARY, opacity: draft.main ? 1 : 0.5, cursor: draft.main ? 'pointer' : 'not-allowed' }}
        >
          {target === 'new' ? '添加产品组' : '应用产品组'}
        </button>
      </div>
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

