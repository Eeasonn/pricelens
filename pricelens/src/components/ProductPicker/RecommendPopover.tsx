// ============================================================
// 对标竞品浮窗（方案 B 紧凑伴随卡）：
// · mode='hover'：悬停底栏「+ 加入对标 (N)」时弹出紧凑预览（无 × 与底部按钮，不挡鼠标移动）；
// · mode='auto'：首次选定/切换主品或切换主品规格时自动弹出确认（右上角 × + 紧凑「加入 N 款」）。
// 仅展示官方对标矩阵竞品（只读预览、不回显「已选」），宽度按内容自适应（228–320px）。
// ============================================================
import { useMemo, useRef, type CSSProperties } from 'react';
import { Tooltip } from 'antd';
import { CloseOutlined } from '@ant-design/icons';
import BrandDot, { brandLabelOf, fullModelName, modelNameWithoutBrand } from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf } from '../ProductCascader/tree';
import { color, font, formatPrice, radius, selectSoft, selectSoftInk, shadow } from '../../theme/tokens';
import { G } from './pickerGeometry';
import { POPOVER_Z } from './pickerBits';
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
const REC_ROW_H = 26;

export default function RecommendPopover({
  mode = 'auto',
  draft,
  recs,
  sourceCount = 1,
  currency,
  industry,
  countryCode,
  placement = 'footer',
  anchorLeft,
  caretLeft,
  bottomOffset,
  onApply,
  onClose,
}: {
  /** 'auto' = 选/切主品自动弹出（带 × 与「加入 N 款」）；'hover' = 悬停底栏按钮紧凑预览 */
  mode?: 'auto' | 'hover';
  draft: Draft;
  recs: Recs;
  /** 产出这些对标款的源产品个数（>1 时标题展示「已选 N 款对标」） */
  sourceCount?: number;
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
  onClose: () => void;
}) {
  const listItems = recs.matrix;
  const configVersion = useConfigVersion();
  const rootRef = useRef<HTMLDivElement>(null);
  const main = draft.main;
  const byGroup = useMemo(() => currentPricesByGroup(industry, countryCode), [industry, countryCode, configVersion]);
  if (!main || listItems.length === 0) return null;

  const shownPriceOf = (sel: ProductSelection): number | null => {
    const price = byGroup.get(groupKeyOf(sel.modelId, sel.romram))?.price;
    const value = currency === 'usd' ? price?.usd : price?.local;
    return value == null ? null : value;
  };
  const siblingsOf = (sel: ProductSelection): string[] =>
    listItems.filter((x) => brandOfModel(x.modelId) === brandOfModel(sel.modelId)).map((x) => modelNameOf(x.modelId));

  const row = (sel: ProductSelection, key: string) => {
    const brand = brandOfModel(sel.modelId);
    const shown = shownPriceOf(sel);
    const specText = configTextOf(sel.romram);
    return (
      <div
        key={key}
        data-testid="recommend-row"
        className="lpl-picker-row"
        style={{ height: REC_ROW_H, display: 'flex', alignItems: 'center', gap: 6, padding: '0 4px', borderRadius: G.rowRadius, color: color.ink, cursor: 'default' }}
      >
        <BrandDot brand={brand} size={6} />
        <span style={{ fontSize: FS, color: color.mute, flexShrink: 0 }}>{brandLabelOf(brand)}</span>
        <Tooltip title={`${fullModelName(brand, modelNameOf(sel.modelId))}${specText ? ` ${specText}` : ''}`} zIndex={POPOVER_Z} mouseEnterDelay={0.5}>
          <span
            className="lpl-ellipsis"
            data-testid="recommend-name"
            data-full-name={modelNameWithoutBrand(brand, modelNameOf(sel.modelId))}
            style={{ flex: '1 1 auto', minWidth: 0, fontSize: FS, fontWeight: 500, color: color.ink }}
          >
            {displayNameOf(modelNameWithoutBrand(brand, modelNameOf(sel.modelId)), siblingsOf(sel).map((s) => modelNameWithoutBrand(brand, s)))}
          </span>
        </Tooltip>
        {specText && (
          <span
            data-testid="recommend-config"
            className="tnum"
            style={{ ...NUM, fontSize: 11, lineHeight: '16px', padding: '0 5px', borderRadius: 4, background: color.canvasSoft2, border: `1px solid ${color.hairline}`, color: color.body, flexShrink: 0, marginLeft: 4, whiteSpace: 'nowrap' }}
          >
            {specText}
          </span>
        )}
        <span data-testid="recommend-price" className="tnum" style={{ ...NUM, minWidth: 48, marginLeft: 2, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: color.mute, whiteSpace: 'nowrap' }}>
          {formatPrice(shown == null ? null : Math.round(shown), currency)}
        </span>
      </div>
    );
  };

  const widthBox: CSSProperties = {
    width: 'max-content',
    minWidth: 228,
    maxWidth: `min(${G.recCardW}px, calc(100% - 32px))`,
  };
  const anchorStyle: CSSProperties = placement === 'corner'
    ? { position: 'absolute', right: G.panelPadX, bottom: bottomOffset ?? G.footerH + 8, ...widthBox, zIndex: 8 }
    : { position: 'absolute', left: anchorLeft ?? G.panelPadX, bottom: bottomOffset ?? G.footerH + 8, ...widthBox, zIndex: 8 };
  const isHover = mode === 'hover';

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="对标竞品"
      data-testid="recommend-popover"
      data-placement={placement}
      data-mode={mode}
      className="lpl-rec-pop"
      style={{
        ...anchorStyle,
        borderRadius: radius.card,
        overflow: 'visible',
        ...(isHover ? { pointerEvents: 'none' } : undefined),
      }}
    >
      <div
        style={{
          background: color.canvas,
          borderRadius: radius.card,
          boxShadow: shadow.l5,
          border: `1px solid ${color.hairline}`,
          padding: isHover ? '8px 8px 6px' : '8px 8px 8px',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div style={{ height: 22, display: 'flex', alignItems: 'center', gap: 5, padding: '0 2px 0 4px' }} className="tnum">
          {sourceCount > 1 ? (
            <span className="lpl-ellipsis" style={{ fontSize: 12, fontWeight: 600, color: color.ink, minWidth: 0 }}>
              已选 {sourceCount} 款待加对标
            </span>
          ) : (
            <>
              <span className="lpl-ellipsis" style={{ fontSize: 12, fontWeight: 600, color: color.ink, minWidth: 0 }}>
                {modelNameOf(main.modelId)}
              </span>
              {configTextOf(main.romram) && (
                <span
                  data-testid="recommend-main-config"
                  className="tnum"
                  style={{ ...NUM, fontSize: 11, lineHeight: '16px', fontWeight: 600, padding: '0 5px', borderRadius: 4, background: selectSoft, color: selectSoftInk, flexShrink: 0, whiteSpace: 'nowrap' }}
                >
                  {configTextOf(main.romram)}
                </span>
              )}
              <span style={{ fontSize: 12, fontWeight: 600, color: color.ink, flexShrink: 0 }}>对标</span>
            </>
          )}
          {!isHover && (
            <button
              type="button"
              aria-label="关闭推荐"
              title="关闭（Esc）"
              className="lpl-pk-ghost"
              onClick={onClose}
              style={{ marginLeft: 'auto', width: 20, height: 20, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: G.rowRadius, background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0 }}
            >
              <CloseOutlined aria-hidden style={{ fontSize: 11 }} />
            </button>
          )}
        </div>
        <div className="lpl-tier-scroll" data-testid="recommend-scroll" style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 1, overflowY: 'auto', maxHeight: MAX_ROWS * REC_ROW_H + 4 }}>
          {listItems.map((sel) => row(sel, selKey(sel)))}
        </div>
        {!isHover && (
          <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', padding: '0 2px 0 4px' }} className="tnum">
            <button
              type="button"
              data-testid="recommend-apply"
              onClick={() => onApply([...listItems])}
              className="lpl-pk-primary"
              style={{ height: 24, padding: '0 10px', borderRadius: radius.control, border: `1px solid ${color.ink}`, background: color.ink, color: color.onPrimary, fontSize: FS, fontWeight: 600, cursor: 'pointer' }}
            >
              {`加入 ${listItems.length} 款`}
            </button>
          </div>
        )}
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
