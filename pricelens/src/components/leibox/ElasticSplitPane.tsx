// ============================================================
// ElasticSplitPane（借鉴 LeiBox elastic-panel-resize）
// 中缝置入隐形弹性贝塞尔把手（靠近显现，拖动随速微弯，越界带橡皮筋
// 阻尼并回弹），同时支持键盘左右键微调比例；窄屏 <960px 自动上下堆叠。
// ============================================================
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { color } from '../../theme/tokens';
import './leibox.css';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export default function ElasticSplitPane({
  left,
  right,
  initialRatio = 0.42,
  minRatio = 0.28,
  maxRatio = 0.62,
  storageKey,
  ariaLabel = '调整左右分栏宽度',
}: {
  left: ReactNode;
  right: ReactNode;
  initialRatio?: number;
  minRatio?: number;
  maxRatio?: number;
  storageKey?: string;
  ariaLabel?: string;
}) {
  const [ratio, setRatio] = useState<number>(() => {
    if (storageKey) {
      try {
        const saved = Number(localStorage.getItem(storageKey));
        if (Number.isFinite(saved) && saved >= minRatio && saved <= maxRatio) return saved;
      } catch {
        /* 忽略 */
      }
    }
    return initialRatio;
  });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<SVGPathElement | null>(null);
  const bgRef = useRef<SVGPathElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hovered, setHovered] = useState(false);

  const bendRef = useRef({ v: 0, vel: 0, target: 0 });
  const dragRef = useRef<{ id: number; startX: number; startRatio: number; lastX: number; lastT: number; spd: number } | null>(null);
  const rafRef = useRef<number>(0);

  const persist = useCallback(
    (next: number) => {
      if (!storageKey) return;
      try {
        localStorage.setItem(storageKey, next.toFixed(4));
      } catch {
        /* 忽略 */
      }
    },
    [storageKey],
  );

  const paintPath = useCallback(() => {
    const b = bendRef.current.v;
    const len = 36 + Math.min(18, Math.abs(b) * 3.2);
    const d = `M14 ${(60 - len / 2).toFixed(1)} Q${(14 + b * 2).toFixed(1)} 60 14 ${(60 + len / 2).toFixed(1)}`;
    fgRef.current?.setAttribute('d', d);
    bgRef.current?.setAttribute('d', d);
  }, []);

  const wakeBend = useCallback(() => {
    if (rafRef.current) return;
    let last = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const tick = (now: number) => {
      rafRef.current = 0;
      const dt = Math.min(Math.max(0.008, (now - last) / 1000), 0.033);
      last = now;
      const st = bendRef.current;
      for (let i = 0; i < 4; i++) {
        const step = dt / 4;
        st.vel += ((st.target - st.v) * 680 - st.vel * 34) * step;
        st.v += st.vel * step;
      }
      paintPath();
      if (Math.abs(st.target - st.v) > 0.02 || Math.abs(st.vel) > 0.04) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        st.v = st.target;
        st.vel = 0;
        paintPath();
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [paintPath]);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      const box = containerRef.current;
      if (!d || !box || e.pointerId !== d.id) return;
      const w = Math.max(320, box.getBoundingClientRect().width);
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const raw = d.startRatio + (e.clientX - d.startX) / w;
      const bounded = clamp(raw, minRatio, maxRatio);
      const excess = raw - bounded;
      // 越界橡皮筋阻力
      const rubberRatio = bounded + Math.sign(excess) * 0.025 * (1 - Math.exp(-Math.abs(excess) / 0.08));
      d.spd = clamp((e.clientX - d.lastX) / Math.max((now - d.lastT) / 1000, 0.008), -1800, 1800);
      d.lastX = e.clientX;
      d.lastT = now;
      bendRef.current.target = clamp(d.spd / 75, -1, 1) * 4.5;
      wakeBend();
      setRatio(rubberRatio);
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.id) return;
      dragRef.current = null;
      setDragging(false);
      bendRef.current.target = 0;
      wakeBend();
      setRatio((cur) => {
        const snapped = clamp(cur, minRatio, maxRatio);
        persist(snapped);
        return snapped;
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [minRatio, maxRatio, persist, wakeBend]);

  const pct = Math.round(clamp(ratio, minRatio, maxRatio) * 100);

  return (
    <div ref={containerRef} className="lpl-elastic-split" data-testid="elastic-split-pane">
      <div className="lpl-elastic-pane-left" style={{ flex: `0 0 ${(ratio * 100).toFixed(2)}%`, minWidth: 0 }}>
        {left}
      </div>
      <div
        role="separator"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-orientation="vertical"
        aria-valuemin={Math.round(minRatio * 100)}
        aria-valuemax={Math.round(maxRatio * 100)}
        aria-valuenow={pct}
        data-testid="elastic-split-handle"
        className="lpl-elastic-handle"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          dragRef.current = {
            id: e.pointerId,
            startX: e.clientX,
            startRatio: ratio,
            lastX: e.clientX,
            lastT: typeof performance !== 'undefined' ? performance.now() : Date.now(),
            spd: 0,
          };
          setDragging(true);
          try {
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          } catch {
            /* jsdom 等无 pointer capture 时静默 */
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            setRatio((cur) => {
              const next = clamp(cur - 0.03, minRatio, maxRatio);
              persist(next);
              return next;
            });
          } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            setRatio((cur) => {
              const next = clamp(cur + 0.03, minRatio, maxRatio);
              persist(next);
              return next;
            });
          }
        }}
      >
        <svg width="28" height="120" viewBox="0 0 28 120" aria-hidden style={{ overflow: 'visible', pointerEvents: 'none', opacity: dragging || hovered ? 1 : 0.35, transition: 'opacity 160ms ease' }}>
          <path ref={bgRef} d="M14 42 Q14 60 14 78" fill="none" stroke="#ffffff" strokeWidth="6" strokeLinecap="round" />
          <path ref={fgRef} d="M14 42 Q14 60 14 78" fill="none" stroke={dragging ? color.link : color.hairlineStrong} strokeWidth="3" strokeLinecap="round" />
        </svg>
      </div>
      <div className="lpl-elastic-pane-right" style={{ flex: '1 1 0%', minWidth: 0 }}>
        {right}
      </div>
    </div>
  );
}
