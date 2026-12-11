// ============================================================
// 首次登录交互式使用引导（2026-12-11 Eason）：
// · 轻遮罩聚光灯分步导览（访客 4 步 / 管理员 5 步），按需自动在首次进入看板后弹出；
// · 页头右上角「使用引导」pill 随时可重新触发（ONBOARDING_EVENT）；
// · 严格对齐 DESIGN.md 视觉令牌：白卡 320px、1px hairline、墨色主 CTA、蓝色高亮框；
// · 防打扰：若用户已点开选品浮窗/弹窗则不打断；支持 ←/→/Enter/Esc；缺失锚点自动跳过。
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloseOutlined, CompassOutlined } from '@ant-design/icons';
import { useAuthSession } from '../auth/session';
import { canAccessAdmin } from '../access/role';
import { hasAdminSurface, isDataToolOnly } from '../appSurface';
import { color, font, fontSize, motion, radius, selectAccent, selectSoft, selectSoftInk, shadow } from '../theme/tokens';
import { prefersReducedMotion } from '../theme/motion';

export type OnboardingBucket = 'viewer' | 'admin';

export const ONBOARDING_EVENT = 'lpl:open-onboarding';
export const ONBOARDING_STORAGE_PREFIX = 'LPL3.ui.onboardingV1.';
export const ONBOARDING_AUTO_DELAY_MS = 450;

const OVERLAY_Z = 1700;
const CARD_W = 328;
const SPOT_PAD = 4;
const VIEWPORT_MARGIN = 16;

interface TourStepDef {
  id: string;
  selector: string;
  fallbackSelector?: string;
  scrollBehavior: 'top' | 'reveal';
  maxSpotHeight?: number;
  title: string;
  description: string;
  hints: string[];
  adminOnly?: boolean;
}

const ALL_STEPS: readonly TourStepDef[] = [
  {
    id: 'scope-picker',
    selector: '[data-lpl-filter-bar]',
    fallbackSelector: '[data-testid="product-picker-entry"]',
    scrollBehavior: 'top',
    title: '先选国家与产品组',
    description: '切换国家自动保留已选产品；点开「产业与产品」可按档位或按产品自由勾选，默认自动带出官方对标竞品，并可一键按我司产品拆组。',
    hints: ['默认自动带出对标', '一键按我司拆组'],
  },
  {
    id: 'display-views',
    selector: '[data-testid="display-basis-switch"]',
    fallbackSelector: '[data-testid="chart-tool-row"]',
    scrollBehavior: 'top',
    title: '一套选品，四种分析视角',
    description: '「产品组」看单品对标走势；切「品牌」可进一步切换「价格摆位图」（支持美金 / 本币同显）；切「合并」可将全部产品合入同图对比。',
    hints: ['产品组对比', '品牌趋势 / 摆位图', '合并同图'],
  },
  {
    id: 'chart-interact',
    selector: '[data-lpl-trend] > section',
    fallbackSelector: '[data-lpl-trend]',
    scrollBehavior: 'top',
    maxSpotHeight: 540,
    title: '直接在图表上做交互分析',
    description: '在走势图空白处横向拖拽即可框选时间段，查看区间极差与区间涨跌；双击任意一周竖线可锁定该周，固定底部价格与促销卡片。',
    hints: ['横向拖拽 · 框选区间', '双击竖线 · 锁定单周'],
  },
  {
    id: 'detail-share',
    selector: '[data-testid="detail-table-section"]',
    fallbackSelector: '[data-testid="header-share-btn"]',
    scrollBehavior: 'reveal',
    maxSpotHeight: 280,
    title: '同源明细、导出与链接分享',
    description: '图下价格明细与图上时间窗口实时同步，支持精简 / 完整切换与导出 Excel；右上角「分享」可将当前筛选与视图原样发给同事。',
    hints: ['导出 Excel', '复制当前视角链接'],
  },
  {
    id: 'admin-publish',
    selector: '[data-testid="header-admin"]',
    scrollBehavior: 'top',
    title: '数据维护与正式看板发布隔离',
    description: '点击右上角「数据管理」可在工作层导入价表、一键平滑采信并校验主数据；确认无误后点击「发布到看板」，变更才会对访客生效。',
    hints: ['工作层编辑', '确认后发布到看板'],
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

function queryAnchor(step: TourStepDef): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const primary = document.querySelector<HTMLElement>(step.selector);
  if (primary) return primary;
  if (step.fallbackSelector) return document.querySelector<HTMLElement>(step.fallbackSelector);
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
  const top = Math.max(8, rect.top - SPOT_PAD);
  const left = Math.max(8, rect.left - SPOT_PAD);
  const rawW = rect.width + SPOT_PAD * 2;
  const rawH = rect.height + SPOT_PAD * 2;
  const capH = step.maxSpotHeight != null ? Math.min(rawH, step.maxSpotHeight) : rawH;
  const width = Math.min(rawW, vw - left - 8);
  const height = Math.min(capH, Math.max(36, vh - top - 8));
  if (width <= 0 || height <= 0) return null;
  return { left, top, width, height };
}

function placeCard(spot: SpotRect | null, cardH: number): { left: number; top: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  if (!spot) {
    return {
      left: Math.max(VIEWPORT_MARGIN, Math.round((vw - CARD_W) / 2)),
      top: Math.max(VIEWPORT_MARGIN, Math.round((vh - cardH) / 2)),
    };
  }
  const gap = 12;
  const belowSpace = vh - (spot.top + spot.height) - VIEWPORT_MARGIN;
  const aboveSpace = spot.top - VIEWPORT_MARGIN;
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

export default function OnboardingTour() {
  const session = useAuthSession();
  const dataToolOnly = isDataToolOnly();
  const bucket = onboardingBucketOf(session?.role);
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState(false);
  const [stepIdx, setStepIdx] = useState(0);
  const [spot, setSpot] = useState<SpotRect | null>(null);
  const [cardH, setCardH] = useState(210);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const scrolledDownRef = useRef(false);

  const steps = useMemo(
    () => ALL_STEPS.filter((s) => !s.adminOnly || bucket === 'admin'),
    [bucket],
  );

  // 过滤当前真实存在的步骤；若全部存在则原样返回（jsdom 或空态下兜底保留全部步骤以居中展示）
  const activeSteps = useMemo(() => {
    if (!open) return steps;
    const found = steps.filter((s) => queryAnchor(s) != null);
    return found.length > 0 ? found : steps;
  }, [open, steps]);

  const safeIdx = Math.min(stepIdx, Math.max(0, activeSteps.length - 1));
  const currentStep = activeSteps[safeIdx] ?? null;

  const restoreScrollIfNeeded = useCallback(() => {
    if (!scrolledDownRef.current) return;
    scrolledDownRef.current = false;
    const scroller = document.querySelector<HTMLElement>('[data-lpl-scroll]');
    if (scroller) scroller.scrollTop = 0;
  }, []);

  const finishTour = useCallback(() => {
    markOnboardingSeen(bucket);
    setOpen(false);
    setSpot(null);
    restoreScrollIfNeeded();
  }, [bucket, restoreScrollIfNeeded]);

  // 首次登录自动弹出（延迟等待首帧稳定；若用户已打开浮窗/弹窗则不打断）
  useEffect(() => {
    if (!session || dataToolOnly || tourDisabledByQuery()) return;
    if (isOnboardingSeen(bucket)) return;
    const timer = window.setTimeout(() => {
      if (isOnboardingSeen(bucket) || hasActiveUserOverlay()) return;
      setManual(false);
      setStepIdx(0);
      setOpen(true);
    }, ONBOARDING_AUTO_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [session, bucket, dataToolOnly]);

  // 右上角「使用引导」按钮随时重触发
  useEffect(() => {
    if (dataToolOnly) return;
    const onOpen = (): void => {
      setManual(true);
      setStepIdx(0);
      setOpen(true);
    };
    window.addEventListener(ONBOARDING_EVENT, onOpen);
    return () => window.removeEventListener(ONBOARDING_EVENT, onOpen);
  }, [dataToolOnly]);

  // 切换步骤时滚动锚点入视口并精确量坐标
  useEffect(() => {
    if (!open || !currentStep) return;
    const scroller = document.querySelector<HTMLElement>('[data-lpl-scroll]');
    if (scroller) {
      if (currentStep.scrollBehavior === 'top') {
        if (scroller.scrollTop > 0) scroller.scrollTop = 0;
      } else {
        const anchor = queryAnchor(currentStep);
        if (anchor && scroller.contains(anchor)) {
          const rect = anchor.getBoundingClientRect();
          if (rect.top > window.innerHeight - 200 || rect.top < 72) {
            const scrollerRect = scroller.getBoundingClientRect();
            const targetTop = scroller.scrollTop + (rect.top - scrollerRect.top) - 96;
            scroller.scrollTop = Math.max(0, targetTop);
            scrolledDownRef.current = true;
          }
        }
      }
    }
    const update = (): void => setSpot(measureSpot(currentStep));
    const raf = window.requestAnimationFrame(update);
    window.addEventListener('resize', update);
    scroller?.addEventListener('scroll', update, { passive: true });
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', update);
      scroller?.removeEventListener('scroll', update);
    };
  }, [open, currentStep]);

  useLayoutEffect(() => {
    if (!open || !cardRef.current) return;
    const h = cardRef.current.offsetHeight;
    if (h > 0 && Math.abs(h - cardH) > 2) setCardH(h);
  }, [open, safeIdx, cardH]);

  // 键盘导航：Esc 关闭、←/→/Enter 切步
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finishTour();
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault();
        if (safeIdx >= activeSteps.length - 1) finishTour();
        else setStepIdx((i) => Math.min(activeSteps.length - 1, i + 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setStepIdx((i) => Math.max(0, i - 1));
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, safeIdx, activeSteps.length, finishTour]);

  if (!open || !currentStep || typeof document === 'undefined') return null;

  const isFirst = safeIdx === 0;
  const isLast = safeIdx >= activeSteps.length - 1;
  const cardPos = placeCard(spot, cardH);
  const animate = !prefersReducedMotion();

  return createPortal(
    <div
      data-testid="onboarding-tour"
      role="dialog"
      aria-modal="true"
      aria-label={`使用引导：${currentStep.title}`}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: OVERLAY_Z,
        fontFamily: font.family,
      }}
    >
      {/* 遮罩层：有锚点时用聚光灯边框外扩遮罩，无有效几何（如窄屏兜底 / jsdom）时铺轻暗遮罩 */}
      <div
        data-testid="onboarding-backdrop"
        onClick={finishTour}
        style={{
          position: 'fixed',
          inset: 0,
          background: spot ? 'transparent' : 'rgba(23, 23, 23, 0.34)',
          cursor: 'pointer',
        }}
      />
      {spot && (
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
            boxShadow: '0 0 0 9999px rgba(23, 23, 23, 0.34)',
            pointerEvents: 'none',
            transition: animate
              ? `left ${motion.base}ms ${motion.enter}, top ${motion.base}ms ${motion.enter}, width ${motion.base}ms ${motion.enter}, height ${motion.base}ms ${motion.enter}`
              : 'none',
          }}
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
          padding: '14px 16px',
          transition: animate ? `left ${motion.base}ms ${motion.enter}, top ${motion.base}ms ${motion.enter}` : 'none',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: fontSize.caption, color: color.mute }}>
            <CompassOutlined aria-hidden style={{ fontSize: 12, color: selectSoftInk }} />
            <span>{manual ? '使用引导' : '快速上手'}</span>
            <span
              className="tnum"
              data-testid="onboarding-step-count"
              style={{
                fontVariantNumeric: 'tabular-nums',
                padding: '0 6px',
                height: 18,
                lineHeight: '18px',
                borderRadius: radius.pill,
                background: selectSoft,
                color: selectSoftInk,
                fontWeight: 600,
              }}
            >
              {safeIdx + 1} / {activeSteps.length}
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
          style={{ margin: '0 0 6px', fontSize: fontSize.bodySm, fontWeight: 600, lineHeight: '20px', color: color.ink }}
        >
          {currentStep.title}
        </h3>
        <p
          data-testid="onboarding-desc"
          style={{ margin: '0 0 10px', fontSize: 13, lineHeight: '20px', color: color.body }}
        >
          {currentStep.description}
        </p>
        {currentStep.hints.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
            {currentStep.hints.map((hint) => (
              <span
                key={hint}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  height: 20,
                  padding: '0 7px',
                  borderRadius: radius.control,
                  border: `1px solid ${color.hairline}`,
                  background: color.canvasSoft2,
                  color: color.body,
                  fontSize: 11,
                  lineHeight: '16px',
                  whiteSpace: 'nowrap',
                }}
              >
                {hint}
              </span>
            ))}
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 10, borderTop: `1px solid ${color.hairline}` }}>
          <button
            type="button"
            data-testid="onboarding-skip"
            onClick={finishTour}
            className="lpl-pk-ghost"
            style={{
              height: 26,
              padding: '0 6px',
              border: 'none',
              borderRadius: radius.control,
              background: 'transparent',
              color: color.mute,
              font: 'inherit',
              fontSize: fontSize.caption,
              cursor: 'pointer',
            }}
          >
            跳过引导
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
                if (isLast) finishTour();
                else setStepIdx((i) => Math.min(activeSteps.length - 1, i + 1));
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
              {isLast ? '开始使用' : '下一步'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
