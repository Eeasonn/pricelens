// ============================================================
// 价格明细 · 候选裁决台（2026-12-05 重构，默认视图）：
//  · 队列 pill 栏：候选有价差（默认）/ 环比异常 / 跨平台偏离 / 极值（红点）/ 缺周 / 划线价比例 / 单周
//    + 虚线收起 pill「同价候选 N · 已收起」（点击可展开查看同价多候选组）。
//  · 左栏待裁决队列（按价差降序）：J / K 上下切换，已处理条目变淡打 ✓。
//  · 右栏裁决面板：前后几周各候选多线走势 SVG + 候选单选卡片（1–N 选择）+ 底部操作栏（A 采信），
//    危险操作（删除此候选 / 删除该周数据）收进「更多」菜单二次确认。
//  · 采信后自动推进到下一组，底部深色提示提供即时「撤销」（原子写回原采信态 + 刷新数据包）。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { Alert, App, Button, Checkbox, Dropdown, Empty, Input, InputNumber, Modal, Popconfirm, Segmented, Select, Spin, Tooltip } from 'antd';
import { DownOutlined, PictureOutlined, SearchOutlined, SettingOutlined } from '@ant-design/icons';
import { dimChannel, dimRegion } from '../../data';
import RegionCountrySelect, { buildRegionOptions } from '../../components/FilterBar/RegionCountrySelect';
import { useConfigVersion } from '../../state/benchmark';
import {
  apiErrorText,
  batchAdoptCandidates,
  batchSwitchNormalCandidates,
  fetchAdjudicationDetail,
  fetchAdjudicationQueue,
  fetchAllRows,
  fetchSmoothAdoptPreview,
  ignoreIssuesBatch,
  refreshPack,
  writeRows,
  type AdjudicationCandidate,
  type AdjudicationDetailResult,
  type AdjudicationQueueItem,
  type AdjudicationQueueKind,
  type AdjudicationStats,
  type BatchAdoptStrategy,
  type CleanIssue,
  type CleanKind,
  type SmoothAdoptPreviewResult,
  type TableRow,
} from '../../data/adminApi';
import { brandLabelOf, fullModelName } from '../../components/BrandMark';
import { color, errorSoft, errorSoftInk, formatLocalMoney, radius, scrollbar, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { ADMIN_INDUSTRIES } from './adminIndustries';
import { ExtLink, StatusTag, adminFont, formatInt, localStamp, weekLabel } from './adminUi';
import { recrawlKeyOf as taskLocateKey } from './importSideEffects';
import { productOptionsFor } from './productOptions';
import type { PriceFilters } from './PriceDetailPage';

const QUEUE_TABS: { key: AdjudicationQueueKind; label: string; redDot?: boolean }[] = [
  { key: 'outlier', label: '离均值差过大', redDot: true },
  { key: 'mom', label: '环比异常' },
  { key: 'spread', label: '多候选价差' },
  { key: 'gap', label: '缺数' },
];

const BATCH_STRATEGY_LABEL: Record<BatchAdoptStrategy, string> = {
  smooth_coherent: '最平滑 + 颜色连贯（推荐，防骤降骤升与异色交替）',
  normal_first: '优先切正常候选（消环比异常），其余采信规则价',
  latest_date: '按最新采集日期批量采信',
  median_closest: '按最接近邻周基线 / 同组中位批量采信',
  rule_lowest: '统一采信规则取价（最低非脏价）',
};

const CORE_ANOMALY_LABELS: Partial<Record<CleanKind, string>> = {
  outlier: '离均值差过大',
  mom: '环比异常',
  gap: '缺数',
};

const coreLabelsOf = (kinds: CleanKind[]): string[] =>
  kinds.map((k) => CORE_ANOMALY_LABELS[k]).filter((x): x is string => Boolean(x));

const RECRAWL_COPY_COLS = [
  '国家编码', '国家名', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '平台', '周',
] as const;

const applyPctDelta = (oldVal: number, pct: number): string => {
  const next = oldVal * (1 + pct / 100);
  if (!Number.isFinite(next) || next <= 0) return '';
  const rounded = Math.round(next * 100) / 100;
  return String(rounded);
};

const SERIES_COLORS = [
  color.ink,
  color.body,
  color.mute,
  color.hairlineStrong,
  scrollbar.thumbActive,
  scrollbar.thumbHover,
];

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
  const m = { l: 58, r: 156, t: 14, b: 24 };
  let rawMin = allPrices[0];
  let rawMax = allPrices[0];
  for (let i = 1; i < allPrices.length; i += 1) {
    const v = allPrices[i];
    if (v < rawMin) rawMin = v;
    if (v > rawMax) rawMax = v;
  }
  const span = Math.max(rawMax - rawMin, rawMin * 0.08, 10);
  const lo = Math.max(0, rawMin - span * 0.16);
  const hi = rawMax + span * 0.16;
  const yTicks = [lo + (hi - lo) * 0.15, (lo + hi) / 2, hi - (hi - lo) * 0.15].map((v) => Math.round(v));
  const uniqTicks = [...new Set(yTicks)];

  const xOf = (i: number): number =>
    weeks.length === 1 ? m.l + (W - m.l - m.r) / 2 : m.l + ((W - m.l - m.r) * i) / (weeks.length - 1);
  const yOf = (v: number): number => m.t + (H - m.t - m.b) * (1 - (v - lo) / Math.max(1e-6, hi - lo));
  const curIdx = weeks.indexOf(currentWeek);

  // 右侧标签防碰撞排布（至少 16px 间距并钳在绘图区高度内，底端溢出时向上回推）
  const rawLabels = series
    .map((s, si) => {
      const lastPt = [...s.points].reverse().find((p) => p.price != null);
      if (!lastPt || lastPt.price == null) return null;
      return { key: s.key, label: s.label, y: Math.max(m.t + 6, Math.min(H - m.b - 6, yOf(lastPt.price))), color: s.key === selectedSeriesKey ? selectAccent : SERIES_COLORS[si % SERIES_COLORS.length], bold: s.key === selectedSeriesKey };
    })
    .filter((x): x is NonNullable<typeof x> => x != null)
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < rawLabels.length; i += 1) {
    if (rawLabels[i].y - rawLabels[i - 1].y < 16) {
      rawLabels[i].y = rawLabels[i - 1].y + 16;
    }
  }
  const maxLabelY = H - m.b - 6;
  if (rawLabels.length > 0 && rawLabels[rawLabels.length - 1].y > maxLabelY) {
    rawLabels[rawLabels.length - 1].y = maxLabelY;
    for (let i = rawLabels.length - 2; i >= 0; i -= 1) {
      if (rawLabels[i + 1].y - rawLabels[i].y < 16) {
        rawLabels[i].y = Math.max(m.t + 6, rawLabels[i + 1].y - 16);
      }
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
              <line x1={m.l} x2={W - m.r} y1={y} y2={y} stroke={color.hairline} strokeWidth={1} />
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
            y={Math.min(H - m.b - 2, lb.y + 4)}
            fontSize={11}
            fontWeight={lb.bold ? 600 : 500}
            fill={lb.color}
          >
            {lb.label.length > 22 ? `${lb.label.slice(0, 21)}…` : lb.label}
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

const rawRefreshNote = (r: { ok: boolean }): string =>
  r.ok ? '；已写入 Raw 清洗区（发布/确认清洗写入展示明细后生效）' : '；已写入 Raw 清洗区（草稿预览刷新失败，请稍后刷新页面）';

interface UndoRecord {
  groupId: string;
  groupIds?: string[];
  label: string;
  restoreRows: TableRow[];
}

interface BatchPriceEditPreview {
  rowId: string;
  label: string;
  currency: string;
  oldPrice: number | null;
  newPrice: number | null;
  newPriceStr: string | null;
  oldRrp: number | null;
  newRrp: number | null;
  newRrpStr: string | null;
  hasChange: boolean;
}

function BatchPriceEditModal({
  details,
  externalBusyRef,
  onClose,
  onSaved,
}: {
  details: AdjudicationDetailResult[];
  externalBusyRef?: MutableRefObject<boolean>;
  onClose: () => void;
  onSaved: () => void;
}): ReactNode {
  const { message } = App.useApp();
  const hasMulti = details.some((d) => d.candidates.length > 1);
  const [targetScope, setTargetScope] = useState<'picked' | 'all'>('picked');
  const [editMode, setEditMode] = useState<'fixed' | 'pct'>('fixed');
  const [fixedPrice, setFixedPrice] = useState<number | null>(null);
  const [fixedRrp, setFixedRrp] = useState<number | null>(null);
  const [pctPrice, setPctPrice] = useState<number | null>(null);
  const [pctRrp, setPctRrp] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const saveBusyRef = useRef(false);

  const targetCandidates = useMemo(() => {
    const out: { group: AdjudicationQueueItem; cand: AdjudicationCandidate }[] = [];
    const seen = new Set<string>();
    for (const d of details) {
      const list =
        targetScope === 'all'
          ? d.candidates
          : [d.candidates.find((c) => c.isPicked) ?? d.candidates.find((c) => c.isRulePicked) ?? d.candidates[0]].filter(
              (c): c is AdjudicationCandidate => Boolean(c),
            );
      for (const c of list) {
        if (!c.rowId || seen.has(c.rowId)) continue;
        seen.add(c.rowId);
        out.push({ group: d.group, cand: c });
      }
    }
    return out;
  }, [details, targetScope]);

  const previewRows = useMemo<BatchPriceEditPreview[]>(() => {
    return targetCandidates.map(({ group, cand }) => {
      let newPriceStr: string | null = null;
      let newRrpStr: string | null = null;
      if (editMode === 'fixed') {
        if (fixedPrice != null && Number.isFinite(fixedPrice)) newPriceStr = String(fixedPrice);
        if (fixedRrp != null && Number.isFinite(fixedRrp)) newRrpStr = String(fixedRrp);
      } else {
        if (pctPrice != null && Number.isFinite(pctPrice) && cand.price != null && cand.price > 0) {
          newPriceStr = applyPctDelta(cand.price, pctPrice);
        }
        if (pctRrp != null && Number.isFinite(pctRrp) && cand.rrp != null && cand.rrp > 0) {
          newRrpStr = applyPctDelta(cand.rrp, pctRrp);
        }
      }
      const newPrice = newPriceStr ? Number(newPriceStr) : cand.price;
      const newRrp = newRrpStr ? Number(newRrpStr) : cand.rrp;
      const hasChange =
        (newPriceStr != null && newPriceStr !== '' && Number(newPriceStr) !== cand.price) ||
        (newRrpStr != null && newRrpStr !== '' && Number(newRrpStr) !== cand.rrp);
      return {
        rowId: cand.rowId,
        label: `${fullModelName(group.brand, group.displayName)} · ${shortWeek(group.week)} · ${group.platform}${cand.color || cand.store ? `（${[cand.color, cand.store].filter(Boolean).join(' / ')}）` : ''}`,
        currency: group.currency,
        oldPrice: cand.price,
        newPrice,
        newPriceStr: newPriceStr && Number(newPriceStr) !== cand.price ? newPriceStr : null,
        oldRrp: cand.rrp,
        newRrp,
        newRrpStr: newRrpStr && Number(newRrpStr) !== cand.rrp ? newRrpStr : null,
        hasChange,
      };
    });
  }, [targetCandidates, editMode, fixedPrice, fixedRrp, pctPrice, pctRrp]);

  const invalidReason = useMemo(() => {
    if (editMode === 'fixed') {
      if (fixedPrice == null && fixedRrp == null) return '请至少填写平台成交价或平台划线价';
      if ((fixedPrice != null && fixedPrice <= 0) || (fixedRrp != null && fixedRrp <= 0)) return '价格须大于 0';
    } else {
      if (pctPrice == null && pctRrp == null) return '请至少填写一项调幅百分比';
      if (
        (pctPrice != null && previewRows.some((r) => r.oldPrice != null && r.oldPrice > 0 && !applyPctDelta(r.oldPrice, pctPrice))) ||
        (pctRrp != null && previewRows.some((r) => r.oldRrp != null && r.oldRrp > 0 && !applyPctDelta(r.oldRrp, pctRrp)))
      ) {
        return '调整后价格须大于 0';
      }
    }
    return null;
  }, [editMode, fixedPrice, fixedRrp, pctPrice, pctRrp, previewRows]);

  const changedRows = previewRows.filter((r) => r.hasChange);

  const handleSave = async (): Promise<void> => {
    if (invalidReason || !changedRows.length || busy || saveBusyRef.current || externalBusyRef?.current) return;
    saveBusyRef.current = true;
    if (externalBusyRef) externalBusyRef.current = true;
    setBusy(true);
    try {
      const upserts: TableRow[] = changedRows.map((r) => ({
        行ID: r.rowId,
        ...(r.newPriceStr != null ? { 平台成交价: r.newPriceStr } : {}),
        ...(r.newRrpStr != null ? { 平台划线价: r.newRrpStr } : {}),
      }));
      await writeRows('价格主表', upserts, [], `裁决台批量改价-${upserts.length}行`, { patch: true });
      const refreshed = await refreshPack('draft');
      message.success(`已批量更新 ${upserts.length} 行价格${rawRefreshNote(refreshed)}`);
      onSaved();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      saveBusyRef.current = false;
      if (externalBusyRef) externalBusyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`批量改价（已选 ${details.length} 组 · ${targetCandidates.length} 行）`}
      open
      width={680}
      onCancel={() => !busy && onClose()}
      destroyOnHidden
      footer={(
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button size="small" disabled={busy} onClick={onClose}>取消</Button>
          <Button
            size="small"
            type="primary"
            loading={busy}
            disabled={!!invalidReason || changedRows.length === 0}
            data-testid="adj-batch-edit-submit"
            onClick={() => void handleSave()}
          >
            确认改价（{changedRows.length} 行）
          </Button>
        </div>
      )}
    >
      <div data-testid="adj-batch-edit-modal" style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: space.md, alignItems: 'center' }}>
          {hasMulti && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: adminFont.body }}>
              <span style={{ color: color.mute }}>修改对象</span>
              <Segmented
                size="small"
                value={targetScope}
                onChange={(v) => setTargetScope(v as 'picked' | 'all')}
                options={[
                  { value: 'picked', label: '当前取价候选' },
                  { value: 'all', label: '组内全部候选' },
                ]}
              />
            </div>
          )}
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: adminFont.body }}>
            <span style={{ color: color.mute }}>改价方式</span>
            <Segmented
              size="small"
              data-testid="adj-batch-edit-mode"
              value={editMode}
              onChange={(v) => setEditMode(v as 'fixed' | 'pct')}
              options={[
                { value: 'fixed', label: '固定值' },
                { value: 'pct', label: '按比例调价 (%)' },
              ]}
            />
          </div>
        </div>

        {editMode === 'fixed' ? (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.md }}>
            <div>
              <div style={{ fontSize: adminFont.body, fontWeight: 500, color: color.ink, marginBottom: 4 }}>平台成交价（本币）</div>
              <InputNumber
                size="small"
                min={0.01}
                precision={2}
                placeholder="留空表示不修改"
                aria-label="批量平台成交价"
                data-testid="adj-batch-price-input"
                value={fixedPrice}
                onChange={(v) => setFixedPrice(v)}
                style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }}
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.body, fontWeight: 500, color: color.ink, marginBottom: 4 }}>平台划线价（本币）</div>
              <InputNumber
                size="small"
                min={0.01}
                precision={2}
                placeholder="留空表示不修改"
                aria-label="批量平台划线价"
                data-testid="adj-batch-rrp-input"
                value={fixedRrp}
                onChange={(v) => setFixedRrp(v)}
                style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }}
              />
            </div>
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.md }}>
            <div>
              <div style={{ fontSize: adminFont.body, fontWeight: 500, color: color.ink, marginBottom: 4 }}>平台成交价调幅</div>
              <InputNumber
                size="small"
                min={-99}
                max={1000}
                step={5}
                precision={1}
                addonAfter="%"
                placeholder="例如 -10 表示降价 10%"
                aria-label="成交价调幅百分比"
                data-testid="adj-batch-price-pct-input"
                value={pctPrice}
                onChange={(v) => setPctPrice(v)}
                style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }}
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.body, fontWeight: 500, color: color.ink, marginBottom: 4 }}>平台划线价调幅</div>
              <InputNumber
                size="small"
                min={-99}
                max={1000}
                step={5}
                precision={1}
                addonAfter="%"
                placeholder="例如 -10"
                aria-label="划线价调幅百分比"
                data-testid="adj-batch-rrp-pct-input"
                value={pctRrp}
                onChange={(v) => setPctRrp(v)}
                style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }}
              />
            </div>
          </div>
        )}

        <div>
          <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>
            目标行预览（共 {previewRows.length} 行，将写入 {changedRows.length} 行变更）
          </div>
          <div
            data-testid="adj-batch-edit-preview"
            style={{ maxHeight: 210, overflowY: 'auto', border: `1px solid ${color.hairline}`, borderRadius: 6 }}
          >
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: adminFont.body, fontVariantNumeric: 'tabular-nums' }}>
              <thead>
                <tr style={{ background: color.canvasSoft, borderBottom: `1px solid ${color.hairline}` }}>
                  <th style={{ textAlign: 'left', padding: '5px 8px', fontWeight: 500, color: color.mute }}>目标行</th>
                  <th style={{ textAlign: 'right', padding: '5px 8px', fontWeight: 500, color: color.mute }}>成交价</th>
                  <th style={{ textAlign: 'right', padding: '5px 8px', fontWeight: 500, color: color.mute }}>划线价</th>
                </tr>
              </thead>
              <tbody>
                {previewRows.slice(0, 80).map((r) => (
                  <tr key={r.rowId} style={{ borderBottom: `1px solid ${color.hairline}` }}>
                    <td style={{ padding: '4px 8px', color: color.ink }}>{r.label}</td>
                    <td style={{ padding: '4px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <span style={{ color: color.mute }}>{fmtLocalInt(r.oldPrice, r.currency)}</span>
                      {r.newPriceStr != null && (
                        <>
                          {' → '}
                          <b style={{ color: selectSoftInk }}>{fmtLocalInt(r.newPrice, r.currency)}</b>
                        </>
                      )}
                    </td>
                    <td style={{ padding: '4px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <span style={{ color: color.mute }}>{fmtLocalInt(r.oldRrp, r.currency)}</span>
                      {r.newRrpStr != null && (
                        <>
                          {' → '}
                          <b style={{ color: selectSoftInk }}>{fmtLocalInt(r.newRrp, r.currency)}</b>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </Modal>
  );
}

export interface PriceAdjudicationViewProps {
  canEdit: boolean;
  filters: PriceFilters;
  onFiltersChange: (patch: Partial<PriceFilters>) => void;
  flushSearchRef?: { current: (() => PriceFilters) | null };
  onOpenRecrawl: (row: TableRow) => void;
  onOpenIgnore: (issue: CleanIssue) => void;
  onOpenGapList: () => void;
  onOpenThresholds: () => void;
  onOpenCandidateModal: (row: TableRow) => void;
  onDeleteCandidate: (row: TableRow) => void;
  onDeleteWeek: (row: TableRow) => void;
  onStatsReady?: (stats: AdjudicationStats, queueCounts?: Record<AdjudicationQueueKind, number>) => void;
  onMutated: () => void;
  onSwitchToTable: () => void;
  reloadToken: number;
}

const QUEUE_PAGE_SIZE = 60;

export default function PriceAdjudicationView({
  canEdit,
  filters,
  onFiltersChange,
  flushSearchRef,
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
  const [queue, setQueue] = useState<AdjudicationQueueKind>('outlier');
  const [onlyObviousMom, setOnlyObviousMom] = useState(false);
  const [items, setItems] = useState<AdjudicationQueueItem[]>([]);
  const [total, setTotal] = useState(0);
  const [switchableTotal, setSwitchableTotal] = useState(0);
  const [switchableAllIds, setSwitchableAllIds] = useState<string[]>([]);
  const [obviousMomTotal, setObviousMomTotal] = useState(0);
  const [suppressedHistoricalSingle, setSuppressedHistoricalSingle] = useState(0);
  const [smoothModalOpen, setSmoothModalOpen] = useState(false);
  const [smoothLoading, setSmoothLoading] = useState(false);
  const [smoothPreview, setSmoothPreview] = useState<SmoothAdoptPreviewResult | null>(null);
  const [smoothError, setSmoothError] = useState<string | null>(null);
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
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdjudicationDetailResult | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [pickedCandIdx, setPickedCandIdx] = useState<number>(0);
  const [busy, setBusy] = useState(false);

  const [selectedGroupIds, setSelectedGroupIds] = useState<ReadonlySet<string>>(new Set());
  const detailCacheRef = useRef<Map<string, AdjudicationDetailResult>>(new Map());
  const [batchBusy, setBatchBusy] = useState<string | null>(null);
  const mutationBusyRef = useRef(false);
  const [batchIgnoreOpen, setBatchIgnoreOpen] = useState(false);
  const [batchIgnoreNote, setBatchIgnoreNote] = useState('批量人工确认忽略');
  const [batchEditDetails, setBatchEditDetails] = useState<AdjudicationDetailResult[] | null>(null);
  const [batchDeleteDetails, setBatchDeleteDetails] = useState<AdjudicationDetailResult[] | null>(null);

  /** 本次会话中已采信的组 ID 集合（队列里即时标 ✓ 并变淡） */
  const [sessionDone, setSessionDone] = useState<ReadonlySet<string>>(new Set());
  /** 底部即时撤销条 */
  const [undoToast, setUndoToast] = useState<UndoRecord | null>(null);
  const undoTimerRef = useRef<number>(0);

  const [qInput, setQInput] = useState(filters.q ?? '');
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const qTimerRef = useRef<number>(0);

  useEffect(() => {
    setQInput((prev) => (prev.trim() === (filters.q ?? '') ? prev : (filters.q ?? '')));
  }, [filters.q]);

  const flushSearch = useCallback((): PriceFilters => {
    window.clearTimeout(qTimerRef.current);
    const nextQ = qInput.trim() || undefined;
    if ((nextQ ?? '') !== (filtersRef.current.q ?? '')) {
      const merged: PriceFilters = { ...filtersRef.current, q: nextQ };
      filtersRef.current = merged;
      onFiltersChange({ q: nextQ });
      return merged;
    }
    return filtersRef.current;
  }, [qInput, onFiltersChange]);

  useEffect(() => {
    if (!flushSearchRef) return undefined;
    flushSearchRef.current = flushSearch;
    return () => {
      flushSearchRef.current = null;
    };
  }, [flushSearch, flushSearchRef]);

  useEffect(() => {
    const nextQ = qInput.trim() || undefined;
    if ((nextQ ?? '') === (filters.q ?? '')) return undefined;
    qTimerRef.current = window.setTimeout(() => {
      onFiltersChange({ q: nextQ });
    }, 250);
    return () => window.clearTimeout(qTimerRef.current);
  }, [qInput, filters.q, onFiltersChange]);

  const queueReqRef = useRef(0);
  const detailReqRef = useRef(0);
  const smoothPreviewSeqRef = useRef(0);
  const onStatsReadyRef = useRef(onStatsReady);
  onStatsReadyRef.current = onStatsReady;

  const configVersion = useConfigVersion();
  const countryOptions = useMemo(() => buildRegionOptions(dimRegion.filter((r) => r.enabled)), [configVersion]);
  const selectedCountryPath = useMemo(() => {
    if (!filters.国家编码) return undefined;
    const selected = dimRegion.find((r) => r.country_code === filters.国家编码);
    return selected ? [selected.region_code, selected.country_code] : [filters.国家编码];
  }, [filters.国家编码, configVersion]);
  const brandOpts = useMemo(
    () => productOptionsFor(filters.国家编码 ?? '').map((b) => ({ value: b.value, label: brandLabelOf(b.value), title: b.value })),
    [filters.国家编码, configVersion],
  );
  const platformOpts = useMemo(
    () =>
      [...new Set(dimChannel.filter((c) => !filters.国家编码 || c.country_code === filters.国家编码).map((c) => c.platform))]
        .sort()
        .map((p) => ({ value: p, label: p })),
    [filters.国家编码, configVersion],
  );

  const loadedCountRef = useRef(0);
  loadedCountRef.current = items.length;
  const effectiveOnlyObvious = queue === 'mom' && onlyObviousMom;
  const filterSig = `${queue}|${effectiveOnlyObvious ? '1' : '0'}|${filters.国家编码 ?? ''}|${filters.产业 ?? ''}|${filters.品牌 ?? ''}|${filters.型号 ?? ''}|${filters.平台 ?? ''}|${filters.q ?? ''}`;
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
          onlyObvious: effectiveOnlyObvious || undefined,
        });
        if (seq !== queueReqRef.current) return;
        setCounts(res.queueCounts);
        setTotal(res.total);
        setSwitchableTotal(res.switchableTotal ?? res.items.filter((x) => Boolean(x.normalCandidateRowId)).length);
        setSwitchableAllIds(
          res.switchableGroupIds ?? res.items.filter((x) => Boolean(x.normalCandidateRowId)).map((x) => x.id),
        );
        setObviousMomTotal(res.obviousMomTotal ?? res.items.filter((x) => Boolean(x.obviousMomOutlier)).length);
        setSuppressedHistoricalSingle(res.stats?.suppressedHistoricalSingle ?? 0);
        onStatsReadyRef.current?.(res.stats, res.queueCounts);
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
        if (!append) {
          const validIds = new Set(res.items.map((x) => x.id));
          setSelectedGroupIds((prev) => {
            if (!prev.size) return prev;
            const kept = new Set([...prev].filter((id) => validIds.has(id)));
            return kept.size === prev.size ? prev : kept;
          });
          setSelectedId((prevSel) => {
            if (prevSel && res.items.some((x) => x.id === prevSel)) return prevSel;
            return res.items[0]?.id ?? null;
          });
        }
      } catch (e) {
        if (seq === queueReqRef.current) setQueueError(apiErrorText(e));
      } finally {
        if (seq === queueReqRef.current) {
          setHasLoadedOnce(true);
          setQueueLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [queue, effectiveOnlyObvious, filters.国家编码, filters.产业, filters.品牌, filters.型号, filters.平台, filters.q],
  );

  useEffect(() => {
    const filterChanged = prevFilterSigRef.current !== filterSig;
    prevFilterSigRef.current = filterSig;
    detailCacheRef.current.clear();
    if (filterChanged) setSelectedGroupIds(new Set());
    const keepLimit = filterChanged ? QUEUE_PAGE_SIZE : Math.max(QUEUE_PAGE_SIZE, loadedCountRef.current);
    void loadQueue(0, false, keepLimit);
    return () => {
      queueReqRef.current += 1;
    };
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
      detailCacheRef.current.set(groupId, res);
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
      return undefined;
    }
    void loadDetail(selectedId);
    return () => {
      detailReqRef.current += 1;
    };
  }, [selectedId, loadDetail, reloadToken]);

  useEffect(() => () => {
    window.clearTimeout(undoTimerRef.current);
    queueReqRef.current += 1;
    detailReqRef.current += 1;
    smoothPreviewSeqRef.current += 1;
  }, []);

  const showUndoToast = (rec: UndoRecord): void => {
    window.clearTimeout(undoTimerRef.current);
    setUndoToast(rec);
    undoTimerRef.current = window.setTimeout(() => setUndoToast(null), 6500);
  };

  const selectedCand = detail?.candidates[pickedCandIdx] ?? null;

  /** 采信 / 确认规则取价 / 取消采信 */
  const handleAdopt = useCallback(async (): Promise<void> => {
    if (!canEdit || !detail || !selectedCand || busy || batchBusy || mutationBusyRef.current || detailLoading || detail.group.id !== selectedId) return;
    mutationBusyRef.current = true;
    setBusy(true);
    const gid = detail.group.id;
    const prevRowsSnapshot = detail.candidates.map((c) => ({ ...c.row }));
    try {
      if (selectedCand.trusted) {
        await writeRows('价格主表', [{ 行ID: selectedCand.rowId, 采信: '' }], [], `取消采信-${selectedCand.rowId}`, { patch: true });
        const refreshed = await refreshPack('draft');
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
        message.success(`已取消采信${rawRefreshNote(refreshed)}`);
        await loadDetail(gid);
        onMutated();
      } else {
        const cleared: TableRow[] = detail.candidates
          .filter((c) => c.rowId !== selectedCand.rowId && c.trusted)
          .map((c) => ({ 行ID: c.rowId, 采信: '' }));
        await writeRows('价格主表', [{ 行ID: selectedCand.rowId, 采信: '是' }, ...cleared], [], `采信-${selectedCand.rowId}`, { patch: true });
        const refreshed = await refreshPack('draft');

        // 仅保存受影响行的原采信态供即时撤销（局部补丁）
        const restoreRows = prevRowsSnapshot
          .filter((r) => r['行ID'] === selectedCand.rowId || cleared.some((c) => c['行ID'] === r['行ID']))
          .map((r) => ({ 行ID: r['行ID'], 采信: r['采信'] ?? '' }));
        const priceTxt = fmtLocalInt(selectedCand.price, detail.group.currency);
        const toastLabel = `已采信 ${shortWeek(detail.group.week)} · ${candDisplayLabel(selectedCand)} · ${priceTxt}${refreshed.ok ? '，已写入 Raw 清洗区（发布/确认清洗写入展示明细后生效）' : '（草稿预览刷新失败）'}`;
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
      mutationBusyRef.current = false;
      setBusy(false);
    }
  }, [canEdit, detail, selectedCand, busy, batchBusy, detailLoading, selectedId, items, sessionDone, loadDetail, onMutated, message]);

  const handleUndo = useCallback(async (): Promise<void> => {
    if (!undoToast || busy || batchBusy || mutationBusyRef.current) return;
    const rec = undoToast;
    window.clearTimeout(undoTimerRef.current);
    setUndoToast(null);
    mutationBusyRef.current = true;
    setBusy(true);
    try {
      await writeRows('价格主表', rec.restoreRows, [], `撤销采信-${rec.groupId}`, { patch: true });
      const refreshed = await refreshPack('draft');
      detailCacheRef.current.clear();
      const undoGroupSet = new Set(rec.groupIds?.length ? rec.groupIds : [rec.groupId]);
      const isMultiGroupUndo = undoGroupSet.size > 1;
      setSessionDone((prev) => {
        const next = new Set(prev);
        for (const gid of undoGroupSet) next.delete(gid);
        return next;
      });
      if (!isMultiGroupUndo) {
        const restoredAdopted = rec.restoreRows.find((r) => (r['采信'] || '').trim() === '是');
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
      } else {
        void loadQueue(0, false, Math.max(QUEUE_PAGE_SIZE, loadedCountRef.current));
      }
      setSelectedId(rec.groupId);
      await loadDetail(rec.groupId);
      message.success(`已撤销采信${rawRefreshNote(refreshed)}`);
      onMutated();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      mutationBusyRef.current = false;
      setBusy(false);
    }
  }, [undoToast, busy, batchBusy, loadDetail, loadQueue, onMutated, message]);

  const toggleGroupCheck = useCallback((groupId: string, checked: boolean): void => {
    setSelectedGroupIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(groupId);
      else next.delete(groupId);
      return next;
    });
  }, []);

  /** 确保所选全部取价组的详情已拉取（并发上限 4） */
  const ensureSelectedDetails = useCallback(
    async (ids: string[]): Promise<AdjudicationDetailResult[]> => {
      const byId = new Map<string, AdjudicationDetailResult>();
      const missing: string[] = [];
      for (const gid of ids) {
        if (detail && detail.group.id === gid) {
          detailCacheRef.current.set(gid, detail);
          byId.set(gid, detail);
        } else if (detailCacheRef.current.has(gid)) {
          byId.set(gid, detailCacheRef.current.get(gid)!);
        } else {
          missing.push(gid);
        }
      }
      if (missing.length > 0) {
        let cursor = 0;
        const worker = async (): Promise<void> => {
          while (cursor < missing.length) {
            const gid = missing[cursor++];
            const res = await fetchAdjudicationDetail(gid);
            detailCacheRef.current.set(gid, res);
            byId.set(gid, res);
          }
        };
        await Promise.all(Array.from({ length: Math.min(4, missing.length) }, worker));
      }
      return ids.map((id) => byId.get(id)).filter((d): d is AdjudicationDetailResult => Boolean(d));
    },
    [detail],
  );

  const selectedIdList = useMemo(() => items.filter((it) => selectedGroupIds.has(it.id)).map((it) => it.id), [items, selectedGroupIds]);
  const switchableLoadedIds = useMemo(() => items.filter((it) => Boolean(it.normalCandidateRowId)).map((it) => it.id), [items]);
  const selectedSwitchableIds = useMemo(
    () => items.filter((it) => selectedGroupIds.has(it.id) && Boolean(it.normalCandidateRowId)).map((it) => it.id),
    [items, selectedGroupIds],
  );

  const handleBatchSwitchNormal = async (targetIds?: string[]): Promise<void> => {
    const ids = targetIds ?? selectedIdList;
    if (!canEdit || !ids.length || batchBusy || busy || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    setBatchBusy(targetIds ? 'normal-all' : 'normal');
    try {
      const res = await batchSwitchNormalCandidates(ids);
      if (res.switched > 0) {
        const refreshed = await refreshPack('draft');
        if (res.restoreRows?.length) {
          showUndoToast({
            groupId: res.switchedGroupIds?.[0] ?? ids[0],
            groupIds: res.switchedGroupIds ?? ids,
            label: `已切至正常候选 ${res.switched} 组${refreshed.ok ? '，已写入 Raw 清洗区（发布/确认清洗写入展示明细后生效）' : ''}`,
            restoreRows: res.restoreRows,
          });
        }
        setSessionDone((prev) => new Set([...prev, ...(res.switchedGroupIds ?? [])]));
        setSelectedGroupIds(new Set());
        detailCacheRef.current.clear();
        const skipCount = (res.noNormalCandidate ?? 0) + (res.alreadyNormal ?? 0);
        message.success(
          `已将 ${res.switched} 组切换为正常候选${skipCount > 0 ? `（已跳过 ${skipCount} 组无替代正常候选）` : ''}${rawRefreshNote(refreshed)}`,
        );
        onMutated();
      } else {
        message.info('当前范围内暂无可切换的正常替代候选');
      }
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      mutationBusyRef.current = false;
      setBatchBusy(null);
    }
  };

  const handleBatchAdoptStrategy = async (strategy: BatchAdoptStrategy): Promise<void> => {
    if (!canEdit || !selectedIdList.length || batchBusy || busy || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    setBatchBusy(`strategy:${strategy}`);
    try {
      const res = await batchAdoptCandidates(selectedIdList, strategy);
      if (res.adopted > 0) {
        const refreshed = await refreshPack('draft');
        if (res.restoreRows?.length) {
          showUndoToast({
            groupId: res.adoptedGroupIds?.[0] ?? selectedIdList[0],
            groupIds: res.adoptedGroupIds ?? selectedIdList,
            label: `已按策略批量采信 ${res.adopted} 组${res.switchedNormal > 0 ? `（含切正常候选 ${res.switchedNormal} 组）` : ''}${refreshed.ok ? '，已写入 Raw 清洗区（发布/确认清洗写入展示明细后生效）' : ''}`,
            restoreRows: res.restoreRows,
          });
        }
        setSessionDone((prev) => new Set([...prev, ...(res.adoptedGroupIds ?? [])]));
        setSelectedGroupIds(new Set());
        detailCacheRef.current.clear();
        const skippedNote = res.alreadyAdopted > 0 ? `（另有 ${res.alreadyAdopted} 组已采信目标候选）` : '';
        message.success(
          `已批量采信 ${res.adopted} 组${res.switchedNormal > 0 ? `，其中 ${res.switchedNormal} 组切至正常候选消除异常` : ''}${skippedNote}${rawRefreshNote(refreshed)}`,
        );
        onMutated();
      } else {
        message.info(res.alreadyAdopted > 0 ? '所选取价组已全部采信对应策略候选' : '所选取价组暂无可采信的有效候选');
      }
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      mutationBusyRef.current = false;
      setBatchBusy(null);
    }
  };

  const openSmoothPreview = useCallback(async (): Promise<void> => {
    if (!canEdit || batchBusy) return;
    const seq = ++smoothPreviewSeqRef.current;
    setSmoothModalOpen(true);
    setSmoothLoading(true);
    setSmoothError(null);
    setSmoothPreview(null);
    try {
      const res = await fetchSmoothAdoptPreview({
        cc: filters.国家编码,
        industry: filters.产业,
        brand: filters.品牌,
        model: filters.型号,
        platform: filters.平台,
        q: filters.q,
        limit: 120,
      });
      if (seq !== smoothPreviewSeqRef.current) return;
      setSmoothPreview(res);
    } catch (e) {
      if (seq !== smoothPreviewSeqRef.current) return;
      setSmoothError(apiErrorText(e));
    } finally {
      if (seq === smoothPreviewSeqRef.current) setSmoothLoading(false);
    }
  }, [canEdit, batchBusy, filters.国家编码, filters.产业, filters.品牌, filters.型号, filters.平台, filters.q]);

  const runSmoothAutoAdopt = useCallback(async (): Promise<void> => {
    if (!canEdit || !smoothPreview || !smoothPreview.groupIds.length || batchBusy || busy || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    setBatchBusy('smooth-auto');
    try {
      const res = await batchAdoptCandidates(smoothPreview.groupIds, 'smooth_coherent');
      smoothPreviewSeqRef.current += 1;
      setSmoothModalOpen(false);
      setSmoothPreview(null);
      if (res.adopted > 0) {
        const refreshed = await refreshPack('draft');
        if (res.restoreRows?.length) {
          showUndoToast({
            groupId: res.adoptedGroupIds?.[0] ?? smoothPreview.groupIds[0],
            groupIds: res.adoptedGroupIds ?? smoothPreview.groupIds,
            label: `已按「最平滑 + 颜色连贯」批量采信 ${res.adopted} 组${refreshed.ok ? '，已写入 Raw 清洗区（发布/确认清洗写入展示明细后生效）' : ''}`,
            restoreRows: res.restoreRows,
          });
        }
        setSessionDone((prev) => new Set([...prev, ...(res.adoptedGroupIds ?? [])]));
        setSelectedGroupIds(new Set());
        detailCacheRef.current.clear();
        message.success(`已按最平滑 + 颜色连贯批量采信 ${res.adopted} 组${rawRefreshNote(refreshed)}`);
        onMutated();
      } else {
        message.info('当前范围内所有多候选组已处于最平滑轨道');
      }
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      mutationBusyRef.current = false;
      setBatchBusy(null);
    }
  }, [canEdit, smoothPreview, batchBusy, busy, showUndoToast, message, onMutated]);

  const handleBatchAdoptRule = async (): Promise<void> => {
    if (!canEdit || !selectedIdList.length || batchBusy || busy || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    setBatchBusy('adopt');
    try {
      const details = await ensureSelectedDetails(selectedIdList);
      const patchById = new Map<string, TableRow>();
      const adoptedIds = new Set<string>();
      for (const d of details) {
        const ruleCand =
          d.candidates.find((c) => c.isRulePicked) ??
          d.candidates.find((c) => c.rowId === d.group.rulePickedRowId) ??
          d.candidates.find((c) => c.isPicked);
        if (!ruleCand?.rowId) continue;
        adoptedIds.add(d.group.id);
        for (const c of d.candidates) {
          if (c.rowId && c.rowId !== ruleCand.rowId && c.trusted) {
            patchById.set(c.rowId, { 行ID: c.rowId, 采信: '' });
          }
        }
        if (!ruleCand.trusted) {
          patchById.set(ruleCand.rowId, { 行ID: ruleCand.rowId, 采信: '是' });
        }
      }
      const upserts = [...patchById.values()];
      if (!upserts.length) {
        message.info('所选取价组已全部采信规则价');
        return;
      }
      await writeRows('价格主表', upserts, [], `批量采信规则价-${adoptedIds.size}组`, { patch: true });
      const refreshed = await refreshPack('draft');
      setSessionDone((prev) => new Set([...prev, ...adoptedIds]));
      setSelectedGroupIds(new Set());
      detailCacheRef.current.clear();
      message.success(`已批量采信 ${adoptedIds.size} 组规则价${rawRefreshNote(refreshed)}`);
      onMutated();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      mutationBusyRef.current = false;
      setBatchBusy(null);
    }
  };

  const openBatchEdit = async (): Promise<void> => {
    if (!canEdit || !selectedIdList.length || batchBusy || busy || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    setBatchBusy('open-edit');
    try {
      const details = await ensureSelectedDetails(selectedIdList);
      setBatchEditDetails(details);
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      mutationBusyRef.current = false;
      setBatchBusy(null);
    }
  };

  const handleBatchIgnore = async (): Promise<void> => {
    const note = batchIgnoreNote.trim();
    if (!canEdit || !selectedIdList.length || !note || batchBusy || busy || mutationBusyRef.current) return;
    setBatchIgnoreOpen(false);
    mutationBusyRef.current = true;
    setBatchBusy('ignore');
    try {
      const details = await ensureSelectedDetails(selectedIdList);
      const seen = new Set<string>();
      const issueIds: string[] = [];
      for (const d of details) {
        for (const iss of d.issues) {
          if (!iss.id || seen.has(iss.id)) continue;
          seen.add(iss.id);
          issueIds.push(iss.id);
        }
      }
      if (!issueIds.length) {
        message.info('所选取价组当前没有可忽略的异常记录');
        return;
      }
      const out = await ignoreIssuesBatch(issueIds, note);
      setSelectedGroupIds(new Set());
      detailCacheRef.current.clear();
      message.success(`已批量忽略 ${out.ignored} 条异常`);
      onMutated();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      mutationBusyRef.current = false;
      setBatchBusy(null);
    }
  };

  const handleBatchRecrawl = async (): Promise<void> => {
    if (!canEdit || !selectedIdList.length || batchBusy || busy || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    setBatchBusy('recrawl');
    try {
      const details = await ensureSelectedDetails(selectedIdList);
      let existing: Set<string> | null = null;
      try {
        existing = new Set((await fetchAllRows('补采任务', { filters: { 状态: '待补采' } })).rows.map(taskLocateKey));
      } catch {
        /* 读取已有待补采任务失败时仅批内去重 */
      }
      const seen = new Set<string>();
      const tasks: TableRow[] = [];
      let skipped = 0;
      for (const d of details) {
        const picked = d.candidates.find((c) => c.isPicked) ?? d.candidates[0];
        if (!picked?.row) continue;
        const row = picked.row;
        const task: TableRow = { 备注: '' };
        for (const c of RECRAWL_COPY_COLS) task[c] = row[c] ?? '';
        task['创建时间'] = localStamp();
        task['状态'] = '待补采';
        task['原因'] = coreLabelsOf(d.group.anomalyKinds).join('、') || '裁决台批量重新采集并补录';
        task['关联行ID'] = row['行ID'] ?? '';
        const k = taskLocateKey(task);
        if (seen.has(k)) continue;
        seen.add(k);
        if (existing?.has(k)) {
          skipped += 1;
          continue;
        }
        tasks.push(task);
      }
      if (!tasks.length) {
        message.info(skipped ? '所选取价组均已有待补采任务' : '没有可生成补采任务的取价组');
        return;
      }
      await writeRows('补采任务', tasks, [], `裁决台批量补采-${tasks.length}组`);
      setSelectedGroupIds(new Set());
      message.success(`已批量生成 ${tasks.length} 条补采任务${skipped ? `（另有 ${skipped} 组已有待补采任务）` : ''}`);
      onMutated();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      mutationBusyRef.current = false;
      setBatchBusy(null);
    }
  };

  const openBatchDelete = async (): Promise<void> => {
    if (!canEdit || !selectedIdList.length || batchBusy || busy || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    setBatchBusy('open-delete');
    try {
      const details = await ensureSelectedDetails(selectedIdList);
      setBatchDeleteDetails(details);
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      mutationBusyRef.current = false;
      setBatchBusy(null);
    }
  };

  const batchDeleteRowIds = useMemo(() => {
    if (!batchDeleteDetails) return [];
    const ids = new Set<string>();
    for (const d of batchDeleteDetails) {
      for (const c of d.candidates) {
        if (c.rowId) ids.add(c.rowId);
      }
    }
    return [...ids];
  }, [batchDeleteDetails]);

  const runBatchDelete = async (): Promise<void> => {
    if (!batchDeleteDetails || !batchDeleteRowIds.length || batchBusy || busy || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    setBatchBusy('delete');
    try {
      const out = await writeRows('价格主表', [], batchDeleteRowIds, `批量删异常周-${batchDeleteDetails.length}组`);
      const refreshed = await refreshPack('draft');
      setBatchDeleteDetails(null);
      setSelectedGroupIds(new Set());
      detailCacheRef.current.clear();
      message.success(`已删除 ${out.deleted ?? batchDeleteRowIds.length} 条候选行${rawRefreshNote(refreshed)}`);
      onMutated();
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      mutationBusyRef.current = false;
      setBatchBusy(null);
    }
  };

  // 键盘快捷键：J / K 切换队列，1–9 选择候选，A 采信
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        ((target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'checkbox' && (target as HTMLInputElement).type !== 'radio') ||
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
      } else if ((e.key === 'a' || e.key === 'A') && canEdit && selectedCand && !selectedCand.trusted && !batchBusy && !mutationBusyRef.current) {
        e.preventDefault();
        void handleAdopt();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [items, selectedId, detail, canEdit, selectedCand, batchBusy, handleAdopt]);

  const allLoadedSelected = items.length > 0 && items.every((it) => selectedGroupIds.has(it.id));
  const someLoadedSelected = items.some((it) => selectedGroupIds.has(it.id));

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
                  if (tab.key !== 'mom') setOnlyObviousMom(false);
                  setQueue(tab.key);
                }}
              >
                <span
                  className="lpl-adj-dot"
                  style={{ background: on ? color.onPrimary : tab.redDot ? color.error : color.hairlineStrong }}
                />
                <span>{tab.label}</span>
                <b className="tnum">{!hasLoadedOnce && queueLoading ? '—' : formatInt(c)}</b>
              </button>
            );
          })}
        </div>

        <div className="lpl-adj-filters-right">
          <span style={{ width: 134 }}>
            <RegionCountrySelect
              allowClear
              size="small"
              placeholder="国家"
              ariaLabel="裁决国家筛选"
              options={countryOptions}
              value={selectedCountryPath}
              onChange={(path) => {
                const code = path[path.length - 1];
                onFiltersChange({ 国家编码: code, 品牌: undefined, 型号: undefined, 平台: undefined });
              }}
            />
          </span>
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
          <Select
            allowClear
            size="small"
            popupMatchSelectWidth={false}
            placeholder="品牌"
            aria-label="裁决品牌筛选"
            value={filters.品牌}
            onChange={(v) => onFiltersChange({ 品牌: v, 型号: undefined })}
            options={brandOpts}
            showSearch
            optionFilterProp="label"
            style={{ width: 96 }}
          />
          <Select
            allowClear
            size="small"
            popupMatchSelectWidth={false}
            placeholder="平台"
            aria-label="裁决平台筛选"
            value={filters.平台}
            onChange={(v) => onFiltersChange({ 平台: v })}
            options={platformOpts}
            showSearch
            style={{ width: 98 }}
          />
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索型号 / 品牌 / 店铺 / 规格"
            aria-label="搜索型号 / 品牌 / 店铺 / 规格"
            value={qInput}
            onChange={(e) => {
              const v = e.target.value;
              setQInput(v);
              if (!v) {
                window.clearTimeout(qTimerRef.current);
                if (filters.q) onFiltersChange({ q: undefined });
              }
            }}
            onBlur={() => {
              flushSearch();
            }}
            onPressEnter={() => {
              flushSearch();
            }}
            style={{ width: 176 }}
          />
          {filters.型号 && (
            <button
              type="button"
              data-testid="adj-chip-model"
              aria-label={`移除型号筛选 ${filters.型号}`}
              onClick={() => onFiltersChange({ 型号: undefined })}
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
          {canEdit && (
            <>
              <Tooltip title="全局维特比求解：双向防骤降骤升 + 同款颜色连贯（不交替采信）+ 店铺无差别，先预览差异再确认写入">
                <Button
                  size="small"
                  type="primary"
                  data-testid="adj-smooth-auto-btn"
                  disabled={!!batchBusy}
                  onClick={() => void openSmoothPreview()}
                >
                  一键最平滑采信
                </Button>
              </Tooltip>
              <Button size="small" icon={<SettingOutlined />} data-testid="clean-threshold-btn" onClick={onOpenThresholds}>
                阈值
              </Button>
            </>
          )}
        </div>
      </div>

      {canEdit && selectedGroupIds.size > 0 && (
        <div
          data-testid="adj-batch-bar"
          role="region"
          aria-label="批量裁决操作栏"
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: space.sm,
            padding: `${space.xs + 2}px 20px`,
            background: selectSoft,
            borderBottom: `1px solid ${color.hairline}`,
            fontSize: adminFont.body,
          }}
        >
          <span className="tnum" style={{ fontWeight: 600, color: selectSoftInk }}>
            已选 {formatInt(selectedGroupIds.size)} 组
          </span>
          <Button
            size="small"
            type="link"
            style={{ padding: 0, height: 'auto', fontSize: adminFont.body }}
            disabled={!!batchBusy}
            onClick={() => setSelectedGroupIds(new Set())}
          >
            清空选择
          </Button>
          <span style={{ flex: 1 }} />
          <Button
            size="small"
            type="primary"
            loading={batchBusy === 'normal'}
            disabled={selectedSwitchableIds.length === 0 || !!batchBusy}
            data-testid="adj-batch-normal-btn"
            onClick={() => void handleBatchSwitchNormal()}
          >
            批量切至正常候选（<span className="tnum">{formatInt(selectedSwitchableIds.length)}</span>）
          </Button>
          <Dropdown
            trigger={['click']}
            disabled={!!batchBusy}
            menu={{
              items: (['smooth_coherent', 'normal_first', 'latest_date', 'median_closest', 'rule_lowest'] as BatchAdoptStrategy[]).map((s) => ({
                key: s,
                label: BATCH_STRATEGY_LABEL[s],
                onClick: () => void handleBatchAdoptStrategy(s),
              })),
            }}
          >
            <Button
              size="small"
              loading={Boolean(batchBusy && batchBusy.startsWith('strategy:'))}
              disabled={!!batchBusy}
              data-testid="adj-batch-strategy-btn"
            >
              按策略批量采信 <DownOutlined style={{ fontSize: 10 }} />
            </Button>
          </Dropdown>
          <Button
            size="small"
            loading={batchBusy === 'adopt'}
            disabled={!!batchBusy}
            data-testid="adj-batch-adopt-btn"
            onClick={() => void handleBatchAdoptRule()}
          >
            批量采信规则价
          </Button>
          <Button
            size="small"
            loading={batchBusy === 'open-edit'}
            disabled={!!batchBusy}
            data-testid="adj-batch-edit-btn"
            onClick={() => void openBatchEdit()}
          >
            批量改价
          </Button>
          <Popconfirm
            title="批量忽略所选异常"
            open={batchIgnoreOpen}
            onOpenChange={(open) => {
              if (open) setBatchIgnoreNote('批量人工确认忽略');
              setBatchIgnoreOpen(open);
            }}
            description={
              <div style={{ width: 260, paddingTop: 4 }} onClick={(e) => e.stopPropagation()}>
                <Input
                  size="small"
                  value={batchIgnoreNote}
                  onChange={(e) => setBatchIgnoreNote(e.target.value)}
                  placeholder="忽略备注（必填）"
                  aria-label="批量忽略备注"
                  data-testid="adj-batch-ignore-note"
                />
              </div>
            }
            okText="确认忽略"
            cancelText="取消"
            okButtonProps={{ disabled: !batchIgnoreNote.trim(), loading: batchBusy === 'ignore' }}
            onConfirm={() => void handleBatchIgnore()}
          >
            <Button size="small" loading={batchBusy === 'ignore'} disabled={!!batchBusy} data-testid="adj-batch-ignore-btn">
              批量忽略
            </Button>
          </Popconfirm>
          <Button
            size="small"
            loading={batchBusy === 'recrawl'}
            disabled={!!batchBusy}
            data-testid="adj-batch-recrawl-btn"
            onClick={() => void handleBatchRecrawl()}
          >
            批量补采
          </Button>
          <Button
            size="small"
            danger
            loading={batchBusy === 'open-delete' || batchBusy === 'delete'}
            disabled={!!batchBusy}
            data-testid="adj-batch-delete-btn"
            onClick={() => void openBatchDelete()}
          >
            批量删异常周
          </Button>
        </div>
      )}

      {queueError && (
        <div style={{ padding: `${space.sm}px ${space.lg}px` }}>
          <Alert
            type="error"
            showIcon
            message={`待裁决队列读取失败：${queueError}`}
            action={
              <div style={{ display: 'flex', gap: 6 }}>
                <Button size="small" onClick={() => void loadQueue(0, false)}>重试</Button>
                <Button size="small" onClick={onSwitchToTable}>切到展示明细</Button>
              </div>
            }
          />
        </div>
      )}

      {/* 主工作区：左待裁决队列 + 右裁决面板 */}
      <div className="lpl-adj-split">
        <aside className="lpl-adj-queue" aria-label="待裁决队列" data-testid="adj-queue-list">
          <div className="lpl-adj-qh" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontWeight: 600, color: color.ink, whiteSpace: 'nowrap' }}>待裁决</span>
              <span className="tnum" style={{ fontSize: adminFont.body, color: color.mute, whiteSpace: 'nowrap' }}>
                {!hasLoadedOnce && queueLoading ? '—' : formatInt(total)} 组 · 按价差 / 周倒序
              </span>
              <span style={{ flex: 1 }} />
              <span style={{ fontSize: adminFont.note, color: color.mute, whiteSpace: 'nowrap' }}>
                <kbd className="lpl-kbd">J</kbd> <kbd className="lpl-kbd">K</kbd> 切换
              </span>
            </div>
            {suppressedHistoricalSingle > 0 && (
              <Tooltip title="非最新周且仅单候选的异常既无法切换候选也无历史补采可能，已自动静默不打扰">
                <div className="tnum" style={{ fontSize: adminFont.note, color: color.mute, lineHeight: '16px' }}>
                  已静默 {formatInt(suppressedHistoricalSingle)} 条历史单候选异常
                </div>
              </Tooltip>
            )}
            {queue === 'mom' && (obviousMomTotal > 0 || onlyObviousMom) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 4, fontSize: adminFont.body }}>
                <Tooltip title="偏离邻周基线 ≥ 35% 或单周突刺（前后周价格一致但当周跳变），建议优先批量核实或切正常候选">
                  <Checkbox
                    data-testid="adj-only-obvious-mom"
                    checked={onlyObviousMom}
                    disabled={!!batchBusy}
                    onChange={(e) => setOnlyObviousMom(e.target.checked)}
                  >
                    <span style={{ fontSize: adminFont.body, color: color.error, fontWeight: 500 }}>
                      仅看明显环比异常（<span className="tnum">{formatInt(obviousMomTotal)}</span>）
                    </span>
                  </Checkbox>
                </Tooltip>
              </div>
            )}
            {canEdit && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingTop: 6, borderTop: `1px solid ${color.hairline}`, fontSize: adminFont.body }}>
                <Checkbox
                  data-testid="adj-select-all"
                  checked={allLoadedSelected}
                  indeterminate={someLoadedSelected && !allLoadedSelected}
                  disabled={items.length === 0 || !!batchBusy}
                  onChange={(e) => {
                    if (e.target.checked) {
                      setSelectedGroupIds(new Set(items.map((x) => x.id)));
                    } else {
                      setSelectedGroupIds(new Set());
                    }
                  }}
                >
                  <span style={{ fontSize: adminFont.body, color: color.body }}>全选当前已加载</span>
                </Checkbox>
                <Button
                  size="small"
                  type="link"
                  data-testid="adj-select-switchable"
                  disabled={switchableLoadedIds.length === 0 || !!batchBusy}
                  style={{ padding: 0, height: 'auto', fontSize: adminFont.body }}
                  onClick={() => setSelectedGroupIds(new Set(switchableLoadedIds))}
                >
                  全选可切正常项（<span className="tnum">{formatInt(switchableLoadedIds.length)}</span>）
                </Button>
                {switchableTotal > 0 && switchableAllIds.length > 0 && (
                  <Popconfirm
                    title={`一键切至正常候选（跨分页共 ${formatInt(switchableTotal)} 组）`}
                    description="针对当前筛选下所有存在正常替代候选（贴近邻周基线）的取价组，批量将正常候选标为「采信」，支持一键撤销。"
                    okText="立即批量修复"
                    cancelText="取消"
                    onConfirm={() => void handleBatchSwitchNormal(switchableAllIds)}
                  >
                    <Button
                      size="small"
                      type="link"
                      loading={batchBusy === 'normal-all'}
                      disabled={!!batchBusy}
                      data-testid="adj-batch-switch-all-btn"
                      style={{ padding: 0, height: 'auto', fontSize: adminFont.body, fontWeight: 500 }}
                    >
                      一键修复全队列正常项（<span className="tnum">{formatInt(switchableTotal)}</span>）
                    </Button>
                  </Popconfirm>
                )}
                {selectedGroupIds.size > 0 && (
                  <Button
                    size="small"
                    type="link"
                    data-testid="adj-clear-select"
                    style={{ padding: 0, height: 'auto', fontSize: adminFont.body, marginLeft: 'auto' }}
                    onClick={() => setSelectedGroupIds(new Set())}
                  >
                    清空选择
                  </Button>
                )}
              </div>
            )}
          </div>

          {queueLoading ? (
            <div style={{ padding: 32, textAlign: 'center' }}>
              <Spin size="small" />
            </div>
          ) : items.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={queue === 'outlier' ? '当前筛选下没有离均值差过大的取价组' : '当前队列暂无待处理取价组'}
              style={{ margin: '48px 16px' }}
            />
          ) : (
            <>
              {items.map((it) => {
                const active = it.id === selectedId;
                const done = it.hasAdopted || sessionDone.has(it.id);
                const highSpread = it.spreadPct > 10;
                const checked = selectedGroupIds.has(it.id);
                const coreLabels = coreLabelsOf(it.anomalyKinds);
                return (
                  <div
                    key={it.id}
                    role="button"
                    tabIndex={0}
                    data-testid={`adj-item-${it.id}`}
                    data-active={active || undefined}
                    className={`lpl-adj-item${active ? ' is-on' : ''}${done ? ' is-done' : ''}`}
                    style={{
                      boxSizing: 'border-box',
                      gridTemplateColumns: canEdit ? 'auto auto minmax(0, 1fr) auto' : 'auto minmax(0, 1fr) auto',
                    }}
                    onClick={() => setSelectedId(it.id)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedId(it.id);
                      }
                    }}
                  >
                    {canEdit && (
                      <span
                        style={{ gridRow: '1 / 3', alignSelf: 'center', display: 'inline-flex', alignItems: 'center' }}
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        <Checkbox
                          checked={checked}
                          aria-label={`选择 ${it.displayName || it.model}`}
                          data-testid={`adj-check-${it.id}`}
                          onChange={(e) => toggleGroupCheck(it.id, e.target.checked)}
                        />
                      </span>
                    )}
                    <span className="lpl-adj-wk tnum" title={it.week}>{shortWeek(it.week)}</span>
                    <span className="lpl-adj-title" title={`${fullModelName(it.brand, it.displayName)} ${it.config}`}>
                      <span>{fullModelName(it.brand, it.displayName)}</span>
                      {it.config ? (
                        <span className="tnum" style={{ fontSize: 11.5, lineHeight: '15px', fontWeight: 400, color: color.body }}>
                          {it.config}
                        </span>
                      ) : null}
                    </span>
                    <span
                      className="lpl-adj-sp tnum"
                      style={{ color: done ? color.mute : highSpread ? (active ? errorSoftInk : color.error) : color.ink }}
                    >
                      {done ? '✓ 已采信' : it.spreadPct > 0 ? `±${it.spreadPct.toFixed(1)}%` : `${it.candidateCount} 候选`}
                    </span>
                    <span className="lpl-adj-meta" style={canEdit ? { gridColumn: '3 / -1' } : undefined}>
                      <span>{it.countryName} · {it.platform} · {it.candidateCount} 个候选</span>
                      {it.obviousMomOutlier && it.momDeltaPct != null && (
                        <span
                          data-testid="adj-obvious-mom-badge"
                          className="tnum"
                          style={{
                            fontSize: 11,
                            lineHeight: '16px',
                            padding: '0 5px',
                            borderRadius: 4,
                            background: errorSoft,
                            color: errorSoftInk,
                            fontWeight: 500,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          明显环比 {it.momDeltaPct > 0 ? '+' : ''}{it.momDeltaPct}%
                        </span>
                      )}
                      {coreLabels.map((lbl) => (
                        <span
                          key={lbl}
                          style={{
                            fontSize: 11,
                            lineHeight: '16px',
                            padding: '0 5px',
                            borderRadius: 4,
                            background: color.warningSoft,
                            color: color.attentionInk,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {lbl}
                        </span>
                      ))}
                    </span>
                  </div>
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
                  {detail.group.obviousMomOutlier && detail.group.momDeltaPct != null && (
                    <span
                      className="lpl-adj-tag tnum"
                      style={{ background: errorSoft, color: errorSoftInk, borderColor: 'transparent', fontWeight: 500 }}
                    >
                      明显环比 {detail.group.momDeltaPct > 0 ? '+' : ''}{detail.group.momDeltaPct}%
                    </span>
                  )}
                  {detail.group.colorDivergent && (
                    <Tooltip title="该型号同平台下不同颜色存在持续价差分化（如不同配色独立定价），建议固定单一主色轨道，不要跨周交替采信">
                      <span className="lpl-adj-tag" data-testid="adj-color-divergent-badge">颜色分化</span>
                    </Tooltip>
                  )}
                  {coreLabelsOf(detail.group.anomalyKinds).map((lb) => (
                    <span key={lb} className="lpl-adj-tag">{lb}</span>
                  ))}
                  {detail.group.hasAdopted && <StatusTag tone="new">已采信</StatusTag>}
                </div>
                <div style={{ marginTop: 2, fontSize: adminFont.body, color: color.mute }}>
                  {detail.group.countryName} · {detail.group.platform} · {detail.group.currency || '本币'} ·{' '}
                  <span className="tnum">{detail.candidates.length}</span> 个候选
                  {detail.group.baselinePrice != null && (
                    <>
                      {' · '}邻周基线 <span className="tnum">{fmtLocalInt(detail.group.baselinePrice, detail.group.currency)}</span>
                    </>
                  )}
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
                        <span className="lpl-adj-radio" style={{ marginTop: 2 }} aria-hidden />
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 8px', minWidth: 0, flex: '1 1 0' }}>
                          <span title={candDisplayLabel(c)} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                            {candDisplayLabel(c)}
                          </span>
                          {c.color && c.store && (
                            <span title={c.store} style={{ fontWeight: 400, fontSize: adminFont.body, color: color.mute, minWidth: 0, overflowWrap: 'anywhere' }}>
                              {c.store}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="lpl-adj-pr tnum">{fmtLocalInt(c.price, detail.group.currency)}</div>

                      <div className="lpl-adj-c2 tnum">
                        {c.rrp != null && <span>划线 {fmtPlainInt(c.rrp)}</span>}
                        {c.crawledAt && <span style={{ whiteSpace: 'nowrap' }}>采集 {c.crawledAt}</span>}
                        {c.diffFromMinPct != null && c.diffFromMinPct > 0 && (
                          <span style={{ color: c.isImplausiblyLow ? color.error : color.mute, fontWeight: 500 }}>
                            较最低价 +{c.diffFromMinPct.toFixed(1)}%
                          </span>
                        )}
                        {c.bundle && <StatusTag tone="warn">套装</StatusTag>}
                      </div>

                      {(hasUrl || c.screenshot || c.note) && (
                        <div className="lpl-adj-c2" onClick={(e) => e.stopPropagation()}>
                          {hasUrl && <ExtLink href={c.url}>链接</ExtLink>}
                          {c.screenshot && (
                            <Tooltip title={`截图留档：${c.screenshot}（暂未提供在线预览）`}>
                              <span
                                style={{
                                  color: color.mute,
                                  fontSize: adminFont.note,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                  padding: '0 6px',
                                  borderRadius: 4,
                                  background: color.canvasSoft,
                                  border: `1px solid ${color.hairline}`,
                                  cursor: 'default',
                                }}
                              >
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
                        {c.isSmoothRecommended && <StatusTag tone="new">最平滑推荐</StatusTag>}
                        {c.isNormalRecommended && !c.isSmoothRecommended && <StatusTag tone="new">推荐正常候选</StatusTag>}
                        {c.isImplausiblyLow && <StatusTag tone="warn">超低脏价已排除</StatusTag>}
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
                      disabled={!!batchBusy}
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

      {batchEditDetails && (
        <BatchPriceEditModal
          details={batchEditDetails}
          externalBusyRef={mutationBusyRef}
          onClose={() => setBatchEditDetails(null)}
          onSaved={() => {
            setBatchEditDetails(null);
            setSelectedGroupIds(new Set());
            detailCacheRef.current.clear();
            onMutated();
          }}
        />
      )}

      <Modal
        title="一键最平滑 + 颜色连贯自动采信（预览）"
        open={smoothModalOpen}
        width={900}
        onCancel={() => {
          if (batchBusy) return;
          smoothPreviewSeqRef.current += 1;
          setSmoothModalOpen(false);
        }}
        okText={
          smoothPreview && smoothPreview.willChangeCount > 0
            ? `确认采信全部 ${formatInt(smoothPreview.willChangeCount)} 组`
            : '无需调整'
        }
        cancelText="取消"
        okButtonProps={{
          disabled: !smoothPreview || smoothPreview.willChangeCount === 0 || smoothLoading,
          loading: batchBusy === 'smooth-auto',
        }}
        onOk={() => void runSmoothAutoAdopt()}
        destroyOnHidden
      >
        <div data-testid="adj-smooth-preview-modal" style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
          <div style={{ fontSize: adminFont.body, color: color.body, lineHeight: 1.6 }}>
            按同 <b>国家 × 平台 × SKU</b> 全局维特比路径求解：<b>双向防骤降骤升</b>（避开异常低价与高价尖峰）+{' '}
            <b>同款颜色连贯</b>（不同颜色存在持续价差时不交替采信）+ <b>店铺无差别</b>（同平台任一店铺等价）+ <b>裸机优先于套装</b>。执行前自动备份，执行后支持即时撤销。
          </div>
          {smoothLoading ? (
            <div style={{ padding: 36, textAlign: 'center' }}>
              <Spin tip="正在计算全序列最平滑路径…" />
            </div>
          ) : smoothError ? (
            <Alert type="error" showIcon message={`预览失败：${smoothError}`} />
          ) : smoothPreview ? (
            <>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: space.md,
                  padding: '8px 12px',
                  borderRadius: 6,
                  background: color.canvasSoft,
                  border: `1px solid ${color.hairline}`,
                  fontSize: adminFont.body,
                }}
              >
                <span>
                  当前筛选多候选组：<b className="tnum">{formatInt(smoothPreview.totalMultiGroups)}</b>
                </span>
                <span>
                  拟切换调整：<b className="tnum" style={{ color: selectSoftInk }}>{formatInt(smoothPreview.willChangeCount)}</b> 组
                </span>
                <span>
                  已处于最平滑轨道：<b className="tnum">{formatInt(smoothPreview.alreadySmoothCount)}</b> 组
                </span>
                <span>
                  颜色分化涉及：<b className="tnum">{formatInt(smoothPreview.colorDivergentChangeCount)}</b> /{' '}
                  <span className="tnum">{formatInt(smoothPreview.colorDivergentCount)}</span> 组
                </span>
                {smoothPreview.suppressedHistoricalSingle > 0 && (
                  <span style={{ color: color.mute }}>
                    已自动静默历史单候选异常 <b className="tnum">{formatInt(smoothPreview.suppressedHistoricalSingle)}</b> 条
                  </span>
                )}
              </div>
              {smoothPreview.previewItems.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="当前筛选范围内的多候选组均已处于最平滑 + 颜色连贯轨道，无需调整"
                  style={{ margin: '24px 0' }}
                />
              ) : (
                <>
                  <div style={{ fontSize: adminFont.note, color: color.mute }}>
                    以下展示前 {formatInt(smoothPreview.previewItems.length)} 条拟调整差异（优先展示颜色分化与价差幅度最大项，确认后将对全部{' '}
                    <span className="tnum">{formatInt(smoothPreview.willChangeCount)}</span> 组写入「采信=是」）：
                  </div>
                  <div style={{ maxHeight: 380, overflow: 'auto', border: `1px solid ${color.hairline}`, borderRadius: 6 }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: adminFont.body }}>
                      <thead>
                        <tr style={{ background: color.canvasSoft, borderBottom: `1px solid ${color.hairline}`, textAlign: 'left' }}>
                          <th style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>周</th>
                          <th style={{ padding: '6px 8px' }}>产品与规格</th>
                          <th style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>国家 · 平台</th>
                          <th style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>当前取价</th>
                          <th style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>→ 推荐最平滑</th>
                          <th style={{ padding: '6px 8px' }}>依据</th>
                        </tr>
                      </thead>
                      <tbody>
                        {smoothPreview.previewItems.map((it) => (
                          <tr key={it.groupId} style={{ borderBottom: `1px solid ${color.hairline}` }}>
                            <td className="tnum" style={{ padding: '6px 8px', whiteSpace: 'nowrap', color: color.mute }}>
                              {shortWeek(it.week)}
                            </td>
                            <td style={{ padding: '6px 8px' }}>
                              <div style={{ fontWeight: 500, color: color.ink }}>
                                {fullModelName(it.brand, it.displayName)}
                              </div>
                              {it.config && (
                                <div className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
                                  {it.config}
                                </div>
                              )}
                            </td>
                            <td style={{ padding: '6px 8px', whiteSpace: 'nowrap', color: color.body }}>
                              {it.countryName} · {it.platform}
                            </td>
                            <td className="tnum" style={{ padding: '6px 8px', whiteSpace: 'nowrap', color: color.mute }}>
                              <div>{fmtLocalInt(it.currentPrice, it.currency)}</div>
                              {it.currentColor && <div style={{ fontSize: adminFont.note }}>{it.currentColor}</div>}
                            </td>
                            <td className="tnum" style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>
                              <div style={{ fontWeight: 600, color: selectSoftInk }}>
                                {fmtLocalInt(it.smoothPrice, it.currency)}
                                {it.deltaPct != null && it.deltaPct !== 0 && (
                                  <span style={{ fontWeight: 400, marginLeft: 4, fontSize: adminFont.note, color: color.mute }}>
                                    ({it.deltaPct > 0 ? '+' : ''}{it.deltaPct}%)
                                  </span>
                                )}
                              </div>
                              {it.smoothColor && (
                                <div style={{ fontSize: adminFont.note, color: color.body }}>{it.smoothColor}</div>
                              )}
                            </td>
                            <td style={{ padding: '6px 8px', fontSize: adminFont.note, color: color.body }}>
                              {it.colorDivergent && (
                                <span
                                  style={{
                                    display: 'inline-block',
                                    marginRight: 4,
                                    padding: '0 4px',
                                    borderRadius: 3,
                                    background: color.warningSoft,
                                    color: color.attentionInk,
                                  }}
                                >
                                  颜色分化
                                </span>
                              )}
                              <span>{it.reason}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          ) : null}
        </div>
      </Modal>

      <Modal
        title="批量删异常周"
        open={!!batchDeleteDetails}
        onCancel={() => !batchBusy && setBatchDeleteDetails(null)}
        okText="确认删除"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: batchBusy === 'delete' }}
        onOk={() => void runBatchDelete()}
        destroyOnHidden
      >
        {batchDeleteDetails && (
          <div data-testid="adj-batch-delete-modal" style={{ fontSize: adminFont.body, color: color.body }}>
            将删除所选 <b className="tnum">{batchDeleteDetails.length}</b> 个取价组的全部{' '}
            <b className="tnum">{batchDeleteRowIds.length}</b> 条候选行数据，删除前服务器会自动备份。
          </div>
        )}
      </Modal>
    </div>
  );
}
