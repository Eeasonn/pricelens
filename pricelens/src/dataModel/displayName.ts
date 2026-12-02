// ============================================================
// 产品显示名（Eason 2026-12-02「传播名」）：全站所有小药丸 / 悬停卡 / 选品器 / 明细表里的产品名
// 一律走这里——产品树「传播名」列有值就用它（原文，不再做任何品牌词处理），空 = 回落型号 model_name。
// 传播名是数据（产品树一列），不是前端逻辑：哪些型号需要维护由产品树决定，代码里不写任何品牌 / 型号特判。
// 注意：匹配、键、导入导出、搜索的原始字段仍是 model_name；这里只管呈现。
// （命名区别于 ProductPicker/displayName.ts 的窄位展示名 displayNameOf(name, siblings)——那个只去尾部尺寸。）
// ============================================================

/** 产品显示名：传播名 ‖ 型号（传播名按 trim 后判空；旧包没有 marketing_name 字段 = 全部回落型号） */
export function productDisplayName(p: { model_name: string; marketing_name?: string | null }): string {
  const marketing = (p.marketing_name ?? '').trim();
  return marketing || p.model_name;
}

/** 是否维护了传播名（药丸不显品牌时据此决定要不要再做「去品牌词」处理：有传播名 = 原文直接用） */
export function hasMarketingName(p: { marketing_name?: string | null }): boolean {
  return (p.marketing_name ?? '').trim() !== '';
}
