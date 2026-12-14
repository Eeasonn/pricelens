// ============================================================
// 实体核对卡片与新增国家声明表单（Batch 4 / 2026-12-14 批量暂存 + 精准差异可视化）：
// 严格遵循 DESIGN.md 与 tokens.ts（全令牌，零裸色值，零硬编码实体）。
// ============================================================
import { useEffect, useState } from 'react';
import { Button, Input, Space } from 'antd';
import type {
  EntityCheckNewBrand,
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
import { CanonicalCountrySelect, CanonicalSeriesSelect } from './CanonicalFieldControls';

export interface ResolvedCountryMeta extends RawNewCountryDecl {
  isNew?: boolean;
}

export type StagedSimilarDecision =
  | { type: 'adopt'; cand: EntityCheckSimilarCandidate }
  | { type: 'new_product'; series: string };

export type StagedConfigDecision =
  | { type: 'confirm' }
  | { type: 'replace'; target: EntityCheckNewConfigOption };

/** 判断传播名是否与「型号」或「品牌 + 型号」重复，避免渲染出「Honor 600 Lite · 600 Lite」两遍产品名 */
export function isRedundantMarketingName(brand: string, model: string, marketingName: string): boolean {
  const mkt = (marketingName ?? '').trim();
  const mdl = (model ?? '').trim();
  if (!mkt || !mdl) return true;
  const mktLow = mkt.toLowerCase();
  const mdlLow = mdl.toLowerCase();
  if (mktLow === mdlLow) return true;
  const brandCandidates = [brand, brandLabelOf(brand)]
    .map((b) => (b ?? '').trim().toLowerCase())
    .filter(Boolean);
  for (const b of brandCandidates) {
    if (mktLow === `${b} ${mdlLow}` || mktLow === `${b}${mdlLow}`) return true;
  }
  return false;
}

/** 高置信首选候选：同品牌、非相邻代际，且命中精确/品牌大小写/传播名或相似度 >= 85% */
export function isHighConfidenceCandidate(cand: EntityCheckSimilarCandidate | undefined): boolean {
  if (!cand || cand.isGenerationSibling || cand.isCrossBrand || cand.matchType === 'cross_brand') return false;
  if (cand.matchType === 'exact_nk' || cand.matchType === 'brand_case' || cand.matchType === 'marketing_name') return true;
  return cand.score >= 0.85;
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

function resolveMatchHint(sp: EntityCheckSimilarProduct, cand: EntityCheckSimilarCandidate): string {
  if (cand.diffDetail) return cand.diffDetail;
  if (cand.isGenerationSibling) return cand.hint || '可能为相邻代际新品（非误拼）';
  if (cand.isCrossBrand || cand.matchType === 'cross_brand') return `跨品牌相近（${Math.round(cand.score * 100)}%）`;
  if (cand.matchType === 'brand_case') {
    return `仅品牌写法不同：「${sp.brand}」→「${cand.brand}」（型号完全一致）`;
  }
  if (cand.matchType === 'marketing_name') {
    return cand.marketingName && cand.marketingName !== cand.model
      ? `命中传播名「${cand.marketingName}」→ 标准型号「${cand.model}」`
      : '命中已有传播名';
  }
  if (cand.matchType === 'exact_nk') {
    if (sp.rawModel === cand.model && sp.brand && cand.brand && sp.brand !== cand.brand) {
      return `仅品牌写法不同：「${sp.brand}」→「${cand.brand}」（型号完全一致）`;
    }
    if (sp.rawModel !== cand.model) {
      return `大小写/空格差异：「${sp.rawModel}」→「${cand.model}」`;
    }
    return '仅大小写 / 空格或符号不同';
  }
  return `名称相近（${Math.round(cand.score * 100)}%）`;
}

function SimilarProductRow({
  sp,
  defaultSeries,
  seriesOptions,
  stagedDecision,
  busy,
  onAdoptSimilar,
  onConfirmNewProduct,
  onClearSimilarStage,
  onSetSeries,
}: {
  sp: EntityCheckSimilarProduct;
  defaultSeries: string;
  seriesOptions?: readonly string[];
  stagedDecision?: StagedSimilarDecision;
  busy: boolean;
  onAdoptSimilar?: (item: EntityCheckSimilarProduct, cand: EntityCheckSimilarCandidate) => void;
  onConfirmNewProduct?: (item: EntityCheckSimilarProduct, series: string) => void;
  onClearSimilarStage?: (item: EntityCheckSimilarProduct) => void;
  onSetSeries?: (item: EntityCheckNewProduct, series: string) => void;
}) {
  const topCands = sp.candidates.slice(0, 3);
  const autoSeries =
    (stagedDecision?.type === 'new_product' ? stagedDecision.series : '') ||
    defaultSeries ||
    sp.suggestedSeries ||
    (topCands[0]?.isGenerationSibling ? topCands[0]?.series : '') ||
    '';
  const [seriesVal, setSeriesVal] = useState(autoSeries);

  useEffect(() => {
    setSeriesVal(autoSeries);
  }, [autoSeries]);

  if (!topCands.length) return null;
  const isStaged = Boolean(stagedDecision);
  const topIsGenSibling = Boolean(topCands[0]?.isGenerationSibling);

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
        background: isStaged ? selectSoft : color.canvas,
        border: `1px solid ${isStaged ? selectAccent : color.hairline}`,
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
          {topIsGenSibling && !isStaged && (
            <StatusTag tone="warn">可能为相邻代际新品（非误拼）</StatusTag>
          )}
          {stagedDecision?.type === 'adopt' && (
            <StatusTag tone="ok">已暂存：采用「{stagedDecision.cand.model}」</StatusTag>
          )}
          {stagedDecision?.type === 'new_product' && (
            <StatusTag tone="new">已暂存：全新产品（系列：{stagedDecision.series}）</StatusTag>
          )}
          {isStaged && onClearSimilarStage && (
            <Button
              size="small"
              type="link"
              disabled={busy}
              data-testid="entity-undo-similar-stage"
              style={{ padding: 0, height: 'auto', fontSize: adminFont.note }}
              onClick={() => onClearSimilarStage(sp)}
            >
              撤销
            </Button>
          )}
        </div>
        {(onConfirmNewProduct || onSetSeries) && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <CanonicalSeriesSelect
              value={seriesVal}
              disabled={busy}
              industry={sp.industry}
              brand={sp.brand}
              extraOptions={seriesOptions}
              inputTestId="entity-similar-series-input"
              ariaLabel={`系列 ${sp.rawModel}`}
              placeholder={`选择系列（如 ${sp.suggestedSeries || topCands[0]?.series || sp.rawModel}）`}
              onChange={setSeriesVal}
              onSelectSeries={(picked) => {
                if (onConfirmNewProduct) onConfirmNewProduct(sp, picked);
                else if (onSetSeries) {
                  onSetSeries(
                    { industry: sp.industry, brand: sp.brand, model: sp.rawModel, rowCount: sp.rowCount, sampleLines: sp.sampleLines },
                    picked,
                  );
                }
              }}
              onBlur={(e) => {
                const rel =
                  e.relatedTarget instanceof HTMLElement
                    ? (e.relatedTarget.closest('[data-testid]') as HTMLElement | null)?.dataset.testid
                    : undefined;
                if (rel === 'entity-confirm-new-product' || (rel && rel.startsWith('entity-adopt-similar'))) return;
                const next = seriesVal.trim();
                const baseline = stagedDecision?.type === 'new_product' ? stagedDecision.series : autoSeries.trim();
                if (next && next !== baseline) {
                  if (onConfirmNewProduct) {
                    onConfirmNewProduct(sp, next);
                  } else if (onSetSeries) {
                    onSetSeries(
                      { industry: sp.industry, brand: sp.brand, model: sp.rawModel, rowCount: sp.rowCount, sampleLines: sp.sampleLines },
                      next,
                    );
                  }
                }
              }}
              onPressEnter={() => {
                const next = seriesVal.trim() || sp.suggestedSeries || topCands[0]?.series || sp.rawModel;
                if (onConfirmNewProduct) onConfirmNewProduct(sp, next);
                else if (onSetSeries) {
                  onSetSeries(
                    { industry: sp.industry, brand: sp.brand, model: sp.rawModel, rowCount: sp.rowCount, sampleLines: sp.sampleLines },
                    next,
                  );
                }
              }}
              style={{ width: 152 }}
            />
            {onConfirmNewProduct && (
              <Button
                size="small"
                type={stagedDecision?.type === 'new_product' ? 'primary' : 'default'}
                disabled={busy}
                data-testid="entity-confirm-new-product"
                onClick={() => onConfirmNewProduct(sp, seriesVal.trim() || sp.suggestedSeries || topCands[0]?.series || sp.rawModel)}
              >
                {stagedDecision?.type === 'new_product' ? '已选全新产品' : '确认为全新产品'}
              </Button>
            )}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {topCands.map((cand, idx) => {
          const matchHint = resolveMatchHint(sp, cand);
          const showBrandInPill = Boolean(
            cand.isCrossBrand || (cand.brand && sp.brand && cand.brand.toUpperCase() !== sp.brand.toUpperCase()),
          );
          const showExtraMkt = Boolean(
            cand.marketingName && !isRedundantMarketingName(cand.brand, cand.model, cand.marketingName),
          );
          const isPickedCand =
            stagedDecision?.type === 'adopt' &&
            stagedDecision.cand.brand === cand.brand &&
            stagedDecision.cand.model === cand.model;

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
                    background: cand.isGenerationSibling ? color.warningSoft : isPickedCand ? color.canvas : selectSoft,
                    border: isPickedCand ? `1px solid ${selectAccent}` : undefined,
                    padding: '1px 6px',
                    borderRadius: radius.control,
                    fontSize: adminFont.note,
                    fontWeight: isPickedCand ? 600 : 400,
                  }}
                >
                  {showBrandInPill && cand.brand ? `${brandLabelOf(cand.brand)} · ` : ''}
                  {cand.model}
                </span>
                {showExtraMkt && (
                  <span style={{ fontSize: adminFont.note, color: color.mute }}>
                    （传播名：{cand.marketingName}）
                  </span>
                )}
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
                  type={isPickedCand ? 'primary' : cand.isGenerationSibling ? 'default' : 'link'}
                  disabled={busy}
                  data-testid={idx === 0 ? 'entity-adopt-similar' : `entity-adopt-similar-${idx}`}
                  style={
                    isPickedCand || cand.isGenerationSibling
                      ? { fontSize: adminFont.note }
                      : { padding: 0, height: 'auto', fontSize: adminFont.body, fontWeight: 600 }
                  }
                  onClick={() => {
                    if (isPickedCand && onClearSimilarStage) onClearSimilarStage(sp);
                    else onAdoptSimilar(sp, cand);
                  }}
                >
                  {isPickedCand
                    ? `已选「${cand.model}」`
                    : cand.isGenerationSibling
                      ? `仍映射为「${cand.model}」`
                      : `采用标准名「${cand.model}」`}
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
  seriesOptions,
  isStaged,
  busy,
  onSetSeries,
}: {
  np: EntityCheckNewProduct;
  savedSeries: string;
  seriesOptions?: readonly string[];
  isStaged?: boolean;
  busy: boolean;
  onSetSeries?: (item: EntityCheckNewProduct, series: string) => void;
}) {
  const initial = savedSeries || np.series || np.suggestedSeries || '';
  const [val, setVal] = useState(initial);
  useEffect(() => {
    setVal(savedSeries || np.series || np.suggestedSeries || '');
  }, [savedSeries, np.series, np.suggestedSeries]);
  const isConfirmed = Boolean(np.confirmed);
  const effNow = val.trim() || np.suggestedSeries || np.model;
  const alreadyMatches = (isConfirmed || Boolean(isStaged)) && effNow === (savedSeries || np.series || '');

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
        background: isStaged ? selectSoft : color.canvas,
        border: `1px solid ${isStaged ? selectAccent : color.hairline}`,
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
      {isStaged ? (
        <StatusTag tone="ok">已暂存：{savedSeries}</StatusTag>
      ) : (
        np.confirmed && <StatusTag tone="new">已确认新品</StatusTag>
      )}
      {onSetSeries && (
        <>
          <CanonicalSeriesSelect
            value={val}
            disabled={busy}
            industry={np.industry}
            brand={np.brand}
            extraOptions={seriesOptions}
            inputTestId="entity-new-product-series"
            ariaLabel={`新产品系列 ${np.model}`}
            placeholder={`选择系列（如 ${np.suggestedSeries || np.model}）`}
            onChange={setVal}
            onSelectSeries={(picked) => onSetSeries(np, picked)}
            onBlur={(e) => {
              const rel =
                e.relatedTarget instanceof HTMLElement
                  ? (e.relatedTarget.closest('[data-testid]') as HTMLElement | null)?.dataset.testid
                  : undefined;
              if (rel === 'entity-apply-series') return;
              const next = val.trim();
              if (next && next !== initial.trim()) {
                onSetSeries(np, next);
              }
            }}
            onPressEnter={() => {
              const eff = val.trim() || np.suggestedSeries || np.model;
              if (!alreadyMatches) onSetSeries(np, eff);
            }}
            style={{ width: 144 }}
          />
          <Button
            size="small"
            type={isStaged ? 'primary' : 'default'}
            disabled={busy || alreadyMatches}
            data-testid="entity-apply-series"
            onClick={() => onSetSeries(np, val.trim() || np.suggestedSeries || np.model)}
          >
            {isStaged ? '已暂存' : isConfirmed && effNow === (savedSeries || np.series) ? '已应用' : '确认新品'}
          </Button>
        </>
      )}
    </div>
  );
}

function NewBrandRow({
  nb,
  seriesOptions,
  isStaged,
  busy,
  onConfirmNewBrand,
}: {
  nb: EntityCheckNewBrand;
  seriesOptions?: readonly string[];
  isStaged?: boolean;
  busy: boolean;
  onConfirmNewBrand?: (nb: EntityCheckNewBrand, defaultSeries: string) => void;
}) {
  const [ser, setSer] = useState('');
  return (
    <div
      data-testid="entity-new-brand-row"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: space.sm,
        padding: '6px 10px',
        borderRadius: radius.control,
        background: isStaged ? selectSoft : color.canvas,
        border: `1px solid ${isStaged ? selectAccent : color.hairline}`,
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <span style={{ color: color.ink, fontWeight: 500 }}>
          {nb.industry ? `${nb.industry} · ` : ''}
          {nb.brand}
        </span>
        <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
          含 {formatInt(nb.models.length)} 款型号（{nb.models.slice(0, 3).join('、')}{nb.models.length > 3 ? ' 等' : ''}）· {formatInt(nb.rowCount)} 行
        </span>
        {isStaged && <StatusTag tone="ok">已暂存新增品牌</StatusTag>}
        {!isStaged && nb.confirmed && <StatusTag tone="new">已确认新品牌</StatusTag>}
      </div>
      {onConfirmNewBrand && !nb.confirmed && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          <CanonicalSeriesSelect
            value={ser}
            disabled={busy}
            industry={nb.industry}
            brand={nb.brand}
            extraOptions={seriesOptions}
            inputTestId="entity-new-brand-series"
            ariaLabel={`新品牌默认系列 ${nb.brand}`}
            placeholder="默认系列（留空按各型号）"
            onChange={setSer}
            style={{ width: 164 }}
          />
          <Button
            size="small"
            type={isStaged ? 'primary' : 'default'}
            disabled={busy}
            data-testid="entity-confirm-new-brand"
            onClick={() => onConfirmNewBrand(nb, ser.trim())}
          >
            {isStaged ? '已暂存新品牌' : `一键确认新增品牌（${formatInt(nb.models.length)} 款）`}
          </Button>
        </div>
      )}
    </div>
  );
}

function hasAnyEntity(ec: EntityCheckResult | undefined): boolean {
  if (!ec) return false;
  return (
    (ec.newBrands?.length ?? 0) > 0 ||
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
  onClearSimilarStage,
  onSetSeries,
  onConfirmNewConfig,
  onReplaceNewConfig,
  onClearConfigStage,
  onResolveCountry,
  onConfirmNewBrand,
  onConfirmNewPlatform,
  onBatchAdoptSimilar,
  onBatchConfirmNewProducts,
  onBatchApplySeries,
  onBatchConfirmConfigs,
  onBatchConfirmPlatforms,
  stagedSimilarMap,
  stagedSeriesKeys,
  stagedBrandKeys,
  stagedConfigMap,
  stagedPlatformSet,
  stagedCount = 0,
  stagedSummaryText,
  onApplyStagedBatch,
  onClearStagedBatch,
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
  onClearSimilarStage?: (item: EntityCheckSimilarProduct) => void;
  onSetSeries?: (item: EntityCheckNewProduct, series: string) => void;
  onConfirmNewConfig?: (item: EntityCheckNewConfig) => void;
  onReplaceNewConfig?: (item: EntityCheckNewConfig, target: EntityCheckNewConfigOption) => void;
  onClearConfigStage?: (item: EntityCheckNewConfig) => void;
  onResolveCountry?: (rawName: string, code: string, meta?: ResolvedCountryMeta) => void;
  onConfirmNewBrand?: (nb: EntityCheckNewBrand, defaultSeries: string) => void;
  onConfirmNewPlatform?: (item: EntityCheckNewPlatform) => void;
  onBatchAdoptSimilar?: (items: { item: EntityCheckSimilarProduct; cand: EntityCheckSimilarCandidate }[]) => void;
  onBatchConfirmNewProducts?: (items: { item: EntityCheckSimilarProduct; series: string }[]) => void;
  onBatchApplySeries?: (items: { item: EntityCheckNewProduct; series: string }[]) => void;
  onBatchConfirmConfigs?: (items: EntityCheckNewConfig[]) => void;
  onBatchConfirmPlatforms?: (items: EntityCheckNewPlatform[]) => void;
  stagedSimilarMap?: Record<string, StagedSimilarDecision>;
  stagedSeriesKeys?: ReadonlySet<string>;
  stagedBrandKeys?: ReadonlySet<string>;
  stagedConfigMap?: Record<string, StagedConfigDecision>;
  stagedPlatformSet?: ReadonlySet<string>;
  stagedCount?: number;
  stagedSummaryText?: string;
  onApplyStagedBatch?: () => void;
  onClearStagedBatch?: () => void;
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
  const newBrands = entityCheck.newBrands ?? [];
  const similarProducts = entityCheck.similarProducts ?? [];
  const newProducts = entityCheck.newProducts ?? [];
  const newCountries = entityCheck.newCountries ?? [];
  const newPlatforms = entityCheck.newPlatforms ?? [];
  const seriesOptionsByKey = entityCheck.seriesOptionsByKey ?? {};
  const seriesOptsFor = (ind: string, brand: string): string[] | undefined =>
    seriesOptionsByKey[`${ind}|${brand}`] ?? seriesOptionsByKey[`${ind}|*`];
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

  // 计算各区一键批量可操作清单
  const highConfSimilarTargets = similarProducts
    .map((sp) => {
      const top = sp.candidates[0];
      return isHighConfidenceCandidate(top) ? { item: sp, cand: top } : null;
    })
    .filter((x): x is { item: EntityCheckSimilarProduct; cand: EntityCheckSimilarCandidate } => Boolean(x));

  const unstagedSimilarForNew = similarProducts
    .filter((sp) => !stagedSimilarMap?.[`${sp.industry}|${sp.brand}|${sp.rawModel}`])
    .map((sp) => ({
      item: sp,
      series:
        seriesMap?.[`${sp.industry}|${sp.brand}|${sp.rawModel}`] ||
        sp.suggestedSeries ||
        (sp.candidates[0]?.isGenerationSibling ? sp.candidates[0]?.series : '') ||
        sp.candidates[0]?.series ||
        sp.rawModel,
    }));

  const unconfirmedNewProducts = newProducts.filter((np) => {
    const k = `${np.industry}|${np.brand}|${np.model}`;
    return !np.confirmed && !stagedSeriesKeys?.has(k);
  });

  const unconfirmedNewConfigs = newConfigs.filter((nc) => {
    const k = `${nc.industry}|${nc.brand}|${nc.model}|${nc.cfg1}|${nc.cfg2}|${nc.cfg3}|${nc.cfg4}`;
    return !nc.confirmed && !confirmedCfgSet.has(k) && !stagedConfigMap?.[k];
  });

  const unconfirmedNewPlatforms = newPlatforms.filter((pf) => {
    const k = `${pf.country}|${pf.platform}`;
    return !pf.confirmed && !confirmedPlatSet.has(k) && !confirmedPlatSet.has(pf.platform) && !stagedPlatformSet?.has(k);
  });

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
          {newBrands.length > 0 && <StatusTag tone="new">新增品牌 {formatInt(newBrands.length)}</StatusTag>}
          {similarProducts.length > 0 && <StatusTag tone="warn">疑似同款异名 {formatInt(similarProducts.length)}</StatusTag>}
          {newProducts.length > 0 && <StatusTag tone="new">新增产品 {formatInt(newProducts.length)}</StatusTag>}
          {newConfigs.length > 0 && <StatusTag tone="new">已有型号新配置 {formatInt(newConfigs.length)}</StatusTag>}
          {newFullSpecs.length > 0 && <StatusTag tone="warn">6 维规格变动 {formatInt(newFullSpecs.length)}</StatusTag>}
          {missingActiveSpecs.length > 0 && <StatusTag tone="warn">在售规格缺失 {formatInt(missingActiveSpecs.length)}</StatusTag>}
          {newCountries.length > 0 && <StatusTag tone="error">新增国家 {formatInt(newCountries.length)}</StatusTag>}
          {newPlatforms.length > 0 && <StatusTag tone="neutral">新增平台 {formatInt(newPlatforms.length)}</StatusTag>}
          {newWeeks.length > 0 && <StatusTag tone="neutral">新周次 {formatInt(newWeeks.length)}</StatusTag>}
        </div>
        {onApplyStagedBatch && stagedCount === 0 && (
          <span style={{ fontSize: adminFont.note, color: color.mute }}>
            支持先批量勾选 / 暂存各项决策，最后一次点击重新校验
          </span>
        )}
      </div>

      {/* 顶部/吸顶批量暂存提交条：选中多项后一次性提交，不再每点一次都重跑校验 */}
      {stagedCount > 0 && onApplyStagedBatch && (
        <div
          data-testid="entity-staged-bar"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: space.sm,
            padding: `${space.xs + 2}px ${space.md}px`,
            borderRadius: radius.control,
            background: selectSoft,
            border: `1px solid ${selectAccent}`,
          }}
        >
          <span className="tnum" style={{ fontSize: adminFont.body, color: selectSoftInk, fontWeight: 500 }}>
            已暂存 {formatInt(stagedCount)} 项处理{stagedSummaryText ? `（${stagedSummaryText}）` : ''}
          </span>
          <Space size={space.xs} wrap>
            <Button
              size="small"
              type="primary"
              loading={busy}
              data-testid="entity-apply-staged-batch"
              onClick={onApplyStagedBatch}
            >
              应用已暂存的 {formatInt(stagedCount)} 项并重新校验
            </Button>
            {onClearStagedBatch && (
              <Button size="small" disabled={busy} data-testid="entity-clear-staged-batch" onClick={onClearStagedBatch}>
                清空暂存
              </Button>
            )}
          </Space>
        </div>
      )}

      {newBrands.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <span style={{ fontSize: adminFont.note, color: color.mute }}>
            检测到尚未登记的新品牌（可直接一键确认新增品牌并同步建入产品树）：
          </span>
          {newBrands.map((nb) => {
            const bKey = `${nb.industry}|${nb.brand}`;
            return (
              <NewBrandRow
                key={bKey}
                nb={nb}
                seriesOptions={seriesOptsFor(nb.industry, nb.brand)}
                isStaged={stagedBrandKeys?.has(bKey)}
                busy={busy}
                onConfirmNewBrand={onConfirmNewBrand}
              />
            );
          })}
        </div>
      )}

      {similarProducts.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
            <span style={{ fontSize: adminFont.note, color: color.mute }}>
              以下导入型号与已有产品相近，可批量采用标准名或确认为全新产品后统一重新校验：
            </span>
            {(onBatchAdoptSimilar || onBatchConfirmNewProducts) && (
              <Space size={space.xs} wrap>
                {onBatchAdoptSimilar && highConfSimilarTargets.length > 0 && (
                  <Button
                    size="small"
                    disabled={busy}
                    data-testid="entity-batch-adopt-similar"
                    onClick={() => onBatchAdoptSimilar(highConfSimilarTargets)}
                  >
                    一键采用高置信标准名（{formatInt(highConfSimilarTargets.length)}）
                  </Button>
                )}
                {onBatchConfirmNewProducts && unstagedSimilarForNew.length > 0 && (
                  <Button
                    size="small"
                    disabled={busy}
                    data-testid="entity-batch-confirm-new-products"
                    onClick={() => onBatchConfirmNewProducts(unstagedSimilarForNew)}
                  >
                    {stagedSimilarMap && Object.keys(stagedSimilarMap).length > 0
                      ? `其余暂存为全新产品（${formatInt(unstagedSimilarForNew.length)}）`
                      : `全部暂存为全新产品（${formatInt(unstagedSimilarForNew.length)}）`}
                  </Button>
                )}
              </Space>
            )}
          </div>
          {similarProducts.map((sp) => {
            const mKey = `${sp.industry}|${sp.brand}|${sp.rawModel}`;
            return (
              <SimilarProductRow
                key={mKey}
                sp={sp}
                defaultSeries={seriesMap?.[mKey] ?? ''}
                seriesOptions={seriesOptsFor(sp.industry, sp.brand)}
                stagedDecision={stagedSimilarMap?.[mKey]}
                busy={busy}
                onAdoptSimilar={onAdoptSimilar}
                onConfirmNewProduct={onConfirmNewProduct}
                onClearSimilarStage={onClearSimilarStage}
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
                        已暂存新国家：{decl.code} · {decl.name}（{decl.region} / {decl.currency}）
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
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
            <span style={{ fontSize: adminFont.note, color: color.mute }}>
              全新产品（{formatInt(newProducts.length)} 款，可直接维护所属系列）：
            </span>
            {onBatchApplySeries && unconfirmedNewProducts.length > 0 && (
              <Button
                size="small"
                disabled={busy}
                data-testid="entity-batch-apply-series"
                onClick={() =>
                  onBatchApplySeries(
                    unconfirmedNewProducts.map((np) => ({
                      item: np,
                      series: seriesMap?.[`${np.industry}|${np.brand}|${np.model}`] || np.suggestedSeries || np.series || np.model,
                    })),
                  )
                }
              >
                一键按推荐系列确认全部新品（{formatInt(unconfirmedNewProducts.length)}）
              </Button>
            )}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            {(showAllNewProducts ? newProducts : newProducts.slice(0, 16)).map((np) => {
              const pKey = `${np.industry}|${np.brand}|${np.model}`;
              return (
                <NewProductSeriesRow
                  key={pKey}
                  np={np}
                  savedSeries={seriesMap?.[pKey] ?? ''}
                  seriesOptions={seriesOptsFor(np.industry, np.brand)}
                  isStaged={stagedSeriesKeys?.has(pKey)}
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
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
            <span style={{ fontSize: adminFont.note, color: color.mute }}>
              以下已有型号出现了产品树尚未登记的新配置（可批量确认补入产品树，或纠偏为已有配置）：
            </span>
            {onBatchConfirmConfigs && unconfirmedNewConfigs.length > 0 && (
              <Button
                size="small"
                disabled={busy}
                data-testid="entity-batch-confirm-configs"
                onClick={() => onBatchConfirmConfigs(unconfirmedNewConfigs)}
              >
                全部补入产品树（{formatInt(unconfirmedNewConfigs.length)}）
              </Button>
            )}
          </div>
          {newConfigs.map((nc) => {
            const cKey = `${nc.industry}|${nc.brand}|${nc.model}|${nc.cfg1}|${nc.cfg2}|${nc.cfg3}|${nc.cfg4}`;
            const stagedCfg = stagedConfigMap?.[cKey];
            const confirmed = Boolean(nc.confirmed || confirmedCfgSet.has(cKey) || stagedCfg?.type === 'confirm');
            const replacedTarget = stagedCfg?.type === 'replace' ? stagedCfg.target : null;
            const highlighted = confirmed || Boolean(replacedTarget);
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
                  background: highlighted ? selectSoft : color.canvas,
                  border: `1px solid ${highlighted ? selectAccent : color.hairline}`,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  <span style={{ color: color.ink, fontWeight: 500 }}>
                    {brandLabelOf(nc.brand)} · {nc.model}
                  </span>
                  <StatusTag tone={highlighted ? 'ok' : 'new'}>配置：{nc.cfgLabel}</StatusTag>
                  <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
                    {formatInt(nc.rowCount)} 行
                  </span>
                  {stagedCfg?.type === 'confirm' && (
                    <span style={{ fontSize: adminFont.note, color: selectSoftInk }}>已暂存：补入产品树</span>
                  )}
                  {!stagedCfg && confirmed && (
                    <span style={{ fontSize: adminFont.note, color: selectSoftInk }}>已确认补入产品树</span>
                  )}
                  {replacedTarget && (
                    <span style={{ fontSize: adminFont.note, color: selectSoftInk }}>
                      已暂存：改为「{replacedTarget.label}」
                    </span>
                  )}
                  {stagedCfg && onClearConfigStage && (
                    <Button
                      size="small"
                      type="link"
                      disabled={busy}
                      style={{ padding: 0, height: 'auto', fontSize: adminFont.note }}
                      onClick={() => onClearConfigStage(nc)}
                    >
                      撤销
                    </Button>
                  )}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  {onConfirmNewConfig && (
                    <Button
                      size="small"
                      type={confirmed ? 'default' : 'primary'}
                      disabled={busy || (Boolean(nc.confirmed) && !stagedCfg)}
                      data-testid="entity-confirm-new-config"
                      onClick={() => {
                        if (stagedCfg?.type === 'confirm' && onClearConfigStage) onClearConfigStage(nc);
                        else onConfirmNewConfig(nc);
                      }}
                    >
                      {stagedCfg?.type === 'confirm' ? '已选补入产品树' : confirmed ? '已确认补入产品树' : '补入产品树'}
                    </Button>
                  )}
                  {!nc.confirmed &&
                    onReplaceNewConfig &&
                    nc.existingConfigs.slice(0, 3).map((opt) => {
                      const isThisOpt = replacedTarget?.label === opt.label;
                      return (
                        <Button
                          key={opt.label}
                          size="small"
                          type={isThisOpt ? 'primary' : 'default'}
                          disabled={busy}
                          data-testid="entity-replace-new-config"
                          onClick={() => {
                            if (isThisOpt && onClearConfigStage) onClearConfigStage(nc);
                            else onReplaceNewConfig(nc, opt);
                          }}
                        >
                          {isThisOpt ? `已选「${opt.label}」` : `改为「${opt.label}」`}
                        </Button>
                      );
                    })}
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
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm }}>
            <span style={{ fontSize: adminFont.note, color: color.mute }}>
              新增平台（{formatInt(newPlatforms.length)} 项）：
            </span>
            {onBatchConfirmPlatforms && unconfirmedNewPlatforms.length > 0 && (
              <Button
                size="small"
                disabled={busy}
                data-testid="entity-batch-confirm-platforms"
                onClick={() => onBatchConfirmPlatforms(unconfirmedNewPlatforms)}
              >
                全部确认为新平台（{formatInt(unconfirmedNewPlatforms.length)}）
              </Button>
            )}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            {newPlatforms.map((pf) => {
              const k = `${pf.country}|${pf.platform}`;
              const staged = Boolean(stagedPlatformSet?.has(k));
              const confirmed = Boolean(pf.confirmed) || confirmedPlatSet.has(k) || confirmedPlatSet.has(pf.platform) || staged;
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
                    border: `1px solid ${staged ? selectAccent : color.hairline}`,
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
                      disabled={busy || (confirmed && !staged)}
                      data-testid="entity-confirm-new-platform"
                      style={{ padding: 0, height: 'auto', fontSize: adminFont.note }}
                      onClick={() => onConfirmNewPlatform(pf)}
                    >
                      {staged ? '已暂存（点撤销）' : confirmed ? '已确认新平台' : '确认为新平台'}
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
