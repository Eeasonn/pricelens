// ============================================================
// 选品浮窗 · 产品组列表（2026-12-01 Figma 方案 A v3 F3-1 ~ F3-5 / R1）：
// 组卡全宽单列（768）、每页 3 组、翻页器在顶行；一行一个产品、行高 28、hairline 分隔。
// 每行：色点 · 品牌（mute）· 型号（居左、唯一弹性元素）· 配置 chip（可切换）· 版本 chip（次级配置）
// · 价格（11 号 mute 右对齐）· ×。任何情况下不出现内部横向滚动条。
// 2026-12-01 晚 Eason：产品组上不要多余信息（标记 / 跟随标签全部去掉），组名 = 主关注品名称，组卡真边框。
// 2026-12-01 深夜 Eason：①去掉产品组内第一行，标题行直接承载主品信息 + 存为模板 + 删除；⋮ 菜单（跟随 /
// 重新按价格匹配）不要；②产品之间的分割线太多，改成「都是圆角框」——每个产品一个 hairline 圆角框，不再画分割线；
// ③模板 chip 行回到面板最上方占一行（TemplateRow）。
// ============================================================
import { useState, type CSSProperties, type ReactNode } from 'react';
import { Popover, Tooltip } from 'antd';
import { CheckOutlined, DownOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import { isHuaweiModel, remapSelection, selKey, withGroupSelections } from '../../state/mainSelection';
import { color, font, formatPrice, radius, selectSoftInk } from '../../theme/tokens';
import TemplateRow from './TemplateRow';
import BrandDot, { brandLabelOf } from '../BrandMark';
import { brandOfModel, configTextOf, defaultColorSkuIds, modelNameOf, referencePriceOf, type ModelNode } from '../ProductCascader/tree';
import { ColorChip, DeleteX, EDITABLE_BORDER, GroupDeleteX, POPOVER_Z, useTreeData } from './pickerBits';
import { recordMainsChange } from './mainsUndo';
import { G } from './pickerGeometry';
import { MainsUndoBar } from './mainsUndo';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
export const GROUP_PAGE_SIZE = 3;
/** 阻止冒泡到组卡（卡空白处点击 = 进入按档位） */
const stop0 = (e: { stopPropagation: () => void }): void => e.stopPropagation();

/** 配置 chip（可切换；多配置型号才显示） */
function ConfigChip({ sel, model, onChoose }: { sel: ProductSelection; model?: ModelNode; onChoose: (next: ProductSelection) => void }) {
  const [open, setOpen] = useState(false);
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

/** 产品行（圆角框）：variant=title = 标题行（承载主品 + 存为模板 + 删除组）；点行 → 进入编辑态 */
export function GroupRow({ card, sel, variant, onOpen, actions: extraActions }: { card: MainProduct; sel: ProductSelection; variant: 'title' | 'row'; onOpen: () => void; actions?: ReactNode }) {
  const { state, actions } = useFilters();
  const { romramByKey, fullTree } = useTreeData();
  const brand = brandOfModel(sel.modelId);
  const node = romramByKey.get(`${sel.modelId}|${sel.romram}`);
  const model = fullTree.flatMap((item) => item.series).flatMap((series) => series.models).find((item) => item.modelId === sel.modelId);
  const fullName = [brandLabelOf(brand), modelNameOf(sel.modelId), configTextOf(sel.romram)].filter(Boolean).join(' ');
  const selections = (): ProductSelection[] => [card.main, ...card.compares].filter((item): item is ProductSelection => item != null);
  const write = (next: ProductSelection[]): void => {
    actions.setMains(state.mains.map((item) => (item.id === card.id ? withGroupSelections(item, next, state.countryCode) : item)));
  };
  const isMain = card.main === sel;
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
      <button
        type="button"
        data-testid="product-group-select-trigger"
        aria-label={`编辑产品组：${fullName}`}
        title={`${fullName} · 点击编辑整个产品组`}
        onClick={(event) => { event.stopPropagation(); onOpen(); }}
        style={{ display: 'inline-flex', alignItems: 'center', flex: '1 1 auto', gap: 6, minWidth: 0, height: '100%', padding: 0, border: 'none', background: 'transparent', color: color.ink, font: 'inherit', fontSize: 12, textAlign: 'left', cursor: 'pointer' }}
      >
        <BrandDot brand={brand} />
        <span style={{ flexShrink: 0, fontSize: 12, color: color.mute }}>{brandLabelOf(brand)}</span>
        <span className="lpl-ellipsis" style={{ minWidth: 0, fontSize: 12, fontWeight: 500, color: color.ink }}>{modelNameOf(sel.modelId)}</span>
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
      <span data-testid="product-group-price" className="tnum" style={{ ...NUM, width: G.priceW, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: price == null ? color.mute : color.mute, whiteSpace: 'nowrap' }}>
        {price == null ? '暂无价格' : formatPrice(Math.round(price), state.currency)}
      </span>
      {extraActions}
      {variant === 'title' && <span aria-hidden style={{ width: 20, flexShrink: 0 }} />}
      {variant === 'row' && (
        <span className="lpl-row-delete" onClick={stop} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 20, height: 20, flexShrink: 0 }}>
          <DeleteX
            label={`移除产品 ${fullName}`}
            size={10}
            onClick={() => {
              recordMainsChange(`已从产品组移除 ${modelNameOf(sel.modelId)}`, state.mains);
              write(selections().filter((item) => item !== sel));
            }}
          />
        </span>
      )}
    </div>
  );
}

/** 组名 = 主关注品型号名（品牌点随行）；没有主品 = 「未选主品」 */
export function cardTitle(card: MainProduct): string {
  return card.main ? modelNameOf(card.main.modelId) : '未选主品';
}

export default function GroupCardList({
  page, onOpenGroup, onCreateGroup, onSaveTemplate,
}: {
  page: number;
  /** 点组卡空白处 → 按档位；点产品行 → 按产品 */
  onOpenGroup: (cardId: string, mode: 'tier' | 'product') => void;
  /** 添加产品组：单选（一个主品 + 手挑竞品）/ 多选（单品牌多主品，自动带出；Eason 2026-12-01 深夜） */
  onCreateGroup: (kind: 'single' | 'multi') => void;
  onSaveTemplate: (card: MainProduct) => void;
}) {
  const { state, actions } = useFilters();
  const mains = state.mains;
  const shown = mains.slice(page * GROUP_PAGE_SIZE, page * GROUP_PAGE_SIZE + GROUP_PAGE_SIZE);
  const deleteGroup = (card: MainProduct): void => {
    recordMainsChange(`已删除产品组 ${card.main ? modelNameOf(card.main.modelId) : ''}`.trim(), mains);
    actions.setMains(mains.filter((c) => c.id !== card.id));
  };
  return (
    <div data-testid="group-card-list" style={{ padding: `8px ${G.panelPadX}px ${G.panelPadX}px`, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <TemplateRow />
      <MainsUndoBar />
      {mains.length === 0 ? (
        <div data-testid="picker-empty" style={{ borderRadius: G.cardRadius, border: `1px solid ${color.hairline}`, padding: 24, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 12, color: color.mute }}>还没有产品组：先选 1 个主关注品，再挑 2–3 个竞品</span>
          <span style={{ display: 'inline-flex', gap: 8 }}>
            <button type="button" className="lpl-pk-ghost" onClick={() => onCreateGroup('single')} style={{ height: 28, padding: '0 12px', border: `1px solid ${color.ink}`, borderRadius: radius.control, background: color.ink, color: color.onPrimary, font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>添加产品组 · 单选</button>
            <button type="button" className="lpl-pk-ghost" onClick={() => onCreateGroup('multi')} style={{ height: 28, padding: '0 12px', border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvas, color: color.body, font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}>添加产品组 · 多选</button>
          </span>
        </div>
      ) : (
        <div className="lpl-tier-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 'min(468px, calc(100vh - 300px))', overflowY: 'auto', padding: 1 }}>
          {shown.map((card) => {
            const comps = card.compares;
            const mainSel = card.main;
            return (
              <section
                key={card.id}
                data-testid="group-card"
                aria-label={cardTitle(card)}
                onClick={(e) => {
                  const t = e.target as Element;
                  if (t !== e.currentTarget && t.closest('button, [role="button"], input, a, .ant-popover')) return;
                  onOpenGroup(card.id, 'tier');
                }}
                style={{ flexShrink: 0, boxSizing: 'border-box', borderRadius: G.cardRadius, border: `1px solid ${color.hairline}`, background: color.canvas, padding: 4, display: 'flex', flexDirection: 'column', gap: 2 }}
              >
                {/* 组栏（Eason 2026-12-01 深夜「再增加一行」）：承载存为模板 / 删除，标题行因此与竞品行的规格、价格纵向对齐；
                    按品牌分图时这一栏放品牌 */}
                <div data-testid="group-strip" style={{ height: 24, display: 'flex', alignItems: 'center', gap: 2, padding: '0 2px 0 6px' }}>
                  <span style={{ flex: 1 }} />
                  <Tooltip title="存为模板" zIndex={1650}>
                    <button type="button" aria-label="存为模板" data-testid="group-save-template" className="lpl-pk-ghost" onClick={(e) => { e.stopPropagation(); onSaveTemplate(card); }} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 22, padding: 0, border: 'none', borderRadius: radius.control, background: 'transparent', color: color.mute, cursor: 'pointer', flexShrink: 0 }}>
                      <SaveOutlined aria-hidden style={{ fontSize: 12 }} />
                    </button>
                  </Tooltip>
                  <span onClick={stop0} style={{ display: 'inline-flex' }}>
                    <GroupDeleteX label={card.main ? `删除产品组 ${modelNameOf(card.main.modelId)}` : '删除产品组'} onClick={() => deleteGroup(card)} />
                  </span>
                </div>
                {/* 标题行 = 主关注品（圆角框、浅蓝）；行尾留与竞品行相同的 20px 位，规格 / 价格对齐 */}
                {mainSel ? (
                  <GroupRow card={card} sel={mainSel} variant="title" onOpen={() => onOpenGroup(card.id, 'tier')} />
                ) : (
                  <div style={{ ...ROW_BOX, display: 'flex', alignItems: 'center', padding: `0 ${G.rowPadX}px`, fontSize: 12, color: color.mute }}>
                    <span style={{ flex: 1 }}>未选主品</span>
                    <span style={{ width: 20, flexShrink: 0 }} />
                  </div>
                )}
                {/* 竞品行：每个产品一个圆角框，不画分割线 */}
                {comps.length === 0 && <div style={{ height: G.rowH, display: 'flex', alignItems: 'center', padding: `0 ${G.rowPadX}px`, fontSize: 12, color: color.mute }}>还没有竞品——点这里按档位挑选</div>}
                {comps.map((sel) => (
                  <GroupRow key={selKey(sel)} card={card} sel={sel} variant="row" onOpen={() => onOpenGroup(card.id, 'product')} />
                ))}
              </section>
            );
          })}
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }} data-testid="picker-add-group">
        <button
          type="button"
          aria-label="添加产品组（单选）"
          className="lpl-pk-ghost"
          onClick={() => onCreateGroup('single')}
          style={{ height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvasSoft2, color: color.body, font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}
        >
          <PlusOutlined aria-hidden style={{ fontSize: 12 }} /> 添加产品组 · 单选
        </button>
        <button
          type="button"
          aria-label="添加产品组（多选）"
          className="lpl-pk-ghost"
          onClick={() => onCreateGroup('multi')}
          style={{ height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvasSoft2, color: color.body, font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}
        >
          <PlusOutlined aria-hidden style={{ fontSize: 12 }} /> 添加产品组 · 多选
        </button>
      </div>
    </div>
  );
}

