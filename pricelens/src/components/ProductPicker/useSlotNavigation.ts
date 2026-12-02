import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { prefersReducedMotion } from '../../theme/motion';
import { normalizeSlotOffset, slotCapacity } from './slotNavigation';

const SLOT_NAV_EVENT = 'lpl:slot-navigate';
let sharedOffset = 0;
let sourceSeq = 0;

export interface SlotNavigation {
  trackRef: MutableRefObject<HTMLDivElement | null>;
  setTrackRef: (node: HTMLDivElement | null) => void;
  offset: number;
  capacity: number;
  canPrevious: boolean;
  canNext: boolean;
  rangeText: string;
  go: (index: number) => void;
  onScroll: () => void;
}

const slideScrollLeft = (track: HTMLDivElement, slide: HTMLElement): number => {
  const paddingLeft = parseFloat(getComputedStyle(track).paddingLeft) || 0;
  return Math.max(0, slide.offsetLeft - track.offsetLeft - paddingLeft);
};

/** 轨道是否恰好停在「某一张的左缘 = 轨道内容左缘」的位置（滚动途中、手动滚到两张之间 = false）。
 *  停在轨道左下角的控件（分图「轴同步」）据此决定显隐，免得压住卡片内容。 */
export function slotTrackFlush(track: HTMLDivElement): boolean {
  const slides = [...track.children] as HTMLElement[];
  return slides.some((slide) => Math.abs(slideScrollLeft(track, slide) - track.scrollLeft) <= 1);
}

export function useSlotNavigation(count: number, externalRef?: MutableRefObject<HTMLDivElement | null>, options: { sync?: boolean; minSlideWidth?: number; maxCapacity?: number } = {}): SlotNavigation {
  const { sync = true, minSlideWidth, maxCapacity = 3 } = options;
  const ownRef = useRef<HTMLDivElement | null>(null);
  const trackRef = externalRef ?? ownRef;
  const [trackNode, setTrackNode] = useState<HTMLDivElement | null>(null);
  const sourceRef = useRef(`slot-${++sourceSeq}`);
  const [capacity, setCapacity] = useState(() => Math.max(1, Math.min(maxCapacity, count || 1)));
  const offsetRef = useRef(sync ? normalizeSlotOffset(sharedOffset, count, capacity) : 0);
  const [offset, setOffset] = useState(offsetRef.current);
  const remoteAtRef = useRef(0);
  const settleTimerRef = useRef<number | null>(null);
  const updateOffset = useCallback((value: number) => {
    offsetRef.current = value;
    if (sync) sharedOffset = value;
    setOffset(value);
  }, [sync]);
  const scrollTo = useCallback((index: number) => {
    const track = trackRef.current;
    const next = normalizeSlotOffset(index, count, capacity);
    updateOffset(next);
    const slide = track?.children[next] as HTMLElement | undefined;
    if (track && slide) track.scrollTo({ left: slideScrollLeft(track, slide), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [trackRef, count, capacity, updateOffset]);
  useEffect(() => {
    const track = trackNode;
    if (!track) return;
    const measure = (): void => {
      const style = getComputedStyle(track);
      const available = track.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
      const gap = parseFloat(style.columnGap) || 0;
      const next = Math.min(Math.max(1, count), slotCapacity({ availableWidth: available, gap, minSlideWidth, maxCapacity }));
      setCapacity((current) => current === next ? current : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, [trackNode, count, minSlideWidth, maxCapacity]);
  useEffect(() => {
    const next = normalizeSlotOffset(offsetRef.current, count, capacity);
    updateOffset(next);
    scrollTo(next);
  }, [count, capacity, scrollTo, updateOffset]);
  useEffect(() => {
    if (!sync) return;
    const listener = (event: Event): void => {
      const detail = (event as CustomEvent<{ source: string; index: number }>).detail;
      if (detail.source === sourceRef.current) return;
      remoteAtRef.current = Date.now();
      scrollTo(detail.index);
    };
    window.addEventListener(SLOT_NAV_EVENT, listener);
    return () => window.removeEventListener(SLOT_NAV_EVENT, listener);
  }, [scrollTo, sync]);
  useEffect(() => () => {
    if (settleTimerRef.current != null) window.clearTimeout(settleTimerRef.current);
  }, []);
  const go = useCallback((index: number) => {
    const next = normalizeSlotOffset(index, count, capacity);
    scrollTo(next);
    if (sync) window.dispatchEvent(new CustomEvent(SLOT_NAV_EVENT, { detail: { source: sourceRef.current, index: next } }));
  }, [scrollTo, count, capacity, sync]);
  const onScroll = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    const slides = [...track.children] as HTMLElement[];
    let nearest = 0;
    let distance = Infinity;
    slides.forEach((slide, index) => {
      const delta = Math.abs(slideScrollLeft(track, slide) - track.scrollLeft);
      if (delta < distance) { nearest = index; distance = delta; }
    });
    const next = normalizeSlotOffset(nearest, count, capacity);
    updateOffset(next);
    if (!sync || Date.now() - remoteAtRef.current < 220) return;
    if (settleTimerRef.current != null) window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(SLOT_NAV_EVENT, { detail: { source: sourceRef.current, index: next } }));
    }, 140);
  }, [trackRef, count, capacity, updateOffset, sync]);
  const setTrackRef = useCallback((node: HTMLDivElement | null) => {
    trackRef.current = node;
    setTrackNode(node);
  }, [trackRef]);
  const canPrevious = count > 0 && offset > 0;
  const canNext = count > 0 && offset < normalizeSlotOffset(count, count, capacity);
  const start = count ? offset + 1 : 0;
  const end = Math.min(count, offset + capacity);
  return {
    trackRef,
    setTrackRef,
    offset,
    capacity,
    canPrevious,
    canNext,
    rangeText: start === end ? `${start} / ${count}` : `${start}–${end} / ${count}`,
    go,
    onScroll,
  };
}
