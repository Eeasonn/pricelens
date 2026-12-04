// ============================================================
// 选品浮窗 · 产品组列表（2026-12-01 Figma 方案 A v3 F3-1 ~ F3-5 / R1）：
// 组卡全宽单列（768）、每页 3 组、翻页器在顶行；一行一个产品、行高 28。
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
import { useState, type CSSProperties } from 'react';
import { Popover, Tooltip } from 'antd';
import { CheckOutlined, CloseOutlined, DownOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import type { Industry } from '../../dataModel/types';
import { remapSelection, selKey, withGroupSelections } from '../../state/mainSelection';
import { color, font, formatPrice, radius, selectSoftInk } from '../../theme/tokens';
import TemplateRow from './TemplateRow';
import BrandDot, { brandLabelOf } from '../BrandMark';
import { brandOfModel, configTextOf, defaultColorSkuIds, modelNameOf, referencePriceOf, type ModelNode } from '../ProductCascader/tree';
import { ColorChip, EDITABLE_BORDER, POPOVER_Z, useTopEscClose, useTreeData } from './pickerBits';
import { recordMainsChange } from './mainsUndo';
import { G } from './pickerGeometry';
import { MainsUndoBar } from './mainsUndo';
import { columnsOf } from '../../chart/PriceTrend/columnsModel';
import type { DisplayBasis } from './DisplayBasisSwitch';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
export const GROUP_PAGE_SIZE = 3;

/** 配置 chip（可切换；多配置型号才显示） */
function ConfigChip({ sel, model, onChoose }: { sel: ProductSelection; model?: ModelNode; onChoose: (next: ProductSelection) => void }) {
  const [open, setOpen] = useState(false);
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
      styles={{ body: { padding: 4, width: 176 } }}
      content={(
        <div role="listbox" aria-label={`配置 ${modelNameOf(sel.modelId)}`} style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          {model.romrams.map((option) => {
            const selected = selKey(sel) === selKey({ modelId: option.modelId, romram: option.romram, skuIds: [] });
            return (
              <button
                key={option.key}
                type="button"
                role="option"
                aria-selected={selected}
                className="lpl-pk-ghost"
                onClick={() => { onChoose(remapSelection(sel, undefined, option)); setOpen(false); }}
                style={{ display: 'flex', alignItems: 'center', gap: 6, height: 28, padding: '0 8px', border: 'none', borderRadius: radius.control, background: selected ? '#e8f1ff' : 'transparent', color: color.ink, font: 'inherit', fontSize: 12, textAlign: 'left', cursor: 'pointer' }}
              >
                <span style={{ width: 14, color: selectSoftInk }}>{selected ? <CheckOutlined aria-hidden style={{ fontSize: 11 }} /> : null}</span>
                <span>{configTextOf(option.romram) || '默认'}</span>
              </button>
            );
          })}
        </div>
      )}
    >
      <button
        type="button"
        aria-label={`更换配置：${modelNameOf(sel.modelId)} 当前 ${label}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="lpl-pk-ghost"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 20, maxWidth: 104, padding: '0 7px', borderRadius: radius.pill, fontSize: 11, fontWeight: 600, color: color.body, background: color.canvas, border: `1px solid ${EDITABLE_BORDER}`, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 1000, minWidth: 40 }}
      >
        <span className="lpl-ellipsis">{label}</span><DownOutlined aria-hidden style={{ fontSize: 7 }} />
      </button>
    </Popover>
  );
}

/** 行的圆角框样式（2026-12-01 深夜 Eason：产品之间不再画分割线，每个产品一个圆角框） */
const ROW_BOX: CSSProperties = { boxSizing: 'border-box', height: G.rowH + 2, border: `1px solid ${color.hairline}`, borderRadius: 6 };
/** 行首槽位宽：平时是品牌色点；可删除的行悬停时色点换成 ×（位置相同、不占额外空间） */
const LEAD_W = 14;
/** 产品组卡顶部的「耳」（2026-12-04 Eason：小圆角、只放存为模板 / 删除）：宽定长（凹圆角要按它定位），
 *  高 26；耳的下沿压住卡身顶边线 1px（耳不画底边），所以元素高 = TAB_H + 1 */
const TAB_W = 76;
const TAB_H = 26;
const TAB_R = 6;
/** 耳的左缘拐下来接卡身的凹圆角半径 */
const TAB_NOTCH_R = 8;
/** 耳内按钮（存为模板 / 删除同款纯图标——耳本身就是这一组动作的区域，图标不再各带方框） */
const TAB_BTN: CSSProperties = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 22, padding: 0, border: 'none', borderRadius: radius.control, background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0 };
/** 凹圆角：一个 (R+1)×R 的小块，径向渐变画 1px 弧线（半径 R~R+1，圆心在左上角）+ 弧线外侧填卡底色。
 *  坐标相对卡身（section）内沿：卡身顶边线在 y ∈ [−1, 0]，耳的左边线在 x ∈ [耳左, 耳左+1]——
 *  弧线的两端正好落在两条线上。先于「耳」渲染（耳的左边线压在它上面） */
const notchStyle = (): CSSProperties => {
  const R = TAB_NOTCH_R;
  const edge = TAB_W + R - 1;
  return {
    position: 'absolute',
    right: edge,
    top: -1 - R,
    width: R + 1,
    height: R,
    background: `radial-gradient(circle at 0 0, transparent ${R}px, ${color.hairline} ${R}px, ${color.hairline} ${R + 1}px, ${color.canvas} ${R + 1}px)`,
    pointerEvents: 'none',
  };
};

/** 产品行（圆角框）：isMain = 标题行（承载主品，浅蓝）；点行 → 进入该组的编辑态。
 *  deletable = 行首可换成 ×（竞品行；分卡模式下主品行也可移除） */
export function GroupRow({ card, sel, isMain, deletable, onOpen }: { card: MainProduct; sel: ProductSelection; isMain: boolean; deletable?: boolean; onOpen: () => void }) {
  const { state, actions } = useFilters();
  const { romramByKey, fullTree } = useTreeData();
  const brand = brandOfModel(sel.modelId);
  const node = romramByKey.get(`${sel.modelId}|${sel.romram}`);
  const model = fullTree.flatMap((item) => item.series).flatMap((series) => series.models).find((item) => item.modelId === sel.modelId);
  const fullName = [brandLabelOf(brand), modelNameOf(sel.modelId), configTextOf(sel.romram)].filter(Boolean).join(' ');
  const selections = (): ProductSelection[] => [card.main, ...card.compares].filter((item): item is ProductSelection => item != null);
  /** 本行所在卡换成给定选择后的整份选品（换配置 / 换色 / 移除共用；不写状态） */
  const mainsAfter = (next: ProductSelection[]): MainProduct[] =>
    state.mains.map((item) => (item.id === card.id ? withGroupSelections(item, next, state.countryCode) : item));
  const write = (next: ProductSelection[]): void => actions.setMains(mainsAfter(next));
  /** 移除本行：撤销登记带上「即将写入的选品」与口径——期间别处改过选品 / 换了口径，
   *  这一步不再可撤销（审计 D-19）。换配置 / 换色不记撤销（与此前一致）。 */
  const remove = (): void => {
    const nextMains = mainsAfter(selections().filter((item) => item !== sel));
    recordMainsChange(`已从产品组移除 ${modelNameOf(sel.modelId)}`, state.mains, nextMains, { countryCode: state.countryCode, industry: state.industry });
    actions.setMains(nextMains);
  };
  const price = referencePriceOf(node, state.currency);
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <div
      data-testid="product-group-row"
      data-main={isMain ? 'true' : undefined}
      className="lpl-picker-row lpl-product-row"
      onClick={(event) => { event.stopPropagation(); onOpen(); }}
      style={{ position: 'relative', display: 'flex', alignItems: 'center', columnGap: 6, minWidth: 0, ...ROW_BOX, padding: `0 ${G.rowPadX}px`, background: isMain ? '#f3f8ff' : color.canvas, cursor: 'pointer' }}
    >
      <span
        className={deletable ? 'lpl-row-lead has-delete' : 'lpl-row-lead'}
        style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: LEAD_W, flexShrink: 0, alignSelf: 'stretch' }}
      >
        <span className="lpl-dot" style={{ display: 'inline-flex', transition: 'opacity 120ms ease' }}><BrandDot brand={brand} /></span>
        {deletable && (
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
      <button
        type="button"
        data-testid="product-group-select-trigger"
        aria-label={`编辑产品组：${fullName}`}
        title={`${fullName} · 点击编辑整个产品组`}
        onClick={(event) => { event.stopPropagation(); onOpen(); }}
        style={{ display: 'inline-flex', alignItems: 'center', flex: '1 1 auto', gap: 6, minWidth: 0, height: '100%', padding: 0, border: 'none', background: 'transparent', color: color.ink, font: 'inherit', fontSize: 12, textAlign: 'left', cursor: 'pointer' }}
      >
        <span style={{ flexShrink: 0, fontSize: 12, fontWeight: isMain ? 600 : 400, color: color.mute }}>{brandLabelOf(brand)}</span>
        <span data-testid={isMain ? 'group-main-name' : undefined} className="lpl-ellipsis" style={{ minWidth: 0, fontSize: 12, fontWeight: isMain ? 700 : 500, color: color.ink }}>{modelNameOf(sel.modelId)}</span>
      </button>
      <span onClick={stop} onKeyDown={stop} style={{ display: 'inline-flex', flexShrink: 1000, minWidth: 40, maxWidth: 104 }}>
        <ConfigChip sel={sel} model={model} onChoose={(next) => write(selections().map((item) => (item === sel ? next : item)))} />
      </span>
      <span onClick={stop} onKeyDown={stop} style={{ display: 'inline-flex', flexShrink: 1000 }}>
        <ColorChip
          node={node}
          skuIds={sel.skuIds}
          tone="soft"
          currency={state.currency}
          onToggle={(skuId, next) => {
            const skuIds = next ? [...new Set([...sel.skuIds, skuId])] : sel.skuIds.filter((id) => id !== skuId);
            if (skuIds.length) write(selections().map((item) => (item === sel ? { ...sel, skuIds } : item)));
          }}
          onReset={() => { if (node) write(selections().map((item) => (item === sel ? { ...sel, skuIds: defaultColorSkuIds(node) } : item))); }}
        />
      </span>
      {/* 价格贴右缘：行尾不再给删除按钮留位（Eason 2026-12-01 深夜第四轮） */}
      <span data-testid="product-group-price" className="tnum" style={{ ...NUM, minWidth: G.priceMinW, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: price == null ? color.mute : color.mute, whiteSpace: 'nowrap' }}>
        {price == null ? '暂无价格' : formatPrice(Math.round(price), state.currency)}
      </span>
    </div>
  );
}

/** 组名 = 主关注品型号名（品牌点随行）；没有主品 = 「未选主品」 */
export function cardTitle(card: MainProduct): string {
  return card.main ? modelNameOf(card.main.modelId) : '未选主品';
}

export interface CardRow { sel: ProductSelection; card: MainProduct; isMain: boolean }
export interface ListCard { key: string; /** 卡左上角的标（产品组 / 合并 = 序号 1 / 2 / 3；品牌 = 品牌名） */ title: string; /** 无障碍名（产品组 = 主品名） */ ariaLabel: string; /** 卡的形态：产品组卡（合并档也是它）/ 品牌卡 */ kind: 'compare' | 'brand'; card: MainProduct | null; brand?: string; rows: CardRow[] }

/** 列表卡片（纯函数）：产品组 / 合并 = 每组一张卡（组名 = 主品名）；品牌 = 按分列图同一依据
 *  （columnsOf）重排成小卡片、左上角写品牌名——行 = 该品牌下的在册产品，记着它所属的产品组（点行进该组编辑、
 *  × 从该组移除；同款只在它当主品的那组，否则首次出现的那组） */
export function listCardsOf(
  mains: readonly MainProduct[],
  basis: DisplayBasis,
  ctx: { industry: Industry; countryCode: string; brandOrder: readonly string[] },
): ListCard[] {
  if (basis !== 'brand') {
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
  const ownerOf = (sel: ProductSelection): CardRow => {
    const k = selKey(sel);
    const own = mains.find((m) => m.main && selKey(m.main) === k);
    if (own && own.main) return { sel, card: own, isMain: true };
    const holder = mains.find((m) => m.compares.some((c) => selKey(c) === k)) ?? mains[0];
    return { sel, card: holder, isMain: false };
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

/** 翻页器单位 */
export const cardUnitOf = (basis: DisplayBasis): string => (basis === 'brand' ? '品牌' : '组');

const ADD_MAIN: CSSProperties = { height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvasSoft2, color: color.body, font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer' };
/** 多选入口：一个小框只写「多选」（Eason 2026-12-01 深夜第四轮：主推单选模式） */
const ADD_MULTI: CSSProperties = { ...ADD_MAIN, padding: '0 14px', background: color.canvas };

export default function GroupCardList({
  cards, page, basis, onOpenGroup, onCreateGroup, onSaveTemplate,
}: {
  /** listCardsOf 产出（全部卡片，已按当前显示依据排好） */
  cards: ListCard[];
  page: number;
  basis: DisplayBasis;
  /** 点组卡空白处 → 按档位；点产品行 → 按产品 */
  onOpenGroup: (cardId: string, mode: 'tier' | 'product') => void;
  /** 添加产品组：单选（一个主品 + 手挑竞品）/ 多选（单品牌多主品，自动带出；Eason 2026-12-01 深夜） */
  onCreateGroup: (kind: 'single' | 'multi') => void;
  onSaveTemplate: (card: MainProduct) => void;
}) {
  const { state, actions } = useFilters();
  const mains = state.mains;
  const shown = cards.slice(page * GROUP_PAGE_SIZE, page * GROUP_PAGE_SIZE + GROUP_PAGE_SIZE);
  const deleteGroup = (card: MainProduct): void => {
    const next = mains.filter((c) => c.id !== card.id);
    recordMainsChange(`已删除产品组 ${card.main ? modelNameOf(card.main.modelId) : ''}`.trim(), mains, next, { countryCode: state.countryCode, industry: state.industry });
    actions.setMains(next);
  };
  const addButtons = (compact: boolean) => (
    <>
      <button type="button" aria-label="添加产品组" className="lpl-pk-ghost" onClick={() => onCreateGroup('single')} style={compact ? { ...ADD_MAIN, height: 28 } : ADD_MAIN}>
        <PlusOutlined aria-hidden style={{ fontSize: 12 }} /> 添加产品组
      </button>
      <button type="button" aria-label="多选添加产品组" data-testid="picker-add-group-multi" className="lpl-pk-ghost" onClick={() => onCreateGroup('multi')} style={compact ? { ...ADD_MULTI, height: 28 } : ADD_MULTI}>
        多选
      </button>
    </>
  );
  return (
    <div data-testid="group-card-list" style={{ padding: `8px ${G.panelPadX}px ${G.panelPadX}px`, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <TemplateRow />
      <MainsUndoBar />
      {mains.length === 0 ? (
        <div data-testid="picker-empty" style={{ borderRadius: G.cardRadius, border: `1px solid ${color.hairline}`, padding: 24, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 12, color: color.mute }}>还没有产品组：先选 1 个主关注品，再挑 2–3 个竞品</span>
          <span style={{ display: 'inline-flex', gap: 8 }}>{addButtons(true)}</span>
        </div>
      ) : (
        <div className="lpl-tier-scroll" data-testid={basis === 'compare' ? undefined : 'grouped-card-list'} style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 'min(468px, calc(100vh - 300px))', overflowY: 'auto', padding: 1 }}>
          {shown.map((item) => {
            const card = item.card;
            return (
              <section
                key={item.key}
                data-testid="group-card"
                data-basis={item.kind}
                aria-label={item.ariaLabel}
                onClick={(e) => {
                  const t = e.target as Element;
                  if (t !== e.currentTarget && t.closest('button, [role="button"], input, a, .ant-popover')) return;
                  if (card) onOpenGroup(card.id, 'tier');
                }}
                style={{
                  flexShrink: 0, position: 'relative', boxSizing: 'border-box',
                  // 产品组卡的「耳」伸到卡身之上：每张卡上留出耳高（卡间距因此 = 耳高 + gap）
                  marginTop: item.kind === 'compare' ? TAB_H : 0,
                  borderRadius: item.kind === 'compare' ? `${G.cardRadius}px 0 0 ${G.cardRadius}px` : G.cardRadius,
                  border: `1px solid ${color.hairline}`, background: color.canvas, padding: G.cardInset, display: 'flex', flexDirection: 'column', gap: 2,
                }}
              >
                {item.kind === 'compare' ? (
                  card && (
                    <>
                      <span aria-hidden style={notchStyle()} />
                      {/* 顶部小圆角「耳」：只放存为模板 / 删除（Eason 2026-12-04：去掉 1 / 2 / 3 序号，
                          这个空间直接覆盖保存和删除区域，再自然拐下来包住主品） */}
                      <div
                        data-testid="group-strip"
                        role="group"
                        aria-label="产品组操作"
                        style={{ position: 'absolute', top: -(TAB_H + 1), right: -1, width: TAB_W, height: TAB_H + 1, boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: 2, padding: `1px 5px 0 10px`, border: `1px solid ${color.hairline}`, borderBottom: 'none', borderRadius: `${TAB_R}px ${TAB_R}px 0 0`, background: color.canvas }}
                      >
                        <Tooltip title="存为模板" zIndex={1650}>
                          <button type="button" aria-label="存为模板" data-testid="group-save-template" className="lpl-pk-ghost" onClick={(e) => { e.stopPropagation(); onSaveTemplate(card); }} style={TAB_BTN}>
                            <SaveOutlined aria-hidden style={{ fontSize: 12 }} />
                          </button>
                        </Tooltip>
                        <Tooltip title="删除产品组" zIndex={1650}>
                          <button
                            type="button"
                            aria-label={card.main ? `删除产品组 ${modelNameOf(card.main.modelId)}` : '删除产品组'}
                            data-testid="group-delete"
                            className="lpl-pk-ghost lpl-pk-del"
                            onClick={(e) => { e.stopPropagation(); deleteGroup(card); }}
                            style={TAB_BTN}
                          >
                            <CloseOutlined aria-hidden style={{ fontSize: 11 }} />
                          </button>
                        </Tooltip>
                      </div>
                    </>
                  )
                ) : (
                  // 品牌卡：组栏 = 品牌名（没有产品组级动作）
                  <div data-testid="group-strip" style={{ height: 24, display: 'flex', alignItems: 'center', gap: 2, padding: `0 2px 0 ${G.rowPadX + G.cardInset + 1}px` }}>
                    <span data-testid="group-title" className="lpl-ellipsis" style={{ flex: 1, minWidth: 0, display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: color.ink }}>
                      {item.brand && <BrandDot brand={item.brand} />}
                      <span className="lpl-ellipsis">{item.title}</span>
                    </span>
                  </div>
                )}
                {/* 产品行：标题行 = 主关注品（圆角框、浅蓝）；分卡模式下同款若在某组是主品，那一行同样浅蓝 */}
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
                    deletable={item.kind !== 'compare' || !isMain}
                    onOpen={() => onOpenGroup(owner.id, isMain ? 'tier' : 'product')}
                  />
                ))}
                {item.kind === 'compare' && card && card.compares.length === 0 && (
                  <div style={{ height: G.rowH, display: 'flex', alignItems: 'center', padding: `0 ${G.rowPadX}px`, fontSize: 12, color: color.mute }}>还没有竞品——点这里按档位挑选</div>
                )}
              </section>
            );
          })}
          {shown.length === 0 && (
            <div style={{ borderRadius: G.cardRadius, border: `1px dashed ${color.hairline}`, padding: 16, fontSize: 12, color: color.mute }}>该显示依据下没有可列的产品</div>
          )}
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8 }} data-testid="picker-add-group">
        {addButtons(false)}
      </div>
    </div>
  );
}
