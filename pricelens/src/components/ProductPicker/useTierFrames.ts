// ============================================================
// 按档位「为什么推荐它」演示框（2026-12-01 C3）：鼠标在主产品列表上悬停 / 键盘上下移动焦点时，
// 竞品区出现两个确定的框——
//   · 「同档位」框：框住与（悬停）主品同档位的竞品范围（各品牌列的同档分段，档位行跨列对齐，
//      所以是一个矩形），角标「同档位 · $A–$B」；
//   · 「价格最近」框：框住与主品价格差最小的那个竞品行，角标「价格最近 Δ$xx」。
// 主品切换时两个框用 GSAP 平滑移动 / 变形（transform + 宽高，240ms，power2.out）。
// 全部 DOM 驱动：读行的 data-config / data-usd / data-band 与分段的 data-tier-section，
// 悬停不触发看板重渲染（分段高亮也走 data-tier-hl 属性 + CSS）。
// GSAP 按需 import()（独立 chunk，不进首屏）；gsap.context() 收口、gsap.matchMedia() 判断
// 「减少动态效果」——reduce 下不做位移，只即时到位。用户也可在选品器底部关掉「动效」。
// 通用规则：不按具体型号 / 品牌 / 国家分支。
// ============================================================
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Industry } from '../../dataModel/types';
import { tierBandsOf } from '../../dataModel/aggregate';
import { neighborBands } from '../../dataModel/tierPrice';

/** localStorage：选品器「动效」开关（缺省开）。键登记在此（LPL3.* 前缀）。 */
export const TIER_MOTION_KEY = 'LPL3.ui.tierMotion';
export const FRAME_MS = 240;

export function readTierMotion(): boolean {
  try {
    return localStorage.getItem(TIER_MOTION_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writeTierMotion(on: boolean): void {
  try {
    localStorage.setItem(TIER_MOTION_KEY, on ? '1' : '0');
  } catch {
    /* 存储不可用：仅本次 */
  }
}

type Gsap = typeof import('gsap')['gsap'];
let gsapPromise: Promise<Gsap> | null = null;
/** GSAP 懒加载（独立 chunk） */
export function loadGsap(): Promise<Gsap> {
  if (!gsapPromise) gsapPromise = import('./gsapChunk').then((m) => m.gsap);
  return gsapPromise;
}

const usdText = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`;

/** 档位区间文案（USD 阶梯）：200-400 → $200–$400；<200 → $0–$200；1000+ → $1,000+ */
export function bandRangeText(industry: Industry, band: string): string {
  const b = tierBandsOf(industry).find((x) => x.code === band);
  if (!b) return band;
  return b.max == null ? `${usdText(b.min)}+` : `${usdText(b.min)}–${usdText(b.max)}`;
}

export interface FrameBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TierFrameState {
  /** 当前驱动框的主品（悬停 / 焦点优先，否则当前主关注品） */
  anchorKey: string | null;
  same: { box: FrameBox; label: string } | null;
  nearest: { box: FrameBox; label: string; key: string } | null;
}

/** 纯函数：在一组竞品行里找与 anchorUsd 价差最小的一行（并列取文档序靠前） */
export function nearestRow<T extends { usd: number }>(rows: readonly T[], anchorUsd: number): T | null {
  let best: T | null = null;
  for (const r of rows) {
    if (!best || Math.abs(r.usd - anchorUsd) < Math.abs(best.usd - anchorUsd) - 1e-9) best = r;
  }
  return best;
}

function boxOf(el: Element, track: HTMLElement): FrameBox {
  const r = el.getBoundingClientRect();
  const t = track.getBoundingClientRect();
  return { x: r.left - t.left + track.scrollLeft, y: r.top - t.top + track.scrollTop, w: r.width, h: r.height };
}

function unionBox(boxes: FrameBox[]): FrameBox | null {
  if (!boxes.length) return null;
  const x1 = Math.min(...boxes.map((b) => b.x));
  const y1 = Math.min(...boxes.map((b) => b.y));
  const x2 = Math.max(...boxes.map((b) => b.x + b.w));
  const y2 = Math.max(...boxes.map((b) => b.y + b.h));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** 读 DOM 算两个框（纯读，不写）；anchorKey 对应锚列里的一行 */
export function measureFrames(track: HTMLElement, anchorKey: string | null, industry: Industry): TierFrameState {
  const empty: TierFrameState = { anchorKey, same: null, nearest: null };
  if (!anchorKey) return empty;
  const anchorRow = Array.from(track.querySelectorAll<HTMLElement>('[data-anchor="true"] [data-testid="tier-board-row"]')).find(
    (el) => el.dataset.config === anchorKey,
  );
  if (!anchorRow) return empty;
  const band = anchorRow.dataset.band || '';
  const usd = Number(anchorRow.dataset.usd);
  const sameSections = band
    ? Array.from(track.querySelectorAll<HTMLElement>(`[data-anchor="false"] [data-tier-section="${CSS.escape(band)}"]`))
    : [];
  const sameBox = unionBox(sameSections.map((s) => boxOf(s, track)));
  const rows = Number.isFinite(usd) && anchorRow.dataset.usd !== ''
    ? Array.from(track.querySelectorAll<HTMLElement>('[data-anchor="false"] [data-testid="tier-board-row"]'))
        .filter((el) => el.dataset.usd !== '' && Number.isFinite(Number(el.dataset.usd)))
        .map((el) => ({ el, usd: Number(el.dataset.usd), key: el.dataset.config ?? '' }))
    : [];
  const near = rows.length ? nearestRow(rows, usd) : null;
  return {
    anchorKey,
    same: sameBox && band ? { box: sameBox, label: `同档位 · ${bandRangeText(industry, band)}` } : null,
    nearest: near ? { box: boxOf(near.el, track), label: `价格最近 Δ${usdText(Math.abs(near.usd - usd))}`, key: near.key } : null,
  };
}

/** 档位分段高亮：主品所在档 = same，相邻档 = adjacent（写 data-tier-hl，CSS 着色） */
export function paintBandHighlight(track: HTMLElement, band: string | null, industry: Industry): void {
  const { lower, upper } = band ? neighborBands(industry, band) : { lower: null, upper: null };
  for (const s of Array.from(track.querySelectorAll<HTMLElement>('[data-tier-section]'))) {
    const b = s.dataset.tierSection ?? '';
    const hl = band && b === band ? 'same' : b && (b === lower || b === upper) ? 'adjacent' : '';
    if ((s.dataset.tierHl ?? '') !== hl) {
      if (hl) s.dataset.tierHl = hl;
      else delete s.dataset.tierHl;
    }
  }
}

/**
 * 挂在看板滚动轨道上的演示框控制器。返回 preview(key) 给悬停 / 焦点调用，以及两个框元素的 ref。
 * layoutKey 变化（列 / 排序 / 搜索 / 草稿）时重新量。
 */
export function useTierFrames(opts: {
  trackRef: RefObject<HTMLDivElement | null>;
  baseKey: string | null;
  industry: Industry;
  layoutKey: unknown;
  motionOn: boolean;
}) {
  const { trackRef, baseKey, industry, layoutKey, motionOn } = opts;
  const sameRef = useRef<HTMLDivElement | null>(null);
  const nearRef = useRef<HTMLDivElement | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [labels, setLabels] = useState<{ same: string; nearest: string; nearestKey: string | null }>({ same: '', nearest: '', nearestKey: null });
  const gsapRef = useRef<Gsap | null>(null);
  const ctxRef = useRef<ReturnType<Gsap['context']> | null>(null);
  const reducedRef = useRef(false);
  const placedRef = useRef(false);

  // GSAP 按需加载 + context / matchMedia 收口
  useEffect(() => {
    let alive = true;
    let mm: ReturnType<Gsap['matchMedia']> | null = null;
    void loadGsap().then((gsap) => {
      if (!alive) return;
      gsapRef.current = gsap;
      ctxRef.current = gsap.context(() => {}, trackRef.current ?? undefined);
      if (typeof window.matchMedia !== 'function') return; // 测试环境（jsdom）无 matchMedia：按非减少动效处理
      mm = gsap.matchMedia();
      mm.add({ reduce: '(prefers-reduced-motion: reduce)', full: '(prefers-reduced-motion: no-preference)' }, (c) => {
        reducedRef.current = Boolean(c.conditions?.reduce);
      });
    });
    return () => {
      alive = false;
      ctxRef.current?.revert();
      ctxRef.current = null;
      mm?.revert();
    };
  }, [trackRef]);

  const place = useCallback(
    (el: HTMLDivElement | null, box: FrameBox | null) => {
      if (!el) return;
      if (!box) {
        el.style.opacity = '0';
        return;
      }
      const gsap = gsapRef.current;
      const animate = gsap && ctxRef.current && motionOn && !reducedRef.current && placedRef.current && el.style.opacity !== '0';
      if (animate) {
        ctxRef.current!.add(() => {
          gsap!.to(el, { x: box.x, y: box.y, width: box.w, height: box.h, opacity: 1, duration: FRAME_MS / 1000, ease: 'power2.out', overwrite: true });
        });
      } else {
        if (gsap) gsap.killTweensOf(el);
        el.style.transform = `translate(${box.x}px, ${box.y}px)`;
        el.style.width = `${box.w}px`;
        el.style.height = `${box.h}px`;
        el.style.opacity = '1';
      }
    },
    [motionOn],
  );

  const activeKey = previewKey ?? baseKey;
  const measureAndPlace = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    const state = measureFrames(track, activeKey, industry);
    const anchorRow = activeKey
      ? Array.from(track.querySelectorAll<HTMLElement>('[data-anchor="true"] [data-testid="tier-board-row"]')).find((el) => el.dataset.config === activeKey)
      : undefined;
    paintBandHighlight(track, anchorRow?.dataset.band || null, industry);
    place(sameRef.current, state.same?.box ?? null);
    place(nearRef.current, state.nearest?.box ?? null);
    placedRef.current = true;
    setLabels((cur) => {
      const next = { same: state.same?.label ?? '', nearest: state.nearest?.label ?? '', nearestKey: state.nearest?.key ?? null };
      return cur.same === next.same && cur.nearest === next.nearest && cur.nearestKey === next.nearestKey ? cur : next;
    });
  }, [trackRef, activeKey, industry, place]);

  useEffect(() => {
    measureAndPlace();
  }, [measureAndPlace, layoutKey]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => measureAndPlace());
    ro.observe(track);
    return () => ro.disconnect();
  }, [trackRef, measureAndPlace]);

  return { sameRef, nearRef, labels, preview: setPreviewKey, previewKey };
}
