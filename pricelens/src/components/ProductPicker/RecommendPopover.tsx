// ============================================================
// 对标 / 同价位竞品确认浮窗（极简伴随卡）：
// 'matrix' = 官方对标矩阵竞品；'near' = 同价位竞品（±15% 每品牌最接近 1 款）。
// 点击整行即可切换勾选，底部提供前2品牌（near）/ 全选与一键加入。
// ============================================================
import { useMemo, useRef, useState, type CSSProperties } from 'react';
import { Checkbox, Tooltip } from 'antd';
import { CloseOutlined } from '@ant-design/icons';
import BrandDot, { brandLabelOf, fullModelName, modelNameWithoutBrand } from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf } from '../ProductCascader/tree';
import { color, font, formatPrice, radius, selectAccent, selectSoft, selectSoftInk, shadow } from '../../theme/tokens';
import { G } from './pickerGeometry';
import { displayNameOf } from './displayName';
import type { Draft, Recs } from './recommend';
import { currentPricesByGroup, groupKeyOf } from '../../dataModel/tierPrice';
import { useConfigVersion } from '../../state/benchmark';
import type { Industry } from '../../dataModel/types';
import type { ProductSelection } from '../../state/filtersTypes';
import { selKey } from '../../state/mainSelection';

const NUM: CSSProperties = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' };
const FS = 11;
const MAX_ROWS = 9;

export default function RecommendPopover({
  variant = 'matrix',
  draft,
  recs,
  items,
  top2Keys,
  currency,
  industry,
  countryCode,
  placement = 'footer',
  anchorLeft,
  caretLeft,
  bottomOffset,
  onApply,
  onRemove,
  onClose,
}: {
  variant?: 'matrix' | 'near';
  draft: Draft;
  recs: Recs;
  /** 'near' 模式下渲染的候选列表；缺省读取 recs.matrix */
  items?: readonly ProductSelection[];
  /** 'near' 模式下「前2品牌」对应的 selKey 列表 */
  top2Keys?: readonly string[];
  /** 显示币种：价格格与悬停提示里的金额跟着它走 */
  currency: 'usd' | 'local';
  industry: Industry;
  countryCode: string;
  /** 'footer' = 锚定在底栏按钮上方；'corner' = 面板右下角 */
  placement?: 'footer' | 'corner';
  anchorLeft?: number;
  caretLeft?: number;
  bottomOffset?: number;
  onApply: (items: ProductSelection[]) => void;
  /** 取消勾选已在草稿里的行 → 从草稿移除 */
  onRemove: (items: ProductSelection[]) => void;
  onClose: () => void;
}) {
  const listItems = items ?? recs.matrix;
  // 预勾选：matrix 默认全选对标矩阵；near 若组内尚未纳入任何同价位款则默认全选（便于一键全带或点前2品牌），否则仅保持组内已选
  const [checked, setChecked] = useState<string[]>(() => {
    const keys = new Set<string>(draft.comps.map(selKey));
    const hasExistingInList = variant === 'near' && listItems.some((sel) => keys.has(selKey(sel)));
    if (!hasExistingInList) {
      for (const sel of listItems) keys.add(selKey(sel));
    }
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
  const inDraftModels = new Set(draft.comps.map((c) => c.modelId));
  const toggle = (sel: ProductSelection, next: boolean) => {
    const key = selKey(sel);
    if (!next && inDraft.has(key)) onRemove([sel]);
    setChecked((cur) => (next ? [...new Set([...cur, key])] : cur.filter((k) => k !== key)));
  };
  const candidates = listItems.filter((sel) => !inDraft.has(selKey(sel)));
  const siblingsOf = (sel: ProductSelection): string[] => listItems.filter((x) => brandOfModel(x.modelId) === brandOfModel(sel.modelId)).map((x) => modelNameOf(x.modelId));
  const isChecked = (key: string): boolean => inDraft.has(key) || checked.includes(key);
  const allInDraft = listItems.length > 0 && listItems.every((sel) => inDraft.has(selKey(sel)));
  const checkedCount = candidates.filter((sel) => isChecked(selKey(sel))).length;
  const row = (sel: ProductSelection, key: string) => {
    const done = inDraft.has(key);
    const sameModelDiffSpec = !done && inDraftModels.has(sel.modelId);
    const brand = brandOfModel(sel.modelId);
    const shown = shownPriceOf(sel);
    const nextState = !isChecked(key);
    const specText = configTextOf(sel.romram);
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
        style={{ height: 30, display: 'flex', alignItems: 'center', gap: 6, padding: '0 6px', borderRadius: G.rowRadius, color: color.ink, cursor: 'pointer' }}
      >
        <Checkbox
          aria-label={`${done ? '移除' : variant === 'near' ? '同价位加入' : '对标加入'} ${fullModelName(brand, modelNameOf(sel.modelId))}${specText ? ` ${specText}` : ''}`}
          checked={isChecked(key)}
          onChange={(e) => toggle(sel, e.target.checked)}
          style={{ flexShrink: 0 }}
        />
        <BrandDot brand={brand} size={6} />
        <span style={{ fontSize: FS, color: color.mute, flexShrink: 0 }}>{brandLabelOf(brand)}</span>
        <Tooltip title={`${fullModelName(brand, modelNameOf(sel.modelId))}${specText ? ` ${specText}` : ''}`} mouseEnterDelay={0.5}>
          <span className="lpl-ellipsis" data-testid="recommend-name" data-full-name={modelNameWithoutBrand(brand, modelNameOf(sel.modelId))} style={{ flex: '1 1 auto', minWidth: 0, fontSize: FS, fontWeight: 500, color: color.ink }}>{displayNameOf(modelNameWithoutBrand(brand, modelNameOf(sel.modelId)), siblingsOf(sel).map((s) => modelNameWithoutBrand(brand, s)))}</span>
        </Tooltip>
        {specText && (
          <span
            data-testid="recommend-config"
            className="tnum"
            style={{ ...NUM, fontSize: 11, lineHeight: '16px', padding: '0 5px', borderRadius: 4, background: color.canvasSoft2, border: `1px solid ${color.hairline}`, color: color.body, flexShrink: 0, whiteSpace: 'nowrap' }}
          >
            {specText}
          </span>
        )}
        {(done || sameModelDiffSpec) && (
          <span
            data-testid="recommend-row-status"
            style={{
              fontSize: 10,
              lineHeight: '15px',
              fontWeight: done ? 500 : 600,
              padding: '0 4px',
              borderRadius: 4,
              background: done ? color.canvasSoft2 : selectSoft,
              color: done ? color.mute : selectSoftInk,
              flexShrink: 0,
              whiteSpace: 'nowrap',
            }}
          >
            {done ? '已选' : '换规格'}
          </span>
        )}
        <span data-testid="recommend-price" className="tnum" style={{ ...NUM, minWidth: 48, marginLeft: 4, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: color.mute, whiteSpace: 'nowrap' }}>
          {formatPrice(shown == null ? null : Math.round(shown), currency)}
        </span>
      </div>
    );
  };
  const allListKeys = listItems.map(selKey);
  const allChecked = allListKeys.length > 0 && allListKeys.every(isChecked);
  const top2Set = new Set(top2Keys ?? []);
  const showTop2Quick = variant === 'near' && top2Set.size > 0 && listItems.length > top2Set.size;
  const isTop2Selected = showTop2Quick && listItems.every((sel) => (top2Set.has(selKey(sel)) ? isChecked(selKey(sel)) : !isChecked(selKey(sel))));
  const selectTop2Only = (): void => {
    const removals = listItems.filter((sel) => !top2Set.has(selKey(sel)) && inDraft.has(selKey(sel)));
    if (removals.length) onRemove(removals);
    setChecked((cur) => [...cur.filter((k) => !allListKeys.includes(k)), ...(top2Keys ?? [])]);
  };
  const anchorStyle: CSSProperties = placement === 'corner'
    ? { position: 'absolute', right: G.panelPadX, bottom: bottomOffset ?? G.footerH + 8, width: G.recCardW, maxWidth: 'calc(100% - 32px)', zIndex: 8 }
    : { position: 'absolute', left: anchorLeft ?? G.panelPadX, bottom: bottomOffset ?? G.footerH + 8, width: G.recCardW, maxWidth: 'calc(100% - 32px)', zIndex: 8 };

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label={variant === 'near' ? '同价位竞品' : '对标竞品'}
      data-testid={variant === 'near' ? 'near-popover' : 'recommend-popover'}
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
        <div style={{ height: 24, display: 'flex', alignItems: 'center', gap: 5, padding: '0 2px 0 6px' }} className="tnum">
        {variant === 'near' ? (
          <>
            <span style={{ fontSize: 12, fontWeight: 600, color: color.ink }}>同价位竞品</span>
            <span className="tnum" style={{ ...NUM, fontSize: 11, lineHeight: '16px', fontWeight: 500, padding: '0 5px', borderRadius: 4, background: color.canvasSoft2, color: color.body, flexShrink: 0, whiteSpace: 'nowrap' }}>
              ±15%
            </span>
          </>
        ) : (
          <>
            <span className="lpl-ellipsis" style={{ fontSize: 12, fontWeight: 600, color: color.ink, minWidth: 0 }}>
              {main ? modelNameOf(main.modelId) : '对标竞品'}
            </span>
            {main && configTextOf(main.romram) && (
              <span
                data-testid="recommend-main-config"
                className="tnum"
                style={{ ...NUM, fontSize: 11, lineHeight: '16px', fontWeight: 600, padding: '0 5px', borderRadius: 4, background: selectSoft, color: selectSoftInk, flexShrink: 0, whiteSpace: 'nowrap' }}
              >
                {configTextOf(main.romram)}
              </span>
            )}
            {main && (
              <span style={{ fontSize: 12, fontWeight: 600, color: color.ink, flexShrink: 0 }}>对标</span>
            )}
          </>
        )}
        <button
          type="button"
          aria-label={variant === 'near' ? '关闭同价位竞品' : '关闭推荐'}
          title="关闭（Esc）"
          className="lpl-pk-ghost"
          onClick={onClose}
          style={{ marginLeft: 'auto', width: 22, height: 22, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: G.rowRadius, background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0 }}
        >
          <CloseOutlined aria-hidden style={{ fontSize: 11 }} />
        </button>
      </div>
      <div className="lpl-tier-scroll" data-testid="recommend-scroll" style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 1, overflowY: 'auto', maxHeight: MAX_ROWS * G.rowH + 4 }}>
        {listItems.map((sel) => row(sel, selKey(sel)))}
      </div>
      <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 6, padding: '0 2px 0 6px' }} className="tnum">
        {listItems.length >= 2 && (
          <button
            type="button"
            aria-label={variant === 'near' ? '全选同价位竞品' : '全选对标矩阵'}
            className="lpl-pk-ghost"
            onClick={() => {
              const next = !allChecked;
              setChecked((cur) => (next ? [...new Set([...cur, ...allListKeys])] : cur.filter((k) => !allListKeys.includes(k))));
              if (!next) {
                const removals = listItems.filter((sel) => inDraft.has(selKey(sel)));
                if (removals.length) onRemove(removals);
              }
            }}
            style={{ border: 'none', background: 'transparent', color: color.mute, font: 'inherit', fontSize: FS, padding: '2px 4px', borderRadius: G.rowRadius, cursor: 'pointer' }}
          >
            {allChecked ? '取消全选' : '全选'}
          </button>
        )}
        {showTop2Quick && (
          <button
            type="button"
            data-testid="near-select-top2"
            aria-pressed={isTop2Selected}
            onClick={selectTop2Only}
            className={isTop2Selected ? undefined : 'lpl-pk-ghost'}
            style={{
              height: 22,
              padding: '0 6px',
              borderRadius: G.rowRadius,
              border: `1px solid ${isTop2Selected ? selectAccent : color.hairline}`,
              background: isTop2Selected ? selectSoft : 'transparent',
              color: isTop2Selected ? selectSoftInk : color.body,
              font: 'inherit',
              fontSize: FS,
              fontWeight: isTop2Selected ? 600 : 400,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            前2品牌
          </button>
        )}
        <button
          type="button"
          data-testid={variant === 'near' ? 'near-apply' : 'recommend-apply'}
          disabled={checkedCount === 0}
          onClick={() => onApply(candidates.filter((sel) => isChecked(selKey(sel))))}
          className="lpl-pk-primary"
          style={{ marginLeft: 'auto', height: 26, padding: '0 12px', borderRadius: radius.control, border: `1px solid ${color.ink}`, background: color.ink, color: color.onPrimary, fontSize: FS, fontWeight: 600, cursor: checkedCount ? 'pointer' : 'not-allowed', opacity: checkedCount ? 1 : 0.5 }}
        >
          {checkedCount === 0 && allInDraft ? '已全部在组内' : `加入 ${checkedCount} 款`}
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
