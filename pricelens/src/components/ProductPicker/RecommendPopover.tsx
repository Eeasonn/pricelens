// ============================================================
// 推荐竞品浮框（2026-12-01 Figma 方案 A v3 F4-2 ~ F4-5 / F5-2）：
// 面板级浮层——不参与布局、不挤动看板；宽 360，贴底栏右侧浮起（right 16 / bottom 48）。
// 上段「对标矩阵」、下段「价格相近」，预勾选，按「加入 N 款」才进草稿；「忽略」/ × 只收起。
// 2026-12-01 晚 Eason：副标题、段头的来源标记与说明文字都去掉；价格与价差居右；整体变窄（360 → 320）。
// 2026-12-01 深夜 Eason：已在组内的行不要「已在组内」提示，前面自然打勾（勾选框置灰不可点）即可。
// ============================================================
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Checkbox, Select, Tooltip } from 'antd';
import { CloseOutlined, EditOutlined, ThunderboltFilled } from '@ant-design/icons';
import BrandDot, { brandLabelOf } from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf } from '../ProductCascader/tree';
import { color, font, formatPrice, radius, selectAccent, selectSoft, selectSoftInk, shadow } from '../../theme/tokens';
import { G } from './pickerGeometry';
import { displayNameOf } from './displayName';
import { PRICE_TOLERANCES, type Draft, type PriceCandidate, type Recs } from './recommend';
import { currentPricesByGroup, groupKeyOf } from '../../dataModel/tierPrice';
import type { Industry } from '../../dataModel/types';
import type { ProductSelection } from '../../state/filtersTypes';
import { isHuaweiModel, selKey } from '../../state/mainSelection';

const NUM: CSSProperties = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' };
const ADMIN_BENCHMARK_HREF = '?p=config&s=benchmark';

const pctText = (pct: number): string => `${pct >= 0 ? '+' : '−'}${(Math.abs(pct) * 100).toFixed(1)}%`;

export default function RecommendPopover({
  draft, recs, tol, onTol, removed, mainUsd, currency, industry, countryCode, onApply, onClose, isAdmin,
}: {
  draft: Draft;
  recs: Recs;
  tol: number;
  onTol: (next: number) => void;
  /** 换主关注品时移除了几款旧主品的推荐项（浮框顶部一行说明） */
  removed: number;
  mainUsd: number | null;
  currency: 'usd' | 'local';
  industry: Industry;
  countryCode: string;
  onApply: (items: ProductSelection[], priceKeys: Set<string>) => void;
  onClose: () => void;
  isAdmin: boolean;
}) {
  const [checked, setChecked] = useState<string[]>(recs.preset);
  useEffect(() => setChecked(recs.preset), [recs]); // 换主品 / 换容差：重置为预勾选
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 浮起时焦点移入：第一个可勾选的推荐行
    rootRef.current?.querySelector<HTMLInputElement>('[data-testid="recommend-row"] input:not(:disabled)')?.focus();
  }, []);
  const main = draft.main;
  const byGroup = currentPricesByGroup(industry, countryCode);
  const inDraft = new Set(draft.comps.map(selKey));
  const priceKeys = new Set(recs.price.map((c) => c.key));
  const deltaOf = (sel: ProductSelection): number | null => {
    if (mainUsd == null) return null;
    const usd = byGroup.get(groupKeyOf(sel.modelId, sel.romram))?.price.usd;
    return usd == null ? null : (usd - mainUsd) / mainUsd;
  };
  const toggle = (key: string, next: boolean) => setChecked((cur) => {
    const set = new Set(cur);
    if (next) set.add(key); else set.delete(key);
    return [...set];
  });
  const candidates = [...recs.matrix, ...recs.price.map((c) => c.sel)].filter((sel) => !inDraft.has(selKey(sel)));
  /** 窄位展示名的同名判定：同品牌的推荐行 */
  const siblingsOf = (sel: ProductSelection): string[] => candidates.filter((x) => brandOfModel(x.modelId) === brandOfModel(sel.modelId)).map((x) => modelNameOf(x.modelId));
  const checkedCount = candidates.filter((sel) => checked.includes(selKey(sel))).length;
  const row = (sel: ProductSelection, price: PriceCandidate | null, key: string) => {
    const done = inDraft.has(key);
    const pct = price ? price.deltaPct : deltaOf(sel);
    const isChecked = checked.includes(key);
    return (
      <div
        key={key}
        data-testid="recommend-row"
        data-in-draft={done ? 'true' : undefined}
        className="lpl-picker-row"
        style={{ height: G.rowH, display: 'flex', alignItems: 'center', gap: 6, padding: `0 ${G.rowPadX}px`, borderRadius: G.rowRadius, color: done ? color.mute : color.ink }}
      >
        <Checkbox
          aria-label={`推荐加入 ${brandLabelOf(price?.brand ?? '')} ${modelNameOf(sel.modelId)}`}
          checked={isChecked && !done}
          disabled={done}
          onChange={(e) => toggle(key, e.target.checked)}
          style={{ flexShrink: 0 }}
        />
        <BrandDot brand={price?.brand ?? ''} size={6} />
        <span style={{ fontSize: 11, color: color.mute, flexShrink: 0 }}>{brandLabelOf(price?.brand ?? '')}</span>
        <Tooltip title={`${brandLabelOf(price?.brand ?? '')} ${modelNameOf(sel.modelId)} ${configTextOf(sel.romram)}`} mouseEnterDelay={0.5}>
          <span className="lpl-ellipsis" data-testid="recommend-name" data-full-name={modelNameOf(sel.modelId)} style={{ flex: '1 1 auto', minWidth: 0, fontSize: 12 }}>{displayNameOf(modelNameOf(sel.modelId), siblingsOf(sel))}</span>
        </Tooltip>
        <span className="tnum" style={{ ...NUM, width: 44, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: color.mute }}>
          {price ? formatPrice(Math.round(price.usd), currency) : formatPrice(Math.round(byGroup.get(key)?.price.usd ?? 0) || null, currency)}
        </span>
        <Tooltip title={pct == null ? undefined : `Δ$ ${price ? formatPrice(Math.round(Math.abs(price.delta)), currency) : ''} · 基准 ${formatPrice(Math.round(mainUsd ?? 0), currency)}`}>
          <span className="tnum" data-testid="recommend-delta" style={{ ...NUM, width: 48, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: done ? color.mute : color.body, fontWeight: !done && pct != null && Math.abs(pct) <= 0.05 ? 600 : 400 }}>
            {pct == null ? '—' : pctText(pct)}
          </span>
        </Tooltip>
      </div>
    );
  };
  const huawei = main ? isHuaweiModel(main.modelId) : false;
  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="推荐竞品"
      data-testid="recommend-popover"
      className="lpl-rec-pop"
      style={{
        position: 'absolute', right: G.panelPadX, bottom: G.footerH - 4, width: G.recCardW, zIndex: 5,
        background: color.canvas, borderRadius: radius.card + 2, boxShadow: shadow.l5, border: `1px solid ${color.hairline}`,
        overflow: 'hidden', display: 'flex', flexDirection: 'column',
      }}
    >
      <div style={{ height: G.recHeadH, display: 'flex', alignItems: 'center', gap: 8, padding: `0 12px 0 14px`, borderBottom: `1px solid ${color.hairline}` }} className="tnum">
        <ThunderboltFilled aria-hidden style={{ fontSize: 12, color: selectAccent, flexShrink: 0 }} />
        <span style={{ fontSize: 12, fontWeight: 600, color: color.ink, whiteSpace: 'nowrap', flexShrink: 0 }}>推荐竞品</span>
        <button type="button" aria-label="关闭推荐" className="lpl-pk-ghost" onClick={onClose} style={{ marginLeft: 'auto', width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0 }}>
          <CloseOutlined aria-hidden style={{ fontSize: 11 }} />
        </button>
      </div>
      {removed > 0 && (
        <div data-testid="recommend-removed-note" style={{ height: 27, display: 'flex', alignItems: 'center', padding: '0 14px', fontSize: 11, color: color.mute, background: color.canvasSoft2 }}>
          换主关注品：已移除 {removed} 款旧主品的对标 / 价格推荐项（手动项保留）
        </div>
      )}
      {/* 对标矩阵段 */}
      <div style={{ height: G.recSecH, display: 'flex', alignItems: 'center', gap: 6, padding: `0 14px`, marginTop: 4 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: color.ink }}>对标矩阵</span>
        {isAdmin && main && huawei && (
          <a href={ADMIN_BENCHMARK_HREF} target="_blank" rel="noopener noreferrer" className="lpl-ellipsis" style={{ marginLeft: 'auto', fontSize: 11, color: color.link, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            编辑对标 <EditOutlined aria-hidden style={{ fontSize: 9 }} />
          </a>
        )}
      </div>
      {recs.matrix.length === 0 ? (
        <div style={{ height: G.rowH, display: 'flex', alignItems: 'center', padding: `0 14px`, fontSize: 11, color: color.mute }}>
          {huawei ? '该主品未配置对标' : '对标矩阵只为我司产品配置'}
        </div>
      ) : recs.matrix.map((sel) => row(sel, null, selKey(sel)))}
      {/* 价格相近段 */}
      <div style={{ height: G.recSecH + 3, display: 'flex', alignItems: 'center', gap: 6, padding: `0 14px`, marginTop: 4, borderTop: `1px solid ${color.hairline}` }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0, height: '100%' }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: color.ink }}>价格相近</span>
        </div>
        <Select
          size="small"
          variant="borderless"
          aria-label="价差容差"
          value={tol}
          onChange={onTol}
          popupMatchSelectWidth={false}
          getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body}
          options={PRICE_TOLERANCES.map((v) => ({ value: v, label: `价差 ±${v}%` }))}
          style={{ width: 104, flexShrink: 0 }}
        />
      </div>
      {recs.price.length === 0 ? (
        <div style={{ height: G.rowH, display: 'flex', alignItems: 'center', padding: `0 14px`, fontSize: 11, color: color.mute }}>
          ±{tol}% 内没有其他品牌在售，可放宽价差
        </div>
      ) : (
        recs.price.map((c) => row(c.sel, c, c.key))
      )}
      <div style={{ height: G.recFootH, display: 'flex', alignItems: 'center', gap: 8, padding: '0 14px', borderTop: `1px solid ${color.hairline}`, marginTop: 4 }} className="tnum">
        <span style={{ fontSize: 12, color: color.mute }}>已勾选 {checkedCount} / {candidates.length}</span>
        <button type="button" onClick={onClose} className="lpl-pk-ghost" style={{ marginLeft: 'auto', height: 28, padding: '0 10px', border: 'none', background: 'transparent', color: color.body, fontSize: 12, cursor: 'pointer' }}>忽略</button>
        <button
          type="button"
          data-testid="recommend-apply"
          disabled={checkedCount === 0}
          onClick={() => onApply(candidates.filter((sel) => checked.includes(selKey(sel))), priceKeys)}
          className="lpl-pk-primary"
          style={{ height: 28, padding: '0 14px', borderRadius: radius.control, border: `1px solid ${color.ink}`, background: color.ink, color: color.onPrimary, fontSize: 12, fontWeight: 600, cursor: checkedCount ? 'pointer' : 'not-allowed', opacity: checkedCount ? 1 : 0.5 }}
        >
          加入 {checkedCount} 款
        </button>
      </div>
    </div>
  );
}
