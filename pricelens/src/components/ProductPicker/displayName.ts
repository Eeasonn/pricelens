// ============================================================
// 窄位展示名（2026-12-01 Figma 方案 A v3 交接说明 §6「型号名显示不下」的实测取舍）：
// 按档位看板已选行（带配置 chip）与推荐浮框里，名称只有约 95–150px；R国 × 平板 69 个型号里
// 7 个全名超过 134px（最长 146）。负责人已定的边界：不靠解析缩写规则、不加宽浮窗、不改两行高的行，
// 「平板可以考虑去掉型号尾部尺寸（如 14.6'）」。本规则只按样式识别尾部尺寸（`NN.N'`），
// 不认型号 / 品牌 / 国家：尾部尺寸去掉后在同组（同列 / 同品牌）出现同名时保留尺寸（8 组只靠尺寸区分的型号）。
// 全名始终在悬停提示与 aria-label 里。
// ============================================================
const TRAILING_SIZE = /\s+\d{1,2}(?:\.\d)?['\u2032\u2019]$/;

export const stripTrailingSize = (name: string): string => name.replace(TRAILING_SIZE, '');

/** 窄位展示名：去掉尾部尺寸（当且仅当去掉后在本组内唯一）；否则原样 */
export function displayNameOf(name: string, siblings: readonly string[]): string {
  const stripped = stripTrailingSize(name);
  if (stripped === name) return name;
  const clash = siblings.some((other) => other !== name && stripTrailingSize(other) === stripped);
  return clash ? name : stripped;
}
