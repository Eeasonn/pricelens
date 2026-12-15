// ============================================================
// 首次进入交互式使用引导（2026-12-11 Eason 重构）：
// · 精简 4 步（访客）/ 5 步（管理员），去长篇说教，全程图示 + 1 句核心文案；
// · 四块拼合「可穿透聚光灯」：高亮区域直接开放点击，用户真实点击产品入口 →
//   + 添加产品组 → 勾选产品 → 添加产品组 → 应用，即可亲眼看到下方走势图实时生效，
//   每一步完成自动推进（同时保留「下一步 / 跳过」兜底，绝不卡死）；
// · 第 1 步即用直观示意图与实时组数对照建立核心心智：「1 个产品组 = 1 张走势图」；
// · 页头右上角「使用引导」按钮随时可重新触发（ONBOARDING_EVENT）。
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CloseOutlined, CompassOutlined } from '@ant-design/icons';
import { isNormalGuestSession, useAuthSession } from '../auth/session';
import { canAccessAdmin } from '../access/role';
import { hasAdminSurface, isDataToolOnly } from '../appSurface';
import { isServiceMode } from '../data/serviceMode';
import { useChartContent } from '../state/chartContent';
import { useFilters } from '../state/FiltersContext';
import { ESC_SELF_ATTR, innerLayerOpen } from './ProductPicker/pickerBits';
import { useOptionalSlotUi } from './ProductPicker/slotUi';
import {
  PICKER_TOUR_CONTROL_EVENT,
  PICKER_TOUR_STATE_EVENT,
  type PickerTourControlDetail,
  type PickerTourStateDetail,
} from './ProductPicker/ProductPickerModal';
import { brandColor, color, font, fontSize, motion, radius, selectAccent, selectSoft, selectSoftInk, shadow } from '../theme/tokens';
import { prefersReducedMotion } from '../theme/motion';

export type OnboardingBucket = 'viewer' | 'admin';

export const ONBOARDING_EVENT = 'lpl:open-onboarding';
export const ONBOARDING_STORAGE_PREFIX = 'LPL3.ui.onboardingV2.';
export const ONBOARDING_AUTO_DELAY_MS = 450;

const OVERLAY_Z = 1700;
const CARD_W = 340;
const SPOT_PAD = 4;
const VIEWPORT_MARGIN = 14;
const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;

type StepId = 'concept-entry' | 'picker-list-map' | 'picker-ws-try' | 'chart-explore' | 'admin-publish';

interface TourStepDef {
  id: StepId;
  selector: string;
  fallbackSelector?: string;
  fallbackSelectors?: readonly string[];
  pickerMode: 'closed' | 'list' | 'ws';
  adminOnly?: boolean;
}

const ALL_STEPS: readonly TourStepDef[] = [
  {
    id: 'concept-entry',
    selector: '[data-testid="product-picker-entry"]',
    fallbackSelector: '[data-lpl-filter-bar]',
    pickerMode: 'closed',
  },
  {
    id: 'picker-list-map',
    selector: '[data-testid="product-picker-dropdown"]',
    fallbackSelector: '[data-testid="product-picker-entry"]',
    pickerMode: 'list',
  },
  {
    id: 'picker-ws-try',
    selector: '[data-testid="product-picker-dropdown"]',
    fallbackSelector: '[data-testid="product-picker-entry"]',
    pickerMode: 'ws',
  },
  {
    id: 'chart-explore',
    selector: '[data-testid="chart-tool-row"]',
    fallbackSelectors: [
      '[data-testid="chart-display-basis"]',
      '[data-testid="platform-compare-header"]',
      '[data-testid="platform-compare-toolbar"]',
      '[data-testid="platform-compare-view"]',
      '[data-lpl-trend] .lpl-card-body-pad',
      '[data-lpl-trend]',
    ],
    pickerMode: 'closed',
  },
  {
    id: 'admin-publish',
    selector: '[data-testid="header-admin"]',
    pickerMode: 'closed',
    adminOnly: true,
  },
];

export function onboardingBucketOf(role: string | null | undefined): OnboardingBucket {
  return hasAdminSurface() && canAccessAdmin((role as Parameters<typeof canAccessAdmin>[0]) ?? null) ? 'admin' : 'viewer';
}

export function isOnboardingSeen(bucket: OnboardingBucket): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(ONBOARDING_STORAGE_PREFIX + bucket) === '1';
  } catch {
    return false;
  }
}

export function markOnboardingSeen(bucket: OnboardingBucket): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(ONBOARDING_STORAGE_PREFIX + bucket, '1');
  } catch {
    /* 受限环境静默兜底 */
  }
}

export function resetOnboardingSeen(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(`${ONBOARDING_STORAGE_PREFIX}viewer`);
    localStorage.removeItem(`${ONBOARDING_STORAGE_PREFIX}admin`);
  } catch {
    /* 静默兜底 */
  }
}

/** 外部入口（页头右上角「使用引导」按钮）随时触发导览 */
export function openOnboardingTour(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(ONBOARDING_EVENT));
}

function dispatchPickerControl(detail: PickerTourControlDetail & { commit?: boolean }): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(PICKER_TOUR_CONTROL_EVENT, { detail }));
}

function queryAnchor(step: TourStepDef): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const primary = document.querySelector<HTMLElement>(step.selector);
  if (primary) return primary;
  if (step.fallbackSelector) {
    const fb = document.querySelector<HTMLElement>(step.fallbackSelector);
    if (fb) return fb;
  }
  if (step.id === 'chart-explore') {
    for (const sel of [
      '[data-testid="chart-display-basis"]',
      '[data-testid="platform-compare-header"]',
      '[data-testid="platform-compare-toolbar"]',
      '[data-testid="platform-compare-view"]',
    ]) {
      const hit = document.querySelector<HTMLElement>(sel);
      if (hit) return hit;
    }
    const backBtn = document.querySelector<HTMLElement>('[data-lpl-trend] button.lpl-text-entry');
    const multiPlatHeader = backBtn?.closest<HTMLElement>('[data-export-hide="true"]');
    if (multiPlatHeader) return multiPlatHeader;
    const chartCardBody = document.querySelector<HTMLElement>('[data-lpl-trend] .lpl-card-body-pad');
    if (chartCardBody) return chartCardBody;
  }
  if (step.fallbackSelectors) {
    for (const sel of step.fallbackSelectors) {
      const hit = document.querySelector<HTMLElement>(sel);
      if (hit) return hit;
    }
  }
  return null;
}

function hasActiveUserOverlay(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector('[data-lpl-picker-panel], .ant-modal-wrap:not([style*="display: none"]), .ant-drawer-open'),
  );
}

function tourDisabledByQuery(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const val = new URLSearchParams(window.location.search).get('tour');
    return val === '0' || val === 'false';
  } catch {
    return false;
  }
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return target.closest('input, textarea, select, [contenteditable="true"]') != null;
}

function isInteractiveEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest('button, a, input, textarea, select, [role="button"], [role="checkbox"], [role="option"], [contenteditable="true"]') != null;
}

interface SpotRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function measureSpot(step: TourStepDef): SpotRect | null {
  const el = queryAnchor(step);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const top = Math.max(6, rect.top - SPOT_PAD);
  const left = Math.max(6, rect.left - SPOT_PAD);
  const width = Math.min(rect.width + SPOT_PAD * 2, vw - left - 6);
  const height = Math.min(rect.height + SPOT_PAD * 2, Math.max(36, vh - top - 6));
  if (width <= 0 || height <= 0) return null;
  return { left, top, width, height };
}

function placeCard(spot: SpotRect | null, cardH: number, stepId: StepId): { left: number; top: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  if (!spot) {
    return {
      left: Math.max(VIEWPORT_MARGIN, Math.round((vw - CARD_W) / 2)),
      top: Math.max(VIEWPORT_MARGIN, Math.round((vh - cardH) / 2)),
    };
  }
  const gap = 12;
  const rightSpace = vw - (spot.left + spot.width) - VIEWPORT_MARGIN;
  const belowSpace = vh - (spot.top + spot.height) - VIEWPORT_MARGIN;
  const aboveSpace = spot.top - VIEWPORT_MARGIN;

  // 选品浮窗列表态偏高，右侧空间足够时并排停靠在右侧，让用户无遮挡点击全部组卡与底栏
  if (spot.height >= 300 && rightSpace >= CARD_W + gap) {
    const left = Math.min(vw - CARD_W - VIEWPORT_MARGIN, spot.left + spot.width + gap);
    const top = Math.max(VIEWPORT_MARGIN, Math.min(vh - cardH - VIEWPORT_MARGIN, spot.top + 8));
    return { left: Math.round(left), top: Math.round(top) };
  }

  // 工作区很宽时优先贴在浮窗正下方，绝不遮挡矩阵勾选框与底栏按钮；矮屏时停靠左下避开工作区右上角关闭钮
  if (stepId === 'picker-ws-try') {
    if (belowSpace >= cardH + 10) {
      const centerLeft = spot.left + (spot.width - CARD_W) / 2;
      const left = Math.max(VIEWPORT_MARGIN, Math.min(vw - CARD_W - VIEWPORT_MARGIN, centerLeft));
      return { left: Math.round(left), top: Math.round(spot.top + spot.height + 10) };
    }
    return {
      left: VIEWPORT_MARGIN,
      top: Math.max(VIEWPORT_MARGIN, vh - cardH - VIEWPORT_MARGIN),
    };
  }

  let top: number;
  if (belowSpace >= cardH + gap) {
    top = spot.top + spot.height + gap;
  } else if (aboveSpace >= cardH + gap) {
    top = spot.top - cardH - gap;
  } else {
    top = Math.max(VIEWPORT_MARGIN, Math.min(vh - cardH - VIEWPORT_MARGIN, spot.top + spot.height + gap));
  }
  const preferredLeft = spot.left + spot.width > vw - VIEWPORT_MARGIN - 24
    ? spot.left + spot.width - CARD_W
    : spot.left;
  const left = Math.max(VIEWPORT_MARGIN, Math.min(vw - CARD_W - VIEWPORT_MARGIN, preferredLeft));
  return { left: Math.round(left), top: Math.round(top) };
}

/** 示意图：1 个产品组 = 1 张走势图（与选品器「按我司对标拆组」迷你分图卡片统一视觉语言） */
function GroupToChartDiagram() {
  const demoCards = [
    {
      idx: 1,
      title: '产品组 1',
      sub: '图表 1 · 含竞品',
      ownCurve: 'M3 17 L24 14 L46 11 L68 13 L85 7',
      cmpCurve: 'M3 10 L24 12 L46 16 L68 15 L85 13',
    },
    {
      idx: 2,
      title: '产品组 2',
      sub: '图表 2 · 含竞品',
      ownCurve: 'M3 12 L24 16 L46 11 L68 8 L85 10',
      cmpCurve: 'M3 18 L24 17 L46 14 L68 15 L85 12',
    },
  ] as const;
  return (
    <div
      data-testid="onboarding-group-chart-diagram"
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
        gap: 8,
        marginBottom: 8,
      }}
    >
      {demoCards.map((item) => (
        <div
          key={item.idx}
          data-testid="onboarding-mini-chart"
          style={{
            padding: '7px 8px',
            borderRadius: radius.control,
            border: '1px solid rgba(0, 112, 243, 0.28)',
            background: color.canvas,
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            minWidth: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
            <span
              aria-hidden
              className="tnum"
              style={{
                ...NUM,
                width: 15,
                height: 15,
                borderRadius: 999,
                border: `1.5px solid ${color.hairlineStrong}`,
                background: color.canvas,
                color: color.mute,
                fontSize: 9.5,
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                boxSizing: 'border-box',
              }}
            >
              {item.idx}
            </span>
            <span className="lpl-ellipsis" style={{ fontSize: 11, fontWeight: 600, color: color.ink }}>
              {item.title}
            </span>
          </div>
          <svg
            width="100%"
            height="26"
            viewBox="0 0 88 24"
            aria-hidden
            style={{ display: 'block', background: color.canvasSoft, borderRadius: 4 }}
          >
            <line x1="2" y1="8" x2="86" y2="8" stroke={color.hairline} strokeWidth="0.7" strokeDasharray="2 2" />
            <line x1="2" y1="16" x2="86" y2="16" stroke={color.hairline} strokeWidth="0.7" strokeDasharray="2 2" />
            <path d={item.ownCurve} fill="none" stroke={brandColor.HUAWEI} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            <path d={item.cmpCurve} fill="none" stroke={selectAccent} strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="tnum lpl-ellipsis" style={{ ...NUM, fontSize: 10.5, color: color.mute }}>
            {item.sub}
          </span>
        </div>
      ))}
    </div>
  );
}

/** 交互行动提示条 */
function ActionCue({ text, done = false }: { text: string; done?: boolean }) {
  return (
    <div
      data-testid="onboarding-action-cue"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '5px 8px',
        borderRadius: radius.control,
        background: done ? color.canvasSoft : selectSoft,
        border: `1px solid ${done ? color.hairlineStrong : 'rgba(0, 112, 243, 0.24)'}`,
        color: done ? color.ink : selectSoftInk,
        fontSize: 11.5,
        fontWeight: 500,
        lineHeight: '16px',
        marginBottom: 10,
      }}
    >
      <span
        aria-hidden
        style={{
          width: 6,
          height: 6,
          borderRadius: radius.pill,
          background: done ? color.ink : selectAccent,
          flexShrink: 0,
        }}
      />
      <span>{text}</span>
    </div>
  );
}

export default function OnboardingTour() {
  const session = useAuthSession();
  const isNormalGuest = isNormalGuestSession(session);
  const { priceSubview } = useChartContent();
  const { state: filterState } = useFilters();
  const mergeView = useOptionalSlotUi()?.mergeView ?? false;
  const dataToolOnly = isDataToolOnly();
  const serviceMode = isServiceMode();
  const bucket = onboardingBucketOf(session?.role);
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState(false);
  const [stepIdx, setStepIdx] = useState(0);
  const [spot, setSpot] = useState<SpotRect | null>(null);
  const [cardH, setCardH] = useState(210);
  const [appliedDuringTour, setAppliedDuringTour] = useState(false);
  const [pickerState, setPickerState] = useState<PickerTourStateDetail>({
    open: false,
    view: 'list',
    groupCount: 0,
    draftCount: 0,
    hasPendingChanges: false,
  });
  const cardRef = useRef<HTMLDivElement | null>(null);
  const pickerOpenedByTourRef = useRef(false);
  const pickerStateRef = useRef(pickerState);
  pickerStateRef.current = pickerState;

  const steps = useMemo(
    () => ALL_STEPS.filter((s) => !s.adminOnly || bucket === 'admin'),
    [bucket],
  );

  const safeIdx = Math.min(stepIdx, Math.max(0, steps.length - 1));
  const currentStep = steps[safeIdx] ?? null;
  const isAtApplyStage = (): boolean =>
    steps[Math.min(stepIdx, Math.max(0, steps.length - 1))]?.id === 'picker-ws-try'
    && pickerStateRef.current.view === 'list'
    && pickerStateRef.current.hasPendingChanges;

  const commitStagedPickerIfReady = useCallback((): boolean => {
    if (typeof document === 'undefined') return false;
    const applyBtn =
      document.querySelector<HTMLButtonElement>('[data-testid="picker-list-apply"]:not(:disabled)')
      ?? document.querySelector<HTMLButtonElement>('[data-testid="picker-apply"]:not(:disabled)');
    pickerOpenedByTourRef.current = false;
    if (applyBtn) {
      applyBtn.click();
      return true;
    }
    dispatchPickerControl({ open: false, commit: true });
    return true;
  }, []);

  const closeTourPickerIfNeeded = useCallback(() => {
    if (!pickerOpenedByTourRef.current) return;
    pickerOpenedByTourRef.current = false;
    dispatchPickerControl({ open: false });
  }, []);

  const finishTour = useCallback(() => {
    const shouldCommit =
      steps[Math.min(stepIdx, Math.max(0, steps.length - 1))]?.id === 'picker-ws-try'
      && pickerStateRef.current.view === 'list'
      && pickerStateRef.current.hasPendingChanges;
    markOnboardingSeen(bucket);
    setOpen(false);
    setSpot(null);
    if (shouldCommit) {
      commitStagedPickerIfReady();
    } else {
      closeTourPickerIfNeeded();
    }
  }, [bucket, closeTourPickerIfNeeded, commitStagedPickerIfReady, stepIdx, steps]);

  // 第 5 步（admin-publish）激活期间：在捕获阶段拦截聚光灯内的「数据管理」按钮点击，确保组件随页面切换卸载前先落盘已读标记
  useEffect(() => {
    if (!open || currentStep?.id !== 'admin-publish' || typeof document === 'undefined') return undefined;
    const onAdminCaptureClick = (ev: MouseEvent): void => {
      const t = ev.target instanceof Element ? ev.target : null;
      if (t?.closest('[data-testid="header-admin"]')) {
        markOnboardingSeen('admin');
        markOnboardingSeen(bucket);
        setOpen(false);
      }
    };
    document.addEventListener('click', onAdminCaptureClick, true);
    return () => document.removeEventListener('click', onAdminCaptureClick, true);
  }, [open, currentStep?.id, bucket]);

  // 首次登录自动弹出（延迟等待首帧稳定；若用户已打开浮窗/弹窗则不打断）
  useEffect(() => {
    if (!session || dataToolOnly || tourDisabledByQuery()) return;
    if (isOnboardingSeen(bucket)) return;
    const timer = window.setTimeout(() => {
      if (isOnboardingSeen(bucket) || hasActiveUserOverlay()) return;
      setManual(false);
      setAppliedDuringTour(false);
      setStepIdx(0);
      setOpen(true);
    }, ONBOARDING_AUTO_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [session, bucket, dataToolOnly]);

  // 右上角「使用引导」按钮随时重触发（若此时选品浮窗已开，先收起以免第 1 步点击入口反而把浮窗关掉）
  useEffect(() => {
    if (dataToolOnly) return;
    const onOpen = (): void => {
      pickerOpenedByTourRef.current = false;
      dispatchPickerControl({ open: false });
      setManual(true);
      setAppliedDuringTour(false);
      setStepIdx(0);
      setOpen(true);
    };
    window.addEventListener(ONBOARDING_EVENT, onOpen);
    return () => window.removeEventListener(ONBOARDING_EVENT, onOpen);
  }, [dataToolOnly]);

  // 监听选品浮窗真实状态变化：用户亲自点击后自动推进步骤
  useEffect(() => {
    const onPickerState = (ev: Event): void => {
      const detail = (ev as CustomEvent<PickerTourStateDetail>).detail;
      if (!detail) return;
      setPickerState(detail);
      if (!open) return;
      const cur = steps[Math.min(stepIdx, Math.max(0, steps.length - 1))];
      if (!cur) return;
      if (cur.id === 'concept-entry' && detail.open) {
        pickerOpenedByTourRef.current = true;
        setStepIdx(detail.view === 'ws' ? 2 : 1);
      } else if (cur.id === 'picker-list-map' && detail.open && detail.view === 'ws') {
        setStepIdx(2);
      } else if (cur.id === 'picker-ws-try' && !detail.open && detail.justApplied) {
        pickerOpenedByTourRef.current = false;
        setAppliedDuringTour(true);
        setStepIdx((i) => Math.min(steps.length - 1, Math.max(i, 3)));
      }
    };
    window.addEventListener(PICKER_TOUR_STATE_EVENT, onPickerState);
    return () => window.removeEventListener(PICKER_TOUR_STATE_EVENT, onPickerState);
  }, [open, stepIdx, steps]);

  // 卸载兜底：关闭导览代开的选品浮窗
  useEffect(() => () => {
    if (pickerOpenedByTourRef.current) {
      pickerOpenedByTourRef.current = false;
      dispatchPickerControl({ open: false });
    }
  }, []);

  // 切换步骤时联动浮窗状态并精确量取聚光灯坐标
  const currentStepId = currentStep?.id ?? null;
  useEffect(() => {
    if (!open || !currentStep) return;
    const scroller = document.querySelector<HTMLElement>('[data-lpl-scroll]');
    if (scroller && scroller.scrollTop > 0) scroller.scrollTop = 0;

    if (currentStep.pickerMode === 'closed') {
      closeTourPickerIfNeeded();
    } else if (currentStep.pickerMode === 'list') {
      pickerOpenedByTourRef.current = true;
      dispatchPickerControl({ open: true, view: 'list' });
    } else if (currentStep.pickerMode === 'ws') {
      pickerOpenedByTourRef.current = true;
      // 若用户刚才已经亲自打开了工作区，保留其工作区上下文；否则代开新建工作区
      if (!pickerStateRef.current.open || pickerStateRef.current.view !== 'ws') {
        dispatchPickerControl({ open: true, view: 'ws' });
      }
    }

    let observedEl: HTMLElement | null = null;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => setSpot(measureSpot(currentStep))) : null;
    const update = (): void => {
      const nextEl = queryAnchor(currentStep);
      if (ro && nextEl !== observedEl) {
        ro.disconnect();
        observedEl = nextEl;
        if (nextEl) ro.observe(nextEl);
      }
      setSpot(measureSpot(currentStep));
    };
    const raf = window.requestAnimationFrame(update);
    const t1 = window.setTimeout(update, 60);
    const t2 = window.setTimeout(update, 200);
    window.addEventListener('resize', update);
    scroller?.addEventListener('scroll', update, { passive: true });
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      ro?.disconnect();
      window.removeEventListener('resize', update);
      scroller?.removeEventListener('scroll', update);
    };
  }, [open, currentStepId, currentStep, closeTourPickerIfNeeded, priceSubview]);

  // 第 2/3 步浮窗开关或视图变化（含工作区回列表）时补测聚光灯尺寸
  useEffect(() => {
    if (!open || !currentStep || (currentStep.id !== 'picker-ws-try' && currentStep.id !== 'picker-list-map')) return;
    const t = window.setTimeout(() => setSpot(measureSpot(currentStep)), 60);
    return () => window.clearTimeout(t);
  }, [open, currentStep, pickerState.open, pickerState.view, pickerState.groupCount]);

  useLayoutEffect(() => {
    if (!open || !cardRef.current) return;
    const h = cardRef.current.offsetHeight;
    if (h > 0 && Math.abs(h - cardH) > 2) setCardH(h);
  }, [open, safeIdx, pickerState.open, pickerState.view, pickerState.draftCount, pickerState.hasPendingChanges, cardH]);

  // 键盘导航：Esc 尊重内层弹窗/重命名输入框，无内层时关闭导览；焦点不在可交互/输入控件时支持 ←/→/Enter 切步
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      const targetEl = e.target instanceof Element ? e.target : null;
      if (e.key === 'Escape') {
        if (innerLayerOpen() || targetEl?.closest(`[${ESC_SELF_ATTR}]`) != null) return;
        e.preventDefault();
        e.stopPropagation();
        finishTour();
        return;
      }
      if (isEditableEventTarget(e.target)) return;
      if (e.key === 'Enter') {
        if (isInteractiveEventTarget(e.target) && !cardRef.current?.contains(targetEl)) return;
        e.preventDefault();
        if (isAtApplyStage()) {
          commitStagedPickerIfReady();
          setAppliedDuringTour(true);
          setStepIdx((i) => Math.min(steps.length - 1, Math.max(i, 3)));
        } else if (safeIdx >= steps.length - 1) finishTour();
        else setStepIdx((i) => Math.min(steps.length - 1, i + 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (isAtApplyStage()) {
          commitStagedPickerIfReady();
          setAppliedDuringTour(true);
          setStepIdx((i) => Math.min(steps.length - 1, Math.max(i, 3)));
        } else if (safeIdx >= steps.length - 1) finishTour();
        else setStepIdx((i) => Math.min(steps.length - 1, i + 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setStepIdx((i) => Math.max(0, i - 1));
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, safeIdx, steps.length, finishTour]);

  if (!open || !currentStep || typeof document === 'undefined') return null;

  const isFirst = safeIdx === 0;
  const isLast = safeIdx >= steps.length - 1;
  const cardPos = placeCard(spot, cardH, currentStep.id);
  const animate = !prefersReducedMotion();

  // 按步骤渲染简洁图文 + 实时交互状态
  let title = '';
  let content: ReactNode = null;
  let nextLabel = isLast ? '开始使用' : '下一步';

  if (currentStep.id === 'concept-entry') {
    title = '1 个产品组 = 1 张走势图';
    nextLabel = '打开产品组';
    content = (
      <>
        <GroupToChartDiagram />
        <p data-testid="onboarding-desc" style={{ margin: '0 0 8px', fontSize: 12.5, lineHeight: '18px', color: color.body }}>
          上方配几组产品，底下就并排生成几张对比图。
        </p>
        <ActionCue text="点一下高亮的产品入口，打开产品组列表" />
      </>
    );
  } else if (currentStep.id === 'picker-list-map') {
    const domCards = document.querySelectorAll('[data-testid="group-card"]').length;
    const n = pickerState.open ? pickerState.groupCount : domCards;
    title = '产品组列表：组卡与底图一一对应';
    nextLabel = '去选品试试';
    content = (
      <>
        <div
          data-testid="onboarding-live-correspondence"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            padding: '7px 10px',
            borderRadius: radius.control,
            border: `1px solid ${color.hairline}`,
            background: color.canvasSoft,
            marginBottom: 8,
            fontSize: 12,
            color: color.ink,
          }}
        >
          <span>
            当前 <strong className="tnum" style={{ ...NUM, color: selectSoftInk }}>{n}</strong> 个产品组
          </span>
          <span aria-hidden style={{ color: selectAccent, fontWeight: 600 }}>↔</span>
          <span>
            {!isNormalGuest && mergeView && filterState.viewMode !== 'columns' ? (
              <>底下 <strong className="tnum" style={{ ...NUM, color: selectSoftInk }}>1</strong> 张合并走势图</>
            ) : !isNormalGuest && filterState.viewMode === 'columns' && filterState.columns?.layout === 'placement' ? (
              '底下按品牌生成价格摆位图'
            ) : !isNormalGuest && filterState.viewMode === 'columns' ? (
              '底下按品牌分列走势图'
            ) : (
              <>底下 <strong className="tnum" style={{ ...NUM, color: selectSoftInk }}>{n}</strong> 张走势图</>
            )}
          </span>
        </div>
        <p data-testid="onboarding-desc" style={{ margin: '0 0 8px', fontSize: 12.5, lineHeight: '18px', color: color.body }}>
          {isNormalGuest
            ? '点组名可原地改图标题；编辑完点右下角「应用」即同步到下方图表。'
            : '点组名可原地改图标题；拆组后可在组内重新合并，点「应用」生效。'}
        </p>
        <ActionCue text="点左下角「+ 添加产品组」（或点组卡右上角「编辑」）进入选品" />
        {!pickerState.open && (
          <button
            type="button"
            data-testid="onboarding-reopen-picker"
            onClick={() => {
              pickerOpenedByTourRef.current = true;
              dispatchPickerControl({ open: true, view: 'list' });
            }}
            style={{
              height: 24,
              padding: '0 9px',
              marginBottom: 8,
              borderRadius: radius.control,
              border: `1px solid ${selectAccent}`,
              background: selectSoft,
              color: selectSoftInk,
              font: 'inherit',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            重新打开产品组
          </button>
        )}
      </>
    );
  } else if (currentStep.id === 'picker-ws-try') {
    const stage: 'pick' | 'add' | 'apply' =
      pickerState.view === 'list' && pickerState.hasPendingChanges
        ? 'apply'
        : pickerState.draftCount > 0
          ? 'add'
          : 'pick';
    title = stage === 'apply' ? '最后一步：点「应用」立即出图' : '动手选品，实时加到下方图表';
    nextLabel = stage === 'apply' ? '应用并继续' : '跳过实操';
    const pillStyle = (state: 'done' | 'active' | 'todo'): React.CSSProperties => ({
      display: 'inline-flex',
      alignItems: 'center',
      gap: 3,
      padding: '2px 7px',
      borderRadius: radius.pill,
      fontSize: 11,
      fontWeight: state === 'active' ? 600 : 500,
      background: state === 'done' ? color.canvasSoft : state === 'active' ? selectSoft : color.canvasSoft2,
      color: state === 'done' ? color.ink : state === 'active' ? selectSoftInk : color.mute,
      border: `1px solid ${state === 'done' ? color.hairlineStrong : state === 'active' ? selectAccent : color.hairline}`,
      whiteSpace: 'nowrap',
    });
    content = (
      <>
        <div
          data-testid="onboarding-try-progress"
          style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginBottom: 8 }}
        >
          <span style={pillStyle(stage === 'pick' ? 'active' : 'done')}>
            {stage === 'pick' ? '① 选产品' : '✓ 已选品'}
          </span>
          <span aria-hidden style={{ color: color.hairlineStrong, fontSize: 11 }}>→</span>
          <span style={pillStyle(stage === 'add' ? 'active' : stage === 'apply' ? 'done' : 'todo')}>
            {stage === 'apply' ? '✓ 已入列表' : '② 添加 / 应用产品组'}
          </span>
          <span aria-hidden style={{ color: color.hairlineStrong, fontSize: 11 }}>→</span>
          <span style={pillStyle(stage === 'apply' ? 'active' : 'todo')}>③ 应用生效</span>
        </div>
        <p data-testid="onboarding-desc" style={{ margin: '0 0 10px', fontSize: 12.5, lineHeight: '18px', color: color.body }}>
          {stage === 'pick'
            ? isNormalGuest
              ? '按品牌 → 系列 → 型号 → 配置勾选产品（底栏可按需开启「自动带出竞品」）。'
              : '勾选左侧 1 款我司产品（默认自动带出竞品，底栏可随时关）。'
            : stage === 'add'
              ? isNormalGuest
                ? `已选中 ${pickerState.draftCount} 款，点右下角「添加产品组 / 应用产品组」整组回列表。`
                : `已选中 ${pickerState.draftCount} 款，点右下角「添加产品组 / 应用产品组」回列表（多我司时左侧也可拆组）。`
              : '新产品组已进列表，点右下角「应用」看下方立刻多出新走势图！'}
        </p>
        {!pickerState.open && (
          <button
            type="button"
            data-testid="onboarding-reopen-picker"
            onClick={() => {
              pickerOpenedByTourRef.current = true;
              dispatchPickerControl({ open: true, view: 'ws' });
            }}
            style={{
              height: 24,
              padding: '0 9px',
              marginBottom: 8,
              borderRadius: radius.control,
              border: `1px solid ${selectAccent}`,
              background: selectSoft,
              color: selectSoftInk,
              font: 'inherit',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            重新打开选品工作区
          </button>
        )}
      </>
    );
  } else if (currentStep.id === 'chart-explore') {
    title = isNormalGuest ? '看图三招：同步轴 · 控图层 · 拖区间' : '看图三招：切视角 · 控联动 · 拖区间';
    const items = isNormalGuest
      ? priceSubview === 'platforms'
        ? [
            { tag: '平台', desc: '当前在「多平台对比」，并排核对单品跨平台最低价' },
            { tag: '返回', desc: '点「← 返回多产品对比」回到产品组走势图与分页签价差明细' },
            { tag: '钻取', desc: '图上拖选时间段看极差与涨跌，双击周竖线锁住底卡' },
          ]
        : [
            { tag: '对照', desc: '每个产品组生成一张独立走势图，下方分页签同步展示产品价差与明细' },
            { tag: '联动', desc: 'Y 轴同步与时间同步一键开关；⚙ 设置含缺周沿用等更多项' },
            { tag: '钻取', desc: '横向拖选看区间极差/涨跌；双击任意周竖线锁住底卡看 Offer' },
          ]
      : priceSubview === 'platforms'
        ? [
            { tag: '平台', desc: '当前在「多平台对比」，并排核对单品跨平台最低价' },
            { tag: '视角', desc: '切回「价格走势」可切换 产品组 / 品牌组 / 价格摆位 / 合并单图' },
            { tag: '钻取', desc: '图上拖选时间段看极差与涨跌，双击周竖线锁住底卡' },
          ]
        : [
            { tag: '视角', desc: '产品组 / 品牌组 / 价格摆位（双币）/ 合并单图，悬停有示意' },
            { tag: '联动', desc: 'Y 轴同步与时间同步一键开关；⚙ 设置含缺周沿用等更多项' },
            { tag: '钻取', desc: '横向拖选看区间极差/涨跌；双击任意周竖线锁住底卡看 Offer' },
          ];
    content = (
      <>
        {appliedDuringTour && <ActionCue done text="已生效！刚才的选择已同步到下方走势图与明细表" />}
        <div data-testid="onboarding-desc" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
          {items.map((it) => (
            <div key={it.tag} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, lineHeight: '17px', color: color.body }}>
              <span
                style={{
                  minWidth: 36,
                  textAlign: 'center',
                  height: 19,
                  lineHeight: '17px',
                  padding: '0 5px',
                  borderRadius: radius.control,
                  border: `1px solid ${color.hairline}`,
                  background: color.canvasSoft2,
                  color: color.ink,
                  fontSize: 11,
                  fontWeight: 600,
                  flexShrink: 0,
                }}
              >
                {it.tag}
              </span>
              <span>{it.desc}</span>
            </div>
          ))}
        </div>
      </>
    );
  } else {
    title = serviceMode ? '数据管理与正式看板发布隔离' : '数据管理（本地服务模式可写）';
    content = (
      <>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 4,
            padding: '7px 8px',
            borderRadius: radius.control,
            border: `1px solid ${color.hairline}`,
            background: color.canvasSoft,
            marginBottom: 8,
            fontSize: 11,
            fontWeight: 500,
            color: color.ink,
          }}
        >
          <span>工作层导入清洗</span>
          <span aria-hidden style={{ color: selectAccent }}>→</span>
          <span>最平滑采信</span>
          <span aria-hidden style={{ color: selectAccent }}>→</span>
          <span style={{ color: selectSoftInk, fontWeight: 600 }}>发布到看板</span>
        </div>
        <p data-testid="onboarding-desc" style={{ margin: '0 0 10px', fontSize: 12.5, lineHeight: '18px', color: color.body }}>
          {serviceMode
            ? '后台改数与访客看板严格隔离，核对无误点「发布到看板」才对外生效。'
            : '当前为静态只读预览版；本地服务部署后可在数据管理台清洗采信并发布到看板。'}
        </p>
      </>
    );
  }

  const slabStyle: React.CSSProperties = {
    position: 'fixed',
    background: 'rgba(23, 23, 23, 0.28)',
    pointerEvents: 'auto',
    cursor: 'pointer',
  };

  return createPortal(
    <div
      data-testid="onboarding-tour"
      role="dialog"
      aria-modal="false"
      aria-label={`使用引导：${title}`}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: OVERLAY_Z,
        fontFamily: font.family,
        pointerEvents: 'none',
      }}
    >
      {/* 四块拼合可穿透遮罩：高亮区域完全开放点击，真正支持交互式参与 */}
      {spot ? (
        <>
          <div
            data-testid="onboarding-backdrop"
            onClick={finishTour}
            style={{ ...slabStyle, left: 0, top: 0, right: 0, height: Math.max(0, spot.top) }}
          />
          <div
            onClick={finishTour}
            style={{ ...slabStyle, left: 0, top: spot.top + spot.height, right: 0, bottom: 0 }}
          />
          <div
            onClick={finishTour}
            style={{ ...slabStyle, left: 0, top: spot.top, width: Math.max(0, spot.left), height: spot.height }}
          />
          <div
            onClick={finishTour}
            style={{ ...slabStyle, left: spot.left + spot.width, top: spot.top, right: 0, height: spot.height }}
          />
          <div
            data-testid="onboarding-spotlight"
            aria-hidden
            style={{
              position: 'fixed',
              left: spot.left,
              top: spot.top,
              width: spot.width,
              height: spot.height,
              borderRadius: radius.card,
              border: `2px solid ${selectAccent}`,
              boxShadow: '0 0 0 3px rgba(0, 112, 243, 0.14)',
              pointerEvents: 'none',
              transition: animate
                ? `left ${motion.base}ms ${motion.enter}, top ${motion.base}ms ${motion.enter}, width ${motion.base}ms ${motion.enter}, height ${motion.base}ms ${motion.enter}`
                : 'none',
            }}
          />
        </>
      ) : (
        <div
          data-testid="onboarding-backdrop"
          onClick={finishTour}
          style={{ ...slabStyle, inset: 0 }}
        />
      )}

      <div
        ref={cardRef}
        data-testid="onboarding-card"
        data-step={currentStep.id}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'fixed',
          left: cardPos.left,
          top: cardPos.top,
          width: CARD_W,
          maxWidth: `calc(100vw - ${VIEWPORT_MARGIN * 2}px)`,
          boxSizing: 'border-box',
          background: color.canvas,
          border: `1px solid ${color.hairline}`,
          borderRadius: radius.modal,
          boxShadow: shadow.l5,
          padding: '12px 14px',
          pointerEvents: 'auto',
          transition: animate ? `left ${motion.base}ms ${motion.enter}, top ${motion.base}ms ${motion.enter}` : 'none',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: fontSize.caption, color: color.mute }}>
            <CompassOutlined aria-hidden style={{ fontSize: 12, color: selectSoftInk }} />
            <span>{manual ? '使用引导' : '快速上手'}</span>
            <span
              className="tnum"
              data-testid="onboarding-step-count"
              style={{
                ...NUM,
                padding: '0 6px',
                height: 18,
                lineHeight: '18px',
                borderRadius: radius.pill,
                background: selectSoft,
                color: selectSoftInk,
                fontWeight: 600,
              }}
            >
              {safeIdx + 1} / {steps.length}
            </span>
          </span>
          <button
            type="button"
            data-testid="onboarding-close"
            aria-label="关闭使用引导"
            onClick={finishTour}
            className="lpl-pk-ghost"
            style={{
              width: 22,
              height: 22,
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
            <CloseOutlined aria-hidden style={{ fontSize: 11 }} />
          </button>
        </div>
        <h3
          data-testid="onboarding-title"
          style={{ margin: '0 0 8px', fontSize: fontSize.bodySm, fontWeight: 600, lineHeight: '20px', color: color.ink }}
        >
          {title}
        </h3>
        {content}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 8, borderTop: `1px solid ${color.hairline}` }}>
          <button
            type="button"
            data-testid="onboarding-skip"
            onClick={finishTour}
            className="lpl-pk-ghost"
            style={{
              height: 26,
              padding: '0 4px',
              border: 'none',
              borderRadius: radius.control,
              background: 'transparent',
              color: color.mute,
              font: 'inherit',
              fontSize: fontSize.caption,
              cursor: 'pointer',
            }}
          >
            {isLast ? '右上角随时重看' : '跳过引导'}
          </button>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {!isFirst && (
              <button
                type="button"
                data-testid="onboarding-prev"
                onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                className="lpl-pk-ghost"
                style={{
                  height: 26,
                  padding: '0 10px',
                  border: `1px solid ${color.hairline}`,
                  borderRadius: radius.control,
                  background: color.canvas,
                  color: color.body,
                  font: 'inherit',
                  fontSize: fontSize.caption,
                  cursor: 'pointer',
                }}
              >
                上一步
              </button>
            )}
            <button
              type="button"
              data-testid="onboarding-next"
              onClick={() => {
                if (
                  currentStep.id === 'picker-ws-try'
                  && pickerState.view === 'list'
                  && pickerState.hasPendingChanges
                ) {
                  commitStagedPickerIfReady();
                  setAppliedDuringTour(true);
                  setStepIdx((i) => Math.min(steps.length - 1, Math.max(i, 3)));
                  return;
                }
                if (isLast) finishTour();
                else setStepIdx((i) => Math.min(steps.length - 1, i + 1));
              }}
              style={{
                height: 26,
                padding: '0 12px',
                border: `1px solid ${color.ink}`,
                borderRadius: radius.control,
                background: color.ink,
                color: color.onPrimary,
                font: 'inherit',
                fontSize: fontSize.caption,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {nextLabel}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
