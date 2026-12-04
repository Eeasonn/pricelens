// C3 批（2026-12-04 审计余项）纯函数回归：阈值草稿校验 / 换算等。node 环境，不渲染组件。
import { describe, expect, it } from 'vitest';
import { DEFAULT_CLEAN_CONFIG } from '../../../data/adminApi';
import { momSeriesOf, momWindowOf } from '../priceReference';
import { estimateImportSideEffects, hasImportSideEffects, recrawlKeyOf, treeKeyOf } from '../importSideEffects';
import { localizeReason } from '../useDraftRows';
import {
  THRESHOLD_FIELDS, formatThresholds, isDefaultThresholds, mergeThresholdDraft, thresholdDiffKeys,
  thresholdDisplayValue, thresholdInputBounds, thresholdStoredValue, thresholdText, validateThresholdDraft,
} from '../cleanThresholds';

const field = (key: string) => THRESHOLD_FIELDS.find((f) => f.key === key)!;

describe('C-23 异常阈值草稿：保存前校验与换算', () => {
  it('字段范围与服务端 CLEAN_BOUNDS 逐项一致；百分比字段的输入框范围是 ×100', () => {
    const stored = Object.fromEntries(THRESHOLD_FIELDS.map((f) => [f.key, [f.min, f.max]]));
    expect(stored).toEqual({
      outlier_factor: [1.05, 20],
      mom_ratio: [0.01, 5],
      cross_platform_ratio: [0.01, 5],
      version_diff_ratio: [0.01, 5],
      rrp_ratio_low: [0.1, 5],
      rrp_ratio_high: [1, 20],
    });
    expect(thresholdInputBounds(field('mom_ratio'))).toEqual({ min: 1, max: 500, step: 0.1 });
    expect(thresholdInputBounds(field('outlier_factor'))).toEqual({ min: 1.05, max: 20, step: 0.1 });
  });

  it('清空输入（显式置空）被拦并指明字段；没动过的字段沿用现值、不算空', () => {
    const cur = { ...DEFAULT_CLEAN_CONFIG, mom_ratio: 0.3 };
    expect(validateThresholdDraft(cur, {})).toBeNull();
    expect(validateThresholdDraft(cur, { mom_ratio: undefined })).toEqual({ field: 'mom_ratio', text: '环比波动未填写' });
    // 草稿里是 NaN 同样算没填
    expect(validateThresholdDraft(cur, { rrp_ratio_high: Number.NaN })?.text).toBe('划线价比例上限未填写');
  });

  it('越界被拦：提示里用界面显示的单位（百分比字段给 1–500，不是 0.01–5）', () => {
    const cur = DEFAULT_CLEAN_CONFIG;
    expect(validateThresholdDraft(cur, { mom_ratio: 0.001 })).toEqual({ field: 'mom_ratio', text: '环比波动应在 1–500 之间' });
    expect(validateThresholdDraft(cur, { mom_ratio: 6 })?.text).toBe('环比波动应在 1–500 之间');
    expect(validateThresholdDraft(cur, { outlier_factor: 1.01 })?.text).toBe('极值倍率应在 1.05–20 之间');
    expect(validateThresholdDraft(cur, { outlier_factor: 1.05, mom_ratio: 0.01, version_diff_ratio: 5 })).toBeNull();
  });

  it('划线价比例上限须大于下限（改动任一侧都按合并后的值比较）', () => {
    const cur = { ...DEFAULT_CLEAN_CONFIG, rrp_ratio_low: 1.0, rrp_ratio_high: 2.0 };
    expect(validateThresholdDraft(cur, { rrp_ratio_low: 2 })?.text).toBe('划线价比例上限须大于下限');
    expect(validateThresholdDraft(cur, { rrp_ratio_high: 1 })?.text).toBe('划线价比例上限须大于下限');
    expect(validateThresholdDraft(cur, { rrp_ratio_low: 1.5, rrp_ratio_high: 1.6 })).toBeNull();
  });

  it('百分比换算保留一位小数：0.205 显示 20.5、写回仍是 0.205（不再变成 0.21）', () => {
    const mom = field('mom_ratio');
    expect(thresholdDisplayValue(mom, 0.205)).toBe(20.5);
    expect(thresholdStoredValue(mom, 20.5)).toBe(0.205);
    expect(thresholdDisplayValue(mom, 0.3333)).toBe(33.3);
    expect(thresholdDisplayValue(mom, 0.2)).toBe(20);
    // 非百分比字段不换算
    expect(thresholdDisplayValue(field('outlier_factor'), 1.8)).toBe(1.8);
  });

  it('提交时只覆盖动过的字段；被清空的字段不会把现值抹掉（调用前须先过校验）', () => {
    const cur = { ...DEFAULT_CLEAN_CONFIG, mom_ratio: 0.2055, cross_platform_ratio: 0.3333 };
    expect(mergeThresholdDraft(cur, { outlier_factor: 2 })).toEqual({ ...cur, outlier_factor: 2 });
    expect(mergeThresholdDraft(cur, { mom_ratio: undefined })).toEqual(cur);
    expect(mergeThresholdDraft(cur, {})).toEqual(cur);
  });

  it('旧值文案：只列指定的字段、去掉多余的 0；与默认值的差异按定义顺序', () => {
    const cur = { ...DEFAULT_CLEAN_CONFIG, mom_ratio: 0.3, outlier_factor: 2 };
    expect(formatThresholds(cur, thresholdDiffKeys(cur, DEFAULT_CLEAN_CONFIG))).toBe('极值倍率 2倍 · 环比波动 30%');
    expect(formatThresholds(DEFAULT_CLEAN_CONFIG)).toBe('极值倍率 1.8倍 · 环比波动 20% · 跨平台偏离 25% · 同周版本价差 25% · 划线价比例下限 1倍 · 划线价比例上限 2倍');
    expect(thresholdText(field('rrp_ratio_high'), undefined)).toBe('');
    expect(isDefaultThresholds(cur, DEFAULT_CLEAN_CONFIG)).toBe(false);
    expect(isDefaultThresholds(DEFAULT_CLEAN_CONFIG, DEFAULT_CLEAN_CONFIG)).toBe(true);
  });
});

describe('C-24 环比参考窗口对齐到被标记的跳变', () => {
  const rows = ['2026W45', '2026W46', '2026W47', '2026W48'].map((w, i) => ({
    行ID: `P${i}`, 周: w, 平台: 'OZON', 平台成交价: String([100, 110, 150, 155][i]), 采信: '', 是否套装: '否',
  }));
  const momIssue = { kind: 'mom', key: ['RU', 'OZON', 'HUAWEI', 'M', '12+256GB', '2026W46→2026W47'], rowIds: ['P1', 'P2'], detail: '' };

  it('momSeriesOf 的窗口上界由调用方给：截至 a 周看不到 a→b，截至 b 周才看得到', () => {
    const untilA = momSeriesOf(rows, 'OZON', '2026W46');
    expect(untilA.map((x) => x.week)).toEqual(['2026W45', '2026W46']);
    const untilB = momSeriesOf(rows, 'OZON', '2026W47');
    expect(untilB.map((x) => x.week)).toEqual(['2026W45', '2026W46', '2026W47']);
    expect(untilB[2]?.mom).toBe(36.4); // 110 → 150
  });

  it('momWindowOf：本行是 a 行时窗口延到 b；本行是 b 行或与问题无关时不变', () => {
    expect(momWindowOf([momIssue], 'P1', '2026W46')).toEqual({ upto: '2026W47', jumps: [{ from: '2026W46', to: '2026W47' }] });
    expect(momWindowOf([momIssue], 'P2', '2026W47')).toEqual({ upto: '2026W47', jumps: [{ from: '2026W46', to: '2026W47' }] });
    expect(momWindowOf([momIssue], 'P3', '2026W48')).toEqual({ upto: '2026W48', jumps: [] });
    // 中间周同时是上一对的 b 与下一对的 a：两个跳变都带上
    const next = { ...momIssue, key: [...momIssue.key.slice(0, -1), '2026W47→2026W48'], rowIds: ['P2', 'P3'] };
    const both = momWindowOf([momIssue, next], 'P2', '2026W47');
    expect(both.upto).toBe('2026W48');
    expect(both.jumps.map((j) => j.to)).toEqual(['2026W47', '2026W48']);
  });

  it('momWindowOf 只认环比问题，key 末项不是「a→b」时忽略', () => {
    const odd = { kind: 'mom', key: ['RU', 'OZON'], rowIds: ['P1'] };
    expect(momWindowOf([odd], 'P1', '2026W46')).toEqual({ upto: '2026W46', jumps: [] });
    const other = { kind: 'outlier', key: ['RU', 'OZON', '2026W46→2026W47'], rowIds: ['P1'] };
    expect(momWindowOf([other], 'P1', '2026W46')).toEqual({ upto: '2026W46', jumps: [] });
  });
});

describe('C-26 价格主表导入的连带新增预估（与服务端 _plan_write 同口径）', () => {
  const price = (over: Record<string, string>): Record<string, string> => ({
    行ID: '', 国家编码: 'RU', 国家名: 'R国', 平台: 'OZON', 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 90', 配置1: '12+256GB',
    配置2: '', 配置3: '', 配置4: '', 网络制式: '', 材质: '', 周: '2026W48', 新增型号: '', 系列: '', 新增平台: '', 新增国家: '',
    ...over,
  });
  const tree = [price({ 产业: '手机', 品牌: 'HUAWEI', 型号: 'Pura 90', 配置1: '12+256GB' })];
  const tables = {
    tree,
    countries: [{ 行ID: 'C1', 国家编码: 'RU' }],
    time: [{ 行ID: 'T1', 周: '2026W48' }],
    openTasks: [price({ 行ID: 'R1', 国家编码: 'CN', 型号: 'NewModel', 周: '2026W49', 平台: '京东' })],
  };

  it('新型号 / 同批后续配置、未登记的国家与周、新平台声明、命中的待补采任务各计各的', () => {
    const fx = estimateImportSideEffects(
      [
        { row: price({ 型号: 'NewModel', 配置1: '12+256GB', 国家编码: 'CN', 国家名: '中国', 周: '2026W49', 平台: '京东', 新增型号: '是', 系列: 'New', 新增平台: '是' }), isNew: true },
        // 同批后面同型号、配置不在树里的行：一并补进产品树（即便自己没再声明）
        { row: price({ 型号: 'NewModel', 配置1: '12+512GB', 国家编码: 'CN', 国家名: '中国', 周: '2026W49', 平台: '京东', 新增平台: '是' }), isNew: true },
        // 同一个配置再来一行：不重复计
        { row: price({ 型号: 'NewModel', 配置1: '12+512GB', 国家编码: 'CN', 周: '2026W49', 平台: '天猫' }), isNew: false },
        // 已在树里、已登记的国家与周：不产生连带
        { row: price({ 行ID: 'P0000001', 国家编码: 'RU', 周: '2026W48' }), isNew: false },
      ],
      tables,
    );
    expect(fx.tree).toHaveLength(2);
    expect(fx.countries).toEqual([{ code: 'CN', name: '中国', platform: '京东' }]); // 默认平台取本批第一条该国家行
    expect(fx.weeks).toEqual(['2026W49']);
    expect(fx.platforms).toEqual(['京东']); // 天猫那行没声明，不计；声明去重
    expect(fx.tasks, '新插入的行命中待补采任务（同一定位键的任务都算了结）').toBe(1);
    expect(hasImportSideEffects(fx)).toBe(true);
  });

  it('更新已有行命中待补采任务不算了结（只有新插入的价格行才会）', () => {
    const sameKey = { 国家编码: 'CN', 型号: 'NewModel', 周: '2026W49', 平台: '京东' };
    const openTasks = [{ ...tables.openTasks[0]!, ...price(sameKey) }, { ...price(sameKey), 行ID: 'R2', 版本说明: '补采' }];
    const asNew = estimateImportSideEffects([{ row: price({ 行ID: 'R1', ...sameKey }), isNew: true }], { ...tables, openTasks });
    const asUpdate = estimateImportSideEffects([{ row: price({ 行ID: 'R1', ...sameKey }), isNew: false }], { ...tables, openTasks });
    expect(asNew.tasks, '同一 周 × 产品 × 平台 的两条待补采任务都算了结').toBe(2);
    expect(asUpdate.tasks).toBe(0);
  });

  it('没有任何连带时不显示（全 0 / 空数组）', () => {
    expect(hasImportSideEffects(null)).toBe(false);
    expect(hasImportSideEffects(estimateImportSideEffects([], tables))).toBe(false);
    // 只改已有行、各表都已登记：没有任何连带
    expect(hasImportSideEffects(estimateImportSideEffects([{ row: price({ 行ID: 'P0000001' }), isNew: false }], tables))).toBe(false);
    expect(estimateImportSideEffects([], tables)).toEqual({ tree: [], countries: [], weeks: [], platforms: [], tasks: 0 });
  });

  it('treeKeyOf / recrawlKeyOf 去首尾空白后比对（与服务端 row_key_of / recrawl_key_of 同口径）', () => {
    expect(treeKeyOf(price({ 产业: ' 手机 ', 型号: ' Pura 90' }))).toBe(treeKeyOf(price({})));
    expect(recrawlKeyOf(price({ 平台: ' OZON ' }))).toBe(recrawlKeyOf(price({})));
    expect(recrawlKeyOf(price({ 平台: 'DNS' }))).not.toBe(recrawlKeyOf(price({})));
  });
});

describe('C-27 校验原因里的「第 N 行」定位（前端半）', () => {
  it('localizeReason：给每个「第 N 行」补括注；noteOf 返回 null 时保持原文', () => {
    expect(localizeReason('行键与第 2 行重复', () => '原文件第 7 行')).toBe('行键与第 2 行（原文件第 7 行）重复');
    expect(localizeReason('行键与第 12 行重复', () => null)).toBe('行键与第 12 行重复');
    expect(localizeReason('行ID「P1」与第3行重复；行键与第 3 行重复', (n) => (n === 3 ? 'A 行' : null))).toBe('行ID「P1」与第3行（A 行）重复；行键与第 3 行（A 行）重复');
    expect(localizeReason('必填列「平台」为空', () => 'x')).toBe('必填列「平台」为空');
    // 已经带括注的不重复追加
    // 幂等：已带括注的不再追加，括注里的「原文件第 7 行」也不会被再套一层
    expect(localizeReason('行键与第 2 行（原文件第 7 行）重复', () => '原文件第 9 行')).toBe('行键与第 2 行（原文件第 7 行）重复');
    expect(localizeReason(localizeReason('行键与第 2 行重复', (n) => `原文件第 ${n + 5} 行`), (n) => `原文件第 ${n + 5} 行`))
      .toBe('行键与第 2 行（原文件第 7 行）重复');
  });
});
