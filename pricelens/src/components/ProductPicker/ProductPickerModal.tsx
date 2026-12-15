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
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { App, Checkbox, ConfigProvider, Input, Modal, Popconfirm, Segmented, Select, Tooltip, type ThemeConfig } from 'antd';
import { CloseOutlined, LeftOutlined, PartitionOutlined, QuestionCircleOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import { useIsNormalGuest } from '../../auth/session';
import { persistIndustryMainsDraft, useFilters } from '../../state/FiltersContext';
import { useConfigVersion } from '../../state/benchmark';
import { INDUSTRY_LABELS, INDUSTRY_ORDER, industriesOfCountry, scopeLabels } from '../../dataModel/scope';
import { currentPricesByGroup } from '../../dataModel/tierPrice';
import type { Industry } from '../../dataModel/types';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import BrandDot, { brandLabelOf, modelNameWithoutBrand } from '../BrandMark';
import {
  brandOfModel,
  configTextOf,
  modelNameOf,
  ownBrand,
} from '../ProductCascader/tree';
import { filterBarTheme } from '../FilterBar';
import { ESC_SELF_ATTR, PANEL_Z, POPOVER_Z, captureFocusRestore, innerLayerOpen, panelBoxOf, useTopEscClose, useTreeData } from './pickerBits';
import { PANEL_EXIT_MS, prefersReducedMotion } from '../../theme/motion';
import { brandColor, color, errorSoft, errorSoftInk, font, radius, selectAccent, selectSoft, selectSoftInk, shadow } from '../../theme/tokens';
import {
  TEMPLATE_SCOPE_CAP,
  comboIdentity,
  comboScopeOf,
  comboSignature,
  defaultTemplateName,
  locateCombo,
  readCombosByScope,
  readCombosOf,
  readCombosSnapshot,
  saveScopedCombo,
  subscribeCombos,
  type ComboScope,
  type StoredCombo,
} from './combos';
import { groupsFromBenchmark } from '../../state/benchmark';
import { columnsOf } from '../../chart/PriceTrend/columnsModel';
import { isHuaweiModel, remapMainsForScope, selKey } from '../../state/mainSelection';
import { useSlotUi } from './slotUi';
import usePageViewState from '../../state/usePageViewState';
import { clearMainsUndo } from './mainsUndo';
import { mainsSignatureOf } from './mainsUndoStore';
import GroupCardList, { listCardsOf, mainsListSig, type SplitBannerState, type TemplateEditBarProps } from './GroupCardList';
import SplitPreviewBody from './SplitPreviewBody';
import { defaultGroupName, groupDisplayName, normalizeGroupAnchor, splitSelectionsByBenchmark } from './groupSplit';
import { cascadeFrameOf } from './ProductCascade';
import TierBoardView, { COMP_PAGE_SIZE, type TierGranularity } from './TierBoardView';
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
/** 工作区「自动带出竞品」图文轻提示标识键（保留导出兼容；2026-12-11 改为每次进入工作区自动展示、点 × 关闭） */
export const WS_AUTO_BENCH_TIP_KEY = 'LPL3.ui.wsAutoBenchTipV4';
/** 工作区「按我司对标拆为 K 组」迷你多图图文轻提示标识键（保留导出兼容；2026-12-11 改为每次触发拆组自动展示、点 × 关闭） */
export const WS_SPLIT_TIP_KEY = 'LPL3.ui.wsSplitTipV1';
/** 精细化使用引导控制选品浮窗开关与子态的自定义事件 */
export const PICKER_TOUR_CONTROL_EVENT = 'lpl:picker-tour-control';
/** 选品浮窗向交互式使用引导同步实时状态（用于用户真点击后自动推进引导） */
export const PICKER_TOUR_STATE_EVENT = 'lpl:picker-tour-state';

export interface PickerTourControlDetail {
  open: boolean;
  view?: 'list' | 'ws';
  startCreate?: boolean;
}

export function dispatchPickerControl(detail: PickerTourControlDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<PickerTourControlDetail>(PICKER_TOUR_CONTROL_EVENT, { detail }));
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

/** 计算全部产品组中「同一型号多选配置」带来的额外配置条数（>0 表示至少有一款产品选了 ≥2 个配置） */
function extraConfigCountOf(mains: readonly MainProduct[]): number {
  let extra = 0;
  for (const card of mains) {
    const counts = new Map<string, number>();
    if (card.main) counts.set(card.main.modelId, (counts.get(card.main.modelId) ?? 0) + 1);
    for (const cmp of card.compares) {
      counts.set(cmp.modelId, (counts.get(cmp.modelId) ?? 0) + 1);
    }
    for (const n of counts.values()) {
      if (n > 1) extra += n - 1;
    }
  }
  return extra;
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
  const { fullTree: flyTree, industryTree: flyIndustryTree } = useTreeData();
  const { state: filterState } = useFilters();
  const [editingPublicTpl, setEditingPublicTpl] = useState(false);
  const activeFlyTree = editingPublicTpl ? flyIndustryTree : flyTree;
  /** 编辑态面板宽 = 最小宽 980 vs 四列内容宽（公共模板编辑态按跨国 industryTree 算宽，避免切「按产品（含他国）」时四列挤压溢出） */
  const panelW = useMemo(
    () => Math.max(G.panelW, cascadeFrameOf(activeFlyTree, filterState.currency).total + 2 * G.panelPadX),
    [activeFlyTree, filterState.currency],
  );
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
    setEditingPublicTpl(false);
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
  const flyoutOpenViewRef = useRef<'list' | 'ws' | null>(null);
  useEffect(() => {
    if (open) {
      if (!prevOpenRef.current) {
        const nextView = flyoutOpenViewRef.current ?? 'list';
        flyoutOpenViewRef.current = null;
        setView(nextView);
        didFocusRef.current = false;
      }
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
        flyoutOpenViewRef.current = null;
        tourRequestedViewRef.current = null;
        if (discardAndCloseRef.current) discardAndCloseRef.current();
        else handleDiscardClose();
        return;
      }
      const desiredView: 'list' | 'ws' =
        detail.view ?? (detail.startCreate && filterState.mains.length === 0 ? 'ws' : 'list');
      if (!open) {
        flyoutOpenViewRef.current = desiredView;
        tourRequestedViewRef.current = desiredView;
        setView(desiredView);
        onOpenChange(true);
      }
    };
    window.addEventListener(PICKER_TOUR_CONTROL_EVENT, onTourControl);
    return () => window.removeEventListener(PICKER_TOUR_CONTROL_EVENT, onTourControl);
  }, [open, onOpenChange, handleDiscardClose, filterState.mains.length]);

  // Esc 关闭（内层弹层 / 自管 Esc 控件 / 编辑态先处理，列表态 Esc 放弃未应用改动并关闭）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        const t = e.target instanceof Element ? e.target : null;
        if (innerLayerOpen() || t?.closest(`[${ESC_SELF_ATTR}]`) != null) return;
        if (discardAndCloseRef.current) discardAndCloseRef.current();
        else handleDiscardClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, handleDiscardClose]);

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
            // 列表态：宽 = 内容自适应（max-content），最小 560px、上限 920px / 100vw − 48，确保同型号多配置胶囊 + 「+」按钮同排显示不折行；编辑态：max(panelW, 四列内容宽 + 32)
            width: view === 'list' ? 'max-content' : `min(${panelW}px, calc(100vw - 48px))`,
            maxWidth: view === 'list' ? 'min(920px, calc(100vw - 48px))' : 'calc(100vw - 48px)',
            minWidth: view === 'list' ? `min(${LIST_MIN_W}px, calc(100vw - 48px))` : undefined,
            maxHeight: pos?.maxH,
            overflowY: 'auto',
            overflowX: 'hidden',
            zIndex: PANEL_Z,
            background: color.canvas,
            borderRadius: radius.modal,
            border: '1px solid rgba(0, 0, 0, 0.07)',
            boxShadow: '0 2px 4px rgba(0, 0, 0, 0.03), 0 12px 32px -8px rgba(0, 0, 0, 0.11), 0 0 0 1px rgba(0, 0, 0, 0.06)',
            boxSizing: 'border-box',
            transformOrigin: 'top left',
          }}
        >
          <PickerPanel
            open={open}
            contentH={pos?.contentH ?? G.contentH}
            onClose={handleDiscardClose}
            onCommitClose={handleCommitClose}
            commitAndCloseRef={commitAndCloseRef}
            discardAndCloseRef={discardAndCloseRef}
            commitOnlyRef={commitOnlyRef}
            view={view}
            onViewChange={setView}
            onEditingPublicTplChange={setEditingPublicTpl}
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
  scope: ComboScope;
  allCards: MainProduct[];
  selectedIds: string[];
  nameDirty: boolean;
}

const legacyMainOnlySig = (cards: readonly MainProduct[]): string =>
  cards.map((c) => `${c.main ? selKey(c.main) : '~'}#${c.label?.trim() ?? ''}`).join('|');

function matchesComboSignature(combo: StoredCombo, cards: MainProduct[]): boolean {
  if (!cards.length) return false;
  if (comboSignature(combo.cards) === comboSignature(cards)) return true;
  if (combo.id === undefined && combo.scope === undefined && combo.cards.every((k) => k.compares.length === 0)) {
    return legacyMainOnlySig(combo.cards) === legacyMainOnlySig(cards);
  }
  return false;
}

function SaveTemplateDialog({
  dialog,
  countryCombos,
  publicCombos,
  countryCode,
  industry,
  countryName,
  industryLabel,
  onChangeValue,
  onChangeScope,
  onToggleGroup,
  onSelectAllGroups,
  onOnlyFirstGroup,
  onOk,
  onCancel,
}: {
  dialog: SaveDialogState | null;
  countryCombos: StoredCombo[];
  publicCombos: StoredCombo[];
  countryCode: string;
  industry: Industry;
  countryName: string;
  industryLabel: string;
  onChangeValue: (v: string) => void;
  onChangeScope: (scope: ComboScope) => void;
  onToggleGroup: (id: string, checked: boolean) => void;
  onSelectAllGroups: () => void;
  onOnlyFirstGroup: () => void;
  onOk: () => void;
  onCancel: () => void;
}) {
  if (dialog == null) return null;
  const selectedIdSet = new Set(dialog.selectedIds);
  const selectedCards = dialog.allCards.filter((c) => selectedIdSet.has(c.id));
  const countryRemappedCards = selectedCards.length ? remapMainsForScope(selectedCards, countryCode, industry) ?? [] : [];
  const totalCheckKeys = new Set<string>();
  for (const c of selectedCards) {
    if (c.main) totalCheckKeys.add(selKey(c.main));
    for (const cmp of c.compares) totalCheckKeys.add(selKey(cmp));
  }
  const availCheckKeys = new Set<string>();
  for (const c of countryRemappedCards) {
    if (c.main) availCheckKeys.add(selKey(c.main));
    for (const cmp of c.compares) availCheckKeys.add(selKey(cmp));
  }
  const pruneCountryMissingCount = Math.max(0, totalCheckKeys.size - availCheckKeys.size);
  const retainedCountryCount = availCheckKeys.size;
  const emptyInCountry = selectedCards.length > 0 && (countryRemappedCards.length === 0 || retainedCountryCount === 0);
  const cardsForScope = dialog.scope === 'country' ? countryRemappedCards : selectedCards;

  const name = dialog.value.trim();
  const activeCombos = dialog.scope === 'country' ? countryCombos : publicCombos;
  const sigMatch = cardsForScope.length ? activeCombos.find((x) => matchesComboSignature(x, cardsForScope)) : undefined;
  // 仅当存在完整签名匹配且输入名称仍为该模板原名（或尚未改动为空）时标题为「更新模板」；一旦改名为新名字即切换为新建模板
  const updating = sigMatch != null && (name === '' || name === sigMatch.label.trim());
  const willOverwriteInPlace = sigMatch != null && name === sigMatch.label.trim();
  const scopeLabel = dialog.scope === 'country' ? '本国' : '公共';
  // 每层级上限 10 个：存满严格阻断，不静默淘汰最旧模板
  const isFull = !willOverwriteInPlace && activeCombos.length >= TEMPLATE_SCOPE_CAP;
  // 同一层级内模板名唯一：更新已有匹配模板时原名不算重名
  const dup = name !== '' && activeCombos.some((c) => c.label.trim() === name && (!sigMatch || c !== sigMatch));
  const blockedByCountryEmpty = dialog.scope === 'country' && emptyInCountry;
  const canSubmit = name !== '' && !dup && !isFull && selectedCards.length > 0 && !blockedByCountryEmpty;

  const scopeOptions: { value: ComboScope; title: string; desc: string; count: number; testId: string }[] = [
    {
      value: 'country',
      title: '本国',
      desc: emptyInCountry ? `${countryName}暂无在售数据` : `仅 ${countryName} 可见`,
      count: countryCombos.length,
      testId: 'save-template-scope-country',
    },
    {
      value: 'public',
      title: '公共',
      desc: `${industryLabel}全国家共享`,
      count: publicCombos.length,
      testId: 'save-template-scope-public',
    },
  ];

  return (
    <Modal
      open
      title={updating ? '更新模板' : '存为模板'}
      okText="保存"
      cancelText="取消"
      zIndex={1600}
      width={468}
      okButtonProps={{ disabled: !canSubmit }}
      onOk={canSubmit ? onOk : undefined}
      onCancel={onCancel}
    >
      <div
        role="radiogroup"
        aria-label="模板保存层级"
        data-testid="save-template-scope"
        style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}
      >
        {scopeOptions.map((opt) => {
          const active = dialog.scope === opt.value;
          const optList = opt.value === 'country' ? countryCombos : publicCombos;
          const optCards = opt.value === 'country' ? countryRemappedCards : selectedCards;
          const optSigMatch = optCards.length ? optList.find((x) => matchesComboSignature(x, optCards)) : undefined;
          const optUpdating = optSigMatch != null && (name === '' || name === optSigMatch.label.trim());
          const optFull = !optUpdating && opt.count >= TEMPLATE_SCOPE_CAP;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              data-testid={opt.testId}
              onClick={() => onChangeScope(opt.value)}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 3,
                padding: '8px 10px',
                borderRadius: 8,
                border: `1.5px solid ${active ? selectAccent : color.hairline}`,
                background: active ? selectSoft : color.canvas,
                textAlign: 'left',
                cursor: 'pointer',
                font: 'inherit',
                boxSizing: 'border-box',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600, color: active ? selectSoftInk : color.ink }}>{opt.title}</span>
                <span
                  className="tnum"
                  style={{
                    ...NUM,
                    fontSize: 11,
                    fontWeight: optFull ? 600 : 500,
                    padding: '0 5px',
                    borderRadius: 4,
                    background: optFull ? color.warningSoft : active ? '#dbeafe' : color.canvasSoft2,
                    color: optFull ? color.warningInk : active ? selectSoftInk : color.mute,
                  }}
                >
                  {opt.count}/{TEMPLATE_SCOPE_CAP}
                </span>
              </div>
              <span style={{ fontSize: 11, color: active ? '#3b6cb0' : color.mute }}>{opt.desc}</span>
            </button>
          );
        })}
      </div>
      {isFull && (
        <div
          role="alert"
          data-testid="save-template-cap-alert"
          style={{ fontSize: 12, color: color.warningInk, background: color.warningSoft, borderRadius: radius.control, padding: '6px 9px', marginBottom: 10 }}
        >
          {scopeLabel}模板已满（{TEMPLATE_SCOPE_CAP}/{TEMPLATE_SCOPE_CAP}），请先删除旧模板或切换另一层级保存
        </div>
      )}
      {blockedByCountryEmpty && (
        <div
          role="alert"
          data-testid="save-template-country-empty-alert"
          style={{ fontSize: 12, color: errorSoftInk, background: errorSoft, borderRadius: radius.control, padding: '6px 9px', marginBottom: 10 }}
        >
          所选产品在{countryName}均无数据，无法存为本国模板，请切换为产业公共模板
        </div>
      )}
      {dialog.scope === 'country' && !emptyInCountry && pruneCountryMissingCount > 0 && (
        <div
          role="status"
          data-testid="save-template-country-prune-hint"
          style={{ fontSize: 12, color: color.warningInk, background: color.warningSoft, borderRadius: radius.control, padding: '6px 9px', marginBottom: 10 }}
        >
          存为{countryName}本国模板时，将自动剔除 <strong className="tnum" style={NUM}>{pruneCountryMissingCount}</strong> 款本国无数据产品（保留 <strong className="tnum" style={NUM}>{retainedCountryCount}</strong> 款）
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
          {scopeLabel}已有同名模板「{name}」，请换个名称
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

/** 底栏「自动带出竞品」的简洁图文提示体（每次进入选品工作区自动浮现，右上角常驻 × 关闭；日常悬停复现同一图示） */
function AutoBenchTipBody({
  autoBench,
  firstTime = false,
  onDismiss,
  onTurnOff,
  onTurnOn,
}: {
  autoBench: boolean;
  firstTime?: boolean;
  onDismiss?: () => void;
  onTurnOff?: () => void;
  onTurnOn?: () => void;
}) {
  const statusLabel = autoBench ? '已开启' : '已关闭';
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
        <span style={{ fontSize: 12, fontWeight: 600, color: color.ink }}>自动带出竞品</span>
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
        {onDismiss && (
          <button
            type="button"
            data-testid="ws-auto-bench-guide-close"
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
      {/* 图示：勾选我司型号 → 自动带出对应竞品 */}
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
          竞品
        </span>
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
              关闭自动竞品
            </button>
          )}
          {!onTurnOff && onTurnOn && (
            <button
              type="button"
              data-testid="ws-auto-bench-guide-turn-on"
              onClick={onTurnOn}
              className="lpl-pk-ghost"
              style={{
                height: 24,
                padding: '0 9px',
                borderRadius: radius.control,
                border: `1px solid ${selectAccent}`,
                background: selectSoft,
                color: selectSoftInk,
                font: 'inherit',
                fontSize: 12,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              开启自动竞品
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
            {autoBench ? '保持开启' : '知道了'}
          </button>
        </div>
      )}
    </div>
  );
}

const FOOTER_BTN: React.CSSProperties = { height: 28, padding: '0 12px', border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvas, color: color.ink, font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap' };
const FOOTER_PRIMARY: React.CSSProperties = { ...FOOTER_BTN, border: `1px solid ${color.ink}`, background: color.ink, color: color.onPrimary, fontWeight: 600 };

export function PickerPanel({
  open = true,
  contentH,
  onClose,
  onCommitClose,
  commitAndCloseRef,
  discardAndCloseRef,
  commitOnlyRef,
  view,
  onViewChange,
  onEditingPublicTplChange,
  tourRequestedViewRef,
}: {
  open?: boolean;
  contentH: number;
  onClose: () => void;
  onCommitClose?: () => void;
  commitAndCloseRef?: React.MutableRefObject<(() => void) | null>;
  discardAndCloseRef?: React.MutableRefObject<(() => void) | null>;
  commitOnlyRef?: React.MutableRefObject<(() => void) | null>;
  /** 列表 / 编辑态（状态在外壳 ProductPickerFlyout：两态定宽规则不同） */
  view: 'list' | 'ws';
  onViewChange: (v: 'list' | 'ws') => void;
  onEditingPublicTplChange?: (active: boolean) => void;
  tourRequestedViewRef?: React.MutableRefObject<'list' | 'ws' | null>;
}) {
  const { state, actions } = useFilters();
  const configVersion = useConfigVersion();
  const { fullTree, industryTree } = useTreeData();
  const { activeId, targetGroupId, setActiveId, setTargetGroupId, mergeView, autoSplitUndo, setAutoSplitUndo } = useSlotUi();
  const industry = state.industry;
  const countryCode = state.countryCode;
  const platform = state.platform;
  const byGroup = useMemo(() => currentPricesByGroup(industry, countryCode, platform), [industry, countryCode, platform, configVersion]);
  /** 实际在当前口径下有可展示型号的品牌序列（与 TierBoardView 过滤空品牌同源，避免翻页器多算空页） */
  const liveBrandKeys = useMemo(() => {
    const withData = new Set<string>();
    for (const entry of byGroup.values()) withData.add(brandOfModel(entry.sel.modelId));
    const filtered = fullTree.map((b) => b.key).filter((k) => withData.has(k));
    return filtered.length > 0 ? filtered : fullTree.map((b) => b.key);
  }, [fullTree, byGroup]);
  const liveMains = state.mains;
  const liveMainsSig = useMemo(() => mainsSignatureOf(liveMains), [liveMains]);
  /** 浮窗内所有修改先暂存，点「应用」或点空白处才写回 FiltersContext；跨产业切换按产业独立暂存 */
  const [stagedMains, setStagedMains] = useState<MainProduct[]>(() => liveMains);
  const stagedByIndustryRef = useRef<Partial<Record<Industry, MainProduct[]>>>({});
  const prevLiveMainsSigRef = useRef(liveMainsSig);
  const stagedMainsSig = useMemo(() => mainsSignatureOf(stagedMains), [stagedMains]);
  const hasCurrentPending = stagedMainsSig !== liveMainsSig;
  const hasStashedOtherIndustries = Object.keys(stagedByIndustryRef.current).some(
    (ind) => ind !== industry && stagedByIndustryRef.current[ind as Industry] !== undefined,
  );
  const hasPendingChanges = hasCurrentPending || hasStashedOtherIndustries;
  const mains = stagedMains;

  // ---- 视图状态（列表 / 编辑在外壳；setView 只是传入函数的别名）----
  const setView = onViewChange;
  const [target, setTarget] = useState<string | 'new' | null>(() =>
    view === 'ws' || tourRequestedViewRef?.current === 'ws' ? 'new' : null,
  );
  const targetRef = useRef(target);
  targetRef.current = target;
  const isNormalGuest = useIsNormalGuest();
  const [mode, setMode] = useState<Mode>('product');
  const effectiveMode: Mode = isNormalGuest ? 'product' : mode;
  const [tierGranularity, setTierGranularity] = usePageViewState<TierGranularity>('picker.tierGranularity', () => 'model');
  const [showPriceDefault, setShowPriceDefault] = usePageViewState<boolean>('picker.showPrice', () => true);
  const [showPriceConfig, setShowPriceConfig] = usePageViewState<boolean>('picker.showPriceConfig', () => false);
  const [homeShowPrice, setHomeShowPrice] = usePageViewState<boolean>('picker.homeShowPrice', () => true);
  // 只要同型号加了不止一个配置（首次打开已有多配置，或用户新增了额外配置），自动取消勾选首屏「显示价格」以腾出胶囊与「+」空间；用户后续仍可手动再勾回查看
  const stagedExtraConfigs = useMemo(() => extraConfigCountOf(stagedMains), [stagedMains]);
  const prevExtraConfigsRef = useRef<number | null>(null);
  useEffect(() => {
    if (!open) {
      prevExtraConfigsRef.current = null;
      return;
    }
    const prev = prevExtraConfigsRef.current;
    prevExtraConfigsRef.current = stagedExtraConfigs;
    if ((prev == null ? stagedExtraConfigs > 0 : stagedExtraConfigs > prev) && homeShowPrice) {
      setHomeShowPrice(false);
    }
  }, [open, stagedExtraConfigs, homeShowPrice, setHomeShowPrice]);
  const isTierConfigMode = effectiveMode === 'tier' && tierGranularity === 'config';
  const effectiveShowPrice = isTierConfigMode ? showPriceConfig : showPriceDefault;
  const setEffectiveShowPrice = (next: boolean): void => {
    if (isTierConfigMode) setShowPriceConfig(next);
    else setShowPriceDefault(next);
  };
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const exitWorkspaceToList = useCallback((): void => {
    setDraft(emptyDraft());
    setTarget(null);
    setView('list');
  }, [setView]);
  const prevPanelOpenRef = useRef(open);
  useEffect(() => {
    if (open && !prevPanelOpenRef.current && tourRequestedViewRef?.current !== 'ws' && view !== 'ws') {
      setDraft(emptyDraft());
      setTarget(null);
    }
    prevPanelOpenRef.current = open;
  }, [open, tourRequestedViewRef, view]);
  const [q, setQ] = useState('');
  const [sortByMode, setSortByMode] = useState<Record<Mode, 'price' | 'name'>>({ product: 'name', tier: 'price' });
  const sort = sortByMode[effectiveMode];
  const setSort = (next: 'price' | 'name'): void => setSortByMode((prev) => ({ ...prev, [effectiveMode]: next }));
  const [tier, setTier] = useState('');
  /** 每一列的品牌（第 1 列默认我司；非华为时华为自动置于第 2 列；剔除无数据品牌并随口径同步） */
  const [colBrands, setColBrands] = useState<string[]>(() => tierColumnBrands(liveBrandKeys, ownBrand(), ownBrand()));
  const colBrandsLive = useMemo(() => {
    const allowedSet = new Set(liveBrandKeys);
    const filtered = colBrands.filter((b) => allowedSet.has(b));
    return filtered.length > 0 ? filtered : tierColumnBrands(liveBrandKeys, ownBrand(), ownBrand());
  }, [colBrands, liveBrandKeys]);
  useEffect(() => {
    setColBrands((prev) => {
      const head = prev[0] && liveBrandKeys.includes(prev[0]) ? prev[0] : ownBrand();
      const next = tierColumnBrands(liveBrandKeys, head, ownBrand());
      return prev.length === next.length && prev.every((b, i) => b === next[i]) ? prev : next;
    });
  }, [liveBrandKeys]);
  const [compPage, setCompPage] = useState(0);
  const [compPageSeq, setCompPageSeq] = useState(0);
  /** 底栏「自动带出对标」开关（Pro 版与实名账号默认开启；访客普通版默认不勾选，可按需手动开启，两档会话态各自独立记忆） */
  const [autoBenchFull, setAutoBenchFull] = usePageViewState<boolean>('picker.autoBench', () => true);
  const [autoBenchNormal, setAutoBenchNormal] = usePageViewState<boolean>('picker.autoBench.normal', () => false);
  const autoBench = isNormalGuest ? autoBenchNormal : autoBenchFull;
  const setAutoBench = isNormalGuest ? setAutoBenchNormal : setAutoBenchFull;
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
  /** 新建产品组后 +1：列表滚到底，让加在末尾的新组入眼 */
  const [revealSeq, setRevealSeq] = useState(0);
  const [saveDialog, setSaveDialog] = useState<SaveDialogState | null>(null);
  /** M2 原地编辑模板态（暂存原本 stagedMains，保存覆盖或取消后自动恢复） */
  const [editingTemplate, setEditingTemplate] = useState<{
    target: StoredCombo;
    targetId: string;
    name: string;
    scope: ComboScope;
    initialCards: MainProduct[];
    initialName: string;
    initialScope: ComboScope;
    prevMains: MainProduct[];
  } | null>(null);
  const [templateDiscardPrompt, setTemplateDiscardPrompt] = useState<
    | { kind: 'outsideClose' }
    | { kind: 'switchIndustry'; nextIndustry: Industry }
    | { kind: 'switchTemplate'; nextCombo: StoredCombo }
    | null
  >(null);
  const stagedMainsRef = useRef(stagedMains);
  stagedMainsRef.current = stagedMains;
  const editingTemplateRef = useRef(editingTemplate);
  editingTemplateRef.current = editingTemplate;
  /** 编辑公共模板时「按产品」级联树是否展开全产业跨国型号（默认开启，可随时一键收起仅看本国） */
  const [includeCrossCountry, setIncludeCrossCountry] = useState(true);
  const isEditingTemplate = editingTemplate != null;
  const isPublicTemplateEdit = editingTemplate?.scope === 'public';
  const effectiveCrossCountry = isPublicTemplateEdit && includeCrossCountry;
  useEffect(() => {
    onEditingPublicTplChange?.(isPublicTemplateEdit);
  }, [isPublicTemplateEdit, onEditingPublicTplChange]);
  const stagedListSig = useMemo(() => mainsListSig(stagedMains), [stagedMains]);
  useEffect(() => {
    if (isEditingTemplate) return;
    if (autoSplitUndo && stagedListSig !== autoSplitUndo.afterSig) {
      setAutoSplitUndo?.(null);
    }
  }, [isEditingTemplate, autoSplitUndo, stagedListSig, setAutoSplitUndo]);
  const countrySelKeys = useMemo(() => {
    const set = new Set<string>();
    for (const b of industryTree) {
      for (const s of b.series) {
        for (const md of s.models) {
          for (const r of md.romrams) {
            if (r.inCurrentCountry !== false) {
              set.add(selKey({ modelId: r.modelId, romram: r.romram, skuIds: [] }));
            }
          }
        }
      }
    }
    return set;
  }, [industryTree]);
  const isSelInCurrentCountry = useCallback((s: ProductSelection): boolean => countrySelKeys.has(selKey(s)), [countrySelKeys]);
  const targetCard = target != null && target !== 'new' ? mains.find((c) => c.id === target) ?? null : null;
  const count = draftCount(draft);

  // 换产业 / 换国 → 回列表（工作区草稿与模板编辑随旧范围失效），按产业恢复已暂存草稿，旧口径的撤销条目作废。
  const scopeSeenRef = useRef(`${countryCode}|${industry}`);
  useEffect(() => {
    const key = `${countryCode}|${industry}`;
    if (scopeSeenRef.current !== key) {
      const [prevCountry] = scopeSeenRef.current.split('|');
      scopeSeenRef.current = key;
      prevLiveMainsSigRef.current = liveMainsSig;
      if (prevCountry !== countryCode) {
        stagedByIndustryRef.current = {};
      }
      exitWorkspaceToList();
      setBenchTipOpen(false);
      setWsSplitBanner(null);
      setEditingTemplate(null);
      setTemplateDiscardPrompt(null);
      setStagedMains(stagedByIndustryRef.current[industry] ?? liveMains);
      clearMainsUndo();
      return;
    }
    if (prevLiveMainsSigRef.current !== liveMainsSig) {
      prevLiveMainsSigRef.current = liveMainsSig;
      setStagedMains(liveMains);
    }
  }, [industry, countryCode, liveMainsSig, liveMains, exitWorkspaceToList]);

  /** 本次进入工作区是否已手动关闭「自动带出竞品」/「按我司对标拆组」浮窗（退出工作区自动重置，下次进入仍自动弹出） */
  const benchDismissedRef = useRef(false);
  const splitDismissedRef = useRef(false);

  const dismissBenchTip = useCallback((): void => {
    benchDismissedRef.current = true;
    if (benchHoverTimerRef.current != null) {
      window.clearTimeout(benchHoverTimerRef.current);
      benchHoverTimerRef.current = null;
    }
    setBenchTipOpen(false);
    setBenchHoverOpen(false);
  }, []);
  const turnOffAndDismissBenchTip = useCallback((): void => {
    benchDismissedRef.current = true;
    setAutoBench(false);
    setBenchTipOpen(false);
    setBenchHoverOpen(false);
  }, [setAutoBench]);
  const dismissSplitTip = useCallback((): void => {
    splitDismissedRef.current = true;
    if (splitHoverTimerRef.current != null) {
      window.clearTimeout(splitHoverTimerRef.current);
      splitHoverTimerRef.current = null;
    }
    setSplitTipOpen(false);
    setSplitHoverOpen(false);
  }, []);

  // 向交互式使用引导同步当前浮窗视图、组数与勾选数（用户真实点击时实时推进引导）
  useEffect(() => {
    if (!open) return;
    emitPickerTourState({
      open: true,
      view,
      groupCount: stagedMains.length,
      draftCount: view === 'ws' ? count : 0,
      hasPendingChanges,
    });
  }, [open, view, stagedMains.length, count, hasPendingChanges]);

  const allDraftSels = useMemo(
    () => [draft.main, ...draft.comps].filter((s): s is ProductSelection => s != null),
    [draft.main, draft.comps],
  );
  const draftKeySet = useMemo(() => new Set(allDraftSels.map(selKey)), [allDraftSels]);
  const crossCountryDraftSels = useMemo(
    () => (isEditingTemplate ? allDraftSels.filter((s) => !isSelInCurrentCountry(s)) : []),
    [isEditingTemplate, allDraftSels, isSelInCurrentCountry],
  );
  /** 草稿内已选我司产品数与可按官方对标拆出的独立组（≥2 款我司时底栏左移一格出现「按我司对标拆为 K 组」回写列表） */
  const wsOwnCount = useMemo(
    () => allDraftSels.filter((s) => isHuaweiModel(s.modelId)).length,
    [allDraftSels],
  );
  const wsSplitGroups = useMemo(
    () =>
      !isNormalGuest && wsOwnCount >= 2
        ? splitSelectionsByBenchmark(allDraftSels, countryCode, platform, { crossCountryFallback: isEditingTemplate })
        : null,
    [isNormalGuest, wsOwnCount, allDraftSels, countryCode, platform, isEditingTemplate],
  );
  const hasWsSplit = Boolean(wsSplitGroups && wsSplitGroups.length >= 2);

  // 每次进入工作区时自动浮现「自动带出竞品」轻提示（若一进来就满足拆组或全局引导开启则避让不重叠）；右上角常驻 × 可随时关闭
  useEffect(() => {
    if (view !== 'ws') {
      benchDismissedRef.current = false;
      setBenchTipOpen(false);
      setBenchHoverOpen(false);
      return;
    }
    if (benchDismissedRef.current || hasWsSplit) return;
    if (typeof document !== 'undefined' && document.querySelector('[data-testid="onboarding-tour"]')) return;
    const t = window.setTimeout(() => {
      if (benchDismissedRef.current) return;
      if (typeof document !== 'undefined' && document.querySelector('[data-testid="onboarding-tour"]')) return;
      setBenchTipOpen(true);
    }, 150);
    return () => window.clearTimeout(t);
  }, [view, hasWsSplit]);

  // 每次勾选 ≥2 款我司产品出现拆组按钮时，自动浮现带 2–3 张小图示意的拆组说明（点 × 后本次不再打扰，下次进工作区或重新凑齐 ≥2 款再弹出）
  useEffect(() => {
    if (view !== 'ws' || !hasWsSplit) {
      splitDismissedRef.current = false;
      setSplitTipOpen(false);
      setSplitHoverOpen(false);
      return;
    }
    if (splitDismissedRef.current) return;
    if (typeof document !== 'undefined' && document.querySelector('[data-testid="onboarding-tour"]')) return;
    const t = window.setTimeout(() => {
      if (splitDismissedRef.current) return;
      if (typeof document !== 'undefined' && document.querySelector('[data-testid="onboarding-tour"]')) return;
      benchDismissedRef.current = true;
      setBenchTipOpen(false);
      setBenchHoverOpen(false);
      setSplitTipOpen(true);
    }, 150);
    return () => window.clearTimeout(t);
  }, [view, hasWsSplit]);
  /** 汇总当前草稿内「全部已选产品」的对标竞品全集（供矩阵高亮与跨页小蓝点提示使用） */
  const draftBench = useMemo(() => {
    const seen = new Set<string>();
    const allMatrix: ProductSelection[] = [];
    for (const sel of allDraftSels) {
      const bench = groupsFromBenchmark([sel], countryCode, platform, { allowCrossCountryFallback: isEditingTemplate });
      for (const b of bench) {
        const bk = selKey(b);
        if (seen.has(bk)) continue;
        seen.add(bk);
        allMatrix.push(b);
      }
    }
    const missing = allMatrix.filter((b) => !draftKeySet.has(selKey(b)));
    return { allMatrix, missing };
  }, [allDraftSels, draftKeySet, countryCode, platform, isEditingTemplate]);
  const matrixModelIds = useMemo(() => new Set(draftBench.allMatrix.map((sel) => sel.modelId)), [draftBench.allMatrix]);
  const matrixByModelId = useMemo(() => {
    const map = new Map<string, ProductSelection>();
    for (const sel of draftBench.allMatrix) if (!map.has(sel.modelId)) map.set(sel.modelId, sel);
    return map;
  }, [draftBench.allMatrix]);
  const matrixSelKeys = useMemo(() => new Set(draftBench.allMatrix.map(selKey)), [draftBench.allMatrix]);
  const [hoveredPeerBrands, setHoveredPeerBrands] = useState<ReadonlySet<string> | null>(null);
  const [wsClearConfirmOpen, setWsClearConfirmOpen] = useState(false);
  useTopEscClose(wsClearConfirmOpen, () => setWsClearConfirmOpen(false));
  useEffect(() => {
    if (view !== 'ws') setWsClearConfirmOpen(false);
  }, [view]);
  const compBrandsOrder = colBrandsLive.slice(1);
  const prevBrandsSlice = compBrandsOrder.slice(0, compPage * COMP_PAGE_SIZE);
  const nextBrandsSlice = compBrandsOrder.slice((compPage + 1) * COMP_PAGE_SIZE);
  const pagerHintPrev =
    (allDraftSels.length > 0 && prevBrandsSlice.some((b) => draftBench.missing.some((s) => brandOfModel(s.modelId) === b)))
    || Boolean(hoveredPeerBrands && prevBrandsSlice.some((b) => hoveredPeerBrands.has(b)));
  const pagerHintNext =
    (allDraftSels.length > 0 && nextBrandsSlice.some((b) => draftBench.missing.some((s) => brandOfModel(s.modelId) === b)))
    || Boolean(hoveredPeerBrands && nextBrandsSlice.some((b) => hoveredPeerBrands.has(b)));

  const compsBrandsCount = compBrandsOrder.length;
  // 列宽按当前币种的价格串留足（审计 D-23）
  const cascadeFrame = useMemo(() => cascadeFrameOf(fullTree, state.currency), [fullTree, state.currency]);
  const industryCascadeFrame = useMemo(() => cascadeFrameOf(industryTree, state.currency), [industryTree, state.currency]);
  // ---- 列表态：始终展示可编辑的产品组卡，与看板默认「产品组」呈现拉齐（底部「品牌 / 合并」只作数据归类视图切换）----
  const brandOrder = useMemo(() => fullTree.map((b) => b.key), [fullTree]);
  const cards = useMemo(() => listCardsOf(mains, 'compare', { industry, countryCode, brandOrder }), [mains, industry, countryCode, brandOrder]);

  // Esc 分层：内层弹窗 / 自管 Esc 控件 → 拆组/对标引导气泡 → 编辑态两步 Esc（先清空搜索/档位筛选，再返回列表）→ M2 模板编辑取消 → 关浮窗（外壳处理）
  useEffect(() => {
    if (view !== 'ws' && !benchTipOpen && !splitTipOpen && !editingTemplate) return;
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target instanceof Element ? e.target : null;
      if (e.key !== 'Escape' || innerLayerOpen() || t?.closest(`[${ESC_SELF_ATTR}]`) != null) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (splitTipOpen) {
        dismissSplitTip();
      } else if (benchTipOpen) {
        dismissBenchTip();
      } else if (view === 'ws') {
        if (q.trim() !== '' || tier !== '') {
          setQ('');
          setTier('');
          return;
        }
        exitWorkspaceToList();
      } else if (editingTemplate) {
        setStagedMains(editingTemplate.prevMains);
        setEditingTemplate(null);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [view, q, tier, benchTipOpen, splitTipOpen, editingTemplate, dismissBenchTip, dismissSplitTip, exitWorkspaceToList]);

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
  const openWorkspace = (cardId: string | 'new', m: Mode = 'product'): void => {
    setTarget(cardId);
    setMode(isNormalGuest ? 'product' : m);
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
    setColBrands(tierColumnBrands(liveBrandKeys, head, ownBrand()));
    setView('ws');
  };
  // 精细化使用引导切换列表 / 工作区子态
  const openWorkspaceRef = useRef(openWorkspace);
  openWorkspaceRef.current = openWorkspace;
  const openRef = useRef(open);
  openRef.current = open;
  const liveMainsLenRef = useRef(liveMains.length);
  liveMainsLenRef.current = liveMains.length;
  useEffect(() => {
    const syncTourView = (desired: 'list' | 'ws' | null | undefined): void => {
      if (!desired) return;
      if (desired === 'ws' && (view !== 'ws' || targetRef.current == null)) {
        openWorkspaceRef.current('new', 'product');
      } else if (desired === 'list' && view !== 'list') {
        exitWorkspaceToList();
      }
    };
    if (open && tourRequestedViewRef?.current) {
      const targetView = tourRequestedViewRef.current;
      tourRequestedViewRef.current = null;
      syncTourView(targetView);
    }
    const onTourControl = (ev: Event): void => {
      if (!openRef.current) return;
      if (tourRequestedViewRef) tourRequestedViewRef.current = null;
      const detail = (ev as CustomEvent<PickerTourControlDetail>).detail;
      if (!detail?.open) return;
      if (detail.view) {
        syncTourView(detail.view);
      } else if (
        detail.startCreate
        && (stagedMainsRef.current.length === 0 || liveMainsLenRef.current === 0)
        && !editingTemplateRef.current
      ) {
        openWorkspaceRef.current('new', 'product');
      }
    };
    window.addEventListener(PICKER_TOUR_CONTROL_EVENT, onTourControl);
    return () => window.removeEventListener(PICKER_TOUR_CONTROL_EVENT, onTourControl);
  }, [open, view, exitWorkspaceToList, tourRequestedViewRef]);
  const openCreate = (): void => {
    openWorkspace('new', 'product');
  };
  /** 首列切换品牌：非华为品牌时华为默认置于后续第 1 列，并将竞品视口重置到首屏 */
  const assignBrand = (_colIndex: number, brand: string): void => {
    setColBrands(tierColumnBrands(liveBrandKeys, brand, ownBrand()));
    setCompPage(0);
    setCompPageSeq((n) => n + 1);
  };
  const switchMode = (nextMode: Mode): void => {
    if (isNormalGuest) return;
    setMode(nextMode);
    if (nextMode === 'tier' && draft.main) {
      const mainBrand = brandOfModel(draft.main.modelId);
      setColBrands(tierColumnBrands(liveBrandKeys, mainBrand, ownBrand()));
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
      for (const b of groupsFromBenchmark([s], countryCode, platform, { allowCrossCountryFallback: isEditingTemplate })) {
        neededBenchKeys.add(selKey(b));
      }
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
        const autoBenches = fresh.flatMap((item) =>
          groupsFromBenchmark([item], countryCode, platform, { allowCrossCountryFallback: isEditingTemplate }),
        );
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
        const benches = groupsFromBenchmark([sel], countryCode, platform, { allowCrossCountryFallback: isEditingTemplate });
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
        const benches = currentItems.flatMap((item) =>
          groupsFromBenchmark([item], countryCode, platform, { allowCrossCountryFallback: isEditingTemplate }),
        );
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
    const card = target === 'new' ? null : (baseMains.find((c) => c.id === target) ?? targetCard);
    if (!rawItems.length) {
      if (target !== 'new' && card) {
        const nextMains = baseMains.filter((c) => c.id !== card.id);
        return {
          nextMains,
          undoLabel: `已删除 ${groupDisplayName(card)}`,
          revealed: false,
          nextTargetId: nextMains[0]?.id,
        };
      }
      return null;
    }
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
    const disambiguateCardLabel = (candidate: MainProduct, peerCards: readonly MainProduct[]): MainProduct => {
      if (candidate.label?.trim() || !candidate.main) return candidate;
      const mainKey = selKey(candidate.main);
      const sameMainPeers = peerCards.filter((c) => c.id !== candidate.id && c.main != null && selKey(c.main) === mainKey);
      if (sameMainPeers.length === 0) return candidate;
      const baseName = defaultGroupName(candidate);
      const usedNames = new Set(peerCards.filter((c) => c.id !== candidate.id).map((c) => groupDisplayName(c)));
      let suffix = sameMainPeers.length + 1;
      while (usedNames.has(`${baseName} #${suffix}`)) suffix += 1;
      return { ...candidate, label: `${baseName} #${suffix}` };
    };
    if (target === 'new') {
      const rawCreated = cardFromDraft(null, anchoredDraft, countryCode, { autoBring: false });
      if (!rawCreated) return null;
      const created = disambiguateCardLabel(rawCreated, baseMains);
      const nextMains = [...baseMains, created];
      return { nextMains, undoLabel: `已添加 ${groupDisplayName(created)}`, revealed: true };
    }
    if (card) {
      const updated = cardFromDraft(isEditingTemplate ? { ...card, auto: false } : card, anchoredDraft, countryCode, { autoBring: false });
      if (!updated) return null;
      const rawFinalCard: MainProduct = card.label?.trim() ? { ...updated, label: card.label.trim() } : updated;
      const finalCard = disambiguateCardLabel(rawFinalCard, baseMains);
      const nextMains = baseMains.map((c) => (c.id === card.id ? finalCard : c));
      return { nextMains, undoLabel: `已更新 ${groupDisplayName(finalCard)}`, revealed: false, nextTargetId: finalCard.id };
    }
    return null;
  };
  const apply = (): void => {
    if (splitTipOpen) dismissSplitTip();
    const res = buildWorkspaceAppliedMains(stagedMains);
    if (!res) return;
    setWsSplitBanner(null);
    setStagedMains(res.nextMains);
    if (res.revealed) setRevealSeq((n) => n + 1);
    if (res.nextTargetId) setTargetGroupId(res.nextTargetId);
    exitWorkspaceToList();
  };
  /** 点击工作区顶栏「← 返回产品组」：自动暂存当前组修改回列表（与点外部一致）；新建组含多我司待拆组选择时不静默强合并 */
  const handleBackFromWorkspace = (): void => {
    if (splitTipOpen) dismissSplitTip();
    if (benchTipOpen) dismissBenchTip();
    const shouldStage = target !== 'new' || !hasWsSplit;
    if (shouldStage) {
      const res = buildWorkspaceAppliedMains(stagedMains);
      if (res && mainsSignatureOf(res.nextMains) !== mainsSignatureOf(stagedMains)) {
        setWsSplitBanner(null);
        setStagedMains(res.nextMains);
        if (res.revealed) setRevealSeq((n) => n + 1);
        if (res.nextTargetId) setTargetGroupId(res.nextTargetId);
      }
    }
    exitWorkspaceToList();
  };
  /** 显式放弃本组未提交的草稿改动并返回列表 */
  const cancelWorkspaceDraft = (): void => {
    if (splitTipOpen) dismissSplitTip();
    if (benchTipOpen) dismissBenchTip();
    exitWorkspaceToList();
  };
  /** 工作区顶栏 1 / 2 / 3 组间快速切换（先自动暂存当前编辑组的草稿） */
  const switchWorkspaceGroup = (nextCardId: string): void => {
    if (nextCardId === target) return;
    if (splitTipOpen) dismissSplitTip();
    if (benchTipOpen) dismissBenchTip();
    let baseList = stagedMains;
    if (target !== 'new') {
      const res = buildWorkspaceAppliedMains(stagedMains);
      if (res && mainsSignatureOf(res.nextMains) !== mainsSignatureOf(stagedMains)) {
        baseList = res.nextMains;
        setWsSplitBanner(null);
        setStagedMains(baseList);
      }
    }
    const nextCard = baseList.find((c) => c.id === nextCardId) ?? null;
    if (!nextCard) return;
    setTarget(nextCard.id);
    setDraft(draftOfCard(nextCard));
    setActiveId(nextCard.id);
    setTargetGroupId(nextCard.id);
    const head = nextCard.main ? brandOfModel(nextCard.main.modelId) : ownBrand();
    setColBrands(tierColumnBrands(liveBrandKeys, head, ownBrand()));
    setCompPage(0);
    setCompPageSeq((n) => n + 1);
  };
  const reorderStagedGroups = (fromIdx: number, toIdx: number): void => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= stagedMains.length || toIdx >= stagedMains.length) return;
    setWsSplitBanner(null);
    setStagedMains((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
  };
  const finishCommitClose = onCommitClose ?? onClose;
  /** 工作区「按我司对标拆为 K 组」（2026-12-11 Eason）：将多我司草稿拆为 K 个独立组写回产品组列表暂存态，
   *  在列表内原地框选该拆分组并挂「重新合并」闭环条（点击可把拆出的各组合并回单个产品组），最终点「应用」生效到看板。 */
  const applySplitToList = (): void => {
    if (!wsSplitGroups || wsSplitGroups.length < 2) return;
    if (splitTipOpen) dismissSplitTip();
    setSplitHoverOpen(false);
    const prevSnapshot = stagedMains;
    const rawNextMains = target === 'new'
      ? [...stagedMains, ...wsSplitGroups]
      : stagedMains.flatMap((c) => (c.id === target ? wsSplitGroups : [c]));
    // 编辑模板期间保持跨国机型无损，不按当前国家过滤剔除
    const nextMains = isEditingTemplate
      ? rawNextMains
      : (remapMainsForScope(rawNextMains, countryCode, industry, platform) ?? rawNextMains);
    // 「重新合并」目标：把本次拆出的各组合并成 1 个含全部已选产品的产品组（新建场景不会误删新选品，且立即在顶栏提供「按对标拆组」形成组内闭环）
    const combinedRes = buildWorkspaceAppliedMains(stagedMains);
    const rawMergedMains = combinedRes ? combinedRes.nextMains : prevSnapshot;
    const mergedMains = isEditingTemplate
      ? rawMergedMains
      : (remapMainsForScope(rawMergedMains, countryCode, industry, platform) ?? rawMergedMains);
    const wsSplitIdSet = new Set(wsSplitGroups.map((g) => g.id));
    const survivingSplit = nextMains.filter((c) => wsSplitIdSet.has(c.id));
    const splitCardIds = survivingSplit.map((c) => c.id);
    const ungrouped = survivingSplit.find((g) => g.label === '未分组');
    const ungroupedItems = ungrouped ? (ungrouped.main ? 1 : 0) + ungrouped.compares.length : 0;
    const benchGroups = ungrouped ? survivingSplit.length - 1 : survivingSplit.length;
    const afterSig = mainsListSig(nextMains);
    const bannerPayload: SplitBannerState = {
      totalGroups: survivingSplit.length,
      benchGroups,
      ungroupedItems,
      mergedMains,
      splitCardIds,
      afterSig,
    };
    if (!isEditingTemplate && setAutoSplitUndo) {
      setWsSplitBanner(null);
      setAutoSplitUndo({
        ...bannerPayload,
        countryCode,
        industry,
        pendingLiveSig: mainsListSig(liveMains),
      });
    } else {
      setWsSplitBanner(bannerPayload);
    }
    setStagedMains(nextMains);
    if (target === 'new') setRevealSeq((n) => n + 1);
    else if (wsSplitGroups[0]) setTargetGroupId(wsSplitGroups[0].id);
    exitWorkspaceToList();
  };
  const flushStashedOtherIndustries = (): void => {
    for (const [ind, stashed] of Object.entries(stagedByIndustryRef.current)) {
      if (ind === industry || !stashed) continue;
      persistIndustryMainsDraft(countryCode, ind as Industry, stashed, 'group');
    }
    stagedByIndustryRef.current = {};
  };
  const commitMains = (includeWorkspaceDraft: boolean): void => {
    flushStashedOtherIndustries();
    // M2 模板编辑中点外部收起面板：不把未保存的模板卡片泄漏到看板，恢复原选品并同步复位 pickerMode='group'
    if (editingTemplate) {
      const restored = editingTemplate.prevMains;
      setEditingTemplate(null);
      setStagedMains(restored);
      const restoredSig = mainsSignatureOf(restored);
      const modeReset = (state.pickerMode ?? 'group') !== 'group';
      if (restoredSig !== liveMainsSig || modeReset) {
        prevLiveMainsSigRef.current = restoredSig;
        if (modeReset) {
          actions.set({ mains: restored, pickerMode: 'group' });
        } else {
          actions.setMains(restored);
        }
      }
      return;
    }
    let finalMains = stagedMains;
    if (includeWorkspaceDraft && view === 'ws') {
      const res = buildWorkspaceAppliedMains(stagedMains);
      if (res && mainsSignatureOf(res.nextMains) !== mainsSignatureOf(stagedMains)) {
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
  const isEditingTemplateDirty = (): boolean => {
    if (!editingTemplate) return false;
    if (editingTemplate.name.trim() !== editingTemplate.initialName.trim()) return true;
    if (editingTemplate.scope !== editingTemplate.initialScope) return true;
    let effectiveCards = stagedMains;
    if (view === 'ws') {
      const res = buildWorkspaceAppliedMains(stagedMains);
      if (res) effectiveCards = res.nextMains;
    }
    return mainsListSig(effectiveCards) !== mainsListSig(editingTemplate.initialCards);
  };
  const handleDiscardClose = (): void => {
    stagedByIndustryRef.current = {};
    setDraft(emptyDraft());
    setTarget(null);
    setTemplateDiscardPrompt(null);
    if (editingTemplate) {
      setEditingTemplate(null);
      setStagedMains(liveMains);
      clearMainsUndo();
    } else if (hasCurrentPending) {
      setStagedMains(liveMains);
      clearMainsUndo();
    }
    onClose();
  };
  const handleOutsideOrCommitClose = (): void => {
    if (editingTemplate && isEditingTemplateDirty()) {
      setTemplateDiscardPrompt({ kind: 'outsideClose' });
      return;
    }
    commitMains(true);
    finishCommitClose();
  };
  const lifecycleRef = useRef({
    commitAndClose: handleOutsideOrCommitClose,
    discardAndClose: handleDiscardClose,
    commitOnly: () => { commitMains(true); },
  });
  lifecycleRef.current = {
    commitAndClose: handleOutsideOrCommitClose,
    discardAndClose: handleDiscardClose,
    commitOnly: () => { commitMains(true); },
  };
  useEffect(() => {
    if (commitAndCloseRef) commitAndCloseRef.current = () => lifecycleRef.current.commitAndClose();
    if (discardAndCloseRef) discardAndCloseRef.current = () => lifecycleRef.current.discardAndClose();
    if (commitOnlyRef) commitOnlyRef.current = () => lifecycleRef.current.commitOnly();
    return () => {
      if (commitAndCloseRef) commitAndCloseRef.current = null;
      if (discardAndCloseRef) discardAndCloseRef.current = null;
      if (commitOnlyRef) commitOnlyRef.current = null;
    };
  }, [commitAndCloseRef, discardAndCloseRef, commitOnlyRef]);
  const clearDraft = (): void => {
    setDraft(emptyDraft());
  };

  // 存为模板（支持本国 / 公共两层，每层上限 10 个，支持单组或勾选多组存成大模板）与 M2 原地编辑
  const allIndustryCombos = useSyncExternalStore(subscribeCombos, () => readCombosSnapshot(industry));
  const countryCombos = useMemo(
    () => allIndustryCombos.filter((c) => comboScopeOf(c) === 'country' && c.countryCode === countryCode),
    [allIndustryCombos, countryCode],
  );
  const publicCombos = useMemo(
    () => allIndustryCombos.filter((c) => comboScopeOf(c) === 'public'),
    [allIndustryCombos],
  );
  const currentScopeLabels = useMemo(() => scopeLabels({ countryCode, industry }), [countryCode, industry]);

  const openSaveDialog = (initialCards: MainProduct[]): void => {
    if (!initialCards.length) return;
    const selectedIds = initialCards.map((c) => c.id);
    const countryRemapped = remapMainsForScope(initialCards, countryCode, industry) ?? [];
    const inCountry = countryRemapped.length
      ? readCombosByScope(industry, 'country', countryCode).find((x) => matchesComboSignature(x, countryRemapped))
      : undefined;
    const inPublic = !inCountry
      ? readCombosByScope(industry, 'public').find((x) => matchesComboSignature(x, initialCards))
      : undefined;
    const existing = inCountry ?? inPublic;
    const initialScope: ComboScope = inPublic ? 'public' : 'country';
    setSaveDialog({
      value: existing ? existing.label : defaultTemplateName(initialScope === 'country' && countryRemapped.length ? countryRemapped : initialCards),
      scope: initialScope,
      allCards: mains,
      selectedIds,
      nameDirty: false,
    });
  };
  const { message } = App.useApp();
  const autoNameForIds = (allCards: MainProduct[], nextIds: string[], scope: ComboScope): string => {
    const idSet = new Set(nextIds);
    const picked = allCards.filter((c) => idSet.has(c.id));
    if (!picked.length) return '';
    const effectivePicked = scope === 'country' ? (remapMainsForScope(picked, countryCode, industry) ?? []) : picked;
    const checkCards = effectivePicked.length ? effectivePicked : picked;
    const existing = readCombosByScope(industry, scope, countryCode).find((x) => matchesComboSignature(x, checkCards));
    return existing ? existing.label : defaultTemplateName(checkCards);
  };
  const updateDialogSelection = (nextIds: string[]): void => {
    setSaveDialog((d) => {
      if (!d) return d;
      return {
        ...d,
        selectedIds: nextIds,
        value: d.nameDirty ? d.value : autoNameForIds(d.allCards, nextIds, d.scope),
      };
    });
  };
  const confirmSave = (): void => {
    if (!saveDialog) return;
    const selectedSet = new Set(saveDialog.selectedIds);
    const selectedCards = saveDialog.allCards.filter((c) => selectedSet.has(c.id));
    const cardsToPersist = saveDialog.scope === 'country'
      ? (remapMainsForScope(selectedCards, countryCode, industry) ?? [])
      : selectedCards;
    if (cardsToPersist.length === 0) return;
    const res = saveScopedCombo({
      industry,
      countryCode,
      scope: saveDialog.scope,
      label: saveDialog.value,
      cards: cardsToPersist,
    });
    if (!res.ok) return;
    message.success(`${res.updated ? '已更新模板' : '已存为模板'}「${res.combo.label}」`);
    setSaveDialog(null);
  };

  const cloneComboCards = (cardsToClone: readonly MainProduct[]): MainProduct[] =>
    cardsToClone.map((c) => ({
      ...c,
      main: c.main ? { ...c.main, skuIds: [...c.main.skuIds] } : null,
      compares: c.compares.map((x) => ({ ...x, skuIds: [...x.skuIds] })),
      ...(c.compareSources ? { compareSources: { ...c.compareSources } } : {}),
      ...(c.excluded ? { excluded: [...c.excluded] } : {}),
    }));

  const doStartEditTemplate = (combo: StoredCombo): void => {
    const prevMains = editingTemplate ? editingTemplate.prevMains : stagedMains;
    const clonedCards = cloneComboCards(combo.cards);
    const initialCards = cloneComboCards(combo.cards);
    const initialScope = comboScopeOf(combo);
    setWsSplitBanner(null);
    setIncludeCrossCountry(true);
    setEditingTemplate({
      target: combo,
      targetId: comboIdentity(combo),
      name: combo.label,
      scope: initialScope,
      initialCards,
      initialName: combo.label,
      initialScope,
      prevMains,
    });
    setStagedMains(clonedCards);
  };

  // M2 原地编辑模板：把模板产品组直接装入下方 GroupCardList，复用全部增删改/拆组/调规格能力；未保存修改切换其他模板前二次确认
  const startEditTemplate = (combo: StoredCombo): void => {
    if (editingTemplate && comboIdentity(combo) === editingTemplate.targetId) return;
    if (editingTemplate && isEditingTemplateDirty()) {
      setTemplateDiscardPrompt({ kind: 'switchTemplate', nextCombo: combo });
      return;
    }
    doStartEditTemplate(combo);
  };
  const cancelEditTemplate = (): void => {
    if (!editingTemplate) return;
    setTemplateDiscardPrompt(null);
    setStagedMains(editingTemplate.prevMains);
    setEditingTemplate(null);
  };
  const handleDeletedTemplate = (combo: StoredCombo): void => {
    if (editingTemplate && comboIdentity(combo) === editingTemplate.targetId) {
      setTemplateDiscardPrompt(null);
      setStagedMains(editingTemplate.prevMains);
      setEditingTemplate(null);
    }
  };
  const templateEditBarProps: TemplateEditBarProps | null = useMemo(() => {
    if (!editingTemplate) return null;
    const trimmed = editingTemplate.name.trim();
    const all = readCombosOf(industry);
    const origIdx = locateCombo(all, editingTemplate.target);
    const targetPeers = all.filter((c, i) => {
      if (i === origIdx) return false;
      const sc = comboScopeOf(c);
      if (sc !== editingTemplate.scope) return false;
      return sc === 'public' || c.countryCode === countryCode;
    });
    const scopeLabel = editingTemplate.scope === 'country' ? '本国' : '公共';
    const totalKeys = new Set<string>();
    for (const c of stagedMains) {
      if (c.main) totalKeys.add(selKey(c.main));
      for (const cmp of c.compares) totalKeys.add(selKey(cmp));
    }
    const remappedForCountry = remapMainsForScope(stagedMains, countryCode, industry) ?? [];
    const availKeys = new Set<string>();
    for (const c of remappedForCountry) {
      if (c.main) availKeys.add(selKey(c.main));
      for (const cmp of c.compares) availKeys.add(selKey(cmp));
    }
    const pruneCountryMissingCount = Math.max(0, totalKeys.size - availKeys.size);
    const retainedCountryCount = availKeys.size;
    let error: string | null = null;
    if (stagedMains.length === 0) {
      error = '请至少保留 1 个产品组';
    } else if (!trimmed) {
      error = '请输入模板名称';
    } else if (targetPeers.some((c) => c.label === trimmed)) {
      error = `${scopeLabel}已有同名模板「${trimmed}」，请换个名称`;
    } else if (targetPeers.length >= TEMPLATE_SCOPE_CAP) {
      error = `${scopeLabel}模板已满（${TEMPLATE_SCOPE_CAP}/${TEMPLATE_SCOPE_CAP}），请先删除旧模板或留在原层级`;
    } else if (editingTemplate.scope === 'country' && (remappedForCountry.length === 0 || retainedCountryCount === 0)) {
      error = `模板内产品在${currentScopeLabels.country}均无数据，无法存为本国模板（请保持为公共模板或添加本国在售产品）`;
    }
    return {
      targetId: editingTemplate.targetId,
      name: editingTemplate.name,
      scope: editingTemplate.scope,
      countryCount: countryCombos.length,
      publicCount: publicCombos.length,
      countryName: currentScopeLabels.country,
      industryLabel: currentScopeLabels.industry,
      error,
      canSave: error == null,
      pruneCountryMissingCount,
      retainedCountryCount,
    };
  }, [editingTemplate, industry, countryCode, stagedMains, countryCombos.length, publicCombos.length, currentScopeLabels]);

  const confirmEditTemplate = (): void => {
    if (!editingTemplate || !templateEditBarProps?.canSave) return;
    const cardsToSave = editingTemplate.scope === 'country'
      ? (remapMainsForScope(stagedMains, countryCode, industry) ?? [])
      : stagedMains;
    const prunedCount = editingTemplate.scope === 'country' ? (templateEditBarProps.pruneCountryMissingCount ?? 0) : 0;
    const res = saveScopedCombo({
      industry,
      countryCode,
      scope: editingTemplate.scope,
      label: editingTemplate.name,
      cards: cardsToSave,
      editingTarget: editingTemplate.target,
    });
    if (!res.ok) {
      message.warning(res.message);
      return;
    }
    message.success(
      prunedCount > 0
        ? `已保存模板「${res.combo.label}」（已自动剔除 ${prunedCount} 款本国无数据产品）`
        : `已保存模板「${res.combo.label}」`,
    );
    setTemplateDiscardPrompt(null);
    setStagedMains(editingTemplate.prevMains);
    setEditingTemplate(null);
  };

  const saveAndApplyEditTemplate = (): void => {
    if (!editingTemplate || !templateEditBarProps?.canSave) return;
    const cardsToSave = editingTemplate.scope === 'country'
      ? (remapMainsForScope(stagedMains, countryCode, industry) ?? [])
      : stagedMains;
    const res = saveScopedCombo({
      industry,
      countryCode,
      scope: editingTemplate.scope,
      label: editingTemplate.name,
      cards: cardsToSave,
      editingTarget: editingTemplate.target,
    });
    if (!res.ok) {
      message.warning(res.message);
      return;
    }
    const dashboardCards = (remapMainsForScope(cardsToSave, countryCode, industry) ?? []).map((c) => ({
      ...c,
      id: c.id,
    }));
    flushStashedOtherIndustries();
    setTemplateDiscardPrompt(null);
    setWsSplitBanner(null);
    setEditingTemplate(null);
    const nextDashboardMains = dashboardCards.length > 0 ? dashboardCards : editingTemplate.prevMains;
    const finalSig = mainsSignatureOf(nextDashboardMains);
    const modeReset = (state.pickerMode ?? 'group') !== 'group';
    prevLiveMainsSigRef.current = finalSig;
    setStagedMains(nextDashboardMains);
    if (modeReset) {
      actions.set({ mains: nextDashboardMains, pickerMode: 'group' });
    } else {
      actions.setMains(nextDashboardMains);
    }
    message.success(
      dashboardCards.length > 0
        ? `已保存模板「${res.combo.label}」并应用到看板`
        : `已保存模板「${res.combo.label}」（当前国家暂无该模板在售产品）`,
    );
    finishCommitClose();
  };

  const performSwitchIndustry = (nextInd: Industry): void => {
    if (editingTemplate) {
      const prevDraft = editingTemplate.prevMains;
      if (mainsSignatureOf(prevDraft) !== liveMainsSig) {
        stagedByIndustryRef.current[industry] = prevDraft;
      } else {
        delete stagedByIndustryRef.current[industry];
      }
      setEditingTemplate(null);
    } else if (hasCurrentPending) {
      stagedByIndustryRef.current[industry] = stagedMains;
    } else {
      delete stagedByIndustryRef.current[industry];
    }
    actions.set({ industry: nextInd });
  };

  const confirmDiscardTemplateEdit = (): void => {
    const prompt = templateDiscardPrompt;
    setTemplateDiscardPrompt(null);
    if (!prompt) return;
    if (prompt.kind === 'outsideClose') {
      if (view === 'ws') exitWorkspaceToList();
      commitMains(false);
      finishCommitClose();
      return;
    }
    if (prompt.kind === 'switchIndustry') {
      performSwitchIndustry(prompt.nextIndustry);
      return;
    }
    if (prompt.kind === 'switchTemplate') {
      doStartEditTemplate(prompt.nextCombo);
    }
  };

  // 列表态顶栏精简为「产业切换（轻灰胶囊底 + 白色高亮块）+ 关闭」（视觉方案 A）
  const pickerHeaderSegTheme: ThemeConfig = {
    ...filterBarTheme,
    components: {
      ...filterBarTheme.components,
      Segmented: {
        trackBg: '#f4f4f5',
        trackPadding: 2,
        itemSelectedBg: color.canvas,
        itemSelectedColor: color.ink,
        itemColor: '#71717a',
        itemHoverColor: color.ink,
        itemHoverBg: 'rgba(0, 0, 0, 0.03)',
      },
    },
  };
  const header = view === 'list' && (
    <div data-testid="view-switch-row" style={{ boxSizing: 'border-box', height: G.headerH, display: 'flex', alignItems: 'center', gap: 12, padding: `0 12px 0 ${G.panelPadX}px`, borderBottom: '1px solid #f0f0f0', position: 'relative', flexShrink: 0 }}>
      <ConfigProvider theme={pickerHeaderSegTheme}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, overflowX: 'auto', scrollbarWidth: 'none' }}>
          <Segmented
            aria-label="产业"
            value={industry}
            onChange={(v) => {
              const nextInd = v as Industry;
              if (nextInd === industry) return;
              if (editingTemplate && isEditingTemplateDirty()) {
                setTemplateDiscardPrompt({ kind: 'switchIndustry', nextIndustry: nextInd });
                return;
              }
              performSwitchIndustry(nextInd);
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

  const editingGroupIdx = target != null && target !== 'new' ? mains.findIndex((c) => c.id === target) : -1;
  const wsTitleText = target === 'new'
    ? '新建产品组'
    : editingGroupIdx >= 0 && targetCard
      ? `编辑第 ${editingGroupIdx + 1} 组 · ${groupDisplayName(targetCard)}`
      : (targetCard?.label?.trim() ? `编辑 · ${targetCard.label.trim()}` : '编辑产品组');

  const body = view === 'list' ? (
    <GroupCardList
      cards={cards}
      basis="compare"
      mains={stagedMains}
      onChangeMains={setStagedMains}
      onApply={handleListApply}
      hasPendingChanges={hasPendingChanges}
      showPrice={homeShowPrice}
      onShowPriceChange={setHomeShowPrice}
      scrollToEndKey={revealSeq}
      onOpenGroup={openWorkspace}
      onCreateGroup={openCreate}
      onReorderGroup={reorderStagedGroups}
      onSaveTemplate={(card) => openSaveDialog([card])}
      onSaveAllTemplate={() => openSaveDialog(stagedMains)}
      externalSplitBanner={wsSplitBanner}
      onDismissExternalSplitBanner={() => setWsSplitBanner(null)}
      editingTemplate={templateEditBarProps}
      onEditTemplate={startEditTemplate}
      onDeletedTemplate={handleDeletedTemplate}
      onChangeEditTemplateName={(name) => setEditingTemplate((prev) => (prev ? { ...prev, name } : prev))}
      onChangeEditTemplateScope={(scope) => setEditingTemplate((prev) => (prev ? { ...prev, scope } : prev))}
      onConfirmEditTemplate={confirmEditTemplate}
      onSaveAndApplyEditTemplate={saveAndApplyEditTemplate}
      onCancelEditTemplate={cancelEditTemplate}
      disableSplit={isNormalGuest}
    />
  ) : (
    <>
      {/* 编辑对象行 */}
      <div style={{ boxSizing: 'border-box', height: G.contextH, display: 'flex', alignItems: 'center', gap: 8, padding: `0 ${G.panelPadX}px`, borderBottom: `1px solid ${color.hairline}`, minWidth: 0, position: 'relative', flexShrink: 0 }}>
        <button
          type="button"
          onClick={handleBackFromWorkspace}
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
        <strong data-testid="picker-title" className="lpl-ellipsis" style={{ fontSize: 12, fontWeight: 600, color: color.ink, flexShrink: 0, maxWidth: 220 }}>
          {wsTitleText}
        </strong>
        {target !== 'new' && mains.length > 1 && (
          <span
            role="group"
            aria-label="切换编辑产品组"
            data-testid="picker-ws-group-switcher"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}
          >
            {mains.map((g, idx) => {
              const active = g.id === target;
              const gName = groupDisplayName(g);
              return (
                <button
                  key={g.id}
                  type="button"
                  data-testid="picker-ws-group-pill"
                  aria-current={active ? 'true' : undefined}
                  aria-label={`切换到第 ${idx + 1} 组 ${gName}`}
                  title={`第 ${idx + 1} 组 · ${gName}`}
                  className={active ? 'tnum' : 'tnum lpl-pk-ghost'}
                  onClick={() => switchWorkspaceGroup(g.id)}
                  style={{
                    ...NUM,
                    minWidth: 20,
                    height: 20,
                    padding: '0 5px',
                    borderRadius: 5,
                    border: `1px solid ${active ? selectAccent : color.hairline}`,
                    background: active ? selectSoft : color.canvasSoft2,
                    color: active ? selectSoftInk : color.body,
                    font: 'inherit',
                    fontSize: 11,
                    fontWeight: active ? 600 : 500,
                    lineHeight: '18px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: active ? 'default' : 'pointer',
                    boxSizing: 'border-box',
                  }}
                >
                  {idx + 1}
                </button>
              );
            })}
          </span>
        )}
        <button type="button" aria-label="关闭产业与产品" title="关闭（Esc）" className="lpl-pk-ghost" onClick={handleDiscardClose} style={{ width: 28, height: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: radius.control, background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0, padding: 0, marginLeft: 'auto' }}>
          <CloseOutlined aria-hidden style={{ fontSize: 13 }} />
        </button>
      </div>
      {/* 工具行 */}
      <div data-testid="selector-toolbar" style={{ height: G.toolbarH, display: 'flex', alignItems: 'center', gap: 10, padding: `0 ${G.panelPadX}px`, position: 'relative', flexShrink: 0, overflowX: 'auto', scrollbarWidth: 'none', boxSizing: 'border-box' }}>
        {!isNormalGuest && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span style={{ fontSize: 12, color: color.mute }}>筛选方式</span>
          <span
            role="radiogroup"
            aria-label="筛选方式"
            data-testid="picker-mode-control"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              height: 24,
              padding: 2,
              borderRadius: radius.control,
              background: color.canvasSoft2,
              boxSizing: 'border-box',
            }}
          >
            <button
              type="button"
              role="radio"
              aria-checked={effectiveMode === 'product'}
              title="按品牌 → 系列 → 型号 → 配置级联自由多选，任意产品可一键切换对标"
              onClick={() => switchMode('product')}
              style={{
                height: 20,
                padding: '0 8px',
                border: 'none',
                borderRadius: 4,
                font: 'inherit',
                fontSize: 12,
                fontWeight: effectiveMode === 'product' ? 500 : 400,
                background: effectiveMode === 'product' ? color.canvas : 'transparent',
                color: effectiveMode === 'product' ? color.ink : color.body,
                boxShadow: effectiveMode === 'product' ? '0 1px 2px rgba(15, 23, 42, 0.08)' : 'none',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                display: 'inline-flex',
                alignItems: 'center',
              }}
            >
              {isPublicTemplateEdit ? '按产品（含他国）' : '按产品'}
            </button>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                height: 20,
                borderRadius: 4,
                background: effectiveMode === 'tier' ? color.canvas : 'transparent',
                boxShadow: effectiveMode === 'tier' ? '0 1px 2px rgba(15, 23, 42, 0.08)' : 'none',
                transition: 'background-color 140ms ease',
              }}
            >
              <button
                type="button"
                role="radio"
                aria-checked={effectiveMode === 'tier'}
                title="二维矩阵按档位与品牌平权多选，支持整档 / 整品牌 / 品牌×档位全选，任意产品可一键切换对标"
                onClick={() => switchMode('tier')}
                style={{
                  height: 20,
                  padding: effectiveMode === 'tier' ? '0 6px 0 8px' : '0 8px',
                  border: 'none',
                  borderRadius: 4,
                  font: 'inherit',
                  fontSize: 12,
                  fontWeight: effectiveMode === 'tier' ? 500 : 400,
                  background: 'transparent',
                  color: effectiveMode === 'tier' ? color.ink : color.body,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                按档位
              </button>
              {effectiveMode === 'tier' && (
                <span
                  role="group"
                  aria-label="展示粒度"
                  data-testid="tier-granularity-switch"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 1,
                    paddingRight: 2,
                  }}
                >
                  <span aria-hidden style={{ width: 1, height: 10, background: color.hairlineStrong, margin: '0 3px 0 0' }} />
                  <button
                    type="button"
                    aria-pressed={tierGranularity === 'model'}
                    title="按型号聚合：每个型号占一行，日常对标更清爽"
                    onClick={() => setTierGranularity('model')}
                    style={{
                      height: 16,
                      padding: '0 5px',
                      border: 'none',
                      borderRadius: 3,
                      font: 'inherit',
                      fontSize: 11,
                      fontWeight: tierGranularity === 'model' ? 600 : 400,
                      background: tierGranularity === 'model' ? selectSoft : 'transparent',
                      color: tierGranularity === 'model' ? selectSoftInk : color.mute,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      lineHeight: '16px',
                    }}
                  >
                    按型号
                  </button>
                  <button
                    type="button"
                    aria-pressed={tierGranularity === 'config'}
                    title="按配置展开：每个配置独立成行并按真实价格落档，精准覆盖跨档高配"
                    onClick={() => setTierGranularity('config')}
                    style={{
                      height: 16,
                      padding: '0 5px',
                      border: 'none',
                      borderRadius: 3,
                      font: 'inherit',
                      fontSize: 11,
                      fontWeight: tierGranularity === 'config' ? 600 : 400,
                      background: tierGranularity === 'config' ? selectSoft : 'transparent',
                      color: tierGranularity === 'config' ? selectSoftInk : color.mute,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      lineHeight: '16px',
                    }}
                  >
                    按配置
                  </button>
                </span>
              )}
            </span>
          </span>
        </span>
        )}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span style={{ fontSize: 12, color: color.mute }}>排序方式</span>
          <Segmented size="small" aria-label="排序方式" value={sort} onChange={(v) => setSort(v as 'price' | 'name')} options={[{ label: '价格', value: 'price' }, { label: '名称', value: 'name' }]} />
        </span>
        <Checkbox
          data-testid="picker-show-price-toggle"
          checked={effectiveShowPrice}
          onChange={(e) => setEffectiveShowPrice(e.target.checked)}
          style={{ fontSize: 12, color: color.body, whiteSpace: 'nowrap', flexShrink: 0 }}
        >
          显示价格
        </Checkbox>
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
        {effectiveMode === 'product' && isPublicTemplateEdit && (
          <Checkbox
            data-testid="cascade-include-cross-country"
            checked={includeCrossCountry}
            onChange={(e) => setIncludeCrossCountry(e.target.checked)}
            style={{ fontSize: 12, color: color.body, whiteSpace: 'nowrap', flexShrink: 0 }}
          >
            含他国型号
          </Checkbox>
        )}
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
            <Select size="small" aria-label="价格档位" value={tier} onChange={setTier} style={{ width: G.rightSlotW }} popupMatchSelectWidth={false} getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body} options={tierFilterOptions(industry, countryCode, platform, effectiveCrossCountry)} />
          )}
        </div>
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
            platform={platform}
            currency={state.currency}
            colBrands={colBrandsLive}
            compPage={compPage}
            compPageSeq={compPageSeq}
            granularity={tierGranularity}
            showPrice={effectiveShowPrice}
            matrixModelIds={matrixModelIds}
            matrixByModelId={matrixByModelId}
            matrixSelKeys={matrixSelKeys}
            editingPublicTpl={isPublicTemplateEdit}
            onSwitchToCrossCountryProduct={
              isPublicTemplateEdit
                ? () => {
                    setIncludeCrossCountry(true);
                    switchMode('product');
                  }
                : undefined
            }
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
            onHoverPeerBrands={setHoveredPeerBrands}
            onClearSearch={() => setQ('')}
          />
        ) : (
          <ProductCascade
            fullTree={effectiveCrossCountry ? industryTree : fullTree}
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
            allowCrossCountry={effectiveCrossCountry}
            showPrice={effectiveShowPrice}
            onToggle={toggleProduct}
            onToggleMany={toggleMany}
            onBringBenchmarks={bringBenchmarksFor}
            onRemoveBenchmarks={removeBenchmarksFor}
            onClearSearch={() => { setQ(''); setTier(''); }}
            frame={effectiveCrossCountry ? industryCascadeFrame : cascadeFrame}
          />
        )}
      </div>
      {/* 底栏：一个容器、一条中线（控件统一 28 高；2026-12-11 移除冗余「对标已齐」，将「自动带出对标」落位底栏左位并配首次功能说明） */}
      <div data-testid="picker-footer" style={{ boxSizing: 'border-box', minHeight: G.footerH, borderTop: `1px solid ${color.hairline}`, padding: `8px ${G.panelPadX}px`, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, position: 'relative', flexShrink: 0 }}>
        <span className="tnum" data-testid="picker-count" style={{ ...NUM, fontSize: 12, color: color.body, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }}>
          {(() => {
            const distinctModels = new Set([draft.main, ...draft.comps].filter((s): s is ProductSelection => s != null).map((s) => s.modelId)).size;
            return count > distinctModels ? (
              <span>
                已选 <b style={{ color: color.ink, fontWeight: 600 }}>{distinctModels}</b> 款（
                <b style={{ color: color.ink, fontWeight: 600 }}>{count}</b> 个配置）
              </span>
            ) : (
              <span>已选 <b style={{ color: color.ink, fontWeight: 600 }}>{count}</b> 款</span>
            );
          })()}
        </span>
        {effectiveMode === 'tier' && isPublicTemplateEdit && crossCountryDraftSels.length > 0 && (
          <button
            type="button"
            data-testid="ws-cross-country-switch-cascade"
            onClick={() => {
              setIncludeCrossCountry(true);
              switchMode('product');
            }}
            className="lpl-pk-ghost"
            style={{
              height: 24,
              padding: '0 8px',
              borderRadius: radius.control,
              border: `1px solid ${color.hairline}`,
              background: color.canvasSoft2,
              color: selectSoftInk,
              font: 'inherit',
              fontSize: 11.5,
              fontWeight: 500,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            含 {crossCountryDraftSels.length} 款他国产品 · 去按产品管理
          </button>
        )}
        <span aria-hidden style={{ width: 1, height: 14, background: color.hairline, flexShrink: 0 }} />
        <span
          style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}
          onMouseEnter={() => { if (!benchTipOpen) scheduleBenchHover(true); }}
          onMouseLeave={() => scheduleBenchHover(false)}
        >
          {(benchTipOpen || benchHoverOpen) && (
            <div
              role={benchTipOpen ? 'dialog' : 'tooltip'}
              aria-label="自动带出竞品功能说明"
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
                onDismiss={dismissBenchTip}
                onTurnOff={benchTipOpen && autoBench ? turnOffAndDismissBenchTip : undefined}
                onTurnOn={benchTipOpen && !autoBench ? handleToggleAutoBench : undefined}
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
            aria-label="自动带出竞品"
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
            <span>自动带出竞品</span>
            <QuestionCircleOutlined aria-hidden style={{ fontSize: 11, opacity: 0.72 }} />
          </button>
        </span>
        <span style={{ flex: '1 1 8px' }} />
        <Popconfirm
          open={wsClearConfirmOpen && count > 0}
          onOpenChange={(next) => setWsClearConfirmOpen(count > 0 ? next : false)}
          disabled={!count}
          zIndex={POPOVER_Z + 12}
          placement="topRight"
          title={`清空当前已选的 ${count} 款产品？`}
          okText="确认清空"
          cancelText="取消"
          okButtonProps={{ danger: true, size: 'small' }}
          cancelButtonProps={{ size: 'small' }}
          onConfirm={() => {
            setWsClearConfirmOpen(false);
            clearDraft();
          }}
        >
          <button
            type="button"
            data-testid="picker-clear"
            disabled={!count}
            onClick={(e) => e.stopPropagation()}
            className="lpl-pk-ghost"
            style={{ ...FOOTER_BTN, opacity: count ? 1 : 0.5, cursor: count ? 'pointer' : 'not-allowed' }}
          >
            清空
          </button>
        </Popconfirm>
        <button
          type="button"
          data-testid="picker-ws-cancel"
          aria-label="取消当前组修改"
          onClick={cancelWorkspaceDraft}
          className="lpl-pk-ghost"
          style={{ ...FOOTER_BTN, color: color.body }}
        >
          取消
        </button>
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
                <SplitPreviewBody
                  groups={wsSplitGroups}
                  showActions={splitTipOpen}
                  onDismiss={dismissSplitTip}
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
        {(() => {
          const canApplyWorkspace = target !== 'new' || Boolean(draft.main);
          return (
            <button
              type="button"
              data-testid="picker-apply"
              onClick={apply}
              disabled={!canApplyWorkspace}
              title={canApplyWorkspace ? undefined : '先勾选至少 1 款产品'}
              className={canApplyWorkspace ? 'lpl-pk-primary' : undefined}
              style={{ ...FOOTER_PRIMARY, opacity: canApplyWorkspace ? 1 : 0.5, cursor: canApplyWorkspace ? 'pointer' : 'not-allowed' }}
            >
              {target === 'new' ? '添加产品组' : '应用产品组'}
            </button>
          );
        })()}
      </div>
    </>
  );

  return (
    <div style={{ position: 'relative', minWidth: 0 }}>
      {header}
      {body}
      <SaveTemplateDialog
        dialog={saveDialog}
        countryCombos={countryCombos}
        publicCombos={publicCombos}
        countryCode={countryCode}
        industry={industry}
        countryName={currentScopeLabels.country}
        industryLabel={currentScopeLabels.industry}
        onChangeValue={(v) => setSaveDialog((d) => (d ? { ...d, value: v, nameDirty: true } : d))}
        onChangeScope={(scope) => setSaveDialog((d) => (d ? { ...d, scope, value: d.nameDirty ? d.value : autoNameForIds(d.allCards, d.selectedIds, scope) } : d))}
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
      {templateDiscardPrompt != null && (
        <Modal
          open
          title="放弃模板修改"
          okText="放弃修改"
          cancelText="继续编辑"
          zIndex={1650}
          width={388}
          okButtonProps={{ danger: true }}
          onOk={confirmDiscardTemplateEdit}
          onCancel={() => setTemplateDiscardPrompt(null)}
        >
          <div data-testid="template-dirty-confirm-modal" style={{ fontSize: 13, color: color.body, lineHeight: '20px' }}>
            模板修改尚未保存，确定放弃当前修改？
          </div>
        </Modal>
      )}
    </div>
  );
}

