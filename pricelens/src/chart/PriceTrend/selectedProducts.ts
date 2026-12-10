// 多平台对比的产品切换范围：只允许在顶部筛选器已经选中的产品之间换，
// 不再另开一套全量产品树。顺序 = 选择浮窗卡序，卡内主品在前、对比在后；
// 同型号 + 同配置（忽略空格）只出现一次。
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';

export interface SelectedProductPick {
  modelId: string;
  romram: string;
  skuIds?: string[];
}

const basePickKey = (s: { modelId: string; romram: string }): string => `${s.modelId}|${s.romram.replace(/\s+/g, '')}`;
const skuSigOf = (skuIds?: readonly string[]): string =>
  skuIds && skuIds.length > 0 ? [...skuIds].sort().join('+') : '';

export function selectedProductKeyOf(s: SelectedProductPick): string {
  const sig = skuSigOf(s.skuIds);
  return sig ? `${basePickKey(s)}#${sig}` : basePickKey(s);
}

export function sameSelectedProduct(a: SelectedProductPick, b: SelectedProductPick): boolean {
  if (basePickKey(a) !== basePickKey(b)) return false;
  const sigA = skuSigOf(a.skuIds);
  const sigB = skuSigOf(b.skuIds);
  if (sigA && sigB) return sigA === sigB;
  return true;
}

export function selectedProductsOf(mains: MainProduct[]): SelectedProductPick[] {
  const raw: ProductSelection[] = [];
  const skuSigsByBase = new Map<string, Set<string>>();
  const collect = (s: ProductSelection | null | undefined): void => {
    if (!s) return;
    raw.push(s);
    const sig = skuSigOf(s.skuIds);
    if (!sig) return;
    const base = basePickKey(s);
    let set = skuSigsByBase.get(base);
    if (!set) skuSigsByBase.set(base, (set = new Set()));
    set.add(sig);
  };
  for (const card of mains) {
    collect(card.main);
    for (const c of card.compares) collect(c);
  }
  const seen = new Set<string>();
  const out: SelectedProductPick[] = [];
  for (const s of raw) {
    const base = basePickKey(s);
    const hasDistinctVariants = (skuSigsByBase.get(base)?.size ?? 0) > 1;
    const key = hasDistinctVariants ? `${base}#${skuSigOf(s.skuIds)}` : base;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ modelId: s.modelId, romram: s.romram, skuIds: s.skuIds });
  }
  return out;
}

/** 进入多平台对比时的默认产品：第一张有主品的卡的主品；否则清单第一项。 */
export function preferredSelectedProduct(mains: MainProduct[], options: SelectedProductPick[]): SelectedProductPick | null {
  const main = mains.find((c) => c.main)?.main;
  if (main) {
    const exact = options.find((o) => sameSelectedProduct(o, main));
    if (exact) return exact;
    const base = basePickKey(main);
    const hit = options.find((o) => basePickKey(o) === base);
    if (hit) return hit;
  }
  return options[0] ?? null;
}
