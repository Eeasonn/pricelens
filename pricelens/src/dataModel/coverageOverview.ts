// ============================================================
// 全球覆盖总览纯函数聚合层（2026-12-03 Eason）：
// 完全由当前生效 DataPack 动态聚合（dimRegion / dimChannel / dimProduct /
// dimTime / dimPromo / factPriceWeekly），不含任何针对具体国家/平台/品牌/型号的硬编码，
// 静态版与服务器版同源，新导入国家/平台/品牌后自动刷新。
// ============================================================
import { dimChannel, dimProduct, dimPromo, dimRegion, dimTime, factPriceWeekly } from '../data';
import { INDUSTRY_LABELS } from './scope';
import type { Industry } from './types';
import { brandColorOf } from '../theme/tokens';
import { brandLabelOf } from '../components/BrandMark';

export const COVERAGE_INDUSTRIES: readonly Industry[] = ['phone', 'tablet', 'wearable', 'audio', 'iot', 'pc'];

export interface PlatformCoverage {
  name: string;
  isDefault: boolean;
  modelCount: number;
  skuCount: number;
  rowCount: number;
  latestWeek: string | null;
}

export interface CountryIndustryCell {
  industry: Industry;
  modelCount: number;
  ownModelCount: number;
  skuCount: number;
  rowCount: number;
}

export interface CountryCoverage {
  countryCode: string;
  countryName: string;
  regionCode: string;
  regionName: string;
  currency: string;
  defaultPlatform: string;
  platforms: PlatformCoverage[];
  byIndustry: Record<Industry, CountryIndustryCell>;
  totalModels: number;
  ownModels: number;
  totalSkus: number;
  totalBrands: number;
  totalRows: number;
  latestWeek: string | null;
  promoCount: number;
}

export interface RegionCoverageGroup {
  regionCode: string;
  regionName: string;
  countries: CountryCoverage[];
  platformCount: number;
  totalModels: number;
}

export interface BrandModelSummary {
  modelId: string;
  modelName: string;
  marketingName: string;
  industry: Industry;
  series: string;
  romrams: string[];
  countries: string[];
  latestWeek: string | null;
  rowCount: number;
}

export interface BrandCoverage {
  brand: string;
  displayName: string;
  isOwn: boolean;
  color: string;
  modelCount: number;
  skuCount: number;
  countryCount: number;
  countries: string[];
  rowCount: number;
  byIndustry: Record<Industry, number>;
  models: BrandModelSummary[];
}

export interface IndustryCoverage {
  industry: Industry;
  label: string;
  countryCount: number;
  brandCount: number;
  modelCount: number;
  ownModelCount: number;
  skuCount: number;
  platformCount: number;
  rowCount: number;
}

export interface CoverageSnapshot {
  kpi: {
    countryCount: number;
    regionCount: number;
    channelCount: number;
    uniquePlatformCount: number;
    industryCount: number;
    brandCount: number;
    ownBrandCount: number;
    modelCount: number;
    skuCount: number;
    factRowCount: number;
    weekCount: number;
    firstWeek: string | null;
    lastWeek: string | null;
    promoCount: number;
    promoCountryCount: number;
  };
  regions: RegionCoverageGroup[];
  countries: CountryCoverage[];
  industries: IndustryCoverage[];
  brands: BrandCoverage[];
}

const formatWeek = (weekId: string | null | undefined): string | null => {
  if (!weekId) return null;
  const s = String(weekId).trim();
  if (/^\d{6}$/.test(s)) return `${s.slice(0, 4)}W${s.slice(4)}`;
  return s || null;
};

const emptyIndustryMap = (): Record<Industry, CountryIndustryCell> => ({
  phone: { industry: 'phone', modelCount: 0, ownModelCount: 0, skuCount: 0, rowCount: 0 },
  tablet: { industry: 'tablet', modelCount: 0, ownModelCount: 0, skuCount: 0, rowCount: 0 },
  wearable: { industry: 'wearable', modelCount: 0, ownModelCount: 0, skuCount: 0, rowCount: 0 },
  audio: { industry: 'audio', modelCount: 0, ownModelCount: 0, skuCount: 0, rowCount: 0 },
  iot: { industry: 'iot', modelCount: 0, ownModelCount: 0, skuCount: 0, rowCount: 0 },
  pc: { industry: 'pc', modelCount: 0, ownModelCount: 0, skuCount: 0, rowCount: 0 },
});

const emptyBrandIndMap = (): Record<Industry, number> => ({
  phone: 0,
  tablet: 0,
  wearable: 0,
  audio: 0,
  iot: 0,
  pc: 0,
});

export interface IndustryCountryPlatforms {
  countryCode: string;
  countryName: string;
  regionName: string;
  currency: string;
  defaultPlatform: string;
  modelCount: number;
  platforms: PlatformCoverage[];
}

const ZH_TO_INDUSTRY: Record<string, Industry> = {
  手机: 'phone',
  平板: 'tablet',
  穿戴: 'wearable',
  音频: 'audio',
  IoT: 'iot',
  PC: 'pc',
};

/**
 * 按单个产业（如「手机」）实时聚合每个国家覆盖了多少电商平台、各平台下有多少款产品。
 * 专供「数据管理 → 产品覆盖」顶部国家×平台联动卡片区使用（不含「全部产业」混算）。
 */
export function buildIndustryCountryPlatforms(industryZh: string): IndustryCountryPlatforms[] {
  const ind = ZH_TO_INDUSTRY[industryZh] ?? (COVERAGE_INDUSTRIES.includes(industryZh as Industry) ? (industryZh as Industry) : 'phone');
  const prodBySku = new Map(dimProduct.map((p) => [p.sku_id, p]));
  const chanById = new Map(dimChannel.map((c) => [c.channel_id, c]));

  type PfAcc = { models: Set<string>; skus: Set<string>; rows: number; latestWeek: string | null };
  type CcAcc = { models: Set<string>; platforms: Map<string, PfAcc> };
  const byCc = new Map<string, CcAcc>();

  for (const row of factPriceWeekly) {
    const prod = prodBySku.get(row.sku_id);
    if (!prod || prod.industry !== ind) continue;
    const ch = chanById.get(row.channel_id);
    if (!ch) continue;
    let ca = byCc.get(ch.country_code);
    if (!ca) {
      ca = { models: new Set(), platforms: new Map() };
      byCc.set(ch.country_code, ca);
    }
    ca.models.add(prod.model_id);
    let pa = ca.platforms.get(ch.platform);
    if (!pa) {
      pa = { models: new Set(), skus: new Set(), rows: 0, latestWeek: null };
      ca.platforms.set(ch.platform, pa);
    }
    pa.models.add(prod.model_id);
    pa.skus.add(prod.sku_id);
    pa.rows += 1;
    if (!pa.latestWeek || row.week_id > pa.latestWeek) pa.latestWeek = row.week_id;
  }

  return [...dimRegion]
    .filter((r) => r.enabled)
    .sort((a, b) => a.sort - b.sort)
    .map((reg) => {
      const ca = byCc.get(reg.country_code);
      const platforms: PlatformCoverage[] = ca
        ? [...ca.platforms.entries()]
            .map(([name, pa]) => ({
              name,
              isDefault: name === reg.default_platform,
              modelCount: pa.models.size,
              skuCount: pa.skus.size,
              rowCount: pa.rows,
              latestWeek: formatWeek(pa.latestWeek),
            }))
            .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.modelCount - a.modelCount || a.name.localeCompare(b.name))
        : [];
      return {
        countryCode: reg.country_code,
        countryName: reg.country_name,
        regionName: reg.region_name,
        currency: reg.currency ?? '',
        defaultPlatform: reg.default_platform ?? '',
        modelCount: ca?.models.size ?? 0,
        platforms,
      };
    });
}

export function buildCoverageSnapshot(): CoverageSnapshot {
  const prodBySku = new Map(dimProduct.map((p) => [p.sku_id, p]));
  const chanById = new Map(dimChannel.map((c) => [c.channel_id, c]));
  const regionByCc = new Map(dimRegion.map((r) => [r.country_code, r]));

  // 大促统计（按国家）
  const promoByCc = new Map<string, number>();
  for (const p of dimPromo) {
    if (!p.country_code) continue;
    promoByCc.set(p.country_code, (promoByCc.get(p.country_code) ?? 0) + 1);
  }

  // 逐事实行聚合（单遍扫描，O(N) 毫秒级）
  type CcAcc = {
    models: Set<string>;
    ownModels: Set<string>;
    skus: Set<string>;
    brands: Set<string>;
    rows: number;
    latestWeek: string | null;
    platforms: Map<string, { models: Set<string>; skus: Set<string>; rows: number; latestWeek: string | null }>;
    byInd: Record<Industry, { models: Set<string>; ownModels: Set<string>; skus: Set<string>; rows: number }>;
  };
  const ccAcc = new Map<string, CcAcc>();
  const ensureCc = (cc: string): CcAcc => {
    let a = ccAcc.get(cc);
    if (!a) {
      a = {
        models: new Set(),
        ownModels: new Set(),
        skus: new Set(),
        brands: new Set(),
        rows: 0,
        latestWeek: null,
        platforms: new Map(),
        byInd: {
          phone: { models: new Set(), ownModels: new Set(), skus: new Set(), rows: 0 },
          tablet: { models: new Set(), ownModels: new Set(), skus: new Set(), rows: 0 },
          wearable: { models: new Set(), ownModels: new Set(), skus: new Set(), rows: 0 },
          audio: { models: new Set(), ownModels: new Set(), skus: new Set(), rows: 0 },
          iot: { models: new Set(), ownModels: new Set(), skus: new Set(), rows: 0 },
          pc: { models: new Set(), ownModels: new Set(), skus: new Set(), rows: 0 },
        },
      };
      ccAcc.set(cc, a);
    }
    return a;
  };

  type ModelAcc = {
    modelId: string;
    modelName: string;
    marketingName: string;
    brand: string;
    isOwn: boolean;
    industry: Industry;
    series: string;
    romrams: Set<string>;
    skus: Set<string>;
    countries: Set<string>;
    latestWeek: string | null;
    rows: number;
  };
  const modelAcc = new Map<string, ModelAcc>();

  type IndAcc = {
    countries: Set<string>;
    brands: Set<string>;
    models: Set<string>;
    ownModels: Set<string>;
    skus: Set<string>;
    platforms: Set<string>;
    rows: number;
  };
  const indAcc = new Map<Industry, IndAcc>(
    COVERAGE_INDUSTRIES.map((ind) => [
      ind,
      { countries: new Set(), brands: new Set(), models: new Set(), ownModels: new Set(), skus: new Set(), platforms: new Set(), rows: 0 },
    ]),
  );

  // 先把维表全部启用国家与渠道登记进累加器（即使某些平台/国家暂时 0 行也不丢）
  for (const r of dimRegion) {
    if (r.enabled) ensureCc(r.country_code);
  }
  for (const ch of dimChannel) {
    if (!regionByCc.has(ch.country_code)) continue;
    const acc = ensureCc(ch.country_code);
    if (!acc.platforms.has(ch.platform)) {
      acc.platforms.set(ch.platform, { models: new Set(), skus: new Set(), rows: 0, latestWeek: null });
    }
  }

  for (const row of factPriceWeekly) {
    const prod = prodBySku.get(row.sku_id);
    const ch = chanById.get(row.channel_id);
    if (!prod || !ch) continue;
    const cc = ch.country_code;
    const pf = ch.platform;
    const ind = prod.industry;
    const wk = row.week_id;

    const ca = ensureCc(cc);
    ca.rows += 1;
    ca.models.add(prod.model_id);
    if (prod.is_own) ca.ownModels.add(prod.model_id);
    ca.skus.add(prod.sku_id);
    ca.brands.add(prod.brand);
    if (!ca.latestWeek || wk > ca.latestWeek) ca.latestWeek = wk;

    let pa = ca.platforms.get(pf);
    if (!pa) {
      pa = { models: new Set(), skus: new Set(), rows: 0, latestWeek: null };
      ca.platforms.set(pf, pa);
    }
    pa.rows += 1;
    pa.models.add(prod.model_id);
    pa.skus.add(prod.sku_id);
    if (!pa.latestWeek || wk > pa.latestWeek) pa.latestWeek = wk;

    const ci = ca.byInd[ind];
    if (ci) {
      ci.rows += 1;
      ci.models.add(prod.model_id);
      if (prod.is_own) ci.ownModels.add(prod.model_id);
      ci.skus.add(prod.sku_id);
    }

    const ia = indAcc.get(ind);
    if (ia) {
      ia.rows += 1;
      ia.countries.add(cc);
      ia.brands.add(prod.brand);
      ia.models.add(prod.model_id);
      if (prod.is_own) ia.ownModels.add(prod.model_id);
      ia.skus.add(prod.sku_id);
      ia.platforms.add(`${cc}:${pf}`);
    }

    let ma = modelAcc.get(prod.model_id);
    if (!ma) {
      ma = {
        modelId: prod.model_id,
        modelName: prod.model_name,
        marketingName: prod.marketing_name ?? '',
        brand: prod.brand,
        isOwn: prod.is_own,
        industry: ind,
        series: prod.series ?? '',
        romrams: new Set(),
        skus: new Set(),
        countries: new Set(),
        latestWeek: null,
        rows: 0,
      };
      modelAcc.set(prod.model_id, ma);
    }
    ma.rows += 1;
    ma.skus.add(prod.sku_id);
    if (prod.romram && prod.romram !== '—') ma.romrams.add(prod.romram);
    ma.countries.add(cc);
    if (!ma.latestWeek || wk > ma.latestWeek) ma.latestWeek = wk;
  }

  // 组装国家列表（沿用 dimRegion.sort 顺序）
  const enabledRegions = [...dimRegion].filter((r) => r.enabled).sort((a, b) => a.sort - b.sort);
  const countries: CountryCoverage[] = [];
  const uniquePlatformNames = new Set<string>();
  const regionMap = new Map<string, RegionCoverageGroup>();

  for (const reg of enabledRegions) {
    const acc = ensureCc(reg.country_code);
    const platforms: PlatformCoverage[] = [...acc.platforms.entries()]
      .map(([name, pa]) => {
        uniquePlatformNames.add(name);
        return {
          name,
          isDefault: name === reg.default_platform,
          modelCount: pa.models.size,
          skuCount: pa.skus.size,
          rowCount: pa.rows,
          latestWeek: formatWeek(pa.latestWeek),
        };
      })
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.modelCount - a.modelCount || a.name.localeCompare(b.name));

    const byIndustry = emptyIndustryMap();
    for (const ind of COVERAGE_INDUSTRIES) {
      const ci = acc.byInd[ind];
      byIndustry[ind] = {
        industry: ind,
        modelCount: ci.models.size,
        ownModelCount: ci.ownModels.size,
        skuCount: ci.skus.size,
        rowCount: ci.rows,
      };
    }

    const item: CountryCoverage = {
      countryCode: reg.country_code,
      countryName: reg.country_name,
      regionCode: reg.region_code,
      regionName: reg.region_name,
      currency: reg.currency ?? '',
      defaultPlatform: reg.default_platform ?? '',
      platforms,
      byIndustry,
      totalModels: acc.models.size,
      ownModels: acc.ownModels.size,
      totalSkus: acc.skus.size,
      totalBrands: acc.brands.size,
      totalRows: acc.rows,
      latestWeek: formatWeek(acc.latestWeek),
      promoCount: promoByCc.get(reg.country_code) ?? 0,
    };
    countries.push(item);

    let rg = regionMap.get(reg.region_code);
    if (!rg) {
      rg = { regionCode: reg.region_code, regionName: reg.region_name, countries: [], platformCount: 0, totalModels: 0 };
      regionMap.set(reg.region_code, rg);
    }
    rg.countries.push(item);
    rg.platformCount += platforms.length;
    rg.totalModels += item.totalModels;
  }

  // 组装品牌列表（我司置顶，其余按型号数降序）
  const brandMap = new Map<string, {
    isOwn: boolean;
    models: BrandModelSummary[];
    skus: Set<string>;
    countries: Set<string>;
    rows: number;
    byInd: Record<Industry, number>;
  }>();

  for (const ma of modelAcc.values()) {
    let ba = brandMap.get(ma.brand);
    if (!ba) {
      ba = { isOwn: ma.isOwn, models: [], skus: new Set(), countries: new Set(), rows: 0, byInd: emptyBrandIndMap() };
      brandMap.set(ma.brand, ba);
    }
    if (ma.isOwn) ba.isOwn = true;
    for (const sku of ma.skus) ba.skus.add(sku);
    for (const cc of ma.countries) ba.countries.add(cc);
    ba.rows += ma.rows;
    ba.byInd[ma.industry] += 1;
    ba.models.push({
      modelId: ma.modelId,
      modelName: ma.modelName,
      marketingName: ma.marketingName,
      industry: ma.industry,
      series: ma.series,
      romrams: [...ma.romrams].sort(),
      countries: [...ma.countries].sort(),
      latestWeek: formatWeek(ma.latestWeek),
      rowCount: ma.rows,
    });
  }

  const brands: BrandCoverage[] = [...brandMap.entries()]
    .map(([brand, ba]) => ({
      brand,
      displayName: brandLabelOf(brand),
      isOwn: ba.isOwn,
      color: brandColorOf(brand),
      modelCount: ba.models.length,
      skuCount: ba.skus.size,
      countryCount: ba.countries.size,
      countries: [...ba.countries].sort(),
      rowCount: ba.rows,
      byIndustry: ba.byInd,
      models: ba.models.sort((a, b) => b.countries.length - a.countries.length || b.rowCount - a.rowCount || a.modelName.localeCompare(b.modelName)),
    }))
    .sort((a, b) => Number(b.isOwn) - Number(a.isOwn) || b.modelCount - a.modelCount || b.countryCount - a.countryCount || a.displayName.localeCompare(b.displayName));

  const industries: IndustryCoverage[] = COVERAGE_INDUSTRIES.map((ind) => {
    const ia = indAcc.get(ind)!;
    return {
      industry: ind,
      label: INDUSTRY_LABELS[ind],
      countryCount: ia.countries.size,
      brandCount: ia.brands.size,
      modelCount: ia.models.size,
      ownModelCount: ia.ownModels.size,
      skuCount: ia.skus.size,
      platformCount: ia.platforms.size,
      rowCount: ia.rows,
    };
  });

  const activeIndustries = industries.filter((i) => i.modelCount > 0).length;
  const firstWeek = dimTime.length ? formatWeek(dimTime[0].week_id) : null;
  const lastWeek = dimTime.length ? formatWeek(dimTime[dimTime.length - 1].week_id) : null;
  const promoCountryCount = [...promoByCc.keys()].filter((cc) => regionByCc.has(cc)).length;

  return {
    kpi: {
      countryCount: countries.length,
      regionCount: regionMap.size,
      channelCount: countries.reduce((n, c) => n + c.platforms.length, 0),
      uniquePlatformCount: uniquePlatformNames.size,
      industryCount: activeIndustries,
      brandCount: brands.length,
      ownBrandCount: brands.filter((b) => b.isOwn).length,
      modelCount: modelAcc.size,
      skuCount: dimProduct.length,
      factRowCount: factPriceWeekly.length,
      weekCount: dimTime.length,
      firstWeek,
      lastWeek,
      promoCount: dimPromo.length,
      promoCountryCount,
    },
    regions: [...regionMap.values()],
    countries,
    industries,
    brands,
  };
}
