// ============================================================
// 实体核对卡片 + 公司原始「全量表」智能清洗面板（Batch 4）：
// 严格遵循 DESIGN.md 与 tokens.ts（全令牌，零裸色值，零硬编码实体）。
// ============================================================
import { Alert, Button, Checkbox, Space, Table, Tooltip } from 'antd';
import { DownloadOutlined, SyncOutlined } from '@ant-design/icons';
import type {
  EntityCheckResult,
  EntityCheckSimilarCandidate,
  EntityCheckSimilarProduct,
  RawCleanDecisions,
  RawCleanPreview,
} from '../../data/adminApi';
import { brandLabelOf } from '../../dataModel/displayName';
import { color, errorSoft, errorSoftInk, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { StatusTag, adminFont, formatInt } from './adminUi';
import { CanonicalCountrySelect } from './CanonicalFieldControls';

function hasAnyEntity(ec: EntityCheckResult | undefined): boolean {
  if (!ec) return false;
  return (
    ec.similarProducts.length > 0 ||
    ec.newProducts.length > 0 ||
    ec.newCountries.length > 0 ||
    ec.newPlatforms.length > 0
  );
}

export function EntityReconciliationCard({
  entityCheck,
  onAdoptSimilar,
  onResolveCountry,
  countryMap,
  busy = false,
}: {
  entityCheck?: EntityCheckResult;
  onAdoptSimilar?: (item: EntityCheckSimilarProduct, cand: EntityCheckSimilarCandidate) => void;
  onResolveCountry?: (rawName: string, code: string, meta?: { name: string; region: string; currency: string }) => void;
  countryMap?: RawCleanDecisions['countryMap'];
  busy?: boolean;
}) {
  if (!entityCheck || !hasAnyEntity(entityCheck)) return null;
  const { similarProducts, newProducts, newCountries, newPlatforms } = entityCheck;

  return (
    <div
      data-testid="entity-reconciliation-card"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: space.sm,
        minWidth: 0,
        width: '100%',
        maxWidth: '100%',
        boxSizing: 'border-box',
        padding: `${space.sm}px ${space.md}px`,
        marginBottom: space.md,
        background: color.canvasSoft,
        border: `1px solid ${color.hairline}`,
        borderRadius: radius.control,
        fontSize: adminFont.body,
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
        <span style={{ fontWeight: 600, color: color.ink }}>实体核对</span>
        {similarProducts.length > 0 && <StatusTag tone="warn">疑似同款异名 {formatInt(similarProducts.length)}</StatusTag>}
        {newProducts.length > 0 && <StatusTag tone="new">新增产品 {formatInt(newProducts.length)}</StatusTag>}
        {newCountries.length > 0 && <StatusTag tone="error">新增国家 {formatInt(newCountries.length)}</StatusTag>}
        {newPlatforms.length > 0 && <StatusTag tone="neutral">新增平台 {formatInt(newPlatforms.length)}</StatusTag>}
      </div>

      {similarProducts.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div style={{ fontSize: adminFont.note, color: color.mute }}>
            以下导入型号与已有产品传播名或型号高度相近，建议直接采用标准型号，避免同款产品被拆分成两条曲线：
          </div>
          {similarProducts.map((sp) => {
            const top = sp.candidates[0];
            if (!top) return null;
            const matchHint =
              top.matchType === 'marketing_name'
                ? '命中已有传播名'
                : top.matchType === 'exact_nk'
                  ? '仅大小写 / 空格或符号不同'
                  : `名称相近（${Math.round(top.score * 100)}%）`;
            return (
              <div
                key={`${sp.industry}|${sp.brand}|${sp.rawModel}`}
                data-testid="entity-similar-row"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: space.sm,
                  minWidth: 0,
                  padding: '6px 10px',
                  borderRadius: radius.control,
                  background: color.canvas,
                  border: `1px solid ${color.hairline}`,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 280px' }}>
                  <span style={{ color: color.ink, fontWeight: 500 }}>
                    {sp.brand ? `${brandLabelOf(sp.brand)} · ` : ''}{sp.rawModel}
                  </span>
                  <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
                    {formatInt(sp.rowCount)} 行
                  </span>
                  <span style={{ color: color.mute }}>→</span>
                  <span style={{ color: selectSoftInk, background: selectSoft, padding: '1px 6px', borderRadius: radius.control, fontSize: adminFont.note }}>
                    {top.marketingName ? `${top.marketingName} · ` : ''}{top.model}
                  </span>
                  <span style={{ fontSize: adminFont.note, color: color.mute }}>{matchHint}</span>
                </div>
                {onAdoptSimilar && (
                  <Button
                    size="small"
                    type="link"
                    disabled={busy}
                    data-testid="entity-adopt-similar"
                    style={{ padding: 0, height: 'auto', fontSize: adminFont.body, fontWeight: 600 }}
                    onClick={() => onAdoptSimilar(sp, top)}
                  >
                    采用标准名「{top.model}」
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {newCountries.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div style={{ fontSize: adminFont.note, color: errorSoftInk }}>
            检测到未登记国家：请确认是否为新增国家，或映射为已有标准国家编码：
          </div>
          {newCountries.map((nc) => {
            const rawKey = nc.rawName || nc.code;
            const selectedCode = countryMap?.[rawKey]?.code;
            return (
              <div
                key={`${nc.code}|${nc.rawName}`}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: space.sm,
                  padding: '6px 10px',
                  borderRadius: radius.control,
                  background: errorSoft,
                  border: `1px solid ${color.hairline}`,
                }}
              >
                <span style={{ color: color.ink }}>
                  {nc.rawName || nc.code} {nc.currency ? `(${nc.currency})` : ''} ·{' '}
                  <span className="tnum">{formatInt(nc.rowCount)} 行</span>
                </span>
                {onResolveCountry && rawKey && (
                  <div style={{ width: 220 }}>
                    <CanonicalCountrySelect
                      value={selectedCode}
                      ariaLabel={`映射国家 ${rawKey}`}
                      placeholder="映射到已有国家编码"
                      onChange={(val) => {
                        const code = typeof val === 'string' ? val : '';
                        onResolveCountry(rawKey, code);
                      }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {newProducts.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: adminFont.note, color: color.mute }}>全新产品：</span>
          {newProducts.slice(0, 12).map((np) => (
            <span
              key={`${np.industry}|${np.brand}|${np.model}`}
              style={{
                padding: '1px 7px',
                borderRadius: radius.control,
                background: color.canvas,
                border: `1px solid ${color.hairline}`,
                fontSize: adminFont.note,
                color: color.body,
              }}
            >
              {np.brand ? `${brandLabelOf(np.brand)} ` : ''}{np.model}
              <span className="tnum" style={{ color: color.mute, marginLeft: 4 }}>
                {formatInt(np.rowCount)}行
              </span>
            </span>
          ))}
          {newProducts.length > 12 && (
            <span style={{ fontSize: adminFont.note, color: color.mute }}>等共 {formatInt(newProducts.length)} 款</span>
          )}
        </div>
      )}
    </div>
  );
}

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
  onCommit: () => void;
}) {
  const valErrCount = preview.validationSummary?.error ?? 0;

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
          padding: `${space.sm}px ${space.md}px`,
          background: color.canvasSoft,
          borderRadius: radius.control,
          border: `1px solid ${color.hairline}`,
          fontSize: adminFont.body,
        }}
      >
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

      {unresolvedCountryNames.length > 0 && (
        <div
          data-testid="raw-unresolved-countries"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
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
            未识别国家/地区映射（指定后立即重新清洗）
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: space.md }}>
            {unresolvedCountryNames.map((rawName) => (
              <div key={rawName} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ color: color.ink }}>{rawName} →</span>
                <div style={{ width: 200 }}>
                  <CanonicalCountrySelect
                    value={decisions.countryMap?.[rawName]?.code}
                    ariaLabel={`选择国家映射 ${rawName}`}
                    placeholder="选择标准国家"
                    onChange={(val) => {
                      const code = typeof val === 'string' ? val : '';
                      const nextMap = { ...(decisions.countryMap ?? {}) };
                      if (code) nextMap[rawName] = { code };
                      else delete nextMap[rawName];
                      onUpdateDecisions({ ...decisions, countryMap: nextMap });
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <EntityReconciliationCard
        entityCheck={preview.entityCheck}
        busy={busy}
        countryMap={decisions.countryMap}
        onAdoptSimilar={(sp, cand) => {
          const nextMap = {
            ...(decisions.modelMap ?? {}),
            [`${sp.industry}|${sp.brand}|${sp.rawModel}`]: { brand: cand.brand, model: cand.model },
          };
          onUpdateDecisions({ ...decisions, modelMap: nextMap });
        }}
        onResolveCountry={(rawName, code) => {
          const nextMap = { ...(decisions.countryMap ?? {}) };
          if (code) nextMap[rawName] = { code };
          else delete nextMap[rawName];
          onUpdateDecisions({ ...decisions, countryMap: nextMap });
        }}
      />

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
        <Checkbox
          checked={Boolean(decisions.autoDeclareNew)}
          disabled={busy}
          onChange={(e) => onUpdateDecisions({ ...decisions, autoDeclareNew: e.target.checked })}
        >
          <span style={{ fontSize: adminFont.body }}>全新产品 / 平台自动标注「新增型号 / 新增平台」以便一键入库</span>
        </Checkbox>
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
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, wordBreak: 'break-word' }}>
              {preview.validationErrors.slice(0, 5).map((e, idx) => (
                <div key={`${e.line ?? 'x'}-${idx}`}>{`第 ${e.line ?? '?'} 行：${e.reasons.join('；')}`}</div>
              ))}
            </div>
          }
        />
      )}

      {preview.reviewSample.length > 0 && (
        <div style={{ minWidth: 0, width: '100%', maxWidth: '100%' }}>
          <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>
            待人工确认清单预览（前 {formatInt(preview.reviewSample.length)} 条，可下载完整 .xlsx 补齐）
          </div>
          <div data-testid="raw-review-table-wrap" style={{ minWidth: 0, width: '100%', maxWidth: '100%', overflowX: 'auto' }}>
            <Table
              className="lpl-admin-table"
              size="small"
              tableLayout="fixed"
              rowKey={(r) => `${r['原始行号'] ?? ''}-${r['型号'] ?? ''}`}
              dataSource={preview.reviewSample}
              pagination={false}
              scroll={{ x: 854, y: 200 }}
              columns={[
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
          <Tooltip title={valErrCount > 0 ? '仍有标准校验待核对，请先勾选自动标注或下载修改后再入库' : undefined}>
            <span>
              <Button
                size="small"
                type="primary"
                loading={busy}
                disabled={preview.cleanedCount === 0 || valErrCount > 0}
                data-testid="raw-apply-clean"
                onClick={onCommit}
              >
                应用清洗并入库（<span className="tnum">{formatInt(preview.cleanedCount)}</span> 行）
              </Button>
            </span>
          </Tooltip>
        )}
      </Space>
    </div>
  );
}
