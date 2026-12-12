// ============================================================
// 横向分图轨道「停留位置」可视卡片识别 + 容器高度自适应（2026-12-11 Eason）：
// 1. 滚动期间冻结，静止 120ms 后按真实视口交集识别当前停留位置真正露出的卡片
//    （露出 ≥16px 即计入，避免 1px 亚像素误判，也避免停在两卡之间时裁掉半露卡片底部）；
//    无几何信息（如 jsdom 首帧）自动回落 [settledOffset, settledOffset + capacity)。
// 2. 配合轨道 alignItems: flex-start/start（子卡保持自身自然内容高度、不被屏外高卡拉长），
//    用 ResizeObserver 仅测量当前可视卡片的最大自然高度，动态收紧轨道容器 height，
//    确保屏外更长的底部摘要卡片绝不会在当前页下方留出大片空白；滚到高卡停下后立即展开不裁切。
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

const MIN_VISIBLE_OVERLAP_PX = 16;

/** 根据滚动轨道当前停留位置，识别视口内真正可见的卡片键列表 */
export function pickVisibleTrackKeys(
  track: HTMLDivElement | null,
  allKeys: readonly string[],
  fallbackOffset: number,
  capacity: number,
): string[] {
  if (allKeys.length === 0) return [];
  const cap = Math.max(1, capacity);
  if (allKeys.length <= cap) return [...allKeys];
  if (track && track.clientWidth > 0 && track.children.length === allKeys.length) {
    const trackRect = track.getBoundingClientRect();
    if (trackRect.width > 0) {
      const visible: string[] = [];
      for (let i = 0; i < allKeys.length; i += 1) {
        const child = track.children[i] as HTMLElement | undefined;
        if (!child) continue;
        const r = child.getBoundingClientRect();
        const overlap = Math.min(r.right, trackRect.right) - Math.max(r.left, trackRect.left);
        if (overlap >= MIN_VISIBLE_OVERLAP_PX) visible.push(allKeys[i]);
      }
      if (visible.length > 0) return visible;
    }
  }
  const start = Math.max(0, Math.min(fallbackOffset, Math.max(0, allKeys.length - 1)));
  const end = Math.min(allKeys.length, start + cap);
  const slice = allKeys.slice(start, end);
  return slice.length > 0 ? slice : [...allKeys];
}

/** 按当前可见卡片的自然内容高度测量轨道容器应有总高（仅当存在屏外卡片时收紧高度） */
export function measureVisibleTrackHeight(
  track: HTMLDivElement | null,
  allKeys: readonly string[],
  visibleKeys: readonly string[],
  padTop: number,
  padBottom: number,
): number | undefined {
  if (!track || allKeys.length <= visibleKeys.length) return undefined;
  if (track.children.length !== allKeys.length) return undefined;
  const visibleSet = new Set(visibleKeys);
  let maxCardH = 0;
  for (let i = 0; i < allKeys.length; i += 1) {
    if (!visibleSet.has(allKeys[i])) continue;
    const child = track.children[i] as HTMLElement | undefined;
    if (!child) continue;
    const h = Math.ceil(Math.max(child.offsetHeight, child.getBoundingClientRect().height));
    if (h > maxCardH) maxCardH = h;
  }
  if (maxCardH <= 0) return undefined;
  return maxCardH + padTop + padBottom;
}

const sameKeys = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((k, i) => k === b[i]);

export interface SettledVisibleTrackResult {
  /** 当前停留位置可见的卡片键（驱动共享 Y 轴、摆位域与轨道高度的唯一真源） */
  visibleKeys: string[];
  /** 轨道容器自适应高度（存在屏外卡片且已完成实测时返回像素值，否则 undefined 走自然高） */
  trackHeight: number | undefined;
  /** 轨道是否正处于横向滚动中（用于独立 Y 轴态暂避固定位 Y 轴同步按钮，避免滑过时遮压按钮） */
  isScrolling: boolean;
  /** 轨道滚动回调（封装防抖结算：滚停 120ms 后统一更新可见卡片集与轨道高度） */
  onTrackScroll: () => void;
}

export function useSettledVisibleTrack(params: {
  trackEl: HTMLDivElement | null;
  allKeys: readonly string[];
  navOffset: number;
  capacity: number;
  padTop: number;
  padBottom: number;
  onNavScroll: () => void;
  settleMs?: number;
}): SettledVisibleTrackResult {
  const { trackEl, allKeys, navOffset, capacity, padTop, padBottom, onNavScroll, settleMs = 120 } = params;
  const allKeysSig = allKeys.join('\u0001');
  const allKeysRef = useRef(allKeys);
  allKeysRef.current = allKeys;
  const navOffsetRef = useRef(navOffset);
  navOffsetRef.current = navOffset;
  const capacityRef = useRef(capacity);
  capacityRef.current = capacity;
  const trackElRef = useRef(trackEl);
  trackElRef.current = trackEl;

  const scrollingRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);
  const lastTrackWidthRef = useRef<number>(-1);

  const [settledOffset, setSettledOffset] = useState(navOffset);
  const [isScrolling, setIsScrolling] = useState(false);
  const [settleTick, setSettleTick] = useState(0);

  // 非滚动期间同步外部翻页 offset，避免渲染期直接调用 setState
  useLayoutEffect(() => {
    if (!scrollingRef.current && settledOffset !== navOffset) {
      setSettledOffset(navOffset);
    }
  }, [navOffset, settledOffset]);

  useEffect(() => () => {
    if (settleTimerRef.current != null) window.clearTimeout(settleTimerRef.current);
  }, []);

  const onTrackScroll = useCallback(() => {
    if (!scrollingRef.current) {
      scrollingRef.current = true;
      setIsScrolling(true);
    }
    onNavScroll();
    // 滚动期间冻结 visibleKeys 防抖动，但若滑入视口的卡片更高则立即放宽轨道高度防底部裁切（收紧仍留待 120ms 滚停结算）
    const el = trackElRef.current;
    const keys = allKeysRef.current;
    const cap = Math.max(1, capacityRef.current);
    if (el && keys.length > cap && el.children.length === keys.length) {
      const liveVis = pickVisibleTrackKeys(el, keys, navOffsetRef.current, cap);
      const visSet = new Set(liveVis);
      let maxCardH = 0;
      for (let i = 0; i < keys.length; i += 1) {
        if (!visSet.has(keys[i])) continue;
        const child = el.children[i] as HTMLElement | undefined;
        if (!child) continue;
        const h = Math.ceil(Math.max(child.offsetHeight, child.getBoundingClientRect().height));
        if (h > maxCardH) maxCardH = h;
      }
      if (maxCardH > 0) {
        const liveH = maxCardH + padTop + padBottom;
        setTrackHeight((prev) => (prev == null ? liveH : Math.max(prev, liveH)));
      }
    }
    if (settleTimerRef.current != null) window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => {
      scrollingRef.current = false;
      setIsScrolling(false);
      setSettledOffset(navOffsetRef.current);
      setSettleTick((n) => n + 1);
    }, settleMs);
  }, [onNavScroll, settleMs, padTop, padBottom]);

  const fallbackVisible = useMemo(() => {
    const cap = Math.max(1, capacity);
    if (allKeys.length <= cap) return [...allKeys];
    const start = Math.max(0, Math.min(settledOffset, Math.max(0, allKeys.length - 1)));
    const end = Math.min(allKeys.length, start + cap);
    const slice = allKeys.slice(start, end);
    return slice.length > 0 ? slice : [...allKeys];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allKeysSig, settledOffset, capacity]);

  const [measuredVisible, setMeasuredVisible] = useState<string[] | null>(null);
  const visibleKeys = useMemo(() => {
    if (!measuredVisible || measuredVisible.length === 0) return fallbackVisible;
    const live = new Set(allKeys);
    const valid = measuredVisible.filter((k) => live.has(k));
    if (valid.length === 0) return fallbackVisible;
    if (allKeys.length <= Math.max(1, capacity)) return [...allKeys];
    return valid;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measuredVisible, fallbackVisible, allKeysSig, capacity]);

  const visibleKeysRef = useRef(visibleKeys);
  visibleKeysRef.current = visibleKeys;

  const [trackHeight, setTrackHeight] = useState<number | undefined>(undefined);

  // 停留位置 / 列表 / 容量变化后，按轨道真实几何刷新当前可见卡片集与轨道高度
  useLayoutEffect(() => {
    const el = trackElRef.current;
    const keys = allKeysRef.current;
    const nextVis = pickVisibleTrackKeys(el, keys, settledOffset, capacityRef.current);
    setMeasuredVisible((prev) => (prev && sameKeys(prev, nextVis) ? prev : nextVis));
    const nextH = measureVisibleTrackHeight(el, keys, nextVis, padTop, padBottom);
    setTrackHeight((prev) => (prev === nextH ? prev : nextH));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackEl, allKeysSig, settledOffset, capacity, settleTick, padTop, padBottom]);

  // 监听子卡自身高度变化（悬停出现 offer 换行 / 框选区间卡展开 / Y 轴重算 / 窗口缩放）；
  // 对容器本身仅响应宽度变化，避免 setTrackHeight 反向触发容器高度 ResizeObserver 形成自激循环。
  useEffect(() => {
    const el = trackEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    lastTrackWidthRef.current = el.clientWidth;
    const remeasure = (entries?: ResizeObserverEntry[]): void => {
      if (entries && entries.length > 0 && entries.every((entry) => entry.target === el)) {
        const w = el.clientWidth;
        if (w === lastTrackWidthRef.current) return;
        lastTrackWidthRef.current = w;
      }
      const keys = allKeysRef.current;
      const curVis = scrollingRef.current
        ? visibleKeysRef.current
        : pickVisibleTrackKeys(el, keys, navOffsetRef.current, capacityRef.current);
      if (!scrollingRef.current) {
        setMeasuredVisible((prev) => (prev && sameKeys(prev, curVis) ? prev : curVis));
      }
      const nextH = measureVisibleTrackHeight(el, keys, curVis, padTop, padBottom);
      setTrackHeight((prev) => (prev === nextH ? prev : nextH));
    };
    const ro = new ResizeObserver((entries) => remeasure(entries));
    ro.observe(el);
    for (let i = 0; i < el.children.length; i += 1) {
      ro.observe(el.children[i]);
    }
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackEl, allKeysSig, padTop, padBottom]);

  return { visibleKeys, trackHeight, isScrolling, onTrackScroll };
}
