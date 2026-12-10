// ============================================================
// 公司原始「全量表」智能清洗面板（Batch 4 / 增量更新、变体合并、异步进度与错误导出）：
// 严格遵循 DESIGN.md 与 tokens.ts（全令牌，零裸色值，零硬编码实体）。
// ============================================================
import { useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Progress, Segmented, Space, Table, Tooltip } from 'antd';
import { DownloadOutlined, SyncOutlined } from '@ant-design/icons';
import type {
  RawCleanDecisions,
  RawCleanJobStatus,
  RawCleanPreview,
  RawDuplicatePolicy,
  RawUpdateMode,
  RawWeekBasis,
} from '../../data/adminApi';
import { color, errorSoftInk, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { StatusTag, adminFont, formatInt } from './adminUi';
import { CanonicalCountrySelect } from './CanonicalFieldControls';
import { EntityReconciliationCard, NewCountryInlineForm, type ResolvedCountryMeta } from './EntityReconciliationCard';

export { EntityReconciliationCard } from './EntityReconciliationCard';

export function RawJobProgressBanner({ jobProgress }: { jobProgress: RawCleanJobStatus }) {
  return (
    <div
      data-testid="raw-job-progress"
      style={{
        padding: `${space.sm}px ${space.md}px`,
        background: selectSoft,
        borderRadius: radius.control,
        border: `1px solid ${selectAccent}`,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: adminFont.note, color: selectSoftInk, marginBottom: 4 }}>
        <span>{jobProgress.message || `正在处理（${jobProgress.stage}）…`}</span>
        <span className="tnum">
          {Math.round((jobProgress.progress ?? 0) * 100)}%
          {jobProgress.etaSeconds != null ? ` · 预计剩余 ${Math.max(1, Math.round(jobProgress.etaSeconds))}s` : ''}
        </span>
      </div>
      <Progress percent={Math.round((jobProgress.progress ?? 0) * 100)} size="small" showInfo={false} strokeColor={selectAccent} />
    </div>
  );
}

export function RawPriceCleanerPanel({
  preview,
  decisions,
  busy,
  jobProgress,
  canEdit,
  hideUpdateModeSwitch = false,
  pendingCount = 0,
  onUpdateDecisions,
  onApplyPending,
  onDiscardPending,
  onExport,
  onCommit,
}: {
  preview: RawCleanPreview;
  decisions: RawCleanDecisions;
  busy: boolean;
  jobProgress?: RawCleanJobStatus | null;
  canEdit: boolean;
  hideUpdateModeSwitch?: boolean;
  pendingCount?: number;
  onUpdateDecisions: (next: RawCleanDecisions) => void;
  onApplyPending?: () => void;
  onDiscardPending?: () => void;
  onExport: (kind: 'cleaned' | 'review' | 'errors') => void;
  onCommit: (opts?: { partial?: boolean }) => void;
}) {
  const [openUnresolvedDecl, setOpenUnresolvedDecl] = useState<string | null>(null);
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);
  const [dupExpanded, setDupExpanded] = useState(false);
  const [weekExpanded, setWeekExpanded] = useState(false);

  const updateMode: RawUpdateMode = decisions.updateMode ?? preview.updateMode ?? 'incremental';
  const weekBasis: RawWeekBasis = decisions.weekBasis ?? preview.weekBasis ?? 'crawl';
  const dupPolicy: RawDuplicatePolicy = decisions.duplicatePolicy ?? preview.duplicatePolicy ?? 'last';
  const allowPartialReplace = Boolean(decisions.allowPartialReplace);

  useEffect(() => {
    if (updateMode !== 'replace') setReplaceConfirmed(false);
  }, [updateMode]);

  const skipLines = decisions.skipLines ?? [];
  const skipSet = new Set(skipLines);

  const rawErrTotal = preview.validationSummary?.error ?? 0;
  const valErrCount = Array.isArray(preview.errorLines)
    ? preview.errorLines.reduce((acc, ln) => (skipSet.has(ln) ? acc : acc + 1), 0)
    : Math.max(
        0,
        rawErrTotal - (preview.validationErrors ?? []).filter((e) => e.line != null && skipSet.has(e.line)).length,
      );
  const passingCount = (preview.validationSummary?.new ?? 0) + (preview.validationSummary?.update ?? 0);
  const inc = preview.incrementalSummary;
  const writeCount = inc
    ? updateMode === 'replace'
      ? valErrCount > 0 && allowPartialReplace
        ? Math.max(0, inc.totalCleaned - valErrCount)
        : inc.totalCleaned
      : updateMode === 'append_only'
        ? inc.insertedNew
        : inc.insertedNew + inc.updatedExisting
    : preview.cleanedCount;

  const toggleSkipLine = (lineNum: number, checked: boolean): void => {
    const next = new Set(skipLines);
    if (checked) next.add(lineNum);
    else next.delete(lineNum);
    onUpdateDecisions({ ...decisions, skipLines: [...next].sort((a, b) => a - b) });
  };

  const unresolvedCountryNames = Array.isArray(preview.unresolvedCountries)
    ? preview.unresolvedCountries
    : Array.from(
        new Set(
          preview.reviewSample
            .filter((r) => (r['待确认原因'] ?? '').includes('未识别国家'))
            .map((r) => (r['国家/地区'] ?? '').trim())
            .filter(Boolean),
        ),
      );

  const reviewCcyOf = (rawName: string): string => {
    const hit = preview.reviewSample.find((r) => (r['国家/地区'] ?? '').trim() === rawName);
    return (hit?.['货币'] ?? '').trim();
  };

  const resolveCountryDecision = (rawName: string, code: string, meta?: ResolvedCountryMeta): void => {
    const nextMap = { ...(decisions.countryMap ?? {}) };
    const nextNew = { ...(decisions.newCountries ?? {}) };
    if (meta?.isNew) {
      nextNew[rawName] = { code: meta.code, name: meta.name, region: meta.region, currency: meta.currency };
      delete nextMap[rawName];
    } else if (code) {
      nextMap[rawName] = { code };
      delete nextNew[rawName];
    } else {
      delete nextMap[rawName];
      delete nextNew[rawName];
    }
    onUpdateDecisions({ ...decisions, countryMap: nextMap, newCountries: nextNew });
  };

  const replaceBlockingError = updateMode === 'replace' && valErrCount > 0 && !(allowPartialReplace && passingCount > 0);
  const commitBlockedByReplace = updateMode === 'replace' && !replaceConfirmed;
  const commitTooltip =
    replaceBlockingError
      ? '整表替换仍有校验失败行：请下载错误明细修正，或勾选「允许跳过校验失败行」'
      : updateMode !== 'replace' && valErrCount > 0
        ? '仍有标准校验待核对，请勾选跳过出错行、先局部入库或下载修改后再全量入库'
        : writeCount === 0
          ? '没有需要新增或更新的行'
          : commitBlockedByReplace
            ? '请先勾选确认整表替换风险提示'
            : undefined;

  const duplicateSamples = preview.duplicateSamples ?? [];
  const weekConflictSamples = preview.weekConflictSamples ?? [];
  const variantCandidates = preview.variantCandidates ?? [];
  const errorGroups = preview.errorGroups ?? [];

  return (
    <div
      data-testid="raw-cleaner-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: space.md,
        marginTop: space.md,
        minWidth: 0,
        width: '100%',
        maxWidth: '100%',
      }}
    >
      {jobProgress && jobProgress.status === 'running' && <RawJobProgressBanner jobProgress={jobProgress} />}

      {pendingCount > 0 && onApplyPending && (
        <div
          role="status"
          data-testid="raw-pending-decisions-bar"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: space.sm,
            padding: `${space.sm}px ${space.md}px`,
            background: selectSoft,
            border: `1px solid ${selectAccent}`,
            borderRadius: radius.control,
            fontSize: adminFont.body,
            color: selectSoftInk,
          }}
        >
          <span className="tnum" style={{ fontWeight: 500 }}>
            已暂存 {formatInt(pendingCount)} 项清洗处理（当前未重新解析，可全部处理完后统一生效）
          </span>
          <Space size={space.xs} wrap>
            {onDiscardPending && (
              <Button size="small" disabled={busy} data-testid="raw-discard-pending" onClick={onDiscardPending}>
                撤销暂存
              </Button>
            )}
            <Button
              size="small"
              type="primary"
              icon={<SyncOutlined />}
              disabled={busy}
              data-testid="raw-apply-pending"
              onClick={onApplyPending}
            >
              统一生效并重新清洗（{formatInt(pendingCount)}）
            </Button>
          </Space>
        </div>
      )}

      {preview.sheetFallback && (
        <Alert
          type="info"
          showIcon
          data-testid="raw-sheet-fallback-alert"
          message={`未找到固定名称页签，已自动识别首张包含表头的工作表「${preview.sheet}」`}
        />
      )}

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: space.md,
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: `${space.sm}px ${space.md}px`,
          background: color.canvasSoft,
          borderRadius: radius.control,
          border: `1px solid ${color.hairline}`,
          fontSize: adminFont.body,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: space.md, alignItems: 'center' }}>
          <span style={{ fontWeight: 600, color: color.ink }}>页签「{preview.sheet}」</span>
          <span className="tnum">原始 {formatInt(preview.totalRawRows)} 行</span>
          <span className="tnum" style={{ color: selectSoftInk }}>
            已转标准行 {formatInt(preview.cleanedCount)}
          </span>
          <span className="tnum" style={{ color: preview.reviewCount > 0 ? errorSoftInk : color.mute }}>
            待人工确认 {formatInt(preview.reviewCount)}
          </span>
          <span className="tnum" style={{ color: color.mute }}>
            自动映射 {formatInt(preview.columnMapping.length)} 列
          </span>
        </div>
        {!hideUpdateModeSwitch && (
          <Segmented
            size="small"
            aria-label="入库更新模式"
            data-testid="raw-update-mode"
            value={updateMode}
            disabled={busy}
            onChange={(val) => {
              const nextMode = val as RawUpdateMode;
              setReplaceConfirmed(false);
              onUpdateDecisions({ ...decisions, updateMode: nextMode });
            }}
            options={[
              { label: '增量更新（推荐）', value: 'incremental' },
              { label: '仅追加新行', value: 'append_only' },
              { label: '整表替换', value: 'replace' },
            ]}
          />
        )}
      </div>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: space.md,
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: adminFont.note,
          color: color.body,
        }}
      >
        <Space size={space.xs} wrap align="center">
          <span style={{ color: color.mute }}>周次口径：</span>
          <Segmented
            size="small"
            aria-label="周次口径"
            data-testid="raw-week-basis"
            value={weekBasis}
            disabled={busy}
            onChange={(val) => onUpdateDecisions({ ...decisions, weekBasis: val as RawWeekBasis })}
            options={[
              { label: '沿用源周次（推荐）', value: 'explicit' },
              { label: '按采集日重算', value: 'crawl' },
            ]}
          />
          {weekConflictSamples.length > 0 && (
            <Button
              size="small"
              type="link"
              style={{ padding: 0, height: 'auto', fontSize: adminFont.note }}
              onClick={() => setWeekExpanded((v) => !v)}
            >
              源周与采集周不一致示例（{weekConflictSamples.length}）
            </Button>
          )}
        </Space>
        <Space size={space.xs} wrap align="center">
          <span style={{ color: color.mute }}>同键重复：</span>
          <Segmented
            size="small"
            aria-label="同键重复策略"
            data-testid="raw-dup-policy"
            value={dupPolicy}
            disabled={busy}
            onChange={(val) => onUpdateDecisions({ ...decisions, duplicatePolicy: val as RawDuplicatePolicy })}
            options={[
              { label: '保留末行', value: 'last' },
              { label: '保留首行', value: 'first' },
              { label: '转人工确认', value: 'review' },
            ]}
          />
          {duplicateSamples.length > 0 && (
            <Button
              size="small"
              type="link"
              style={{ padding: 0, height: 'auto', fontSize: adminFont.note }}
              onClick={() => setDupExpanded((v) => !v)}
            >
              查看重复组（{duplicateSamples.length}）
            </Button>
          )}
        </Space>
      </div>

      {weekExpanded && weekConflictSamples.length > 0 && (
        <Alert
          type="info"
          showIcon
          message="源周次 vs 采集日所属周差异抽样（已选「沿用源周次」时将保留原始周次）"
          description={
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: adminFont.note }}>
              {weekConflictSamples.slice(0, 8).map((s, i) => (
                <span key={`${s.line}-${i}`} className="tnum">
                  第 {s.line} 行 · {[s.country, s.model].filter(Boolean).join(' ')}：源周 {s.explicitWeek} vs 采集日 {s.crawlDate}（{s.crawlWeek}）
                </span>
              ))}
            </div>
          }
        />
      )}

      {dupExpanded && duplicateSamples.length > 0 && (
        <Alert
          type="info"
          showIcon
          message="文件内主键重复组抽样"
          description={
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: adminFont.note }}>
              {duplicateSamples.slice(0, 8).map((d, i) => {
                const label = d.key || [d.country, d.platform, d.model].filter(Boolean).join(' · ') || `重复组 #${i + 1}`;
                const cnt = d.count ?? d.lines?.length ?? 2;
                const priceSpan =
                  d.priceMin != null && d.priceMax != null && d.priceMin !== d.priceMax
                    ? `（价格 ${d.priceMin}–${d.priceMax}）`
                    : Array.isArray(d.prices) && d.prices.length > 1
                      ? `（价格 ${d.prices.slice(0, 4).join(' / ')}）`
                      : '';
                return (
                  <span key={`${label}-${i}`} className="tnum">
                    {label} · 重复 {cnt} 条{priceSpan}
                    {d.lines?.length ? ` · 行号 ${d.lines.slice(0, 5).join(', ')}` : ''}
                  </span>
                );
              })}
            </div>
          }
        />
      )}

      {inc && (
        <div
          data-testid="raw-incremental-summary"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: space.sm,
            fontSize: adminFont.body,
          }}
        >
          <StatusTag tone="new">
            <span className="tnum">新增 {formatInt(inc.insertedNew)}</span>
          </StatusTag>
          <StatusTag tone="ok">
            <span className="tnum">更新 {formatInt(inc.updatedExisting)}</span>
          </StatusTag>
          <StatusTag tone="neutral">
            <span className="tnum">未变跳过 {formatInt(inc.unchangedExisting)}</span>
          </StatusTag>
          {(updateMode === 'append_only' || inc.skippedExisting > 0) && (
            <StatusTag tone="neutral">
              <span className="tnum">已存在跳过 {formatInt(inc.skippedExisting)}</span>
            </StatusTag>
          )}
          <StatusTag tone={inc.duplicateInFile > 0 ? 'warn' : 'neutral'}>
            <span className="tnum">
              重复剔除 {formatInt(inc.duplicateInFile)}
              {(inc.duplicateDiffPrice ?? 0) > 0 ? `（含异价 ${formatInt(inc.duplicateDiffPrice ?? 0)}）` : ''}
            </span>
          </StatusTag>
          {(inc.weekAlignedCount ?? 0) > 0 && (
            <StatusTag tone="neutral">
              <span className="tnum">周次按采集日对齐 {formatInt(inc.weekAlignedCount ?? 0)}</span>
            </StatusTag>
          )}
          {(inc.fxDerivedCount ?? 0) > 0 && (
            <StatusTag tone="neutral">
              <span className="tnum">价差反推汇率 {formatInt(inc.fxDerivedCount ?? 0)}</span>
            </StatusTag>
          )}
          {(inc.fxInvertedCount ?? 0) > 0 && (
            <StatusTag tone="warn">
              <span className="tnum">纠正倒数汇率 {formatInt(inc.fxInvertedCount ?? 0)}</span>
            </StatusTag>
          )}
          {(preview.savedAliasesApplied ?? 0) > 0 && (
            <StatusTag tone="ok">
              <span className="tnum">已复用记忆映射 {formatInt(preview.savedAliasesApplied ?? 0)}</span>
            </StatusTag>
          )}
          {preview.cacheKey && (
            <StatusTag tone="neutral">已缓存清洗结果（提交免重洗）</StatusTag>
          )}
          <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
            新增 {formatInt(inc.insertedNew)} · 更新 {formatInt(inc.updatedExisting)} · 未变跳过{' '}
            {formatInt(inc.unchangedExisting)} · 重复剔除 {formatInt(inc.duplicateInFile)}
          </span>
        </div>
      )}

      {variantCandidates.length > 0 && (
        <Alert
          type="info"
          showIcon
          data-testid="raw-variant-candidates"
          message={`发现 ${formatInt(variantCandidates.length)} 组型号书写变体（仅大小写 / 空格差异）`}
          description={
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: adminFont.note, color: color.body }}>
                {variantCandidates
                  .slice(0, 6)
                  .map((v) => {
                    const fromText = Array.isArray(v.variants) && v.variants.length > 0 ? v.variants.join(' / ') : (v.fromModel ?? '');
                    const toText = v.canonicalModel ?? v.toModel ?? '';
                    return `${v.brand}「${fromText}」→ ${toText} (${formatInt(v.count)}行)`;
                  })
                  .join('；')}
              </div>
              <Checkbox
                checked={Boolean(decisions.autoFixVariants)}
                disabled={busy}
                data-testid="raw-auto-fix-variants"
                onChange={(e) => onUpdateDecisions({ ...decisions, autoFixVariants: e.target.checked })}
              >
                <span style={{ fontSize: adminFont.body }}>自动统一为标准型号拼写（优先匹配产品树，批内多数写法兜底）</span>
              </Checkbox>
            </div>
          }
        />
      )}

      {updateMode === 'replace' && (
        <div
          role="alert"
          data-testid="raw-replace-warning"
          style={{
            padding: `${space.sm}px ${space.md}px`,
            border: `1px solid ${color.error}`,
            borderRadius: radius.control,
            color: color.error,
            fontSize: adminFont.body,
          }}
        >
          <div>
            整表替换警告：将使用本次清洗出的 <b className="tnum">{formatInt(writeCount)}</b> 行覆盖整张价格主表，未出现在本清洗结果中的历史行将被删除（入库前仍会保留自动备份）。
            {preview.reviewCount > 0 && (
              <span> 另外待人工确认的 <b className="tnum">{formatInt(preview.reviewCount)}</b> 行不会写入，请先下载保留复核。</span>
            )}
          </div>
          {valErrCount > 0 && passingCount > 0 && (
            <div style={{ marginTop: space.xs }}>
              <Checkbox
                data-testid="raw-allow-partial-replace"
                checked={allowPartialReplace}
                disabled={busy}
                onChange={(e) => onUpdateDecisions({ ...decisions, allowPartialReplace: e.target.checked })}
              >
                <span style={{ color: color.ink }}>
                  整表替换时跳过校验失败的 <b className="tnum">{formatInt(valErrCount)}</b> 行，仅写入通过的 <b className="tnum">{formatInt(passingCount)}</b> 行
                </span>
              </Checkbox>
            </div>
          )}
          <div style={{ marginTop: space.xs }}>
            <Checkbox
              data-testid="raw-replace-confirm"
              checked={replaceConfirmed}
              disabled={busy}
              onChange={(e) => setReplaceConfirmed(e.target.checked)}
            >
              <span style={{ color: color.error }}>我已确认整表替换并删除未在本文件中的历史行</span>
            </Checkbox>
          </div>
        </div>
      )}

      {unresolvedCountryNames.length > 0 && (
        <div
          data-testid="raw-unresolved-countries"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            minWidth: 0,
            width: '100%',
            boxSizing: 'border-box',
            padding: `${space.sm}px ${space.md}px`,
            borderRadius: radius.control,
            border: `1px solid ${selectAccent}`,
            background: selectSoft,
            fontSize: adminFont.body,
          }}
        >
          <div style={{ fontWeight: 600, color: selectSoftInk }}>
            未识别国家/地区映射（可批量处理完后统一点击「统一生效并重新清洗」）
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {unresolvedCountryNames.map((rawName) => {
              const isDeclOpen = openUnresolvedDecl === rawName;
              return (
                <div key={rawName} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    <span style={{ color: color.ink }}>{rawName} →</span>
                    <div style={{ width: 200 }}>
                      <CanonicalCountrySelect
                        value={decisions.countryMap?.[rawName]?.code}
                        ariaLabel={`选择国家映射 ${rawName}`}
                        placeholder="选择标准国家"
                        onChange={(val) => {
                          const code = typeof val === 'string' ? val : '';
                          setOpenUnresolvedDecl(null);
                          resolveCountryDecision(rawName, code);
                        }}
                      />
                    </div>
                    <Button
                      size="small"
                      disabled={busy}
                      data-testid="raw-declare-new-country"
                      onClick={() => setOpenUnresolvedDecl(isDeclOpen ? null : rawName)}
                    >
                      声明为新国家
                    </Button>
                  </div>
                  {isDeclOpen && (
                    <NewCountryInlineForm
                      initialName={rawName}
                      initialCurrency={reviewCcyOf(rawName)}
                      disabled={busy}
                      submitTestId="raw-confirm-new-country"
                      onSubmit={(info) => {
                        setOpenUnresolvedDecl(null);
                        resolveCountryDecision(rawName, info.code, { ...info, isNew: true });
                      }}
                      onCancel={() => setOpenUnresolvedDecl(null)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <EntityReconciliationCard
        entityCheck={preview.entityCheck}
        busy={busy}
        modelMap={decisions.modelMap}
        confirmedNewProducts={decisions.confirmedNewProducts}
        countryMap={decisions.countryMap}
        newCountries={decisions.newCountries}
        seriesMap={decisions.seriesMap}
        confirmedNewPlatforms={decisions.confirmedNewPlatforms}
        pendingCount={pendingCount}
        onApplyPending={onApplyPending}
        onDiscardPending={onDiscardPending}
        onAdoptSimilar={(sp, cand) => {
          const mKey = `${sp.industry}|${sp.brand}|${sp.rawModel}`;
          const nextMap = {
            ...(decisions.modelMap ?? {}),
            [mKey]: { brand: cand.brand, model: cand.model },
          };
          const nextConfirmed = (decisions.confirmedNewProducts ?? []).filter((k) => k !== mKey);
          onUpdateDecisions({ ...decisions, modelMap: nextMap, confirmedNewProducts: nextConfirmed });
        }}
        onConfirmNewProduct={(sp, series) => {
          const mKey = `${sp.industry}|${sp.brand}|${sp.rawModel}`;
          const nextConfirmed = Array.from(new Set([...(decisions.confirmedNewProducts ?? []), mKey]));
          const nextSeries = { ...(decisions.seriesMap ?? {}), [mKey]: series };
          const nextMap = { ...(decisions.modelMap ?? {}) };
          delete nextMap[mKey];
          onUpdateDecisions({
            ...decisions,
            modelMap: nextMap,
            confirmedNewProducts: nextConfirmed,
            seriesMap: nextSeries,
          });
        }}
        onUndoSimilarDecision={(sp) => {
          const mKey = `${sp.industry}|${sp.brand}|${sp.rawModel}`;
          const nextMap = { ...(decisions.modelMap ?? {}) };
          delete nextMap[mKey];
          const nextSeries = { ...(decisions.seriesMap ?? {}) };
          delete nextSeries[mKey];
          const nextConfirmed = (decisions.confirmedNewProducts ?? []).filter((k) => k !== mKey);
          onUpdateDecisions({
            ...decisions,
            modelMap: nextMap,
            confirmedNewProducts: nextConfirmed,
            seriesMap: nextSeries,
          });
        }}
        onSetSeries={(np, series) => {
          const pKey = `${np.industry}|${np.brand}|${np.model}`;
          const nextConfirmed = Array.from(new Set([...(decisions.confirmedNewProducts ?? []), pKey]));
          const nextSeries = { ...(decisions.seriesMap ?? {}) };
          if (series) nextSeries[pKey] = series;
          else delete nextSeries[pKey];
          const nextModelMap = { ...(decisions.modelMap ?? {}) };
          delete nextModelMap[pKey];
          onUpdateDecisions({
            ...decisions,
            modelMap: nextModelMap,
            confirmedNewProducts: nextConfirmed,
            seriesMap: nextSeries,
          });
        }}
        onResolveCountry={(rawName, code, meta) => resolveCountryDecision(rawName, code, meta)}
        onConfirmNewPlatform={(pf) => {
          const pk = `${pf.country}|${pf.platform}`;
          const nextPlats = Array.from(new Set([...(decisions.confirmedNewPlatforms ?? []), pk]));
          onUpdateDecisions({ ...decisions, confirmedNewPlatforms: nextPlats });
        }}
        onUndoNewPlatform={(pf) => {
          const pk = `${pf.country}|${pf.platform}`;
          const nextPlats = (decisions.confirmedNewPlatforms ?? []).filter((x) => x !== pk && x !== pf.platform);
          onUpdateDecisions({ ...decisions, confirmedNewPlatforms: nextPlats });
        }}
      />

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
        <Space wrap size={space.md}>
          <Checkbox
            checked={Boolean(decisions.autoDeclareNew)}
            disabled={busy}
            onChange={(e) => onUpdateDecisions({ ...decisions, autoDeclareNew: e.target.checked })}
          >
            <span style={{ fontSize: adminFont.body }}>全新产品 / 平台自动标注「新增型号 / 新增平台」以便一键入库</span>
          </Checkbox>
          {skipLines.length > 0 && (
            <Button
              size="small"
              type="link"
              disabled={busy}
              data-testid="raw-clear-skip-lines"
              style={{ padding: 0, height: 'auto', fontSize: adminFont.note }}
              onClick={() => onUpdateDecisions({ ...decisions, skipLines: [] })}
            >
              已跳过 <span className="tnum">{formatInt(skipLines.length)}</span> 行 · 恢复全部
            </Button>
          )}
        </Space>
        <Button
          size="small"
          type={pendingCount > 0 ? 'primary' : 'default'}
          icon={<SyncOutlined />}
          disabled={busy}
          data-testid="raw-rerun-preview"
          onClick={() => (onApplyPending ? onApplyPending() : onUpdateDecisions({ ...decisions }))}
        >
          {pendingCount > 0 ? `统一生效并重新清洗（${formatInt(pendingCount)}）` : '重新清洗预览'}
        </Button>
      </div>

      {valErrCount > 0 && (
        <Alert
          type="warning"
          showIcon
          data-testid="raw-validation-errors-alert"
          message={`标准校验仍有 ${formatInt(valErrCount)} 行待核对`}
          description={
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, wordBreak: 'break-word' }}>
              {errorGroups.length > 0 && (
                <div
                  data-testid="raw-error-groups"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                    padding: `${space.xs}px ${space.sm}px`,
                    background: color.canvas,
                    borderRadius: radius.control,
                    border: `1px solid ${color.hairline}`,
                    fontSize: adminFont.note,
                  }}
                >
                  <span style={{ fontWeight: 600, color: color.ink }}>错误归类汇总（Top {Math.min(10, errorGroups.length)}）：</span>
                  {errorGroups.slice(0, 10).map((g, gi) => (
                    <span key={`${g.reason}-${gi}`} className="tnum">
                      • {g.reason}（{formatInt(g.count)} 行，示例：{g.sampleLines.slice(0, 5).join(', ')}）
                    </span>
                  ))}
                </div>
              )}
              {preview.validationErrors.slice(0, 10).map((e, idx) => {
                const lineNum = typeof e.line === 'number' ? e.line : null;
                return (
                  <div
                    key={`${e.line ?? 'x'}-${idx}`}
                    style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                  >
                    <span>{`第 ${e.line ?? '?'} 行：${e.reasons.join('；')}`}</span>
                    {lineNum != null && (
                      <Checkbox
                        checked={skipSet.has(lineNum)}
                        disabled={busy}
                        data-testid={`raw-skip-error-${lineNum}`}
                        onChange={(ev) => toggleSkipLine(lineNum, ev.target.checked)}
                      >
                        <span style={{ fontSize: adminFont.note }}>跳过此行</span>
                      </Checkbox>
                    )}
                  </div>
                );
              })}
            </div>
          }
        />
      )}

      {preview.reviewSample.length > 0 && (
        <div style={{ minWidth: 0, width: '100%', maxWidth: '100%' }}>
          <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>
            待人工确认清单预览（前 {formatInt(preview.reviewSample.length)} 条，可跳过无需处理的行或下载完整 .xlsx 补齐）
          </div>
          <div data-testid="raw-review-table-wrap" style={{ minWidth: 0, width: '100%', maxWidth: '100%', overflowX: 'auto' }}>
            <Table
              className="lpl-admin-table"
              size="small"
              tableLayout="fixed"
              rowKey={(r) => `${r['原始行号'] ?? ''}-${r['型号'] ?? ''}`}
              dataSource={preview.reviewSample}
              pagination={false}
              scroll={{ x: 922, y: 200 }}
              columns={[
                {
                  title: '跳过',
                  key: 'skip',
                  width: 68,
                  align: 'center',
                  render: (_: unknown, r: Record<string, string>) => {
                    const ln = Number(r['原始行号']);
                    if (!Number.isInteger(ln) || ln <= 0) return '—';
                    return (
                      <Checkbox
                        aria-label={`跳过第 ${ln} 行`}
                        data-testid={`raw-skip-review-${ln}`}
                        checked={skipSet.has(ln)}
                        disabled={busy}
                        onChange={(ev) => toggleSkipLine(ln, ev.target.checked)}
                      />
                    );
                  },
                },
                {
                  title: '行号',
                  dataIndex: '原始行号',
                  width: 64,
                  align: 'right',
                  render: (v: string | number) => <span className="tnum">{v ?? '—'}</span>,
                },
                { title: '待确认原因', dataIndex: '待确认原因', width: 240, ellipsis: true },
                { title: '国家/地区', dataIndex: '国家/地区', width: 96 },
                { title: '品牌', dataIndex: '品牌', width: 88 },
                { title: '型号', dataIndex: '型号', width: 130 },
                { title: '型号规格', dataIndex: '型号规格', width: 140, ellipsis: true },
                {
                  title: '平台成交价',
                  dataIndex: '平台成交价',
                  width: 96,
                  align: 'right',
                  render: (v: string | number) => <span className="tnum">{v || '—'}</span>,
                },
              ]}
            />
          </div>
        </div>
      )}

      <Space wrap>
        <Button
          size="small"
          icon={<DownloadOutlined />}
          disabled={busy || preview.cleanedCount === 0}
          data-testid="raw-download-cleaned"
          onClick={() => onExport('cleaned')}
        >
          下载标准价格主表 (.xlsx)
        </Button>
        <Button
          size="small"
          icon={<DownloadOutlined />}
          disabled={busy || preview.reviewCount === 0}
          data-testid="raw-download-review"
          onClick={() => onExport('review')}
        >
          下载待人工确认清单 (.xlsx)
        </Button>
        {valErrCount > 0 && (
          <Button
            size="small"
            icon={<DownloadOutlined />}
            disabled={busy}
            data-testid="raw-download-errors"
            onClick={() => onExport('errors')}
          >
            下载错误明细 (.xlsx)
          </Button>
        )}
        {canEdit && (
          <Tooltip title={commitTooltip}>
            <span>
              <Button
                size="small"
                type="primary"
                loading={busy}
                disabled={preview.cleanedCount === 0 || replaceBlockingError || (updateMode !== 'replace' && valErrCount > 0) || writeCount === 0 || commitBlockedByReplace}
                data-testid="raw-apply-clean"
                onClick={() => onCommit({ partial: updateMode === 'replace' && allowPartialReplace && valErrCount > 0 })}
              >
                应用清洗并入库（<span className="tnum">{formatInt(writeCount)}</span> 行）
              </Button>
            </span>
          </Tooltip>
        )}
        {canEdit && valErrCount > 0 && passingCount > 0 && updateMode !== 'replace' && (
          <Button
            size="small"
            loading={busy}
            data-testid="raw-apply-partial"
            onClick={() => onCommit({ partial: true })}
          >
            仅入库通过的 <span className="tnum">{formatInt(passingCount)}</span> 行
          </Button>
        )}
      </Space>
    </div>
  );
}
