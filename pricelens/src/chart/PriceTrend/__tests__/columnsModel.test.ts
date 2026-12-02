// ============================================================
// 分列视图分组纯模型金测（2026-11-27 二轮「视图：对标 / 分列」）：
// 在册选择序列（卡序 主品→对比、selKey 首次出现为准）、按品牌分组的组序与标签、
// 空 mains → []。真实数据驱动（RU phone）。
// 2026-12-02 Eason：by 系列 / by 档位分组在整个系统中删除——对应用例一并退役。
// ============================================================
import { describe, expect, it } from 'vitest';
import { dimProduct } from '../../../data';
import { brandLabelOf } from '../../../components/BrandMark';
import type { MainProduct, ProductSelection } from '../../../state/filtersTypes';
import { selKey } from '../../../state/mainSelection';
import { columnsOf, selectionsOfMains } from '../columnsModel';

type Row = (typeof dimProduct)[number];
const rowsOf = (brand: string, cc = 'RU'): Row[] =>
  dimProduct.filter((p) => p.brand === brand && p.industry === 'phone' && p.countries.includes(cc));
const selOf = (row: Row): ProductSelection => ({ modelId: row.model_id, romram: row.romram, skuIds: [row.sku_id] });

const ownRow = rowsOf('HUAWEI')[0];
const samsungRows = rowsOf('SAMSUNG');
const appleRow = rowsOf('APPLE')[0];
const ownSel = selOf(ownRow);
const samSel = selOf(samsungRows[0]);
const sam2Row = samsungRows.find((r) => r.model_id !== samsungRows[0].model_id) ?? samsungRows[0];
const sam2Sel = selOf(sam2Row);
const appleSel = selOf(appleRow);

const card = (main: ProductSelection | null, compares: ProductSelection[] = []): MainProduct => ({
  id: `c-${Math.random().toString(36).slice(2, 8)}`,
  main,
  compares,
});

// 品牌序 = 产品树序（我司置顶）；ctx 品牌序用手工序模拟树序（HUAWEI 在前）
const BRAND_ORDER = ['HUAWEI', 'SAMSUNG', 'APPLE', 'HONOR', 'XIAOMI'];
const CTX = { countryCode: 'RU', brandOrder: BRAND_ORDER };

describe('selectionsOfMains（在册选择序列）', () => {
  it('卡序保序、卡内主品在前对比随后、selKey 首次出现为准去重', () => {
    const dup = { ...appleSel };
    const mains = [card(ownSel, [samSel]), card(appleSel, [dup, ownSel])];
    const keys = selectionsOfMains(mains).map(selKey);
    expect(keys).toEqual([ownSel, samSel, appleSel].map(selKey)); // apple 第二张卡主品先于其对比 dup；ownSel 重复不再现
  });

  it('main 为 null 的空对只取对比；空 mains → []', () => {
    expect(selectionsOfMains([card(null, [samSel])]).map(selKey)).toEqual([selKey(samSel)]);
    expect(selectionsOfMains([])).toEqual([]);
    expect(columnsOf([], CTX)).toEqual([]);
  });
});

describe('columnsOf（按品牌分组）', () => {
  it('组键 = brand|品牌、组序 = brandOrder（我司在前），label = 品牌显示名，组内保持输入顺序', () => {
    const groups = columnsOf([card(ownSel, [samSel]), card(appleSel, [sam2Sel])], CTX);
    expect(groups.map((g) => g.brand)).toEqual(['HUAWEI', 'SAMSUNG', 'APPLE']);
    expect(groups.map((g) => g.key)).toEqual(['brand|HUAWEI', 'brand|SAMSUNG', 'brand|APPLE']);
    expect(groups[0].label).toBe(brandLabelOf('HUAWEI'));
    const sam = groups.find((g) => g.brand === 'SAMSUNG')!;
    expect(sam.sels.map(selKey)).toEqual([samSel, sam2Sel].map(selKey)); // 输入序：samSel 先出现于第一张卡
  });

  it('brandOrder 未登记的品牌殿后（字母序），不丢组', () => {
    const groups = columnsOf([card(ownSel, [samSel])], { ...CTX, brandOrder: ['HUAWEI'] });
    expect(groups.map((g) => g.brand)).toEqual(['HUAWEI', 'SAMSUNG']);
  });
});
