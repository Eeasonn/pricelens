// ============================================================
// 摆位图单个品牌小图（2026-12-01 Eason「分列 · 按品牌 · 摆位」）：
// 只画一个时点。每个有价产品一个圆角矩形框（radius.control、hairline 边框、白底、
// 品牌色 3px 左边条；我司产品淡蓝底纹 + 加粗边），框垂直中心 = 避让后的位置，细引线连到
// 真实价格处的小圆点；框内两行：行1 型号 + 配置，行2 价格（tnum）。
// 该时点无价的产品不进轴、不造点；摆位框只读浏览，悬停仅轻亮自身边框与阴影、不弹遮挡邻列的浮窗；
// 不提供点击或跨列基准对标。决策见 .impeccable/surfaces/placement-view.md。
// ============================================================
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CurrencyMode, Granularity, Industry } from '../../dataModel/types';
import { brandColorOf, color, font, fontSize, motion, radius, shadow, space } from '../../theme/tokens';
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
  /** 2026-12-10 摆位图双币模式：同时显示美金与本币（xx / xx） */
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
  const needSig = props.needSig;
  useLayoutEffect(() => {
    onNeedHeight?.(panel.key, need);
  }, [onNeedHeight, panel.key, need, needSig]);

  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  useEffect(() => {
    setHoverIdx(null);
  }, [hoverResetSig]);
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
        {/* 引线 + 真实价格小圆点 + 档位背景 + RRP 哑铃线 */}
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
          {items.map((it, i) => {
            const y = it.y ?? 0;
            const cy = centers[i] ?? y;
            const dim = props.hoverKey != null && it.seriesKey !== props.hoverKey;
            const stale = it.stale === true;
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
          const dimByLegend = props.hoverKey != null && it.seriesKey !== props.hoverKey;
          const own = it.isOwn;
          const isHovered = hoverIdx === i;
          // 2026-12-10 Eason：我司品牌摆位不加特殊底色与蓝框，全部品牌统一白底 + 细灰描边（左侧品牌红条已清晰标识）
          const borderSide = isHovered
            ? `1px solid ${color.hairlineStrong}`
            : `1px solid ${color.hairline}`;
          const hasStaleBadge = Boolean(it.stale && it.staleWeek);
          const showItemDual = dualOn && Boolean(it.altYLabel);
          const priceAria = showItemDual ? `${it.yLabel} / ${it.altYLabel}` : it.yLabel;
          const enterHover = (): void => setHoverIdx(i);
          const leaveHover = (related: EventTarget | null): void => {
            const boxEl = boxRefs.current.get(itemId);
            if (related instanceof Node && boxEl?.contains(related)) return;
            setHoverIdx((prev) => (prev === i ? null : prev));
          };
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
              aria-label={`${placementLineOf(it)}，${priceAria}${it.stale && it.staleWeek ? `（按最近有价：${placementBucketLabel(granularity, it.staleWeek)}）` : ''}`}
              onMouseEnter={enterHover}
              onMouseLeave={(ev) => leaveHover(ev.relatedTarget)}
              onFocus={enterHover}
              onBlur={(ev) => leaveHover(ev.relatedTarget)}
              style={{
                position: 'absolute',
                left: props.compact ? PLACEMENT_BOX_LEFT - 2 : PLACEMENT_BOX_LEFT,
                right: props.compact ? 2 : 4,
                top: plotTop + cy - h / 2,
                display: 'flex',
                flexDirection: 'row',
                flexWrap: showItemDual ? 'wrap' : 'nowrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                columnGap: props.compact ? 6 : 8,
                rowGap: 2,
                padding: props.compact ? '4px 6px 4px 7px' : '5px 8px 5px 9px',
                boxSizing: 'border-box',
                textAlign: 'left',
                background: color.canvas,
                borderTop: borderSide,
                borderRight: borderSide,
                borderBottom: borderSide,
                borderLeft: `3px solid ${brandColorOf(it.brand)}`,
                borderRadius: radius.control,
                boxShadow: isHovered ? shadow.l2 : undefined,
                transition: `box-shadow ${motion.fast}ms ease, border-color ${motion.fast}ms ease, background-color ${motion.fast}ms ease`,
                cursor: 'default',
                opacity: dimByLegend ? 0.3 : 1,
                font: 'inherit',
                zIndex: isHovered ? 4 : 2,
              }}
            >
              <span
                data-testid="placement-line1"
                style={{
                  fontFamily: font.family,
                  flex: '1 1 0',
                  minWidth: showItemDual ? 76 : 0,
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
                  marginLeft: 'auto',
                  display: 'inline-flex',
                  flexDirection: 'column',
                  alignItems: 'flex-end',
                  gap: 2,
                  fontSize: showItemDual ? (props.compact ? 11 : 12) : (props.compact ? 12 : 13),
                  lineHeight: '16px',
                  fontWeight: 600,
                  color: color.ink,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <span style={{ whiteSpace: 'nowrap' }}>
                  {showItemDual ? `${it.yLabel} / ${it.altYLabel}` : it.yLabel}
                </span>
                {hasStaleBadge && (
                  <span className="tnum" style={{ fontSize: 10, lineHeight: '14px', fontWeight: 400, color: color.mute, whiteSpace: 'nowrap' }}>
                    {placementBucketLabel(granularity, it.staleWeek!)}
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

