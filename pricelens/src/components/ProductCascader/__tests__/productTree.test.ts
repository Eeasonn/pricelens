// ============================================================
// 统一产品树金测（第一百一十七轮）：品牌序（华为置顶+矩阵列序）、series 首字母排序、
// 型号排序（在售在前、上市新→旧）、配置容量数值排序（TB=1024）、搜索剪枝。
// 第一百二十三轮：+档位筛选（配置级 tier_by_country，同型号不同配置可跨档）
// 与档位选项（该国该产业实际存在的档位，阶梯序高→低）。
// ============================================================
import { describe, expect, it } from 'vitest';
import { dimProduct, factPriceMonthly } from '../../../data';
import { tierOrderOf, tierOf } from '../../../dataModel/aggregate';
import {
  buildProductTree,
  compareRomram,
  defaultConfigOfModel,
  defaultColorSkuIds,
  filterProductTreeByTier,
  modelEntryInfo,
  ownBrand,
  parseCapacity,
  productHasDataInCountry,
  searchProductTree,
  sortModelNodes,
  tiersOfScope,
  type ColorInfo,
  type ModelNode,
} from '../tree';

describe('parseCapacity / compareRomram（配置容量数值排序）', () => {
  it('GB/TB 解析：1TB = 1024、单数字按 ROM、无数字落 [0,0]', () => {
    expect(parseCapacity('12+256 GB')).toEqual([12, 256]);
    expect(parseCapacity('16+1 TB')).toEqual([16, 1024]);
    expect(parseCapacity('256 GB')).toEqual([0, 256]);
    expect(parseCapacity('46mm GPS')).toEqual([0, 0]);
  });

  it('容量升序：ROM 主序、RAM 次序、TB 跨单位可比', () => {
    const list = ['1TB', '12+512 GB', '12+256 GB', '16+512 GB', '16+1 TB', '256 GB'];
    const sorted = [...list].sort(compareRomram);
    expect(sorted).toEqual(['256 GB', '12+256 GB', '12+512 GB', '16+512 GB', '1TB', '16+1 TB']);
  });
});

describe('产品默认配置', () => {
  it('按产品树顺序取首个可用配置，空配置产品不产出生效选择', () => {
    const model = buildProductTree('phone', 'RU')[0].series.flatMap((item) => item.models).find((item) => item.romrams.length > 0)!;
    expect(defaultConfigOfModel(model)).toBe(model.romrams[0]);
    expect(defaultConfigOfModel({ ...model, romrams: [] })).toBeNull();
  });

  it('过滤后的产品仍从自己的配置顺序取默认项', () => {
    const tree = buildProductTree('phone', 'RU');
    const model = tree[0].series.flatMap((item) => item.models)[1];
    const filtered = searchProductTree(tree, model.label)[0].series.flatMap((series) => series.models).find((item) => item.modelId === model.modelId)!;
    expect(defaultConfigOfModel(filtered)).toBe(filtered.romrams[0]);
  });
});

describe('buildProductTree（统一产品树）', () => {
  const tree = buildProductTree('phone', 'RU');

  it('华为品牌置顶，其后按矩阵列序（APPLE、SAMSUNG…）', () => {
    expect(tree[0].key).toBe(ownBrand());
    const brands = tree.slice(1, 3).map((b) => b.key);
    expect(brands).toContain('APPLE');
    expect(brands).toContain('SAMSUNG');
  });

  it('竞品有系列层：三星按产品线成组（Galaxy S 含 S24 FE～S26 全家）、苹果按代际', () => {
    const samsung = tree.find((b) => b.key === 'SAMSUNG')!;
    expect(samsung).toBeTruthy();
    const galaxyS = samsung.series.find((s) => s.title === 'Galaxy S');
    expect(galaxyS).toBeTruthy();
    expect(galaxyS!.models.map((m) => m.label)).toEqual(
      expect.arrayContaining(['S25', 'S25 Ultra', 'S25 FE'].filter((n) => samsung.series.some((s) => s.models.some((m) => m.label === n)))),
    );
    const apple = tree.find((b) => b.key === 'APPLE')!;
    expect(apple.series.some((s) => s.title === 'iPhone 16')).toBe(true);
  });

  it('第一百三十二轮系列口径：三星 S/A/Z 三线、荣耀 Magic/数字系列/X、小米 Redmi Note/数字系列（苹果保持代际）', () => {
    const seriesOf = (brand: string): string[] =>
      tree.find((b) => b.key === brand)!.series.map((s) => s.title);
    expect(seriesOf('SAMSUNG')).toEqual(expect.arrayContaining(['Galaxy S', 'Galaxy A', 'Galaxy Z']));
    expect(seriesOf('SAMSUNG')).not.toEqual(expect.arrayContaining([expect.stringMatching(/^Galaxy S\d/)]));
    expect(seriesOf('HONOR')).toEqual(expect.arrayContaining(['HONOR Magic', 'HONOR X', 'HONOR 数字系列']));
    expect(seriesOf('XIAOMI')).toEqual(expect.arrayContaining(['Redmi Note', 'Redmi 数字系列', 'Xiaomi 数字系列']));
    expect(seriesOf('XIAOMI')).not.toEqual(expect.arrayContaining([expect.stringMatching(/^Redmi Note \d/)]));
    // 折叠并入产品线：Galaxy Z 同收 Flip+Fold、HONOR Magic 同收 Magic V 折叠
    const z = tree.find((b) => b.key === 'SAMSUNG')!.series.find((s) => s.title === 'Galaxy Z')!;
    expect(z.models.some((m) => /Flip/i.test(m.label))).toBe(true);
    expect(z.models.some((m) => /Fold/i.test(m.label))).toBe(true);
  });

  it('series 按首字母排序；型号仍按上市新→旧、配置容量升序', () => {
    for (const brand of tree) {
      for (const s of brand.series) {
        for (let i = 1; i < s.models.length; i++) {
          if (!s.models[i - 1].eol && !s.models[i].eol) {
            expect(s.models[i - 1].launchDate >= s.models[i].launchDate).toBe(true);
          }
        }
        for (const m of s.models) {
          const roms = m.romrams.map((r) => r.romram);
          const sorted = [...roms].sort(compareRomram);
          expect(roms).toEqual(sorted);
        }
      }
    }
  });

  it('series 列按首字母与自然数序排序（不再先排退市或上市时间）', () => {
    for (const brand of tree) {
      const titles = brand.series.map((s) => s.title);
      const expected = [...titles].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      expect(titles).toEqual(expected);
    }
  });

  it('系列标题回退：无规则的型号自成一组（型号名 = 系列名）', () => {
    const lone = tree.flatMap((b) => b.series).filter((s) => s.models.length === 1 && s.title === s.models[0].label);
    expect(lone.length).toBeGreaterThan(0);
  });

  it('南非只展示有小册子月度价（任一付费口径/期数）的产品，不放行旧目录空产品（2026-11-11 先付/后付+48 期：Mate 80 Pro / nova 15 Max 新册有分期价，进入名录）', () => {
    const zaTree = buildProductTree('phone', 'ZA');
    const zaModels = zaTree.flatMap((b) => b.series).flatMap((s) => s.models);
    const zaModelNames = zaModels.map((m) => m.label);
    expect(zaModelNames).toContain('Mate XT');
    expect(zaModelNames).toContain('Mate 80 Pro'); // 新册含其 24/36 期分期价
    expect(zaModelNames).toContain('nova 15 Max');

    const pricedSkuIds = new Set(
      factPriceMonthly
        .filter((row) => row.price_local != null && row.sku_id != null
          && (row.price_type === 'prepaid'
            || (row.price_type === 'installment' && (row.term_months === 24 || row.term_months === 36 || row.term_months === 48))))
        .map((row) => row.sku_id as string),
    );
    const zaSkuIds = zaModels.flatMap((m) => m.romrams).flatMap((r) => r.colors).map((c) => c.skuId);
    expect(zaSkuIds.length).toBeGreaterThan(0);
    // 不变量：树上每个 ZA SKU 都有 24/36 期月度价（不放行旧目录空产品）
    expect(zaSkuIds.every((skuId) => pricedSkuIds.has(skuId))).toBe(true);
  });

  it('南非已选分期期数也参与筛选：24 期不展示仅有 36 期的 Mate XT', () => {
    const za24Models = buildProductTree('phone', 'ZA', 'installment', [24]).flatMap((b) => b.series).flatMap((s) => s.models);
    const za36Models = buildProductTree('phone', 'ZA', 'installment', [36]).flatMap((b) => b.series).flatMap((s) => s.models);
    expect(za24Models.map((m) => m.label)).not.toContain('Mate XT');
    expect(za36Models.map((m) => m.label)).toContain('Mate XT');
    // 新册全量换后 A06 不再上架；24 期锚改用 iPhone 17（新册含其 24 期月供）
    expect(za24Models.map((m) => m.label)).toContain('iPhone 17');
    expect(za24Models.map((m) => m.label)).not.toContain('A06');
  });
});

describe('searchProductTree（搜索剪枝）', () => {
  const tree = buildProductTree('phone', 'RU');

  it('型号名命中：保留品牌→系列祖先链，只留命中型号', () => {
    const hit = searchProductTree(tree, 'S25 Ultra');
    expect(hit.length).toBe(1);
    expect(hit[0].key).toBe('SAMSUNG');
    expect(hit[0].series.every((s) => s.title === 'Galaxy S')).toBe(true);
  });

  it('系列名命中：整系列型号保留', () => {
    const hit = searchProductTree(tree, 'iPhone 17');
    expect(hit[0].key).toBe('APPLE');
    expect(hit[0].series.some((s) => s.models.length > 1)).toBe(true);
  });

  it('无命中返回空数组；空 query 返回原树', () => {
    expect(searchProductTree(tree, '不存在的产品')).toEqual([]);
    expect(searchProductTree(tree, '  ')).toBe(tree);
  });

  it('容量命中：型号名不含搜索词时，只保留匹配的配置', () => {
    const sample = tree
      .flatMap((b) => b.series)
      .flatMap((s) => s.models)
      .find((m) => m.romrams.some((r) => r.romram !== '—' && /\d/.test(r.romram) && !m.label.toLowerCase().includes(r.romram.toLowerCase())));
    expect(sample).toBeTruthy();
    const rom = sample!.romrams.find((r) => r.romram !== '—' && /\d/.test(r.romram))!;
    const q = rom.romram.replace(/\s+/g, '');
    const hit = searchProductTree(tree, q);
    expect(hit.length).toBeGreaterThan(0);
    let sawConfigMatch = false;
    for (const b of hit) {
      for (const s of b.series) {
        for (const m of s.models) {
          const nameHit = b.title.toLowerCase().includes(q.toLowerCase())
            || s.title.toLowerCase().includes(q.toLowerCase())
            || m.label.toLowerCase().includes(q.toLowerCase());
          if (nameHit) continue;
          sawConfigMatch = true;
          expect(m.romrams.length).toBeGreaterThan(0);
          expect(m.romrams.every((r) => r.romram.toLowerCase().replace(/\s+/g, '').includes(q.toLowerCase()))).toBe(true);
        }
      }
    }
    expect(sawConfigMatch).toBe(true);
  });
});

describe('档位筛选（第一百二十三轮：tier_by_country 配置级档位）', () => {
  const tree = buildProductTree('phone', 'RU');
  // 取该国手机产业有产品的首个档位（数据驱动，不写死档位代码）
  const tiers = tiersOfScope('phone', 'RU');
  const tier = tiers[0];

  it('tiersOfScope：该国该产业实际存在的档位、去重、阶梯序高→低', () => {
    expect(tiers.length).toBeGreaterThan(0);
    expect(new Set(tiers).size).toBe(tiers.length);
    const present = new Set(
      dimProduct
        .filter((p) => p.industry === 'phone' && p.countries.includes('RU'))
        .map((p) => tierOf(p, 'RU')),
    );
    expect([...tiers].sort()).toEqual([...present].sort()); // 不多列（无空档）不少列
    const ladderHighToLow = [...tierOrderOf('phone')].reverse().filter((t) => present.has(t));
    expect(tiers.slice(0, ladderHighToLow.length)).toEqual(ladderHighToLow); // 阶梯内严格高→低
  });

  it('filterProductTreeByTier：四列只剩该档配置，空层整链剪除', () => {
    const filtered = filterProductTreeByTier(tree, tier, 'RU');
    expect(filtered.length).toBeGreaterThan(0);
    const hitKeys = new Set(
      dimProduct
        .filter((p) => p.industry === 'phone' && p.countries.includes('RU') && tierOf(p, 'RU') === tier)
        .map((p) => `${p.sku_id.split('__')[0]}|${p.romram}`),
    );
    for (const b of filtered) {
      expect(b.series.length).toBeGreaterThan(0);
      for (const s of b.series) {
        expect(s.models.length).toBeGreaterThan(0);
        for (const m of s.models) {
          expect(m.romrams.length).toBeGreaterThan(0);
          for (const r of m.romrams) expect(hitKeys.has(r.key)).toBe(true);
        }
      }
    }
  });

  it('同型号不同配置可跨档：过滤树里该型号的配置 ≤ 全量树（只裁配置列，不重分组）', () => {
    const filtered = filterProductTreeByTier(tree, tier, 'RU');
    const keptById = new Map(filtered.flatMap((b) => b.series).flatMap((s) => s.models).map((m) => [m.modelId, m]));
    for (const [modelId, kept] of keptById) {
      const full = tree.flatMap((b) => b.series).flatMap((s) => s.models).find((m) => m.modelId === modelId)!;
      expect(kept.romrams.length).toBeLessThanOrEqual(full.romrams.length);
      expect(kept.romrams.map((r) => r.romram)).toEqual(
        expect.arrayContaining(kept.romrams.map((r) => r.romram).filter((rom) => full.romrams.some((f) => f.romram === rom))),
      );
    }
  });

  it('档位筛选与树内搜索叠加（先档位后搜索）', () => {
    const filtered = filterProductTreeByTier(tree, tier, 'RU');
    const searched = searchProductTree(filtered, ownBrand());
    expect(searched.some((b) => b.key === ownBrand())).toBe(true);
  });
});

describe('型号排序（选择产品浮窗：默认 | 价格 | 名称；名称自然倒序）', () => {
  const mkModel = (id: string, label: string, prices: (number | null)[]): ModelNode => ({
    key: id,
    modelId: id,
    label,
    brand: 'TEST',
    launchDate: '2026-01-01',
    eol: false,
    romrams: prices.map((v, i) => {
      const color: ColorInfo = { skuId: `${id}__c${i}`, color: '黑', latestLocal: v, latestUsd: v };
      return {
        key: `${id}|c${i}`,
        modelId: id,
        romram: `c${i}`,
        shortRomram: `c${i}`,
        label: `${label} · c${i}`,
        colors: [color],
        selectableColors: [color],
      };
    }),
  });

  it('modelEntryInfo：入门价 = 各配置默认色最新价的最低值；无有价配置 → null', () => {
    expect(modelEntryInfo(mkModel('a', 'A', [500, 300])).price).toBe(300);
    expect(modelEntryInfo(mkModel('b', 'B', [800])).price).toBe(800);
    expect(modelEntryInfo(mkModel('c', 'C', [null])).price).toBeNull();
  });

  it('真实树：有价型号带配置级档位代码（可映射 TIER_LABELS 显示）', () => {
    const models = buildProductTree('phone', 'RU').flatMap((b) => b.series).flatMap((s) => s.models);
    const withPrice = models.find((m) => modelEntryInfo(m).price != null);
    expect(withPrice).toBeTruthy();
    expect(modelEntryInfo(withPrice!).tierCode).not.toBe('');
  });

  it('默认排序 = 树内现序（原引用返回）', () => {
    const list = [mkModel('a', 'A', [1]), mkModel('b', 'B', [2])];
    expect(sortModelNodes(list, 'default')).toBe(list);
  });

  it('价格排序：入门现价升序、无价殿后、同价按名称', () => {
    const a = mkModel('a', 'A', [999]);
    const b = mkModel('b', 'B', [null]);
    const c = mkModel('c', 'C', [100]);
    const d = mkModel('d', 'D', [null]);
    expect(sortModelNodes([a, b, c, d], 'price').map((m) => m.modelId)).toEqual(['c', 'a', 'b', 'd']);
    const x = mkModel('x', 'X', [100]);
    const y = mkModel('y', 'Y', [100]);
    expect(sortModelNodes([y, x], 'price').map((m) => m.modelId)).toEqual(['x', 'y']);
  });

  it('名称排序：型号名文本自然倒序', () => {
    const m9 = mkModel('a', 'Mate 9', [1]);
    const m10 = mkModel('b', 'Mate 10', [1]);
    expect(sortModelNodes([m9, m10], 'name').map((m) => m.label)).toEqual(['Mate 10', 'Mate 9']);
  });
});
