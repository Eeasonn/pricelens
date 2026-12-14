// ============================================================
// 摆位图单个品牌小图（2026-12-12 Eason 拍板）：
// · 两种排布模式（通过顶部「列表排布｜精确位置」切换）：
//   1. 列表排布（list，默认）：P2 左侧静默标尺 + 偏紧 C1 纯白双行微卡（7px 间距，零左侧彩条与卡内圆点）。
//   2. 精确位置（exact，A4-2 中置标尺「左右对称羽翼」）：标尺置于每列正中 50%，卡片左右交错紧贴中轴
//      （9px 短距，物理 0 穿线），严格锚定真实价格纵坐标；常态仅平齐项显极淡短刻度，错位斜线静默隐藏。
// · H3 交互（全模式统一，零「已锁定」字样）：
//   - 悬停卡片或标尺圆点：仅轻描该项专属引线/刻度 + 轻浮边框，其余卡片与圆点绝不降暗、不闪现跨列虚线；
//   - 单击卡片或标尺圆点（或聚焦后 Enter/Space）：切换锁定聚焦（浅蓝底 #f4f9ff + 蓝边 + 品牌色引线 +
//     父层 ColumnsView 跨列等高蓝虚线与 Y 轴蓝底价签，其余卡片轻度降透明）；再点 / 点空白 / Esc 解除。
// ============================================================
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react';
import type { CurrencyMode, Granularity, Industry } from '../../dataModel/types';
import type { PlacementMode } from '../../state/filtersTypes';
import { brandColorOf, color, font, motion, radius, space } from '../../theme/tokens';
import { getLocalCurrency } from '../../state/fx';
import { tierBandsOf } from '../../dataModel/aggregate';
import {
  PLACEMENT_BOX_EST_H,
  PLACEMENT_BOX_GAP,
  PLACEMENT_EXACT_BOX_H,
  PLACEMENT_EXACT_GAP,
  layoutPlacement,
  layoutPlacementExact,
  placementBucketLabel,
  placementYOf,
  type PlacementItem,
  type PlacementPanelModel,
} from './columnsModel';

/** 列表排布（偏紧 C1）：左侧真实价格圆点所在列（相对绘图区左缘）与框左缘 */
export const PLACEMENT_DOT_X = 8;
export const PLACEMENT_BOX_LEFT = 24;
/** 精确位置（A4-2 中置标尺）：卡片边缘距 50% 中轴的间隙（px） */
export const PLACEMENT_EXACT_SPINE_GAP = 9;

/** 跨品牌列共享的摆位锁定目标（用于驱动贯穿各列的等高参考虚线与 Y 轴价签） */
export interface PlacementLockTarget {
  panelKey: string;
  itemId: string;
  y: number;
  yLabel: string;
  brand: string;
}

/** 兼容旧导出名 */
export type PlacementHoverTarget = PlacementLockTarget;

/** 框第一行文本（屏读 / aria 同源）：品牌 型号 配置 */
export function placementLineOf(it: Pick<PlacementItem, 'label'>): string {
  return [it.label.brand, it.label.model, it.label.config].filter(Boolean).join(' ');
}

/** A4-2 双轨紧促双币文案：USD 为主币时去掉 3 字母 ISO 冗余前缀（如 SAR 3,799 → 3,799），保留符号币种（如 56 990 ₽） */
function compactAltPriceLabel(currency: CurrencyMode, altYLabel: string): string {
  if (currency === 'usd' && /^[A-Z]{3}\s+/.test(altYLabel)) {
    return altYLabel.replace(/^[A-Z]{3}\s+/, '');
  }
  return altYLabel;
}

/** 小图文字替代：按价格降序「品牌：型号 配置 价格」（仅列已摆位产品） */
export function placementAriaOf(
  panelLabel: string,
  timeLabel: string,
  panel: PlacementPanelModel,
  hidden?: ReadonlySet<string>,
  dualCurrency = false,
): string {
  const visible = panel.items.filter((it) => !(it.seriesKey && hidden?.has(it.seriesKey)));
  const showDual = dualCurrency && getLocalCurrency() !== 'USD';
  const priced = [...visible]
    .sort((a, b) => (b.price ?? 0) - (a.price ?? 0))
    .map((it) => {
      const priceText = showDual && it.altYLabel ? `${it.yLabel} / ${it.altYLabel}` : it.yLabel;
      return `${it.label.brand}：${[it.label.model, it.label.config].filter(Boolean).join(' ')} ${priceText}`;
    });
  return `${panelLabel} 摆位，时点 ${timeLabel}；${priced.join('；') || '无产品'}`;
}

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
  /** 排布模式：list = 列表排布（偏紧 C1）；exact = 精确位置（A4-2 中置标尺左右对称羽翼） */
  mode?: PlacementMode;
  /** 图例悬停的系列：未锁定时其余框降透明（与趋势图图例悬停同语义） */
  hoverKey?: string | null;
  /** 跨列共享的单击锁定目标（父层 ColumnsView 传入；未传时退回本列局部锁定态） */
  activeLock?: PlacementLockTarget | null;
  onToggleLock?: (target: PlacementLockTarget) => void;
  /** 实测框高后本图所需绘图区高（> plotHeight 时由父层统一加高，保持共享轴一致） */
  onNeedHeight?: (key: string, h: number) => void;
  /** 父层清空高度记录后的重报触发签名（避免父层清空与子层上报时序竞态） */
  needSig?: string;
  failed?: boolean;
  priceTypes?: { discounted: boolean; rrp: boolean };
  /** 共享轴域与产业（供档位交替底纹使用） */
  domain?: { min: number; max: number } | null;
  industry?: Industry;
  showTiers?: boolean;
  showRrpDumbbell?: boolean;
  compact?: boolean;
  /** 2026-12-10 摆位图双币模式：同时显示美金与本币 */
  dualCurrency?: boolean;
  /** 2026-12-12 摆位图补全历史价开关状态（仅用于空态提示文案） */
  historyFallback?: boolean;
}) {
  const { panel, plotHeight, plotTop, granularity, currency } = props;
  const mode: PlacementMode = props.mode === 'exact' ? 'exact' : 'list';
  const isExact = mode === 'exact';
  const dualOn = Boolean(props.dualCurrency && getLocalCurrency() !== 'USD');
  const items = useMemo(
    () => panel.items.filter((it) => !(it.seriesKey && props.hiddenKeys.has(it.seriesKey))),
    [panel.items, props.hiddenKeys],
  );
  const panelRootRef = useRef<HTMLDivElement | null>(null);
  const boxRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const [heights, setHeights] = useState<number[]>([]);
  const [plotWidth, setPlotWidth] = useState<number>(0);

  const defaultBoxH = isExact ? PLACEMENT_EXACT_BOX_H : PLACEMENT_BOX_EST_H;
  const sig = `${mode}|${dualOn ? 'dual' : 'single'}|${items.map((it) => `${it.seriesKey ?? it.selKey}:${it.yLabel}:${dualOn ? (it.altYLabel ?? '') : ''}:${it.y ?? ''}`).join('|')}`;
  const stateResetSig = `${mode}|${items.map((it) => `${it.seriesKey ?? it.selKey}:${it.price ?? ''}`).join('|')}|${props.endBucket ?? ''}`;

  // 实测框高与绘图区宽（exact 中置标尺用像素级中心坐标，避免 % 估算偏差）
  useLayoutEffect(() => {
    const read = (): void => {
      const next = items.map((it) => boxRefs.current.get(it.seriesKey ?? it.selKey)?.offsetHeight || defaultBoxH);
      setHeights((prev) => (prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next));
      const rootW = panelRootRef.current?.clientWidth ?? 0;
      setPlotWidth((prev) => (prev === rootW ? prev : rootW));
    };
    read();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(read) : null;
    if (ro) {
      if (panelRootRef.current) ro.observe(panelRootRef.current);
      for (const it of items) {
        const el = boxRefs.current.get(it.seriesKey ?? it.selKey);
        if (el) ro.observe(el);
      }
    }
    return () => ro?.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, defaultBoxH]);

  const hs = items.map((_, i) => heights[i] ?? defaultBoxH);
  const listCenters = useMemo(
    () => (isExact ? [] : layoutPlacement(items.map((it) => ({ y: it.y ?? 0 })), plotHeight, hs, PLACEMENT_BOX_GAP)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isExact, sig, plotHeight, hs.join(',')],
  );
  const exactNodes = useMemo(
    () => (isExact ? layoutPlacementExact(items.map((it) => ({ y: it.y ?? 0 })), plotHeight, hs, PLACEMENT_EXACT_GAP) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isExact, sig, plotHeight, hs.join(',')],
  );

  const need = useMemo(() => {
    if (!isExact) {
      return hs.reduce((a, h) => a + h + PLACEMENT_BOX_GAP, PLACEMENT_BOX_GAP);
    }
    let lane0 = PLACEMENT_EXACT_GAP;
    let lane1 = PLACEMENT_EXACT_GAP;
    for (let i = 0; i < hs.length; i++) {
      const lane = exactNodes[i]?.lane ?? (i % 2);
      if (lane === 0) lane0 += hs[i] + PLACEMENT_EXACT_GAP;
      else lane1 += hs[i] + PLACEMENT_EXACT_GAP;
    }
    return Math.max(lane0, lane1) + 16;
  }, [isExact, hs, exactNodes]);

  const onNeedHeight = props.onNeedHeight;
  const needSig = props.needSig;
  useLayoutEffect(() => {
    onNeedHeight?.(panel.key, need);
  }, [onNeedHeight, panel.key, need, needSig]);

  // H3 交互态：悬停只做本卡轻量预览（不降暗同伴）；单击切换锁定（跨列共享或本列兜底）
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [localLockId, setLocalLockId] = useState<string | null>(null);
  useEffect(() => {
    setHoveredId(null);
    setLocalLockId(null);
  }, [stateResetSig]);

  const controlledLock = props.activeLock !== undefined;
  const hasAnyLock = controlledLock ? props.activeLock != null : localLockId != null;

  const isItemLocked = (itemId: string): boolean => {
    if (controlledLock) {
      return props.activeLock != null && props.activeLock.panelKey === panel.key && props.activeLock.itemId === itemId;
    }
    return localLockId === itemId;
  };

  const isItemPreview = (it: PlacementItem, itemId: string): boolean => {
    if (hasAnyLock) return false;
    if (hoveredId === itemId) return true;
    return props.hoverKey != null && it.seriesKey === props.hoverKey;
  };

  // H3 核心：悬停绝不降暗其余卡；仅在单击锁定态（或图例菜单悬停查找态）轻度降暗非焦点项
  const isItemDimmed = (it: PlacementItem, itemId: string): boolean => {
    if (hasAnyLock) return !isItemLocked(itemId);
    return props.hoverKey != null && it.seriesKey !== props.hoverKey;
  };

  const toggleItemLock = (it: PlacementItem, itemId: string): void => {
    if (props.onToggleLock) {
      props.onToggleLock({
        panelKey: panel.key,
        itemId,
        y: it.y ?? 0,
        yLabel: it.yLabel,
        brand: it.brand,
      });
    } else {
      setLocalLockId((prev) => (prev === itemId ? null : itemId));
    }
  };

  const enterItem = (itemId: string): void => {
    if (hasAnyLock) return;
    setHoveredId(itemId);
  };

  const leaveItem = (itemId: string, related?: EventTarget | null): void => {
    const boxEl = boxRefs.current.get(itemId);
    if (related instanceof Node && boxEl?.contains(related)) return;
    setHoveredId((prev) => (prev === itemId ? null : prev));
  };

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

  // A4-2 中置标尺 X 坐标：实测有宽时精确到像素，jsdom / 首帧前用 50% 兜底
  const exactCenterPx = plotWidth > 0 ? plotWidth / 2 : null;
  const spineX: number | string = isExact ? (exactCenterPx ?? '50%') : PLACEMENT_DOT_X;

  return (
    <div
      ref={panelRootRef}
      data-testid="placement-panel"
      data-placement-mode={mode}
      style={{ position: 'relative' }}
    >
      <div style={{ position: 'relative', height: plotTop + plotHeight + space.sm }}>
        {/* 标尺层（列表模式 = 左侧静默标尺；精确位置 A4-2 = 正中 50% 对称标尺） */}
        <svg
          aria-hidden
          width="100%"
          height={plotHeight}
          style={{ position: 'absolute', left: 0, top: plotTop, overflow: 'visible', pointerEvents: 'none', zIndex: 2 }}
        >
          {tierBandRects.map((tb) => (
            <g key={`tier-${tb.code}`}>
              {tb.odd && <rect x={0} y={tb.top} width="100%" height={tb.height} fill="rgba(0,0,0,0.02)" />}
              <line x1={0} x2="100%" y1={tb.top} y2={tb.top} stroke={color.hairline} strokeDasharray="2 3" strokeWidth={1} />
            </g>
          ))}
          {items.length > 0 && (
            <line
              data-testid="placement-ruler-track"
              data-mode={mode}
              x1={spineX}
              x2={spineX}
              y1={4}
              y2={Math.max(4, plotHeight - 4)}
              stroke="#ededf0"
              strokeWidth={1.5}
              strokeLinecap="round"
            />
          )}
          {items.map((it, i) => {
            const itemId = it.seriesKey ?? it.selKey;
            const y = it.y ?? 0;
            const exactNode = exactNodes[i];
            const cy = isExact ? (exactNode?.cy ?? y) : (listCenters[i] ?? y);
            const lane: 0 | 1 = exactNode?.lane ?? ((i % 2) as 0 | 1);
            const locked = isItemLocked(itemId);
            const preview = isItemPreview(it, itemId);
            const dim = isItemDimmed(it, itemId);
            const stale = it.stale === true;
            const rrpY = props.showRrpDumbbell ? (it.rrpY ?? null) : null;
            const bCol = brandColorOf(it.brand);
            const boxLeft = props.compact ? PLACEMENT_BOX_LEFT - 2 : PLACEMENT_BOX_LEFT;
            const dotR = locked ? 4.6 : preview ? 4.2 : 3.5;

            // A4-2 短针：平齐项（|cy - y| <= 3）常态极淡微显，错位项常态隐身防斜线打结；悬停/锁定清晰点亮
            const isFlatStem = Math.abs(cy - y) <= 3;
            const stemOpacity = locked ? 0.95 : preview ? 0.78 : hasAnyLock ? 0 : isFlatStem ? 0.26 : 0;
            const stemStrokeW = locked ? 2 : preview ? 1.8 : 1.4;
            const stemX2: number | string = exactCenterPx != null
              ? (lane === 0 ? exactCenterPx - PLACEMENT_EXACT_SPINE_GAP : exactCenterPx + PLACEMENT_EXACT_SPINE_GAP)
              : (lane === 0 ? '47.5%' : '52.5%');

            return (
              <g key={itemId} opacity={dim ? 0.24 : 1} style={{ transition: `opacity ${motion.fast}ms ease` }}>
                {rrpY != null && rrpY < y - 2 && (
                  <g data-testid="placement-rrp-dumbbell" opacity={0.55}>
                    <line x1={spineX} x2={spineX} y1={rrpY} y2={y} stroke={color.mute} strokeWidth={1.2} />
                    {typeof spineX === 'number' && (
                      <line x1={spineX - 3} x2={spineX + 3} y1={rrpY} y2={rrpY} stroke={color.mute} strokeWidth={1.2} />
                    )}
                  </g>
                )}
                {isExact ? (
                  stemOpacity > 0 && (
                    <line
                      data-testid={locked || preview ? 'placement-hover-ray' : 'placement-exact-stem'}
                      x1={spineX}
                      x2={stemX2}
                      y1={y}
                      y2={cy}
                      stroke={bCol}
                      strokeWidth={stemStrokeW}
                      strokeDasharray={stale ? '3 2.5' : undefined}
                      opacity={stemOpacity}
                      style={{ transition: `opacity ${motion.fast}ms ease, stroke-width ${motion.fast}ms ease` }}
                    />
                  )
                ) : (
                  (locked || preview) && (
                    <path
                      data-testid="placement-hover-ray"
                      d={`M ${PLACEMENT_DOT_X} ${y} C ${PLACEMENT_DOT_X + 9} ${y}, ${boxLeft - 9} ${cy}, ${boxLeft} ${cy}`}
                      fill="none"
                      stroke={bCol}
                      strokeWidth={locked ? 1.8 : 1.5}
                      strokeDasharray={stale ? '4 3' : undefined}
                      opacity={locked ? 0.94 : 0.56}
                    />
                  )
                )}
                {locked && (
                  <circle cx={spineX} cy={y} r={7.5} fill="rgba(0, 112, 243, 0.18)" />
                )}
                {stale ? (
                  <circle
                    data-testid="placement-dot"
                    cx={spineX}
                    cy={y}
                    r={dotR}
                    fill={color.canvas}
                    stroke={bCol}
                    strokeWidth={1.6}
                  />
                ) : (
                  <circle
                    data-testid="placement-dot"
                    cx={spineX}
                    cy={y}
                    r={dotR}
                    fill={bCol}
                    stroke={color.canvas}
                    strokeWidth={1.5}
                  />
                )}
                {/* 标尺圆点透明热区：悬停仅预览单线，单击直接锁定/解除跨列比价线 */}
                <circle
                  data-testid="placement-dot-hit"
                  cx={spineX}
                  cy={y}
                  r={9}
                  fill="transparent"
                  style={{ pointerEvents: 'auto', cursor: 'pointer' }}
                  onMouseEnter={() => enterItem(itemId)}
                  onMouseLeave={() => leaveItem(itemId)}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleItemLock(it, itemId);
                  }}
                />
              </g>
            );
          })}
        </svg>

        {items.map((it, i) => {
          const exactNode = exactNodes[i];
          const cy = isExact ? (exactNode?.cy ?? it.y ?? 0) : (listCenters[i] ?? it.y ?? 0);
          const lane: 0 | 1 = exactNode?.lane ?? ((i % 2) as 0 | 1);
          const isLeftWing = isExact && lane === 0;
          const h = hs[i];
          const itemId = it.seriesKey ?? it.selKey;
          const locked = isItemLocked(itemId);
          const preview = isItemPreview(it, itemId);
          const isDimmed = isItemDimmed(it, itemId);
          const own = it.isOwn;
          const hasStaleBadge = Boolean(it.stale && it.staleWeek);
          const staleText = hasStaleBadge ? placementBucketLabel(granularity, it.staleWeek!) : '';
          const showItemDual = dualOn && Boolean(it.altYLabel);
          const priceAria = showItemDual ? `${it.yLabel} / ${it.altYLabel}` : it.yLabel;

          // H3 卡片态（零「已锁定」字样）：锁定 = 蓝框浅蓝底；悬停预览 = 轻抬细灰边；常态 = 纯白 1px 细灰
          const cardBg = locked ? '#f4f9ff' : color.canvas;
          const cardBorder = locked ? color.link : preview ? '#c8cdd8' : '#e7e7ec';
          const cardShadow = locked
            ? '0 3px 12px rgba(0, 112, 243, 0.14)'
            : preview
              ? '0 2px 6px rgba(15, 23, 42, 0.055)'
              : '0 1px 2px rgba(15, 23, 42, 0.028)';

          const commonEventProps = {
            tabIndex: 0,
            role: 'button' as const,
            'aria-pressed': locked,
            'data-testid': 'placement-box',
            'data-own': own ? 'true' : undefined,
            'data-locked': locked ? 'true' : undefined,
            'data-active': locked || preview ? 'true' : undefined,
            'data-lane': isExact ? String(lane) : undefined,
            'aria-label': `${placementLineOf(it)}，${priceAria}${hasStaleBadge ? `（按最近有价：${staleText}）` : ''}`,
            onMouseEnter: () => enterItem(itemId),
            onMouseLeave: (ev: MouseEvent<HTMLDivElement>) => leaveItem(itemId, ev.relatedTarget),
            onFocus: () => enterItem(itemId),
            onBlur: (ev: FocusEvent<HTMLDivElement>) => leaveItem(itemId, ev.relatedTarget),
            onClick: (ev: MouseEvent<HTMLDivElement>) => {
              ev.stopPropagation();
              toggleItemLock(it, itemId);
            },
            onKeyDown: (ev: KeyboardEvent<HTMLDivElement>) => {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                ev.stopPropagation();
                toggleItemLock(it, itemId);
              }
            },
          };

          if (isExact) {
            // A4-2 中置标尺「左右对称羽翼」双行紧凑卡：上行完整品名，下行配置 + 统一字体双币
            const primaryExactLabel =
              showItemDual && currency === 'local'
                ? it.yLabel.replace(/^[A-Z]{3}\s+/, '')
                : it.yLabel;
            const exactPriceText = showItemDual
              ? `${primaryExactLabel} / ${compactAltPriceLabel(currency, it.altYLabel!)}`
              : it.yLabel;
            const exactMetaText = it.label.config && hasStaleBadge
              ? `${it.label.config} · ${staleText}`
              : it.label.config || staleText;

            return (
              <div
                key={itemId}
                ref={(el) => {
                  if (el) boxRefs.current.set(itemId, el);
                  else boxRefs.current.delete(itemId);
                }}
                {...commonEventProps}
                style={{
                  position: 'absolute',
                  left: isLeftWing ? 0 : `calc(50% + ${PLACEMENT_EXACT_SPINE_GAP}px)`,
                  right: isLeftWing ? `calc(50% + ${PLACEMENT_EXACT_SPINE_GAP}px)` : 0,
                  top: plotTop + cy - h / 2,
                  minHeight: PLACEMENT_EXACT_BOX_H,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                  gap: 1,
                  padding: '4px 7px',
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                  textAlign: isLeftWing ? 'right' : 'left',
                  background: cardBg,
                  border: `1px solid ${cardBorder}`,
                  borderRadius: radius.card,
                  boxShadow: cardShadow,
                  transition: `opacity ${motion.fast}ms ease, box-shadow ${motion.fast}ms ease, border-color ${motion.fast}ms ease, background-color ${motion.fast}ms ease`,
                  cursor: 'pointer',
                  userSelect: 'none',
                  opacity: isDimmed ? 0.34 : 1,
                  font: 'inherit',
                  zIndex: locked ? 10 : preview ? 7 : 3,
                }}
              >
                <span
                  data-testid="placement-line1"
                  style={{
                    fontFamily: font.family,
                    fontSize: 11.5,
                    lineHeight: '16px',
                    fontWeight: 600,
                    letterSpacing: '-0.01em',
                    color: color.ink,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    display: 'block',
                  }}
                >
                  {it.label.model}
                </span>
                <span
                  style={{
                    display: 'flex',
                    flexDirection: isLeftWing ? 'row-reverse' : 'row',
                    alignItems: 'baseline',
                    justifyContent: exactMetaText ? 'space-between' : 'flex-start',
                    gap: 4,
                    minWidth: 0,
                  }}
                >
                  {exactMetaText ? (
                    <span
                      data-testid="placement-config"
                      className="tnum"
                      style={{
                        fontFamily: font.family,
                        fontSize: 10,
                        lineHeight: '13px',
                        color: color.mute,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        minWidth: 0,
                      }}
                    >
                      {exactMetaText}
                    </span>
                  ) : null}
                  <span
                    data-testid="placement-line2"
                    className="tnum"
                    style={{
                      fontFamily: font.family,
                      fontSize: 10.5,
                      lineHeight: '13px',
                      fontWeight: 600,
                      color: color.ink,
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {exactPriceText}
                  </span>
                </span>
              </div>
            );
          }

          // 列表排布（偏紧 C1）纯白微卡：双币同行 xx / xx（字号差距收窄至 0.5px），历史回填周次单独置于右下
          const hasSecondRow = Boolean(it.label.config) || hasStaleBadge;

          return (
            <div
              key={itemId}
              ref={(el) => {
                if (el) boxRefs.current.set(itemId, el);
                else boxRefs.current.delete(itemId);
              }}
              {...commonEventProps}
              style={{
                position: 'absolute',
                left: props.compact ? PLACEMENT_BOX_LEFT - 2 : PLACEMENT_BOX_LEFT,
                right: props.compact ? 2 : 4,
                top: plotTop + cy - h / 2,
                minHeight: hasSecondRow ? PLACEMENT_BOX_EST_H : 34,
                display: 'flex',
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                columnGap: props.compact ? 6 : 10,
                padding: props.compact ? '4px 8px' : '5px 11px',
                boxSizing: 'border-box',
                textAlign: 'left',
                background: cardBg,
                border: `1px solid ${cardBorder}`,
                borderRadius: radius.card,
                boxShadow: cardShadow,
                transition: `opacity ${motion.fast}ms ease, box-shadow ${motion.fast}ms ease, border-color ${motion.fast}ms ease, background-color ${motion.fast}ms ease`,
                cursor: 'pointer',
                userSelect: 'none',
                opacity: isDimmed ? 0.34 : 1,
                font: 'inherit',
                zIndex: locked ? 10 : preview ? 7 : 3,
              }}
            >
              <span
                data-testid="placement-line1"
                style={{
                  fontFamily: font.family,
                  flex: '1 1 0',
                  minWidth: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  justifyContent: 'center',
                  gap: 2,
                }}
              >
                <span
                  data-testid="placement-model-name"
                  title={it.label.model}
                  style={{
                    fontSize: props.compact ? 11.5 : 12.5,
                    lineHeight: '15px',
                    fontWeight: 600,
                    letterSpacing: '-0.01em',
                    color: color.ink,
                    display: '-webkit-box',
                    WebkitBoxOrient: 'vertical',
                    WebkitLineClamp: 2,
                    overflow: 'hidden',
                    whiteSpace: 'normal',
                    wordBreak: 'break-word',
                    maxWidth: '100%',
                  }}
                >
                  {it.label.model}
                </span>
                {it.label.config ? (
                  <span
                    className="tnum"
                    style={{
                      fontSize: props.compact ? 10 : 11,
                      lineHeight: '14px',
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
                  marginLeft: 'auto',
                  display: 'inline-flex',
                  flexDirection: 'column',
                  alignItems: 'flex-end',
                  justifyContent: 'center',
                  gap: 2,
                  fontSize: props.compact ? 11.5 : 12.5,
                  lineHeight: '16px',
                  fontWeight: 600,
                  color: color.ink,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <span
                  data-testid="placement-price-row"
                  style={{ display: 'inline-flex', alignItems: 'baseline', whiteSpace: 'nowrap' }}
                >
                  <span data-testid="placement-primary-price">{it.yLabel}</span>
                  {showItemDual && (
                    <>
                      <span
                        aria-hidden
                        style={{
                          fontSize: props.compact ? 11 : 11.5,
                          fontWeight: 400,
                          color: color.mute,
                          whiteSpace: 'pre',
                          padding: '0 2px',
                        }}
                      >
                        {' / '}
                      </span>
                      <span
                        data-testid="placement-alt-price"
                        className="tnum"
                        style={{
                          fontSize: props.compact ? 11 : 12,
                          lineHeight: '16px',
                          fontWeight: 500,
                          color: color.body,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {it.altYLabel}
                      </span>
                    </>
                  )}
                </span>
                {hasStaleBadge && (
                  <span
                    data-testid="placement-stale-week"
                    className="tnum"
                    style={{
                      fontSize: props.compact ? 10 : 10.5,
                      lineHeight: '14px',
                      fontWeight: 400,
                      color: color.mute,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {staleText}
                  </span>
                )}
              </span>
            </div>
          );
        })}
        {items.length === 0 && (
          <div style={{ position: 'absolute', left: 0, right: 0, top: plotTop, height: plotHeight, display: 'flex', alignItems: 'center', justifyContent: 'center', color: color.mute, fontSize: 13, textAlign: 'center', padding: space.md }}>
            {props.failed
              ? '数据加载异常，请刷新重试'
              : panel.items.length > 0
                ? '该组已选产品均已隐藏，点击顶部图例恢复'
                : !props.historyFallback && panel.missing.some((m) => m.lastPriced != null)
                  ? '当前时点暂无采集价（可在右上角「设置」开启「补全历史价」）'
                  : !props.historyFallback
                    ? '当前时点暂无采集价'
                    : '该组已选产品在历史时点均无价格'}
          </div>
        )}
      </div>
    </div>
  );
}
