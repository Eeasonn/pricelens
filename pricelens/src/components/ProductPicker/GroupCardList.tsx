// ============================================================
// 选品浮窗 · 产品组列表（2026-12-01 Figma 方案 A v3 F3-1 ~ F3-5 / R1）：
// 组卡全宽单列、列表全量纵向滚动（2026-12-04 Eason：「删除这个位置，直接在筛选器中上下滑动即可查看更多
// 产品；纵向上要出现和主图横向滚动条风格一致的滚动条」——顶行翻页器与「每页 3 组」退役，列表右侧是
// 分图横向滑动块同款的纵向滑动块 PickerListScrollBar）；一行一个产品、行高 28。
// 每行：色点 · 品牌（mute）· 型号（居左、唯一弹性元素）· 配置 chip（可切换）· 版本 chip（次级配置）
// · 价格（11 号 mute 右对齐、贴右缘）。任何情况下不出现内部横向滚动条。
// 2026-12-01 晚 Eason：产品组上不要多余信息（标记 / 跟随标签全部去掉），组名 = 主关注品名称，组卡真边框。
// 2026-12-01 深夜 Eason：①去掉产品组内第一行，标题行直接承载主品信息；②产品之间不画分割线，每个产品一个
// hairline 圆角框；③模板 chip 行回到面板最上方占一行（TemplateRow）。
// 2026-12-01 深夜第四轮 Eason：④组栏左上角放组名（产品组模式 = 主品名）；⑤「我的价格」再居右——行尾不再给
// 删除按钮留位，可删除的行悬停时行首色点换成 ×；⑥「显示」切到品牌 / 系列 / 档位时，列表按同一依据重排成
// 小卡片、左上角写分组名，与底下的分列图一致；⑦「添加产品组」只推一个主按钮，多选缩成小框。
// 2026-12-04 Eason（产品组卡）：主产品字体加粗；去掉 1 / 2 / 3 序号；产品组卡改成不规则圆角矩形——
// 顶部只留一个小圆角的「耳」承载存为模板 / 删除，左缘用凹圆角自然拐下来接住主品所在的卡身，
// 卡身左上角就是主品行（不再有整条组栏）。品牌卡不变（左上角仍写品牌名）。
// ============================================================
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Popover, Switch, Tooltip } from 'antd';
import { CheckOutlined, CloseOutlined, DownOutlined, EditOutlined, LineChartOutlined, LockOutlined, PartitionOutlined, PlusOutlined, RollbackOutlined, SaveOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import type { Industry } from '../../dataModel/types';
import { isHuaweiModel, remapSelection, selKey, withGroupSelections } from '../../state/mainSelection';
import { groupNodesByModel, syncGroupSpecs, useSpecSync } from '../../state/specSync';
import { color, font, formatPrice, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';
import TemplateRow from './TemplateRow';
import BrandDot, { brandLabelOf, fullModelName, modelNameWithoutBrand } from '../BrandMark';
import { brandOfModel, configTextOf, defaultColorSkuIds, modelNameOf, referencePriceOf, type ModelNode } from '../ProductCascader/tree';
import { ColorChip, colorLabelOf, EDITABLE_BORDER, POPOVER_Z, useTopEscClose, useTreeData } from './pickerBits';
import { recordMainsChange } from './mainsUndo';
import { G } from './pickerGeometry';
import { MainsUndoBar } from './mainsUndo';
import { columnsOf } from '../../chart/PriceTrend/columnsModel';
import type { DisplayBasis } from './DisplayBasisSwitch';
import PickerListScrollBar from './PickerListScrollBar';
import { groupDisplayName, splitCardByBenchmark } from './groupSplit';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;

/** 配置 chip（可切换；多配置型号才显示；顶部内置「同步同组规格」开关） */
function ConfigChip({ sel, model, onChoose }: { sel: ProductSelection; model?: ModelNode; onChoose: (next: ProductSelection) => void }) {
  const [open, setOpen] = useState(false);
  const [specSync, setSpecSync] = useSpecSync();
  // Esc 与焦点在哪无关地关掉本下拉（与看板里的同名 chip 同一机制；2026-12-04 审计修复 D-26：
  // antd 只在焦点落在触发按钮上时处理 Esc，Safari 鼠标点击不聚焦 / 焦点在选项上时此前谁都不关）
  useTopEscClose(open, () => setOpen(false));
  const label = configTextOf(sel.romram);
  if (!model || model.romrams.length <= 1) return label ? <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.body, flexShrink: 0, whiteSpace: 'nowrap' }}>{label}</span> : null;
  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={setOpen}
      placement="bottomLeft"
      zIndex={POPOVER_Z}
      getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body}
      styles={{ body: { padding: 4, width: 'max-content', minWidth: 132, maxWidth: 260 } }}
      content={(
        <div>
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '3px 6px 6px', marginBottom: 4, borderBottom: `1px solid ${color.hairline}` }}
          >
            <Tooltip title="开启后，切换规格时同组其余产品同步最匹配版本（RAM+ROM → ROM → RAM → 最近）" mouseEnterDelay={0.4} zIndex={POPOVER_Z + 10}>
              <span style={{ fontSize: 11, fontWeight: specSync ? 600 : 400, color: specSync ? selectSoftInk : color.body, whiteSpace: 'nowrap' }}>
                同步同组规格
              </span>
            </Tooltip>
            <Switch size="small" checked={specSync} onChange={setSpecSync} aria-label="同步同组规格" data-testid="spec-sync-switch" />
          </div>
          <div role="listbox" aria-label={`配置 ${modelNameOf(sel.modelId)}`} style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {(() => {
              const currentNode = model.romrams.find((r) => selKey({ modelId: r.modelId, romram: r.romram, skuIds: [] }) === selKey(sel));
              return model.romrams.map((option) => {
                const selected = selKey(sel) === selKey({ modelId: option.modelId, romram: option.romram, skuIds: [] });
                return (
                  <button
                    key={option.key}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className="lpl-pk-ghost"
                    onClick={() => { onChoose(remapSelection(sel, currentNode, option)); setOpen(false); }}
                    style={{ display: 'flex', alignItems: 'center', gap: 6, height: 28, padding: '0 8px', border: 'none', borderRadius: radius.control, background: selected ? '#e8f1ff' : 'transparent', color: color.ink, font: 'inherit', fontSize: 12, textAlign: 'left', cursor: 'pointer' }}
                  >
                    <span style={{ width: 14, color: selectSoftInk }}>{selected ? <CheckOutlined aria-hidden style={{ fontSize: 11 }} /> : null}</span>
                    <span style={{ whiteSpace: 'nowrap' }}>{configTextOf(option.romram) || '默认'}</span>
                  </button>
                );
              });
            })()}
          </div>
        </div>
      )}
    >
      <button
        type="button"
        aria-label={`更换配置：${modelNameOf(sel.modelId)} 当前 ${label}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="lpl-pk-ghost"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 20, maxWidth: 184, padding: '0 7px', borderRadius: radius.pill, fontSize: 11, fontWeight: 600, color: color.body, background: color.canvas, border: `1px solid ${EDITABLE_BORDER}`, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0, minWidth: 0 }}
      >
        <span className="lpl-ellipsis">{label}</span><DownOutlined aria-hidden style={{ fontSize: 7 }} />
      </button>
    </Popover>
  );
}

/** 行的圆角框样式（2026-12-07：与外卡 cardRadius=8 + cardInset=4 严格同心，取 G.rowRadius=4） */
const ROW_BOX: CSSProperties = { boxSizing: 'border-box', height: G.rowH + 2, border: `1px solid ${color.hairline}`, borderRadius: G.rowRadius };
/** 主关注品行的浅蓝底；卡下方的「添加产品组」同色（Eason 2026-12-04：「添加产品组的颜色应该和主产品蓝底色一样，不要深灰色」） */
const MAIN_TINT = '#f3f8ff';
/** 行首槽位宽：平时是品牌色点；可删除的行悬停时色点换成 ×（位置相同、不占额外空间） */
const LEAD_W = 14;
/** 产品组卡顶部的「耳」：与卡身、凹圆角统一 R = 8（G.cardRadius）；高 26；耳下沿压住卡身顶边线 1px */
const TAB_W = 76;
const TAB_H = 26;
const TAB_R = G.cardRadius;
/** 耳左缘拐下来接卡身的凹圆角半径：与外轮廓统一 R = 8 */
const TAB_NOTCH_R = G.cardRadius;
/** 耳内按钮：同心圆角 G.rowRadius = 4 */
const TAB_BTN: CSSProperties = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 22, padding: 0, border: 'none', borderRadius: G.rowRadius, background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0 };
/** 凹圆角容器：位于 (TAB_W - 3, -1 - R)，用精确 1px SVG 圆弧（中心线半径 R + 0.5 → 内侧 R = 8px）过渡，
 *  白色衬底盖住耳左边线下半段与卡身顶边线右半段，圆弧两端与两条 1px 直线无缝相接。 */
const NOTCH_BOX_STYLE: CSSProperties = {
  position: 'absolute',
  right: TAB_W - 3,
  top: -1 - TAB_NOTCH_R,
  width: TAB_NOTCH_R + 2,
  height: TAB_NOTCH_R + 1,
  pointerEvents: 'none',
  lineHeight: 0,
};

/** 产品行（圆角框）：isMain = 标题行（承载主品，浅蓝）；点行 → 进入该组的编辑态。
 *  readOnly = 品牌 / 合并模式下只读展示，不允许原地编辑 / 删除；deletable = 行首可换成 × */
export function GroupRow({
  card,
  sel,
  isMain,
  deletable,
  readOnly,
  mains,
  onChangeMains,
  onOpen,
}: {
  card: MainProduct;
  sel: ProductSelection;
  isMain: boolean;
  deletable?: boolean;
  readOnly?: boolean;
  mains?: MainProduct[];
  onChangeMains?: (next: MainProduct[]) => void;
  onOpen: () => void;
}) {
  const { state, actions } = useFilters();
  const { romramByKey, fullTree } = useTreeData();
  const [specSync] = useSpecSync();
  const currentMains = mains ?? state.mains;
  const applyMains = onChangeMains ?? actions.setMains;
  const brand = brandOfModel(sel.modelId);
  const node = romramByKey.get(`${sel.modelId}|${sel.romram}`);
  const model = fullTree.flatMap((item) => item.series).flatMap((series) => series.models).find((item) => item.modelId === sel.modelId);
  const fullName = [fullModelName(brand, modelNameOf(sel.modelId)), configTextOf(sel.romram)].filter(Boolean).join(' ');
  const selections = (): ProductSelection[] => [card.main, ...card.compares].filter((item): item is ProductSelection => item != null);
  /** 本行所在卡换成给定选择后的整份选品（换配置 / 换色 / 移除共用；仅写暂存或受控回调） */
  const mainsAfter = (next: ProductSelection[]): MainProduct[] =>
    currentMains.map((item) => (item.id === card.id ? withGroupSelections(item, next, state.countryCode) : item));
  const write = (next: ProductSelection[]): void => applyMains(mainsAfter(next));
  /** 移除本行：撤销登记带上「即将写入的选品」与口径——期间别处改过选品 / 换了口径，
   *  这一步不再可撤销（审计 D-19）。换配置 / 换色不记撤销（与此前一致）。 */
  const remove = (): void => {
    const k = selKey(sel);
    const nextMains = mainsAfter(selections().filter((item) => selKey(item) !== k));
    recordMainsChange(`已从产品组移除 ${modelNameOf(sel.modelId)}`, currentMains, nextMains, { countryCode: state.countryCode, industry: state.industry });
    applyMains(nextMains);
  };
  const price = referencePriceOf(node, state.currency, sel.skuIds);
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  const canDelete = !readOnly && !!deletable;
  const specLabel = configTextOf(sel.romram);
  const colorText = readOnly ? colorLabelOf(node, sel.skuIds) : '';
  return (
    <div
      data-testid="product-group-row"
      data-main={isMain ? 'true' : undefined}
      data-readonly={readOnly ? 'true' : undefined}
      className={readOnly ? 'lpl-product-row' : 'lpl-picker-row lpl-product-row'}
      onClick={readOnly ? undefined : (event) => { event.stopPropagation(); onOpen(); }}
      style={{ position: 'relative', display: 'flex', alignItems: 'center', columnGap: 6, minWidth: 0, ...ROW_BOX, padding: `0 ${G.rowPadX}px`, background: color.canvas, cursor: readOnly ? 'default' : 'pointer' }}
    >
      <span
        className={canDelete ? 'lpl-row-lead has-delete' : 'lpl-row-lead'}
        style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: LEAD_W, flexShrink: 0, alignSelf: 'stretch' }}
      >
        <span className="lpl-dot" style={{ display: 'inline-flex', transition: 'opacity 120ms ease' }}><BrandDot brand={brand} /></span>
        {canDelete && (
          <button
            type="button"
            className="lpl-row-delete lpl-hit"
            aria-label={`移除产品 ${fullName}`}
            title={`移除 ${fullName}`}
            onClick={(event) => {
              event.stopPropagation();
              remove();
            }}
            style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', width: 18, height: 18, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: 999, background: 'transparent', color: color.mute, cursor: 'pointer', padding: 0 }}
          >
            <CloseOutlined style={{ fontSize: 10 }} />
          </button>
        )}
      </span>
      {readOnly ? (
        <span
          title={`${fullName} · 仅预览，请在「产品组」编辑`}
          style={{ display: 'inline-flex', alignItems: 'center', flex: '1 1 auto', gap: 6, minWidth: 0, height: '100%', textAlign: 'left' }}
        >
          <span style={{ flexShrink: 0, fontSize: 12, fontWeight: 400, color: color.mute }}>{brandLabelOf(brand)}</span>
          <span className="lpl-ellipsis" style={{ minWidth: 0, fontSize: 12, fontWeight: 500, color: color.ink }}>{modelNameWithoutBrand(brand, modelNameOf(sel.modelId))}</span>
        </span>
      ) : (
        <button
          type="button"
          data-testid="product-group-select-trigger"
          aria-label={`编辑产品组：${fullName}`}
          title={`${fullName} · 点击编辑整个产品组`}
          onClick={(event) => { event.stopPropagation(); onOpen(); }}
          style={{ display: 'inline-flex', alignItems: 'center', flex: '1 1 auto', gap: 6, minWidth: 0, height: '100%', padding: 0, border: 'none', background: 'transparent', color: color.ink, font: 'inherit', fontSize: 12, textAlign: 'left', cursor: 'pointer' }}
        >
          <span style={{ flexShrink: 0, fontSize: 12, fontWeight: 400, color: color.mute }}>{brandLabelOf(brand)}</span>
          <span className="lpl-ellipsis" style={{ minWidth: 0, fontSize: 12, fontWeight: 500, color: color.ink }}>{modelNameWithoutBrand(brand, modelNameOf(sel.modelId))}</span>
        </button>
      )}
      {readOnly ? (
        <>
          {specLabel && (
            <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.body, flexShrink: 0, whiteSpace: 'nowrap', background: color.canvasSoft2, padding: '1px 7px', borderRadius: radius.pill }}>
              {specLabel}
            </span>
          )}
          {colorText && (
            <span className="lpl-ellipsis" title={colorText} style={{ fontSize: 11, color: color.mute, flexShrink: 1, maxWidth: 140, background: color.canvasSoft2, padding: '1px 7px', borderRadius: radius.pill, whiteSpace: 'nowrap' }}>
              {colorText}
            </span>
          )}
        </>
      ) : (
        <>
          <span onClick={stop} onKeyDown={stop} style={{ display: 'inline-flex', flexShrink: 0, minWidth: 0 }}>
            <ConfigChip
              sel={sel}
              model={model}
              onChoose={(next) => {
                if (!specSync) {
                  const k = selKey(sel);
                  write(selections().map((item) => (selKey(item) === k ? next : item)));
                  return;
                }
                const nodesByModel = groupNodesByModel(romramByKey.values());
                let syncedTotal = 0;
                const nextMains = currentMains.map((item) => {
                  if (item.id !== card.id) return item;
                  const res = syncGroupSpecs(item, sel, next, nodesByModel, state.currency, state.countryCode);
                  syncedTotal += res.syncedCount;
                  return res.card;
                });
                if (syncedTotal > 0) {
                  recordMainsChange(`已同步 ${modelNameOf(sel.modelId)} 及同组 ${syncedTotal} 款规格`, currentMains, nextMains, { countryCode: state.countryCode, industry: state.industry });
                }
                applyMains(nextMains);
              }}
            />
          </span>
          <span onClick={stop} onKeyDown={stop} style={{ display: 'inline-flex', flexShrink: 0 }}>
            <ColorChip
              node={node}
              skuIds={sel.skuIds}
              tone="soft"
              currency={state.currency}
              onToggle={(skuId, next) => {
                const skuIds = next ? [...new Set([...sel.skuIds, skuId])] : sel.skuIds.filter((id) => id !== skuId);
                if (skuIds.length) {
                  const k = selKey(sel);
                  write(selections().map((item) => (selKey(item) === k ? { ...sel, skuIds } : item)));
                }
              }}
              onReset={() => { if (node) { const k = selKey(sel); write(selections().map((item) => (selKey(item) === k ? { ...sel, skuIds: defaultColorSkuIds(node) } : item))); } }}
            />
          </span>
        </>
      )}
      {/* 价格贴右缘：行尾不再给删除按钮留位（Eason 2026-12-01 深夜第四轮） */}
      <span data-testid="product-group-price" className="tnum" style={{ ...NUM, minWidth: G.priceMinW, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: price == null ? color.mute : color.mute, whiteSpace: 'nowrap' }}>
        {price == null ? '暂无价格' : formatPrice(Math.round(price), state.currency)}
      </span>
    </div>
  );
}

/** 组名（优先用户自定义名，否则按组内产品自动派生） */
export function cardTitle(card: MainProduct): string {
  return groupDisplayName(card);
}

export interface CardRow { sel: ProductSelection; card: MainProduct; isMain: boolean }
export interface ListCard { key: string; /** 卡左上角的标（产品组 = 序号 1 / 2 / 3；品牌 = 品牌名；合并 = 合并展示） */ title: string; /** 无障碍名（产品组 = 主品名） */ ariaLabel: string; /** 卡的形态：产品组卡（可编辑）/ 品牌卡（只读）/ 合并卡（只读） */ kind: 'compare' | 'brand' | 'merge'; card: MainProduct | null; brand?: string; rows: CardRow[] }

/** 列表卡片（纯函数）：产品组 = 每组一张可编辑卡；品牌 = 按分列图同一依据重排（只读预览）；
 *  合并 = 全部在册产品合并去重单卡（只读预览） */
export function listCardsOf(
  mains: readonly MainProduct[],
  basis: DisplayBasis,
  ctx: { industry: Industry; countryCode: string; brandOrder: readonly string[] },
): ListCard[] {
  if (basis === 'compare') {
    // Eason 2026-12-02：卡左上角不写产品名（和标题行重复），改成序号 1 / 2 / 3
    return mains.map((card, index) => ({
      key: card.id,
      title: String(index + 1),
      ariaLabel: cardTitle(card),
      kind: 'compare',
      card,
      rows: [card.main ? { sel: card.main, card, isMain: true } : null, ...card.compares.map((sel) => ({ sel, card, isMain: false }))]
        .filter((r): r is CardRow => r != null),
    }));
  }
  if (basis === 'merge') {
    if (!mains.length) return [];
    const seen = new Set<string>();
    const rows: CardRow[] = [];
    for (const c of mains) {
      if (!c.main) continue;
      const k = selKey(c.main);
      if (seen.has(k)) continue;
      seen.add(k);
      rows.push({ sel: c.main, card: c, isMain: true });
    }
    for (const c of mains) {
      for (const sel of c.compares) {
        const k = selKey(sel);
        if (seen.has(k)) continue;
        seen.add(k);
        rows.push({ sel, card: c, isMain: false });
      }
    }
    return [{ key: 'merge|all', title: '合并展示', ariaLabel: '合并展示', kind: 'merge', card: null, rows }];
  }
  const ownerOf = (sel: ProductSelection): CardRow => {
    const k = selKey(sel);
    const own = mains.find((m) => m.main && selKey(m.main) === k);
    if (own && own.main) return { sel: own.main, card: own, isMain: true };
    const holder = mains.find((m) => m.compares.some((c) => selKey(c) === k)) ?? mains[0];
    const match = holder?.compares.find((c) => selKey(c) === k) ?? sel;
    return { sel: match, card: holder, isMain: false };
  };
  return columnsOf(mains, ctx).map((g) => ({
    key: g.key,
    title: g.label,
    ariaLabel: g.label,
    kind: 'brand',
    card: null,
    brand: g.brand,
    rows: g.sels.map(ownerOf),
  }));
}

/** 卡片单位（产品组 = 组，品牌 = 品牌，合并 = 合并） */
export const cardUnitOf = (basis: DisplayBasis): string => (basis === 'brand' ? '品牌' : basis === 'merge' ? '合并' : '组');

/** 「添加产品组」按钮：底色同主品行的浅蓝、字色 ink（Eason 2026-12-04：不要深灰）；悬停由 .lpl-pk-add 再加深一档蓝 */
const ADD_MAIN: CSSProperties = { height: 32, padding: '0 14px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: MAIN_TINT, color: color.ink, font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 };
/** 多选入口：一个小框只写「多选」（Eason 2026-12-01 深夜第四轮：主推单选模式）——白底，不随主按钮变蓝 */
const ADD_MULTI: CSSProperties = { ...ADD_MAIN, padding: '0 14px', background: color.canvas, color: color.body };
/** 底栏右侧「应用」主按钮：墨色高对比提交，与工作区「应用产品组」同款层级 */
const APPLY_MAIN: CSSProperties = {
  height: 32,
  minWidth: 76,
  padding: '0 20px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: `1px solid ${color.ink}`,
  borderRadius: radius.control,
  background: color.ink,
  color: color.onPrimary,
  font: 'inherit',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flexShrink: 0,
};

export interface SplitBannerState {
  totalGroups: number;
  benchGroups: number;
  ungroupedItems: number;
  prevMains: MainProduct[];
  afterSig: string;
}

export function mainsListSig(mains: readonly MainProduct[]): string {
  return mains.map((c) => `${c.id}:${c.label ?? ''}:${c.main ? selKey(c.main) : ''}:${c.compares.map(selKey).join(',')}`).join('|');
}

export default function GroupCardList({
  cards,
  basis,
  mains,
  onChangeMains,
  onApply,
  hasPendingChanges,
  scrollToEndKey,
  onOpenGroup,
  onCreateGroup,
  onSaveTemplate,
  onSaveAllTemplate,
  onSwitchToGroup,
  externalSplitBanner,
  onDismissExternalSplitBanner,
}: {
  /** listCardsOf 产出（全部卡片，已按当前显示依据排好；全量渲染，列表上下滚动） */
  cards: ListCard[];
  basis: DisplayBasis;
  /** 列表态暂存的产品组（未传时回退全局 state.mains，兼容独立测试调用） */
  mains?: MainProduct[];
  onChangeMains?: (next: MainProduct[]) => void;
  /** 点击底栏「应用」提交全部暂存编辑并收起面板 */
  onApply?: () => void;
  hasPendingChanges?: boolean;
  /** 变化即把列表滚到底（新建产品组后让加在末尾的新组入眼；0 = 不滚） */
  scrollToEndKey?: number;
  /** 点组卡或产品行 → 默认按档位进入编辑态 */
  onOpenGroup: (cardId: string, mode: 'tier' | 'product') => void;
  /** 添加产品组（单轨统一入口；批量分拆收口至工作区与卡片底缘「按对标拆组」） */
  onCreateGroup: () => void;
  onSaveTemplate: (card: MainProduct) => void;
  /** 模板栏「存为模板」按钮：默认勾选当前全部分组存为大模板 */
  onSaveAllTemplate?: () => void;
  /** 品牌 / 合并只读视图下点击「去产品组编辑」切回产品组模式 */
  onSwitchToGroup?: () => void;
  /** 来自工作区「按我司对标拆为 K 组」回写列表后的撤回条状态（与列表拆组共用底栏中间槽） */
  externalSplitBanner?: SplitBannerState | null;
  onDismissExternalSplitBanner?: () => void;
}) {
  const { state, actions } = useFilters();
  const currentMains = mains ?? state.mains;
  const applyMains = onChangeMains ?? actions.setMains;
  const readOnly = basis !== 'compare';
  const listRef = useRef<HTMLDivElement | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [splitConfirmId, setSplitConfirmId] = useState<string | null>(null);
  const [splitBanner, setSplitBanner] = useState<SplitBannerState | null>(null);
  useTopEscClose(splitConfirmId != null, () => setSplitConfirmId(null));
  const currentMainsSig = mainsListSig(currentMains);
  const candidateSplitBanner = splitBanner ?? externalSplitBanner ?? null;
  const activeSplitBanner = candidateSplitBanner && candidateSplitBanner.afterSig === currentMainsSig ? candidateSplitBanner : null;
  useLayoutEffect(() => {
    if (!scrollToEndKey) return;
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [scrollToEndKey]);
  const deleteGroup = (card: MainProduct): void => {
    const next = currentMains.filter((c) => c.id !== card.id);
    recordMainsChange(`已删除产品组 ${groupDisplayName(card)}`.trim(), currentMains, next, { countryCode: state.countryCode, industry: state.industry });
    applyMains(next);
  };
  const startRename = (card: MainProduct): void => {
    setEditingId(card.id);
    setEditingText(card.label?.trim() || groupDisplayName(card));
  };
  const commitRename = (card: MainProduct, raw: string): void => {
    setEditingId(null);
    const trimmed = raw.trim();
    const prevLabel = card.label?.trim() ?? '';
    const autoName = groupDisplayName({ ...card, label: undefined });
    const nextLabel = !trimmed || trimmed === autoName ? undefined : trimmed;
    if ((nextLabel ?? '') === prevLabel) return;
    const next = currentMains.map((c) => {
      if (c.id !== card.id) return c;
      if (nextLabel) return { ...c, label: nextLabel };
      const { label: _removed, ...rest } = c;
      void _removed;
      return rest;
    });
    recordMainsChange(`已重命名产品组「${nextLabel ?? autoName}」`, currentMains, next, { countryCode: state.countryCode, industry: state.industry });
    applyMains(next);
  };
  const splitGroup = (card: MainProduct, groups: MainProduct[]): void => {
    const idx = currentMains.findIndex((c) => c.id === card.id);
    if (idx < 0) return;
    const prevSnapshot = currentMains;
    const next = [...currentMains.slice(0, idx), ...groups, ...currentMains.slice(idx + 1)];
    const afterSig = next.map((c) => `${c.id}:${c.label ?? ''}:${c.main ? selKey(c.main) : ''}:${c.compares.map(selKey).join(',')}`).join('|');
    const ungroupedCard = groups.find((g) => g.label === '未分组');
    const ungroupedItems = ungroupedCard ? (ungroupedCard.main ? 1 : 0) + ungroupedCard.compares.length : 0;
    const benchGroups = ungroupedCard ? groups.length - 1 : groups.length;
    setSplitConfirmId(null);
    setSplitBanner({
      totalGroups: groups.length,
      benchGroups,
      ungroupedItems,
      prevMains: prevSnapshot,
      afterSig,
    });
    recordMainsChange(`已按对标拆分为 ${groups.length} 组`, prevSnapshot, next, { countryCode: state.countryCode, industry: state.industry });
    applyMains(next);
  };
  const undoSplitGroup = (): void => {
    if (!activeSplitBanner) return;
    const prev = activeSplitBanner.prevMains;
    setSplitBanner(null);
    onDismissExternalSplitBanner?.();
    applyMains(prev);
  };
  const dismissSplitBanner = (): void => {
    setSplitBanner(null);
    onDismissExternalSplitBanner?.();
  };
  const clearAllGroups = (): void => {
    if (currentMains.length === 0) return;
    recordMainsChange(
      `已清空 ${currentMains.length} 个产品组`,
      currentMains,
      [],
      { countryCode: state.countryCode, industry: state.industry },
    );
    applyMains([]);
  };
  const switchToGroupBtn = onSwitchToGroup && (
    <button
      type="button"
      data-testid="picker-switch-to-group-edit"
      onClick={onSwitchToGroup}
      className="lpl-pk-ghost lpl-pk-add"
      style={{
        height: 26,
        padding: '0 10px',
        borderRadius: radius.control,
        border: `1px solid ${EDITABLE_BORDER}`,
        background: MAIN_TINT,
        color: selectSoftInk,
        font: 'inherit',
        fontSize: 12,
        fontWeight: 600,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      去产品组编辑
    </button>
  );
  // 列表区按内容自适应撑宽，上限由 ProductPickerFlyout（760px / 100vw - 48）控制；长规格不再被提前截断
  return (
    <div data-testid="group-card-list" style={{ padding: `8px ${G.panelPadX}px ${G.panelPadX}px`, display: 'flex', flexDirection: 'column', gap: 8 }}>
      {!readOnly && <TemplateRow mains={currentMains} onChangeMains={applyMains} onSaveCurrent={currentMains.length > 0 ? onSaveAllTemplate : undefined} />}
      {currentMains.length === 0 ? (
        <div data-testid="picker-empty" style={{ borderRadius: G.cardRadius, border: `1px solid ${color.hairline}`, padding: 24, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          {readOnly ? (
            <>
              <span style={{ fontSize: 12, color: color.mute }}>还没有产品，请前往「产品组」添加</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                {switchToGroupBtn}
                {hasPendingChanges && onApply && (
                  <button type="button" aria-label="应用" data-testid="picker-list-apply" className="lpl-pk-primary" onClick={onApply} style={{ ...APPLY_MAIN, height: 26, minWidth: 64, padding: '0 14px' }}>
                    应用
                  </button>
                )}
              </span>
            </>
          ) : (
            <span style={{ fontSize: 12, color: color.mute }}>还没有产品组：点击下方「添加产品组」自由选择产品</span>
          )}
        </div>
      ) : (
        <div className="lpl-vbar-row">
          {/* 滚动的是列表本身（触控板 / 滚轮），原生滚动条隐藏；右侧是与分图横向滑动块同款的纵向滑动块 */}
          <div ref={listRef} className="lpl-tier-scroll lpl-picker-list" data-testid={basis === 'compare' ? undefined : 'grouped-card-list'} style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 'min(468px, calc(100vh - 300px))', overflowY: 'auto', padding: 1 }}>
            {cards.map((item) => {
              const card = item.card;
              return (
                <section
                  key={item.key}
                  data-testid="group-card"
                  data-basis={item.kind}
                  aria-label={item.ariaLabel}
                  onClick={readOnly ? undefined : (e) => {
                    const t = e.target as Element;
                    if (t !== e.currentTarget && t.closest('button, [role="button"], input, a, .ant-popover')) return;
                    if (card) onOpenGroup(card.id, 'tier');
                  }}
                  style={{
                    flexShrink: 0, position: 'relative', boxSizing: 'border-box',
                    // 产品组卡的「耳」伸到卡身之上：外轮廓 5 个凸角（含右下角）与凹圆角全部统一 R = 8
                    marginTop: item.kind === 'compare' ? TAB_H : 0,
                    borderRadius: item.kind === 'compare' ? `${G.cardRadius}px 0 ${G.cardRadius}px ${G.cardRadius}px` : G.cardRadius,
                    border: `1px solid ${color.hairline}`, background: color.canvas, padding: G.cardInset, display: 'flex', flexDirection: 'column', gap: 2,
                  }}
                >
                  {item.kind === 'compare' ? (
                    card && (() => {
                      const isEditing = editingId === card.id;
                      const displayName = groupDisplayName(card);
                      return (
                        <>
                          {/* 凸耳左侧顶带（复原 26px 负空间）：微图表图标 + 可原地改名组名 + 款数（拆组条移至卡底，不再挤占组名） */}
                          <div
                            data-testid="group-header-bar"
                            onClick={(e) => e.stopPropagation()}
                            style={{
                              position: 'absolute',
                              top: -TAB_H,
                              left: 0,
                              right: TAB_W + TAB_NOTCH_R + 4,
                              height: TAB_H,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '0 2px 0 4px',
                              boxSizing: 'border-box',
                              minWidth: 0,
                            }}
                          >
                            <LineChartOutlined aria-hidden style={{ fontSize: 11, color: color.mute, flexShrink: 0 }} />
                            {isEditing ? (
                              <input
                                type="text"
                                data-testid="group-rename-input"
                                aria-label="编辑产品组名称"
                                value={editingText}
                                maxLength={32}
                                autoFocus
                                onFocus={(e) => e.currentTarget.select()}
                                onChange={(e) => setEditingText(e.target.value)}
                                onBlur={() => commitRename(card, editingText)}
                                onKeyDown={(e) => {
                                  e.stopPropagation();
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    commitRename(card, editingText);
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    setEditingId(null);
                                  }
                                }}
                                style={{
                                  flex: '1 1 80px',
                                  minWidth: 64,
                                  maxWidth: 220,
                                  height: 20,
                                  padding: '0 6px',
                                  borderRadius: radius.control,
                                  border: `1px solid ${selectAccent}`,
                                  background: color.canvas,
                                  color: color.ink,
                                  font: 'inherit',
                                  fontSize: 12,
                                  fontWeight: 600,
                                  outline: 'none',
                                }}
                              />
                            ) : (
                              <Tooltip title="点击修改产品组名称（同步为下方图表分组标题）" zIndex={1650} mouseEnterDelay={0.45}>
                                <button
                                  type="button"
                                  data-testid="group-name"
                                  aria-label={`产品组名称：${displayName}，点击修改`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    startRename(card);
                                  }}
                                  className="lpl-pk-ghost"
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    height: 22,
                                    padding: '0 4px',
                                    border: 'none',
                                    borderRadius: G.rowRadius,
                                    background: 'transparent',
                                    color: color.ink,
                                    font: 'inherit',
                                    fontSize: 12,
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    minWidth: 0,
                                    maxWidth: '100%',
                                  }}
                                >
                                  <span className="lpl-ellipsis">{displayName}</span>
                                  <EditOutlined aria-hidden style={{ fontSize: 10, color: color.mute, flexShrink: 0 }} />
                                </button>
                              </Tooltip>
                            )}
                            <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute, flexShrink: 0, whiteSpace: 'nowrap' }}>
                              {item.rows.length}款
                            </span>
                          </div>
                          {/* 顶部圆角「耳」（R = 8）：存为模板 / 删除 */}
                          <div
                            data-testid="group-strip"
                            role="group"
                            aria-label="产品组操作"
                            style={{ position: 'absolute', top: -(TAB_H + 1), right: -1, width: TAB_W, height: TAB_H + 1, boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: 2, padding: '1px 6px 0 10px', border: `1px solid ${color.hairline}`, borderBottom: 'none', borderRadius: `${TAB_R}px ${TAB_R}px 0 0`, background: color.canvas }}
                          >
                            <Tooltip title="存为模板" zIndex={1650}>
                              <button type="button" aria-label="存为模板" data-testid="group-save-template" className="lpl-pk-ghost" onClick={(e) => { e.stopPropagation(); onSaveTemplate(card); }} style={TAB_BTN}>
                                <SaveOutlined aria-hidden style={{ fontSize: 12 }} />
                              </button>
                            </Tooltip>
                            <Tooltip title="删除产品组" zIndex={1650}>
                              <button
                                type="button"
                                aria-label={`删除产品组 ${displayName}`}
                                data-testid="group-delete"
                                className="lpl-pk-ghost lpl-pk-del"
                                onClick={(e) => { e.stopPropagation(); deleteGroup(card); }}
                                style={TAB_BTN}
                              >
                                <CloseOutlined aria-hidden style={{ fontSize: 11 }} />
                              </button>
                            </Tooltip>
                          </div>
                          {/* 凹圆角排在「耳」之后：精确 R = 8px SVG 圆弧衔接耳左边线与卡身顶边线 */}
                          <span aria-hidden data-testid="group-notch" style={NOTCH_BOX_STYLE}>
                            <svg width={TAB_NOTCH_R + 2} height={TAB_NOTCH_R + 1} viewBox={`0 0 ${TAB_NOTCH_R + 2} ${TAB_NOTCH_R + 1}`} style={{ display: 'block', overflow: 'visible' }}>
                              <path
                                d={`M ${TAB_NOTCH_R + 0.5} 0 A ${TAB_NOTCH_R + 0.5} ${TAB_NOTCH_R + 0.5} 0 0 1 0 ${TAB_NOTCH_R + 0.5} L 0 ${TAB_NOTCH_R + 1} L ${TAB_NOTCH_R + 2} ${TAB_NOTCH_R + 1} L ${TAB_NOTCH_R + 2} 0 Z`}
                                fill={color.canvas}
                              />
                              <path
                                d={`M ${TAB_NOTCH_R + 0.5} 0 A ${TAB_NOTCH_R + 0.5} ${TAB_NOTCH_R + 0.5} 0 0 1 0 ${TAB_NOTCH_R + 0.5}`}
                                fill="none"
                                stroke={color.hairline}
                                strokeWidth={1}
                              />
                            </svg>
                          </span>
                        </>
                      );
                    })()
                  ) : (
                    // 品牌 / 合并只读卡：组栏 = 品牌名或「合并展示」+ 右侧款数
                    <div data-testid="group-strip" style={{ height: 24, display: 'flex', alignItems: 'center', gap: 6, padding: `0 6px 0 ${G.rowPadX + G.cardInset + 1}px` }}>
                      <span data-testid="group-title" className="lpl-ellipsis" style={{ flex: 1, minWidth: 0, display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: color.ink }}>
                        {item.brand && <BrandDot brand={item.brand} />}
                        <span className="lpl-ellipsis">{item.title}</span>
                      </span>
                      <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute, flexShrink: 0 }}>{item.rows.length} 款</span>
                    </div>
                  )}
                  {/* 产品行：标题行 = 主关注品（圆角框、浅蓝）；只读视图仅展示，不可点编辑或删行 */}
                  {item.rows.length === 0 && card && (
                    <div style={{ ...ROW_BOX, display: 'flex', alignItems: 'center', padding: `0 ${G.rowPadX}px`, fontSize: 12, color: color.mute }}>
                      <span style={{ width: LEAD_W, flexShrink: 0 }} />
                      <span style={{ flex: 1 }}>未选主品</span>
                    </div>
                  )}
                  {item.rows.map(({ sel, card: owner, isMain }) => (
                    <GroupRow
                      key={selKey(sel)}
                      card={owner}
                      sel={sel}
                      isMain={isMain}
                      readOnly={readOnly}
                      deletable={!readOnly && (item.rows.length > 1 || !isMain)}
                      mains={currentMains}
                      onChangeMains={applyMains}
                      onOpen={() => onOpenGroup(owner.id, 'tier')}
                    />
                  ))}
                  {item.kind === 'compare' && card && !readOnly && (() => {
                    const splitGroups = splitCardByBenchmark(card, state.countryCode, state.platform);
                    if (!splitGroups) return null;
                    const ownCount = item.rows.filter((r) => isHuaweiModel(r.sel.modelId)).length;
                    const ungrouped = splitGroups.find((g) => g.label === '未分组');
                    const ungroupedCount = ungrouped ? (ungrouped.main ? 1 : 0) + ungrouped.compares.length : 0;
                    const benchGroupCount = ungrouped ? splitGroups.length - 1 : splitGroups.length;
                    return (
                      <div
                        data-testid="group-split-strip"
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          marginTop: 2,
                          height: 28,
                          padding: `0 ${G.rowPadX}px`,
                          borderRadius: G.rowRadius,
                          border: `1px solid ${EDITABLE_BORDER}`,
                          background: selectSoft,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          boxSizing: 'border-box',
                        }}
                      >
                        <span
                          className="lpl-ellipsis"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: selectSoftInk, minWidth: 0 }}
                        >
                          <PartitionOutlined aria-hidden style={{ fontSize: 11, flexShrink: 0 }} />
                          <span className="lpl-ellipsis">
                            {ownCount >= 2
                              ? `含 ${ownCount} 款我司产品 · 可按官方对标拆为 ${splitGroups.length} 组`
                              : `含非对标竞品 · 可按官方对标拆为 ${splitGroups.length} 组`}
                          </span>
                        </span>
                        <Popover
                          trigger="click"
                          placement="topRight"
                          zIndex={POPOVER_Z + 10}
                          open={splitConfirmId === card.id}
                          onOpenChange={(nextOpen) => setSplitConfirmId(nextOpen ? card.id : null)}
                          getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body}
                          styles={{ body: { padding: '10px 12px', width: 268 } }}
                          content={(
                            <div
                              data-testid="group-split-confirm-popover"
                              onClick={(e) => e.stopPropagation()}
                              style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                            >
                              <div style={{ fontSize: 12, fontWeight: 600, color: color.ink }}>
                                确认按官方对标关系拆组？
                              </div>
                              <div style={{ fontSize: 12, lineHeight: '18px', color: color.body }}>
                                将把本组（<span className="tnum" style={NUM}>{item.rows.length}</span> 款）拆为{' '}
                                <strong className="tnum" style={{ ...NUM, color: color.ink }}>{splitGroups.length}</strong> 个独立产品组：
                                <span className="tnum" style={NUM}>{benchGroupCount}</span> 个对标组
                                {ungroupedCount > 0 ? (
                                  <> + 1 个「未分组」（<span className="tnum" style={NUM}>{ungroupedCount}</span> 款）</>
                                ) : null}
                                ，拆分后可一键撤回。
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
                                <button
                                  type="button"
                                  data-testid="group-split-cancel"
                                  className="lpl-pk-ghost"
                                  onClick={() => setSplitConfirmId(null)}
                                  style={{
                                    height: 24,
                                    padding: '0 10px',
                                    borderRadius: radius.control,
                                    border: `1px solid ${color.hairline}`,
                                    background: color.canvas,
                                    color: color.body,
                                    font: 'inherit',
                                    fontSize: 12,
                                    cursor: 'pointer',
                                  }}
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  data-testid="group-split-confirm"
                                  onClick={() => splitGroup(card, splitGroups)}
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
                                  确认拆组
                                </button>
                              </div>
                            </div>
                          )}
                        >
                          <button
                            type="button"
                            data-testid="group-split-benchmark"
                            aria-label={`按对标拆分为 ${splitGroups.length} 个产品组`}
                            onClick={(e) => {
                              e.stopPropagation();
                            }}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              height: 22,
                              padding: '0 8px',
                              borderRadius: radius.control,
                              border: `1px solid ${selectAccent}`,
                              background: color.canvas,
                              color: selectSoftInk,
                              font: 'inherit',
                              fontSize: 11,
                              fontWeight: 600,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                              flexShrink: 0,
                            }}
                          >
                            <span>按对标拆组</span>
                          </button>
                        </Popover>
                      </div>
                    );
                  })()}
                </section>
              );
            })}
            {cards.length === 0 && (
              <div style={{ borderRadius: G.cardRadius, border: `1px dashed ${color.hairline}`, padding: 16, fontSize: 12, color: color.mute }}>该显示依据下没有可列的产品</div>
            )}
          </div>
          <PickerListScrollBar listRef={listRef} />
        </div>
      )}
      {!readOnly ? (
        <div
          data-testid="picker-add-group"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            paddingTop: 10,
            marginTop: 2,
            borderTop: `1px solid ${color.hairline}`,
          }}
        >
          <button type="button" aria-label="添加产品组" className="lpl-pk-ghost lpl-pk-add" onClick={() => onCreateGroup()} style={ADD_MAIN}>
            <PlusOutlined aria-hidden style={{ fontSize: 12 }} /> 添加产品组
          </button>
          {/* 底栏中间弹性槽（2026-12-11 Eason）：撤销条与拆组撤回统一落位此处，恒定 32px 高、零列表位移、消除连续删卡误触 */}
          <div style={{ flex: '1 1 0', minWidth: 0, display: 'flex', alignItems: 'center' }}>
            {activeSplitBanner ? (() => {
              const splitDetail = activeSplitBanner.ungroupedItems > 0
                ? `已按对标拆分为 ${activeSplitBanner.totalGroups} 组（${activeSplitBanner.benchGroups} 个对标组 + 未分组 ${activeSplitBanner.ungroupedItems} 款）`
                : `已按对标拆分为 ${activeSplitBanner.totalGroups} 组`;
              return (
                <div
                  data-testid="group-split-undo-bar"
                  role="status"
                  title={splitDetail}
                  style={{
                    flex: '1 1 0',
                    minWidth: 0,
                    maxWidth: '100%',
                    height: 32,
                    boxSizing: 'border-box',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '0 4px 0 10px',
                    borderRadius: radius.control,
                    border: `1px solid ${selectAccent}`,
                    background: selectSoft,
                    color: selectSoftInk,
                    fontSize: 12,
                  }}
                >
                  <PartitionOutlined aria-hidden style={{ fontSize: 11, flexShrink: 0 }} />
                  <span className="lpl-ellipsis" style={{ flex: '1 1 0', minWidth: 0, fontWeight: 500 }}>
                    已按对标拆分为 <strong className="tnum" style={NUM}>{activeSplitBanner.totalGroups}</strong> 组
                  </span>
                  <button
                    type="button"
                    data-testid="group-split-undo-btn"
                    onClick={undoSplitGroup}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      height: 22,
                      padding: '0 8px',
                      borderRadius: radius.control,
                      border: `1px solid ${selectAccent}`,
                      background: color.canvas,
                      color: selectSoftInk,
                      font: 'inherit',
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    }}
                  >
                    <RollbackOutlined aria-hidden style={{ fontSize: 10 }} />
                    <span>撤回拆组</span>
                  </button>
                  <button
                    type="button"
                    aria-label="关闭拆组提示"
                    onClick={dismissSplitBanner}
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
                      color: selectSoftInk,
                      cursor: 'pointer',
                      padding: 0,
                      flexShrink: 0,
                    }}
                  >
                    <CloseOutlined aria-hidden style={{ fontSize: 10 }} />
                  </button>
                </div>
              );
            })() : (
              <MainsUndoBar inline mains={currentMains} onChangeMains={applyMains} />
            )}
          </div>
          <button
            type="button"
            aria-label="清空全部产品组"
            data-testid="picker-list-clear"
            disabled={currentMains.length === 0}
            onClick={clearAllGroups}
            className={currentMains.length ? 'lpl-pk-ghost' : undefined}
            style={{
              ...ADD_MULTI,
              opacity: currentMains.length ? 1 : 0.45,
              cursor: currentMains.length ? 'pointer' : 'not-allowed',
            }}
          >
            清空
          </button>
          <button
            type="button"
            aria-label="应用"
            data-testid="picker-list-apply"
            className="lpl-pk-primary"
            onClick={() => onApply?.()}
            style={APPLY_MAIN}
          >
            应用
          </button>
        </div>
      ) : (
        currentMains.length > 0 && (
          <div
            data-testid="picker-readonly-bar"
            style={{
              boxSizing: 'border-box',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '6px 10px',
              borderRadius: radius.control,
              border: `1px solid ${color.hairline}`,
              background: color.canvasSoft,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: color.body, minWidth: 0 }}>
              <LockOutlined aria-hidden style={{ fontSize: 12, color: color.mute, flexShrink: 0 }} />
              <span className="lpl-ellipsis">{basis === 'brand' ? '品牌' : '合并'}视图仅预览，请在「产品组」编辑</span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              {switchToGroupBtn}
              {hasPendingChanges && onApply && (
                <button
                  type="button"
                  aria-label="应用"
                  data-testid="picker-list-apply"
                  className="lpl-pk-primary"
                  onClick={onApply}
                  style={{ ...APPLY_MAIN, height: 26, minWidth: 64, padding: '0 14px' }}
                >
                  应用
                </button>
              )}
            </span>
          </div>
        )
      )}
    </div>
  );
}
