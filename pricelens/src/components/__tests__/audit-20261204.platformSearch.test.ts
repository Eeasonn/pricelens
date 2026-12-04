// ============================================================
// 2026-12-04 审计修复 D-11 · 平台搜索不再截断（纯函数，node 环境）：
// 修复前 searchShopCatalog 按「渠道命中 → 卖家命中」先到先得截断到 50 条，搜平台名时靠后
// 平台的卖家行会被挤掉。数据重构后没有店铺 / 卖家，搜索对象只剩平台名——一国的平台全量返回。
// 维表用桩：60 个平台（超过旧上限 50），另放一个别国的同名平台验证按国家过滤。
// ============================================================
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../data', () => ({
  dimChannel: [
    ...Array.from({ length: 60 }, (_, i) => ({
      country_code: 'RU',
      platform: `P${String(i).padStart(2, '0')}`,
      channel_id: `ru-${i}`,
      display_name: `x${i}`,
      shops: 1,
    })),
    // 同一平台的第二条渠道（旧数据形态）：平台列表要去重
    { country_code: 'RU', platform: 'P00', channel_id: 'ru-dup', display_name: 'x-dup', shops: 1 },
    { country_code: 'DE', platform: 'P00', channel_id: 'de-0', display_name: 'x', shops: 1 },
  ],
}));

import { platformsOfCountry, searchPlatforms } from '../shopSearch';

describe('D-11 · 平台搜索', () => {
  it('空搜索词 = 该国全部平台，去重、按首次出现序，超过 50 个也不截断', () => {
    const all = platformsOfCountry('RU');
    expect(all).toHaveLength(60);
    expect(new Set(all).size).toBe(60);
    expect(all[0]).toBe('P00');
    expect(searchPlatforms('RU', '')).toEqual(all);
    expect(searchPlatforms('RU', '   ')).toEqual(all);
  });

  it('按平台名匹配、不区分大小写；只在该国的平台里找', () => {
    expect(searchPlatforms('RU', 'P1')).toEqual(['P10', 'P11', 'P12', 'P13', 'P14', 'P15', 'P16', 'P17', 'P18', 'P19']);
    expect(searchPlatforms('RU', 'p5')).toEqual(['P50', 'P51', 'P52', 'P53', 'P54', 'P55', 'P56', 'P57', 'P58', 'P59']);
    expect(searchPlatforms('DE', 'p0')).toEqual(['P00']);
    expect(searchPlatforms('RU', 'zzz')).toEqual([]);
  });
});
