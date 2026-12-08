// ============================================================
// 多选添加产品组 · 右侧「已勾主品」推荐对标卡片（2026-12-07 支持卡内多选勾选）：
// 每个已勾主品一张 R=8 圆角卡（内层行 R=4）= 主品行 + 可自由勾选/取消的对标竞品行。
// 竞品来源：存过的模板里有同主品的组 → 按模板（与矩阵冲突以模板为主）；否则按对标矩阵；都没有 → 「暂无竞品配置」
// + 「按价格相近」（可开关回退）+ 管理台「配置对标」入口。
// ============================================================
import { useRef } from 'react';
import { Checkbox } from 'antd';
import { color, font, formatPrice } from '../../theme/tokens';
import BrandDot, { brandLabelOf, fullModelName, modelNameWithoutBrand } from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf, referencePriceOf } from '../ProductCascader/tree';
import { useTreeData } from './pickerBits';
import { G } from './pickerGeometry';
import PickerListScrollBar from './PickerListScrollBar';
import type { ProductSelection } from '../../state/filtersTypes';
import { selKey } from '../../state/mainSelection';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
const ADMIN_BENCHMARK_HREF = '?p=config&s=benchmark';

/** 某个主品将带出的竞品：viaPrice = 来自「按价格相近」（写入产品卡时登记为价格项） */
export interface MultiComps { comps: ProductSelection[]; viaPrice: boolean }

export default function MultiTrail({
  pendingMains, compsOf, currency, onPriceFallback, canEditBenchmark, excludedKeysOf, onToggleComp,
}: {
  pendingMains: ProductSelection[];
  compsOf: (sel: ProductSelection) => MultiComps;
  currency: 'usd' | 'local';
  /** 「暂无竞品配置」→ 按价格相近推荐 / 再点一次取消（开关；Eason 2026-12-02 第六轮） */
  onPriceFallback: (sel: ProductSelection) => void;
  /** 可编辑对标配置（管理台）才显示「配置对标」 */
  canEditBenchmark: boolean;
  /** 本张对标卡中已取消勾选的竞品键集 */
  excludedKeysOf?: (sel: ProductSelection) => ReadonlySet<string>;
  /** 勾选 / 取消勾选某张对标卡内的一条推荐竞品（支持卡内多选） */
  onToggleComp?: (mainSel: ProductSelection, compSel: ProductSelection, checked: boolean) => void;
}) {
  const { romramByKey } = useTreeData();
  const trailScrollRef = useRef<HTMLDivElement | null>(null);
  const row = (sel: ProductSelection, lead: boolean, ownerMain?: ProductSelection, checked = true) => {
    const node = romramByKey.get(`${sel.modelId}|${sel.romram}`);
    const price = referencePriceOf(node, currency);
    const brand = brandOfModel(sel.modelId);
    const modelLabel = modelNameOf(sel.modelId);
    const interactive = !lead && ownerMain && onToggleComp;
    return (
      <div
        key={`${lead ? 'm' : 'c'}-${selKey(sel)}`}
        data-testid={lead ? 'multi-trail-main' : 'multi-trail-comp'}
        data-checked={!lead ? (checked ? 'true' : 'false') : undefined}
        className={interactive ? 'lpl-picker-row' : undefined}
        onClick={interactive ? (e) => {
          if ((e.target as Element).closest('.ant-checkbox-wrapper')) return;
          onToggleComp(ownerMain, sel, !checked);
        } : undefined}
        style={{
          height: G.rowH - 2,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '0 6px 0 8px',
          borderRadius: G.rowRadius,
          background: lead ? '#f3f8ff' : 'transparent',
          opacity: !lead && !checked ? 0.45 : 1,
          cursor: interactive ? 'pointer' : undefined,
          minWidth: 0,
        }}
      >
        {interactive && (
          <Checkbox
            aria-label={`选择竞品 ${fullModelName(brand, modelLabel)}`}
            checked={checked}
            onChange={(e) => onToggleComp(ownerMain, sel, e.target.checked)}
            style={{ flexShrink: 0 }}
          />
        )}
        <BrandDot brand={brand} />
        <span style={{ fontSize: 11, color: color.mute, flexShrink: 0 }}>{brandLabelOf(brand)}</span>
        <span className="lpl-ellipsis" style={{ fontSize: 12, fontWeight: lead ? 500 : 400, color: color.ink, minWidth: 0 }}>{modelNameWithoutBrand(brand, modelLabel)}</span>
        {configTextOf(sel.romram) ? (
          <span className="tnum" style={{ ...NUM, fontSize: 11, lineHeight: '16px', padding: '0 5px', borderRadius: 4, background: color.canvasSoft2, border: `1px solid ${color.hairline}`, color: color.body, flexShrink: 0, whiteSpace: 'nowrap' }}>{configTextOf(sel.romram)}</span>
        ) : null}
        <span data-testid="multi-trail-price-cell" className="tnum" style={{ ...NUM, minWidth: 52, flexShrink: 0, textAlign: 'right', fontSize: 11, color: color.mute, marginLeft: 'auto', whiteSpace: 'nowrap' }}>{price == null ? '暂无价格' : formatPrice(Math.round(price), currency)}</span>
      </div>
    );
  };
  return (
    <div className="lpl-vbar-row" style={{ flex: 1, minWidth: 0, minHeight: 0, height: '100%' }}>
      <div ref={trailScrollRef} data-testid="multi-trail" className="lpl-tier-scroll lpl-picker-list" style={{ flex: '1 1 0', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6, overflowY: 'auto', alignContent: 'flex-start' }}>
        {/* 说明性文字已删（Eason 2026-12-02）；没勾主品时这一栏就空着 */}
        {pendingMains.map((sel) => {
          const { comps, viaPrice } = compsOf(sel);
          const excluded = excludedKeysOf?.(sel);
          // 「按价格相近」是开关（Eason 2026-12-02 第六轮：选了还应能取消）——选了之后按钮留在小框底部、呈选中态，再点一次回到「暂无竞品配置」
          const priceBtn = (active: boolean) => (
            <button
              type="button"
              data-testid="multi-trail-price"
              data-active={active ? 'true' : undefined}
              aria-pressed={active}
              className="lpl-pk-ghost"
              aria-label={`${active ? '取消' : ''}按价格相近推荐 ${modelNameOf(sel.modelId)} 的竞品`}
              onClick={() => onPriceFallback(sel)}
              style={{ height: 20, padding: '0 8px', border: `1px solid ${active ? 'rgba(0, 112, 243, 0.45)' : color.hairline}`, borderRadius: 999, background: active ? '#f3f8ff' : color.canvas, color: active ? color.link : color.body, font: 'inherit', fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}
            >
              {active ? '按价格相近 ✓' : '按价格相近'}
            </button>
          );
          return (
            <section
              key={selKey(sel)}
              data-testid="multi-trail-box"
              aria-label={`将带出 ${modelNameOf(sel.modelId)}`}
              style={{ flexShrink: 0, boxSizing: 'border-box', border: `1px solid ${color.hairline}`, borderRadius: G.cardRadius, padding: G.cardInset, display: 'flex', flexDirection: 'column', gap: 2, background: color.canvas }}
            >
              {row(sel, true)}
              {comps.length === 0 ? (
                <div data-testid="multi-trail-empty" style={{ height: 24, display: 'flex', alignItems: 'center', gap: 8, padding: '0 6px 0 8px', fontSize: 11, color: color.mute }}>
                  <span style={{ flex: 1, minWidth: 0 }}>暂无竞品配置</span>
                  {priceBtn(false)}
                  {canEditBenchmark && (
                    <a href={ADMIN_BENCHMARK_HREF} target="_blank" rel="noopener noreferrer" className="lpl-pk-ghost" style={{ fontSize: 11, color: color.link, whiteSpace: 'nowrap', flexShrink: 0 }}>
                      配置对标
                    </a>
                  )}
                </div>
              ) : comps.map((c) => row(c, false, sel, !excluded?.has(selKey(c))))}
              {comps.length > 0 && viaPrice && (
                <div data-testid="multi-trail-price-on" style={{ height: 22, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', padding: '0 4px 0 8px' }}>
                  {priceBtn(true)}
                </div>
              )}
            </section>
          );
        })}
      </div>
      <PickerListScrollBar listRef={trailScrollRef} ariaLabel="已勾主品推荐列表纵向滑动块" />
    </div>
  );
}
