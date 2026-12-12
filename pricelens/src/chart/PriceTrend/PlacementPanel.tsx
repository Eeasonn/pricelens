// ============================================================
// 摆位图单个品牌小图（2026-12-12 Eason 拍板 P2 静默标尺 + 偏紧 C1 纯白微卡）：
// 只画一个时点。
// · 左侧静默价位标尺：1.5px 极淡竖轨 + 真实价格处品牌色圆点（缺采补齐时为空心圆环）；
//   常态不画任何灰色贝塞尔引线，彻底消灭高密度下的盘丝洞乱线。
// · 悬停任意卡片或标尺圆点（或图例悬停）：仅点亮该产品专属品牌色引线，其余卡与圆点轻度降透明；
//   同时由父层 ColumnsView 画出贯穿全部品牌列的蓝色等高参考虚线与 Y 轴蓝底价签。
// · 卡片样式（偏紧 C1，间距 7px）：彻底移除左侧彩条与卡内圆点，采用统一 1px 细灰圆角纯白卡
//   （8px 圆角 + 极轻投影），左列「完整型号 + 柔灰配置」、右列「主价 + 副币/历史周次」垂直对齐，
//   双币模式下彻底告别型号截断。卡片只读，悬停不弹遮挡邻列的浮窗。
// ============================================================
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CurrencyMode, Granularity, Industry } from '../../dataModel/types';
import { brandColorOf, color, font, motion, radius, space } from '../../theme/tokens';
import { getLocalCurrency } from '../../state/fx';
import { tierBandsOf } from '../../dataModel/aggregate';
import {
  PLACEMENT_BOX_EST_H,
  PLACEMENT_BOX_GAP,
  layoutPlacement,
  placementBucketLabel,
  placementYOf,
  type PlacementItem,
  type PlacementPanelModel,
} from './columnsModel';

/** 真实价格小圆点所在列（相对绘图区左缘）与框左缘 */
export const PLACEMENT_DOT_X = 8;
export const PLACEMENT_BOX_LEFT = 24;

/** 跨品牌列共享的摆位悬停目标（用于驱动贯穿各列的等高参考虚线与 Y 轴价签） */
export interface PlacementHoverTarget {
  panelKey: string;
  itemId: string;
  y: number;
  yLabel: string;
  brand: string;
}

/** 框第一行文本（屏读 / aria 同源）：品牌 型号 配置 */
export function placementLineOf(it: Pick<PlacementItem, 'label'>): string {
  return [it.label.brand, it.label.model, it.label.config].filter(Boolean).join(' ');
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
  /** 图例悬停的系列：其余框降透明（与趋势图图例悬停同语义） */
  hoverKey?: string | null;
  /** 跨列共享的摆位悬停目标（父层 ColumnsView 传入；未传时退回本列局部悬停态） */
  activeHover?: PlacementHoverTarget | null;
  onHoverItem?: (target: PlacementHoverTarget | null) => void;
  /** 与共享 Y 轴刻度逐像素对齐的水平淡灰参考线 y 坐标（相对绘图区顶） */
  tickYs?: readonly number[];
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
  const dualOn = Boolean(props.dualCurrency && getLocalCurrency() !== 'USD');
  const items = useMemo(
    () => panel.items.filter((it) => !(it.seriesKey && props.hiddenKeys.has(it.seriesKey))),
    [panel.items, props.hiddenKeys],
  );
  const boxRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const [heights, setHeights] = useState<number[]>([]);
  const sig = `${dualOn ? 'dual' : 'single'}|${items.map((it) => `${it.seriesKey ?? it.selKey}:${it.yLabel}:${dualOn ? (it.altYLabel ?? '') : ''}:${it.y ?? ''}`).join('|')}`;
  const hoverResetSig = `${items.map((it) => `${it.seriesKey ?? it.selKey}:${it.price ?? ''}`).join('|')}|${props.endBucket ?? ''}`;

  // 实测框高（折行或单/双行高度差异）：jsdom 等无布局环境读到 0 → 回落估高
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
  const needSig = props.needSig;
  useLayoutEffect(() => {
    onNeedHeight?.(panel.key, need);
  }, [onNeedHeight, panel.key, need, needSig]);

  const [localHoverId, setLocalHoverId] = useState<string | null>(null);
  const onHoverItem = props.onHoverItem;
  useEffect(() => {
    setLocalHoverId(null);
  }, [hoverResetSig]);

  const controlledHover = props.activeHover !== undefined;
  const anyItemHover = controlledHover ? props.activeHover != null : localHoverId != null;

  const isItemActive = (it: PlacementItem, itemId: string): boolean => {
    if (controlledHover) {
      if (props.activeHover) {
        return props.activeHover.panelKey === panel.key && props.activeHover.itemId === itemId;
      }
    } else if (localHoverId != null) {
      return localHoverId === itemId;
    }
    return props.hoverKey != null && it.seriesKey === props.hoverKey;
  };

  const isItemDimmed = (it: PlacementItem, itemId: string): boolean => {
    if (anyItemHover) return !isItemActive(it, itemId);
    return props.hoverKey != null && it.seriesKey !== props.hoverKey;
  };

  const enterItem = (it: PlacementItem, itemId: string): void => {
    if (onHoverItem) {
      onHoverItem({
        panelKey: panel.key,
        itemId,
        y: it.y ?? 0,
        yLabel: it.yLabel,
        brand: it.brand,
      });
    } else {
      setLocalHoverId(itemId);
    }
  };

  const leaveItem = (itemId: string, related?: EventTarget | null): void => {
    const boxEl = boxRefs.current.get(itemId);
    if (related instanceof Node && boxEl?.contains(related)) return;
    if (onHoverItem) {
      onHoverItem(null);
    } else {
      setLocalHoverId((prev) => (prev === itemId ? null : prev));
    }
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

  return (
    <div data-testid="placement-panel" style={{ position: 'relative' }}>
      <div style={{ position: 'relative', height: plotTop + plotHeight + space.sm }}>
        {/* P2 静默标尺（竖轨 + 真实价格色点 + 悬停专属单线 + 水平刻度参考线 + 档位底纹 + RRP 哑铃线） */}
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
          {props.tickYs?.map((ty, idx) => (
            <line
              key={`tick-grid-${idx}`}
              x1={0}
              x2="100%"
              y1={ty}
              y2={ty}
              stroke="#f4f4f6"
              strokeWidth={1}
            />
          ))}
          {items.length > 0 && (
            <line
              data-testid="placement-ruler-track"
              x1={PLACEMENT_DOT_X}
              x2={PLACEMENT_DOT_X}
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
            const cy = centers[i] ?? y;
            const active = isItemActive(it, itemId);
            const dim = isItemDimmed(it, itemId);
            const stale = it.stale === true;
            const rrpY = props.showRrpDumbbell ? (it.rrpY ?? null) : null;
            const bCol = brandColorOf(it.brand);
            const boxLeft = props.compact ? PLACEMENT_BOX_LEFT - 2 : PLACEMENT_BOX_LEFT;
            return (
              <g key={itemId} opacity={dim ? 0.24 : 1} style={{ transition: `opacity ${motion.fast}ms ease` }}>
                {rrpY != null && rrpY < y - 2 && (
                  <g data-testid="placement-rrp-dumbbell" opacity={0.55}>
                    <line x1={PLACEMENT_DOT_X} x2={PLACEMENT_DOT_X} y1={rrpY} y2={y} stroke={color.mute} strokeWidth={1.2} />
                    <line x1={PLACEMENT_DOT_X - 3} x2={PLACEMENT_DOT_X + 3} y1={rrpY} y2={rrpY} stroke={color.mute} strokeWidth={1.2} />
                  </g>
                )}
                {/* P2 核心：常态 0 乱线，仅悬停或图例高亮该项时点亮专属品牌引线 */}
                {active && (
                  <path
                    data-testid="placement-hover-ray"
                    d={`M ${PLACEMENT_DOT_X} ${y} C ${PLACEMENT_DOT_X + 9} ${y}, ${boxLeft - 9} ${cy}, ${boxLeft} ${cy}`}
                    fill="none"
                    stroke={bCol}
                    strokeWidth={1.6}
                    strokeDasharray={stale ? '4 3' : undefined}
                    opacity={0.92}
                  />
                )}
                {active && (
                  <circle cx={PLACEMENT_DOT_X} cy={y} r={7} fill="rgba(0, 112, 243, 0.16)" />
                )}
                {stale ? (
                  <circle
                    data-testid="placement-dot"
                    cx={PLACEMENT_DOT_X}
                    cy={y}
                    r={active ? 4.5 : 3.5}
                    fill={color.canvas}
                    stroke={bCol}
                    strokeWidth={1.6}
                  />
                ) : (
                  <circle
                    data-testid="placement-dot"
                    cx={PLACEMENT_DOT_X}
                    cy={y}
                    r={active ? 4.5 : 3.5}
                    fill={bCol}
                    stroke={color.canvas}
                    strokeWidth={1.5}
                  />
                )}
                {/* 透明圆点热区：悬停左侧标尺圆点同样点亮对应卡片、引线与跨列等高虚线 */}
                <circle
                  cx={PLACEMENT_DOT_X}
                  cy={y}
                  r={9}
                  fill="transparent"
                  style={{ pointerEvents: 'auto', cursor: 'pointer' }}
                  onMouseEnter={() => enterItem(it, itemId)}
                  onMouseLeave={() => leaveItem(itemId)}
                />
              </g>
            );
          })}
        </svg>
        {items.map((it, i) => {
          const cy = centers[i] ?? it.y ?? 0;
          const h = hs[i];
          const itemId = it.seriesKey ?? it.selKey;
          const isHovered = isItemActive(it, itemId);
          const isDimmed = isItemDimmed(it, itemId);
          const own = it.isOwn;
          const hasStaleBadge = Boolean(it.stale && it.staleWeek);
          const showItemDual = dualOn && Boolean(it.altYLabel);
          const priceAria = showItemDual ? `${it.yLabel} / ${it.altYLabel}` : it.yLabel;
          const hasSecondRow = Boolean(it.label.config) || showItemDual || hasStaleBadge;
          const secondaryPriceText = showItemDual && hasStaleBadge
            ? `${it.altYLabel} · ${placementBucketLabel(granularity, it.staleWeek!)}`
            : showItemDual
              ? it.altYLabel!
              : hasStaleBadge
                ? placementBucketLabel(granularity, it.staleWeek!)
                : '';

          return (
            <div
              key={itemId}
              ref={(el) => {
                if (el) boxRefs.current.set(itemId, el);
                else boxRefs.current.delete(itemId);
              }}
              tabIndex={0}
              data-testid="placement-box"
              data-own={own ? 'true' : undefined}
              data-active={isHovered ? 'true' : undefined}
              aria-label={`${placementLineOf(it)}，${priceAria}${it.stale && it.staleWeek ? `（按最近有价：${placementBucketLabel(granularity, it.staleWeek)}）` : ''}`}
              onMouseEnter={() => enterItem(it, itemId)}
              onMouseLeave={(ev) => leaveItem(itemId, ev.relatedTarget)}
              onFocus={() => enterItem(it, itemId)}
              onBlur={(ev) => leaveItem(itemId, ev.relatedTarget)}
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
                // 偏紧 C1：统一 1px 细灰纯白微卡，彻底移除左侧彩条与卡内圆点
                background: isHovered ? '#f8fbff' : color.canvas,
                border: `1px solid ${isHovered ? '#93c5fd' : '#e7e7ec'}`,
                borderRadius: radius.card,
                boxShadow: isHovered
                  ? '0 3px 10px rgba(0, 112, 243, 0.10)'
                  : '0 1px 2px rgba(15, 23, 42, 0.028)',
                transition: `opacity ${motion.fast}ms ease, box-shadow ${motion.fast}ms ease, border-color ${motion.fast}ms ease, background-color ${motion.fast}ms ease`,
                cursor: 'default',
                opacity: isDimmed ? 0.34 : 1,
                font: 'inherit',
                zIndex: isHovered ? 6 : 3,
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
                  style={{
                    fontSize: props.compact ? 11.5 : 12.5,
                    lineHeight: '16px',
                    fontWeight: 600,
                    letterSpacing: '-0.01em',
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
                <span style={{ whiteSpace: 'nowrap' }}>{it.yLabel}</span>
                {secondaryPriceText && (
                  <span
                    data-testid="placement-alt-price"
                    className="tnum"
                    style={{
                      fontSize: props.compact ? 10 : 11,
                      lineHeight: '14px',
                      fontWeight: 500,
                      color: color.mute,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {secondaryPriceText}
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
                  ? '当前时点暂无采集价（可开启上方「补全历史价」）'
                  : !props.historyFallback
                    ? '当前时点暂无采集价'
                    : '该组已选产品在历史时点均无价格'}
          </div>
        )}
      </div>
    </div>
  );
}
