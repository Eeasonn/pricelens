// ============================================================
// StackedPlatformPills（借鉴 LeiBox stacked-metadata）
// 解析阻尼弹簧（mass:1, stiffness:175, damping:20）：
// 单平台直接平铺；多平台默认主力置前叠放 +「+N 平台」徽标省宽，
// 悬停/聚焦/点击平滑展开看全，亦支持 flat 全局展开模式。
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Tooltip } from 'antd';
import { color, selectAccentFaint, selectSoft, selectSoftInk } from '../../theme/tokens';
import './leibox.css';

export interface StackedPlatformItem {
  name: string;
  isDefault: boolean;
  modelCount: number;
  tooltip: string;
}

interface SpringState {
  value: number;
  velocity: number;
  target: number;
}

const SPRING_MASS = 1;
const SPRING_K = 175;
const SPRING_D = 20;
const DECAY = SPRING_D / (2 * SPRING_MASS);
const FREQ = Math.sqrt(SPRING_K / SPRING_MASS - DECAY * DECAY);

function advanceSpring(state: SpringState, dt: number): void {
  const offset = state.value - state.target;
  const env = Math.exp(-DECAY * dt);
  const cos = Math.cos(FREQ * dt);
  const sin = Math.sin(FREQ * dt);
  const v = state.velocity;
  state.value = state.target + env * (offset * cos + ((v + DECAY * offset) / FREQ) * sin);
  state.velocity = env * (v * cos - ((DECAY * v + SPRING_K * offset) / FREQ) * sin);
  if (Math.abs(state.value - state.target) < 1e-4 && Math.abs(state.velocity) < 1e-3) {
    state.value = state.target;
    state.velocity = 0;
  }
}

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export default function StackedPlatformPills({
  items,
  flat = false,
  testId,
  activePlatform,
  onSelect,
}: {
  items: StackedPlatformItem[];
  flat?: boolean;
  testId?: string;
  activePlatform?: string;
  onSelect?: (platformName: string) => void;
}) {
  const stackable = items.length > 1 && !flat;
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = !stackable || hovered || pinned;

  const pillRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const moreRef = useRef<HTMLSpanElement | null>(null);
  const widthsRef = useRef<number[]>([]);
  const springRef = useRef<SpringState>({ value: stackable ? 0 : 1, velocity: 0, target: stackable ? 0 : 1 });
  const rafRef = useRef<number>(0);
  const lastRef = useRef<number>(0);

  const draw = useCallback(() => {
    if (!stackable) return;
    const p = springRef.current.value;
    const widths = widthsRef.current;
    const w0 = widths[0] || 78;
    let xExpanded = 0;
    pillRefs.current.forEach((el, i) => {
      if (!el) return;
      const w = widths[i] || 68;
      const xStacked = i === 0 ? 0 : Math.max(0, w0 - w + i * 6);
      const x = xStacked + (xExpanded - xStacked) * p;
      const scale = i === 0 ? 1 : 0.94 + 0.06 * p;
      el.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0) scale(${scale.toFixed(3)})`;
      el.style.opacity = String(i === 0 ? 1 : 0.55 + 0.45 * p);
      xExpanded += w + 5;
    });
    if (moreRef.current) {
      moreRef.current.style.left = `${Math.round(w0 + (items.length - 1) * 6 + 6)}px`;
    }
  }, [items.length, stackable]);

  const measure = useCallback(() => {
    widthsRef.current = pillRefs.current.map((el) => el?.offsetWidth || 72);
    draw();
  }, [draw]);

  useLayoutEffect(() => {
    measure();
  }, [measure, items, flat]);

  useEffect(() => {
    springRef.current.target = open ? 1 : 0;
    if (!stackable || prefersReducedMotion()) {
      springRef.current.value = springRef.current.target;
      springRef.current.velocity = 0;
      draw();
      return;
    }
    if (rafRef.current) return;
    lastRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const tick = (now: number) => {
      rafRef.current = 0;
      const dt = Math.min(Math.max(0, (now - lastRef.current) / 1000), 0.05);
      lastRef.current = now;
      advanceSpring(springRef.current, dt);
      draw();
      if (springRef.current.value !== springRef.current.target || springRef.current.velocity !== 0) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    };
  }, [open, stackable, draw]);

  const minExpandedWidth = stackable && open
    ? Math.max(160, widthsRef.current.reduce((sum, w) => sum + (w || 68) + 5, 0))
    : undefined;

  return (
    <div
      data-testid={testId}
      className="lpl-stacked-pills"
      data-open={open ? 'true' : 'false'}
      data-flat={stackable ? 'false' : 'true'}
      role={stackable ? 'button' : undefined}
      tabIndex={stackable ? 0 : undefined}
      aria-expanded={stackable ? open : undefined}
      style={{ minWidth: minExpandedWidth }}
      onMouseEnter={() => { if (stackable) setHovered(true); }}
      onMouseLeave={() => { if (stackable) setHovered(false); }}
      onFocus={() => { if (stackable) setHovered(true); }}
      onBlur={() => { if (stackable) setHovered(false); }}
      onClick={(e) => {
        if (!stackable) return;
        if (!open) {
          e.stopPropagation();
          setPinned(true);
          return;
        }
        if (!onSelect) {
          e.stopPropagation();
          setPinned((v) => !v);
        }
      }}
      onKeyDown={(e) => {
        if (!stackable) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setPinned((v) => !v);
        }
      }}
    >
      {items.map((pf, i) => {
        const picked = !!activePlatform && activePlatform === pf.name;
        return (
          <Tooltip key={pf.name} title={pf.tooltip}>
            <span
              ref={(el) => { pillRefs.current[i] = el; }}
              className="lpl-stacked-pill"
              data-secondary={i > 0 ? 'true' : 'false'}
              onClick={
                stackable && !open
                  ? (e) => {
                      e.stopPropagation();
                      setPinned(true);
                    }
                  : onSelect && open
                    ? (e) => {
                        e.stopPropagation();
                        onSelect(pf.name);
                      }
                    : undefined
              }
              style={{
                zIndex: items.length - i,
                border: `1px solid ${picked ? color.link : pf.isDefault ? selectAccentFaint : color.hairline}`,
                background: picked ? color.link : pf.isDefault ? selectSoft : color.canvas,
                color: picked ? color.onPrimary : pf.isDefault ? selectSoftInk : color.body,
                fontWeight: picked || pf.isDefault ? 600 : 400,
                cursor: onSelect ? 'pointer' : undefined,
              }}
            >
              <span className="lpl-stacked-pill-txt">
                <span>{pf.name}</span>
                <span className="tnum" style={{ fontSize: 10, opacity: picked ? 0.92 : 0.82 }}>{pf.modelCount}</span>
              </span>
            </span>
          </Tooltip>
        );
      })}
      {stackable && (
        <span ref={moreRef} className="lpl-stacked-more tnum" aria-hidden>
          +{items.length - 1}
        </span>
      )}
    </div>
  );
}
