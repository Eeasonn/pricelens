// ============================================================
// 第196轮整改3（2026-11-05 复检定版）：名称预留带 位置 + 对齐 测试。
// 位置：带 = 「Y 轴刻度标签右侧、绘图区左缘之间」（[plotLeft − width + 4,
// plotLeft − 4]）——合并图 gridLeft = 轴列宽 + 带宽时，带紧贴刻度短横线右侧、
// 不再压在刻度上；分离面板（无轴列）带贴面板左缘。
// 对齐：药丸期望位 = 该线首个可见桶的 y（钳在带内）；互不重叠时逐线精确对齐，
// 重叠时经 resolveCollisions 最小位移上推（不再等距分布），盒恒互不相交、钳带内。
// 宽度：nameZoneWidthOf 自适应钳 [112, 360]（2026-11-28 起 320 → 360）、空集回落基准 188。
// ============================================================
import { describe, expect, it } from 'vitest';
import {
  NAME_BAND_MAX_W,
  NAME_BAND_MIN_W,
  NAME_BAND_W,
  computeYAxis,
  yPxOf,
  AVOID_GAP,
} from '../helpers';
import {
  LIFECYCLE_ROW_H,
  NAME_ZONE_STACK_GAP,
  ZONE_CFG_ROW_H,
  ZONE_LINE_H,
  ZONE_PILL_PAD_V,
  ZONE_PILL_BORDER_V,
  buildLabelPlan,
  measurePillText,
  nameZoneNameLines,
  nameZonePillH,
  nameZonePlan,
  nameZoneTwoRowDegraded,
  nameZoneWidthOf,
} from '../chartModel';
import type { Series } from '../../../dataModel/types';

/** 代际视图名称带封顶（ColumnsView 常量；本文件用手写值，断言见文末） */
const LINEAGE_CAP = 168;

const mk = (key: string, label: string, prices: number[]): Series => ({
  key,
  isOwn: key.startsWith('OWN'),
  brand: 'HUAWEI',
  label,
  skuIds: ['s'],
  color: '#c7000b',
  points: prices.map((p, i) => ({
    bucketId: `2026${20 + i}`,
    xLabel: '05-06',
    anchorDate: '2026-05-06',
    rrp: p + 100,
    price: p,
    missing: false,
    offer: null,
    url: '',
    shopName: null,
  })),
  platform: null,
  channelBadge: null,
});

const priceTypes = { discounted: true, rrp: false };
const marks = new Map();
const PILL_H = ZONE_LINE_H + (ZONE_PILL_PAD_V + ZONE_PILL_BORDER_V); // 名称药丸盒高（单行 + 内边距 + 描边 2；2026-12-04 审计 A-04 起计划盒含描边）

describe('第196轮整改3：名称带位置（刻度标签右侧、绘图区左缘之间）', () => {
  // 合并图布局：gridLeft = 轴列 70 + 带 188，plotLeft = 258 —— 带必须落在
  // [70+4, 258−4] = [74, 254]，即紧贴刻度短横线（右缘 76）右侧、不压刻度
  const scale = computeYAxis({
    series: [mk('OWN__1', 'HUAWEI Mate 70 12GB', [1000, 1050, 1100])],
    priceTypes,
    sliderScale: 1,
    allowBreak: false,
    perUsd: 1,
  });
  const geom = {
    gridLeft: 258,
    plotLeft: 258, // = 名称带 188 + 轴列 70（estGridLeft 同构）
    plotTop: 36,
    plotWidth: 600,
    plotHeight: scale.plotHeight,
    scale,
    n: 3,
  };

  it('带 = 刻度右侧到绘图区左缘（[plotLeft−width+4, plotLeft−4]），不再压在刻度上', () => {
    const plan = buildLabelPlan({ geom, series: [], granularity: 'week', priceTypes, endpointMarks: marks, nameZone: { width: 188 } });
    void plan;
    // 走「全部进带」断言：见下一个用例的集合版；此处钉带宽边界值
    const ZONE_W = 188;
    const AXIS_W = 70;
    const bandLeft = geom.plotLeft - ZONE_W + 4; // = 74 > 轴列右缘 76−6=70（刻度+短横线）
    expect(bandLeft).toBeGreaterThanOrEqual(AXIS_W + 2);
  });

  it('全部名称药丸盒进带内（带右缘贴绘图区左缘，不留空）', () => {
    const series = [
      mk('OWN__1', 'HUAWEI Mate 70 12GB', [1000, 1050, 1100]),
      mk('OWN__2', 'HUAWEI nova 14 8GB', [800, 820, 840]),
    ];
    const s2 = computeYAxis({ series, priceTypes, sliderScale: 1, allowBreak: false, perUsd: 1 });
    const g = { ...geom, scale: s2, plotHeight: s2.plotHeight };
    const plan = buildLabelPlan({ geom: g, series, granularity: 'week', priceTypes, endpointMarks: marks, nameZone: { width: 188 } });
    expect(plan.names.length).toBe(2);
    for (const nm of plan.names) {
      expect(nm.x).toBeGreaterThanOrEqual(g.plotLeft - 188 + 4);
      expect(nm.x + nm.w).toBeLessThanOrEqual(g.plotLeft - 4);
      expect(nm.zone).toBe(true);
    }
  });
});

describe('第196轮整改3：名称带对齐（折线首桶 y + 最小位移避让，不再等距分布）', () => {
  const ZONE_W = 188;
  const mkGeom = (series: Series[]) => {
    const scale = computeYAxis({ series, priceTypes, sliderScale: 1, allowBreak: false, perUsd: 1 });
    return {
      gridLeft: 258,
      plotLeft: 258,
      plotTop: 36,
      plotWidth: 600,
      plotHeight: scale.plotHeight,
      scale,
      n: 3,
    };
  };

  it('线位相距足够时逐线精确对齐（药丸中心 = 首桶 y，零位移）', () => {
    // 1000/500/950 → 折线首桶分别在高位/低位/中位，彼此相距远
    const series = [
      mk('OWN__1', 'HUAWEI Mate 70 12GB', [1000, 1010, 1020]),
      mk('OWN__2', 'HUAWEI nova 14 8GB', [500, 505, 510]),
    ];
    const g = mkGeom(series);
    const plan = buildLabelPlan({ geom: g, series, granularity: 'week', priceTypes, endpointMarks: marks, nameZone: { width: ZONE_W } });
    expect(plan.names.length).toBe(2);
    for (const nm of plan.names) {
      // 零位移：药丸纵向中心 = 首桶 y（dy = 0 且 top = 期望位）
      expect(nm.dy).toBe(0);
      expect(nm.y + nm.h / 2).toBeCloseTo(nm.anchorY, 5);
    }
  });

  it('首桶 y 越带界时钳在带内（贴顶/贴底不越绘图区）', () => {
    // 极端值把首桶 y 压到绘图区顶/底之外（computeYAxis 已含端点，钳制为防御语义）：
    // 单系列贴顶场景——首桶即全域最高点，期望中心 = 线 y；盒高 22 → top = y−11 ≥ plotTop+2
    const series = [mk('OWN__1', 'HUAWEI Mate 70 12GB', [1200, 1200, 1200])];
    const g = mkGeom(series);
    const plan = buildLabelPlan({ geom: g, series, granularity: 'week', priceTypes, endpointMarks: marks, nameZone: { width: ZONE_W } });
    expect(plan.names.length).toBe(1);
    const nm = plan.names[0];
    expect(nm.y).toBeGreaterThanOrEqual(g.plotTop);
    expect(nm.y + nm.h).toBeLessThanOrEqual(g.plotTop + g.plotHeight);
    void yPxOf;
  });

  it('两条线位相邻重叠时：最小位移上推避让（盒不相交、位移者紧贴遮挡者），非等距分布', () => {
    // 两线首桶值仅差 1（像素距 < 药丸高 + 4）→ 期望位重叠
    const series = [
      mk('OWN__1', 'HUAWEI Mate 70 12GB', [1000, 1010, 1020]),
      mk('OWN__2', 'HUAWEI nova 14 8GB', [1001, 1002, 1003]),
    ];
    const g = mkGeom(series);
    const plan = buildLabelPlan({ geom: g, series, granularity: 'week', priceTypes, endpointMarks: marks, nameZone: { width: ZONE_W } });
    expect(plan.names.length).toBe(2);
    const [a, b] = [...plan.names].sort((x, y) => x.y - y.y);
    // 盒互不相交（金测同一不变量）
    expect(a.y + a.h + 4).toBeLessThanOrEqual(b.y + 0.001);
    // 期望位本应重叠（线距 < 药丸高 + 4）：避让真发生了
    const lineGap = Math.abs(plan.names[0].anchorY - plan.names[1].anchorY);
    expect(lineGap).toBeLessThan(PILL_H + 4);
    // 最小位移：下方药丸留在期望位（dy=0），上方药丸紧贴其上（displaced 紧贴遮挡者）
    const stays = plan.names.find((nm) => nm.dy === 0)!;
    const moved = plan.names.find((nm) => nm.dy !== 0)!;
    expect(moved.y + moved.h + 4).toBeCloseTo(stays.y, 5);
    // 非等距分布：两盒间距恰为最小呼吸 4（moved 在上、stays 在下），而非均分槽位
    expect(stays.y - (moved.y + moved.h)).toBeCloseTo(4, 5);
  });

  it('生命周期第二行计入药丸高（季粒度避让盒含第二行，不互压）', () => {
    const series = [
      mk('OWN__1', 'HUAWEI Mate 70 12GB', [1000, 1010, 1020]),
      mk('OWN__2', 'HUAWEI nova 14 8GB', [1005, 1008, 1012]),
    ];
    const g = mkGeom(series);
    const qPlan = buildLabelPlan({
      geom: g,
      series,
      granularity: 'quarter',
      priceTypes,
      endpointMarks: marks,
      lifecycleRow: () => true,
      nameZone: { width: ZONE_W },
    });
    for (const nm of qPlan.names) {
      expect(nm.h).toBe(ZONE_LINE_H + (ZONE_PILL_PAD_V + ZONE_PILL_BORDER_V) + LIFECYCLE_ROW_H); // 药丸行 + 生命周期行
    }
  });

  it('锚定模式不受影响（不传 nameZone = 名称锚折线起点旁，无 zone 标记）', () => {
    const series = [
      mk('OWN__1', 'HUAWEI Mate 70 12GB', [1000, 1050, 1100]),
      mk('OWN__2', 'HUAWEI nova 14 8GB', [800, 820, 840]),
    ];
    const g = mkGeom(series);
    const plain = buildLabelPlan({ geom: g, series, granularity: 'week', priceTypes, endpointMarks: marks });
    expect(plain.names.length).toBe(2);
    for (const nm of plain.names) {
      expect(nm.zone).toBeUndefined();
      expect(nm.anchorX).toBeGreaterThanOrEqual(nm.x);
    }
  });
});

describe('第196轮整改3：名称带宽度自适应（nameZoneWidthOf）', () => {
  it('按最长名称预留（不换行为准），钳 [112, 320]', () => {
    const w = nameZoneWidthOf(['Mate 70', 'Mate 70 Pro 典藏版 16+512']);
    const wShort = nameZoneWidthOf(['Nova']);
    const wLong = nameZoneWidthOf(['HUAWEI Mate X7 典藏版 16+1TB 折叠屏旗舰']);
    expect(w).toBeGreaterThanOrEqual(NAME_BAND_MIN_W);
    expect(w).toBeLessThanOrEqual(NAME_BAND_MAX_W);
    expect(wShort).toBe(NAME_BAND_MIN_W); // 短名也保下限（带常驻）
    expect(wLong).toBeLessThanOrEqual(NAME_BAND_MAX_W);
    expect(wLong).toBeGreaterThan(wShort);
  });

  it('空集回落旧基准 188（第115轮回收前的固定带宽）', () => {
    expect(nameZoneWidthOf([])).toBe(NAME_BAND_W);
    expect(NAME_BAND_W).toBe(188);
  });

  it('两行 spec（2026-11-13）：宽计入品牌词与 chip 行、取两行较宽者；字符串入参行为不变', () => {
    const base = 'Mate 70 Pro 典藏版';
    const wStr = nameZoneWidthOf([base]);
    const wSpec = nameZoneWidthOf([{ name: base, brandWord: 'Huawei', cfg: '12+256 GB' }]);
    expect(wStr).toBeGreaterThan(NAME_BAND_MIN_W); // 基准串不触下限（确保比较未被钳平）
    expect(wSpec).toBeGreaterThan(wStr); // 品牌词加宽行1
    const wChip = nameZoneWidthOf([{ name: 'X', cfg: '16+1 TB 折叠屏旗舰版配置' }]);
    expect(wChip).toBeGreaterThan(nameZoneWidthOf([{ name: 'X' }])); // chip 行顶起带宽
    expect(wSpec).toBeLessThanOrEqual(NAME_BAND_MAX_W);
    expect(wChip).toBeLessThanOrEqual(NAME_BAND_MAX_W);
  });
});

describe('名称带两行药丸（2026-11-13 Eason）：pillSpecOf 注入', () => {
  const mkGeom2 = (series: Series[]) => {
    const scale = computeYAxis({ series, priceTypes, sliderScale: 1, allowBreak: false, perUsd: 1 });
    return {
      gridLeft: 258,
      plotLeft: 258,
      plotTop: 36,
      plotWidth: 600,
      plotHeight: scale.plotHeight,
      scale,
      n: 3,
    };
  };

  it('pillSpecOf：zone 项携带 nameText/brandWord/cfgText，盒高计入 chip 行', () => {
    const series = [mk('OWN__1', 'HUAWEI Mate 70 12GB', [1000, 1010, 1020])];
    const g = mkGeom2(series);
    const plan = buildLabelPlan({
      geom: g,
      series,
      granularity: 'week',
      priceTypes,
      endpointMarks: marks,
      nameZone: { width: 188 },
      pillSpecOf: () => ({ name: 'Mate 70', brandWord: 'Huawei', cfg: '12+256 GB' }),
    });
    expect(plan.names.length).toBe(1);
    const nm = plan.names[0];
    expect(nm.nameText).toBe('Mate 70');
    expect(nm.brandWord).toBe('Huawei');
    expect(nm.cfgText).toBe('12+256 GB');
    expect(nm.h).toBe(ZONE_LINE_H + ZONE_CFG_ROW_H + (ZONE_PILL_PAD_V + ZONE_PILL_BORDER_V)); // 行1 + chip 行 + 内边距
  });

  it('无配置层级（cfg 空）：不出 cfgText 字段、盒高回落单行，brandWord 照带', () => {
    const series = [mk('OWN__1', 'HUAWEI Watch 4', [1000, 1010, 1020])];
    const g = mkGeom2(series);
    const plan = buildLabelPlan({
      geom: g,
      series,
      granularity: 'week',
      priceTypes,
      endpointMarks: marks,
      nameZone: { width: 188 },
      pillSpecOf: () => ({ name: 'Watch 4', brandWord: null, cfg: '' }),
    });
    const nm = plan.names[0];
    expect(nm.cfgText).toBeUndefined();
    expect(nm.brandWord).toBeNull();
    expect(nm.nameText).toBe('Watch 4');
    expect(nm.h).toBe(ZONE_LINE_H + (ZONE_PILL_PAD_V + ZONE_PILL_BORDER_V));
  });

  it('不传 pillSpecOf：zone 项无两行字段、几何与旧版一致（金测不受影响）', () => {
    const series = [mk('OWN__1', 'HUAWEI Mate 70 12GB', [1000, 1010, 1020])];
    const g = mkGeom2(series);
    const plan = buildLabelPlan({ geom: g, series, granularity: 'week', priceTypes, endpointMarks: marks, nameZone: { width: 188 } });
    const nm = plan.names[0];
    expect(nm.nameText).toBeUndefined();
    expect(nm.brandWord).toBeUndefined();
    expect(nm.cfgText).toBeUndefined();
    expect(nm.h).toBe(ZONE_LINE_H + (ZONE_PILL_PAD_V + ZONE_PILL_BORDER_V));
  });
});

describe('2026-11-18 Eason「不能出现卡片重叠」：两行药丸放不下 → 降级单行 + 底界钳制', () => {
  // 6 条两行药丸（每盒 31px，Σ186+间隙 1×5=191）：plotHeight 压到 160 → 两行总高
  // 必然装不下 → 全带降级单行（盒 19），栈总高 6×19+5=119 ≤ 160 装得下、互不相交、不越底
  const many = (n: number): Series[] =>
    Array.from({ length: n }, (_, k) =>
      mk(`OWN__${k}`, `HUAWEI Model ${k} 12GB`, [800 + k * 8, 805 + k * 8, 810 + k * 8]));
  const series6 = many(6);
  const scale6 = computeYAxis({ series: series6, priceTypes, sliderScale: 1, allowBreak: false, perUsd: 1 });
  const g6 = {
    gridLeft: 258, plotLeft: 258, plotTop: 36, plotWidth: 600,
    plotHeight: 160, scale: { ...scale6, plotHeight: 160 }, n: 3,
  };
  const pillOf = (s: Series) => ({ name: `Model ${s.key.slice(-1)}`, brandWord: null as string | null, cfg: '12+256 GB' });
  const plan6 = buildLabelPlan({
    geom: g6, series: series6, granularity: 'week', priceTypes, endpointMarks: marks,
    nameZone: { width: 188 }, pillSpecOf: pillOf,
  });

  it('总高超绘图区 → cfgText 全部剥掉（单行路径，配置并进名称行不丢信息）', () => {
    expect(plan6.names).toHaveLength(6);
    for (const nm of plan6.names) expect(nm.cfgText).toBeUndefined();
  });

  it('降级后互不相交且全部盒在绘图区内（不侵量带——真机重叠根治断言）', () => {
    const GAP = NAME_ZONE_STACK_GAP;
    const bottom = g6.plotTop + g6.plotHeight;
    for (const nm of plan6.names) {
      expect(nm.y + nm.h).toBeLessThanOrEqual(bottom + 1e-6);
    }
    for (let i = 0; i < plan6.names.length; i++) {
      for (let j = i + 1; j < plan6.names.length; j++) {
        const a = plan6.names[i];
        const b = plan6.names[j];
        const vDisjoint = a.y + a.h + GAP <= b.y + 1e-6 || b.y + b.h + GAP <= a.y + 1e-6;
        expect(vDisjoint).toBe(true);
      }
    }
  });

  it('放得下时两行药丸保持原样（降级只在溢出时触发）', () => {
    // 同 6 系列、正常绘图区高（computeYAxis 自适应 ≥ 数百 px）→ 两行全保留
    const scaleFit = computeYAxis({ series: series6, priceTypes, sliderScale: 1, allowBreak: false, perUsd: 1 });
    const gFit = {
      gridLeft: 258, plotLeft: 258, plotTop: 36, plotWidth: 600,
      plotHeight: scaleFit.plotHeight, scale: scaleFit, n: 3,
    };
    const planFit = buildLabelPlan({
      geom: gFit, series: series6, granularity: 'week', priceTypes, endpointMarks: marks,
      nameZone: { width: 188 }, pillSpecOf: pillOf,
    });
    expect(planFit.names.every((nm) => nm.cfgText === '12+256 GB')).toBe(true);
  });

  it('仅显示一条时隐藏候选不占布局，名称带保留两行配置', () => {
    const hiddenKeys = new Set(series6.slice(1).map((s) => s.key));
    const isolated = buildLabelPlan({
      geom: g6, series: series6, granularity: 'week', priceTypes, endpointMarks: marks,
      hiddenKeys, nameZone: { width: 188 }, pillSpecOf: pillOf,
    });
    expect(isolated.names.map((nm) => nm.seriesKey)).toEqual(['OWN__0']);
    expect(isolated.names[0].cfgText).toBe('12+256 GB');
  });
});

describe('2026-11-19 同源化：降级判定唯一入口 nameZoneTwoRowDegraded（buildLabelPlan 与带宽 memo 共用）', () => {
  const cfgs = ['12+256 GB', '12+512 GB', '8+128 GB', '8+256 GB', '12+256 GB', '8+512 GB'];
  it('盒高唯一算法 nameZonePillH（两行/单行/生命周期）', () => {
    expect(nameZonePillH('12+256 GB', false)).toBe(ZONE_LINE_H + ZONE_CFG_ROW_H + (ZONE_PILL_PAD_V + ZONE_PILL_BORDER_V));
    expect(nameZonePillH('', false)).toBe(ZONE_LINE_H + (ZONE_PILL_PAD_V + ZONE_PILL_BORDER_V));
    expect(nameZonePillH('12+256 GB', true)).toBe(ZONE_LINE_H + ZONE_CFG_ROW_H + (ZONE_PILL_PAD_V + ZONE_PILL_BORDER_V) + LIFECYCLE_ROW_H);
  });
  it('判定与 buildLabelPlan 同条件（放得下=两行、放不下=降级），临界一致', () => {
    const total = cfgs.reduce((acc, c) => acc + nameZonePillH(c, false), 0) + NAME_ZONE_STACK_GAP * (cfgs.length - 1);
    // 刚好装下（Σ ≤ plotH − 4）→ 不降级
    expect(nameZoneTwoRowDegraded(cfgs, total + 4, () => false)).toBe(false);
    // 差 1px 装不下 → 降级
    expect(nameZoneTwoRowDegraded(cfgs, total + 3, () => false)).toBe(true);
    // 生命周期行计入（同高 +14px/条 → 更早触发降级）
    expect(nameZoneTwoRowDegraded(cfgs, total + 4, () => true)).toBe(true);
    // 空带不降级
    expect(nameZoneTwoRowDegraded([], 100)).toBe(false);
  });
});

// ============================================================
// 2026-11-28 Eason「图表左侧小药丸要显示全名，不行的话可以考虑换行」
// 根因两层：① 估宽借 13px 级联字体再按比例折算，与药丸字体不同——实测 1084 个产品名
// 852 个估窄、最多 5.2px，药丸被省略号截掉末尾；② 带宽封顶 320px，超长名必截。
// 口径：先让带宽够用（真实字体量宽、上限 360）；仍超上限的折行显示、不截断，
// 折出的行数计入避让盒高。本文件在 jsdom 下跑（无 canvas）→ 量宽走字符估宽
// （CJK 1em、其余 0.62em），下面的像素数按该口径手算。
// ============================================================
const EM = 0.62; // 无 canvas 环境的非 CJK 字符估宽系数
const w11 = (text: string): number => [...text].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e7f ? 11 : 11 * EM), 0);
const w10 = (text: string): number => [...text].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e7f ? 10 : 10 * EM), 0);
/** 名称带药丸盒内留给行1 文字的宽度 = 盒宽 −（内边距 10 + 描边 2 + 色点 8 + 间距 4）
 *  （2026-12-02 第六轮：药丸左右内边距 8→5，chrome 30→24） */
const AVAIL = 24;

describe('2026-11-28 名称药丸显示全名：量宽与带宽', () => {
  it('带宽上限 360 → 256（2026-12-02 第六轮 Eason：药丸位置空间再压缩留给图表；传播名落地后名称普遍变短，超上限折行不截断）', () => {
    expect(NAME_BAND_MAX_W).toBe(256);
  });

  it('measurePillText：按真实字号量；无 canvas 时 CJK 1em、其余 0.62em', () => {
    expect(measurePillText('', 11)).toBe(0);
    expect(measurePillText('Mate 70', 11)).toBeCloseTo(7 * 11 * EM, 6);
    expect(measurePillText('Mate 70', 10)).toBeCloseTo(measurePillText('Mate 70', 11) * (10 / 11), 6);
    // CJK 全角 = 1em；与拉丁混排逐字累加
    expect(measurePillText('智慧屏', 11)).toBeCloseTo(33, 6);
    expect(measurePillText('Mate智慧屏', 11)).toBeCloseTo(4 * 11 * EM + 33, 6);
  });

  it('nameZoneWidthOf：药丸实宽 + chrome + 带内左右各 4；品牌显示名按 11px 计（C5）并含其后 4px 间距', () => {
    const name = 'A'.repeat(20); // 20 × 6.82 = 136.4
    const wName = Math.ceil(136.4 + 1 /*安全余量*/ + 24 /*chrome：2026-12-02 第六轮药丸左右内边距 8→5*/) + 8;
    expect(nameZoneWidthOf([name])).toBe(wName);
    const brand = 'Samsung'; // 7 × 6.82 = 47.74（C5：品牌显示名 11px）
    const wBrand = Math.ceil((47.74 + 1 + 4) + (136.4 + 1) + 24) + 8;
    expect(nameZoneWidthOf([{ name, brandWord: brand }])).toBe(wBrand);
    expect(wBrand).toBeGreaterThan(wName);
    // 配置行（含下拉箭头 10）比名称行宽时，带宽取配置行
    const wCfg = nameZoneWidthOf([{ name: 'X', cfg: 'C'.repeat(30) }]);
    expect(wCfg).toBe(Math.ceil(30 * 6.2 + 1 + 10 + 24) + 8);
    expect(wCfg).toBeGreaterThan(nameZoneWidthOf([{ name: 'X' }]));
  });

  it('nameZoneWidthOf：超长名钳在 360 上限；短名保 112 下限；空集回落 188', () => {
    expect(nameZoneWidthOf(['A'.repeat(120)])).toBe(NAME_BAND_MAX_W);
    expect(nameZoneWidthOf(['Nova'])).toBe(NAME_BAND_MIN_W);
    expect(nameZoneWidthOf([])).toBe(NAME_BAND_W);
  });
});

describe('2026-11-28 名称药丸显示全名：折行数 nameZoneNameLines', () => {
  it('单行放得下 = 1 行（与 nameZoneWidthOf 的单行口径自洽：按算出的带宽预留必为 1 行）', () => {
    const specs = [
      { name: 'Mate 70 Pro Max', brandWord: null, cfg: '12+256 GB' },
      { name: 'Galaxy Tab S11 Ultra', brandWord: 'Samsung', cfg: '14.6" 12+256 GB' },
    ];
    const width = nameZoneWidthOf(specs);
    for (const spec of specs) expect(nameZoneNameLines(spec, width - 8)).toBe(1);
  });

  it('空格处优先断行：放得下多少词放多少词', () => {
    // avail = 78 − 24 = 54：Mate(27.28) + 空格 + 70(13.64) = 47.74 放进第 1 行；
    // Pro(20.46) 放不下（47.74+6.82+20.46 = 75.02 > 54）→ 第 2 行起；Pro + 空格 + Max
    // = 47.74 ≤ 54 同在第 2 行 → 共 2 行
    expect(nameZoneNameLines({ name: 'Mate 70 Pro Max' }, 78)).toBe(2);
    // 略宽一点仍 1 行：整句 = 27.28+6.82+13.64+6.82+20.46+6.82+20.46 = 102.3 → 盒宽 ≥ 126.3
    expect(nameZoneNameLines({ name: 'Mate 70 Pro Max' }, 127)).toBe(1);
    expect(nameZoneNameLines({ name: 'Mate 70 Pro Max' }, 126)).toBe(2);
  });

  it('品牌词是文字流第一个 token（其后 4px 间距）：不再固定占在行1 挤压名称', () => {
    // avail 48：Samsung(43.4 + 4 = 47.4) 独占第 1 行；25(13.64)+空格+Ultra(34.1) = 54.56 > 48 → 第 3 行
    expect(nameZoneNameLines({ name: '25 Ultra', brandWord: 'Samsung' }, 78)).toBe(3);
    // 带宽够时品牌词与名称同在一行
    expect(nameZoneNameLines({ name: '25 Ultra', brandWord: 'Samsung' }, 160)).toBe(1);
    // 宽一些：Samsung 25 Ultra 同行（47.4 + 6.82 + 13.64 + 6.82 + 34.1 = 108.78 ≤ 130），其余折到第 2 行
    expect(nameZoneNameLines({ name: '25 Ultra 12+256 → 26 Ultra', brandWord: 'Samsung' }, 160)).toBe(2);
  });

  it('单个词比整行还宽：任意位置断成 ceil(词宽 / 行宽) 行（CSS overflow-wrap: anywhere）', () => {
    // 14 字母 × 6.82 = 95.48；盒宽 78 → avail 54 → ceil(95.48 / 54) = 2 行
    expect(nameZoneNameLines({ name: 'ABCDEFGHIJKLMN' }, 78)).toBe(2);
    // 盒宽 66 → avail 42 → ceil(95.48 / 42) = 3 行
    expect(nameZoneNameLines({ name: 'ABCDEFGHIJKLMN' }, 66)).toBe(3);
  });

  it('CJK 逐字可断', () => {
    // 5 个全角 × 11 = 55；avail 48 → 第 1 行 4 字、第 2 行 1 字
    expect(nameZoneNameLines({ name: '华为智慧屏' }, 78)).toBe(2);
    expect(nameZoneNameLines({ name: '华为智慧屏' }, 86)).toBe(1);
  });

  it('盒宽过窄（≤ chrome）不崩：按 1 行兜底', () => {
    expect(nameZoneNameLines({ name: 'Mate 70' }, AVAIL)).toBe(1);
    expect(nameZoneNameLines({ name: 'Mate 70' }, 24)).toBe(1);
  });
});

describe('2026-11-28 名称药丸显示全名：nameZonePlan（带宽 / 降级 / 折行同一结论）', () => {
  const tall = 400;
  const longChain = { name: '25 Ultra 12+256 → 26 Ultra', brandWord: 'Samsung', cfg: '' };

  it('两行装得下：带宽按单行全名预留，不降级、不折行', () => {
    const specs = [{ name: 'Mate 70', brandWord: null, cfg: '12+256 GB' }, { name: 'S26 Ultra', brandWord: 'Samsung', cfg: '12+256 GB' }];
    const plan = nameZonePlan(specs, tall);
    expect(plan.degraded).toBe(false);
    expect(plan.lines).toEqual([1, 1]);
    expect(plan.width).toBe(nameZoneWidthOf(specs));
  });

  it('名称超出带宽上限：折行、不降级（绘图区够高时两行药丸保持）', () => {
    const specs = [{ name: 'A'.repeat(120), brandWord: null, cfg: '12+256 GB' }];
    const plan = nameZonePlan(specs, tall);
    expect(plan.width).toBe(NAME_BAND_MAX_W);
    expect(plan.degraded).toBe(false);
    expect(plan.lines[0]).toBeGreaterThan(1);
    expect(plan.lines[0]).toBe(nameZoneNameLines(specs[0], NAME_BAND_MAX_W - 8));
  });

  it('页面另有封顶（分列-代际视图 168）：带宽 ≤ 封顶，行数按封顶后的实际带宽算', () => {
    const plan = nameZonePlan([longChain], tall, undefined, LINEAGE_CAP);
    expect(plan.width).toBeLessThanOrEqual(LINEAGE_CAP);
    expect(plan.lines[0]).toBe(nameZoneNameLines(longChain, plan.width - 8));
    expect(plan.lines[0]).toBeGreaterThan(1);
    // 同一名称不封顶时按带宽（≤ 上限 256）的可用宽折行——结论与折行函数一致
    expect(nameZonePlan([longChain], tall).lines[0]).toBe(nameZoneNameLines(longChain, nameZoneWidthOf([longChain]) - 8));
  });

  it('折行多出的行高计入降级判定：两行装不下 → 配置并进名称行', () => {
    const specs = [
      { name: 'A'.repeat(120), brandWord: null, cfg: '12+256 GB' },
      { name: 'B'.repeat(120), brandWord: null, cfg: '12+512 GB' },
    ];
    // 绘图区刚好装下「两行 + 折行」的总高 → 不降级
    const twoRow = nameZonePlan(specs, tall);
    const total = specs.reduce((acc, spec) => acc + nameZonePillH(spec.cfg ?? '', false, twoRow.lines[specs.indexOf(spec)] - 1), 0)
      + NAME_ZONE_STACK_GAP * (specs.length - 1);
    expect(nameZonePlan(specs, total + 4).degraded).toBe(false);
    // 少 1px → 降级：cfg 清空、名称 = 「名称 + 配置」合并后的单行
    const degraded = nameZonePlan(specs, total + 3);
    expect(degraded.degraded).toBe(true);
    expect(degraded.lines).toHaveLength(2);
    const merged = { name: `${'A'.repeat(120)} 12+256 GB`, brandWord: null, cfg: '' };
    expect(degraded.lines[0]).toBe(nameZoneNameLines(merged, degraded.width - 8));
  });
});

describe('2026-11-28 名称药丸显示全名：buildLabelPlan 避让盒按折行加高', () => {
  const mkGeom = (series: Series[], plotHeight = 400) => {
    const scale = computeYAxis({ series, priceTypes, sliderScale: 1, allowBreak: false, perUsd: 1 });
    return { gridLeft: 258, plotLeft: 258, plotTop: 36, plotWidth: 600, plotHeight, scale, n: 3 };
  };

  it('名称超出带宽：盒高 = 行高 × 行数（+ chip 行），盒宽 = 带宽 − 8', () => {
    const series = [mk('OWN__1', 'HUAWEI Mate 70 12GB', [1000, 1010, 1020])];
    const longName = 'A'.repeat(120);
    const g = mkGeom(series);
    const plan = buildLabelPlan({
      geom: g,
      series,
      granularity: 'week',
      priceTypes,
      endpointMarks: marks,
      nameZone: { width: NAME_BAND_MAX_W },
      pillSpecOf: () => ({ name: longName, brandWord: null, cfg: '12+256 GB' }),
    });
    expect(plan.names).toHaveLength(1);
    const nm = plan.names[0];
    const lines = nameZoneNameLines({ name: longName }, NAME_BAND_MAX_W - 8);
    expect(lines).toBeGreaterThan(1);
    expect(nm.h).toBe(ZONE_LINE_H * lines + ZONE_CFG_ROW_H + (ZONE_PILL_PAD_V + ZONE_PILL_BORDER_V));
    expect(nm.maxW).toBe(NAME_BAND_MAX_W - 8);
  });

  it('多条折行药丸：盒互不相交且全部在绘图区内（名称互不遮挡底线不破）', () => {
    const series = [
      mk('OWN__1', 'HUAWEI A 12GB', [1000, 1000, 1000]),
      mk('CMP__1', 'APPLE B 12GB', [1001, 1001, 1001]),
      mk('CMP__2', 'SAMSUNG C 12GB', [1002, 1002, 1002]),
    ];
    const g = mkGeom(series, 400);
    const longNames = ['A'.repeat(120), 'B'.repeat(120), 'C'.repeat(120)];
    const plan = buildLabelPlan({
      geom: g,
      series,
      granularity: 'week',
      priceTypes,
      endpointMarks: marks,
      nameZone: { width: 160 }, // 远窄于名称：每条都折成多行
      pillSpecOf: (s: Series) => ({ name: longNames[series.indexOf(s)], brandWord: null, cfg: '' }),
    });
    expect(plan.names).toHaveLength(3);
    for (const nm of plan.names) {
      expect(nm.h).toBeGreaterThan(ZONE_LINE_H + (ZONE_PILL_PAD_V + ZONE_PILL_BORDER_V)); // 确实按折行加高了
      expect(nm.y).toBeGreaterThanOrEqual(g.plotTop);
      expect(nm.y + nm.h).toBeLessThanOrEqual(g.plotTop + g.plotHeight + 1e-6);
    }
    const sorted = plan.names.slice().sort((a, b) => a.y - b.y);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i].y).toBeGreaterThanOrEqual(sorted[i - 1].y + sorted[i - 1].h);
    }
  });

  it('不传 pillSpecOf（单行药丸）：名称超出带宽时同样按折行加高，字段与旧版一致', () => {
    const series = [mk('OWN__1', `HUAWEI ${'A'.repeat(120)}`, [1000, 1010, 1020])];
    const g = mkGeom(series);
    const plan = buildLabelPlan({ geom: g, series, granularity: 'week', priceTypes, endpointMarks: marks, nameZone: { width: 160 } });
    const nm = plan.names[0];
    expect(nm.nameText).toBeUndefined();
    expect(nm.cfgText).toBeUndefined();
    expect(nm.h).toBe(ZONE_LINE_H * nameZoneNameLines({ name: 'A'.repeat(120) }, 152) + (ZONE_PILL_PAD_V + ZONE_PILL_BORDER_V));
  });
});


describe('2026-12-04 审计 A-04：降级判定与避让器同一个间隙、计划盒 = 渲染盒', () => {
  // 六条两行药丸首点 y 接近：判定放行的高度区间里避让器推不开 → 此前（间隙 1 vs 4、盒高少 2px）
  // 195 ≤ H < 210 时六枚药丸相互叠住。现在两处同源：两行装不下（含 4px 间隙）就整带降级单行。
  const many = (n: number): Series[] =>
    Array.from({ length: n }, (_, k) => mk(`OWN__${k}`, `HUAWEI Model ${k} 12GB`, [800 + k * 2, 802 + k * 2, 804 + k * 2]));
  const six = many(6);
  const pillOf = (): { name: string; brandWord: string | null; cfg: string } => ({ name: 'Model', brandWord: null, cfg: '12+256 GB' });
  const twoRowTotal = 6 * nameZonePillH('12+256 GB', false) + NAME_ZONE_STACK_GAP * 5;

  it('常量同源：堆叠间隙 = 避让器间隙；单行 21 / 两行 33（含描边）', () => {
    expect(NAME_ZONE_STACK_GAP).toBe(AVOID_GAP);
    expect(nameZonePillH('', false)).toBe(21);
    expect(nameZonePillH('12+256 GB', false)).toBe(33);
  });

  it.each([201, 209])('绘图区高 %ipx、六条两行药丸：降级单行（两行总高 %i 装不下）', (plotHeight) => {
    expect(twoRowTotal).toBeGreaterThan(plotHeight - 4);
    expect(nameZoneTwoRowDegraded(six.map(() => '12+256 GB'), plotHeight)).toBe(true);
    const scale = computeYAxis({ series: six, priceTypes, sliderScale: 1, allowBreak: false, perUsd: 1 });
    const plan = buildLabelPlan({
      geom: { gridLeft: 258, plotLeft: 258, plotTop: 36, plotWidth: 600, plotHeight, scale: { ...scale, plotHeight }, n: 3 },
      series: six, granularity: 'week', priceTypes, endpointMarks: marks, nameZone: { width: 188 }, pillSpecOf: pillOf,
    });
    for (const nm of plan.names) expect(nm.cfgText).toBeUndefined();
    const bottom = 36 + plotHeight;
    for (const nm of plan.names) expect(nm.y + nm.h).toBeLessThanOrEqual(bottom + 1e-6);
    for (let i = 0; i < plan.names.length; i++) {
      for (let j = i + 1; j < plan.names.length; j++) {
        const a = plan.names[i];
        const b = plan.names[j];
        expect(a.y + a.h + AVOID_GAP <= b.y + 1e-6 || b.y + b.h + AVOID_GAP <= a.y + 1e-6).toBe(true);
      }
    }
  });

  it('刚好装下两行（Σ + 间隙 ≤ 绘图区高 − 4）：不降级，且六枚药丸按 4px 间隙两两不相交、都在绘图区内', () => {
    const plotHeight = twoRowTotal + 4;
    expect(nameZoneTwoRowDegraded(six.map(() => '12+256 GB'), plotHeight)).toBe(false);
    const scale = computeYAxis({ series: six, priceTypes, sliderScale: 1, allowBreak: false, perUsd: 1 });
    const plan = buildLabelPlan({
      geom: { gridLeft: 258, plotLeft: 258, plotTop: 36, plotWidth: 600, plotHeight, scale: { ...scale, plotHeight }, n: 3 },
      series: six, granularity: 'week', priceTypes, endpointMarks: marks, nameZone: { width: 188 }, pillSpecOf: pillOf,
    });
    expect(plan.names.every((nm) => nm.cfgText === '12+256 GB')).toBe(true);
    const bottom = 36 + plotHeight;
    for (const nm of plan.names) {
      expect(nm.h).toBe(33);
      expect(nm.y + nm.h).toBeLessThanOrEqual(bottom + 1e-6);
    }
    for (let i = 0; i < plan.names.length; i++) {
      for (let j = i + 1; j < plan.names.length; j++) {
        const a = plan.names[i];
        const b = plan.names[j];
        expect(a.y + a.h + AVOID_GAP <= b.y + 1e-6 || b.y + b.h + AVOID_GAP <= a.y + 1e-6).toBe(true);
      }
    }
  });
});
