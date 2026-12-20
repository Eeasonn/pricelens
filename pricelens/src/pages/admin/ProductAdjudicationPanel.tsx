// ============================================================
// 价格明细 · 按「国家 × 产品」主视角快速清洗工作台（2026-12-12）：
//  · 将多周多候选/异常按 (国家 × 产业 × 品牌 × 型号 × 6维规格 × 平台) 聚合，
//    左栏待洗产品队列（J / K 切换），右栏全周多轨走势 SVG + 周×候选矩阵。
//  · 支持整品一键锁定单条颜色/店铺轨道、一键最平滑颜色连贯推荐、逐周点击微调，
//    点击「确认整品采信并切下一款」一次原子提交并支持即时撤销。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { Alert, App, Button, Checkbox, Empty, Input, Popconfirm, Select, Spin, Tooltip } from 'antd';
import {
  CheckCircleOutlined,
  CheckOutlined,
  ReloadOutlined,
  SearchOutlined,
  SwapOutlined,
  ToolOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import { dimChannel, dimRegion } from '../../data';
import RegionCountrySelect, { buildRegionOptions } from '../../components/FilterBar/RegionCountrySelect';
import { useConfigVersion } from '../../state/benchmark';
import {
  adoptProductPicks,
  apiErrorText,
  fetchAdjudicationProductDetail,
  fetchAdjudicationProducts,
  refreshPack,
  writeRows,
  type AdjudicationPickPair,
  type AdjudicationProductDetailResult,
  type AdjudicationProductItem,
  type AdjudicationProductQueueKind,
  type AdjudicationProductTrack,
  type AdjudicationProductWeek,
  type AdjudicationStats,
  type TableRow,
} from '../../data/adminApi';
import { brandLabelOf, fullModelName } from '../../components/BrandMark';
import { registerLeaveGuard } from '../../state/PageContext';
import { registerReloadDirtyCheck } from '../../data/serviceMode';
import {
  color,
  errorSoft,
  errorSoftInk,
  font,
  formatLocalMoney,
  radius,
  selectAccent,
  selectSoft,
  selectSoftInk,
  space,
} from '../../theme/tokens';
import { ADMIN_INDUSTRIES } from './adminIndustries';
import { StatusTag, adminFont, formatInt, weekLabel } from './adminUi';
import type { PriceFilters } from './PriceDetailPage';

const PRODUCT_QUEUES: { key: AdjudicationProductQueueKind; label: string; redDot?: boolean }[] = [
  { key: 'all', label: '全部待洗' },
  { key: 'outlier', label: '离均值差过大', redDot: true },
  { key: 'mom', label: '环比异常' },
  { key: 'spread', label: '多候选价差' },
];

const TRACK_STROKES = [
  color.body,
  color.mute,
  color.hairlineStrong,
  color.ink,
  color.warningInk,
];

const shortWeek = (w: string): string => (/^\d{4}W\d{2}$/.test(w) ? w.slice(4) : weekLabel(w));

const fmtLocal = (v: number | null, currency: string): string => {
  if (v == null || !Number.isFinite(v)) return '—';
  const rounded = Math.round(v);
  return currency ? formatLocalMoney(rounded, currency) : rounded.toLocaleString('en-US');
};

const fmtCompactPrice = (v: number | null): string =>
  v == null || !Number.isFinite(v) ? '—' : Math.round(v).toLocaleString('en-US');

/** 默认拟采信表：以服务端当前取价 (pickedRowId) 为起点 */
function initialStagedOf(detail: AdjudicationProductDetailResult): Record<string, string> {
  const out: Record<string, string> = {};
  for (const w of detail.weeks) {
    if (w.pickedRowId) out[w.groupId] = w.pickedRowId;
  }
  return out;
}

/** 整品全周多轨 SVG：灰阶虚线显示所有颜色/店铺轨道，琥珀竖带标待决周，蓝实线实时反映当前拟采信轨迹 */
function ProductMultiTrackChart({
  detail,
  stagedPicks,
}: {
  detail: AdjudicationProductDetailResult;
  stagedPicks: Record<string, string>;
}): ReactNode {
  const { weeks, tracks, currency } = detail;

  const { allPrices, cellByGroupRow } = useMemo(() => {
    const prices: number[] = [];
    const lookup = new Map<string, number>();
    for (const tr of tracks) {
      for (const cell of Object.values(tr.cells)) {
        if (Number.isFinite(cell.price) && cell.price > 0) {
          prices.push(cell.price);
          lookup.set(`${cell.groupId}|${cell.rowId}`, cell.price);
        }
      }
    }
    return { allPrices: prices, cellByGroupRow: lookup };
  }, [tracks]);

  if (!weeks.length || !allPrices.length) {
    return (
      <div style={{ padding: `${space.md}px 0`, fontSize: adminFont.body, color: color.mute }}>
        暂无该产品的历史价格轨迹
      </div>
    );
  }

  const W = 820;
  const H = 204;
  const PAD_L = 64;
  const PAD_R = 22;
  const PAD_T = 16;
  const PAD_B = 28;
  let rawMin = allPrices[0];
  let rawMax = allPrices[0];
  for (let i = 1; i < allPrices.length; i += 1) {
    const v = allPrices[i];
    if (v < rawMin) rawMin = v;
    if (v > rawMax) rawMax = v;
  }
  const span = Math.max(rawMax - rawMin, rawMin * 0.1, 10);
  const lo = Math.max(0, rawMin - span * 0.14);
  const hi = rawMax + span * 0.14;
  const ticks = [...new Set([lo + (hi - lo) * 0.12, (lo + hi) / 2, hi - (hi - lo) * 0.12].map((v) => Math.round(v)))];

  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const bandW = weeks.length === 1 ? 32 : Math.max(12, Math.min(28, (plotW / Math.max(weeks.length, 1)) * 0.68));
  const xInset = weeks.length === 1 ? 0 : Math.max(12, Math.ceil(bandW / 2) + 2);
  const innerW = Math.max(1, plotW - xInset * 2);
  const xOf = (idx: number): number =>
    weeks.length === 1 ? PAD_L + plotW / 2 : PAD_L + xInset + (innerW * idx) / (weeks.length - 1);
  const yOf = (val: number): number => PAD_T + plotH * (1 - (val - lo) / Math.max(1e-6, hi - lo));

  // 当前拟采信蓝线坐标
  const stagedPts: { idx: number; x: number; y: number; price: number; week: AdjudicationProductWeek }[] = [];
  let stagedPath = '';
  let prevValid = false;
  weeks.forEach((w, idx) => {
    const rid = stagedPicks[w.groupId] || w.pickedRowId;
    const price = cellByGroupRow.get(`${w.groupId}|${rid}`) ?? w.pickedPrice;
    if (price == null || !Number.isFinite(price)) {
      prevValid = false;
      return;
    }
    const x = xOf(idx);
    const y = yOf(price);
    stagedPath += `${prevValid ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)} `;
    stagedPts.push({ idx, x, y, price, week: w });
    prevValid = true;
  });

  const labelStep = weeks.length > 14 ? Math.ceil(weeks.length / 10) : 1;

  return (
    <div data-testid="prod-adj-svg-wrap" style={{ padding: `${space.md}px ${space.base}px ${space.sm}px` }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: space.sm, marginBottom: space.xs }}>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: space.md, fontSize: adminFont.note, color: color.body }}>
          <span style={{ fontSize: adminFont.title, fontWeight: 600, color: color.ink }}>全周多轨价格走势</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: selectSoftInk, fontWeight: 500 }}>
            <span style={{ width: 14, height: 2.5, background: selectAccent, borderRadius: 2, display: 'inline-block' }} />
            当前拟采信轨迹
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: color.mute }}>
            <span style={{ width: 14, borderTop: `1.5px dashed ${color.hairlineStrong}`, display: 'inline-block' }} />
            其他颜色 / 店铺候选
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: color.warningInk }}>
            <span style={{ width: 10, height: 10, borderRadius: 2, background: color.warningSoft, border: `1px solid ${color.warning}`, display: 'inline-block' }} />
            存在差异 / 异常周
          </span>
        </div>
        {currency && <span style={{ fontSize: adminFont.note, color: color.mute }}>单位：{currency}</span>}
      </div>

      <svg
        data-testid="prod-adj-svg"
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', height: H, display: 'block', fontFamily: font.family, fontVariantNumeric: 'tabular-nums' }}
        role="img"
        aria-label={`${detail.displayName} 全周多轨价格走势，共 ${weeks.length} 周`}
      >
        {/* 水平参考线 */}
        {ticks.map((tv) => {
          const y = yOf(tv);
          return (
            <g key={tv}>
              <line x1={PAD_L} x2={W - PAD_R} y1={y} y2={y} stroke={color.hairline} strokeWidth={1} />
              <text x={PAD_L - 10} y={y + 4} textAnchor="end" fontSize={11} fill={color.mute}>
                {tv.toLocaleString('en-US')}
              </text>
            </g>
          );
        })}

        {/* 待决周琥珀竖带 */}
        {weeks.map((w, idx) =>
          w.hasConflict ? (
            <rect
              key={`band-${w.groupId}`}
              x={xOf(idx) - bandW / 2}
              y={PAD_T}
              width={bandW}
              height={plotH}
              rx={4}
              fill={color.warningSoft}
              opacity={0.62}
            />
          ) : null,
        )}

        {/* 各轨道灰阶虚线 */}
        {tracks.map((tr, ti) => {
          const stroke = TRACK_STROKES[ti % TRACK_STROKES.length];
          let d = '';
          let prev = false;
          const pts: { x: number; y: number; key: string }[] = [];
          weeks.forEach((w, idx) => {
            const cell = tr.cells[w.week];
            if (!cell || !Number.isFinite(cell.price)) {
              prev = false;
              return;
            }
            const x = xOf(idx);
            const y = yOf(cell.price);
            d += `${prev ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)} `;
            pts.push({ x, y, key: cell.rowId });
            prev = true;
          });
          return (
            <g key={tr.trackKey} opacity={0.55}>
              {d && <path d={d} fill="none" stroke={stroke} strokeWidth={1.3} strokeDasharray="3 3" />}
              {pts.map((pt) => (
                <circle key={pt.key} cx={pt.x} cy={pt.y} r={2.3} fill={stroke} />
              ))}
            </g>
          );
        })}

        {/* 当前拟采信蓝实线 */}
        {stagedPath && (
          <path
            data-testid="prod-adj-staged-path"
            d={stagedPath}
            fill="none"
            stroke={selectAccent}
            strokeWidth={2.5}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {stagedPts.map((pt) => (
          <circle
            key={`sp-${pt.week.groupId}`}
            cx={pt.x}
            cy={pt.y}
            r={pt.week.hasConflict ? 4.2 : 3.2}
            fill={selectAccent}
            stroke={color.canvas}
            strokeWidth={1.5}
          >
            <title>{`${pt.week.week} · ${fmtLocal(pt.price, currency)}`}</title>
          </circle>
        ))}

        {/* X 轴周标签 */}
        {weeks.map((w, idx) => {
          const show = idx === 0 || idx === weeks.length - 1 || idx % labelStep === 0 || (w.hasConflict && weeks.length <= 16);
          if (!show) return null;
          return (
            <text
              key={`x-${w.week}`}
              x={xOf(idx)}
              y={H - 8}
              textAnchor="middle"
              fontSize={11}
              fontWeight={w.hasConflict ? 600 : 400}
              fill={w.hasConflict ? color.warningInk : color.mute}
            >
              {shortWeek(w.week)}
            </text>
          );
        })}
      </svg>
    </div>
  );
}

export default function ProductAdjudicationPanel({
  filters,
  onFiltersChange,
  countries,
  canEdit,
  reloadToken,
  onStatsReady,
  onMutated,
  onSwitchToWeekView,
  onOpenSpecGovernance,
  flushSearchRef,
  confirmDiscardStagedRef,
}: {
  filters: PriceFilters;
  onFiltersChange: (patch: Partial<PriceFilters>) => void;
  countries: { value: string; label: string }[];
  canEdit: boolean;
  reloadToken: number;
  onStatsReady?: (stats: AdjudicationStats) => void;
  onMutated: () => void | Promise<void>;
  onSwitchToWeekView: (patch?: Partial<PriceFilters>) => void;
  onOpenSpecGovernance: () => void;
  flushSearchRef?: MutableRefObject<(() => PriceFilters) | null>;
  confirmDiscardStagedRef?: MutableRefObject<((actionLabel?: string) => boolean) | null>;
}): ReactNode {
  const { message } = App.useApp();
  const configVersion = useConfigVersion();

  const [queue, setQueue] = useState<AdjudicationProductQueueKind>('all');
  const [qInput, setQInput] = useState(filters.q ?? '');
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const onFiltersChangeRef = useRef(onFiltersChange);
  onFiltersChangeRef.current = onFiltersChange;
  const onStatsReadyRef = useRef(onStatsReady);
  onStatsReadyRef.current = onStatsReady;

  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [items, setItems] = useState<AdjudicationProductItem[]>([]);
  const [counts, setCounts] = useState({ all: 0, outlier: 0, mom: 0, spread: 0, totalPendingWeeks: 0 });
  const [total, setTotal] = useState(0);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdjudicationProductDetailResult | null>(null);
  const [stagedPicks, setStagedPicks] = useState<Record<string, string>>({});
  const [activeStrategy, setActiveStrategy] = useState<string>('initial');
  const [onlyConflictWeeks, setOnlyConflictWeeks] = useState(false);

  const [commitBusy, setCommitBusy] = useState(false);
  const [doneIds, setDoneIds] = useState<Set<string>>(() => new Set());
  const [undoCtx, setUndoCtx] = useState<{ label: string; restoreRows: TableRow[] } | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const mutationBusyRef = useRef(false);

  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const doneIdsRef = useRef<Set<string>>(doneIds);
  doneIdsRef.current = doneIds;
  const detailRef = useRef<AdjudicationProductDetailResult | null>(detail);
  detailRef.current = detail;
  const qTimerRef = useRef<number>(0);
  const conflictStaleRef = useRef(false);
  const resyncAfterConflictRef = useRef<() => void>(() => {});
  const prevDetailEffectRef = useRef<{ id: string | null; token: number } | null>(null);
  const skipReloadForIdRef = useRef<string | null>(null);

  const changedWeeksCount = useMemo(() => {
    if (!detail) return 0;
    return detail.weeks.filter((w) => {
      const rid = stagedPicks[w.groupId];
      return Boolean(rid && rid !== w.pickedRowId);
    }).length;
  }, [detail, stagedPicks]);
  const changedWeeksCountRef = useRef(0);
  changedWeeksCountRef.current = changedWeeksCount;

  const confirmDiscardStaged = useCallback((actionLabel?: string): boolean => {
    const n = changedWeeksCountRef.current;
    if (n <= 0) return true;
    const promptText =
      actionLabel === 'commit-raw'
        ? `当前产品有 ${n} 周候选调整尚未点击「确认整品采信」，直接写入展示明细将不包含这些调整。确定放弃未提交调整并继续写入？`
        : `当前产品有 ${n} 周候选调整尚未点击「确认整品采信」，继续将放弃这些调整。确定继续？`;
    const ok = window.confirm(promptText);
    if (ok) {
      if (detailRef.current) {
        setStagedPicks(initialStagedOf(detailRef.current));
        setActiveStrategy('initial');
      }
      if (conflictStaleRef.current) {
        conflictStaleRef.current = false;
        resyncAfterConflictRef.current();
      }
    }
    return ok;
  }, []);

  useEffect(() => {
    if (!confirmDiscardStagedRef) return;
    confirmDiscardStagedRef.current = confirmDiscardStaged;
    return () => {
      confirmDiscardStagedRef.current = null;
    };
  }, [confirmDiscardStagedRef, confirmDiscardStaged]);

  const hasStagedChanges = changedWeeksCount > 0;
  useEffect(() => {
    if (!hasStagedChanges) return;
    const unregisterLeave = registerLeaveGuard(
      () =>
        changedWeeksCountRef.current === 0 ||
        window.confirm(
          `当前产品有 ${changedWeeksCountRef.current} 周候选调整尚未点击「确认整品采信」，继续将放弃这些调整。确定继续？`,
        ),
    );
    const unregisterDirty = registerReloadDirtyCheck(() => changedWeeksCountRef.current > 0);
    const onUnload = (e: BeforeUnloadEvent): void => {
      if (changedWeeksCountRef.current > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      unregisterLeave();
      unregisterDirty();
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [hasStagedChanges]);

  const changeFilters = useCallback(
    (patch: Partial<PriceFilters>): boolean => {
      if (!confirmDiscardStaged()) return false;
      onFiltersChangeRef.current(patch);
      return true;
    },
    [confirmDiscardStaged],
  );

  // 同步外部 filters.q
  useEffect(() => {
    setQInput(filters.q ?? '');
  }, [filters.q]);

  const countryOptions = useMemo(() => buildRegionOptions(dimRegion.filter((r) => r.enabled)), [configVersion]);
  const selectedCountryPath = useMemo(() => {
    if (!filters.国家编码) return undefined;
    const selected = dimRegion.find((r) => r.country_code === filters.国家编码);
    return selected ? [selected.region_code, selected.country_code] : [filters.国家编码];
  }, [filters.国家编码, configVersion]);

  // 搜索防抖 250ms
  useEffect(() => {
    const trimmed = qInput.trim() || undefined;
    if (trimmed === (filters.q ?? undefined)) return;
    qTimerRef.current = window.setTimeout(() => {
      if (!confirmDiscardStaged()) {
        setQInput(filtersRef.current.q ?? '');
        return;
      }
      onFiltersChangeRef.current({ q: trimmed });
    }, 250);
    return () => window.clearTimeout(qTimerRef.current);
  }, [qInput, filters.q, confirmDiscardStaged]);

  // 供父组件视图切换前同步冲刷搜索
  useEffect(() => {
    if (!flushSearchRef) return;
    flushSearchRef.current = () => {
      const next: PriceFilters = { ...filtersRef.current, q: qInput.trim() || undefined };
      onFiltersChangeRef.current({ q: next.q });
      return next;
    };
    return () => {
      flushSearchRef.current = null;
    };
  }, [flushSearchRef, qInput]);

  const platformOpts = useMemo(
    () =>
      [...new Set(dimChannel.filter((c) => !filters.国家编码 || c.country_code === filters.国家编码).map((c) => c.platform))]
        .sort()
        .map((p) => ({ value: p, label: p })),
    [filters.国家编码, configVersion],
  );

  // 加载待清洗产品队列
  const listSeqRef = useRef(0);
  const loadList = useCallback(async () => {
    const seq = ++listSeqRef.current;
    setListLoading(true);
    setListError(null);
    try {
      const res = await fetchAdjudicationProducts({
        queue,
        cc: filters.国家编码,
        industry: filters.产业,
        brand: filters.品牌,
        model: filters.型号,
        platform: filters.平台,
        q: filters.q,
        limit: 120,
      });
      if (seq !== listSeqRef.current) return;
      conflictStaleRef.current = false;
      setItems(res.items);
      setCounts(res.counts);
      setTotal(res.total);
      if (res.stats) onStatsReadyRef.current?.(res.stats);
      setSelectedId((prev) => {
        if (prev && res.items.some((it) => it.seriesId === prev && !doneIdsRef.current.has(it.seriesId))) return prev;
        const firstUndone = res.items.find((it) => !doneIdsRef.current.has(it.seriesId));
        return firstUndone?.seriesId ?? res.items[0]?.seriesId ?? null;
      });
    } catch (e) {
      if (seq !== listSeqRef.current) return;
      setListError(apiErrorText(e));
      setItems([]);
    } finally {
      if (seq === listSeqRef.current) setListLoading(false);
    }
  }, [queue, filters.国家编码, filters.产业, filters.品牌, filters.型号, filters.平台, filters.q]);

  useEffect(() => {
    void loadList();
    return () => {
      listSeqRef.current += 1;
    };
  }, [loadList, reloadToken]);

  // 加载当前选中产品的全周多轨详情
  const detailSeqRef = useRef(0);
  const loadDetail = useCallback(async (seriesId: string | null) => {
    if (!seriesId) {
      setDetail(null);
      setStagedPicks({});
      setDetailError(null);
      return;
    }
    const seq = ++detailSeqRef.current;
    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await fetchAdjudicationProductDetail(seriesId);
      if (seq !== detailSeqRef.current) return;
      conflictStaleRef.current = false;
      setDetail(res);
      setStagedPicks(initialStagedOf(res));
      setActiveStrategy('initial');
    } catch (e) {
      if (seq !== detailSeqRef.current) return;
      setDetailError(apiErrorText(e));
      setDetail(null);
    } finally {
      if (seq === detailSeqRef.current) setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    const prev = prevDetailEffectRef.current;
    const idChanged = !prev || prev.id !== selectedId;
    const tokenChanged = Boolean(prev && prev.token !== reloadToken);
    prevDetailEffectRef.current = { id: selectedId, token: reloadToken };

    if (!idChanged && tokenChanged && selectedId && skipReloadForIdRef.current === selectedId) {
      skipReloadForIdRef.current = null;
      return undefined;
    }
    if (tokenChanged) {
      skipReloadForIdRef.current = null;
    }
    void loadDetail(selectedId);
    return () => {
      detailSeqRef.current += 1;
    };
  }, [selectedId, loadDetail, reloadToken]);

  resyncAfterConflictRef.current = () => {
    void loadList();
    if (selectedIdRef.current) void loadDetail(selectedIdRef.current);
  };

  const resetStagedChanges = (): void => {
    if (detail) {
      setStagedPicks(initialStagedOf(detail));
      setActiveStrategy('initial');
    }
    if (conflictStaleRef.current) {
      conflictStaleRef.current = false;
      void loadList();
      if (selectedId) void loadDetail(selectedId);
    }
  };

  // 键盘 J / K 切换产品
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (!items.length) return;
      const t = ev.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (document.querySelector('.ant-modal-root')) return;
      if (ev.key === 'j' || ev.key === 'J' || ev.key === 'k' || ev.key === 'K') {
        ev.preventDefault();
        const cur = selectedIdRef.current;
        const idx = items.findIndex((it) => it.seriesId === cur);
        const nextIdx =
          ev.key === 'j' || ev.key === 'J'
            ? Math.min(items.length - 1, idx + 1)
            : Math.max(0, idx - 1);
        const nextId = items[nextIdx]?.seriesId ?? items[0].seriesId;
        if (nextId === cur) return;
        if (!confirmDiscardStaged()) return;
        setSelectedId(nextId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, confirmDiscardStaged]);

  const dirtyRowIds = useMemo(() => {
    const s = new Set<string>();
    if (!detail) return s;
    for (const tr of detail.tracks) {
      for (const cell of Object.values(tr.cells)) {
        if (cell.isDirty) s.add(cell.rowId);
      }
    }
    return s;
  }, [detail]);

  // 整品锁定某轨道（跳过超低脏价疑似配件候选）
  const applyLockTrack = (tr: AdjudicationProductTrack): void => {
    if (!detail) return;
    const cleanPicks: Record<string, string> = {};
    for (const [gid, rid] of Object.entries(tr.lockPicks)) {
      if (!dirtyRowIds.has(rid)) cleanPicks[gid] = rid;
    }
    setStagedPicks((prev) => ({ ...prev, ...cleanPicks }));
    setActiveStrategy(`track:${tr.trackKey}`);
  };

  // 一键最平滑颜色连贯推荐
  const applySmooth = (): void => {
    if (!detail) return;
    const cleanPicks: Record<string, string> = {};
    for (const [gid, rid] of Object.entries(detail.smoothPicks)) {
      if (!dirtyRowIds.has(rid)) cleanPicks[gid] = rid;
    }
    setStagedPicks((prev) => ({ ...prev, ...cleanPicks }));
    setActiveStrategy('smooth');
  };

  // 单周点击微调
  const pickCell = (groupId: string, rowId: string, isDirty?: boolean): void => {
    if (isDirty || dirtyRowIds.has(rowId)) return;
    setStagedPicks((prev) => ({ ...prev, [groupId]: rowId }));
    setActiveStrategy('manual');
  };

  // 单候选异常核实：当前产品无多候选差异周且未发生候选切换，但存在单候选离群/环比异常周待人工确认实价无误
  const isSingleCandidateConfirm = useMemo(() => {
    if (!detail || changedWeeksCount > 0) return false;
    const hasMultiConflict = detail.weeks.some((w) => w.candidateCount > 1 && (w.hasConflict || w.hasSpread));
    if (hasMultiConflict) return false;
    return detail.weeks.some(
      (w) => w.anomalyKinds.includes('outlier') || w.anomalyKinds.includes('mom') || w.hasConflict,
    );
  }, [detail, changedWeeksCount]);

  const resolveActiveRowIdForWeek = useCallback(
    (w: AdjudicationProductWeek): string => {
      const direct = stagedPicks[w.groupId] || w.pickedRowId;
      if (direct && !dirtyRowIds.has(direct)) return direct;
      for (const tr of detail?.tracks ?? []) {
        const c = tr.cells[w.week];
        if (c && !c.isDirty && !dirtyRowIds.has(c.rowId)) return c.rowId;
      }
      return '';
    },
    [detail, stagedPicks, dirtyRowIds],
  );

  // 计算将提交的采信清单（仅未采信周或用户实际改动过的周；单候选异常确认时支持兜底提交异常周当前候选排空队列）
  const pendingCommitPicks = useMemo<AdjudicationPickPair[]>(() => {
    if (!detail) return [];
    const out: AdjudicationPickPair[] = [];
    for (const w of detail.weeks) {
      const targetRowId = resolveActiveRowIdForWeek(w);
      if (!targetRowId) continue;
      if (targetRowId !== w.pickedRowId || !w.hasAdopted) {
        out.push({ groupId: w.groupId, rowId: targetRowId });
      }
    }
    if (out.length === 0 && isSingleCandidateConfirm) {
      for (const w of detail.weeks) {
        if (!(w.anomalyKinds.includes('outlier') || w.anomalyKinds.includes('mom') || w.hasConflict)) continue;
        const targetRowId = resolveActiveRowIdForWeek(w);
        if (targetRowId) out.push({ groupId: w.groupId, rowId: targetRowId });
      }
    }
    return out;
  }, [detail, resolveActiveRowIdForWeek, isSingleCandidateConfirm]);

  // 提交整品采信并切下一款
  const commitCurrentProduct = async (): Promise<void> => {
    if (!detail || !canEdit || commitBusy || mutationBusyRef.current) return;
    if (!pendingCommitPicks.length) {
      message.info('该产品当前所有周均已采信且无变更');
      return;
    }
    mutationBusyRef.current = true;
    setCommitBusy(true);
    const currentId = detail.seriesId;
    const currentIdx = items.findIndex((it) => it.seriesId === currentId);
    const nextDone = new Set(doneIdsRef.current);
    nextDone.add(currentId);
    const nextCandidate =
      items.slice(currentIdx + 1).find((x) => !nextDone.has(x.seriesId))?.seriesId ??
      items.slice(0, Math.max(0, currentIdx)).find((x) => !nextDone.has(x.seriesId))?.seriesId ??
      null;
    try {
      const res = await adoptProductPicks(pendingCommitPicks);
      await refreshPack('draft');
      doneIdsRef.current = nextDone;
      setDoneIds(nextDone);
      if (res.restoreRows?.length) {
        setUndoCtx({
          label: `${detail.countryName} · ${fullModelName(detail.brand, detail.displayName)}（${res.adopted} 周）`,
          restoreRows: res.restoreRows,
        });
      }
      message.success(
        isSingleCandidateConfirm
          ? `已确认实价无误并记录采信 ${res.adopted} 周`
          : `已确认整品采信 ${res.adopted} 周${res.alreadyAdopted ? `（另有 ${res.alreadyAdopted} 周维持原采信）` : ''}`,
      );
      if (nextCandidate && nextCandidate !== currentId) {
        skipReloadForIdRef.current = nextCandidate;
        setSelectedId(nextCandidate);
      } else {
        skipReloadForIdRef.current = currentId;
      }
      conflictStaleRef.current = false;
      await onMutated();
    } catch (e) {
      const errLike = e as { status?: number; code?: string } | null;
      if (errLike?.status === 409 || errLike?.code === 'version_conflict') {
        if (changedWeeksCountRef.current === 0) {
          conflictStaleRef.current = false;
          void loadList();
          if (selectedIdRef.current) void loadDetail(selectedIdRef.current);
        } else {
          conflictStaleRef.current = true;
        }
      }
      message.error(apiErrorText(e));
    } finally {
      mutationBusyRef.current = false;
      setCommitBusy(false);
    }
  };

  // 撤销上次整品采信
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(new Set());
  const [batchSmoothBusy, setBatchSmoothBusy] = useState(false);

  useEffect(() => {
    const valid = new Set(items.map((x) => x.seriesId));
    setCheckedIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set([...prev].filter((id) => valid.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [items]);

  const toggleCheckedSeries = (seriesId: string, on: boolean): void => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(seriesId);
      else next.delete(seriesId);
      return next;
    });
  };

  const commitBatchSmoothSelected = async (): Promise<void> => {
    const targets = items.filter((it) => checkedIds.has(it.seriesId) && !doneIdsRef.current.has(it.seriesId));
    if (!targets.length || !canEdit || batchSmoothBusy || commitBusy || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    setBatchSmoothBusy(true);
    try {
      const allPicks: AdjudicationPickPair[] = [];
      const coveredSeries: string[] = [];
      const details: (AdjudicationProductDetailResult | null)[] = new Array(targets.length).fill(null);
      let cursor = 0;
      const workerCount = Math.min(8, targets.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (cursor < targets.length) {
            const idx = cursor++;
            details[idx] = await fetchAdjudicationProductDetail(targets[idx].seriesId).catch(() => null);
          }
        }),
      );
      for (let i = 0; i < targets.length; i += 1) {
        const d = details[i];
        if (!d) continue;
        const dirtySet = new Set<string>();
        for (const tr of d.tracks) {
          for (const cell of Object.values(tr.cells)) {
            if (cell.isDirty) dirtySet.add(cell.rowId);
          }
        }
        let added = 0;
        for (const w of d.weeks) {
          const smoothId = d.smoothPicks[w.groupId];
          let rid = smoothId && !dirtySet.has(smoothId) ? smoothId : (w.pickedRowId && !dirtySet.has(w.pickedRowId) ? w.pickedRowId : '');
          if (!rid) {
            for (const tr of d.tracks) {
              const c = tr.cells[w.week];
              if (c && !c.isDirty && !dirtySet.has(c.rowId)) {
                rid = c.rowId;
                break;
              }
            }
          }
          if (!rid) continue;
          if (rid !== w.pickedRowId || !w.hasAdopted) {
            allPicks.push({ groupId: w.groupId, rowId: rid });
            added += 1;
          }
        }
        if (added > 0) coveredSeries.push(targets[i].seriesId);
      }
      if (!allPicks.length) {
        message.info('所选产品的所有周次均已处于采信状态，无需重复提交');
        setCheckedIds(new Set());
        return;
      }
      const res = await adoptProductPicks(allPicks);
      await refreshPack('draft');
      const nextDone = new Set(doneIdsRef.current);
      for (const sid of coveredSeries) nextDone.add(sid);
      doneIdsRef.current = nextDone;
      setDoneIds(nextDone);
      setCheckedIds(new Set());
      if (res.restoreRows?.length) {
        setUndoCtx({
          label: `批量最平滑采信 ${coveredSeries.length} 款产品（${res.adopted} 周）`,
          restoreRows: res.restoreRows,
        });
      }
      message.success(`已批量采信 ${coveredSeries.length} 款产品共 ${res.adopted} 周（单次原子写入）`);
      conflictStaleRef.current = false;
      await onMutated();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      mutationBusyRef.current = false;
      setBatchSmoothBusy(false);
    }
  };

  const handleUndo = async (): Promise<void> => {
    if (!undoCtx || undoBusy || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    setUndoBusy(true);
    try {
      await writeRows('价格主表', undoCtx.restoreRows, [], '撤销整品采信', { patch: true });
      await refreshPack('draft');
      setUndoCtx(null);
      conflictStaleRef.current = false;
      message.success('已撤销上次整品采信');
      await onMutated();
    } catch (e) {
      const errLike = e as { status?: number; code?: string } | null;
      if (errLike?.status === 409 || errLike?.code === 'version_conflict') {
        if (changedWeeksCountRef.current === 0) {
          conflictStaleRef.current = false;
          void loadList();
          if (selectedIdRef.current) void loadDetail(selectedIdRef.current);
        } else {
          conflictStaleRef.current = true;
        }
      }
      message.error(apiErrorText(e));
    } finally {
      mutationBusyRef.current = false;
      setUndoBusy(false);
    }
  };

  const conflictWeeks = useMemo(() => (detail ? detail.weeks.filter((w) => w.hasConflict) : []), [detail]);
  const visibleWeeks = useMemo(
    () => (detail ? (onlyConflictWeeks && conflictWeeks.length > 0 ? conflictWeeks : detail.weeks) : []),
    [detail, onlyConflictWeeks, conflictWeeks],
  );

  return (
    <div className="lpl-adj-root" data-testid="price-adjudication-view" data-view-mode="product">
      {/* 顶部队列切换 + 国家/产业/平台/搜索筛选栏 */}
      <div className="lpl-admin-fbar" style={{ gap: space.sm }}>
        <div className="lpl-adj-pills" role="tablist" aria-label="产品清洗队列">
          {PRODUCT_QUEUES.map((q) => {
            const count = counts[q.key] ?? 0;
            const on = queue === q.key;
            return (
              <button
                key={q.key}
                type="button"
                role="tab"
                aria-selected={on}
                data-testid={`prod-adj-queue-${q.key}`}
                className={`lpl-adj-pill${on ? ' is-on' : ''}`}
                onClick={() => {
                  if (q.key === queue) return;
                  if (!confirmDiscardStaged()) return;
                  setQueue(q.key);
                }}
              >
                {q.redDot && count > 0 && <span className="lpl-adj-dot" style={{ background: color.error }} />}
                <span>{q.label}</span>
                <b className="tnum">{formatInt(count)}</b>
              </button>
            );
          })}
          <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute, marginLeft: 4 }}>
            合计 {formatInt(counts.totalPendingWeeks)} 周待决
          </span>
        </div>

        <div className="lpl-adj-filters-right">
          {filters.品牌 && (
            <button
              type="button"
              data-testid="prod-adj-chip-brand"
              aria-label={`移除品牌筛选 ${brandLabelOf(filters.品牌)}`}
              onClick={() => {
                changeFilters({ 品牌: undefined });
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                height: 24,
                padding: '0 8px',
                borderRadius: radius.control,
                border: `1px solid ${selectAccent}`,
                background: selectSoft,
                color: selectSoftInk,
                font: 'inherit',
                fontSize: adminFont.note,
                fontWeight: 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              品牌：{brandLabelOf(filters.品牌)} ×
            </button>
          )}
          {filters.型号 && (
            <button
              type="button"
              data-testid="prod-adj-chip-model"
              aria-label={`移除型号筛选 ${filters.型号}`}
              onClick={() => {
                changeFilters({ 型号: undefined });
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                height: 24,
                padding: '0 8px',
                borderRadius: radius.control,
                border: `1px solid ${selectAccent}`,
                background: selectSoft,
                color: selectSoftInk,
                font: 'inherit',
                fontSize: adminFont.note,
                fontWeight: 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              型号：{filters.型号} ×
            </button>
          )}
          <span style={{ width: 134 }}>
            <RegionCountrySelect
              allowClear
              size="small"
              placeholder="国家"
              ariaLabel="国家"
              options={countryOptions}
              value={selectedCountryPath}
              onChange={(path) => {
                const code = path[path.length - 1];
                changeFilters({ 国家编码: code, 平台: undefined });
              }}
            />
          </span>
          <Select
            allowClear
            size="small"
            popupMatchSelectWidth={false}
            placeholder="产业"
            aria-label="产业"
            value={filters.产业}
            onChange={(v) => {
              changeFilters({ 产业: v });
            }}
            options={ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }))}
            style={{ width: 84 }}
          />
          <Select
            allowClear
            size="small"
            popupMatchSelectWidth={false}
            placeholder="平台"
            aria-label="平台"
            value={filters.平台}
            onChange={(v) => {
              changeFilters({ 平台: v });
            }}
            options={platformOpts}
            style={{ width: 108 }}
            showSearch
            optionFilterProp="label"
          />
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜型号 / 品牌 / 规格"
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            onPressEnter={() => {
              window.clearTimeout(qTimerRef.current);
              const trimmed = qInput.trim() || undefined;
              if (trimmed === (filtersRef.current.q ?? undefined)) return;
              if (!changeFilters({ q: trimmed })) {
                setQInput(filtersRef.current.q ?? '');
              }
            }}
            style={{ width: 170 }}
          />
          {Boolean(
            filters.国家编码 ||
              filters.产业 ||
              filters.品牌 ||
              filters.型号 ||
              filters.平台 ||
              filters.q ||
              qInput.trim(),
          ) && (
            <Button
              size="small"
              type="link"
              data-testid="prod-adj-clear-filters"
              style={{ padding: '0 4px', height: 24, fontSize: adminFont.note }}
              onClick={() => {
                window.clearTimeout(qTimerRef.current);
                if (
                  changeFilters({
                    国家编码: undefined,
                    产业: undefined,
                    品牌: undefined,
                    型号: undefined,
                    平台: undefined,
                    q: undefined,
                  })
                ) {
                  setQInput('');
                }
              }}
            >
              清除筛选
            </Button>
          )}
        </div>
      </div>

      {/* 撤销提示条 */}
      {undoCtx && (
        <div
          data-testid="prod-adj-undo-bar"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: space.sm,
            padding: `${space.xs + 2}px ${space.lg}px`,
            background: selectSoft,
            borderBottom: `1px solid ${color.hairline}`,
            fontSize: adminFont.body,
            color: selectSoftInk,
          }}
        >
          <span>已采信：{undoCtx.label}</span>
          <Button size="small" icon={<UndoOutlined />} loading={undoBusy} onClick={() => void handleUndo()}>
            撤销此次整品采信
          </Button>
        </div>
      )}

      {listError && (
        <Alert
          type="error"
          showIcon
          message={`产品清洗队列读取失败：${listError}`}
          action={<Button size="small" onClick={() => void loadList()}>重试</Button>}
          style={{ margin: `${space.sm}px ${space.lg}px 0` }}
        />
      )}

      {/* 主体左右两栏 */}
      <div className="lpl-adj-split" style={{ gridTemplateColumns: '328px minmax(0, 1fr)' }}>
        {/* 左栏：国家 × 产品队列 */}
        <aside className="lpl-adj-queue" data-testid="prod-adj-queue">
          <div className="lpl-adj-qh" style={{ justifyContent: 'space-between' }}>
            <span style={{ fontWeight: 600, color: color.ink }}>
              待洗产品 <span className="tnum" style={{ color: color.mute, fontWeight: 500 }}>{formatInt(total)}</span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: adminFont.note, color: color.mute }}>
              <span>
                <span className="lpl-kbd">J</span> <span className="lpl-kbd">K</span> 切换
              </span>
              <Tooltip title="刷新待洗队列与当前产品数据">
                <Button
                  size="small"
                  type="text"
                  icon={<ReloadOutlined />}
                  aria-label="刷新"
                  data-testid="prod-adj-refresh-btn"
                  loading={listLoading}
                  onClick={() => {
                    if (!confirmDiscardStaged('刷新队列')) return;
                    conflictStaleRef.current = false;
                    void loadList();
                    if (selectedId) void loadDetail(selectedId);
                  }}
                  style={{ height: 20, padding: '0 4px', fontSize: adminFont.note, color: color.body }}
                >
                  刷新
                </Button>
              </Tooltip>
            </span>
          </div>

          {canEdit && items.length > 0 && (
            <div
              data-testid="prod-adj-batch-bar"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                padding: '6px 10px',
                borderBottom: `1px solid ${color.hairline}`,
                background: checkedIds.size > 0 ? selectSoft : color.canvasSoft,
                fontSize: adminFont.note,
              }}
            >
              <Checkbox
                checked={items.length > 0 && checkedIds.size === items.length}
                indeterminate={checkedIds.size > 0 && checkedIds.size < items.length}
                disabled={batchSmoothBusy || commitBusy}
                data-testid="prod-adj-select-all"
                onChange={(e) => {
                  if (e.target.checked) setCheckedIds(new Set(items.map((x) => x.seriesId)));
                  else setCheckedIds(new Set());
                }}
                style={{ fontSize: adminFont.note }}
              >
                {checkedIds.size > 0 ? `已选 ${formatInt(checkedIds.size)} 款` : `全选列表 (${formatInt(items.length)})`}
              </Checkbox>
              {checkedIds.size > 0 && (
                <Popconfirm
                  title={`确认按「最平滑颜色连贯」批量采信已选 ${checkedIds.size} 款产品？`}
                  description="将合并为单次原子写入并自动跳过脏价，完成后可一键撤销。"
                  okText="确认批量采信"
                  cancelText="取消"
                  onConfirm={() => void commitBatchSmoothSelected()}
                >
                  <Button
                    size="small"
                    type="primary"
                    loading={batchSmoothBusy}
                    disabled={commitBusy}
                    data-testid="prod-adj-batch-smooth-btn"
                    style={{ fontSize: adminFont.note, height: 22, padding: '0 8px' }}
                  >
                    批量最平滑采信
                  </Button>
                </Popconfirm>
              )}
            </div>
          )}

          {listLoading ? (
            <div style={{ padding: space.xl, textAlign: 'center' }}><Spin size="small" /></div>
          ) : items.length === 0 ? (
            <div style={{ padding: `${space.xl}px ${space.base}px` }}>
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <span style={{ fontSize: adminFont.body, color: color.mute }}>
                    当前筛选下暂无待洗产品
                  </span>
                }
              />
            </div>
          ) : (
            items.map((it) => {
              const isSel = it.seriesId === selectedId;
              const isDone = doneIds.has(it.seriesId);
              const isChecked = checkedIds.has(it.seriesId);
              return (
                <div
                  key={it.seriesId}
                  style={{ display: 'flex', alignItems: 'stretch', borderBottom: `1px solid ${color.hairline}` }}
                >
                  {canEdit && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        paddingLeft: 8,
                        background: isSel ? selectSoft : isChecked ? selectSoft : undefined,
                      }}
                    >
                      <Checkbox
                        checked={isChecked}
                        disabled={batchSmoothBusy || commitBusy}
                        aria-label={`勾选 ${fullModelName(it.brand, it.displayName)}`}
                        data-testid="prod-adj-item-check"
                        onChange={(e) => toggleCheckedSeries(it.seriesId, e.target.checked)}
                      />
                    </div>
                  )}
                  <button
                    type="button"
                    data-testid="prod-adj-item"
                    data-series-id={it.seriesId}
                    className={`lpl-adj-item${isSel ? ' is-on' : ''}${isDone ? ' is-done' : ''}`}
                    style={{ flex: 1, minWidth: 0, borderBottom: 'none' }}
                    onClick={() => {
                      if (it.seriesId === selectedId) return;
                      if (!confirmDiscardStaged()) return;
                      setSelectedId(it.seriesId);
                    }}
                  >
                    <span className="lpl-adj-wk">{it.countryName}</span>
                    <div className="lpl-adj-title">
                      <span>{fullModelName(it.brand, it.displayName)}</span>
                    </div>
                    <span
                      className="lpl-adj-sp tnum"
                      style={{ color: isDone ? color.mute : it.outlierWeeks > 0 ? color.error : color.warningInk }}
                    >
                      {isDone ? <><CheckOutlined /> 已采</> : `${it.pendingWeekCount} 周待决`}
                    </span>
                    <div className="lpl-adj-meta">
                      <span>{it.config || '标准版'}</span>
                      <span>·</span>
                      <span>{it.platform}</span>
                      {it.colorDivergent && <StatusTag tone="dirty">颜色价差</StatusTag>}
                      {it.outlierWeeks > 0 && <StatusTag tone="error">离群 {it.outlierWeeks}</StatusTag>}
                      {it.momWeeks > 0 && <StatusTag tone="warn">环比 {it.momWeeks}</StatusTag>}
                      {it.maxSpreadPct > 0 && <span className="tnum">价差 {it.maxSpreadPct}%</span>}
                    </div>
                  </button>
                </div>
              );
            })
          )}
        </aside>

        {/* 右栏：单品全周多轨工作台 */}
        <section className="lpl-adj-judge" data-testid="prod-adj-workbench">
          {detailLoading ? (
            <div className="lpl-adj-card" style={{ padding: space.xxl, textAlign: 'center' }}>
              <Spin size="small" />
            </div>
          ) : detailError ? (
            <Alert
              type="error"
              showIcon
              message={`产品详情加载失败：${detailError}`}
              action={<Button size="small" onClick={() => void loadDetail(selectedId)}>重试</Button>}
            />
          ) : !detail ? (
            <div className="lpl-adj-card" style={{ padding: space.xxl, textAlign: 'center', color: color.mute, fontSize: adminFont.body }}>
              {items.length === 0
                ? '当前筛选下全部产品均已清洗干净，可直接点击上方「确认清洗并写入展示明细」刷新看板，或前往「规格碎片体检」检查历史规格连贯性。'
                : '从左侧选择一款产品，即可一屏查看其全部周期与多颜色/多店铺轨道。'}
              <div style={{ marginTop: space.md }}>
                <Button
                  size="small"
                  icon={<ToolOutlined />}
                  onClick={() => {
                    if (!confirmDiscardStaged()) return;
                    onOpenSpecGovernance();
                  }}
                >
                  打开规格碎片体检
                </Button>
              </div>
            </div>
          ) : (
            <div className="lpl-adj-card lpl-adj-fade" key={detail.seriesId}>
              {/* 顶部产品标题与整品快捷动作栏 */}
              <div className="lpl-adj-jh" style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: space.sm }}>
                  <div className="lpl-adj-jtitle">
                    <span style={{ fontSize: adminFont.title, fontWeight: 600, color: color.ink }}>
                      {fullModelName(detail.brand, detail.displayName)}
                    </span>
                    <span className="lpl-adj-tag">{detail.countryName}</span>
                    <span className="lpl-adj-tag">{detail.industry}</span>
                    <span className="lpl-adj-tag">{detail.config || '标准版'}</span>
                    <span className="lpl-adj-tag">{detail.platform}</span>
                  </div>
                  <Button
                    size="small"
                    type="link"
                    icon={<SwapOutlined />}
                    style={{ padding: 0, height: 'auto', fontSize: adminFont.body }}
                    onClick={() => {
                      if (!confirmDiscardStaged()) return;
                      onSwitchToWeekView({
                        国家编码: detail.cc,
                        产业: detail.industry,
                        品牌: detail.brand,
                        型号: detail.model,
                        平台: detail.platform,
                      });
                    }}
                  >
                    按周逐条微调
                  </Button>
                </div>

                {/* 一键整品动作条（单行紧凑排版，兼容 1280×800 / 1440×900） */}
                <div
                  data-testid="prod-adj-action-toolbar"
                  style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}
                >
                  {detail.tracks.slice(0, 3).map((tr, idx) => {
                    const on = activeStrategy === `track:${tr.trackKey}`;
                    const shortLabel = tr.label.length > 16 ? `${tr.label.slice(0, 15)}…` : tr.label;
                    return (
                      <Tooltip key={tr.trackKey} title={tr.label.length > 16 ? `整品锁定「${tr.label}」` : undefined}>
                        <Button
                          size="small"
                          data-testid={`prod-adj-lock-track-${idx}`}
                          onClick={() => applyLockTrack(tr)}
                          style={{
                            padding: '0 8px',
                            fontSize: adminFont.note,
                            ...(on
                              ? { background: selectSoft, borderColor: selectAccent, color: selectSoftInk, fontWeight: 600 }
                              : undefined),
                          }}
                        >
                          整品锁定「{shortLabel}」
                        </Button>
                      </Tooltip>
                    );
                  })}
                  {detail.weeks.some((w) => w.candidateCount > 1) && (
                    <Button
                      size="small"
                      data-testid="prod-adj-smooth-btn"
                      onClick={applySmooth}
                      style={{
                        padding: '0 8px',
                        fontSize: adminFont.note,
                        ...(activeStrategy === 'smooth'
                          ? { background: selectSoft, borderColor: selectAccent, color: selectSoftInk, fontWeight: 600 }
                          : undefined),
                      }}
                    >
                      一键最平滑推荐
                    </Button>
                  )}

                  <div style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginLeft: 'auto' }}>
                    {changedWeeksCount > 0 && (
                      <Button
                        size="small"
                        icon={<UndoOutlined />}
                        data-testid="prod-adj-reset-btn"
                        disabled={commitBusy}
                        onClick={resetStagedChanges}
                        style={{ padding: '0 8px', fontSize: adminFont.note }}
                      >
                        重置修改
                      </Button>
                    )}
                    {canEdit && (
                      <Button
                        size="small"
                        type="primary"
                        icon={<CheckCircleOutlined />}
                        data-testid="prod-adj-commit-btn"
                        loading={commitBusy}
                        disabled={pendingCommitPicks.length === 0}
                        onClick={() => void commitCurrentProduct()}
                        style={{ padding: '0 10px' }}
                      >
                        {isSingleCandidateConfirm
                          ? `确认实价无误并切下一款（${pendingCommitPicks.length} 周）`
                          : `确认整品采信并切下一款（${pendingCommitPicks.length} 周${changedWeeksCount > 0 ? ` · 改 ${changedWeeksCount}` : ''}）`}
                      </Button>
                    )}
                  </div>
                </div>
              </div>

              {/* 全周多轨走势 SVG */}
              <ProductMultiTrackChart detail={detail} stagedPicks={stagedPicks} />

              {/* 周 × 候选轨道交互矩阵 */}
              <div style={{ borderTop: `1px solid ${color.hairline}`, padding: `${space.sm}px ${space.base}px ${space.base}px` }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: space.sm, marginBottom: space.sm }}>
                  <span style={{ fontSize: adminFont.body, fontWeight: 600, color: color.ink }}>
                    周 × 颜色/店铺候选矩阵
                    <span className="tnum" style={{ marginLeft: 8, fontSize: adminFont.note, fontWeight: 400, color: color.mute }}>
                      点击任意格即时预览上方蓝线，满意后点击右上角「确认整品采信」一次性落盘
                    </span>
                  </span>
                  {conflictWeeks.length > 0 && conflictWeeks.length < detail.weeks.length && (
                    <button
                      type="button"
                      className={`lpl-adj-pill${onlyConflictWeeks ? ' is-on' : ''}`}
                      data-testid="prod-adj-only-conflict-toggle"
                      onClick={() => setOnlyConflictWeeks((v) => !v)}
                    >
                      仅看差异/异常周 <b className="tnum">{conflictWeeks.length}</b>
                    </button>
                  )}
                </div>

                <div style={{ overflowX: 'auto', border: `1px solid ${color.hairline}`, borderRadius: radius.control }}>
                  <table
                    data-testid="prod-adj-matrix"
                    style={{
                      width: '100%',
                      borderCollapse: 'separate',
                      borderSpacing: 0,
                      fontSize: adminFont.body,
                      fontFamily: font.family,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <thead>
                      <tr>
                        <th
                          style={{
                            position: 'sticky',
                            left: 0,
                            zIndex: 2,
                            background: color.canvasSoft,
                            borderBottom: `1px solid ${color.hairline}`,
                            borderRight: `1px solid ${color.hairline}`,
                            padding: '6px 10px',
                            textAlign: 'left',
                            fontWeight: 600,
                            color: color.body,
                            minWidth: 184,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          轨道（颜色 / 店铺）
                        </th>
                        {visibleWeeks.map((w) => (
                          <th
                            key={w.week}
                            style={{
                              background: w.hasConflict ? color.warningSoft : color.canvasSoft,
                              borderBottom: `1px solid ${color.hairline}`,
                              borderRight: `1px solid ${color.hairline}`,
                              padding: '5px 8px',
                              textAlign: 'center',
                              fontWeight: w.hasConflict ? 600 : 500,
                              color: w.hasConflict ? color.warningInk : color.body,
                              minWidth: 78,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <Tooltip title={w.anomalyLabels.length ? `${w.week}：${w.anomalyLabels.join('、')}` : w.week}>
                              <span>
                                {shortWeek(w.week)}
                                {w.hasConflict ? ' ⚠' : ''}
                              </span>
                            </Tooltip>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {detail.tracks.map((tr) => (
                        <tr key={tr.trackKey}>
                          <td
                            style={{
                              position: 'sticky',
                              left: 0,
                              zIndex: 1,
                              background: color.canvas,
                              borderBottom: `1px solid ${color.hairline}`,
                              borderRight: `1px solid ${color.hairline}`,
                              padding: '6px 10px',
                              verticalAlign: 'middle',
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => applyLockTrack(tr)}
                              title={`点击将全部覆盖周锁定为「${tr.label}」`}
                              style={{
                                border: 'none',
                                background: 'transparent',
                                padding: 0,
                                textAlign: 'left',
                                cursor: 'pointer',
                                width: '100%',
                                font: 'inherit',
                              }}
                            >
                              <div style={{ fontWeight: 600, color: color.ink, lineHeight: '16px', wordBreak: 'break-word' }}>
                                {tr.label}
                              </div>
                              <div className="tnum" style={{ fontSize: adminFont.note, color: color.mute, marginTop: 2 }}>
                                {tr.weekCount} 周 · 均 {fmtLocal(tr.avgPrice, detail.currency)}
                              </div>
                            </button>
                          </td>
                          {visibleWeeks.map((w) => {
                            const cell = tr.cells[w.week];
                            if (!cell) {
                              return (
                                <td
                                  key={`${tr.trackKey}-${w.week}`}
                                  style={{
                                    borderBottom: `1px solid ${color.hairline}`,
                                    borderRight: `1px solid ${color.hairline}`,
                                    padding: '4px 6px',
                                    textAlign: 'center',
                                    color: color.hairlineStrong,
                                    background: w.hasConflict ? color.canvasSoft : color.canvas,
                                  }}
                                >
                                  —
                                </td>
                              );
                            }
                            const isSelected = (stagedPicks[w.groupId] || w.pickedRowId) === cell.rowId;
                            const tipParts = [
                              cell.isDirty ? '超低脏价疑似配件已由系统排除，如需采信请先在明细中修正成交价/划线价' : '',
                              `采集：${cell.collectedDate || '—'}`,
                              cell.color ? `颜色：${cell.color}` : '',
                              cell.store ? `店铺：${cell.store}` : '',
                              cell.rrp != null ? `划线价：${fmtLocal(cell.rrp, detail.currency)}` : '',
                              cell.isBundle ? '套装' : '',
                              cell.note ? `说明：${cell.note}` : '',
                            ].filter(Boolean);

                            return (
                              <td
                                key={`${tr.trackKey}-${w.week}`}
                                style={{
                                  borderBottom: `1px solid ${color.hairline}`,
                                  borderRight: `1px solid ${color.hairline}`,
                                  padding: 3,
                                  background: w.hasConflict ? color.canvasSoft : color.canvas,
                                }}
                              >
                                <Tooltip title={tipParts.join(' · ')}>
                                  <span style={{ display: 'block' }}>
                                    <button
                                      type="button"
                                      data-testid="prod-adj-cell"
                                      data-week={w.week}
                                      data-row-id={cell.rowId}
                                      disabled={cell.isDirty}
                                      aria-pressed={isSelected}
                                      onClick={() => pickCell(w.groupId, cell.rowId, cell.isDirty)}
                                      style={{
                                        width: '100%',
                                        minHeight: 28,
                                        padding: '3px 6px',
                                        borderRadius: radius.control - 1,
                                        border: `1px solid ${isSelected ? selectAccent : cell.isDirty ? color.error : 'transparent'}`,
                                        background: isSelected ? selectSoft : cell.isDirty ? errorSoft : 'transparent',
                                        color: isSelected ? selectSoftInk : cell.isDirty ? errorSoftInk : color.ink,
                                        fontWeight: isSelected ? 600 : 400,
                                        font: 'inherit',
                                        fontSize: adminFont.body,
                                        cursor: cell.isDirty ? 'not-allowed' : 'pointer',
                                        opacity: cell.isDirty ? 0.72 : 1,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: 3,
                                        whiteSpace: 'nowrap',
                                      }}
                                    >
                                      {isSelected && <CheckOutlined style={{ fontSize: 10 }} />}
                                      <span className="tnum">{fmtCompactPrice(cell.price)}</span>
                                      {cell.isDirty && (
                                        <span style={{ fontSize: 10, fontWeight: 600 }}>脏</span>
                                      )}
                                    </button>
                                  </span>
                                </Tooltip>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
