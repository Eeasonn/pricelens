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
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { CurrencyMode, Granularity } from '../../dataModel/types';
import { brandColorOf, color, font, fontSize, formatPrice, radius, shadow, space } from '../../theme/tokens';
import BrandDot from '../../components/BrandMark';
import { curCodeOf, moneyPlain } from './helpers';
import {
  PLACEMENT_BOX_EST_H,
  PLACEMENT_BOX_GAP,
  layoutPlacement,
  placementBucketLabel,
  placementDateOf,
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

/** 小图文字替代：按价格降序「品牌：型号 配置 价格」，缺采单列 */
export function placementAriaOf(panelLabel: string, timeLabel: string, panel: PlacementPanelModel, hidden?: ReadonlySet<string>): string {
  const visible = panel.items.filter((it) => !(it.seriesKey && hidden?.has(it.seriesKey)));
  const priced = [...visible]
    .sort((a, b) => (b.price ?? 0) - (a.price ?? 0))
    .map((it) => `${it.label.brand}：${[it.label.model, it.label.config].filter(Boolean).join(' ')} ${it.yLabel}`);
  const missing = panel.missing.map((it) => `${it.label.brand}：${[it.label.model, it.label.config].filter(Boolean).join(' ')} 该时点无价`);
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
  /** 第六轮 E11「按最近有价显示」：该时点无价的产品按最近有价周价格摆位（空心点 / 虚线） */
  lastPricedOn?: boolean;
  /** 开关提交（ColumnsView 会话态） */
  onToggleLastPriced?: (v: boolean) => void;
}) {
  const { panel, plotHeight, plotTop, granularity, currency } = props;
  const items = useMemo(
    () => panel.items.filter((it) => !(it.seriesKey && props.hiddenKeys.has(it.seriesKey))),
    [panel.items, props.hiddenKeys],
  );
  const boxRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [heights, setHeights] = useState<number[]>([]);
  const sig = items.map((it) => `${it.seriesKey ?? it.selKey}:${it.yLabel}`).join('|');
  // 实测框高（折行后变高）：jsdom 等无布局环境读到 0 → 回落估高
  useLayoutEffect(() => {
    const read = (): void => {
      const next = items.map((_, i) => boxRefs.current[i]?.offsetHeight || PLACEMENT_BOX_EST_H);
      setHeights((prev) => (prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next));
    };
    read();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(read) : null;
    for (const el of boxRefs.current) if (el && ro) ro.observe(el);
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
  const timeTag = props.endBucket ? placementBucketLabel(granularity, props.endBucket) : '—';
  const timeDate = props.endBucket ? placementDateOf(granularity, props.endBucket) : null;
  const cur = curCodeOf(currency);
  const changeLabel = granularity === 'week' ? '周环比' : granularity === 'month' ? '月环比' : '季环比';

  const textBase: CSSProperties = { fontFamily: font.family, whiteSpace: 'normal', overflowWrap: 'anywhere' };

  return (
    <div data-testid="placement-panel" style={{ position: 'relative' }}>
      <div style={{ position: 'relative', height: plotTop + plotHeight + space.sm }}>
        {/* 层标题（与趋势图图顶「价格 USD」同位同款） */}
        <div style={{ position: 'absolute', left: 4, top: plotTop - 22, fontSize: fontSize.caption, lineHeight: '16px', whiteSpace: 'nowrap' }}>
          <span style={{ fontWeight: 600, color: color.ink }}>价格</span>
          <span style={{ marginLeft: space.xs, color: color.mute }}>{cur}</span>
        </div>
        {/* 引线 + 真实价格小圆点；stale（按最近有价摆位）= 虚线引线 + 空心点（白芯 +
            品牌色描边），与实采点区分（第六轮 E11） */}
        <svg
          aria-hidden
          width="100%"
          height={plotHeight}
          style={{ position: 'absolute', left: 0, top: plotTop, overflow: 'visible', pointerEvents: 'none' }}
        >
          {items.map((it, i) => {
            const y = it.y ?? 0;
            const cy = centers[i] ?? y;
            const dim = props.hoverKey != null && it.seriesKey !== props.hoverKey;
            const stale = it.stale === true;
            return (
              <g key={`${it.seriesKey ?? it.selKey}`} opacity={dim ? 0.25 : 1}>
                <path
                  d={`M ${PLACEMENT_DOT_X} ${y} C ${PLACEMENT_DOT_X + 10} ${y}, ${PLACEMENT_BOX_LEFT - 10} ${cy}, ${PLACEMENT_BOX_LEFT} ${cy}`}
                  fill="none"
                  stroke={color.hairlineStrong}
                  strokeWidth={1}
                  strokeDasharray={stale ? '4 3' : undefined}
                />
                {stale ? (
                  <circle cx={PLACEMENT_DOT_X} cy={y} r={3.5} fill={color.canvas} stroke={brandColorOf(it.brand)} strokeWidth={1.5} />
                ) : (
                  <circle cx={PLACEMENT_DOT_X} cy={y} r={3} fill={brandColorOf(it.brand)} />
                )}
              </g>
            );
          })}
        </svg>
        {items.map((it, i) => {
          const cy = centers[i] ?? it.y ?? 0;
          const h = hs[i];
          const dim = props.hoverKey != null && it.seriesKey !== props.hoverKey;
          const own = it.isOwn;
          return (
            <button
              key={`${it.seriesKey ?? it.selKey}`}
              ref={(el) => { boxRefs.current[i] = el; }}
              type="button"
              data-testid="placement-box"
              data-own={own ? 'true' : undefined}
              aria-label={`${placementLineOf(it)}，${it.yLabel}；点击隐藏该产品`}
              title="点击隐藏该产品"
              onClick={() => { if (it.seriesKey) props.onToggleHidden(it.seriesKey); setHover(null); }}
              onMouseEnter={(e) => setHover({ i, rect: e.currentTarget.getBoundingClientRect() })}
              onMouseLeave={() => setHover(null)}
              onFocus={(e) => setHover({ i, rect: e.currentTarget.getBoundingClientRect() })}
              onBlur={() => setHover(null)}
              style={{
                position: 'absolute',
                left: PLACEMENT_BOX_LEFT,
                right: 4,
                top: plotTop + cy - h / 2,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                gap: 1,
                padding: `${space.xs}px ${space.sm}px`,
                boxSizing: 'border-box',
                textAlign: 'left',
                background: color.canvas,
                border: `${own ? 2 : 1}px solid ${own ? color.hairlineStrong : color.hairline}`,
                borderLeft: `3px solid ${brandColorOf(it.brand)}`,
                borderRadius: radius.control,
                cursor: 'pointer',
                opacity: dim ? 0.3 : 1,
                font: 'inherit',
                zIndex: hover?.i === i ? 3 : 2,
              }}
            >
              <span data-testid="placement-line1" style={{ ...textBase, fontSize: fontSize.caption, lineHeight: '16px' }}>
                {/* 第六轮 E11：摆位模式的行 / 卡片不再显示品牌词（品牌块标题保留）——
                    行1 = 型号 + 配置 */}
                <span style={{ color: color.ink, fontWeight: own ? 600 : 500 }}>{it.label.model}</span>
                {it.label.config ? <span style={{ color: color.body }}>{` ${it.label.config}`}</span> : null}
              </span>
              <span data-testid="placement-line2" className="tnum" style={{ ...textBase, fontSize: 13, lineHeight: '18px', fontWeight: 600, color: color.ink, fontVariantNumeric: 'tabular-nums' }}>
                {it.yLabel}
                {/* 按最近有价摆位：旁注周次，说明这个价取自哪一周（空心点 / 虚线同义） */}
                {it.stale && it.staleWeek ? (
                  <span className="tnum" style={{ marginLeft: 6, fontSize: 11, lineHeight: '16px', fontWeight: 400, color: color.mute }}>
                    {placementBucketLabel(granularity, it.staleWeek)}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
        {items.length === 0 && (
          <div style={{ position: 'absolute', left: 0, right: 0, top: plotTop, height: plotHeight, display: 'flex', alignItems: 'center', justifyContent: 'center', color: color.mute, fontSize: 13, textAlign: 'center', padding: space.md }}>
            {props.failed ? '数据加载异常，请刷新重试' : '该组已选产品在该时点均无价格'}
          </div>
        )}
      </div>
      {/* 该时点无价：单列在小图底部，不进轴、不造点。第六轮 E11：区块可点击切换
          「按最近有价显示」——开启后这些产品按各自最近有价周的价格摆到图上（空心点 /
          虚线、旁注周次），区块折叠为一枚可关闭的小开关 */}
      {panel.missing.length > 0 && !props.lastPricedOn && (
        <div data-testid="placement-missing" style={{ borderTop: `1px solid ${color.hairline}`, margin: `0 4px`, padding: `${space.sm - 2}px 0 ${space.sm}px`, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: fontSize.caption, lineHeight: '16px', fontWeight: 600, color: color.body }}>该时点无价</span>
            {props.onToggleLastPriced && (
              <button
                type="button"
                data-testid="placement-lastpriced-toggle"
                onClick={() => props.onToggleLastPriced!(true)}
                title="这些产品按各自最近有价一周的价格摆到图上（空心点 / 虚线区分）"
                style={{
                  marginLeft: 'auto',
                  border: `1px solid ${color.hairline}`,
                  borderRadius: radius.control,
                  background: color.canvas,
                  color: color.body,
                  font: 'inherit',
                  fontSize: 11,
                  fontWeight: 600,
                  lineHeight: '16px',
                  padding: '0 8px',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                按最近有价显示
              </button>
            )}
          </div>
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
      {/* 按最近有价显示开启后：区块折叠为一枚可关闭的小开关 */}
      {panel.missing.length > 0 && props.lastPricedOn && (
        <div data-testid="placement-missing" style={{ borderTop: `1px solid ${color.hairline}`, margin: '0 4px', padding: '6px 0', display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="tnum" style={{ fontSize: fontSize.caption, lineHeight: '16px', color: color.body }}>
            按最近有价显示
            <span style={{ color: color.mute }}> · {panel.missing.length} 款取自各自最近有价周（空心点）</span>
          </span>
          {props.onToggleLastPriced && (
            <button
              type="button"
              data-testid="placement-lastpriced-toggle"
              aria-label="关闭按最近有价显示"
              title="关闭：回到只摆该时点有价的产品"
              onClick={() => props.onToggleLastPriced!(false)}
              style={{
                marginLeft: 'auto',
                border: 'none',
                borderRadius: radius.control,
                background: 'transparent',
                color: color.mute,
                font: 'inherit',
                fontSize: 11,
                fontWeight: 600,
                lineHeight: '16px',
                padding: '0 4px',
                cursor: 'pointer',
                textDecoration: 'underline',
                textUnderlineOffset: 2,
              }}
            >
              关闭
            </button>
          )}
        </div>
      )}
      {/* 悬停卡：与趋势图浮卡同一卡片语言（第六轮：卡头时点在左、币种缩写右上角；表头不带括号币种；
          RRP / 折后价 / 环比 三列数值与表头一律居右、列间细竖线；环比只用文字色不带底色；字号 12 / 表头 11；
          产品名折行不截断）。portal + fixed，不被横滑容器裁剪 */}
      {hoverItem && hover && typeof document !== 'undefined' && createPortal(
        <div
          role="tooltip"
          data-testid="placement-tip"
          style={{
            position: 'fixed',
            left: Math.max(8, Math.min(hover.rect.right + 8, (typeof window !== 'undefined' ? window.innerWidth : 9999) - 348)),
            top: hover.rect.top,
            zIndex: 46,
            pointerEvents: 'none',
            width: 340,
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
            <span aria-hidden style={{ width: 1, height: 14, background: color.hairlineStrong, flexShrink: 0 }} />
            <span style={{ width: 64, textAlign: 'right' }}>折后价</span>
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
            <span aria-hidden style={{ width: 1, height: 18, background: color.hairlineStrong, flexShrink: 0 }} />
            <span className="tnum" style={{ width: 64, textAlign: 'right', fontWeight: 600, color: hoverItem.price != null ? color.ink : color.mute }}>
              {hoverItem.price != null ? moneyPlain(Math.round(hoverItem.price), currency) : '—'}
            </span>
            <span aria-hidden style={{ width: 1, height: 18, background: color.hairlineStrong, flexShrink: 0 }} />
            <span
              className="tnum"
              style={{ width: 56, textAlign: 'right', fontWeight: 600, color: hoverItem.change == null ? color.mute : hoverItem.change > 0.005 ? color.link : hoverItem.change < -0.005 ? '#b45309' : color.body }}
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

