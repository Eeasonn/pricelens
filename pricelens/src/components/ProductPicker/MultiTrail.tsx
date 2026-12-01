// ============================================================
// 多选添加产品组的「将带出」预览（2026-12-01 深夜 Eason 规则 3）：勾选主品后系统自动按对标矩阵带出竞品；
// 存过的模板里有同主品的组则按模板（与矩阵冲突以模板为主）。这一栏列出每个已勾主品将带出的竞品与来源。
// ============================================================
import { color, font, formatPrice, radius } from '../../theme/tokens';
import BrandDot, { brandLabelOf } from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf, referencePriceOf } from '../ProductCascader/tree';
import { useTreeData } from './pickerBits';
import type { ProductSelection } from '../../state/filtersTypes';
import { selKey } from '../../state/mainSelection';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;

export default function MultiTrail({ pendingMains, compsOf, currency }: {
  pendingMains: ProductSelection[];
  compsOf: (sel: ProductSelection) => ProductSelection[];
  currency: 'usd' | 'local';
}) {
  const { romramByKey } = useTreeData();
  const row = (sel: ProductSelection, lead: boolean, tag?: string) => {
    const node = romramByKey.get(`${sel.modelId}|${sel.romram}`);
    const price = referencePriceOf(node, currency);
    return (
      <div key={`${lead ? 'm' : 'c'}-${selKey(sel)}`} data-testid={lead ? 'multi-trail-main' : 'multi-trail-comp'} style={{ height: 28, display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px', borderRadius: 4, background: lead ? '#f3f8ff' : 'transparent' }}>
        <BrandDot brand={brandOfModel(sel.modelId)} />
        <span style={{ fontSize: 12, color: color.mute, flexShrink: 0 }}>{brandLabelOf(brandOfModel(sel.modelId))}</span>
        <span className="lpl-ellipsis" style={{ fontSize: 12, color: color.ink, minWidth: 0 }}>{modelNameOf(sel.modelId)}</span>
        <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute, flexShrink: 0 }}>{configTextOf(sel.romram)}</span>
        <span className="tnum" style={{ ...NUM, width: 56, flexShrink: 0, textAlign: 'right', fontSize: 11, color: color.mute }}>{price == null ? '暂无价格' : formatPrice(Math.round(price), currency)}</span>
        {tag && <span style={{ fontSize: 11, color: color.mute, flexShrink: 0 }}>{tag}</span>}
      </div>
    );
  };
  return (
    <div data-testid="multi-trail" style={{ flex: 1, minWidth: 0, marginLeft: 8, borderRadius: `0 0 ${radius.card}px ${radius.card}px`, boxShadow: 'inset 0 0 0 1px #ebebeb', background: color.canvas, padding: 4, display: 'flex', flexDirection: 'column', gap: 2, overflowY: 'auto' }}>
      <div style={{ height: 28, display: 'flex', alignItems: 'center', padding: '0 8px', fontSize: 11, color: color.mute }}>
        勾选主品后自动带出竞品：有存过的模板按模板，否则按对标矩阵
      </div>
      {pendingMains.length === 0 && <div style={{ padding: '8px 8px', fontSize: 12, color: color.mute }}>还没有勾选主品</div>}
      {pendingMains.flatMap((sel) => {
        const comps = compsOf(sel);
        return [row(sel, true, comps.length ? undefined : '暂无竞品配置'), ...comps.map((c) => row(c, false))];
      })}
    </div>
  );
}
