import { describe, expect, it } from 'vitest';
import { buildCoverageSnapshot, COVERAGE_INDUSTRIES } from '../coverageOverview';

describe('buildCoverageSnapshot · 全球覆盖总览聚合', () => {
  it('动态聚合当前全部启用国家 / 平台 / 产业 / 品牌 / 型号，无硬编码', () => {
    const snap = buildCoverageSnapshot();
    expect(snap.kpi.countryCount).toBeGreaterThanOrEqual(25);
    expect(snap.kpi.regionCount).toBeGreaterThanOrEqual(4);
    expect(snap.kpi.channelCount).toBeGreaterThanOrEqual(50);
    expect(snap.kpi.uniquePlatformCount).toBeGreaterThanOrEqual(20);
    expect(snap.kpi.brandCount).toBeGreaterThanOrEqual(20);
    expect(snap.kpi.modelCount).toBeGreaterThanOrEqual(600);
    expect(snap.kpi.factRowCount).toBeGreaterThan(90000);
    expect(snap.kpi.firstWeek).toMatch(/^\d{4}W\d{2}$/);
    expect(snap.kpi.lastWeek).toMatch(/^\d{4}W\d{2}$/);

    // 地区分组之和等于全部国家数
    const totalFromRegions = snap.regions.reduce((s, r) => s + r.countries.length, 0);
    expect(totalFromRegions).toBe(snap.countries.length);

    // 每个国家均有 6 大产业格，且默认平台排首位
    for (const c of snap.countries) {
      for (const ind of COVERAGE_INDUSTRIES) {
        expect(c.byIndustry[ind]).toBeDefined();
      }
      if (c.platforms.length > 0 && c.defaultPlatform) {
        const def = c.platforms.find((p) => p.isDefault);
        if (def) expect(c.platforms[0].name).toBe(def.name);
      }
    }

    // 华为品牌置顶，且每个品牌型号明细完整
    expect(snap.brands[0]?.isOwn).toBe(true);
    expect(snap.brands[0]?.models.length).toBe(snap.brands[0]?.modelCount);
  });
});
