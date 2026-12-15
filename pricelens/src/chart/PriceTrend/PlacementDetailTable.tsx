// ============================================================
// 「价格摆位明细」单时点快照表（2026-12-14 方案 B）：
// · 严格对齐上方「价格摆位」图的单一时点（endBucket），1 行 = 1 款可见 SKU；
// · 顶栏仅保留 2 个控件：表内独立「美金 / 本币」开关（不联动上方摆位图）+「导出 Excel」；
//   不渲染分页签/合并视图、精简/完整、产品价差、价差基准、去处理或多周横表列；
// · 行序：有价产品在前（按品牌列序、品牌内按有效价格降序），当期无价产品置底弱化展示。
// ============================================================
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Button, Tooltip } from 'antd';
import { DownloadOutlined, ExportOutlined } from '@ant-design/icons';
import BrandDot, { brandLabelOf } from '../../components/BrandMark';
import { configTextOf } from '../../components/ProductCascader/tree';
import { dimProduct } from '../../data';
import { trackAnalyticsEvent } from '../../data/adminApi';
import { productDisplayName } from '../../dataModel/displayName';
import { safeHttpUrl } from '../../dataModel/safeUrl';
import type { CurrencyMode, Granularity, Series, SeriesPoint } from '../../dataModel/types';
import { downloadXlsx, type XlsxCell } from '../../dataModel/xlsx';
import { getCurrentCountry } from '../../state/currentScope';
import { getLocalCurrency } from '../../state/fx';
import usePageViewState from '../../state/usePageViewState';
import {
  color,
  fontSize,
  formatPrice,
  radius,
  selectAccent,
  selectSoft,
  selectSoftInk,
} from '../../theme/tokens';
import { dedupeSpecText, offerLineItems } from './chartModel';
import { placementBucketLabel } from './columnsModel';
import { curCodeOf, discountBadgeOf, rangeBucketLabel } from './helpers';
import { bucketDateText, discountOf, fmtPct, offerText, type DetailBucket } from './tableModel';
import type { PlacementBackfillEntry, TableGroup } from './TrendTables';

export interface PlacementDetailTableProps {
  groups: TableGroup[];
  buckets: DetailBucket[];
  currency: CurrencyMode;
  granularity: Granularity;
  highlightBucketIds?: string[];
  priceTypes?: { discounted: boolean; rrp: boolean };
}

interface ResolvedSpec {
  displayName: string;
  romram: string;
}

function specOfSeries(s: Series): ResolvedSpec {
  const sep = s.key.indexOf('__');
  const modelId = sep >= 0 ? s.key.slice(0, sep) : s.key;
  const rawRom = sep >= 0 ? s.key.slice(sep + 2) : '';
  const rom = rawRom.replace(/__sku:.*$/, '');
  const hit =
    dimProduct.find((p) => p.model_id === modelId && p.romram.replace(/\s+/g, '') === rom)
    ?? (s.skuIds?.length ? dimProduct.find((p) => s.skuIds.includes(p.sku_id)) : undefined)
    ?? dimProduct.find((p) => p.model_id === modelId);
  if (hit) {
    return {
      displayName: productDisplayName(hit),
      romram: hit.romram,
    };
  }
  return {
    displayName: dedupeSpecText(s.label),
    romram: rom,
  };
}

function versionTextOf(s: Pick<Series, 'skuIds'>): string {
  const ids = s.skuIds ?? [];
  if (!ids.length) return '';
  const labelOf = (skuId: string): string => {
    const c = dimProduct.find((p) => p.sku_id === skuId)?.color ?? '';
    return c && c !== '—' ? c : '';
  };
  const first = labelOf(ids[0]);
  if (!first) return ids.length > 1 ? `${ids.length} 个版本` : '';
  return ids.length > 1 ? `${first}+${ids.length - 1}` : first;
}

interface SnapshotRow {
  rowKey: string;
  brand: string;
  brandLabel: string;
  brandOrder: number;
  seriesOrder: number;
  productName: string;
  configLabel: string;
  effectivePrice: number | null;
  effectiveAltPrice: number | null;
  effectiveRrp: number | null;
  effectiveAltRrp: number | null;
  discount: number | null;
  isBackfill: boolean;
  backfillWeekId: string | null;
  isMissing: boolean;
  sortPrice: number | null;
  offerItems: ReturnType<typeof offerLineItems>;
  offerFullText: string;
  platform: string | null;
  url: string | null;
}

function formatPointBadge(granularity: Granularity, bucket: DetailBucket): string {
  const code = placementBucketLabel(granularity, bucket.id);
  if (granularity === 'week') {
    const dt = bucketDateText('week', bucket.xLabel);
    return dt ? `${code}（${dt}）` : code;
  }
  return code;
}

function altPriceOfPoint(pt: SeriesPoint | null | undefined, currency: CurrencyMode, field: 'price' | 'rrp'): number | null {
  if (!pt) return null;
  if (field === 'rrp') return currency === 'usd' ? (pt.rrpLocal ?? null) : (pt.rrpUsd ?? null);
  return currency === 'usd' ? (pt.priceLocal ?? null) : (pt.priceUsd ?? null);
}

export default function PlacementDetailTable(props: PlacementDetailTableProps) {
  const { groups, buckets, currency, granularity, highlightBucketIds, priceTypes } = props;
  const rrpOnly = Boolean(priceTypes && !priceTypes.discounted && priceTypes.rrp);

  const [dualPref, setDualPref] = usePageViewState<boolean>('dashboard.placementDetailDualCurrency', () => false);
  const localCcyIsUsd = getLocalCurrency() === 'USD';
  const dualOn = !localCcyIsUsd && dualPref;
  const altCurrency: CurrencyMode = currency === 'usd' ? 'local' : 'usd';
  const curCode = curCodeOf(currency);

  const [exported, setExported] = useState(false);
  const exportedTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (exportedTimer.current != null) window.clearTimeout(exportedTimer.current);
  }, []);

  const targetInfo = useMemo(() => {
    if (!buckets.length) return null;
    const hi = highlightBucketIds?.[0];
    if (hi) {
      const idx = buckets.findIndex((b) => b.id === hi);
      if (idx >= 0) return { bucket: buckets[idx], idx };
    }
    const idx = buckets.length - 1;
    return { bucket: buckets[idx], idx };
  }, [buckets, highlightBucketIds]);

  const rows = useMemo<SnapshotRow[]>(() => {
    if (!targetInfo) return [];
    const { bucket: endBucket, idx: endIdx } = targetInfo;
    const seen = new Set<string>();
    const out: SnapshotRow[] = [];
    let seq = 0;

    groups.forEach((g, brandOrder) => {
      for (const s of g.series) {
        const skuSig = [...(s.skuIds ?? [])].sort().join('+');
        const dedupeKey = `${s.key}@${skuSig}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        const pt =
          s.points[endIdx]?.bucketId === endBucket.id
            ? s.points[endIdx]
            : s.points.find((p) => p.bucketId === endBucket.id);

        const rawBf: PlacementBackfillEntry | undefined = g.placementBackfill?.[s.key];
        const backfill =
          rawBf && (rawBf.targetBucketId == null || rawBf.targetBucketId === endBucket.id)
            ? rawBf
            : undefined;

        const hasCurrentPrice = pt?.price != null;
        const hasCurrentRrp = pt?.rrp != null;

        let isBackfill = false;
        let effectivePrice: number | null = null;
        let effectiveAltPrice: number | null = null;
        let effectiveRrp: number | null = null;
        let effectiveAltRrp: number | null = null;

        if (rrpOnly) {
          isBackfill = !hasCurrentRrp && backfill != null;
          effectiveRrp = pt?.rrp ?? (isBackfill ? (backfill?.rrp ?? backfill?.point?.rrp ?? backfill?.price ?? null) : null);
          effectiveAltRrp = hasCurrentRrp
            ? altPriceOfPoint(pt, currency, 'rrp')
            : isBackfill
              ? (backfill?.altRrp ?? backfill?.altPrice ?? altPriceOfPoint(backfill?.point, currency, 'rrp'))
              : null;
          effectivePrice = pt?.price ?? (isBackfill ? (backfill?.point?.price ?? null) : null);
          effectiveAltPrice = hasCurrentPrice
            ? altPriceOfPoint(pt, currency, 'price')
            : isBackfill
              ? altPriceOfPoint(backfill?.point, currency, 'price')
              : null;
        } else {
          isBackfill = !hasCurrentPrice && backfill != null;
          effectivePrice = pt?.price ?? (isBackfill ? (backfill?.price ?? null) : null);
          effectiveAltPrice = hasCurrentPrice
            ? altPriceOfPoint(pt, currency, 'price')
            : isBackfill
              ? (backfill?.altPrice ?? altPriceOfPoint(backfill?.point, currency, 'price'))
              : null;
          effectiveRrp = pt?.rrp ?? (isBackfill ? (backfill?.rrp ?? backfill?.point?.rrp ?? null) : null);
          effectiveAltRrp = hasCurrentRrp
            ? altPriceOfPoint(pt, currency, 'rrp')
            : isBackfill
              ? (backfill?.altRrp ?? altPriceOfPoint(backfill?.point, currency, 'rrp'))
              : null;
        }

        const effectivePoint: SeriesPoint | undefined =
          pt && (pt.price != null || pt.rrp != null)
            ? pt
            : (backfill?.point ?? pt);

        const sortPrice = rrpOnly ? effectiveRrp : effectivePrice;
        const isMissing = sortPrice == null;
        const sp = specOfSeries(s);
        const cfg = dedupeSpecText([configTextOf(sp.romram), versionTextOf(s)].filter(Boolean).join(' · '));
        const offerItems = offerLineItems(effectivePoint?.offer);
        const offerFullText = offerText(effectivePoint);
        const platform = effectivePoint?.platform ?? effectivePoint?.channelName ?? null;
        const url = safeHttpUrl(effectivePoint?.url);

        out.push({
          rowKey: dedupeKey,
          brand: s.brand,
          brandLabel: g.label?.trim() || brandLabelOf(s.brand),
          brandOrder,
          seriesOrder: seq++,
          productName: sp.displayName,
          configLabel: cfg,
          effectivePrice,
          effectiveAltPrice,
          effectiveRrp,
          effectiveAltRrp,
          discount: discountOf({ price: effectivePrice, rrp: effectiveRrp }),
          isBackfill,
          backfillWeekId: isBackfill ? (backfill?.weekId ?? null) : null,
          isMissing,
          sortPrice,
          offerItems,
          offerFullText,
          platform,
          url,
        });
      }
    });

    out.sort((a, b) => {
      if (a.isMissing !== b.isMissing) return a.isMissing ? 1 : -1;
      if (a.brandOrder !== b.brandOrder) return a.brandOrder - b.brandOrder;
      if (!a.isMissing && !b.isMissing && a.sortPrice != null && b.sortPrice != null && a.sortPrice !== b.sortPrice) {
        return b.sortPrice - a.sortPrice;
      }
      return a.seriesOrder - b.seriesOrder;
    });

    return out;
  }, [groups, targetInfo, currency, rrpOnly]);

  const backfillCount = useMemo(() => rows.filter((r) => r.isBackfill).length, [rows]);

  if (!targetInfo || groups.length === 0) return null;

  const { bucket: endBucket } = targetInfo;
  const pointBadgeText = formatPointBadge(granularity, endBucket);

  const markExported = (): void => {
    setExported(true);
    if (exportedTimer.current != null) window.clearTimeout(exportedTimer.current);
    exportedTimer.current = window.setTimeout(() => setExported(false), 1600);
  };

  const onExport = (): void => {
    const granLabel = granularity === 'week' ? '周' : granularity === 'month' ? '月' : '季';
    const stamp = placementBucketLabel(granularity, endBucket.id);
    const filename = `价格摆位明细-${getCurrentCountry()}-${granLabel}-${stamp}.xlsx`;

    const headers: XlsxCell[] = [
      '品牌',
      '产品',
      '配置',
      dualOn ? '折后价（双币）' : `折后价（${curCode}）`,
      dualOn ? 'RRP（双币）' : `RRP（${curCode}）`,
      '折扣率',
      '促销权益',
      '平台 / 链接',
    ];

    const dataRows: XlsxCell[][] = rows.map((r) => {
      const bfSuffix = r.isBackfill && r.backfillWeekId
        ? `（${rangeBucketLabel(granularity, r.backfillWeekId, true)}）`
        : '';

      const priceCell: XlsxCell = (() => {
        if (r.effectivePrice == null) return '当期无价';
        if (dualOn && r.effectiveAltPrice != null) {
          return `${formatPrice(r.effectivePrice, currency)} / ${formatPrice(r.effectiveAltPrice, altCurrency)}${bfSuffix}`;
        }
        if (bfSuffix) {
          return `${formatPrice(r.effectivePrice, currency)}${bfSuffix}`;
        }
        return { v: r.effectivePrice, f: 'num' };
      })();

      const rrpCell: XlsxCell = (() => {
        if (r.effectiveRrp == null) return '—';
        if (dualOn && r.effectiveAltRrp != null) {
          return `${formatPrice(r.effectiveRrp, currency)} / ${formatPrice(r.effectiveAltRrp, altCurrency)}`;
        }
        return { v: r.effectiveRrp, f: 'num' };
      })();

      const discCell: XlsxCell = r.discount != null ? { v: r.discount, f: 'pct' } : '—';
      const offerCell: XlsxCell = r.offerFullText || '—';
      const platCell: XlsxCell = r.platform && r.url
        ? { v: r.platform, l: r.url }
        : r.url
          ? { v: '商品页', l: r.url }
          : r.platform || '—';

      return [
        r.brandLabel,
        r.productName,
        r.configLabel || '—',
        priceCell,
        rrpCell,
        discCell,
        offerCell,
        platCell,
      ];
    });

    downloadXlsx(
      [
        {
          name: '价格摆位明细',
          rows: [headers, ...dataRows],
          widths: [14, 28, 16, dualOn ? 24 : 15, dualOn ? 22 : 14, 12, 34, 18],
          headerRows: 1,
        },
      ],
      filename,
    );
    markExported();
    trackAnalyticsEvent({ type: 'export', page: 'dashboard', country: getCurrentCountry(), detail: filename });
  };

  const thStyle = (align: 'left' | 'right', extra?: CSSProperties): CSSProperties => ({
    position: 'sticky',
    top: 0,
    zIndex: 2,
    padding: '8px 10px',
    textAlign: align,
    fontSize: 11.5,
    fontWeight: 500,
    color: color.mute,
    background: color.canvasSoft,
    borderBottom: `1px solid ${color.hairlineStrong}`,
    whiteSpace: 'nowrap',
    ...extra,
  });

  const tdStyle = (
    align: 'left' | 'right',
    rowMissing: boolean,
    topBorder?: string,
    extra?: CSSProperties,
  ): CSSProperties => ({
    padding: '8px 10px',
    textAlign: align,
    verticalAlign: 'middle',
    fontSize: 12.5,
    lineHeight: '18px',
    color: rowMissing ? color.mute : color.body,
    background: rowMissing ? color.canvasSoft : color.canvas,
    borderTop: topBorder,
    borderBottom: `1px solid ${color.hairline}`,
    ...extra,
  });

  const renderPricePair = (
    val: number | null,
    altVal: number | null,
    opts: { bold?: boolean; muted?: boolean },
  ): JSX.Element => {
    if (val == null) {
      return <span className="tnum" style={{ color: color.hairlineStrong }}>—</span>;
    }
    const primaryStr = formatPrice(val, currency);
    const showAlt = dualOn && altVal != null;
    const altStr = showAlt ? formatPrice(altVal, altCurrency) : null;
    return (
      <span
        className="tnum"
        style={{
          display: 'inline-flex',
          alignItems: 'baseline',
          whiteSpace: 'nowrap',
          fontWeight: opts.bold ? 600 : 400,
          color: opts.muted ? color.mute : opts.bold ? color.ink : color.body,
        }}
      >
        <span>{primaryStr}</span>
        {altStr && (
          <>
            <span aria-hidden style={{ color: color.mute, fontWeight: 400, whiteSpace: 'pre' }}>
              {' / '}
            </span>
            <span
              className="tnum"
              style={{
                fontWeight: opts.bold ? 500 : 400,
                color: opts.muted ? color.mute : color.body,
              }}
            >
              {altStr}
            </span>
          </>
        )}
      </span>
    );
  };

  return (
    <div data-testid="placement-detail-table">
      {/* 顶栏：左侧标题 + 时点标签 + 可选历史补全徽标；右侧仅独立双币开关 + 导出 Excel */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontSize: fontSize.displaySm, fontWeight: 600, color: color.ink }}>
          价格摆位明细
        </h2>
        <span
          data-testid="placement-detail-period"
          className="tnum"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            height: 22,
            padding: '0 8px',
            borderRadius: radius.pill,
            background: color.canvasSoft,
            border: `1px solid ${color.hairline}`,
            fontSize: fontSize.caption,
            fontWeight: 500,
            color: color.body,
            whiteSpace: 'nowrap',
          }}
        >
          {pointBadgeText}
        </span>
        {backfillCount > 0 && (
          <span
            data-testid="placement-detail-backfill-pill"
            className="tnum"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              height: 22,
              padding: '0 8px',
              borderRadius: radius.pill,
              background: selectSoft,
              color: selectSoftInk,
              fontSize: fontSize.caption,
              fontWeight: 500,
              whiteSpace: 'nowrap',
            }}
          >
            含历史补全（{backfillCount} 款）
          </span>
        )}
        <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="placement-detail-dual-currency"
            aria-label="美金 / 本币双币显示"
            aria-pressed={dualOn}
            disabled={localCcyIsUsd}
            title={
              localCcyIsUsd
                ? '当前国家本币即为 USD，无需双币并列'
                : '明细表独立双币并列显示（不影响上方摆位图）'
            }
            className={localCcyIsUsd ? undefined : 'lpl-only-main'}
            onClick={() => {
              if (localCcyIsUsd) return;
              setDualPref((v) => !v);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              height: 24,
              padding: '0 6px',
              borderRadius: radius.control,
              border: 'none',
              background: 'transparent',
              color: localCcyIsUsd ? color.mute : dualOn ? color.ink : color.body,
              font: 'inherit',
              fontSize: fontSize.caption,
              fontWeight: 500,
              lineHeight: '14px',
              cursor: localCcyIsUsd ? 'not-allowed' : 'pointer',
              opacity: localCcyIsUsd ? 0.55 : undefined,
              whiteSpace: 'nowrap',
              flexShrink: 0,
              transition: 'background-color 140ms ease, color 140ms ease',
            }}
          >
            <span
              aria-hidden
              style={{
                width: 13,
                height: 13,
                borderRadius: 4,
                border: `1.5px solid ${localCcyIsUsd ? color.hairline : dualOn ? selectAccent : color.hairlineStrong}`,
                background: localCcyIsUsd ? color.canvasSoft : dualOn ? selectAccent : color.canvas,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxSizing: 'border-box',
                flexShrink: 0,
                transition: 'border-color 140ms ease, background-color 140ms ease',
              }}
            >
              {dualOn && !localCcyIsUsd && (
                <svg width="8.5" height="8.5" viewBox="0 0 10 10" fill="none" aria-hidden>
                  <path
                    d="M2 5.2L4.2 7.4L8.2 2.8"
                    stroke={color.onPrimary}
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </span>
            <span>美金 / 本币</span>
          </button>
          <Button
            size="small"
            icon={<DownloadOutlined />}
            onClick={onExport}
            data-testid="placement-detail-export"
          >
            {exported ? '已导出' : '导出 Excel'}
          </Button>
        </span>
      </div>

      {/* 单时点快照表体 */}
      <div
        style={{
          overflowX: 'auto',
          overflowY: 'auto',
          maxHeight: 'min(76vh, 840px)',
          border: `1px solid ${color.hairline}`,
          borderRadius: radius.control,
        }}
      >
        {rows.length === 0 ? (
          <div data-testid="placement-detail-empty" style={{ padding: '14px 10px', fontSize: 12, color: color.mute }}>
            已选产品均已隐藏
          </div>
        ) : (
          <table
            aria-label="价格摆位明细"
            style={{
              width: '100%',
              borderCollapse: 'separate',
              borderSpacing: 0,
              minWidth: dualOn ? 960 : 840,
            }}
          >
            <thead>
              <tr>
                <th scope="col" style={thStyle('left', { minWidth: 92 })}>品牌</th>
                <th scope="col" style={thStyle('left', { minWidth: 180 })}>产品</th>
                <th scope="col" style={thStyle('left', { minWidth: 108 })}>配置</th>
                <th scope="col" style={thStyle('right', { minWidth: dualOn ? 184 : 128 })}>折后价</th>
                <th scope="col" style={thStyle('right', { minWidth: dualOn ? 164 : 104 })}>RRP</th>
                <th scope="col" style={thStyle('right', { minWidth: 76 })}>折扣率</th>
                <th scope="col" style={thStyle('left', { minWidth: 180, maxWidth: 280 })}>促销权益</th>
                <th scope="col" style={thStyle('left', { minWidth: 112 })}>平台 / 链接</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, idx) => {
                const prev = idx > 0 ? rows[idx - 1] : null;
                const entersMissing = r.isMissing && prev != null && !prev.isMissing;
                const brandChanged = !r.isMissing && prev != null && !prev.isMissing && prev.brandOrder !== r.brandOrder;
                const topBorder = entersMissing
                  ? `1px solid ${color.hairlineStrong}`
                  : brandChanged
                    ? `1px solid ${color.hairline}`
                    : undefined;
                const backfillLabel = r.isBackfill && r.backfillWeekId
                  ? rangeBucketLabel(granularity, r.backfillWeekId, true)
                  : null;
                const discWarn = r.discount != null ? discountBadgeOf(r.discount).warn : false;

                return (
                  <tr
                    key={r.rowKey}
                    data-testid="placement-detail-row"
                    data-missing={r.isMissing ? 'true' : undefined}
                    data-backfill={r.isBackfill ? 'true' : undefined}
                  >
                    <td style={tdStyle('left', r.isMissing, topBorder, { whiteSpace: 'nowrap' })}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <BrandDot brand={r.brand} size={7} />
                        <span style={{ color: r.isMissing ? color.mute : color.body, fontWeight: 500 }}>
                          {r.brandLabel}
                        </span>
                      </span>
                    </td>
                    <td style={tdStyle('left', r.isMissing, topBorder)}>
                      <span
                        data-testid="placement-detail-prod-name"
                        title={r.productName}
                        style={{
                          fontWeight: 600,
                          color: r.isMissing ? color.mute : color.ink,
                          display: '-webkit-box',
                          WebkitBoxOrient: 'vertical',
                          WebkitLineClamp: 2,
                          overflow: 'hidden',
                          overflowWrap: 'anywhere',
                        }}
                      >
                        {r.productName}
                      </span>
                    </td>
                    <td
                      className="tnum"
                      style={tdStyle('left', r.isMissing, topBorder, { fontSize: 12, color: r.isMissing ? color.mute : color.body })}
                    >
                      {r.configLabel || <span style={{ color: color.hairlineStrong }}>—</span>}
                    </td>
                    <td style={tdStyle('right', r.isMissing, topBorder, { whiteSpace: 'nowrap' })}>
                      {r.effectivePrice != null ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
                          {renderPricePair(r.effectivePrice, r.effectiveAltPrice, {
                            bold: true,
                            muted: !rrpOnly && r.isBackfill,
                          })}
                          {!rrpOnly && backfillLabel && (
                            <span
                              data-testid="placement-detail-backfill-tag"
                              className="tnum"
                              title={`当期无采价，沿用最近有价期 ${backfillLabel}`}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                padding: '0 5px',
                                height: 18,
                                borderRadius: radius.pill,
                                background: color.canvasSoft2,
                                border: `1px solid ${color.hairline}`,
                                fontSize: 10.5,
                                fontWeight: 500,
                                color: color.mute,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {backfillLabel}
                            </span>
                          )}
                        </span>
                      ) : (
                        <span
                          data-testid="placement-detail-missing-price"
                          style={{ fontSize: 12, color: color.mute }}
                        >
                          当期无价
                        </span>
                      )}
                    </td>
                    <td style={tdStyle('right', r.isMissing, topBorder, { whiteSpace: 'nowrap' })}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
                        {renderPricePair(r.effectiveRrp, r.effectiveAltRrp, {
                          bold: rrpOnly,
                          muted: r.isMissing || (rrpOnly && r.isBackfill),
                        })}
                        {rrpOnly && backfillLabel && r.effectiveRrp != null && (
                          <span
                            data-testid="placement-detail-backfill-tag"
                            className="tnum"
                            title={`当期无采价，沿用最近有价期 ${backfillLabel}`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              padding: '0 5px',
                              height: 18,
                              borderRadius: radius.pill,
                              background: color.canvasSoft2,
                              border: `1px solid ${color.hairline}`,
                              fontSize: 10.5,
                              fontWeight: 500,
                              color: color.mute,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {backfillLabel}
                          </span>
                        )}
                      </span>
                    </td>
                    <td style={tdStyle('right', r.isMissing, topBorder, { whiteSpace: 'nowrap' })}>
                      {r.discount != null ? (
                        <span
                          className="tnum"
                          style={{
                            fontWeight: 500,
                            color: r.isMissing ? color.mute : discWarn ? color.attentionInk : color.body,
                          }}
                        >
                          {fmtPct(r.discount)}
                        </span>
                      ) : (
                        <span className="tnum" style={{ color: color.hairlineStrong }}>—</span>
                      )}
                    </td>
                    <td style={tdStyle('left', r.isMissing, topBorder, { maxWidth: 280 })}>
                      {r.offerItems.length > 0 ? (
                        <Tooltip
                          styles={{ root: { maxWidth: 380 } }}
                          title={
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              {r.offerItems.map((it) => (
                                <div key={it.kind} style={{ wordBreak: 'break-word' }}>
                                  <span style={{ opacity: 0.78 }}>{it.label}：</span>
                                  <span>{it.detail || it.text}</span>
                                  {it.note ? <span style={{ opacity: 0.72 }}>（{it.note}）</span> : null}
                                </div>
                              ))}
                            </div>
                          }
                        >
                          <span
                            data-testid="placement-detail-offer"
                            style={{
                              display: '-webkit-box',
                              WebkitBoxOrient: 'vertical',
                              WebkitLineClamp: 2,
                              overflow: 'hidden',
                              fontSize: 11.5,
                              lineHeight: '16px',
                              color: r.isMissing ? color.mute : color.body,
                              wordBreak: 'break-word',
                              overflowWrap: 'anywhere',
                            }}
                          >
                            {r.offerItems
                              .map((it) => `${it.label}：${it.detail || it.text}`)
                              .join('；')}
                          </span>
                        </Tooltip>
                      ) : (
                        <span style={{ color: color.hairlineStrong }}>—</span>
                      )}
                    </td>
                    <td style={tdStyle('left', r.isMissing, topBorder, { whiteSpace: 'nowrap' })}>
                      {r.url ? (
                        <a
                          href={r.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid="placement-detail-link"
                          title={r.platform ? `${r.platform} · 打开商品链接` : '打开商品链接'}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontSize: 12,
                            color: color.link,
                            textDecoration: 'underline',
                            textUnderlineOffset: 2,
                          }}
                        >
                          <span>{r.platform || '商品页'}</span>
                          <ExportOutlined aria-hidden style={{ fontSize: 10 }} />
                        </a>
                      ) : r.platform ? (
                        <span style={{ fontSize: 12, color: r.isMissing ? color.mute : color.body }}>
                          {r.platform}
                        </span>
                      ) : (
                        <span style={{ color: color.hairlineStrong }}>—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
