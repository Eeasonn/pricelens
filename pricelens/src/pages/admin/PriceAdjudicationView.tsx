// ============================================================
// 价格明细 · 候选裁决台（2026-12-05 重构，默认视图）：
//  · 队列 pill 栏：候选有价差（默认）/ 环比异常 / 跨平台偏离 / 极值（红点）/ 缺周 / 划线价比例 / 单周
//    + 虚线收起 pill「同价候选 N · 已收起」（点击可展开查看同价多候选组）。
//  · 左栏待裁决队列（按价差降序）：J / K 上下切换，已处理条目变淡打 ✓。
//  · 右栏裁决面板：前后几周各候选多线走势 SVG + 候选单选卡片（1–N 选择）+ 底部操作栏（A 采信），
//    危险操作（删除此候选 / 删除该周数据）收进「更多」菜单二次确认。
//  · 采信后自动推进到下一组，底部深色提示提供即时「撤销」（原子写回原采信态 + 刷新数据包）。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, App, Button, Dropdown, Empty, Input, Select, Spin, Tooltip } from 'antd';
import { DownOutlined, PictureOutlined, SearchOutlined, SettingOutlined } from '@ant-design/icons';
import { dimRegion } from '../../data';
import { useConfigVersion } from '../../state/benchmark';
import {
  apiErrorText,
  fetchAdjudicationDetail,
  fetchAdjudicationQueue,
  refreshNote,
  refreshPack,
  writeRows,
  type AdjudicationCandidate,
  type AdjudicationDetailResult,
  type AdjudicationQueueItem,
  type AdjudicationQueueKind,
  type AdjudicationStats,
  type CleanIssue,
  type TableRow,
} from '../../data/adminApi';
import { fullModelName } from '../../components/BrandMark';
import { color, errorSoftInk, formatLocalMoney, selectAccent, space } from '../../theme/tokens';
import { ADMIN_INDUSTRIES } from './adminIndustries';
import { ExtLink, StatusTag, adminFont, formatInt, weekLabel } from './adminUi';
import type { PriceFilters } from './PriceDetailPage';

const QUEUE_TABS: { key: AdjudicationQueueKind; label: string; redDot?: boolean }[] = [
  { key: 'spread', label: '候选有价差' },
  { key: 'mom', label: '环比异常' },
  { key: 'cross_platform', label: '跨平台偏离' },
  { key: 'outlier', label: '极值', redDot: true },
  { key: 'gap', label: '缺周' },
  { key: 'rrp_ratio', label: '划线价比例' },
  { key: 'single_week', label: '单周' },
];

const SERIES_COLORS = ['#171717', '#525252', '#737373', '#a1a1a1', '#404040', '#8c8c8c'];

const fmtLocalInt = (v: number | null, currency: string): string => {
  if (v == null || !Number.isFinite(v)) return '—';
  const rounded = Math.round(v);
  return currency ? formatLocalMoney(rounded, currency) : rounded.toLocaleString('en-US');
};

const fmtPlainInt = (v: number | null): string =>
  v == null || !Number.isFinite(v) ? '—' : Math.round(v).toLocaleString('en-US');

const shortWeek = (w: string): string => (/^\d{4}W\d{2}$/.test(w) ? w.slice(4) : weekLabel(w));

const candDisplayLabel = (c: AdjudicationCandidate): string =>
  c.color || c.store || c.note || `候选 #${c.ordinal}`;

/** 多周各候选走势 SVG：每个颜色/店铺候选一条灰阶线，当前周浅蓝高亮带，选中候选点为蓝色实心点 */
function CandidateHistoryChart({
  history,
  selectedSeriesKey,
  currency,
}: {
  history: AdjudicationDetailResult['history'];
  selectedSeriesKey: string;
  currency: string;
}): ReactNode {
  const { weeks, currentWeek, series, otherPlatforms } = history;
  const allPrices = useMemo(() => {
    const vals: number[] = [];
    for (const s of series) {
      for (const p of s.points) {
        if (p.price != null && Number.isFinite(p.price)) vals.push(p.price);
      }
    }
    return vals;
  }, [series]);

  if (!weeks.length || !allPrices.length) {
    return (
      <div style={{ padding: `${space.md}px 0`, fontSize: adminFont.body, color: color.mute }}>
        暂无前后周历史价格数据
      </div>
    );
  }

  const W = 740;
  const H = 186;
  const m = { l: 58, r: 108, t: 14, b: 24 };
  const rawMin = Math.min(...allPrices);
  const rawMax = Math.max(...allPrices);
  const span = Math.max(rawMax - rawMin, rawMin * 0.08, 10);
  const lo = Math.max(0, rawMin - span * 0.16);
  const hi = rawMax + span * 0.16;
  const yTicks = [lo + (hi - lo) * 0.15, (lo + hi) / 2, hi - (hi - lo) * 0.15].map((v) => Math.round(v));
  const uniqTicks = [...new Set(yTicks)];

  const xOf = (i: number): number =>
    weeks.length === 1 ? m.l + (W - m.l - m.r) / 2 : m.l + ((W - m.l - m.r) * i) / (weeks.length - 1);
  const yOf = (v: number): number => m.t + (H - m.t - m.b) * (1 - (v - lo) / Math.max(1e-6, hi - lo));
  const curIdx = weeks.indexOf(currentWeek);

  // 右侧标签防碰撞排布（至少 14px 间距）
  const rawLabels = series
    .map((s, si) => {
      const lastPt = [...s.points].reverse().find((p) => p.price != null);
      if (!lastPt || lastPt.price == null) return null;
      return { key: s.key, label: s.label, y: yOf(lastPt.price), color: s.key === selectedSeriesKey ? selectAccent : SERIES_COLORS[si % SERIES_COLORS.length], bold: s.key === selectedSeriesKey };
    })
    .filter((x): x is NonNullable<typeof x> => x != null)
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < rawLabels.length; i += 1) {
    if (rawLabels[i].y - rawLabels[i - 1].y < 14) {
      rawLabels[i].y = rawLabels[i - 1].y + 14;
    }
  }

  return (
    <div data-testid="adj-history-chart">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 2 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: color.ink }}>前后几周 · 各候选</span>
        {currency && <span style={{ fontSize: adminFont.note, color: color.mute }}>{currency}</span>}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', height: H, display: 'block', fontVariantNumeric: 'tabular-nums' }}
        role="img"
        aria-label={`前后几周各候选价格走势，共 ${weeks.length} 周`}
      >
        {uniqTicks.map((tv) => {
          const y = yOf(tv);
          return (
            <g key={tv}>
              <line x1={m.l} x2={W - m.r} y1={y} y2={y} stroke="#f0f0f0" strokeWidth={1} />
              <text x={m.l - 8} y={y + 4} textAnchor="end" fontSize={11} fill={color.mute}>
                {tv.toLocaleString('en-US')}
              </text>
            </g>
          );
        })}

        {curIdx >= 0 && (
          <rect
            x={xOf(curIdx) - 24}
            y={m.t}
            width={48}
            height={H - m.t - m.b}
            rx={6}
            fill="rgba(0, 112, 243, 0.07)"
          />
        )}

        {series.map((s, si) => {
          const stroke = SERIES_COLORS[si % SERIES_COLORS.length];
          const isSel = s.key === selectedSeriesKey;
          let d = '';
          let prevValid = false;
          s.points.forEach((pt, i) => {
            if (pt.price == null) {
              prevValid = false;
              return;
            }
            d += `${prevValid ? 'L' : 'M'}${xOf(i).toFixed(1)} ${yOf(pt.price).toFixed(1)} `;
            prevValid = true;
          });
          return (
            <g key={s.key}>
              {d && (
                <path
                  d={d}
                  fill="none"
                  stroke={isSel ? selectAccent : stroke}
                  strokeWidth={isSel ? 1.8 : 1.4}
                  strokeDasharray={si % 2 === 1 && !isSel ? '4 3' : undefined}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              )}
              {s.points.map((pt, i) => {
                if (pt.price == null) return null;
                const isCur = i === curIdx;
                const isActivePt = isCur && isSel;
                return (
                  <circle
                    key={`${s.key}-${pt.week}`}
                    cx={xOf(i)}
                    cy={yOf(pt.price)}
                    r={isActivePt ? 5 : isCur ? 4 : 2.5}
                    fill={isActivePt ? selectAccent : color.canvas}
                    stroke={isActivePt ? selectAccent : stroke}
                    strokeWidth={1.6}
                  >
                    <title>{`${pt.week} · ${s.label}：${fmtLocalInt(pt.price, currency)}`}</title>
                  </circle>
                );
              })}
            </g>
          );
        })}

        {rawLabels.map((lb) => (
          <text
            key={lb.key}
            x={W - m.r + 8}
            y={Math.min(H - m.b, lb.y + 4)}
            fontSize={11}
            fontWeight={lb.bold ? 600 : 500}
            fill={lb.color}
          >
            {lb.label.length > 14 ? `${lb.label.slice(0, 13)}…` : lb.label}
          </text>
        ))}

        {weeks.map((w, i) => {
          const isCur = i === curIdx;
          return (
            <text
              key={w}
              x={xOf(i)}
              y={H - 6}
              textAnchor="middle"
              fontSize={11}
              fontWeight={isCur ? 600 : 400}
              fill={isCur ? color.ink : color.mute}
            >
              {shortWeek(w)}
            </text>
          );
        })}
      </svg>
      {otherPlatforms.length > 0 && (
        <div style={{ marginTop: 4, fontSize: 12, color: color.mute, display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          <span>当周其他平台</span>
          {otherPlatforms.map((op) => (
            <span key={op.platform} className="tnum" style={{ color: color.body }}>
              {op.platform} <b style={{ fontWeight: 500, color: color.ink }}>{fmtLocalInt(op.price, currency)}</b>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

interface UndoRecord {
  groupId: string;
  label: string;
  restoreRows: TableRow[];
}

export interface PriceAdjudicationViewProps {
  canEdit: boolean;
  filters: PriceFilters;
  onFiltersChange: (patch: Partial<PriceFilters>) => void;
  onOpenRecrawl: (row: TableRow) => void;
  onOpenIgnore: (issue: CleanIssue) => void;
  onOpenGapList: () => void;
  onOpenThresholds: () => void;
  onOpenCandidateModal: (row: TableRow) => void;
  onDeleteCandidate: (row: TableRow) => void;
  onDeleteWeek: (row: TableRow) => void;
  onStatsReady?: (stats: AdjudicationStats) => void;
  onMutated: () => void;
  onSwitchToTable: () => void;
  reloadToken: number;
}

const QUEUE_PAGE_SIZE = 60;

export default function PriceAdjudicationView({
  canEdit,
  filters,
  onFiltersChange,
  onOpenRecrawl,
  onOpenIgnore,
  onOpenGapList,
  onOpenThresholds,
  onOpenCandidateModal,
  onDeleteCandidate,
  onDeleteWeek,
  onStatsReady,
  onMutated,
  onSwitchToTable,
  reloadToken,
}: PriceAdjudicationViewProps): ReactNode {
  const { message } = App.useApp();
  const [queue, setQueue] = useState<AdjudicationQueueKind>('spread');
  const [items, setItems] = useState<AdjudicationQueueItem[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<Record<AdjudicationQueueKind, number>>({
    spread: 0,
    same_price: 0,
    mom: 0,
    cross_platform: 0,
    outlier: 0,
    rrp_ratio: 0,
    single_week: 0,
    version_diff: 0,
    gap: 0,
  });
  const [queueLoading, setQueueLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdjudicationDetailResult | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [pickedCandIdx, setPickedCandIdx] = useState<number>(0);
  const [busy, setBusy] = useState(false);

  /** 本次会话中已采信的组 ID 集合（队列里即时标 ✓ 并变淡） */
  const [sessionDone, setSessionDone] = useState<ReadonlySet<string>>(new Set());
  /** 底部即时撤销条 */
  const [undoToast, setUndoToast] = useState<UndoRecord | null>(null);
  const undoTimerRef = useRef<number>(0);

  const [qInput, setQInput] = useState(filters.q ?? '');
  const queueReqRef = useRef(0);
  const detailReqRef = useRef(0);
  const onStatsReadyRef = useRef(onStatsReady);
  onStatsReadyRef.current = onStatsReady;

  const configVersion = useConfigVersion();
  const countries = useMemo(
    () =>
      [...dimRegion]
        .filter((r) => r.enabled)
        .sort((a, b) => a.sort - b.sort)
        .map((r) => ({ value: r.country_code, label: r.country_name })),
    [configVersion],
  );

  const loadedCountRef = useRef(0);
  loadedCountRef.current = items.length;
  const filterSig = `${queue}|${filters.国家编码 ?? ''}|${filters.产业 ?? ''}|${filters.品牌 ?? ''}|${filters.型号 ?? ''}|${filters.平台 ?? ''}|${filters.q ?? ''}`;
  const prevFilterSigRef = useRef(filterSig);

  // 拉队列
  const loadQueue = useCallback(
    async (offset = 0, append = false, limit = QUEUE_PAGE_SIZE): Promise<void> => {
      const seq = ++queueReqRef.current;
      if (append) setLoadingMore(true);
      else setQueueLoading(true);
      setQueueError(null);
      try {
        const res = await fetchAdjudicationQueue({
          queue,
          cc: filters.国家编码,
          industry: filters.产业,
          brand: filters.品牌,
          model: filters.型号,
          platform: filters.平台,
          q: filters.q,
          offset,
          limit,
        });
        if (seq !== queueReqRef.current) return;
        setCounts(res.queueCounts);
        setTotal(res.total);
        onStatsReadyRef.current?.(res.stats);
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
        if (!append) {
          setSelectedId((prevSel) => {
            if (prevSel && res.items.some((x) => x.id === prevSel)) return prevSel;
            return res.items[0]?.id ?? null;
          });
        }
      } catch (e) {
        if (seq === queueReqRef.current) setQueueError(apiErrorText(e));
      } finally {
        if (seq === queueReqRef.current) {
          setQueueLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [queue, filters.国家编码, filters.产业, filters.品牌, filters.型号, filters.平台, filters.q],
  );

  useEffect(() => {
    const filterChanged = prevFilterSigRef.current !== filterSig;
    prevFilterSigRef.current = filterSig;
    const keepLimit = filterChanged ? QUEUE_PAGE_SIZE : Math.max(QUEUE_PAGE_SIZE, loadedCountRef.current);
    void loadQueue(0, false, keepLimit);
  }, [loadQueue, filterSig, reloadToken]);

  // 拉选中组详情
  const loadDetail = useCallback(async (groupId: string): Promise<void> => {
    const seq = ++detailReqRef.current;
    setDetail(null);
    setPickedCandIdx(0);
    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await fetchAdjudicationDetail(groupId);
      if (seq !== detailReqRef.current) return;
      setDetail(res);
      // 默认选中当前取价候选（已采信 > 规则取价 > 第 0 条）
      const defaultIdx = Math.max(
        0,
        res.candidates.findIndex((c) => c.isPicked),
      );
      setPickedCandIdx(defaultIdx);
    } catch (e) {
      if (seq === detailReqRef.current) {
        setDetail(null);
        setDetailError(apiErrorText(e));
      }
    } finally {
      if (seq === detailReqRef.current) setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void loadDetail(selectedId);
  }, [selectedId, loadDetail, reloadToken]);

  useEffect(() => () => window.clearTimeout(undoTimerRef.current), []);

  const showUndoToast = (rec: UndoRecord): void => {
    window.clearTimeout(undoTimerRef.current);
    setUndoToast(rec);
    undoTimerRef.current = window.setTimeout(() => setUndoToast(null), 6500);
  };

  const selectedCand = detail?.candidates[pickedCandIdx] ?? null;

  /** 采信 / 确认规则取价 / 取消采信 */
  const handleAdopt = useCallback(async (): Promise<void> => {
    if (!canEdit || !detail || !selectedCand || busy || detailLoading || detail.group.id !== selectedId) return;
    setBusy(true);
    const gid = detail.group.id;
    const prevRowsSnapshot = detail.candidates.map((c) => ({ ...c.row }));
    try {
      if (selectedCand.trusted) {
        await writeRows('价格主表', [{ 行ID: selectedCand.rowId, 采信: '' }], [], `取消采信-${selectedCand.rowId}`, { patch: true });
        const refreshed = await refreshPack();
        setSessionDone((prev) => {
          const next = new Set(prev);
          next.delete(gid);
          return next;
        });
        setItems((prev) =>
          prev.map((it) =>
            it.id === gid ? { ...it, hasAdopted: false, adoptedRowId: '', pickedRowId: it.rulePickedRowId } : it,
          ),
        );
        message.success(`已取消采信${refreshNote(refreshed)}`);
        await loadDetail(gid);
        onMutated();
      } else {
        const cleared: TableRow[] = detail.candidates
          .filter((c) => c.rowId !== selectedCand.rowId && c.trusted)
          .map((c) => ({ 行ID: c.rowId, 采信: '' }));
        await writeRows('价格主表', [{ 行ID: selectedCand.rowId, 采信: '是' }, ...cleared], [], `采信-${selectedCand.rowId}`, { patch: true });
        const refreshed = await refreshPack();

        // 仅保存受影响行的原采信态供即时撤销（局部补丁）
        const restoreRows = prevRowsSnapshot
          .filter((r) => r['行ID'] === selectedCand.rowId || cleared.some((c) => c['行ID'] === r['行ID']))
          .map((r) => ({ 行ID: r['行ID'], 采信: r['采信'] ?? '' }));
        const priceTxt = fmtLocalInt(selectedCand.price, detail.group.currency);
        const toastLabel = `已采信 ${shortWeek(detail.group.week)} · ${candDisplayLabel(selectedCand)} · ${priceTxt}${refreshed.ok ? '，前台取价已刷新' : '（图表刷新失败）'}`;
        showUndoToast({ groupId: gid, label: toastLabel, restoreRows });

        setSessionDone((prev) => new Set(prev).add(gid));
        setItems((prev) =>
          prev.map((it) =>
            it.id === gid ? { ...it, hasAdopted: true, adoptedRowId: selectedCand.rowId, pickedRowId: selectedCand.rowId } : it,
          ),
        );

        // 自动跳到下一条未处理组
        const curIdx = items.findIndex((x) => x.id === gid);
        const nextItem =
          items.find((x, i) => i > curIdx && !x.hasAdopted && !sessionDone.has(x.id)) ??
          items.find((x) => x.id !== gid && !x.hasAdopted && !sessionDone.has(x.id));
        if (nextItem) {
          setSelectedId(nextItem.id);
        } else {
          await loadDetail(gid);
        }
        onMutated();
      }
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      setBusy(false);
    }
  }, [canEdit, detail, selectedCand, busy, detailLoading, selectedId, items, sessionDone, loadDetail, onMutated, message]);

  const handleUndo = useCallback(async (): Promise<void> => {
    if (!undoToast || busy) return;
    const rec = undoToast;
    window.clearTimeout(undoTimerRef.current);
    setUndoToast(null);
    setBusy(true);
    try {
      await writeRows('价格主表', rec.restoreRows, [], `撤销采信-${rec.groupId}`, { patch: true });
      const refreshed = await refreshPack();
      const restoredAdopted = rec.restoreRows.find((r) => (r['采信'] || '').trim() === '是');
      setSessionDone((prev) => {
        const next = new Set(prev);
        next.delete(rec.groupId);
        return next;
      });
      setItems((prev) =>
        prev.map((it) =>
          it.id === rec.groupId
            ? {
                ...it,
                hasAdopted: Boolean(restoredAdopted),
                adoptedRowId: restoredAdopted?.['行ID'] ?? '',
                pickedRowId: restoredAdopted?.['行ID'] ?? it.rulePickedRowId,
              }
            : it,
        ),
      );
      setSelectedId(rec.groupId);
      await loadDetail(rec.groupId);
      message.success(`已撤销采信${refreshNote(refreshed)}`);
      onMutated();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      setBusy(false);
    }
  }, [undoToast, busy, loadDetail, onMutated, message]);

  // 键盘快捷键：J / K 切换队列，1–9 选择候选，A 采信
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const hasVisibleOverlay = (): boolean => {
        for (const el of document.querySelectorAll<HTMLElement>('.ant-modal-wrap, .ant-drawer-open')) {
          if (el.style.display !== 'none' && window.getComputedStyle(el).display !== 'none') return true;
        }
        if (target instanceof Element && target.closest('[role="combobox"], .ant-select')) return true;
        if (document.querySelector('[role="combobox"][aria-expanded="true"]')) return true;
        for (const el of document.querySelectorAll<HTMLElement>('.ant-select-dropdown:not(.ant-select-dropdown-hidden), .ant-dropdown:not(.ant-dropdown-hidden)')) {
          if (el.style.display !== 'none' && window.getComputedStyle(el).display !== 'none') return true;
        }
        return false;
      };
      if (hasVisibleOverlay()) return;

      if (e.key === 'j' || e.key === 'J') {
        if (!items.length) return;
        e.preventDefault();
        const cur = items.findIndex((x) => x.id === selectedId);
        const next = Math.min(items.length - 1, cur < 0 ? 0 : cur + 1);
        setSelectedId(items[next].id);
      } else if (e.key === 'k' || e.key === 'K') {
        if (!items.length) return;
        e.preventDefault();
        const cur = items.findIndex((x) => x.id === selectedId);
        const prev = Math.max(0, cur <= 0 ? 0 : cur - 1);
        setSelectedId(items[prev].id);
      } else if (/^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (detail && idx < detail.candidates.length) {
          e.preventDefault();
          setPickedCandIdx(idx);
        }
      } else if ((e.key === 'a' || e.key === 'A') && canEdit && selectedCand && !selectedCand.trusted) {
        e.preventDefault();
        void handleAdopt();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [items, selectedId, detail, canEdit, selectedCand, handleAdopt]);

  const samePriceActive = queue === 'same_price';

  return (
    <div className="lpl-adj-root" data-testid="price-adjudication-view">
      {/* 队列筛选栏 */}
      <div className="lpl-admin-fbar" role="toolbar" aria-label="裁决队列筛选">
        <div className="lpl-adj-pills" role="radiogroup" aria-label="异常队列">
          {QUEUE_TABS.map((tab) => {
            const on = queue === tab.key;
            const c = counts[tab.key] ?? 0;
            return (
              <button
                key={tab.key}
                type="button"
                role="radio"
                aria-checked={on}
                data-testid={`adj-queue-${tab.key}`}
                className={`lpl-adj-pill${on ? ' is-on' : ''}`}
                onClick={() => {
                  if (tab.key === 'gap') {
                    onOpenGapList();
                    return;
                  }
                  setQueue(tab.key);
                }}
              >
                <span
                  className="lpl-adj-dot"
                  style={{ background: on ? '#ffffff' : tab.redDot ? color.error : '#a1a1a1' }}
                />
                <span>{tab.label}</span>
                <b className="tnum">{formatInt(c)}</b>
              </button>
            );
          })}
          <span className="lpl-adj-sep" aria-hidden />
          <button
            type="button"
            data-testid="adj-queue-same_price"
            aria-pressed={samePriceActive}
            className={`lpl-adj-pill lpl-adj-pill-dashed${samePriceActive ? ' is-on' : ''}`}
            onClick={() => setQueue(samePriceActive ? 'spread' : 'same_price')}
          >
            <span>同价候选</span>
            <b className="tnum">{formatInt(counts.same_price ?? 0)}</b>
            <span>· {samePriceActive ? '已展开' : '已收起'}</span>
          </button>
        </div>

        <div className="lpl-adj-filters-right">
          <Select
            allowClear
            size="small"
            popupMatchSelectWidth={false}
            placeholder="国家"
            aria-label="裁决国家筛选"
            value={filters.国家编码}
            onChange={(v) => onFiltersChange({ 国家编码: v, 平台: undefined })}
            options={countries}
            showSearch
            optionFilterProp="label"
            style={{ width: 96 }}
          />
          <Select
            allowClear
            size="small"
            popupMatchSelectWidth={false}
            placeholder="全部产业"
            aria-label="裁决产业筛选"
            value={filters.产业}
            onChange={(v) => onFiltersChange({ 产业: v })}
            options={ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }))}
            style={{ width: 88 }}
          />
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="型号 / 平台"
            aria-label="搜索取价组"
            value={qInput}
            onChange={(e) => {
              setQInput(e.target.value);
              if (!e.target.value) onFiltersChange({ q: undefined });
            }}
            onPressEnter={() => onFiltersChange({ q: qInput || undefined })}
            style={{ width: 132 }}
          />
          {canEdit && (
            <Button size="small" icon={<SettingOutlined />} data-testid="clean-threshold-btn" onClick={onOpenThresholds}>
              阈值
            </Button>
          )}
        </div>
      </div>

      {queueError && (
        <div style={{ padding: `${space.sm}px ${space.lg}px` }}>
          <Alert
            type="error"
            showIcon
            message={`待裁决队列读取失败：${queueError}`}
            action={
              <div style={{ display: 'flex', gap: 6 }}>
                <Button size="small" onClick={() => void loadQueue(0, false)}>重试</Button>
                <Button size="small" onClick={onSwitchToTable}>切到表格</Button>
              </div>
            }
          />
        </div>
      )}

      {/* 主工作区：左待裁决队列 + 右裁决面板 */}
      <div className="lpl-adj-split">
        <aside className="lpl-adj-queue" aria-label="待裁决队列" data-testid="adj-queue-list">
          <div className="lpl-adj-qh">
            <span style={{ fontWeight: 600, color: color.ink }}>待裁决</span>
            <span className="tnum" style={{ fontSize: adminFont.body, color: color.mute }}>
              {formatInt(total)} 组 · {queue === 'spread' ? '按价差降序' : '按周倒序'}
            </span>
            <span style={{ flex: 1 }} />
            <span style={{ fontSize: adminFont.note, color: color.mute }}>
              <kbd className="lpl-kbd">J</kbd> <kbd className="lpl-kbd">K</kbd> 切换
            </span>
          </div>

          {queueLoading ? (
            <div style={{ padding: 32, textAlign: 'center' }}>
              <Spin size="small" />
            </div>
          ) : items.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={queue === 'spread' ? '当前筛选下没有候选有价差的取价组' : '当前队列暂无待处理取价组'}
              style={{ margin: '48px 16px' }}
            />
          ) : (
            <>
              {items.map((it) => {
                const active = it.id === selectedId;
                const done = it.hasAdopted || sessionDone.has(it.id);
                const highSpread = it.spreadPct > 10;
                return (
                  <button
                    key={it.id}
                    type="button"
                    data-testid={`adj-item-${it.id}`}
                    data-active={active || undefined}
                    className={`lpl-adj-item${active ? ' is-on' : ''}${done ? ' is-done' : ''}`}
                    onClick={() => setSelectedId(it.id)}
                  >
                    <span className="lpl-adj-wk tnum" title={it.week}>{shortWeek(it.week)}</span>
                    <span className="lpl-adj-title" title={`${fullModelName(it.brand, it.displayName)} ${it.config}`}>
                      {fullModelName(it.brand, it.displayName)}
                      {it.config ? <span style={{ fontWeight: 400, color: color.body }}> {it.config}</span> : null}
                    </span>
                    <span
                      className="lpl-adj-sp tnum"
                      style={{ color: done ? color.mute : highSpread ? (active ? errorSoftInk : color.error) : color.ink }}
                    >
                      {done ? '✓ 已采信' : it.spreadPct > 0 ? `±${it.spreadPct.toFixed(1)}%` : `${it.candidateCount} 候选`}
                    </span>
                    <span className="lpl-adj-meta">
                      {it.countryName} · {it.platform} · {it.candidateCount} 个候选
                      {it.anomalyLabels.length > 0 ? ` · ${it.anomalyLabels.join(' · ')}` : ''}
                    </span>
                  </button>
                );
              })}
              {items.length < total && (
                <div style={{ padding: 12, textAlign: 'center' }}>
                  <Button size="small" loading={loadingMore} onClick={() => void loadQueue(items.length, true)}>
                    加载更多（已显示 {formatInt(items.length)} / {formatInt(total)}）
                  </Button>
                </div>
              )}
            </>
          )}
        </aside>

        <section className="lpl-adj-judge" aria-label="裁决面板" data-testid="adj-judge-pane">
          {detailLoading && !detail ? (
            <div style={{ padding: 48, textAlign: 'center' }}>
              <Spin size="small" />
            </div>
          ) : detailError ? (
            <div className="lpl-adj-card" style={{ padding: 20 }}>
              <Alert
                type="error"
                showIcon
                message={`取价组详情读取失败：${detailError}`}
                action={selectedId ? <Button size="small" onClick={() => void loadDetail(selectedId)}>重试</Button> : undefined}
              />
            </div>
          ) : !detail ? (
            <div className="lpl-adj-card" style={{ padding: 48, textAlign: 'center', color: color.mute }}>
              选择左侧取价组开始裁决
            </div>
          ) : (
            <div className="lpl-adj-card lpl-adj-fade" key={detail.group.id}>
              {/* 裁决卡头 */}
              <div className="lpl-adj-jh">
                <div className="lpl-adj-jtitle">
                  <span>{fullModelName(detail.group.brand, detail.group.displayName)}</span>
                  {detail.group.config && <span style={{ fontWeight: 400, color: color.mute }}>{detail.group.config}</span>}
                  <span className="lpl-adj-tag tnum">{detail.group.week}</span>
                  {detail.group.anomalyLabels.map((lb) => (
                    <span key={lb} className="lpl-adj-tag">{lb}</span>
                  ))}
                  {detail.group.hasAdopted && <StatusTag tone="new">已采信</StatusTag>}
                </div>
                <div style={{ marginTop: 2, fontSize: adminFont.body, color: color.mute }}>
                  {detail.group.countryName} · {detail.group.platform} · {detail.group.currency || '本币'} ·{' '}
                  <span className="tnum">{detail.candidates.length}</span> 个候选
                </div>
              </div>

              {/* 前后几周走势 */}
              <div style={{ padding: '14px 20px 0' }}>
                <CandidateHistoryChart
                  history={detail.history}
                  selectedSeriesKey={selectedCand?.seriesKey ?? ''}
                  currency={detail.group.currency}
                />
              </div>

              {/* 候选单选卡片 */}
              <div className="lpl-adj-cands" role="radiogroup" aria-label="当周候选列表">
                {detail.candidates.map((c, idx) => {
                  const picked = idx === pickedCandIdx;
                  const hasUrl = Boolean(c.url && /^https?:\/\//i.test(c.url));
                  const highDiff = c.diffFromMinPct != null && c.diffFromMinPct > 10;
                  return (
                    <div
                      key={c.rowId || c.ordinal}
                      role="radio"
                      tabIndex={0}
                      aria-checked={picked}
                      data-testid={`adj-cand-${idx}`}
                      className={`lpl-adj-cand${picked ? ' is-pick' : ''}`}
                      onClick={() => setPickedCandIdx(idx)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setPickedCandIdx(idx);
                        }
                      }}
                    >
                      <div className="lpl-adj-c1">
                        <span className="lpl-adj-radio" aria-hidden />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {candDisplayLabel(c)}
                        </span>
                        {c.color && c.store && (
                          <span style={{ fontWeight: 400, fontSize: adminFont.body, color: color.mute, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {c.store}
                          </span>
                        )}
                      </div>

                      <div className="lpl-adj-pr tnum">{fmtLocalInt(c.price, detail.group.currency)}</div>

                      <div className="lpl-adj-c2 tnum">
                        {c.rrp != null && <span>划线 {fmtPlainInt(c.rrp)}</span>}
                        {c.crawledAt && <span style={{ whiteSpace: 'nowrap' }}>采集 {c.crawledAt}</span>}
                        {c.diffFromMinPct != null && c.diffFromMinPct > 0 && (
                          <span style={{ color: highDiff ? color.error : color.body, fontWeight: 600 }}>
                            +{c.diffFromMinPct.toFixed(1)}%
                          </span>
                        )}
                        {c.bundle && <StatusTag tone="warn">套装</StatusTag>}
                      </div>

                      {(hasUrl || c.screenshot || c.note) && (
                        <div className="lpl-adj-c2" onClick={(e) => e.stopPropagation()}>
                          {hasUrl && <ExtLink href={c.url}>链接</ExtLink>}
                          {c.screenshot && (
                            <Tooltip title={`截图：${c.screenshot}`}>
                              <span style={{ color: color.mute, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                <PictureOutlined aria-hidden /> 截图
                              </span>
                            </Tooltip>
                          )}
                          {c.note && (
                            <Tooltip title={c.note}>
                              <span style={{ color: color.mute, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 140 }}>
                                {c.note}
                              </span>
                            </Tooltip>
                          )}
                        </div>
                      )}

                      <div className="lpl-adj-cbadge">
                        {c.trusted && <StatusTag tone="new">已采信</StatusTag>}
                        {c.isRulePicked && <span className="lpl-adj-tag">规则取价</span>}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* 底部操作栏（唯一墨色主按钮；危险操作收进「更多」） */}
              <div className="lpl-adj-foot">
                <span style={{ fontSize: adminFont.note, color: color.mute, whiteSpace: 'nowrap' }}>
                  <kbd className="lpl-kbd">1</kbd>–<kbd className="lpl-kbd">{detail.candidates.length}</kbd> 选
                  {canEdit ? (
                    <>
                      {' '}
                      · <kbd className="lpl-kbd">A</kbd> 采信
                    </>
                  ) : (
                    '（只读）'
                  )}
                </span>
                <span style={{ flex: 1 }} />
                {canEdit && selectedCand && (
                  <>
                    <Button size="small" onClick={() => onOpenRecrawl(selectedCand.row)}>
                      重新采集并补录
                    </Button>
                    <Dropdown
                      trigger={['click']}
                      menu={{
                        items: [
                          {
                            key: 'edit',
                            label: '编辑 / 候选表详情',
                            onClick: () => onOpenCandidateModal(selectedCand.row),
                          },
                          ...(detail.issues.length > 0
                            ? [
                                {
                                  key: 'ignore',
                                  label: '忽略此异常',
                                  onClick: () => onOpenIgnore(detail.issues[0]),
                                },
                              ]
                            : []),
                          { type: 'divider' as const },
                          {
                            key: 'del-one',
                            label: '删除此候选',
                            danger: true,
                            onClick: () => onDeleteCandidate(selectedCand.row),
                          },
                          {
                            key: 'del-week',
                            label: '删除该周数据',
                            danger: true,
                            onClick: () => onDeleteWeek(selectedCand.row),
                          },
                        ],
                      }}
                    >
                      <Button size="small" type="text" data-testid="adj-more-btn">
                        更多 <DownOutlined style={{ fontSize: 10 }} />
                      </Button>
                    </Dropdown>
                    <Button
                      size="small"
                      type={selectedCand.trusted ? 'default' : 'primary'}
                      loading={busy}
                      data-testid="adj-adopt-btn"
                      onClick={() => void handleAdopt()}
                    >
                      {selectedCand.trusted
                        ? '取消采信'
                        : selectedCand.isRulePicked
                          ? '确认规则取价'
                          : '采信此候选'}
                    </Button>
                  </>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* 底部即时撤销提示条 */}
      <div
        role="status"
        aria-live="polite"
        data-testid="adj-undo-toast"
        className={`lpl-adj-toast${undoToast ? ' is-on' : ''}`}
      >
        {undoToast && (
          <>
            <span>{undoToast.label}</span>
            <button
              type="button"
              className="lpl-adj-toast-undo"
              data-testid="adj-undo-btn"
              disabled={busy}
              onClick={() => void handleUndo()}
            >
              撤销
            </button>
          </>
        )}
      </div>
    </div>
  );
}
