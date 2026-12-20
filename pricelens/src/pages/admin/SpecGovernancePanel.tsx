// ============================================================
// 价格明细 · 五列规格碎片体检与无损治理工作台（2026-12-12）：
//  · 零表结构改动：扫描价格主表与看板价格表的 五列规格
//    (配置1..5)，识别 3 类碎片问题：
//    1) 时间接力漂移（如沙特 Watch Ultra 3：W23-W30 蓝牙 → W31-W49 <空>）
//    2) 空规格混存（<空> 与非空规格并存导致筛选器出现「标准版」混杂）
//    3) 残缺子集（如 蓝牙 与 蓝牙/titanium 共存）
//  · 支持一键执行推荐清理（剥离漂移维度 / 成对归并 / 合并单标准版）或确认合理独立保留，
//    自动先备份后写入价格主表与看板价格表，规则持久化到 data/spec-governance.json。
// ============================================================
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, App, Button, Checkbox, Empty, Input, Popconfirm, Select, Space, Spin } from 'antd';
import {
  CheckOutlined,
  MergeCellsOutlined,
  ReloadOutlined,
  SearchOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import {
  apiErrorText,
  applySpecGovernance,
  fetchSpecFragmentsScan,
  refreshNote,
  refreshPack,
  restoreBackup,
  type SpecFragmentIssueKind,
  type SpecFragmentModelItem,
  type SpecGovernanceApplyPayload,
} from '../../data/adminApi';
import { fullModelName } from '../../components/BrandMark';
import RegionCountrySelect, { buildRegionOptions } from '../../components/FilterBar/RegionCountrySelect';
import { dimRegion } from '../../data';
import {
  color,
  font,
  radius,
  selectAccent,
  selectSoft,
  selectSoftInk,
  space,
} from '../../theme/tokens';
import { ADMIN_INDUSTRIES } from './adminIndustries';
import { StatusTag, adminFont, countryNameOf, formatInt, weekLabel } from './adminUi';

const ISSUE_META: Record<SpecFragmentIssueKind, { label: string; tone: 'error' | 'warn' | 'dirty' }> = {
  time_relay: { label: '时间接力漂移', tone: 'error' },
  empty_mixed: { label: '空规格混存', tone: 'warn' },
  partial_subset: { label: '残缺子集', tone: 'dirty' },
};

/** 将 2026W23 转为可比较的连续周序数 */
function weekOrdinal(w: string): number {
  const m = /^(\d{4})W(\d{2})$/.exec(w);
  if (!m) return 0;
  return Number(m[1]) * 53 + Number(m[2]);
}

function specBarPosition(start: string, end: string, range: [string, string]): { leftPct: number; widthPct: number } {
  const r0 = weekOrdinal(range[0]);
  const r1 = weekOrdinal(range[1]);
  const span = Math.max(1, r1 - r0 + 1);
  const s0 = Math.max(r0, weekOrdinal(start));
  const s1 = Math.max(s0, weekOrdinal(end));
  const leftPct = ((s0 - r0) / span) * 100;
  const widthPct = Math.max(6, ((s1 - s0 + 1) / span) * 100);
  return { leftPct: Math.min(94, leftPct), widthPct: Math.min(100 - leftPct, widthPct) };
}

function SpecModelCard({
  item,
  ccFilter,
  canEdit,
  selected,
  onToggleSelect,
  busyKey,
  onApply,
}: {
  item: SpecFragmentModelItem;
  ccFilter?: string;
  canEdit: boolean;
  selected?: boolean;
  onToggleSelect?: (checked: boolean) => void;
  busyKey: string | null;
  onApply: (key: string, payload: SpecGovernanceApplyPayload) => Promise<void>;
}): ReactNode {
  const [fromIdx, setFromIdx] = useState<number>(0);
  const [toIdx, setToIdx] = useState<number>(item.specs.length > 1 ? 1 : 0);

  useEffect(() => {
    const len = item.specs.length;
    if (len <= 1) {
      setFromIdx(0);
      setToIdx(0);
      return;
    }
    setFromIdx((prevFrom) => {
      const nextFrom = prevFrom >= len || prevFrom < 0 ? 0 : prevFrom;
      setToIdx((prevTo) => {
        if (prevTo >= len || prevTo < 0) return nextFrom === 0 ? 1 : 0;
        return prevTo;
      });
      return nextFrom;
    });
  }, [item.specs.length]);

  const maxSpecIdx = Math.max(0, item.specs.length - 1);
  const safeFromIdx = Math.min(fromIdx, maxSpecIdx);
  const safeToIdx = Math.min(toIdx, maxSpecIdx);

  const specOptions = item.specs.map((s, idx) => ({
    value: idx,
    label: s.isEmpty ? '未区分规格' : s.label,
  }));

  const cardBusy = busyKey != null;
  const scopeNote = ccFilter ? `仅影响 ${countryNameOf(ccFilter)}` : `影响该型号全部 ${item.countries.length} 个国家`;

  return (
    <section
      data-testid="spec-gov-card"
      data-model-key={item.modelKey}
      style={{
        background: color.canvas,
        border: `1px solid ${selected ? selectAccent : color.hairline}`,
        borderRadius: radius.card,
        overflow: 'hidden',
      }}
    >
      {/* 卡片头部 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: space.sm,
          padding: `${space.md}px ${space.base}px`,
          borderBottom: `1px solid ${color.hairline}`,
          background: selected ? selectSoft : color.canvasSoft,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          {canEdit && onToggleSelect && (
            <Checkbox
              checked={Boolean(selected)}
              disabled={busyKey != null}
              aria-label={`选择 ${fullModelName(item.brand, item.model)}`}
              data-testid="spec-gov-select-card"
              onChange={(e) => onToggleSelect(e.target.checked)}
            />
          )}
          <span style={{ fontSize: adminFont.title, fontWeight: 600, color: color.ink }}>
            {fullModelName(item.brand, item.model)}
          </span>
          <StatusTag tone="neutral">{item.industry}</StatusTag>
          <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
            {item.specCount} 套规格 · {formatInt(item.totalRows)} 行
          </span>
          {item.issueKinds.map((k) => (
            <StatusTag key={k} tone={ISSUE_META[k].tone}>
              {ISSUE_META[k].label}
            </StatusTag>
          ))}
          {item.confirmed && <StatusTag tone="ok">已确认独立</StatusTag>}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, fontSize: adminFont.note, color: color.mute }}>
          <span>涉及国家：</span>
          <span style={{ color: color.body }}>
            {item.countries.slice(0, 6).map(countryNameOf).join('、')}
            {item.countries.length > 6 ? ` 等 ${item.countries.length} 国` : ''}
          </span>
        </div>
      </div>

      {/* 规格时间跨度对比表 */}
      <div style={{ overflowX: 'auto' }}>
        <table
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontSize: adminFont.body,
            fontFamily: font.family,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <thead>
            <tr style={{ borderBottom: `1px solid ${color.hairline}`, color: color.mute, fontSize: adminFont.note }}>
              <th style={{ padding: '7px 14px', textAlign: 'left', fontWeight: 500, width: 220 }}>当前规格</th>
              <th style={{ padding: '7px 10px', textAlign: 'right', fontWeight: 500, width: 72 }}>行数</th>
              <th style={{ padding: '7px 14px', textAlign: 'left', fontWeight: 500, minWidth: 240 }}>
                周次覆盖区间（{weekLabel(item.weekRange[0])} – {weekLabel(item.weekRange[1])}）
              </th>
              <th style={{ padding: '7px 10px', textAlign: 'left', fontWeight: 500, width: 160 }}>典型颜色</th>
              <th style={{ padding: '7px 14px', textAlign: 'right', fontWeight: 500, width: 96 }}>均价 (USD)</th>
            </tr>
          </thead>
          <tbody>
            {item.specs.map((s) => {
              const bar = specBarPosition(s.weekStart, s.weekEnd, item.weekRange);
              return (
                <tr key={s.label} style={{ borderBottom: `1px solid ${color.hairline}` }}>
                  <td style={{ padding: '8px 14px', color: color.ink, fontWeight: 500 }}>
                    {s.isEmpty ? (
                      <span style={{ color: color.warningInk }}>
                        &lt;空&gt; <span style={{ fontSize: adminFont.note, color: color.mute }}>（前台「标准版」）</span>
                      </span>
                    ) : (
                      s.label
                    )}
                  </td>
                  <td className="tnum" style={{ padding: '8px 10px', textAlign: 'right', color: color.body }}>
                    {formatInt(s.rowCount)}
                  </td>
                  <td style={{ padding: '8px 14px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: space.sm }}>
                      <div
                        style={{
                          position: 'relative',
                          flex: '1 1 130px',
                          height: 10,
                          borderRadius: radius.pill,
                          background: color.canvasSoft2,
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            position: 'absolute',
                            top: 0,
                            bottom: 0,
                            left: `${bar.leftPct.toFixed(1)}%`,
                            width: `${bar.widthPct.toFixed(1)}%`,
                            borderRadius: radius.pill,
                            background: s.isEmpty ? color.warning : selectAccent,
                          }}
                        />
                      </div>
                      <span className="tnum" style={{ fontSize: adminFont.note, color: color.body, whiteSpace: 'nowrap' }}>
                        {s.weekStart.slice(4)}–{s.weekEnd.slice(4)} ({s.weekCount}周)
                      </span>
                    </div>
                  </td>
                  <td style={{ padding: '8px 10px', fontSize: adminFont.note, color: color.mute }}>
                    {s.sampleColors.length ? s.sampleColors.join(' / ') : '—'}
                  </td>
                  <td className="tnum" style={{ padding: '8px 14px', textAlign: 'right', color: color.ink, fontWeight: 500 }}>
                    {s.avgPriceUsd != null ? `$${Math.round(s.avgPriceUsd).toLocaleString('en-US')}` : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* 底部无损治理操作区 */}
      {canEdit && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: space.sm,
            padding: `${space.sm}px ${space.base}px`,
            background: color.canvasSoft,
          }}
        >
          <Space size={space.xs} wrap>
            {item.recommendations.map((rec, idx) => {
              const actionKey = `${item.modelKey}:rec:${idx}`;
              const payload: SpecGovernanceApplyPayload =
                rec.action === 'strip_dim'
                  ? {
                      action: 'strip_dim',
                      industry: item.industry,
                      brand: item.brand,
                      model: item.model,
                      cc: ccFilter,
                      dim: rec.dim,
                    }
                  : {
                      action: 'merge_pairs',
                      industry: item.industry,
                      brand: item.brand,
                      model: item.model,
                      cc: ccFilter,
                      pairs: (rec.pairs ?? []).map((p) => ({ fromSpec: p.fromSpec, toSpec: p.toSpec })),
                    };
              return (
                <Popconfirm
                  key={actionKey}
                  title={`确认执行「${rec.label}」？`}
                  description={`${scopeNote}；系统会先自动备份价格主表与看板价格表，并保存归并规则到 spec-governance.json。`}
                  okText="确认执行"
                  cancelText="取消"
                  onConfirm={() => onApply(actionKey, payload)}
                >
                  <Button
                    size="small"
                    type={idx === 0 ? 'primary' : 'default'}
                    icon={<MergeCellsOutlined />}
                    data-testid={`spec-gov-rec-btn-${idx}`}
                    loading={busyKey === actionKey}
                    disabled={cardBusy && busyKey !== actionKey}
                  >
                    推荐：{rec.label}
                  </Button>
                </Popconfirm>
              );
            })}

            {!item.confirmed && (
              <Button
                size="small"
                icon={<CheckOutlined />}
                data-testid="spec-gov-confirm-btn"
                loading={busyKey === `${item.modelKey}:confirm`}
                disabled={cardBusy && busyKey !== `${item.modelKey}:confirm`}
                onClick={() =>
                  void onApply(`${item.modelKey}:confirm`, {
                    action: 'confirm_independent',
                    industry: item.industry,
                    brand: item.brand,
                    model: item.model,
                    cc: ccFilter,
                  })
                }
              >
                确认合理独立保留
              </Button>
            )}
          </Space>

          {/* 手动指定归并 + 合并为单标准版 */}
          <Space size={6} wrap>
            {item.specs.length >= 2 && (
              <>
                <span style={{ fontSize: adminFont.note, color: color.mute }}>手动归并</span>
                <Select
                  size="small"
                  popupMatchSelectWidth={false}
                  value={safeFromIdx}
                  onChange={setFromIdx}
                  options={specOptions}
                  style={{ width: 132 }}
                  aria-label="源规格"
                />
                <span style={{ fontSize: adminFont.note, color: color.mute }}>→</span>
                <Select
                  size="small"
                  popupMatchSelectWidth={false}
                  value={safeToIdx}
                  onChange={setToIdx}
                  options={specOptions}
                  style={{ width: 132 }}
                  aria-label="目标规格"
                />
                <Popconfirm
                  title="确认归并规格？"
                  description={`将「${specOptions[safeFromIdx]?.label ?? ''}」归并到「${specOptions[safeToIdx]?.label ?? ''}」（${scopeNote}，自动备份）。`}
                  okText="归并"
                  cancelText="取消"
                  disabled={safeFromIdx === safeToIdx}
                  onConfirm={() => {
                    const src = item.specs[safeFromIdx];
                    const dst = item.specs[safeToIdx];
                    if (!src || !dst || safeFromIdx === safeToIdx) return;
                    return onApply(`${item.modelKey}:manual`, {
                      action: 'merge_spec',
                      industry: item.industry,
                      brand: item.brand,
                      model: item.model,
                      cc: ccFilter,
                      fromSpec: src.spec,
                      toSpec: dst.spec,
                    });
                  }}
                >
                  <Button
                    size="small"
                    disabled={safeFromIdx === safeToIdx || (cardBusy && busyKey !== `${item.modelKey}:manual`)}
                    loading={busyKey === `${item.modelKey}:manual`}
                  >
                    归并
                  </Button>
                </Popconfirm>
              </>
            )}

            <Popconfirm
              title="将此型号全部规格合并为单标准版？"
              description={`会同时清空价格主表与看板价格表中该型号的 配置1..5 规格字段（${scopeNote}），多存储/多尺寸配置将合并为单一标准版 SKU；仅适合确认无需拆分配置的机型，操作前自动备份。`}
              okText="合并为单标准版"
              cancelText="取消"
              onConfirm={() =>
                onApply(`${item.modelKey}:collapse`, {
                  action: 'collapse_all',
                  industry: item.industry,
                  brand: item.brand,
                  model: item.model,
                  cc: ccFilter,
                })
              }
            >
              <Button size="small" disabled={cardBusy && busyKey !== `${item.modelKey}:collapse`} loading={busyKey === `${item.modelKey}:collapse`}>
                合并单标准版
              </Button>
            </Popconfirm>
          </Space>
        </div>
      )}
    </section>
  );
}

export default function SpecGovernancePanel({
  defaultCc,
  defaultIndustry,
  countries,
  canEdit,
  reloadToken,
  onMutated,
}: {
  defaultCc?: string;
  defaultIndustry?: string;
  countries: { value: string; label: string }[];
  canEdit: boolean;
  reloadToken: number;
  onMutated: () => void | Promise<void>;
}): ReactNode {
  const { message } = App.useApp();
  const [cc, setCc] = useState<string | undefined>(defaultCc);
  const [industry, setIndustry] = useState<string | undefined>(defaultIndustry);
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [includeConfirmed, setIncludeConfirmed] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<SpecFragmentModelItem[]>([]);
  const [summary, setSummary] = useState({
    totalModelsScanned: 0,
    flaggedCount: 0,
    timeRelayCount: 0,
    emptyMixedCount: 0,
    partialSubsetCount: 0,
    rulesCount: 0,
    confirmedCount: 0,
  });
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(new Set());
  const [lastUndo, setLastUndo] = useState<{ backupId: string; message: string } | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const actionBusyRef = useRef(false);
  const undoReloadTimerRef = useRef<number>(0);
  const reloadTokenRef = useRef(reloadToken);
  reloadTokenRef.current = reloadToken;
  const effectiveBusyKey = undoBusy ? '__undo__' : busyKey;

  useEffect(
    () => () => {
      window.clearTimeout(undoReloadTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    const t = window.setTimeout(() => setQ(qInput.trim()), 250);
    return () => window.clearTimeout(t);
  }, [qInput]);

  const seqRef = useRef(0);
  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchSpecFragmentsScan({
        cc,
        industry,
        q: q || undefined,
        includeConfirmed,
      });
      if (seq !== seqRef.current) return;
      setItems(res.items);
      const validKeys = new Set(res.items.map((x) => x.modelKey));
      setSelectedKeys((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set([...prev].filter((k) => validKeys.has(k)));
        return next.size === prev.size ? prev : next;
      });
      setSummary({
        totalModelsScanned: res.totalModelsScanned,
        flaggedCount: res.flaggedCount,
        timeRelayCount: res.summary.timeRelayCount,
        emptyMixedCount: res.summary.emptyMixedCount,
        partialSubsetCount: res.summary.partialSubsetCount,
        rulesCount: res.rulesCount,
        confirmedCount: res.confirmedCount,
      });
    } catch (e) {
      if (seq !== seqRef.current) return;
      setError(apiErrorText(e));
      setItems([]);
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [cc, industry, q, includeConfirmed]);

  useEffect(() => {
    void load();
    return () => {
      seqRef.current += 1;
    };
  }, [load, reloadToken]);

  const handleApply = async (key: string, payload: SpecGovernanceApplyPayload): Promise<void> => {
    if (actionBusyRef.current) return;
    actionBusyRef.current = true;
    setBusyKey(key);
    try {
      const res = await applySpecGovernance(payload);
      const refreshed = await refreshPack('draft');
      if (res.backupId) {
        setLastUndo({ backupId: res.backupId, message: res.message });
      }
      const baseMsg = `${res.message}${res.backupId ? `（备份 ${res.backupId}）` : ''}`;
      if (res.packError || !refreshed.ok) {
        const packWarn = res.packError ? `（${res.packError}）` : '';
        const tail = !refreshed.ok ? refreshNote(refreshed) : '';
        message.warning(`${baseMsg}${packWarn}${tail}`);
      } else {
        message.success(`${baseMsg}${refreshNote(refreshed)}`);
      }
      await onMutated();
    } catch (e) {
      const errLike = e as { status?: number; code?: string } | null;
      if (errLike?.status === 409 || errLike?.code === 'version_conflict') {
        void load();
      }
      message.error(apiErrorText(e));
    } finally {
      actionBusyRef.current = false;
      setBusyKey(null);
    }
  };

  const toggleSelectKey = (modelKey: string, checked: boolean): void => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (checked) next.add(modelKey);
      else next.delete(modelKey);
      return next;
    });
  };

  const selectedItems = items.filter((it) => selectedKeys.has(it.modelKey));
  const itemsWithRec = items.filter((it) => it.recommendations.length > 0);
  const selectedWithRec = selectedItems.filter((it) => it.recommendations.length > 0);
  const selectedUnconfirmed = selectedItems.filter((it) => !it.confirmed);

  const handleBatchApply = async (mode: 'recommended' | 'confirm_independent'): Promise<void> => {
    const targets = mode === 'recommended' ? selectedWithRec : selectedUnconfirmed;
    if (!targets.length || effectiveBusyKey != null || actionBusyRef.current) return;
    actionBusyRef.current = true;
    setBusyKey('__batch__');
    let okCount = 0;
    let firstBackupId: string | null = null;
    const failedModels: string[] = [];
    try {
      for (const it of targets) {
        let payload: SpecGovernanceApplyPayload;
        if (mode === 'confirm_independent') {
          payload = {
            action: 'confirm_independent',
            industry: it.industry,
            brand: it.brand,
            model: it.model,
            cc,
          };
        } else {
          const rec = it.recommendations[0];
          if (!rec) continue;
          payload =
            rec.action === 'strip_dim'
              ? {
                  action: 'strip_dim',
                  industry: it.industry,
                  brand: it.brand,
                  model: it.model,
                  cc,
                  dim: rec.dim,
                }
              : {
                  action: 'merge_pairs',
                  industry: it.industry,
                  brand: it.brand,
                  model: it.model,
                  cc,
                  pairs: (rec.pairs ?? []).map((p) => ({ fromSpec: p.fromSpec, toSpec: p.toSpec })),
                };
        }
        try {
          const res = await applySpecGovernance(payload);
          okCount += 1;
          if (!firstBackupId && res.backupId) firstBackupId = res.backupId;
        } catch {
          failedModels.push(fullModelName(it.brand, it.model));
        }
      }
      if (okCount > 0) {
        const refreshed = await refreshPack('draft');
        const label =
          mode === 'recommended'
            ? `已批量执行推荐清理 ${okCount} 款`
            : `已批量确认独立保留 ${okCount} 款`;
        if (firstBackupId) {
          setLastUndo({ backupId: firstBackupId, message: label });
        }
        const tail = failedModels.length > 0 ? `（另有 ${failedModels.length} 款失败）` : '';
        if (failedModels.length > 0 || !refreshed.ok) {
          message.warning(`${label}${tail}${refreshNote(refreshed)}`);
        } else {
          message.success(`${label}${refreshNote(refreshed)}`);
        }
        setSelectedKeys(new Set());
        await onMutated?.();
      } else {
        message.error(`批量处理失败（${failedModels.length} 款未成功），请刷新后重试`);
      }
    } finally {
      actionBusyRef.current = false;
      setBusyKey(null);
    }
  };

  const handleUndo = async (): Promise<void> => {
    if (!lastUndo || undoBusy || effectiveBusyKey != null || actionBusyRef.current) return;
    actionBusyRef.current = true;
    setUndoBusy(true);
    try {
      await restoreBackup(lastUndo.backupId);
      const refreshed = await refreshPack('draft');
      setLastUndo(null);
      message.success(`已撤销本次规格治理${refreshNote(refreshed)}`);
      const tokenBefore = reloadTokenRef.current;
      await onMutated();
      window.clearTimeout(undoReloadTimerRef.current);
      undoReloadTimerRef.current = window.setTimeout(() => {
        if (reloadTokenRef.current === tokenBefore) void load();
      }, 0);
    } catch (e) {
      message.error(apiErrorText(e));
    } finally {
      actionBusyRef.current = false;
      setUndoBusy(false);
    }
  };

  return (
    <div data-testid="spec-governance-panel" style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      {/* 筛选与摘要条 */}
      <div className="lpl-admin-fbar" style={{ gap: space.sm, justifyContent: 'space-between' }}>
        <Space size={space.xs} wrap>
          <StatusTag tone="error">时间接力漂移 {formatInt(summary.timeRelayCount)}</StatusTag>
          <StatusTag tone="warn">空规格混存 {formatInt(summary.emptyMixedCount)}</StatusTag>
          <StatusTag tone="dirty">残缺子集 {formatInt(summary.partialSubsetCount)}</StatusTag>
          <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
            已扫描 {formatInt(summary.totalModelsScanned)} 款型号 · 已固化规则 {formatInt(summary.rulesCount)} 条（零表结构改动）
          </span>
        </Space>

        <Space size={space.xs} wrap>
          <span style={{ width: 134 }}>
            <RegionCountrySelect
              allowClear
              size="small"
              placeholder="全部国家"
              ariaLabel="国家"
              options={buildRegionOptions(dimRegion.filter((r) => r.enabled))}
              value={cc ? (() => {
                const selected = dimRegion.find((r) => r.country_code === cc);
                return selected ? [selected.region_code, selected.country_code] : [cc];
              })() : undefined}
              onChange={(path) => setCc(path[path.length - 1])}
            />
          </span>
          <Select
            allowClear
            size="small"
            popupMatchSelectWidth={false}
            placeholder="全部产业"
            aria-label="产业"
            value={industry}
            onChange={setIndustry}
            options={ADMIN_INDUSTRIES.map((x) => ({ value: x, label: x }))}
            style={{ width: 92 }}
          />
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜型号 / 品牌"
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            style={{ width: 150 }}
          />
          <Checkbox
            checked={includeConfirmed}
            onChange={(e) => setIncludeConfirmed(e.target.checked)}
            style={{ fontSize: adminFont.body }}
          >
            含已确认 ({summary.confirmedCount})
          </Checkbox>
          <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
            重新体检
          </Button>
        </Space>
      </div>

      {/* 说明提示 */}
      <div
        style={{
          padding: `${space.xs + 2}px ${space.lg}px`,
          background: selectSoft,
          borderBottom: `1px solid ${color.hairline}`,
          fontSize: adminFont.note,
          color: selectSoftInk,
        }}
      >
        按配置 1 至 5 检查各周的规格差异。先核实制式、屏幕、材质和特殊颜色，再决定是否合并。合并前系统会自动备份。
      </div>

      {lastUndo && (
        <Alert
          type="success"
          showIcon
          closable
          onClose={() => setLastUndo(null)}
          data-testid="spec-gov-undo-alert"
          message={`已完成规格治理：${lastUndo.message}`}
          action={
            <Button
              size="small"
              icon={<UndoOutlined />}
              data-testid="spec-gov-undo-btn"
              loading={undoBusy}
              disabled={busyKey != null}
              onClick={() => void handleUndo()}
            >
              撤销本次治理
            </Button>
          }
          style={{ margin: `${space.sm}px ${space.lg}px 0` }}
        />
      )}

      {error && (
        <Alert
          type="error"
          showIcon
          message={`规格碎片体检失败：${error}`}
          action={<Button size="small" onClick={() => void load()}>重试</Button>}
          style={{ margin: `${space.sm}px ${space.lg}px 0` }}
        />
      )}

      {/* 批量操作条 */}
      {canEdit && items.length > 0 && (
        <div
          data-testid="spec-gov-batch-bar"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: space.sm,
            padding: `${space.xs + 2}px ${space.lg}px`,
            background: selectedKeys.size > 0 ? selectSoft : color.canvas,
            borderBottom: `1px solid ${color.hairline}`,
            fontSize: adminFont.body,
          }}
        >
          <Space size={space.xs} wrap>
            <Checkbox
              checked={items.length > 0 && selectedKeys.size === items.length}
              indeterminate={selectedKeys.size > 0 && selectedKeys.size < items.length}
              disabled={effectiveBusyKey != null}
              data-testid="spec-gov-select-all"
              onChange={(e) => {
                if (e.target.checked) setSelectedKeys(new Set(items.map((x) => x.modelKey)));
                else setSelectedKeys(new Set());
              }}
              style={{ fontSize: adminFont.body }}
            >
              全选当前（{formatInt(items.length)} 款）
            </Checkbox>
            {itemsWithRec.length > 0 && (
              <Button
                size="small"
                disabled={effectiveBusyKey != null}
                data-testid="spec-gov-select-recommended"
                onClick={() => setSelectedKeys(new Set(itemsWithRec.map((x) => x.modelKey)))}
              >
                勾选全部含推荐方案（{formatInt(itemsWithRec.length)}）
              </Button>
            )}
            {selectedKeys.size > 0 && (
              <Button size="small" type="link" disabled={effectiveBusyKey != null} onClick={() => setSelectedKeys(new Set())}>
                取消全选
              </Button>
            )}
          </Space>

          {selectedKeys.size > 0 && (
            <Space size={space.xs} wrap>
              <span className="tnum" style={{ fontSize: adminFont.note, color: selectSoftInk }}>
                已选 {formatInt(selectedKeys.size)} 款
              </span>
              {selectedWithRec.length > 0 && (
                <Popconfirm
                  title={`确认批量执行 ${selectedWithRec.length} 款的推荐清理方案？`}
                  description="系统将自动先留存备份，依次归并全部所选型号并在结束后统一刷新一次数据包。"
                  okText="确认批量执行"
                  cancelText="取消"
                  onConfirm={() => void handleBatchApply('recommended')}
                >
                  <Button
                    size="small"
                    type="primary"
                    icon={<MergeCellsOutlined />}
                    loading={busyKey === '__batch__'}
                    disabled={effectiveBusyKey != null && busyKey !== '__batch__'}
                    data-testid="spec-gov-batch-apply-rec"
                  >
                    批量执行推荐清理（{formatInt(selectedWithRec.length)}）
                  </Button>
                </Popconfirm>
              )}
              {selectedUnconfirmed.length > 0 && (
                <Popconfirm
                  title={`确认将所选 ${selectedUnconfirmed.length} 款全部标记为合理独立保留？`}
                  okText="确认保留"
                  cancelText="取消"
                  onConfirm={() => void handleBatchApply('confirm_independent')}
                >
                  <Button
                    size="small"
                    icon={<CheckOutlined />}
                    loading={busyKey === '__batch__'}
                    disabled={effectiveBusyKey != null && busyKey !== '__batch__'}
                    data-testid="spec-gov-batch-confirm-legit"
                  >
                    批量确认独立保留（{formatInt(selectedUnconfirmed.length)}）
                  </Button>
                </Popconfirm>
              )}
            </Space>
          )}
        </div>
      )}

      {/* 卡片清单 */}
      <div
        data-testid="spec-gov-list"
        style={{
          padding: `${space.base}px ${space.lg}px ${space.xl}px`,
          display: 'flex',
          flexDirection: 'column',
          gap: space.md,
          background: color.canvasSoft,
          flex: 1,
        }}
      >
        {loading ? (
          <div style={{ padding: space.xxl, textAlign: 'center' }}><Spin size="small" /></div>
        ) : items.length === 0 ? (
          <div
            style={{
              background: color.canvas,
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.card,
              padding: space.xxl,
            }}
          >
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <span style={{ fontSize: adminFont.body, color: color.mute }}>
                  当前筛选范围内未检出疑似规格碎片型号
                </span>
              }
            />
          </div>
        ) : (
          items.map((item) => (
            <SpecModelCard
              key={item.modelKey}
              item={item}
              ccFilter={cc}
              canEdit={canEdit}
              selected={selectedKeys.has(item.modelKey)}
              onToggleSelect={(checked) => toggleSelectKey(item.modelKey, checked)}
              busyKey={effectiveBusyKey}
              onApply={handleApply}
            />
          ))
        )}
      </div>
    </div>
  );
}
