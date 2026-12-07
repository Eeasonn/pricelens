// ============================================================
// 公司原始「全量表」智能清洗面板（Batch 4 / 增量更新与实体对齐增强）：
// 严格遵循 DESIGN.md 与 tokens.ts（全令牌，零裸色值，零硬编码实体）。
// ============================================================
import { useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Segmented, Space, Table, Tooltip } from 'antd';
import { DownloadOutlined, SyncOutlined } from '@ant-design/icons';
import type {
  RawCleanDecisions,
  RawCleanPreview,
  RawUpdateMode,
} from '../../data/adminApi';
import { color, errorSoftInk, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { StatusTag, adminFont, formatInt } from './adminUi';
import { CanonicalCountrySelect } from './CanonicalFieldControls';
import { EntityReconciliationCard, NewCountryInlineForm, type ResolvedCountryMeta } from './EntityReconciliationCard';

export { EntityReconciliationCard } from './EntityReconciliationCard';

export function RawPriceCleanerPanel({
  preview,
  decisions,
  busy,
  canEdit,
  onUpdateDecisions,
  onExport,
  onCommit,
}: {
  preview: RawCleanPreview;
  decisions: RawCleanDecisions;
  busy: boolean;
  canEdit: boolean;
  onUpdateDecisions: (next: RawCleanDecisions) => void;
  onExport: (kind: 'cleaned' | 'review') => void;
  onCommit: (opts?: { partial?: boolean }) => void;
}) {
  const [openUnresolvedDecl, setOpenUnresolvedDecl] = useState<string | null>(null);
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);

  const updateMode: RawUpdateMode = decisions.updateMode ?? preview.updateMode ?? 'incremental';
  useEffect(() => {
    if (updateMode !== 'replace') setReplaceConfirmed(false);
  }, [updateMode]);

  const valErrCount = preview.validationSummary?.error ?? 0;
  const passingCount = (preview.validationSummary?.new ?? 0) + (preview.validationSummary?.update ?? 0);
  const inc = preview.incrementalSummary;
  const writeCount = inc
    ? updateMode === 'replace'
      ? inc.totalCleaned
      : updateMode === 'append_only'
        ? inc.insertedNew
        : inc.insertedNew + inc.updatedExisting
    : preview.cleanedCount;

  const skipLines = decisions.skipLines ?? [];
  const skipSet = new Set(skipLines);

  const toggleSkipLine = (lineNum: number, checked: boolean): void => {
    const next = new Set(skipLines);
    if (checked) next.add(lineNum);
    else next.delete(lineNum);
    onUpdateDecisions({ ...decisions, skipLines: [...next].sort((a, b) => a - b) });
  };

  // 提取待人工确认里的未识别国家文本以便一步映射（优先使用服务端全量 reviewRows 汇总，避免超过前 100 行漏映射）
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

  const commitBlockedByReplace = updateMode === 'replace' && !replaceConfirmed;
  const commitTooltip =
    valErrCount > 0
      ? '仍有标准校验待核对，请勾选跳过出错行、先局部入库或下载修改后再全量入库'
      : writeCount === 0
        ? '没有需要新增或更新的行'
        : commitBlockedByReplace
          ? '请先勾选确认整表替换风险提示'
          : undefined;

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
      </div>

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
            <span className="tnum">重复剔除 {formatInt(inc.duplicateInFile)}</span>
          </StatusTag>
          {(inc.weekAlignedCount ?? 0) > 0 && (
            <StatusTag tone="neutral">
              <span className="tnum">周次按采集日对齐 {formatInt(inc.weekAlignedCount ?? 0)}</span>
            </StatusTag>
          )}
          {(preview.savedAliasesApplied ?? 0) > 0 && (
            <StatusTag tone="ok">
              <span className="tnum">已复用记忆映射 {formatInt(preview.savedAliasesApplied ?? 0)}</span>
            </StatusTag>
          )}
          <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
            新增 {formatInt(inc.insertedNew)} · 更新 {formatInt(inc.updatedExisting)} · 未变跳过{' '}
            {formatInt(inc.unchangedExisting)} · 重复剔除 {formatInt(inc.duplicateInFile)}
          </span>
        </div>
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
            整表替换警告：将使用本次清洗出的 <b className="tnum">{formatInt(preview.cleanedCount)}</b> 行覆盖整张价格主表，未出现在本清洗结果中的历史行将被删除（入库前仍会保留自动备份）。
          </div>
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
            未识别国家/地区映射（指定已有国家或声明为新国家后立即重新清洗）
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
        countryMap={decisions.countryMap}
        newCountries={decisions.newCountries}
        seriesMap={decisions.seriesMap}
        confirmedNewPlatforms={decisions.confirmedNewPlatforms}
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
        onSetSeries={(np, series) => {
          const pKey = `${np.industry}|${np.brand}|${np.model}`;
          const nextSeries = { ...(decisions.seriesMap ?? {}) };
          if (series) nextSeries[pKey] = series;
          else delete nextSeries[pKey];
          onUpdateDecisions({ ...decisions, seriesMap: nextSeries });
        }}
        onResolveCountry={(rawName, code, meta) => resolveCountryDecision(rawName, code, meta)}
        onConfirmNewPlatform={(pf) => {
          const pk = `${pf.country}|${pf.platform}`;
          const nextPlats = Array.from(new Set([...(decisions.confirmedNewPlatforms ?? []), pk]));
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
          icon={<SyncOutlined />}
          disabled={busy}
          onClick={() => onUpdateDecisions({ ...decisions })}
        >
          重新清洗预览
        </Button>
      </div>

      {valErrCount > 0 && (
        <Alert
          type="warning"
          showIcon
          message={`标准校验仍有 ${formatInt(valErrCount)} 行待核对`}
          description={
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, wordBreak: 'break-word' }}>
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
        {canEdit && (
          <Tooltip title={commitTooltip}>
            <span>
              <Button
                size="small"
                type="primary"
                loading={busy}
                disabled={preview.cleanedCount === 0 || valErrCount > 0 || writeCount === 0 || commitBlockedByReplace}
                data-testid="raw-apply-clean"
                onClick={() => onCommit({ partial: false })}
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
