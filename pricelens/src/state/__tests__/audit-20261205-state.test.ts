// @vitest-environment jsdom
// 2026-12-05 全系统审计回归（Track B & Track C）：URL 同配多色定位、存储结构守卫、分桶连续性、阶梯 bounds、除零防护
import { createElement } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { dimProduct, dimRegion, dimTier, dimTime } from '../../data';
import { buildSeries, tierBandsOf } from '../../dataModel/aggregate';
import { enumerateBuckets } from '../../chart/PriceTrend/helpers';
import { displayLocalValue } from '../../dataModel/currency';
import { defaultFilters, FiltersProvider, useFilters } from '../FiltersContext';
import { LPL } from '../lplKeys';
import { productSelectionOfSeriesKey } from '../urlSync';
import usePageViewState, { isStringPair, VIEW_STATE_PREFIX } from '../usePageViewState';
import { readCombos } from '../../components/ProductPicker/combos';

if (typeof window.localStorage !== 'object') {
  const map = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, String(value));
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
      clear: () => {
        map.clear();
      },
      key: (index: number) => [...map.keys()][index] ?? null,
      get length() {
        return map.size;
      },
    },
  });
}

afterEach(() => {
  cleanup();
  act(() => {});
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('AUD-B1: URL seriesKey 解析同配多色行按目标国匹配', () => {
  it('同一 (model_id, romram) 首行颜色未覆盖目标国时，选包含目标国的那一条 SKU', () => {
    // 2026-12-10 扁平化后正式维表无同配多色行，注入受控跨国多色行验证解析回退契约并在用例结束还原
    const base = dimProduct.find((p) => p.industry === 'phone' && p.countries.includes('RU'))!;
    const modelId = 'syn-aud-b1-model';
    const romram = '12+256GB';
    const rowRu = { ...base, sku_id: `${modelId}__12-256gb__a`, model_id: modelId, romram, color: 'A', countries: ['RU'] };
    const rowFr = { ...base, sku_id: `${modelId}__12-256gb__b`, model_id: modelId, romram, color: 'B', countries: ['FR'] };
    dimProduct.push(rowRu, rowFr);
    try {
      const sel = productSelectionOfSeriesKey(`${modelId}__${romram}`, 'FR');
      expect(sel).not.toBeNull();
      expect(sel!.romram).toBe(romram);
      if (sel!.skuIds.length > 0) {
        expect(sel!.skuIds[0]).toBe(rowFr.sku_id);
      }
    } finally {
      dimProduct.splice(dimProduct.length - 2, 2);
    }
  });
});

describe('AUD-B2: localStorage / sessionStorage 坏形状兜底', () => {
  it('FiltersContext 对非法 platform.types 回落默认，不崩溃', () => {
    const base = defaultFilters;
    const corrupted = {
      ...base,
      mains: [
        {
          id: 'g1',
          main: {
            modelId: base.mains[0]?.main?.modelId ?? 'm1',
            romram: base.mains[0]?.main?.romram ?? '8+256GB',
            skuIds: base.mains[0]?.main?.skuIds ?? [],
            platform: { platforms: ['Amazon'], shopIds: [], seller: null, types: ['BAD_TYPE'] },
          },
          compares: [],
        },
      ],
    };
    window.localStorage.setItem(LPL.filters, JSON.stringify({ v: 12, filters: corrupted }));
    let rendered = '';
    function Probe() {
      const { state } = useFilters();
      rendered = `${state.countryCode}:${state.mains.length}:${JSON.stringify(state.mains[0]?.main?.platform?.types ?? [])}`;
      return createElement('span', null, rendered);
    }
    render(createElement(FiltersProvider, null, createElement(Probe)));
    expect(rendered).toMatch(/^[A-Z]{2}:\d+:/);
    expect(rendered).not.toContain('BAD_TYPE');
  });

  it('combos.readCombos 拒绝非字符串数组 excluded 与非法 compareSources', () => {
    window.localStorage.setItem(
      LPL.uiMainCombos,
      JSON.stringify([
        {
          label: 'bad1',
          cards: [
            {
              id: 'c1',
              main: { modelId: 'm1', romram: '8+256GB', skuIds: ['s1'] },
              compares: [],
              excluded: [123],
            },
          ],
        },
        {
          label: 'bad2',
          cards: [
            {
              id: 'c2',
              main: { modelId: 'm1', romram: '8+256GB', skuIds: ['s1'] },
              compares: [],
              compareSources: { k1: 'invalid_source' },
            },
          ],
        },
      ]),
    );
    expect(readCombos()).toEqual([]);
  });

  it('usePageViewState 搭配 isStringPair 拒绝 {} 或非字符串二元组', () => {
    window.sessionStorage.setItem(`${VIEW_STATE_PREFIX}win`, JSON.stringify({}));
    let value: [string, string] | null | undefined;
    function Probe() {
      const [v] = usePageViewState<[string, string] | null>('win', () => null, (x): x is [string, string] | null => x === null || isStringPair(x));
      value = v;
      return null;
    }
    cleanup();
    render(createElement(Probe));
    expect(value).toBeNull();

    window.sessionStorage.setItem(`${VIEW_STATE_PREFIX}win`, JSON.stringify(['2026W40', 48]));
    cleanup();
    render(createElement(Probe));
    expect(value).toBeNull();

    window.sessionStorage.setItem(`${VIEW_STATE_PREFIX}win`, JSON.stringify(['2026W40', '2026W48']));
    cleanup();
    render(createElement(Probe));
    expect(value).toEqual(['2026W40', '2026W48']);
  });
});

describe('AUD-C2 / C3 / C5: 数据桶连续性、bounds 分界与除零防护', () => {
  it('dim_tier 带 bounds 时 tierBandsOf 直接采纳数值分界（非数字/中文标签不塌缩）', () => {
    const origLadders = dimTier.ladders.phone;
    const origBounds = dimTier.bounds;
    try {
      dimTier.ladders.phone = ['入门档', '中端档', '旗舰档'];
      dimTier.bounds = { ...(dimTier.bounds ?? {}), phone: [250, 750] };
      const bands = tierBandsOf('phone');
      expect(bands.map((b) => [b.min, b.max])).toEqual([
        [0, 250],
        [250, 750],
        [750, null],
      ]);
    } finally {
      dimTier.ladders.phone = origLadders;
      dimTier.bounds = origBounds;
    }
  });

  it('月粒度下若 dimTime 存在整月断档，buildSeries 与 enumerateBuckets 仍 1:1 对齐', () => {
    const origTime = [...dimTime];
    try {
      // 删除中间某个月份的行，制造跨月断档
      const distinctMonths = [...new Set(dimTime.map((w) => w.month_id))].sort();
      expect(distinctMonths.length).toBeGreaterThanOrEqual(3);
      const midMonth = distinctMonths[1];
      const filtered = origTime.filter((w) => w.month_id !== midMonth);
      dimTime.splice(0, dimTime.length, ...filtered);

      const cc = dimRegion.find((r) => r.enabled)?.country_code ?? 'RU';
      const sampleProd = dimProduct.find((p) => p.is_own && p.countries.includes(cc))!;
      const lo = distinctMonths[0];
      const hi = distinctMonths[distinctMonths.length - 1];
      const expectedIds = enumerateBuckets('month', lo, hi).map((b) => b.id);
      expect(expectedIds).toContain(midMonth);

      const series = buildSeries({
        scope: { countryCode: cc, industry: sampleProd.industry },
        currency: 'usd',
        granularity: 'month',
        agg: 'avg',
        startBucket: lo,
        endBucket: hi,
        groups: [{ modelId: sampleProd.model_id, romram: sampleProd.romram, skuIds: [sampleProd.sku_id], isOwn: sampleProd.is_own, platform: null }],
      });
      expect(series[0]?.points.map((p) => p.bucketId)).toEqual(expectedIds);
    } finally {
      dimTime.splice(0, dimTime.length, ...origTime);
    }
  });

  it('displayLocalValue 对 perUsd <= 0 或非有限数返回 null，不产生 Infinity', () => {
    expect(displayLocalValue(1000, 'usd', 0)).toBeNull();
    expect(displayLocalValue(1000, 'usd', -3.5)).toBeNull();
    expect(displayLocalValue(1000, 'usd', Number.NaN)).toBeNull();
    expect(displayLocalValue(1000, 'usd', 10)).toBe(100);
  });
});
