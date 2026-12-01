// ============================================================
// 选品浮窗 · 产品组列表（2026-12-01 Figma 方案 A v3 F3-1 ~ F3-5 / R1）：
// 组卡全宽单列（768）、每页 3 组、翻页器在顶行；一行一个产品、行高 28、hairline 分隔。
// 每行：色点 · 品牌（mute）· 型号（居左、唯一弹性元素）· 主关注品 / 来源标记（对标 / 价格 / 手动）
// · 配置 chip（可切换）· 版本 chip（次级配置）· 价格（11 号 mute 右对齐）· ×。
// 任何情况下不出现内部横向滚动条；悬停底色圆角 4 = 卡片 8 − 内缩 4（同心）。
// 组头只保留「跟随对标矩阵」状态 + ⋮ + ×；来源跟着竞品走，不再给组贴组级标签。
// ============================================================
import { useState, type ReactNode } from 'react';
import { Dropdown, Popover, Tooltip } from 'antd';
import { CheckOutlined, DownOutlined, MoreOutlined, PlusOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import { compareSourcesOf, isHuaweiModel, remapSelection, selKey, withGroupSelections } from '../../state/mainSelection';
import { color, font, formatPrice, radius, selectSoftInk } from '../../theme/tokens';
import BrandDot, { brandLabelOf } from '../BrandMark';
import { brandOfModel, configTextOf, defaultColorSkuIds, modelNameOf, referencePriceOf, type ModelNode } from '../ProductCascader/tree';
import { ColorChip, DeleteX, EDITABLE_BORDER, GroupDeleteX, POPOVER_Z, TIP_Z, useTreeData } from './pickerBits';
import { recordMainsChange } from './mainsUndo';
import { G } from './pickerGeometry';
import { MainsUndoBar } from './mainsUndo';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
export const GROUP_PAGE_SIZE = 3;

/** 来源标记（4px 圆角小矩形，与可点击的胶囊 chip 区分） */
function SourceMark({ kind }: { kind: 'benchmark' | 'price' | 'manual' }) {
  const palette = {
    benchmark: { border: color.hairlineStrong, ink: color.ink, label: '对标', tip: '来自数据管理 → 竞品对标（跟随矩阵更新）' },
    price: { border: 'rgba(0, 112, 243, 0.35)', ink: selectSoftInk, label: '价格', tip: '价格相近推荐；选中时定格，⋮ 菜单「重新按价格匹配」可刷新' },
    manual: { border: color.hairline, ink: color.mute, label: '手动', tip: '手动添加' },
  }[kind];
  return (
    <Tooltip title={palette.tip} mouseEnterDelay={0.3}>
      <span data-testid="row-source-mark" data-source={kind} style={{ display: 'inline-flex', alignItems: 'center', height: 16, padding: '0 5px', borderRadius: 4, border: `1px solid ${palette.border}`, color: palette.ink, fontSize: 11, lineHeight: '14px', whiteSpace: 'nowrap', flexShrink: 0 }}>
        {palette.label}
      </span>
    </Tooltip>
  );
}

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

/** 产品行（28 高）：点行 → 进入编辑态（按产品） */
export function GroupRow({ card, sel, index, onOpen }: { card: MainProduct; sel: ProductSelection; index: number; onOpen: () => void }) {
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
  const sources = isMain ? [] : compareSourcesOf(card, selKey(sel));
  const source: 'benchmark' | 'price' | 'manual' = sources.includes('matrix') ? 'benchmark' : sources.includes('tier') ? 'price' : 'manual';
  return (
    <div
      data-testid="product-group-row"
      data-main={isMain ? 'true' : undefined}
      className="lpl-picker-row lpl-product-row"
      onClick={(event) => { event.stopPropagation(); onOpen(); }}
      style={{ position: 'relative', display: 'flex', alignItems: 'center', columnGap: 6, minWidth: 0, height: G.rowH, padding: `0 ${G.rowPadX}px`, margin: `0 ${G.cardInset}px`, borderRadius: G.rowRadius, background: isMain ? '#f3f8ff' : 'transparent', borderTop: index === 0 ? 'none' : `1px solid ${color.hairline}`, cursor: 'pointer' }}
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
      {isMain ? (
        <span style={{ fontSize: 11, color: selectSoftInk, whiteSpace: 'nowrap', flexShrink: 0 }}>主关注品</span>
      ) : (
        <SourceMark kind={source} />
      )}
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
    </div>
  );
}

/** 组卡 ⋮ 菜单：跟随对标矩阵（开关）· 重新按价格匹配 · 存为模板 */
function GroupMenu({ card, onRematch, onSaveTemplate }: { card: MainProduct; onRematch: () => void; onSaveTemplate: () => void }) {
  const { actions } = useFilters();
  const canFollow = card.main != null && isHuaweiModel(card.main.modelId);
  return (
    <Dropdown
      trigger={['click']}
      placement="bottomRight"
      getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body}
      menu={{
        items: [
          { key: 'follow', disabled: !canFollow, label: <span role="menuitemcheckbox" aria-checked={!!card.auto} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span style={{ width: 14 }}>{card.auto ? <CheckOutlined style={{ fontSize: 11 }} /> : null}</span>跟随对标矩阵</span> },
          { key: 'rematch', disabled: !card.main, label: '重新按价格匹配' },
          { key: 'save', disabled: !card.main, label: '存为模板' },
        ],
        onClick: ({ key, domEvent }) => {
          domEvent.stopPropagation();
          if (key === 'follow' && canFollow) actions.autoMatchCard(card.id);
          else if (key === 'rematch') onRematch();
          else if (key === 'save') onSaveTemplate();
        },
      }}
    >
      <button type="button" aria-label="产品组操作" title="产品组操作" className="lpl-pk-ghost" data-testid="group-menu" onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 24, padding: 0, border: 'none', borderRadius: radius.control, background: 'transparent', color: color.mute, cursor: 'pointer' }}>
        <MoreOutlined style={{ fontSize: 13 }} />
      </button>
    </Dropdown>
  );
}

export default function GroupCardList({
  page, onOpenGroup, onCreateGroup, onRematchGroup, onSaveTemplate,
}: {
  page: number;
  /** 点组卡空白处 → 按档位；点产品行 → 按产品 */
  onOpenGroup: (cardId: string, mode: 'tier' | 'product') => void;
  onCreateGroup: () => void;
  onRematchGroup: (cardId: string) => void;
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
    <div data-testid="group-card-list" style={{ padding: `12px ${G.panelPadX}px ${G.panelPadX}px`, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <MainsUndoBar />
      {mains.length === 0 ? (
        <div data-testid="picker-empty" style={{ borderRadius: G.cardRadius, boxShadow: `inset 0 0 0 1px ${color.hairline}`, padding: 24, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 12, color: color.mute }}>还没有产品组：先选 1 个主关注品，再挑 2–3 个竞品</span>
          <button type="button" className="lpl-pk-ghost" onClick={onCreateGroup} style={{ height: 28, padding: '0 12px', border: `1px solid ${color.ink}`, borderRadius: radius.control, background: color.ink, color: color.onPrimary, font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>添加产品组</button>
        </div>
      ) : (
        <div className="lpl-tier-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 'min(468px, calc(100vh - 300px))', overflowY: 'auto' }}>
          {shown.map((card, i) => {
            const sels = [card.main, ...card.compares].filter((sel): sel is ProductSelection => sel != null);
            return (
              <section
                key={card.id}
                data-testid="group-card"
                aria-label={`产品组 ${page * GROUP_PAGE_SIZE + i + 1}`}
                onClick={(e) => {
                  const t = e.target as Element;
                  if (t !== e.currentTarget && t.closest('button, [role="button"], input, a, .ant-popover')) return;
                  onOpenGroup(card.id, 'tier');
                }}
                style={{ flexShrink: 0, borderRadius: G.cardRadius, boxShadow: `0 0 0 1px ${color.hairline}`, background: color.canvas, overflow: 'hidden', padding: 4 }}
              >
                <div style={{ height: G.cardHeadH - 8, display: 'flex', alignItems: 'center', gap: 8, padding: `0 4px 0 ${G.rowPadX}px` }}>
                  <strong style={{ fontSize: 13, fontWeight: 600, color: color.ink }}>产品组 {page * GROUP_PAGE_SIZE + i + 1}</strong>
                  {card.auto && (
                    <Tooltip title="对标项跟随数据管理里的对标矩阵更新；⋮ 菜单可关闭" zIndex={TIP_Z}>
                      <span data-testid="follow-tag" style={{ display: 'inline-flex', alignItems: 'center', height: 16, padding: '0 6px', borderRadius: radius.pill, background: color.canvasSoft2, fontSize: 11, color: color.mute, whiteSpace: 'nowrap' }}>跟随对标矩阵</span>
                    </Tooltip>
                  )}
                  <span style={{ flex: 1 }} />
                  <GroupMenu card={card} onRematch={() => onRematchGroup(card.id)} onSaveTemplate={() => onSaveTemplate(card)} />
                  <span onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex' }}>
                    <GroupDeleteX label={card.main ? `删除产品组 ${modelNameOf(card.main.modelId)}` : '删除产品组'} onClick={() => deleteGroup(card)} />
                  </span>
                </div>
                <div className="lpl-group-rows" style={{ display: 'flex', flexDirection: 'column' }}>
                  {sels.length === 0 && <div style={{ height: G.rowH, display: 'flex', alignItems: 'center', padding: `0 ${G.rowPadX}px`, fontSize: 12, color: color.mute }}>尚未选择产品</div>}
                  {sels.map((sel, idx) => (
                    <GroupRow key={selKey(sel)} card={card} sel={sel} index={idx} onOpen={() => onOpenGroup(card.id, 'product')} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
      <div>
        <button
          type="button"
          aria-label="添加产品组"
          data-testid="picker-add-group"
          className="lpl-pk-ghost"
          onClick={onCreateGroup}
          style={{ width: '100%', height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvasSoft2, color: color.body, font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}
        >
          <PlusOutlined aria-hidden style={{ fontSize: 12 }} /> 添加产品组
        </button>
      </div>
    </div>
  );
}

export const rowSourceLabel = (kind: 'benchmark' | 'price' | 'manual'): string => ({ benchmark: '对标', price: '价格', manual: '手动' })[kind];
export type { ReactNode };
