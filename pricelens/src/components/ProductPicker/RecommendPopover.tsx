// ============================================================
// 对标竞品确认浮窗（2026-12-07 极简两段伴随卡）：
// 只负责「对标矩阵」一键确认/增删；「价格相近」已在按档位 / 按产品看板内原位高亮。
// 点选我司（华为）主品后立即以动画从旁浮出，点击整行即可切换勾选。
// ============================================================
import { useMemo, useRef, useState, type CSSProperties } from 'react';
import { Checkbox, Tooltip } from 'antd';
import { CloseOutlined, EditOutlined } from '@ant-design/icons';
import BrandDot, { brandLabelOf, fullModelName, modelNameWithoutBrand } from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf } from '../ProductCascader/tree';
import { color, font, formatPrice, radius, shadow } from '../../theme/tokens';
import { G } from './pickerGeometry';
import { displayNameOf } from './displayName';
import type { Draft, Recs } from './recommend';
import { currentPricesByGroup, groupKeyOf } from '../../dataModel/tierPrice';
import { useConfigVersion } from '../../state/benchmark';
import type { Industry } from '../../dataModel/types';
import type { ProductSelection } from '../../state/filtersTypes';
import { isHuaweiModel, selKey } from '../../state/mainSelection';

const NUM: CSSProperties = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' };
const ADMIN_BENCHMARK_HREF = '?p=config&s=benchmark';
const FS = 11;
const MAX_ROWS = 9;

const pctText = (pct: number): string => `${pct >= 0 ? '+' : '−'}${(Math.abs(pct) * 100).toFixed(1)}%`;

export default function RecommendPopover({
  draft, recs, currency, industry, countryCode, placement = 'footer', anchorLeft, caretLeft, bottomOffset, onApply, onRemove, onClose, isAdmin,
}: {
  draft: Draft;
  recs: Recs;
  /** 显示币种：价格格与悬停提示里的金额跟着它走 */
  currency: 'usd' | 'local';
  industry: Industry;
  countryCode: string;
  /** 'footer' = 锚定在底栏「对标竞品」按钮上方；'corner' = 面板右下角 */
  placement?: 'footer' | 'corner';
  anchorLeft?: number;
  caretLeft?: number;
  bottomOffset?: number;
  onApply: (items: ProductSelection[]) => void;
  /** 取消勾选已在草稿里的行 → 从草稿移除 */
  onRemove: (items: ProductSelection[]) => void;
  onClose: () => void;
  isAdmin: boolean;
}) {
  // 预勾选 = 已在草稿里的 + 对标矩阵待加入项；组件按（主品）带 key 重挂，所以只在挂载时取一次
  const [checked, setChecked] = useState<string[]>(() => {
    const keys = new Set<string>(draft.comps.map(selKey));
    for (const sel of recs.matrix) keys.add(selKey(sel));
    return [...keys];
  });
  const configVersion = useConfigVersion();
  const rootRef = useRef<HTMLDivElement>(null);
  const main = draft.main;
  const byGroup = useMemo(() => currentPricesByGroup(industry, countryCode), [industry, countryCode, configVersion]);
  const shownPriceOf = (sel: ProductSelection): number | null => {
    const price = byGroup.get(groupKeyOf(sel.modelId, sel.romram))?.price;
    const value = currency === 'usd' ? price?.usd : price?.local;
    return value == null ? null : value;
  };
  const inDraft = new Set(draft.comps.map(selKey));
  const mainUsd = main ? byGroup.get(groupKeyOf(main.modelId, main.romram))?.price.usd ?? null : null;
  const deltaOf = (sel: ProductSelection): number | null => {
    if (mainUsd == null || !(mainUsd > 0)) return null;
    const usd = byGroup.get(groupKeyOf(sel.modelId, sel.romram))?.price.usd;
    return usd == null ? null : (usd - mainUsd) / mainUsd;
  };
  const toggle = (sel: ProductSelection, next: boolean) => {
    const key = selKey(sel);
    if (!next && inDraft.has(key)) onRemove([sel]);
    setChecked((cur) => (next ? [...new Set([...cur, key])] : cur.filter((k) => k !== key)));
  };
  const matrixItems = recs.matrix;
  const candidates = matrixItems.filter((sel) => !inDraft.has(selKey(sel)));
  const siblingsOf = (sel: ProductSelection): string[] => matrixItems.filter((x) => brandOfModel(x.modelId) === brandOfModel(sel.modelId)).map((x) => modelNameOf(x.modelId));
  const isChecked = (key: string): boolean => inDraft.has(key) || checked.includes(key);
  const checkedCount = candidates.filter((sel) => isChecked(selKey(sel))).length;
  const row = (sel: ProductSelection, key: string) => {
    const done = inDraft.has(key);
    const pct = deltaOf(sel);
    const brand = brandOfModel(sel.modelId);
    const shown = shownPriceOf(sel);
    const mainShown = main ? shownPriceOf(main) : null;
    const tip = pct == null || shown == null || mainShown == null
      ? undefined
      : `Δ ${formatPrice(Math.round(Math.abs(shown - mainShown)), currency)} · 基准 ${formatPrice(Math.round(mainShown), currency)}`;
    const nextState = !isChecked(key);
    return (
      <div
        key={key}
        data-testid="recommend-row"
        data-in-draft={done ? 'true' : undefined}
        className="lpl-picker-row"
        onClick={(e) => {
          if ((e.target as Element).closest('.ant-checkbox-wrapper')) return;
          toggle(sel, nextState);
        }}
        style={{ height: G.rowH, display: 'flex', alignItems: 'center', gap: 6, padding: '0 6px', borderRadius: G.rowRadius, color: color.ink, cursor: 'pointer' }}
      >
        <Checkbox
          aria-label={`${done ? '移除' : '对标加入'} ${fullModelName(brand, modelNameOf(sel.modelId))}`}
          checked={isChecked(key)}
          onChange={(e) => toggle(sel, e.target.checked)}
          style={{ flexShrink: 0 }}
        />
        <BrandDot brand={brand} size={6} />
        <span style={{ fontSize: FS, color: color.mute, flexShrink: 0 }}>{brandLabelOf(brand)}</span>
        <Tooltip title={`${fullModelName(brand, modelNameOf(sel.modelId))} ${configTextOf(sel.romram)}`} mouseEnterDelay={0.5}>
          <span className="lpl-ellipsis" data-testid="recommend-name" data-full-name={modelNameWithoutBrand(brand, modelNameOf(sel.modelId))} style={{ flex: '1 1 auto', minWidth: 0, fontSize: FS, fontWeight: 500, color: color.ink }}>{displayNameOf(modelNameWithoutBrand(brand, modelNameOf(sel.modelId)), siblingsOf(sel).map((s) => modelNameWithoutBrand(brand, s)))}</span>
        </Tooltip>
        <span data-testid="recommend-price" className="tnum" style={{ ...NUM, minWidth: 48, marginLeft: 6, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: color.mute, whiteSpace: 'nowrap' }}>
          {formatPrice(shown == null ? null : Math.round(shown), currency)}
        </span>
        <Tooltip title={tip}>
          <span className="tnum" data-testid="recommend-delta" style={{ ...NUM, minWidth: 52, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, whiteSpace: 'nowrap', color: pct == null ? color.hairlineStrong : Math.abs(pct) <= 0.005 ? color.mute : pct > 0 ? color.link : color.error, fontWeight: 400 }}>
            {pct == null ? '—' : pctText(pct)}
          </span>
        </Tooltip>
      </div>
    );
  };
  const huawei = main ? isHuaweiModel(main.modelId) : false;
  const allMatrixKeys = matrixItems.map(selKey);
  const allChecked = allMatrixKeys.length > 0 && allMatrixKeys.every(isChecked);
  const anchorStyle: CSSProperties = placement === 'corner'
    ? { position: 'absolute', right: G.panelPadX, bottom: bottomOffset ?? G.footerH + 8, width: G.recCardW, zIndex: 8 }
    : { position: 'absolute', left: anchorLeft ?? G.panelPadX, bottom: bottomOffset ?? G.footerH + 8, width: G.recCardW, zIndex: 8 };

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="对标竞品"
      data-testid="recommend-popover"
      data-placement={placement}
      className="lpl-rec-pop"
      style={{
        ...anchorStyle,
        borderRadius: radius.card,
        overflow: 'visible',
      }}
    >
      <div
        style={{
          background: color.canvas, borderRadius: radius.card, boxShadow: shadow.l5, border: `1px solid ${color.hairline}`,
          padding: '10px 8px 8px', overflow: 'hidden', display: 'flex', flexDirection: 'column',
        }}
      >
        <div style={{ height: 24, display: 'flex', alignItems: 'center', gap: 4, padding: '0 2px 0 6px' }} className="tnum">
        <span className="lpl-ellipsis" style={{ fontSize: 12, fontWeight: 600, color: color.ink, minWidth: 0 }}>
          {main ? `${modelNameOf(main.modelId)} 对标` : '对标竞品'}
        </span>
        {isAdmin && main && huawei && (
          <Tooltip title="管理台编辑对标矩阵" zIndex={1650}>
            <a
              href={ADMIN_BENCHMARK_HREF}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="编辑对标矩阵"
              className="lpl-pk-ghost"
              style={{ marginLeft: 'auto', width: 22, height: 22, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: G.rowRadius, color: color.mute, textDecoration: 'none', flexShrink: 0 }}
            >
              <EditOutlined aria-hidden style={{ fontSize: 11 }} />
            </a>
          </Tooltip>
        )}
        <button
          type="button"
          aria-label="关闭推荐"
          title="关闭（Esc）"
          className="lpl-pk-ghost"
          onClick={onClose}
          style={{ marginLeft: isAdmin && main && huawei ? 0 : 'auto', width: 22, height: 22, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: G.rowRadius, background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0 }}
        >
          <CloseOutlined aria-hidden style={{ fontSize: 11 }} />
        </button>
      </div>
      <div className="lpl-tier-scroll" data-testid="recommend-scroll" style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 1, overflowY: 'auto', maxHeight: MAX_ROWS * G.rowH + 4 }}>
        {matrixItems.map((sel) => row(sel, selKey(sel)))}
      </div>
      <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8, padding: '0 2px 0 6px' }} className="tnum">
        {matrixItems.length >= 2 && (
          <button
            type="button"
            aria-label="全选对标矩阵"
            className="lpl-pk-ghost"
            onClick={() => {
              const next = !allChecked;
              setChecked((cur) => (next ? [...new Set([...cur, ...allMatrixKeys])] : cur.filter((k) => !allMatrixKeys.includes(k))));
              if (!next) {
                const removals = matrixItems.filter((sel) => inDraft.has(selKey(sel)));
                if (removals.length) onRemove(removals);
              }
            }}
            style={{ border: 'none', background: 'transparent', color: color.mute, font: 'inherit', fontSize: FS, padding: '2px 4px', borderRadius: G.rowRadius, cursor: 'pointer' }}
          >
            {allChecked ? '取消全选' : '全选'}
          </button>
        )}
        <button
          type="button"
          data-testid="recommend-apply"
          disabled={checkedCount === 0}
          onClick={() => onApply(candidates.filter((sel) => isChecked(selKey(sel))))}
          className="lpl-pk-primary"
          style={{ marginLeft: 'auto', height: 26, padding: '0 12px', borderRadius: radius.control, border: `1px solid ${color.ink}`, background: color.ink, color: color.onPrimary, fontSize: FS, fontWeight: 600, cursor: checkedCount ? 'pointer' : 'not-allowed', opacity: checkedCount ? 1 : 0.5 }}
        >
          加入 {checkedCount} 款
        </button>
      </div>
      </div>
      {placement === 'footer' && (
        <span
          aria-hidden
          style={{
            position: 'absolute',
            left: Math.max(16, Math.min(G.recCardW - 26, (caretLeft ?? 48) - 5)),
            bottom: -5,
            width: 10,
            height: 10,
            background: color.canvas,
            borderRight: `1px solid ${color.hairline}`,
            borderBottom: `1px solid ${color.hairline}`,
            transform: 'rotate(45deg)',
            pointerEvents: 'none',
            boxShadow: '2px 2px 4px rgba(0, 0, 0, 0.04)',
          }}
        />
      )}
    </div>
  );
}
