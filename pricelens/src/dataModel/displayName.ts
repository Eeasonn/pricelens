// ============================================================
// 产品显示名（Eason 2026-12-02「传播名」）：全站所有小药丸 / 悬停卡 / 选品器 / 明细表里的产品名
// 一律走这里——产品树「传播名」列有值就用它（原文，不再做任何品牌词处理），空 = 回落型号 model_name。
// 传播名是数据（产品树一列），不是前端逻辑：哪些型号需要维护由产品树决定，代码里不写任何品牌 / 型号特判。
// 新版采前清单与产品树共用 product_name，兼容只有 marketing_name 的旧包。
// （命名区别于 ProductPicker/displayName.ts 的窄位展示名 displayNameOf(name, siblings)——那个只去尾部尺寸。）
// ============================================================

/** 产品显示名：传播名 ‖ 型号（传播名按 trim 后判空；旧包没有 marketing_name 字段 = 全部回落型号） */
export function productDisplayName(p: { model_name: string; product_name?: string | null; marketing_name?: string | null }): string {
  return p.product_name?.trim() || p.marketing_name?.trim() || p.model_name;
}

/** 是否维护了传播名（药丸不显品牌时据此决定要不要再做「去品牌词」处理：有传播名 = 原文直接用） */
export function hasMarketingName(p: { marketing_name?: string | null }): boolean {
  return (p.marketing_name ?? '').trim() !== '';
}

const BRAND_LABEL_EXCEPTIONS: Record<string, string> = {
  'TP-LINK': 'TP-Link',
  HP: 'HP',
  ZTE: 'ZTE',
  TCL: 'TCL',
  JBL: 'JBL',
  ASUS: 'ASUS',
  OPPO: 'OPPO',
  WHOOP: 'WHOOP',
};
const capWord = (w: string): string => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w);

/** 品牌枚举值 → 展示名（通用大小写规则 + 少量例外） */
export function brandLabelOf(brand: string): string {
  const b = (brand ?? '').trim();
  if (!b) return b;
  if (BRAND_LABEL_EXCEPTIONS[b]) return BRAND_LABEL_EXCEPTIONS[b];
  if (b !== b.toUpperCase()) return b;
  return b.split(/(\s+|-)/).map((part) => (/^(\s+|-)$/.test(part) ? part : capWord(part))).join('');
}

/** 型号名规范化键（与服务端 nk 同口径）：NFKC → 小写 → 去空白与标点，+ 号保留 */
export function nameKey(s: string): string {
  return (s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s–—/\\()（）[\]【】"'“”‘’,，.。·:：;；|、\-_`]+/g, '');
}

/** 型号名本身以品牌名开头时去掉重复（数据已清洗，不应出现；保底按 nk 比较） */
export function modelNameWithoutBrand(brand: string, modelName: string): string {
  const label = brandLabelOf(brand);
  const words = modelName.trim().split(/\s+/);
  for (let n = Math.min(words.length - 1, 3); n >= 1; n--) {
    if (nameKey(words.slice(0, n).join(' ')) === nameKey(label) || nameKey(words.slice(0, n).join(' ')) === nameKey(brand)) {
      return words.slice(n).join(' ');
    }
  }
  return modelName.trim();
}

/** 全名 = 品牌显示名 + 标准型号名（型号名已以品牌开头时不重复） */
export function fullModelName(brand: string, modelName: string): string {
  return `${brandLabelOf(brand)} ${modelNameWithoutBrand(brand, modelName)}`.trim();
}
