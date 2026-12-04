// ============================================================
// 异常检测阈值弹窗的纯逻辑（2026-12-04 审计 C-23）
//  · 阈值字段只有这一份定义：范围与服务端 store.CLEAN_BOUNDS 一致（服务端是最终校验，这里只为提交前即时提示）。
//  · 草稿只存「用户动过的字段」：没动的字段提交时沿用服务端现值——手改配置文件里的 20.55% 不会被界面的
//    显示精度悄悄改掉（此前百分比 Math.round，0.205 打开显示 21、保存后变成 0.21）。
//  · 清空输入 = 该字段显式置空（值 undefined），保存前拦住并指明是哪一项（此前清空后仍提交旧值）。
// ============================================================
import type { CleanConfig } from '../../data/adminApi';

export type CleanKey = keyof CleanConfig;

/** 草稿：只含动过的字段；值为 undefined 表示被清空 */
export type ThresholdDraft = Partial<Record<CleanKey, number | undefined>>;

export interface ThresholdFieldDef {
  key: CleanKey;
  /** 界面显示名 */
  label: string;
  /** 一句口径说明（默认值由界面另行拼在后面） */
  hint: string;
  /** 存储值的范围（与服务端 CLEAN_BOUNDS 一致；百分比字段是 0–1 的比例） */
  min: number;
  max: number;
  /** 输入框的步长（按界面显示的单位，不换算） */
  step: number;
  /** 界面显示的小数位 */
  precision: number;
  /** 存 0–1 的比例、界面显示成 1–100 的百分数 */
  percent: boolean;
  unit: string;
  testId: string;
}

export const THRESHOLD_FIELDS: ThresholdFieldDef[] = [
  { key: 'outlier_factor', label: '极值倍率', hint: '偏离同国同配置历史中位超过此倍率或低于其倒数', min: 1.05, max: 20, step: 0.1, precision: 2, percent: false, unit: '倍', testId: 'threshold-outlier' },
  { key: 'mom_ratio', label: '环比波动', hint: '同平台相邻有价周本币涨跌幅超过此比例', min: 0.01, max: 5, step: 0.1, precision: 1, percent: true, unit: '%', testId: 'threshold-mom' },
  { key: 'cross_platform_ratio', label: '跨平台偏离', hint: '同周多平台本币价偏离当周中位超过此比例', min: 0.01, max: 5, step: 0.1, precision: 1, percent: true, unit: '%', testId: 'threshold-cross-platform' },
  { key: 'version_diff_ratio', label: '同周候选价差', hint: '同周同平台多候选最高较最低高出此比例', min: 0.01, max: 5, step: 0.1, precision: 1, percent: true, unit: '%', testId: 'threshold-version-diff' },
  { key: 'rrp_ratio_low', label: '划线价比例下限', hint: '划线价 ÷ 成交价低于此值', min: 0.1, max: 5, step: 0.1, precision: 2, percent: false, unit: '倍', testId: 'threshold-rrp-low' },
  { key: 'rrp_ratio_high', label: '划线价比例上限', hint: '划线价 ÷ 成交价高于此值', min: 1, max: 20, step: 0.1, precision: 2, percent: false, unit: '倍', testId: 'threshold-rrp-high' },
];

const roundTo = (n: number, digits: number): number => {
  const k = 10 ** digits;
  return Math.round(n * k) / k;
};

/** 存储值 → 输入框显示值（百分比字段 ×100，按字段精度取整） */
export function thresholdDisplayValue(f: ThresholdFieldDef, stored: number): number {
  return roundTo(f.percent ? stored * 100 : stored, f.precision);
}

/** 输入框的值 → 存储值（百分比字段 ÷100；比例保留三位小数，对应界面的 0.1%） */
export function thresholdStoredValue(f: ThresholdFieldDef, typed: number): number {
  return f.percent ? roundTo(typed / 100, 3) : typed;
}

/** 数字 → 给人看的短文本（去掉多余的 0：1.8 / 20 / 1） */
const numText = (n: number): string => String(roundTo(n, 4));

/** 单个阈值的值 + 单位（「1.8 倍」「20%」）；没有数值时为空串 */
export function thresholdText(f: ThresholdFieldDef, stored: number | undefined): string {
  return typeof stored === 'number' && Number.isFinite(stored) ? `${numText(thresholdDisplayValue(f, stored))}${f.unit}` : '';
}

/** 一组阈值 → 「极值 1.8 倍 · 环比 20%」这样的短句；keys 为空时列出全部字段 */
export function formatThresholds(config: CleanConfig, keys?: CleanKey[]): string {
  const list = (keys && keys.length ? keys : THRESHOLD_FIELDS.map((f) => f.key));
  const byKey = new Map(THRESHOLD_FIELDS.map((f) => [f.key, f]));
  return list
    .map((k) => {
      const f = byKey.get(k);
      if (!f) return '';
      const text = thresholdText(f, config[k]);
      return text ? `${f.label} ${text}` : '';
    })
    .filter(Boolean)
    .join(' · ');
}

/** 两份阈值里取值不同的字段（保持定义顺序） */
export function thresholdDiffKeys(a: CleanConfig, b: CleanConfig): CleanKey[] {
  return THRESHOLD_FIELDS.filter((f) => a[f.key] !== b[f.key]).map((f) => f.key);
}

export function isDefaultThresholds(current: CleanConfig, defaults: CleanConfig): boolean {
  return thresholdDiffKeys(current, defaults).length === 0;
}

/** 输入框用的下限 / 上限（百分比字段换算成 1–100）；步长本来就按显示单位定义，原样返回 */
export function thresholdInputBounds(f: ThresholdFieldDef): { min: number; max: number; step: number } {
  const k = f.percent ? 100 : 1;
  return { min: roundTo(f.min * k, f.precision), max: roundTo(f.max * k, f.precision), step: f.step };
}

/** 保存前校验：返回第一条不合法的原因；全部合法返回 null */
export function validateThresholdDraft(
  current: CleanConfig,
  draft: ThresholdDraft,
): { field: CleanKey; text: string } | null {
  for (const f of THRESHOLD_FIELDS) {
    const v = f.key in draft ? draft[f.key] : current[f.key];
    if (v == null || !Number.isFinite(v)) return { field: f.key, text: `${f.label}未填写` };
    if (v < f.min || v > f.max) {
      const b = thresholdInputBounds(f);
      return { field: f.key, text: `${f.label}应在 ${b.min}–${b.max} 之间` };
    }
  }
  const low = 'rrp_ratio_low' in draft ? draft.rrp_ratio_low : current.rrp_ratio_low;
  const high = 'rrp_ratio_high' in draft ? draft.rrp_ratio_high : current.rrp_ratio_high;
  if (low != null && high != null && high <= low) return { field: 'rrp_ratio_high', text: '划线价比例上限须大于下限' };
  return null;
}

/** 草稿 → 要提交的完整阈值：动过的字段用草稿，其余沿用现值（调用前须先过 validateThresholdDraft） */
export function mergeThresholdDraft(current: CleanConfig, draft: ThresholdDraft): CleanConfig {
  const out = { ...current };
  for (const f of THRESHOLD_FIELDS) {
    const v = draft[f.key];
    if (v != null && Number.isFinite(v)) out[f.key] = v;
  }
  return out;
}
