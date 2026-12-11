import { useEffect, useMemo, useRef, useState } from 'react';
import { Popover } from 'antd';
import { DownOutlined } from '@ant-design/icons';
import type { Series } from '../../dataModel/types';
import type { FiltersState, ProductSelection } from '../../state/filtersTypes';
import { useFilters } from '../../state/FiltersContext';
import { remapSelection, selKey, withCompares, withMain } from '../../state/mainSelection';
import { syncGroupSpecs } from '../../state/specSync';
import { seriesKeyMatches, seriesKeyOf } from './tableModel';
import { compareRomram, defaultColorSkuIds, modelNameOf, referencePriceOf, type RomramNode } from '../../components/ProductCascader/tree';
import { color, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';
import { ZONE_CFG_FONT } from './chartModel';
import { useTopEscClose } from '../../components/ProductPicker/pickerBits';

export interface Category1Option {
  selection: ProductSelection;
  current: boolean;
  disabled: boolean;
}

export function category1OptionsOf(
  target: ProductSelection,
  nodes: ReadonlyMap<string, RomramNode>,
  currency: 'usd' | 'local',
): Category1Option[] {
  const currentKey = selKey(target);
  return [...nodes.values()]
    .filter((node) => node.modelId === target.modelId)
    .sort((a, b) => compareRomram(a.romram, b.romram))
    .map((node) => {
      const price = referencePriceOf(node, currency);
      return {
        selection: { modelId: node.modelId, romram: node.romram, skuIds: defaultColorSkuIds(node) },
        current: selKey({ modelId: node.modelId, romram: node.romram, skuIds: [] }) === currentKey,
        disabled: price == null,
      };
    });
}

export interface Category1SyncContext {
  nodesByModel: ReadonlyMap<string, readonly RomramNode[]>;
  currency: 'usd' | 'local';
  countryCode: string;
}

export function applyCategory1Selection(
  state: FiltersState,
  target: ProductSelection,
  next: ProductSelection,
  sync?: Category1SyncContext,
): FiltersState {
  const nextSel = next.platform === undefined && target.platform !== undefined ? { ...next, platform: target.platform } : next;
  // 2026-11-27 二轮：品牌全景结构退场——选择草稿恒为 mains，切换配置恒写 mains；
  // 被切换的选择若是分列视图的临时基准，基准键随新配置改写（仍在册，不清空）
  const oldKey = selKey(target);
  const keyMap = new Map<string, string>([[oldKey, selKey(nextSel)]]);
  let changed = false;
  const mains = state.mains.map((card) => {
    const inCard = (card.main && selKey(card.main) === oldKey) || card.compares.some((sel) => selKey(sel) === oldKey);
    if (!inCard) return card;
    changed = true;
    if (sync) {
      const res = syncGroupSpecs(card, target, nextSel, sync.nodesByModel, sync.currency, sync.countryCode);
      for (const [k, v] of res.keyMap) keyMap.set(k, v);
      return res.card;
    }
    if (card.main && selKey(card.main) === oldKey) return withMain(card, nextSel);
    return withCompares(card, card.compares.map((sel) => (selKey(sel) === oldKey ? nextSel : sel)));
  });
  if (!changed) return state;
  const nextBaselineKey = state.columns.baselineKey ? (keyMap.get(state.columns.baselineKey) ?? state.columns.baselineKey) : state.columns.baselineKey;
  const nextByGroup = state.columns.baselineByGroup
    ? Object.fromEntries(Object.entries(state.columns.baselineByGroup).map(([gk, v]) => [gk, v ? (keyMap.get(v) ?? v) : v]))
    : undefined;
  const columns = {
    ...state.columns,
    baselineKey: nextBaselineKey,
    ...(nextByGroup ? { baselineByGroup: nextByGroup } : {}),
  };
  return { ...state, mains, columns };
}

function selectionForSeries(state: FiltersState, series: Series): ProductSelection | null {
  for (const card of state.mains) {
    if (card.main && seriesKeyMatches(series.key, seriesKeyOf(card.main))) return card.main;
    const compare = card.compares.find((sel) => seriesKeyMatches(series.key, seriesKeyOf(sel)));
    if (compare) return compare;
  }
  return null;
}

export default function Category1QuickSwitch({ series, nodes }: { series: Series; nodes: ReadonlyMap<string, RomramNode> }) {
  const { state, actions } = useFilters();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useTopEscClose(open, () => setOpen(false));
  const target = selectionForSeries(state, series);
  const options = useMemo(
    () => (target ? category1OptionsOf(target, nodes, state.currency) : []),
    [target, nodes, state.currency],
  );

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const current = menuRef.current?.querySelector<HTMLButtonElement>('button[aria-checked="true"]:not(:disabled)')
        ?? menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
      current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  if (!target || options.length <= 1) {
    return <span className="tnum" style={{ fontSize: ZONE_CFG_FONT, lineHeight: '11px', color: color.mute, whiteSpace: 'nowrap' }}>{target?.romram ?? ''}</span>;
  }

  const oldNode = nodes.get(`${target.modelId}|${target.romram}`);
  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      // 菜单开着时这次 Esc 归菜单（一次 Esc 只关最上层，2026-12-04 审计 A-03）：不再冒泡到 window
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    if (!items.length) return;
    const active = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : event.key === 'ArrowDown' ? Math.min(items.length - 1, Math.max(0, active + 1))
        : Math.max(0, active <= 0 ? items.length - 1 : active - 1);
    items[next]?.focus();
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) triggerRef.current?.focus();
      }}
      trigger="click"
      placement="bottomLeft"
      zIndex={1500}
      styles={{ body: { padding: 6, width: 'max-content', minWidth: 108, maxWidth: 260 } }}
      content={(
        <div onMouseDown={(e) => e.stopPropagation()}>
          <div
            ref={menuRef}
            role="menu"
            aria-label={`切换 ${modelNameOf(target.modelId)} 的规格`}
            onKeyDown={onKeyDown}
            style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
          >
            {options.map((option) => (
              <button
                key={selKey(option.selection)}
                type="button"
                role="menuitemradio"
                aria-checked={option.current}
                disabled={option.disabled}
                className={option.current || option.disabled ? undefined : 'lpl-pk-ghost'}
                onClick={(event) => {
                  event.stopPropagation();
                  const node = nodes.get(`${option.selection.modelId}|${option.selection.romram}`);
                  if (!node) return;
                  const next = remapSelection(target, oldNode, node);
                  const nextState = applyCategory1Selection(state, target, next);
                  // 原子写入（actions.set 同补丁携带 mains + columns）：分两次写会让
                  // setMains 的基准收口先把「暂时失指」的基准清掉，再写 columns 已来不及
                  actions.set({ mains: nextState.mains, columns: nextState.columns });
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'flex-start',
                  width: '100%',
                  minHeight: 28,
                  padding: '4px 10px',
                  border: `1px solid ${option.current ? selectAccent : color.hairline}`,
                  borderRadius: radius.control,
                  background: option.current ? selectSoft : color.canvas,
                  color: option.disabled ? color.mute : option.current ? selectSoftInk : color.ink,
                  font: 'inherit',
                  fontSize: 12,
                  fontWeight: option.current ? 600 : 400,
                  textAlign: 'left',
                  cursor: option.disabled ? 'not-allowed' : 'pointer',
                  boxSizing: 'border-box',
                }}
              >
                <span className="tnum" style={{ flex: 1, whiteSpace: 'nowrap' }}>{option.selection.romram}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={`切换 ${modelNameOf(target.modelId)} 的 category1，当前 ${target.romram}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 3, padding: 0, maxWidth: '100%', minWidth: 0,
          border: 'none', background: 'transparent', color: open ? selectSoftInk : color.mute,
          font: 'inherit', fontSize: ZONE_CFG_FONT, lineHeight: '11px', cursor: 'pointer', whiteSpace: 'nowrap',
        }}
      >
        <span className="lpl-ellipsis">{target.romram}</span>
        <DownOutlined aria-hidden style={{ fontSize: 7, flexShrink: 0 }} />
      </button>
    </Popover>
  );
}
