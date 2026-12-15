// ============================================================
// 「按我司对标拆组」统一纯预览浮窗（2026-12-15 极简去按钮升级）：
// · 选品工作区底栏「按我司对标拆为 K 组」与产品组卡顶栏「按对标拆组」共用同一纯信息示意浮窗；
// · 浮窗内不承载任何操作/确认按钮，拆组动作统一由主按钮本身直接触发；
// · 右上角提供简洁「不再显示」（单次登录会话内生效）与可选临时关闭 ×。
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
  onDismiss?: () => void;
  /** 单次用户登录会话内不再显示拆组浮窗 */
  onMuteSession?: () => void;
  closeTestId?: string;
  muteTestId?: string;
}

export default function SplitPreviewBody({
  groups,
  onDismiss,
  onMuteSession,
  closeTestId = 'ws-split-guide-close',
  muteTestId = 'ws-split-guide-mute',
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
        <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
          {onMuteSession && (
            <button
              type="button"
              data-testid={muteTestId}
              onClick={onMuteSession}
              className="lpl-pk-ghost"
              style={{
                height: 20,
                padding: '0 6px',
                border: 'none',
                borderRadius: radius.control,
                background: 'transparent',
                color: color.mute,
                font: 'inherit',
                fontSize: 11,
                fontWeight: 400,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              不再显示
            </button>
          )}
          {onDismiss && (
            <button
              type="button"
              data-testid={closeTestId}
              aria-label="关闭拆组预览"
              onClick={onDismiss}
              className="lpl-pk-ghost"
              style={{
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
        </span>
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
    </div>
  );
}
