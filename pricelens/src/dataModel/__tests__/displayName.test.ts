// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

// 传播名（Eason 2026-12-02）：显示名 = 传播名 ‖ 型号，纯数据驱动，不含任何品牌 / 型号特判
const row = (sku_id: string, model_id: string, brand: string, model_name: string, marketing_name?: string) => ({
  sku_id, model_id, brand, model_name, marketing_name, industry: 'phone', is_own: brand === 'HUAWEI', series: 'S',
  romram: '12+256 GB', color: 'Black', tier_code: '', tier_by_country: {}, ref_price_usd: null, launch_date: '', eol_date: null,
  first_week: '202640', last_week: '202648', countries: ['RU'],
});

vi.mock('../../data', async (orig) => ({
  ...(await orig<typeof import('../../data')>()),
  dimProduct: [
    // 两条配置行同型号：传播名型号级；一条空串；一条没有字段（旧包）
    ...(['12-256gb', '12-512gb'].map((cfg) => row('cmp-xiaomi-17__' + cfg + '__x', 'cmp-xiaomi-17', 'XIAOMI', '17', 'Xiaomi 17'))),
    row('cmp-samsung-galaxy-s26__12-256gb__x', 'cmp-samsung-galaxy-s26', 'SAMSUNG', 'Galaxy S26', ''),
    row('own-huawei-pura-80__12-256gb__x', 'own-huawei-pura-80', 'HUAWEI', 'Pura 80'),
  ],
}));

describe('productDisplayName', () => {
  it('传播名有值用传播名，空 / 缺字段回落型号', async () => {
    const { productDisplayName, hasMarketingName } = await import('../displayName');
    expect(productDisplayName({ model_name: '17', marketing_name: ' Xiaomi 17 ' })).toBe('Xiaomi 17');
    expect(productDisplayName({ model_name: '17', marketing_name: '' })).toBe('17');
    expect(productDisplayName({ model_name: 'Pura 80' })).toBe('Pura 80');
    expect(productDisplayName({ model_name: 'Pura 80', marketing_name: null })).toBe('Pura 80');
    expect(hasMarketingName({ marketing_name: ' ' })).toBe(false);
    expect(hasMarketingName({ marketing_name: 'Xiaomi 17' })).toBe(true);
  });

  it('选品树 / 入口的型号名走传播名（同型号全部配置行一致；未维护的不变）', async () => {
    const tree = await import('../../components/ProductCascader/tree');
    expect(tree.modelNameOf('cmp-xiaomi-17')).toBe('Xiaomi 17');
    expect(tree.modelNameOf('cmp-samsung-galaxy-s26')).toBe('Galaxy S26');
    expect(tree.modelNameOf('own-huawei-pura-80')).toBe('Pura 80');
    const models = tree.buildProductTree('phone', 'RU').flatMap((b) => b.series.flatMap((s) => s.models));
    expect(models.find((m) => m.modelId === 'cmp-xiaomi-17')?.label).toBe('Xiaomi 17');
    expect(models.find((m) => m.modelId === 'cmp-xiaomi-17')?.romrams.every((r) => r.label.startsWith('Xiaomi 17'))).toBe(true);
    // 搜索按显示名：维护了传播名的搜「Xiaomi 17」能命中；没维护的不变
    const ids = (q: string) => tree.searchProductTree(tree.buildProductTree('phone', 'RU'), q).flatMap((b) => b.series.flatMap((s) => s.models.map((m) => m.modelId)));
    expect(ids('Xiaomi 17')).toEqual(['cmp-xiaomi-17']);
    expect(ids('Galaxy S26')).toEqual(['cmp-samsung-galaxy-s26']);
  });
});
