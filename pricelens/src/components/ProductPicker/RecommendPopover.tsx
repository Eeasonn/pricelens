// ============================================================
// 推荐竞品浮框（2026-12-01 Figma 方案 A v3 F4-2 ~ F4-5 / F5-2）：
// 面板级浮层——不参与布局、不挤动看板；宽 320，贴底栏右侧浮起（right 16 / bottom 48）。
// 上段「对标矩阵」、下段「价格相近」，预勾选，按「加入 N 款」才进草稿；「忽略」/ × 只收起。
// 2026-12-01 晚 Eason：副标题、段头的来源标记与说明文字都去掉；价格与价差居右；整体变窄（360 → 320）。
// 2026-12-01 深夜 Eason：已在组内的行不要「已在组内」提示，前面自然打勾。
// 2026-12-01 深夜第四轮 Eason：①字号缩小（行 11 号、价差下拉同字号）；②「价差」居右；③价格相近列全部品牌、
// 可往下滚；④两段都能一键全选（段头勾选框）；⑤编辑态下已在组内的行只是打勾、可以取消（不再置灰）——
// 取消 = 从草稿移除。
// 2026-12-02 Eason 第五轮：图标换星标；段头勾选框与行内勾选框左缘对齐；数字区降噪（细竖线分隔、价差按方向着色）。
// ============================================================
import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Checkbox, Dropdown, Tooltip } from 'antd';
import { CloseOutlined, DownOutlined, EditOutlined, StarFilled } from '@ant-design/icons';
import BrandDot, { brandLabelOf, fullModelName, modelNameWithoutBrand } from '../BrandMark';
import { brandOfModel, configTextOf, modelNameOf } from '../ProductCascader/tree';
import { color, font, formatPrice, radius, selectAccent, shadow } from '../../theme/tokens';
import { G } from './pickerGeometry';
import { displayNameOf } from './displayName';
import { PRICE_TOLERANCES, type Draft, type PriceCandidate, type Recs } from './recommend';
import { currentPricesByGroup, groupKeyOf } from '../../dataModel/tierPrice';
import { useConfigVersion } from '../../state/benchmark';
import type { Industry } from '../../dataModel/types';
import type { ProductSelection } from '../../state/filtersTypes';
import { isHuaweiModel, selKey } from '../../state/mainSelection';

const NUM: CSSProperties = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' };
const ADMIN_BENCHMARK_HREF = '?p=config&s=benchmark';
const FS = 11; // 行 / 段头 / 价差 下拉统一 11 号（Eason 2026-12-01 深夜第四轮：字体有点太大）
/** 列表区最多露出的行数，更多往下滚 */
const MAX_ROWS = 9;

const pctText = (pct: number): string => `${pct >= 0 ? '+' : '−'}${(Math.abs(pct) * 100).toFixed(1)}%`;

export default function RecommendPopover({
  draft, recs, tol, onTol, currency, industry, countryCode, onApply, onRemove, onClose, isAdmin,
}: {
  draft: Draft;
  recs: Recs;
  tol: number;
  onTol: (next: number) => void;
  /** 显示币种：价格格与悬停提示里的金额跟着它走（2026-12-04 审计修复 D-37：此前本币模式下
   *  显示的是 USD 数值套本币代码）；价差百分比仍按 USD 算，与候选筛选同一口径 */
  currency: 'usd' | 'local';
  industry: Industry;
  countryCode: string;
  onApply: (items: ProductSelection[], priceKeys: Set<string>) => void;
  /** 取消勾选已在草稿里的行 → 从草稿移除 */
  onRemove: (items: ProductSelection[]) => void;
  onClose: () => void;
  isAdmin: boolean;
}) {
  // 预勾选 = 已在草稿里的 + 规则预勾选；组件按（主品 × 容差）带 key 重挂，所以只在挂载时取一次
  const [checked, setChecked] = useState<string[]>(() => {
    const keys = new Set<string>(draft.comps.map(selKey));
    for (const k of recs.preset) keys.add(k);
    return [...keys];
  });
  const configVersion = useConfigVersion();
  const rootRef = useRef<HTMLDivElement>(null);
  const main = draft.main;
  // 现价表只在产业 / 国家变化时算一次（此前浮框每次渲染——改一次勾选、悬停一行——都全量扫一遍事实表；审计 D-40）
  const byGroup = useMemo(() => currentPricesByGroup(industry, countryCode), [industry, countryCode, configVersion]);
  /** 勾选组在显示币种下的现价：USD 模式取 usd、本币模式取 local（与同一浮窗的看板 / 四列 / 列表同一规则） */
  const shownPriceOf = (sel: ProductSelection): number | null => {
    const price = byGroup.get(groupKeyOf(sel.modelId, sel.romram))?.price;
    const value = currency === 'usd' ? price?.usd : price?.local;
    return value == null ? null : value;
  };
  const inDraft = new Set(draft.comps.map(selKey));
  const priceKeys = new Set(recs.price.map((c) => c.key));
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
  const candidates = [...recs.matrix, ...recs.price.map((c) => c.sel)].filter((sel) => !inDraft.has(selKey(sel)));
  /** 窄位展示名的同名判定：同品牌的推荐行 */
  const siblingsOf = (sel: ProductSelection): string[] => candidates.filter((x) => brandOfModel(x.modelId) === brandOfModel(sel.modelId)).map((x) => modelNameOf(x.modelId));
  const isChecked = (key: string): boolean => inDraft.has(key) || checked.includes(key);
  const checkedCount = candidates.filter((sel) => isChecked(selKey(sel))).length;
  const row = (sel: ProductSelection, price: PriceCandidate | null, key: string) => {
    const done = inDraft.has(key);
    const pct = price ? price.deltaPct : deltaOf(sel);
    const brand = price?.brand ?? brandOfModel(sel.modelId);
    // 价格格与悬停提示里的金额按显示币种（Δ = 本行 − 基准，基准 = 主品；单位写在数字里）
    const shown = shownPriceOf(sel);
    const mainShown = main ? shownPriceOf(main) : null;
    const tip = pct == null || shown == null || mainShown == null
      ? undefined
      : `Δ ${formatPrice(Math.round(Math.abs(shown - mainShown)), currency)} · 基准 ${formatPrice(Math.round(mainShown), currency)}`;
    return (
      <div
        key={key}
        data-testid="recommend-row"
        data-in-draft={done ? 'true' : undefined}
        className="lpl-picker-row"
        style={{ height: G.rowH, display: 'flex', alignItems: 'center', gap: 6, padding: `0 ${G.rowPadX}px`, borderRadius: G.rowRadius, color: color.ink }}
      >
        <Checkbox
          aria-label={`${done ? '移除' : '推荐加入'} ${fullModelName(brand, modelNameOf(sel.modelId))}`}
          checked={isChecked(key)}
          onChange={(e) => toggle(sel, e.target.checked)}
          style={{ flexShrink: 0 }}
        />
        <BrandDot brand={brand} size={6} />
        <span style={{ fontSize: FS, color: color.mute, flexShrink: 0 }}>{brandLabelOf(brand)}</span>
        <Tooltip title={`${fullModelName(brand, modelNameOf(sel.modelId))} ${configTextOf(sel.romram)}`} mouseEnterDelay={0.5}>
          <span className="lpl-ellipsis" data-testid="recommend-name" data-full-name={modelNameWithoutBrand(brand, modelNameOf(sel.modelId))} style={{ flex: '1 1 auto', minWidth: 0, fontSize: FS }}>{displayNameOf(modelNameWithoutBrand(brand, modelNameOf(sel.modelId)), siblingsOf(sel).map((s) => modelNameWithoutBrand(brand, s)))}</span>
        </Tooltip>
        {/* 数字区（Eason 2026-12-02：价格和价差这块太多数字很乱）：名称与数字之间一条细竖线分开；价格用 mute、价差按方向着色
            （对齐 DESIGN.md：竞品更贵有利 = 蓝、竞品更便宜/我司更贵 = 红、±0.5% 内 = 中性加粗），两列定宽右对齐 */}
        <span aria-hidden style={{ width: 1, height: 16, background: color.hairline, flexShrink: 0, marginRight: 2 }} />
        <span data-testid="recommend-price" className="tnum" style={{ ...NUM, minWidth: 48, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: color.mute, whiteSpace: 'nowrap' }}>
          {formatPrice(shown == null ? null : Math.round(shown), currency)}
        </span>
        <Tooltip title={tip}>
          <span className="tnum" data-testid="recommend-delta" style={{ ...NUM, minWidth: 52, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, whiteSpace: 'nowrap', color: pct == null ? color.hairlineStrong : Math.abs(pct) <= 0.005 ? color.ink : pct > 0 ? color.link : color.error, fontWeight: pct != null && Math.abs(pct) <= 0.005 ? 600 : 500 }}>
            {pct == null ? '—' : pctText(pct)}
          </span>
        </Tooltip>
      </div>
    );
  };
  /** 段头：勾选框 = 全选 / 全不选本段（取消勾选已在草稿里的行 = 从草稿移除） */
  const sectionHead = (title: string, items: ProductSelection[], selectAllLabel: string, extra?: ReactNode) => {
    const keys = items.map(selKey);
    const all = keys.length > 0 && keys.every(isChecked);
    const some = keys.some(isChecked);
    return (
      <div style={{ height: G.recSecH, display: 'flex', alignItems: 'center', gap: 6, padding: `0 10px 0 ${G.rowPadX}px`, marginTop: 4 }}>
        <Checkbox
          aria-label={selectAllLabel}
          checked={all}
          indeterminate={!all && some}
          disabled={keys.length === 0}
          onChange={(e) => {
            const next = e.target.checked;
            setChecked((cur) => (next ? [...new Set([...cur, ...keys])] : cur.filter((k) => !keys.includes(k))));
            if (!next) {
              const removals = items.filter((sel) => inDraft.has(selKey(sel)));
              if (removals.length) onRemove(removals);
            }
          }}
          style={{ flexShrink: 0 }}
        />
        <span style={{ fontSize: FS, fontWeight: 600, color: color.ink }}>{title}</span>
        {extra}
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
      <div style={{ height: 32, display: 'flex', alignItems: 'center', gap: 8, padding: `0 8px 0 14px`, borderBottom: `1px solid ${color.hairline}` }} className="tnum">
        <StarFilled aria-hidden style={{ fontSize: 12, color: selectAccent, flexShrink: 0 }} />
        <span style={{ fontSize: 12, fontWeight: 600, color: color.ink, whiteSpace: 'nowrap', flexShrink: 0 }}>推荐竞品</span>
        <button type="button" aria-label="关闭推荐" className="lpl-pk-ghost" onClick={onClose} style={{ marginLeft: 'auto', width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0 }}>
          <CloseOutlined aria-hidden style={{ fontSize: 11 }} />
        </button>
      </div>
      {/* 两段同一个滚动区：行数多时往下滚（Eason：要能看到所有品牌的价格相近项） */}
      <div className="lpl-tier-scroll" data-testid="recommend-scroll" style={{ overflowY: 'auto', maxHeight: MAX_ROWS * G.rowH + 2 * (G.recSecH + 4) + 8 }}>
        {sectionHead('对标矩阵', recs.matrix, '全选对标矩阵', isAdmin && main && huawei ? (
          <a href={ADMIN_BENCHMARK_HREF} target="_blank" rel="noopener noreferrer" className="lpl-ellipsis" style={{ marginLeft: 'auto', fontSize: FS, color: color.link, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            编辑对标 <EditOutlined aria-hidden style={{ fontSize: 9 }} />
          </a>
        ) : <span style={{ marginLeft: 'auto' }} />)}
        {recs.matrix.length === 0 ? (
          <div style={{ height: G.rowH, display: 'flex', alignItems: 'center', padding: `0 14px`, fontSize: FS, color: color.mute }}>
            {huawei ? '该主品未配置对标' : '对标矩阵只为我司产品配置'}
          </div>
        ) : recs.matrix.map((sel) => row(sel, null, selKey(sel)))}
        <div style={{ borderTop: `1px solid ${color.hairline}`, marginTop: 4 }} />
        {/* 价格相近段头：标题居左、「价差」贴右 */}
        <div style={{ height: G.recSecH, display: 'flex', alignItems: 'center', gap: 6, padding: `0 10px 0 ${G.rowPadX}px` }}>
          <Checkbox
            aria-label="全选价格相近"
            checked={recs.price.length > 0 && recs.price.every((c) => isChecked(c.key))}
            indeterminate={recs.price.some((c) => isChecked(c.key)) && !recs.price.every((c) => isChecked(c.key))}
            disabled={recs.price.length === 0}
            onChange={(e) => {
              const keys = recs.price.map((c) => c.key);
              const next = e.target.checked;
              setChecked((cur) => (next ? [...new Set([...cur, ...keys])] : cur.filter((k) => !keys.includes(k))));
              if (!next) {
                const removals = recs.price.map((c) => c.sel).filter((sel) => inDraft.has(selKey(sel)));
                if (removals.length) onRemove(removals);
              }
            }}
            style={{ flexShrink: 0 }}
          />
          <span style={{ fontSize: FS, fontWeight: 600, color: color.ink, flex: 1 }}>价格相近</span>
          <Dropdown
            trigger={['click']}
            placement="bottomRight"
            getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body}
            menu={{
              items: PRICE_TOLERANCES.map((v) => ({ key: String(v), label: `价差 ±${v}%` })),
              selectedKeys: [String(tol)],
              onClick: ({ key }) => onTol(Number(key)),
            }}
          >
            <button type="button" aria-label="价差容差" data-testid="recommend-tol" className="lpl-pk-ghost" style={{ height: 22, padding: '0 2px 0 6px', border: 'none', background: 'transparent', color: color.body, font: 'inherit', fontSize: FS, display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}>
              价差 ±{tol}% <DownOutlined aria-hidden style={{ fontSize: 8, color: color.mute }} />
            </button>
          </Dropdown>
        </div>
        {recs.price.length === 0 ? (
          <div style={{ height: G.rowH, display: 'flex', alignItems: 'center', padding: `0 14px`, fontSize: FS, color: color.mute }}>
            ±{tol}% 内没有其他品牌在售，可放宽价差
          </div>
        ) : recs.price.map((c) => row(c.sel, c, c.key))}
      </div>
      <div style={{ height: G.recFootH, display: 'flex', alignItems: 'center', gap: 8, padding: `0 10px 0 14px`, borderTop: `1px solid ${color.hairline}` }} className="tnum">
        <span style={{ fontSize: FS, color: color.mute }}>已勾选 {checkedCount} / {candidates.length}</span>
        <button type="button" onClick={onClose} className="lpl-pk-ghost" style={{ marginLeft: 'auto', height: 28, padding: '0 10px', border: 'none', background: 'transparent', color: color.body, fontSize: FS, cursor: 'pointer' }}>忽略</button>
        <button
          type="button"
          data-testid="recommend-apply"
          disabled={checkedCount === 0}
          onClick={() => onApply(candidates.filter((sel) => isChecked(selKey(sel))), priceKeys)}
          className="lpl-pk-primary"
          style={{ height: 28, padding: '0 14px', borderRadius: radius.control, border: `1px solid ${color.ink}`, background: color.ink, color: color.onPrimary, fontSize: FS, fontWeight: 600, cursor: checkedCount ? 'pointer' : 'not-allowed', opacity: checkedCount ? 1 : 0.5 }}
        >
          加入 {checkedCount} 款
        </button>
      </div>
    </div>
  );
}
