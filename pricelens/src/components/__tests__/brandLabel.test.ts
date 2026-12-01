// C5（2026-12-01）品牌显示名通用规则 + 型号名去重
import { describe, expect, it } from 'vitest';
import { brandLabelOf, fullModelName, modelNameWithoutBrand } from '../BrandMark';

describe('brandLabelOf：全大写 → 首字母大写其余小写；例外表只放大小写特殊的', () => {
  it('通用规则', () => {
    expect(brandLabelOf('HUAWEI')).toBe('Huawei');
    expect(brandLabelOf('HONOR')).toBe('Honor');
    expect(brandLabelOf('SAMSUNG')).toBe('Samsung');
    expect(brandLabelOf('GENERAL MOBILE')).toBe('General Mobile');
    expect(brandLabelOf('Soundcore')).toBe('Soundcore'); // 已是混合大小写：原样
  });
  it('例外表', () => {
    expect(brandLabelOf('TP-LINK')).toBe('TP-Link');
    expect(brandLabelOf('HP')).toBe('HP');
    expect(brandLabelOf('OPPO')).toBe('OPPO');
  });
});

describe('型号名以品牌名开头的不重复（nk 比较）', () => {
  it('去掉重复的品牌词', () => {
    expect(modelNameWithoutBrand('SAMSUNG', 'Galaxy S26')).toBe('Galaxy S26');
    expect(modelNameWithoutBrand('HONOR', 'Honor 600')).toBe('600');
    expect(modelNameWithoutBrand('TP-LINK', 'TP Link Archer AX55')).toBe('Archer AX55');
    expect(fullModelName('SAMSUNG', 'Galaxy S26')).toBe('Samsung Galaxy S26');
    expect(fullModelName('HONOR', 'HONOR 600')).toBe('Honor 600');
  });
  it('型号名就等于品牌名时不清空', () => {
    expect(modelNameWithoutBrand('WHOOP', 'WHOOP')).toBe('WHOOP');
  });
});
