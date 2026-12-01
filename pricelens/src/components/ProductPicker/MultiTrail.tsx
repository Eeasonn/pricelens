// ============================================================
// 多选添加产品组 · 左侧「已勾主品」小框列（2026-12-01 深夜 Eason 规则 3 + 第四轮「左侧应该有一个个小框，
// 展示产品及其默认的竞品配置，并用圆角框框起来」）：每个已勾主品一个圆角小框 = 主品行 + 将带出的竞品行。
// 竞品来源：存过的模板里有同主品的组 → 按模板（与矩阵冲突以模板为主）；否则按对标矩阵；都没有 → 「暂无竞品配置」
// + 一个按钮「按价格相近」（该主品改用价格相近的前 3 个品牌）+ 管理台「配置对标」入口。
// ============================================================
import { color, font, formatPrice } from '../../theme/tokens';
import BrandDot, { brandLabelOf } from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf, referencePriceOf } from '../ProductCascader/tree';
import { useTreeData } from './pickerBits';
import type { ProductSelection } from '../../state/filtersTypes';
import { selKey } from '../../state/mainSelection';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
const ADMIN_BENCHMARK_HREF = '?p=config&s=benchmark';

/** 某个主品将带出的竞品：viaPrice = 来自「按价格相近」（写入产品卡时登记为价格项） */
export interface MultiComps { comps: ProductSelection[]; viaPrice: boolean }

export default function MultiTrail({ pendingMains, compsOf, currency, onPriceFallback, canEditBenchmark }: {
  pendingMains: ProductSelection[];
  compsOf: (sel: ProductSelection) => MultiComps;
  currency: 'usd' | 'local';
  /** 「暂无竞品配置」→ 按价格相近推荐（Eason 2026-12-01 深夜第四轮：按钮满足两点之一，这里给了其中更顺手的一点） */
  onPriceFallback: (sel: ProductSelection) => void;
  /** 可编辑对标配置（管理台）才显示「配置对标」 */
  canEditBenchmark: boolean;
}) {
  const { romramByKey } = useTreeData();
  const row = (sel: ProductSelection, lead: boolean) => {
    const node = romramByKey.get(`${sel.modelId}|${sel.romram}`);
    const price = referencePriceOf(node, currency);
    return (
      <div key={`${lead ? 'm' : 'c'}-${selKey(sel)}`} data-testid={lead ? 'multi-trail-main' : 'multi-trail-comp'} style={{ height: 24, display: 'flex', alignItems: 'center', gap: 6, padding: '0 6px 0 8px', borderRadius: 4, background: lead ? '#f3f8ff' : 'transparent', minWidth: 0 }}>
        <BrandDot brand={brandOfModel(sel.modelId)} />
        <span style={{ fontSize: 11, color: color.mute, flexShrink: 0 }}>{brandLabelOf(brandOfModel(sel.modelId))}</span>
        <span className="lpl-ellipsis" style={{ fontSize: 12, fontWeight: lead ? 500 : 400, color: color.ink, minWidth: 0 }}>{modelNameOf(sel.modelId)}</span>
        <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute, flexShrink: 0 }}>{configTextOf(sel.romram)}</span>
        <span className="tnum" style={{ ...NUM, width: 52, flexShrink: 0, textAlign: 'right', fontSize: 11, color: color.mute, marginLeft: 'auto' }}>{price == null ? '暂无价格' : formatPrice(Math.round(price), currency)}</span>
      </div>
    );
  };
  return (
    <div data-testid="multi-trail" className="lpl-tier-scroll" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 4, overflowY: 'auto' }}>
      <div style={{ minHeight: 24, display: 'flex', alignItems: 'center', padding: '0 8px', fontSize: 11, color: color.mute }}>
        勾选主品后自动带出竞品：有存过的模板按模板，否则按对标矩阵
      </div>
      {pendingMains.length === 0 && <div style={{ padding: '4px 8px', fontSize: 12, color: color.mute }}>还没有勾选主品</div>}
      {pendingMains.map((sel) => {
        const { comps } = compsOf(sel);
        return (
          <section
            key={selKey(sel)}
            data-testid="multi-trail-box"
            aria-label={`将带出 ${modelNameOf(sel.modelId)}`}
            style={{ flexShrink: 0, boxSizing: 'border-box', border: `1px solid ${color.hairline}`, borderRadius: 6, padding: 3, display: 'flex', flexDirection: 'column', gap: 2, background: color.canvas }}
          >
            {row(sel, true)}
            {comps.length === 0 ? (
              <div data-testid="multi-trail-empty" style={{ height: 24, display: 'flex', alignItems: 'center', gap: 8, padding: '0 6px 0 8px', fontSize: 11, color: color.mute }}>
                <span style={{ flex: 1, minWidth: 0 }}>暂无竞品配置</span>
                <button
                  type="button"
                  data-testid="multi-trail-price"
                  className="lpl-pk-ghost"
                  aria-label={`按价格相近推荐 ${modelNameOf(sel.modelId)} 的竞品`}
                  onClick={() => onPriceFallback(sel)}
                  style={{ height: 20, padding: '0 8px', border: `1px solid ${color.hairline}`, borderRadius: 999, background: color.canvas, color: color.body, font: 'inherit', fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}
                >
                  按价格相近
                </button>
                {canEditBenchmark && (
                  <a href={ADMIN_BENCHMARK_HREF} target="_blank" rel="noopener noreferrer" className="lpl-pk-ghost" style={{ fontSize: 11, color: color.link, whiteSpace: 'nowrap', flexShrink: 0 }}>
                    配置对标
                  </a>
                )}
              </div>
            ) : comps.map((c) => row(c, false))}
          </section>
        );
      })}
    </div>
  );
}
