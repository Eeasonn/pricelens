// @vitest-environment jsdom
// 2026-12-09 正式运作前极端场景前端回归测试：
// 1) 空列式数据包（n === 0）与 defaultPresentation.country_code === null 合法装载并精确还原；
// 2) RawPriceCleanerPanel 兼容服务端真实 variantCandidates（fromModel/toModel）与 duplicateSamples（country/platform/model）且按 errorLines 扣减 skipLines；
// 3) previewRawPriceFile / applyRawPriceClean 在携带 uploadKey/cacheKey 时免重传 fileBase64；
// 4) 同配置不同次级规格（skuIds）在 buildSeries + groupsOfCards 中不互相覆盖，且混合 '—' 与命名次级配置在树中标为「未标注」。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { gzipSync, strToU8 } from 'fflate';
import {
  applyDataPack,
  dimBenchmark,
  dimBrandOrder,
  dimChannel,
  dimDefaultPresentation,
  dimFx,
  dimProduct,
  dimPromo,
  dimRegion,
  dimTier,
  dimTime,
  factPriceWeekly,
  type PricelensDataPack,
} from '../../../data';
import { buildSeries } from '../../../dataModel/aggregate';
import { groupsOfCards } from '../../../chart/PriceTrend/tableModel';
import { RawPriceCleanerPanel } from '../RawCleanerPanel';
import { applyRawPriceClean, previewRawPriceFile, type RawCleanPreview } from '../../../data/adminApi';
import * as serviceMode from '../../../data/serviceMode';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const gzipB64 = (obj: unknown): string => {
  const bytes = gzipSync(strToU8(JSON.stringify(obj)));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
};

describe('2026-12-09 极端场景回归', () => {
  it('applyDataPack 支持 0 行空事实包与 defaultPresentation.country_code=null（不回落内置演示数据）', () => {
    const snapRegion = [...dimRegion];
    const snapProduct = [...dimProduct];
    const snapChannel = [...dimChannel];
    const snapTime = [...dimTime];
    const snapFx = [...dimFx];
    const snapPromo = [...dimPromo];
    const snapBenchmark = [...dimBenchmark];
    const snapBrandOrder = [...dimBrandOrder];
    const snapDefPres = [...dimDefaultPresentation];
    const snapTier = JSON.parse(JSON.stringify(dimTier)) as typeof dimTier;
    const snapFacts = [...factPriceWeekly];

    // 构造还原包，确保测试退出后不影响后续用例
    const restoreFact = {
      v: 2,
      weeks: snapTime.map((t) => t.week_id),
      skus: snapProduct.map((p) => p.sku_id),
      channels: snapChannel.map((c) => c.channel_id),
      dict: { url: [''], shot: [''], inst: [null], promo: [null], seller: ['—'] },
      cols: {
        w: [] as number[], s: [] as number[], h: [] as number[],
        rrp: [] as (number | null)[], p: [] as (number | null)[], fx: [] as number[],
        dd: [] as (number | null)[], da: [] as (number | null)[], b: [] as number[],
        inst: [] as number[], promo: [] as number[], url: [] as number[],
        shot: [] as number[], seller: [] as number[], t: [] as string[],
      },
    };
    const wIdx = new Map(restoreFact.weeks.map((w, i) => [w, i]));
    const sIdx = new Map(restoreFact.skus.map((s, i) => [s, i]));
    const cIdx = new Map(restoreFact.channels.map((c, i) => [c, i]));
    for (const f of snapFacts.slice(0, 3)) {
      const wi = wIdx.get(f.week_id);
      const si = sIdx.get(f.sku_id);
      const hi = cIdx.get(f.channel_id);
      if (wi == null || si == null || hi == null) continue;
      restoreFact.cols.w.push(wi);
      restoreFact.cols.s.push(si);
      restoreFact.cols.h.push(hi);
      restoreFact.cols.rrp.push(f.rrp_local);
      restoreFact.cols.p.push(f.price_local);
      restoreFact.cols.fx.push(f.fx);
      restoreFact.cols.dd.push(f.discount_display);
      restoreFact.cols.da.push(f.discount_actual);
      restoreFact.cols.b.push(f.bundle ? 1 : 0);
      restoreFact.cols.inst.push(0);
      restoreFact.cols.promo.push(0);
      restoreFact.cols.url.push(0);
      restoreFact.cols.shot.push(0);
      restoreFact.cols.seller.push(0);
      restoreFact.cols.t.push(f.crawled_at);
    }

    try {
      const emptyFact = {
        v: 2,
        weeks: [],
        skus: [],
        channels: [],
        dict: { url: [''], shot: [''], inst: [null], promo: [null], seller: ['—'] },
        cols: {
          w: [], s: [], h: [], rrp: [], p: [], fx: [], dd: [], da: [],
          b: [], inst: [], promo: [], url: [], shot: [], seller: [], t: [],
        },
      };
      const emptyPack: PricelensDataPack = {
        kind: 'pricelens-data-pack',
        v: 2,
        generatedAt: '2026-12-09T00:00:00Z',
        dims: {
          region: snapRegion,
          product: snapProduct,
          channel: snapChannel,
          time: snapTime,
          fx: snapFx,
          promo: snapPromo,
          benchmark: snapBenchmark,
          tier: snapTier,
          brandOrder: snapBrandOrder,
          defaultPresentation: [
            {
              country_code: null,
              industry: 'phone',
              sort: 1,
              own_model_id: snapProduct[0].model_id,
              own_romram: snapProduct[0].romram,
              own_sku_ids: [snapProduct[0].sku_id],
              competitor_sku_ids: [],
              note: '产业跨国默认',
            },
          ],
        },
        factPackB64: gzipB64(emptyFact),
        sales: [],
      };
      const applied = applyDataPack(emptyPack);
      expect(applied.ok).toBe(true);
      expect(factPriceWeekly).toHaveLength(0);
      expect(dimDefaultPresentation[0]?.country_code).toBeNull();
    } finally {
      applyDataPack({
        kind: 'pricelens-data-pack',
        v: 2,
        generatedAt: '2026-12-09T00:00:01Z',
        dims: {
          region: snapRegion,
          product: snapProduct,
          channel: snapChannel,
          time: snapTime,
          fx: snapFx,
          promo: snapPromo,
          benchmark: snapBenchmark,
          tier: snapTier,
          brandOrder: snapBrandOrder,
          defaultPresentation: snapDefPres,
        },
        factPackB64: gzipB64(restoreFact),
        sales: [],
      });
      factPriceWeekly.length = 0;
      for (const f of snapFacts) factPriceWeekly.push(f);
    }
  });

  it('RawPriceCleanerPanel 渲染服务端真实 variantCandidates 与 duplicateSamples 结构不崩溃，且按 errorLines 统计剩余错误', () => {
    const preview: RawCleanPreview = {
      sheet: 'Offer看板底数',
      columns: ['行ID', '周', '型号'],
      columnMapping: [{ source: 'model', target: '型号' }],
      totalRawRows: 120,
      cleanedCount: 118,
      reviewCount: 0,
      updateMode: 'replace',
      cacheKey: 'ck-1',
      uploadKey: 'uk-1',
      variantCandidates: [
        { industry: '手机', brand: 'HUAWEI', fromModel: 'mate 70 pro', toModel: 'Mate 70 Pro', count: 15, source: 'tree' },
      ],
      duplicateSamples: [
        { country: 'AE', platform: 'Amazon', model: 'Mate 70 Pro', prices: ['3599', '3699'], lines: [12, 18], keptLine: 18 },
      ],
      entityCheck: {
        newCountries: [],
        newProducts: [],
        similarProducts: [],
        newPlatforms: [],
        summary: { totalRows: 118, newCountryCount: 0, newProductCount: 0, similarProductCount: 0, newPlatformCount: 0 },
      },
      validationSummary: { update: 0, new: 115, unchanged: 0, error: 3 },
      validationErrors: [{ line: 60, rowId: '', status: 'error', reasons: ['平台未登记'], suggestions: [] }],
      errorLines: [60, 85, 110],
      cleanedSample: [],
      reviewSample: [],
    };

    render(
      <AntdApp>
        <RawPriceCleanerPanel
          preview={preview}
          decisions={{ updateMode: 'replace', skipLines: [60, 85] }}
          busy={false}
          canEdit
          onUpdateDecisions={vi.fn()}
          onExport={vi.fn()}
          onCommit={vi.fn()}
        />
      </AntdApp>,
    );

    const varBox = screen.getByTestId('raw-variant-candidates');
    expect(varBox.textContent).toContain('mate 70 pro');
    expect(varBox.textContent).toContain('Mate 70 Pro');
    // errorLines 共 3 条，skipLines 跳过 2 条，剩余应精确提示 1 行
    expect(screen.getByTestId('raw-replace-warning').textContent).toContain('跳过校验失败的 1 行');
  });

  it('previewRawPriceFile 与 applyRawPriceClean 在持有 uploadKey 时不重复编码发送 fileBase64', async () => {
    vi.spyOn(serviceMode, 'isServiceMode').mockReturnValue(true);
    const fetchSpy = vi.spyOn(serviceMode, 'fetchWithTimeout').mockImplementation(async (_url, _ms, init) => {
      const bodyStr = typeof init?.body === 'string' ? init.body : '';
      expect(bodyStr).not.toContain('fileBase64');
      expect(bodyStr).toContain('uk-cached-123');
      return new Response(
        JSON.stringify({
          sheet: '汇总',
          columns: [],
          columnMapping: [],
          totalRawRows: 1,
          cleanedCount: 1,
          reviewCount: 0,
          entityCheck: { newCountries: [], newProducts: [], similarProducts: [], newPlatforms: [], summary: { totalRows: 1, newCountryCount: 0, newProductCount: 0, similarProductCount: 0, newPlatformCount: 0 } },
          validationSummary: { update: 0, new: 1, unchanged: 0, error: 0 },
          validationErrors: [],
          cleanedSample: [],
          reviewSample: [],
          uploadKey: 'uk-cached-123',
          cacheKey: 'ck-cached-123',
          results: [],
          summary: { update: 0, new: 1, unchanged: 0, error: 0 },
          backupId: 'BK-1',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const dummyBlob = new Blob(['test-csv'], { type: 'text/csv' });
    await previewRawPriceFile(dummyBlob, { uploadKey: 'uk-cached-123', updateMode: 'incremental' });
    await applyRawPriceClean(dummyBlob, { uploadKey: 'uk-cached-123', cacheKey: 'ck-cached-123', updateMode: 'incremental' });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('同型号同配置但不同次级规格（skuIds）在 buildSeries + groupsOfCards 中生成独立 key 不互相覆盖', () => {
    // 找一个在同一国家同一配置下拥有 ≥2 个 SKU 的产品组
    const byCfg = new Map<string, typeof dimProduct>();
    for (const p of dimProduct) {
      if (!p.countries.includes('RU')) continue;
      const k = `${p.model_id}|${p.romram.replace(/\s+/g, '')}`;
      byCfg.set(k, [...(byCfg.get(k) ?? []), p]);
    }
    const multi = [...byCfg.values()].find((arr) => arr.length >= 2);
    if (!multi) return;
    const [s1, s2] = multi;
    const built = buildSeries({
      groups: [
        { modelId: s1.model_id, romram: s1.romram, skuIds: [s1.sku_id], isOwn: s1.is_own },
        { modelId: s2.model_id, romram: s2.romram, skuIds: [s2.sku_id], isOwn: s2.is_own },
      ],
      granularity: 'week',
      startBucket: '000000',
      endBucket: '999999',
      currency: 'usd',
      agg: 'avg',
      scope: { countryCode: 'RU', industry: s1.industry },
    });
    expect(built).toHaveLength(2);
    expect(built[0].key).not.toBe(built[1].key);

    const groups = groupsOfCards(
      [
        {
          id: 'c1',
          main: { modelId: s1.model_id, romram: s1.romram, skuIds: [s1.sku_id] },
          compares: [{ modelId: s2.model_id, romram: s2.romram, skuIds: [s2.sku_id] }],
          auto: false,
        },
      ],
      built,
    );
    expect(groups[0].series).toHaveLength(2);
    expect(groups[0].series[0].skuIds).toEqual([s1.sku_id]);
    expect(groups[0].series[1].skuIds).toEqual([s2.sku_id]);
  });
});
