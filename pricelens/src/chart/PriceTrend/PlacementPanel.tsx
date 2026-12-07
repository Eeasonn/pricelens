// ============================================================
// 摆位图单个品牌小图（2026-12-01 Eason「分列 · 按品牌 · 摆位」）：
// 只画一个时点。每个有价产品一个圆角矩形框（radius.control、hairline 边框、白底、
// 品牌色 3px 左边条；我司产品描边加粗一档），框垂直中心 = 避让后的位置，细引线连到
// 真实价格处的小圆点；框内两行：行1 品牌（mute）+ 型号（ink）+ 配置，行2 价格（tnum）。
// 该时点无价的产品不进轴、不造点，单列在小图底部「该时点无价」，可带「最近有价」灰字。
// 悬停 / 键盘聚焦框 = 悬停卡（与趋势图悬停卡同一卡片语言：白卡 hairline 圆角 L2 投影、
// 卡头时点、RRP / 折后价 / 环比三列）；点击框 = 与趋势图名称药丸相同（隐藏该产品，
// 图例「已隐藏」恢复）。决策见 .impeccable/surfaces/placement-view.md。
// ============================================================
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { EyeInvisibleOutlined, LineChartOutlined } from '@ant-design/icons';
import type { CurrencyMode, Granularity, Industry } from '../../dataModel/types';
import { brandColorOf, color, font, fontSize, formatPrice, motion, radius, selectAccent, selectSoft, selectSoftInk, shadow, space, trackColors } from '../../theme/tokens';
import BrandDot from '../../components/BrandMark';
import { curCodeOf, moneyPlain } from './helpers';
import { tierBandsOf } from '../../dataModel/aggregate';
import {
  PLACEMENT_BOX_EST_H,
  PLACEMENT_BOX_GAP,
  layoutPlacement,
  placementBucketLabel,
  placementDateOf,
  placementYOf,
  type PlacementItem,
  type PlacementPanelModel,
} from './columnsModel';

/** 真实价格小圆点所在列（相对绘图区左缘）与框左缘 */
export const PLACEMENT_DOT_X = 8;
export const PLACEMENT_BOX_LEFT = 24;
const OWN_TINT = '#f3f8ff';

/** 框第一行文本（屏读 / aria 同源）：品牌 型号 配置 */
export function placementLineOf(it: Pick<PlacementItem, 'label'>): string {
  return [it.label.brand, it.label.model, it.label.config].filter(Boolean).join(' ');
}

/** 缺采清单标题（2026-12-02 Eason：「当勾选按最近有价显示时，该时点无价应该变成所有时点无数据了」）：
 *  开关关着 = 该时点没有价格的产品；开着 = 有价的都已按最近有价周摆进图，清单里只剩任何时点
 *  都没有价格的产品。标题与 aria 同源 */
export function placementMissingTitle(lastPricedOn?: boolean): string {
  return lastPricedOn ? '所有时点无数据' : '该时点无价';
}

/** 小图文字替代：按价格降序「品牌：型号 配置 价格」，缺采单列 */
export function placementAriaOf(panelLabel: string, timeLabel: string, panel: PlacementPanelModel, hidden?: ReadonlySet<string>, missingLabel = '该时点无价'): string {
  const visible = panel.items.filter((it) => !(it.seriesKey && hidden?.has(it.seriesKey)));
  const priced = [...visible]
    .sort((a, b) => (b.price ?? 0) - (a.price ?? 0))
    .map((it) => `${it.label.brand}：${[it.label.model, it.label.config].filter(Boolean).join(' ')} ${it.yLabel}`);
  const missing = panel.missing.map((it) => `${it.label.brand}：${[it.label.model, it.label.config].filter(Boolean).join(' ')} ${missingLabel}`);
  return `${panelLabel} 摆位，时点 ${timeLabel}；${[...priced, ...missing].join('；') || '无产品'}`;
}

const fmtSignedPct = (v: number): string => {
  const n = Math.round(Math.abs(v) * 1000) / 10;
  return `${v > 0 ? '+' : v < 0 ? '−' : '±'}${n}%`;
};

export default function PlacementPanel(props: {
  /** 小图名（品牌显示名），用于文字替代 */
  label: string;
  panel: PlacementPanelModel;
  plotHeight: number;
  /** 绘图区顶在小图内的偏移（与共享轴列 panelGridTop 同值，逐像素对齐） */
  plotTop: number;
  endBucket: string | null;
  granularity: Granularity;
  currency: CurrencyMode;
  hiddenKeys: ReadonlySet<string>;
  /** 图例悬停的系列：其余框降透明（与趋势图图例悬停同语义） */
  hoverKey?: string | null;
  onToggleHidden: (seriesKey: string) => void;
  /** 实测框高后本图所需绘图区高（> plotHeight 时由父层统一加高，保持共享轴一致） */
  onNeedHeight?: (key: string, h: number) => void;
  failed?: boolean;
  /** 第六轮 E11「按最近有价显示」：该时点无价的产品按最近有价周价格摆位（空心点 / 虚线）。
   *  开关在工具行时点旁（ColumnsView 一枚按钮管全部小图），本组件只读 */
  lastPricedOn?: boolean;
  priceTypes?: { discounted: boolean; rrp: boolean };
  /** 共享轴域与产业（供档位交替底纹使用） */
  domain?: { min: number; max: number } | null;
  industry?: Industry;
  showTiers?: boolean;
  showRrpDumbbell?: boolean;
  /** 同档竞品判定折算汇率 */
  perUsd?: number;
  /** 跨列对照基准线（悬停或点击固定，同一价格像素穿过所有品牌柱） */
  refBenchmark?: { price: number; seriesKey: string; label: string; pinned: boolean; y: number } | null;
  onHoverRef?: (ref: { price: number; seriesKey: string; label: string } | null) => void;
  /** 传入即启用「点击固定对标基准（替代误触隐藏），隐藏/切趋势收至悬停图标」 */
  onPinBenchmark?: (item: PlacementItem) => void;
  onFocusTrend?: (item: PlacementItem) => void;
  compact?: boolean;
}) {
  const { panel, plotHeight, plotTop, granularity, currency } = props;
  const items = useMemo(
    () => panel.items.filter((it) => !(it.seriesKey && props.hiddenKeys.has(it.seriesKey))),
    [panel.items, props.hiddenKeys],
  );
  const boxRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const [heights, setHeights] = useState<number[]>([]);
  const sig = items.map((it) => `${it.seriesKey ?? it.selKey}:${it.yLabel}:${it.y ?? ''}`).join('|');
  const hoverResetSig = `${items.map((it) => `${it.seriesKey ?? it.selKey}:${it.price ?? ''}`).join('|')}|${props.endBucket ?? ''}`;
  // 实测框高（折行后变高）：jsdom 等无布局环境读到 0 → 回落估高
  useLayoutEffect(() => {
    const read = (): void => {
      const next = items.map((it) => boxRefs.current.get(it.seriesKey ?? it.selKey)?.offsetHeight || PLACEMENT_BOX_EST_H);
      setHeights((prev) => (prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next));
    };
    read();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(read) : null;
    for (const it of items) {
      const el = boxRefs.current.get(it.seriesKey ?? it.selKey);
      if (el && ro) ro.observe(el);
    }
    return () => ro?.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  const hs = items.map((_, i) => heights[i] ?? PLACEMENT_BOX_EST_H);
  const centers = useMemo(
    () => layoutPlacement(items.map((it) => ({ y: it.y ?? 0 })), plotHeight, hs, PLACEMENT_BOX_GAP),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sig, plotHeight, hs.join(',')],
  );
  const need = hs.reduce((a, h) => a + h + PLACEMENT_BOX_GAP, PLACEMENT_BOX_GAP);
  const onNeedHeight = props.onNeedHeight;
  useLayoutEffect(() => {
    onNeedHeight?.(panel.key, need);
  }, [onNeedHeight, panel.key, need]);

  const [hover, setHover] = useState<{ i: number; rect: DOMRect } | null>(null);
  const hoverItem = hover ? items[hover.i] : null;
  useEffect(() => {
    setHover(null);
  }, [hoverResetSig]);
  useEffect(() => {
    if (!hover || typeof window === 'undefined') return;
    const clear = (): void => setHover(null);
    window.addEventListener('scroll', clear, { passive: true, capture: true });
    return () => window.removeEventListener('scroll', clear, { capture: true });
  }, [hover != null]);
  // 悬停卡高度量出来做纵向钳制（2026-12-04 审计 B-30）：框靠近视口底部时卡片会被裁掉——
  // 下方放不下就翻到框的上方，两边都放不下就贴着视口边（趋势图浮卡同一做法）
  const tipRef = useRef<HTMLDivElement | null>(null);
  const [tipH, setTipH] = useState(0);
  useLayoutEffect(() => {
    const h = tipRef.current?.offsetHeight ?? 0;
    if (h !== tipH) setTipH(h);
  }, [tipH, hoverItem]);
  const tipTop = (() => {
    if (!hover) return 0;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 9999;
    if (hover.rect.top + tipH > vh - 8 && hover.rect.bottom - tipH >= 8) return hover.rect.bottom - tipH;
    return Math.max(8, Math.min(hover.rect.top, vh - 8 - tipH));
  })();
  const timeTag = props.endBucket ? placementBucketLabel(granularity, props.endBucket) : '—';
  const timeDate = props.endBucket ? placementDateOf(granularity, props.endBucket) : null;
  const cur = curCodeOf(currency);
  const changeLabel = granularity === 'week' ? '周环比' : granularity === 'month' ? '月环比' : '季环比';

  const textBase: CSSProperties = { fontFamily: font.family, whiteSpace: 'normal', overflowWrap: 'anywhere' };
  const tierBandRects = useMemo(() => {
    if (!props.showTiers || currency !== 'usd' || !props.domain || !props.industry) return [];
    const dom = props.domain;
    const bands = tierBandsOf(props.industry);
    const out: Array<{ code: string; top: number; height: number; odd: boolean }> = [];
    bands.forEach((b, idx) => {
      const hiVal = b.max == null ? dom.max : Math.min(b.max, dom.max);
      const loVal = Math.max(b.min, dom.min);
      if (hiVal <= loVal) return;
      const topY = Math.max(0, placementYOf(dom, plotHeight, hiVal));
      const botY = Math.min(plotHeight, placementYOf(dom, plotHeight, loVal));
      if (botY > topY + 2) out.push({ code: b.code, top: topY, height: botY - topY, odd: idx % 2 === 1 });
    });
    return out;
  }, [props.showTiers, currency, props.domain, props.industry, plotHeight]);
  const refBench = props.refBenchmark ?? null;
  const perUsd = props.perUsd && props.perUsd > 0 ? props.perUsd : 1;

  return (
    <div data-testid="placement-panel" style={{ position: 'relative' }}>
      <div style={{ position: 'relative', height: plotTop + plotHeight + space.sm }}>
        {/* 引线 + 真实价格小圆点 + 档位背景 + 跨列对齐虚线 + 双时点幽灵点与移动箭头 + RRP 哑铃线 */}
        <svg
          aria-hidden
          width="100%"
          height={plotHeight}
          style={{ position: 'absolute', left: 0, top: plotTop, overflow: 'visible', pointerEvents: 'none' }}
        >
          {tierBandRects.map((tb) => (
            <g key={`tier-${tb.code}`}>
              {tb.odd && <rect x={0} y={tb.top} width="100%" height={tb.height} fill="rgba(0,0,0,0.02)" />}
              <line x1={0} x2="100%" y1={tb.top} y2={tb.top} stroke={color.hairline} strokeDasharray="2 3" strokeWidth={1} />
            </g>
          ))}
          {refBench && (
            <line
              data-testid="placement-ref-line"
              x1={0}
              x2="100%"
              y1={refBench.y}
              y2={refBench.y}
              stroke={refBench.pinned ? color.ink : selectAccent}
              strokeWidth={1}
              strokeDasharray="4 3"
              opacity={refBench.pinned ? 0.72 : 0.6}
            />
          )}
          {items.map((it, i) => {
            const y = it.y ?? 0;
            const cy = centers[i] ?? y;
            const dim = (props.hoverKey != null && it.seriesKey !== props.hoverKey)
              || (refBench?.pinned && it.seriesKey !== refBench.seriesKey
                && it.price != null
                && Math.abs(it.price - refBench.price) / Math.max(1, refBench.price) > 0.05
                && Math.abs(it.price - refBench.price) > 50 * perUsd);
            const stale = it.stale === true;
            const cmpY = it.compareY ?? null;
            const rrpY = props.showRrpDumbbell ? (it.rrpY ?? null) : null;
            const bCol = brandColorOf(it.brand);
            return (
              <g key={`${it.seriesKey ?? it.selKey}`} opacity={dim ? 0.35 : 1}>
                {rrpY != null && rrpY < y - 2 && (
                  <g data-testid="placement-rrp-dumbbell" opacity={0.55}>
                    <line x1={PLACEMENT_DOT_X} x2={PLACEMENT_DOT_X} y1={rrpY} y2={y} stroke={color.mute} strokeWidth={1.2} />
                    <line x1={PLACEMENT_DOT_X - 3} x2={PLACEMENT_DOT_X + 3} y1={rrpY} y2={rrpY} stroke={color.mute} strokeWidth={1.2} />
                  </g>
                )}
                {cmpY != null && (
                  <g data-testid="placement-ghost-shift">
                    <line
                      x1={PLACEMENT_DOT_X}
                      x2={PLACEMENT_DOT_X}
                      y1={cmpY}
                      y2={y}
                      stroke={bCol}
                      strokeWidth={1.2}
                      strokeDasharray="2 2"
                      opacity={0.75}
                    />
                    {Math.abs(y - cmpY) >= 6 && (
                      <path
                        d={
                          y < cmpY
                            ? `M ${PLACEMENT_DOT_X - 2.5} ${y + 5} L ${PLACEMENT_DOT_X} ${y + 1.5} L ${PLACEMENT_DOT_X + 2.5} ${y + 5}`
                            : `M ${PLACEMENT_DOT_X - 2.5} ${y - 5} L ${PLACEMENT_DOT_X} ${y - 1.5} L ${PLACEMENT_DOT_X + 2.5} ${y - 5}`
                        }
                        fill="none"
                        stroke={bCol}
                        strokeWidth={1.2}
                      />
                    )}
                    <circle cx={PLACEMENT_DOT_X} cy={cmpY} r={3.5} fill={color.canvas} stroke={bCol} strokeWidth={1.4} opacity={0.75} />
                  </g>
                )}
                <path
                  d={`M ${PLACEMENT_DOT_X} ${y} C ${PLACEMENT_DOT_X + 10} ${y}, ${PLACEMENT_BOX_LEFT - 10} ${cy}, ${PLACEMENT_BOX_LEFT} ${cy}`}
                  fill="none"
                  stroke={color.hairlineStrong}
                  strokeWidth={1}
                  strokeDasharray={stale ? '4 3' : undefined}
                />
                {stale ? (
                  <circle cx={PLACEMENT_DOT_X} cy={y} r={3.5} fill={color.canvas} stroke={bCol} strokeWidth={1.5} />
                ) : (
                  <circle cx={PLACEMENT_DOT_X} cy={y} r={3} fill={bCol} />
                )}
              </g>
            );
          })}
        </svg>
        {items.map((it, i) => {
          const cy = centers[i] ?? it.y ?? 0;
          const h = hs[i];
          const itemId = it.seriesKey ?? it.selKey;
          const isPinnedCard = Boolean(refBench?.pinned && it.seriesKey != null && it.seriesKey === refBench.seriesKey);
          const sameBandPeer = Boolean(
            refBench && it.seriesKey !== refBench.seriesKey && it.price != null && (
              Math.abs(it.price - refBench.price) / Math.max(1, refBench.price) <= 0.05 ||
              Math.abs(it.price - refBench.price) <= 50 * perUsd
            ),
          );
          const dimByLegend = props.hoverKey != null && it.seriesKey !== props.hoverKey;
          const dimByPin = Boolean(refBench?.pinned && !isPinnedCard && !sameBandPeer);
          const dim = dimByLegend || dimByPin;
          const own = it.isOwn;
          const isHovered = hover?.i === i;
          const peerPctDiff = sameBandPeer && refBench && it.price != null && refBench.price > 0
            ? (it.price - refBench.price) / refBench.price
            : null;
          const peerAbsDiff = sameBandPeer && refBench && it.price != null ? it.price - refBench.price : null;
          const peerBadgeText = peerPctDiff == null
            ? ''
            : Math.abs(peerAbsDiff ?? 0) < 1
              ? '同价'
              : `${peerPctDiff > 0 ? '+' : '−'}${Math.round(Math.abs(peerPctDiff) * 100)}%`;
          const shiftPct = it.compareDeltaPct ?? null;
          const hasShift = shiftPct != null && Math.abs(shiftPct) >= 0.005;
          const pinMode = props.onPinBenchmark != null;
          const borderSide = isPinnedCard
            ? `2px solid ${color.ink}`
            : sameBandPeer
              ? `1px solid ${selectAccent}`
              : isHovered
                ? `1px solid ${color.hairlineStrong}`
                : own
                  ? `1px solid ${trackColors.fillStrong}`
                  : `1px solid ${color.hairline}`;
          const hasMetaBadges = Boolean((sameBandPeer && peerBadgeText) || (hasShift && shiftPct != null) || (it.stale && it.staleWeek));
          return (
            <button
              key={itemId}
              ref={(el) => { boxRefs.current.set(itemId, el); }}
              type="button"
              data-testid="placement-box"
              data-own={own ? 'true' : undefined}
              data-pinned={isPinnedCard ? 'true' : undefined}
              data-same-band={sameBandPeer ? 'true' : undefined}
              aria-label={
                pinMode
                  ? `${placementLineOf(it)}，${it.yLabel}；点击固定或取消对标基准`
                  : `${placementLineOf(it)}，${it.yLabel}${it.stale && it.staleWeek ? `（按最近有价：${placementBucketLabel(granularity, it.staleWeek)}）` : ''}；点击隐藏该产品`
              }
              title={pinMode ? (isPinnedCard ? '点击取消固定对标基准' : '点击设为跨列对标基准') : '点击隐藏该产品'}
              onClick={() => {
                if (props.onPinBenchmark) {
                  props.onPinBenchmark(it);
                } else if (it.seriesKey) {
                  props.onToggleHidden(it.seriesKey);
                }
                setHover(null);
              }}
              onMouseEnter={(e) => {
                setHover({ i, rect: e.currentTarget.getBoundingClientRect() });
                if (props.onHoverRef && it.price != null && it.seriesKey) {
                  props.onHoverRef({ price: it.price, seriesKey: it.seriesKey, label: placementLineOf(it) });
                }
              }}
              onMouseLeave={() => {
                setHover(null);
                props.onHoverRef?.(null);
              }}
              onFocus={(e) => setHover({ i, rect: e.currentTarget.getBoundingClientRect() })}
              onBlur={() => setHover(null)}
              style={{
                position: 'absolute',
                left: props.compact ? PLACEMENT_BOX_LEFT - 2 : PLACEMENT_BOX_LEFT,
                right: props.compact ? 2 : 4,
                top: plotTop + cy - h / 2,
                display: 'flex',
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: props.compact ? 6 : 8,
                padding: props.compact ? '4px 6px 4px 7px' : '5px 8px 5px 9px',
                boxSizing: 'border-box',
                textAlign: 'left',
                background: sameBandPeer ? selectSoft : own ? OWN_TINT : color.canvas,
                borderTop: borderSide,
                borderRight: borderSide,
                borderBottom: borderSide,
                borderLeft: `3px solid ${brandColorOf(it.brand)}`,
                borderRadius: radius.control,
                boxShadow: isHovered || isPinnedCard ? shadow.l2 : undefined,
                transition: `box-shadow ${motion.fast}ms ease, border-color ${motion.fast}ms ease, background-color ${motion.fast}ms ease`,
                cursor: 'pointer',
                opacity: dim ? (dimByLegend ? 0.3 : 0.55) : 1,
                font: 'inherit',
                zIndex: isHovered || isPinnedCard ? 4 : 2,
              }}
            >
              {pinMode && (isHovered || isPinnedCard) && (
                <span
                  style={{
                    position: 'absolute',
                    top: -11,
                    right: 6,
                    zIndex: 6,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 2,
                    padding: '1px 3px',
                    height: 20,
                    background: color.canvas,
                    border: `1px solid ${color.hairline}`,
                    borderRadius: radius.control,
                    boxShadow: shadow.l2,
                  }}
                >
                  {props.onFocusTrend && it.seriesKey && (
                    <span
                      role="button"
                      tabIndex={-1}
                      className="lpl-placement-act-btn"
                      data-testid="placement-focus-trend"
                      title="切品牌趋势视图"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        props.onFocusTrend?.(it);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 10,
                        color: selectSoftInk,
                        background: 'transparent',
                        border: 'none',
                        borderRadius: 4,
                        width: 18,
                        height: 16,
                      }}
                    >
                      <LineChartOutlined style={{ fontSize: 10 }} />
                    </span>
                  )}
                  {props.onFocusTrend && it.seriesKey && (
                    <span aria-hidden style={{ width: 1, height: 10, background: color.hairline }} />
                  )}
                  {it.seriesKey && (
                    <span
                      role="button"
                      tabIndex={-1}
                      className="lpl-placement-act-btn"
                      data-testid="placement-hide-btn"
                      title="隐藏该产品"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        if (it.seriesKey) props.onToggleHidden(it.seriesKey);
                        setHover(null);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 18,
                        height: 16,
                        color: color.mute,
                        background: 'transparent',
                        border: 'none',
                        borderRadius: 4,
                      }}
                    >
                      <EyeInvisibleOutlined style={{ fontSize: 10 }} />
                    </span>
                  )}
                </span>
              )}
              <span
                data-testid="placement-line1"
                style={{
                  fontFamily: font.family,
                  flex: '1 1 0',
                  minWidth: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  gap: 1,
                  lineHeight: '15px',
                }}
              >
                <span
                  style={{
                    fontSize: props.compact ? 11 : fontSize.caption,
                    lineHeight: '15px',
                    fontWeight: 600,
                    color: color.ink,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    maxWidth: '100%',
                  }}
                >
                  {it.label.model}
                </span>
                {it.label.config ? (
                  <span
                    style={{
                      fontSize: props.compact ? 10 : 11,
                      lineHeight: '13px',
                      color: color.mute,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      maxWidth: '100%',
                    }}
                  >
                    {` ${it.label.config}`}
                  </span>
                ) : null}
              </span>
              <span
                data-testid="placement-line2"
                className="tnum"
                style={{
                  fontFamily: font.family,
                  flexShrink: 0,
                  display: 'inline-flex',
                  flexDirection: 'column',
                  alignItems: 'flex-end',
                  gap: 2,
                  fontSize: props.compact ? 12 : 13,
                  lineHeight: '16px',
                  fontWeight: 600,
                  color: color.ink,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <span style={{ whiteSpace: 'nowrap' }}>{it.yLabel}</span>
                {hasMetaBadges && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: 3, flexWrap: 'wrap' }}>
                    {sameBandPeer && peerBadgeText && (
                      <span
                        data-testid="placement-peer-delta"
                        className="tnum"
                        title={peerAbsDiff != null ? `与基准价差 ${peerAbsDiff >= 0 ? '+' : '−'}${formatPrice(Math.round(Math.abs(peerAbsDiff)), currency)}` : undefined}
                        style={{
                          fontSize: 10,
                          lineHeight: '14px',
                          fontWeight: 600,
                          padding: '0 4px',
                          borderRadius: 4,
                          background: color.canvas,
                          color: selectSoftInk,
                          border: `1px solid ${selectAccent}`,
                        }}
                      >
                        {peerBadgeText}
                      </span>
                    )}
                    {hasShift && shiftPct != null && (
                      <span
                        data-testid="placement-shift-badge"
                        className="tnum"
                        title={it.comparePrice != null ? `对比期 ${formatPrice(Math.round(it.comparePrice), currency)} → ${it.yLabel}` : undefined}
                        style={{
                          fontSize: 10,
                          lineHeight: '14px',
                          fontWeight: 600,
                          padding: '0 4px',
                          borderRadius: 4,
                          background: shiftPct < 0 ? color.warningSoft : selectSoft,
                          color: shiftPct < 0 ? color.attentionInk : selectSoftInk,
                        }}
                      >
                        {fmtSignedPct(shiftPct)}
                      </span>
                    )}
                    {/* 按最近有价摆位：旁注周次，说明这个价取自哪一周（空心点 / 虚线同义） */}
                    {it.stale && it.staleWeek ? (
                      <span className="tnum" style={{ fontSize: 10, lineHeight: '14px', fontWeight: 400, color: color.mute, whiteSpace: 'nowrap' }}>
                        {placementBucketLabel(granularity, it.staleWeek)}
                      </span>
                    ) : null}
                  </span>
                )}
              </span>
            </button>
          );
        })}
        {items.length === 0 && (
          <div style={{ position: 'absolute', left: 0, right: 0, top: plotTop, height: plotHeight, display: 'flex', alignItems: 'center', justifyContent: 'center', color: color.mute, fontSize: 13, textAlign: 'center', padding: space.md }}>
            {props.failed
              ? '数据加载异常，请刷新重试'
              : panel.items.length > 0
                ? '该组已选产品均已隐藏，点击顶部图例恢复'
                : props.lastPricedOn
                  ? '该组已选产品在所有时点均无价格'
                  : '该组已选产品在该时点均无价格'}
          </div>
        )}
      </div>
      {/* 该时点无价：单列在小图底部，不进轴、不造点。「按最近有价显示」的开关在工具行时点旁
          （2026-12-02 Eason：从每张小图底部挪到上面、一个按钮管全部）；开启后有价的缺采产品摆到图上、
          从本清单退出，清单里只剩任何时点都没有价格的产品——标题随之写成「所有时点无数据」
          （2026-12-02 Eason），与 aria 同源（placementMissingTitle） */}
      {panel.missing.length > 0 && (
        <div data-testid="placement-missing" style={{ borderTop: `1px solid ${color.hairline}`, margin: `0 4px`, padding: `${space.sm - 2}px 0 ${space.sm}px`, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span data-testid="placement-missing-title" style={{ fontSize: fontSize.caption, lineHeight: '16px', fontWeight: 600, color: color.body }}>{placementMissingTitle(props.lastPricedOn)}</span>
          {panel.missing.map((it) => (
            <div key={`${it.seriesKey ?? it.selKey}`} style={{ ...textBase, fontSize: fontSize.caption, lineHeight: '16px' }}>
              <span style={{ color: color.body }}>{[it.label.model, it.label.config].filter(Boolean).join(' ')}</span>
              {it.lastPriced && (
                <span style={{ color: color.mute }}>
                  {' · 最近有价 '}
                  <span className="tnum">{placementBucketLabel(granularity, it.lastPriced.bucketId)}</span>
                  {' · '}
                  <span className="tnum" style={{ fontFamily: font.family }}>{formatPrice(Math.round(it.lastPriced.price), currency)}</span>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {/* 悬停卡：与趋势图浮卡同一卡片语言（第六轮：卡头时点在左、币种缩写右上角；表头不带括号币种；
          RRP / 折后价 / 环比 三列数值与表头一律居右、列间细竖线；环比只用文字色不带底色；字号 12 / 表头 11；
          产品名折行不截断）。portal + fixed，不被横滑容器裁剪 */}
      {hoverItem && hover && typeof document !== 'undefined' && createPortal(
        <div
          ref={tipRef}
          role="tooltip"
          data-testid="placement-tip"
          style={{
            position: 'fixed',
            left: (() => {
              const winW = typeof window !== 'undefined' ? window.innerWidth : 9999;
              if (hover.rect.right + 8 + 340 <= winW - 8) return hover.rect.right + 8;
              return Math.max(8, hover.rect.left - 348);
            })(),
            top: tipTop,
            zIndex: 46,
            pointerEvents: 'none',
            width: typeof window !== 'undefined' ? Math.min(340, Math.max(220, window.innerWidth - 16)) : 340,
            boxSizing: 'border-box',
            background: color.canvas,
            border: `1px solid ${color.hairline}`,
            borderRadius: radius.card,
            boxShadow: shadow.l2,
            padding: '6px 10px 7px',
            fontFamily: font.family,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, fontWeight: 600, color: color.ink, marginBottom: 3 }}>
            <span>{timeTag}{timeDate && granularity === 'week' ? ` · ${timeDate}` : ''}</span>
            <span className="tnum" style={{ fontWeight: 400, color: color.mute }}>{cur}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, lineHeight: '14px', fontWeight: 600, color: color.ink }}>
            <span style={{ width: 8, flexShrink: 0 }} />
            <span style={{ flex: '1 1 0', minWidth: 0 }}>产品</span>
            <span className="tnum" style={{ width: 56, textAlign: 'right' }}>RRP</span>
            {(!props.priceTypes || props.priceTypes.discounted) && (
              <>
                <span aria-hidden style={{ width: 1, height: 14, background: color.hairlineStrong, flexShrink: 0 }} />
                <span style={{ width: 64, textAlign: 'right' }}>折后价</span>
              </>
            )}
            <span aria-hidden style={{ width: 1, height: 14, background: color.hairlineStrong, flexShrink: 0 }} />
            <span style={{ width: 56, textAlign: 'right' }}>{changeLabel}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, lineHeight: '18px' }}>
            <BrandDot brand={hoverItem.brand} />
            {/* 第六轮 E11：摆位卡不显示品牌词（色点承担品牌识别）；stale 行带周次；名字放不下换行 */}
            <span style={{ flex: '1 1 0', minWidth: 0, color: color.body, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
              {[hoverItem.label.model, hoverItem.label.config].filter(Boolean).join(' ')}
              {hoverItem.stale && hoverItem.staleWeek ? (
                <span className="tnum" style={{ marginLeft: 6, fontSize: 11, color: color.mute }}>
                  {placementBucketLabel(granularity, hoverItem.staleWeek)}
                </span>
              ) : null}
            </span>
            <span className="tnum" style={{ width: 56, textAlign: 'right', color: hoverItem.rrp != null ? color.body : color.mute }}>
              {hoverItem.rrp != null ? moneyPlain(Math.round(hoverItem.rrp), currency) : '—'}
            </span>
            {(!props.priceTypes || props.priceTypes.discounted) && (
              <>
                <span aria-hidden style={{ width: 1, height: 18, background: color.hairlineStrong, flexShrink: 0 }} />
                <span className="tnum" style={{ width: 64, textAlign: 'right', fontWeight: 600, color: hoverItem.price != null ? color.ink : color.mute }}>
                  {hoverItem.price != null ? moneyPlain(Math.round(hoverItem.price), currency) : '—'}
                </span>
              </>
            )}
            <span aria-hidden style={{ width: 1, height: 18, background: color.hairlineStrong, flexShrink: 0 }} />
            <span
              className="tnum"
              style={{ width: 56, textAlign: 'right', fontWeight: 600, color: hoverItem.change == null ? color.mute : hoverItem.change > 0.005 ? color.link : hoverItem.change < -0.005 ? color.attentionInk : color.body }}
            >
              {hoverItem.change != null ? fmtSignedPct(hoverItem.change) : '—'}
            </span>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

