// ============================================================
// 首次登录精细化交互引导（2026-12-11 Eason）：
// · 轻遮罩聚光灯分步导览（访客 7 步 / 管理员 8 步），深入选品浮窗内部（列表态 → 按档位工作区 → 底栏拆组）
//   与主图工具行 / 画布手势 / 明细表细节交互，不再只停留在外框概览；
// · 页头右上角「使用引导」pill 随时可重新触发（ONBOARDING_EVENT）；
// · 严格对齐 DESIGN.md 视觉令牌：白卡 364px、1px hairline、墨色主 CTA、蓝色高亮框；
// · 防打扰：若用户已点开选品浮窗/弹窗则不打断；导览结束/取消自动无损收起由导览展开的浮窗；
//   支持 ←/→/Enter/Esc；缺失锚点自动降级或跳过。
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloseOutlined, CompassOutlined } from '@ant-design/icons';
import { useAuthSession } from '../auth/session';
import { canAccessAdmin } from '../access/role';
import { hasAdminSurface, isDataToolOnly } from '../appSurface';
import { PICKER_TOUR_CONTROL_EVENT, type PickerTourControlDetail } from './ProductPicker/ProductPickerModal';
import { color, font, fontSize, motion, radius, selectAccent, selectSoft, selectSoftInk, shadow } from '../theme/tokens';
import { prefersReducedMotion } from '../theme/motion';

export type OnboardingBucket = 'viewer' | 'admin';

export const ONBOARDING_EVENT = 'lpl:open-onboarding';
export const ONBOARDING_STORAGE_PREFIX = 'LPL3.ui.onboardingV1.';
export const ONBOARDING_AUTO_DELAY_MS = 450;

const OVERLAY_Z = 1700;
const CARD_W = 368;
const SPOT_PAD = 4;
const VIEWPORT_MARGIN = 16;

interface TourDetailPoint {
  lead: string;
  body: string;
}

interface TourStepDef {
  id: string;
  selector: string;
  fallbackSelector?: string;
  pickerMode: 'closed' | 'list' | 'ws';
  scrollBehavior: 'top' | 'reveal';
  maxSpotHeight?: number;
  title: string;
  points: TourDetailPoint[];
  hints: string[];
  adminOnly?: boolean;
}

const ALL_STEPS: readonly TourStepDef[] = [
  {
    id: 'scope-bar',
    selector: '[data-lpl-filter-bar]',
    fallbackSelector: '[data-testid="product-picker-entry"]',
    pickerMode: 'closed',
    scrollBehavior: 'top',
    title: '同级筛选：国家、平台、币种与时间',
    points: [
      {
        lead: '换国保品：',
        body: '国家与产品互为同级筛选，切换国家会自动保留在新国有价的已选产品，并静默对齐新国默认平台。',
      },
      {
        lead: '全局口径：',
        body: '右侧可随时切换电商平台、USD / 本币与周 / 月 / 季粒度，并支持近 8 周、近 12 周或自定义起止周期。',
      },
    ],
    hints: ['换国保留已选品', 'USD / 本币', '周 / 月 / 季'],
  },
  {
    id: 'picker-list',
    selector: '[data-testid="product-picker-dropdown"]',
    fallbackSelector: '[data-testid="product-picker-entry"]',
    pickerMode: 'list',
    scrollBehavior: 'top',
    maxSpotHeight: 540,
    title: '产品组列表：改组名、切规格与防误触撤销',
    points: [
      {
        lead: '组卡即分图：',
        body: '点击组名可原地修改分组标题，点配置胶囊支持切换规格（内置「同步同组规格」开关），顶部支持 6 产业切换与存为模板。',
      },
      {
        lead: '底栏撤销 & 统一应用：',
        body: '删卡、删行或按对标拆组后的「撤销」固定在底栏中间空位，连续点 × 删除不跳动不误触；浮窗内所有改动均在点「应用」后写入看板。',
      },
    ],
    hints: ['点击组名原地改名', '底栏中间槽撤销', '点「应用」生效'],
  },
  {
    id: 'picker-ws-matrix',
    selector: '[data-testid="tier-board"]',
    fallbackSelector: '[data-testid="product-picker-dropdown"]',
    pickerMode: 'ws',
    scrollBehavior: 'top',
    maxSpotHeight: 430,
    title: '选品工作区：二维矩阵多选与单品「对标」',
    points: [
      {
        lead: '四维一键全选：',
        body: '「按档位」矩阵支持左上角全选、档位横行全选、品牌列全选与单元格全选；多规格型号点行内 ⌄ 可同时勾选多个规格并排对比。',
      },
      {
        lead: '行尾「对标」微调：',
        body: '悬停任意我司产品行尾会出现简洁的「对标」按钮（蓝底 = 已带入），可随时单独为该款产品带入或取消官方对标竞品。',
      },
    ],
    hints: ['行/列/格一键全选', '同型号多规格并选', '悬停行尾「对标」'],
  },
  {
    id: 'picker-ws-footer',
    selector: '[data-testid="picker-footer"]',
    fallbackSelector: '[data-testid="product-picker-dropdown"]',
    pickerMode: 'ws',
    scrollBehavior: 'top',
    title: '自动带出对标与「按我司对标拆组」',
    points: [
      {
        lead: '左下角「自动带出对标」：',
        body: '首次默认开启，在上方多选我司产品时会自动带出对应官方竞品；关闭切纯手动，重新开启立即补齐当前已选品对标，与行尾单品「对标」按钮互补。',
      },
      {
        lead: '多我司一步拆组：',
        body: '同时勾选 ≥ 2 款我司产品时，右下角提供「合并为 1 组」与「按我司对标拆为 K 组」——拆组后回写列表供核对或撤回，点「应用」再上屏。',
      },
    ],
    hints: ['自动带出对标默认开', '悬停预览拆组清单', '回列表确认再应用'],
  },
  {
    id: 'chart-tools',
    selector: '[data-testid="chart-tool-row"]',
    fallbackSelector: '[data-testid="display-basis-switch"]',
    pickerMode: 'closed',
    scrollBehavior: 'top',
    title: '主图工具行：四种视角、独立同步与缺周沿用',
    points: [
      {
        lead: '一套选品四种看法：',
        body: '「显示」一键切换产品组 / 品牌 / 合并；切到「品牌」后可进一步切「价格摆位图」并开启美金 / 本币同显。',
      },
      {
        lead: '解耦同步与缺周沿用：',
        body: '「时间段分析同步」专管多图框选联动，与左轴「轴同步」（管查看时间窗）互不干扰；右侧「图例」可显隐单线，「缺周沿用」默认开启仅补孤立单周。',
      },
    ],
    hints: ['品牌摆位双币同显', '时间段同步与轴同步解耦', '缺周沿用仅补单周'],
  },
  {
    id: 'chart-gestures',
    selector: '[data-lpl-trend] > section',
    fallbackSelector: '[data-lpl-trend]',
    pickerMode: 'closed',
    scrollBehavior: 'top',
    maxSpotHeight: 540,
    title: '画布高频手势：拖拽框选区间与双击锁单周',
    points: [
      {
        lead: '横向拖拽框选区间：',
        body: '在走势图空白处按住横向拖拽即可框选时间段，底部卡片即刻切换区间模式，支持单图独立切换「区间极差 / 区间涨跌」。',
      },
      {
        lead: '双击竖线锁定单周：',
        body: '双击任意周竖线可固定该周（再次双击或点关闭解锁），锁定底部价格与内嵌促销 Offer 卡片，方便核对与截图汇报。',
      },
    ],
    hints: ['横向拖拽 · 区间极差/涨跌', '双击竖线 · 固定单周 Offer'],
  },
  {
    id: 'detail-share',
    selector: '[data-testid="detail-table-section"]',
    fallbackSelector: '[data-testid="header-share-btn"]',
    pickerMode: 'closed',
    scrollBehavior: 'reveal',
    maxSpotHeight: 300,
    title: '同源价格明细、导出与链接分享',
    points: [
      {
        lead: '同源明细 & 一键导出：',
        body: '下方明细表默认定位最新周并与图上窗口同步，支持「分页签 / 合并」与「精简 / 完整」切换，完整换行呈现绑赠、分期与促销权益并可导出 Excel。',
      },
      {
        lead: '分享与随时重看：',
        body: '右上角「分享」可一键复制含完整筛选与视图状态的链接发给同事；点击右上角「使用引导」可随时重新打开本导览。',
      },
    ],
    hints: ['分页签 / 合并视图', '导出 Excel', '复制视角链接'],
  },
  {
    id: 'admin-publish',
    selector: '[data-testid="header-admin"]',
    pickerMode: 'closed',
    scrollBehavior: 'top',
    title: '数据管理与正式看板发布隔离',
    points: [
      {
        lead: '工作层清洗与采信：',
        body: '点击右上角「数据管理」可在工作层导入价表、使用颜色连贯「一键最平滑采信」并核对产品树与配置增量。',
      },
      {
        lead: '确认后再发布：',
        body: '工作层修改与正式访客看板严格隔离，核对无误后点击「发布到看板」，最新数据才会对全部访客生效。',
      },
    ],
    hints: ['一键最平滑采信', '工作层隔离', '发布到看板生效'],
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

function dispatchPickerControl(detail: PickerTourControlDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<PickerTourControlDetail>(PICKER_TOUR_CONTROL_EVENT, { detail }));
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
  const rightSpace = vw - (spot.left + spot.width) - VIEWPORT_MARGIN;
  const belowSpace = vh - (spot.top + spot.height) - VIEWPORT_MARGIN;
  const aboveSpace = spot.top - VIEWPORT_MARGIN;

  // 若锚点偏高（如选品浮窗列表 / 矩阵），且右侧空间充足，优先并排放在右侧不遮挡内容
  if (spot.height >= 340 && rightSpace >= CARD_W + gap) {
    const left = Math.min(vw - CARD_W - VIEWPORT_MARGIN, spot.left + spot.width + gap);
    const top = Math.max(VIEWPORT_MARGIN, Math.min(vh - cardH - VIEWPORT_MARGIN, spot.top + 12));
    return { left: Math.round(left), top: Math.round(top) };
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

export default function OnboardingTour() {
  const session = useAuthSession();
  const dataToolOnly = isDataToolOnly();
  const bucket = onboardingBucketOf(session?.role);
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState(false);
  const [stepIdx, setStepIdx] = useState(0);
  const [spot, setSpot] = useState<SpotRect | null>(null);
  const [cardH, setCardH] = useState(250);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const scrolledDownRef = useRef(false);
  const pickerOpenedByTourRef = useRef(false);

  const steps = useMemo(
    () => ALL_STEPS.filter((s) => !s.adminOnly || bucket === 'admin'),
    [bucket],
  );

  const safeIdx = Math.min(stepIdx, Math.max(0, steps.length - 1));
  const currentStep = steps[safeIdx] ?? null;

  const restoreScrollIfNeeded = useCallback(() => {
    if (!scrolledDownRef.current) return;
    scrolledDownRef.current = false;
    const scroller = document.querySelector<HTMLElement>('[data-lpl-scroll]');
    if (scroller) scroller.scrollTop = 0;
  }, []);

  const closeTourPickerIfNeeded = useCallback(() => {
    if (!pickerOpenedByTourRef.current) return;
    pickerOpenedByTourRef.current = false;
    dispatchPickerControl({ open: false });
  }, []);

  const finishTour = useCallback(() => {
    markOnboardingSeen(bucket);
    setOpen(false);
    setSpot(null);
    closeTourPickerIfNeeded();
    restoreScrollIfNeeded();
  }, [bucket, closeTourPickerIfNeeded, restoreScrollIfNeeded]);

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

  // 卸载兜底：关闭导览代开的选品浮窗
  useEffect(() => () => {
    if (pickerOpenedByTourRef.current) {
      pickerOpenedByTourRef.current = false;
      dispatchPickerControl({ open: false });
    }
  }, []);

  // 切换步骤时联动选品浮窗状态、滚动锚点入视口并精确量坐标
  useEffect(() => {
    if (!open || !currentStep) return;
    const scroller = document.querySelector<HTMLElement>('[data-lpl-scroll]');
    if (scroller && currentStep.scrollBehavior === 'top' && scroller.scrollTop > 0) {
      scroller.scrollTop = 0;
    }

    if (currentStep.pickerMode === 'closed') {
      closeTourPickerIfNeeded();
    } else {
      pickerOpenedByTourRef.current = true;
      dispatchPickerControl({ open: true, view: currentStep.pickerMode });
    }

    if (scroller && currentStep.scrollBehavior === 'reveal') {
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

    const update = (): void => setSpot(measureSpot(currentStep));
    const raf = window.requestAnimationFrame(update);
    // 浮窗 Portal 挂载与 ResizeObserver 二次落位后补测，确保聚光灯严丝合缝
    const t1 = window.setTimeout(update, 60);
    const t2 = window.setTimeout(update, 200);
    window.addEventListener('resize', update);
    scroller?.addEventListener('scroll', update, { passive: true });
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener('resize', update);
      scroller?.removeEventListener('scroll', update);
    };
  }, [open, currentStep, closeTourPickerIfNeeded]);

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
        if (safeIdx >= steps.length - 1) finishTour();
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
            <span>{manual ? '交互使用引导' : '快速上手引导'}</span>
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
          {currentStep.title}
        </h3>
        <div
          data-testid="onboarding-desc"
          style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10, fontSize: 12.5, lineHeight: '19px', color: color.body }}
        >
          {currentStep.points.map((pt) => (
            <div key={pt.lead} style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
              <span aria-hidden style={{ width: 4, height: 4, borderRadius: radius.pill, background: selectAccent, marginTop: 8, flexShrink: 0 }} />
              <span>
                <strong style={{ color: color.ink, fontWeight: 600 }}>{pt.lead}</strong>
                {pt.body}
              </span>
            </div>
          ))}
        </div>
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
              {isLast ? '开始使用' : '下一步'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
