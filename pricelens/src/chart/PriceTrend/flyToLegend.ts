// ============================================================
// M1「缩影胶囊弧线飞入」隐藏收入图例动效（2026-12-12 Eason 拍板）：
// 任意隐藏操作（折线名称药丸、产品组/品牌列眼睛按钮、「隐藏对比产品」、
// 图例内逐条/整图隐藏）均调用本模块：
// · 原位生成轻盈缩影胶囊（品牌色点 + 名称），沿二次贝塞尔抛物线 300ms 缩飞入
//   右上角「图例」触发按钮（[data-testid="legend-tools-trigger"]）；
// · 落地瞬间触发「图例」按钮微弹涟漪（.lpl-legend-catching）并弹出 2.2s 轻确认气泡
//   「已收入图例：XXX（点击图例随时恢复）」（图例已展开时不重复弹气泡遮挡）；
// · 尊重 prefers-reduced-motion 自动降级（跳过飞入弧线，仅保留轻提示）；
// · 无布局环境（jsdom / 隐藏元素）自动安全空操作，不影响同步状态写入与单测。
// ============================================================

import { color } from '../../theme/tokens';

export interface FlyToLegendOptions {
  /** 触发隐藏的源 DOM 节点（按钮 / 药丸 / 行），作为飞入起点 */
  sourceEl: Element | null | undefined;
  /** 缩影胶囊与轻提示中展示的对象名称 */
  label: string;
  /** 品牌或系列色点（默认 color.link） */
  dotColor?: string;
  /** 落地后是否在图例按钮下方展示 2.2s 轻确认气泡（默认 true；图例弹层已打开时传 false） */
  showToast?: boolean;
  /** 可选自定义提示文案 */
  toastText?: string;
}

const FLIGHT_MS = 300;
const CATCH_MS = 460;
const TOAST_MS = 2200;
const TOAST_FADE_MS = 200;

let activeToastEl: HTMLDivElement | null = null;
let toastHideTimer: number | null = null;
let toastRemoveTimer: number | null = null;
const activeGhosts = new Map<HTMLDivElement, number>();
const catchTimers = new WeakMap<Element, number>();
let lastSeededUrlSearch = '';

/** 读取地址栏分享快照的布尔视图标志默认值（cf=0 / ts=0 / ys=0 时初始为 false，否则默认 true） */
export function readUrlViewFlagDefault(param: 'cf' | 'ts' | 'ys'): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return new URLSearchParams(window.location.search).get(param) !== '0';
  } catch {
    return true;
  }
}

/** 首次挂载消费地址栏显式携带的 cf=0 / ts=0 / ys=0（覆盖同页签残留 sessionStorage，且同 URL 下用户后续手动改开关切视图不被反复打回） */
export function consumeUrlViewFlagOverrides(): { cfFalse: boolean; tsFalse: boolean; ysFalse: boolean } | null {
  if (typeof window === 'undefined') return null;
  try {
    const search = window.location.search;
    const q = new URLSearchParams(search);
    const cfFalse = q.get('cf') === '0';
    const tsFalse = q.get('ts') === '0';
    const ysFalse = q.get('ys') === '0';
    if (!cfFalse && !tsFalse && !ysFalse) {
      lastSeededUrlSearch = '';
      return null;
    }
    if (lastSeededUrlSearch === search) return null;
    lastSeededUrlSearch = search;
    return { cfFalse, tsFalse, ysFalse };
  } catch {
    return null;
  }
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function findLegendTarget(sourceEl: Element | null | undefined): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const scope = sourceEl?.closest?.('[data-testid="columns-view"], [data-testid="price-trend"]');
  const scoped = scope?.querySelector<HTMLElement>('[data-testid="legend-tools-trigger"]');
  if (scoped) return scoped;
  return document.querySelector<HTMLElement>('[data-testid="legend-tools-trigger"]');
}

function clearToastOnly(): void {
  if (toastHideTimer != null) {
    window.clearTimeout(toastHideTimer);
    toastHideTimer = null;
  }
  if (toastRemoveTimer != null) {
    window.clearTimeout(toastRemoveTimer);
    toastRemoveTimer = null;
  }
  if (activeToastEl) {
    activeToastEl.remove();
    activeToastEl = null;
  }
}

/** 立即收起正在展示的「已收入图例」确认气泡并清理在途飞行缩影（点开图例弹层或视图卸载时调用） */
export function dismissLegendToast(): void {
  clearToastOnly();
  if (activeGhosts.size > 0) {
    for (const [ghostEl, rafId] of activeGhosts.entries()) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      ghostEl.remove();
    }
    activeGhosts.clear();
  }
}

function pulseLegendButton(target: HTMLElement): void {
  const prev = catchTimers.get(target);
  if (prev != null) window.clearTimeout(prev);
  target.classList.remove('lpl-legend-catching');
  // 强制重排以重启同名 CSS 关键帧（连续多次快速隐藏每次都能弹一下）
  void target.offsetWidth;
  target.classList.add('lpl-legend-catching');
  const id = window.setTimeout(() => {
    target.classList.remove('lpl-legend-catching');
    catchTimers.delete(target);
  }, CATCH_MS);
  catchTimers.set(target, id);
}

function showLegendToast(target: HTMLElement, text: string): void {
  clearToastOnly();
  const rect = target.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;

  const toast = document.createElement('div');
  toast.className = 'lpl-legend-toast';
  toast.setAttribute('data-testid', 'fly-to-legend-toast');
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  toast.textContent = text;
  toast.style.top = `${Math.round(rect.bottom + 8)}px`;
  toast.style.right = `${Math.max(12, Math.round(window.innerWidth - rect.right))}px`;
  document.body.appendChild(toast);
  activeToastEl = toast;

  // 下一帧过渡进场
  window.requestAnimationFrame(() => {
    if (activeToastEl === toast) toast.classList.add('is-visible');
  });

  toastHideTimer = window.setTimeout(() => {
    toastHideTimer = null;
    if (activeToastEl !== toast) return;
    toast.classList.remove('is-visible');
    toastRemoveTimer = window.setTimeout(() => {
      toastRemoveTimer = null;
      if (activeToastEl === toast) {
        toast.remove();
        activeToastEl = null;
      }
    }, TOAST_FADE_MS);
  }, TOAST_MS);
}

/** 执行 M1 缩影胶囊弧线飞入图例动效 */
export function flyToLegend(opts: FlyToLegendOptions): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const target = findLegendTarget(opts.sourceEl);
  if (!target) return;

  const targetRect = target.getBoundingClientRect();
  if (targetRect.width === 0 && targetRect.height === 0) return;

  const cleanLabel = opts.label.trim() || '已选项';
  const toastCopy = opts.toastText ?? `已收入图例：${cleanLabel}（点击图例随时恢复）`;
  const shouldToast = opts.showToast !== false;

  const finish = (): void => {
    if (!target.isConnected) return;
    pulseLegendButton(target);
    if (shouldToast) showLegendToast(target, toastCopy);
  };

  if (prefersReducedMotion()) {
    finish();
    return;
  }

  const srcRect = opts.sourceEl?.getBoundingClientRect?.();
  if (!srcRect || (srcRect.width === 0 && srcRect.height === 0)) {
    finish();
    return;
  }

  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
  const sx = clamp(srcRect.left + srcRect.width / 2, 24, window.innerWidth - 24);
  const sy = clamp(srcRect.top + srcRect.height / 2, 24, window.innerHeight - 24);
  const tx = targetRect.left + targetRect.width / 2;
  const ty = targetRect.top + targetRect.height / 2;

  const ghost = document.createElement('div');
  ghost.className = 'lpl-fly-ghost';
  ghost.setAttribute('data-testid', 'fly-to-legend-ghost');
  ghost.setAttribute('aria-hidden', 'true');

  const dot = document.createElement('span');
  dot.className = 'lpl-fly-ghost-dot';
  dot.style.backgroundColor = opts.dotColor || color.link;
  const text = document.createElement('span');
  text.className = 'lpl-fly-ghost-label';
  text.textContent = cleanLabel;
  ghost.appendChild(dot);
  ghost.appendChild(text);

  ghost.style.left = `${sx}px`;
  ghost.style.top = `${sy}px`;
  document.body.appendChild(ghost);

  const gw = ghost.offsetWidth || 96;
  const gh = ghost.offsetHeight || 26;
  const cx = (sx + tx) / 2;
  const cy = Math.max(16, Math.min(sy, ty) - 52);
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  const step = (now: number): void => {
    const raw = Math.min(1, Math.max(0, (now - t0) / FLIGHT_MS));
    const t = 1 - Math.pow(1 - raw, 3); // easeOutCubic
    const inv = 1 - t;
    const x = inv * inv * sx + 2 * inv * t * cx + t * t * tx;
    const y = inv * inv * sy + 2 * inv * t * cy + t * t * ty;
    const scale = 1 - 0.62 * t;
    ghost.style.left = `${x - gw / 2}px`;
    ghost.style.top = `${y - gh / 2}px`;
    ghost.style.transform = `scale(${scale.toFixed(3)})`;
    ghost.style.opacity = String(raw > 0.78 ? Math.max(0, (1 - raw) / 0.22) : 1);

    if (raw < 1) {
      const nextRaf = window.requestAnimationFrame(step);
      activeGhosts.set(ghost, nextRaf);
    } else {
      activeGhosts.delete(ghost);
      ghost.remove();
      finish();
    }
  };

  const initialRaf = window.requestAnimationFrame(step);
  activeGhosts.set(ghost, initialRaf);
}
