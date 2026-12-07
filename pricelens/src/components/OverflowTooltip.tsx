// ============================================================
// 全局截断文本悬停浮窗（OverflowTooltip）：
// 全应用单实例，零 DOM 包裹；仅当真实发生横向或纵向截断
// （scrollWidth > clientWidth + 1 或 scrollHeight > clientHeight + 2）
// 且非可滚动容器、非输入框、非已有 Antd Tooltip / placement-tip 时，
// 在短暂驻留后显示完整文本，并在悬停期间暂存/恢复原生 title 避免双重浮窗。
// ============================================================
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { color, font, fontSize, motion, radius, shadow } from '../theme/tokens';

const MAX_WALK_DEPTH = 8;
const MAX_TIP_CHARS = 600;
const DWELL_MS = motion.fast; // 160ms
const BLOCK_DISPLAYS = new Set(['block', 'flex', 'grid', 'table', 'list-item']);
const SKIP_NON_MATCH_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'CANVAS', 'VIDEO', 'AUDIO', 'IMG']);

interface TruncatedHit {
  el: HTMLElement;
  text: string;
}

const resolveAxisOverflow = (axis: string, shorthand: string): string => {
  if (axis && axis !== 'visible') return axis;
  return shorthand || axis;
};

function hasMultipleBlockChildren(el: HTMLElement): boolean {
  let blockCount = 0;
  for (let i = 0; i < el.children.length; i++) {
    const child = el.children[i];
    if (!(child instanceof HTMLElement)) continue;
    const disp = window.getComputedStyle(child).display;
    if (BLOCK_DISPLAYS.has(disp)) {
      blockCount += 1;
      if (blockCount >= 2) return true;
    }
  }
  return false;
}

function hasOpenAntdTooltip(el: Element): boolean {
  if (el.closest('.ant-tooltip-open')) return true;
  const descId = el.getAttribute('aria-describedby');
  if (!descId) return false;
  for (const id of descId.split(/\s+/)) {
    if (!id) continue;
    const tip = document.getElementById(id);
    if (tip && tip.classList.contains('ant-tooltip') && !tip.classList.contains('ant-tooltip-hidden')) {
      return true;
    }
  }
  return false;
}

export function findTruncatedElement(rawTarget: EventTarget | null): TruncatedHit | null {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !rawTarget) return null;
  let cur: Element | null =
    rawTarget instanceof Element ? rawTarget : rawTarget instanceof Node ? rawTarget.parentElement : null;
  if (!cur) return null;

  // 跳过提示自身、显式禁用标记、以及自带完整文字浮卡的摆位卡片
  if (cur.closest('[data-testid="overflow-tooltip"], [data-no-overflow-tip="true"], [data-testid="placement-box"]')) {
    return null;
  }

  for (let step = 0; cur && step < MAX_WALK_DEPTH; step++, cur = cur.parentElement) {
    if (
      cur === document.body ||
      cur === document.documentElement ||
      cur.id === 'root' ||
      cur.id === 'lpl-main-content'
    ) {
      break;
    }
    if (cur instanceof SVGElement) continue;
    if (!(cur instanceof HTMLElement)) continue;
    if (cur.isContentEditable) return null;
    if (SKIP_NON_MATCH_TAGS.has(cur.tagName)) continue;
    if (hasOpenAntdTooltip(cur)) return null;

    if (cur.clientWidth <= 0 || cur.clientHeight <= 0 || cur.clientHeight > 200) continue;

    const cs = window.getComputedStyle(cur);
    const ox = resolveAxisOverflow(cs.overflowX, cs.overflow);
    const oy = resolveAxisOverflow(cs.overflowY, cs.overflow);
    // 可滚动容器自身不视为截断文本
    if (ox === 'auto' || ox === 'scroll' || oy === 'auto' || oy === 'scroll') continue;

    const clippedX = (ox === 'hidden' || ox === 'clip') && cur.scrollWidth > cur.clientWidth + 1;
    const clippedY = (oy === 'hidden' || oy === 'clip') && cur.scrollHeight > cur.clientHeight + 2;
    if (!clippedX && !clippedY) continue;

    // 排除复合布局/表单大容器
    if (cur.querySelector('table, [role="table"], [role="grid"], input, textarea, select') != null) continue;

    const text = (cur.innerText || cur.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > MAX_TIP_CHARS) continue;

    const isInlineOrEllipsis = cs.whiteSpace === 'nowrap' || cs.textOverflow === 'ellipsis';
    const clamp =
      cs.getPropertyValue('-webkit-line-clamp') ||
      (cs as CSSStyleDeclaration & { webkitLineClamp?: string }).webkitLineClamp ||
      '';
    const hasLineClamp = clamp !== '' && clamp !== 'none' && clamp !== 'unset' && clamp !== 'normal';

    const validHoriz = clippedX && (isInlineOrEllipsis || !hasMultipleBlockChildren(cur));
    const validVert = clippedY && (hasLineClamp || (!hasMultipleBlockChildren(cur) && cur.clientHeight <= 160));

    if (validHoriz || validVert) {
      return { el: cur, text };
    }
  }
  return null;
}

interface ActiveTip {
  el: HTMLElement;
  text: string;
  rect: DOMRect;
}

export default function OverflowTooltip() {
  const [tip, setTip] = useState<ActiveTip | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number; ready: boolean }>({ top: -9999, left: -9999, ready: false });
  const tipRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const pendingElRef = useRef<HTMLElement | null>(null);
  const savedTitlesRef = useRef<Array<{ el: HTMLElement; title: string }>>([]);

  const restoreTitle = (): void => {
    const saved = savedTitlesRef.current;
    if (saved.length > 0) {
      for (const item of saved) {
        if (item.el.isConnected && !item.el.hasAttribute('title')) {
          item.el.setAttribute('title', item.title);
        }
      }
      savedTitlesRef.current = [];
    }
  };

  const clearHover = (): void => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingElRef.current = null;
    restoreTitle();
    setTip((prev) => (prev === null ? prev : null));
  };

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;

    const scheduleFromTarget = (rawTarget: EventTarget | null): void => {
      const hit = findTruncatedElement(rawTarget);
      if (!hit) {
        clearHover();
        return;
      }
      if (pendingElRef.current === hit.el) {
        setTip((prev) => (prev && prev.el === hit.el ? (prev.text === hit.text ? prev : { ...prev, text: hit.text }) : prev));
        return;
      }
      clearHover();
      pendingElRef.current = hit.el;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (!hit.el.isConnected || pendingElRef.current !== hit.el) return;
        if (hasOpenAntdTooltip(hit.el)) return;
        const rect = hit.el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const stashed: Array<{ el: HTMLElement; title: string }> = [];
        const stashTitle = (node: HTMLElement): void => {
          if (!node.hasAttribute('title')) return;
          stashed.push({ el: node, title: node.getAttribute('title') ?? '' });
          node.removeAttribute('title');
        };
        let cur: HTMLElement | null = hit.el;
        while (cur && cur !== document.body && cur !== document.documentElement) {
          stashTitle(cur);
          cur = cur.parentElement;
        }
        hit.el.querySelectorAll<HTMLElement>('[title]').forEach(stashTitle);
        savedTitlesRef.current = stashed;
        setTip({ el: hit.el, text: hit.text, rect });
      }, DWELL_MS);
    };

    const onPointerOver = (e: Event): void => {
      scheduleFromTarget(e.target);
    };

    const onFocusIn = (e: FocusEvent): void => {
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;
      try {
        if (!target.matches(':focus-visible')) return;
      } catch {
        return;
      }
      scheduleFromTarget(target);
    };

    const onMouseOut = (e: MouseEvent): void => {
      if (e.relatedTarget == null) clearHover();
    };

    const onScrollOrHide = (): void => {
      clearHover();
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' || pendingElRef.current != null) {
        clearHover();
      }
    };

    document.addEventListener('pointerover', onPointerOver, true);
    document.addEventListener('mouseover', onPointerOver, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onScrollOrHide, true);
    document.addEventListener('pointerdown', onScrollOrHide, true);
    document.addEventListener('mouseout', onMouseOut, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('scroll', onScrollOrHide, true);
    window.addEventListener('wheel', onScrollOrHide, { passive: true });
    window.addEventListener('blur', onScrollOrHide);

    return () => {
      clearHover();
      document.removeEventListener('pointerover', onPointerOver, true);
      document.removeEventListener('mouseover', onPointerOver, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onScrollOrHide, true);
      document.removeEventListener('pointerdown', onScrollOrHide, true);
      document.removeEventListener('mouseout', onMouseOut, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('scroll', onScrollOrHide, true);
      window.removeEventListener('wheel', onScrollOrHide);
      window.removeEventListener('blur', onScrollOrHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    if (!tip || typeof window === 'undefined') {
      setPos((prev) => (prev.ready ? { top: -9999, left: -9999, ready: false } : prev));
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const elRect = tip.el.isConnected ? tip.el.getBoundingClientRect() : tip.rect;
    const tipW = tipRef.current?.offsetWidth || Math.min(420, Math.max(120, vw - 16));
    const tipH = tipRef.current?.offsetHeight || 30;
    const preferTop = elRect.top - tipH - 6;
    const top = preferTop >= 8 ? preferTop : Math.max(8, Math.min(vh - tipH - 8, elRect.bottom + 6));
    const centered = elRect.left + elRect.width / 2 - tipW / 2;
    const left = Math.max(8, Math.min(vw - tipW - 8, centered));
    setPos({ top, left, ready: true });
  }, [tip]);

  if (!tip || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      data-testid="overflow-tooltip"
      style={{
        position: 'fixed',
        top: pos.top,
        left: pos.left,
        zIndex: 2000,
        pointerEvents: 'none',
        maxWidth: 'min(420px, calc(100vw - 16px))',
        padding: '6px 10px',
        background: color.ink,
        color: color.onPrimary,
        borderRadius: radius.control,
        boxShadow: shadow.l5,
        fontFamily: font.family,
        fontSize: fontSize.caption,
        lineHeight: '18px',
        fontWeight: 400,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        opacity: pos.ready ? 1 : 0,
      }}
    >
      {tip.text}
    </div>,
    document.body,
  );
}
