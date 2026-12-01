import { useEffect, useMemo, type ReactNode } from 'react';
import { Popconfirm, Segmented, Select, Tooltip } from 'antd';
import { QuestionCircleOutlined } from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import { brandOfModel, buildProductTree, configTextOf, modelNameOf, ownBrand } from '../ProductCascader/tree';
import BrandDot, { brandLabelOf } from '../BrandMark';
import { color, radius, selectAccent, selectSoft, space } from '../../theme/tokens';
import { GroupDeleteX, POPOVER_Z } from './pickerBits';
import type { ColumnsGroupBy, MainProduct, ProductSelection, ViewMode } from '../../state/filtersTypes';
import { EMPTY_MAIN_LABEL, selKey } from '../../state/mainSelection';
import { columnsOf } from '../../chart/PriceTrend/columnsModel';
import { useSlotUi } from './slotUi';
import { useSlotNavigation } from './useSlotNavigation';
import SlotNavButtons from './SlotNavButtons';
import { recordMainsChange } from './mainsUndo';
import { GroupSourceTag } from './groupSource';

interface SlotView {
  id: string;
  label: string;
  brand: string;
  sels: ProductSelection[];
  group?: MainProduct;
}

export default function GroupSlotStrip({ action, leading, onOpenGroup, onDeleteGroup, renderProjectionSelection }: { action?: ReactNode; leading?: ReactNode; onOpenGroup?: (groupId: string) => void; onDeleteGroup?: (groupId: string) => void; renderProjectionSelection?: (source: MainProduct, sel: ProductSelection) => ReactNode }) {
  const { state, actions } = useFilters();
  const { activeId, targetGroupId, setActiveId, setTargetGroupId, onOpenChange, mergeView, setMergeView } = useSlotUi();
  const brandOrder = useMemo(
    () => buildProductTree(state.industry, state.countryCode).map((brand) => brand.key),
    [state.industry, state.countryCode],
  );
  const slots = useMemo<SlotView[]>(() => {
    if (state.viewMode === 'compare') return state.mains.map((group) => {
      const sels = [group.main, ...group.compares].filter((sel): sel is ProductSelection => sel != null);
      return {
        id: group.id,
        label: group.main ? modelNameOf(group.main.modelId) : EMPTY_MAIN_LABEL,
        brand: group.main ? brandOfModel(group.main.modelId) : sels[0] ? brandOfModel(sels[0].modelId) : ownBrand(),
        sels,
        group,
      };
    });
    return columnsOf(state.mains, state.columns.groupBy, { industry: state.industry, countryCode: state.countryCode, brandOrder }).map((group) => ({
      id: group.key,
      label: group.label,
      brand: group.brand ?? (group.sels[0] ? brandOfModel(group.sels[0].modelId) : ownBrand()),
      sels: group.sels,
    }));
  }, [state.mains, state.viewMode, state.columns.groupBy, state.industry, state.countryCode, brandOrder]);
  const selectionOwners = useMemo(() => {
    const owners = new Map<string, MainProduct>();
    for (const card of state.mains) {
      for (const sel of [card.main, ...card.compares].filter((item): item is ProductSelection => item != null)) {
        const key = selKey(sel);
        if (!owners.has(key)) owners.set(key, card);
      }
    }
    return owners;
  }, [state.mains]);
  useEffect(() => {
    if (!slots.length) {
      if (activeId != null) setActiveId(null);
      return;
    }
    if (activeId && slots.some((slot) => slot.id === activeId)) return;
    const source = state.mains.find((group) => group.id === targetGroupId) ?? state.mains[0];
    const sourceBrand = source?.main ? brandOfModel(source.main.modelId) : null;
    const next = slots.find((slot) => slot.group?.id === targetGroupId) ?? slots.find((slot) => slot.brand === sourceBrand) ?? slots[0];
    setActiveId(next.id);
  }, [slots, activeId, targetGroupId, state.mains, setActiveId]);
  const navigation = useSlotNavigation(slots.length, undefined, { maxCapacity: 2 });
  const slotColumns = Math.min(navigation.capacity, Math.max(1, slots.length));
  const basisValue = state.viewMode === 'columns' && state.columns.groupBy === 'brand' ? 'brand' : state.viewMode;
  const selectView = (value: ViewMode | 'brand'): void => {
    if (value === 'brand') {
      actions.setViewMode('columns');
      actions.setColumns({ groupBy: 'brand' });
      const source = state.mains.find((group) => group.id === targetGroupId) ?? state.mains[0];
      if (source?.main) setActiveId(`brand|${brandOfModel(source.main.modelId)}`);
      return;
    }
    actions.setViewMode(value);
    if (value === 'compare') setActiveId(targetGroupId ?? state.mains[0]?.id ?? null);
  };
  return (
    <section data-testid="group-slot-strip" style={{ borderTop: `1px solid ${color.hairline}`, background: color.canvas }}>
      <div
        data-testid="view-switch-row"
        style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, minHeight: 40, padding: `6px ${space.md}px 0` }}
      >
        {leading}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span id="lpl-view-mode-label" style={{ fontSize: 12, color: color.mute }}>分图依据</span>
          <span data-testid="slot-basis-switch">
            <Segmented
              size="small"
              aria-labelledby="lpl-view-mode-label"
              value={basisValue}
              onChange={(value) => selectView(value as ViewMode | 'brand')}
              options={[{ label: '产品组', value: 'compare' }, { label: '品牌', value: 'brand' }]}
            />
          </span>
        </span>
        {state.viewMode === 'columns' && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span id="lpl-columns-groupby-label" style={{ fontSize: 12, color: color.mute }}>分列依据</span>
            <Select
              size="small"
              aria-labelledby="lpl-columns-groupby-label"
              value={state.columns.groupBy}
              onChange={(value) => actions.setColumns({ groupBy: value as ColumnsGroupBy })}
              options={[{ value: 'brand', label: '品牌' }, { value: 'series', label: '系列' }, { value: 'tier', label: '档位' }]}
              popupMatchSelectWidth={false}
              style={{ width: 88 }}
            />
            {state.columns.groupBy === 'tier' && (
              <Tooltip title="档位 = 现价落档：该配置全部颜色在最新有价期的全部渠道价格点，剔除低于同期均值 30% 的异常低价后取最低（USD 口径）落入的产业价格阶梯；无现价归末组「暂无现价」">
                <span style={{ display: 'inline-flex', alignItems: 'center', color: color.mute, cursor: 'help' }} aria-label="按现价落档口径说明">
                  <QuestionCircleOutlined style={{ fontSize: 11 }} />
                  <span style={{ fontSize: 11, marginLeft: 3 }}>按现价落档</span>
                </span>
              </Tooltip>
            )}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {state.mains.length >= 2 && (
          <button
            type="button"
            data-testid="slot-merge"
            aria-pressed={mergeView}
            onClick={() => setMergeView(!mergeView)}
            style={{ minHeight: 28, padding: '2px 10px', border: `1px solid ${mergeView ? selectAccent : color.hairline}`, borderRadius: radius.control, background: mergeView ? selectSoft : color.canvas, color: mergeView ? selectAccent : color.body, fontSize: 12, cursor: 'pointer' }}
          >
            {mergeView ? '恢复分图' : '合并展示'}
          </button>
        )}
        <SlotNavButtons navigation={navigation} />
      </div>
      {slots.length ? (
        <div style={{ display: 'flex', alignItems: 'stretch', minWidth: 0 }}>
          <div
            ref={navigation.setTrackRef}
            onScroll={navigation.onScroll}
            role="region"
            aria-label="图位列表，可使用左右方向键"
            tabIndex={0}
            className="lpl-card-scroll lpl-group-slot-track"
            style={{ display: 'flex', flex: '1 1 auto', minWidth: 0, gap: 10, overflowX: 'auto', padding: `8px ${space.md}px 10px`, alignItems: 'stretch', scrollSnapType: 'x mandatory', overscrollBehaviorX: 'contain' }}
          >
            {slots.map((slot, slotIndex) => {
              const active = slot.id === activeId;
              const basis = `calc((100% - ${(slotColumns - 1) * 10}px) / ${slotColumns})`;
              return (
                <div
                  key={slot.id}
                  role="button"
                  tabIndex={0}
                  data-testid="group-slot"
                  data-slot-id={slot.id}
                  aria-label={`${slot.label} 图位`}
                  aria-pressed={active}
                  onClick={(event) => {
                    setActiveId(slot.id);
                    if (slot.group) setTargetGroupId(slot.group.id);
                    onOpenChange(true);
                    if (slot.group && onOpenGroup) {
                      const target = event.target as Element;
                      const nestedControl = target.closest('button, [role="button"], input, select, textarea, a');
                      if (nestedControl && nestedControl !== event.currentTarget) return;
                      onOpenGroup(slot.group.id);
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      event.currentTarget.click();
                    }
                  }}
                  style={{
                    flex: `0 0 ${basis}`,
                    minWidth: 0,
                    padding: 12, // C4：组卡内边距 12
                    alignSelf: 'stretch',
                    boxSizing: 'border-box',
                    border: `1px solid ${color.hairline}`,
                    borderRadius: radius.card,
                    background: color.canvas,
                    cursor: 'pointer',
                    scrollSnapAlign: 'start',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 22, marginBottom: 4 }}>
                    {slot.group ? (
                      <>
                        <strong title="点击产品组区域添加或调整产品" style={{ fontSize: 13, fontWeight: 600, color: color.ink }}>产品组 {slotIndex + 1}</strong>
                        <GroupSourceTag card={slot.group} />
                      </>
                    ) : (
                      <>
                        <BrandDot brand={slot.brand} />
                        <strong style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }}>{slot.label}</strong>
                      </>
                    )}
                    <span style={{ flex: 1 }} />
                    {slot.group && <span data-slot-actions-host style={{ display: 'inline-flex', flexShrink: 0 }} />}
                    {slot.group && (
                      <Popconfirm
                        zIndex={POPOVER_Z}
                        title="删除该组？"
                        description="组内产品一并移除"
                        okText="删除"
                        cancelText="取消"
                        okButtonProps={{ danger: true, size: 'small' }}
                        cancelButtonProps={{ size: 'small' }}
                        onConfirm={() => {
                          const groupId = slot.group!.id;
                          recordMainsChange(`已删除产品组 ${slot.label}`, state.mains);
                          actions.setMains(state.mains.filter((group) => group.id !== groupId));
                          onDeleteGroup?.(groupId);
                        }}
                      >
                        <span onClick={(event) => event.stopPropagation()} style={{ display: 'inline-flex' }}>
                          <GroupDeleteX label={slot.group.main ? `删除该组 ${modelNameOf(slot.group.main.modelId)}` : '删除该组'} />
                        </span>
                      </Popconfirm>
                    )}
                  </div>
                  {slot.group ? (
                    <div data-slot-editor-host />
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 7 }}>
                      {slot.sels.map((sel) => {
                        const owner = selectionOwners.get(selKey(sel));
                        return (
                          <div key={selKey(sel)} data-testid="projection-selection" data-brand={brandOfModel(sel.modelId)} style={{ minWidth: 0 }}>
                            {owner && renderProjectionSelection ? renderProjectionSelection(owner, sel) : (
                              <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, fontSize: 11 }}>
                                <BrandDot brand={brandOfModel(sel.modelId)} />
                                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{brandLabelOf(brandOfModel(sel.modelId))} {modelNameOf(sel.modelId)}</span>
                                {configTextOf(sel.romram) && <span className="tnum" style={{ marginLeft: 'auto', color: color.body, fontSize: 11 }}>{configTextOf(sel.romram)}</span>}
                              </span>
                            )}
                          </div>
                        );
                      })}
                      {!slot.sels.length && <span style={{ color: color.body, fontSize: 11 }}>尚未选择产品</span>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {action && <div data-testid="slot-add-rail" style={{ display: 'flex', flex: '0 0 44px', minWidth: 0, margin: '8px 12px 10px 0' }}>{action}</div>}
        </div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: `8px ${space.md}px 12px`, padding: '14px', border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvasSoft2, color: color.body, fontSize: 13 }}>
          <span>尚未选择产品，从一个主关注品开始，每次添加一个产品组。</span>
          {action && <div data-testid="slot-add-empty" style={{ marginLeft: 'auto', flexShrink: 0 }}>{action}</div>}
        </div>
      )}
    </section>
  );
}
