// ============================================================
// 全球覆盖总览看板（2026-12-03 Eason）：
// 一屏看清当前 PriceLens 覆盖了哪些国家、哪些电商平台、哪些产业与品牌产品。
// 100% 由当前生效 DataPack 动态聚合（零硬编码，导入新国家/平台/品牌后热更新），
// 点击任意国家、产业热力格或品牌产品均可一键直达对应的「价格走势」看板。
// ============================================================
import { useMemo, useRef, useState } from 'react';
import { Input, Segmented, Tooltip } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import PageHeader from '../components/PageHeader';
import BrandDot from '../components/BrandMark';
import StackedPlatformPills from '../components/leibox/StackedPlatformPills';
import ElasticSplitPane from '../components/leibox/ElasticSplitPane';
import { useFlipLayout } from '../components/leibox/useFlipLayout';
import { usePage } from '../state/PageContext';
import { useFilters } from '../state/FiltersContext';
import { useConfigVersion } from '../state/benchmark';
import { INDUSTRY_LABELS } from '../dataModel/scope';
import type { Industry } from '../dataModel/types';
import {
  buildCoverageSnapshot,
  COVERAGE_INDUSTRIES,
  type BrandCoverage,
  type CountryCoverage,
} from '../dataModel/coverageOverview';
import { color, fontSize, radius, selectSoft, selectSoftInk, shadow, space } from '../theme/tokens';

const INDUSTRY_COLORS: Record<Industry, string> = {
  phone: '#0070f3',
  tablet: '#38bdf8',
  wearable: '#0ea5a4',
  audio: '#8b5cf6',
  iot: '#f59e0b',
  pc: '#475569',
};

const fmtInt = (n: number): string => n.toLocaleString('en-US');

/** 产业热力格底色：0 = 透明，非 0 按最大值分 4 档浅蓝→深蓝，文字对比度清晰 */
function heatStyle(count: number, max: number): { bg: string; fg: string; fw: number } {
  if (count <= 0) return { bg: 'transparent', fg: color.hairlineStrong, fw: 400 };
  const ratio = max > 0 ? count / max : 0;
  if (ratio >= 0.65) return { bg: '#1d6fe8', fg: '#ffffff', fw: 600 };
  if (ratio >= 0.35) return { bg: '#93c5fd', fg: '#0c3b85', fw: 600 };
  if (ratio >= 0.15) return { bg: '#dbeafe', fg: '#1e4fa3', fw: 500 };
  return { bg: '#eff6ff', fg: '#2b5ea8', fw: 500 };
}

function KpiCard({
  label,
  value,
  unit,
  sub,
  testId,
}: {
  label: string;
  value: string;
  unit?: string;
  sub: string;
  testId: string;
}) {
  return (
    <div
      data-testid={testId}
      style={{
        background: color.canvas,
        border: `1px solid ${color.hairline}`,
        borderRadius: radius.card,
        boxShadow: shadow.l1,
        padding: '12px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        minWidth: 0,
      }}
    >
      <span style={{ fontSize: fontSize.caption, color: color.mute, lineHeight: '16px' }}>{label}</span>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
        <span className="tnum" style={{ fontSize: 22, fontWeight: 600, color: color.ink, lineHeight: '28px', letterSpacing: '-0.01em' }}>
          {value}
        </span>
        {unit && <span style={{ fontSize: 12, color: color.mute }}>{unit}</span>}
      </div>
      <span className="tnum" style={{ fontSize: 11, color: color.mute, lineHeight: '16px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {sub}
      </span>
    </div>
  );
}

function PillBtn({
  active,
  onClick,
  children,
  testId,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={active}
      onClick={onClick}
      style={{
        height: 26,
        padding: '0 10px',
        borderRadius: radius.pill,
        border: `1px solid ${active ? color.link : color.hairline}`,
        background: active ? selectSoft : color.canvas,
        color: active ? selectSoftInk : color.body,
        font: 'inherit',
        fontSize: fontSize.caption,
        fontWeight: active ? 600 : 400,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        transition: 'border-color 140ms ease, background-color 140ms ease',
      }}
    >
      {children}
    </button>
  );
}

export default function CoverageOverview() {
  const { go } = usePage();
  const { actions } = useFilters();
  const cfgVer = useConfigVersion();

  const snapshot = useMemo(() => {
    void cfgVer;
    return buildCoverageSnapshot();
  }, [cfgVer]);

  const [regionFilter, setRegionFilter] = useState<string>('ALL');
  const [industryFilter, setIndustryFilter] = useState<Industry | 'ALL'>('ALL');
  const [query, setQuery] = useState('');
  const [countryView, setCountryView] = useState<'matrix' | 'cards'>('matrix');
  const [platformFlat, setPlatformFlat] = useState(false);
  const [selectedBrandKey, setSelectedBrandKey] = useState<string | null>(null);
  const cardsWrapRef = useRef<HTMLDivElement | null>(null);

  const q = query.trim().toLowerCase();

  // 国家中文名索引（用于右侧产品覆盖国家展示）
  const countryNameMap = useMemo(
    () => new Map(snapshot.countries.map((c) => [c.countryCode, c.countryName])),
    [snapshot.countries],
  );

  // 过滤后的地区与国家列表
  const filteredRegions = useMemo(() => {
    return snapshot.regions
      .filter((r) => regionFilter === 'ALL' || r.regionCode === regionFilter)
      .map((r) => {
        const countries = r.countries.filter((c) => {
          if (industryFilter !== 'ALL' && c.byIndustry[industryFilter].modelCount === 0) return false;
          if (!q) return true;
          if (
            c.countryName.toLowerCase().includes(q) ||
            c.countryCode.toLowerCase().includes(q) ||
            c.regionName.toLowerCase().includes(q)
          ) {
            return true;
          }
          return c.platforms.some((p) => p.name.toLowerCase().includes(q));
        });
        return { ...r, countries };
      })
      .filter((r) => r.countries.length > 0);
  }, [snapshot.regions, regionFilter, industryFilter, q]);

  const filteredCountryCodes = useMemo(
    () => new Set(filteredRegions.flatMap((r) => r.countries.map((c) => c.countryCode))),
    [filteredRegions],
  );

  // 热力格最大值（按当前可见国家计算，色彩层次更均匀）
  const maxCellCount = useMemo(() => {
    let mx = 0;
    for (const r of filteredRegions) {
      for (const c of r.countries) {
        for (const ind of COVERAGE_INDUSTRIES) {
          if (c.byIndustry[ind].modelCount > mx) mx = c.byIndustry[ind].modelCount;
        }
      }
    }
    return mx;
  }, [filteredRegions]);

  // 过滤后的品牌与型号（受地区 / 产业 / 搜索词联动）
  const filteredBrands = useMemo<BrandCoverage[]>(() => {
    const out: BrandCoverage[] = [];
    for (const b of snapshot.brands) {
      const brandMatchesQ = !q || b.displayName.toLowerCase().includes(q) || b.brand.toLowerCase().includes(q);
      const models = b.models.filter((m) => {
        if (industryFilter !== 'ALL' && m.industry !== industryFilter) return false;
        if (regionFilter !== 'ALL' && !m.countries.some((cc) => filteredCountryCodes.has(cc))) return false;
        if (q && !brandMatchesQ) {
          const hitModel =
            m.modelName.toLowerCase().includes(q) ||
            m.marketingName.toLowerCase().includes(q) ||
            m.series.toLowerCase().includes(q) ||
            m.romrams.some((rm) => rm.toLowerCase().includes(q));
          const hitCountry = m.countries.some((cc) => filteredCountryCodes.has(cc));
          if (!hitModel && !hitCountry) return false;
        }
        return true;
      });
      if (models.length === 0) continue;
      const byInd: Record<Industry, number> = { phone: 0, tablet: 0, wearable: 0, audio: 0, iot: 0, pc: 0 };
      const ccs = new Set<string>();
      for (const m of models) {
        byInd[m.industry] += 1;
        for (const cc of m.countries) {
          if (regionFilter === 'ALL' || filteredCountryCodes.has(cc)) ccs.add(cc);
        }
      }
      out.push({
        ...b,
        modelCount: models.length,
        countryCount: ccs.size,
        countries: [...ccs].sort(),
        byIndustry: byInd,
        models,
      });
    }
    return out;
  }, [snapshot.brands, industryFilter, regionFilter, filteredCountryCodes, q]);

  const maxBrandModels = useMemo(
    () => Math.max(1, ...filteredBrands.map((b) => b.modelCount)),
    [filteredBrands],
  );

  const activeBrand = useMemo(() => {
    if (!filteredBrands.length) return null;
    if (selectedBrandKey) {
      const hit = filteredBrands.find((b) => b.brand === selectedBrandKey);
      if (hit) return hit;
    }
    return filteredBrands[0];
  }, [filteredBrands, selectedBrandKey]);

  // 选中品牌的型号按产业分组
  const activeBrandByIndustry = useMemo(() => {
    if (!activeBrand) return [];
    return COVERAGE_INDUSTRIES.map((ind) => ({
      industry: ind,
      label: INDUSTRY_LABELS[ind],
      models: activeBrand.models.filter((m) => m.industry === ind),
    })).filter((g) => g.models.length > 0);
  }, [activeBrand]);

  const jumpToDashboard = (countryCode: string, industry?: Industry): void => {
    const patch: { countryCode: string; industry?: Industry } = { countryCode };
    if (industry) patch.industry = industry;
    actions.set(patch);
    go('dashboard');
  };

  const shownCountriesCount = filteredRegions.reduce((n, r) => n + r.countries.length, 0);
  const shownPlatformsCount = filteredRegions.reduce(
    (n, r) => n + r.countries.reduce((m, c) => m + c.platforms.length, 0),
    0,
  );
  useFlipLayout(cardsWrapRef, [countryView, regionFilter, industryFilter, q]);

  const renderCountryRow = (c: CountryCoverage) => (
    <tr
      key={c.countryCode}
      data-testid={`coverage-country-row-${c.countryCode}`}
      style={{ borderBottom: `1px solid ${color.hairline}` }}
    >
      <td style={{ padding: '8px 12px', whiteSpace: 'nowrap', verticalAlign: 'middle' }}>
        <button
          type="button"
          onClick={() => jumpToDashboard(c.countryCode, industryFilter === 'ALL' ? undefined : industryFilter)}
          title={`查看 ${c.countryName} 价格走势`}
          style={{
            padding: 0,
            border: 'none',
            background: 'transparent',
            font: 'inherit',
            fontSize: 13,
            fontWeight: 600,
            color: color.ink,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <span>{c.countryName}</span>
          <span style={{ fontSize: 11, fontWeight: 400, color: color.mute }}>{c.currency}</span>
        </button>
      </td>
      <td style={{ padding: '6px 10px', verticalAlign: 'middle' }}>
        <StackedPlatformPills
          testId={`coverage-platforms-${c.countryCode}`}
          flat={platformFlat}
          items={c.platforms.map((pf) => ({
            name: pf.name,
            isDefault: pf.isDefault,
            modelCount: pf.modelCount,
            tooltip: `${pf.name}${pf.isDefault ? '（默认主力平台）' : ''} · ${pf.modelCount} 款型号 · ${fmtInt(pf.rowCount)} 条价格${pf.latestWeek ? ` · 最新 ${pf.latestWeek}` : ''}`,
          }))}
        />
      </td>
      {COVERAGE_INDUSTRIES.map((ind) => {
        const cell = c.byIndustry[ind];
        const st = heatStyle(cell.modelCount, maxCellCount);
        const dim = industryFilter !== 'ALL' && industryFilter !== ind;
        return (
          <td key={ind} style={{ padding: '5px 4px', textAlign: 'center', verticalAlign: 'middle', width: 64, opacity: dim ? 0.35 : 1 }}>
            {cell.modelCount > 0 ? (
              <Tooltip
                title={`${c.countryName} · ${INDUSTRY_LABELS[ind]}：${cell.modelCount} 型号（我司 ${cell.ownModelCount} / 竞品 ${cell.modelCount - cell.ownModelCount}）· ${cell.skuCount} 规格 · 点击进入走势`}
              >
                <button
                  type="button"
                  onClick={() => jumpToDashboard(c.countryCode, ind)}
                  className="tnum"
                  style={{
                    width: 48,
                    height: 24,
                    border: 'none',
                    borderRadius: radius.control,
                    background: st.bg,
                    color: st.fg,
                    fontSize: 12,
                    fontWeight: st.fw,
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                  }}
                >
                  {cell.modelCount}
                </button>
              </Tooltip>
            ) : (
              <span className="tnum" style={{ fontSize: 12, color: color.hairlineStrong }}>—</span>
            )}
          </td>
        );
      })}
      <td className="tnum" style={{ padding: '6px 10px', textAlign: 'right', fontSize: 12, fontWeight: 600, color: color.ink, whiteSpace: 'nowrap' }}>
        {fmtInt(c.totalModels)}
      </td>
      <td className="tnum" style={{ padding: '6px 10px', textAlign: 'right', fontSize: 12, color: c.promoCount > 0 ? color.body : color.hairlineStrong, whiteSpace: 'nowrap' }}>
        {c.promoCount > 0 ? c.promoCount : '—'}
      </td>
      <td className="tnum" style={{ padding: '6px 12px', textAlign: 'right', fontSize: 12, color: color.mute, whiteSpace: 'nowrap' }}>
        {c.latestWeek ?? '—'}
      </td>
    </tr>
  );

  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: color.canvasSoft, overflow: 'hidden' }}>
      <PageHeader />
      <div
        data-lpl-scroll
        data-testid="coverage-overview-page"
        style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: `${space.base}px ${space.lg}px ${space.xl}px` }}
      >
        <div style={{ maxWidth: 1440, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: space.md }}>
          {/* 1. 顶部 KPI 总览条（5 枚） */}
          <section
            aria-label="覆盖规模总览"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: space.md,
            }}
          >
            <KpiCard
              testId="kpi-countries"
              label="覆盖国家"
              value={fmtInt(snapshot.kpi.countryCount)}
              unit="国"
              sub={`横跨 ${snapshot.kpi.regionCount} 个地区部`}
            />
            <KpiCard
              testId="kpi-platforms"
              label="监控平台"
              value={fmtInt(snapshot.kpi.channelCount)}
              unit="国别渠道"
              sub={`覆盖 ${snapshot.kpi.uniquePlatformCount} 个独立电商平台`}
            />
            <KpiCard
              testId="kpi-industries"
              label="覆盖产业与大促"
              value={fmtInt(snapshot.kpi.industryCount)}
              unit="大产业"
              sub={`${fmtInt(snapshot.kpi.promoCount)} 条大促档期（${snapshot.kpi.promoCountryCount}/${snapshot.kpi.countryCount} 国）`}
            />
            <KpiCard
              testId="kpi-brands"
              label="覆盖品牌"
              value={fmtInt(snapshot.kpi.brandCount)}
              unit="个"
              sub={`华为 + ${Math.max(0, snapshot.kpi.brandCount - snapshot.kpi.ownBrandCount)} 个竞品品牌`}
            />
            <KpiCard
              testId="kpi-products"
              label="监控产品与数据"
              value={fmtInt(snapshot.kpi.modelCount)}
              unit="型号"
              sub={`${fmtInt(snapshot.kpi.skuCount)} 规格 · ${fmtInt(snapshot.kpi.factRowCount)} 条 · ${snapshot.kpi.weekCount} 周`}
            />
          </section>

          {/* 2. 轻量联动筛选条 */}
          <section
            style={{
              background: color.canvas,
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.card,
              boxShadow: shadow.l1,
              padding: '10px 14px',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                <span style={{ fontSize: 12, color: color.mute, marginRight: 2 }}>地区</span>
                <PillBtn active={regionFilter === 'ALL'} onClick={() => setRegionFilter('ALL')} testId="filter-region-ALL">
                  全部 {snapshot.kpi.countryCount}
                </PillBtn>
                {snapshot.regions.map((r) => (
                  <PillBtn
                    key={r.regionCode}
                    active={regionFilter === r.regionCode}
                    onClick={() => setRegionFilter(r.regionCode)}
                    testId={`filter-region-${r.regionCode}`}
                  >
                    {r.regionName} <span className="tnum" style={{ opacity: 0.72 }}>{r.countries.length}</span>
                  </PillBtn>
                ))}
              </div>
              <span style={{ width: 1, height: 16, background: color.hairline }} aria-hidden />
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                <span style={{ fontSize: 12, color: color.mute, marginRight: 2 }}>产业</span>
                <PillBtn active={industryFilter === 'ALL'} onClick={() => setIndustryFilter('ALL')} testId="filter-ind-ALL">
                  全部
                </PillBtn>
                {snapshot.industries.map((ind) => (
                  <PillBtn
                    key={ind.industry}
                    active={industryFilter === ind.industry}
                    onClick={() => setIndustryFilter(ind.industry)}
                    testId={`filter-ind-${ind.industry}`}
                  >
                    {ind.label} <span className="tnum" style={{ opacity: 0.72 }}>{ind.modelCount}</span>
                  </PillBtn>
                ))}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Input
                size="small"
                allowClear
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                prefix={<SearchOutlined style={{ color: color.mute }} />}
                placeholder="搜国家 / 平台 / 品牌 / 型号"
                aria-label="搜索覆盖范围"
                style={{ width: 210 }}
              />
              <Segmented
                size="small"
                value={countryView}
                onChange={(v) => setCountryView(v as 'matrix' | 'cards')}
                options={[
                  { value: 'matrix', label: '全景矩阵' },
                  { value: 'cards', label: '地区卡片' },
                ]}
              />
            </div>
          </section>

          {/* 3. 全球国家 × 平台 × 产业覆盖全景 */}
          <section
            style={{
              background: color.canvas,
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.card,
              boxShadow: shadow.l1,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                padding: '12px 16px',
                borderBottom: `1px solid ${color.hairline}`,
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: color.ink }}>国家与电商平台覆盖</h2>
                <span className="tnum" style={{ fontSize: 12, color: color.mute }}>
                  {shownCountriesCount} 国 · {shownPlatformsCount} 渠道（蓝色标签 = 默认主力平台，悬停多平台行展开，点击国家或产业格直达走势）
                </span>
              </div>
              {countryView === 'matrix' && (
                <button
                  type="button"
                  data-testid="coverage-platform-stack-toggle"
                  onClick={() => setPlatformFlat((v) => !v)}
                  style={{
                    height: 24,
                    padding: '0 9px',
                    borderRadius: radius.pill,
                    border: `1px solid ${color.hairline}`,
                    background: color.canvasSoft,
                    color: color.body,
                    font: 'inherit',
                    fontSize: 11,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {platformFlat ? '收拢多平台标签' : '全部展开平台'}
                </button>
              )}
            </div>

            {filteredRegions.length === 0 ? (
              <div style={{ padding: 32, textAlign: 'center', fontSize: 12, color: color.mute }}>当前筛选条件下没有匹配的国家或平台</div>
            ) : countryView === 'matrix' ? (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'auto' }}>
                  <thead>
                    <tr style={{ background: color.canvasSoft, borderBottom: `1px solid ${color.hairline}` }}>
                      <th style={{ padding: '8px 12px', textAlign: 'left', fontSize: 12, fontWeight: 500, color: color.mute, width: 132 }}>国家</th>
                      <th style={{ padding: '8px 10px', textAlign: 'left', fontSize: 12, fontWeight: 500, color: color.mute }}>监控电商平台（数字 = 型号数）</th>
                      {COVERAGE_INDUSTRIES.map((ind) => (
                        <th key={ind} style={{ padding: '8px 4px', textAlign: 'center', fontSize: 12, fontWeight: 500, color: color.mute, width: 64 }}>
                          {INDUSTRY_LABELS[ind]}
                        </th>
                      ))}
                      <th style={{ padding: '8px 10px', textAlign: 'right', fontSize: 12, fontWeight: 500, color: color.mute, width: 68 }}>型号</th>
                      <th style={{ padding: '8px 10px', textAlign: 'right', fontSize: 12, fontWeight: 500, color: color.mute, width: 56 }}>大促</th>
                      <th style={{ padding: '8px 12px', textAlign: 'right', fontSize: 12, fontWeight: 500, color: color.mute, width: 78 }}>最新周</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRegions.map((rg) => (
                      <RegionMatrixRows key={rg.regionCode} region={rg} renderCountryRow={renderCountryRow} />
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div ref={cardsWrapRef} style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 16 }}>
                {filteredRegions.map((rg) => (
                  <div key={rg.regionCode}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: color.ink }}>{rg.regionName}</span>
                      <span className="tnum" style={{ fontSize: 11, color: color.mute }}>{rg.countries.length} 国</span>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 }}>
                      {rg.countries.map((c) => (
                        <div
                          key={c.countryCode}
                          data-flip-key={c.countryCode}
                          onClick={() => jumpToDashboard(c.countryCode, industryFilter === 'ALL' ? undefined : industryFilter)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') jumpToDashboard(c.countryCode, industryFilter === 'ALL' ? undefined : industryFilter); }}
                          style={{
                            border: `1px solid ${color.hairline}`,
                            borderRadius: radius.card,
                            padding: '10px 12px',
                            background: color.canvas,
                            cursor: 'pointer',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                            <span style={{ fontSize: 13, fontWeight: 600, color: color.ink }}>
                              {c.countryName} <span style={{ fontSize: 11, fontWeight: 400, color: color.mute }}>{c.currency}</span>
                            </span>
                            <span className="tnum" style={{ fontSize: 11, color: color.mute }}>
                              {c.totalModels} 型号 · {c.latestWeek ?? '—'}
                            </span>
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {c.platforms.map((pf) => (
                              <span
                                key={pf.name}
                                style={{
                                  padding: '1px 6px',
                                  borderRadius: radius.pill,
                                  fontSize: 11,
                                  border: `1px solid ${pf.isDefault ? '#93c5fd' : color.hairline}`,
                                  background: pf.isDefault ? selectSoft : color.canvasSoft,
                                  color: pf.isDefault ? selectSoftInk : color.body,
                                  fontWeight: pf.isDefault ? 600 : 400,
                                }}
                              >
                                {pf.name}
                              </span>
                            ))}
                          </div>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 11, color: color.mute }}>
                            {COVERAGE_INDUSTRIES.filter((ind) => c.byIndustry[ind].modelCount > 0).map((ind) => (
                              <span key={ind} className="tnum">
                                {INDUSTRY_LABELS[ind]} <b style={{ fontWeight: 600, color: color.ink }}>{c.byIndustry[ind].modelCount}</b>
                              </span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 4. 覆盖品牌 & 产品生态全景（弹性双栏分屏，中缝把手自由拖拽） */}
          <section aria-label="覆盖品牌与产品目录">
            <ElasticSplitPane
              initialRatio={0.42}
              minRatio={0.28}
              maxRatio={0.6}
              storageKey="LPL3.coverage.brandSplit"
              ariaLabel="拖拽调整品牌榜单与产品目录宽度"
              left={
            <div
              data-testid="coverage-brand-list"
              style={{
                background: color.canvas,
                border: `1px solid ${color.hairline}`,
                borderRadius: radius.card,
                boxShadow: shadow.l1,
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  padding: '12px 16px',
                  borderBottom: `1px solid ${color.hairline}`,
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                  <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: color.ink }}>覆盖品牌格局</h2>
                  <span className="tnum" style={{ fontSize: 12, color: color.mute }}>{filteredBrands.length} 个品牌</span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 11, color: color.mute }}>
                  {COVERAGE_INDUSTRIES.map((ind) => (
                    <span key={ind} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      <i style={{ width: 7, height: 7, borderRadius: 2, background: INDUSTRY_COLORS[ind], display: 'inline-block' }} />
                      {INDUSTRY_LABELS[ind]}
                    </span>
                  ))}
                </div>
              </div>
              <div style={{ maxHeight: 540, overflowY: 'auto' }}>
                {filteredBrands.length === 0 ? (
                  <div style={{ padding: 28, textAlign: 'center', fontSize: 12, color: color.mute }}>暂无匹配品牌</div>
                ) : (
                  filteredBrands.map((b) => {
                    const selected = activeBrand?.brand === b.brand;
                    const widthPct = Math.max(4, Math.round((b.modelCount / maxBrandModels) * 100));
                    return (
                      <button
                        key={b.brand}
                        type="button"
                        data-testid={`coverage-brand-item-${b.brand}`}
                        aria-pressed={selected}
                        onClick={() => setSelectedBrandKey(b.brand)}
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          padding: '9px 14px',
                          border: 'none',
                          borderBottom: `1px solid ${color.hairline}`,
                          background: selected ? selectSoft : color.canvas,
                          cursor: 'pointer',
                          display: 'grid',
                          gridTemplateColumns: '128px 1fr 86px',
                          alignItems: 'center',
                          gap: 10,
                          font: 'inherit',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <BrandDot brand={b.brand} size={8} />
                          <span
                            style={{
                              fontSize: 12,
                              fontWeight: b.isOwn || selected ? 600 : 500,
                              color: selected ? selectSoftInk : color.ink,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {b.displayName}
                          </span>
                          {b.isOwn && (
                            <span style={{ fontSize: 10, padding: '0 4px', borderRadius: 4, background: '#fee2e2', color: '#b91c1c', flexShrink: 0 }}>
                              我司
                            </span>
                          )}
                        </span>
                        {/* 6 产业堆叠比例条 */}
                        <div style={{ height: 8, background: color.canvasSoft2, borderRadius: radius.pill, overflow: 'hidden' }}>
                          <div style={{ width: `${widthPct}%`, height: '100%', display: 'flex' }}>
                            {COVERAGE_INDUSTRIES.map((ind) => {
                              const n = b.byIndustry[ind];
                              if (n <= 0) return null;
                              const segPct = (n / b.modelCount) * 100;
                              return (
                                <Tooltip key={ind} title={`${b.displayName} · ${INDUSTRY_LABELS[ind]}：${n} 款型号`}>
                                  <span style={{ width: `${segPct}%`, height: '100%', background: INDUSTRY_COLORS[ind], display: 'block' }} />
                                </Tooltip>
                              );
                            })}
                          </div>
                        </div>
                        <span className="tnum" style={{ fontSize: 11, color: selected ? selectSoftInk : color.mute, textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <b style={{ fontWeight: 600, color: selected ? selectSoftInk : color.ink }}>{b.modelCount}</b> 款 · {b.countryCount} 国
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
              }
              right={
            <div
              data-testid="coverage-brand-detail"
              style={{
                background: color.canvas,
                border: `1px solid ${color.hairline}`,
                borderRadius: radius.card,
                boxShadow: shadow.l1,
                overflow: 'hidden',
              }}
            >
              {!activeBrand ? (
                <div style={{ padding: 32, textAlign: 'center', fontSize: 12, color: color.mute }}>点击左侧品牌查看覆盖产品</div>
              ) : (
                <>
                  <div
                    style={{
                      padding: '12px 16px',
                      borderBottom: `1px solid ${color.hairline}`,
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <BrandDot brand={activeBrand.brand} size={10} />
                      <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: color.ink }}>{activeBrand.displayName}</h2>
                      <span className="tnum" style={{ fontSize: 12, color: color.mute }}>
                        {activeBrand.modelCount} 款型号 · {activeBrand.skuCount} 个配置 · 覆盖 {activeBrand.countryCount} 国
                      </span>
                    </div>
                  </div>
                  <div style={{ maxHeight: 540, overflowY: 'auto', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 14 }}>
                    {activeBrandByIndustry.map((grp) => (
                      <div key={grp.industry}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                          <i style={{ width: 8, height: 8, borderRadius: 2, background: INDUSTRY_COLORS[grp.industry], display: 'inline-block' }} />
                          <span style={{ fontSize: 12, fontWeight: 600, color: color.ink }}>{grp.label}</span>
                          <span className="tnum" style={{ fontSize: 11, color: color.mute }}>{grp.models.length} 款</span>
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                          {grp.models.map((m) => {
                            const title = m.marketingName || m.modelName;
                            const firstCc = m.countries[0];
                            const ccNames = m.countries.map((cc) => countryNameMap.get(cc) ?? cc);
                            return (
                              <div
                                key={m.modelId}
                                onClick={() => firstCc && jumpToDashboard(firstCc, m.industry)}
                                role="button"
                                tabIndex={0}
                                onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && firstCc) jumpToDashboard(firstCc, m.industry); }}
                                style={{
                                  border: `1px solid ${color.hairline}`,
                                  borderRadius: radius.control,
                                  padding: '8px 10px',
                                  background: color.canvasSoft,
                                  cursor: firstCc ? 'pointer' : 'default',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 5,
                                }}
                              >
                                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 6 }}>
                                  <span style={{ fontSize: 12, fontWeight: 600, color: color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={title}>
                                    {title}
                                  </span>
                                  <Tooltip title={`覆盖国家：${ccNames.join('、')}`}>
                                    <span className="tnum" style={{ fontSize: 11, color: color.mute, flexShrink: 0 }}>
                                      {m.countries.length} 国
                                    </span>
                                  </Tooltip>
                                </div>
                                {m.romrams.length > 0 && (
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                                    {m.romrams.slice(0, 4).map((rm) => (
                                      <span
                                        key={rm}
                                        className="tnum"
                                        style={{
                                          fontSize: 10,
                                          padding: '0 5px',
                                          lineHeight: '16px',
                                          borderRadius: 4,
                                          background: color.canvas,
                                          border: `1px solid ${color.hairline}`,
                                          color: color.body,
                                        }}
                                      >
                                        {rm}
                                      </span>
                                    ))}
                                    {m.romrams.length > 4 && (
                                      <span className="tnum" style={{ fontSize: 10, color: color.mute }}>+{m.romrams.length - 4}</span>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
              }
            />
          </section>
        </div>
      </div>
    </div>
  );
}

function RegionMatrixRows({
  region,
  renderCountryRow,
}: {
  region: { regionCode: string; regionName: string; countries: CountryCoverage[] };
  renderCountryRow: (c: CountryCoverage) => React.ReactNode;
}) {
  return (
    <>
      <tr style={{ background: color.canvasSoft, borderBottom: `1px solid ${color.hairline}` }}>
        <td colSpan={11} style={{ padding: '5px 12px', fontSize: 11, fontWeight: 600, color: color.mute }}>
          {region.regionName} <span className="tnum" style={{ fontWeight: 400 }}>（{region.countries.length} 国）</span>
        </td>
      </tr>
      {region.countries.map(renderCountryRow)}
    </>
  );
}
