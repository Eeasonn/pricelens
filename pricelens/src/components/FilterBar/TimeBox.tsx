// ============================================================
// 顶部筛选条 · 时间筛选簇（2026-11-13 Eason 时间筛选单值化）：包装 XBrush 导出的
// TimeRangeCluster（最晚时间单值选择器）。旧「自动时间/回到自动」按钮与
// 「已固定时间范围」提示条随自动概念一并退役——最早时间由看板底部时间拖块
// 控制，最晚时间在此单值选定；手动选定 = 固定时间范围（adaptive 置 false，
// 不再跟随产品的默认近段窗口），口径切换/重置视图时回落默认。
// 桶枚举与 dataBucketRange/enumerateBuckets 同口径（价格看板与量价看板共用
// 本入口，FilterBar showTime 时渲染在币种右侧）。
// ============================================================
import dayjs, { type Dayjs } from 'dayjs';
import { CalendarOutlined, ReloadOutlined } from '@ant-design/icons';
import { ConfigProvider, DatePicker, Segmented } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { cloneElement, isValidElement, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { dimTime } from '../../data';
import { weeklyPriceProvenanceOf } from '../../dataModel/priceProvenance';
import type { AggMode, Granularity, Industry } from '../../dataModel/types';
import { dataBucketRange, defaultTailBuckets, enumerateBuckets, type Bucket } from '../../chart/PriceTrend/helpers';
import { useFilters } from '../../state/FiltersContext';
import { useConfigVersion } from '../../state/benchmark';
import { useNarrowViewport } from '../../state/useNarrowViewport';
import { color, font, fontSize, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';
import { FILTER_BAR_CONTROL_H, filterBarRowTheme } from './index';
import { bucketIdOfDate, convertRangeBuckets, dateOfBucket } from './timeUtils';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;

export interface ScopeBucketCoverage {
  fromId: string;
  toId: string;
  isPartial: boolean;
  coveredBucketIds: ReadonlySet<string>;
}

/** 解析当前「国家 × 产业」在目标时间粒度下的有价覆盖桶集合（用于对短历史国家弱化标注无数据时段） */
export function scopeBucketCoverageOf(
  countryCode: string,
  industry: Industry,
  granularity: Granularity,
  buckets: readonly Bucket[],
): ScopeBucketCoverage | null {
  if (!buckets.length) return null;
  const prov = weeklyPriceProvenanceOf({ countryCode, industry });
  if (!prov.coverage) return null;
  const fromWeek = prov.coverage.from.replace('-W', '');
  const toWeek = prov.coverage.to.replace('-W', '');
  let fromId = fromWeek;
  let toId = toWeek;
  const covered = new Set<string>();
  if (granularity === 'week') {
    for (const b of buckets) {
      if (b.id >= fromWeek && b.id <= toWeek) covered.add(b.id);
    }
  } else {
    const matchedRows = dimTime.filter((r) => r.week_id >= fromWeek && r.week_id <= toWeek);
    if (matchedRows.length > 0) {
      const ids = matchedRows
        .map((r) => (granularity === 'month' ? r.month_id : r.quarter_id))
        .sort();
      fromId = ids[0];
      toId = ids[ids.length - 1];
      const allowedSet = new Set(ids);
      for (const b of buckets) {
        if (allowedSet.has(b.id) || (b.id >= fromId && b.id <= toId)) covered.add(b.id);
      }
    } else {
      const conv = convertRangeBuckets(fromWeek, toWeek, 'week', granularity);
      fromId = conv.start;
      toId = conv.end;
      for (const b of buckets) {
        if (b.id >= fromId && b.id <= toId) covered.add(b.id);
      }
    }
  }
  const isPartial = buckets.some((b) => !covered.has(b.id));
  return { fromId, toId, isPartial, coveredBucketIds: covered };
}

/** 单值选定的状态机（纯函数，测试锁定）：起点保持（由拖块控制）；起点越界
 *  （> 新终点）时，若传入前次终点 rangeEnd 则按原窗口跨度（prevEndIdx - startIdx）同步前移起点，
 *  未传 rangeEnd（旧 3 参单测）则一并钉到终点（起点 ≤ 终点不变式）。恒带 adaptive:false =
 *  手动固定时间范围（退出跟随产品的默认近段窗口）。 */
export function endChangePatch(
  rangeStart: string,
  buckets: Bucket[],
  nextEnd: string,
  rangeEnd?: string,
): { adaptive: false; rangeStart?: string; rangeEnd: string } | null {
  const endIdx = buckets.findIndex((b) => b.id === nextEnd);
  if (endIdx < 0) return null;
  const startIdx = buckets.findIndex((b) => b.id === rangeStart);
  if (startIdx >= 0 && startIdx > endIdx) {
    const prevEndIdx = rangeEnd != null ? buckets.findIndex((b) => b.id === rangeEnd) : -1;
    const span = prevEndIdx >= startIdx ? prevEndIdx - startIdx : 0;
    const nextStartIdx = Math.max(0, endIdx - span);
    return { adaptive: false, rangeStart: buckets[nextStartIdx].id, rangeEnd: nextEnd };
  }
  return { adaptive: false, rangeEnd: nextEnd };
}

function formatBucketLabel(id: string, granularity: Granularity): string {
  if (granularity === 'week' && /^\d{6}$/.test(id)) return `${id.slice(0, 4)}W${id.slice(4)}`;
  if (granularity === 'month' && /^\d{6}$/.test(id)) return `${id.slice(0, 4)}-${id.slice(4)}`;
  return id;
}

export default function TimeBox() {
  const { state, actions } = useFilters();
  const configVersion = useConfigVersion();
  // 全集桶 = 枚举基准（与看板同款：dataBucketRange 定全集、enumerateBuckets 出序列）
  const [dataStart, dataEnd] = useMemo(() => dataBucketRange(state.granularity), [state.granularity, configVersion]);
  const buckets: Bucket[] = useMemo(
    () => enumerateBuckets(state.granularity, dataStart, dataEnd),
    [state.granularity, dataStart, dataEnd, configVersion],
  );
  const bucketSet = useMemo(() => new Set(buckets.map((b) => b.id)), [buckets]);
  const scopeCoverage = useMemo(
    () => scopeBucketCoverageOf(state.countryCode, state.industry, state.granularity, buckets),
    [state.countryCode, state.industry, state.granularity, buckets, configVersion],
  );
  // 当前最晚桶（选择器的值）；持久化/链接携带的坏 id 回落数据末端
  const endId = useMemo(() => {
    const i = buckets.findIndex((b) => b.id === state.rangeEnd);
    return i >= 0 ? buckets[i].id : buckets[buckets.length - 1]?.id ?? state.rangeEnd;
  }, [buckets, state.rangeEnd]);

  const narrow = useNarrowViewport();
  const singlePoint = state.viewMode === 'columns' && state.columns.layout === 'placement';
  const granularity = state.granularity;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [rangeOpen, setRangeOpen] = useState(false);
  const rangeOpenRef = useRef(false);
  rangeOpenRef.current = rangeOpen;
  const pressOpenRef = useRef(false);
  const justPickedAtRef = useRef(0);
  const n = buckets.length;

  useEffect(() => {
    if (!rangeOpen) return undefined;
    const onDocPointerDown = (e: PointerEvent): void => {
      const path = (e.composedPath?.() ?? []) as Node[];
      const inPopup = path.some((n2) => n2 instanceof Element && n2.classList.contains('xbrush-range-popup'));
      const root = rootRef.current;
      if (inPopup || (root !== null && path.includes(root))) return;
      setRangeOpen(false);
    };
    const onDocKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setRangeOpen(false);
    };
    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onDocKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onDocKeyDown, true);
    };
  }, [rangeOpen]);

  useEffect(() => {
    if (!rangeOpen || !narrow) return undefined;
    const fit = (): void => {
      const popup = document.querySelector<HTMLElement>('.xbrush-range-popup');
      if (!popup) return;
      const rect = popup.getBoundingClientRect();
      const left = parseFloat(popup.style.left || '0');
      if (rect.left < 8) popup.style.left = `${left + (8 - rect.left)}px`;
      else if (rect.right > window.innerWidth - 8) popup.style.left = `${left - (rect.right - (window.innerWidth - 8))}px`;
    };
    const frame = window.requestAnimationFrame(fit);
    return () => window.cancelAnimationFrame(frame);
  }, [rangeOpen, narrow, granularity]);

  const granularityLabel: Record<Granularity, string> = { week: '周', month: '月', quarter: '季' };
  useEffect(() => {
    const inputs = rootRef.current?.querySelectorAll<HTMLInputElement>('.xbrush-range-picker input');
    if (!inputs) return;
    inputs[0]?.setAttribute('aria-label', `${singlePoint ? '摆位时点' : '最晚时间'}（${granularityLabel[granularity]}）`);
  });

  if (n === 0) return null;

  const pickerMode: 'week' | 'month' | 'quarter' = granularity;
  const pickerValue = dayjs(dateOfBucket(endId, granularity) ?? dateOfBucket(buckets[n - 1].id, granularity) ?? new Date());
  const pickerFormat = (value: Dayjs): string => formatBucketLabel(bucketIdOfDate(value.toDate(), granularity), granularity);
  const disabledDate = (value: Dayjs): boolean => {
    const id = bucketIdOfDate(value.toDate(), granularity);
    return !bucketSet.has(id);
  };
  const onPickerChange = (value: Dayjs | null): void => {
    if (!value) return;
    const nextEnd = bucketIdOfDate(value.toDate(), granularity);
    const patch = endChangePatch(state.rangeStart, buckets, nextEnd, endId);
    if (patch) actions.set(patch);
    justPickedAtRef.current = Date.now();
    const active = document.activeElement;
    if (active instanceof HTMLElement && rootRef.current?.contains(active)) active.blur();
    setRangeOpen(false);
  };
  const handleOpenChange = (open: boolean): void => {
    if (open && Date.now() - justPickedAtRef.current < 350) return;
    setRangeOpen(open);
  };
  const resetToAdaptive = (): void => {
    if (!buckets.length) return;
    const tailLen = defaultTailBuckets(granularity);
    const covEndIdx = scopeCoverage ? buckets.findIndex((b) => b.id === scopeCoverage.toId) : -1;
    const endIdx = covEndIdx >= 0 ? covEndIdx : n - 1;
    const covStartIdx = scopeCoverage ? buckets.findIndex((b) => b.id === scopeCoverage.fromId) : -1;
    const minStartIdx = covStartIdx >= 0 && covStartIdx <= endIdx ? covStartIdx : 0;
    const startIdx = Math.max(minStartIdx, endIdx - (tailLen - 1));
    actions.set({
      adaptive: true,
      rangeStart: buckets[startIdx].id,
      rangeEnd: buckets[endIdx].id,
    });
    justPickedAtRef.current = Date.now();
    setRangeOpen(false);
  };

  const renderCell = (
    current: string | number | Dayjs,
    info: { type: string; originNode: ReactNode },
  ): ReactNode => {
    if (!scopeCoverage?.isPartial || typeof current === 'string' || typeof current === 'number') {
      return info.originNode;
    }
    const relevantType =
      (granularity === 'week' && (info.type === 'week' || info.type === 'date'))
      || (granularity === 'month' && info.type === 'month')
      || (granularity === 'quarter' && info.type === 'quarter');
    if (!relevantType) return info.originNode;
    const id = bucketIdOfDate(current.toDate(), granularity);
    if (!bucketSet.has(id) || scopeCoverage.coveredBucketIds.has(id)) {
      return info.originNode;
    }
    const labelWithNoData = `${formatBucketLabel(id, granularity)}（无数据）`;
    if (isValidElement(info.originNode)) {
      const el = info.originNode as ReactElement<{
        style?: CSSProperties;
        title?: string;
        'aria-label'?: string;
        'data-out-of-coverage'?: string;
        'data-bucket-id'?: string;
      }>;
      return cloneElement(el, {
        style: { ...(el.props.style ?? {}), color: color.hairlineStrong },
        title: labelWithNoData,
        'aria-label': labelWithNoData,
        'data-out-of-coverage': 'true',
        'data-bucket-id': id,
      });
    }
    return (
      <span
        data-out-of-coverage="true"
        data-bucket-id={id}
        title={labelWithNoData}
        aria-label={labelWithNoData}
        style={{ color: color.hairlineStrong }}
      >
        {info.originNode}
      </span>
    );
  };

  const renderPickerPanel = (panel: ReactNode): ReactNode => (
    <div style={{ display: 'flex', flexDirection: 'column', maxWidth: narrow ? 'calc(100vw - 16px)' : undefined }}>
      <div style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 10px 6px', borderBottom: `1px solid ${color.hairline}` }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ color: color.body, fontSize: fontSize.caption, fontWeight: 600 }}>
            {singlePoint ? '摆位时点' : '最晚时间'}（{granularityLabel[granularity]}）
          </span>
          {!state.adaptive && (
            <button
              type="button"
              data-testid="timebox-reset-adaptive"
              aria-label="回到最新"
              onClick={resetToAdaptive}
              style={{
                height: 22,
                padding: '0 8px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                borderRadius: radius.control,
                border: `1px solid ${selectAccent}`,
                background: selectSoft,
                color: selectSoftInk,
                font: 'inherit',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              <ReloadOutlined aria-hidden style={{ fontSize: 10 }} />
              <span>回到最新</span>
            </button>
          )}
        </div>
        {granularity !== 'week' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ color: color.body, fontSize: fontSize.caption, fontWeight: 600 }}>聚合方式</span>
            <Segmented
              size={narrow ? 'middle' : 'small'}
              aria-label="价格聚合方式"
              value={state.agg ?? 'avg'}
              options={[{ label: '平均价', value: 'avg' }, { label: '最低价', value: 'min' }]}
              onChange={(value) => actions.set({ agg: value as AggMode })}
            />
            <span style={{ color: color.mute, fontSize: 11 }}>按周聚合</span>
          </div>
        )}
        {!singlePoint && (
          <div style={{ color: color.mute, fontSize: 11, lineHeight: '16px' }}>
            选最晚时间；更早范围用看板底部时间轨的最早时间拖柄向左拉
          </div>
        )}
        {scopeCoverage?.isPartial && scopeCoverage.fromId && (
          <div
            data-testid="timebox-coverage-note"
            className="tnum"
            style={{ ...NUM, color: color.mute, fontSize: 11, lineHeight: '16px' }}
          >
            当前国家有数据：{formatBucketLabel(scopeCoverage.fromId, granularity)} – {formatBucketLabel(scopeCoverage.toId, granularity)}（浅色时段无数据）
          </div>
        )}
      </div>
      {panel}
    </div>
  );

  const endOutOfCoverage = Boolean(scopeCoverage?.isPartial && !scopeCoverage.coveredBucketIds.has(endId));

  // 桌面定宽不抢位（2026-11-13 Eason：所有筛选器保持一行、时间筛选器收窄）；窄屏仍拉满当前行，避免选择器被裁切
  return (
    <div
      title={endOutOfCoverage ? `${formatBucketLabel(endId, granularity)}（无数据）` : undefined}
      style={{ flex: narrow ? '1 1 100%' : '0 0 auto', minWidth: 0 }}
    >
      <div
        ref={rootRef}
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: narrow ? 'stretch' : 'center',
          flexDirection: narrow ? 'column' : 'row',
          gap: 6,
          minWidth: 0,
          width: narrow ? '100%' : undefined,
        }}
      >
        <span
          onPointerDown={(e) => {
            if (!e.currentTarget.contains(e.target as Node)) return;
            pressOpenRef.current = rangeOpenRef.current;
          }}
          onClick={(e) => {
            if (!e.currentTarget.contains(e.target as Node)) return;
            if (pressOpenRef.current) setRangeOpen(false);
            else setRangeOpen(true);
          }}
          style={{ display: 'contents' }}
        >
          <ConfigProvider locale={zhCN} theme={filterBarRowTheme}>
            <DatePicker
              key={pickerMode}
              aria-label="最晚时间筛选器"
              className="xbrush-range-picker"
              classNames={{ popup: { root: 'xbrush-range-popup' } }}
              value={pickerValue}
              picker={pickerMode}
              format={pickerFormat}
              suffixIcon={<CalendarOutlined style={{ color: color.mute }} />}
              allowClear={false}
              inputReadOnly
              disabledDate={disabledDate}
              cellRender={renderCell}
              open={rangeOpen}
              onOpenChange={handleOpenChange}
              onChange={onPickerChange}
              panelRender={renderPickerPanel}
              placement="bottomRight"
              transitionName=""
              getPopupContainer={() => rootRef.current ?? document.body}
              style={{
                minWidth: 0,
                flex: narrow ? '1 1 auto' : '0 0 132px',
                width: narrow ? '100%' : 132,
                height: narrow ? 44 : FILTER_BAR_CONTROL_H,
              }}
            />
          </ConfigProvider>
        </span>
        {!state.adaptive && (
          <button
            type="button"
            data-testid="timebox-inline-reset"
            aria-label="回到最新时间范围"
            title="已锁定手动时间范围 · 点击回到最新"
            onClick={(e) => {
              e.stopPropagation();
              resetToAdaptive();
            }}
            style={{
              width: narrow ? '100%' : FILTER_BAR_CONTROL_H,
              height: narrow ? 32 : FILTER_BAR_CONTROL_H,
              padding: narrow ? '0 8px' : 0,
              flexShrink: 0,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              borderRadius: radius.control,
              border: `1px solid ${selectAccent}`,
              background: selectSoft,
              color: selectSoftInk,
              font: 'inherit',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <ReloadOutlined aria-hidden style={{ fontSize: 11 }} />
            {narrow && <span>回到最新</span>}
          </button>
        )}
      </div>
    </div>
  );
}
