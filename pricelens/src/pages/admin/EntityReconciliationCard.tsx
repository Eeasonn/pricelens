// ============================================================
// 实体核对卡片与新增国家声明表单（Batch 4 / 增强）：
// 严格遵循 DESIGN.md 与 tokens.ts（全令牌，零裸色值，零硬编码实体）。
// ============================================================
import { useEffect, useState } from 'react';
import { Button, Input } from 'antd';
import type {
  EntityCheckNewConfig,
  EntityCheckNewConfigOption,
  EntityCheckNewPlatform,
  EntityCheckNewProduct,
  EntityCheckResult,
  EntityCheckSimilarCandidate,
  EntityCheckSimilarProduct,
  RawCleanDecisions,
  RawNewCountryDecl,
} from '../../data/adminApi';
import { brandLabelOf } from '../../dataModel/displayName';
import { color, errorSoft, errorSoftInk, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { StatusTag, adminFont, countryNameOf, formatInt } from './adminUi';
import { CanonicalCountrySelect } from './CanonicalFieldControls';

export interface ResolvedCountryMeta extends RawNewCountryDecl {
  isNew?: boolean;
}

export function NewCountryInlineForm({
  initialCode = '',
  initialName = '',
  initialRegion = '',
  initialCurrency = '',
  disabled = false,
  submitTestId,
  onSubmit,
  onCancel,
}: {
  initialCode?: string;
  initialName?: string;
  initialRegion?: string;
  initialCurrency?: string;
  disabled?: boolean;
  submitTestId?: string;
  onSubmit: (decl: RawNewCountryDecl) => void;
  onCancel: () => void;
}) {
  const [code, setCode] = useState(initialCode);
  const [name, setName] = useState(initialName);
  const [region, setRegion] = useState(initialRegion);
  const [currency, setCurrency] = useState(initialCurrency);
  const [formErr, setFormErr] = useState<string | null>(null);

  const handleConfirm = (): void => {
    const c = code.trim().toUpperCase();
    const n = name.trim();
    const reg = region.trim();
    const ccy = currency.trim().toUpperCase();
    if (!c || !n || !ccy) {
      setFormErr('新增国家时，国家编码 / 国家名 / 币种均为必填（区域可留空）');
      return;
    }
    setFormErr(null);
    onSubmit({ code: c, name: n, region: reg, currency: ccy });
  };

  return (
    <div
      data-testid="new-country-inline-form"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        width: '100%',
        marginTop: 4,
        padding: '6px 8px',
        background: color.canvas,
        border: `1px solid ${color.hairline}`,
        borderRadius: radius.control,
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <Input
          size="small"
          value={code}
          disabled={disabled}
          onChange={(e) => setCode(e.target.value)}
          placeholder="国家编码（如 CO）"
          aria-label="国家编码"
          style={{ width: 108 }}
        />
        <Input
          size="small"
          value={name}
          disabled={disabled}
          onChange={(e) => setName(e.target.value)}
          placeholder="国家名"
          aria-label="国家名"
          style={{ width: 120 }}
        />
        <Input
          size="small"
          value={region}
          disabled={disabled}
          onChange={(e) => setRegion(e.target.value)}
          placeholder="区域（可选，如 拉美）"
          aria-label="区域"
          style={{ width: 132 }}
        />
        <Input
          size="small"
          value={currency}
          disabled={disabled}
          onChange={(e) => setCurrency(e.target.value)}
          placeholder="币种（如 COP）"
          aria-label="币种"
          style={{ width: 108 }}
        />
        <Button size="small" type="primary" disabled={disabled} data-testid={submitTestId} onClick={handleConfirm}>
          确认新增国家
        </Button>
        <Button size="small" disabled={disabled} onClick={onCancel}>
          取消
        </Button>
      </div>
      {formErr && <div style={{ fontSize: adminFont.note, color: color.error }}>{formErr}</div>}
    </div>
  );
}

function SimilarProductRow({
  sp,
  defaultSeries,
  busy,
  onAdoptSimilar,
  onConfirmNewProduct,
  onSetSeries,
}: {
  sp: EntityCheckSimilarProduct;
  defaultSeries: string;
  busy: boolean;
  onAdoptSimilar?: (item: EntityCheckSimilarProduct, cand: EntityCheckSimilarCandidate) => void;
  onConfirmNewProduct?: (item: EntityCheckSimilarProduct, series: string) => void;
  onSetSeries?: (item: EntityCheckNewProduct, series: string) => void;
}) {
  const topCands = sp.candidates.slice(0, 3);
  const suggestedSeries = defaultSeries || (topCands[0]?.isGenerationSibling ? topCands[0]?.series : '') || '';
  const [seriesVal, setSeriesVal] = useState(suggestedSeries);

  useEffect(() => {
    setSeriesVal(suggestedSeries);
  }, [suggestedSeries]);

  if (!topCands.length) return null;

  return (
    <div
      data-testid="entity-similar-row"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        minWidth: 0,
        padding: '6px 10px',
        borderRadius: radius.control,
        background: color.canvas,
        border: `1px solid ${color.hairline}`,
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span style={{ color: color.ink, fontWeight: 500 }}>
            {sp.brand ? `${brandLabelOf(sp.brand)} · ` : ''}
            {sp.rawModel}
          </span>
          <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
            {formatInt(sp.rowCount)} 行
          </span>
          {topCands.some((c) => c.isGenerationSibling) && (
            <StatusTag tone="warn">可能为相邻代际新品（非误拼）</StatusTag>
          )}
        </div>
        {(onConfirmNewProduct || onSetSeries) && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <Input
              size="small"
              value={seriesVal}
              disabled={busy}
              data-testid="entity-similar-series-input"
              aria-label={`系列 ${sp.rawModel}`}
              placeholder={`系列（如 ${topCands[0]?.series || sp.rawModel}）`}
              onChange={(e) => setSeriesVal(e.target.value)}
              onBlur={(e) => {
                const rel =
                  e.relatedTarget instanceof HTMLElement
                    ? (e.relatedTarget.closest('[data-testid]') as HTMLElement | null)?.dataset.testid
                    : undefined;
                if (rel === 'entity-confirm-new-product' || (rel && rel.startsWith('entity-adopt-similar'))) return;
                const next = seriesVal.trim();
                if (next !== (defaultSeries ?? '').trim()) {
                  if (onSetSeries) {
                    onSetSeries(
                      { industry: sp.industry, brand: sp.brand, model: sp.rawModel, rowCount: sp.rowCount, sampleLines: sp.sampleLines },
                      next,
                    );
                  } else if (onConfirmNewProduct) {
                    onConfirmNewProduct(sp, next || topCands[0]?.series || sp.rawModel);
                  }
                }
              }}
              onPressEnter={() => {
                const next = seriesVal.trim() || topCands[0]?.series || sp.rawModel;
                if (onConfirmNewProduct) onConfirmNewProduct(sp, next);
                else if (onSetSeries) {
                  onSetSeries(
                    { industry: sp.industry, brand: sp.brand, model: sp.rawModel, rowCount: sp.rowCount, sampleLines: sp.sampleLines },
                    next,
                  );
                }
              }}
              style={{ width: 132 }}
            />
            {onConfirmNewProduct && (
              <Button
                size="small"
                disabled={busy}
                data-testid="entity-confirm-new-product"
                onClick={() => onConfirmNewProduct(sp, seriesVal.trim() || topCands[0]?.series || sp.rawModel)}
              >
                确认为全新产品
              </Button>
            )}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {topCands.map((cand, idx) => {
          const matchHint = cand.isGenerationSibling
            ? cand.hint || '可能为相邻代际新品（非误拼）'
            : cand.isCrossBrand || cand.matchType === 'cross_brand'
              ? `跨品牌相近（${Math.round(cand.score * 100)}%）`
              : cand.matchType === 'marketing_name'
                ? '命中已有传播名'
                : cand.matchType === 'exact_nk'
                  ? '仅大小写 / 空格或符号不同'
                  : `名称相近（${Math.round(cand.score * 100)}%）`;
          return (
            <div
              key={`${cand.brand}|${cand.model}|${idx}`}
              data-testid="entity-similar-candidate"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: space.sm,
                paddingLeft: 8,
              }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span style={{ color: color.mute }}>→</span>
                <span
                  style={{
                    color: cand.isGenerationSibling ? color.warningInk : selectSoftInk,
                    background: cand.isGenerationSibling ? color.warningSoft : selectSoft,
                    padding: '1px 6px',
                    borderRadius: radius.control,
                    fontSize: adminFont.note,
                  }}
                >
                  {cand.isCrossBrand && cand.brand ? `${brandLabelOf(cand.brand)} · ` : ''}
                  {cand.marketingName ? `${cand.marketingName} · ` : ''}
                  {cand.model}
                </span>
                <span style={{ fontSize: adminFont.note, color: cand.isGenerationSibling ? color.warningInk : color.mute }}>
                  {matchHint}
                </span>
                {(cand.isCrossBrand || cand.matchType === 'cross_brand') && (
                  <StatusTag tone="warn">跨品牌同名提醒</StatusTag>
                )}
              </div>
              {onAdoptSimilar && (
                <Button
                  size="small"
                  type={cand.isGenerationSibling ? 'default' : 'link'}
                  disabled={busy}
                  data-testid={idx === 0 ? 'entity-adopt-similar' : `entity-adopt-similar-${idx}`}
                  style={
                    cand.isGenerationSibling
                      ? { fontSize: adminFont.note }
                      : { padding: 0, height: 'auto', fontSize: adminFont.body, fontWeight: 600 }
                  }
                  onClick={() => onAdoptSimilar(sp, cand)}
                >
                  {cand.isGenerationSibling ? `仍映射为「${cand.model}」` : `采用标准名「${cand.model}」`}
                </Button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function NewProductSeriesRow({
  np,
  savedSeries,
  busy,
  onSetSeries,
}: {
  np: EntityCheckNewProduct;
  savedSeries: string;
  busy: boolean;
  onSetSeries?: (item: EntityCheckNewProduct, series: string) => void;
}) {
  const [val, setVal] = useState(savedSeries);
  useEffect(() => {
    setVal(savedSeries);
  }, [savedSeries]);
  const isConfirmed = Boolean(np.confirmed);

  return (
    <div
      data-testid="entity-new-product-item"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
        padding: '3px 8px',
        borderRadius: radius.control,
        background: color.canvas,
        border: `1px solid ${color.hairline}`,
        fontSize: adminFont.note,
        color: color.body,
      }}
    >
      <span style={{ color: color.ink, fontWeight: 500 }}>
        {np.brand ? `${brandLabelOf(np.brand)} ` : ''}
        {np.model}
      </span>
      <span className="tnum" style={{ color: color.mute }}>
        {formatInt(np.rowCount)}行
      </span>
      {np.confirmed && <StatusTag tone="new">已确认新品</StatusTag>}
      {onSetSeries && (
        <>
          <Input
            size="small"
            value={val}
            disabled={busy}
            data-testid="entity-new-product-series"
            aria-label={`新产品系列 ${np.model}`}
            placeholder={`系列（默认 ${np.model}）`}
            onChange={(e) => setVal(e.target.value)}
            onBlur={(e) => {
              const rel =
                e.relatedTarget instanceof HTMLElement
                  ? (e.relatedTarget.closest('[data-testid]') as HTMLElement | null)?.dataset.testid
                  : undefined;
              if (rel === 'entity-apply-series') return;
              const next = val.trim();
              if (next !== (savedSeries ?? '').trim()) {
                onSetSeries(np, next);
              }
            }}
            onPressEnter={() => {
              const eff = val.trim() || np.model;
              if (!isConfirmed || eff !== savedSeries) onSetSeries(np, eff);
            }}
            style={{ width: 120 }}
          />
          <Button
            size="small"
            disabled={busy || (isConfirmed && (val.trim() || np.model) === savedSeries)}
            data-testid="entity-apply-series"
            onClick={() => onSetSeries(np, val.trim() || np.model)}
          >
            {isConfirmed && (val.trim() || np.model) === savedSeries ? '已应用' : '应用系列'}
          </Button>
        </>
      )}
    </div>
  );
}

function hasAnyEntity(ec: EntityCheckResult | undefined): boolean {
  if (!ec) return false;
  return (
    ec.similarProducts.length > 0 ||
    ec.newProducts.length > 0 ||
    (ec.newConfigs?.length ?? 0) > 0 ||
    (ec.newFullSpecs?.length ?? 0) > 0 ||
    (ec.missingActiveSpecs?.length ?? 0) > 0 ||
    ec.newCountries.length > 0 ||
    ec.newPlatforms.length > 0 ||
    (ec.newWeeks?.length ?? 0) > 0
  );
}

export function EntityReconciliationCard({
  entityCheck,
  onAdoptSimilar,
  onConfirmNewProduct,
  onSetSeries,
  onConfirmNewConfig,
  onReplaceNewConfig,
  onResolveCountry,
  onConfirmNewPlatform,
  confirmedNewConfigs,
  countryMap,
  newCountries: declaredNewCountries,
  seriesMap,
  confirmedNewPlatforms,
  busy = false,
}: {
  entityCheck?: EntityCheckResult;
  onAdoptSimilar?: (item: EntityCheckSimilarProduct, cand: EntityCheckSimilarCandidate) => void;
  onConfirmNewProduct?: (item: EntityCheckSimilarProduct, series: string) => void;
  onSetSeries?: (item: EntityCheckNewProduct, series: string) => void;
  onConfirmNewConfig?: (item: EntityCheckNewConfig) => void;
  onReplaceNewConfig?: (item: EntityCheckNewConfig, target: EntityCheckNewConfigOption) => void;
  onResolveCountry?: (rawName: string, code: string, meta?: ResolvedCountryMeta) => void;
  onConfirmNewPlatform?: (item: EntityCheckNewPlatform) => void;
  confirmedNewConfigs?: string[];
  countryMap?: RawCleanDecisions['countryMap'];
  newCountries?: RawCleanDecisions['newCountries'];
  seriesMap?: RawCleanDecisions['seriesMap'];
  confirmedNewPlatforms?: string[];
  busy?: boolean;
}) {
  const [openCountryDecl, setOpenCountryDecl] = useState<string | null>(null);
  const [showAllNewProducts, setShowAllNewProducts] = useState(false);

  if (!entityCheck || !hasAnyEntity(entityCheck)) return null;
  const { similarProducts, newProducts, newCountries, newPlatforms } = entityCheck;
  const newConfigs = entityCheck.newConfigs ?? [];
  const newFullSpecs = entityCheck.newFullSpecs ?? [];
  const missingActiveSpecs = entityCheck.missingActiveSpecs ?? [];
  const newWeeks = entityCheck.newWeeks ?? [];
  const confirmedPlatSet = new Set(confirmedNewPlatforms ?? []);
  const confirmedCfgSet = new Set(confirmedNewConfigs ?? []);
  const unregisteredNewCodes = new Set(
    newCountries.flatMap((nc) => [nc.code, nc.rawName].filter(Boolean)),
  );
  const displayCountryOf = (code: string): string => {
    if (!code) return '';
    if (unregisteredNewCodes.has(code)) {
      const decl = declaredNewCountries?.[code];
      return decl?.name || code;
    }
    return countryNameOf(code) || code;
  };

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
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
          <span style={{ fontWeight: 600, color: color.ink }}>维表影响与实体核对</span>
          {similarProducts.length > 0 && <StatusTag tone="warn">疑似同款异名 {formatInt(similarProducts.length)}</StatusTag>}
          {newProducts.length > 0 && <StatusTag tone="new">新增产品 {formatInt(newProducts.length)}</StatusTag>}
          {newConfigs.length > 0 && <StatusTag tone="new">已有型号新配置 {formatInt(newConfigs.length)}</StatusTag>}
          {newFullSpecs.length > 0 && <StatusTag tone="warn">6 维规格变动 {formatInt(newFullSpecs.length)}</StatusTag>}
          {missingActiveSpecs.length > 0 && <StatusTag tone="warn">在售规格缺失 {formatInt(missingActiveSpecs.length)}</StatusTag>}
          {newCountries.length > 0 && <StatusTag tone="error">新增国家 {formatInt(newCountries.length)}</StatusTag>}
          {newPlatforms.length > 0 && <StatusTag tone="neutral">新增平台 {formatInt(newPlatforms.length)}</StatusTag>}
          {newWeeks.length > 0 && <StatusTag tone="neutral">新周次 {formatInt(newWeeks.length)}</StatusTag>}
        </div>
      </div>

      {similarProducts.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div style={{ fontSize: adminFont.note, color: color.mute }}>
            以下导入型号与已有产品传播名或型号相近，可采用已有标准名，或确认作为全新产品并填写所属系列：
          </div>
          {similarProducts.map((sp) => {
            const mKey = `${sp.industry}|${sp.brand}|${sp.rawModel}`;
            return (
              <SimilarProductRow
                key={mKey}
                sp={sp}
                defaultSeries={seriesMap?.[mKey] ?? ''}
                busy={busy}
                onAdoptSimilar={onAdoptSimilar}
                onConfirmNewProduct={onConfirmNewProduct}
                onSetSeries={onSetSeries}
              />
            );
          })}
        </div>
      )}

      {newCountries.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div style={{ fontSize: adminFont.note, color: errorSoftInk }}>
            检测到未登记国家：请映射为已有标准国家编码，或声明为新国家并补全国家名/区域/币种：
          </div>
          {newCountries.map((nc) => {
            const rawKey = nc.rawName || nc.code;
            const selectedCode = countryMap?.[rawKey]?.code;
            const decl = declaredNewCountries?.[rawKey] ?? (nc.code ? declaredNewCountries?.[nc.code] : undefined);
            const isDeclOpen = openCountryDecl === rawKey;
            return (
              <div
                key={`${nc.code}|${nc.rawName}`}
                data-testid="entity-new-country-row"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: '6px 10px',
                  borderRadius: radius.control,
                  background: decl || selectedCode ? selectSoft : errorSoft,
                  border: `1px solid ${decl || selectedCode ? selectAccent : color.hairline}`,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    <span style={{ color: color.ink }}>
                      {nc.rawName || nc.code} {nc.currency ? `(${nc.currency})` : ''} ·{' '}
                      <span className="tnum">{formatInt(nc.rowCount)} 行</span>
                    </span>
                    {selectedCode && !decl && (
                      <StatusTag tone="ok">已暂存映射：{selectedCode}</StatusTag>
                    )}
                    {decl && (
                      <StatusTag tone="new">
                        已声明新国家：{decl.code} · {decl.name}（{decl.region} / {decl.currency}）
                      </StatusTag>
                    )}
                    {(selectedCode || decl) && onResolveCountry && rawKey && (
                      <Button
                        size="small"
                        type="link"
                        disabled={busy}
                        style={{ padding: 0, height: 'auto', fontSize: adminFont.note }}
                        onClick={() => onResolveCountry(rawKey, '')}
                      >
                        撤销
                      </Button>
                    )}
                  </div>
                  {onResolveCountry && rawKey && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                      <div style={{ width: 200 }}>
                        <CanonicalCountrySelect
                          value={selectedCode}
                          ariaLabel={`映射国家 ${rawKey}`}
                          placeholder="映射到已有国家编码"
                          onChange={(val) => {
                            const code = typeof val === 'string' ? val : '';
                            setOpenCountryDecl(null);
                            onResolveCountry(rawKey, code);
                          }}
                        />
                      </div>
                      <Button
                        size="small"
                        disabled={busy}
                        data-testid="entity-declare-new-country"
                        onClick={() => setOpenCountryDecl(isDeclOpen ? null : rawKey)}
                      >
                        {decl ? '修改新国家信息' : '声明为新国家'}
                      </Button>
                    </div>
                  )}
                </div>
                {onResolveCountry && isDeclOpen && (
                  <NewCountryInlineForm
                    initialCode={decl?.code ?? nc.code}
                    initialName={decl?.name ?? nc.rawName}
                    initialRegion={decl?.region ?? ((nc as { region?: string }).region || (nc.code === 'CN' ? '中国区' : ''))}
                    initialCurrency={decl?.currency ?? nc.currency}
                    disabled={busy}
                    submitTestId="entity-confirm-new-country"
                    onSubmit={(info) => {
                      setOpenCountryDecl(null);
                      onResolveCountry(rawKey, info.code, { ...info, isNew: true });
                    }}
                    onCancel={() => setOpenCountryDecl(null)}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {newProducts.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div style={{ fontSize: adminFont.note, color: color.mute }}>
            全新产品（{formatInt(newProducts.length)} 款，可直接维护所属系列）：
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            {(showAllNewProducts ? newProducts : newProducts.slice(0, 16)).map((np) => {
              const pKey = `${np.industry}|${np.brand}|${np.model}`;
              return (
                <NewProductSeriesRow
                  key={pKey}
                  np={np}
                  savedSeries={seriesMap?.[pKey] ?? ''}
                  busy={busy}
                  onSetSeries={onSetSeries}
                />
              );
            })}
            {newProducts.length > 16 && (
              <Button
                size="small"
                type="link"
                style={{ padding: 0, height: 'auto', fontSize: adminFont.note }}
                onClick={() => setShowAllNewProducts((v) => !v)}
              >
                {showAllNewProducts ? '收起' : `展开全部 ${formatInt(newProducts.length)} 款`}
              </Button>
            )}
          </div>
        </div>
      )}

      {newConfigs.length > 0 && (
        <div data-testid="entity-new-configs" style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div style={{ fontSize: adminFont.note, color: color.mute }}>
            以下已有型号出现了产品树尚未登记的新配置（可确认补入产品树，或纠偏为已有配置）：
          </div>
          {newConfigs.map((nc) => {
            const cKey = `${nc.industry}|${nc.brand}|${nc.model}|${nc.cfg1}|${nc.cfg2}|${nc.cfg3}|${nc.cfg4}`;
            const confirmed = Boolean(nc.confirmed || confirmedCfgSet.has(cKey));
            return (
              <div
                key={cKey}
                data-testid="entity-new-config-row"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  padding: '6px 10px',
                  borderRadius: radius.control,
                  background: confirmed ? selectSoft : color.canvas,
                  border: `1px solid ${confirmed ? selectAccent : color.hairline}`,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  <span style={{ color: color.ink, fontWeight: 500 }}>
                    {brandLabelOf(nc.brand)} · {nc.model}
                  </span>
                  <StatusTag tone={confirmed ? 'ok' : 'new'}>配置：{nc.cfgLabel}</StatusTag>
                  <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
                    {formatInt(nc.rowCount)} 行
                  </span>
                  {confirmed && <span style={{ fontSize: adminFont.note, color: selectSoftInk }}>已确认补入产品树</span>}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  {onConfirmNewConfig && (
                    <Button
                      size="small"
                      type={confirmed ? 'default' : 'primary'}
                      disabled={busy || confirmed}
                      data-testid="entity-confirm-new-config"
                      onClick={() => onConfirmNewConfig(nc)}
                    >
                      {confirmed ? '已确认补入产品树' : '补入产品树'}
                    </Button>
                  )}
                  {!confirmed &&
                    onReplaceNewConfig &&
                    nc.existingConfigs.slice(0, 3).map((opt) => (
                      <Button
                        key={opt.label}
                        size="small"
                        disabled={busy}
                        data-testid="entity-replace-new-config"
                        onClick={() => onReplaceNewConfig(nc, opt)}
                      >
                        改为「{opt.label}」
                      </Button>
                    ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {newFullSpecs.length > 0 && (
        <div data-testid="entity-new-full-specs" style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div style={{ fontSize: adminFont.note, color: color.mute }}>
            以下已有型号出现了历史未见的 6 维全规格（含网络制式 / 材质 / 空规格），请核对是否为口径漂移，入库后也可在「规格碎片体检」一键归并：
          </div>
          {newFullSpecs.slice(0, 12).map((fs) => {
            const fKey = `${fs.industry}|${fs.brand}|${fs.model}|${fs.specLabel}`;
            return (
              <div
                key={fKey}
                data-testid="entity-new-full-spec-row"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  padding: '6px 10px',
                  borderRadius: radius.control,
                  background: color.canvas,
                  border: `1px solid ${color.hairline}`,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  <span style={{ color: color.ink, fontWeight: 500 }}>
                    {brandLabelOf(fs.brand)} · {fs.model}
                  </span>
                  <StatusTag tone={fs.isSuspectedDrift ? 'warn' : 'new'}>新规格：{fs.specLabel}</StatusTag>
                  <span style={{ fontSize: adminFont.note, color: color.body }}>{fs.suspectedReason}</span>
                  <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
                    {formatInt(fs.rowCount)} 行
                  </span>
                </div>
                {fs.existingFullSpecs.length > 0 && (
                  <span style={{ fontSize: adminFont.note, color: color.mute }}>
                    库内已有：{fs.existingFullSpecs.slice(0, 4).map((x) => x.label).join('、')}
                    {fs.existingFullSpecs.length > 4 ? ` 等 ${fs.existingFullSpecs.length} 项` : ''}
                  </span>
                )}
              </div>
            );
          })}
          {newFullSpecs.length > 12 && (
            <div style={{ fontSize: adminFont.note, color: color.mute }}>
              其余 {formatInt(newFullSpecs.length - 12)} 项 6 维规格变动已折叠，导入后可在「规格碎片体检」统一查看归并。
            </div>
          )}
        </div>
      )}

      {missingActiveSpecs.length > 0 && (
        <div data-testid="entity-missing-active-specs" style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div style={{ fontSize: adminFont.note, color: color.mute }}>
            以下型号近 4 周在售的 6 维规格在本批增量中未出现（若同时冒出新规格，极可能是上游口径变更导致断线）：
          </div>
          {missingActiveSpecs.slice(0, 10).map((ms) => (
            <div
              key={`${ms.cc}|${ms.industry}|${ms.brand}|${ms.model}`}
              data-testid="entity-missing-spec-row"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 6,
                padding: '6px 10px',
                borderRadius: radius.control,
                background: color.canvas,
                border: `1px solid ${color.hairline}`,
              }}
            >
              <span style={{ color: color.ink, fontWeight: 500 }}>
                <span title={ms.cc}>{countryNameOf(ms.cc) || ms.cc}</span> · {brandLabelOf(ms.brand)} {ms.model}
              </span>
              {ms.hasDriftReplacement && <StatusTag tone="warn">疑似被新规格替代</StatusTag>}
              <span style={{ fontSize: adminFont.note, color: color.body }}>
                缺失旧规格：{ms.missingSpecs.map((x) => x.label).join('、')}
              </span>
              <span style={{ fontSize: adminFont.note, color: color.mute }}>
                → 本批导入：{ms.incomingSpecs.map((x) => x.label).join('、')}
              </span>
            </div>
          ))}
        </div>
      )}

      {newPlatforms.length > 0 && (
        <div data-testid="entity-new-platforms" style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div style={{ fontSize: adminFont.note, color: color.mute }}>
            新增平台（{formatInt(newPlatforms.length)} 项）：
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            {newPlatforms.map((pf) => {
              const k = `${pf.country}|${pf.platform}`;
              const confirmed = Boolean(pf.confirmed) || confirmedPlatSet.has(k) || confirmedPlatSet.has(pf.platform);
              return (
                <div
                  key={k}
                  data-testid="entity-new-platform-item"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '2px 8px',
                    borderRadius: radius.control,
                    background: confirmed ? selectSoft : color.canvas,
                    border: `1px solid ${color.hairline}`,
                    fontSize: adminFont.note,
                    color: color.body,
                  }}
                >
                  <span style={{ color: color.ink, fontWeight: 500 }}>
                    <span title={pf.country}>{displayCountryOf(pf.country)}</span> · {pf.platform}
                  </span>
                  <span className="tnum" style={{ color: color.mute }}>
                    {formatInt(pf.rowCount)} 行
                  </span>
                  {onConfirmNewPlatform && (
                    <Button
                      size="small"
                      type="link"
                      disabled={busy || confirmed}
                      data-testid="entity-confirm-new-platform"
                      style={{ padding: 0, height: 'auto', fontSize: adminFont.note }}
                      onClick={() => onConfirmNewPlatform(pf)}
                    >
                      {confirmed ? '已确认新平台' : '确认为新平台'}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {newWeeks.length > 0 && (
        <div data-testid="entity-new-weeks" style={{ fontSize: adminFont.note, color: color.body }}>
          <span style={{ color: color.ink, fontWeight: 500 }}>新周次（自动补入「时间匹配」表）</span>：
          <span className="tnum">{newWeeks.map((w) => `${w.week}（${formatInt(w.rowCount)} 行）`).join('、')}</span>
        </div>
      )}
    </div>
  );
}
