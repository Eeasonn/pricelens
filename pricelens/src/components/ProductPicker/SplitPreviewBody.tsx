// ============================================================
// 「按我司对标拆组」统一图文预览体（2026-12-11 Eason）：
// · 选品工作区底栏「按我司对标拆为 K 组」与产品组卡顶栏「按对标拆组」共用同一组件，
//   保证两处弹出的视觉结构与信息完全一致；
// · 无多余说明废话：仅展示拆出的迷你走势小图 + 每张小图下方对应的具体分组产品明细 + 操作按钮。
// ============================================================
import { CloseOutlined } from '@ant-design/icons';
import type { MainProduct } from '../../state/filtersTypes';
import { brandColor, brandColorOf, color, font, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';
import { modelNameWithoutBrand } from '../BrandMark';
import { brandOfModel, modelNameOf } from '../ProductCascader/tree';
import { groupDisplayName, groupItemsOf } from './groupSplit';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;

const MINI_CURVE_OWN = [
  'M3 16 L22 14 L44 10 L66 12 L84 7',
  'M3 12 L24 15 L45 11 L65 8 L84 10',
  'M3 17 L24 12 L46 14 L67 9 L84 6',
] as const;
const MINI_CURVE_CMP = [
  'M3 9 L22 11 L44 15 L66 16 L84 14',
  'M3 18 L24 17 L45 14 L65 15 L84 13',
  'M3 10 L24 8 L46 11 L67 14 L84 13',
] as const;

const MAX_MINI_CARDS = 6;
const MAX_PRODUCTS_PER_CARD = 4;

export interface SplitPreviewBodyProps {
  groups: readonly MainProduct[];
  showActions?: boolean;
  onDismiss?: () => void;
  onApplySplit?: () => void;
  cancelLabel?: string;
  closeTestId?: string;
  cancelTestId?: string;
  confirmTestId?: string;
}

export default function SplitPreviewBody({
  groups,
  showActions = false,
  onDismiss,
  onApplySplit,
  cancelLabel = '知道了',
  closeTestId = 'ws-split-guide-close',
  cancelTestId = 'ws-split-guide-ok',
  confirmTestId = 'ws-split-guide-apply',
}: SplitPreviewBodyProps) {
  const visible = groups.slice(0, MAX_MINI_CARDS);
  const extraGroups = groups.slice(MAX_MINI_CARDS);
  const cols = visible.length >= 3 ? 3 : 2;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span
          aria-hidden
          style={{
            width: 6,
            height: 6,
            borderRadius: 999,
            background: selectAccent,
            flexShrink: 0,
          }}
        />
        <span style={{ fontSize: 12, fontWeight: 600, color: color.ink }}>按我司对标拆组</span>
        <span
          className="tnum"
          style={{
            ...NUM,
            fontSize: 11,
            lineHeight: '16px',
            padding: '0 6px',
            borderRadius: 999,
            background: selectSoft,
            color: selectSoftInk,
            fontWeight: 600,
            whiteSpace: 'nowrap',
          }}
        >
          拆出 {groups.length} 张小图
        </span>
        {onDismiss && (
          <button
            type="button"
            data-testid={closeTestId}
            aria-label="关闭拆组预览"
            onClick={onDismiss}
            className="lpl-pk-ghost"
            style={{
              marginLeft: 'auto',
              width: 20,
              height: 20,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: 'none',
              borderRadius: radius.control,
              background: 'transparent',
              color: color.mute,
              cursor: 'pointer',
              padding: 0,
            }}
          >
            <CloseOutlined aria-hidden style={{ fontSize: 10 }} />
          </button>
        )}
      </div>

      {/* 迷你走势小图 + 每组产品构成提示 */}
      <div
        data-testid="ws-split-schematic"
        className="lpl-tier-scroll"
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          gap: 6,
          maxHeight: 280,
          overflowY: 'auto',
        }}
      >
        {visible.map((g, idx) => {
          const isUngrouped = g.label === '未分组';
          const items = groupItemsOf(g);
          const title = groupDisplayName(g);
          const shortTitle = isUngrouped ? title : title.replace(/^huawei\s+/i, '');
          const shownItems = items.slice(0, MAX_PRODUCTS_PER_CARD);
          const hiddenItems = items.slice(MAX_PRODUCTS_PER_CARD);
          const hiddenTip = hiddenItems
            .map((sel) => modelNameWithoutBrand(brandOfModel(sel.modelId), modelNameOf(sel.modelId)))
            .join('、');
          return (
            <div
              key={g.id || idx}
              data-testid="ws-split-mini-chart"
              style={{
                padding: '6px 7px',
                borderRadius: radius.control,
                border: `1px solid ${isUngrouped ? color.hairline : 'rgba(0, 112, 243, 0.28)'}`,
                background: isUngrouped ? color.canvasSoft : color.canvas,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                minWidth: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                <span
                  aria-hidden
                  style={{
                    width: 5,
                    height: 5,
                    borderRadius: 999,
                    background: isUngrouped ? color.mute : brandColor.HUAWEI,
                    flexShrink: 0,
                  }}
                />
                <span className="lpl-ellipsis" title={title} style={{ fontSize: 11, fontWeight: 600, color: color.ink }}>
                  {shortTitle}
                </span>
              </div>
              <svg
                width="100%"
                height="22"
                viewBox="0 0 88 22"
                aria-hidden
                style={{ display: 'block', background: color.canvasSoft, borderRadius: 4, flexShrink: 0 }}
              >
                <line x1="2" y1="7" x2="86" y2="7" stroke={color.hairline} strokeWidth="0.7" strokeDasharray="2 2" />
                <line x1="2" y1="15" x2="86" y2="15" stroke={color.hairline} strokeWidth="0.7" strokeDasharray="2 2" />
                {!isUngrouped && (
                  <path
                    d={MINI_CURVE_OWN[idx % MINI_CURVE_OWN.length]}
                    fill="none"
                    stroke={brandColor.HUAWEI}
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
                {(g.compares.length > 0 || isUngrouped) && (
                  <path
                    d={MINI_CURVE_CMP[idx % MINI_CURVE_CMP.length]}
                    fill="none"
                    stroke={selectAccent}
                    strokeWidth="1.35"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
              </svg>
              <div
                data-testid="ws-split-mini-products"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                  paddingTop: 3,
                  borderTop: `1px solid ${color.hairline}`,
                  minWidth: 0,
                }}
              >
                {shownItems.map((sel, pIdx) => {
                  const brand = brandOfModel(sel.modelId);
                  const fullModel = modelNameOf(sel.modelId);
                  const name = modelNameWithoutBrand(brand, fullModel);
                  return (
                    <div
                      key={`${sel.modelId}|${sel.romram}|${pIdx}`}
                      title={fullModel}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        minWidth: 0,
                        fontSize: 10,
                        lineHeight: '14px',
                        color: color.body,
                      }}
                    >
                      <span
                        aria-hidden
                        style={{
                          width: 4.5,
                          height: 4.5,
                          borderRadius: 999,
                          background: brandColorOf(brand),
                          flexShrink: 0,
                        }}
                      />
                      <span className="lpl-ellipsis" style={{ minWidth: 0 }}>{name}</span>
                    </div>
                  );
                })}
                {hiddenItems.length > 0 && (
                  <div
                    className="tnum lpl-ellipsis"
                    title={hiddenTip}
                    style={{ ...NUM, fontSize: 10, lineHeight: '14px', color: color.mute, paddingLeft: 8 }}
                  >
                    +{hiddenItems.length} 款
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {extraGroups.length > 0 && (
        <div className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute }}>
          另有 {extraGroups.length} 张小图（{extraGroups.map((g) => (g.label === '未分组' ? '未分组' : groupDisplayName(g).replace(/^huawei\s+/i, ''))).join('、')}）
        </div>
      )}

      {showActions && onDismiss && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, marginTop: 2 }}>
          <button
            type="button"
            data-testid={cancelTestId}
            onClick={onDismiss}
            className="lpl-pk-ghost"
            style={{
              height: 24,
              padding: '0 9px',
              borderRadius: radius.control,
              border: `1px solid ${color.hairline}`,
              background: color.canvas,
              color: color.body,
              font: 'inherit',
              fontSize: 12,
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            {cancelLabel}
          </button>
          {onApplySplit && (
            <button
              type="button"
              data-testid={confirmTestId}
              onClick={onApplySplit}
              style={{
                height: 24,
                padding: '0 10px',
                borderRadius: radius.control,
                border: `1px solid ${color.ink}`,
                background: color.ink,
                color: color.onPrimary,
                font: 'inherit',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              立即拆为 {groups.length} 组
            </button>
          )}
        </div>
      )}
    </div>
  );
}
