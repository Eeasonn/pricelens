// ============================================================
// §6.3 月/季视图圈点点击下钻弹窗：
// - 季视图点某季 → 该季内月度趋势（同数据汇总口径）→ 点某月 → 该月周度趋势（套娃一层为止）
// - 月视图点某月 → 直接该月周度趋势
// - 居中 Modal（L5 阴影、12px 圆角），标题=产品名 · 期间，面包屑逐级返回（2026Q3 → 202608 → 周）
// - 迷你图同编码（平滑+圈点+价格标签+悬停卡）；周视图层不再响应点击下钻
// 数据口径：用 buildSeries 以对应粒度重查单组（agg/currency/platform 与主页一致），保证口径一致。
// ============================================================
import { useEffect, useMemo, useState } from 'react';
import { Modal } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import type { AggMode, CurrencyMode, Granularity, PlatformQuery, Series, SkuGroupQuery } from '../../dataModel/types';
import { color, fontSize, radius, selectAccent, selectSoft, selectSoftInk, shadow, space } from '../../theme/tokens';
import Chart from './Chart';
import type { LineShapeChoice } from './chartModel';
import { monthWeeks, quarterMonths } from './helpers';
import { bucketDateText } from './tableModel';

export interface DrillPeerGroup {
  group: SkuGroupQuery;
  label: string;
  isTarget?: boolean;
  color?: string;
  lineDash?: number[];
}

export interface DrillInfo {
  group: SkuGroupQuery; // 被点击系列的取数组（单产品）
  label: string; // 品牌 + 产品名 + ROMRAM
  originGran: 'quarter' | 'month'; // 发起下钻的主图粒度
  originBucket: string; // 被点击的季/月桶 id
  /** 同图可见的对比系列集合（传入时下钻弹窗同屏绘制同组对标线并聚焦被点击产品；缺省退回单线） */
  peerGroups?: DrillPeerGroup[];
}

interface StackEntry {
  gran: 'month' | 'week'; // month=显示某季的月度趋势（bucketId=季）；week=显示某月的周度趋势（bucketId=月）
  bucketId: string;
}

/** 桶文案（月桶 202608 → 2026-08；季桶原样）——月/季桶的 xLabel 即桶 id */
const crumbTextOf = (en: StackEntry): string =>
  bucketDateText(en.gran === 'week' ? 'month' : 'quarter', en.bucketId);

export interface DrillModalProps {
  info: DrillInfo | null;
  currency: CurrencyMode;
  agg: AggMode;
  priceTypes: { discounted: boolean; rrp: boolean };
  platform: PlatformQuery | null; // 该组取价口径（随钻取组回显，与主页同口径）
  /** 以对应粒度重查单组（同 agg/币种/平台口径） */
  buildRange: (group: SkuGroupQuery, gran: Granularity, startBucket: string, endBucket: string) => Series[];
  /** 可选：一次批量重查多组（原生保留 buildSeries 的 __sku: 消歧后缀） */
  buildBatchRange?: (groups: readonly SkuGroupQuery[], gran: Granularity, startBucket: string, endBucket: string) => Series[];
  /** 可选：同图可见对比组（优先于 info.peerGroups；缺省走单组 info.group） */
  peerGroups?: DrillPeerGroup[];
  lineShape?: LineShapeChoice;
  carrySingleGap?: boolean;
  labelMode?: 'detail' | 'compact';
  tipMode?: 'discount' | 'wow';
  onClose: () => void;
}

export default function DrillModal(props: DrillModalProps) {
  const { info } = props;
  if (!info) return null;
  return (
    <Modal
      open
      centered
      footer={null}
      width={780}
      onCancel={props.onClose}
      title={null}
      styles={{
        content: { borderRadius: radius.modal, boxShadow: shadow.l5, padding: space.lg },
        header: { display: 'none' },
      }}
    >
      <DrillInner key={`${info.label}|${info.originBucket}`} {...props} info={info} />
    </Modal>
  );
}

function formatPlatformQueryLabel(plat: PlatformQuery | null | undefined): string {
  if (!plat) return '';
  return [...plat.platforms, ...plat.shopIds, ...(plat.seller ? [plat.seller] : [])].filter(Boolean).join(' / ');
}

function platformKeyOf(plat: PlatformQuery | null | undefined): string {
  if (!plat) return '';
  return [...plat.platforms, ...plat.shopIds, ...(plat.seller ? [plat.seller] : []), ...(plat.types ?? [])]
    .filter(Boolean)
    .join('|');
}

function DrillInner(props: DrillModalProps & { info: DrillInfo }) {
  const { info, currency, priceTypes, platform, buildRange, buildBatchRange } = props;
  const [modalLineShape, setModalLineShape] = useState<LineShapeChoice>(props.lineShape ?? 'smooth');
  useEffect(() => {
    if (props.lineShape) setModalLineShape(props.lineShape);
  }, [props.lineShape]);
  const [stack, setStack] = useState<StackEntry[]>(() =>
    info.originGran === 'quarter'
      ? [{ gran: 'month', bucketId: info.originBucket }]
      : [{ gran: 'week', bucketId: info.originBucket }],
  );
  const cur = stack[stack.length - 1];
  const rawPeers = props.peerGroups ?? info.peerGroups;
  const hasMultiPeers = Boolean(rawPeers && rawPeers.length > 1);
  const [hoverPeerKey, setHoverPeerKey] = useState<string | null>(null);
  const [focusedTargetKey, setFocusedTargetKey] = useState<string | null>(null);

  const builtEntries = useMemo(() => {
    const resolveWindow = (): { gran: 'month' | 'week'; start: string; end: string } | null => {
      if (cur.gran === 'month') {
        const [s, e] = quarterMonths(cur.bucketId);
        return { gran: 'month', start: s, end: e };
      }
      const weeks = monthWeeks(cur.bucketId);
      return weeks ? { gran: 'week', start: weeks[0], end: weeks[1] } : null;
    };
    const win = resolveWindow();
    if (!win) return [];

    if (!hasMultiPeers || !rawPeers) {
      const single = buildRange(info.group, win.gran, win.start, win.end)[0] ?? null;
      return single ? [{ series: single, label: info.label, isTarget: true, group: info.group }] : [];
    }

    const batched = buildBatchRange
      ? buildBatchRange(rawPeers.map((p) => p.group), win.gran, win.start, win.end)
      : null;

    const rawCandidates: {
      pg: DrillPeerGroup;
      s: Series;
      skuSig: string;
      platSig: string;
    }[] = [];
    const seen = new Set<string>();
    const rawKeyCounts = new Map<string, number>();

    for (let i = 0; i < rawPeers.length; i += 1) {
      const pg = rawPeers[i];
      const s = batched ? batched[i] : buildRange(pg.group, win.gran, win.start, win.end)[0];
      if (!s) continue;
      const skuIds = pg.group.skuIds?.length ? pg.group.skuIds : (s.skuIds ?? []);
      const skuSig = skuIds.length > 0
        ? [...skuIds].sort().join('+')
        : ((s as Series & { skuId?: string }).skuId ?? '');
      const platSig =
        platformKeyOf(pg.group.platform ?? s.platform)
        || ((s as Series & { platformKey?: string }).platformKey ?? '');
      const dedupeKey = `${s.key}__${skuSig}__${platSig}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      rawKeyCounts.set(s.key, (rawKeyCounts.get(s.key) ?? 0) + 1);
      rawCandidates.push({ pg, s, skuSig, platSig });
    }

    const usedSeriesKeys = new Set<string>();
    const out: { series: Series; label: string; isTarget: boolean; group: SkuGroupQuery }[] = [];
    for (const { pg, s, skuSig, platSig } of rawCandidates) {
      let uniqueKey = s.key;
      if ((rawKeyCounts.get(s.key) ?? 0) > 1 || usedSeriesKeys.has(uniqueKey)) {
        if (skuSig && !uniqueKey.includes(`__sku:${skuSig}`)) {
          uniqueKey = `${uniqueKey}__sku:${skuSig}`;
        }
        if (platSig && !uniqueKey.includes(`__plat:${platSig}`)) {
          uniqueKey = `${uniqueKey}__plat:${platSig}`;
        }
        if (usedSeriesKeys.has(uniqueKey)) {
          let dup = 2;
          while (usedSeriesKeys.has(`${uniqueKey}#${dup}`)) dup += 1;
          uniqueKey = `${uniqueKey}#${dup}`;
        }
      }
      usedSeriesKeys.add(uniqueKey);
      const patched: Series = {
        ...s,
        key: uniqueKey,
        ...(pg.color ? { color: pg.color } : {}),
        ...(pg.lineDash ? { lineDash: pg.lineDash } : {}),
      };
      out.push({ series: patched, label: pg.label, isTarget: Boolean(pg.isTarget), group: pg.group });
    }
    return out;
  }, [cur, hasMultiPeers, rawPeers, info.group, info.label, buildRange, buildBatchRange]);

  const defaultTargetEntry = useMemo(
    () => builtEntries.find((e) => e.isTarget) ?? builtEntries[0] ?? null,
    [builtEntries],
  );
  const activeTargetEntry = useMemo(
    () => (focusedTargetKey ? builtEntries.find((e) => e.series.key === focusedTargetKey) : null) ?? defaultTargetEntry,
    [builtEntries, focusedTargetKey, defaultTargetEntry],
  );
  const series = useMemo(() => {
    if (builtEntries.length <= 1) return builtEntries.map((e) => e.series);
    // 被聚焦的目标产品排在最上层/首位作为价差基准，其余同组对比线保留同屏对照
    const targetKey = activeTargetEntry?.series.key ?? null;
    const target = builtEntries.filter((e) => e.series.key === targetKey).map((e) => e.series);
    const others = builtEntries.filter((e) => e.series.key !== targetKey).map((e) => e.series);
    return [...target, ...others];
  }, [builtEntries, activeTargetEntry]);
  const s0 = series[0] ?? null;
  const activeTitleLabel = activeTargetEntry?.label ?? info.label;
  const platformLabel = useMemo(() => {
    const activePlat = activeTargetEntry?.group.platform ?? activeTargetEntry?.series.platform ?? platform;
    const explicit = formatPlatformQueryLabel(activePlat);
    if (explicit) return explicit;
    if (builtEntries.length > 1) {
      const distinctBadges = new Set(
        builtEntries.map((e) => e.series.channelBadge?.label?.trim() ?? '').filter(Boolean),
      );
      if (distinctBadges.size > 1) {
        return activeTargetEntry?.series.channelBadge?.label?.trim() ?? '';
      }
    }
    return '';
  }, [activeTargetEntry, platform, builtEntries]);

  // 面包屑：已点桶逐级 + 当前层类型（2026Q3 → 2026-08 → 周）
  // 期间标签（2026Q3 / 2026-08）是可见内容：界面字体 + tabular-nums，不用等宽（2026-12-01 Eason）
  const crumbs: { label: string; num: boolean; stackIdx: number | null }[] = [
    ...stack.map((en, i) => ({ label: crumbTextOf(en), num: true, stackIdx: i })),
    { label: cur.gran === 'month' ? '月' : '周', num: false, stackIdx: null },
  ];

  const onMiniDrill = (seriesKey: string, bucketId: string): void => {
    // 仅月度层可继续下钻（周度层 enableDrill=false 不进入）；多线态同步聚焦被点击的曲线
    if (seriesKey) setFocusedTargetKey(seriesKey);
    setStack((st) => [...st, { gran: 'week', bucketId }]);
  };

  return (
    <div>
      {/* 标题 = 产品名 · 期间 + 面包屑 */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: space.xs, marginBottom: space.md }}>
        <div style={{ fontSize: fontSize.bodyMd, fontWeight: 600, color: color.ink }}>
          {activeTitleLabel} · <span className="tnum">{crumbTextOf(cur)}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: space.xs, fontSize: fontSize.caption }}>
          {crumbs.map((c, i) => {
            const last = i === crumbs.length - 1;
            // 只有严格高于当前层的桶可点（末两位 = 当前视图的桶与类型）
            const clickable = c.stackIdx != null && i < stack.length - 1;
            return (
              <span key={`${c.label}-${i}`} style={{ display: 'inline-flex', alignItems: 'center', gap: space.xs }}>
                {i > 0 && <RightOutlined style={{ fontSize: 9, color: color.hairlineStrong }} />}
                {clickable ? (
                  <button
                    type="button"
                    className={c.num ? 'tnum' : undefined}
                    onClick={() => setStack((st) => st.slice(0, c.stackIdx! + 1))}
                    style={{
                      border: 'none',
                      background: 'none',
                      padding: 0,
                      cursor: 'pointer',
                      fontSize: fontSize.caption,
                      color: color.link,
                    }}
                  >
                    {c.label}
                  </button>
                ) : (
                  <span className={c.num ? 'tnum' : undefined} style={{ color: last ? color.ink : color.mute }}>
                    {c.label}
                  </span>
                )}
              </span>
            );
          })}
          {platformLabel && (
            <>
              <span aria-hidden style={{ color: color.hairlineStrong }}>·</span>
              <span style={{ color: color.mute }}>口径：{platformLabel}</span>
            </>
          )}
        </div>
        {builtEntries.length > 1 && (
          <div
            data-testid="drill-peer-legend"
            style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 4 }}
          >
            {builtEntries.map((entry) => {
              const isTarget = entry.series.key === activeTargetEntry?.series.key;
              return (
                <button
                  key={entry.series.key}
                  type="button"
                  data-testid="drill-peer-pill"
                  data-target={isTarget ? 'true' : 'false'}
                  aria-pressed={isTarget}
                  onClick={() => setFocusedTargetKey(entry.series.key)}
                  onMouseEnter={() => setHoverPeerKey(entry.series.key)}
                  onMouseLeave={() => setHoverPeerKey(null)}
                  title={isTarget ? `当前聚焦：${entry.label}` : `点击聚焦 ${entry.label}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    height: 22,
                    padding: '0 8px',
                    borderRadius: radius.pill,
                    border: `1px solid ${isTarget ? selectAccent : color.hairline}`,
                    background: isTarget ? selectSoft : color.canvas,
                    color: isTarget ? selectSoftInk : color.body,
                    fontSize: 11,
                    fontWeight: isTarget ? 600 : 400,
                    cursor: 'pointer',
                  }}
                >
                  <span
                    aria-hidden
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background: entry.series.color,
                      flexShrink: 0,
                    }}
                  />
                  <span>{entry.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
      {/* 迷你走势图（同编码；月度层可点继续下钻，周度层不再响应）。
          第七轮：容器高由 Y 模型自适应派生（Chart 内部），不再固定 320。
          gridTop 收窄到 36 只保留 ₽/$+齿轮行（图例页签第五十四轮起在主图时间轴下方，
          下钻弹窗本就不渲染） */}
      {s0 ? (
        <Chart
          series={series}
          granularity={cur.gran}
          currency={currency}
          priceTypes={priceTypes}
          gridTop={36}
          tipZIndex={1010}
          enableDrill={cur.gran === 'month'}
          enableOffer={cur.gran === 'week'}
          tipDiffBaseKey={series.length > 1 ? s0.key : null}
          rulerKey={s0.key}
          legendHoverKey={hoverPeerKey}
          lineShape={modalLineShape}
          onLineShape={setModalLineShape}
          carrySingleGap={cur.gran === 'week' && priceTypes.discounted && Boolean(props.carrySingleGap)}
          labelMode={props.labelMode}
          tipMode={props.tipMode}
          onDrill={onMiniDrill}
          emptyHint="该期间无数据"
        />
      ) : (
        <div
          style={{
            height: 200,
            display: 'grid',
            placeItems: 'center',
            color: color.mute,
            fontSize: fontSize.bodySm,
          }}
        >
          该期间无数据
        </div>
      )}
    </div>
  );
}
