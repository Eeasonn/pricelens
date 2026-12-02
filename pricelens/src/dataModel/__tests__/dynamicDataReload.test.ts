// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { gzipSync, strToU8 } from 'fflate';
import { applyDataPack, dimChannel, dimRegion, type PricelensDataPack } from '../../data';
import { mostPricesPlatformOf, TIER_LABELS } from '../aggregate';
import { brandOfModel, modelNameOf, ownBrand } from '../../components/ProductCascader/tree';
import { industriesOfCountry, normalizeDataScope, scopeLabels } from '../scope';
import { currencySymbol } from '../../theme/tokens';

function encodeGzipB64(obj: unknown): string {
  const bytes = gzipSync(strToU8(JSON.stringify(obj)));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

describe('dynamicDataReload (CN + 京东/天猫 + 2026W49)', () => {
  it('immediately refreshes all dims, caches, TIER_LABELS, and scope helpers on applyDataPack', () => {
    // Prime caches with initial dataset before swapping
    ownBrand();
    mostPricesPlatformOf('RU');
    brandOfModel('own-huawei-mate-80-pro');
    modelNameOf('own-huawei-mate-80-pro');

    const factPack = {
      v: 2,
      weeks: ['202649'],
      skus: [
        'own-huawei-mate-80-pro__12-512gb__x',
        'cmp-newchina-alpha-one__16-512gb__x',
      ],
      channels: ['CN:jd1111', 'CN:tm2222'],
      dict: {
        url: ['https://jd.example/1', 'https://tmall.example/1'],
        shot: [''],
        inst: [null],
        promo: [null],
        seller: ['—'],
      },
      cols: {
        w: [0, 0, 0],
        s: [0, 0, 1],
        h: [0, 1, 0],
        rrp: [7499, 7499, 6299],
        p: [6999, 7099, 5999],
        fx: [7.2, 7.2, 7.2],
        dd: [null, null, null],
        da: [-0.066676, -0.05334, -0.047627],
        b: [0, 0, 0],
        tr: [0, 0, 0],
        inst: [0, 0, 0],
        promo: [0, 0, 0],
        url: [0, 1, 0],
        shot: [0, 0, 0],
        seller: [0, 0, 0],
        t: ['2026-12-02', '2026-12-02', '2026-12-02'],
        rid: [1, 2, 3],
      },
    };

    const pack: PricelensDataPack = {
      kind: 'pricelens-data-pack',
      v: 2,
      generatedAt: '2026-12-03T00:00:00Z',
      tablesVersion: 'test-cn-v1',
      dims: {
        region: [
          {
            region_code: '中国区',
            region_name: '中国区',
            country_code: 'CN',
            country_name: '中国',
            enabled: true,
            sort: 1,
            currency: 'CNY',
            core_platforms: ['京东', '天猫'],
            default_platform: '京东',
            default_own_models: { phone: 'own-huawei-mate-80-pro' },
          },
        ],
        product: [
          {
            sku_id: 'own-huawei-mate-80-pro__12-512gb__x',
            model_id: 'own-huawei-mate-80-pro',
            industry: 'phone' as const,
            brand: 'HUAWEI',
            is_own: true,
            series: 'Mate',
            model_name: 'Mate 80 Pro',
            marketing_name: 'HUAWEI Mate 80 Pro',
            romram: '12+512GB',
            color: '—',
            tier_code: '900+',
            tier_by_country: { CN: '900+' },
            ref_price_usd: 1000,
            launch_date: '2026-12-02',
            eol_date: null,
            first_week: '202649',
            last_week: '202649',
            countries: ['CN'],
            cat1: '12+512GB',
            cat2: '',
            cat3: '',
          },
          {
            sku_id: 'cmp-newchina-alpha-one__16-512gb__x',
            model_id: 'cmp-newchina-alpha-one',
            industry: 'phone' as const,
            brand: 'NEWCHINA',
            is_own: false,
            series: 'Alpha',
            model_name: 'Alpha One',
            marketing_name: '',
            romram: '16+512GB',
            color: '—',
            tier_code: '700-900',
            tier_by_country: { CN: '700-900' },
            ref_price_usd: 850,
            launch_date: '2026-12-02',
            eol_date: null,
            first_week: '202649',
            last_week: '202649',
            countries: ['CN'],
            cat1: '16+512GB',
            cat2: '',
            cat3: '',
          },
        ],
        channel: [
          { channel_id: 'CN:jd1111', country_code: 'CN', platform: '京东', display_name: '京东', shops: 1 },
          { channel_id: 'CN:tm2222', country_code: 'CN', platform: '天猫', display_name: '天猫', shops: 1 },
        ],
        time: [
          {
            week_id: '202649',
            week_wed_date: '2026-12-02',
            month_id: '202612',
            quarter_id: '2026Q4',
            week_start_date: '2026-11-30',
          },
        ],
        fx: [{ currency: 'CNY', month_id: '202612', per_usd: 7.2 }],
        promo: [],
        benchmark: [],
        brandOrder: [],
        tier: {
          ladders: { phone: ['<700', '700-900', '900+'], tablet: [], wearable: [], audio: [], iot: [], pc: [] },
          labels: {
            phone: { '<700': '入门 · <$700', '700-900': '$700–$900', '900+': '旗舰 · $900+' },
            tablet: {},
            wearable: {},
            audio: {},
            iot: {},
            pc: {},
          },
        },
      },
      factPackB64: encodeGzipB64(factPack),
      sales: [],
      prevGen: [],
    };

    const res = applyDataPack(pack);
    expect(res.ok).toBe(true);

    expect(dimRegion.map((r) => r.country_code)).toEqual(['CN']);
    expect(dimChannel.map((c) => c.platform)).toEqual(['京东', '天猫']);
    expect(mostPricesPlatformOf('CN')).toBe('京东');
    expect(ownBrand()).toBe('HUAWEI');
    expect(brandOfModel('cmp-newchina-alpha-one')).toBe('NEWCHINA');
    expect(modelNameOf('own-huawei-mate-80-pro')).toBe('HUAWEI Mate 80 Pro');
    expect(TIER_LABELS['900+']).toBe('旗舰 · $900+');
    expect(scopeLabels({ countryCode: 'CN', industry: 'phone' })).toEqual({
      region: '中国区',
      country: '中国',
      industry: '手机',
    });
    expect(industriesOfCountry('CN')).toEqual(['phone']);
    expect(normalizeDataScope({ countryCode: 'RU', industry: 'phone' })).toEqual({
      countryCode: 'CN',
      industry: 'phone',
    });
    expect(currencySymbol('CNY')).toBe('¥');
  });
});
