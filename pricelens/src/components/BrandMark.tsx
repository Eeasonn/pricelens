// ============================================================
// 品牌视觉标记（第三轮反馈修订）：品牌图标全线撤下，统一改为
// 品牌色小圆点（8px）放品牌名前；卡片选中/未选中底色逻辑保留在此。
// logo 资产仍保留在 src/assets/brands/（当前未引用、不参与打包）。
// ============================================================
import type { CSSProperties } from 'react';
import { brandColorOf } from '../theme/tokens';

/** 品牌显示名例外表（2026-12-01 C5）：只登记大小写不符合通用规则的品牌。
 *  通用规则：全大写品牌 → 首字母大写、其余小写（HUAWEI → Huawei、HONOR → Honor）；
 *  含连字符 / 空格的逐段处理（GENERAL MOBILE → General Mobile）。这是展示层格式，不改数据。 */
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
  if (b !== b.toUpperCase()) return b; // 已是混合大小写：原样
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
    if (nameKey(words.slice(0, n).join(' ')) === nameKey(label) || nameKey(words.slice(0, n).join(' ')) === nameKey(brand)) return words.slice(n).join(' ');
  }
  return modelName.trim();
}

/** 全名 = 品牌显示名 + 标准型号名（型号名已以品牌开头时不重复） */
export function fullModelName(brand: string, modelName: string): string {
  return `${brandLabelOf(brand)} ${modelNameWithoutBrand(brand, modelName)}`.trim();
}

/** 品牌色小圆点：所有品牌名前的前置标记（筛选器触发器/级联品牌列/图上系列名/钉顶卡片） */
export default function BrandDot({
  brand,
  size = 8,
  style,
}: {
  brand: string;
  size?: number;
  style?: CSSProperties;
}) {
  return (
    <span
      aria-hidden
      style={{
        width: size,
        height: size,
        borderRadius: 9999,
        background: brandColorOf(brand),
        flexShrink: 0,
        display: 'inline-block',
        ...style,
      }}
    />
  );
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
/** 线性混色：t=0 → a，t=1 → b */
function mixRgb(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}
const WHITE: [number, number, number] = [255, 255, 255];
const GRAY: [number, number, number] = [155, 155, 155]; // #9b9b9b 中性灰

/**
 * 卡片底色（第三轮反馈修订）：选中 = 浅品牌色（品牌色掺 18% 灰后大幅提亮，80% 透明度），
 * 未选中 = 所有品牌统一的更浅中性灰。视觉上选中卡暗示品牌调性、未选卡退为背景。
 */
export function brandTintBg(brand: string, selected: boolean): string {
  if (!selected) return 'rgba(241, 241, 241, 0.8)';
  const grayed = mixRgb(hexToRgb(brandColorOf(brand)), GRAY, 0.18);
  const [r, g, b] = mixRgb(grayed, WHITE, 0.91);
  return `rgba(${r}, ${g}, ${b}, 0.8)`;
}
